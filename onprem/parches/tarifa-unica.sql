-- Parche on-prem: el Tarifario de Transporte tiene un solo monto, la «Tarifa sin IGV» (antes «precio cliente»).
-- La columna rate (antes «costo JRM») queda igual a client_price para que todo cálculo que lea cualquiera de las dos
-- (cotizador, Armar ruta, reportes, ahorro por consolidación) use la misma tarifa. Idempotente.
BEGIN;

UPDATE public.freight_rates SET rate = client_price WHERE client_price IS NOT NULL AND rate IS DISTINCT FROM client_price;
UPDATE public.freight_rates SET client_price = rate WHERE client_price IS NULL;

CREATE OR REPLACE FUNCTION public.freight_rates_tarifa_unica() RETURNS trigger
 LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
 -- Quien cambie solo rate (pantallas o procesos antiguos) mueve la tarifa; si no, manda client_price
 IF TG_OP = 'UPDATE' AND NEW.rate IS DISTINCT FROM OLD.rate AND NEW.client_price IS NOT DISTINCT FROM OLD.client_price THEN
  NEW.client_price := NEW.rate;
 ELSE
  NEW.rate := COALESCE(NEW.client_price, NEW.rate);
  NEW.client_price := NEW.rate;
 END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION public.freight_rates_tarifa_unica() OWNER TO postgres;

DROP TRIGGER IF EXISTS freight_rates_tarifa_unica ON public.freight_rates;
CREATE TRIGGER freight_rates_tarifa_unica BEFORE INSERT OR UPDATE OF rate, client_price ON public.freight_rates
 FOR EACH ROW EXECUTE FUNCTION public.freight_rates_tarifa_unica();

COMMENT ON COLUMN public.freight_rates.client_price IS 'Tarifa sin IGV (monto único del Tarifario de Transporte)';
COMMENT ON COLUMN public.freight_rates.rate IS 'Igual a client_price (tarifa sin IGV); se mantiene por compatibilidad';

COMMIT;
NOTIFY pgrst, 'reload schema';
