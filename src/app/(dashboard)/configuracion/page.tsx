"use client"
import { useEffect, useState } from 'react'
import { Building2, CalendarClock, ClipboardCheck, FileSignature, Lock } from 'lucide-react'
import { PageHeader } from '@/components/ui/page-header'
import { CompanySettings } from '@/components/configuracion/CompanySettings'
import { RequestAutoApprovalSettings } from '@/components/configuracion/RequestAutoApprovalSettings'
import { SignatureSettings } from '@/components/configuracion/SignatureSettings'
import { TransportLeadTimeSettings } from '@/components/configuracion/TransportLeadTimeSettings'
import { usePermissions } from '@/hooks/usePermissions'

const TABS = [
  { key: 'empresa', label: 'Datos de la empresa', icon: Building2, Panel: CompanySettings },
  { key: 'plazos', label: 'Planificación y plazos', icon: CalendarClock, Panel: TransportLeadTimeSettings },
  { key: 'aprobacion', label: 'Aprobación de solicitudes', icon: ClipboardCheck, Panel: RequestAutoApprovalSettings },
  { key: 'firmas', label: 'Firma', icon: FileSignature, Panel: SignatureSettings },
] as const

export default function ConfiguracionPage() {
  const [active, setActive] = useState<(typeof TABS)[number]['key']>('empresa')
  const { role, canWrite, isLoaded } = usePermissions()

  // Versiones anteriores guardaban aquí parámetros sin efecto y, antes, credenciales de IA: se eliminan del navegador.
  useEffect(() => { try { localStorage.removeItem('jrm_sys_config') } catch { /* navegador sin almacenamiento */ } }, [])

  if (!isLoaded) return null

  if (role !== 'admin') {
    if (canWrite('configuracion')) {
      return <div className="space-y-6 max-w-4xl mx-auto">
        <PageHeader showTitle title="Planificación y plazos" description="Configura la anticipación mínima de las nuevas solicitudes de transporte." />
        <TransportLeadTimeSettings />
        <div className="rounded-xl border border-slate-200 bg-white p-5"><RequestAutoApprovalSettings /></div>
      </div>
    }
    return (
      <div className="flex flex-col items-center justify-center h-[60vh]">
        <Lock className="w-16 h-16 text-slate-300 mb-4" />
        <h2 className="text-xl font-bold text-slate-700">Acceso Restringido</h2>
        <p className="text-slate-500 mt-2">Necesitas permiso de configuración para gestionar los plazos de transporte.</p>
      </div>
    )
  }

  const { Panel } = TABS.find(tab => tab.key === active)!
  return (
    <div className="mx-auto max-w-5xl space-y-3">
      <PageHeader showTitle title="Configuración del Sistema" description="Parámetros generales de la plataforma." />
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <nav aria-label="Secciones de configuración" className="flex overflow-x-auto border-b border-slate-200 px-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {TABS.map(({ key, label, icon: Icon }) => <button key={key} type="button" aria-current={active === key ? 'page' : undefined}
            onClick={event => { setActive(key); event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }}
            className={`flex min-h-12 shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-4 text-sm font-medium ${active === key ? 'border-[#cf152d] text-[#1F1D1B]' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>
            <Icon className="h-4 w-4 shrink-0" />{label}
          </button>)}
        </nav>
        <div className="p-4 sm:p-6"><Panel /></div>
      </div>
    </div>
  )
}
