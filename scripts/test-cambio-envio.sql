-- Cambio de la forma de envío (migración 20261231803000) contra la base LOCAL. Todo termina en ROLLBACK: no deja datos.
-- Uso: docker exec -i supabase-db psql -U supabase_admin -d postgres -X -q -At < scripts/test-cambio-envio.sql
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TEMP TABLE k AS SELECT t.id, t.contract_id, t.site_id, t.request_number, o.id st,
 (SELECT u.id FROM profiles u JOIN roles r ON r.id=u.role_id WHERE r.name='Supervisor de Despacho' AND u.is_active LIMIT 1) despacho,
 (SELECT u.id FROM profiles u JOIN roles r ON r.id=u.role_id WHERE r.name='Supervisor de Transporte' AND u.is_active LIMIT 1) transporte
 FROM transport_requests t JOIN contract_budgets b ON b.contract_id=t.contract_id AND b.concept='PARTIDA_TRANSPORTE' AND b.balance_pen>200
 JOIN transport_outsourcing o ON o.request_id=t.id
 WHERE t.status='APROBADA' AND NOT EXISTS (SELECT 1 FROM dispatch_requests d WHERE d.transport_request_id=t.id) ORDER BY t.created_at DESC LIMIT 1;
CREATE FUNCTION pg_temp.como(u uuid) RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claim.sub',u::text,true), set_config('request.jwt.claims',json_build_object('sub',u,'role','authenticated')::text,true); SELECT NULL::void $$;
CREATE FUNCTION pg_temp.ok(c boolean, m text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF c IS NOT TRUE THEN RAISE EXCEPTION 'FALLA: %', m; END IF; RAISE NOTICE 'ok: %', m; END $$;
CREATE FUNCTION pg_temp.estado(r uuid) RETURNS text LANGUAGE sql AS $$ SELECT status FROM transport_requests WHERE id=r $$;
CREATE FUNCTION pg_temp.reserva(c uuid) RETURNS numeric LANGUAGE sql AS $$ SELECT reserved_pen FROM contract_budgets WHERE contract_id=c AND concept='PARTIDA_TRANSPORTE' $$;
DO $$ DECLARE k k%ROWTYPE; r jsonb; q jsonb; f text; d uuid; r0 numeric; persona jsonb; encomienda jsonb; ruta uuid; n0 int;
BEGIN
 SELECT * INTO k FROM k; PERFORM pg_temp.ok(k.id IS NOT NULL AND k.despacho IS NOT NULL AND k.transporte IS NOT NULL,'hay solicitud y usuarios: '||coalesce(k.request_number,'ninguna'));
 r0:=pg_temp.reserva(k.contract_id); f:='ruta/'||k.transporte||'/prueba.pdf';
 INSERT INTO storage.objects(bucket_id,name) VALUES('outsourcing',f);
 persona:=jsonb_build_object('kind','PERSONAL','reason','La unidad del tercero no llegó','shipped_at',now()-interval '1 hour','details',jsonb_build_object('name','Persona de Prueba','document','12345678','phone','999888777','role','Montaje'));
 encomienda:=jsonb_build_object('kind','ENCOMIENDA','reason','Se envió por agencia a provincia','shipped_at',now()-interval '1 hour','cost',85.50,'receipt',f,'details',jsonb_build_object('name','Agencia Prueba','tracking','G-123','ruc','20123456789'));
 PERFORM pg_temp.como(k.despacho);
 PERFORM pg_temp.ok(NOT (shipment_change(k.id,persona)->>'success')::boolean,'Supervisor de Despacho no cambia el envío');
 PERFORM pg_temp.ok((shipment_change_context(k.id)->>'success')::boolean AND NOT (shipment_change_context(k.id)->>'can_change')::boolean,'Despacho solo consulta');
 PERFORM pg_temp.como(k.transporte);
 q:=shipment_change_context(k.id); PERFORM pg_temp.ok((q->>'can_change')::boolean AND q->>'locked' IS NULL,'Transporte puede cambiarlo');
 PERFORM pg_temp.ok(shipment_change(k.id,persona-'reason')->>'error' ILIKE '%motivo%','pide motivo');
 PERFORM pg_temp.ok(shipment_change(k.id,jsonb_set(persona,'{details,document}','""'))->>'error' ILIKE '%DNI%','pide DNI');
 PERFORM pg_temp.ok(shipment_change(k.id,persona||jsonb_build_object('shipped_at',now()+interval '1 day'))->>'error' ILIKE '%futura%','no acepta fecha futura');
 PERFORM pg_temp.ok(shipment_change(k.id,persona||'{"cost":20}')->>'error' ILIKE '%comprobante%','gasto con comprobante');
 PERFORM pg_temp.ok(shipment_change(k.id,encomienda-'receipt')->>'error' ILIKE '%comprobante%','encomienda con comprobante');
 PERFORM pg_temp.ok(shipment_change(k.id,encomienda||'{"receipt":"ruta/otro/x.pdf"}')->>'error' ILIKE '%comprobante%','no acepta un archivo ajeno');
 PERFORM pg_temp.ok(shipment_change(k.id,encomienda||'{"cost":999999}')->>'error' ILIKE '%saldo%','respeta el saldo de la partida');
 PERFORM pg_temp.ok(pg_temp.estado(k.id)='APROBADA' AND pg_temp.reserva(k.contract_id)=r0,'un rechazo no deja cambios');

 -- 1. Personal JRM sin costo; el almacén no la liberó: queda registrada y avisa
 DELETE FROM request_wms_release_overrides WHERE transport_request_id=k.id;
 UPDATE request_wms_status SET status='PENDIENTE' WHERE transport_request_id=k.id;
 r:=shipment_change(k.id,persona); PERFORM pg_temp.ok((r->>'success')::boolean,'registra personal JRM: '||coalesce(r->>'error',r->>'label'));
 SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
 d:=(r->>'dispatch_id')::uuid; RAISE NOTICE 'aviso: %', r->>'warning';
 IF wms_release_mode()='BLOQUEAR' AND (wms_release_gate(k.id)->>'required')::boolean THEN PERFORM pg_temp.ok(r->>'warning' ILIKE '%almac%','sin liberación del almacén no sale'); END IF;
 PERFORM pg_temp.ok(pg_temp.estado(k.id)='ASIGNADA' AND pg_temp.reserva(k.contract_id)=r0,'sin costo no toca la partida');
 PERFORM pg_temp.ok((SELECT x->'shipment'->>'kind'='PERSONAL' FROM jsonb_array_elements(outsourcing_control()->'routes') x WHERE x->>'request_id'=k.id::text),'Tercerizaciones ve la forma real');
 PERFORM pg_temp.ok(NOT (shipment_change(k.id,persona)->>'success')::boolean,'no se registra dos veces');
 PERFORM pg_temp.ok((shipment_change_void(k.id,'Se registró por error')->>'success')::boolean AND pg_temp.estado(k.id)='APROBADA','se anula y vuelve a aprobada');
 PERFORM pg_temp.ok((SELECT voided_at IS NOT NULL FROM request_shipment_changes WHERE dispatch_id=d),'queda anulada en el historial');

 -- 2. Encomienda con costo, liberada por el almacén: sale y reserva la partida
 INSERT INTO request_wms_status(transport_request_id,status,released_at,reported_at,wms_snapshot_at) VALUES(k.id,'LIBERADO',now(),now(),now())
  ON CONFLICT (transport_request_id) DO UPDATE SET status='LIBERADO',released_at=now();
 r:=shipment_change(k.id,encomienda); PERFORM pg_temp.ok((r->>'success')::boolean AND r->>'warning' IS NULL,'registra encomienda y su salida: '||coalesce(r->>'error',r->>'warning',r->>'label'));
 SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
 d:=(r->>'dispatch_id')::uuid;
 PERFORM pg_temp.ok(pg_temp.reserva(k.contract_id)=r0+85.50,'reserva 85.50 en la partida');
 PERFORM pg_temp.ok((SELECT count(*)=1 AND sum(amount_pen)=85.50 AND min(provider_ruc)='20123456789' FROM contract_services WHERE dispatch_id=d),'un solo cargo en la OT con su proveedor');
 PERFORM pg_temp.ok((SELECT status='EN_CURSO' AND tercero_salida_at IS NOT NULL FROM dispatches WHERE id=d),'el viaje está en ruta');
 PERFORM pg_temp.ok(delivery_required(d,k.id) AND settlement_checklist_rules(d,k.id)->>'kind'='ENTREGA','exige guía y packing como una entrega');
 PERFORM pg_temp.ok(NOT (shipment_change_void(k.id,'Se registró por error')->>'success')::boolean,'con salida ya no se anula');
 PERFORM pg_temp.ok((SELECT x->>'modalidad'='TERCERO' AND (x->>'costo')::numeric=85.50 AND x->>'transportista'='Encomienda · Agencia Prueba' AND x->>'placa' IS NULL FROM jsonb_array_elements(servicios_ejecutados_report(current_date-3,current_date+1)) x WHERE x->>'solicitud'=k.request_number),'Servicios ejecutados muestra el costo y la agencia');
 PERFORM pg_temp.ok((SELECT count(*)=0 FROM jsonb_array_elements(outsourcing_control()->'without_request') x WHERE x->>'dispatch_id'=d::text),'no aparece como tercero sin solicitud');
 PERFORM pg_temp.ok((SELECT count(*)=2 FROM transport_outsourcing_events WHERE outsourcing_id=k.st AND snapshot->>'action'='SHIPMENT_CHANGED'),'la ST guarda el historial');
 PERFORM pg_temp.ok(EXISTS(SELECT 1 FROM notifications WHERE evento='ENVIO_CAMBIADO' AND titulo LIKE k.request_number||'%'),'avisa en la campana');
 PERFORM pg_temp.ok((SELECT count(*)=0 FROM pg_proc WHERE proname LIKE '%shipment%' AND pronamespace='public'::regnamespace AND has_function_privilege('anon',oid,'execute')),'anónimos sin acceso');
END $$;
SAVEPOINT otra;
DO $$ DECLARE k record; r jsonb; ruta record; u uuid; n int; r0 numeric; BEGIN
 SELECT transporte INTO u FROM k; PERFORM pg_temp.como(u);
 SELECT t.id,t.request_number,t.contract_id,o.id st INTO k FROM transport_requests t JOIN transport_outsourcing o ON o.request_id=t.id WHERE t.status='APROBADA' AND t.id<>(SELECT id FROM k) ORDER BY t.created_at DESC LIMIT 1;
 IF k.id IS NULL THEN RAISE NOTICE 'omitido: no hay otra solicitud aprobada con tercerización'; RETURN; END IF;
 INSERT INTO request_wms_status(transport_request_id,status,released_at,reported_at,wms_snapshot_at) VALUES(k.id,'LIBERADO',now(),now(),now()) ON CONFLICT (transport_request_id) DO UPDATE SET status='LIBERADO',released_at=now();
 -- 3. Unidad JRM de una ruta ya cerrada en operación
 SELECT x->>'id' id,x->>'number' num INTO ruta FROM jsonb_array_elements(shipment_change_context(k.id)->'routes') x WHERE NOT (x->>'open')::boolean LIMIT 1;
 IF ruta.id IS NOT NULL THEN
  r:=shipment_change(k.id,jsonb_build_object('kind','UNIDAD_JRM','reason','La llevó una unidad de JRM','dispatch_id',ruta.id));
  PERFORM pg_temp.ok((r->>'success')::boolean,'la agrega a la ruta cerrada '||ruta.num||': '||coalesce(r->>'error',r->>'label'));
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
  PERFORM pg_temp.ok(pg_temp.estado(k.id)='ASIGNADA' AND (SELECT status='CIERRE_OPERATIVO' OR status='RETORNO_COMPLETADO' FROM dispatches WHERE id=ruta.id::uuid),'la ruta no cambia de estado');
 ELSE RAISE NOTICE 'omitido: no hay ruta propia cerrada'; END IF;
END $$;
ROLLBACK TO otra;
DO $$ DECLARE k record; r jsonb; u uuid; c record; d uuid; r0 numeric; BEGIN
 SELECT transporte INTO u FROM k; PERFORM pg_temp.como(u);
 SELECT t.id,t.request_number,t.contract_id,o.id st INTO k FROM transport_requests t JOIN transport_outsourcing o ON o.request_id=t.id JOIN contract_budgets b ON b.contract_id=t.contract_id AND b.concept='PARTIDA_TRANSPORTE' AND b.balance_pen>100
  WHERE t.status='APROBADA' AND t.id<>(SELECT id FROM k) ORDER BY t.created_at DESC LIMIT 1;
 IF k.id IS NULL THEN RAISE NOTICE 'omitido: no hay otra solicitud aprobada con saldo'; RETURN; END IF;
 r0:=pg_temp.reserva(k.contract_id);
 -- 4. Tercero programado que no se ejecutó: se cancela su ruta, se libera la partida y se registra el envío real
 SELECT id INTO c FROM carriers WHERE is_active AND upper(coalesce(type::text,''))<>'PROPIO' LIMIT 1;
 d:=schedule_dispatch_tercero(c.id,'ZZZ999','Chofer Prueba','999111222','87654321',now()+interval '2 hours',10,60,k.contract_id,jsonb_build_array(jsonb_build_object('id',k.id)));
 PERFORM pg_temp.ok(pg_temp.reserva(k.contract_id)=r0+60,'el tercero programado reservó 60');
 r:=shipment_change(k.id,jsonb_build_object('kind','PERSONAL','reason','El tercero no se presentó a cargar','shipped_at',now(),'details',jsonb_build_object('name','Persona de Prueba','document','12345678','phone','999888777','role','Montaje')));
 PERFORM pg_temp.ok((r->>'success')::boolean AND r->>'previous_dispatch_id'=d::text,'reemplaza la ruta del tercero: '||coalesce(r->>'error',r->>'label'));
 SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
 PERFORM pg_temp.ok((SELECT status='CANCELADO' FROM dispatches WHERE id=d) AND pg_temp.reserva(k.contract_id)=r0,'cancela la ruta y libera la partida');
 PERFORM pg_temp.ok((shipment_change_void(k.id,'Se registró por error')->>'success')::boolean,'anula el envío');
 -- 5. No se envió
 r:=shipment_change(k.id,jsonb_build_object('kind','NO_ENVIADO','reason','El cliente pospuso la recepción','details',jsonb_build_object('next','REPROGRAMAR','required_at',now()+interval '10 days')));
 PERFORM pg_temp.ok((r->>'success')::boolean AND pg_temp.estado(k.id)='REPROGRAMADA','reprograma: '||coalesce(r->>'error',r->>'label'));
 r:=shipment_change(k.id,jsonb_build_object('kind','NO_ENVIADO','reason','El cliente anuló el pedido','details',jsonb_build_object('next','CANCELAR')));
 PERFORM pg_temp.ok((r->>'success')::boolean AND pg_temp.estado(k.id)='CANCELADA','cancela: '||coalesce(r->>'error',r->>'label'));
 PERFORM pg_temp.ok((SELECT review_status='CANCELLED' FROM transport_outsourcing WHERE id=k.st),'y cancela la tercerización');
END $$;
SELECT 'PASS';
ROLLBACK;
