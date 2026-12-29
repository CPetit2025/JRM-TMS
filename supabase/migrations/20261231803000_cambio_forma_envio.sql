-- Cambio de la forma de envío (29-12-2026): cuando el transporte pedido (tercerizado o no) no se ejecuta por un cambio de
-- última hora, se registra cómo salió de verdad: personal JRM, encomienda, una unidad JRM o no se envió.
-- Personal y encomienda crean un viaje sin unidad (vehicle_plate EXTERNO, modalidad TERCERO): guía, conformidad, almacén,
-- costo en la partida y cierre siguen el mismo camino que cualquier viaje.

CREATE TABLE IF NOT EXISTS public.request_shipment_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transport_request_id uuid NOT NULL REFERENCES public.transport_requests(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('PERSONAL', 'ENCOMIENDA', 'UNIDAD_JRM', 'NO_ENVIADO')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 10 AND 500),
  dispatch_id uuid REFERENCES public.dispatches(id) ON DELETE SET NULL,
  previous_dispatch_id uuid REFERENCES public.dispatches(id) ON DELETE SET NULL,
  outsourcing_id uuid REFERENCES public.transport_outsourcing(id) ON DELETE SET NULL,
  shipped_at timestamptz,
  cost_pen numeric(12,2) NOT NULL DEFAULT 0 CHECK (cost_pen >= 0),
  receipt_path text,
  -- PERSONAL: name, document, phone, role, travel · ENCOMIENDA: name (agencia), ruc, tracking, pickup_code_note, receiver
  details jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details) = 'object'),
  created_by uuid NOT NULL REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  voided_at timestamptz, voided_by uuid REFERENCES public.profiles(id), void_reason text
);
CREATE INDEX IF NOT EXISTS request_shipment_changes_request_idx ON public.request_shipment_changes(transport_request_id, created_at DESC);
CREATE INDEX IF NOT EXISTS request_shipment_changes_dispatch_idx ON public.request_shipment_changes(dispatch_id);
CREATE INDEX IF NOT EXISTS request_shipment_changes_previous_idx ON public.request_shipment_changes(previous_dispatch_id);
CREATE INDEX IF NOT EXISTS request_shipment_changes_outsourcing_idx ON public.request_shipment_changes(outsourcing_id);
CREATE INDEX IF NOT EXISTS request_shipment_changes_created_by_idx ON public.request_shipment_changes(created_by);
CREATE INDEX IF NOT EXISTS request_shipment_changes_voided_by_idx ON public.request_shipment_changes(voided_by);
ALTER TABLE public.request_shipment_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.request_shipment_changes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.request_shipment_changes TO authenticated;
DROP POLICY IF EXISTS security_active_account ON public.request_shipment_changes;
CREATE POLICY security_active_account ON public.request_shipment_changes AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.is_active_tms_user())) WITH CHECK ((SELECT public.is_active_tms_user()));
DROP POLICY IF EXISTS request_shipment_changes_read ON public.request_shipment_changes;
CREATE POLICY request_shipment_changes_read ON public.request_shipment_changes FOR SELECT TO authenticated
  USING (((SELECT public.has_tms_read_permission('despacho')) OR (SELECT public.has_tms_read_permission('compras-tercerizaciones'))
      OR (SELECT public.has_tms_read_permission('compras-aprobar')) OR (SELECT public.has_tms_read_permission('cierre-economico')))
    AND EXISTS (SELECT 1 FROM public.transport_requests r WHERE r.id = transport_request_id AND public.can_access_site(r.site_id)));

-- El historial de la solicitud admite el nuevo movimiento
DO $chk$
DECLARE v text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO v FROM pg_constraint WHERE conname = 'transport_request_events_action_check' AND conrelid = 'public.transport_request_events'::regclass;
  IF v IS NOT NULL AND position('SHIPMENT_CHANGED' IN v) = 0 THEN
    ALTER TABLE public.transport_request_events DROP CONSTRAINT transport_request_events_action_check;
    EXECUTE 'ALTER TABLE public.transport_request_events ADD CONSTRAINT transport_request_events_action_check ' || replace(v, 'ARRAY[', 'ARRAY[''SHIPMENT_CHANGED''::text, ');
  END IF;
END $chk$;

-- El comprobante usa el mismo depósito que el correo de Compras (ruta/<usuario>/…): se abre a quien puede leer el cambio.
DROP POLICY IF EXISTS shipment_change_files_read ON storage.objects;
CREATE POLICY shipment_change_files_read ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'outsourcing' AND split_part(name, '/', 1) = 'ruta' AND EXISTS (SELECT 1 FROM public.request_shipment_changes c WHERE c.receipt_path = name));

