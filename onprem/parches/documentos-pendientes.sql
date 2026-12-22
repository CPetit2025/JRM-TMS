-- Parche on-prem: lista única de documentos pendientes (22-dic-2026). Reemplaza en pantalla a «Pendientes de cierre» y a
-- «Documentación pendiente»: cada servicio sale una sola vez, en el primer paso que le falta, con un responsable.
--  1 asignar número · 2 subir guía firmada · 3 validar entrega · 4 completar otro documento · 5 resolver cierre · 6 cargo físico
-- Solo lectura. Las reglas siguen siendo las de settlement_checklist (el Packing List es obligatorio en toda entrega) y cada
-- acción conserva su función y su permiso. Un servicio reprogramado o anulado desde su cierre (NO_ATENDIDO) no se pide.
BEGIN;

CREATE OR REPLACE FUNCTION public.documentos_pendientes()
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_doc boolean; v_val boolean; v_desp boolean; v_hoy date := (now() AT TIME ZONE 'America/Lima')::date; v_res jsonb;
BEGIN
  PERFORM public.security_assert_active_session();
  v_doc := public.has_tms_permission('documentario');
  v_desp := public.has_tms_permission('despacho');
  -- Valida y resuelve quien puede hacerlo en delivery_can_review
  v_val := EXISTS (SELECT 1 FROM public.profiles p JOIN public.roles r ON r.id = p.role_id
    WHERE p.id = auth.uid() AND p.is_active AND (r.name = 'Supervisor de Transporte' OR r.permissions ? 'entregas-validacion'));
  IF NOT (v_val OR public.has_tms_read_permission('documentario') OR public.has_tms_read_permission('despacho')) THEN
    RAISE EXCEPTION 'Sin permiso para ver los documentos pendientes' USING ERRCODE = '42501'; END IF;

  WITH cargo AS (
    SELECT g.dispatch_id did, g.request_id rid, count(*) n FROM onprem_datos.guia_doc g
    WHERE g.retorno_estado = 'PENDIENTE' AND g.dispatch_id IS NOT NULL AND g.request_id IS NOT NULL GROUP BY 1, 2),
  base AS (
    SELECT dr.dispatch_id did, dr.transport_request_id rid, d.status dst, d.dispatch_number, d.vehicle_plate, d.modalidad,
      coalesce(nullif(d.driver_name, ''), d.tercero_conductor) conductor, to_jsonb(d)->>'tercero_placa' tercero_placa,
      ((coalesce(d.departure_time, d.start_odometer_at, d.tercero_salida_at, d.scheduled_departure)) AT TIME ZONE 'America/Lima')::date fecha,
      d.status IN ('CIERRE_OPERATIVO', 'RETORNO_COMPLETADO', 'ENTREGADO', 'LIQUIDADO', 'CERRADO') cerrado,
      dc.status dcs, dc.missing dcm, dc.service_kind dck, coalesce(c.state, 'PENDIENTE') conf, v.id rev,
      CASE WHEN d.status IN ('CIERRE_OPERATIVO', 'RETORNO_COMPLETADO', 'ENTREGADO', 'LIQUIDADO', 'CERRADO') THEN coalesce(cg.n, 0) ELSE 0 END cargo
    FROM public.dispatch_requests dr JOIN public.dispatches d ON d.id = dr.dispatch_id
    LEFT JOIN public.documentary_closures dc ON dc.dispatch_id = dr.dispatch_id AND dc.request_id = dr.transport_request_id
    LEFT JOIN public.delivery_conformities c ON c.dispatch_id = dr.dispatch_id AND c.request_id = dr.transport_request_id
    LEFT JOIN LATERAL (SELECT x.id FROM public.transport_request_reviews x WHERE x.dispatch_id = dr.dispatch_id
      AND x.request_id = dr.transport_request_id AND x.status = 'PENDIENTE' ORDER BY x.id DESC LIMIT 1) v ON true
    LEFT JOIN cargo cg ON cg.did = dr.dispatch_id AND cg.rid = dr.transport_request_id
    WHERE d.status NOT IN ('CANCELADO', 'PROGRAMADO') AND coalesce(dr.status, '') NOT IN ('CANCELADO', 'RETIRADO', 'NO_ATENDIDO')
      AND public.can_access_site(d.site_id)),
  cand AS (
    SELECT b.*, CASE WHEN NOT b.cerrado THEN '{"missing": []}'::jsonb
        WHEN b.dst = 'CERRADO' THEN jsonb_build_object('kind', b.dck, 'missing', CASE WHEN b.dcs <> 'COMPLETO' THEN b.dcm ELSE '[]'::jsonb END)
        ELSE public.settlement_checklist(b.did, b.rid) END cl
    FROM base b
    WHERE b.conf IN ('RECIBIDA', 'OBSERVADA', 'RECHAZADA') OR b.rev IS NOT NULL OR b.cargo > 0 OR (b.cerrado AND b.dcs IS DISTINCT FROM 'COMPLETO')),
  num AS (
    SELECT c.*, coalesce(c.cl->'missing', '[]'::jsonb) falta, coalesce(c.cl->>'kind', c.dck) kind,
      (SELECT coalesce(array_agg(DISTINCT coalesce(public.guia_doc_key(n.k), n.k)), '{}') FROM (  -- T001-00007111 y T001-7111 son la misma
        SELECT g.guia k FROM onprem_datos.guia_doc g WHERE g.request_id = c.rid
        UNION ALL SELECT upper(btrim(r.document_number)) FROM public.dispatch_document_references r
          WHERE r.dispatch_id = c.did AND r.request_id = c.rid AND r.doc_type IN ('GUIA_REMISION', 'NOTA_DESPACHO')
        UNION ALL SELECT upper(btrim(x.document_number)) FROM public.dispatch_documents x
          WHERE x.dispatch_id = c.did AND x.transport_request_id = c.rid AND x.voided_at IS NULL
            AND x.doc_type IN ('GUIA_REMISION', 'NOTA_DESPACHO') AND nullif(btrim(x.document_number), '') IS NOT NULL) n) guias
    FROM cand c),
  paso AS (
    SELECT n.*, CASE
      WHEN n.falta ? 'DECISION_RECHAZO' THEN 5
      WHEN n.conf = 'RECIBIDA' THEN 3
      WHEN n.conf IN ('OBSERVADA', 'RECHAZADA') THEN 2
      WHEN n.falta ?| ARRAY['GUIA_O_NOTA', 'GUIA_REMISION', 'NOTA_DESPACHO'] THEN CASE WHEN cardinality(n.guias) = 0 THEN 1 ELSE 2 END
      WHEN jsonb_array_length(n.falta) > 0 THEN 4
      WHEN n.rev IS NOT NULL THEN 5
      WHEN n.cargo > 0 THEN 6 END paso
    FROM num n)
  SELECT jsonb_build_object('puede_documentos', v_doc, 'puede_validar', v_val, 'puede_despacho', v_desp,
    'filas', coalesce(jsonb_agg(jsonb_build_object(
      'dispatch_id', p.did, 'request_id', p.rid, 'viaje', p.dispatch_number, 'estado_viaje', p.dst, 'solicitud', t.request_number,
      'fecha', p.fecha, 'dias', greatest(v_hoy - p.fecha, 0), 'paso', p.paso, 'tipo', p.kind,
      'ot', nullif(btrim(ct.code), ''), 'cliente', coalesce(nullif(btrim(cl.business_name), ''), (SELECT c2.business_name FROM public.clients c2 WHERE c2.id = t.client_id),
        (SELECT su.business_name FROM public.suppliers su WHERE su.id = t.supplier_id), nullif(btrim(t.pickup_customer), ''), t.requester_name),
      'distrito', upper(CASE WHEN t.request_type = 'RECOJO' THEN t.pickup_district ELSE t.delivery_district END),
      'direccion', CASE WHEN t.request_type = 'RECOJO' THEN t.pickup_address ELSE t.delivery_address END,
      'placa', nullif(upper(btrim(CASE WHEN p.modalidad = 'TERCERO' THEN coalesce(nullif(p.tercero_placa, ''), p.vehicle_plate) ELSE p.vehicle_plate END)), 'EXTERNO'),
      'conductor', p.conductor, 'conformidad', p.conf, 'revision_id', p.rev, 'cargo', p.cargo, 'guias', to_jsonb(p.guias),
      -- request_ot_funding_guard no deja darla por entregada sin la aprobación de su OC, OS o RQ: se avisa antes de intentarlo
      'sin_aprobacion', t.contract_id IS NULL AND t.request_type IN ('RECOJO', 'TRASLADO') AND (NOT public.is_reference_transport(t) OR t.approved_at IS NULL
        OR t.approved_by IS NULL OR coalesce(t.operational_approved_pen, 0) < coalesce(t.service_cost, 0) + coalesce(t.unloading_estimate_pen, 0)),
      'faltantes', p.falta, 'faltantes_texto', (SELECT coalesce(jsonb_agg(public.guia_doc_faltante_texto(m)), '[]'::jsonb) FROM jsonb_array_elements_text(p.falta) m))
      ORDER BY p.fecha DESC NULLS LAST, p.dispatch_number DESC, t.request_number), '[]'::jsonb))
  INTO v_res
  FROM paso p JOIN public.transport_requests t ON t.id = p.rid
  LEFT JOIN public.contracts ct ON ct.id = t.contract_id LEFT JOIN public.clients cl ON cl.id = ct.client_id
  WHERE p.paso IS NOT NULL;
  RETURN v_res;
END $function$;

ALTER FUNCTION public.documentos_pendientes() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.documentos_pendientes() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.documentos_pendientes() TO authenticated, service_role;
NOTIFY pgrst, 'reload schema';

COMMIT;
