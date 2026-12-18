-- Parche on-prem: el Tarifario de Transporte es la base del flete de la flota propia (y de RODTOBER).
--  T1 Flota propia: el flete de una ruta con servicios de OT es la tarifa maestra (precio cliente sin IGV) para la placa real y
--     cada destino (distrito + cliente). Distinto o sin tarifa: excepción con motivo de quien programa; se avisa al Jefe de
--     Distribución y al administrador del sistema, que pueden anular la ruta. Recojos y servicios sin OT de flota propia siguen sin flete.
--  T2 Terceros: flete pactado con el proveedor (sin tarifario), salvo los transportistas marcados con
--     carriers.uses_freight_tariff (RODTOBER E.I.R.L, RUC 20612487368), que se rigen por sus propias tarifas.
--  T3 freight_rates.carrier_id: vacío = flota propia; con valor = tarifa de ese transportista. El cotizador usa las
--     del transportista que indica quote_route_freight (jrm.tarifa_transportista); los demás cálculos, las propias.
--  T4 Destinos: alias de distritos al buscar tarifa (Cercado de Lima = Lima Cercado, Lurigancho-Chosica, Surco…).
--  T6 RODTOBER (un solo tráiler de 32 t, placa CLQ837) recibe solo las tarifas «Trailer 32 t» del tarifario propio, con su placa.
--  T5 schedule_dispatch y schedule_dispatch_tercero (no usados por la app) dejan de estar abiertos a usuarios: toda
--     programación pasa por schedule_route_resources, que valida el tarifario.
-- Idempotente. Re-ejecutar con aplicar-parches.ps1 después de cada copiar-produccion.ps1.
BEGIN;

ALTER TABLE public.carriers ADD COLUMN IF NOT EXISTS uses_freight_tariff boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.carriers.uses_freight_tariff IS 'El flete de sus rutas se rige por el Tarifario de Transporte (tarifas con su carrier_id)';
UPDATE public.carriers c SET uses_freight_tariff = true
 WHERE NOT c.uses_freight_tariff AND (c.supplier_id IN (SELECT id FROM public.suppliers WHERE tax_id = '20612487368') OR c.business_name ILIKE 'RODTOBER%');

ALTER TABLE public.freight_rates ADD COLUMN IF NOT EXISTS carrier_id uuid REFERENCES public.carriers(id);
COMMENT ON COLUMN public.freight_rates.carrier_id IS 'Vacío: tarifa de la flota propia. Con valor: tarifa del transportista tercero';
CREATE INDEX IF NOT EXISTS freight_rates_carrier_idx ON public.freight_rates(carrier_id) WHERE carrier_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.tariff_carrier()
 RETURNS uuid LANGUAGE sql STABLE SET search_path TO 'public', 'pg_temp'
AS $function$ SELECT NULLIF(current_setting('jrm.tarifa_transportista', true), '')::uuid $function$;

-- Clave de distrito para el tarifario: normaliza y une alias y errores de escritura frecuentes
CREATE OR REPLACE FUNCTION public.tariff_district_key(p text)
 RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT CASE k
  WHEN 'cercadodelima' THEN 'limacercado' WHEN 'cercado' THEN 'limacercado' WHEN 'lima' THEN 'limacercado'
  WHEN 'luriganchochosica' THEN 'lurigancho' WHEN 'chosica' THEN 'lurigancho'
  WHEN 'santiagodesurco' THEN 'surco' WHEN 'chorillos' THEN 'chorrillos' WHEN 'pachacmac' THEN 'pachacamac'
  WHEN 'sanjuandelurigrancho' THEN 'sanjuandelurigancho' WHEN 'sanmartindeporras' THEN 'sanmartindeporres'
  ELSE k END
 FROM (SELECT public.norm_address(p) AS k) x
$function$;

CREATE OR REPLACE FUNCTION public.tariff_pick(p_concept text, p_class text, p_plate text, p_district text, p_client uuid, p_contract uuid, p_date date DEFAULT CURRENT_DATE)
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT to_jsonb(x) FROM (
    -- Tarifa maestra = «precio cliente» (sin IGV); «costo» (rate) queda solo como dato (cost_rate)
    SELECT r.id, r.concept, COALESCE(r.client_price, r.rate) AS rate, r.rate AS cost_rate, r.rate_basis, r.scope, r.client_price, r.vehicle_class, r.plate_number, r.district,
           to_jsonb(r)->>'zone' AS zone
    FROM public.freight_rates r
    WHERE r.is_active AND r.concept = p_concept
      AND r.carrier_id IS NOT DISTINCT FROM public.tariff_carrier()
      AND p_date >= r.valid_from AND (r.valid_to IS NULL OR p_date <= r.valid_to)
      AND (r.scope = 'GENERAL' OR (r.scope = 'CLIENTE' AND r.client_id = p_client) OR (r.scope = 'CONTRATO' AND r.contract_id = p_contract))
      AND (CASE WHEN p_concept = 'FLETE' THEN public.tariff_district_key(r.district) = public.tariff_district_key(p_district)
                ELSE r.district IS NULL OR public.tariff_district_key(r.district) = public.tariff_district_key(p_district) END)
      AND (r.plate_number IS NULL OR p_plate IS NULL OR r.plate_number = p_plate)
      AND (r.vehicle_class IS NULL OR p_class IS NULL OR r.vehicle_class = p_class OR r.plate_number = p_plate)
    ORDER BY CASE r.scope WHEN 'CONTRATO' THEN 3 WHEN 'CLIENTE' THEN 2 ELSE 1 END DESC,
             COALESCE(p_plate IS NOT NULL AND r.plate_number = p_plate, false) DESC,
             (r.district IS NOT NULL) DESC, (r.vehicle_class IS NOT NULL) DESC,
             COALESCE(r.client_price, r.rate) DESC  -- sin unidad definida, la tarifa más alta (conservador para la partida)
    LIMIT 1) x;
