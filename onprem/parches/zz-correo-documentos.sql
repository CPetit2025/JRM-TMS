-- Envío automático de Guía de Remisión + Packing List por correo (on-prem). Contrato: docs\onprem\correo-documentos.md.
-- Una ENTREGA con la guía validada (o Nota de Despacho con archivo) y el Packing List cargado entra a la cola; el servicio
-- onprem\correo\correo.ps1 (tarea «OnPrem Correo documentos», cada 5 min) arma los PDF y envía por Resend.
-- Los datos viven en onprem_datos: la copia de producción no los borra. Idempotente.
--   Servicio (solo service_role / supabase_admin): correo_doc_encolar(), correo_doc_tomar(n), correo_doc_resultado(...)
--   Pantalla (Guías y retorno → Envíos): correo_doc_panel(), correo_doc_enviar(request), correo_doc_configurar(jsonb),
--     correo_doc_asignar(ambito, clave, correos[])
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
  copia_correos   text[] NOT NULL DEFAULT '{}',
  defecto_correos text[] NOT NULL DEFAULT '{}',         -- para las OT sin responsable
  resumen_correos text[] NOT NULL DEFAULT '{}',         -- resumen diario de lo que falta cargar
  resumen_hora    integer NOT NULL DEFAULT 17 CHECK (resumen_hora BETWEEN 0 AND 23),
  dominios        text[] NOT NULL DEFAULT '{jrmsac.com.pe}',
  tope_diario     integer NOT NULL DEFAULT 90 CHECK (tope_diario BETWEEN 1 AND 100),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid
);
INSERT INTO onprem_datos.correo_doc_config (id) VALUES (true) ON CONFLICT DO NOTHING;

-- Quién recibe: por OT o por cliente (clave = código de la OT o id del cliente). Son correos, no usuarios: hay
-- administradores de contrato que no entran al TMS.
CREATE TABLE IF NOT EXISTS onprem_datos.correo_doc_regla (
  ambito text NOT NULL CHECK (ambito IN ('OT', 'CLIENTE')), clave text NOT NULL, correos text[] NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  PRIMARY KEY (ambito, clave)
);
-- Versión anterior (usuarios por OT): se pasa a correos y se retira
DO $$ BEGIN
  IF to_regclass('onprem_datos.correo_doc_responsable') IS NOT NULL THEN
    INSERT INTO onprem_datos.correo_doc_regla (ambito, clave, correos)
    SELECT 'OT', r.ot, array_agg(lower(u.email::text)) FROM onprem_datos.correo_doc_responsable r JOIN auth.users u ON u.id = r.user_id GROUP BY r.ot
    ON CONFLICT DO NOTHING;
    DROP TABLE onprem_datos.correo_doc_responsable;
  END IF;
END $$;
DROP FUNCTION IF EXISTS public.correo_doc_asignar(text, uuid[]);

