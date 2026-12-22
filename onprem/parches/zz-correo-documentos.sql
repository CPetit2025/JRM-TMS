-- Correos del TMS (on-prem). Contrato: docs\onprem\correo-documentos.md. Solo hay DOS casos:
--   1. DOCUMENTOS (automático): una ENTREGA con la guía validada (o Nota de Despacho con archivo) y el Packing List cargado.
--   2. PROGRAMA (a pedido): el Programa de despacho FR-DT.004, cuando un usuario lo confirma.
-- Va solo al administrador de contrato registrado para la OT. Sin administrador NO se envía: espera hasta que se registre.
-- onprem\correo\correo.ps1 (tarea «OnPrem Correo documentos», cada 5 min) arma los adjuntos y envía por Resend.
-- Los datos viven en onprem_datos: la copia de producción no los borra. Idempotente.
--   Servicio (solo service_role / supabase_admin): correo_doc_encolar(), correo_doc_tomar(n), correo_doc_resultado(...)
--   Guías y retorno → Envíos: correo_doc_panel(), correo_doc_ots(), correo_doc_enviar(request), correo_doc_configurar(jsonb),
--     correo_doc_asignar(ots[], correos[]). Programa de despacho: correo_prog_previa(...), correo_prog_enviar(...)
-- Configuran: Administrador y Supervisor de Transporte (correo_doc_gestor).
-- Seguridad: modo inicial SIMULACION; PILOTO manda TODO a un solo correo; solo se escribe a los dominios permitidos.
BEGIN;

CREATE SCHEMA IF NOT EXISTS onprem_datos;

CREATE TABLE IF NOT EXISTS onprem_datos.correo_doc_config (
  id              boolean PRIMARY KEY DEFAULT true CHECK (id),
  modo            text NOT NULL DEFAULT 'SIMULACION' CHECK (modo IN ('APAGADO', 'SIMULACION', 'PILOTO', 'ACTIVO')),
  desde           timestamptz NOT NULL DEFAULT now(),   -- solo lo completado desde aquí (cambia al cambiar de modo)
  piloto_correo   text,
  remitente       text NOT NULL DEFAULT 'JRM Logística - Despachos <despachos@jrmlogistica.com>',
  responder_a     text,
  docs_activo     boolean NOT NULL DEFAULT true,        -- caso 1: documentos completos
  programa_activo boolean NOT NULL DEFAULT true,        -- caso 2: programa de despacho
  dominios        text[] NOT NULL DEFAULT '{jrmsac.com.pe}',
  tope_diario     integer NOT NULL DEFAULT 90 CHECK (tope_diario BETWEEN 1 AND 100),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid
);
INSERT INTO onprem_datos.correo_doc_config (id) VALUES (true) ON CONFLICT DO NOTHING;

-- Versión anterior: copia fija, correos por defecto y resumen diario (retirados el 22-dic-2026)
ALTER TABLE onprem_datos.correo_doc_config ADD COLUMN IF NOT EXISTS docs_activo boolean NOT NULL DEFAULT true, ADD COLUMN IF NOT EXISTS programa_activo boolean NOT NULL DEFAULT true,
  DROP COLUMN IF EXISTS copia_correos, DROP COLUMN IF EXISTS defecto_correos, DROP COLUMN IF EXISTS resumen_correos, DROP COLUMN IF EXISTS resumen_hora;

-- Administrador de contrato registrado por OT (clave = código de la OT). Son correos, no usuarios: hay quien no entra al TMS.
CREATE TABLE IF NOT EXISTS onprem_datos.correo_doc_regla (
  clave text NOT NULL PRIMARY KEY, correos text[] NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid
);
-- Versión anterior: también había reglas por cliente. Pasan a cada OT de ese cliente, salvo las que ya tienen titular en Contratos.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'onprem_datos' AND table_name = 'correo_doc_regla' AND column_name = 'ambito') THEN
    INSERT INTO onprem_datos.correo_doc_regla (ambito, clave, correos, updated_by)
    SELECT 'OT', c.code, r.correos, r.updated_by FROM onprem_datos.correo_doc_regla r JOIN public.contracts c ON c.client_id::text = r.clave AND c.parent_contract_id IS NULL
    WHERE r.ambito = 'CLIENTE' AND NOT EXISTS (SELECT 1 FROM public.contract_user_assignments a WHERE a.contract_id = c.id AND a.active AND a.role = 'ADMIN_CONTRATO')
    ON CONFLICT DO NOTHING;
    DELETE FROM onprem_datos.correo_doc_regla WHERE ambito = 'CLIENTE';
    ALTER TABLE onprem_datos.correo_doc_regla DROP CONSTRAINT correo_doc_regla_pkey, DROP COLUMN ambito, ADD PRIMARY KEY (clave);
  END IF;
END $$;
DROP FUNCTION IF EXISTS public.correo_doc_asignar(text, uuid[]);
DROP FUNCTION IF EXISTS public.correo_doc_asignar(text, text, text[]);

CREATE TABLE IF NOT EXISTS onprem_datos.correo_doc_envio (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tipo            text NOT NULL CHECK (tipo IN ('DOCUMENTOS', 'RESUMEN', 'PROGRAMA')),  -- RESUMEN: solo historial
  modo            text NOT NULL CHECK (modo IN ('SIMULACION', 'PILOTO', 'ACTIVO')),
  dispatch_id     uuid,                                 -- sin FK: public se reemplaza en cada copia de producción
  request_id      uuid,
  huella          text NOT NULL,                        -- archivos incluidos (o periodo y filas, en el programa)
  actualizado     boolean NOT NULL DEFAULT false,
  manual          boolean NOT NULL DEFAULT false,
  estado          text NOT NULL DEFAULT 'PENDIENTE'
                  CHECK (estado IN ('PENDIENTE', 'ENVIANDO', 'ENVIADO', 'SIMULADO', 'ERROR', 'SIN_DESTINATARIO', 'CANCELADO')),
  para            text[] NOT NULL DEFAULT '{}',
  copia           text[] NOT NULL DEFAULT '{}',
  reales          text[] NOT NULL DEFAULT '{}',         -- a quién iría en modo ACTIVO
  datos           jsonb NOT NULL,
  intentos        integer NOT NULL DEFAULT 0,
  proximo_intento timestamptz NOT NULL DEFAULT now(),
  tomado_at       timestamptz,
  error           text,
  proveedor_id    text,
  enviado_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid
);
CREATE UNIQUE INDEX IF NOT EXISTS correo_doc_envio_unico ON onprem_datos.correo_doc_envio (dispatch_id, request_id, modo, huella)
  WHERE tipo = 'DOCUMENTOS' AND NOT manual AND estado <> 'CANCELADO';
