-- Pesos faltantes (on-prem). Idempotente; se vuelve a aplicar tras cada copia (va después de despachos-desde-st).
-- Las líneas del ERP en unidades (UND · UNID · CIEN) que llegan sin peso no suman toneladas: en el APT, 21 % de las
-- líneas desde noviembre (casi todo pernería y cobertura). Se completa el peso por unidad con la mejor fuente:
--   1. MANUAL    : peso registrado en la pantalla «Pesos de productos» (onprem_datos.peso_producto; sobrevive a la copia).
--   2. MAESTRO   : erp_peso_und() (catálogo de SKU o contrato; ya lo usa la derivación del ERP).
--   3. HISTORIAL : mediana del peso por unidad que el ERP dio a ese producto en otras líneas.
--   4. SIMILAR   : kg/m de la misma descripción con otro largo.
--   5. ESTIMADO  : pernería de acero (diámetro × largo; ±15 % frente a pesos conocidos) o perfil de acero por geometría
--                  (tubos, vigas W, perfiles plegados, ángulos, platinas, paneles; 83 % de 3 487 piezas de peso conocido
--                  dentro de ±35 %, la suma estimada igual a la real).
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
ALTER TABLE onprem_datos.peso_completado DROP CONSTRAINT IF EXISTS peso_completado_origen_check;
ALTER TABLE onprem_datos.peso_completado ADD CONSTRAINT peso_completado_origen_check
  CHECK (origen IN ('MANUAL', 'MAESTRO', 'HISTORIAL', 'SIMILAR', 'ESTIMADO'));
