'use client'
import { useMemo, useState } from 'react'
import { CalendarRange, Eye, FileDown, Mail, PackageSearch, X } from 'lucide-react'
import { toast } from 'sonner'
import { shipmentCarrier, shipmentUnit } from '@/lib/shipment-change'
import { Cut } from '@/components/ui/cut'
import { DataTable } from '@/components/ui/data-table'
import { Modal } from '@/components/ui/modal'
import { limaDay, monthDays, portalTime, portalAllowedTime, requestAnticipation, requestFamily, type PortalRequest } from '@/lib/tracking-calendar'
import { contentShort, namedComponents } from '@/lib/request-content'
import { PORTAL_ORIGINS, calendarReference, originStyle, portalExtraRefs, portalOrigins, portalParty, portalReference, portalStatus, type PortalAccess, type PortalOrigin, type PortalRow, type PortalTone } from '@/lib/tracking-portal'
import { OriginBadge, OriginBadges, PortalDocButtons, StatusPill } from '@/components/tracking/PortalBits'
import { ProgramacionEnvio, descargarProgramacion } from '@/components/tracking/ProgramacionEnvio'
import type { ProgRow } from '@/lib/tracking-programacion-pdf'

// Calendario del portal público: cada servicio se marca por lo que despacha (OT, subcontrato, error, garantía, OS, OC, RQ) en su
// fecha de salida programada o, si aún no tiene ruta, en la fecha de atención solicitada. Hoy (despacho actual) y
// mañana (despacho del día siguiente) se resaltan. Debajo, el registro de solicitudes desde la más reciente.

type Props = { month: string; onMonth: (month: string) => void; requests: PortalRequest[]; rows: PortalRow[]; access: PortalAccess; /** Solo TMS: botón para confirmar el contenido */ onContent?: (request: PortalRequest) => void }
type CalEvent = { id: string; day: string; origins: PortalOrigin[]; ref: string; code: string; label: string; bg: string; text: string }

