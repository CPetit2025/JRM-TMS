-- Vigilancia del robot del ERP (workflow vigilancia-robot-erp.yml). Solo lee.
-- ALERTA si no hubo carga completa desde el último horario (07, 10, 13, 16 y 19 h de Lima) con 45 min de margen,
-- o si un «Actualizar ahora» lleva más de 15 min sin que el robot lo tome: en ambos casos la PC del robot no está cargando.
WITH ahora AS (SELECT now() AT TIME ZONE 'America/Lima' AS t),
horario AS (
  SELECT max(date_trunc('day', t) + make_interval(hours => h)) AS desde
  FROM ahora, unnest(ARRAY[7, 10, 13, 16, 19]) AS h
  WHERE date_trunc('day', t) + make_interval(hours => h) <= t - interval '45 min'
),
ultima AS (
  -- MOVIMIENTOS es el último paso de una carga completa: solo corre si contratos, stock y salidas se aplicaron
  SELECT max(started_at) AS en FROM public.erp_load_log WHERE kind = 'MOVIMIENTOS' AND status = 'OK'
)
SELECT CASE
  WHEN EXISTS (SELECT 1 FROM public.erp_robot_runs WHERE status = 'PENDING' AND requested_at < now() - interval '15 min')
    THEN 'ALERTA «Actualizar ahora» pedido hace más de 15 min y el robot no lo tomó: la PC del robot no está corriendo'
  WHEN (SELECT desde FROM horario) IS NOT NULL
   AND coalesce((SELECT en FROM ultima) AT TIME ZONE 'America/Lima', '-infinity') < (SELECT desde FROM horario) - interval '10 min'
    THEN 'ALERTA Sin carga del ERP desde las ' || to_char((SELECT desde FROM horario), 'DD/MM HH24:MI')
      || ' (última completa: ' || coalesce(to_char((SELECT en FROM ultima) AT TIME ZONE 'America/Lima', 'DD/MM HH24:MI'), 'ninguna') || ')'
  ELSE 'OK última carga ' || to_char((SELECT en FROM ultima) AT TIME ZONE 'America/Lima', 'DD/MM HH24:MI')
END AS estado;
