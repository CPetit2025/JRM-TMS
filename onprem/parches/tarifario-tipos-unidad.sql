-- tarifario-tipos-unidad.sql · Tipos de unidad del Tarifario de Transporte = las 5 unidades de la flota propia.
-- La carga inicial (00026, desde Excel) dejó a BDK791 con capacidades 7.4, 8.4 … 36.4 (una por fila, arrastre de Excel)
-- y el tarifario armó 30 tipos «Hino 7 t»…«Hino 36 t». Referencia vigente:
--   CJS716 Hyundai H100 1.5 t · F3R838 Volkswagen 4 t · BDK791 Hino mediano 8.4 t · BDJ943 Hino pesado 11 t · BCW838 Trailer 32 t
-- Solo cambia tipo y capacidad; los montos no se tocan. Grúa CFO930 y JAC BHW001 usan el tarifario de BDJ943 y CJS716. Idempotente.
BEGIN;
UPDATE public.freight_rates SET vehicle_class = 'Hino mediano 8.4 t', vehicle_type = 'Hino', capacity_ton = 8.40
WHERE plate_number = 'BDK791' AND (vehicle_class IS DISTINCT FROM 'Hino mediano 8.4 t' OR capacity_ton IS DISTINCT FROM 8.40);
UPDATE public.freight_rates SET vehicle_class = 'H100 1.5 t', capacity_ton = 1.50
WHERE vehicle_class = 'H100 2 t' OR (plate_number = 'CJS716' AND vehicle_class IS DISTINCT FROM 'H100 1.5 t');
-- Unidades propias sin tarifario propio: usan el de otra unidad (mismo monto por destino, mismo tipo de unidad).
--   Grúa CFO930 = tarifario de BDJ943 · JAC BHW001 = tarifario de CJS716. Se copian las tarifas vigentes que falten;
--   después se editan aparte en el Tarifario (un cambio en la unidad origen no se pasa solo a la copia).
INSERT INTO public.freight_rates (concept, origin, district, department, province, zone, vehicle_type, vehicle_class, capacity_ton,
  plate_number, scope, client_id, contract_id, rate_basis, rate, client_price, valid_from, valid_to, is_active, notes, carrier_id)
SELECT r.concept, r.origin, r.district, r.department, r.province, r.zone, r.vehicle_type, r.vehicle_class, r.capacity_ton,
  m.dst, r.scope, r.client_id, r.contract_id, r.rate_basis, r.rate, r.client_price, r.valid_from, r.valid_to, true,
  'Mismo tarifario que ' || m.src, NULL
FROM (VALUES ('CFO930', 'BDJ943'), ('BHW001', 'CJS716')) m(dst, src)
JOIN public.freight_rates r ON r.plate_number = m.src AND r.carrier_id IS NULL AND r.is_active AND (r.valid_to IS NULL OR r.valid_to >= CURRENT_DATE)
WHERE NOT EXISTS (SELECT 1 FROM public.freight_rates x WHERE x.plate_number = m.dst AND x.carrier_id IS NULL AND x.concept = r.concept
  AND public.tariff_district_key(x.district) IS NOT DISTINCT FROM public.tariff_district_key(r.district)
  AND x.scope = r.scope AND x.client_id IS NOT DISTINCT FROM r.client_id AND x.contract_id IS NOT DISTINCT FROM r.contract_id
  AND x.rate_basis = r.rate_basis);
COMMIT;
NOTIFY pgrst, 'reload schema';
