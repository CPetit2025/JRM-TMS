-- Liberación operativa de unidades (30-11-2026). Sin área de mantenimiento, las OT y fallas generadas por el checklist
-- dejaban unidades NO APTAS sin que nadie pudiera destrabarlas.
-- A. check_asset_eligibility: una OT solo bloquea si sacó la unidad de servicio (iniciada, terminada, en verificación o
--    con indisponibilidad abierta) o si, aún sin iniciar, es emergencia o viene de falla crítica / checklist No apto.
--    Una OT planificada sin iniciar (preventivo, observación leve «Regular») ya no impide programar.
-- B. release_unit_for_operation: el Administrador, el Jefe de Distribución o quien tenga mantenimiento-liberacion libera
--    la unidad en un paso, con motivo obligatorio: cancela las OT sin iniciar que la bloquean, cierra las fallas que la
--    bloquean (críticas y checklist No apto) y la pasa a DISPONIBLE. Nunca toca una OT ya iniciada.
-- Parte de la definición viva en producción de check_asset_eligibility; solo cambia el bloque de OT abierta.
BEGIN;

CREATE OR REPLACE FUNCTION public.check_asset_eligibility(p_plate text, p_context text DEFAULT 'RELEASE'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_vehicle          public.vehicles%ROWTYPE;
  v_motives          jsonb := '[]'::jsonb;
  v_observations     jsonb := '[]'::jsonb;
  v_open_wo          int;
  v_open_faults      int;
  v_active_dispatch  int;
  v_overdue_plans    int;
  v_soat             date;
  v_rt               date;
  v_insurance        date;
  v_expired_other    int;
  v_status           text;
BEGIN
  PERFORM public.security_assert_vehicle(p_plate);
  IF p_context NOT IN ('RELEASE', 'DISPATCH', 'OPERATION') THEN
    RAISE EXCEPTION 'Contexto de elegibilidad inválido: %', p_context;
  END IF;

  SELECT * INTO v_vehicle FROM public.vehicles WHERE plate = p_plate;
  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'status', 'NO_APTO', 'eligible', false,
      'motives', jsonb_build_array('Vehículo no encontrado'),
      'observations', '[]'::jsonb, 'checks', '{}'::jsonb);
  END IF;

  -- Bloqueo administrativo
  IF COALESCE(v_vehicle.is_blocked, false) THEN
    v_motives := v_motives || jsonb_build_array(
      'Bloqueo administrativo activo: ' || COALESCE(v_vehicle.block_reason, 'sin motivo registrado'));
  END IF;

  -- Para despachar, la unidad debe estar DISPONIBLE
  IF p_context = 'DISPATCH' AND v_vehicle.status IS DISTINCT FROM 'DISPONIBLE' THEN
    v_motives := v_motives || jsonb_build_array('Unidad no está DISPONIBLE (estado actual: ' || COALESCE(v_vehicle.status, 'N/D') || ')');
  END IF;

  -- OT que saca la unidad de servicio: trabajo iniciado (en proceso, terminada o en verificación, o con
  -- indisponibilidad abierta) o, aún sin iniciar, por emergencia, falla crítica o checklist pre-uso No apto.
  -- Una OT planificada sin iniciar (preventivo, observación leve) no impide operar.
  SELECT count(*) INTO v_open_wo
  FROM public.maintenance_work_orders w
  WHERE w.vehicle_id = v_vehicle.id
    AND w.status NOT IN ('CERRADA', 'CANCELADA')
    AND (w.status IN ('EN_PROCESO', 'TERMINADA', 'VALIDACION') OR w.downtime_start IS NOT NULL OR w.order_type = 'EMERGENCIA'
         OR EXISTS (SELECT 1 FROM public.maintenance_requests r WHERE r.work_order_id = w.id
                    AND (r.severity = 'CRITICA' OR (r.preuse_operation_id IS NOT NULL AND r.severity IN ('ALTA', 'MEDIA')))));
  IF v_open_wo > 0 THEN
    v_motives := v_motives || jsonb_build_array(v_open_wo || ' orden(es) de trabajo en ejecución o por falla que impide operar');
  END IF;

  -- Falla crítica no resuelta (solicitudes/fallas del backlog)
  SELECT count(*) INTO v_open_faults
  FROM public.maintenance_requests
  WHERE vehicle_plate = p_plate
    AND upper(translate(severity, 'Íí', 'Ii')) = 'CRITICA'
    AND status NOT IN ('CERRADA', 'DESCARTADA', 'CONVERTIDA_OT');
  IF v_open_faults > 0 THEN
    v_motives := v_motives || jsonb_build_array(v_open_faults || ' falla(s) crítica(s) sin resolver');
  END IF;
  -- Checklist pre-uso No apto: la unidad espera la revisión de mantenimiento
  IF EXISTS (SELECT 1 FROM public.maintenance_requests WHERE vehicle_plate = p_plate AND preuse_operation_id IS NOT NULL
      AND severity IN ('ALTA', 'MEDIA') AND status NOT IN ('CERRADA', 'DESCARTADA', 'CONVERTIDA_OT')) THEN
    v_motives := v_motives || jsonb_build_array('Checklist pre-uso No apto: falla pendiente de revisión de mantenimiento');
  END IF;

  -- Preventivo vencido (km, horas o fecha) según la proyección oficial
  SELECT count(*) INTO v_overdue_plans
  FROM public.vw_maintenance_projections
  WHERE vehicle_plate = p_plate AND alert_status = 'VENCIDO';
  IF v_overdue_plans > 0 THEN
    v_motives := v_motives || jsonb_build_array(v_overdue_plans || ' mantenimiento(s) preventivo(s) vencido(s)');
  END IF;

  -- Documentos: el registro en vehicle_documents prevalece sobre los campos del vehículo
  SELECT max(expiration_date) INTO v_soat FROM public.vehicle_documents
  WHERE COALESCE(vehicle_plate, (SELECT plate FROM public.vehicles WHERE id = vehicle_documents.vehicle_id)) = p_plate
    AND document_type = 'SOAT' AND COALESCE(is_active, true);
  v_soat := COALESCE(v_soat, v_vehicle.soat_expiration);

  SELECT max(expiration_date) INTO v_rt FROM public.vehicle_documents
  WHERE COALESCE(vehicle_plate, (SELECT plate FROM public.vehicles WHERE id = vehicle_documents.vehicle_id)) = p_plate
    AND document_type = 'REVISION_TECNICA' AND COALESCE(is_active, true);
  v_rt := COALESCE(v_rt, v_vehicle.technical_review_expiration);

  SELECT max(expiration_date) INTO v_insurance FROM public.vehicle_documents
  WHERE COALESCE(vehicle_plate, (SELECT plate FROM public.vehicles WHERE id = vehicle_documents.vehicle_id)) = p_plate
    AND document_type = 'POLIZA_SEGURO' AND COALESCE(is_active, true);

  -- Equipos no vehiculares (montacargas, apiladores, transpaletas) no requieren SOAT ni RT
  IF v_vehicle.type NOT IN ('MONTACARGAS', 'APILADOR', 'TRANSPALETA') THEN
    IF v_soat IS NULL OR v_soat < CURRENT_DATE THEN
      v_motives := v_motives || jsonb_build_array('SOAT vencido o no registrado');
    ELSIF v_soat <= CURRENT_DATE + 15 THEN
      v_observations := v_observations || jsonb_build_array('SOAT vence el ' || to_char(v_soat, 'DD/MM/YYYY'));
    END IF;

    IF v_rt IS NULL OR v_rt < CURRENT_DATE THEN
      v_motives := v_motives || jsonb_build_array('Revisión técnica vencida o no registrada');
    ELSIF v_rt <= CURRENT_DATE + 15 THEN
      v_observations := v_observations || jsonb_build_array('Revisión técnica vence el ' || to_char(v_rt, 'DD/MM/YYYY'));
    END IF;
  END IF;

  IF v_insurance IS NULL THEN
    v_observations := v_observations || jsonb_build_array('Póliza de seguro no registrada');
  ELSIF v_insurance < CURRENT_DATE THEN
    v_motives := v_motives || jsonb_build_array('Póliza de seguro vencida');
  ELSIF v_insurance <= CURRENT_DATE + 15 THEN
    v_observations := v_observations || jsonb_build_array('Póliza de seguro vence el ' || to_char(v_insurance, 'DD/MM/YYYY'));
  END IF;

  SELECT count(*) INTO v_expired_other FROM public.vehicle_documents
  WHERE COALESCE(vehicle_plate, (SELECT plate FROM public.vehicles WHERE id = vehicle_documents.vehicle_id)) = p_plate
    AND document_type NOT IN ('SOAT', 'REVISION_TECNICA', 'POLIZA_SEGURO')
    AND COALESCE(is_active, true) AND expiration_date < CURRENT_DATE;
  IF v_expired_other > 0 THEN
    v_observations := v_observations || jsonb_build_array(v_expired_other || ' documento(s) adicional(es) vencido(s)');
  END IF;

  -- Lecturas de uso
  IF v_vehicle.type IN ('MONTACARGAS', 'APILADOR', 'TRANSPALETA') THEN
    IF COALESCE(v_vehicle.current_hours, 0) <= 0 THEN
      v_observations := v_observations || jsonb_build_array('Horómetro sin registrar');
    END IF;
  ELSIF COALESCE(v_vehicle.current_odometer, 0) <= 0 THEN
    v_observations := v_observations || jsonb_build_array('Odómetro sin registrar');
  END IF;

  -- Viaje activo (no aplica cuando la transición la origina el propio flujo de despacho)
  IF p_context <> 'OPERATION' THEN
    SELECT count(*) INTO v_active_dispatch
    FROM public.dispatches
    WHERE vehicle_plate = p_plate
      AND status NOT IN ('CERRADO', 'LIQUIDADO', 'CANCELADO', 'RETORNO_COMPLETADO', 'CIERRE_OPERATIVO');
    IF v_active_dispatch > 0 THEN
      v_motives := v_motives || jsonb_build_array('Tiene un viaje/despacho activo');
    END IF;
  END IF;

  v_status := CASE
    WHEN jsonb_array_length(v_motives) > 0 THEN 'NO_APTO'
    WHEN jsonb_array_length(v_observations) > 0 THEN 'APTO_CON_OBSERVACION'
    ELSE 'APTO' END;

  RETURN jsonb_build_object(
    'status', v_status,
    'eligible', v_status <> 'NO_APTO',
    'motives', v_motives,
    'observations', v_observations,
    'vehicle_status', v_vehicle.status,
    'checks', jsonb_build_object(
      'no_admin_block', NOT COALESCE(v_vehicle.is_blocked, false),
      'no_open_work_orders', v_open_wo = 0,
      'no_critical_faults', v_open_faults = 0,
      'no_overdue_preventive', v_overdue_plans = 0,
      'soat_ok', v_vehicle.type IN ('MONTACARGAS', 'APILADOR', 'TRANSPALETA') OR (v_soat IS NOT NULL AND v_soat >= CURRENT_DATE),
      'rt_ok', v_vehicle.type IN ('MONTACARGAS', 'APILADOR', 'TRANSPALETA') OR (v_rt IS NOT NULL AND v_rt >= CURRENT_DATE),
      'insurance_ok', v_insurance IS NULL OR v_insurance >= CURRENT_DATE,
      'no_active_dispatch', COALESCE(v_active_dispatch, 0) = 0
    )
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.release_unit_for_operation(p_plate text, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_actor   uuid := auth.uid();
  v_vehicle public.vehicles%ROWTYPE;
  v_tag     text;
  v_running text;
  v_ots     text;
  v_reqs    int;
  v_res     jsonb;
  v_elig    jsonb;
  w         record;
BEGIN
  IF v_actor IS NOT NULL AND NOT public.has_tms_permission('mantenimiento-liberacion') THEN
    RETURN jsonb_build_object('success', false, 'error',
      'Solo el Administrador, el Jefe de Distribución o quien tenga el permiso de liberación puede liberar la unidad');
  END IF;
  IF length(trim(COALESCE(p_reason, ''))) < 5 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Indique el motivo de la liberación (mínimo 5 caracteres)');
  END IF;
  PERFORM public.security_assert_vehicle(p_plate, true);
  SELECT * INTO v_vehicle FROM public.vehicles WHERE plate = p_plate FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Vehículo no encontrado: ' || p_plate);
  END IF;

  v_tag := 'Liberada para operar por ' || COALESCE((SELECT NULLIF(trim(concat_ws(' ', first_name, last_name)), '')
             FROM public.profiles WHERE id = v_actor), 'sistema') || ': ' || trim(p_reason);

  -- Una OT ya iniciada se termina y se cierra en el Gestor de OT (Cerrar y liberar)
  SELECT string_agg(ot_code || ' (' || status || ')', ', ') INTO v_running
  FROM public.maintenance_work_orders
  WHERE vehicle_id = v_vehicle.id AND status NOT IN ('CERRADA', 'CANCELADA')
    AND (status IN ('EN_PROCESO', 'TERMINADA', 'VALIDACION') OR downtime_start IS NOT NULL);
  IF v_running IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error',
      'Tiene OT ya iniciada: ' || v_running || '. Termínela y ciérrela en el Gestor de OT (Cerrar y liberar).');
  END IF;

  -- OT sin iniciar que bloquean (mismo criterio que check_asset_eligibility); las fallas vuelven al backlog
  FOR w IN
    SELECT o.id, o.ot_code FROM public.maintenance_work_orders o
    WHERE o.vehicle_id = v_vehicle.id AND o.status IN ('BORRADOR', 'APROBADA', 'PROGRAMADA', 'EN_ESPERA')
      AND (o.order_type = 'EMERGENCIA' OR EXISTS (SELECT 1 FROM public.maintenance_requests r WHERE r.work_order_id = o.id
           AND (r.severity = 'CRITICA' OR (r.preuse_operation_id IS NOT NULL AND r.severity IN ('ALTA', 'MEDIA')))))
    FOR UPDATE
  LOOP
    PERFORM public.work_order_wait_close(w.id, v_actor);
    UPDATE public.maintenance_work_orders SET status = 'CANCELADA', cancel_reason = v_tag WHERE id = w.id;
    v_ots := concat_ws(', ', v_ots, w.ot_code);
  END LOOP;

  -- Fallas que bloquean: críticas y checklist No apto (incluye las que volvieron del backlog al cancelar su OT)
  WITH c AS (
    UPDATE public.maintenance_requests SET status = 'CERRADA', closed_at = now(), notes = concat_ws(' | ', notes, v_tag)
    WHERE vehicle_plate = p_plate AND status NOT IN ('CERRADA', 'DESCARTADA', 'CONVERTIDA_OT')
      AND (upper(translate(severity, 'Íí', 'Ii')) = 'CRITICA' OR (preuse_operation_id IS NOT NULL AND severity IN ('ALTA', 'MEDIA')))
    RETURNING 1)
  SELECT count(*) INTO v_reqs FROM c;

  -- Estado de la unidad (el cierre de la falla del checklist ya pudo dejarla DISPONIBLE)
  SELECT * INTO v_vehicle FROM public.vehicles WHERE id = v_vehicle.id;
  IF v_vehicle.status IN ('OBSERVADA', 'BLOQUEADA', 'MANTENIMIENTO') THEN
    v_res := public.transition_vehicle_status(p_plate, 'DISPONIBLE', v_tag, v_actor, jsonb_build_object('liberacion_operativa', true));
    IF NOT COALESCE((v_res->>'success')::boolean, false) THEN
      RAISE EXCEPTION 'No se pudo liberar %: %', p_plate, COALESCE(v_res->>'error', 'sin detalle');
    END IF;
  END IF;

  v_elig := public.check_asset_eligibility(p_plate, 'DISPATCH');
  RETURN jsonb_build_object('success', true,
    'message', CASE WHEN v_elig->>'status' = 'NO_APTO'
                    THEN p_plate || ' liberada de mantenimiento, pero aún no se puede programar: '
                         || (SELECT string_agg(value, '; ') FROM jsonb_array_elements_text(v_elig->'motives'))
                    ELSE p_plate || ' liberada: ya se puede programar' END,
    'ots_canceladas', v_ots, 'fallas_cerradas', v_reqs, 'eligibility', v_elig);
END $$;
REVOKE ALL ON FUNCTION public.release_unit_for_operation(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.release_unit_for_operation(text, text) TO authenticated, service_role;

COMMIT;
