# Instalar JRM local en la PC servidor

Arquitectura y plan: [docs/onprem/arquitectura.md](../docs/onprem/arquitectura.md). Contexto completo para nuevas sesiones: [docs/onprem/contexto.md](../docs/onprem/contexto.md).

## Servidor elegido: CHI-DES-004 (10.30.100.13), la misma PC de los robots del ERP

Los robots (tareas `JRM*`, archivos en `%LOCALAPPDATA%\JRM-TMS`) son producción y no se tocan. Esta instalación
vive aparte: carpeta `C:\JRM-OnPrem`, tareas `OnPrem*`, puertos 3000 y 8000. Orden seguro:

1. **Diagnóstico (solo lectura, en cualquier momento):**
   `powershell -ExecutionPolicy Bypass -File onprem\diagnostico.ps1`. Revisar RAM libre, virtualización,
   puertos libres y el horario de los robots (columna `próximo`). Enviar el archivo que deja en el Escritorio.
2. **Ventana de mantenimiento** fuera del horario de carga del ERP (p. ej. sábado tarde): `wsl --install`,
   Docker Desktop y el **reinicio** que piden. Los robots se pierden como mucho una corrida; al volver, revisar que
   `JRM-TMS carga ERP` muestre `Ready` y un último resultado `0` (la alarma `vigilancia-robot-erp` avisa si no).
3. **Limitar la memoria de Docker** para que no compita con los robots: crear `%UserProfile%\.wslconfig` con
   `[wsl2]` y `memory=6GB` en dos líneas, y reiniciar WSL (`wsl --shutdown`).
4. `instalar.ps1`: espera a que ningún robot esté corriendo y al final confirma «Robots del ERP: sin cambios».

Limitación conocida: Docker Desktop arranca al iniciar sesión, no al encender el equipo (los robots sí corren sin
sesión). Para la prueba basta con dejar la sesión abierta; para el paso definitivo se cambia a Docker Engine dentro
de WSL, arrancado por una tarea al encender.

## Requisitos (una sola vez, como administrador)

- Windows 10/11 Pro o Windows Server, 16 GB de RAM o más, 100 GB libres en disco, IP fija en la red.
- WSL2: `wsl --install` y reiniciar.
- Docker Desktop (con WSL2), Git y Node.js 24.
- Esta rama clonada: `git clone -b onprem/base https://github.com/CPetit2025/JRM-TMS C:\JRM-OnPrem\app`

## Pasos

```powershell
cd C:\JRM-OnPrem\app
powershell -ExecutionPolicy Bypass -File onprem\instalar.ps1 -Servidor NOMBRE-O-IP-DEL-SERVIDOR
powershell -ExecutionPolicy Bypass -File onprem\copiar-produccion.ps1
powershell -ExecutionPolicy Bypass -File onprem\respaldo-diario.ps1 -ProbarRestauracion   # primer respaldo + prueba
powershell -ExecutionPolicy Bypass -File onprem\respaldo-diario.ps1 -Registrar             # como administrador
```

1. `instalar.ps1` descarga los archivos oficiales de Supabase autoalojado en `C:\JRM-OnPrem\supabase`, genera claves
   propias, levanta los contenedores, compila la app y la deja arrancando sola con Windows (puerto 3000).
2. `copiar-produccion.ps1` pide la cadena de conexión de la base en la nube y copia esquema, datos y usuarios
   **solo en lectura**. Reemplaza la base local entera; no toca la nube.
3. `respaldo-diario.ps1` respalda TMS y WMS (base completa, archivos de Storage y la llave de `db-config`) en
   `C:\JRM-OnPrem\respaldos\diario\AAAAMMDD-HHMM\`, con `manifiesto.txt` (SHA-256 y filas por tabla), y guarda 14
   días. `-ProbarRestauracion` restaura cada base en una base desechable y compara las filas tabla por tabla.
   `-Registrar` crea la tarea «OnPrem Respaldo diario» (02:30, el usuario que la registra, S4U: SYSTEM no ve la
   distro de WSL). Copie además esa carpeta a otro equipo o disco: un respaldo en el mismo disco no protege de su falla.

Las demás PC entran por `http://NOMBRE-O-IP-DEL-SERVIDOR:3000` con su usuario de siempre.

