-- Asistente de Flota (on-prem, por reglas, sin IA). Idempotente; se vuelve a aplicar tras cada copia.
-- Usa el motor de elegibilidad (check_asset_eligibility) para decir, unidad por unidad, qué impide programarla y qué
-- hacer. NO libera solo: tras una OT o un bloqueo, liberar es decisión del Jefe de Distribución (fase 7,
-- transition_vehicle_status / release_unit_for_operation, permiso mantenimiento-liberacion). El asistente vigila,
-- avisa en la campana y deja la acción a un clic con confirmación.
--   asistente_flota_estado()  : lista para la pantalla (solo usuarios con permisos de flota/mantenimiento/despacho).
--   asistente_flota_revisar() : pg_cron cada 15 min; avisos con dedupe diario por unidad.
BEGIN;

INSERT INTO public.notif_reglas (evento, categoria, descripcion, severidad, permisos, al_solicitante)
VALUES ('ASISTENTE_FLOTA', 'MANTENIMIENTO', 'Asistente de Flota: unidades detenidas que se pueden liberar o resolver', 'warn',
        ARRAY['mantenimiento-liberacion'], false)
ON CONFLICT (evento) DO NOTHING;  -- respeta ajustes de destinatarios hechos por un administrador

-- Diagnóstico de una unidad (interno): motor + OT abiertas + acciones sugeridas.
CREATE OR REPLACE FUNCTION public.asistente_flota_unidad(p_plate text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v public.vehicles%ROWTYPE; e jsonb; c jsonb; ots jsonb; iniciadas int; acciones jsonb := '[]'::jsonb;
  mant boolean; link_unidad text; motivos jsonb; elegible boolean;
BEGIN
  SELECT * INTO v FROM public.vehicles WHERE plate = p_plate;
  IF NOT FOUND THEN RETURN NULL; END IF;
  e := public.check_asset_eligibility(p_plate, 'RELEASE');
  c := COALESCE(e->'checks', '{}'::jsonb);
  -- Una unidad en ruta no está «detenida»: el viaje activo no cuenta como motivo para el asistente.
  SELECT COALESCE(jsonb_agg(m.value), '[]'::jsonb) INTO motivos
    FROM jsonb_array_elements_text(COALESCE(e->'motives', '[]'::jsonb)) m WHERE m.value <> 'Tiene un viaje/despacho activo';
  elegible := jsonb_array_length(motivos) = 0;
  link_unidad := '/mantenimiento/flota/' || p_plate;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('ot', COALESCE(w.ot_number, w.ot_code), 'estado', w.status,
           'tipo', w.order_type, 'descripcion', left(w.description, 120),
           'iniciada', (w.status IN ('EN_PROCESO', 'TERMINADA', 'VALIDACION') OR w.downtime_start IS NOT NULL),
           -- mismo criterio que check_asset_eligibility para «OT que impide operar»
           'bloquea', (w.status IN ('EN_PROCESO', 'TERMINADA', 'VALIDACION') OR w.downtime_start IS NOT NULL
                       OR w.order_type = 'EMERGENCIA' OR EXISTS (SELECT 1 FROM public.maintenance_requests q
                         WHERE q.work_order_id = w.id AND (q.severity = 'CRITICA'
                           OR (q.preuse_operation_id IS NOT NULL AND q.severity IN ('ALTA', 'MEDIA'))))))
           ORDER BY w.created_at), '[]'::jsonb),
         count(*) FILTER (WHERE w.status IN ('EN_PROCESO', 'TERMINADA', 'VALIDACION') OR w.downtime_start IS NOT NULL)
    INTO ots, iniciadas
  FROM public.maintenance_work_orders w
  WHERE w.vehicle_id = v.id AND w.status NOT IN ('CERRADA', 'CANCELADA');

  mant := (c->>'no_open_work_orders') = 'false' OR (c->>'no_critical_faults') = 'false'
          OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(e->'motives') m WHERE m.value LIKE 'Checklist pre-uso%');

  IF mant AND iniciadas > 0 THEN
    acciones := acciones || jsonb_build_object('tipo', 'CERRAR_OT', 'etiqueta', 'Terminar y cerrar la OT iniciada',
      'detalle', 'Hay trabajo en curso: se cierra en el Gestor de OT con «Cerrar y liberar».', 'link', '/mantenimiento/gestor-ot');
  ELSIF mant THEN
    acciones := acciones || jsonb_build_object('tipo', 'LIBERAR', 'etiqueta', 'Liberar para operar',
      'detalle', 'Cancela las OT sin iniciar y cierra las fallas que la detienen. Úselo si la unidad fue revisada y está apta.',
      'link', NULL);
    acciones := acciones || jsonb_build_object('tipo', 'VER_OT', 'etiqueta', 'Ejecutar la OT',
      'detalle', 'Si la falla debe repararse: aprobar, ejecutar y cerrar la OT.', 'link', '/mantenimiento/gestor-ot');
  END IF;
  IF (c->>'no_overdue_preventive') = 'false' THEN
    acciones := acciones || jsonb_build_object('tipo', 'PREVENTIVO', 'etiqueta', 'Programar preventivo',
      'detalle', 'Generar y cerrar la OT del preventivo vencido.', 'link', '/mantenimiento/preventivos');
  END IF;
  IF (c->>'soat_ok') = 'false' OR (c->>'rt_ok') = 'false' OR (c->>'insurance_ok') = 'false' THEN
    acciones := acciones || jsonb_build_object('tipo', 'DOCUMENTOS', 'etiqueta', 'Registrar documentos',
      'detalle', 'Cargar el SOAT, la revisión técnica o la póliza vigente.', 'link', '/mantenimiento/documentos');
  END IF;
  IF (c->>'no_admin_block') = 'false' THEN
    acciones := acciones || jsonb_build_object('tipo', 'BLOQUEO', 'etiqueta', 'Revisar bloqueo administrativo',
      'detalle', COALESCE(v.block_reason, 'Bloqueo sin motivo registrado.'), 'link', link_unidad);
  END IF;
  IF elegible AND v.status IN ('OBSERVADA', 'BLOQUEADA', 'MANTENIMIENTO') THEN
    acciones := acciones || jsonb_build_object('tipo', 'DEVOLVER', 'etiqueta', 'Devolver a DISPONIBLE',
      'detalle', 'El motor ya no encuentra motivos: falta la verificación del Jefe de Distribución.', 'link', NULL);
  END IF;

  RETURN jsonb_build_object('placa', p_plate, 'tipo', v.type, 'estado', v.status,
    'aptitud', e->>'status', 'elegible', elegible, 'en_ruta', (c->>'no_active_dispatch') = 'false',
    'motivos', motivos, 'observaciones', COALESCE(e->'observations', '[]'::jsonb),
    'ots', ots, 'acciones', acciones, 'mantenimiento', mant, 'link', link_unidad);
