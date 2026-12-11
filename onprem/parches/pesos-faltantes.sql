-- Pesos faltantes (on-prem). Idempotente; se vuelve a aplicar tras cada copia (va después de despachos-desde-st).
-- Las líneas del ERP en unidades (UND · UNID · CIEN) que llegan sin peso no suman toneladas: en el APT, 21 % de las
-- líneas desde noviembre (casi todo pernería y cobertura). Se completa el peso por unidad con la mejor fuente:
--   1. MANUAL    : peso registrado en la pantalla «Pesos de productos» (onprem_datos.peso_producto; sobrevive a la copia).
--   2. MAESTRO   : erp_peso_und() (catálogo de SKU o contrato; ya lo usa la derivación del ERP).
--   3. HISTORIAL : mediana del peso por unidad que el ERP dio a ese producto en otras líneas.
--   4. ESTIMADO  : pernería de acero calculada desde la descripción (diámetro × largo; ±15 % frente a pesos conocidos).
-- Cada línea completada queda en onprem_datos.peso_completado con su origen y lo que se escribió: si luego hay una fuente
-- mejor (p. ej. se registra el peso manual) se recalcula; si el ERP cambia el peso o la cantidad de la línea, deja de
-- estar «completada» y manda el ERP. Las líneas que la derivación del ERP ya llenó con el maestro no se registran aquí:
-- conservan ese peso aunque luego se registre uno manual (la próxima derivación usa el maestro del ERP).
-- pg_cron «pesos-completar» cada 10 min completa lo que traigan las cargas nuevas de los robots.
BEGIN;