## Seguridad (fase 2.h)

- Postgres y el pooler solo en `127.0.0.1` (5432/6543 TMS; el WMS no publica su base).
- Studio (administración total de la base) solo desde el servidor: `http://127.0.0.1:3010`. En el gateway (8000/8100)
  la ruta `/` queda en DENY aunque se conozca la clave del panel: `wsl -d OnPremDocker -u root -- sh
  /mnt/c/JRM-OnPrem/app/onprem/wsl/seguridad-stacks.sh` (idempotente; reaplicar tras actualizar Supabase).
- Firewall: 3000, 3001, 8000, 8100 y los HTTPS 443, 8443, 3443, 8543 solo `LocalSubnet` (`admin-seguridad.ps1`).
- Claves propias en cada `.env` (ninguna de ejemplo) y `.env`/respaldos legibles solo por SYSTEM, Administradores y
  el usuario instalador.

### HTTPS interno

Caddy (`onprem/https`, desplegado en `/srv/onprem-https`) firma con una autoridad propia («JRM OnPrem Raiz»,
`C:\JRM-OnPrem\jrm-onprem-raiz.crt`, válida 10 años; certificados de servidor de 12 h que Caddy renueva solo):

| Sistema | HTTP actual | HTTPS |
|---|---|---|
| TMS app | `http://10.30.100.13:3000` | `https://10.30.100.13` |
| TMS API | `http://10.30.100.13:8000` | `https://10.30.100.13:8443` |
| WMS app | `http://10.30.100.13:3001` | `https://10.30.100.13:3443` |
| WMS API | `http://10.30.100.13:8100` | `https://10.30.100.13:8543` |

Cada PC o celular confía una vez en la raíz (Windows: doble clic en el `.crt` → Instalar → Equipo local → «Entidades de
certificación raíz de confianza»; Android: Ajustes → Seguridad → Instalar certificado CA). Las apps siguen compiladas
con las URL HTTP hasta el cambio (recompilar con las URL HTTPS y ajustar `SITE_URL`/`API_EXTERNAL_URL`).

## Restaurar un respaldo

Ejemplo con el TMS (para el WMS: `wms`, contenedor `wms-db`, puerto 5433, stack `/srv/jrm-wms`, proyecto `jrm-wms`).
`docker` es el de la distro: `wsl -d OnPremDocker -u root -- docker ...` o `. onprem\lib\docker.ps1`.

1. Detener las apps: tareas «OnPrem App» / «OnPrem WMS App» (Programador de tareas → Finalizar).
2. Si se perdió el servidor entero: reinstalar, levantar el stack y antes de cargar datos restaurar la llave:
   `docker run --rm -v jrm-tms_db-config:/c -v C:\...\AAAAMMDD-HHMM:/r alpine sh -c "cd /c && tar xzf /r/tms-db-config.tgz"`
   y los archivos: `wsl -d OnPremDocker -u root -- tar xzf /mnt/c/.../tms-storage.tgz -C /srv/jrm-tms/volumes/storage`.
3. Detener los servicios que usan la base (dejar solo `db`):
   `cd /srv/jrm-tms && docker compose -p jrm-tms stop auth rest realtime storage meta functions supavisor kong`
4. Cargar la base:
   ```powershell
   docker cp C:\JRM-OnPrem\respaldos\diario\AAAAMMDD-HHMM\tms.dump supabase-db:/tmp/r.dump
   docker exec supabase-db pg_restore -U supabase_admin -d postgres --clean --if-exists /tmp/r.dump
   ```
5. `docker compose -p jrm-tms up -d`, iniciar las tareas de las apps y entrar con un usuario conocido.

Para revisar un respaldo sin tocar nada, use `respaldo-diario.ps1 -ProbarRestauracion` (base aparte, se borra sola).

