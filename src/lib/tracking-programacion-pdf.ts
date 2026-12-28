// Informe PDF de la programación de transporte (Seguimiento): los servicios elegidos en el registro de solicitudes,
// agrupados por fecha programada (salida de la ruta o, sin ruta, atención solicitada). A4 horizontal, horario de Lima.
// Membrete corporativo de los reportes JRM (reporte-guias.ts) y una sola línea por servicio.

export type ProgRow = {
  id: string
  day: string                // AAAA-MM-DD (fecha programada)
  scheduled: boolean         // true: ya tiene ruta; false: por programar (se usa la atención solicitada)
  request_number: string
  reference: string          // OT 16516 · OC … · OS …
  family: string             // Madre + S001, Por confirmar o vacío (un solo contenido: va en la referencia)
  party: string              // cliente o proveedor
  service: string            // Entrega, Recojo, Punto a punto…
  origin: string
  destination: string
  district: string
  attention: string          // atención solicitada (fecha y hora)
  departure: string          // salida de la ruta (hora) o vacío
  route: string              // número de ruta
  plate: string              // placa de la unidad
  driver: string             // conductor
  status: string
}

export const dayLabel = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}`
const weekday = (day: string) => new Date(`${day}T12:00:00-05:00`).toLocaleDateString('es-PE', { weekday: 'long', timeZone: 'America/Lima' })
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

export function programacionRange(rows: ProgRow[]) {
  const days = rows.map(r => r.day).filter(Boolean).sort()
  return { from: days[0] || '', to: days[days.length - 1] || '' }
}

type Rgb = [number, number, number]
const NAVY: Rgb = [0, 40, 85], RED: Rgb = [215, 25, 32], INK: Rgb = [15, 23, 42], MUTED: Rgb = [100, 116, 139], LINE: Rgb = [226, 232, 240], ZEBRA: Rgb = [248, 250, 252], BAND: Rgb = [226, 232, 240]
const VERDE: Rgb = [15, 118, 110], AMBAR: Rgb = [180, 83, 9], ROJO: Rgb = [185, 28, 28], AZUL: Rgb = [29, 78, 216]
const tonoEstado = (status: string): Rgb => /cancel|rechaz/i.test(status) ? ROJO : /complet/i.test(status) ? VERDE : /programado|en ruta/i.test(status) ? AZUL : /cierre|revisi|observ/i.test(status) ? AMBAR : INK

const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[.\s]+/g, ' ').trim()
/** Quita del final de la dirección el distrito y las repeticiones («…, CERCADO DE LIMA, LIMA, LIMA.»): el distrito tiene su columna. */
export function direccionCorta(address: string, district: string) {
  const parts = address.split(',').map(p => p.trim()).filter(Boolean), d = norm(district)
  while (parts.length > 1) {
    const last = norm(parts[parts.length - 1])
    if (last === 'LIMA' || last === 'PERU' || last === 'LIMA - PERU' || (d && last === d) || parts.slice(0, -1).some(p => norm(p) === last)) parts.pop(); else break
  }
  return parts.join(', ')
}

async function logoDataUrl(): Promise<string | null> {
  try {
    const res = await fetch('/logo-jrm-sia.png'); if (!res.ok) return null
    const bytes = new Uint8Array(await res.arrayBuffer()); let bin = ''; bytes.forEach(b => { bin += String.fromCharCode(b) })
    return 'data:image/png;base64,' + btoa(bin)
  } catch { return null }
}

type Col = { h: string; v: (r: ProgRow) => string; /** Se puede angostar hasta este ancho (mm) si no entra todo */ min?: number; bold?: boolean; c?: (r: ProgRow) => Rgb }
const COLUMNAS: Col[] = [
  { h: 'Solicitud', v: r => r.request_number, bold: true, c: () => NAVY },
  { h: 'OT / Ref.', v: r => r.reference, bold: true },
  { h: 'Contenido', v: r => r.family, min: 16 },
  { h: 'Cliente / Proveedor', v: r => r.party, min: 32 },
  { h: 'Servicio', v: r => r.service },
  { h: 'Origen', v: r => r.origin, min: 20 },
  { h: 'Destino', v: r => direccionCorta(r.destination, r.district), min: 30 },
  { h: 'Distrito', v: r => r.district, min: 18 },
  { h: 'Atención', v: r => r.attention.replace(/^(\d{2}\/\d{2})\/\d{4}/, '$1').replace(',', '').replace(' · ', ' ') },
  { h: 'Ruta', v: r => r.scheduled ? r.route : 'Sin ruta', c: r => r.scheduled ? INK : AMBAR },
  { h: 'Salida', v: r => r.departure },
  { h: 'Unidad', v: r => r.plate },
  { h: 'Conductor', v: r => r.driver, min: 28 },
  { h: 'Estado', v: r => r.status, bold: true, c: r => tonoEstado(r.status) },
]

export async function programacionPdf(rows: ProgRow[], opts: { title?: string; note?: string; logo?: string | null } = {}): Promise<Blob> {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 8, ANCHO = W - 2 * M
  const TOP = M + 24, BOTTOM = H - M - 6
  const logo = opts.logo === undefined ? await logoDataUrl() : opts.logo
  const sorted = [...rows].sort((a, b) => a.day.localeCompare(b.day) || a.departure.localeCompare(b.departure) || a.request_number.localeCompare(b.request_number))
  const { from, to } = programacionRange(sorted)
  const generado = new Date().toLocaleString('es-PE', { timeZone: 'America/Lima', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
  const color = (c: Rgb, fn: 'setFillColor' | 'setDrawColor' | 'setTextColor') => doc[fn](c[0], c[1], c[2])
  const txt = (t: string | string[], x: number, y: number, o: { size?: number; bold?: boolean; c?: Rgb; align?: 'left' | 'right' | 'center' } = {}) => {
    doc.setFont('helvetica', o.bold ? 'bold' : 'normal'); doc.setFontSize(o.size ?? 8); color(o.c ?? INK, 'setTextColor')
    doc.text(t, x, y, { align: o.align ?? 'left', baseline: 'middle' })
  }
  const ancho = (t: string, size: number, bold = false) => { doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(size); return doc.getTextWidth(t) }
  // Contenido: solo ocupa columna si algún servicio lleva varios o falta confirmar
  const COLS = COLUMNAS.filter(c => c.h !== 'Contenido' || sorted.some(r => r.family))
  const limpio = (t: string) => t.replace(/\s+/g, ' ').trim() || '—'

  // ── Anchos: cada columna según su contenido; si no entra, letra más chica y luego se angostan las de texto largo ──
  const PAD = 1.1, valores = sorted.map(r => COLS.map(c => limpio(c.v(r))))
  let size = 7, ws: number[] = []
  for (; ; size -= 0.25) {
    ws = COLS.map((c, i) => Math.max(ancho(c.h.toUpperCase(), size - 0.8, true), ...valores.map(v => ancho(v[i], size, c.bold))) + 2 * PAD)
    const total = ws.reduce((a, b) => a + b, 0)
    if (total <= ANCHO) { ws = ws.map(w => w * ANCHO / total); break }
    if (size > 6) continue
    // Recorta primero la más ancha de las que admiten recorte
    for (let sobra = total - ANCHO; sobra > 0.01;) {
      const i = COLS.reduce((best, c, j) => c.min && ws[j] > c.min + 0.01 && (best < 0 || ws[j] > ws[best]) ? j : best, -1)
      if (i < 0) { const k = ANCHO / ws.reduce((a, b) => a + b, 0); ws = ws.map(w => w * k); break }
      const q = Math.min(sobra, 0.5, ws[i] - COLS[i].min!); ws[i] -= q; sobra -= q
    }
    break
  }
  const completos = new Map<string, string[]>()
  const cortar = (t: string, w: number, bold?: boolean) => {
    if (ancho(t, size, bold) <= w + 0.01) return t
    let s = t; while (s.length > 1 && ancho(s.trimEnd() + '...', size, bold) > w) s = s.slice(0, -1)
    return s.trimEnd() + '...'
  }

  let y = TOP
  const FILA = 5.4, CAB = 6
  const encabezado = () => {
    color(NAVY, 'setFillColor'); doc.rect(M, y, ANCHO, CAB, 'F')
    let x = M
    COLS.forEach((c, i) => { txt(c.h.toUpperCase(), x + PAD, y + CAB / 2, { size: size - 0.8, bold: true, c: [255, 255, 255] }); x += ws[i] })
    color(RED, 'setDrawColor'); doc.setLineWidth(0.4); doc.line(M, y + CAB, W - M, y + CAB)
    y += CAB
  }

  // ── Indicadores ──
  const conRuta = sorted.filter(r => r.scheduled).length, porProgramar = sorted.length - conRuta
  const distintos = (f: (r: ProgRow) => string) => new Set(sorted.map(f).filter(Boolean)).size
  const ind: [string, number, Rgb][] = [['Servicios', sorted.length, NAVY], ['Con ruta', conRuta, VERDE], ['Por programar', porProgramar, porProgramar ? AMBAR : MUTED],
    ['Rutas', distintos(r => r.route), NAVY], ['Clientes / proveedores', distintos(r => r.party), NAVY]]
  const gap = 2.5, iw = (ANCHO - gap * (ind.length - 1)) / ind.length
  ind.forEach(([label, value, c], i) => {
    const x = M + i * (iw + gap)
    color(ZEBRA, 'setFillColor'); color(LINE, 'setDrawColor'); doc.setLineWidth(0.2); doc.rect(x, y, iw, 12, 'FD')
    color(c, 'setFillColor'); doc.rect(x, y, iw, 1, 'F')
    txt(label.toUpperCase(), x + 2.5, y + 7, { size: 6.5, bold: true, c: MUTED })
    txt(String(value), x + iw - 2.5, y + 7, { size: 14, bold: true, c, align: 'right' })
  })
  y += 16
  if (opts.note) {
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8)
    const lines = doc.splitTextToSize(opts.note, ANCHO) as string[]
    txt(lines, M, y, { size: 8 }); y += lines.length * 3.6 + 2
  }

  // ── Tabla: una línea por servicio, agrupada por día ──
  encabezado()
  let dia = '', n = 0
  const banda = (day: string, sigue = false) => {
    const total = sorted.filter(x => x.day === day).length
    color(BAND, 'setFillColor'); doc.rect(M, y, ANCHO, FILA, 'F')
    txt(`${day ? `${cap(weekday(day))} ${dayLabel(day)}` : 'Sin fecha'} · ${total} servicio${total === 1 ? '' : 's'}${sigue ? ' (continúa)' : ''}`, M + PAD, y + FILA / 2, { size: 7.5, bold: true, c: NAVY })
    y += FILA; n = 0
  }
  sorted.forEach((r, k) => {
    const nuevo = k === 0 || r.day !== dia
    if (y + FILA * (nuevo ? 2 : 1) > BOTTOM) { doc.addPage(); y = TOP; encabezado(); if (!nuevo) banda(r.day, true) }
    if (nuevo) { dia = r.day; banda(r.day) }
    if (n++ % 2) { color(ZEBRA, 'setFillColor'); doc.rect(M, y, ANCHO, FILA, 'F') }
    let x = M
    COLS.forEach((c, i) => {
      const v = valores[k][i], t = cortar(v, ws[i] - 2 * PAD, c.bold)
      if (t !== v) { const k = `${c.h}: ${c.h === 'Destino' ? limpio(r.destination) : v}`; completos.set(k, [...(completos.get(k) ?? []), r.request_number]) }
      txt(t, x + PAD, y + FILA / 2, { size, bold: c.bold && v !== '—', c: v === '—' ? MUTED : c.c?.(r) ?? INK })
      x += ws[i]
    })
    y += FILA
    color(LINE, 'setDrawColor'); doc.setLineWidth(0.1); doc.line(M, y, W - M, y)
  })

  // ── Textos que no entraron en su columna ──
  if (completos.size) {
    y += 4
    if (y + 14 > BOTTOM) { doc.addPage(); y = TOP }
    const titulo = () => { txt('TEXTOS COMPLETOS', M, y + 2, { size: 8, bold: true, c: NAVY }); color(RED, 'setDrawColor'); doc.setLineWidth(0.5); doc.line(M, y + 4.6, M + 32, y + 4.6); y += 8 }
    titulo()
    for (const t of [...completos].sort(([a], [b]) => a.localeCompare(b)).map(([texto, solicitudes]) => `${texto} (${solicitudes.join(', ')})`)) {
      doc.setFont('helvetica', 'normal'); doc.setFontSize(6.5)
      const lines = doc.splitTextToSize(t, ANCHO) as string[], h = lines.length * 2.9 + 1
      if (y + h > BOTTOM) { doc.addPage(); y = TOP; titulo() }
      lines.forEach((l, i) => txt(l, M, y + i * 2.9, { size: 6.5 })); y += h
    }
  }

  // ── Membrete y pie en todas las páginas ──
  const paginas = doc.getNumberOfPages(), titulo = (opts.title || 'Programación de transporte').toUpperCase()
  const periodo = !from ? 'Servicios seleccionados' : from === to ? `${cap(weekday(from))} ${dayLabel(from)}` : `Del ${dayLabel(from)} al ${dayLabel(to)}`
  for (let i = 1; i <= paginas; i++) {
    doc.setPage(i)
    const lh = 16, lw = lh * 267 / 124
    if (logo) doc.addImage(logo, 'PNG', M, M, lw, lh, 'logo', 'FAST')
    else txt('JRM', M, M + lh / 2, { size: 16, bold: true, c: NAVY })
    txt(titulo, M + lw + 6, M + 5, { size: 14, bold: true, c: NAVY })
    txt(periodo, M + lw + 6, M + 12, { size: 9.5, bold: true, c: RED })
    txt('Transporte y Distribución', W - M, M + 4, { size: 7.5, align: 'right' })
    txt(`Servicios: ${sorted.length}`, W - M, M + 8.5, { size: 7.5, align: 'right' })
    txt(`Generado: ${generado}`, W - M, M + 13, { size: 7.5, c: MUTED, align: 'right' })
    color(NAVY, 'setFillColor'); doc.rect(M, M + lh + 2, ANCHO, 1.2, 'F')
    color(RED, 'setFillColor'); doc.rect(M, M + lh + 3.2, ANCHO, 0.6, 'F')
    color(LINE, 'setDrawColor'); doc.setLineWidth(0.2); doc.line(M, H - M - 3, W - M, H - M - 3)
    txt('Agrupado por fecha programada: salida de la ruta o, sin ruta, la atención solicitada. Atención: fecha y hora pedidas.' + (COLS.some(c => c.h === 'Contenido') ? ' Contenido: lo que se despacha de la OT (S subcontrato, E error, G garantía).' : '') + ' Horario de Lima.', M, H - M, { size: 6.5, c: MUTED })
    txt(`JRM TMS · Página ${i} de ${paginas}`, W - M, H - M, { size: 6.5, c: MUTED, align: 'right' })
  }
  return doc.output('blob')
}
