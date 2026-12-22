# Guías y retorno documentario (on-prem) — contrato de implementación

Reemplaza el Excel «DESPACHOS» que llena a mano el **Asistente Documentario** (418 filas sep–dic 2026, una por guía:
390 GR `T001-…`, 28 Notas de Despacho `ND99-…`). Solo base LOCAL: parche `onprem/parches/guias-documentarias.sql`
(idempotente, lo aplica `aplicar-parches.ps1` también tras cada copia). Nada a la nube, nada a master.

Decisiones por defecto (el usuario no las fijó): **vendedor** = texto editable con sugerencias del histórico;
**parihuelas y tacos** = enteros opcionales. Unidad de trabajo = **la guía** (no el servicio).

## Tres conceptos distintos (decisión del usuario, 18-dic-2026)

No se mezclan:

1. **Número de guía** (GR `T001-…` / ND `ND99-…`) vinculado al servicio. Se registra en Guías con «Asignar guía»
   (`guias_doc_asignar` → `dispatch_document_references`, mismo formato corto que `link_dispatch_document_numbers`). En
   Documentos de Despacho «Previos a salida» el bloque de números queda **solo consulta** (on-prem) con el botón
   «Asignar en Guías y retorno» → `/despacho/guias?servicio=<request_id>`.
2. **Evidencia** = foto/PDF de la guía firmada: prueba de entrega. La sube el conductor (app) o la oficina, en
   Documentos («Documentación pendiente») o en Guías («Subir guía firmada»), por **el mismo circuito**:
   `settlement_upload_document` (helper compartido `src/lib/documentos/subir-documento-cierre.ts`). GR → bucket
   `driver_evidence` `<uid>/tercero/<despacho>/<uuid>-<nombre>`, pasa por `delivery_submit_core` y queda **por validar**
   por el Supervisor de Transporte; ND → `dispatch_documents` (desde Guías en `<despacho>/guias-evidencia/<guia_key>/…`,
   política `onprem_guias_retorno_*`). Cuenta para el cierre documentario de Documentos (no se sube dos veces). En unidad
   propia sin odómetro de parada la base lo pide: la pantalla lo solicita y llama `dispatch_office_odometer` antes.
   Estados por guía: Sin evidencia / Por validar / Validada / Observada (+ Cargada para ND, No aplica).
3. **Retorno documentario** = el **cargo físico** que llega a la oficina, con fecha («Marcar retornada»: fecha,
   observación y escaneo opcional, fuente `ASISTENTE`). La evidencia **nunca** lo marca: la sincronización ya no produce
   la fuente `CONDUCTOR` (queda en el CHECK por historial). El parche devolvió a `PENDIENTE` las 107 guías que tenían
   `CONDUCTOR` (evento `RETORNO_REVERTIDO` en `guia_doc_evento`; NO_APLICA si eran anteriores al 01/09/2026: 0).

## Datos (esquema `onprem_datos`, sobrevive a la copia de producción)

`onprem_datos.guia_doc` — una fila por guía. PK `guia_key` = `public.guia_doc_key(texto)`: mayúsculas, sin espacios,
serie y número sin ceros a la izquierda (`T001-00006531` → `T001-6531`). Columnas:
`guia` (como la escribe el ERP), `tipo` (`GR`|`ND`), `fecha`, `ot`, `cliente`, `vendedor`, `transportista`,
`modalidad` (`PROPIA`|`TERCERO`|`RECOJO_CLIENTE`|`ENCOMIENDA`|`PEATONAL`|`DIRECTO_PROVEEDOR`|`OTRO`), `placa`, `marca`,
`conductor`, `conductor_doc`, `peso_kg`, `direccion`, `region`, `provincia`, `distrito`, `observacion`, `parihuelas`,
`tacos`, `responsable`, `auditor`, `dispatch_id`, `request_id` (sin FK: `public` se reemplaza en cada copia), `origen`
(`ERP`|`TMS`|`EXCEL`|`MANUAL`), `editados text[]` (campos tocados a mano: la sincronización nunca los pisa),
`confirmada_at`, `confirmada_by`, `retorno_estado` (`PENDIENTE`|`RETORNADA`|`NO_APLICA`), `retorno_fecha`,
`retorno_fuente` (`CONDUCTOR`|`ASISTENTE`|`EXCEL`), `retorno_archivo` (ruta en Storage), `retorno_obs`, `retorno_by`,
`estado_final`, `created_at`, `updated_at`, `updated_by`.