$function$;

CREATE OR REPLACE FUNCTION public.tariff_pick_min(p_concept text, p_district text, p_client uuid, p_contract uuid, p_date date DEFAULT CURRENT_DATE)
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT to_jsonb(x) FROM (
    -- Tarifa maestra = «precio cliente» (sin IGV); «costo» (rate) queda solo como dato (cost_rate)
    SELECT r.id, r.concept, COALESCE(r.client_price, r.rate) AS rate, r.rate AS cost_rate, r.rate_basis, r.scope, r.client_price, r.vehicle_class, r.plate_number, r.district,
           to_jsonb(r)->>'zone' AS zone
    FROM public.freight_rates r
    WHERE r.is_active AND r.concept = p_concept
      AND r.carrier_id IS NOT DISTINCT FROM public.tariff_carrier()
      AND p_date >= r.valid_from AND (r.valid_to IS NULL OR p_date <= r.valid_to)
      AND (r.scope = 'GENERAL' OR (r.scope = 'CLIENTE' AND r.client_id = p_client) OR (r.scope = 'CONTRATO' AND r.contract_id = p_contract))
      AND public.tariff_district_key(r.district) = public.tariff_district_key(p_district)
    ORDER BY CASE r.scope WHEN 'CONTRATO' THEN 3 WHEN 'CLIENTE' THEN 2 ELSE 1 END DESC, COALESCE(r.client_price, r.rate) ASC
    LIMIT 1) x;
$function$;

CREATE OR REPLACE FUNCTION public.quote_transport(p_contract_id uuid, p_stops jsonb, p_weight_kg numeric DEFAULT NULL::numeric, p_vehicle_class text DEFAULT NULL::text, p_plate text DEFAULT NULL::text, p_unloading jsonb DEFAULT '[]'::jsonb, p_date date DEFAULT CURRENT_DATE)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_client   uuid;
  v_class    text := NULLIF(trim(COALESCE(p_vehicle_class, '')), '');
  v_plate    text := NULLIF(upper(trim(COALESCE(p_plate, ''))), '');
  v_suggest  boolean := false;
  v_stops    text[];
  v_lines    jsonb := '[]'::jsonb;
  v_missing  text[] := '{}';
  v_main     jsonb;
  v_main_amt numeric := 0;
  v_main_dst text;
  t          jsonb;
  d          text;
  v_amt      numeric;
  v_qty      numeric;
  v_item     jsonb;
  v_freight  numeric := 0;
  v_unload   numeric := 0;
  v_client_total numeric := 0;
  v_client_ok    boolean := true;
  v_range_min numeric;
  v_range_max numeric;
  t_max      jsonb;
