-- Chat interno (on-prem): burbuja flotante con los usuarios del TMS en línea y mensajes directos entre ellos.
-- Datos en onprem_datos (no los borra la copia de producción); la app solo usa estas funciones (SECURITY DEFINER).
--   chat_latido(p_ruta)          : marca al usuario en línea (cada 30 s desde el panel) y devuelve contactos y no leídos.
--   chat_conversacion(p_con, ...) : mensajes con una persona (los recibidos quedan leídos).
--   chat_enviar(p_para, p_texto)  : envía un mensaje (máx. 2 000 caracteres; destinatario activo).
-- «En línea» = latido en los últimos 90 s. Conductores y robots no aparecen como contactos (no usan el panel).
BEGIN;

CREATE SCHEMA IF NOT EXISTS onprem_datos;
REVOKE ALL ON SCHEMA onprem_datos FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS onprem_datos.chat_presencia (
  user_id  uuid PRIMARY KEY,
  ruta     text,
  desde_at timestamptz NOT NULL DEFAULT now(),   -- inicio de la sesión actual (se renueva tras 90 s sin latido)
  visto_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS onprem_datos.chat_mensajes (
  id        bigserial PRIMARY KEY,
  de        uuid NOT NULL,
  para      uuid NOT NULL,
  texto     text NOT NULL CHECK (length(btrim(texto)) BETWEEN 1 AND 2000),
  creado_at timestamptz NOT NULL DEFAULT now(),
  leido_at  timestamptz,
  CHECK (de <> para)
);
CREATE INDEX IF NOT EXISTS chat_mensajes_par_idx ON onprem_datos.chat_mensajes (least(de, para), greatest(de, para), id DESC);
CREATE INDEX IF NOT EXISTS chat_mensajes_no_leidos_idx ON onprem_datos.chat_mensajes (para) WHERE leido_at IS NULL;

-- Usuario del panel: perfil activo que no es conductor ni robot
CREATE OR REPLACE FUNCTION onprem_datos.chat_usuario_valido(p_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM public.profiles p LEFT JOIN public.roles r ON r.id = p.role_id
                 WHERE p.id = p_id AND p.is_active AND COALESCE(r.name, '') NOT IN ('Conductor', 'robot'))
$$;

CREATE OR REPLACE FUNCTION public.chat_latido(p_ruta text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE yo uuid := auth.uid(); r jsonb;
BEGIN
  IF yo IS NULL OR NOT onprem_datos.chat_usuario_valido(yo) THEN
    RAISE EXCEPTION 'Chat disponible solo para usuarios activos del TMS' USING ERRCODE = '42501';
  END IF;
  INSERT INTO onprem_datos.chat_presencia AS c (user_id, ruta) VALUES (yo, left(p_ruta, 200))
  ON CONFLICT (user_id) DO UPDATE SET ruta = excluded.ruta, visto_at = now(),
    desde_at = CASE WHEN c.visto_at < now() - interval '90 seconds' THEN now() ELSE c.desde_at END;

  WITH u AS (
    SELECT p.id, btrim(concat_ws(' ', NULLIF(btrim(p.first_name), ''), NULLIF(btrim(p.last_name), ''))) nombre, p.username,
      r.name rol, p.area, c.visto_at, c.desde_at, c.visto_at > now() - interval '90 seconds' en_linea
    FROM public.profiles p LEFT JOIN public.roles r ON r.id = p.role_id
    LEFT JOIN onprem_datos.chat_presencia c ON c.user_id = p.id
    WHERE p.is_active AND p.id <> yo AND COALESCE(r.name, '') NOT IN ('Conductor', 'robot')),
  ult AS (
    SELECT DISTINCT ON (otro) otro, m.id, m.texto, m.creado_at, m.de = yo AS mio
    FROM (SELECT CASE WHEN m.de = yo THEN m.para ELSE m.de END otro, m.* FROM onprem_datos.chat_mensajes m
          WHERE m.de = yo OR m.para = yo) m
    ORDER BY otro, m.id DESC),
  nl AS (SELECT de, count(*) n FROM onprem_datos.chat_mensajes WHERE para = yo AND leido_at IS NULL GROUP BY de)
  SELECT jsonb_build_object(
    'yo', yo,
    'en_linea', (SELECT count(*) FROM u WHERE en_linea),
    'no_leidos', COALESCE((SELECT sum(n) FROM nl), 0),
    'ultimo_recibido', (SELECT max(id) FROM onprem_datos.chat_mensajes WHERE para = yo),
    'contactos', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'id', u.id, 'nombre', COALESCE(NULLIF(u.nombre, ''), u.username, 'Usuario'), 'rol', u.rol, 'area', u.area,
        'en_linea', COALESCE(u.en_linea, false), 'visto_at', u.visto_at, 'desde_at', CASE WHEN u.en_linea THEN u.desde_at END,
        'no_leidos', COALESCE(nl.n, 0),
        'ultimo', CASE WHEN ult.id IS NULL THEN NULL ELSE jsonb_build_object('texto', left(ult.texto, 120), 'creado_at', ult.creado_at, 'mio', ult.mio) END)
      ORDER BY COALESCE(nl.n, 0) > 0 DESC, COALESCE(u.en_linea, false) DESC, ult.id DESC NULLS LAST, u.nombre)
      FROM u LEFT JOIN nl ON nl.de = u.id LEFT JOIN ult ON ult.otro = u.id), '[]'::jsonb))
  INTO r;
  RETURN r;
