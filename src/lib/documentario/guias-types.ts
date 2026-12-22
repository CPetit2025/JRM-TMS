// Guías y retorno documentario (on-prem). Contrato compartido entre la base (onprem/parches/guias-documentarias.sql),
// la pantalla /despacho/guias y los reportes. Ver docs/onprem/guias-documentarias.md.

export type GuiaTipo = 'GR' | 'ND'
export type GuiaModalidad = 'PROPIA' | 'TERCERO' | 'RECOJO_CLIENTE' | 'ENCOMIENDA' | 'PEATONAL' | 'DIRECTO_PROVEEDOR' | 'OTRO'
export type GuiaOrigen = 'ERP' | 'TMS' | 'EXCEL' | 'MANUAL'
export type RetornoEstado = 'PENDIENTE' | 'RETORNADA' | 'NO_APLICA'
export type RetornoFuente = 'CONDUCTOR' | 'ASISTENTE' | 'EXCEL' | 'AUTO' // AUTO: no aplica automático (recojo en planta)
export type IncidenciaTipo =
  | 'PICKING_CANTIDADES' | 'DESPACHO_INCOMPLETO' | 'MATERIAL_DANADO' | 'DOCUMENTARIO_ROTULADO'
  | 'FUERA_DE_PLAZO' | 'FALTA_AUDITORIA' | 'DIFERENCIA_INVENTARIO' | 'OTRO'
export type ReportePeriodo = 'SEMANAL' | 'QUINCENAL' | 'MENSUAL'

/** Días desde la fecha de la guía tras los cuales un retorno PENDIENTE se considera vencido. */
export const RETORNO_DIAS_LIMITE = 3

export const MODALIDAD_LABEL: Record<GuiaModalidad, string> = {
  PROPIA: 'Flota propia', TERCERO: 'Tercero', RECOJO_CLIENTE: 'Cliente recoge en planta', ENCOMIENDA: 'Encomienda',
  PEATONAL: 'Peatonal', DIRECTO_PROVEEDOR: 'Directo del proveedor', OTRO: 'Otro',
}
export const RETORNO_LABEL: Record<RetornoEstado, string> = { PENDIENTE: 'Pendiente', RETORNADA: 'Retornada', NO_APLICA: 'No aplica' }
export const INCIDENCIA_LABEL: Record<IncidenciaTipo, string> = {
  PICKING_CANTIDADES: 'Errores de picking y cantidades', DESPACHO_INCOMPLETO: 'Despachos incompletos o equivocados',
  MATERIAL_DANADO: 'Materiales dañados o mal embalados', DOCUMENTARIO_ROTULADO: 'Errores documentarios y de rotulado',
  FUERA_DE_PLAZO: 'Entregas fuera de plazo', FALTA_AUDITORIA: 'Falta de auditoría y evidencias',
  DIFERENCIA_INVENTARIO: 'Diferencias de inventario', OTRO: 'Otro',
}

export type GuiaDoc = {
  guia_key: string
  guia: string
  tipo: GuiaTipo
  fecha: string | null // YYYY-MM-DD
  ot: string | null
  cliente: string | null
  vendedor: string | null
  transportista: string | null
  modalidad: GuiaModalidad | null
  placa: string | null
  marca: string | null
  conductor: string | null
  conductor_doc: string | null
  peso_kg: number | null
  direccion: string | null
  region: string | null
  provincia: string | null
  distrito: string | null
  observacion: string | null
  parihuelas: number | null
  tacos: number | null
  responsable: string | null
  auditor: string | null
  dispatch_id: string | null
  request_id: string | null
  origen: GuiaOrigen
  editados: string[]
  confirmada_at: string | null
  retorno_estado: RetornoEstado
  retorno_fecha: string | null
  retorno_fuente: RetornoFuente | null
  retorno_archivo: string | null
  retorno_obs: string | null
  estado_final: string | null
  dias_sin_retorno: number | null // solo si PENDIENTE: días desde fecha
  incidencias_abiertas: number
  updated_at: string
}

