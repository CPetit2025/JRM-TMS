-- Reporte de servicios ejecutados (on-prem): una fila por solicitud dentro de cada viaje que salió (todo viaje que no
-- está PROGRAMADO ni CANCELADO), con flota propia, terceros y recojos por el cliente (placa EXTERNO). Idempotente.
-- «Empresa» = transportista: JRM para la flota propia; razón social del proveedor para los terceros.
-- Fecha del servicio: salida del viaje (GPS, manual, odómetro o salida del tercero; si falta, la programada), hora de Lima.
-- Costo en soles sin IGV, por solicitud:
--   TERCERO  · FINAL       cierre económico del viaje CERRADO: flete final (o aplicado) de la solicitud; si no lo tiene,
--                          el final del viaje (o el aplicado, el acordado o el programado) repartido.
--            · PROGRAMADO  si no: flete acordado de la solicitud (etapas o reserva por OT no liberada); si no lo tiene, el
--                          acordado o programado del viaje repartido.
--   PROPIA   · REFERENCIAL tarifa referencial de la solicitud (request_referential_freight, la misma del cierre económico):
--                          no es un costo real; el flete propio se aprueba en 0.
--   EXTERNO  · SIN_COSTO   recojo hecho por el propio cliente.
-- Reparto: solo el saldo del viaje (monto del viaje menos lo que ya tienen las solicitudes con monto propio) entre las
-- solicitudes sin monto, por peso estimado si todas ellas lo tienen o en partes iguales; la última recibe el residuo de
-- redondeo para que el viaje cuadre al céntimo (columna costo_prorrateado).
-- Sin evidencia: viaje sin salida registrada ni guía ni conformidad (p. ej. cerrado a mano desde PROGRAMADO).
BEGIN;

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
      SELECT v.*, r.sequence_order, t.id rid, t.request_number, t.request_type, t.department, t.reference_type, t.reference_number,
        t.purchase_order, t.client_id, t.supplier_id, t.pickup_customer, coalesce(t.contract_id, rf.contract_id) contract_id,
        nullif(t.estimated_weight, 0) peso,
        CASE WHEN v.modalidad = 'PROPIA' THEN public.request_referential_freight(t.id)
             WHEN v.modalidad = 'TERCERO' AND v.econ = 'CERRADO' THEN coalesce(rs.final_pen, rs.final_applied_pen)
             WHEN v.modalidad = 'TERCERO' THEN coalesce(rs.agreed_pen, CASE WHEN coalesce(rf.status, '') <> 'LIBERADO' THEN rf.amount_pen END) END propio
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
        CASE WHEN p.propio IS NOT NULL OR p.modalidad <> 'TERCERO' THEN NULL
             WHEN p.n_sin_con_peso = p.n_sin AND p.peso_sin > 0 THEN p.peso / p.peso_sin ELSE 1.0 / p.n_sin END cuota
      FROM p),
    r AS (
      SELECT c.*, CASE WHEN c.cuota IS NOT NULL AND c.saldo IS NOT NULL THEN round(c.saldo * c.cuota, 2) END parte FROM c),
    k AS (
      SELECT r.*,
        CASE WHEN r.modalidad = 'EXTERNO' THEN 'SIN_COSTO' WHEN r.modalidad = 'PROPIA' THEN 'REFERENCIAL'
             WHEN r.econ = 'CERRADO' THEN 'FINAL' ELSE 'PROGRAMADO' END estado_costo,
        CASE WHEN r.modalidad = 'EXTERNO' THEN NULL
             WHEN r.propio IS NOT NULL THEN r.propio
             -- La última solicitud sin monto recibe el residuo de redondeo: el viaje cuadra al céntimo
             WHEN r.orden_sin = r.n_sin THEN r.saldo - coalesce(sum(r.parte) OVER (PARTITION BY r.did) - r.parte, 0)
             ELSE r.parte END costo,
        r.modalidad = 'TERCERO' AND r.propio IS NULL AND r.n_sin > 1 AND r.saldo IS NOT NULL prorrateado
      FROM r)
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
      'costo', k.costo, 'estado_costo', k.estado_costo, 'costo_prorrateado', k.prorrateado,
      'cierre_economico', coalesce(k.econ, 'SIN_CIERRE'), 'sin_evidencia', k.sin_evidencia)
      ORDER BY k.fecha, k.dispatch_number, k.sequence_order NULLS LAST, k.request_number)
    FROM k
    LEFT JOIN public.carriers ca ON ca.id = k.carrier_id
    LEFT JOIN public.suppliers su ON su.id = ca.supplier_id
    LEFT JOIN public.clients cl ON cl.id = k.client_id
    LEFT JOIN public.suppliers sp ON sp.id = k.supplier_id
    LEFT JOIN public.contracts ct ON ct.id = k.contract_id), '[]'::jsonb);
END $$;

ALTER FUNCTION public.servicios_ejecutados_report(date, date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.servicios_ejecutados_report(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.servicios_ejecutados_report(date, date) TO authenticated, service_role;
NOTIFY pgrst, 'reload schema';

COMMIT;
