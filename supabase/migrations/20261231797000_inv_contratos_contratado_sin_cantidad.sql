-- Contratado por OT: las líneas cuyo Cant_Contrato vino vacío del ERP se guardan como 0 con 'cant_contrato' en
-- cantidades_ausentes_campos. Se cuentan aparte (sin_cantidad) para avisar que el contratado puede estar incompleto.
CREATE OR REPLACE FUNCTION public.inv_contratos_contratado()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $function$
DECLARE v_import uuid; v_ots jsonb;
BEGIN
  IF NOT public.apt_can_view() THEN RETURN jsonb_build_object('success', false, 'error', 'Sin acceso al inventario'); END IF;
  SELECT id INTO v_import FROM public.erp_imports WHERE kind = 'CONTRATOS' AND status = 'ACTIVA' ORDER BY applied_at DESC NULLS LAST LIMIT 1;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('ot', ot, 'kg', round(kg, 1), 'lineas', n, 'sin_peso', sp, 'sin_cantidad', sc)), '[]'::jsonb) INTO v_ots
  FROM (SELECT public.apt_ot_raiz(c.nro_documento) ot,
               sum(COALESCE(c.cant_contrato, 0) * COALESCE(NULLIF(c.peso_unit, 0), 0)) kg, count(*) n,
               count(*) FILTER (WHERE COALESCE(c.cant_contrato, 0) > 0 AND COALESCE(c.peso_unit, 0) = 0) sp,
               count(*) FILTER (WHERE 'cant_contrato' = ANY(c.cantidades_ausentes_campos)) sc
        FROM public.erp_contract_lines c WHERE c.import_id = v_import GROUP BY 1) x
  WHERE ot IS NOT NULL;
  RETURN jsonb_build_object('success', true, 'corte', (SELECT cut_at FROM public.erp_imports WHERE id = v_import), 'ots', v_ots);
END $function$;
REVOKE ALL ON FUNCTION public.inv_contratos_contratado() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inv_contratos_contratado() TO authenticated;
