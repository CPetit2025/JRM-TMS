// PDF «Programación de transporte»: genera muestras y comprueba que cada servicio salga una sola vez y sin recortes sin aviso.
// Uso: node scripts/test-programacion-pdf.cjs [carpeta de salida]
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), ts = require('typescript')
const root = path.join(__dirname, '..'), m = { exports: {} }
const js = ts.transpileModule(fs.readFileSync(path.join(root, 'src/lib/tracking-programacion-pdf.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
new Function('module', 'exports', 'require', js)(m, m.exports, require)
const { programacionPdf, direccionCorta } = m.exports
const logo = 'data:image/png;base64,' + fs.readFileSync(path.join(root, 'public/logo-jrm-sia.png')).toString('base64')
const base = { id: '1', day: '2026-12-28', scheduled: true, request_number: 'RT-006212', reference: 'OT 16613', family: '', party: 'SAN MIGUEL INDUSTRIAS PET S.A - SMI', service: 'Entrega', origin: 'Planta Chilca',
  destination: 'AV. MATERIALES NRO. 2354 LIMA, CERCADO DE LIMA, LIMA, LIMA.', district: 'CERCADO DE LIMA', attention: '28/12/2026, 11:00', departure: '08:00', route: '10324', plate: 'BDK791', driver: 'IVAN ABAD SALAZAR HUARCAYA', status: 'Programado' }
const pocos = [base, { ...base, request_number: 'RT-006214', attention: '28/12/2026, 12:00', reference: 'OT 16611', route: '10322', plate: 'BDJ943', driver: 'OMAR ALEXANDER RONCO SALAZAR' }, { ...base, request_number: 'RT-006220', reference: 'OT 16611', route: '10323', plate: 'BCW838/ARB976', driver: 'JESUS MANUEL ROJAS SICHA' }]
const muchos = Array.from({ length: 75 }, (_, i) => ({ ...base, day: `2026-12-${28 + Math.floor(i / 30)}`, request_number: `RT-${7000 + i}`, reference: i % 4 ? base.reference : 'OS SRE0026', family: i % 4 ? base.family : '',
  destination: i % 5 ? base.destination : 'FUNDO EL TRIGAL SECTOR BAJO CHILCA ZONA QUEBRADA PARCA, LOTE 6 MANZANA J, REFERENCIA PUERTA 3, CHILCA - CAÑETE - LIMA',
  ...(i % 7 ? {} : { scheduled: false, route: '', departure: '', plate: '', driver: '', status: 'Solicitado', attention: '28/12/2026 · sin hora' }), ...(i % 11 ? {} : { status: 'En revisión documental' }) }))
// Los textos más largos de cada columna, a la vez: los datos cortos (solicitud, ruta, placa, estado) no se recortan nunca
const extremo = [{ ...base, request_number: 'RT-006999', reference: 'OS SRE0026', family: '' }, { ...base, family: 'Madre + S001 + S002 + E014', party: 'SOUTHERN PERU COPPER CORPORATION SUCURSAL DEL PERU', service: 'Recojo por cliente', district: 'CARMEN DE LA LEGUA - REYNOSO',
  origin: 'Jr. Los Yunques Nro. 5201, Dpto. 1, Zona Industrial Infantas (Piso 1, alt. Cdra. 52 de Alfredo Mendiola), Los Olivos', plate: 'BCW838/ARB976', driver: 'GERMAN ALEJANDRO LOPEZ GONZALES', status: 'En revisión documental',
  destination: 'Lote 6, Sector Pampas de Lurín (Unidad Catastral N° 11018, Zona Industrial), Lurín, Lima, Perú (altura del Km. 40 de la Panamericana Sur).' }]
;(async () => {
  assert.equal(direccionCorta(base.destination, base.district), 'AV. MATERIALES NRO. 2354 LIMA')
  assert.equal(direccionCorta('LIMA', ''), 'LIMA')
  assert.equal(direccionCorta('CALLE 1, ZONA INDUSTRIAL', 'ATE'), 'CALLE 1, ZONA INDUSTRIAL')
  for (const [name, rows] of [['pocos', pocos], ['muchos', muchos], ['extremo', extremo]]) {
    const pdf = Buffer.from(await (await programacionPdf(rows, { logo })).arrayBuffer()), raw = pdf.toString('latin1')
    for (const r of rows) assert.ok(raw.includes(`(${r.request_number}) Tj`), `falta ${r.request_number}`)
    for (const r of rows) for (const v of [r.route, r.plate, r.status, r.service, r.reference, r.departure].filter(Boolean)) assert.ok(raw.includes(`(${v}) Tj`), `recortado: ${v}`)
    const cortados = (raw.match(/\.\.\.\) Tj/g) || []).length, completos = raw.includes('(TEXTOS COMPLETOS) Tj')
    assert.equal(cortados > 0, completos, 'texto recortado sin su versión completa')
    console.log(name, 'páginas', (raw.match(/\/Type \/Page\b(?!s)/g) || []).length, 'recortes', cortados, 'KB', Math.round(pdf.length / 1024))
    if (process.argv[2]) fs.writeFileSync(path.join(process.argv[2], `programacion-${name}.pdf`), pdf)
  }
  console.log('PASS: programación en PDF')
})().catch(e => { console.error(e); process.exit(1) })
