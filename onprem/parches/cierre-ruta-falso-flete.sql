-- Cierre de ruta con sustento pendiente y falso flete (on-prem). Idempotente.
-- Diseño aprobado el 17-dic-2026 (docs/onprem/contexto.md):
--  R1  «Cerrar ruta»: mismos permisos y estados de origen que antes (Entregado, Retorno completado, Cierre operativo).
--  R2  Exige evidencia de que la ruta salió (salida, odómetro, salida del tercero, salida GPS o puntos GPS).
--  R3  Por parada: conformidad validada → entregada; rechazo total → excluida; lo demás → pendiente de sustento.
--  R4  Con paradas pendientes exige motivo (10+ caracteres) y deja el evento CIERRE_RUTA_SUSTENTO_PENDIENTE.
--  R5  Si ninguna parada tiene sustento (entregada o rechazada), solo el Jefe de Distribución
--      (control-presupuestal-recomendar) o un administrador cierran.
--  R6  Consume toda la reserva de la ruta, también la de las paradas pendientes (el camión salió).
--  R7  Solo las solicitudes entregadas pasan a ENTREGADA; las pendientes lo hacen al validarse su conformidad después.
--  R8  dispatch_void_not_executed: una ruta en cierre operativo sin evidencia de salida ni sustento se anula,
--      libera la reserva sin consumirla y devuelve sus solicitudes a «aprobadas».
--  D3  El corte automático (close_daily_dispatch_operations, cada minuto) cierra solo las rutas en cierre operativo
--      con todas sus paradas entregadas o rechazadas.
--  R9  Falso flete: parada con rechazo total por causa del cliente (cliente ausente, fuera de horario, no reconoce el
--      pedido, dirección errada) en una ruta que salió → su flete final es el false_freight_pct % (50 por defecto,
--      economic_settings.false_freight_pct) de su parte del flete acordado. Se aplica al registrar el flete final
--      «conforme a lo acordado» (Costos por ruta); la flota propia con falso flete no se confirma sola. Lo aprueba quien
--      tiene Cierre económico; al aprobarlo vuelve a la OT la diferencia. Por causa de JRM o «Otro» no se aplica solo.
--  R4b dispatch_closure_checks informa operativo.sustento_pendiente (Torre de Control: «Ruta cerrada · sustento pendiente»).
--  R9b Conformidad RECHAZADA de una parada no entregada en una ruta ya cerrada: la solicitud vuelve a «aprobada» para
--      reprogramarse; el costo se ajusta a mano en Costos por ruta.
BEGIN;

-- ── Configuración y marcas ───────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.economic_settings ADD COLUMN IF NOT EXISTS false_freight_pct numeric(5,2) NOT NULL DEFAULT 50;
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'economic_settings_false_freight_pct_check') THEN
  ALTER TABLE public.economic_settings ADD CONSTRAINT economic_settings_false_freight_pct_check CHECK (false_freight_pct >= 0 AND false_freight_pct <= 100);
 END IF;
END $$;
ALTER TABLE public.dispatch_freight_stages ADD COLUMN IF NOT EXISTS false_freight_pct numeric(5,2);
ALTER TABLE public.dispatch_freight_stages ADD COLUMN IF NOT EXISTS false_freight_note text;
ALTER TABLE public.dispatch_request_freight_stages ADD COLUMN IF NOT EXISTS false_freight_pct numeric(5,2);
ALTER TABLE public.dispatch_request_freight_stages ADD COLUMN IF NOT EXISTS false_freight_note text;

CREATE OR REPLACE FUNCTION public.economic_settings_get()
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s record;
BEGIN
 SELECT deviation_pct, deviation_pen, max_pending_days, budget_alert_pct, budget_cap_pct, budget_imputation_since, false_freight_pct
 INTO s FROM public.economic_settings WHERE id;
 RETURN jsonb_build_object('deviation_pct', COALESCE(s.deviation_pct, 10), 'deviation_pen', COALESCE(s.deviation_pen, 100),
  'max_pending_days', COALESCE(s.max_pending_days, 7), 'budget_alert_pct', COALESCE(s.budget_alert_pct, 70),
  'budget_cap_pct', COALESCE(s.budget_cap_pct, 80), 'budget_imputation_since', s.budget_imputation_since,
  'false_freight_pct', COALESCE(s.false_freight_pct, 50));
END $function$;

-- ── Ayudas ───────────────────────────────────────────────────────────────────────────────────────────────────────
-- Causas de rechazo atribuibles al cliente: generan falso flete.
CREATE OR REPLACE FUNCTION public.delivery_false_freight_cause(p_reason text)
 RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp'
AS $function$ SELECT COALESCE(p_reason IN ('CLIENTE_AUSENTE','FUERA_DE_HORARIO','NO_RECONOCE_PEDIDO','DIRECCION_ERRADA'), false) $function$;

