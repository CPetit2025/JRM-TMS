-- Parche on-prem: «Agregar servicio a la ruta» explica antes de confirmar por qué no se puede y cómo corregirlo.
--  A1 active_route_service_check(dispatch, request): observaciones de la solicitud elegida (bloquean o solo avisan), la
--     tarifa sugerida del adicional (lo que suma a la ruta según el Tarifario de Transporte) y el saldo de la partida.
--  A2 Mensajes concretos en add_active_route_service (OT sin partida, saldo insuficiente con montos).
--  A3 Flete del adicional distinto de la tarifa: se registra el motivo y se avisa al Jefe de Distribución y al
--     administrador del sistema (igual que en Armar ruta). Idempotente.
BEGIN;

-- Tarifa que suma una solicitud a una ruta: cotización con ella menos sin ella (misma placa, transportista y día).
-- Null si la ruta no se rige por el tarifario o la solicitud no lleva flete.
CREATE OR REPLACE FUNCTION public.route_addition_tariff(p_dispatch uuid, p_request uuid)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d record; t record; v_carrier uuid; v_ids uuid[]; q_prev jsonb; q_all jsonb; v_day date; v_missing text;
BEGIN
  SELECT x.id, x.vehicle_plate, COALESCE(x.modalidad, 'PROPIA') modalidad, x.carrier_id, x.scheduled_departure INTO d FROM public.dispatches x WHERE x.id = p_dispatch;
  SELECT r.id, r.contract_id, r.request_type, r.attention_mode, r.pickup_district, r.delivery_district INTO t FROM public.transport_requests r WHERE r.id = p_request;
  IF d.id IS NULL OR t.id IS NULL OR COALESCE(t.attention_mode, '') = 'RECOJO_CLIENTE' THEN RETURN NULL; END IF;
  IF d.modalidad = 'TERCERO' THEN
    IF NOT EXISTS (SELECT 1 FROM public.carriers c WHERE c.id = d.carrier_id AND c.uses_freight_tariff) THEN RETURN NULL; END IF;
    v_carrier := d.carrier_id;
  ELSIF COALESCE(d.vehicle_plate, 'EXTERNO') = 'EXTERNO' OR t.contract_id IS NULL OR COALESCE(t.request_type, '') = 'RECOJO' THEN
    RETURN NULL;
  END IF;
  SELECT array_agg(x.transport_request_id ORDER BY x.sequence_order) INTO v_ids FROM public.dispatch_requests x
   WHERE x.dispatch_id = p_dispatch AND NOT public.delivery_rejected(x.dispatch_id, x.transport_request_id);
  v_day := (d.scheduled_departure AT TIME ZONE 'America/Lima')::date;
  q_prev := CASE WHEN v_ids IS NULL THEN NULL ELSE public.route_tariff_quote(v_ids, upper(btrim(d.vehicle_plate)), v_carrier, v_day) END;
  q_all := public.route_tariff_quote(COALESCE(v_ids, '{}') || p_request, upper(btrim(d.vehicle_plate)), v_carrier, v_day);
  SELECT string_agg(value, '; ') INTO v_missing FROM jsonb_array_elements_text(COALESCE(q_all->'missing', '[]'::jsonb)) value
   WHERE value NOT IN (SELECT jsonb_array_elements_text(COALESCE(q_prev->'missing', '[]'::jsonb)));
  RETURN jsonb_build_object('plate', upper(btrim(d.vehicle_plate)),
    'district', public.request_tariff_district(t.request_type, t.pickup_district, t.delivery_district),
    'tariff', CASE WHEN v_missing IS NULL THEN GREATEST(round(COALESCE((q_all->>'freight_total')::numeric, 0) - COALESCE((q_prev->>'freight_total')::numeric, 0), 2), 0) END,
    'missing', v_missing);
EXCEPTION WHEN others THEN RETURN jsonb_build_object('tariff', NULL, 'missing', 'No se pudo consultar el tarifario: ' || SQLERRM);
END $function$;

