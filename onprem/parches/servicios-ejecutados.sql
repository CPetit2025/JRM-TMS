-- Reporte de servicios ejecutados (on-prem): una fila por solicitud dentro de cada viaje que salió (todo viaje que no
-- está PROGRAMADO ni CANCELADO), con flota propia, terceros y recojos por el cliente (placa EXTERNO). Idempotente.
-- «Empresa» = transportista: JRM para la flota propia; razón social del proveedor para los terceros.
-- Fecha del servicio: salida del viaje (GPS, manual, odómetro o salida del tercero; si falta, la programada), hora de Lima.
-- Costo en soles sin IGV, por solicitud:
--   PROPIA y TERCERO (mismo cálculo; la flota propia ya no muestra la tarifa referencial de la solicitud):
--            · FINAL       cierre económico del viaje CERRADO: flete final (o aplicado) de la solicitud; si no lo tiene,
--                          el final del viaje (o el aplicado, el acordado o el programado) repartido.
--            · PROGRAMADO  si no: flete acordado de la solicitud (etapas o reserva por OT no liberada); si no lo tiene, el
--                          acordado o programado del viaje repartido.
--   Tarifario: lo que da hoy el Tarifario de Transporte para la placa y paradas del viaje (flota propia y terceros con
--              tarifario, p. ej. RODTOBER), repartido como el costo. Vacío si falta tarifa. «referencial»: tarifa estimada
--              de la solicitud al crearla (sin placa), solo como dato.
-- Ruta con varios servicios que llevan flete: cada destino se cobra con su tarifa (se suman, no se consolida). El costo y el
-- tarifario de la ruta se reparten según la tarifa del destino de cada servicio, dividida entre los servicios del mismo cliente que van al
-- mismo distrito (reparto_tarifario). Si a algún servicio le falta tarifa, el costo queda como se programó.
--   EXTERNO  · SIN_COSTO   recojo hecho por el propio cliente.
-- Reparto: solo el saldo del viaje (monto del viaje menos lo que ya tienen las solicitudes con monto propio) entre las
-- solicitudes sin monto, por peso estimado si todas ellas lo tienen o en partes iguales; la última recibe el residuo de
-- redondeo para que el viaje cuadre al céntimo (columna costo_prorrateado).
-- Sin evidencia: viaje sin salida registrada ni guía ni conformidad (p. ej. cerrado a mano desde PROGRAMADO).
BEGIN;

-- Tarifa del viaje según el Tarifario de Transporte (null si no aplica, falta alguna tarifa o no hay permiso)
CREATE OR REPLACE FUNCTION public.report_dispatch_tariff(p_dispatch uuid, p_date date) RETURNS numeric
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE d record; v_ids uuid[]; q jsonb;
BEGIN
  SELECT x.vehicle_plate, x.modalidad, x.carrier_id INTO d FROM public.dispatches x WHERE x.id = p_dispatch;
  IF NOT FOUND OR upper(btrim(coalesce(d.vehicle_plate, ''))) IN ('', 'EXTERNO') THEN RETURN NULL; END IF;
  IF d.modalidad = 'TERCERO' AND NOT EXISTS (SELECT 1 FROM public.carriers c WHERE c.id = d.carrier_id AND c.uses_freight_tariff) THEN RETURN NULL; END IF;
  SELECT array_agg(r.transport_request_id ORDER BY r.sequence_order NULLS LAST) INTO v_ids FROM public.dispatch_requests r
  WHERE r.dispatch_id = p_dispatch AND coalesce(r.status, '') NOT IN ('CANCELADO', 'RETIRADO');
  IF v_ids IS NULL THEN RETURN NULL; END IF;
  q := public.route_tariff_quote(v_ids, upper(btrim(d.vehicle_plate)), CASE WHEN d.modalidad = 'TERCERO' THEN d.carrier_id END, p_date);
  IF jsonb_array_length(coalesce(q->'missing', '[]'::jsonb)) > 0 OR coalesce((q->>'freight_total')::numeric, 0) <= 0 THEN RETURN NULL; END IF;
  RETURN (q->>'freight_total')::numeric;
