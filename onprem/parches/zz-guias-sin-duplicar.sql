-- Una guía de remisión (o Nota de Despacho) pertenece a UN solo servicio (pedido del usuario, 30-dic-2026).
-- La regla vive en la base: vale para Guías y retorno, Documentos de Despacho, el app del conductor (también lo que
-- estaba en cola sin señal), el enlace del proveedor y el registro de cobros. Idempotente. No toca lo ya registrado.
--   guia_num_key(texto)            clave de comparación: T001-00007151 = T1-7151 = TOO1-7151 → T001-7151
--   guia_emisor(solicitud)         'JRM', o el proveedor en los recojos (dos proveedores sí pueden repetir T001-123)
--   guia_ocupada(clave, solicitud) servicio que ya tiene la guía, con su detalle; NULL si está libre
--   guia_exigir_libre(...)         bloquea la clave (dos usuarios a la vez) y lanza el error con el detalle
-- No cuentan: solicitudes o despachos cancelados, paradas retiradas, entregas observadas o rechazadas en la revisión y
-- entregas rechazadas por completo en destino (al reprogramarlas viaja la misma guía).
-- El error lleva HINT 'GUIA_DUPLICADA' y DETAIL en JSON: src/components/documentario/GuiaDuplicada.tsx lo muestra.
-- Se carga después de guias-documentarias.sql: usa guia_doc_norm, guia_doc_servicio y la tabla guia_doc.
BEGIN;

