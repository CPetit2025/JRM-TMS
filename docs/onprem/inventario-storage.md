# Inventario de Storage para la migración on-prem (JRM TMS)

Fecha: 7-dic-2026 · Rama `onprem/base` · Análisis de solo lectura (no se ejecutó nada contra bases ni contra la nube).

- Nube: `https://eojfsbogysifxrlrnjvx.supabase.co`
- Local: `http://10.30.100.13:8000` (es el `NEXT_PUBLIC_SUPABASE_URL` que escribe `onprem/instalar.ps1:60`)
- `onprem/copiar-produccion.ps1` copia `public` completo + datos de `auth.users`, `auth.identities` y `storage.buckets`.
  **No copia** `storage.objects` (ni filas ni archivos) **ni las políticas de `storage.objects`**.

---

## 0. Resumen ejecutivo

| Tema | Conclusión |
|---|---|
| ¿Hay URLs absolutas a la nube en la base? | **Sí.** Todo lo que sube Mantenimiento a los buckets `evidence` y `signatures` se guarda como URL pública completa (`getPublicUrl`). También `app_versions.installer_url` (bucket `jrm-android-installers`) y, en registros antiguos, posiblemente `dispatch_expenses.receipt_url` y otras columnas *legacy*. El resto de módulos guarda **solo la ruta**. |
| Buckets públicos / privados | Los 6 son **privados** (`public=false`). `evidence` y `signatures` fueron públicos y se cerraron en `20261008020000_production_security_boundaries.sql:160-163`; por eso hoy se leen a través de `/api/files`. |
| Políticas a recrear | Las ~30 políticas de `storage.objects` (+1 en `storage.buckets`) definidas en 14 migraciones (lista en §3). No vienen en el volcado de `public`; además `DROP SCHEMA public CASCADE` del script de copia las borraría si existieran, porque dependen de funciones de `public`. Hay que recrearlas **después de cada copia**. |
| Otros buckets detectados en el código | `caja_receipts` (migración `20260929090000_caja_c1_aprobacion_gastos.sql:846`) y `jrm-android-installers` (público, lo crea `scripts/publish-apk.cjs:18,55`). No están en la lista de 6: verificar si existen en la nube. |
| Dueño (`owner_id`) de los objetos | Se pierde si se sube con service_role. La política de `evidence`/`signatures` lo usa (`security_maintenance_object_site`, `p_owner = auth.uid()`). Hay que restaurarlo (§4.6). |

---

## 1. Inventario por bucket

Leyenda de lectura: **SU** = `createSignedUrl(s)` con la sesión del usuario (respeta RLS); **SU-admin** = firmada con service_role en el servidor; **DL** = `download`; **PU** = `getPublicUrl`.

### 1.1 `driver_evidence` — privado
Creado en `supabase/migrations/000162_secure_tracking.sql:359-361` (`public=false`, 10 MB, imágenes); tipos ampliados (PDF, audio, HEIC) en `20260929170000_evidencias_app_conductor.sql:22-26`.

Rutas: `{uid}/{dispatch}/{request}/{op}-N.ext`, `{uid}/{dispatch}/gastos/...`, `{uid}/{dispatch}/guias/...`, `{uid}/{viaje|sin-viaje}/fallas/...`, `{uid}/tercero/{dispatch}/...`, `tercero/{dispatch}/...` (portal de terceros, con service_role). Algunos nombres conservan el nombre original del archivo (espacios, acentos): **codificar cada segmento** al migrar.

| Sube | Archivo:línea |
|---|---|
| Entregas/rechazos/odómetro por parada (app) | `src/lib/route-point-sync.ts:144,157,168,196,227,268` |
| Foto de odómetro | `src/lib/odometer.ts:16` |
| Gastos (app) | `src/app/app/(app)/gastos/page.tsx:90,175`; offline `src/lib/offline/useSync.ts:23` |
| Guías de liquidación (app) | `src/app/app/(app)/liquidacion/page.tsx:77` |
| Fallas: fotos y audio (app) | `src/app/app/(app)/fallas/page.tsx:51,58` |
| Anticipos / evidencia genérica | `src/lib/caja.ts:151` (usado por `anticipos/page.tsx`) |
| Guías de cierre de terceros | `src/components/documentos/GuidesClosureTab.tsx:230` |
| Portal de terceros (service_role) | `src/app/api/tercero/[token]/route.ts:51,83` |

