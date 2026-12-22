-- Confirmación de Compras por correo (on-prem). Idempotente.
-- Compras no opera el TMS: responde por correo y el Supervisor de Transporte asigna al proveedor y registra esa respuesta.
-- El correo adjunto es el sustento de la aprobación: sin él, sin quién confirmó y sin fecha no se confirma el recurso.
-- 1) Columna nueva con los datos de la confirmación. 2) Función que valida y confirma en un paso, con el adjunto en el historial.
-- 3) Permiso «compras-tercerizaciones» para el Supervisor de Transporte. «compras-aprobar» no se le da: aprobar sin correo
--    sigue reservado al Administrador.
BEGIN;
ALTER TABLE public.transport_outsourcing_assignments ADD COLUMN IF NOT EXISTS purchase_confirmation jsonb;

CREATE OR REPLACE FUNCTION public.outsourcing_assignment_confirm_mail(p_id uuid,p_version integer,p_by text,p_at timestamptz,p_evidence text,p_note text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $fn$
DECLARE a transport_outsourcing_assignments; o transport_outsourcing; v_by text:=btrim(coalesce(p_by,'')); v_note text;
BEGIN
 -- Mismo orden de bloqueo que outsourcing_assignment_action: primero la solicitud, luego la asignación.
 SELECT o1.* INTO o FROM transport_outsourcing o1 JOIN transport_outsourcing_assignments a1 ON a1.outsourcing_id=o1.id WHERE a1.id=p_id FOR UPDATE OF o1;
 SELECT * INTO a FROM transport_outsourcing_assignments WHERE id=p_id FOR UPDATE;
 IF a.id IS NULL OR NOT outsourcing_can_read(o.request_id) THEN RAISE EXCEPTION 'Sin acceso'; END IF;
 IF NOT has_tms_permission('compras-tercerizaciones') THEN RAISE EXCEPTION 'Sin permiso para registrar la confirmación de Compras'; END IF;
 IF a.version IS DISTINCT FROM p_version THEN RAISE EXCEPTION 'La asignación cambió; actualice'; END IF;
 IF a.state NOT IN ('DRAFT','APPROVED') THEN RAISE EXCEPTION 'La asignación ya fue confirmada o está cerrada'; END IF;
 IF o.review_status<>'ACTIVE' OR a.spec_revision<>o.revision THEN RAISE EXCEPTION 'La ficha técnica ya no está vigente'; END IF;
 IF length(v_by)<3 THEN RAISE EXCEPTION 'Indique quién confirmó en Compras'; END IF;
 IF p_at IS NULL OR NOT isfinite(p_at) OR p_at>now()+interval '5 minutes' THEN RAISE EXCEPTION 'Indique la fecha del correo de Compras; no puede ser futura'; END IF;
 IF p_evidence IS NULL OR NOT EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='outsourcing' AND name=p_evidence AND split_part(name,'/',1)=o.id::text) THEN RAISE EXCEPTION 'Adjunte el correo de confirmación de Compras'; END IF;
 IF a.confirmed_amount IS NULL THEN RAISE EXCEPTION 'Registre el monto confirmado por Compras antes de confirmar'; END IF;
 PERFORM outsourcing_assignment_validate(a.id);
 UPDATE transport_outsourcing_assignments SET state='CONFIRMED',version=version+1,updated_at=now(),approved_by=auth.uid(),confirmed_by=auth.uid(),
  purchase_confirmation=jsonb_build_object('by',v_by,'at',p_at,'evidence',p_evidence,'note',nullif(btrim(coalesce(p_note,'')),'')) WHERE id=a.id;
 v_note:=format('Compras confirmó por correo: %s, %s.',v_by,to_char(p_at AT TIME ZONE 'America/Lima','DD/MM/YYYY HH24:MI'))||coalesce(' '||nullif(btrim(coalesce(p_note,'')),''),'');
 INSERT INTO transport_outsourcing_events(outsourcing_id,stage,actor_id,actor_name,note,evidence,snapshot)
 VALUES(o.id,o.stage,auth.uid(),coalesce((SELECT nullif(concat_ws(' ',first_name,last_name),'') FROM profiles WHERE id=auth.uid()),auth.uid()::text),v_note,p_evidence,
  jsonb_build_object('action','RESOURCE_CONFIRM_MAIL','assignment_id',a.id,'before',to_jsonb(a),'after',(SELECT to_jsonb(x) FROM transport_outsourcing_assignments x WHERE id=a.id)));
END $fn$;
ALTER FUNCTION public.outsourcing_assignment_confirm_mail(uuid,integer,text,timestamptz,text,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.outsourcing_assignment_confirm_mail(uuid,integer,text,timestamptz,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.outsourcing_assignment_confirm_mail(uuid,integer,text,timestamptz,text,text) TO authenticated, service_role;

UPDATE public.roles SET permissions=permissions||'["compras-tercerizaciones:write"]'::jsonb
WHERE name='Supervisor de Transporte' AND NOT permissions ? 'compras-tercerizaciones:write';
NOTIFY pgrst, 'reload schema';
COMMIT;
