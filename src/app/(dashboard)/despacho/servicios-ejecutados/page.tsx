'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FileSpreadsheet, Loader2, RefreshCw } from 'lucide-react'
import { PageHeader } from '@/components/ui/page-header'
import { DataTable } from '@/components/ui/data-table'
import { TablePagination } from '@/components/ui/table-pagination'
import { usePagination } from '@/lib/use-pagination'
import { createClient } from '@/lib/supabase/client'
import {
  ESTADO_COSTO, FILTROS_VACIOS, MODALIDAD, describirFiltros, diferencia, enCurso, exportarExcel, fechaPe, filtrar, porTransportista, referencia, resumen, soles,
  type EstadoCosto, type Filtros, type Modalidad, type ServicioRow,
} from '@/lib/despacho/servicios-ejecutados'

const lima = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'America/Lima' })
const field = 'min-h-11 rounded-lg border border-slate-300 px-3 text-sm'
const TONO_COSTO: Record<EstadoCosto, string> = {
  FINAL: 'bg-emerald-50 text-emerald-800', PROGRAMADO: 'bg-amber-50 text-amber-900', REFERENCIAL: 'bg-slate-100 text-slate-700', SIN_COSTO: 'bg-slate-50 text-slate-500',
}
const TONO_MODALIDAD: Record<Modalidad, string> = { PROPIA: 'text-[#002855]', TERCERO: 'text-[#B91C1C]', EXTERNO: 'text-slate-500' }

// Columnas de la tabla: título y valor para ordenar (el mismo texto que se ve)
const COLS: { h: string; v: (r: ServicioRow) => string | number | null; num?: boolean }[] = [
  { h: 'Fecha', v: r => r.fecha }, { h: 'Viaje', v: r => Number(r.viaje) || String(r.viaje) }, { h: 'Modalidad', v: r => MODALIDAD[r.modalidad] },
  { h: 'Transportista', v: r => r.transportista }, { h: 'Placa', v: r => r.placa }, { h: 'Conductor', v: r => r.conductor },
  { h: 'Cliente', v: r => r.cliente }, { h: 'OT', v: r => r.ot }, { h: 'OC / OS / RQ', v: r => referencia(r) },
  { h: 'Solicitud', v: r => r.solicitud }, { h: 'Servicio', v: r => r.tipo_servicio },
  { h: 'Costo S/ (sin IGV)', v: r => r.costo, num: true }, { h: 'Tarifario S/', v: r => r.tarifa ?? null, num: true },
  { h: 'Costo − tarifario', v: r => diferencia(r), num: true }, { h: 'Estado del costo', v: r => ESTADO_COSTO[r.estado_costo] }, { h: 'Estado del viaje', v: r => r.estado_viaje },
]

