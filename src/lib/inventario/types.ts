// Tipos de las lecturas public.inv_* (inventario multi-almacén)

export type InvKind = 'MATERIA_PRIMA' | 'PRODUCCION' | 'PRODUCTO_TERMINADO' | 'DESPACHO' | 'PERNERIA' | 'MRO' | 'MANTENIMIENTO'
  | 'HERRAMIENTAS' | 'ACTIVOS' | 'TERCERO' | 'OBRA' | 'OTRO'
export type InvClase = 'PRODUCCION' | 'COMPRA' | 'TRASPASO' | 'DESPACHO' | 'CONSUMO' | 'SERVICIO_TERCERO' | 'PRESTAMO' | 'DEVOLUCION'
  | 'AJUSTE' | 'OTRO'

export interface InvStateInfo {
  dirty: boolean
  rebuilt_at: string | null
  data_min: string | null
  data_max: string | null
  model_from: string | null
  snapshot_cutoff: string | null
  stats: { movimientos?: number; capas?: number; consumos?: number; traspasos_enlazados?: number; traspasos_sin_destino?: number
    traspasos_sin_origen?: number; segundos?: number }
  desde?: string
  hasta?: string
}

export interface InvOverview {
  state: InvStateInfo
  bodegas: Array<{ bodega: string; kind: InvKind; stage: number; claves: number; kg: number; kg_libre: number; kg_comprometido: number
    claves_sin_peso: number; claves_inferidas: number; edad_max: number | null }>
  movimientos: Array<{ clase: InvClase; side: 'E' | 'S'; lineas: number; docs: number; kg: number }>
  serie: Array<{ fecha: string; produccion: number; compras: number; despachos: number; consumos: number; traspasos: number }>
  calidad: { sin_peso: number; lineas: number; error_contrato: number; lote_minusculas: number; traspasos_sin_destino: number | null
    traspasos_sin_origen: number | null; claves_inferidas: number; qty_inferida_consumida: number }
  herramientas: { salidas: number; pendientes: number; unidades_pendientes: number
    detalle: Array<{ numero: string; fecha: string; cliente: string | null; producto: string; glosa: string | null; salida: number; devuelto: number; pendiente: number }> }
  terceros: { guias: number; sin_retorno: number; kg_enviado: number; kg_retornado: number
    detalle: Array<{ numero: string; fecha: string; proveedor: string | null; bodega: string; lotes: string | null; kg: number; kg_retorno: number
      ultima: string | null; lotes_retorno: string | null }> }
}

export interface InvStockRow {
  bodega: string; kind: InvKind; producto: string; glosa: string | null; lote: string | null; ot: string | null; cliente: string | null
  unidad: string | null; qty: number; kg: number; kg_conocido: boolean; fecha_ingreso: string | null; fecha_origen: string | null
  dias_bodega: number | null; dias_origen: number | null; inferido: number; foto: number; capas: number
}
export interface InvStock {
  corte: string | null; dirty: boolean; snapshot_cutoff: string | null; total: number
  totales: { kg: number; kg_libre: number; kg_comprometido: number; claves: number; claves_inferidas: number; claves_sin_peso: number }
  filas: InvStockRow[]
}
export interface InvStockFilters { bodegas?: string[]; kinds?: InvKind[]; q?: string; estado?: '' | 'libre' | 'comprometido'; min_dias?: number
  orden?: 'kg' | 'edad' | 'qty'; limit?: number; offset?: number; ambito?: 'apt' }