ALTER TABLE onprem_datos.correo_doc_envio DROP CONSTRAINT IF EXISTS correo_doc_envio_tipo_check;
ALTER TABLE onprem_datos.correo_doc_envio ADD CONSTRAINT correo_doc_envio_tipo_check CHECK (tipo IN ('DOCUMENTOS', 'RESUMEN', 'PROGRAMA'));
DROP INDEX IF EXISTS onprem_datos.correo_doc_resumen_unico;
-- Doble clic: el mismo programa para la misma persona no entra dos veces mientras está en cola
CREATE UNIQUE INDEX IF NOT EXISTS correo_doc_programa_unico ON onprem_datos.correo_doc_envio (modo, huella, reales)
  WHERE tipo = 'PROGRAMA' AND estado IN ('PENDIENTE', 'ENVIANDO');
UPDATE onprem_datos.correo_doc_envio SET estado = 'CANCELADO', error = 'Resumen diario retirado' WHERE tipo = 'RESUMEN' AND estado IN ('PENDIENTE', 'SIN_DESTINATARIO');
CREATE INDEX IF NOT EXISTS correo_doc_envio_cola ON onprem_datos.correo_doc_envio (estado, proximo_intento);

-- ── Correos válidos: formato, minúsculas, sin repetir y solo de los dominios permitidos ──
CREATE OR REPLACE FUNCTION public.correo_doc_validos(p text[])
RETURNS text[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE(array_agg(DISTINCT v ORDER BY v), '{}')
  FROM (SELECT lower(trim(x)) v FROM unnest(COALESCE(p, '{}')) x) z, onprem_datos.correo_doc_config c
  WHERE v ~ '^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$' AND split_part(v, '@', 2) = ANY (c.dominios);
$$;

-- ── Quién administra los correos: Administrador y Supervisor de Transporte ──
CREATE OR REPLACE FUNCTION public.correo_doc_gestor()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.profiles p JOIN public.roles r ON r.id = p.role_id
    WHERE p.id = auth.uid() AND p.is_active AND r.name IN ('Administrador', 'Supervisor de Transporte'));
$$;

