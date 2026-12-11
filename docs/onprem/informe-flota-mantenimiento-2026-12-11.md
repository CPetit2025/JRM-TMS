# Informe · Módulo Flota y Mantenimiento (11-dic-2026)

Análisis completo previo a la limpieza del módulo, hecho con un revisor experto en mantenimiento de flotas
(transporte y equipos de almacén). Solo lectura: código de `onprem/base` y base local copiada de producción.
Las cifras marcadas ✔ se volvieron a comprobar en la base antes de escribir este informe.

## 1. Resumen

1. **El taller trabaja fuera del sistema.** Las 42 OT abiertas están en BORRADOR ✔ (38 preventivas sin aprobar);
   23 de las 55 cerradas nunca pasaron por «En proceso»; 0 repuestos consumidos, 0 proveedores, 0 neumáticos.
2. **El costo no se puede creer todavía.** 53 de 55 OT cerradas no tienen costo ✔ (`work_order_costs`: 2 filas ✔).
   Por eso el Centro muestra «Gasto 12 meses» S/ 120 275 (sale del Excel histórico + Caja) y el libro de costos
   (Finanzas, ficha, TCO) apenas S/ 75 de mantenimiento en 365 días.
3. **Los 12 equipos de almacén salen NO APTO** ✔ por preventivos vencidos calculados con un horómetro que nadie
   registra: 0 lecturas de horas fechadas ✔. No es la póliza (esa es solo una observación, y la tienen las 22).
4. **«Liberar para operar» cancela las OT abiertas y cierra fallas sin OT** ✔. Explica parte de las 66 OT canceladas
   de 163 ✔ y de las fallas cerradas sin OT; ese trabajo desaparece del MTTR y del costo.
5. **Permisos de pantalla incompletos.** 9 de 12 pantallas muestran botones de escritura sin comprobar permiso de
   escritura (sin verificar si la base los rechaza).
6. **Reglas de transporte aplicadas a equipos:** odómetro en formularios de montacargas, neumáticos solo por km,
   ninguna plantilla de inspección para equipos.
7. **Menú más limpio posible: de 13 a 9 entradas**, uniendo pantallas que hacen lo mismo.

## 2. Hallazgos

### 2.1 Flujo del taller

| Sev. | Hallazgo | Recomendación |
|---|---|---|
| Alta | Pre uso solo para transporte: 219 inspecciones, todas de 6 camiones. «Nueva inspección» queda sin plantillas (la ficha lleva a un callejón sin salida). | Plantillas para montacargas, apilador y plataforma, o quitar la acción hasta tenerlas. |
| Alta | OT sin ciclo: 38 preventivas en BORRADOR (hasta 14 días); 23 de 28 preventivas cerradas sin lectura de ejecución (el plan se reinicia sin km/horas reales). | Aprobar o programar en lote; exigir la lectura al cerrar. |
| Alta | «Liberar para operar» cancela OT (también preventivas) y cierra fallas. | Liberar con observación sin cancelar, o cerrar con resultado «liberada sin reparar». |
| Media | Tres formas de registrar una falla (pantalla Fallas, `reportar_falla` desde Despacho/Torre, `submit_maintenance_request` sin uso). Una inspección crea una falla por ítem. | Un solo camino; agrupar fallas por inspección. |
| Media | El horómetro se escribe en tres lugares y uno (`fe_save_hours`) no actualiza la unidad. | Un solo registro de lecturas. |

### 2.2 Pantallas

