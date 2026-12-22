-- Control de tercerizaciones (on-prem). Idempotente. SOLO LECTURA: función nueva, no cambia ninguna existente ni datos.
-- Cruza cada solicitud de tercerización con la ruta que realmente la atendió (unidad, flete pactado, estado) y lista los
-- viajes de tercero que se programaron sin solicitud. RODTOBER y demás transportistas con tarifario propio no se listan:
-- su precio ya está fijado y no requiere cotización de Compras.
BEGIN;

CREATE OR REPLACE FUNCTION public.outsourcing_control() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $fn$
DECLARE v_routes jsonb; v_without jsonb; v_from timestamptz;
BEGIN
 IF NOT is_active_tms_user() THEN RAISE EXCEPTION 'Sin acceso'; END IF;
 SELECT min(created_at) INTO v_from FROM transport_outsourcing;
 SELECT coalesce(jsonb_agg(jsonb_build_object(
   'request_id',o.request_id,'reference_freight',nullif(t.cost_breakdown->>'freight_total','')::numeric,
   'dispatch_id',d.id,'dispatch_number',d.dispatch_number,'status',d.status,'modalidad',d.modalidad,
   'carrier',c.business_name,'tariff',coalesce(c.uses_freight_tariff,false),'plate',d.vehicle_plate,
   'driver',coalesce(nullif(d.tercero_conductor,''),d.driver_name),'freight',d.freight_cost,
   'scheduled_at',d.scheduled_departure,'registered_at',d.created_at,
   'stops',(SELECT count(*) FROM dispatch_requests x WHERE x.dispatch_id=d.id),
   'resources',(SELECT coalesce(jsonb_agg(jsonb_build_object('service',u.concept,'provider',u.provider_name,'status',u.status,
       'amount',coalesce(u.actual_pen,u.planned_pen))),'[]') FROM transport_unloading_costs u
     WHERE u.transport_request_id=o.request_id AND u.concept IN ('MONTACARGAS','GRUA','STOCKA','ESTIBA','OTROS'))
 )),'[]') INTO v_routes
 FROM transport_outsourcing o JOIN transport_requests t ON t.id=o.request_id
 LEFT JOIN LATERAL (SELECT d.* FROM dispatch_requests r JOIN dispatches d ON d.id=r.dispatch_id
   WHERE r.transport_request_id=o.request_id AND d.status<>'CANCELADO' ORDER BY d.created_at DESC LIMIT 1) d ON true
 LEFT JOIN carriers c ON c.id=d.carrier_id
 WHERE outsourcing_can_read(o.request_id);

 SELECT coalesce(jsonb_agg(jsonb_build_object('dispatch_id',d.id,'dispatch_number',d.dispatch_number,'carrier',c.business_name,
   'plate',d.vehicle_plate,'freight',d.freight_cost,'scheduled_at',d.scheduled_departure,'status',d.status,
   'requests',(SELECT string_agg(t.request_number,', ' ORDER BY t.request_number) FROM dispatch_requests r JOIN transport_requests t ON t.id=r.transport_request_id WHERE r.dispatch_id=d.id)
  ) ORDER BY d.scheduled_departure DESC),'[]') INTO v_without
 FROM dispatches d LEFT JOIN carriers c ON c.id=d.carrier_id
 WHERE v_from IS NOT NULL AND d.modalidad='TERCERO' AND d.status<>'CANCELADO' AND NOT coalesce(c.uses_freight_tariff,false)
  AND d.scheduled_departure>=v_from AND can_access_site(d.site_id)
  AND (has_tms_read_permission('despacho') OR has_tms_read_permission('compras-tercerizaciones') OR has_tms_read_permission('compras-aprobar')
   OR has_tms_read_permission('control-presupuestal') OR has_tms_read_permission('cierre-economico'))
  AND NOT EXISTS(SELECT 1 FROM dispatch_requests r JOIN transport_outsourcing o ON o.request_id=r.transport_request_id WHERE r.dispatch_id=d.id);
 RETURN jsonb_build_object('since',v_from,'routes',v_routes,'without_request',v_without);
END $fn$;
ALTER FUNCTION public.outsourcing_control() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.outsourcing_control() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.outsourcing_control() TO authenticated, service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
