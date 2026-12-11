'use client'

import { useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, Printer, Search } from 'lucide-react'
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { ChartCard, ErrorBlock, KpiCard, LoadingBlock } from '@/components/apt/ui'
import { Table, td, tdNum, th } from '@/components/inventario/parts'
import { useInvQuery } from '@/components/inventario/useInvQuery'
import { ReporteTnVista, VER, conReproceso, delLado, devOtros, origen, porCorte, sinPeso, tn, variacion, type Ver } from '@/components/inventario/ReporteTn'
import { ReprocesosDetalle, type ReprocesosFiltro } from '@/components/inventario/ReprocesosDetalle'
import { invApi } from '@/lib/inventario/api'
import { fmtN } from '@/lib/inventario/format'
import { anterior, ddmm, etiqueta, lista, mover, periodo, porSemana, rango, rangoInvalido, type Periodo, type TipoPeriodo } from '@/lib/inventario/reporte-tn'

const TIPOS: Array<{ k: TipoPeriodo; l: string }> = [{ k: 'semanal', l: 'Semanal' }, { k: 'quincenal', l: 'Quincenal' }, { k: 'mensual', l: 'Mensual' }, { k: 'rango', l: 'Rango de fechas' }]
const CUANTOS = { semanal: 104, quincenal: 48, mensual: 24 }  // dos años hacia atrás
const ALMACENES = [{ k: '', l: 'Todo el APT' }, { k: '647', l: '647 ALM PT' }, { k: '540', l: '540 APT LB' }, { k: 'ST', l: 'ST Ventas' }]
const hoy = () => new Date(Date.now() - 5 * 3600_000).toISOString().slice(0, 10)  // Lima (UTC-5)
const tick = { fontSize: 11, fill: '#64748b' }

