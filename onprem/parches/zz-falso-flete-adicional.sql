-- Falso flete como costo adicional (on-prem). Idempotente. Va al final (zz-): ajusta funciones que definen otros parches.
-- Regla confirmada por el usuario el 22-dic-2026:
--  · Es un costo que se SUMA al servicio ya ejecutado; también aplica a servicios planificados que se suspendieron.
--  · Nunca se aplica solo: alguien decide registrarlo, con importe, causa y motivo. Siempre lo aprueba Cierre económico.
--  · Se retira la rebaja automática del flete al 50 % por rechazo del cliente (cierre-ruta-falso-flete.sql, R9).
--  · Se imputa a la partida de transporte de la OT recién al aprobarse; sin OT queda en su OC/OS/RQ y no consume el
--    importe aprobado para el flete (si no, una reprogramación quedaría bloqueada).
-- Se guarda como un costo más de la ruta (transport_unloading_costs, concepto FALSO_FLETE).
BEGIN;

ALTER TABLE public.transport_unloading_costs ADD COLUMN IF NOT EXISTS false_freight_cause text;
ALTER TABLE public.transport_unloading_costs ADD COLUMN IF NOT EXISTS support_document text;
ALTER TABLE public.transport_unloading_costs DROP CONSTRAINT IF EXISTS transport_unloading_costs_concept_check;
ALTER TABLE public.transport_unloading_costs ADD CONSTRAINT transport_unloading_costs_concept_check
 CHECK (concept IN ('MONTACARGAS','GRUA','ESTIBA','OTROS','FALSO_FLETE'));
ALTER TABLE public.transport_unloading_costs DROP CONSTRAINT IF EXISTS transport_unloading_costs_false_freight_check;
ALTER TABLE public.transport_unloading_costs ADD CONSTRAINT transport_unloading_costs_false_freight_check
 CHECK ((concept = 'FALSO_FLETE') = (false_freight_cause IS NOT NULL));
ALTER TABLE public.economic_closure_events DROP CONSTRAINT IF EXISTS economic_closure_events_action_check;
ALTER TABLE public.economic_closure_events ADD CONSTRAINT economic_closure_events_action_check
 CHECK (action IN ('ENVIAR','APROBAR','OBSERVAR','REABRIR','NOTA','AGREGAR','AUTOMATICO','CONFORME','ANULAR'));

-- ── Etiquetas ──────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.unloading_concept_label(p_concept text)
 RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE p_concept WHEN 'MONTACARGAS' THEN 'Montacargas' WHEN 'GRUA' THEN 'Grúa' WHEN 'ESTIBA' THEN 'Estiba' WHEN 'FALSO_FLETE' THEN 'Falso flete' ELSE 'Otros' END;
$function$;
CREATE OR REPLACE FUNCTION public.unloading_service_type(p_concept text)
 RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE p_concept WHEN 'MONTACARGAS' THEN 'MONTACARGA' WHEN 'GRUA' THEN 'GRUA' WHEN 'ESTIBA' THEN 'ESTIBA' WHEN 'FALSO_FLETE' THEN 'FALSO_FLETE' ELSE 'OTROS' END;
$function$;
CREATE OR REPLACE FUNCTION public.false_freight_cause_label(p_cause text)
 RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE p_cause WHEN 'CLIENTE_NO_RECIBE' THEN 'El cliente no recibió' WHEN 'CLIENTE_SUSPENDE' THEN 'El cliente suspendió o reprogramó'
   WHEN 'SEGUNDA_VISITA' THEN 'Segunda visita o viaje adicional' WHEN 'CARGA_NO_LISTA' THEN 'Carga no lista (almacén o producción)'
   WHEN 'DOCUMENTOS' THEN 'Falta o error en documentos' WHEN 'SUSPENSION_JRM' THEN 'Suspensión interna de JRM' WHEN 'OTRO' THEN 'Otra causa' END;
$function$;

-- ── Solicitudes de una ruta ────────────────────────────────────────────────────────────────
-- Al cancelar se borran las paradas: se suman las que llevan falso flete y, con p_todas, las que constan en el historial.
CREATE OR REPLACE FUNCTION public.economic_route_requests(p_dispatch_id uuid, p_todas boolean DEFAULT false)
 RETURNS TABLE(dispatch_id uuid, transport_request_id uuid)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT p_dispatch_id, q.id FROM (
  SELECT r.transport_request_id AS id FROM public.dispatch_requests r WHERE r.dispatch_id = p_dispatch_id
  UNION SELECT u.transport_request_id FROM public.transport_unloading_costs u
   WHERE u.dispatch_id = p_dispatch_id AND u.concept = 'FALSO_FLETE' AND u.status <> 'ANULADO'
  UNION SELECT t.id FROM public.dispatch_events e
   CROSS JOIN LATERAL regexp_matches(e.description, 'RT-[0-9]+', 'g') m JOIN public.transport_requests t ON t.request_number = m[1]
   WHERE p_todas AND e.dispatch_id = p_dispatch_id AND e.event_type IN ('SOLICITUD_RETIRADA','CANCELACION')) q
