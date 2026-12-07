# JRM local (on-premise): arquitectura y plan por fases

Rama: `onprem/base`. **No se mergea a `master` ni a `feature/warehouse-wms-portal`.** A las bases de la nube solo se
accede en lectura para sacar copias de prueba. Producción (Vercel, Supabase en la nube, robots de CHI-DES-004) no cambia.

## Decisiones tomadas (7-dic-2026)

| Tema | Decisión |
|---|---|
| Estilo visual | Oracle Fusion / Redwood: cabecera oscura, fondo claro, tarjetas y tablas sobrias, todo en español |
| Servidor | Una PC servidor dedicada (por definir); esta PC solo prepara los scripts |
| Plataforma | Supabase autoalojado en Docker + app Next.js en el mismo servidor |
| Código | Rama nueva `onprem/base` en este repositorio |

## Arquitectura

```
 PC de oficina (navegador) ──► http://SERVIDOR:3000  App JRM (Next.js, tarea "OnPrem App" al iniciar Windows)
                                     │
                                     ▼
                               http://SERVIDOR:8000  Supabase en Docker (Kong → Auth, PostgREST, Storage, Realtime,
                                     │                Studio para administrar)
                                     ▼
                               PostgreSQL 15 + RLS + pg_cron (contenedor supabase-db)
                                     │
            respaldo diario 02:00 ──►  carpeta FUERA del servidor (NAS u otra PC), 30 días
 Robots ERP (FLEXLINE por SQL) ──► misma base local (fase 2: apuntar a SERVIDOR:8000 en vez de la nube)
 Fuera de la oficina (fase 4) ──► túnel cifrado ──► solo las rutas públicas (app de conductores, transportistas)
```

- **Mismo código, misma base**: la app ya habla con Supabase; localmente cambian solo las variables
  (`NEXT_PUBLIC_SUPABASE_URL=http://SERVIDOR:8000`). Las reglas de acceso (RLS) se copian tal cual.
- **Tareas programadas**: el sistema no usa crons de Vercel; las 19 tareas viven en la base con `pg_cron`
  (cierre de rutas, KPI, alertas, envío mensual de alquileres, etc.) y la imagen local trae `pg_cron`.
  En la copia de prueba **no se activan** para no enviar correos ni duplicar cálculos; se activan en la fase 2
  una por una. El único cron de GitHub (`vigilancia-robot-erp.yml`) pasa a ser una tarea de Windows.
- **Usuarios**: se copian `auth.users` e `auth.identities` con sus claves cifradas; cada persona entra con su
  usuario de siempre. Sin correo saliente, el alta de usuarios la hace el administrador (autoconfirmación activa).

## Lo que necesita internet o una publicación segura

| Función | Por qué | Plan |
|---|---|---|
| App de conductores (APK) | Carga la web en vivo desde `server.url` de Capacitor y envía GPS desde la calle | Fase 4: APK propio que apunte al túnel; el APK actual sigue con la nube |
| Portal de transportistas (`/tercero/[token]`) | Lo usan empresas externas | Fase 4: túnel solo para esas rutas |
| Seguimiento de clientes (`/tracking`) | Lo abren clientes desde fuera | Fase 4: igual que el anterior |
| Consulta SUNAT (`api.apis.net.pe`) | Servicio externo | Salida a internet del servidor (solo saliente) |
| Mapas y rutas (OpenStreetMap, OSRM, Nominatim) | Teselas y cálculo de rutas externos | Salida a internet; opcional: servidor de teselas propio |
| Correos (enlaces a Outlook/Gmail, envío mensual) | Servicio de correo | SMTP de la empresa en fase 2 |
| Lectura de comprobantes (`/api/extract-invoice`) | Usa OpenAI | Se quita o queda como opcional con internet |
| Cámara, GPS del navegador | El navegador los exige con HTTPS | Fase 4: HTTPS interno (certificado de la empresa) |

## Rastros de IA que se quitan (fase 3)

**Hecho (8-dic-2026):** asistente, avisos, rutas `/api/jrm-ai`, botones «Copiloto IA» / «Analizar con IA» /
«Preguntar a JRM IA», pestaña «Integraciones e IA», grupo de permisos «JRM IA» y textos «con IA ✨» de caja.
«Copiloto IA» de mantenimiento pasa a llamarse «Resumen de mantenimiento» (misma pantalla, datos reales).
Quedan a propósito `src/lib/ai/auth.ts` y `audit.ts` (límite y auditoría de la lectura de comprobantes) y
comentarios internos en el código, que el usuario no ve.

Inventario original:

- Asistente «JRM AI»: `src/components/JrmAiAssistant.tsx`, montado en `src/app/app/(app)/layout.tsx` y
  `src/components/layout/app-layout.tsx`; rutas `src/app/api/jrm-ai/*` y `src/lib/ai/*`.
- Avisos «nudges»: `src/components/ai/useDriverNudges.ts`, `src/components/ai/AiRichText.tsx`,
  `src/components/LegacyAiKeyCleanup.tsx` (en `src/app/layout.tsx`).
- Botones y textos: «Analizar con IA» (`apt/clasico`), «Preguntar a JRM IA» y «IA predictiva»
  (`mantenimiento/copiloto`), aviso en `configuracion`, comentarios en `torre-control`.
- `outputFileTracingIncludes` de `/api/jrm-ai` en `next.config.ts`; variables `OPENAI_*`, `GEMINI_*`, `AI_PROVIDER`.
- Revisión de textos con tono de generador automático, pantalla por pantalla, al rediseñar cada módulo.

## Plan por fases

Estado al día y bitácora: [contexto.md](contexto.md).

1. **Diseño y vista previa** — hecho: este documento, vista previa Redwood (Inicio y Despachos), scripts.
2. **Servidor local con copia de las bases** — en curso en CHI-DES-004 (10.30.100.13): Docker en la PC servidor, `onprem\instalar.ps1`,
   `onprem\copiar-produccion.ps1` (TMS), respaldo diario; luego WMS como segundo stack (puertos propios),
   archivos de Storage, tareas pg_cron una por una y los robots del ERP escribiendo en la base local.
3. **Interfaz nueva módulo por módulo** — en curso: hechos IA fuera, Inicio, Despachos, Torre de control y
   componentes compartidos; siguen Flota, Mantenimiento, Almacén APT, Caja, Comercial, Administración, app del
   conductor y login. Cada módulo se prueba contra la copia local antes de pasar al siguiente.
4. **Publicación segura**: túnel cifrado (p. ej. Cloudflare Tunnel o WireGuard) con solo las rutas públicas,
   HTTPS interno, APK de conductores apuntando al servidor.

## Riesgos y pendientes

- El historial de migraciones no reproduce producción; por eso la base local nace de una copia (`pg_dump`), no de
  `supabase/migrations`.
- La copia contiene datos personales (conductores, clientes): el servidor debe tener acceso restringido y disco
  cifrado (BitLocker).
- WMS vive en otra rama (`feature/warehouse-wms-portal`, 340 commits adelante de `master`); unir ambos sistemas en
  una sola app local es trabajo de la fase 3.
- Docker Desktop en empresas de más de 250 personas o con más de 10 M USD de ingresos requiere licencia de pago;
  alternativa sin licencia: servidor Ubuntu con Docker Engine.
