-- Odómetro completo en unidades propias (02-12-2026): ningún punto del viaje (salida, cada parada, llegada a base)
-- queda sin km. Regla aprobada por el usuario:
--   1) Manual: el conductor lo registra en la app (o la oficina, si no hay otra fuente).
--   2) GPS: si falta la lectura manual al cerrar el viaje, se calcula = odómetro base (salida registrada o la última
--      lectura de la unidad antes de salir) + km recorridos por GPS hasta ese punto.
--   3) Si existen las dos, vale la primera que se registró; la otra queda como control en la bitácora del viaje.
--   4) Sin manual ni GPS, la oficina debe ingresar el odómetro al cargar la guía o al cerrar el viaje.
--   5) Cada lectura guarda su origen (MANUAL / GPS) y el reporte FR-DT.004 lo muestra.
-- Las funciones vivas se parchan desde su definición en producción (no coincide con el repo).
BEGIN;
SET LOCAL lock_timeout = '60s';

ALTER TABLE public.dispatches ADD COLUMN IF NOT EXISTS start_odometer_source text, ADD COLUMN IF NOT EXISTS end_odometer_source text;
ALTER TABLE public.dispatch_requests ADD COLUMN IF NOT EXISTS stop_odometer_source text;

CREATE FUNCTION pg_temp.jrm_patch(p_fn regprocedure, p_from text, p_to text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE def text := pg_get_functiondef(p_fn);
BEGIN
  IF position(p_from IN def) = 0 THEN RAISE EXCEPTION '% cambió en producción: revisar esta migración (%)', p_fn, left(p_from, 80); END IF;
  EXECUTE replace(def, p_from, p_to);
END $$;

-- Odómetro base del viaje: la salida registrada; si no, la última lectura de la unidad antes de salir
CREATE OR REPLACE FUNCTION public.dispatch_odometer_base(p_dispatch uuid)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN d.start_odometer > 0 THEN d.start_odometer ELSE (
    SELECT x.v FROM (
      SELECT u.odometer v, u.captured_at t FROM public.unit_odometer_readings u
      WHERE upper(replace(u.vehicle_plate, ' ', '')) = upper(replace(d.vehicle_plate, ' ', '')) AND u.captured_at <= s.t0
      UNION ALL
      -- Llegadas manuales, de oficina o GPS: sin hora propia cuentan desde el retorno o el cierre del viaje
      SELECT p.end_odometer, coalesce(p.end_odometer_at, p.returned_at, p.gps_plant_return_at, p.operational_closed_at) FROM public.dispatches p
      WHERE p.vehicle_plate = d.vehicle_plate AND p.id <> d.id AND p.end_odometer > 0 AND coalesce(p.end_odometer_at, p.returned_at, p.gps_plant_return_at, p.operational_closed_at) <= s.t0
    ) x WHERE x.v > 0 ORDER BY x.t DESC LIMIT 1) END
  FROM public.dispatches d,
    LATERAL (SELECT coalesce((SELECT min(p.recorded_at) FROM public.route_track_points p WHERE p.dispatch_id = d.id), d.departure_time, d.scheduled_departure, now()) t0) s
  WHERE d.id = p_dispatch;
$$;

-- Completa con GPS lo que falte. Sin p_request: todo el viaje, solo si ya está cerrado (antes el conductor aún puede
-- registrar la lectura manual, que sería la primera). Con p_request: solo esa parada (carga de la guía en oficina).
CREATE OR REPLACE FUNCTION public.dispatch_odometer_gps_fill(p_dispatch uuid, p_request uuid DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE d public.dispatches%ROWTYPE; base numeric; km numeric; t_end timestamptz; s record; n int := 0;
BEGIN
  SELECT * INTO d FROM public.dispatches WHERE id = p_dispatch;
  IF d.id IS NULL OR NOT public.dispatch_is_own_unit(d) THEN RETURN 0; END IF;
  IF p_request IS NULL AND d.status NOT IN ('CIERRE_OPERATIVO','RETORNO_COMPLETADO','LIQUIDADO','CERRADO') THEN RETURN 0; END IF;
  base := public.dispatch_odometer_base(p_dispatch);
  IF base IS NULL THEN RETURN 0; END IF;
  IF p_request IS NULL AND NOT coalesce(d.start_odometer > 0, false) THEN
    UPDATE public.dispatches SET start_odometer = base, start_odometer_source = 'GPS' WHERE id = d.id; n := n + 1;
  END IF;
  FOR s IN SELECT r.transport_request_id rid, coalesce(r.gps_arrived_at, c.arrived_at) arr FROM public.dispatch_requests r
           LEFT JOIN public.delivery_conformities c ON c.dispatch_id = r.dispatch_id AND c.request_id = r.transport_request_id
           WHERE r.dispatch_id = p_dispatch AND r.stop_odometer IS NULL AND (p_request IS NULL OR r.transport_request_id = p_request) LOOP
    CONTINUE WHEN s.arr IS NULL;
    SELECT max(p.cumulative_m) INTO km FROM public.route_track_points p WHERE p.dispatch_id = p_dispatch AND p.recorded_at <= s.arr;
    CONTINUE WHEN NOT coalesce(km > 0, false);
    UPDATE public.dispatch_requests SET stop_odometer = base + round(km / 1000.0, 1), stop_odometer_source = 'GPS'
    WHERE dispatch_id = p_dispatch AND transport_request_id = s.rid AND stop_odometer IS NULL;
    n := n + 1;
  END LOOP;
  IF p_request IS NULL AND NOT coalesce(d.end_odometer > 0, false) THEN
    t_end := coalesce(d.gps_plant_return_at, d.returned_at, d.operational_closed_at, now());
    SELECT max(p.cumulative_m) INTO km FROM public.route_track_points p WHERE p.dispatch_id = p_dispatch AND p.recorded_at <= t_end;
    IF coalesce(km > 0, false) THEN
      UPDATE public.dispatches SET end_odometer = base + round(km / 1000.0, 1), end_odometer_source = 'GPS' WHERE id = d.id;
      UPDATE public.dispatches SET actual_distance_source = 'GPS' WHERE id = d.id;  -- el km del viaje sigue siendo GPS, no odómetro
      n := n + 1;
    END IF;
  END IF;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.dispatch_odometer_base(uuid), public.dispatch_odometer_gps_fill(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- Al cerrar el viaje (corte de las 00:00, cierre manual o llegada a base) se completa con GPS; nunca impide el cierre
CREATE OR REPLACE FUNCTION public.dispatch_odometer_fill_on_close()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  BEGIN PERFORM public.dispatch_odometer_gps_fill(NEW.id);
  EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'Odómetro GPS de % sin completar: %', NEW.id, SQLERRM; END;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.dispatch_odometer_fill_on_close() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS dispatch_odometer_fill_on_close ON public.dispatches;
CREATE TRIGGER dispatch_odometer_fill_on_close AFTER UPDATE OF status ON public.dispatches FOR EACH ROW
  WHEN (NEW.status IN ('CIERRE_OPERATIVO','RETORNO_COMPLETADO') AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.dispatch_odometer_fill_on_close();

-- El GPS que sincroniza tarde (sin señal) también completa los viajes ya cerrados
SELECT pg_temp.jrm_patch('public.dispatch_gps_milestones_job()'::regprocedure,
  'PERFORM public.dispatch_compute_gps_milestones(d); n := n + 1;',
  'PERFORM public.dispatch_compute_gps_milestones(d); PERFORM public.dispatch_odometer_gps_fill(d); n := n + 1;');

-- Lectura manual de la oficina (parada o llegada a base) cuando no hay lectura del conductor ni GPS
CREATE OR REPLACE FUNCTION public.dispatch_office_odometer(p_dispatch uuid, p_request uuid, p_value numeric, p_kind text DEFAULT 'LLEGADA')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE d public.dispatches%ROWTYPE; r public.dispatch_requests%ROWTYPE; v numeric := round(p_value, 1); prev numeric;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_active_tms_user() THEN RAISE EXCEPTION 'Sin sesión activa' USING ERRCODE = '42501'; END IF;
  SELECT * INTO d FROM public.dispatches WHERE id = p_dispatch FOR UPDATE;
  IF d.id IS NULL OR NOT public.can_access_site(d.site_id)
     OR NOT (public.has_tms_permission('documentario') OR public.can_operate_dispatch(d.site_id)) THEN
    RAISE EXCEPTION 'Sin permiso para registrar el odómetro de este viaje' USING ERRCODE = '42501'; END IF;
  IF NOT public.dispatch_is_own_unit(d) THEN RAISE EXCEPTION 'El odómetro se registra solo en unidades propias'; END IF;
  IF v IS NULL OR v <= 0 OR v >= 5000000 THEN RAISE EXCEPTION 'Ingrese el odómetro (km) que marca el tablero'; END IF;
  prev := public.dispatch_odometer_base(p_dispatch);
  IF p_request IS NOT NULL THEN
    SELECT * INTO r FROM public.dispatch_requests WHERE dispatch_id = p_dispatch AND transport_request_id = p_request FOR UPDATE;
    IF r.dispatch_id IS NULL THEN RAISE EXCEPTION 'La solicitud no pertenece a este despacho'; END IF;
    IF r.stop_odometer IS NOT NULL THEN  -- vale la primera lectura; esta queda como control
      INSERT INTO public.dispatch_events(dispatch_id, event_type, description, created_by)
      VALUES (p_dispatch, 'ODOMETRO_CONTROL', 'Odómetro de parada ingresado en oficina: ' || v || ' km (se mantiene ' || r.stop_odometer || ' km, ' || coalesce(r.stop_odometer_source, 'MANUAL') || ')', auth.uid()::text);
      RETURN jsonb_build_object('success', true, 'already', true, 'odometer', r.stop_odometer);
    END IF;
    SELECT x.stop_odometer INTO prev FROM public.dispatch_requests x WHERE x.dispatch_id = p_dispatch AND x.sequence_order < r.sequence_order
      AND x.stop_odometer IS NOT NULL ORDER BY x.sequence_order DESC LIMIT 1;
    prev := coalesce(prev, public.dispatch_odometer_base(p_dispatch));
    IF v < prev THEN RAISE EXCEPTION 'El odómetro de la parada (% km) no puede ser menor al anterior (% km)', v, prev; END IF;
    UPDATE public.dispatch_requests SET stop_odometer = v, stop_odometer_source = 'MANUAL', leg_odometer_km = CASE WHEN prev IS NOT NULL THEN round(v - prev, 3) END
    WHERE dispatch_id = p_dispatch AND transport_request_id = p_request;
  ELSIF upper(coalesce(p_kind, '')) = 'SALIDA' THEN
    IF d.start_odometer > 0 THEN RETURN jsonb_build_object('success', true, 'already', true, 'odometer', d.start_odometer); END IF;
    UPDATE public.dispatches SET start_odometer = v, start_odometer_source = 'MANUAL' WHERE id = d.id;
  ELSE
    IF d.end_odometer > 0 THEN
      INSERT INTO public.dispatch_events(dispatch_id, event_type, description, created_by)
      VALUES (p_dispatch, 'ODOMETRO_CONTROL', 'Odómetro de llegada ingresado en oficina: ' || v || ' km (se mantiene ' || d.end_odometer || ' km, ' || coalesce(d.end_odometer_source, 'MANUAL') || ')', auth.uid()::text);
      RETURN jsonb_build_object('success', true, 'already', true, 'odometer', d.end_odometer);
    END IF;
    IF prev IS NULL THEN RAISE EXCEPTION 'Ingrese también el odómetro de salida (km): el viaje no tiene lectura de salida ni de la unidad'; END IF;
    IF v < prev THEN RAISE EXCEPTION 'El odómetro de llegada (% km) no puede ser menor al de salida (% km)', v, prev; END IF;
    IF NOT coalesce(d.start_odometer > 0, false) THEN UPDATE public.dispatches SET start_odometer = prev, start_odometer_source = 'GPS' WHERE id = d.id; END IF;
    UPDATE public.dispatches SET end_odometer = v, end_odometer_source = 'MANUAL' WHERE id = d.id;
  END IF;
  INSERT INTO public.dispatch_events(dispatch_id, event_type, description, created_by)
  VALUES (p_dispatch, 'ODOMETRO_OFICINA', CASE WHEN p_request IS NULL AND upper(coalesce(p_kind, '')) = 'SALIDA' THEN 'Odómetro de salida ' WHEN p_request IS NULL THEN 'Odómetro de llegada ' ELSE 'Odómetro de parada ' END || v || ' km ingresado en oficina', auth.uid()::text);
  RETURN jsonb_build_object('success', true, 'odometer', v);
END $$;
REVOKE ALL ON FUNCTION public.dispatch_office_odometer(uuid, uuid, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dispatch_office_odometer(uuid, uuid, numeric, text) TO authenticated, service_role;

-- Guía cargada en oficina: sin lectura del conductor ni GPS, exige el odómetro de la parada (viajes desde el 21-11-2026)
SELECT pg_temp.jrm_patch('public.settlement_upload_document(uuid,uuid,text,text,text[],text[],uuid)'::regprocedure,
  '  -- Mismo circuito que el app: la guía queda RECIBIDA y la valida el Supervisor de Transporte.',
  '  PERFORM public.dispatch_odometer_gps_fill(p_dispatch, p_request);
  IF EXISTS (SELECT 1 FROM public.dispatches x JOIN public.dispatch_requests r ON r.dispatch_id = x.id AND r.transport_request_id = p_request
             WHERE x.id = p_dispatch AND public.dispatch_is_own_unit(x) AND r.stop_odometer IS NULL AND x.created_at >= ''2026-11-21'') THEN
   RAISE EXCEPTION ''Ingrese el odómetro en el cliente (km): el conductor no lo registró y el GPS no permite calcularlo''; END IF;
  -- Mismo circuito que el app: la guía queda RECIBIDA y la valida el Supervisor de Transporte.');

-- La salida del conductor tampoco retrocede respecto de una llegada de oficina o GPS (sin hora propia)
SELECT pg_temp.jrm_patch('public.dispatch_record_odometer(uuid,text,numeric,text,timestamptz)'::regprocedure,
  'AND x.end_odometer_at IS NOT NULL AND x.end_odometer_at <= v_at ORDER BY x.end_odometer_at DESC LIMIT 1;',
  'AND x.end_odometer > 0 AND coalesce(x.end_odometer_at, x.returned_at, x.gps_plant_return_at, x.operational_closed_at) <= v_at ORDER BY coalesce(x.end_odometer_at, x.returned_at, x.gps_plant_return_at, x.operational_closed_at) DESC LIMIT 1;');

-- Conductor: la lectura de llegada se puede registrar con el viaje cerrado; vale la primera (la otra queda de control)
-- y no puede superar la salida del viaje siguiente de la misma unidad.
SELECT pg_temp.jrm_patch('public.dispatch_record_odometer(uuid,text,numeric,text,timestamptz)'::regprocedure,
  '    IF d.end_odometer_at IS NOT NULL THEN RETURN jsonb_build_object(''success'', true, ''already'', true); END IF;',
  '    IF d.end_odometer_at IS NOT NULL OR d.end_odometer_source IS NOT NULL THEN
      IF d.end_odometer IS DISTINCT FROM v THEN
        INSERT INTO public.dispatch_events(dispatch_id, event_type, description, created_by)
        VALUES (d.id, ''ODOMETRO_CONTROL'', ''Odómetro de llegada del conductor: '' || v || '' km (se mantiene '' || d.end_odometer || '' km, '' || coalesce(d.end_odometer_source, ''MANUAL'') || '')'', auth.uid()::text);
      END IF;
      RETURN jsonb_build_object(''success'', true, ''already'', true);
    END IF;
    SELECT x.start_odometer INTO v_prev FROM public.dispatches x WHERE x.vehicle_plate = d.vehicle_plate AND x.id <> d.id
      AND x.start_odometer_at > coalesce(d.start_odometer_at, d.departure_time, d.created_at) ORDER BY x.start_odometer_at LIMIT 1;
    IF v_prev IS NOT NULL AND v > v_prev THEN
      RAISE EXCEPTION ''El odómetro de llegada (% km) supera la salida del viaje siguiente de la unidad (% km)'', v, v_prev; END IF;');

SELECT pg_temp.jrm_patch('public.dispatch_odometer_state(uuid)'::regprocedure,
  '''start_odometer'', CASE WHEN d.start_odometer_at IS NOT NULL THEN d.start_odometer END',
  '''start_odometer'', CASE WHEN d.start_odometer_at IS NOT NULL OR d.start_odometer_source IS NOT NULL THEN d.start_odometer END, ''start_source'', coalesce(d.start_odometer_source, CASE WHEN d.start_odometer_at IS NOT NULL THEN ''MANUAL'' END)');
SELECT pg_temp.jrm_patch('public.dispatch_odometer_state(uuid)'::regprocedure,
  '''end_odometer'', CASE WHEN d.end_odometer_at IS NOT NULL THEN d.end_odometer END',
  '''end_odometer'', CASE WHEN d.end_odometer_at IS NOT NULL OR d.end_odometer_source IS NOT NULL THEN d.end_odometer END, ''end_source'', coalesce(d.end_odometer_source, CASE WHEN d.end_odometer_at IS NOT NULL THEN ''MANUAL'' END)');

-- Entrega del conductor: si la parada ya tiene lectura (p. ej. GPS) vale esa; la del conductor queda de control.
-- Una guía reenviada sin odómetro se acepta cuando la parada ya lo tiene.
SELECT pg_temp.jrm_patch('public.delivery_submit_driver_with_odometer(uuid,uuid,text[],text,text,text,uuid,timestamptz,numeric,text)'::regprocedure,
  '  IF p_odometer IS NULL OR p_odometer<=0 OR p_odometer>=5000000 THEN',
  '  IF p_odometer IS NULL AND EXISTS (SELECT 1 FROM public.dispatch_requests x WHERE x.dispatch_id=p_dispatch AND x.transport_request_id=p_request AND x.stop_odometer IS NOT NULL) THEN
    RETURN public.delivery_submit_driver(p_dispatch,p_request,p_photos,p_received,p_note,p_guide,p_operation,p_captured);
  END IF;
  IF p_odometer IS NULL OR p_odometer<=0 OR p_odometer>=5000000 THEN');
SELECT pg_temp.jrm_patch('public.delivery_submit_driver_with_odometer(uuid,uuid,text[],text,text,text,uuid,timestamptz,numeric,text)'::regprocedure,
  '    RETURN result;
  END IF;
',
  '    RETURN result;
  END IF;
  IF stop.stop_odometer IS NOT NULL THEN
    IF stop.stop_odometer IS DISTINCT FROM p_odometer THEN
      INSERT INTO public.dispatch_events(dispatch_id,event_type,description,created_by)
      VALUES (p_dispatch,''ODOMETRO_CONTROL'',''Odómetro de parada del conductor: ''||p_odometer||'' km (se mantiene ''||stop.stop_odometer||'' km, ''||COALESCE(stop.stop_odometer_source,''MANUAL'')||'')'',auth.uid()::text);
    END IF;
    RETURN result;
  END IF;
');
SELECT pg_temp.jrm_patch('public.delivery_submit_driver_with_odometer(uuid,uuid,text[],text,text,text,uuid,timestamptz,numeric,text)'::regprocedure,
  'stop_odometer_at=p_captured,stop_odometer_flag=v_flag,', 'stop_odometer_at=p_captured,stop_odometer_flag=v_flag,stop_odometer_source=''MANUAL'',');

-- La app sabe qué paradas ya tienen odómetro (para pedirlo en la guía tardía solo si falta)
SELECT pg_temp.jrm_patch('public.get_active_trip_context()'::regprocedure,
  '''arrived_at'', c.arrived_at, ''arrival_source'', c.arrival_source,',
  '''arrived_at'', c.arrived_at, ''arrival_source'', c.arrival_source,
    ''stop_odometer'', (SELECT x.stop_odometer FROM public.dispatch_requests x WHERE x.dispatch_id=v_trip AND x.transport_request_id=NULLIF(s->>''transport_request_id'','''')::uuid),');

-- Reporte FR-DT.004: el km en el cliente calculado por GPS (guardado o estimado) se marca como GPS
SELECT pg_temp.jrm_patch('public.fr_dt_004_report(date,date,text,text)'::regprocedure,
  'r.stop_odometer, r.document_number doc_parada,',
  'r.stop_odometer, r.stop_odometer_source, r.document_number doc_parada,');
SELECT pg_temp.jrm_patch('public.fr_dt_004_report(date,date,text,text)'::regprocedure,
  'CASE WHEN s.stop_odometer > 0 THEN ''ODOMETRO'' WHEN',
  'CASE WHEN s.stop_odometer > 0 THEN CASE WHEN s.stop_odometer_source = ''GPS'' THEN ''GPS'' ELSE ''ODOMETRO'' END WHEN');

-- Cierre operativo manual: exige el odómetro de llegada cuando no hay lectura del conductor ni GPS
DROP FUNCTION public.manual_close_dispatch_operations(uuid, text);
CREATE FUNCTION public.manual_close_dispatch_operations(p_dispatch uuid, p_reason text, p_end_odometer numeric DEFAULT NULL, p_start_odometer numeric DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $function$
DECLARE d public.dispatches%ROWTYPE; reason text := regexp_replace(COALESCE(p_reason,''),'^\s+|\s+$','','g'); prior_flag text;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_active_tms_user() THEN RAISE EXCEPTION 'Sin sesión activa' USING ERRCODE='42501'; END IF;
 IF length(reason) NOT BETWEEN 10 AND 500 THEN RAISE EXCEPTION 'Explique el motivo del cierre entre 10 y 500 caracteres'; END IF;
 SELECT * INTO d FROM public.dispatches WHERE id=p_dispatch FOR UPDATE;
 IF d.id IS NULL OR d.site_id IS NULL OR NOT public.can_operate_dispatch(d.site_id) OR NOT public.delivery_can_read(d.id) THEN
  RAISE EXCEPTION 'Sin permiso para cerrar operativamente esta ruta' USING ERRCODE='42501';
 END IF;
 IF d.status IN ('CIERRE_OPERATIVO','RETORNO_COMPLETADO','LIQUIDADO','CERRADO') THEN
  RETURN jsonb_build_object('success',true,'already_closed',true,'status',d.status);
 END IF;
 IF d.status NOT IN ('PROGRAMADO','EN_CURSO','EN RUTA','ESPERANDO_AUTORIZACION','RETORNO','ENTREGADO') THEN
  RAISE EXCEPTION 'Esta ruta no permite cierre operativo manual';
 END IF;
 prior_flag:=COALESCE(current_setting('jrm.cierre_operativo_manual',true),'off');
 PERFORM set_config('jrm.cierre_operativo_manual','on',true);
 BEGIN
  UPDATE public.dispatches SET status='CIERRE_OPERATIVO' WHERE id=p_dispatch;
  PERFORM set_config('jrm.cierre_operativo_manual',prior_flag,true);
 EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('jrm.cierre_operativo_manual',prior_flag,true);
  RAISE;
 END;
 -- El cierre ya completó con GPS lo posible; si aún falta la llegada, la ingresa la oficina
 IF p_start_odometer IS NOT NULL THEN PERFORM public.dispatch_office_odometer(p_dispatch, NULL, p_start_odometer, 'SALIDA'); END IF;
 IF p_end_odometer IS NOT NULL THEN PERFORM public.dispatch_office_odometer(p_dispatch, NULL, p_end_odometer); END IF;
 IF EXISTS (SELECT 1 FROM public.dispatches x WHERE x.id=p_dispatch AND public.dispatch_is_own_unit(x) AND NOT COALESCE(x.end_odometer > 0, false)) THEN
  RAISE EXCEPTION 'Ingrese el odómetro de llegada (km): el conductor no lo registró y el GPS no permite calcularlo';
 END IF;
 INSERT INTO public.dispatch_events(dispatch_id,event_type,description,created_by,created_by_user,created_at,payload)
 VALUES(p_dispatch,'CIERRE_OPERATIVO_MANUAL',
  'Cierre operativo manual registrado ('||d.status||' → CIERRE_OPERATIVO). Documentación y cierre financiero conservan su estado.',
  auth.uid()::text,auth.uid(),now(),jsonb_build_object('source','MANUAL','reason',reason,'previous_status',d.status,
   'status','CIERRE_OPERATIVO','actor_id',auth.uid(),'closed_at',now()));
 RETURN jsonb_build_object('success',true,'already_closed',false,'status','CIERRE_OPERATIVO');
END $function$;
REVOKE ALL ON FUNCTION public.manual_close_dispatch_operations(uuid, text, numeric, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.manual_close_dispatch_operations(uuid, text, numeric, numeric) TO authenticated, service_role;

-- Viajes propios ya cerrados desde que el odómetro es obligatorio: se completan con GPS
SELECT count(public.dispatch_odometer_gps_fill(d.id)) FROM public.dispatches d
WHERE d.status IN ('CIERRE_OPERATIVO','RETORNO_COMPLETADO','LIQUIDADO','CERRADO') AND d.created_at >= '2026-11-21';

COMMIT;
