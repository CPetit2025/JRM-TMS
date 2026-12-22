-- Confirmación de Compras al armar la ruta (on-prem). Idempotente. Va al final: ajusta schedule_route_resources
-- (flete-tarifario.sql) y outsourcing_control (zz-tercerizaciones-control.sql) y falla si su texto cambió.
-- APLICAR JUNTO CON LA PUBLICACIÓN DE LA PANTALLA: sin ella no hay dónde adjuntar el correo y no se podría programar terceros.
-- Regla: el gasto del TRANSPORTE de un tercero sin tarifario se confirma al programar: quién confirmó en Compras, fecha y
-- correo adjunto. No se pide si la unidad viene de una asignación ya confirmada ni a transportistas con tarifario (RODTOBER).
-- Urgencia: se programa sin correo con motivo (mínimo 10 caracteres) y aviso al Jefe de Distribución y al administrador.
-- Grúa, montacargas, estiba y stocka no se bloquean: se cobran por hora/jornada y su costo se liquida en el cierre económico.
BEGIN;
CREATE TABLE IF NOT EXISTS public.dispatch_purchase_confirmations(
 dispatch_id uuid PRIMARY KEY REFERENCES public.dispatches(id) ON DELETE CASCADE,
 confirmed_by_name text, confirmed_at timestamptz, evidence text, note text, exception_reason text,
 freight_pen numeric(14,2) NOT NULL, created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT dispatch_purchase_confirmations_support CHECK (
  (exception_reason IS NULL AND confirmed_by_name IS NOT NULL AND confirmed_at IS NOT NULL AND evidence IS NOT NULL)
  OR (exception_reason IS NOT NULL AND evidence IS NULL)));
ALTER TABLE public.dispatch_purchase_confirmations OWNER TO postgres;
ALTER TABLE public.dispatch_purchase_confirmations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.dispatch_purchase_confirmations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.dispatch_purchase_confirmations TO authenticated;
GRANT ALL ON public.dispatch_purchase_confirmations TO service_role;
DROP POLICY IF EXISTS purchase_confirmations_read ON public.dispatch_purchase_confirmations;
CREATE POLICY purchase_confirmations_read ON public.dispatch_purchase_confirmations FOR SELECT TO authenticated
 USING (EXISTS (SELECT 1 FROM public.dispatches d WHERE d.id=dispatch_id));

-- Adjuntos de la ruta: outsourcing/ruta/<usuario>/<archivo>. Cada quien sube solo en su carpeta.
DROP POLICY IF EXISTS outsourcing_route_files_insert ON storage.objects;
CREATE POLICY outsourcing_route_files_insert ON storage.objects FOR INSERT TO authenticated
 WITH CHECK (bucket_id='outsourcing' AND split_part(name,'/',1)='ruta' AND split_part(name,'/',2)=auth.uid()::text
  AND public.is_active_tms_user() AND public.has_tms_permission('despacho'));
DROP POLICY IF EXISTS outsourcing_route_files_read ON storage.objects;
CREATE POLICY outsourcing_route_files_read ON storage.objects FOR SELECT TO authenticated
 USING (bucket_id='outsourcing' AND split_part(name,'/',1)='ruta' AND public.is_active_tms_user()
  AND (split_part(name,'/',2)=auth.uid()::text OR EXISTS (SELECT 1 FROM public.dispatch_purchase_confirmations k WHERE k.evidence=name)));

-- ¿Esta programación necesita la confirmación de Compras?
CREATE OR REPLACE FUNCTION public.route_purchase_required(p jsonb) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $fn$
 SELECT COALESCE(p->>'mode','PROPIA')='TERCERO' AND NULLIF(p->>'outsourcing_assignment_id','') IS NULL
  AND COALESCE(p->>'p_document_type','GR')='GR'
  AND NOT EXISTS(SELECT 1 FROM carriers WHERE id=NULLIF(p->>'p_carrier_id','')::uuid AND uses_freight_tariff)
  AND EXISTS(SELECT 1 FROM transport_requests t WHERE t.id IN (SELECT (value->>'id')::uuid FROM jsonb_array_elements(COALESCE(p->'p_requests','[]'::jsonb)))
   AND COALESCE(t.attention_mode,'')<>'RECOJO_CLIENTE')
$fn$;

