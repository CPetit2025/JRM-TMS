// Contenido del despacho: qué sale de la OT (madre, subcontratos, errores o garantías). Lo confirma Despacho después de
// que Transporte registra la OT madre (migración 20261231801000). La base bloquea la salida si falta confirmar.
export type ContentKind = 'CONTRATO' | 'SUBCONTRATO' | 'ERROR' | 'GARANTIA'
/** garantia: código de la garantía a la que pertenece este Error (va con ella y no se nombra aparte). */
export type ContentComponent = { id: string; code: string; type: string | null; garantia?: string | null }
export type ContentState = 'CONFIRMADO' | 'POR_CONFIRMAR' | 'SIN_CONTROL' | 'NO_APLICA'
export type RequestContent = {
  id: string; request_number: string; state: ContentState; required: boolean; components: ContentComponent[]
  confirmed_by: string | null; confirmed_at: string | null; reason: string | null; changed_after: boolean
}

/** El sufijo del código manda (15304-E001 es error) aunque el registro diga otra cosa. */
export function contentKind(code: string | null | undefined, type: string | null | undefined): ContentKind {
  if (/-E\d+$/i.test(code || '')) return 'ERROR'
  if (/-S\d+$/i.test(code || '')) return 'SUBCONTRATO'
  if (/-G\d+$/i.test(code || '')) return 'GARANTIA'
  return type === 'ERROR' || type === 'SUBCONTRATO' || type === 'GARANTIA' ? type : 'CONTRATO'
}
export const CONTENT_KIND_LABEL: Record<ContentKind, string> = { CONTRATO: 'OT madre', SUBCONTRATO: 'Subcontrato', ERROR: 'Error', GARANTIA: 'Garantía' }

/** Componentes que se nombran: sin repetidos y sin el Error que ya va con su garantía. */
export function namedComponents(components: ContentComponent[] | null | undefined): ContentComponent[] {
  const unique = new Map<string, ContentComponent>()
  for (const c of components || []) if (!c.garantia) unique.set(c.id || c.code, c)
  return [...unique.values()]
}

/** «Madre + S001 + E014», «E002» o «Por confirmar». Vacío si no hay componentes registrados. */
export function contentShort(components: ContentComponent[] | null | undefined, state?: ContentState): string {
  if (state === 'POR_CONFIRMAR') return 'Por confirmar'
  return namedComponents(components).map(c => contentKind(c.code, c.type) === 'CONTRATO' ? 'Madre' : c.code.match(/-([SEG]\d+)$/i)?.[1]?.toUpperCase() || c.code).join(' + ')
}
