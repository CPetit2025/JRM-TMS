-- CAJA C250 — Carga «ERP derivado» con peso: el peso por unidad sale del maestro de SKU o del contrato cuando el Stock
-- no trae el producto (coincide con el Stock donde están los tres), la derivación lo usa y no quedan líneas derivadas en
-- UND · UNID · CIEN sin peso teniendo peso conocido. Solo lee; termina en error para forzar ROLLBACK.
BEGIN;
SET LOCAL statement_timeout = '100s';
DO $test$
DECLARE pass int := 0; fails text[] := '{}'; n int; d text;
BEGIN
  -- T1: la derivación usa el peso del maestro o del contrato
  d := pg_get_functiondef('public.erp_derive_core(boolean,uuid,jsonb)'::regprocedure);
  IF position('COALESCE(n.pu, p.pu, public.erp_peso_und(x.producto), 0)' IN d) > 0 THEN pass := pass + 1;
  ELSE fails := fails || 'T1 erp_derive_core sin el peso de respaldo'::text; END IF;

  -- T2: el peso de respaldo coincide con el del Stock (por unidad)
  SELECT count(*) INTO n FROM (
    SELECT s.cod_producto, max(s.peso_unitario) AS pu FROM public.erp_stock_lots s
    WHERE s.import_id = public.erp_active_import('STOCK') AND s.peso_unitario > 0 GROUP BY 1 LIMIT 200) s
  WHERE public.erp_peso_und(s.cod_producto) IS NOT NULL AND abs(public.erp_peso_und(s.cod_producto) - s.pu) > 0.02 * s.pu;
  IF n = 0 THEN pass := pass + 1; ELSE fails := fails || format('T2 %s SKU con peso distinto al del Stock', n)::text; END IF;

  -- T3: inventario — lo derivado hasta el 30/11/2026 con peso conocido ya no está en 0 kg
  SELECT count(*) INTO n FROM public.inv_movements m JOIN public.inv_uploads u ON u.id = m.upload_id
  WHERE u.file_name LIKE 'ERP_derivado_%' AND u.created_at < '2026-12-01' AND m.active
    AND COALESCE(NULLIF(m.peso_kg, 0), NULLIF(m.peso_unit, 0)) IS NULL
    AND upper(btrim(COALESCE(m.unidad, 'UND'))) IN ('UND', 'UNID', 'CIEN') AND public.erp_peso_und(m.producto) IS NOT NULL;
  IF n = 0 THEN pass := pass + 1; ELSE fails := fails || format('T3 %s líneas derivadas del inventario sin peso', n)::text; END IF;

  -- T4: APT clásico — igual
  SELECT count(*) INTO n FROM public.apt_movements a
  WHERE a.active AND a.raw->>'Comentario' LIKE 'Derivado del ERP%' AND a.fecha < '2026-12-01'
    AND COALESCE(NULLIF(a.peso_kg, 0), NULLIF(a.peso_unitario, 0)) IS NULL
    AND upper(btrim(COALESCE(a.unidad, 'UND'))) IN ('UND', 'UNID', 'CIEN') AND public.erp_peso_und(a.producto) IS NOT NULL;
  IF n = 0 THEN pass := pass + 1; ELSE fails := fails || format('T4 %s líneas derivadas del APT clásico sin peso', n)::text; END IF;

  IF cardinality(fails) = 0 THEN RAISE EXCEPTION 'CAJA C250 PASS (%/4) carga ERP derivado con peso', pass;
  ELSE RAISE EXCEPTION 'CAJA C250 FAIL (%/4): %', pass, array_to_string(fails, '; '); END IF;
END $test$;
ROLLBACK;
