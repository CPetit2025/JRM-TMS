-- Chat interno (on-prem): burbuja flotante con usuarios en línea, conversaciones directas y grupos, adjuntos
-- (capturas y archivos en Storage, bucket privado «chat») y señalización para compartir pantalla (Realtime privado).
-- Datos en onprem_datos (no los borra la copia de producción); la app solo usa las funciones (SECURITY DEFINER).
--   chat_latido(p_ruta)                       presencia + contactos + conversaciones + no leídos (cada 30 s)
--   chat_abrir_directo(p_con)                 id de la conversación directa con un usuario (la crea si falta)
--   chat_grupo_crear(p_nombre, p_miembros)    grupo nuevo (quien lo crea es administrador)
--   chat_grupo_editar(p_conv, p_nombre, p_agregar, p_quitar) / chat_grupo_salir(p_conv)
--   chat_conversacion(p_conv, p_desde_id, p_antes_id)  mensajes y miembros (marca leído)
--   chat_enviar(p_conv, p_texto, p_adjunto, p_tipo)    texto, adjunto o aviso de pantalla compartida
--   chat_eliminar(p_id)                       elimina un mensaje propio (queda «Mensaje eliminado»)
-- Avisos instantáneos: realtime.send al tema privado «chat-u:<usuario>»; tema «chat-c:<conversación>» para
-- «escribiendo…» y la señalización WebRTC. RLS de realtime.messages y storage.objects: solo miembros.
-- «En línea» = latido en los últimos 90 s. Conductores y robots no usan el chat.
BEGIN;

