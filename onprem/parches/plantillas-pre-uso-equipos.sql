-- Plantillas de inspección de pre uso para equipos de almacén (etapa 5 del informe del 11-dic-2026). Hasta ahora solo
-- existían FR-DT 007 (vehículos) y el checklist de la app del conductor, así que «Nueva inspección» de un montacargas
-- o una plataforma quedaba sin plantilla. Los ítems siguen la práctica habitual de pre uso de equipos (frenos,
-- dirección, mástil, horquillas, fugas, dispositivos de seguridad); los críticos dejan la unidad NO APTA.
-- Idempotente (por código); se vuelve a aplicar tras cada copia. No pide odómetro: el equipo se controla por horómetro.
-- Solo local. Se pueden ajustar desde Inspecciones › Plantillas.
BEGIN;

INSERT INTO public.checklist_templates (code, name, type, active, asset_types, requires_signature, requires_odometer, description)
SELECT v.code, v.name, 'PREOPERACIONAL', true, v.tipos, true, false, v.descr
FROM (VALUES
  ('PRE_USO_MONTACARGAS', 'Pre uso de montacargas, apilador y transpaleta', ARRAY['MONTACARGAS', 'APILADOR', 'TRANSPALETA'],
   'Inspección diaria antes de operar el equipo. Registre el horómetro.'),
  ('PRE_USO_PLATAFORMA', 'Pre uso de plataforma elevadora (tijera)', ARRAY['PLATAFORMA'],
   'Inspección diaria antes de elevar personal. Registre el horómetro.')
) AS v(code, name, tipos, descr)
WHERE NOT EXISTS (SELECT 1 FROM public.checklist_templates t WHERE t.code = v.code);

INSERT INTO public.checklist_items (template_id, code, text, is_critical, response_type, position)
SELECT t.id, i.code, i.texto, i.critico, 'OK_MAL', i.pos
FROM public.checklist_templates t
JOIN (VALUES
  ('PRE_USO_MONTACARGAS', 'MC01', 'Frenos de servicio y de estacionamiento funcionan', true, 1),
  ('PRE_USO_MONTACARGAS', 'MC02', 'Dirección responde sin juego excesivo', true, 2),
  ('PRE_USO_MONTACARGAS', 'MC03', 'Bocina y alarma de retroceso funcionan', true, 3),
  ('PRE_USO_MONTACARGAS', 'MC04', 'Cinturón de seguridad en buen estado', true, 4),
  ('PRE_USO_MONTACARGAS', 'MC05', 'Horquillas sin fisuras, dobleces ni desgaste excesivo', true, 5),
  ('PRE_USO_MONTACARGAS', 'MC06', 'Mástil y cadenas sin daños, holguras ni falta de lubricación', true, 6),
  ('PRE_USO_MONTACARGAS', 'MC07', 'Controles de elevación, descenso e inclinación funcionan', true, 7),
  ('PRE_USO_MONTACARGAS', 'MC08', 'Sin fugas de aceite hidráulico, combustible o refrigerante', true, 8),
  ('PRE_USO_MONTACARGAS', 'MC09', 'Guarda superior (techo protector) y respaldo de carga firmes', true, 9),
  ('PRE_USO_MONTACARGAS', 'MC10', 'Ruedas o llantas sin cortes, desprendimientos ni desgaste excesivo', false, 10),
  ('PRE_USO_MONTACARGAS', 'MC11', 'Luces y baliza funcionan', false, 11),
  ('PRE_USO_MONTACARGAS', 'MC12', 'Nivel de aceite y refrigerante, o carga de batería, correctos', false, 12),
  ('PRE_USO_MONTACARGAS', 'MC13', 'Placa de capacidad legible', false, 13),
  ('PRE_USO_MONTACARGAS', 'MC14', 'Extintor presente, cargado y con precinto', false, 14),
  ('PRE_USO_MONTACARGAS', 'MC15', 'Asiento, espejos y peldaños en buen estado', false, 15),
  ('PRE_USO_PLATAFORMA', 'PL01', 'Parada de emergencia funciona en la canasta y en la base', true, 1),
  ('PRE_USO_PLATAFORMA', 'PL02', 'Barandas, puerta de acceso y traba firmes', true, 2),
  ('PRE_USO_PLATAFORMA', 'PL03', 'Alarma o sensor de inclinación funciona', true, 3),
  ('PRE_USO_PLATAFORMA', 'PL04', 'Descenso de emergencia funciona', true, 4),
  ('PRE_USO_PLATAFORMA', 'PL05', 'Tijera sin fisuras; pasadores y seguros colocados', true, 5),
  ('PRE_USO_PLATAFORMA', 'PL06', 'Sin fugas en el sistema hidráulico', true, 6),
  ('PRE_USO_PLATAFORMA', 'PL07', 'Frenos y controles de traslación funcionan', true, 7),
  ('PRE_USO_PLATAFORMA', 'PL08', 'Punto de anclaje del arnés en buen estado', true, 8),
  ('PRE_USO_PLATAFORMA', 'PL09', 'Batería cargada y bornes sin sulfato', false, 9),
  ('PRE_USO_PLATAFORMA', 'PL10', 'Ruedas sin daños', false, 10),
  ('PRE_USO_PLATAFORMA', 'PL11', 'Alarma de movimiento y descenso funciona', false, 11),
  ('PRE_USO_PLATAFORMA', 'PL12', 'Placa de capacidad y advertencias legibles', false, 12)
) AS i(plantilla, code, texto, critico, pos) ON i.plantilla = t.code
WHERE NOT EXISTS (SELECT 1 FROM public.checklist_items x WHERE x.template_id = t.id AND x.code = i.code);

DO $$
BEGIN
  IF (SELECT count(*) FROM public.checklist_items i JOIN public.checklist_templates t ON t.id = i.template_id
      WHERE t.code IN ('PRE_USO_MONTACARGAS', 'PRE_USO_PLATAFORMA')) < 27 THEN
    RAISE EXCEPTION 'plantillas-pre-uso-equipos: faltan ítems';
  END IF;
END $$;

COMMIT;