| Lee | Archivo:línea | Método |
|---|---|---|
| Revisión de conformidad de entrega | `src/components/delivery/DeliveryReview.tsx:44` | SU |
| Helper común `receiptUrl` (ruta sin prefijo ⇒ `driver_evidence`) | `src/lib/caja.ts:77-90` | SU |
| Usuarios de `receiptUrl` | `EvidenceGallery.tsx:40`, `useDispatchFiles.ts:29`, `useDispatchCosts.ts:27`, `ExpenseReview.tsx:34`, `caja/anticipos/page.tsx:92`, `flota/reporte-unidad/page.tsx:101`, `flota/reporte-unidad/[plate]/[date]/page.tsx:48`, `DispatchTrackingDashboard.tsx:212`, `(dashboard)/evidencia/page.tsx:18` | SU |
| Portal público de seguimiento | `src/app/api/tracking/documento/route.ts:48` (bucket lo decide `get_public_tracking_document`) | SU-admin |

Además, muchas RPC validan `EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id='driver_evidence' AND name=...)` (p. ej. `20261007130000_delivery_conformity.sql:123,240`, `20261231610000_tms_km_odometro_factura_flete.sql:95`, `20261219090000_odometro_manual_parada_checklist.sql:19,51`). **Sin las filas de `storage.objects` esas operaciones fallan** (validar entrega, cerrar odómetro, etc.).

### 1.2 `evidence` — privado (antes público)
No se crea en migraciones (se creó desde el panel); se cerró en `20261008020000_production_security_boundaries.sql:160-161` (`public=false`, 15 MB, jpeg/png/webp/pdf).

Rutas: `inspecciones/{placa}/...`, `documentos/unidades/...`, `documentos/conductores/...`, `multas/...`, `ot/{work_order_id}/...`, `ot/{id}/reports/{PREVIO|CIERRE}/...pdf`.

| Sube | Archivo:línea | Qué guarda en la base |
|---|---|---|
| Foto de ítem de inspección | `src/app/(dashboard)/mantenimiento/checklists/page.tsx:202-204` | **URL pública absoluta** → `inspection_results.photo_url` (vía RPC `submit_inspection`) |
| Documentos de unidad / conductor / multas | `src/app/(dashboard)/mantenimiento/documentos/page.tsx:190-195` (`uploadFile`) | **URL absoluta** → `vehicle_documents.file_url` (:212), `driver_documents.file_url` (:241), `traffic_fines.evidence_url` (:272) |
| Evidencia de OT | `src/app/(dashboard)/mantenimiento/gestor-ot/page.tsx:547-550` | **URL absoluta** añadida a `maintenance_work_orders.evidence_urls` (jsonb array) |
| Informe PDF de OT | `gestor-ot/page.tsx:445` | **Solo ruta**: `maintenance_work_order_reports.storage_path` + `storage_bucket='evidence'` |

| Lee | Archivo:línea | Método |
|---|---|---|
| Enlaces a las URLs guardadas | `checklists/page.tsx:165`, `documentos/page.tsx:124`, `gestor-ot/page.tsx:790` vía `protectedFileHref` | PU guardada → `/api/files` |
| Informe PDF | `gestor-ot/page.tsx:808` (`getPublicUrl` en el momento, con el host actual) → `protectedFileHref` | PU → `/api/files` |
| Redirector | `src/app/api/files/route.ts:16` (solo buckets `evidence` y `signatures`) | SU (302 a URL firmada) |

**Clave:** `src/lib/protected-files.ts:5-9` solo convierte a `/api/files` las URLs cuyo **origen coincide con `NEXT_PUBLIC_SUPABASE_URL`**. Si la URL guardada sigue apuntando a `eojfsbogysifxrlrnjvx.supabase.co`, el enlace se deja tal cual y el navegador irá a la nube (que además responde 400/404 porque el bucket ya no es público). Por eso hay que reescribir.

### 1.3 `signatures` — privado (antes público)
No se crea en migraciones; se cerró en `20261008020000_production_security_boundaries.sql:162-163` (2 MB, imágenes).

