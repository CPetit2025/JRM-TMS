'use client'
import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { AlertTriangle, BadgeCheck, ClipboardList, Clock3, FileSpreadsheet, Hourglass, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { errorMessage, money } from '@/lib/caja'
import { OUTSOURCING_SERVICES, type OutsourcingService } from '@/lib/outsourcing'
import { CONTROL, controlRow, inGroup, type ControlData, type ControlGroup, type ControlRow, type ControlState, type QueueEntry } from '@/lib/outsourcing-control'
import { cellDateTime } from '@/lib/table-format'
import { DataTable } from '@/components/ui/data-table'
import { FilterField, FilterToolbar, filterControl } from '@/components/ui/filter-toolbar'
import { KpiStatCard } from '@/components/ui/kpi-stat-card'
import { TablePagination } from '@/components/ui/table-pagination'

const EMPTY = { search: '', control: '', service: '', from: '', to: '', supplier: '' }
const limaDay = (v: string | null) => v ? new Date(Date.parse(v) - 5 * 3600000).toISOString().slice(0, 10) : ''
const STEPS: [string, string, boolean][] = [
  ['1. Solicitud', 'Transporte describe la carga y las condiciones', false],
  ['2. Respuesta de Compras', 'Compras cotiza y responde por correo', false],
  ['3. Armado de ruta', 'El gasto del transporte se confirma con el correo de Compras', true],
  ['4. Cierre económico', 'Factura del transporte y horas reales de grúa y montacargas', false],
]

export function ManagementTable({ refresh, onSelect }: { refresh: number; onSelect: (row: ControlRow) => void }) {
  const db = useMemo(() => createClient(), [])
  const [rows, setRows] = useState<ControlRow[]>([]), [control, setControl] = useState<ControlData | null>(null)
  const [loading, setLoading] = useState(true), [error, setError] = useState(''), [retry, setRetry] = useState(0)
  const [filters, setFilters] = useState(EMPTY), [group, setGroup] = useState<ControlGroup>('')
  const [page, setPage] = useState(1), [size, setSize] = useState(25), [exporting, setExporting] = useState(false)

  useEffect(() => {
    let live = true
    async function load() {
      setLoading(true)
      try {
        const cross = await db.rpc('outsourcing_control')
        if (cross.error) throw cross.error
        const entries: QueueEntry[] = []
        for (let offset = 0; ; offset += 100) {
          const { data, error } = await db.rpc('outsourcing_management_queue', { p: { offset, limit: 100 } })
          if (error) throw error
          entries.push(...data.items)
          if (!data.items.length || entries.length >= Number(data.total)) break
        }
        if (!live) return
        const data = cross.data as ControlData, routes = new Map(data.routes.map(r => [r.request_id, r])), now = Date.now()
        setControl(data); setRows(entries.map(e => controlRow(e, routes.get(e.request_id), now)).sort((a, b) => String(b.required_at || '').localeCompare(String(a.required_at || '')) || b.number - a.number)); setError('')
      } catch (e) { if (live) setError(errorMessage(e)) } finally { if (live) setLoading(false) }
    }
    void load()
    return () => { live = false }
  }, [db, refresh, retry])

  const change = useCallback((key: keyof typeof EMPTY, value: string) => { setPage(1); setFilters(p => ({ ...p, [key]: value })) }, [])
  const base = useMemo(() => {
    const words = filters.search.trim().toLocaleLowerCase('es-PE')
    return rows.filter(r => (!filters.service || r.service === filters.service) && (!filters.control || r.control === filters.control)
      && (!filters.supplier || r.provider === filters.supplier)
      && (!filters.from || limaDay(r.required_at) >= filters.from) && (!filters.to || (!!r.required_at && limaDay(r.required_at) <= filters.to))
      && (!words || [`ST-${r.number}`, r.request_number, r.contract_code, r.client, r.provider, r.route?.plate, r.route?.dispatch_number, r.specification?.delivery].join(' ').toLocaleLowerCase('es-PE').includes(words)))
  }, [rows, filters])
  const list = useMemo(() => base.filter(r => inGroup(r.control, group)), [base, group])
  const current = Math.min(page, Math.max(1, Math.ceil(list.length / size))), visible = list.slice((current - 1) * size, current * size)
  const count = (g: ControlGroup) => base.filter(r => inGroup(r.control, g)).length
  const without = control?.without_request || []
  const providers = [...new Set(rows.map(r => r.provider).filter((v): v is string => !!v))].sort()
  const unapproved = base.filter(r => inGroup(r.control, 'SIN')).reduce((s, r) => s + (r.amount || 0), 0)
  const toggle = (g: ControlGroup) => { setPage(1); setGroup(v => v === g ? '' : g) }

  async function excel() {
    setExporting(true)
    try {
      const { descargarReporteCorporativo } = await import('@/lib/excel/reporte-corporativo')
      const today = new Date(Date.now() - 5 * 3600000).toISOString().slice(0, 10)
      await descargarReporteCorporativo({
        titulo: 'CONTROL DE TERCERIZACIONES', subtitulo: 'Transporte y Distribución · Compras', hoja: 'Tercerizaciones', archivo: `control-tercerizaciones_${today}.xlsx`,
        corte: today.split('-').reverse().join('/'), corteEtiqueta: 'Fecha',
        filtros: [filters.search && `Búsqueda: ${filters.search}`, filters.service && `Servicio: ${OUTSOURCING_SERVICES[filters.service as OutsourcingService]}`, filters.control && `Control: ${CONTROL[filters.control as ControlState].label}`, filters.supplier && `Proveedor: ${filters.supplier}`, (filters.from || filters.to) && `Fecha: ${filters.from || 'inicio'} a ${filters.to || 'hoy'}`].filter((v): v is string => !!v),
        indicadores: [{ etiqueta: 'Servicios', valor: String(list.length) }, { etiqueta: 'Por gestionar', valor: String(count('GESTIONAR')), tono: 'ambar' }, { etiqueta: 'Vencidas', valor: String(count('VENCIDA')), tono: 'rojo' }, { etiqueta: 'Sin cotización', valor: String(count('SIN')), detalle: money(unapproved), tono: 'rojo' }],
        columnas: [{ titulo: 'Solicitud', ancho: 12, formato: 'codigo' }, { titulo: 'RT', ancho: 13, formato: 'codigo' }, { titulo: 'OT', ancho: 14, formato: 'codigo' }, { titulo: 'Cliente', ancho: 34, formato: 'texto' }, { titulo: 'Destino', ancho: 40, formato: 'texto' }, { titulo: 'Fecha requerida', ancho: 14, formato: 'fecha' }, { titulo: 'Fecha ejecutada', ancho: 14, formato: 'fecha' }, { titulo: 'Servicio', ancho: 16, formato: 'texto' }, { titulo: 'Cantidad', ancho: 10, formato: 'cantidad' }, { titulo: 'Proveedor', ancho: 32, formato: 'texto' }, { titulo: 'Placa', ancho: 11, formato: 'codigo' }, { titulo: 'Viaje', ancho: 10, formato: 'codigo' }, { titulo: 'Costo S/ (sin IGV)', ancho: 16, formato: 'moneda', total: true }, { titulo: 'Origen del costo', ancho: 22, formato: 'texto' }, { titulo: 'Control', ancho: 26, formato: 'texto' }],
        filas: list.map(r => [`ST-${r.number}`, r.request_number, r.contract_code, r.client, String(r.specification?.delivery || ''), limaDay(r.required_at) || null, limaDay(r.executedAt) || null, OUTSOURCING_SERVICES[r.service], Number(r.quantity), r.provider, r.service === 'FLETE' && r.route?.plate !== 'EXTERNO' ? r.route?.plate || null : null, r.route?.dispatch_number ? String(r.route.dispatch_number) : null, r.amount, r.amountKind, CONTROL[r.control].label]),
        pie: 'JRM TMS · Control de tercerizaciones',
      })
    } catch (e) { toast.error(errorMessage(e)) } finally { setExporting(false) }
  }

  if (error) return <p role="alert" className="rounded-jrm border border-red-200 bg-red-50 p-4 text-sm text-red-800">{error} <button type="button" onClick={() => setRetry(v => v + 1)} className="font-semibold underline">Reintentar</button></p>
  return <div className="min-w-0 space-y-4">
    <ol aria-label="Momento de control de la tercerización" className="grid overflow-hidden rounded-jrm border border-jrm-line bg-white shadow-jrm-card sm:grid-cols-2 xl:grid-cols-4">
      {STEPS.map(([title, text, key]) => <li key={title} className={`border-b border-jrm-line px-4 py-3 xl:border-b-0 xl:border-r xl:last:border-r-0 ${key ? 'bg-[#1F1D1B] text-white' : ''}`}>
        <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">{title}{key && <span className="rounded bg-jrm-red px-1.5 py-0.5 text-[11px] font-bold text-white">Punto de control</span>}</p>
        <p className={`mt-0.5 text-xs ${key ? 'text-slate-200' : 'text-[#5E5954]'}`}>{text}</p>
      </li>)}
    </ol>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
      <KpiStatCard label="Servicios solicitados" value={base.length} loading={loading} icon={<ClipboardList className="h-5 w-5" />} active={group === ''} onClick={() => toggle('')} />
      <KpiStatCard label="Por gestionar" value={count('GESTIONAR')} loading={loading} tone="amber" icon={<Hourglass className="h-5 w-5" />} active={group === 'GESTIONAR'} onClick={() => toggle('GESTIONAR')} />
      <KpiStatCard label="Vencidas sin proveedor" value={count('VENCIDA')} loading={loading} tone="rose" icon={<Clock3 className="h-5 w-5" />} active={group === 'VENCIDA'} onClick={() => toggle('VENCIDA')} />
      <KpiStatCard label="Con ruta y sin cotización" value={count('SIN')} loading={loading} tone="rose" icon={<AlertTriangle className="h-5 w-5" />} active={group === 'SIN'} onClick={() => toggle('SIN')} />
      <KpiStatCard label="Con precio confirmado" value={count('CONFIRMADA')} loading={loading} tone="emerald" icon={<BadgeCheck className="h-5 w-5" />} active={group === 'CONFIRMADA'} onClick={() => toggle('CONFIRMADA')} />
    </div>
    <FilterToolbar label="Filtros de tercerizaciones" onClear={() => { setFilters(EMPTY); setGroup(''); setPage(1) }}>
      <FilterField label="Buscar" className="w-full sm:w-60"><input type="search" className={filterControl} placeholder="ST, RT, OT, cliente, proveedor, placa…" value={filters.search} onChange={e => change('search', e.target.value)} /></FilterField>
      <FilterField label="Desde" className="w-36"><input type="date" className={filterControl} value={filters.from} onChange={e => change('from', e.target.value)} /></FilterField>
      <FilterField label="Hasta" className="w-36"><input type="date" className={filterControl} value={filters.to} onChange={e => change('to', e.target.value)} /></FilterField>
      <FilterField label="Servicio" className="w-32"><select className={filterControl} value={filters.service} onChange={e => change('service', e.target.value)}><option value="">Todos</option>{Object.entries(OUTSOURCING_SERVICES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></FilterField>
      <FilterField label="Proveedor" className="w-44"><select className={filterControl} value={filters.supplier} onChange={e => change('supplier', e.target.value)}><option value="">Todos</option>{providers.map(p => <option key={p}>{p}</option>)}</select></FilterField>
      <FilterField label="Control" className="w-44"><select className={filterControl} value={filters.control} onChange={e => change('control', e.target.value)}><option value="">Todos</option>{Object.entries(CONTROL).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></FilterField>
      <button type="button" onClick={() => void excel()} disabled={exporting || !list.length} className="inline-flex h-10 items-center gap-2 rounded-md border border-[#C9C4BE] bg-white px-3 text-sm font-semibold text-[#1F1D1B] hover:bg-[#F5F4F2] disabled:opacity-50">{exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileSpreadsheet className="h-4 w-4" />}Excel</button>
    </FilterToolbar>
    <section aria-label="Bandeja de servicios tercerizados" className="min-w-0 overflow-hidden rounded-jrm border border-jrm-line bg-white shadow-jrm-card">
      <div className="overflow-x-auto" aria-busy={loading}>
        <DataTable dense sortable={false} className="w-full min-w-[84rem]">
          <thead><tr>{['Fecha requerida', 'Fecha ejecutada', 'Solicitud', 'Cliente', 'Destino', 'Servicio', 'Proveedor', 'Placa', 'Viaje', 'Costo sin IGV', 'Control', ''].map((h, i) => <th key={i} className={h === 'Costo sin IGV' ? 'text-right' : h ? '' : 'sticky right-0 z-10 bg-[#FAF9F7]'}>{h || <span className="sr-only">Acciones</span>}</th>)}</tr></thead>
          <tbody>{visible.map(r => { const none = ['CANCELADA', 'NO_USADO', 'PROPIA', 'EN_RUTA', 'OTRO_MEDIO'].includes(r.control), destination = String(r.specification?.delivery || ''); return <tr key={`${r.id}-${r.service}`} className="group">
            <td className="whitespace-nowrap">{r.required_at ? cellDateTime(r.required_at) : 'Por definir'}</td>
            <td className="whitespace-nowrap">{r.executedAt ? <span title={r.route?.departed_at ? 'Salida registrada' : 'Salida programada: no se registró la hora real'}>{cellDateTime(r.executedAt)}</span> : <span className="text-slate-500" title={r.route?.scheduled_at ? `Programada para el ${cellDateTime(r.route.scheduled_at)}` : undefined}>{r.route ? 'Programada' : '—'}</span>}</td>
            <td className="whitespace-nowrap"><strong>ST-{r.number}</strong> · {r.request_number} · {r.contract_code ? `OT ${r.contract_code}` : 'Sin OT'}</td>
            <td className="w-1/3 max-w-0"><span className="block truncate" title={r.client || ''}>{r.client || 'Sin cliente'}</span></td>
            <td className="w-1/3 max-w-0"><span className="block truncate" title={destination}>{destination || 'Sin destino'}</span></td>
            <td className="whitespace-nowrap" title={`Cantidad: ${Number(r.quantity)}`}>{OUTSOURCING_SERVICES[r.service]}</td>
            <td className="w-1/3 max-w-0">{r.provider ? <span className="block truncate" title={r.provider}>{r.provider}</span> : <span className="whitespace-nowrap text-slate-500">{none ? '—' : 'Sin proveedor'}</span>}</td>
            <td className="whitespace-nowrap">{r.service === 'FLETE' && r.route?.plate !== 'EXTERNO' && r.route?.plate || <span className="text-slate-500">—</span>}</td>
            <td className="whitespace-nowrap">{r.route ? <Link className="font-semibold text-[#1F5C99] hover:underline" href={`/despacho/documentos/economico?despacho=${r.route.dispatch_id}`}>{r.route.dispatch_number}</Link> : <span className="text-slate-500">Sin ruta</span>}</td>
            <td className="whitespace-nowrap text-right tabular-nums">{r.amount !== null ? <strong title={r.amountKind}>{money(r.amount)}</strong> : <span className="text-slate-500">{none ? '—' : 'Sin costo'}</span>}</td>
            <td><span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset ${CONTROL[r.control].tone}`} title={r.control === 'OTRO_MEDIO' ? `${r.route?.shipment?.label} · ${r.route?.shipment?.reason}` : undefined}>{CONTROL[r.control].label}</span></td>
            <td className="sticky right-0 bg-white text-right group-hover:bg-[#F5F4F2]"><button type="button" aria-label={`Ver o gestionar ST-${r.number} · ${OUTSOURCING_SERVICES[r.service]}`} className="h-8 whitespace-nowrap rounded-md border border-[#C9C4BE] bg-white px-2 text-xs font-semibold text-[#1F1D1B] hover:bg-[#F5F4F2]" onClick={() => onSelect(r)}>Gestionar</button></td>
          </tr> })}</tbody>
        </DataTable>
        {loading && !rows.length && <p role="status" className="p-6 text-center text-sm text-slate-500">Cargando servicios…</p>}
        {!loading && !list.length && <p className="p-6 text-center text-sm text-slate-500">Sin servicios para estos filtros. La solicitud se genera desde Programación y ruteo.</p>}
      </div>
      <TablePagination compact total={list.length} page={current} pageSize={size} onPageChange={setPage} onPageSizeChange={n => { setSize(n); setPage(1) }} />
    </section>
    {without.length > 0 && <section aria-label="Viajes de tercero sin solicitud" className="min-w-0 overflow-hidden rounded-jrm border border-jrm-line bg-white shadow-jrm-card">
      <header className="border-b border-jrm-line px-4 py-3"><h2 className="text-sm font-semibold text-[#1F1D1B]">Viajes de tercero sin solicitud de tercerización ({without.length})</h2><p className="text-xs text-[#5E5954]">Desde {limaDay(control?.since || null).split('-').reverse().join('/')}, cuando empezó a usarse esta solicitud. No incluye transportistas con tarifario.</p></header>
      <div className="overflow-x-auto"><DataTable dense sortable={false}><thead><tr>{['Viaje', 'Fecha', 'Solicitudes', 'Proveedor', 'Placa', 'Flete sin IGV', 'Compras'].map((h, i) => <th key={h} className={i === 5 ? 'text-right' : ''}>{h}</th>)}</tr></thead>
        <tbody>{without.map(w => <tr key={w.dispatch_id}><td><Link className="font-semibold text-[#1F5C99] hover:underline" href={`/despacho/documentos/economico?despacho=${w.dispatch_id}`}>{w.dispatch_number}</Link></td><td className="whitespace-nowrap">{cellDateTime(w.scheduled_at || '')}</td><td>{w.requests || '—'}</td><td>{w.carrier || '—'}</td><td>{w.plate || '—'}</td><td className="text-right tabular-nums">{w.freight === null ? 'Sin costo' : money(w.freight)}</td><td>{w.purchase?.evidence ? `Confirmó ${w.purchase.confirmed_by_name}` : w.purchase?.exception_reason ? <span title={w.purchase.exception_reason}>Urgencia sin confirmar</span> : 'Sin confirmar'}</td></tr>)}</tbody></DataTable></div>
    </section>}
  </div>
}
