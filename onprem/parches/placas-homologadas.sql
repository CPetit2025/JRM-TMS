-- placas-homologadas.sql · Una sola forma de escribir cada placa: la del maestro de unidades (vehicles.plate).
-- El tráiler quedó como «BCW838» (tarifario y Registro de Servicios), «BCW838 / ARB976» y «BCW838/ARB976» (Flota, rutas).
-- Con nombres distintos, la ruta no encontraba su tarifa. Se homologa a «BCW838/ARB976» y, para que no vuelva a pasar,
-- el tarifario y el Registro de Servicios guardan siempre la placa del maestro (también si se escribe solo el tracto).
-- Una placa que existe sola en el maestro (p. ej. el semirremolque ARB976) se respeta. Idempotente.
BEGIN;

CREATE OR REPLACE FUNCTION public.canonical_plate(p text) RETURNS text
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  WITH k AS (SELECT upper(regexp_replace(btrim(p), '\s+', '', 'g')) AS u)
  SELECT CASE WHEN NULLIF(btrim(p), '') IS NULL THEN NULLIF(btrim(p), '') ELSE COALESCE(
    -- igual al maestro (sin espacios ni mayúsculas de diferencia)
    (SELECT v.plate FROM public.vehicles v, k WHERE upper(regexp_replace(v.plate, '\s+', '', 'g')) = k.u ORDER BY v.plate LIMIT 1),
    -- parte de una placa compuesta tracto/carreta del maestro, si es una sola
    (SELECT min(v.plate) FROM public.vehicles v, k WHERE k.u = ANY(string_to_array(upper(regexp_replace(v.plate, '\s+', '', 'g')), '/'))
      HAVING count(*) = 1),
    (SELECT u FROM k)) END
$$;
COMMENT ON FUNCTION public.canonical_plate(text) IS 'Placa como está en el maestro de unidades (BCW838 → BCW838/ARB976)';

CREATE OR REPLACE FUNCTION public.freight_rates_canonical_plate() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.plate_number IS NOT NULL THEN NEW.plate_number := public.canonical_plate(NEW.plate_number); END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS freight_rates_canonical_plate ON public.freight_rates;
CREATE TRIGGER freight_rates_canonical_plate BEFORE INSERT OR UPDATE OF plate_number ON public.freight_rates
  FOR EACH ROW EXECUTE FUNCTION public.freight_rates_canonical_plate();

CREATE OR REPLACE FUNCTION public.contract_services_canonical_plate() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.plate IS NOT NULL THEN NEW.plate := public.canonical_plate(NEW.plate); END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS contract_services_canonical_plate ON public.contract_services;
CREATE TRIGGER contract_services_canonical_plate BEFORE INSERT OR UPDATE OF plate ON public.contract_services
  FOR EACH ROW EXECUTE FUNCTION public.contract_services_canonical_plate();

-- Datos actuales
UPDATE public.freight_rates SET plate_number = public.canonical_plate(plate_number)
WHERE plate_number IS NOT NULL AND plate_number IS DISTINCT FROM public.canonical_plate(plate_number);
UPDATE public.contract_services SET plate = public.canonical_plate(plate)
WHERE plate IS NOT NULL AND plate IS DISTINCT FROM public.canonical_plate(plate);

ALTER FUNCTION public.canonical_plate(text) OWNER TO postgres;
ALTER FUNCTION public.freight_rates_canonical_plate() OWNER TO postgres;
ALTER FUNCTION public.contract_services_canonical_plate() OWNER TO postgres;
GRANT EXECUTE ON FUNCTION public.canonical_plate(text) TO authenticated, service_role;
COMMIT;
NOTIFY pgrst, 'reload schema';
