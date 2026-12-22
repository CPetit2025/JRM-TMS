// Reporte de servicios ejecutados: una fila por solicitud dentro de cada viaje que salió (función
// servicios_ejecutados_report, parche on-prem onprem/parches/servicios-ejecutados.sql). Filtros, resumen y Excel.
import { descargarReporteCorporativo, type ColumnaReporte, type ReporteCorporativo, type ValorCelda } from '@/lib/excel/reporte-corporativo'

export type Modalidad = 'PROPIA' | 'TERCERO' | 'EXTERNO'
export type EstadoCosto = 'FINAL' | 'PROGRAMADO' | 'REFERENCIAL' | 'SIN_COSTO'
export type ServicioRow = {
  fecha: string; viaje: string | number; estado_viaje: string; modalidad: Modalidad
  transportista: string; transportista_ruc: string | null; placa: string | null; conductor: string | null
  cliente: string | null; cliente_ruc: string | null; ot: string | null; ref_tipo: string | null; ref_numero: string | null
  solicitud: string | null; tipo_servicio: string | null; area: string | null; peso_kg: number | null
  /** Costo: flete programado (o final si el cierre económico está cerrado) de la solicitud */
  costo: number | null
  /** Lo que da el Tarifario de Transporte para la placa y paradas del viaje, repartido como el costo (null: sin tarifa o no aplica) */
  tarifa?: number | null
  /** Flota propia: tarifa estimada de la solicitud al crearla (sin placa); solo dato */
  referencial?: number | null
  /** Tarifa del servicio a su propio destino; con reparto_tarifario, el costo y el tarifario de la ruta se repartieron según ella */
  tarifa_destino?: number | null; reparto_tarifario?: boolean
  /** Tercero que se rige por el Tarifario de Transporte (RODTOBER) */
  rige_tarifario?: boolean
  /** Falso flete (costo adicional, aparte del flete): aprobado y por aprobar */
  falso_flete?: number | null; falso_flete_pendiente?: number | null
  /** Servicio que no se ejecutó (ruta suspendida): figura solo por su falso flete y no cuenta como servicio ni viaje */
  suspendido?: boolean
  estado_costo: EstadoCosto; costo_prorrateado: boolean; cierre_economico: string; sin_evidencia: boolean
}

export type Filtros = {
  modalidad: '' | Modalidad; transportista: string; placa: string; conductor: string; cliente: string; ot: string
  refTipo: '' | 'OC' | 'OS' | 'RQ' | 'SIN'; refNumero: string; tipoServicio: string; estadoCosto: '' | EstadoCosto
  conFalsoFlete: boolean; terminados: boolean; ocultarSinEvidencia: boolean; buscar: string
}
export const FILTROS_VACIOS: Filtros = {
  modalidad: '', transportista: '', placa: '', conductor: '', cliente: '', ot: '', refTipo: '', refNumero: '', tipoServicio: '',
  estadoCosto: '', conFalsoFlete: false, terminados: false, ocultarSinEvidencia: false, buscar: '',
}

export const MODALIDAD: Record<Modalidad, string> = { PROPIA: 'Flota propia', TERCERO: 'Tercero', EXTERNO: 'Recojo por el cliente' }
export const ESTADO_COSTO: Record<EstadoCosto, string> = { FINAL: 'Final', PROGRAMADO: 'Programado', REFERENCIAL: 'Referencial (tarifa)', SIN_COSTO: 'Sin costo' }
/** Viajes aún en ruta: salieron pero no terminaron (src/lib/dispatch-status.ts) */
const EN_CURSO = new Set(['EN_CURSO', 'EN RUTA', 'ESPERANDO_AUTORIZACION', 'RETORNO'])
export const enCurso = (r: ServicioRow) => EN_CURSO.has(r.estado_viaje)