BEGIN
  IF NOT public.can_read_tariffs() THEN RAISE EXCEPTION 'Sin permiso para consultar el tarifario'; END IF;
  SELECT (to_jsonb(c)->>'client_id')::uuid INTO v_client FROM public.contracts c WHERE c.id = p_contract_id;
  SELECT array_agg(DISTINCT NULLIF(trim(value->>'district'), '')) FILTER (WHERE NULLIF(trim(value->>'district'), '') IS NOT NULL)
  INTO v_stops FROM jsonb_array_elements(COALESCE(p_stops, '[]'::jsonb));
  v_stops := COALESCE(v_stops, '{}');

  -- Tipo de unidad: el indicado, el de la placa, o el menor que soporta el peso y tiene tarifa a todos los destinos
  IF v_class IS NULL AND v_plate IS NOT NULL THEN
    -- Tipo más frecuente de la placa (una placa con tarifas de varios tipos no cambia de tipo según el destino)
    SELECT vehicle_class INTO v_class FROM public.freight_rates WHERE plate_number = v_plate AND vehicle_class IS NOT NULL
      AND carrier_id IS NOT DISTINCT FROM public.tariff_carrier() GROUP BY vehicle_class ORDER BY count(*) DESC, vehicle_class LIMIT 1;
  END IF;
  IF v_class IS NULL AND v_plate IS NULL AND p_weight_kg IS NOT NULL AND p_weight_kg > 0 THEN
    SELECT c.vehicle_class INTO v_class FROM (
      SELECT vehicle_class, max((to_jsonb(r)->>'capacity_ton')::numeric) AS cap FROM public.freight_rates r
      WHERE r.is_active AND r.concept = 'FLETE' AND r.vehicle_class IS NOT NULL AND r.carrier_id IS NOT DISTINCT FROM public.tariff_carrier() GROUP BY vehicle_class) c
    WHERE COALESCE(c.cap, 0) * 1000 >= p_weight_kg
    ORDER BY (SELECT bool_and(public.tariff_pick('FLETE', c.vehicle_class, NULL, s, v_client, p_contract_id, p_date) IS NOT NULL)
              FROM unnest(v_stops) s) DESC NULLS LAST, c.cap ASC
    LIMIT 1;
    v_suggest := v_class IS NOT NULL;
  END IF;
  -- Tercero con tarifario propio: el tipo de unidad sale de la capacidad registrada de su vehículo (Proveedores logísticos)
  IF v_class IS NULL AND v_plate IS NOT NULL AND public.tariff_carrier() IS NOT NULL THEN
    SELECT r.vehicle_class INTO v_class FROM public.freight_rates r
    WHERE r.is_active AND r.concept = 'FLETE' AND r.vehicle_class IS NOT NULL AND r.carrier_id = public.tariff_carrier()
      AND COALESCE(r.capacity_ton, 0) >= (SELECT max(sv.capacity_tons) FROM public.supplier_vehicles sv JOIN public.carriers ca ON ca.supplier_id = sv.supplier_id
        WHERE ca.id = public.tariff_carrier() AND v_plate = ANY(string_to_array(upper(replace(sv.plate, ' ', '')), '/')))
    ORDER BY r.capacity_ton ASC, r.vehicle_class LIMIT 1;
  END IF;

  -- Flete: se toma el destino de mayor tarifa; el resto son paradas adicionales
  FOREACH d IN ARRAY v_stops LOOP
    -- Sin unidad ni placa (solicitud): la tarifa más baja al destino y el rango; la unidad se define al armar la ruta
    IF v_class IS NULL AND v_plate IS NULL THEN
      t := public.tariff_pick_min('FLETE', d, v_client, p_contract_id, p_date);
      t_max := public.tariff_pick('FLETE', NULL, NULL, d, v_client, p_contract_id, p_date);
      IF t IS NOT NULL THEN
        v_range_min := GREATEST(COALESCE(v_range_min, 0), (t->>'rate')::numeric * CASE WHEN t->>'rate_basis' = 'TONELADA' THEN COALESCE(p_weight_kg, 0) / 1000 ELSE 1 END);
        v_range_max := GREATEST(COALESCE(v_range_max, 0), (t_max->>'rate')::numeric * CASE WHEN t_max->>'rate_basis' = 'TONELADA' THEN COALESCE(p_weight_kg, 0) / 1000 ELSE 1 END);
      END IF;
    ELSE
      t := public.tariff_pick('FLETE', v_class, v_plate, d, v_client, p_contract_id, p_date);
    END IF;
    IF t IS NULL THEN v_missing := v_missing || ('Sin tarifa de flete a ' || d || COALESCE(' para ' || v_class, '')); CONTINUE; END IF;
    v_amt := (t->>'rate')::numeric * CASE WHEN t->>'rate_basis' = 'TONELADA' THEN COALESCE(p_weight_kg, 0) / 1000 ELSE 1 END;
    IF v_main IS NULL OR v_amt > v_main_amt THEN v_main := t; v_main_amt := v_amt; v_main_dst := d; END IF;
  END LOOP;
  IF v_main IS NOT NULL THEN
    v_lines := v_lines || jsonb_build_object('concept', 'FLETE', 'label', 'Flete a ' || v_main_dst, 'district', v_main_dst,
      'rate_id', v_main->>'id', 'scope', v_main->>'scope', 'basis', v_main->>'rate_basis', 'quantity',
      CASE WHEN v_main->>'rate_basis' = 'TONELADA' THEN round(COALESCE(p_weight_kg, 0) / 1000, 3) ELSE 1 END,
      'unit_rate', (v_main->>'rate')::numeric, 'amount', round(v_main_amt, 2),
      'client_amount', (v_main->>'client_price')::numeric);
    v_freight := v_main_amt;
    IF v_main->>'client_price' IS NULL THEN v_client_ok := false; ELSE v_client_total := v_client_total + (v_main->>'client_price')::numeric; END IF;
    IF cardinality(v_stops) > 1 THEN
      t := public.tariff_pick('PARADA_ADICIONAL', v_class, v_plate, NULL, v_client, p_contract_id, p_date);
      IF t IS NULL THEN
        v_missing := v_missing || ('Sin tarifa de parada adicional (' || (cardinality(v_stops) - 1) || ' paradas)');
      ELSE
        v_amt := (t->>'rate')::numeric * (cardinality(v_stops) - 1);
        v_lines := v_lines || jsonb_build_object('concept', 'PARADA_ADICIONAL', 'label', 'Paradas adicionales',
          'rate_id', t->>'id', 'scope', t->>'scope', 'basis', t->>'rate_basis', 'quantity', cardinality(v_stops) - 1,
          'unit_rate', (t->>'rate')::numeric, 'amount', round(v_amt, 2),
          'client_amount', (t->>'client_price')::numeric * (cardinality(v_stops) - 1));
        v_freight := v_freight + v_amt;
        IF t->>'client_price' IS NULL THEN v_client_ok := false; ELSE v_client_total := v_client_total + (t->>'client_price')::numeric * (cardinality(v_stops) - 1); END IF;
      END IF;
    END IF;
  END IF;

  -- Descarga según el tarifario
  FOR v_item IN SELECT value FROM jsonb_array_elements(COALESCE(p_unloading, '[]'::jsonb)) LOOP
    v_qty := COALESCE(NULLIF(v_item->>'quantity', '')::numeric, 1);
    t := public.tariff_pick(upper(v_item->>'concept'), v_class, v_plate, v_main_dst, v_client, p_contract_id, p_date);
    IF t IS NULL THEN v_missing := v_missing || ('Sin tarifa de ' || lower(v_item->>'concept')); CONTINUE; END IF;
    v_amt := (t->>'rate')::numeric * v_qty;
    v_lines := v_lines || jsonb_build_object('concept', upper(v_item->>'concept'), 'label', initcap(lower(v_item->>'concept')),
      'rate_id', t->>'id', 'scope', t->>'scope', 'basis', t->>'rate_basis', 'quantity', v_qty,
      'unit_rate', (t->>'rate')::numeric, 'amount', round(v_amt, 2), 'client_amount', (t->>'client_price')::numeric * v_qty);
    v_unload := v_unload + v_amt;
    IF t->>'client_price' IS NULL THEN v_client_ok := false; ELSE v_client_total := v_client_total + (t->>'client_price')::numeric * v_qty; END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'vehicle_class', v_class, 'vehicle_class_suggested', v_suggest, 'plate', v_plate, 'stops', to_jsonb(v_stops),
    'lines', v_lines, 'freight_total', round(v_freight, 2), 'unloading_total', round(v_unload, 2),
    'total', round(v_freight + v_unload, 2),
    'client_total', CASE WHEN v_client_ok AND jsonb_array_length(v_lines) > 0 THEN round(v_client_total, 2) END,
    'missing', to_jsonb(v_missing), 'quoted_at', now(), 'quote_date', p_date,
    'freight_referential', v_class IS NULL AND v_plate IS NULL,
    'freight_range', CASE WHEN v_range_min IS NOT NULL THEN jsonb_build_object('min', round(v_range_min, 2), 'max', round(v_range_max, 2)) END);
