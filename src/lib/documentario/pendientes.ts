// Lista única de documentos pendientes (on-prem). La base decide el paso de cada servicio: documentos_pendientes()
// en onprem/parches/documentos-pendientes.sql.
export type PasoPendiente = 1 | 2 | 3 | 4 | 5 | 6
export type PendienteDoc = {
  dispatch_id: string; request_id: string; viaje: string | null; estado_viaje: string; solicitud: string | null
  fecha: string | null; dias: number | null; paso: PasoPendiente; tipo: string | null; ot: string | null; cliente: string | null
  distrito: string | null; direccion: string | null; placa: string | null; conductor: string | null; conformidad: string
  revision_id: number | null; cargo: number; sin_aprobacion: boolean; guias: string[]; faltantes: string[]; faltantes_texto: string[]
}
export type PendientesListado = { puede_documentos: boolean; puede_validar: boolean; puede_despacho: boolean; filas: PendienteDoc[] }

export type Responsable = 'Asistente Documentario' | 'Supervisor de Transporte'
export const PASOS: Record<PasoPendiente, { titulo: string; responsable: Responsable; accion: string }> = {
  1: { titulo: 'Asignar número de guía', responsable: 'Asistente Documentario', accion: 'Asignar número' },
  2: { titulo: 'Subir guía firmada', responsable: 'Asistente Documentario', accion: 'Subir guía' },
  3: { titulo: 'Validar entrega', responsable: 'Supervisor de Transporte', accion: 'Validar' },
  4: { titulo: 'Completar otro documento', responsable: 'Asistente Documentario', accion: 'Adjuntar' },
  5: { titulo: 'Resolver cierre', responsable: 'Supervisor de Transporte', accion: 'Resolver' },
  6: { titulo: 'Recibir cargo físico', responsable: 'Asistente Documentario', accion: 'Marcar recibido' },
}
export const PASOS_ORDEN: PasoPendiente[] = [1, 2, 3, 4, 5, 6]
/** Los de más de 30 días se revisan aparte: la lista abre con lo reciente. */
export const DIAS_RECIENTE = 30
export type Antiguedad = 'RECIENTES' | 'ANTIGUOS' | 'TODOS'
export const enAntiguedad = (f: Pick<PendienteDoc, 'dias'>, a: Antiguedad) =>
  a === 'TODOS' || ((f.dias ?? 0) > DIAS_RECIENTE) === (a === 'ANTIGUOS')

export const esRechazo = (f: Pick<PendienteDoc, 'faltantes'>) => f.faltantes.includes('DECISION_RECHAZO')

/** Qué falta, en palabras del usuario. */
export function queFalta(f: PendienteDoc): string {
  switch (f.paso) {
    case 1: return `Número de guía${f.faltantes.includes('PACKING_LIST') ? ' · también Packing List' : ''}`
    case 2: return `${['OBSERVADA', 'RECHAZADA'].includes(f.conformidad) ? 'Corregir la guía firmada (observada)' : f.tipo === 'RECOJO_CLIENTE' ? 'Nota de Despacho firmada' : 'Guía firmada'}${f.faltantes.includes('PACKING_LIST') ? ' · también Packing List' : ''}`
    case 3: return 'Revisar la guía firmada recibida'
    case 4: return f.faltantes_texto.join(', ')
    case 5: return esRechazo(f) ? 'Decidir el rechazo: reprogramar o anular' : 'Definir si se entregó, se reprograma o se anula'
    case 6: return f.cargo === 1 ? 'Cargo físico en la oficina' : `${f.cargo} cargos físicos en la oficina`
  }
}

/** Lo mismo, en corto para la tabla: el Packing List tiene su propia columna. */
export const faltaPrincipal = (f: PendienteDoc) => queFalta(f).replace(' · también Packing List', '').replace(' en la oficina', '')

export function puedeActuar(f: PendienteDoc, p: Pick<PendientesListado, 'puede_documentos' | 'puede_validar' | 'puede_despacho'>) {
  if (f.paso === 3) return p.puede_validar
  if (f.paso === 5) return p.puede_validar || (esRechazo(f) && p.puede_despacho)
  return p.puede_documentos
}

export const pendientesHref = (requestId: string) => `/despacho/revision-cierres?servicio=${encodeURIComponent(requestId)}`
