-- Cantidad contratada (Cant_Contrato del Actualizable Despacho) por OT raíz para la lista de Contratos / OT del APT:
-- permite ver contratado, ingresado, despachado, stock y lo que falta fabricar. Se lee de la última carga activa de
-- contratos del ERP; las líneas sin peso unitario no suman toneladas y se cuentan aparte para avisarlo.
CREATE OR REPLACE FUNCTION public.inv_contratos_contratado()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $function$
DECLARE v_import uuid; v_ots jsonb;
BEGIN
  IF NOT public.apt_can_view() THEN RETURN jsonb_build_object('success', false, 'error', 'Sin acceso al inventario'); END IF;
  SELECT id INTO v_import FROM public.erp_imports WHERE kind = 'CONTRATOS' AND status = 'ACTIVA' ORDER BY applied_at DESC NULLS LAST LIMIT 1;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('ot', ot, 'kg', round(kg, 1), 'lineas', n, 'sin_peso', sp)), '[]'::jsonb) INTO v_ots
  FROM (SELECT public.apt_ot_raiz(c.nro_documento) ot,
               sum(COALESCE(c.cant_contrato, 0) * COALESCE(NULLIF(c.peso_unit, 0), 0)) kg, count(*) n,
               count(*) FILTER (WHERE COALESCE(c.cant_contrato, 0) > 0 AND COALESCE(c.peso_unit, 0) = 0) sp
        FROM public.erp_contract_lines c WHERE c.import_id = v_import GROUP BY 1) x
  WHERE ot IS NOT NULL;
  RETURN jsonb_build_object('success', true, 'corte', (SELECT cut_at FROM public.erp_imports WHERE id = v_import), 'ots', v_ots);
END $function$;
REVOKE ALL ON FUNCTION public.inv_contratos_contratado() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inv_contratos_contratado() TO authenticated;
