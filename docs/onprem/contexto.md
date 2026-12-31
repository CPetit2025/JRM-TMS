# JRM local (on-premise): contexto para cualquier sesión que continúe el trabajo

Leer completo antes de hacer nada. Responder siempre en español. Actualizar la sección «Bitácora» al terminar cada tarea.

## Objetivo

Versión local del sistema JRM (TMS y luego WMS) que corra en una PC servidor dentro de la empresa, con las demás PC
entrando por el navegador con sus propios usuarios, sin depender de la nube. Motivo: si Vercel o Supabase bloquean la
cuenta (por ejemplo por falta de pago), la operación debe seguir.

## Reglas (no negociables)

1. **No tocar producción.** Producción es: las ramas `master` y `feature/warehouse-wms-portal`; los proyectos de Vercel
   `jrm-tms`, `jrm-tms-ebui` y `jrm-wms`; las bases de Supabase `eojfsbogysifxrlrnjvx` (TMS) y `glecgvomkaqmkfkhtxhi`
   (WMS); y los **robots del ERP que corren en CHI-DES-004** (tareas programadas `JRM*`, archivos en
   `%LOCALAPPDATA%\JRM-TMS`, leen FLEXLINE por SQL).
2. Todo el trabajo va en la rama **`onprem/base`**, que **nunca** se mergea a `master`. Su `vercel.json` desactiva las
   vistas previas de Vercel para `onprem/*`.
3. A las bases de la nube solo se accede **en lectura** (copia con `pg_dump` y `default_transaction_read_only=on`).
4. En CHI-DES-004 (actualizado 7-dic-2026 18:15): instalar software, crear tareas `OnPrem*`, editar `.wslconfig`,
   abrir puertos solo a la red interna y rehacer contenedores y bases locales está autorizado. Reiniciar solo entre el
   minuto :10 y el :50, sin tareas `JRM*` en Running y anotando antes en este archivo qué sigue (la carga del ERP corre
   a las horas en punto; un despliegue chocó con la de las 16:00). Antes y después de cada cambio, comparar una foto de
   las tareas `JRM*` (estado, usuario, horario, último resultado); si cambió algo, detenerse y avisar.
5. Las tareas y carpetas de esta instalación se llaman `OnPrem*` y `C:\JRM-OnPrem`: el instalador de los robots recorre
   todas las tareas `JRM*`, así que nunca usar ese prefijo.

## Decisiones del usuario (7-dic-2026)

| Tema | Decisión |
|---|---|
| Estilo | Oracle **Fusion / Redwood**, todo en español. Vista previa aprobada: https://claude.ai/artifact/8tYHxK9Lg2s6CSwuaMsuVK (Inicio y Despachos) |
| Servidor | **CHI-DES-004** (10.30.100.13), la misma PC de los robots, con cuidado de no afectarlos |
| Plataforma | Supabase autoalojado en Docker (PostgreSQL, Auth, Storage, RLS) + app Next.js en el mismo servidor |
| Código | Rama nueva `onprem/base` en `CPetit2025/JRM-TMS` |
| IA | Quitar todo lo que delate IA: asistente «JRM AI», avisos (nudges), textos con tono de generador, emojis en avisos |
| Plan | Aprobado (ver `docs/onprem/arquitectura.md`) |

## Paleta Redwood usada en el código

Tinta `#1F1D1B` (antes azul `#002855`) · hover `#45413D` · cabecera y menú `#2E2B28` · fondo `#F5F4F2` · bordes
`#E2DED9` / controles `#C9C4BE` · texto secundario `#5E5954` / `#6B655F` · enlaces `#1F5C99` · dato `#2F6FA8` ·
acento cobre `#C9772E` / `#E0A066` · alerta `#B3261E` · fuente Inter (next/font, se sirve desde el propio servidor).
Insignias: azul `#E3ECF5/#1F4A73`, verde `#E4EFE2/#2D5229`, ámbar `#FBEBD9/#7A3F0D`, gris `#ECEAE7/#45413D`.
Títulos y botones en frase («Armar ruta», no «Armar Ruta»). Sin círculos decorativos, sin títulos de colores en
mayúsculas, sin emojis.

## Qué hay hecho en `onprem/base`

