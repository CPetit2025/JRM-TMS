"use client"
import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { ArrowRight, CheckCircle2, ChevronDown, ChevronUp, ClipboardCheck, Loader2, RefreshCw, ShieldCheck } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { releaseUnitForOperation } from '@/components/mantenimiento/liberarUnidad'
import { askReason } from '@/components/ui/reason-dialog'
import { useFleetClassFilter } from '@/lib/fleet-class'

// Asistente de Flota (on-prem, por reglas): por cada unidad que no se puede programar, el motivo según el motor de
// elegibilidad y el paso siguiente. No libera solo: «Liberar» y «Devolver a DISPONIBLE» piden confirmación y los
// permite la BD solo al Jefe de Distribución o a quien tenga mantenimiento-liberacion (fase 7). Datos:
// asistente_flota_estado() (onprem/parches/asistente-flota.sql); la revisión cada 15 min avisa en la campana.

type Accion = { tipo: 'LIBERAR' | 'VER_OT' | 'CERRAR_OT' | 'PREVENTIVO' | 'DOCUMENTOS' | 'BLOQUEO' | 'DEVOLVER'; etiqueta: string; detalle: string; link: string | null }
type Ot = { ot: string; estado: string; tipo: string | null; descripcion: string | null; iniciada: boolean; bloquea: boolean }
type Fila = { placa: string; tipo: string | null; estado: string; aptitud: string; elegible: boolean; motivos: string[]; observaciones: string[]
  ots: Ot[]; acciones: Accion[]; mantenimiento: boolean; link: string }
type Estado = { generado: string; unidades: number; detenidas: number; puede_liberar: boolean; filas: Fila[] }

const ESTADO_COLOR: Record<string, string> = { BLOQUEADA: 'bg-red-50 text-red-700 border-red-200', OBSERVADA: 'bg-amber-50 text-amber-700 border-amber-200',
  MANTENIMIENTO: 'bg-amber-50 text-amber-700 border-amber-200', DISPONIBLE: 'bg-slate-50 text-slate-600 border-slate-200' }

// Primero lo que se resuelve con una decisión (liberar o devolver), luego lo detenido por mantenimiento, luego lo demás.
const prioridad = (f: Fila) => f.acciones.some(a => a.tipo === 'LIBERAR' || a.tipo === 'DEVOLVER') ? 0 : f.mantenimiento ? 1 : f.estado !== 'DISPONIBLE' ? 2 : 3

