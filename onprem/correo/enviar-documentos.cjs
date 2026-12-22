// Arma los adjuntos (guía y Packing List, o el Programa de despacho FR-DT.004) y envía los correos en cola por Resend. Lo llama correo.ps1:
//   node enviar-documentos.cjs <carpeta de vistas previas> < cola.json
// Entrada: JSON de public.correo_doc_tomar(). Salida: una línea JSON por envío {id, ok, proveedor, error, definitivo}.
// Variables: SUPABASE_URL y SUPABASE_KEY (locales, para leer los archivos) y RESEND_KEY (vacía en simulación).
// En SIMULACION no sale nada a internet: deja el correo y los adjuntos en la carpeta de vistas previas.
const fs = require('node:fs'), path = require('node:path')
const { createHash } = require('node:crypto')
const sharp = require('sharp')
const { jsPDF } = require('jspdf')
const fr = require('../../src/lib/despacho/fr-dt-004.ts') // Node 22.18+ lee TypeScript: mismo formato que la pantalla

const MAX_BYTES = 25 * 1048576 // adjuntos antes de base64 (Resend admite 40 MB ya codificados)
const esc = v => String(v ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const limpio = v => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '')
const unaLinea = v => String(v ?? '').replace(/[\r\n]+/g, ' ').trim()
const fechaPe = v => v ? String(v).slice(0, 10).split('-').reverse().join('/') : '—'
const ext = p => (String(p).split('.').pop() || '').toLowerCase()

class Definitivo extends Error {}

async function bajar({ bucket, path: p }) {
  const url = `${process.env.SUPABASE_URL}/storage/v1/object/${bucket}/${p.split('/').map(encodeURIComponent).join('/')}`
  const r = await fetch(url, { headers: { Authorization: `Bearer ${process.env.SUPABASE_KEY}`, apikey: process.env.SUPABASE_KEY }, signal: AbortSignal.timeout(60000) })
  if (!r.ok) throw new Error(`No se pudo leer un archivo de ${bucket} (HTTP ${r.status})`)
  return Buffer.from(await r.arrayBuffer())
}

/** Fotos → un PDF A4, una por página, ya giradas según la cámara. */
async function fotosAPdf(fotos, titulo) {
  let doc
  for (const foto of fotos) {
    const { data, info } = await sharp(foto).rotate().resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true }).flatten({ background: '#fff' }).jpeg({ quality: 82 }).toBuffer({ resolveWithObject: true })
    const o = info.width > info.height ? 'landscape' : 'portrait'
    if (doc) doc.addPage('a4', o); else { doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: o }); doc.setProperties({ title: titulo }) }
    const W = doc.internal.pageSize.getWidth() - 12, H = doc.internal.pageSize.getHeight() - 12
    const k = Math.min(W / info.width, H / info.height), w = info.width * k, h = info.height * k
    doc.addImage(new Uint8Array(data), 'JPEG', 6 + (W - w) / 2, 6 + (H - h) / 2, w, h)
  }
  return Buffer.from(doc.output('arraybuffer'))
}

async function adjuntos(d) {
  const guia = (d.guias || []).join('_') || d.servicio, salida = []
  const nombres = { GUIA: `Guia-${guia}`, NOTA: `Nota-de-Despacho-${guia}`, PACKING: `Packing-List-OT-${d.ot || d.servicio}` }
  for (const grupo of ['GUIA', 'NOTA', 'PACKING']) {
    const fotos = [], otros = []
    for (const a of (d.archivos || []).filter(x => x.grupo === grupo)) {
      const b = await bajar(a)
      if (['jpg', 'jpeg', 'png', 'webp'].includes(ext(a.path))) fotos.push(b); else otros.push({ b, e: ext(a.path) })
    }
    const partes = [...(fotos.length ? [{ b: await fotosAPdf(fotos, nombres[grupo]), e: 'pdf' }] : []), ...otros]
    partes.forEach((p, i) => salida.push({ filename: `${limpio(nombres[grupo])}${partes.length > 1 ? `-${i + 1}` : ''}.${p.e}`, content: p.b }))
  }
  if (!salida.length) throw new Definitivo('El servicio no tiene archivos')
  if (salida.reduce((n, a) => n + a.content.length, 0) > MAX_BYTES) throw new Definitivo('Los adjuntos superan 25 MB')
  return salida
}

/** Programa de despacho: el PDF y el Excel del formato oficial, solo con las paradas de ese administrador. */
async function programa(d) {
  const meta = { from: d.desde, to: d.hasta, filters: [`OT ${d.ots.join(', ')}`, d.filtros].filter(Boolean).join(' · ') }
  const logo = new Uint8Array(fs.readFileSync(path.join(__dirname, '../../public/logo-jrm-sia.png'))), nombre = `Programa-de-despacho_${d.desde}_${d.hasta}`
  return [{ filename: `${nombre}.pdf`, content: Buffer.from((await fr.pdfFr(d.filas, meta, logo)).output('arraybuffer')) },
    { filename: `${nombre}.xlsx`, content: Buffer.from(await fr.excelFr(d.filas, meta, logo)) }]
}

