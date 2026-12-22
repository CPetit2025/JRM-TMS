'use client'
import { Suspense, useEffect, useState } from 'react'
import dynamic from 'next/dynamic'
import { useRouter, useSearchParams } from 'next/navigation'
import { BarChart3, FileQuestionMark, Loader2, Lock, Mail, ShieldAlert, Truck, Undo2 } from 'lucide-react'
import { PageHeader } from '@/components/ui/page-header'
import { usePermissions } from '@/hooks/usePermissions'
import { useNotifications } from '@/components/NotificationProvider'
import { createClient } from '@/lib/supabase/client'
import { RETORNO_DIAS_LIMITE } from '@/lib/documentario/guias-types'
import { GuiasServicios } from './GuiasServicios'
import { GuiasTabla } from './GuiasTabla'
import { GuiasRetornoPendiente } from './GuiasRetornoPendiente'
import { GuiasIncidencias } from './GuiasIncidencias'
import { GuiasEnvios } from './GuiasEnvios'

// Reportes (semanal, quincenal, mensual): componente propio, se carga solo al abrir la pestaña (jsPDF, exceljs)
const ReporteGuias = dynamic(() => import('@/components/documentario/ReporteGuias'), {
  ssr: false, loading: () => <p role="status" className="flex justify-center p-10"><Loader2 aria-hidden className="h-6 w-6 animate-spin text-[#8A847E]" /><span className="sr-only">Cargando reportes…</span></p>,
})

// ?vista=: servicios (por defecto), guias (sin servicio), retorno, incidencias, envios, reportes
type Pestana = 'servicios' | 'guias' | 'retorno' | 'incidencias' | 'envios' | 'reportes'
const PESTANAS: { id: Pestana; label: string; icon: typeof Truck }[] = [
  { id: 'servicios', label: 'Servicios', icon: Truck }, { id: 'guias', label: 'Guías sin servicio', icon: FileQuestionMark }, { id: 'retorno', label: 'Retorno pendiente', icon: Undo2 },
  { id: 'incidencias', label: 'Incidencias', icon: ShieldAlert }, { id: 'envios', label: 'Envíos', icon: Mail }, { id: 'reportes', label: 'Reportes', icon: BarChart3 },
]

export function GuiasPanel() {
  return <Suspense fallback={<Loader2 aria-hidden className="mx-auto h-6 w-6 animate-spin text-[#8A847E]" />}><Contenido /></Suspense>
}

function Contenido() {
  const { canRead, canWrite, isLoaded } = usePermissions()
  const params = useSearchParams()
  const router = useRouter()
  const pedida = params.get('vista') as Pestana | null
  // ?servicio=<request_id> (enlace desde Documentos de Despacho): pestaña Servicios con ese servicio abierto
  const servicio = params.get('servicio')
  // Último servicio pedido: un enlace nuevo vuelve a montar la pestaña; quitar el filtro (URL sin ?servicio) no
  const [enlace, setEnlace] = useState(servicio)
  if (servicio && servicio !== enlace) setEnlace(servicio)
  const [eleccion, setEleccion] = useState<Pestana | null>(null)
  // ?ot=<código> (aviso «OT sin administrador»): pestaña Envíos con esa OT buscada, aunque ya se esté en otra pestaña
  const ot = params.get('ot')
  const [otPrevia, setOtPrevia] = useState(ot)
  if (ot !== otPrevia) { setOtPrevia(ot); if (ot) setEleccion(null) }
  // OT con aviso abierto; se vuelve a contar cuando cambia la campana
  const { feed } = useNotifications()
  const [sinAdmin, setSinAdmin] = useState(0)
  useEffect(() => {
    let vigente = true
    void createClient().rpc('correo_doc_avisos_ot').then(({ data }) => { if (vigente && typeof data === 'number') setSinAdmin(data) })
    return () => { vigente = false }
  }, [feed])
  const pestana: Pestana = eleccion ?? (servicio ? 'servicios' : PESTANAS.some(p => p.id === pedida) ? pedida! : 'servicios')
  const ir = (p: Pestana) => { setEleccion(p); router.replace(p === 'servicios' ? '/despacho/guias' : `/despacho/guias?vista=${p}`, { scroll: false }) }
  const escritura = canWrite('documentario')

  if (!isLoaded) return <p role="status" className="flex justify-center p-10"><Loader2 aria-hidden className="h-6 w-6 animate-spin text-[#8A847E]" /><span className="sr-only">Cargando…</span></p>
  if (!canRead('documentario')) return <p className="rounded-jrm border border-jrm-line bg-jrm-surface p-6 text-center text-sm text-[#5E5954] shadow-jrm-card">Su rol no tiene acceso al módulo documentario.</p>

  return <div className="min-w-0 space-y-3">
    <PageHeader showTitle title="Guías y retorno" description={`Una fila por servicio: asigne sus guías (GR y Notas de Despacho), suba la guía firmada como evidencia de entrega, registre el retorno del cargo físico a la oficina (vencido a los ${RETORNO_DIAS_LIMITE} días) y vea lo que falta.`} />
    {!escritura && <p className="flex items-center gap-2 rounded-jrm border border-jrm-line bg-[#F5F4F2] px-3 py-2 text-sm text-[#5E5954]"><Lock aria-hidden className="h-4 w-4" />Vista de consulta: su rol no tiene escritura en el módulo documentario.</p>}
    <div role="tablist" aria-label="Secciones de guías y retorno" className="flex flex-wrap gap-1 rounded-jrm border border-jrm-line bg-jrm-surface p-1 shadow-jrm-card">
      {PESTANAS.map(p => <button key={p.id} id={`tab-${p.id}`} type="button" role="tab" aria-selected={pestana === p.id} aria-controls={`panel-${p.id}`} tabIndex={pestana === p.id ? 0 : -1}
        onClick={() => ir(p.id)}
        onKeyDown={e => {
          if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
          const i = PESTANAS.findIndex(x => x.id === pestana), n = PESTANAS[(i + (e.key === 'ArrowRight' ? 1 : PESTANAS.length - 1)) % PESTANAS.length]
          ir(n.id); document.getElementById(`tab-${n.id}`)?.focus()
        }}
        className={`inline-flex min-h-10 items-center gap-2 rounded-md px-3 text-sm font-semibold transition-colors ${pestana === p.id ? 'bg-[#1F1D1B] text-white' : 'text-[#5E5954] hover:bg-[#F5F4F2] hover:text-[#1F1D1B]'}`}>
        <p.icon aria-hidden className="h-4 w-4" />{p.label}{p.id === 'envios' && sinAdmin > 0 && <span className="rounded-full bg-[#A85A1E] px-1.5 text-xs font-bold text-white">{sinAdmin}<span className="sr-only"> OT en despacho sin administrador</span></span>}</button>)}
    </div>
    <div role="tabpanel" id={`panel-${pestana}`} aria-labelledby={`tab-${pestana}`} className="min-w-0">
      {pestana === 'servicios' && <GuiasServicios key={enlace ?? 'todos'} canWrite={escritura} onVerIncidencias={() => ir('incidencias')}
        servicio={servicio} onQuitarServicio={() => router.replace('/despacho/guias', { scroll: false })} />}
      {pestana === 'guias' && <GuiasTabla canWrite={escritura} />}
      {pestana === 'retorno' && <GuiasRetornoPendiente canWrite={escritura} />}
      {pestana === 'incidencias' && <GuiasIncidencias canWrite={escritura} />}
      {pestana === 'envios' && <GuiasEnvios key={ot ?? ''} ot={ot} />}
      {pestana === 'reportes' && <ReporteGuias />}
    </div>
  </div>
}
