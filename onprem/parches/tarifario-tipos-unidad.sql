-- tarifario-tipos-unidad.sql · Tipos de unidad del Tarifario de Transporte = las 5 unidades de la flota propia.
-- La carga inicial (00026, desde Excel) dejó a BDK791 con capacidades 7.4, 8.4 … 36.4 (una por fila, arrastre de Excel)
-- y el tarifario armó 30 tipos «Hino 7 t»…«Hino 36 t». Referencia vigente:
--   CJS716 Hyundai H100 1.5 t · F3R838 Volkswagen 4 t · BDK791 Hino mediano 8.4 t · BDJ943 Hino pesado 11 t · BCW838 Trailer 32 t
-- Solo cambia tipo y capacidad; los montos no se tocan. Idempotente.
BEGIN;
UPDATE public.freight_rates SET vehicle_class = 'Hino mediano 8.4 t', vehicle_type = 'Hino', capacity_ton = 8.40
WHERE plate_number = 'BDK791' AND (vehicle_class IS DISTINCT FROM 'Hino mediano 8.4 t' OR capacity_ton IS DISTINCT FROM 8.40);
UPDATE public.freight_rates SET vehicle_class = 'H100 1.5 t', capacity_ton = 1.50
WHERE vehicle_class = 'H100 2 t' OR (plate_number = 'CJS716' AND vehicle_class IS DISTINCT FROM 'H100 1.5 t');
COMMIT;
NOTIFY pgrst, 'reload schema';
