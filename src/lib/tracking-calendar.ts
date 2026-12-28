import type { ContentComponent, RequestContent } from '@/lib/request-content'
export type PortalRequest = {
 id: string; request_number: string; ot_code: string | null; created_at: string; required_date: string;
 required_at: string | null; request_type: string; attention_mode: string | null; delivery_zone: string | null;
 lead_time_policy: {enabled?: boolean; zones?: Record<string,{enabled?: boolean;hours?:number}>} | null;
 pickup_address: string; delivery_address: string; status: string
 ot_type?: string | null; parent_ot?: string | null; client_name?: string | null; supplier_name?: string | null
 reference_type?: string | null; reference_number?: string | null; purchase_order?: string | null
 pickup_district?: string | null; delivery_district?: string | null
 components?: ContentComponent[]
 /** Solo en el TMS: el enlace del cliente no lo recibe. */
 content?: RequestContent
}
/** Counts only distinct variants included in this request, never the whole OT family. */
export function requestFamily(request: Partial<Pick<PortalRequest, 'ot_code' | 'parent_ot' | 'ot_type' | 'components'>>) {
 const mother = request.parent_ot || (request.ot_code === 'Sin OT vinculada' ? null : request.ot_code?.replace(/-[SEG]\d+$/i, '')) || null
 const variants = new Map<string, {code:string;type:string|null}>()
 for (const item of request.components || []) variants.set(item.id || item.code, item)
 if (!variants.size && request.ot_code) variants.set(request.ot_code,{code:request.ot_code,type:request.ot_type || null})
 const values=[...variants.values()]
 const subs=values.filter(v=>/-S\d+$/i.test(v.code) || v.type==='SUBCONTRATO').length
 const errors=values.filter(v=>/-E\d+$/i.test(v.code) || v.type==='ERROR').length
 return {mother,subs,errors,summary:`S(${subs}) · E(${errors})`,codes:values.map(v=>v.code)}
}
export const limaDay = (value: string) => new Intl.DateTimeFormat('en-CA',{timeZone:'America/Lima',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(value))
export function monthDays(month: string) {
 const [year,m] = month.split('-').map(Number)
 const first = new Date(Date.UTC(year,m-1,1)); const offset=(first.getUTCDay()+6)%7
 return Array.from({length:42},(_,i)=>new Date(Date.UTC(year,m-1,1-offset+i)).toISOString().slice(0,10))
}
export function requestAnticipation(request: PortalRequest): {label:string;earliest:string|null;color:string} {
 const policy=request.lead_time_policy; const zone=policy?.zones?.[request.delivery_zone || '']
 if(request.request_type!=='DESPACHO'||request.attention_mode==='RECOJO_CLIENTE') return {label:'No aplica',earliest:null,color:'text-slate-500'}
 if(!policy || !request.required_at || !zone || typeof zone.hours!=='number') return {label:'Sin evaluación histórica',earliest:null,color:'text-slate-500'}
 if(!policy.enabled||!zone.enabled) return {label:'Control desactivado',earliest:null,color:'text-slate-500'}
 const registered=new Date(request.created_at).getTime(); const required=new Date(request.required_at).getTime()
 if(!Number.isFinite(registered)||!Number.isFinite(required)) return {label:'Sin hora precisa',earliest:null,color:'text-slate-500'}
 const earliest=new Date(registered+zone.hours*3600000).toISOString(); const compliant=required>=new Date(earliest).getTime()
 return {label:compliant?'Cumple anticipación':'Anticipación insuficiente',earliest,color:compliant?'text-emerald-700':'text-red-700'}
}
export const portalAllowedTime=(value:string|null)=>value?portalTime(new Date(Math.ceil(new Date(value).getTime()/60000)*60000).toISOString()):'—'
export const portalTime=(value:string|null)=>value?new Date(value).toLocaleString('es-PE',{timeZone:'America/Lima',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}):'Sin hora registrada'
