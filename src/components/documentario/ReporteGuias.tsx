'use client'

// Pestaña «Reportes» de /despacho/guias: reporte documentario semanal, quincenal o mensual (guias_doc_reporte) con vista
// previa en pantalla, Excel con la plantilla corporativa y PDF con vista previa en un modal antes de descargar o imprimir.
import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight, Download, FileSpreadsheet, FileText, Loader2, Printer, RefreshCw } from 'lucide-react'
import { Modal } from '@/components/ui/modal'
import { createClient } from '@/lib/supabase/client'
import { descargarReporteCorporativo } from '@/lib/excel/reporte-corporativo'
import { RETORNO_DIAS_LIMITE, RETORNO_LABEL, type GuiasReporte, type ReportePeriodo } from '@/lib/documentario/guias-types'
import {
  COLUMNAS_DETALLE, PERIODO_LABEL, fechaPe, fmtPct, fmtTn, incidenciaTexto, indicadores, modalidadTexto, moverPeriodo, nombrePdf,
  periodoDe, periodoDelReporte, reporteGuiasExcel, reporteGuiasPdf, serieDiaria, topClientes,
} from '@/lib/documentario/reporte-guias'

const lima = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'America/Lima' })
const field = 'min-h-11 rounded-lg border border-jrm-line bg-white px-3 text-sm'
const btn = 'inline-flex min-h-11 items-center gap-2 rounded-lg border border-jrm-line bg-white px-3 text-sm font-semibold text-jrm-navy disabled:opacity-50'
const TONO: Record<string, string> = { azul: '#002855', rojo: '#B91C1C', ambar: '#D97706', verde: '#0F766E', gris: '#475569' }
const th = 'px-2 py-1.5 text-left text-[11px] font-bold uppercase text-white bg-jrm-navy'
const td = 'px-2 py-1 border-b border-jrm-line'

