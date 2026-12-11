-- Limpieza de datos de Flota y Mantenimiento (etapa 2 del informe del 11-dic-2026). Idempotente; se vuelve a aplicar
-- tras cada copia. Solo corrige lo que no requiere un dato nuevo ni una decisión de negocio:
-- 1. Horómetro de unidades de transporte sin planes por horas: los valores copiados (p. ej. 236 387 h) son km
--    antiguos, no horas de motor. Se dejan vacíos para que no se lean como horómetro.
-- 2. Planes con un tipo distinto al de su unidad (plataformas de tijera que quedaron como OTRO): toman el de la unidad.
-- 3. Documentos reemplazados (inactivos) que seguían con estado VIGENTE: pasan a REEMPLAZADO. La app calcula
--    el vencimiento por fecha; el estado solo aclara que ya no es el documento en uso.
-- No hace: lecturas reales de horómetro de los equipos, el activo duplicado ARB976 ni aprobar o cancelar OT en borrador
-- (necesitan un dato o una decisión; ver docs/onprem/informe-flota-mantenimiento-2026-12-11.md).
BEGIN;

UPDATE public.vehicles v SET current_hours = NULL
WHERE v.type::text NOT IN ('MONTACARGAS', 'APILADOR', 'TRANSPALETA', 'PLATAFORMA')
  AND v.current_hours IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.maintenance_plans p WHERE p.vehicle_plate = v.plate AND p.frequency_hours IS NOT NULL);

UPDATE public.maintenance_plans p SET vehicle_type = v.type
FROM public.vehicles v
WHERE v.plate = p.vehicle_plate AND p.vehicle_type IS DISTINCT FROM v.type;

UPDATE public.vehicle_documents SET status = 'REEMPLAZADO'
WHERE NOT is_active AND status = 'VIGENTE';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.maintenance_plans p JOIN public.vehicles v ON v.plate = p.vehicle_plate
             WHERE p.vehicle_type IS DISTINCT FROM v.type) THEN
    RAISE EXCEPTION 'datos-mantenimiento: quedan planes con tipo distinto al de su unidad';
  END IF;
END $$;

COMMIT;