export function AsistenteFlota() {
  const supabase = useMemo(() => createClient(), [])
  const [data, setData] = useState<Estado | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [todas, setTodas] = useState(false)
  const fc = useFleetClassFilter()

  // Consulta y aplicación separadas: el efecto solo aplica el resultado si el componente sigue montado.
  type Resultado = Awaited<ReturnType<typeof consultar>>
  const consultar = useCallback(() => supabase.rpc('asistente_flota_estado'), [supabase])
  const aplicar = useCallback(({ data: d, error: e }: Resultado) => {
    setLoading(false)
    if (e) { setError(e.code === '42501' ? '' : 'No se pudo consultar la flota: ' + e.message); setData(null); return }
    setError(''); setData(d as Estado)
  }, [])
  const cargar = useCallback(async () => { setLoading(true); aplicar(await consultar()) }, [consultar, aplicar])

  useEffect(() => {
    let vivo = true
    consultar().then(r => { if (vivo) aplicar(r) })
    return () => { vivo = false }
  }, [consultar, aplicar])

  const devolver = async (placa: string) => {
    const motivo = await askReason({ title: `Devolver ${placa} a disponible`, description: 'Confirma que la unidad fue verificada y puede volver a programarse.', label: 'Verificación realizada', minLength: 10, confirmLabel: 'Devolver a disponible' })
    if (!motivo) return
    setBusy(placa)
    const { data: r, error: e } = await supabase.rpc('transition_vehicle_status', { p_vehicle_plate: placa, p_new_status: 'DISPONIBLE', p_reason: motivo })
    setBusy('')
    if (e || !r?.success) return void toast.error(e?.message || r?.error || 'No se pudo devolver la unidad')
    toast.success(`${placa} quedó DISPONIBLE`)
    void cargar()
  }

  const liberar = async (placa: string) => {
    setBusy(placa)
    const ok = await releaseUnitForOperation(placa)
    setBusy('')
    if (ok) void cargar()
  }

  // Sin permisos de flota, mantenimiento o despacho el bloque no se muestra.
  if (!loading && !data && !error) return null
  const filas = (data?.filas || []).filter(f => fc.byType(f.tipo)).sort((a, b) => prioridad(a) - prioridad(b) || a.placa.localeCompare(b.placa))
  const decidir = filas.filter(f => prioridad(f) === 0).length
  const visibles = todas ? filas : filas.slice(0, 6)

  return (
    <section id="asistente-flota" className="rounded-xl border border-[#1F1D1B]/20 bg-white p-4 scroll-mt-20">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 font-semibold text-slate-800"><ClipboardCheck className="h-4 w-4 text-[#1F1D1B]" />Asistente de Flota</h3>
          <p className="text-xs text-slate-500">
            {data ? `${fc.clase === 'TODOS' ? `${data.detenidas} de ${data.unidades}` : filas.length} unidades no se pueden programar${decidir ? ` · ${decidir} se resuelven con una decisión` : ''}.` : 'Revisando unidades…'}
            {' '}Revisa la flota cada 15 minutos y avisa en la campana.
          </p>
        </div>
        <button onClick={() => void cargar()} className="flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm" disabled={loading}>
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />Actualizar
        </button>
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}
      {data && filas.length === 0 && <p className="flex items-center gap-2 text-sm text-emerald-700"><CheckCircle2 className="h-4 w-4" />Todas las unidades se pueden programar.</p>}

      <ul className="divide-y">
        {visibles.map(f => (
          <li key={f.placa} className="py-3">
            <div className="flex flex-wrap items-center gap-2">
              <Link href={f.link} className="font-semibold text-[#1F1D1B] hover:underline">{f.placa}</Link>
              <span className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold ${ESTADO_COLOR[f.estado] || ESTADO_COLOR.DISPONIBLE}`}>{f.estado}</span>
              {f.tipo && <span className="text-xs text-slate-500">{f.tipo}</span>}
              {f.elegible && <span className="text-xs font-semibold text-emerald-700">Cumple para operar</span>}
            </div>
            {f.motivos.length > 0 && <ul className="mt-1 list-disc pl-5 text-sm text-slate-700">{f.motivos.map(m => <li key={m}>{m}</li>)}</ul>}
            {f.ots.some(o => o.bloquea) && (
              <p className="mt-1 text-xs text-slate-500">OT que la detienen: {f.ots.filter(o => o.bloquea).map(o => `${o.ot} (${o.estado.toLowerCase()}${o.descripcion ? ` · ${o.descripcion}` : ''})`).join(' · ')}</p>
            )}
            <div className="mt-2 flex flex-wrap gap-2">
              {f.acciones.map(a => {
                const titulo = a.detalle
                if (a.tipo === 'LIBERAR' || a.tipo === 'DEVOLVER') {
                  if (!data?.puede_liberar) return <span key={a.tipo} title={titulo} className="rounded-lg border border-dashed px-2.5 py-1 text-xs text-slate-500">{a.etiqueta}: lo decide el Jefe de Distribución</span>
                  return (
                    <button key={a.tipo} title={titulo} disabled={busy === f.placa}
                      onClick={() => void (a.tipo === 'LIBERAR' ? liberar(f.placa) : devolver(f.placa))}
                      className="flex items-center gap-1.5 rounded-lg bg-[#1F1D1B] px-2.5 py-1 text-xs font-semibold text-white disabled:opacity-50">
                      {busy === f.placa ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}{a.etiqueta}
                    </button>
                  )
                }
                return a.link ? (
                  <Link key={a.tipo} href={a.link} title={titulo} className="flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-semibold text-[#1F1D1B] hover:bg-slate-50">
                    {a.etiqueta}<ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                ) : null
              })}
            </div>
          </li>
        ))}
      </ul>
      {filas.length > 6 && (
        <button onClick={() => setTodas(!todas)} className="mt-2 flex items-center gap-1 text-sm font-semibold text-[#1F1D1B]">
          {todas ? <><ChevronUp className="h-4 w-4" />Ver menos</> : <><ChevronDown className="h-4 w-4" />Ver las {filas.length} unidades</>}
        </button>
      )}
    </section>
  )
}
