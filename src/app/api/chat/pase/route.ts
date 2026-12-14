import { createHmac } from 'node:crypto'
import { createClient } from '@/lib/supabase/server'

// Pase de sesión para el chat interno, que vive en la base del TMS.
// 1) Verifica la sesión del WMS. 2) Busca por correo al usuario activo del TMS (RPC solo para el rol de servicio).
// 3) Firma un token de 1 h para ese usuario del TMS. Con él, el navegador usa el mismo chat que el TMS.
export const dynamic = 'force-dynamic'
const DURACION_S = 3600
const sinCache = { 'Cache-Control': 'no-store, max-age=0' }

function firmar(datos: Record<string, unknown>, secreto: string) {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const cuerpo = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(datos)}`
  return `${cuerpo}.${createHmac('sha256', secreto).update(cuerpo).digest('base64url')}`
}

export async function GET() {
  const secreto = process.env.CHAT_TMS_JWT_SECRET
  const urlInterna = process.env.TMS_SUPABASE_URL
  const urlPublica = process.env.CHAT_TMS_URL_PUBLICA
  const anon = process.env.TMS_SUPABASE_ANON_KEY
  if (!secreto || !urlInterna || !urlPublica || !anon) return Response.json({ error: 'Chat no configurado' }, { status: 503, headers: sinCache })

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user?.email) return Response.json({ error: 'Sin sesión' }, { status: 401, headers: sinCache })

  const ahora = Math.floor(Date.now() / 1000)
  const servicio = firmar({ role: 'service_role', iss: 'supabase', iat: ahora, exp: ahora + 60 }, secreto)
  let tms: { id: string; email: string } | null = null
  try {
    const r = await fetch(`${urlInterna}/rest/v1/rpc/chat_pase_usuario`, {
      method: 'POST', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${servicio}` },
      body: JSON.stringify({ p_correo: user.email }),
    })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    tms = await r.json()
  } catch (e) {
    console.error('Chat: no se pudo consultar el TMS:', (e as Error).message)
    return Response.json({ error: 'TMS no disponible' }, { status: 502, headers: sinCache })
  }
  if (!tms?.id) return Response.json({ error: 'Usuario sin acceso al chat del TMS' }, { status: 403, headers: sinCache })

  const exp = ahora + DURACION_S
  const token = firmar({
    sub: tms.id, email: tms.email, role: 'authenticated', aud: 'authenticated', iss: 'onprem-wms-chat',
    iat: ahora, exp, aal: 'aal1', amr: [{ method: 'wms', timestamp: ahora }], is_anonymous: false,
  }, secreto)
  return Response.json({ token, exp, url: urlPublica, anon }, { headers: sinCache })
}
