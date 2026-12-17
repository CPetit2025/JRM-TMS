import type ExcelJSType from 'exceljs'
import { fecha } from '@/lib/inventario/avance-contrato-excel'

// Reporte Excel con la plantilla corporativa JRM (la misma de «Avance del contrato» y «Toneladas APT»): logo, título,
// datos del corte y filtros, franja azul y roja, indicadores, tabla con títulos azules, autofiltro, total que respeta el
// filtro (SUBTOTAL), notas y pie de página. Horizontal, A3, ajustado al ancho de la hoja.

export type FormatoCol = 'texto' | 'codigo' | 'entero' | 'tn' | 'cantidad' | 'pct' | 'fecha' | 'dias' | 'moneda'
export type ValorCelda = string | number | null
export type ColumnaReporte = {
  titulo: string
  ancho: number
  formato: FormatoCol
  /** Suma la columna en la fila TOTAL (solo las filas visibles con el autofiltro) */
  total?: boolean
  /** Resalta en rojo el valor que cumple la condición (p. ej. días en stock > 60) */
  alerta?: (v: ValorCelda) => boolean
}
export type IndicadorReporte = { etiqueta: string; valor: string; detalle?: string; tono?: 'azul' | 'rojo' | 'ambar' | 'verde' | 'gris' }
export type ReporteCorporativo = {
  titulo: string
  subtitulo?: string
  hoja: string
  archivo: string
  /** Fecha de corte ya formateada para mostrar (dd/mm/aaaa) */
  corte: string | null
  filtros: string[]
  indicadores: IndicadorReporte[]
  columnas: ColumnaReporte[]
  /** Pesos en TN, porcentajes como fracción (0,92), fechas «aaaa-mm-dd» */
  filas: ValorCelda[][]
  nota?: string
  pie: string
  generado?: Date
  /** Rótulo del dato «corte» en el encabezado (por defecto «Corte ERP»; p. ej. «Periodo») */
  corteEtiqueta?: string
  /** Hojas adicionales con el mismo estilo (resúmenes). Heredan título, subtítulo, corte, filtros y pie del reporte
   *  salvo que los indiquen; los indicadores y la nota son propios de cada hoja. Opcional: sin ellas, una sola hoja. */
  hojas?: HojaCorporativa[]
}
export type HojaCorporativa = Pick<ReporteCorporativo, 'hoja' | 'columnas' | 'filas'>
  & Partial<Pick<ReporteCorporativo, 'titulo' | 'subtitulo' | 'corte' | 'corteEtiqueta' | 'filtros' | 'indicadores' | 'nota' | 'pie'>>

const NAVY = 'FF002855', RED = 'FFD71920', WHITE = 'FFFFFFFF', INK = 'FF0F172A', MUTED = 'FF64748B', LINE = 'FFE2E8F0', ZEBRA = 'FFF8FAFC'
const TONO = { azul: NAVY, rojo: 'FFB91C1C', ambar: 'FFD97706', verde: 'FF0F766E', gris: 'FF475569' } as const
const FMT: Record<FormatoCol, string | undefined> = {
  texto: undefined, codigo: '0', entero: '#,##0;-#,##0;"—"', tn: '#,##0.00;-#,##0.00;"—"', cantidad: '#,##0.##;-#,##0.##;"—"',
  pct: '0%', fecha: 'dd/mm/yyyy', dias: '#,##0" d"', moneda: '"S/" #,##0.00;-"S/" #,##0.00;"S/" 0.00',
}
const solid = (argb: string) => ({ type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb } })
const hair = { style: 'thin' as const, color: { argb: LINE } }
const derecha = (f: FormatoCol) => f !== 'texto' && f !== 'codigo' && f !== 'fecha'

/** Valor de la celda según el formato: fechas como fecha de Excel, códigos solo numéricos como número (sin el aviso
 *  de «número almacenado como texto»), vacíos como «—» */
function valor(v: ValorCelda, f: FormatoCol): ExcelJSType.CellValue {
  if (v === null || v === '') return '—'
  if (f === 'fecha' && typeof v === 'string') {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v)
    return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : v
  }
  if (f === 'codigo' && typeof v === 'string' && /^\d{1,9}$/.test(v)) return Number(v)
  return v
}

export async function buildReporteCorporativo(ExcelJS: typeof ExcelJSType, r: ReporteCorporativo, logo?: Uint8Array) {
  const generado = r.generado ?? new Date()
  const wb = new ExcelJS.Workbook(); wb.creator = 'JRM TMS'; wb.created = generado
  dibujarHoja(wb, r, generado, logo)
  for (const h of r.hojas ?? []) dibujarHoja(wb, { ...r, indicadores: [], nota: undefined, ...h, hojas: undefined }, generado, logo)
  return wb
}

