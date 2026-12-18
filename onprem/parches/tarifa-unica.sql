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

-- Referencial de las solicitudes aún sin ruta: se calculó con la columna antigua «costo» (80 %). Se recalcula con la
-- tarifa sin IGV más baja al destino (misma regla que apply_request_tariff sin unidad). Las que ya están en una ruta no se tocan (request_ot_funding_guard).
SELECT set_config('tms.tariff_apply', 'on', true);
WITH n AS (
  SELECT t.id, round(tp.rate * CASE WHEN tp.basis = 'TONELADA' THEN COALESCE(NULLIF(t.estimated_weight, 0), 0) / 1000 ELSE 1 END, 2) AS flete
  FROM public.transport_requests t
  CROSS JOIN LATERAL (SELECT (x->>'rate')::numeric AS rate, x->>'rate_basis' AS basis
    FROM (SELECT public.tariff_pick_min('FLETE', t.delivery_district, COALESCE(t.client_id, (SELECT (to_jsonb(c)->>'client_id')::uuid FROM public.contracts c WHERE c.id = t.contract_id)),
      t.contract_id, CURRENT_DATE) AS x) y WHERE x IS NOT NULL) tp
  WHERE t.status IN ('PENDIENTE', 'PENDIENTE DE APROBACIÓN', 'OBSERVADA', 'APROBADA', 'REPROGRAMADA')
    AND COALESCE(t.cost_source, 'TARIFARIO') = 'TARIFARIO' AND COALESCE(t.service_cost, 0) > 0
    AND COALESCE(t.attention_mode, '') <> 'RECOJO_CLIENTE' AND COALESCE(t.request_type, '') <> 'RECOJO')
UPDATE public.transport_requests t SET service_cost = n.flete,
  cost_breakdown = CASE WHEN t.cost_breakdown IS NULL THEN NULL ELSE t.cost_breakdown || jsonb_build_object('freight_total', n.flete,
    'total', n.flete + COALESCE((t.cost_breakdown->>'unloading_total')::numeric, 0), 'recalculado_tarifa_sin_igv', true) END
FROM n WHERE n.id = t.id AND n.flete > 0 AND t.service_cost IS DISTINCT FROM n.flete;
SELECT set_config('tms.tariff_apply', '', true);

COMMIT;
NOTIFY pgrst, 'reload schema';
