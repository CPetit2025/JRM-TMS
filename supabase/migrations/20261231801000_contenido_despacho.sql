-- Contenido del despacho (28-12-2026): Transporte registra la OT madre (de ella sale la partida) y Despacho confirma
-- después qué se despacha: madre, subcontratos, errores o garantías. Confirmar solo cambia los componentes de la
-- solicitud (los lee el WMS para el picking); no toca partida, costo, peso total, estado ni aprobación.
-- La salida se bloquea si falta confirmar, solo en solicitudes creadas desde system_settings.request_content_required_from
-- (vacío = regla apagada; se enciende al publicar la pantalla).

CREATE TABLE IF NOT EXISTS public.request_content_confirmations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  transport_request_id uuid NOT NULL REFERENCES public.transport_requests(id) ON DELETE CASCADE,
  components uuid[] NOT NULL CHECK (cardinality(components) > 0),
  codes text[] NOT NULL,
  previous_codes text[],
  reason text,
  confirmed_by uuid NOT NULL REFERENCES public.profiles(id),
  confirmed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS request_content_confirmations_request_idx ON public.request_content_confirmations(transport_request_id, id DESC);
CREATE INDEX IF NOT EXISTS request_content_confirmations_by_idx ON public.request_content_confirmations(confirmed_by);
ALTER TABLE public.request_content_confirmations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.request_content_confirmations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.request_content_confirmations TO authenticated;
DROP POLICY IF EXISTS security_active_account ON public.request_content_confirmations;
CREATE POLICY security_active_account ON public.request_content_confirmations AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.is_active_tms_user())) WITH CHECK ((SELECT public.is_active_tms_user()));
DROP POLICY IF EXISTS request_content_confirmations_read ON public.request_content_confirmations;
CREATE POLICY request_content_confirmations_read ON public.request_content_confirmations FOR SELECT TO authenticated
  USING (((SELECT public.has_tms_read_permission('solicitudes')) OR (SELECT public.has_tms_read_permission('despacho')))
    AND EXISTS (SELECT 1 FROM public.transport_requests r WHERE r.id = transport_request_id AND public.can_access_site(r.site_id)));

INSERT INTO public.system_settings(key, value, description, updated_at)
VALUES ('request_content_required_from', '', 'Contenido del despacho: solicitudes creadas desde esta fecha no salen sin confirmar qué se despacha. Vacío = apagado.', now())
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.request_content_from() RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT nullif(btrim(value), '')::timestamptz FROM public.system_settings WHERE key = 'request_content_required_from'
$$;

-- Estado: CONFIRMADO (la última confirmación coincide con los componentes actuales: si alguien edita la solicitud y los
-- cambia, vuelve a «Por confirmar»), POR_CONFIRMAR, SIN_CONTROL (anterior a la regla) o NO_APLICA (recojos, traslados, sin OT).
CREATE OR REPLACE FUNCTION public.request_content_state(p_request uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r record; c record; v_comp jsonb; v_ids uuid[]; v_from timestamptz := public.request_content_from(); v_state text; v_required boolean;
BEGIN
  SELECT t.id, t.request_number, t.contract_id, t.created_at, upper(coalesce(t.request_type, 'DESPACHO')) AS kind INTO r
    FROM public.transport_requests t WHERE t.id = p_request;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT array_agg(cc.id ORDER BY cc.id),
    jsonb_agg(jsonb_build_object('id', cc.id, 'code', cc.code, 'type', cc.type::text, 'garantia', g.code)
      ORDER BY cc.parent_contract_id IS NOT NULL, cc.code)
    INTO v_ids, v_comp
    FROM public.transport_request_components x JOIN public.contracts cc ON cc.id = x.component_contract_id
    LEFT JOIN public.contracts g ON g.id = cc.garantia_id AND EXISTS (SELECT 1 FROM public.transport_request_components y
      WHERE y.request_id = p_request AND y.component_contract_id = g.id)
   WHERE x.request_id = p_request;
  SELECT k.*, nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), '') AS by_name INTO c
    FROM public.request_content_confirmations k LEFT JOIN public.profiles p ON p.id = k.confirmed_by
   WHERE k.transport_request_id = p_request ORDER BY k.id DESC LIMIT 1;
  v_required := r.kind = 'DESPACHO' AND r.contract_id IS NOT NULL AND v_from IS NOT NULL AND r.created_at >= v_from;
  v_state := CASE WHEN r.kind <> 'DESPACHO' OR r.contract_id IS NULL THEN 'NO_APLICA'
    WHEN c.id IS NOT NULL AND ARRAY(SELECT unnest(c.components) ORDER BY 1) = v_ids THEN 'CONFIRMADO'
    WHEN v_required THEN 'POR_CONFIRMAR' ELSE 'SIN_CONTROL' END;
  RETURN jsonb_build_object('id', r.id, 'request_number', r.request_number, 'state', v_state, 'required', v_required,
    'components', coalesce(v_comp, '[]'::jsonb),
    'confirmed_by', CASE WHEN v_state = 'CONFIRMADO' THEN coalesce(c.by_name, 'Usuario TMS') END,
    'confirmed_at', CASE WHEN v_state = 'CONFIRMADO' THEN c.confirmed_at END,
    'reason', CASE WHEN v_state = 'CONFIRMADO' THEN c.reason END,
    'changed_after', c.id IS NOT NULL AND v_state <> 'CONFIRMADO');