| Sube | Archivo:línea | Qué guarda |
|---|---|---|
| Firma del administrador | `src/app/(dashboard)/configuracion/page.tsx:100-110` (raíz: `admin_signature_{ts}.ext`, `upsert:true`) | **URL absoluta** → `system_settings.value` con `key='admin_signature_url'` (:67) |
| Firma del inspector | `src/app/(dashboard)/mantenimiento/checklists/page.tsx:233-235` (`inspecciones/{placa}/...-firma.png`) | **URL absoluta** → `inspections.signature_url` (RPC `submit_inspection`, `20260927180000_f6_inspecciones.sql:212-217`) |

| Lee | Archivo:línea | Método |
|---|---|---|
| Vista de firmas | `configuracion/page.tsx:308`, `checklists/page.tsx:170` → `/api/files` | SU |
| Firma en liquidación de alquiler | `src/app/api/flota/liquidacion-firma/route.ts:19-25`: toma la URL de `lease_setting('admin_signature_url')`, corta por `/signatures/` (independiente del host) | DL con service_role |

### 1.4 `dispatch_documents` — privado
Creado en `20260929200000_documentario_f3.sql:90-95` (15 MB; pdf, excel, csv, imágenes). Rutas: `{dispatch_id}/{uuid}-{nombre}`, `{dispatch_id}/packing/{uid}/...`, `{dispatch_id}/evidencia/{uid}/...`.

| Sube | Archivo:línea | Qué guarda (solo ruta) |
|---|---|---|
| Asistente documentario | `src/app/(dashboard)/despacho/documentos/page.tsx:530,826` | `dispatch_documents.file_path` (RPC `register_dispatch_document` / `register_signed_packing_list`) |
| Cierre de guías | `src/components/documentos/GuidesClosureTab.tsx:213,230` | `dispatch_documents.file_path` |
| Evidencias del detalle de despacho | `src/components/despacho/detalle/EvidenciasTab.tsx:142` | `dispatch_evidence.file_path` |

Lectura: `receiptUrl(supabase, 'dispatch_documents/'+path)` en `despacho/documentos/page.tsx:235`, `TripDocuments.tsx:42`, `DispatchDocumentarySettlement.tsx:64`; portal público `api/tracking/documento/route.ts:48`. Todo SU / SU-admin. RPCs con `EXISTS storage.objects`: `20261231160200_documents_missing_indice_storage.sql`, `20261013120000_settlement_documents.sql:51` (lee `metadata` del objeto: tamaño/mimetype), `20261122090000_...:96`.

### 1.5 `outsourcing` — privado
Creado en `20261227090000_transport_outsourcing.sql:215` (10 MB; pdf, png, jpeg). Ruta: `{transport_outsourcing.id}/{uuid}.ext`.

| Sube | Archivo:línea | Qué guarda (solo ruta) |
|---|---|---|
| Wizard de solicitud | `src/components/despacho/OutsourcingRequest.tsx:147` | `attachments[].path` dentro del jsonb de especificación de `transport_outsourcing` (validado en `20261228090000_outsourcing_wizard_v2.sql:116-117`) |
| Etapas | `src/app/(dashboard)/despacho/tercerizaciones/page.tsx:80` | `transport_outsourcing_events.evidence`, `transport_outsourcing_quotes.evidence` |

Lectura: `OutsourcingRequest.tsx:118` (`createSignedUrls` + HEAD), `:192`; `tercerizaciones/page.tsx:69`. Todo SU.

### 1.6 `audit_findings` — privado
Creado en `20261226090000_hallazgos_auditoria.sql:241-243` (10 MB, imágenes). Ruta: `{finding_id}/{ANTES|DESPUES}/{uid}/{uuid}.ext`.

Sube: `src/lib/audit-findings.ts:96` → `audit_finding_evidence.file_path` (solo ruta). Lee: `audit-findings.ts:103`, `audit-findings-pdf.ts:153` (SU).

### 1.7 Fuera de la lista de 6 (verificar)
- `caja_receipts` (privado, `20260929090000_caja_c1_aprobacion_gastos.sql:846-858`). Sube `src/lib/caja.ts:66`; guarda `"caja_receipts/{uid}/{fecha}/{uuid}.ext"` (ruta con prefijo de bucket) en `dispatch_expenses.receipt_url` / gastos de caja. Si existe en la nube, **hay que migrarlo también**.
- `jrm-android-installers` (público, creado por `scripts/publish-apk.cjs:55`). Guarda URL pública absoluta en `app_versions.installer_url` (:83,93). Ojo: `AppUpdateNotice.tsx:25-29` solo acepta `https:`; una URL `http://10.30.100.13:8000/...` sería descartada. Decidir si se migra o se deja apuntando a la nube.

