const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const Module = require('node:module')
const file = path.resolve(__dirname, '../src/lib/inventario/reporte-tn.ts')
const mod = new Module(file, module)
mod._compile(ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, file)
const { periodo, mover, cortes, rango, rangoInvalido, lista, anterior, porSemana } = mod.exports

test('semana de lunes a domingo, también cruzando de mes', () => {
  assert.deepEqual([periodo('semanal', '2026-11-30').desde, periodo('semanal', '2026-11-30').hasta], ['2026-11-30', '2026-12-06'])
  assert.deepEqual([periodo('semanal', '2026-11-29').desde, periodo('semanal', '2026-11-29').hasta], ['2026-11-23', '2026-11-29'])
})

test('quincenas 1–15 y 16–fin de mes (febrero)', () => {
  assert.deepEqual([periodo('quincenal', '2026-02-15').desde, periodo('quincenal', '2026-02-15').hasta], ['2026-02-01', '2026-02-15'])
  assert.deepEqual([periodo('quincenal', '2026-02-16').desde, periodo('quincenal', '2026-02-16').hasta], ['2026-02-16', '2026-02-28'])
  assert.equal(mover(periodo('quincenal', '2026-03-02'), -1).desde, '2026-02-16')
})

test('mes, anterior y siguiente cruzando el año', () => {
  const p = periodo('mensual', '2026-12-10')
  assert.deepEqual([p.desde, p.hasta, p.nombre], ['2026-12-01', '2026-12-31', 'Diciembre 2026'])
  assert.equal(mover(p, 1).desde, '2027-01-01')
  assert.equal(mover(periodo('mensual', '2026-01-20'), -1).hasta, '2025-12-31')
})

test('cortes: días en semana y quincena, semanas recortadas al mes', () => {
  assert.equal(cortes(periodo('semanal', '2026-11-25')).length, 7)
  assert.equal(cortes(periodo('quincenal', '2026-11-20')).length, 15)
  const c = cortes(periodo('mensual', '2026-11-05'))
  assert.deepEqual(c.map(x => [x.desde, x.hasta]), [['2026-11-01', '2026-11-01'], ['2026-11-02', '2026-11-08'], ['2026-11-09', '2026-11-15'],
    ['2026-11-16', '2026-11-22'], ['2026-11-23', '2026-11-29'], ['2026-11-30', '2026-11-30']])
})

test('lista de períodos hacia atrás desde el actual', () => {
  const l = lista('quincenal', '2026-12-01', 3)
  assert.deepEqual(l.map(x => x.desde), ['2026-12-01', '2026-11-16', '2026-11-01'])
})

test('rango libre: validación, mover y detalle por semana si pasa de 16 días', () => {
  assert.equal(rangoInvalido('2026-11-10', '2026-11-05'), 'La fecha «Hasta» es anterior a «Desde».')
  assert.equal(rangoInvalido('2026-09-01', '2026-12-03'), 'El rango puede tener como máximo 93 días.')
  assert.equal(rangoInvalido('2026-09-01', '2026-12-02'), '')
  const r = rango('2026-11-05', '2026-11-14')
  assert.deepEqual([mover(r, -1).desde, mover(r, -1).hasta], ['2026-10-26', '2026-11-04'])
  assert.equal(porSemana(r), false)
  assert.equal(porSemana(rango('2026-11-01', '2026-11-20')), true)
  assert.equal(cortes(rango('2026-11-01', '2026-11-20'))[0].hasta, '2026-11-01')
})

test('comparación pareja con el período en curso', () => {
  const a = anterior(periodo('mensual', '2026-12-01'), '2026-12-01')
  assert.deepEqual([a.desde, a.hasta], ['2026-11-01', '2026-11-01'])
  const b = anterior(periodo('mensual', '2026-11-10'), '2026-12-01')
  assert.deepEqual([b.desde, b.hasta], ['2026-10-01', '2026-10-31'])
})

test('el rango anterior se nombra por sus fechas', () => {
  assert.equal(anterior(rango('2026-11-05', '2026-11-14'), '2026-12-01').nombre, '26/10 al 04/11/2026')
})