CREATE SCHEMA IF NOT EXISTS onprem_datos;
REVOKE ALL ON SCHEMA onprem_datos FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS onprem_datos.chat_presencia (
  user_id  uuid PRIMARY KEY,
  ruta     text,
  desde_at timestamptz NOT NULL DEFAULT now(),
  visto_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS onprem_datos.chat_conversaciones (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tipo          text NOT NULL CHECK (tipo IN ('directo', 'grupo')),
  nombre        text CHECK (nombre IS NULL OR length(btrim(nombre)) BETWEEN 1 AND 80),
  clave_directo text UNIQUE,                       -- «menor:mayor» de los 2 usuarios
  creado_por    uuid,
  creado_at     timestamptz NOT NULL DEFAULT now(),
  CHECK ((tipo = 'directo') = (clave_directo IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS onprem_datos.chat_miembros (
  conv_id     uuid NOT NULL REFERENCES onprem_datos.chat_conversaciones (id) ON DELETE CASCADE,
  user_id     uuid NOT NULL,
  admin       boolean NOT NULL DEFAULT false,
  unido_at    timestamptz NOT NULL DEFAULT now(),
  leido_hasta bigint NOT NULL DEFAULT 0,           -- último mensaje visto
  PRIMARY KEY (conv_id, user_id)
);
CREATE INDEX IF NOT EXISTS chat_miembros_user_idx ON onprem_datos.chat_miembros (user_id);

-- Versión 1 (mensajes de/para sin conversación): se aparta para migrarla
DO $v1$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'onprem_datos' AND table_name = 'chat_mensajes' AND column_name = 'para') THEN
    DROP INDEX IF EXISTS onprem_datos.chat_mensajes_par_idx;
    DROP INDEX IF EXISTS onprem_datos.chat_mensajes_no_leidos_idx;
    ALTER TABLE onprem_datos.chat_mensajes RENAME CONSTRAINT chat_mensajes_pkey TO chat_mensajes_v1_pkey;
    ALTER TABLE onprem_datos.chat_mensajes RENAME TO chat_mensajes_v1;
    ALTER SEQUENCE onprem_datos.chat_mensajes_id_seq RENAME TO chat_mensajes_v1_id_seq;
  END IF;
END $v1$;

CREATE TABLE IF NOT EXISTS onprem_datos.chat_mensajes (
  id           bigserial PRIMARY KEY,
  conv_id      uuid NOT NULL REFERENCES onprem_datos.chat_conversaciones (id) ON DELETE CASCADE,
  de           uuid NOT NULL,
  tipo         text NOT NULL DEFAULT 'texto' CHECK (tipo IN ('texto', 'adjunto', 'sistema', 'pantalla', 'llamada')),
  texto        text CHECK (texto IS NULL OR length(texto) <= 4000),
  adjunto      jsonb,                              -- {path, nombre, tipo, tamano, ancho, alto}
  creado_at    timestamptz NOT NULL DEFAULT now(),
  eliminado_at timestamptz,
  CHECK (eliminado_at IS NOT NULL OR tipo IN ('sistema', 'pantalla', 'llamada') OR adjunto IS NOT NULL OR length(btrim(COALESCE(texto, ''))) > 0)
);
-- Tablas creadas antes de las llamadas de voz: ampliar las restricciones de tipo
DO $tipos$
DECLARE r record;
BEGIN
  FOR r IN SELECT conname FROM pg_constraint WHERE conrelid = 'onprem_datos.chat_mensajes'::regclass AND contype = 'c'
             AND pg_get_constraintdef(oid) LIKE '%pantalla%' AND pg_get_constraintdef(oid) NOT LIKE '%llamada%' LOOP
    EXECUTE format('ALTER TABLE onprem_datos.chat_mensajes DROP CONSTRAINT %I', r.conname);
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'onprem_datos.chat_mensajes'::regclass AND conname = 'chat_mensajes_tipo_v2') THEN
    ALTER TABLE onprem_datos.chat_mensajes ADD CONSTRAINT chat_mensajes_tipo_v2
      CHECK (tipo IN ('texto', 'adjunto', 'sistema', 'pantalla', 'llamada'));
    ALTER TABLE onprem_datos.chat_mensajes ADD CONSTRAINT chat_mensajes_contenido_v2
      CHECK (eliminado_at IS NOT NULL OR tipo IN ('sistema', 'pantalla', 'llamada') OR adjunto IS NOT NULL OR length(btrim(COALESCE(texto, ''))) > 0);
  END IF;
END $tipos$;
CREATE INDEX IF NOT EXISTS chat_mensajes_conv_idx ON onprem_datos.chat_mensajes (conv_id, id DESC);
CREATE INDEX IF NOT EXISTS chat_mensajes_de_idx ON onprem_datos.chat_mensajes (de, creado_at);

DO $migrar$
DECLARE r record; v_conv uuid;
BEGIN
  IF to_regclass('onprem_datos.chat_mensajes_v1') IS NULL THEN RETURN; END IF;
  FOR r IN SELECT DISTINCT least(de, para) a, greatest(de, para) b FROM onprem_datos.chat_mensajes_v1 LOOP
    INSERT INTO onprem_datos.chat_conversaciones (tipo, clave_directo, creado_por) VALUES ('directo', r.a || ':' || r.b, r.a)
    ON CONFLICT (clave_directo) DO UPDATE SET tipo = excluded.tipo RETURNING id INTO v_conv;
    INSERT INTO onprem_datos.chat_miembros (conv_id, user_id) VALUES (v_conv, r.a), (v_conv, r.b) ON CONFLICT DO NOTHING;
    INSERT INTO onprem_datos.chat_mensajes (id, conv_id, de, tipo, texto, creado_at)
    SELECT id, v_conv, de, 'texto', texto, creado_at FROM onprem_datos.chat_mensajes_v1
    WHERE least(de, para) = r.a AND greatest(de, para) = r.b ON CONFLICT (id) DO NOTHING;
    UPDATE onprem_datos.chat_miembros m SET leido_hasta = GREATEST(m.leido_hasta,
      COALESCE((SELECT max(id) FROM onprem_datos.chat_mensajes_v1 v WHERE least(v.de, v.para) = r.a AND greatest(v.de, v.para) = r.b
                AND (v.de = m.user_id OR (v.para = m.user_id AND v.leido_at IS NOT NULL))), 0))
    WHERE m.conv_id = v_conv;
  END LOOP;
  PERFORM setval(pg_get_serial_sequence('onprem_datos.chat_mensajes', 'id'), GREATEST((SELECT max(id) FROM onprem_datos.chat_mensajes), 1));
  DROP TABLE onprem_datos.chat_mensajes_v1;
END $migrar$;

-- Usuario del panel: perfil activo que no es conductor ni robot
CREATE OR REPLACE FUNCTION onprem_datos.chat_usuario_valido(p_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM public.profiles p LEFT JOIN public.roles r ON r.id = p.role_id
                 WHERE p.id = p_id AND p.is_active AND COALESCE(r.name, '') NOT IN ('Conductor', 'robot'))
$$;
CREATE OR REPLACE FUNCTION onprem_datos.chat_nombre(p_id uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT COALESCE(NULLIF(btrim(concat_ws(' ', NULLIF(btrim(p.first_name), ''), NULLIF(btrim(p.last_name), ''))), ''), p.username, 'Usuario')
  FROM public.profiles p WHERE p.id = p_id
$$;
CREATE OR REPLACE FUNCTION onprem_datos.chat_exigir_usuario() RETURNS uuid LANGUAGE plpgsql STABLE AS $$
DECLARE yo uuid := auth.uid();
BEGIN
  IF yo IS NULL OR NOT onprem_datos.chat_usuario_valido(yo) THEN
    RAISE EXCEPTION 'Chat disponible solo para usuarios activos del TMS' USING ERRCODE = '42501';
  END IF;
  RETURN yo;
END $$;
CREATE OR REPLACE FUNCTION onprem_datos.chat_exigir_miembro(p_conv uuid) RETURNS uuid LANGUAGE plpgsql STABLE AS $$
DECLARE yo uuid := onprem_datos.chat_exigir_usuario();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM onprem_datos.chat_miembros WHERE conv_id = p_conv AND user_id = yo) THEN
    RAISE EXCEPTION 'No participa en esta conversación' USING ERRCODE = '42501';
  END IF;
  RETURN yo;
END $$;
-- Aviso instantáneo a los miembros (si Realtime falla, el mensaje igual queda y llega con el latido)
CREATE OR REPLACE FUNCTION onprem_datos.chat_avisar(p_conv uuid, p_evento text, p_datos jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE u uuid;
BEGIN
  FOR u IN SELECT user_id FROM onprem_datos.chat_miembros WHERE conv_id = p_conv LOOP
    BEGIN
      PERFORM realtime.send(p_datos || jsonb_build_object('conv', p_conv), p_evento, 'chat-u:' || u, true);
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END LOOP;
END $$;
CREATE OR REPLACE FUNCTION onprem_datos.chat_sistema(p_conv uuid, p_de uuid, p_texto text) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v bigint;
BEGIN
  INSERT INTO onprem_datos.chat_mensajes (conv_id, de, tipo, texto) VALUES (p_conv, p_de, 'sistema', left(p_texto, 4000)) RETURNING id INTO v;
  UPDATE onprem_datos.chat_miembros SET leido_hasta = v WHERE conv_id = p_conv AND user_id = p_de;
  PERFORM onprem_datos.chat_avisar(p_conv, 'nuevo', jsonb_build_object('id', v, 'de', p_de));
  RETURN v;
END $$;

-- Para las políticas de Storage y Realtime (la conversación llega como texto: carpeta o tema)
CREATE OR REPLACE FUNCTION public.chat_es_miembro(p_conv text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (SELECT 1 FROM onprem_datos.chat_miembros m WHERE m.conv_id::text = p_conv AND m.user_id = auth.uid())
$$;
REVOKE ALL ON FUNCTION public.chat_es_miembro(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_es_miembro(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.chat_latido(p_ruta text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE yo uuid := onprem_datos.chat_exigir_usuario(); r jsonb;
BEGIN
  INSERT INTO onprem_datos.chat_presencia AS c (user_id, ruta) VALUES (yo, left(p_ruta, 200))
  ON CONFLICT (user_id) DO UPDATE SET ruta = excluded.ruta, visto_at = now(),
    desde_at = CASE WHEN c.visto_at < now() - interval '90 seconds' THEN now() ELSE c.desde_at END;

  WITH u AS (
    SELECT p.id, onprem_datos.chat_nombre(p.id) nombre, r.name rol, p.area, c.visto_at, c.desde_at,
      COALESCE(c.visto_at > now() - interval '90 seconds', false) en_linea
    FROM public.profiles p LEFT JOIN public.roles r ON r.id = p.role_id
    LEFT JOIN onprem_datos.chat_presencia c ON c.user_id = p.id
    WHERE p.is_active AND p.id <> yo AND COALESCE(r.name, '') NOT IN ('Conductor', 'robot')),
  mis AS (SELECT m.conv_id, m.leido_hasta FROM onprem_datos.chat_miembros m WHERE m.user_id = yo),
  cv AS (
    SELECT c.id, c.tipo, c.nombre,
      (SELECT o.user_id FROM onprem_datos.chat_miembros o WHERE o.conv_id = c.id AND o.user_id <> yo AND c.tipo = 'directo' LIMIT 1) otro,
      (SELECT count(*) FROM onprem_datos.chat_miembros o WHERE o.conv_id = c.id) n_miembros,
      (SELECT count(*) FROM onprem_datos.chat_mensajes x WHERE x.conv_id = c.id AND x.id > mis.leido_hasta AND x.de <> yo AND x.eliminado_at IS NULL) no_leidos,
      (SELECT x FROM onprem_datos.chat_mensajes x WHERE x.conv_id = c.id ORDER BY x.id DESC LIMIT 1) ult,
      (SELECT x.id FROM onprem_datos.chat_mensajes x WHERE x.conv_id = c.id AND x.de <> yo ORDER BY x.id DESC LIMIT 1) ult_recibido
    FROM mis JOIN onprem_datos.chat_conversaciones c ON c.id = mis.conv_id)
  SELECT jsonb_build_object(
    'yo', yo, 'mi_nombre', onprem_datos.chat_nombre(yo),
    'en_linea', (SELECT count(*) FROM u WHERE en_linea),
    'no_leidos', COALESCE((SELECT sum(no_leidos) FROM cv), 0),
    'ultimo_recibido', (SELECT max(ult_recibido) FROM cv),
    'contactos', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'nombre', nombre, 'rol', rol, 'area', area, 'en_linea', en_linea,
        'visto_at', visto_at, 'desde_at', CASE WHEN en_linea THEN desde_at END) ORDER BY en_linea DESC, nombre) FROM u), '[]'::jsonb),
    'conversaciones', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'id', cv.id, 'tipo', cv.tipo, 'otro', cv.otro,
        'nombre', CASE WHEN cv.tipo = 'grupo' THEN cv.nombre ELSE onprem_datos.chat_nombre(cv.otro) END,
        'miembros', cv.n_miembros, 'no_leidos', cv.no_leidos,
        'ultimo', CASE WHEN (cv.ult).id IS NULL THEN NULL ELSE jsonb_build_object(
          'id', (cv.ult).id, 'creado_at', (cv.ult).creado_at, 'mio', (cv.ult).de = yo, 'autor', onprem_datos.chat_nombre((cv.ult).de),
          'texto', CASE WHEN (cv.ult).eliminado_at IS NOT NULL THEN 'Mensaje eliminado'
                        WHEN (cv.ult).tipo = 'adjunto' THEN COALESCE(NULLIF(left((cv.ult).texto, 120), ''), '📎 ' || ((cv.ult).adjunto->>'nombre'))
                        WHEN (cv.ult).tipo = 'pantalla' THEN CASE WHEN (cv.ult).texto = 'fin' THEN '🖥 Dejó de compartir su pantalla' ELSE '🖥 Compartió su pantalla' END
                        WHEN (cv.ult).tipo = 'llamada' THEN CASE WHEN (cv.ult).texto = 'fin' THEN '📞 Llamada terminada' ELSE '📞 Llamada de voz: toque para unirse' END
                        ELSE left((cv.ult).texto, 120) END) END)
      ORDER BY (cv.ult).id DESC NULLS LAST) FROM cv), '[]'::jsonb))
  INTO r;
  RETURN r;