/** Servicios ejecutados por transportista (flota propia y terceros): una fila por solicitud de cada viaje que salió. */
export default function ServiciosEjecutadosPage() {
  const [today] = useState(() => lima(new Date()))
  const [from, setFrom] = useState(() => `${lima(new Date()).slice(0, 8)}01`), [to, setTo] = useState(today)
  const [rows, setRows] = useState<ServicioRow[]>([]), [loading, setLoading] = useState(true), [error, setError] = useState(''), [exporting, setExporting] = useState(false)
  const [f, setF] = useState<Filtros>(FILTROS_VACIOS)
  const set = <K extends keyof Filtros>(k: K, v: Filtros[K]) => setF(p => ({ ...p, [k]: v }))

  // Solo vale la respuesta de la última consulta: al cambiar fechas rápido, una respuesta vieja no pisa a la nueva
  const consulta = useRef(0)
  const load = useCallback(async () => {
    const n = ++consulta.current
    if (!from || !to) { setRows([]); setError('Elija las fechas Desde y Hasta.'); setLoading(false); return }
    setLoading(true)
    const { data, error: e } = await createClient().rpc('servicios_ejecutados_report', { p_from: from, p_to: to })
    if (n !== consulta.current) return
    if (e) { setRows([]); setError(e.message.includes('hasta un año') ? 'Elija un período de hasta un año.' : `No se pudo cargar el reporte: ${e.message}`) }
    else { setError(''); setRows((data || []) as ServicioRow[]) }
    setLoading(false)
  }, [from, to])
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load() }, [load])

  const view = useMemo(() => filtrar(rows, f), [rows, f])
  const s = useMemo(() => resumen(view), [view])
  const subtotales = useMemo(() => porTransportista(view), [view])
  const pg = usePagination(view, 'servicios-ejecutados', (r, col) => COLS[col] ? COLS[col].v(r) : '')
  const opciones = useMemo(() => ({
    transportistas: [...new Set(rows.map(r => r.transportista))].sort((a, b) => a.localeCompare(b, 'es')),
    tipos: [...new Set(rows.map(r => r.tipo_servicio).filter(Boolean) as string[])].sort(),
    clientes: [...new Set(rows.map(r => r.cliente).filter(Boolean) as string[])].sort((a, b) => a.localeCompare(b, 'es')),
  }), [rows])
  const activos = describirFiltros(f)

  const exportar = async () => {
    setExporting(true)
    try { await exportarExcel(view, { desde: from, hasta: to, filtros: activos }) }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo exportar') } finally { setExporting(false) }
  }

  const tarjeta = (titulo: string, valor: string, detalle: string, color: string) => <div className="rounded-xl border border-slate-200 bg-white p-3" style={{ borderTop: `3px solid ${color}` }}>
    <p className="text-xs font-semibold uppercase text-slate-500">{titulo}</p><p className="mt-1 text-xl font-bold tabular-nums text-slate-900">{valor}</p><p className="text-xs text-slate-600">{detalle}</p></div>

  return <div className="space-y-4">
    <PageHeader title="Servicios ejecutados" showTitle description="Por transportista: flota propia y terceros. Una fila por solicitud de cada viaje que salió, en hora de Lima. Montos en soles sin IGV."
      actions={<>
        <button type="button" onClick={() => void load()} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold"><RefreshCw className="h-4 w-4" aria-hidden />Actualizar</button>
        <button type="button" disabled={exporting || !view.length} onClick={() => void exportar()} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-emerald-700 px-3 text-sm font-semibold text-white disabled:opacity-50"><FileSpreadsheet className="h-4 w-4" aria-hidden />{exporting ? 'Generando…' : 'Descargar Excel'}</button>
      </>} />

    <section aria-label="Filtros" className="space-y-2 rounded-xl border border-slate-200 bg-white p-3 text-sm">
      <div className="flex flex-wrap items-end gap-2">
        <label className="font-semibold">Desde<input type="date" value={from} max={to} onChange={e => setFrom(e.target.value)} className={`mt-1 block ${field}`} /></label>
        <label className="font-semibold">Hasta<input type="date" value={to} min={from} max={today} onChange={e => setTo(e.target.value)} className={`mt-1 block ${field}`} /></label>
        <label className="font-semibold">Flota<select value={f.modalidad} onChange={e => set('modalidad', e.target.value as Filtros['modalidad'])} className={`mt-1 block ${field}`}>
          <option value="">Todas</option>{(Object.keys(MODALIDAD) as Modalidad[]).map(m => <option key={m} value={m}>{MODALIDAD[m]}</option>)}</select></label>
        <label className="font-semibold">Transportista<select value={f.transportista} onChange={e => set('transportista', e.target.value)} className={`mt-1 block max-w-64 ${field}`}>
          <option value="">Todos</option>{opciones.transportistas.map(t => <option key={t} value={t}>{t}</option>)}
          {f.transportista && !opciones.transportistas.includes(f.transportista) && <option value={f.transportista}>{f.transportista} (sin servicios en el período)</option>}</select></label>
        <label className="font-semibold">Buscar<input value={f.buscar} onChange={e => set('buscar', e.target.value)} placeholder="Viaje, solicitud, RUC…" className={`mt-1 block w-52 ${field}`} /></label>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="font-semibold">Placa<input value={f.placa} onChange={e => set('placa', e.target.value)} placeholder="BCW838" className={`mt-1 block w-28 ${field}`} /></label>
        <label className="font-semibold">Conductor<input value={f.conductor} onChange={e => set('conductor', e.target.value)} placeholder="Apellido" className={`mt-1 block w-36 ${field}`} /></label>
        <label className="font-semibold">Cliente<input list="se-clientes" value={f.cliente} onChange={e => set('cliente', e.target.value)} placeholder="Nombre o RUC" className={`mt-1 block w-48 ${field}`} />
          <datalist id="se-clientes">{opciones.clientes.map(c => <option key={c} value={c} />)}</datalist></label>
        <label className="font-semibold">OT<input value={f.ot} onChange={e => set('ot', e.target.value)} placeholder="16572" className={`mt-1 block w-24 ${field}`} /></label>
        <label className="font-semibold">Referencia<select value={f.refTipo} onChange={e => set('refTipo', e.target.value as Filtros['refTipo'])} className={`mt-1 block ${field}`}>
          <option value="">Todas</option><option value="OC">OC</option><option value="OS">OS</option><option value="RQ">RQ</option><option value="SIN">Sin OC/OS/RQ</option></select></label>
        <label className="font-semibold">N° OC / OS / RQ<input value={f.refNumero} onChange={e => set('refNumero', e.target.value)} className={`mt-1 block w-32 ${field}`} /></label>
        <label className="font-semibold">Servicio<select value={f.tipoServicio} onChange={e => set('tipoServicio', e.target.value)} className={`mt-1 block ${field}`}>
          <option value="">Todos</option>{opciones.tipos.map(t => <option key={t} value={t}>{t}</option>)}</select></label>
        <label className="font-semibold">Costo<select value={f.estadoCosto} onChange={e => set('estadoCosto', e.target.value as Filtros['estadoCosto'])} className={`mt-1 block ${field}`}>
          <option value="">Todos</option>{(Object.keys(ESTADO_COSTO) as EstadoCosto[]).map(k => <option key={k} value={k}>{ESTADO_COSTO[k]}</option>)}</select></label>
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <label className="inline-flex min-h-11 items-center gap-2"><input type="checkbox" checked={f.terminados} onChange={e => set('terminados', e.target.checked)} className="h-4 w-4" />Solo viajes terminados</label>
        <label className="inline-flex min-h-11 items-center gap-2"><input type="checkbox" checked={f.ocultarSinEvidencia} onChange={e => set('ocultarSinEvidencia', e.target.checked)} className="h-4 w-4" />Ocultar viajes sin evidencia</label>
        {activos.length > 0 && <button type="button" onClick={() => setF(FILTROS_VACIOS)} className="min-h-11 rounded-lg border px-3 font-semibold">Limpiar filtros</button>}
      </div>
    </section>

    {error && <p role="alert" className="rounded-lg border border-rose-300 bg-rose-50 p-3 text-sm text-rose-900">{error}</p>}
    {loading ? <p role="status" className="flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-slate-400" aria-hidden /><span className="sr-only">Cargando servicios…</span></p> : <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {tarjeta('Servicios', s.servicios.toLocaleString('es-PE'), `${s.viajes} viajes`, '#002855')}
        {tarjeta('Flota propia', soles(s.propia.costo), `${s.propia.viajes} viajes · tarifario ${soles(s.propia.tarifa)}`, '#0F766E')}
        {tarjeta('Terceros', `${s.tercero.viajes} viajes`, `costo ${soles(s.tercero.costo)}`, '#B91C1C')}
        {tarjeta('Costo final terceros', soles(s.tercero.final), `programado, cierre pendiente ${soles(s.tercero.programado)}`, '#D97706')}
        {tarjeta('Recojo por el cliente', `${s.externo.viajes} viajes`, 'sin costo', '#475569')}
      </div>

      {subtotales.length > 0 && <section aria-label="Subtotales por transportista" className="rounded-xl border border-slate-200 bg-white">
        <h2 className="border-b border-slate-100 px-3 py-2 text-sm font-bold text-slate-800">Por transportista (empresa)</h2>
        <div className="overflow-x-auto"><DataTable dense sortable={false} className="text-xs">
          <thead><tr><th scope="col">Transportista</th><th scope="col">RUC</th><th scope="col">Flota</th><th scope="col" className="text-right">Viajes</th>
            <th scope="col" className="text-right">Servicios</th><th scope="col" className="text-right">Costo S/</th><th scope="col" className="text-right">De ello final</th></tr></thead>
          <tbody>{subtotales.map(t => <tr key={`${t.modalidad}-${t.transportista}`} className="border-t border-slate-100">
            <td className="p-2"><button type="button" className="text-left font-semibold underline-offset-2 hover:underline" onClick={() => set('transportista', f.transportista === t.transportista ? '' : t.transportista)}
              aria-pressed={f.transportista === t.transportista}>{t.transportista}</button></td>
            <td className="p-2">{t.ruc || '—'}</td><td className={`p-2 font-semibold ${TONO_MODALIDAD[t.modalidad]}`}>{MODALIDAD[t.modalidad]}</td>
            <td className="p-2 text-right tabular-nums">{t.viajes}</td><td className="p-2 text-right tabular-nums">{t.servicios}</td>
            <td className="p-2 text-right tabular-nums">{t.modalidad === 'EXTERNO' ? '—' : soles(t.costo)}</td>
            <td className="p-2 text-right tabular-nums">{t.modalidad === 'EXTERNO' ? '—' : soles(t.final)}</td></tr>)}</tbody>
        </DataTable></div></section>}

      {(s.sinEvidencia > 0 || s.prorrateados > 0) && <p className="rounded-lg bg-slate-50 p-3 text-xs text-slate-700">
        {s.sinEvidencia > 0 && `${s.sinEvidencia} viajes sin evidencia (sin salida registrada, guía ni conformidad; p. ej. cerrados a mano). `}
        {s.prorrateados > 0 && `${s.prorrateados} servicios con el costo del viaje repartido entre sus solicitudes (por peso o en partes iguales).`}</p>}

      {view.length === 0
        ? <p className="rounded-xl border border-slate-200 bg-white p-6 text-center text-slate-500">{rows.length ? 'Ningún servicio con estos filtros.' : 'Sin servicios ejecutados en el período.'}</p>
        : <div className="rounded-xl border border-slate-200 bg-white"><div className="overflow-x-auto"><DataTable dense onSortChange={pg.onSortChange} className="min-w-[1500px] text-xs">
          <thead><tr>{COLS.map(c => <th key={c.h} scope="col" className={c.num ? 'text-right' : ''}>{c.h}</th>)}</tr></thead>
          <tbody>{pg.pageRows.map((r, i) => <tr key={`${r.viaje}-${r.solicitud}-${i}`} className="border-t border-slate-100 align-top">
            <td className="p-2 whitespace-nowrap">{fechaPe(r.fecha)}</td>
            <td className="p-2 tabular-nums">{r.viaje}</td>
            <td className={`p-2 font-semibold ${TONO_MODALIDAD[r.modalidad]}`}>{MODALIDAD[r.modalidad]}</td>
            <td className="p-2">{r.transportista}{r.transportista_ruc && <span className="block text-slate-500">{r.transportista_ruc}</span>}</td>
            <td className="p-2 whitespace-nowrap">{r.placa || '—'}</td>
            <td className="p-2">{r.conductor || '—'}</td>
            <td className="p-2">{r.cliente || '—'}</td>
            <td className="p-2">{r.ot || '—'}</td>
            <td className="p-2 whitespace-nowrap">{referencia(r) || '—'}</td>
            <td className="p-2 whitespace-nowrap">{r.solicitud || '—'}</td>
            <td className="p-2">{r.tipo_servicio || '—'}</td>
            <td className="p-2 text-right tabular-nums whitespace-nowrap">{r.modalidad === 'EXTERNO' ? '—' : soles(r.costo)}</td>
            <td className="p-2 text-right tabular-nums whitespace-nowrap" title={r.referencial != null ? `Tarifa estimada de la solicitud al crearla: ${soles(r.referencial)}` : undefined}>{r.tarifa == null ? <span className="text-slate-400">{r.modalidad === 'EXTERNO' ? '—' : 'sin tarifa'}</span> : soles(r.tarifa)}</td>
            <td className={`p-2 text-right tabular-nums whitespace-nowrap ${(diferencia(r) ?? 0) > 0 ? 'font-semibold text-rose-700' : (diferencia(r) ?? 0) < 0 ? 'text-emerald-700' : 'text-slate-500'}`}>{diferencia(r) == null ? '—' : soles(diferencia(r))}</td>
            <td className="p-2"><span className={`inline-block rounded px-1.5 py-0.5 font-semibold ${TONO_COSTO[r.estado_costo]}`}>{ESTADO_COSTO[r.estado_costo]}</span>
              {r.reparto_tarifario ? <span className="block text-slate-500" title={r.tarifa_destino != null ? `Tarifa a su destino: ${soles(r.tarifa_destino)}` : undefined}>repartido por destino</span> : r.costo_prorrateado && <span className="block text-slate-500">repartido</span>}</td>
            <td className="p-2">{r.estado_viaje}{enCurso(r) && <span className="block text-amber-700">en curso</span>}{r.sin_evidencia && <span className="block text-rose-700">sin evidencia</span>}</td>
          </tr>)}</tbody></DataTable></div>
          <TablePagination total={pg.total} page={pg.page} pageSize={pg.pageSize} onPageChange={pg.setPage} onPageSizeChange={pg.setPageSize} itemLabel="servicios" /></div>}
    </>}
    <p className="text-xs text-slate-500">Terceros: costo <b>Final</b> cuando el cierre económico del viaje está cerrado; si no, flete <b>Programado</b> (acordado). Flota propia: el mismo cálculo, como en el Registro de Servicios. <b>Tarifario</b>: lo que da hoy el Tarifario de Transporte para la placa y paradas del viaje (vacío si falta tarifa; terceros solo si se rigen por el tarifario, como RODTOBER). En una ruta con varios servicios, el costo y el tarifario se reparten según la tarifa de cada servicio a su destino: el destino más caro carga más. OC / OS / RQ son las referencias de la solicitud (cliente o área) cuando no hay OT. El Excel separa el costo de la flota propia y de terceros.</p>
  </div>
}
