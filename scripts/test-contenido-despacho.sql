-- Contenido del despacho (migración 20261231801000) contra la base LOCAL. Todo termina en ROLLBACK: no deja datos.
-- Uso: docker exec -i supabase-db psql -U supabase_admin -d postgres -X -q -At < scripts/test-contenido-despacho.sql
\set ON_ERROR_STOP on
BEGIN;
CREATE TEMP TABLE k AS SELECT t.id, t.contract_id, t.site_id, c.code ot, t.status, t.estimated_weight, t.service_cost, t.reserved_pen,
 (SELECT u.id FROM profiles u JOIN roles r ON r.id=u.role_id WHERE r.name='Supervisor de Despacho' AND u.is_active LIMIT 1) despacho,
 (SELECT u.id FROM profiles u JOIN roles r ON r.id=u.role_id WHERE r.name='Supervisor de Transporte' AND u.is_active LIMIT 1) transporte
 FROM transport_requests t JOIN contracts c ON c.id=t.contract_id AND c.type='CONTRATO'
 WHERE t.request_type='DESPACHO' AND t.status='APROBADA' AND NOT EXISTS (SELECT 1 FROM request_wms_status w WHERE w.transport_request_id=t.id AND w.status NOT IN ('PENDIENTE'))
 AND NOT EXISTS (SELECT 1 FROM contracts g WHERE g.code LIKE c.code||'-G%') ORDER BY t.created_at DESC LIMIT 1;
CREATE FUNCTION pg_temp.como(u uuid) RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claim.sub',u::text,true), set_config('request.jwt.claims',json_build_object('sub',u,'role','authenticated')::text,true); SELECT NULL::void $$;
CREATE FUNCTION pg_temp.ok(c boolean, m text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF c IS NOT TRUE THEN RAISE EXCEPTION 'FALLA: %', m; END IF; RAISE NOTICE 'ok: %', m; END $$;
UPDATE system_settings SET value='2026-12-01' WHERE key='request_content_required_from';
-- La clave de prueba vale solo dentro de esta transacción
CREATE OR REPLACE FUNCTION public.integration_key_ok(p_name text, p_key text) RETURNS boolean LANGUAGE sql AS $$ SELECT p_key = 'prueba-contenido' $$;
CREATE FUNCTION pg_temp.en_wms(r uuid, conocidos uuid[]) RETURNS jsonb LANGUAGE sql AS $$ SELECT x FROM jsonb_array_elements(wms_feed_solicitudes('prueba-contenido',conocidos)) x WHERE x->>'id'=r::text $$;
DO $$ DECLARE k k%ROWTYPE; g uuid; e uuid; r jsonb; t text; BEGIN
 SELECT * INTO k FROM k; PERFORM pg_temp.ok(k.id IS NOT NULL AND k.despacho IS NOT NULL AND k.transporte IS NOT NULL,'hay solicitud y usuarios de prueba');
 PERFORM pg_temp.como(k.transporte);
 PERFORM pg_temp.ok(NOT (confirm_request_content(k.id,ARRAY[k.contract_id])->>'success')::boolean,'Transporte no confirma');
 PERFORM pg_temp.como(k.despacho);
 PERFORM pg_temp.ok(request_content_state(k.id)->>'state'='POR_CONFIRMAR','nace por confirmar');
 PERFORM pg_temp.ok(pg_temp.en_wms(k.id,'{}') IS NULL,'el almacén no la recibe sin confirmar');
 PERFORM pg_temp.ok(pg_temp.en_wms(k.id,ARRAY[k.id]) IS NOT NULL,'si el almacén ya la conocía se le sigue informando');
 BEGIN UPDATE transport_requests SET status='EN TRANSITO' WHERE id=k.id; t:=NULL; EXCEPTION WHEN OTHERS THEN t:=SQLERRM; END;
 PERFORM pg_temp.ok(t ILIKE '%contenido%','sin confirmar no sale: '||coalesce(t,'salió'));
 r:=request_content_create(k.id,'GARANTIA','G01'); g:=(r->>'id')::uuid; SELECT id INTO e FROM contracts WHERE code=r->>'error_code';
 PERFORM pg_temp.ok(g IS NOT NULL AND e IS NOT NULL,'la garantía crea su error');
 PERFORM pg_temp.ok(NOT (request_content_create(k.id,'GARANTIA','G1')->>'success')::boolean,'G1 y G01 son la misma');
 PERFORM pg_temp.ok(NOT (confirm_request_content(k.id,'{}')->>'success')::boolean,'no acepta vacío');
 PERFORM pg_temp.ok(NOT (confirm_request_content(k.id,ARRAY[(SELECT id FROM contracts WHERE code NOT LIKE k.ot||'%' AND type='ERROR' LIMIT 1)])->>'success')::boolean,'no acepta otra OT');
 PERFORM pg_temp.ok((confirm_request_content(k.id,ARRAY[g])->>'success')::boolean,'Despacho confirma la garantía');
 PERFORM pg_temp.ok((SELECT array_agg(component_contract_id ORDER BY component_contract_id)=(SELECT array_agg(x ORDER BY x) FROM unnest(ARRAY[g,e]) x) FROM transport_request_components WHERE request_id=k.id),'lleva la garantía y su error');
 PERFORM pg_temp.ok((SELECT count(*)=2 AND bool_and(c->'contract'->>'type' IN ('GARANTIA','ERROR')) FROM jsonb_array_elements(pg_temp.en_wms(k.id,'{}')->'components') c),'confirmada, el almacén recibe solo la garantía y su error');
 PERFORM pg_temp.ok((SELECT (status,estimated_weight,service_cost,reserved_pen) IS NOT DISTINCT FROM (k.status,k.estimated_weight,k.service_cost,k.reserved_pen) FROM transport_requests WHERE id=k.id),'no cambia estado, peso, costo ni partida');
 INSERT INTO request_wms_status(transport_request_id,status,reported_at,wms_snapshot_at) VALUES (k.id,'EN_PICKING',now(),now()) ON CONFLICT (transport_request_id) DO UPDATE SET status='EN_PICKING';
 PERFORM pg_temp.ok(NOT (confirm_request_content(k.id,ARRAY[k.contract_id],'cambio pedido por planta')->>'success')::boolean,'con picking no quita');
 PERFORM pg_temp.ok(NOT (confirm_request_content(k.id,ARRAY[k.contract_id,g])->>'success')::boolean,'con picking pide motivo');
 PERFORM pg_temp.ok((confirm_request_content(k.id,ARRAY[k.contract_id,g],'se agrega la madre')->>'success')::boolean,'con picking agrega con motivo');
 DELETE FROM transport_request_components WHERE request_id=k.id AND component_contract_id=g;
 PERFORM pg_temp.ok(request_content_state(k.id)->>'state'='POR_CONFIRMAR','si se edita vuelve a por confirmar');
 UPDATE system_settings SET value='' WHERE key='request_content_required_from';
 PERFORM request_content_assert(ARRAY[k.id]); PERFORM pg_temp.ok(pg_temp.en_wms(k.id,'{}') IS NOT NULL,'con la regla apagada el almacén la recibe'); PERFORM pg_temp.ok(true,'con la regla apagada no bloquea');
 PERFORM pg_temp.ok((SELECT count(*)=0 FROM pg_proc WHERE proname LIKE '%request_content%' AND has_function_privilege('anon',oid,'execute')),'anónimos sin acceso');
END $$;
ROLLBACK;
\echo PASS: contenido del despacho