export default function ReporteGuias() {
  const [tipo, setTipo] = useState<ReportePeriodo>('SEMANAL')
  const [fecha, setFecha] = useState(() => lima(new Date()))
  const [rep, setRep] = useState<GuiasReporte | null>(null)
  const [cargando, setCargando] = useState(false), [error, setError] = useState('')
  const [excel, setExcel] = useState(false), [pdfBusy, setPdfBusy] = useState(false)
  const [pdfUrl, setPdfUrl] = useState<string | null>(null)
  const [verDetalle, setVerDetalle] = useState(false)
  const iframe = useRef<HTMLIFrameElement>(null)
  const consulta = useRef(0)

  const periodo = useMemo(() => periodoDe(tipo, fecha || lima(new Date())), [tipo, fecha])
  const desfasado = rep && (rep.periodo.desde !== periodo.desde || rep.periodo.hasta !== periodo.hasta)

  // Revoca el blob del PDF al cerrar el modal o al desmontar
  useEffect(() => () => { if (pdfUrl) URL.revokeObjectURL(pdfUrl) }, [pdfUrl])

  const generar = async () => {
    const n = ++consulta.current
    setCargando(true); setError('')
    const { data, error: e } = await createClient().rpc('guias_doc_reporte', { p_periodo: tipo, p_fecha: periodo.desde })
    if (n !== consulta.current) return
    const r = data as (GuiasReporte & { success?: boolean; error?: string }) | null
    if (e) setError(`No se pudo generar el reporte: ${e.message}`)
    else if (!r || r.success === false || !r.periodo) setError(r?.error || 'La base no devolvió el reporte.')
    else { setRep(r); setVerDetalle(false) }
    setCargando(false)
  }

  const descargarExcel = async () => {
    if (!rep) return
    setExcel(true)
    try { await descargarReporteCorporativo(reporteGuiasExcel(rep)) } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo generar el Excel') } finally { setExcel(false) }
  }
  const verPdf = async () => {
    if (!rep) return
    setPdfBusy(true)
    try { setPdfUrl(URL.createObjectURL(await reporteGuiasPdf(rep))) } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo generar el PDF') } finally { setPdfBusy(false) }
  }
  const descargarPdf = () => {
    if (!pdfUrl || !rep) return
    const a = document.createElement('a'); a.href = pdfUrl; a.download = nombrePdf(rep); a.click()
  }

  return <div className="space-y-4">
    <section aria-label="Periodo del reporte" className="flex flex-wrap items-end gap-3 rounded-xl border border-jrm-line bg-jrm-surface p-3 text-sm">
      <div role="radiogroup" aria-label="Tipo de periodo" className="flex overflow-hidden rounded-lg border border-jrm-line">
        {(Object.keys(PERIODO_LABEL) as ReportePeriodo[]).map(t => <button key={t} type="button" role="radio" aria-checked={tipo === t} onClick={() => setTipo(t)}
          className={`min-h-11 px-4 font-semibold ${tipo === t ? 'bg-jrm-navy text-white' : 'bg-white text-jrm-navy hover:bg-jrm-canvas'}`}>{PERIODO_LABEL[t]}</button>)}
      </div>
      <label className="font-semibold text-jrm-navy">Fecha de referencia
        <input type="date" value={fecha} onChange={e => setFecha(e.target.value)} className={`mt-1 block ${field}`} /></label>
      <div className="flex items-center gap-1">
        <button type="button" aria-label="Periodo anterior" onClick={() => setFecha(moverPeriodo(periodo, -1).desde)} className={btn}><ChevronLeft className="h-4 w-4" aria-hidden /></button>
        <p className="min-w-56 px-2 text-center font-semibold text-jrm-navy">{periodo.etiqueta}
          <span className="block text-xs font-normal text-slate-500">{fechaPe(periodo.desde)} al {fechaPe(periodo.hasta)}</span></p>
        <button type="button" aria-label="Periodo siguiente" onClick={() => setFecha(moverPeriodo(periodo, 1).desde)} className={btn}><ChevronRight className="h-4 w-4" aria-hidden /></button>
      </div>
      <button type="button" disabled={cargando} onClick={() => void generar()} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-jrm-navy px-4 text-sm font-semibold text-white disabled:opacity-60">
        {cargando ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <RefreshCw className="h-4 w-4" aria-hidden />}Generar</button>
      <div className="ml-auto flex flex-wrap gap-2">
        <button type="button" disabled={!rep || excel || cargando} onClick={() => void descargarExcel()} className={btn}>
          {excel ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <FileSpreadsheet className="h-4 w-4" aria-hidden />}Descargar Excel</button>
        <button type="button" disabled={!rep || pdfBusy || cargando} onClick={() => void verPdf()} className={btn}>
          {pdfBusy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <FileText className="h-4 w-4" aria-hidden />}Vista previa PDF</button>
      </div>
    </section>

    {error && <p role="alert" className="rounded-lg border border-rose-300 bg-rose-50 p-3 text-sm text-rose-900">{error}</p>}
    {desfasado && !cargando && <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
      La vista previa corresponde a «{periodoDelReporte(rep).etiqueta}». Pulse Generar para ver «{periodo.etiqueta}».</p>}

    {cargando && !rep ? <p role="status" className="flex justify-center p-8"><Loader2 className="h-6 w-6 animate-spin text-slate-400" aria-hidden /><span className="sr-only">Generando reporte…</span></p>
      : !rep ? <p className="rounded-xl border border-dashed border-jrm-line bg-jrm-surface p-8 text-center text-sm text-slate-500">Elija el periodo y pulse <b>Generar</b> para ver el reporte.</p>
      : <Vista r={rep} verDetalle={verDetalle} onDetalle={() => setVerDetalle(v => !v)} />}

    <Modal isOpen={!!pdfUrl} onClose={() => setPdfUrl(null)} title="Vista previa del PDF" maxWidth="max-w-[min(96vw,1300px)]"
      footer={<div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-slate-500">A4 horizontal · {(rep && periodoDelReporte(rep).etiqueta)}</p>
        <div className="flex gap-2">
          <button type="button" onClick={() => setPdfUrl(null)} className={btn}>Cerrar</button>
          <button type="button" onClick={descargarPdf} className={btn}><Download className="h-4 w-4" aria-hidden />Descargar</button>
          <button type="button" onClick={() => { iframe.current?.contentWindow?.focus(); iframe.current?.contentWindow?.print() }}
            className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-jrm-navy px-4 text-sm font-semibold text-white"><Printer className="h-4 w-4" aria-hidden />Imprimir</button>
        </div></div>}>
      {pdfUrl && <iframe ref={iframe} src={pdfUrl} title="Reporte documentario en PDF" className="h-[72vh] w-full rounded-lg border border-jrm-line" />}
    </Modal>
  </div>
}

