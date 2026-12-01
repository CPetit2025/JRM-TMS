-- Reporte de toneladas: cada contrato informa cuántas líneas de recepción tuvo (rec_lineas), para que el filtro «Recepción»
-- conserve las OT cuya recepción no tiene peso en el ERP (rec_kg = 0). Parche puntual sobre la definición vigente.
BEGIN;
DO $mig$
DECLARE d text := pg_get_functiondef('public.inv_reporte_tn(date, date, text)'::regprocedure);
  a1 constant text := 'count(*) FILTER (WHERE cat IS NOT NULL AND kg = 0) AS sin_peso,';
  a2 constant text := '''guias'', po.guias,';
BEGIN
  IF position('rec_lineas' IN d) > 0 THEN RETURN; END IF;
  IF position(a1 IN d) = 0 OR position(a2 IN d) = 0 THEN RAISE EXCEPTION 'inv_reporte_tn cambió: no se encontró el punto a parchar'; END IF;
  d := replace(d, a1, a1 || ' count(*) FILTER (WHERE cat IN (''prod'', ''tras'', ''dev'', ''otros'')) AS rec_lineas,');
  d := replace(d, a2, a2 || ' ''rec_lineas'', po.rec_lineas,');
  EXECUTE d;
END $mig$;
COMMIT;
NOTIFY pgrst, 'reload schema';