$function$;

-- ── Registrar ──────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.false_freight_add(p_dispatch_id uuid, p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d record; t record; v_amount numeric; v_cause text; v_reason text; v_doc text; v_supplier uuid; v_name text; v_id uuid; v_from text; v_to text; v_waiting boolean;
BEGIN
 IF NOT public.is_active_tms_user() OR NOT (public.has_tms_permission('despacho') OR public.has_tms_permission('cierre-economico')) THEN RAISE EXCEPTION 'Sin permiso para registrar un falso flete'; END IF;
 SELECT x.id, x.status, x.site_id, x.modalidad, x.carrier_id INTO d FROM public.dispatches x WHERE x.id = p_dispatch_id FOR UPDATE;
 IF NOT FOUND OR (d.site_id IS NOT NULL AND NOT public.can_access_site(d.site_id)) THEN RAISE EXCEPTION 'Despacho inexistente'; END IF;
 IF d.status IN ('PROGRAMADO','EN_CURSO','EN RUTA','ESPERANDO_AUTORIZACION') THEN
  RAISE EXCEPTION 'El falso flete se registra cuando el servicio terminó o se suspendió: la ruta sigue abierta'; END IF;
 IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN RAISE EXCEPTION 'Datos del falso flete inválidos'; END IF;
 SELECT tr.id, tr.contract_id, tr.request_number INTO t FROM public.transport_requests tr
 WHERE tr.id = NULLIF(p->>'request_id','')::uuid AND public.can_access_site(tr.site_id)
   AND tr.id IN (SELECT q.transport_request_id FROM public.economic_route_requests(p_dispatch_id, true) q);
 IF NOT FOUND THEN RAISE EXCEPTION 'Elija la solicitud de esta ruta que genera el falso flete'; END IF;
 v_amount := NULLIF(p->>'amount','')::numeric;
 IF v_amount IS NULL OR v_amount <= 0 OR v_amount > 1000000 OR v_amount <> round(v_amount, 2) THEN RAISE EXCEPTION 'Indique el importe del falso flete (mayor a 0, dos decimales)'; END IF;
 v_cause := upper(btrim(COALESCE(p->>'cause','')));
 IF public.false_freight_cause_label(v_cause) IS NULL THEN RAISE EXCEPTION 'Elija la causa del falso flete'; END IF;
 v_reason := btrim(COALESCE(p->>'reason',''));
 IF length(v_reason) NOT BETWEEN 10 AND 500 THEN RAISE EXCEPTION 'Explique el motivo del falso flete (10 a 500 caracteres)'; END IF;
 v_doc := NULLIF(btrim(COALESCE(p->>'document','')), '');
 IF length(COALESCE(v_doc,'')) > 100 THEN RAISE EXCEPTION 'El documento de sustento es demasiado largo (máximo 100 caracteres)'; END IF;
 IF EXISTS (SELECT 1 FROM public.transport_unloading_costs u WHERE u.dispatch_id = p_dispatch_id AND u.transport_request_id = t.id AND u.concept = 'FALSO_FLETE'
   AND u.status = 'PLANIFICADO' AND u.final_pen = v_amount AND u.false_freight_cause = v_cause) THEN
  RAISE EXCEPTION 'La solicitud % ya tiene ese falso flete registrado y sin aprobar en esta ruta', t.request_number; END IF;
 IF d.modalidad = 'TERCERO' THEN
  SELECT c.supplier_id, COALESCE(s.business_name, c.business_name) INTO v_supplier, v_name FROM public.carriers c LEFT JOIN public.suppliers s ON s.id = c.supplier_id WHERE c.id = d.carrier_id;
  v_name := COALESCE(v_name, 'Transportista tercero');
 ELSE v_name := 'JRM (flota propia)'; END IF;

 INSERT INTO public.economic_closures(dispatch_id) VALUES (p_dispatch_id) ON CONFLICT (dispatch_id) DO NOTHING;
 SELECT status INTO v_from FROM public.economic_closures WHERE dispatch_id = p_dispatch_id FOR UPDATE;
 -- Con otros costos sin validar no se envía aún: lo envía «Conforme» junto con ellos (siempre queda por aprobar)
 v_waiting := EXISTS (SELECT 1 FROM jsonb_array_elements(public.economic_route_items(p_dispatch_id)) i WHERE i->>'status' = 'POR_VALIDAR');
 PERFORM set_config('tms.cost_reason', v_reason, true);
 INSERT INTO public.transport_unloading_costs(transport_request_id, dispatch_id, contract_id, concept, description, estimated_pen, planned_pen, status, origin,
  supplier_id, provider_name, created_by, planned_by, planned_at, final_extras_pen, final_pen, final_reason, final_validated_by, final_validated_at,
  econ_status, false_freight_cause, support_document)
 VALUES (t.id, p_dispatch_id, t.contract_id, 'FALSO_FLETE', public.false_freight_cause_label(v_cause), 0, 0, 'PLANIFICADO', 'CIERRE',
  v_supplier, v_name, auth.uid(), auth.uid(), now(), 0, v_amount, v_reason, auth.uid(), now(),
  CASE WHEN NOT v_waiting THEN 'EN_REVISION' END, v_cause, v_doc)
 RETURNING id INTO v_id;
 PERFORM set_config('tms.cost_reason', '', true);
 INSERT INTO public.service_cost_events(unloading_cost_id, transport_request_id, dispatch_id, contract_id, concept, stage, old_amount, new_amount, old_status, new_status, detail, reason, created_by)
 VALUES (v_id, t.id, p_dispatch_id, t.contract_id, 'FALSO_FLETE', 'FINAL', NULL, v_amount, 'PLANIFICADO', 'PLANIFICADO',
  jsonb_build_object('validated', true, 'origin', 'CIERRE', 'cause', v_cause, 'document', v_doc, 'route_status', d.status), v_reason, auth.uid());
 v_to := public.economic_route_sync(p_dispatch_id, CASE WHEN v_waiting THEN 'AGREGAR' ELSE 'ENVIAR' END, NULL);
 INSERT INTO public.economic_closure_events(dispatch_id, action, from_status, to_status, reason, detail, created_by)
 VALUES (p_dispatch_id, 'AGREGAR', v_from, v_to, v_reason, jsonb_build_object('unloading_cost_id', v_id, 'concept', 'FALSO_FLETE', 'final_pen', v_amount,
  'cause', v_cause, 'supplier', v_name, 'request_number', t.request_number), auth.uid());
 RETURN jsonb_build_object('success', true, 'id', v_id, 'status', v_to, 'request_number', t.request_number);
EXCEPTION WHEN raise_exception THEN
 RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END $function$;

-- ── Anular (no correspondía) ───────────────────────────────────────────────────────────────
-- Sin aprobar: Despacho o Cierre económico. Aprobado: hay que reabrirlo antes; se devuelve lo consumido a la partida.
CREATE OR REPLACE FUNCTION public.false_freight_void(p_id uuid, p_reason text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE l public.transport_unloading_costs%ROWTYPE; v_did uuid; v_from text; v_to text; v_reason text := btrim(COALESCE(p_reason,''));
BEGIN
 IF NOT public.is_active_tms_user() OR NOT (public.has_tms_permission('despacho') OR public.has_tms_permission('cierre-economico')) THEN RAISE EXCEPTION 'Sin permiso para anular un falso flete'; END IF;
 SELECT dispatch_id INTO v_did FROM public.transport_unloading_costs WHERE id = p_id AND concept = 'FALSO_FLETE';
 PERFORM 1 FROM public.dispatches x WHERE x.id = v_did AND (x.site_id IS NULL OR public.can_access_site(x.site_id)) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Falso flete inexistente'; END IF;
 SELECT * INTO l FROM public.transport_unloading_costs WHERE id = p_id FOR UPDATE;
 IF l.status = 'ANULADO' THEN RAISE EXCEPTION 'El falso flete ya está anulado'; END IF;
 IF l.econ_status = 'APROBADO' THEN RAISE EXCEPTION 'El falso flete está aprobado: Cierre económico debe reabrirlo antes de anularlo'; END IF;
 IF l.status = 'CONSUMIDO' AND NOT public.has_tms_permission('cierre-economico') THEN RAISE EXCEPTION 'Solo Cierre económico anula un falso flete que ya fue aprobado'; END IF;
 IF length(v_reason) NOT BETWEEN 10 AND 500 THEN RAISE EXCEPTION 'Indique el motivo de la anulación (10 a 500 caracteres)'; END IF;
 INSERT INTO public.economic_closures(dispatch_id) VALUES (v_did) ON CONFLICT (dispatch_id) DO NOTHING;
 SELECT status INTO v_from FROM public.economic_closures WHERE dispatch_id = v_did FOR UPDATE;
 IF l.status = 'CONSUMIDO' AND l.contract_id IS NOT NULL THEN
  UPDATE public.contract_budgets SET consumed_pen = GREATEST(consumed_pen - COALESCE(l.actual_pen, 0), 0), updated_at = now()
  WHERE contract_id = l.contract_id AND concept = 'PARTIDA_TRANSPORTE';
  UPDATE public.contract_services SET status = 'ANULADO' WHERE id = l.contract_service_id;
 END IF;
 PERFORM set_config('tms.economic_apply', 'on', true);
 UPDATE public.transport_unloading_costs SET status = 'ANULADO', econ_status = NULL, void_reason = v_reason WHERE id = p_id;
 PERFORM set_config('tms.economic_apply', '', true);
 IF jsonb_array_length(public.economic_route_items(v_did)) = 0 THEN
  v_to := 'NO_APLICA';
  UPDATE public.economic_closures SET status = v_to, closed_at = now(), closed_by = NULL, observation = 'Falso flete anulado: la ruta no tiene costos', updated_at = now() WHERE dispatch_id = v_did;
 ELSE v_to := public.economic_route_sync(v_did, 'ANULAR', NULL); END IF;
 INSERT INTO public.economic_closure_events(dispatch_id, action, from_status, to_status, reason, detail, created_by)
 VALUES (v_did, 'ANULAR', v_from, v_to, v_reason, jsonb_build_object('unloading_cost_id', p_id, 'concept', 'FALSO_FLETE', 'final_pen', l.final_pen), auth.uid());
 RETURN jsonb_build_object('success', true, 'status', v_to);
EXCEPTION WHEN raise_exception THEN
 RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END $function$;

-- ── Suspender la ruta y, si corresponde, registrar su falso flete en un solo paso ──────────────
CREATE OR REPLACE FUNCTION public.dispatch_suspend(p_dispatch_id uuid, p_reason text, p_false_freight jsonb DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_status text; v_out jsonb; v_ff jsonb;
BEGIN
 SELECT status INTO v_status FROM public.dispatches WHERE id = p_dispatch_id FOR UPDATE;
 -- Los permisos, la sede y el estado los valida cada función, igual que antes
 IF v_status = 'CIERRE_OPERATIVO' THEN v_out := public.dispatch_void_not_executed(p_dispatch_id, p_reason);
 ELSE v_out := public.cancel_dispatch(p_dispatch_id, p_reason); END IF;
 IF NOT COALESCE((v_out->>'success')::boolean, false) THEN RETURN v_out; END IF;
 IF p_false_freight IS NOT NULL AND jsonb_typeof(p_false_freight) = 'object' THEN
  v_ff := public.false_freight_add(p_dispatch_id, p_false_freight);
  IF NOT COALESCE((v_ff->>'success')::boolean, false) THEN RAISE EXCEPTION '%', v_ff->>'error'; END IF;  -- no se suspende a medias
 END IF;
 RETURN v_out || jsonb_build_object('false_freight', v_ff);
EXCEPTION WHEN raise_exception THEN
 RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END $function$;

-- Datos para el formulario: solicitudes de la ruta y flete acordado (solo referencia)
CREATE OR REPLACE FUNCTION public.false_freight_context(p_dispatch_id uuid)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d record;
BEGIN
 IF NOT public.is_active_tms_user() OR NOT (public.has_tms_permission('despacho') OR public.has_tms_permission('cierre-economico')) THEN RETURN NULL; END IF;
 SELECT x.id, x.freight_cost, x.site_id INTO d FROM public.dispatches x WHERE x.id = p_dispatch_id;
 IF NOT FOUND OR (d.site_id IS NOT NULL AND NOT public.can_access_site(d.site_id)) THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('freight', COALESCE(d.freight_cost, 0), 'requests', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'request_number', t.request_number,
   'client', COALESCE(cl.business_name, sp.business_name), 'charge_to', COALESCE('OT ' || c.code, NULLIF(concat_ws(' ', t.reference_type, t.reference_number), ''))) ORDER BY t.request_number)
  FROM public.economic_route_requests(p_dispatch_id, true) q JOIN public.transport_requests t ON t.id = q.transport_request_id
  LEFT JOIN public.clients cl ON cl.id = t.client_id LEFT JOIN public.suppliers sp ON sp.id = t.supplier_id LEFT JOIN public.contracts c ON c.id = t.contract_id
  WHERE public.can_access_site(t.site_id)), '[]'::jsonb));