-- Observaciones de la solicitud antes de agregarla (level: error = no deja confirmar; aviso = deja confirmar)
CREATE OR REPLACE FUNCTION public.active_route_service_check(p_dispatch uuid, p_request uuid)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d public.dispatches%ROWTYPE; t public.transport_requests%ROWTYPE; c jsonb := '[]'::jsonb; v_day date; v_req date;
  v_owner uuid; b public.contract_budgets%ROWTYPE; v_code text; v_party text; v_needs boolean; v_tar jsonb;
BEGIN
  SELECT * INTO d FROM public.dispatches WHERE id = p_dispatch;
  IF NOT public.is_active_tms_user() OR d.id IS NULL OR NOT public.can_access_site(d.site_id) OR NOT public.has_tms_permission('despacho') THEN
    RAISE EXCEPTION 'Sin permiso para revisar esta ruta'; END IF;
  SELECT * INTO t FROM public.transport_requests WHERE id = p_request;
  IF t.id IS NULL THEN RETURN jsonb_build_object('checks', jsonb_build_array(jsonb_build_object('level', 'error', 'message', 'La solicitud no existe.'))); END IF;
  v_code := (SELECT code FROM public.contracts WHERE id = t.contract_id);

  IF t.status NOT IN ('APROBADA', 'REPROGRAMADA') OR t.approved_at IS NULL THEN
    c := c || jsonb_build_object('level', 'error', 'message', 'La solicitud ' || t.request_number || ' está ' || lower(t.status)
      || '. Solo se agregan solicitudes aprobadas o reprogramadas que no estén en otra ruta.');
  END IF;
  v_party := public.request_party_missing(p_request);
  IF v_party IS NOT NULL THEN
    c := c || jsonb_build_object('level', 'error', 'message', 'Falta vincular el ' || v_party || ' de la solicitud ' || t.request_number
      || '. Corríjalo en Solicitudes de transporte y vuelva a abrir esta ventana.');
  END IF;
  v_day := public.dispatch_operating_day(to_jsonb(d));
  v_req := COALESCE((NULLIF(to_jsonb(t)->>'required_at', '')::timestamptz AT TIME ZONE 'America/Lima')::date, NULLIF(to_jsonb(t)->>'required_date', '')::date);
  IF v_req IS DISTINCT FROM v_day THEN
    c := c || jsonb_build_object('level', 'error', 'message', 'La solicitud es para el ' || COALESCE(to_char(v_req, 'DD/MM/YYYY'), 'día sin definir')
      || ' y la ruta ' || d.dispatch_number || ' es del ' || to_char(v_day, 'DD/MM/YYYY')
      || '. Reprograme la solicitud para el día de la ruta o agréguela a una ruta de su día.');
  END IF;
  IF d.contract_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.dispatch_request_freight WHERE dispatch_id = p_dispatch) THEN
    c := c || jsonb_build_object('level', 'error', 'message', 'La reserva de flete de la ruta ' || d.dispatch_number
      || ' requiere conciliación en Control presupuestal antes de ampliarla.');
  END IF;

  -- Partida: un servicio de OT lleva flete (salvo recojo con flota propia)
  v_needs := t.contract_id IS NOT NULL AND NOT (COALESCE(d.modalidad, 'PROPIA') = 'PROPIA' AND d.carrier_id IS NULL AND t.request_type = 'RECOJO');
  v_owner := public.contract_budget_owner(t.contract_id);
  IF v_needs AND v_owner IS NULL AND NOT public.is_reference_transport(t) THEN
    c := c || jsonb_build_object('level', 'error', 'message', 'La OT ' || COALESCE(v_code, '') || ' no tiene partida de transporte asignada. '
      || 'Pida a Control presupuestal que la asigne (Control presupuestal → OT ' || COALESCE(v_code, '') || ') y vuelva a abrir esta ventana.');
  END IF;
  IF v_owner IS NOT NULL THEN SELECT * INTO b FROM public.contract_budgets WHERE contract_id = v_owner AND concept = 'PARTIDA_TRANSPORTE'; END IF;

  v_tar := public.route_addition_tariff(p_dispatch, p_request);
  IF v_tar IS NOT NULL AND v_tar->>'missing' IS NOT NULL THEN
    c := c || jsonb_build_object('level', 'aviso', 'message', v_tar->>'missing'
      || '. Puede indicar el flete con motivo; se avisará al Jefe de Distribución y al administrador del sistema.');
  END IF;

  RETURN jsonb_build_object('checks', c, 'ot', v_code, 'needs_cost', v_needs,
    'tariff', v_tar->'tariff', 'tariff_district', v_tar->>'district', 'plate', v_tar->>'plate',
    'budget_balance', CASE WHEN v_owner IS NOT NULL THEN b.balance_pen END,
    'reference_approved', CASE WHEN v_owner IS NULL AND public.is_reference_transport(t) THEN t.operational_approved_pen - COALESCE(t.unloading_estimate_pen, 0) END);