/** Campos que guias_doc_guardar acepta en p_campos. */
export type GuiaDocEditable = Partial<Pick<GuiaDoc,
  'guia' | 'tipo' | 'fecha' | 'ot' | 'cliente' | 'vendedor' | 'transportista' | 'modalidad' | 'placa' | 'marca' | 'conductor'
  | 'conductor_doc' | 'peso_kg' | 'direccion' | 'region' | 'provincia' | 'distrito' | 'observacion' | 'parihuelas' | 'tacos'
  | 'responsable' | 'auditor' | 'estado_final'>>

export type GuiasFiltros = {
  desde?: string; hasta?: string; cliente?: string; vendedor?: string; transportista?: string; modalidad?: GuiaModalidad
  retorno?: RetornoEstado | 'VENCIDA'; region?: string; texto?: string; solo_sin_confirmar?: boolean; limite?: number
  /** Solo guías sin servicio (request_id NULL), pestaña «Guías sin servicio» */
  sin_servicio?: boolean
}

export type GuiasResumen = {
  guias: number; peso_tn: number; retornadas: number; pendientes: number; vencidas: number; no_aplica: number
  pct_retorno: number | null // retornadas / (retornadas + pendientes) * 100
  sin_confirmar: number; incidencias_abiertas: number; clientes: number
}

export type GuiasListado = {
  filas: GuiaDoc[]
  resumen: GuiasResumen
  opciones: { clientes: string[]; vendedores: string[]; transportistas: string[]; regiones: string[] }
  truncado: boolean
}

export type GuiaIncidencia = {
  id: string; guia_key: string; guia: string; cliente: string | null; tipo: IncidenciaTipo; detalle: string | null
  fecha_reporte: string; reportado_por: string | null; estado: 'ABIERTA' | 'CERRADA'; cerrada_at: string | null
}

export type GuiaFaltante = {
  dispatch_id: string; request_id: string | null; ot: string | null; cliente: string | null; fecha: string | null
  guias: string[]; missing: string[]; status: string
}

export type GuiasReporte = {
  periodo: { tipo: ReportePeriodo; desde: string; hasta: string; etiqueta: string }
  generado_at: string
  resumen: GuiasResumen & { retorno_promedio_dias: number | null; incidencias: number }
  por_dia: { fecha: string; guias: number; peso_tn: number; retornadas: number; pendientes: number }[]
  por_cliente: { cliente: string; guias: number; peso_tn: number; pendientes: number }[]
  por_transportista: { transportista: string; guias: number; peso_tn: number; pendientes: number }[]
  por_modalidad: { modalidad: GuiaModalidad | 'SIN_DATO'; guias: number }[]
  incidencias_por_tipo: { tipo: IncidenciaTipo; total: number; abiertas: number }[]
  pendientes: Pick<GuiaDoc, 'guia' | 'fecha' | 'ot' | 'cliente' | 'transportista' | 'conductor' | 'dias_sin_retorno'>[]
  filas: GuiaDoc[]
}

// ── Vista por servicio (17-dic-2026): la tabla principal es el servicio registrado y desde él se asignan las guías y se
// gestiona su retorno sin salir de la pantalla. RPC guias_doc_servicios / guias_doc_asignar / guias_doc_desasignar.

/** Estado documentario con la lógica de Documentos de Despacho (guia_doc_estado_documental): ruta que ya salió →
 *  settlement_checklist; ruta PROGRAMADO → doc_status de la bandeja (LISTO_SALIDA = «Listo para salir»). */
export type ServicioDocEstado = 'PENDIENTE' | 'EN_VALIDACION' | 'OBSERVADO' | 'COMPLETO' | 'LISTO_SALIDA' | 'SIN_PROGRAMAR'

// Tres conceptos distintos (18-dic-2026): 1) número de guía asignado al servicio, 2) EVIDENCIA = foto/PDF de la guía
// firmada (prueba de entrega, mismo circuito que Documentos: settlement_upload_document), 3) RETORNO = el cargo físico
// que llega a la oficina, con fecha (guias_doc_retorno). La evidencia nunca marca el retorno.
/** CARGADA: Nota de Despacho firmada registrada (no pasa por validación). NO_APLICA: el servicio no usa ese documento
 *  como sustento (GR en recojo por el cliente, ND en recojo hacia planta). */
