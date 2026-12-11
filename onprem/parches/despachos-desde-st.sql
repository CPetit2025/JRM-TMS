-- On-prem (solo base local, nunca la nube). Regla de negocio: todo DESPACHO VENTAS sale de ST-VENTAS-IMD.
-- Desde la derivación del ERP (22-oct-2026) los despachos tomaban la bodega donde bajó el lote: como el lote pasa de
-- 647/540 a ST y se despacha el mismo día, quedaban en 647. Producción lo corrigió el 04-12 (#714) con el reporte de
-- Salidas del ERP, pero solo hacia adelante y solo cuando la guía viene en Salidas.
-- 1. Derivación: si la guía no viene en Salidas, el despacho sale igual de ST (con su traspaso 647/540 → ST).
-- 2. Historial: cada DESPACHO VENTAS derivado que quedó en 647/540 pasa a ST y se agrega su traspaso del mismo día
--    (inventario y APT clásico). El stock final por bodega no cambia. Idempotente.
-- Ejecutar con onprem\parches\aplicar-parches.ps1 (también después de cada copiar-produccion.ps1).
BEGIN;
SET LOCAL lock_timeout = '60s';

-- 1. Derivación hacia adelante
DO $$
DECLARE d text; n text;
BEGIN
  d := pg_get_functiondef('public.erp_derive_core(boolean,uuid,jsonb)'::regprocedure);
  IF position('onprem: despacho sin Salidas' IN d) > 0 THEN RETURN; END IF;
  n := replace(d, E'  CREATE TEMP TABLE d_desp ON COMMIT DROP AS',
    E'  -- onprem: despacho sin Salidas del ERP: igual sale de ST (única salida comercial), con traspaso desde su bodega\n'
    || E'  UPDATE d_g SET destino = ''ST-VENTAS-IMD'' WHERE destino IS NULL AND bodega IS DISTINCT FROM ''ST-VENTAS-IMD'';\n\n'
    || E'  CREATE TEMP TABLE d_desp ON COMMIT DROP AS');
  IF n = d THEN RAISE EXCEPTION 'erp_derive_core cambió: no se encontró dónde aplicar el parche'; END IF;
  EXECUTE n;
END $$;

-- 2a. Inventario
WITH d AS (
  SELECT m.*, row_number() OVER (PARTITION BY m.upload_id ORDER BY m.id) AS rn
  FROM public.inv_movements m
  WHERE m.active AND m.tipodocto = 'DESPACHO VENTAS' AND m.bodega IN ('647-04 ALM PT', '540-04 APT LB')
    AND m.comentario LIKE 'Derivado del ERP%'),
mx AS (SELECT upload_id, max(linea) AS mx FROM public.inv_movements WHERE upload_id IN (SELECT upload_id FROM d) GROUP BY 1),
ins AS (
  INSERT INTO public.inv_movements (upload_id, side, active, linea, tipodocto, clase, bodega, numero, fecha, producto, glosa,
    cantidad, unidad, num_rel, lote_raw, lote, ot, comentario, peso_unit, peso_kg)
  SELECT d.upload_id, 'S', true, mx.mx + d.rn * 2 - 1, 'TRASPASO DE ALMACEN APT', 'TRASPASO', d.bodega, 'ERP-T-STFIX-' || d.id, d.fecha,
    d.producto, d.glosa, d.cantidad, d.unidad, d.lote, d.lote_raw, d.lote, d.ot, d.comentario || ' · traspaso a ST (corrección on-prem)',
    d.peso_unit, d.peso_kg
  FROM d JOIN mx USING (upload_id)
  UNION ALL
  SELECT d.upload_id, 'E', true, mx.mx + d.rn * 2, 'TRASPASO DE ALMACEN APT', 'TRASPASO', 'ST-VENTAS-IMD', 'ERP-T-STFIX-' || d.id, d.fecha,
    d.producto, d.glosa, -d.cantidad, d.unidad, d.lote, d.lote_raw, d.lote, d.ot, d.comentario || ' · traspaso a ST (corrección on-prem)',
    d.peso_unit, d.peso_kg
  FROM d JOIN mx USING (upload_id)
  RETURNING 1)
UPDATE public.inv_movements m SET bodega = 'ST-VENTAS-IMD', comentario = m.comentario || ' · bodega ST (corrección on-prem)'
FROM d WHERE m.id = d.id AND (SELECT count(*) FROM ins) >= 0;

-- 2b. APT clásico (modelos de estadía y flujo)
WITH d AS (
  SELECT a.*, row_number() OVER (PARTITION BY a.upload_id ORDER BY a.id) AS rn
  FROM public.apt_movements a
  WHERE a.active AND a.kind = 'SALIDA' AND a.tipodocto = 'DESPACHO VENTAS' AND a.bodega IN ('647-04 ALM PT', '540-04 APT LB')
    AND a.raw->>'Comentario' LIKE 'Derivado del ERP%'),
mx AS (SELECT upload_id, kind, max(row_no) AS mx FROM public.apt_movements
       WHERE upload_id IN (SELECT upload_id FROM d) AND kind IN ('TRASPASO_SAL', 'TRASPASO_ENT') GROUP BY 1, 2),
t AS (
  SELECT d.*, k.kind AS tkind, k.bodega AS tbodega, k.almacen AS talmacen, k.signo,
    COALESCE((SELECT mx FROM mx WHERE mx.upload_id = d.upload_id AND mx.kind = k.kind), 100000) + d.rn AS trow
  FROM d CROSS JOIN LATERAL (VALUES ('TRASPASO_SAL', d.bodega, d.almacen, -1), ('TRASPASO_ENT', 'ST-VENTAS-IMD', 'ST', 1))
    AS k(kind, bodega, almacen, signo)),
ins AS (
  INSERT INTO public.apt_movements (upload_id, kind, row_no, raw, active, valid, invalid_reason, fecha, documento, tipodocto, bodega,
    numrel, lote_origen, lote, lote_derivado, docrel, cliente, ruc, producto, glosa, familia, ipt, cantidad, unidad, peso_unitario,
    peso_kg, fecha_entrega, almacen, contrato)
  SELECT upload_id, tkind, trow,
    (raw - 'DocRel' - 'CodLegal' - 'RazonSocial') || jsonb_build_object('TIPODOCTO', 'TRASPASO DE ALMACEN APT', 'Numero', 'ERP-T-STFIX-' || id,
      'BODEGA', tbodega, 'NumRel', lote, 'Cantidad', signo * cantidad, 'Comentario', (raw->>'Comentario') || ' · traspaso a ST (corrección on-prem)'),
    true, valid, invalid_reason, fecha, 'ERP-T-STFIX-' || id, 'TRASPASO DE ALMACEN APT', tbodega,
    lote, lote_origen, lote, lote_derivado, NULL, NULL, NULL, producto, glosa, familia, ipt, cantidad, unidad, peso_unitario,
    peso_kg, NULL, talmacen, contrato
  FROM t
  RETURNING 1)
UPDATE public.apt_movements a SET bodega = 'ST-VENTAS-IMD', almacen = 'ST',
  raw = a.raw || jsonb_build_object('BODEGA', 'ST-VENTAS-IMD', 'Comentario', (a.raw->>'Comentario') || ' · bodega ST (corrección on-prem)')
FROM d WHERE a.id = d.id AND (SELECT count(*) FROM ins) >= 0;

-- Recalcular: inventario (cron inventario-recalculo) y modelos APT (cron apt-modelo-*)
UPDATE public.inv_state SET dirty = true WHERE id = 1
  AND EXISTS (SELECT 1 FROM public.inv_movements WHERE active AND numero LIKE 'ERP-T-STFIX-%');
UPDATE public.apt_state SET rebuilt_at = NULL WHERE id = 1;
UPDATE public.apt_flow_state SET rebuilt_at = NULL WHERE id = 1;
COMMIT;