| Commit | Qué |
|---|---|
| 9f3c6172 | Arquitectura y plan (`docs/onprem/arquitectura.md`); scripts `onprem/instalar.ps1`, `copiar-produccion.ps1`, `respaldo-diario.ps1`, `generar-claves.mjs` |
| ea1ff35a | Fuera el asistente JRM AI, nudges, `/api/jrm-ai`, botones y textos de IA; «Copiloto IA» → «Resumen de mantenimiento» |
| f6bd73b7 | `onprem/diagnostico.ps1` (solo lectura); el instalador espera a que ningún robot corra y verifica que las tareas `JRM*` sigan iguales |
| 3ac9ffe8 | Paleta Redwood en todo el sistema; cabecera, menú, fondo y fuente |
| 43ef71c1 | Inicio (Resumen ejecutivo) rediseñado |
| 47694b09 | Componentes compartidos (tablas, filtros, barra de estados, paginación, títulos) + Despachos + Torre de control |
| 7da3e651 | Torre de control muestra el error real (el mismo arreglo ya está en producción, PR #723) |

Todos validados con `tsc`, `npm run check:guards`, `next build` y lint sin errores nuevos, y revisados en el navegador
con un Supabase ficticio (usuario admin falso, tablas vacías). **Nada probado todavía contra datos reales.**

## Fases

1. Diseño y vista previa — **hecho**.
2. Servidor local con copia de las bases — **en curso en CHI-DES-004** (diagnóstico → WSL2 + Docker → `instalar.ps1` →
   `copiar-produccion.ps1`). Luego: WMS como segundo stack, archivos de Storage, tareas pg_cron una por una, robots del
   ERP escribiendo en la base local, respaldo diario a otra máquina.
3. Interfaz nueva módulo por módulo — **en curso**: hechos Inicio, Despachos, Torre de control y los componentes
   compartidos. Siguen Flota, Mantenimiento, Almacén APT, Caja, Comercial, Administración, app del conductor, login.
4. Publicación segura (túnel cifrado) para app de conductores con GPS, portal de transportistas y seguimiento de clientes.

## Pendientes conocidos

- La copia local no trae los archivos de Storage (buckets: `driver_evidence`, `evidence`, `outsourcing`, `signatures`,
  `dispatch_documents`, `audit_findings`) ni activa las 19 tareas `pg_cron` (a propósito: no enviar correos ni recalcular).
- Docker Desktop arranca al iniciar sesión; para el paso definitivo, Docker Engine dentro de WSL arrancado al encender.
- El aviso de retorno de Despachos descarga un sonido de `assets.mixkit.co`: sin internet no suena; cambiarlo por un archivo local.
- La lectura de comprobantes (`/api/extract-invoice`) usa OpenAI: necesita internet o se quita.
- La pantalla de login conserva parte del panel azul y rojo anterior.

## Cómo probar sin datos reales

Supabase falso: un servidor Node en `127.0.0.1:54321` que responde `/auth/v1/user` con un usuario admin,
`/rest/v1/profiles` con `{ is_active: true, roles: { name: 'admin' } }`, tablas con `[]` y `/rest/v1/rpc/*` con 404.
`.env.local` con `NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321` y la cookie `sb-127-auth-token=base64-<sesión>`.
Con la copia local levantada, probar contra ella en vez del falso.

## Plan de ejecución (modo autónomo, desde 7-dic-2026 18:15)

Mandato del usuario (7-dic-2026): migrar, mejorar, probar y dejar listo para instalar, sin pedir permiso salvo
contraseñas, riesgo para producción o robots, compras o cuentas externas, y activar la escritura de los robots o publicar
el túnel. Reinicio de CHI-DES-004 permitido solo entre el minuto :10 y el :50, sin tareas `JRM*` en Running, dejando
anotado aquí qué sigue y verificando después que «JRM-TMS carga ERP» esté Ready con resultado 0.
Estados: ✅ hecho · 🔄 en curso · ⏳ pendiente · ⛔ bloqueado (espera al usuario).

**Fase 2: servidor local**

| # | Tarea | Estado | Nota |
|---|---|---|---|
| 2.0 | Diagnóstico, Git, WSL2, Docker Desktop, reinicio, `.wslconfig` 6 GB | ✅ | Reinicio 17:15; robots Ready res 0 |
| 2.b1 | `instalar.ps1 -Servidor 10.30.100.13` | ✅ | INSTALAR_OK, «Robots del ERP: sin cambios», 11 contenedores healthy |
| 2.b2 | `copiar-produccion.ps1` (TMS) | ✅ | 10-dic: 318 tablas leídas de la nube en solo lectura (`C:\JRM-OnPrem\copias\tms`); se puede repetir la carga con `-SoloRestaurar` sin tocar la nube |
| 2.b3 | Verificar tablas, filas y usuarios contra la nube (solo lectura) y corregir errores del restore | ✅ | 318/318 tablas con filas iguales, 32/32 usuarios, 8 buckets, 34 políticas; login real con 3 usuarios de prueba locales (API). Falta prueba en navegador desde localhost |
| 2.a | Docker Engine en WSL arrancado por tarea `OnPrem*` al encender; medir RAM antes y después | 🔄 | ✅ Distro + Docker CE, tarea S4U sin `-Prueba`, stacks TMS y WMS en `/srv` (ext4, mirrored), scripts de Windows por `lib\docker.ps1`, **Docker Desktop desinstalado**. ⛔ Falta: 2.º reinicio con los dos stacks y HTTPS (ver «Retomar tras el reinicio») |
| 2.c | Storage: bajar los 6 buckets (solo lectura) y subirlos al local; verificar archivos y tamaño | ✅ | 10-dic: 430 archivos (80 MB) en 8 buckets, iguales a la nube en cantidad y bytes, 0 errores; dueños restaurados (420/420) |
| 2.d | pg_cron: inventario de las 19 tareas; activar solo las internas | ✅ | TMS 18/18 y WMS 7/7 activas como en la nube, sin fallas; `activar-pg-cron.ps1` (grupos, pausa, estado) |
| 2.e | WMS: copia de `glecgvomkaqmkfkhtxhi` en stack propio + app de `feature/warehouse-wms-portal` compilada sin tocarla (adaptaciones en `onprem/wms`) | 🔄 | ✅ Parches `onprem/wms` (cookie propia incluida), stack `jrm-wms` (:8100, mínimo), app compilada y probada en :3001, copia con `-Esquemas` probada. ✅ Copia 118/118 tablas y 8 usuarios, `admin-wms.ps1` corrido, :3001 en línea. Storage OK (bucket vacío también en la nube), ingreso del usuario OK. ⛔ Falta: integración TMS⇄WMS |
| 2.f | Robots: copia de la configuración apuntando a la base local, tarea `OnPrem*` DESACTIVADA | ⏳ | |
| 2.g | `respaldo-diario.ps1 -Registrar` a `C:\JRM-OnPrem\respaldos` + prueba de restauración en base aparte | 🔄 | ✅ Respaldo TMS+WMS (base, Storage, db-config, manifiesto) y restauración de prueba con filas idénticas. ⛔ Falta: el usuario registra la tarea (admin); copia fuera del disco |
| 2.h | Seguridad: claves propias, Studio/Postgres solo localhost, firewall solo red interna, HTTPS interno | 🔄 | ✅ Postgres/pooler 127.0.0.1; Studio solo 127.0.0.1:3010 (ruta «/» en DENY, 403 aun con clave); claves propias verificadas; permisos de .env/respaldos; Caddy HTTPS interno (443/8443/3443/8543) probado. ✅ `admin-seguridad.ps1` OK (firewall HTTPS, ACL, hora por NTP). ✅ Apps en HTTPS (`cambiar-a-https.ps1` + `admin-https.ps1`), sesión TMS probada. ⛔ Falta: instalar la raíz en las demás PC y celulares |

**Fase 3: interfaz Redwood sin IA** (cada módulo: tsc, `check:guards`, `next build`, lint, agente revisor, navegador
contra la copia local con usuarios de prueba solo en local: admin, despacho, conductor)

| # | Tarea | Estado |
|---|---|---|
| 3.1 | Flota (+ Eficiencia de flota) | ⏳ |
| 3.2 | Mantenimiento | ⏳ |
| 3.3 | Almacén APT | ⏳ |
| 3.4 | Caja | ⏳ |
| 3.5 | Comercial (clientes, contratos, proveedores) | ⏳ |
| 3.6 | Administración (usuarios, permisos, configuración, maestros) | ⏳ |
| 3.7 | App del conductor | ⏳ |
| 3.8 | Login sin el azul y rojo anteriores | ⏳ |
| 3.9 | Sonido de mixkit a archivo local; `/api/extract-invoice` oculto sin internet; otros recursos de internet a local | ⏳ |

**Fase 4: publicación segura (preparar, no activar)**

| # | Tarea | Estado |
|---|---|---|
| 4.0 | Dominio propio | ✅ `jrmlogistica.com` comprado en Cloudflare Registrar (cuenta del usuario, US$11.17/año, renovación automática, 10-dic-2026), DNS en la misma cuenta; scripts, Caddy y APK ya lo usan. `jrmlogistica.app` (Vercel) sigue solo para la nube hasta el corte. ⛔ Usuario: verificación en dos pasos en Cloudflare |
| 4.1 | Scripts de túnel (app del conductor, `/tracking`, terceros; panel de oficina desde afuera con Access) | ✅ **EN LÍNEA desde 10-dic-2026 19:00** (orden del usuario «PUBLICAR»): túnel `onprem-jrm` (3a75770e…) en el contenedor `onprem-tunel`; `tms.` público limitado, `api-tms.` sin `/auth/v1/signup` ni `/otp`, `oficina.` tras Cloudflare Access (equipo `jrmlogistica`, correos `@jrmsac.com.pe`). Dominio aplicado (`cambiar-a-dominio.ps1`, hosts del servidor, `admin-https.ps1`). Apagar: `tunel.ps1 -Detener` |
| 4.2 | APK apuntando al servidor local, sin publicar | ✅ preparado: `android-onprem.yml` (etiqueta `onprem-apk-*`, solo compila) + `JRM_APP_URL` en `build-apk.cjs`. Etiqueta `onprem-apk-2.0.0-100` empujada el 10-dic-2026 por orden del usuario («termina con todo»); el APK queda como artefacto del workflow, no se publica en app_versions |

**Entrega final**

| # | Tarea | Estado |
|---|---|---|
| 5.1 | `onprem/INSTALAR.md` | ⏳ |
| 5.2 | `onprem/instalar-todo.ps1` idempotente | ⏳ |
| 5.3 | Prueba de punta a punta (otra PC, despacho de prueba en local, apagar y encender) | ⏳ |
| 5.4 | Informe final (qué funciona, RAM y disco, riesgos, pendientes del usuario) | ⏳ |

**Siguiente paso si la sesión se corta:** leer esta tabla, comprobar el estado real (`docker ps`, tareas `OnPrem*` y
`JRM*`) y seguir con la primera tarea que no esté ✅.

## Bitácora

- 7-dic-2026: etapa 1 completa (diseño, plan, scripts, IA fuera, Redwood en Inicio, Despachos y Torre de control).
  Instrucciones para CHI-DES-004 entregadas al usuario.
- 7-dic-2026 17:00 · CHI-DES-004: diagnóstico (15,6 GB RAM, 6 GB libres, puertos libres, IP 10.30.100.13 por DHCP en
  Wi-Fi). Git 2.56 instalado con winget. `.wslconfig` con `memory=6GB` creado antes de instalar WSL.
- 7-dic-2026 17:15 · WSL2 3.0.5 y Docker Desktop 4.102 instalados; reinicio a las 17:15 (sin robots en Running).
  Verificado: tareas `JRM*` Ready res 0 al volver, `hello-world` OK, Docker ve 5,8 GB. La virtualización funcionó sin
  tocar la BIOS.
- 7-dic-2026 17:30 · `instalar.ps1 -Servidor 10.30.100.13`: INSTALAR_OK y «Robots del ERP: sin cambios». Supabase
  trae PostgreSQL 17.6 (no 15). 11 contenedores healthy; app responde en :3000 (307 al login). RAM libre tras
  levantar: 2,2 GB (WSL 5,2 GB). **Corrección 18:50:** se anotó que 5432/6543 no tenían regla de entrada; era falso:
  la regla «Docker Desktop Backend» deja entrar a todos los puertos desde cualquier origen (lo detectó el revisor).
- 7-dic-2026 18:00 · Primer intento de copia falló por contraseña. Se restableció la contraseña de la base TMS en la
  nube. **Pendiente del usuario:** actualizar el secreto `SUPABASE_DB_PASSWORD` en GitHub (lo usan `deploy-production`
  y `vigilancia-robot-erp`) y volver a rotarla, porque se pegó en el chat. Los robots no la usan (van por la API).
- 7-dic-2026 18:15 · Mandato autónomo recibido; «Plan de ejecución» creado.
- 7-dic-2026 18:35 · Inventarios por agentes (solo lectura): `inventario-internet.md` (APK fijado a Vercel; mapas,
  OSRM/Nominatim; la lectura de comprobantes usa **Gemini**, no OpenAI), `inventario-pg-cron.md` (18 vigentes + 1
  desprogramada, **todas internas**, ninguna envía correo), `inventario-storage.md` (8 buckets, no 6: también
  `caja_receipts` y `jrm-android-installers`; URLs absolutas de la nube en columnas de Mantenimiento; ~30 políticas de
  `storage.objects` que el `DROP SCHEMA public CASCADE` borra), `inventario-wms.md` (misma app con
  `NEXT_PUBLIC_DEPLOYMENT_SYSTEM=wms`; necesita rama `onprem/wms` por `deployment-isolation.mjs` y `login-system.ts`).
  **Alerta:** `login-system.ts` no reconoce URLs `http://` locales: el login real del TMS local probablemente falla
  (las pruebas anteriores usaban cookie inyectada). Se revisa al tener la copia.
- 7-dic-2026 18:35 · Copia TMS (1.ª versión del script) falló a los 28 min en `apa_movements`: «SSL connection has been
  closed unexpectedly» por el pooler; la lectura iba a ~5 KB/s. Base local intacta (falla antes de borrar).
- 7-dic-2026 18:50 · Seguridad: 5432/6543 estaban abiertos a la red (regla «Docker Desktop Backend»: todos los puertos,
  cualquier origen). Corregido con `onprem/supabase/docker-compose.override.yml` (`ports: !override` a 127.0.0.1) y
  `COMPOSE_FILE` en `.env` (el oficial fija solo `docker-compose.yml`). Verificado con `Get-NetTCPConnection`: 5432 y
  6543 solo en 127.0.0.1; pooler healthy. Reglas 3000/8000 a `LocalSubnet`: script listo
  (`C:\JRM-OnPrem\tools\firewall-red-interna.ps1`), la ventana UAC se canceló: **pendiente del usuario**.
- 7-dic-2026 18:45 · `copiar-produccion.ps1` reescrito: informe de tamaños y pg_cron de la nube, esquema y luego datos
  tabla por tabla con 3 reintentos y reanudación, keepalive, cadena cifrada con DPAPI (`onprem/lib/secretos.ps1`, se
  pide una vez), políticas de Storage leídas de `pg_policies`, secuencias, reescritura de URLs de Storage y
  verificación de filas tabla por tabla. Probado de punta a punta contra una base de origen ficticia en el Postgres
  local (500 + 3000 filas, 6500 URLs en text/jsonb/arreglo, secuencia, usuario, bucket): todo coincide. La prueba
  encontró 3 fallos que el script original también tenía: `postgres` no es superusuario en Supabase local (no puede
  usar `session_replication_role`: la carga de datos y usuarios fallaba entera; ahora `supabase_admin`), Storage
  prohíbe `DELETE FROM storage.buckets` (disparador `protect_delete`) y PowerShell 5.1 pierde las comillas dobles en
  argumentos a docker.
- 7-dic-2026 18:40 · Plan 2.a revisado por agente: **seguir con cambios**. S4U/SYSTEM no tienen soporte documentado
  para WSL sin sesión; la prueba válida es reiniciar sin iniciar sesión (LogonType Password primero). Datos de Postgres
  en ext4 dentro de la distro, no en `/mnt/c`. Con `networkingMode=mirrored` hace falta `hostAddressLoopback=true`.
  Nunca dos stacks a la vez (6 GB compartidos). Plan B si falla: VM de Hyper-V con Ubuntu Server y arranque automático.
- 7-dic-2026 18:47 · Login local corregido (commit 0bbb90bc): con URL `http://` el login no identificaba el sistema
  y nadie podía entrar. `NEXT_PUBLIC_ONPREM_SYSTEM=tms` en `.env.local` (lo escribe `instalar.ps1`); en modo local
  nunca manda a Vercel. Validado con `node --test scripts/test-login-system.cjs` (8/8), tsc y check:guards.
- 7-dic-2026 18:50 · Distro `OnPremDocker` (Ubuntu 24.04, `C:\JRM-OnPrem\wsl`) con systemd y Docker CE 29.10.1 desde el
  repositorio oficial, paquetes retenidos, datos en ext4. Verificado: `systemctl is-active docker` = active,
  hello-world OK; Docker Desktop siguió con sus 11 contenedores. Aprendido: con el PATH de Windows, `command -v docker`
  encuentra el docker.exe de Docker Desktop dentro de la distro; se comprueba el paquete con `dpkg -s`.
- 7-dic-2026 18:52 · Las ventanas UAC se cancelan cuando nadie está frente a la PC. Decisión: no crear atajos que se
  salten el UAC (debilita una protección del usuario); todo lo de administrador va junto en
  `onprem/admin-pendientes.ps1` (firewall LocalSubnet, tarea `OnPrem Docker` S4U en modo prueba, reinicio de OnPrem App).
- 7-dic-2026 19:15 · `npm run build` con el login corregido: OK (esperó a que terminara la carga ERP de las 19:00, que
  dio resultado 0). La app en marcha sigue con la compilación anterior hasta reiniciar «OnPrem App» (administrador).
- 7-dic-2026 19:20 · `migrar-storage.ps1` + `.mjs`: cliente de la nube sin métodos de escritura (listar y bajar),
  cliente local que solo escribe en 127.0.0.1/10.x:8xxx, reanudable por tamaño, rechazos por límites del bucket a
  `rechazados.tsv`, SHA-256 por archivo, restaura `owner`/`owner_id` desde `storage-duenos.tsv` (lo exporta
  `copiar-produccion.ps1`). Probado local→local: 155 archivos en carpetas anidadas y nombres con espacios, 155/155 y
  790/790 bytes; segunda corrida saltó 155. Corregido `group by 1` sobre una expresión con `count(*)`.
  Aprendido: PowerShell 5.1 lee como ANSI los .ps1 sin BOM (mensajes con acentos rotos): todos los .ps1 van con BOM.
- 7-dic-2026 19:40 · `onprem/wms` (worktree `C:\JRM-OnPrem\wms-app`, desde `feature/warehouse-wms-portal` sin tocarla;
  el hook pre-push bloquea `master` y esa rama): `vercel.json` sin despliegues de `onprem/*` ni cron de Vercel;
  `deployment-isolation.mjs` acepta la base local solo con `NEXT_PUBLIC_ONPREM_SYSTEM=almacen`, fuera de Vercel y host
  privado; `onpremOrigin()` en `wms-admin`, `central-tms-admin` (un build on-prem nunca usa el TMS de la nube) y el
  enlace de primer acceso (`NEXT_PUBLIC_WMS_ORIGIN`). Pruebas: aislamiento PASS, login 8/8, tsc sin errores nuevos
  (faltan `barcode-detector` y `uqr`: el WMS necesita su propio `npm ci`).
- 10-dic-2026 08:20 · La PC se reinició el 9-dic 00:09 y Docker Desktop no arrancó (necesita sesión iniciada): el TMS
  local estuvo caído hasta arrancarlo a mano hoy. Robots `JRM*` sin cambios (Ready, res 0). Confirma la urgencia de 2.a
  (Docker Engine sin sesión). `copiar-produccion.ps1` ahora comprueba Docker y `supabase-db` healthy antes de pedir la
  cadena, y ya no falla en `docker rm` (commit 0693375b).
- 10-dic-2026 10:35 · Copia TMS: lectura completa de la nube (318 tablas, `apa_movements` 251 MB) en solo lectura. La
  1.ª carga dejó **78 tablas en 0**: `TRUNCATE auth.users CASCADE` corría después de cargar public y vaciaba toda tabla
  con llave hacia los usuarios (la prueba con base ficticia no lo vio: no tenía esa llave). Ahora usuarios y buckets se
  cargan antes que public. La reescritura de URLs abortaba entera por `app_versions.installer_url` (exige https):
  se excluye esa columna y las generadas, y cada columna va en su propio bloque. Avisos esperables (rol
  `staging_export` de la nube, privilegios por defecto) se cuentan aparte. `-SoloRestaurar`: 318/318 tablas iguales,
  32/32 usuarios, 388 avisos esperables y ningún otro error; solo quedan URLs de la nube en `app_versions` (a propósito).
  Usuarios de prueba **solo locales** `onprem.admin`, `onprem.despacho`, `onprem.conductor` (@prueba.local;
  contraseñas en `C:\JRM-OnPrem\secretos`, fuera de git): login por API OK y cada uno lee su perfil con RLS.
  `storage.objects` = 0 hasta correr 2.c (falta la llave service_role de la nube).
- 10-dic-2026 10:55 · Storage (2.c) con `migrar-storage.ps1` (llave service_role de la nube cifrada con DPAPI; en la
  nube solo listar y bajar): 430 archivos, 80 MB — driver_evidence 402, dispatch_documents 20, jrm-android-installers
  7, signatures 1; caja_receipts, evidence, audit_findings y outsourcing vacíos también en la nube. Cantidad y bytes
  por bucket iguales a la nube; 0 rechazos, 0 errores. Dueños: 420/420 como en la nube (los instaladores no tienen
  dueño allá tampoco). Prueba con `onprem.admin`: firma y descarga de una foto de evidencia, un documento de despacho
  y una firma; sin sesión, Storage rechaza la lectura.
- 10-dic-2026 11:10 · `admin-pendientes.ps1` ejecutado por el usuario como administrador. 1.er intento: ADMIN_ERROR, porque la
  regla «Docker Desktop Backend» trae EdgeTraversalPolicy DeferToUser, que Windows no deja combinar con un filtro de
  origen. Se pasa a Block junto con LocalSubnet y ese paso ya no corta el resto (commit 2bc9959a). 2.º intento:
  ADMIN_OK. Verificado: OnPrem App 3000, OnPrem Supabase 8000 y Docker Desktop Backend TCP/UDP solo LocalSubnet; tarea
  `OnPrem Docker` Ready (S4U, al encender, modo prueba); app 200 en 127.0.0.1 y 10.30.100.13; robots sin cambios.
  Pendiente para 2.a: reinicio de prueba sin iniciar sesión (ventana :10–:50, sin robots en Running).
- 10-dic-2026 11:10 · **Reinicio de prueba 2.a aprobado por el usuario («Sí, reinicia ahora»).** Próximos pasos al volver:
  1) Leer `C:\JRM-OnPrem\logs\arranque-docker.log`: ¿hubo líneas ANTES de que el usuario iniciara sesión? (whoami, docker
  active en `OnPremDocker`). Si no hubo: probar LogonType Password (necesita la contraseña del usuario en la ventana
  del Programador, nunca en chat) o el plan B (VM Hyper-V). 2) `foto-robots.ps1 -Comparar base-1830` y confirmar
  «JRM-TMS carga ERP» Ready res 0. 3) Docker Desktop vuelve solo al iniciar sesión: arrancarlo y comprobar el stack
  `jrm-tms` healthy y la app 200. 4) Seguir con 2.g (respaldos) y 2.f.
- 10-dic-2026 11:40 · **Prueba de reinicio 2.a superada.** Reinicio 11:10:47 (minuto 10, sin robots en Running). Arranque
  11:11:12; la tarea `OnPrem Docker` (S4U, sin contraseña guardada) corrió 11:11:22 y `OnPremDocker` tuvo Docker
  `active` cada minuto desde 11:12 hasta 11:35, cuando el usuario entró (por RDP). RAM libre ~10,5 GB con Docker
  Desktop apagado. No hizo falta LogonType Password. Robots sin cambios respecto de la foto previa, «JRM-TMS carga
  ERP» Ready res 0. Docker Desktop arrancado a mano después: stack healthy y app 200. Siguiente en 2.a: migrar el
  stack a la distro con ventana propia (respaldo previo, apagar Docker Desktop: nunca dos stacks a la vez).
