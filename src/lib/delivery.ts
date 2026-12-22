import { Capacitor, registerPlugin } from '@capacitor/core'
import { serviceKind, type ServiceKind } from '@/lib/request-service'
export type Conformity = 'PENDIENTE' | 'RECIBIDA' | 'OBSERVADA' | 'RECHAZADA' | 'VALIDADA' | 'HISTORICA' | 'NO_APLICA' | 'RECHAZO_DESTINO'
export type DeliveryRow = {
  dispatch_id: string; request_id: string; dispatch_number: string; request_number: string
  ot_code: string; client_name: string | null; pickup_address: string; delivery_address: string
  plate: string; driver_name: string | null; carrier_name: string | null; modalidad: string | null
  scheduled_departure: string; guide_number: string | null; conformity: Conformity
  documents_state?: string; submission_id: string | null; photos_count: number; submitted_at: string | null; arrived_at: string | null
  state: string; last_event_at: string; gps_at: string | null
  events: { type: string; description: string | null; at: string }[]
  /** Tipo de la solicitud (se completa en la pantalla con fetchServiceTypes) */
  request_type?: string; attention_mode?: string | null; contract_id?: string | null
  supplier_name?: string | null; reference_type?: string | null; reference_number?: string | null; purchase_order?: string | null
  /** Número de la Nota de Despacho del recojo (se completa en la pantalla con los documentos del servicio) */
  note_number?: string | null
}
/** Tipo de servicio de una entrega: usa los datos de la solicitud; sin ellos, solo reconoce el recojo por el cliente. */
export function deliveryServiceKind(row: DeliveryRow): ServiceKind | null {
  return row.request_type ? serviceKind(row) : row.modalidad === 'RECOJO_CLIENTE' ? 'RECOJO_CLIENTE' : null
}
export type DeliverySubmission = {
  id: string; operation_id: string; photos: string[]; packing_photos?: string[]; guide_number: string | null; received_by: string | null
  note: string | null; source: string; captured_at: string; submitted_at: string
  review: { decision: string; reason: string | null; reviewed_at: string } | null
}
export type ArrivalSource = 'MANUAL' | 'COPILOTO' | 'AUTO_GEOCERCA'
/** Rechazo del cliente en el destino: TOTAL cierra la parada sin guía; PARCIAL acompaña a la guía. */
export type DeliveryRejection = {
  id: string; kind: 'TOTAL' | 'PARCIAL'; reason_code: string; reason: string; note: string | null; photos: string[]
  latitude: number | null; longitude: number | null; accuracy_m: number | null; captured_at: string
  decision: 'REPROGRAMADA' | 'ANULADA' | null; decision_reason: string | null; decided_at: string | null; decided_by: string | null; required_date: string | null
}
export type DeliveryDetail = {
  state: Conformity; arrived_at: string | null; arrival_source?: ArrivalSource | null; arrival_accuracy_m?: number | null
  can_review: boolean; can_decide?: boolean; rejection?: DeliveryRejection | null; submissions: DeliverySubmission[]
}
export const REJECTION_REASONS: { code: string; label: string }[] = [
  { code: 'CLIENTE_AUSENTE', label: 'Cliente ausente o local cerrado' },
  { code: 'FUERA_DE_HORARIO', label: 'Fuera del horario de recepción' },
  { code: 'MERCADERIA_DANADA', label: 'Mercadería dañada' },
  { code: 'PEDIDO_INCORRECTO', label: 'Pedido o cantidad incorrecta' },
  { code: 'NO_RECONOCE_PEDIDO', label: 'El cliente no reconoce el pedido' },
  { code: 'DOCUMENTOS', label: 'Falta o error en documentos' },
  { code: 'DIRECCION_ERRADA', label: 'Dirección errada' },
  { code: 'OTRO', label: 'Otro motivo' },
]
export const arrivalSourceLabel = (source: ArrivalSource | null | undefined) =>
  source === 'AUTO_GEOCERCA' ? 'registrada por el Copiloto (geocerca)' : source === 'COPILOTO' ? 'confirmada desde el Copiloto' : 'confirmada por el conductor'
