'use client'

import { useRef, useState } from 'react'
import { Download, Loader2, Printer } from 'lucide-react'
import { Modal } from '@/components/ui/modal'
import { fmtN } from '@/lib/inventario/format'
import { fecha } from '@/lib/inventario/avance-contrato-excel'
import { cortes, ddmm, porSemana, type Periodo } from '@/lib/inventario/reporte-tn'
import type { InvReporteTn, InvReporteTnContrato } from '@/lib/inventario/types'
import { imprimirHoja } from './imprimir'

/** kg → TN con 2 decimales */
export const tn = (kg: number | null | undefined) => ((kg ?? 0) / 1000).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** Variación frente al período con que se compara («+12,3 % vs. Octubre 2026 (455,05 TN)») */
export function variacion(act: number, ant: number | undefined, nombre = 'anterior') {
  if (ant === undefined) return 'Período anterior: calculando…'
  if (!ant) return `${nombre}: ${tn(ant)} TN`
  const v = ((act - ant) / ant) * 100
  return `${v >= 0 ? '+' : ''}${v.toLocaleString('es-PE', { maximumFractionDigits: 1 })} % vs. ${nombre} (${tn(ant)} TN)`
}

/** Recepción y despacho por corte del período (día o semana), en TN para el gráfico y en kg para la tabla */
export function porCorte(p: Periodo, dias: InvReporteTn['dias']) {
  return cortes(p).map(c => {
    const en = dias.filter(d => d.fecha >= c.desde && d.fecha <= c.hasta)
    const rec = en.reduce((t, d) => t + d.rec_kg, 0), desp = en.reduce((t, d) => t + d.desp_kg, 0)
    return { nombre: c.nombre, rec_kg: rec, desp_kg: desp, rec_tn: +(rec / 1000).toFixed(2), desp_tn: +(desp / 1000).toFixed(2) }
  })
}

const TITULO = { semanal: 'REPORTE SEMANAL', quincenal: 'REPORTE QUINCENAL', mensual: 'REPORTE MENSUAL', rango: 'REPORTE' }
const HEAD = ['OT', 'CONTRATO ERP', 'CLIENTE', 'RECEP. TN', 'PRODUCCIÓN', 'TRASPASOS', 'DEVOL. / OTROS', 'DESP. TN', 'GUÍAS', 'AVANCE ACUM.', 'STOCK TN']
const NUM = new Set([3, 4, 5, 6, 7, 8, 9, 10])
const celdas = (c: InvReporteTnContrato): Array<string | number | null> => [c.ot ?? 'Sin OT',
  c.contrato ? `${c.contrato}${c.documentos && c.documentos > 1 ? ` (+${c.documentos - 1} doc.)` : ''}` : null, c.cliente,
  c.rec_kg / 1000, c.prod_kg / 1000, c.tras_kg / 1000, (c.dev_kg + c.otros_kg) / 1000, c.desp_kg / 1000, c.guias,
  c.avance_pct === null ? null : c.avance_pct / 100, c.stock_kg === null ? null : c.stock_kg / 1000]
const ver = (v: string | number | null, i: number) => v === null || v === '' ? '—'
  : i === 9 ? `${((v as number) * 100).toLocaleString('es-PE', { maximumFractionDigits: 1 })} %`
  : i === 8 ? fmtN(v as number) : typeof v === 'number' ? v.toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : v

interface Props { data: InvReporteTn; anterior: InvReporteTn | null; anteriorNombre: string; periodo: Periodo; filas: InvReporteTnContrato[]; filtros: string[]; onClose: () => void }