- 10-dic-2026 12:20 · **Stack `jrm-tms` migrado de Docker Desktop a `OnPremDocker`** con `onprem/wsl/migrar-a-distro.ps1`:
  - Respaldo previo `C:\JRM-OnPrem\respaldos\migracion-20261210-1202`: pg_dumpall 57 MB (gzip OK, 318 tablas) y el
    volumen `db-config` con `pgsodium_root.key`.
  - Mismas imágenes descargadas antes de cortar. Datos copiados (no movidos) a ext4: `db/data` 1,9 GB y Storage
    86 MB; el original en `C:\JRM-OnPrem\supabase\volumes` sigue intacto para `-Revertir`.
  - `.wslconfig`: `networkingMode=mirrored` + `hostAddressLoopback=true` (respaldo `.wslconfig.antes-mirrored`).
    El firewall de WSL hereda las reglas de Windows (AllowHostPolicyMerge): 3000/8000 solo LocalSubnet; 5432/6543
    rechazan conexiones por 10.30.100.13, solo 127.0.0.1.
  - Corte ~5 min (12:08–12:13). 1.er intento falló al comprobar el keepalive: el proceso de la tarea S4U no muestra
    su línea de comandos a la sesión del usuario; se comprueba por el registro y el pid.
  - Verificado: 11 contenedores healthy; 318 tablas, 35 usuarios (32 + 3 de prueba), 430 archivos, apt_movements
    320 646; login de los 3 usuarios de prueba por 10.30.100.13:8000 (RLS correcto: admin ve más perfiles);
    firma y evidencia descargables; app 200.
  - Docker Desktop: `AutoStart` ya era false, pero había entrada en `HKCU\...\Run`; quitada (valor guardado en
    `respaldos\run-docker-desktop.txt`). Robots sin cambios.
  - **Pendiente:** los scripts de Windows que usan `docker` (copiar-produccion, migrar-storage, instalar, respaldos)
    hablaban con Docker Desktop; hay que pasarlos por `wsl -d OnPremDocker -- docker`.
- 10-dic-2026 12:45 · Primer push: 403 con el acceso automático por navegador (sin credencial guardada en la PC). El
  usuario creó un token fino (solo `JRM-TMS`, Contents lectura/escritura, 90 días) y lo registró en Git Credential
  Manager. Subidas `onprem/base` (3e1fbbd8) y `onprem/wms` (3aaa7c2a, nueva). Antes se comprobó: `vercel.json` con
  `onprem/*: false` en ambas y ningún workflow se dispara por push a `onprem/*`. El hook `pre-push` bloquea
  `master` y `feature/warehouse-wms-portal`. **Pendiente del usuario:** renovar el token antes de que venza.
- 10-dic-2026 13:05 · WMS local (2.e):
  - `onprem/lib/docker.ps1`: los scripts de Windows usan el Docker de la distro (rutas C:\ → /mnt/c, `-e VAR` por WSLENV,
    tuberías). Probado; conectado en copiar-produccion, migrar-storage y respaldo-diario.
  - `crear-stack-wms.ps1`: Supabase `jrm-wms` en `/srv/jrm-wms`, claves propias (`C:\JRM-OnPrem\supabase-wms\.env`),
    API :8100, Postgres interno 5433, contenedores `wms-*`, solo db/auth/rest/realtime/storage/imgproxy/api-gw
    (~1 GB). El TMS siguió healthy.
  - `copiar-produccion.ps1 -Esquemas public,wms_private`: probado contra base ficticia (2 esquemas, FK a auth.users,
    secuencias 250/40, 250 URLs reescritas); limpiada.
  - `onprem/wms` 2d82db27: cookie de sesión propia `sb-wms-auth-token` (TMS y WMS comparten host y las cookies no
    distinguen puertos). tsc 0, aislamiento PASS, login 8/8, `next build` OK; arrancado a mano en :3001: login 200,
    rutas protegidas 307, `/api/admin/wms` 403 sin sesión.
  - TMS recompilado con `NEXT_PUBLIC_WMS_ORIGIN=http://10.30.100.13:3001` (opción Almacén del login).
- 10-dic-2026 15:35 · Copia del WMS terminada (2.e): 118/118 tablas coinciden, 8 usuarios, 1 bucket, 3 políticas, sin
  errores de carga. El pooler del WMS cortaba conexiones al azar; `copiar-produccion.ps1` ahora lee con COPY por tabla
  (no pg_dump), tablas grandes por rangos de ctid de 500 páginas con reintento por parte, consultas con tope de 2 min,
  y fuerza `default_transaction_read_only=on` con SET (el pooler ignoraba PGOPTIONS; se detiene si no queda en on).
  Probado con bases ficticias (md5 idéntico). WMS en :3001 responde; reglas de firewall LocalSubnet creadas. Robots
  JRM* Ready, resultado 0. Pendiente: Storage del WMS (service_role), rotar otra vez la clave del WMS (apareció en una
  salida de herramienta), TMS_INTEGRATION_KEY.
- 10-dic-2026 15:56 · Storage del WMS: el bucket `wh_audit_evidence` (privado) está vacío también en la nube (0 archivos,
  mismo conteo que leyó la copia); `migrar-storage.ps1` terminó con 0 errores. Usuario ingresó al WMS local en :3001.
- 10-dic-2026 15:58 · Respaldos (2.g): `respaldo-diario.ps1` reescrito para TMS y WMS en la distro: pg_dump completo como
  supabase_admin, tar de Storage y de `db-config`, manifiesto con SHA-256 y filas por tabla, 14 días. Primera corrida
  65 s: tms.dump 62 MB + storage 76 MB, wms.dump 66 MB. `-ProbarRestauracion`: 318/318 y 118/118 tablas con filas
  idénticas, 35 y 8 usuarios. Hallazgo: el TMS local tiene filas huérfanas (erp_contract_* de 1 importación, 113 de
  apt/inv_movements) porque la copia del 9-dic leyó tabla por tabla mientras el robot del ERP reemplazaba una
  importación en la nube; 5 llaves foráneas no se recrean al restaurar. WMS sin huérfanas. Para el corte definitivo:
  copiar con los robots en pausa o en una sola instantánea, y volver a copiar esas tablas del TMS.
- 10-dic-2026 16:15 · Seguridad (2.h): Studio publicado solo en 127.0.0.1:3010 y ruta «/» de Envoy en DENY en ambos
  stacks (`seguridad-stacks.sh` + `bloquear-studio.py`, respaldo `.antes-2h`); desde la red: 401 sin clave y 403 con
  la clave del panel. APIs, logins y apps sin cambios. Claves: ninguna de ejemplo. `/srv/jrm-*` 777 → 755; ACL de
  `wms-app/.env.local` y respaldos restringidas (resto en `admin-seguridad.ps1`). HTTPS interno: Caddy `tls internal`
  (raíz «JRM OnPrem Raiz» en `C:\JRM-OnPrem\jrm-onprem-raiz.crt`), 443→3000, 8443→8000, 3443→3001, 8543→8100,
  probado con la raíz desde la distro y Windows. Hallazgo: Windows va 1 min 46 s atrasado (origen «Local CMOS
  Clock»); la distro tiene la hora correcta. Opción `-SincronizarHora` en `admin-seguridad.ps1`, a decisión del usuario.
- 10-dic-2026 16:27 · `admin-seguridad.ps1 -SincronizarHora` (se reabre solo como administrador; la terminal de la app
  no es elevada): ADMIN_SEGURIDAD_OK, regla «OnPrem HTTPS interno» LocalSubnet, `.env` y respaldos solo SYSTEM,
  Administradores y tms, hora por pool.ntp.org. Windows corrige los ~100 s de atraso de forma gradual (no salta), lo
  que es más suave para los robots. Robots sin cambios.
- 10-dic-2026 16:45 · Apps en HTTPS: `cambiar-a-https.ps1` (reversible con -Revertir) pasó SITE_URL/API_EXTERNAL_URL/
  SUPABASE_PUBLIC_URL y redirecciones de ambos stacks a https (redirecciones http siguen aceptadas), reescribió URLs de
  Storage guardadas (TMS 1 fila) y recompiló TMS y WMS (0 URLs http en los chunks). Un `compose up -d` sin lista
  levantó servicios de más en el WMS (studio, pooler, functions, meta): detenidos y el script ahora usa la lista
  mínima. `admin-https.ps1`: raíz en LocalMachine\Root y tareas de las apps con NODE_EXTRA_CA_CERTS. Prueba: login
  por API https, TMS `/` y `/despacho` 200 con sesión, WMS `/almacen/login` 200. Robots sin cambios.
  URLs: TMS https://10.30.100.13 · WMS https://10.30.100.13:3443 (HTTP 3000/3001 siguen funcionando).
- 10-dic-2026 16:56 · pg_cron (2.d): la copia no trae la extensión; `activar-pg-cron.ps1` la crea (pg_catalog), verifica
  cron.timezone=GMT (igual que la nube) y activa por grupo/tarea, pausa o muestra estado. Nube: TMS 18 tareas activas,
  WMS 7 (5 compartidas apt/inventario + wh-exceptions-expire y wh-returns-sync, internas). Activado grupo A: TMS 13 y
  WMS 2; `dispatch-midnight-lima` corre cada minuto sin error. Grupo B (pesado) pendiente: memoria de la distro
  ~2,8 GB libres de 6 GB con los dos stacks.
- 10-dic-2026 17:40 · pg_cron grupo B activado de a una con `tools\vigilar-cron.ps1` (pausa sola si la memoria
  disponible baja de 700 MB): WMS apt-cache-turno/lecturas, apt-modelo-estadia (máx 5 s), apt-modelo-flujo,
  inventario-recalculo (máx 19 s); TMS apt-cache-turno/lecturas (5 s), apt-modelo-estadia (57 s), apt-modelo-flujo,
  inventario-recalculo (42 s). Memoria disponible mínima 2,3 GB; al final 3,1 GB. TMS 18/18 y WMS 7/7 activas, sin
  fallas en la última hora. Robots sin cambios. 2.d ✅.
- 10-dic-2026 17:58 · Integración TMS⇄WMS local: `integracion-local.ps1` generó una clave propia (en wms-app\.env.local,
  fuera de git), reemplazó en las bases locales el hash copiado de la nube y registró «OnPrem Sincronizacion WMS-TMS»
  (SYSTEM, cada 5 min → `sincronizar-wms-tms.ps1` → /api/wms/tms-cron con CRON_SECRET). Primera corrida: 84
  solicitudes traídas, 43 estados informados; el TMS local registra el latido (`wms_status_last_report`) y
  `request_wms_status`. La tarea corre sola (17:55 OK). Robots sin cambios. Tras cada copia, volver a ejecutarlo.
- 10-dic-2026 18:10 · Fase 4 preparada, sin publicar. Dominio `jrmlogistica.app` (registrado en Vercel, sin transferir
  hasta el 6-ene-2027) pasó su DNS a Cloudflare (cuenta del usuario): se borraron 200 registros falsos del escaneo (el
  comodín de Vercel) y quedaron raíz, `www` y `wms` hacia Vercel en «DNS only»; sitios verificados con certificado
  válido. `onprem/tunel/`: plantilla de cloudflared que publica solo `/app`, `/tracking`, sus 7 APIs y auth/rest/
  storage/realtime de Supabase (`tunel.ps1 -Validar` 23/23, origen alcanzable desde la distro); `cambiar-a-dominio.ps1`
  (reversible) y `hosts-oficina.ps1` para que la oficina entre directo por Caddy; APK por `android-onprem.yml` (solo
  compila). Nada se aplicó al servidor ni a la nube; robots sin cambios.
- 10-dic-2026 18:05 · Cierre 2.a con `admin-cierre-docker.ps1`: tarea «OnPrem Docker» sin `-Prueba`, Docker Desktop
  desinstalado (código 0; su distro docker-desktop ya no existe, OnPremDocker es la distro por defecto, docker.exe
  fuera del PATH de Windows). Sin corte: 19 contenedores sanos, TMS/WMS por HTTPS 200, sincronización WMS-TMS 18:00
  OK. Robots sin cambios. `migrar-a-distro.ps1 -Revertir` ya no aplica (respaldo en respaldos\migracion-20261210-1202).

