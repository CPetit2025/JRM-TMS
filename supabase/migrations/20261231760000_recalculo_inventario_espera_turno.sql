-- Recálculos en cola: el de inventario espera su turno unos segundos en vez de saltarse.
-- Cada minuto arrancan a la vez estadía, flujo y caché (y cada 2 minutos inventario) y compiten por un único turno
-- (cron_recalculo_pesado). Los de cada minuto, sin cambios, terminan en milisegundos, pero el de inventario podía
-- perder el turno corrida tras corrida: el 28/11 un sinceramiento autorizado a las 12:40 se reflejó recién a las 12:46.
-- Ahora el de inventario reintenta el turno hasta 20 s (los demás terminan antes); si sigue ocupado por un recálculo
-- pesado, se salta como antes. Los otros recálculos no cambian.
CREATE OR REPLACE FUNCTION public.cron_recalculo_en_cola(p_job text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $$
DECLARE i int := 0;
BEGIN
  IF p_job NOT IN ('inventario','estadia','flujo','cache') THEN RAISE EXCEPTION 'Recálculo inválido: %', p_job; END IF;
  -- Lock de transacción: el cron ejecuta su comando en una sola transacción, se libera al terminar
  WHILE NOT pg_try_advisory_xact_lock(hashtext('cron_recalculo_pesado')) LOOP
    i := i + 1;
    IF p_job <> 'inventario' OR i > 20 THEN RETURN jsonb_build_object('skipped', 'otro recálculo en curso'); END IF;
    PERFORM pg_sleep(1);
  END LOOP;
  RETURN CASE p_job
    WHEN 'inventario' THEN public.inv_rebuild_if_dirty()
    WHEN 'cache' THEN jsonb_build_object('built', public.apt_read_cache_warm())
    ELSE public.apt_models_ensure_current_core(p_job) END;
END $$;
REVOKE ALL ON FUNCTION public.cron_recalculo_en_cola(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cron_recalculo_en_cola(text) TO service_role;
