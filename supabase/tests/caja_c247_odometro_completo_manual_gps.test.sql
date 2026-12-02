-- C247: ningún punto del viaje propio queda sin km. Al cerrar, lo que falte se completa con GPS (base + km GPS) y queda
-- marcado como GPS; la lectura manual previa no se toca; una lectura posterior queda solo como control. Sin GPS, la
-- oficina ingresa el odómetro (no menor al anterior) y el cierre manual no procede sin la llegada. Siempre se revierte.
BEGIN;
SET LOCAL statement_timeout = '60s';
DO $test$
DECLARE drv record; adm uuid; v_site uuid; r1 uuid; r2 uuid; d1 uuid; d2 uuid; d3 uuid; cum1 numeric; cumx numeric; rw record; r jsonb; ok boolean; msg text;
BEGIN
  SELECT v.id, v.profile_id INTO drv FROM public.drivers v WHERE v.is_active AND v.profile_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.vehicles w WHERE w.assigned_driver_id = v.id) AND NOT EXISTS (SELECT 1 FROM public.dispatches x WHERE x.driver_id = v.id
    AND x.status NOT IN ('CIERRE_OPERATIVO','RETORNO_COMPLETADO','CANCELADO','ENTREGADO','LIQUIDADO','CERRADO')) ORDER BY v.id LIMIT 1;
  IF drv.id IS NULL THEN RAISE EXCEPTION 'CAJA C247 PASS: sin conductor libre (funciones instaladas)'; END IF;
  SELECT id INTO v_site FROM public.sites ORDER BY id LIMIT 1;
  SELECT p.id INTO adm FROM public.profiles p JOIN auth.users u ON u.id = p.id
  WHERE NOT EXISTS (SELECT 1 FROM public.drivers d WHERE d.profile_id = p.id) ORDER BY p.id LIMIT 1;
  UPDATE public.profiles SET role_id = (SELECT id FROM public.roles WHERE name = 'Administrador'), is_active = true WHERE id = adm;
  INSERT INTO public.user_site_access (user_id, site_id) VALUES (adm, v_site) ON CONFLICT DO NOTHING;

  INSERT INTO public.transport_requests (request_number, status, site_id, requester_name, department, request_type, cargo_description, pickup_address, pickup_district, delivery_address, delivery_district, required_date)
  VALUES ('ZZ-C247-R1', 'ASIGNADA', v_site, 'ZZ', 'Logística', 'DESPACHO', 'Prueba', 'Planta', 'Lurín', 'Obra 1', 'Ate', current_date) RETURNING id INTO r1;
  INSERT INTO public.transport_requests (request_number, status, site_id, requester_name, department, request_type, cargo_description, pickup_address, pickup_district, delivery_address, delivery_district, required_date)
  VALUES ('ZZ-C247-R2', 'ASIGNADA', v_site, 'ZZ', 'Logística', 'DESPACHO', 'Prueba', 'Planta', 'Lurín', 'Obra 2', 'Ate', current_date) RETURNING id INTO r2;

  -- D1: salida manual 1000 km, GPS en ruta, llegada GPS a la parada 1; la parada 2 sin llegada
  INSERT INTO public.dispatches (dispatch_number, vehicle_plate, driver_id, status, site_id, modalidad, scheduled_departure, start_odometer, start_odometer_at)
  VALUES ('ZZ-C247-D1', 'ZZC247A', drv.id, 'EN RUTA', v_site, 'PROPIA', now() - interval '3 hours', 1000, now() - interval '3 hours') RETURNING id INTO d1;
  INSERT INTO public.dispatch_requests (dispatch_id, transport_request_id, status, sequence_order) VALUES (d1, r1, 'EN_RUTA', 1), (d1, r2, 'EN_RUTA', 2);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', drv.profile_id, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', drv.profile_id::text, true);
  INSERT INTO public.route_track_points (dispatch_id, driver_id, recorded_at, latitude, longitude, accuracy_m) VALUES
    (d1, drv.id, now() - interval '170 minutes', -12.0000, -77.0000, 5),
    (d1, drv.id, now() - interval '150 minutes', -12.0900, -77.0000, 5),
    (d1, drv.id, now() - interval '100 minutes', -12.1800, -77.0000, 5);
  PERFORM set_config('request.jwt.claims', '', true); PERFORM set_config('request.jwt.claim.sub', '', true);
  UPDATE public.route_track_points SET cumulative_m = CASE WHEN recorded_at < now() - interval '160 minutes' THEN 0
    WHEN recorded_at < now() - interval '120 minutes' THEN 10000 ELSE 20000 END WHERE dispatch_id = d1 AND coalesce(cumulative_m, 0) = 0;
  SELECT max(cumulative_m) FILTER (WHERE recorded_at <= now() - interval '140 minutes'), max(cumulative_m) INTO cum1, cumx FROM public.route_track_points WHERE dispatch_id = d1;
  UPDATE public.dispatch_requests SET gps_arrived_at = now() - interval '140 minutes' WHERE dispatch_id = d1 AND transport_request_id = r1;

  -- Antes del cierre no se completa nada (el conductor aún puede registrar su lectura, que sería la primera)
  IF public.dispatch_odometer_gps_fill(d1) <> 0 THEN RAISE EXCEPTION 'CAJA C247 FAIL: completó con GPS un viaje abierto'; END IF;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', adm, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', adm::text, true);
  PERFORM set_config('role', 'authenticated', true);
  r := public.manual_close_dispatch_operations(d1, 'Prueba de cierre con GPS');  -- sin odómetro: lo completa el GPS
  PERFORM set_config('role', 'postgres', true);
  SELECT * INTO rw FROM public.dispatches WHERE id = d1;
  IF rw.start_odometer <> 1000 OR rw.start_odometer_source IS NOT NULL THEN RAISE EXCEPTION 'CAJA C247 FAIL: tocó la salida manual (% %)', rw.start_odometer, rw.start_odometer_source; END IF;
  IF rw.end_odometer IS DISTINCT FROM 1000 + round(cumx / 1000.0, 1) OR rw.end_odometer_source IS DISTINCT FROM 'GPS' THEN
    RAISE EXCEPTION 'CAJA C247 FAIL: llegada GPS % (%), esperada %', rw.end_odometer, rw.end_odometer_source, 1000 + round(cumx / 1000.0, 1); END IF;
  IF rw.actual_distance_source IS DISTINCT FROM 'GPS' THEN RAISE EXCEPTION 'CAJA C247 FAIL: el km calculado por GPS quedó como %', rw.actual_distance_source; END IF;
  SELECT * INTO rw FROM public.dispatch_requests WHERE dispatch_id = d1 AND transport_request_id = r1;
  IF rw.stop_odometer IS DISTINCT FROM 1000 + round(cum1 / 1000.0, 1) OR rw.stop_odometer_source IS DISTINCT FROM 'GPS' THEN
    RAISE EXCEPTION 'CAJA C247 FAIL: parada 1 GPS % (%), esperada %', rw.stop_odometer, rw.stop_odometer_source, 1000 + round(cum1 / 1000.0, 1); END IF;
  IF (SELECT stop_odometer FROM public.dispatch_requests WHERE dispatch_id = d1 AND transport_request_id = r2) IS NOT NULL THEN
    RAISE EXCEPTION 'CAJA C247 FAIL: completó una parada sin llegada'; END IF;

  -- El viaje siguiente de la unidad parte de esa llegada (sin hora propia cuenta desde el cierre)
  INSERT INTO public.dispatches (dispatch_number, vehicle_plate, status, site_id, modalidad, scheduled_departure)
  VALUES ('ZZ-C247-D3', 'ZZC247A', 'PROGRAMADO', v_site, 'PROPIA', now() + interval '1 hour') RETURNING id INTO d3;
  IF public.dispatch_odometer_base(d3) IS DISTINCT FROM 1000 + round(cumx / 1000.0, 1) THEN
    RAISE EXCEPTION 'CAJA C247 FAIL: el viaje siguiente no parte de la llegada GPS (%)', public.dispatch_odometer_base(d3); END IF;

  -- Oficina (Administrador): la parada 2 sin GPS se ingresa a mano, no menor a la anterior; la llegada GPS se mantiene
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', adm, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', adm::text, true);
  PERFORM set_config('role', 'authenticated', true);
  BEGIN PERFORM public.dispatch_office_odometer(d1, r2, 500); ok := true; EXCEPTION WHEN OTHERS THEN ok := false; END;
  IF ok THEN RAISE EXCEPTION 'CAJA C247 FAIL: aceptó un odómetro de parada menor al anterior'; END IF;
  r := public.dispatch_office_odometer(d1, r2, 1030);
  r := public.dispatch_office_odometer(d1, NULL, 5000);
  PERFORM set_config('role', 'postgres', true);
  IF NOT coalesce((r->>'already')::boolean, false) OR (SELECT end_odometer FROM public.dispatches WHERE id = d1) <> 1000 + round(cumx / 1000.0, 1) THEN
    RAISE EXCEPTION 'CAJA C247 FAIL: la lectura posterior reemplazó la primera (%)', r; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.dispatch_events WHERE dispatch_id = d1 AND event_type = 'ODOMETRO_CONTROL') THEN
    RAISE EXCEPTION 'CAJA C247 FAIL: la lectura posterior no quedó como control'; END IF;
  SELECT * INTO rw FROM public.dispatch_requests WHERE dispatch_id = d1 AND transport_request_id = r2;
  IF rw.stop_odometer IS DISTINCT FROM 1030 OR rw.stop_odometer_source IS DISTINCT FROM 'MANUAL' THEN RAISE EXCEPTION 'CAJA C247 FAIL: parada 2 manual % (%)', rw.stop_odometer, rw.stop_odometer_source; END IF;

  -- D2 sin GPS ni lecturas: el cierre manual exige el odómetro de llegada
  INSERT INTO public.dispatches (dispatch_number, vehicle_plate, status, site_id, modalidad, scheduled_departure)
  VALUES ('ZZ-C247-D2', 'ZZC247B', 'EN RUTA', v_site, 'PROPIA', now() - interval '2 hours') RETURNING id INTO d2;
  PERFORM set_config('role', 'authenticated', true);
  BEGIN PERFORM public.manual_close_dispatch_operations(d2, 'Prueba de cierre sin odómetro'); ok := true; EXCEPTION WHEN OTHERS THEN ok := false; msg := SQLERRM; END;
  IF ok OR msg NOT ILIKE '%odómetro de llegada%' THEN RAISE EXCEPTION 'CAJA C247 FAIL: cerró sin odómetro de llegada (%)', msg; END IF;
  BEGIN PERFORM public.manual_close_dispatch_operations(d2, 'Prueba de cierre sin salida', 2000); ok := true; EXCEPTION WHEN OTHERS THEN ok := false; msg := SQLERRM; END;
  IF ok OR msg NOT ILIKE '%odómetro de salida%' THEN RAISE EXCEPTION 'CAJA C247 FAIL: cerró sin salida ni lectura de la unidad (%)', msg; END IF;
  r := public.manual_close_dispatch_operations(d2, 'Prueba de cierre con odómetro', 2000, 1900);
  PERFORM set_config('role', 'postgres', true);
  SELECT * INTO rw FROM public.dispatches WHERE id = d2;
  IF rw.status <> 'CIERRE_OPERATIVO' OR rw.end_odometer IS DISTINCT FROM 2000 OR rw.end_odometer_source IS DISTINCT FROM 'MANUAL' OR rw.start_odometer IS DISTINCT FROM 1900 THEN
    RAISE EXCEPTION 'CAJA C247 FAIL: cierre con odómetro % % (%)', rw.status, rw.end_odometer, rw.end_odometer_source; END IF;

  RAISE EXCEPTION 'CAJA C247 PASS: al cerrar se completa con GPS lo que falta, la primera lectura vale y la otra queda de control; sin GPS la oficina ingresa el odómetro y el cierre manual lo exige';
END $test$;
ROLLBACK;
