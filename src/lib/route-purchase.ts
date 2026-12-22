import type { SupabaseClient } from '@supabase/supabase-js'
import { isoLima } from './outsourcing-form'

/** Confirmación de Compras del flete de un tercero, al armar la ruta. Mismas reglas que route_purchase_check (base). */
export type PurchaseForm = { by: string; at: string; file: File | null; note: string; exception: boolean; reason: string }
export const EMPTY_PURCHASE: PurchaseForm = { by: '', at: '', file: null, note: '', exception: false, reason: '' }
const EXTENSION: Record<string, string> = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg' }
export const PURCHASE_FILES = Object.keys(EXTENSION).join(',')

/** Qué falta para programar, o vacío si está completa. */
export function purchaseGap(f: PurchaseForm, now = Date.now()): string {
  if (f.exception) return f.reason.trim().length < 10 ? 'explique la urgencia (mínimo 10 caracteres)' : ''
  if (f.by.trim().length < 3) return 'indique quién confirmó'
  const at = Date.parse(isoLima(f.at))
  if (!f.at || !Number.isFinite(at)) return 'indique la fecha del correo'
  if (at > now + 5 * 60000) return 'la fecha del correo no puede ser futura'
  if (!f.file) return 'adjunte el correo'
  if (!EXTENSION[f.file.type] || f.file.size > 10485760) return 'el correo debe ser PDF, PNG o JPG de hasta 10 MB'
  return ''
}

export const purchasePayload = (f: PurchaseForm, evidence: string | null) => f.exception
  ? { purchase_exception_reason: f.reason.trim() }
  : { purchase_confirmation: { by: f.by.trim(), at: isoLima(f.at), evidence, note: f.note.trim() || null } }

export async function uploadPurchaseMail(db: SupabaseClient, file: File | null, done: { current: { file: File; path: string } | null }): Promise<string> {
  if (!file || !EXTENSION[file.type]) throw new Error('Adjunte el correo de confirmación de Compras')
  if (done.current?.file === file) return done.current.path
  const { data } = await db.auth.getUser()
  if (!data.user) throw new Error('Su sesión venció: vuelva a ingresar')
  const path = `ruta/${data.user.id}/${crypto.randomUUID()}.${EXTENSION[file.type]}`
  const { error } = await db.storage.from('outsourcing').upload(path, file)
  if (error) throw error
  done.current = { file, path }
  return path
}