### Retomar tras el reinicio (2.º reinicio de 2.a)
Reiniciar solo en minuto :10–:50 y sin tareas JRM* en Running. Después, sin iniciar sesión primero si se puede:
1. Desde otra PC: https://10.30.100.13/login y https://10.30.100.13:3443 → 200 (la raíz debe estar instalada).
2. Al entrar: `Get-Content C:\JRM-OnPrem\logs\arranque-docker.log -Tail 5` (inicio como el usuario, keepalive).
3. `wsl -d OnPremDocker -u root -- docker ps` → 19 contenedores, ninguno unhealthy (incluye onprem-caddy).
4. `C:\JRM-OnPrem\logs\sync-wms-tms.log` con `200 {"ok":true` después de la hora del reinicio.
5. Robots: «JRM-TMS carga ERP» Ready resultado 0 (foto con `tools\foto-robots.ps1 -Comparar`).
- 10-dic-2026 18:31 · Dominio propio `jrmlogistica.com` (Cloudflare Registrar, cuenta del usuario): el túnel, `cambiar-a-dominio.ps1`, `hosts-oficina.ps1`, Caddy y `android-onprem.yml` pasan a `tms.` y `api-tms.jrmlogistica.com` (`tunel.ps1 -Validar` 23/23, Caddy válido). Sin publicar; robots sin cambios.
- 10-dic-2026 18:45 · Decisión del usuario: panel de oficina accesible desde afuera **con Cloudflare Access**. `oficina.jrmlogistica.com` en el túnel con `originRequest.access.required` (sin token de Access, cerrado; `-Activar` se niega sin Access configurado), `-ConfigurarAccess`, Caddy y hosts con `oficina.`. Los enlaces de seguimiento, terceros e indicadores usan `NEXT_PUBLIC_URL_PUBLICA` (antes salían con la IP interna). tsc, lint y guardas OK; `-Validar` 26/26. Sin publicar; robots sin cambios.
- 10-dic-2026 18:50 · Cloudflare Access configurado con el usuario: Zero Trust Free, equipo `jrmlogistica`, ingreso solo One-time PIN, app «Panel JRM oficina» en `oficina.jrmlogistica.com` (24 h) con Allow para `@jrmsac.com.pe`. `tunel.ps1 -ConfigurarAccess` guardó equipo y AUD (access.txt 600); `-Validar` 26/26. Sin publicar; robots sin cambios.
- 10-dic-2026 19:05 · **Sistema en línea.** Revisión previa: todas las tablas con RLS, funciones anónimas protegidas por clave/token/PIN, pero GoTrue local con registro abierto y autoconfirmación → el túnel solo deja pasar `/auth/v1/(token|user|logout|recover|verify|settings|health)` (31/31). Túnel `onprem-jrm` creado (cert por el callback tras timeout del login), hosts del servidor, `cambiar-a-dominio.ps1` (compilación OK) y `admin-https.ps1`; activado por orden del usuario («PUBLICAR»). Pruebas desde internet: /app/login, /tracking y /api/app-version 200; /, /login y /api/admin 404; api-tms health 401, signup 404, dispatches anónimo denegado; oficina. redirige a Access. Etiqueta APK `onprem-apk-2.0.0-100`. Robots sin cambios.
- 10-dic-2026 19:15 · Usuario no pudo entrar desde el celular con `https://tms.jrmlogistica.com` (raíz → 404 a propósito). En Cloudflare: Redirect Rule «tms raiz a login de conductores» (`/` → `/app/login`, 302) y Always Use HTTPS. Probado desde internet: raíz 302 → /app/login 200; /login sigue 404. Hallazgo: el FortiGate de la oficina bloquea `http://` (sin s) a jrmlogistica.com, categoría FortiGuard «Business»; `https://` pasa. Robots sin cambios.
- 10-dic-2026 19:25 · APK 2.0.0 (build 100) publicado en el servidor local: artefacto de GitHub bajado por el usuario, revisado (`server.url` = `https://tms.jrmlogistica.com`, sha256 98f5fa57…), subido a Storage local `jrm-android-installers/2.0.0/100/98f5fa57af807604/` y registrado en `app_versions` local (published, no obligatorio). El portal de conductores `/app/login` muestra «Descargar app para conductores (APK)» fuera de la app nativa (antes solo estaba en `/login`, cerrado por internet). Probado desde internet: `/api/app-version` da 2.0.0 y la descarga baja completa con la misma huella. tsc/lint/build OK, `admin-https.ps1` reinició; robots sin cambios. La nube no se tocó.
- 11-dic-2026 09:05 · Reporte /apt/recepcion-despacho: con «Despacho» sumaba DESPACHO VENTAS de 647-04 ALM PT (154
  guías desde el 22-oct; nov: 518 t en 647 vs 52 t en ST). Causa: la derivación del ERP asigna la bodega donde bajó
  el lote y el lote pasa 647→ST y sale el mismo día. Parche local `onprem\parches\despachos-desde-st.sql`
  (derivación: guía sin Salidas sale de ST; historial: 2 056 despachos a ST + 4 112 filas de traspaso en inventario y
  APT clásico). Verificado: stock por bodega idéntico antes/después, 2 056 traspasos más enlazados (sin origen 0),
  inventario y modelos APT recalculados; reporte nov: TODO = ST = 569 t / 106 guías, 647 y 540 = 0. La nube no se tocó:
  su historial sigue igual (corregirlo allá es decisión del equipo de producción).
- 11-dic-2026 10:00 · Reporte /apt/recepcion-despacho con reprocesos y devolución probable (parche local
  `reporte-tn-reprocesos.sql` + página, vista previa y Excel). Nov: reproceso 25,05 t prod. / 19,58 t desp. en 34 OT,
  garantía 10,18 / 10,15 t, devolución probable 1,39 t; dic: 23,98 t (OT 16476 vuelve a ST el 01-12 con exactamente lo
  despachado el 21-09). Totales existentes sin cambio salvo «otros». Revisor: 2 errores corregidos (mismo día contaba
  como devolución; parche sin BEGIN/COMMIT hacía que -Probar aplicara). tsc, eslint, check:guards y build OK; prueba en
  navegador con usuario local (KPI, columnas, filtro 34 OT, vista previa). Robots sin cambios.
- 11-dic-2026 10:20 · Detalle de reprocesos en /apt/recepcion-despacho (parche `reporte-tn-reprocesos-detalle.sql` +
  modal por documento/material y por movimiento, enlace a trazabilidad, Excel). Nov: 65 documentos -E en 34 OT, 25,05 t
  prod. / 19,58 t desp., cuadra con el KPI. Revisor: despacho sin exigir salida, código de producto con distinta
  mayúscula entre ERP e inventario, estado ERP mixto y OT nula en el conteo; corregidos. tsc, eslint, guardas, build y
  navegador OK. Robots sin cambios.
- 11-dic-2026 · Asistente de Flota (por reglas, sin IA) a pedido del usuario: las OT en borrador por checklist dejaban
  unidades detenidas sin que nadie lo notara. Bloque en `/mantenimiento` con motivo y acción por unidad, avisos cada
  15 min (pg_cron `asistente-flota`) y liberación a un clic solo para quien tiene `mantenimiento-liberacion` (no libera
  solo, regla F7). Prueba local: 22 unidades, 16 no programables (F3R838 y BDK791 por OT en borrador, 14 DISPONIBLE
  con preventivo o documentos vencidos); admin ve «Liberar», despacho no; revisión completa 45 ms. Revisor: 13
  hallazgos, corregidos los de fondo (unidades en ruta, usuario sin alcance mostraba «todo OK», póliza sin acción,
  error por unidad frenaba la revisión). tsc/lint/guardas/build OK; apps reiniciadas (`admin-https.ps1`), robots sin
  cambios. Corregido además `aplicar-parches.ps1`: mandaba el SQL en ASCII (acentos como «?»); reparados 6168
  comentarios de inventario y APT que había dejado así el parche de despachos.
