BEGIN;
DO $$
-- Firma actual (con odómetros de cierre) o la original
DECLARE fn regprocedure := coalesce(to_regprocedure('public.manual_close_dispatch_operations(uuid,text,numeric,numeric)'), to_regprocedure('public.manual_close_dispatch_operations(uuid,text)'));
BEGIN
 IF fn IS NULL THEN
  RAISE EXCEPTION 'CAJA C161 FAIL: falta cierre operativo manual'; END IF;
 IF has_function_privilege('anon',fn::text,'EXECUTE')
  OR NOT has_function_privilege('authenticated',fn::text,'EXECUTE')
  OR has_function_privilege('authenticated','public.dispatch_release_own_unit_core(uuid)','EXECUTE')
  OR has_function_privilege('authenticated','public.dispatch_daily_clock_guard()','EXECUTE') THEN
  RAISE EXCEPTION 'CAJA C161 FAIL: permisos de cierre incorrectos'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid=fn
   AND prosecdef AND proconfig @> ARRAY['search_path=public, pg_temp']) THEN
  RAISE EXCEPTION 'CAJA C161 FAIL: cierre manual sin configuración segura'; END IF;
 RAISE EXCEPTION 'CAJA C161 PASS: cierre operativo manual instalado y funciones internas protegidas';
END $$;
ROLLBACK;