END $function$;

-- Rutas suspendidas del período, para registrar el falso flete después
CREATE OR REPLACE FUNCTION public.false_freight_suspended_routes(p_from date, p_to date)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF NOT public.is_active_tms_user() OR NOT (public.has_tms_permission('despacho') OR public.has_tms_permission('cierre-economico')) THEN RAISE EXCEPTION 'Sin permiso para registrar un falso flete' USING ERRCODE = '42501'; END IF;
 IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 366 THEN RAISE EXCEPTION 'Período inválido (máximo 366 días)'; END IF;
 RETURN COALESCE((SELECT jsonb_agg(jsonb_build_object('dispatch_id', x.id, 'dispatch_number', x.dispatch_number, 'departure', x.scheduled_departure, 'plate', x.vehicle_plate,
   'carrier', CASE WHEN x.modalidad = 'TERCERO' THEN COALESCE((SELECT c.business_name FROM public.carriers c WHERE c.id = x.carrier_id), 'Tercero') ELSE 'JRM (flota propia)' END,
   'false_freight', (SELECT sum(u.final_pen) FROM public.transport_unloading_costs u WHERE u.dispatch_id = x.id AND u.concept = 'FALSO_FLETE' AND u.status <> 'ANULADO')) ORDER BY x.scheduled_departure DESC)
  FROM public.dispatches x WHERE x.status = 'CANCELADO' AND (x.site_id IS NULL OR public.can_access_site(x.site_id))
   AND (x.scheduled_departure AT TIME ZONE 'America/Lima')::date BETWEEN p_from AND p_to), '[]'::jsonb);