export type EvidenciaEstado = 'SIN_EVIDENCIA' | 'POR_VALIDAR' | 'VALIDADA' | 'OBSERVADA' | 'CARGADA' | 'NO_APLICA'
export type GuiaEvidencia = {
  estado: EvidenciaEstado
  /** Archivos de la evidencia: GR → fotos del envío vigente (driver_evidence); ND → archivos NOTA_DESPACHO (dispatch_documents). */
  archivos: { bucket: 'driver_evidence' | 'dispatch_documents'; path: string; nombre: string | null }[]
  fecha: string | null
  /** Número que figura en el envío vigente del servicio (puede nombrar otra guía). */
  numero: string | null
  /** Si se puede subir ahora (mismas reglas que settlement_upload_document) y, si no, por qué. */
  subir: { kind: 'GUIA' | 'NOTA'; permitido: boolean; motivo: string | null }
}

/** Guía dentro de la fila del servicio (resumen; el detalle completo sigue siendo GuiaDoc). */
/** Guía visible que JRM no controla (sin retorno, edición ni incidencias): del proveedor, de otra serie o de otro servicio. */
export type GuiaExterna = 'PROVEEDOR' | 'OTRA_SERIE' | 'OTRO_SERVICIO'

export type ServicioGuia = Pick<GuiaDoc,
  'guia_key' | 'guia' | 'tipo' | 'fecha' | 'retorno_estado' | 'retorno_fecha' | 'retorno_fuente' | 'retorno_archivo'
  | 'dias_sin_retorno' | 'incidencias_abiertas' | 'confirmada_at' | 'peso_kg'> & { evidencia: GuiaEvidencia; externa?: GuiaExterna | null }

/** Faltante del cierre documentario: GUIAS = se resuelve en esta pantalla (número o evidencia); DOCUMENTOS = en
 *  Documentos de Despacho (Packing List, decisión del rechazo, reapertura, reemisión…). */
export type ServicioFaltante = { codigo: string; texto: string; donde: 'GUIAS' | 'DOCUMENTOS' }

export type ServicioDoc = {
  request_id: string
  request_number: string | null
  fecha: string | null // fecha del despacho; si no está programado, fecha requerida
  tipo_servicio: string | null // ENTREGA / RECOJO / TRASLADO / RECOJO_CLIENTE …
  ot: string | null
  cliente: string | null
  dispatch_id: string | null
  dispatch_status: string | null
  transportista: string | null
  modalidad: GuiaModalidad | null
  placa: string | null
  conductor: string | null
  peso_tn: number | null
  direccion: string | null
  distrito: string | null
  region: string | null
  guias: ServicioGuia[]
  /** Guías del ERP de la misma OT (o sub-OT) aún sin servicio: se asignan con un clic. */
  sugeridas: { guia: string; guia_key: string; fecha: string | null; peso_kg: number | null }[]
  doc_estado: ServicioDocEstado
  faltantes: string[] // mismo origen que Documentos (settlement_checklist o pre-salida), legible
  faltantes_items: ServicioFaltante[]
  retorno: { total: number; retornadas: number; pendientes: number; vencidas: number }
}

export type ServiciosFiltros = {
  /** Enlace directo ?servicio=<request_id>: solo ese servicio, sin importar el período. */
  request_id?: string
  desde?: string; hasta?: string; cliente?: string; transportista?: string; modalidad?: GuiaModalidad; region?: string
  texto?: string // servicio, OT, cliente, guía o placa
  doc_estado?: ServicioDocEstado
  retorno?: 'CON_PENDIENTES' | 'VENCIDAS' | 'COMPLETO'
  sin_guia?: boolean
  limite?: number
}

export type ServiciosResumen = {
  servicios: number; sin_guia: number; guias: number; peso_tn: number; pct_retorno: number | null
  pendientes: number; vencidas: number; doc_completos: number; incidencias_abiertas: number
}

export type ServiciosListado = {
  filas: ServicioDoc[]
  resumen: ServiciosResumen
  opciones: { clientes: string[]; transportistas: string[]; regiones: string[] }
  truncado: boolean
}
