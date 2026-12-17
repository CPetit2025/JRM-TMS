// Reportes del retorno documentario de guías (on-prem): periodos, Excel con la plantilla corporativa y PDF con jsPDF.
// Los datos vienen de guias_doc_reporte (onprem/parches/guias-documentarias.sql); ver docs/onprem/guias-documentarias.md.
// Funciones puras (salvo la carga del logo en el PDF) para poder probarlas sin navegador: scripts/test-reporte-guias.cjs.
import type { ColumnaReporte, HojaCorporativa, IndicadorReporte, ReporteCorporativo, ValorCelda } from '@/lib/excel/reporte-corporativo'
import {
  INCIDENCIA_LABEL, MODALIDAD_LABEL, RETORNO_DIAS_LIMITE,
  type GuiaDoc, type GuiasReporte, type IncidenciaTipo, type ReportePeriodo,
} from './guias-types'

// ─── Periodos (misma regla que la SQL: semana lunes–domingo, quincena 1–15 / 16–fin de mes, mes calendario) ───

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'setiembre', 'octubre', 'noviembre', 'diciembre']
const utc = (s: string) => new Date(`${s.slice(0, 10)}T00:00:00Z`)
const iso = (d: Date) => d.toISOString().slice(0, 10)
export const masDias = (s: string, n: number) => { const d = utc(s); d.setUTCDate(d.getUTCDate() + n); return iso(d) }
const finMes = (a: number, m: number) => new Date(Date.UTC(a, m + 1, 0)).getUTCDate()
/** «aaaa-mm-dd» → «dd/mm/aaaa» (vacío → «—») */
export const fechaPe = (s: string | null | undefined) => s ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}` : '—'

export type PeriodoGuias = { tipo: ReportePeriodo; desde: string; hasta: string; etiqueta: string }
export const PERIODO_LABEL: Record<ReportePeriodo, string> = { SEMANAL: 'Semanal', QUINCENAL: 'Quincenal', MENSUAL: 'Mensual' }

/** Periodo del tipo pedido que contiene la fecha (YYYY-MM-DD) */
export function periodoDe(tipo: ReportePeriodo, fecha: string): PeriodoGuias {
  const d = utc(fecha), a = d.getUTCFullYear(), m = d.getUTCMonth(), dia = d.getUTCDate()
  const mm = String(m + 1).padStart(2, '0')
  if (tipo === 'SEMANAL') {
    const desde = masDias(fecha, -((d.getUTCDay() + 6) % 7)), hasta = masDias(desde, 6)
    return { tipo, desde, hasta, etiqueta: `Semana del ${fechaPe(desde)} al ${fechaPe(hasta)}` }
  }
  if (tipo === 'QUINCENAL') {
    const primera = dia <= 15
    const desde = `${a}-${mm}-${primera ? '01' : '16'}`, hasta = `${a}-${mm}-${primera ? '15' : finMes(a, m)}`
    return { tipo, desde, hasta, etiqueta: `${primera ? '1.ª' : '2.ª'} quincena de ${MESES[m]} ${a} (${fechaPe(desde).slice(0, 5)} al ${fechaPe(hasta)})` }
  }
  return { tipo, desde: `${a}-${mm}-01`, hasta: `${a}-${mm}-${finMes(a, m)}`, etiqueta: `${MESES[m][0].toUpperCase()}${MESES[m].slice(1)} ${a}` }
}

/** Periodo del reporte con la etiqueta de periodoDe (la misma del selector), no la que devuelve la base. */
export const periodoDelReporte = (r: Pick<GuiasReporte, 'periodo'>): PeriodoGuias => periodoDe(r.periodo.tipo, r.periodo.desde)

/** Periodo anterior (-1) o siguiente (+1) del mismo tipo */
export const moverPeriodo = (p: Pick<PeriodoGuias, 'tipo' | 'desde' | 'hasta'>, paso: -1 | 1) =>
  periodoDe(p.tipo, paso < 0 ? masDias(p.desde, -1) : masDias(p.hasta, 1))

// ─── Derivados del reporte (pantalla, Excel y PDF usan los mismos) ───

export const pesoTn = (kg: number | null | undefined) => kg == null ? null : Math.round(kg) / 1000
const num = (v: number, dec = 0) => v.toLocaleString('es-PE', { minimumFractionDigits: dec, maximumFractionDigits: dec })
export const fmtTn = (v: number | null | undefined) => v == null ? '—' : num(v, 2)
export const fmtPct = (v: number | null | undefined) => v == null ? '—' : `${num(v, 1)} %`
export const fmtDias = (v: number | null | undefined) => v == null ? '—' : `${num(v, 1)} d`
export const vencida = (g: Pick<GuiaDoc, 'retorno_estado' | 'dias_sin_retorno'>) =>
  g.retorno_estado === 'PENDIENTE' && (g.dias_sin_retorno ?? 0) > RETORNO_DIAS_LIMITE
export const modalidadTexto = (m: GuiaDoc['modalidad'] | 'SIN_DATO' | null) => m && m !== 'SIN_DATO' ? MODALIDAD_LABEL[m] : 'Sin dato'
export const incidenciaTexto = (t: IncidenciaTipo) => INCIDENCIA_LABEL[t] ?? t

/** Una entrada por día del periodo (los días sin guías en cero), para el gráfico de barras */
export function serieDiaria(r: GuiasReporte) {
  const por = new Map(r.por_dia.map(d => [d.fecha.slice(0, 10), d]))
  const out: { fecha: string; guias: number; peso_tn: number; retornadas: number; pendientes: number; otras: number }[] = []
  for (let f = r.periodo.desde; f <= r.periodo.hasta && out.length < 62; f = masDias(f, 1)) {
    const d = por.get(f)
    const guias = d?.guias ?? 0, retornadas = d?.retornadas ?? 0, pendientes = d?.pendientes ?? 0
    out.push({ fecha: f, guias, peso_tn: d?.peso_tn ?? 0, retornadas, pendientes, otras: Math.max(0, guias - retornadas - pendientes) })
  }
  return out
}

/** Los n clientes con más guías (desempate por peso) */
export const topClientes = (r: GuiasReporte, n = 10) =>
  [...r.por_cliente].sort((a, b) => b.guias - a.guias || b.peso_tn - a.peso_tn).slice(0, n)

/** Indicadores del reporte: [etiqueta, valor, detalle, tono] */
export function indicadores(r: GuiasReporte): IndicadorReporte[] {
  const s = r.resumen
  const gr = r.filas.filter(f => f.tipo === 'GR').length, nd = r.filas.filter(f => f.tipo === 'ND').length
  return [
    { etiqueta: 'Guías', valor: s.guias.toLocaleString('en-US'), detalle: `${gr} GR · ${nd} ND · ${s.clientes} clientes` },
    { etiqueta: 'Peso despachado', valor: `${fmtTn(s.peso_tn)} TN`, detalle: 'según guía / packing list', tono: 'gris' },
    { etiqueta: '% retorno', valor: s.pct_retorno == null ? '—' : `${s.pct_retorno.toFixed(1)}%`, detalle: `${s.retornadas} de ${s.retornadas + s.pendientes} (sin «no aplica»)`, tono: 'verde' },
    { etiqueta: 'Pendientes', valor: s.pendientes.toLocaleString('en-US'), detalle: `${s.no_aplica} no aplica (recojo en planta)`, tono: 'ambar' },
    { etiqueta: 'Vencidas', valor: s.vencidas.toLocaleString('en-US'), detalle: `pendientes con más de ${RETORNO_DIAS_LIMITE} días`, tono: 'rojo' },
    { etiqueta: 'Retorno promedio', valor: fmtDias(s.retorno_promedio_dias), detalle: 'de la guía a su retorno', tono: 'azul' },
    { etiqueta: 'Incidencias', valor: s.incidencias.toLocaleString('en-US'), detalle: `${s.incidencias_abiertas} abiertas`, tono: s.incidencias_abiertas ? 'rojo' : 'gris' },
  ]
}

/** Texto del retorno como en el Excel original (SI / NO / NO APLICA) */
export const retornoExcel = (g: GuiaDoc) => g.retorno_estado === 'RETORNADA' ? 'SI' : g.retorno_estado === 'PENDIENTE' ? 'NO' : 'NO APLICA'

// Columnas del detalle (las del Excel «DESPACHOS» que llenaba el Asistente Documentario)
export const COLUMNAS_DETALLE: [ColumnaReporte, (g: GuiaDoc, i: number) => ValorCelda][] = [
  [{ titulo: 'N°', ancho: 6, formato: 'entero' }, (_, i) => i + 1],
  [{ titulo: 'Fecha', ancho: 11, formato: 'fecha' }, g => g.fecha],
  [{ titulo: 'N° Guía', ancho: 15, formato: 'texto' }, g => g.guia],
  [{ titulo: 'OT', ancho: 9, formato: 'codigo' }, g => g.ot],
  [{ titulo: 'Cliente', ancho: 32, formato: 'texto' }, g => g.cliente],
  [{ titulo: 'Vendedor', ancho: 18, formato: 'texto' }, g => g.vendedor],
  [{ titulo: 'Transportista', ancho: 24, formato: 'texto' }, g => g.transportista],
  [{ titulo: 'Modalidad', ancho: 14, formato: 'texto' }, g => g.modalidad ? MODALIDAD_LABEL[g.modalidad] : null],
  [{ titulo: 'Placa', ancho: 10, formato: 'texto' }, g => g.placa],
  [{ titulo: 'Conductor', ancho: 24, formato: 'texto' }, g => g.conductor],
  [{ titulo: 'Peso TN', ancho: 10, formato: 'tn', total: true }, g => pesoTn(g.peso_kg)],
  [{ titulo: 'Distrito', ancho: 16, formato: 'texto' }, g => g.distrito],
  [{ titulo: 'Región', ancho: 13, formato: 'texto' }, g => g.region],
  [{ titulo: 'Parihuelas', ancho: 9, formato: 'entero', total: true }, g => g.parihuelas],
  [{ titulo: 'Tacos', ancho: 8, formato: 'entero', total: true }, g => g.tacos],
  [{ titulo: 'Responsable', ancho: 18, formato: 'texto' }, g => g.responsable],
  [{ titulo: 'Auditor', ancho: 18, formato: 'texto' }, g => g.auditor],
  [{ titulo: 'Retorno', ancho: 10, formato: 'texto', alerta: v => v === 'NO' }, retornoExcel],
  [{ titulo: 'Fecha retorno', ancho: 11, formato: 'fecha' }, g => g.retorno_fecha],
  [{ titulo: 'Días sin retorno', ancho: 9, formato: 'dias', alerta: v => typeof v === 'number' && v > RETORNO_DIAS_LIMITE }, g => g.retorno_estado === 'PENDIENTE' ? g.dias_sin_retorno : null],
  [{ titulo: 'Estado final', ancho: 22, formato: 'texto' }, g => g.estado_final],
]

const NOTA = `Una fila por guía (GR o Nota de Despacho). Retorno: SI = cargo o conformidad recibida (conductor, asistente o Excel histórico); `
  + `NO = pendiente; NO APLICA = el cliente recoge en planta. Vencida: pendiente con más de ${RETORNO_DIAS_LIMITE} días desde la fecha de la guía. `
  + `% retorno = retornadas / (retornadas + pendientes). Retorno promedio: días entre la guía y su retorno, solo las retornadas con fecha.`

/** Contenido del Excel: detalle de guías + hojas de resumen con la misma plantilla */
export function reporteGuiasExcel(r: GuiasReporte): ReporteCorporativo {
  const p = periodoDelReporte(r), total = r.resumen.guias || 1
  const resumen = (titulo: string, filas: { nombre: string; guias: number; peso_tn: number; pendientes: number }[], hoja: string): HojaCorporativa => ({
    hoja, subtitulo: `${titulo} · ${p.etiqueta}`,
    columnas: [
      { titulo: 'N°', ancho: 6, formato: 'entero' }, { titulo, ancho: 42, formato: 'texto' }, { titulo: 'Guías', ancho: 10, formato: 'entero', total: true },
      { titulo: '% de las guías', ancho: 12, formato: 'pct' }, { titulo: 'Peso TN', ancho: 12, formato: 'tn', total: true },
      { titulo: 'Pendientes de retorno', ancho: 13, formato: 'entero', total: true, alerta: v => typeof v === 'number' && v > 0 },
    ],
    filas: filas.map((x, i) => [i + 1, x.nombre, x.guias, x.guias / total, x.peso_tn, x.pendientes]),
  })
  const hojas: HojaCorporativa[] = [
    {
      hoja: 'Por día', subtitulo: `Guías por día · ${p.etiqueta}`,
      columnas: [
        { titulo: 'Fecha', ancho: 12, formato: 'fecha' }, { titulo: 'Guías', ancho: 10, formato: 'entero', total: true },
        { titulo: 'Peso TN', ancho: 12, formato: 'tn', total: true }, { titulo: 'Retornadas', ancho: 12, formato: 'entero', total: true },
        { titulo: 'Pendientes', ancho: 12, formato: 'entero', total: true }, { titulo: 'No aplica', ancho: 12, formato: 'entero', total: true },
      ],
      filas: serieDiaria(r).filter(d => d.guias > 0).map(d => [d.fecha, d.guias, d.peso_tn, d.retornadas, d.pendientes, d.otras]),
    },
    resumen('Cliente', [...r.por_cliente].sort((a, b) => b.guias - a.guias).map(x => ({ ...x, nombre: x.cliente || 'Sin cliente' })), 'Por cliente'),
    resumen('Transportista', [...r.por_transportista].sort((a, b) => b.guias - a.guias).map(x => ({ ...x, nombre: x.transportista || 'Sin transportista' })), 'Por transportista'),
    {
      hoja: 'Incidencias', subtitulo: `Incidencias por tipo · ${p.etiqueta}`,
      columnas: [
        { titulo: 'N°', ancho: 6, formato: 'entero' }, { titulo: 'Tipo de incidencia', ancho: 42, formato: 'texto' },
        { titulo: 'Total', ancho: 10, formato: 'entero', total: true }, { titulo: 'Abiertas', ancho: 10, formato: 'entero', total: true, alerta: v => typeof v === 'number' && v > 0 },
        { titulo: 'Cerradas', ancho: 10, formato: 'entero', total: true }, { titulo: '% del total', ancho: 12, formato: 'pct' },
      ],
      filas: [...r.incidencias_por_tipo].sort((a, b) => b.total - a.total)
        .map((x, i) => [i + 1, incidenciaTexto(x.tipo), x.total, x.abiertas, x.total - x.abiertas, r.resumen.incidencias ? x.total / r.resumen.incidencias : null]),
    },
    {
      hoja: 'Pendientes', subtitulo: `Guías con retorno pendiente · ${p.etiqueta}`,
      columnas: [
        { titulo: 'N°', ancho: 6, formato: 'entero' }, { titulo: 'Fecha', ancho: 11, formato: 'fecha' }, { titulo: 'N° Guía', ancho: 15, formato: 'texto' },
        { titulo: 'OT', ancho: 9, formato: 'codigo' }, { titulo: 'Cliente', ancho: 34, formato: 'texto' }, { titulo: 'Transportista', ancho: 26, formato: 'texto' },
        { titulo: 'Conductor', ancho: 26, formato: 'texto' },
        { titulo: 'Días sin retorno', ancho: 10, formato: 'dias', alerta: v => typeof v === 'number' && v > RETORNO_DIAS_LIMITE },
      ],
      filas: [...r.pendientes].sort((a, b) => (b.dias_sin_retorno ?? 0) - (a.dias_sin_retorno ?? 0))
        .map((x, i) => [i + 1, x.fecha, x.guia, x.ot, x.cliente, x.transportista, x.conductor, x.dias_sin_retorno]),
      nota: `En rojo: vencidas (más de ${RETORNO_DIAS_LIMITE} días sin retorno).`,
    },
  ]
  return {
    titulo: `Reporte documentario de despachos — ${p.etiqueta}`, subtitulo: `Guías y retorno documentario · ${fechaPe(p.desde)} al ${fechaPe(p.hasta)}`,
    hoja: 'Detalle de guías', archivo: `reporte-documentario_${p.tipo.toLowerCase()}_${p.desde}_${p.hasta}`,
    corte: `${fechaPe(p.desde)} al ${fechaPe(p.hasta)}`, corteEtiqueta: 'Periodo', filtros: [PERIODO_LABEL[p.tipo]],
    indicadores: indicadores(r),
    columnas: COLUMNAS_DETALLE.map(([c]) => c), filas: r.filas.map((g, i) => COLUMNAS_DETALLE.map(([, v]) => v(g, i))),
    nota: NOTA, pie: 'JRM TMS · Reporte documentario de despachos', generado: r.generado_at ? new Date(r.generado_at) : undefined, hojas,
  }
}

// ─── PDF (jsPDF, A4 horizontal, membrete corporativo como FR-DT.004) ───

type Rgb = [number, number, number]
const NAVY: Rgb = [0, 40, 85], RED: Rgb = [215, 25, 32], INK: Rgb = [15, 23, 42], MUTED: Rgb = [100, 116, 139], LINE: Rgb = [226, 232, 240], ZEBRA: Rgb = [248, 250, 252]
const VERDE: Rgb = [15, 118, 110], AMBAR: Rgb = [217, 119, 6], GRIS: Rgb = [148, 163, 184], ROJO: Rgb = [185, 28, 28]
const TONO_PDF: Record<NonNullable<IndicadorReporte['tono']>, Rgb> = { azul: NAVY, rojo: ROJO, ambar: AMBAR, verde: VERDE, gris: [71, 85, 105] }
const generadoPe = (d: Date) => d.toLocaleString('es-PE', { timeZone: 'America/Lima', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })

async function logoDataUrl(): Promise<string | null> {
  try {
    const res = await fetch('/logo-jrm-sia.png'); if (!res.ok) return null
    const bytes = new Uint8Array(await res.arrayBuffer()); let bin = ''; bytes.forEach(b => { bin += String.fromCharCode(b) })
    return 'data:image/png;base64,' + btoa(bin)
  } catch { return null }
}

type ColPdf = { h: string; w: number; der?: boolean }
const fila = (v: ValorCelda) => v === null || v === '' ? '—' : String(v)

/** PDF del reporte: resumen ejecutivo con gráficos y luego pendientes, incidencias, resúmenes y detalle */
export async function reporteGuiasPdf(r: GuiasReporte): Promise<Blob> {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 8
  const generado = r.generado_at ? new Date(r.generado_at) : new Date()
  const logo = await logoDataUrl()
  const p = periodoDelReporte(r), s = r.resumen
  const TOP = M + 24, BOTTOM = H - M - 6 // área útil entre membrete y pie
  const color = (c: Rgb, fn: 'setFillColor' | 'setDrawColor' | 'setTextColor') => doc[fn](c[0], c[1], c[2])
  const txt = (t: string | string[], x: number, y: number, o: { size?: number; bold?: boolean; italic?: boolean; c?: Rgb; align?: 'left' | 'right' | 'center' } = {}) => {
    doc.setFont('helvetica', o.bold ? 'bold' : o.italic ? 'italic' : 'normal'); doc.setFontSize(o.size ?? 8); color(o.c ?? INK, 'setTextColor')
    doc.text(t, x, y, { align: o.align ?? 'left', baseline: 'middle' })
  }
  let y = TOP
  const nuevaPagina = () => { doc.addPage(); y = TOP }
  const seccion = (titulo: string, minimo = 30) => {
    if (y + minimo > BOTTOM) nuevaPagina()
    txt(titulo.toUpperCase(), M, y + 3, { size: 10, bold: true, c: NAVY })
    color(RED, 'setDrawColor'); doc.setLineWidth(0.5); doc.line(M, y + 6, M + 40, y + 6)
    y += 9
  }

  /** Tabla con títulos azules, cebra y paginación (los títulos se repiten en cada página) */
  const tabla = (cols: ColPdf[], filas: ValorCelda[][], o: { size?: number; alerta?: (f: ValorCelda[], j: number) => boolean; vacio?: string } = {}) => {
    const size = o.size ?? 7, lh = size * 0.42, total = cols.reduce((a, c) => a + c.w, 0), k = (W - 2 * M) / total, ws = cols.map(c => c.w * k)
    doc.setFont('helvetica', 'bold'); doc.setFontSize(size)
    const heads = cols.map((c, i) => doc.splitTextToSize(c.h.toUpperCase(), ws[i] - 1.6) as string[])
    const headH = Math.max(...heads.map(l => l.length)) * lh + 2.4
    const encabezado = () => {
      let x = M
      cols.forEach((c, i) => {
        color(NAVY, 'setFillColor'); doc.rect(x, y, ws[i], headH, 'F')
        doc.setFont('helvetica', 'bold'); doc.setFontSize(size); doc.setTextColor(255)
        doc.text(heads[i], c.der ? x + ws[i] - 0.8 : x + 0.8, y + 1.2 + lh * 0.8, { align: c.der ? 'right' : 'left' })
        x += ws[i]
      })
      color(RED, 'setDrawColor'); doc.setLineWidth(0.4); doc.line(M, y + headH, W - M, y + headH)
      y += headH
    }
    if (y + headH + 6 > BOTTOM) nuevaPagina()
    encabezado()
    if (!filas.length) { txt(o.vacio ?? 'Sin datos en el periodo.', M + 1, y + 4, { italic: true, c: MUTED }); y += 9; return }
    doc.setFont('helvetica', 'normal'); doc.setFontSize(size)
    filas.forEach((f, n) => {
      const celdas = cols.map((_, i) => doc.splitTextToSize(fila(f[i]), ws[i] - 1.6) as string[])
      const h = Math.max(...celdas.map(l => l.length)) * lh + 1.6
      if (y + h > BOTTOM) { nuevaPagina(); encabezado() }
      if (n % 2) { color(ZEBRA, 'setFillColor'); doc.rect(M, y, W - 2 * M, h, 'F') }
      let x = M
      cols.forEach((c, i) => {
        const alerta = !!o.alerta?.(f, i)
        doc.setFont('helvetica', alerta || i === 0 ? 'bold' : 'normal'); doc.setFontSize(size)
        color(alerta ? ROJO : f[i] === null || f[i] === '' ? MUTED : INK, 'setTextColor')
        doc.text(celdas[i], c.der ? x + ws[i] - 0.8 : x + 0.8, y + 0.8 + lh * 0.8, { align: c.der ? 'right' : 'left' })
        x += ws[i]
      })
      color(LINE, 'setDrawColor'); doc.setLineWidth(0.1); doc.line(M, y + h, W - M, y + h)
      y += h
    })
    y += 5
  }

  // ── Página 1: resumen ejecutivo ──
  const ind = indicadores(r), gap = 2.5, iw = (W - 2 * M - gap * (ind.length - 1)) / ind.length
  ind.forEach((it, i) => {
    const x = M + i * (iw + gap), c = TONO_PDF[it.tono ?? 'azul']
    color(ZEBRA, 'setFillColor'); color(LINE, 'setDrawColor'); doc.setLineWidth(0.2); doc.rect(x, y, iw, 20, 'FD')
    color(c, 'setFillColor'); doc.rect(x, y, iw, 1.2, 'F')
    txt(it.etiqueta.toUpperCase(), x + 2.5, y + 5, { size: 6.5, bold: true, c: MUTED })
    txt(it.valor, x + 2.5, y + 11, { size: 14, bold: true, c })
    txt(doc.splitTextToSize(it.detalle ?? '', iw - 4)[0] ?? '', x + 2.5, y + 16.5, { size: 6, c: MUTED })
  })
  y += 26

  // Gráfico 1: guías por día (retornadas / pendientes / no aplica apiladas)
  const gx = M, gw = (W - 2 * M) * 0.56, gh = 82, gy = y
  txt('GUÍAS POR DÍA', gx, gy + 2, { size: 9, bold: true, c: NAVY })
  const serie = serieDiaria(r), maxG = Math.max(1, ...serie.map(d => d.guias))
  const paso = maxG <= 5 ? 1 : maxG <= 10 ? 2 : maxG <= 25 ? 5 : maxG <= 50 ? 10 : Math.ceil(maxG / 5 / 10) * 10
  const tope = Math.ceil(maxG / paso) * paso
  const ax = gx + 8, ay = gy + 8, aw = gw - 10, ah = gh - 22
  doc.setLineWidth(0.1)
  for (let v = 0; v <= tope; v += paso) {
    const yy = ay + ah - (v / tope) * ah
    color(LINE, 'setDrawColor'); doc.line(ax, yy, ax + aw, yy)
    txt(String(v), ax - 1.5, yy, { size: 6, c: MUTED, align: 'right' })
  }
  const bw = aw / Math.max(1, serie.length)
  serie.forEach((d, i) => {
    const x = ax + i * bw + bw * 0.15, w = bw * 0.7
    let base = ay + ah
    ;([[d.retornadas, VERDE], [d.pendientes, AMBAR], [d.otras, GRIS]] as const).forEach(([v, c]) => {
      if (!v) return
      const h = (v / tope) * ah; color(c, 'setFillColor'); doc.rect(x, base - h, w, h, 'F'); base -= h
    })
    if (d.guias && bw > 4) txt(String(d.guias), x + w / 2, base - 2, { size: 5.5, bold: true, c: INK, align: 'center' })
    const etq = serie.length > 16 ? d.fecha.slice(8, 10) : `${d.fecha.slice(8, 10)}/${d.fecha.slice(5, 7)}`
    if (serie.length <= 16 || i % 2 === 0) txt(etq, x + w / 2, ay + ah + 3, { size: 5.5, c: MUTED, align: 'center' })
  })
  ;([['Retornadas', VERDE], ['Pendientes', AMBAR], ['No aplica', GRIS]] as const).forEach(([l, c], i) => {
    const lx = ax + i * 28; color(c, 'setFillColor'); doc.rect(lx, ay + ah + 7, 3, 3, 'F'); txt(l, lx + 4.5, ay + ah + 8.5, { size: 6.5, c: MUTED })
  })

  // Gráfico 2: top 10 clientes por guías
  const cx = gx + gw + 8, cw = W - M - cx
  txt('TOP 10 CLIENTES (GUÍAS)', cx, gy + 2, { size: 9, bold: true, c: NAVY })
  const top = topClientes(r, 10), maxC = Math.max(1, ...top.map(c => c.guias)), rowH = Math.min(7, (gh - 12) / Math.max(1, top.length))
  const nameW = cw * 0.42, barW = cw - nameW - 26
  if (!top.length) txt('Sin guías en el periodo.', cx, gy + 12, { italic: true, c: MUTED })
  top.forEach((c, i) => {
    const yy = gy + 8 + i * rowH
    const nombre = doc.splitTextToSize(c.cliente || 'Sin cliente', nameW - 2)[0] as string
    txt(nombre, cx, yy + rowH / 2, { size: 6.5 })
    const w = Math.max(0.5, (c.guias / maxC) * barW)
    color(NAVY, 'setFillColor'); doc.rect(cx + nameW, yy + rowH * 0.18, w, rowH * 0.64, 'F')
    if (c.pendientes) { color(AMBAR, 'setFillColor'); doc.rect(cx + nameW, yy + rowH * 0.18, (c.pendientes / maxC) * barW, rowH * 0.64, 'F') }
    txt(`${c.guias} · ${fmtTn(c.peso_tn)} TN`, cx + nameW + w + 1.5, yy + rowH / 2, { size: 6, c: MUTED })
  })
  if (top.some(c => c.pendientes)) { color(AMBAR, 'setFillColor'); doc.rect(cx, gy + gh - 3, 3, 3, 'F'); txt('de ellas pendientes de retorno', cx + 4.5, gy + gh - 1.5, { size: 6.5, c: MUTED }) }
  y = gy + gh + 4

  // Modalidad e incidencias en una línea
  const mods = [...r.por_modalidad].sort((a, b) => b.guias - a.guias).map(m => `${modalidadTexto(m.modalidad)}: ${m.guias}`).join(' · ')
  txt(`Por modalidad: ${mods || '—'}`, M, y, { size: 7.5, c: INK }); y += 5
  txt(doc.splitTextToSize(NOTA, W - 2 * M) as string[], M, y, { size: 6.5, italic: true, c: MUTED })

  // ── Tablas ──
  nuevaPagina()
  seccion(`Guías con retorno pendiente (${r.pendientes.length})`)
  tabla([{ h: 'N°', w: 6, der: true }, { h: 'Fecha', w: 13 }, { h: 'N° Guía', w: 18 }, { h: 'OT', w: 10 }, { h: 'Cliente', w: 48 }, { h: 'Transportista', w: 36 }, { h: 'Conductor', w: 34 }, { h: 'Días sin retorno', w: 12, der: true }],
    [...r.pendientes].sort((a, b) => (b.dias_sin_retorno ?? 0) - (a.dias_sin_retorno ?? 0))
      .map((x, i) => [i + 1, fechaPe(x.fecha), x.guia, x.ot, x.cliente, x.transportista, x.conductor, x.dias_sin_retorno]),
    { alerta: (f, j) => j === 7 && typeof f[7] === 'number' && f[7] > RETORNO_DIAS_LIMITE, vacio: 'Todas las guías del periodo tienen retorno.' })

  seccion(`Incidencias por tipo (${s.incidencias})`)
  tabla([{ h: 'Tipo de incidencia', w: 60 }, { h: 'Total', w: 12, der: true }, { h: 'Abiertas', w: 12, der: true }, { h: 'Cerradas', w: 12, der: true }, { h: '% del total', w: 12, der: true }],
    [...r.incidencias_por_tipo].sort((a, b) => b.total - a.total)
      .map(x => [incidenciaTexto(x.tipo), x.total, x.abiertas, x.total - x.abiertas, s.incidencias ? fmtPct((x.total / s.incidencias) * 100) : null]),
    { alerta: (f, j) => j === 2 && typeof f[2] === 'number' && f[2] > 0, vacio: 'Sin incidencias registradas en el periodo.' })

  seccion('Resumen por transportista')
  tabla([{ h: 'Transportista', w: 70 }, { h: 'Guías', w: 12, der: true }, { h: 'Peso TN', w: 14, der: true }, { h: 'Pendientes', w: 14, der: true }],
    [...r.por_transportista].sort((a, b) => b.guias - a.guias).map(x => [x.transportista || 'Sin transportista', x.guias, fmtTn(x.peso_tn), x.pendientes]))

  seccion(`Detalle de guías (${r.filas.length})`)
  const PDF_W = [6, 13, 18, 10, 30, 18, 22, 14, 11, 22, 10, 15, 13, 8, 8, 16, 16, 10, 13, 9, 18]
  tabla(COLUMNAS_DETALLE.map(([c], i) => ({ h: c.titulo, w: PDF_W[i], der: ['entero', 'tn', 'dias'].includes(c.formato) })),
    r.filas.map((g, i) => COLUMNAS_DETALLE.map(([c, v]) => {
      const x = v(g, i)
      return x === null || x === '' ? null : c.formato === 'fecha' ? fechaPe(String(x)) : c.formato === 'tn' ? fmtTn(x as number) : x
    })),
    { size: 5.6, alerta: (f, j) => (j === 17 && f[17] === 'NO') || (j === 19 && typeof f[19] === 'number' && f[19] > RETORNO_DIAS_LIMITE) })

  // ── Membrete y pie en todas las páginas ──
  const paginas = doc.getNumberOfPages()
  for (let i = 1; i <= paginas; i++) {
    doc.setPage(i)
    const lh = 16, lw = lh * 267 / 124
    if (logo) doc.addImage(logo, 'PNG', M, M, lw, lh)
    else txt('JRM', M, M + lh / 2, { size: 16, bold: true, c: NAVY })
    txt('REPORTE DOCUMENTARIO DE DESPACHOS', M + lw + 6, M + 5, { size: 14, bold: true, c: NAVY })
    txt(p.etiqueta, M + lw + 6, M + 12, { size: 9.5, bold: true, c: RED })
    txt(`Periodo: ${fechaPe(p.desde)} al ${fechaPe(p.hasta)}`, W - M, M + 4, { size: 7.5, c: INK, align: 'right' })
    txt(`Guías: ${s.guias} · Peso: ${fmtTn(s.peso_tn)} TN`, W - M, M + 8.5, { size: 7.5, c: INK, align: 'right' })
    txt(`Generado: ${generadoPe(generado)}`, W - M, M + 13, { size: 7.5, c: MUTED, align: 'right' })
    color(NAVY, 'setFillColor'); doc.rect(M, M + lh + 2, W - 2 * M, 1.2, 'F')
    color(RED, 'setFillColor'); doc.rect(M, M + lh + 3.2, W - 2 * M, 0.6, 'F')
    color(LINE, 'setDrawColor'); doc.setLineWidth(0.2); doc.line(M, H - M - 3, W - M, H - M - 3)
    txt('JRM TMS · Reporte documentario de despachos', M, H - M, { size: 6.5, c: MUTED })
    txt(`Página ${i} de ${paginas}`, W / 2, H - M, { size: 6.5, c: MUTED, align: 'center' })
    txt(`Generado ${generadoPe(generado)} (hora de Lima)`, W - M, H - M, { size: 6.5, c: MUTED, align: 'right' })
  }
  return doc.output('blob')
}

/** Nombre del archivo PDF */
export const nombrePdf = (r: GuiasReporte) => `reporte-documentario_${r.periodo.tipo.toLowerCase()}_${r.periodo.desde}_${r.periodo.hasta}.pdf`
