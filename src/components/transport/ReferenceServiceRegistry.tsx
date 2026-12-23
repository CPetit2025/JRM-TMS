'use client'

import { useEffect, useMemo, useState } from 'react'
import { AlertCircle, Info, Loader2, Receipt, RefreshCw, Search } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { referenceRegistryTotals, type ReferenceServiceRegistryRow } from '@/lib/reference-service-registry'
import { DataTable } from '@/components/ui/data-table'
import { FilterField, FilterToolbar, filterControl } from '@/components/ui/filter-toolbar'
import { StatusBadge, type StatusTone } from '@/components/ui/status-badge'
import { usePagination } from '@/lib/use-pagination'
import { TablePagination } from '@/components/ui/table-pagination'

const stageLabels = { COMPROMETIDO: 'Comprometido', REALIZADO: 'Realizado', ANULADO: 'Anulado' }
const stageTones: Record<ReferenceServiceRegistryRow['stage'], StatusTone> = { COMPROMETIDO: 'warning', REALIZADO: 'success', ANULADO: 'danger' }
const ledgerLabels = { RESERVADO: 'Importe reservado', CONSUMIDO: 'Costo registrado', LIBERADO: 'Importe liberado' }
const money = (value: number) => `S/ ${Number(value || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export function ReferenceServiceRegistry() {
  const supabase = useMemo(() => createClient(), [])
  const [rows, setRows] = useState<ReferenceServiceRegistryRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [search, setSearch] = useState('')
  const [reference, setReference] = useState('TODOS')
  const [stage, setStage] = useState('TODOS')
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    let cancelled = false
    void Promise.resolve().then(async () => {
      if (cancelled) return
      setLoading(true)
      setError('')
      setRows([])
      if (from && to && from > to) {
        setError('La fecha inicial debe ser anterior o igual a la fecha final.')
        setLoading(false)
        return
      }
      try {
        const { data, error: queryError } = await supabase.rpc('get_reference_service_registry', { p_from: from || null, p_to: to || null })
        if (queryError) throw queryError
        if (!cancelled) setRows(Array.isArray(data) ? data as ReferenceServiceRegistryRow[] : [])
      } catch {
        if (!cancelled) setError('No se pudieron consultar los servicios por referencia. Reintente o verifique su acceso al registro.')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })
    return () => { cancelled = true }
  }, [supabase, from, to, refresh])

  const filtered = rows.filter(row =>
    (reference === 'TODOS' || row.reference_type === reference) &&
    (stage === 'TODOS' || row.stage === stage) &&
    (!search.trim() || [row.reference_type, row.reference_number, row.request_number, row.dispatch_number, row.plate, row.driver_name, row.provider_name, row.description].join(' ').toLocaleLowerCase('es').includes(search.trim().toLocaleLowerCase('es'))))
  const totals = referenceRegistryTotals(filtered)

  const pg = usePagination(filtered, "servicios-referencia", (r, c) => [r.service_date, `${r.reference_type} · ${r.reference_number}`, r.request_number, r.service_type, r.plate, r.driver_name, r.provider_name, r.amount_pen, r.dispatch_number, stageLabels[r.stage]][c])
  const shortDate = (value: string | null) => value ? new Date(`${value.slice(0, 10)}T12:00:00`).toLocaleDateString('es-PE', { day: '2-digit', month: '2-digit', year: '2-digit' }) : '—'
  const amount = (value: number) => Number(value || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const empty = (text: string) => <tr><td colSpan={10} className="p-8 text-center text-slate-500">{text}</td></tr>
  // Mismo formato que «Servicios por OT»: filtros en una fila, barra de importes, tabla compacta de una línea por fila
  return <section className="space-y-3" aria-label="Servicios con OC, OS o RQ">
    <FilterToolbar compact label="Filtros de servicios por referencia" onClear={() => { setFrom(''); setTo(''); setSearch(''); setReference('TODOS'); setStage('TODOS') }}>
      <label className="relative min-w-0 flex-1 basis-56"><span className="sr-only">Buscar referencia o servicio</span><Search aria-hidden className="absolute left-3 top-3.5 h-4 w-4 text-slate-400" /><input type="search" placeholder="Buscar por referencia, solicitud, placa, conductor, etc..." value={search} onChange={event => setSearch(event.target.value)} className={`${filterControl} pl-9`} /></label>
      <FilterField inline label="Desde" className="w-48"><input type="date" value={from} onChange={event => setFrom(event.target.value)} className={filterControl} /></FilterField>
      <FilterField inline label="Hasta" className="w-48"><input type="date" value={to} onChange={event => setTo(event.target.value)} className={filterControl} /></FilterField>
      <FilterField inline label="Referencia" className="w-44 shrink-0"><select className={filterControl} value={reference} onChange={event => setReference(event.target.value)}><option value="TODOS">Todas</option>{['OC', 'OS', 'RQ'].map(value => <option key={value} value={value}>{value}</option>)}</select></FilterField>
      <FilterField inline label="Etapa" className="w-48 shrink-0"><select className={filterControl} value={stage} onChange={event => setStage(event.target.value)}><option value="TODOS">Todas</option>{Object.entries(stageLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></FilterField>
      <button type="button" onClick={() => setRefresh(value => value + 1)} disabled={loading} title="Actualizar" aria-label="Actualizar" className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-300 text-jrm-navy disabled:opacity-50"><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /></button>
      <span className="ml-auto whitespace-nowrap text-xs text-slate-500" aria-live="polite">{loading ? '' : `${filtered.length} servicio(s)`}</span>
    </FilterToolbar>
    {error ? <div role="alert" className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700"><AlertCircle className="h-4 w-4 shrink-0" />{error}</div> : null}
    {!loading && !error && rows.length >= 500 && <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">Se muestran los 500 movimientos más recientes. Acote las fechas para consultar el período completo; los importes corresponden a los movimientos mostrados.</p>}

    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-jrm border border-jrm-line bg-jrm-surface px-3 py-2 shadow-jrm-card">
      <span className="flex items-center gap-2 whitespace-nowrap text-sm font-semibold text-jrm-navy"><Receipt className="h-4 w-4" aria-hidden="true" />Importes · OC / OS / RQ</span>
      <span className="text-sm text-slate-600">Reservado: <strong>{money(totals.reserved)}</strong></span>
      <span className="text-sm text-slate-600">Costo registrado: <strong>{money(totals.consumed)}</strong></span>
      <span className="text-sm text-slate-600">Liberado: <strong>{money(totals.released)}</strong></span>
      <span className="inline-flex items-center gap-1 text-xs text-slate-500" title="Recojos y traslados aprobados por el supervisor con OC, OS o RQ. Los importes corresponden al flete y la descarga de la ruta; no descuentan una partida de OT. El cierre operativo no significa pago."><Info className="h-3.5 w-3.5" aria-hidden="true" />No descuentan partida de OT · el cierre operativo no es pago</span>
    </div>

    <div className="overflow-hidden rounded-jrm border border-jrm-line bg-jrm-surface shadow-jrm-card">
      <div className="max-h-[calc(100vh-250px)] overflow-auto">
        <DataTable dense onSortChange={pg.onSortChange} className="whitespace-nowrap relative w-full border-collapse text-left 2xl:[&_td]:!px-3 2xl:[&_th]:!px-3 [&_td]:!px-2 [&_th]:!px-2">
          <thead className="sticky top-0 z-10 bg-slate-50 text-xs uppercase text-slate-500 shadow-[0_1px_0_0_#e2e8f0]">
            <tr>{['Fecha', 'Referencia', 'Solicitud', 'Servicio', 'Placa', 'Conductor', 'Proveedor', 'Monto S/', 'Despacho', 'Estado'].map(label =>
              <th key={label} className={`whitespace-nowrap font-semibold ${label === 'Monto S/' ? 'text-right' : label === 'Estado' ? 'text-center' : ''}`}>{label}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading ? <tr><td colSpan={10} className="p-8 text-center text-slate-500"><Loader2 className="mx-auto mb-2 h-6 w-6 animate-spin" />Cargando servicios...</td></tr>
              : error ? empty('La consulta no está disponible. Use Actualizar para reintentar.')
              : filtered.length === 0 ? empty('No hay servicios con OC, OS o RQ que coincidan con los filtros.')
              : pg.pageRows.map(row => <tr key={`${row.service_type}:${row.id}`} className={`transition-colors ${row.stage === 'ANULADO' ? 'bg-slate-200/70 text-slate-400 hover:bg-slate-200 [&_td]:opacity-70' : 'hover:bg-slate-50'}`}>
                <td className="whitespace-nowrap text-sm text-slate-600" data-sort-value={row.service_date || ''}>{shortDate(row.service_date)}</td>
                <td className="whitespace-nowrap text-sm font-bold text-jrm-navy">{row.reference_type} · {row.reference_number}</td>
                <td className="whitespace-nowrap text-sm text-slate-700" title={row.request_type === 'RECOJO' ? 'Recojo' : 'Traslado punto a punto'}>{row.request_number}</td>
                <td title={row.description || undefined}><span className="block w-fit rounded bg-slate-100 px-2 py-1 text-xs font-semibold text-slate-700">{row.service_type === 'FLETE' ? 'FLETE' : 'DESCARGA'}</span></td>
                <td className="whitespace-nowrap text-sm font-medium text-slate-800">{row.plate || '-'}</td>
                <td className="max-w-32 truncate text-sm text-slate-700 xl:max-w-40 2xl:max-w-56" title={row.driver_name || undefined}>{row.driver_name || <span className="text-slate-400">-</span>}</td>
                <td className="max-w-32 truncate text-sm text-slate-700 xl:max-w-40 2xl:max-w-64" title={row.provider_name || undefined}>{row.provider_name || <span className="text-slate-400">-</span>}</td>
                <td className={`whitespace-nowrap text-right text-sm font-bold ${row.stage === 'ANULADO' && row.status !== 'CONSUMIDO' ? 'text-slate-400 line-through' : 'text-slate-900'}`} data-sort-value={row.amount_pen}>{amount(row.amount_pen)}</td>
                <td className="text-sm"><a className="whitespace-nowrap font-semibold text-[#1F1D1B] underline" href={`/torre-control?despacho=${encodeURIComponent(row.dispatch_id)}`} title={row.operation_state || undefined}>{row.dispatch_number}</a></td>
                <td className="text-center"><span title={`${ledgerLabels[row.status]}${row.status === 'CONSUMIDO' && row.stage === 'ANULADO' ? ' · la cancelación operativa no revierte este costo ya registrado' : ''}`}><StatusBadge tone={stageTones[row.stage]}>{stageLabels[row.stage]}</StatusBadge></span></td>
              </tr>)}
          </tbody>
        </DataTable>
      </div>
      <TablePagination total={pg.total} page={pg.page} pageSize={pg.pageSize} onPageChange={pg.setPage} onPageSizeChange={pg.setPageSize} itemLabel="servicios" compact />
    </div>
  </section>
}