END $$;

CREATE OR REPLACE FUNCTION public.chat_abrir_directo(p_con uuid)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE yo uuid := onprem_datos.chat_exigir_usuario(); v uuid; k text;
BEGIN
  IF p_con IS NULL OR p_con = yo OR NOT onprem_datos.chat_usuario_valido(p_con) THEN
    RAISE EXCEPTION 'El usuario no es un usuario activo del TMS' USING ERRCODE = '22023';
  END IF;
  k := least(yo, p_con) || ':' || greatest(yo, p_con);
  INSERT INTO onprem_datos.chat_conversaciones (tipo, clave_directo, creado_por) VALUES ('directo', k, yo)
  ON CONFLICT (clave_directo) DO UPDATE SET tipo = excluded.tipo RETURNING id INTO v;
  INSERT INTO onprem_datos.chat_miembros (conv_id, user_id) VALUES (v, yo), (v, p_con) ON CONFLICT DO NOTHING;
  RETURN v;
END $$;

CREATE OR REPLACE FUNCTION public.chat_grupo_crear(p_nombre text, p_miembros uuid[])
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE yo uuid := onprem_datos.chat_exigir_usuario(); v uuid; n text := btrim(COALESCE(p_nombre, '')); u uuid; nombres text;
BEGIN
  IF n = '' OR length(n) > 80 THEN RAISE EXCEPTION 'Escriba un nombre de grupo (máx. 80 caracteres)' USING ERRCODE = '22023'; END IF;
  INSERT INTO onprem_datos.chat_conversaciones (tipo, nombre, creado_por) VALUES ('grupo', n, yo) RETURNING id INTO v;
  INSERT INTO onprem_datos.chat_miembros (conv_id, user_id, admin) VALUES (v, yo, true);
  FOREACH u IN ARRAY COALESCE(p_miembros, '{}') LOOP
    IF u <> yo AND onprem_datos.chat_usuario_valido(u) THEN
      INSERT INTO onprem_datos.chat_miembros (conv_id, user_id) VALUES (v, u) ON CONFLICT DO NOTHING;
    END IF;
  END LOOP;
  SELECT string_agg(onprem_datos.chat_nombre(user_id), ', ' ORDER BY onprem_datos.chat_nombre(user_id)) INTO nombres
  FROM onprem_datos.chat_miembros WHERE conv_id = v AND user_id <> yo;
  PERFORM onprem_datos.chat_sistema(v, yo, onprem_datos.chat_nombre(yo) || ' creó el grupo «' || n || '»'
    || CASE WHEN nombres IS NULL THEN '' ELSE ' con ' || nombres END);
  RETURN v;
