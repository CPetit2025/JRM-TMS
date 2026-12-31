// Utilidades de la pantalla «Guías y retorno» (/despacho/guias): formatos, llamadas a las funciones de la base,
// carga del cargo de retorno a Storage y exportación rápida a Excel. El contrato está en guias-types.ts y en
// docs/onprem/guias-documentarias.md (no se cambia aquí).
import type { SupabaseClient } from '@supabase/supabase-js'
import { avisarGuiasOcupadas, type GuiaOcupada } from '@/components/documentario/GuiaDuplicada'
import { DOCS_BUCKET, errorMessage } from '@/lib/caja'
import { descargarReporteCorporativo, type ColumnaReporte, type ValorCelda } from '@/lib/excel/reporte-corporativo'
import {
  INCIDENCIA_LABEL, MODALIDAD_LABEL, RETORNO_DIAS_LIMITE, RETORNO_LABEL,
  type EvidenciaEstado, type GuiaDoc, type GuiaDocEditable, type GuiaExterna, type GuiasListado, type RetornoFuente, type ServicioDocEstado, type GuiaIncidencia, type GuiaOrigen, type GuiasFiltros, type GuiasResumen, type IncidenciaTipo,
} from '@/lib/documentario/guias-types'
import type { StatusTone } from '@/components/ui/status-badge'

// ---- Fechas (hora de Lima) ----
export const limaHoy = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d)
export const inicioMes = () => `${limaHoy().slice(0, 8)}01`
export const haceDias = (n: number) => limaHoy(new Date(Date.now() - n * 864e5))
/** «2026-12-07» → «07/12/2026» */
export const fechaPe = (v: string | null | undefined) => v ? v.slice(0, 10).split('-').reverse().join('/') : '—'
export const fechaHoraPe = (v: string | null | undefined) => v ? new Date(v).toLocaleString('es-PE', { timeZone: 'America/Lima', dateStyle: 'short', timeStyle: 'short' }) : '—'

// ---- Números ----
export const tn = (kg: number | null | undefined) => kg == null ? null : Math.round(kg / 10) / 100
export const fmtTn = (v: number | null | undefined, dec = 2) => v == null ? '—' : v.toLocaleString('es-PE', { minimumFractionDigits: dec, maximumFractionDigits: dec })
export const fmtEntero = (v: number | null | undefined) => v == null ? '—' : v.toLocaleString('es-PE')

// ---- Clave de la guía: misma regla que public.guia_doc_key (mayúsculas, sin espacios, número sin ceros a la izquierda) ----
export function guiaKey(texto: string) {
  const limpio = texto.toUpperCase().replace(/\s+/g, '')
  const m = /^([A-Z0-9]+)-0*(\d+)$/.exec(limpio)
  return m ? `${m[1]}-${m[2]}` : limpio
}
export const tipoDeGuia = (texto: string): 'GR' | 'ND' => /^ND/i.test(texto.trim()) ? 'ND' : 'GR'

// ---- Etiquetas y tonos ----
export const ORIGEN_LABEL: Record<GuiaOrigen, string> = { ERP: 'ERP', TMS: 'TMS', EXCEL: 'Excel', MANUAL: 'Manual' }
export const ORIGEN_TONO: Record<GuiaOrigen, string> = {
  ERP: 'bg-[#E3ECF5] text-[#1F4A73]', TMS: 'bg-[#ECE9F5] text-[#4A3F80]', EXCEL: 'bg-[#E4EFE2] text-[#2D5229]', MANUAL: 'bg-[#EFECE8] text-[#45413D]',
}
// CONDUCTOR ya no se produce (la foto del conductor es evidencia, no retorno); se conserva para el historial
export const RETORNO_FUENTE_LABEL: Record<RetornoFuente, string> = { CONDUCTOR: 'Conductor (histórico)', ASISTENTE: 'Asistente', EXCEL: 'Excel histórico', AUTO: 'Automático' }
export const vencida = (g: Pick<GuiaDoc, 'retorno_estado' | 'dias_sin_retorno'>) =>
  g.retorno_estado === 'PENDIENTE' && (g.dias_sin_retorno ?? 0) > RETORNO_DIAS_LIMITE
export function retornoChip(g: Pick<GuiaDoc, 'retorno_estado' | 'dias_sin_retorno'>): { label: string; tone: StatusTone } {
  if (g.retorno_estado === 'RETORNADA') return { label: RETORNO_LABEL.RETORNADA, tone: 'success' }
  if (g.retorno_estado === 'NO_APLICA') return { label: RETORNO_LABEL.NO_APLICA, tone: 'neutral' }
  return vencida(g) ? { label: 'Vencida', tone: 'danger' } : { label: RETORNO_LABEL.PENDIENTE, tone: 'warning' }
}
export const diasTexto = (d: number | null | undefined) => d == null ? '' : d === 1 ? '1 día' : `${d} días`