## Problemas comunes

- `docker compose` falla: `cd C:\JRM-OnPrem\supabase; docker compose -p jrm-tms logs --tail 50`.
- La app no abre: revisar `C:\JRM-OnPrem\app.log` y la tarea «OnPrem App» en el Programador de tareas.
- Errores al copiar: el script lista los primeros; los de «already exists» son esperables.

## Integración TMS ⇄ WMS locales

`integracion-local.ps1` (pide administrador, idempotente): genera una clave de integración propia del servidor en
`wms-app\.env.local` (fuera de git), guarda su hash en las dos bases **locales** (TMS `integration_keys`, WMS
`wh_tms_sync_state`) y registra «OnPrem Sincronizacion WMS-TMS» (SYSTEM, cada 5 min), que ejecuta
`sincronizar-wms-tms.ps1`: llama `GET http://127.0.0.1:3001/api/wms/tms-cron` con `CRON_SECRET`, como el Vercel Cron
de la nube. Registro: `C:\JRM-OnPrem\logs\sync-wms-tms.log` (`200 {"ok":true,...}`). Sin informes por 15 min el TMS
bloquea la salida («Sin respuesta del WMS»).

La copia desde la nube trae el hash de la clave de la nube: después de cada `copiar-produccion.ps1` volver a
ejecutar `integracion-local.ps1` (no cambia la clave, solo vuelve a poner su hash).

## Parches on-prem de la base local (`onprem\parches`)

Correcciones que solo viven en la base local (la nube no se toca). `aplicar-parches.ps1` ejecuta en orden los
`*.sql` de la carpeta, son idempotentes y `-Probar` los corre y deshace mostrando cuántas filas cambiarían.
**Después de cada `copiar-produccion.ps1` volver a ejecutarlo** (la copia trae otra vez los datos y funciones de la nube).

