// Carga de documentos del cierre documentario por servicio, compartida por Documentos de Despacho (GuidesClosureTab,
// «Documentación pendiente») y por Guías y retorno (on-prem, «Subir guía firmada»). Es el mismo circuito en los dos:
//   · GUIA: fotos/PDF al bucket driver_evidence («<uid>/tercero/<despacho>/<uuid>-<nombre>») y settlement_upload_document
//     → delivery_submit_core: la guía queda «por validar» por el Supervisor de Transporte y cuenta para el cierre.
//   · NOTA / PACKING: bucket dispatch_documents («<despacho>/[<carpeta>/]<uuid>-<nombre>») y settlement_upload_document.
//   · EVIDENCIA / CONFORMIDAD: register_dispatch_document (OTRO) con su categoría.
// En unidades propias la base puede pedir el odómetro en el cliente: se lanza OdometroRequeridoError y la pantalla lo
// pide y reintenta con `odometer` (dispatch_office_odometer antes de cargar).
import type { SupabaseClient } from '@supabase/supabase-js'
import { avisarGuiaDuplicada } from '@/components/documentario/GuiaDuplicada'
import { DOCS_BUCKET, errorMessage } from '@/lib/caja'
import { packingMime } from '@/lib/packing-list'

export type DocumentoCierreKind = 'GUIA' | 'NOTA' | 'PACKING' | 'EVIDENCIA' | 'CONFORMIDAD'

export const guideMime = (f: File) => /\.pdf$/i.test(f.name) ? 'application/pdf' : /\.png$/i.test(f.name) ? 'image/png' : /\.webp$/i.test(f.name) ? 'image/webp' : /\.jpe?g$/i.test(f.name) ? 'image/jpeg' : null
export const safeName = (name: string) => name.replace(/[^\w.-]+/g, '_').slice(-80)

/** settlement_upload_document pide el odómetro en el cliente (unidad propia sin lectura del conductor ni GPS). */
export class OdometroRequeridoError extends Error {
  constructor(message: string) { super(message); this.name = 'OdometroRequeridoError' }
}
const pideOdometro = (e: unknown) => /od[oó]metro en el cliente/i.test(errorMessage(e))

export async function subirDocumentoCierre(supabase: SupabaseClient, p: {
  dispatchId: string; requestId: string; kind: DocumentoCierreKind; number: string; files: File[]; odometer?: number
  /** Subcarpeta dentro del despacho para NOTA/PACKING (on-prem: «guias-evidencia/<guia>» desde Guías y retorno). */
  carpeta?: string
}) {
  const { dispatchId, requestId, kind, number, files, odometer } = p
  const { data: auth } = await supabase.auth.getUser()
  if (!auth.user) throw new Error('Sesión vencida: vuelva a ingresar')
  // Odómetro de la parada ingresado en oficina (solo se usa si no hay lectura del conductor ni GPS)
  if (kind === 'GUIA' && odometer) {
    const { error } = await supabase.rpc('dispatch_office_odometer', { p_dispatch: dispatchId, p_request: requestId, p_value: odometer })
    if (error) throw error
  }
  if (kind === 'EVIDENCIA' || kind === 'CONFORMIDAD') {
    // Otro documento del servicio con su categoría (permitido también después de la salida)
    for (const file of files) {
      const mime = packingMime(file)
      if (!mime) throw new Error(`${file.name}: formato no permitido`)
      const path = `${dispatchId}/${crypto.randomUUID()}-${safeName(file.name)}`
      const { error: upErr } = await supabase.storage.from(DOCS_BUCKET).upload(path, file, { contentType: mime })
      if (upErr) throw upErr
      const { data, error } = await supabase.rpc('register_dispatch_document', { p_dispatch_id: dispatchId, p_request_id: requestId, p_doc_type: 'OTRO', p_cargo_type: null,
        p_document_number: null, p_file_path: path, p_file_name: file.name, p_mime_type: mime, p_size_bytes: file.size, p_notes: null })
      if (error || !data?.success) { await supabase.storage.from(DOCS_BUCKET).remove([path]); throw new Error(error ? errorMessage(error) : data?.error) }
      if (data.id) await supabase.rpc('set_dispatch_document_category', { p_document_id: data.id, p_category: kind })
    }
    return
  }
  // Guía, Nota o Packing List del servicio: misma carga que la liquidación documentaria (settlement_upload_document)
  const evidence = kind === 'GUIA', bucket = evidence ? 'driver_evidence' : DOCS_BUCKET
  const carpeta = p.carpeta ? `${p.carpeta.replace(/^\/+|\/+$/g, '')}/` : ''
  const paths: string[] = []
  try {
    for (const file of files) {
      const mime = evidence ? guideMime(file) : packingMime(file)
      if (!mime) throw new Error(`${file.name}: formato no permitido`)
      const path = evidence ? `${auth.user.id}/tercero/${dispatchId}/${crypto.randomUUID()}-${safeName(file.name)}` : `${dispatchId}/${carpeta}${crypto.randomUUID()}-${safeName(file.name)}`
      const { error } = await supabase.storage.from(bucket).upload(path, file, { contentType: mime })
      if (error) throw error
      paths.push(path)
    }
    const { data, error } = await supabase.rpc('settlement_upload_document', { p_dispatch: dispatchId, p_request: requestId, p_kind: kind,
      p_number: kind === 'PACKING' ? null : number, p_files: paths, p_file_names: files.map(f => f.name), p_operation: evidence ? crypto.randomUUID() : null })
    if (error) throw pideOdometro(error) ? new OdometroRequeridoError(errorMessage(error)) : error
    if (!(data as { success?: boolean } | null)?.success) throw new Error('No se pudo registrar el documento')
  } catch (e) { if (paths.length) await supabase.storage.from(bucket).remove(paths); avisarGuiaDuplicada(e); throw e }
}
