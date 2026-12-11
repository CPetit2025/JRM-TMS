-- On-prem (solo base local). Reporte /apt/recepcion-despacho (inv_reporte_tn) con reprocesos y devolución probable.
-- Agrega campos sin cambiar los existentes:
--   * Reproceso: documento ERP «ERROR DE CONTRATO» (Contratos lo muestra como «Error / Reproceso»), lote con sufijo -E;
--     garantía: «GARANTIA DE VENTAS», sufijo -G. Desglose de producción y despacho (ya incluidos en prod/desp).
--   * Devolución probable: desde la derivación del ERP (22-oct-2026) no llegan guías de recojo; un ingreso derivado
--     («INGRESO ERP (DERIVADO)») de un producto y lote que ya se había despachado casi seguro es una devolución. Sale
--     de «otros» y se muestra aparte (dev_prob); la recepción total no cambia.
-- Parte de la definición vigente copiada de la base (20261211). Idempotente (CREATE OR REPLACE).
BEGIN;
CREATE OR REPLACE FUNCTION public.inv_reporte_tn(p_desde date, p_hasta date, p_almacen text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
          AND public.apt_ot_raiz(c.lote) IS NOT DISTINCT FROM public.apt_ot_raiz(m.lote))) AS interno,
      -- Tipo de documento del ERP por sufijo del lote: -E error/reproceso, -G garantía
      CASE WHEN m.lote ~ '-E[0-9]+$' THEN 'rep' WHEN m.lote ~ '-G[0-9]+$' THEN 'gar' END AS tipo_doc,
      -- Ingreso derivado de un producto y lote ya despachado antes: devolución probable
      (m.side = 'E' AND m.tipodocto = 'INGRESO ERP (DERIVADO)' AND EXISTS (
        SELECT 1 FROM public.inv_movements d
        WHERE d.active AND d.tipodocto = 'DESPACHO VENTAS' AND d.producto = m.producto AND d.lote = m.lote AND d.fecha < m.fecha)) AS dev_prob
    FROM public.inv_movements_v m
    WHERE m.active AND m.fecha BETWEEN p_desde AND p_hasta AND public.apt_almacen(m.bodega) IS NOT NULL
      AND (p_almacen IS NULL OR public.apt_almacen(m.bodega) = p_almacen)
      AND m.upload_id IS DISTINCT FROM '5f000000-0000-4000-8000-00000000005f'::uuid  -- sinceramiento
      AND (m.side = 'E' OR m.clase = 'DESPACHO')),
  r AS (
    SELECT *, CASE WHEN side = 'E' AND NOT interno THEN
        CASE WHEN dev_prob THEN 'devp' ELSE
          CASE clase WHEN 'PRODUCCION' THEN 'prod' WHEN 'TRASPASO' THEN 'tras' WHEN 'DEVOLUCION' THEN 'dev' ELSE 'otros' END END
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
    SELECT raiz, sum(kg) FILTER (WHERE cat IN ('prod', 'tras', 'dev', 'devp', 'otros')) AS rec, sum(kg) FILTER (WHERE cat = 'prod') AS prod,
      sum(kg) FILTER (WHERE cat = 'tras') AS tras, sum(kg) FILTER (WHERE cat = 'dev') AS dev, sum(kg) FILTER (WHERE cat = 'otros') AS otros,
      sum(kg) FILTER (WHERE cat = 'desp') AS desp, count(DISTINCT numero) FILTER (WHERE cat = 'desp') AS guias,
      sum(kg) FILTER (WHERE cat = 'devp') AS devp, sum(kg) FILTER (WHERE cat = 'prod' AND tipo_doc = 'rep') AS prod_rep,
      sum(kg) FILTER (WHERE cat = 'prod' AND tipo_doc = 'gar') AS prod_gar, sum(kg) FILTER (WHERE cat = 'desp' AND tipo_doc = 'rep') AS desp_rep,
      sum(kg) FILTER (WHERE cat = 'desp' AND tipo_doc = 'gar') AS desp_gar,
      count(*) FILTER (WHERE cat IN ('prod', 'desp') AND tipo_doc = 'rep') AS rep_lineas,
      count(*) FILTER (WHERE cat IS NOT NULL AND kg = 0) AS sin_peso, count(*) FILTER (WHERE cat IN ('prod', 'tras', 'dev', 'devp', 'otros')) AS rec_lineas,
      (array_agg(razon_social ORDER BY kg DESC) FILTER (WHERE cat = 'desp' AND razon_social IS NOT NULL))[1] AS cliente_guia
    FROM r WHERE cat IS NOT NULL GROUP BY raiz)
  SELECT jsonb_build_object('success', true, 'desde', p_desde, 'hasta', p_hasta, 'almacen', p_almacen,
    'corte', (SELECT data_max FROM public.inv_state WHERE id = 1),
    'totales', (SELECT jsonb_build_object(
        'rec_kg', round(COALESCE(sum(kg) FILTER (WHERE cat IN ('prod', 'tras', 'dev', 'devp', 'otros')), 0), 1),
        'prod_kg', round(COALESCE(sum(kg) FILTER (WHERE cat = 'prod'), 0), 1), 'tras_kg', round(COALESCE(sum(kg) FILTER (WHERE cat = 'tras'), 0), 1),
        'dev_kg', round(COALESCE(sum(kg) FILTER (WHERE cat = 'dev'), 0), 1), 'otros_kg', round(COALESCE(sum(kg) FILTER (WHERE cat = 'otros'), 0), 1),
        'desp_kg', round(COALESCE(sum(kg) FILTER (WHERE cat = 'desp'), 0), 1), 'guias', count(DISTINCT numero) FILTER (WHERE cat = 'desp'),
        'ots_rec', count(DISTINCT raiz) FILTER (WHERE cat IN ('prod', 'tras', 'dev', 'devp', 'otros')), 'ots_desp', count(DISTINCT raiz) FILTER (WHERE cat = 'desp'),
        'sin_peso_rec', count(*) FILTER (WHERE cat IN ('prod', 'tras', 'dev', 'devp', 'otros') AND kg = 0), 'sin_peso_desp', count(*) FILTER (WHERE cat = 'desp' AND kg = 0),
        'dev_prob_kg', round(COALESCE(sum(kg) FILTER (WHERE cat = 'devp'), 0), 1),
        'prod_rep_kg', round(COALESCE(sum(kg) FILTER (WHERE cat = 'prod' AND tipo_doc = 'rep'), 0), 1),
        'prod_gar_kg', round(COALESCE(sum(kg) FILTER (WHERE cat = 'prod' AND tipo_doc = 'gar'), 0), 1),
        'desp_rep_kg', round(COALESCE(sum(kg) FILTER (WHERE cat = 'desp' AND tipo_doc = 'rep'), 0), 1),
        'desp_gar_kg', round(COALESCE(sum(kg) FILTER (WHERE cat = 'desp' AND tipo_doc = 'gar'), 0), 1),
        'ots_rep', count(DISTINCT raiz) FILTER (WHERE cat IN ('prod', 'desp') AND tipo_doc = 'rep'))
      FROM r),
    'dias', (SELECT COALESCE(jsonb_agg(jsonb_build_object('fecha', d::date,
        'rec_kg', round(COALESCE((SELECT sum(kg) FROM r WHERE r.fecha = d::date AND cat IN ('prod', 'tras', 'dev', 'devp', 'otros')), 0), 1),
        'desp_kg', round(COALESCE((SELECT sum(kg) FROM r WHERE r.fecha = d::date AND cat = 'desp'), 0), 1)) ORDER BY d), '[]'::jsonb)
      FROM generate_series(p_desde, p_hasta, interval '1 day') d),
    'contratos', (SELECT COALESCE(jsonb_agg(jsonb_build_object('ot', po.raiz, 'contrato', ct.contrato, 'documentos', ct.documentos, 'fecha_contrato', ct.fecha_contrato,
        'cliente', COALESCE(ct.cliente, ac.cliente, po.cliente_guia),
        'rec_kg', round(COALESCE(po.rec, 0), 1), 'prod_kg', round(COALESCE(po.prod, 0), 1), 'tras_kg', round(COALESCE(po.tras, 0), 1),
        'dev_kg', round(COALESCE(po.dev, 0), 1), 'otros_kg', round(COALESCE(po.otros, 0), 1), 'desp_kg', round(COALESCE(po.desp, 0), 1),
        'guias', po.guias, 'rec_lineas', po.rec_lineas, 'sin_peso', po.sin_peso, 'ingresado_total_kg', ac.ing, 'despachado_total_kg', ac.desp, 'stock_kg', ac.stock,
        'avance_pct', ac.avance, 'fecha_entrega', ac.fecha_entrega,
        'dev_prob_kg', round(COALESCE(po.devp, 0), 1), 'prod_rep_kg', round(COALESCE(po.prod_rep, 0), 1), 'prod_gar_kg', round(COALESCE(po.prod_gar, 0), 1),
        'desp_rep_kg', round(COALESCE(po.desp_rep, 0), 1), 'desp_gar_kg', round(COALESCE(po.desp_gar, 0), 1), 'rep_lineas', po.rep_lineas)
        ORDER BY COALESCE(po.desp, 0) + COALESCE(po.rec, 0) DESC, po.raiz), '[]'::jsonb)
      FROM po LEFT JOIN ct ON ct.raiz = po.raiz LEFT JOIN ac ON ac.raiz = po.raiz))
  INTO v;
  RETURN v;
END $function$;
COMMIT;
