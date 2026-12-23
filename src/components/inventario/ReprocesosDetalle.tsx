'use client'

import { useMemo, useState } from 'react'
import { Cut } from '@/components/ui/cut'
import Link from 'next/link'
import { Download, Search } from 'lucide-react'
import { Modal } from '@/components/ui/modal'
import { ErrorBlock, LoadingBlock } from '@/components/apt/ui'
import { Table, td, tdNum, th } from '@/components/inventario/parts'
import { useInvQuery } from '@/components/inventario/useInvQuery'
import { invApi } from '@/lib/inventario/api'
import { fmtN } from '@/lib/inventario/format'
import type { InvReprocesoDoc, InvReprocesoMov } from '@/lib/inventario/types'

// Detalle de reprocesos del reporte de toneladas: qué materiales de cada documento «ERROR DE CONTRATO» (lote -E) se
// produjeron y despacharon en el período, con lo contratado en el ERP y enlace a la trazabilidad de cada documento.
export interface ReprocesosFiltro { desde: string; hasta: string; almacen?: string; ot?: string; periodo: string; almacenNombre: string }

const cant = (v: number | null | undefined) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('es-PE', { maximumFractionDigits: 3 }))
const kg = (v: number | null | undefined) => (v ? Number(v).toLocaleString('es-PE', { maximumFractionDigits: 1 }) : '—')
const dmy = (s: string | null | undefined) => (s ? s.slice(0, 10).split('-').reverse().join('/') : '—')
const traza = (q: string) => `/apt/trazabilidad?q=${encodeURIComponent(q)}`

export function ReprocesosDetalle({ filtro, onClose }: { filtro: ReprocesosFiltro | null; onClose: () => void }) {
  return (
    <Modal isOpen={!!filtro} onClose={onClose} maxWidth="max-w-6xl"
      title={filtro ? `Reprocesos ${filtro.ot ? `· OT ${filtro.ot} ` : ''}· ${filtro.periodo}` : 'Reprocesos'}>
      {filtro && <Contenido key={`${filtro.desde}|${filtro.hasta}|${filtro.almacen ?? ''}|${filtro.ot ?? ''}`} f={filtro} />}
    </Modal>
  )
}

function Contenido({ f }: { f: ReprocesosFiltro }) {
  const [vista, setVista] = useState<'docs' | 'movs'>('docs')
  const [texto, setTexto] = useState('')
  const [bajando, setBajando] = useState(false)
  const q = useInvQuery(`reporte_tn_rep|${f.desde}|${f.hasta}|${f.almacen ?? ''}|${f.ot ?? ''}`, () => invApi.reporteTnReprocesos(f.desde, f.hasta, f.almacen, f.ot))
  const d = q.data
  const t = texto.trim().toLowerCase()
  const hit = (x: { ot: string | null; documento: string; producto: string; glosa: string | null }) => !t || [x.ot, x.documento, x.producto, x.glosa].some(v => v?.toLowerCase().includes(t))
  const docs = useMemo(() => (d?.documentos ?? []).filter(hit), [d, t]) // eslint-disable-line react-hooks/exhaustive-deps
  const movs = useMemo(() => (d?.movimientos ?? []).filter(hit), [d, t]) // eslint-disable-line react-hooks/exhaustive-deps
  const tot = useMemo(() => ({
    docs: new Set(docs.map(x => x.documento)).size, ots: new Set(docs.map(x => x.ot).filter(Boolean)).size,
    prod: docs.reduce((s, x) => s + Number(x.prod_kg || 0), 0), desp: docs.reduce((s, x) => s + Number(x.desp_kg || 0), 0),
  }), [docs])
  const excel = async () => { if (!d) return; setBajando(true); try { await descargar(f, docs, movs, texto.trim()) } finally { setBajando(false) } }

  if (q.loading && !d) return <LoadingBlock label="Buscando los materiales reprocesados…" className="h-60" />
  if (q.error) return <ErrorBlock message={q.error} onRetry={q.reload} />
  if (!d) return null
  return (
    <div className="space-y-3">
      <p className="text-xs text-slate-600">
        {f.almacenNombre} · del {dmy(f.desde)} al {dmy(f.hasta)} · <b>{fmtN(tot.docs)}</b> documentos «Error de contrato» en <b>{fmtN(tot.ots)}</b> OT ·
        producción <b>{(tot.prod / 1000).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} TN</b> ·
        despacho <b>{(tot.desp / 1000).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} TN</b>.
        Lo contratado y pendiente es del ERP (último Actualizable cargado); lo producido y despachado es del período.</p>
      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" className="flex rounded-lg border border-slate-300 p-0.5 text-sm">
          {([['docs', `Por documento y material (${fmtN(docs.length)})`], ['movs', `Movimientos (${fmtN(movs.length)})`]] as const).map(([k, l]) =>
            <button key={k} type="button" role="tab" aria-selected={vista === k} onClick={() => setVista(k)}
              className={`min-h-9 rounded-md px-3 font-semibold ${vista === k ? 'bg-[#1F1D1B] text-white' : 'text-slate-700 hover:bg-slate-100'}`}>{l}</button>)}
        </div>
        <label className="relative ml-auto"><Search className="pointer-events-none absolute left-2 top-2.5 h-4 w-4 text-slate-400" aria-hidden />
          <span className="sr-only">Buscar OT, documento o material</span>
          <input value={texto} onChange={e => setTexto(e.target.value)} placeholder="OT, documento o material" className="min-h-9 rounded-lg border border-slate-300 pl-8 pr-2 text-sm" /></label>
        <button type="button" onClick={excel} disabled={bajando || (!docs.length && !movs.length)}
          className="flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-300 px-3 text-sm font-semibold hover:bg-slate-50 disabled:opacity-50">
          <Download className="h-4 w-4" aria-hidden /> {bajando ? 'Generando…' : 'Excel'}</button>
      </div>
      {vista === 'docs' ? <Docs filas={docs} /> : <Movs filas={movs} />}
    </div>
  )
}