CREATE OR REPLACE FUNCTION public.guia_num_key(p text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN k ~ '^[A-Z0-9]+-[0-9]+$' THEN k END FROM (SELECT coalesce(public.guia_doc_norm(p), public.guia_doc_key(p)) k) z;
$$;

CREATE OR REPLACE FUNCTION public.guia_emisor(p_request uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN t.request_type = 'RECOJO'
    THEN 'PROVEEDOR:' || coalesce(t.supplier_id::text, nullif(upper(btrim(t.pickup_customer)), ''), '?') ELSE 'JRM' END
  FROM public.transport_requests t WHERE t.id = p_request;
$$;

CREATE OR REPLACE FUNCTION public.guia_ocupada(p_guia text, p_request uuid, p_emisor text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH k AS (SELECT public.guia_num_key(p_guia) k, coalesce(p_emisor, public.guia_emisor(p_request), 'JRM') emisor),
  c AS (
    -- La entrega manda: es la guía que viajó y firmó el cliente
    SELECT 1 prio, s.dispatch_id did, s.request_id rid, s.submitted_at at, s.submitted_by por,
      CASE s.source WHEN 'APP' THEN 'Entrega del conductor' WHEN 'ENLACE' THEN 'Entrega del proveedor' ELSE 'Guía firmada cargada en oficina' END origen, NULL::text emisor
    FROM k, public.delivery_conformities dc JOIN public.delivery_submissions s ON s.id = dc.current_submission_id
    WHERE dc.state NOT IN ('PENDIENTE', 'OBSERVADA', 'RECHAZADA', 'RECHAZO_DESTINO')
      AND EXISTS (SELECT 1 FROM regexp_split_to_table(coalesce(s.guide_number, ''), '[,;/]+|\s+') g WHERE public.guia_num_key(g) = k.k)
    UNION ALL
    SELECT 2, r.dispatch_id, r.request_id, r.created_at, r.created_by, 'Número vinculado por Documentos', NULL
    FROM k, public.dispatch_document_references r WHERE public.guia_num_key(r.document_number) = k.k
    UNION ALL
    SELECT 3, d.dispatch_id, d.transport_request_id, d.uploaded_at, d.uploaded_by, 'Documento del despacho', NULL
    FROM k, public.dispatch_documents d WHERE d.voided_at IS NULL AND d.transport_request_id IS NOT NULL
      AND d.doc_type IN ('GUIA_REMISION', 'NOTA_DESPACHO') AND public.guia_num_key(d.document_number) = k.k
    UNION ALL
    SELECT 4, g.dispatch_id, g.request_id, coalesce(e.at, g.created_at), e.por, 'Guías y retorno', 'JRM'
    FROM k JOIN onprem_datos.guia_doc g ON g.guia_key = k.k
    LEFT JOIN LATERAL (SELECT x.at, x.por FROM onprem_datos.guia_doc_evento x WHERE x.guia_key = g.guia_key AND x.accion = 'ASIGNADA' ORDER BY x.at DESC LIMIT 1) e ON true
    WHERE g.request_id IS NOT NULL)
  SELECT jsonb_build_object('guia', k.k, 'request_id', t.id, 'servicio', t.request_number, 'dispatch_id', d.id, 'despacho', d.dispatch_number,
    'fecha', coalesce(sv.fecha, (c.at AT TIME ZONE 'America/Lima')::date), 'ot', sv.ot, 'cliente', sv.cliente, 'placa', sv.placa, 'conductor', sv.conductor,
    'estado', d.status, 'origen', c.origen, 'registrada_at', c.at,
    'registrada_por', (SELECT nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), '') FROM public.profiles p WHERE p.id = c.por))
  FROM k JOIN c ON true
  JOIN public.transport_requests t ON t.id = c.rid
  LEFT JOIN public.dispatches d ON d.id = c.did
  LEFT JOIN public.dispatch_requests dr ON dr.dispatch_id = c.did AND dr.transport_request_id = c.rid
  LEFT JOIN LATERAL public.guia_doc_servicio(t.id) sv ON true
  WHERE c.rid IS DISTINCT FROM p_request AND coalesce(c.emisor, public.guia_emisor(c.rid)) = k.emisor
    AND coalesce(t.status, '') NOT IN ('CANCELADA', 'CANCELADO') AND coalesce(d.status, '') <> 'CANCELADO'
    AND coalesce(dr.status, '') NOT IN ('CANCELADO', 'RETIRADO')
    AND (c.did IS NULL OR NOT public.delivery_rejected(c.did, c.rid))
  ORDER BY c.prio, c.at LIMIT 1;
$$;

-- p_publico: el proveedor (enlace sin sesión) no ve el cliente ni la OT de otro servicio
CREATE OR REPLACE FUNCTION public.guia_ocupada_texto(d jsonb, p_publico boolean DEFAULT false)
RETURNS text LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT 'La guía ' || (d->>'guia') || ' ya está registrada en el servicio ' || coalesce(d->>'servicio', '—')
    || coalesce(' (despacho ' || (d->>'despacho') || ')', '') || coalesce(' del ' || to_char((d->>'fecha')::date, 'DD/MM/YYYY'), '')
    || CASE WHEN p_publico THEN '. Revise el número; si es correcto, comuníquese con Transporte de JRM.'
       ELSE coalesce(' · OT ' || (d->>'ot'), '') || coalesce(' · ' || left(d->>'cliente', 60), '') || coalesce(' · unidad ' || (d->>'placa'), '')
         || coalesce(' · ' || (d->>'origen'), '') || coalesce(' ' || to_char((d->>'registrada_at')::timestamptz AT TIME ZONE 'America/Lima', 'DD/MM HH24:MI'), '') END;
$$;

CREATE OR REPLACE FUNCTION public.guia_exigir_libre(p_numeros text, p_request uuid, p_publico boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_key text; v_det jsonb;
BEGIN
  FOR v_key IN SELECT DISTINCT public.guia_num_key(g) k FROM regexp_split_to_table(coalesce(p_numeros, ''), '[,;/]+|\s+') g
               WHERE public.guia_num_key(g) IS NOT NULL ORDER BY 1 LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('guia:' || v_key, 0));
    v_det := public.guia_ocupada(v_key, p_request);
    IF v_det IS NOT NULL THEN
      RAISE EXCEPTION USING MESSAGE = public.guia_ocupada_texto(v_det, p_publico), HINT = 'GUIA_DUPLICADA',
        DETAIL = CASE WHEN p_publico THEN '' ELSE v_det::text END;
    END IF;
  END LOOP;
END $$;

-- Disparadores: última barrera, sea cual sea la función que registre el número
CREATE OR REPLACE FUNCTION public.guia_sin_duplicar_trg()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'delivery_submissions' THEN
    IF NEW.source <> 'HISTORICO' THEN PERFORM public.guia_exigir_libre(NEW.guide_number, NEW.request_id, NEW.source = 'ENLACE'); END IF;
  ELSE PERFORM public.guia_exigir_libre(NEW.document_number, NEW.request_id); END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS guia_sin_duplicar ON public.delivery_submissions;
CREATE TRIGGER guia_sin_duplicar BEFORE INSERT ON public.delivery_submissions FOR EACH ROW EXECUTE FUNCTION public.guia_sin_duplicar_trg();
DROP TRIGGER IF EXISTS guia_sin_duplicar ON public.dispatch_document_references;
CREATE TRIGGER guia_sin_duplicar BEFORE INSERT ON public.dispatch_document_references FOR EACH ROW EXECUTE FUNCTION public.guia_sin_duplicar_trg();

-- Registro de Servicios (cobros a la partida): la misma guía no se cobra dos veces por el mismo tipo de servicio
CREATE OR REPLACE FUNCTION public.guia_cobro_sin_duplicar_trg()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_key text; o record;
BEGIN
  IF coalesce(NEW.status, '') = 'ANULADO' OR NEW.voided_at IS NOT NULL THEN RETURN NEW; END IF;
  FOR v_key IN SELECT DISTINCT public.guia_num_key(g) FROM regexp_split_to_table(coalesce(NEW.referral_guide, ''), '[,;/]+|\s+') g
               WHERE public.guia_num_key(g) IS NOT NULL ORDER BY 1 LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('guia:' || v_key, 0));
    SELECT cs.service_date, cs.service_type, cs.amount_pen, cs.plate, cs.created_at, ct.code ot, cl.business_name cliente INTO o
    FROM public.contract_services cs LEFT JOIN public.contracts ct ON ct.id = cs.contract_id LEFT JOIN public.clients cl ON cl.id = ct.client_id
    WHERE cs.id <> NEW.id AND cs.referral_guide IS NOT NULL AND coalesce(cs.status, '') <> 'ANULADO' AND cs.voided_at IS NULL AND cs.service_type = NEW.service_type
      AND EXISTS (SELECT 1 FROM regexp_split_to_table(cs.referral_guide, '[,;/]+|\s+') g WHERE public.guia_num_key(g) = v_key)
    ORDER BY cs.created_at LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION USING HINT = 'GUIA_DUPLICADA', MESSAGE = 'La guía ' || v_key || ' ya está registrada en el servicio de ' || lower(o.service_type) || ' del '
        || to_char(o.service_date, 'DD/MM/YYYY') || coalesce(' · OT ' || o.ot, '') || coalesce(' · ' || left(o.cliente, 60), '')
        || coalesce(' · unidad ' || nullif(btrim(o.plate), ''), '') || ' · S/ ' || to_char(o.amount_pen, 'FM999G999G990D00')
        || ' · registrado el ' || to_char(o.created_at AT TIME ZONE 'America/Lima', 'DD/MM/YYYY');
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS guia_cobro_sin_duplicar_ins ON public.contract_services;
CREATE TRIGGER guia_cobro_sin_duplicar_ins BEFORE INSERT ON public.contract_services FOR EACH ROW
  WHEN (NEW.referral_guide IS NOT NULL) EXECUTE FUNCTION public.guia_cobro_sin_duplicar_trg();
