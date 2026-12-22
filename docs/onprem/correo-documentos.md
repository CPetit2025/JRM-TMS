# Envío automático de Guía de Remisión + Packing List

Cuando una **entrega** tiene la guía validada (o Nota de Despacho con archivo) y el Packing List cargado, el TMS manda un
correo con ambos en PDF. Remitente `despachos@jrmlogistica.com` por **Resend** (plan gratuito: 100 correos/día,
3,000/mes; cada destinatario cuenta). JRM no usa su Microsoft 365 para esto (decisión del usuario, 22-dic-2026).

## Piezas

| Pieza | Qué hace |
|---|---|
| `onprem/parches/zz-correo-documentos.sql` | Cola, reglas, destinatarios, topes, avisos en la campana y funciones de la pantalla (`onprem_datos.correo_doc_*`) |
| `onprem/correo/correo.ps1` | Procesa la cola. `-Clave` guarda la clave de Resend, `-Instalar` registra «OnPrem Correo documentos» (cada 5 min), `-Quitar` |
| `onprem/correo/enviar-documentos.cjs` | Arma los PDF (fotos giradas y reducidas) y llama a Resend con clave de idempotencia |
| Guías y retorno → **Envíos** | Historial, modo, listas de correo y quién recibe por cliente u OT (configurar: solo Administrador) |
| Panel del servicio | Botón «Enviar guía y Packing List por correo» (envío a pedido o reenvío) |

## Modos

| Modo | Efecto |
|---|---|
| APAGADO | Nada |
| SIMULACION (inicial) | Arma todo en `C:\JRM-OnPrem\correo-simulacion`; no sale ningún correo |
| PILOTO | Todo llega solo a `piloto_correo`, con el aviso de a quién iría |
| ACTIVO | Va a los responsables; pide confirmación |

Al cambiar de modo se empieza desde ese momento y se anula la cola: no hay envíos masivos de lo anterior.

## Reglas

- **Completo:** mismas reglas del cierre documentario (`settlement_checklist_rules`), pero exige los **archivos**: un cierre
  manual sin documentos no se envía. Una documentación reabierta tampoco.
- **Destinatarios** (lo específico manda): 1.º la OT (Envíos → Por OT, más `ADMIN_CONTRATO`/`BACKUP` de Contratos); 2.º su
  cliente (Por cliente, vale también para OT nuevas); 3.º los correos por defecto. Son correos: no hace falta usuario del TMS.
- **Copia fija** (`copia_correos`, p. ej. un grupo): va en todo, despachos y resumen. Solo dominios de `dominios`
  (`jrmsac.com.pe`): a clientes no se envía. Un grupo de Microsoft 365 puede rechazar remitentes externos como
  `jrmlogistica.com`: probarlo antes de ACTIVO y mirar *Resend → Emails* (el TMS no se entera de un rebote posterior).
- **Diseño:** colores del logo (`#283880`, `#f8a000`) y logo incrustado por `cid`.
- **Sin destinatario:** queda en espera y sale al asignar un responsable.
- **Cambio de archivos:** sale otro correo marcado ACTUALIZADO.
- **Topes:** 90 destinatarios por 24 h y 2,900 por 31 días; el resto espera. **Fallas:** 6 intentos con espera creciente.
- **Resumen diario** (lun-sáb, 17:00): entregas de los últimos 15 días con documentos por completar.
- **Limitación:** el sistema no lee el contenido de las fotos; no detecta una guía de varias hojas subida incompleta.

## Puesta en marcha

1. Resend: crear la cuenta con un correo de la empresa, **sin tarjeta**. *Domains → Add domain* `jrmlogistica.com`.
2. Cloudflare → `jrmlogistica.com` → DNS: agregar los registros que muestre Resend (nube gris). *Verify* en Resend.
   Agregar además TXT `_dmarc` = `v=DMARC1; p=none;`.
3. Cloudflare → Email → Email Routing: `despachos@` → correo de quien atenderá las respuestas (esa persona confirma).
4. Resend → *API Keys*: permiso **Sending access**, solo ese dominio. Guardarla con `correo.ps1 -Clave`.
5. Envíos → Configurar → Piloto. Tras revisar una o dos semanas y asignar responsables, pasar a Activo.

La clave queda cifrada (DPAPI de máquina) en `C:\JRM-OnPrem\secretos\resend.dat`. Registro: `C:\JRM-OnPrem\logs\correo-documentos.log`.