- 11-dic-2026 · Pesos faltantes (opciones 1, 2 y 3 del usuario): `parches/pesos-faltantes.sql` completa el peso de las
  líneas en unidades sin peso (manual › maestro › historial del ERP › estimado de pernería), con origen registrado y
  corrección automática; pg_cron `pesos-completar` cada 10 min; pantalla «Pesos de productos» (`/apt/pesos`) con
  registro del peso real y Excel para el ERP. Resultado local: 27 208 líneas completadas (8 574 por historial con 294 t,
  9 142 estimadas con 611 t en inventario; el resto en APT clásico); APT desde noviembre pasa de 2 100 a 840 líneas sin
  peso (quedan cobertura, adhesivos y otros sin fuente: se registran en la pantalla). Estimador calibrado con 17 pernos
  de peso conocido (mayoría dentro de ±15 %); varilla en metros como barra (corrugada 3/8" × 9 m = 5,03 kg). Primera
  corrida 5 s, siguientes < 1 s (25 s una vez al día al revisar productos sin fuente); pantalla 0,3 s (familia por
  maestro: con subconsulta por producto tardaba 37 s). Revisor: corregidos parser que podía fallar con textos raros o
  leer «PERNO 12», «X 25MM», «X 1 MT» como pulgadas; quitar el único peso manual no devolvía las líneas a sin peso;
  productos solo del APT quedaban «sin fuente»; corrección que podía pisar un peso puesto por el ERP; cerrojos APT
  (ahora sin espera cruzada); guardar con lock_timeout propio; marca en `public` para olvidar los ids tras una copia;
  y en la pantalla, respuestas viejas, doble Enter, prellenado con el estimado y aviso para unidad CIEN.
- 11-dic-2026 · Pesos faltantes en el **contrato** (el usuario seguía viendo «N de M líneas sin peso» en Contratos / OT:
  ese conteo es de `erp_contract_lines`, no de los movimientos). (1) Los servicios (SERVICIO A TERCEROS: pasajes,
  armado, transporte…; 7 159 líneas) ya no cuentan como sin peso en `inv_contratos_contratado` ni en
  `erp_contratos_pesos_core`. (2) `pesos_completar` completa también las líneas del contrato vigente (registradas en
  `onprem_datos.peso_completado_ctr`) y actualiza el peso de los contratos del TMS. (3) Nueva fuente «Similar»: kg/m de
  la misma descripción con otro largo (2 512 descripciones; se descartan las que difieren más de 1,5 ×). (4) El
  estimador lee «Ø5.5 MM X 25 MM». «Maestro» ya no toma como del ERP los pesos que completamos en el contrato (daba un
  ciclo). Resultado: líneas de contrato sin peso de 18 622 a 9 647 (OT 16585, 16601, 16605, 16618, 16663 en 0; 16188
  de 19 a 1). Quedan perfiles con medidas en el texto (tubos, vigas W, correas, paneles; ~3 800 líneas) y consumibles.
  La pantalla `/apt/pesos` elige fuente: inventario APT, todas las bodegas o contrato vigente. Corrida estable 3 s.
- 11-dic-2026 · Estimador de perfiles por geometría (pedido del usuario): `onprem_datos.peso_estimado_perfil` (vigas W
  en lb/pie, tubos, perfiles plegados C/U/Z y vigas «O» dobles, ángulos, «VIGA L» de rack, platinas, paneles y
  planchas). Calibrado con 3 487 piezas de peso conocido: 83 % dentro de ±35 %, 76 % dentro de ±20 %, suma estimada =
  suma real (1,00); factores por tipo (perfiles y tubos × 1,10, panel ondulado 1,47 m de desarrollo, panel liso × 1,30,
  viga L de rack × 2,2). Excluye conjuntos (mallas, barandas, puertas, escaleras, ménsulas, soportes). Resultado:
  contrato sin peso de 9 647 a 6 981 líneas (OT 16325: 119 → 22; 16457: 39 → 6); APT desde nov. 840 → 747. La OT 16457
  pasa de 142 t a 272 t contratadas por 4 032 vigas runner «O» y rieles WAP sin peso en el ERP: pedir confirmación.
- 11-dic-2026 · «Pesos de productos»: filtro por familia (pedido del usuario). `pesos_productos(..., p_familia)` y lista
  `familias` con productos y líneas sin peso según el estado elegido; selector en la pantalla, clic en la familia de
  una fila para filtrar, Excel con el nombre de la familia. APT sin peso: PERNERIA 1 194 líneas (38 productos),
  COBERT Y CERRAMIENTO 1 048 (320), SUMI. - OTROS 708 (160). Consulta 0,3 s.
- 11-dic-2026 12:45 · Fase 3 · Flota y Mantenimiento: menú por ciclo del taller (Inicio · Detectar · Planificar · Ejecutar ·
  Activos · Alquiler), de 18 a 13 opciones; Preventivos, Resumen y Reporte mensual pasan a pestañas de su pantalla
  principal (misma dirección y mismo permiso; `subpages` en navConfig). Selector Transporte / Equipos de almacén / Todos
  en 8 pantallas (`fleet-class.ts`, `ModuleBar`), recordado por usuario y en `?clase=`. Parche local `tipo-equipos.sql`:
  tipo PLATAFORMA; las 4 tijeras dejan de exigir SOAT/RT. Validado: tsc, lint (sin errores nuevos), guardas, pruebas de
  acceso y filtros, build, revisor (2 medios + 5 menores corregidos) y navegador. Robots sin cambios.
- 11-dic-2026 13:40 · Fase 3 · Flota y Mantenimiento, etapa 0 (flujo): Fallas con «Marcar diagnosticada» e historial de
  cerradas/descartadas (por fecha de cierre); Jornadas conserva la unidad (?plate= → ?unidad=); Liquidaciones de alquiler:
  calcular/aprobar solo con escritura en Flota, Caja ve y envía; OT: selectores de asignación con el valor real (y
  «Sin asignar»), y al cerrar se ofrecen los repuestos reservados para descontarlos (antes se liberaban sin descontar).
  Validado: tsc, lint, guardas, build, revisor (2 graves + 2 medios + menores corregidos) y navegador. Robots sin cambios.
- 11-dic-2026 13:50 · Fase 3 · Flota y Mantenimiento, etapa 1 (navegación con contexto): ?falla= y ?ot= abren el registro
  exacto (también estando ya en la página; una OT antigua se trae aunque no esté entre las 300 recientes); placas que
  llevan a la ficha Flota 360°; la ficha, Soporte y Pre uso enlazan la falla o la OT; enlaces solo si el usuario puede
  abrir el destino (`mantenimiento-links.ts`). Parche local `enlaces-notificaciones.sql`: las notificaciones abren el
  registro. Validado: tsc, lint, guardas, build, revisor (4 + 2 menores corregidos) y navegador. Robots sin cambios.
- 11-dic-2026 14:35 · Fase 3 · Flota y Mantenimiento, etapa 3 (ficha Flota 360° con acciones): barra «Registrar falla ·
  Crear OT · Nueva inspección · Registrar documento · Gestionar neumáticos» que abre el formulario de cada pantalla con la
  unidad ya elegida (?registrar=, ?nueva=, ?inspeccionar=, ?documento=, ?placa=) y el selector en su clase; cada botón
  solo con el permiso de escritura que acepta la base. Sin plantillas de inspección manual cargadas (solo App y FR-DT 007).
  Validado: tsc, lint, guardas, build, revisor (2 + 3 menores corregidos) y navegador. Robots sin cambios.
- 11-dic-2026 14:50 · Fase 3 · Flota y Mantenimiento, etapa 4 (una cifra por indicador): MTTR único (get_cmms_kpis: tiempo
  técnico sin esperas, OT correctivas/emergencia) en Centro de Control y Órdenes de trabajo; backlog único = fallas
  abiertas de vw_maintenance_backlog en Centro, Fallas y Soporte (mismas sedes); Centro calcula sus KPI con las placas
  de la clase elegida (p_plates). TCO ya era una sola fuente (libro de costos). Pendiente decidir la regla de
  preventivos vencidos: Planificación 22 vs Preventivos 36 (equipos por horas con plazo en días vencido).
  Validado: tsc, lint, guardas, build, revisor (6 corregidos) y navegador. Apps reiniciadas a las 14:50.
- 11-dic-2026 15:00 · Fase 3 · Preventivos: en un plan por horas solo el horómetro lo vence (decisión del usuario). Parche
  local `preventivos-por-horas.sql` sobre vw_maintenance_projections (lo leen también el programador de OT, la
  elegibilidad y Flota 360°): vencidos 36 → 28. Planificación da 22: la diferencia que queda son los servicios anidados
  (250/500/1.000 h de la misma unidad, Preventivos los cuenta por separado) y BHW001 «Servicio C» sin plan activo.
  Textos de ficha, Plan anual y Preventivos ajustados. Compilado; apps reiniciadas por el usuario a las 15:32 (ROBOTS SIN CAMBIOS).
- 11-dic-2026 16:00 · Fase 3 · Preventivos: un servicio por unidad (decisión del usuario). Parche local
  `preventivos-un-servicio.sql`: en planes por horas el servicio mayor incluye a los menores cuya frecuencia lo divide
  (estado INCLUIDO, columna included_in; no cuentan, no generan OT ni bloquean la unidad) y un disparador reinicia los
  incluidos al registrar el mayor. Vencidos 28 → 21 (Planificación 22: la diferencia es BHW001 sin plan activo).
  `preventivos-por-horas.sql` ya no reemplaza la vista si tiene included_in (reaplicable). Revisor: 4 corregidos. Apps reiniciadas por el usuario a las 15:52 (ROBOTS SIN CAMBIOS).
  Las 7 OT preventivas en BORRADOR de servicios ahora INCLUIDO se cancelaron (decisión del usuario) con transition_work_order\n  y motivo; solo en la base local (una nueva copia de producción las traería de vuelta).
- 11-dic-2026 16:40 · Fase 3 · Flota y Mantenimiento: informe de análisis completo previo a la limpieza
  (docs/onprem/informe-flota-mantenimiento-2026-12-11.md): flujo, pantallas, transporte vs equipos, datos, indicadores,
  código; plan en 7 etapas, menú de 9 entradas y 8 decisiones de negocio pendientes. Sin cambios de código ni de datos.- 11-dic-2026 19:30 · Fase 3 · Flota y Mantenimiento: limpieza en 7 etapas según el informe. (1) Permisos: los controles de
  escritura se ocultan según canWrite por pantalla, alineados con lo que exige cada RPC/RLS (inspecciones: fallas|flota|ot;
  eventos de neumático: flota|ot; cotizaciones: ot; el Jefe conserva liberar, enviar a mantenimiento y baja). (2) Datos:
  parche datos-mantenimiento.sql (horómetro nulo en unidades de transporte, tipo de plan = tipo de unidad, documentos
  inactivos → REEMPLAZADO). (3) Flujo: la OT preventiva pide la lectura al «Fin técnico» (ahí la guarda la BD y con ella se
  reinicia el plan). (4) Indicadores: OT abiertas por aprobar/en curso en el Centro, vencidos unificados, copiloto por clase,
  rótulos de disponibilidad/TCO. (5) Equipos: parche plantillas-pre-uso-equipos.sql (montacargas y plataforma), formulario
  y ficha por horas. (6) Menú de 8 entradas (Soporte en Centro; Repuestos y Talleres en Órdenes). (7) src/lib/format-soles.ts.
  Revisor independiente: 8 hallazgos corregidos. Pendientes de decisión de negocio: ver el informe.
- 12-dic-2026 · Fase 3 · Órdenes de trabajo: el usuario no podía indicar el taller al crear una OT (la tabla
  maintenance_providers está vacía en la copia de producción, así que solo salía «Taller propio»). Se agregó el campo
  «Taller donde se atiende» (maintenance_work_orders.workshop_name) al crear y en «Taller y programación», enlace
  «Registrar taller» cuando no hay proveedores activos, y la lista muestra solo proveedores ACTIVO.
- 12-dic-2026 · Fase 3 · Órdenes de trabajo: lista depurada de talleres para revisión del usuario
  (docs/onprem/talleres-propuestos-2026-12-12.csv, separador «;»): 384 nombres del histórico Excel (fe_maint) agrupados en
  261 proveedores; propuesta 31 CARGAR, 26 REVISAR, 204 NO CARGAR. maintenance_providers exige RUC único, que el Excel no
  trae: hay que completarlo antes de cargar. Sin cambios en la base.
- 12-dic-2026 · Fase 3 · Talleres y proveedores: en el alta/edición de proveedor, RUC + Enter (o botón SUNAT) consulta
  /api/sunat y completa razón social y dirección; avisa si el RUC ya existe o si SUNAT no figura ACTIVO/HABIDO. /api/sunat
  acepta ahora mantenimiento-flota y mantenimiento-ot y responde 429 con mensaje claro (el servicio gratuito limita consultas).
- 12-dic-2026 · Fase 3 · Órdenes de trabajo: Responsable fijo = supervisor de flota (mant_settings.supervisor_flota_id,
  Alejandro Camargo) y Mecánico según el taller: con proveedor externo se muestra su contacto (sin mechanic_id); con
  taller propio, la lista de Soporte Mecánico. Parche supervisor-flota.sql con mant_ot_personal() porque la RLS de profiles
  solo deja ver el propio perfil. Ojo: aplicar parches a mano siempre con UTF-8 (ReadAllText + $OutputEncoding), como
  aplicar-parches.ps1; con Get-Content -Raw los acentos se corrompen.
- 12-dic-2026 · Chat interno (pedido del usuario): burbuja flotante en todo el panel con los usuarios en línea y mensajes
  directos. Parche `onprem/parches/chat-interno.sql` (tablas en onprem_datos, sobreviven a la copia; RPC chat_latido,
  chat_conversacion, chat_enviar con SECURITY DEFINER; conductores y robots excluidos; 2 000 caracteres; 30 msj/min).
  Componente `src/components/chat/ChatFlotante.tsx` en app-layout: latido 30 s (10 s abierto), conversación cada 4 s,
  marcas de enviado/leído, aviso (toast) de mensaje nuevo. Probado en transacción con ROLLBACK; latido 3 ms.
- 12-dic-2026 · Chat: avisos al recibir (el usuario no se enteraba). Sonido de dos notas (Web Audio, se habilita con el
  primer clic), aviso de 20 s con «Abrir», «(n)» en el título de la pestaña, burbuja que late, aviso de pendientes al
  entrar, latido también con la pestaña oculta y notificación de Windows con la pestaña oculta (solo bajo HTTPS).
- 12-dic-2026 · Chat interno v2 (pedido: capturas, trabajo en equipo, compartir pantalla). Conversaciones directas y
  grupos (onprem_datos.chat_conversaciones/chat_miembros; v1 migrada), adjuntos en Storage bucket privado «chat» (25 MB;
  Ctrl+V, arrastrar, botón captura), avisos instantáneos por Realtime privado (chat-u:<usuario>; RLS en
  realtime.messages), «escribiendo…» y señalización WebRTC por chat-c:<conversación>, pantalla compartida P2P en LAN
  (capturar/compartir exige HTTPS: https://10.30.100.13). Probado con clientes reales: miembro sube/lee/recibe; ajeno
  y anónimo rechazados; un canal público con el mismo tema no recibe lo privado. Revisión independiente: 12 hallazgos
  corregidos (no marcar leído con la pestaña oculta, aviso de la conversación correcta, latidos en orden, canal
  compartido robusto, sesiones WebRTC con sid y validación de miembro, URL firmadas renovadas, «fin» con keepalive,
  mensajes nuevos sin huecos, índice de envío). Storage no deja borrar filas por SQL: política onprem_chat_borrar.
  Pendiente: probar compartir pantalla entre 2 PC reales; si la red separa subredes, agregar TURN (NEXT_PUBLIC_CHAT_ICE).
- 14-dic-2026 · Chat: audio y micrófono (pedido del usuario). Llamadas de voz por conversación (Voz.tsx, malla WebRTC,
  «hola» → ofertas de quienes ya están, par cortés en ofertas cruzadas, validación de miembro, silenciar/colgar, «fin»
  al salir el último con keepalive), mensaje tipo «llamada» (restricciones ampliadas de forma idempotente) y audio de la
  pestaña/sistema en la pantalla compartida con botón de silencio. Uso real previo: 9 mensajes y 1 pantalla compartida
  el 14-dic entre 2 usuarios. Pendiente: prueba de voz entre 2 PC por HTTPS.
- 14-dic-2026 · Chat también en el WMS (pedido del usuario: los usuarios del WMS no aparecían porque el chat solo
  existía en el TMS). Chat común con «entorno» (Burbuja.tsx) + envoltorio por app; en el WMS, /api/chat/pase firma un
  token de 1 h del TMS tras verificar la sesión del WMS y buscar por correo (RPC chat_pase_usuario solo service_role).
  Probado: pase, rechazo con anon, latido por la URL pública, canal propio sí y ajeno no, CORS desde :3443. 7 de 8
  usuarios del WMS tienen chat (el robot no). Guardas del WMS: 7 fallas previas en migraciones ajenas (sin cambio).
- 14-dic-2026 10:25 · Sincronización WMS⇄TMS caída desde el 11-dic 10:40 (502 en cada corrida): RT-006171 existía dos
  veces. La copia del WMS (10-dic 15:27) traía la de la nube; el TMS local, copiado antes, numeró otra RT-006171 el
  11-dic. Era la única solicitud del WMS sin par en el TMS local (1 componente y 1 tarea PENDING, sin picking).
  Respaldada en `respaldos\rt-006171-huerfana-20261214-1023` y borrada solo en el WMS local. Sincronización OK
  (10:23: 89, 10:25: 90 solicitudes); TMS local recibe el latido. Robot local de ingresos WMS: 6 de 401 corridas
  desde el 13-dic no pudieron iniciar sesión; la siguiente siempre entra (no bloquea). Para el corte final: copiar
  TMS y WMS juntos.- 14-dic-2026 · Chat: timbre de llamadas (pedido del usuario: no sonaba ni al llamar ni al recibir). Entrante: trino
  repetido hasta 45 s aunque el chat esté abierto, aviso con «Contestar»/«Rechazar», notificación del sistema si la
  pestaña está oculta y «Llamada perdida» si cuelgan antes. Saliente: tono de espera hasta que alguien conecta (45 s);
  «Rechazar» avisa a quien llama y en llamadas directas cuelga. El timbre se programa en el reloj de audio (no lo frena
  la pestaña oculta) y el sonido se habilita en cualquier clic. Copiado al WMS.
- 14-dic-2026 13:04 · Incidencia: https://10.30.100.13 mostraba «This page couldn't load». Causa: se compiló .next a las 12:50
  (trabajo del chat) sin reiniciar; el proceso viejo servía HTML con chunks que ya no existían (500 text/plain). Se reinició
  con admin-https.ps1 (ROBOTS SIN CAMBIOS); 11/11 chunks del login responden 200. Regla: reiniciar justo después de compilar.
- 14-dic-2026 15:30 · Torre de Control: ERR_HTTP2_PROTOCOL_ERROR en get_tower_dispatches. Causa: el túnel (QUIC/UDP) se cortaba ~63 veces/día
  («network is unreachable», WSL mirrored) y cortaba las consultas en curso. Túnel pasado a protocol: http2 (plantilla y /srv/onprem-tunel).
- 15-dic-2026 · Enlaces rotos: la ficha de una placa con «/» (BCW838/ARB976) daba 404 porque 5 enlaces armaban
  /mantenimiento/flota/${placa} sin codificar. La ruta pasa a [...plate] (acepta la placa codificada o partida) y los
  enlaces usan fichaHref. Auditoría de enlaces internos (código, menú y notifications.link de la BD): además solo
  Tarifas → «Ir a Flota» apuntaba a /flota (no existe) → /mantenimiento/flota. Ojo: una compilación fallida borra .next y
  tumba el sitio; .next/dev (caché del servidor de desarrollo) con rutas viejas hizo fallar el build hasta borrarlo.
- 16-dic-2026 · Reinicio del 15-dic 23:24: lo hizo Windows Update (KB5143579 + drivers Intel); todo volvió solo. Se aplicó
  onprem/windows-update-sin-reinicio.ps1: instala parches pero no reinicia con sesión abierta (AUOptions 4, NoAutoRebootWithLoggedOnUsers 1,
  horario activo 06-24). Reiniciar a mano por la regla de reinicio (min :10-:50, sin JRM* Running). Deshacer con -Deshacer. ROBOTS SIN CAMBIOS.
- 16-dic-2026 · Reporte Excel corporativo en Almacén APT → Contratos / OT (pedido del usuario). Nuevo src/lib/excel/reporte-corporativo.ts
  (plantilla JRM: logo, título, corte/generado/filtros, franjas azul y roja, indicadores, tabla con autofiltro, TOTAL con SUBTOTAL que
  respeta el filtro, notas, A3 horizontal) y el botón «Excel» la usa con las mismas filas, orden, columnas y bodegas de la pantalla
  (TN, fechas reales, % con barra, días > 60 en rojo). Prueba: build aparte en .next-nuevo servido en 127.0.0.1:3099; el archivo real
  abre en Excel sin reparar y cuadra con la pantalla (252 OT, 651.81 TN). Para publicar sin tumbar el sitio: next.config acepta
  ONPREM_DIST_DIR y onprem/admin-publicar-app.ps1 cambia .next-nuevo por .next, reinicia «OnPrem App», verifica login y archivos y
  revierte solo si fallan (-Revertir para volver a la anterior).
- 16-dic-2026 · Contratos / OT: el aviso «N de M líneas sin peso» abre «Ítems sin peso · OT» (PesosOtModal) para registrar el peso
  por unidad de cada producto sin salir de la lista (pedido del usuario). Parche parches/pesos-ot-contrato.sql: RPC pesos_ot_sin_peso
  (mismo conteo que inv_contratos_contratado, agrupado por producto) y guarda con pesos_producto_guardar. Bug encontrado y corregido:
  pesos_completar tenía un UPDATE sin WHERE y pg-safeupdate (sesión de la API) lo rechazaba: registrar pesos desde la web (también en
  «Pesos de productos») fallaba con «UPDATE requires a WHERE clause»; pg_cron no carga safeupdate y seguía andando. Prueba en 3099:
  OT 16325 22 → 21 al guardar, 68 líneas actualizadas; peso de prueba quitado (vuelve a 22). Unidades que no son UND/UNID/CIEN
  (ROLL, GL, MT…, ~180 líneas) se muestran pero no se completan con peso por unidad.
- 16-dic-2026 · Alertas de ruta sin señal GPS (pedido del usuario: «cada 30 min avisar a las app que no están activas»), 3 capas.
  Capa 1 (servidor, ACTIVA): parches/alertas-gps.sql → pg_cron local «gps-rutas-sin-senal» cada 5 min; despacho EN RUTA/EN_CURSO
  de hoy sin punto GPS ≥30 min → fila en gps_signal_alerts (una cada 30 min por despacho; recovered_at cuando vuelve) y aviso
  RUTA_SIN_SENAL_GPS en la campana (regla en notif_reglas: monitoreo + torre-control, se puede apagar). Probado con ROLLBACK.
  Capa 3 (APK): BootReceiver vuelve a armar la alarma cada 15 min y, si no puede reanudar la ruta (permiso quitado, Android
  negó el inicio), avisa con sonido (SignalAlert, máx. cada 30 min). Capa 2 (push): firebase-messaging + JrmPushService (mensaje
  de datos «gps_alert» reanuda el servicio y avisa; si la ubicación está apagada, tocar abre el interruptor), token registrado con
  RPC native_push_register (credencial del dispositivo, columna push_token). Enviador alertas-gps/enviar-push.ps1 + .mjs (FCM
  HTTP v1); FALTA: proyecto Firebase del usuario (google-services.json → secreto JRM_GOOGLE_SERVICES_JSON_BASE64 de GitHub;
  cuenta de servicio → enviar-push.ps1 -Instalar) y APK 2.1.0-101.
- 16-dic-2026 · Alertas GPS, capa 2 activa. Proyecto Firebase «JRM TMS Alertas» (jrm-tms-alertas, cuenta del usuario, sin Analytics
  ni Gemini), app Android com.jrm.tms; google-services.json en el secreto de GitHub JRM_GOOGLE_SERVICES_JSON_BASE64. APK 2.1.1-102
  (con Firebase) compilado, subido a jrm-android-installers/2.1.1/102/06fbff9b6f6cd94c/ y publicado en app_versions (sha256 06fbff9b…).
  Cuenta de servicio en C:\JRM-OnPrem\secretos\firebase-cuenta-servicio.json; tarea «OnPrem Alertas GPS push» cada 5 min con el
  usuario tms (S4U): con SYSTEM terminaba en código 1 (no ve la distro WSL). Prueba de credenciales: FCM respondió INVALID_ARGUMENT a
  un token falso (OAuth OK). Falta ver un push real cuando un conductor instale la 2.1.1 y su ruta quede 30 min sin señal.
- 17-dic-2026 · Reporte **Servicios ejecutados** (pedido del usuario; Operación → `/despacho/servicios-ejecutados`). Decisiones del
  usuario: «empresa» = transportista (JRM o proveedor), flota propia con tarifa referencial, una fila por solicitud, todo viaje que
  salió con columna «estado del costo». Parche `parches/servicios-ejecutados.sql` (RPC `servicios_ejecutados_report`, permisos
  despacho / cierre-economico / contratos-servicios / control-presupuestal, `can_access_site`, hasta 1 año). Filtros: flota,
  transportista, placa, conductor, cliente/RUC, OT, OC/OS/RQ y número, tipo de servicio, estado del costo, solo terminados, sin
  evidencia, búsqueda libre; tarjetas, subtotales por transportista y Excel corporativo (nuevo formato `moneda`). El revisor
  encontró que la flota propia tomaba el flete real (aprobado en 0) y no la tarifa, y que el reparto podía no cuadrar: corregido.
  Verificado en local: propia = tarifa referencial 291/291, 56/56 viajes de terceros cuadran con su monto, reparto 333,33 +
  333,33 + 333,34 = 1 000 (prueba con ROLLBACK), Excel releído con totales iguales; tsc, guards, lint y build OK; navegador
  en build aparte (:3099) sin errores. Publicar con `admin-publicar-app.ps1`.
- 17-dic-2026 · **Cerrar ruta con sustento pendiente y falso flete** (diseño aprobado por el usuario: D1 consumir toda la
  reserva, D2 caso sin sustento solo Jefe de Distribución, D3 cierre automático de rutas completas, F1–F5 falso flete al 50 %
  solo por causa del cliente, propia y terceros, sobre la parte de la parada, editable con motivo, solo como costo). Parche
  `parches/cierre-ruta-falso-flete.sql`: `close_dispatch_route(id, motivo)` (exige salida; paradas sin conformidad con motivo;
  consume la reserva; solo entregadas a ENTREGADA), `dispatch_route_close_preview`, `dispatch_void_not_executed`, guarda de
  conformidades con bandera `jrm.cierre_ruta_pendiente`, `close_daily_dispatch_operations` cierra 50 rutas completas por
  pasada, `register_dispatch_freight_final` aplica el falso flete (columna `economic_settings.false_freight_pct` y marcas en
  las etapas), `economic_auto_close` no confirma la propia con falso flete, `economic_settle` lo manda a Cierre económico.
  UI: diálogo de Torre de Control (`RouteCloseDialog`) y marca «Falso flete» en Costos por ruta. Pruebas con ROLLBACK: casos
  A/B/C/D, permisos (Supervisor de Despacho no cierra sin sustento), anulación libera la reserva y devuelve solicitudes;
  falso flete tercero 1 800 → 900 (pasa a Por aprobar con usuario sin Cierre económico), tercero simple 7 300 → 3 650,
  propia por OT 500,55 → 250,28 y la otra OT completa; delta a la OT −3 900,27. Aplicado en local: el cron cerró las rutas
  completas (189) y la reserva pendiente bajó de S/ 45 452 (144 rutas) a S/ 11 233 (27 rutas, todas con paradas sin conformidad o sin salida). Sin salida o sin
  sustento no se cierra sola. Navegador (:3099): diálogo de anulación y de cierre con sustento pendiente OK.
- 17-dic-2026 · Faltantes del diseño de cierre de ruta (revisión pedida por el usuario): R4 etiqueta «Ruta cerrada · sustento
  pendiente (n)» en Torre de Control (`dispatch_pending_evidence`, `dispatch_closure_checks.operativo.sustento_pendiente`) y
  R9 disparador `delivery_conformity_rejected_after_close`: conformidad RECHAZADA de una parada no entregada en ruta cerrada →
  solicitud ASIGNADA a APROBADA (sin pasar por la guarda de aprobación, la original se conserva), eventos en solicitud y ruta.
  Prueba con ROLLBACK: validar después del cierre deja parada y solicitud entregadas; rechazar deja la solicitud aprobada y
  el pendiente en 0. Ruta 10089 cerrada de verdad en local desde el diálogo (1 parada pendiente) y etiqueta visible en :3099.
- 17-dic-2026 · Tablas compactas en pantalla: tabla común 12 px (encabezado 11 px) y menos relleno; tablas propias con text-sm
  también a 12 px (regla en globals.css). Solo @media screen: impresión, PDF y Excel sin cambios. Filas de 37 a 25 px.
- 17-dic-2026 · Registro de Servicios: la pestaña «Servicios con OC / OS / RQ» usa el mismo formato que «Servicios por OT»
  (filtros en una fila, barra de importes, tabla compacta de una línea con encabezado fijo, Placa y Conductor separados).
- 17-dic-2026 · Programación de despachos y Armar ruta: el estado WMS es un icono en la misma línea del servicio (texto al
  pasar el cursor); «Autorizar salida» es un icono de llave. Solicitudes conserva la insignia con texto.
- 17-dic-2026 · Flete por Tarifario de Transporte (parche flete-tarifario.sql): flota propia con OT programa el costo del
  tarifario (Armar ruta lo completa y bloquea; excepción con motivo y jefe); terceros con flete pactado salvo RODTOBER
  (carriers.uses_freight_tariff, tarifas con carrier_id, «Aplica a» en el Tarifario). Alias de distritos. Pruebas con
  ROLLBACK: supervisor bloqueado sin tarifa/otro monto, OK con tarifa (S/ 880), excepción del admin registrada.
- 17-dic-2026 · RODTOBER con copia del tarifario de la flota propia (115 tarifas sin placa, sin las de BDK791); tipo de
  unidad por capacidad del vehículo (CLQ837 → Trailer 32 t). Sus rutas a Ate ya cobraban S/ 1 430 = tarifario. Chilca sin tarifa.
- 17-dic-2026 · Revertida la copia completa a RODTOBER: tiene un solo tráiler de 32 t, así que solo conserva las 29 tarifas
  «Trailer 32 t» del tarifario propio (sin placa). Las 86 copias de otros tipos se borraron; el tarifario propio (145) intacto.
- 17-dic-2026 · Tipos de unidad del tarifario = 5 unidades propias (parche tarifario-tipos-unidad.sql): BDK791 pasó de 30 tipos
  «Hino 7…36 t» (arrastre de Excel en la carga 00026) a «Hino mediano 8.4 t»; H100 a 1.5 t. Montos sin cambio.
- 17-dic-2026 · Placas homologadas (parche placas-homologadas.sql): BCW838 y «BCW838 / ARB976» → BCW838/ARB976 en tarifario (29)
  y Registro de Servicios (50); canonical_plate + triggers. El tráiler ya cotiza con su tarifa. CFO930 y BHW001: faltan montos.
- 17-dic-2026 · Grúa CFO930 con el tarifario de BDJ943 (30) y JAC BHW001 con el de CJS716 (26), en tarifario-tipos-unidad.sql.
  Las 7 unidades propias ya cotizan; la sugerencia por peso no cambia (mismos tipos).
- 17-dic-2026 · Servicios ejecutados: flota propia con el flete programado/final (igual que Registro; 10262 = S/ 820) en vez del
  referencial de la solicitud; columnas Tarifario (report_dispatch_tariff, repartido como el costo) y Costo − tarifario. 0,5 s.
- 17-dic-2026 · Reparto por servicio (opción B): route_service_tariffs da la tarifa de cada servicio a su destino; el reporte
  reparte costo y tarifario de la ruta según ella (15 rutas; totales sin cambio) y Armar ruta reparte el flete igual.
  Falta: tarifas de PARADA_ADICIONAL (rutas a varios distritos quedan «sin tarifa» y piden excepción).
- 17-dic-2026 · Tarifario alineado al Excel tarifario-transporte-2026-12-17.xlsx (230 filas, 100 % igual): las 29 tarifas de
  RODTOBER llevan la placa CLQ837. El Excel no trae parada adicional: pendiente la regla para rutas a varios distritos.
- 17-dic-2026 · Rutas a varios destinos: se suma la tarifa de cada distrito para la placa (quote_route_freight), sin
  consolidar ni parada adicional; mismo distrito cuenta una vez. Cada servicio lleva la tarifa de su destino (dividida si
  comparten distrito) en el reporte y en Armar ruta (920 + 1 144 = 2 064 verificado en pantalla).
- 17-dic-2026 · Un destino = distrito + cliente: dos clientes en el mismo distrito pagan cada uno su tarifa (BDK791 a VES con
  2 clientes = 560 + 560); solo los servicios del mismo cliente al mismo distrito se dividen la tarifa. Cotización, reporte y Armar ruta.
- 17-dic-2026 · Servicios ejecutados: la tabla muestra solo la columna Tarifario (sin Costo ni Costo − tarifario); terceros
  fuera del tarifario muestran su flete pactado. Tarjetas, cuadro por transportista y Excel siguen con el costo.
- 17-dic-2026 · Servicios ejecutados: tarjetas, cuadro por transportista y Excel también solo con el tarifario (terceros fuera
  del tarifario = pactado; RODTOBER sin tarifa cuenta como «sin tarifa»). Nueva tarjeta «Sin tarifa»; campo rige_tarifario en el reporte.
- 17-dic-2026 · **Guías y retorno documentario** (`/despacho/guias`, reemplaza el Excel DESPACHOS del Asistente
- 18-dic-2026 · Tarifa maestra = columna «precio cliente» (sin IGV), no «costo»: tariff_pick/tariff_pick_min devuelven
  rate = coalesce(client_price, rate) (cost_rate queda como dato). F3R838 a SMP = 880; ruta del supervisor (2 razones sociales) = 1 760.
- 18-dic-2026 · Excepción al tarifario: la registra quien programa (supervisor) con motivo; ya no exige jefe. Se avisa (notificación
  FLETE_EXCEPCION_TARIFARIO) a los Jefes de Distribución activos y a Cliver Petit; si no procede, anulan la ruta. Probado con ROLLBACK.
- 18-dic-2026 · Tarifa única: el Tarifario tiene un solo monto «Tarifa S/ (sin IGV)» (parche tarifa-unica.sql: rate = client_price
  y trigger que los mantiene iguales). Pantalla, exportar/importar (columna «Tarifa_Sin IGV», fechas en número de Excel) y simulador.
  Documentario). Parche local `guias-documentarias.sql` (datos en onprem_datos, cron `guias-doc-sincronizar` 15 min,
- 18-dic-2026 · Referencial de solicitudes sin ruta (17: APROBADA/REPROGRAMADA) recalculado con la tarifa sin IGV (antes 80 %: costo).
  Las ya asignadas a una ruta conservan su referencial (request_ot_funding_guard); su flete programado no depende de él.
- 18-dic-2026 · Recojos con tarifa (RODTOBER): el distrito de la tarifa es el de recojo, no la planta (request_tariff_district).
  10264/10270/10276 Los Olivos 1 650 y 10275 Callao 1 416 ya valorizados; cotización, reparto, reporte y Armar ruta.
- 18-dic-2026 · Agregar servicio a la ruta: revisión previa (active_route_service_check) con observaciones y cómo corregir,
  flete sugerido del tarifario (route_addition_tariff), saldo de partida en vivo, mensajes concretos del servidor y aviso a jefes
  si el flete difiere (parche adicional-revision.sql; add_active_route_service_base + envoltura).
- 18-dic-2026 · Recojos de flota propia valorizados con la tarifa del flete al distrito de recojo (route_pickup_tariffs), solo
  medición: Servicios ejecutados y referencia en Armar ruta; mismo proveedor y distrito cuenta una vez; no entra en flete ni partida.
  respeta sede), importación del Excel (`importar-despachos-excel.ps1`: 419 filas, idempotente), pestañas Guías /
  Retorno pendiente / Incidencias / Reportes (semanal, quincenal, mensual con vista previa, Excel corporativo y PDF).
  Base local: 529 guías, 177 enlazadas a despacho, 247 retornadas, 274 pendientes. tsc, guards, lint, 14 pruebas y
  build OK; revisión independiente (12 hallazgos, corregidos); publicada con admin-publicar-app (robots sin cambios)
  y probada en el navegador. Contrato: docs/onprem/guias-documentarias.md.
- 17-dic-2026 · Guías: inicio del control documentario = 01/09/2026 (primer mes del Excel). Las guías anteriores sin
  retorno registrado pasan a NO_APLICA (fuente AUTO, con observación); lo reaplica cada sincronización. Pendientes
  274 → 191, vencidas 257 → 174 (las que quedan son de setiembre en adelante, la mayoría con «NO» en el Excel).
- 17-dic-2026 · Guías, observaciones del usuario: (1) fuera vendedor, parihuelas, tacos y auditor de tablas, filtros,
  editor y reportes (datos se conservan); (2) tabla principal **por servicio** con panel desplegable: guías del
  servicio (retorno con cargo, incidencia, editar, quitar), asignar guía (número o sugeridas del ERP por OT), faltantes
  documentarios y enlace a Documentos de Despacho. La asignación también registra la guía en
  dispatch_document_references (formato corto) y, si el servicio no estaba programado, la sincronización la vincula
  a la ruta al programarse. Pestaña «Guías sin servicio» para asignar las del ERP/histórico. Nov: 173 servicios en
  264 ms. tsc/guards/lint/14 pruebas/build OK, publicado (robots sin cambios) y probado en el navegador.- 18-dic-2026 · Foto de guía/odómetro: «El teléfono no pudo procesar la foto y es muy pesada» (captura del usuario). Causa: el app
  decodificaba todas las fotos a la vez al enviar y mostraba las originales en miniatura; con cámaras de muchos MP el WebView se
  queda sin memoria y la original (>3,5 MB) no se puede enviar tal cual. Arreglo web: cada foto se reduce al elegirla, de una en una
  (EvidenceForm, RejectionForm; deliveryPhotos), y las miniaturas/envío usan la reducida. Arreglo APK 2.1.2-103: plugin nativo
  PhotoTools.shrink (BitmapFactory con inSampleSize + orientación EXIF) como respaldo cuando el navegador no puede decodificar.
- 18-dic-2026 · Guías vs Documentos sin redundancia. Se separan tres conceptos: número de guía (se asigna solo en Guías
  y retorno; en Documentos «Números de guía y nota» queda de consulta con enlace ?servicio=), evidencia (foto/PDF de la
  guía firmada: Guías la sube por settlement_upload_document, mismo circuito y validación que Documentos; helper
  compartido src/lib/documentos/subir-documento-cierre.ts) y retorno (cargo físico en oficina, con fecha). La sincronización
  ya no marca retornada por la foto del conductor: 107 guías CONDUCTOR volvieron a PENDIENTE y se reimportó el Excel
  (58 retornos recuperados): 197 retornadas, 253 pendientes, 359 no aplica. Faltantes del panel = checklist del cierre de
  Documentos. tsc/guards/lint de lo cambiado/build OK, publicado (robots sin cambios), probado en el navegador.
- 22-dic-2026 · Envío automático de Guía + Packing List (docs/onprem/correo-documentos.md). Decisión del usuario: gratis, desde
  jrmlogistica.com y sin Microsoft 365 → Resend. Parche zz-correo-documentos.sql (cola, responsables por OT, topes 90/día y
  2,900/31 días, solo @jrmsac.com.pe, aviso en la campana, resumen diario), servicio onprem/correo (PDF + Resend), tarea
  «OnPrem Correo documentos» (S4U, 5 min) y pestaña Guías y retorno → Envíos. Modo SIMULACION: 6 despachos y 1 resumen de
  diciembre armados en C:\JRM-OnPrem\correo-simulacion, nada enviado. 20 comprobaciones SQL con ROLLBACK, tsc/guards/lint/build
  OK, publicado, robots sin cambios. ⛔ Usuario: cuenta Resend, DNS en Cloudflare y `correo.ps1 -Clave`; luego PILOTO.
- 22-dic-2026 · Envío de documentos en PILOTO: jrmlogistica.com verificado en Resend (DNS en Cloudflare: resend._domainkey, rsend, send,
  _dmarc), Email Routing despachos@ → correo del piloto, clave cifrada en secretos\resend.dat. Primer correo real (OT 16601) entregado
  10:27. Corregido: correo_doc_configurar fallaba desde la web (safeupdate exige WHERE; las pruebas por psql no lo ven) y el error de los
  formularios se muestra junto a los botones. Publicado, robots sin cambios. ⛔ Usuario: responsables por OT y pasar a ACTIVO.
- 22-dic-2026 · Envío de documentos: correo con logo y colores corporativos; «Quién recibe» por cliente o por OT (la OT manda; correos
  libres @jrmsac.com.pe, tabla correo_doc_regla en lugar de correo_doc_responsable); la copia fija va también en el resumen. Configurado:
  CIFARMA → administrador de contrato, copia fija = grupo de distribución. Sigue en PILOTO. 20 comprobaciones con safeupdate y ROLLBACK,
  publicado, robots sin cambios. ⛔ Usuario: probar que el grupo acepte remitentes externos y asignar los demás clientes.
- 22-dic-2026 · Prueba de entrega: el grupo de distribución rebota (550 5.7.133, no admite remitentes externos; 2 intentos). Las cuatro
  personas de la lista del usuario, por separado: entregadas. Copia fija = esas cuatro personas en lugar del grupo. Sigue en PILOTO.
  Para volver al grupo, el administrador de Microsoft 365 debe permitir despachos@jrmlogistica.com.
- 22-dic-2026 · Correos: por decisión del usuario quedan solo dos casos, documentos completos (automático) y Programa de despacho
  FR-DT.004 (al confirmarlo), y van solo al administrador de contrato registrado por OT. Sin administrador no se envía: espera.
  Se retiran copia fija, correos por defecto, reglas por cliente y resumen diario. Configuran Administrador y Supervisor de
  Transporte. Revisión independiente: 9 hallazgos corregidos; 45 comprobaciones con ROLLBACK. Parche aplicado, sigue en PILOTO.
- 22-dic-2026 · Correos: pantallas publicadas (BUILD_ID 5-gEdxcc9VnI71guC52CX, robots sin cambios), revisadas en el navegador y
  muestra del Programa de despacho enviada al correo del piloto. ⛔ Usuario: registrar administrador en 73 de 76 OT y ordenar ACTIVO.
- 22-dic-2026 · Aviso en pantalla «OT sin administrador de contrato» (campana y emergente, nunca correo) solo para los Supervisores
  de Transporte: uno por OT en despacho, enlaza a Envíos con esa OT y se borra al registrarla. 16 comprobaciones con ROLLBACK,
  publicado (emjcDM-oL8xuwFhDUJ8g8), robots sin cambios. Primeros avisos: 6 OT. El registro será progresivo.
- 22-dic-2026 · Correos en ACTIVO por orden del usuario, con `desde` = 23-dic-2026 00:00 (Lima): solo lo que se complete desde
  entonces. Con administrador hoy: OT 16339, 16528 y 16601; las demás esperan hasta registrarse. El Programa sigue a confirmación.
- 22-dic-2026 · Operación sin duplicados (1.ª parte): Incidencias en ruta pasa a pestaña de Torre de Control y Hallazgos de auditoría se retira
  del menú y de Documentos (se registran solo en el WMS; `hidden` en navConfig, tablas y funciones intactas). Comprobado con ROLLBACK:
  un hallazgo abierto en el WMS impide liberar el Packing List. Pendiente: acceso de los Supervisores de Despacho al WMS.
- 22-dic-2026 · Operación de 12 a 6 opciones (navConfig, pestañas de ModuleBar): Torre (Viajes, Mapa GPS, Incidencias), Documentos y guías
  (Salida y conformidad, Guías y retorno, Pendientes de cierre), Control presupuestal (Cartera, Costos por ruta, Registro de Servicios) y
  Reportes de despacho; Puntos de entrega pasa a Proveedores logísticos. Direcciones y permisos iguales; quien no ve la principal conserva
  sus pantallas (visibleSections). Monitoreo ya no finaliza rutas: solo Torre de Control. Comparado por rol: nadie pierde ventanas.
- 22-dic-2026 · Lista única de documentos pendientes (parche documentos-pendientes.sql, pantalla en /despacho/revision-cierres): cada servicio una
  vez, en su paso (1 número, 2 guía firmada, 3 validar, 4 otro documento, 5 resolver cierre, 6 cargo). Reemplaza Pendientes de cierre y
  Documentación pendiente; la guía firmada ya no se sube desde Guías ni Documentos (Torre conserva su cierre documentario). El Packing List sigue
  obligatorio siempre (decisión del usuario). Quedan 10 recojos/traslados con importe aprobado en 0 que request_ot_funding_guard no deja validar.
- 22-dic-2026 · Corrección de datos autorizada (onprem/correcciones/2026-12-22-aprobaciones-referencia.sql): repuesto el importe aprobado de 7
  traslados y copiada la OC de 3 recojos; ya se pueden validar. Copia previa en onprem_datos.correccion_20261222_aprobaciones.
- 22-dic-2026 · Revisión (sin cambios de datos): falso flete solo nace del rechazo total registrado en la app del conductor; los terceros
  no tienen app y «No se entregó» no lo genera. Guías de los 7 traslados cotejadas: 3 conformes, 4 por aclarar; validan solo Supervisores.
- 22-dic-2026 · Falso flete como costo adicional (parche zz-falso-flete-adicional.sql): se registra en Costos por ruta o al cancelar/anular una ruta,
  siempre lo aprueba Cierre económico y va en columna aparte en Servicios ejecutados; retirada la rebaja automática del 50 %. Ningún falso
  flete registrado aún. Escenarios probados con ROLLBACK; prueba scripts/test-falso-flete.cjs.
- 22-dic-2026 · Guías y retorno muestra también las guías de proveedor, de otra serie y las escritas al registrar la entrega, igual que
  la Torre (caso RT-006206, EG07-5373), sin exigirles retorno del cargo. «Sin guía» baja de 90 a 33 (sep–dic); 0 diferencias con la
  Torre. Solo consulta: guia_doc no cambia. Publicado UPxWvJtaolqW4Dt6_2h02.
- 22-dic-2026 · Guías y retorno: la tabla ya no muestra «Proveedor», «Flota propia» ni «Tercero» (pedido del usuario); siguen el filtro
  Modalidad y la etiqueta en el detalle. Publicado tag4QwXpP2Wy9WgkwnsIU.
- 22-dic-2026 · Formato único del número de guía: T001-7111 (sin ceros ni prefijo «GR») en Guías y retorno, Torre de Control y
  Documentos. Disparador guia_doc_formato en guia_doc (799 guías unificadas; clave y enlaces iguales) y numeroGuia() en
  src/lib/delivery.ts. Los datos del ERP no se tocan. Publicado h4WSkIhRe7MN308OM2aft.
- 22-dic-2026 · Tercerizaciones: bandeja con estado real (ruta, placa, proveedor, costo), formato corporativo en bandeja, ficha y PDF,
  y ficha sin vacíos (contacto en destino, bultos que no entran en la unidad, tipo de montacargas, registro del envío visible).
  Parche zz-tercerizaciones-control.sql (solo lectura). Publicado WKbZz-c36ZHtXt-9uaRic.
- 22-dic-2026 · Tercerizaciones: «Asignar proveedor» marca lo obligatorio y avisa qué falta para aprobar y confirmar, con las mismas
  reglas de outsourcing_assignment_validate (test-outsourcing-approval-gaps.cjs, 77 casos). Publicado WKbZz-c36ZHtXt-9uaRic.
- 22-dic-2026 · Tercerizaciones: Compras no opera el TMS; responde por correo y el Supervisor de Transporte asigna al proveedor y registra
  la confirmación (quién, fecha y correo adjunto obligatorios). Parche zz-tercerizaciones-confirmacion.sql APLICADO (función, columna y
  permiso del rol); pantalla publicada KM4nj-se0IBJlOiBf2r56. Decisión del usuario: el correo de Compras vale como aprobación.
- 22-dic-2026 · Tercerizaciones: el gasto del transporte de un tercero sin tarifario se confirma al armar la ruta (correo de Compras o urgencia
  con motivo y aviso); grúa y montacargas pasan a «Por hora, se liquida al cierre» y no cuentan como sin cotización. PUBLICADO 22-dic 16:58
  (afwgPbFWnNyOpP-w4hZ1e) con el parche zz-tercerizaciones-ruta.sql APLICADO; robots sin cambios. Falta ver la primera subida real de un correo. Ensayado en la base local con ROLLBACK (10 casos y permisos).
- 22-dic-2026 · Bandeja de Tercerizaciones: una línea por servicio y columnas separadas (fecha requerida, fecha ejecutada, solicitud, cliente,
  destino, servicio, proveedor, placa, viaje, costo, control). Fecha ejecutada = salida real o, si falta, la programada: campo departed_at
  en outsourcing_control() APLICADO (solo lectura). Pantalla PUBLICADA rE8FKd-JbWlAf5b5zjDWI; robots sin cambios.
- 22-dic-2026 · Documentos pendientes: una línea por servicio y columnas separadas; Packing List en su propia columna. PUBLICADA JPMyd5-xuVhcio7PlCywy; robots sin cambios.
- 22-dic-2026 · Tablas de una línea, bloque 1 (Operación, 12 pantallas): un dato por columna, textos largos cortados con el texto completo al pasar el cursor
  (components/ui/cut.tsx). Medido en vista previa: 0 celdas con más de una línea. PUBLICADA 3vrcMKNchYd00CSE4msiJ; robots sin cambios. Siguen WMS, flota, APT, caja y maestros.
- 22-dic-2026 · Tablas de una línea, bloque 2 (WMS, 13 archivos propios de onprem/wms). Medido en vista previa (3098): 0 celdas con más de una línea. Nuevo
  onprem/admin-publicar-wms.ps1 (compila en .next-nuevo, cambia, comprueba y revierte solo). PUBLICADO el 23-dic 08:03 (build IJ56m21Ao2xj4B4ESmLbo; robots sin cambios). Siguen flota, APT, caja y maestros.
- 23-dic-2026 · Respaldo de las 02:30: el WMS falló en la verificación por un corte de conexión con la distro; repetido a mano 08:04 (RESPALDO_OK, 20261223-0804).
  HTTPS 3443: el navegador lo rechazó una vez por fecha y cargó en el reintento; cadena servida vigente (intermedia de Caddy: 7 días, la anterior venció hoy 06:35).
- 23-dic-2026 · Tablas de una línea, bloque 3 (Flota, Mantenimiento, Eficiencia, alquiler y jornadas: 29 archivos). Un dato por columna; medido en vista previa (3099): 0 celdas con más de
  una línea. PUBLICADO 23-dic 09:50 (BUILD_ID EJ0zSHbwbj8eyi1uwx2C3; anterior 3vrcMKNchYd00CSE4msiJ en .next-anterior; robots sin cambios). Siguen APT (TMS y WMS), caja, horas extra, maestros y administración.
- 23-dic-2026 · Tablas de una línea, bloque 4 (APT en TMS y WMS: inventario, ERP, contratos, flujo, clásico y analítica). Un dato por columna; medido en vistas previas (3099 y 3098): 0 celdas con más de
  una línea, salvo textos de consulta (Reglas y Diccionario del ERP), impresos y la celda del código de barras. PUBLICADO 23-dic 10:34 (TMS ssHziuxVvqi5-LId1kEWv, anterior EJ0zSHbwbj8eyi1uwx2C3; WMS vv9EDNZSjkWT1zObDFaaK, anterior IJ56m21Ao2xj4B4ESmLbo; robots sin cambios).
  Pruebas SQL de APT no corridas (piden docker en Windows); test-apt-analitica falla por la fecha (un día de diferencia); check:guards del WMS falla por migraciones no tocadas aquí. Sigue caja, horas extra, maestros y administración.
- 23-dic-2026 · Tablas de una línea, bloque 5 y último (caja, horas extra y personal, contratos, clientes, maestros, administración, reportes, proveedores y Seguimiento). Un dato por columna; monto y estado
  adelantados en Anticipos, Aprobaciones, Liquidaciones y Contratos. Medido en vista previa (3099): 39 pantallas, 0 celdas con más de una línea; caja no tiene datos y se probó con filas simuladas en el navegador
  (sin escribir en la base). SIN PUBLICAR (compilado: TMS B0RGhSevJFVK69UMYGpFK). El WMS no cambia en este bloque.
- 23-dic-2026 · Seguimiento › Ruta del día (también la usa el enlace público de clientes): de tarjetas a una sola tabla, una línea por parada, con guía y Packing List en columnas propias junto al estado y el origen
  agregado. En celular se mantienen las tarjetas. Medido en 3099: 20 días, 63 paradas, 0 celdas con más de una línea. SIN PUBLICAR (compilado: TMS FaCONTcp8s9bk6ZxKeA-P, incluye el bloque 5 de tablas).
- 23-dic-2026 11:05 · PUBLICADO el TMS FaCONTcp8s9bk6ZxKeA-P (bloque 5 de tablas de una línea + Ruta del día), con aprobación del usuario. PUBLICAR_APP_OK, ROBOTS SIN CAMBIOS. Medido en el sitio publicado:
  30 pantallas, 35 tablas, 0 celdas con más de una línea. Con esto termina la revisión de tablas del TMS y el WMS (WMS publicado: vv9EDNZSjkWT1zObDFaaK).
- 23-dic-2026 · Configuración del Sistema rehecha: cuatro pestañas en una línea (Empresa, Plazos, Aprobación, Firma), cada una guarda solo lo suyo y avisa si la base rechaza. Datos de la empresa ahora en system_settings
  (company_name, company_ruc, company_address: las claves que ya leía la liquidación mensual de alquileres); los guarda el usuario. Se quitaron Operaciones y Facturación (solo vivían en localStorage, nadie las leía; decisión
  del usuario). RUC con dígito verificador (src/lib/ruc.ts). SIN PUBLICAR (compilado: TMS -UZALc-2--Rf2OnAf6QYW).
- 23-dic-2026 11:14 · PUBLICADO el TMS -UZALc-2--Rf2OnAf6QYW (Configuración del Sistema), con aprobación del usuario. PUBLICAR_APP_OK, ROBOTS SIN CAMBIOS; cuatro pestañas sin errores. Pendiente: que el usuario confirme la
  dirección y pulse «Guardar datos» (company_* aún vacío en la base).
- 23-dic-2026 · Modal propio para «Liberar para operar» (components/mantenimiento/liberarUnidad.tsx): muestra las fallas que se cierran y las OT que se cancelan, marca las que se repiten en 30 días, bloquea si hay OT iniciada y
  pide resultado + detalle (mín. 10). Base reutilizable askReason() en components/ui/reason-dialog.tsx, usada también en «Devolver a disponible». Quedan ~40 window.prompt en el TMS y 56 en el WMS por pasar a askReason.
  Sin cambios en la base. SIN PUBLICAR (compilado: TMS MIRVsVmnfIgeOIMyNTICH).
- 23-dic-2026 · APK 2.1.2-103 publicado (con visto bueno del usuario): jrm-android-installers/2.1.2/103/baa676628b726aff/ y app_versions
  0809835b…, sha256 baa67662…; descarga por internet con el mismo hash y /api/app-version responde 2.1.2. No es obligatorio. Primer push
  real de alerta GPS el 23-dic 14:45 («enviado a 1/1», 31 min sin señal). Falta probar PhotoTools en un celular con cámara pesada.
- 23-dic-2026 · Despacho 10321 (F3R838): odómetro de salida corregido en la base local de 61630 a 61330 (error de digitación, autorizado
  por el usuario); evento ODOMETRO_CORREGIDO. La guía quedaba en cola en el celular («61365 no puede ser menor a 61630»). Ojo: el
  trigger zz_dispatch_km_odometer descarta en silencio un UPDATE de start_odometer si no cambia start_odometer_at (se movió 1 ms).
  Pendiente de decidir: avisar en la salida si no coincide con el INICIO del día y permitir corregir el odómetro de una guía en cola.
- 23-dic-2026 · Odómetro del conductor (pedido del usuario, tras el caso 10321). 1) TripOdometer SALIDA: si la lectura es menor al INICIO de
  jornada del día (misma unidad) o lo supera en más de 50 km, pide confirmar; no bloquea y sin señal no avisa (lib/odometer-check.ts).
  2) QueuedGuide: guía en cola rechazada por odómetro → «Corregir odómetro» y enviar con las mismas fotos y operación. Probado: rechazo
  y corrección con la misma operación en la base (ROLLBACK) y cola del celular en Node, incluso corrigiendo durante un envío.