CREATE OR REPLACE FUNCTION public.shipment_label(p_kind text, p_name text DEFAULT NULL) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT concat_ws(' · ', CASE p_kind WHEN 'PERSONAL' THEN 'Personal JRM' WHEN 'ENCOMIENDA' THEN 'Encomienda' WHEN 'UNIDAD_JRM' THEN 'Unidad JRM' ELSE 'No se envió' END,
    nullif(btrim(p_name), ''))
$$;

-- Forma de envío vigente de un viaje (NULL si es un viaje normal)
CREATE OR REPLACE FUNCTION public.dispatch_shipment_kind(p_dispatch uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT c.kind FROM public.request_shipment_changes c WHERE c.dispatch_id = p_dispatch AND c.voided_at IS NULL AND c.kind IN ('PERSONAL', 'ENCOMIENDA') LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.shipment_can_change() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT public.is_active_tms_user() AND public.has_tms_permission('cambio-envio') AND public.has_tms_permission('despacho')
$$;

-- Por qué no se puede cambiar ahora (NULL = se puede)
CREATE OR REPLACE FUNCTION public.shipment_change_locked(p_request uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t record; d record;
BEGIN
  SELECT r.status, r.approved_at, r.attention_mode INTO t FROM public.transport_requests r WHERE r.id = p_request;
  IF t.attention_mode = 'RECOJO_CLIENTE' THEN RETURN 'La recoge el cliente: no lleva transporte de JRM.'; END IF;
  SELECT x.id, x.dispatch_number, x.status, (SELECT count(*) FROM public.dispatch_requests q WHERE q.dispatch_id = x.id) AS stops INTO d
    FROM public.dispatch_requests dr JOIN public.dispatches x ON x.id = dr.dispatch_id
   WHERE dr.transport_request_id = p_request AND x.status <> 'CANCELADO' ORDER BY x.created_at DESC LIMIT 1;
  IF d.id IS NOT NULL THEN
    IF public.dispatch_shipment_kind(d.id) IS NOT NULL THEN RETURN 'La forma de envío ya se cambió.'; END IF;
    IF d.status <> 'PROGRAMADO' THEN
      RETURN format('Ya tiene la ruta %s con salida o cierre registrado. Si esa ruta no se ejecutó, anúlela primero en Programación y Ruteo.', d.dispatch_number);
    END IF;
    IF d.stops > 1 THEN RETURN format('Está en la ruta %s junto con otros servicios. Retírelo primero de esa ruta.', d.dispatch_number); END IF;
    RETURN NULL;
  END IF;
  IF t.status NOT IN ('APROBADA', 'REPROGRAMADA') OR t.approved_at IS NULL THEN
    RETURN 'La solicitud debe estar aprobada y sin atender para cambiar la forma de envío.';
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.shipment_change_context(p_request uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t record; v_change jsonb; v_current jsonb; v_out jsonb; v_routes jsonb; v_can boolean := public.shipment_can_change();
BEGIN
  IF NOT public.is_active_tms_user() OR NOT (public.has_tms_read_permission('despacho') OR public.has_tms_read_permission('compras-tercerizaciones')) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Sin permiso para consultar el envío'); END IF;
  SELECT r.*, c.code AS ot, coalesce(cl.business_name, cc.business_name) AS client INTO t
    FROM public.transport_requests r LEFT JOIN public.contracts c ON c.id = r.contract_id
    LEFT JOIN public.clients cl ON cl.id = r.client_id LEFT JOIN public.clients cc ON cc.id = c.client_id
   WHERE r.id = p_request AND public.can_access_site(r.site_id);
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'Solicitud no encontrada'); END IF;
  SELECT jsonb_build_object('id', d.id, 'number', d.dispatch_number, 'status', d.status, 'modalidad', d.modalidad, 'plate', d.vehicle_plate,
      'driver', coalesce(nullif(d.tercero_conductor, ''), d.driver_name), 'departed_at', d.tercero_salida_at) INTO v_current
    FROM public.dispatch_requests dr JOIN public.dispatches d ON d.id = dr.dispatch_id
   WHERE dr.transport_request_id = p_request AND d.status <> 'CANCELADO' ORDER BY d.created_at DESC LIMIT 1;
  SELECT to_jsonb(c) || jsonb_build_object('label', public.shipment_label(c.kind, c.details->>'name'),
      'by', nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), ''), 'previous_number', (SELECT x.dispatch_number FROM public.dispatches x WHERE x.id = c.previous_dispatch_id)) INTO v_change
    FROM public.request_shipment_changes c LEFT JOIN public.profiles p ON p.id = c.created_by
   WHERE c.transport_request_id = p_request AND c.voided_at IS NULL ORDER BY c.created_at DESC LIMIT 1;
  SELECT jsonb_build_object('id', o.id, 'number', o.number, 'stage', o.stage, 'review_status', o.review_status,
      'to', o.specification->'mail_draft'->>'to', 'cc', o.specification->'mail_draft'->>'cc',
      'providers', (SELECT string_agg(DISTINCT s.business_name, ', ') FROM public.transport_outsourcing_assignments a JOIN public.suppliers s ON s.id = a.supplier_id
        WHERE a.outsourcing_id = o.id AND a.service = 'FLETE' AND a.state IN ('CONFIRMED', 'APPROVED'))) INTO v_out
    FROM public.transport_outsourcing o WHERE o.request_id = p_request;
  -- Unidades JRM que pudieron llevarlo: por salir o en curso (hoy en adelante) y las que ya cerraron operación en 30 días
  IF v_can THEN
    SELECT coalesce(jsonb_agg(q.j ORDER BY q.at DESC), '[]'::jsonb) INTO v_routes FROM (
      SELECT d.scheduled_departure AS at, jsonb_build_object('id', d.id, 'number', d.dispatch_number, 'status', d.status, 'plate', d.vehicle_plate, 'driver', d.driver_name,
        'scheduled_at', d.scheduled_departure, 'open', d.status IN ('PROGRAMADO', 'EN_CURSO', 'EN RUTA'),
        'stops', (SELECT string_agg(DISTINCT coalesce(nullif(CASE WHEN r.request_type = 'RECOJO' THEN r.pickup_district ELSE r.delivery_district END, ''), 'Sin distrito'), ', ')
          FROM public.dispatch_requests x JOIN public.transport_requests r ON r.id = x.transport_request_id WHERE x.dispatch_id = d.id)) AS j
      FROM public.dispatches d
      WHERE public.dispatch_is_own_unit(d) AND d.site_id = t.site_id AND (v_current->>'id') IS DISTINCT FROM d.id::text
        AND (d.status IN ('RETORNO_COMPLETADO', 'CIERRE_OPERATIVO') AND d.scheduled_departure >= now() - interval '30 days'
          OR d.status IN ('PROGRAMADO', 'EN_CURSO', 'EN RUTA') AND (d.scheduled_departure AT TIME ZONE 'America/Lima')::date >= (now() AT TIME ZONE 'America/Lima')::date)
      ORDER BY d.scheduled_departure DESC LIMIT 60) q;
  END IF;
  RETURN jsonb_build_object('success', true, 'can_change', v_can, 'locked', public.shipment_change_locked(p_request),
    'request', jsonb_build_object('id', t.id, 'request_number', t.request_number, 'ot', t.ot, 'client', t.client, 'status', t.status, 'required_at', t.required_at,
      'pickup', concat_ws(' · ', t.pickup_address, t.pickup_district), 'delivery', t.delivery_address, 'has_contract', t.contract_id IS NOT NULL,
      'content', (SELECT string_agg(cc.code, ' · ' ORDER BY cc.code) FROM public.transport_request_components x JOIN public.contracts cc ON cc.id = x.component_contract_id WHERE x.request_id = t.id)),
    'dispatch', v_current, 'change', v_change, 'outsourcing', v_out, 'routes', coalesce(v_routes, '[]'::jsonb),
    'budget', (SELECT b.balance_pen + coalesce(t.reserved_pen, 0) + CASE WHEN v_current->>'status' = 'PROGRAMADO' THEN coalesce((SELECT z.freight_cost FROM public.dispatches z WHERE z.id = (v_current->>'id')::uuid AND z.contract_id = t.contract_id), 0) ELSE 0 END
      FROM public.contract_budgets b WHERE b.contract_id = t.contract_id AND b.concept = 'PARTIDA_TRANSPORTE'));
