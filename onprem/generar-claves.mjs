// Genera las claves del Supabase local y las escribe en su archivo .env.
// Uso: node generar-claves.mjs <ruta .env> <http://servidor>   |   node generar-claves.mjs --prueba
import { createHmac, randomBytes } from 'node:crypto'
import assert from 'node:assert'
import { readFileSync, writeFileSync } from 'node:fs'

const b64url = (b) => Buffer.from(b).toString('base64url')
const azar = (n) => randomBytes(n).toString('hex').slice(0, n) // solo [0-9a-f]: seguro en URLs de conexión

export function firmarJwt(payload, secreto) {
  const cuerpo = `${b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64url(JSON.stringify(payload))}`
  return `${cuerpo}.${createHmac('sha256', secreto).update(cuerpo).digest('base64url')}`
}

export function generar(servidor) {
  const JWT_SECRET = azar(48)
  const iat = Math.floor(Date.now() / 1000)
  const exp = iat + 10 * 365 * 24 * 3600
  return {
    POSTGRES_PASSWORD: azar(32),
    JWT_SECRET,
    ANON_KEY: firmarJwt({ role: 'anon', iss: 'supabase', iat, exp }, JWT_SECRET),
    SERVICE_ROLE_KEY: firmarJwt({ role: 'service_role', iss: 'supabase', iat, exp }, JWT_SECRET),
    DASHBOARD_USERNAME: 'jrm-admin',
    DASHBOARD_PASSWORD: azar(24),
    SECRET_KEY_BASE: azar(64),
    VAULT_ENC_KEY: azar(32),
    PG_META_CRYPTO_KEY: azar(32),
    LOGFLARE_PUBLIC_ACCESS_TOKEN: azar(32),
    LOGFLARE_PRIVATE_ACCESS_TOKEN: azar(32),
    SITE_URL: `${servidor}:3000`,
    API_EXTERNAL_URL: `${servidor}:8000`,
    SUPABASE_PUBLIC_URL: `${servidor}:8000`,
    ADDITIONAL_REDIRECT_URLS: `${servidor}:3000/**`,
    ENABLE_EMAIL_AUTOCONFIRM: 'true', // sin correo saliente: los usuarios los crea el administrador
  }
}

export function aplicar(texto, valores) {
  let salida = texto
  for (const [k, v] of Object.entries(valores)) {
    const linea = new RegExp(`^${k}=.*$`, 'm')
    salida = linea.test(salida) ? salida.replace(linea, () => `${k}=${v}`) : `${salida.trimEnd()}\n${k}=${v}\n`
  }
  return salida
}

if (process.argv[2] === '--prueba') {
  const v = generar('http://servidor')
  const [h, p, firma] = v.SERVICE_ROLE_KEY.split('.')
  assert(createHmac('sha256', v.JWT_SECRET).update(`${h}.${p}`).digest('base64url') === firma, 'firma inválida')
  assert(JSON.parse(Buffer.from(p, 'base64url')).role === 'service_role', 'rol incorrecto')
  assert(/^[0-9a-f]{32}$/.test(v.POSTGRES_PASSWORD), 'clave de base con caracteres raros')
  const t = aplicar('JWT_SECRET=viejo\nOTRA=1\n', { JWT_SECRET: 'nuevo$1', NUEVA: 'x' })
  assert(t === 'JWT_SECRET=nuevo$1\nOTRA=1\nNUEVA=x\n', `aplicar falló: ${JSON.stringify(t)}`)
  console.log('generar-claves: prueba correcta')
} else if (process.argv[2]) {
  const [ruta, servidor] = process.argv.slice(2)
  if (!servidor?.startsWith('http')) throw new Error('Indique el servidor, p. ej. http://jrm-servidor')
  const texto = readFileSync(ruta, 'utf8')
  if (/^JWT_SECRET=(?!your-super-secret).+$/m.test(texto) && !process.env.JRM_REGENERAR) {
    console.log('El .env ya tiene claves propias; no se cambian (JRM_REGENERAR=1 para forzar).')
  } else {
    writeFileSync(ruta, aplicar(texto, generar(servidor)))
    console.log(`Claves escritas en ${ruta}`)
  }
  const pendientes = readFileSync(ruta, 'utf8').split('\n').filter((l) => /=(your-|super-secret|this_password)/i.test(l))
  if (pendientes.length) console.warn(`Revise estos valores de ejemplo que siguen en el .env:\n${pendientes.join('\n')}`)
}