export interface InvDwell {
  desde: string; hasta: string; corte: string; model_from: string | null
  por_bodega: Array<{ bodega: string; kind: InvKind; stage: number; consumos: number; kg: number; prom_dias: number | null; prom_dias_kg: number | null
    p50: number | null; p90: number | null; max: number | null; pct_sin_fecha: number | null; prom_origen: number | null }>
  por_destino: Array<{ bodega: string; destino: InvClase; consumos: number; kg: number; prom_dias: number | null; prom_origen: number | null }>
  distribucion: Array<{ bodega: string; rango: string; consumos: number; kg: number }>
  antiguedad_stock: Array<{ bodega: string; rango: string; claves: number; kg: number }>
  mas_antiguos: Array<{ bodega: string; producto: string; glosa?: string | null; lote: string | null; qty: number; kg: number; fecha_ingreso: string; dias: number; fecha_origen: string | null }>
  etapas: Array<{ origen: InvClase | null; origen_bodega: string | null; bodega: string; destino: InvClase; consumos: number; kg: number
    prom_bodega: number | null; prom_origen: number | null }>
}

export interface InvFlow {
  desde: string; hasta: string
  bodegas: Array<{ code: string; kind: InvKind; stage: number }>
  traspasos: Array<{ origen: string; destino: string; docs: number; lineas: number; kg: number; reasignadas: number; dias_en_origen: number | null }>
  ingresos: Array<{ clase: InvClase; bodega: string; lineas: number; kg: number }>
  salidas: Array<{ clase: InvClase; bodega: string; lineas: number; kg: number }>
  reasignaciones: Array<{ origen: string; destino: string; numero: string; fecha: string; producto: string; glosa?: string | null; lote_origen: string | null
    lote_destino: string | null; qty: number; kg: number }>
}

export interface InvTraceMove {
  id: number; fecha: string; side: 'E' | 'S'; clase: InvClase; tipodocto: string; bodega: string; kind: InvKind; stage: number; numero: string
  producto: string; glosa: string | null; cantidad: number; unidad: string | null; kg: number | null; lote: string | null; num_rel: string | null
  razon_social: string | null; doc_rel: string | null; ref_numero: string | null; comentario: string | null
}
export interface InvTrace {
  q: string; encontrado: boolean; lotes?: string[]; lotes_buscados?: string[]; lotes_origen?: string[]; lotes_derivados?: string[]
  ops?: string[]; truncado?: boolean
  movimientos?: InvTraceMove[]
  enlaces?: Array<{ out_id: number; in_id: number; qty: number; origen: string; destino: string; lote_origen: string | null; lote_destino: string | null
    numero: string; fecha: string }>
  etapas?: Array<{ bodega: string; kind: InvKind; stage: number; primera: string; ultima: string; entradas_kg: number; salidas_kg: number
    entradas: number; salidas: number }>
  saldo?: Array<{ bodega: string; producto: string; lote: string | null; qty: number; kg: number; fecha_ingreso: string | null; inferido: number }>
  estadia?: Array<{ bodega: string; consumos: number; prom_dias: number | null; max_dias: number | null }>
}

export interface InvStatus {
  can_load: boolean
  state: InvStateInfo
  cobertura: Array<{ side: 'E' | 'S'; desde: string; hasta: string; filas: number; dias: number }>
  huecos: Array<{ side: 'E' | 'S'; desde: string; hasta: string }>
  cargas: Array<{ id: string; side: 'E' | 'S' | 'STOCK'; file_name: string; status: string; desde: string | null; hasta: string | null
    cutoff: string | null; filas: number; total: number; excluidas: Record<string, number>; reemplazadas: number | null
    applied_at: string | null; created_at: string }>
}

export interface InvCatalogs {
  can_load: boolean
  bodegas: Array<{ code: string; name: string; kind: InvKind; stage: number; auto: boolean; movimientos: number }>
  tipos: Array<{ tipodocto: string; clase: InvClase; auto: boolean; movimientos: number }>
}

export type InvCheckState = 'OK' | 'AVISO' | 'FALLA' | 'SIN_DATOS'
export interface InvVerify {
  ok: number; total: number; corte: string | null; desde: string | null; model_from: string | null; snapshot_cutoff: string | null
  checks: Array<{ id: string; titulo: string; valor: number | null; meta: number | null; unidad: string | null; estado: InvCheckState; detalle: string }>
  cuadre: Array<{ bodega: string; kind: InvKind; lineas: number; saldo_inicial_foto: number; saldo_inicial_inferido: number
    entradas_archivo: number; entradas_modelo: number; salidas_archivo: number; salidas_modelo: number
    saldo_calculado: number; saldo_modelo: number; diferencia: number; ok: boolean }>
}