CREATE OR REPLACE FUNCTION public.route_purchase_check(p jsonb) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $fn$
DECLARE c jsonb:=p->'purchase_confirmation'; v_reason text:=btrim(COALESCE(p->>'purchase_exception_reason','')); v_at timestamptz; v_path text;
BEGIN
 IF NOT route_purchase_required(p) THEN RETURN; END IF;
 IF v_reason<>'' THEN
  IF length(v_reason)<10 THEN RAISE EXCEPTION 'Explique la urgencia (mínimo 10 caracteres) para programar sin la confirmación de Compras'; END IF;
  IF length(v_reason)>500 THEN RAISE EXCEPTION 'Motivo de la urgencia demasiado extenso'; END IF;
  RETURN;
 END IF;
 IF c IS NULL OR jsonb_typeof(c)<>'object' THEN RAISE EXCEPTION 'Falta la confirmación de Compras: indique quién confirmó el flete, la fecha y adjunte su correo, o registre una urgencia con motivo'; END IF;
 IF length(btrim(COALESCE(c->>'by','')))<3 THEN RAISE EXCEPTION 'Indique quién confirmó el flete en Compras'; END IF;
 v_at:=NULLIF(c->>'at','')::timestamptz;
 IF v_at IS NULL OR NOT isfinite(v_at) OR v_at>now()+interval '5 minutes' THEN RAISE EXCEPTION 'Indique la fecha del correo de Compras; no puede ser futura'; END IF;
 v_path:=c->>'evidence';
 IF v_path IS NULL OR split_part(v_path,'/',1)<>'ruta' OR split_part(v_path,'/',2)<>auth.uid()::text
  OR NOT EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='outsourcing' AND name=v_path) THEN RAISE EXCEPTION 'Adjunte el correo de confirmación de Compras'; END IF;
END $fn$;