END $function$
;

-- T6: RODTOBER tiene un solo tráiler de 32 t: recibe solo las tarifas «Trailer 32 t» de la flota propia, sin placa.
-- Se copian las vigentes que aún no tiene; luego se editan aparte en el Tarifario («Aplica a»).
-- Se quitan las copias automáticas de otros tipos de unidad que hizo una versión anterior de este parche.
DELETE FROM public.freight_rates r USING public.carriers c
WHERE r.carrier_id = c.id AND c.uses_freight_tariff AND r.notes LIKE 'Copia del tarifario de la flota propia%'
  AND r.vehicle_class IS DISTINCT FROM 'Trailer 32 t';
INSERT INTO public.freight_rates (concept, origin, district, department, province, zone, vehicle_type, vehicle_class, capacity_ton,
  plate_number, scope, client_id, contract_id, rate_basis, rate, client_price, valid_from, valid_to, is_active, notes, carrier_id)
SELECT DISTINCT ON (c.id, r.concept, public.tariff_district_key(r.district), r.vehicle_class, r.scope, r.client_id, r.contract_id, r.rate_basis)
  r.concept, r.origin, r.district, r.department, r.province, r.zone, r.vehicle_type, r.vehicle_class, r.capacity_ton,
  NULL, r.scope, r.client_id, r.contract_id, r.rate_basis, r.rate, r.client_price, r.valid_from, r.valid_to, true,
  'Copia del tarifario de la flota propia' || COALESCE(' (placa ' || r.plate_number || ')', ''), c.id
FROM public.freight_rates r CROSS JOIN public.carriers c
WHERE c.uses_freight_tariff AND r.carrier_id IS NULL AND r.is_active AND (r.valid_to IS NULL OR r.valid_to >= CURRENT_DATE)
  AND r.vehicle_class = 'Trailer 32 t'
  AND NOT EXISTS (SELECT 1 FROM public.freight_rates x WHERE x.carrier_id = c.id AND x.concept = r.concept
    AND public.tariff_district_key(x.district) IS NOT DISTINCT FROM public.tariff_district_key(r.district)
    AND x.vehicle_class IS NOT DISTINCT FROM r.vehicle_class AND x.scope = r.scope AND x.client_id IS NOT DISTINCT FROM r.client_id
    AND x.contract_id IS NOT DISTINCT FROM r.contract_id AND x.rate_basis = r.rate_basis)
