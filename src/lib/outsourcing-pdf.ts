import { jsPDF } from 'jspdf'
import { documentDate, type OutsourcingDocument } from './outsourcing-document'

/** Membrete corporativo JRM (el mismo de los reportes): fondo blanco, logo, título azul y franja azul y roja. */
function letterhead(doc:jsPDF,title:string,subtitle:string,right:string[],width:number,logo?:string) {
 const m=12
 if(logo)doc.addImage(logo,'PNG',m,6,34.5,16)
 const x=m+(logo?40:0)
 doc.setFont('helvetica','bold');doc.setFontSize(14);doc.setTextColor(0,40,85);doc.text(title,x,12)
 doc.setFontSize(9.5);doc.setTextColor(215,25,32);doc.text(subtitle,x,18.5)
 right.forEach((t,i)=>{doc.setFont('helvetica',i?'normal':'bold');doc.setFontSize(i?7.5:9);doc.setTextColor(15,23,42);doc.text(t,width-m,10+i*4.6,{align:'right'})})
 doc.setFillColor(0,40,85);doc.rect(m,24,width-2*m,1.2,'F');doc.setFillColor(215,25,32);doc.rect(m,25.2,width-2*m,.6,'F')
}

/** Genera el mismo PDF para previsualización, descarga y futuro adjunto de Microsoft Graph. */
export function renderOutsourcingAnnexPdf(d: OutsourcingDocument, logo?: string): jsPDF {
 const doc=new jsPDF({unit:'mm',format:'a4',compress:true})
 const left=16,width=178,bottom=278
 let y=0
 const header=()=>{
  letterhead(doc,'ANEXO TÉCNICO DE TERCERIZACIÓN','Transporte y Distribución · Compras',[`${d.number} · R${d.revision}`,d.identity.request,`OT ${d.identity.ot}`],210,logo);y=34
 }
 const need=(height:number)=>{if(y+height>bottom){doc.addPage();header()}}
 // jsPDF's standard font supports Spanish; normalize unsupported typographic symbols.
 const printable=(s:string)=>s.replace(/→/g,' > ').replace(/[–—]/g,'-').replace(/\u0000/g,'')
 const lines=(s:string,w=width)=>doc.splitTextToSize(printable(s),w) as string[]
 const paragraph=(s:string,size=9,bold=false)=>{
  doc.setFont('helvetica',bold?'bold':'normal');doc.setFontSize(size)
  const content=lines(s)
  for(const line of content){need(4.7);doc.setTextColor(15,23,42);doc.text(line,left,y);y+=4.7}
 }
 const section=(title:string)=>{
  need(20);doc.setFillColor(241,245,249);doc.rect(left,y-3,width,8,'F');doc.setFont('helvetica','bold');doc.setFontSize(10);doc.setTextColor(0,40,85);doc.text(printable(title),left+3,y+2);y+=12
 }
 const field=(label:string,v:string)=>{
  doc.setFont('helvetica','bold');doc.setFontSize(8);const ls=lines(label,55)
  doc.setFont('helvetica','normal');doc.setFontSize(9);const vs=lines(v,116)
  const count=Math.max(ls.length,vs.length)
  for(let i=0;i<count;i++){
   need(4.6)
   doc.setTextColor(71,85,105);doc.setFont('helvetica','bold');doc.setFontSize(8);if(ls[i])doc.text(ls[i],left,y)
   doc.setTextColor(15,23,42);doc.setFont('helvetica','normal');doc.setFontSize(9);if(vs[i])doc.text(vs[i],left+62,y)
   y+=4.6
  }
  y+=2
 }
 header()
 paragraph(`${d.number} | Revisión ${d.revision} | ${d.status}`,12,true);y+=2
 if(d.draft){paragraph('BORRADOR - Vista previa sin envío. Datos sujetos a validación.',9,true);y+=2}
 section('Identificación y trazabilidad')
 for(const pair of [['Solicitud de transporte',d.identity.request],['Orden de trabajo',d.identity.ot],['Cliente',d.identity.client],['Prioridad',d.priority],['Responsable',d.responsible],['Generado el',documentDate(d.issuedAt)]] as [string,string][])field(...pair)
 d.sections.forEach(s=>{section(s.title);s.rows.forEach(([k,v])=>field(k,v));y+=3})
 section('Alcance y control')
 paragraph('Este requerimiento no constituye una orden de compra ni autoriza costos o contratación. La evaluación, adjudicación y aprobación se registran en el TMS. Los costos contratados se controlan en el presupuesto de la OT vinculada.')
 y+=3;paragraph('Los archivos de referencia se enumeran en esta ficha; sus contenidos se consultan por separado en el TMS con una cuenta autorizada.')
 const pages=doc.getNumberOfPages()
 for(let i=1;i<=pages;i++){
  doc.setPage(i);doc.setDrawColor(213,223,237);doc.line(left,284,194,284);doc.setFont('helvetica','normal');doc.setFontSize(8);doc.setTextColor(71,85,105)
  doc.text(`${d.identity.request} | OT ${d.identity.ot} | R${d.revision}`,left,290)
  doc.text(`Página ${i} de ${pages}`,194,290,{align:'right'})
 }
 doc.setProperties({title:`Solicitud de tercerización ${d.number}`,subject:`OT ${d.identity.ot} - Revisión ${d.revision}`,creator:'JRM TMS',author:d.responsible})
 return doc
}

