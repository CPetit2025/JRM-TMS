-- La guía del último punto no se bloquea por el odómetro de llegada a base (04-12-2026, despacho 10271).
-- Al recibir la última guía, dispatch_operational_close(..,'CONDUCTOR') pasa la ruta a RETORNO_COMPLETADO con
-- jrm.cierre_operativo='on'. Esta regla lo rechazaba («Registre el odómetro de llegada…»), se revertía la guía y
-- el teléfono reintentaba sin éxito hasta el corte de las 00:00. Ese cierre automático no es la llegada a base:
-- la llegada la completa dispatch_odometer_fill_on_close con GPS y, si no alcanza, la ingresa la oficina.
CREATE OR REPLACE FUNCTION public.dispatch_odometer_required()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF coalesce(current_setting('role', true), '') NOT IN ('anon','authenticated') OR NOT public.dispatch_is_own_unit(NEW) THEN RETURN NEW; END IF;
  IF OLD.status = 'PROGRAMADO' AND NEW.status IN ('EN RUTA','EN_CURSO') AND NEW.start_odometer_at IS NULL THEN
    RAISE EXCEPTION 'Registre el odómetro de salida antes de iniciar la ruta';
  END IF;
  IF NEW.status = 'RETORNO_COMPLETADO' AND OLD.status IS DISTINCT FROM NEW.status AND NEW.start_odometer_at IS NOT NULL AND NEW.end_odometer_at IS NULL
     AND coalesce(current_setting('jrm.cierre_operativo', true), 'off') <> 'on' THEN
    RAISE EXCEPTION 'Registre el odómetro de llegada antes de confirmar la llegada a base';
  END IF;
  RETURN NEW;
END $$;
