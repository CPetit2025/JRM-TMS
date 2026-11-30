-- Corrección de 20261231770000: al completar el peso de las líneas derivadas del ERP en el APT clásico se actualizó
-- peso_kg pero no la fila original (raw). La conciliación del APT clásico (CAJA C16) compara el peso de la hoja original
-- (raw.PesoTotalProduccido) con el del modelo y marcaba REVISAR. Se escribe en raw el mismo peso unitario y total que el
-- archivo derivado habría traído (total con el signo de la cantidad, como el resto del archivo).
BEGIN;
SET LOCAL lock_timeout = '3min';
UPDATE public.apt_movements a
SET raw = a.raw || jsonb_build_object('PesoUnitario', a.peso_unitario,
  'PesoTotalProduccido', CASE WHEN COALESCE(public.apt_num(a.raw -> 'Cantidad'), 0) < 0 THEN -a.peso_kg ELSE a.peso_kg END)
WHERE a.raw->>'Comentario' LIKE 'Derivado del ERP%' AND a.peso_kg > 0
  AND COALESCE(abs(public.apt_num(a.raw -> 'PesoTotalProduccido')), 0) = 0;
-- El APT clásico se recalcula con la próxima carga; la conciliación lee raw directamente
COMMIT;
