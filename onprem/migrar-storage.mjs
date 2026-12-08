// Copia los archivos de Storage de la nube al Storage local. En la nube SOLO lista y descarga.
// Lo llama migrar-storage.ps1, que pasa las claves solo por variables de entorno (nunca por argumentos ni archivos):
//   NUBE_URL, NUBE_KEY (service_role de la nube), LOCAL_URL, LOCAL_KEY, SALIDA (carpeta), BUCKETS (opcional, "a,b"),
//   CONCURRENCIA (def. 3), SOLO_INVENTARIO=1, MAPA_PRUEBA ("origen=destino", solo pruebas locales).
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const env = process.env
const salida = env.SALIDA
mkdirSync(salida, { recursive: true })
const log = (t) => { const l = `${new Date().toISOString()} ${t}`; console.log(l); appendFileSync(join(salida, 'storage.log'), l + '\n') }
const enc = (ruta) => ruta.split('/').map(encodeURIComponent).join('/')
const espera = (ms) => new Promise((r) => setTimeout(r, ms))

async function pedir(url, opciones, intentos = 4) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, opciones)
      if ((r.status === 429 || r.status >= 500) && i < intentos) { await espera(2000 * i); continue }
      return r
    } catch (e) { if (i >= intentos) throw e; await espera(2000 * i) }
  }
}

// Cliente de la nube: solo lectura (listar buckets, listar objetos, descargar). No existe ningún método que escriba.
function clienteNube(base, key) {
  const h = { apikey: key, Authorization: `Bearer ${key}` }
  return Object.freeze({
    async buckets() { const r = await pedir(`${base}/storage/v1/bucket`, { headers: h }); if (!r.ok) throw Error(`nube /bucket ${r.status} ${await r.text()}`); return r.json() },
    async listar(bucket, prefix, offset) {
      const r = await pedir(`${base}/storage/v1/object/list/${bucket}`, { method: 'POST', headers: { ...h, 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefix, limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } }) })
      if (!r.ok) throw Error(`nube list ${bucket}/${prefix} ${r.status} ${await r.text()}`)
      return r.json()
    },
    async bajar(bucket, ruta) {
      const r = await pedir(`${base}/storage/v1/object/authenticated/${bucket}/${enc(ruta)}`, { headers: h })
      if (!r.ok) throw Error(`nube GET ${r.status}`)
      return Buffer.from(await r.arrayBuffer())
    },
  })
}

// Cliente local: escribe solo si el destino es el Storage local configurado.
function clienteLocal(base, key) {
  const host = new URL(base).host
  if (!['127.0.0.1:8000', 'localhost:8000'].includes(host) && !/^10\.\d+\.\d+\.\d+:8\d{3}$/.test(host)) throw Error(`Destino ${host} no es el Storage local`)
  const h = { apikey: key, Authorization: `Bearer ${key}` }
  return {
    async buckets() { const r = await pedir(`${base}/storage/v1/bucket`, { headers: h }); if (!r.ok) throw Error(`local /bucket ${r.status}`); return r.json() },
    async crearBucket(b) {
      const r = await pedir(`${base}/storage/v1/bucket`, { method: 'POST', headers: { ...h, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: b.id, name: b.name, public: b.public, file_size_limit: b.file_size_limit, allowed_mime_types: b.allowed_mime_types }) })
      if (!r.ok && r.status !== 409) throw Error(`local crear bucket ${b.id} ${r.status} ${await r.text()}`)
    },
    async tamano(bucket, ruta) {
      const r = await pedir(`${base}/storage/v1/object/info/authenticated/${bucket}/${enc(ruta)}`, { headers: h })
      if (!r.ok) return null
      const j = await r.json(); return Number(j.size ?? j.metadata?.size ?? NaN)
    },
    async subir(bucket, ruta, bytes, tipo, cache) {
      const r = await pedir(`${base}/storage/v1/object/${bucket}/${enc(ruta)}`, { method: 'POST',
        headers: { ...h, 'Content-Type': tipo || 'application/octet-stream', 'cache-control': cache || 'max-age=3600', 'x-upsert': 'true' }, body: bytes })
      if (!r.ok) throw Error(`local POST ${r.status} ${(await r.text()).slice(0, 200)}`)
    },
  }
}