-- Líneas del contrato vigente del ERP (erp_contract_lines, sin id propio) completadas
CREATE TABLE IF NOT EXISTS onprem_datos.peso_completado_ctr (
  import_id     uuid    NOT NULL,
  nro_documento text    NOT NULL,
  secuencia     integer NOT NULL,
  producto      text    NOT NULL,
  origen        text    NOT NULL CHECK (origen IN ('MANUAL', 'MAESTRO', 'HISTORIAL', 'SIMILAR', 'ESTIMADO')),
  peso_unit     numeric(20,6) NOT NULL,
  PRIMARY KEY (import_id, nro_documento, secuencia)
);
CREATE INDEX IF NOT EXISTS peso_completado_ctr_producto_idx ON onprem_datos.peso_completado_ctr (producto);
-- kg por metro de cada descripción sin su largo («PERFIL C 100 X 50 X 2.0MM X # M»), de los productos con peso real
CREATE TABLE IF NOT EXISTS onprem_datos.peso_kgm (clave text PRIMARY KEY, kgm numeric NOT NULL, n integer NOT NULL,
  calculado_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS peso_completado_producto_idx ON onprem_datos.peso_completado (producto);
-- Productos sin ninguna fuente: no se vuelven a evaluar en cada corrida (sí al registrar su peso o una vez al día).
CREATE TABLE IF NOT EXISTS onprem_datos.peso_sin_fuente (producto text PRIMARY KEY, revisado_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE onprem_datos.peso_sin_fuente ADD COLUMN IF NOT EXISTS glosa text;

-- Tras una copia de producción el esquema public es nuevo (la marca no existe): los ids registrados ya no son líneas
-- que hayamos completado. Se olvidan y la próxima corrida completa de nuevo lo que siga sin peso.
DO $marca$
BEGIN
  IF to_regclass('public.onprem_pesos_marca') IS NULL THEN
    TRUNCATE onprem_datos.peso_completado, onprem_datos.peso_completado_ctr, onprem_datos.peso_sin_fuente, onprem_datos.peso_kgm;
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
  -- «Ø5.5 MM X 25 MM» → «5.5 X 25MM» (diámetro en mm); no en el conector «DE 1.2 MM X 85 MM», donde MM es la pared
  IF g !~ 'DE\s+[\d.,]+\s*MM\s*X' THEN
    g := regexp_replace(g, '(\d+(?:[.,]\d+)?)\s*MM\s*X\s*(\d+(?:[.,]\d+)?)\s*MM', '\1 X \2MM', 'g');
  END IF;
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

-- Peso estimado (kg por unidad) de perfiles de acero desde la descripción, por geometría (7 850 kg/m³).
-- NULL si no se reconoce la forma o las medidas no cuadran (nunca falla).
--   Viga W «W12" X 22LB/PIE X 4.950M»: lb/pie × 1,48816 × L (exacto).
--   Tubo rectangular (2(A+B) − 4e) · e;  cuadrado (4A − 4e) · e;  redondo π(d − e) · e.
--   Perfil plegado C · U · Z · canal · correa · omega · riel · travesaño · diagonal: (A + 2B) · e, con A la mayor medida;
--   con 3 o más medidas, la suma. Ángulo / «L» / zócalo: (A + B) · e. Platina: ancho · e. «DOBLE» o viga «O»: × 2.
--   Plancha o panel con ancho en metros: e · ancho · L. Panel ondulado (PV-4, TP-4) sin ancho: e · 1,47 m · L
--   (desarrollo calibrado con los paneles de peso conocido). Perfiles y tubos × 1,10 (pliegues y zincado, calibrado).
-- Medidas: «MM» o pulgadas («"»); sin unidad, ≥ 10 es mm y < 10 es pulgada si el texto usa pulgadas.
CREATE OR REPLACE FUNCTION onprem_datos.peso_estimado_perfil(p_glosa text) RETURNS numeric LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE g text; m text[]; l numeric; e numeric; ancho numeric; antes text; hay_pulg boolean;
  dims numeric[] := '{}'; x text[]; v numeric; desarrollo numeric; a numeric; b numeric; n int; factor numeric := 1;
  quitado boolean := false; i int;
BEGIN
  g := upper(translate(COALESCE(p_glosa, ''), '”“″Ø()', '"""   '));
  g := regexp_replace(g, '(\d)\s*X', '\1 X', 'g');
  g := regexp_replace(g, 'X\s*(\d)', 'X \1', 'g');
  g := regexp_replace(g, '\s+', ' ', 'g');
  IF g ~ '(PERNO|TORNILLO|TUERCA|ARANDELA|MALLA|GRATING|ENMALLADO|ESCALERA|BARANDA|PUERTA|MARCO|REJILLA|COLABORANTE|GAGE|CALIBRE|BOBINA|ROLLO|MENSULA|MÉNSULA|SOPORTE|CONJUNTO|KIT|JUEGO)' THEN
    RETURN NULL;   -- conjuntos soldados o piezas que no son un solo perfil
  END IF;
  hay_pulg := g ~ '\d"';

  -- Largo: el que dice «LARGO»; si no, el único «X n M»
  m := regexp_match(g, '(\d+(?:[.,]\d+)?) ?(?:MTS|MT|M)\y\.? ?(?:DE )?LARGO');
  IF m IS NULL THEN
    IF (SELECT count(*) FROM regexp_matches(g, '\d+(?:[.,]\d+)? ?(?:MTS|MT|M)\y', 'g')) <> 1 THEN RETURN NULL; END IF;
    m := regexp_match(g, 'X (\d+(?:[.,]\d+)?) ?(?:MTS|MT|M)\y');
    IF m IS NULL THEN RETURN NULL; END IF;
  END IF;
  l := replace(m[1], ',', '.')::numeric;
  IF l <= 0 OR l > 15 THEN RETURN NULL; END IF;

  m := regexp_match(g, '(\d+(?:[.,]\d+)?) ?LBS? ?/ ?PIE');
  IF m IS NOT NULL THEN RETURN round(replace(m[1], ',', '.')::numeric * 1.48816 * l, 3); END IF;

  m := regexp_match(g, '(\d+(?:[.,]\d+)?) ?M\y\.? ?(?:DE )?ANCHO');
  IF m IS NOT NULL THEN ancho := replace(m[1], ',', '.')::numeric; END IF;

  m := regexp_match(g, '(?:ESP\.?|ESPESOR|E ?=) ?(\d+(?:[.,]\d+)?) ?MM');
  IF m IS NULL THEN m := regexp_match(g, '(\d+(?:[.,]\d+)?) ?MM ?ESP'); END IF;
  IF m IS NOT NULL THEN e := replace(m[1], ',', '.')::numeric; END IF;

  -- Medidas antes del primer valor en metros
  antes := (regexp_match(g, '^(.*?)\d+(?:[.,]\d+)? ?(?:MTS|MT|M)\y'))[1];
  FOR x IN SELECT r FROM regexp_matches(COALESCE(antes, ''),
      '(^|[^A-Z0-9.,/°º=-])(\d+ \d+/\d+|\d+/\d+|\d+(?:[.,]\d+)?) ?(MM|")?( X)?', 'g') r LOOP
    v := onprem_datos.medida_mm(x[2]);                     -- sin unidad: pulgadas
    IF v IS NULL THEN CONTINUE; END IF;
    IF x[3] = 'MM' THEN v := replace(x[2], ',', '.')::numeric;
    ELSIF x[3] IS NULL THEN
      IF x[4] IS NULL AND NOT (antes ~ ('X ' || x[2] || '\y')) THEN CONTINUE; END IF;   -- número suelto (TP 01, N°10…)
      IF x[2] ~ '^\d+(?:[.,]\d+)?$' AND (replace(x[2], ',', '.')::numeric >= 10 OR NOT hay_pulg) THEN
        v := replace(x[2], ',', '.')::numeric;
      END IF;
    END IF;
    dims := dims || v;
  END LOOP;
  IF e IS NULL THEN SELECT min(d) INTO e FROM unnest(dims) d WHERE d <= 6; END IF;
  IF e IS NULL OR e < 0.3 OR e > 25 THEN RETURN NULL; END IF;
  -- Quitar el espesor de las medidas (una vez) y lo que no es una medida de sección
  FOR i IN 1 .. COALESCE(array_length(dims, 1), 0) LOOP
    IF NOT quitado AND dims[i] = e THEN quitado := true; dims[i] := NULL; END IF;
  END LOOP;
  SELECT COALESCE(array_agg(d ORDER BY d DESC), '{}') INTO dims FROM unnest(dims) d WHERE d BETWEEN 8 AND 1000;
  n := COALESCE(array_length(dims, 1), 0);
  IF (g ~ 'DOBLE' OR g ~ 'VIGA (EN )?"?O"?\y') AND g !~ 'PERFIL PARA' THEN factor := 2; END IF;

  IF g ~ '(PANEL|PLANCHA|LAMINA|LÁMINA|PLACA|CALAMINA)' AND g !~ 'PLACA BASE' THEN
    -- El panel liso (para viga Z/S) lleva bordes plegados: × 1,30 (calibrado); la plancha plana, no
    IF ancho IS NOT NULL AND ancho BETWEEN 0.02 AND 3 THEN
      RETURN round(e / 1000 * ancho * l * 7850 * CASE WHEN g ~ 'PANEL' THEN 1.30 ELSE 1 END, 3);
    END IF;
    IF g ~ '(PV-? ?4|TP-? ?4|ONDULAD|TRAPEZ)' AND n = 0 THEN RETURN round(e / 1000 * 1.47 * l * 7850, 3); END IF;
    RETURN NULL;
  END IF;
  IF n = 0 THEN RETURN NULL; END IF;
  a := dims[1]; b := COALESCE(dims[2], dims[1]);
  IF g ~ 'TUBO' THEN
    IF g ~ 'REDOND' OR (n = 1 AND g !~ 'CUADRAD') THEN desarrollo := pi()::numeric * (a - e);
    ELSE desarrollo := 2 * (a + b) - 4 * e; END IF;
  ELSIF g ~ 'PLATINA' AND g !~ '"L"|EN L\y' THEN desarrollo := a;
  ELSIF g ~ 'VIGA (EN )?"L"' THEN desarrollo := a + b; factor := factor * 2.2;   -- viga de rack «L»: cajón (calibrado)
  ELSIF g ~ '(ANGULO|ÁNGULO|"L"|EN L\y|ZOCALO|ZÓCALO|ESQUINERO)' AND g !~ '(CORREA|VIGA)' THEN desarrollo := CASE WHEN n >= 3 THEN dims[1] + dims[2] + dims[3] ELSE a + b END;
  ELSIF g ~ '(PERFIL|CORREA|CANAL|OMEGA|RIEL|TRAVESAÑO|TRAVESANO|DIAGONAL|PARANTE|POSTE|ARRIOSTRE|"C"|"U"|"Z"|\yC\y|\yU\y|\yZ\y|VIGA)' THEN
    desarrollo := CASE WHEN n >= 3 THEN (SELECT sum(d) FROM unnest(dims) d) WHEN n = 2 THEN a + 2 * b ELSE NULL END;
  END IF;
  IF desarrollo IS NULL OR desarrollo < 10 OR desarrollo > 2000 THEN RETURN NULL; END IF;
  -- Ajuste por tipo con los productos de peso conocido (pliegues, zincado, cordones): mediana estimado / real
  IF g ~ 'TUBO' OR g ~ '(PERFIL|CORREA|CANAL|OMEGA|RIEL|TRAVESAÑO|TRAVESANO|DIAGONAL|PARANTE|POSTE|ARRIOSTRE|VIGA)' THEN factor := factor * 1.10; END IF;
  RETURN round(desarrollo * e * l * 7.85e-3 * factor, 3);
EXCEPTION WHEN others THEN RETURN NULL;
END $$;

-- Descripción sin su largo en metros y ese largo: «PERFIL C 100 X 50 X 2.0MM X 2.216 M DE LARGO» →
-- («PERFIL C 100 X 50 X 2.0MM X#», 2.216). NULL si no hay exactamente un largo en metros (0 < L ≤ 20).
CREATE OR REPLACE FUNCTION onprem_datos.clave_largo(p_glosa text, OUT clave text, OUT largo numeric)
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE g text; patron constant text := 'X ?(\d+(?:[.,]\d+)?) ?(?:MTS|MT|M)\y(?: DE LARGO)?';
BEGIN
  g := btrim(regexp_replace(upper(COALESCE(p_glosa, '')), '\s+', ' ', 'g'));
  IF (SELECT count(*) FROM regexp_matches(g, patron, 'g')) <> 1 THEN RETURN; END IF;
  largo := replace((regexp_match(g, patron))[1], ',', '.')::numeric;
  IF largo <= 0 OR largo > 20 THEN largo := NULL; RETURN; END IF;
  clave := regexp_replace(g, patron, 'X#');
EXCEPTION WHEN others THEN clave := NULL; largo := NULL;
END $$;

-- Recalcula el kg/m por descripción con los pesos reales (maestro, contrato del ERP y manuales; no los completados aquí).
-- Solo descripciones cuyos productos conocidos no difieren más de 1,5 × entre sí.
CREATE OR REPLACE FUNCTION onprem_datos.peso_kgm_recalcular() RETURNS integer LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  CREATE TEMP TABLE IF NOT EXISTS pk_prod (cod text PRIMARY KEY, glosa text, peso numeric) ON COMMIT DROP;
  TRUNCATE pk_prod;
  INSERT INTO pk_prod (cod, glosa)
  SELECT cod_producto, max(producto) FROM public.erp_contract_lines WHERE NULLIF(btrim(producto), '') IS NOT NULL GROUP BY 1;
  INSERT INTO pk_prod (cod, glosa)
  SELECT s.cod_producto, s.producto FROM public.erp_sku_medidas s WHERE NULLIF(btrim(s.producto), '') IS NOT NULL
  ON CONFLICT (cod) DO NOTHING;
  UPDATE pk_prod p SET peso = x.peso
  FROM (SELECT q.cod, COALESCE(pp.peso_unit, s.peso_unit, cl.pu) peso
        FROM pk_prod q
        LEFT JOIN onprem_datos.peso_producto pp ON pp.cod_producto = q.cod
        LEFT JOIN public.erp_sku_medidas s ON s.cod_producto = q.cod AND s.peso_unit > 0
        LEFT JOIN (SELECT l.cod_producto, max(l.peso_unit) pu FROM public.erp_contract_lines l
                   WHERE l.peso_unit > 0 AND upper(btrim(COALESCE(l.unidad, 'UND'))) IN ('UND', 'UNID')
                     AND NOT EXISTS (SELECT 1 FROM onprem_datos.peso_completado_ctr c WHERE c.import_id = l.import_id
                                     AND c.nro_documento = l.nro_documento AND c.secuencia = l.secuencia)
                   GROUP BY 1) cl ON cl.cod_producto = q.cod) x
  WHERE x.cod = p.cod;
  DELETE FROM onprem_datos.peso_kgm;
  INSERT INTO onprem_datos.peso_kgm (clave, kgm, n)
  SELECT k.clave, round(percentile_cont(0.5) WITHIN GROUP (ORDER BY p.peso / k.largo)::numeric, 6), count(*)
  FROM pk_prod p CROSS JOIN LATERAL onprem_datos.clave_largo(p.glosa) k
  WHERE p.peso > 0 AND k.clave IS NOT NULL
  GROUP BY k.clave HAVING max(p.peso / k.largo) <= 1.5 * min(p.peso / k.largo);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- Mejor peso por unidad disponible para un producto (y su origen).
CREATE OR REPLACE FUNCTION public.peso_und_respaldo(p_producto text, p_glosa text, OUT peso numeric, OUT origen text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  SELECT peso_unit INTO peso FROM onprem_datos.peso_producto WHERE cod_producto = p_producto;
  IF peso > 0 THEN origen := 'MANUAL'; RETURN; END IF;
  -- Maestro: como erp_peso_und() (catálogo de SKU o contrato del ERP sin pernería), pero sin las líneas del contrato
  -- que completamos aquí (si no, un peso estimado volvería como «del ERP»).
  peso := COALESCE(
    (SELECT s.peso_unit FROM public.erp_sku_medidas s WHERE s.cod_producto = p_producto AND s.peso_unit > 0),
    (SELECT max(l.peso_unit) FROM public.erp_contract_lines l
     WHERE l.cod_producto = p_producto AND l.peso_unit > 0 AND l.familia IS DISTINCT FROM 'PERNERIA'
       AND NOT EXISTS (SELECT 1 FROM onprem_datos.peso_completado_ctr c WHERE c.import_id = l.import_id
                       AND c.nro_documento = l.nro_documento AND c.secuencia = l.secuencia)));
  IF peso > 0 THEN origen := 'MAESTRO'; RETURN; END IF;
  SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY m.peso_kg / (abs(m.cantidad) * onprem_datos.factor_und(m.unidad)))
    INTO peso
  FROM public.inv_movements m
  WHERE m.active AND m.producto = p_producto AND m.peso_kg > 0 AND m.cantidad <> 0
    AND upper(btrim(COALESCE(m.unidad, 'UND'))) IN ('UND', 'UNID', 'CIEN')
    AND NOT EXISTS (SELECT 1 FROM onprem_datos.peso_completado c WHERE c.tabla = 'inv' AND c.id = m.id);
  IF peso > 0 THEN peso := round(peso::numeric, 6); origen := 'HISTORIAL'; RETURN; END IF;
  SELECT round(k.kgm * c.largo, 6) INTO peso
  FROM onprem_datos.clave_largo(p_glosa) c JOIN onprem_datos.peso_kgm k ON k.clave = c.clave;
  IF peso > 0 THEN origen := 'SIMILAR'; RETURN; END IF;
  peso := COALESCE(onprem_datos.peso_estimado_perneria(p_glosa), onprem_datos.peso_estimado_perfil(p_glosa));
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
  n_ctr int := 0; n_ctr_cambios int := 0; n_kgm int; con_apt boolean; origenes jsonb;
  v_c uuid := public.erp_active_import('CONTRATOS');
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
  -- Contrato: líneas de otra carga (ya no vigente) o que ya no tienen lo que escribimos
  WITH x AS (
    DELETE FROM onprem_datos.peso_completado_ctr c
    WHERE (p_producto IS NULL OR c.producto = p_producto) AND (c.import_id IS DISTINCT FROM v_c
      OR NOT EXISTS (SELECT 1 FROM public.erp_contract_lines l WHERE l.import_id = c.import_id
         AND l.nro_documento = c.nro_documento AND l.secuencia = c.secuencia
         AND l.peso_unit = round(c.peso_unit * onprem_datos.factor_und(l.unidad), 6)))
    RETURNING 1)
  SELECT count(*) INTO n_ctr_cambios FROM x;

  IF p_producto IS NOT NULL THEN DELETE FROM onprem_datos.peso_sin_fuente WHERE producto = p_producto; END IF;
  DELETE FROM onprem_datos.peso_sin_fuente WHERE revisado_at < now() - interval '1 day';

  -- kg/m por descripción: una vez por hora en la corrida general; los productos sin fuente que ahora tienen un similar
  -- se vuelven a evaluar.
  IF p_producto IS NULL AND COALESCE((SELECT min(calculado_at) FROM onprem_datos.peso_kgm), '-infinity') < now() - interval '1 hour' THEN
    n_kgm := onprem_datos.peso_kgm_recalcular();
    DELETE FROM onprem_datos.peso_sin_fuente s
    WHERE EXISTS (SELECT 1 FROM onprem_datos.peso_kgm k WHERE k.clave = (onprem_datos.clave_largo(s.glosa)).clave);
  END IF;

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
    SELECT l.cod_producto, l.producto FROM public.erp_contract_lines l
    WHERE l.import_id = v_c AND COALESCE(l.cant_contrato, 0) > 0 AND COALESCE(l.peso_unit, 0) = 0
      AND COALESCE(l.tipo_producto, '') NOT ILIKE 'SERVICIO%' AND l.cod_producto IS NOT NULL
      AND upper(btrim(COALESCE(l.unidad, 'UND'))) IN ('UND', 'UNID', 'CIEN')
      AND (p_producto IS NULL OR l.cod_producto = p_producto)
    UNION ALL
    SELECT c.producto, l.producto FROM onprem_datos.peso_completado_ctr c
    JOIN public.erp_contract_lines l ON l.import_id = c.import_id AND l.nro_documento = c.nro_documento AND l.secuencia = c.secuencia
    WHERE p_producto IS NULL OR c.producto = p_producto
    UNION ALL
    SELECT c.producto, c.glosa FROM onprem_datos.peso_completado c WHERE p_producto IS NULL OR c.producto = p_producto) s
  WHERE producto NOT IN (SELECT producto FROM onprem_datos.peso_sin_fuente)
  GROUP BY producto;
  -- WHERE true: pg-safeupdate (en la sesión de la API) rechaza un UPDATE sin WHERE; sin esto «Guardar peso» fallaba desde la web
  UPDATE pf_prod p SET (peso, origen) = (SELECT r.peso, r.origen FROM public.peso_und_respaldo(p.producto, p.glosa) r) WHERE true;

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
  WITH u AS (
    UPDATE public.erp_contract_lines l SET peso_unit = NULL
    FROM onprem_datos.peso_completado_ctr c, pf_prod p
    WHERE p.peso IS NULL AND c.producto = p.producto AND l.import_id = c.import_id AND l.nro_documento = c.nro_documento
      AND l.secuencia = c.secuencia AND l.peso_unit = round(c.peso_unit * onprem_datos.factor_und(l.unidad), 6)
    RETURNING 1)
  SELECT n_ctr_cambios + count(*) INTO n_ctr_cambios FROM u;
  DELETE FROM onprem_datos.peso_completado_ctr c USING pf_prod p WHERE p.peso IS NULL AND c.producto = p.producto;
  INSERT INTO onprem_datos.peso_sin_fuente (producto, glosa) SELECT producto, glosa FROM pf_prod WHERE peso IS NULL
  ON CONFLICT (producto) DO UPDATE SET revisado_at = now(), glosa = excluded.glosa;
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
  WITH u AS (
    UPDATE public.erp_contract_lines l SET peso_unit = round(p.peso * onprem_datos.factor_und(l.unidad), 6)
    FROM onprem_datos.peso_completado_ctr c, pf_prod p
    WHERE p.producto = c.producto AND (c.peso_unit <> p.peso OR c.origen <> p.origen)
      AND l.import_id = c.import_id AND l.nro_documento = c.nro_documento AND l.secuencia = c.secuencia
      AND l.peso_unit = round(c.peso_unit * onprem_datos.factor_und(l.unidad), 6)
    RETURNING 1)
  SELECT n_ctr_cambios + count(*) INTO n_ctr_cambios FROM u;
  UPDATE onprem_datos.peso_completado_ctr c SET peso_unit = p.peso, origen = p.origen
  FROM pf_prod p WHERE p.producto = c.producto AND (c.peso_unit <> p.peso OR c.origen <> p.origen);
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
  -- Contrato vigente del ERP (sin servicios): peso por unidad de la línea
  IF v_c IS NOT NULL THEN
    WITH u AS (
      UPDATE public.erp_contract_lines l SET peso_unit = round(p.peso * onprem_datos.factor_und(l.unidad), 6)
      FROM pf_prod p
      WHERE l.import_id = v_c AND l.cod_producto = p.producto AND COALESCE(l.cant_contrato, 0) > 0
        AND COALESCE(l.peso_unit, 0) = 0 AND COALESCE(l.tipo_producto, '') NOT ILIKE 'SERVICIO%'
        AND upper(btrim(COALESCE(l.unidad, 'UND'))) IN ('UND', 'UNID', 'CIEN')
      RETURNING l.import_id, l.nro_documento, l.secuencia, l.cod_producto, p.peso, p.origen),
    ins AS (INSERT INTO onprem_datos.peso_completado_ctr (import_id, nro_documento, secuencia, producto, origen, peso_unit)
            SELECT import_id, nro_documento, secuencia, cod_producto, origen, peso FROM u
            ON CONFLICT (import_id, nro_documento, secuencia) DO UPDATE SET producto = excluded.producto, origen = excluded.origen,
              peso_unit = excluded.peso_unit
            RETURNING 1)
    SELECT count(*) INTO n_ctr FROM ins;
  END IF;
  -- Peso total de cada contrato del TMS desde las líneas (misma regla que la carga del ERP: no pisa un peso manual)
  IF n_ctr + n_ctr_cambios > 0 THEN
    BEGIN
      PERFORM public.erp_contratos_pesos_core();
    EXCEPTION WHEN others THEN
      RAISE WARNING 'pesos_completar: no se actualizó el peso de los contratos: %', SQLERRM;
    END;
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
  RETURN jsonb_build_object('inv', n_inv, 'apt', n_apt, 'contrato', n_ctr, 'contrato_cambios', n_ctr_cambios, 'corregidas', n_fix,
    'liberadas', n_limpias, 'quitadas', n_quitadas, 'kgm_recalculado', n_kgm, 'apt_pendiente', NOT con_apt,
    'completadas_por_origen', origenes);
END $$;
REVOKE ALL ON FUNCTION public.pesos_completar(text) FROM PUBLIC, anon, authenticated;

-- Pantalla «Pesos de productos»: productos con líneas sin peso o con peso completado, por impacto.
-- p_fuente: 'apt' (movimientos de 647 · 540 · ST), 'todas' (todas las bodegas) o 'contrato' (contrato vigente del ERP,
-- sin servicios).
-- p_familia: solo esa familia ('(Sin familia)' para las que no tienen). «familias» trae cada familia con sus productos y
-- líneas sin peso según el estado elegido (sin el filtro de familia), para el selector.
DROP FUNCTION IF EXISTS public.pesos_productos(text, text, boolean);
DROP FUNCTION IF EXISTS public.pesos_productos(text, text, text);
CREATE OR REPLACE FUNCTION public.pesos_productos(p_q text DEFAULT NULL, p_estado text DEFAULT NULL, p_fuente text DEFAULT 'apt',
  p_familia text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r jsonb; q text := NULLIF(btrim(COALESCE(p_q, '')), ''); v_c uuid := public.erp_active_import('CONTRATOS');
BEGIN
  IF NOT public.apt_can_view() THEN RAISE EXCEPTION 'Sin acceso al inventario' USING ERRCODE = '42501'; END IF;
  IF p_fuente NOT IN ('apt', 'todas', 'contrato') THEN RAISE EXCEPTION 'Fuente inválida: %', p_fuente USING ERRCODE = '22023'; END IF;
  WITH l AS (
    SELECT m.producto, m.glosa, m.unidad, m.lote, m.fecha, c.origen
    FROM public.inv_movements m
    LEFT JOIN onprem_datos.peso_completado c ON c.tabla = 'inv' AND c.id = m.id
    WHERE p_fuente <> 'contrato' AND m.active AND upper(btrim(COALESCE(m.unidad, 'UND'))) IN ('UND', 'UNID', 'CIEN')
      AND (p_fuente = 'todas' OR m.bodega IN ('647-04 ALM PT', '540-04 APT LB', 'ST-VENTAS-IMD'))
      AND (c.id IS NOT NULL OR COALESCE(NULLIF(m.peso_kg, 0), NULLIF(m.peso_unit, 0)) IS NULL)
      AND (q IS NULL OR m.producto ILIKE '%' || q || '%' OR m.glosa ILIKE '%' || q || '%')
    UNION ALL
    SELECT k.cod_producto, k.producto, k.unidad, k.nro_documento, k.fecha_contrato, c.origen
    FROM public.erp_contract_lines k
    LEFT JOIN onprem_datos.peso_completado_ctr c ON c.import_id = k.import_id AND c.nro_documento = k.nro_documento AND c.secuencia = k.secuencia
    WHERE p_fuente = 'contrato' AND k.import_id = v_c AND COALESCE(k.cant_contrato, 0) > 0
      AND COALESCE(k.tipo_producto, '') NOT ILIKE 'SERVICIO%' AND k.cod_producto IS NOT NULL
      AND (c.import_id IS NOT NULL OR COALESCE(k.peso_unit, 0) = 0)
      AND (q IS NULL OR k.cod_producto ILIKE '%' || q || '%' OR k.producto ILIKE '%' || q || '%')),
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
      COALESCE((SELECT c.peso_unit FROM onprem_datos.peso_completado c WHERE c.producto = p.producto LIMIT 1),
               (SELECT c.peso_unit FROM onprem_datos.peso_completado_ctr c WHERE c.producto = p.producto LIMIT 1)) peso_usado,
      COALESCE(onprem_datos.peso_estimado_perneria(p.glosa), onprem_datos.peso_estimado_perfil(p.glosa)) estimado
    FROM p LEFT JOIN onprem_datos.peso_producto pp ON pp.cod_producto = p.producto
    LEFT JOIN public.erp_sku_medidas s ON s.cod_producto = p.producto
    LEFT JOIN fc ON fc.cod_producto = p.producto),
  e0 AS (
    SELECT f.*, CASE WHEN f.sin_peso > 0 THEN 'SIN_PESO' ELSE COALESCE(f.origen, 'SIN_PESO') END estado,
      COALESCE(NULLIF(btrim(f.familia), ''), '(Sin familia)') fam FROM f),
  e AS (SELECT * FROM e0 WHERE p_familia IS NULL OR fam = p_familia)
  SELECT jsonb_build_object(
    'familias', COALESCE((SELECT jsonb_agg(jsonb_build_object('familia', fam, 'productos', n, 'sin_peso', sp, 'lineas', li)
        ORDER BY sp DESC, n DESC, fam) FROM (
        SELECT fam, count(*) n, sum(sin_peso) sp, sum(lineas) li FROM e0 WHERE p_estado IS NULL OR estado = p_estado GROUP BY fam) z), '[]'::jsonb),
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
REVOKE ALL ON FUNCTION public.pesos_productos(text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pesos_productos(text, text, text, text) TO authenticated;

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

-- Los servicios del contrato (SERVICIO A TERCEROS: pasajes, armado, transporte, exámenes…) no tienen peso: no cuentan
-- como «líneas sin peso» en Contratos / OT ni en el peso de los contratos. Parche sobre la definición vigente.
DO $servicios$
DECLARE d text; cambios constant text[][] := ARRAY[
  ARRAY['public.inv_contratos_contratado()',
        'count(*) n,',
        'count(*) FILTER (WHERE COALESCE(c.tipo_producto, '''') NOT ILIKE ''SERVICIO%'') n,'],
  ARRAY['public.inv_contratos_contratado()',
        'count(*) FILTER (WHERE COALESCE(c.cant_contrato, 0) > 0 AND COALESCE(c.peso_unit, 0) = 0) sp',
        'count(*) FILTER (WHERE COALESCE(c.cant_contrato, 0) > 0 AND COALESCE(c.peso_unit, 0) = 0 AND COALESCE(c.tipo_producto, '''') NOT ILIKE ''SERVICIO%'') sp'],
  ARRAY['public.erp_contratos_pesos_core()',
        'count(*) FILTER (WHERE COALESCE(l.peso_unit, 0) <= 0 OR l.cantidades_ausentes)::integer AS sin',
        'count(*) FILTER (WHERE (COALESCE(l.peso_unit, 0) <= 0 AND COALESCE(l.tipo_producto, '''') NOT ILIKE ''SERVICIO%'') OR l.cantidades_ausentes)::integer AS sin']];
  i int;
BEGIN
  FOR i IN 1 .. array_length(cambios, 1) LOOP
    d := pg_get_functiondef(cambios[i][1]::regprocedure);
    IF position(cambios[i][3] IN d) > 0 THEN CONTINUE; END IF;          -- ya aplicado
    IF position(cambios[i][2] IN d) = 0 THEN
      RAISE WARNING 'pesos-faltantes: % cambió; no se excluyen los servicios del conteo sin peso', cambios[i][1];
      CONTINUE;
    END IF;
    EXECUTE replace(d, cambios[i][2], cambios[i][3]);
  END LOOP;
END $servicios$;

SELECT cron.schedule('pesos-completar', '*/10 * * * *', $c$SELECT public.pesos_completar(NULL)$c$);

COMMIT;