END $$;
REVOKE ALL ON FUNCTION public.asistente_flota_unidad(text) FROM PUBLIC, anon, authenticated;

-- Lista para la pantalla: unidades que no se pueden programar o que siguen detenidas.
CREATE OR REPLACE FUNCTION public.asistente_flota_estado()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r record; d jsonb; filas jsonb := '[]'::jsonb; total int := 0; fuera int := 0;
BEGIN
  IF NOT (public.is_tms_admin() OR public.has_tms_permission('mantenimiento-flota') OR public.has_tms_permission('mantenimiento')
          OR public.has_tms_permission('mantenimiento-liberacion') OR public.has_tms_permission('flota')
          OR public.has_tms_permission('despacho')) THEN
    RAISE EXCEPTION 'Sin permiso para el Asistente de Flota' USING ERRCODE = '42501';
  END IF;
  FOR r IN SELECT plate FROM public.vehicles WHERE COALESCE(is_active, true)
             AND COALESCE(status, '') <> 'FUERA_DE_SERVICIO' ORDER BY plate LOOP
    BEGIN
      d := public.asistente_flota_unidad(r.plate);
    EXCEPTION WHEN insufficient_privilege THEN
      fuera := fuera + 1; CONTINUE;  -- unidad fuera del alcance del usuario (security_assert_vehicle)
    END;
    total := total + 1;
    IF d IS NOT NULL AND (NOT (d->>'elegible')::boolean OR d->>'estado' IN ('OBSERVADA', 'BLOQUEADA', 'MANTENIMIENTO')) THEN
      filas := filas || d;
    END IF;
  END LOOP;
  -- Sin ninguna unidad a su alcance no se puede decir «todo bien»: la pantalla oculta el bloque.
  IF total = 0 AND fuera > 0 THEN RAISE EXCEPTION 'Sin acceso a las unidades' USING ERRCODE = '42501'; END IF;
  RETURN jsonb_build_object('generado', now(), 'unidades', total, 'detenidas', jsonb_array_length(filas),
    'puede_liberar', public.is_tms_admin() OR public.has_tms_permission('mantenimiento-liberacion'),
    'filas', filas);