// APT en tres almacenes (647 · 540 · ST): contratos / OT
export type AptAlmacen = '647' | '540' | 'ST'
export interface InvCacheInfo { al_dia: boolean; built_at: string }

export interface InvContratoFila {
  ot: string; cliente: string | null; productos: number; lotes: number; guias: number
  ingresado_kg: number; despachado_kg: number; avance_pct: number | null; stock_kg: number; stock_qty: number
  stock_647_kg: number; stock_540_kg: number; stock_st_kg: number; dias_stock: number | null; a_tiempo_pct: number | null
  primer_ingreso: string | null; ultimo_ingreso: string | null; ultima_salida: string | null; fecha_entrega: string | null
}
export interface InvContratos { corte: string | null; cache?: InvCacheInfo; contratos: InvContratoFila[] }
// Cant_Contrato del ERP por OT raíz en kg (sin_peso: líneas sin peso unitario; sin_cantidad: Cant_Contrato vacío en el ERP; ninguna suma kg)
export interface InvContratado { corte: string | null; ots: { ot: string; kg: number; lineas: number; sin_peso: number; sin_cantidad?: number }[] }
// La misma fila desglosada por OT + producto (código y glosa)
export type InvContratoProductoFila = Omit<InvContratoFila, 'productos'> & { producto: string; glosa: string | null; unidad: string | null
  // Unidades por bodega (cachés anteriores no las traen: entonces se usa stock_qty)
  stock_647_qty?: number; stock_540_qty?: number; stock_st_qty?: number }
export interface InvContratosProducto { corte: string | null; cache?: InvCacheInfo; filas: InvContratoProductoFila[] }

export interface InvAptResumen {
  corte: string | null; cache?: InvCacheInfo
  almacenes: Array<{ almacen: AptAlmacen; stock_kg: number; kg_libre: number; kg_comprometido: number; claves: number; ots: number
    dias_pond: number | null; antiguedad: Record<'0-30' | '31-60' | '61-90' | '>90' | 'sin fecha', number>
    ingresado_kg: number; despachado_kg: number; ingresado_kg_30: number; despachado_kg_30: number; guias_30: number }>
  top_ot: InvContratoFila[]
}

export interface InvContratoProducto {
  producto: string; glosa: string | null; unidad: string | null; lotes: string[]; guias: number
  ingresado: number; producido: number; despachado: number; otras_salidas: number; diferencia: number
  stock_647: number; stock_540: number; stock_st: number; stock: number; stock_kg: number; inferido: number
  ingresado_kg: number; despachado_kg: number; ultimo_ingreso: string | null; ultima_salida: string | null; dias_apt: number | null
}
export interface InvContratoTms { dispatch_id: string; numero: string | null; estado: string | null; programado: string | null
  salida: string | null; llegada: string | null; placa: string | null; conductor: string | null }
// Ítems del contrato según el Actualizable del ERP (aunque no tengan movimientos en el APT)
export interface InvContratoLineas {
  ot: string
  corte: string | null
  lineas: Array<{ item: string; documento: string; secuencia: number; producto: string; glosa: string | null; unidad: string | null; peso_unit?: number | null; familia?: string | null; subfamilia?: string | null
    contratado: number; despachado: number; pendiente: number; estado: string | null; guias: number | null; fecha_contrato: string | null; ultimo_despacho: string | null }>
}