-- Evidencia de que la ruta salió.
CREATE OR REPLACE FUNCTION public.dispatch_has_departure(p_dispatch_id uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT EXISTS (SELECT 1 FROM public.dispatches d WHERE d.id = p_dispatch_id
   AND (d.departure_time IS NOT NULL OR d.start_odometer_at IS NOT NULL OR d.tercero_salida_at IS NOT NULL OR d.gps_plant_exit_at IS NOT NULL))
  OR EXISTS (SELECT 1 FROM public.route_track_points p WHERE p.dispatch_id = p_dispatch_id)
$function$;

-- Paradas con falso flete de una ruta que salió.
CREATE OR REPLACE FUNCTION public.economic_false_freight_stops(p_dispatch_id uuid)
 RETURNS TABLE(request_id uuid, request_number text, reason_code text, label text)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT r.request_id, t.request_number::text, r.reason_code, public.delivery_rejection_reason_label(r.reason_code)
 FROM public.delivery_rejections r
 JOIN public.dispatch_requests dr ON dr.dispatch_id = r.dispatch_id AND dr.transport_request_id = r.request_id
 JOIN public.transport_requests t ON t.id = r.request_id
 WHERE r.dispatch_id = p_dispatch_id AND r.kind = 'TOTAL' AND public.delivery_false_freight_cause(r.reason_code)
   AND public.dispatch_has_departure(p_dispatch_id)
$function$;

-- ── Guarda de conformidades: deja pasar el cierre de ruta con sustento pendiente (R3/R4) ─────────────────────────
CREATE OR REPLACE FUNCTION public.delivery_guard_advance()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF TG_TABLE_NAME='dispatch_requests' THEN
  IF NEW.status='ENTREGADO' AND OLD.status IS DISTINCT FROM NEW.status AND NOT EXISTS(
   SELECT 1 FROM public.delivery_conformities WHERE dispatch_id=NEW.dispatch_id AND request_id=NEW.transport_request_id AND state='VALIDADA')
   AND public.delivery_open_required(NEW.dispatch_id,NEW.transport_request_id) THEN
   RAISE EXCEPTION 'La guía debe ser aprobada por el Supervisor de Transporte antes de avanzar el servicio';
  END IF;
 ELSIF TG_TABLE_NAME='transport_requests' THEN
  IF NEW.status='ENTREGADA' AND OLD.status IS DISTINCT FROM NEW.status AND EXISTS(
   SELECT 1 FROM public.dispatch_requests dr JOIN public.dispatches d ON d.id=dr.dispatch_id
   LEFT JOIN public.delivery_conformities c ON c.dispatch_id=dr.dispatch_id AND c.request_id=dr.transport_request_id
   WHERE dr.transport_request_id=NEW.id AND d.status NOT IN ('LIQUIDADO','CERRADO','CANCELADO') AND c.state IS DISTINCT FROM 'VALIDADA'
    AND public.delivery_open_required(dr.dispatch_id,dr.transport_request_id)) THEN
   RAISE EXCEPTION 'La guía debe ser aprobada por el Supervisor de Transporte antes de avanzar el servicio';
  END IF;
 ELSE
  IF NEW.status IN ('ESPERANDO_AUTORIZACION','RETORNO','RETORNO_COMPLETADO','ENTREGADO','LIQUIDADO','CERRADO') AND OLD.status IS DISTINCT FROM NEW.status
   AND NOT (NEW.status='RETORNO_COMPLETADO' AND COALESCE(current_setting('jrm.cierre_operativo',true),'')='on')
   AND NOT (NEW.status='LIQUIDADO' AND COALESCE(current_setting('jrm.cierre_ruta_pendiente',true),'')='on')
   AND EXISTS(
   SELECT 1 FROM public.dispatch_requests dr LEFT JOIN public.delivery_conformities c ON c.dispatch_id=dr.dispatch_id AND c.request_id=dr.transport_request_id
   WHERE dr.dispatch_id=NEW.id AND c.state IS DISTINCT FROM 'VALIDADA' AND public.delivery_open_required(dr.dispatch_id,dr.transport_request_id)) THEN
   RAISE EXCEPTION 'Faltan guías aprobadas por el Supervisor de Transporte; el servicio no puede avanzar';
  END IF;
 END IF;
 RETURN NEW;
END $function$;

-- ── Vista previa del cierre de ruta (Torre de Control) ──────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.dispatch_route_close_preview(p_dispatch_id uuid)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d record; v_stops jsonb; v_pending int; v_backed int; v_departed boolean; v_any_doc boolean;
BEGIN
 IF auth.uid() IS NULL OR NOT public.has_tms_permission('despacho') THEN RETURN jsonb_build_object('success', false, 'error', 'Sin permiso'); END IF;
 SELECT x.id, x.status, x.site_id, x.dispatch_number INTO d FROM public.dispatches x WHERE x.id = p_dispatch_id;
 IF NOT FOUND OR NOT public.can_access_site(d.site_id) THEN RETURN jsonb_build_object('success', false, 'error', 'Despacho inexistente'); END IF;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('request_id', dr.transport_request_id, 'request_number', t.request_number,
   'client', cl.business_name, 'conformity', COALESCE(c.state, 'PENDIENTE'),
   'state', CASE WHEN public.delivery_rejected(dr.dispatch_id, dr.transport_request_id) THEN 'RECHAZADA'
                 WHEN dr.status = 'ENTREGADO' THEN 'ENTREGADA' ELSE 'PENDIENTE' END,
   'rejection', CASE WHEN r.id IS NOT NULL AND r.kind = 'TOTAL' THEN public.delivery_rejection_reason_label(r.reason_code) END,
   'false_freight', r.id IS NOT NULL AND r.kind = 'TOTAL' AND public.delivery_false_freight_cause(r.reason_code))
   ORDER BY t.request_number), '[]'::jsonb)
 INTO v_stops
 FROM public.dispatch_requests dr JOIN public.transport_requests t ON t.id = dr.transport_request_id
 LEFT JOIN public.clients cl ON cl.id = t.client_id
 LEFT JOIN public.delivery_conformities c ON c.dispatch_id = dr.dispatch_id AND c.request_id = dr.transport_request_id
 LEFT JOIN public.delivery_rejections r ON r.dispatch_id = dr.dispatch_id AND r.request_id = dr.transport_request_id
 WHERE dr.dispatch_id = p_dispatch_id;
 SELECT count(*) FILTER (WHERE value->>'state' = 'PENDIENTE'), count(*) FILTER (WHERE value->>'state' <> 'PENDIENTE')
 INTO v_pending, v_backed FROM jsonb_array_elements(v_stops);
 v_departed := public.dispatch_has_departure(p_dispatch_id);
 v_any_doc := EXISTS (SELECT 1 FROM public.delivery_conformities c WHERE c.dispatch_id = p_dispatch_id AND c.state IN ('RECIBIDA','VALIDADA'))
   OR EXISTS (SELECT 1 FROM public.delivery_rejections r WHERE r.dispatch_id = p_dispatch_id);
 RETURN jsonb_build_object('success', true, 'dispatch_number', d.dispatch_number, 'status', d.status, 'stops', v_stops,
  'pending', v_pending, 'backed', v_backed, 'departed', v_departed,
  'can_close', d.status IN ('RETORNO_COMPLETADO','ENTREGADO','CIERRE_OPERATIVO') AND (v_pending = 0 OR v_departed),
  'needs_reason', v_pending > 0,
  'needs_chief', v_pending > 0 AND v_backed = 0,
  'is_chief', public.is_tms_admin() OR public.has_tms_permission('control-presupuestal-recomendar'),
  'can_void', d.status = 'CIERRE_OPERATIVO' AND NOT v_departed AND NOT v_any_doc,
  'false_freight_pct', (public.economic_settings_get()->>'false_freight_pct')::numeric);
END $function$;

-- ── Cerrar ruta (R1–R7) ─────────────────────────────────────────────────────────────────────────────────────────
DROP FUNCTION IF EXISTS public.close_dispatch_route(uuid);
CREATE OR REPLACE FUNCTION public.close_dispatch_route(p_dispatch_id uuid, p_reason text DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_dispatch public.dispatches%ROWTYPE; v_coverage boolean; v_mileage numeric; v_release jsonb;
 v_system boolean := auth.uid() IS NULL AND COALESCE(current_setting('jrm.cierre_ruta_sistema', true), '') = 'on';
 v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), ''); v_pending int; v_backed int; v_list text;