END $function$;

-- Aviso a los jefes cuando un flete se registra distinto del tarifario
CREATE OR REPLACE FUNCTION public.notify_freight_exception(p_dispatch uuid, p_what text, p_freight numeric, p_tariff numeric, p_reason text)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_num text; v_plate text; v_who text;
BEGIN
  SELECT dispatch_number, vehicle_plate INTO v_num, v_plate FROM public.dispatches WHERE id = p_dispatch;
  SELECT NULLIF(btrim(concat_ws(' ', first_name, last_name)), '') INTO v_who FROM public.profiles WHERE id = auth.uid();
  INSERT INTO public.notifications(evento, categoria, severidad, titulo, cuerpo, link, permisos, target_user, dedupe_key)
  SELECT 'FLETE_EXCEPCION_TARIFARIO', 'TRANSPORTE', 'warning',
    'Ruta ' || COALESCE(v_num, '') || ': ' || p_what || ' fuera del tarifario',
    COALESCE(v_who, 'Un usuario') || ' registró ' || COALESCE(v_plate, '') || ' con flete S/ ' || to_char(p_freight, 'FM999G999G990D00')
      || ' (tarifario: ' || CASE WHEN p_tariff > 0 THEN 'S/ ' || to_char(p_tariff, 'FM999G999G990D00') ELSE 'sin tarifa' END
      || '). Motivo: ' || COALESCE(p_reason, '') || '. Solo aviso: si no procede, corrija o anule en Programación y Ruteo.',
    '/despacho', '{}', x.id, 'flete-excepcion:' || p_dispatch || ':' || p_what || ':' || x.id || ':' || extract(epoch FROM clock_timestamp())::bigint
  FROM (SELECT p.id FROM public.profiles p JOIN public.roles r ON r.id = p.role_id WHERE p.is_active AND r.name = 'Jefe de Distribución'
        UNION SELECT p.id FROM public.profiles p JOIN auth.users u ON u.id = p.id WHERE p.is_active AND lower(u.email) = 'cpetit@jrmsac.com.pe') x
  WHERE x.id IS DISTINCT FROM auth.uid();
END $function$;

-- A2/A3: la función original pasa a ser la base; la pública revisa la tarifa y avisa
DO $$ BEGIN
 IF to_regprocedure('public.add_active_route_service_base(uuid,uuid,uuid,text,uuid,numeric,numeric,numeric,numeric,timestamptz,text)') IS NULL THEN
  ALTER FUNCTION public.add_active_route_service(uuid,uuid,uuid,text,uuid,numeric,numeric,numeric,numeric,timestamptz,text) RENAME TO add_active_route_service_base;
 END IF;
END $$;

DO $$ DECLARE sig regprocedure := 'public.add_active_route_service_base(uuid,uuid,uuid,text,uuid,numeric,numeric,numeric,numeric,timestamptz,text)'::regprocedure; def text;
BEGIN
 def := pg_get_functiondef(sig);
 def := replace(def, $o$RAISE EXCEPTION 'El adicional requiere una OC, OS o RQ aprobada y saldo autorizado';$o$,
  $n$RAISE EXCEPTION '%', CASE WHEN owner IS NULL AND NOT public.is_reference_transport(t)
    THEN 'La OT ' || COALESCE((SELECT code FROM public.contracts WHERE id = t.contract_id), '') || ' no tiene partida de transporte asignada. Pida a Control presupuestal que la asigne y vuelva a intentarlo.'
    ELSE 'El flete S/ ' || to_char(p_freight, 'FM999G999G990D00') || ' supera lo aprobado en la OC, OS o RQ (S/ ' || to_char(COALESCE(t.operational_approved_pen, 0) - COALESCE(t.unloading_estimate_pen, 0), 'FM999G999G990D00') || '). Amplíe la aprobación o ajuste el flete.' END;$n$);
 def := replace(def, $o$RAISE EXCEPTION 'Saldo operativo insuficiente. Supera el margen operativo de la partida de la partida';$o$,
  $n$RAISE EXCEPTION 'Saldo insuficiente en la partida de la OT %: disponible S/ %, flete S/ %. Pida a Control presupuestal ampliar la partida o ajuste el flete.', COALESCE((SELECT code FROM public.contracts WHERE id = owner), ''), to_char(b.balance_pen, 'FM999G999G990D00'), to_char(p_freight, 'FM999G999G990D00');$n$);
 EXECUTE def;
