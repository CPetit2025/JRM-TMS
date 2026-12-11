-- Tipo de unidad «PLATAFORMA» (plataforma elevadora / tijera) como equipo de almacén. Idempotente; se vuelve a aplicar
-- tras cada copia. La app separa Transporte y Equipos de almacén con la misma lista (src/lib/fleet-class.ts).
-- 1. vehicles.type acepta PLATAFORMA.
-- 2. Las funciones que eximen a los equipos de SOAT/RT y del pre uso de conductores incluyen PLATAFORMA en su lista
--    (check_asset_eligibility, fleet_sync_driver_unit y el pre uso). fe_build ya la reconocía.
-- 3. Las plataformas de tijera copiadas como «OTRO» (modelo con «tijera») pasan a PLATAFORMA. En la nube hay que
--    cambiar su tipo en Flota 360° (o aplicar este mismo cambio allá con su propio procedimiento).
BEGIN;

ALTER TABLE public.vehicles DROP CONSTRAINT IF EXISTS vehicles_type_check;
ALTER TABLE public.vehicles ADD CONSTRAINT vehicles_type_check CHECK (type::text = ANY (ARRAY[
  'CAMION', 'CAMIONETA', 'FURGON', 'TRAILER', 'TRACTO', 'SEMIRREMOLQUE',
  'MONTACARGAS', 'APILADOR', 'TRANSPALETA', 'PLATAFORMA', 'OTRO']::text[]));

DO $$
DECLARE f record; def text; nuevo text;
BEGIN
  FOR f IN SELECT p.oid, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.prokind = 'f'
             AND p.proname IN ('check_asset_eligibility', 'fleet_sync_driver_unit',
                               'select_driver_preuse_unit_before_daily_guard', 'select_driver_preuse_unit_before_fleet',
                               'get_driver_preuse_context_before_daily_guard', 'get_driver_preuse_context_before_fleet')
  LOOP
    def := pg_get_functiondef(f.oid);
    -- Solo listas de tipos de equipo que aún no tienen PLATAFORMA: ('MONTACARGAS', 'APILADOR', 'TRANSPALETA'[, 'ELEVADOR'])
    nuevo := regexp_replace(def, '(''APILADOR'',\s*''TRANSPALETA''(,\s*''ELEVADOR'')?)\)', '\1, ''PLATAFORMA'')', 'g');
    IF nuevo <> def THEN
      EXECUTE nuevo;
      RAISE NOTICE 'tipo-equipos: % incluye PLATAFORMA', f.proname;
    END IF;
  END LOOP;
END $$;

-- Si el formato de una función cambió y la regex no encontró su lista, fallar en vez de seguir sin aviso.
DO $$ BEGIN
  IF pg_get_functiondef('public.check_asset_eligibility'::regproc) !~ '''PLATAFORMA''' THEN
    RAISE EXCEPTION 'tipo-equipos: check_asset_eligibility no incluye PLATAFORMA; revisar el parche';
  END IF;
END $$;

UPDATE public.vehicles SET type = 'PLATAFORMA'
 WHERE type = 'OTRO' AND (coalesce(model, '') ILIKE '%tijera%' OR coalesce(plate, '') ILIKE 'TIJERA%');

COMMIT;