END $$;

-- Cualquier miembro renombra o agrega; quitar a otros solo el administrador del grupo.
CREATE OR REPLACE FUNCTION public.chat_grupo_editar(p_conv uuid, p_nombre text DEFAULT NULL, p_agregar uuid[] DEFAULT NULL, p_quitar uuid[] DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE yo uuid := onprem_datos.chat_exigir_miembro(p_conv); c record; n text := btrim(COALESCE(p_nombre, '')); u uuid;
  agregados text[] := '{}'; quitados text[] := '{}';
BEGIN
  SELECT * INTO c FROM onprem_datos.chat_conversaciones WHERE id = p_conv;
  IF c.tipo <> 'grupo' THEN RETURN jsonb_build_object('success', false, 'error', 'Solo los grupos se editan'); END IF;
  IF COALESCE(array_length(p_quitar, 1), 0) > 0
     AND NOT (SELECT admin FROM onprem_datos.chat_miembros WHERE conv_id = p_conv AND user_id = yo) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Solo el administrador del grupo puede quitar miembros');
  END IF;
  IF length(n) > 80 THEN RETURN jsonb_build_object('success', false, 'error', 'Máximo 80 caracteres'); END IF;
  IF n <> '' AND n IS DISTINCT FROM c.nombre THEN
    UPDATE onprem_datos.chat_conversaciones SET nombre = n WHERE id = p_conv;
    PERFORM onprem_datos.chat_sistema(p_conv, yo, onprem_datos.chat_nombre(yo) || ' cambió el nombre a «' || n || '»');
  END IF;
  FOREACH u IN ARRAY COALESCE(p_agregar, '{}') LOOP
    IF onprem_datos.chat_usuario_valido(u) AND NOT EXISTS (SELECT 1 FROM onprem_datos.chat_miembros WHERE conv_id = p_conv AND user_id = u) THEN
      INSERT INTO onprem_datos.chat_miembros (conv_id, user_id, leido_hasta)
      VALUES (p_conv, u, COALESCE((SELECT max(id) FROM onprem_datos.chat_mensajes WHERE conv_id = p_conv), 0));
      agregados := agregados || onprem_datos.chat_nombre(u);
    END IF;
  END LOOP;
  FOREACH u IN ARRAY COALESCE(p_quitar, '{}') LOOP
    IF u <> yo AND EXISTS (SELECT 1 FROM onprem_datos.chat_miembros WHERE conv_id = p_conv AND user_id = u) THEN
      quitados := quitados || onprem_datos.chat_nombre(u);
      DELETE FROM onprem_datos.chat_miembros WHERE conv_id = p_conv AND user_id = u;
    END IF;
  END LOOP;
  IF cardinality(agregados) > 0 THEN
    PERFORM onprem_datos.chat_sistema(p_conv, yo, onprem_datos.chat_nombre(yo) || ' agregó a ' || array_to_string(agregados, ', '));
  END IF;
  IF cardinality(quitados) > 0 THEN
    PERFORM onprem_datos.chat_sistema(p_conv, yo, onprem_datos.chat_nombre(yo) || ' quitó a ' || array_to_string(quitados, ', '));
  END IF;
  RETURN jsonb_build_object('success', true);
END $$;

CREATE OR REPLACE FUNCTION public.chat_grupo_salir(p_conv uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE yo uuid := onprem_datos.chat_exigir_miembro(p_conv); era_admin boolean;
BEGIN
  IF (SELECT tipo FROM onprem_datos.chat_conversaciones WHERE id = p_conv) <> 'grupo' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Solo se puede salir de un grupo');
  END IF;
  PERFORM onprem_datos.chat_sistema(p_conv, yo, onprem_datos.chat_nombre(yo) || ' salió del grupo');
  DELETE FROM onprem_datos.chat_miembros WHERE conv_id = p_conv AND user_id = yo RETURNING admin INTO era_admin;
  IF NOT EXISTS (SELECT 1 FROM onprem_datos.chat_miembros WHERE conv_id = p_conv) THEN
    DELETE FROM onprem_datos.chat_conversaciones WHERE id = p_conv;       -- grupo vacío
  ELSIF era_admin AND NOT EXISTS (SELECT 1 FROM onprem_datos.chat_miembros WHERE conv_id = p_conv AND admin) THEN
    UPDATE onprem_datos.chat_miembros SET admin = true
    WHERE conv_id = p_conv AND user_id = (SELECT user_id FROM onprem_datos.chat_miembros WHERE conv_id = p_conv ORDER BY unido_at LIMIT 1);
  END IF;
  RETURN jsonb_build_object('success', true);
END $$;

-- Mensajes: los últimos 80, los posteriores a p_desde_id (nuevos) o los anteriores a p_antes_id (historial).
DROP FUNCTION IF EXISTS public.chat_conversacion(uuid, bigint, bigint);
CREATE OR REPLACE FUNCTION public.chat_conversacion(p_conv uuid, p_desde_id bigint DEFAULT NULL, p_antes_id bigint DEFAULT NULL, p_marcar boolean DEFAULT true)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE yo uuid := onprem_datos.chat_exigir_miembro(p_conv); c record; msgs jsonb; ult bigint;
BEGIN
  SELECT * INTO c FROM onprem_datos.chat_conversaciones WHERE id = p_conv;
  SELECT max(id) INTO ult FROM onprem_datos.chat_mensajes WHERE conv_id = p_conv;
  IF p_antes_id IS NULL AND p_marcar THEN
    UPDATE onprem_datos.chat_miembros SET leido_hasta = ult
    WHERE conv_id = p_conv AND user_id = yo AND leido_hasta < COALESCE(ult, 0);
    IF FOUND THEN PERFORM onprem_datos.chat_avisar(p_conv, 'leido', jsonb_build_object('de', yo, 'hasta', ult)); END IF;
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'de', x.de, 'autor', onprem_datos.chat_nombre(x.de), 'mio', x.de = yo,
      'tipo', x.tipo, 'creado_at', x.creado_at, 'eliminado', x.eliminado_at IS NOT NULL,
      'texto', CASE WHEN x.eliminado_at IS NULL THEN x.texto END,
      'adjunto', CASE WHEN x.eliminado_at IS NULL THEN x.adjunto END) ORDER BY x.id), '[]'::jsonb) INTO msgs
  FROM (SELECT * FROM onprem_datos.chat_mensajes m WHERE m.conv_id = p_conv
          AND (p_desde_id IS NULL OR m.id > p_desde_id) AND (p_antes_id IS NULL OR m.id < p_antes_id)
        ORDER BY CASE WHEN p_desde_id IS NULL THEN -m.id ELSE m.id END
        LIMIT CASE WHEN p_desde_id IS NULL THEN 80 ELSE 200 END) x;
  RETURN jsonb_build_object(
    'conv', jsonb_build_object('id', c.id, 'tipo', c.tipo, 'nombre', c.nombre),
    'mensajes', msgs,
    'hay_mas', p_desde_id IS NULL AND jsonb_array_length(msgs) = 80,
    'hay_mas_nuevos', p_desde_id IS NOT NULL AND jsonb_array_length(msgs) = 200,
    'miembros', (SELECT jsonb_agg(jsonb_build_object('id', m.user_id, 'nombre', onprem_datos.chat_nombre(m.user_id), 'admin', m.admin,
        'leido_hasta', m.leido_hasta, 'en_linea', COALESCE(p.visto_at > now() - interval '90 seconds', false))
        ORDER BY m.user_id = yo, onprem_datos.chat_nombre(m.user_id))
      FROM onprem_datos.chat_miembros m LEFT JOIN onprem_datos.chat_presencia p ON p.user_id = m.user_id WHERE m.conv_id = p_conv));
