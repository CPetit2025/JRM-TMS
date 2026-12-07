# Carga automática del ERP (Actualizable Despacho y Stock Bodega Despacho)

Hace solo lo que una persona hace cada día en **Almacén APT › Cargar datos del ERP** (`/apt/datos`), con los mismos
pasos y validaciones de la pantalla:

1. `refrescar.ps1`: abre cada Excel con Excel (oculto), **actualiza todo** (Power Query `Consulta1` →
   `DATAFLEX\FLEXLINE`, base `BDFLEXLINE`), comprueba que `Consulta1` trae filas y que `Fecha_Actualizacion` es de
   hoy, y guarda. Usa la credencial del origen de datos que Excel ya tiene guardada.
2. `cargar.mjs`: un robot con Microsoft Edge (sin ventana, `playwright-core`) entra al TMS con un usuario, abre
   `/apt/datos`, selecciona los dos archivos y pulsa **Aplicar carga y recalcular**. Espera el mensaje final (verde o
   de error). Cada intento queda además en el registro de cargas del ERP del TMS.
3. `ejecutar.ps1`: hace 1 y 2, guarda un log por ejecución y se programa en el Programador de tareas.

Los scripts están en `scripts/erp-auto/`.

## Requisitos

- PC con Windows en la red de JRM (llega a `DATAFLEX`), con Excel, Microsoft Edge y Node.js.
- Que en esa PC Excel ya actualice los dos libros a mano (**Datos › Actualizar todo**) sin pedir credenciales.
- Un usuario del TMS para el robot, con permiso de carga del ERP (`apt-carga`, Administrador o Jefe de Distribución) y
  de alta de OT desde el ERP. Conviene un usuario propio («carga ERP») para distinguir sus cargas en el registro.
- Los dos Excel en una carpeta fija (no en Descargas). Pueden estar abiertos: el robot copia los dos libros a
  `%LOCALAPPDATA%JRM-TMSerp-auto	rabajo`, refresca y sube esas copias, y no toca los originales.

## Carga también en el WMS

Después de cargar el TMS, el robot sube los mismos dos archivos a **Configuración › Actualizaciones** del WMS (`/almacen/actualizaciones`) con
`cargar-wms.mjs`. Usa la cuenta del robot de ingresos WMS (`%LOCALAPPDATA%JRM-TMSwms-autocredencial.xml`), que
necesita permiso `almacen-carga`. Si esa cuenta no está instalada, el log dice `AVISO Sin cuenta del robot WMS` y solo
se carga el TMS. Si la carga del WMS falla, la del TMS ya quedó aplicada y la tarea termina con resultado `1`.

## Lectura directa del ERP por SQL (sin Excel)

Si existe `%LOCALAPPDATA%JRM-TMSlexline.xml` (cuenta de solo lectura de `DATAFLEXFLEXLINE`, cifrada para el usuario
de Windows), los robots no abren Excel: `erp-sql.mjs` ejecuta los mismos procedimientos de las consultas de los libros
y escribe los Excel que luego se suben igual que antes.

| Libro | Procedimiento |
|---|---|
| Actualizable Despacho | `dbo.usp_Rpt_ChecklistContratosListado '2024-01-01'` |
| Stock Bodega Despacho | `despacho.usp_Rpt_StockBodegasListado` |
| entrada (robot WMS) | `despacho.usp_Rpt_EntradasBodegaListado` + columna Z «Cliente» |
| traspaso (robot WMS) | `despacho.usp_Rpt_TraspasosAPTListado` |
| Salidas de bodega | `despacho.usp_Rpt_SalidasBodegaListado` (hoja «Salida ST»): se sube como tercer archivo; fija la bodega de cada despacho (ST Ventas) y la derivación agrega el traspaso desde la bodega donde estaba el lote. Si no se puede leer, se carga igual y la bodega se deduce del stock. |

Las columnas que Excel calculaba (medidas, m³, pallets) no las usa la web y se omiten. El «Cliente» de entrada (antes
BUSCARX del Lote en el Actualizable) sale de `erp-autoclientes.json`, que deja cada carga del ERP. Sin
`flexline.xml` todo sigue como antes, con Excel.

Instalar los dos robots en una PC nueva (Node.js LTS y las carpetas `erp-auto` y `wms-auto` lado a lado):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .erp-autoinstalar-pc.ps1
```

Pide las cuentas del ERP, del TMS y del WMS, instala las tareas y hace una prueba sin cargar nada. Las tareas de la PC
anterior se deshabilitan para que no carguen dos veces.

## Instalar (una vez)

En PowerShell, desde la carpeta del repositorio:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\erp-auto\ejecutar.ps1 -Instalar -Actualizable "C:\ERP\Actualizable Despacho.xlsm" -Stock "C:\ERP\StockBodegaDespacho.xlsm" -Hora 07:00
```