-- ── Administrador de una OT: el registrado aquí; si no hay, el titular de Contratos. Una sub-OT usa el de su OT ──
CREATE OR REPLACE FUNCTION public.correo_doc_regla_de(p_ot text, OUT origen text, OUT correos text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_madre text;
BEGIN
  origen := 'OT';
  correos := public.correo_doc_validos((SELECT r.correos FROM onprem_datos.correo_doc_regla r WHERE r.clave = p_ot));
  IF cardinality(correos) > 0 THEN RETURN; END IF;
  origen := 'CONTRATOS';
  correos := public.correo_doc_validos(ARRAY(SELECT u.email::text FROM public.contract_user_assignments a JOIN public.contracts c ON c.id = a.contract_id
    JOIN public.profiles p ON p.id = a.user_id AND p.is_active JOIN auth.users u ON u.id = p.id
    WHERE c.code = p_ot AND a.active AND a.role = 'ADMIN_CONTRATO'));
  IF cardinality(correos) > 0 THEN RETURN; END IF;
  SELECT m.code INTO v_madre FROM public.contracts c JOIN public.contracts m ON m.id = c.parent_contract_id WHERE c.code = p_ot AND m.code <> p_ot;
  IF v_madre IS NOT NULL THEN SELECT z.origen, z.correos INTO origen, correos FROM public.correo_doc_regla_de(v_madre) z; RETURN; END IF;
  origen := NULL;
END $$;
CREATE OR REPLACE FUNCTION public.correo_doc_destinos(p_ot text)
RETURNS text[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT correos FROM public.correo_doc_regla_de(p_ot);
$$;
-- Usuarios del TMS para la campana: los que tienen ese correo (hay quienes entran con @jrm.com: se compara lo que va antes de @)
CREATE OR REPLACE FUNCTION public.correo_doc_usuarios(p_correos text[])
RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE(array_agg(DISTINCT p.id), '{}') FROM unnest(p_correos) x
  JOIN auth.users u ON split_part(lower(u.email), '@', 1) = split_part(lower(x), '@', 1) JOIN public.profiles p ON p.id = u.id AND p.is_active;
$$;
DROP FUNCTION IF EXISTS public.correo_doc_usuarios(text);

-- ── Un servicio: datos del correo, archivos y si está listo (mismas reglas que el cierre documentario, sin contar los
--    cierres manuales: aquí tienen que existir los archivos) ──
CREATE OR REPLACE FUNCTION public.correo_doc_servicio(p_dispatch uuid, p_request uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE k jsonb := public.settlement_checklist_rules(p_dispatch, p_request); d public.dispatches%ROWTYPE; t public.transport_requests%ROWTYPE;
  s record; v_arch jsonb := '[]'; v_pack jsonb; v_nota jsonb; v_guia_ok boolean; v_rev timestamptz; v_falta text[] := '{}';
  v_hecho timestamptz; v_ot text; v_cliente text; v_guias text[]; v_reabierto boolean;
BEGIN
  SELECT * INTO d FROM public.dispatches WHERE id = p_dispatch;
  SELECT * INTO t FROM public.transport_requests WHERE id = p_request;
  IF d.id IS NULL OR t.id IS NULL THEN RETURN NULL; END IF;
  SELECT c.code, cl.business_name INTO v_ot, v_cliente FROM public.contracts c LEFT JOIN public.clients cl ON cl.id = c.client_id WHERE c.id = t.contract_id;
  IF v_cliente IS NULL THEN SELECT business_name INTO v_cliente FROM public.clients WHERE id = t.client_id; END IF;

  SELECT x.* INTO s FROM public.delivery_conformities c JOIN public.delivery_submissions x ON x.id = c.current_submission_id
  WHERE c.dispatch_id = p_dispatch AND c.request_id = p_request;
  IF FOUND THEN
    SELECT max(reviewed_at) INTO v_rev FROM public.delivery_reviews WHERE submission_id = s.id AND decision = 'VALIDADA';
  END IF;
  v_guia_ok := COALESCE(k->>'guide_state', '') = 'VALIDADA' AND COALESCE(cardinality(s.photos), 0) > 0;

  IF v_guia_ok THEN
    SELECT jsonb_agg(jsonb_build_object('grupo', 'GUIA', 'bucket', 'driver_evidence', 'path', f) ORDER BY n) INTO v_arch FROM unnest(s.photos) WITH ORDINALITY z(f, n);
    v_hecho := v_rev;
  END IF;
  SELECT jsonb_agg(jsonb_build_object('grupo', 'NOTA', 'bucket', 'dispatch_documents', 'path', x.file_path, 'nombre', x.file_name) ORDER BY x.uploaded_at),
         GREATEST(v_hecho, max(x.uploaded_at)) INTO v_nota, v_hecho
  FROM public.dispatch_documents x WHERE x.dispatch_id = p_dispatch AND x.transport_request_id = p_request AND x.doc_type = 'NOTA_DESPACHO'
    AND x.voided_at IS NULL AND x.file_path IS NOT NULL;

  -- Packing List: el del documento (Excel/PDF firmado) y, si no hay, la foto que tomó el conductor
  SELECT jsonb_agg(jsonb_build_object('grupo', 'PACKING', 'bucket', 'dispatch_documents', 'path', x.file_path, 'nombre', x.file_name) ORDER BY x.uploaded_at),
         GREATEST(v_hecho, max(x.uploaded_at)) INTO v_pack, v_hecho
  FROM public.dispatch_documents x WHERE x.dispatch_id = p_dispatch AND (x.transport_request_id = p_request OR x.transport_request_id IS NULL)
    AND x.doc_type = 'PACKING_LIST' AND x.voided_at IS NULL AND x.file_path IS NOT NULL;
  IF v_pack IS NULL AND COALESCE(cardinality(s.packing_photos), 0) > 0 THEN
    SELECT jsonb_agg(jsonb_build_object('grupo', 'PACKING', 'bucket', 'driver_evidence', 'path', f) ORDER BY n) INTO v_pack
    FROM unnest(s.packing_photos) WITH ORDINALITY z(f, n);
    v_hecho := GREATEST(v_hecho, s.submitted_at);
  END IF;
  v_arch := COALESCE(v_arch, '[]') || COALESCE(v_nota, '[]') || COALESCE(v_pack, '[]');

  v_reabierto := EXISTS (SELECT 1 FROM public.documentary_closures c WHERE c.dispatch_id = p_dispatch AND c.request_id = p_request AND c.reopened_at IS NOT NULL);
  IF NOT v_guia_ok AND v_nota IS NULL THEN
    v_falta := array_append(v_falta, CASE COALESCE(k->>'guide_state', '') WHEN 'RECIBIDA' THEN 'Guía por validar' WHEN 'OBSERVADA' THEN 'Guía observada' ELSE 'Guía firmada' END);
  END IF;
  IF v_pack IS NULL THEN v_falta := array_append(v_falta, 'Packing List'); END IF;
  IF v_reabierto THEN v_falta := array_append(v_falta, 'Documentación reabierta'); END IF;

  SELECT array_agg(DISTINCT g ORDER BY g) INTO v_guias FROM (
    SELECT public.guia_doc_key(r.document_number) g FROM public.dispatch_document_references r WHERE r.dispatch_id = p_dispatch AND r.request_id = p_request
      AND r.doc_type IN ('GUIA_REMISION', 'NOTA_DESPACHO')
    UNION SELECT public.guia_doc_key(s.guide_number)) z WHERE g IS NOT NULL;

  RETURN jsonb_build_object('kind', k->>'kind', 'listo', k->>'kind' = 'ENTREGA' AND cardinality(v_falta) = 0, 'faltan', to_jsonb(v_falta),
    'completado_at', v_hecho, 'site_id', d.site_id, 'dispatch_id', d.id, 'request_id', t.id,
    'despacho', d.dispatch_number::text, 'servicio', t.request_number, 'ot', v_ot, 'cliente', v_cliente, 'guias', to_jsonb(COALESCE(v_guias, '{}')),
    'fecha', (COALESCE(s.captured_at, d.departure_time, d.scheduled_departure, d.created_at) AT TIME ZONE 'America/Lima')::date,
    'placa', d.vehicle_plate, 'conductor', COALESCE(NULLIF(d.driver_name, ''), d.tercero_conductor),
    'destino', NULLIF(concat_ws(', ', NULLIF(t.delivery_address, ''), CASE WHEN position(lower(t.delivery_district) IN lower(COALESCE(t.delivery_address, ''))) = 0 THEN NULLIF(t.delivery_district, '') END), ''), 'archivos', v_arch);
END $$;

-- ── Aviso en la campana, solo para el destinatario ──
INSERT INTO public.notif_reglas (evento, categoria, descripcion, severidad, permisos, al_solicitante, activo)
VALUES ('DOCUMENTOS_COMPLETOS', 'DESPACHO', 'Guía y Packing List completos de una OT a su cargo', 'info', '{}', true, true)
ON CONFLICT (evento) DO NOTHING;

-- ── Campana (no correo): OT en despacho sin administrador, solo para el Supervisor de Transporte ──
-- Un aviso por OT y supervisor. Entra cuando la OT tiene un despacho reciente o por salir y se reemplaza si ya hay correos en
-- espera. Se borra al registrar al administrador, aquí o en Contratos.
INSERT INTO public.notif_reglas (evento, categoria, descripcion, severidad, permisos, al_solicitante, activo)
VALUES ('OT_SIN_ADMINISTRADOR', 'DESPACHO', 'OT en despacho sin administrador de contrato: sus correos no se envían (solo al Supervisor de Transporte)', 'warn', '{}', true, true)
ON CONFLICT (evento) DO NOTHING;
CREATE OR REPLACE FUNCTION public.correo_doc_avisar_ot()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r record; u uuid; n int := 0; v_base text := '/despacho/guias?vista=envios&ot='; v_us uuid[];
BEGIN
  DELETE FROM public.notifications x WHERE x.evento = 'OT_SIN_ADMINISTRADOR' AND cardinality(public.correo_doc_destinos(substr(x.link, length(v_base) + 1))) > 0;
  v_us := ARRAY(SELECT p.id FROM public.profiles p JOIN public.roles o ON o.id = p.role_id WHERE p.is_active AND o.name = 'Supervisor de Transporte');
  FOR r IN
    WITH e AS (SELECT datos->>'ot' ot, count(*) n FROM onprem_datos.correo_doc_envio WHERE estado = 'SIN_DESTINATARIO' AND datos->>'ot' IS NOT NULL GROUP BY 1),
    d AS (SELECT DISTINCT k.code ot FROM public.dispatches d JOIN public.dispatch_requests q ON q.dispatch_id = d.id
      JOIN public.transport_requests t ON t.id = q.transport_request_id JOIN public.contracts k ON k.id = t.contract_id
      WHERE d.status <> 'CANCELADO' AND (d.created_at > now() - interval '3 days' OR COALESCE(d.departure_time, d.scheduled_departure) > now() - interval '1 day'))
    SELECT z.ot, COALESCE(e.n, 0) espera, (SELECT cl.business_name FROM public.contracts k LEFT JOIN public.clients cl ON cl.id = k.client_id WHERE k.code = z.ot LIMIT 1) cliente
    FROM (SELECT ot FROM d UNION SELECT ot FROM e) z LEFT JOIN e ON e.ot = z.ot WHERE cardinality(public.correo_doc_destinos(z.ot)) = 0
  LOOP
    FOREACH u IN ARRAY v_us LOOP
      IF r.espera > 0 THEN
        DELETE FROM public.notifications WHERE dedupe_key = 'ot-sin-admin-' || r.ot || '-despacho-' || u;
      ELSIF EXISTS (SELECT 1 FROM public.notifications WHERE dedupe_key = 'ot-sin-admin-' || r.ot || '-espera-' || u) THEN CONTINUE; END IF;
      IF public.notif_emit('OT_SIN_ADMINISTRADOR', 'ot-sin-admin-' || r.ot || CASE WHEN r.espera > 0 THEN '-espera-' ELSE '-despacho-' END || u,
        'OT ' || r.ot || ' sin administrador de contrato',
        concat_ws(' · ', r.cliente, CASE WHEN r.espera > 0 THEN 'Hay correos de documentos en espera' ELSE 'Está en despacho y sus correos no se enviarán' END || ': registre al administrador'),
        v_base || r.ot, u) IS NOT NULL THEN n := n + 1; END IF;
    END LOOP;
  END LOOP;
  RETURN n;
END $$;

-- ── Campana de un envío de documentos: a quien le llega el correo (en PILOTO, solo al usuario del piloto) ──
CREATE OR REPLACE FUNCTION public.correo_doc_avisar(p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e onprem_datos.correo_doc_envio%ROWTYPE; u uuid;
BEGIN
  SELECT * INTO e FROM onprem_datos.correo_doc_envio WHERE id = p_id;
  IF e.manual OR e.tipo <> 'DOCUMENTOS' OR e.modo NOT IN ('PILOTO', 'ACTIVO') THEN RETURN; END IF;
  FOREACH u IN ARRAY public.correo_doc_usuarios(e.para) LOOP
    PERFORM public.notif_emit('DOCUMENTOS_COMPLETOS', 'docs-' || e.request_id || '-' || left(e.huella, 8) || '-' || u,
      CASE WHEN e.actualizado THEN 'Documentos actualizados' ELSE 'Documentos completos' END || ' de la OT ' || COALESCE(e.datos->>'ot', '—'),
      concat_ws(' · ', e.datos->>'servicio', e.datos->>'cliente', 'Guía y Packing List listos para descargar'), '/torre-control?despacho=' || e.dispatch_id, u);
  END LOOP;
END $$;

-- ── Pone en cola un servicio. Devuelve el id o NULL si ya estaba. Sin administrador queda en espera, en cualquier modo ──
CREATE OR REPLACE FUNCTION public.correo_doc_poner(p_serv jsonb, p_manual boolean, p_por uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c onprem_datos.correo_doc_config%ROWTYPE; v_huella text; v_para text[]; v_reales text[]; v_upd boolean; v_id uuid;
BEGIN
  SELECT * INTO c FROM onprem_datos.correo_doc_config;
  IF c.modo = 'APAGADO' OR NOT c.docs_activo THEN RETURN NULL; END IF;
  SELECT md5(string_agg(a->>'path', '|' ORDER BY a->>'path')) INTO v_huella FROM jsonb_array_elements(p_serv->'archivos') a;
  -- Lo automático no repite lo que ya salió o está en cola, aunque se haya pedido a mano
  IF NOT p_manual AND EXISTS (SELECT 1 FROM onprem_datos.correo_doc_envio e WHERE e.tipo = 'DOCUMENTOS' AND e.modo = c.modo AND e.huella = v_huella AND e.estado <> 'CANCELADO'
    AND e.dispatch_id = (p_serv->>'dispatch_id')::uuid AND e.request_id = (p_serv->>'request_id')::uuid) THEN RETURN NULL; END IF;
  v_reales := public.correo_doc_destinos(p_serv->>'ot');
  v_para := CASE WHEN cardinality(v_reales) = 0 THEN '{}' WHEN c.modo = 'ACTIVO' THEN v_reales ELSE public.correo_doc_validos(ARRAY[c.piloto_correo]) END;
  v_upd := EXISTS (SELECT 1 FROM onprem_datos.correo_doc_envio e WHERE e.tipo = 'DOCUMENTOS' AND e.modo = c.modo AND e.dispatch_id = (p_serv->>'dispatch_id')::uuid
    AND e.request_id = (p_serv->>'request_id')::uuid AND e.huella <> v_huella AND e.estado IN ('ENVIADO', 'SIMULADO'));
  -- Si cambió un archivo mientras esperaba (administrador o turno), solo sale la versión nueva
  UPDATE onprem_datos.correo_doc_envio SET estado = 'CANCELADO', error = 'Reemplazado por documentos nuevos' WHERE tipo = 'DOCUMENTOS' AND estado IN ('SIN_DESTINATARIO', 'PENDIENTE') AND modo = c.modo
    AND dispatch_id = (p_serv->>'dispatch_id')::uuid AND request_id = (p_serv->>'request_id')::uuid AND huella <> v_huella;
  INSERT INTO onprem_datos.correo_doc_envio (tipo, modo, dispatch_id, request_id, huella, actualizado, manual, estado, para, reales, datos, created_by)
  VALUES ('DOCUMENTOS', c.modo, (p_serv->>'dispatch_id')::uuid, (p_serv->>'request_id')::uuid, v_huella, v_upd, p_manual,
    CASE WHEN cardinality(v_reales) = 0 OR (cardinality(v_para) = 0 AND c.modo <> 'SIMULACION') THEN 'SIN_DESTINATARIO' ELSE 'PENDIENTE' END, v_para, v_reales, p_serv, p_por)
  ON CONFLICT DO NOTHING RETURNING id INTO v_id;
  IF v_id IS NOT NULL AND cardinality(v_reales) > 0 THEN PERFORM public.correo_doc_avisar(v_id); END IF;
  RETURN v_id;
END $$;

-- ── Busca lo recién completado y suelta lo que esperaba administrador ──
CREATE OR REPLACE FUNCTION public.correo_doc_encolar()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c onprem_datos.correo_doc_config%ROWTYPE; r record; v jsonb; n int := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('correo_doc'));
  SELECT * INTO c FROM onprem_datos.correo_doc_config;
  IF c.modo = 'APAGADO' THEN RETURN jsonb_build_object('modo', c.modo, 'nuevos', 0); END IF;
  IF NOT c.docs_activo THEN
    IF c.programa_activo THEN PERFORM public.correo_doc_avisar_ot(); END IF;
    RETURN jsonb_build_object('modo', c.modo, 'nuevos', 0); END IF;

  FOR r IN
    SELECT q.dispatch_id, q.transport_request_id request_id FROM public.dispatch_requests q JOIN public.dispatches d ON d.id = q.dispatch_id
    WHERE d.status NOT IN ('PROGRAMADO', 'CANCELADO') AND (
      EXISTS (SELECT 1 FROM public.delivery_conformities x WHERE x.dispatch_id = q.dispatch_id AND x.request_id = q.transport_request_id AND x.updated_at >= c.desde)
      OR EXISTS (SELECT 1 FROM public.dispatch_documents x WHERE x.dispatch_id = q.dispatch_id AND (x.transport_request_id = q.transport_request_id OR x.transport_request_id IS NULL)
        AND x.doc_type IN ('PACKING_LIST', 'NOTA_DESPACHO') AND x.uploaded_at >= c.desde))
  LOOP
    v := public.correo_doc_servicio(r.dispatch_id, r.request_id);
    IF (v->>'listo')::boolean AND (v->>'completado_at')::timestamptz >= c.desde AND public.correo_doc_poner(v, false, NULL) IS NOT NULL THEN n := n + 1; END IF;
  END LOOP;

  -- Con administrador ya registrado, sale lo que esperaba; si entre tanto se reabrió la documentación, se anula (volverá a entrar)
  FOR r IN SELECT e.id, e.dispatch_id, e.request_id, public.correo_doc_destinos(e.datos->>'ot') d FROM onprem_datos.correo_doc_envio e
    WHERE e.estado = 'SIN_DESTINATARIO' AND e.tipo = 'DOCUMENTOS' AND e.modo = c.modo
  LOOP
    CONTINUE WHEN cardinality(r.d) = 0;
    v := public.correo_doc_servicio(r.dispatch_id, r.request_id);
    IF NOT COALESCE((v->>'listo')::boolean, false) THEN
      UPDATE onprem_datos.correo_doc_envio SET estado = 'CANCELADO', error = 'La documentación dejó de estar completa' WHERE id = r.id;
    ELSE
      UPDATE onprem_datos.correo_doc_envio SET estado = 'PENDIENTE', proximo_intento = now(), datos = v, reales = r.d, copia = '{}',
        para = CASE WHEN c.modo = 'ACTIVO' THEN r.d ELSE public.correo_doc_validos(ARRAY[c.piloto_correo]) END WHERE id = r.id;
      PERFORM public.correo_doc_avisar(r.id); n := n + 1;
    END IF;
  END LOOP;
  PERFORM public.correo_doc_avisar_ot();
  RETURN jsonb_build_object('modo', c.modo, 'nuevos', n);
END $$;

-- ── Entrega al servicio lo pendiente sin pasar los topes (cada destinatario cuenta como un correo) ──
CREATE OR REPLACE FUNCTION public.correo_doc_tomar(p_limite integer DEFAULT 10)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c onprem_datos.correo_doc_config%ROWTYPE; r record; v jsonb; v_d text[]; v_pil text[]; v_dia int; v_mes int; v_n int; v_out jsonb := '[]';
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('correo_doc'));
  SELECT * INTO c FROM onprem_datos.correo_doc_config;
  IF c.modo = 'APAGADO' THEN RETURN v_out; END IF;
  -- Un proceso que murió a medias: se reintenta con la misma clave de idempotencia (Resend no lo duplica)
  UPDATE onprem_datos.correo_doc_envio SET estado = 'PENDIENTE' WHERE estado = 'ENVIANDO' AND tomado_at < now() - interval '15 minutes';
  -- Lo que está por salir se revisa otra vez: pudo cambiar el administrador, el correo del piloto o la documentación mientras esperaba
  v_pil := public.correo_doc_validos(ARRAY[c.piloto_correo]);
  FOR r IN SELECT id, tipo, dispatch_id, request_id, reales FROM onprem_datos.correo_doc_envio WHERE estado = 'PENDIENTE' AND modo = c.modo AND proximo_intento <= now()
    AND (tipo <> 'DOCUMENTOS' OR c.docs_activo) ORDER BY created_at LIMIT LEAST(p_limite, 50) LOOP
    IF r.tipo = 'DOCUMENTOS' THEN
      v := public.correo_doc_servicio(r.dispatch_id, r.request_id);
      IF NOT COALESCE((v->>'listo')::boolean, false) THEN
        UPDATE onprem_datos.correo_doc_envio SET estado = 'CANCELADO', error = 'La documentación dejó de estar completa' WHERE id = r.id; CONTINUE; END IF;
      v_d := public.correo_doc_destinos(v->>'ot');
      IF cardinality(v_d) = 0 THEN UPDATE onprem_datos.correo_doc_envio SET estado = 'SIN_DESTINATARIO', para = '{}', reales = '{}' WHERE id = r.id; CONTINUE; END IF;
    ELSE v_d := r.reales; END IF;
    UPDATE onprem_datos.correo_doc_envio SET reales = v_d, copia = '{}', para = CASE WHEN c.modo = 'ACTIVO' THEN v_d ELSE v_pil END WHERE id = r.id;
  END LOOP;
  SELECT COALESCE(sum(cardinality(para) + cardinality(copia)) FILTER (WHERE COALESCE(enviado_at, tomado_at) > now() - interval '24 hours'), 0),
         COALESCE(sum(cardinality(para) + cardinality(copia)), 0) INTO v_dia, v_mes
  FROM onprem_datos.correo_doc_envio WHERE estado IN ('ENVIADO', 'ENVIANDO') AND modo <> 'SIMULACION' AND COALESCE(enviado_at, tomado_at) > now() - interval '31 days';
  FOR r IN SELECT * FROM onprem_datos.correo_doc_envio WHERE estado = 'PENDIENTE' AND modo = c.modo AND proximo_intento <= now()
    AND CASE tipo WHEN 'DOCUMENTOS' THEN c.docs_activo WHEN 'PROGRAMA' THEN c.programa_activo ELSE false END ORDER BY created_at LIMIT LEAST(p_limite, 50) FOR UPDATE LOOP
    v_n := cardinality(r.para) + cardinality(r.copia);
    IF c.modo <> 'SIMULACION' THEN
      EXIT WHEN v_dia + v_n > c.tope_diario OR v_mes + v_n > 2900;
      v_dia := v_dia + v_n; v_mes := v_mes + v_n;
    END IF;
    UPDATE onprem_datos.correo_doc_envio SET estado = 'ENVIANDO', tomado_at = now(), intentos = intentos + 1 WHERE id = r.id;
    v_out := v_out || jsonb_build_object('id', r.id, 'tipo', r.tipo, 'modo', r.modo, 'actualizado', r.actualizado, 'para', r.para, 'copia', r.copia,
      'reales', r.reales, 'datos', r.datos, 'remitente', c.remitente, 'responder_a', c.responder_a);
  END LOOP;
  RETURN v_out;
END $$;

CREATE OR REPLACE FUNCTION public.correo_doc_resultado(p_id uuid, p_ok boolean, p_proveedor text, p_error text, p_definitivo boolean DEFAULT false)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE onprem_datos.correo_doc_envio SET
    estado = CASE WHEN p_ok THEN CASE WHEN modo = 'SIMULACION' THEN 'SIMULADO' ELSE 'ENVIADO' END WHEN p_definitivo OR intentos >= 6 THEN 'ERROR' ELSE 'PENDIENTE' END,
    enviado_at = CASE WHEN p_ok THEN now() END, proveedor_id = p_proveedor, error = CASE WHEN p_ok THEN NULL ELSE left(p_error, 500) END,
    proximo_intento = now() + make_interval(mins => 5 * (2 ^ LEAST(intentos, 6))::int)
  WHERE id = p_id AND estado = 'ENVIANDO';
$$;

-- ── Pantalla ──
CREATE OR REPLACE FUNCTION public.correo_doc_panel(p_dias integer DEFAULT 30)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_gestor boolean := public.correo_doc_gestor(); c onprem_datos.correo_doc_config%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_tms_read_permission('documentario') THEN RETURN jsonb_build_object('success', false, 'error', 'Sin permiso para ver los envíos'); END IF;
  SELECT * INTO c FROM onprem_datos.correo_doc_config;
  RETURN jsonb_build_object('success', true, 'gestor', v_gestor, 'modo', c.modo, 'docs_activo', c.docs_activo, 'programa_activo', c.programa_activo,
    'config', CASE WHEN v_gestor THEN to_jsonb(c) - 'id' END,
    'usados_24h', (SELECT COALESCE(sum(cardinality(para) + cardinality(copia)), 0) FROM onprem_datos.correo_doc_envio
      WHERE estado = 'ENVIADO' AND enviado_at > now() - interval '24 hours'), 'tope', c.tope_diario,
    'envios', COALESCE((SELECT jsonb_agg(to_jsonb(z) ORDER BY z.created_at DESC) FROM (
      SELECT e.id, e.tipo, e.modo, e.estado, e.actualizado, e.manual, e.para, e.copia, e.reales, e.error, e.intentos, e.created_at, e.enviado_at, e.dispatch_id, e.request_id,
        e.datos->>'ot' ot, e.datos->>'cliente' cliente, e.datos->>'servicio' servicio, e.datos->>'despacho' despacho, e.datos->'guias' guias, e.datos->>'fecha' fecha,
        e.datos->>'desde' desde, e.datos->>'hasta' hasta, CASE WHEN e.tipo <> 'DOCUMENTOS' THEN jsonb_array_length(e.datos->'filas') END filas
      FROM onprem_datos.correo_doc_envio e
      WHERE e.created_at > now() - make_interval(days => LEAST(GREATEST(p_dias, 1), 365)) AND e.estado <> 'CANCELADO'
        AND (v_gestor OR (e.tipo = 'DOCUMENTOS' AND public.can_access_site((e.datos->>'site_id')::uuid)) OR (e.tipo = 'PROGRAMA' AND e.created_by = auth.uid()))
      ORDER BY e.created_at DESC LIMIT 500) z), '[]'),
    'usuarios', CASE WHEN v_gestor THEN COALESCE((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'nombre', trim(concat_ws(' ', p.first_name, p.last_name)), 'correo', lower(u.email), 'rol', r.name)
        ORDER BY (r.name = 'Administrador de Contratos') DESC NULLS LAST, p.first_name)
      FROM public.profiles p JOIN auth.users u ON u.id = p.id LEFT JOIN public.roles r ON r.id = p.role_id
      WHERE p.is_active AND split_part(lower(u.email), '@', 2) = ANY (c.dominios)), '[]') END);
END $$;

-- Cuántas OT tienen aviso abierto: número en la pestaña Envíos (0 para quien no administra)
CREATE OR REPLACE FUNCTION public.correo_doc_avisos_ot()
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN public.correo_doc_gestor() THEN (SELECT count(DISTINCT link)::int FROM public.notifications WHERE evento = 'OT_SIN_ADMINISTRADOR') ELSE 0 END;
$$;

-- OT para registrar administrador: con servicios en 60 días, ya registradas o con correos en espera. Al buscar, cualquier OT
CREATE OR REPLACE FUNCTION public.correo_doc_ots(p_buscar text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE q text := NULLIF(trim(p_buscar), '');
BEGIN
  IF auth.uid() IS NULL OR NOT public.correo_doc_gestor() THEN RETURN jsonb_build_object('success', false, 'error', 'Sin permiso para administrar los correos'); END IF;
  q := '%' || replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  RETURN jsonb_build_object('success', true, 'ots', COALESCE((WITH w AS (  -- en espera, sumando las sub-OT a su OT
      SELECT COALESCE(m.id, c.id) id, count(*) n FROM onprem_datos.correo_doc_envio e JOIN public.contracts c ON c.code = e.datos->>'ot' LEFT JOIN public.contracts m ON m.id = c.parent_contract_id
      WHERE e.estado = 'SIN_DESTINATARIO' GROUP BY 1)
    SELECT jsonb_agg(to_jsonb(o) ORDER BY o.esperando DESC, o.ultima DESC NULLS LAST, o.ot DESC) FROM (
    SELECT k.code ot, cl.business_name cliente, x.ultima, z.origen, z.correos, k.esperando
    FROM (SELECT c.id, c.code, c.client_id, COALESCE(w.n, 0) esperando FROM public.contracts c LEFT JOIN public.clients b ON b.id = c.client_id LEFT JOIN w ON w.id = c.id
      WHERE c.parent_contract_id IS NULL AND CASE WHEN q IS NOT NULL THEN c.code ILIKE q OR b.business_name ILIKE q ELSE
        EXISTS (SELECT 1 FROM public.transport_requests t WHERE t.contract_id = c.id AND t.created_at > now() - interval '60 days')
        OR EXISTS (SELECT 1 FROM onprem_datos.correo_doc_regla r WHERE r.clave = c.code)
        OR w.n > 0 END
      ORDER BY COALESCE(w.n, 0) DESC, c.code DESC LIMIT 300) k
    LEFT JOIN public.clients cl ON cl.id = k.client_id
    LEFT JOIN LATERAL (SELECT max(t.created_at)::date ultima FROM public.transport_requests t WHERE t.contract_id = k.id) x ON true
    CROSS JOIN LATERAL public.correo_doc_regla_de(k.code) z) o), '[]'));
END $$;

CREATE OR REPLACE FUNCTION public.correo_doc_configurar(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c onprem_datos.correo_doc_config%ROWTYPE; n onprem_datos.correo_doc_config%ROWTYPE; k text; v text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.correo_doc_gestor() THEN RETURN jsonb_build_object('success', false, 'error', 'Solo el Administrador o el Supervisor de Transporte configuran los correos'); END IF;
  PERFORM pg_advisory_xact_lock(hashtext('correo_doc'));
  SELECT * INTO c FROM onprem_datos.correo_doc_config FOR UPDATE;
  n := c;
  FOREACH k IN ARRAY ARRAY['piloto_correo', 'responder_a'] LOOP
    CONTINUE WHEN NOT p ? k;
    v := NULLIF(lower(trim(p->>k)), '');
    IF v IS NOT NULL AND cardinality(public.correo_doc_validos(ARRAY[v])) = 0 THEN
      RETURN jsonb_build_object('success', false, 'error', 'Correo no permitido: ' || v || '. Solo se admite @' || array_to_string(c.dominios, ', @')); END IF;
    IF k = 'piloto_correo' THEN n.piloto_correo := v; ELSE n.responder_a := v; END IF;
  END LOOP;
  IF p ? 'modo' THEN n.modo := p->>'modo'; END IF;
  n.docs_activo := COALESCE((p->>'docs_activo')::boolean, c.docs_activo);
  n.programa_activo := COALESCE((p->>'programa_activo')::boolean, c.programa_activo);
  IF n.modo IS NULL OR n.modo NOT IN ('APAGADO', 'SIMULACION', 'PILOTO', 'ACTIVO') THEN RETURN jsonb_build_object('success', false, 'error', 'Valor no válido'); END IF;
  IF n.modo = 'PILOTO' AND n.piloto_correo IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'Indique el correo del piloto'); END IF;
  IF n.modo = 'ACTIVO' AND c.modo <> 'ACTIVO' AND COALESCE(p->>'confirmar', '') <> 'ACTIVAR' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Falta confirmar la activación'); END IF;
  -- Al cambiar de modo (o al volver a encender los documentos) se empieza desde ese momento: no se reenvía lo anterior
  IF n.modo <> c.modo THEN
    n.desde := now();
    UPDATE onprem_datos.correo_doc_envio SET estado = 'CANCELADO', error = 'Cambio de modo a ' || n.modo WHERE estado IN ('PENDIENTE', 'SIN_DESTINATARIO');
  ELSIF n.docs_activo AND NOT c.docs_activo THEN n.desde := now();
  END IF;
  UPDATE onprem_datos.correo_doc_config SET modo = n.modo, desde = n.desde, piloto_correo = n.piloto_correo, responder_a = n.responder_a,
    docs_activo = n.docs_activo, programa_activo = n.programa_activo, updated_at = now(), updated_by = auth.uid()
  WHERE id;  -- PostgREST rechaza un UPDATE sin WHERE (safeupdate)
  RETURN jsonb_build_object('success', true);
END $$;

-- Registra el administrador de una o varias OT (vacío: lo quita)
CREATE OR REPLACE FUNCTION public.correo_doc_asignar(p_ots text[], p_correos text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v text[] := ARRAY(SELECT DISTINCT lower(trim(x)) FROM unnest(COALESCE(p_correos, '{}')) x WHERE trim(x) <> ''); v_ok text[] := public.correo_doc_validos(p_correos); v_mal text[];
  v_ots text[] := ARRAY(SELECT DISTINCT x FROM unnest(COALESCE(p_ots, '{}')) x);
BEGIN
  IF auth.uid() IS NULL OR NOT public.correo_doc_gestor() THEN RETURN jsonb_build_object('success', false, 'error', 'Solo el Administrador o el Supervisor de Transporte registran administradores'); END IF;
  IF cardinality(v_ots) NOT BETWEEN 1 AND 300 OR (SELECT count(*) FROM public.contracts WHERE code = ANY (v_ots)) <> cardinality(v_ots) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Alguna OT no existe'); END IF;
  v_mal := ARRAY(SELECT x FROM unnest(v) x WHERE x <> ALL (v_ok));
  IF cardinality(v_mal) > 0 THEN RETURN jsonb_build_object('success', false, 'error', 'Correo no permitido: ' || array_to_string(v_mal, ', ') || '. Solo se admiten correos de la empresa'); END IF;
  IF cardinality(v_ok) > 3 THEN RETURN jsonb_build_object('success', false, 'error', 'Máximo 3 correos por OT'); END IF;
  IF cardinality(v_ok) = 0 THEN DELETE FROM onprem_datos.correo_doc_regla WHERE clave = ANY (v_ots);
  ELSE INSERT INTO onprem_datos.correo_doc_regla (clave, correos, updated_by) SELECT x, v_ok, auth.uid() FROM unnest(v_ots) x
    ON CONFLICT (clave) DO UPDATE SET correos = EXCLUDED.correos, updated_at = now(), updated_by = EXCLUDED.updated_by;
    DELETE FROM public.notifications WHERE evento = 'OT_SIN_ADMINISTRADOR' AND link IN (SELECT '/despacho/guias?vista=envios&ot=' || x FROM unnest(v_ots) x);
  END IF;
  RETURN jsonb_build_object('success', true);
END $$;

-- ── Programa de despacho (FR-DT.004): cada administrador recibe solo las paradas de sus OT ──
CREATE OR REPLACE FUNCTION public.correo_prog_armar(p_from date, p_to date, p_plate text, p_driver text, p_modalidad text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH f AS (
    SELECT x.r, x.n, (SELECT c.code FROM public.transport_requests t JOIN public.contracts c ON c.id = t.contract_id WHERE t.request_number::text = x.r->>'solicitud' LIMIT 1) ot
    FROM jsonb_array_elements(public.fr_dt_004_report(p_from, p_to, p_plate, p_driver)) WITH ORDINALITY x(r, n)
    WHERE p_modalidad IS NULL OR x.r->>'modalidad' = p_modalidad),
  o AS (SELECT z.ot, public.correo_doc_destinos(z.ot) correos FROM (SELECT DISTINCT ot FROM f WHERE ot IS NOT NULL) z),
  g AS (SELECT m.correo, jsonb_agg(f.r ORDER BY f.n) filas, array_agg(DISTINCT f.ot ORDER BY f.ot) ots FROM f JOIN o ON o.ot = f.ot CROSS JOIN LATERAL unnest(o.correos) m(correo) GROUP BY m.correo)
  SELECT jsonb_build_object('paradas', (SELECT count(*) FROM f), 'sin_ot', (SELECT count(*) FROM f WHERE ot IS NULL),
    'grupos', COALESCE((SELECT jsonb_agg(jsonb_build_object('correo', g.correo, 'ots', g.ots, 'filas', g.filas, 'nombre',
      (SELECT trim(concat_ws(' ', p.first_name, p.last_name)) FROM auth.users u JOIN public.profiles p ON p.id = u.id WHERE lower(u.email) = g.correo LIMIT 1)) ORDER BY g.correo) FROM g), '[]'),
    'sin_admin', COALESCE((SELECT jsonb_agg(jsonb_build_object('ot', s.ot, 'cliente', s.cliente, 'paradas', s.n) ORDER BY s.ot) FROM (
      SELECT f.ot, max(f.r->>'razon_social') cliente, count(*) n FROM f JOIN o ON o.ot = f.ot WHERE cardinality(o.correos) = 0 GROUP BY f.ot) s), '[]'));
$$;

CREATE OR REPLACE FUNCTION public.correo_prog_previa(p_from date, p_to date, p_plate text DEFAULT NULL, p_driver text DEFAULT NULL, p_modalidad text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c onprem_datos.correo_doc_config%ROWTYPE; v jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_tms_permission('despacho') THEN RETURN jsonb_build_object('success', false, 'error', 'Sin permiso para enviar el programa'); END IF;
  SELECT * INTO c FROM onprem_datos.correo_doc_config;
  IF c.modo = 'APAGADO' OR NOT c.programa_activo THEN RETURN jsonb_build_object('success', false, 'error', 'El envío del programa está apagado: se enciende en Guías y retorno → Envíos → Configurar'); END IF;
  v := public.correo_prog_armar(p_from, p_to, p_plate, p_driver, p_modalidad);
  RETURN v || jsonb_build_object('success', true, 'modo', c.modo, 'piloto', CASE WHEN c.modo = 'PILOTO' THEN c.piloto_correo END, 'gestor', public.correo_doc_gestor(),
    'grupos', COALESCE((SELECT jsonb_agg(g - 'filas' || jsonb_build_object('paradas', jsonb_array_length(g->'filas'))) FROM jsonb_array_elements(v->'grupos') g), '[]'));
END $$;

-- Envía a los administradores que el usuario confirmó
CREATE OR REPLACE FUNCTION public.correo_prog_enviar(p_from date, p_to date, p_plate text, p_driver text, p_modalidad text, p_correos text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c onprem_datos.correo_doc_config%ROWTYPE; g jsonb; n int := 0; v_id uuid; v_hay boolean := false; v_filtros text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_tms_permission('despacho') THEN RETURN jsonb_build_object('success', false, 'error', 'Sin permiso para enviar el programa'); END IF;
  PERFORM pg_advisory_xact_lock(hashtext('correo_doc'));
  SELECT * INTO c FROM onprem_datos.correo_doc_config;
  IF c.modo = 'APAGADO' OR NOT c.programa_activo THEN RETURN jsonb_build_object('success', false, 'error', 'El envío del programa está apagado'); END IF;
  v_filtros := concat_ws(' · ', 'placa ' || p_plate, 'conductor ' || p_driver, CASE p_modalidad WHEN 'PROPIA' THEN 'flota propia' WHEN 'TERCERO' THEN 'terceros' END);
  FOR g IN SELECT x FROM jsonb_array_elements(public.correo_prog_armar(p_from, p_to, p_plate, p_driver, p_modalidad)->'grupos') x WHERE x->>'correo' = ANY (p_correos) LOOP
    v_hay := true;
    INSERT INTO onprem_datos.correo_doc_envio (tipo, modo, huella, manual, para, reales, datos, created_by)
    VALUES ('PROGRAMA', c.modo, md5(p_from || '|' || p_to || '|' || v_filtros), true,
      CASE WHEN c.modo = 'ACTIVO' THEN ARRAY[g->>'correo'] ELSE public.correo_doc_validos(ARRAY[c.piloto_correo]) END, ARRAY[g->>'correo'],
      jsonb_build_object('desde', p_from, 'hasta', p_to, 'filtros', v_filtros, 'nombre', g->>'nombre', 'ots', g->'ots', 'filas', g->'filas'), auth.uid())
    ON CONFLICT DO NOTHING RETURNING id INTO v_id;
    IF v_id IS NOT NULL THEN n := n + 1; END IF;
  END LOOP;
  IF NOT v_hay THEN RETURN jsonb_build_object('success', false, 'error', 'Elija al menos un administrador con paradas en el período'); END IF;
  IF n = 0 THEN RETURN jsonb_build_object('success', false, 'error', 'Ese programa ya está en cola'); END IF;
  RETURN jsonb_build_object('success', true, 'enviados', n, 'modo', c.modo);
END $$;

-- Envío a pedido desde el panel del servicio (también sirve para reenviar)
CREATE OR REPLACE FUNCTION public.correo_doc_enviar(p_request uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v jsonb; v_disp uuid; v_modo text; v_docs boolean; v_id uuid; v_dest text[];
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_tms_permission('documentario') THEN RETURN jsonb_build_object('success', false, 'error', 'Sin permiso para enviar documentos'); END IF;
  PERFORM pg_advisory_xact_lock(hashtext('correo_doc'));
  SELECT modo, docs_activo INTO v_modo, v_docs FROM onprem_datos.correo_doc_config;
  IF v_modo = 'APAGADO' OR NOT v_docs THEN RETURN jsonb_build_object('success', false, 'error', 'Los envíos están apagados'); END IF;
  SELECT q.dispatch_id INTO v_disp FROM public.dispatch_requests q JOIN public.dispatches d ON d.id = q.dispatch_id
  WHERE q.transport_request_id = p_request AND d.status <> 'CANCELADO' ORDER BY d.created_at DESC LIMIT 1;
  v := public.correo_doc_servicio(v_disp, p_request);
  IF v IS NULL OR NOT public.can_access_site((v->>'site_id')::uuid) THEN RETURN jsonb_build_object('success', false, 'error', 'Servicio sin despacho o de otra sede'); END IF;
  IF v->>'kind' <> 'ENTREGA' THEN RETURN jsonb_build_object('success', false, 'error', 'Solo se envían los documentos de las entregas'); END IF;
  IF NOT (v->>'listo')::boolean THEN
    RETURN jsonb_build_object('success', false, 'error', 'Aún falta: ' || (SELECT string_agg(x, ', ') FROM jsonb_array_elements_text(v->'faltan') x)); END IF;
  IF cardinality(public.correo_doc_destinos(v->>'ot')) = 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'La OT ' || COALESCE(v->>'ot', '—') || ' no tiene administrador de contrato: regístrelo en Guías y retorno → Envíos'); END IF;
  -- Uno que esperaba administrador sale solo en la siguiente pasada
  IF EXISTS (SELECT 1 FROM onprem_datos.correo_doc_envio WHERE request_id = p_request AND modo = v_modo AND estado IN ('PENDIENTE', 'ENVIANDO', 'SIN_DESTINATARIO')) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Ya hay un envío en cola para este servicio'); END IF;
  v_id := public.correo_doc_poner(v, true, auth.uid());
  SELECT para INTO v_dest FROM onprem_datos.correo_doc_envio WHERE id = v_id;
  RETURN jsonb_build_object('success', true, 'modo', v_modo, 'para', to_jsonb(v_dest));
END $$;

DO $perm$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['correo_doc_config', 'correo_doc_regla', 'correo_doc_envio'] LOOP
    EXECUTE format('ALTER TABLE onprem_datos.%I OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON onprem_datos.%I FROM PUBLIC, anon, authenticated', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['correo_doc_validos(text[])', 'correo_doc_regla_de(text)', 'correo_doc_usuarios(text[])', 'correo_doc_destinos(text)', 'correo_doc_gestor()', 'correo_doc_avisar(uuid)', 'correo_doc_avisar_ot()', 'correo_prog_armar(date, date, text, text, text)', 'correo_doc_servicio(uuid, uuid)',
    'correo_doc_poner(jsonb, boolean, uuid)', 'correo_doc_encolar()', 'correo_doc_tomar(integer)', 'correo_doc_resultado(uuid, boolean, text, text, boolean)'] LOOP
    EXECUTE 'ALTER FUNCTION public.' || f || ' OWNER TO postgres';
    EXECUTE 'REVOKE ALL ON FUNCTION public.' || f || ' FROM PUBLIC, anon, authenticated';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.' || f || ' TO service_role';
  END LOOP;
  FOREACH f IN ARRAY ARRAY['correo_doc_panel(integer)', 'correo_doc_configurar(jsonb)', 'correo_doc_asignar(text[], text[])', 'correo_doc_ots(text)', 'correo_doc_avisos_ot()', 'correo_prog_previa(date, date, text, text, text)', 'correo_prog_enviar(date, date, text, text, text, text[])', 'correo_doc_enviar(uuid)'] LOOP
    EXECUTE 'ALTER FUNCTION public.' || f || ' OWNER TO postgres';
    EXECUTE 'REVOKE ALL ON FUNCTION public.' || f || ' FROM PUBLIC, anon';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.' || f || ' TO authenticated';
  END LOOP;
END $perm$;

NOTIFY pgrst, 'reload schema';
COMMIT;