/** Vista previa en pantalla: el mismo contenido que el Excel y el PDF */
function Vista({ r, verDetalle, onDetalle }: { r: GuiasReporte; verDetalle: boolean; onDetalle: () => void }) {
  const serie = useMemo(() => serieDiaria(r), [r])
  const top = useMemo(() => topClientes(r, 10), [r])
  const maxG = Math.max(1, ...serie.map(d => d.guias)), maxC = Math.max(1, ...top.map(c => c.guias))
  const s = r.resumen
  const tabla = (titulo: string, cab: string[], filas: (string | number | null)[][], der: number[], vacio: string, alerta?: (f: (string | number | null)[], j: number) => boolean) =>
    <section aria-label={titulo} className="rounded-xl border border-jrm-line bg-jrm-surface">
      <h3 className="border-b border-jrm-line px-3 py-2 text-sm font-bold text-jrm-navy">{titulo}</h3>
      {filas.length === 0 ? <p className="p-4 text-sm text-slate-500">{vacio}</p>
        : <div className="max-h-96 overflow-auto"><table className="w-full border-collapse text-xs">
          <thead className="sticky top-0"><tr>{cab.map((h, i) => <th key={h} scope="col" className={`${th} ${der.includes(i) ? 'text-right' : ''}`}>{h}</th>)}</tr></thead>
          <tbody>{filas.map((f, i) => <tr key={i} className={i % 2 ? 'bg-slate-50' : ''}>{f.map((v, j) =>
            <td key={j} className={`${td} ${der.includes(j) ? 'text-right tabular-nums' : ''} ${alerta?.(f, j) ? 'font-bold text-rose-700' : ''}`}>{v === null || v === '' ? '—' : v}</td>)}</tr>)}</tbody>
        </table></div>}
    </section>

  if (!s.guias) return <p className="rounded-xl border border-jrm-line bg-jrm-surface p-8 text-center text-sm text-slate-500">Sin guías en {periodoDelReporte(r).etiqueta}.</p>

  return <div className="space-y-4">
    <header className="flex flex-wrap items-center gap-4 rounded-xl border border-jrm-line bg-jrm-surface p-3">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/logo-jrm-sia.png" alt="JRM" className="h-12 w-auto object-contain" />
      <div className="flex-1"><h2 className="text-lg font-bold text-jrm-navy">Reporte documentario de despachos</h2>
        <p className="text-sm font-bold text-jrm-red">{periodoDelReporte(r).etiqueta} · {fechaPe(r.periodo.desde)} al {fechaPe(r.periodo.hasta)}</p></div>
      <p className="text-xs text-slate-500">Generado {new Date(r.generado_at).toLocaleString('es-PE', { timeZone: 'America/Lima', dateStyle: 'short', timeStyle: 'short' })}</p>
    </header>

    <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
      {indicadores(r).map(it => <div key={it.etiqueta} className="rounded-xl border border-jrm-line bg-jrm-surface p-3" style={{ borderTop: `3px solid ${TONO[it.tono ?? 'azul']}` }}>
        <p className="text-xs font-semibold uppercase text-slate-500">{it.etiqueta}</p>
        <p className="mt-1 text-xl font-bold tabular-nums" style={{ color: TONO[it.tono ?? 'azul'] }}>{it.valor}</p>
        <p className="text-xs text-slate-600">{it.detalle}</p></div>)}
    </div>

    <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
      <section aria-label="Guías por día" className="rounded-xl border border-jrm-line bg-jrm-surface p-3">
        <h3 className="text-sm font-bold text-jrm-navy">Guías por día</h3>
        <div className="mt-3 flex h-48 items-end gap-0.5 border-b border-jrm-line">
          {serie.map(d => <div key={d.fecha} className="flex h-full min-w-0 flex-1 flex-col justify-end" title={`${fechaPe(d.fecha)}: ${d.guias} guías · ${d.retornadas} retornadas · ${d.pendientes} pendientes · ${fmtTn(d.peso_tn)} TN`}>
            {d.guias > 0 && <span className="text-center text-[10px] font-bold tabular-nums text-jrm-navy">{d.guias}</span>}
            <div className="bg-slate-400" style={{ height: `${(d.otras / maxG) * 85}%` }} />
            <div className="bg-amber-500" style={{ height: `${(d.pendientes / maxG) * 85}%` }} />
            <div className="bg-teal-700" style={{ height: `${(d.retornadas / maxG) * 85}%` }} />
          </div>)}
        </div>
        <div className="flex gap-0.5">{serie.map((d, i) => <span key={d.fecha} className="min-w-0 flex-1 text-center text-[10px] text-slate-500">
          {serie.length <= 16 ? `${d.fecha.slice(8, 10)}/${d.fecha.slice(5, 7)}` : i % 2 === 0 ? d.fecha.slice(8, 10) : ''}</span>)}</div>
        <p className="mt-2 flex flex-wrap gap-3 text-xs text-slate-600">
          <span className="flex items-center gap-1"><i className="inline-block h-3 w-3 bg-teal-700" />Retornadas</span>
          <span className="flex items-center gap-1"><i className="inline-block h-3 w-3 bg-amber-500" />Pendientes</span>
          <span className="flex items-center gap-1"><i className="inline-block h-3 w-3 bg-slate-400" />No aplica</span></p>
      </section>
      <section aria-label="Top 10 clientes" className="rounded-xl border border-jrm-line bg-jrm-surface p-3">
        <h3 className="text-sm font-bold text-jrm-navy">Top 10 clientes (guías)</h3>
        <ul className="mt-3 space-y-1.5">{top.map(c => <li key={c.cliente} className="grid grid-cols-[minmax(0,2fr)_3fr] items-center gap-2 text-xs">
          <span className="truncate" title={c.cliente}>{c.cliente || 'Sin cliente'}</span>
          <span className="flex items-center gap-1.5"><span className="relative h-3.5 bg-[#002855]" style={{ width: `${(c.guias / maxC) * 70}%` }}>
            {c.pendientes > 0 && <span className="absolute inset-y-0 left-0 bg-amber-500" style={{ width: `${(c.pendientes / c.guias) * 100}%` }} />}</span>
            <span className="whitespace-nowrap tabular-nums text-slate-600">{c.guias} · {fmtTn(c.peso_tn)} TN</span></span></li>)}</ul>
        <p className="mt-2 text-xs text-slate-500">En ámbar: pendientes de retorno. Por modalidad: {[...r.por_modalidad].sort((a, b) => b.guias - a.guias).map(m => `${modalidadTexto(m.modalidad)} ${m.guias}`).join(' · ') || '—'}</p>
      </section>
    </div>

    <div className="grid gap-4 lg:grid-cols-2">
      {tabla('Por cliente', ['Cliente', 'Guías', 'Peso TN', 'Pendientes'], [...r.por_cliente].sort((a, b) => b.guias - a.guias).map(x => [x.cliente || 'Sin cliente', x.guias, fmtTn(x.peso_tn), x.pendientes]),
        [1, 2, 3], 'Sin clientes.', (f, j) => j === 3 && typeof f[3] === 'number' && f[3] > 0)}
      {tabla('Por transportista', ['Transportista', 'Guías', 'Peso TN', 'Pendientes'], [...r.por_transportista].sort((a, b) => b.guias - a.guias).map(x => [x.transportista || 'Sin transportista', x.guias, fmtTn(x.peso_tn), x.pendientes]),
        [1, 2, 3], 'Sin transportistas.', (f, j) => j === 3 && typeof f[3] === 'number' && f[3] > 0)}
      {tabla(`Incidencias por tipo (${s.incidencias})`, ['Tipo', 'Total', 'Abiertas', '% del total'], [...r.incidencias_por_tipo].sort((a, b) => b.total - a.total)
        .map(x => [incidenciaTexto(x.tipo), x.total, x.abiertas, s.incidencias ? fmtPct((x.total / s.incidencias) * 100) : null]),
        [1, 2, 3], 'Sin incidencias registradas en el periodo.', (f, j) => j === 2 && typeof f[2] === 'number' && f[2] > 0)}
      {tabla(`Retorno pendiente (${r.pendientes.length})`, ['Fecha', 'Guía', 'OT', 'Cliente', 'Transportista', 'Días'], [...r.pendientes].sort((a, b) => (b.dias_sin_retorno ?? 0) - (a.dias_sin_retorno ?? 0))
        .map(x => [fechaPe(x.fecha), x.guia, x.ot, x.cliente, x.transportista, x.dias_sin_retorno]),
        [5], 'Todas las guías del periodo tienen retorno.', (f, j) => j === 5 && typeof f[5] === 'number' && f[5] > RETORNO_DIAS_LIMITE)}
    </div>

    <section aria-label="Detalle de guías" className="rounded-xl border border-jrm-line bg-jrm-surface">
      <button type="button" aria-expanded={verDetalle} onClick={onDetalle} className="flex min-h-11 w-full items-center justify-between px-3 text-sm font-bold text-jrm-navy">
        Detalle de guías ({r.filas.length}) <ChevronDown className={`h-4 w-4 transition-transform ${verDetalle ? 'rotate-180' : ''}`} aria-hidden /></button>
      {verDetalle && <div className="max-h-[32rem] overflow-auto border-t border-jrm-line"><table className="min-w-[1900px] border-collapse text-xs">
        <thead className="sticky top-0"><tr>{COLUMNAS_DETALLE.map(([c]) => <th key={c.titulo} scope="col" className={th}>{c.titulo}</th>)}</tr></thead>
        <tbody>{r.filas.map((g, i) => <tr key={g.guia_key} className={i % 2 ? 'bg-slate-50' : ''}>{COLUMNAS_DETALLE.map(([c, v]) => {
          const x = v(g, i), alerta = !!(x !== null && c.alerta?.(x))
          const texto = x === null || x === '' ? '—' : c.formato === 'fecha' ? fechaPe(String(x)) : c.formato === 'tn' ? fmtTn(x as number)
            : c.titulo === 'Retorno' ? RETORNO_LABEL[g.retorno_estado] : String(x)
          return <td key={c.titulo} className={`${td} whitespace-nowrap ${['entero', 'tn', 'dias'].includes(c.formato) ? 'text-right tabular-nums' : ''} ${alerta ? 'font-bold text-rose-700' : ''}`}>{texto}</td>
        })}</tr>)}</tbody>
      </table></div>}
    </section>
  </div>
}