END $$;

CREATE OR REPLACE FUNCTION public.chat_enviar(p_conv uuid, p_texto text DEFAULT NULL, p_adjunto jsonb DEFAULT NULL, p_tipo text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE yo uuid := onprem_datos.chat_exigir_miembro(p_conv); t text := NULLIF(btrim(COALESCE(p_texto, '')), ''); v bigint;
  v_tipo text := COALESCE(p_tipo, CASE WHEN p_adjunto IS NULL THEN 'texto' ELSE 'adjunto' END); adj jsonb;
BEGIN
  IF v_tipo NOT IN ('texto', 'adjunto', 'pantalla', 'llamada') THEN RETURN jsonb_build_object('success', false, 'error', 'Tipo de mensaje no válido'); END IF;
  IF length(t) > 4000 THEN RETURN jsonb_build_object('success', false, 'error', 'Máximo 4 000 caracteres'); END IF;
  IF v_tipo IN ('pantalla', 'llamada') AND t NOT IN ('inicio', 'fin') THEN RETURN jsonb_build_object('success', false, 'error', 'Aviso no válido'); END IF;
  IF v_tipo = 'texto' AND t IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'Escriba un mensaje'); END IF;
  IF v_tipo = 'adjunto' THEN
    -- El archivo debe estar ya subido a la carpeta de esta conversación (las políticas de Storage lo exigen)
    SELECT jsonb_build_object('path', o.name, 'nombre', left(COALESCE(NULLIF(p_adjunto->>'nombre', ''), 'archivo'), 200),
      'tipo', left(COALESCE(o.metadata->>'mimetype', p_adjunto->>'tipo', 'application/octet-stream'), 120),
      'tamano', COALESCE((o.metadata->>'size')::bigint, (p_adjunto->>'tamano')::bigint),
      'ancho', (p_adjunto->>'ancho')::int, 'alto', (p_adjunto->>'alto')::int) INTO adj
    FROM storage.objects o
    WHERE o.bucket_id = 'chat' AND o.name = p_adjunto->>'path' AND split_part(o.name, '/', 1) = p_conv::text;
    IF adj IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'El archivo no se subió correctamente'); END IF;
  END IF;
  IF (SELECT count(*) FROM onprem_datos.chat_mensajes WHERE de = yo AND creado_at > now() - interval '1 minute') >= 40 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Demasiados mensajes seguidos; espere un momento');
  END IF;
  INSERT INTO onprem_datos.chat_mensajes (conv_id, de, tipo, texto, adjunto) VALUES (p_conv, yo, v_tipo, t, adj) RETURNING id INTO v;
  UPDATE onprem_datos.chat_miembros SET leido_hasta = v WHERE conv_id = p_conv AND user_id = yo;
  PERFORM onprem_datos.chat_avisar(p_conv, 'nuevo', jsonb_build_object('id', v, 'de', yo));
  RETURN jsonb_build_object('success', true, 'id', v);