ORDER BY c.id, r.concept, public.tariff_district_key(r.district), r.vehicle_class, r.scope, r.client_id, r.contract_id, r.rate_basis, r.rate DESC;
-- Las tarifas del transportista llevan la placa de su unidad (RODTOBER: CLQ837, como en el tarifario en Excel del 17-dic-2026)
UPDATE public.freight_rates r SET plate_number = v.plate
FROM public.carriers c
CROSS JOIN LATERAL (SELECT split_part(upper(replace(sv.plate, ' ', '')), '/', 1) AS plate FROM public.supplier_vehicles sv
  WHERE sv.supplier_id = c.supplier_id AND sv.is_active ORDER BY sv.created_at LIMIT 1) v
WHERE r.carrier_id = c.id AND c.uses_freight_tariff AND r.plate_number IS DISTINCT FROM v.plate
  AND (SELECT count(*) FROM public.supplier_vehicles sv WHERE sv.supplier_id = c.supplier_id AND sv.is_active) = 1;

-- Cotización de una ruta con la placa real y, si es tercero con tarifario propio, con las tarifas de ese transportista.
-- Varios destinos: suma de la tarifa de cada distrito (instrucción del 17-dic-2026: no se consolida ni se usa la más cara).
CREATE OR REPLACE FUNCTION public.quote_route_freight(p_contract_id uuid, p_stops jsonb, p_weight_kg numeric, p_plate text,
  p_carrier_id uuid DEFAULT NULL, p_date date DEFAULT CURRENT_DATE)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE q jsonb; qi jsonb; st jsonb; v_keys text[] := '{}';
BEGIN
 IF p_carrier_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.carriers WHERE id = p_carrier_id AND uses_freight_tariff) THEN
  RETURN jsonb_build_object('applies', false, 'freight_total', 0, 'missing', '[]'::jsonb, 'lines', '[]'::jsonb);
 END IF;
 PERFORM set_config('jrm.tarifa_transportista', COALESCE(p_carrier_id::text, ''), true);
 BEGIN
  -- Ruta a varios destinos: cada destino (distrito) se cobra con su propia tarifa para la placa y se suman; no se
  -- consolida en el más caro ni hay parada adicional. Un destino = distrito + cliente: dos clientes en el mismo distrito
  -- pagan cada uno su tarifa; varios servicios del mismo cliente al mismo distrito cuentan una vez.
  FOR st IN SELECT e FROM jsonb_array_elements(COALESCE(p_stops, '[]'::jsonb)) e LOOP
    CONTINUE WHEN public.tariff_district_key(st->>'district') IS NULL
      OR public.tariff_district_key(st->>'district') || '|' || COALESCE(st->>'client', '') = ANY(v_keys);
    v_keys := v_keys || (public.tariff_district_key(st->>'district') || '|' || COALESCE(st->>'client', ''));
    qi := public.quote_transport(p_contract_id, jsonb_build_array(st), p_weight_kg, NULL, p_plate, '[]'::jsonb, COALESCE(p_date, CURRENT_DATE));
    IF q IS NULL THEN q := qi;
    ELSE
      q := q || jsonb_build_object(
        'lines', COALESCE(q->'lines', '[]'::jsonb) || COALESCE(qi->'lines', '[]'::jsonb),
        'missing', COALESCE(q->'missing', '[]'::jsonb) || COALESCE(qi->'missing', '[]'::jsonb),
        'total', COALESCE((q->>'total')::numeric, 0) + COALESCE((qi->>'total')::numeric, 0),
        'freight_total', COALESCE((q->>'freight_total')::numeric, 0) + COALESCE((qi->>'freight_total')::numeric, 0),
        'client_total', COALESCE((q->>'client_total')::numeric, 0) + COALESCE((qi->>'client_total')::numeric, 0));
    END IF;
  END LOOP;
  IF q IS NULL THEN
    q := public.quote_transport(p_contract_id, p_stops, p_weight_kg, NULL, p_plate, '[]'::jsonb, COALESCE(p_date, CURRENT_DATE));
  ELSE
    q := q || jsonb_build_object('stops', (SELECT COALESCE(jsonb_agg(e->>'district'), '[]'::jsonb) FROM jsonb_array_elements(p_stops) e));
  END IF;
 EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('jrm.tarifa_transportista', '', true);
  RAISE;
 END;
 PERFORM set_config('jrm.tarifa_transportista', '', true);
 RETURN q || jsonb_build_object('applies', true, 'carrier_id', p_carrier_id);
END $function$;

-- Distrito que define la tarifa de un servicio: en un recojo, donde se recoge (el destino es la planta); si no, el destino
CREATE OR REPLACE FUNCTION public.request_tariff_district(p_type text, p_pickup text, p_delivery text)
 RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT CASE WHEN COALESCE(p_type, '') = 'RECOJO' AND NULLIF(btrim(COALESCE(p_pickup, '')), '') IS NOT NULL THEN p_pickup ELSE p_delivery END
$function$;

