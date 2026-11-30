-- Carga automática «ERP derivado»: el peso unitario salía solo del Stock del día. Un producto que ya se despachó entero
-- (o que no está en 647 · 540 · ST) no viene en el Stock y su línea quedaba en 0 kg: en noviembre, 1 284 de 2 134 líneas
-- de despacho del APT (283 t en vez de ~587 t). Contratos/OT, avance, Estadía y peso de servicios contaban de menos.
-- 1. erp_peso_und(producto): peso por unidad del maestro de SKU o, si no, de las líneas de contrato del ERP (coinciden con
--    el Stock en los 740 SKU que traen los tres). Pernería solo del maestro: en el contrato algunos pernos y arandelas
--    traen el peso del ciento como si fuera de la unidad (perno 3/8" x 4": 5,6 kg).
-- 2. erp_derive_core usa ese peso cuando el Stock no lo trae (parche sobre la definición vigente, como en 20261231750000).
-- 3. Se completan las líneas ya derivadas sin peso (inventario y APT clásico) en UND · UNID · CIEN (CIEN = 100 und).
--    Solo lo derivado: las líneas del DATA traen el peso que da el ERP y no se tocan.
-- 4. El inventario se marca para recalcular; el APT clásico y el peso de servicios se actualizan en la próxima carga.
BEGIN;
SET LOCAL lock_timeout = '3min';
-- Esperar a que termine un recálculo en curso: se actualizan movimientos que él lee
SELECT pg_advisory_xact_lock(hashtext('inv_rebuild'));

CREATE INDEX IF NOT EXISTS erp_contract_lines_sku_peso_idx ON public.erp_contract_lines (cod_producto) WHERE peso_unit > 0;

CREATE OR REPLACE FUNCTION public.erp_peso_und(p_producto text)
RETURNS numeric LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT COALESCE((SELECT peso_unit FROM public.erp_sku_medidas WHERE cod_producto = p_producto AND peso_unit > 0),
                  (SELECT max(peso_unit) FROM public.erp_contract_lines WHERE cod_producto = p_producto AND peso_unit > 0
                     AND familia IS DISTINCT FROM 'PERNERIA'));
$$;
REVOKE ALL ON FUNCTION public.erp_peso_und(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.erp_peso_und(text) TO service_role;

DO $patch$
DECLARE d text := pg_get_functiondef('public.erp_derive_core(boolean,uuid,jsonb)'::regprocedure);
  viejo constant text := 'COALESCE(n.pu, p.pu, 0)';
  nuevo constant text := 'COALESCE(n.pu, p.pu, public.erp_peso_und(x.producto), 0)';
  n int;
BEGIN
  IF position(nuevo IN d) > 0 THEN RETURN; END IF;  -- ya aplicado
  n := (length(d) - length(replace(d, viejo, ''))) / length(viejo);
  IF n <> 2 THEN RAISE EXCEPTION 'erp_derive_core cambió: se esperaban 2 «%», hay %', viejo, n; END IF;
  EXECUTE replace(d, viejo, nuevo);
END $patch$;

-- Factor de la unidad del movimiento a unidades (el derivado usa CIEN para tornillería)
CREATE OR REPLACE FUNCTION pg_temp.erp_factor_und(p_unidad text) RETURNS numeric LANGUAGE sql IMMUTABLE AS
  $$ SELECT CASE upper(btrim(p_unidad)) WHEN 'CIEN' THEN 100 ELSE 1 END $$;

CREATE TEMP TABLE peso_fix ON COMMIT DROP AS
SELECT DISTINCT producto, public.erp_peso_und(producto) AS pu FROM (
  SELECT m.producto FROM public.inv_movements m JOIN public.inv_uploads u ON u.id = m.upload_id
  WHERE u.file_name LIKE 'ERP_derivado_%' AND COALESCE(NULLIF(m.peso_kg, 0), NULLIF(m.peso_unit, 0)) IS NULL
  UNION
  SELECT a.producto FROM public.apt_movements a
  WHERE a.raw->>'Comentario' LIKE 'Derivado del ERP%' AND COALESCE(NULLIF(a.peso_kg, 0), NULLIF(a.peso_unitario, 0)) IS NULL) s
WHERE producto IS NOT NULL;
DELETE FROM peso_fix WHERE pu IS NULL;

UPDATE public.inv_movements m
SET peso_unit = round(w.pu * pg_temp.erp_factor_und(m.unidad), 6), peso_kg = round(abs(m.cantidad) * w.pu * pg_temp.erp_factor_und(m.unidad), 6)
FROM public.inv_uploads u, peso_fix w
WHERE u.id = m.upload_id AND u.file_name LIKE 'ERP_derivado_%' AND w.producto = m.producto
  AND COALESCE(NULLIF(m.peso_kg, 0), NULLIF(m.peso_unit, 0)) IS NULL
  AND upper(btrim(COALESCE(m.unidad, 'UND'))) IN ('UND', 'UNID', 'CIEN');

UPDATE public.apt_movements a
SET peso_unitario = round(w.pu * pg_temp.erp_factor_und(a.unidad), 6), peso_kg = round(abs(a.cantidad) * w.pu * pg_temp.erp_factor_und(a.unidad), 6)
FROM peso_fix w
WHERE w.producto = a.producto AND a.raw->>'Comentario' LIKE 'Derivado del ERP%'
  AND COALESCE(NULLIF(a.peso_kg, 0), NULLIF(a.peso_unitario, 0)) IS NULL
  AND upper(btrim(COALESCE(a.unidad, 'UND'))) IN ('UND', 'UNID', 'CIEN');

UPDATE public.inv_state SET dirty = true WHERE id = 1;
COMMIT;
NOTIFY pgrst, 'reload schema';