Copia los scripts a `%LOCALAPPDATA%\JRM-TMS\erp-auto`, instala `playwright-core` y pide el usuario y la contraseña
del TMS. Se guardan cifrados con DPAPI: solo ese usuario de Windows, en ese equipo, puede leerlos. Además registra la
tarea **JRM-TMS carga ERP**: todos los días cada 3 horas desde la hora indicada, 5 veces (con 07:00: 07, 10, 13, 16 y 19 h).
No es cada hora porque cada carga ocupa la base de producción unos 13 minutos (subida, inventario y recálculos). Cada
ejecución tiene 55 minutos como máximo y no se superpone con la siguiente; volver a cargar el mismo día recalcula ese día sin duplicar. La tarea corre solo con la sesión de Windows
iniciada, porque Excel la necesita; si la PC estaba apagada, corre al encenderla. `instalar-pc.ps1` además desactiva la
suspensión con corriente y hace que las tareas `JRM*` despierten la PC: el robot de ingresos WMS corre cada 5 minutos
también de noche (el 04-12-2026 CHI-DES-004 no cargó el WMS de 19:52 a 07:55).

**Sin sesión abierta (desde el 07-12-2026).** Con la lectura por SQL las tareas ya no necesitan Excel: `instalar-pc.ps1`
pide la contraseña de Windows del usuario del robot y registra todas las tareas `JRM*` para que corran aunque nadie haya
iniciado sesión, con 3 reintentos cada 5 minutos si una ejecución falla. Así siguen cargando después de un reinicio de
Windows Update (el 06-12-2026 CHI-DES-004 se reinició a las 23:17 y no cargó hasta que alguien entró el lunes a las 08:19).
Al final corre una revisión real sin sesión. Si Windows rechaza la tarea, pedir a Sistemas el derecho «Iniciar sesión
como proceso por lotes» para ese usuario. **Si cambia la contraseña de Windows del usuario, repetir la instalación.**

**Alarma.** El workflow `vigilancia-robot-erp.yml` revisa cada 30 minutos desde GitHub (`scripts/erp-auto/vigilancia.sql`)
que haya una carga completa desde el último horario (con 45 min de margen) y que ningún «Actualizar ahora» lleve más de
15 minutos esperando. Si no, el run falla y GitHub avisa por correo: revisar que la PC del robot esté encendida y con red.

Probar sin aplicar nada (refresca los Excel, entra al TMS y lee los archivos en la pantalla):

```powershell
& "$env:LOCALAPPDATA\JRM-TMS\erp-auto\ejecutar.ps1" -Revisar
```

Ejecutar la carga completa ahora: el mismo comando sin `-Revisar`, o **Ejecutar** sobre la tarea en el Programador de
tareas.

## Revisar

- Log de cada ejecución: `%LOCALAPPDATA%\JRM-TMS\erp-auto\logs` (se guardan las últimas 400). La línea `OK …` repite
  el mensaje verde de la pantalla; `ERROR …` dice en qué paso falló.
- Programador de tareas › **JRM-TMS carga ERP** › «Resultado de la última ejecución»: `0` = bien, `1` = falló.
- En el TMS: `/apt/erp` › Cargas.

## Fallas comunes

| Mensaje | Qué hacer |
|---|---|
| `Sin conexión con el ERP (DATAFLEXFLEXLINE)` | El equipo no llega al servidor del ERP (red de la oficina). Conectarlo a la red de la oficina o a la VPN; la siguiente ejecución carga sola. |
| `Consulta1 no se actualizó` / quedó vacía | Abrir el Excel y actualizar a mano: si pide credenciales, volver a escribirlas en **Datos › Obtener datos › Configuración de origen de datos**. |
| `No se pudo iniciar sesión` | Cambió la contraseña del usuario del robot: repetir la instalación. |
| `el usuario no tiene permiso de carga del ERP` | Darle el permiso al usuario del robot. |
| `Lectura:` / `Carga:` | Es el mismo error que mostraría la pantalla; corregir y volver a ejecutar (la carga reanuda sin duplicar). |

Si cambian los textos de la pantalla `/apt/datos` (botón «Aplicar carga y recalcular», mensaje verde), hay que ajustar
`cargar.mjs`.

## «Actualizar ahora» desde la web (banner de actualización)

El TMS y el WMS muestran arriba de cada pantalla un banner con la última actualización del ERP (stock y contratos),
cuánto falta para la próxima automática y el botón **Actualizar ahora**. El botón **no reemplaza** las cargas a horas
fijas (07, 10, 13, 16 y 19 h): deja una solicitud (`erp_robot_runs`) y el robot la atiende en el minuto siguiente con
la misma carga completa (TMS y luego WMS). Mientras corre otra carga, la solicitud espera; nunca corren dos a la vez
(`carga.lock`).

Instalar una vez en la PC del robot, además de la instalación de horas fijas (desde la carpeta del repositorio):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\erp-auto\ejecutar.ps1 -InstalarSolicitudes -SupabaseUrl https://eojfsbogysifxrlrnjvx.supabase.co -SupabaseAnon <clave pública anon del TMS>
```

Registra la tarea **JRM-TMS carga ERP (Actualizar ahora)**, que cada minuto pregunta a las bases TMS y WMS si hay una
solicitud (en el TMS con la cuenta del robot; en el WMS sin sesión, solo responde sí o no). La base y la cuenta WMS se toman del robot de ingresos WMS
(`wms-auto`) si está instalado. Sin solicitud no deja log.