-- Cotización de las solicitudes de una programación (mismo cálculo que Armar ruta: destinos en orden y peso declarado;
-- con flota propia los recojos no se valorizan y no cuentan como parada)
CREATE OR REPLACE FUNCTION public.route_tariff_quote(p_requests uuid[], p_plate text, p_carrier_id uuid, p_date date)
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT public.quote_route_freight(
  (SELECT CASE WHEN count(DISTINCT t.contract_id) = 1 THEN min(t.contract_id::text)::uuid END FROM public.transport_requests t WHERE t.id = ANY(p_requests) AND (p_carrier_id IS NOT NULL OR COALESCE(t.request_type, '') <> 'RECOJO')),
  COALESCE((SELECT jsonb_agg(jsonb_build_object('district', public.request_tariff_district(t.request_type, t.pickup_district, t.delivery_district),
      'province', CASE WHEN COALESCE(t.request_type, '') = 'RECOJO' AND NULLIF(btrim(COALESCE(t.pickup_district, '')), '') IS NOT NULL THEN t.pickup_province ELSE t.delivery_province END,
      'department', CASE WHEN COALESCE(t.request_type, '') = 'RECOJO' AND NULLIF(btrim(COALESCE(t.pickup_district, '')), '') IS NOT NULL THEN t.pickup_department ELSE t.delivery_department END,
      'client', COALESCE(t.client_id::text, t.supplier_id::text)) ORDER BY x.n)
    FROM unnest(p_requests) WITH ORDINALITY x(id, n) JOIN public.transport_requests t ON t.id = x.id WHERE NULLIF(btrim(public.request_tariff_district(t.request_type, t.pickup_district, t.delivery_district)), '') IS NOT NULL
      AND (p_carrier_id IS NOT NULL OR COALESCE(t.request_type, '') <> 'RECOJO')), '[]'::jsonb),
  NULLIF((SELECT sum(COALESCE(t.estimated_weight, 0)) FROM public.transport_requests t WHERE t.id = ANY(p_requests)
    AND (p_carrier_id IS NOT NULL OR COALESCE(t.request_type, '') <> 'RECOJO')), 0),
  p_plate, p_carrier_id, p_date)
$function$;

-- Tarifa de cada servicio como si fuera solo a su destino (misma placa y transportista). Sirve para repartir el flete
-- de una ruta con varios servicios: el destino más caro carga más. Null si el servicio no lleva flete o no tiene tarifa.
CREATE OR REPLACE FUNCTION public.route_service_tariffs(p_requests uuid[], p_plate text, p_carrier_id uuid DEFAULT NULL, p_date date DEFAULT CURRENT_DATE)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE t record; q jsonb; v jsonb := '{}'::jsonb;
BEGIN
  FOR t IN SELECT r.id, r.contract_id, public.request_tariff_district(r.request_type, r.pickup_district, r.delivery_district) AS delivery_district,
             r.delivery_province, r.delivery_department, r.estimated_weight, r.request_type
           FROM public.transport_requests r WHERE r.id = ANY(p_requests) LOOP
    IF NULLIF(btrim(t.delivery_district), '') IS NULL OR (p_carrier_id IS NULL AND COALESCE(t.request_type, '') = 'RECOJO') THEN
      v := v || jsonb_build_object(t.id::text, NULL); CONTINUE; END IF;
    BEGIN
      q := public.quote_route_freight(t.contract_id, jsonb_build_array(jsonb_build_object('district', t.delivery_district,
             'province', t.delivery_province, 'department', t.delivery_department)), NULLIF(t.estimated_weight, 0), p_plate, p_carrier_id, p_date);
      v := v || jsonb_build_object(t.id::text, CASE WHEN jsonb_array_length(COALESCE(q->'missing', '[]'::jsonb)) = 0
             AND COALESCE((q->>'freight_total')::numeric, 0) > 0 THEN (q->>'freight_total')::numeric END);
    EXCEPTION WHEN others THEN v := v || jsonb_build_object(t.id::text, NULL);
    END;
  END LOOP;
  RETURN v;
END $function$;

-- T1/T2: programar exige el flete del tarifario (o una excepción con motivo aprobada por un jefe)
DO $$ BEGIN
 IF to_regprocedure('public.schedule_route_resources_before_tariff(jsonb)') IS NULL THEN
  ALTER FUNCTION public.schedule_route_resources(jsonb) RENAME TO schedule_route_resources_before_tariff;
 END IF;
END $$;

CREATE OR REPLACE FUNCTION public.schedule_route_resources(p jsonb)
 RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
 v_mode text := COALESCE(p->>'mode', 'PROPIA');
 v_ids uuid[]; v_plate text; v_carrier uuid; v_applies boolean := false; q jsonb; v_tariff numeric;
 v_freight numeric := round(COALESCE(NULLIF(p->>'p_freight_cost', '')::numeric, 0), 2);
 v_reason text := NULLIF(btrim(COALESCE(p->>'tariff_exception_reason', '')), '');
 v_exception boolean := false; v_id uuid; v_missing text; v_num text; v_who text;
