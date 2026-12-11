# Túnel y dominio (fase 4): conductores, seguimiento y terceros desde internet

**Estado: preparado y probado sin publicar.** Activarlo es decisión del usuario.

## Dominio

**`jrmlogistica.com`** (desde el 10-dic-2026): comprado en Cloudflare Registrar en la cuenta del usuario, a precio de
costo (US$11.17 al año, renovación automática). El DNS está en la misma cuenta: no depende de Vercel ni de otro
proveedor. Sin registros todavía; `tunel.ps1 -Crear` agrega `tms.` y `api-tms.`.

`jrmlogistica.app` (el dominio antiguo, registrado en Vercel) sigue sirviendo a la nube (`www.` y `wms.`) hasta el
corte, con su DNS también en Cloudflare. Después se puede dejar vencer (6-nov-2027) o redirigir al `.com` para que no
se rompan enlaces de seguimiento antiguos. Los robots locales lo tratan como producción y lo rechazan.
## Qué se publica (y qué no)

| Nombre | Para | Destino | Pasa | Todo lo demás |
|---|---|---|---|---|
| `tms.jrmlogistica.com` | conductores, clientes, terceros | app del TMS (`10.30.100.13:3000`) | `/app/*` (conductor), `/tracking/*` (clientes y terceros), `/api/{app-version, entregas, extract-invoice, register-driver, tracking, tercero, flota}`, `/_next/*` y estáticos | 404 (panel y login de oficina, otras API) |
| `oficina.jrmlogistica.com` | personal de oficina fuera de la oficina | app del TMS (`10.30.100.13:3000`) | todo el panel, **solo tras Cloudflare Access** (código por correo a los autorizados) | sin token de Access, cloudflared lo rechaza |
| `api-tms.jrmlogistica.com` | la app (conductor y oficina) | Supabase del TMS (`127.0.0.1:8000`) | `/auth/v1`, `/rest/v1`, `/storage/v1`, `/realtime/v1` | 404 (Studio, `/pg`, funciones) |

El WMS, Studio y Postgres no salen nunca. Las reglas están en `config.yml.plantilla` y `tunel.ps1 -Validar` prueba
26 casos con el propio cloudflared, sin publicar, y comprueba que `oficina.` exija Access (10-dic-2026: 26/26 OK).

**Doble cerrojo en `oficina.`:** Cloudflare Access pide el código antes de mostrar el login, y además cloudflared
(`originRequest.access.required`) solo deja pasar peticiones con el token firmado de esa aplicación de Access. Si la
aplicación de Access se borra o se configura mal, el panel queda **cerrado**, no abierto. `tunel.ps1 -Activar` se niega
a publicar si Access no está configurado.

**Enlaces para clientes:** los de seguimiento, entregas para terceros e indicadores salen siempre con
`https://tms.jrmlogistica.com` (`NEXT_PUBLIC_URL_PUBLICA`, `src/lib/url-publica.ts`), aunque se creen desde la IP o
desde `oficina.`; así nunca le piden a un cliente el código de Access.

## Oficina

- **Dentro de la oficina:** las PC usan `tms.` u `oficina.` **directo al servidor** (Caddy, raíz interna «JRM OnPrem
  Raiz»), con el panel completo, sin Access y sin depender de internet. `tunel\hosts-oficina.ps1` (administrador) en el
  servidor y en cada PC apunta `tms.`, `api-tms.` y `oficina.` a `10.30.100.13`.
- **No** hacerlo en el DNS del router: los celulares del wifi de la oficina también lo usarían y no confían en la raíz
  interna (la APK fallaría dentro de la oficina). Si se quiere por DNS, que sea solo para las PC.
- **Fuera de la oficina:** `https://oficina.jrmlogistica.com`. Cloudflare pide el correo, envía un código y, si el
  correo está autorizado, aparece el login normal. La sesión de Access dura lo que se configure (sugerido: 24 h).

## Configurar Cloudflare Access (una vez, en el panel de Cloudflare)