export const conformityLabels: Record<Conformity, string> = {
  PENDIENTE: 'Guía pendiente', RECIBIDA: 'Pendiente de validación', OBSERVADA: 'Observada', RECHAZADA: 'Rechazada',
  VALIDADA: 'Aprobada', HISTORICA: 'Histórica', NO_APLICA: 'Recojo por cliente · nota de salida', RECHAZO_DESTINO: 'Rechazada en destino',
}
export function deliveryStatus(state: string) {
  switch (state) {
    case 'CIERRE_OPERATIVO': return { label: 'Cierre operativo · pendiente documental', color: 'bg-amber-50 text-amber-900', dot: 'bg-amber-500', pulse: false }
    case 'RECOJO_CLIENTE': return { label: 'Recojo por cliente', color: 'bg-slate-100 text-slate-700', dot: 'bg-slate-500', pulse: false }
    case 'PROGRAMADO': return { label: 'Programado', color: 'bg-slate-100 text-slate-700', dot: 'bg-slate-500', pulse: false }
    case 'EN RUTA': case 'EN_CURSO': return { label: 'En ruta', color: 'bg-blue-50 text-blue-800', dot: 'bg-blue-500', pulse: true }
    case 'EN_DESTINO': return { label: 'En destino', color: 'bg-amber-50 text-amber-900', dot: 'bg-amber-500', pulse: true }
    case 'RECIBIDA': case 'PENDIENTE_VALIDACION': return { label: 'Validación pendiente', color: 'bg-amber-50 text-amber-900', dot: 'bg-amber-500', pulse: true }
    case 'OBSERVADA': case 'RECHAZADA': case 'INCIDENCIA': return { label: state === 'INCIDENCIA' ? 'Incidencia' : state === 'OBSERVADA' ? 'Observada' : 'Rechazada', color: 'bg-red-50 text-red-800', dot: 'bg-red-500', pulse: true }
    case 'RECHAZADO_DESTINO': return { label: 'Rechazada en destino', color: 'bg-red-50 text-red-800', dot: 'bg-red-600', pulse: false }
    case 'ENTREGADO': return { label: 'Entregado', color: 'bg-emerald-50 text-emerald-800', dot: 'bg-emerald-500', pulse: false }
    case 'LIQUIDADO': case 'CERRADO': return { label: 'Viaje cerrado', color: 'bg-emerald-50 text-emerald-900', dot: 'bg-emerald-700', pulse: false }
    case 'RETORNO': case 'RETORNO_COMPLETADO': case 'ESPERANDO_AUTORIZACION': return { label: state === 'RETORNO' ? 'En retorno' : state === 'RETORNO_COMPLETADO' ? 'Unidad liberada' : 'Espera autorización', color: 'bg-blue-50 text-blue-800', dot: 'bg-blue-500', pulse: state === 'RETORNO' }
    case 'CANCELADO': return { label: 'Cancelado', color: 'bg-slate-100 text-slate-600', dot: 'bg-slate-400', pulse: false }
    default: return { label: state.replaceAll('_', ' ') || 'Sin estado', color: 'bg-slate-100 text-slate-700', dot: 'bg-slate-500', pulse: false }
  }
}
export const deliveryTime = (value: string | null) => value ? new Date(value).toLocaleString('es-PE', {
  timeZone: 'America/Lima', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
}) : '—'
/** Número de guía en el formato único del TMS: serie-número sin ceros a la izquierda (T001-00007111 y TOO1-7111 → T001-7111).
 *  Misma regla que guia_doc_norm / guia_doc_key en la base. Acepta varios números en un texto. */
export function numeroGuia(texto: string | null | undefined): string {
  return (texto ?? '').toUpperCase().replace(/(?<![A-Z0-9-])([A-Z0-9]{1,6})-(\d{1,10})(?![A-Z0-9-])/g, (_, serie: string, num: string) => {
    const s = serie.replaceAll('O', '0')
    return `${/^T?0*1$/.test(s) ? 'T001' : /^ND?0*99$/.test(s) ? 'ND99' : serie}-${num.replace(/^0+(?=\d)/, '')}`
  }).trim()
}
export function filterDeliveries(rows: DeliveryRow[], search: string, state: string, conformity: string) {
  const needle = numeroGuia(search).toLocaleLowerCase('es-PE')
  return rows.filter(row => (!state || row.state === state) && (!conformity || row.conformity === conformity) &&
    (!needle || [row.ot_code, row.request_number, row.dispatch_number, row.guide_number, row.note_number, row.client_name,
      row.plate, row.driver_name, row.carrier_name, row.pickup_address, row.delivery_address].join(' ').toLocaleLowerCase('es-PE').includes(needle)))
}
/** Número visible de la GR (o de la Nota de Despacho en un recojo) para las tablas de Torre y Documentos. */
export function documentNumberLabel(guide: string | null | undefined, note: string | null | undefined): { text: string; title: string; pending: boolean } {
  // Sin prefijo «GR»: el número se lee igual que en Guías y retorno; el tipo va en el título
  const unico = (t: string | null | undefined) => [...new Set(numeroGuia(t).split(' · '))].join(' · ')
  guide = unico(guide); note = unico(note)
  const parts = [guide, note && (/^ND/.test(note) ? note : `ND ${note}`)].filter(Boolean) as string[]
  return parts.length ? { text: parts.join(' · '), title: [guide && `Guía de remisión ${guide}`, note && `Nota de Despacho ${note}`].filter(Boolean).join(' · '), pending: false }
    : { text: 'Pendiente', title: 'Aún sin número de guía ni Nota de Despacho', pending: true }
}
/** Números de GR y Nota de Despacho registrados por Documentos (vigentes), por servicio. */
/** Números de GR y Nota de Despacho por servicio: archivos vigentes de Documentos y números vinculados (varios por servicio). */
export function documentNumbersByStop(docs: { dispatch_id: string; transport_request_id?: string | null; request_id?: string | null; doc_type: string; document_number: string | null }[]) {
  const lists = new Map<string, { guides: string[]; notes: string[] }>()
  for (const d of docs) {
    const request = d.transport_request_id || d.request_id
    if (!d.document_number || !request) continue
    const key = `${d.dispatch_id}/${request}`, entry = lists.get(key) || { guides: [], notes: [] }
    const numero = numeroGuia(d.document_number)
    const list = d.doc_type === 'GUIA_REMISION' ? entry.guides : d.doc_type === 'NOTA_DESPACHO' ? entry.notes : null
    if (list && !list.includes(numero)) list.push(numero)
    lists.set(key, entry)
  }
  return new Map([...lists].map(([key, entry]) => [key, { guide: entry.guides.join(' · ') || undefined, note: entry.notes.join(' · ') || undefined }]))
}
// Camera photos are reduced before upload/queuing; server independently decodes them.
// Algunos WebView de Android no decodifican ciertas fotos con createImageBitmap («The source image could not be
// decoded»): fotos muy grandes de la cámara, HEIC o archivos de galería en la nube. Se intenta con <img> y, si el
// teléfono tampoco puede, se envía el original cuando el formato y el tamaño lo permiten.
const PHOTO_TYPES: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', heif: 'image/heic' }
const ORIGINAL_MAX = 3.5 * 1024 * 1024
const photoType = (file: File) => file.type || PHOTO_TYPES[file.name.split('.').pop()?.toLowerCase() || ''] || ''