END $$;
REVOKE ALL ON FUNCTION public.asistente_flota_estado() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.asistente_flota_estado() TO authenticated;

-- Revisión periódica (pg_cron): avisa en la campana, una vez por día y unidad, lo que se puede resolver ya.
CREATE OR REPLACE FUNCTION public.asistente_flota_revisar()
RETURNS int LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r record; d jsonb; n int := 0; hoy text := to_char(now() AT TIME ZONE 'America/Lima', 'YYYY-MM-DD');
  docs int := 0; prev int := 0; otros int := 0; disp_no int := 0;
BEGIN
  IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'Solo el proceso programado ejecuta la revisión' USING ERRCODE = '42501'; END IF;
  FOR r IN SELECT plate FROM public.vehicles WHERE COALESCE(is_active, true) AND COALESCE(status, '') <> 'FUERA_DE_SERVICIO' LOOP
    BEGIN
      d := public.asistente_flota_unidad(r.plate);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'asistente_flota_revisar %: %', r.plate, SQLERRM; CONTINUE;  -- una unidad con error no frena a las demás
    END;
    CONTINUE WHEN d IS NULL;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(d->'acciones') a WHERE a->>'tipo' = 'LIBERAR') THEN
      IF public.notif_emit('ASISTENTE_FLOTA', 'asistente-flota:' || r.plate || ':liberar:' || hoy,
           r.plate || ' detenida: se puede liberar o reparar',
           (SELECT string_agg(m, '; ') FROM jsonb_array_elements_text(d->'motivos') m)
             || '. Si ya fue revisada, libérela desde el Asistente de Flota; si no, ejecute la OT.',
           '/mantenimiento#asistente-flota', NULL) IS NOT NULL THEN n := n + 1; END IF;
    ELSIF EXISTS (SELECT 1 FROM jsonb_array_elements(d->'acciones') a WHERE a->>'tipo' = 'DEVOLVER') THEN
      IF public.notif_emit('ASISTENTE_FLOTA', 'asistente-flota:' || r.plate || ':devolver:' || hoy,
           r.plate || ' ya cumple para operar',
           'Sigue ' || (d->>'estado') || ' pero el motor no encuentra motivos. Verifíquela y devuélvala a DISPONIBLE.',
           '/mantenimiento#asistente-flota', NULL) IS NOT NULL THEN n := n + 1; END IF;
    ELSIF d->>'estado' = 'DISPONIBLE' AND NOT (d->>'elegible')::boolean THEN  -- en ruta no cuenta (ver asistente_flota_unidad)
      disp_no := disp_no + 1;
      IF EXISTS (SELECT 1 FROM jsonb_array_elements(d->'acciones') a WHERE a->>'tipo' = 'DOCUMENTOS') THEN docs := docs + 1; END IF;
      IF EXISTS (SELECT 1 FROM jsonb_array_elements(d->'acciones') a WHERE a->>'tipo' = 'PREVENTIVO') THEN prev := prev + 1; END IF;
      IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(d->'acciones') a WHERE a->>'tipo' IN ('PREVENTIVO', 'DOCUMENTOS')) THEN otros := otros + 1; END IF;
    END IF;
  END LOOP;
  -- Resumen diario desde las 07:00 de Lima: unidades que figuran DISPONIBLE pero el motor no deja programar.
  IF disp_no > 0 AND extract(hour FROM now() AT TIME ZONE 'America/Lima') >= 7 THEN
    IF public.notif_emit('ASISTENTE_FLOTA', 'asistente-flota:resumen:' || hoy,
         disp_no || ' unidad(es) DISPONIBLE que no se pueden programar',
         concat_ws(' · ', CASE WHEN prev > 0 THEN prev || ' con preventivo vencido' END,
                          CASE WHEN docs > 0 THEN docs || ' con SOAT, revisión técnica o póliza vencidos o sin registrar' END,
                          CASE WHEN otros > 0 THEN otros || ' por otros motivos' END)
           || '. Detalle y acciones en el Asistente de Flota.',
         '/mantenimiento#asistente-flota', NULL) IS NOT NULL THEN n := n + 1; END IF;
  END IF;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.asistente_flota_revisar() FROM PUBLIC, anon, authenticated;

SELECT cron.schedule('asistente-flota', '*/15 * * * *', $c$SELECT public.asistente_flota_revisar()$c$);

COMMIT;
