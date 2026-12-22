# Correos del TMS: documentos completos y Programa de despacho

Solo hay **dos casos** (decisión del usuario, 22-dic-2026):

1. **Documentos completos** (automático): una **entrega** con la guía validada (o Nota de Despacho con archivo) y el Packing
   List cargado. Van ambos en PDF.
2. **Programa de despacho** (nunca automático): sale cuando un usuario con escritura en Despacho lo confirma en *Programa de
   despacho → Enviar por correo*. Cada administrador recibe solo las paradas de sus OT, en el PDF y Excel FR-DT.004.

Cada correo va **solo al administrador de contrato registrado para la OT**, sin copias. **Sin administrador no se envía**: los
documentos esperan y salen al registrarlo; el programa omite esa OT y lo avisa. No hay copia fija, correos por defecto ni resumen.

Remitente `despachos@jrmlogistica.com` por **Resend** (plan gratuito: 100 correos/día,
3,000/mes; cada destinatario cuenta). JRM no usa su Microsoft 365 para esto (decisión del usuario, 22-dic-2026).

## Piezas

| Pieza | Qué hace |
|---|---|
| `onprem/parches/zz-correo-documentos.sql` | Cola, reglas, destinatarios, topes, avisos en la campana y funciones de la pantalla (`onprem_datos.correo_doc_*`) |
| `onprem/correo/correo.ps1` | Procesa la cola. `-Clave` guarda la clave de Resend, `-Instalar` registra «OnPrem Correo documentos» (cada 5 min), `-Quitar` |
| `onprem/correo/enviar-documentos.cjs` | Arma los PDF (fotos giradas y reducidas) y llama a Resend con clave de idempotencia |
| Guías y retorno → **Envíos** | Historial, modo, casos encendidos y administrador por OT (una o varias a la vez). Configuran: **Administrador y Supervisor de Transporte** (`correo_doc_gestor`) |
| Programa de despacho → **Enviar por correo** | Vista previa de quién recibe y qué OT no se envían; sale al confirmar (`correo_prog_previa`, `correo_prog_enviar`) |
| Panel del servicio | Botón «Enviar guía y Packing List por correo» (envío a pedido o reenvío) |

## Modos

| Modo | Efecto |
|---|---|
| APAGADO | Nada |
| SIMULACION (inicial) | Arma todo en `C:\JRM-OnPrem\correo-simulacion`; no sale ningún correo |
| PILOTO | Todo llega solo a `piloto_correo`, con el aviso de a quién iría |
| ACTIVO | Va a los administradores de contrato; pide confirmación |

Al cambiar de modo se empieza desde ese momento y se anula la cola: no hay envíos masivos de lo anterior.

## Reglas

- **Completo:** mismas reglas del cierre documentario (`settlement_checklist_rules`), pero exige los **archivos**: un cierre
  manual sin documentos no se envía. Una documentación reabierta tampoco.
- **Destinatario:** el registrado para la OT en Envíos (máx. 3 correos, sin necesidad de usuario TMS); si no hay, el
  titular (`ADMIN_CONTRATO`) de Contratos. Una sub-OT usa el de su OT. Solo dominios de `dominios` (`jrmsac.com.pe`).
  Se vuelve a mirar justo antes de salir. `grupo_distribucion@` rechaza remitentes externos (550 5.7.133): probar un grupo antes de ACTIVO y mirar *Resend → Emails* (el TMS no se entera de un rebote posterior).
- **Diseño:** colores del logo (`#283880`, `#f8a000`) y logo incrustado por `cid`.
- **Aviso en pantalla** (`OT_SIN_ADMINISTRADOR`, nunca por correo): solo a los Supervisores de Transporte, uno por OT, cuando tiene un
  despacho de los últimos 3 días o por salir, o correos en espera. El enlace abre Envíos con esa OT; se borra al registrarla. La
  pestaña Envíos muestra cuántas hay abiertas.
- **En espera:** si la documentación se reabre mientras espera administrador, se anula y vuelve a entrar al completarse. Al
  cambiar de modo la espera también se anula.
- **Programa:** el mismo período y destinatario no entra dos veces mientras está en cola. Se puede reenviar después.
- **Cambio de archivos:** sale otro correo marcado ACTUALIZADO.
- **Topes:** 90 destinatarios por 24 h y 2,900 por 31 días; el resto espera. **Fallas:** 6 intentos con espera creciente.
- **Limitación:** el sistema no lee el contenido de las fotos; no detecta una guía de varias hojas subida incompleta.

## Puesta en marcha

1. Resend: crear la cuenta con un correo de la empresa, **sin tarjeta**. *Domains → Add domain* `jrmlogistica.com`.
2. Cloudflare → `jrmlogistica.com` → DNS: agregar los registros que muestre Resend (nube gris). *Verify* en Resend.
   Agregar además TXT `_dmarc` = `v=DMARC1; p=none;`.
3. Cloudflare → Email → Email Routing: `despachos@` → correo de quien atenderá las respuestas (esa persona confirma).
4. Resend → *API Keys*: permiso **Sending access**, solo ese dominio. Guardarla con `correo.ps1 -Clave`.
5. Envíos → Configurar → Piloto. Tras revisar una o dos semanas y registrar administradores, pasar a Activo.

La clave queda cifrada (DPAPI de máquina) en `C:\JRM-OnPrem\secretos\resend.dat`. Registro: `C:\JRM-OnPrem\logs\correo-documentos.log`.