/** Nombre legible de cada campo editable (para «editado a mano» y el historial). */
export const CAMPO_LABEL: Record<keyof GuiaDocEditable, string> = {
  guia: 'Guía', tipo: 'Tipo', fecha: 'Fecha', ot: 'OT', cliente: 'Cliente', vendedor: 'Vendedor', transportista: 'Transportista',
  modalidad: 'Modalidad', placa: 'Placa', marca: 'Marca', conductor: 'Conductor', conductor_doc: 'DNI / licencia del conductor',
  peso_kg: 'Peso (kg)', direccion: 'Dirección', region: 'Región', provincia: 'Provincia', distrito: 'Distrito', observacion: 'Observación',
  parihuelas: 'Parihuelas', tacos: 'Tacos', responsable: 'Responsable', auditor: 'Auditor', estado_final: 'Estado final',
}

/** Filtros activos en texto (pantalla y Excel). */
export function describirFiltros(f: GuiasFiltros) {
  return [
    f.desde && f.hasta ? `${fechaPe(f.desde)} al ${fechaPe(f.hasta)}` : f.desde ? `desde ${fechaPe(f.desde)}` : f.hasta ? `hasta ${fechaPe(f.hasta)}` : '',
    f.cliente && `cliente ${f.cliente}`, f.transportista && `transportista ${f.transportista}`,
    f.modalidad && MODALIDAD_LABEL[f.modalidad].toLowerCase(), f.retorno && `retorno ${f.retorno === 'VENCIDA' ? 'vencido' : RETORNO_LABEL[f.retorno].toLowerCase()}`,
    f.region && `región ${f.region}`, f.texto && `«${f.texto}»`, f.solo_sin_confirmar && 'solo sin confirmar', f.sin_servicio && 'solo guías sin servicio',
  ].filter(Boolean) as string[]
}

// ---- Llamadas a la base ----
type Respuesta = { success?: boolean; error?: string } & Record<string, unknown>
/** Funciones de escritura: devuelven {success:false, error} en lugar de lanzar. Aquí se convierten en excepción. */
export async function rpcEscritura<T extends Respuesta = Respuesta>(supabase: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw new Error(errorMessage(error))
  const r = (data ?? {}) as T
  if (r.success === false) throw new Error(r.error || 'La operación no se completó')
  return r
}

/** Incidencias: el contrato solo define «registrar» y «cerrar»; la lista se pide con la acción «listar»
 *  (p_datos: estado, tipo, guia_key). Se aceptan las dos formas de respuesta: arreglo o {success, filas}. */
export async function listarIncidencias(supabase: SupabaseClient, datos: { estado?: string; tipo?: IncidenciaTipo | ''; guia_key?: string }) {
  const p = Object.fromEntries(Object.entries(datos).filter(([, v]) => v)) as Record<string, string>
  const { data, error } = await supabase.rpc('guias_doc_incidencia', { p_accion: 'listar', p_datos: p })
  if (error) throw new Error(errorMessage(error))
  if (Array.isArray(data)) return data as GuiaIncidencia[]
  const r = (data ?? {}) as { success?: boolean; error?: string; filas?: GuiaIncidencia[]; incidencias?: GuiaIncidencia[] }
  if (r.success === false) throw new Error(r.error || 'No se pudo consultar las incidencias')
  return r.filas ?? r.incidencias ?? []
}

// ---- Cargo de retorno (foto o PDF) ----
export const CARGO_ACCEPT = '.pdf,.jpg,.jpeg,.png,.webp'
export const CARGO_MAX_MB = 10
const CARGO_MIME: Record<string, string> = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }

/** Despacho bajo el que se guarda el cargo de un lote. Las políticas del bucket exigen que la primera carpeta sea el
 *  despacho (dispatch_document_folder) o «guias-retorno/» para guías sin despacho. Un mismo archivo solo se adjunta si
 *  todas las guías comparten el despacho (o ninguna tiene): con despachos distintos se devuelve null (no adjuntable). */
export function carpetaCargo(guias: Pick<GuiaDoc, 'dispatch_id'>[]): { despacho: string | null } | null {
  const despachos = new Set(guias.map(g => g.dispatch_id ?? ''))
  if (despachos.size !== 1) return null
  const d = [...despachos][0]
  return { despacho: d || null }
}

