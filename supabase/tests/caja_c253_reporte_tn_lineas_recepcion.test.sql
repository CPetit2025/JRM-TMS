-- CAJA C253 — Reporte de toneladas: cada contrato trae rec_lineas y su suma es el total de líneas de recepción del período
-- (incluye las sin peso). Solo lee; termina en error para forzar ROLLBACK.
BEGIN;
SET LOCAL statement_timeout = '100s';
DO $test$
DECLARE u uuid; r jsonb; v numeric; w numeric;
  d1 constant date := date_trunc('month', now() AT TIME ZONE 'America/Lima')::date - interval '1 month';
  d2 constant date := (date_trunc('month', now() AT TIME ZONE 'America/Lima') - interval '1 day')::date;
BEGIN
  SELECT p.id INTO u FROM public.profiles p JOIN public.roles ro ON ro.id = p.role_id WHERE ro.name = 'Administrador' AND p.is_active ORDER BY p.id LIMIT 1;
  IF u IS NULL THEN RAISE EXCEPTION 'CAJA C253 FAIL: falta un Administrador activo'; END IF;
  PERFORM set_config('request.jwt.claim.sub', u::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', u, 'role', 'authenticated')::text, true);
  r := public.inv_reporte_tn(d1, d2);
  IF NOT (r->>'success')::boolean THEN RAISE EXCEPTION 'CAJA C253 FAIL: %', r->>'error'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(r->'contratos') x WHERE NOT x ? 'rec_lineas') THEN RAISE EXCEPTION 'CAJA C253 FAIL: contrato sin rec_lineas'; END IF;
  -- toda OT con recepción en kg tiene líneas; y hay al menos tantas líneas como líneas sin peso
  SELECT count(*) FILTER (WHERE (x->>'rec_kg')::numeric > 0 AND (x->>'rec_lineas')::int = 0), sum((x->>'rec_lineas')::int)
    INTO v, w FROM jsonb_array_elements(r->'contratos') x;
  IF v > 0 THEN RAISE EXCEPTION 'CAJA C253 FAIL: % OT con kg recibidos y 0 líneas', v; END IF;
  IF COALESCE(w, 0) < (r->'totales'->>'sin_peso_rec')::int THEN RAISE EXCEPTION 'CAJA C253 FAIL: líneas % < sin peso %', w, r->'totales'->>'sin_peso_rec'; END IF;
  RAISE EXCEPTION 'CAJA C253 PASS: rec_lineas en % contratos, % líneas de recepción (% sin peso)', jsonb_array_length(r->'contratos'), w, r->'totales'->>'sin_peso_rec';
END $test$;
ROLLBACK;
