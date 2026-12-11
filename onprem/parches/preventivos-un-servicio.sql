-- Preventivos: un solo servicio por unidad (decisión del 11-dic-2026). En los planes por horas de una misma unidad,
-- el servicio mayor incluye a los menores cuya frecuencia lo divide (1.000 h incluye 500 h y 250 h).
-- 1. vw_maintenance_projections: un servicio menor que vence junto o después de uno mayor que lo incluye (o con el mayor ya vencido) pasa a
--    alert_status INCLUIDO (columna nueva included_in = el servicio que lo cubre). No cuenta como vencido ni genera OT
--    (el programador diario solo toma VENCIDO/URGENTE) ni bloquea la unidad. Incluye la regla de preventivos-por-horas.sql.
-- 2. Al registrar un servicio mayor (cierre de OT o edición del plan), los menores incluidos toman la misma última
--    ejecución, para que no vuelvan a vencer en seguida.
-- Idempotente; se vuelve a aplicar tras cada copia, después de preventivos-por-horas.sql. Solo local.
BEGIN;

CREATE OR REPLACE VIEW public.vw_maintenance_projections WITH (security_invoker = true) AS
WITH base AS (
         SELECT p.id AS plan_id,
            p.vehicle_plate,
            p.name AS plan_name,
            p.activity_description,
            p.frequency_km,
            p.frequency_days,
            p.frequency_hours,
            p.last_performed_km,
            p.last_performed_date,
            p.last_performed_hours,
            p.next_due_km,
            p.next_due_date,
            p.next_due_hours,
            p.standard_tasks,
            p.expected_parts,
            p.site_id,
            v.id AS vehicle_id,
            v.type AS vehicle_type,
            v.status AS vehicle_status,
            v.current_odometer,
            v.current_hours,
            u.avg_daily_km,
            u.avg_daily_hours,
            (now() AT TIME ZONE 'America/Lima'::text)::date AS today
           FROM maintenance_plans p
             JOIN vehicles v ON v.plate::text = p.vehicle_plate
             LEFT JOIN vw_asset_usage_rate u ON u.plate::text = v.plate::text
          WHERE p.is_active = true
        ), calc AS (
         SELECT b.plan_id,
            b.vehicle_plate,
            b.plan_name,
            b.activity_description,
            b.frequency_km,
            b.frequency_days,
            b.frequency_hours,
            b.last_performed_km,
            b.last_performed_date,
            b.last_performed_hours,
            b.next_due_km,
            b.next_due_date,
            b.next_due_hours,
            b.standard_tasks,
            b.expected_parts,
            b.site_id,
            b.vehicle_id,
            b.vehicle_type,
            b.vehicle_status,
            b.current_odometer,
            b.current_hours,
            b.avg_daily_km,
            b.avg_daily_hours,
            b.today,
                CASE
                    WHEN b.next_due_km IS NOT NULL THEN b.next_due_km - COALESCE(b.current_odometer, 0::numeric)
                    ELSE NULL::numeric
                END AS km_remaining,
                CASE
                    WHEN b.next_due_date IS NOT NULL THEN b.next_due_date - b.today
                    ELSE NULL::integer
                END AS days_remaining,
                CASE
                    WHEN b.next_due_hours IS NOT NULL AND b.frequency_hours IS NOT NULL THEN b.next_due_hours::numeric - COALESCE(b.current_hours, 0::numeric)
                    ELSE NULL::numeric
                END AS hours_remaining
           FROM base b
        ), proj AS (
         SELECT c.plan_id,
            c.vehicle_plate,
            c.plan_name,
            c.activity_description,
            c.frequency_km,
            c.frequency_days,
            c.frequency_hours,
            c.last_performed_km,
            c.last_performed_date,
            c.last_performed_hours,
            c.next_due_km,
            c.next_due_date,
            c.next_due_hours,
            c.standard_tasks,
            c.expected_parts,
            c.site_id,
            c.vehicle_id,
            c.vehicle_type,
            c.vehicle_status,
            c.current_odometer,
            c.current_hours,
            c.avg_daily_km,
            c.avg_daily_hours,
            c.today,
            c.km_remaining,
            c.days_remaining,
            c.hours_remaining,
            LEAST(
                CASE
                    WHEN c.frequency_hours IS NULL THEN c.next_due_date
                    ELSE NULL::date
                END,
                CASE
                    WHEN c.km_remaining IS NOT NULL AND c.avg_daily_km > 0::numeric THEN c.today + ceil(GREATEST(c.km_remaining, 0::numeric) / c.avg_daily_km)::integer
                    ELSE NULL::date
                END,
                CASE
                    WHEN c.hours_remaining IS NOT NULL AND c.avg_daily_hours > 0::numeric THEN c.today + ceil(GREATEST(c.hours_remaining, 0::numeric) / c.avg_daily_hours)::integer
                    ELSE NULL::date
                END) AS projected_due_date
           FROM calc c
        )
