const assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript')
const load=f=>{const m={exports:{}};const require=n=>n==='./outsourcing-form'?load('src/lib/outsourcing-form.ts'):module.require(n);new Function('exports','module','require',ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(m.exports,m,require);return m.exports}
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
// Apoyos por hora: nunca cuentan como «sin cotización» ni «vencida»; se liquidan al cierre
const fk={service:'MONTACARGAS',status:'PLANIFICADO',amount:400,provider:'Y',unit:'HORA'}
assert.equal(st({service:'MONTACARGAS'},{resources:[fk]}),'AL_CIERRE');assert.equal(st({service:'GRUA',required_at:'2026-12-19T10:00:00-05:00'}),'EN_RUTA')
assert.equal(controlRow({...e,service:'MONTACARGAS'},{...r,resources:[fk]},now).amountKind,'Por hora, estimado')
assert.equal(controlRow({...e,service:'MONTACARGAS'},{...r,resources:[{...fk,final:true}]},now).amountKind,'Costo final')
// Transporte confirmado al armar la ruta; la urgencia sigue contando como sin confirmar
assert.equal(st({},{purchase:{evidence:'ruta/x/y.pdf'}}),'EJECUTADA');assert.equal(st({},{status:'PROGRAMADO',purchase:{evidence:'ruta/x/y.pdf'}}),'CONFIRMADA')
assert.equal(st({},{purchase:{evidence:null,exception_reason:'Urgencia del cliente'}}),'EJECUTADA_SIN')
const pg=load('src/lib/route-purchase.ts'),F={...pg.EMPTY_PURCHASE,by:'Compras QA',at:'2026-12-22T10:00',file:{type:'application/pdf',size:10}}
assert.equal(pg.purchaseGap(F,now),'');assert.match(pg.purchaseGap({...F,by:''},now),/quién/);assert.match(pg.purchaseGap({...F,at:'2026-12-23T10:00'},now),/futura/)
assert.match(pg.purchaseGap({...F,file:null},now),/adjunte/);assert.match(pg.purchaseGap({...F,file:{type:'text/plain',size:1}},now),/PDF/)
assert.match(pg.purchaseGap({...pg.EMPTY_PURCHASE,exception:true,reason:'corto'},now),/urgencia/);assert.equal(pg.purchaseGap({...pg.EMPTY_PURCHASE,exception:true,reason:'Cliente adelantó la carga'},now),'')
// Fecha ejecutada: salida real; sin registro, la programada; antes de salir, vacía
const at=x=>controlRow(e,{...r,scheduled_at:'P',...x},now).executedAt
assert.equal(at({departed_at:'S'}),'S');assert.equal(at({}),'P');assert.equal(at({status:'PROGRAMADO'}),null)
const full=controlRow(e,r,now);assert.equal(full.amount,9000);assert.equal(full.provider,'X')
const fork=controlRow({...e,service:'MONTACARGAS'},{...r,resources:[{service:'MONTACARGAS',status:'PLANIFICADO',amount:600,provider:null}]},now);assert.equal(fork.amount,600);assert.equal(fork.provider,null)
const ok={...spec,delivery_contact:'Ana Ruiz',delivery_phone:'987 654 321'}
assert.deepEqual(form.requirementGaps(ok),[])
assert.deepEqual(form.requirementGaps(spec).map(i=>i.field),['delivery_contact','delivery_phone'])
const tall={...ok,packages:[{...spec.packages[0],height_m:'70'}]}
assert.match(form.requirementGaps(tall)[0].message,/70 m\) no entra/)
assert.ok(form.requirementWarnings({...ok,required_at:'2026-12-20T08:00'},now)[0].includes('ya pasó'))
console.log('ok control de tercerizaciones')
