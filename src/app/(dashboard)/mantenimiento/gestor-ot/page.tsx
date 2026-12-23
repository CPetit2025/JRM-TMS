'use client'
import { PageHeader } from '@/components/ui/page-header'
import { Cut } from '@/components/ui/cut'
import { protectedFileHref } from '@/lib/protected-files'
import { DataTable } from '@/components/ui/data-table'

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { Modal } from '@/components/ui/modal'
import { toast } from 'sonner'
import { format } from 'date-fns'
import { buildMaintenanceWorkOrderReport, type MaintenanceReportKind } from '@/lib/maintenance/work-order-report'
import { usePagination } from '@/lib/use-pagination'
import { TablePagination } from '@/components/ui/table-pagination'
import { usePermissions } from '@/hooks/usePermissions'
import { FALLAS_PATH, FICHA_PATH, PROVEEDORES_PATH, MaybeLink, fallaHref, fichaHref, useCanOpen, useOpenFromUrl } from '@/lib/mantenimiento-links'
import Link from 'next/link'
import { useFleetClassFilter } from '@/lib/fleet-class'
import {
  Loader2, Plus, RefreshCw, Wrench, CheckCircle2, PlayCircle, PauseCircle, Flag, ShieldCheck, XCircle,
  Lock, Trash2, Upload, ClipboardList, Package, FileText,
} from 'lucide-react'
import { money } from '@/lib/format-soles'

const supabase = createClient()

// Gestor de OT (Fase 4). El estado, la aprobación, los tiempos y los totales solo cambian por RPC:
// transition_work_order, complete_maintenance_order, consume_work_order_part (migración 20260927120000).
// Fases 6–7 (20261231510000/520000): esperas con motivo (work_order_wait_start/end), costos por etapa sin IGV y
// VALIDACION obligatoria por el Jefe de Distribución (permiso mantenimiento-liberacion), que también cierra y libera.

type WoStatus = 'BORRADOR' | 'APROBADA' | 'PROGRAMADA' | 'EN_PROCESO' | 'EN_ESPERA' | 'TERMINADA' | 'VALIDACION' | 'CERRADA' | 'CANCELADA'

interface WorkOrder {
  id: string
  ot_code: string
  status: WoStatus
  order_type: string
  source_type: string | null
  priority: string
  description: string
  diagnostic: string | null
  activities_performed: string | null
  tasks: { text: string; done: boolean }[] | null
  evidence_urls: string[] | null
  notes: string | null
  vehicle_id: string
  vehicle_plate: string
  vehicle_type?: string
  vehicle_status: string
  plan_name: string | null
  provider_id: string | null
  provider_name: string | null
  responsible_name: string | null
  mechanic_name: string | null
  approved_at: string | null
  closed_at: string | null
  cancel_reason: string | null
  start_date: string | null
  estimated_end_date: string | null
  downtime_start: string | null
  downtime_end: string | null
  downtime_hours: number | null
  labor_cost: number
  parts_cost: number
  services_cost: number
  total_cost: number
  linked_requests: number
  release_result: { eligibility?: { status: string; motives?: string[] } } | null
  created_at: string
  rework_count: number
  warranty_decision: string | null
  warranty_notes: string | null
  provider_evaluation_score: number | null
  evaluated_at: string | null
}
interface ActiveWarranty { id: string; warranty_kind: 'REPUESTO' | 'SERVICIO'; scope: string; provider_name: string | null; expires_at: string | null; km_remaining: number | null }

type CostStage = 'ESTIMADO' | 'COTIZADO' | 'AUTORIZADO' | 'FACTURADO' | 'PAGADO'
interface CostLine { id: string; cost_type: string; amount: number; quantity: number | null; description: string | null; document_number: string | null; created_at: string
  stage: CostStage; estimated_amount: number | null; quoted_amount: number | null; authorized_amount: number | null; invoiced_amount: number | null; paid_amount: number | null
  igv_amount: number; currency: string; original_amount: number | null; exchange_rate: number | null }
interface WaitLine { id: string; reason: string; started_at: string; ended_at: string | null; notes: string | null }
interface Lifecycle { mechanic_id: string | null; responsible_id: string | null; finished_at: string | null; validated_at: string | null; due_date: string | null; due_km: number | null; due_hours: number | null; preventive_compliance: string | null; workshop_name: string | null }
const COST_STAGES: CostStage[] = ['ESTIMADO', 'COTIZADO', 'AUTORIZADO', 'FACTURADO', 'PAGADO']
const STAGE_COLUMN = { ESTIMADO: 'estimated_amount', COTIZADO: 'quoted_amount', AUTORIZADO: 'authorized_amount', FACTURADO: 'invoiced_amount', PAGADO: 'paid_amount' } as const
const WAIT_REASONS = [['REPUESTO', 'Repuesto'], ['AUTORIZACION', 'Autorización'], ['TALLER', 'Taller / proveedor']] as const
interface SparePart { id: string; internal_code: string; name: string; current_stock: number | null; available: number | null }
interface Option { id: string; label: string; hint?: string | null }
// Responsable: el supervisor de flota (mant_settings.supervisor_flota_id, parche supervisor-flota.sql); sin él, los del
// rol Supervisor de Transporte. Mecánico: personal de Soporte Mecánico en taller propio; con taller externo, su contacto.
interface Staff { supervisorId: string | null; supervisors: Option[]; mechanics: Option[] }
const ROL_SUPERVISOR = 'Supervisor de Transporte'
const ROL_MECANICO = 'Soporte Mecánico'
interface WorkOrderReport { id: string; report_type: MaintenanceReportKind; version: number; storage_bucket: string; storage_path: string; created_at: string; sha256: string | null }
interface WorkOrderEvent { id: number; evento: string; estado_anterior: string | null; estado_nuevo: string | null; detalle: string | null; metadata: Record<string, unknown>; created_at: string; created_by: string | null }
interface BudgetStatus { approved_budget: number | null; approved_version: number | null; actual_cost: number; remaining_budget: number | null; pending_request_id: string | null; pending_budget: number | null; pending_reason: string | null; over_budget: boolean }

const STATUS_STYLE: Record<WoStatus, string> = {
  BORRADOR: 'bg-slate-100 text-slate-700',
  APROBADA: 'bg-sky-100 text-sky-700',
  PROGRAMADA: 'bg-indigo-100 text-indigo-700',
  EN_PROCESO: 'bg-blue-100 text-blue-700',
  EN_ESPERA: 'bg-amber-100 text-amber-700',
  TERMINADA: 'bg-teal-100 text-teal-700',
  VALIDACION: 'bg-purple-100 text-purple-700',
  CERRADA: 'bg-emerald-100 text-emerald-700',
  CANCELADA: 'bg-red-100 text-red-700',
}
const ORDER_TYPES = ['CORRECTIVA', 'PREVENTIVA', 'EMERGENCIA', 'INSPECCION', 'MEJORA']
const PRIORITIES = ['BAJA', 'NORMAL', 'ALTA', 'CRITICA']
const OPEN_STATUSES: WoStatus[] = ['BORRADOR', 'APROBADA', 'PROGRAMADA', 'EN_PROCESO', 'EN_ESPERA', 'TERMINADA', 'VALIDACION']

function queryWorkOrders() {
  return supabase.from('vw_work_orders').select('*').order('created_at', { ascending: false }).limit(300)
}

// Suspense: useOpenFromUrl lee ?ot= con useSearchParams (requisito de Next al prerenderizar)
export default function GestorOT() {
  return <Suspense fallback={null}><GestorOTPage /></Suspense>
}