DROP TRIGGER IF EXISTS guia_cobro_sin_duplicar_upd ON public.contract_services;
CREATE TRIGGER guia_cobro_sin_duplicar_upd BEFORE UPDATE OF referral_guide ON public.contract_services FOR EACH ROW
  WHEN (NEW.referral_guide IS NOT NULL AND NEW.referral_guide IS DISTINCT FROM OLD.referral_guide) EXECUTE FUNCTION public.guia_cobro_sin_duplicar_trg();

-- Subir la guía firmada desde oficina: el aviso con detalle reemplaza al «ya está registrada en otro servicio»
DO $do$
DECLARE v_def text := replace(pg_get_functiondef('public.settlement_upload_document(uuid,uuid,text,text,text[],text[],uuid)'::regprocedure), E'\r', ''); v_new text;
BEGIN
  IF v_def LIKE '%guia_exigir_libre%' THEN RETURN; END IF;
  v_new := regexp_replace(v_def, E'  IF EXISTS\\(SELECT 1 FROM public\\.dispatch_documents WHERE doc_type=''GUIA_REMISION''.*?ya está registrada en otro servicio'',v_number; END IF;',
    '  PERFORM public.guia_exigir_libre(v_number, p_request);');
  IF v_new = v_def THEN RAISE EXCEPTION 'settlement_upload_document cambió: revise el control de guía duplicada'; END IF;
  EXECUTE v_new;
END $do$;

DO $do$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['guia_num_key(text)', 'guia_emisor(uuid)', 'guia_ocupada(text,uuid,text)', 'guia_ocupada_texto(jsonb,boolean)',
    'guia_exigir_libre(text,uuid,boolean)', 'guia_sin_duplicar_trg()', 'guia_cobro_sin_duplicar_trg()'] LOOP
    EXECUTE format('ALTER FUNCTION public.%s OWNER TO postgres', f);  -- mismo dueño que las funciones que las llaman
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
  END LOOP;
END $do$;
COMMIT;