END $$;

CREATE OR REPLACE FUNCTION public.chat_eliminar(p_id bigint)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE yo uuid := onprem_datos.chat_exigir_usuario(); m record;
BEGIN
  SELECT * INTO m FROM onprem_datos.chat_mensajes WHERE id = p_id;
  IF m.id IS NULL OR m.de <> yo OR m.tipo NOT IN ('texto', 'adjunto') OR m.eliminado_at IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Solo puede eliminar sus propios mensajes');
  END IF;
  UPDATE onprem_datos.chat_mensajes SET eliminado_at = now() WHERE id = p_id;
  PERFORM onprem_datos.chat_avisar(m.conv_id, 'eliminado', jsonb_build_object('id', p_id, 'de', yo));
  -- El archivo lo borra la app con la API de Storage (Storage no permite borrar sus filas desde SQL)
  RETURN jsonb_build_object('success', true, 'archivo', m.adjunto->>'path');
END $$;

-- ¿p_user es miembro de p_conv? (solo lo pregunta un miembro; lo usa quien comparte pantalla antes de enviar la oferta)
CREATE OR REPLACE FUNCTION public.chat_es_miembro_de(p_conv uuid, p_user uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM onprem_datos.chat_exigir_miembro(p_conv);
  RETURN EXISTS (SELECT 1 FROM onprem_datos.chat_miembros WHERE conv_id = p_conv AND user_id = p_user);
END $$;
REVOKE ALL ON FUNCTION public.chat_es_miembro_de(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_es_miembro_de(uuid, uuid) TO authenticated;

-- Versiones anteriores (v1)
DROP FUNCTION IF EXISTS public.chat_conversacion(uuid, bigint);
DROP FUNCTION IF EXISTS public.chat_enviar(uuid, text);

REVOKE ALL ON FUNCTION public.chat_latido(text), public.chat_abrir_directo(uuid), public.chat_grupo_crear(text, uuid[]),
  public.chat_grupo_editar(uuid, text, uuid[], uuid[]), public.chat_grupo_salir(uuid), public.chat_conversacion(uuid, bigint, bigint, boolean),
  public.chat_enviar(uuid, text, jsonb, text), public.chat_eliminar(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_latido(text), public.chat_abrir_directo(uuid), public.chat_grupo_crear(text, uuid[]),
  public.chat_grupo_editar(uuid, text, uuid[], uuid[]), public.chat_grupo_salir(uuid), public.chat_conversacion(uuid, bigint, bigint, boolean),
  public.chat_enviar(uuid, text, jsonb, text), public.chat_eliminar(bigint) TO authenticated;

-- Storage: bucket privado «chat» (25 MB por archivo); carpeta = id de conversación; solo sus miembros suben y leen.
INSERT INTO storage.buckets (id, name, public, file_size_limit) VALUES ('chat', 'chat', false, 26214400)
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = 26214400;
DROP POLICY IF EXISTS onprem_chat_subir ON storage.objects;
CREATE POLICY onprem_chat_subir ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'chat' AND public.chat_es_miembro(split_part(name, '/', 1)));
DROP POLICY IF EXISTS onprem_chat_leer ON storage.objects;
CREATE POLICY onprem_chat_leer ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'chat' AND public.chat_es_miembro(split_part(name, '/', 1)));

DROP POLICY IF EXISTS onprem_chat_borrar ON storage.objects;
CREATE POLICY onprem_chat_borrar ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'chat' AND owner_id = auth.uid()::text);

