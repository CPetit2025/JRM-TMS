// Lee el ERP (FLEXLINE) directo por SQL y escribe el mismo Excel que antes dejaba Power Query, sin abrir Excel.
// Uso: node erp-sql.mjs <contratos|stock|entrada|traspaso|salida> <salida.xlsx>
//   Variables: ERP_SQL_USUARIO, ERP_SQL_CLAVE (cuenta de solo lectura) y opcional ERP_SQL_SERVIDOR (dataflex\flexline).
// Las consultas son las mismas de los libros (Datos > Consultas). Las columnas calculadas de Excel que la web no usa se
// omiten; «Cliente» de entrada (antes BUSCARX del Lote en el Actualizable) sale de clientes.json, que deja «contratos».
import sql from 'mssql'
import * as XLSX from 'xlsx'
import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const CONSULTAS = {
  contratos: { query: "EXEC dbo.usp_Rpt_ChecklistContratosListado '2024-01-01'", hoja: 'Consulta1' },
  stock: { query: 'EXEC despacho.usp_Rpt_StockBodegasListado', hoja: 'Consulta1' },
  // La web toma el cliente de la columna Z de la hoja «Entrada ALM PT»
  entrada: { query: 'EXEC despacho.usp_Rpt_EntradasBodegaListado', hoja: 'Entrada ALM PT' },
  traspaso: { query: 'EXEC despacho.usp_Rpt_TraspasosAPTListado', hoja: 'Consulta1' },
  // Salidas de bodega (despachos por guía con su bodega real: ST Ventas es la única salida comercial)
  salida: { query: 'EXEC despacho.usp_Rpt_SalidasBodegaListado', hoja: 'Salida ST' },
}
const clientesJson = join(dirname(fileURLToPath(import.meta.url)), 'clientes.json')
// En mayúsculas: BUSCARX de Excel no distingue mayúsculas (el Lote trae «16571-s001» y el contrato «16571-S001»)
const clave = v => (v === null || v === undefined ? '' : String(v).trim().toUpperCase())

const [tipo, salida] = process.argv.slice(2)
const { ERP_SQL_USUARIO: user, ERP_SQL_CLAVE: password } = process.env
if (!CONSULTAS[tipo] || !salida || !user || !password) {
  console.error('Uso: node erp-sql.mjs <contratos|stock|entrada|traspaso|salida> <salida.xlsx> (con ERP_SQL_USUARIO y ERP_SQL_CLAVE)')
  process.exit(2)
}
const [server, instanceName] = (process.env.ERP_SQL_SERVIDOR || 'dataflex\\flexline').split('\\')

try {
  // El servidor del ERP a veces corta la conexión (ECONNRESET, 04-12 16:00): se reintenta hasta 3 veces
  let res
  for (let intento = 1; ; intento++) {
    const pool = new sql.ConnectionPool({
      server, database: 'BDFLEXLINE', user, password, requestTimeout: 10 * 60_000, connectionTimeout: 30_000,
      // useUTC false: las fechas del ERP son hora de Lima, igual que las mostraba Excel
      options: { instanceName, encrypt: false, trustServerCertificate: true, useUTC: false },
    })
    try {
      await pool.connect()
      res = await pool.request().query(CONSULTAS[tipo].query)
      break
    } catch (e) {
      if (intento >= 3) throw e
      console.log(`AVISO ${tipo}: intento ${intento} falló (${e instanceof Error ? e.message : e}); reintento en 30 s`)
      await new Promise(r => setTimeout(r, 30_000))
    } finally {
      await pool.close().catch(() => {})
    }
  }
  const filas = res.recordset
  const columnas = Object.keys(res.recordset.columns).sort((a, b) => res.recordset.columns[a].index - res.recordset.columns[b].index)
  if (!filas.length) throw new Error('la consulta no trajo filas')

  if (tipo === 'contratos') {
    const mapa = {}
    for (const f of filas) { const k = clave(f.Nro_Documento); if (k && !(k in mapa)) mapa[k] = f.Cliente ?? '' }
    writeFileSync(clientesJson + '.tmp', JSON.stringify(mapa))
    renameSync(clientesJson + '.tmp', clientesJson)
  }
  if (tipo === 'entrada') {
    let mapa = {}
    try { mapa = JSON.parse(readFileSync(clientesJson, 'utf8')) } catch { console.log('AVISO Aún no hay clientes.json (se crea con la carga del ERP): entrada sin cliente') }
    for (const f of filas) f.Cliente = mapa[clave(f.Lote)] ?? ''
    if (columnas.length !== 25) throw new Error(`la consulta trajo ${columnas.length} columnas y se esperaban 25: «Cliente» debe quedar en la columna Z`)
    columnas.push('Cliente')
  }

  const hoja = XLSX.utils.json_to_sheet(filas, { header: columnas, cellDates: true, dateNF: 'yyyy-mm-dd hh:mm:ss' })
  const libro = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(libro, hoja, CONSULTAS[tipo].hoja)
  // El build ESM de SheetJS no trae fs: writeFile falla («cannot save file»), se escribe el buffer
  writeFileSync(resolve(salida), XLSX.write(libro, { type: 'buffer', bookType: 'xlsx', cellDates: true, compression: true }))
  console.log(`OK ${tipo}: ${filas.length} filas desde el ERP`)
} catch (e) {
  console.error(`ERROR ${tipo}: ${e instanceof Error ? e.message : e}`)
  process.exitCode = 1
}
