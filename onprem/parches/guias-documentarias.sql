-- Guías y retorno documentario (on-prem): reemplaza el Excel «DESPACHOS» del Asistente Documentario. Una fila por guía
-- (GR T001-… o Nota de Despacho ND99-…) en onprem_datos (no la borra la copia de producción). Contrato:
-- docs\onprem\guias-documentarias.md y src\lib\documentario\guias-types.ts. Idempotente.
--   guia_doc_key(texto)                       clave normalizada: T001-00006531 → T001-6531
--   guias_doc_sincronizar(p_desde)            upsert desde ERP + TMS, NO_APLICA automático del recojo en planta (pg_cron
--                                             cada 15 min). La guía firmada del conductor es evidencia, NO retorno.
--   guia_doc_evidencia / guia_doc_estado_documental   evidencia por guía y faltantes con la lógica de Documentos
--   guias_doc_listar(p_filtros)               GuiasListado
--   guias_doc_guardar(p_guia_key, p_campos)   edición (marca «editados») o alta MANUAL
--   guias_doc_confirmar(p_guia_keys)          / guias_doc_retorno(...) / guias_doc_incidencia(accion, datos)
--   guias_doc_faltantes(p_desde, p_hasta)     lo que falta por servicio (documentary_closures)
--   guias_doc_reporte(p_periodo, p_fecha)     GuiasReporte semanal / quincenal / mensual
--   guias_doc_importar(p_filas)               carga del Excel histórico (onprem\importar-despachos-excel.ps1)
-- Permisos: leer has_tms_read_permission('documentario'), escribir has_tms_permission('documentario'). Sin sesión de
-- usuario (pg_cron, supabase_admin desde los scripts) no se exige permiso: EXECUTE solo lo tiene authenticated.
-- Fotos/PDF del cargo de retorno: bucket «dispatch_documents», prefijo «[<dispatch_id>/]guias-retorno/<guia_key>/».
BEGIN;

CREATE SCHEMA IF NOT EXISTS onprem_datos;
REVOKE ALL ON SCHEMA onprem_datos FROM PUBLIC, anon, authenticated;

-- ── Clave de guía ────────────────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.guia_doc_key(p text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN v = '' THEN NULL
    WHEN v ~ '^[A-Z0-9]+-[0-9]+$' THEN split_part(v, '-', 1) || '-' || COALESCE(NULLIF(ltrim(split_part(v, '-', 2), '0'), ''), '0')
    ELSE v END
  FROM (SELECT upper(regexp_replace(COALESCE(p, ''), '\s+', '', 'g')) AS v) z;
$$;
GRANT EXECUTE ON FUNCTION public.guia_doc_key(text) TO authenticated, service_role;

-- ── Tablas ───────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS onprem_datos.guia_doc (
  guia_key        text PRIMARY KEY,
  guia            text NOT NULL,
  tipo            text NOT NULL DEFAULT 'GR' CHECK (tipo IN ('GR', 'ND')),
  fecha           date,
  ot              text,
  cliente         text,
  vendedor        text,
  transportista   text,
  modalidad       text CHECK (modalidad IS NULL OR modalidad IN ('PROPIA', 'TERCERO', 'RECOJO_CLIENTE', 'ENCOMIENDA', 'PEATONAL', 'DIRECTO_PROVEEDOR', 'OTRO')),
  placa           text,
  marca           text,
  conductor       text,
  conductor_doc   text,
  peso_kg         numeric(14,3),
  direccion       text,
  region          text,
  provincia       text,
  distrito        text,
  observacion     text,
  parihuelas      integer,
  tacos           integer,
  responsable     text,
  auditor         text,
  dispatch_id     uuid,                -- sin FK: public se reemplaza en cada copia de producción
  request_id      uuid,
  origen          text NOT NULL CHECK (origen IN ('ERP', 'TMS', 'EXCEL', 'MANUAL')),
  editados        text[] NOT NULL DEFAULT '{}',
  confirmada_at   timestamptz,
  confirmada_by   uuid,
  retorno_estado  text NOT NULL DEFAULT 'PENDIENTE' CHECK (retorno_estado IN ('PENDIENTE', 'RETORNADA', 'NO_APLICA')),
  retorno_fecha   date,
  retorno_fuente  text CHECK (retorno_fuente IS NULL OR retorno_fuente IN ('CONDUCTOR', 'ASISTENTE', 'EXCEL')),
  retorno_archivo text,
  retorno_obs     text,
  retorno_by      uuid,
  estado_final    text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid
);
CREATE INDEX IF NOT EXISTS guia_doc_fecha_idx ON onprem_datos.guia_doc (fecha);
CREATE INDEX IF NOT EXISTS guia_doc_dispatch_idx ON onprem_datos.guia_doc (dispatch_id, request_id);
CREATE INDEX IF NOT EXISTS guia_doc_pendiente_idx ON onprem_datos.guia_doc (fecha) WHERE retorno_estado = 'PENDIENTE';
-- Fuente 'AUTO' = NO_APLICA automático (recojo en planta). Tablas creadas antes: ampliar la restricción.
DO $fuente$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'onprem_datos.guia_doc'::regclass AND conname = 'guia_doc_retorno_fuente_v2') THEN
    ALTER TABLE onprem_datos.guia_doc DROP CONSTRAINT IF EXISTS guia_doc_retorno_fuente_check;
    ALTER TABLE onprem_datos.guia_doc ADD CONSTRAINT guia_doc_retorno_fuente_v2
      CHECK (retorno_fuente IS NULL OR retorno_fuente IN ('CONDUCTOR', 'ASISTENTE', 'EXCEL', 'AUTO'));
  END IF;
END $fuente$;
UPDATE onprem_datos.guia_doc SET retorno_fuente = 'AUTO' WHERE retorno_estado = 'NO_APLICA' AND retorno_fuente IS NULL AND dispatch_id IS NOT NULL;
UPDATE onprem_datos.guia_doc SET retorno_fuente = 'EXCEL' WHERE retorno_estado = 'NO_APLICA' AND retorno_fuente IS NULL;

-- Formato único del número (22-dic-2026): se muestra igual en todo el TMS, serie y número sin ceros a la izquierda (T001-7111). El ERP
-- y el Excel lo traen como T001-00007111; el disparador lo unifica venga de donde venga. La clave (guia_key) no cambia.
CREATE OR REPLACE FUNCTION onprem_datos.guia_doc_formato() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_temp AS $$
BEGIN NEW.guia := NEW.guia_key; RETURN NEW; END $$;
DROP TRIGGER IF EXISTS guia_doc_formato ON onprem_datos.guia_doc;
CREATE TRIGGER guia_doc_formato BEFORE INSERT OR UPDATE OF guia, guia_key ON onprem_datos.guia_doc
  FOR EACH ROW EXECUTE FUNCTION onprem_datos.guia_doc_formato();
UPDATE onprem_datos.guia_doc SET guia = guia_key WHERE guia IS DISTINCT FROM guia_key;
-- (fin del formato único)

-- Inicio del control documentario (primer mes del Excel DESPACHOS): las guías anteriores sin retorno registrado
-- pasan a NO_APLICA (fuente AUTO) para no inflar pendientes y vencidas. Solo toca PENDIENTE sin fuente: no pisa lo
-- que fijó el asistente. La llama guias_doc_sincronizar y este parche al aplicarse.
CREATE OR REPLACE FUNCTION public.guia_doc_inicio_control() RETURNS date LANGUAGE sql IMMUTABLE AS $$ SELECT date '2026-09-01' $$;
CREATE OR REPLACE FUNCTION public.guia_doc_aplicar_inicio_control() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n integer;
BEGIN
  UPDATE onprem_datos.guia_doc SET retorno_estado = 'NO_APLICA', retorno_fuente = 'AUTO',
    retorno_obs = coalesce(retorno_obs, 'Anterior al inicio del control documentario (' || to_char(public.guia_doc_inicio_control(), 'DD/MM/YYYY') || ')'),
    updated_at = now()
  WHERE retorno_estado = 'PENDIENTE' AND retorno_fuente IS NULL AND fecha < public.guia_doc_inicio_control();
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