export const annexFilename=(d:OutsourcingDocument)=>d.filename.replace(/\.pdf$/,'-ANEXO-TECNICO.pdf')
/** Resumen ejecutivo independiente: una página A4 horizontal. El anexo conserva TODO el detalle. */
export function renderOutsourcingPdf(d:OutsourcingDocument,logo?:string):jsPDF {
 const doc=new jsPDF({unit:'mm',format:'a4',orientation:'landscape',compress:true})
 const clean=(s:string)=>s.replace(/→/g,' > ').replace(/[–—]/g,'-').replace(/\u0000/g,'')
 const text=(s:string,x:number,y:number,size=9,bold=false)=>{doc.setFont('helvetica',bold?'bold':'normal');doc.setFontSize(size);doc.setTextColor(15,23,42);doc.text(clean(s),x,y)}
 const fit=(s:string,w:number,maxLines:number,size=9)=>{
  doc.setFont('helvetica','normal');doc.setFontSize(size)
  const lines=doc.splitTextToSize(clean(s),w) as string[]
  if(lines.length<=maxLines)return lines
  const out=lines.slice(0,maxLines);let last=out[maxLines-1]
  while(last&&doc.getTextWidth(last+'… [ver anexo]')>w)last=last.slice(0,-1)
  out[maxLines-1]=last+'… [ver anexo]';return out
 }
 const title=(s:string,x:number,y:number,w=132)=>{doc.setFillColor(0,40,85);doc.rect(x,y-4,w,6.5,'F');doc.setFont('helvetica','bold');doc.setFontSize(9.5);doc.setTextColor(255,255,255);doc.text(clean(s),x+2,y+.6)}
 const fields=(rs:[string,string][],x:number,y:number,rowHeight:number,maxLines=1)=>rs.forEach(([k,v],i)=>{
  const top=y+i*rowHeight
  fit(k,32,2,8).forEach((line,n)=>text(line,x,top+n*3.3,8,true))
  fit(v,95,maxLines,9).forEach((line,n)=>text(line,x+35,top+n*3.5,9))
 })
 letterhead(doc,'SOLICITUD DE TERCERIZACIÓN','Transporte y Distribución · Requerimiento para cotización',[`${d.number} · R${d.revision}`,`Emitida: ${documentDate(d.issuedAt)}`],297,logo)
 text(`${d.number} · ${d.identity.request} · OT ${d.identity.ot} · R${d.revision}`,12,32,10,true)
 text(fit(`Prioridad: ${d.priority} | Estado: ${d.status}`,133,1,9)[0],153,32,9,true)
 text(fit(`Cliente: ${d.identity.client}`,133,1,9)[0],12,40,9)
 text(fit(`Responsable: ${d.responsible}`,133,1,9)[0],153,40,9)
 title('01. Servicio requerido',12,50)
 fields(d.executive.service,12,59.5,d.executive.service.length>5?6.7:7.5,2)
 title('02. Características de carga',12,101)
 fields(d.executive.cargo,12,111,7.5,2)
 title('03. Recursos complementarios',153,50)
 const widths=[29,10,46,22,25],xs=[153,182,192,238,260]
 doc.setFillColor(245,248,252);doc.rect(153,57,132,7,'F')
 ;['Recurso','Cant.','Especificaciones','Lugar / uso','Horario'].forEach((v,i)=>text(v,xs[i]+1,61.5,8,true))
 if(!d.executive.resources.length)text('No se requieren recursos complementarios.',155,71,9)
 d.executive.resources.forEach((r,row)=>{
  r.forEach((v,col)=>fit(v,widths[col]-2,2,8).forEach((line,n)=>text(line,xs[col]+1,68+row*9+n*3.3,8)))
  doc.setDrawColor(222,230,241);doc.line(153,73+row*9,285,73+row*9)
 })
 if(d.executive.resources.some(r=>r[0]==='Grúa'))text('Capacidad nominal no valida maniobras; verificar condiciones en el anexo.',155,113,8)
 // Con pocos recursos, las condiciones suben y usan el espacio libre para mostrar el texto completo.
 const top=Math.min(120,80+9*Math.max(1,d.executive.resources.length)),step=(165-(top+8.5))/d.executive.operations.length
 title('04. Condiciones operativas',153,top)
 fields(d.executive.operations,153,top+8.5,step,Math.max(1,Math.floor((step-1)/3.5)))
 title('05. Condiciones para cotización',153,169)
 const quotation='Solicitar precio por servicio, recursos y operadores incluidos, duración, espera y horas adicionales, exclusiones y disponibilidad. Son requisitos para cotizar; no constituyen condiciones comerciales acordadas.'
 fit(quotation,129,5,9).forEach((line,i)=>text(line,155,179+i*3.8,9))
 title('06. Documentos adjuntos / referencia',12,169)
 const files=d.executive.attachments.length?d.executive.attachments.map((name,i)=>`${i+1}. ${name}`).join('; '):'Sin archivos de referencia vinculados.'
 fit(files,129,2,9).forEach((line,i)=>text(line,14,179+i*3.8,9))
 const pending=d.executive.pending.length?`Pendiente de guardar: ${d.executive.pending.join('; ')}`:'Referencias disponibles en el TMS; se consultan o descargan por separado.'
 fit(pending,129,1,8).forEach(line=>text(line,14,190,8))
 doc.setDrawColor(207,219,237);doc.line(12,196,285,196)
 text('Leer junto con el anexo técnico: contiene bultos, restricciones y requisitos completos. No autoriza contratación ni costos.',12,201,8)
 text('Página 1 de 1',267,206,8)
 doc.setProperties({title:`Solicitud de tercerización ${d.number}`,subject:`OT ${d.identity.ot} | Ejecutivo y anexo técnico`,creator:'JRM TMS',author:d.responsible})
 return doc
}
export type OutsourcingPdfBundle={executive:Blob;annex:Blob}
export async function createOutsourcingPdfBundle(d:OutsourcingDocument):Promise<OutsourcingPdfBundle> {
 const response=await fetch('/logo-jrm-sia.png')
 if(!response.ok)throw new Error('No se pudo cargar el logo oficial para el PDF. Intente nuevamente.')
 const blob=await response.blob()
 const logo=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(new Error('No se pudo leer el logo.'));reader.readAsDataURL(blob)})
 return {executive:renderOutsourcingPdf(d,logo).output('blob'),annex:renderOutsourcingAnnexPdf(d,logo).output('blob')}
}