END $$;

INSERT INTO public.notif_reglas(evento, categoria, descripcion, severidad, permisos, al_solicitante, activo, updated_at)
VALUES ('ENVIO_CAMBIADO', 'TRANSPORTE', 'Cambio de la forma de envío (personal JRM, encomienda, unidad JRM o no enviado)', 'info', ARRAY['compras-tercerizaciones', 'despacho-aprobacion'], false, true, now())
ON CONFLICT (evento) DO NOTHING;

CREATE OR REPLACE FUNCTION public.shipment_change(p_request uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t public.transport_requests%ROWTYPE; o public.transport_outsourcing%ROWTYPE; b public.contract_budgets%ROWTYPE; r public.dispatches%ROWTYPE; a record;
  v_kind text := upper(coalesce(p->>'kind', '')); v_reason text := btrim(coalesce(p->>'reason', '')); v_details jsonb := coalesce(p->'details', '{}'::jsonb);
  v_name text; v_cost numeric := coalesce(nullif(p->>'cost', '')::numeric, 0); v_at timestamptz := nullif(p->>'shipped_at', '')::timestamptz; v_receipt text := nullif(btrim(p->>'receipt'), '');
  v_locked text; v_prev uuid; v_dispatch uuid; v_label text; v_items jsonb; v_res jsonb; v_warning text; v_id uuid; v_actor text; v_next text;
BEGIN
  IF NOT public.shipment_can_change() THEN RAISE EXCEPTION 'Solo el Supervisor de Transporte o un administrador cambia la forma de envío'; END IF;
  SELECT * INTO t FROM public.transport_requests WHERE id = p_request FOR UPDATE;
  IF t.id IS NULL OR NOT public.can_access_site(t.site_id) THEN RAISE EXCEPTION 'Solicitud no encontrada'; END IF;
  IF v_kind NOT IN ('PERSONAL', 'ENCOMIENDA', 'UNIDAD_JRM', 'NO_ENVIADO') OR jsonb_typeof(v_details) <> 'object' THEN RAISE EXCEPTION 'Elija cómo se envió'; END IF;
  IF length(v_reason) NOT BETWEEN 10 AND 500 THEN RAISE EXCEPTION 'Explique el motivo del cambio (10 a 500 caracteres)'; END IF;
  v_locked := public.shipment_change_locked(p_request);
  IF v_locked IS NOT NULL THEN RAISE EXCEPTION '%', v_locked; END IF;

  v_name := regexp_replace(btrim(coalesce(v_details->>'name', '')), '\s+', ' ', 'g');
  IF v_kind IN ('PERSONAL', 'ENCOMIENDA') THEN
    IF v_at IS NULL THEN RAISE EXCEPTION 'Indique la fecha y hora de envío'; END IF;
    IF v_at > now() + interval '5 minutes' THEN RAISE EXCEPTION 'La fecha de envío no puede ser futura: registre el cambio cuando la carga ya salió'; END IF;
    IF v_at < now() - interval '60 days' THEN RAISE EXCEPTION 'La fecha de envío es demasiado antigua (máximo 60 días)'; END IF;
    IF v_cost < 0 OR v_cost > 1000000 OR v_cost <> round(v_cost, 2) THEN RAISE EXCEPTION 'El costo debe tener como máximo dos decimales'; END IF;
    IF v_receipt IS NOT NULL AND (v_receipt NOT LIKE 'ruta/' || auth.uid() || '/%' OR NOT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'outsourcing' AND name = v_receipt)) THEN
      RAISE EXCEPTION 'El comprobante no está disponible. Vuelva a adjuntarlo'; END IF;
    IF v_cost > 0 AND v_receipt IS NULL THEN RAISE EXCEPTION 'Adjunte el comprobante del gasto'; END IF;
  END IF;
  IF v_kind = 'PERSONAL' THEN
    IF length(v_name) NOT BETWEEN 5 AND 120 THEN RAISE EXCEPTION 'Indique el nombre completo de la persona que llevó la carga'; END IF;
    IF coalesce(v_details->>'document', '') !~ '^[A-Za-z0-9]{8,12}$' THEN RAISE EXCEPTION 'Indique el DNI o carné de extranjería de la persona (8 a 12 caracteres)'; END IF;
    IF regexp_replace(coalesce(v_details->>'phone', ''), '\D', '', 'g') !~ '^\d{7,15}$' THEN RAISE EXCEPTION 'Indique un teléfono de contacto'; END IF;
    IF length(btrim(coalesce(v_details->>'role', ''))) < 3 THEN RAISE EXCEPTION 'Indique el cargo o área de la persona'; END IF;
  ELSIF v_kind = 'ENCOMIENDA' THEN
    IF length(v_name) NOT BETWEEN 3 AND 120 THEN RAISE EXCEPTION 'Indique la agencia de encomiendas'; END IF;
    IF length(btrim(coalesce(v_details->>'tracking', ''))) < 3 THEN RAISE EXCEPTION 'Indique el número de guía o de envío de la agencia'; END IF;
    IF nullif(btrim(v_details->>'ruc'), '') IS NOT NULL AND btrim(v_details->>'ruc') !~ '^\d{11}$' THEN RAISE EXCEPTION 'El RUC de la agencia debe tener 11 dígitos'; END IF;
    IF v_cost <= 0 THEN RAISE EXCEPTION 'Indique el costo de la encomienda sin IGV'; END IF;
    IF v_receipt IS NULL THEN RAISE EXCEPTION 'Adjunte el comprobante de la encomienda'; END IF;
  END IF;

  -- La ruta programada que no se ejecutó se cancela con el mismo motivo (libera unidad y partida)
  SELECT d.id INTO v_prev FROM public.dispatch_requests dr JOIN public.dispatches d ON d.id = dr.dispatch_id
   WHERE dr.transport_request_id = p_request AND d.status = 'PROGRAMADO' LIMIT 1;
  IF v_prev IS NOT NULL THEN
    v_res := public.cancel_dispatch(v_prev, 'Cambio de la forma de envío: ' || v_reason);
    IF NOT coalesce((v_res->>'success')::boolean, false) THEN RAISE EXCEPTION '%', coalesce(v_res->>'error', 'No se pudo cancelar la ruta anterior'); END IF;
    SELECT * INTO t FROM public.transport_requests WHERE id = p_request;
  END IF;

  SELECT * INTO o FROM public.transport_outsourcing WHERE request_id = p_request FOR UPDATE;
  v_label := public.shipment_label(v_kind, CASE WHEN v_kind IN ('PERSONAL', 'ENCOMIENDA') THEN v_name END);

  IF v_kind IN ('PERSONAL', 'ENCOMIENDA') THEN
    IF t.contract_id IS NULL THEN
      v_items := jsonb_build_array(jsonb_build_object('id', p_request, 'freight_share_pen', v_cost));
      PERFORM public.validate_mixed_dispatch(v_items, 'GR', v_cost);
    ELSIF v_cost > 0 THEN
      SELECT * INTO b FROM public.contract_budgets WHERE contract_id = t.contract_id AND concept = 'PARTIDA_TRANSPORTE' FOR UPDATE;
      IF b.id IS NULL THEN RAISE EXCEPTION 'La OT no tiene partida de transporte: pida a Control presupuestal que la asigne'; END IF;
      IF b.balance_pen + coalesce(t.reserved_pen, 0) < v_cost THEN
        RAISE EXCEPTION 'Saldo insuficiente en la partida de transporte: disponible S/ %, costo S/ %', b.balance_pen + coalesce(t.reserved_pen, 0), v_cost; END IF;
    END IF;
    v_id := gen_random_uuid();
    INSERT INTO public.dispatches(dispatch_number, driver_id, driver_name, vehicle_plate, scheduled_departure, status, estimated_distance_km, freight_cost, contract_id,
      docs_required, created_by, modalidad, tercero_conductor, tercero_telefono, tercero_doc, site_id, programming_notes)
    VALUES ('DESP-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)), NULL, v_label, 'EXTERNO', v_at, 'PROGRAMADO', 0, v_cost, t.contract_id,
      false, auth.uid(), 'TERCERO', v_label, nullif(btrim(v_details->>'phone'), ''), CASE v_kind WHEN 'PERSONAL' THEN v_details->>'document' ELSE left(btrim(v_details->>'tracking'), 60) END, t.site_id,
      'Cambio de la forma de envío: ' || v_reason)
    RETURNING id INTO v_dispatch;
    -- El registro va antes que la parada: las reglas de flete lo consultan para admitir un envío sin costo
    INSERT INTO public.request_shipment_changes(id, transport_request_id, kind, reason, dispatch_id, previous_dispatch_id, outsourcing_id, shipped_at, cost_pen, receipt_path, details, created_by)
    VALUES (v_id, p_request, v_kind, v_reason, v_dispatch, v_prev, o.id, v_at, v_cost, v_receipt, v_details || jsonb_build_object('name', v_name), auth.uid());
    INSERT INTO public.dispatch_requests(dispatch_id, transport_request_id, status, document_type, sequence_order) VALUES (v_dispatch, p_request, 'PROGRAMADO', 'GR', 1);
    UPDATE public.transport_requests SET status = 'ASIGNADA' WHERE id = p_request;
    IF t.contract_id IS NULL THEN
      PERFORM public.reserve_mixed_dispatch(v_dispatch, v_items);
    ELSIF v_cost > 0 THEN
      UPDATE public.contract_budgets SET reserved_pen = reserved_pen + v_cost, updated_at = now() WHERE id = b.id;
      INSERT INTO public.contract_services(contract_id, service_type, description, amount_pen, service_date, plate, driver_name, category, created_by, dispatch_id, provider_ruc, provider_name)
      SELECT t.contract_id, 'FLETE', v_label || ' · viaje ' || d.dispatch_number || ' · ' || t.request_number, v_cost, (v_at AT TIME ZONE 'America/Lima')::date, 'EXTERNO', v_label, 'Contrato', auth.uid(), v_dispatch,
        CASE WHEN v_kind = 'ENCOMIENDA' THEN nullif(btrim(v_details->>'ruc'), '') END, v_name FROM public.dispatches d WHERE d.id = v_dispatch;
    END IF;
    -- La salida pasa por las mismas reglas (contenido confirmado, almacén, hallazgos). Si algo falta, el envío queda registrado y se avisa.
    BEGIN
      v_res := public.tercero_salida_core(v_dispatch, v_at, 'CAMBIO DE ENVÍO');
      IF NOT coalesce((v_res->>'success')::boolean, false) THEN v_warning := v_res->>'error'; END IF;
    EXCEPTION WHEN raise_exception THEN v_warning := SQLERRM;
    END;
  ELSIF v_kind = 'UNIDAD_JRM' THEN
    SELECT * INTO r FROM public.dispatches WHERE id = nullif(p->>'dispatch_id', '')::uuid FOR UPDATE;
    IF r.id IS NULL OR r.site_id IS DISTINCT FROM t.site_id OR NOT public.dispatch_is_own_unit(r) THEN RAISE EXCEPTION 'Elija la ruta de la unidad JRM que llevó la carga'; END IF;
    IF r.status NOT IN ('RETORNO_COMPLETADO', 'CIERRE_OPERATIVO') THEN
      RAISE EXCEPTION 'La ruta % está %: use «Agregar servicio» si sigue abierta; si ya se liquidó no admite más servicios', r.dispatch_number, lower(replace(r.status, '_', ' ')); END IF;
    IF r.scheduled_departure < now() - interval '30 days' THEN RAISE EXCEPTION 'La ruta % tiene más de 30 días', r.dispatch_number; END IF;
    v_dispatch := r.id; v_label := v_label || ' · ' || r.vehicle_plate || ' · viaje ' || r.dispatch_number;
    PERFORM public.request_content_assert(ARRAY[p_request]);
    PERFORM public.wms_release_assert(ARRAY[p_request], r.id);
    INSERT INTO public.dispatch_requests(dispatch_id, transport_request_id, status, document_type, sequence_order)
    VALUES (r.id, p_request, 'PROGRAMADO', 'GR', (SELECT coalesce(max(sequence_order), 0) + 1 FROM public.dispatch_requests WHERE dispatch_id = r.id));
    UPDATE public.transport_requests SET status = 'ASIGNADA' WHERE id = p_request;
    INSERT INTO public.request_shipment_changes(transport_request_id, kind, reason, dispatch_id, previous_dispatch_id, outsourcing_id, shipped_at, details, created_by)
    VALUES (p_request, v_kind, v_reason, r.id, v_prev, o.id, r.scheduled_departure, jsonb_build_object('plate', r.vehicle_plate, 'driver', r.driver_name), auth.uid()) RETURNING id INTO v_id;
  ELSE
    v_next := upper(coalesce(v_details->>'next', ''));
    IF v_next = 'CANCELAR' THEN
      PERFORM public.set_transport_request_status(p_request, 'CANCELADA', NULL);
      UPDATE public.transport_outsourcing SET review_status = 'CANCELLED', version = version + 1, updated_at = now() WHERE id = o.id AND review_status <> 'CANCELLED';
      v_label := 'No se envió · solicitud cancelada';
    ELSIF v_next = 'REPROGRAMAR' THEN
      v_at := nullif(v_details->>'required_at', '')::timestamptz;
      IF v_at IS NULL OR v_at <= now() THEN RAISE EXCEPTION 'Indique la nueva fecha y hora de atención'; END IF;
      PERFORM public.set_transport_request_status_at(p_request, 'REPROGRAMADA', (v_at AT TIME ZONE 'America/Lima')::date, v_at, NULL);
      v_label := 'No se envió · reprogramada para el ' || to_char(v_at AT TIME ZONE 'America/Lima', 'DD/MM/YYYY HH24:MI');
    ELSE RAISE EXCEPTION 'Indique si la solicitud se reprograma o se cancela'; END IF;
    INSERT INTO public.request_shipment_changes(transport_request_id, kind, reason, previous_dispatch_id, outsourcing_id, details, created_by)
    VALUES (p_request, v_kind, v_reason, v_prev, o.id, v_details, auth.uid()) RETURNING id INTO v_id;
  END IF;

  -- La tercerización del transporte queda como no ejecutada: proveedor liberado (si se reprograma, se conserva) y constancia en su historial
  IF o.id IS NOT NULL THEN
    FOR a IN SELECT x.id, x.version FROM public.transport_outsourcing_assignments x WHERE x.outsourcing_id = o.id AND x.service = 'FLETE' AND x.state NOT IN ('CANCELLED', 'COMPLETED') AND coalesce(v_next, '') <> 'REPROGRAMAR' LOOP
      PERFORM public.outsourcing_assignment_action(a.id, a.version, 'CANCEL', 'No ejecutada: ' || v_reason);
    END LOOP;
    SELECT coalesce(nullif(btrim(concat_ws(' ', q.first_name, q.last_name)), ''), auth.uid()::text) INTO v_actor FROM public.profiles q WHERE q.id = auth.uid();
    INSERT INTO public.transport_outsourcing_events(outsourcing_id, stage, actor_id, actor_name, note, snapshot)
    VALUES (o.id, o.stage, auth.uid(), v_actor, v_label || '. Motivo: ' || v_reason, jsonb_build_object('action', 'SHIPMENT_CHANGED', 'kind', v_kind, 'change_id', v_id));
  END IF;
  INSERT INTO public.transport_request_events(request_id, actor_id, action, previous_state, next_state)
  VALUES (p_request, auth.uid(), 'SHIPMENT_CHANGED', jsonb_build_object('previous_dispatch_id', v_prev), jsonb_build_object('kind', v_kind, 'label', v_label, 'reason', v_reason, 'cost_pen', v_cost, 'dispatch_id', v_dispatch));
  IF v_dispatch IS NOT NULL THEN
    INSERT INTO public.dispatch_events(dispatch_id, event_type, description, created_by) VALUES (v_dispatch, 'CAMBIO_ENVIO', t.request_number || ': ' || v_label || '. Motivo: ' || v_reason, auth.uid()::text);
  END IF;
  PERFORM public.notif_emit('ENVIO_CAMBIADO', 'envio-' || v_id, t.request_number || ': ' || v_label,
    concat_ws(' · ', 'ST-' || o.number || CASE WHEN v_next = 'REPROGRAMAR' THEN ' reprogramada' ELSE ' no ejecutada' END, 'Motivo: ' || v_reason), CASE WHEN o.id IS NOT NULL THEN '/despacho/tercerizaciones' ELSE '/despacho' END, NULL);
  RETURN jsonb_build_object('success', true, 'id', v_id, 'label', v_label, 'dispatch_id', v_dispatch, 'warning', v_warning,
    'dispatch_number', (SELECT d.dispatch_number FROM public.dispatches d WHERE d.id = v_dispatch),
    'previous_dispatch_id', v_prev, 'previous_dispatch_number', (SELECT d.dispatch_number FROM public.dispatches d WHERE d.id = v_prev));