function GestorOTPage() {
  const [orders, setOrders] = useState<WorkOrder[]>([])
  const [loading, setLoading] = useState(true)
  const [statusFilter, setStatusFilter] = useState<string>('ABIERTAS')
  const [typeFilter, setTypeFilter] = useState<string>('TODOS')
  const [search, setSearch] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [vehicles, setVehicles] = useState<(Option & { type: string })[]>([])
  const [providers, setProviders] = useState<Option[]>([])
  const [people, setPeople] = useState<(Option & { role: string | null })[]>([])
  const [supervisorId, setSupervisorId] = useState<string | null>(null)
  const staff = useMemo<Staff>(() => {
    const supervisors = people.filter(p => p.role === ROL_SUPERVISOR || p.id === supervisorId)
    const mechanics = people.filter(p => p.role === ROL_MECANICO)
    return { supervisorId, supervisors, mechanics }
  }, [people, supervisorId])
  const [loadedAt, setLoadedAt] = useState(() => Date.now())
  const fc = useFleetClassFilter()
  const canOpen = useCanOpen()
  const { canWrite, isLoaded } = usePermissions()
  const puedeEditar = isLoaded && canWrite('mantenimiento-ot')
  // OT abierta por ?ot= que no está entre las 300 recientes: se conserva al recargar la lista
  const [pinned, setPinned] = useState<WorkOrder | null>(null)

  const applyOrders = useCallback(({ data, error }: { data: unknown[] | null; error: { message: string } | null }) => {
    if (error) toast.error('No se pudieron cargar las OT: ' + error.message)
    else setOrders((data || []) as WorkOrder[])
    setLoadedAt(Date.now())
    setLoading(false)
  }, [])

  const refresh = useCallback(() => {
    setLoading(true)
    return queryWorkOrders().then(applyOrders)
  }, [applyOrders])

  useEffect(() => {
    queryWorkOrders().then(applyOrders)
    supabase.from('vehicles').select('id, plate, type').order('plate').then(({ data }) =>
      setVehicles((data || []).map((v: { id: string; plate: string; type: string }) => ({ id: v.id, label: `${v.plate} · ${v.type}`, type: v.type }))))
    // Solo proveedores activos: los inactivos o bloqueados no se asignan a una OT nueva
    supabase.from('maintenance_providers').select('id, business_name, contact_name, contact_phone').eq('status', 'ACTIVO').order('business_name').then(({ data }) =>
      setProviders((data || []).map((p: { id: string; business_name: string; contact_name: string | null; contact_phone: string | null }) =>
        ({ id: p.id, label: p.business_name, hint: [p.contact_name, p.contact_phone].filter(Boolean).join(' · ') || null }))))
    // La RLS de profiles solo muestra el propio perfil; mant_ot_personal (parche supervisor-flota.sql) da nombre y rol
    supabase.rpc('mant_ot_personal').then(({ data, error }) => {
      if (error) return toast.error('No se pudo leer el personal de mantenimiento: ' + error.message)
      const d = data as { supervisor_flota_id: string | null; personal: { id: string; nombre: string | null; rol: string | null }[] } | null
      setSupervisorId(d?.supervisor_flota_id ?? null)
      setPeople((d?.personal || []).map(p => ({ id: p.id, label: p.nombre || p.id.slice(0, 8), role: p.rol })))
    })
  }, [applyOrders])

  // Solo OT de la clase de activo elegida; tabla y KPI derivan de aquí (el MTTR viene de get_cmms_kpis, más abajo)
  const scoped = useMemo(() => orders.filter(o => fc.byPlate(o.vehicle_plate)), [orders, fc])
  const classVehicles = useMemo(() => vehicles.filter(v => fc.byType(v.type)), [vehicles, fc])

  const filtered = useMemo(() => scoped.filter(o =>
    (statusFilter === 'TODOS' || (statusFilter === 'ABIERTAS' ? OPEN_STATUSES.includes(o.status) : o.status === statusFilter)) &&
    (typeFilter === 'TODOS' || o.order_type === typeFilter) &&
    (!search || `${o.ot_code} ${o.vehicle_plate} ${o.description}`.toLowerCase().includes(search.toLowerCase()))
  ), [scoped, statusFilter, typeFilter, search])
  const pg = usePagination(filtered, 'mantenimiento-gestor-ot', (o, c) => [o.ot_code, o.description, o.vehicle_plate, o.vehicle_status, o.order_type, o.priority, o.status, o.responsible_name, o.downtime_hours, Number(o.total_cost ?? 0)][c])

  const kpis = useMemo(() => {
    const monthStart = new Date(loadedAt); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0)
    return {
      open: scoped.filter(o => OPEN_STATUSES.includes(o.status)).length,
      inProgress: scoped.filter(o => o.status === 'EN_PROCESO' || o.status === 'EN_ESPERA').length,
      toValidate: scoped.filter(o => o.status === 'TERMINADA' || o.status === 'VALIDACION').length,
      costMonth: scoped.filter(o => new Date(o.created_at) >= monthStart && o.status !== 'CANCELADA').reduce((s, o) => s + Number(o.total_cost || 0), 0),
    }
  }, [scoped, loadedAt])

  // MTTR: la misma cifra del Centro de Control (get_cmms_kpis: tiempo técnico activo sin esperas, OT correctivas y de
  // emergencia cerradas en los últimos 30 días), con las placas de la clase elegida
  const [mttr, setMttr] = useState<{ h: number | null; n: number } | null>(null)
  const platesKey = JSON.stringify(fc.plates)
  useEffect(() => {
    let alive = true
    const end = new Date(loadedAt); const start = new Date(loadedAt - 29 * 86_400_000)
    const ymd = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'America/Lima' })
    void supabase.rpc('get_cmms_kpis', { p_start: ymd(start), p_end: ymd(end), p_plates: JSON.parse(platesKey) }).then(({ data, error }) => {
      if (!alive) return
      if (error) console.warn('MTTR: ' + error.message)
      setMttr(data ? { h: (data as { mttr_hours: number | null }).mttr_hours, n: Number((data as { mttr_n?: number }).mttr_n || 0) } : null)
    })
    return () => { alive = false }
  }, [platesKey, loadedAt])

  const selected = orders.find(o => o.id === selectedId) || (pinned?.id === selectedId ? pinned : null)
  // Cada recarga de la lista también refresca la OT fijada (sus cambios de estado se ven en el detalle)
  const pinnedId = pinned?.id
  useEffect(() => {
    if (!pinnedId) return
    void supabase.from('vw_work_orders').select('*').eq('id', pinnedId).maybeSingle().then(({ data }) => { if (data) setPinned(data as WorkOrder) })
  }, [pinnedId, loadedAt])
  // ?ot=<id> (notificaciones, Fallas, ficha Flota 360°): abre esa OT; si no está entre las 300 recientes, se trae sola
  // ?nueva=<placa> (ficha Flota 360°): abre «Nueva OT» con la unidad elegida
  const [prefillVehicle, setPrefillVehicle] = useState('')
  useOpenFromUrl('nueva', puedeEditar && vehicles.length > 0, plate => {
    setPrefillVehicle(vehicles.find(v => v.label.startsWith(`${plate} · `))?.id || ''); setCreateOpen(true)
  })
  useOpenFromUrl('ot', !loading, id => {
    if (orders.some(o => o.id === id)) return setSelectedId(id)
    void supabase.from('vw_work_orders').select('*').eq('id', id).maybeSingle().then(({ data }) => {
      if (!data) return toast.error('No se encontró esa orden de trabajo o no tiene acceso a ella')
      setPinned(data as WorkOrder); setSelectedId(id)
    })
  })

  return (
    <div className="space-y-3">
      <PageHeader showTitle title="Órdenes de trabajo" description="Correctivas, preventivas, emergencias e inspecciones con costos, tiempos y liberación por motor de elegibilidad." actions={<>
<div className="flex gap-2">
          {puedeEditar && <button onClick={() => setCreateOpen(true)} className="px-4 py-2 bg-[#1F1D1B] text-white rounded-lg flex items-center gap-2 text-sm font-medium">
            <Plus className="w-4 h-4" /> Nueva OT
          </button>}
          <button onClick={refresh} className="px-3 py-2 border rounded-lg text-sm flex items-center gap-2" disabled={loading}>
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} /> Actualizar
          </button>
        </div>
</>} />

      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        {[
          ['OT abiertas', kpis.open],
          ['En ejecución', kpis.inProgress],
          ['Por validar/cerrar', kpis.toValidate],
          ['Costo del mes', money(kpis.costMonth)],
          ['MTTR 30 días', mttr?.h == null ? '—' : `${Number(mttr.h).toFixed(1)} h`],
        ].map(([label, value]) => (
          <div key={label as string} className="bg-white border rounded-xl p-4">
            <div className="text-xs text-slate-500">{label}</div>
            <div className="text-xl font-bold text-slate-900">{value}</div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-3">
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar OT, placa o descripción…"
          className="border rounded-lg px-3 py-2 text-sm w-64" />
        <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)} className="border rounded-lg px-3 py-2 text-sm">
          <option value="ABIERTAS">Abiertas</option>
          <option value="TODOS">Todas</option>
          {(Object.keys(STATUS_STYLE) as WoStatus[]).map(s => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
        </select>
        <select value={typeFilter} onChange={e => setTypeFilter(e.target.value)} className="border rounded-lg px-3 py-2 text-sm">
          <option value="TODOS">Todos los tipos</option>
          {ORDER_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
        </select>
      </div>

      <div className="bg-white border rounded-xl overflow-x-auto">
        {loading ? (
          <div className="p-10 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-slate-400" /></div>
        ) : filtered.length === 0 ? (
          <div className="p-10 text-center text-slate-500 text-sm">No hay órdenes de trabajo con estos filtros.</div>
        ) : (
          <><DataTable className="whitespace-nowrap w-full text-sm" onSortChange={pg.onSortChange}>
            <thead className="bg-slate-50 text-slate-500 text-xs uppercase">
              <tr>
                <th className="text-left p-3">OT</th><th className="text-left p-3">Descripción</th><th className="text-left p-3">Unidad</th><th className="text-left p-3">Estado unidad</th><th className="text-left p-3">Tipo</th><th className="text-left p-3">Prioridad</th>
                <th className="text-left p-3">Estado</th><th className="text-left p-3">Responsable</th>
                <th className="text-right p-3">Indisp. (h)</th><th className="text-right p-3">Costo</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {pg.pageRows.map(o => (
                <tr key={o.id} className="hover:bg-slate-50 cursor-pointer" onClick={() => setSelectedId(o.id)}>
                  <td className="p-3 font-semibold text-[#1F1D1B]">{o.ot_code}</td>
                  <td className="p-3 text-slate-600"><Cut max="max-w-sm">{o.description || '—'}</Cut></td>
                  <td className="p-3"><MaybeLink can={canOpen(FICHA_PATH)} href={fichaHref(o.vehicle_plate)} onClick={e => e.stopPropagation()} className="font-medium text-[#1F5C99] hover:underline" title="Abrir la ficha Flota 360°">{o.vehicle_plate}</MaybeLink></td>
                  <td className="p-3 text-slate-600">{o.vehicle_status?.replace(/_/g, ' ') || '—'}</td>
                  <td className="p-3">{o.order_type}</td>
                  <td className={`p-3 ${o.priority === 'CRITICA' ? 'text-red-600 font-semibold' : 'text-slate-600'}`}>{o.priority}</td>
                  <td className="p-3"><span className={`px-2 py-1 rounded-full text-xs font-semibold ${STATUS_STYLE[o.status]}`}>{o.status.replace('_', ' ')}</span></td>
                  <td className="p-3 text-slate-600"><Cut max="max-w-44">{o.responsible_name || '—'}</Cut></td>
                  <td className="p-3 text-right">{o.downtime_hours != null ? Number(o.downtime_hours).toFixed(1) : '—'}</td>
                  <td className="p-3 text-right font-medium">{money(o.total_cost)}</td>
                </tr>
              ))}
            </tbody>
          </DataTable>
          <TablePagination total={pg.total} page={pg.page} pageSize={pg.pageSize} onPageChange={pg.setPage} onPageSizeChange={pg.setPageSize} itemLabel="órdenes" compact /></>
        )}
      </div>

      <CreateWorkOrderModal key={prefillVehicle || 'nueva'} initialVehicleId={prefillVehicle} open={puedeEditar && createOpen} onClose={() => { setCreateOpen(false); setPrefillVehicle('') }} vehicles={classVehicles} providers={providers}
        staff={staff} onCreated={() => { setCreateOpen(false); refresh() }} />
      {selected && (
        <WorkOrderDetail key={selected.id} order={selected} providers={providers} staff={staff}
          onClose={() => setSelectedId(null)} onChanged={refresh} />
      )}
    </div>
  )
}

function CreateWorkOrderModal({ open, onClose, vehicles, providers, staff, onCreated, initialVehicleId }: {
  initialVehicleId?: string; open: boolean; onClose: () => void; vehicles: Option[]; providers: Option[]; staff: Staff; onCreated: () => void
}) {
  const empty = { vehicle_id: '', order_type: 'CORRECTIVA', priority: 'NORMAL', description: '', start_date: '', estimated_end_date: '', responsible_id: '', mechanic_id: '', provider_id: '', workshop_name: '' }
  const [form, setForm] = useState(() => ({ ...empty, vehicle_id: initialVehicleId || '' }))
  const [saving, setSaving] = useState(false)
  const canOpen = useCanOpen()

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true)
    const code = `OT-${format(new Date(), 'yyMMdd')}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`
    const { error } = await supabase.from('maintenance_work_orders').insert({
      ot_code: code,
      vehicle_id: form.vehicle_id,
      order_type: form.order_type,
      source_type: 'MANUAL',
      priority: form.priority,
      description: form.description.trim(),
      start_date: form.start_date || null,
      estimated_end_date: form.estimated_end_date || null,
      responsible_id: staff.supervisorId || form.responsible_id || null,
      // Con taller externo el mecánico es su contacto (no es usuario del sistema)
      mechanic_id: form.provider_id ? null : form.mechanic_id || null,
      provider_id: form.provider_id || null,
      workshop_name: form.workshop_name.trim() || null,
    })
    setSaving(false)
    if (error) return toast.error('No se pudo crear la OT: ' + error.message)
    toast.success(`OT ${code} creada en BORRADOR`)
    setForm(empty)
    onCreated()
  }

  const field = 'w-full border rounded-lg px-3 py-2 text-sm'
  return (
    <Modal isOpen={open} onClose={onClose} title="Nueva orden de trabajo" maxWidth="max-w-2xl">
      <form onSubmit={submit} className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <label className="text-sm">Unidad
          <select required className={field} value={form.vehicle_id} onChange={e => setForm({ ...form, vehicle_id: e.target.value })}>
            <option value="">Seleccionar…</option>{vehicles.map(v => <option key={v.id} value={v.id}>{v.label}</option>)}
          </select>
        </label>
        <label className="text-sm">Tipo
          <select className={field} value={form.order_type} onChange={e => setForm({ ...form, order_type: e.target.value })}>
            {ORDER_TYPES.map(t => <option key={t}>{t}</option>)}
          </select>
        </label>
        <label className="text-sm md:col-span-2">Descripción
          <textarea required className={field} rows={2} value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} />
        </label>
        <label className="text-sm">Prioridad
          <select className={field} value={form.priority} onChange={e => setForm({ ...form, priority: e.target.value })}>
            {PRIORITIES.map(p => <option key={p}>{p}</option>)}
          </select>
        </label>
        <label className="text-sm">Proveedor / taller externo
          <select className={field} value={form.provider_id} onChange={e => setForm({ ...form, provider_id: e.target.value })}>
            <option value="">Sin proveedor (taller propio)</option>{providers.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
          {!providers.length && <span className="mt-1 block text-xs text-slate-500">No hay proveedores activos registrados.{canOpen(PROVEEDORES_PATH) && <> <Link href={PROVEEDORES_PATH} className="text-blue-700 underline">Registrar taller</Link></>}</span>}
        </label>
        <label className="text-sm md:col-span-2">Taller donde se atiende
          <input className={field} maxLength={120} value={form.workshop_name} onChange={e => setForm({ ...form, workshop_name: e.target.value })} placeholder="Ej.: Taller propio Lurín, o el nombre del taller si aún no está registrado como proveedor" />
        </label>
        <label className="text-sm">Inicio programado<input type="date" className={field} value={form.start_date} onChange={e => setForm({ ...form, start_date: e.target.value })} /></label>
        <label className="text-sm">Fin estimado<input type="date" className={field} value={form.estimated_end_date} onChange={e => setForm({ ...form, estimated_end_date: e.target.value })} /></label>
        {staff.supervisorId ? <div className="text-sm">Responsable
          <div className={`${field} bg-slate-50 text-slate-700`}>{staff.supervisors.find(p => p.id === staff.supervisorId)?.label || 'Supervisor de flota'}</div>
          <span className="mt-1 block text-xs text-slate-500">Supervisor de flota: responsable de todas las OT.</span>
        </div> : <label className="text-sm">Responsable (supervisor de flota)
          <select className={field} value={form.responsible_id} onChange={e => setForm({ ...form, responsible_id: e.target.value })}>
            <option value="">—</option>{staff.supervisors.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </label>}
        {form.provider_id ? <div className="text-sm">Mecánico (contacto del taller)
          <div className={`${field} bg-slate-50 text-slate-700`}>{providers.find(p => p.id === form.provider_id)?.hint || 'Sin contacto registrado'}</div>
          <span className="mt-1 block text-xs text-slate-500">Se toma del proveedor elegido{providers.find(p => p.id === form.provider_id)?.hint ? '' : '; regístrelo en Talleres y proveedores'}.</span>
        </div> : <label className="text-sm">Mecánico (taller propio)
          <select className={field} value={form.mechanic_id} onChange={e => setForm({ ...form, mechanic_id: e.target.value })}>
            <option value="">—</option>{staff.mechanics.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </label>}
        <div className="md:col-span-2 flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="px-4 py-2 border rounded-lg text-sm">Cancelar</button>
          <button type="submit" disabled={saving} className="px-4 py-2 bg-[#1F1D1B] text-white rounded-lg text-sm">{saving ? 'Guardando…' : 'Crear OT'}</button>
        </div>
      </form>
    </Modal>
  )
}

function WorkOrderDetail({ order, providers, staff, onClose, onChanged }: {
  order: WorkOrder; providers: Option[]; staff: Staff; onClose: () => void; onChanged: () => void
}) {
  const [costs, setCosts] = useState<CostLine[]>([])
  const [parts, setParts] = useState<SparePart[]>([])
  const [busy, setBusy] = useState(false)
  const [activeTab, setActiveTab] = useState<'resumen' | 'alcance' | 'trabajos' | 'costos' | 'documentos' | 'historial'>('resumen')
  const [reports, setReports] = useState<WorkOrderReport[]>([])
  const [events, setEvents] = useState<WorkOrderEvent[]>([])
  const [budget, setBudget] = useState<BudgetStatus | null>(null)
  const [transitionForm, setTransitionForm] = useState<{ status: WoStatus | null; notes: string }>({ status: null, notes: '' })
  const [diagnostic, setDiagnostic] = useState(order.diagnostic || '')
  const [tasks, setTasks] = useState(order.tasks || [])
  const [newTask, setNewTask] = useState('')
  const [costForm, setCostForm] = useState({ cost_type: 'MANO_OBRA', stage: 'FACTURADO' as CostStage, amount: '', igv: '', currency: 'PEN', original_amount: '', exchange_rate: '', description: '', document_number: '' })
  const [waitReason, setWaitReason] = useState('REPUESTO')
  const [waits, setWaits] = useState<WaitLine[]>([])
  const [life, setLife] = useState<Lifecycle | null>(null)
  const { hasAccess, canWrite, role } = usePermissions()
  // consume_work_order_part exige mantenimiento-ot con escritura; sin ella el cierre con repuestos fallaría
  const canConsume = canWrite('mantenimiento-ot')
  const canVerify = hasAccess('mantenimiento-liberacion')
  const [partForm, setPartForm] = useState({ part_id: '', quantity: '1' })
  const [budgetForm, setBudgetForm] = useState({ amount: '', reason: '' })
  const [budgetDecisionNotes, setBudgetDecisionNotes] = useState('')
  const [costToRemove, setCostToRemove] = useState<CostLine | null>(null)
  const locked = order.status === 'CERRADA' || order.status === 'CANCELADA'

  const loadLifecycle = useCallback(() => {
    void supabase.from('maintenance_work_order_waits').select('id, reason, started_at, ended_at, notes').eq('work_order_id', order.id).order('started_at')
      .then(({ data }) => setWaits((data || []) as WaitLine[]))
    return supabase.from('maintenance_work_orders').select('mechanic_id, responsible_id, finished_at, validated_at, due_date, due_km, due_hours, preventive_compliance, workshop_name').eq('id', order.id).maybeSingle()
      .then(({ data }) => setLife(data as Lifecycle | null))
  }, [order.id])
  useEffect(() => { loadLifecycle() }, [loadLifecycle, order.status])
  // Lectura al fin técnico de una OT preventiva: transition_work_order guarda la lectura de la unidad al pasar a TERMINADA
  // y complete_maintenance_order reinicia el plan con ella, así que se pide confirmarla en ese paso (km o horas según el
  // plan). Si es mayor que la registrada, se guarda antes (register_asset_reading, que acepta mantenimiento-ot).
  const necesitaLectura = !!order.plan_name && (life?.due_km != null || life?.due_hours != null)
  const porHoras = life?.due_hours != null
  const [actual, setActual] = useState<{ km: number | null; h: number | null } | null>(null)
  const [lecturaCierre, setLecturaCierre] = useState('')
  useEffect(() => {
    if (transitionForm.status !== 'TERMINADA' || !necesitaLectura) return
    let alive = true
    void supabase.from('vehicles').select('current_odometer, current_hours').eq('plate', order.vehicle_plate).maybeSingle()
      .then(({ data }) => { if (alive) setActual({ km: data?.current_odometer ?? null, h: data?.current_hours ?? null }) })
    return () => { alive = false }
  }, [transitionForm.status, necesitaLectura, order.vehicle_plate])
  const lecturaActual = porHoras ? actual?.h : actual?.km
  const lecturaValor = lecturaCierre !== '' ? lecturaCierre : lecturaActual != null ? String(lecturaActual) : ''
  const canOpen = useCanOpen()
  const [linkedFaults, setLinkedFaults] = useState<{ id: string; incident_code: string | null; status: string }[]>([])
  useEffect(() => { void supabase.from('maintenance_requests').select('id, incident_code, status').eq('work_order_id', order.id).order('reported_at').then(({ data }) => setLinkedFaults(data || [])) }, [order.id])
  // Repuestos reservados aún no consumidos: al cerrar, la reserva se libera sola (trigger), así que se
  // ofrecen para declararlos usados y descontarlos del almacén en el mismo cierre (p_used_parts).
  const [reserved, setReserved] = useState<{ part_id: string; label: string; pending: number; use: boolean; qty: string }[] | null>([])
  const [assigning, setAssigning] = useState(false)
  const openWait = waits.find(w => !w.ended_at)
  const [uid, setUid] = useState<string | null>(null)
  useEffect(() => { void supabase.auth.getUser().then(({ data }) => setUid(data.user?.id ?? null)) }, [])
  // Mismo criterio que work_order_executors(): quien ejecutó no verifica ni cierra, salvo el Administrador
  const isExecutor = !!uid && role !== 'admin' && (life?.mechanic_id === uid || events.some(e => e.evento === 'ESTADO' && e.created_by === uid
    && (e.estado_nuevo === 'EN_PROCESO' || e.estado_nuevo === 'TERMINADA') && e.estado_anterior !== 'VALIDACION'))
  const canVerifyThis = canVerify && !isExecutor

  const loadCosts = useCallback(() => supabase.from('work_order_costs').select('id, cost_type, amount, quantity, description, document_number, created_at, stage, estimated_amount, quoted_amount, authorized_amount, invoiced_amount, paid_amount, igv_amount, currency, original_amount, exchange_rate')
    .eq('work_order_id', order.id).order('created_at').then(({ data }) => setCosts((data || []) as CostLine[])), [order.id])

  useEffect(() => {
    loadCosts()
    supabase.from('vw_spare_parts_stock').select('id, internal_code, name, current_stock, available').eq('is_active', true).order('name').then(({ data }) => setParts((data || []) as SparePart[]))
  }, [loadCosts])

  const loadReports = useCallback(() => supabase.from('maintenance_work_order_reports')
    .select('id, report_type, version, storage_bucket, storage_path, created_at, sha256')
    .eq('work_order_id', order.id).order('report_type').order('version', { ascending: false })
    .then(({ data, error }) => {
      if (error) toast.error(`No se pudieron cargar los informes: ${error.message}`)
      else setReports((data || []) as WorkOrderReport[])
    }), [order.id])

  useEffect(() => { void loadReports() }, [loadReports])

  const loadBudget = useCallback(() => supabase.from('vw_work_order_budget_status').select('*').eq('work_order_id', order.id).maybeSingle()
    .then(({ data, error }) => { if (error) toast.error(`No se pudo cargar el presupuesto: ${error.message}`); else setBudget(data as BudgetStatus | null) }), [order.id])
  const loadEvents = useCallback(() => supabase.from('maintenance_work_order_events').select('id, evento, estado_anterior, estado_nuevo, detalle, metadata, created_at, created_by')
    .eq('work_order_id', order.id).order('created_at', { ascending: false }).limit(200)
    .then(({ data, error }) => { if (error) toast.error(`No se pudo cargar la bitácora: ${error.message}`); else setEvents((data || []) as WorkOrderEvent[]) }), [order.id])
  useEffect(() => { void loadBudget(); void loadEvents() }, [loadBudget, loadEvents])

  const [warrantyReview, setWarrantyReview] = useState<ActiveWarranty[] | null>(null)

  const rpc = async (fn: string, args: Record<string, unknown>, okMsg?: string) => {
    setBusy(true)
    const { data, error } = await supabase.rpc(fn, args)
    setBusy(false)
    if (error || (data && data.success === false)) {
      // Regla F10: antes de autorizar el gasto se revisan las garantías vigentes de la unidad
      if (error?.message?.startsWith('GARANTIA_ACTIVA')) {
        const { data: ws } = await supabase.from('vw_active_warranties').select('id, warranty_kind, scope, provider_name, expires_at, km_remaining').eq('vehicle_id', order.vehicle_id)
        setWarrantyReview((ws || []) as ActiveWarranty[])
        return false
      }
      toast.error(error?.message || data?.error || 'Operación rechazada')
      return false
    }
    toast.success(okMsg || data?.message || 'Actualizado')
    onChanged()
    return true
  }

  const transition = (status: WoStatus) => {
    setTransitionForm({ status, notes: status === 'TERMINADA' ? order.activities_performed || '' : '' })
    setReserved(status === 'CERRADA' ? null : [])
    if (status === 'CERRADA') void supabase.from('spare_part_reservations').select('spare_part_id, quantity, consumed, spare_parts(internal_code, name)')
      .eq('work_order_id', order.id).eq('status', 'ACTIVA').then(({ data }) => setReserved(((data || []) as unknown as { spare_part_id: string; quantity: number; consumed: number | null; spare_parts: { internal_code: string; name: string } | null }[])
        .map(r => ({ part_id: r.spare_part_id, label: r.spare_parts ? `${r.spare_parts.internal_code} · ${r.spare_parts.name}` : r.spare_part_id, pending: Number(r.quantity) - Number(r.consumed || 0), use: false, qty: String(Number(r.quantity) - Number(r.consumed || 0)) }))
        .filter(r => r.pending > 0)), () => setReserved([]))
  }

  const submitTransition = async () => {
    const status = transitionForm.status
    if (!status) return
    const needsNote = ['CANCELADA', 'TERMINADA'].includes(status)
    if (needsNote && !transitionForm.notes.trim()) return toast.error(status === 'CANCELADA' ? 'El motivo de cancelación es obligatorio' : 'Registre las actividades realizadas')
    let success = false
    if (status === 'EN_ESPERA') {
      success = await rpc('work_order_wait_start', { p_work_order_id: order.id, p_reason: waitReason, p_notes: transitionForm.notes.trim() || null })
    } else if (status === 'EN_PROCESO' && order.status === 'EN_ESPERA') {
      success = await rpc('work_order_wait_end', { p_work_order_id: order.id, p_notes: transitionForm.notes.trim() || null })
    } else if (status === 'CERRADA') {
      if ((reserved || []).some(r => r.use && !(Number(r.qty) > 0 && Number(r.qty) <= r.pending))) return toast.error('Revise las cantidades de repuestos: deben ser mayores que 0 y no superar lo reservado')
      success = await rpc('complete_maintenance_order', { p_order_id: order.id, p_used_parts: (reserved || []).filter(r => r.use && Number(r.qty) > 0).map(r => ({ part_id: r.part_id, quantity: Number(r.qty) })), p_closing_notes: transitionForm.notes.trim() || null }, 'OT cerrada; se validó la elegibilidad de la unidad')
    } else {
      if (status === 'TERMINADA' && necesitaLectura) {
        const v = Number(lecturaValor)
        if (!lecturaValor || !(v > 0)) return toast.error(`Registre la lectura al fin técnico (${porHoras ? 'horómetro' : 'odómetro'}): con ella se reinicia el plan preventivo`)
        if (lecturaActual != null && v < Number(lecturaActual)) return toast.error(`La lectura no puede ser menor que la registrada (${Number(lecturaActual).toLocaleString('es-PE')})`)
        if (lecturaActual == null || v > Number(lecturaActual)) {
          const { data, error } = await supabase.rpc('register_asset_reading', { p_vehicle_plate: order.vehicle_plate, p_odometer: porHoras ? null : v, p_hours: porHoras ? v : null, p_source: 'MANTENIMIENTO', p_notes: `Fin técnico ${order.ot_code}` })
          if (error || !data?.success) return toast.error('No se pudo guardar la lectura: ' + (error?.message || data?.error || 'sin detalle'))
          if (data.status === 'REQUIERE_AUDITORIA') return toast.error(data.message || 'La lectura quedó para revisión y no actualiza la unidad; revise el valor antes de terminar')
          // La unidad ya tiene esta lectura: un reintento no la vuelve a registrar
          setActual(a => ({ km: porHoras ? a?.km ?? null : v, h: porHoras ? v : a?.h ?? null }))
        }
      }
      success = await rpc('transition_work_order', { p_work_order_id: order.id, p_new_status: status, p_notes: transitionForm.notes.trim() || null }, `OT ${order.ot_code} → ${status}`)
    }
    if (success) { setTransitionForm({ status: null, notes: '' }); loadLifecycle() }
  }

  const generateReport = async (kind: MaintenanceReportKind) => {
    if (kind === 'CIERRE' && order.status !== 'CERRADA') return toast.error('El informe de cierre se emite después de cerrar la OT')
    if (kind === 'PREVIO' && locked) return toast.error('La OT ya finalizó; no se emite informe previo')
    setBusy(true)
    try {
      const { blob, snapshot } = await buildMaintenanceWorkOrderReport(order, costs, kind)
      const fileName = `${kind.toLowerCase()}-${Date.now()}-${crypto.randomUUID()}.pdf`
      const storagePath = `ot/${order.id}/reports/${kind}/${fileName}`
      const { error: uploadError } = await supabase.storage.from('evidence').upload(storagePath, blob, { contentType: 'application/pdf', upsert: false })
      if (uploadError) throw new Error(uploadError.message)
      const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
      const sha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
      const { data, error } = await supabase.rpc('register_maintenance_work_order_report', {
        p_work_order_id: order.id, p_report_type: kind, p_storage_path: storagePath, p_content_snapshot: snapshot, p_sha256: sha256,
      })
      if (error || data?.success === false) throw new Error(error?.message || data?.error || 'No se pudo registrar la versión')
      const link = document.createElement('a')
      link.href = URL.createObjectURL(blob)
      link.download = `${order.ot_code}-${kind}-v${data.version}.pdf`
      link.click()
      URL.revokeObjectURL(link.href)
      toast.success(`Informe ${kind.toLowerCase()} v${data.version} emitido y guardado en el expediente`)
      await loadReports()
      onChanged()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo generar el informe')
    } finally {
      setBusy(false)
    }
  }

  const saveTechnical = async () => {
    setBusy(true)
    const { error } = await supabase.from('maintenance_work_orders').update({ diagnostic, tasks }).eq('id', order.id)
    setBusy(false)
    if (error) return toast.error(error.message)
    toast.success('Diagnóstico y tareas guardados'); onChanged()
  }

  const setAssignment = async (field: 'responsible_id' | 'mechanic_id' | 'provider_id', value: string) => {
    const { error } = await supabase.from('maintenance_work_orders').update({ [field]: value || null }).eq('id', order.id)
    if (error) return toast.error(error.message)
    onChanged()
  }

  const saveWorkshop = async (value: string) => {
    const { error } = await supabase.from('maintenance_work_orders').update({ workshop_name: value || null }).eq('id', order.id)
    if (error) return toast.error('No se pudo guardar el taller: ' + error.message)
    toast.success(value ? `Taller: ${value}` : 'Taller quitado')
    loadLifecycle()
  }

  const addCost = async (e: React.FormEvent) => {
    e.preventDefault()
    const amount = Number(costForm.amount)
    if (!(amount >= 0)) return toast.error('Monto inválido')
    // Monto sin IGV en soles en la columna de su etapa; el servidor calcula el costo real (facturado o autorizado)
    const stageAmounts = costForm.stage === 'PAGADO' ? { invoiced_amount: amount, paid_amount: amount } : { [STAGE_COLUMN[costForm.stage]]: amount }
    const { error } = await supabase.from('work_order_costs').insert({
      work_order_id: order.id, cost_type: costForm.cost_type, amount: 0, ...stageAmounts,
      igv_amount: Number(costForm.igv) || 0, currency: costForm.currency,
      original_amount: costForm.currency === 'PEN' ? null : Number(costForm.original_amount) || null,
      exchange_rate: costForm.currency === 'PEN' ? null : Number(costForm.exchange_rate) || null,
      description: costForm.description || null, document_number: costForm.document_number || null,
      provider_id: costForm.cost_type === 'SERVICIOS' ? order.provider_id : null,
    })
    if (error) return toast.error(error.message)
    setCostForm({ cost_type: 'MANO_OBRA', stage: 'FACTURADO', amount: '', igv: '', currency: 'PEN', original_amount: '', exchange_rate: '', description: '', document_number: '' })
    loadCosts(); loadBudget(); onChanged()
  }

  // Avanza la línea a una etapa posterior (p. ej. de autorizado a facturado) sin crear otra línea: no se suman
  const advanceCost = async (line: CostLine, stage: CostStage) => {
    const value = prompt(`Monto ${stage.toLowerCase()} sin IGV (S/)`, String(line.amount || ''))
    if (value == null) return
    const amount = Number(value)
    if (!(amount >= 0)) return toast.error('Monto inválido')
    const patch: Record<string, number | null> = { [STAGE_COLUMN[stage]]: amount }
    if (stage === 'PAGADO' && line.invoiced_amount == null) patch.invoiced_amount = amount
    if (stage === 'FACTURADO' || stage === 'PAGADO') {
      const igv = prompt('IGV de la factura (S/), aparte del costo', String(line.igv_amount || 0))
      if (igv != null) patch.igv_amount = Number(igv) || 0
    }
    const { error } = await supabase.from('work_order_costs').update(patch).eq('id', line.id)
    if (error) return toast.error(error.message)
    loadCosts(); loadBudget(); onChanged()
  }

  const removeCost = async (line: CostLine) => {
    const { error } = await supabase.from('work_order_costs').delete().eq('id', line.id)
    if (error) return toast.error(error.message)
    setCostToRemove(null); loadCosts(); loadBudget(); onChanged()
  }

  const requestBudget = async (e: React.FormEvent) => {
    e.preventDefault()
    const result = await rpc('request_work_order_budget', { p_work_order_id: order.id, p_budget_amount: Number(budgetForm.amount), p_reason: budgetForm.reason }, 'Solicitud de presupuesto enviada a aprobación')
    if (result) { setBudgetForm({ amount: '', reason: '' }); await loadBudget(); await loadEvents() }
  }

  const decideBudget = async (decision: 'APROBADA' | 'RECHAZADA') => {
    if (!budget?.pending_request_id) return
    if (decision === 'RECHAZADA' && !budgetDecisionNotes.trim()) return toast.error('Indique el motivo del rechazo')
    const result = await rpc('decide_work_order_budget', { p_request_id: budget.pending_request_id, p_decision: decision, p_notes: budgetDecisionNotes.trim() || null }, decision === 'APROBADA' ? 'Presupuesto aprobado' : 'Solicitud rechazada')
    if (result) { setBudgetDecisionNotes(''); await loadBudget(); await loadEvents() }
  }

  const consumePart = async (e: React.FormEvent) => {
    e.preventDefault()
    if (await rpc('consume_work_order_part', { p_work_order_id: order.id, p_spare_part_id: partForm.part_id, p_quantity: Number(partForm.quantity), p_notes: null }, 'Repuesto consumido y descontado del stock')) {
      setPartForm({ part_id: '', quantity: '1' }); loadCosts()
    }
  }

  const uploadEvidence = async (file: File) => {
    setBusy(true)
    const path = `ot/${order.id}/${Date.now()}-${file.name.replace(/[^\w.-]/g, '_')}`
    const { error: upErr } = await supabase.storage.from('evidence').upload(path, file, { contentType: file.type })
    if (upErr) { setBusy(false); return toast.error(upErr.message) }
    const url = supabase.storage.from('evidence').getPublicUrl(path).data.publicUrl
    const { error } = await supabase.from('maintenance_work_orders').update({ evidence_urls: [...(order.evidence_urls || []), url] }).eq('id', order.id)
    setBusy(false)
    if (error) return toast.error(error.message)
    toast.success('Evidencia adjuntada'); onChanged()
  }

  type Act = [WoStatus, string, React.ReactNode]
  const waitAction: Act[] = openWait ? [] : [['EN_ESPERA', 'Registrar espera', <PauseCircle key="w" className="w-4 h-4" />]]
  const actions: Partial<Record<WoStatus, Act[]>> = {
    BORRADOR: [['APROBADA', 'Aprobar', <CheckCircle2 key="a" className="w-4 h-4" />], ...waitAction, ['CANCELADA', 'Cancelar', <XCircle key="c" className="w-4 h-4" />]],
    APROBADA: [['PROGRAMADA', 'Programar', <ClipboardList key="p" className="w-4 h-4" />], ['EN_PROCESO', 'Iniciar', <PlayCircle key="i" className="w-4 h-4" />], ...waitAction, ['CANCELADA', 'Cancelar', <XCircle key="c" className="w-4 h-4" />]],
    PROGRAMADA: [['EN_PROCESO', 'Iniciar', <PlayCircle key="i" className="w-4 h-4" />], ...waitAction, ['CANCELADA', 'Cancelar', <XCircle key="c" className="w-4 h-4" />]],
    EN_PROCESO: [['EN_ESPERA', 'En espera', <PauseCircle key="e" className="w-4 h-4" />], ['TERMINADA', 'Fin técnico', <Flag key="t" className="w-4 h-4" />]],
    EN_ESPERA: [['EN_PROCESO', 'Reanudar', <PlayCircle key="r" className="w-4 h-4" />], ['CANCELADA', 'Cancelar', <XCircle key="c" className="w-4 h-4" />]],
    // Verificar: Administrador, Jefe de Distribución o quien tenga mantenimiento-liberacion; quien ejecutó no (salvo Administrador)
    TERMINADA: [...(canVerifyThis ? [['VALIDACION', 'Verificar', <ShieldCheck key="v" className="w-4 h-4" />] as Act] : []), ['EN_PROCESO', 'Reabrir (retrabajo)', <PlayCircle key="r" className="w-4 h-4" />]],
    VALIDACION: [['EN_PROCESO', 'Retrabajo', <PlayCircle key="r" className="w-4 h-4" />]],
  }
  const field = 'border rounded-lg px-2 py-1.5 text-sm'

  return (
    <Modal isOpen onClose={onClose} title={`${order.ot_code} · ${order.vehicle_plate}`} maxWidth="max-w-4xl">
      <div className="space-y-5 text-sm max-h-[75vh] overflow-y-auto pr-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`px-2 py-1 rounded-full text-xs font-semibold ${STATUS_STYLE[order.status]}`}>{order.status.replace('_', ' ')}</span>
          <span className="text-slate-500">{order.order_type} · prioridad {order.priority} · origen {order.source_type || 'MANUAL'}{order.plan_name ? ` · plan ${order.plan_name}` : ''}</span>
          {order.linked_requests > 0 && <span className="text-slate-500">· {order.linked_requests} falla(s) vinculada(s)</span>}
          {canOpen(FALLAS_PATH) && linkedFaults.filter(f => !['CERRADA', 'DESCARTADA'].includes(f.status)).map(f => <Link key={f.id} href={fallaHref(f.id)} className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800 hover:underline">{f.incident_code || 'Falla'} →</Link>)}
          {canOpen(FICHA_PATH) && <Link href={fichaHref(order.vehicle_plate)} className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700 hover:underline">Ficha de {order.vehicle_plate} →</Link>}
        </div>
        <nav className="flex flex-wrap gap-1 border-b" aria-label="Secciones de la orden de trabajo">
          {([['resumen', 'Resumen'], ['alcance', 'Taller y programación'], ['trabajos', 'Diagnóstico y trabajos'], ['costos', 'Costos y aprobaciones'], ['documentos', 'Evidencias e informes'], ['historial', 'Historial y cierre']] as const).map(([key, title]) => (
            <button key={key} type="button" onClick={() => setActiveTab(key)} className={`border-b-2 px-3 py-2 text-xs font-medium ${activeTab === key ? 'border-[#1F1D1B] text-[#1F1D1B]' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>{title}</button>
          ))}
        </nav>

        {!locked && (
          <div className="flex flex-wrap gap-2">
            {(actions[order.status] || []).filter(([st]) => canConsume || (canVerifyThis && (st === 'VALIDACION' || (order.status === 'VALIDACION' && st === 'EN_PROCESO')))).map(([st, label, icon]) => (
              <button key={st} disabled={busy} onClick={() => transition(st)}
                className={`px-3 py-1.5 rounded-lg border text-sm flex items-center gap-1 ${st === 'CANCELADA' ? 'text-red-600 border-red-200' : 'text-slate-700'}`}>
                {icon}{label}
              </button>
            ))}
            {order.status === 'VALIDACION' && canVerifyThis && (
              <button disabled={busy} onClick={() => transition('CERRADA')} className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-sm flex items-center gap-1">
                <Lock className="w-4 h-4" /> Cerrar y liberar
              </button>
            )}
            {openWait && order.status !== 'EN_ESPERA' && openWait.reason !== 'VERIFICACION' && (
              <button disabled={busy} onClick={() => void rpc('work_order_wait_end', { p_work_order_id: order.id, p_notes: null }).then(ok => { if (ok) loadLifecycle() })} className="px-3 py-1.5 rounded-lg border text-sm flex items-center gap-1 text-slate-700">
                <PlayCircle className="w-4 h-4" /> Terminar espera ({openWait.reason.toLowerCase()})
              </button>
            )}
            {(order.status === 'TERMINADA' || order.status === 'VALIDACION') && !canVerifyThis && (
              <p role="status" className="w-full rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                La unidad sigue en {order.vehicle_status} y no se puede programar hasta que el Administrador, el Jefe de Distribución o quien tenga el permiso de liberación {order.status === 'TERMINADA' ? 'verifique y luego cierre' : 'cierre'} la OT (Cerrar y liberar).
                {isExecutor && canVerify && ' Usted ejecutó esta OT, así que debe hacerlo otra persona con ese permiso o el Administrador.'}
              </p>
            )}
          </div>
        )}

        {transitionForm.status && <div className="space-y-3 rounded-xl border border-blue-200 bg-blue-50 p-4">
          <div className="font-semibold text-blue-950">{transitionForm.status === 'CERRADA' ? 'Cierre técnico de la OT' : `Confirmar transición a ${transitionForm.status.replace(/_/g, ' ')}`}</div>
          <p className="text-xs text-blue-900">{transitionForm.status === 'CERRADA' ? 'Solo una unidad APTO se libera; si queda apta con observación, seguirá OBSERVADA hasta liberarla. El informe de cierre se emitirá después de confirmar.' : 'El motivo o las actividades quedarán en la bitácora de la orden.'}</p>
          {transitionForm.status === 'EN_ESPERA' && <label className="block text-xs text-blue-950">Motivo de la espera
            <select className="mt-1 w-full rounded-lg border border-blue-200 bg-white px-3 py-2 text-sm" value={waitReason} onChange={e => setWaitReason(e.target.value)}>
              {WAIT_REASONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select></label>}
          {transitionForm.status === 'CERRADA' && reserved && reserved.length > 0 && <div className="rounded-lg border border-blue-200 bg-white p-3 text-xs text-blue-950">
            <div className="mb-1 font-semibold">Repuestos reservados sin consumir</div>
            <p className="mb-2 text-slate-600">{canConsume ? 'Marque los que se usaron: se descuentan del almacén al cerrar. Los no marcados vuelven a estar disponibles.' : 'Al cerrar, estas reservas se liberan. Si se usaron, pida a quien ejecuta la OT que los consuma en la pestaña de costos antes del cierre.'}</p>
            {reserved.map((r, i) => <label key={r.part_id} className="flex items-center gap-2 py-0.5">
              <input type="checkbox" disabled={!canConsume} checked={r.use} onChange={e => setReserved(rs => (rs || []).map((x, j) => j === i ? { ...x, use: e.target.checked } : x))} />
              <span className="flex-1">{r.label}</span>
              <input type="number" min={0.01} max={r.pending} step="0.01" disabled={!r.use} aria-label={`Cantidad usada de ${r.label}`} className="w-20 rounded border px-2 py-0.5" value={r.qty} onChange={e => setReserved(rs => (rs || []).map((x, j) => j === i ? { ...x, qty: e.target.value } : x))} />
              <span className="text-slate-500">de {r.pending}</span>
            </label>)}
          </div>}
          {transitionForm.status === 'TERMINADA' && necesitaLectura && <label className="block rounded-lg border border-blue-200 bg-white p-3 text-xs text-blue-950">
            <span className="mb-1 block font-semibold">Lectura al fin técnico ({porHoras ? 'horómetro, h' : 'odómetro, km'}) *</span>
            <input type="number" min={0} step={porHoras ? 1 : 1} className="w-40 rounded border px-2 py-1 text-sm" value={lecturaValor} onChange={e => setLecturaCierre(e.target.value)} aria-label="Lectura al fin técnico" />
            <span className="ml-2 text-slate-500">{lecturaActual != null ? `registrada: ${Number(lecturaActual).toLocaleString('es-PE')}` : 'sin lectura registrada'} · al cerrar la OT, el plan se reinicia con este valor</span>
          </label>}
          <textarea rows={3} className="w-full rounded-lg border border-blue-200 bg-white px-3 py-2 text-sm" value={transitionForm.notes} onChange={e => setTransitionForm({ ...transitionForm, notes: e.target.value })}
            placeholder={transitionForm.status === 'CANCELADA' ? 'Motivo obligatorio de cancelación' : transitionForm.status === 'TERMINADA' ? 'Actividades realizadas' : transitionForm.status === 'EN_ESPERA' ? 'Detalle de la espera (opcional)' : 'Observación de la transición (opcional)'} />
          <div className="flex justify-end gap-2"><button type="button" className="rounded-lg border bg-white px-3 py-1.5" onClick={() => setTransitionForm({ status: null, notes: '' })}>Volver</button><button type="button" disabled={busy || reserved === null} onClick={() => void submitTransition()} className="rounded-lg bg-[#1F1D1B] px-3 py-1.5 text-white disabled:opacity-50">{busy ? 'Procesando…' : transitionForm.status === 'CERRADA' ? 'Confirmar cierre' : 'Confirmar cambio'}</button></div>
        </div>}

        {activeTab === 'resumen' && order.status === 'CERRADA' && order.release_result?.eligibility && (
          <div className={`rounded-lg p-3 text-sm ${order.release_result.eligibility.status === 'NO_APTO' ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-700'}`}>
            Elegibilidad al cierre: <b>{order.release_result.eligibility.status}</b>
            {order.release_result.eligibility.motives?.length ? ` — ${order.release_result.eligibility.motives.join('; ')}` : ''}
          </div>
        )}
        {activeTab === 'resumen' && order.cancel_reason && <div className="rounded-lg p-3 bg-red-50 text-red-700">Cancelada: {order.cancel_reason}</div>}
        {activeTab === 'resumen' && (order.rework_count > 0 || order.warranty_decision) && (
          <div className="text-xs text-slate-600 flex flex-wrap gap-3">
            {order.rework_count > 0 && <span className="text-amber-700 font-semibold">Retrabajos: {order.rework_count}</span>}
            {order.warranty_decision && <span>Garantías: {order.warranty_decision.replace(/_/g, ' ')}{order.warranty_notes ? ` — ${order.warranty_notes}` : ''}</span>}
          </div>
        )}
        {warrantyReview && activeTab === 'resumen' && (
          <WarrantyReview warranties={warrantyReview} onCancel={() => setWarrantyReview(null)}
            onDecide={async (decision, notes, w) => {
              const ok = await rpc('review_work_order_warranty', { p_work_order_id: order.id, p_decision: decision, p_notes: notes, p_warranty_kind: w?.warranty_kind ?? null, p_warranty_id: w?.id ?? null }, 'Garantías revisadas')
              if (ok) { setWarrantyReview(null); rpc('transition_work_order', { p_work_order_id: order.id, p_new_status: 'APROBADA', p_notes: null }, `OT ${order.ot_code} aprobada`) }
            }} />
        )}
        {activeTab === 'resumen' && order.status === 'CERRADA' && order.provider_id && !order.evaluated_at && (
          <ProviderEvaluation onEvaluate={(score, notes) => rpc('evaluate_provider_work', { p_work_order_id: order.id, p_score: score, p_notes: notes }, 'Evaluación del proveedor registrada')} />
        )}
        {activeTab === 'resumen' && order.evaluated_at && <div className="text-xs text-slate-600">Evaluación del proveedor: {order.provider_evaluation_score}/5</div>}

        {activeTab === 'resumen' && <>
        <p className="whitespace-pre-wrap text-slate-800">{order.description}</p>
        <div className="grid md:grid-cols-4 gap-3">
          <Info label="Inicio indisponibilidad" value={order.downtime_start ? format(new Date(order.downtime_start), 'dd/MM/yyyy HH:mm') : '—'} />
          <Info label="Fin indisponibilidad" value={order.downtime_end ? format(new Date(order.downtime_end), 'dd/MM/yyyy HH:mm') : '—'} />
          <Info label="Horas fuera de servicio" value={order.downtime_hours != null ? Number(order.downtime_hours).toFixed(1) : '—'} />
          <Info label="Aprobada" value={order.approved_at ? format(new Date(order.approved_at), 'dd/MM/yyyy HH:mm') : '—'} />
          <Info label="Fin técnico" value={life?.finished_at ? format(new Date(life.finished_at), 'dd/MM/yyyy HH:mm') : '—'} />
          <Info label="Verificada" value={life?.validated_at ? format(new Date(life.validated_at), 'dd/MM/yyyy HH:mm') : '—'} />
          <Info label="Vencimiento original" value={life && (life.due_date || life.due_km != null || life.due_hours != null) ? [life.due_date, life.due_km != null ? `${Number(life.due_km).toLocaleString('es-PE')} km` : null, life.due_hours != null ? `${life.due_hours} h` : null].filter(Boolean).join(' · ') : '—'} />
          <Info label="Cumplimiento" value={life?.preventive_compliance ? life.preventive_compliance.replace('_', ' ') : '—'} />
        </div>
        {waits.length > 0 && <div className="rounded-lg border p-3">
          <div className="mb-1 text-xs font-semibold text-slate-600">Esperas</div>
          <ul className="space-y-0.5 text-xs text-slate-700">{waits.map(w => <li key={w.id}><b>{w.reason}</b> · {format(new Date(w.started_at), 'dd/MM HH:mm')} → {w.ended_at ? format(new Date(w.ended_at), 'dd/MM HH:mm') : 'abierta'}{w.notes ? ` · ${w.notes}` : ''}</li>)}</ul>
        </div>}
        </>}

        {activeTab === 'alcance' && <section className="space-y-4">
        <h3 className="font-semibold">Responsables, proveedor y programación</h3>
        <div className="grid md:grid-cols-3 gap-3">
          {([['responsible_id', 'Responsable', staff.supervisors, life?.responsible_id, order.responsible_name], ['mechanic_id', 'Mecánico', staff.mechanics, life?.mechanic_id, order.mechanic_name], ['provider_id', 'Proveedor', providers, order.provider_id, order.provider_name]] as const).map(([key, label, opts, currentId, currentName]) => key === 'mechanic_id' && order.provider_id ? (
            <div key={key} className="text-xs text-slate-500">Mecánico (contacto del taller)
              <div className={`${field} mt-1 w-full bg-slate-50 text-slate-700`}>{providers.find(p => p.id === order.provider_id)?.hint || currentName || 'Sin contacto registrado'}</div>
            </div>
          ) : (
            <label key={key} className="text-xs text-slate-500">{label}
              {/* Controlado por el id guardado: elegir la misma persona no la borra y «Sin asignar» la quita a propósito */}
              <select disabled={locked || !canConsume || assigning || (key !== 'provider_id' && !life)} className={`${field} w-full mt-1`} value={currentId || ''}
                onChange={e => { setAssigning(true); void setAssignment(key, e.target.value).then(loadLifecycle).finally(() => setAssigning(false)) }}>
                <option value="">Sin asignar</option>
                {currentId && !opts.some(o => o.id === currentId) && <option value={currentId}>{currentName || 'Asignado'} (actual)</option>}
                {opts.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
              </select>
            </label>
          ))}
        </div>
        <label className="block text-xs text-slate-500">Taller donde se atiende
          <input key={life?.workshop_name ?? ''} disabled={locked || !canConsume || !life} maxLength={120} className={`${field} mt-1 w-full`} defaultValue={life?.workshop_name ?? ''} placeholder="Taller propio o nombre del taller no registrado como proveedor"
            onBlur={e => { const v = e.target.value.trim(); if (v !== (life?.workshop_name ?? '')) void saveWorkshop(v) }} />
        </label>
        <div className="grid gap-3 md:grid-cols-3"><Info label="Fecha de inicio" value={order.start_date || '—'} /><Info label="Fin estimado" value={order.estimated_end_date || '—'} /><Info label="Proveedor / taller" value={order.provider_name || life?.workshop_name || 'Taller propio / no asignado'} /></div>
        </section>}

        {activeTab === 'trabajos' && <section className="space-y-2">
          <h3 className="font-semibold flex items-center gap-2"><Wrench className="w-4 h-4" />Diagnóstico y tareas</h3>
          <textarea disabled={locked || !canConsume} className={`${field} w-full`} rows={2} value={diagnostic} onChange={e => setDiagnostic(e.target.value)} placeholder="Diagnóstico técnico" />
          <ul className="space-y-1">
            {tasks.map((t, i) => (
              <li key={i} className="flex items-center gap-2">
                <input type="checkbox" disabled={locked || !canConsume} checked={t.done} onChange={() => setTasks(tasks.map((x, j) => j === i ? { ...x, done: !x.done } : x))} />
                <span className={t.done ? 'line-through text-slate-400' : ''}>{t.text}</span>
              </li>
            ))}
          </ul>
          {!locked && canConsume && (
            <div className="flex gap-2">
              <input className={`${field} flex-1`} value={newTask} onChange={e => setNewTask(e.target.value)} placeholder="Nueva tarea" />
              <button type="button" className="px-3 border rounded-lg" onClick={() => { if (newTask.trim()) { setTasks([...tasks, { text: newTask.trim(), done: false }]); setNewTask('') } }}>Agregar</button>
              <button type="button" disabled={busy} onClick={saveTechnical} className="px-3 bg-[#1F1D1B] text-white rounded-lg">Guardar</button>
            </div>
          )}
          {order.activities_performed && <p className="text-slate-600"><b>Actividades:</b> {order.activities_performed}</p>}
        </section>}

        {activeTab === 'costos' && <section className="space-y-3">
          <h3 className="font-semibold">Presupuesto aprobado y costos ejecutados</h3>
          <div className={`grid grid-cols-2 gap-2 rounded-lg border p-3 md:grid-cols-4 ${budget?.over_budget ? 'border-red-300 bg-red-50' : 'bg-slate-50'}`}>
            <Info label="Presupuesto aprobado" value={budget?.approved_budget == null ? 'Pendiente' : money(budget.approved_budget)} />
            <Info label="Costo real" value={money(budget?.actual_cost ?? order.total_cost)} />
            <Info label="Disponible" value={budget?.remaining_budget == null ? '—' : money(budget.remaining_budget)} />
            <Info label="Solicitud pendiente" value={budget?.pending_budget == null ? 'Ninguna' : money(budget.pending_budget)} />
          </div>
          {budget?.pending_request_id && <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
            <p className="text-sm"><b>Revisión requerida:</b> {budget.pending_reason}</p>
            <textarea className={`${field} bg-white`} rows={2} placeholder="Observación de aprobación o motivo obligatorio de rechazo" value={budgetDecisionNotes} onChange={e => setBudgetDecisionNotes(e.target.value)} />
            <div className="flex gap-2"><button type="button" disabled={busy} onClick={() => void decideBudget('APROBADA')} className="rounded-lg bg-emerald-700 px-3 py-1.5 text-sm text-white">Aprobar presupuesto</button><button type="button" disabled={busy || !budgetDecisionNotes.trim()} onClick={() => void decideBudget('RECHAZADA')} className="rounded-lg border border-red-300 px-3 py-1.5 text-sm text-red-700">Rechazar</button></div>
          </div>}
          {!locked && canConsume && <form onSubmit={requestBudget} className="flex flex-wrap gap-2 rounded-lg border p-3">
            <input required type="number" min={0} step="0.01" className={`${field} w-36`} placeholder="Monto S/" value={budgetForm.amount} onChange={e => setBudgetForm({ ...budgetForm, amount: e.target.value })} />
            <input required className={`${field} min-w-48 flex-1`} placeholder="Sustento del presupuesto o ampliación" value={budgetForm.reason} onChange={e => setBudgetForm({ ...budgetForm, reason: e.target.value })} />
            <button disabled={busy} className="rounded-lg bg-[#1F1D1B] px-3 py-1.5 text-sm text-white">Solicitar aprobación</button>
          </form>}
          <p className="text-xs text-slate-500">La OT requiere presupuesto aprobado por el Jefe de Distribución para autorizarse. Los costos van sin IGV en soles: el costo real es lo facturado, o lo autorizado mientras no haya factura (no se suman); estimados y cotizaciones no cuentan como costo.</p>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
            <Info label="Mano de obra" value={money(order.labor_cost)} /><Info label="Repuestos" value={money(order.parts_cost)} />
            <Info label="Servicios" value={money(order.services_cost)} /><Info label="Total" value={money(order.total_cost)} />
          </div>
          <DataTable className="whitespace-nowrap w-full text-xs">
            <thead><tr><th className="text-left">Tipo</th><th className="text-left">Concepto</th><th className="text-right">Cant.</th><th className="text-left">Documento</th><th className="text-left">Etapa</th><th className="text-left">Moneda orig.</th><th className="text-right">T. cambio</th>
              <th className="text-right">Importe</th><th className="text-right">En etapa</th><th className="text-right">IGV</th><th aria-label="Avanzar etapa" /><th aria-label="Eliminar" /></tr></thead>
            <tbody className="divide-y">
              {costs.map(c => (
                <tr key={c.id}>
                  <td className="py-1.5">{c.cost_type.replace('_', ' ')}</td>
                  <td className="py-1.5 text-slate-600"><Cut max="max-w-48">{c.description || '—'}</Cut></td>
                  <td className="py-1.5 text-right">{c.quantity || '—'}</td><td className="py-1.5">{c.document_number || '—'}</td>
                  <td className="py-1.5"><span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">{c.stage}</span></td>
                  <td className="py-1.5 text-slate-500">{c.currency !== 'PEN' ? `${c.currency} ${c.original_amount}` : '—'}</td><td className="py-1.5 text-right text-slate-500">{c.currency !== 'PEN' ? c.exchange_rate : '—'}</td>
                  <td className="py-1.5 text-right">{money(c.amount)}</td>
                  <td className="py-1.5 text-right text-slate-500">{Number(c.amount) === 0 && c[STAGE_COLUMN[c.stage]] != null ? money(Number(c[STAGE_COLUMN[c.stage]])) : '—'}</td>
                  <td className="py-1.5 text-right text-slate-500">{c.igv_amount > 0 ? money(c.igv_amount) : '—'}</td>
                  <td className="py-1.5 text-right">
                    {!locked && canConsume && c.cost_type !== 'REPUESTOS' && c.stage !== 'PAGADO' && <select aria-label="Avanzar etapa" className="rounded border px-1 py-0.5 text-[11px]" value="" onChange={e => { if (e.target.value) void advanceCost(c, e.target.value as CostStage) }}>
                      <option value="">Etapa…</option>
                      {COST_STAGES.slice(COST_STAGES.indexOf(c.stage) + 1).map(st => <option key={st} value={st}>{st.toLowerCase()}</option>)}
                    </select>}
                  </td>
                  <td className="py-1.5 text-right w-8">
                    {!locked && canConsume && c.cost_type !== 'REPUESTOS' && <button onClick={() => setCostToRemove(c)} className="text-red-500"><Trash2 className="w-3.5 h-3.5" /></button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
          {!locked && canConsume && (
            <>
              <form onSubmit={addCost} className="flex flex-wrap gap-2">
                <select className={field} value={costForm.cost_type} onChange={e => setCostForm({ ...costForm, cost_type: e.target.value })}>
                  <option value="MANO_OBRA">Mano de obra</option><option value="SERVICIOS">Servicio externo</option><option value="OTROS">Otros</option>
                </select>
                <select aria-label="Etapa del costo" className={field} value={costForm.stage} onChange={e => setCostForm({ ...costForm, stage: e.target.value as CostStage })}>
                  {COST_STAGES.map(st => <option key={st} value={st}>{st.charAt(0) + st.slice(1).toLowerCase()}</option>)}
                </select>
                <input required type="number" min={0} step="0.01" className={`${field} w-32`} placeholder="Monto sin IGV S/" value={costForm.amount} onChange={e => setCostForm({ ...costForm, amount: e.target.value })} />
                <input type="number" min={0} step="0.01" className={`${field} w-24`} placeholder="IGV S/" value={costForm.igv} onChange={e => setCostForm({ ...costForm, igv: e.target.value })} />
                <select aria-label="Moneda original" className={field} value={costForm.currency} onChange={e => setCostForm({ ...costForm, currency: e.target.value })}>
                  <option value="PEN">PEN</option><option value="USD">USD</option><option value="EUR">EUR</option>
                </select>
                {costForm.currency !== 'PEN' && <>
                  <input required type="number" min={0} step="0.01" className={`${field} w-28`} placeholder={`Monto ${costForm.currency}`} value={costForm.original_amount} onChange={e => setCostForm({ ...costForm, original_amount: e.target.value })} />
                  <input required type="number" min={0.0001} step="0.0001" className={`${field} w-24`} placeholder="T. cambio" value={costForm.exchange_rate} onChange={e => setCostForm({ ...costForm, exchange_rate: e.target.value })} />
                </>}
                <input className={`${field} flex-1 min-w-40`} placeholder="Descripción" value={costForm.description} onChange={e => setCostForm({ ...costForm, description: e.target.value })} />
                <input className={`${field} w-32`} placeholder="N° comprobante" value={costForm.document_number} onChange={e => setCostForm({ ...costForm, document_number: e.target.value })} />
                <button className="px-3 border rounded-lg">Agregar costo</button>
              </form>
              <form onSubmit={consumePart} className="flex flex-wrap gap-2 items-center">
                <Package className="w-4 h-4 text-slate-400" />
                <select required className={`${field} flex-1 min-w-48`} value={partForm.part_id} onChange={e => setPartForm({ ...partForm, part_id: e.target.value })}>
                  <option value="">Repuesto del almacén…</option>
                  {parts.map(p => <option key={p.id} value={p.id}>{p.internal_code} · {p.name} (disp. {p.available ?? 0} / stock {p.current_stock ?? 0})</option>)}
                </select>
                <input required type="number" min={0.01} step="0.01" className={`${field} w-24`} value={partForm.quantity} onChange={e => setPartForm({ ...partForm, quantity: e.target.value })} />
                <button disabled={busy} className="px-3 border rounded-lg">Consumir</button>
                <button type="button" disabled={busy || !partForm.part_id} className="px-3 border rounded-lg"
                  onClick={() => rpc('reserve_work_order_part', { p_work_order_id: order.id, p_spare_part_id: partForm.part_id, p_quantity: Number(partForm.quantity) }, 'Repuesto reservado para esta OT')}>
                  Reservar
                </button>
              </form>
            </>
          )}
        </section>}

        {activeTab === 'documentos' && <section className="space-y-4">
          <div className="space-y-2"><h3 className="font-semibold">Evidencias de la orden</h3>
          <div className="flex flex-wrap gap-2">
            {(order.evidence_urls || []).map(url => (
              <a key={url} href={protectedFileHref(url)} target="_blank" rel="noreferrer" className="text-xs text-blue-600 underline break-all">{url.split('/').pop()}</a>
            ))}
            {!order.evidence_urls?.length && <span className="text-slate-400 text-xs">Sin evidencias</span>}
          </div>
          {!locked && canConsume && (
            <label className="inline-flex items-center gap-2 px-3 py-1.5 border rounded-lg cursor-pointer text-sm">
              <Upload className="w-4 h-4" /> Adjuntar foto/documento
              <input type="file" className="hidden" accept="image/*,application/pdf" onChange={e => e.target.files?.[0] && uploadEvidence(e.target.files[0])} />
            </label>
          )}
          </div>
          <div className="space-y-3 border-t pt-4">
            <div><h3 className="font-semibold">Informes técnicos PDF versionados</h3><p className="mt-1 text-xs text-slate-500">Cada emisión conserva una versión inmutable en el expediente de esta OT.</p></div>
            <div className="flex flex-wrap gap-2">
              {!locked && canConsume && <button disabled={busy} onClick={() => void generateReport('PREVIO')} className="inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm disabled:opacity-50"><FileText className="h-4 w-4" />Emitir informe previo</button>}
              {order.status === 'CERRADA' && <button disabled={busy} onClick={() => void generateReport('CIERRE')} className="inline-flex items-center gap-2 rounded-lg bg-[#1F1D1B] px-3 py-2 text-sm text-white disabled:opacity-50"><FileText className="h-4 w-4" />Emitir informe de cierre</button>}
            </div>
            {reports.length ? <DataTable className="whitespace-nowrap w-full text-xs"><thead className="bg-slate-50 text-left text-slate-500"><tr><th className="p-2">Tipo</th><th className="p-2">Versión</th><th className="p-2">Emitido</th><th className="p-2">Archivo</th></tr></thead><tbody className="divide-y">{reports.map(report => {
              const objectUrl = supabase.storage.from(report.storage_bucket).getPublicUrl(report.storage_path).data.publicUrl
              return <tr key={report.id}><td className="p-2">{report.report_type === 'PREVIO' ? 'Informe previo' : 'Informe de cierre'}</td><td className="p-2">v{report.version}</td><td className="p-2">{format(new Date(report.created_at), 'dd/MM/yyyy HH:mm')}</td><td className="p-2"><a href={protectedFileHref(objectUrl)} target="_blank" rel="noreferrer" className="text-blue-700 underline">Abrir PDF</a></td></tr>
            })}</tbody></DataTable> : <div className="rounded-lg border border-dashed p-5 text-center text-xs text-slate-500">Aún no se han emitido informes PDF.</div>}
          </div>
        </section>}

        {activeTab === 'historial' && <section className="space-y-3"><div><h3 className="font-semibold">Bitácora de la OT</h3><p className="text-xs text-slate-500">Estados, asignaciones, programación, presupuesto y cambios técnicos.</p></div>
          {events.length ? <ol className="space-y-2">{events.map(event => <li key={event.id} className="rounded-lg border p-3"><div className="flex flex-wrap justify-between gap-2"><b>{event.evento.replace(/_/g, ' ')}</b><time className="text-xs text-slate-500">{format(new Date(event.created_at), 'dd/MM/yyyy HH:mm')}</time></div>{(event.estado_anterior || event.estado_nuevo) && <div className="mt-1 text-xs text-slate-600">{event.estado_anterior || 'Inicio'} → {event.estado_nuevo || '—'}</div>}{event.detalle && <p className="mt-1 whitespace-pre-wrap text-sm text-slate-700">{event.detalle}</p>}</li>)}</ol> : <div className="rounded-lg border border-dashed p-5 text-center text-xs text-slate-500">Sin eventos registrados todavía.</div>}
          {order.notes && <details><summary className="cursor-pointer text-xs text-slate-500">Ver notas heredadas</summary><pre className="mt-2 whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-xs text-slate-600">{order.notes}</pre></details>}
        </section>}
      </div>
      {costToRemove && <Modal isOpen onClose={() => setCostToRemove(null)} title="Eliminar costo" maxWidth="max-w-md"><div className="space-y-4 text-sm"><p>¿Confirma eliminar <b>{costToRemove.cost_type.replace(/_/g, ' ')}</b> por {money(costToRemove.amount)}? Esta acción quedará en el total actualizado de la OT.</p><div className="flex justify-end gap-2"><button type="button" className="rounded-lg border px-3 py-1.5" onClick={() => setCostToRemove(null)}>Volver</button><button type="button" className="rounded-lg bg-red-700 px-3 py-1.5 text-white" onClick={() => void removeCost(costToRemove)}>Eliminar costo</button></div></div></Modal>}
    </Modal>
  )
}

function WarrantyReview({ warranties, onCancel, onDecide }: {
  warranties: ActiveWarranty[]; onCancel: () => void
  onDecide: (decision: 'RECLAMO_GARANTIA' | 'NO_CUBIERTO', notes: string, warranty?: ActiveWarranty) => void
}) {
  const [selected, setSelected] = useState<string>('')
  const [notes, setNotes] = useState('')
  const chosen = warranties.find(w => w.id === selected)
  return (
    <div className="border border-amber-300 bg-amber-50 rounded-xl p-4 space-y-3">
      <div className="font-semibold text-amber-800">La unidad tiene garantías vigentes: revíselas antes de autorizar el gasto</div>
      <ul className="space-y-1">
        {warranties.map(w => (
          <li key={w.id} className="flex items-center gap-2 text-sm">
            <input type="radio" name="warranty" checked={selected === w.id} onChange={() => setSelected(w.id)} />
            <span><b>{w.warranty_kind}</b> · {w.scope}{w.provider_name ? ` · ${w.provider_name}` : ''}{w.expires_at ? ` · vence ${w.expires_at}` : ''}{w.km_remaining != null ? ` · ${w.km_remaining} km restantes` : ''}</span>
          </li>
        ))}
      </ul>
      <input className="w-full border rounded-lg px-3 py-2 text-sm" placeholder="Sustento (obligatorio)" value={notes} onChange={e => setNotes(e.target.value)} />
      <div className="flex flex-wrap gap-2">
        <button disabled={!chosen || !notes.trim()} onClick={() => onDecide('RECLAMO_GARANTIA', notes, chosen)} className="px-3 py-1.5 rounded-lg bg-amber-600 text-white text-sm disabled:opacity-50">Reclamar garantía seleccionada</button>
        <button disabled={!notes.trim()} onClick={() => onDecide('NO_CUBIERTO', notes)} className="px-3 py-1.5 rounded-lg border text-sm disabled:opacity-50">No está cubierto: aprobar</button>
        <button onClick={onCancel} className="px-3 py-1.5 rounded-lg border text-sm">Cancelar</button>
      </div>
    </div>
  )
}

function ProviderEvaluation({ onEvaluate }: { onEvaluate: (score: number, notes: string | null) => void }) {
  const [score, setScore] = useState(0)
  const [notes, setNotes] = useState('')
  return (
    <div className="border rounded-xl p-3 flex flex-wrap items-center gap-2 text-sm">
      <span className="font-medium">Evaluar al proveedor:</span>
      {[1, 2, 3, 4, 5].map(n => (
        <button key={n} type="button" onClick={() => setScore(n)} className={`w-8 h-8 rounded-full border ${score >= n ? 'bg-amber-400 border-amber-400 text-white' : ''}`}>{n}</button>
      ))}
      <input className="flex-1 min-w-40 border rounded-lg px-2 py-1" placeholder="Comentario" value={notes} onChange={e => setNotes(e.target.value)} />
      <button disabled={!score} onClick={() => onEvaluate(score, notes || null)} className="px-3 py-1.5 rounded-lg bg-[#1F1D1B] text-white disabled:opacity-50">Guardar</button>
    </div>
  )
}

function Info({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="bg-slate-50 rounded-lg p-2">
      <div className="text-[11px] text-slate-500">{label}</div>
      <div className="font-semibold text-slate-800">{value}</div>
    </div>
  )
}
