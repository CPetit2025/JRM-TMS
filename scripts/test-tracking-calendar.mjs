import assert from 'node:assert/strict'
import { monthDays,limaDay,requestAnticipation,portalAllowedTime,requestFamily } from '../src/lib/tracking-calendar.ts'
const grid=monthDays('2026-10')
assert.equal(grid.length,42);assert.equal(grid[0],'2026-09-28');assert.equal(grid[41],'2026-11-08')
assert.equal(limaDay('2026-10-08T03:30:00Z'),'2026-10-07')
const request={request_type:'DESPACHO',attention_mode:'TRANSPORTE_JRM',created_at:'2026-10-07T22:45:00Z',required_at:'2026-10-08T13:00:00Z',delivery_zone:'LIMA',lead_time_policy:{enabled:true,zones:{LIMA:{enabled:true,hours:24}}}}
assert.equal(requestAnticipation(request).label,'Anticipación insuficiente')
assert.equal(requestAnticipation(request).earliest,'2026-10-08T22:45:00.000Z')
assert.equal(requestAnticipation({...request,required_at:'2026-10-08T22:45:00Z'}).label,'Cumple anticipación')
assert.equal(requestAnticipation({...request,lead_time_policy:null}).label,'Sin evaluación histórica')
assert.equal(requestAnticipation({...request,attention_mode:'RECOJO_CLIENTE'}).label,'No aplica')
assert.equal(requestAnticipation({...request,lead_time_policy:{...request.lead_time_policy,enabled:false}}).label,'Control desactivado')
assert.match(portalAllowedTime('2026-10-08T22:45:32Z'),/17:46/)
console.log('PASS: calendar Monday-start42daygrid, LimaUTCboundary, exact17:45 cutoff, historicalsnapshots and pickup exemption')

const family=requestFamily({ot_code:'16528',components:[{id:'s1',code:'16528-S001',type:'SUBCONTRATO'},{id:'s1',code:'16528-S001',type:'SUBCONTRATO'},{id:'e1',code:'16528-E001',type:'ERROR'},{id:'e2',code:'16528-E002',type:'ERROR'}]})
assert.equal(family.mother,'16528');assert.equal(family.subs,1);assert.equal(family.errors,2)
assert.equal(family.summary,'S(1) · E(2)')
assert.equal(requestFamily({ot_code:'16528-E014',parent_ot:'16528'}).mother,'16528')
assert.equal(requestFamily({ot_code:'16528-E014'}).errors,1)
assert.equal(requestFamily({ot_code:'Sin OT vinculada'}).mother,null)
assert.equal(requestFamily({ot_code:'16528',components:[]}).summary,'S(0) · E(0)')
console.log('PASS: mother OT labels, distinct included variant counts, legacy suffix fallback and no invented OT')

const {contentKind,contentShort}=await import('../src/lib/request-content.ts')
const c=(code,type,garantia)=>({id:code,code,type,garantia})
assert.equal(contentKind('15304-E001','SUBCONTRATO'),'ERROR');assert.equal(contentKind('16528-G01',null),'GARANTIA');assert.equal(contentKind('16528','CONTRATO'),'CONTRATO')
assert.equal(contentShort([c('16528','CONTRATO'),c('16528-S001','SUBCONTRATO')]),'Madre + S001')
assert.equal(contentShort([c('16528-G01','GARANTIA'),c('16528-E015','ERROR','16528-G01')]),'G01')
assert.equal(contentShort([c('16528','CONTRATO')],'POR_CONFIRMAR'),'Por confirmar');assert.equal(contentShort([]),'')
console.log('PASS: contenido del despacho por código, garantía con su error una sola vez y por confirmar')

// Calendario en una línea: el código sin la palabra «Madre». tracking-portal usa el alias @/, por eso se compila aquí.
const {createRequire}=await import('node:module');const {readFileSync}=await import('node:fs')
const ts=createRequire(import.meta.url)('typescript'),content=await import('../src/lib/request-content.ts'),portal={exports:{}}
new Function('module','exports','require',ts.transpileModule(readFileSync(new URL('../src/lib/tracking-portal.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(portal,portal.exports,id=>id==='@/lib/request-content'?content:{})
const line=(ot_code,components,state)=>portal.exports.calendarReference({ot_code,parent_ot:'16581',components,content:state&&{state}})
const madre=c('16581','CONTRATO'),e2=c('16581-E002','ERROR'),s1=c('16581-S001','SUBCONTRATO')
assert.equal(line('16581',[madre,e2]),'OT 16581 + E002');assert.equal(line('16581',[madre]),'OT 16581');assert.equal(line('16581',[e2]),'OT 16581-E002')
assert.equal(line('16581',[s1,e2]),'OT 16581-S001 + E002');assert.equal(line('16581',[madre,e2],'POR_CONFIRMAR'),'OT 16581')
assert.equal(portal.exports.calendarReference({reference_type:'OC',reference_number:'58424'}),'OC 58424')
console.log('PASS: código del calendario en una línea y sin la palabra «Madre»')