function Doc({ documento }: { documento: string }) {
  return <Link href={traza(documento)} target="_blank" className="font-semibold text-[#d71920] hover:underline" title="Ver la trazabilidad del documento">{documento}</Link>
}

function Docs({ filas }: { filas: InvReprocesoDoc[] }) {
  return (
    <Table empty={!filas.length} head={<tr>
      <th className={th}>OT</th><th className={th}>Documento</th><th className={th}>Estado</th><th className={th}>Fecha contrato</th><th className={th}>Código</th><th className={th}>Glosa</th><th className={th}>Und.</th>
      <th className={`${th} text-right`}>Contratado</th><th className={`${th} text-right`}>Pendiente ERP</th>
      <th className={`${th} text-right`}>Producido</th><th className={`${th} text-right`}>Kg prod.</th>
      <th className={`${th} text-right`}>Despachado</th><th className={`${th} text-right`}>Kg desp.</th><th className={th}>Guías</th></tr>}>
      {filas.map(x => <tr key={`${x.documento}|${x.producto}`} className="hover:bg-slate-50">
        <td className={`${td} font-bold`}>{x.ot ?? '—'}</td>
        <td className={td}><Doc documento={x.documento} /></td><td className={td}>{x.estado || '—'}</td><td className={td}>{x.estado ? dmy(x.fecha_contrato) : '—'}</td>
        <td className={`${td} font-mono text-[11px]`}>{x.producto}</td><td className={td}><Cut max="max-w-72">{x.glosa ?? '—'}</Cut></td>
        <td className={td}>{x.unidad ?? '—'}</td>
        <td className={tdNum}>{cant(x.contratado)}</td><td className={tdNum}>{cant(x.pendiente)}</td>
        <td className={tdNum}>{x.prod_cant ? cant(x.prod_cant) : '—'}</td><td className={tdNum}>{kg(x.prod_kg)}</td>
        <td className={tdNum}>{x.desp_cant ? cant(x.desp_cant) : '—'}</td><td className={tdNum}>{kg(x.desp_kg)}</td>
        <td className={`${td} max-w-40 truncate text-xs`} title={x.guias ?? ''}>{x.guias ?? '—'}</td>
      </tr>)}
    </Table>
  )
}