| Sev. | Hallazgo | Recomendación |
|---|---|---|
| Alta | Botones de escritura sin control de permiso en Fallas, Inspecciones, Documentos, Neumáticos, Repuestos, Proveedores, Preventivos, Plan anual, lista de Flota y «Nueva OT». Afecta a Jefe de Distribución y Soporte Mecánico (solo lectura). | Controlar todas con el permiso de escritura, como ya hacen la ficha y Soporte. |
| Media | Pantallas que se pisan: Centro y Resumen y alertas (mismo cálculo; Resumen no sigue el selector de clase); Plan anual y Preventivos (dos planificaciones); Soporte y Fallas (mismo backlog, «tomar falla» en ambas); Finanzas, Centro y Eficiencia de Flota (tres costos por km). | Unir (ver menú propuesto). |
| Media | El Centro apila 4 bloques (asistente, historial sin filtro de clase, KPI, resumen); su lista de estados omite FUERA_DE_SERVICIO. | Un Centro con KPI por clase y alertas accionables. |
| Baja | Etiquetas confusas: «Liberar para operar» y «Liberar unidad» juntas; «TCO del periodo» que hoy es 100 % alquiler; pago de multas con una ventana del navegador. | Renombrar y usar diálogos propios. |
| Baja | Pantallas sin datos: Proveedores (0), Neumáticos (0), Repuestos (kardex 0; los 26 repuestos «bajo mínimo» son ruido). | Ocultar hasta que se usen. |
| Baja | Errores de carga sin aviso en el resumen del Centro, la serie de Finanzas y listas de OT. | Avisar al usuario. |

### 2.3 Transporte frente a equipos

| Sev. | Hallazgo | Recomendación |
|---|---|---|
| Media | La ficha muestra «Próx. km / Km restantes» a montacargas; los formularios piden siempre odómetro y horómetro; neumáticos modela km y reencauche (no aplica a llanta sólida). | Formularios y columnas según la clase. |
| Media | «Un servicio por unidad» solo cubre planes por horas: plataformas y apilador tienen Mensual, Trimestral y Anual que se cuentan por separado. 12 planes de TIJERA siguen con tipo OTRO. | Decidir si aplica a calendario (pregunta 6); corregir el tipo. |
| Media | Póliza «no registrada» en las 22 unidades (0 pólizas cargadas): no aporta. ARB976 (semirremolque) NO APTO por SOAT: confirmar con Legal. | Definir qué tipos exigen póliza y SOAT. |
| Baja | La lista de tipos de equipo está repetida en 29 funciones de la base y en la app (que incluye ELEVADOR, tipo que la base no admite). | Un catálogo único de tipos con su clase. |

### 2.4 Calidad de datos (base local)

| Control | Resultado |
|---|---|
| Unidades sin tipo, familia o plan | 0 de 22 |
| Equipos sin lecturas de horas fechadas | 12 de 12 ✔ |
| Transporte sin lectura de km en más de 30 días | 4 (BHW001, F6E535 desde 04-oct; C8T802, ARB976 nunca) |
| Camiones con horómetro absurdo | 5 (BDJ943: 236 387 h) |
| Planes con tipo distinto al de la unidad | 12 |
| OT en BORRADOR | 42 ✔ (41 sin cambios hace más de 7 días) |
| OT canceladas | 66 de 163 ✔ (37 con motivo «Error») |
| OT cerradas sin costo | 53 de 55 ✔ |
| Fallas cerradas sin OT | 9 |
| Documentos con archivo adjunto | 0 de 25 |
| Documentos inactivos vencidos marcados «VIGENTE» | 6 |
| Activo duplicado | ARB976 (como semirremolque y dentro de BCW838/ARB976) |
| `maintenance_status` = AL_DIA con preventivos vencidos | 12 (columna heredada sin uso) |

### 2.5 Indicadores

| Sev. | Indicador | Problema | Práctica recomendada |
|---|---|---|---|
| Alta | Costo de mantenimiento | S/ 120 275 (Plan anual, Centro) vs S/ 75 (libro, Finanzas, ficha). | Una fuente, o «histórico Excel» y «sistema» separados y rotulados. |
| Media | Preventivos vencidos | 22 (Plan anual, Centro) vs 21 (Preventivos): falta el plan de BHW001. | Activar o retirar ese plan. |
| Media | Disponibilidad 96,99 % | Horas de calendario; solo OT con inicio de parada; suma equipos al 100 % y no descuenta NO APTO. | Sobre tiempo planificado de operación, por clase, descontando bloqueadas/NO APTO. |
| Media | MTBF 893,9 h | Calendario, mezcla clases; Plan anual usa otra definición (días). | Transporte: km entre fallas; equipos: horas de horómetro. |
| Media | «OT abiertas 42» | Incluye borradores. | Separar «por aprobar» de «en curso». |
| Baja | Costo por km | Excluye unidades sin km en el periodo (CJS716 S/ 3 677 queda fuera). | Mostrar el costo aunque no haya km. |