END $function$;

-- ── Reporte: falsos fletes de servicios que no figuran como ejecutados ───────────────────────────
CREATE OR REPLACE FUNCTION public.report_false_freight_suspended(p_from date, p_to date)
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT COALESCE(jsonb_agg(z.j), '[]'::jsonb) FROM (
  SELECT jsonb_build_object('fecha', x.fecha, 'viaje', x.dispatch_number, 'estado_viaje', x.status, 'suspendido', true,
   'modalidad', CASE WHEN x.modalidad = 'TERCERO' THEN 'TERCERO' ELSE 'PROPIA' END,
   'transportista', CASE WHEN x.modalidad = 'TERCERO' THEN COALESCE(su.business_name, ca.business_name, 'Tercero sin proveedor') ELSE 'JRM (flota propia)' END,
   'transportista_ruc', CASE WHEN x.modalidad = 'TERCERO' THEN COALESCE(su.tax_id, ca.tax_id) END,
   'placa', upper(btrim(x.vehicle_plate)), 'conductor', COALESCE(NULLIF(x.tercero_conductor, ''), x.driver_name),
   'cliente', COALESCE(cl.business_name, sp.business_name, NULLIF(t.pickup_customer, '')), 'cliente_ruc', COALESCE(cl.tax_id, sp.tax_id), 'ot', ct.code,
   'ref_tipo', COALESCE(t.reference_type, CASE WHEN NULLIF(t.purchase_order, '') IS NOT NULL THEN 'OC' END), 'ref_numero', COALESCE(NULLIF(t.reference_number, ''), NULLIF(t.purchase_order, '')),
   'solicitud', t.request_number, 'tipo_servicio', t.request_type, 'area', t.department, 'peso_kg', NULL, 'costo', NULL, 'tarifa', NULL,
   'estado_costo', 'SIN_COSTO', 'costo_prorrateado', false, 'cierre_economico', COALESCE(ec.status, 'SIN_CIERRE'), 'sin_evidencia', false,
   'rige_tarifario', COALESCE(ca.uses_freight_tariff, false), 'falso_flete', f.aprobado, 'falso_flete_pendiente', f.pendiente) j
  FROM (SELECT u.dispatch_id, u.transport_request_id, sum(u.final_pen) FILTER (WHERE u.econ_status = 'APROBADO') aprobado,
          sum(u.final_pen) FILTER (WHERE u.econ_status IS DISTINCT FROM 'APROBADO') pendiente
        FROM public.transport_unloading_costs u WHERE u.concept = 'FALSO_FLETE' AND u.status <> 'ANULADO' GROUP BY 1, 2) f
  JOIN (SELECT d.*, ((COALESCE(d.gps_plant_exit_at, d.departure_time, d.start_odometer_at, d.tercero_salida_at, d.scheduled_departure)) AT TIME ZONE 'America/Lima')::date fecha
        FROM public.dispatches d) x ON x.id = f.dispatch_id
  JOIN public.transport_requests t ON t.id = f.transport_request_id
  LEFT JOIN public.economic_closures ec ON ec.dispatch_id = x.id LEFT JOIN public.carriers ca ON ca.id = x.carrier_id LEFT JOIN public.suppliers su ON su.id = ca.supplier_id
  LEFT JOIN public.clients cl ON cl.id = t.client_id LEFT JOIN public.suppliers sp ON sp.id = t.supplier_id LEFT JOIN public.contracts ct ON ct.id = t.contract_id
  WHERE x.fecha BETWEEN p_from AND p_to AND public.can_access_site(x.site_id)
   AND (x.status = 'CANCELADO' OR NOT EXISTS (SELECT 1 FROM public.dispatch_requests r WHERE r.dispatch_id = x.id AND r.transport_request_id = t.id
         AND COALESCE(r.status, '') NOT IN ('CANCELADO','RETIRADO')))
  ORDER BY x.fecha, x.dispatch_number, t.request_number) z
