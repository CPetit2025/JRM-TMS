-- On-prem (solo base local). Detalle de reprocesos del reporte /apt/recepcion-despacho: qué materiales se reprocesaron.
-- Reproceso = documento ERP «ERROR DE CONTRATO» (lote con sufijo -E, p. ej. 16572-E011). Devuelve, para el período y la
-- bodega del reporte (y opcionalmente una OT):
--   * documentos: cada documento -E y producto con lo contratado/despachado/pendiente en el ERP (carga vigente del
--     Actualizable) y lo producido y despachado en el período (cantidad y kg);
--   * movimientos: las líneas del período (producción y despacho) con guía, bodega, producto, cantidad y kg.
-- Mismo criterio de movimientos que inv_reporte_tn (sin sinceramiento ni traspasos internos). Idempotente.
BEGIN;
CREATE OR REPLACE FUNCTION public.inv_reporte_tn_reprocesos(p_desde date, p_hasta date, p_almacen text DEFAULT NULL, p_ot text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v jsonb;
BEGIN
  IF NOT public.apt_can_view() THEN RETURN jsonb_build_object('success', false, 'error', 'Sin acceso al inventario'); END IF;
  IF p_desde IS NULL OR p_hasta IS NULL OR p_hasta < p_desde OR p_hasta - p_desde > 92 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Período inválido (máximo 3 meses)');
  END IF;
  WITH m AS (
    SELECT m.fecha, CASE WHEN m.clase = 'DESPACHO' THEN 'DESPACHO' ELSE 'PRODUCCION' END AS tipo, m.bodega, m.numero,
      m.lote AS documento, public.apt_ot_raiz(m.lote) AS ot, m.producto, m.glosa, abs(m.cantidad) AS cantidad, m.unidad,
      public.inv_kg(m.peso_kg, m.cantidad, m.peso_unit) AS kg, m.razon_social
    FROM public.inv_movements_v m
    WHERE m.active AND m.fecha BETWEEN p_desde AND p_hasta AND public.apt_almacen(m.bodega) IS NOT NULL
      AND (p_almacen IS NULL OR public.apt_almacen(m.bodega) = p_almacen)
      AND m.upload_id IS DISTINCT FROM '5f000000-0000-4000-8000-00000000005f'::uuid
      AND m.lote ~ '-E[0-9]+$'
      AND ((m.side = 'E' AND m.clase = 'PRODUCCION') OR (m.side = 'S' AND m.clase = 'DESPACHO'))
      AND (p_ot IS NULL OR public.apt_ot_raiz(m.lote) = p_ot)),
  -- ERP: líneas vigentes de cada documento -E con movimiento en el período
  e AS (
    SELECT upper(l.nro_documento) AS documento, upper(l.cod_producto) AS producto, max(l.producto) AS glosa, max(l.unidad) AS unidad,
      max(l.cliente) AS cliente, min(l.fecha_contrato) AS fecha_contrato, string_agg(DISTINCT l.estado, ' / ' ORDER BY l.estado) AS estado,
      sum(l.cant_contrato) AS contratado, sum(l.cant_despachada) AS despachado_erp, sum(l.cant_pendiente) AS pendiente
    FROM public.erp_contract_lines l
    WHERE l.import_id = public.erp_active_import('CONTRATOS') AND l.tipo_documento = 'ERROR DE CONTRATO'
      AND upper(l.nro_documento) IN (SELECT DISTINCT upper(documento) FROM m)
    GROUP BY 1, 2),
  p AS (
    SELECT upper(documento) AS documento, producto, max(ot) AS ot, max(glosa) AS glosa, max(unidad) AS unidad, max(razon_social) AS cliente_guia,
      sum(cantidad) FILTER (WHERE tipo = 'PRODUCCION') AS prod_cant, sum(kg) FILTER (WHERE tipo = 'PRODUCCION') AS prod_kg,
      sum(cantidad) FILTER (WHERE tipo = 'DESPACHO') AS desp_cant, sum(kg) FILTER (WHERE tipo = 'DESPACHO') AS desp_kg,
      string_agg(DISTINCT numero, ', ' ORDER BY numero) FILTER (WHERE tipo = 'DESPACHO') AS guias
    FROM m GROUP BY 1, 2)
  SELECT jsonb_build_object('success', true, 'desde', p_desde, 'hasta', p_hasta, 'almacen', p_almacen, 'ot', p_ot,
    'documentos', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'ot', p.ot, 'documento', p.documento, 'producto', p.producto, 'glosa', COALESCE(e.glosa, p.glosa), 'unidad', COALESCE(e.unidad, p.unidad),
        'cliente', COALESCE(e.cliente, p.cliente_guia), 'fecha_contrato', e.fecha_contrato, 'estado', e.estado,
        'contratado', e.contratado, 'despachado_erp', e.despachado_erp, 'pendiente', e.pendiente,
        'prod_cant', round(COALESCE(p.prod_cant, 0), 3), 'prod_kg', round(COALESCE(p.prod_kg, 0), 1),
        'desp_cant', round(COALESCE(p.desp_cant, 0), 3), 'desp_kg', round(COALESCE(p.desp_kg, 0), 1), 'guias', p.guias)
        ORDER BY p.ot, p.documento, p.producto), '[]'::jsonb)
      FROM p LEFT JOIN e ON e.documento = p.documento AND e.producto = upper(p.producto)),
    'movimientos', (SELECT COALESCE(jsonb_agg(jsonb_build_object('fecha', fecha, 'tipo', tipo, 'bodega', bodega, 'numero', numero,
        'ot', ot, 'documento', documento, 'producto', producto, 'glosa', glosa, 'cantidad', round(cantidad, 3), 'unidad', unidad,
        'kg', round(kg, 1)) ORDER BY fecha, tipo DESC, documento, producto), '[]'::jsonb) FROM m))
  INTO v;
  RETURN v;
END $$;
REVOKE ALL ON FUNCTION public.inv_reporte_tn_reprocesos(date, date, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inv_reporte_tn_reprocesos(date, date, text, text) TO authenticated, service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
