-- Liquidación de alquiler seco con km del odómetro diario y una fila por servicio (columnas del Excel de valorización).
-- Antes: lease_route_trips leía dispatches.end_odometer (nunca se llena) y columnas de destino que no existen en
-- producción → CJS716 noviembre 2026 salía con 21 de 31 viajes sin km y sin cliente ni destino.
-- Ahora: km del día = odómetro de INICIO y CIERRE del checklist (unit_odometer_readings), con cierre inferido por el
-- INICIO siguiente, igual que Control de Jornada; si el día no tiene odómetro, GPS de la app. El km del día se reparte
-- entre los servicios del día (la suma de las filas = km liquidados). El recorrido del odómetro del periodo queda como control.

-- Zona como en la hoja «Datos Homologados» del Excel de valorización
CREATE OR REPLACE FUNCTION public.lease_zona(p_provincia text, p_distrito text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN x.dist IN ('ANCON','CARABAYLLO','COMAS','INDEPENDENCIA','LOS OLIVOS','PUENTE PIEDRA','SAN MARTIN DE PORRES','SANTA ROSA','VENTANILLA','MI PERU') THEN 'ZONA NORTE'
    WHEN x.dist IN ('ATE','ATE VITARTE','CHACLACAYO','CIENEGUILLA','EL AGUSTINO','LURIGANCHO','CHOSICA','SAN JUAN DE LURIGANCHO','SANTA ANITA','LA MOLINA') THEN 'ZONA ESTE'
    WHEN x.dist IN ('CHORRILLOS','LURIN','PACHACAMAC','PUCUSANA','PUNTA HERMOSA','PUNTA NEGRA','SAN BARTOLO','SANTA MARIA DEL MAR','SAN JUAN DE MIRAFLORES',
                    'VILLA EL SALVADOR','VILLA MARIA DEL TRIUNFO','SANTIAGO DE SURCO','SURCO','BARRANCO') THEN 'ZONA SUR'
    WHEN x.dist IN ('LIMA','CERCADO DE LIMA','LIMA CERCADO','BRENA','JESUS MARIA','LA VICTORIA','LINCE','MAGDALENA DEL MAR','MAGDALENA','MIRAFLORES',
                    'PUEBLO LIBRE','RIMAC','SAN BORJA','SAN ISIDRO','SAN LUIS','SAN MIGUEL','SURQUILLO') THEN 'ZONA CENTRO'
    WHEN x.dist IN ('CALLAO','BELLAVISTA','LA PERLA','LA PUNTA','CARMEN DE LA LEGUA','CARMEN DE LA LEGUA REYNOSO') OR x.prov LIKE '%CALLAO%' THEN 'CALLAO'
    WHEN x.prov IS NOT NULL AND x.prov NOT IN ('LIMA', 'LIMA METROPOLITANA') THEN 'PROVINCIA'
    WHEN x.dist IN ('CHILCA','MALA','ASIA','SAN ANTONIO','CANETE','SAN VICENTE DE CANETE','HUARAL','HUACHO','CHANCAY') THEN 'PROVINCIA'
  END
  FROM (SELECT NULLIF(translate(upper(btrim(p_provincia)), 'ÁÉÍÓÚÜÑ', 'AEIOUUN'), '') AS prov,
               NULLIF(translate(upper(btrim(p_distrito)), 'ÁÉÍÓÚÜÑ', 'AEIOUUN'), '') AS dist) x
$$;

-- Una fila por servicio (parada) de los viajes de la placa; km = km del día repartido entre los servicios del día
CREATE OR REPLACE FUNCTION public.lease_route_services(p_plate text, p_desde date, p_hasta date)
RETURNS TABLE (fecha date, orden bigint, km numeric, km_fuente text, fila jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH rd AS (
    SELECT u.operation_date, u.kind, u.odometer, u.captured_at FROM public.unit_odometer_readings u
    WHERE public.fe_code(u.vehicle_plate) = public.fe_code(p_plate) AND u.operation_date BETWEEN p_desde AND p_hasta + 7 AND u.odometer > 0
      AND u.flag IS NULL),  -- lecturas observadas (SALTO, RETROCESO) no se cobran
  d AS (
    SELECT x.id, x.dispatch_number, x.driver_id, x.driver_name, NULLIF(x.freight_cost, 0) AS flete,
      (COALESCE(x.scheduled_departure, x.departure_time, x.created_at) AT TIME ZONE 'America/Lima')::date AS fecha,
      COALESCE(x.scheduled_departure, x.departure_time, x.created_at) AS salida,
      NULLIF(x.start_odometer, 0) AS odo_salida, NULLIF(x.actual_distance_km, 0) AS gps  -- 0 = sin dato en producción
    FROM public.dispatches x
    WHERE public.fe_code(x.vehicle_plate) = public.fe_code(p_plate)
      AND upper(COALESCE(x.status, '')) NOT IN ('CANCELADO', 'CANCELADA', 'ANULADO')
      AND (COALESCE(x.scheduled_departure, x.departure_time, x.created_at) AT TIME ZONE 'America/Lima')::date BETWEEN p_desde AND p_hasta),
  dia AS (
    SELECT f.fecha,
      COALESCE((SELECT r.odometer FROM rd r WHERE r.operation_date = f.fecha AND r.kind = 'INICIO' ORDER BY r.captured_at LIMIT 1),
               (SELECT min(x.odo_salida) FROM d x WHERE x.fecha = f.fecha)) AS odo_ini,
      (SELECT r.odometer FROM rd r WHERE r.operation_date = f.fecha AND r.kind = 'CIERRE' ORDER BY r.captured_at DESC LIMIT 1) AS odo_cierre,
      (SELECT r.odometer FROM rd r WHERE r.operation_date > f.fecha AND r.kind = 'INICIO' ORDER BY r.operation_date, r.captured_at LIMIT 1) AS odo_sig,
      (SELECT sum(x.gps) FROM d x WHERE x.fecha = f.fecha) AS gps
    FROM (SELECT DISTINCT d.fecha FROM d) f),
  dk AS (
    SELECT dia.*, COALESCE(dia.odo_cierre, dia.odo_sig) AS odo_fin,
      CASE WHEN dia.odo_ini IS NOT NULL AND COALESCE(dia.odo_cierre, dia.odo_sig) >= dia.odo_ini
            AND COALESCE(dia.odo_cierre, dia.odo_sig) - dia.odo_ini < 2000 THEN COALESCE(dia.odo_cierre, dia.odo_sig) - dia.odo_ini END AS km_odo
    FROM dia),
  dk2 AS (
    SELECT dk.*, COALESCE(dk.km_odo, round(dk.gps, 2)) AS km_dia,
      CASE WHEN dk.km_odo IS NOT NULL AND dk.odo_cierre IS NOT NULL THEN 'ODOMETRO'
           WHEN dk.km_odo IS NOT NULL THEN 'ODOMETRO_INFERIDO'
           WHEN dk.gps IS NOT NULL THEN 'GPS_APP' ELSE 'SIN_KM' END AS fuente
    FROM dk),
  c AS (
    SELECT a.dispatch_id, sum(a.amount_pen) AS total,
      string_agg(DISTINCT COALESCE(a.detail ->> 'expense_type', e.expense_type::text, a.kind::text), ', ') AS detalle
    FROM public.cost_allocations a LEFT JOIN public.dispatch_expenses e ON e.id = a.expense_id
    WHERE a.dispatch_id IN (SELECT d.id FROM d) AND a.status <> 'ANULADO' GROUP BY a.dispatch_id),
  s AS (
    SELECT d.*, dr.sequence_order, NULLIF(dr.stop_odometer, 0) AS odo_parada, dr.document_number, t.id AS rid, t.request_type, t.reference_type,
      t.reference_number, t.purchase_order, t.department, t.client_id, t.supplier_id, t.contract_id, t.pickup_customer,
      CASE WHEN t.request_type = 'RECOJO' THEN t.pickup_province ELSE t.delivery_province END AS provincia,
      CASE WHEN t.request_type = 'RECOJO' THEN t.pickup_district ELSE t.delivery_district END AS distrito,
      CASE WHEN t.request_type = 'RECOJO' THEN t.pickup_address ELSE t.delivery_address END AS direccion,
      count(*) OVER (PARTITION BY d.fecha) AS n_dia,
      row_number() OVER (PARTITION BY d.fecha ORDER BY d.salida, d.id, dr.sequence_order, t.id) AS i_dia,
      count(*) OVER (PARTITION BY d.id) AS n_viaje,
      row_number() OVER (ORDER BY d.fecha, d.salida, d.id, dr.sequence_order, t.id) AS orden
    FROM d LEFT JOIN public.dispatch_requests dr ON dr.dispatch_id = d.id AND COALESCE(dr.status, '') NOT IN ('CANCELADO', 'RETIRADO')
    LEFT JOIN public.transport_requests t ON t.id = dr.transport_request_id),
  r AS (
    SELECT s.*, k.km_dia, k.fuente, k.odo_ini, k.odo_fin, c.total AS costo, c.detalle,
      -- reparto parejo; la última fila del día lleva el redondeo para que la suma sea exacta
      CASE WHEN k.km_dia IS NULL THEN NULL WHEN s.i_dia < s.n_dia THEN round(k.km_dia / s.n_dia, 2)
           ELSE k.km_dia - round(k.km_dia / s.n_dia, 2) * (s.n_dia - 1) END AS km_srv
    FROM s JOIN dk2 k ON k.fecha = s.fecha LEFT JOIN c ON c.dispatch_id = s.id)
  SELECT r.fecha, r.orden, r.km_srv, r.fuente, jsonb_build_object(
    'fecha', r.fecha, 'ref', r.dispatch_number, 'viaje', r.dispatch_number,
    'tipo', CASE WHEN r.request_type = 'DESPACHO' THEN 'DESPACHO DE CONTRATOS'
                 WHEN r.request_type = 'RECOJO' AND r.reference_type = 'OC' THEN 'RECOJO DE ORDENES DE COMPRA'
                 WHEN r.request_type = 'TRASLADO' THEN 'TRASLADO INTERNO DE JRM'
                 WHEN r.request_type IS NULL THEN 'VIAJE SIN SOLICITUD' ELSE 'ENVIO O RECOJO DE SERVICIOS' END,
    'guia', COALESCE((SELECT NULLIF(btrim(sb.guide_number), '') FROM public.delivery_submissions sb WHERE sb.dispatch_id = r.id AND sb.request_id = r.rid
                      ORDER BY sb.submitted_at DESC LIMIT 1), NULLIF(btrim(r.document_number), '')),
    'ot_oc', NULLIF(concat_ws(' / ', (SELECT ct.code FROM public.contracts ct WHERE ct.id = r.contract_id),
               CASE WHEN r.reference_type IS NOT NULL AND r.reference_number IS NOT NULL THEN r.reference_type || ' ' || r.reference_number END,
               CASE WHEN r.purchase_order IS NOT NULL AND r.purchase_order IS DISTINCT FROM r.reference_number THEN 'OC ' || r.purchase_order END), ''),
    'area', r.department, 'conductor', r.driver_name,
    'licencia', (SELECT dv.license_number FROM public.drivers dv WHERE dv.id = r.driver_id),
    'propiedad', 'TERCERO',  -- unidad alquilada: es del arrendador aunque la opere JRM
    'cliente', COALESCE((SELECT cl.business_name FROM public.clients cl WHERE cl.id = r.client_id),
                        (SELECT cl.business_name FROM public.contracts ct JOIN public.clients cl ON cl.id = ct.client_id WHERE ct.id = r.contract_id),
                        (SELECT su.business_name FROM public.suppliers su WHERE su.id = r.supplier_id), NULLIF(r.pickup_customer, '')),
    'zona', public.lease_zona(r.provincia, r.distrito),
    'destino', COALESCE(NULLIF(btrim(r.distrito), ''), NULLIF(btrim(r.direccion), '')),
    'odo_partida', r.odo_ini, 'km_entrega', r.odo_parada, 'odo_llegada', r.odo_fin,
    'km', r.km_srv, 'km_dia', r.km_dia, 'km_fuente', r.fuente,
    'costo_flete', round(r.flete / r.n_viaje, 2), 'costos_adicionales', round(r.costo / r.n_viaje, 2), 'detalle_costo', r.detalle,
    'costo_total', NULLIF(round(COALESCE(r.flete, 0) / r.n_viaje + COALESCE(r.costo, 0) / r.n_viaje, 2), 0),
    'observaciones', concat_ws(' · ',
      CASE r.fuente WHEN 'ODOMETRO' THEN 'Km del día: odómetro de inicio y cierre' WHEN 'ODOMETRO_INFERIDO' THEN 'Km del día: cierre inferido con el inicio siguiente'
                    WHEN 'GPS_APP' THEN 'Km del día: GPS de la app (sin odómetro)' ELSE 'Sin odómetro ni GPS del día' END,
      CASE WHEN r.n_dia > 1 AND r.km_dia IS NOT NULL THEN 'repartido entre ' || r.n_dia || ' servicios' END))
  FROM r
$$;
REVOKE ALL ON FUNCTION public.lease_route_services(text, date, date) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.calculate_lease_settlement(
  p_contract_id uuid, p_period_start date, p_period_end date,
  p_other_discounts numeric DEFAULT 0, p_penalties numeric DEFAULT 0, p_consumptions numeric DEFAULT 0, p_additional_costs numeric DEFAULT 0
) RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c         public.vehicle_lease_contracts%ROWTYPE;
  v         public.vehicles%ROWTYPE;
  v_start   date;
  v_end     date;
  v_days    int;
  v_month_days int;
  v_km      numeric := 0;
  v_hours   numeric := 0;
  v_down    numeric := 0;
  v_base    numeric;
  v_daily   numeric;
  v_inc_km  numeric;
  v_inc_h   numeric;
  v_exc_km  numeric := 0;
  v_exc_h   numeric := 0;
  v_disc    numeric := 0;
  v_sub     numeric;
  v_tax     numeric;
  v_rate_km numeric;
  v_fuente  text := 'ODOMETRO';
  v_km_odo  numeric := 0;
  v_km_gps  numeric;
  v_dias_lab int := 0;
  v_viajes  jsonb := '[]'::jsonb;
  v_sin_km  int := 0;
  v_odo_ruta numeric;
BEGIN
  SELECT * INTO c FROM public.vehicle_lease_contracts WHERE id = p_contract_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Contrato no encontrado');
  END IF;
  IF auth.uid() IS NOT NULL AND NOT (public.can_access_site(c.site_id)
     AND (public.has_cmms_read_permission('flota') OR public.has_tms_read_permission('caja-liquidaciones'))) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Sin permiso para consultar este contrato');
  END IF;
  SELECT * INTO v FROM public.vehicles WHERE id = c.vehicle_id;
  IF p_period_end < p_period_start THEN
    RETURN jsonb_build_object('success', false, 'error', 'Periodo inválido');
  END IF;
  v_start := GREATEST(p_period_start, c.start_date);
  v_end := LEAST(p_period_end, COALESCE(c.end_date, p_period_end));
  IF v_end < v_start THEN
    RETURN jsonb_build_object('success', false, 'error', 'El periodo no se cruza con la vigencia del contrato');
  END IF;
  v_days := v_end - v_start + 1;
  v_month_days := extract(day FROM (date_trunc('month', v_start) + interval '1 month - 1 day'))::int;

  -- Lecturas de odómetro/horómetro del periodo (fuente F11 y control)
  SELECT COALESCE(max(odometer_value) - min(odometer_value), 0), COALESCE(max(hours_value) - min(hours_value), 0)
  INTO v_km_odo, v_hours
  FROM public.vehicle_odometer_logs
  WHERE vehicle_plate = v.plate AND (created_at AT TIME ZONE 'America/Lima')::date BETWEEN v_start AND v_end;
  SELECT sum(g.km) INTO v_km_gps FROM public.lease_gps_days g WHERE g.vehicle_id = c.vehicle_id AND g.fecha BETWEEN v_start AND v_end;

  -- Km a liquidar: valorización importada (meses previos al sistema) › rutas del sistema › odómetro
  IF EXISTS (SELECT 1 FROM public.lease_usage_records u WHERE u.vehicle_id = c.vehicle_id AND u.fecha BETWEEN v_start AND v_end) THEN
    v_fuente := 'VALORIZACION';
    SELECT COALESCE(sum(u.km), 0), count(DISTINCT u.fecha),
           COALESCE(jsonb_agg(jsonb_build_object('fecha', u.fecha, 'ref', COALESCE(u.guia, u.tipo_operacion), 'cliente', u.cliente, 'destino', u.destino,
             'tipo', u.tipo_operacion, 'conductor', u.conductor, 'km', u.km, 'km_fuente', 'VALORIZACION') ORDER BY u.fecha, u.id), '[]')
    INTO v_km, v_dias_lab, v_viajes
    FROM public.lease_usage_records u WHERE u.vehicle_id = c.vehicle_id AND u.fecha BETWEEN v_start AND v_end;
  ELSIF c.km_source = 'RUTA' THEN
    v_fuente := 'RUTA';
    SELECT COALESCE(sum(t.km), 0), count(DISTINCT t.fecha), count(*) FILTER (WHERE t.km IS NULL),
           COALESCE(jsonb_agg(t.fila ORDER BY t.orden), '[]')
    INTO v_km, v_dias_lab, v_sin_km, v_viajes
    FROM public.lease_route_services(v.plate, v_start, v_end) t;
    -- Control: recorrido del odómetro del checklist en el periodo (sin lecturas observadas)
    SELECT max(u.odometer) - min(u.odometer) INTO v_odo_ruta FROM public.unit_odometer_readings u
    WHERE public.fe_code(u.vehicle_plate) = public.fe_code(v.plate) AND u.operation_date BETWEEN v_start AND v_end AND u.odometer > 0 AND u.flag IS NULL;
    v_km_odo := COALESCE(NULLIF(v_odo_ruta, 0), v_km_odo);
  ELSE
    v_km := v_km_odo;
  END IF;

  -- Indisponibilidad por mantenimiento dentro del periodo (OT con tiempo fuera de servicio)
  SELECT COALESCE(sum(extract(epoch FROM LEAST(COALESCE(downtime_end, now()), (v_end + 1)::timestamp AT TIME ZONE 'America/Lima')
                               - GREATEST(downtime_start, v_start::timestamp AT TIME ZONE 'America/Lima')) / 86400.0), 0)
  INTO v_down
  FROM public.maintenance_work_orders
  WHERE vehicle_id = c.vehicle_id AND downtime_start IS NOT NULL AND status <> 'CANCELADA'
    AND downtime_start < (v_end + 1)::timestamp AT TIME ZONE 'America/Lima'
    AND COALESCE(downtime_end, now()) > v_start::timestamp AT TIME ZONE 'America/Lima';
  v_down := round(GREATEST(v_down, 0), 2);
  v_daily := CASE c.rate_type WHEN 'MENSUAL' THEN c.rate_amount / COALESCE(c.days_base, v_month_days) WHEN 'DIARIA' THEN c.rate_amount ELSE NULL END;
  v_base := CASE c.rate_type
    WHEN 'MENSUAL' THEN round(c.rate_amount * v_days / v_month_days, 2)
    WHEN 'DIARIA'  THEN round(c.rate_amount * v_days, 2)
    WHEN 'HORARIA' THEN round(c.rate_amount * v_hours, 2)
    WHEN 'KM'      THEN round(c.rate_amount * v_km, 2) END;
  v_rate_km := COALESCE(c.excess_km_rate_exact, c.excess_km_rate);
  IF c.rate_type IN ('MENSUAL', 'DIARIA') THEN
    v_inc_km := CASE WHEN c.included_km IS NOT NULL THEN c.included_km * CASE WHEN c.rate_type = 'MENSUAL' THEN v_days::numeric / v_month_days ELSE 1 END END;
    v_inc_h  := CASE WHEN c.included_hours IS NOT NULL THEN c.included_hours * CASE WHEN c.rate_type = 'MENSUAL' THEN v_days::numeric / v_month_days ELSE 1 END END;
    IF v_inc_km IS NOT NULL AND v_rate_km IS NOT NULL THEN v_exc_km := GREATEST(v_km - v_inc_km, 0); END IF;
    IF v_inc_h IS NOT NULL AND c.excess_hour_rate IS NOT NULL THEN v_exc_h := GREATEST(v_hours - v_inc_h, 0); END IF;
    IF c.discount_downtime AND v_daily IS NOT NULL THEN v_disc := round(LEAST(v_down, v_days) * v_daily, 2); END IF;
  END IF;
  v_sub := v_base + round(v_exc_km * COALESCE(v_rate_km, 0), 2) + round(v_exc_h * COALESCE(c.excess_hour_rate, 0), 2)
           - v_disc - COALESCE(p_other_discounts, 0) + COALESCE(p_penalties, 0) + COALESCE(p_consumptions, 0) + COALESCE(p_additional_costs, 0);
  v_sub := GREATEST(v_sub, 0);
  v_tax := round(v_sub * 0.18, 2);
  RETURN jsonb_build_object('success', true,
    'contract_id', c.id, 'vehicle_id', c.vehicle_id, 'vehicle_plate', v.plate, 'rate_type', c.rate_type, 'rate_amount', c.rate_amount,
    'period_start', v_start, 'period_end', v_end, 'days', v_days, 'km_used', round(v_km, 2), 'hours_used', round(v_hours, 2),
    'downtime_days', v_down, 'base_amount', v_base,
    'included_km', round(v_inc_km, 2), 'excess_km', round(v_exc_km, 2), 'excess_km_rate', v_rate_km, 'excess_km_amount', round(v_exc_km * COALESCE(v_rate_km, 0), 2),
    'included_hours', round(v_inc_h, 2), 'excess_hours', round(v_exc_h, 2), 'excess_hours_amount', round(v_exc_h * COALESCE(c.excess_hour_rate, 0), 2),
    'downtime_discount', v_disc, 'other_discounts', COALESCE(p_other_discounts, 0), 'penalties', COALESCE(p_penalties, 0),
    'consumptions', COALESCE(p_consumptions, 0), 'additional_costs', COALESCE(p_additional_costs, 0),
    'subtotal', round(v_sub, 2), 'tax', v_tax, 'total', round(v_sub, 2) + v_tax,
    -- Valorización
    'km_fuente', v_fuente, 'dias_laborados', v_dias_lab, 'dias_base', c.days_base, 'costo_diario', round(v_daily, 2),
    'garantia', c.guarantee_amount, 'km_odometro', round(v_km_odo, 2), 'km_gps', round(v_km_gps, 2),
    'km_fuera_de_ruta', CASE WHEN v_fuente <> 'ODOMETRO' AND COALESCE(v_km_gps, NULLIF(v_km_odo, 0)) IS NOT NULL
                             THEN round(GREATEST(COALESCE(v_km_gps, v_km_odo) - v_km, 0), 2) END,
    'viajes_sin_km', v_sin_km, 'viajes', v_viajes);
END;
$function$;

-- Reemplazada por lease_route_services (solo la usaba calculate_lease_settlement)
DROP FUNCTION IF EXISTS public.lease_route_trips(text, date, date);
