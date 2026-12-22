// Falso flete como costo adicional: el parche, el formulario y el reporte respetan la regla confirmada (22-dic-2026).
const fs = require('fs'), path = require('path'), assert = require('assert'), ts = require('typescript')
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8')
const load = (p, stubs) => { const m = { exports: {} }
  new Function('exports', 'require', 'module', ts.transpileModule(read(p), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText)(m.exports, n => stubs[n] ?? {}, m); return m.exports }

const sql = read('onprem/parches/zz-falso-flete-adicional.sql')
assert(/has_tms_permission\('despacho'\) OR public\.has_tms_permission\('cierre-economico'\)/.test(sql), 'registran Despacho o Cierre económico')
assert(/i->>'concept' = 'FALSO_FLETE';/.test(sql), 'siempre pasa por aprobación')
assert(/v_ff := NULL; v_ff_note := NULL;/.test(sql), 'sin rebaja automática del flete')
for (const f of ['src/lib/economic-closure.ts', 'src/components/transport/RouteCloseDialog.tsx', 'src/components/despacho/EconomicClosurePanel.tsx', 'src/app/(dashboard)/despacho/documentos/economico/page.tsx'])
  assert(!/false_freight_pct/.test(read(f)), `${f} ya no usa el porcentaje`)

const form = load('src/components/despacho/FalseFreight.tsx', {})
const ok = { request: 'r1', amount: '150,50', cause: 'OTRO', reason: 'segunda visita', document: ' ' }
assert.equal(form.falseFreightError(ok), null)
assert.deepEqual(form.falseFreightPayload(ok), { request_id: 'r1', amount: 150.5, cause: 'OTRO', reason: 'segunda visita', document: null })
for (const bad of [{ request: '' }, { amount: '0' }, { amount: '-5' }, { amount: '1.234' }, { amount: '1,234.50' }, { cause: '' }, { reason: 'corto' }]) assert(form.falseFreightError({ ...ok, ...bad }), JSON.stringify(bad))
for (const [cause] of form.FALSE_FREIGHT_CAUSES) assert(sql.includes(`WHEN '${cause}' THEN`), `causa ${cause} en la base`)

const rep = load('src/lib/despacho/servicios-ejecutados.ts', {})
const base = { fecha: '2026-12-01', viaje: 1, modalidad: 'PROPIA', transportista: 'JRM', tarifa: 100, costo: 100, estado_costo: 'FINAL', estado_viaje: 'CERRADO', cierre_economico: 'CERRADO' }
const rows = [base, { ...base, viaje: 2, falso_flete: 50.5 }, { ...base, viaje: 3, estado_viaje: 'CANCELADO', suspendido: true, tarifa: null, costo: null, falso_flete: 30, falso_flete_pendiente: 20 }]
const s = rep.resumen(rows)
assert.equal(s.servicios, 2); assert.equal(s.viajes, 2); assert.equal(s.propia.tarifa, 200); assert.equal(s.sinTarifa, 0)
assert.deepEqual(s.falso, { total: 80.5, pendiente: 20, servicios: 2 })
const [t] = rep.porTransportista(rows)
assert.equal(t.servicios, 2); assert.equal(t.viajes, 2); assert.equal(t.tarifa, 200); assert.equal(t.falsoFlete, 80.5)
assert.equal(rep.filtrar(rows, { ...rep.FILTROS_VACIOS, conFalsoFlete: true }).length, 2)
const x = rep.reporteExcel(rows, { desde: '2026-12-01', hasta: '2026-12-31', filtros: [] })
const col = x.columnas.findIndex(c => c.titulo === 'Falso flete S/ (sin IGV)')
assert(col > 0); assert.deepEqual(x.filas.map(f => f[col]), [null, 50.5, 30]); assert(x.filas.every(f => f.length === x.columnas.length))
console.log('falso flete: ok')
