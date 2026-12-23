'use client'
import { PageHeader } from '@/components/ui/page-header'
import { Cut } from '@/components/ui/cut'
import { DataTable } from '@/components/ui/data-table'
import { cellValue, usePagination } from '@/lib/use-pagination'
import { TablePagination } from '@/components/ui/table-pagination'
import { readCache, writeCache } from '@/lib/use-cached'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { Modal } from '@/components/ui/modal'
import { toast } from 'sonner'
import { format } from 'date-fns'
import { Plus, RefreshCw, Loader2, Edit2, Check, X, Search, CheckCircle2 } from 'lucide-react'
import { usePermissions } from '@/hooks/usePermissions'
import { money } from '@/lib/format-soles'

// Proveedores, talleres y garantías (Fase 10). Los KPI se calculan desde las OT reales
// (vw_provider_performance); no hay puntajes almacenados (migración 20260928110000).

const supabase = createClient()
type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const TYPES = ['TALLER', 'REPUESTOS', 'SERVICIO_EXTERNO', 'LLANTERIA', 'GRUA', 'OTRO']
const pct = (n: unknown) => (n == null ? '—' : `${Number(n).toFixed(1)}%`)
const field = 'w-full border rounded-lg px-3 py-2 text-sm'

const CACHE_KEY = 'mantenimiento-proveedores'
function loadAll() {
  return Promise.all([
    supabase.from('vw_provider_performance').select('*').order('business_name'),
    supabase.from('maintenance_providers').select('*').order('business_name'),
    supabase.from('provider_rates').select('*, maintenance_providers(business_name)').order('service_name'),
    supabase.from('service_quotes').select('*, maintenance_providers(business_name), maintenance_work_orders(ot_code, description, status)').order('created_at', { ascending: false }).limit(200),
    supabase.from('vw_active_warranties').select('*').order('expires_at'),
    supabase.from('vw_work_orders').select('id, ot_code, vehicle_plate, description, status').not('status', 'in', '(CERRADA,CANCELADA)').order('created_at', { ascending: false }).limit(200),
  ]).then(res => { if (res.every(r => !r.error)) writeCache(CACHE_KEY, res); return res })
}