$function$;

-- ── Ajustes puntuales a funciones existentes ───────────────────────────────────────────────────
-- Se edita la versión vigente (no se copia entera) para no pisar cambios que traiga la nube. Si el texto no está, falla.
CREATE OR REPLACE FUNCTION pg_temp.ajustar(p_fn regprocedure, p_old text, p_new text, p_veces int DEFAULT 1) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v text := pg_get_functiondef(p_fn); n int;
BEGIN
 IF position(p_new IN v) > 0 THEN RETURN; END IF;
 n := (length(v) - length(replace(v, p_old, ''))) / length(p_old);
 IF n <> p_veces THEN RAISE EXCEPTION 'Ajuste de %: se esperaban % coincidencias y hay % de «%»', p_fn, p_veces, n, left(p_old, 80); END IF;
 EXECUTE replace(v, p_old, p_new);
END $f$;

DO $do$
DECLARE lib text := $$('RETORNO_COMPLETADO','CIERRE_OPERATIVO','LIQUIDADO','CERRADO')$$; lib2 text := $$('RETORNO_COMPLETADO','CIERRE_OPERATIVO','LIQUIDADO','CERRADO','CANCELADO')$$;
BEGIN
 -- Fin de la rebaja automática del flete
 PERFORM pg_temp.ajustar('public.register_dispatch_freight_final(uuid,jsonb)', $$ IF v_pct >= 100 THEN v_ff := NULL; v_ff_note := NULL; END IF;$$,
  $$ v_ff := NULL; v_ff_note := NULL;  -- El falso flete es un costo aparte (false_freight_add): no rebaja el flete$$);
 PERFORM pg_temp.ajustar('public.economic_auto_close(uuid)', $$ v_false := EXISTS ($$, $$ v_false := false AND EXISTS ($$);
 PERFORM pg_temp.ajustar('public.economic_settle(uuid)', $$OR i->>'false_freight_pct' IS NOT NULL;$$, $$OR i->>'concept' = 'FALSO_FLETE';$$);

 -- Una ruta suspendida no lleva flete: solo su falso flete
 PERFORM pg_temp.ajustar('public.economic_route_items(uuid)', $$ IF EXISTS (SELECT 1 FROM public.dispatch_request_freight WHERE dispatch_id = p_dispatch_id) THEN$$,
  $$ IF (SELECT x.status FROM public.dispatches x WHERE x.id = p_dispatch_id) = 'CANCELADO' THEN
  v_freight := '[]'::jsonb;
 ELSIF EXISTS (SELECT 1 FROM public.dispatch_request_freight WHERE dispatch_id = p_dispatch_id) THEN$$);
 PERFORM pg_temp.ajustar('public.economic_route_items(uuid)', $$'reason', u.final_reason,$$,
  $$'reason', u.final_reason, 'cause', public.false_freight_cause_label(u.false_freight_cause), 'support_document', u.support_document,$$);
 PERFORM pg_temp.ajustar('public.economic_route_state(uuid)', $$COALESCE(x.freight_cost, 0) AS freight_cost INTO d$$, $$CASE WHEN x.status = 'CANCELADO' THEN 0 ELSE COALESCE(x.freight_cost, 0) END AS freight_cost INTO d$$);
 PERFORM pg_temp.ajustar('public.economic_route_state(uuid)', $$FROM public.dispatch_freight_stages WHERE dispatch_id = p_dispatch_id;$$, $$FROM public.dispatch_freight_stages WHERE dispatch_id = p_dispatch_id AND d.status <> 'CANCELADO';$$);
 PERFORM pg_temp.ajustar('public.economic_route_state(uuid)', lib, lib2, 2);
 PERFORM pg_temp.ajustar('public.economic_confirm(uuid,boolean)', $$COALESCE(x.freight_cost, 0) AS freight_cost INTO d$$, $$CASE WHEN x.status = 'CANCELADO' THEN 0 ELSE COALESCE(x.freight_cost, 0) END AS freight_cost INTO d$$);
 PERFORM pg_temp.ajustar('public.economic_confirm(uuid,boolean)', $$FROM public.dispatch_freight_stages WHERE dispatch_id = p_dispatch_id;$$, $$FROM public.dispatch_freight_stages WHERE dispatch_id = p_dispatch_id AND d.status <> 'CANCELADO';$$);
 PERFORM pg_temp.ajustar('public.economic_confirm(uuid,boolean)', lib, lib2);
 PERFORM pg_temp.ajustar('public.economic_item_action(uuid,text,text,text)', lib, lib2);
 PERFORM pg_temp.ajustar('public.validate_service_final(uuid,jsonb)', $$ IF d.status IN ('PROGRAMADO','EN_CURSO','EN RUTA','ESPERANDO_AUTORIZACION','CANCELADO') THEN$$,
  $$ IF l.concept = 'FALSO_FLETE' AND COALESCE(NULLIF(p->>'final_pen','')::numeric, 0) <= 0 THEN RAISE EXCEPTION 'El falso flete debe ser mayor a 0: si no corresponde, anúlelo'; END IF;
 IF d.status IN ('PROGRAMADO','EN_CURSO','EN RUTA','ESPERANDO_AUTORIZACION') OR (d.status = 'CANCELADO' AND l.concept <> 'FALSO_FLETE') THEN$$);

 -- Bandeja y detalle de Costos por ruta: incluyen las rutas suspendidas con falso flete
 PERFORM pg_temp.ajustar('public.economic_closure_queue(date,date)', $$public.dispatch_requests dr JOIN$$, $$public.economic_route_requests(x.id) dr JOIN$$, 5);
 PERFORM pg_temp.ajustar('public.economic_closure_queue(date,date)', $$WHERE x.status IN ('LIQUIDADO','CERRADO','RETORNO_COMPLETADO','ENTREGADO','CIERRE_OPERATIVO')$$,
  $$WHERE (x.status IN ('LIQUIDADO','CERRADO','RETORNO_COMPLETADO','ENTREGADO','CIERRE_OPERATIVO') OR (x.status = 'CANCELADO' AND EXISTS (
      SELECT 1 FROM public.transport_unloading_costs u WHERE u.dispatch_id = x.id AND u.concept = 'FALSO_FLETE' AND u.status <> 'ANULADO')))$$);
 PERFORM pg_temp.ajustar('public.economic_closure_detail(uuid)', $$public.dispatch_requests dr JOIN$$, $$public.economic_route_requests(p_dispatch_id) dr JOIN$$, 2);
 PERFORM pg_temp.ajustar('public.service_cost_indicators(date,date)', $$WHERE d.status IN ('LIQUIDADO','CERRADO','RETORNO_COMPLETADO','ENTREGADO','CIERRE_OPERATIVO')$$,
  $$WHERE (d.status IN ('LIQUIDADO','CERRADO','RETORNO_COMPLETADO','ENTREGADO','CIERRE_OPERATIVO') OR (d.status = 'CANCELADO' AND EXISTS (
      SELECT 1 FROM public.transport_unloading_costs u WHERE u.dispatch_id = d.id AND u.concept = 'FALSO_FLETE' AND u.status <> 'ANULADO')))$$);
 PERFORM pg_temp.ajustar('public.service_cost_indicators(date,date)', $$WHERE NOT EXISTS (SELECT 1 FROM public.dispatch_request_freight f WHERE f.dispatch_id = r.id)$$,
  $$WHERE r.status <> 'CANCELADO' AND NOT EXISTS (SELECT 1 FROM public.dispatch_request_freight f WHERE f.dispatch_id = r.id)$$);

 -- Partida: nombre propio, y no consume el importe aprobado para el flete de la OC/OS/RQ
 PERFORM pg_temp.ajustar('public.budget_movement_rows(uuid[])', $$initcap(l.concept)$$, $$CASE WHEN l.concept = 'FALSO_FLETE' THEN 'Falso flete' ELSE initcap(l.concept) END$$);
 PERFORM pg_temp.ajustar('public.unloading_consume(uuid,numeric,uuid,text)', $$'Descarga · ' || public.unloading_concept_label(l.concept)$$, $$CASE WHEN l.concept = 'FALSO_FLETE' THEN '' ELSE 'Descarga · ' END || public.unloading_concept_label(l.concept)$$);
 PERFORM pg_temp.ajustar('public.unloading_consume(uuid,numeric,uuid,text)', $$AND id<>l.id AND status IN ('CONSUMIDO','PLANIFICADO')$$, $$AND id<>l.id AND concept<>'FALSO_FLETE' AND status IN ('CONSUMIDO','PLANIFICADO')$$);
 PERFORM pg_temp.ajustar('public.reference_freight_guard()', $$public.transport_unloading_costs WHERE transport_request_id=t.id;$$, $$public.transport_unloading_costs WHERE transport_request_id=t.id AND concept<>'FALSO_FLETE';$$);
 PERFORM pg_temp.ajustar('public.plan_dispatch_unloading(uuid,jsonb)', $$WHERE transport_request_id=r.id AND$$, $$WHERE transport_request_id=r.id AND concept<>'FALSO_FLETE' AND$$, 2);

 -- No es descarga ni equipo: fuera del historial de descarga y del formato FR-DT-004
 PERFORM pg_temp.ajustar('public.get_unloading_history(uuid,text,text,uuid)', $$u.transport_request_id = t.id AND u.status <> 'ANULADO'$$, $$u.transport_request_id = t.id AND u.concept <> 'FALSO_FLETE' AND u.status <> 'ANULADO'$$, 2);
 PERFORM pg_temp.ajustar('public.fr_dt_004_report(date,date,text,text)', $$uc.transport_request_id = f.rid AND$$, $$uc.transport_request_id = f.rid AND uc.concept <> 'FALSO_FLETE' AND$$);

 -- Servicios ejecutados: columna aparte
 PERFORM pg_temp.ajustar('public.servicios_ejecutados_report(date,date)', $$'rige_tarifario', coalesce(ca.uses_freight_tariff, false))$$,
  $$'rige_tarifario', coalesce(ca.uses_freight_tariff, false), 'falso_flete', ff.aprobado, 'falso_flete_pendiente', ff.pendiente)$$);
 PERFORM pg_temp.ajustar('public.servicios_ejecutados_report(date,date)', $$LEFT JOIN public.contracts ct ON ct.id = k.contract_id), '[]'::jsonb);$$,
  $$LEFT JOIN public.contracts ct ON ct.id = k.contract_id
    LEFT JOIN (SELECT u.dispatch_id, u.transport_request_id, sum(u.final_pen) FILTER (WHERE u.econ_status = 'APROBADO') aprobado,
        sum(u.final_pen) FILTER (WHERE u.econ_status IS DISTINCT FROM 'APROBADO') pendiente
      FROM public.transport_unloading_costs u WHERE u.concept = 'FALSO_FLETE' AND u.status <> 'ANULADO' GROUP BY 1, 2) ff
      ON ff.dispatch_id = k.did AND ff.transport_request_id = k.rid), '[]'::jsonb) || public.report_false_freight_suspended(p_from, p_to);$$);
