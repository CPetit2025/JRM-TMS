// Lee el Excel histórico «DESPACHOS» (hojas mensuales *2026*, encabezado en la fila 3) y escribe en stdout un JSON
// [{guia, fecha, ot, cliente, ...}] para public.guias_doc_importar. Lo usa importar-despachos-excel.ps1.
//   node onprem\importar-despachos-excel.cjs <archivo.xlsx> [--resumen]
// Las celdas con fórmula aportan su resultado (cell.value.result). Las filas sin número de guía se ignoran.
'use strict'
const path = require('path')
const ExcelJS = require(path.join(__dirname, '..', 'node_modules', 'exceljs'))

const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim()

// Encabezado normalizado → campo. Se busca por prefijo para tolerar «OT », «PROV. », «DIRECCIÓN  DE ENTREGA», etc.
const COLUMNAS = [
  ['N DESPACHO', 'nro'], ['FECHA REPORTE', 'fecha_reporte'], ['FECHA', 'fecha'], ['N GUIA', 'guia'], ['OT', 'ot'],
  ['CLIENTE', 'cliente'], ['VENDEDOR', 'vendedor'], ['EMPRESA DE TRANSPORTES', 'transportista'], ['RETORNO DE GUIAS', 'retorno'],
  ['PLACA', 'placa'], ['MARCA', 'marca'], ['CONDUCTOR', 'conductor'], ['DNI', 'conductor_doc'], ['PESO TN', 'peso_tn'],
  ['PESO', 'peso_kg'], ['DIRECCION', 'direccion'], ['REGION', 'region'], ['PROV', 'provincia'], ['DIST', 'distrito'],
  ['OBSERVACIONES', 'observacion'], ['PARIHUELAS', 'parihuelas'], ['TACOS', 'tacos'], ['RESPONSABLE', 'responsable'],
  ['AUDITOR', 'auditor'], ['ERRORES REPORTADOS', 'errores'], ['TIPO', 'tipo_error'], ['ESTADO FINAL', 'estado_final'],
]

