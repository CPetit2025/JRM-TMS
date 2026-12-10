# Túnel y dominio (fase 4): conductores, seguimiento y terceros desde internet

**Estado: preparado y probado sin publicar.** Activarlo es decisión del usuario.

## Dominio

`jrmlogistica.app`: registrado en Vercel (comprado el 6-nov-2026, vence el 6-nov-2027) y con el DNS en Cloudflare
(plan gratis) desde el 10-dic-2026. Nameservers: `clarissa.ns.cloudflare.com` y `houston.ns.cloudflare.com`.

- Registros actuales en Cloudflare, todos en «DNS only» y hacia Vercel: la raíz (A `216.150.1.1`), `www` y `wms`
  (CNAME `cname.vercel-dns.com`). El dominio no tiene correo.
- Vuelta atrás: Vercel → Domains → jrmlogistica.app → Nameservers → «Restore Original Nameservers».
- **Desde el 6-ene-2027:** transferir el registro de Vercel a Cloudflare Registrar (unos US$14). Hasta entonces el
  dominio depende de que la cuenta de Vercel siga activa.

## Qué se publica (y qué no)

| Nombre | Destino | Pasa | Todo lo demás |
|---|---|---|---|
| `tms.jrmlogistica.app` | app del TMS (`10.30.100.13:3000`) | `/app/*` (conductor), `/tracking/*` (clientes y terceros), `/api/{app-version, entregas, extract-invoice, register-driver, tracking, tercero, flota}`, `/_next/*` y estáticos | 404 (panel de oficina, login de oficina, otras API) |
| `api-tms.jrmlogistica.app` | Supabase del TMS (`127.0.0.1:8000`) | `/auth/v1`, `/rest/v1`, `/storage/v1`, `/realtime/v1` | 404 (Studio, `/pg`, funciones) |

El WMS, Studio y Postgres no salen nunca. Las reglas están en `config.yml.plantilla` y `tunel.ps1 -Validar` prueba
23 casos con el propio cloudflared, sin publicar (10-dic-2026: 23/23 OK).

## Oficina

Las PC de oficina entran por los mismos nombres, pero **directo al servidor** (Caddy, con la raíz interna
«JRM OnPrem Raiz»), con el panel completo y sin depender de internet:

- `tunel\hosts-oficina.ps1` (administrador) en el servidor y en cada PC: apunta `tms.` y `api-tms.` a `10.30.100.13`.
- **No** hacerlo en el DNS del router: los celulares del wifi de la oficina también lo usarían y no confían en la raíz
  interna (la APK fallaría dentro de la oficina). Si se quiere por DNS, que sea solo para las PC.

## Orden para activarlo

1. `tunel.ps1 -Crear` (usuario): autoriza en el navegador la cuenta de Cloudflare, crea el túnel `onprem-jrm` y los
   nombres `tms.` y `api-tms.`. Todavía no publica.
2. `tunel\hosts-oficina.ps1` en el servidor (administrador).
3. `cambiar-a-dominio.ps1`: Caddy por nombre, Supabase y app del TMS con las direcciones nuevas, URLs de Storage
   guardadas, compilación. Luego `admin-https.ps1` (administrador) para reiniciar las apps. Reversible con `-Revertir`.
4. `tunel.ps1 -Activar` (usuario, escribe PUBLICAR). `tunel.ps1 -Detener` lo corta al instante.
5. APK: empujar una etiqueta `onprem-apk-<versión>-<código>` en `onprem/base` (por ejemplo `onprem-apk-2.0.0-100`; el
   código debe superar al del último APK publicado). `.github/workflows/android-onprem.yml` la compila con la misma
   firma y `https://tms.jrmlogistica.app`, **sin publicarla**. Repartirla mientras la nube siga viva (el aviso de
   actualización de la APK actual lee `app_versions` en la nube) o instalar a mano.
6. Piloto con 1–2 conductores, luego el día de corte (copia final con robots en pausa, robots a la base local).

## Riesgos

- Un solo servidor: si CHI-DES-004 o su internet caen, los conductores pierden el sistema (UPS y segundo enlace).
- `/rest/v1` público es lo mismo que hoy en la nube: la protección es RLS. Revisar políticas antes de activar.
- La cuenta de Cloudflare controla el dominio: verificación en dos pasos obligatoria.