// Toneladas recepcionadas y despachadas en el APT por semana, quincena o mes, con el contrato del ERP de cada OT
export default function RecepcionDespachoPage() {
  const [tipo, setTipo] = useState<TipoPeriodo>('mensual')
  const [ref, setRef] = useState(hoy)
  const [rDesde, setRDesde] = useState(() => `${hoy().slice(0, 8)}01`), [rHasta, setRHasta] = useState(hoy)
  const [alm, setAlm] = useState('')
  const [ver, setVer] = useState<Ver>('ambos')
  const rec = ver !== 'desp', desp = ver !== 'rec'
  const [texto, setTexto] = useState('')
  const [soloRep, setSoloRep] = useState(false)
  const [detRep, setDetRep] = useState<ReprocesosFiltro | null>(null)
  const [reporte, setReporte] = useState(false)
  const hoyStr = hoy()
  const errRango = tipo === 'rango' ? rangoInvalido(rDesde, rHasta) : ''
  // con un rango inválido se sigue mostrando el último rango válido
  const [valido, setValido] = useState<Periodo | null>(null)
  const p = useMemo(() => tipo !== 'rango' ? periodo(tipo, ref) : errRango ? (valido ?? periodo('mensual', hoyStr)) : rango(rDesde, rHasta),
    [tipo, ref, rDesde, rHasta, errRango, valido, hoyStr])
  if (tipo === 'rango' && !errRango && (valido?.desde !== p.desde || valido?.hasta !== p.hasta)) setValido(p)
  // el período elegido siempre está en la lista, aunque al cambiar de tipo quede fuera de los dos años
  const opciones = useMemo(() => {
    if (tipo === 'rango') return []
    const l = lista(tipo, hoyStr, CUANTOS[tipo])
    return l.some(o => o.desde === p.desde) ? l : [...l, p].sort((x, y) => y.desde.localeCompare(x.desde))
  }, [tipo, hoyStr, p])
  const ant = useMemo(() => anterior(p, hoyStr), [p, hoyStr])
  const prev = mover(p, -1), sig = mover(p, 1)
  // el rango libre parte del período que se estaba viendo (hasta hoy)
  const elegirTipo = (k: TipoPeriodo) => { if (k === 'rango' && tipo !== 'rango') { setRDesde(p.desde); setRHasta(p.hasta < hoyStr ? p.hasta : hoyStr) } setTipo(k) }
  const irA =(x: Periodo) => { if (x.tipo === 'rango') { setRDesde(x.desde); setRHasta(x.hasta) } else setRef(x.desde) }
  const q = useInvQuery(`reporte_tn|${p.desde}|${p.hasta}|${alm}`, () => invApi.reporteTn(p.desde, p.hasta, alm))
  const qa = useInvQuery(`reporte_tn|${ant.desde}|${ant.hasta}|${alm}`, () => invApi.reporteTn(ant.desde, ant.hasta, alm))
  const d = q.data
  const filas = useMemo(() => {
    const t = texto.trim().toLowerCase()
    return (d?.contratos ?? []).filter(c => delLado(c, ver) && (!soloRep || conReproceso(c, ver)) && (!t || [c.ot, c.contrato, c.cliente].some(v => v?.toLowerCase().includes(t))))
  }, [d, texto, ver, soloRep])
  const serie = useMemo(() => (d ? porCorte(p, d.dias) : []), [d, p])
  const abrirRep = (ot?: string) => setDetRep({ desde: p.desde, hasta: p.hasta, almacen: alm || undefined, ot, periodo: p.nombre, almacenNombre: ALMACENES.find(a => a.k === alm)!.l })
  // Celda de reproceso: abre el detalle de materiales de la OT
  const celdaRep = (v: number | undefined, ot: string | null) => (v && v > 0 && ot
    ? <button type="button" onClick={() => abrirRep(ot)} title={`Ver los materiales reprocesados de la OT ${ot}`} className="font-semibold text-[#d71920] underline decoration-dotted hover:decoration-solid">{tn(v)}</button>
    : tn(v))
  const filtros = [ALMACENES.find(a => a.k === alm)!.l, ...(ver !== 'ambos' ? [`Solo ${VER.find(v => v.k === ver)!.l.toLowerCase()}`] : []), ...(soloRep ? ['Solo reprocesos'] : []), ...(texto.trim() ? [`Búsqueda: ${texto.trim()}`] : [])]

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
        <div role="group" aria-label="Tipo de reporte" className="flex rounded-lg border border-slate-300 p-0.5">
          {TIPOS.map(t => <button key={t.k} type="button" aria-pressed={tipo === t.k} onClick={() => elegirTipo(t.k)}
            className={`min-h-9 rounded-md px-3 text-sm font-semibold ${tipo === t.k ? 'bg-[#1F1D1B] text-white' : 'text-slate-600 hover:bg-slate-100'}`}>{t.l}</button>)}
        </div>
        <div className="flex items-end gap-1">
          <button type="button" aria-label={`Período anterior: ${etiqueta(prev)}`} title={`Anterior: ${etiqueta(prev)}`} onClick={() => irA(prev)}
            disabled={tipo !== 'rango' && p.desde <= (opciones[opciones.length - 1]?.desde ?? '')} className="flex h-10 w-10 items-center justify-center rounded-lg border border-slate-300 hover:bg-slate-50 disabled:opacity-40"><ChevronLeft className="h-4 w-4" /></button>
          {tipo === 'rango' ? <>
            <label className="text-xs font-semibold text-slate-600">Desde
              <input type="date" value={rDesde} max={rHasta || undefined} onChange={e => setRDesde(e.target.value)} className="mt-1 block min-h-10 rounded-lg border border-slate-300 px-2 text-sm" /></label>
            <label className="text-xs font-semibold text-slate-600">Hasta
              <input type="date" value={rHasta} min={rDesde || undefined} onChange={e => setRHasta(e.target.value)} className="mt-1 block min-h-10 rounded-lg border border-slate-300 px-2 text-sm" /></label>
          </> : <label className="text-xs font-semibold text-slate-600">{tipo === 'semanal' ? 'Semana (lunes a domingo)' : tipo === 'quincenal' ? 'Quincena (1–15 o 16–fin de mes)' : 'Mes'}
            <select value={p.desde} onChange={e => setRef(e.target.value)} className="mt-1 block min-h-10 rounded-lg border border-slate-300 px-2 text-sm">
              {opciones.map(o => <option key={o.desde} value={o.desde}>{etiqueta(o)}{o.desde <= hoyStr && o.hasta >= hoyStr ? ' (en curso)' : ''}</option>)}</select></label>}
          <button type="button" aria-label={`Período siguiente: ${etiqueta(sig)}`} title={`Siguiente: ${etiqueta(sig)}`} onClick={() => irA(sig)} disabled={sig.desde > hoyStr}
            className="flex h-10 w-10 items-center justify-center rounded-lg border border-slate-300 hover:bg-slate-50 disabled:opacity-40"><ChevronRight className="h-4 w-4" /></button>
        </div>
        <div className="text-xs font-semibold text-slate-600">Mostrar
          <div role="group" aria-label="Mostrar" className="mt-1 flex rounded-lg border border-slate-300 p-0.5">
            {VER.map(v => <button key={v.k} type="button" aria-pressed={ver === v.k} onClick={() => setVer(v.k)}
              className={`min-h-9 rounded-md px-3 text-sm font-semibold ${ver === v.k ? 'bg-[#1F1D1B] text-white' : 'text-slate-600 hover:bg-slate-100'}`}>{v.l}</button>)}
          </div></div>
        <label className="text-xs font-semibold text-slate-600">Bodega
          <select value={alm} onChange={e => setAlm(e.target.value)} className="mt-1 block min-h-10 rounded-lg border border-slate-300 px-2 text-sm">
            {ALMACENES.map(a => <option key={a.k} value={a.k}>{a.l}</option>)}</select></label>
        <label className="flex min-h-10 items-center gap-2 text-sm font-semibold text-slate-700">
          <input type="checkbox" checked={soloRep} onChange={e => setSoloRep(e.target.checked)} className="h-4 w-4" /> Solo reprocesos</label>
        <div className="ml-auto flex items-center gap-2">
          <div className="text-right"><p className="text-sm font-bold text-[#1F1D1B]">{p.nombre}</p>
            <p className="text-xs text-slate-600">Del {ddmm(p.desde)} al {ddmm(p.hasta)}{p.desde <= hoyStr && p.hasta > hoyStr ? ` · en curso, datos al ${ddmm(hoyStr)}` : ''}</p></div>
          <button type="button" onClick={() => setReporte(true)} disabled={!d} className="flex min-h-10 items-center gap-2 rounded-lg bg-[#1F1D1B] px-4 text-sm font-semibold text-white disabled:opacity-50">
            <Printer className="h-4 w-4" aria-hidden /> Reporte (vista previa)</button>
        </div>
      </div>

      {errRango && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{errRango} Se muestra el último rango válido.</p>}
      {q.loading && !d ? <LoadingBlock label="Calculando las toneladas del período…" className="h-72" />
        : q.error ? <ErrorBlock message={q.error} onRetry={q.reload} />
        : d && <>
          <div className={`grid grid-cols-2 gap-3 ${ver === 'ambos' ? 'lg:grid-cols-5' : 'lg:grid-cols-3'}`}>
            {rec && <KpiCard label="TN recepcionadas" tone="navy" value={tn(d.totales.rec_kg)} unit="TN" hint={variacion(d.totales.rec_kg, qa.data?.totales.rec_kg, ant.nombre)} />}
            {desp && <KpiCard label="TN despachadas" tone="ok" value={tn(d.totales.desp_kg)} unit="TN" hint={variacion(d.totales.desp_kg, qa.data?.totales.desp_kg, ant.nombre)} />}
            {desp && <KpiCard label="Guías de despacho" value={fmtN(d.totales.guias)} hint={`${fmtN(d.totales.ots_desp)} OT despachadas · ${fmtN(d.totales.ots_rec)} con recepción`} />}
            {rec && <KpiCard label="Recepción por origen" value={tn(d.totales.prod_kg)} unit="TN prod." tone="default"
              hint={origen(d.totales)} />}
            <KpiCard label="Reprocesos (error de contrato)" tone="default" onClick={() => abrirRep()} value={tn(rec && !desp ? d.totales.prod_rep_kg : d.totales.desp_rep_kg)} unit={rec && !desp ? 'TN prod.' : 'TN desp.'}
              hint={`${fmtN(d.totales.ots_rep ?? 0)} OT · producción ${tn(d.totales.prod_rep_kg)} · despacho ${tn(d.totales.desp_rep_kg)} TN · garantías: producción ${tn(d.totales.prod_gar_kg)} · despacho ${tn(d.totales.desp_gar_kg)} TN · clic: ver materiales`} />
          </div>
          {((rec && d.totales.sin_peso_rec > 0) || (desp && d.totales.sin_peso_desp > 0)) && <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            Sin peso en el ERP (no suman TN): {sinPeso(ver, d.totales)}.</p>}

          <ChartCard title={porSemana(p) ? 'Toneladas por semana' : 'Toneladas por día'} subtitle={`${p.nombre} · corte del inventario ${d.corte ? d.corte.split('-').reverse().join('/') : '—'}`}>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={serie} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis dataKey="nombre" tick={tick} /><YAxis tick={tick} width={48} />
                  <Tooltip formatter={(v) => `${tn(Number(v) * 1000)} TN`} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  {rec && <Bar dataKey="rec_tn" name="Recepcionado" fill="#1F1D1B" radius={[3, 3, 0, 0]} />}
                  {desp && <Bar dataKey="desp_tn" name="Despachado" fill="#d71920" radius={[3, 3, 0, 0]} />}
                </BarChart>
              </ResponsiveContainer>
            </div>
          </ChartCard>

          <ChartCard title="Por contrato" subtitle={`${fmtN(filas.length)} OT con ${ver === 'rec' ? 'recepción' : ver === 'desp' ? 'despacho' : 'movimiento'} en el período`}
            actions={<label className="relative"><Search className="pointer-events-none absolute left-2 top-2.5 h-4 w-4 text-slate-400" aria-hidden />
              <span className="sr-only">Buscar OT, contrato o cliente</span>
              <input value={texto} onChange={e => setTexto(e.target.value)} placeholder="OT, contrato o cliente" className="min-h-9 rounded-lg border border-slate-300 pl-8 pr-2 text-sm" /></label>}>
            <Table empty={!filas.length} head={<tr>
              <th className={th}>OT</th><th className={th}>Contrato ERP</th><th className={th}>Cliente</th>
              {rec && <><th className={`${th} text-right`}>Recep. TN</th><th className={`${th} text-right`}>Producción</th><th className={`${th} text-right`}>Reproceso</th><th className={`${th} text-right`}>Traspasos</th>
              <th className={`${th} text-right`}>Devol. / otros</th></>}{desp && <><th className={`${th} text-right`}>Desp. TN</th><th className={`${th} text-right`}>Desp. reproc.</th><th className={`${th} text-right`}>Guías</th></>}
              <th className={`${th} text-right`}>Avance acum.</th><th className={`${th} text-right`}>Stock TN</th></tr>}>
              {filas.map(c => <tr key={c.ot ?? 'sin-ot'} className="hover:bg-slate-50">
                <td className={`${td} font-bold text-[#1F1D1B]`}>{c.ot ?? 'Sin OT'}</td>
                <td className={td}>{c.contrato ?? '—'}{c.documentos && c.documentos > 1 ? <span className="ml-1 text-[10px] text-slate-500">+{c.documentos - 1} doc.</span> : null}</td>
                <td className={`${td} max-w-64 truncate`} title={c.cliente ?? ''}>{c.cliente ?? '—'}</td>
                {rec && <><td className={`${tdNum} font-semibold`}>{tn(c.rec_kg)}</td><td className={tdNum}>{tn(c.prod_kg)}</td><td className={tdNum}>{celdaRep(c.prod_rep_kg, c.ot)}</td><td className={tdNum}>{tn(c.tras_kg)}</td>
                <td className={tdNum} title={c.dev_prob_kg ? `Incluye ${tn(c.dev_prob_kg)} TN de devolución probable` : undefined}>{tn(devOtros(c))}</td></>}{desp && <><td className={`${tdNum} font-semibold`}>{tn(c.desp_kg)}</td><td className={tdNum}>{celdaRep(c.desp_rep_kg, c.ot)}</td><td className={tdNum}>{fmtN(c.guias)}</td></>}
                <td className={tdNum}>{c.avance_pct === null ? '—' : `${c.avance_pct.toLocaleString('es-PE')} %`}</td><td className={tdNum}>{c.stock_kg === null ? '—' : tn(c.stock_kg)}</td>
              </tr>)}
            </Table>
          </ChartCard>
          {reporte && <ReporteTnVista data={d} anterior={qa.data} anteriorNombre={ant.nombre} periodo={p} ver={ver} filas={filas} filtros={filtros} onClose={() => setReporte(false)} />}
          <ReprocesosDetalle filtro={detRep} onClose={() => setDetRep(null)} />
        </>}
    </div>
  )
}
