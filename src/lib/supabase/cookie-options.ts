// On-premise: TMS (:3000) y WMS (:3001) se sirven desde el mismo host y las cookies no distinguen puertos. Con
// NEXT_PUBLIC_SUPABASE_COOKIE_NAME (p. ej. sb-wms-auth-token) la sesión del WMS usa su propia cookie y no pisa la
// del TMS. Sin la variable (nube) se mantiene el nombre por defecto de @supabase/ssr.
const name = process.env.NEXT_PUBLIC_SUPABASE_COOKIE_NAME

export const supabaseCookieOptions: { name: string } | undefined =
  name && /^[A-Za-z0-9_-]+$/.test(name) ? { name } : undefined
