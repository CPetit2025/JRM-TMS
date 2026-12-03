import type ExcelJSType from 'exceljs'

// Liquidación de alquiler seco en Excel con la plantilla corporativa (logo, franja azul y línea roja), con las hojas del
// Excel de valorización que se llenaba a mano: «Liquidación» (supuestos y cálculo) y «BD <placa>» (una fila por servicio).
type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
export type LiqMeta = { plate: string; arrendador?: string | null; contrato?: string | null; estado?: string | null }

const NAVY = 'FF002855', RED = 'FFD71920', WHITE = 'FFFFFFFF', INK = 'FF0F172A', LINE = 'FFE2E8F0', SOFT = 'FFF1F5F9'
const MONEY = '"S/ "#,##0.00;-"S/ "#,##0.00;"—"', KM = '#,##0.##;-#,##0.##;"—"', ODO = '#,##0;-#,##0;""'
const solid = (argb: string) => ({ type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb } })
const hair = { style: 'thin' as const, color: { argb: LINE } }
const n = (v: unknown) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v))
const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Setiembre', 'Octubre', 'Noviembre', 'Diciembre']
const dmy = (iso: string) => String(iso).slice(0, 10).split('-').reverse().join('/')
export const FUENTE_KM: Record<string, string> = {
  VALORIZACION: 'Valorización del arrendador (registro de viajes del mes)',
  RUTA: 'Odómetro de inicio y cierre del checklist diario, repartido entre los servicios del día (sin odómetro: GPS de la app)',
  ODOMETRO: 'Lecturas de odómetro del periodo',
}

/** Columnas de la hoja BD del Excel de valorización (en el mismo orden) */
const BD: { h: string; w: number; v: (r: Row) => string | number | null; fmt?: string }[] = [
  { h: 'FECHA', w: 11, v: r => dmy(r.fecha) }, { h: 'MES', w: 10, v: r => MESES[Number(String(r.fecha).slice(5, 7)) - 1] || '' },
  { h: 'AÑO', w: 6, v: r => Number(String(r.fecha).slice(0, 4)) }, { h: 'Tipo de Operación', w: 26, v: r => r.tipo || '' },
  { h: 'G-R', w: 14, v: r => r.guia || '' }, { h: 'OT / OC', w: 16, v: r => r.ot_oc || '' },
  { h: 'Área Solicitante', w: 18, v: r => r.area || '' }, { h: 'CONDUCTOR', w: 26, v: r => r.conductor || '' },
  { h: 'LICENCIA', w: 11, v: r => r.licencia || '' }, { h: 'PLACA DE VEHICULO', w: 10, v: r => r.placa || '' },
  { h: 'TERCERO / PROPIO', w: 10, v: r => r.propiedad || '' }, { h: 'CLIENTES', w: 32, v: r => r.cliente || '' },
  { h: 'ZONA', w: 12, v: r => r.zona || '' }, { h: 'PARTIDA (KM) ODOMETRO', w: 11, v: r => n(r.odo_partida), fmt: ODO },
  { h: 'PUNTO DE ENTREGA', w: 18, v: r => r.destino || '' }, { h: 'ENTREGA (KM) ODOMETRO', w: 11, v: r => n(r.km_entrega), fmt: ODO },
  { h: 'KM RECORRIDO', w: 10, v: r => n(r.km), fmt: KM }, { h: 'KM LLEGADA A PLANTA', w: 11, v: r => n(r.odo_llegada), fmt: ODO },
  { h: 'KM TOTAL ENTREGA', w: 10, v: r => (n(r.km_entrega) != null && n(r.odo_partida) != null && Number(r.km_entrega) >= Number(r.odo_partida) ? Number(r.km_entrega) - Number(r.odo_partida) : null), fmt: KM },
  { h: 'COSTO FLETE', w: 11, v: r => n(r.costo_flete), fmt: MONEY }, { h: 'COSTOS ADICIONALES S/', w: 11, v: r => n(r.costos_adicionales), fmt: MONEY },
  { h: 'DETALLE COSTO', w: 18, v: r => r.detalle_costo || '' }, { h: 'COSTO TOTAL DE SERVICIO S/', w: 12, v: r => n(r.costo_total), fmt: MONEY },
  { h: 'OBSERVACIONES', w: 44, v: r => r.observaciones || '' },
]

