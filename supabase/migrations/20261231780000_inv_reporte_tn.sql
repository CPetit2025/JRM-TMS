-- Reporte de toneladas recepcionadas y despachadas en el APT (647 · 540 · ST) por período (semana, quincena, mes), con el
-- contrato del ERP de cada OT. Misma regla que Contratos/OT: recepción = toda entrada al APT que no es traspaso entre
-- bodegas APT de la misma OT; despacho = clase DESPACHO. El sinceramiento (traspaso al almacén virtual SF) no cuenta.
-- Lee inv_movements por rango de fecha (índice side, fecha) y no toca el recálculo.
BEGIN;

CREATE OR REPLACE FUNCTION public.inv_reporte_tn(p_desde date, p_hasta date, p_almacen text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v jsonb;
BEGIN
  IF NOT public.apt_can_view() THEN RETURN jsonb_build_object('success', false, 'error', 'Sin acceso al inventario'); END IF;
  IF p_desde IS NULL OR p_hasta IS NULL OR p_hasta < p_desde OR p_hasta - p_desde > 92 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Período inválido (máximo 3 meses)');
  END IF;
  WITH m AS (
    SELECT m.side, m.clase, m.numero, m.fecha, m.producto, m.razon_social, public.apt_almacen(m.bodega) AS almacen,
      public.apt_ot_raiz(m.lote) AS raiz, public.inv_kg(m.peso_kg, m.cantidad, m.peso_unit) AS kg,
      (m.clase = 'TRASPASO' AND EXISTS (
        SELECT 1 FROM public.inv_movements_v c
        WHERE c.active AND c.numero = m.numero AND c.tipodocto = m.tipodocto AND c.producto = m.producto
          AND c.side <> m.side AND c.bodega <> m.bodega AND public.apt_almacen(c.bodega) IS NOT NULL
          AND public.apt_ot_raiz(c.lote) IS NOT DISTINCT FROM public.apt_ot_raiz(m.lote))) AS interno
    FROM public.inv_movements_v m
    WHERE m.active AND m.fecha BETWEEN p_desde AND p_hasta AND public.apt_almacen(m.bodega) IS NOT NULL
      AND (p_almacen IS NULL OR public.apt_almacen(m.bodega) = p_almacen)
      AND m.upload_id IS DISTINCT FROM '5f000000-0000-4000-8000-00000000005f'::uuid  -- sinceramiento
      AND (m.side = 'E' OR m.clase = 'DESPACHO')),
  r AS (
    SELECT *, CASE WHEN side = 'E' AND NOT interno THEN
        CASE clase WHEN 'PRODUCCION' THEN 'prod' WHEN 'TRASPASO' THEN 'tras' WHEN 'DEVOLUCION' THEN 'dev' ELSE 'otros' END
      WHEN clase = 'DESPACHO' THEN 'desp' END AS cat
    FROM m),
  -- Contrato del ERP (carga vigente del Actualizable) por OT: el documento base y cuántos documentos (entregas, saldos) tiene
  ct AS (
    SELECT public.apt_ot_raiz(l.ot) AS raiz, (array_agg(l.nro_documento ORDER BY length(l.nro_documento), l.nro_documento))[1] AS contrato,
      count(DISTINCT l.nro_documento) AS documentos,
      (array_agg(l.cliente ORDER BY l.fecha_contrato DESC NULLS LAST) FILTER (WHERE l.cliente IS NOT NULL))[1] AS cliente,
      min(l.fecha_contrato) AS fecha_contrato
    FROM public.erp_contract_lines l
    WHERE l.import_id = public.erp_active_import('CONTRATOS') AND public.apt_ot_raiz(l.ot) IN (SELECT raiz FROM r WHERE raiz IS NOT NULL)
    GROUP BY 1),
  -- Acumulado de la OT (Contratos/OT)
  ac AS (
    SELECT x->>'ot' AS raiz, x->>'cliente' AS cliente, (x->>'ingresado_kg')::numeric AS ing, (x->>'despachado_kg')::numeric AS desp,
      (x->>'stock_kg')::numeric AS stock, (x->>'avance_pct')::numeric AS avance, x->>'fecha_entrega' AS fecha_entrega
    FROM public.inv_read_cache c, jsonb_array_elements(c.payload->'contratos') x WHERE c.k = 'contratos'),
  po AS (
    SELECT raiz, sum(kg) FILTER (WHERE cat IN ('prod', 'tras', 'dev', 'otros')) AS rec, sum(kg) FILTER (WHERE cat = 'prod') AS prod,
      sum(kg) FILTER (WHERE cat = 'tras') AS tras, sum(kg) FILTER (WHERE cat = 'dev') AS dev, sum(kg) FILTER (WHERE cat = 'otros') AS otros,
      sum(kg) FILTER (WHERE cat = 'desp') AS desp, count(DISTINCT numero) FILTER (WHERE cat = 'desp') AS guias,
      count(*) FILTER (WHERE cat IS NOT NULL AND kg = 0) AS sin_peso,
      (array_agg(razon_social ORDER BY kg DESC) FILTER (WHERE cat = 'desp' AND razon_social IS NOT NULL))[1] AS cliente_guia
    FROM r WHERE cat IS NOT NULL GROUP BY raiz)
  SELECT jsonb_build_object('success', true, 'desde', p_desde, 'hasta', p_hasta, 'almacen', p_almacen,
    'corte', (SELECT data_max FROM public.inv_state WHERE id = 1),
    'totales', (SELECT jsonb_build_object(
        'rec_kg', round(COALESCE(sum(kg) FILTER (WHERE cat IN ('prod', 'tras', 'dev', 'otros')), 0), 1),
        'prod_kg', round(COALESCE(sum(kg) FILTER (WHERE cat = 'prod'), 0), 1), 'tras_kg', round(COALESCE(sum(kg) FILTER (WHERE cat = 'tras'), 0), 1),
        'dev_kg', round(COALESCE(sum(kg) FILTER (WHERE cat = 'dev'), 0), 1), 'otros_kg', round(COALESCE(sum(kg) FILTER (WHERE cat = 'otros'), 0), 1),
        'desp_kg', round(COALESCE(sum(kg) FILTER (WHERE cat = 'desp'), 0), 1), 'guias', count(DISTINCT numero) FILTER (WHERE cat = 'desp'),
        'ots_rec', count(DISTINCT raiz) FILTER (WHERE cat IN ('prod', 'tras', 'dev', 'otros')), 'ots_desp', count(DISTINCT raiz) FILTER (WHERE cat = 'desp'),
        'sin_peso_rec', count(*) FILTER (WHERE cat IN ('prod', 'tras', 'dev', 'otros') AND kg = 0), 'sin_peso_desp', count(*) FILTER (WHERE cat = 'desp' AND kg = 0))
      FROM r),
    'dias', (SELECT COALESCE(jsonb_agg(jsonb_build_object('fecha', d::date,
        'rec_kg', round(COALESCE((SELECT sum(kg) FROM r WHERE r.fecha = d::date AND cat IN ('prod', 'tras', 'dev', 'otros')), 0), 1),
        'desp_kg', round(COALESCE((SELECT sum(kg) FROM r WHERE r.fecha = d::date AND cat = 'desp'), 0), 1)) ORDER BY d), '[]'::jsonb)
      FROM generate_series(p_desde, p_hasta, interval '1 day') d),
    'contratos', (SELECT COALESCE(jsonb_agg(jsonb_build_object('ot', po.raiz, 'contrato', ct.contrato, 'documentos', ct.documentos, 'fecha_contrato', ct.fecha_contrato,
        'cliente', COALESCE(ct.cliente, ac.cliente, po.cliente_guia),
        'rec_kg', round(COALESCE(po.rec, 0), 1), 'prod_kg', round(COALESCE(po.prod, 0), 1), 'tras_kg', round(COALESCE(po.tras, 0), 1),
        'dev_kg', round(COALESCE(po.dev, 0), 1), 'otros_kg', round(COALESCE(po.otros, 0), 1), 'desp_kg', round(COALESCE(po.desp, 0), 1),
        'guias', po.guias, 'sin_peso', po.sin_peso, 'ingresado_total_kg', ac.ing, 'despachado_total_kg', ac.desp, 'stock_kg', ac.stock,
        'avance_pct', ac.avance, 'fecha_entrega', ac.fecha_entrega)
        ORDER BY COALESCE(po.desp, 0) + COALESCE(po.rec, 0) DESC, po.raiz), '[]'::jsonb)
      FROM po LEFT JOIN ct ON ct.raiz = po.raiz LEFT JOIN ac ON ac.raiz = po.raiz))
  INTO v;
  RETURN v;
END $$;
REVOKE ALL ON FUNCTION public.inv_reporte_tn(date, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inv_reporte_tn(date, date, text) TO authenticated, service_role;

COMMIT;
NOTIFY pgrst, 'reload schema';