/** Sube el cargo al bucket de Documentos de Despacho: «<despacho>/guias-retorno/<guia_key>/<ts>.<ext>» o, sin
 *  despacho, «guias-retorno/<guia_key>/<ts>.<ext>». Devuelve la ruta dentro del bucket. */
export async function subirCargo(supabase: SupabaseClient, file: File, guias: Pick<GuiaDoc, 'guia_key' | 'dispatch_id'>[]) {
  const ext = (file.name.split('.').pop() || '').toLowerCase()
  const mime = CARGO_MIME[ext]
  if (!mime) throw new Error('Formato no permitido: adjunte una foto (JPG, PNG, WEBP) o un PDF.')
  if (file.size > CARGO_MAX_MB * 1048576) throw new Error(`El archivo supera ${CARGO_MAX_MB} MB.`)
  const carpeta = carpetaCargo(guias)
  if (!carpeta) throw new Error('Las guías seleccionadas son de despachos distintos: adjunte el cargo guía por guía.')
  const nombre = `guias-retorno/${guias[0].guia_key.replace(/[^\w.-]+/g, '_')}/${Date.now()}.${ext}`
  const path = carpeta.despacho ? `${carpeta.despacho}/${nombre}` : nombre
  const { error } = await supabase.storage.from(DOCS_BUCKET).upload(path, file, { contentType: mime })
  if (error) throw new Error(`No se pudo subir el cargo: ${error.message}`)
  return path
}
/** Borra un cargo recién subido; devuelve false si no se pudo (queda huérfano en Storage). */
export async function quitarCargo(supabase: SupabaseClient, path: string) {
  try { const { data, error } = await supabase.storage.from(DOCS_BUCKET).remove([path]); return !error && !!data?.length } catch { return false }
}
/** Bucket y ruta de un cargo: el del conductor llega de dispatch_cargos como «driver_evidence/<despacho>/…»; el del
 *  asistente es una ruta dentro de dispatch_documents (con o sin el prefijo del bucket). Misma idea que receiptLocation. */