const attentionDay = (r: PortalRequest) => r.required_at ? limaDay(r.required_at) : r.required_date?.slice(0, 10)
const addDays = (day: string, n: number) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const serviceLabel = (r: PortalRequest) => r.attention_mode === 'RECOJO_CLIENTE' ? 'Recojo por cliente' : r.request_type === 'RECOJO' ? 'Recojo' : r.request_type === 'TRASLADO' ? 'Punto a punto' : 'Entrega'
const district = (r: PortalRequest) => (r.request_type === 'RECOJO' ? r.pickup_district : r.delivery_district) || r.delivery_zone || '—'
const dayLabel = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}`
const hourLima = (value: string) => new Date(value).toLocaleTimeString('es-PE', { timeZone: 'America/Lima', hour: '2-digit', minute: '2-digit', hour12: false })
const routeTime = (value: string) => new Date(value).toLocaleString('es-PE', { timeZone: 'America/Lima', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })

/** Etiquetas, código y contenido de una solicitud. «Madre» sola no se repite bajo el código. */
const content = (r: PortalRequest | PortalRow) => { const text = contentShort(r.components, r.content?.state); return { origins: portalOrigins(r), ref: portalReference(r), family: text.includes(' + ') || r.content?.state === 'POR_CONFIRMAR' ? text : '' } }

/** Lo que muestra el calendario: una sola línea por servicio. «Por confirmar» reemplaza a «Solicitado», que es lo que falta hacer. */
const calendarEntry = (r: PortalRequest | PortalRow, status: PortalTone) => ({ origins: portalOrigins(r), ref: calendarReference(r), code: r.request_number, ...status, label: r.content?.state === 'POR_CONFIRMAR' && status.label === 'Solicitado' ? 'Por confirmar' : status.label })

const CONTENT_OPEN = ['PENDIENTE DE APROBACIÓN', 'PENDIENTE', 'REPROGRAMADA', 'APROBADA', 'OBSERVADA', 'ASIGNADA']

export { OriginBadge }

export function TrackingCalendar({ month, onMonth, requests, rows, access, onContent }: Props) {
  const [detail, setDetail] = useState<PortalRequest | null>(null)
  const [selected, setSelected] = useState('')
  const [basis, setBasis] = useState<'scheduled' | 'registered' | 'attention'>('scheduled')
  const [view, setView] = useState<'month' | 'week' | 'day'>('month')
  const [search, setSearch] = useState('')
  const [hidden, setHidden] = useState<PortalOrigin[]>([])
  // Servicios elegidos para el informe de programación (se conservan al cambiar de mes: la semana puede cruzar meses)
  const [picked, setPicked] = useState<Map<string, ProgRow>>(new Map())
  const [sending, setSending] = useState(false)
  const [pdfBusy, setPdfBusy] = useState(false)
  const days = useMemo(() => monthDays(month), [month])
  const today = limaDay(new Date().toISOString()), tomorrow = addDays(today, 1)

  // Última parada de cada solicitud (las filas vienen de la salida más reciente a la más antigua).
  const requestOf = useMemo(() => new Map(requests.map(r => [r.id, r])), [requests])
  const stopOf = useMemo(() => {
    const m = new Map<string, PortalRow>()
    rows.forEach(r => { if (!m.has(r.request_id)) m.set(r.request_id, r) })
    return m
  }, [rows])
  const events = useMemo<CalEvent[]>(() => [
    ...rows.map(r => ({ id: `${r.dispatch_id}-${r.request_id}`, day: limaDay(r.scheduled_departure), ...calendarEntry(requestOf.get(r.request_id) || r, portalStatus(r)) })),
    ...requests.filter(r => !stopOf.has(r.id)).map(r => ({ id: r.id, day: attentionDay(r) || '', ...calendarEntry(r, portalStatus(null, r.status)) })),
  ], [requests, rows, stopOf, requestOf])
  const counts = useMemo(() => {
    const c = new Map<PortalOrigin, number>()
    events.filter(e => e.day.startsWith(month)).forEach(e => e.origins.forEach(o => c.set(o, (c.get(o) || 0) + 1)))
    return c
  }, [events, month])
  // Un servicio con varios contenidos se oculta solo si todos sus tipos están ocultos
  const visible = (origins: PortalOrigin[]) => origins.some(o => !hidden.includes(o))
  const shown = events.filter(e => visible(e.origins))
  const toggle = (key: PortalOrigin) => setHidden(h => h.includes(key) ? h.filter(k => k !== key) : [...h, key])

  const anchor = selected || (today.startsWith(month) ? today : `${month}-01`)
  const index = Math.max(0, days.indexOf(anchor))
  const visibleDays = view === 'day' ? [anchor] : view === 'week' ? days.slice(Math.floor(index / 7) * 7, Math.floor(index / 7) * 7 + 7) : days
  // El día elegido en el calendario filtra la tabla; sin día elegido, la semana o el día visibles (el mes muestra todo).
  const activeDays = selected ? [selected] : view === 'month' ? null : visibleDays
  // Fecha programada = la misma del calendario: salida de la ruta o, sin ruta, la atención solicitada.
  const scheduledDay = (r: PortalRequest) => { const stop = stopOf.get(r.id); return stop ? limaDay(stop.scheduled_departure) : attentionDay(r) || '' }
  const filtered = requests.filter(r => visible(portalOrigins(r))
    && (!activeDays || activeDays.includes(basis === 'registered' ? limaDay(r.created_at) : basis === 'attention' ? attentionDay(r) || '' : scheduledDay(r)))
    && [r.request_number, r.ot_code, r.parent_ot, r.reference_number, r.purchase_order, r.client_name, r.supplier_name, r.delivery_address, district(r), stopOf.get(r.id)?.plate, stopOf.get(r.id)?.driver_name, stopOf.get(r.id)?.dispatch_number, requestFamily(r).codes.join(' ')].join(' ').toLowerCase().includes(search.toLowerCase()))
  const progRow = (r: PortalRequest): ProgRow => {
    const stop = stopOf.get(r.id)
    return {
      id: r.id, day: scheduledDay(r), scheduled: Boolean(stop), request_number: r.request_number,
      reference: portalReference(r), family: content(r).family,
      party: portalParty(r).name || '', service: serviceLabel(r),
      origin: r.pickup_address?.toUpperCase().includes((r.pickup_district || '').toUpperCase()) ? r.pickup_address : [r.pickup_address, r.pickup_district].filter(Boolean).join(' · '), destination: r.delivery_address || '', district: district(r),
      attention: r.required_at ? portalTime(r.required_at) : `${r.required_date ? dayLabel(r.required_date.slice(0, 10)) : '—'} · sin hora`,
      departure: stop ? hourLima(stop.scheduled_departure) : '', route: stop?.dispatch_number || '',
      plate: !stop ? '' : stop.plate && stop.plate !== 'EXTERNO' ? stop.plate : stop.modalidad === 'RECOJO_CLIENTE' ? 'Del cliente' : shipmentUnit(stop) || 'Por asignar',
      driver: !stop ? '' : shipmentCarrier(stop) || (stop.modalidad === 'RECOJO_CLIENTE' ? 'Del cliente' : 'Por asignar'),
      status: portalStatus(stop, r.status).label,
    }
  }
  const togglePick = (r: PortalRequest) => setPicked(m => { const n = new Map(m); if (n.has(r.id)) n.delete(r.id); else n.set(r.id, progRow(r)); return n })
  const allShownPicked = filtered.length > 0 && filtered.every(r => picked.has(r.id))
  const togglePickAll = () => setPicked(m => {
    const n = new Map(m)
    if (allShownPicked) filtered.forEach(r => n.delete(r.id)); else filtered.forEach(r => n.set(r.id, progRow(r)))
    return n
  })
  // Próxima semana: lunes a domingo siguientes, por fecha programada (respeta los orígenes ocultos)
  const pickNextWeek = () => {
    const dow = new Date(`${today}T12:00:00Z`).getUTCDay()
    const monday = addDays(today, ((8 - dow) % 7) || 7), sunday = addDays(monday, 6)
    const list = requests.filter(r => visible(portalOrigins(r)) && r.status !== 'CANCELADA' && r.status !== 'ANULADA')
      .filter(r => { const d = scheduledDay(r); return d >= monday && d <= sunday })
    setPicked(m => { const n = new Map(m); list.forEach(r => n.set(r.id, progRow(r))); return n })
    const crosses = !monday.startsWith(month) || !sunday.startsWith(month)
    toast.success(`${list.length} servicio${list.length === 1 ? '' : 's'} del ${dayLabel(monday)} al ${dayLabel(sunday)} seleccionado${list.length === 1 ? '' : 's'}`
      + (crosses ? '. La semana cruza de mes: cambie al otro mes y pulse de nuevo para sumar esos días.' : ''))
  }
  const pdf = async () => {
    setPdfBusy(true)
    try { await descargarProgramacion([...picked.values()]) } catch (e) { toast.error('No se pudo generar el PDF: ' + (e as Error).message) } finally { setPdfBusy(false) }
  }
  const navigate = (direction: number) => {
    const day = addDays(anchor, direction * (view === 'week' ? 7 : 1))
    if (!day.startsWith(month)) onMonth(day.slice(0, 7)); setSelected(day)
  }
  const dayEvents = (day: string) => shown.filter(e => e.day === day)
  const perCell = view === 'month' ? 4 : 12
  const dayMark = (day: string) => day === today ? { ring: 'border-blue-500 bg-blue-50 ring-1 ring-blue-500', tag: 'Hoy · despacho', tagCls: 'bg-blue-600 text-white' }
    : day === tomorrow ? { ring: 'border-amber-400 bg-amber-50 ring-1 ring-amber-400', tag: 'Mañana', tagCls: 'bg-amber-500 text-white' } : null
  const detailStop = detail ? stopOf.get(detail.id) : undefined

  return <div className="space-y-4">
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">{[
      { label: 'Solicitudes del período', count: requests.length },
      { label: 'Pendientes de programación', count: requests.filter(r => ['PENDIENTE', 'APROBADA', 'REPROGRAMADA', 'PENDIENTE DE APROBACIÓN'].includes(r.status)).length },
      { label: 'Despacho de hoy', count: events.filter(e => e.day === today).length },
      { label: 'Despacho de mañana', count: events.filter(e => e.day === tomorrow).length },
    ].map(k => <div key={k.label} className="flex items-center justify-between rounded-lg border bg-white px-3 py-2"><p className="text-xs text-slate-500">{k.label}</p><strong className="text-xl tabular-nums text-[#1F1D1B]">{k.count}</strong></div>)}</div>

    <section className="rounded-xl border border-slate-200 bg-white p-3 sm:p-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div><h2 className="font-bold text-[#1F1D1B]">Calendario de transporte</h2><p className="text-xs text-slate-500">Cada servicio con el código y el tipo de lo que se despacha · horario de Lima</p></div>
        <div className="flex flex-wrap gap-1.5 text-sm">
          <input aria-label="Mes consultado" type="month" value={month} onChange={e => { if (e.target.value) { onMonth(e.target.value); setSelected('') } }} className="h-9 rounded-lg border px-2" />
          <select aria-label="Vista del calendario" value={view} onChange={e => setView(e.target.value as typeof view)} className="h-9 rounded-lg border px-2"><option value="month">Mes</option><option value="week">Semana</option><option value="day">Día</option></select>
          {view !== 'month' && <>
            <button aria-label="Período anterior" onClick={() => navigate(-1)} className="h-9 rounded-lg border px-3">‹</button>
            <input type="date" aria-label="Día de referencia" value={anchor} onChange={e => { if (e.target.value) { setSelected(e.target.value); if (!e.target.value.startsWith(month)) onMonth(e.target.value.slice(0, 7)) } }} className="h-9 rounded-lg border px-2" />
            <button aria-label="Período siguiente" onClick={() => navigate(1)} className="h-9 rounded-lg border px-3">›</button>
          </>}
          <button onClick={() => { onMonth(today.slice(0, 7)); setSelected(today) }} className="h-9 rounded-lg border px-3">Hoy</button>
        </div>
      </div>
      <div className="mb-2 flex flex-wrap items-center gap-1.5" role="group" aria-label="Filtrar por origen">
        {PORTAL_ORIGINS.filter(o => counts.get(o.key) || hidden.includes(o.key)).map(o => {
          const off = hidden.includes(o.key)
          return <button key={o.key} type="button" aria-pressed={!off} onClick={() => toggle(o.key)}
            className={`inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs font-semibold transition ${off ? 'border-slate-200 bg-white text-slate-400 line-through' : o.chip}`}>
            {o.label}<span className="tabular-nums opacity-70">{counts.get(o.key) || 0}</span>
          </button>
        })}
        {hidden.length > 0 && <button type="button" onClick={() => setHidden([])} className="text-xs font-medium text-blue-700">Mostrar todo</button>}
        <span className="ml-auto flex items-center gap-3 text-[11px] text-slate-500">
          <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-blue-500" />Hoy · despacho actual</span>
          <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-amber-400" />Mañana</span>
        </span>
      </div>
      <div className={`hidden gap-1 md:grid ${view === 'day' ? 'grid-cols-1' : 'grid-cols-7'}`}>
        {view !== 'day' && ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'].map(day => <div key={day} className="pb-0.5 text-center text-[11px] font-semibold uppercase text-slate-500">{day}</div>)}
        {visibleDays.map(day => {
          const list = dayEvents(day), mark = dayMark(day)
          return <button key={day} onClick={() => setSelected(day === selected ? '' : day)}
            className={`flex min-h-[4.75rem] min-w-0 flex-col rounded-md border p-1 text-left ${day === selected ? 'border-[#1F1D1B] bg-slate-100' : mark ? mark.ring : 'border-slate-200'} ${day.startsWith(month) ? '' : 'opacity-45'}`}>
            <span className="flex w-full items-center justify-between gap-1"><span className="text-xs font-semibold">{Number(day.slice(-2))}</span>{mark && <span className={`truncate rounded px-1 text-[9px] font-bold uppercase ${mark.tagCls}`}>{mark.tag}</span>}</span>
            <span className="mt-0.5 w-full space-y-0.5">
              {list.slice(0, perCell).map(e => <span key={e.id} title={[e.ref, e.code, e.label].join(' · ')} className={`block truncate rounded border-l-[3px] px-1 py-px text-[10px] leading-4 ${originStyle(e.origins[0]).bar} ${e.bg} ${e.text}`}>
                <b className="text-[11px]">{e.ref.replace(/^OT /, '')}</b><span className="font-medium"> · {e.label}</span>
              </span>)}
              {list.length > perCell && <span className="block text-[10px] font-semibold text-blue-700">+{list.length - perCell} más</span>}
            </span>
          </button>
        })}
      </div>
      <div className="space-y-2 md:hidden">
        {visibleDays.filter(day => day.startsWith(month) && dayEvents(day).length).map(day => {
          const mark = dayMark(day)
          return <div key={day} className={`rounded-lg border p-2 ${mark ? mark.ring : ''}`}>
            <button onClick={() => setSelected(day === selected ? '' : day)} className="mb-1 flex items-center gap-2 text-sm font-semibold text-[#1F1D1B]">{new Date(`${day}T12:00:00-05:00`).toLocaleDateString('es-PE', { weekday: 'long', day: 'numeric', month: 'long' })}{mark && <span className={`rounded px-1 text-[10px] uppercase ${mark.tagCls}`}>{mark.tag}</span>}</button>
            {dayEvents(day).map(e => <div key={e.id} title={[e.ref, e.code, e.label].join(' · ')} className={`mb-1 truncate rounded border-l-4 px-2 py-1 text-xs ${originStyle(e.origins[0]).bar} ${e.bg} ${e.text}`}><b>{e.ref}</b> · {e.code} · {e.label}</div>)}
          </div>
        })}
        {!visibleDays.some(day => dayEvents(day).length) && <p className="text-sm text-slate-500">No hay servicios en este período.</p>}
      </div>
    </section>

    <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
        <div><h2 className="font-bold text-[#1F1D1B]">Registro de solicitudes</h2><p className="text-xs text-slate-500">Registro, atención solicitada y fecha programada · horario de Lima{selected ? ` · filtrado al ${dayLabel(selected)}` : ''}</p></div>
        <div className="flex flex-wrap gap-2">
          <select aria-label="Fecha para filtrar solicitudes" value={basis} onChange={e => setBasis(e.target.value as typeof basis)} className="h-9 rounded-lg border px-2 text-sm"><option value="scheduled">Fecha programada</option><option value="registered">Fecha de registro</option><option value="attention">Fecha de atención</option></select>
          {selected && <button onClick={() => setSelected('')} className="text-xs text-blue-700">Ver todo</button>}
          <input aria-label="Buscar solicitud" value={search} onChange={e => setSearch(e.target.value)} placeholder="OT, solicitud, ruta, cliente o placa" className="h-9 w-56 rounded-lg border px-2 text-sm" />
          <button type="button" onClick={pickNextWeek} className="inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-sm text-[#1F1D1B]" title="Selecciona los servicios programados de lunes a domingo de la semana siguiente"><CalendarRange className="h-4 w-4" />Próxima semana</button>
        </div>
      </div>
      {picked.size > 0 && <div className="flex flex-wrap items-center gap-2 border-b bg-blue-50 px-4 py-2 text-sm">
        <strong className="text-[#1F1D1B]">{picked.size} servicio{picked.size === 1 ? '' : 's'} seleccionado{picked.size === 1 ? '' : 's'}</strong>
        <span className="text-xs text-slate-600">para el informe de programación</span>
        <span className="ml-auto flex flex-wrap gap-2">
          <button type="button" onClick={() => setPicked(new Map())} className="inline-flex h-8 items-center gap-1 rounded-lg border bg-white px-2.5 text-xs"><X className="h-3.5 w-3.5" />Limpiar</button>
          <button type="button" disabled={pdfBusy} onClick={pdf} className="inline-flex h-8 items-center gap-1 rounded-lg border bg-white px-2.5 text-xs font-semibold text-[#1F1D1B] disabled:opacity-50"><FileDown className="h-3.5 w-3.5" />{pdfBusy ? 'Generando…' : 'Generar PDF'}</button>
          <button type="button" onClick={() => setSending(true)} className="inline-flex h-8 items-center gap-1 rounded-lg bg-[#1F1D1B] px-2.5 text-xs font-semibold text-white"><Mail className="h-3.5 w-3.5" />Enviar por correo</button>
        </span>
      </div>}
      <div className="overflow-x-auto"><DataTable dense className="w-full min-w-[1320px] whitespace-nowrap text-left text-xs">
        <thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr><th className="w-8 px-3 py-2"><input type="checkbox" aria-label="Seleccionar las solicitudes mostradas" checked={allShownPicked} onChange={togglePickAll} disabled={!filtered.length} /></th>{['Registro', 'Solicitud', 'OT / OC / OS / RQ', 'Cliente / Proveedor', 'Servicio', 'Distrito', 'Atención solicitada', 'Fecha programada', 'Estado', 'Ruta', 'Unidad', 'Conductor', 'Contenido', 'Origen', 'Destino', 'Acciones'].map(h => <th key={h} className={`px-3 py-2 ${h === 'Acciones' ? 'sticky right-0 z-10 bg-slate-50' : ''}`}>{h}</th>)}</tr></thead>
        <tbody className="divide-y">
          {filtered.map(r => {
            const stop = stopOf.get(r.id)
            return <tr key={r.id} className={`group ${picked.has(r.id) ? 'bg-blue-50/60' : 'hover:bg-slate-50'}`}>
              <td className="px-3 py-2"><input type="checkbox" aria-label={`Seleccionar ${r.request_number}`} checked={picked.has(r.id)} onChange={() => togglePick(r)} /></td>
              <td className="whitespace-nowrap px-3 py-2">{portalTime(r.created_at)}</td>
              <td className="px-3 py-2">{r.request_number}</td>
              <td className="px-3 py-2"><span className="flex items-center gap-1.5"><OriginBadges origins={portalOrigins(r)} /><span className="font-semibold text-slate-800">{portalReference(r)}</span></span></td>
              <td className="px-3 py-2">{(() => { const p = portalParty(r); return p.name
                ? <Cut max="max-w-44" title={`${p.label}: ${p.name}`}>{p.name}</Cut>
                : <span className="text-slate-400">—</span> })()}</td>
              <td className="px-3 py-2 font-medium">{serviceLabel(r)}</td>
              <td className="px-3 py-2"><Cut max="max-w-32">{district(r)}</Cut></td>
              <td className="whitespace-nowrap px-3 py-2">{r.required_at ? portalTime(r.required_at) : `${r.required_date?.slice(0,10) || '—'} · sin hora`}</td>
              <td className="whitespace-nowrap px-3 py-2 font-semibold text-slate-800">{stop ? dayLabel(limaDay(stop.scheduled_departure)) : <span className="text-xs font-normal text-slate-500">Por programar</span>}</td>
              <td className="px-3 py-2"><StatusPill tone={portalStatus(stop, r.status)} /></td>
              <td className="px-3 py-2 font-medium text-slate-700">{stop?.dispatch_number || '—'}</td>
              <td className="px-3 py-2">{stop ? (stop.plate && stop.plate !== 'EXTERNO' ? stop.plate : shipmentUnit(stop) || 'Por asignar') : '—'}</td>
              <td className="px-3 py-2">{stop ? <Cut max="max-w-40">{shipmentCarrier(stop) || 'Por asignar'}</Cut> : '—'}</td>
              <td className="px-3 py-2">{contentShort(r.components, r.content?.state) ? <Cut max="max-w-40" title={namedComponents(r.components).map(c => c.code).join(' · ')}>{contentShort(r.components, r.content?.state)}</Cut> : '—'}</td>
              <td className="px-3 py-2"><Cut max="max-w-44">{r.pickup_address || '—'}</Cut></td>
              <td className="px-3 py-2"><Cut max="max-w-44">{r.delivery_address || '—'}</Cut></td>
              <td className={`sticky right-0 px-3 py-2 text-right group-hover:bg-slate-50 ${picked.has(r.id) ? 'bg-blue-50' : 'bg-white'}`}><button onClick={() => setDetail(r)} className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-300 px-2.5 text-xs font-semibold text-[#1F1D1B] hover:bg-white"><Eye className="h-3.5 w-3.5" />Ver detalle</button></td>
            </tr>
          })}
          {!filtered.length && <tr><td colSpan={17} className="p-8 text-center text-slate-500">No hay solicitudes para los filtros seleccionados.</td></tr>}
        </tbody>
      </DataTable></div>
    </section>

    {sending && <ProgramacionEnvio rows={[...picked.values()]} onClose={() => setSending(false)} />}

    <Modal isOpen={Boolean(detail)} onClose={() => setDetail(null)} title={`Detalle · ${detail?.request_number || ''}`} maxWidth="max-w-3xl">
      {detail && <div className="space-y-4 text-sm">
        <div className="flex flex-wrap items-center gap-2"><OriginBadges origins={portalOrigins(detail)} /><strong className="text-base text-[#1F1D1B]">{portalReference(detail)}</strong><StatusPill tone={portalStatus(detailStop, detail.status)} /></div>
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
          {[
            ['Solicitud', detail.request_number], ['Contenido', detail.content?.state === 'POR_CONFIRMAR' ? 'Por confirmar por Despacho' : namedComponents(detail.components).map(c => c.code).join(' · ') || 'OT madre'],
            ...(detail.content?.state === 'CONFIRMADO' ? [['Confirmado por', `${detail.content.confirmed_by} · ${portalTime(detail.content.confirmed_at)}`]] : []), [portalParty(detail).label, portalParty(detail).name || '—'],
            ...(detail.parent_ot ? [['OT madre', detail.parent_ot]] : []),
            ...(portalExtraRefs(detail).length ? [['Otras referencias', portalExtraRefs(detail).join(' · ')]] : []),
            ['Servicio', `${serviceLabel(detail)} · ${detail.delivery_zone || 'Sin zona'}`], ['Registro', portalTime(detail.created_at)],
            ['Origen', [detail.pickup_address, detail.pickup_district].filter(Boolean).join(' · ')], ['Destino', [detail.delivery_address, detail.delivery_district].filter(Boolean).join(' · ')],
            ['Entrega solicitada', detail.required_at ? portalTime(detail.required_at) : `${detail.required_date?.slice(0, 10) || '—'} · sin hora`],
            ['Anticipación', `${requestAnticipation(detail).label}${requestAnticipation(detail).earliest ? ` · primera fecha ${portalAllowedTime(requestAnticipation(detail).earliest)}` : ''}`],
            ...(detailStop ? [['Ruta', `${detailStop.dispatch_number} · salida ${routeTime(detailStop.scheduled_departure)}`], ['Unidad', shipmentUnit(detailStop) ? detailStop.driver_name : `${detailStop.plate || '—'} · ${detailStop.driver_name || 'Conductor por asignar'}`]] : []),
          ].map(([k, v]) => <div key={k}><dt className="text-xs text-slate-500">{k}</dt><dd className="font-medium text-slate-900">{v}</dd></div>)}
        </dl>
        {onContent && detail.content && detail.content.state !== 'NO_APLICA' && <button type="button" onClick={() => { const r = detail; setDetail(null); onContent(r) }} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#1F1D1B] px-3 text-xs font-semibold text-white"><PackageSearch className="h-4 w-4" />{!CONTENT_OPEN.includes(detail.status) ? 'Ver contenido' : detail.content.state === 'CONFIRMADO' ? 'Ver o cambiar contenido' : 'Confirmar contenido'}</button>}
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <p className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">Documentos</p>
          {detailStop ? <PortalDocButtons row={detailStop} access={access} /> : <p className="text-xs text-slate-500">Disponibles cuando el servicio tenga ruta programada.</p>}
        </div>
      </div>}
    </Modal>
  </div>
}