---

## 2. Columnas que guardan referencias a archivos

### 2.1 Guardan URL absoluta (confirmado por el código)

| Tabla.columna | Bucket | Origen |
|---|---|---|
| `system_settings.value` (`key='admin_signature_url'`) | signatures | `configuracion/page.tsx:110,67` |
| `inspections.signature_url` | signatures | `checklists/page.tsx:235` |
| `inspection_results.photo_url` | evidence (web) / ruta de driver_evidence (app) | `checklists/page.tsx:204` |
| `maintenance_requests.photo_url` | copia de `inspection_results.photo_url` en ítems fallidos (`20260927180000_f6_inspecciones.sql:109-116`) | trigger |
| `vehicle_documents.file_url` | evidence | `documentos/page.tsx:212` |
| `driver_documents.file_url` | evidence | `documentos/page.tsx:241` |
| `traffic_fines.evidence_url` | evidence | `documentos/page.tsx:272` |
| `maintenance_work_orders.evidence_urls` (jsonb array) | evidence | `gestor-ot/page.tsx:550` |
| `app_versions.installer_url` | jrm-android-installers | `scripts/publish-apk.cjs:93` |

### 2.2 Pueden tener URL absoluta en registros antiguos (no verificable desde el código)
`dispatch_expenses.receipt_url` (comentario en `src/lib/caja.ts:56`: "una URL (registros antiguos)"), `expenses.evidence_url`, `evidences.file_url`, `vehicle_lease_contracts.file_url`, `service_quotes.file_url`, `work_order_costs.evidence_url`, `vehicle_incidents.evidence_urls`, `maintenance_requests.audio_url` / `evidence`, `trip_advances.evidence_url`, `driver_checklists.photo_url`, `route_stops_log.photo_url`, `expense_liquidations.photo_url`, `document_liquidations.photo_url`, `vehicle_odometer_logs.photo_url`, `vehicle_maintenance_records.evidence_paths`. Se detectan con la consulta de §2.4.

### 2.3 Guardan solo la ruta (no requieren reescritura)
`dispatch_documents.file_path`, `dispatch_evidence.file_path`, `dispatch_cargos.file_path`, `audit_finding_evidence.file_path`, `maintenance_work_order_reports.storage_path`, `delivery_submissions.photos[]` y `.packing_photos[]`, `delivery_rejections.photos[]`, `unit_odometer_readings.photo_path`, `dispatch_requests.stop_odometer_photo`, `dispatches.start_odometer_photo` / `end_odometer_photo`, `transport_outsourcing` (jsonb `attachments[].path`), `transport_outsourcing_quotes.evidence`, `transport_outsourcing_events.evidence`, `dispatch_expenses.receipt_url` (registros nuevos), `trip_advances.evidence_url` (app).

Nota: `security_maintenance_object_site` (`20261008020000_...:141-153`) compara `split_part(file_url,'/object/public/evidence/',2)`: no depende del host, sigue funcionando antes y después de reescribir.

### 2.4 Descubrimiento (solo lectura, ejecutar en la base LOCAL)
Cuenta, en todas las columnas de texto/jsonb/arrays de `public`, cuántas filas contienen el host de la nube:

```sql
DO $$
DECLARE r record; n bigint;
BEGIN
  FOR r IN
    SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = 'public'
      AND (data_type IN ('text','character varying','json','jsonb') OR udt_name IN ('_text','_varchar'))
      AND table_name IN (SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE')
  LOOP
    EXECUTE format('SELECT count(*) FROM public.%I WHERE %I::text LIKE %L', r.table_name, r.column_name,
                   '%eojfsbogysifxrlrnjvx.supabase.co%') INTO n;
    IF n > 0 THEN RAISE NOTICE '%.% -> % filas', r.table_name, r.column_name, n; END IF;
  END LOOP;
END $$;
```
También conviene distinguir URLs firmadas (`/object/sign/...?token=`) que pudieran haberse guardado: caducan y no sirven ni en la nube; se reportan aparte con `LIKE '%/object/sign/%'`.

### 2.5 Reescritura propuesta (EJECUTAR SOLO EN LA BASE LOCAL)