CREATE TABLE IF NOT EXISTS onprem_datos.correo_doc_envio (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tipo            text NOT NULL CHECK (tipo IN ('DOCUMENTOS', 'RESUMEN')),
  modo            text NOT NULL CHECK (modo IN ('SIMULACION', 'PILOTO', 'ACTIVO')),
  dispatch_id     uuid,                                 -- sin FK: public se reemplaza en cada copia de producción
  request_id      uuid,
  huella          text NOT NULL,                        -- archivos incluidos (o la fecha, en el resumen)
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
CREATE UNIQUE INDEX IF NOT EXISTS correo_doc_resumen_unico ON onprem_datos.correo_doc_envio (modo, huella)
  WHERE tipo = 'RESUMEN' AND estado <> 'CANCELADO';
CREATE INDEX IF NOT EXISTS correo_doc_envio_cola ON onprem_datos.correo_doc_envio (estado, proximo_intento);

-- ── Correos válidos: formato, minúsculas, sin repetir y solo de los dominios permitidos ──
CREATE OR REPLACE FUNCTION public.correo_doc_validos(p text[])
RETURNS text[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE(array_agg(DISTINCT v ORDER BY v), '{}')
  FROM (SELECT lower(trim(x)) v FROM unnest(COALESCE(p, '{}')) x) z, onprem_datos.correo_doc_config c
  WHERE v ~ '^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$' AND split_part(v, '@', 2) = ANY (c.dominios);
$$;

-- ── Quién recibe una OT: lo específico manda. 1.º la OT (esta pantalla + Contratos), 2.º su cliente, 3.º los correos por defecto ──
CREATE OR REPLACE FUNCTION public.correo_doc_regla_de(p_ot text, OUT origen text, OUT correos text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  origen := 'OT';
  correos := public.correo_doc_validos(COALESCE((SELECT r.correos FROM onprem_datos.correo_doc_regla r WHERE r.ambito = 'OT' AND r.clave = p_ot), '{}')
    || ARRAY(SELECT u.email::text FROM public.contract_user_assignments a JOIN public.contracts c ON c.id = a.contract_id
        JOIN public.profiles p ON p.id = a.user_id AND p.is_active JOIN auth.users u ON u.id = p.id
        WHERE c.code = p_ot AND a.active AND a.role IN ('ADMIN_CONTRATO', 'BACKUP')));
  IF cardinality(correos) > 0 THEN RETURN; END IF;
  origen := 'CLIENTE';
  correos := public.correo_doc_validos((SELECT r.correos FROM onprem_datos.correo_doc_regla r JOIN public.contracts c ON r.clave = c.client_id::text
    WHERE r.ambito = 'CLIENTE' AND c.code = p_ot LIMIT 1));
  IF cardinality(correos) > 0 THEN RETURN; END IF;
  origen := 'DEFECTO';
  correos := public.correo_doc_validos((SELECT defecto_correos FROM onprem_datos.correo_doc_config));
END $$;
CREATE OR REPLACE FUNCTION public.correo_doc_destinos(p_ot text)
RETURNS text[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT correos FROM public.correo_doc_regla_de(p_ot);
$$;
-- Usuarios del TMS para la campana: los que tienen ese correo (hay quienes entran con @jrm.com: se compara lo que va antes de @)
CREATE OR REPLACE FUNCTION public.correo_doc_usuarios(p_ot text)
RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE(array_agg(DISTINCT p.id), '{}') FROM public.correo_doc_regla_de(p_ot) r CROSS JOIN LATERAL unnest(r.correos) x
  JOIN auth.users u ON split_part(lower(u.email), '@', 1) = split_part(x, '@', 1) JOIN public.profiles p ON p.id = u.id AND p.is_active
  WHERE r.origen <> 'DEFECTO';
$$;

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

-- ── Pone en cola un servicio. Devuelve el id o NULL si ya estaba ──
CREATE OR REPLACE FUNCTION public.correo_doc_poner(p_serv jsonb, p_manual boolean, p_por uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c onprem_datos.correo_doc_config%ROWTYPE; v_huella text; v_para text[]; v_cc text[]; v_reales text[]; v_upd boolean; v_id uuid; u uuid; v_us uuid[];
BEGIN
  SELECT * INTO c FROM onprem_datos.correo_doc_config;
  IF c.modo = 'APAGADO' THEN RETURN NULL; END IF;
  SELECT md5(string_agg(a->>'path', '|' ORDER BY a->>'path')) INTO v_huella FROM jsonb_array_elements(p_serv->'archivos') a;
  v_para := public.correo_doc_destinos(p_serv->>'ot');
  v_cc := ARRAY(SELECT x FROM unnest(public.correo_doc_validos(c.copia_correos)) x WHERE x <> ALL (v_para));
  IF cardinality(v_para) = 0 THEN v_para := v_cc; v_cc := '{}'; END IF;
  v_reales := v_para || v_cc;
  IF c.modo <> 'ACTIVO' THEN v_para := public.correo_doc_validos(ARRAY[c.piloto_correo]); v_cc := '{}'; END IF;
  v_upd := EXISTS (SELECT 1 FROM onprem_datos.correo_doc_envio e WHERE e.tipo = 'DOCUMENTOS' AND e.modo = c.modo AND e.dispatch_id = (p_serv->>'dispatch_id')::uuid
    AND e.request_id = (p_serv->>'request_id')::uuid AND e.huella <> v_huella AND e.estado IN ('ENVIADO', 'SIMULADO'));
  INSERT INTO onprem_datos.correo_doc_envio (tipo, modo, dispatch_id, request_id, huella, actualizado, manual, estado, para, copia, reales, datos, created_by)
  VALUES ('DOCUMENTOS', c.modo, (p_serv->>'dispatch_id')::uuid, (p_serv->>'request_id')::uuid, v_huella, v_upd, p_manual,
    CASE WHEN cardinality(v_para) = 0 AND c.modo <> 'SIMULACION' THEN 'SIN_DESTINATARIO' ELSE 'PENDIENTE' END, v_para, v_cc, v_reales, p_serv, p_por)
  ON CONFLICT DO NOTHING RETURNING id INTO v_id;
  -- Campana: en ACTIVO a los responsables; en PILOTO solo al usuario del piloto
  IF v_id IS NOT NULL AND NOT p_manual AND c.modo IN ('PILOTO', 'ACTIVO') THEN
    v_us := CASE WHEN c.modo = 'ACTIVO' THEN public.correo_doc_usuarios(p_serv->>'ot')
      ELSE ARRAY(SELECT x.id FROM auth.users x JOIN public.profiles p ON p.id = x.id AND p.is_active   -- hay usuarios que entran con @jrm.com
        WHERE split_part(lower(x.email), '@', 1) = split_part(lower(c.piloto_correo), '@', 1)) END;
    FOREACH u IN ARRAY v_us LOOP
      PERFORM public.notif_emit('DOCUMENTOS_COMPLETOS', 'docs-' || (p_serv->>'request_id') || '-' || left(v_huella, 8) || '-' || u,
        CASE WHEN v_upd THEN 'Documentos actualizados' ELSE 'Documentos completos' END || ' de la OT ' || COALESCE(p_serv->>'ot', '—'),
        concat_ws(' · ', p_serv->>'servicio', p_serv->>'cliente', 'Guía y Packing List listos para descargar'),
        '/torre-control?despacho=' || (p_serv->>'dispatch_id'), u);
    END LOOP;
  END IF;
  RETURN v_id;
END $$;

-- ── Busca lo recién completado y, una vez al día, arma el resumen de lo que falta ──
CREATE OR REPLACE FUNCTION public.correo_doc_encolar()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c onprem_datos.correo_doc_config%ROWTYPE; r record; v jsonb; n int := 0; v_res jsonb; v_lima timestamp := now() AT TIME ZONE 'America/Lima'; v_para text[]; v_reales text[]; m int := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('correo_doc'));
  SELECT * INTO c FROM onprem_datos.correo_doc_config;
  IF c.modo = 'APAGADO' THEN RETURN jsonb_build_object('modo', c.modo, 'nuevos', 0, 'resumen', 0); END IF;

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

  -- Los que esperaban destinatario salen en cuanto se asigna un responsable
  IF c.modo = 'ACTIVO' THEN
    UPDATE onprem_datos.correo_doc_envio e SET para = CASE WHEN cardinality(z.d) > 0 THEN z.d ELSE z.c END, copia = CASE WHEN cardinality(z.d) > 0 THEN z.c ELSE '{}' END,
      reales = z.d || z.c, estado = 'PENDIENTE', proximo_intento = now()
    FROM (SELECT y.id, y.d, ARRAY(SELECT x FROM unnest(public.correo_doc_validos(c.copia_correos)) x WHERE x <> ALL (y.d)) c
      FROM (SELECT id, public.correo_doc_destinos(datos->>'ot') d FROM onprem_datos.correo_doc_envio WHERE estado = 'SIN_DESTINATARIO' AND modo = 'ACTIVO') y) z
    WHERE z.id = e.id AND cardinality(z.d || z.c) > 0;
  END IF;

  -- Resumen diario (lunes a sábado, desde la hora configurada)
  v_reales := public.correo_doc_validos(c.resumen_correos || c.copia_correos);  -- la copia fija va en todo
  v_para := CASE WHEN c.modo = 'ACTIVO' THEN v_reales ELSE public.correo_doc_validos(ARRAY[c.piloto_correo]) END;
  IF extract(isodow FROM v_lima) < 7 AND extract(hour FROM v_lima) >= c.resumen_hora AND cardinality(v_para) > 0
     AND NOT EXISTS (SELECT 1 FROM onprem_datos.correo_doc_envio WHERE tipo = 'RESUMEN' AND modo = c.modo AND huella = v_lima::date::text AND estado <> 'CANCELADO') THEN
    SELECT jsonb_agg(z.v - 'archivos' ORDER BY z.v->>'fecha', z.v->>'servicio') INTO v_res FROM (
      SELECT public.correo_doc_servicio(q.dispatch_id, q.transport_request_id) v FROM public.dispatch_requests q JOIN public.dispatches d ON d.id = q.dispatch_id
      WHERE d.status NOT IN ('PROGRAMADO', 'CANCELADO') AND COALESCE(d.departure_time, d.scheduled_departure, d.created_at) BETWEEN now() - interval '15 days' AND now()) z
    WHERE z.v->>'kind' = 'ENTREGA' AND NOT (z.v->>'listo')::boolean;
    IF v_res IS NOT NULL THEN
      INSERT INTO onprem_datos.correo_doc_envio (tipo, modo, huella, para, reales, datos)
      VALUES ('RESUMEN', c.modo, v_lima::date::text, v_para, v_reales, jsonb_build_object('fecha', v_lima::date, 'filas', v_res)) ON CONFLICT DO NOTHING;
      m := 1;
    END IF;
  END IF;
  RETURN jsonb_build_object('modo', c.modo, 'nuevos', n, 'resumen', m);
END $$;

-- ── Entrega al servicio lo pendiente sin pasar los topes (cada destinatario cuenta como un correo) ──
CREATE OR REPLACE FUNCTION public.correo_doc_tomar(p_limite integer DEFAULT 10)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c onprem_datos.correo_doc_config%ROWTYPE; r record; v_dia int; v_mes int; v_n int; v_out jsonb := '[]';
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('correo_doc'));
  SELECT * INTO c FROM onprem_datos.correo_doc_config;
  IF c.modo = 'APAGADO' THEN RETURN v_out; END IF;
  -- Un proceso que murió a medias: se reintenta con la misma clave de idempotencia (Resend no lo duplica)
  UPDATE onprem_datos.correo_doc_envio SET estado = 'PENDIENTE' WHERE estado = 'ENVIANDO' AND tomado_at < now() - interval '15 minutes';
  SELECT COALESCE(sum(cardinality(para) + cardinality(copia)) FILTER (WHERE COALESCE(enviado_at, tomado_at) > now() - interval '24 hours'), 0),
         COALESCE(sum(cardinality(para) + cardinality(copia)), 0) INTO v_dia, v_mes
  FROM onprem_datos.correo_doc_envio WHERE estado IN ('ENVIADO', 'ENVIANDO') AND modo <> 'SIMULACION' AND COALESCE(enviado_at, tomado_at) > now() - interval '31 days';
  FOR r IN SELECT * FROM onprem_datos.correo_doc_envio WHERE estado = 'PENDIENTE' AND modo = c.modo AND proximo_intento <= now() ORDER BY created_at LIMIT LEAST(p_limite, 50) FOR UPDATE LOOP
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
DECLARE v_admin boolean := public.is_tms_admin(); c onprem_datos.correo_doc_config%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_tms_read_permission('documentario') THEN RETURN jsonb_build_object('success', false, 'error', 'Sin permiso para ver los envíos'); END IF;
  SELECT * INTO c FROM onprem_datos.correo_doc_config;
  RETURN jsonb_build_object('success', true, 'admin', v_admin, 'modo', c.modo,
    'config', CASE WHEN v_admin THEN to_jsonb(c) - 'id' END,
    'usados_24h', (SELECT COALESCE(sum(cardinality(para) + cardinality(copia)), 0) FROM onprem_datos.correo_doc_envio
      WHERE estado = 'ENVIADO' AND enviado_at > now() - interval '24 hours'), 'tope', c.tope_diario,
    'envios', COALESCE((SELECT jsonb_agg(to_jsonb(z) ORDER BY z.created_at DESC) FROM (
      SELECT e.id, e.tipo, e.modo, e.estado, e.actualizado, e.manual, e.para, e.copia, e.reales, e.error, e.intentos, e.created_at, e.enviado_at, e.dispatch_id, e.request_id,
        e.datos->>'ot' ot, e.datos->>'cliente' cliente, e.datos->>'servicio' servicio, e.datos->>'despacho' despacho, e.datos->'guias' guias, e.datos->>'fecha' fecha,
        CASE WHEN e.tipo = 'RESUMEN' THEN jsonb_array_length(e.datos->'filas') END filas
      FROM onprem_datos.correo_doc_envio e
      WHERE e.created_at > now() - make_interval(days => LEAST(GREATEST(p_dias, 1), 365)) AND e.estado <> 'CANCELADO'
        AND (v_admin OR (e.tipo = 'DOCUMENTOS' AND public.can_access_site((e.datos->>'site_id')::uuid)))
      ORDER BY e.created_at DESC LIMIT 500) z), '[]'),
    'ots', CASE WHEN v_admin THEN COALESCE((SELECT jsonb_agg(to_jsonb(o) ORDER BY o.ultima DESC) FROM (
      SELECT k.code ot, max(cl.business_name) cliente, max(d.created_at)::date ultima, count(*) servicios,
        COALESCE((SELECT r.correos FROM onprem_datos.correo_doc_regla r WHERE r.ambito = 'OT' AND r.clave = k.code), '{}') propios,
        (SELECT to_jsonb(z) FROM public.correo_doc_regla_de(k.code) z) recibe
      FROM public.dispatch_requests q JOIN public.dispatches d ON d.id = q.dispatch_id JOIN public.transport_requests t ON t.id = q.transport_request_id
      JOIN public.contracts k ON k.id = t.contract_id LEFT JOIN public.clients cl ON cl.id = k.client_id
      WHERE d.created_at > now() - interval '60 days' AND d.status <> 'CANCELADO' GROUP BY k.code) o), '[]') END,
    'clientes', CASE WHEN v_admin THEN COALESCE((SELECT jsonb_agg(to_jsonb(o) ORDER BY o.cliente) FROM (
      SELECT cl.id, cl.business_name cliente, COALESCE(array_agg(DISTINCT k.code) FILTER (WHERE d.id IS NOT NULL), '{}') ots, COALESCE(max(r.correos), '{}') correos
      FROM public.clients cl LEFT JOIN onprem_datos.correo_doc_regla r ON r.ambito = 'CLIENTE' AND r.clave = cl.id::text
      LEFT JOIN public.contracts k ON k.client_id = cl.id LEFT JOIN public.transport_requests t ON t.contract_id = k.id
      LEFT JOIN public.dispatch_requests q ON q.transport_request_id = t.id
      LEFT JOIN public.dispatches d ON d.id = q.dispatch_id AND d.created_at > now() - interval '60 days' AND d.status <> 'CANCELADO'
      GROUP BY cl.id HAVING count(d.id) > 0 OR max(r.correos) IS NOT NULL) o), '[]') END,
    'usuarios', CASE WHEN v_admin THEN COALESCE((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'nombre', trim(concat_ws(' ', p.first_name, p.last_name)), 'correo', u.email, 'rol', r.name) ORDER BY p.first_name)
      FROM public.profiles p JOIN auth.users u ON u.id = p.id LEFT JOIN public.roles r ON r.id = p.role_id
      WHERE p.is_active AND split_part(lower(u.email), '@', 2) = ANY (c.dominios)), '[]') END);
END $$;

CREATE OR REPLACE FUNCTION public.correo_doc_configurar(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c onprem_datos.correo_doc_config%ROWTYPE; n onprem_datos.correo_doc_config%ROWTYPE; k text; v text[]; v_mal text[];
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_tms_admin() THEN RETURN jsonb_build_object('success', false, 'error', 'Solo el Administrador configura los envíos'); END IF;
  PERFORM pg_advisory_xact_lock(hashtext('correo_doc'));
  SELECT * INTO c FROM onprem_datos.correo_doc_config FOR UPDATE;
  n := c;
  FOREACH k IN ARRAY ARRAY['copia_correos', 'defecto_correos', 'resumen_correos', 'piloto_correo', 'responder_a'] LOOP
    CONTINUE WHEN NOT p ? k;
    v := CASE WHEN jsonb_typeof(p->k) = 'array' THEN ARRAY(SELECT lower(trim(x)) FROM jsonb_array_elements_text(p->k) x WHERE trim(x) <> '')
      ELSE ARRAY(SELECT lower(trim(p->>k)) WHERE NULLIF(trim(p->>k), '') IS NOT NULL) END;
    v_mal := ARRAY(SELECT x FROM unnest(v) x WHERE x <> ALL (public.correo_doc_validos(v)));
    IF cardinality(v_mal) > 0 THEN
      RETURN jsonb_build_object('success', false, 'error', 'Correo no permitido: ' || array_to_string(v_mal, ', ') || '. Solo se admite @' || array_to_string(c.dominios, ', @')); END IF;
    v := public.correo_doc_validos(v);
    CASE k WHEN 'copia_correos' THEN n.copia_correos := v; WHEN 'defecto_correos' THEN n.defecto_correos := v; WHEN 'resumen_correos' THEN n.resumen_correos := v;
      WHEN 'piloto_correo' THEN n.piloto_correo := v[1]; ELSE n.responder_a := v[1]; END CASE;
  END LOOP;
  IF p ? 'resumen_hora' THEN n.resumen_hora := (p->>'resumen_hora')::int; END IF;
  IF p ? 'modo' THEN n.modo := p->>'modo'; END IF;
  IF n.modo NOT IN ('APAGADO', 'SIMULACION', 'PILOTO', 'ACTIVO') OR n.resumen_hora NOT BETWEEN 0 AND 23 THEN RETURN jsonb_build_object('success', false, 'error', 'Valor no válido'); END IF;
  IF n.modo = 'PILOTO' AND n.piloto_correo IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'Indique el correo del piloto'); END IF;
  IF n.modo = 'ACTIVO' AND c.modo <> 'ACTIVO' AND COALESCE(p->>'confirmar', '') <> 'ACTIVAR' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Falta confirmar la activación'); END IF;
  -- Al cambiar de modo se empieza desde ese momento (no se reenvía lo anterior) y se anula lo que quedó en cola
  IF n.modo <> c.modo THEN
    n.desde := now();
    UPDATE onprem_datos.correo_doc_envio SET estado = 'CANCELADO', error = 'Cambio de modo a ' || n.modo WHERE estado IN ('PENDIENTE', 'SIN_DESTINATARIO');
  END IF;
  UPDATE onprem_datos.correo_doc_config SET modo = n.modo, desde = n.desde, piloto_correo = n.piloto_correo, responder_a = n.responder_a, copia_correos = n.copia_correos,
    defecto_correos = n.defecto_correos, resumen_correos = n.resumen_correos, resumen_hora = n.resumen_hora, updated_at = now(), updated_by = auth.uid()
  WHERE id;  -- PostgREST rechaza un UPDATE sin WHERE (safeupdate)
  RETURN jsonb_build_object('success', true);
END $$;

CREATE OR REPLACE FUNCTION public.correo_doc_asignar(p_ambito text, p_clave text, p_correos text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v text[] := ARRAY(SELECT DISTINCT lower(trim(x)) FROM unnest(COALESCE(p_correos, '{}')) x WHERE trim(x) <> ''); v_ok text[] := public.correo_doc_validos(p_correos); v_mal text[];
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_tms_admin() THEN RETURN jsonb_build_object('success', false, 'error', 'Solo el Administrador asigna quién recibe'); END IF;
  IF NOT COALESCE((p_ambito = 'OT' AND EXISTS (SELECT 1 FROM public.contracts WHERE code = p_clave))
       OR (p_ambito = 'CLIENTE' AND EXISTS (SELECT 1 FROM public.clients WHERE id::text = p_clave)), false) THEN
    RETURN jsonb_build_object('success', false, 'error', 'La OT o el cliente no existe'); END IF;
  v_mal := ARRAY(SELECT x FROM unnest(v) x WHERE x <> ALL (v_ok));
  IF cardinality(v_mal) > 0 THEN RETURN jsonb_build_object('success', false, 'error', 'Correo no permitido: ' || array_to_string(v_mal, ', ') || '. Solo se admiten correos de la empresa'); END IF;
  IF cardinality(v_ok) > 10 THEN RETURN jsonb_build_object('success', false, 'error', 'Máximo 10 correos; use un grupo de distribución'); END IF;
  IF cardinality(v_ok) = 0 THEN DELETE FROM onprem_datos.correo_doc_regla WHERE ambito = p_ambito AND clave = p_clave;
  ELSE INSERT INTO onprem_datos.correo_doc_regla (ambito, clave, correos, updated_by) VALUES (p_ambito, p_clave, v_ok, auth.uid())
    ON CONFLICT (ambito, clave) DO UPDATE SET correos = EXCLUDED.correos, updated_at = now(), updated_by = EXCLUDED.updated_by; END IF;
  RETURN jsonb_build_object('success', true);
END $$;

-- Envío a pedido desde el panel del servicio (también sirve para reenviar)
CREATE OR REPLACE FUNCTION public.correo_doc_enviar(p_request uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v jsonb; v_disp uuid; v_modo text; v_id uuid; e record;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_tms_permission('documentario') THEN RETURN jsonb_build_object('success', false, 'error', 'Sin permiso para enviar documentos'); END IF;
  PERFORM pg_advisory_xact_lock(hashtext('correo_doc'));
  SELECT modo INTO v_modo FROM onprem_datos.correo_doc_config;
  IF v_modo = 'APAGADO' THEN RETURN jsonb_build_object('success', false, 'error', 'Los envíos están apagados'); END IF;
  SELECT q.dispatch_id INTO v_disp FROM public.dispatch_requests q JOIN public.dispatches d ON d.id = q.dispatch_id
  WHERE q.transport_request_id = p_request AND d.status <> 'CANCELADO' ORDER BY d.created_at DESC LIMIT 1;
  v := public.correo_doc_servicio(v_disp, p_request);
  IF v IS NULL OR NOT public.can_access_site((v->>'site_id')::uuid) THEN RETURN jsonb_build_object('success', false, 'error', 'Servicio sin despacho o de otra sede'); END IF;
  IF v->>'kind' <> 'ENTREGA' THEN RETURN jsonb_build_object('success', false, 'error', 'Solo se envían los documentos de las entregas'); END IF;
  IF NOT (v->>'listo')::boolean THEN
    RETURN jsonb_build_object('success', false, 'error', 'Aún falta: ' || (SELECT string_agg(x, ', ') FROM jsonb_array_elements_text(v->'faltan') x)); END IF;
  IF EXISTS (SELECT 1 FROM onprem_datos.correo_doc_envio WHERE request_id = p_request AND modo = v_modo AND estado IN ('PENDIENTE', 'ENVIANDO')) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Ya hay un envío en cola para este servicio'); END IF;
  v_id := public.correo_doc_poner(v, true, auth.uid());
  SELECT estado, para || copia dest INTO e FROM onprem_datos.correo_doc_envio WHERE id = v_id;
  IF e.estado = 'SIN_DESTINATARIO' THEN
    DELETE FROM onprem_datos.correo_doc_envio WHERE id = v_id;
    RETURN jsonb_build_object('success', false, 'error', 'La OT no tiene responsable con correo: asígnelo en Envíos'); END IF;
  RETURN jsonb_build_object('success', true, 'modo', v_modo, 'para', to_jsonb(e.dest));
END $$;

DO $perm$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['correo_doc_config', 'correo_doc_regla', 'correo_doc_envio'] LOOP
    EXECUTE format('ALTER TABLE onprem_datos.%I OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON onprem_datos.%I FROM PUBLIC, anon, authenticated', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['correo_doc_validos(text[])', 'correo_doc_regla_de(text)', 'correo_doc_usuarios(text)', 'correo_doc_destinos(text)', 'correo_doc_servicio(uuid, uuid)',
    'correo_doc_poner(jsonb, boolean, uuid)', 'correo_doc_encolar()', 'correo_doc_tomar(integer)', 'correo_doc_resultado(uuid, boolean, text, text, boolean)'] LOOP
    EXECUTE 'ALTER FUNCTION public.' || f || ' OWNER TO postgres';
    EXECUTE 'REVOKE ALL ON FUNCTION public.' || f || ' FROM PUBLIC, anon, authenticated';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.' || f || ' TO service_role';
  END LOOP;
  FOREACH f IN ARRAY ARRAY['correo_doc_panel(integer)', 'correo_doc_configurar(jsonb)', 'correo_doc_asignar(text, text, text[])', 'correo_doc_enviar(uuid)'] LOOP
    EXECUTE 'ALTER FUNCTION public.' || f || ' OWNER TO postgres';
    EXECUTE 'REVOKE ALL ON FUNCTION public.' || f || ' FROM PUBLIC, anon';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.' || f || ' TO authenticated';
  END LOOP;
END $perm$;

NOTIFY pgrst, 'reload schema';
COMMIT;