### 2.6 Limpieza técnica

- Archivos demasiado grandes: Flota 1 176 líneas (casi todo en una función), Órdenes de trabajo 954 (detalle de OT ~525).
- Datos sin tipo (`any`): 13 en Flota, 1 en otros 6 archivos.
- Formato de soles repetido 9 veces (con 0 o 2 decimales según la pantalla); fechas y normalización de placa duplicadas.
- 5 funciones de base sin uso; 7 tablas heredadas vacías; columnas duplicadas en unidades y OT.

## 3. Plan de limpieza propuesto

| Etapa | Alcance | Esfuerzo | Riesgo |
|---|---|---|---|
| 1. Permisos | Control de escritura en las 9 pantallas y la lista de Flota | Bajo | Bajo |
| 2. Datos | Horómetro real de los 12 equipos; quitar horas absurdas de camiones; resolver ARB976; tipo de 12 planes; 6 documentos; aprobar o cancelar 38 borradores | Bajo–medio | Bajo |
| 3. Flujo | Liberar sin cancelar OT; un solo registro de falla; lectura obligatoria al cerrar | Medio | Medio (toca Despacho) |
| 4. Costos e indicadores | Una fuente de costo; disponibilidad y MTBF por clase y sobre horas de operación | Medio | Medio |
| 5. Equipos | Plantillas de pre uso por tipo; formularios km u horas según clase; catálogo de tipos | Medio | Medio |
| 6. Menú | Unir y retirar pantallas | Medio | Bajo |
| 7. Código | Partir los dos archivos grandes; formato único; retirar funciones, tablas y columnas heredadas | Alto | Medio |

**Menú propuesto (9 entradas):**

- **Inicio:** Centro de Control (con el resumen y alertas dentro).
- **Detectar:** Inspecciones · Fallas (con el tablero de Soporte como pestaña).
- **Planificar:** Plan de mantenimiento (una pantalla: Proyección, Planes, Lecturas, Programador, Presupuesto).
- **Ejecutar:** Órdenes de trabajo · Repuestos.
- **Activos:** Flota 360° · Documentos · Neumáticos (oculto en Equipos).
- **Sale del módulo:** Finanzas y TCO → Eficiencia de Flota; Conductores → Personal; Proveedores → Maestros
  mientras esté vacío. Jornadas y Alquiler quedan en Operación.

## 4. Decisiones de negocio pendientes

1. Histórico del Excel (hasta 30-jun): ¿se muestra junto al costo del sistema, se migra a OT o se archiva?
2. «Liberar para operar»: ¿cierra la OT, la cancela o la deja abierta con observación?
3. Equipos: ¿un preventivo vencido bloquea su uso o solo alerta? ¿Quién registra el horómetro y cada cuánto?
4. ¿Se exige póliza de seguro? ¿A qué tipos?
5. ¿El semirremolque requiere SOAT? (consultar con Legal)
6. ¿«Un servicio por unidad» aplica también a planes de calendario (Mensual dentro de Trimestral dentro de Anual)?
7. Disponibilidad: ¿24×7 o por turno de operación? ¿Por clase?
8. Proveedores, Neumáticos y Repuestos: ¿se van a usar? Si no, se ocultan.

**Sin verificar:** si la base rechaza las escrituras de los roles de solo lectura; la vista en el navegador; datos de
producción (una nueva copia traería de vuelta las 7 OT canceladas en local).