END $do$;

ALTER FUNCTION public.false_freight_cause_label(text) OWNER TO postgres;
ALTER FUNCTION public.economic_route_requests(uuid, boolean) OWNER TO postgres;
ALTER FUNCTION public.false_freight_add(uuid, jsonb) OWNER TO postgres;
ALTER FUNCTION public.false_freight_void(uuid, text) OWNER TO postgres;
ALTER FUNCTION public.dispatch_suspend(uuid, text, jsonb) OWNER TO postgres;
ALTER FUNCTION public.false_freight_context(uuid) OWNER TO postgres;
ALTER FUNCTION public.false_freight_suspended_routes(date, date) OWNER TO postgres;
ALTER FUNCTION public.report_false_freight_suspended(date, date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.economic_route_requests(uuid, boolean), public.report_false_freight_suspended(date, date), public.false_freight_add(uuid, jsonb),
 public.false_freight_void(uuid, text), public.dispatch_suspend(uuid, text, jsonb), public.false_freight_context(uuid), public.false_freight_suspended_routes(date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.false_freight_add(uuid, jsonb), public.false_freight_void(uuid, text), public.dispatch_suspend(uuid, text, jsonb),
 public.false_freight_context(uuid), public.false_freight_suspended_routes(date, date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.economic_route_requests(uuid, boolean), public.report_false_freight_suspended(date, date) TO service_role;
NOTIFY pgrst, 'reload schema';

COMMIT;