async function inventario(nube, bucket) {
  const objetos = []
  const carpetas = ['']
  while (carpetas.length) {
    const prefix = carpetas.shift()
    for (let offset = 0; ; offset += 1000) {
      const lote = await nube.listar(bucket, prefix, offset)
      for (const o of lote) {
        if (o.id === null) carpetas.push(`${prefix}${o.name}/`)
        else objetos.push({ ruta: `${prefix}${o.name}`, size: Number(o.metadata?.size ?? 0), tipo: o.metadata?.mimetype, cache: o.metadata?.cacheControl })
      }
      if (lote.length < 1000) break
    }
  }
  return objetos
}

const nube = clienteNube(env.NUBE_URL, env.NUBE_KEY)
const local = clienteLocal(env.LOCAL_URL, env.LOCAL_KEY)
const mapa = Object.fromEntries((env.MAPA_PRUEBA || '').split(',').filter(Boolean).map((p) => p.split('=')))
const conc = Math.max(1, Number(env.CONCURRENCIA || 3))

const bucketsNube = await nube.buckets()
const elegidos = env.BUCKETS ? env.BUCKETS.split(',') : bucketsNube.map((b) => b.id)
const bucketsLocal = new Map((await local.buckets()).map((b) => [b.id, b]))
const resumen = []
let fallos = 0

for (const id of elegidos) {
  const bn = bucketsNube.find((b) => b.id === id)
  if (!bn) { log(`AVISO bucket ${id} no existe en la nube`); continue }
  const destino = mapa[id] || id
  if (!bucketsLocal.has(destino)) { await local.crearBucket({ ...bn, id: destino, name: destino }); bucketsLocal.set(destino, { ...bn, id: destino }) }
  const bl = bucketsLocal.get(destino)
  const objetos = await inventario(nube, id)
  const bytes = objetos.reduce((s, o) => s + o.size, 0)
  writeFileSync(join(salida, `manifiesto-${id}.tsv`), objetos.map((o) => `${o.ruta}\t${o.size}\t${o.tipo ?? ''}`).join('\n'))
  log(`${id}: ${objetos.length} archivos, ${(bytes / 1048576).toFixed(1)} MB`)
  if (env.SOLO_INVENTARIO === '1') { resumen.push({ id, nube: objetos.length, bytes }); continue }

  let copiados = 0, saltados = 0, rechazados = 0, errores = 0
  const cola = [...objetos]
  async function trabajador() {
    for (let o = cola.shift(); o; o = cola.shift()) {
      try {
        if (bl.file_size_limit && o.size > bl.file_size_limit) { rechazados++; appendFileSync(join(salida, 'rechazados.tsv'), `${id}\t${o.ruta}\t${o.size}\ttamaño\n`); continue }
        if (bl.allowed_mime_types?.length && o.tipo && !bl.allowed_mime_types.includes(o.tipo)) { rechazados++; appendFileSync(join(salida, 'rechazados.tsv'), `${id}\t${o.ruta}\t${o.tipo}\ttipo\n`); continue }
        if ((await local.tamano(destino, o.ruta)) === o.size) { saltados++; continue }
        const datos = await nube.bajar(id, o.ruta)
        if (datos.length !== o.size) throw Error(`tamaño bajado ${datos.length} ≠ ${o.size}`)
        await local.subir(destino, o.ruta, datos, o.tipo, o.cache)
        appendFileSync(join(salida, `hash-${id}.tsv`), `${o.ruta}\t${createHash('sha256').update(datos).digest('hex')}\n`)
        copiados++
        if (copiados % 100 === 0) log(`   ${id}: ${copiados + saltados}/${objetos.length}`)
      } catch (e) { errores++; appendFileSync(join(salida, 'errores.tsv'), `${id}\t${o.ruta}\t${e.message}\n`) }
    }
  }
  await Promise.all(Array.from({ length: conc }, trabajador))
  fallos += errores
  log(`${id}: copiados ${copiados}, ya estaban ${saltados}, rechazados por límites del bucket ${rechazados}, errores ${errores}`)
  resumen.push({ id, nube: objetos.length, copiados, saltados, rechazados, errores, bytes })
}
writeFileSync(join(salida, 'resumen.json'), JSON.stringify(resumen, null, 2))
log(`STORAGE_FIN errores=${fallos}`)
process.exit(fallos ? 2 : 0)
