-- Panel de actualización: agrega movimientos_at (último «Movimientos del día» correcto, el último paso de una carga
-- completa del ERP). Con él, una solicitud del robot cortada y repetida no marca error si después hubo una carga
-- completa; y una carga que aplicó los archivos pero falló al generar los movimientos sigue marcando error.
BEGIN;
CREATE OR REPLACE FUNCTION public.data_update_status()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT public.is_active_tms_user() THEN RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501'; END IF;
  RETURN jsonb_build_object(
    'now', now(),
    'erp', jsonb_build_object(
      'stock_at', (SELECT max(coalesce(applied_at, created_at)) FROM public.erp_imports WHERE kind = 'STOCK' AND status = 'ACTIVA'),
      'contratos_at', (SELECT max(coalesce(applied_at, created_at)) FROM public.erp_imports WHERE kind = 'CONTRATOS' AND status = 'ACTIVA'),
      'movimientos_at', (SELECT max(finished_at) FROM public.erp_load_log WHERE kind = 'MOVIMIENTOS' AND status = 'OK'),
      'loading_since', (SELECT min(c.created_at) FROM public.erp_imports c WHERE c.status = 'CARGANDO' AND c.created_at > now() - interval '1 day'
                          AND NOT EXISTS (SELECT 1 FROM public.erp_imports a WHERE a.kind = c.kind AND a.status = 'ACTIVA' AND a.created_at > c.created_at)),
      'request', (SELECT jsonb_build_object('status', status, 'requested_at', requested_at, 'started_at', started_at, 'finished_at', finished_at, 'message', message)
                    FROM public.erp_robot_runs ORDER BY id DESC LIMIT 1),
      'can_request', public.apt_can_load()));
END $function$;
COMMIT;