- 23-dic-2026 15:33 · PUBLICADO TMS y1sz-2Wo-fkjQD4KyX0yX: odómetro del conductor + modal «Liberar unidad» (9f8c6846), autorizado por el
  usuario. Login de oficina y conductores con todos sus archivos 200, robots sin cambios. Error mío: compilé con `npm run build` sobre .next
  en marcha y hubo archivos rotos unos minutos hasta reiniciar (tools/reiniciar-app.ps1, fuera de git). Compilar SIEMPRE con ONPREM_DIST_DIR.
  OJO: .next-nuevo (MIRVsVmnfIgeOIMyNTICH) es ANTERIOR a lo publicado: recompilar antes de usar admin-publicar-app.ps1 o se pierde el
  cambio del odómetro. .next-anterior es FaCONTcp8s9bk6ZxKeA-P (11:02), no la publicada a las 11:14.
- 23-dic-2026 · PDF «Programación de transporte» (Seguimiento) con el membrete corporativo y una línea por servicio (lib/tracking-programacion-pdf.ts): cada dato en su columna, ancho según contenido; lo que no
  entra se corta con «...» y va completo en «Textos completos». Solicitud, OT, ruta, placa y estado no se recortan. Prueba: scripts/test-programacion-pdf.cjs. Sin cambios en la base.
  SIN PUBLICAR (compilado: TMS 8ekgpdkf23LINYtq1h9uh en .next-nuevo, posterior a lo publicado).
