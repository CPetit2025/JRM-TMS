# Inventario de recursos de internet (rama onprem/base)

Revisión de solo lectura de `src/`, `public/`, `next.config.ts`, `capacitor.config.ts`, `package.json`, CSS, `android/app/src` y `supabase/`. **Supabase queda fuera** porque pasa a ser local.
Fecha: 2026-12-07.

Leyenda de propuesta: **Local** = pasar a archivo local, **Ocultar** = ocultar o desactivar sin internet, **Salida** = mantener con salida a internet, **Propio** = servidor propio en la red de la empresa.

## 1. Recursos que se piden en tiempo de ejecución

| # | Recurso / dominio | Archivo:línea | Para qué se usa | Qué pasa sin internet | Propuesta | Esfuerzo |
|---|---|---|---|---|---|---|
| 1 | `{s}.tile.openstreetmap.org` (teselas del mapa) | `src/components/map/MapComponent.tsx:145`, `src/components/map/GeofenceMap.tsx:63`, `src/components/map/PolygonDrawerMap.tsx:62`, `src/components/despacho/detalle/RouteTrackMap.tsx:13` | Fondo de los mapas: Monitoreo (`/monitoreo`), Configuración > Ubicaciones (geocercas y dibujo de polígonos) y recorrido del despacho | Los mapas quedan en gris: marcadores, polígonos y recorridos se dibujan, pero sin calles. La app no se cae | **Propio**: servidor de teselas local (p. ej. tileserver-gl, o un archivo PMTiles del extracto Perú/Lima de Geofabrik) y poner la URL en una variable `NEXT_PUBLIC_TILE_URL`. No descargar teselas en masa de tile.openstreetmap.org: su política de uso lo prohíbe. Mientras tanto: **Salida** | Alto |
| 2 | `router.project-osrm.org` (OSRM) | `src/lib/routing.ts:70` (lo usa `src/components/despacho/programar-ruta/useRouteBuilder.ts:635`) | Calcular km, minutos y trazo sugerido al programar una ruta de despacho | `calculateRouteEstimate` devuelve `null`: no hay estimado de km/tiempo ni trazo sugerido. El resto de la programación funciona | **Propio**: contenedor `osrm-backend` con `peru-latest.osm.pbf` (Geofabrik), URL configurable por variable. Alternativa: **Ocultar** el estimado sin internet | Medio |
| 3 | `nominatim.openstreetmap.org` (geocodificación) | `src/lib/routing.ts:32` | Convertir la dirección de recojo/entrega en coordenadas antes de llamar a OSRM | Sin coordenadas no hay estimado (mismo efecto que #2). Tiene una espera fija de 1,5 s entre llamadas | **Propio** (Nominatim o Photon con el extracto de Perú, pesado) o mejor: usar primero las coordenadas guardadas de clientes/puntos de entrega/geocercas y llamar a Nominatim solo si no existen. Mientras tanto: **Salida** | Medio (coordenadas propias) / Alto (servidor Nominatim) |
| 4 | `cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/*` (iconos del marcador) | `src/components/map/MapComponent.tsx:11-13`, `src/components/map/GeofenceMap.tsx:10-12`, `src/components/map/PolygonDrawerMap.tsx:11-13` | Icono por defecto del marcador de Leaflet y su sombra | Marcadores por defecto aparecen como imagen rota (los marcadores SVG/divIcon propios sí se ven) | **Local**: ver sección 2 | Bajo |
| 5 | `assets.mixkit.co/.../2869-preview.mp3` (sonido) | `src/app/(dashboard)/despacho/page.tsx:143` y `:183` | Sonido de alerta cuando un despacho pasa a "espera autorización de retorno" | No suena la alerta (el `catch` evita el error; el aviso en pantalla sí sale) | **Local**: ver sección 2 | Bajo |
| 6 | `www.transparenttextures.com/patterns/cubes.png` | `src/app/login/page.tsx:158` | Textura decorativa de fondo en la pantalla de login (opacidad 20 %) | El fondo se ve liso; solo cosmético | **Local** (sección 2) o quitar la textura | Bajo |
| 7 | `api.apis.net.pe/v1/ruc` (consulta SUNAT) | `src/app/api/sunat/route.ts:17` | Autocompletar razón social/dirección por RUC en clientes, OT y solicitudes | La API responde 500 "Error interno... SUNAT" tras 8 s; el usuario debe llenar los datos a mano | **Salida** (servicio externo sin alternativa local). Opcional: buscar primero en la tabla local de clientes/proveedores y mostrar "sin internet, ingrese manualmente" | Bajo (mensaje) |
| 8 | Google Gemini (`generativelanguage.googleapis.com`, vía `@google/generative-ai`) | `src/app/api/extract-invoice/route.ts:2`, `:24-48` | Lectura automática (OCR con IA) de comprobantes en gastos de caja, OT de mantenimiento, liquidaciones y app del conductor. **Nota:** usa Gemini, no OpenAI | Si no hay `GEMINI_API_KEY` responde 503 "no está configurada"; con clave y sin internet responde 500. El usuario debe digitar el comprobante | **Salida** si se quiere conservar; si no, **Ocultar**: no definir `GEMINI_API_KEY` en el servidor y ocultar el botón de lectura cuando la API devuelva 503 | Bajo |
| 9 | `wms.jrmlogistica.app/api/admin/wms` | `src/app/api/admin/wms/route.ts:16` | Administración de usuarios WMS desde el TMS (solo Administrador del Sistema). Envía el token de sesión del TMS | Responde 503 "No se pudo conectar con la administración WMS". Además, con Supabase local el token del TMS local no será válido en el WMS de producción | **Ocultar** en on-prem (o apuntar a un WMS local si algún día existe). Origen fijo en el código: hay que cambiarlo o desactivarlo | Bajo |
| 10 | `NEXT_PUBLIC_WMS_SUPABASE_URL` + `/rest/v1/rpc/wh_public_update_status` | `src/components/TmsUpdateBanner.tsx:8`, `:21` | Banner de "última actualización" de ingresos WMS | Si las variables no están definidas no hace nada; si apuntan a la nube y no hay internet, el `catch` muestra solo el ERP | **Ocultar**: dejar sin definir `NEXT_PUBLIC_WMS_SUPABASE_URL` / `_ANON_KEY` en on-prem (`onprem/instalar.ps1` ya deja `NEXT_PUBLIC_WMS_ORIGIN` vacío) | Bajo |
| 11 | `jrm-tms.vercel.app` (origen remoto del login) | `src/lib/login-system.ts:8-9` y `:15`, usado en `src/app/login/page.tsx:20` y `:64-68` | Si `NEXT_PUBLIC_SUPABASE_URL` es uno de los proyectos en la nube, el login decide TMS/Almacén y puede redirigir al otro sitio (Vercel) | Con Supabase local `loginSystemForDatabase` devuelve `null`. Hay que confirmar que `localLogin` quede verdadero en on-prem; si no, el login mostraría "No se pudo identificar el sistema" o mandaría a Vercel | Revisar/forzar login local en on-prem (sin internet) | Bajo |
| 12 | `capacitor.config.ts` `server.url = https://jrm-tms.vercel.app` | `capacitor.config.ts:11-12` | El APK de conductores **carga toda la app en vivo desde Vercel** (producción en la nube), no desde el servidor local | La app del conductor no abre sin internet, y aunque haya internet habla con la nube, no con el servidor de la empresa | **Propio**: compilar un APK on-prem con `server.url` = dirección HTTPS del servidor de la empresa, publicada hacia internet (los conductores están en la calle con datos móviles: necesitan proxy inverso o túnel). `scripts/check-release-guards.cjs` y `scripts/build-apk.cjs` exigen ese campo | Alto |
| 13 | Rastreo GPS nativo exige `https://` | `android/app/src/main/java/com/jrm/tms/RouteTrackerPlugin.java:52`, `android/app/src/main/java/com/jrm/tms/TrackingConfig.java:53` | El servicio nativo de GPS envía puntos a `<supabaseUrl>/rest/v1/rpc/native_tracking_sync` | No es internet, pero si el Supabase local se publica por `http://` el GPS en segundo plano **no sincroniza** (descarta la URL). Tampoco hay `usesCleartextTraffic` en el manifiesto | **Propio**: publicar Supabase local con HTTPS y certificado válido para el teléfono | Medio |
| 14 | `installer_url` de `app_releases` (APK en Supabase Storage de la nube) | `src/app/api/app-version/route.ts:10`, `src/app/login/page.tsx:29`, `src/components/AppUpdateNotice.tsx:162`; se genera en `scripts/publish-apk.cjs:83` | Enlace de descarga del APK en el login y aviso de actualización | Los datos copiados de producción apuntarán a `*.supabase.co` de la nube: el enlace no descarga sin internet | **Local/Propio**: subir el APK al Storage local y actualizar `installer_url` de los registros on-prem | Bajo |
| 15 | Correo de restablecer contraseña (SMTP) | `src/app/login/page.tsx:53` (`resetPasswordForEmail`); `supabase/config.toml:218-238` | "Olvidé mi contraseña" envía un enlace por correo | Sin SMTP configurado/sin internet el correo no llega (el mensaje en pantalla es el mismo exista o no la cuenta) | **Salida** (SMTP de la empresa) u **Ocultar** el enlace y que el administrador restablezca | Bajo |

## 2. Enlaces que abre el usuario (no se cargan solos)

No rompen la app; solo abren una pestaña externa al hacer clic. Sin internet la pestaña no carga.

| Recurso / dominio | Archivo:línea | Para qué | Propuesta | Esfuerzo |
|---|---|---|---|---|
| `wa.me` (WhatsApp) | `src/components/despacho/Tercero.tsx:114`, `src/components/forms/UserFormModal.tsx:163`, `src/components/tracking/TrackingPortalManager.tsx:162` | Compartir enlaces/credenciales por WhatsApp | **Salida** (normal que necesite internet) | — |
| `https://jrm-tms.vercel.app/login` en texto | `src/components/forms/UserFormModal.tsx:160` | Mensaje de credenciales para usuario nuevo con la URL de Vercel **fija** | Cambiar a `window.location.origin` o `NEXT_PUBLIC_TMS_ORIGIN`; si no, se manda a los usuarios a la nube | Bajo |
| `mail.google.com`, `outlook.office.com` | `src/components/flota/LiquidacionAlquilerDoc.tsx:472-474`, `src/components/tracking/ProgramacionEnvio.tsx:72-74`, `src/lib/tracking-email.ts:27-30` | Redactar correo en Gmail/Outlook web | **Salida** (ofrecer también `mailto:` si no existe) | — |
| `www.google.com/maps` | `src/components/delivery/DeliveryReview.tsx:76` | Ver ubicación de un rechazo de entrega | **Salida**; opcional: abrir en el mapa interno | — |
| `www.openstreetmap.org` | `src/app/(dashboard)/despacho/puntos-entrega/page.tsx:60` | Ver coordenada de un punto de entrega | **Salida**; opcional: abrir en el mapa interno | — |

## 3. En tiempo de compilación (no en ejecución)

| Recurso | Archivo:línea | Nota |
|---|---|---|
| Google Fonts (Inter) vía `next/font/google` | `src/app/layout.tsx:2`, `:7` | Se descarga **al compilar** y luego se sirve desde el propio servidor (sin internet en ejecución). Si se compila en el servidor sin internet, el build falla o cae a fuente del sistema. Alternativa: `next/font/local` con los `.woff2` de Inter en `src/app/fonts/` (esfuerzo bajo). |
| `npm install` (registry.npmjs.org) | `package.json` | Solo instalación/compilación. |

Leaflet CSS se importa desde `node_modules` (`import 'leaflet/dist/leaflet.css'`): no usa CDN. No se encontraron `<script>` de terceros, analítica (Vercel Analytics, GA, Sentry, PostHog), gravatar/avatares, unpkg/jsdelivr, `@import url(...)` en CSS ni imágenes remotas con `next/image`. Las imágenes de `public/` (logos, iconos, PDF de manual, plantilla Excel) ya son locales. `supabase/migrations` no usa `pg_net`/`http` hacia afuera.

## 4. Archivos a pasar a local (esfuerzo bajo)

| Recurso | Origen | Destino en `public/` | Cambio en código |
|---|---|---|---|
| Iconos de marcador Leaflet | **No hace falta descargar**: copiar de `node_modules/leaflet/dist/images/marker-icon.png`, `marker-icon-2x.png`, `marker-shadow.png` (versión 1.9.4 instalada) | `public/leaflet/marker-icon.png`, `public/leaflet/marker-icon-2x.png`, `public/leaflet/marker-shadow.png` | En los 3 componentes de mapa: `iconUrl: '/leaflet/marker-icon.png'`, `iconRetinaUrl: '/leaflet/marker-icon-2x.png'`, `shadowUrl: '/leaflet/marker-shadow.png'` (o importarlos como módulos desde `leaflet/dist/images/...`) |
| Sonido de alerta de retorno | `https://assets.mixkit.co/active_storage/sfx/2869/2869-preview.mp3` (revisar licencia Mixkit; es libre de uso) | `public/sounds/alerta-retorno.mp3` | `new Audio('/sounds/alerta-retorno.mp3')` en `despacho/page.tsx:143` y `:183` (conviene una constante compartida) |
| Textura del login | `https://www.transparenttextures.com/patterns/cubes.png` | `public/textures/cubes.png` | `url("/textures/cubes.png")` en `login/page.tsx:158`, o simplemente quitar la textura |
| Fuente Inter (opcional, solo para compilar sin internet) | Archivos `.woff2` de Inter (rsms/inter o `@fontsource/inter`) | `src/app/fonts/Inter-Variable.woff2` (no va en `public/` si se usa `next/font/local`) | Cambiar a `next/font/local` en `layout.tsx` |

## 5. Prioridad sugerida

1. App de conductores (`capacitor.config.ts` → Vercel) + HTTPS para el GPS nativo (#12, #13): sin esto los conductores no usan el servidor local.
2. Teselas del mapa (#1): Monitoreo y geocercas se quedan sin calles.
3. OSRM + Nominatim (#2, #3): estimado de km/tiempo al programar rutas.
4. Pasar a local iconos, sonido y textura (#4, #5, #6): rápido y elimina errores visibles.
5. Desactivar/configurar integraciones con la nube (#8 Gemini, #9 y #10 WMS, #11 login remoto, #14 enlace APK, URL fija en `UserFormModal.tsx:160`).
