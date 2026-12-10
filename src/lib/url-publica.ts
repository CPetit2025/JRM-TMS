// Origen de los enlaces que salen de la empresa (seguimiento de clientes, entregas para terceros, indicadores).
// En JRM local la oficina entra por la IP interna o por oficina.<dominio> (protegido con Cloudflare Access), y un
// enlace armado con esa dirección no le abriría al cliente. NEXT_PUBLIC_URL_PUBLICA (p. ej. https://tms.<dominio>,
// la que publica el túnel) lo fija; sin ella se usa la dirección actual, como en la nube.
export function origenPublico(): string {
  const fija = (process.env.NEXT_PUBLIC_URL_PUBLICA || '').replace(/\/+$/, '')
  if (fija) return fija
  return typeof window === 'undefined' ? '' : window.location.origin
}

export const urlPublica = (ruta: string) => `${origenPublico()}${ruta}`
