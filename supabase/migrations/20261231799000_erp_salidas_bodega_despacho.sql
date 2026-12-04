-- Salidas de bodega del ERP (04-12-2026): ST Ventas es la única salida comercial. El reporte de salidas del ERP
-- (despacho.usp_Rpt_SalidasBodegaListado, hoja «Salida ST») se carga como un tercer archivo del ERP y fija la bodega de
-- cada despacho derivado (guía + producto + lote). Antes la bodega se deducía por la baja de stock entre dos fotos y,
-- como el lote pasa de 647 a ST y sale el mismo día, quedaba en 647. Con el despacho en ST, la derivación ya genera
-- el traspaso 647/540 → ST con lo que bajó en la bodega de origen.
-- Las funciones vivas se parchan desde su definición en producción (no coincide con el repo).
BEGIN;
SET LOCAL lock_timeout = '60s';

CREATE TABLE IF NOT EXISTS public.erp_salida_lines (
  import_id uuid NOT NULL REFERENCES public.erp_imports(id) ON DELETE CASCADE,
  linea integer NOT NULL,
  guia text NOT NULL,
  guia_key text NOT NULL,
  fecha date,
  bodega text NOT NULL,
  cod_producto text NOT NULL,
  lote text,
  cantidad numeric,
  peso_unitario numeric,
  PRIMARY KEY (import_id, linea));
CREATE INDEX IF NOT EXISTS erp_salida_lines_guia ON public.erp_salida_lines (guia_key, cod_producto);
ALTER TABLE public.erp_salida_lines ENABLE ROW LEVEL SECURITY;  -- solo por funciones del servidor
REVOKE ALL ON public.erp_salida_lines FROM anon, authenticated;
DROP POLICY IF EXISTS security_active_account ON public.erp_salida_lines;
CREATE POLICY security_active_account ON public.erp_salida_lines AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.is_active_tms_user())) WITH CHECK ((SELECT public.is_active_tms_user()));

ALTER TABLE public.erp_imports DROP CONSTRAINT erp_imports_kind_check;
ALTER TABLE public.erp_imports ADD CONSTRAINT erp_imports_kind_check CHECK (kind = ANY (ARRAY['CONTRATOS', 'STOCK', 'SALIDAS']));
ALTER TABLE public.erp_load_log DROP CONSTRAINT erp_load_log_kind_check;
ALTER TABLE public.erp_load_log ADD CONSTRAINT erp_load_log_kind_check CHECK (kind = ANY (ARRAY['CONTRATOS', 'STOCK', 'SALIDAS', 'MOVIMIENTOS', 'LECTURA']));

