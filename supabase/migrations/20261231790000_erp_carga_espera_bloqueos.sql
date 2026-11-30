-- Carga del ERP: las llamadas por la API heredan lock_timeout = 8 s (rol authenticator). Si al aplicar el Actualizable o
-- el Stock otra transacción tiene tomadas las tablas (un despliegue con pruebas SQL, un recálculo pesado), la carga
-- falla con «canceling statement due to lock timeout» y queda sin terminar hasta la siguiente hora programada
-- (27/11 17:43, 28/11 13:03 y 30/11 10:07, las tres durante un despliegue). Las funciones de la carga esperan hasta
-- 30 s por un bloqueo; el navegador reintenta si aun así falla. No cambia la lógica de las funciones.
BEGIN;
DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.proname IN ('erp_upload_apply_core', 'erp_derive_core', 'erp_contratos_alta_automatica_core', 'erp_contratos_pesos_core')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET lock_timeout = %L', f, '30s');
  END LOOP;
END $$;
COMMIT;