BEGIN
 IF NOT v_system AND NOT public.has_tms_permission('despacho') THEN RAISE EXCEPTION 'Sin permiso para cerrar despachos'; END IF;
 SELECT * INTO v_dispatch FROM public.dispatches WHERE id = p_dispatch_id FOR UPDATE;
 IF v_dispatch.id IS NULL OR NOT (v_system OR public.can_access_site(v_dispatch.site_id)) THEN RAISE EXCEPTION 'Despacho inexistente'; END IF;
 IF v_dispatch.status = 'LIQUIDADO' THEN
  RETURN jsonb_build_object('actual_distance_km', v_dispatch.actual_distance_km, 'gps_complete', v_dispatch.gps_coverage_complete, 'pending_stops', 0);
 END IF;
 IF v_dispatch.status NOT IN ('RETORNO_COMPLETADO', 'ENTREGADO', 'CIERRE_OPERATIVO') THEN
  RAISE EXCEPTION 'Falta confirmar el retorno a base o la entrega';
 END IF;
 SELECT count(*) FILTER (WHERE dr.status <> 'ENTREGADO' AND NOT public.delivery_rejected(dr.dispatch_id, dr.transport_request_id)),
        count(*) FILTER (WHERE dr.status = 'ENTREGADO' OR public.delivery_rejected(dr.dispatch_id, dr.transport_request_id)),
        string_agg(t.request_number::text, ', ' ORDER BY t.request_number) FILTER (WHERE dr.status <> 'ENTREGADO' AND NOT public.delivery_rejected(dr.dispatch_id, dr.transport_request_id))
 INTO v_pending, v_backed, v_list
 FROM public.dispatch_requests dr JOIN public.transport_requests t ON t.id = dr.transport_request_id WHERE dr.dispatch_id = p_dispatch_id;
 IF v_pending > 0 THEN
  IF v_system THEN RAISE EXCEPTION 'El cierre automático solo cierra rutas con todas sus paradas entregadas o rechazadas'; END IF;
  IF NOT public.dispatch_has_departure(p_dispatch_id) THEN
   RAISE EXCEPTION 'La ruta no registra salida: registre la salida o use «Anular por no ejecución»';
  END IF;
  IF v_reason IS NULL OR length(v_reason) < 10 THEN
   RAISE EXCEPTION 'Hay % parada(s) sin conformidad validada (%): indique el motivo del cierre (mínimo 10 caracteres)', v_pending, v_list;
  END IF;
  IF length(v_reason) > 500 THEN RAISE EXCEPTION 'Motivo demasiado extenso (máximo 500 caracteres)'; END IF;
  IF v_backed = 0 AND NOT (public.is_tms_admin() OR public.has_tms_permission('control-presupuestal-recomendar')) THEN
   RAISE EXCEPTION 'Ninguna parada tiene conformidad validada: solo el Jefe de Distribución puede cerrar esta ruta';
  END IF;
  PERFORM set_config('jrm.cierre_ruta_pendiente', 'on', true);
 END IF;

 SELECT count(*) > 0 AND bool_and(coalesce(leg_gps_complete, false)) INTO v_coverage FROM public.dispatch_requests WHERE dispatch_id = p_dispatch_id;
 v_coverage := coalesce(v_coverage, false) AND coalesce(v_dispatch.return_gps_complete, false)
  AND NOT EXISTS (SELECT 1 FROM public.route_track_points WHERE dispatch_id = p_dispatch_id AND gap_detected);

 -- R6: consume toda la reserva de la ruta
 PERFORM public.settle_mixed_dispatch_freight(p_dispatch_id, true);
 IF coalesce(v_dispatch.freight_cost, 0) > 0 AND v_dispatch.contract_id IS NOT NULL THEN
  UPDATE public.contract_budgets SET reserved_pen = GREATEST(reserved_pen - v_dispatch.freight_cost, 0),
   consumed_pen = consumed_pen + v_dispatch.freight_cost, updated_at = now()
  WHERE contract_id = v_dispatch.contract_id AND concept = 'PARTIDA_TRANSPORTE';
  IF NOT FOUND THEN RAISE EXCEPTION 'La OT del despacho no tiene partida de transporte'; END IF;
 END IF;

 IF v_coverage AND coalesce(v_dispatch.actual_distance_km, 0) > 0 AND v_dispatch.vehicle_plate IS NOT NULL AND v_dispatch.vehicle_plate <> 'EXTERNO' THEN
  -- El GPS solo sirve de contraste; el odómetro real se actualiza por checklist u otros métodos.
  SELECT current_mileage INTO v_mileage FROM public.vehicles WHERE plate = v_dispatch.vehicle_plate;
  IF v_mileage IS NOT NULL THEN
   INSERT INTO public.vehicle_maintenance_history(vehicle_id, action_type, description, mileage_at_time)
   SELECT id, 'GPS_REGISTRADO', 'Ruta ' || v_dispatch.dispatch_number || ' (Recorrido GPS: ' || v_dispatch.actual_distance_km || ' km)', v_mileage
   FROM public.vehicles WHERE plate = v_dispatch.vehicle_plate;
  END IF;
 END IF;

 -- R7: solo las entregadas
 UPDATE public.transport_requests SET status = 'ENTREGADA' WHERE id IN (
  SELECT transport_request_id FROM public.dispatch_requests WHERE dispatch_id = p_dispatch_id AND status = 'ENTREGADO'
   AND NOT public.delivery_rejected(dispatch_id, transport_request_id));
 UPDATE public.dispatches SET status = 'LIQUIDADO', gps_coverage_complete = v_coverage WHERE id = p_dispatch_id;
 PERFORM set_config('jrm.cierre_ruta_pendiente', '', true);
 INSERT INTO public.dispatch_events (dispatch_id, event_type, description, created_by)
 VALUES (p_dispatch_id, CASE WHEN v_pending > 0 THEN 'CIERRE_RUTA_SUSTENTO_PENDIENTE' ELSE 'STATUS_CHANGE' END,
  'Cierre de ruta: ' || v_dispatch.status || ' -> LIQUIDADO'
  || CASE WHEN v_system THEN ' (automático: todas las paradas con conformidad)' ELSE '' END
  || CASE WHEN v_pending > 0 THEN ' · Sustento pendiente de ' || v_pending || ' parada(s): ' || v_list || ' · Motivo: ' || v_reason ELSE '' END,
  COALESCE(auth.uid()::text, 'system'));

 IF v_dispatch.vehicle_plate IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.dispatches current_route WHERE current_route.id<>p_dispatch_id
     AND current_route.vehicle_plate=v_dispatch.vehicle_plate AND current_route.status IN ('PROGRAMADO','EN_CURSO','EN RUTA','ESPERANDO_AUTORIZACION','RETORNO'))
    AND (SELECT status FROM public.vehicles WHERE plate = v_dispatch.vehicle_plate) IN ('ASIGNADA', 'EN_OPERACION') THEN
  v_release := public.transition_vehicle_status(v_dispatch.vehicle_plate, 'DISPONIBLE', 'Despacho cerrado (LIQUIDADO)', auth.uid(), jsonb_build_object('dispatch_id', p_dispatch_id));
 END IF;
 RETURN jsonb_build_object('actual_distance_km', v_dispatch.actual_distance_km, 'gps_complete', v_coverage, 'pending_stops', v_pending);
END $function$;

