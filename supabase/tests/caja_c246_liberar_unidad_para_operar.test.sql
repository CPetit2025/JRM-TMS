-- C246: una OT planificada sin iniciar no bloquea la unidad; una OT por falla crítica sí. release_unit_for_operation
-- (Administrador / permiso de liberación, motivo obligatorio) cancela esa OT, cierra la falla y deja la unidad
-- DISPONIBLE sin tocar el preventivo; rechaza a quien no tiene permiso y a la unidad con OT ya iniciada.
-- Usa datos reales y siempre se revierte.
BEGIN;
SET LOCAL statement_timeout = '60s';
DO $test$
DECLARE v record; adm uuid; usr uuid; r_usr uuid := gen_random_uuid(); wo_pm uuid; wo_cr uuid; wo_run uuid; req uuid; r jsonb;
BEGIN
  SELECT p.id INTO adm FROM public.profiles p JOIN auth.users u ON u.id = p.id
  WHERE NOT EXISTS (SELECT 1 FROM public.drivers d WHERE d.profile_id = p.id) ORDER BY p.id LIMIT 1;
  SELECT p.id INTO usr FROM public.profiles p JOIN auth.users u ON u.id = p.id
  WHERE NOT EXISTS (SELECT 1 FROM public.drivers d WHERE d.profile_id = p.id) AND p.id <> adm ORDER BY p.id LIMIT 1;
  INSERT INTO public.roles (id, name, permissions) VALUES (r_usr, 'C246-u-' || r_usr, '["mantenimiento-ot:read"]'::jsonb);
  UPDATE public.profiles SET role_id = (SELECT id FROM public.roles WHERE name = 'Administrador'), is_active = true WHERE id = adm;
  UPDATE public.profiles SET role_id = r_usr, is_active = true WHERE id = usr;

  SELECT * INTO v FROM public.vehicles x WHERE x.status = 'DISPONIBLE'
    AND public.check_asset_eligibility(x.plate, 'RELEASE')->>'status' <> 'NO_APTO'
  ORDER BY x.plate LIMIT 1;
  IF v.id IS NULL THEN RAISE EXCEPTION 'CAJA C246 FAIL: no hay unidad DISPONIBLE y apta'; END IF;
  INSERT INTO public.user_site_access (user_id, site_id) VALUES (adm, v.site_id), (usr, v.site_id) ON CONFLICT DO NOTHING;

  -- A: preventivo en BORRADOR no bloquea
  INSERT INTO public.maintenance_work_orders (ot_code, vehicle_id, vehicle_plate, description, order_type, status, site_id)
  VALUES ('C246-PM-' || left(gen_random_uuid()::text, 6), v.id, v.plate, 'Prueba C246 preventivo', 'PREVENTIVA', 'BORRADOR', v.site_id) RETURNING id INTO wo_pm;
  IF NOT (public.check_asset_eligibility(v.plate, 'RELEASE')->'checks'->>'no_open_work_orders')::boolean THEN
    RAISE EXCEPTION 'CAJA C246 FAIL: un preventivo en BORRADOR bloquea la unidad'; END IF;

  -- A: OT sin iniciar por falla crítica sí bloquea
  INSERT INTO public.maintenance_work_orders (ot_code, vehicle_id, vehicle_plate, description, order_type, status, site_id)
  VALUES ('C246-CR-' || left(gen_random_uuid()::text, 6), v.id, v.plate, 'Prueba C246 crítica', 'CORRECTIVA', 'BORRADOR', v.site_id) RETURNING id INTO wo_cr;
  INSERT INTO public.maintenance_requests (vehicle_plate, description, severity, status, source, work_order_id, site_id)
  VALUES (v.plate, 'Prueba C246 falla crítica', 'CRITICA', 'CONVERTIDA_OT', 'SUPERVISOR', wo_cr, v.site_id) RETURNING id INTO req;
  IF (public.check_asset_eligibility(v.plate, 'RELEASE')->'checks'->>'no_open_work_orders')::boolean THEN
    RAISE EXCEPTION 'CAJA C246 FAIL: la OT por falla crítica no bloquea'; END IF;

  -- B: sin permiso → rechazo
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', usr, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', usr::text, true);
  PERFORM set_config('role', 'authenticated', true);
  r := public.release_unit_for_operation(v.plate, 'Prueba sin permiso');
  PERFORM set_config('role', 'postgres', true);
  IF COALESCE((r->>'success')::boolean, true) THEN RAISE EXCEPTION 'CAJA C246 FAIL: liberó un usuario sin permiso'; END IF;

  -- B: Administrador sin motivo → rechazo; con motivo → libera
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', adm, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', adm::text, true);
  PERFORM set_config('role', 'authenticated', true);
  r := public.release_unit_for_operation(v.plate, ' ');
  IF COALESCE((r->>'success')::boolean, true) THEN RAISE EXCEPTION 'CAJA C246 FAIL: liberó sin motivo'; END IF;
  r := public.release_unit_for_operation(v.plate, 'Revisada en patio por el jefe');
  PERFORM set_config('role', 'postgres', true);
  IF NOT COALESCE((r->>'success')::boolean, false) THEN RAISE EXCEPTION 'CAJA C246 FAIL: el Administrador no pudo liberar (%)', r; END IF;
  IF (SELECT status FROM public.maintenance_work_orders WHERE id = wo_cr) <> 'CANCELADA' THEN RAISE EXCEPTION 'CAJA C246 FAIL: no canceló la OT por falla'; END IF;
  IF (SELECT status FROM public.maintenance_work_orders WHERE id = wo_pm) <> 'BORRADOR' THEN RAISE EXCEPTION 'CAJA C246 FAIL: tocó el preventivo'; END IF;
  IF (SELECT status FROM public.maintenance_requests WHERE id = req) <> 'CERRADA' THEN RAISE EXCEPTION 'CAJA C246 FAIL: no cerró la falla crítica'; END IF;
  IF (SELECT status FROM public.vehicles WHERE id = v.id) <> 'DISPONIBLE'
     OR NOT (public.check_asset_eligibility(v.plate, 'RELEASE')->'checks'->>'no_open_work_orders')::boolean
     OR NOT (public.check_asset_eligibility(v.plate, 'RELEASE')->'checks'->>'no_critical_faults')::boolean THEN
    RAISE EXCEPTION 'CAJA C246 FAIL: la unidad sigue bloqueada por mantenimiento (%)', public.check_asset_eligibility(v.plate, 'RELEASE'); END IF;

  -- B: OT ya iniciada → no la toca
  INSERT INTO public.maintenance_work_orders (ot_code, vehicle_id, vehicle_plate, description, order_type, status, site_id)
  VALUES ('C246-RUN-' || left(gen_random_uuid()::text, 6), v.id, v.plate, 'Prueba C246 en proceso', 'CORRECTIVA', 'EN_PROCESO', v.site_id) RETURNING id INTO wo_run;
  PERFORM set_config('role', 'authenticated', true);
  r := public.release_unit_for_operation(v.plate, 'Prueba con OT iniciada');
  PERFORM set_config('role', 'postgres', true);
  IF COALESCE((r->>'success')::boolean, true) OR (SELECT status FROM public.maintenance_work_orders WHERE id = wo_run) <> 'EN_PROCESO' THEN
    RAISE EXCEPTION 'CAJA C246 FAIL: liberó con una OT ya iniciada'; END IF;

  RAISE EXCEPTION 'CAJA C246 PASS: el preventivo sin iniciar no bloquea; la liberación operativa cancela la OT por falla, cierra la falla y libera, con permiso y motivo, sin tocar OT iniciadas';
END $test$;
ROLLBACK;
