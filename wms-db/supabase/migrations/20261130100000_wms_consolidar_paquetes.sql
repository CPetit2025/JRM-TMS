-- Consolidar paquetes del mismo ítem antes del picking: el asistente escanea varios bultos del mismo ítem (OT + producto +
-- unidad), el sistema suma y genera UN bulto nuevo por la cantidad a usar y, si queda saldo, OTRO bulto por el saldo. Los
-- originales quedan anulados con motivo y la relación origen → nuevo queda en wh_scan_events (trazabilidad completa).
-- Reglas: mismo ítem (source_contract_code), producto y unidad (así no se mezclan OT ni clientes); disponibles, sin LPN,
-- sin bloqueo/cuarentena ni conteo en curso; misma sede. El peso se reparte en proporción a la cantidad.

CREATE OR REPLACE FUNCTION public.wh_package_consolidate(p_codes text[], p_use_qty numeric, p_client_event_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_codes text[] := ARRAY(SELECT DISTINCT upper(btrim(c)) FROM unnest(coalesce(p_codes, '{}')) c WHERE btrim(coalesce(c, '')) <> '');
  v_first public.wh_packages; v_n integer; v_total numeric; v_kg numeric; v_bad text; v_seq integer; v_seq_total integer;
  v_new uuid; v_new_code text; v_rest uuid; v_rest_code text; v_event uuid := coalesce(p_client_event_id, gen_random_uuid());
BEGIN
  PERFORM public.security_assert_active_session();
  IF NOT public.wh_has_permission(ARRAY['almacen-picking','almacen-supervisor']) THEN
    RAISE EXCEPTION 'Sin permiso para consolidar paquetes' USING ERRCODE = '42501';
  END IF;
  IF cardinality(v_codes) < 2 THEN RAISE EXCEPTION 'Escanee al menos dos paquetes para consolidar'; END IF;

  -- Bloquea los bultos para que nadie los reserve mientras se consolidan
  PERFORM 1 FROM public.wh_packages WHERE upper(package_code) = ANY (v_codes) ORDER BY id FOR UPDATE;
  SELECT count(*), sum(quantity), sum(weight_kg) INTO v_n, v_total, v_kg FROM public.wh_packages WHERE upper(package_code) = ANY (v_codes);
  IF v_n <> cardinality(v_codes) THEN
    SELECT string_agg(c, ', ') INTO v_bad FROM unnest(v_codes) c WHERE NOT EXISTS (SELECT 1 FROM public.wh_packages p WHERE upper(p.package_code) = c);
    RAISE EXCEPTION 'No existe el paquete %', v_bad;
  END IF;
  SELECT * INTO v_first FROM public.wh_packages WHERE upper(package_code) = v_codes[1];
  IF NOT public.can_access_site(v_first.site_id) THEN RAISE EXCEPTION 'Paquete de otra sede'; END IF;

  SELECT string_agg(package_code || ': ' || CASE
      WHEN status <> 'AVAILABLE' THEN 'no está disponible (' || status || ')'
      WHEN lpn_id IS NOT NULL THEN 'está en un LPN; retírelo primero'
      WHEN hold_status IS NOT NULL THEN 'está en ' || lower(hold_status)
      WHEN count_hold THEN 'está en un conteo en curso'
      WHEN site_id <> v_first.site_id THEN 'es de otra sede'
      WHEN coalesce(source_contract_code, '') <> coalesce(v_first.source_contract_code, '') THEN 'es de otro ítem (' || coalesce(source_contract_code, 'sin ítem') || ')'
      WHEN source_product_code <> v_first.source_product_code THEN 'es de otro código (' || source_product_code || ')'
      WHEN coalesce(unit, '') <> coalesce(v_first.unit, '') THEN 'está en otra unidad (' || coalesce(unit, '—') || ')'
    END, '; ') INTO v_bad
  FROM public.wh_packages WHERE upper(package_code) = ANY (v_codes)
    AND (status <> 'AVAILABLE' OR lpn_id IS NOT NULL OR hold_status IS NOT NULL OR count_hold OR site_id <> v_first.site_id
      OR coalesce(source_contract_code, '') <> coalesce(v_first.source_contract_code, '') OR source_product_code <> v_first.source_product_code
      OR coalesce(unit, '') <> coalesce(v_first.unit, ''));
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'No se puede consolidar: %', v_bad; END IF;
  IF p_use_qty IS NULL OR p_use_qty <= 0 OR p_use_qty > v_total THEN
    RAISE EXCEPTION 'La cantidad a usar debe ser mayor que 0 y no superar el total consolidado (%)', v_total;
  END IF;

  SELECT coalesce(max(sequence_no), 0), greatest(coalesce(max(sequence_total), 1), coalesce(max(sequence_no), 0))
    INTO v_seq, v_seq_total FROM public.wh_packages WHERE source_movement_key = v_first.source_movement_key;

  v_new := gen_random_uuid(); v_new_code := public.wh_next_bulto_code(coalesce(nullif(v_first.source_lot, ''), v_first.source_contract_code));
  IF p_use_qty < v_total THEN
    v_rest := gen_random_uuid(); v_rest_code := public.wh_next_bulto_code(coalesce(nullif(v_first.source_lot, ''), v_first.source_contract_code));
  END IF;
  UPDATE public.wh_packages SET status = 'VOID', void_reason = 'Consolidado en ' || v_new_code || coalesce(' (saldo ' || v_rest_code || ')', '')
   WHERE upper(package_code) = ANY (v_codes);

  -- Bulto consolidado (y bulto de saldo): conservan el origen del primero, así la etiqueta mantiene OT, lote y cliente
  INSERT INTO public.wh_packages(id, package_code, source_system, source_document_no, source_contract_code, source_lot, source_product_code, source_unit,
    source_warehouse, source_date, source_movement_key, source_key, transport_request_id, contract_id, site_id, description, quantity, unit, weight_kg,
    sequence_no, sequence_total, location_id, created_by, source_kind)
  VALUES (v_new, v_new_code, v_first.source_system, v_first.source_document_no, v_first.source_contract_code, v_first.source_lot, v_first.source_product_code,
    v_first.source_unit, v_first.source_warehouse, v_first.source_date, v_first.source_movement_key, 'CONS:' || v_new, v_first.transport_request_id,
    v_first.contract_id, v_first.site_id, v_first.description, p_use_qty, v_first.unit, round(v_kg * p_use_qty / v_total, 3),
    v_seq + 1, v_seq_total + 1, v_first.location_id, auth.uid(), v_first.source_kind);
  IF v_rest IS NOT NULL THEN
    INSERT INTO public.wh_packages(id, package_code, source_system, source_document_no, source_contract_code, source_lot, source_product_code, source_unit,
      source_warehouse, source_date, source_movement_key, source_key, transport_request_id, contract_id, site_id, description, quantity, unit, weight_kg,
      sequence_no, sequence_total, location_id, created_by, source_kind)
    VALUES (v_rest, v_rest_code, v_first.source_system, v_first.source_document_no, v_first.source_contract_code, v_first.source_lot, v_first.source_product_code,
      v_first.source_unit, v_first.source_warehouse, v_first.source_date, v_first.source_movement_key, 'CONS:' || v_rest, v_first.transport_request_id,
      v_first.contract_id, v_first.site_id, v_first.description, v_total - p_use_qty, v_first.unit, round(v_kg * (v_total - p_use_qty) / v_total, 3),
      v_seq + 2, v_seq_total + 2, v_first.location_id, auth.uid(), v_first.source_kind);
  END IF;

  INSERT INTO public.wh_scan_events(site_id, package_id, event_type, scanned_code, payload, operator_id, client_event_id)
  VALUES (v_first.site_id, v_new, 'PACKAGE_CONSOLIDATE', v_new_code,
    jsonb_build_object('origen', to_jsonb(v_codes), 'total', v_total, 'usado', p_use_qty, 'paquete', v_new_code, 'saldo', v_rest_code,
      'saldo_qty', v_total - p_use_qty, 'peso_kg', v_kg), auth.uid(), v_event);

  RETURN jsonb_build_object('paquete', v_new_code, 'saldo', v_rest_code, 'total', v_total, 'usado', p_use_qty, 'origen', to_jsonb(v_codes));
END $$;
REVOKE ALL ON FUNCTION public.wh_package_consolidate(text[], numeric, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.wh_package_consolidate(text[], numeric, uuid) TO authenticated;