, fin AS (
 SELECT pr.plan_id,
    pr.vehicle_plate,
    pr.vehicle_id,
    pr.vehicle_type,
    pr.vehicle_status,
    pr.plan_name,
    pr.activity_description,
    pr.frequency_km,
    pr.frequency_days,
    pr.frequency_hours,
    pr.last_performed_km,
    pr.last_performed_date,
    pr.last_performed_hours,
    pr.next_due_km,
    pr.next_due_date,
    pr.next_due_hours,
    pr.current_odometer,
    pr.current_hours,
    pr.km_remaining,
    pr.days_remaining,
    pr.hours_remaining,
    round(pr.avg_daily_km, 1) AS avg_daily_km,
    round(pr.avg_daily_hours, 2) AS avg_daily_hours,
    pr.projected_due_date,
    pr.projected_due_date - pr.today AS projected_days,
        CASE
            WHEN pr.km_remaining IS NOT NULL AND pr.km_remaining <= 0::numeric OR pr.days_remaining IS NOT NULL AND pr.frequency_hours IS NULL AND pr.days_remaining <= 0 OR pr.hours_remaining IS NOT NULL AND pr.hours_remaining <= 0::numeric THEN 'VENCIDO'::text
            WHEN (pr.projected_due_date - pr.today) <= 30 THEN '30'::text
            WHEN (pr.projected_due_date - pr.today) <= 60 THEN '60'::text
            WHEN (pr.projected_due_date - pr.today) <= 90 THEN '90'::text
            ELSE '+90'::text
        END AS projection_bucket,
        CASE
            WHEN pr.km_remaining IS NOT NULL AND pr.km_remaining <= 0::numeric OR pr.days_remaining IS NOT NULL AND pr.frequency_hours IS NULL AND pr.days_remaining <= 0 OR pr.hours_remaining IS NOT NULL AND pr.hours_remaining <= 0::numeric THEN 'VENCIDO'::text
            WHEN (pr.projected_due_date - pr.today) <= 7 OR pr.km_remaining IS NOT NULL AND pr.km_remaining <= (pr.frequency_km::numeric * 0.10) OR pr.hours_remaining IS NOT NULL AND pr.hours_remaining <= (pr.frequency_hours * 0.10) THEN 'URGENTE'::text
            WHEN (pr.projected_due_date - pr.today) <= 30 OR pr.km_remaining IS NOT NULL AND pr.km_remaining <= (pr.frequency_km::numeric * 0.25) OR pr.hours_remaining IS NOT NULL AND pr.hours_remaining <= (pr.frequency_hours * 0.25) THEN 'PRÓXIMO'::text
            ELSE 'NORMAL'::text
        END AS alert_status,
        CASE
            WHEN pr.km_remaining IS NOT NULL AND pr.km_remaining <= 0::numeric THEN 'KILOMETRAJE'::text
            WHEN pr.hours_remaining IS NOT NULL AND pr.hours_remaining <= 0::numeric THEN 'HOROMETRO'::text
            WHEN pr.days_remaining IS NOT NULL AND pr.frequency_hours IS NULL AND pr.days_remaining <= 0 THEN 'FECHA'::text
            WHEN pr.frequency_hours IS NULL AND pr.projected_due_date = pr.next_due_date THEN 'FECHA'::text
            WHEN pr.km_remaining IS NOT NULL AND pr.avg_daily_km > 0::numeric THEN 'KILOMETRAJE'::text
            WHEN pr.hours_remaining IS NOT NULL THEN 'HOROMETRO'::text
            ELSE 'FECHA'::text
        END AS due_driver,
    wo.id AS open_work_order_id,
    wo.ot_code AS open_work_order_code,
    wo.status AS open_work_order_status,
    pr.standard_tasks,
    pr.expected_parts,
    pr.site_id
   FROM proj pr
     LEFT JOIN LATERAL ( SELECT maintenance_work_orders.id,
            maintenance_work_orders.ot_code,
            maintenance_work_orders.status
           FROM maintenance_work_orders
          WHERE maintenance_work_orders.plan_id = pr.plan_id AND (maintenance_work_orders.status::text <> ALL (ARRAY['CERRADA'::character varying::text, 'CANCELADA'::character varying::text]))
          ORDER BY maintenance_work_orders.created_at DESC
         LIMIT 1) wo ON true
)
 SELECT
    f.plan_id,
    f.vehicle_plate,
    f.vehicle_id,
    f.vehicle_type,
    f.vehicle_status,
    f.plan_name,
    f.activity_description,
    f.frequency_km,
    f.frequency_days,
    f.frequency_hours,
    f.last_performed_km,
    f.last_performed_date,
    f.last_performed_hours,
    f.next_due_km,
    f.next_due_date,
    f.next_due_hours,
    f.current_odometer,
    f.current_hours,
    f.km_remaining,
    f.days_remaining,
    f.hours_remaining,
    f.avg_daily_km,
    f.avg_daily_hours,
    f.projected_due_date,
    f.projected_days,
    f.projection_bucket,
    CASE
        WHEN cov.plan_name IS NOT NULL AND f.alert_status <> 'NORMAL' THEN 'INCLUIDO'::text
        ELSE f.alert_status
    END AS alert_status,
    f.due_driver,
    f.open_work_order_id,
    f.open_work_order_code,
    f.open_work_order_status,
    f.standard_tasks,
    f.expected_parts,
    f.site_id,
    CASE WHEN f.alert_status <> 'NORMAL' THEN cov.plan_name END AS included_in
   FROM fin f
     LEFT JOIN LATERAL ( SELECT q.plan_name
           FROM proj q
          WHERE f.frequency_hours IS NOT NULL AND f.frequency_km IS NULL AND q.frequency_km IS NULL
            AND q.vehicle_plate = f.vehicle_plate AND q.plan_id <> f.plan_id
            AND q.frequency_hours > f.frequency_hours AND mod(q.frequency_hours, f.frequency_hours) = 0
            AND (q.next_due_hours <= f.next_due_hours OR q.hours_remaining <= 0)
          ORDER BY q.frequency_hours DESC
         LIMIT 1) cov ON true;

