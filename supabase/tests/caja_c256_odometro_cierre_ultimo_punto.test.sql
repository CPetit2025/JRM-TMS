-- C256: en una unidad propia con odómetro de salida, el cierre automático al recibir la última guía
-- (dispatch_operational_close 'CONDUCTOR') no exige el odómetro de llegada; la llegada a base sin ese cierre sí lo exige.
-- Como en la app, se llama desde código SECURITY DEFINER con la sesión del conductor (rol authenticated). Siempre se revierte.
BEGIN;
SET LOCAL statement_timeout = '60s';
CREATE FUNCTION public.zz_c256_close(p uuid) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = public AS
  $f$ SELECT public.dispatch_operational_close(p, 'CONDUCTOR') $f$;
CREATE FUNCTION public.zz_c256_return(p uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS
  $f$ UPDATE public.dispatches SET status = 'RETORNO_COMPLETADO' WHERE id = p $f$;
GRANT EXECUTE ON FUNCTION public.zz_c256_close(uuid), public.zz_c256_return(uuid) TO authenticated;
DO $test$
DECLARE v_site uuid; d1 uuid; d2 uuid; ok boolean; msg text; st text;
BEGIN
  SELECT id INTO v_site FROM public.sites ORDER BY id LIMIT 1;
  INSERT INTO public.dispatches (dispatch_number, vehicle_plate, status, site_id, modalidad, scheduled_departure, start_odometer, start_odometer_at)
  VALUES ('ZZ-C256-D1', 'ZZC256A', 'EN RUTA', v_site, 'PROPIA', now() - interval '3 hours', 1000, now() - interval '3 hours') RETURNING id INTO d1;
  INSERT INTO public.dispatches (dispatch_number, vehicle_plate, status, site_id, modalidad, scheduled_departure, start_odometer, start_odometer_at)
  VALUES ('ZZ-C256-D2', 'ZZC256B', 'EN RUTA', v_site, 'PROPIA', now() - interval '3 hours', 2000, now() - interval '3 hours') RETURNING id INTO d2;

  PERFORM set_config('role', 'authenticated', true);
  BEGIN ok := public.zz_c256_close(d1); EXCEPTION WHEN OTHERS THEN ok := false; msg := SQLERRM; END;
  PERFORM set_config('role', 'postgres', true);
  SELECT status INTO st FROM public.dispatches WHERE id = d1;
  IF NOT coalesce(ok, false) OR st <> 'RETORNO_COMPLETADO' THEN
    RAISE EXCEPTION 'CAJA C256 FAIL: el cierre por última guía se bloqueó por el odómetro (% / %)', st, msg; END IF;

  PERFORM set_config('role', 'authenticated', true);
  BEGIN PERFORM public.zz_c256_return(d2); ok := true; EXCEPTION WHEN OTHERS THEN ok := false; msg := SQLERRM; END;
  PERFORM set_config('role', 'postgres', true);
  IF ok OR msg NOT ILIKE '%odómetro de llegada%' THEN
    RAISE EXCEPTION 'CAJA C256 FAIL: la llegada a base se confirmó sin odómetro de llegada (%)', msg; END IF;

  RAISE EXCEPTION 'CAJA C256 PASS: la última guía cierra la ruta sin pedir odómetro de llegada; la llegada a base lo sigue exigiendo';
END $test$;
ROLLBACK;