export type Observacion = { tipo: string; fecha: string; detalle: string; accion: string; km?: number | null }
const kmTxt = (v: number) => `${v.toLocaleString('es-PE', { maximumFractionDigits: 2 })} km`
/** Observaciones a revisar antes de registrar la liquidación (preliquidación), desde las filas del cálculo */
export function observacionesLiquidacion(s: Row): Observacion[] {
  const v: Row[] = Array.isArray(s.viajes) ? s.viajes : [], out: Observacion[] = []
  const ruta = s.km_fuente === 'RUTA' // odómetro del checklist: solo en las rutas del sistema; el resto aplica también a la valorización importada
  const dias = [...new Set(v.map(x => String(x.fecha)))].sort()
  const dia = (f: string) => v.find(x => String(x.fecha) === f) as Row
  // Tramos del odómetro sin servicio: del cierre de un día al inicio del siguiente día con servicios
  if (ruta) dias.forEach((f, i) => {
    const a = dia(f), b = i + 1 < dias.length ? dia(dias[i + 1]) : null
    if (b && a.km_fuente === 'ODOMETRO' && a.odo_llegada != null && b.odo_partida != null && Number(b.odo_partida) > Number(a.odo_llegada))
      out.push({ tipo: 'Km sin servicio registrado', fecha: `${dmy(f)} → ${dmy(dias[i + 1])}`, km: Number(b.odo_partida) - Number(a.odo_llegada),
        detalle: `Cierre ${Number(a.odo_llegada).toLocaleString('es-PE')} → inicio siguiente ${Number(b.odo_partida).toLocaleString('es-PE')}: ${kmTxt(Number(b.odo_partida) - Number(a.odo_llegada))} no se cobran`,
        accion: 'Confirmar con el arrendador o el conductor el uso de la unidad en ese tramo' })
  })
  if (ruta && Number(s.km_fuera_de_ruta) > 0 && !out.length) out.push({ tipo: 'Km sin servicio registrado', fecha: 'Periodo', km: Number(s.km_fuera_de_ruta),
    detalle: `Control ${kmTxt(Number(s.km_odometro ?? s.km_gps))} vs. ${kmTxt(Number(s.km_used))} liquidados`, accion: 'Revisar con el arrendador' })
  if (ruta) dias.filter(f => dia(f).km_fuente === 'ODOMETRO_INFERIDO').forEach(f => out.push({ tipo: 'Cierre inferido', fecha: dmy(f), km: Number(dia(f).km_dia),
    detalle: `Sin odómetro de cierre: se usó el inicio siguiente (${Number(dia(f).odo_partida).toLocaleString('es-PE')} → ${Number(dia(f).odo_llegada).toLocaleString('es-PE')})`,
    accion: 'Validar el km del día; el conductor debe registrar el cierre en el checklist' }))
  if (ruta) dias.filter(f => dia(f).km_fuente === 'GPS_APP').forEach(f => out.push({ tipo: 'Km por GPS', fecha: dmy(f), km: Number(dia(f).km_dia),
    detalle: 'Sin odómetro del día: se usó el GPS de la app (puede quedar corto)', accion: 'Registrar el odómetro del día o validar el GPS' }))
  v.filter(x => x.km == null).forEach(x => out.push({ tipo: 'Sin km', fecha: dmy(x.fecha), detalle: `${x.viaje ? `Viaje ${x.viaje}` : x.ref || x.tipo || 'Servicio'} · ${x.cliente || ''} sin km`,
    accion: ruta ? 'Registrar el odómetro de inicio y cierre del día' : 'Completar el km en la valorización' }))
  v.filter(x => !x.guia).forEach(x => out.push({ tipo: 'Sin guía', fecha: dmy(x.fecha), detalle: `Viaje ${x.viaje || x.ref} · ${x.tipo || ''} · ${x.cliente || ''}`, accion: 'Adjuntar la guía de remisión en la conformidad' }))
  v.filter(x => !x.ot_oc && x.tipo !== 'TRASLADO INTERNO DE JRM').forEach(x => out.push({ tipo: 'Sin OT/OC', fecha: dmy(x.fecha), detalle: `Viaje ${x.viaje || x.ref} · ${x.cliente || ''}`, accion: 'Completar la OT u OC en la solicitud' }))
  if (v.length && s.period_start && s.period_end) {
    const sin: string[] = []
    for (let d = new Date(`${String(s.period_start).slice(0, 10)}T12:00:00`); d <= new Date(`${String(s.period_end).slice(0, 10)}T12:00:00`); d.setDate(d.getDate() + 1)) {
      const iso = d.toISOString().slice(0, 10); if (!dias.includes(iso) && d.getDay() !== 0) sin.push(dmy(iso).slice(0, 5))
    }
    if (sin.length) out.push({ tipo: 'Días sin operación', fecha: sin.join(', '), detalle: `${sin.length} días hábiles sin servicios; el alquiler mensual se cobra completo (base ${s.dias_base ?? 26} días)`,
      accion: 'Confirmar si la unidad estuvo disponible; si estuvo fuera de servicio, registrar la OT para el descuento' })
  }
  return out
}