END $$;

CREATE OR REPLACE FUNCTION public.add_active_route_service(p_dispatch uuid, p_request uuid, p_before uuid, p_revision text, p_operation uuid, p_freight numeric, p_extra_km numeric, p_cargo_kg numeric, p_available_kg numeric, p_expected_at timestamp with time zone, p_reason text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_tar jsonb; v_tariff numeric; v_done boolean; r jsonb;
BEGIN
  v_done := EXISTS (SELECT 1 FROM public.dispatch_service_additions WHERE operation_id = p_operation);
  IF NOT v_done THEN v_tar := public.route_addition_tariff(p_dispatch, p_request); END IF;
  r := public.add_active_route_service_base(p_dispatch, p_request, p_before, p_revision, p_operation, p_freight, p_extra_km, p_cargo_kg, p_available_kg, p_expected_at, p_reason);
  IF NOT v_done AND v_tar IS NOT NULL THEN
    v_tariff := NULLIF(v_tar->>'tariff', '')::numeric;
    IF v_tariff IS NULL OR round(COALESCE(p_freight, 0), 2) <> v_tariff THEN
      PERFORM public.notify_freight_exception(p_dispatch, 'servicio adicional', round(COALESCE(p_freight, 0), 2), COALESCE(v_tariff, 0), p_reason);
      INSERT INTO public.dispatch_events(dispatch_id, event_type, description, created_by, payload)
      VALUES (p_dispatch, 'FLETE_EXCEPCION_TARIFARIO', 'Servicio adicional con flete S/ ' || to_char(COALESCE(p_freight, 0), 'FM999G999G990D00')
        || ' distinto del tarifario (' || CASE WHEN v_tariff > 0 THEN 'S/ ' || to_char(v_tariff, 'FM999G999G990D00') ELSE 'sin tarifa' END || '). Motivo: ' || COALESCE(p_reason, ''),
        auth.uid()::text, jsonb_build_object('request_id', p_request, 'tariff_pen', v_tariff, 'freight_pen', p_freight, 'missing', v_tar->'missing'));
    END IF;
  END IF;
  RETURN r;
END $function$;

DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['public.route_addition_tariff(uuid,uuid)', 'public.active_route_service_check(uuid,uuid)',
   'public.notify_freight_exception(uuid,text,numeric,numeric,text)',
   'public.add_active_route_service_base(uuid,uuid,uuid,text,uuid,numeric,numeric,numeric,numeric,timestamptz,text)',
   'public.add_active_route_service(uuid,uuid,uuid,text,uuid,numeric,numeric,numeric,numeric,timestamptz,text)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
 END LOOP;
 REVOKE ALL ON FUNCTION public.route_addition_tariff(uuid,uuid) FROM authenticated;
 REVOKE ALL ON FUNCTION public.notify_freight_exception(uuid,text,numeric,numeric,text) FROM authenticated;
 REVOKE ALL ON FUNCTION public.add_active_route_service_base(uuid,uuid,uuid,text,uuid,numeric,numeric,numeric,numeric,timestamptz,text) FROM authenticated;
 GRANT EXECUTE ON FUNCTION public.active_route_service_check(uuid,uuid) TO authenticated, service_role;
 GRANT EXECUTE ON FUNCTION public.add_active_route_service(uuid,uuid,uuid,text,uuid,numeric,numeric,numeric,numeric,timestamptz,text) TO authenticated, service_role;
END $$;

COMMIT;
NOTIFY pgrst, 'reload schema';
