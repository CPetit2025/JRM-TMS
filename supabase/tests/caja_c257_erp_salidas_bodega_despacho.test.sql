-- CAJA C257 — Salidas de bodega del ERP: el reporte de salidas se carga como tercer archivo del ERP (reemplaza al
-- anterior) y fija la bodega de los despachos derivados; con el despacho en ST Ventas la derivación genera el traspaso
-- desde la bodega donde bajó el lote. Datos reales; termina en error para forzar ROLLBACK.
BEGIN;
SET LOCAL statement_timeout = '300s';
DO $test$
DECLARE adm uuid; up1 uuid; up2 uuid; r jsonb; base jsonb; con jsonb; filas jsonb; n_base int; n_st int; n_otro int; tr_base numeric; tr_con numeric; mov numeric; pr_base numeric; pr_con numeric; in_base numeric; in_con numeric;
BEGIN
  SELECT p.id INTO adm FROM public.profiles p JOIN auth.users u ON u.id = p.id
  WHERE NOT EXISTS (SELECT 1 FROM public.drivers d WHERE d.profile_id = p.id) ORDER BY p.id LIMIT 1;
  UPDATE public.profiles SET role_id = (SELECT id FROM public.roles WHERE name = 'Administrador'), is_active = true WHERE id = adm;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', adm, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', adm::text, true);

  -- Derivación de hoy sin Salidas (simulación)
  base := public.erp_derive_core(false, adm);
  IF NOT coalesce((base->>'success')::boolean, false) THEN RAISE EXCEPTION 'CAJA C257 PASS: sin derivación posible hoy (%); carga de Salidas no probada', base->>'error'; END IF;
  SELECT count(*) INTO n_base FROM jsonb_array_elements(base->'filas') f WHERE f->>'TipoDocto' = 'DESPACHO VENTAS';
  tr_base := coalesce((SELECT sum((f->>'Cantidad')::numeric) FROM jsonb_array_elements(base->'filas') f WHERE f->>'Bodega' = 'ST-VENTAS-IMD' AND f->>'TipoDocto' = 'TRASPASO DE ALMACEN APT' AND (f->>'Cantidad')::numeric > 0), 0);
  mov := -coalesce((SELECT sum((f->>'Cantidad')::numeric) FROM jsonb_array_elements(base->'filas') f WHERE f->>'TipoDocto' = 'DESPACHO VENTAS' AND f->>'Bodega' <> 'ST-VENTAS-IMD'), 0);
  pr_base := coalesce((SELECT sum((f->>'Cantidad')::numeric) FROM jsonb_array_elements(base->'filas') f WHERE f->>'TipoDocto' = 'P/E PRODUCCION ACT.'), 0);
  in_base := coalesce((SELECT sum((f->>'Cantidad')::numeric) FROM jsonb_array_elements(base->'filas') f WHERE f->>'TipoDocto' = 'INGRESO ERP (DERIVADO)'), 0);

  -- Carga del reporte de Salidas: todos los despachos de hoy en ST-VENTAS-IMD (una línea extra para probar el reemplazo)
  r := public.erp_upload_begin('SALIDAS', 'Salida.xlsx · Salida ST', now(), 1);
  up1 := (r->>'upload_id')::uuid;
  IF up1 IS NULL THEN RAISE EXCEPTION 'CAJA C257 FAIL: no inicia la carga de Salidas (%)', r; END IF;
  PERFORM public.erp_upload_rows(up1, '[{"linea":2,"guia":"T001-00000001","fecha":"2026-11-01","bodega":"ST-VENTAS-IMD","cod_producto":"X","lote":"1-S001","cantidad":-1,"peso_unitario":1}]');
  r := public.erp_upload_apply(up1);
  IF NOT coalesce((r->>'success')::boolean, false) THEN RAISE EXCEPTION 'CAJA C257 FAIL: no aplica la primera carga de Salidas (%)', r; END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object('linea', 1 + o, 'guia', f->>'Numero', 'fecha', f->>'Fecha', 'bodega', 'ST-VENTAS-IMD',
    'cod_producto', f->>'Producto', 'lote', f->>'Lote', 'cantidad', f->>'Cantidad')), '[]'::jsonb)
  INTO filas FROM jsonb_array_elements(base->'filas') WITH ORDINALITY e(f, o) WHERE f->>'TipoDocto' = 'DESPACHO VENTAS';
  r := public.erp_upload_begin('SALIDAS', 'Salida.xlsx · Salida ST', now(), greatest(jsonb_array_length(filas), 1));
  up2 := (r->>'upload_id')::uuid;
  IF jsonb_array_length(filas) = 0 THEN
    filas := '[{"linea":2,"guia":"T001-00000002","fecha":"2026-11-01","bodega":"ST-VENTAS-IMD","cod_producto":"X","lote":null,"cantidad":-1}]';
  END IF;
  PERFORM public.erp_upload_rows(up2, filas);
  r := public.erp_upload_apply(up2);
  IF NOT coalesce((r->>'success')::boolean, false) OR (r->'summary'->>'lineas')::int <> jsonb_array_length(filas) THEN
    RAISE EXCEPTION 'CAJA C257 FAIL: segunda carga de Salidas (%)', r; END IF;
  IF EXISTS (SELECT 1 FROM public.erp_salida_lines WHERE import_id = up1)
     OR (SELECT status FROM public.erp_imports WHERE id = up1) <> 'REEMPLAZADA' THEN
    RAISE EXCEPTION 'CAJA C257 FAIL: la carga anterior de Salidas no quedó reemplazada'; END IF;

  -- Con Salidas: todos los despachos salen de ST y lo que bajó en 647/540 pasa como traspaso
  con := public.erp_derive_core(false, adm);
  SELECT count(*) FILTER (WHERE f->>'Bodega' = 'ST-VENTAS-IMD'), count(*) FILTER (WHERE f->>'Bodega' <> 'ST-VENTAS-IMD')
  INTO n_st, n_otro FROM jsonb_array_elements(con->'filas') f WHERE f->>'TipoDocto' = 'DESPACHO VENTAS';
  tr_con := coalesce((SELECT sum((f->>'Cantidad')::numeric) FROM jsonb_array_elements(con->'filas') f WHERE f->>'Bodega' = 'ST-VENTAS-IMD' AND f->>'TipoDocto' = 'TRASPASO DE ALMACEN APT' AND (f->>'Cantidad')::numeric > 0), 0);
  pr_con := coalesce((SELECT sum((f->>'Cantidad')::numeric) FROM jsonb_array_elements(con->'filas') f WHERE f->>'TipoDocto' = 'P/E PRODUCCION ACT.'), 0);
  in_con := coalesce((SELECT sum((f->>'Cantidad')::numeric) FROM jsonb_array_elements(con->'filas') f WHERE f->>'TipoDocto' = 'INGRESO ERP (DERIVADO)'), 0);
  IF n_st + n_otro <> n_base OR n_otro > 0 THEN
    RAISE EXCEPTION 'CAJA C257 FAIL: despachos % → ST % / otra bodega %', n_base, n_st, n_otro; END IF;
  -- Cada traspaso hacia ST tiene sus dos mitades con el mismo número y la misma cantidad
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(con->'filas') f WHERE f->>'Numero' LIKE 'ERP-T-%-G%'
             GROUP BY f->>'Numero', f->>'Producto' HAVING count(*) <> 2 OR abs(sum((f->>'Cantidad')::numeric)) > 0.000001) THEN
    RAISE EXCEPTION 'CAJA C257 FAIL: traspaso hacia ST sin sus dos mitades'; END IF;
  -- La producción y los ingresos no cambian; lo que salía de 647/540 entra a ST como traspaso
  IF abs(pr_con - pr_base) > 0.001 OR abs(in_con - in_base) > 0.001 OR abs(tr_con - tr_base - mov) > 0.001 THEN
    RAISE EXCEPTION 'CAJA C257 FAIL: producción % → %, ingresos % → %, traspaso a ST % → % (movido %)', pr_base, pr_con, in_base, in_con, tr_base, tr_con, mov; END IF;

  RAISE EXCEPTION 'CAJA C257 PASS: Salidas cargadas y reemplazadas; % despachos de hoy en ST Ventas (traspaso a ST +% = despachos movidos de 647/540)', n_base, round(tr_con - tr_base, 3);
END $test$;
ROLLBACK;