Requisitos previos: (1) confirmar con `SELECT current_setting('cluster_name'), inet_server_addr();` / el contenedor `supabase-db` que se está en la base local; (2) el prefijo destino debe ser **exactamente** el valor de `NEXT_PUBLIC_SUPABASE_URL` de la app local (hoy `http://10.30.100.13:8000`), o `protectedFileHref` no reconocerá el origen. Como la IP es por DHCP (`docs/onprem/contexto.md:151`), conviene fijarla o usar un nombre DNS **antes** de reescribir; si cambia, habrá que volver a reescribir.

```sql
BEGIN;
-- Prefijos
-- nube : https://eojfsbogysifxrlrnjvx.supabase.co
-- local: http://10.30.100.13:8000

-- system_settings.value: el tipo no está en migraciones (tabla creada a mano). Verificar antes:
--   SELECT pg_typeof(value) FROM public.system_settings LIMIT 1;
-- Si es text:
UPDATE public.system_settings
   SET value = replace(value, 'https://eojfsbogysifxrlrnjvx.supabase.co', 'http://10.30.100.13:8000')
 WHERE value LIKE '%eojfsbogysifxrlrnjvx.supabase.co%';
-- Si es jsonb, usar en su lugar:
-- UPDATE public.system_settings SET value = replace(value::text, 'https://eojfsbogysifxrlrnjvx.supabase.co', 'http://10.30.100.13:8000')::jsonb
--  WHERE value::text LIKE '%eojfsbogysifxrlrnjvx.supabase.co%';

UPDATE public.inspections         SET signature_url = replace(signature_url, 'https://eojfsbogysifxrlrnjvx.supabase.co', 'http://10.30.100.13:8000') WHERE signature_url LIKE 'https://eojfsbogysifxrlrnjvx.supabase.co/%';
UPDATE public.inspection_results  SET photo_url     = replace(photo_url,     'https://eojfsbogysifxrlrnjvx.supabase.co', 'http://10.30.100.13:8000') WHERE photo_url     LIKE 'https://eojfsbogysifxrlrnjvx.supabase.co/%';
UPDATE public.maintenance_requests SET photo_url    = replace(photo_url,     'https://eojfsbogysifxrlrnjvx.supabase.co', 'http://10.30.100.13:8000') WHERE photo_url     LIKE 'https://eojfsbogysifxrlrnjvx.supabase.co/%';
UPDATE public.vehicle_documents   SET file_url      = replace(file_url,      'https://eojfsbogysifxrlrnjvx.supabase.co', 'http://10.30.100.13:8000') WHERE file_url      LIKE 'https://eojfsbogysifxrlrnjvx.supabase.co/%';
UPDATE public.driver_documents    SET file_url      = replace(file_url,      'https://eojfsbogysifxrlrnjvx.supabase.co', 'http://10.30.100.13:8000') WHERE file_url      LIKE 'https://eojfsbogysifxrlrnjvx.supabase.co/%';
UPDATE public.traffic_fines       SET evidence_url  = replace(evidence_url,  'https://eojfsbogysifxrlrnjvx.supabase.co', 'http://10.30.100.13:8000') WHERE evidence_url  LIKE 'https://eojfsbogysifxrlrnjvx.supabase.co/%';
UPDATE public.maintenance_work_orders
   SET evidence_urls = replace(evidence_urls::text, 'https://eojfsbogysifxrlrnjvx.supabase.co', 'http://10.30.100.13:8000')::jsonb
 WHERE evidence_urls::text LIKE '%eojfsbogysifxrlrnjvx.supabase.co%';
-- Legacy (aplicar solo a las columnas que reporte §2.4), mismo patrón; jsonb con ::text/::jsonb, text[] con
--   SET col = (SELECT array_agg(replace(x, '<nube>', '<local>')) FROM unnest(col) x)

-- app_versions.installer_url: NO reescribir sin decidir antes (http no es aceptado por AppUpdateNotice).

-- Verificación dentro de la transacción: repetir §2.4; debe quedar 0 (salvo lo decidido a propósito).
COMMIT;  -- o ROLLBACK si algo no cuadra
```

Ojo con triggers/RLS: ejecutarlo como `postgres` en `psql` del contenedor (sin JWT). Las tablas tienen triggers de auditoría y `updated_at`; revisar `\d+` de cada tabla si no se quiere alterar `updated_at` (opción: `SET LOCAL session_replication_role = replica;` al inicio, que desactiva triggers de usuario en esa transacción).

