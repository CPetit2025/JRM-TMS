-- El almacén recibe una solicitud nueva solo cuando Despacho confirmó su contenido: así el picking no empieza con la OT
-- madre por defecto. Lo que el WMS ya conoce (p_known_ids) se le sigue informando. Con la regla apagada nada cambia.
-- Idempotente.
DO $$
DECLARE v_def text := pg_get_functiondef('public.wms_feed_solicitudes(text,uuid[])'::regprocedure); v_new text;
BEGIN
  IF v_def LIKE '%request_content_state%' THEN RETURN; END IF;
  v_new := regexp_replace(v_def, '(''REPROGRAMADA'',\s*''OBSERVADA''\))(\s*\)\s*\), ''\[\]''::jsonb\);)',
    E'\\1\n           AND CASE WHEN r.created_at >= public.request_content_from()\n                    THEN public.request_content_state(r.id)->>''state'' IS DISTINCT FROM ''POR_CONFIRMAR'' ELSE true END\\2');
  IF v_new = v_def THEN RAISE EXCEPTION 'wms_feed_solicitudes cambió: revise el parche'; END IF;
  EXECUTE v_new;
END $$;

DO $$
DECLARE v_def text := pg_get_functiondef('public.request_content_notify()'::regprocedure);
BEGIN
  IF v_def LIKE '%El almacén la recibe%' THEN RETURN; END IF;
  EXECUTE replace(v_def, 'format(''Confirme qué se despacha en %s'', NEW.request_number)', 'format(''Confirme qué se despacha en %s. El almacén la recibe después'', NEW.request_number)');
END $$;