-- Realtime privado: «chat-u:<yo>» solo lo escucha su dueño; «chat-c:<conversación>» lo usan sus miembros.
DROP POLICY IF EXISTS onprem_chat_escuchar ON realtime.messages;
CREATE POLICY onprem_chat_escuchar ON realtime.messages FOR SELECT TO authenticated
  USING (realtime.topic() = 'chat-u:' || auth.uid()::text
      OR (realtime.topic() LIKE 'chat-c:%' AND public.chat_es_miembro(substr(realtime.topic(), 8))));
DROP POLICY IF EXISTS onprem_chat_emitir ON realtime.messages;
CREATE POLICY onprem_chat_emitir ON realtime.messages FOR INSERT TO authenticated
  WITH CHECK (realtime.topic() LIKE 'chat-c:%' AND public.chat_es_miembro(substr(realtime.topic(), 8)));

COMMIT;
NOTIFY pgrst, 'reload schema';

-- Pase de sesión para el chat desde el WMS: el servidor del WMS (con la sesión del WMS ya verificada) busca por correo
-- al usuario activo del TMS y firma un token de 1 h para él. Solo el rol de servicio puede consultar.
CREATE OR REPLACE FUNCTION public.chat_pase_usuario(p_correo text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object('id', u.id, 'email', u.email)
  FROM auth.users u
  WHERE lower(u.email) = lower(btrim(p_correo)) AND u.deleted_at IS NULL AND onprem_datos.chat_usuario_valido(u.id)
  LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.chat_pase_usuario(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.chat_pase_usuario(text) TO service_role;
