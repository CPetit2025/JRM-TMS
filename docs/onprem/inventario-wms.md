# Inventario del WMS para el segundo stack local (tarea 2.e)

Fecha: 7-dic-2026. Trabajo de **solo lectura**: `git fetch origin feature/warehouse-wms-portal` y lectura con
`git show` / `git ls-tree` / `git grep` / `git diff --stat`. No se hizo checkout ni se tocó la rama ni ninguna base.

Rama leída: `origin/feature/warehouse-wms-portal` @ `990e45f2` (4-dic-2026, «Robot WMS: instalar sin Excel solo si
también está erp-sql.mjs (#708)»). Frente a `origin/master`: **340 commits adelante y 145 atrás**;
`git diff --stat origin/master...rama` = 335 archivos, +43 396 / −520 (scripts 15 %, `src/app/almacen` 16 %,
`src/components/warehouse` 7 %, `src/lib` 9 %, `supabase/migrations` 13 %, `wms-db/supabase/migrations` 18 %).

---

## 1. Estructura: misma app Next.js en «modo WMS»

- **No hay una app aparte.** Es el mismo proyecto Next.js 16.3.6 / React 19 (`package.json` «promp-maestro» 0.2.0)
  que el TMS, con el portal de almacén en `src/app/almacen/**` (73 páginas: recepción y etiquetado, LPN, paquetes,
  picking, packing list, auditoría, hallazgos, carga, consolidar, devoluciones, inventario, existencias, stock ERP,
  APT, indicadores, maestros, rótulo antiguo, vista móvil `/almacen/m`, etc.) y `src/components/warehouse/**`.
- La carpeta `wms-db/` **no es código de la app**: es el proyecto Supabase de la base WMS (migraciones propias).
- El modo lo fija **`NEXT_PUBLIC_DEPLOYMENT_SYSTEM=wms`** (no `JRM_APP`). Efectos:
  - `next.config.ts` llama a `assertDeploymentIsolation(...)` **al compilar**, y `src/proxy.ts` la llama **en cada
    petición**. Con `wms` exige que `NEXT_PUBLIC_SUPABASE_URL` sea exactamente `https://glecgvomkaqmkfkhtxhi.supabase.co`
    (o el staging `rquujukgtturdlkuzgdc` si `VERCEL_ENV` ≠ `production`), sin puerto, solo `https`.
    **Con una URL local la compilación falla** («WMS deployment blocked: database target is not an approved WMS project»).
  - `wmsRouteAllowed` (en `src/lib/deployment-isolation.mjs`) deja abiertas solo `/almacen/**`, `/perfil`,
    `/login/restablecer` y las API `/api/admin/wms`, `/api/app-version`, `/api/wms/sincronizar`, `/api/wms/tms-cron`,
    `/api/wms/erp-aplicar`, `/api/erp/aplicar`, `/api/inventario/procesar`, `/api/apt/procesar`; todo lo demás redirige
    a `/almacen` (o 404 en `/api`). Por eso `/api/jrm-ai`, `/api/extract-invoice`, etc. quedan cerradas en modo WMS.
  - Título «JRM | WMS Almacén», login en `/almacen/login`, sin campana de notificaciones, la carga ERP usa
    `/api/wms/erp-aplicar` y la derivación no sincroniza pesos de servicios del TMS.
- `JRM_APP` **no lo lee el código de esta rama** (solo aparece en `wms-db/README.md` como variable de Vercel
  `JRM_APP=wms-production` y en una prueba). En `master`/`onprem/base` lo usa `scripts/check-supabase-target.cjs`.

### Compilar y arrancar

Scripts de `package.json` (idénticos al TMS): `npm ci` → `npm run build` (`next build`) → `npm start` (`next start`).
Para el puerto propio: `npm start -- -p 3001 -H 0.0.0.0`. Otros: `typecheck`, `lint`, `check:guards`,
`test:wms` (`scripts/test-wh-wms.cjs`), `build:apk:almacen` (APK de almacén, exige `server.url` HTTPS: fuera de alcance).

Las variables `NEXT_PUBLIC_*` se **incrustan al compilar**: hay que compilar con las URL definitivas del servidor.

### Variables de entorno que usa la rama

| Variable | Uso | Valor local propuesto |
|---|---|---|
| `NEXT_PUBLIC_DEPLOYMENT_SYSTEM` | Modo WMS (ver arriba) | `wms` (requiere el parche del punto 4) |
| `NEXT_PUBLIC_SUPABASE_URL` | Base WMS (navegador y servidor) | `http://<host-wms>:8100` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Clave pública WMS | `ANON_KEY` del `.env` del stack WMS |
| `SUPABASE_SERVICE_ROLE_KEY` | Rutas de servidor (erp-aplicar, tms-cron, admin) | `SERVICE_ROLE_KEY` del stack WMS |
| `NEXT_PUBLIC_TMS_ORIGIN` | Botón «Ir al TMS» y cambio de sistema en el login (por defecto `https://www.jrmlogistica.app`) | `http://10.30.100.13:3000` |
| `NEXT_PUBLIC_WMS_ORIGIN` | Cambio de sistema en el login | `http://<host-wms>:3001` |
| `TMS_SUPABASE_URL` | Sincronización WMS⇄TMS y administración central | **la base TMS LOCAL** `http://10.30.100.13:8000`, nunca la nube |
| `TMS_SUPABASE_ANON_KEY` | Idem | `ANON_KEY` del stack TMS local |
| `TMS_INTEGRATION_KEY` | Clave de integración (≥ 32 caracteres), se valida por hash en ambas bases | clave nueva solo local (ver paso 8) |
| `CRON_SECRET` | Protege `GET /api/wms/tms-cron` (≥ 16 caracteres) | aleatorio nuevo |
| `APP_BUILD_ID` | Versión visible (si no hay `VERCEL_GIT_COMMIT_SHA`) | p. ej. `onprem-wms-<sha>` |
| `VERCEL_ENV` | Lo usa la regla de aislamiento | no definir |
| `OPENAI_*`, `GEMINI_*`, `AI_PROVIDER` | IA (cerrada en modo WMS) | no definir |
| `JRM_APP` | Informativo | `wms-production` o nada |
| `TZ` | Hora de Lima | `America/Lima` |

---

## 2. Qué espera de Supabase

- **Proyecto**: `glecgvomkaqmkfkhtxhi` (producción WMS), base **independiente** del TMS (`eojfsbogysifxrlrnjvx`).
  `wms-db/supabase/config.toml`: `project_id = "jrm-wms"`. Staging: `rquujukgtturdlkuzgdc`.
- **Migraciones**: `wms-db/supabase/migrations/` (63 archivos, de `20261107144721_wms_production_bootstrap.sql` a
  `20261130130000_wms_rotulo_antiguo_ajustes.sql`). Están separadas de `supabase/migrations` a propósito (el workflow
  del TMS no las aplica). El modelo de almacén (`20261109090000_wms_modelo_apt.sql`) se generó leyendo producción del
  TMS con `scripts/wms-replica`. Igual que en el TMS, la base local debe nacer de una **copia (`pg_dump`)**, no de las
  migraciones.
- **Esquemas**: `public` y **`wms_private`** (funciones internas, p. ej. `wh_exceptions_expire`, `wh_returns_sync`).
- **Extensiones**: `pg_cron` y `pgcrypto`/`digest` (en `extensions`), ambas en la imagen local.
- **Ajustes fuera de `public`** que `copiar-produccion.ps1` hoy **no** copia:
  - Políticas en `storage.objects`: `wh_audit_evidence_insert`, `wh_audit_evidence_read`, `wh_finding_evidence_insert`
    (esta última limita a la ruta `hallazgos/%` del mismo bucket).
  - `ALTER ROLE service_role SET statement_timeout = '120s'` (`20261110130000_wms_service_role_timeout.sql`).
  - Las tareas `pg_cron` (a propósito).
- **Tareas pg_cron propias (7)**, todas internas (sin correo ni llamadas a internet):

  | Nombre | Horario | Qué hace |
  |---|---|---|
  | `inventario-recalculo` | `*/2 * * * *` | `public.inv_rebuild_if_dirty()` |
  | `apt-modelo-estadia` | cada minuto | `apt_models_ensure_current_core('estadia')` |
  | `apt-modelo-flujo` | cada minuto | `apt_models_ensure_current_core('flujo')` |
  | `apt-cache-turno` | cada minuto | `apt_read_cache_claim()` |
  | `apt-cache-lecturas` | cada minuto | `apt_read_cache_warm()` |
  | `wh-exceptions-expire` | `*/10 * * * *` | `wms_private.wh_exceptions_expire()` |
  | `wh-returns-sync` | `17 * * * *` | `wms_private.wh_returns_sync()` |

  Cuatro corren cada minuto con `statement_timeout` de 5 min: activarlas al final y medir CPU/RAM.
- **Edge functions**: ninguna (no hay `supabase/functions` ni `functions.invoke`).
- **Realtime**: el portal de almacén no lo usa (sin `.channel(` ni `postgres_changes`).
- **Storage**: un bucket propio, **`wh_audit_evidence`** (privado, 10 MB, jpeg/png/webp), para evidencias de auditoría
  de picking y hallazgos (`AuditWorkspace.tsx`, `FindingCard.tsx`, URL firmadas de 5 min). El código compartido nombra
  también `driver_evidence`, `evidence`, `signatures`, `dispatch_documents`, pero son pantallas del TMS, cerradas en
  modo WMS.
- **Usuarios**: cuentas WMS propias en `auth.users` de la base WMS (independientes del TMS; las contraseñas no se
  sincronizan). Correo `usuario@jrmsac.com.pe`.

---

## 3. Conexiones a otros sistemas

| Destino | Desde | Detalle | En local |
|---|---|---|---|
| **Base TMS** (`TMS_SUPABASE_URL`) | Servidor del WMS (`src/lib/server/tms-sync.ts`) | Cada 5 min (Vercel Cron `GET /api/wms/tms-cron`, más la ruta `POST /api/wms/sincronizar` desde el navegador): RPC al TMS `wms_feed_solicitudes` (trae solicitudes de despacho), `wms_report_packing_list` y `wms_report_request_status` (escriben en el TMS: packing lists, estado por solicitud y el **latido** `system_settings.wms_status_last_report`). Clave `TMS_INTEGRATION_KEY` validada por SHA-256 en `public.integration_keys` (TMS) y `public.wh_tms_sync_state` (WMS). | Apuntar **solo** al TMS local, con clave nueva. |
| **Base TMS** (admin central) | `src/lib/server/central-tms-admin.ts` | Valida al administrador contra el TMS; **origen fijo** `https://eojfsbogysifxrlrnjvx.supabase.co`. | No funciona sin parche. |
| **Base WMS** (admin central) | `src/lib/server/wms-admin.ts` | Cliente de servicio solo si `NEXT_PUBLIC_SUPABASE_URL` es **exactamente** `https://glecgvomkaqmkfkhtxhi.supabase.co`. | No funciona sin parche. |
| Enlace de primer acceso | `src/lib/server/provision-tms-user.ts` | Fijo `https://wms.jrmlogistica.app/login/restablecer`. | Parche (tomar `NEXT_PUBLIC_WMS_ORIGIN`). |
| **TMS → WMS** | `master`/`onprem/base`: `src/app/api/admin/wms/route.ts` | Reenvía la sesión del administrador TMS a **`https://wms.jrmlogistica.app/api/admin/wms`** (fijo). | En `onprem/base` mandaría un token local a producción: cambiar a `NEXT_PUBLIC_WMS_ORIGIN`. |
| TMS → base WMS (banner) | `onprem/base`: `TmsUpdateBanner.tsx` | RPC pública `wh_public_update_status` con `NEXT_PUBLIC_WMS_SUPABASE_URL` / `_ANON_KEY`. | Variables nuevas en el `.env.local` del TMS. |
| **ERP FLEXLINE** | Robot de PC, no la app | `scripts/wms-auto` («JRM WMS ingresos para etiquetas»): lee FLEXLINE por SQL (`flexline.xml` + `erp-sql.mjs`, cuenta de solo lectura del robot ERP) o por Excel `C:\WMS\entrada.xlsx` (Power Query `despacho.usp_Rpt_EntradasBodegaListado`), luego Edge sin ventana importa en `/almacen/apt/etiquetado` y habla con la base WMS (`wh_receipt_robot_*`). El stock ERP del WMS llega por la carga del robot ERP vía `/api/wms/erp-aplicar`. | Ver riesgos: el instalador escribe en `%LOCALAPPDATA%\JRM-TMS` y en una tarea `JRM*`. |
| Internet | Navegador | Login: imagen de fondo de `www.transparenttextures.com` (cosmética). El portal de almacén no usa mapas, fuentes de Google ni IA. | Opcional cambiar a archivo local. |
| Cámara (lector de códigos) | `ScanInput.tsx`, `TaskWorkspace.tsx` (`barcode-detector`, `@zxing`) | `getUserMedia` exige HTTPS fuera de `localhost`. | Con `http://` el escaneo por cámara no funciona; lectores USB/teclado sí. Requiere el HTTPS interno (2.h). |

En la base del TMS (ya en `master`, por tanto en la copia local del TMS) viven `integration_keys`,
`wms_feed_solicitudes`, `wms_report_packing_list`, `wms_report_request_status` y la regla
**«salida liberada por WMS»** (`20261231180000_salida_liberada_por_wms.sql`): si no llega el latido del WMS en
15 min, el TMS **bloquea la salida** de los despachos del APT (Planta Chilca) con «Sin respuesta del WMS». En el TMS
local esto pasará siempre mientras no corra la sincronización con un WMS local.

---

## 4. Qué hay que adaptar para correrlo en local

### Solo con variables / configuración (sin tocar código)

- `.env.local` del WMS con la tabla del punto 1; `.env` del stack Supabase WMS con puertos y URL propios; un archivo
  de override de Docker Compose fuera del repositorio (nombres de contenedor y puertos).
- Tarea de Windows que llame `GET http://127.0.0.1:3001/api/wms/tms-cron` cada 5 min con
  `Authorization: Bearer <CRON_SECRET>` (reemplaza al Vercel Cron).
- Clave de integración nueva: actualizar el hash en las dos bases **locales** (paso 8).
- Sesiones: `@supabase/ssr` guarda la sesión en la cookie `sb-<primer trozo del host de Supabase>-auth-token`, y las
  cookies no distinguen puertos. Si TMS y WMS usan el mismo host (p. ej. `10.30.100.13`), ambas cookies se llaman
  `sb-10-auth-token` y **una sesión pisa a la otra**. Solución sin código: dar al WMS otro nombre de host (p. ej. el
  nombre de la PC `chi-des-004` o un alias DNS `wms-jrm`) tanto para la app (`:3001`) como para Supabase (`:8100`), y
  dejar el TMS con la IP. Alternativa con código: `cookieOptions.name` propio en `src/lib/supabase/*`.

### Requieren código → rama **`onprem/wms`** (creada desde `feature/warehouse-wms-portal`, nunca mergeada)

| # | Archivo | Problema | Cambio mínimo propuesto |
|---|---|---|---|
| 1 | `src/lib/deployment-isolation.mjs` (usada por `next.config.ts` y `src/proxy.ts`) | Rechaza toda URL que no sea `https://glecgvomkaqmkfkhtxhi.supabase.co`: **la compilación falla**. | Aceptar además un origen explícito de variable (p. ej. `ONPREM_WMS_SUPABASE_ORIGIN`) cuando `VERCEL_ENV` no está definida. Mantener `wmsRouteAllowed` tal cual. |
| 2 | `src/lib/login-system.ts` | `loginSystemForDatabase` devuelve `null` para URL `http://` o de otro host → en el login `localLogin` es falso y al pulsar Ingresar sale «No se pudo identificar el sistema». `remoteLoginUrl` solo acepta orígenes `https`. **Sin esto no se puede iniciar sesión.** | Derivar el sistema de `NEXT_PUBLIC_DEPLOYMENT_SYSTEM` (`wms`→`almacen`, `tms`→`tms`) antes de mirar el host; admitir `http` para los orígenes configurados en local. |
| 3 | `src/lib/server/wms-admin.ts`, `src/lib/server/central-tms-admin.ts` | Orígenes fijos de la nube. | Comparar con `NEXT_PUBLIC_SUPABASE_URL` / `TMS_SUPABASE_URL` configurados (o desactivar la administración central en local y administrar cuentas WMS desde Studio). |
| 4 | `src/lib/server/provision-tms-user.ts` | Enlace fijo a `wms.jrmlogistica.app`. | Usar `NEXT_PUBLIC_WMS_ORIGIN`. |
| 5 | `vercel.json` | Solo desactiva `master`; un push de `onprem/wms` crearía vistas previas en Vercel. | Añadir `"onprem/*": false` en el **primer** commit (y quitar el cron). |
| 6 | Rastros de IA (punto 5) | Botón «Analizar con IA» en `/almacen/apt/clasico`, etc. | Quitarlos como en `onprem/base` (commit `ea1ff35a`). |
| 7 | `scripts/wms-auto/cargar-entrada.mjs`, `ejecutar.ps1` (solo para la fase 2.f) | Lista blanca de hosts de la nube; instala en `%LOCALAPPDATA%\JRM-TMS\wms-auto` con tarea `JRM WMS ingresos para etiquetas`. | Copia propia `OnPrem*` en `C:\JRM-OnPrem\robots`, host local permitido. **No ejecutar el instalador original.** |
| 8 | Estilo Redwood | La rama trae la paleta azul anterior (`#002855`). | Fase 3, después. |

**Hallazgo colateral para `onprem/base` (TMS):** `onprem/base` tiene el mismo `src/lib/login-system.ts`. Con
`NEXT_PUBLIC_SUPABASE_URL=http://10.30.100.13:8000`, `loginSystemForDatabase` devuelve `null` y el login del TMS
local debería fallar igual («No se pudo identificar el sistema»). Las pruebas anteriores usaron una cookie inyectada,
así que no lo detectaron. Revisarlo en 2.b3 antes de las pruebas con usuarios reales. También en `onprem/base`:
`src/app/api/admin/wms/route.ts` reenvía tokens a `https://wms.jrmlogistica.app`.

**Conclusión:** solo con variables de entorno **no** se puede correr el WMS en modo `wms` contra un Supabase local:
la compilación se bloquea (1) y el login falla (2). Hace falta la rama `onprem/wms` con los parches 1, 2 y 5 como
mínimo. Hay un atajo de prueba sin código (`NEXT_PUBLIC_DEPLOYMENT_SYSTEM` vacío, como hace
`scripts/test-wms-dispatch-browser.cjs`), pero tampoco sirve: el login sigue fallando por (2), se abren las pantallas
del TMS sobre la base WMS y la carga ERP usa la ruta del TMS.

---

## 5. Rastros de IA en la rama (solo informe)

Presentes en `feature/warehouse-wms-portal` (lo mismo que ya se quitó en `onprem/base`):

- `src/components/JrmAiAssistant.tsx`, montado en `src/app/app/(app)/layout.tsx` y `src/components/layout/app-layout.tsx`.
- `src/components/ai/useDriverNudges.ts`, `src/components/ai/AiRichText.tsx`, `src/components/LegacyAiKeyCleanup.tsx`
  (montado en `src/app/layout.tsx`, también en modo WMS; solo borra claves viejas de `localStorage`).
- Rutas `src/app/api/jrm-ai/route.ts`, `.../action/route.ts`, `.../transcribe/route.ts`; `src/app/api/extract-invoice`.
- `src/lib/ai/` (`actions`, `apt-analysis`, `audit`, `auth`, `knowledge`, `tools`).
- `src/app/(dashboard)/mantenimiento/copiloto/page.tsx`.
- `next.config.ts`: `outputFileTracingIncludes` de `/api/jrm-ai` y su comentario «JRM IA lee la documentación…».
- `.env.example`: `OPENAI_API_KEY`, `OPENAI_AI_MODEL`, `AI_PROVIDER`, `OPENAI_OCR_MODEL`; el código lee también `GEMINI_*`.
- Docs y pruebas: `docs/jrm-ia.md`, `docs/configurar-openai-vercel.md`, `scripts/check-ai-config.cjs`,
  `scripts/test-jrm-ai-*.cjs`, `scripts/test-apt-ai.cjs`; dependencia `@google/generative-ai`.
- **Visible dentro del portal de almacén**: botón **«Analizar con IA»** (ícono de robot) en
  `src/app/almacen/apt/clasico/page.tsx` (línea 42), que dispara el evento `jrm:open-ai`. En modo WMS no hay asistente
  que lo escuche y `/api/jrm-ai` está cerrada: es un **botón muerto**. Lo demás no se ve en modo WMS porque el proxy
  lleva todo a `/almacen`.

---

## 6. Plan paso a paso del segundo stack

Convenciones: carpeta `C:\JRM-OnPrem\supabase-wms` (Supabase) y `C:\JRM-OnPrem\wms-app` (código), proyecto Docker
Compose **`jrm-wms`** (el TMS es `jrm-tms`), tareas **`OnPrem WMS *`** (nunca `JRM*`). Antes y después de cada paso:
foto de las tareas `JRM*` (regla 4 de `contexto.md`), sin robots en Running y reinicios solo entre :10 y :50.

### Puertos

| Servicio | TMS (actual) | WMS (nuevo) | Exposición |
|---|---|---|---|
| App Next.js | 3000 | **3001** | red interna (firewall) |
| Gateway Supabase (API + Studio) | 8000 | **8100** | red interna (Studio con usuario y clave) |
| HTTPS futuro (2.h) | 8443 | **8543** (reservado; la compose actual con Envoy no publica HTTPS) | red interna |
| Postgres modo sesión (Supavisor) | 5432 | **5433** | solo `127.0.0.1` |
| Postgres modo transacción (Supavisor) | 6543 | **6544** | solo `127.0.0.1` |

### Pasos

1. **RAM primero.** Hoy quedan ~2,2 GB libres con WSL limitado a 6 GB y el TMS ya usa ~5,2 GB. Un segundo Supabase
   suma 1,5–3 GB y `next build` pide 2–4 GB. Opciones: subir `memory=` en `.wslconfig` (requiere reinicio de WSL en
   ventana permitida), y/o levantar el stack WMS sin `functions` ni `realtime` (el WMS no los usa) y sin `imgproxy`.
   Compilar la app WMS cuando no corra ningún robot (o en otra PC con las mismas variables y copiar el resultado).
2. **Archivos de Supabase limpios.** **No copiar** `C:\JRM-OnPrem\supabase`: `volumes/db/data` y `volumes/storage`
   son los datos del TMS (montajes de carpeta). Volver a bajar la carpeta `docker` de `supabase/supabase` en el mismo
   commit (`fbf84aa1242d2b1bcedb519f8cc63838d5b3ad09`, en `C:\JRM-OnPrem\supabase-commit.txt`) a
   `C:\JRM-OnPrem\supabase-wms`, o copiar excluyendo `volumes\db\data` y `volumes\storage`.
3. **`.env` del stack WMS.** `copy .env.example .env`, luego `node onprem\generar-claves.mjs <.env> http://<host-wms>`
   (claves y JWT **propios**, distintos del TMS). Ese script fija `:3000`/`:8000`, así que corregir después:
   `SITE_URL=http://<host-wms>:3001`, `ADDITIONAL_REDIRECT_URLS=http://<host-wms>:3001/**`,
   `API_EXTERNAL_URL=http://<host-wms>:8100`, `SUPABASE_PUBLIC_URL=http://<host-wms>:8100`, `API_GW_HTTP_PORT=8100`,
   `KONG_HTTP_PORT=8100`, `KONG_HTTPS_PORT=8543`, `POOLER_TENANT_ID=jrm-wms`. **Dejar `POSTGRES_PORT=5432`**: es
   también el puerto interno de Postgres en la red del proyecto; los puertos del host se cambian en el override.
   Mejor: añadir a `generar-claves.mjs` (en `onprem/base`) parámetros de puerto de app y de gateway.
4. **Override de Compose** `C:\JRM-OnPrem\supabase-wms\docker-compose.onprem-wms.yml`: los `container_name` de la
   compose oficial son fijos (`supabase-db`, `supabase-envoy`, `supabase-auth`, `supabase-rest`,
   `realtime-dev.supabase-realtime`, `supabase-storage`, `supabase-imgproxy`, `supabase-meta`,
   `supabase-edge-functions`, `supabase-studio`, `supabase-pooler`) y **chocan con el TMS aunque cambie el `-p`**.
   ```yaml
   services:
     studio:    { container_name: jrm-wms-studio }
     api-gw:    { container_name: jrm-wms-envoy }
     auth:      { container_name: jrm-wms-auth }
     rest:      { container_name: jrm-wms-rest }
     realtime:  { container_name: jrm-wms-realtime }
     storage:   { container_name: jrm-wms-storage }
     imgproxy:  { container_name: jrm-wms-imgproxy }
     meta:      { container_name: jrm-wms-meta }
     functions: { container_name: jrm-wms-edge-functions }
     db:        { container_name: jrm-wms-db }
     supavisor:
       container_name: jrm-wms-pooler
       ports: !override
         - "127.0.0.1:5433:5432"
         - "127.0.0.1:6544:6543"
   ```
   Envoy encamina por nombre de servicio (`auth`, `rest`, `realtime`…) y el tenant de Realtime va en la cabecera Host,
   así que renombrar los contenedores no rompe nada. Docker Compose v5.8.1 admite `!override`. Las redes y los
   volúmenes con nombre (`db-config`, `deno-cache`) quedan con el prefijo `jrm-wms_`.
5. **Levantar**: `docker compose -p jrm-wms -f docker-compose.yml -f docker-compose.onprem-wms.yml up -d`
   (opcional: listar solo `db auth rest storage meta studio api-gw supavisor`). Comprobar que `jrm-tms` sigue igual
   (`docker compose -p jrm-tms ps`) y que `http://<host-wms>:8100` responde.
6. **Copiar la base WMS** (solo lectura, `default_transaction_read_only=on`) con `onprem\copiar-produccion.ps1
   -Contenedor jrm-wms-db` y la cadena de sesión de `glecgvomkaqmkfkhtxhi` (la da el usuario). El script actual solo
   copia `public`, `auth.users`, `auth.identities` y `storage.buckets`; para el WMS hay que **ampliarlo** (en
   `onprem/base`, p. ej. un parámetro `-Sistema wms`) para copiar también el esquema **`wms_private`**, las
   **políticas de `storage.objects`** del bucket `wh_audit_evidence`, y aplicar `ALTER ROLE service_role SET
   statement_timeout='120s'`. No copia `pg_cron` (correcto). Copiar TMS y WMS lo más juntos posible en el tiempo:
   el WMS guarda ids de solicitudes del TMS.
7. **Verificar** (como 2.b3): conteo de tablas y filas de `public` y `wms_private`, usuarios, funciones `wh_*`,
   `inv_*`, `apt_*`, errores del restore.
8. **Clave de integración solo local.** Generar `TMS_INTEGRATION_KEY` nueva (48+ caracteres) y, **solo en las bases
   locales**: en `jrm-tms` `UPDATE public.integration_keys SET key_hash = encode(sha256(convert_to('<clave>','UTF8')),'hex')
   WHERE name='wms';` y en `jrm-wms` `UPDATE public.wh_tms_sync_state SET key_hash = <mismo hash> WHERE id = 1;`.
   Así, aunque una variable apuntara por error a la nube, producción rechazaría la clave.
9. **Código.** En un clon aparte (`C:\JRM-OnPrem\wms-app`, `git clone --branch feature/warehouse-wms-portal
   --single-branch`), crear la rama `onprem/wms` y aplicar los parches 1, 2, 5 (mínimo) y 3, 4, 6 del punto 4. Primer
   commit: `vercel.json` con `"onprem/*": false`. Nunca abrir PR hacia `master` ni hacia `feature/warehouse-wms-portal`.
10. **`.env.local` del WMS** (sin BOM, como hace `instalar.ps1`):
    ```
    NEXT_PUBLIC_DEPLOYMENT_SYSTEM=wms
    JRM_APP=wms-production
    NEXT_PUBLIC_SUPABASE_URL=http://<host-wms>:8100
    NEXT_PUBLIC_SUPABASE_ANON_KEY=<ANON_KEY del stack WMS>
    SUPABASE_SERVICE_ROLE_KEY=<SERVICE_ROLE_KEY del stack WMS>
    ONPREM_WMS_SUPABASE_ORIGIN=http://<host-wms>:8100   # la lee el parche 1
    NEXT_PUBLIC_TMS_ORIGIN=http://10.30.100.13:3000
    NEXT_PUBLIC_WMS_ORIGIN=http://<host-wms>:3001
    TMS_SUPABASE_URL=http://10.30.100.13:8000
    TMS_SUPABASE_ANON_KEY=<ANON_KEY del stack TMS local>
    TMS_INTEGRATION_KEY=<clave del paso 8>
    CRON_SECRET=<aleatorio 32+>
    APP_BUILD_ID=onprem-wms
    TZ=America/Lima
    ```
11. **Compilar y arrancar**: `npm ci`, `npm run typecheck`, `npm run build`, y la tarea **`OnPrem WMS App`**
    (`npm start -- -p 3001 -H 0.0.0.0`, al iniciar, reinicio cada minuto si cae, log en `C:\JRM-OnPrem\wms-app.log`).
12. **Sincronización**: tarea **`OnPrem WMS sincronizar TMS`** cada 5 min:
    `curl -s -H "Authorization: Bearer <CRON_SECRET>" http://127.0.0.1:3001/api/wms/tms-cron`. Primero a mano y
    revisar que el TMS local deje de mostrar «Sin respuesta del WMS».
13. **TMS local** (`onprem/base`): añadir `NEXT_PUBLIC_WMS_ORIGIN=http://<host-wms>:3001`,
    `NEXT_PUBLIC_WMS_SUPABASE_URL=http://<host-wms>:8100`, `NEXT_PUBLIC_WMS_SUPABASE_ANON_KEY=<ANON_KEY WMS>`, cambiar
    `src/app/api/admin/wms/route.ts` para que use `NEXT_PUBLIC_WMS_ORIGIN` en vez de `https://wms.jrmlogistica.app`,
    y recompilar.
14. **Firewall**: reglas `OnPrem WMS App 3001` y `OnPrem WMS Supabase 8100` solo para la subred interna; 5433/6544
    solo en `127.0.0.1` (ya en el override).
15. **Storage**: bajar el bucket `wh_audit_evidence` (solo lectura) y subirlo al stack WMS (junto con la tarea 2.c).
16. **pg_cron** (con 2.d): activar una por una las 7 tareas del punto 2 en `jrm-wms-db`, midiendo CPU y RAM.
17. **Respaldo**: añadir la base `jrm-wms-db` a `respaldo-diario.ps1`.
18. **Robot de ingresos WMS** (fase 2.f, más adelante): copia propia `OnPrem*`, desactivada, en `C:\JRM-OnPrem`.
    No usar `scripts\wms-auto\ejecutar.ps1 -Instalar` tal cual.

---

## 7. Riesgos

- **Escritura en producción por configuración errónea**: si `TMS_SUPABASE_URL` apuntara a la nube con la clave real,
  el WMS local escribiría packing lists y estados en el TMS de producción. Mitigación: clave nueva solo local (paso 8)
  y no usar nunca la clave de Vercel.
- **Robot WMS de producción**: `scripts/wms-auto/ejecutar.ps1 -Instalar` escribe en `%LOCALAPPDATA%\JRM-TMS\wms-auto`
  y registra la tarea `JRM WMS ingresos para etiquetas`: sobrescribiría el robot real si está en CHI-DES-004.
- **Choque de contenedores**: los `container_name` fijos impiden levantar el segundo stack sin el override; copiar la
  carpeta del TMS arrastraría su base.
- **Memoria**: dos Supabase, dos apps Node y los robots en 15,6 GB; riesgo de afectar la carga ERP horaria.
- **Sesiones cruzadas** TMS/WMS si comparten host (cookie `sb-10-auth-token`).
- **Login local roto** por `login-system.ts`, en el WMS y probablemente también en el TMS de `onprem/base`.
- **Bloqueo de salidas** en el TMS local («Sin respuesta del WMS») mientras no corra la sincronización local.
- **Cámara sin HTTPS**: el escaneo por cámara del almacén no funciona con `http://`.
- **Rama desfasada**: el WMS va 145 commits detrás de `master`; unir ambos en una sola app local es trabajo aparte.
- **Vistas previas de Vercel** si se publica `onprem/wms` sin `"onprem/*": false` en `vercel.json`.
- **Datos personales** en la copia (trabajadores, clientes): mismas medidas que el TMS (BitLocker, acceso restringido).
