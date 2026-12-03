-- CAJA C254 — Liquidación de alquiler seco con km del odómetro diario y una fila por servicio (migración 20261231795000).
--   T1 CJS716 noviembre 2026: km del checklist (no el GPS parcial), sin servicios sin km y con cliente y destino en todas las filas;
--   T2 la suma de las filas = km liquidados; T3 en cada día los servicios suman el km del día (reparto sin perder redondeo);
--   T4 los días con odómetro usan odómetro (inicio y cierre o cierre inferido) y no el GPS;
--   T5 control: recorrido del odómetro del periodo ≥ km liquidados (km fuera de ruta ≥ 0);
--   T6 octubre aprobado no cambia; T7 zonas del Excel; T8 lease_route_services no se expone a usuarios.
-- Solo lee; termina en error para forzar ROLLBACK.
BEGIN;
SET LOCAL statement_timeout = '100s';
DO $test$
DECLARE c uuid; r jsonb; v_fail text[] := '{}'; v_pass int := 0; n int;
BEGIN
  SELECT k.id INTO c FROM public.vehicle_lease_contracts k JOIN public.vehicles v ON v.id = k.vehicle_id
  WHERE public.fe_code(v.plate) = public.fe_code('CJS716') AND k.status = 'ACTIVO' ORDER BY k.start_date DESC LIMIT 1;
  IF c IS NULL THEN RAISE EXCEPTION 'CAJA C254 FAIL (0/8): no hay contrato activo de CJS716'; END IF;
  r := public.calculate_lease_settlement(c, DATE '2026-11-01', DATE '2026-11-30');

  -- T1
  IF (r ->> 'success')::boolean AND r ->> 'km_fuente' = 'RUTA' AND (r ->> 'km_used')::numeric > 3000 AND (r ->> 'viajes_sin_km')::int = 0
     AND jsonb_array_length(r -> 'viajes') >= 31
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r -> 'viajes') x WHERE x ->> 'cliente' IS NULL OR x ->> 'destino' IS NULL OR x ->> 'tipo' IS NULL)
  THEN v_pass := v_pass + 1; ELSE v_fail := v_fail || ('T1 noviembre: ' || left((r - 'viajes')::text, 250)); END IF;

  -- T2
  IF (SELECT sum((x ->> 'km')::numeric) FROM jsonb_array_elements(r -> 'viajes') x) = (r ->> 'km_used')::numeric
  THEN v_pass := v_pass + 1; ELSE v_fail := v_fail || 'T2 suma de filas'::text; END IF;

  -- T3
  SELECT count(*) INTO n FROM (
    SELECT x ->> 'fecha' f, sum((x ->> 'km')::numeric) s, max((x ->> 'km_dia')::numeric) d
    FROM jsonb_array_elements(r -> 'viajes') x GROUP BY 1) g WHERE g.s IS DISTINCT FROM g.d;
  IF n = 0 THEN v_pass := v_pass + 1; ELSE v_fail := v_fail || ('T3 días con reparto descuadrado: ' || n); END IF;

  -- T4
  SELECT count(*) INTO n FROM jsonb_array_elements(r -> 'viajes') x
  WHERE (x ->> 'odo_partida' IS NOT NULL AND x ->> 'odo_llegada' IS NOT NULL AND (x ->> 'odo_llegada')::numeric >= (x ->> 'odo_partida')::numeric
         AND x ->> 'km_fuente' NOT IN ('ODOMETRO', 'ODOMETRO_INFERIDO'))
     OR (x ->> 'km_fuente' IN ('ODOMETRO', 'ODOMETRO_INFERIDO') AND (x ->> 'km_dia')::numeric <> (x ->> 'odo_llegada')::numeric - (x ->> 'odo_partida')::numeric);
  IF n = 0 THEN v_pass := v_pass + 1; ELSE v_fail := v_fail || ('T4 filas con fuente incoherente: ' || n); END IF;

  -- T5
  IF (r ->> 'km_odometro')::numeric >= (r ->> 'km_used')::numeric AND (r ->> 'km_fuera_de_ruta')::numeric >= 0
  THEN v_pass := v_pass + 1; ELSE v_fail := v_fail || ('T5 control: ' || (r ->> 'km_odometro') || ' / ' || (r ->> 'km_fuera_de_ruta')); END IF;

  -- T6
  IF EXISTS (SELECT 1 FROM public.lease_settlements WHERE contract_id = c AND period_start = DATE '2026-10-01' AND status = 'APROBADA'
             AND km_used = 4148.90 AND subtotal = 4160.48 AND total = 4909.37)
  THEN v_pass := v_pass + 1; ELSE v_fail := v_fail || 'T6 octubre aprobado'::text; END IF;

  -- T7
  IF public.lease_zona('LIMA', 'Ate') = 'ZONA ESTE' AND public.lease_zona(NULL, 'Ventanilla') = 'ZONA NORTE' AND public.lease_zona('CAÑETE', 'CHILCA') = 'PROVINCIA'
     AND public.lease_zona('CALLAO', 'CALLAO') = 'CALLAO' AND public.lease_zona('LIMA', 'San Juan de Miraflores') = 'ZONA SUR'
     AND public.lease_zona('LIMA', 'Cercado de Lima') = 'ZONA CENTRO' AND public.lease_zona(NULL, NULL) IS NULL
  THEN v_pass := v_pass + 1; ELSE v_fail := v_fail || 'T7 zonas'::text; END IF;

  -- T8
  IF NOT has_function_privilege('authenticated', 'public.lease_route_services(text, date, date)', 'EXECUTE')
     AND to_regprocedure('public.lease_route_trips(text, date, date)') IS NULL
  THEN v_pass := v_pass + 1; ELSE v_fail := v_fail || 'T8 permisos'::text; END IF;

  IF array_length(v_fail, 1) IS NULL THEN
    RAISE EXCEPTION 'CAJA C254 PASS (%/8) noviembre CJS716: % km en % servicios, control % km, fuera de ruta % km, total %',
      v_pass, r ->> 'km_used', jsonb_array_length(r -> 'viajes'), r ->> 'km_odometro', r ->> 'km_fuera_de_ruta', r ->> 'total';
  ELSE
    RAISE EXCEPTION 'CAJA C254 FAIL (%/8): %', v_pass, array_to_string(v_fail, ' || ');
  END IF;
END $test$;
ROLLBACK;
