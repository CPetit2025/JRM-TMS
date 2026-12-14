export const WMS_PRODUCTION_REF = 'glecgvomkaqmkfkhtxhi'
export const WMS_STAGING_REF = 'rquujukgtturdlkuzgdc'

// On-premise (onprem/wms): the WMS database is a self-hosted Supabase inside the company network. Only accepted when
// the build declares NEXT_PUBLIC_ONPREM_SYSTEM=almacen, it is NOT a Vercel build, and the host is local/private.
export function isOnpremDatabase(url, onpremSystem, environment) {
  if (onpremSystem !== 'almacen' || environment) return false
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return false
  const h = url.hostname
  return h === 'localhost' || /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^[a-z0-9-]+$/i.test(h)
}

// Server-side helpers: in an on-premise WMS build, return the origin of a configured URL only if it is a local/private
// host; otherwise null so callers keep their fixed cloud checks.
export function onpremOrigin(rawUrl, env = process.env) {
  if (!rawUrl) return null
  let url
  try { url = new URL(rawUrl) } catch { return null }
  return isOnpremDatabase(url, env.NEXT_PUBLIC_ONPREM_SYSTEM, env.VERCEL_ENV) ? url.origin : null
}

export function assertDeploymentIsolation(system, supabaseUrl, environment, onpremSystem) {
  if (system !== undefined && system !== '' && system !== 'tms' && system !== 'wms') {
    throw new Error('Unknown deployment system')
  }
  if (system !== 'wms') return
  let url
  try { url = new URL(supabaseUrl) } catch { throw new Error('WMS requires its dedicated Supabase URL') }
  if (isOnpremDatabase(url, onpremSystem, environment)) return
  const allowed = environment === 'production' ? [WMS_PRODUCTION_REF] : [WMS_PRODUCTION_REF, WMS_STAGING_REF]
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !allowed.some(ref => url.hostname === `${ref}.supabase.co`)) {
    throw new Error('WMS deployment blocked: database target is not an approved WMS project')
  }
}

export function wmsRouteAllowed(path, method) {
  if (path === '/api/admin/wms') return method === 'GET' || method === 'POST'
  if (path === '/api/app-version') return method === 'GET'
  // Pase de sesión para el chat interno (vive en la base del TMS)
  if (path === '/api/chat/pase') return method === 'GET'
  if (path === '/api/wms/sincronizar') return method === 'POST'
  // Cron del servidor (Vercel Cron con CRON_SECRET): sincroniza con el TMS sin navegadores abiertos
  if (path === '/api/wms/tms-cron') return method === 'GET'
  if (path === '/api/wms/erp-aplicar') return method === 'POST'
  // Cadena del modelo de almacén (fase 4): derivar el día, inventario y APT, con la llave de servicio de la base WMS
  if (['/api/erp/aplicar', '/api/inventario/procesar', '/api/apt/procesar'].includes(path)) return method === 'POST'
  if (path.startsWith('/api/') || path === '/api') return false
  return path === '/almacen' || path.startsWith('/almacen/') || path === '/perfil' || path === '/login/restablecer'
}