export interface InvContrato {
  ot: string; corte: string | null; encontrado: boolean; stock_al_dia?: boolean
  resumen?: { cliente: string | null; ingresado_kg: number; despachado_kg: number; otras_salidas_kg: number; avance_pct: number | null
    guias: number; productos: number; lotes: number; primer_ingreso: string | null; ultimo_ingreso: string | null; ultima_salida: string | null
    fecha_entrega_min: string | null; fecha_entrega_max: string | null; a_tiempo_pct: number | null
    stock_kg: number; stock_647_kg: number; stock_540_kg: number; stock_st_kg: number }
  productos?: InvContratoProducto[]
  lotes?: Array<{ lote: string; lineas: number; ingresado_kg: number; despachado_kg: number }>
  guias?: Array<{ numero: string; fecha: string; almacen: AptAlmacen; cliente: string | null; lineas: number; cantidad: number; kg: number
    fecha_entrega: string | null; a_tiempo: boolean | null; tms: InvContratoTms | null }>
  sospechosos?: Array<{ ot: string; lotes: string[]; lineas: number }>
}

// Estadía por contrato / OT, ID (glosa) o cliente
export type InvDwellDim = 'ot' | 'producto' | 'cliente'
export interface InvDwellDimRow {
  key: string; glosa: string | null; unidad: string | null; cliente: string | null; ots: number
  salidas: number; kg_salidas: number; kg_despachado: number; prom_dias: number | null; prom_dias_kg: number | null
  p50: number | null; p90: number | null; max: number | null; prom_origen: number | null
  stock_kg: number; stock_qty: number; claves: number; stock_dias: number | null; stock_dias_max: number | null; stock_kg_60: number
}
export interface InvDwellDimResult {
  dim: InvDwellDim; ambito: 'apt' | 'todas'; ot: string | null; desde: string; hasta: string; corte: string; total: number
  cache?: InvCacheInfo; filas: InvDwellDimRow[]
}

// Estadía por contrato y bodega (inv_estadia_contratos): stock actual, estadía ponderada y % del stock con más de 60 días
export interface InvEstadiaContrato {
  contrato: string | null; lote: string | null; ot: string | null; cliente: string | null; bodega: string; almacen: AptAlmacen
  stock_kg: number; stock_qty: number; kg_conocido: boolean; estadia: number | null; pct_nd: number | null; pct_60: number | null; kg_60: number
}
export interface InvEstadiaContratos { corte: string; filas: InvEstadiaContrato[] }

// Contratos u OT ocultos del modelo APT por errores del sistema (inv_contratos_ocultos)
export interface InvOculto { codigo: string; motivo: string; fecha: string; usuario: string | null; stock_kg: number }
export interface InvOcultos { puede_editar: boolean; filas: InvOculto[] }

// Kardex de una OT en el APT: ingresos, salidas y saldo acumulado
export interface InvKardexMov {
  fecha: string; tipo: string; clase: InvClase; numero: string; almacen: AptAlmacen; bodega: string; producto: string; glosa: string | null
  unidad: string | null; lote: string | null; tercero: string | null; interno: boolean; entrada: number | null; salida: number | null
  kg_entrada: number | null; kg_salida: number | null; saldo_kg: number; saldo_qty: number
}
export interface InvKardex {
  ot: string; producto: string | null; lineas: number; truncado: boolean; corte: string | null
  totales: { ingreso_kg: number; salida_kg: number; ingreso_qty: number | null; salida_qty: number | null; internos: number }
  serie: Array<{ fecha: string; ingreso_kg: number; salida_kg: number; saldo_kg: number }>
  movimientos: InvKardexMov[]
}

