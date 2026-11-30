-- Etiquetar un rótulo antiguo (bulto físico sin etiqueta WMS, sin código de barras ni QR) desde Despacho.
-- Control: solo se etiqueta el SALDO SIN ETIQUETA = stock del ERP (APT) del producto y lote − lo que ya tiene etiqueta
-- vigente en el WMS. Superarlo requiere supervisión. Cada bulto queda como INVENTARIO con identidad física por lote y
-- producto (correlativo) y evento LABEL_PRINT con motivo «rótulo antiguo».

-- Stock del ERP (última carga) por producto y lote en el APT, con lo ya etiquetado y los ítems del contrato para elegir.
CREATE OR REPLACE FUNCTION public.wh_old_label_search(p_q text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_q text := upper(btrim(coalesce(p_q, ''))); v_si uuid; v_ci uuid; v_rows jsonb;
BEGIN
  PERFORM public.security_assert_active_session();
  IF NOT public.wh_has_permission(ARRAY['almacen-picking','almacen-etiquetado','almacen-supervisor']) THEN
    RAISE EXCEPTION 'Sin permiso para etiquetar rótulos antiguos' USING ERRCODE = '42501';
  END IF;
  IF length(v_q) < 3 THEN RAISE EXCEPTION 'Escriba al menos 3 caracteres de la OT, el lote o el código'; END IF;
  SELECT id INTO v_si FROM public.erp_imports WHERE kind = 'STOCK' AND status = 'ACTIVA' ORDER BY applied_at DESC NULLS LAST LIMIT 1;
  SELECT id INTO v_ci FROM public.erp_imports WHERE kind = 'CONTRATOS' AND status = 'ACTIVA' ORDER BY applied_at DESC NULLS LAST LIMIT 1;
  WITH s AS (
    SELECT upper(btrim(coalesce(s.lote_raw, s.lote, ''))) AS lote, s.cod_producto, max(s.producto) AS producto, max(s.unidad) AS unidad,
           max(s.ot) AS ot, sum(s.stock) AS stock, max(s.peso_unitario) AS peso_unit, string_agg(DISTINCT s.bodega, ', ') AS bodegas
      FROM public.erp_stock_lots s
     WHERE s.import_id = v_si AND s.stock > 0
       AND (upper(coalesce(s.lote_raw, s.lote, '')) LIKE v_q || '%' OR upper(s.cod_producto) LIKE v_q || '%' OR coalesce(s.ot, '') = v_q)
     GROUP BY 1, 2 ORDER BY 1, 2 LIMIT 60),
  x AS (
    SELECT s.*, coalesce((SELECT sum(p.quantity) FROM public.wh_packages p
                           WHERE p.source_product_code = s.cod_producto AND upper(btrim(p.source_lot)) = s.lote
                             AND p.status IN ('AVAILABLE','RESERVED','PICKED','PACKED')), 0) AS etiquetado,
      (SELECT jsonb_agg(jsonb_build_object('item', cl.nro_documento || '-' || lpad(cl.secuencia::text, 3, '0'), 'pendiente', cl.cant_pendiente) ORDER BY cl.secuencia)
         FROM public.erp_contract_lines cl WHERE cl.import_id = v_ci AND upper(btrim(cl.nro_documento)) = s.lote AND cl.cod_producto = s.cod_producto) AS items
    FROM s)
  SELECT coalesce(jsonb_agg(jsonb_build_object('lote', lote, 'cod_producto', cod_producto, 'producto', producto, 'unidad', unidad, 'ot', ot,
      'bodegas', bodegas, 'stock_erp', stock, 'etiquetado', etiquetado, 'saldo', greatest(stock - etiquetado, 0), 'peso_unit', peso_unit,
      'items', coalesce(items, '[]'::jsonb))), '[]'::jsonb) INTO v_rows FROM x;
  RETURN jsonb_build_object('rows', v_rows);
END $$;
REVOKE ALL ON FUNCTION public.wh_old_label_search(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.wh_old_label_search(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.wh_label_old_rotulo(p_lote text, p_cod_producto text, p_item text, p_qty_per_bulto numeric, p_bultos integer,
  p_reason text, p_confirm_over boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_lote text := upper(btrim(coalesce(p_lote, ''))); v_si uuid; v_ci uuid; v_site uuid := public.primary_site_id();
  v_stock numeric; v_unit text; v_prod text; v_ot text; v_peso numeric; v_bodega text; v_tagged numeric; v_item text; v_n integer;
  v_prefix text; v_base integer; v_id uuid; v_code text; v_codes text[] := '{}'; v_contract uuid;
BEGIN
  PERFORM public.security_assert_active_session();
  IF NOT public.wh_has_permission(ARRAY['almacen-picking','almacen-etiquetado','almacen-supervisor']) THEN
    RAISE EXCEPTION 'Sin permiso para etiquetar rótulos antiguos' USING ERRCODE = '42501';
  END IF;
  IF v_site IS NULL OR NOT public.can_access_site(v_site) THEN RAISE EXCEPTION 'No hay sede operativa asignada'; END IF;
  IF p_qty_per_bulto IS NULL OR p_qty_per_bulto <= 0 OR p_bultos IS NULL OR p_bultos NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Indique la cantidad por bulto (mayor que 0) y entre 1 y 200 bultos';
  END IF;
  IF length(btrim(coalesce(p_reason, ''))) < 5 THEN RAISE EXCEPTION 'Indique el motivo (qué dice el rótulo antiguo o por qué no tiene etiqueta)'; END IF;

  SELECT id INTO v_si FROM public.erp_imports WHERE kind = 'STOCK' AND status = 'ACTIVA' ORDER BY applied_at DESC NULLS LAST LIMIT 1;
  SELECT id INTO v_ci FROM public.erp_imports WHERE kind = 'CONTRATOS' AND status = 'ACTIVA' ORDER BY applied_at DESC NULLS LAST LIMIT 1;
  SELECT sum(stock), max(unidad), max(producto), max(ot), max(peso_unitario), (array_agg(bodega ORDER BY stock DESC))[1]
    INTO v_stock, v_unit, v_prod, v_ot, v_peso, v_bodega
    FROM public.erp_stock_lots WHERE import_id = v_si AND cod_producto = p_cod_producto AND upper(btrim(coalesce(lote_raw, lote, ''))) = v_lote AND stock > 0;
  IF v_stock IS NULL THEN RAISE EXCEPTION 'El ERP no tiene stock de % en el lote %: no se puede etiquetar', p_cod_producto, v_lote; END IF;

  -- Ítem del contrato: el indicado (debe ser de este lote y producto) o el único que exista
  SELECT count(*), min(cl.nro_documento || '-' || lpad(cl.secuencia::text, 3, '0')) INTO v_n, v_item FROM public.erp_contract_lines cl
   WHERE cl.import_id = v_ci AND upper(btrim(cl.nro_documento)) = v_lote AND cl.cod_producto = p_cod_producto
     AND (nullif(btrim(p_item), '') IS NULL OR cl.nro_documento || '-' || lpad(cl.secuencia::text, 3, '0') = btrim(p_item));
  IF nullif(btrim(p_item), '') IS NOT NULL AND v_n = 0 THEN RAISE EXCEPTION 'El ítem % no corresponde al lote y producto', p_item; END IF;
  IF v_n > 1 THEN RAISE EXCEPTION 'El producto tiene varios ítems en el lote: elija el ítem'; END IF;

  PERFORM pg_advisory_xact_lock(hashtext('wh_old_label:' || v_lote || ':' || p_cod_producto));
  SELECT coalesce(sum(quantity), 0) INTO v_tagged FROM public.wh_packages
   WHERE source_product_code = p_cod_producto AND upper(btrim(source_lot)) = v_lote AND status IN ('AVAILABLE','RESERVED','PICKED','PACKED');
  IF v_tagged + p_qty_per_bulto * p_bultos > v_stock THEN
    IF NOT p_confirm_over THEN
      RAISE EXCEPTION 'SUPERA_STOCK: el saldo sin etiqueta es % (ERP % − etiquetado %); superarlo requiere supervisión', greatest(v_stock - v_tagged, 0), v_stock, v_tagged;
    END IF;
    IF NOT public.wh_has_permission(ARRAY['almacen-supervisor']) THEN RAISE EXCEPTION 'Solo supervisión puede etiquetar más que el saldo del ERP' USING ERRCODE = '42501'; END IF;
  END IF;

  v_prefix := 'ROT|' || v_lote || '|' || p_cod_producto || '|';
  SELECT coalesce(max(substr(physical_key, length(v_prefix) + 1)::integer), 0) INTO v_base FROM public.wh_packages
   WHERE source_kind = 'INVENTARIO' AND left(physical_key, length(v_prefix)) = v_prefix AND substr(physical_key, length(v_prefix) + 1) ~ '^[0-9]+$';
  SELECT id INTO v_contract FROM public.contracts WHERE code = v_ot ORDER BY created_at LIMIT 1;
  FOR i IN 1..p_bultos LOOP
    v_id := gen_random_uuid(); v_code := public.wh_next_bulto_code(v_lote);
    INSERT INTO public.wh_packages (id, package_code, source_document_no, source_contract_code, source_lot, source_product_code, source_unit, source_warehouse,
      source_date, source_movement_key, source_key, site_id, contract_id, description, quantity, unit, weight_kg, sequence_no, sequence_total,
      label_print_count, created_by, source_kind, physical_key)
    VALUES (v_id, v_code, 'ROTULO-ANTIGUO', coalesce(v_item, v_lote), v_lote, p_cod_producto, coalesce(v_unit, ''), coalesce(v_bodega, ''),
      (now() AT TIME ZONE 'America/Lima')::date, 'ROT:' || v_lote || ':' || p_cod_producto, 'ROT:' || v_id, v_site, v_contract, coalesce(v_prod, p_cod_producto),
      p_qty_per_bulto, nullif(v_unit, ''), CASE WHEN v_peso > 0 THEN round(p_qty_per_bulto * v_peso, 3) END, i, p_bultos, 1, auth.uid(), 'INVENTARIO', v_prefix || (v_base + i));
    INSERT INTO public.wh_scan_events (site_id, package_id, event_type, scanned_code, payload, operator_id, client_event_id)
    VALUES (v_site, v_id, 'LABEL_PRINT', v_code, jsonb_build_object('print_count', 1, 'origen', 'ROTULO_ANTIGUO', 'motivo', btrim(p_reason),
      'item_code', v_item, 'stock_erp', v_stock, 'etiquetado_previo', v_tagged, 'supera_stock', v_tagged + p_qty_per_bulto * p_bultos > v_stock), auth.uid(), gen_random_uuid());
    v_codes := v_codes || v_code;
  END LOOP;
  RETURN jsonb_build_object('codes', to_jsonb(v_codes), 'item', v_item, 'saldo_restante', greatest(v_stock - v_tagged - p_qty_per_bulto * p_bultos, 0));
END $$;
REVOKE ALL ON FUNCTION public.wh_label_old_rotulo(text, text, text, numeric, integer, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.wh_label_old_rotulo(text, text, text, numeric, integer, text, boolean) TO authenticated;