`onprem_datos.guia_doc_incidencia` — `id`, `guia_key`, `tipo` (lista del Excel: `PICKING_CANTIDADES`,
`DESPACHO_INCOMPLETO`, `MATERIAL_DANADO`, `DOCUMENTARIO_ROTULADO`, `FUERA_DE_PLAZO`, `FALTA_AUDITORIA`,
`DIFERENCIA_INVENTARIO`, `OTRO`), `detalle`, `fecha_reporte`, `reportado_por`, `estado` (`ABIERTA`|`CERRADA`),
`cerrada_at`, `cerrada_by`, `created_at`.

`onprem_datos.guia_doc_evento` — historial solo de inserción (`guia_key`, `accion`, `detalle jsonb`, `por`, `at`).

## Funciones (`public`, SECURITY DEFINER, `search_path = public, pg_temp`, EXECUTE solo `authenticated`)

Permisos: lectura `has_tms_read_permission('documentario')`, escritura `has_tms_permission('documentario')`
(los mismos que usa Documentos de Despacho). Errores como `{success:false,error}` en las de escritura.

| Función | Devuelve |
|---|---|
| `guias_doc_sincronizar(p_desde date DEFAULT current_date - 60)` | `{success, nuevas, actualizadas, retornadas}`. Upsert desde ERP (`erp_guia_fechas`, OT de `erp_contract_guias.nro_documento`, peso de `erp_salida_lines`) y TMS (`dispatch_document_references`, `dispatch_documents` GR/ND vigentes, guía del conductor). Completa solo campos NULL y no listados en `editados`. Enlaza `dispatch_id`/`request_id` y trae del TMS cliente, dirección, distrito/provincia/región, placa, marca, conductor, modalidad (propia/tercero/recojo), auditor del Packing List. Retorno automático solo `NO_APLICA` (fuente `AUTO`) para recojo en planta; **no** marca `RETORNADA` (la guía firmada del conductor, `dispatch_cargos`/conformidad, es evidencia). `retornadas` siempre 0. También la llama pg_cron local `guias-doc-sincronizar` cada 15 min. |
| `guias_doc_listar(p_filtros jsonb)` | `GuiasListado` (tipos en `src/lib/documentario/guias-types.ts`). Filtros: `desde`, `hasta`, `cliente`, `vendedor`, `transportista`, `modalidad`, `retorno`, `region`, `texto` (guía/OT/cliente/placa), `solo_sin_confirmar`, `limite` (def. 2000). Incluye `resumen` y `opciones` para los filtros. |
| `guias_doc_guardar(p_guia_key text, p_campos jsonb)` | `{success, fila}`. Campos editables: todos los descriptivos + `estado_final`. Agrega el nombre del campo a `editados`. `p_guia_key` nuevo + `guia` en campos = alta MANUAL. |
| `guias_doc_confirmar(p_guia_keys text[])` | `{success, confirmadas}` |
| `guias_doc_retorno(p_guia_keys text[], p_estado text, p_fecha date, p_archivo text, p_obs text)` | `{success, actualizadas}` (fuente `ASISTENTE`) |
| `guias_doc_incidencia(p_accion text, p_datos jsonb)` | `registrar` (`guia_key`,`tipo`,`detalle`,`fecha_reporte`) o `cerrar` (`id`) → `{success, id}` |
| `guias_doc_faltantes(p_desde date, p_hasta date)` | `[{dispatch_id, request_id, ot, cliente, fecha, guias:[...], missing:[...], status}]` desde `documentary_closures` (lo que falta por servicio) |
| `guias_doc_reporte(p_periodo text, p_fecha date)` | `GuiasReporte`: periodo `SEMANAL` (lun–dom que contiene `p_fecha`), `QUINCENAL` (1–15 o 16–fin), `MENSUAL`. |
| `guias_doc_servicios(p_filtros jsonb)` | `ServiciosListado`. Filtro `request_id` (enlace `?servicio=`) ignora el período. Por servicio: `doc_estado` y `faltantes`/`faltantes_items` con **la misma lógica que Documentos** (`guia_doc_estado_documental`: ruta que ya salió → `settlement_checklist`, estado como `documentary_closure_sync`; ruta `PROGRAMADO` → doc_status de la bandeja: `OBSERVADO` reemisión, `LISTO_SALIDA`, `PENDIENTE`, y lo que `dispatch_documents_missing` reporta para esa solicitud; `donde` = `GUIAS` o `DOCUMENTOS`). Muestra los mismos números que la Torre de Control (referencias, documentos, entrega registrada y parada). Por guía: `externa` (`PROVEEDOR` en recojos, `OTRA_SERIE` si no es T001/ND99, `OTRO_SERVICIO`): visible, cuenta como guía, pero retorno `NO_APLICA` y sin edición ni incidencias; no se guarda en `guia_doc`. `evidencia` (`guia_doc_evidencia`: estado, archivos, si se puede subir y por qué no). |
| `guias_doc_asignar(p_request, p_guias, p_tipo)` / `guias_doc_desasignar(p_request, p_guia_key)` | Asigna/quita números al servicio (y a `dispatch_document_references` si ya tiene ruta). |
| `guias_doc_importar(p_filas jsonb)` | `{success, nuevas, completadas}`. Carga del Excel histórico (`origen EXCEL`): completa campos vacíos, retorno SI → `RETORNADA` (fuente `EXCEL`, fecha NULL), NO → `PENDIENTE`; errores reportados → incidencia `OTRO`. |

