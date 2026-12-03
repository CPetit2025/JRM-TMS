# Valorización de alquiler seco — CJS716 (Hyundai H100, Transportes Valeriani)

Migración `20261005120000_alquiler_valorizacion.sql` · prueba `supabase/tests/caja_c33_alquiler_valorizacion.test.sql`.

## Qué se cargó (agosto, setiembre y octubre 2026)

Del Excel `VALORIZACION_ALQUILER_CJS716_H100_-_AGOSTO_SETIEMBRE.xlsx`:

| Dato | Destino |
|---|---|
| Hoja BD CJS716 (145 viajes: guía, OT/OC, área, conductor, cliente, zona, destino, km) | `lease_usage_records` |
| GPS diario de setiembre (30 días: km, odómetro, tiempo, paradas) | `lease_gps_days` |
| Condiciones del contrato | `vehicle_lease_contracts` (contrato de CJS716 desde 01/08/2026) |
| Liquidaciones | `lease_settlements`; los períodos sin aprobación quedan en **BORRADOR** y los cierres aprobados se conservan |

La recarga trae las 145 filas de `BD CJS716` con placa CJS716: 37 viajes en agosto, 52 en setiembre y 56 en octubre.
Agosto y setiembre conservan los mismos totales de km de las liquidaciones previas; octubre corrige una carga parcial
que había omitido viajes del 1 al 10. En octubre hay 4.148,90 km informados y 17 filas sin kilometraje. Los vacíos se
conservan como faltantes y no se completan con rutas, GPS u odómetros del sistema. La pestaña `Liquidación` se usa como
referencia de cálculo; su agregado no reemplaza el filtro de placa por fila. Desde noviembre la fuente vuelve al sistema.

## Factores del Excel

- Alquiler mensual S/ 3.676,92 sin IGV (maquinaria seca: sin conductor ni combustible).
- Base de 26 días: el costo diario es alquiler / 26 = S/ 141,42. Se usa para descontar los días fuera de servicio.
- 3.900 km incluidos por mes. El km adicional se cobra a S/ 1,9428 (km incluido 3.676,92 / 3.900 = 0,9428, más S/ 1).
  El tramo de 4 decimales se guarda en `excess_km_rate_exact`.
- Garantía de S/ 2.000.
- Los km de cada viaje son ida y vuelta. En agosto son estimados por destino; en setiembre, el GPS del día repartido entre los viajes.
- Los fletes facturados al cliente no forman parte del alquiler.

| Mes | Km | Exceso | Monto exceso | Subtotal | Total con IGV |
|---|---|---|---|---|---|
| Agosto | 4.293 | 393 | S/ 763,52 | S/ 4.440,44 | S/ 5.239,72 |
| Setiembre | 3.981 | 81 | S/ 157,37 | S/ 3.834,29 | S/ 4.524,46 |

**Observación:** en setiembre el GPS del arrendador registra 4.727,38 km. Hay 746,38 km en días sin viaje registrado,
que la valorización no cobra. La liquidación los muestra como "km fuera de ruta" para revisarlos con el arrendador.

## Octubre 2026: excepción de fuente Excel

La migración `20261220100000_cjs716_valorizacion_excel_ago_oct.sql` recarga los tres meses desde Excel y filtra las 145 filas
de `BD CJS716` cuya placa es CJS716. Conserva trazabilidad anulando los borradores anteriores y crea o actualiza liquidaciones en borrador, considerando 26 días
laborados para cada periodo no aprobado. Las liquidaciones APROBADAS no se modifican ni duplican; se conserva su instantánea
aprobada y las filas importadas quedan disponibles como valorización del Excel para consultas y cálculos posteriores. El cálculo considera 4.148,90 km, 248,90 km adicionales
a 1,9428 (S/ 483,56), alquiler mensual S/ 3.676,92, subtotal S/ 4.160,48 e IGV S/ 748,89; total S/ 4.909,37.
Los 17 kilometrajes vacíos permanecen faltantes y los fletes al cliente no se cargan al alquiler. El anexo PDF enumera los 56 viajes
en páginas continuas e incluye guía y OT/OC por fila, además del cliente, destino, conductor y km disponibles en la fuente.

## Desde noviembre: km por odómetro diario y una fila por servicio

El contrato tiene `km_source = 'RUTA'`. `calculate_lease_settlement` toma los km así:

1. Valorización importada, si existe en el periodo (agosto, setiembre y octubre 2026).
2. Rutas del sistema (`lease_route_services`, migración `20261231795000_alquiler_km_odometro_servicios.sql`, prueba C254):
   - **Km del día** = odómetro de CIERRE − odómetro de INICIO del checklist diario (`unit_odometer_readings`), con la misma
     lógica que Control de Jornada: si falta el cierre, se usa el INICIO siguiente (`ODOMETRO_INFERIDO`). Si el día no tiene
     odómetro, se usa el GPS de la app (`GPS_APP`); si no hay ninguno, `SIN_KM`.
   - **Una fila por servicio** (parada) con las columnas del Excel: tipo de operación, guía, OT/OC, área, conductor, licencia,
     cliente (o proveedor en los recojos de OC), zona (`lease_zona`, como la hoja «Datos Homologados»), destino (distrito),
     odómetros de partida, entrega y llegada, costos asignados al viaje (informativos) y observaciones.
   - El km del día se reparte por igual entre los servicios del día; la última fila lleva el redondeo, así la suma de las filas
     es el total liquidado.
   - Control: recorrido del odómetro del periodo (máximo − mínimo de las lecturas sin observación). La diferencia con lo liquidado
     se muestra como «km fuera de ruta» y no se cobra.
3. Odómetro del periodo (comportamiento anterior, por defecto en los demás contratos).

Antes (`lease_route_trips`, eliminada) se usaba el odómetro de cierre del despacho, que nunca se llena, y columnas de destino
que no existen en producción: en noviembre 2026, 21 de 31 viajes salían sin km y ninguno tenía cliente ni destino.

**Noviembre 2026 (CJS716):** 48 servicios en 18 días, 3.455 km (10 días con cierre y 8 con cierre inferido), control 3.496 km
(41 km fuera de ruta), sin exceso sobre 3.900 km: subtotal S/ 3.676,92, IGV S/ 661,85, total S/ 4.338,77.

**Exportar Excel** (en el cálculo y en el Documento): plantilla corporativa con la hoja «Liquidación» (supuestos, cálculo y
sustento) y la hoja «BD <placa>» con las 24 columnas del Excel de valorización.

## Pendientes

- Completar el RUC de Transportes Valeriani en Maestros › Proveedores logísticos. Se creó con `PEND-VALERIANI`.
- Aprobar las liquidaciones que sigan en borrador (setiembre y octubre, si no están aprobadas). Debe hacerlo un usuario distinto al que las registró, en
  Flota › Liquidaciones de alquiler.

## Documento, envío por correo y alerta del día 1

Migración `20261005130000_alquiler_envio_mensual.sql` · prueba `supabase/tests/caja_c34_alquiler_envio.test.sql`.

**Documento.** En Flota › Liquidaciones de alquiler, botón **Documento**. Es un A4 para presentar al arrendador:
- **Página 1:**
  - partes (arrendador y arrendatario), unidad y periodo;
  - resumen: km recorridos frente a los incluidos, km adicionales, días con viajes y total a pagar;
  - condiciones del contrato;
  - detalle del cálculo con la fórmula aplicada, IGV, total e importe en letras;
  - sustento del recorrido (fuente de km y control GPS), nota de fletes y firmas.
- **Anexo:** detalle de viajes, con 32 por página y el total.

Mientras la liquidación no esté aprobada, el documento lleva la marca de agua **BORRADOR**.

**PDF.** Se descarga con **Descargar PDF**. Son las mismas páginas del documento, en A4 (`Liquidacion_alquiler_<placa>_<AAAA-MM>.pdf`).

**Envío por correo** (botón **Enviar por correo**):
1. Para, CC, asunto y mensaje salen ya llenos con el resumen. Para y CC se toman del correo guardado en el contrato o del
   arrendador.
2. **Compartir PDF** (en Windows, Android o iPhone con Chrome o Edge) abre Outlook, Correo o WhatsApp con el PDF adjunto.
   **Outlook web**, **Gmail** y **Programa de correo** abren el correo listo y descargan el PDF para adjuntarlo.
3. **Marcar como enviada** registra la fecha, los destinatarios, el medio y el usuario en `lease_settlement_sends`. La
   liquidación aprobada no se modifica.

**Alerta mensual.** `lease_envio_recordatorio()` corre todos los días a las 08:05 con pg_cron:
- **Día 1:** la campana avisa a Flota y a Caja-Liquidaciones que hay que enviar la liquidación del mes anterior de cada
  contrato activo, con un enlace que la abre directamente.
- **Desde el día 3:** si sigue sin enviarse, avisa a diario como atrasada.
- En la página, un aviso arriba lista lo pendiente del mes con el botón **Abrir y enviar**, o **Preparar cálculo** si
  aún no se registró.

El sistema no tiene un servidor de correo propio. El envío sale desde el correo del usuario (Outlook o Gmail) y el
sistema guarda el registro.