-- ── R8: anular una ruta que no se ejecutó ───────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.dispatch_void_not_executed(p_dispatch_id uuid, p_reason text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d public.dispatches%ROWTYPE; v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
BEGIN
 IF auth.uid() IS NULL OR NOT public.has_tms_permission('despacho') THEN RAISE EXCEPTION 'Sin permiso para anular rutas'; END IF;
 SELECT * INTO d FROM public.dispatches WHERE id = p_dispatch_id FOR UPDATE;
 IF d.id IS NULL OR NOT public.can_access_site(d.site_id) THEN RAISE EXCEPTION 'Despacho inexistente'; END IF;
 IF d.status <> 'CIERRE_OPERATIVO' THEN RAISE EXCEPTION 'Solo se anula por no ejecución una ruta en cierre operativo'; END IF;
 IF public.dispatch_has_departure(p_dispatch_id) THEN RAISE EXCEPTION 'La ruta registra salida o recorrido GPS: ciérrela con sustento pendiente'; END IF;
 IF EXISTS (SELECT 1 FROM public.delivery_conformities c WHERE c.dispatch_id = p_dispatch_id AND c.state IN ('RECIBIDA','VALIDADA'))
  OR EXISTS (SELECT 1 FROM public.delivery_rejections r WHERE r.dispatch_id = p_dispatch_id) THEN
  RAISE EXCEPTION 'La ruta tiene guías o rechazos registrados: no se puede anular como no ejecutada';
 END IF;
 IF v_reason IS NULL OR length(v_reason) < 10 OR length(v_reason) > 500 THEN RAISE EXCEPTION 'Indique el motivo (10 a 500 caracteres)'; END IF;
 -- Libera la reserva (sin consumir), anula el FLETE, devuelve las solicitudes a aprobadas y quita las paradas
 PERFORM public.dispatch_release_on_cancel(p_dispatch_id, 'No ejecutada · ' || v_reason);
 UPDATE public.dispatches SET status = 'CANCELADO' WHERE id = p_dispatch_id;
 UPDATE public.economic_closures SET status = 'NO_APLICA', closed_at = now(), observation = 'Ruta anulada por no ejecución', updated_at = now()
 WHERE dispatch_id = p_dispatch_id AND status NOT IN ('CERRADO','NO_APLICA');
 INSERT INTO public.dispatch_events (dispatch_id, event_type, description, created_by)
 VALUES (p_dispatch_id, 'ANULADA_NO_EJECUTADA', 'Ruta anulada por no ejecución (sin salida registrada): ' || v_reason, auth.uid()::text);
 RETURN jsonb_build_object('success', true);
END $function$;

-- ── D3: el corte automático cierra las rutas completas ──────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.close_daily_dispatch_operations(p_dispatch uuid DEFAULT NULL::uuid)
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d record; n int := 0;
BEGIN
 FOR d IN SELECT id FROM public.dispatches
  WHERE status IN ('PROGRAMADO','EN_CURSO','EN RUTA','ESPERANDO_AUTORIZACION','RETORNO','RETORNO_COMPLETADO','ENTREGADO')
    AND daily_cutoff_at <= now() AND (p_dispatch IS NULL OR id = p_dispatch)
  ORDER BY daily_cutoff_at, id LIMIT 500 FOR UPDATE SKIP LOCKED LOOP
  UPDATE public.dispatches SET status = 'CIERRE_OPERATIVO' WHERE id = d.id; n := n + 1;
 END LOOP;
 -- Rutas en cierre operativo con todas sus paradas entregadas o rechazadas: «Cerrar ruta» automático (consume la reserva)
 IF p_dispatch IS NULL AND auth.uid() IS NULL THEN
  FOR d IN SELECT x.id FROM public.dispatches x
   WHERE x.status = 'CIERRE_OPERATIVO'
     AND EXISTS (SELECT 1 FROM public.dispatch_requests dr WHERE dr.dispatch_id = x.id)
     AND NOT EXISTS (SELECT 1 FROM public.dispatch_requests dr WHERE dr.dispatch_id = x.id AND dr.status <> 'ENTREGADO'
                     AND NOT public.delivery_rejected(dr.dispatch_id, dr.transport_request_id))
   ORDER BY x.operational_closed_at NULLS FIRST, x.id LIMIT 50 LOOP
   BEGIN
    PERFORM set_config('jrm.cierre_ruta_sistema', 'on', true);
    PERFORM public.close_dispatch_route(d.id);
    PERFORM set_config('jrm.cierre_ruta_sistema', '', true);
   EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('jrm.cierre_ruta_sistema', '', true);
    RAISE WARNING 'Cierre de ruta automático de % no aplicado: %', d.id, SQLERRM;
   END;
  END LOOP;
 END IF;
 RETURN n;
END $function$;

-- ── R9: falso flete en el flete final ───────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.register_dispatch_freight_final(p_dispatch_id uuid, p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d record; s record; e jsonb; v_agreed numeric; v_as_planned boolean; v_base numeric; v_extras numeric; v_final numeric;
 v_reason text; v_rows int; v_sum numeric := 0; v_alloc jsonb := '{}'::jsonb; v_agreed_total numeric; v_left numeric; r record; v_i int := 0; v_share numeric;
 v_pct numeric := (public.economic_settings_get()->>'false_freight_pct')::numeric; v_ff uuid[]; v_ff_note text; v_stops int;
 v_weight_total numeric; v_manual boolean;
BEGIN
 IF NOT (public.has_tms_permission('despacho') OR public.has_tms_permission('contratos-servicios') OR public.has_tms_permission('cierre-economico')) THEN
  RAISE EXCEPTION 'Sin permiso para registrar el flete final';
 END IF;
 SELECT x.id, x.status, x.site_id, x.contract_id, COALESCE(x.freight_cost, 0) AS freight_cost INTO d FROM public.dispatches x WHERE x.id = p_dispatch_id FOR UPDATE;
 IF NOT FOUND OR (d.site_id IS NOT NULL AND NOT public.can_access_site(d.site_id)) THEN RAISE EXCEPTION 'Despacho inexistente'; END IF;
 IF d.status IN ('PROGRAMADO','EN_CURSO','EN RUTA','ESPERANDO_AUTORIZACION','CANCELADO') THEN
  RAISE EXCEPTION 'El flete final se registra después de la ejecución del servicio';
 END IF;
 IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN RAISE EXCEPTION 'Datos del flete final inválidos'; END IF;
 SELECT * INTO s FROM public.dispatch_freight_stages WHERE dispatch_id = p_dispatch_id FOR UPDATE;
 v_agreed := COALESCE(s.agreed_pen, d.freight_cost);  -- rutas anteriores a esta etapa: el flete vigente
 v_as_planned := COALESCE((p->>'executed_as_planned')::boolean, true);
 v_extras := COALESCE(NULLIF(p->>'extras_pen','')::numeric, 0);
 v_reason := NULLIF(btrim(COALESCE(p->>'reason','')),'');
 v_manual := jsonb_typeof(p->'allocation') = 'array' AND jsonb_array_length(p->'allocation') > 0;
 -- Falso flete: paradas con rechazo total por causa del cliente
 SELECT array_agg(f.request_id), string_agg(f.request_number || ' (' || f.label || ')', ', ' ORDER BY f.request_number)
 INTO v_ff, v_ff_note FROM public.economic_false_freight_stops(p_dispatch_id) f;
 IF v_pct >= 100 THEN v_ff := NULL; v_ff_note := NULL; END IF;
 SELECT count(*), COALESCE(sum(COALESCE(st.agreed_pen, f.amount_pen)), 0),
        COALESCE(sum(COALESCE(st.agreed_pen, f.amount_pen) * CASE WHEN f.request_id = ANY(COALESCE(v_ff, '{}')) THEN v_pct / 100 ELSE 1 END), 0)
 INTO v_rows, v_agreed_total, v_weight_total
 FROM public.dispatch_request_freight f LEFT JOIN public.dispatch_request_freight_stages st ON st.dispatch_id = f.dispatch_id AND st.request_id = f.request_id
 WHERE f.dispatch_id = p_dispatch_id AND f.status <> 'LIBERADO';
 IF v_rows > 0 AND (v_agreed_total = 0 OR NOT EXISTS (SELECT 1 FROM public.dispatch_request_freight f WHERE f.dispatch_id = p_dispatch_id
     AND f.status <> 'LIBERADO' AND f.request_id = ANY(COALESCE(v_ff, '{}')) AND f.amount_pen > 0)) THEN
  v_ff := NULL; v_ff_note := NULL; v_weight_total := v_agreed_total;
 END IF;
 IF v_rows = 0 AND v_ff IS NOT NULL THEN
  SELECT count(*) INTO v_stops FROM public.dispatch_requests WHERE dispatch_id = p_dispatch_id;
  IF COALESCE(v_stops, 0) = 0 OR v_agreed <= 0 THEN v_ff := NULL; v_ff_note := NULL; END IF;
 END IF;
 IF v_as_planned THEN
  v_base := CASE WHEN v_ff IS NULL THEN v_agreed
                 WHEN v_rows > 0 THEN round(v_agreed * v_weight_total / v_agreed_total, 2)
                 ELSE round(v_agreed * (1 - cardinality(v_ff)::numeric / v_stops * (1 - v_pct / 100)), 2) END;
 ELSE
  v_base := NULLIF(p->>'base_pen','')::numeric;
 END IF;
 IF v_ff IS NOT NULL AND v_reason IS NULL THEN v_reason := 'Falso flete ' || trim(to_char(v_pct, 'FM990.##')) || ' %: ' || v_ff_note; END IF;
 IF v_base IS NULL OR v_base < 0 OR v_base > 10000000 OR v_base <> round(v_base, 2) THEN
  RAISE EXCEPTION 'Indique el flete ejecutado (dos decimales)';
 END IF;
 IF v_extras < 0 OR v_extras > 10000000 OR v_extras <> round(v_extras, 2) THEN RAISE EXCEPTION 'Adicionales inválidos (dos decimales)'; END IF;
 v_final := v_base + v_extras;
 IF (public.economic_deviation(v_agreed, v_final) OR v_extras > 0) AND (v_reason IS NULL OR length(v_reason) < 5) THEN
  RAISE EXCEPTION 'Justifique la diferencia con el flete acordado (S/ % → S/ %)', v_agreed, v_final;
 END IF;
 IF length(COALESCE(v_reason,'')) > 1000 THEN RAISE EXCEPTION 'Motivo demasiado extenso'; END IF;

 -- Rutas mixtas: el final se imputa por OT sin duplicar (suma exacta)
 IF v_rows > 0 THEN
  IF v_manual THEN
   FOR e IN SELECT value FROM jsonb_array_elements(p->'allocation') LOOP
    IF NOT EXISTS (SELECT 1 FROM public.dispatch_request_freight WHERE dispatch_id = p_dispatch_id AND request_id = NULLIF(e->>'request_id','')::uuid AND status <> 'LIBERADO') THEN
     RAISE EXCEPTION 'El servicio del reparto no pertenece a esta ruta';
    END IF;
    v_share := NULLIF(e->>'final_pen','')::numeric;
    IF v_share IS NULL OR v_share < 0 OR v_share <> round(v_share, 2) OR v_alloc ? (e->>'request_id') THEN RAISE EXCEPTION 'Reparto del flete final inválido'; END IF;
    v_alloc := v_alloc || jsonb_build_object(e->>'request_id', v_share); v_sum := v_sum + v_share;
   END LOOP;
   IF (SELECT count(*) FROM jsonb_object_keys(v_alloc)) <> v_rows OR v_sum <> v_final THEN
    RAISE EXCEPTION 'El reparto por OT debe cubrir todos los servicios y sumar el flete final (S/ %)', v_final;
   END IF;
  ELSE
   -- Proporcional a lo acordado por OT (el falso flete pesa su porcentaje); el redondeo queda en el último servicio
   v_left := v_final;
   FOR r IN SELECT f.request_id, COALESCE(st.agreed_pen, f.amount_pen)
                   * CASE WHEN f.request_id = ANY(COALESCE(v_ff, '{}')) THEN v_pct / 100 ELSE 1 END AS agreed
            FROM public.dispatch_request_freight f
            LEFT JOIN public.dispatch_request_freight_stages st ON st.dispatch_id = f.dispatch_id AND st.request_id = f.request_id
            WHERE f.dispatch_id = p_dispatch_id AND f.status <> 'LIBERADO' ORDER BY f.contract_id, f.request_id LOOP
    v_i := v_i + 1;
    v_share := CASE WHEN v_i = v_rows THEN v_left
                    WHEN v_weight_total > 0 THEN round(v_final * r.agreed / v_weight_total, 2) ELSE round(v_final / v_rows, 2) END;
    v_alloc := v_alloc || jsonb_build_object(r.request_id::text, v_share); v_left := v_left - v_share;
   END LOOP;
  END IF;
  INSERT INTO public.dispatch_request_freight_stages(dispatch_id, request_id, agreed_pen, final_pen, false_freight_pct, false_freight_note)
  SELECT f.dispatch_id, f.request_id, f.amount_pen, (v_alloc->>(f.request_id::text))::numeric,
         CASE WHEN f.request_id = ANY(COALESCE(v_ff, '{}')) THEN v_pct END,
         CASE WHEN f.request_id = ANY(COALESCE(v_ff, '{}')) THEN (SELECT x.label FROM public.economic_false_freight_stops(p_dispatch_id) x WHERE x.request_id = f.request_id) END
  FROM public.dispatch_request_freight f WHERE f.dispatch_id = p_dispatch_id AND f.status <> 'LIBERADO'
  ON CONFLICT (dispatch_id, request_id) DO UPDATE SET final_pen = EXCLUDED.final_pen, false_freight_pct = EXCLUDED.false_freight_pct,
   false_freight_note = EXCLUDED.false_freight_note, updated_at = now();
 END IF;

 INSERT INTO public.dispatch_freight_stages(dispatch_id, agreed_pen, base_pen, extras_pen, final_pen, executed_as_planned, final_reason, final_by, final_at,
   false_freight_pct, false_freight_note)
 VALUES (p_dispatch_id, v_agreed, v_base, v_extras, v_final, v_as_planned, v_reason, auth.uid(), now(),
   CASE WHEN v_ff IS NOT NULL THEN v_pct END, v_ff_note)
 ON CONFLICT (dispatch_id) DO UPDATE SET agreed_pen = COALESCE(dispatch_freight_stages.agreed_pen, EXCLUDED.agreed_pen), base_pen = EXCLUDED.base_pen,
  extras_pen = EXCLUDED.extras_pen, final_pen = EXCLUDED.final_pen, executed_as_planned = EXCLUDED.executed_as_planned,
  final_reason = EXCLUDED.final_reason, final_by = EXCLUDED.final_by, final_at = EXCLUDED.final_at,
  false_freight_pct = EXCLUDED.false_freight_pct, false_freight_note = EXCLUDED.false_freight_note, updated_at = now();
 INSERT INTO public.service_cost_events(service_kind, dispatch_id, contract_id, concept, stage, old_amount, new_amount, new_status, detail, reason, created_by)
 VALUES ('FLETE', p_dispatch_id, d.contract_id, 'FLETE', 'FINAL', s.final_pen, v_final, d.status,
  jsonb_build_object('agreed_pen', v_agreed, 'base_pen', v_base, 'extras_pen', v_extras, 'executed_as_planned', v_as_planned, 'allocation', v_alloc,
   'false_freight_pct', CASE WHEN v_ff IS NOT NULL THEN v_pct END, 'false_freight', v_ff_note),
  v_reason, auth.uid());
 RETURN jsonb_build_object('success', true, 'agreed_pen', v_agreed, 'final_pen', v_final, 'difference_pen', v_final - v_agreed, 'allocation', v_alloc,
  'false_freight', v_ff_note);
EXCEPTION WHEN raise_exception THEN
 RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END $function$;

-- La flota propia con falso flete no se confirma sola: queda para «Conforme» en Costos por ruta, que aplica el porcentaje.
CREATE OR REPLACE FUNCTION public.economic_auto_close(p_dispatch_id uuid)
 RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d record; s record; v_from text; v_to text; v_own boolean; v_mixed boolean; v_done text := NULL; v_not_run boolean; v_false boolean;
 v_reason text := 'Flete de flota propia confirmado automáticamente al liberar la unidad';
BEGIN
 SELECT x.id, x.status, x.contract_id, COALESCE(x.freight_cost, 0) AS freight_cost,
   COALESCE(to_jsonb(x)->>'modalidad', CASE WHEN NULLIF(to_jsonb(x)->>'carrier_id', '') IS NOT NULL THEN 'TERCERO' ELSE 'PROPIA' END) AS modalidad
 INTO d FROM public.dispatches x WHERE x.id = p_dispatch_id;
 IF NOT FOUND OR d.status NOT IN ('RETORNO_COMPLETADO','CIERRE_OPERATIVO','LIQUIDADO','CERRADO') THEN RETURN NULL; END IF;
 v_own := d.modalidad <> 'TERCERO';
 v_mixed := EXISTS (SELECT 1 FROM public.dispatch_request_freight WHERE dispatch_id = p_dispatch_id AND status <> 'LIBERADO');
 -- Cierre operativo manual desde PROGRAMADO = el servicio no salió: no hay ejecución que confirmar; se decide en Cierre económico
 v_not_run := EXISTS (SELECT 1 FROM public.dispatch_events e WHERE e.dispatch_id = p_dispatch_id AND e.event_type = 'CIERRE_OPERATIVO_MANUAL'
   AND to_jsonb(e)->'payload'->>'previous_status' = 'PROGRAMADO');
 -- Falso flete pendiente de aplicar (solo si la parada tiene flete)
 v_false := EXISTS (SELECT 1 FROM public.economic_false_freight_stops(p_dispatch_id) f
   WHERE (v_mixed AND EXISTS (SELECT 1 FROM public.dispatch_request_freight r WHERE r.dispatch_id = p_dispatch_id AND r.request_id = f.request_id
            AND r.status <> 'LIBERADO' AND r.amount_pen > 0))
      OR (NOT v_mixed AND d.freight_cost > 0));

 -- C · flete propio: final = vigente (ya consumido por la partida), aplicado y aprobado
 IF v_own AND NOT v_not_run AND NOT v_false THEN
  SELECT * INTO s FROM public.dispatch_freight_stages WHERE dispatch_id = p_dispatch_id FOR UPDATE;
  IF v_mixed THEN
   INSERT INTO public.dispatch_request_freight_stages(dispatch_id, request_id, agreed_pen, final_pen, final_applied_pen, econ_status, econ_approved_at)
   SELECT f.dispatch_id, f.request_id, f.amount_pen, f.amount_pen, f.amount_pen, 'APROBADO', now()
   FROM public.dispatch_request_freight f WHERE f.dispatch_id = p_dispatch_id AND f.status <> 'LIBERADO'
   ON CONFLICT (dispatch_id, request_id) DO UPDATE SET final_pen = EXCLUDED.final_pen, final_applied_pen = EXCLUDED.final_applied_pen,
     econ_status = 'APROBADO', econ_approved_at = now(), updated_at = now()
   WHERE dispatch_request_freight_stages.final_pen IS NULL AND dispatch_request_freight_stages.econ_status IS NULL;
  END IF;
  IF (d.freight_cost > 0 OR COALESCE(s.agreed_pen, 0) > 0) AND s.final_pen IS NULL THEN
   INSERT INTO public.dispatch_freight_stages(dispatch_id, agreed_pen, base_pen, extras_pen, final_pen, executed_as_planned, final_reason, final_at,
     final_applied_pen, econ_status, econ_approved_at)
   VALUES (p_dispatch_id, d.freight_cost, d.freight_cost, 0, d.freight_cost, true, v_reason, now(), d.freight_cost, 'APROBADO', now())
   ON CONFLICT (dispatch_id) DO UPDATE SET base_pen = EXCLUDED.base_pen, extras_pen = 0, final_pen = EXCLUDED.final_pen, executed_as_planned = true,
     final_reason = EXCLUDED.final_reason, final_at = now(), final_applied_pen = EXCLUDED.final_applied_pen, econ_status = 'APROBADO', econ_approved_at = now(), updated_at = now();
   INSERT INTO public.service_cost_events(service_kind, dispatch_id, contract_id, concept, stage, old_amount, new_amount, new_status, detail, reason, created_by)
   VALUES ('FLETE', p_dispatch_id, d.contract_id, 'FLETE', 'FINAL', NULL, d.freight_cost, d.status,
    jsonb_build_object('automatico', true, 'modalidad', d.modalidad, 'agreed_pen', s.agreed_pen), v_reason, auth.uid());
   v_done := 'FLETE_PROPIO';
  END IF;
 END IF;

 -- B y estado de la ruta: solo se actualiza un cierre que nadie ha trabajado todavía
 INSERT INTO public.economic_closures(dispatch_id) VALUES (p_dispatch_id) ON CONFLICT (dispatch_id) DO NOTHING;
 SELECT status INTO v_from FROM public.economic_closures WHERE dispatch_id = p_dispatch_id FOR UPDATE;
 IF v_from <> 'PENDIENTE' THEN RETURN v_from; END IF;
 v_to := CASE WHEN jsonb_array_length(public.economic_route_items(p_dispatch_id)) = 0 THEN 'NO_APLICA' ELSE public.economic_route_derive(p_dispatch_id) END;
 IF v_to IS DISTINCT FROM v_from THEN
  UPDATE public.economic_closures SET status = v_to, updated_at = now(),
   closed_at = CASE WHEN v_to IN ('CERRADO','NO_APLICA') THEN now() END,
   observation = CASE v_to WHEN 'NO_APLICA' THEN 'Ruta sin costos: no requiere cierre económico' ELSE observation END
  WHERE dispatch_id = p_dispatch_id;
  INSERT INTO public.economic_closure_events(dispatch_id, action, from_status, to_status, reason, detail, created_by)
  VALUES (p_dispatch_id, 'AUTOMATICO', v_from, v_to,
   CASE v_to WHEN 'NO_APLICA' THEN 'Ruta sin costos: no requiere cierre económico' ELSE v_reason END,
   jsonb_build_object('criterio', CASE v_to WHEN 'NO_APLICA' THEN 'SIN_COSTO' ELSE COALESCE(v_done, 'ESTADO') END), auth.uid());
 END IF;
 RETURN v_to;
END $function$;

-- El falso flete siempre lo aprueba quien tiene Cierre económico (con «Conforme» de otro usuario pasa a «Por aprobar»).
CREATE OR REPLACE FUNCTION public.economic_settle(p_dispatch_id uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE i jsonb; v_res jsonb; v_approver boolean := public.has_tms_permission('cierre-economico'); v_freight_extras numeric;
 v_approved jsonb := '[]'::jsonb; v_review jsonb := '[]'::jsonb; v_deltas jsonb := '{}'::jsonb; k text; v_dev boolean;
BEGIN
 SELECT COALESCE(extras_pen, 0) INTO v_freight_extras FROM public.dispatch_freight_stages WHERE dispatch_id = p_dispatch_id;
 FOR i IN SELECT value FROM jsonb_array_elements(public.economic_route_items(p_dispatch_id)) WHERE value->>'status' = 'VALIDADO' LOOP
  v_dev := public.economic_deviation((i->>'agreed_pen')::numeric, (i->>'final_pen')::numeric)
   OR COALESCE((i->>'extras_pen')::numeric, 0) > 0 OR (i->>'kind' = 'FLETE' AND COALESCE(v_freight_extras, 0) > 0)
   OR i->>'false_freight_pct' IS NOT NULL;
  IF v_approver OR NOT v_dev THEN
   v_res := public.economic_item_set(p_dispatch_id, i->>'key', 'APROBAR', NULL);
   v_approved := v_approved || jsonb_build_array(v_res->>'label');
   FOR k IN SELECT jsonb_object_keys(v_res->'budget_delta_by_contract') LOOP
    v_deltas := jsonb_set(v_deltas, ARRAY[k], to_jsonb(COALESCE((v_deltas->>k)::numeric, 0) + (v_res->'budget_delta_by_contract'->>k)::numeric));
   END LOOP;
  ELSE
   v_res := public.economic_item_set(p_dispatch_id, i->>'key', 'ENVIAR', NULL);
   v_review := v_review || jsonb_build_array(v_res->>'label');
  END IF;
 END LOOP;
 RETURN jsonb_build_object('approved', v_approved, 'review', v_review, 'budget_delta_by_contract', v_deltas);
END $function$;

-- Ítems de Costos por ruta: marca de falso flete
CREATE OR REPLACE FUNCTION public.economic_route_items(p_dispatch_id uuid)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d record; s record; v_items jsonb; v_freight jsonb := '[]'::jsonb; v_carrier text; v_agreed numeric; v_own boolean;
BEGIN
 SELECT x.id, COALESCE(x.freight_cost, 0) AS freight_cost, to_jsonb(x)->>'modalidad' AS modalidad, NULLIF(to_jsonb(x)->>'carrier_id','')::uuid AS carrier_id
 INTO d FROM public.dispatches x WHERE x.id = p_dispatch_id;
 IF NOT FOUND THEN RETURN '[]'::jsonb; END IF;
 v_own := COALESCE(d.modalidad, CASE WHEN d.carrier_id IS NOT NULL THEN 'TERCERO' ELSE 'PROPIA' END) <> 'TERCERO';
 SELECT * INTO s FROM public.dispatch_freight_stages WHERE dispatch_id = p_dispatch_id;
 IF d.modalidad = 'TERCERO' AND d.carrier_id IS NOT NULL THEN
  SELECT to_jsonb(c)->>'business_name' INTO v_carrier FROM public.carriers c WHERE c.id = d.carrier_id;
 END IF;
 v_carrier := COALESCE(v_carrier, CASE WHEN d.modalidad = 'TERCERO' THEN 'Transportista tercero' ELSE 'JRM (flota propia)' END);

 IF EXISTS (SELECT 1 FROM public.dispatch_request_freight WHERE dispatch_id = p_dispatch_id) THEN
  -- Flota propia sin flete (p. ej. recojo con flota propia, que no se valoriza): queda en S/ 0 sin pedir confirmación
  SELECT COALESCE(jsonb_agg(CASE WHEN v_own AND COALESCE(st.agreed_pen, f.amount_pen, 0) = 0 AND COALESCE(st.final_pen, 0) = 0
       AND COALESCE(st.econ_status, '') NOT IN ('OBSERVADO','EN_REVISION') THEN x.item || jsonb_build_object('final_pen', 0, 'status', 'APROBADO', 'auto', true,
       'reason', 'Flota propia sin flete: no se valoriza', 'validated_by', 'Automático') ELSE x.item END ORDER BY t.request_number), '[]'::jsonb)
  INTO v_freight
  FROM public.dispatch_request_freight f JOIN public.transport_requests t ON t.id = f.request_id
  LEFT JOIN public.dispatch_request_freight_stages st ON st.dispatch_id = f.dispatch_id AND st.request_id = f.request_id
  CROSS JOIN LATERAL (SELECT jsonb_build_object('key', 'F:' || f.request_id, 'kind', 'FLETE', 'id', f.request_id, 'concept', 'FLETE',
     'request_number', t.request_number, 'contract_id', f.contract_id, 'contract_code', (SELECT c.code FROM public.contracts c WHERE c.id = f.contract_id),
     'origin', 'PROGRAMACION', 'supplier', v_carrier,
     'referential_pen', COALESCE(public.request_referential_freight(t.id), 0),
     'agreed_pen', COALESCE(st.agreed_pen, f.amount_pen), 'final_pen', st.final_pen, 'extras_pen', NULL,
     'billing_unit', NULL, 'executed_qty', NULL, 'billable_qty', NULL, 'reason', s.final_reason,
     'validated_at', CASE WHEN st.final_pen IS NOT NULL THEN s.final_at END,
     'validated_by', CASE WHEN st.final_pen IS NOT NULL THEN public.economic_user_name(s.final_by) END,
     'applied_pen', COALESCE(st.final_applied_pen, f.amount_pen), 'observation', st.econ_observation,
     'approved_at', st.econ_approved_at, 'approved_by', public.economic_user_name(st.econ_approved_by),
     'false_freight_pct', st.false_freight_pct, 'false_freight_note', st.false_freight_note,
     'status', public.economic_item_status(st.econ_status, st.final_pen)) AS item) x
  WHERE f.dispatch_id = p_dispatch_id AND f.status <> 'LIBERADO';
 ELSE
  v_agreed := COALESCE(s.agreed_pen, d.freight_cost);
  IF v_agreed > 0 OR d.freight_cost > 0 OR s.final_pen IS NOT NULL THEN
   v_freight := jsonb_build_array(jsonb_build_object('key', 'F:' || p_dispatch_id, 'kind', 'FLETE', 'id', NULL, 'concept', 'FLETE',
    'request_number', (SELECT string_agg(t.request_number::text, ', ' ORDER BY t.request_number) FROM public.dispatch_requests dr
       JOIN public.transport_requests t ON t.id = dr.transport_request_id WHERE dr.dispatch_id = p_dispatch_id),
    'contract_id', (SELECT x.contract_id FROM public.dispatches x WHERE x.id = p_dispatch_id),
    'contract_code', (SELECT c.code FROM public.dispatches x JOIN public.contracts c ON c.id = x.contract_id WHERE x.id = p_dispatch_id),
    'origin', 'PROGRAMACION', 'supplier', v_carrier,
    'referential_pen', (SELECT COALESCE(sum(COALESCE(public.request_referential_freight(t.id), 0)), 0)
       FROM public.dispatch_requests dr JOIN public.transport_requests t ON t.id = dr.transport_request_id WHERE dr.dispatch_id = p_dispatch_id),
    'agreed_pen', v_agreed, 'final_pen', s.final_pen, 'extras_pen', s.extras_pen,
    'billing_unit', NULL, 'executed_qty', NULL, 'billable_qty', NULL, 'reason', s.final_reason,
    'validated_at', s.final_at, 'validated_by', public.economic_user_name(s.final_by),
    'applied_pen', COALESCE(s.final_applied_pen, d.freight_cost), 'observation', s.econ_observation,
    'approved_at', s.econ_approved_at, 'approved_by', public.economic_user_name(s.econ_approved_by),
    'false_freight_pct', s.false_freight_pct, 'false_freight_note', s.false_freight_note,
    'status', public.economic_item_status(s.econ_status, s.final_pen)));
  END IF;
 END IF;

 SELECT COALESCE(jsonb_agg(jsonb_build_object('key', 'S:' || u.id, 'kind', 'SERVICIO', 'id', u.id, 'concept', u.concept,
    'request_number', t.request_number, 'contract_id', u.contract_id, 'contract_code', (SELECT c.code FROM public.contracts c WHERE c.id = u.contract_id),
    'origin', u.origin, 'supplier', COALESCE(sp.business_name, u.provider_name),
    'referential_pen', COALESCE(u.estimated_pen, 0), 'agreed_pen', COALESCE(u.planned_pen, u.estimated_pen, 0), 'final_pen', u.final_pen,
    'extras_pen', u.final_extras_pen, 'billing_unit', u.billing_unit, 'executed_qty', u.final_executed_qty, 'billable_qty', u.final_billable_qty,
    'reason', u.final_reason, 'validated_at', u.final_validated_at, 'validated_by', public.economic_user_name(u.final_validated_by),
    'applied_pen', CASE WHEN u.status = 'CONSUMIDO' THEN u.actual_pen END, 'caja_pen', u.caja_pen, 'observation', u.econ_observation,
    'approved_at', u.econ_approved_at, 'approved_by', public.economic_user_name(u.econ_approved_by),
    'status', public.economic_item_status(u.econ_status, CASE WHEN u.final_validated_at IS NOT NULL THEN u.final_pen END))
    ORDER BY t.request_number, u.concept), '[]'::jsonb)
 INTO v_items
 FROM public.transport_unloading_costs u JOIN public.transport_requests t ON t.id = u.transport_request_id
 LEFT JOIN public.suppliers sp ON sp.id = u.supplier_id
 WHERE u.dispatch_id = p_dispatch_id AND u.status IN ('PLANIFICADO','CONSUMIDO');
 RETURN v_freight || v_items;
END $function$;

-- ── R4: «sustento pendiente» en los chequeos de cierre (Torre de Control lo muestra como etiqueta) ─────────────────
-- Paradas de una ruta cerrada sin conformidad validada, sin rechazo total y sin conformidad rechazada.
CREATE OR REPLACE FUNCTION public.dispatch_pending_evidence(p_dispatch_id uuid)
 RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT count(*)::int FROM public.dispatch_requests dr
 LEFT JOIN public.delivery_conformities c ON c.dispatch_id = dr.dispatch_id AND c.request_id = dr.transport_request_id
 WHERE dr.dispatch_id = p_dispatch_id AND dr.status <> 'ENTREGADO' AND NOT public.delivery_rejected(dr.dispatch_id, dr.transport_request_id)
   AND c.state IS DISTINCT FROM 'RECHAZADA' AND public.delivery_required(dr.dispatch_id, dr.transport_request_id)
$function$;

CREATE OR REPLACE FUNCTION public.dispatch_closure_checks(p_dispatch_id uuid)
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT jsonb_build_object(
  'operativo', jsonb_build_object('ok', d.status IN ('LIQUIDADO','CERRADO'), 'status', d.status,
    'sustento_pendiente', CASE WHEN d.status IN ('LIQUIDADO','CERRADO') THEN public.dispatch_pending_evidence(d.id) ELSE 0 END),
  'documentario', jsonb_build_object('ok', doc.status = 'COMPLETO', 'status', doc.status, 'pending', doc.pending),
  'economico', jsonb_build_object('ok', eco IN ('CERRADO','NO_APLICA'), 'status', eco),
  'caja', jsonb_build_object('ok', caja.n = 0, 'pending', caja.n, 'pending_pen', caja.pen),
  'ready', d.status IN ('LIQUIDADO','CERRADO') AND doc.status = 'COMPLETO' AND eco IN ('CERRADO','NO_APLICA') AND caja.n = 0,
  'final', (SELECT jsonb_build_object('closed_at', f.closed_at, 'closed_by', public.economic_user_name(f.closed_by), 'exception', f.exception, 'note', f.note)
     FROM public.dispatch_final_closures f WHERE f.dispatch_id = d.id))
 FROM public.dispatches d
 CROSS JOIN LATERAL (SELECT public.economic_documentary_status(d.id) AS status,
   (SELECT count(*) FROM public.documentary_closures c WHERE c.dispatch_id = d.id AND c.status <> 'COMPLETO') AS pending) doc
 CROSS JOIN LATERAL public.economic_closure_status(d.id) AS eco
 CROSS JOIN LATERAL (SELECT count(*) AS n, COALESCE(sum(e.amount), 0) AS pen FROM public.dispatch_expenses e
   WHERE e.dispatch_id = d.id AND e.status IN ('PENDIENTE','OBSERVADO')) caja
 WHERE d.id = p_dispatch_id
$function$;

-- ── R9: conformidad rechazada después del cierre → la solicitud vuelve a «aprobada» para reprogramarse ───────────
-- El costo del viaje no se revierte solo: se ajusta en Costos por ruta (flete final con motivo). La aprobación original
-- se conserva, por eso el cambio no pasa por la guarda de aprobación (se hace sin sesión, dentro de este disparador).
CREATE OR REPLACE FUNCTION public.delivery_conformity_rejected_after_close()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d record; t record; v_claims text; v_sub text;
BEGIN
 IF NEW.state IS DISTINCT FROM 'RECHAZADA' OR OLD.state IS NOT DISTINCT FROM NEW.state THEN RETURN NULL; END IF;
 SELECT x.id, x.status, x.dispatch_number INTO d FROM public.dispatches x WHERE x.id = NEW.dispatch_id;
 IF NOT FOUND OR d.status NOT IN ('LIQUIDADO','CERRADO') THEN RETURN NULL; END IF;
 IF EXISTS (SELECT 1 FROM public.dispatch_requests dr WHERE dr.dispatch_id = NEW.dispatch_id AND dr.transport_request_id = NEW.request_id AND dr.status = 'ENTREGADO') THEN
  RETURN NULL;
 END IF;
 SELECT id, status, request_number, approved_at INTO t FROM public.transport_requests WHERE id = NEW.request_id FOR UPDATE;
 IF NOT FOUND OR t.status <> 'ASIGNADA' OR t.approved_at IS NULL THEN RETURN NULL; END IF;
 v_claims := current_setting('request.jwt.claims', true); v_sub := current_setting('request.jwt.claim.sub', true);
 PERFORM set_config('request.jwt.claims', '', true); PERFORM set_config('request.jwt.claim.sub', '', true);
 BEGIN
  UPDATE public.transport_requests SET status = 'APROBADA', updated_at = now() WHERE id = t.id;
 EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true); PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
  RAISE;
 END;
 PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true); PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
 INSERT INTO public.transport_request_events(request_id, actor_id, action, previous_state, next_state)
 VALUES (t.id, auth.uid(), 'STATUS_CHANGED', jsonb_build_object('status', t.status),
  jsonb_build_object('status', 'APROBADA', 'reason', 'Conformidad rechazada después del cierre de la ruta ' || d.dispatch_number));
 INSERT INTO public.dispatch_events(dispatch_id, event_type, description, created_by)
 VALUES (NEW.dispatch_id, 'SOLICITUD_DEVUELTA', 'Conformidad rechazada después del cierre: la solicitud ' || t.request_number
  || ' vuelve a aprobadas para reprogramarse. Ajuste el flete final en Costos por ruta si corresponde.', COALESCE(auth.uid()::text, 'system'));
 RETURN NULL;
END $function$;
DROP TRIGGER IF EXISTS delivery_conformity_rejected_after_close ON public.delivery_conformities;
CREATE TRIGGER delivery_conformity_rejected_after_close AFTER UPDATE OF state ON public.delivery_conformities
 FOR EACH ROW WHEN (NEW.state = 'RECHAZADA') EXECUTE FUNCTION public.delivery_conformity_rejected_after_close();

-- ── Propietario y permisos ──────────────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE f text;
BEGIN
 FOREACH f IN ARRAY ARRAY['public.economic_settings_get()', 'public.delivery_false_freight_cause(text)', 'public.dispatch_has_departure(uuid)',
   'public.economic_false_freight_stops(uuid)', 'public.delivery_guard_advance()', 'public.dispatch_route_close_preview(uuid)',
   'public.close_dispatch_route(uuid, text)', 'public.dispatch_void_not_executed(uuid, text)', 'public.close_daily_dispatch_operations(uuid)',
   'public.register_dispatch_freight_final(uuid, jsonb)', 'public.economic_auto_close(uuid)', 'public.economic_settle(uuid)',
   'public.economic_route_items(uuid)', 'public.dispatch_pending_evidence(uuid)', 'public.dispatch_closure_checks(uuid)',
   'public.delivery_conformity_rejected_after_close()'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
 END LOOP;
END $$;
-- Las funciones reemplazadas conservan sus permisos (CREATE OR REPLACE). Nueva interna: solo el servidor.
REVOKE ALL ON FUNCTION public.economic_false_freight_stops(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.economic_false_freight_stops(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.dispatch_pending_evidence(uuid), public.delivery_conformity_rejected_after_close() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dispatch_pending_evidence(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.delivery_false_freight_cause(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delivery_false_freight_cause(text) TO authenticated, service_role;
-- Llamadas desde la app
REVOKE ALL ON FUNCTION public.dispatch_route_close_preview(uuid), public.close_dispatch_route(uuid, text),
 public.dispatch_void_not_executed(uuid, text), public.dispatch_has_departure(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dispatch_route_close_preview(uuid), public.close_dispatch_route(uuid, text),
 public.dispatch_void_not_executed(uuid, text), public.dispatch_has_departure(uuid) TO authenticated, service_role;
NOTIFY pgrst, 'reload schema';

COMMIT;