export default function ProveedoresPage() {
  const [tab, setTab] = useState<'desempeno' | 'tarifario' | 'cotizaciones' | 'garantias'>('desempeno')
  const [perf, setPerf] = useState<Row[]>([])
  const [providers, setProviders] = useState<Row[]>([])
  const [rates, setRates] = useState<Row[]>([])
  const [quotes, setQuotes] = useState<Row[]>([])
  const [warranties, setWarranties] = useState<Row[]>([])
  const [openWos, setOpenWos] = useState<Row[]>([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [editing, setEditing] = useState<Row | 'new' | null>(null)
  const [modal, setModal] = useState<'rate' | 'quote' | null>(null)
  const [quoteDecision, setQuoteDecision] = useState<{ quote: Row; decision: 'APROBADA' | 'RECHAZADA' } | null>(null)
  const [quoteDecisionNotes, setQuoteDecisionNotes] = useState('')
  const [savingDecision, setSavingDecision] = useState(false)
  const { canWrite, isLoaded } = usePermissions()
  // El menú muestra esta página con mantenimiento-flota; también escribe quien tiene mantenimiento-ot.
  // La RLS de proveedores y tarifas exige flota; cotizaciones y su decisión, ot
  const puedeEditar = isLoaded && canWrite('mantenimiento-flota')
  const puedeCotizar = isLoaded && canWrite('mantenimiento-ot')

  const apply = useCallback(([p, pr, r, q, w, wo]: Awaited<ReturnType<typeof loadAll>>) => {
    if (p.error) toast.error('Error al cargar proveedores: ' + p.error.message)
    setPerf(p.data || []); setProviders(pr.data || []); setRates(r.data || []); setQuotes(q.data || []); setWarranties(w.data || []); setOpenWos(wo.data || [])
    setLoading(false)
  }, [])
  const refresh = useCallback(() => { setLoading(true); return loadAll().then(apply) }, [apply])
  useEffect(() => {
    const hit = readCache<Awaited<ReturnType<typeof loadAll>>>(CACHE_KEY)
    if (hit) queueMicrotask(() => apply(hit)) // async so the effect does not set state synchronously
    loadAll().then(apply)
  }, [apply])

  const filtered = useMemo(() => perf.filter(p => !search || `${p.business_name} ${p.ruc} ${p.specialty || ''}`.toLowerCase().includes(search.toLowerCase())), [perf, search])

  const decide = async () => {
    if (!quoteDecision) return
    if (quoteDecision.decision === 'RECHAZADA' && !quoteDecisionNotes.trim()) return toast.error('El motivo del rechazo es obligatorio')
    setSavingDecision(true)
    const { data, error } = await supabase.rpc('decide_service_quote', { p_quote_id: quoteDecision.quote.id, p_decision: quoteDecision.decision, p_notes: quoteDecisionNotes.trim() || null })
    setSavingDecision(false)
    if (error || !data?.success) return toast.error(error?.message || data?.error)
    toast.success(quoteDecision.decision === 'APROBADA' ? 'Cotización aprobada: el proveedor quedó asignado a la OT' : 'Cotización rechazada')
    setQuoteDecision(null); setQuoteDecisionNotes(''); refresh()
  }

  return (
    <div className="space-y-3">
      <PageHeader showTitle title="Talleres y proveedores" description="Desempeño calculado desde las OT: tiempo de atención, cumplimiento de SLA, costo, retrabajos, reclamos de garantía y calificación." actions={<>
<div className="flex gap-2">
          {puedeEditar && <button onClick={() => setEditing('new')} className="px-4 py-2 bg-[#1F1D1B] text-white rounded-lg text-sm flex items-center gap-2"><Plus className="w-4 h-4" />Nuevo proveedor</button>}
          <button onClick={refresh} className="px-3 py-2 border rounded-lg text-sm flex items-center gap-2"><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />Actualizar</button>
        </div>
</>} />
      {isLoaded && !puedeEditar && !puedeCotizar && <p className="text-xs text-slate-400">Solo lectura: su rol no tiene permiso para modificar.</p>}

      <div className="flex gap-1 border-b">
        {([['desempeno', 'Proveedores y desempeño'], ['tarifario', 'Tarifario'], ['cotizaciones', 'Cotizaciones'], ['garantias', 'Garantías vigentes']] as const).map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)} className={`px-3 py-2 text-sm border-b-2 -mb-px ${tab === k ? 'border-[#1F1D1B] text-[#1F1D1B] font-semibold' : 'border-transparent text-slate-500'}`}>{l}</button>
        ))}
      </div>

      {loading ? <div className="p-10 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-slate-400" /></div> : (
        <>
          {tab === 'desempeno' && (
            <div className="space-y-3">
              <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar razón social, RUC o especialidad…" className="border rounded-lg px-3 py-2 text-sm w-80" />
              <Table rows={filtered} empty="Aún no hay proveedores registrados" cols={[
                ['Proveedor', r => r.business_name], ['RUC', r => r.ruc || '—'], ['Tipo', r => r.provider_type || '—'], ['Especialidad', r => r.specialty || '—'],
                ['Estado', r => <span className={`px-2 py-0.5 rounded text-xs font-semibold ${r.status === 'ACTIVO' ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>{r.status}</span>],
                ['OT', r => r.work_orders], ['Cerradas', r => r.closed_work_orders], ['Atención prom.', r => r.avg_attention_hours != null ? `${r.avg_attention_hours} h` : '—'],
                ['Plazo SLA', r => r.sla_hours ? `${r.sla_hours} h` : 'Sin SLA'], ['Cumple SLA', r => r.sla_hours ? pct(r.sla_compliance_pct) : '—'], ['Gasto', r => money(r.total_spend)],
                ['Retrabajos', r => r.reworks], ['Reclamos', r => r.warranty_claims], ['Calificación', r => r.avg_score ?? '—'],
                ['Índice de calidad', r => r.quality_index != null ? <b className={Number(r.quality_index) >= 80 ? 'text-emerald-700' : Number(r.quality_index) >= 60 ? 'text-amber-600' : 'text-red-600'}>{r.quality_index}</b> : '—'],
                ['', r => puedeEditar && <button onClick={() => setEditing(providers.find(p => p.id === r.provider_id) || null)} className="p-1.5 border rounded-lg"><Edit2 className="w-4 h-4" /></button>],
              ]} />
            </div>
          )}

          {tab === 'tarifario' && (
            <div className="space-y-3">
              {puedeEditar && <button onClick={() => setModal('rate')} className="px-4 py-2 bg-[#1F1D1B] text-white rounded-lg text-sm flex items-center gap-2"><Plus className="w-4 h-4" />Nueva tarifa</button>}
              <Table rows={rates} empty="Sin tarifas registradas" cols={[
                ['Proveedor', r => r.maintenance_providers?.business_name], ['Servicio', r => r.service_name], ['Unidad', r => r.unit], ['Precio', r => money(r.price)],
                ['Vigente desde', r => r.valid_from || '—'], ['Vigente hasta', r => r.valid_to || '—']]} />
            </div>
          )}

          {tab === 'cotizaciones' && (
            <div className="space-y-3">
              {puedeCotizar && <button onClick={() => setModal('quote')} className="px-4 py-2 bg-[#1F1D1B] text-white rounded-lg text-sm flex items-center gap-2"><Plus className="w-4 h-4" />Registrar cotización</button>}
              <Table rows={quotes} empty="Sin cotizaciones" cols={[
                ['Fecha', r => format(new Date(r.created_at), 'dd/MM/yyyy')], ['OT', r => r.maintenance_work_orders?.ot_code || '—'], ['Descripción', r => r.maintenance_work_orders?.description || '—'],
                ['Proveedor', r => r.maintenance_providers?.business_name], ['Monto', r => money(r.amount)], ['Válida hasta', r => r.valid_until || '—'],
                ['Estado', r => r.status], ['Nota', r => r.decision_notes || '—'], ['', r => puedeCotizar && r.status === 'PENDIENTE' ? (
                  <div className="flex gap-1 justify-end">
                    <button title="Aprobar" onClick={() => { setQuoteDecision({ quote: r, decision: 'APROBADA' }); setQuoteDecisionNotes('') }} className="p-1.5 border rounded-lg text-emerald-700"><Check className="w-4 h-4" /></button>
                    <button title="Rechazar" onClick={() => { setQuoteDecision({ quote: r, decision: 'RECHAZADA' }); setQuoteDecisionNotes('') }} className="p-1.5 border rounded-lg text-red-600"><X className="w-4 h-4" /></button>
                  </div>) : null]]} />
            </div>
          )}

          {tab === 'garantias' && (
            <Table rows={warranties} empty="No hay garantías vigentes" cols={[
              ['Tipo', r => r.warranty_kind], ['Unidad', r => r.vehicle_plate], ['Alcance', r => r.scope], ['Proveedor', r => r.provider_name || '—'],
              ['Vence', r => r.expires_at || '—'], ['Km restantes', r => r.km_remaining ?? '—']]} />
          )}
        </>
      )}

      {puedeEditar && editing && <ProviderModal provider={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); refresh() }} />}
      {puedeEditar && modal === 'rate' && <RateModal providers={providers.filter(p => p.status === 'ACTIVO')} onClose={() => setModal(null)} onSaved={() => { setModal(null); refresh() }} />}
      {puedeCotizar && modal === 'quote' && <QuoteModal providers={providers.filter(p => p.status === 'ACTIVO')} workOrders={openWos} onClose={() => setModal(null)} onSaved={() => { setModal(null); refresh() }} />}
      {puedeCotizar && quoteDecision && <Modal isOpen onClose={() => setQuoteDecision(null)} title={quoteDecision.decision === 'APROBADA' ? 'Aprobar cotización' : 'Rechazar cotización'}>
        <div className="space-y-4 text-sm">
          <div className="rounded-lg bg-slate-50 p-3"><b>{quoteDecision.quote.maintenance_providers?.business_name}</b><div>OT {quoteDecision.quote.maintenance_work_orders?.ot_code} · {money(quoteDecision.quote.amount)}</div></div>
          <label className="block space-y-1"><span>{quoteDecision.decision === 'RECHAZADA' ? 'Motivo del rechazo *' : 'Observación (opcional)'}</span><textarea autoFocus rows={3} className={field} value={quoteDecisionNotes} onChange={e => setQuoteDecisionNotes(e.target.value)} placeholder={quoteDecision.decision === 'RECHAZADA' ? 'Explique por qué no se aprueba' : 'Agregar contexto para la aprobación'} /></label>
          <div className="flex justify-end gap-2"><button type="button" className="rounded-lg border px-3 py-1.5" onClick={() => setQuoteDecision(null)}>Cancelar</button><button type="button" disabled={savingDecision || (quoteDecision.decision === 'RECHAZADA' && !quoteDecisionNotes.trim())} onClick={() => void decide()} className="rounded-lg bg-[#1F1D1B] px-3 py-1.5 text-white disabled:opacity-50">{savingDecision ? 'Guardando…' : quoteDecision.decision === 'APROBADA' ? 'Confirmar aprobación' : 'Confirmar rechazo'}</button></div>
        </div>
      </Modal>}
    </div>
  )
}

// Una línea por celda: el texto largo se corta y se lee completo al pasar el cursor
const cell = (v: React.ReactNode) => typeof v === 'string' ? <Cut max="max-w-72">{v}</Cut> : v

function Table({ rows, cols, empty }: { rows: Row[]; cols: [string, (r: Row) => React.ReactNode][]; empty: string }) {
  const pg = usePagination(rows, `mantenimiento-proveedores:${empty}`, (r, c) => cellValue(cols[c]?.[1](r)))
  if (!rows.length) return <p className="text-sm text-slate-500 p-4">{empty}</p>
  return (
    <div className="bg-white border rounded-xl overflow-x-auto">
      <DataTable className="whitespace-nowrap w-full text-sm" onSortChange={pg.onSortChange}>
        <thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr>{cols.map(([h], i) => <th key={i} className="text-left p-3">{h}</th>)}</tr></thead>
        <tbody className="divide-y">{pg.pageRows.map((r, i) => <tr key={r.id ?? r.provider_id ?? i}>{cols.map(([, fn], j) => <td key={j} className="p-3">{cell(fn(r))}</td>)}</tr>)}</tbody>
      </DataTable>
      <TablePagination total={pg.total} page={pg.page} pageSize={pg.pageSize} onPageChange={pg.setPage} onPageSizeChange={pg.setPageSize} itemLabel="registros" compact />
    </div>
  )
}

function ProviderModal({ provider, onClose, onSaved }: { provider: Row | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    ruc: provider?.ruc || '', business_name: provider?.business_name || '', provider_type: provider?.provider_type || 'TALLER', specialty: provider?.specialty || '',
    address: provider?.address || '', contact_name: provider?.contact_name || '', contact_phone: provider?.contact_phone || '', email: provider?.email || '',
    sla_hours: provider?.sla_hours ?? '', default_warranty_days: provider?.default_warranty_days ?? '', default_warranty_km: provider?.default_warranty_km ?? '',
    payment_terms: provider?.payment_terms || '', status: provider?.status || 'ACTIVO', notes: provider?.notes || '',
  })
  const [saving, setSaving] = useState(false)
  const [searching, setSearching] = useState(false)
  const [sunat, setSunat] = useState<{ ruc: string; status: string } | null>(null)
  // RUC + Enter (o el botón SUNAT): trae razón social y dirección de SUNAT por /api/sunat
  const lookup = async () => {
    const ruc = f.ruc.trim()
    if (!/^\d{11}$/.test(ruc)) return toast.error('El RUC debe tener 11 dígitos')
    if (searching) return
    setSearching(true)
    try {
      const { data: dup } = await supabase.from('maintenance_providers').select('id, business_name').eq('ruc', ruc).maybeSingle()
      if (dup && dup.id !== provider?.id) { toast.error(`Ya existe un proveedor con ese RUC: ${dup.business_name}`); return }
      const res = await fetch(`/api/sunat?ruc=${ruc}`)
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || (res.status >= 500 ? 'SUNAT no responde: complete los datos a mano' : 'RUC no encontrado en SUNAT'))
      if (!data.nombre) throw new Error('No se encontraron datos para este RUC')
      const address = [data.direccion, [data.distrito, data.provincia, data.departamento].filter(Boolean).join(', ')].filter((x: string) => x && x !== '-').join(' - ')
      setF(prev => ({ ...prev, ruc, business_name: data.nombre, address: address || prev.address }))
      const status = [data.estado, data.condicion].filter(Boolean).join(' / ')
      setSunat({ ruc, status })
      if ((data.estado && data.estado !== 'ACTIVO') || (data.condicion && data.condicion !== 'HABIDO')) toast.warning(`En SUNAT figura: ${status}`)
      else toast.success('Datos traídos de SUNAT')
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Error al consultar SUNAT') }
    finally { setSearching(false) }
  }
  const num = (v: unknown) => (v === '' || v == null ? null : Number(v))
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setSaving(true)
    const payload = { ...f, sla_hours: num(f.sla_hours), default_warranty_days: num(f.default_warranty_days), default_warranty_km: num(f.default_warranty_km) }
    const { error } = provider ? await supabase.from('maintenance_providers').update(payload).eq('id', provider.id) : await supabase.from('maintenance_providers').insert(payload)
    setSaving(false)
    if (error) return toast.error(error.code === '23505' ? 'Ya existe un proveedor con ese RUC' : error.message)
    toast.success('Proveedor guardado'); onSaved()
  }
  return (
    <Modal isOpen onClose={onClose} title={provider ? `Editar ${provider.business_name}` : 'Nuevo proveedor'} maxWidth="max-w-2xl">
      <form onSubmit={save} className="grid md:grid-cols-2 gap-3 text-sm max-h-[75vh] overflow-y-auto pr-1">
        <div>
          <label htmlFor="prov-ruc">RUC</label>
          <div className="flex gap-2">
            <input id="prov-ruc" required inputMode="numeric" maxLength={11} pattern="\d{11}" title="11 dígitos" className={field} value={f.ruc} placeholder="11 dígitos y Enter"
              onChange={e => setF({ ...f, ruc: e.target.value.replace(/\D/g, '').slice(0, 11) })}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void lookup() } }} />
            <button type="button" onClick={() => void lookup()} disabled={searching || f.ruc.length !== 11} className="flex shrink-0 items-center gap-1 rounded-lg bg-[#1F1D1B] px-3 text-xs font-semibold text-white disabled:opacity-50">
              {searching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}SUNAT
            </button>
          </div>
          {sunat && sunat.ruc === f.ruc ? <p className="mt-1 flex items-center gap-1 text-xs text-emerald-700"><CheckCircle2 className="h-3 w-3" />Verificado en SUNAT{sunat.status ? ` · ${sunat.status}` : ''}</p>
            : <p className="mt-1 text-xs text-slate-500">Presione Enter para traer la razón social y la dirección.</p>}
        </div>
        <label>Razón social<input required className={field} value={f.business_name} onChange={e => setF({ ...f, business_name: e.target.value })} /></label>
        <label>Tipo<select className={field} value={f.provider_type} onChange={e => setF({ ...f, provider_type: e.target.value })}>{TYPES.map(t => <option key={t} value={t}>{t.replace('_', ' ')}</option>)}</select></label>
        <label>Especialidad<input className={field} value={f.specialty} onChange={e => setF({ ...f, specialty: e.target.value })} /></label>
        <label className="md:col-span-2">Dirección<input className={field} value={f.address} onChange={e => setF({ ...f, address: e.target.value })} /></label>
        <label>Contacto<input className={field} value={f.contact_name} onChange={e => setF({ ...f, contact_name: e.target.value })} /></label>
        <label>Teléfono<input className={field} value={f.contact_phone} onChange={e => setF({ ...f, contact_phone: e.target.value })} /></label>
        <label>Correo<input type="email" className={field} value={f.email} onChange={e => setF({ ...f, email: e.target.value })} /></label>
        <label>Condiciones de pago<input className={field} value={f.payment_terms} onChange={e => setF({ ...f, payment_terms: e.target.value })} /></label>
        <label>SLA pactado (horas de atención)<input type="number" min={1} className={field} value={f.sla_hours} onChange={e => setF({ ...f, sla_hours: e.target.value })} /></label>
        <label>Estado<select className={field} value={f.status} onChange={e => setF({ ...f, status: e.target.value })}>{['ACTIVO', 'SUSPENDIDO', 'INACTIVO'].map(s => <option key={s}>{s}</option>)}</select></label>
        <label>Garantía del servicio (días)<input type="number" min={1} className={field} value={f.default_warranty_days} onChange={e => setF({ ...f, default_warranty_days: e.target.value })} /></label>
        <label>Garantía del servicio (km)<input type="number" min={1} className={field} value={f.default_warranty_km} onChange={e => setF({ ...f, default_warranty_km: e.target.value })} /></label>
        <label className="md:col-span-2">Notas<input className={field} value={f.notes} onChange={e => setF({ ...f, notes: e.target.value })} /></label>
        <div className="md:col-span-2 flex justify-end gap-2"><button type="button" onClick={onClose} className="px-4 py-2 border rounded-lg">Cancelar</button><button disabled={saving} className="px-4 py-2 bg-[#1F1D1B] text-white rounded-lg">Guardar</button></div>
      </form>
    </Modal>
  )
}

function RateModal({ providers, onClose, onSaved }: { providers: Row[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ provider_id: '', service_name: '', unit: 'SERVICIO', price: '', valid_from: '', valid_to: '' })
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    const { error } = await supabase.from('provider_rates').insert({ ...f, price: Number(f.price), valid_from: f.valid_from || undefined, valid_to: f.valid_to || null })
    if (error) return toast.error(error.message)
    toast.success('Tarifa registrada'); onSaved()
  }
  return (
    <Modal isOpen onClose={onClose} title="Nueva tarifa">
      <form onSubmit={save} className="space-y-3 text-sm">
        <label className="block">Proveedor<select required className={field} value={f.provider_id} onChange={e => setF({ ...f, provider_id: e.target.value })}><option value="">Seleccionar…</option>{providers.map(p => <option key={p.id} value={p.id}>{p.business_name}</option>)}</select></label>
        <label className="block">Servicio<input required className={field} value={f.service_name} onChange={e => setF({ ...f, service_name: e.target.value })} /></label>
        <div className="grid grid-cols-2 gap-3">
          <label>Unidad<input className={field} value={f.unit} onChange={e => setF({ ...f, unit: e.target.value.toUpperCase() })} /></label>
          <label>Precio (S/)<input required type="number" min={0} step="0.01" className={field} value={f.price} onChange={e => setF({ ...f, price: e.target.value })} /></label>
          <label>Desde<input type="date" className={field} value={f.valid_from} onChange={e => setF({ ...f, valid_from: e.target.value })} /></label>
          <label>Hasta<input type="date" className={field} value={f.valid_to} onChange={e => setF({ ...f, valid_to: e.target.value })} /></label>
        </div>
        <div className="flex justify-end gap-2"><button type="button" onClick={onClose} className="px-4 py-2 border rounded-lg">Cancelar</button><button className="px-4 py-2 bg-[#1F1D1B] text-white rounded-lg">Guardar</button></div>
      </form>
    </Modal>
  )
}

function QuoteModal({ providers, workOrders, onClose, onSaved }: { providers: Row[]; workOrders: Row[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ work_order_id: '', provider_id: '', amount: '', estimated_hours: '', valid_until: '', description: '' })
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    const { error } = await supabase.from('service_quotes').insert({
      work_order_id: f.work_order_id, provider_id: f.provider_id, amount: Number(f.amount), estimated_hours: f.estimated_hours ? Number(f.estimated_hours) : null,
      valid_until: f.valid_until || null, description: f.description || null,
    })
    if (error) return toast.error(error.message)
    toast.success('Cotización registrada'); onSaved()
  }
  return (
    <Modal isOpen onClose={onClose} title="Registrar cotización">
      <form onSubmit={save} className="space-y-3 text-sm">
        <label className="block">OT<select required className={field} value={f.work_order_id} onChange={e => setF({ ...f, work_order_id: e.target.value })}><option value="">Seleccionar…</option>{workOrders.map(w => <option key={w.id} value={w.id}>{w.ot_code} · {w.vehicle_plate} · {w.description}</option>)}</select></label>
        <label className="block">Proveedor<select required className={field} value={f.provider_id} onChange={e => setF({ ...f, provider_id: e.target.value })}><option value="">Seleccionar…</option>{providers.map(p => <option key={p.id} value={p.id}>{p.business_name}</option>)}</select></label>
        <div className="grid grid-cols-3 gap-3">
          <label>Monto (S/)<input required type="number" min={0} step="0.01" className={field} value={f.amount} onChange={e => setF({ ...f, amount: e.target.value })} /></label>
          <label>Horas estimadas<input type="number" min={0} step="0.5" className={field} value={f.estimated_hours} onChange={e => setF({ ...f, estimated_hours: e.target.value })} /></label>
          <label>Válida hasta<input type="date" className={field} value={f.valid_until} onChange={e => setF({ ...f, valid_until: e.target.value })} /></label>
        </div>
        <label className="block">Detalle<input className={field} value={f.description} onChange={e => setF({ ...f, description: e.target.value })} /></label>
        <div className="flex justify-end gap-2"><button type="button" onClick={onClose} className="px-4 py-2 border rounded-lg">Cancelar</button><button className="px-4 py-2 bg-[#1F1D1B] text-white rounded-lg">Guardar</button></div>
      </form>
    </Modal>
  )
}