EXCEPTION WHEN raise_exception OR check_violation OR insufficient_privilege THEN
  RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END $$;

-- Deshacer un envío por personal o encomienda mal registrado, solo mientras no tenga salida
CREATE OR REPLACE FUNCTION public.shipment_change_void(p_request uuid, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c public.request_shipment_changes%ROWTYPE; v_res jsonb;
BEGIN
  IF NOT public.shipment_can_change() THEN RAISE EXCEPTION 'Solo el Supervisor de Transporte o un administrador cambia la forma de envío'; END IF;
  PERFORM 1 FROM public.transport_requests t WHERE t.id = p_request AND public.can_access_site(t.site_id) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Solicitud no encontrada'; END IF;
  IF length(btrim(coalesce(p_reason, ''))) NOT BETWEEN 10 AND 500 THEN RAISE EXCEPTION 'Explique por qué se anula (10 a 500 caracteres)'; END IF;
  SELECT * INTO c FROM public.request_shipment_changes WHERE transport_request_id = p_request AND voided_at IS NULL AND kind IN ('PERSONAL', 'ENCOMIENDA') ORDER BY created_at DESC LIMIT 1 FOR UPDATE;
  IF c.id IS NULL THEN RAISE EXCEPTION 'No hay un cambio de envío vigente'; END IF;
  v_res := public.cancel_dispatch(c.dispatch_id, 'Cambio de envío anulado: ' || btrim(p_reason));
  IF NOT coalesce((v_res->>'success')::boolean, false) THEN RAISE EXCEPTION '%', coalesce(v_res->>'error', 'No se pudo anular'); END IF;
  UPDATE public.request_shipment_changes SET voided_at = now(), voided_by = auth.uid(), void_reason = btrim(p_reason) WHERE id = c.id;
  RETURN jsonb_build_object('success', true);
EXCEPTION WHEN raise_exception THEN RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END $$;

-- Si el viaje se cancela por otra pantalla, el cambio de envío deja de estar vigente
CREATE OR REPLACE FUNCTION public.shipment_change_dispatch_cancelled() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE public.request_shipment_changes SET voided_at = now(), voided_by = auth.uid(), void_reason = 'Viaje cancelado' WHERE dispatch_id = NEW.id AND voided_at IS NULL;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS shipment_change_dispatch_cancelled ON public.dispatches;
CREATE TRIGGER shipment_change_dispatch_cancelled AFTER UPDATE OF status ON public.dispatches FOR EACH ROW
  WHEN (NEW.status = 'CANCELADO' AND OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION public.shipment_change_dispatch_cancelled();

UPDATE public.roles SET permissions = permissions || '["cambio-envio"]'::jsonb
 WHERE name = 'Supervisor de Transporte' AND jsonb_typeof(permissions) = 'array' AND NOT permissions ? 'cambio-envio';

-- Funciones existentes: un viaje EXTERNO de modalidad TERCERO es un envío de JRM, no un recojo del cliente
DO $patch$
DECLARE v text; n text; f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ('dispatch_ot_freight_check', E' v_own := d.modalidad <> ''TERCERO'';', E' -- Personal JRM o encomienda: el costo lo valida shipment_change (puede ser cero)\n IF public.dispatch_shipment_kind(p_dispatch_id) IS NOT NULL THEN RETURN; END IF;\n v_own := d.modalidad <> ''TERCERO'';'),
    ('servicios_ejecutados_report', 'CASE WHEN upper(btrim(coalesce(d.vehicle_plate, ''''))) = ''EXTERNO'' THEN ''EXTERNO''', 'CASE WHEN upper(btrim(coalesce(d.vehicle_plate, ''''))) = ''EXTERNO'' AND d.modalidad IS DISTINCT FROM ''TERCERO'' THEN ''EXTERNO'''),
    ('servicios_ejecutados_report', 'coalesce(su.business_name, ca.business_name, ''Tercero sin proveedor'')', 'coalesce(su.business_name, ca.business_name, CASE WHEN k.placa = ''EXTERNO'' THEN k.conductor END, ''Tercero sin proveedor'')'),
    ('servicios_ejecutados_report', '''placa'', CASE WHEN k.modalidad = ''EXTERNO'' THEN NULL', '''placa'', CASE WHEN k.modalidad = ''EXTERNO'' OR k.placa = ''EXTERNO'' THEN NULL'),
    ('guias_doc_servicios', 'OR upper(btrim(coalesce(dr.vehicle_plate, ''''))) = ''EXTERNO'' THEN', 'OR (upper(btrim(coalesce(dr.vehicle_plate, ''''))) = ''EXTERNO'' AND dr.modalidad IS DISTINCT FROM ''TERCERO'') THEN'),
    ('guia_doc_servicio', 'OR upper(btrim(coalesce(d.vehicle_plate, ''''))) = ''EXTERNO'' THEN', 'OR (upper(btrim(coalesce(d.vehicle_plate, ''''))) = ''EXTERNO'' AND d.modalidad IS DISTINCT FROM ''TERCERO'') THEN'),
    ('guia_doc_tms', 'OR upper(btrim(coalesce(d.vehicle_plate, ''''))) = ''EXTERNO'' THEN', 'OR (upper(btrim(coalesce(d.vehicle_plate, ''''))) = ''EXTERNO'' AND d.modalidad IS DISTINCT FROM ''TERCERO'') THEN'),
    ('outsourcing_control', '''stops'',(SELECT count(*)', '''shipment'',(SELECT jsonb_build_object(''kind'',h.kind,''label'',public.shipment_label(h.kind,h.details->>''name''),''reason'',h.reason,''cost'',h.cost_pen) FROM request_shipment_changes h WHERE h.transport_request_id=o.request_id AND h.voided_at IS NULL AND (h.dispatch_id=d.id OR (h.kind=''NO_ENVIADO'' AND d.id IS NULL AND t.status=''CANCELADA'')) ORDER BY h.created_at DESC LIMIT 1),''stops'',(SELECT count(*)'),
    ('outsourcing_control', 'd.modalidad=''TERCERO'' AND d.status<>''CANCELADO'' AND NOT', 'd.modalidad=''TERCERO'' AND d.status<>''CANCELADO'' AND public.dispatch_shipment_kind(d.id) IS NULL AND NOT')
  ) z(fn, old, new) LOOP
    SELECT pg_get_functiondef(p.oid) INTO STRICT v FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = f.fn;
    IF position(f.new IN v) > 0 THEN CONTINUE; END IF;
    n := replace(v, f.old, f.new);
    IF n = v THEN RAISE EXCEPTION 'No se encontró el texto a cambiar en %: %', f.fn, f.old; END IF;
    EXECUTE n;
  END LOOP;
END $patch$;

REVOKE ALL ON FUNCTION public.shipment_label(text, text), public.dispatch_shipment_kind(uuid), public.shipment_can_change(), public.shipment_change_locked(uuid),
  public.shipment_change_context(uuid), public.shipment_change(uuid, jsonb), public.shipment_change_void(uuid, text), public.shipment_change_dispatch_cancelled() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.shipment_change_context(uuid), public.shipment_change(uuid, jsonb), public.shipment_change_void(uuid, text) TO authenticated;