function valor(cell) {
  let v = cell.value
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    if ('result' in v) v = v.result
    else if ('formula' in v || 'sharedFormula' in v) v = null
    else if ('richText' in v) v = v.richText.map((t) => t.text).join('')
    else if ('text' in v) v = v.text
    else if ('error' in v) v = null
  }
  if (v && typeof v === 'object' && !(v instanceof Date)) v = null // error (#N/A) u otro objeto
  return v
}
const texto = (v) => {
  if (v == null) return null
  if (v instanceof Date) return v.toISOString().slice(0, 10)
  const s = String(v).replace(/\s+/g, ' ').trim()
  return s === '' || s === '-' ? null : s
}
const numero = (v) => {
  if (v == null || v === '') return null
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const n = Number(String(v).replace(/[^0-9.,-]/g, '').replace(',', '.'))
  return Number.isFinite(n) ? n : null
}
// Fecha YYYY-MM-DD solo si existe en el calendario (mes 1–12, día válido del mes) y el año es razonable
function ymd(a, m, d) {
  a = Number(a); m = Number(m); d = Number(d)
  if (!(a >= 2000 && a <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null
  const t = new Date(Date.UTC(a, m - 1, d))
  if (t.getUTCFullYear() !== a || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null
  return t.toISOString().slice(0, 10)
}
const fecha = (v) => {
  if (v instanceof Date) return isNaN(v) ? null : ymd(v.getUTCFullYear(), v.getUTCMonth() + 1, v.getUTCDate())
  if (typeof v === 'number') {
    if (!(v > 20000 && v < 80000)) return null
    const t = new Date(Math.round((v - 25569) * 86400000))
    return ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate())
  }
  const s = texto(v)
  if (!s) return null
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (m) return ymd(m[1], m[2], m[3])
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/)
  if (m) return ymd(m[3].length === 2 ? '20' + m[3] : m[3], m[2], m[1])
  return null
}

// Guías de una celda: solo T001 / ND99. Variantes: «GR T001-6531», «T01-6531», «TOO1-6531», «001-6531» → T001-6531;
// «N99-12», «ND-99-12»… → ND99-12. Una celda con dos guías («T001-1 / T001-2») da dos filas.
function serie(s) {
  const c = s.toUpperCase().replace(/O/g, '0')
  if (/^T?0*1$/.test(c)) return 'T001'
  if (/^ND?0*99$/.test(c)) return 'ND99'
  return null
}
function guiasDe(texto) {
  const t = String(texto).toUpperCase().replace(/N\s*[°º]/g, ' ').replace(/\bGU[IÍ]A\b|\bGR\b/g, ' ').replace(/\bND\s*-\s*99\b/g, 'ND99')
  const ok = [], malas = []
  const re = /([A-Z0-9]{1,6})\s*-\s*(\d{1,10})/g
  let m, alguno = false
  while ((m = re.exec(t))) {
    alguno = true
    const s = serie(m[1])
    if (s && Number(m[2]) > 0) { const g = `${s}-${m[2].padStart(8, '0')}`; if (!ok.includes(g)) ok.push(g) }
    else malas.push(`${m[1]}-${m[2]}`)
  }
  if (!alguno) malas.push(String(texto).trim())
  return { ok, malas }
}

function modalidad(obs, transportista) {
  const o = norm(obs)
  if (/RECO[GJ]E|RECOJO/.test(o)) return 'RECOJO_CLIENTE'
  if (/ENCOMIENDA/.test(o)) return 'ENCOMIENDA'
  if (/P[AE]{1,2}TONAL/.test(o)) return 'PEATONAL'
  if (/DIRECTO/.test(o) && /PROVEEDOR/.test(o)) return 'DIRECTO_PROVEEDOR'
  if (/TERCERO/.test(o)) return 'TERCERO'
  const t = norm(transportista)
  if (!t) return null
  if (/P[AE]{1,2}TONAL/.test(t)) return 'PEATONAL'
  if (/ESTANTERIAS JRM/.test(t)) return 'PROPIA'
  return 'TERCERO'
}

async function main() {
  const archivo = process.argv[2]
  if (!archivo) throw new Error('Falta la ruta del Excel')
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.readFile(archivo)
  const filas = []
  const hojas = []
  const descartadas = [] // {hoja, fila, valor, motivo}
  for (const ws of wb.worksheets) {
    if (!/2026/.test(ws.name)) continue
    const mapa = {}
    ws.getRow(3).eachCell({ includeEmpty: false }, (c, i) => {
      const h = norm(valor(c))
      const col = COLUMNAS.find(([p]) => h === p || h.startsWith(p + ' ') || h.startsWith(p))
      if (col && !(col[1] in mapa)) mapa[col[1]] = i
    })
    if (!mapa.guia) continue
    let n = 0
    for (let r = 4; r <= ws.rowCount; r++) {
      const row = ws.getRow(r)
      const get = (k) => (mapa[k] ? valor(row.getCell(mapa[k])) : null)
      const guiaTxt = texto(get('guia'))
      if (!guiaTxt || !/[0-9]/.test(guiaTxt)) continue
      const { ok: guias, malas } = guiasDe(guiaTxt)
      for (const x of malas) descartadas.push({ hoja: ws.name.trim(), fila: r, valor: x, motivo: 'serie no T001/ND99' })
      if (!guias.length) continue
      const fechaTxt = texto(get('fecha')), fechaOk = fecha(get('fecha'))
      if (fechaTxt && !fechaOk) descartadas.push({ hoja: ws.name.trim(), fila: r, valor: fechaTxt, motivo: 'fecha inválida (queda vacía)' })
      const obs = texto(get('observacion'))
      const transportista = texto(get('transportista'))
      const pesoKg = numero(get('peso_kg'))
      const pesoTn = numero(get('peso_tn'))
      const ret = norm(get('retorno'))
      // ERRORES REPORTADOS = SI/NO; otro texto es una fila corrida (p. ej. «LIMA») y se descarta junto con el auditor
      const errRaw = norm(get('errores'))
      const corrida = errRaw !== '' && errRaw !== 'SI' && errRaw !== 'NO'
      const errores = errRaw === 'SI' ? 'SI' : errRaw === 'NO' ? 'NO' : null
      for (const guia of guias) filas.push({
        hoja: ws.name.trim(), fila: r,
        guia,
        fecha: fechaOk,
        ot: texto(get('ot'))?.toUpperCase() ?? null,
        cliente: texto(get('cliente')),
        vendedor: texto(get('vendedor'))?.toUpperCase() ?? null,
        transportista,
        modalidad: modalidad(obs, transportista),
        retorno: ret === 'SI' ? 'SI' : ret === 'NO' ? 'NO' : null,
        placa: texto(get('placa'))?.toUpperCase().replace(/[\s-]+/g, '') ?? null,
        marca: texto(get('marca'))?.toUpperCase() ?? null,
        conductor: texto(get('conductor'))?.toUpperCase() ?? null,
        conductor_doc: texto(get('conductor_doc'))?.toUpperCase() ?? null,
        peso_kg: pesoKg ? pesoKg : pesoTn ? Math.round(pesoTn * 1000 * 1000) / 1000 : null,
        direccion: texto(get('direccion')),
        region: texto(get('region'))?.toUpperCase() ?? null,
        provincia: texto(get('provincia'))?.toUpperCase() ?? null,
        distrito: texto(get('distrito'))?.toUpperCase() ?? null,
        observacion: obs,
        parihuelas: numero(get('parihuelas')) != null ? Math.round(numero(get('parihuelas'))) : null,
        tacos: numero(get('tacos')) != null ? Math.round(numero(get('tacos'))) : null,
        responsable: texto(get('responsable'))?.toUpperCase() ?? null,
        auditor: corrida ? null : texto(get('auditor'))?.toUpperCase() ?? null,
        errores,
        fecha_reporte: corrida ? null : fecha(get('fecha_reporte')),
        tipo_error: texto(get('tipo_error')),
        estado_final: texto(get('estado_final')),
      })
      n += guias.length
    }
    hojas.push(`${ws.name}: ${n}`)
  }
  if (process.argv.includes('--resumen')) {
    process.stderr.write(`Hojas: ${hojas.join(', ')} · guías: ${filas.length}\n`)
    const sinGuia = descartadas.filter((d) => d.motivo.startsWith('serie'))
    const malasF = descartadas.filter((d) => d.motivo.startsWith('fecha'))
    const ej = (l) => l.slice(0, 8).map((d) => `${d.hoja} fila ${d.fila}: «${d.valor}»`).join('; ')
    process.stderr.write(`Guías descartadas (serie no T001/ND99): ${sinGuia.length}${sinGuia.length ? ' · ' + ej(sinGuia) : ''}\n`)
    process.stderr.write(`Fechas inválidas (quedan vacías): ${malasF.length}${malasF.length ? ' · ' + ej(malasF) : ''}\n`)
  }
  process.stdout.write(JSON.stringify(filas))
}

main().catch((e) => { process.stderr.write(String(e && e.stack || e) + '\n'); process.exit(1) })