const norm = (v: string | null | undefined) => (v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim()
const tiene = (v: string | null | undefined, q: string) => !q || norm(v).includes(norm(q))
export const referencia = (r: ServicioRow) => r.ref_tipo && r.ref_numero ? `${r.ref_tipo} ${r.ref_numero}` : r.ref_numero || ''

export const tieneFalsoFlete = (r: ServicioRow) => r.falso_flete != null || r.falso_flete_pendiente != null

export function filtrar(rows: ServicioRow[], f: Filtros) {
  const placa = f.placa.replace(/\s/g, '')
  return rows.filter(r =>
    (!f.modalidad || r.modalidad === f.modalidad) && (!f.transportista || r.transportista === f.transportista)
    && (!placa || norm(r.placa).replace(/\s/g, '').includes(norm(placa))) && tiene(r.conductor, f.conductor)
    && (tiene(r.cliente, f.cliente) || tiene(r.cliente_ruc, f.cliente)) && tiene(r.ot, f.ot)
    && (!f.refTipo || (f.refTipo === 'SIN' ? !r.ref_tipo : r.ref_tipo === f.refTipo)) && tiene(r.ref_numero, f.refNumero)
    && (!f.tipoServicio || r.tipo_servicio === f.tipoServicio) && (!f.estadoCosto || r.estado_costo === f.estadoCosto)
    && (!f.conFalsoFlete || tieneFalsoFlete(r)) && (!f.terminados || !enCurso(r)) && (!f.ocultarSinEvidencia || !r.sin_evidencia)
    && (!f.buscar || [r.viaje, r.solicitud, r.transportista, r.transportista_ruc, r.placa, r.conductor, r.cliente, r.cliente_ruc, r.ot, referencia(r), r.area]
      .some(v => tiene(v == null ? '' : String(v), f.buscar))))
}

/** Texto de los filtros activos (pantalla y Excel) */
export function describirFiltros(f: Filtros) {
  return [f.modalidad && MODALIDAD[f.modalidad], f.transportista && `transportista ${f.transportista}`, f.placa && `placa ${f.placa}`,
    f.conductor && `conductor ${f.conductor}`, f.cliente && `cliente ${f.cliente}`, f.ot && `OT ${f.ot}`,
    f.refTipo && (f.refTipo === 'SIN' ? 'sin OC/OS/RQ' : `con ${f.refTipo}`), f.refNumero && `referencia ${f.refNumero}`,
    f.tipoServicio && f.tipoServicio.toLowerCase(), f.estadoCosto && `costo ${ESTADO_COSTO[f.estadoCosto].toLowerCase()}`,
    f.conFalsoFlete && 'solo con falso flete', f.terminados && 'solo viajes terminados', f.ocultarSinEvidencia && 'sin los viajes sin evidencia', f.buscar && `«${f.buscar}»`].filter(Boolean) as string[]
}

/** Tercero que no se rige por el Tarifario de Transporte (todos salvo RODTOBER): se muestra su flete pactado */
export const esPactado = (r: ServicioRow) => r.modalidad === 'TERCERO' && !r.rige_tarifario
/** Monto del reporte: la tarifa del Tarifario de Transporte; el flete pactado si es un tercero fuera del tarifario; null si falta tarifa */
export const tarifario = (r: ServicioRow) => r.tarifa ?? (esPactado(r) ? r.costo : null)
const sinTarifa = (r: ServicioRow) => !r.suspendido && r.modalidad !== 'EXTERNO' && tarifario(r) == null
const suma = (rows: ServicioRow[]) => Math.round(rows.reduce((s, r) => s + (tarifario(r) ?? 0), 0) * 100) / 100
const sumaFalso = (rows: ServicioRow[]) => Math.round(rows.reduce((s, r) => s + (r.falso_flete ?? 0), 0) * 100) / 100
const sumaFalsoPendiente = (rows: ServicioRow[]) => Math.round(rows.reduce((s, r) => s + (r.falso_flete_pendiente ?? 0), 0) * 100) / 100
const viajes = (rows: ServicioRow[]) => new Set(rows.map(r => String(r.viaje))).size

export function resumen(todas: ServicioRow[]) {
  const rows = todas.filter(r => !r.suspendido)
  const por = (m: Modalidad) => rows.filter(r => r.modalidad === m)
  const propia = por('PROPIA'), tercero = por('TERCERO'), externo = por('EXTERNO')
  return {
    servicios: rows.length, viajes: viajes(rows),
    propia: { viajes: viajes(propia), servicios: propia.length, tarifa: suma(propia), sinTarifa: propia.filter(sinTarifa).length },
    tercero: { viajes: viajes(tercero), servicios: tercero.length, tarifa: suma(tercero), pactado: suma(tercero.filter(esPactado)),
      sinTarifa: tercero.filter(sinTarifa).length },
    sinTarifa: rows.filter(sinTarifa).length,
    externo: { viajes: viajes(externo), servicios: externo.length },
    sinEvidencia: viajes(rows.filter(r => r.sin_evidencia)), prorrateados: rows.filter(r => r.costo_prorrateado).length,
    falso: { total: sumaFalso(todas), pendiente: sumaFalsoPendiente(todas), servicios: todas.filter(tieneFalsoFlete).length },
  }
}

export type SubtotalTransportista = { transportista: string; ruc: string | null; modalidad: Modalidad; viajes: number; servicios: number; tarifa: number; sinTarifa: number; falsoFlete: number }
/** Subtotales por transportista («empresa»), de mayor a menor tarifario */
export function porTransportista(rows: ServicioRow[]): SubtotalTransportista[] {
  const g = new Map<string, ServicioRow[]>()
  rows.forEach(r => { const k = `${r.modalidad}|${r.transportista}`; g.set(k, [...(g.get(k) ?? []), r]) })
  return [...g.values()].map(todas => ({ rs: todas.filter(r => !r.suspendido), todas })).map(({ rs, todas }) => ({ transportista: todas[0].transportista, ruc: todas[0].transportista_ruc, modalidad: todas[0].modalidad,
    viajes: viajes(rs), servicios: rs.length, tarifa: suma(rs), sinTarifa: rs.filter(sinTarifa).length, falsoFlete: sumaFalso(todas) }))
    .sort((a, b) => b.tarifa - a.tarifa || b.servicios - a.servicios)
}

export const soles = (v: number | null) => v == null ? '—' : `S/ ${v.toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
export const fechaPe = (v: string) => v.split('-').reverse().join('/')

/** Columnas del Excel: el único monto es el Tarifario (pactado para terceros fuera del tarifario) */
const COLUMNAS: [ColumnaReporte, (r: ServicioRow) => ValorCelda][] = [
  [{ titulo: 'Fecha del servicio', ancho: 11, formato: 'fecha' }, r => r.fecha],
  [{ titulo: 'Viaje', ancho: 9, formato: 'codigo' }, r => String(r.viaje)],
  [{ titulo: 'Modalidad', ancho: 13, formato: 'texto' }, r => MODALIDAD[r.modalidad]],
  [{ titulo: 'Transportista (empresa)', ancho: 30, formato: 'texto' }, r => r.transportista],
  [{ titulo: 'RUC transportista', ancho: 13, formato: 'texto' }, r => r.transportista_ruc],
  [{ titulo: 'Placa', ancho: 10, formato: 'texto' }, r => r.placa],
  [{ titulo: 'Conductor', ancho: 28, formato: 'texto' }, r => r.conductor],
  [{ titulo: 'Cliente', ancho: 30, formato: 'texto' }, r => r.cliente],
  [{ titulo: 'RUC cliente', ancho: 13, formato: 'texto' }, r => r.cliente_ruc],
  [{ titulo: 'OT', ancho: 9, formato: 'codigo' }, r => r.ot],
  [{ titulo: 'Tipo ref.', ancho: 8, formato: 'texto' }, r => r.ref_tipo],
  [{ titulo: 'N° OC / OS / RQ', ancho: 14, formato: 'texto' }, r => r.ref_numero],
  [{ titulo: 'Solicitud', ancho: 11, formato: 'texto' }, r => r.solicitud],
  [{ titulo: 'Tipo de servicio', ancho: 11, formato: 'texto' }, r => r.tipo_servicio],
  [{ titulo: 'Tarifario S/ (sin IGV)', ancho: 14, formato: 'moneda', total: true }, r => tarifario(r)],
  [{ titulo: 'Falso flete S/ (sin IGV)', ancho: 13, formato: 'moneda', total: true }, r => r.falso_flete ?? null],
  [{ titulo: 'Falso flete por aprobar S/', ancho: 13, formato: 'moneda', total: true }, r => r.falso_flete_pendiente ?? null],
  [{ titulo: 'Origen del monto', ancho: 12, formato: 'texto' }, r => r.suspendido || r.modalidad === 'EXTERNO' ? null : esPactado(r) ? 'Pactado' : r.tarifa == null ? 'Sin tarifa' : 'Tarifario'],
  [{ titulo: 'Estado del costo', ancho: 13, formato: 'texto' }, r => ESTADO_COSTO[r.estado_costo]],
  [{ titulo: 'Cierre económico', ancho: 12, formato: 'texto' }, r => r.cierre_economico === 'SIN_CIERRE' ? 'Sin cierre' : r.cierre_economico],
  [{ titulo: 'Estado del viaje', ancho: 15, formato: 'texto' }, r => (r.suspendido ? 'SUSPENDIDO' : r.estado_viaje) + (r.sin_evidencia ? ' · sin evidencia' : '')],
]

/** Contenido del Excel (separado de la descarga para poder probarlo sin navegador) */
export function reporteExcel(rows: ServicioRow[], meta: { desde: string; hasta: string; filtros: string[] }): ReporteCorporativo {
  const s = resumen(rows)
  return {
    titulo: 'Servicios ejecutados', subtitulo: `Flota propia y terceros · ${fechaPe(meta.desde)} al ${fechaPe(meta.hasta)}`,
    hoja: 'Servicios ejecutados', archivo: `servicios-ejecutados_${meta.desde}_${meta.hasta}`, corte: null, filtros: meta.filtros,
    indicadores: [
      { etiqueta: 'Servicios', valor: s.servicios.toLocaleString('en-US'), detalle: `${s.viajes} viajes` },
      { etiqueta: 'Flota propia', valor: soles(s.propia.tarifa), detalle: `tarifario · ${s.propia.viajes} viajes`, tono: 'verde' },
      { etiqueta: 'Terceros', valor: soles(s.tercero.tarifa), detalle: `${s.tercero.viajes} viajes · de ello pactado ${soles(s.tercero.pactado)}`, tono: 'rojo' },
      { etiqueta: 'Sin tarifa', valor: s.sinTarifa.toLocaleString('en-US'), detalle: 'servicios sin tarifa para su placa y destino', tono: 'ambar' },
      { etiqueta: 'Falso flete', valor: soles(s.falso.total), detalle: `aprobado · por aprobar ${soles(s.falso.pendiente)}`, tono: 'rojo' },
      { etiqueta: 'Recojo por el cliente', valor: s.externo.viajes.toLocaleString('en-US'), detalle: 'viajes sin costo', tono: 'gris' },
    ],
    columnas: COLUMNAS.map(([c]) => c), filas: rows.map(r => COLUMNAS.map(([, v]) => v(r))),
    nota: 'Una fila por solicitud dentro de cada viaje que salió (no programado ni cancelado); fecha del servicio = salida del viaje en hora de Lima. '
      + 'Montos en soles sin IGV. «Tarifario»: la tarifa del Tarifario de Transporte para la placa y el destino de cada servicio (cada cliente en '
      + 'un distrito paga su tarifa; servicios del mismo cliente al mismo distrito se la dividen). Terceros que no se rigen por el tarifario (todos '
      + 'salvo RODTOBER): su flete pactado («Pactado»). «Sin tarifa»: falta la tarifa para esa placa y destino. «Sin evidencia»: viaje sin salida '
      + 'registrada, guía ni conformidad. «Falso flete»: costo adicional, aparte del tarifario; se suma recién aprobado. «SUSPENDIDO»: servicio que no se '
      + 'ejecutó y figura solo por su falso flete; no cuenta como servicio ni viaje.',
    pie: 'JRM TMS · Servicios ejecutados',
  }
}

export const exportarExcel = (rows: ServicioRow[], meta: { desde: string; hasta: string; filtros: string[] }) => descargarReporteCorporativo(reporteExcel(rows, meta))