// Colores del logo. El logo va incrustado (cid): se ve sin descargar imágenes de internet.
const AZUL = '#283880', NARANJA = '#f8a000'
const LOGO = fs.readFileSync(path.join(__dirname, '../../public/jrm-logo-v2.png'))
const marco = (titulo, aviso, cuerpo) => `<!doctype html><html lang="es"><body style="margin:0;background:#eef0f6;font-family:Segoe UI,Arial,sans-serif;color:#1f2333;font-size:14px;line-height:1.5">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#eef0f6"><tr><td align="center" style="padding:20px 10px"><table role="presentation" width="640" cellpadding="0" cellspacing="0" bgcolor="#ffffff" style="max-width:640px;width:100%;background:#fff;border:1px solid #d5d9e8">
<tr><td style="padding:14px 22px"><table role="presentation" cellpadding="0" cellspacing="0"><tr><td><img src="cid:logo-jrm" width="58" height="55" alt="JRM" style="display:block;border:0"></td>
<td style="padding-left:14px;color:${AZUL};font-size:17px;font-weight:700;line-height:1.3">JRM Logística<br><span style="font-size:12px;font-weight:400;color:#5b6180">Despachos y transporte</span></td></tr></table></td></tr>
<tr><td bgcolor="${AZUL}" style="background:${AZUL};color:#fff;padding:15px 22px;border-bottom:5px solid ${NARANJA}"><h1 style="font-size:18px;line-height:1.35;margin:0;color:#fff;font-weight:600">${esc(titulo)}</h1></td></tr>
<tr><td style="padding:20px 22px">${aviso}${cuerpo}</td></tr>
<tr><td bgcolor="#f4f5fa" style="padding:12px 22px;background:#f4f5fa;border-top:1px solid #d5d9e8;color:#5b6180;font-size:12px">Mensaje automático del TMS de JRM.</td></tr></table></td></tr></table></body></html>`

function redactar(e, adj) {
  const d = e.datos, reales = (e.reales || []).join(', ')
  const aviso = e.modo === 'ACTIVO' ? '' : `<p style="margin:0 0 14px;padding:9px 12px;background:#fff5e0;border-left:4px solid ${NARANJA};font-size:12px"><b>Piloto.</b> ${reales ? `Al activarse, este correo irá a: ${esc(reales)}.` : 'Falta registrar al administrador de contrato de la OT.'}</p>`
  const prefijo = e.modo === 'ACTIVO' ? '' : '[PILOTO] '
  if (e.tipo === 'PROGRAMA') {
    const td = 'padding:6px 8px;border-bottom:1px solid #d5d9e8;text-align:left;font-size:12px;vertical-align:top'
    const filas = d.filas, ver = filas.slice(0, 60), periodo = d.desde === d.hasta ? fechaPe(d.desde) : `${fechaPe(d.desde)} al ${fechaPe(d.hasta)}`
    const titulo = `Programa de despacho · ${periodo}`, paradas = `${filas.length} ${filas.length === 1 ? 'parada' : 'paradas'}`
    const celdas = f => [fechaPe(f.fecha), f.ot_oc_os || '—', f.razon_social || '—', f.destino || '—', f.placa || '—', f.conductor || '—', fr.hora(f.hora_salida) || '—', fr.hora(f.hora_llegada_cliente) || '—']
    const intro = `${d.nombre ? `${d.nombre}: ` : ''}${paradas} de las OT a su cargo (${d.ots.join(', ')}). El formato FR-DT.004 completo va adjunto en PDF y Excel.`
    return { asunto: unaLinea(`${prefijo}Programa de despacho | ${periodo} | ${paradas}`).slice(0, 200),
      html: marco(titulo, aviso, `<p style="margin:0 0 12px">${esc(intro)}</p><table width="100%" cellspacing="0" style="border-collapse:collapse"><tr>${['Fecha', 'OT', 'Cliente', 'Destino', 'Placa', 'Conductor', 'Salida', 'Llegada'].map(h => `<th bgcolor="${AZUL}" style="${td};background:${AZUL};color:#fff">${h}</th>`).join('')}</tr>${ver.map(f => `<tr>${celdas(f).map(v => `<td style="${td}">${esc(v)}</td>`).join('')}</tr>`).join('')}</table>${filas.length > ver.length ? `<p>Y ${filas.length - ver.length} más en los adjuntos.</p>` : ''}`),
      texto: `${titulo}\n${intro}\n\n${ver.map(f => celdas(f).join(' | ')).join('\n')}` }
  }
  const datos = [['OT', d.ot], ['Cliente', d.cliente], ['Fecha de entrega', fechaPe(d.fecha)], ['Guía', (d.guias || []).join(', ')], ['Servicio / despacho', `${d.servicio} / ${d.despacho}`], ['Destino', d.destino], ['Placa', d.placa], ['Conductor', d.conductor]].filter(([, v]) => v)
  const titulo = `${e.actualizado ? 'Documentos actualizados' : 'Guía de Remisión y Packing List'} · OT ${d.ot || '—'}`
  const intro = e.actualizado ? 'Se reemplazó un documento de este despacho. Use esta versión.' : 'Se adjuntan los documentos del despacho, ya validados.'
  return { asunto: unaLinea(`${prefijo}${e.actualizado ? 'ACTUALIZADO: ' : ''}Guía + Packing List | OT ${d.ot || '—'} | ${d.cliente || ''} | ${fechaPe(d.fecha)}`).slice(0, 200),
    html: marco(titulo, aviso, `<p style="margin:0 0 12px">${intro}</p><table width="100%" cellspacing="0" style="border-collapse:collapse;border:1px solid #d5d9e8">${datos.map(([k, v]) => `<tr><td bgcolor="#eef0f6" style="padding:7px 12px;background:#eef0f6;border-bottom:1px solid #d5d9e8;color:${AZUL};font-weight:600;vertical-align:top;white-space:nowrap">${k}</td><td style="padding:7px 12px;border-bottom:1px solid #d5d9e8">${esc(v)}</td></tr>`).join('')}</table><p style="margin:16px 0 4px;color:${AZUL};font-weight:600">Adjuntos</p><ul style="margin:0;padding-left:18px">${adj.map(a => `<li>${esc(a.filename)}</li>`).join('')}</ul>`),
    texto: `${titulo}\n${intro}\n\n${datos.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\nAdjuntos: ${adj.map(a => a.filename).join(', ')}` }
}