CREATE TABLE IF NOT EXISTS onprem_datos.guia_doc_incidencia (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  guia_key      text NOT NULL REFERENCES onprem_datos.guia_doc (guia_key) ON DELETE CASCADE,
  tipo          text NOT NULL CHECK (tipo IN ('PICKING_CANTIDADES', 'DESPACHO_INCOMPLETO', 'MATERIAL_DANADO', 'DOCUMENTARIO_ROTULADO',
                                              'FUERA_DE_PLAZO', 'FALTA_AUDITORIA', 'DIFERENCIA_INVENTARIO', 'OTRO')),
  detalle       text,
  fecha_reporte date NOT NULL DEFAULT ((now() AT TIME ZONE 'America/Lima')::date),
  reportado_por text,                -- nombre de quien la registró (texto, como en el Excel)
  reportado_by  uuid,
  origen        text,                -- 'EXCEL' para la carga histórica (una por guía, idempotente)
  estado        text NOT NULL DEFAULT 'ABIERTA' CHECK (estado IN ('ABIERTA', 'CERRADA')),
  cerrada_at    timestamptz,
  cerrada_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS guia_doc_incidencia_guia_idx ON onprem_datos.guia_doc_incidencia (guia_key);
CREATE UNIQUE INDEX IF NOT EXISTS guia_doc_incidencia_excel_uq ON onprem_datos.guia_doc_incidencia (guia_key) WHERE origen = 'EXCEL';

CREATE TABLE IF NOT EXISTS onprem_datos.guia_doc_evento (
  id       bigserial PRIMARY KEY,
  guia_key text NOT NULL,
  accion   text NOT NULL,
  detalle  jsonb,
  por      uuid,
  at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS guia_doc_evento_guia_idx ON onprem_datos.guia_doc_evento (guia_key, at);
-- Historial solo de inserción
CREATE OR REPLACE FUNCTION onprem_datos.guia_doc_evento_inmutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'El historial de guías es solo de inserción'; END $$;
DROP TRIGGER IF EXISTS guia_doc_evento_inmutable ON onprem_datos.guia_doc_evento;
CREATE TRIGGER guia_doc_evento_inmutable BEFORE UPDATE OR DELETE ON onprem_datos.guia_doc_evento
  FOR EACH ROW EXECUTE FUNCTION onprem_datos.guia_doc_evento_inmutable();

-- ── Auxiliares (no expuestas) ────────────────────────────────────────────────────────────────────────────────────
-- ¿Hay sesión de usuario? (pg_cron y supabase_admin no la tienen)
CREATE OR REPLACE FUNCTION public.guia_doc_es_usuario() RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT coalesce(current_setting('role', true), '') IN ('anon', 'authenticated');
$$;
CREATE OR REPLACE FUNCTION public.guia_doc_puede(p_escribir boolean) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.guia_doc_es_usuario() THEN RETURN true; END IF;
  PERFORM public.security_assert_active_session();
  IF p_escribir THEN RETURN public.has_tms_permission('documentario'); END IF;
  RETURN public.has_tms_read_permission('documentario');
END $$;
CREATE OR REPLACE FUNCTION public.guia_doc_hoy() RETURNS date LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT (now() AT TIME ZONE 'America/Lima')::date;
$$;
-- Sede: como can_view_dispatch_documents, una guía con despacho solo la ve quien accede a la sede del despacho
CREATE OR REPLACE FUNCTION public.guia_doc_sede_ok(p_dispatch uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT p_dispatch IS NULL OR NOT public.guia_doc_es_usuario()
    OR NOT EXISTS (SELECT 1 FROM public.dispatches d WHERE d.id = p_dispatch AND d.site_id IS NOT NULL AND NOT public.can_access_site(d.site_id));
$$;
-- Storage del cargo: «guias-retorno/…» (sin despacho) solo con el permiso; «<dispatch_id>/guias-retorno/…» además la sede.
-- «<dispatch_id>/guias-evidencia/<guia_key>/…»: Nota de Despacho firmada subida desde Guías (evidencia, la registra
-- settlement_upload_document en dispatch_documents igual que Documentos)
CREATE OR REPLACE FUNCTION public.guia_doc_storage_ok(p_name text, p_escribir boolean) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE
      WHEN p_name LIKE 'guias-retorno/%' THEN true
      WHEN split_part(p_name, '/', 2) IN ('guias-retorno', 'guias-evidencia') THEN EXISTS (
        SELECT 1 FROM public.dispatches d WHERE d.id = public.dispatch_document_folder(p_name)
          AND (d.site_id IS NULL OR public.can_access_site(d.site_id)))
      ELSE false END
    AND CASE WHEN p_escribir THEN public.has_tms_permission('documentario') ELSE public.has_tms_read_permission('documentario') END;
$$;
-- Fecha segura: NULL si el texto no es una fecha válida
CREATE OR REPLACE FUNCTION public.guia_doc_fecha(p text) RETURNS date LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
BEGIN
  IF p IS NULL OR p !~ '^\d{4}-\d{2}-\d{2}$' THEN RETURN NULL; END IF;
  RETURN p::date;
EXCEPTION WHEN others THEN RETURN NULL;
END $$;

-- Fila → JSON con la forma de GuiaDoc
CREATE OR REPLACE FUNCTION public.guia_doc_json(g onprem_datos.guia_doc) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object(
    'guia_key', g.guia_key, 'guia', g.guia, 'tipo', g.tipo, 'fecha', g.fecha, 'ot', g.ot, 'cliente', g.cliente,
    'vendedor', g.vendedor, 'transportista', g.transportista, 'modalidad', g.modalidad, 'placa', g.placa, 'marca', g.marca,
    'conductor', g.conductor, 'conductor_doc', g.conductor_doc, 'peso_kg', g.peso_kg, 'direccion', g.direccion,
    'region', g.region, 'provincia', g.provincia, 'distrito', g.distrito, 'observacion', g.observacion,
    'parihuelas', g.parihuelas, 'tacos', g.tacos, 'responsable', g.responsable, 'auditor', g.auditor,
    'dispatch_id', g.dispatch_id, 'request_id', g.request_id, 'origen', g.origen, 'editados', to_jsonb(g.editados),
    'confirmada_at', g.confirmada_at, 'retorno_estado', g.retorno_estado, 'retorno_fecha', g.retorno_fecha,
    'retorno_fuente', g.retorno_fuente, 'retorno_archivo', g.retorno_archivo, 'retorno_obs', g.retorno_obs,
    'estado_final', g.estado_final,
    'dias_sin_retorno', CASE WHEN g.retorno_estado = 'PENDIENTE' AND g.fecha IS NOT NULL THEN greatest(public.guia_doc_hoy() - g.fecha, 0) END,
    'incidencias_abiertas', (SELECT count(*) FROM onprem_datos.guia_doc_incidencia i WHERE i.guia_key = g.guia_key AND i.estado = 'ABIERTA'),
    'updated_at', g.updated_at);
$$;

-- Resumen (GuiasResumen) de un conjunto de guías
CREATE OR REPLACE FUNCTION public.guia_doc_resumen(p_keys text[]) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH g AS (SELECT * FROM onprem_datos.guia_doc WHERE guia_key = ANY (p_keys)),
  r AS (SELECT count(*) guias, round(coalesce(sum(peso_kg), 0) / 1000.0, 3) peso_tn,
      count(*) FILTER (WHERE retorno_estado = 'RETORNADA') retornadas, count(*) FILTER (WHERE retorno_estado = 'PENDIENTE') pendientes,
      count(*) FILTER (WHERE retorno_estado = 'PENDIENTE' AND fecha IS NOT NULL AND public.guia_doc_hoy() - fecha > 3) vencidas,
      count(*) FILTER (WHERE retorno_estado = 'NO_APLICA') no_aplica, count(*) FILTER (WHERE confirmada_at IS NULL) sin_confirmar,
      count(DISTINCT upper(btrim(cliente))) clientes FROM g)
  SELECT jsonb_build_object('guias', r.guias, 'peso_tn', r.peso_tn, 'retornadas', r.retornadas, 'pendientes', r.pendientes,
    'vencidas', r.vencidas, 'no_aplica', r.no_aplica,
    'pct_retorno', CASE WHEN r.retornadas + r.pendientes > 0 THEN round(r.retornadas * 100.0 / (r.retornadas + r.pendientes), 1) END,
    'sin_confirmar', r.sin_confirmar,
    'incidencias_abiertas', (SELECT count(*) FROM onprem_datos.guia_doc_incidencia i WHERE i.guia_key = ANY (p_keys) AND i.estado = 'ABIERTA'),
    'clientes', r.clientes)
  FROM r;
$$;

CREATE OR REPLACE FUNCTION public.guia_doc_evento(p_key text, p_accion text, p_detalle jsonb) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO onprem_datos.guia_doc_evento (guia_key, accion, detalle, por) VALUES (p_key, p_accion, p_detalle, auth.uid());
$$;

-- Una fila por (servicio, guía) del TMS con los datos del despacho (lógica de fr_dt_004_report)
CREATE OR REPLACE FUNCTION public.guia_doc_tms(p_desde date)
RETURNS TABLE (guia_key text, guia text, tipo text, dispatch_id uuid, request_id uuid, fecha date, ot text, cliente text,
  transportista text, modalidad text, placa text, marca text, conductor text, conductor_doc text, peso_kg numeric,
  direccion text, region text, provincia text, distrito text, auditor text,
  retorno_estado text, retorno_fecha date, retorno_archivo text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH s AS (
    SELECT d.id did, r.transport_request_id rid, d.modalidad dmod, d.carrier_id, d.driver_id, r.document_number doc_parada,
      CASE WHEN d.modalidad = 'TERCERO' THEN 'TERCERO'
           WHEN t.attention_mode = 'RECOJO_CLIENTE' OR upper(btrim(coalesce(d.vehicle_plate, ''))) = 'EXTERNO' THEN 'RECOJO_CLIENTE'
           ELSE 'PROPIA' END modalidad,
      nullif(upper(btrim(CASE WHEN d.modalidad = 'TERCERO' THEN coalesce(nullif(to_jsonb(d)->>'tercero_placa', ''), d.vehicle_plate) ELSE d.vehicle_plate END)), 'EXTERNO') placa,
      CASE WHEN d.modalidad = 'TERCERO' THEN coalesce(d.tercero_conductor, d.driver_name) ELSE d.driver_name END conductor,
      d.tercero_license_number, d.tercero_doc,
      ((coalesce(d.departure_time, d.start_odometer_at, d.tercero_salida_at, d.scheduled_departure)) AT TIME ZONE 'America/Lima')::date fecha,
      t.request_type, t.client_id, t.supplier_id, t.pickup_customer, t.contract_id, t.estimated_weight,
      CASE WHEN t.request_type = 'RECOJO' THEN t.pickup_department ELSE t.delivery_department END region,
      CASE WHEN t.request_type = 'RECOJO' THEN t.pickup_province ELSE t.delivery_province END provincia,
      CASE WHEN t.request_type = 'RECOJO' THEN t.pickup_district ELSE t.delivery_district END distrito,
      CASE WHEN t.request_type = 'RECOJO' THEN t.pickup_address ELSE t.delivery_address END direccion
    FROM public.dispatches d
    JOIN public.dispatch_requests r ON r.dispatch_id = d.id
    JOIN public.transport_requests t ON t.id = r.transport_request_id
    -- Los recojos traen la guía del proveedor (misma serie T001 a veces): no son guías de JRM
    WHERE d.status <> 'CANCELADO' AND coalesce(r.status, '') NOT IN ('CANCELADO', 'RETIRADO') AND t.request_type IS DISTINCT FROM 'RECOJO'
      AND ((coalesce(d.departure_time, d.start_odometer_at, d.tercero_salida_at, d.scheduled_departure)) AT TIME ZONE 'America/Lima')::date >= p_desde),
  -- Números de guía del servicio: referencias, documentos vigentes, guía del conductor y documento de la parada
  n AS (
    SELECT x.did, x.rid, x.num, x.tipo, min(x.prio) prio FROM (
      SELECT s.did, s.rid, ref.document_number num, CASE ref.doc_type WHEN 'NOTA_DESPACHO' THEN 'ND' ELSE 'GR' END tipo, 1 prio
      FROM s JOIN public.dispatch_document_references ref ON ref.dispatch_id = s.did AND ref.request_id = s.rid
      UNION ALL
      SELECT s.did, s.rid, dd.document_number, CASE dd.doc_type WHEN 'NOTA_DESPACHO' THEN 'ND' ELSE 'GR' END, 2
      FROM s JOIN public.dispatch_documents dd ON dd.dispatch_id = s.did AND dd.voided_at IS NULL
        AND dd.doc_type IN ('GUIA_REMISION', 'NOTA_DESPACHO') AND nullif(btrim(dd.document_number), '') IS NOT NULL
        AND (dd.transport_request_id = s.rid OR (dd.transport_request_id IS NULL
             AND (SELECT count(*) FROM public.dispatch_requests q WHERE q.dispatch_id = s.did) = 1))
      UNION ALL
      SELECT s.did, s.rid, btrim(g.g), NULL, 3
      FROM s JOIN LATERAL (SELECT sb.guide_number FROM public.delivery_submissions sb WHERE sb.dispatch_id = s.did AND sb.request_id = s.rid
                           AND nullif(btrim(sb.guide_number), '') IS NOT NULL ORDER BY sb.submitted_at DESC LIMIT 1) sb ON true
      CROSS JOIN LATERAL regexp_split_to_table(sb.guide_number, '[,;/]+|\s+') g(g)
      UNION ALL
      SELECT s.did, s.rid, btrim(g.g), NULL, 4
      FROM s CROSS JOIN LATERAL regexp_split_to_table(coalesce(s.doc_parada, ''), '[,;/]+|\s+') g(g)
    ) x WHERE btrim(x.num) ~ '^[A-Za-z0-9]+-[0-9]+$'
    GROUP BY 1, 2, 3, 4),
  k AS (
    SELECT DISTINCT ON (public.guia_doc_key(n.num)) public.guia_doc_key(n.num) guia_key, upper(btrim(n.num)) guia,
      coalesce(n.tipo, CASE WHEN public.guia_doc_key(n.num) ~ '^N' THEN 'ND' ELSE 'GR' END) tipo, s.*
    FROM n JOIN s ON s.did = n.did AND s.rid = n.rid
    ORDER BY public.guia_doc_key(n.num), n.prio, s.fecha DESC, s.did)
  SELECT k.guia_key, k.guia, k.tipo, k.did, k.rid, k.fecha,
    (SELECT ct.code FROM public.contracts ct WHERE ct.id = k.contract_id),
    coalesce((SELECT cl.business_name FROM public.clients cl WHERE cl.id = k.client_id),
             (SELECT cl.business_name FROM public.contracts ct JOIN public.clients cl ON cl.id = ct.client_id WHERE ct.id = k.contract_id),
             (SELECT su.business_name FROM public.suppliers su WHERE su.id = k.supplier_id), nullif(btrim(k.pickup_customer), '')),
    CASE k.modalidad WHEN 'PROPIA' THEN 'ESTANTERIAS JRM SAC'
                     WHEN 'TERCERO' THEN (SELECT ca.business_name FROM public.carriers ca WHERE ca.id = k.carrier_id) END,
    k.modalidad, k.placa,
    CASE WHEN k.modalidad = 'PROPIA' THEN (SELECT v.brand FROM public.vehicles v WHERE upper(replace(v.plate, ' ', '')) = upper(replace(k.placa, ' ', '')) LIMIT 1) END,
    CASE WHEN k.modalidad <> 'RECOJO_CLIENTE' THEN k.conductor END,
    CASE WHEN k.modalidad = 'TERCERO' THEN coalesce(nullif(btrim(k.tercero_license_number), ''), nullif(btrim(k.tercero_doc), ''))
         WHEN k.modalidad = 'PROPIA' THEN (SELECT coalesce(nullif(btrim(dv.license_number), ''), nullif(btrim(dv.document_number), '')) FROM public.drivers dv WHERE dv.id = k.driver_id) END,
    coalesce(nullif(k.estimated_weight, 0), (SELECT nullif(sum(pl.total_weight_kg), 0) FROM public.wms_packing_releases pl
                                             WHERE pl.transport_request_id = k.rid AND coalesce(pl.status, '') <> 'REEMPLAZADO')),
    k.direccion, upper(k.region), upper(k.provincia), upper(k.distrito),
    coalesce((SELECT upper(dd.auditor_name) FROM public.dispatch_documents dd WHERE dd.dispatch_id = k.did AND dd.doc_type = 'PACKING_LIST'
                AND dd.voided_at IS NULL AND nullif(btrim(dd.auditor_name), '') IS NOT NULL AND coalesce(dd.transport_request_id, k.rid) = k.rid
              ORDER BY dd.uploaded_at DESC LIMIT 1),
             (SELECT upper(pl.auditor_name) FROM public.wms_packing_releases pl WHERE pl.transport_request_id = k.rid
                AND coalesce(pl.status, '') <> 'REEMPLAZADO' AND nullif(btrim(pl.auditor_name), '') IS NOT NULL ORDER BY pl.released_at DESC NULLS LAST LIMIT 1)),
    -- Retorno automático: solo NO_APLICA para el recojo en planta. La guía firmada que sube el conductor (dispatch_cargos,
    -- delivery_conformities) es EVIDENCIA de entrega, no el retorno físico del cargo: ya no marca RETORNADA (18-dic-2026).
    CASE WHEN k.modalidad = 'RECOJO_CLIENTE' THEN 'NO_APLICA' END,
    NULL::date,
    NULL::text
  FROM k;
$$;

-- Datos del ERP por guía (importaciones ACTIVAS): fecha, OT (sub-OT si la hay), cliente y peso
CREATE OR REPLACE FUNCTION public.guia_doc_erp(p_desde date)
RETURNS TABLE (guia_key text, guia text, tipo text, fecha date, ot text, cliente text, peso_kg numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH imp AS (
    SELECT (SELECT id FROM public.erp_imports WHERE kind = 'CONTRATOS' AND status = 'ACTIVA' LIMIT 1) c,
           (SELECT id FROM public.erp_imports WHERE kind = 'SALIDAS' AND status = 'ACTIVA' LIMIT 1) s),
  f AS (
    SELECT DISTINCT ON (public.guia_doc_key(f.guia)) public.guia_doc_key(f.guia) guia_key, upper(btrim(f.guia)) guia, f.fecha
    FROM public.erp_guia_fechas f, imp
    WHERE f.import_id = imp.c AND f.fecha >= p_desde AND public.guia_doc_key(f.guia) ~ '^(T001|ND99)-[0-9]+$'
    ORDER BY public.guia_doc_key(f.guia), f.exacta DESC, f.fecha),
  -- Documentos (OT) de la guía; si figura en una sub-OT (16101-E006) y en la OT madre (16101), vale la sub-OT
  d AS (
    SELECT g.guia_key, g.nro_documento, bool_or(g.nro_documento LIKE '%-%') OVER (PARTITION BY g.guia_key) hay_sub,
      sum(g.cantidad * coalesce(nullif(l.peso_unit, 0), nullif(m.peso_unit, 0))) kg, bool_and(coalesce(nullif(l.peso_unit, 0), nullif(m.peso_unit, 0)) IS NOT NULL) completo,
      min(l.cliente) cliente
    FROM imp JOIN public.erp_contract_guias g ON g.import_id = imp.c
    JOIN f ON f.guia_key = g.guia_key
    LEFT JOIN public.erp_contract_lines l ON l.import_id = g.import_id AND l.nro_documento = g.nro_documento AND l.secuencia = g.secuencia
    LEFT JOIN public.erp_sku_medidas m ON m.cod_producto = l.cod_producto
    GROUP BY g.guia_key, g.nro_documento),
  o AS (
    SELECT d.guia_key, string_agg(d.nro_documento, ' / ' ORDER BY d.nro_documento) ot, min(d.cliente) cliente,
      CASE WHEN bool_and(d.completo) THEN sum(d.kg) END kg
    FROM d WHERE d.nro_documento LIKE '%-%' OR NOT d.hay_sub GROUP BY d.guia_key),
  p AS (
    SELECT public.guia_doc_key(sl.guia) guia_key, abs(sum(sl.cantidad * sl.peso_unitario)) kg
    FROM imp JOIN public.erp_salida_lines sl ON sl.import_id = imp.s
    WHERE sl.peso_unitario IS NOT NULL AND sl.cantidad IS NOT NULL GROUP BY 1)
  SELECT f.guia_key, f.guia, CASE WHEN f.guia_key LIKE 'ND%' THEN 'ND' ELSE 'GR' END, f.fecha, o.ot, o.cliente,
    round(coalesce(nullif(p.kg, 0), nullif(o.kg, 0)), 3)
  FROM f LEFT JOIN o ON o.guia_key = f.guia_key LEFT JOIN p ON p.guia_key = f.guia_key;
$$;

-- ── Sincronización ERP + TMS ─────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.guias_doc_sincronizar(p_desde date DEFAULT (CURRENT_DATE - 60))
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_nuevas int := 0; v_act int := 0; v_ret int := 0; v_ruta int := 0; v_r record;
  -- Máximo 180 días hacia atrás
  v_desde date := greatest(coalesce(p_desde, CURRENT_DATE - 60), CURRENT_DATE - 180);
BEGIN
  IF NOT public.guia_doc_puede(true) THEN RETURN jsonb_build_object('success', false, 'error', 'Sin permiso para Documentario'); END IF;
  IF pg_try_advisory_xact_lock(hashtext('guias_doc_sincronizar')) IS NOT TRUE THEN
    RETURN jsonb_build_object('success', true, 'nuevas', 0, 'actualizadas', 0, 'retornadas', 0, 'en_curso', true); END IF;

  CREATE TEMP TABLE IF NOT EXISTS guia_doc_src ON COMMIT DROP AS SELECT * FROM onprem_datos.guia_doc LIMIT 0;
  TRUNCATE guia_doc_src;
  CREATE TEMP TABLE IF NOT EXISTS guia_doc_auto (guia_key text, estado text, fecha date, archivo text) ON COMMIT DROP;
  TRUNCATE guia_doc_auto;
  CREATE TEMP TABLE IF NOT EXISTS guia_doc_t ON COMMIT DROP AS SELECT * FROM public.guia_doc_tms(v_desde - 15) LIMIT 0;
  TRUNCATE guia_doc_t;
  INSERT INTO guia_doc_t SELECT * FROM public.guia_doc_tms(v_desde - 15);

  INSERT INTO guia_doc_src (guia_key, guia, tipo, fecha, ot, cliente, transportista, modalidad, placa, marca, conductor,
    conductor_doc, peso_kg, direccion, region, provincia, distrito, auditor, dispatch_id, request_id, origen)
  SELECT coalesce(e.guia_key, t.guia_key), coalesce(e.guia, t.guia), coalesce(e.tipo, t.tipo), coalesce(e.fecha, t.fecha),
    coalesce(e.ot, t.ot), coalesce(t.cliente, e.cliente), t.transportista, t.modalidad, t.placa, t.marca, t.conductor,
    t.conductor_doc, round(coalesce(e.peso_kg, t.peso_kg), 3), t.direccion, t.region, t.provincia, t.distrito, t.auditor,
    t.dispatch_id, t.request_id, CASE WHEN e.guia_key IS NOT NULL THEN 'ERP' ELSE 'TMS' END
  FROM public.guia_doc_erp(v_desde) e
  -- Solo del TMS (aún sin ERP): series propias T001 / ND99
  FULL JOIN (SELECT * FROM guia_doc_t WHERE (fecha >= v_desde AND guia_key ~ '^(T001|ND99)-[0-9]+$') OR guia_key IN (SELECT x.guia_key FROM public.guia_doc_erp(v_desde) x)) t
    ON t.guia_key = e.guia_key;

  INSERT INTO guia_doc_auto SELECT t.guia_key, t.retorno_estado, t.retorno_fecha, t.retorno_archivo FROM guia_doc_t t
  WHERE t.retorno_estado IS NOT NULL;

  -- Nuevas
  WITH ins AS (
    INSERT INTO onprem_datos.guia_doc (guia_key, guia, tipo, fecha, ot, cliente, transportista, modalidad, placa, marca,
      conductor, conductor_doc, peso_kg, direccion, region, provincia, distrito, auditor, dispatch_id, request_id, origen)
    SELECT guia_key, guia, tipo, fecha, ot, cliente, transportista, modalidad, placa, marca, conductor, conductor_doc,
      peso_kg, direccion, region, provincia, distrito, auditor, dispatch_id, request_id, origen
    FROM guia_doc_src WHERE guia_key IS NOT NULL
    ON CONFLICT (guia_key) DO NOTHING RETURNING guia_key)
  SELECT count(*) INTO v_nuevas FROM ins;

  -- Existentes: completar solo campos vacíos y no editados a mano
  -- (las condiciones van en el SET/WHERE del UPDATE: se evalúan contra la fila vigente si otra sesión la editó)
  WITH upd AS (
    UPDATE onprem_datos.guia_doc g SET
      fecha = CASE WHEN g.fecha IS NULL AND NOT 'fecha' = ANY (g.editados) THEN s.fecha ELSE g.fecha END,
      ot = CASE WHEN g.ot IS NULL AND NOT 'ot' = ANY (g.editados) THEN s.ot ELSE g.ot END,
      cliente = CASE WHEN g.cliente IS NULL AND NOT 'cliente' = ANY (g.editados) THEN s.cliente ELSE g.cliente END,
      transportista = CASE WHEN g.transportista IS NULL AND NOT 'transportista' = ANY (g.editados) THEN s.transportista ELSE g.transportista END,
      modalidad = CASE WHEN g.modalidad IS NULL AND NOT 'modalidad' = ANY (g.editados) THEN s.modalidad ELSE g.modalidad END,
      placa = CASE WHEN g.placa IS NULL AND NOT 'placa' = ANY (g.editados) THEN s.placa ELSE g.placa END,
      marca = CASE WHEN g.marca IS NULL AND NOT 'marca' = ANY (g.editados) THEN s.marca ELSE g.marca END,
      conductor = CASE WHEN g.conductor IS NULL AND NOT 'conductor' = ANY (g.editados) THEN s.conductor ELSE g.conductor END,
      conductor_doc = CASE WHEN g.conductor_doc IS NULL AND NOT 'conductor_doc' = ANY (g.editados) THEN s.conductor_doc ELSE g.conductor_doc END,
      peso_kg = CASE WHEN g.peso_kg IS NULL AND NOT 'peso_kg' = ANY (g.editados) THEN s.peso_kg ELSE g.peso_kg END,
      direccion = CASE WHEN g.direccion IS NULL AND NOT 'direccion' = ANY (g.editados) THEN s.direccion ELSE g.direccion END,
      region = CASE WHEN g.region IS NULL AND NOT 'region' = ANY (g.editados) THEN s.region ELSE g.region END,
      provincia = CASE WHEN g.provincia IS NULL AND NOT 'provincia' = ANY (g.editados) THEN s.provincia ELSE g.provincia END,
      distrito = CASE WHEN g.distrito IS NULL AND NOT 'distrito' = ANY (g.editados) THEN s.distrito ELSE g.distrito END,
      auditor = CASE WHEN g.auditor IS NULL AND NOT 'auditor' = ANY (g.editados) THEN s.auditor ELSE g.auditor END,
      -- Enlace al servicio: nunca si el usuario lo desasignó ('request_id' en editados) ni si ya está en otro servicio
      request_id = CASE WHEN g.request_id IS NULL AND g.dispatch_id IS NULL AND NOT 'request_id' = ANY (g.editados) THEN s.request_id ELSE g.request_id END,
      dispatch_id = CASE WHEN g.dispatch_id IS NULL AND NOT 'request_id' = ANY (g.editados) AND (g.request_id IS NULL OR g.request_id = s.request_id)
                         THEN s.dispatch_id ELSE g.dispatch_id END,
      updated_at = now()
    FROM guia_doc_src s
    WHERE s.guia_key = g.guia_key AND (
         (g.dispatch_id IS NULL AND s.dispatch_id IS NOT NULL AND NOT 'request_id' = ANY (g.editados) AND (g.request_id IS NULL OR g.request_id = s.request_id))
      OR (g.fecha IS NULL AND s.fecha IS NOT NULL AND NOT 'fecha' = ANY (g.editados))
      OR (g.ot IS NULL AND s.ot IS NOT NULL AND NOT 'ot' = ANY (g.editados))
      OR (g.cliente IS NULL AND s.cliente IS NOT NULL AND NOT 'cliente' = ANY (g.editados))
      OR (g.transportista IS NULL AND s.transportista IS NOT NULL AND NOT 'transportista' = ANY (g.editados))
      OR (g.modalidad IS NULL AND s.modalidad IS NOT NULL AND NOT 'modalidad' = ANY (g.editados))
      OR (g.placa IS NULL AND s.placa IS NOT NULL AND NOT 'placa' = ANY (g.editados))
      OR (g.marca IS NULL AND s.marca IS NOT NULL AND NOT 'marca' = ANY (g.editados))
      OR (g.conductor IS NULL AND s.conductor IS NOT NULL AND NOT 'conductor' = ANY (g.editados))
      OR (g.conductor_doc IS NULL AND s.conductor_doc IS NOT NULL AND NOT 'conductor_doc' = ANY (g.editados))
      OR (g.peso_kg IS NULL AND s.peso_kg IS NOT NULL AND NOT 'peso_kg' = ANY (g.editados))
      OR (g.direccion IS NULL AND s.direccion IS NOT NULL AND NOT 'direccion' = ANY (g.editados))
      OR (g.region IS NULL AND s.region IS NOT NULL AND NOT 'region' = ANY (g.editados))
      OR (g.provincia IS NULL AND s.provincia IS NOT NULL AND NOT 'provincia' = ANY (g.editados))
      OR (g.distrito IS NULL AND s.distrito IS NOT NULL AND NOT 'distrito' = ANY (g.editados))
      OR (g.auditor IS NULL AND s.auditor IS NOT NULL AND NOT 'auditor' = ANY (g.editados)))
    RETURNING g.guia_key)
  SELECT count(*) INTO v_act FROM upd;

  -- No aplica automático (recojo en planta), solo si nadie lo fijó a mano ni vino del Excel. El retorno físico del cargo
  -- (RETORNADA) lo registra siempre el asistente: la foto del conductor es evidencia, no retorno. Ya no se produce la
  -- fuente 'CONDUCTOR' (queda en el CHECK por el historial); «retornadas» se conserva en la respuesta y vale 0.
  WITH r AS (
    UPDATE onprem_datos.guia_doc g SET retorno_estado = a.estado, retorno_fuente = 'AUTO', retorno_fecha = NULL, updated_at = now()
    FROM guia_doc_auto a
    WHERE a.guia_key = g.guia_key AND a.estado = 'NO_APLICA' AND g.retorno_estado = 'PENDIENTE' AND g.retorno_fuente IS NULL
      AND g.dispatch_id IS NOT DISTINCT FROM (SELECT t.dispatch_id FROM guia_doc_t t WHERE t.guia_key = a.guia_key)
    RETURNING g.guia_key, g.retorno_estado)
  SELECT count(*) FILTER (WHERE retorno_estado = 'RETORNADA') INTO v_ret FROM r;

  -- Antes del inicio del control documentario no hay registro de retorno: no cuentan como pendientes
  PERFORM public.guia_doc_aplicar_inicio_control();

  -- Guías asignadas a mano a un servicio aún sin ruta: cuando se programa, se vinculan al despacho y se registran en
  -- dispatch_document_references (formato corto) a nombre de quien las asignó. Idempotente.
  FOR v_r IN
    SELECT g.guia_key, g.request_id, g.tipo, sv.did,
      coalesce((SELECT e.por FROM onprem_datos.guia_doc_evento e WHERE e.guia_key = g.guia_key AND e.accion = 'ASIGNADA'
                  AND e.por IS NOT NULL AND e.detalle->>'request_id' = g.request_id::text ORDER BY e.at DESC LIMIT 1), g.updated_by) por
    FROM onprem_datos.guia_doc g
    CROSS JOIN LATERAL (
      SELECT d.id did FROM public.dispatch_requests r JOIN public.dispatches d ON d.id = r.dispatch_id
      WHERE r.transport_request_id = g.request_id AND d.status <> 'CANCELADO' AND coalesce(r.status, '') NOT IN ('CANCELADO', 'RETIRADO')
      ORDER BY coalesce(d.departure_time, d.start_odometer_at, d.tercero_salida_at, d.scheduled_departure) DESC NULLS LAST LIMIT 1) sv
    WHERE g.request_id IS NOT NULL AND g.dispatch_id IS NULL
  LOOP
    UPDATE onprem_datos.guia_doc SET dispatch_id = v_r.did, updated_at = now()
    WHERE guia_key = v_r.guia_key AND dispatch_id IS NULL AND request_id = v_r.request_id;
    IF v_r.por IS NOT NULL AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_r.por)
       AND public.guia_ocupada(v_r.guia_key, v_r.request_id) IS NULL THEN
      INSERT INTO public.dispatch_document_references (dispatch_id, request_id, doc_type, document_number, created_by)
      VALUES (v_r.did, v_r.request_id, CASE v_r.tipo WHEN 'ND' THEN 'NOTA_DESPACHO' ELSE 'GUIA_REMISION' END, v_r.guia_key, v_r.por)
      ON CONFLICT (dispatch_id, request_id, doc_type, document_number) DO NOTHING;
    END IF;
    INSERT INTO onprem_datos.guia_doc_evento (guia_key, accion, detalle, por)
    VALUES (v_r.guia_key, 'VINCULADA_RUTA', jsonb_build_object('request_id', v_r.request_id, 'dispatch_id', v_r.did), v_r.por);
    v_ruta := v_ruta + 1;
  END LOOP;

  RETURN jsonb_build_object('success', true, 'nuevas', v_nuevas, 'actualizadas', v_act, 'retornadas', v_ret, 'vinculadas_ruta', v_ruta);
END $$;

-- ── Listado ──────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.guias_doc_listar(p_filtros jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f jsonb := coalesce(p_filtros, '{}'::jsonb); v_lim int; v_keys text[]; v_txt text; v_txt_key text;
BEGIN
  IF NOT public.guia_doc_puede(false) THEN RAISE EXCEPTION 'Sin permiso para Documentario' USING ERRCODE = '42501'; END IF;
  v_lim := least(greatest(coalesce(nullif(f->>'limite', '')::int, 2000), 1), 20000);
  v_txt := nullif(btrim(f->>'texto'), ''); v_txt_key := public.guia_doc_key(v_txt);
  SELECT coalesce(array_agg(g.guia_key ORDER BY g.fecha DESC NULLS LAST, g.guia_key DESC), '{}') INTO v_keys
  FROM onprem_datos.guia_doc g
  WHERE public.guia_doc_sede_ok(g.dispatch_id)
    AND (public.guia_doc_fecha(f->>'desde') IS NULL OR g.fecha >= public.guia_doc_fecha(f->>'desde'))
    AND (public.guia_doc_fecha(f->>'hasta') IS NULL OR g.fecha <= public.guia_doc_fecha(f->>'hasta'))
    AND (nullif(f->>'cliente', '') IS NULL OR g.cliente ILIKE '%' || (f->>'cliente') || '%')
    AND (nullif(f->>'vendedor', '') IS NULL OR g.vendedor ILIKE '%' || (f->>'vendedor') || '%')
    AND (nullif(f->>'transportista', '') IS NULL OR g.transportista ILIKE '%' || (f->>'transportista') || '%')
    AND (nullif(f->>'modalidad', '') IS NULL OR g.modalidad = f->>'modalidad')
    AND (nullif(f->>'region', '') IS NULL OR upper(g.region) = upper(f->>'region'))
    AND (nullif(f->>'retorno', '') IS NULL OR (f->>'retorno' = 'VENCIDA' AND g.retorno_estado = 'PENDIENTE' AND public.guia_doc_hoy() - g.fecha > 3)
         OR g.retorno_estado = f->>'retorno')
    AND (coalesce((f->>'solo_sin_confirmar')::boolean, false) = false OR g.confirmada_at IS NULL)
    AND (coalesce((f->>'sin_servicio')::boolean, false) = false OR g.request_id IS NULL)
    AND (v_txt IS NULL OR g.guia_key = v_txt_key OR g.guia ILIKE '%' || v_txt || '%' OR g.guia_key ILIKE '%' || v_txt || '%'
         OR g.ot ILIKE '%' || v_txt || '%' OR g.cliente ILIKE '%' || v_txt || '%' OR g.placa ILIKE '%' || v_txt || '%');
  RETURN jsonb_build_object(
    'filas', coalesce((SELECT jsonb_agg(public.guia_doc_json(g) ORDER BY g.fecha DESC NULLS LAST, g.guia_key DESC)
                       FROM onprem_datos.guia_doc g WHERE g.guia_key = ANY (v_keys[1:v_lim])), '[]'::jsonb),
    'resumen', public.guia_doc_resumen(v_keys),
    'opciones', (WITH v AS (SELECT * FROM onprem_datos.guia_doc WHERE public.guia_doc_sede_ok(dispatch_id)) SELECT jsonb_build_object(
      'clientes', coalesce((SELECT jsonb_agg(x ORDER BY x) FROM (SELECT DISTINCT btrim(cliente) x FROM v WHERE nullif(btrim(cliente), '') IS NOT NULL) z), '[]'),
      'vendedores', coalesce((SELECT jsonb_agg(x ORDER BY x) FROM (SELECT DISTINCT upper(btrim(vendedor)) x FROM v WHERE nullif(btrim(vendedor), '') IS NOT NULL) z), '[]'),
      'transportistas', coalesce((SELECT jsonb_agg(x ORDER BY x) FROM (SELECT DISTINCT btrim(transportista) x FROM v WHERE nullif(btrim(transportista), '') IS NOT NULL) z), '[]'),
      'regiones', coalesce((SELECT jsonb_agg(x ORDER BY x) FROM (SELECT DISTINCT upper(btrim(region)) x FROM v WHERE nullif(btrim(region), '') IS NOT NULL) z), '[]'))),
    'truncado', cardinality(v_keys) > v_lim);
END $$;

-- ── Edición / alta manual ────────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.guias_doc_guardar(p_guia_key text, p_campos jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  c_editables CONSTANT text[] := ARRAY['guia', 'tipo', 'fecha', 'ot', 'cliente', 'vendedor', 'transportista', 'modalidad', 'placa',
    'marca', 'conductor', 'conductor_doc', 'peso_kg', 'direccion', 'region', 'provincia', 'distrito', 'observacion', 'parihuelas',
    'tacos', 'responsable', 'auditor', 'estado_final'];
  v_campos jsonb := '{}'; v_key text; v_k text; v_v jsonb; r onprem_datos.guia_doc; v_old jsonb; v_new jsonb; v_cambiados text[] := '{}';
  v_nueva boolean := false;
BEGIN
  IF NOT public.guia_doc_puede(true) THEN RETURN jsonb_build_object('success', false, 'error', 'Sin permiso para Documentario'); END IF;
  -- Solo campos editables; textos recortados y '' = NULL
  FOR v_k, v_v IN SELECT * FROM jsonb_each(coalesce(p_campos, '{}')) LOOP
    IF v_k = ANY (c_editables) THEN
      IF jsonb_typeof(v_v) = 'string' THEN
        v_v := CASE WHEN btrim(v_v #>> '{}') = '' THEN 'null'::jsonb ELSE to_jsonb(btrim(v_v #>> '{}')) END;
      END IF;
      v_campos := v_campos || jsonb_build_object(v_k, v_v);
    END IF;
  END LOOP;
  IF v_campos ? 'modalidad' AND v_campos->>'modalidad' IS NOT NULL THEN v_campos := jsonb_set(v_campos, '{modalidad}', to_jsonb(upper(v_campos->>'modalidad'))); END IF;
  IF v_campos ? 'tipo' AND v_campos->>'tipo' IS NOT NULL THEN v_campos := jsonb_set(v_campos, '{tipo}', to_jsonb(upper(v_campos->>'tipo'))); END IF;

  v_key := public.guia_doc_key(p_guia_key);
  SELECT * INTO r FROM onprem_datos.guia_doc WHERE guia_key = v_key FOR UPDATE;
  IF FOUND AND NOT public.guia_doc_sede_ok(r.dispatch_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'La guía es de un despacho de otra sede');
  END IF;
  IF NOT FOUND THEN
    -- Alta MANUAL: requiere el número de guía
    v_key := public.guia_doc_key(coalesce(v_campos->>'guia', p_guia_key));
    IF v_key IS NULL OR v_key !~ '^[A-Z0-9]+-[0-9]+$' THEN
      RETURN jsonb_build_object('success', false, 'error', 'Indique un número de guía válido (p. ej. T001-6531)'); END IF;
    IF EXISTS (SELECT 1 FROM onprem_datos.guia_doc WHERE guia_key = v_key) THEN
      RETURN jsonb_build_object('success', false, 'error', 'La guía ' || v_key || ' ya existe'); END IF;
    r.guia_key := v_key; r.guia := upper(regexp_replace(coalesce(v_campos->>'guia', p_guia_key), '\s+', '', 'g'));
    r.tipo := CASE WHEN v_key ~ '^N' THEN 'ND' ELSE 'GR' END; r.origen := 'MANUAL'; r.editados := '{}';
    r.retorno_estado := 'PENDIENTE'; r.created_at := now(); v_nueva := true;
  ELSIF v_campos ? 'guia' AND public.guia_doc_key(v_campos->>'guia') IS DISTINCT FROM v_key THEN
    RETURN jsonb_build_object('success', false, 'error', 'No se puede cambiar el número de una guía; registre una nueva');
  END IF;

  v_old := to_jsonb(r);
  BEGIN
    r := jsonb_populate_record(r, v_campos);
  EXCEPTION WHEN others THEN
    RETURN jsonb_build_object('success', false, 'error', 'Dato inválido: ' || SQLERRM);
  END;
  v_new := to_jsonb(r);
  SELECT coalesce(array_agg(k), '{}') INTO v_cambiados FROM jsonb_object_keys(v_campos) k
  WHERE v_old->k IS DISTINCT FROM v_new->k AND k <> 'guia';
  r.editados := ARRAY(SELECT DISTINCT unnest(coalesce(r.editados, '{}') || v_cambiados) ORDER BY 1);
  r.updated_at := now(); r.updated_by := auth.uid();

  BEGIN
    IF v_nueva THEN
      INSERT INTO onprem_datos.guia_doc SELECT r.*;
    ELSE
      UPDATE onprem_datos.guia_doc SET tipo = r.tipo, fecha = r.fecha, ot = r.ot, cliente = r.cliente, vendedor = r.vendedor,
        transportista = r.transportista, modalidad = r.modalidad, placa = r.placa, marca = r.marca, conductor = r.conductor,
        conductor_doc = r.conductor_doc, peso_kg = r.peso_kg, direccion = r.direccion, region = r.region, provincia = r.provincia,
        distrito = r.distrito, observacion = r.observacion, parihuelas = r.parihuelas, tacos = r.tacos, responsable = r.responsable,
        auditor = r.auditor, estado_final = r.estado_final, editados = r.editados, updated_at = r.updated_at, updated_by = r.updated_by
      WHERE guia_key = v_key;
    END IF;
  EXCEPTION WHEN check_violation OR invalid_text_representation OR numeric_value_out_of_range OR datetime_field_overflow THEN
    RETURN jsonb_build_object('success', false, 'error', 'Dato inválido: ' || SQLERRM);
  END;
  IF v_nueva OR cardinality(v_cambiados) > 0 THEN
    PERFORM public.guia_doc_evento(v_key, CASE WHEN v_nueva THEN 'ALTA' ELSE 'EDICION' END,
      (SELECT coalesce(jsonb_object_agg(k, v_new->k), '{}') FROM unnest(v_cambiados) k));
  END IF;
  SELECT * INTO r FROM onprem_datos.guia_doc WHERE guia_key = v_key;
  RETURN jsonb_build_object('success', true, 'fila', public.guia_doc_json(r));
END $$;

CREATE OR REPLACE FUNCTION public.guias_doc_confirmar(p_guia_keys text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_n int;
BEGIN
  IF NOT public.guia_doc_puede(true) THEN RETURN jsonb_build_object('success', false, 'error', 'Sin permiso para Documentario'); END IF;
  WITH u AS (
    UPDATE onprem_datos.guia_doc SET confirmada_at = now(), confirmada_by = auth.uid(), updated_at = now(), updated_by = auth.uid()
    WHERE guia_key IN (SELECT public.guia_doc_key(k) FROM unnest(coalesce(p_guia_keys, '{}')) k) AND confirmada_at IS NULL
      AND public.guia_doc_sede_ok(dispatch_id)
    RETURNING guia_key),
  e AS (INSERT INTO onprem_datos.guia_doc_evento (guia_key, accion, por) SELECT guia_key, 'CONFIRMADA', auth.uid() FROM u)
  SELECT count(*) INTO v_n FROM u;
  RETURN jsonb_build_object('success', true, 'confirmadas', v_n);
END $$;

CREATE OR REPLACE FUNCTION public.guias_doc_retorno(p_guia_keys text[], p_estado text, p_fecha date DEFAULT NULL,
  p_archivo text DEFAULT NULL, p_obs text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_n int; v_estado text := upper(btrim(coalesce(p_estado, '')));
BEGIN
  IF NOT public.guia_doc_puede(true) THEN RETURN jsonb_build_object('success', false, 'error', 'Sin permiso para Documentario'); END IF;
  IF v_estado NOT IN ('PENDIENTE', 'RETORNADA', 'NO_APLICA') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Estado de retorno inválido'); END IF;
  IF v_estado = 'RETORNADA' AND p_fecha > public.guia_doc_hoy() THEN
    RETURN jsonb_build_object('success', false, 'error', 'La fecha de retorno no puede ser futura'); END IF;
  WITH u AS (
    -- «Volver a pendiente» deja la fuente vacía (el recojo en planta puede volver a NO_APLICA automático).
    -- El archivo del cargo se conserva si no llega uno nuevo.
    UPDATE onprem_datos.guia_doc SET retorno_estado = v_estado, retorno_by = auth.uid(),
      retorno_fuente = CASE WHEN v_estado = 'PENDIENTE' THEN NULL ELSE 'ASISTENTE' END,
      retorno_fecha = CASE WHEN v_estado = 'RETORNADA' THEN coalesce(p_fecha, public.guia_doc_hoy()) END,
      retorno_archivo = coalesce(nullif(btrim(p_archivo), ''), retorno_archivo),
      retorno_obs = coalesce(nullif(btrim(p_obs), ''), retorno_obs), updated_at = now(), updated_by = auth.uid()
    WHERE guia_key IN (SELECT public.guia_doc_key(k) FROM unnest(coalesce(p_guia_keys, '{}')) k)
      AND public.guia_doc_sede_ok(dispatch_id)
    RETURNING guia_key, retorno_fecha),
  e AS (INSERT INTO onprem_datos.guia_doc_evento (guia_key, accion, detalle, por)
        SELECT guia_key, 'RETORNO', jsonb_build_object('estado', v_estado, 'fecha', retorno_fecha, 'archivo', p_archivo, 'obs', p_obs), auth.uid() FROM u)
  SELECT count(*) INTO v_n FROM u;
  RETURN jsonb_build_object('success', true, 'actualizadas', v_n);
END $$;

-- registrar {guia_key, tipo, detalle, fecha_reporte} · cerrar {id} · listar {estado?, tipo?, guia_key?, desde?, hasta?}
-- (listar → {success, filas: GuiaIncidencia[]} por fecha_reporte desc; requiere solo lectura)
CREATE OR REPLACE FUNCTION public.guias_doc_incidencia(p_accion text, p_datos jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id uuid; v_key text; v_tipo text; d jsonb := coalesce(p_datos, '{}');
BEGIN
  IF lower(p_accion) = 'listar' THEN
    IF NOT public.guia_doc_puede(false) THEN RETURN jsonb_build_object('success', false, 'error', 'Sin permiso para Documentario'); END IF;
    RETURN jsonb_build_object('success', true, 'filas', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', i.id, 'guia_key', i.guia_key, 'guia', g.guia, 'cliente', g.cliente, 'tipo', i.tipo,
        'detalle', i.detalle, 'fecha_reporte', i.fecha_reporte, 'reportado_por', i.reportado_por, 'estado', i.estado,
        'cerrada_at', i.cerrada_at) ORDER BY i.fecha_reporte DESC, i.created_at DESC)
      FROM onprem_datos.guia_doc_incidencia i JOIN onprem_datos.guia_doc g ON g.guia_key = i.guia_key
      WHERE public.guia_doc_sede_ok(g.dispatch_id)
        AND (nullif(d->>'estado', '') IS NULL OR i.estado = upper(d->>'estado'))
        AND (nullif(d->>'tipo', '') IS NULL OR i.tipo = upper(d->>'tipo'))
        AND (public.guia_doc_fecha(d->>'desde') IS NULL OR i.fecha_reporte >= public.guia_doc_fecha(d->>'desde'))
        AND (public.guia_doc_fecha(d->>'hasta') IS NULL OR i.fecha_reporte <= public.guia_doc_fecha(d->>'hasta'))
        AND (nullif(d->>'guia_key', '') IS NULL OR i.guia_key = public.guia_doc_key(d->>'guia_key'))), '[]'::jsonb));
  END IF;
  IF NOT public.guia_doc_puede(true) THEN RETURN jsonb_build_object('success', false, 'error', 'Sin permiso para Documentario'); END IF;
  IF lower(p_accion) = 'registrar' THEN
    v_key := public.guia_doc_key(d->>'guia_key');
    IF NOT EXISTS (SELECT 1 FROM onprem_datos.guia_doc WHERE guia_key = v_key AND public.guia_doc_sede_ok(dispatch_id)) THEN
      RETURN jsonb_build_object('success', false, 'error', 'Guía no encontrada'); END IF;
    v_tipo := upper(coalesce(nullif(btrim(d->>'tipo'), ''), 'OTRO'));
    BEGIN
      INSERT INTO onprem_datos.guia_doc_incidencia (guia_key, tipo, detalle, fecha_reporte, reportado_por, reportado_by)
      VALUES (v_key, v_tipo, nullif(btrim(d->>'detalle'), ''), coalesce(public.guia_doc_fecha(d->>'fecha_reporte'), public.guia_doc_hoy()),
        (SELECT nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), '') FROM public.profiles p WHERE p.id = auth.uid()), auth.uid())
      RETURNING id INTO v_id;
    EXCEPTION WHEN check_violation OR invalid_datetime_format OR datetime_field_overflow THEN
      RETURN jsonb_build_object('success', false, 'error', 'Dato inválido: ' || SQLERRM);
    END;
    PERFORM public.guia_doc_evento(v_key, 'INCIDENCIA', jsonb_build_object('id', v_id, 'tipo', v_tipo, 'detalle', d->>'detalle'));
    RETURN jsonb_build_object('success', true, 'id', v_id);
  ELSIF lower(p_accion) = 'cerrar' THEN
    BEGIN v_id := (d->>'id')::uuid; EXCEPTION WHEN others THEN v_id := NULL; END;
    UPDATE onprem_datos.guia_doc_incidencia SET estado = 'CERRADA', cerrada_at = now(), cerrada_by = auth.uid()
    WHERE id = v_id AND estado = 'ABIERTA'
      AND EXISTS (SELECT 1 FROM onprem_datos.guia_doc g WHERE g.guia_key = guia_doc_incidencia.guia_key AND public.guia_doc_sede_ok(g.dispatch_id))
    RETURNING guia_key INTO v_key;
    IF v_key IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'Incidencia no encontrada o ya cerrada'); END IF;
    PERFORM public.guia_doc_evento(v_key, 'INCIDENCIA_CERRADA', jsonb_build_object('id', v_id));
    RETURN jsonb_build_object('success', true, 'id', v_id);
  END IF;
  RETURN jsonb_build_object('success', false, 'error', 'Acción inválida (registrar, cerrar o listar)');
END $$;

-- ── Lo que falta por servicio ────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.guias_doc_faltantes(p_desde date DEFAULT NULL, p_hasta date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.guia_doc_puede(false) THEN RAISE EXCEPTION 'Sin permiso para Documentario' USING ERRCODE = '42501'; END IF;
  RETURN coalesce((
    WITH c AS (
      SELECT dc.dispatch_id, dc.request_id, dc.status, dc.missing, t.contract_id, t.client_id, t.supplier_id, t.pickup_customer,
        ((coalesce(d.departure_time, d.start_odometer_at, d.tercero_salida_at, d.scheduled_departure)) AT TIME ZONE 'America/Lima')::date fecha
      FROM public.documentary_closures dc
      JOIN public.dispatches d ON d.id = dc.dispatch_id
      LEFT JOIN public.transport_requests t ON t.id = dc.request_id
      WHERE dc.status <> 'COMPLETO' AND d.status <> 'CANCELADO' AND public.guia_doc_sede_ok(d.id)
        AND ((coalesce(d.departure_time, d.start_odometer_at, d.tercero_salida_at, d.scheduled_departure)) AT TIME ZONE 'America/Lima')::date
            BETWEEN coalesce(p_desde, public.guia_doc_hoy() - 365) AND coalesce(p_hasta, public.guia_doc_hoy()))
    SELECT jsonb_agg(jsonb_build_object(
      'dispatch_id', c.dispatch_id, 'request_id', c.request_id,
      'ot', (SELECT ct.code FROM public.contracts ct WHERE ct.id = c.contract_id),
      'cliente', coalesce((SELECT cl.business_name FROM public.clients cl WHERE cl.id = c.client_id),
                          (SELECT su.business_name FROM public.suppliers su WHERE su.id = c.supplier_id), nullif(c.pickup_customer, '')),
      'fecha', c.fecha,
      'guias', coalesce((SELECT jsonb_agg(DISTINCT x.g) FROM (
          SELECT g.guia g FROM onprem_datos.guia_doc g WHERE g.dispatch_id = c.dispatch_id AND (g.request_id = c.request_id OR g.request_id IS NULL)
          UNION SELECT upper(r.document_number) FROM public.dispatch_document_references r WHERE r.dispatch_id = c.dispatch_id AND r.request_id = c.request_id) x), '[]'::jsonb),
      'missing', coalesce(CASE WHEN jsonb_typeof(c.missing) = 'array' THEN c.missing END, '[]'::jsonb),
      'status', c.status) ORDER BY c.fecha, c.dispatch_id)
    FROM c), '[]'::jsonb);
END $$;

-- ── Reporte semanal / quincenal / mensual ────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.guias_doc_reporte(p_periodo text, p_fecha date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tipo text := upper(coalesce(p_periodo, 'MENSUAL')); v_f date := coalesce(p_fecha, public.guia_doc_hoy());
  v_desde date; v_hasta date; v_etq text; v_keys text[];
  c_meses CONSTANT text[] := ARRAY['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'setiembre', 'octubre', 'noviembre', 'diciembre'];
BEGIN
  IF NOT public.guia_doc_puede(false) THEN RETURN jsonb_build_object('success', false, 'error', 'Sin permiso para Documentario'); END IF;
  IF v_tipo = 'SEMANAL' THEN
    v_desde := date_trunc('week', v_f)::date; v_hasta := v_desde + 6;
    v_etq := 'Semana del ' || to_char(v_desde, 'DD/MM/YYYY') || ' al ' || to_char(v_hasta, 'DD/MM/YYYY');
  ELSIF v_tipo = 'QUINCENAL' THEN
    IF extract(day FROM v_f) <= 15 THEN
      v_desde := date_trunc('month', v_f)::date; v_hasta := v_desde + 14;
      v_etq := '1.ª quincena de ' || c_meses[extract(month FROM v_f)::int] || ' ' || extract(year FROM v_f)
        || ' (' || to_char(v_desde, 'DD/MM') || ' al ' || to_char(v_hasta, 'DD/MM/YYYY') || ')';
    ELSE
      v_desde := date_trunc('month', v_f)::date + 15; v_hasta := (date_trunc('month', v_f) + interval '1 month - 1 day')::date;
      v_etq := '2.ª quincena de ' || c_meses[extract(month FROM v_f)::int] || ' ' || extract(year FROM v_f)
        || ' (' || to_char(v_desde, 'DD/MM') || ' al ' || to_char(v_hasta, 'DD/MM/YYYY') || ')';
    END IF;
  ELSIF v_tipo = 'MENSUAL' THEN
    v_desde := date_trunc('month', v_f)::date; v_hasta := (date_trunc('month', v_f) + interval '1 month - 1 day')::date;
    v_etq := initcap(c_meses[extract(month FROM v_f)::int]) || ' ' || extract(year FROM v_f);
  ELSE
    RETURN jsonb_build_object('success', false, 'error', 'Periodo inválido (SEMANAL, QUINCENAL o MENSUAL)');
  END IF;
  SELECT coalesce(array_agg(guia_key), '{}') INTO v_keys FROM onprem_datos.guia_doc
  WHERE fecha BETWEEN v_desde AND v_hasta AND public.guia_doc_sede_ok(dispatch_id);

  RETURN (
    WITH g AS (SELECT * FROM onprem_datos.guia_doc WHERE guia_key = ANY (v_keys)),
    i AS (SELECT * FROM onprem_datos.guia_doc_incidencia WHERE guia_key = ANY (v_keys))
    SELECT jsonb_build_object(
      'periodo', jsonb_build_object('tipo', v_tipo, 'desde', v_desde, 'hasta', v_hasta, 'etiqueta', v_etq),
      'generado_at', now(),
      'resumen', public.guia_doc_resumen(v_keys) || jsonb_build_object(
        'retorno_promedio_dias', (SELECT round(avg(greatest(retorno_fecha - fecha, 0)), 1) FROM g WHERE retorno_estado = 'RETORNADA' AND retorno_fecha IS NOT NULL AND fecha IS NOT NULL),
        'incidencias', (SELECT count(*) FROM i)),
      'por_dia', coalesce((SELECT jsonb_agg(jsonb_build_object('fecha', x.fecha, 'guias', x.n, 'peso_tn', x.tn, 'retornadas', x.r, 'pendientes', x.p) ORDER BY x.fecha)
        FROM (SELECT fecha, count(*) n, round(coalesce(sum(peso_kg), 0) / 1000.0, 3) tn, count(*) FILTER (WHERE retorno_estado = 'RETORNADA') r,
                count(*) FILTER (WHERE retorno_estado = 'PENDIENTE') p FROM g GROUP BY fecha) x), '[]'::jsonb),
      'por_cliente', coalesce((SELECT jsonb_agg(jsonb_build_object('cliente', x.k, 'guias', x.n, 'peso_tn', x.tn, 'pendientes', x.p) ORDER BY x.n DESC, x.k)
        FROM (SELECT coalesce(nullif(btrim(cliente), ''), 'SIN CLIENTE') k, count(*) n, round(coalesce(sum(peso_kg), 0) / 1000.0, 3) tn,
                count(*) FILTER (WHERE retorno_estado = 'PENDIENTE') p FROM g GROUP BY 1) x), '[]'::jsonb),
      'por_transportista', coalesce((SELECT jsonb_agg(jsonb_build_object('transportista', x.k, 'guias', x.n, 'peso_tn', x.tn, 'pendientes', x.p) ORDER BY x.n DESC, x.k)
        FROM (SELECT coalesce(nullif(btrim(transportista), ''), 'SIN TRANSPORTISTA') k, count(*) n, round(coalesce(sum(peso_kg), 0) / 1000.0, 3) tn,
                count(*) FILTER (WHERE retorno_estado = 'PENDIENTE') p FROM g GROUP BY 1) x), '[]'::jsonb),
      'por_modalidad', coalesce((SELECT jsonb_agg(jsonb_build_object('modalidad', x.k, 'guias', x.n) ORDER BY x.n DESC, x.k)
        FROM (SELECT coalesce(modalidad, 'SIN_DATO') k, count(*) n FROM g GROUP BY 1) x), '[]'::jsonb),
      'incidencias_por_tipo', coalesce((SELECT jsonb_agg(jsonb_build_object('tipo', x.tipo, 'total', x.n, 'abiertas', x.a) ORDER BY x.n DESC, x.tipo)
        FROM (SELECT tipo, count(*) n, count(*) FILTER (WHERE estado = 'ABIERTA') a FROM i GROUP BY tipo) x), '[]'::jsonb),
      'pendientes', coalesce((SELECT jsonb_agg(jsonb_build_object('guia', guia, 'fecha', fecha, 'ot', ot, 'cliente', cliente,
          'transportista', transportista, 'conductor', conductor,
          'dias_sin_retorno', CASE WHEN fecha IS NOT NULL THEN greatest(public.guia_doc_hoy() - fecha, 0) END)
          ORDER BY fecha NULLS LAST, guia_key) FROM g WHERE retorno_estado = 'PENDIENTE'), '[]'::jsonb),
      'filas', coalesce((SELECT jsonb_agg(public.guia_doc_json(g) ORDER BY g.fecha NULLS LAST, g.guia_key) FROM g), '[]'::jsonb)));
END $$;

-- ── Importación del Excel histórico ──────────────────────────────────────────────────────────────────────────────
-- p_filas: [{guia, fecha, ot, cliente, vendedor, transportista, modalidad, retorno: SI|NO, placa, marca, conductor,
--   conductor_doc, peso_kg, direccion, region, provincia, distrito, observacion, parihuelas, tacos, responsable, auditor,
--   errores: SI|NO, fecha_reporte, tipo_error, estado_final}]. Solo guías T001 / ND99 (el .cjs normaliza variantes).
-- Fechas inválidas quedan NULL (no abortan la carga). Solo para service_role / supabase_admin (importar-despachos-excel.ps1).
CREATE OR REPLACE FUNCTION public.guias_doc_importar(p_filas jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_nuevas text[]; v_comp text[]; v_ret text[]; v_inc int := 0; v_desc jsonb; v_fechas int;
BEGIN
  IF NOT public.guia_doc_puede(true) THEN RETURN jsonb_build_object('success', false, 'error', 'Sin permiso para Documentario'); END IF;
  IF jsonb_typeof(p_filas) IS DISTINCT FROM 'array' THEN RETURN jsonb_build_object('success', false, 'error', 'Se esperaba una lista de filas'); END IF;

  -- Descartadas: número que no es T001 / ND99
  SELECT jsonb_build_object('total', count(*), 'ejemplos', coalesce(jsonb_agg(x->>'guia') FILTER (WHERE n <= 10), '[]'::jsonb))
  INTO v_desc
  FROM (SELECT x, row_number() OVER () n FROM jsonb_array_elements(p_filas) x
        WHERE coalesce(public.guia_doc_key(x->>'guia'), '') !~ '^(T001|ND99)-[0-9]+$') z;

  CREATE TEMP TABLE IF NOT EXISTS guia_doc_imp ON COMMIT DROP AS SELECT * FROM onprem_datos.guia_doc LIMIT 0;
  TRUNCATE guia_doc_imp;
  ALTER TABLE guia_doc_imp ADD COLUMN IF NOT EXISTS retorno_si text, ADD COLUMN IF NOT EXISTS errores text,
    ADD COLUMN IF NOT EXISTS fecha_reporte date, ADD COLUMN IF NOT EXISTS tipo_error text, ADD COLUMN IF NOT EXISTS fecha_txt text;
  INSERT INTO guia_doc_imp (guia_key, guia, tipo, fecha, ot, cliente, vendedor, transportista, modalidad, placa, marca, conductor,
    conductor_doc, peso_kg, direccion, region, provincia, distrito, observacion, parihuelas, tacos, responsable, auditor,
    estado_final, origen, editados, retorno_estado, created_at, updated_at, retorno_si, errores, fecha_reporte, tipo_error, fecha_txt)
  SELECT DISTINCT ON (public.guia_doc_key(x->>'guia')) public.guia_doc_key(x->>'guia'), upper(regexp_replace(x->>'guia', '\s+', '', 'g')),
    CASE WHEN public.guia_doc_key(x->>'guia') ~ '^N' THEN 'ND' ELSE 'GR' END,
    public.guia_doc_fecha(x->>'fecha'),
    nullif(btrim(x->>'ot'), ''), nullif(btrim(x->>'cliente'), ''), nullif(btrim(x->>'vendedor'), ''), nullif(btrim(x->>'transportista'), ''),
    CASE WHEN x->>'modalidad' IN ('PROPIA', 'TERCERO', 'RECOJO_CLIENTE', 'ENCOMIENDA', 'PEATONAL', 'DIRECTO_PROVEEDOR', 'OTRO') THEN x->>'modalidad' END,
    nullif(btrim(x->>'placa'), ''), nullif(btrim(x->>'marca'), ''), nullif(btrim(x->>'conductor'), ''), nullif(btrim(x->>'conductor_doc'), ''),
    CASE WHEN jsonb_typeof(x->'peso_kg') = 'number' AND (x->>'peso_kg')::numeric > 0 AND (x->>'peso_kg')::numeric < 1e9 THEN round((x->>'peso_kg')::numeric, 3) END,
    nullif(btrim(x->>'direccion'), ''), nullif(btrim(x->>'region'), ''), nullif(btrim(x->>'provincia'), ''), nullif(btrim(x->>'distrito'), ''),
    nullif(btrim(x->>'observacion'), ''),
    CASE WHEN jsonb_typeof(x->'parihuelas') = 'number' AND abs((x->>'parihuelas')::numeric) < 1e6 THEN round((x->>'parihuelas')::numeric)::int END,
    CASE WHEN jsonb_typeof(x->'tacos') = 'number' AND abs((x->>'tacos')::numeric) < 1e6 THEN round((x->>'tacos')::numeric)::int END,
    nullif(btrim(x->>'responsable'), ''), nullif(btrim(x->>'auditor'), ''), nullif(btrim(x->>'estado_final'), ''),
    'EXCEL', '{}', 'PENDIENTE', now(), now(),
    upper(nullif(btrim(x->>'retorno'), '')), upper(nullif(btrim(x->>'errores'), '')),
    public.guia_doc_fecha(x->>'fecha_reporte'), nullif(btrim(x->>'tipo_error'), ''), nullif(btrim(x->>'fecha'), '')
  FROM jsonb_array_elements(p_filas) x
  WHERE public.guia_doc_key(x->>'guia') ~ '^(T001|ND99)-[0-9]+$'
  ORDER BY public.guia_doc_key(x->>'guia');
  SELECT count(*) INTO v_fechas FROM guia_doc_imp WHERE fecha IS NULL AND fecha_txt IS NOT NULL;

  WITH ins AS (
    INSERT INTO onprem_datos.guia_doc (guia_key, guia, tipo, fecha, ot, cliente, vendedor, transportista, modalidad, placa, marca,
      conductor, conductor_doc, peso_kg, direccion, region, provincia, distrito, observacion, parihuelas, tacos, responsable,
      auditor, estado_final, origen)
    SELECT guia_key, guia, tipo, fecha, ot, cliente, vendedor, transportista, modalidad, placa, marca, conductor, conductor_doc,
      peso_kg, direccion, region, provincia, distrito, observacion, parihuelas, tacos, responsable, auditor, estado_final, 'EXCEL'
    FROM guia_doc_imp ON CONFLICT (guia_key) DO NOTHING RETURNING guia_key)
  SELECT coalesce(array_agg(guia_key), '{}') INTO v_nuevas FROM ins;

  -- Existentes (ERP/TMS): completar campos vacíos no editados a mano
  WITH upd AS (
    UPDATE onprem_datos.guia_doc g SET
      fecha = CASE WHEN g.fecha IS NULL AND NOT 'fecha' = ANY (g.editados) THEN s.fecha ELSE g.fecha END,
      ot = CASE WHEN g.ot IS NULL AND NOT 'ot' = ANY (g.editados) THEN s.ot ELSE g.ot END,
      cliente = CASE WHEN g.cliente IS NULL AND NOT 'cliente' = ANY (g.editados) THEN s.cliente ELSE g.cliente END,
      vendedor = CASE WHEN g.vendedor IS NULL AND NOT 'vendedor' = ANY (g.editados) THEN s.vendedor ELSE g.vendedor END,
      transportista = CASE WHEN g.transportista IS NULL AND NOT 'transportista' = ANY (g.editados) THEN s.transportista ELSE g.transportista END,
      modalidad = CASE WHEN g.modalidad IS NULL AND NOT 'modalidad' = ANY (g.editados) THEN s.modalidad ELSE g.modalidad END,
      placa = CASE WHEN g.placa IS NULL AND NOT 'placa' = ANY (g.editados) THEN s.placa ELSE g.placa END,
      marca = CASE WHEN g.marca IS NULL AND NOT 'marca' = ANY (g.editados) THEN s.marca ELSE g.marca END,
      conductor = CASE WHEN g.conductor IS NULL AND NOT 'conductor' = ANY (g.editados) THEN s.conductor ELSE g.conductor END,
      conductor_doc = CASE WHEN g.conductor_doc IS NULL AND NOT 'conductor_doc' = ANY (g.editados) THEN s.conductor_doc ELSE g.conductor_doc END,
      peso_kg = CASE WHEN g.peso_kg IS NULL AND NOT 'peso_kg' = ANY (g.editados) THEN s.peso_kg ELSE g.peso_kg END,
      direccion = CASE WHEN g.direccion IS NULL AND NOT 'direccion' = ANY (g.editados) THEN s.direccion ELSE g.direccion END,
      region = CASE WHEN g.region IS NULL AND NOT 'region' = ANY (g.editados) THEN s.region ELSE g.region END,
      provincia = CASE WHEN g.provincia IS NULL AND NOT 'provincia' = ANY (g.editados) THEN s.provincia ELSE g.provincia END,
      distrito = CASE WHEN g.distrito IS NULL AND NOT 'distrito' = ANY (g.editados) THEN s.distrito ELSE g.distrito END,
      observacion = CASE WHEN g.observacion IS NULL AND NOT 'observacion' = ANY (g.editados) THEN s.observacion ELSE g.observacion END,
      parihuelas = CASE WHEN g.parihuelas IS NULL AND NOT 'parihuelas' = ANY (g.editados) THEN s.parihuelas ELSE g.parihuelas END,
      tacos = CASE WHEN g.tacos IS NULL AND NOT 'tacos' = ANY (g.editados) THEN s.tacos ELSE g.tacos END,
      responsable = CASE WHEN g.responsable IS NULL AND NOT 'responsable' = ANY (g.editados) THEN s.responsable ELSE g.responsable END,
      auditor = CASE WHEN g.auditor IS NULL AND NOT 'auditor' = ANY (g.editados) THEN s.auditor ELSE g.auditor END,
      estado_final = CASE WHEN g.estado_final IS NULL AND NOT 'estado_final' = ANY (g.editados) THEN s.estado_final ELSE g.estado_final END,
      updated_at = now()
    FROM guia_doc_imp s
    WHERE s.guia_key = g.guia_key AND NOT g.guia_key = ANY (v_nuevas) AND (
         (g.fecha IS NULL AND s.fecha IS NOT NULL AND NOT 'fecha' = ANY (g.editados))
      OR (g.ot IS NULL AND s.ot IS NOT NULL AND NOT 'ot' = ANY (g.editados))
      OR (g.cliente IS NULL AND s.cliente IS NOT NULL AND NOT 'cliente' = ANY (g.editados))
      OR (g.vendedor IS NULL AND s.vendedor IS NOT NULL AND NOT 'vendedor' = ANY (g.editados))
      OR (g.transportista IS NULL AND s.transportista IS NOT NULL AND NOT 'transportista' = ANY (g.editados))
      OR (g.modalidad IS NULL AND s.modalidad IS NOT NULL AND NOT 'modalidad' = ANY (g.editados))
      OR (g.placa IS NULL AND s.placa IS NOT NULL AND NOT 'placa' = ANY (g.editados))
      OR (g.marca IS NULL AND s.marca IS NOT NULL AND NOT 'marca' = ANY (g.editados))
      OR (g.conductor IS NULL AND s.conductor IS NOT NULL AND NOT 'conductor' = ANY (g.editados))
      OR (g.conductor_doc IS NULL AND s.conductor_doc IS NOT NULL AND NOT 'conductor_doc' = ANY (g.editados))
      OR (g.peso_kg IS NULL AND s.peso_kg IS NOT NULL AND NOT 'peso_kg' = ANY (g.editados))
      OR (g.direccion IS NULL AND s.direccion IS NOT NULL AND NOT 'direccion' = ANY (g.editados))
      OR (g.region IS NULL AND s.region IS NOT NULL AND NOT 'region' = ANY (g.editados))
      OR (g.provincia IS NULL AND s.provincia IS NOT NULL AND NOT 'provincia' = ANY (g.editados))
      OR (g.distrito IS NULL AND s.distrito IS NOT NULL AND NOT 'distrito' = ANY (g.editados))
      OR (g.observacion IS NULL AND s.observacion IS NOT NULL AND NOT 'observacion' = ANY (g.editados))
      OR (g.parihuelas IS NULL AND s.parihuelas IS NOT NULL AND NOT 'parihuelas' = ANY (g.editados))
      OR (g.tacos IS NULL AND s.tacos IS NOT NULL AND NOT 'tacos' = ANY (g.editados))
      OR (g.responsable IS NULL AND s.responsable IS NOT NULL AND NOT 'responsable' = ANY (g.editados))
      OR (g.auditor IS NULL AND s.auditor IS NOT NULL AND NOT 'auditor' = ANY (g.editados))
      OR (g.estado_final IS NULL AND s.estado_final IS NOT NULL AND NOT 'estado_final' = ANY (g.editados)))
    RETURNING g.guia_key)
  SELECT coalesce(array_agg(guia_key), '{}') INTO v_comp FROM upd;

  -- Retorno del Excel: SI → RETORNADA (fecha desconocida), NO → PENDIENTE (NO_APLICA si el cliente recogió en planta).
  -- Solo sobre filas sin fuente o con fuente EXCEL: no pisa al asistente, al conductor ni el NO_APLICA automático (AUTO).
  WITH s AS (
    SELECT s.guia_key, CASE WHEN s.retorno_si = 'SI' THEN 'RETORNADA' WHEN coalesce(g.modalidad, s.modalidad) = 'RECOJO_CLIENTE' THEN 'NO_APLICA'
      ELSE 'PENDIENTE' END estado
    FROM guia_doc_imp s JOIN onprem_datos.guia_doc g ON g.guia_key = s.guia_key WHERE s.retorno_si IN ('SI', 'NO')),
  r AS (
    UPDATE onprem_datos.guia_doc g SET retorno_estado = s.estado,
      retorno_fuente = CASE WHEN s.estado = 'PENDIENTE' THEN NULL ELSE 'EXCEL' END, retorno_fecha = NULL, updated_at = now()
    FROM s
    WHERE s.guia_key = g.guia_key AND (g.retorno_fuente IS NULL OR g.retorno_fuente = 'EXCEL')
      AND (g.retorno_estado, g.retorno_fuente) IS DISTINCT FROM (s.estado, CASE WHEN s.estado = 'PENDIENTE' THEN NULL ELSE 'EXCEL' END)
    RETURNING g.guia_key)
  SELECT coalesce(array_agg(guia_key), '{}') INTO v_ret FROM r;

  -- Errores reportados = SI → incidencia OTRO (una por guía)
  WITH i AS (
    INSERT INTO onprem_datos.guia_doc_incidencia (guia_key, tipo, detalle, fecha_reporte, reportado_por, origen)
    SELECT s.guia_key, 'OTRO', coalesce(s.tipo_error, 'Errores reportados (Excel DESPACHOS)'),
      coalesce(s.fecha_reporte, s.fecha, public.guia_doc_hoy()), 'EXCEL DESPACHOS', 'EXCEL'
    FROM guia_doc_imp s WHERE s.errores = 'SI'
    ON CONFLICT (guia_key) WHERE origen = 'EXCEL' DO NOTHING RETURNING id)
  SELECT count(*) INTO v_inc FROM i;

  -- Historial solo de las guías que esta corrida creó o cambió
  INSERT INTO onprem_datos.guia_doc_evento (guia_key, accion, detalle, por)
  SELECT k, 'IMPORTACION_EXCEL', jsonb_build_object('nueva', k = ANY (v_nuevas), 'completada', k = ANY (v_comp), 'retorno', k = ANY (v_ret)), auth.uid()
  FROM (SELECT DISTINCT unnest(v_nuevas || v_comp || v_ret) k) z;

  RETURN jsonb_build_object('success', true, 'nuevas', cardinality(v_nuevas), 'completadas', cardinality(v_comp),
    'retornos', cardinality(v_ret), 'incidencias', v_inc, 'filas', (SELECT count(*) FROM guia_doc_imp),
    'descartadas', v_desc, 'fechas_invalidas', v_fechas);
END $$;

-- ── Vista por servicio (17-dic): el servicio registrado es la fila principal; desde él se asignan las guías ─────────
-- Número de guía escrito a mano → clave T001-n / ND99-n (acepta «GR T001-6531», «T01-», «TOO1-», «001-», «N99-»); NULL si no es
CREATE OR REPLACE FUNCTION public.guia_doc_norm(p text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
      WHEN m IS NULL THEN NULL
      WHEN replace(m[1], 'O', '0') ~ '^T?0*1$' AND m[2]::numeric > 0 THEN 'T001-' || ltrim(m[2], '0')
      WHEN replace(m[1], 'O', '0') ~ '^ND?0*99$' AND m[2]::numeric > 0 THEN 'ND99-' || ltrim(m[2], '0')
    END
  FROM (SELECT regexp_match(regexp_replace(regexp_replace(upper(coalesce(p, '')), '^\s*(GR|GU[IÍ]A)\s+', ''), '\s+', '', 'g'),
                            '^([A-Z0-9]{1,6})-([0-9]{1,10})$') m) z;
$$;

-- Datos del servicio para completar la guía: despacho vigente, OT, cliente, transporte y destino (lógica de guia_doc_tms)
CREATE OR REPLACE FUNCTION public.guia_doc_servicio(p_request uuid)
RETURNS TABLE (request_id uuid, request_number text, dispatch_id uuid, dispatch_status text, fecha date, tipo_servicio text,
  ot text, cliente text, transportista text, modalidad text, placa text, marca text, conductor text, conductor_doc text,
  direccion text, region text, provincia text, distrito text, estimated_weight numeric, site_id uuid, dispatch_site uuid, request_status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH d AS (
    SELECT dd.*, ((coalesce(dd.departure_time, dd.start_odometer_at, dd.tercero_salida_at, dd.scheduled_departure)) AT TIME ZONE 'America/Lima')::date fecha_d
    FROM public.dispatch_requests r JOIN public.dispatches dd ON dd.id = r.dispatch_id
    WHERE r.transport_request_id = p_request AND dd.status <> 'CANCELADO' AND coalesce(r.status, '') NOT IN ('CANCELADO', 'RETIRADO')
    ORDER BY coalesce(dd.departure_time, dd.start_odometer_at, dd.tercero_salida_at, dd.scheduled_departure) DESC NULLS LAST LIMIT 1),
  m AS (
    SELECT t.*, d.id did, d.status dstatus, d.site_id dsite, d.fecha_d, d.carrier_id, d.driver_id, d.tercero_license_number, d.tercero_doc,
      CASE WHEN d.id IS NULL THEN NULL WHEN d.modalidad = 'TERCERO' THEN 'TERCERO'
           WHEN t.attention_mode = 'RECOJO_CLIENTE' OR upper(btrim(coalesce(d.vehicle_plate, ''))) = 'EXTERNO' THEN 'RECOJO_CLIENTE'
           ELSE 'PROPIA' END modalidad_s,
      nullif(upper(btrim(CASE WHEN d.modalidad = 'TERCERO' THEN coalesce(nullif(to_jsonb(d)->>'tercero_placa', ''), d.vehicle_plate) ELSE d.vehicle_plate END)), 'EXTERNO') placa_s,
      CASE WHEN d.modalidad = 'TERCERO' THEN coalesce(d.tercero_conductor, d.driver_name) ELSE d.driver_name END conductor_s
    FROM public.transport_requests t LEFT JOIN d ON true WHERE t.id = p_request)
  SELECT m.id, m.request_number::text, m.did, m.dstatus::text,
    coalesce(m.fecha_d, (coalesce(m.required_at, m.required_date) AT TIME ZONE 'America/Lima')::date),
    coalesce((SELECT dc.service_kind FROM public.documentary_closures dc WHERE dc.dispatch_id = m.did AND dc.request_id = m.id),
      CASE WHEN m.attention_mode = 'RECOJO_CLIENTE' THEN 'RECOJO_CLIENTE' WHEN m.request_type = 'DESPACHO' THEN 'ENTREGA' ELSE m.request_type END),
    (SELECT nullif(btrim(ct.code), '') FROM public.contracts ct WHERE ct.id = m.contract_id),
    coalesce((SELECT cl.business_name FROM public.contracts ct JOIN public.clients cl ON cl.id = ct.client_id WHERE ct.id = m.contract_id),
             (SELECT cl.business_name FROM public.clients cl WHERE cl.id = m.client_id),
             (SELECT su.business_name FROM public.suppliers su WHERE su.id = m.supplier_id), nullif(btrim(m.pickup_customer), ''), m.requester_name),
    CASE m.modalidad_s WHEN 'PROPIA' THEN 'ESTANTERIAS JRM SAC' WHEN 'TERCERO' THEN (SELECT ca.business_name FROM public.carriers ca WHERE ca.id = m.carrier_id) END,
    m.modalidad_s, m.placa_s,
    CASE WHEN m.modalidad_s = 'PROPIA' THEN (SELECT v.brand FROM public.vehicles v WHERE upper(replace(v.plate, ' ', '')) = upper(replace(m.placa_s, ' ', '')) LIMIT 1) END,
    CASE WHEN m.modalidad_s IN ('PROPIA', 'TERCERO') THEN m.conductor_s END,
    CASE WHEN m.modalidad_s = 'TERCERO' THEN coalesce(nullif(btrim(m.tercero_license_number), ''), nullif(btrim(m.tercero_doc), ''))
         WHEN m.modalidad_s = 'PROPIA' THEN (SELECT coalesce(nullif(btrim(dv.license_number), ''), nullif(btrim(dv.document_number), '')) FROM public.drivers dv WHERE dv.id = m.driver_id) END,
    CASE WHEN m.request_type = 'RECOJO' THEN m.pickup_address ELSE m.delivery_address END,
    upper(CASE WHEN m.request_type = 'RECOJO' THEN m.pickup_department ELSE m.delivery_department END),
    upper(CASE WHEN m.request_type = 'RECOJO' THEN m.pickup_province ELSE m.delivery_province END),
    upper(CASE WHEN m.request_type = 'RECOJO' THEN m.pickup_district ELSE m.delivery_district END),
    m.estimated_weight, m.site_id, m.dsite, m.status::text
  FROM m;
$$;

-- ¿El usuario ve el servicio? (sede de la solicitud y del despacho)
CREATE OR REPLACE FUNCTION public.guia_doc_servicio_ok(p_site uuid, p_dispatch uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT NOT public.guia_doc_es_usuario()
    OR ((p_site IS NULL OR public.can_access_site(p_site)) AND public.guia_doc_sede_ok(p_dispatch));
$$;

CREATE OR REPLACE FUNCTION public.guia_doc_faltante_texto(p text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE upper(p)
    WHEN 'GUIA_REMISION' THEN 'Guía de remisión' WHEN 'NOTA_DESPACHO' THEN 'Nota de despacho'
    WHEN 'GUIA_O_NOTA' THEN 'Guía o nota de despacho' WHEN 'PACKING_LIST' THEN 'Packing list'
    WHEN 'DECISION_RECHAZO' THEN 'Decisión del rechazo' WHEN 'CONFORMIDAD' THEN 'Conformidad de entrega'
    WHEN 'EVIDENCIA' THEN 'Evidencia' WHEN 'CARGO' THEN 'Cargo'
    WHEN 'PACKING_LIST_FIRMADO' THEN 'Packing list firmado por el auditor' WHEN 'REEMISION' THEN 'Reemisión de documentos'
    WHEN 'REAPERTURA' THEN 'Cierre documentario reabierto'
    ELSE CASE WHEN p ~ '^[A-Z0-9_]+$' THEN initcap(lower(replace(p, '_', ' '))) ELSE p END END;
$$;

-- Lo que falta del servicio con la MISMA lógica que Documentos de Despacho (18-dic-2026):
--   · ruta que ya salió (no PROGRAMADO/CANCELADO/CERRADO): settlement_checklist → complete / missing / guide_state y el
--     estado como lo calcula documentary_closure_sync (reabierto u observado → OBSERVADO, guía recibida → EN_VALIDACION);
--   · ruta PROGRAMADO: doc_status de la bandeja (get_documentary_queue_period: reemisión / listo / pendiente) y lo que
--     dispatch_documents_missing reporta para ESTA solicitud (Packing List firmado, Nota de Despacho);
--   · CERRADO u otro: la fila de documentary_closures; sin ruta: SIN_PROGRAMAR.
-- Devuelve {estado, kind, codigos[]}.
CREATE OR REPLACE FUNCTION public.guia_doc_estado_documental(p_dispatch uuid, p_request uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE d public.dispatches%ROWTYPE; cl jsonb; v_num text; v_falta text; v_cod text[] := '{}'; p text; dc public.documentary_closures%ROWTYPE;
BEGIN
  IF p_dispatch IS NULL THEN RETURN jsonb_build_object('estado', 'SIN_PROGRAMAR', 'kind', NULL, 'codigos', '[]'::jsonb); END IF;
  SELECT * INTO d FROM public.dispatches WHERE id = p_dispatch;
  IF d.id IS NULL THEN RETURN jsonb_build_object('estado', 'SIN_PROGRAMAR', 'kind', NULL, 'codigos', '[]'::jsonb); END IF;
  IF d.status = 'PROGRAMADO' THEN
    SELECT coalesce(t.request_number::text, p_request::text) INTO v_num FROM public.transport_requests t WHERE t.id = p_request;
    v_falta := public.dispatch_documents_missing(p_dispatch);
    FOREACH p IN ARRAY coalesce(string_to_array(v_falta, '; '), '{}') LOOP
      IF v_num = ANY (string_to_array(split_part(p, ': ', 2), ', ')) THEN
        v_cod := v_cod || CASE WHEN p LIKE 'Packing List%' THEN 'PACKING_LIST_FIRMADO' ELSE 'NOTA_DESPACHO' END;
      END IF;
    END LOOP;
    IF d.docs_reissue THEN v_cod := 'REEMISION' || v_cod; END IF;
    RETURN jsonb_build_object('estado', CASE WHEN d.docs_reissue THEN 'OBSERVADO' WHEN d.docs_ready_at IS NOT NULL THEN 'LISTO_SALIDA' ELSE 'PENDIENTE' END,
      'kind', NULL, 'codigos', to_jsonb(v_cod));
  END IF;
  IF d.status NOT IN ('CANCELADO', 'CERRADO') THEN
    cl := public.settlement_checklist(p_dispatch, p_request);
    RETURN jsonb_build_object('estado', CASE WHEN cl ? 'reopened' THEN 'OBSERVADO' WHEN (cl->>'complete')::boolean THEN 'COMPLETO'
        WHEN cl->>'guide_state' IN ('OBSERVADA', 'RECHAZADA') THEN 'OBSERVADO' WHEN cl->>'guide_state' = 'RECIBIDA' THEN 'EN_VALIDACION' ELSE 'PENDIENTE' END,
      'kind', cl->>'kind',
      'codigos', CASE WHEN (cl->>'complete')::boolean THEN '[]'::jsonb ELSE coalesce(cl->'missing', '[]'::jsonb) END);
  END IF;
  SELECT * INTO dc FROM public.documentary_closures WHERE dispatch_id = p_dispatch AND request_id = p_request;
  RETURN jsonb_build_object('estado', CASE WHEN dc.status IN ('PENDIENTE', 'EN_VALIDACION', 'OBSERVADO', 'COMPLETO') THEN dc.status ELSE 'PENDIENTE' END,
    'kind', dc.service_kind,
    'codigos', CASE WHEN jsonb_typeof(dc.missing) = 'array' AND dc.status <> 'COMPLETO' THEN dc.missing ELSE '[]'::jsonb END);
END $$;

-- Evidencia de entrega de UNA guía (foto/PDF de la guía firmada), de la misma fuente que Documentos:
--   GR: conformidad del servicio (delivery_conformities + envío vigente delivery_submissions, el que sube el conductor o
--       Documentos vía settlement_upload_document). El envío cubre las guías que nombra (guide_number, normalizado); si no
--       nombra ninguna, cubre todas las del servicio. RECIBIDA → POR_VALIDAR, VALIDADA → VALIDADA, OBSERVADA/RECHAZADA → OBSERVADA.
--   ND: archivo NOTA_DESPACHO vigente en dispatch_documents con ese número → CARGADA (la nota no pasa por validación).
-- «subir»: si se puede cargar ahora con settlement_upload_document (mismas reglas que esa función y delivery_submit_core)
-- y, si no, por qué. No marca el retorno físico del cargo.
CREATE OR REPLACE FUNCTION public.guia_doc_evidencia(p_dispatch uuid, p_request uuid, p_kind text, p_guia_key text, p_tipo text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE d public.dispatches%ROWTYPE; c public.delivery_conformities%ROWTYPE; s public.delivery_submissions%ROWTYPE;
  v_nums text[]; v_cubre boolean := false; v_estado text := 'SIN_EVIDENCIA'; v_arch jsonb := '[]'; v_fecha timestamptz; v_numero text;
  v_motivo text; v_nd boolean := upper(coalesce(p_tipo, '')) = 'ND' OR p_guia_key LIKE 'ND%';
BEGIN
  IF p_dispatch IS NULL THEN
    RETURN jsonb_build_object('estado', 'SIN_EVIDENCIA', 'archivos', '[]'::jsonb, 'fecha', NULL, 'numero', NULL,
      'subir', jsonb_build_object('kind', CASE WHEN v_nd THEN 'NOTA' ELSE 'GUIA' END, 'permitido', false,
        'motivo', 'El servicio aún no tiene ruta: la guía firmada se sube después de la entrega'));
  END IF;
  SELECT * INTO d FROM public.dispatches WHERE id = p_dispatch;
  IF v_nd THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('bucket', 'dispatch_documents', 'path', x.file_path, 'nombre', x.file_name) ORDER BY x.uploaded_at), '[]'), max(x.uploaded_at)
    INTO v_arch, v_fecha
    FROM public.dispatch_documents x WHERE x.dispatch_id = p_dispatch AND x.transport_request_id = p_request AND x.doc_type = 'NOTA_DESPACHO'
      AND x.voided_at IS NULL AND public.guia_doc_key(x.document_number) = p_guia_key AND nullif(x.file_path, '') IS NOT NULL;
    v_estado := CASE WHEN p_kind = 'RECOJO' THEN 'NO_APLICA' WHEN jsonb_array_length(v_arch) > 0 THEN 'CARGADA' ELSE 'SIN_EVIDENCIA' END;
    v_motivo := CASE
      WHEN d.status = 'PROGRAMADO' THEN 'La ruta aún no sale: la nota firmada se sube después de la entrega'
      WHEN d.status IN ('CANCELADO', 'CERRADO') THEN 'La ruta está ' || lower(d.status) || ': ya no admite documentos'
      WHEN EXISTS (SELECT 1 FROM public.dispatch_final_closures f WHERE f.dispatch_id = p_dispatch) THEN 'El servicio tiene cierre final: reábralo en Torre de Control'
      WHEN p_kind = 'RECOJO' THEN 'El recojo hacia planta se liquida con Guía de Remisión' END;
  ELSE
    SELECT * INTO c FROM public.delivery_conformities WHERE dispatch_id = p_dispatch AND request_id = p_request;
    IF c.current_submission_id IS NOT NULL THEN
      SELECT * INTO s FROM public.delivery_submissions WHERE id = c.current_submission_id;
      v_numero := coalesce(nullif(btrim(s.guide_number), ''),
        (SELECT nullif(btrim(r.document_number), '') FROM public.dispatch_requests r WHERE r.dispatch_id = p_dispatch AND r.transport_request_id = p_request));
      SELECT coalesce(array_agg(DISTINCT coalesce(public.guia_doc_norm(t), public.guia_doc_key(t))), '{}') INTO v_nums
      FROM regexp_split_to_table(coalesce(v_numero, ''), '[,;/]+|\s+') t WHERE btrim(t) ~ '^[A-Za-z0-9]+-[0-9]+$';
      v_cubre := cardinality(v_nums) = 0 OR p_guia_key = ANY (v_nums);
    END IF;
    IF p_kind = 'RECOJO_CLIENTE' THEN v_estado := 'NO_APLICA';
    ELSIF v_cubre THEN
      v_estado := CASE c.state WHEN 'RECIBIDA' THEN 'POR_VALIDAR' WHEN 'VALIDADA' THEN 'VALIDADA' WHEN 'OBSERVADA' THEN 'OBSERVADA'
        WHEN 'RECHAZADA' THEN 'OBSERVADA' ELSE 'SIN_EVIDENCIA' END;
      IF v_estado <> 'SIN_EVIDENCIA' THEN
        v_arch := coalesce((SELECT jsonb_agg(jsonb_build_object('bucket', 'driver_evidence', 'path', ph, 'nombre', NULL)) FROM unnest(s.photos) ph), '[]');
        v_fecha := s.submitted_at;
      END IF;
    END IF;
    v_motivo := CASE
      WHEN d.status = 'PROGRAMADO' THEN 'La ruta aún no sale: la guía firmada se sube después de la entrega'
      WHEN d.status IN ('CANCELADO', 'CERRADO') THEN 'La ruta está ' || lower(d.status) || ': ya no admite evidencias'
      WHEN d.status = 'LIQUIDADO' THEN 'La ruta ya está liquidada: la guía firmada ya no se recibe como evidencia de entrega'
      WHEN EXISTS (SELECT 1 FROM public.dispatch_final_closures f WHERE f.dispatch_id = p_dispatch) THEN 'El servicio tiene cierre final: reábralo en Torre de Control'
      WHEN p_kind = 'RECOJO_CLIENTE' THEN 'Recojo por el cliente: el sustento es la Nota de Despacho'
      WHEN c.state = 'RECIBIDA' THEN 'Ya hay una guía firmada del servicio por validar' || coalesce(' (' || v_numero || ')', '') || ': la valida el Supervisor de Transporte'
      WHEN c.state = 'VALIDADA' THEN 'La guía firmada del servicio ya está validada' || coalesce(' (' || v_numero || ')', '') END;
  END IF;
  RETURN jsonb_build_object('estado', v_estado, 'archivos', v_arch, 'fecha', v_fecha, 'numero', v_numero,
    'subir', jsonb_build_object('kind', CASE WHEN v_nd THEN 'NOTA' ELSE 'GUIA' END, 'permitido', v_motivo IS NULL, 'motivo', v_motivo));
END $$;

-- ServiciosListado (src/lib/documentario/guias-types.ts)
CREATE OR REPLACE FUNCTION public.guias_doc_servicios(p_filtros jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  f jsonb := coalesce(p_filtros, '{}'::jsonb); v_desde date; v_hasta date; v_lim int; v_txt text; v_txt_key text;
  v_hoy date := public.guia_doc_hoy(); v_c uuid; v_res jsonb;
  -- Enlace directo (?servicio=<request_id>): ese servicio, sin importar el período
  v_rid uuid := CASE WHEN f->>'request_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (f->>'request_id')::uuid END;
BEGIN
  IF NOT public.guia_doc_puede(false) THEN RAISE EXCEPTION 'Sin permiso para Documentario' USING ERRCODE = '42501'; END IF;
  -- Sin fechas: últimos 120 días (y 30 hacia adelante para lo aún no programado); máximo un año
  v_desde := public.guia_doc_fecha(f->>'desde'); v_hasta := public.guia_doc_fecha(f->>'hasta');
  IF v_desde IS NULL AND v_hasta IS NULL THEN v_hasta := v_hoy + 30; v_desde := v_hoy - 120;
  ELSIF v_desde IS NULL THEN v_desde := v_hasta - 120;
  ELSIF v_hasta IS NULL THEN v_hasta := greatest(v_desde + 120, v_hoy + 30); END IF;
  IF v_hasta < v_desde THEN v_hasta := v_desde; END IF;
  IF v_hasta - v_desde > 366 THEN v_desde := v_hasta - 366; END IF;
  v_lim := least(greatest(coalesce(nullif(f->>'limite', '')::int, 1000), 1), 5000);
  v_txt := nullif(btrim(f->>'texto'), ''); v_txt_key := coalesce(public.guia_doc_norm(v_txt), public.guia_doc_key(v_txt));
  SELECT id INTO v_c FROM public.erp_imports WHERE kind = 'CONTRATOS' AND status = 'ACTIVA' LIMIT 1;

  WITH dr AS (   -- despacho vigente de cada solicitud
    SELECT DISTINCT ON (r.transport_request_id) r.transport_request_id dr_rid, d.id did, d.status dstatus, d.site_id dsite,
      d.modalidad, d.vehicle_plate, d.carrier_id, d.driver_name, d.tercero_conductor, to_jsonb(d)->>'tercero_placa' tercero_placa,
      ((coalesce(d.departure_time, d.start_odometer_at, d.tercero_salida_at, d.scheduled_departure)) AT TIME ZONE 'America/Lima')::date fecha_d
    FROM public.dispatch_requests r JOIN public.dispatches d ON d.id = r.dispatch_id
    WHERE d.status <> 'CANCELADO' AND coalesce(r.status, '') NOT IN ('CANCELADO', 'RETIRADO')
    ORDER BY r.transport_request_id, coalesce(d.departure_time, d.start_odometer_at, d.tercero_salida_at, d.scheduled_departure) DESC NULLS LAST),
  s0 AS (
    SELECT t.id rid, t.request_number, t.request_type, t.attention_mode, t.contract_id, t.client_id, t.supplier_id, t.pickup_customer,
      t.requester_name, t.estimated_weight, t.site_id, dr.*,
      coalesce(dr.fecha_d, (coalesce(t.required_at, t.required_date) AT TIME ZONE 'America/Lima')::date) fecha,
      CASE WHEN dr.did IS NULL THEN NULL WHEN dr.modalidad = 'TERCERO' THEN 'TERCERO'
           WHEN t.attention_mode = 'RECOJO_CLIENTE' OR upper(btrim(coalesce(dr.vehicle_plate, ''))) = 'EXTERNO' THEN 'RECOJO_CLIENTE'
           ELSE 'PROPIA' END modalidad_s,
      CASE WHEN t.request_type = 'RECOJO' THEN t.pickup_address ELSE t.delivery_address END direccion,
      upper(CASE WHEN t.request_type = 'RECOJO' THEN t.pickup_district ELSE t.delivery_district END) distrito,
      upper(CASE WHEN t.request_type = 'RECOJO' THEN t.pickup_department ELSE t.delivery_department END) region
    FROM public.transport_requests t LEFT JOIN dr ON dr.dr_rid = t.id
    WHERE coalesce(t.status, '') NOT IN ('CANCELADA', 'CANCELADO')),
  s1 AS (
    SELECT s0.*, nullif(btrim(ct.code), '') ot,
      coalesce(nullif(btrim(cl.business_name), ''), (SELECT c2.business_name FROM public.clients c2 WHERE c2.id = s0.client_id),
               (SELECT su.business_name FROM public.suppliers su WHERE su.id = s0.supplier_id), nullif(btrim(s0.pickup_customer), ''), s0.requester_name) cliente,
      CASE s0.modalidad_s WHEN 'PROPIA' THEN 'ESTANTERIAS JRM SAC' WHEN 'TERCERO' THEN (SELECT ca.business_name FROM public.carriers ca WHERE ca.id = s0.carrier_id) END transportista,
      nullif(upper(btrim(CASE WHEN s0.modalidad = 'TERCERO' THEN coalesce(nullif(s0.tercero_placa, ''), s0.vehicle_plate) ELSE s0.vehicle_plate END)), 'EXTERNO') placa,
      CASE WHEN s0.modalidad_s IN ('PROPIA', 'TERCERO') THEN CASE WHEN s0.modalidad = 'TERCERO' THEN coalesce(s0.tercero_conductor, s0.driver_name) ELSE s0.driver_name END END conductor,
      -- Estado y faltantes con la lógica de Documentos de Despacho (guia_doc_estado_documental)
      public.guia_doc_estado_documental(s0.did, s0.rid) ed,
      coalesce(dc.service_kind, CASE WHEN s0.attention_mode = 'RECOJO_CLIENTE' THEN 'RECOJO_CLIENTE' WHEN s0.request_type = 'DESPACHO' THEN 'ENTREGA' ELSE s0.request_type END) tipo_base
    FROM s0
    LEFT JOIN public.contracts ct ON ct.id = s0.contract_id
    LEFT JOIN public.clients cl ON cl.id = ct.client_id
    LEFT JOIN public.documentary_closures dc ON dc.dispatch_id = s0.did AND dc.request_id = s0.rid
    WHERE (CASE WHEN v_rid IS NOT NULL THEN s0.rid = v_rid ELSE s0.fecha BETWEEN v_desde AND v_hasta END)
      AND public.guia_doc_servicio_ok(s0.site_id, s0.did)),
  s AS (SELECT s1.*, coalesce(s1.ed->>'kind', s1.tipo_base) tipo_servicio FROM s1),
  -- Guías del servicio: las de guia_doc + números del TMS que no están ahí (referencias, documentos, entrega registrada y parada:
  -- los mismos que muestra la Torre de Control). «externa»: guía que JRM no controla, visible pero sin retorno del cargo:
  -- PROVEEDOR (recojo), OTRA_SERIE (ni T001 ni ND99) u OTRO_SERVICIO (ya asignada a otro servicio).
  gs AS (
    SELECT s.rid, s.did, s.tipo_servicio kind_ev, x.* FROM s CROSS JOIN LATERAL (
      SELECT g.guia_key, g.guia, g.tipo, g.fecha, g.retorno_estado, g.retorno_fecha, g.retorno_fuente, g.retorno_archivo,
        CASE WHEN g.retorno_estado = 'PENDIENTE' AND g.fecha IS NOT NULL THEN greatest(v_hoy - g.fecha, 0) END dias,
        (SELECT count(*) FROM onprem_datos.guia_doc_incidencia i WHERE i.guia_key = g.guia_key AND i.estado = 'ABIERTA') inc,
        g.confirmada_at, g.peso_kg, NULL::text externa
      FROM onprem_datos.guia_doc g WHERE g.request_id = s.rid
      UNION ALL
      (SELECT DISTINCT ON (n.k) n.k, n.k, coalesce(n.tipo, CASE WHEN n.k LIKE 'ND%' THEN 'ND' ELSE 'GR' END), NULL::date,
        CASE WHEN n.externa IS NULL THEN 'PENDIENTE' ELSE 'NO_APLICA' END, NULL::date, NULL, NULL,
        NULL::int, 0::bigint, NULL::timestamptz, NULL::numeric, n.externa
      FROM (SELECT n0.*, kk.k, CASE WHEN s.request_type = 'RECOJO' THEN 'PROVEEDOR' WHEN public.guia_doc_norm(n0.num) IS NULL THEN 'OTRA_SERIE'
              WHEN EXISTS (SELECT 1 FROM onprem_datos.guia_doc o WHERE o.guia_key = kk.k AND o.request_id <> s.rid) THEN 'OTRO_SERVICIO' END externa
       FROM (SELECT ref.document_number num, CASE ref.doc_type WHEN 'NOTA_DESPACHO' THEN 'ND' ELSE 'GR' END tipo, 1 prio
            FROM public.dispatch_document_references ref WHERE ref.request_id = s.rid AND ref.dispatch_id = s.did
            UNION ALL
            SELECT dd.document_number, CASE dd.doc_type WHEN 'NOTA_DESPACHO' THEN 'ND' ELSE 'GR' END, 2
            FROM public.dispatch_documents dd WHERE dd.dispatch_id = s.did AND dd.transport_request_id = s.rid AND dd.voided_at IS NULL
              AND dd.doc_type IN ('GUIA_REMISION', 'NOTA_DESPACHO') AND nullif(btrim(dd.document_number), '') IS NOT NULL
            UNION ALL
            SELECT btrim(p.p), NULL, 3
            FROM (SELECT coalesce(
                (SELECT sb.guide_number FROM public.delivery_submissions sb WHERE sb.dispatch_id = s.did AND sb.request_id = s.rid
                 AND nullif(btrim(sb.guide_number), '') IS NOT NULL ORDER BY sb.submitted_at DESC LIMIT 1),
                (SELECT q.document_number FROM public.dispatch_requests q WHERE q.dispatch_id = s.did AND q.transport_request_id = s.rid LIMIT 1)) t) e
            CROSS JOIN LATERAL regexp_split_to_table(coalesce(e.t, ''), '[,;/]+|\s+') p(p)) n0
       CROSS JOIN LATERAL (SELECT coalesce(public.guia_doc_norm(n0.num), public.guia_doc_key(n0.num)) k) kk
       WHERE btrim(n0.num) ~ '^[A-Za-z0-9]+-[0-9]+$') n
      WHERE s.did IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM onprem_datos.guia_doc g2 WHERE g2.guia_key = n.k AND g2.request_id = s.rid)
        -- Escrita solo en la entrega y quitada del servicio a mano: no reaparece
        AND NOT (n.prio = 3 AND n.externa IS NULL AND EXISTS (SELECT 1 FROM onprem_datos.guia_doc g3 WHERE g3.guia_key = n.k AND g3.request_id IS NULL))
      ORDER BY n.k, n.prio)) x),
  ga AS (
    SELECT gs.rid,
      jsonb_agg(jsonb_build_object('guia_key', gs.guia_key, 'guia', gs.guia, 'tipo', gs.tipo, 'fecha', gs.fecha,
        'retorno_estado', gs.retorno_estado, 'retorno_fecha', gs.retorno_fecha, 'retorno_fuente', gs.retorno_fuente,
        'retorno_archivo', gs.retorno_archivo, 'dias_sin_retorno', gs.dias, 'incidencias_abiertas', gs.inc,
        'confirmada_at', gs.confirmada_at, 'peso_kg', gs.peso_kg, 'externa', gs.externa,
        'evidencia', public.guia_doc_evidencia(gs.did, gs.rid, gs.kind_ev, gs.guia_key, gs.tipo)) ORDER BY gs.guia_key) guias,
      count(*) total, count(*) FILTER (WHERE gs.retorno_estado = 'RETORNADA') ret, count(*) FILTER (WHERE gs.retorno_estado = 'PENDIENTE') pend,
      count(*) FILTER (WHERE gs.retorno_estado = 'PENDIENTE' AND gs.dias > 3) venc, sum(gs.inc) inc, sum(gs.peso_kg) kg,
      string_agg(gs.guia_key || ' ' || gs.guia, ' ') txt
    FROM gs GROUP BY gs.rid),
  -- Guías del ERP sin servicio (OT o sub-OT), en la ventana del período ±20 días
  ef AS (
    SELECT DISTINCT ON (public.guia_doc_key(e.guia)) public.guia_doc_key(e.guia) k, upper(btrim(e.guia)) guia, e.fecha
    FROM public.erp_guia_fechas e WHERE e.import_id = v_c AND e.fecha BETWEEN v_desde - 20 AND v_hasta + 20
    ORDER BY public.guia_doc_key(e.guia), e.exacta DESC, e.fecha),
  -- (ni asignadas en guia_doc ni ya referenciadas en el TMS a algún servicio)
  refk AS (SELECT DISTINCT public.guia_doc_key(r.document_number) k FROM public.dispatch_document_references r),
  libre AS (
    SELECT DISTINCT eg.nro_documento, split_part(eg.nro_documento, '-', 1) base, ef.k, ef.guia, ef.fecha, gd.peso_kg
    FROM ef JOIN public.erp_contract_guias eg ON eg.import_id = v_c AND eg.guia_key = ef.k
    LEFT JOIN onprem_datos.guia_doc gd ON gd.guia_key = ef.k
    WHERE ef.k ~ '^(T001|ND99)-[0-9]+$' AND gd.request_id IS NULL AND ef.k NOT IN (SELECT k FROM refk WHERE k IS NOT NULL)),
  su AS (
    SELECT z.rid, jsonb_agg(jsonb_build_object('guia', z.k, 'guia_key', z.k, 'fecha', z.fecha, 'peso_kg', z.peso_kg) ORDER BY z.dif, z.k) sug
    FROM (
      SELECT s.rid, l.k, min(l.guia) guia, min(l.fecha) fecha, max(l.peso_kg) peso_kg, min(abs(l.fecha - s.fecha)) dif,
        row_number() OVER (PARTITION BY s.rid ORDER BY min(abs(l.fecha - s.fecha)), l.k) n
      FROM s JOIN libre l ON l.base = split_part(s.ot, '-', 1)
      WHERE s.ot IS NOT NULL AND (l.nro_documento = s.ot OR l.nro_documento LIKE s.ot || '-%' OR s.ot LIKE l.nro_documento || '-%')
        AND abs(l.fecha - s.fecha) <= 20
      GROUP BY s.rid, l.k) z
    WHERE z.n <= 10 GROUP BY z.rid),
  x AS (
    SELECT s.*, ga.guias, coalesce(ga.total, 0) total, coalesce(ga.ret, 0) ret, coalesce(ga.pend, 0) pend, coalesce(ga.venc, 0) venc,
      coalesce(ga.inc, 0) inc, ga.txt, su.sug,
      s.ed->>'estado' doc_estado,
      round(coalesce(ga.kg, nullif(s.estimated_weight, 0)) / 1000.0, 3) peso_tn
    FROM s LEFT JOIN ga ON ga.rid = s.rid LEFT JOIN su ON su.rid = s.rid),
  y AS (
    SELECT x.* FROM x
    WHERE (nullif(f->>'cliente', '') IS NULL OR x.cliente ILIKE '%' || (f->>'cliente') || '%')
      AND (nullif(f->>'transportista', '') IS NULL OR x.transportista ILIKE '%' || (f->>'transportista') || '%')
      AND (nullif(f->>'modalidad', '') IS NULL OR x.modalidad_s = f->>'modalidad')
      AND (nullif(f->>'region', '') IS NULL OR x.region = upper(f->>'region'))
      AND (nullif(f->>'doc_estado', '') IS NULL OR x.doc_estado = f->>'doc_estado')
      AND (nullif(f->>'retorno', '') IS NULL OR (f->>'retorno' = 'CON_PENDIENTES' AND x.pend > 0) OR (f->>'retorno' = 'VENCIDAS' AND x.venc > 0)
           OR (f->>'retorno' = 'COMPLETO' AND x.total > 0 AND x.pend = 0))
      AND (coalesce((f->>'sin_guia')::boolean, false) = false OR x.total = 0)
      AND (v_txt IS NULL OR x.request_number ILIKE '%' || v_txt || '%' OR x.ot ILIKE '%' || v_txt || '%' OR x.cliente ILIKE '%' || v_txt || '%'
           OR x.placa ILIKE '%' || v_txt || '%' OR x.txt ILIKE '%' || v_txt || '%' OR (v_txt_key IS NOT NULL AND x.txt ILIKE '%' || v_txt_key || '%'))),
  o AS (SELECT y.*, row_number() OVER (ORDER BY y.fecha DESC NULLS LAST, y.request_number DESC) n FROM y)
  SELECT jsonb_build_object(
    'filas', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'request_id', o.rid, 'request_number', o.request_number, 'fecha', o.fecha, 'tipo_servicio', o.tipo_servicio, 'ot', o.ot,
        'cliente', o.cliente, 'dispatch_id', o.did, 'dispatch_status', o.dstatus, 'transportista', o.transportista,
        'modalidad', o.modalidad_s, 'placa', o.placa, 'conductor', o.conductor, 'peso_tn', o.peso_tn, 'direccion', o.direccion,
        'distrito', o.distrito, 'region', o.region, 'guias', coalesce(o.guias, '[]'::jsonb), 'sugeridas', coalesce(o.sug, '[]'::jsonb),
        'doc_estado', o.doc_estado,
        'faltantes', coalesce((SELECT jsonb_agg(public.guia_doc_faltante_texto(m)) FROM jsonb_array_elements_text(o.ed->'codigos') m), '[]'::jsonb),
        -- Lo que se resuelve aquí (número de guía o nota, evidencia) o en Documentos (Packing List, rechazo, reapertura…)
        'faltantes_items', coalesce((SELECT jsonb_agg(jsonb_build_object('codigo', m, 'texto', public.guia_doc_faltante_texto(m),
            'donde', CASE WHEN m IN ('GUIA_O_NOTA', 'GUIA_REMISION', 'NOTA_DESPACHO') THEN 'GUIAS' ELSE 'DOCUMENTOS' END))
          FROM jsonb_array_elements_text(o.ed->'codigos') m), '[]'::jsonb),
        'retorno', jsonb_build_object('total', o.total, 'retornadas', o.ret, 'pendientes', o.pend, 'vencidas', o.venc))
        ORDER BY o.n) FROM o WHERE o.n <= v_lim), '[]'::jsonb),
    'resumen', (SELECT jsonb_build_object('servicios', count(*), 'sin_guia', count(*) FILTER (WHERE total = 0), 'guias', coalesce(sum(total), 0),
        'peso_tn', round(coalesce(sum(peso_tn), 0), 3),
        'pct_retorno', CASE WHEN sum(ret + pend) > 0 THEN round(sum(ret) * 100.0 / sum(ret + pend), 1) END,
        'pendientes', coalesce(sum(pend), 0), 'vencidas', coalesce(sum(venc), 0),
        'doc_completos', count(*) FILTER (WHERE doc_estado = 'COMPLETO'), 'incidencias_abiertas', coalesce(sum(inc), 0)) FROM y),
    'opciones', jsonb_build_object(
      'clientes', coalesce((SELECT jsonb_agg(DISTINCT btrim(cliente)) FROM x WHERE nullif(btrim(cliente), '') IS NOT NULL), '[]'::jsonb),
      'transportistas', coalesce((SELECT jsonb_agg(DISTINCT btrim(transportista)) FROM x WHERE nullif(btrim(transportista), '') IS NOT NULL), '[]'::jsonb),
      'regiones', coalesce((SELECT jsonb_agg(DISTINCT region) FROM x WHERE nullif(btrim(region), '') IS NOT NULL), '[]'::jsonb)),
    'truncado', (SELECT count(*) FROM y) > v_lim)
  INTO v_res;
  RETURN v_res;
END $$;

-- Asignar guías a un servicio (y registrarlas en dispatch_document_references para el cierre documentario del TMS).
-- En un recojo la guía la emite el proveedor (cualquier serie: EG07, T002, incluso T001) y en un traslado puede ser de
-- cualquiera de los dos. La del proveedor queda solo como referencia del despacho: JRM no controla su retorno (sin guia_doc).
CREATE OR REPLACE FUNCTION public.guias_doc_asignar(p_request uuid, p_guias text[], p_tipo text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  sv record; v_raw text; v_key text; v_tipo text; v_ptipo text := upper(btrim(coalesce(p_tipo, ''))); g onprem_datos.guia_doc;
  v_ok int := 0; v_err jsonb := '[]'; v_otro jsonb; v_fecha date; v_refs text[] := '{}'; v_existe boolean; v_n int;
  v_servicio text := (SELECT upper(coalesce(t.request_type, 'DESPACHO')) FROM public.transport_requests t WHERE t.id = p_request);
BEGIN
  IF NOT public.guia_doc_puede(true) THEN RETURN jsonb_build_object('success', false, 'error', 'Sin permiso para Documentario'); END IF;
  v_ptipo := CASE v_ptipo WHEN '' THEN NULL WHEN 'GUIA_REMISION' THEN 'GR' WHEN 'NOTA_DESPACHO' THEN 'ND' ELSE v_ptipo END;
  IF v_ptipo IS NOT NULL AND v_ptipo NOT IN ('GR', 'ND') THEN RETURN jsonb_build_object('success', false, 'error', 'Tipo inválido (GR o ND)'); END IF;
  SELECT * INTO sv FROM public.guia_doc_servicio(p_request);
  IF sv.request_id IS NULL OR NOT public.guia_doc_servicio_ok(sv.site_id, sv.dispatch_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Servicio no encontrado o de otra sede'); END IF;
  IF sv.request_status IN ('CANCELADA', 'CANCELADO') THEN RETURN jsonb_build_object('success', false, 'error', 'El servicio está cancelado'); END IF;
  IF coalesce(cardinality(p_guias), 0) NOT BETWEEN 1 AND 50 THEN RETURN jsonb_build_object('success', false, 'error', 'Indique entre 1 y 50 guías'); END IF;

  FOREACH v_raw IN ARRAY p_guias LOOP
    v_key := public.guia_doc_norm(v_raw);
    -- Guía del proveedor
    IF v_servicio = 'RECOJO' OR (v_servicio = 'TRASLADO' AND v_key IS NULL) THEN
      v_key := coalesce(v_key, public.guia_num_key(regexp_replace(upper(coalesce(v_raw, '')), '^\s*(GR|GU[IÍ]A)\s+', '')));
      IF v_key IS NULL OR v_key !~ '^[A-Z0-9]{3,4}-[1-9][0-9]{0,9}$' THEN
        v_err := v_err || jsonb_build_object('guia', v_raw, 'error', 'Número inválido: escriba la serie y el número de la guía (p. ej. EG07-5397)'); CONTINUE; END IF;
      IF v_ptipo = 'ND' OR v_key LIKE 'ND99-%' THEN
        v_err := v_err || jsonb_build_object('guia', v_raw, 'error', 'El recojo se sustenta con la guía de remisión del proveedor, no con una Nota de Despacho'); CONTINUE; END IF;
      IF sv.dispatch_id IS NULL THEN
        v_err := v_err || jsonb_build_object('guia', v_raw, 'error', 'El servicio aún no tiene ruta: la guía del proveedor se registra cuando esté programado'); CONTINUE; END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended('guia:' || v_key, 0));
      v_otro := public.guia_ocupada(v_key, p_request);
      IF v_otro IS NOT NULL THEN
        v_err := v_err || jsonb_build_object('guia', v_key, 'error', public.guia_ocupada_texto(v_otro), 'detalle', v_otro); CONTINUE; END IF;
      IF NOT EXISTS (SELECT 1 FROM public.dispatch_document_references r WHERE r.dispatch_id = sv.dispatch_id AND r.request_id = p_request
                     AND r.doc_type = 'GUIA_REMISION' AND public.guia_num_key(r.document_number) = v_key) THEN
        INSERT INTO public.dispatch_document_references (dispatch_id, request_id, doc_type, document_number, created_by)
        VALUES (sv.dispatch_id, p_request, 'GUIA_REMISION', v_key, auth.uid());
        v_refs := v_refs || v_key;
        PERFORM public.guia_doc_evento(v_key, 'ASIGNADA', jsonb_build_object('request_id', p_request, 'request_number', sv.request_number, 'dispatch_id', sv.dispatch_id, 'emisor', 'PROVEEDOR'));
      END IF;
      v_ok := v_ok + 1; CONTINUE;
    END IF;
    IF v_key IS NULL THEN
      v_err := v_err || jsonb_build_object('guia', v_raw, 'error', 'Número inválido: use la serie T001 o ND99 (p. ej. T001-6531)'); CONTINUE; END IF;
    v_tipo := CASE WHEN v_key LIKE 'ND99-%' THEN 'ND' ELSE 'GR' END;
    IF v_ptipo IS NOT NULL AND v_ptipo <> v_tipo THEN
      v_err := v_err || jsonb_build_object('guia', v_raw, 'error', 'La serie no corresponde al tipo ' || v_ptipo); CONTINUE; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('guia:' || v_key, 0));
    SELECT * INTO g FROM onprem_datos.guia_doc WHERE guia_key = v_key FOR UPDATE;
    v_existe := FOUND;
    -- Ya registrada en otro servicio: entrega del conductor, Documentos o esta pantalla (zz-guias-sin-duplicar.sql)
    v_otro := public.guia_ocupada(v_key, p_request, 'JRM');
    IF v_otro IS NOT NULL THEN
      v_err := v_err || jsonb_build_object('guia', v_key, 'error', public.guia_ocupada_texto(v_otro), 'detalle', v_otro); CONTINUE; END IF;

    IF NOT v_existe THEN
      SELECT e.fecha INTO v_fecha FROM public.erp_guia_fechas e JOIN public.erp_imports i ON i.id = e.import_id AND i.kind = 'CONTRATOS' AND i.status = 'ACTIVA'
      WHERE e.guia_key = v_key ORDER BY e.exacta DESC LIMIT 1;
      INSERT INTO onprem_datos.guia_doc (guia_key, guia, tipo, fecha, ot, cliente, transportista, modalidad, placa, marca, conductor,
        conductor_doc, direccion, region, provincia, distrito, dispatch_id, request_id, origen, updated_by)
      VALUES (v_key, v_key, v_tipo, coalesce(v_fecha, sv.fecha), sv.ot, sv.cliente, sv.transportista, sv.modalidad, sv.placa, sv.marca,
        sv.conductor, sv.conductor_doc, sv.direccion, sv.region, sv.provincia, sv.distrito, sv.dispatch_id, p_request, 'MANUAL', auth.uid());
    ELSE
      UPDATE onprem_datos.guia_doc x SET
        request_id = p_request, dispatch_id = sv.dispatch_id, editados = array_remove(x.editados, 'request_id'),
        ot = CASE WHEN x.ot IS NULL AND NOT 'ot' = ANY (x.editados) THEN sv.ot ELSE x.ot END,
        cliente = CASE WHEN x.cliente IS NULL AND NOT 'cliente' = ANY (x.editados) THEN sv.cliente ELSE x.cliente END,
        transportista = CASE WHEN x.transportista IS NULL AND NOT 'transportista' = ANY (x.editados) THEN sv.transportista ELSE x.transportista END,
        modalidad = CASE WHEN x.modalidad IS NULL AND NOT 'modalidad' = ANY (x.editados) THEN sv.modalidad ELSE x.modalidad END,
        placa = CASE WHEN x.placa IS NULL AND NOT 'placa' = ANY (x.editados) THEN sv.placa ELSE x.placa END,
        marca = CASE WHEN x.marca IS NULL AND NOT 'marca' = ANY (x.editados) THEN sv.marca ELSE x.marca END,
        conductor = CASE WHEN x.conductor IS NULL AND NOT 'conductor' = ANY (x.editados) THEN sv.conductor ELSE x.conductor END,
        conductor_doc = CASE WHEN x.conductor_doc IS NULL AND NOT 'conductor_doc' = ANY (x.editados) THEN sv.conductor_doc ELSE x.conductor_doc END,
        direccion = CASE WHEN x.direccion IS NULL AND NOT 'direccion' = ANY (x.editados) THEN sv.direccion ELSE x.direccion END,
        region = CASE WHEN x.region IS NULL AND NOT 'region' = ANY (x.editados) THEN sv.region ELSE x.region END,
        provincia = CASE WHEN x.provincia IS NULL AND NOT 'provincia' = ANY (x.editados) THEN sv.provincia ELSE x.provincia END,
        distrito = CASE WHEN x.distrito IS NULL AND NOT 'distrito' = ANY (x.editados) THEN sv.distrito ELSE x.distrito END,
        updated_at = now(), updated_by = auth.uid()
      WHERE x.guia_key = v_key;
    END IF;
    -- Cierre documentario del TMS: mismo formato que link_dispatch_document_numbers (T001-6531)
    IF sv.dispatch_id IS NOT NULL AND auth.uid() IS NOT NULL THEN
      INSERT INTO public.dispatch_document_references (dispatch_id, request_id, doc_type, document_number, created_by)
      VALUES (sv.dispatch_id, p_request, CASE v_tipo WHEN 'ND' THEN 'NOTA_DESPACHO' ELSE 'GUIA_REMISION' END, v_key, auth.uid())
      ON CONFLICT (dispatch_id, request_id, doc_type, document_number) DO NOTHING;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      IF v_n > 0 THEN v_refs := v_refs || v_key; END IF;
    END IF;
    PERFORM public.guia_doc_evento(v_key, 'ASIGNADA', jsonb_build_object('request_id', p_request, 'request_number', sv.request_number, 'dispatch_id', sv.dispatch_id));
    v_ok := v_ok + 1;
  END LOOP;
  IF cardinality(v_refs) > 0 THEN
    INSERT INTO public.dispatch_events (dispatch_id, event_type, description, created_by)
    VALUES (sv.dispatch_id, 'NUMEROS_DOCUMENTARIOS_VINCULADOS', 'Guías y retorno · solicitud ' || sv.request_number || ' · ' || array_to_string(v_refs, ', '), auth.uid());
  END IF;
  RETURN jsonb_build_object('success', true, 'asignadas', v_ok, 'errores', v_err);
END $$;

CREATE OR REPLACE FUNCTION public.guias_doc_desasignar(p_request uuid, p_guia_key text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_key text := public.guia_num_key(p_guia_key); g onprem_datos.guia_doc; v_asignada boolean; v_refs int; v_entregas int := 0; s record; v_ref uuid;
BEGIN
  IF NOT public.guia_doc_puede(true) THEN RETURN jsonb_build_object('success', false, 'error', 'Sin permiso para Documentario'); END IF;
  SELECT * INTO g FROM onprem_datos.guia_doc WHERE guia_key = v_key AND request_id = p_request FOR UPDATE;
  v_asignada := FOUND;
  -- También se quita del número que registró la entrega: si no, la guía quedaría en dos servicios al asignarla a otro.
  -- Las fotos y la conformidad se conservan; el número anterior queda en el evento del despacho.
  FOR s IN SELECT x.id, x.dispatch_id FROM public.delivery_submissions x WHERE x.request_id = p_request
             AND EXISTS (SELECT 1 FROM regexp_split_to_table(coalesce(x.guide_number, ''), '[,;/]+|\s+') n WHERE public.guia_num_key(n) = v_key) FOR UPDATE LOOP
    IF NOT public.guia_doc_sede_ok(s.dispatch_id) THEN RETURN jsonb_build_object('success', false, 'error', 'Servicio de otra sede'); END IF;
    IF EXISTS (SELECT 1 FROM public.dispatch_final_closures c WHERE c.dispatch_id = s.dispatch_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'El servicio tiene cierre final: reábralo en Torre de Control para cambiar su guía'); END IF;
    v_entregas := v_entregas + 1;
  END LOOP;
  -- Guía del proveedor (recojo o traslado): está solo como referencia del despacho
  FOR s IN SELECT DISTINCT r.dispatch_id FROM public.dispatch_document_references r WHERE r.request_id = p_request AND public.guia_num_key(r.document_number) = v_key LOOP
    IF NOT public.guia_doc_sede_ok(s.dispatch_id) THEN RETURN jsonb_build_object('success', false, 'error', 'Servicio de otra sede'); END IF;
    IF NOT v_asignada AND EXISTS (SELECT 1 FROM public.dispatch_final_closures c WHERE c.dispatch_id = s.dispatch_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'El servicio tiene cierre final: reábralo en Torre de Control para cambiar su guía'); END IF;
    v_ref := s.dispatch_id;
  END LOOP;
  IF (NOT v_asignada AND v_entregas = 0 AND v_ref IS NULL) OR (v_asignada AND NOT public.guia_doc_sede_ok(g.dispatch_id)) THEN
    RETURN jsonb_build_object('success', false, 'error', 'La guía no está asignada a este servicio'); END IF;
  IF v_asignada THEN
    UPDATE onprem_datos.guia_doc SET request_id = NULL, dispatch_id = NULL,
      editados = ARRAY(SELECT DISTINCT unnest(editados || ARRAY['request_id']) ORDER BY 1), updated_at = now(), updated_by = auth.uid()
    WHERE guia_key = v_key;
  END IF;
  DELETE FROM public.dispatch_document_references WHERE request_id = p_request AND public.guia_num_key(document_number) = v_key;
  GET DIAGNOSTICS v_refs = ROW_COUNT;
  IF v_entregas > 0 THEN
    INSERT INTO public.dispatch_events (dispatch_id, event_type, description, created_by)
    SELECT DISTINCT x.dispatch_id, 'GUIA_ENTREGA_NUMERO_RETIRADO', 'Guías y retorno · solicitud ' || p_request || ' · la entrega registraba ' || v_key, auth.uid()
    FROM public.delivery_submissions x WHERE x.request_id = p_request AND EXISTS (SELECT 1 FROM regexp_split_to_table(coalesce(x.guide_number, ''), '[,;/]+|\s+') n WHERE public.guia_num_key(n) = v_key);
    UPDATE public.delivery_submissions x SET guide_number = (
        SELECT nullif(string_agg(n, ', '), '') FROM regexp_split_to_table(x.guide_number, '[,;/]+|\s+') n
        WHERE n <> '' AND public.guia_num_key(n) IS DISTINCT FROM v_key)
    WHERE x.request_id = p_request AND EXISTS (SELECT 1 FROM regexp_split_to_table(coalesce(x.guide_number, ''), '[,;/]+|\s+') n WHERE public.guia_num_key(n) = v_key);
  END IF;
  IF v_refs > 0 AND coalesce(g.dispatch_id, v_ref) IS NOT NULL THEN
    INSERT INTO public.dispatch_events (dispatch_id, event_type, description, created_by)
    VALUES (coalesce(g.dispatch_id, v_ref), 'NUMEROS_DOCUMENTARIOS_DESVINCULADOS', 'Guías y retorno · solicitud ' || p_request || ' · ' || v_key, auth.uid());
  END IF;
  PERFORM public.guia_doc_evento(v_key, 'DESASIGNADA', jsonb_build_object('request_id', p_request, 'dispatch_id', coalesce(g.dispatch_id, v_ref), 'referencias', v_refs, 'entregas', v_entregas));
  RETURN jsonb_build_object('success', true);
END $$;

-- ── Permisos ─────────────────────────────────────────────────────────────────────────────────────────────────────
DO $perm$
DECLARE f text;
BEGIN
  -- Auxiliares: solo para el dueño (las llaman las funciones expuestas)
  FOREACH f IN ARRAY ARRAY['public.guia_doc_es_usuario()', 'public.guia_doc_puede(boolean)', 'public.guia_doc_hoy()',
    'public.guia_doc_json(onprem_datos.guia_doc)', 'public.guia_doc_resumen(text[])', 'public.guia_doc_evento(text, text, jsonb)',
    'public.guia_doc_tms(date)', 'public.guia_doc_erp(date)', 'public.guia_doc_sede_ok(uuid)', 'public.guia_doc_fecha(text)',
    'public.guia_doc_inicio_control()', 'public.guia_doc_aplicar_inicio_control()',
    'public.guia_doc_norm(text)', 'public.guia_doc_servicio(uuid)', 'public.guia_doc_servicio_ok(uuid, uuid)', 'public.guia_doc_faltante_texto(text)',
    'public.guia_doc_estado_documental(uuid, uuid)', 'public.guia_doc_evidencia(uuid, uuid, text, text, text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
  END LOOP;
  -- La usan las políticas de Storage (se evalúan con el rol del usuario)
  ALTER FUNCTION public.guia_doc_storage_ok(text, boolean) OWNER TO postgres;
  REVOKE ALL ON FUNCTION public.guia_doc_storage_ok(text, boolean) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.guia_doc_storage_ok(text, boolean) TO authenticated, service_role;
  FOREACH f IN ARRAY ARRAY['public.guias_doc_sincronizar(date)', 'public.guias_doc_listar(jsonb)', 'public.guias_doc_guardar(text, jsonb)',
    'public.guias_doc_confirmar(text[])', 'public.guias_doc_retorno(text[], text, date, text, text)', 'public.guias_doc_incidencia(text, jsonb)',
    'public.guias_doc_faltantes(date, date)', 'public.guias_doc_reporte(text, date)', 'public.guias_doc_servicios(jsonb)',
    'public.guias_doc_asignar(uuid, text[], text)', 'public.guias_doc_desasignar(uuid, text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
  -- Importación del histórico: solo service_role / supabase_admin (importar-despachos-excel.ps1)
  ALTER FUNCTION public.guias_doc_importar(jsonb) OWNER TO postgres;
  REVOKE ALL ON FUNCTION public.guias_doc_importar(jsonb) FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.guias_doc_importar(jsonb) TO service_role;
END $perm$;
ALTER TABLE onprem_datos.guia_doc OWNER TO postgres;
ALTER TABLE onprem_datos.guia_doc_incidencia OWNER TO postgres;
ALTER TABLE onprem_datos.guia_doc_evento OWNER TO postgres;

-- ── Storage: cargo de retorno (foto/PDF) ─────────────────────────────────────────────────────────────────────────
-- Bucket de Documentos de Despacho: «<dispatch_id>/guias-retorno/<guia_key>/<ts>.<ext>» (permiso documentario + sede
-- del despacho) o, sin despacho, «guias-retorno/<guia_key>/<ts>.<ext>» (solo permiso). La política propia del bucket
-- excluye al rol Asistente Documentario, por eso estas. Borrar: solo el propio archivo.
DROP POLICY IF EXISTS onprem_guias_retorno_subir ON storage.objects;
CREATE POLICY onprem_guias_retorno_subir ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'dispatch_documents' AND public.guia_doc_storage_ok(name, true));
DROP POLICY IF EXISTS onprem_guias_retorno_leer ON storage.objects;
CREATE POLICY onprem_guias_retorno_leer ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'dispatch_documents' AND public.guia_doc_storage_ok(name, false));
DROP POLICY IF EXISTS onprem_guias_retorno_borrar ON storage.objects;
CREATE POLICY onprem_guias_retorno_borrar ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'dispatch_documents' AND owner = auth.uid() AND public.guia_doc_storage_ok(name, true));

-- ── pg_cron local ────────────────────────────────────────────────────────────────────────────────────────────────
SELECT cron.schedule('guias-doc-sincronizar', '*/15 * * * *', $c$SET statement_timeout = '3min'; SELECT public.guias_doc_sincronizar(CURRENT_DATE - 60)$c$);

-- ── Evidencia ≠ retorno (18-dic-2026) ────────────────────────────────────────────────────────────────────────────
-- La sincronización marcaba RETORNADA (fuente CONDUCTOR) cuando el conductor subía la guía firmada (dispatch_cargos, que
-- llena el trigger delivery_record_cargo, o conformidad VALIDADA). Eso es evidencia de entrega, no el cargo físico en
-- oficina: esas guías vuelven a PENDIENTE (o NO_APLICA si son anteriores al inicio del control) con un evento
-- RETORNO_REVERTIDO. El archivo se quita solo si era el de dispatch_cargos (puesto por la regla). Idempotente: después
-- no queda ninguna fila con fuente CONDUCTOR y la sincronización ya no la produce. (Los NO_APLICA/AUTO vienen del recojo
-- en planta o del inicio del control, no de esta regla: no se tocan.)
DO $revertir$
DECLARE v_antes int; v_rev int; v_na int;
BEGIN
  SELECT count(*) INTO v_antes FROM onprem_datos.guia_doc WHERE retorno_fuente = 'CONDUCTOR';
  WITH v AS (
    SELECT g.guia_key, g.retorno_estado, g.retorno_fecha, g.retorno_archivo,
      g.retorno_archivo IS NOT NULL AND g.retorno_archivo IS NOT DISTINCT FROM (SELECT c.file_path FROM public.dispatch_cargos c WHERE c.dispatch_id = g.dispatch_id) archivo_regla
    FROM onprem_datos.guia_doc g WHERE g.retorno_fuente = 'CONDUCTOR' FOR UPDATE),
  u AS (
    UPDATE onprem_datos.guia_doc g SET retorno_estado = 'PENDIENTE', retorno_fuente = NULL, retorno_fecha = NULL,
      retorno_archivo = CASE WHEN v.archivo_regla THEN NULL ELSE g.retorno_archivo END, updated_at = now()
    FROM v WHERE v.guia_key = g.guia_key
    RETURNING g.guia_key),
  e AS (
    INSERT INTO onprem_datos.guia_doc_evento (guia_key, accion, detalle)
    SELECT v.guia_key, 'RETORNO_REVERTIDO', jsonb_build_object('antes', v.retorno_estado, 'fuente', 'CONDUCTOR', 'fecha', v.retorno_fecha,
      'archivo', v.retorno_archivo, 'archivo_quitado', v.archivo_regla,
      'motivo', 'La guía firmada del conductor es evidencia de entrega, no el retorno físico del cargo')
    FROM v JOIN u ON u.guia_key = v.guia_key)
  SELECT count(*) INTO v_rev FROM u;
  v_na := public.guia_doc_aplicar_inicio_control();
  RAISE NOTICE 'Retornos CONDUCTOR antes: %, revertidos a PENDIENTE: %, pasados a NO_APLICA (anteriores al control): %, CONDUCTOR después: %',
    v_antes, v_rev, v_na, (SELECT count(*) FROM onprem_datos.guia_doc WHERE retorno_fuente = 'CONDUCTOR');
END $revertir$;

SELECT 'guías anteriores al inicio del control pasadas a NO_APLICA: ' || public.guia_doc_aplicar_inicio_control();

NOTIFY pgrst, 'reload schema';

COMMIT;