async function decodePhoto(file: File): Promise<{ source: CanvasImageSource; width: number; height: number; close: () => void }> {
  try {
    const bitmap = await createImageBitmap(file)
    return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() }
  } catch { /* se intenta con <img> */ }
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = () => reject(new Error('decode')); image.src = url })
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('decode')
    return { source: image, width: image.naturalWidth, height: image.naturalHeight, close: () => URL.revokeObjectURL(url) }
  } catch (error) { URL.revokeObjectURL(url); throw error }
}

export const deliveryPhoto = (file: File) => compressPhoto(file)

/** Prepara varias fotos de una en una: en paralelo, las de cámaras de muchos megapíxeles agotan la memoria del teléfono. */
export async function deliveryPhotos(files: File[], maxSide = 1280): Promise<File[]> {
  const out: File[] = []
  for (const file of files) out.push(await compressPhoto(file, maxSide))
  return out
}

// Respaldo nativo (APK 2.1.2+): Android reduce la foto con poca memoria cuando el navegador del app no puede decodificarla
const photoTools = Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('PhotoTools')
  ? registerPlugin<{ shrink(options: { data: string; maxSide: number; quality: number }): Promise<{ data: string }> }>('PhotoTools') : null

async function nativeShrink(file: File, maxSide: number): Promise<File | null> {
  if (!photoTools) return null
  try {
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''))
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(file)
    })
    const result = await photoTools.shrink({ data, maxSide, quality: 80 })
    const binary = atob(result.data)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return bytes.length ? new File([bytes], 'guia.jpg', { type: 'image/jpeg' }) : null
  } catch { return null }
}

/** Reduce la foto a JPEG 0,8 con el lado mayor en `maxSide` px (guías: 1280; hallazgos: 2000). */
export async function compressPhoto(file: File, maxSide = 1280): Promise<File> {
  if (!file.size) throw Error('La foto llegó vacía. Vuelva a tomarla o elíjala nuevamente de la galería.')
  const type = photoType(file)
  // Sin poder reducirla en el teléfono, se envía tal cual (JPG, PNG, WEBP o HEIC de hasta 3,5 MB)
  const original = () => {
    if (type && Object.values(PHOTO_TYPES).includes(type) && file.size <= ORIGINAL_MAX) return new File([file], file.name || 'guia.jpg', { type })
    throw Error(file.size > ORIGINAL_MAX
      ? 'El teléfono no pudo procesar la foto y es muy pesada para enviarla así. Tómela de nuevo con «Tomar foto» o elija una foto JPG.'
      : 'No se pudo leer la foto (formato no compatible). Tómela de nuevo con «Tomar foto» o elija una foto JPG.')
  }
  let decoded: Awaited<ReturnType<typeof decodePhoto>>
  const fallback = async () => (await nativeShrink(file, maxSide)) || original()
  try { decoded = await decodePhoto(file) } catch { return fallback() }
  try {
    const ratio = Math.min(1, maxSide / Math.max(decoded.width, decoded.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(decoded.width * ratio); canvas.height = Math.round(decoded.height * ratio)
    const context = canvas.getContext('2d')
    if (!context) return fallback()
    context.drawImage(decoded.source, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.8))
    if (!blob || !blob.size) return fallback()
    return new File([blob], 'guia.jpg', { type: 'image/jpeg' })
  } catch { return fallback() } finally { decoded.close() }
}
