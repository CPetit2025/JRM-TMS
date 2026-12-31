-- Guías de proveedor en recojos y traslados (onprem/parches/guias-documentarias.sql) contra la base LOCAL. Termina en ROLLBACK.
-- Uso: docker exec -i supabase-db psql -U supabase_admin -d postgres -X -q -At < scripts/test-guias-proveedor.sql
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE FUNCTION pg_temp.como(u uuid) RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claim.sub',u::text,true), set_config('request.jwt.claims',json_build_object('sub',u,'role','authenticated')::text,true); SELECT NULL::void $$;
CREATE FUNCTION pg_temp.ok(c boolean, m text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF c IS NOT TRUE THEN RAISE EXCEPTION 'FALLA: %', m; END IF; RAISE NOTICE 'ok: %', m; END $$;
CREATE FUNCTION pg_temp.serv(tipo text, n int) RETURNS uuid LANGUAGE sql AS $$
 SELECT t.id FROM transport_requests t JOIN dispatch_requests r ON r.transport_request_id=t.id JOIN dispatches d ON d.id=r.dispatch_id
 WHERE t.request_type=tipo AND coalesce(t.attention_mode,'')<>'RECOJO_CLIENTE' AND d.status NOT IN ('CANCELADO') AND t.status NOT LIKE 'CANCELAD%' AND coalesce(r.status,'') NOT IN ('CANCELADO','RETIRADO')
  AND NOT EXISTS (SELECT 1 FROM dispatch_final_closures f WHERE f.dispatch_id=d.id) ORDER BY d.scheduled_departure DESC, t.id OFFSET n LIMIT 1 $$;
CREATE FUNCTION pg_temp.guia(r uuid, k text) RETURNS jsonb LANGUAGE sql AS $$
 SELECT x FROM jsonb_path_query(guias_doc_servicios(jsonb_build_object('request_id',r)), '$.**.guias[*]') x WHERE x->>'guia_key'=k LIMIT 1 $$;
DO $$ DECLARE u uuid; r1 uuid:=pg_temp.serv('RECOJO',0); r2 uuid; tr uuid:=pg_temp.serv('TRASLADO',0); de uuid:=pg_temp.serv('DESPACHO',0); j jsonb; x int; BEGIN
 SELECT p.id INTO u FROM profiles p JOIN roles r ON r.id=p.role_id WHERE r.name='Administrador' AND p.is_active LIMIT 1; PERFORM pg_temp.como(u);
 PERFORM pg_temp.ok(r1 IS NOT NULL AND tr IS NOT NULL AND de IS NOT NULL,'hay recojo, traslado y despacho');
 r2:=(SELECT t.id FROM transport_requests t WHERE t.id=pg_temp.serv('RECOJO',1));
 UPDATE transport_requests SET supplier_id=(SELECT id FROM suppliers ORDER BY id LIMIT 1) WHERE id IN (r1,r2);
 j:=guias_doc_asignar(r1,ARRAY['EG07-995397','t002-0099145','T001-996531']); PERFORM pg_temp.ok((j->>'asignadas')::int=3 AND j->'errores'='[]','recojo acepta EG07, T002 y T001 del proveedor: '||j::text);
 PERFORM pg_temp.ok((SELECT count(*)=0 FROM onprem_datos.guia_doc WHERE guia_key IN ('EG07-995397','T002-99145','T001-996531')),'no entran a las guías de JRM');
 PERFORM pg_temp.ok(pg_temp.guia(r1,'T001-996531')->>'externa'='PROVEEDOR' AND pg_temp.guia(r1,'EG07-995397')->>'retorno_estado'='NO_APLICA','se ven como del proveedor y sin retorno');
 SELECT count(*) INTO x FROM dispatch_document_references WHERE request_id=r1; PERFORM guias_doc_asignar(r1,ARRAY['EG07-995397']);
 PERFORM pg_temp.ok((SELECT count(*)=x FROM dispatch_document_references WHERE request_id=r1),'repetirla en el mismo servicio no la duplica');
 j:=guias_doc_asignar(r1,ARRAY['EG07','ND99-5','X-1','EG07-0']); PERFORM pg_temp.ok((j->>'asignadas')::int=0 AND jsonb_array_length(j->'errores')=4,'rechaza números incompletos y Nota de Despacho');
 PERFORM pg_temp.ok(j->'errores'->0->>'error' LIKE '%EG07-5397%','el mensaje da el ejemplo del proveedor');
 j:=guias_doc_asignar(r2,ARRAY['EG07-995397']); PERFORM pg_temp.ok(j->'errores'->0->'detalle' IS NOT NULL,'otro recojo del mismo proveedor: avisa duplicada');
 UPDATE transport_requests SET supplier_id=(SELECT id FROM suppliers ORDER BY id OFFSET 1 LIMIT 1) WHERE id=r2;
 j:=guias_doc_asignar(r2,ARRAY['EG07-995397']); PERFORM pg_temp.ok((j->>'asignadas')::int=1,'otro proveedor puede tener el mismo número');
 j:=guias_doc_asignar(de,ARRAY['T001-996531']); PERFORM pg_temp.ok((j->>'asignadas')::int=1 AND (SELECT request_id=de FROM onprem_datos.guia_doc WHERE guia_key='T001-996531'),'la T001 del proveedor no bloquea la de JRM');
 j:=guias_doc_asignar(de,ARRAY['EG07-995398']); PERFORM pg_temp.ok((j->>'asignadas')::int=0 AND j->'errores'->0->>'error' LIKE '%T001 o ND99%','el despacho sigue solo con T001 y ND99');
 j:=guias_doc_asignar(tr,ARRAY['T001-996532','EG07-995399']); PERFORM pg_temp.ok((j->>'asignadas')::int=2,'traslado acepta las dos: '||j::text);
 PERFORM pg_temp.ok((SELECT request_id=tr FROM onprem_datos.guia_doc WHERE guia_key='T001-996532') AND NOT EXISTS (SELECT 1 FROM onprem_datos.guia_doc WHERE guia_key='EG07-995399'),'traslado: T001 es de JRM, EG07 externa');
 PERFORM pg_temp.ok(pg_temp.guia(tr,'EG07-995399')->>'externa'='OTRA_SERIE','traslado: EG07 se ve como otra serie');
 j:=guias_doc_desasignar(r1,'T001-996531'); PERFORM pg_temp.ok((j->>'success')::boolean AND pg_temp.guia(r1,'T001-996531') IS NULL,'quita la del proveedor');
 PERFORM pg_temp.ok((SELECT request_id=de FROM onprem_datos.guia_doc WHERE guia_key='T001-996531'),'sin tocar la T001 de JRM del otro servicio');
 PERFORM pg_temp.ok(NOT (guias_doc_desasignar(r1,'EG07-111')->>'success')::boolean,'no quita lo que no está');
 PERFORM pg_temp.ok((guias_doc_desasignar(tr,'T001-996532')->>'success')::boolean,'quitar una de JRM sigue igual');
 UPDATE dispatches SET status='CANCELADO' WHERE id IN (SELECT dispatch_id FROM dispatch_requests WHERE transport_request_id=r1);
 UPDATE transport_requests SET status='APROBADA' WHERE id=r1;
 j:=guias_doc_asignar(r1,ARRAY['EG07-995400']); PERFORM pg_temp.ok(j->'errores'->0->>'error' LIKE '%ruta%','sin ruta explica el motivo');
END $$;
SELECT 'PASS';
ROLLBACK;
