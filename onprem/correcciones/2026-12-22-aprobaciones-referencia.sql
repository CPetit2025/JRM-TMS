-- Corrección de datos autorizada por el usuario el 22-dic-2026 (se aplica una sola vez; volver a correrla falla sin cambiar nada).
-- 7 traslados: repone el importe aprobado que quedó en 0 (el del historial de aprobación; RT-000683, su costo, confirmado).
-- 3 recojos: copia la OC de purchase_order a reference_type/reference_number.
-- Copia previa: onprem_datos.correccion_20261222_aprobaciones. No cambia estados ni valida entregas; sin disparadores para no emitir avisos.
BEGIN;
CREATE TEMP TABLE fix(n text PRIMARY KEY, imp numeric, oc text) ON COMMIT DROP;
INSERT INTO fix VALUES ('RT-000683',528,NULL),('RT-001573',264,NULL),('RT-002002',396,NULL),('RT-002251',520,NULL),('RT-003421',484,NULL),
  ('RT-003650',484,NULL),('RT-004101',352,NULL),('RT-000021',NULL,'57687'),('RT-000022',NULL,'65770'),('RT-000024',NULL,'65753');
CREATE TABLE onprem_datos.correccion_20261222_aprobaciones AS
  SELECT t.id, t.request_number, t.status, t.operational_approved_pen, t.reference_type, t.reference_number, t.purchase_order, t.updated_at, now() copiado_at
  FROM public.transport_requests t JOIN fix f ON f.n = t.request_number;
REVOKE ALL ON onprem_datos.correccion_20261222_aprobaciones FROM PUBLIC, anon, authenticated;
SET LOCAL session_replication_role = replica;
DO $$ DECLARE a int; b int; BEGIN
  UPDATE public.transport_requests t SET operational_approved_pen = f.imp FROM fix f
   WHERE t.request_number = f.n AND f.imp IS NOT NULL AND t.operational_approved_pen = 0 AND t.service_cost = f.imp AND t.approved_at IS NOT NULL;
  GET DIAGNOSTICS a = ROW_COUNT;
  UPDATE public.transport_requests t SET reference_type = 'OC', reference_number = f.oc FROM fix f
   WHERE t.request_number = f.n AND f.oc IS NOT NULL AND t.reference_number IS NULL AND t.purchase_order = 'OC-' || f.oc;
  GET DIAGNOSTICS b = ROW_COUNT;
  IF a <> 7 OR b <> 3 THEN RAISE EXCEPTION 'Se esperaban 7 y 3 cambios y salieron % y %: no se guarda nada', a, b; END IF;
END $$;
SET LOCAL session_replication_role = origin;
COMMIT;