- 23-dic-2026 17:57 · PUBLICADO TMS 8ekgpdkf23LINYtq1h9uh: PDF de «Programación de transporte» con plantilla corporativa (ed992b87), autorizado por el usuario. Login 200, robots sin cambios, PDF generado desde el sitio publicado.
- 2026-12-28 · **Contenido del despacho (SIN PUBLICAR; pantallas revisadas en la vista previa; compilado _SG2yKihjd4caG5ihwGy7 en .next-nuevo).** Transporte registra la OT madre y Despacho, Jefe de Distribución o Administrador confirman si sale la madre, un subcontrato, un error o una garantía (`/despacho/contenido`, permiso `contenido-confirmar`). Migración 20261231801000 aplicada en la base local con el bloqueo apagado: al publicar, poner la fecha y hora en `system_settings.request_content_required_from` (desde entonces las solicitudes nuevas no salen sin confirmar). El código real se ve en Seguimiento, Ruta del día, PDF, Solicitudes, Programación, Torre y la app del conductor; el enlace del cliente no muestra errores ni garantías. Prueba: `scripts/test-contenido-despacho.sql` (ROLLBACK).
- 2026-12-28 · Contenido del despacho, ajustes autorizados (**SIN PUBLICAR**; compilado U1iNGIAcDOlTvaJj0z4J9 en .next-nuevo): opción propia «Contenido por confirmar» en el menú Operación y, con la regla activa, `wms_feed_solicitudes` entrega al WMS las solicitudes nuevas solo cuando su contenido está confirmado (migración 20261231802000, aplicada en la base local; con la regla apagada no cambia nada).
- 28-dic-2026 10:29 · PUBLICADO TMS U1iNGIAcDOlTvaJj0z4J9: contenido del despacho (0118ab09), autorizado por el usuario. Regla ACTIVA desde 2026-12-28T10:29:41-05:00 (`request_content_required_from`): solo solicitudes creadas después. Para apagarla: dejar ese valor vacío. Login 200, robots sin cambios.
- 2026-12-29 · Calendario de Seguimiento (**SIN PUBLICAR**; compilado oBYjgWHMSz7PyWUf7nt1b en .next-nuevo): cada servicio en una sola línea, hasta cuatro por fecha, sin la palabra «Madre» («16581 + E002»). También cambia el enlace del cliente. Sin cambios en la base.
- 29-dic-2026 09:31 · PUBLICADO TMS oBYjgWHMSz7PyWUf7nt1b: calendario con una línea por servicio y sin «Madre» (14424822), autorizado por el usuario. Login 200, robots sin cambios.
- 2026-12-29 · Cambiar forma de envío (**SIN PUBLICAR**; compilado QSi2DAEXPGEGVVXhYHAUd en .next-nuevo): botón en Solicitudes y Tercerizaciones para el Supervisor de Transporte y el Administrador (permiso `cambio-envio`). Opciones: personal JRM (nombre, DNI, teléfono, cargo), encomienda (guía, costo y comprobante), unidad JRM (ruta terminada sin liquidar) o no se envió. Personal y encomienda crean un viaje sin unidad (placa EXTERNO, modalidad TERCERO) con guía, costo en la OT y regla del almacén. Migración 20261231803000 YA aplicada en la base local. El correo a Compras se copia y se envía desde Outlook. RT-006222 sin tocar.
- 30-dic-2026 14:32 · PUBLICADO TMS QSi2DAEXPGEGVVXhYHAUd: «Cambiar forma de envío» (301eaeae), autorizado por el usuario. Login 200, robots sin cambios. Pendiente: regularizar RT-006222 con los datos de la persona que llevó la carga; confirmar RT-006179, RT-006204 y RT-006213.
- 2026-12-30 · Guía de remisión en un solo servicio (**PANTALLAS SIN PUBLICAR**; compilado j9tq0Ldt6JTsRFf4qq092 en .next-nuevo; la BASE LOCAL YA TIENE la regla, 4 disparadores). Causa: Guías y retorno no miraba el número de la entrega del conductor y
  Vincular números, app y enlace del proveedor no comparaban con otros servicios (caso T001-7151: RT-006234 y RT-006240). onprem/parches/zz-guias-sin-duplicar.sql: error con servicio, fecha, OT, cliente, unidad y quién la registró; en recojos se
  compara por proveedor; no cuentan cancelados ni rechazos totales. «Quitar» retira también el número de la entrega (evento GUIA_ENTREGA_NUMERO_RETIRADO; fotos intactas). Alerta: components/documentario/GuiaDuplicada.tsx; app: corregir el número en cola.
  Cobros: una guía por tipo de servicio. No se tocaron los repetidos previos: T001-7151, T001-6728, T001-6757, EG07-26 y 50 fletes manuales (18-sep / 24-oct) que decide el usuario.
