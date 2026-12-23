"use client"
import { PageHeader } from '@/components/ui/page-header'
import { DataTable } from '@/components/ui/data-table'

import { dispatchStatusLabel } from '@/lib/dispatch-status'
import { useState, useEffect, useMemo } from 'react'
import { createClient } from '@/lib/supabase/client'
import { 
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, 
  PieChart, Pie, Cell, Legend
} from 'recharts'
import { RefreshCw, Loader2, ChevronRight } from 'lucide-react'
import { MiAvanceWidget } from '@/components/kpi/MiAvance'
import Link from 'next/link'
import { usePermissions } from '@/hooks/usePermissions'
import { visibleSections } from '@/lib/nav/navConfig'
import { roleDeniesPath } from '@/lib/roles'

// Estilo Redwood: un tono para los datos, estados que se distinguen también por claridad.
const DATA_BLUE = '#2F6FA8'
const GRID = '#E2DED9'
const AXIS = { fontSize: 11, fill: '#6B655F' }
const TOOLTIP = { borderRadius: '6px', border: '1px solid #E2DED9', fontSize: '12px' }
const STATUS_COLORS: Record<string, string> = {
  PROGRAMADO: '#A39E98',
  'EN RUTA': '#2F6FA8',
  EN_CURSO: '#2F6FA8',
  ESPERANDO_AUTORIZACION: '#C9772E',
  RETORNO: '#6B5CA5',
  LIQUIDADO: '#3F7D3A',
  CERRADO: '#3F7D3A',
  ENTREGADO: '#3F7D3A',
}
const STATUS_BADGE: Record<string, string> = {
  PROGRAMADO: 'bg-[#E3ECF5] text-[#1F4A73]',
  'EN RUTA': 'bg-[#E4EFE2] text-[#2D5229]',
  EN_CURSO: 'bg-[#E4EFE2] text-[#2D5229]',
  RETORNO: 'bg-[#E4EFE2] text-[#2D5229]',
  ESPERANDO_AUTORIZACION: 'bg-[#FBEBD9] text-[#7A3F0D]',
}
// «EN RUTA» → «En ruta»
const enFrase = (s: string) => (s.charAt(0) + s.slice(1).toLowerCase()).replace('autorizacion', 'autorización')

function EstadoDespacho({ status }: { status: string }) {
  return <span className={`inline-block whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_BADGE[status] || 'bg-[#ECEAE7] text-[#45413D]'}`}>{enFrase(dispatchStatusLabel(status))}</span>
}
const Cargando = () => <div className="flex h-full w-full items-center justify-center text-[#6B655F]"><Loader2 className="h-6 w-6 animate-spin" aria-label="Cargando" /></div>
const SinDatos = ({ texto }: { texto: string }) => <div className="flex h-full w-full items-center justify-center text-sm text-[#6B655F]">{texto}</div>