END $$;

-- Texto para el conductor: lo confirmado (una garantía se nombra una vez, sin repetir su Error).
CREATE OR REPLACE FUNCTION public.request_content_label(p_request uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE s->>'state' WHEN 'POR_CONFIRMAR' THEN 'Contenido por confirmar' WHEN 'CONFIRMADO' THEN
    (SELECT string_agg(e->>'code', ' · ' ORDER BY o) FROM jsonb_array_elements(s->'components') WITH ORDINALITY q(e, o) WHERE e->>'garantia' IS NULL) END
  FROM public.request_content_state(p_request) s
$$;

CREATE OR REPLACE FUNCTION public.request_content_can_read() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT public.is_active_tms_user() AND (public.has_tms_read_permission('solicitudes') OR public.has_tms_read_permission('despacho')
    OR public.has_tms_permission('contenido-confirmar'))
$$;

CREATE OR REPLACE FUNCTION public.request_content_states(p_requests uuid[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.request_content_can_read() THEN RETURN jsonb_build_object('success', false, 'error', 'Sin permiso'); END IF;
  RETURN jsonb_build_object('success', true, 'can_confirm', public.has_tms_permission('contenido-confirmar'),
    'items', coalesce((SELECT jsonb_agg(public.request_content_state(t.id)) FROM (SELECT x.id FROM public.transport_requests x
      WHERE x.id = ANY(coalesce(p_requests, '{}')) AND public.can_access_site(x.site_id)
        AND (NOT public.is_contract_administrator() OR public.has_assigned_request(x.id)) LIMIT 1000) t), '[]'::jsonb));
END $$;

-- ¿Se puede confirmar o cambiar ahora? NULL = sí; texto = por qué no.
CREATE OR REPLACE FUNCTION public.request_content_locked(p_request uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r record; v_dispatch record;
BEGIN
  SELECT t.status, t.contract_id, upper(coalesce(t.request_type, 'DESPACHO')) AS kind INTO r FROM public.transport_requests t WHERE t.id = p_request;
  IF NOT FOUND THEN RETURN 'La solicitud no existe'; END IF;
  IF r.kind <> 'DESPACHO' OR r.contract_id IS NULL THEN RETURN 'Solo las entregas con OT llevan contenido por confirmar'; END IF;
  IF r.status NOT IN ('PENDIENTE', 'PENDIENTE DE APROBACIÓN', 'OBSERVADA', 'APROBADA', 'APROBADO', 'REPROGRAMADA', 'ASIGNADA') THEN
    RETURN format('La solicitud está %s: su contenido ya no se cambia', replace(lower(r.status), 'transito', 'tránsito'));
  END IF;
  IF r.status = 'ASIGNADA' THEN
    SELECT d.dispatch_number, d.status INTO v_dispatch FROM public.dispatch_requests dr JOIN public.dispatches d ON d.id = dr.dispatch_id
     WHERE dr.transport_request_id = p_request AND d.status <> 'CANCELADO' ORDER BY dr.created_at DESC LIMIT 1;
    IF FOUND AND v_dispatch.status <> 'PROGRAMADO' THEN RETURN format('La ruta %s ya salió: su contenido ya no se cambia', v_dispatch.dispatch_number); END IF;
  END IF;
  RETURN NULL;
END $$;

-- Ventana de confirmación: la familia activa de la OT, qué está marcado y las garantías del ERP que aún no están en el TMS.
CREATE OR REPLACE FUNCTION public.request_content_options(p_request uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r record; v_wms text; v_erp jsonb := '[]'::jsonb;
BEGIN
  SELECT t.id, t.request_number, t.site_id, t.contract_id, t.delivery_address, t.required_at, c.code AS ot, cl.business_name AS client INTO r
    FROM public.transport_requests t LEFT JOIN public.contracts c ON c.id = t.contract_id
    LEFT JOIN public.clients cl ON cl.id = coalesce(t.client_id, c.client_id) WHERE t.id = p_request;
  IF NOT FOUND OR NOT public.request_content_can_read() OR NOT public.can_access_site(r.site_id)
     OR (public.is_contract_administrator() AND NOT public.has_assigned_request(p_request)) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Solicitud no disponible para su usuario');
  END IF;
  SELECT s.status INTO v_wms FROM public.request_wms_status s WHERE s.transport_request_id = p_request;
  IF to_regclass('public.erp_contract_lines') IS NOT NULL THEN
    SELECT coalesce(jsonb_agg(code ORDER BY code), '[]'::jsonb) INTO v_erp FROM (
      SELECT DISTINCT public.erp_key(l.nro_documento) AS code FROM public.erp_contract_lines l
       WHERE l.import_id = public.erp_active_import('CONTRATOS') AND l.ot = public.erp_key(r.ot)
         AND public.erp_tipo_tms(l.tipo_documento) = 'GARANTIA'
         AND NOT EXISTS (SELECT 1 FROM public.contracts x WHERE public.erp_doc_key(x.code::text) = public.erp_doc_key(l.nro_documento))) z;
  END IF;
  RETURN jsonb_build_object('success', true, 'request', jsonb_build_object('id', r.id, 'request_number', r.request_number, 'ot', r.ot,
      'client', r.client, 'delivery_address', r.delivery_address, 'required_at', r.required_at),
    'content', public.request_content_state(p_request), 'locked', public.request_content_locked(p_request),
    'can_confirm', public.has_tms_permission('contenido-confirmar'),
    'picking', coalesce(v_wms IN ('EN_PICKING', 'EN_AUDITORIA', 'OBSERVADO', 'PAUSADO', 'LIBERADO'), false), 'released', coalesce(v_wms = 'LIBERADO', false),
    'erp_warranties', v_erp,
    'options', coalesce((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'code', c.code, 'type', c.type::text,
        'garantia_id', c.garantia_id, 'destination', nullif(btrim(coalesce(c.destination_address, '')), ''),
        'selected', EXISTS (SELECT 1 FROM public.transport_request_components x WHERE x.request_id = p_request AND x.component_contract_id = c.id),
        'used_in', (SELECT string_agg(q.request_number, ', ') FROM (SELECT t.request_number FROM public.transport_request_components x
            JOIN public.transport_requests t ON t.id = x.request_id WHERE x.component_contract_id = c.id AND c.id <> r.contract_id
              AND t.id <> p_request AND t.status NOT IN ('CANCELADA', 'RECHAZADA') ORDER BY t.created_at DESC LIMIT 3) q))
        ORDER BY c.parent_contract_id IS NOT NULL, c.code)
      FROM public.contracts c WHERE c.site_id = r.site_id AND c.status = 'ACTIVO' AND (c.id = r.contract_id
        OR (c.parent_contract_id = r.contract_id AND c.type::text IN ('SUBCONTRATO', 'ERROR', 'GARANTIA')))), '[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION public.confirm_request_content(p_request uuid, p_components uuid[], p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r record; v_ids uuid[]; v_before uuid[]; v_removed uuid[]; v_codes text[]; v_before_codes text[]; v_lock text; v_wms text; v_bad text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), ''); v_state text; v_changed boolean;
BEGIN
  IF NOT public.is_active_tms_user() OR NOT public.has_tms_permission('contenido-confirmar') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Solo el Supervisor de Despacho, el Jefe de Distribución o un administrador confirma el contenido');
  END IF;
  SELECT t.id, t.site_id, t.contract_id INTO r FROM public.transport_requests t WHERE t.id = p_request FOR UPDATE;
  IF NOT FOUND OR NOT public.can_access_site(r.site_id) THEN RETURN jsonb_build_object('success', false, 'error', 'Solicitud no encontrada'); END IF;
  v_lock := public.request_content_locked(p_request);
  IF v_lock IS NOT NULL THEN RETURN jsonb_build_object('success', false, 'error', v_lock); END IF;
  IF coalesce(cardinality(p_components), 0) = 0 THEN RETURN jsonb_build_object('success', false, 'error', 'Marque al menos un contenido: la OT madre, un subcontrato, un error o una garantía'); END IF;
  -- La garantía va con su Error (por él se registra su transporte)
  SELECT array_agg(DISTINCT z.id ORDER BY z.id) INTO v_ids FROM (SELECT unnest(p_components) AS id
    UNION SELECT e.id FROM public.contracts e WHERE e.garantia_id = ANY(p_components) AND e.status = 'ACTIVO') z WHERE z.id IS NOT NULL;
  IF coalesce(cardinality(v_ids), 0) NOT BETWEEN 1 AND 100 THEN RETURN jsonb_build_object('success', false, 'error', 'Marque entre 1 y 100 contenidos'); END IF;
  SELECT string_agg(coalesce(c.code, 'desconocido'), ', ') INTO v_bad FROM unnest(v_ids) u(id) LEFT JOIN public.contracts c ON c.id = u.id
   WHERE c.id IS NULL OR c.status IS DISTINCT FROM 'ACTIVO' OR c.site_id IS DISTINCT FROM r.site_id
      OR NOT (c.id = r.contract_id OR (c.parent_contract_id = r.contract_id AND c.type::text IN ('SUBCONTRATO', 'ERROR', 'GARANTIA')));
  IF v_bad IS NOT NULL THEN RETURN jsonb_build_object('success', false, 'error', format('No pertenece a esta OT o está inactivo: %s', v_bad)); END IF;

  SELECT coalesce(array_agg(x.component_contract_id ORDER BY x.component_contract_id), '{}'), coalesce(array_agg(c.code::text ORDER BY c.code), '{}')
    INTO v_before, v_before_codes FROM public.transport_request_components x JOIN public.contracts c ON c.id = x.component_contract_id WHERE x.request_id = p_request;
  SELECT array_agg(c.code::text ORDER BY c.code) INTO v_codes FROM public.contracts c WHERE c.id = ANY(v_ids);
  v_changed := v_before IS DISTINCT FROM v_ids;
  v_state := public.request_content_state(p_request)->>'state';
  IF NOT v_changed AND v_state = 'CONFIRMADO' THEN RETURN jsonb_build_object('success', true, 'unchanged', true, 'content', public.request_content_state(p_request)); END IF;
  v_removed := ARRAY(SELECT unnest(v_before) EXCEPT SELECT unnest(v_ids));
  IF v_changed THEN
    SELECT s.status INTO v_wms FROM public.request_wms_status s WHERE s.transport_request_id = p_request;
    IF v_wms = 'LIBERADO' THEN
      RETURN jsonb_build_object('success', false, 'error', 'El almacén ya liberó el Packing List: pida que lo reabra antes de cambiar el contenido');
    ELSIF v_wms IN ('EN_PICKING', 'EN_AUDITORIA', 'OBSERVADO', 'PAUSADO') THEN
      IF cardinality(v_removed) > 0 THEN
        RETURN jsonb_build_object('success', false, 'error', format('El picking ya empezó: puede agregar contenido, pero no quitar %s',
          (SELECT string_agg(code, ', ' ORDER BY code) FROM public.contracts WHERE id = ANY(v_removed))));
      END IF;
      IF length(coalesce(v_reason, '')) < 10 THEN
        RETURN jsonb_build_object('success', false, 'error', 'El picking ya empezó: escriba el motivo del cambio (mínimo 10 caracteres)');
      END IF;
    END IF;
    -- El peso total de la solicitud no cambia: si se retira un componente con peso propio, manda el estimado de la solicitud.
    IF EXISTS (SELECT 1 FROM public.transport_request_components WHERE request_id = p_request AND component_contract_id = ANY(v_removed) AND requested_weight_kg IS NOT NULL) THEN
      UPDATE public.transport_request_components SET requested_weight_kg = NULL WHERE request_id = p_request;
    END IF;
    DELETE FROM public.transport_request_components WHERE request_id = p_request AND component_contract_id = ANY(v_removed);
    INSERT INTO public.transport_request_components(request_id, component_contract_id)
      SELECT p_request, u.id FROM unnest(v_ids) u(id) WHERE NOT u.id = ANY(v_before);
  END IF;
  INSERT INTO public.request_content_confirmations(transport_request_id, components, codes, previous_codes, reason, confirmed_by)
  VALUES (p_request, v_ids, v_codes, CASE WHEN v_changed THEN v_before_codes END, left(v_reason, 500), auth.uid());
  RETURN jsonb_build_object('success', true, 'content', public.request_content_state(p_request));
END $$;

-- Código que falta, registrado por Despacho desde la confirmación. Hereda cliente, sede y destino; nunca fija partida.
-- Garantía: se une al Error ya registrado que se indique o crea el siguiente correlativo.
CREATE OR REPLACE FUNCTION public.request_content_create(p_request uuid, p_type text, p_suffix text, p_error uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r record; m public.contracts%ROWTYPE; v_type text := upper(btrim(coalesce(p_type, ''))); v_suffix text := upper(btrim(coalesce(p_suffix, '')));
  v_id uuid; v_err uuid; v_err_code text; v_code text; v_lock text;
BEGIN
  IF NOT public.is_active_tms_user() OR NOT public.has_tms_permission('contenido-confirmar') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Sin permiso para registrar contenido');
  END IF;
  IF v_type NOT IN ('SUBCONTRATO', 'ERROR', 'GARANTIA') THEN RETURN jsonb_build_object('success', false, 'error', 'Elija subcontrato, error o garantía'); END IF;
  IF v_suffix !~ (CASE v_type WHEN 'SUBCONTRATO' THEN '^S[0-9]{1,6}$' WHEN 'ERROR' THEN '^E[0-9]{1,6}$' ELSE '^G[0-9]{1,6}$' END) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Código inválido. Ejemplo: ' || CASE v_type WHEN 'SUBCONTRATO' THEN 'S001' WHEN 'ERROR' THEN 'E001' ELSE 'G01' END);
  END IF;
  SELECT t.site_id, t.contract_id INTO r FROM public.transport_requests t WHERE t.id = p_request;
  IF NOT FOUND OR NOT public.can_access_site(r.site_id) THEN RETURN jsonb_build_object('success', false, 'error', 'Solicitud no encontrada'); END IF;
  v_lock := public.request_content_locked(p_request);
  IF v_lock IS NOT NULL THEN RETURN jsonb_build_object('success', false, 'error', v_lock); END IF;
  SELECT * INTO m FROM public.contracts WHERE id = r.contract_id FOR UPDATE;
  IF m.id IS NULL OR m.status IS DISTINCT FROM 'ACTIVO' OR m.parent_contract_id IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'La OT madre no está activa');
  END IF;
  v_code := m.code || '-' || v_suffix;
  -- 16369-G1 y 16369-G01 son el mismo documento del ERP
  IF EXISTS (SELECT 1 FROM public.contracts c WHERE c.code = v_code OR public.erp_doc_key(c.code::text) = public.erp_doc_key(v_code)) THEN
    RETURN jsonb_build_object('success', false, 'error', format('%s ya está registrado: márquelo en la lista', v_code));
  END IF;
  IF p_error IS NOT NULL AND (v_type <> 'GARANTIA' OR NOT EXISTS (SELECT 1 FROM public.contracts c WHERE c.id = p_error AND c.parent_contract_id = m.id
       AND c.type::text = 'ERROR' AND c.status = 'ACTIVO' AND c.garantia_id IS NULL)) THEN
    RETURN jsonb_build_object('success', false, 'error', 'El Error elegido no pertenece a esta OT o ya tiene garantía');
  END IF;
  INSERT INTO public.contracts(code, type, parent_contract_id, site_id, client_id, status, created_by,
    destination_address, destination_department, destination_province, destination_district)
  VALUES (v_code, v_type::public.contract_type, m.id, m.site_id, m.client_id, 'ACTIVO', auth.uid(),
    m.destination_address, m.destination_department, m.destination_province, m.destination_district) RETURNING id INTO v_id;
  IF v_type = 'GARANTIA' THEN
    DELETE FROM public.contract_budgets WHERE contract_id = v_id AND coalesce(allocated_pen, 0) = 0
      AND coalesce(reserved_pen, 0) = 0 AND coalesce(consumed_pen, 0) = 0;
    IF p_error IS NOT NULL THEN
      UPDATE public.contracts SET garantia_id = v_id WHERE id = p_error RETURNING id, code INTO v_err, v_err_code;
    ELSE
      v_err_code := public.contract_next_error_code(m.id);
      INSERT INTO public.contracts(code, type, parent_contract_id, site_id, client_id, status, created_by, garantia_id,
        destination_address, destination_department, destination_province, destination_district)
      VALUES (v_err_code, 'ERROR'::public.contract_type, m.id, m.site_id, m.client_id, 'ACTIVO', auth.uid(), v_id,
        m.destination_address, m.destination_department, m.destination_province, m.destination_district) RETURNING id INTO v_err;
    END IF;
  END IF;
  RETURN jsonb_build_object('success', true, 'id', v_id, 'code', v_code, 'error_id', v_err, 'error_code', v_err_code);
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('success', false, 'error', 'El código ya está registrado: márquelo en la lista');
END $$;

-- Bandeja de Despacho. PENDIENTES: exigen confirmación. ANTERIORES: abiertas de antes de la regla (opcional). CONFIRMADOS: últimos 30 días.
CREATE OR REPLACE FUNCTION public.request_content_board(p_scope text DEFAULT 'PENDIENTES') RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_rows jsonb;
BEGIN
  IF NOT public.request_content_can_read() THEN RETURN jsonb_build_object('success', false, 'error', 'Sin permiso para ver el contenido de los despachos'); END IF;
  WITH base AS (
    SELECT t.id, t.request_number, t.status, t.required_at, t.required_date, t.created_at, t.requester_name, t.delivery_address, t.delivery_district,
      t.client_id, t.contract_id, public.request_content_state(t.id) AS s
    FROM public.transport_requests t
    WHERE t.contract_id IS NOT NULL AND upper(coalesce(t.request_type, 'DESPACHO')) = 'DESPACHO' AND public.can_access_site(t.site_id)
      AND (NOT public.is_contract_administrator() OR public.has_assigned_request(t.id))
      AND CASE WHEN p_scope = 'CONFIRMADOS' THEN EXISTS (SELECT 1 FROM public.request_content_confirmations k WHERE k.transport_request_id = t.id AND k.confirmed_at > now() - interval '30 days')
          ELSE t.status IN ('PENDIENTE', 'PENDIENTE DE APROBACIÓN', 'OBSERVADA', 'APROBADA', 'APROBADO', 'REPROGRAMADA', 'ASIGNADA') END
  ), f AS (SELECT * FROM base WHERE s->>'state' = CASE p_scope WHEN 'CONFIRMADOS' THEN 'CONFIRMADO' WHEN 'ANTERIORES' THEN 'SIN_CONTROL' ELSE 'POR_CONFIRMAR' END
    AND (p_scope = 'CONFIRMADOS' OR public.request_content_locked(id) IS NULL))
  SELECT jsonb_agg(jsonb_build_object('id', f.id, 'request_number', f.request_number, 'status', f.status, 'required_at', f.required_at,
      'required_date', f.required_date, 'created_at', f.created_at, 'requester_name', f.requester_name, 'ot', c.code,
      'client', cl.business_name, 'delivery_address', f.delivery_address, 'delivery_district', f.delivery_district,
      'dispatch_number', d.dispatch_number, 'plate', d.vehicle_plate, 'departure', d.scheduled_departure,
      'wms', w.status, 'locked', public.request_content_locked(f.id), 'content', f.s)
      ORDER BY CASE WHEN p_scope = 'CONFIRMADOS' THEN NULL ELSE coalesce(d.scheduled_departure, f.required_at, f.required_date) END,
        (f.s->>'confirmed_at') DESC, f.request_number)
    INTO v_rows
  FROM f JOIN public.contracts c ON c.id = f.contract_id LEFT JOIN public.clients cl ON cl.id = coalesce(f.client_id, c.client_id)
  LEFT JOIN public.request_wms_status w ON w.transport_request_id = f.id
  LEFT JOIN LATERAL (SELECT x.dispatch_number, x.vehicle_plate, x.scheduled_departure FROM public.dispatch_requests dr JOIN public.dispatches x ON x.id = dr.dispatch_id
    WHERE dr.transport_request_id = f.id AND x.status <> 'CANCELADO' ORDER BY dr.created_at DESC LIMIT 1) d ON true;
  RETURN jsonb_build_object('success', true, 'can_confirm', public.has_tms_permission('contenido-confirmar'),
    'active', public.request_content_from() IS NOT NULL, 'from', public.request_content_from(), 'rows', coalesce(v_rows, '[]'::jsonb));
END $$;

-- Salida: mismas transiciones que la liberación del WMS (ruta y solicitud). Programar sigue libre.
CREATE OR REPLACE FUNCTION public.request_content_assert(p_requests uuid[]) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_msg text;
BEGIN
  IF public.request_content_from() IS NULL THEN RETURN; END IF;
  SELECT string_agg(s->>'request_number', ', ' ORDER BY s->>'request_number') INTO v_msg
    FROM (SELECT DISTINCT unnest(p_requests) AS id) x CROSS JOIN LATERAL public.request_content_state(x.id) s
   WHERE x.id IS NOT NULL AND s->>'state' = 'POR_CONFIRMAR';
  IF v_msg IS NOT NULL THEN
    RAISE EXCEPTION 'No puede salir: falta confirmar qué se despacha en %. Pida al Supervisor de Despacho que lo confirme en «Contenido por confirmar».', v_msg
      USING ERRCODE = 'P0001', HINT = 'request_content_check';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.request_content_departure_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'dispatches' THEN
    IF NEW.status IN ('EN_CURSO', 'EN RUTA', 'EN_RUTA', 'EN_TRANSITO') AND NEW.status IS DISTINCT FROM OLD.status AND OLD.status IN ('PROGRAMADO', 'EN_CURSO') THEN
      PERFORM public.request_content_assert(ARRAY(SELECT dr.transport_request_id FROM public.dispatch_requests dr WHERE dr.dispatch_id = NEW.id));
    END IF;
  ELSIF upper(coalesce(NEW.status, '')) IN ('EN TRANSITO', 'EN TRÁNSITO', 'EN_TRANSITO')
     AND upper(coalesce(OLD.status, '')) IN ('APROBADA', 'APROBADO', 'REPROGRAMADA', 'ASIGNADA') THEN
    PERFORM public.request_content_assert(ARRAY[NEW.id]);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS request_content_departure_guard ON public.dispatches;
CREATE TRIGGER request_content_departure_guard BEFORE UPDATE OF status ON public.dispatches FOR EACH ROW EXECUTE FUNCTION public.request_content_departure_guard();
DROP TRIGGER IF EXISTS request_content_request_guard ON public.transport_requests;
CREATE TRIGGER request_content_request_guard BEFORE UPDATE OF status ON public.transport_requests FOR EACH ROW EXECUTE FUNCTION public.request_content_departure_guard();

-- Aviso en la campana a quien confirma (sin correo).
INSERT INTO public.notif_reglas(evento, categoria, descripcion, severidad, permisos, al_solicitante, activo, updated_at)
VALUES ('CONTENIDO_POR_CONFIRMAR', 'TRANSPORTE', 'Solicitud con contenido por confirmar (qué se despacha de la OT)', 'warn', ARRAY['contenido-confirmar'], false, true, now())
ON CONFLICT (evento) DO NOTHING;
CREATE OR REPLACE FUNCTION public.request_content_notify() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF upper(coalesce(NEW.request_type, 'DESPACHO')) = 'DESPACHO' AND NEW.contract_id IS NOT NULL AND NEW.created_at >= public.request_content_from() THEN
    PERFORM public.notif_emit('CONTENIDO_POR_CONFIRMAR', 'contenido-' || NEW.id, format('Confirme qué se despacha en %s', NEW.request_number),
      concat_ws(' · ', 'OT ' || (SELECT c.code FROM public.contracts c WHERE c.id = NEW.contract_id), 'Atención ' || to_char(NEW.required_date AT TIME ZONE 'UTC', 'DD/MM/YYYY')),
      '/despacho/contenido', NULL);
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS request_content_notify ON public.transport_requests;
CREATE TRIGGER request_content_notify AFTER INSERT ON public.transport_requests FOR EACH ROW EXECUTE FUNCTION public.request_content_notify();

-- Permiso nuevo para los dos roles (el Administrador ya lo tiene todo). El Supervisor de Transporte no lo recibe.
UPDATE public.roles SET permissions = permissions || '["contenido-confirmar"]'::jsonb
 WHERE name IN ('Supervisor de Despacho', 'Jefe de Distribución') AND jsonb_typeof(permissions) = 'array' AND NOT permissions ? 'contenido-confirmar';

-- Clientes: el enlace externo no nombra errores ni garantías (sí los subcontratos). El TMS recibe además el contenido.
CREATE OR REPLACE FUNCTION public.tracking_hide_internal_components(p_rows jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT coalesce(jsonb_agg(CASE WHEN jsonb_typeof(r->'components') = 'array' THEN r || jsonb_build_object('components',
    coalesce((SELECT jsonb_agg(c ORDER BY n) FROM jsonb_array_elements(r->'components') WITH ORDINALITY q(c, n)
      WHERE coalesce(c->>'type', '') NOT IN ('ERROR', 'GARANTIA') AND coalesce(c->>'code', '') !~* '-[EG][0-9]+$'), '[]'::jsonb)) ELSE r END ORDER BY o), '[]'::jsonb)
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_rows) = 'array' THEN p_rows ELSE '[]'::jsonb END) WITH ORDINALITY x(r, o)
$$;

DO $patch$
DECLARE v text; n text; f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ('public.get_transport_request_component_options(uuid,uuid)', 'c.type IN (''SUBCONTRATO'',''ERROR'')', 'c.type IN (''SUBCONTRATO'',''ERROR'',''GARANTIA'')'),
    ('public.save_transport_request_before_owner_guard(uuid,jsonb,jsonb)', 'v_component.type IN (''SUBCONTRATO'',''ERROR'')', 'v_component.type IN (''SUBCONTRATO'',''ERROR'',''GARANTIA'')'),
    ('public.trip_stop_info(uuid)', '''reference'',NULLIF(', '''content'',public.request_content_label(t.id),''reference'',NULLIF('),
    ('public.get_public_tracking_portal_view(uuid,text,uuid,date,date)', ' PERFORM public.tracking_presence_touch(v.id);',
      ' IF v.profile_id IS NULL THEN v_r:=v_r||jsonb_build_object(''requests'',public.tracking_hide_internal_components(v_r->''requests''),''rows'',public.tracking_hide_internal_components(v_r->''rows'')); END IF;'
      || E'\n PERFORM public.tracking_presence_touch(v.id);'),
    ('public.get_internal_tracking_view(uuid,date,date,uuid)', ' RETURN v_r||jsonb_build_object(''internal'',true,',
      E' v_r:=v_r||jsonb_build_object(''content'',COALESCE((SELECT jsonb_object_agg(x.id,public.request_content_state(x.id)) FROM (\n'
      || E'  SELECT (e->>''id'')::uuid AS id FROM jsonb_array_elements(COALESCE(v_r->''requests'',''[]''::jsonb)) e UNION SELECT (e->>''request_id'')::uuid FROM jsonb_array_elements(COALESCE(v_r->''rows'',''[]''::jsonb)) e) x WHERE x.id IS NOT NULL),''{}''::jsonb));\n'
      || ' RETURN v_r||jsonb_build_object(''internal'',true,')
  ) z(fn, old, new) LOOP
    v := pg_get_functiondef(f.fn::regprocedure);
    IF position(f.new IN v) > 0 THEN CONTINUE; END IF;
    n := replace(v, f.old, f.new);
    IF n = v THEN RAISE EXCEPTION 'No se encontró el texto a cambiar en %', f.fn; END IF;
    EXECUTE n;
  END LOOP;
END $patch$;

REVOKE ALL ON FUNCTION public.request_content_from(), public.request_content_state(uuid), public.request_content_label(uuid), public.request_content_can_read(),
  public.request_content_locked(uuid), public.request_content_assert(uuid[]), public.request_content_departure_guard(), public.request_content_notify(),
  public.tracking_hide_internal_components(jsonb), public.request_content_states(uuid[]), public.request_content_options(uuid),
  public.confirm_request_content(uuid, uuid[], text), public.request_content_create(uuid, text, text, uuid), public.request_content_board(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.request_content_states(uuid[]), public.request_content_options(uuid), public.confirm_request_content(uuid, uuid[], text),
  public.request_content_create(uuid, text, text, uuid), public.request_content_board(text) TO authenticated;