/** Vista previa con la plantilla corporativa horizontal; imprime lo que se ve (A4) o lo descarga en Excel */
export function ReporteTnVista({ data, anterior, anteriorNombre, periodo, filas, filtros, onClose }: Props) {
  const hoja = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const generado = new Date()
  const t = data.totales
  const serie = porCorte(periodo, data.dias)
  const tot = filas.reduce((a, c) => ({ rec: a.rec + c.rec_kg, prod: a.prod + c.prod_kg, tras: a.tras + c.tras_kg, otros: a.otros + c.dev_kg + c.otros_kg, desp: a.desp + c.desp_kg, guias: a.guias + c.guias }),
    { rec: 0, prod: 0, tras: 0, otros: 0, desp: 0, guias: 0 })
  const titulo = `${TITULO[periodo.tipo]} DE TONELADAS · APT`
  const resumen: Array<[string, string, string]> = [
    ['TN recepcionadas', tn(t.rec_kg), variacion(t.rec_kg, anterior?.totales.rec_kg, anteriorNombre)],
    ['TN despachadas', tn(t.desp_kg), variacion(t.desp_kg, anterior?.totales.desp_kg, anteriorNombre)],
    ['Recepción por origen', `${tn(t.prod_kg)} prod.`, `Traspasos ${tn(t.tras_kg)} · Devol. ${tn(t.dev_kg)} · Otros ${tn(t.otros_kg)} TN`],
    ['Guías / OT', `${fmtN(t.guias)} guías`, `${fmtN(t.ots_desp)} OT despachadas · ${fmtN(t.ots_rec)} con recepción`],
  ]
  const nota = `Recepción: toda entrada a las bodegas APT (647 · 540 · ST) que no es traspaso entre ellas; despacho: guías de venta (ERP). El sinceramiento al almacén virtual SF no cuenta. Avance y stock: acumulados de la OT al corte.${
    t.sin_peso_rec || t.sin_peso_desp ? ` Sin peso en el ERP (no suman): ${fmtN(t.sin_peso_rec)} líneas de recepción y ${fmtN(t.sin_peso_desp)} de despacho.` : ''}`
  const meta = { periodo, corte: data.corte, generado, filtros, titulo, resumen, nota, serie, tot }
  const descargar = async () => {
    setBusy(true); setError('')
    try { await descargarExcel(filas, meta) } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo generar el Excel') } finally { setBusy(false) }
  }
  return <Modal isOpen onClose={onClose} title="Vista previa del reporte" maxWidth="max-w-[min(96vw,1500px)]"
    footer={<div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-xs text-slate-500">Horizontal · A4 · {fmtN(filas.length)} OT · mismo filtro que la tabla</p>
      <div className="flex gap-2">{error && <p role="alert" className="self-center text-xs text-red-700">{error}</p>}
        <button type="button" onClick={onClose} className="min-h-10 rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold">Cerrar</button>
        <button type="button" disabled={busy} onClick={() => void descargar()} className="flex min-h-10 items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-[#002855] disabled:opacity-60">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Download className="h-4 w-4" aria-hidden />} Excel</button>
        <button type="button" onClick={() => imprimirHoja(hoja.current, `${titulo} ${periodo.nombre}`, 'landscape')} className="flex min-h-10 items-center gap-2 rounded-lg bg-[#002855] px-4 text-sm font-semibold text-white">
          <Printer className="h-4 w-4" aria-hidden /> Imprimir</button></div>
    </div>}>
    <div className="max-h-[70vh] overflow-auto rounded-lg bg-slate-200 p-4">
      <div ref={hoja} className="mx-auto w-max min-w-full bg-white p-5 shadow-lg" style={{ fontFamily: 'Calibri, Carlito, system-ui, sans-serif' }}>
        <div className="flex items-stretch gap-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-jrm-sia.png" alt="JRM" className="h-14 w-auto object-contain" />
          <div className="flex-1"><p className="text-xl font-bold text-[#002855]">{titulo}</p>
            <p className="text-sm font-bold text-[#d71920]">{periodo.nombre} · {ddmm(periodo.desde)} al {ddmm(periodo.hasta)}</p></div>
          <div className="space-y-0.5 text-right text-[10px] text-slate-900">
            <p><b className="text-slate-500">Corte inventario:</b> {data.corte ? ddmm(data.corte) : '—'}</p><p><b className="text-slate-500">Generado:</b> {fecha(generado)}</p>
            <p className="max-w-72"><b className="text-slate-500">Filtros:</b> {filtros.join(' · ')}</p></div>
        </div>
        <div className="mt-2 h-1 bg-[#002855]" /><div className="mb-3 h-0.5 bg-[#d71920]" />
        <div className="mb-3 grid grid-cols-4 gap-2 text-[10px]">
          {resumen.map(([k, v, h]) => <div key={k} className="rounded border border-slate-200 border-t-2 border-t-[#002855] px-2 py-1">
            <p className="font-bold uppercase text-slate-500">{k}</p><p className="text-base font-bold text-[#002855]">{v}{k.startsWith('TN') ? ' TN' : ''}</p><p className="text-slate-600">{h}</p></div>)}
        </div>
        <table className="mb-3 border-collapse text-[10px] text-slate-900">
          <thead><tr><th className="border border-slate-200 bg-[#002855] px-1.5 py-1 text-left text-white">{porSemana(periodo) ? 'SEMANA' : 'DÍA'}</th>
            {serie.map(s => <th key={s.nombre} className="border border-slate-200 bg-[#002855] px-1.5 py-1 text-right text-white">{s.nombre}</th>)}
            <th className="border border-slate-200 bg-[#002855] px-1.5 py-1 text-right text-white">TOTAL</th></tr></thead>
          <tbody>{([['Recepcionado TN', 'rec_kg', t.rec_kg], ['Despachado TN', 'desp_kg', t.desp_kg]] as const).map(([l, k, total]) =>
            <tr key={k} className="border-b border-slate-200"><td className="px-1.5 py-0.5 font-bold text-[#002855]">{l}</td>
              {serie.map(s => <td key={s.nombre} className="px-1.5 py-0.5 text-right tabular-nums">{tn(s[k])}</td>)}
              <td className="px-1.5 py-0.5 text-right font-bold tabular-nums">{tn(total)}</td></tr>)}</tbody>
        </table>
        <table className="w-full border-collapse text-[10px] text-slate-900">
          <thead><tr>{HEAD.map((h, i) => <th key={h} className={`border border-slate-200 bg-[#002855] px-1.5 py-1 text-white ${NUM.has(i) ? 'text-right' : 'text-left'}`}>{h}</th>)}</tr></thead>
          <tbody>
            {filas.map((c, idx) => <tr key={c.ot ?? 'sin-ot'} className={`border-b border-slate-200 align-top ${idx % 2 ? '' : 'bg-[#fbfcfe]'}`}>
              {celdas(c).map((v, i) => <td key={i} className={`px-1.5 py-0.5 ${NUM.has(i) ? 'text-right tabular-nums' : ''} ${i === 0 ? 'font-bold text-[#002855]' : ''} ${i === 2 ? 'max-w-72' : ''}`}>{ver(v, i)}</td>)}
            </tr>)}
            <tr className="border-t-2 border-[#002855] bg-[#e8eef7] font-bold text-[#002855]"><td colSpan={3} className="px-1.5 py-1">TOTAL · {fmtN(filas.length)} OT</td>
              {[tot.rec, tot.prod, tot.tras, tot.otros, tot.desp].map((v, i) => <td key={i} className="px-1.5 text-right tabular-nums">{tn(v)}</td>)}
              <td className="px-1.5 text-right tabular-nums">{fmtN(tot.guias)}</td><td colSpan={2} /></tr>
          </tbody>
        </table>
        <p className="mt-2 text-[9px] text-slate-500">{nota}</p>
      </div>
    </div>
  </Modal>
}