function Movs({ filas }: { filas: InvReprocesoMov[] }) {
  return (
    <Table empty={!filas.length} head={<tr>
      <th className={th}>Fecha</th><th className={th}>Tipo</th><th className={th}>Bodega</th><th className={th}>Documento</th><th className={th}>Guía / número</th>
      <th className={th}>Código</th><th className={th}>Glosa</th><th className={`${th} text-right`}>Cantidad</th><th className={th}>Und.</th><th className={`${th} text-right`}>Kg</th></tr>}>
      {filas.map((x, i) => <tr key={i} className="hover:bg-slate-50">
        <td className={td}>{dmy(x.fecha)}</td>
        <td className={td}><span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${x.tipo === 'DESPACHO' ? 'bg-red-50 text-red-700' : 'bg-slate-100 text-slate-700'}`}>{x.tipo === 'DESPACHO' ? 'Despacho' : 'Producción'}</span></td>
        <td className={`${td} text-xs`}>{x.bodega}</td><td className={td}><Doc documento={x.documento} /></td><td className={`${td} text-xs`}>{x.numero}</td>
        <td className={`${td} font-mono text-[11px]`}>{x.producto}</td><td className={td}><Cut max="max-w-72">{x.glosa ?? '—'}</Cut></td>
        <td className={tdNum}>{cant(x.cantidad)}</td><td className={td}>{x.unidad ?? '—'}</td><td className={tdNum}>{kg(x.kg)}</td>
      </tr>)}
    </Table>
  )
}

async function descargar(f: ReprocesosFiltro, docs: InvReprocesoDoc[], movs: InvReprocesoMov[], busqueda: string) {
  const ExcelJS = (await import('exceljs')).default
  const wb = new ExcelJS.Workbook(); wb.creator = 'JRM TMS'; wb.created = new Date()
  const azul = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF002855' } } as const
  const hoja = (nombre: string, cols: Array<[string, number, string?]>, filas: Array<Array<string | number | null>>) => {
    const ws = wb.addWorksheet(nombre, { views: [{ state: 'frozen', ySplit: 3 }] })
    ws.pageSetup = { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 } as never
    const t = ws.getCell(1, 1)
    t.value = `Reprocesos (error de contrato) · ${f.periodo} · ${f.almacenNombre}${f.ot ? ` · OT ${f.ot}` : ''}${busqueda ? ` · búsqueda: ${busqueda}` : ''}`
    t.font = { size: 13, bold: true, color: { argb: 'FF002855' } }
    ws.addRow([])
    const h = ws.addRow(cols.map(c => c[0])); h.eachCell(c => { c.font = { size: 9, bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = azul; c.alignment = { vertical: 'middle', wrapText: true } })
    cols.forEach(([, w, fmt], i) => { const c = ws.getColumn(i + 1); c.width = w; if (fmt) c.numFmt = fmt })
    filas.forEach(r => { ws.addRow(r).font = { size: 9 } })
    ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: 3, column: cols.length } }
  }
  const n = (v: number | null | undefined) => (v === null || v === undefined ? null : Number(v))
  hoja('Por documento', [['OT', 9], ['Documento', 14], ['Estado ERP', 12], ['Fecha documento', 11], ['Cliente', 30], ['Código', 18], ['Material', 50], ['Und.', 6],
    ['Contratado', 11, '#,##0.###'], ['Despachado ERP', 11, '#,##0.###'], ['Pendiente ERP', 11, '#,##0.###'], ['Producido período', 11, '#,##0.###'], ['Kg producidos', 11, '#,##0.0'],
    ['Despachado período', 11, '#,##0.###'], ['Kg despachados', 11, '#,##0.0'], ['Guías', 30]],
    docs.map(x => [x.ot, x.documento, x.estado, dmy(x.fecha_contrato), x.cliente, x.producto, x.glosa, x.unidad, n(x.contratado), n(x.despachado_erp), n(x.pendiente),
      n(x.prod_cant), n(x.prod_kg), n(x.desp_cant), n(x.desp_kg), x.guias]))
  hoja('Movimientos', [['Fecha', 11], ['Tipo', 11], ['Bodega', 16], ['OT', 9], ['Documento', 14], ['Guía / número', 20], ['Código', 18], ['Material', 50],
    ['Cantidad', 11, '#,##0.###'], ['Und.', 6], ['Kg', 11, '#,##0.0']],
    movs.map(x => [dmy(x.fecha), x.tipo === 'DESPACHO' ? 'Despacho' : 'Producción', x.bodega, x.ot, x.documento, x.numero, x.producto, x.glosa, n(x.cantidad), x.unidad, n(x.kg)]))
  const buf = await wb.xlsx.writeBuffer()
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
  a.download = `Reprocesos ${f.periodo}${f.ot ? ` OT ${f.ot}` : ''}.xlsx`.replace(/[\\/:*?"<>|]/g, '-'); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}
