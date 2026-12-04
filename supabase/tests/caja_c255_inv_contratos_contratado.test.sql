-- CAJA C255 — Cantidad contratada por OT para Contratos / OT del APT: suma Cant_Contrato × peso unitario de la última
-- carga activa de contratos del ERP por OT raíz (lote madre y subcontratos), cuenta aparte las líneas sin peso y las de cantidad vacía, y
-- permisos. Se revierte.
BEGIN;
SET LOCAL statement_timeout = '100s';
DO $test$
DECLARE adm uuid; imp uuid; r jsonb; o jsonb; pass int := 0; fails text[] := '{}';
BEGIN
  SELECT p.id INTO adm FROM public.profiles p JOIN public.roles r ON r.id = p.role_id
  WHERE r.name = 'Administrador' AND p.is_active ORDER BY p.id LIMIT 1;
  IF adm IS NULL THEN RAISE EXCEPTION 'CAJA C255 FAIL: falta un Administrador activo'; END IF;
  PERFORM set_config('request.jwt.claim.sub', adm::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', adm, 'role', 'authenticated')::text, true);

  UPDATE public.erp_imports SET status = 'REEMPLAZADA' WHERE kind = 'CONTRATOS' AND status = 'ACTIVA';
  INSERT INTO public.erp_imports (kind, status, file_name, expected, applied_at, cut_at)
  VALUES ('CONTRATOS', 'ACTIVA', 'C255.xlsx', 3, now(), now()) RETURNING id INTO imp;
  INSERT INTO public.erp_contract_lines (import_id, nro_documento, secuencia, ot, cod_producto, cant_contrato, peso_unit, cantidades_ausentes, cantidades_ausentes_campos) VALUES
    (imp, '99255', 1, '99255', 'C255.VIGA', 10, 2, false, '{}'),
    (imp, '99255-S001', 1, '99255-S001', 'C255.VIGA', 5, 2, false, '{}'),
    (imp, '99255-S001', 2, '99255-S001', 'C255.PERNO', 100, NULL, false, '{}'),
    (imp, '99255-S002', 1, '99255-S002', 'C255.PLACA', 0, 3, true, '{cant_contrato}');

  r := public.inv_contratos_contratado();
  SELECT x INTO o FROM jsonb_array_elements(r->'ots') x WHERE x->>'ot' = '99255';
  -- T1: por OT raíz (madre + subcontratos) 30 kg, 4 líneas, 1 sin peso y 1 con Cant_Contrato vacía en el ERP
  IF (r->>'success')::boolean AND (o->>'kg')::numeric = 30 AND (o->>'lineas')::int = 4 AND (o->>'sin_peso')::int = 1 AND (o->>'sin_cantidad')::int = 1
  THEN pass := pass + 1; ELSE fails := fails || ('T1 por OT ' || COALESCE(o::text, 'sin fila')); END IF;

  -- T2: permisos
  IF NOT has_function_privilege('anon', 'public.inv_contratos_contratado()', 'EXECUTE')
     AND has_function_privilege('authenticated', 'public.inv_contratos_contratado()', 'EXECUTE')
  THEN pass := pass + 1; ELSE fails := fails || 'T2 permisos'::text; END IF;

  IF cardinality(fails) > 0 THEN RAISE EXCEPTION 'CAJA C255 FAIL (%/2): %', pass, array_to_string(fails, ' | '); END IF;
  RAISE EXCEPTION 'CAJA C255 PASS (2/2) cantidad contratada por OT raíz, líneas sin peso o sin cantidad aparte y permisos';
END $test$;
ROLLBACK;
