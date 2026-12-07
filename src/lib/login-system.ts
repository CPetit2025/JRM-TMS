export type LoginSystem = 'tms' | 'almacen'

// Older Preview builds may have a WMS database without the deployment mode flag.
// On-premise (onprem/*): the database URL is a local http:// address that cannot identify the system, so the build
// declares it explicitly with NEXT_PUBLIC_ONPREM_SYSTEM ('tms' | 'almacen'). Without that flag nothing changes.
export function loginSystemForDatabase(supabaseUrl: string | undefined, onpremSystem?: string): LoginSystem | null {
  if (onpremSystem === 'tms' || onpremSystem === 'almacen') return onpremSystem
  try {
    const url = new URL(supabaseUrl || '')
    if (url.protocol !== 'https:') return null
    if (url.hostname === 'eojfsbogysifxrlrnjvx.supabase.co') return 'tms'
    if (['rquujukgtturdlkuzgdc.supabase.co', 'glecgvomkaqmkfkhtxhi.supabase.co'].includes(url.hostname)) return 'almacen'
  } catch {}
  return null
}

// onprem: the other system lives on the same internal network over http:// and there is no cloud fallback.
export function remoteLoginUrl(system: LoginSystem, configuredOrigin: string | undefined, currentOrigin: string, onprem = false): string {
  const origin = configuredOrigin || (system === 'tms' && !onprem ? 'https://jrm-tms.vercel.app' : '')
  let url: URL
  try { url = new URL(origin) } catch { throw new Error('El acceso a este sistema todavía no está configurado. Contacta al administrador.') }
  const protocolOk = url.protocol === 'https:' || (onprem && url.protocol === 'http:')
  if (!protocolOk || url.username || url.password || url.pathname !== '/' || url.search || url.hash || url.origin === currentOrigin) {
    throw new Error('La dirección de acceso a este sistema no es válida. Contacta al administrador.')
  }
  url.pathname = system === 'tms' ? '/login' : '/almacen/login'
  return url.href
}