CREATE OR REPLACE FUNCTION public.route_purchase_save(p_dispatch uuid,p jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $fn$
DECLARE c jsonb:=p->'purchase_confirmation'; v_reason text:=NULLIF(btrim(COALESCE(p->>'purchase_exception_reason','')),'');
 d dispatches; v_who text; v_carrier text; v_money text;
BEGIN
 IF p_dispatch IS NULL OR NOT route_purchase_required(p) THEN RETURN; END IF;
 SELECT * INTO d FROM dispatches WHERE id=p_dispatch;
 v_money:='S/ '||to_char(COALESCE(d.freight_cost,0),'FM999G999G990D00');
 INSERT INTO dispatch_purchase_confirmations(dispatch_id,confirmed_by_name,confirmed_at,evidence,note,exception_reason,freight_pen,created_by)
 VALUES(d.id,CASE WHEN v_reason IS NULL THEN btrim(c->>'by') END,CASE WHEN v_reason IS NULL THEN (c->>'at')::timestamptz END,
  CASE WHEN v_reason IS NULL THEN c->>'evidence' END,CASE WHEN v_reason IS NULL THEN NULLIF(btrim(COALESCE(c->>'note','')),'') END,v_reason,COALESCE(d.freight_cost,0),auth.uid());
 INSERT INTO dispatch_events(dispatch_id,event_type,description,created_by,payload)
 VALUES(d.id,CASE WHEN v_reason IS NULL THEN 'COMPRAS_CONFIRMADO' ELSE 'TERCERO_SIN_CONFIRMACION' END,
  CASE WHEN v_reason IS NULL THEN 'Compras confirmó el flete del tercero ('||v_money||') por correo: '||btrim(c->>'by')||', '||to_char((c->>'at')::timestamptz AT TIME ZONE 'America/Lima','DD/MM/YYYY HH24:MI')
   ELSE 'Tercero programado sin confirmación de Compras ('||v_money||'). Motivo: '||v_reason END,
  auth.uid()::text,jsonb_build_object('freight_pen',d.freight_cost,'evidence',CASE WHEN v_reason IS NULL THEN c->>'evidence' END));
 IF v_reason IS NOT NULL THEN
  SELECT NULLIF(btrim(concat_ws(' ',first_name,last_name)),'') INTO v_who FROM profiles WHERE id=auth.uid();
  SELECT business_name INTO v_carrier FROM carriers WHERE id=d.carrier_id;
  INSERT INTO notifications(evento,categoria,severidad,titulo,cuerpo,link,permisos,target_user,dedupe_key)
  SELECT 'TERCERO_SIN_CONFIRMACION','TRANSPORTE','warning','Ruta '||COALESCE(d.dispatch_number::text,'')||' programada sin confirmación de Compras',
   COALESCE(v_who,'Un usuario')||' programó '||COALESCE(v_carrier,'un tercero')||' ('||COALESCE(d.vehicle_plate,'')||') por '||v_money||'. Motivo: '||v_reason||'. Solo aviso: si no procede, anule la ruta en Programación y Ruteo.',
   '/despacho/tercerizaciones','{}',x.id,'tercero-sin-compras:'||d.id||':'||x.id
  FROM (SELECT p1.id FROM profiles p1 JOIN roles r ON r.id=p1.role_id WHERE p1.is_active AND r.name='Jefe de Distribución'
   UNION SELECT p1.id FROM profiles p1 JOIN auth.users u ON u.id=p1.id WHERE p1.is_active AND lower(u.email)='cpetit@jrmsac.com.pe') x
  WHERE x.id IS DISTINCT FROM auth.uid();
 END IF;
END $fn$;
ALTER FUNCTION public.route_purchase_required(jsonb) OWNER TO postgres;
ALTER FUNCTION public.route_purchase_check(jsonb) OWNER TO postgres;
ALTER FUNCTION public.route_purchase_save(uuid,jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.route_purchase_required(jsonb),public.route_purchase_check(jsonb),public.route_purchase_save(uuid,jsonb) FROM PUBLIC, anon, authenticated;

DO $do$
DECLARE def text; n text;
BEGIN
 def:=pg_get_functiondef('public.schedule_route_resources(jsonb)'::regprocedure);
 IF position('route_purchase_check' IN def)=0 THEN
  n:=replace(def,' v_id := public.schedule_route_resources_before_tariff(p);',
   E' PERFORM public.route_purchase_check(p);\n v_id := public.schedule_route_resources_before_tariff(p);\n PERFORM public.route_purchase_save(v_id, p);');
  IF n=def THEN RAISE EXCEPTION 'schedule_route_resources cambió: revise zz-tercerizaciones-ruta.sql'; END IF;
  EXECUTE n;
 END IF;
 def:=pg_get_functiondef('public.outsourcing_control()'::regprocedure);
 IF position('dispatch_purchase_confirmations' IN def)=0 THEN
  n:=replace(def,$a$'stops',(SELECT count(*)$a$,$b$'purchase',(SELECT to_jsonb(k) FROM dispatch_purchase_confirmations k WHERE k.dispatch_id=d.id),'stops',(SELECT count(*)$b$);
  IF n=def THEN RAISE EXCEPTION 'outsourcing_control cambió (1)'; END IF; def:=n;
  n:=replace(def,$a$'amount',coalesce(u.actual_pen,u.planned_pen))$a$,$b$'amount',coalesce(u.final_pen,u.actual_pen,u.planned_pen),'unit',u.billing_unit,'final',coalesce(u.final_pen,u.actual_pen) IS NOT NULL)$b$);
  IF n=def THEN RAISE EXCEPTION 'outsourcing_control cambió (2)'; END IF; def:=n;
  n:=replace(def,$a$'provider',u.provider_name$a$,$b$'provider',coalesce(u.provider_name,(SELECT s.business_name FROM suppliers s WHERE s.id=u.supplier_id))$b$);
  IF n=def THEN RAISE EXCEPTION 'outsourcing_control cambió (3)'; END IF; def:=n;
  n:=replace(def,$a$'requests',(SELECT string_agg($a$,$b$'purchase',(SELECT to_jsonb(k) FROM dispatch_purchase_confirmations k WHERE k.dispatch_id=d.id),'requests',(SELECT string_agg($b$);
  IF n=def THEN RAISE EXCEPTION 'outsourcing_control cambió (4)'; END IF;
  EXECUTE n;
 END IF;
 -- Salida real del viaje (mismo criterio que guias-documentarias.sql); sin registro, la pantalla usa la programada
 def:=pg_get_functiondef('public.outsourcing_control()'::regprocedure);
 IF position('departed_at' IN def)=0 THEN
  n:=replace(def,$a$'registered_at',d.created_at$a$,$b$'registered_at',d.created_at,'departed_at',coalesce(d.departure_time,d.start_odometer_at,d.tercero_salida_at)$b$);
  IF n=def THEN RAISE EXCEPTION 'outsourcing_control cambió (5)'; END IF;
  EXECUTE n;
 END IF;
END $do$;
NOTIFY pgrst, 'reload schema';
COMMIT;
