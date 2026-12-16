-- Líneas del contrato sin peso de una OT (on-prem). Idempotente; va después de pesos-faltantes.sql.
-- En Contratos / OT el aviso «22 de 453 líneas sin peso» abre la lista de esos ítems para registrar su peso sin salir de
-- la pantalla. Cuenta lo mismo que inv_contratos_contratado (contrato vigente, Cant_Contrato > 0, peso 0, sin servicios)
-- y agrupa por producto: el peso se registra una vez por producto con pesos_producto_guardar (onprem_datos.peso_producto),
-- que completa todas sus líneas (contrato, inventario y APT). Solo se completan unidades por pieza (UND · UNID · CIEN).
BEGIN;

-- Corrección en la base en marcha (la fuente ya está corregida en pesos-faltantes.sql): pesos_completar tenía un UPDATE
-- sin WHERE y pg-safeupdate, cargado en la sesión de la API, lo rechaza («UPDATE requires a WHERE clause»): registrar un
-- peso desde la web (Pesos de productos o Contratos / OT) fallaba; pg_cron no carga safeupdate y por eso seguía andando.
DO $fix$
DECLARE d text := pg_get_functiondef('public.pesos_completar(text)'::regprocedure);
  viejo constant text := 'FROM public.peso_und_respaldo(p.producto, p.glosa) r);';
  nuevo constant text := 'FROM public.peso_und_respaldo(p.producto, p.glosa) r) WHERE true;';
BEGIN
  IF position(nuevo IN d) > 0 THEN RETURN; END IF;
  IF position(viejo IN d) = 0 THEN RAISE EXCEPTION 'pesos_completar cambió: no se encontró el UPDATE de pf_prod'; END IF;
  EXECUTE replace(d, viejo, nuevo);
END $fix$;

CREATE OR REPLACE FUNCTION public.pesos_ot_sin_peso(p_ot text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_c uuid := public.erp_active_import('CONTRATOS'); r jsonb;
BEGIN
  IF NOT public.apt_can_view() THEN RAISE EXCEPTION 'Sin acceso al inventario' USING ERRCODE = '42501'; END IF;
  IF NULLIF(btrim(COALESCE(p_ot, '')), '') IS NULL THEN RAISE EXCEPTION 'Indique la OT' USING ERRCODE = '22023'; END IF;
  WITH l AS (
    SELECT k.cod_producto, k.producto glosa, k.familia, upper(btrim(COALESCE(k.unidad, 'UND'))) unidad, k.cant_contrato,
           k.nro_documento, k.secuencia
    FROM public.erp_contract_lines k
    WHERE k.import_id = v_c AND public.apt_ot_raiz(k.nro_documento) = btrim(p_ot)
      AND COALESCE(k.cant_contrato, 0) > 0 AND COALESCE(k.peso_unit, 0) = 0
      AND COALESCE(k.tipo_producto, '') NOT ILIKE 'SERVICIO%'),
  p AS (
    SELECT l.cod_producto, max(l.glosa) glosa, max(l.familia) familia, max(l.unidad) unidad, count(*) lineas,
           sum(l.cant_contrato) cantidad, string_agg(DISTINCT l.nro_documento, ', ' ORDER BY l.nro_documento) documentos
    FROM l GROUP BY l.cod_producto)
  SELECT jsonb_build_object(
    'success', true, 'ot', btrim(p_ot), 'puede_editar', public.apt_can_load(),
    'lineas', COALESCE((SELECT count(*) FROM l), 0),
    'productos', COALESCE(jsonb_agg(jsonb_build_object(
      'producto', p.cod_producto, 'glosa', p.glosa, 'familia', p.familia, 'unidad', p.unidad, 'lineas', p.lineas,
      'cantidad', p.cantidad, 'documentos', p.documentos,
      'por_unidad', p.unidad IN ('UND', 'UNID', 'CIEN') AND p.cod_producto IS NOT NULL,
      'manual', m.peso_unit, 'nota', m.nota,
      'sugerido', s.peso, 'sugerido_origen', s.origen)
      ORDER BY p.lineas DESC, p.cantidad DESC, p.cod_producto), '[]'::jsonb))
  INTO r
  FROM p
  LEFT JOIN onprem_datos.peso_producto m ON m.cod_producto = p.cod_producto
  LEFT JOIN LATERAL public.peso_und_respaldo(p.cod_producto, p.glosa) s ON p.cod_producto IS NOT NULL;
  RETURN r;
END $$;
REVOKE ALL ON FUNCTION public.pesos_ot_sin_peso(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pesos_ot_sin_peso(text) TO authenticated;

COMMIT;
