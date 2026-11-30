-- CAJA C252 — Carga del ERP: aplicar el Actualizable o el Stock y derivar los movimientos esperan hasta 30 s por un
-- bloqueo (no los 8 s de la API). Solo lee; termina en error para forzar ROLLBACK.
BEGIN;
DO $test$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace
  WHERE s.nspname = 'public' AND p.proname IN ('erp_upload_apply_core', 'erp_derive_core') AND 'lock_timeout=30s' = ANY (p.proconfig);
  IF n = 2 THEN RAISE EXCEPTION 'CAJA C252 PASS (1/1) carga ERP espera bloqueos hasta 30 s';
  ELSE RAISE EXCEPTION 'CAJA C252 FAIL (0/1): % de 2 funciones con lock_timeout 30 s', n; END IF;
END $test$;
ROLLBACK;
