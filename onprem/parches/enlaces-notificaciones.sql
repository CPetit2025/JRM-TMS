-- Notificaciones de Fallas y OT que abren el registro exacto (?falla=<id>, ?ot=<id>) en vez de la lista.
-- No toca los disparadores ni las filas: notif_list arma el enlace al leer, con el id que ya está en dedupe_key
-- (fal-<uuid>, fal-sla-<uuid>, ot-<uuid>-<estado>). Sirve también para las notificaciones ya emitidas.
-- Mismas direcciones que src/lib/mantenimiento-links.ts. Idempotente. Para la nube haría falta una migración propia.
BEGIN;

CREATE OR REPLACE FUNCTION public.notif_link_detalle(p_link text, p_key text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE
    WHEN p_link = '/mantenimiento/fallas' AND p_key ~ '^fal-(sla-)?[0-9a-f-]{36}'
      THEN p_link || '?falla=' || substring(p_key from '^fal-(?:sla-)?([0-9a-f-]{36})')
    WHEN p_link = '/mantenimiento/gestor-ot' AND p_key ~ '^ot-[0-9a-f-]{36}'
      THEN p_link || '?ot=' || substring(p_key from '^ot-([0-9a-f-]{36})')
    ELSE p_link END
$$;

DO $$
DECLARE def text; nuevo text;
BEGIN
  def := pg_get_functiondef('public.notif_list(text, integer)'::regprocedure);
  IF def LIKE '%notif_link_detalle%' THEN RETURN; END IF;
  nuevo := replace(def, '''link'', link,', '''link'', public.notif_link_detalle(link, dedupe_key),');
  IF nuevo = def THEN RAISE EXCEPTION 'enlaces-notificaciones: notif_list cambió de forma; revisar el parche'; END IF;
  EXECUTE nuevo;
  RAISE NOTICE 'enlaces-notificaciones: notif_list abre el registro exacto';
END $$;

COMMIT;