/** Una hoja con la plantilla corporativa (encabezado, indicadores, tabla, total y notas) */
function dibujarHoja(wb: ExcelJSType.Workbook, r: ReporteCorporativo, generado: Date, logo?: Uint8Array) {
  const n = r.columnas.length
  const H = 10, D = H + 1 // fila de títulos y primera fila de datos
  const ws = wb.addWorksheet(r.hoja.slice(0, 31), { views: [{ state: 'frozen', xSplit: Math.min(2, n), ySplit: H, showGridLines: false }] })
  ws.pageSetup = { orientation: 'landscape', paperSize: 8, fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true, printTitlesRow: `${H}:${H}`,
    margins: { left: 0.3, right: 0.3, top: 0.45, bottom: 0.5, header: 0.2, footer: 0.25 } } as unknown as Partial<ExcelJSType.PageSetup>
  ws.headerFooter = { oddFooter: `&L&8${r.pie}&C&8Página &P de &N&R&8Generado ${fecha(generado)}` }
  ws.properties.defaultRowHeight = 16
  r.columnas.forEach((c, i) => { ws.getColumn(i + 1).width = c.ancho })

  // Encabezado: logo (2 primeras columnas), título y subtítulo, y a la derecha corte, generado y filtros
  for (let f = 1; f <= 3; f++) ws.getRow(f).height = 22
  ws.mergeCells(1, 1, 3, 2)
  if (logo) ws.addImage(wb.addImage({ buffer: logo.buffer as ArrayBuffer, extension: 'png' }), { tl: { col: 0.15, row: 0.2 }, ext: { width: 150, height: 70 }, editAs: 'oneCell' })
  const der = n > 10 ? n - 3 : n
  ws.mergeCells(1, 3, 2, der - 1); ws.mergeCells(3, 3, 3, der - 1)
  const t = ws.getCell(1, 3); t.value = r.titulo; t.font = { name: 'Calibri', size: 18, bold: true, color: { argb: NAVY } }; t.alignment = { vertical: 'middle' }
  const s = ws.getCell(3, 3); s.value = r.subtitulo ?? ''; s.font = { size: 11, bold: true, color: { argb: RED } }; s.alignment = { vertical: 'middle' }
  ;[[r.corteEtiqueta ?? 'Corte ERP', r.corte ?? '—'], ['Generado', fecha(generado)], ['Filtros', r.filtros.join(' · ') || 'Ninguno']].forEach(([k, v], i) => {
    if (der < n) ws.mergeCells(i + 1, der, i + 1, n)
    const c = ws.getCell(i + 1, der)
    c.value = { richText: [{ text: `${k}: `, font: { size: 9, bold: true, color: { argb: MUTED } } }, { text: v, font: { size: 9, color: { argb: INK } } }] }
    c.alignment = { vertical: 'middle', horizontal: 'right', wrapText: true }
  })
  ws.getRow(4).height = 5; ws.getRow(5).height = 3
  for (let c = 1; c <= n; c++) { ws.getCell(4, c).fill = solid(NAVY); ws.getCell(5, c).fill = solid(RED) }

  // Indicadores (filas 6-8), repartidos en el ancho de la tabla
  ws.getRow(6).height = 16; ws.getRow(7).height = 26; ws.getRow(8).height = 16; ws.getRow(9).height = 8
  const k = Math.min(r.indicadores.length, n)
  r.indicadores.slice(0, k).forEach((ind, i) => {
    const a = 1 + Math.floor((i * n) / k), b = Math.floor(((i + 1) * n) / k), color = TONO[ind.tono ?? 'azul']
    ;([[6, ind.etiqueta.toUpperCase(), { size: 8, bold: true, color: { argb: MUTED } }], [7, ind.valor, { size: 16, bold: true, color: { argb: color } }],
      [8, ind.detalle ?? '', { size: 8, color: { argb: MUTED } }]] as const).forEach(([f, text, font]) => {
      if (b > a) ws.mergeCells(f, a, f, b)
      // Un indicador solo numérico («252») como número: sin el triángulo verde de «número almacenado como texto»
      const entero = /^\d{1,3}(,\d{3})*$/.test(text), pct = /^(\d+(\.\d+)?) ?%$/.exec(text)
      const c = ws.getCell(f, a)
      c.value = entero ? Number(text.replace(/,/g, '')) : pct ? Number(pct[1]) / 100 : text
      if (entero) c.numFmt = '#,##0'; else if (pct) c.numFmt = pct[2] ? '0.0%' : '0%'
      c.font = font as Partial<ExcelJSType.Font>; c.alignment = { vertical: 'middle', horizontal: 'left', indent: 1, shrinkToFit: true }
    })
    for (let f = 6; f <= 8; f++) for (let c = a; c <= b; c++) {
      ws.getCell(f, c).fill = solid(ZEBRA)
      ws.getCell(f, c).border = { top: f === 6 ? { style: 'thick', color: { argb: color } } : undefined, bottom: f === 8 ? hair : undefined, left: c === a ? hair : undefined, right: c === b ? hair : undefined }
    }
  })

  // Títulos de columna
  // Alto para dos líneas más el botón del autofiltro, que tapa la parte baja derecha del título
  ws.getRow(H).height = 42
  r.columnas.forEach((col, i) => {
    const c = ws.getCell(H, i + 1); c.value = col.titulo.toUpperCase(); c.font = { size: 9, bold: true, color: { argb: WHITE } }; c.fill = solid(NAVY)
    c.alignment = { vertical: 'top', horizontal: 'center', wrapText: true }; c.border = { left: hair, right: hair, bottom: { style: 'medium', color: { argb: RED } } }
  })

  // Datos
  r.filas.forEach((fila, j) => {
    const f = D + j
    r.columnas.forEach((col, i) => {
      const v = fila[i] ?? null, c = ws.getCell(f, i + 1)
      c.value = valor(v, col.formato)
      const vacio = v === null || v === ''
      if (!vacio && FMT[col.formato]) c.numFmt = FMT[col.formato]!
      const alerta = !vacio && !!col.alerta?.(v)
      c.font = { size: 9, bold: i === 0 || alerta, color: { argb: alerta ? 'FFB91C1C' : i === 0 ? NAVY : vacio ? MUTED : INK } }
      c.alignment = { vertical: 'middle', horizontal: vacio ? 'center' : derecha(col.formato) ? 'right' : 'left', wrapText: col.formato === 'texto' && col.ancho >= 30 }
      c.border = { bottom: hair }
      if (j % 2) c.fill = solid(ZEBRA)
    })
  })
  const ult = D + Math.max(r.filas.length, 1) - 1
  if (!r.filas.length) { ws.mergeCells(D, 1, D, n); ws.getCell(D, 1).value = 'Sin datos con los filtros aplicados'; ws.getCell(D, 1).font = { size: 10, italic: true, color: { argb: MUTED } } }
  ws.autoFilter = { from: { row: H, column: 1 }, to: { row: ult, column: n } }
  // Barras de datos en los porcentajes
  r.columnas.forEach((col, i) => {
    if (col.formato !== 'pct' || !r.filas.length) return
    const L = ws.getColumn(i + 1).letter
    ws.addConditionalFormatting({ ref: `${L}${D}:${L}${ult}`, rules: [{ type: 'dataBar', priority: 1, minLength: 0, maxLength: 100, gradient: false,
      cfvo: [{ type: 'num', value: 0 }, { type: 'num', value: 1 }], color: { argb: 'FFA9BEDD' } } as unknown as ExcelJSType.ConditionalFormattingRule] })
  })

  // Fila separadora (sin ella Excel extiende el filtro al total) y total de lo visible
  let f = ult + 1
  ws.getRow(f).height = 6; f++
  ws.getRow(f).height = 20
  const tc = r.columnas.findIndex(c => c.total)
  const etq = Math.max(1, tc > 0 ? tc : 1)
  if (etq > 1) ws.mergeCells(f, 1, f, etq)
  ws.getCell(f, 1).value = `TOTAL · ${r.filas.length.toLocaleString('es-PE')} filas`
  r.columnas.forEach((col, i) => {
    if (!col.total || !r.filas.length) return
    const L = ws.getColumn(i + 1).letter
    const suma = r.filas.reduce((a, x) => a + (typeof x[i] === 'number' ? (x[i] as number) : 0), 0)
    const c = ws.getCell(f, i + 1); c.value = { formula: `SUBTOTAL(109,${L}${D}:${L}${ult})`, result: suma }; c.numFmt = FMT[col.formato] ?? '#,##0.00'
    c.alignment = { horizontal: 'right', vertical: 'middle' }
  })
  ws.getCell(f, 1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 }
  for (let c = 1; c <= n; c++) { const cell = ws.getCell(f, c); cell.fill = solid(NAVY); cell.font = { size: 10, bold: true, color: { argb: WHITE } } }

  if (r.nota) {
    f += 2
    ws.mergeCells(f, 1, f + 2, n)
    const c = ws.getCell(f, 1); c.value = `Notas: ${r.nota}`; c.font = { size: 8, italic: true, color: { argb: MUTED } }; c.alignment = { wrapText: true, vertical: 'top' }
  }
}

export async function descargarReporteCorporativo(r: ReporteCorporativo) {
  const ExcelJS = (await import('exceljs')).default
  const logo = await fetch('/logo-jrm-sia.png').then(x => (x.ok ? x.arrayBuffer() : null)).then(b => (b ? new Uint8Array(b) : undefined), () => undefined)
  const wb = await buildReporteCorporativo(ExcelJS, r, logo)
  const url = URL.createObjectURL(new Blob([await wb.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
  const a = document.createElement('a'); a.href = url; a.download = r.archivo.endsWith('.xlsx') ? r.archivo : `${r.archivo}.xlsx`; a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
