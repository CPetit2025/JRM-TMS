const assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript')
const load=f=>{const m={exports:{}};new Function('exports','module','require',ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(m.exports,m,require);return m.exports}
const {controlRow}=load('src/lib/outsourcing-control.ts'),form=load('src/lib/outsourcing-form.ts')
const {spec}=require('./fixtures/outsourcing-wizard-data.cjs')
const now=Date.parse('2026-12-22T12:00:00-05:00')
const e={id:'a',number:1,request_id:'r',service:'FLETE',quantity:1,assigned:0,remaining:1,suppliers:null,state:'PENDIENTE',stage:1,required_at:'2026-12-23T08:00:00-05:00',costs:null}
const r={request_id:'r',dispatch_id:'d',dispatch_number:10189,status:'CIERRE_OPERATIVO',modalidad:'TERCERO',carrier:'X',tariff:false,plate:'ABC123',freight:9000,resources:[]}
const st=(entry,route)=>controlRow({...e,...entry},route&&{...r,...route},now).control
assert.equal(st({}),'POR_COTIZAR');assert.equal(st({stage:0}),'BORRADOR')
assert.equal(st({required_at:'2026-12-19T10:00:00-05:00'}),'VENCIDA')
assert.equal(st({},{}),'EJECUTADA_SIN');assert.equal(st({},{status:'PROGRAMADO'}),'PROGRAMADA_SIN')
assert.equal(st({},{tariff:true}),'TARIFARIO');assert.equal(st({},{modalidad:'PROPIA'}),'PROPIA')
assert.equal(st({state:'CANCELADA'},{}),'CANCELADA')
assert.equal(st({state:'CONFIRMADA',assigned:1,remaining:0},{}),'EJECUTADA');assert.equal(st({state:'CONFIRMADA',assigned:1,remaining:0}),'CONFIRMADA')
assert.equal(st({assigned:1,remaining:0,state:'ASIGNADA'}),'EN_COTIZACION')
assert.equal(st({service:'MONTACARGAS'},{resources:[{service:'MONTACARGAS',status:'ANULADO',amount:null}]}),'NO_USADO')
assert.equal(st({service:'MONTACARGAS'},{}),'SIN_REGISTRO')
const full=controlRow(e,r,now);assert.equal(full.amount,9000);assert.equal(full.provider,'X')
const fork=controlRow({...e,service:'MONTACARGAS'},{...r,resources:[{service:'MONTACARGAS',status:'PLANIFICADO',amount:600,provider:null}]},now);assert.equal(fork.amount,600);assert.equal(fork.provider,null)
const ok={...spec,delivery_contact:'Ana Ruiz',delivery_phone:'987 654 321'}
assert.deepEqual(form.requirementGaps(ok),[])
assert.deepEqual(form.requirementGaps(spec).map(i=>i.field),['delivery_contact','delivery_phone'])
const tall={...ok,packages:[{...spec.packages[0],height_m:'70'}]}
assert.match(form.requirementGaps(tall)[0].message,/70 m\) no entra/)
assert.ok(form.requirementWarnings({...ok,required_at:'2026-12-20T08:00'},now)[0].includes('ya pasó'))
console.log('ok control de tercerizaciones')