CREATE FUNCTION pg_temp.jrm_patch(p_fn regprocedure, p_from text, p_to text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE def text := pg_get_functiondef(p_fn);
BEGIN
  IF position(p_from IN def) = 0 THEN RAISE EXCEPTION '% cambió en producción: revisar esta migración (%)', p_fn, left(p_from, 80); END IF;
  EXECUTE replace(def, p_from, p_to);
END $$;

SELECT pg_temp.jrm_patch('public.erp_upload_begin(text,text,timestamptz,integer)'::regprocedure,
  'IF p_kind NOT IN (''CONTRATOS'', ''STOCK'') THEN', 'IF p_kind NOT IN (''CONTRATOS'', ''STOCK'', ''SALIDAS'') THEN');

SELECT pg_temp.jrm_patch('public.erp_upload_rows(uuid,jsonb)'::regprocedure,
  '  ELSE
    INSERT INTO public.erp_stock_lots',
  '  ELSIF v_kind = ''SALIDAS'' THEN
    INSERT INTO public.erp_salida_lines (import_id, linea, guia, guia_key, fecha, bodega, cod_producto, lote, cantidad, peso_unitario)
    SELECT p_upload_id, (r->>''linea'')::integer, upper(btrim(r->>''guia'')), public.apt_guia_key(r->>''guia''), NULLIF(r->>''fecha'', '''')::date,
      btrim(r->>''bodega''), btrim(r->>''cod_producto''), NULLIF(btrim(r->>''lote''), ''''), NULLIF(r->>''cantidad'', '''')::numeric,
      NULLIF(r->>''peso_unitario'', '''')::numeric
    FROM jsonb_array_elements(p_rows) r
    WHERE NULLIF(r->>''linea'', '''') IS NOT NULL AND NULLIF(btrim(r->>''guia''), '''') IS NOT NULL
      AND NULLIF(btrim(r->>''bodega''), '''') IS NOT NULL AND NULLIF(btrim(r->>''cod_producto''), '''') IS NOT NULL
    ON CONFLICT DO NOTHING;
    SELECT count(*) INTO v_n FROM public.erp_salida_lines WHERE import_id = p_upload_id;
  ELSE
    INSERT INTO public.erp_stock_lots');

-- Aplicar: la foto anterior de Salidas queda como historial; resumen propio
SELECT pg_temp.jrm_patch('public.erp_upload_apply_core(uuid)'::regprocedure,
  '  DELETE FROM public.erp_stock_lots WHERE import_id IN (SELECT id FROM public.erp_imports WHERE kind = v.kind AND status = ''ACTIVA'');',
  '  DELETE FROM public.erp_stock_lots WHERE import_id IN (SELECT id FROM public.erp_imports WHERE kind = v.kind AND status = ''ACTIVA'');
  DELETE FROM public.erp_salida_lines WHERE import_id IN (SELECT id FROM public.erp_imports WHERE kind = v.kind AND status = ''ACTIVA'');');
SELECT pg_temp.jrm_patch('public.erp_upload_apply_core(uuid)'::regprocedure,
  '  ELSE
    SELECT jsonb_build_object(''lotes'', count(*)',
  '  ELSIF v.kind = ''SALIDAS'' THEN
    SELECT jsonb_build_object(''lineas'', count(*), ''guias'', count(DISTINCT guia_key), ''bodegas'', jsonb_agg(DISTINCT bodega),
      ''desde'', min(fecha), ''hasta'', max(fecha))
    INTO v_summary FROM public.erp_salida_lines WHERE import_id = v.id;
  ELSE
    SELECT jsonb_build_object(''lotes'', count(*)');

-- Derivación: la bodega de origen se sigue deduciendo como antes (donde bajó el lote) y con ella se cuadra el stock;
-- si el reporte de Salidas dice que la guía salió de otra bodega (ST Ventas), el despacho se registra allí y se agrega
-- el traspaso origen → ST de esa cantidad. Sin Salidas para la guía, todo queda como antes.
SELECT pg_temp.jrm_patch('public.erp_derive_core(boolean,uuid,jsonb)'::regprocedure,
  '    CASE WHEN ''647-04 ALM PT'' = ANY (v_bodegas) THEN ''647-04 ALM PT'' ELSE v_bodegas[1] END)
  WHERE true;
',
  '    CASE WHEN ''647-04 ALM PT'' = ANY (v_bodegas) THEN ''647-04 ALM PT'' ELSE v_bodegas[1] END)
  WHERE true;
  ALTER TABLE d_g ADD COLUMN destino text;
  UPDATE d_g SET destino = (SELECT public.erp_bodega(s.bodega) FROM public.erp_salida_lines s
      JOIN public.erp_imports i ON i.id = s.import_id AND i.status = ''ACTIVA''
      WHERE s.guia_key = d_g.guia_key AND s.cod_producto = d_g.producto AND public.erp_bodega(s.bodega) = ANY (apt)
      ORDER BY (COALESCE(public.inv_lote(s.lote), '''') = d_g.lote) DESC LIMIT 1)
  WHERE true;
');
SELECT pg_temp.jrm_patch('public.erp_derive_core(boolean,uuid,jsonb)'::regprocedure,
  '  SELECT ''DESPACHO'', ''DESPACHO VENTAS'', bodega, guia, fecha, producto, lote, -(cant_und / factor), documento, tipo_documento, ruc, cliente FROM d_g;',
  '  -- Un número por fila, calculado una vez para las dos mitades del traspaso (el CTE se materializa)
  WITH t AS MATERIALIZED (SELECT *, ''ERP-T-'' || v_tag || ''-G'' || row_number() OVER (ORDER BY guia, producto, lote, documento, cant_und, fecha) AS tnum
    FROM d_g WHERE destino IS NOT NULL AND destino <> bodega)
  SELECT ''TRASPASO_S'', ''TRASPASO DE ALMACEN APT'', bodega, tnum, fecha, producto, lote, -(cant_und / factor), NULLIF(lote, ''''), NULL, NULL, NULL FROM t
  UNION ALL
  SELECT ''TRASPASO_E'', ''TRASPASO DE ALMACEN APT'', destino, tnum, fecha, producto, lote, cant_und / factor, NULLIF(lote, ''''), NULL, NULL, NULL FROM t
  UNION ALL
  SELECT ''DESPACHO'', ''DESPACHO VENTAS'', COALESCE(destino, bodega), guia, fecha, producto, lote, -(cant_und / factor), documento, tipo_documento, ruc, cliente FROM d_g;');

COMMIT;