EXCEPTION WHEN others THEN RETURN NULL;
END $$;

-- Tarifa de cada servicio de la ruta a su propio destino (route_service_tariffs); null si la ruta no se rige por el tarifario
CREATE OR REPLACE FUNCTION public.report_service_tariffs(p_dispatch uuid, p_date date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE d record; v_ids uuid[];
BEGIN
  SELECT x.vehicle_plate, x.modalidad, x.carrier_id INTO d FROM public.dispatches x WHERE x.id = p_dispatch;
  IF NOT FOUND OR upper(btrim(coalesce(d.vehicle_plate, ''))) IN ('', 'EXTERNO') THEN RETURN NULL; END IF;
  IF d.modalidad = 'TERCERO' AND NOT EXISTS (SELECT 1 FROM public.carriers c WHERE c.id = d.carrier_id AND c.uses_freight_tariff) THEN RETURN NULL; END IF;
  SELECT array_agg(r.transport_request_id) INTO v_ids FROM public.dispatch_requests r
  WHERE r.dispatch_id = p_dispatch AND coalesce(r.status, '') NOT IN ('CANCELADO', 'RETIRADO');
  IF v_ids IS NULL THEN RETURN NULL; END IF;
  RETURN public.route_service_tariffs(v_ids, upper(btrim(d.vehicle_plate)), CASE WHEN d.modalidad = 'TERCERO' THEN d.carrier_id END, p_date);
EXCEPTION WHEN others THEN RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.servicios_ejecutados_report(p_from date, p_to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.security_assert_active_session();
  IF NOT (public.is_tms_admin() OR public.has_tms_read_permission('despacho') OR public.has_tms_read_permission('cierre-economico')
     OR public.has_tms_read_permission('contratos-servicios') OR public.has_tms_read_permission('control-presupuestal')) THEN
    RAISE EXCEPTION 'Sin permiso para el reporte de servicios ejecutados' USING ERRCODE = '42501'; END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 366 THEN RAISE EXCEPTION 'Elija un período de hasta un año'; END IF;
  RETURN coalesce((
    WITH v AS (
      SELECT d.id did, d.dispatch_number, d.status ds, d.carrier_id, d.freight_cost,
        CASE WHEN upper(btrim(coalesce(d.vehicle_plate, ''))) = 'EXTERNO' THEN 'EXTERNO'
             WHEN d.modalidad = 'TERCERO' THEN 'TERCERO' ELSE 'PROPIA' END modalidad,
        upper(btrim(d.vehicle_plate)) placa,
        CASE WHEN d.modalidad = 'TERCERO' THEN coalesce(nullif(d.tercero_conductor, ''), d.driver_name)
             ELSE coalesce(nullif(d.driver_name, ''), (SELECT nullif(btrim(concat_ws(' ', dr.first_name, dr.last_name)), '') FROM public.drivers dr WHERE dr.id = d.driver_id)) END conductor,
        ((coalesce(d.gps_plant_exit_at, d.departure_time, d.start_odometer_at, d.tercero_salida_at, d.scheduled_departure)) AT TIME ZONE 'America/Lima')::date fecha,
        coalesce(d.gps_plant_exit_at, d.departure_time, d.start_odometer_at, d.tercero_salida_at) IS NULL
          AND NOT EXISTS (SELECT 1 FROM public.delivery_submissions sb WHERE sb.dispatch_id = d.id)
          AND NOT EXISTS (SELECT 1 FROM public.delivery_conformities c WHERE c.dispatch_id = d.id) sin_evidencia,
        ec.status econ,
        -- Monto del viaje según el estado del cierre (se reparte solo si alguna solicitud no tiene monto propio)
        CASE WHEN ec.status = 'CERRADO' THEN coalesce(fs.final_pen, fs.final_applied_pen, fs.agreed_pen, d.freight_cost)
             ELSE coalesce(fs.agreed_pen, d.freight_cost) END monto_viaje
      FROM public.dispatches d
      LEFT JOIN public.dispatch_freight_stages fs ON fs.dispatch_id = d.id
      LEFT JOIN public.economic_closures ec ON ec.dispatch_id = d.id
      WHERE d.status NOT IN ('PROGRAMADO', 'CANCELADO') AND public.can_access_site(d.site_id)
        AND ((coalesce(d.gps_plant_exit_at, d.departure_time, d.start_odometer_at, d.tercero_salida_at, d.scheduled_departure)) AT TIME ZONE 'America/Lima')::date BETWEEN p_from AND p_to),
    s AS (
      SELECT v.*, r.sequence_order, t.id rid, public.tariff_district_key(public.request_tariff_district(t.request_type, t.pickup_district, t.delivery_district)) dk, t.request_number, t.request_type, t.department, t.reference_type, t.reference_number,
        t.purchase_order, t.client_id, t.supplier_id, t.pickup_customer, coalesce(t.contract_id, rf.contract_id) contract_id,
        nullif(t.estimated_weight, 0) peso,
        CASE WHEN v.modalidad = 'PROPIA' THEN public.request_referential_freight(t.id) END referencial,
        CASE WHEN v.modalidad = 'EXTERNO' THEN NULL
             WHEN v.econ = 'CERRADO' THEN coalesce(rs.final_pen, rs.final_applied_pen)
             ELSE coalesce(rs.agreed_pen, CASE WHEN coalesce(rf.status, '') <> 'LIBERADO' THEN rf.amount_pen END) END propio
      FROM v JOIN public.dispatch_requests r ON r.dispatch_id = v.did AND coalesce(r.status, '') NOT IN ('CANCELADO', 'RETIRADO')
      JOIN public.transport_requests t ON t.id = r.transport_request_id
      LEFT JOIN public.dispatch_request_freight_stages rs ON rs.dispatch_id = v.did AND rs.request_id = t.id
      LEFT JOIN public.dispatch_request_freight rf ON rf.dispatch_id = v.did AND rf.request_id = t.id),
    p AS (
      SELECT s.*,
        greatest(s.monto_viaje - coalesce(sum(s.propio) OVER w, 0), 0) saldo,
        count(*) FILTER (WHERE s.propio IS NULL) OVER w n_sin,
        count(*) FILTER (WHERE s.propio IS NULL AND s.peso > 0) OVER w n_sin_con_peso,
        sum(s.peso) FILTER (WHERE s.propio IS NULL) OVER w peso_sin,
        CASE WHEN s.propio IS NULL THEN row_number() OVER (PARTITION BY s.did, s.propio IS NULL ORDER BY s.sequence_order NULLS LAST, s.request_number) END orden_sin
      FROM s WINDOW w AS (PARTITION BY s.did)),
    c AS (
      SELECT p.*,
        CASE WHEN p.propio IS NOT NULL OR p.modalidad = 'EXTERNO' THEN NULL
             WHEN p.n_sin_con_peso = p.n_sin AND p.peso_sin > 0 THEN p.peso / p.peso_sin ELSE 1.0 / p.n_sin END cuota
      FROM p),
    r AS (
      SELECT c.*, CASE WHEN c.cuota IS NOT NULL AND c.saldo IS NOT NULL THEN round(c.saldo * c.cuota, 2) END parte FROM c),
    k AS (
      SELECT r.*,
        CASE WHEN r.modalidad = 'EXTERNO' THEN 'SIN_COSTO'
             WHEN r.econ = 'CERRADO' THEN 'FINAL' ELSE 'PROGRAMADO' END estado_costo,
        CASE WHEN r.modalidad = 'EXTERNO' THEN NULL
             WHEN r.propio IS NOT NULL THEN r.propio
             -- La última solicitud sin monto recibe el residuo de redondeo: el viaje cuadra al céntimo
             WHEN r.orden_sin = r.n_sin THEN r.saldo - coalesce(sum(r.parte) OVER (PARTITION BY r.did) - r.parte, 0)
             ELSE r.parte END costo,
        r.modalidad <> 'EXTERNO' AND r.propio IS NULL AND r.n_sin > 1 AND r.saldo IS NOT NULL prorrateado
      FROM r),
    -- Reparto por servicio (opción B): en una ruta con varios servicios que llevan flete, el costo de la ruta y su tarifario
    -- se reparten según la tarifa de cada servicio a su propio destino (el destino más caro carga más). Si algún servicio
    -- no tiene tarifa, el costo queda como se programó y el tarifario de la ruta, en proporción al costo.
    kv AS (SELECT k.*, (k.modalidad <> 'EXTERNO' AND NOT (k.modalidad = 'PROPIA' AND coalesce(k.request_type, '') = 'RECOJO')) valorado FROM k),
    tv AS MATERIALIZED (
      SELECT kv.did, public.report_dispatch_tariff(kv.did, min(kv.fecha)) tarifa_viaje,
        CASE WHEN count(*) FILTER (WHERE kv.valorado) > 1 THEN public.report_service_tariffs(kv.did, min(kv.fecha)) END st,
        -- Recojos de flota propia: tarifa al distrito de recojo (solo medición; no reparte el costo programado)
        CASE WHEN bool_or(kv.modalidad = 'PROPIA' AND coalesce(kv.request_type, '') = 'RECOJO')
             THEN public.route_pickup_tariffs(array_agg(kv.rid) FILTER (WHERE coalesce(kv.request_type, '') = 'RECOJO'), min(kv.placa), min(kv.fecha)) END pk
      FROM kv WHERE kv.modalidad <> 'EXTERNO' GROUP BY kv.did),
    -- Peso de cada servicio: la tarifa de su destino; si varios servicios del mismo cliente van al mismo distrito, se la dividen
    -- (clientes distintos en el mismo distrito pagan cada uno su tarifa)
    t0 AS (SELECT kv.*, tv.tarifa_viaje, CASE WHEN kv.valorado THEN (tv.st->>kv.rid::text)::numeric END w0,
      CASE WHEN kv.modalidad = 'PROPIA' AND coalesce(kv.request_type, '') = 'RECOJO' THEN (tv.pk->>kv.rid::text)::numeric END rec0,
      kv.modalidad = 'PROPIA' AND coalesce(kv.request_type, '') = 'RECOJO' es_rec FROM kv LEFT JOIN tv ON tv.did = kv.did),
    t1 AS (SELECT t0.*, t0.w0 / nullif(count(*) FILTER (WHERE t0.valorado) OVER (PARTITION BY t0.did, t0.dk, coalesce(t0.client_id::text, t0.supplier_id::text, '')), 0) w,
      round(t0.rec0 / nullif(count(*) FILTER (WHERE t0.es_rec) OVER (PARTITION BY t0.did, t0.dk, coalesce(t0.supplier_id::text, t0.client_id::text, '')), 0), 2) rec FROM t0),
    t2 AS (
      SELECT t1.*,
        coalesce(bool_and(NOT t1.valorado OR coalesce(t1.w, 0) > 0) OVER w2, false) AND count(*) FILTER (WHERE t1.valorado) OVER w2 > 1 por_tarifa,
        sum(t1.w) FILTER (WHERE t1.valorado) OVER w2 sw, sum(t1.costo) FILTER (WHERE t1.valorado) OVER w2 pool,
        sum(t1.costo) FILTER (WHERE t1.valorado) OVER w2 costo_viaje, count(*) FILTER (WHERE t1.valorado) OVER w2 n,
        row_number() OVER (PARTITION BY t1.did ORDER BY t1.valorado, t1.sequence_order NULLS LAST, t1.request_number) rn, count(*) OVER w2 cnt
      FROM t1 WINDOW w2 AS (PARTITION BY t1.did)),
    t3 AS (
      SELECT t2.*,
        CASE WHEN t2.por_tarifa AND t2.valorado AND t2.pool IS NOT NULL THEN round(t2.pool * t2.w / t2.sw, 2) ELSE t2.costo END c_parte,
        CASE WHEN t2.tarifa_viaje IS NULL THEN NULL
             WHEN NOT t2.valorado THEN 0
             WHEN t2.por_tarifa THEN CASE WHEN t2.valorado THEN round(t2.tarifa_viaje * t2.w / t2.sw, 2) ELSE 0 END
             WHEN coalesce(t2.costo_viaje, 0) > 0 THEN round(t2.tarifa_viaje * coalesce(t2.costo, 0) / t2.costo_viaje, 2)
             ELSE round(t2.tarifa_viaje / t2.n, 2) END t_parte
      FROM t2),
    -- La última fila de la ruta recibe el residuo de redondeo: la ruta cuadra al céntimo
    k2 AS (
      SELECT t3.*,
        CASE WHEN t3.por_tarifa AND t3.valorado AND t3.pool IS NOT NULL AND t3.rn = t3.cnt
             THEN t3.pool - coalesce(sum(t3.c_parte) FILTER (WHERE t3.valorado) OVER w3 - t3.c_parte, 0) ELSE t3.c_parte END costo_final,
        CASE WHEN t3.es_rec THEN t3.rec
             WHEN t3.t_parte IS NULL THEN NULL WHEN t3.valorado AND t3.rn = t3.cnt THEN t3.tarifa_viaje - coalesce(sum(t3.t_parte) OVER w3 - t3.t_parte, 0)
             ELSE t3.t_parte END tarifa,
        t3.por_tarifa AND t3.valorado reparto_tarifario
      FROM t3 WINDOW w3 AS (PARTITION BY t3.did))
    SELECT jsonb_agg(jsonb_build_object(
      'fecha', k.fecha, 'viaje', k.dispatch_number, 'estado_viaje', k.ds, 'modalidad', k.modalidad,
      'transportista', CASE WHEN k.modalidad = 'TERCERO' THEN coalesce(su.business_name, ca.business_name, 'Tercero sin proveedor')
                            WHEN k.modalidad = 'EXTERNO' THEN 'Recojo por el cliente' ELSE 'JRM (flota propia)' END,
      'transportista_ruc', CASE WHEN k.modalidad = 'TERCERO' THEN coalesce(su.tax_id, ca.tax_id) END,
      'placa', CASE WHEN k.modalidad = 'EXTERNO' THEN NULL ELSE k.placa END, 'conductor', k.conductor,
      'cliente', coalesce(cl.business_name, sp.business_name, nullif(k.pickup_customer, '')),
      'cliente_ruc', coalesce(cl.tax_id, sp.tax_id),
      'ot', ct.code,
      'ref_tipo', coalesce(k.reference_type, CASE WHEN nullif(k.purchase_order, '') IS NOT NULL THEN 'OC' END),
      'ref_numero', coalesce(nullif(k.reference_number, ''), nullif(k.purchase_order, '')),
      'solicitud', k.request_number, 'tipo_servicio', k.request_type, 'area', k.department, 'peso_kg', k.peso,
      'costo', k.costo_final, 'tarifa', k.tarifa, 'tarifa_destino', round(k.w, 2), 'reparto_tarifario', k.reparto_tarifario, 'referencial', k.referencial, 'estado_costo', k.estado_costo, 'costo_prorrateado', k.prorrateado,
      'cierre_economico', coalesce(k.econ, 'SIN_CIERRE'), 'sin_evidencia', k.sin_evidencia, 'rige_tarifario', coalesce(ca.uses_freight_tariff, false))
      ORDER BY k.fecha, k.dispatch_number, k.sequence_order NULLS LAST, k.request_number)
    FROM k2 k
    LEFT JOIN public.carriers ca ON ca.id = k.carrier_id
    LEFT JOIN public.suppliers su ON su.id = ca.supplier_id
    LEFT JOIN public.clients cl ON cl.id = k.client_id
    LEFT JOIN public.suppliers sp ON sp.id = k.supplier_id
    LEFT JOIN public.contracts ct ON ct.id = k.contract_id), '[]'::jsonb);
END $$;

ALTER FUNCTION public.servicios_ejecutados_report(date, date) OWNER TO postgres;
ALTER FUNCTION public.report_dispatch_tariff(uuid, date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.report_dispatch_tariff(uuid, date) FROM PUBLIC, anon, authenticated;
ALTER FUNCTION public.report_service_tariffs(uuid, date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.report_service_tariffs(uuid, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.servicios_ejecutados_report(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.servicios_ejecutados_report(date, date) TO authenticated, service_role;
NOTIFY pgrst, 'reload schema';

COMMIT;
