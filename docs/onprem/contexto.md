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
4. En CHI-DES-004: nada de reinicios ni instalaciones sin confirmación explícita del usuario y fuera del horario de la
   carga del ERP (corre a las horas en punto; un despliegue chocó con la de las 16:00).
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

## Bitácora

- 7-dic-2026: etapa 1 completa (diseño, plan, scripts, IA fuera, Redwood en Inicio, Despachos y Torre de control).
  Instrucciones para CHI-DES-004 entregadas al usuario.
