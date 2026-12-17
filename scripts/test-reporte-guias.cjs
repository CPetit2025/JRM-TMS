// Pruebas del reporte documentario de guías: periodos, Excel (plantilla corporativa con hojas extra) y PDF.
// node --test scripts/test-reporte-guias.cjs
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const Module = require('node:module')

// Carga .ts transpilados y resuelve el alias «@/» a src/
const SRC = path.resolve(__dirname, '../src')
const resolver = Module._resolveFilename
Module._resolveFilename = function (req, ...rest) { return resolver.call(this, req.startsWith('@/') ? path.join(SRC, req.slice(2)) : req, ...rest) }
require.extensions['.ts'] = (m, f) => m._compile(ts.transpileModule(readFileSync(f, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText, f)
const rg = require('../src/lib/documentario/reporte-guias.ts')
const { buildReporteCorporativo } = require('../src/lib/excel/reporte-corporativo.ts')

const rango = p => [p.desde, p.hasta]

test('semanal: lunes a domingo; un domingo pertenece a la semana que termina ese día', () => {
  assert.deepEqual(rango(rg.periodoDe('SEMANAL', '2026-12-17')), ['2026-12-14', '2026-12-20']) // jueves
  assert.deepEqual(rango(rg.periodoDe('SEMANAL', '2026-12-20')), ['2026-12-14', '2026-12-20']) // domingo
  assert.deepEqual(rango(rg.periodoDe('SEMANAL', '2026-12-14')), ['2026-12-14', '2026-12-20']) // lunes
  assert.deepEqual(rango(rg.periodoDe('SEMANAL', '2026-12-31')), ['2026-12-28', '2027-01-03']) // cruza el año
})

test('quincenal: 1–15 y 16–fin de mes (febrero, meses de 30 y 31, bisiesto)', () => {
  assert.deepEqual(rango(rg.periodoDe('QUINCENAL', '2026-02-15')), ['2026-02-01', '2026-02-15'])
  assert.deepEqual(rango(rg.periodoDe('QUINCENAL', '2026-02-16')), ['2026-02-16', '2026-02-28'])
  assert.deepEqual(rango(rg.periodoDe('QUINCENAL', '2028-02-16')), ['2028-02-16', '2028-02-29'])
  assert.deepEqual(rango(rg.periodoDe('QUINCENAL', '2026-11-30')), ['2026-11-16', '2026-11-30'])
  assert.deepEqual(rango(rg.periodoDe('QUINCENAL', '2026-12-31')), ['2026-12-16', '2026-12-31'])
  assert.match(rg.periodoDe('QUINCENAL', '2026-12-01').etiqueta, /^1\.ª quincena de diciembre 2026/)
})

test('mensual y navegación ◀ ▶ entre periodos', () => {
  const m = rg.periodoDe('MENSUAL', '2026-02-10')
  assert.deepEqual([m.desde, m.hasta, m.etiqueta], ['2026-02-01', '2026-02-28', 'Febrero 2026'])
  assert.deepEqual(rango(rg.moverPeriodo(rg.periodoDe('MENSUAL', '2026-12-31'), 1)), ['2027-01-01', '2027-01-31'])
  assert.deepEqual(rango(rg.moverPeriodo(rg.periodoDe('QUINCENAL', '2026-03-02'), -1)), ['2026-02-16', '2026-02-28'])
  assert.deepEqual(rango(rg.moverPeriodo(rg.periodoDe('SEMANAL', '2026-12-17'), -1)), ['2026-12-07', '2026-12-13'])
})

const guia = (n, extra = {}) => ({ guia_key: `T001-${n}`, guia: `T001-0000${n}`, tipo: 'GR', fecha: '2026-12-15', ot: '16572', cliente: 'CLIENTE A', vendedor: 'V', transportista: 'JRM',
  modalidad: 'PROPIA', placa: 'ABC123', marca: null, conductor: 'PÉREZ', conductor_doc: null, peso_kg: 1250, direccion: null, region: 'LIMA', provincia: 'LIMA', distrito: 'ATE',
  observacion: null, parihuelas: 2, tacos: 4, responsable: 'R', auditor: 'A', dispatch_id: null, request_id: null, origen: 'ERP', editados: [], confirmada_at: null,
  retorno_estado: 'RETORNADA', retorno_fecha: '2026-12-16', retorno_fuente: 'CONDUCTOR', retorno_archivo: null, retorno_obs: null, estado_final: null,
  dias_sin_retorno: null, incidencias_abiertas: 0, updated_at: '2026-12-16T00:00:00Z', ...extra })
const REP = {
  periodo: { tipo: 'SEMANAL', desde: '2026-12-14', hasta: '2026-12-20', etiqueta: 'Semana del 14/12/2026 al 20/12/2026' },
  generado_at: '2026-12-17T15:00:00Z',
  resumen: { guias: 2, peso_tn: 2.5, retornadas: 1, pendientes: 1, vencidas: 1, no_aplica: 0, pct_retorno: 50, sin_confirmar: 2, incidencias_abiertas: 1, clientes: 1, retorno_promedio_dias: 1, incidencias: 1 },
  por_dia: [{ fecha: '2026-12-15', guias: 2, peso_tn: 2.5, retornadas: 1, pendientes: 1 }],
  por_cliente: [{ cliente: 'CLIENTE A', guias: 2, peso_tn: 2.5, pendientes: 1 }],
  por_transportista: [{ transportista: 'JRM', guias: 2, peso_tn: 2.5, pendientes: 1 }],
  por_modalidad: [{ modalidad: 'PROPIA', guias: 2 }],
  incidencias_por_tipo: [{ tipo: 'MATERIAL_DANADO', total: 1, abiertas: 1 }],
  pendientes: [{ guia: 'T001-00002', fecha: '2026-12-10', ot: '16572', cliente: 'CLIENTE A', transportista: 'JRM', conductor: 'PÉREZ', dias_sin_retorno: 7 }],
  filas: [guia(1), guia(2, { retorno_estado: 'PENDIENTE', retorno_fecha: null, dias_sin_retorno: 7 })],
}

test('serie diaria completa el periodo con ceros', () => {
  const s = rg.serieDiaria(REP)
  assert.equal(s.length, 7)
  assert.equal(s[1].guias, 2); assert.equal(s[0].guias, 0)
})

test('Excel: detalle con 17 columnas (sin vendedor, parihuelas, tacos ni auditor) y hojas de resumen', async () => {
  const r = rg.reporteGuiasExcel(REP)
  assert.equal(r.titulo, 'Reporte documentario de despachos — Semana del 14/12/2026 al 20/12/2026')
  assert.equal(r.columnas.length, 17)
  assert.ok(!r.columnas.some(c => ['Vendedor', 'Parihuelas', 'Tacos', 'Auditor'].includes(c.titulo)))
  assert.deepEqual(r.filas[1].slice(13, 16), ['NO', null, 7])
  assert.equal(r.filas[0][9], 1.25)
  const wb = await buildReporteCorporativo(require('exceljs'), r)
  assert.deepEqual(wb.worksheets.map(w => w.name), ['Detalle de guías', 'Por día', 'Por cliente', 'Por transportista', 'Incidencias', 'Pendientes'])
  assert.equal(wb.getWorksheet('Detalle de guías').getCell(1, 14).value.richText[0].text, 'Periodo: ')
  assert.ok((await wb.xlsx.writeBuffer()).byteLength > 5000)
})

test('PDF: genera un blob PDF de varias páginas', async () => {
  const blob = await rg.reporteGuiasPdf(REP)
  const buf = Buffer.from(await blob.arrayBuffer())
  assert.equal(buf.subarray(0, 5).toString(), '%PDF-')
  assert.ok((buf.toString('latin1').match(/\/Type \/Page\b/g) || []).length >= 2)
})