export async function buildLiquidacionWorkbook(ExcelJS: typeof ExcelJSType, s: Row, meta: LiqMeta, logo?: Uint8Array) {
  const wb = new ExcelJS.Workbook(); wb.creator = 'JRM TMS'; wb.created = new Date()
  const logoId = logo ? wb.addImage({ buffer: logo.buffer as ArrayBuffer, extension: 'png' }) : null
  const mes = MESES[Number(String(s.period_start).slice(5, 7)) - 1] || ''
  const periodo = `${mes.toUpperCase()} ${String(s.period_start).slice(0, 4)}`
  const viajes: Row[] = (Array.isArray(s.viajes) ? s.viajes : []).map(v => ({ placa: meta.plate, ...v }))
  const doc = meta.estado === 'APROBADA' ? 'LIQUIDACIÓN' : 'PRELIQUIDACIÓN'

  const sheet = (name: string, ncol: number, titulo: string, landscape: boolean) => {
    const ws = wb.addWorksheet(name, { views: [{ showGridLines: false }] })
    ws.pageSetup = { orientation: landscape ? 'landscape' : 'portrait', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true,
      margins: { left: 0.3, right: 0.3, top: 0.45, bottom: 0.5, header: 0.2, footer: 0.25 } } as unknown as Partial<ExcelJSType.PageSetup>
    ws.headerFooter = { oddFooter: `&L&8JRM · Liquidación de alquiler ${meta.plate} ${periodo}&C&8Página &P de &N&R&8Generado ${new Date().toLocaleString('es-PE', { timeZone: 'America/Lima' })}` }
    for (let r = 1; r <= 3; r++) ws.getRow(r).height = 22
    ws.mergeCells(1, 1, 3, 2)
    if (logoId !== null) ws.addImage(logoId, { tl: { col: 0.15, row: 0.2 }, ext: { width: 150, height: 70 }, editAs: 'oneCell' })
    ws.mergeCells(1, 3, 2, ncol); ws.mergeCells(3, 3, 3, ncol)
    const t = ws.getCell(1, 3); t.value = titulo; t.font = { size: 18, bold: true, color: { argb: NAVY } }; t.alignment = { vertical: 'middle' }
    const sub = ws.getCell(3, 3)
    sub.value = [`Unidad ${meta.plate}`, meta.arrendador, meta.contrato && `Contrato ${meta.contrato}`, `Periodo ${dmy(s.period_start)} al ${dmy(s.period_end)}`, meta.estado].filter(Boolean).join(' · ')
    sub.font = { size: 11, bold: true, color: { argb: RED } }; sub.alignment = { vertical: 'middle' }
    ws.getRow(4).height = 5; ws.getRow(5).height = 3
    for (let c = 1; c <= ncol; c++) { ws.getCell(4, c).fill = solid(NAVY); ws.getCell(5, c).fill = solid(RED) }
    return ws
  }
  const head = (ws: ExcelJSType.Worksheet, r: number, cols: string[]) => {
    ws.getRow(r).height = 30
    cols.forEach((h, i) => {
      const c = ws.getCell(r, i + 1); c.value = h; c.font = { size: 9, bold: true, color: { argb: WHITE } }; c.fill = solid(NAVY)
      c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }; c.border = { top: hair, bottom: hair, left: hair, right: hair }
    })
  }
  const line = (ws: ExcelJSType.Worksheet, r: number, vals: (string | number | null)[], fmts: (string | undefined)[] = [], bold = false, fill?: string) => {
    vals.forEach((v, i) => {
      const c = ws.getCell(r, i + 1); c.value = v; if (fmts[i]) c.numFmt = fmts[i] as string
      c.font = { size: 9, bold, color: { argb: fill === NAVY ? WHITE : INK } }; if (fill) c.fill = solid(fill)
      c.alignment = { vertical: 'middle', wrapText: typeof v === 'string', horizontal: typeof v === 'number' ? 'right' : 'left' }; c.border = { bottom: hair }
    })
  }
  const section = (ws: ExcelJSType.Worksheet, r: number, text: string, ncol: number) => {
    ws.mergeCells(r, 1, r, ncol); const c = ws.getCell(r, 1); c.value = text; c.font = { size: 11, bold: true, color: { argb: NAVY } }
    c.border = { bottom: { style: 'medium', color: { argb: NAVY } } }; ws.getRow(r).height = 20
  }

  // ---- Hoja «Liquidación» ----
  const w1 = sheet('Liquidación', 4, `${doc} DE ALQUILER · ${periodo}`, false)
  ;[30, 44, 16, 30].forEach((w, i) => { w1.getColumn(i + 1).width = w })
  const incl = n(s.included_km), rate = n(s.excess_km_rate)
  let r = 7
  section(w1, r++, 'SUPUESTOS DE CÁLCULO', 4); head(w1, r++, ['Concepto', 'Observación', 'Valor', ''])
  const sup: [string, string, number | string | null, string?][] = [
    ['Alquiler mensual (maquinaria seca)', 'Valor pactado sin IGV', n(s.rate_amount), MONEY],
    ['Días considerados para liquidar', 'Según acuerdo contractual (costo diario = alquiler ÷ días)', n(s.dias_base) ?? s.days],
    ['Km recorridos por mes', 'Superado, se cobra el km adicional', incl, KM],
    ['Precio del km adicional', 'Precio del km incluido + S/ 1,00', rate, '"S/ "0.0000'],
    ['Garantía', 'Según acuerdo contractual', n(s.garantia), MONEY],
  ]
  sup.forEach(([k, o, v, f]) => line(w1, r++, [k, o, v], [undefined, undefined, f]))
  r++
  section(w1, r++, 'DETALLE DEL CÁLCULO', 4); head(w1, r++, ['Concepto', 'Fórmula aplicada', 'Importe / valor', ''])
  const det: [string, string, number | null, string?][] = [
    ['Alquiler del periodo sin IGV', `${s.days} días del periodo`, n(s.base_amount), MONEY],
    ['Km recorridos en el mes', FUENTE_KM[s.km_fuente] || 'Lecturas de odómetro', n(s.km_used), KM],
    ['Km adicionales', incl != null ? `Km recorridos − ${incl.toLocaleString('es-PE')} km incluidos` : 'Sin km incluidos pactados', n(s.excess_km), KM],
    ['Costo diario sin IGV', `Alquiler ÷ ${s.dias_base ?? s.days} días`, n(s.costo_diario), MONEY],
    ['Días con operación', `${viajes.length} servicios registrados`, n(s.dias_laborados)],
    ['Costo km adicionales', rate != null ? `Km adicional × S/ ${rate.toLocaleString('es-PE', { minimumFractionDigits: 4 })}` : '—', n(s.excess_km_amount), MONEY],
  ]
  if (Number(s.downtime_discount)) det.push(['Descuento por indisponibilidad', `${s.downtime_days} días × costo diario`, -Number(s.downtime_discount), MONEY])
  if (Number(s.other_discounts)) det.push(['Otros descuentos', 'Según sustento', -Number(s.other_discounts), MONEY])
  if (Number(s.penalties)) det.push(['Penalidades', 'Según contrato', Number(s.penalties), MONEY])
  if (Number(s.consumptions)) det.push(['Consumos', 'Según sustento', Number(s.consumptions), MONEY])
  if (Number(s.additional_costs)) det.push(['Costos adicionales', 'Según sustento', Number(s.additional_costs), MONEY])
  det.forEach(([k, f, v, fm]) => line(w1, r++, [k, f, v], [undefined, undefined, fm]))
  line(w1, r++, ['Subtotal', 'Valor de venta', n(s.subtotal)], [undefined, undefined, MONEY], true, SOFT)
  line(w1, r++, ['IGV', '18 % del subtotal', n(s.tax)], [undefined, undefined, MONEY])
  line(w1, r++, ['MONTO TOTAL A PAGAR', '', n(s.total)], [undefined, undefined, MONEY], true, NAVY)
  r++
  section(w1, r++, 'SUSTENTO DEL RECORRIDO', 4)
  const control = s.km_gps != null ? n(s.km_gps) : n(s.km_odometro)
  const sust: [string, string][] = [
    ['Fuente de los km', FUENTE_KM[s.km_fuente] || s.km_fuente || '—'],
    ['Servicios', `${viajes.length} en ${s.dias_laborados ?? 0} días${Number(s.viajes_sin_km) ? ` · ${s.viajes_sin_km} sin km` : ''}`],
  ]
  if (control != null && s.km_fuente !== 'ODOMETRO') sust.push([`Control ${s.km_gps != null ? 'GPS del arrendador' : 'odómetro del periodo'}`,
    `${control.toLocaleString('es-PE')} km registrados · ${Number(s.km_used).toLocaleString('es-PE')} km liquidados${Number(s.km_fuera_de_ruta) > 0 ? ` · ${Number(s.km_fuera_de_ruta).toLocaleString('es-PE')} km sin servicio registrado (no se cobran)` : ''}`])
  sust.push(['Nota', 'Los fletes facturados al cliente no forman parte del alquiler. Los costos de la hoja BD son informativos.'])
  sust.forEach(([k, v]) => { w1.mergeCells(r, 2, r, 4); line(w1, r, [k, v]); w1.getRow(r).height = 28; r++ })

  // ---- Hoja «Observaciones» (lo que hay que revisar antes de registrar o aprobar) ----
  const obs = observacionesLiquidacion(s)
  const w3 = sheet('Observaciones', 6, `OBSERVACIONES A REVISAR · ${meta.plate} · ${periodo}`, true)
  ;[5, 24, 22, 12, 60, 52].forEach((w, i) => { w3.getColumn(i + 1).width = w })
  head(w3, 7, ['#', 'Observación', 'Fecha', 'Km', 'Detalle', 'Acción para resolver'])
  obs.forEach((o, i) => { line(w3, 8 + i, [i + 1, o.tipo, o.fecha, o.km ?? null, o.detalle, o.accion], [undefined, undefined, undefined, KM]); w3.getRow(8 + i).height = 30 })
  if (!obs.length) line(w3, 8, [null, 'Sin observaciones'])

  // ---- Hoja «BD <placa>» ----
  const w2 = sheet(`BD ${meta.plate}`.slice(0, 31), BD.length, `BASE DE SERVICIOS · ${meta.plate} · ${periodo}`, true)
  BD.forEach((c, i) => { w2.getColumn(i + 1).width = c.w })
  head(w2, 7, BD.map(c => c.h)); w2.views = [{ state: 'frozen', ySplit: 7, showGridLines: false }]
  w2.autoFilter = { from: { row: 7, column: 1 }, to: { row: 7, column: BD.length } }
  viajes.forEach((v, i) => line(w2, 8 + i, BD.map(c => c.v(v)), BD.map(c => c.fmt)))
  const tot = 8 + viajes.length, iKm = BD.findIndex(c => c.h === 'KM RECORRIDO')
  line(w2, tot, BD.map((_, i) => (i === 0 ? `TOTAL · ${viajes.length} servicios` : i === iKm ? n(s.km_used) : null)), BD.map(c => c.fmt), true, NAVY)
  return wb
}

export async function descargarLiquidacionExcel(s: Row, meta: LiqMeta) {
  const ExcelJS = (await import('exceljs')).default
  const logo = await fetch('/logo-jrm-sia.png').then(r => (r.ok ? r.arrayBuffer() : null)).then(b => (b ? new Uint8Array(b) : undefined), () => undefined)
  const wb = await buildLiquidacionWorkbook(ExcelJS, s, meta, logo)
  const url = URL.createObjectURL(new Blob([await wb.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
  const a = document.createElement('a'); a.href = url; a.download = `${meta.estado === 'APROBADA' ? 'Liquidacion' : 'Preliquidacion'}_alquiler_${meta.plate}_${String(s.period_start).slice(0, 7)}.xlsx`; a.click(); URL.revokeObjectURL(url)
}