function DashboardEjecutivo() {
  const supabase = createClient()
  const [loading, setLoading] = useState(true)
  const [dateRange, setDateRange] = useState('7days') // 7days, 30days, all
  
  const [dispatches, setDispatches] = useState<any[]>([])

  useEffect(() => {
    fetchData()
  }, [dateRange])

  const fetchData = async () => {
    try {
      setLoading(true)
      
      let query = supabase
        .from('dispatches')
        .select(`
          id, dispatch_number, driver_name, vehicle_plate, status, scheduled_departure, created_at,
          dispatch_requests (
            transport_request_id,
            status,
            transport_requests (
              requester_name
            )
          ),
          dispatch_events (
            event_type,
            created_at
          )
        `)
        .order('scheduled_departure', { ascending: false })

      // Apply date filter
      if (dateRange !== 'all') {
        const days = dateRange === '7days' ? 7 : 30
        const dateLimit = new Date()
        dateLimit.setDate(dateLimit.getDate() - days)
        query = query.gte('scheduled_departure', dateLimit.toISOString())
      }

      const { data, error } = await query
      if (error) throw error
      setDispatches(data || [])
    } catch (err) {
      console.error("Error fetching dashboard data:", err)
    } finally {
      setLoading(false)
    }
  }

  const { kpis, statusData, timelineData, clientData, recentDispatches } = useMemo(() => {
    let kpiProgramados = 0
    let kpiEnCurso = 0
    let kpiCompletados = 0
    let kpiAlertas = 0
    let totalOts = 0

    const statusCounts: Record<string, number> = {}
    const timelineCounts: Record<string, number> = {}
    const clientCounts: Record<string, number> = {}

    dispatches.forEach(d => {
      // KPIs
      if (d.status === 'PROGRAMADO') kpiProgramados++
      if (d.status === 'EN_CURSO' || d.status === 'EN RUTA' || d.status === 'RETORNO') kpiEnCurso++
      if (d.status === 'ENTREGADO' || d.status === 'LIQUIDADO') kpiCompletados++

      // Alertas
      const hasAlert = d.dispatch_events?.some((e: any) => e.event_type === 'INCIDENCIA' || e.event_type === 'RETRASO' || e.event_type === 'DESVIO')
      if (hasAlert && d.status !== 'LIQUIDADO' && d.status !== 'ENTREGADO') {
        kpiAlertas++
      }

      // Status Chart
      statusCounts[d.status] = (statusCounts[d.status] || 0) + 1

      // Timeline Chart (Group by day)
      const day = new Date(d.scheduled_departure).toLocaleDateString('es-PE', { day: '2-digit', month: 'short' })
      timelineCounts[day] = (timelineCounts[day] || 0) + 1

      // Client Chart (OTs volume)
      if (d.dispatch_requests) {
        totalOts += d.dispatch_requests.length
        d.dispatch_requests.forEach((req: any) => {
          const clientName = req.transport_requests?.requester_name || 'Sin asignar'
          clientCounts[clientName] = (clientCounts[clientName] || 0) + 1
        })
      }
    })

    const statusChartData = Object.keys(statusCounts).map(key => ({
      name: enFrase(dispatchStatusLabel(key)),
      value: statusCounts[key],
      color: STATUS_COLORS[key] || '#A39E98'
    }))

    const timelineChartData = Object.keys(timelineCounts).reverse().map(key => ({
      date: key,
      viajes: timelineCounts[key]
    }))

    const clientChartData = Object.keys(clientCounts)
      .map(key => ({ name: key, ots: clientCounts[key] }))
      .sort((a, b) => b.ots - a.ots)
      .slice(0, 5) // Top 5

    return {
      kpis: { total: dispatches.length, kpiEnCurso, kpiCompletados, kpiAlertas, totalOts },
      statusData: statusChartData,
      timelineData: timelineChartData,
      clientData: clientChartData,
      recentDispatches: dispatches.slice(0, 5)
    }
  }, [dispatches])

  const kpiTiles = [
    { label: 'Despachos', value: kpis.total, note: dateRange === 'all' ? 'Histórico completo' : 'En el periodo elegido' },
    { label: 'Unidades en ruta', value: kpis.kpiEnCurso, note: 'En curso, en ruta o retornando' },
    { label: 'Órdenes de transporte', value: kpis.totalOts, note: 'Incluidas en los despachos' },
    { label: 'Incidencias abiertas', value: kpis.kpiAlertas, note: kpis.kpiAlertas > 0 ? 'Requieren atención' : 'Sin incidencias abiertas', alert: kpis.kpiAlertas > 0 },
  ]

  return (
    <div className="space-y-5 pb-10">
      <PageHeader showTitle title="Resumen ejecutivo" description="Despachos, unidades e incidencias del periodo" actions={<>
        <label className="flex items-center gap-2 text-sm text-[#5E5954]">
          Periodo
          <select value={dateRange} onChange={(e) => setDateRange(e.target.value)}
            className="h-10 rounded-md border border-[#C9C4BE] bg-white px-2 text-sm text-[#1F1D1B]">
            <option value="7days">Últimos 7 días</option>
            <option value="30days">Últimos 30 días</option>
            <option value="all">Histórico completo</option>
          </select>
        </label>
        <button type="button" onClick={fetchData} aria-label="Actualizar datos" title="Actualizar datos"
          className="grid h-10 w-10 place-items-center rounded-md border border-[#C9C4BE] bg-white text-[#45413D] hover:bg-[#F5F4F2]">
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </>} />

      <MiAvanceWidget />

      <section aria-label="Indicadores" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {kpiTiles.map(t => (
          <div key={t.label} className="rounded-lg border border-[#E2DED9] bg-white px-5 py-4">
            <p className="text-[13px] text-[#5E5954]">{t.label}</p>
            <p className={`mt-1 text-[32px] font-semibold leading-tight ${t.alert ? 'text-[#B3261E]' : 'text-[#1F1D1B]'}`}>{loading ? '–' : t.value}</p>
            <p className={`mt-1 text-[13px] ${t.alert ? 'font-medium text-[#B3261E]' : 'text-[#6B655F]'}`}>{t.note}</p>
          </div>
        ))}
      </section>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <section className="rounded-lg border border-[#E2DED9] bg-white p-5 lg:col-span-2">
          <h2 className="mb-4 text-base font-semibold text-[#1F1D1B]">Despachos por día</h2>
          <div className="h-[250px] w-full">
            {loading ? <Cargando /> : timelineData.length === 0 ? <SinDatos texto="No hay despachos en este periodo" /> : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={timelineData} margin={{ top: 5, right: 5, left: -20, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={GRID} />
                  <XAxis dataKey="date" tick={AXIS} axisLine={false} tickLine={false} />
                  <YAxis tick={AXIS} axisLine={false} tickLine={false} allowDecimals={false} />
                  <Tooltip cursor={{ fill: '#F5F4F2' }} contentStyle={TOOLTIP} />
                  <Bar dataKey="viajes" name="Despachos" fill={DATA_BLUE} radius={[3, 3, 0, 0]} maxBarSize={40} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </section>

        <section className="rounded-lg border border-[#E2DED9] bg-white p-5">
          <h2 className="mb-2 text-base font-semibold text-[#1F1D1B]">Despachos por estado</h2>
          <div className="relative h-[250px] w-full">
            {loading ? <Cargando /> : statusData.length === 0 ? <SinDatos texto="No hay datos" /> : (
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={statusData} cx="50%" cy="45%" innerRadius={60} outerRadius={80} paddingAngle={2} dataKey="value">
                    {statusData.map((entry, index) => <Cell key={`cell-${index}`} fill={entry.color} />)}
                  </Pie>
                  <Tooltip contentStyle={TOOLTIP} />
                  <Legend verticalAlign="bottom" height={36} iconType="circle" wrapperStyle={{ fontSize: '12px', color: '#45413D' }} />
                </PieChart>
              </ResponsiveContainer>
            )}
          </div>
        </section>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <section className="rounded-lg border border-[#E2DED9] bg-white p-5">
          <h2 className="mb-4 text-base font-semibold text-[#1F1D1B]">Principales clientes por OT</h2>
          <div className="h-[250px] w-full">
            {loading ? <Cargando /> : clientData.length === 0 ? <SinDatos texto="No hay datos" /> : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={clientData} layout="vertical" margin={{ top: 0, right: 10, left: -20, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke={GRID} />
                  <XAxis type="number" tick={AXIS} axisLine={false} tickLine={false} allowDecimals={false} />
                  <YAxis type="category" dataKey="name" tick={AXIS} width={90} axisLine={false} tickLine={false} />
                  <Tooltip cursor={{ fill: '#F5F4F2' }} contentStyle={TOOLTIP} />
                  <Bar dataKey="ots" name="OT" fill={DATA_BLUE} radius={[0, 3, 3, 0]} maxBarSize={20} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </section>

        <section className="flex flex-col rounded-lg border border-[#E2DED9] bg-white lg:col-span-2">
          <div className="flex items-center justify-between px-5 pb-3 pt-5">
            <h2 className="text-base font-semibold text-[#1F1D1B]">Despachos recientes</h2>
            <Link href="/torre-control" className="inline-flex min-h-10 items-center text-sm text-[#1F5C99] hover:text-[#14406B] hover:underline">
              Ver todos <ChevronRight className="ml-0.5 h-4 w-4" />
            </Link>
          </div>
          <div className="flex-1 overflow-x-auto">
            <DataTable className="whitespace-nowrap w-full border-collapse text-left text-sm">
              <thead>
                <tr className="bg-[#FAF9F7] text-xs uppercase tracking-[0.04em] text-[#5E5954]">
                  <th scope="col" className="border-y border-[#E2DED9] px-5 py-2.5 font-semibold">Despacho</th>
                    <th scope="col" className="border-y border-[#E2DED9] px-3 py-2.5 text-right font-semibold">OT</th>
                  <th scope="col" className="border-y border-[#E2DED9] px-3 py-2.5 font-semibold">Salida</th>
                  <th scope="col" className="border-y border-[#E2DED9] px-3 py-2.5 font-semibold">Placa</th>
                  <th scope="col" className="border-y border-[#E2DED9] px-3 py-2.5 font-semibold">Estado</th>
                </tr>
              </thead>
              <tbody className="text-[#1F1D1B]">
                {loading ? (
                  <tr><td colSpan={5} className="px-5 py-8 text-center text-[#6B655F]">Cargando…</td></tr>
                ) : recentDispatches.length === 0 ? (
                  <tr><td colSpan={5} className="px-5 py-8 text-center text-[#6B655F]">No hay despachos recientes</td></tr>
                ) : recentDispatches.map(dispatch => (
                  <tr key={dispatch.id} className="border-b border-[#E2DED9] last:border-b-0 hover:bg-[#F7F5F2]">
                    <td className="px-5 py-2.5 font-medium">{dispatch.dispatch_number}</td>
                    <td className="px-3 py-2.5 text-right text-[#45413D]">{dispatch.dispatch_requests?.length || 0}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-[#45413D]">
                      {new Date(dispatch.scheduled_departure).toLocaleDateString('es-PE', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5">{dispatch.vehicle_plate || '—'}</td>
                    <td className="px-3 py-2.5"><EstadoDespacho status={dispatch.status} /></td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
          </div>
        </section>
      </div>
    </div>
  )
}

// Inicio: el Resumen Ejecutivo es para quien tiene "Dashboard Principal"; el resto entra directo a sus módulos.
export default function Inicio() {
  const { isLoaded, hasAccess, role, permissions } = usePermissions()
  if (!isLoaded) return <div className="grid min-h-[40vh] place-items-center"><Loader2 className="h-6 w-6 animate-spin text-[#1F1D1B]" /></div>
  if (hasAccess('dashboard')) return <DashboardEjecutivo />
  const sections = visibleSections(hasAccess, href => roleDeniesPath(role, href, permissions))
  return (
    <div className="space-y-3 pb-10">
      <PageHeader showTitle title="Inicio" description="Accede a los módulos habilitados para tu rol" />
      <MiAvanceWidget />
      {sections.length === 0
        ? <p className="rounded-lg border border-dashed border-[#C9C4BE] bg-white p-8 text-center text-sm text-[#5E5954]">Tu rol todavía no tiene módulos asignados. Pide al administrador que los habilite en Roles y Permisos.</p>
        : <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {sections.map(section => (
            <section key={section.id} className="rounded-lg border border-[#E2DED9] bg-white p-5">
              <h2 className="mb-3 flex items-center gap-2 text-base font-semibold text-[#1F1D1B]"><section.icon className="h-4 w-4 text-[#6B655F]" aria-hidden />{section.title}</h2>
              <ul className="space-y-1">
                {section.groups.flatMap(group => group.items).map(item => (
                  <li key={item.href}>
                    <Link href={item.href} className="flex min-h-10 items-center gap-2 rounded-md px-2 text-sm text-[#1F5C99] hover:bg-[#F5F4F2] hover:underline">
                      <item.icon className="h-4 w-4 text-[#6B655F]" aria-hidden /><span className="flex-1">{item.label}</span><ChevronRight className="h-4 w-4 text-[#A39E98]" aria-hidden />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>}
    </div>
  )
}