**Importante:** `copiar-produccion.ps1` reemplaza `public` completo; cada vez que se vuelva a copiar hay que repetir esta reescritura.

---

## 3. Políticas RLS de Storage

### 3.1 ¿Vienen en el volcado?
No. `pg_dump --schema=public` no incluye políticas de `storage.objects` (viven en el esquema `storage`), y `--data-only --table=storage.buckets` solo trae filas de buckets. Además, el paso 3 del script hace `DROP SCHEMA public CASCADE`: como estas políticas llaman funciones de `public` (`has_tms_permission`, `can_view_driver_evidence`, ...), ese `CASCADE` **las eliminaría** aunque se hubieran creado antes. Conclusión: un script `storage-policies.sql` que se ejecute **después de cada copia** (y después de cargar `public`, porque necesita sus funciones).

### 3.2 Políticas vigentes según migraciones (estado final)

| Política | Tabla | Op | Bucket | Definida en |
|---|---|---|---|---|
| `driver_evidence_upload` | objects | INSERT | driver_evidence | `000162_secure_tracking.sql:366` |
| `driver_evidence_read` | objects | SELECT | driver_evidence | `000162_secure_tracking.sql:368` |
| `driver_evidence_delete` | objects | DELETE | driver_evidence | `000162_secure_tracking.sql:371` |
| `driver_evidence_caja_read` | objects | SELECT | driver_evidence | `20260929090000_caja_c1_aprobacion_gastos.sql:859` |
| `driver_evidence_ops_read` | objects | SELECT | driver_evidence | `20260929170000_evidencias_app_conductor.sql:29` |
| `delivery_evidence_no_delete` (RESTRICTIVE) | objects | DELETE | driver_evidence | `20261007130000_delivery_conformity.sql:84` |
| `delivery_evidence_no_overwrite` (RESTRICTIVE) | objects | UPDATE | driver_evidence | `20261007130000_delivery_conformity.sql:86` |
| `delivery_submission_photo_read` | objects | SELECT | driver_evidence | `20261007160000_provider_access_document_roles.sql:374` |
| `signatures_staff_upload/update/delete` | objects | I/U/D | signatures | `000164_storage_write_permissions.sql:9-15` |
| `inspection_signature_read` / `_upload` | objects | S/I | signatures | `20261008020000_production_security_boundaries.sql:175,179` |
| `maintenance_evidence_read` / `_upload` | objects | S/I | evidence | `20261008020000_production_security_boundaries.sql:167,171` |
| `maintenance_evidence_report_read` | objects | SELECT | evidence | `20261225090000_mantenimiento_operacion_integral.sql:577` |
| `security_storage_active` (RESTRICTIVE) | objects | ALL | todos | `20261008020000_production_security_boundaries.sql:182` |
| `tms_admin_full_access` | objects | ALL | todos | `000169_admin_full_access.sql:30` |
| `tms_admin_full_access` | **buckets** | ALL | — | `000169_admin_full_access.sql:33` |
| `dispatch_documents_obj_read` | objects | SELECT | dispatch_documents | `20260929200000_documentario_f3.sql:98` |
| `dispatch_documents_obj_insert` (versión final) | objects | INSERT | dispatch_documents | `20261008000000_dispatch_auditor_packing.sql:38` |
| `packing_list_obj_read` / `packing_list_obj_cleanup` | objects | S/D | dispatch_documents | `20261008000000_dispatch_auditor_packing.sql:43,49` |
| `dispatch_evidence_obj_insert/read/cleanup` | objects | I/S/D | dispatch_documents | `20261122090000_detalle_despacho_evidencias_estimados.sql:71,74,77` |
| `audit_findings_obj_insert/read/cleanup` | objects | I/S/D | audit_findings | `20261226090000_hallazgos_auditoria.sql:246,249,253` |
| `outsourcing_files_read` | objects | SELECT | outsourcing | `20261227090000_transport_outsourcing.sql:216` |
| `outsourcing_files_insert` (versión final) | objects | INSERT | outsourcing | `20261228090000_outsourcing_wizard_v2.sql:238` |
| `caja_receipts_upload/read/delete` | objects | I/S/D | caja_receipts | `20260929090000_caja_c1_aprobacion_gastos.sql:853-858` |