CREATE OR REPLACE FUNCTION public.mant_plan_reiniciar_incluidos()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $f$
BEGIN
  UPDATE public.maintenance_plans s SET
    last_performed_hours = NEW.last_performed_hours,
    last_performed_date  = GREATEST(s.last_performed_date, NEW.last_performed_date),
    last_performed_km    = GREATEST(s.last_performed_km, NEW.last_performed_km)
  WHERE s.vehicle_plate = NEW.vehicle_plate AND s.id <> NEW.id AND s.is_active
    AND s.frequency_hours IS NOT NULL AND s.frequency_hours < NEW.frequency_hours
    AND mod(NEW.frequency_hours, s.frequency_hours) = 0
    AND COALESCE(s.last_performed_hours, -1) < NEW.last_performed_hours;
  RETURN NULL;
END $f$;

DROP TRIGGER IF EXISTS trg_mant_plan_reiniciar_incluidos ON public.maintenance_plans;
CREATE TRIGGER trg_mant_plan_reiniciar_incluidos AFTER UPDATE OF last_performed_hours ON public.maintenance_plans
  FOR EACH ROW WHEN (NEW.is_active AND NEW.frequency_hours IS NOT NULL AND NEW.last_performed_hours IS NOT NULL
                     AND NEW.last_performed_hours > COALESCE(OLD.last_performed_hours, -1))
  EXECUTE FUNCTION public.mant_plan_reiniciar_incluidos();

DO $$
BEGIN
  IF position('INCLUIDO' IN pg_get_viewdef('public.vw_maintenance_projections'::regclass)) = 0
     OR position('frequency_hours IS NULL' IN pg_get_viewdef('public.vw_maintenance_projections'::regclass)) = 0
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_mant_plan_reiniciar_incluidos') THEN
    RAISE EXCEPTION 'preventivos-un-servicio no quedó aplicado';
  END IF;
END $$;

COMMIT;