> **Hecho el 10-dic-2026:** equipo `jrmlogistica` (`jrmlogistica.cloudflareaccess.com`, plan Free), ingreso solo con
> One-time PIN, aplicación «Panel JRM oficina» (`oficina.jrmlogistica.com`, 24 h) con política Allow «Personal de
> oficina» = *Emails ending in* `@jrmsac.com.pe`. Equipo y AUD guardados en `/srv/onprem-tunel/access.txt`.

1. **Zero Trust** (menú izquierdo) → elegir un **nombre de equipo** (por ejemplo `jrm`) y el **plan Free** (hasta 50
   usuarios, US$0; Cloudflare puede pedir una tarjeta aunque no cobre).
2. **Settings → Authentication → Login methods:** dejar **One-time PIN** (código al correo).
3. **Access → Applications → Add an application → Self-hosted:**
   - Nombre «Panel JRM oficina», dominio `oficina.jrmlogistica.com`, duración de sesión 24 h.
   - Política **Allow** «Personal de oficina»: *Emails* con la lista de correos autorizados (o *Emails ending in* con
     el dominio de la empresa, si todos tienen correo propio).
4. Copiar el **Application Audience (AUD) Tag** de la aplicación y correr en el servidor:
   `tunel.ps1 -ConfigurarAccess -Equipo jrmlogistica -AudOficina <AUD>`.
5. Para dar o quitar acceso a una persona: editar la política (paso 3). No hace falta tocar el servidor.

## Orden para activarlo

> **Activado el 10-dic-2026** (túnel `onprem-jrm`, id `3a75770e-1907-44aa-808f-026d98bab9d8`).
> Si `tunel.ps1 -Crear` corta con «context deadline exceeded» (cloudflared espera ~3 min la autorización): autoriza
> igual en el navegador y baja el certificado desde el enlace de callback, dentro de la distro:
> `curl -o /srv/onprem-tunel/cert.pem "https://login.cloudflareaccess.org/<clave del enlace>"` (chmod 600).

1. `tunel.ps1 -Crear` (usuario): autoriza en el navegador la cuenta de Cloudflare, crea el túnel `onprem-jrm` y los
   nombres `tms.`, `api-tms.` y `oficina.`. Todavía no publica.
2. Cloudflare Access (sección anterior) y `tunel.ps1 -ConfigurarAccess`.
3. `tunel\hosts-oficina.ps1` en el servidor (administrador).
4. `cambiar-a-dominio.ps1`: Caddy por nombre, Supabase y app del TMS con las direcciones nuevas, enlace público fijo,
   URLs de Storage guardadas, compilación. Luego `admin-https.ps1` (administrador) para reiniciar las apps.
   Reversible con `-Revertir`.
5. `tunel.ps1 -Activar` (usuario, escribe PUBLICAR). `tunel.ps1 -Detener` lo corta al instante.
6. APK: empujar una etiqueta `onprem-apk-<versión>-<código>` en `onprem/base` (por ejemplo `onprem-apk-2.0.0-100`; el
   código debe superar al del último APK publicado). `.github/workflows/android-onprem.yml` la compila con la misma
   firma y `https://tms.jrmlogistica.com`, **sin publicarla**. Repartirla mientras la nube siga viva (el aviso de
   actualización de la APK actual lee `app_versions` en la nube) o instalar a mano.
7. Piloto con 1–2 conductores y una persona de oficina desde afuera; luego el día de corte (copia final con robots en
   pausa, robots a la base local).

## Riesgos

- Un solo servidor: si CHI-DES-004 o su internet caen, los conductores y el personal remoto pierden el sistema (UPS y
  segundo enlace).
- `/rest/v1` público es lo mismo que hoy en la nube: la protección es RLS. Revisar políticas antes de activar.
- La cuenta de Cloudflare controla el dominio y Access: verificación en dos pasos obligatoria.
- Quien deja la empresa: quitarlo de la política de Access el mismo día (y desactivar su usuario del sistema).