Políticas antiguas eliminadas por migraciones (no recrear): `"Allow public deletes/updates/uploads"`, `"Permitir subida a anon en evidence"` (`000164`), `"Permitir ver a public en evidence"`, `"Public Access"`, `"Permitir subida a autenticados en evidence"` (`20261008020000`).

### 3.3 Fuente recomendada: la nube real (solo lectura)
Las migraciones pueden no reflejar lo creado a mano en el panel. La forma fiable es generar el DDL desde `pg_policies` de la nube con una sesión de solo lectura (mismo patrón de `copiar-produccion.ps1`: `PGOPTIONS=-c default_transaction_read_only=on`):

```sql
SELECT format('DROP POLICY IF EXISTS %I ON %I.%I;%sCREATE POLICY %I ON %I.%I AS %s FOR %s TO %s%s%s;',
  policyname, schemaname, tablename, E'\n', policyname, schemaname, tablename, permissive, cmd,
  array_to_string(roles, ', '),
  CASE WHEN qual IS NOT NULL THEN ' USING (' || qual || ')' ELSE '' END,
  CASE WHEN with_check IS NOT NULL THEN ' WITH CHECK (' || with_check || ')' ELSE '' END)
FROM pg_policies WHERE schemaname = 'storage' ORDER BY tablename, policyname;
```
Guardar la salida como `onprem/storage-policies.sql` (revisada a mano), y compararla con la tabla de §3.2. Aplicarla en local como `postgres` (o `supabase_storage_admin`, dueño de `storage.objects` en Supabase autoalojado), al final de `copiar-produccion.ps1`.

---

## 4. Diseño del script de migración de archivos (no escrito todavía)