async function enviar(e, carpeta) {
  const adj = e.tipo === 'PROGRAMA' ? await programa(e.datos) : await adjuntos(e.datos)
  const m = redactar(e, adj)
  if (e.modo === 'SIMULACION') {
    const dir = path.join(carpeta, `${new Date().toISOString().slice(0, 10)}_${limpio(e.datos.servicio || 'programa')}_${e.id.slice(0, 8)}`)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'correo.html'), m.html.replace('cid:logo-jrm', `data:image/png;base64,${LOGO.toString('base64')}`)); fs.writeFileSync(path.join(dir, 'asunto.txt'), m.asunto)
    for (const a of adj) fs.writeFileSync(path.join(dir, a.filename), a.content)
    return null
  }
  if (!process.env.RESEND_KEY) throw new Error('Falta la clave de Resend')
  if (!e.para.length) throw new Definitivo('Sin destinatario')
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST', signal: AbortSignal.timeout(90000),
    headers: { Authorization: `Bearer ${process.env.RESEND_KEY}`, 'Content-Type': 'application/json', 'Idempotency-Key': `correo-doc-${e.id}-${createHash('md5').update(e.para.join()).digest('hex').slice(0, 8)}`, 'User-Agent': 'correo-documentos/1.0' },
    body: JSON.stringify({ from: e.remitente, to: e.para, ...(e.copia.length ? { cc: e.copia } : {}), ...(e.responder_a ? { reply_to: e.responder_a } : {}), subject: m.asunto, html: m.html, text: m.texto,
      attachments: [...adj.map(a => ({ filename: a.filename, content: a.content.toString('base64') })), { filename: 'logo-jrm.png', content: LOGO.toString('base64'), content_type: 'image/png', content_id: 'logo-jrm' }] }),
  })
  const j = await r.json().catch(() => ({}))
  if (r.ok) return j.id || null
  // Mismo envío ya aceptado antes (se perdió la respuesta): el PDF regenerado no es idéntico byte a byte y Resend lo distingue así
  if (r.status === 409 && j.name === 'invalid_idempotent_request') return null
  // Clave o dominio mal configurados (401/403) y límites (429) se reintentan; un mensaje rechazado (400/422) no
  const msg = `Resend ${r.status}: ${j.message || j.name || 'sin detalle'}`
  throw r.status === 400 || r.status === 422 ? new Definitivo(msg) : new Error(msg)
}

async function main() {
  const cola = JSON.parse(fs.readFileSync(0, 'utf8').replace(/^\uFEFF/, '') || '[]')
  for (const e of cola) {
    let r
    try { r = { id: e.id, ok: true, proveedor: await enviar(e, process.argv[2]) } }
    catch (x) { r = { id: e.id, ok: false, error: x.message, definitivo: x instanceof Definitivo } }
    // ASCII puro: PowerShell 5.1 lee la salida con otra página de códigos
    console.log(JSON.stringify(r).replace(/[^\x20-\x7e]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')))
    if (e.modo !== 'SIMULACION') await new Promise(s => setTimeout(s, 600)) // límite de peticiones por segundo de Resend
  }
}
if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1) })
module.exports = { redactar, fotosAPdf, programa }