END $$;

-- Mensajes con una persona: los últimos 100, o los posteriores a p_desde_id (para ir agregando).
CREATE OR REPLACE FUNCTION public.chat_conversacion(p_con uuid, p_desde_id bigint DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE yo uuid := auth.uid(); r jsonb;
BEGIN
  IF yo IS NULL OR NOT onprem_datos.chat_usuario_valido(yo) THEN
    RAISE EXCEPTION 'Chat disponible solo para usuarios activos del TMS' USING ERRCODE = '42501';
  END IF;
  UPDATE onprem_datos.chat_mensajes SET leido_at = now() WHERE para = yo AND de = p_con AND leido_at IS NULL;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'mio', de = yo, 'texto', texto, 'creado_at', creado_at,
           'leido_at', leido_at) ORDER BY id), '[]'::jsonb) INTO r
  FROM (SELECT * FROM onprem_datos.chat_mensajes m
        WHERE least(m.de, m.para) = least(yo, p_con) AND greatest(m.de, m.para) = greatest(yo, p_con)
          AND (p_desde_id IS NULL OR m.id > p_desde_id)
        ORDER BY m.id DESC LIMIT 100) x;
  RETURN jsonb_build_object('mensajes', r,
    -- Hasta dónde leyó la otra persona (para las marcas de leído de lo ya mostrado)
    'leido_hasta', (SELECT max(id) FROM onprem_datos.chat_mensajes WHERE de = yo AND para = p_con AND leido_at IS NOT NULL));
END $$;

CREATE OR REPLACE FUNCTION public.chat_enviar(p_para uuid, p_texto text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE yo uuid := auth.uid(); t text := btrim(COALESCE(p_texto, '')); v_id bigint;
BEGIN
  IF yo IS NULL OR NOT onprem_datos.chat_usuario_valido(yo) THEN
    RAISE EXCEPTION 'Chat disponible solo para usuarios activos del TMS' USING ERRCODE = '42501';
  END IF;
  IF p_para IS NULL OR p_para = yo OR NOT onprem_datos.chat_usuario_valido(p_para) THEN
    RETURN jsonb_build_object('success', false, 'error', 'El destinatario no es un usuario activo del TMS');
  END IF;
  IF t = '' THEN RETURN jsonb_build_object('success', false, 'error', 'Escriba un mensaje'); END IF;
  IF length(t) > 2000 THEN RETURN jsonb_build_object('success', false, 'error', 'Máximo 2 000 caracteres'); END IF;
  -- Freno de abuso: hasta 30 mensajes por minuto
  IF (SELECT count(*) FROM onprem_datos.chat_mensajes WHERE de = yo AND creado_at > now() - interval '1 minute') >= 30 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Demasiados mensajes seguidos; espere un momento');
  END IF;
  INSERT INTO onprem_datos.chat_mensajes (de, para, texto) VALUES (yo, p_para, t) RETURNING id INTO v_id;
  RETURN jsonb_build_object('success', true, 'id', v_id);
END $$;

REVOKE ALL ON FUNCTION public.chat_latido(text), public.chat_conversacion(uuid, bigint), public.chat_enviar(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_latido(text), public.chat_conversacion(uuid, bigint), public.chat_enviar(uuid, text) TO authenticated;

COMMIT;
NOTIFY pgrst, 'reload schema';