- `despachos-desde-st.sql`: todo DESPACHO VENTAS sale de ST-VENTAS-IMD. La derivación del ERP (desde 22-oct-2026)
  dejaba en 647/540 los despachos de lotes que pasan a ST y salen el mismo día; producción lo corrigió el 04-12 (#714)
  solo hacia adelante y solo si la guía viene en Salidas. El parche: (1) en `erp_derive_core`, guía sin Salidas → sale
  de ST con su traspaso; (2) historial: cada despacho derivado en 647/540 pasa a ST con su traspaso del mismo día
  (`ERP-T-STFIX-<id>`) en inventario y APT clásico. El stock final por bodega no cambia.
- `reporte-tn-reprocesos.sql`: `inv_reporte_tn` con desglose de **reproceso** (documento ERP «ERROR DE CONTRATO», lote
  `-E`) y **garantía** (lote `-G`) dentro de producción y despacho, y **devolución probable** (ingreso derivado del ERP
  de un producto y lote despachado un día anterior; el ERP no envía guías de recojo desde el 22-oct-2026). La pantalla
  `/apt/recepcion-despacho` (rama onprem/base) los muestra: KPI, columnas Reproceso / Desp. reproc., filtro «Solo
  reprocesos», vista previa y Excel.
- `reporte-tn-reprocesos-detalle.sql`: función `inv_reporte_tn_reprocesos(desde, hasta, almacén, OT)` con los materiales
  reprocesados (documentos «ERROR DE CONTRATO», lote `-E`): por documento y material (contratado/pendiente del ERP,
  producido y despachado en el período) y por movimiento. En `/apt/recepcion-despacho` se abre con clic en el KPI de
  reprocesos o en las celdas Reproceso / Desp. reproc. de cada OT; enlaza a la trazabilidad y exporta a Excel.
- `servicios-ejecutados.sql`: función `servicios_ejecutados_report(desde, hasta)` para Operación → **Servicios
  ejecutados** (`/despacho/servicios-ejecutados`): una fila por solicitud de cada viaje que salió, por transportista
  (JRM o proveedor), con placa, conductor, cliente, OT, OC/OS/RQ y costo en soles sin IGV. Terceros: FINAL con cierre
  económico CERRADO, si no PROGRAMADO; flota propia: tarifa referencial (`request_referential_freight`); EXTERNO: sin
  costo. El monto del viaje se reparte solo entre las solicitudes sin monto propio y cuadra al céntimo. Excel corporativo
  con costo de terceros y tarifa referencial en columnas separadas.
- `cierre-ruta-falso-flete.sql`: **Cerrar ruta** con sustento pendiente y **falso flete**. «Cerrar ruta» exige que la
  ruta haya salido (salida, odómetro, salida del tercero o GPS); las paradas sin conformidad validada quedan pendientes
  de sustento con motivo obligatorio (si ninguna tiene sustento, solo el Jefe de Distribución); consume toda la reserva
  y solo marca entregadas las validadas. `dispatch_void_not_executed` anula una ruta en cierre operativo sin salida ni
  guías: libera la reserva y devuelve las solicitudes. El corte automático (`close_daily_dispatch_operations`) cierra
  solo las rutas en cierre operativo con todas sus paradas entregadas o rechazadas. La rebaja automática del flete al 50 % por
  rechazo del cliente quedó **sin efecto** (ver `zz-falso-flete-adicional.sql`); el rechazo solo se avisa. Torre de Control
  muestra «Ruta cerrada · sustento pendiente (n)» (`dispatch_closure_checks`); si después se rechaza la conformidad de
  una parada no entregada, la solicitud vuelve a «aprobada» para reprogramarse y el costo se ajusta en Costos por ruta.
- `zz-falso-flete-adicional.sql` (va al final: ajusta funciones de otros parches y falla si su texto cambió): **falso
  flete como costo adicional** (`transport_unloading_costs`, concepto `FALSO_FLETE`, con causa, motivo y sustento opcional).
  Se suma a un servicio ejecutado o es el único costo de uno suspendido; nunca se aplica solo. Lo registra Despacho
  (`false_freight_add`, o al cancelar/anular con `dispatch_suspend`) y siempre lo aprueba Cierre económico, que recién ahí
  descuenta la partida de la OT; sin OT queda en su OC/OS/RQ y no resta del importe aprobado para el flete. Se anula con
  `false_freight_void`. Servicios ejecutados lo muestra en columna aparte, incluidos los suspendidos (no cuentan como servicio).
- `zz-tercerizaciones-control.sql`: función nueva de solo lectura `outsourcing_control()`. Cruza cada solicitud de
  tercerización con la ruta que la atendió y lista los viajes de tercero sin solicitud (sin contar transportistas con
  tarifario). La bandeja deriva de ahí el estado real (`src/lib/outsourcing-control.ts`). No bloquea la programación.
- `zz-tercerizaciones-confirmacion.sql`: Compras responde **por correo** y el Supervisor de Transporte asigna al proveedor y registra
  esa respuesta (`outsourcing_assignment_confirm_mail`: quién, fecha y correo adjunto obligatorios; valida y confirma en un paso).
  Da `compras-tercerizaciones:write` al rol. Aprobar sin correo (`outsourcing_assignment_action`) sigue siendo del Administrador.
- `zz-tercerizaciones-ruta.sql`: **aplicar junto con la publicación de la pantalla** (sin ella no se podría programar terceros). El gasto del
  transporte de un tercero sin tarifario se confirma al armar la ruta: quién confirmó en Compras, fecha y correo adjunto, o urgencia con motivo
  (aviso al Jefe de Distribución y a cpetit). Grúa, montacargas, estiba y stocka no se bloquean: se liquidan en el cierre económico.
- `flete-tarifario.sql`: el **Tarifario de Transporte** es la base del flete de la flota propia. Al programar
  (`schedule_route_resources`) una ruta propia con servicios de OT debe llevar el costo del tarifario para su placa y
  paradas (`route_tariff_quote` / `quote_route_freight`); otro monto o sin tarifa solo con motivo y un jefe
  (Administrador o `control-presupuestal-recomendar`), evento `FLETE_EXCEPCION_TARIFARIO`. Los terceros siguen con el
  flete pactado, salvo `carriers.uses_freight_tariff` (RODTOBER E.I.R.L), que usa sus tarifas (`freight_rates.carrier_id`).
  Une alias de distritos (Cercado de Lima = Lima Cercado…) y cierra `schedule_dispatch*` a los usuarios.
  RODTOBER (un solo tráiler de 32 t) recibe solo las tarifas «Trailer 32 t» del tarifario propio, sin placa.
- `tarifario-tipos-unidad.sql`: deja los tipos de unidad del tarifario en las 5 unidades propias (H100 1.5 t, Volkswagen 4 t,
  Hino mediano 8.4 t, Hino 11 t, Trailer 32 t). Corrige BDK791, que la carga desde Excel dejó con 30 tipos «Hino 7…36 t».
  La grúa CFO930 usa el tarifario de BDJ943 y el JAC BHW001 el de CJS716 (copias editables aparte).
- `placas-homologadas.sql`: cada placa se guarda como en el maestro de unidades (`canonical_plate`). El tráiler queda «BCW838/ARB976»
  en el tarifario y el Registro de Servicios (antes «BCW838» y «BCW838 / ARB976»); triggers evitan que vuelva a pasar.

## Asistente de Flota (por reglas, sin IA)

`parches/asistente-flota.sql` (se aplica con `parches\aplicar-parches.ps1`, también tras cada copia): bloque
«Asistente de Flota» en el Centro de Control de Mantenimiento (`/mantenimiento`). Por cada unidad que no se puede
programar muestra el motivo del motor de elegibilidad, las OT que la detienen y el paso siguiente (liberar, ejecutar o
cerrar la OT, preventivo, documentos, bloqueo). Una unidad en ruta no cuenta como detenida. **No libera solo**:
«Liberar para operar» (`release_unit_for_operation`) y «Devolver a DISPONIBLE» piden confirmación y la base solo los
permite al Jefe de Distribución o a quien tenga `mantenimiento-liberacion` (regla de la fase 7). pg_cron
`asistente-flota` (cada 15 min, `asistente_flota_revisar()`) avisa en la campana a quien puede liberar, una vez por
día y unidad, más un resumen diario de unidades DISPONIBLE que no se pueden programar. Entre una copia y volver a
aplicar los parches, ese cron falla (la copia borra la función): aplicar los parches enseguida.

## Pesos faltantes (líneas del ERP sin peso)

`parches/pesos-faltantes.sql`: las líneas del ERP en unidades (UND · UNID · CIEN) que llegan sin peso no suman
toneladas. Se completa el peso por unidad con la mejor fuente: **Manual** (pantalla `/apt/pesos`) › **Maestro**
(`erp_peso_und`) › **Historial** (mediana del peso que el ERP dio al producto en otras líneas) › **Estimado** (pernería
de acero desde la descripción: diámetro × largo, tuerca y arandela; ±15 % frente a pesos conocidos). Cada línea
completada queda en `onprem_datos.peso_completado` con su origen: si aparece una fuente mejor se corrige y si el ERP
trae su propio peso deja de estar completada. pg_cron `pesos-completar` (cada 10 min) completa lo que traigan las
cargas de los robots y marca el inventario y los modelos APT para recalcular. Los pesos manuales viven en el esquema
`onprem_datos` (no lo borra la copia de producción). «Pesos de productos» (`/apt/pesos`): productos por impacto,
registro del peso real (permiso `apt-carga`, Administrador o Jefe de Distribución) y Excel para corregir el maestro
del ERP.

También completa las líneas del **contrato vigente** del ERP (`erp_contract_lines`, registradas en
`onprem_datos.peso_completado_ctr`) y luego actualiza el peso de los contratos (`erp_contratos_pesos_core`). Fuente
adicional **Similar** (entre Historial y Estimado): kg/m de la misma descripción con otro largo en metros
(`onprem_datos.peso_kgm`, se recalcula cada hora). Los servicios del contrato (SERVICIO A TERCEROS) no cuentan como
líneas sin peso. «Estimado» incluye perfiles de acero por geometría (`onprem_datos.peso_estimado_perfil`: vigas W en
lb/pie, tubos, perfiles plegados C/U/Z, ángulos, platinas, paneles y planchas), calibrado con 3 487 piezas de peso
conocido: 83 % dentro de ±35 % y la suma estimada igual a la real. Tras una copia, la tabla `public.onprem_pesos_marca` no existe: el parche olvida los ids registrados.

`parches/tipo-equipos.sql`: tipo de unidad `PLATAFORMA` (plataforma elevadora / tijera) como equipo de almacén: lo
admite `vehicles.type`, lo exime de SOAT/RT y del pre uso de conductores (misma lista que `src/lib/fleet-class.ts`) y
pasa a ese tipo las tijeras copiadas como `OTRO`. Para la nube haría falta una migración propia: no se aplica desde aquí.

`parches/enlaces-notificaciones.sql`: las notificaciones de Fallas y OT abren el registro exacto (`?falla=`, `?ot=`).
`notif_list` arma el enlace al leer, con el id de `dedupe_key`; no cambia disparadores ni filas. Solo local.

`parches/preventivos-por-horas.sql`: en un plan por horas solo el horómetro vence el preventivo; su plazo en días ya
no lo marca VENCIDO ni adelanta la fecha proyectada (decisión del 11-dic-2026). Cambia `vw_maintenance_projections`,
y con ella Preventivos, el programador diario de OT, la elegibilidad de la unidad y Flota 360°. Solo local.

`parches/preventivos-un-servicio.sql` (después de `preventivos-por-horas.sql`): un solo servicio por unidad. En los
planes por horas, el servicio mayor incluye a los menores cuya frecuencia lo divide: estos quedan `INCLUIDO` (columna
`included_in`), no cuentan como vencidos ni generan OT. Al registrar el mayor, un disparador reinicia los incluidos.
Solo local.

`parches/datos-mantenimiento.sql`: limpieza de datos sin decisiones de negocio: vacía el «horómetro» copiado en
unidades de transporte sin planes por horas (eran km antiguos), alinea el tipo de 12 planes con su unidad y marca
REEMPLAZADO los documentos inactivos que seguían VIGENTE. Solo local.

`parches/plantillas-pre-uso-equipos.sql`: plantillas de inspección de pre uso para equipos de almacén
(`PRE_USO_MONTACARGAS` para montacargas, apilador y transpaleta; `PRE_USO_PLATAFORMA` para tijeras), sin odómetro.
Solo local.

`parches/supervisor-flota.sql`: columna `mant_settings.supervisor_flota_id` (responsable fijo de las OT; valor inicial
Alejandro Camargo, no se pisa si ya tiene valor) y función `mant_ot_personal()`, que lista nombre y rol de supervisores
de transporte y Soporte Mecánico a quien ve OT (la RLS de `profiles` solo muestra el propio perfil). Solo local.

## Chat interno (burbuja flotante)

Parche `onprem\parches\chat-interno.sql` + `src\components\chat\`. Burbuja abajo a la derecha en todo el panel.

- **Quiénes:** usuarios activos del TMS (no conductores ni robot). «En línea» = panel abierto (latido en los últimos 90 s).
- **Conversaciones directas y grupos** (crear, renombrar, agregar; quitar solo el administrador; salir).
- **Adjuntos:** pegar capturas con Ctrl+V, arrastrar archivos, clip o botón de cámara (captura una ventana). Máx. 25 MB;
  bucket privado `chat` de Storage, carpeta = id de conversación; solo los miembros suben y leen.
- **Compartir pantalla:** botón de monitor en la conversación; los demás pulsan «Ver pantalla». WebRTC directo entre
  las PC de la red (sin servidor de medios). Capturar y compartir requieren entrar por **https://10.30.100.13**
  (el navegador lo exige); ver una pantalla funciona también por http. Si alguna PC está en otra subred y no conecta,
  instalar un TURN interno y ponerlo en `NEXT_PUBLIC_CHAT_ICE` (JSON de `RTCIceServer[]`), luego rebuild.
- **También en el WMS:** la misma burbuja aparece en el WMS (rama onprem/wms, src/components/chat). La ruta
  /api/chat/pase del WMS verifica su sesión, busca por correo al usuario activo del TMS (RPC chat_pase_usuario, solo
  rol de servicio) y firma un token de 1 h del TMS que se renueva solo. Configuración: onprem/chat-wms.ps1 (escribe
  CHAT_TMS_JWT_SECRET y CHAT_TMS_URL_PUBLICA en wms-app/.env.local, fuera de git), luego build del WMS y reinicio.
  Los componentes del chat son copia de los del TMS: al cambiarlos, copiarlos al WMS (menos ChatFlotante.tsx).
- **Llamadas de voz:** botón de teléfono en la conversación (directa o grupo); los demás ven «Unirse». Malla P2P
  (cada participante con cada otro; pensado para 2–8 personas), silenciar y colgar en la barra verde de arriba. El
  micrófono exige HTTPS. Al compartir pantalla, Chrome ofrece «Compartir también el audio» y el espectador lo escucha.
- **Avisos:** instantáneos por Realtime privado (`chat-u:<usuario>`), sonido, aviso con «Abrir», «(n)» en el título,
  notificación de Windows con la pestaña oculta (solo bajo HTTPS y con permiso).
- Datos en el esquema `onprem_datos` (la copia de producción no los borra).

Si `sync-wms-tms.log` muestra `duplicate key ... transport_requests_request_number_key`, el WMS local tiene una
solicitud copiada de la nube que no existe en el TMS local, y el TMS local creó otra con el mismo número. Pasa
cuando TMS y WMS se copian en momentos distintos. Solución: respaldar y borrar en el WMS local esa solicitud
(`transport_requests`, sus `transport_request_components` y `wh_tasks`) si no tiene picking ni Packing List, y
sincronizar. En el corte final, copiar TMS y WMS juntos, con los robots en pausa.
## Guías y retorno documentario

Reemplaza el Excel «DESPACHOS» del Asistente Documentario (pantalla `/despacho/guias`). Contrato:
`docs/onprem/guias-documentarias.md`. Solo base local; datos en `onprem_datos.guia_doc`, `guia_doc_incidencia` y
`guia_doc_evento` (la copia de producción no los borra).

- **Parche:** `onprem/parches/guias-documentarias.sql` (lo aplica `aplicar-parches.ps1`; idempotente). Crea las tablas,
  las funciones `guias_doc_*` y las políticas de Storage para el cargo de retorno (bucket `dispatch_documents`,
  rutas `<dispatch_id>/guias-retorno/<guia>/…` o `guias-retorno/<guia>/…`).
- **Sincronización:** pg_cron local `guias-doc-sincronizar` cada 15 min (`guias_doc_sincronizar(CURRENT_DATE - 60)`):
  trae guías del ERP (importaciones ACTIVAS) y del TMS, enlaza el despacho, completa solo campos vacíos no editados a
  mano y marca RETORNADA (conductor) si hay cargo o conformidad validada. A mano: `SELECT public.guias_doc_sincronizar('2026-08-01');`
- **Histórico del Excel:** `powershell -ExecutionPolicy Bypass -File onprem\importar-despachos-excel.ps1 -Archivo C:\ruta\DESPACHOS.xlsx [-Sincronizar]`
  (hojas `*2026*`, encabezado en la fila 3; lee con `importar-despachos-excel.cjs`, solo series T001/ND99). Idempotente:
  repetirlo no duplica. `guias_doc_importar` solo la ejecuta service_role / supabase_admin. Retorno «NO_APLICA» automático
  (recojo en planta) queda con fuente `AUTO`.