CREATE SCHEMA IF NOT EXISTS onprem_datos;
REVOKE ALL ON SCHEMA onprem_datos FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS onprem_datos.peso_producto (
  cod_producto   text PRIMARY KEY,
  peso_unit      numeric(20,6) NOT NULL CHECK (peso_unit > 0 AND peso_unit < 100000),
  nota           text,
  registrado_por uuid,
  registrado_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS onprem_datos.peso_completado (
  tabla     text   NOT NULL CHECK (tabla IN ('inv', 'apt')),
  id        bigint NOT NULL,
  producto  text   NOT NULL,
  origen    text   NOT NULL CHECK (origen IN ('MANUAL', 'MAESTRO', 'HISTORIAL', 'ESTIMADO')),
  peso_unit numeric(20,6) NOT NULL,             -- por unidad (sin el factor CIEN)
  PRIMARY KEY (tabla, id)
);
ALTER TABLE onprem_datos.peso_completado ADD COLUMN IF NOT EXISTS glosa text;
CREATE INDEX IF NOT EXISTS peso_completado_producto_idx ON onprem_datos.peso_completado (producto);
-- Productos sin ninguna fuente: no se vuelven a evaluar en cada corrida (sí al registrar su peso o una vez al día).
CREATE TABLE IF NOT EXISTS onprem_datos.peso_sin_fuente (producto text PRIMARY KEY, revisado_at timestamptz NOT NULL DEFAULT now());

-- Tras una copia de producción el esquema public es nuevo (la marca no existe): los ids registrados ya no son líneas
-- que hayamos completado. Se olvidan y la próxima corrida completa de nuevo lo que siga sin peso.
DO $marca$
BEGIN
  IF to_regclass('public.onprem_pesos_marca') IS NULL THEN
    TRUNCATE onprem_datos.peso_completado, onprem_datos.peso_sin_fuente;
    CREATE TABLE public.onprem_pesos_marca (creada_at timestamptz NOT NULL DEFAULT now());
    INSERT INTO public.onprem_pesos_marca DEFAULT VALUES;
  END IF;
END $marca$;
REVOKE ALL ON TABLE public.onprem_pesos_marca FROM PUBLIC, anon, authenticated;

-- Pulgadas o mm de un texto «1/2», «3 3/4», «1», «85MM» → mm
CREATE OR REPLACE FUNCTION onprem_datos.medida_mm(p text) RETURNS numeric LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE m text[];
BEGIN
  p := btrim(p);
  m := regexp_match(p, '^(\d+(?:[.,]\d+)?)\s*MM$');
  IF m IS NOT NULL THEN RETURN replace(m[1], ',', '.')::numeric; END IF;
  m := regexp_match(p, '^(\d+)\s+(\d+)/(\d+)"?$');
  IF m IS NOT NULL THEN RETURN (m[1]::numeric + m[2]::numeric / NULLIF(m[3]::numeric, 0)) * 25.4; END IF;
  m := regexp_match(p, '^(\d+)/(\d+)"?$');
  IF m IS NOT NULL THEN RETURN m[1]::numeric / NULLIF(m[2]::numeric, 0) * 25.4; END IF;
  m := regexp_match(p, '^(\d+(?:[.,]\d+)?)"?$');
  IF m IS NOT NULL THEN RETURN replace(m[1], ',', '.')::numeric * 25.4; END IF;
  RETURN NULL;
EXCEPTION WHEN others THEN RETURN NULL;
END $$;

-- Peso estimado (kg por unidad) de pernería de acero desde la descripción, con 7 850 kg/m³. Calibrado con los pernos
-- de peso conocido (±15 %). NULL si la descripción no trae medidas legibles (nunca falla: un texto raro da NULL).
--   Perno/varilla: π(d/2)² × (largo + cabeza 0,7 d) × 0,92 (rosca) + tuerca 1,0 d³ + arandela 0,6 d³; expansor × 1,35.
--   Conector tubular «Ø d DE t MM X L»: tubo de pared t (un conector sin esa forma no se estima).
--   Tuerca sola: 1,0 d³.   Arandela sola: 0,6 d³.
--   Autoperforante «Nº 8/10/12/14 X L»: calibre a diámetro (4,2 · 4,8 · 5,5 · 6,3 mm).
--   Varilla con largo en M · MT · CM: barra maciza (corrugada 3/8" × 9 m ≈ 5,0 kg). En otra pieza esos largos no se
--   estiman (no se confunden con pulgadas).
CREATE OR REPLACE FUNCTION onprem_datos.peso_estimado_perneria(p_glosa text) RETURNS numeric LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE g text; m text[]; d numeric; l numeric; t numeric; v numeric; cabeza numeric := 0.7; extra numeric := 0;
  num constant text := '(\d+\s+\d+/\d+|\d+/\d+|\d+(?:[.,]\d+)?)';
  largo constant text := '(\d+\s+\d+/\d+|\d+/\d+|\d+(?:[.,]\d+)?\s*MM|\d+(?:[.,]\d+)?)\s*"?(?![0-9.,/])(?!\s*(?:CM|MTS?|M)\y)';
BEGIN
  g := upper(translate(COALESCE(p_glosa, ''), '”“″Ø', '""" '));
  g := regexp_replace(g, '\s+', ' ', 'g');
  IF g ~ '^(TUERCA|ARANDELA)' AND g !~ '(PERNO|VARILLA)' THEN
    m := regexp_match(g, num || '\s*"');
    IF m IS NULL THEN m := regexp_match(g, '(?:ZINC|HEX|PLANA|PRESION|PRESIÓN)\.?\s+' || num); END IF;
    IF m IS NULL THEN m := regexp_match(g, '(\d+/\d+)'); END IF;
    d := onprem_datos.medida_mm(m[1]);
    IF d IS NULL OR d < 3 OR d > 40 THEN RETURN NULL; END IF;
    RETURN round((CASE WHEN g ~ '^TUERCA' THEN 1.0 ELSE 0.6 END) * d ^ 3 * 7.85e-6, 4);
  END IF;
  IF g !~ '(PERNO|VARILLA|ESPARRAGO|ESPÁRRAGO|CONECTOR|ANCLAJE|TORNILLO|AUTOPERFORANTE|AUTORROSCANTE)' THEN RETURN NULL; END IF;
  -- Varilla (corrugada o roscada) con largo en metros o cm: barra maciza (0,92 si es roscada)
  IF g ~ 'VARILLA' THEN
    m := regexp_match(g, num || '\s*"?\s*X\s*(\d+(?:[.,]\d+)?)\s*(MTS?|M|CM)\y');
    IF m IS NOT NULL THEN
      d := onprem_datos.medida_mm(m[1]);
      l := replace(m[2], ',', '.')::numeric * CASE WHEN m[3] = 'CM' THEN 10 ELSE 1000 END;
      IF d IS NULL OR d < 3 OR d > 40 OR l < 5 OR l > 12500 THEN RETURN NULL; END IF;
      IF g ~ 'TUERCA' THEN extra := extra + 1.0 * d ^ 3; END IF;
      IF g ~ 'ARANDELA|C/ ?ARAN' THEN extra := extra + 0.6 * d ^ 3; END IF;
      RETURN round((pi()::numeric * (d / 2) ^ 2 * l * (CASE WHEN g ~ 'ROSCA' THEN 0.92 ELSE 1 END) + extra) * 7.85e-6, 4);
    END IF;
  END IF;
  -- Calibre de autoperforante: «Nº 14», «N° 8», «NO. 10» (la N como palabra propia, no la de «PERNO 12»)
  m := regexp_match(g, '(?:^|[^A-Z])N\s*(?:º|°|O\.|\.)\s*(8|10|12|14)\y.*?X\s*' || largo);
  IF m IS NOT NULL THEN
    d := CASE m[1] WHEN '8' THEN 4.2 WHEN '10' THEN 4.8 WHEN '12' THEN 5.5 ELSE 6.3 END;
    l := onprem_datos.medida_mm(m[2]);
  ELSE
    m := regexp_match(g, num || '\s*"?\s*(?:DE\s+(\d+(?:[.,]\d+)?)\s*MM\s*)?X\s*' || largo);
    IF m IS NULL THEN RETURN NULL; END IF;
    d := onprem_datos.medida_mm(m[1]); l := onprem_datos.medida_mm(m[3]);
    t := replace(m[2], ',', '.')::numeric;
    -- «Ø3.5 X 30MM»: diámetro sin comillas ni fracción y largo en mm ⇒ el diámetro también está en mm
    IF m[1] ~ '^\d+([.,]\d+)?$' AND m[3] ~ 'MM' THEN d := replace(m[1], ',', '.')::numeric; END IF;
  END IF;
  IF d IS NULL OR l IS NULL OR d < 3 OR d > 40 OR l < 5 OR l > 1500 THEN RETURN NULL; END IF;
  IF t IS NOT NULL AND t > 0 AND t < d / 2 THEN                       -- tubo (conector)
    RETURN round(pi()::numeric * (d - t) * t * l * 7.85e-6, 4);
  END IF;
  IF g ~ 'CONECTOR' AND g !~ '(PERNO|VARILLA|TORNILLO)' THEN RETURN NULL; END IF;
  IF g ~ '(VARILLA|ESPARRAGO|ESPÁRRAGO)' THEN cabeza := 0; END IF;
  IF g ~ 'TUERCA' THEN extra := extra + 1.0 * d ^ 3; END IF;
  IF g ~ 'ARANDELA|C/ ?ARAN' THEN extra := extra + 0.6 * d ^ 3; END IF;
  v := pi()::numeric * (d / 2) ^ 2 * (l + cabeza * d) * 0.92 + extra;
  IF g ~ 'EXPANSOR' THEN v := v * 1.35; END IF;
  RETURN round(v * 7.85e-6, 4);
EXCEPTION WHEN others THEN RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION onprem_datos.factor_und(p_unidad text) RETURNS numeric LANGUAGE sql IMMUTABLE AS
  $$ SELECT CASE upper(btrim(COALESCE(p_unidad, 'UND'))) WHEN 'CIEN' THEN 100 ELSE 1 END $$;

-- Mejor peso por unidad disponible para un producto (y su origen).
CREATE OR REPLACE FUNCTION public.peso_und_respaldo(p_producto text, p_glosa text, OUT peso numeric, OUT origen text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  SELECT peso_unit INTO peso FROM onprem_datos.peso_producto WHERE cod_producto = p_producto;
  IF peso > 0 THEN origen := 'MANUAL'; RETURN; END IF;
  peso := public.erp_peso_und(p_producto);
  IF peso > 0 THEN origen := 'MAESTRO'; RETURN; END IF;
  SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY m.peso_kg / (abs(m.cantidad) * onprem_datos.factor_und(m.unidad)))
    INTO peso
  FROM public.inv_movements m
  WHERE m.active AND m.producto = p_producto AND m.peso_kg > 0 AND m.cantidad <> 0
    AND upper(btrim(COALESCE(m.unidad, 'UND'))) IN ('UND', 'UNID', 'CIEN')
    AND NOT EXISTS (SELECT 1 FROM onprem_datos.peso_completado c WHERE c.tabla = 'inv' AND c.id = m.id);
  IF peso > 0 THEN peso := round(peso::numeric, 6); origen := 'HISTORIAL'; RETURN; END IF;
  peso := onprem_datos.peso_estimado_perneria(p_glosa);
  IF peso > 0 THEN origen := 'ESTIMADO'; RETURN; END IF;
  peso := NULL; origen := NULL;
END $$;
REVOKE ALL ON FUNCTION public.peso_und_respaldo(text, text) FROM PUBLIC, anon, authenticated;

-- Completa (o corrige) el peso de las líneas sin peso. p_producto: solo ese producto (al registrar su peso).
-- Cerrojos: el del inventario se espera; los del APT se toman solo si están libres (si un recálculo APT está en curso,
-- las líneas del APT clásico quedan para la próxima corrida). Así no hay espera cruzada con los recálculos.
CREATE OR REPLACE FUNCTION public.pesos_completar(p_producto text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n_inv int := 0; n_apt int := 0; n_fix int := 0; n_limpias int := 0; n_quitadas int := 0; k int;
  con_apt boolean; origenes jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('inv_rebuild'));
  con_apt := pg_try_advisory_xact_lock(hashtext('apt_rebuild')) AND pg_try_advisory_xact_lock(hashtext('apt_flow_rebuild'));

  -- Líneas que ya no tienen lo que escribimos (el ERP cambió peso o cantidad, la fila se reemplazó o se desactivó)
  WITH x AS (
    DELETE FROM onprem_datos.peso_completado c
    WHERE (p_producto IS NULL OR c.producto = p_producto) AND (
      (c.tabla = 'inv' AND NOT EXISTS (SELECT 1 FROM public.inv_movements m WHERE m.id = c.id AND m.active
         AND m.peso_unit = round(c.peso_unit * onprem_datos.factor_und(m.unidad), 6)
         AND m.peso_kg = round(abs(m.cantidad) * c.peso_unit * onprem_datos.factor_und(m.unidad), 6)))
      OR (c.tabla = 'apt' AND NOT EXISTS (SELECT 1 FROM public.apt_movements a WHERE a.id = c.id AND a.active
         AND a.peso_unitario = round(c.peso_unit * onprem_datos.factor_und(a.unidad), 6)
         AND a.peso_kg = round(abs(a.cantidad) * c.peso_unit * onprem_datos.factor_und(a.unidad), 6))))
    RETURNING 1)
  SELECT count(*) INTO n_limpias FROM x;

  IF p_producto IS NOT NULL THEN DELETE FROM onprem_datos.peso_sin_fuente WHERE producto = p_producto; END IF;
  DELETE FROM onprem_datos.peso_sin_fuente WHERE revisado_at < now() - interval '1 day';

  -- Productos a evaluar: con líneas sin peso, o ya completados (por si cambió la mejor fuente)
  CREATE TEMP TABLE IF NOT EXISTS pf_prod (producto text PRIMARY KEY, glosa text, peso numeric, origen text) ON COMMIT DROP;
  TRUNCATE pf_prod;
  INSERT INTO pf_prod (producto, glosa)
  SELECT producto, max(glosa) FROM (
    SELECT m.producto, m.glosa FROM public.inv_movements m
    WHERE m.active AND COALESCE(NULLIF(m.peso_kg, 0), NULLIF(m.peso_unit, 0)) IS NULL
      AND upper(btrim(COALESCE(m.unidad, 'UND'))) IN ('UND', 'UNID', 'CIEN') AND m.producto IS NOT NULL
      AND (p_producto IS NULL OR m.producto = p_producto)
    UNION ALL
    SELECT a.producto, a.glosa FROM public.apt_movements a
    WHERE con_apt AND a.active AND COALESCE(NULLIF(a.peso_kg, 0), NULLIF(a.peso_unitario, 0)) IS NULL
      AND upper(btrim(COALESCE(a.unidad, 'UND'))) IN ('UND', 'UNID', 'CIEN') AND a.producto IS NOT NULL
      AND (p_producto IS NULL OR a.producto = p_producto)
    UNION ALL
    SELECT c.producto, c.glosa FROM onprem_datos.peso_completado c WHERE p_producto IS NULL OR c.producto = p_producto) s
  WHERE producto NOT IN (SELECT producto FROM onprem_datos.peso_sin_fuente)
  GROUP BY producto;
  UPDATE pf_prod p SET (peso, origen) = (SELECT r.peso, r.origen FROM public.peso_und_respaldo(p.producto, p.glosa) r);

  -- Productos completados que se quedaron sin ninguna fuente (p. ej. se quitó su único peso, el manual):
  -- sus líneas vuelven a quedar sin peso.
  WITH u AS (
    UPDATE public.inv_movements m SET peso_unit = NULL, peso_kg = NULL
    FROM onprem_datos.peso_completado c, pf_prod p
    WHERE p.peso IS NULL AND c.producto = p.producto AND c.tabla = 'inv' AND c.id = m.id
      AND m.peso_unit = round(c.peso_unit * onprem_datos.factor_und(m.unidad), 6)
    RETURNING 1)
  SELECT count(*) INTO n_quitadas FROM u;
  IF con_apt THEN
    WITH u AS (
      UPDATE public.apt_movements a SET peso_unitario = NULL, peso_kg = 0
      FROM onprem_datos.peso_completado c, pf_prod p
      WHERE p.peso IS NULL AND c.producto = p.producto AND c.tabla = 'apt' AND c.id = a.id
        AND a.peso_unitario = round(c.peso_unit * onprem_datos.factor_und(a.unidad), 6)
      RETURNING 1)
    SELECT n_quitadas + count(*) INTO n_quitadas FROM u;
    DELETE FROM onprem_datos.peso_completado c USING pf_prod p WHERE p.peso IS NULL AND c.producto = p.producto;
  ELSE
    DELETE FROM onprem_datos.peso_completado c USING pf_prod p WHERE p.peso IS NULL AND c.producto = p.producto AND c.tabla = 'inv';
  END IF;
  INSERT INTO onprem_datos.peso_sin_fuente (producto) SELECT producto FROM pf_prod WHERE peso IS NULL
  ON CONFLICT (producto) DO UPDATE SET revisado_at = now();
  DELETE FROM pf_prod WHERE peso IS NULL;

  -- Corregir las ya completadas si cambió la mejor fuente (solo si la línea conserva lo que escribimos)
  WITH u AS (
    UPDATE public.inv_movements m SET peso_unit = round(p.peso * onprem_datos.factor_und(m.unidad), 6),
      peso_kg = round(abs(m.cantidad) * p.peso * onprem_datos.factor_und(m.unidad), 6)
    FROM onprem_datos.peso_completado c, pf_prod p
    WHERE c.tabla = 'inv' AND c.id = m.id AND p.producto = c.producto AND (c.peso_unit <> p.peso OR c.origen <> p.origen)
      AND m.active AND m.peso_unit = round(c.peso_unit * onprem_datos.factor_und(m.unidad), 6)
    RETURNING m.id)
  SELECT count(*) INTO n_fix FROM u;
  IF con_apt THEN
    WITH u AS (
      UPDATE public.apt_movements a SET peso_unitario = round(p.peso * onprem_datos.factor_und(a.unidad), 6),
        peso_kg = round(abs(a.cantidad) * p.peso * onprem_datos.factor_und(a.unidad), 6)
      FROM onprem_datos.peso_completado c, pf_prod p
      WHERE c.tabla = 'apt' AND c.id = a.id AND p.producto = c.producto AND (c.peso_unit <> p.peso OR c.origen <> p.origen)
        AND a.active AND a.peso_unitario = round(c.peso_unit * onprem_datos.factor_und(a.unidad), 6)
      RETURNING a.id)
    SELECT n_fix + count(*) INTO n_fix FROM u;
  END IF;
  UPDATE onprem_datos.peso_completado c SET peso_unit = p.peso, origen = p.origen, glosa = COALESCE(c.glosa, p.glosa)
  FROM pf_prod p WHERE p.producto = c.producto AND (c.peso_unit <> p.peso OR c.origen <> p.origen)
    AND (con_apt OR c.tabla = 'inv');

  -- Completar las líneas sin peso
  WITH u AS (
    UPDATE public.inv_movements m SET peso_unit = round(p.peso * onprem_datos.factor_und(m.unidad), 6),
      peso_kg = round(abs(m.cantidad) * p.peso * onprem_datos.factor_und(m.unidad), 6)
    FROM pf_prod p
    WHERE m.producto = p.producto AND m.active AND COALESCE(NULLIF(m.peso_kg, 0), NULLIF(m.peso_unit, 0)) IS NULL
      AND upper(btrim(COALESCE(m.unidad, 'UND'))) IN ('UND', 'UNID', 'CIEN')
    RETURNING m.id, m.producto, m.glosa, p.peso, p.origen),
  ins AS (INSERT INTO onprem_datos.peso_completado (tabla, id, producto, origen, peso_unit, glosa)
          SELECT 'inv', id, producto, origen, peso, glosa FROM u
          ON CONFLICT (tabla, id) DO UPDATE SET producto = excluded.producto, origen = excluded.origen, peso_unit = excluded.peso_unit, glosa = excluded.glosa
          RETURNING 1)
  SELECT count(*) INTO n_inv FROM ins;
  IF con_apt THEN
    WITH u AS (
      UPDATE public.apt_movements a SET peso_unitario = round(p.peso * onprem_datos.factor_und(a.unidad), 6),
        peso_kg = round(abs(a.cantidad) * p.peso * onprem_datos.factor_und(a.unidad), 6)
      FROM pf_prod p
      WHERE a.producto = p.producto AND a.active AND COALESCE(NULLIF(a.peso_kg, 0), NULLIF(a.peso_unitario, 0)) IS NULL
        AND upper(btrim(COALESCE(a.unidad, 'UND'))) IN ('UND', 'UNID', 'CIEN')
      RETURNING a.id, a.producto, a.glosa, p.peso, p.origen),
    ins AS (INSERT INTO onprem_datos.peso_completado (tabla, id, producto, origen, peso_unit, glosa)
            SELECT 'apt', id, producto, origen, peso, glosa FROM u
            ON CONFLICT (tabla, id) DO UPDATE SET producto = excluded.producto, origen = excluded.origen, peso_unit = excluded.peso_unit, glosa = excluded.glosa
            RETURNING 1)
    SELECT count(*) INTO n_apt FROM ins;
  END IF;

  IF n_inv + n_apt + n_fix + n_limpias + n_quitadas > 0 THEN
    UPDATE public.inv_state SET dirty = true WHERE id = 1;          -- recálculo del inventario (cron inventario-recalculo)
    IF con_apt THEN
      UPDATE public.apt_state SET rebuilt_at = NULL WHERE id = 1;   -- modelos APT (cron apt-modelo-*)
      UPDATE public.apt_flow_state SET rebuilt_at = NULL WHERE id = 1;
    END IF;
  END IF;
  SELECT COALESCE(jsonb_object_agg(origen, n), '{}'::jsonb) INTO origenes
  FROM (SELECT origen, count(*) n FROM onprem_datos.peso_completado WHERE p_producto IS NULL OR producto = p_producto GROUP BY origen) o;
  RETURN jsonb_build_object('inv', n_inv, 'apt', n_apt, 'corregidas', n_fix, 'liberadas', n_limpias, 'quitadas', n_quitadas,
    'apt_pendiente', NOT con_apt, 'completadas_por_origen', origenes);
END $$;
REVOKE ALL ON FUNCTION public.pesos_completar(text) FROM PUBLIC, anon, authenticated;

-- Pantalla «Pesos de productos»: productos del inventario con líneas sin peso o con peso completado, por impacto.
CREATE OR REPLACE FUNCTION public.pesos_productos(p_q text DEFAULT NULL, p_estado text DEFAULT NULL, p_solo_apt boolean DEFAULT true)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r jsonb; q text := NULLIF(btrim(COALESCE(p_q, '')), '');
BEGIN
  IF NOT public.apt_can_view() THEN RAISE EXCEPTION 'Sin acceso al inventario' USING ERRCODE = '42501'; END IF;
  WITH l AS (
    SELECT m.id, m.producto, m.glosa, m.unidad, m.lote, m.fecha, c.origen
    FROM public.inv_movements m
    LEFT JOIN onprem_datos.peso_completado c ON c.tabla = 'inv' AND c.id = m.id
    WHERE m.active AND upper(btrim(COALESCE(m.unidad, 'UND'))) IN ('UND', 'UNID', 'CIEN')
      AND (NOT p_solo_apt OR m.bodega IN ('647-04 ALM PT', '540-04 APT LB', 'ST-VENTAS-IMD'))
      AND (c.id IS NOT NULL OR COALESCE(NULLIF(m.peso_kg, 0), NULLIF(m.peso_unit, 0)) IS NULL)
      AND (q IS NULL OR m.producto ILIKE '%' || q || '%' OR m.glosa ILIKE '%' || q || '%')),
  p AS (
    SELECT l.producto, max(l.glosa) glosa, max(l.unidad) unidad, count(*) lineas,
      count(*) FILTER (WHERE l.origen IS NULL) sin_peso, count(DISTINCT public.apt_ot_raiz(l.lote)) ots, max(l.fecha) ultima,
      mode() WITHIN GROUP (ORDER BY l.origen) origen
    FROM l GROUP BY l.producto),
  -- Familia: del maestro de SKU o, si no, de las líneas de contrato (una sola lectura agrupada, sin índice por SKU)
  fc AS (
    SELECT c.cod_producto, max(c.familia) familia FROM public.erp_contract_lines c
    WHERE c.cod_producto IN (SELECT p.producto FROM p LEFT JOIN public.erp_sku_medidas s ON s.cod_producto = p.producto WHERE s.familia IS NULL)
    GROUP BY c.cod_producto),
  f AS (
    SELECT p.*, COALESCE(s.familia, fc.familia) familia,
      pp.peso_unit manual, pp.nota, pp.registrado_at,
      (SELECT c.peso_unit FROM onprem_datos.peso_completado c WHERE c.producto = p.producto LIMIT 1) peso_usado,
      onprem_datos.peso_estimado_perneria(p.glosa) estimado
    FROM p LEFT JOIN onprem_datos.peso_producto pp ON pp.cod_producto = p.producto
    LEFT JOIN public.erp_sku_medidas s ON s.cod_producto = p.producto
    LEFT JOIN fc ON fc.cod_producto = p.producto),
  e AS (
    SELECT f.*, CASE WHEN f.sin_peso > 0 THEN 'SIN_PESO' ELSE COALESCE(f.origen, 'SIN_PESO') END estado FROM f)
  SELECT jsonb_build_object(
    'resumen', (SELECT jsonb_build_object('productos', count(*), 'lineas', COALESCE(sum(lineas), 0),
        'sin_peso', COALESCE(sum(sin_peso), 0),
        'por_estado', (SELECT COALESCE(jsonb_object_agg(estado, n), '{}'::jsonb) FROM (SELECT estado, count(*) n FROM e GROUP BY estado) z)) FROM e),
    'filas', COALESCE((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.sin_peso DESC, x.lineas DESC) FROM (
        SELECT producto, glosa, familia, unidad, lineas, sin_peso, ots, ultima, estado, origen, peso_usado, manual, nota,
               registrado_at, estimado
        FROM e WHERE p_estado IS NULL OR estado = p_estado ORDER BY sin_peso DESC, lineas DESC LIMIT 500) x), '[]'::jsonb))
  INTO r;
  RETURN r;
END $$;
REVOKE ALL ON FUNCTION public.pesos_productos(text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pesos_productos(text, text, boolean) TO authenticated;

-- Registrar (o quitar, con p_peso NULL) el peso manual de un producto y completar sus líneas al momento.
-- lock_timeout propio: espera a que termine un recálculo del inventario en curso (el de la API es de 8 s).
CREATE OR REPLACE FUNCTION public.pesos_producto_guardar(p_producto text, p_peso numeric, p_nota text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp SET lock_timeout = '60s' AS $$
DECLARE r jsonb;
BEGIN
  IF NOT public.apt_can_load() THEN
    RETURN jsonb_build_object('success', false, 'error', 'Solo quien carga los datos del ERP (apt-carga), el Administrador o el Jefe de Distribución registra pesos');
  END IF;
  IF NULLIF(btrim(COALESCE(p_producto, '')), '') IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'Indique el producto'); END IF;
  IF p_peso IS NULL THEN
    DELETE FROM onprem_datos.peso_producto WHERE cod_producto = p_producto;
  ELSIF p_peso <= 0 OR p_peso >= 100000 THEN
    RETURN jsonb_build_object('success', false, 'error', 'El peso por unidad debe estar entre 0 y 100 000 kg');
  ELSE
    INSERT INTO onprem_datos.peso_producto (cod_producto, peso_unit, nota, registrado_por, registrado_at)
    VALUES (p_producto, round(p_peso, 6), NULLIF(btrim(COALESCE(p_nota, '')), ''), auth.uid(), now())
    ON CONFLICT (cod_producto) DO UPDATE SET peso_unit = excluded.peso_unit, nota = excluded.nota,
      registrado_por = excluded.registrado_por, registrado_at = now();
  END IF;
  r := public.pesos_completar(p_producto);
  RETURN jsonb_build_object('success', true, 'resultado', r);
END $$;
REVOKE ALL ON FUNCTION public.pesos_producto_guardar(text, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pesos_producto_guardar(text, numeric, text) TO authenticated;

SELECT cron.schedule('pesos-completar', '*/10 * * * *', $c$SELECT public.pesos_completar(NULL)$c$);

COMMIT;