### 4.1 Forma
- `onprem/migrar-storage.ps1` (envoltorio) + `onprem/migrar-storage.mjs` (Node 20, `fetch` nativo; sin dependencias nuevas).
- El `.ps1` pide **dos** claves con `Read-Host -AsSecureString` (service_role de la nube y del local), las convierte en memoria y las pasa al proceso Node **solo por variables de entorno del proceso hijo** (`$env:` dentro de un bloque y borradas en `finally`), nunca por argumentos (visibles en la lista de procesos) ni a archivo. El `.mjs` no escribe las claves en logs.
- Parámetros: `-Buckets driver_evidence,evidence,...` (por defecto los 6), `-Concurrencia 3` (bajo: en CHI-DES-004 corren los robots del ERP), `-SoloInventario`, `-Reanudar`.
- Salida: carpeta `C:\JRM-OnPrem\storage-migracion\<fecha>\` con `manifiesto.csv` y `errores.csv` (nada en `%LOCALAPPDATA%\JRM-TMS`).

### 4.2 Garantía de solo lectura en la nube
Dos clientes separados:
- `nube`: solo implementa `listar()` (POST `/object/list`, que es lectura) y `bajar()` (GET). Cualquier otro método no existe.
- `local`: implementa `subir()`; antes de cada escritura `assert(new URL(base).host === '10.30.100.13:8000')`.
Encabezados en ambos: `apikey: <clave>` y `Authorization: Bearer <clave>`.

### 4.3 Endpoints
| Paso | Petición |
|---|---|
| Buckets (comparar config) | `GET {base}/storage/v1/bucket` |
| Listar | `POST {nube}/storage/v1/object/list/{bucket}` con cuerpo `{"prefix":"<carpeta>","limit":1000,"offset":N,"sortBy":{"column":"name","order":"asc"}}`. Respuesta: array; elementos con `id = null` son **carpetas** → recursión con `prefix + name + '/'`; los demás son objetos con `metadata.size`, `metadata.mimetype`, `metadata.cacheControl`, `metadata.eTag`. Paginar subiendo `offset` de 1000 en 1000 hasta recibir < 1000. Prefijo raíz: `""`. |
| Bajar | `GET {nube}/storage/v1/object/authenticated/{bucket}/{ruta}` (equivale a `/object/{bucket}/{ruta}` con service_role). Ruta codificada **por segmento**: `ruta.split('/').map(encodeURIComponent).join('/')`. |
| Subir | `POST {local}/storage/v1/object/{bucket}/{ruta}` con `Content-Type: <metadata.mimetype>`, `cache-control: <metadata.cacheControl o max-age=3600>`, `x-upsert: true`, cuerpo = bytes. (`PUT` solo actualiza un objeto existente; con `POST` + `x-upsert` sirve para crear y reintentar.) |
| Verificar | `POST {local}/storage/v1/object/list/{bucket}` (mismo recorrido) y/o `HEAD {local}/storage/v1/object/authenticated/{bucket}/{ruta}` → `content-length`. |

Archivos ≤ 15 MB por los límites de los buckets: se puede bajar a memoria (`arrayBuffer`) y subir sin tocar disco; calcular SHA-256 de los bytes bajados y guardarlo en el manifiesto.

### 4.4 Flujo
1. **Inventario de la nube** (lectura): recorrer cada bucket; escribir `manifiesto.csv` (`bucket, ruta, size, mimetype, eTag`) y totales por bucket (conteo y bytes). Con `-SoloInventario` termina aquí (sirve para estimar tiempo/espacio).
2. **Prevalidación contra el bucket local**: comparar cada objeto con `allowed_mime_types` y `file_size_limit` del bucket local (vienen copiados de la nube). Objetos antiguos subidos antes de las restricciones (p. ej. `evidence` antes de `20261008020000`) serán rechazados por Storage (413/415) aunque se use service_role. Listarlos en `errores.csv`; la solución (relajar temporalmente esos campos en el bucket **local** y restaurarlos exactamente después) se decide aparte, no automática.
3. **Copia**: por objeto, con concurrencia limitada y reintentos con espera (429/5xx): bajar → SHA-256 → subir con `x-upsert`. Con `-Reanudar`, saltar los que ya existen en local con el mismo tamaño.
4. **Verificación**:
   - Conteo y suma de bytes por bucket: nube vs. local (de los listados, y en SQL local `SELECT bucket_id, count(*), sum((metadata->>'size')::bigint) FROM storage.objects GROUP BY 1`; la misma consulta en la nube con sesión de solo lectura).
   - Por objeto: tamaño igual; opcional `-VerificarHash` que vuelve a bajar del local y compara SHA-256.
   - Referencias huérfanas (en local, solo lectura): p. ej. `SELECT file_path FROM public.dispatch_documents d WHERE NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id='dispatch_documents' AND o.name=d.file_path);` y equivalentes para `dispatch_evidence`, `audit_finding_evidence`, `delivery_submissions.photos`, `maintenance_work_order_reports`.
5. Resumen en consola + código de salida ≠ 0 si hubo diferencias.

### 4.5 Orden recomendado de toda la operación
1. `copiar-produccion.ps1` (ya hecho).
2. Recrear políticas de Storage (§3).
3. `migrar-storage.ps1` (archivos).
4. Restaurar `owner_id` (§4.6).
5. Reescribir URLs absolutas (§2.5) y repetir el descubrimiento (§2.4).
6. Prueba funcional: abrir un documento de despacho, una foto de entrega, un adjunto de tercerización, un hallazgo, un documento de unidad (vía `/api/files`) y la firma del administrador.

### 4.6 Dueño de los objetos (`owner_id`)
Al subir con service_role, `storage.objects.owner/owner_id` quedan vacíos. `security_maintenance_object_site` permite leer a quien subió el archivo (`p_owner = auth.uid()::text`), y para rutas `documentos/...`, `multas/...` es el único criterio además del sitio. Propuesta: exportar de la nube en solo lectura `SELECT bucket_id, name, owner, owner_id, created_at FROM storage.objects` (CSV) y, en local, cargarlo en una tabla temporal y hacer `UPDATE storage.objects o SET owner = t.owner, owner_id = t.owner_id FROM tmp t WHERE o.bucket_id = t.bucket_id AND o.name = t.name;` (los UUID de `auth.users` coinciden porque se copiaron tal cual). Esa misma exportación sirve de inventario de referencia para el paso 4.4.

### 4.7 Otras notas
- `onprem/respaldo-diario.ps1:22` respalda el esquema `storage` (metadatos) pero **no los archivos**, que viven en el volumen de Docker del servicio Storage: añadir ese volumen al respaldo.
- Alternativa más rápida para volumen grande: copiar directamente el volumen de archivos no es posible desde la nube (S3 gestionado), así que la API es el camino; para el local, una vez migrado, el respaldo sí puede ser `docker cp`/tar del volumen (`docs/onprem/plan-docker-engine.md:32`).
