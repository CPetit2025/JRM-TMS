// Envía por Firebase Cloud Messaging (HTTP v1) las alertas de «ruta sin señal GPS» pendientes.
// Lo llama enviar-push.ps1: recibe por la entrada estándar el JSON de public.gps_alerts_pending_push() y escribe
// por la salida una línea JSON por alerta: {"id", "result", "invalid": [tokens que Firebase dio por inválidos]}.
//   node enviar-push.mjs <cuenta-de-servicio.json> < pendientes.json
// La cuenta de servicio (secreto) nunca está en git: vive en C:\JRM-OnPrem\secretos con permisos restringidos.
import { readFileSync } from 'node:fs'
import { createSign } from 'node:crypto'

const cuentaPath = process.argv[2]
if (!cuentaPath) { console.error('Uso: node enviar-push.mjs <cuenta-de-servicio.json>'); process.exit(2) }
const cuenta = JSON.parse(readFileSync(cuentaPath, 'utf8'))
const pendientes = JSON.parse(readFileSync(0, 'utf8') || '[]')
if (!Array.isArray(pendientes) || pendientes.length === 0) process.exit(0)

const b64url = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url')

async function tokenDeAcceso() {
  const ahora = Math.floor(Date.now() / 1000)
  const cuerpo = `${b64url({ alg: 'RS256', typ: 'JWT' })}.${b64url({
    iss: cuenta.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token', iat: ahora, exp: ahora + 3600,
  })}`
  const firma = createSign('RSA-SHA256').update(cuerpo).sign(cuenta.private_key, 'base64url')
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${cuerpo}.${firma}` }),
  })
  const j = await r.json()
  if (!r.ok || !j.access_token) throw new Error(`Google no entregó token: ${r.status} ${j.error || ''}`)
  return j.access_token
}

const acceso = await tokenDeAcceso()
const url = `https://fcm.googleapis.com/v1/projects/${cuenta.project_id}/messages:send`

for (const a of pendientes) {
  const tokens = Array.isArray(a.tokens) ? a.tokens : []
  if (tokens.length === 0) { console.log(JSON.stringify({ id: a.id, result: 'sin token push (APK anterior a 2.1 o sin abrir)', invalid: [] })); continue }
  let ok = 0
  const invalid = [], errores = []
  for (const token of tokens) {
    // Mensaje solo de datos y prioridad alta: Android despierta la app y JrmPushService decide qué hacer
    const r = await fetch(url, {
      method: 'POST', headers: { Authorization: `Bearer ${acceso}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: { token, android: { priority: 'HIGH', ttl: '1800s' }, data: {
        type: 'gps_alert', dispatch_id: String(a.dispatch_id), minutes: String(a.minutes),
        title: 'JRM · Tu ruta no se está enviando',
        body: `Llevas ${a.minutes} min sin enviar ubicación. Abre la app JRM y revisa que el GPS esté activo.`,
      } } }),
    })
    if (r.ok) { ok++; continue }
    const j = await r.json().catch(() => ({}))
    const estado = j?.error?.details?.find?.((d) => d.errorCode)?.errorCode || j?.error?.status || String(r.status)
    if (estado === 'UNREGISTERED' || (estado === 'INVALID_ARGUMENT' && r.status === 400)) invalid.push(token)
    errores.push(estado)
  }
  console.log(JSON.stringify({ id: a.id, result: `enviado a ${ok}/${tokens.length}${errores.length ? ' · ' + errores.join(',') : ''}`, invalid }))
}