- 30-dic-2026 14:49 · PUBLICADO TMS j9tq0Ldt6JTsRFf4qq092: alerta de guía de remisión ya registrada en otro servicio (42e53644), autorizado por el usuario. Login 200, robots sin cambios. Pendiente: Documentos define el servicio correcto de T001-7151, T001-6728, T001-6757 y EG07-26.
- 2026-12-30 · Guías de proveedor en recojos y traslados (**SIN PUBLICAR**; compilado UNm_4f_mMANXZwarFFMvq en .next-nuevo): «Asignar guía» acepta en un recojo cualquier serie (EG07, T002, T001 del proveedor) como referencia del despacho, sin retorno del cargo; en un traslado, T001/ND99 como hoy y las demás como externas; el despacho sigue solo con T001/ND99. «Quitar» también retira la del proveedor. Funciones `guias_doc_asignar` y `guias_doc_desasignar` en onprem/parches/guias-documentarias.sql, **AÚN NO aplicadas a la base** (aplicarlas al publicar). Prueba: scripts/test-guias-proveedor.sql.
- 2026-12-30 19:03 · Guías de proveedor: `guias_doc_asignar` y `guias_doc_desasignar` **YA aplicadas a la base local** (prueba PASS con ROLLBACK). La pantalla sigue **SIN PUBLICAR**: el aviso UAC de las 19:18 venció o se canceló; .next-nuevo UNm_4f_mMANXZwarFFMvq queda listo, falta relanzar admin-publicar-app.ps1. Visto en los registros (solo lectura): la carga del robot del ERP al TMS de la nube termina con error desde después del 11-dic (no encuentra #login-username) aunque la tarea marca 0.
- 2026-12-31 08:09 · **Publicada** la pantalla de guías de proveedor en recojos y traslados (BUILD UNm_4f_mMANXZwarFFMvq): PUBLICAR_APP_OK, 13/13 archivos 200, ROBOTS SIN CAMBIOS.