BEGIN
 IF NOT public.has_tms_permission('despacho') OR NOT public.is_active_tms_user() THEN RAISE EXCEPTION 'Sin permiso para programar'; END IF;
 SELECT array_agg((value->>'id')::uuid ORDER BY n) INTO v_ids FROM jsonb_array_elements(COALESCE(p->'p_requests', '[]'::jsonb)) WITH ORDINALITY j(value, n);
 -- Una unidad confirmada por Compras trae su precio pactado: no se cotiza
 IF NULLIF(p->>'outsourcing_assignment_id', '') IS NULL AND COALESCE(p->>'p_document_type', 'GR') = 'GR' AND v_ids IS NOT NULL THEN
  IF v_mode = 'TERCERO' THEN
   v_carrier := NULLIF(p->>'p_carrier_id', '')::uuid;
   v_plate := upper(NULLIF(btrim(COALESCE(p->>'p_plate', '')), ''));
   v_applies := EXISTS (SELECT 1 FROM public.carriers WHERE id = v_carrier AND uses_freight_tariff)
     AND EXISTS (SELECT 1 FROM public.transport_requests t WHERE t.id = ANY(v_ids) AND COALESCE(t.attention_mode, '') <> 'RECOJO_CLIENTE');
  ELSE
   v_plate := upper(NULLIF(btrim(COALESCE(p->>'p_vehicle_plate', '')), ''));
   v_applies := COALESCE(v_plate, 'EXTERNO') <> 'EXTERNO' AND EXISTS (SELECT 1 FROM public.transport_requests t WHERE t.id = ANY(v_ids)
     AND t.contract_id IS NOT NULL AND COALESCE(t.attention_mode, '') <> 'RECOJO_CLIENTE' AND COALESCE(t.request_type, '') <> 'RECOJO');
  END IF;
 END IF;

 IF v_applies THEN
  q := public.route_tariff_quote(v_ids, v_plate, v_carrier, ((p->>'p_departure')::timestamptz AT TIME ZONE 'America/Lima')::date);
  v_tariff := round(COALESCE((q->>'freight_total')::numeric, 0), 2);
  SELECT string_agg(value, '; ') INTO v_missing FROM jsonb_array_elements_text(COALESCE(q->'missing', '[]'::jsonb));
  v_exception := v_missing IS NOT NULL OR v_tariff <= 0 OR v_freight <> v_tariff;
  IF v_exception THEN
   IF v_reason IS NULL OR length(v_reason) < 10 THEN
    RAISE EXCEPTION '%', CASE WHEN v_missing IS NOT NULL OR v_tariff <= 0
      THEN 'Sin tarifa en el Tarifario de Transporte (' || COALESCE(v_missing, 'tarifa en 0') || '). Cargue la tarifa o registre una excepción con motivo (mínimo 10 caracteres).'
      ELSE 'El flete debe ser el del Tarifario de Transporte: S/ ' || to_char(v_tariff, 'FM999G999G990D00') || '. Para otro monto registre una excepción con motivo (mínimo 10 caracteres).' END;
   END IF;
   IF length(v_reason) > 500 THEN RAISE EXCEPTION 'Motivo de la excepción demasiado extenso'; END IF;
   -- Quien programa (supervisor) puede registrar la excepción con su motivo; se avisa al Jefe de Distribución y al
   -- administrador del sistema, que pueden anular la ruta si no procede.
  END IF;
  -- El motivo frente al referencial de las solicitudes queda cubierto por el tarifario o por la excepción
  IF NULLIF(btrim(COALESCE(p->>'freight_reason', '')), '') IS NULL THEN
   p := p || jsonb_build_object('freight_reason', CASE WHEN v_exception THEN 'Excepción al tarifario: ' || v_reason
     ELSE 'Flete según Tarifario de Transporte' END);
  END IF;
 END IF;

 v_id := public.schedule_route_resources_before_tariff(p);

 IF v_applies AND v_id IS NOT NULL THEN
  UPDATE public.dispatches SET freight_breakdown = q || jsonb_build_object('tariff_exception', v_exception, 'exception_reason', v_reason)
   WHERE id = v_id;
  INSERT INTO public.dispatch_events(dispatch_id, event_type, description, created_by, payload)
  VALUES (v_id, CASE WHEN v_exception THEN 'FLETE_EXCEPCION_TARIFARIO' ELSE 'FLETE_TARIFARIO' END,
   CASE WHEN v_exception THEN 'Flete S/ ' || to_char(v_freight, 'FM999G999G990D00') || ' distinto del tarifario ('
     || CASE WHEN v_tariff > 0 THEN 'S/ ' || to_char(v_tariff, 'FM999G999G990D00') ELSE 'sin tarifa' END || '). Motivo: ' || v_reason
   ELSE 'Flete según Tarifario de Transporte: S/ ' || to_char(v_tariff, 'FM999G999G990D00') END,
   auth.uid()::text, jsonb_build_object('tariff_pen', v_tariff, 'freight_pen', v_freight, 'missing', q->'missing', 'carrier_id', v_carrier));
  IF v_exception THEN
   SELECT dispatch_number INTO v_num FROM public.dispatches WHERE id = v_id;
   SELECT NULLIF(btrim(concat_ws(' ', first_name, last_name)), '') INTO v_who FROM public.profiles WHERE id = auth.uid();
   INSERT INTO public.notifications(evento, categoria, severidad, titulo, cuerpo, link, permisos, target_user, dedupe_key)
   SELECT 'FLETE_EXCEPCION_TARIFARIO', 'TRANSPORTE', 'warning',
     'Ruta ' || COALESCE(v_num, '') || ' programada fuera del tarifario',
     COALESCE(v_who, 'Un usuario') || ' programó ' || COALESCE(v_plate, '') || ' con flete S/ ' || to_char(v_freight, 'FM999G999G990D00')
       || ' (tarifario: ' || CASE WHEN v_tariff > 0 THEN 'S/ ' || to_char(v_tariff, 'FM999G999G990D00') ELSE 'sin tarifa' END
       || '). Motivo: ' || v_reason || '. Solo aviso: si no procede, anule la ruta en Programación y Ruteo.',
     '/despacho', '{}', x.id, 'flete-excepcion:' || v_id || ':' || x.id
   FROM (SELECT p.id FROM public.profiles p JOIN public.roles r ON r.id = p.role_id WHERE p.is_active AND r.name = 'Jefe de Distribución'
         UNION SELECT p.id FROM public.profiles p JOIN auth.users u ON u.id = p.id WHERE p.is_active AND lower(u.email) = 'cpetit@jrmsac.com.pe') x
   WHERE x.id IS DISTINCT FROM auth.uid();
  END IF;
 END IF;
 RETURN v_id;