Retorno vencido: `PENDIENTE` con más de **3 días** desde `fecha` (constante en SQL y en la UI).

## Interfaz

- Ruta nueva `/despacho/guias` «Guías y retorno», menú Despacho, `show: any('documentario')`.
- Pestañas: **Servicios** (principal: una fila por servicio; el panel muestra por guía «Evidencia» y «Cargo físico»
  por separado, «Subir guía firmada», «Marcar retornada», y los faltantes del cierre con «Resolver en Documentos» para
  lo que no se maneja aquí: Packing List, conformidad, rechazo, reapertura), **Guías sin servicio** (tabla tipo Excel,
  marcar retornada en lote con fecha y escaneo del cargo), **Retorno pendiente**, **Incidencias**, **Reportes**.
- Enlace directo `/despacho/guias?servicio=<request_id>`: pestaña Servicios filtrada a ese servicio con su panel abierto.
- **Reportes** = componente `src/components/documentario/ReporteGuias.tsx` (sin props): periodo semanal/quincenal/
  mensual + fecha, vista previa en pantalla, Excel con `src/lib/excel/reporte-corporativo.ts` y PDF (jsPDF, patrón
  `src/lib/despacho/fr-dt-004.ts`) con vista previa en un modal antes de descargar.
- Sin colores azul/rojo viejos: usar tokens `jrm-*` como las pantallas recientes.

## Importación del histórico

`onprem/importar-despachos-excel.ps1 -Archivo <ruta>`: lee las hojas mensuales (`*2026*`, encabezado en fila 3) con
`exceljs` (ya instalado) y llama `guias_doc_importar` en la base local. Idempotente.
