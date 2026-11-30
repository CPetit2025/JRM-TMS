-- CAJA C251 — Reporte de toneladas del APT (inv_reporte_tn): el total despachado es el de las guías de venta de 647 · 540 · ST
-- del período, la suma por contrato cuadra con los totales, el detalle diario suma lo mismo y un período inválido se rechaza.
-- Solo lee; termina en error para forzar ROLLBACK.
BEGIN;
SET LOCAL statement_timeout = '100s';
DO $test$
DECLARE u uuid; r jsonb; pass int := 0; fails text[] := '{}'; v numeric; w numeric;
  d1 constant date := date_trunc('month', now() AT TIME ZONE 'America/Lima')::date - interval '1 month';
  d2 constant date := (date_trunc('month', now() AT TIME ZONE 'America/Lima') - interval '1 day')::date;
BEGIN
  SELECT p.id INTO u FROM public.profiles p JOIN public.roles ro ON ro.id = p.role_id WHERE ro.name = 'Administrador' AND p.is_active ORDER BY p.id LIMIT 1;
  IF u IS NULL THEN RAISE EXCEPTION 'CAJA C251 FAIL: falta un Administrador activo'; END IF;
  PERFORM set_config('request.jwt.claim.sub', u::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', u, 'role', 'authenticated')::text, true);
  r := public.inv_reporte_tn(d1, d2);
  IF (r->>'success')::boolean THEN pass := pass + 1; ELSE fails := fails || ('T1 ' || COALESCE(r->>'error', 'sin éxito'))::text; END IF;

  -- T2: despachado = guías de venta del APT en el período (sin ocultos ni sinceramiento)
  SELECT round(COALESCE(sum(public.inv_kg(peso_kg, cantidad, peso_unit)), 0), 1) INTO v FROM public.inv_movements_v
  WHERE active AND clase = 'DESPACHO' AND fecha BETWEEN d1 AND d2 AND public.apt_almacen(bodega) IS NOT NULL
    AND upload_id IS DISTINCT FROM '5f000000-0000-4000-8000-00000000005f'::uuid;
  IF abs(v - (r->'totales'->>'desp_kg')::numeric) <= 0.1 THEN pass := pass + 1; ELSE fails := fails || format('T2 despachado %s ≠ %s', r->'totales'->>'desp_kg', v)::text; END IF;

  -- T3: la suma por contrato cuadra con los totales (recepción y despacho)
  SELECT sum((x->>'rec_kg')::numeric), sum((x->>'desp_kg')::numeric) INTO v, w FROM jsonb_array_elements(r->'contratos') x;
  IF abs(COALESCE(v, 0) - (r->'totales'->>'rec_kg')::numeric) <= 1 AND abs(COALESCE(w, 0) - (r->'totales'->>'desp_kg')::numeric) <= 1 THEN pass := pass + 1;
  ELSE fails := fails || format('T3 contratos %s / %s ≠ totales', v, w)::text; END IF;

  -- T4: el detalle diario cubre el período y suma lo mismo
  SELECT count(*), sum((x->>'desp_kg')::numeric) INTO v, w FROM jsonb_array_elements(r->'dias') x;
  IF v = d2 - d1 + 1 AND abs(w - (r->'totales'->>'desp_kg')::numeric) <= 1 THEN pass := pass + 1; ELSE fails := fails || format('T4 días %s, suma %s', v, w)::text; END IF;

  -- T5: período inválido
  IF NOT (public.inv_reporte_tn(d2, d1)->>'success')::boolean AND NOT (public.inv_reporte_tn(d1, d1 + 200)->>'success')::boolean THEN pass := pass + 1;
  ELSE fails := fails || 'T5 acepta un período inválido'::text; END IF;

  IF cardinality(fails) = 0 THEN RAISE EXCEPTION 'CAJA C251 PASS (%/5) reporte de toneladas APT', pass;
  ELSE RAISE EXCEPTION 'CAJA C251 FAIL (%/5): %', pass, array_to_string(fails, '; '); END IF;
END $test$;
ROLLBACK;