END $function$;

-- Recojos de flota propia (solo medición): tarifa del flete al distrito de recojo para la placa de la ruta. No entra en el
-- flete programado ni en la partida (los recojos no tienen OT). Devuelve {solicitud: tarifa|null}; varios recojos del mismo
-- proveedor al mismo distrito comparten una tarifa (el llamador la divide).
CREATE OR REPLACE FUNCTION public.route_pickup_tariffs(p_requests uuid[], p_plate text, p_date date DEFAULT CURRENT_DATE)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE t record; q jsonb; v jsonb := '{}'::jsonb;
BEGIN
  IF upper(btrim(COALESCE(p_plate, ''))) IN ('', 'EXTERNO') THEN RETURN v; END IF;
  FOR t IN SELECT r.id, r.pickup_district, r.estimated_weight, r.supplier_id FROM public.transport_requests r
           WHERE r.id = ANY(p_requests) AND COALESCE(r.request_type, '') = 'RECOJO' AND COALESCE(r.attention_mode, '') <> 'RECOJO_CLIENTE' LOOP
    IF NULLIF(btrim(COALESCE(t.pickup_district, '')), '') IS NULL THEN v := v || jsonb_build_object(t.id::text, NULL); CONTINUE; END IF;
    BEGIN
      q := public.quote_route_freight(NULL, jsonb_build_array(jsonb_build_object('district', t.pickup_district, 'client', t.supplier_id)),
             NULLIF(t.estimated_weight, 0), upper(btrim(p_plate)), NULL, p_date);
      v := v || jsonb_build_object(t.id::text, CASE WHEN jsonb_array_length(COALESCE(q->'missing', '[]'::jsonb)) = 0
             AND COALESCE((q->>'freight_total')::numeric, 0) > 0 THEN (q->>'freight_total')::numeric END);
    EXCEPTION WHEN others THEN v := v || jsonb_build_object(t.id::text, NULL);
    END;
  END LOOP;
  RETURN v;
END $function$;
ALTER FUNCTION public.route_pickup_tariffs(uuid[], text, date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.route_pickup_tariffs(uuid[], text, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.route_pickup_tariffs(uuid[], text, date) TO authenticated, service_role;

-- Propietario y permisos
DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['public.tariff_carrier()', 'public.tariff_district_key(text)', 'public.quote_route_freight(uuid,jsonb,numeric,text,uuid,date)',
   'public.route_tariff_quote(uuid[],text,uuid,date)', 'public.schedule_route_resources(jsonb)', 'public.schedule_route_resources_before_tariff(jsonb)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.schedule_route_resources_before_tariff(jsonb), public.route_tariff_quote(uuid[],text,uuid,date) FROM PUBLIC, anon, authenticated;
ALTER FUNCTION public.route_service_tariffs(uuid[],text,uuid,date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.route_service_tariffs(uuid[],text,uuid,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.route_service_tariffs(uuid[],text,uuid,date) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.quote_route_freight(uuid,jsonb,numeric,text,uuid,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.quote_route_freight(uuid,jsonb,numeric,text,uuid,date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.schedule_route_resources(jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.tariff_carrier(), public.tariff_district_key(text) TO authenticated, service_role;
-- T5: programación solo por schedule_route_resources
REVOKE EXECUTE ON FUNCTION public.schedule_dispatch(uuid,text,timestamptz,numeric,numeric,uuid,text,jsonb),
  public.schedule_dispatch_tercero(uuid,text,text,text,text,timestamptz,numeric,numeric,uuid,jsonb) FROM authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