export function ubicacionCargo(ref: string): { bucket: string; path: string } {
  for (const bucket of ['driver_evidence', DOCS_BUCKET]) if (ref.startsWith(`${bucket}/`)) return { bucket, path: ref.slice(bucket.length + 1) }
  return { bucket: DOCS_BUCKET, path: ref }
}
export async function urlCargo(supabase: SupabaseClient, ref: string) {
  if (/^https?:\/\//.test(ref)) return ref
  const { bucket, path } = ubicacionCargo(ref)
  const { data } = await supabase.storage.from(bucket).createSignedUrl(path, 600)
  return data?.signedUrl ?? null
}

// ---- Exportación rápida de la tabla filtrada ----
const COLUMNAS: [ColumnaReporte, (g: GuiaDoc) => ValorCelda][] = [
  [{ titulo: 'Fecha', ancho: 11, formato: 'fecha' }, g => g.fecha],
  [{ titulo: 'Guía', ancho: 15, formato: 'texto' }, g => g.guia],
  [{ titulo: 'Tipo', ancho: 6, formato: 'texto' }, g => g.tipo],
  [{ titulo: 'OT', ancho: 9, formato: 'codigo' }, g => g.ot],
  [{ titulo: 'Cliente', ancho: 32, formato: 'texto' }, g => g.cliente],
  [{ titulo: 'Transportista', ancho: 28, formato: 'texto' }, g => g.transportista],
  [{ titulo: 'Modalidad', ancho: 16, formato: 'texto' }, g => g.modalidad ? MODALIDAD_LABEL[g.modalidad] : null],
  [{ titulo: 'Placa', ancho: 10, formato: 'texto' }, g => g.placa],
  [{ titulo: 'Conductor', ancho: 26, formato: 'texto' }, g => g.conductor],
  [{ titulo: 'Peso TN', ancho: 10, formato: 'tn', total: true }, g => tn(g.peso_kg)],
  [{ titulo: 'Dirección', ancho: 34, formato: 'texto' }, g => g.direccion],
  [{ titulo: 'Distrito', ancho: 16, formato: 'texto' }, g => g.distrito],
  [{ titulo: 'Provincia', ancho: 14, formato: 'texto' }, g => g.provincia],
  [{ titulo: 'Región', ancho: 14, formato: 'texto' }, g => g.region],
  [{ titulo: 'Responsable', ancho: 18, formato: 'texto' }, g => g.responsable],
  [{ titulo: 'Retorno', ancho: 11, formato: 'texto' }, g => retornoChip(g).label],
  [{ titulo: 'Fecha retorno', ancho: 11, formato: 'fecha' }, g => g.retorno_fecha],
  [{ titulo: 'Fuente retorno', ancho: 12, formato: 'texto' }, g => g.retorno_fuente ? RETORNO_FUENTE_LABEL[g.retorno_fuente] ?? g.retorno_fuente : null],
  [{ titulo: 'Días sin retorno', ancho: 9, formato: 'dias', alerta: v => typeof v === 'number' && v > RETORNO_DIAS_LIMITE }, g => g.dias_sin_retorno],
  [{ titulo: 'Incidencias abiertas', ancho: 10, formato: 'entero' }, g => g.incidencias_abiertas || null],
  [{ titulo: 'Observación', ancho: 30, formato: 'texto' }, g => g.observacion],
  [{ titulo: 'Origen', ancho: 8, formato: 'texto' }, g => ORIGEN_LABEL[g.origen]],
  [{ titulo: 'Confirmada', ancho: 10, formato: 'texto' }, g => g.confirmada_at ? 'Sí' : 'No'],
]

export function exportarGuiasExcel(filas: GuiaDoc[], resumen: GuiasResumen | null, filtros: GuiasFiltros, truncado = false) {
  const desde = filtros.desde || 'inicio', hasta = filtros.hasta || limaHoy()
  const s = resumen
  return descargarReporteCorporativo({
    titulo: 'Guías y retorno documentario', subtitulo: 'Despachos por guía (GR y Notas de Despacho)', hoja: 'Guías',
    archivo: `guias-retorno_${desde}_${hasta}`, corte: fechaPe(limaHoy()), filtros: [...describirFiltros(filtros), ...(truncado ? [`INCOMPLETO: solo las primeras ${filas.length} guías (límite del listado)`] : [])],
    indicadores: s ? [
      { etiqueta: 'Guías', valor: fmtEntero(s.guias), detalle: `${fmtEntero(s.clientes)} clientes` },
      { etiqueta: 'Peso', valor: `${fmtTn(s.peso_tn)} TN`, tono: 'verde' },
      { etiqueta: 'Retorno', valor: s.pct_retorno == null ? '—' : `${Math.round(s.pct_retorno)} %`, detalle: `${fmtEntero(s.retornadas)} retornadas`, tono: 'verde' },
      { etiqueta: 'Pendientes', valor: fmtEntero(s.pendientes), detalle: `${fmtEntero(s.vencidas)} vencidas (> ${RETORNO_DIAS_LIMITE} días)`, tono: 'ambar' },
      { etiqueta: 'Incidencias abiertas', valor: fmtEntero(s.incidencias_abiertas), tono: 'rojo' },
    ] : [],
    columnas: COLUMNAS.map(([c]) => c), filas: filas.map(g => COLUMNAS.map(([, v]) => v(g))),
    nota: `Una fila por guía. Retorno vencido: pendiente con más de ${RETORNO_DIAS_LIMITE} días desde la fecha de la guía. `
      + 'Origen: ERP / TMS (sincronización automática), Excel (histórico) o Manual. Pesos en toneladas.',
    pie: 'JRM TMS · Guías y retorno',
  })
}

// ---- Vista por servicio ----
export const DOC_ESTADO_LABEL: Record<ServicioDocEstado, string> = {
  PENDIENTE: 'Pendiente', EN_VALIDACION: 'En validación', OBSERVADO: 'Observado', COMPLETO: 'Completo', LISTO_SALIDA: 'Listo para salir', SIN_PROGRAMAR: 'Sin programar',
}
export const DOC_ESTADO_TONO: Record<ServicioDocEstado, StatusTone> = {
  PENDIENTE: 'warning', EN_VALIDACION: 'info', OBSERVADO: 'danger', COMPLETO: 'success', LISTO_SALIDA: 'info', SIN_PROGRAMAR: 'neutral',
}
/** Evidencia de entrega (foto/PDF de la guía firmada). No es el retorno del cargo físico. */
export const EVIDENCIA_LABEL: Record<EvidenciaEstado, string> = {
  SIN_EVIDENCIA: 'Sin evidencia', POR_VALIDAR: 'Por validar', VALIDADA: 'Validada', OBSERVADA: 'Observada', CARGADA: 'Cargada', NO_APLICA: 'No aplica',
}
export const EVIDENCIA_TONO: Record<EvidenciaEstado, StatusTone> = {
  SIN_EVIDENCIA: 'warning', POR_VALIDAR: 'info', VALIDADA: 'success', OBSERVADA: 'danger', CARGADA: 'success', NO_APLICA: 'neutral',
}
/** URL firmada de un archivo de evidencia (bucket explícito). */
export async function urlEvidencia(supabase: SupabaseClient, a: { bucket: string; path: string }) {
  const { data } = await supabase.storage.from(a.bucket).createSignedUrl(a.path, 600)
  return data?.signedUrl ?? null
}
/** Enlace a esta pantalla con un servicio abierto (lo usa Documentos de Despacho para asignar números). */
export const guiasServicioHref = (requestId: string) => `/despacho/guias?servicio=${encodeURIComponent(requestId)}`
/** Etiqueta de las guías que JRM no controla. */
export const EXTERNA_LABEL: Record<GuiaExterna, string> = { PROVEEDOR: 'Proveedor', OTRA_SERIE: 'Otra serie', OTRO_SERVICIO: 'De otro servicio' }
/** Color del punto de retorno de cada guía: verde retornada, ámbar pendiente, rojo vencida, gris no aplica. */
export const puntoRetorno = (g: Pick<GuiaDoc, 'retorno_estado' | 'dias_sin_retorno'>) =>
  g.retorno_estado === 'RETORNADA' ? 'bg-[#3F7D3A]' : g.retorno_estado === 'NO_APLICA' ? 'bg-[#A8A29C]' : vencida(g) ? 'bg-[#B3261E]' : 'bg-[#D08A2E]'
/** Enlace a Documentos de Despacho con el despacho abierto (parámetro «despacho» de esa página). */
export const documentosHref = (dispatchId: string, status: string | null, fecha: string | null) =>
  `/despacho/documentos?despacho=${dispatchId}&vista=${status === 'PROGRAMADO' ? 'salida' : 'historial'}${fecha ? `&desde=${fecha.slice(0, 10)}` : ''}`

/** Asigna guías a un servicio (guias_doc_asignar). Devuelve los errores por guía que informe la base. Se aceptan
 *  errores como [{guia, error}] o como texto. Las que ya están en otro servicio traen «detalle» y abren la alerta. */
export async function asignarGuias(supabase: SupabaseClient, requestId: string, guias: string[], tipo: string | null = null) {
  const { data, error } = await supabase.rpc('guias_doc_asignar', { p_request: requestId, p_guias: guias, p_tipo: tipo })
  if (error) throw new Error(errorMessage(error))
  const r = (data ?? {}) as { success?: boolean; error?: string; asignadas?: number | unknown[]; errores?: (string | { guia?: string; error?: string; mensaje?: string; detalle?: GuiaOcupada })[] }
  const errores = (r.errores ?? []).map(e => typeof e === 'string' ? e : e.detalle ? e.error ?? '' : [e.guia, e.error ?? e.mensaje].filter(Boolean).join(': '))
  avisarGuiasOcupadas((r.errores ?? []).flatMap(e => typeof e === 'object' && e.detalle ? [e.detalle] : []))
  if (r.success === false && !errores.length) throw new Error(r.error || 'No se pudo asignar la guía')
  const asignadas = typeof r.asignadas === 'number' ? r.asignadas : Array.isArray(r.asignadas) ? r.asignadas.length : Math.max(0, guias.length - errores.length)
  return { asignadas, errores }
}
/** Qué guías admite cada servicio (misma regla que guias_doc_asignar): en un recojo, la del proveedor con su serie. */
export const guiasAdmitidas = (tipo: string | null) => tipo === 'RECOJO'
  ? { ejemplo: 'EG07-5397, T002-145', ayuda: 'Guía del proveedor, con su propia serie. JRM no controla el retorno de su cargo.' }
  : tipo === 'TRASLADO' ? { ejemplo: 'T001-7088, EG07-5397', ayuda: 'Guía de JRM (T001 o ND99) o del proveedor, con su propia serie.' }
  : { ejemplo: 'T001-7088, ND99-312', ayuda: '' }
/** Separa los números escritos por coma, punto y coma, espacio o salto de línea. */
export const separarGuias = (texto: string) => [...new Set(texto.split(/[\s,;]+/).map(t => t.trim()).filter(Boolean))]

/** Guía completa (GuiaDoc) para el editor, a partir de su clave. */
export async function cargarGuia(supabase: SupabaseClient, guia: { guia_key: string; guia: string }) {
  const { data, error } = await supabase.rpc('guias_doc_listar', { p_filtros: { texto: guia.guia, limite: 50 } })
  if (error) throw new Error(errorMessage(error))
  const fila = ((data as GuiasListado | null)?.filas ?? []).find(g => g.guia_key === guia.guia_key)
  if (!fila) throw new Error(`No se encontró la guía ${guia.guia}`)
  return fila
}

export const incidenciaLabel = (t: IncidenciaTipo) => INCIDENCIA_LABEL[t] ?? t