type Meta = { periodo: Periodo; corte: string | null; generado: Date; filtros: string[]; titulo: string; resumen: Array<[string, string, string]>; nota: string
  serie: ReturnType<typeof porCorte>; tot: { rec: number; prod: number; tras: number; otros: number; desp: number; guias: number } }

async function descargarExcel(filas: InvReporteTnContrato[], meta: Meta) {
  const ExcelJS = (await import('exceljs')).default
  const logo = await fetch('/logo-jrm-sia.png').then(r => (r.ok ? r.arrayBuffer() : null)).catch(() => null)
  const wb = new ExcelJS.Workbook(); wb.creator = 'JRM TMS'; wb.created = meta.generado
  const ws = wb.addWorksheet('Toneladas APT', { views: [{ showGridLines: false }] })
  ws.pageSetup = { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true,
    margins: { left: 0.3, right: 0.3, top: 0.45, bottom: 0.5, header: 0.2, footer: 0.25 } } as never
  ws.headerFooter = { oddFooter: `&L&8JRM · ${meta.titulo} · ${meta.periodo.nombre}&C&8Página &P de &N&R&8Generado ${fecha(meta.generado)}` }
  const n = HEAD.length
  ;[10, 20, 40, 12, 12, 12, 13, 12, 8, 12, 11].forEach((w, i) => { ws.getColumn(i + 1).width = w })
  const azul = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF002855' } } as const
  for (let r = 1; r <= 3; r++) ws.getRow(r).height = 22
  ws.mergeCells(1, 1, 3, 2)
  if (logo) ws.addImage(wb.addImage({ buffer: logo, extension: 'png' }), { tl: { col: 0.15, row: 0.2 }, ext: { width: 150, height: 70 }, editAs: 'oneCell' })
  ws.mergeCells(1, 3, 2, n - 3); ws.mergeCells(3, 3, 3, n - 3)
  const t = ws.getCell(1, 3); t.value = meta.titulo; t.font = { size: 18, bold: true, color: { argb: 'FF002855' } }; t.alignment = { vertical: 'middle' }
  const s = ws.getCell(3, 3); s.value = `${meta.periodo.nombre} · ${ddmm(meta.periodo.desde)} al ${ddmm(meta.periodo.hasta)}`; s.font = { size: 11, bold: true, color: { argb: 'FFD71920' } }
  ;[['Corte inventario', meta.corte ? ddmm(meta.corte) : '—'], ['Generado', fecha(meta.generado)], ['Filtros', meta.filtros.join(' · ')]].forEach(([k, v], i) => {
    ws.mergeCells(i + 1, n - 2, i + 1, n)
    const c = ws.getCell(i + 1, n - 2); c.value = `${k}: ${v}`; c.font = { size: 9 }; c.alignment = { horizontal: 'right', vertical: 'middle', wrapText: true }
  })
  ws.getRow(4).height = 5; ws.getRow(5).height = 3
  for (let c = 1; c <= n; c++) { ws.getCell(4, c).fill = azul; ws.getCell(5, c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD71920' } } }
  // Resumen
  ws.addRow([])
  meta.resumen.forEach(([k, v, h]) => {
    const r = ws.addRow([k, '', `${v}${k.startsWith('TN') ? ' TN' : ''}`, '', h]); ws.mergeCells(r.number, 1, r.number, 2); ws.mergeCells(r.number, 3, r.number, 4); ws.mergeCells(r.number, 5, r.number, n)
    r.getCell(1).font = { size: 9, bold: true, color: { argb: 'FF64748B' } }; r.getCell(3).font = { size: 11, bold: true, color: { argb: 'FF002855' } }; r.getCell(5).font = { size: 9 }
  })
  // Por día o semana
  ws.addRow([])
  const head = (vals: Array<string>) => { const r = ws.addRow(vals); r.height = 18
    r.eachCell(c => { c.font = { size: 9, bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = azul; c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true } }) }
  head([porSemana(meta.periodo) ? 'SEMANA' : 'DÍA', '', 'RECEPCIONADO TN', 'DESPACHADO TN'])
  meta.serie.forEach(x => { const r = ws.addRow([x.nombre, '', x.rec_kg / 1000, x.desp_kg / 1000]); r.font = { size: 9 }; [3, 4].forEach(i => { r.getCell(i).numFmt = '#,##0.00' }) })
  // Por contrato
  ws.addRow([])
  head(HEAD)
  filas.forEach(c => {
    const row = ws.addRow(celdas(c)); row.font = { size: 9 }
    NUM.forEach(i => { const cell = row.getCell(i + 1); cell.numFmt = i === 8 ? '#,##0' : i === 9 ? '0.0%' : '#,##0.00'; cell.alignment = { horizontal: 'right' } })
    row.getCell(1).font = { size: 9, bold: true, color: { argb: 'FF002855' } }
  })
  const tot = ws.addRow([`TOTAL · ${filas.length} OT`, '', '', meta.tot.rec / 1000, meta.tot.prod / 1000, meta.tot.tras / 1000, meta.tot.otros / 1000, meta.tot.desp / 1000, meta.tot.guias])
  tot.font = { size: 9, bold: true, color: { argb: 'FF002855' } }; [4, 5, 6, 7, 8].forEach(i => { tot.getCell(i).numFmt = '#,##0.00' })
  ws.addRow([])
  const nr = ws.addRow([meta.nota]); ws.mergeCells(nr.number, 1, nr.number, n); nr.height = 30; nr.getCell(1).font = { size: 8, color: { argb: 'FF64748B' } }; nr.getCell(1).alignment = { wrapText: true, vertical: 'top' }
  const url = URL.createObjectURL(new Blob([await wb.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
  const a = document.createElement('a'); a.href = url; a.download = `Toneladas-APT-${meta.periodo.tipo}-${meta.periodo.desde}.xlsx`; a.click(); URL.revokeObjectURL(url)
}