// Sinceramiento APT: stock que físicamente no existe, transferido al almacén virtual SF (inv_sinc)
export type SincMotivo = 'DESPACHADO_SIN_GUIA' | 'SALDO_INICIAL_INFERIDO' | 'ERROR_DIGITACION' | 'MERMA_NO_UBICADO'
export type SincEstado = 'PROPUESTA' | 'AUTORIZADA' | 'RECHAZADA' | 'ANULADA' | 'REVERTIDA' | 'REGULARIZADA'
export interface InvSincLinea { bodega: string; producto: string; glosa: string | null; lote: string; unidad: string | null; cantidad: number; peso_unit: number | null; kg: number; en_sf: number }
export interface InvSinc {
  id: number; numero: string; ot: string; cliente: string | null; motivo: SincMotivo; observacion: string; estado: SincEstado
  propuesto_por: string; propuesto_at: string; proponente: string | null; decidido_at: string | null; decisor: string | null; decision_motivo: string | null
  autorizado_at: string | null; autorizador: string | null; revertido_at: string | null; revertidor: string | null; revertido_motivo: string | null
  regularizado_at: string | null; bloque: string | null; directo: boolean; lineas: InvSincLinea[]
}
export interface InvSincList { uid: string | null; puede_proponer: boolean; puede_autorizar: boolean; rebuilt_at: string | null; filas: InvSinc[] }
// Resultado de inv_sinc_transferir (una OT o un bloque); directo = la Jefatura propone y autoriza
export interface InvSincTransferencia { success: true; bloque: string | null; directo: boolean; sin_stock: string[]
  actas: Array<{ id: number; numero: string; ot: string; estado: SincEstado; lotes: number; kg: number }> }
export type InvSincPropuesta = { ot: string; cliente?: string | null; motivo: SincMotivo; observacion: string
  lineas: Array<{ bodega: string; producto: string; glosa: string | null; lote: string; unidad: string | null; cantidad: number; peso_unit: number | null }> }

// Reporte de toneladas recepcionadas y despachadas del APT por período (inv_reporte_tn); pesos en kg
// Detalle de reprocesos (documentos ERP «ERROR DE CONTRATO», lote -E) del reporte de toneladas
export interface InvReprocesoDoc {
  ot: string | null; documento: string; producto: string; glosa: string | null; unidad: string | null; cliente: string | null
  fecha_contrato: string | null; estado: string | null; contratado: number | null; despachado_erp: number | null; pendiente: number | null
  prod_cant: number; prod_kg: number; desp_cant: number; desp_kg: number; guias: string | null
}
export interface InvReprocesoMov {
  fecha: string; tipo: 'PRODUCCION' | 'DESPACHO'; bodega: string; numero: string; ot: string | null; documento: string
  producto: string; glosa: string | null; cantidad: number; unidad: string | null; kg: number
}
export interface InvReporteTnReprocesos { success: true; desde: string; hasta: string; almacen: string | null; ot: string | null; documentos: InvReprocesoDoc[]; movimientos: InvReprocesoMov[] }

export interface InvReporteTnContrato {
  ot: string | null; contrato: string | null; documentos: number | null; fecha_contrato: string | null; cliente: string | null
  rec_kg: number; prod_kg: number; tras_kg: number; dev_kg: number; otros_kg: number; desp_kg: number; guias: number; sin_peso: number; rec_lineas?: number
  ingresado_total_kg: number | null; despachado_total_kg: number | null; stock_kg: number | null; avance_pct: number | null; fecha_entrega: string | null
  /** Desglose (on-prem): devolución probable (fuera de otros_kg); reproceso -E y garantía -G (dentro de prod_kg/desp_kg) */
  dev_prob_kg?: number; prod_rep_kg?: number; prod_gar_kg?: number; desp_rep_kg?: number; desp_gar_kg?: number; rep_lineas?: number
}
export interface InvReporteTn {
  desde: string; hasta: string; almacen: string | null; corte: string | null
  totales: { rec_kg: number; prod_kg: number; tras_kg: number; dev_kg: number; otros_kg: number; desp_kg: number; guias: number
    ots_rec: number; ots_desp: number; sin_peso_rec: number; sin_peso_desp: number
    dev_prob_kg?: number; prod_rep_kg?: number; prod_gar_kg?: number; desp_rep_kg?: number; desp_gar_kg?: number; ots_rep?: number }
  dias: Array<{ fecha: string; rec_kg: number; desp_kg: number }>
  contratos: InvReporteTnContrato[]
}
