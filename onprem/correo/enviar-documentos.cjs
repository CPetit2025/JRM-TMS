// Arma los PDF (guía y Packing List) y envía los correos en cola por Resend. Lo llama correo.ps1:
//   node enviar-documentos.cjs <carpeta de vistas previas> < cola.json
// Entrada: JSON de public.correo_doc_tomar(). Salida: una línea JSON por envío {id, ok, proveedor, error, definitivo}.
// Variables: SUPABASE_URL y SUPABASE_KEY (locales, para leer los archivos) y RESEND_KEY (vacía en simulación).
// En SIMULACION no sale nada a internet: deja el correo y los adjuntos en la carpeta de vistas previas.
const fs = require('node:fs'), path = require('node:path')
const sharp = require('sharp')
const { jsPDF } = require('jspdf')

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

const marco = (titulo, aviso, cuerpo) => `<!doctype html><html lang="es"><body style="margin:0;background:#f5f4f2;font-family:Segoe UI,Arial,sans-serif;color:#1f1d1b;font-size:14px;line-height:1.5">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:20px 10px"><table role="presentation" width="640" cellpadding="0" cellspacing="0" style="max-width:640px;width:100%;background:#fff;border:1px solid #e2deda">
<tr><td style="background:#1f1d1b;color:#fff;padding:14px 22px;font-size:16px;font-weight:600;border-bottom:4px solid #e39a3b">JRM Logística</td></tr>
<tr><td style="padding:20px 22px">${aviso}<h1 style="font-size:18px;margin:0 0 12px">${esc(titulo)}</h1>${cuerpo}</td></tr>
<tr><td style="padding:12px 22px;border-top:1px solid #e2deda;color:#6b655f;font-size:12px">Mensaje automático del TMS de JRM.</td></tr></table></td></tr></table></body></html>`

function redactar(e, adj) {
  const d = e.datos, reales = (e.reales || []).join(', ')
  const aviso = e.modo === 'ACTIVO' ? '' : `<p style="margin:0 0 14px;padding:9px 12px;background:#fff4e0;border:1px solid #e39a3b;font-size:12px"><b>Piloto.</b> ${reales ? `Al activarse, este correo irá a: ${esc(reales)}.` : e.tipo === 'RESUMEN' ? 'Al activarse no tendría a quién ir: faltan los correos del resumen.' : 'Al activarse no tendría a quién ir: falta asignar responsable.'}</p>`
  const prefijo = e.modo === 'ACTIVO' ? '' : '[PILOTO] '
  if (e.tipo === 'RESUMEN') {
    const td = 'padding:6px 8px;border-bottom:1px solid #e2deda;text-align:left;font-size:12px;vertical-align:top'
    const filas = d.filas || [], ver = filas.slice(0, 100)
    const titulo = `${filas.length} ${filas.length === 1 ? 'entrega' : 'entregas'} con documentos por completar`
    return { asunto: `${prefijo}Documentos pendientes al ${fechaPe(d.fecha)}: ${filas.length}`,
      html: marco(titulo, aviso, `<p style="margin:0 0 12px">Entregas de los últimos 15 días. Los documentos se envían solos cuando se completan.</p><table width="100%" cellspacing="0" style="border-collapse:collapse"><tr>${['Fecha', 'Servicio', 'OT', 'Cliente', 'Falta'].map(h => `<th style="${td};background:#f5f4f2">${h}</th>`).join('')}</tr>${ver.map(f => `<tr>${[fechaPe(f.fecha), f.servicio, f.ot || '—', f.cliente || '—', (f.faltan || []).join(', ')].map(v => `<td style="${td}">${esc(v)}</td>`).join('')}</tr>`).join('')}</table>${filas.length > ver.length ? `<p>Y ${filas.length - ver.length} más en el TMS.</p>` : ''}`),
      texto: `${titulo}\n\n${ver.map(f => `${fechaPe(f.fecha)} | ${f.servicio} | OT ${f.ot || '-'} | ${f.cliente || '-'} | Falta: ${(f.faltan || []).join(', ')}`).join('\n')}` }
  }
  const datos = [['OT', d.ot], ['Cliente', d.cliente], ['Fecha de entrega', fechaPe(d.fecha)], ['Guía', (d.guias || []).join(', ')], ['Servicio / despacho', `${d.servicio} / ${d.despacho}`], ['Destino', d.destino], ['Placa', d.placa], ['Conductor', d.conductor]].filter(([, v]) => v)
  const titulo = `${e.actualizado ? 'Documentos actualizados' : 'Guía de Remisión y Packing List'} · OT ${d.ot || '—'}`
  const intro = e.actualizado ? 'Se reemplazó un documento de este despacho. Use esta versión.' : 'Se adjuntan los documentos del despacho, ya validados.'
  return { asunto: unaLinea(`${prefijo}${e.actualizado ? 'ACTUALIZADO: ' : ''}Guía + Packing List | OT ${d.ot || '—'} | ${d.cliente || ''} | ${fechaPe(d.fecha)}`).slice(0, 200),
    html: marco(titulo, aviso, `<p style="margin:0 0 12px">${intro}</p><table cellspacing="0" style="border-collapse:collapse">${datos.map(([k, v]) => `<tr><td style="padding:4px 16px 4px 0;color:#6b655f;vertical-align:top;white-space:nowrap">${k}</td><td style="padding:4px 0;font-weight:600">${esc(v)}</td></tr>`).join('')}</table><p style="margin:14px 0 4px;color:#6b655f">Adjuntos</p><ul style="margin:0;padding-left:18px">${adj.map(a => `<li>${esc(a.filename)}</li>`).join('')}</ul>`),
    texto: `${titulo}\n${intro}\n\n${datos.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\nAdjuntos: ${adj.map(a => a.filename).join(', ')}` }
}

async function enviar(e, carpeta) {
  const adj = e.tipo === 'RESUMEN' ? [] : await adjuntos(e.datos)
  const m = redactar(e, adj)
  if (e.modo === 'SIMULACION') {
    const dir = path.join(carpeta, `${new Date().toISOString().slice(0, 10)}_${limpio(e.datos.servicio || 'resumen')}_${e.id.slice(0, 8)}`)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'correo.html'), m.html); fs.writeFileSync(path.join(dir, 'asunto.txt'), m.asunto)
    for (const a of adj) fs.writeFileSync(path.join(dir, a.filename), a.content)
    return null
  }
  if (!process.env.RESEND_KEY) throw new Error('Falta la clave de Resend')
  if (!e.para.length) throw new Definitivo('Sin destinatario')
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST', signal: AbortSignal.timeout(90000),
    headers: { Authorization: `Bearer ${process.env.RESEND_KEY}`, 'Content-Type': 'application/json', 'Idempotency-Key': `correo-doc-${e.id}`, 'User-Agent': 'correo-documentos/1.0' },
    body: JSON.stringify({ from: e.remitente, to: e.para, ...(e.copia.length ? { cc: e.copia } : {}), ...(e.responder_a ? { reply_to: e.responder_a } : {}), subject: m.asunto, html: m.html, text: m.texto,
      attachments: adj.map(a => ({ filename: a.filename, content: a.content.toString('base64') })) }),
  })
  const j = await r.json().catch(() => ({}))
  if (r.ok) return j.id || null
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
module.exports = { redactar, fotosAPdf }
