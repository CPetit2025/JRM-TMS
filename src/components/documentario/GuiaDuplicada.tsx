'use client'

import { useEffect, useState } from 'react'
import { ExternalLink, TriangleAlert } from 'lucide-react'
import { Modal } from '@/components/ui/modal'

/** Servicio que ya tiene la guía (guia_ocupada en onprem/parches/zz-guias-sin-duplicar.sql). */
export type GuiaOcupada = {
  guia: string; request_id: string; servicio: string | null; despacho: string | number | null; fecha: string | null; ot: string | null; cliente: string | null
  placa: string | null; conductor: string | null; estado: string | null; origen: string | null; registrada_por: string | null; registrada_at: string | null
}
type Aviso = { detalles: GuiaOcupada[]; texto?: string }

let mostrar: ((aviso: Aviso) => void) | null = null

/** Abre la alerta con el detalle de cada guía ya registrada en otro servicio. */
export const avisarGuiasOcupadas = (detalles: GuiaOcupada[]) => { if (detalles.length) mostrar?.({ detalles }) }

/** Si el error es de guía duplicada abre la alerta y devuelve true (HINT GUIA_DUPLICADA, o solo el texto del mensaje). */
export function avisarGuiaDuplicada(error: unknown): boolean {
  const e = (error && typeof error === 'object' ? error : {}) as { message?: string; hint?: string; details?: string }
  const texto = e.message || ''
  if (e.hint !== 'GUIA_DUPLICADA' && !/^La guía \S+ ya está registrada en el servicio/.test(texto)) return false
  if (!mostrar) return false
  let detalles: GuiaOcupada[] = []
  try { const d = JSON.parse(e.details || ''); if (d?.guia) detalles = [d as GuiaOcupada] } catch { /* sin detalle: se muestra el mensaje */ }
  mostrar({ detalles, texto })
  return true
}

const dia = (f: string | null) => f ? f.slice(0, 10).split('-').reverse().join('/') : '—'
const momento = (f: string | null) => f ? new Date(f).toLocaleString('es-PE', { timeZone: 'America/Lima', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : null

export function GuiaDuplicadaHost() {
  const [aviso, setAviso] = useState<Aviso | null>(null)
  useEffect(() => { mostrar = setAviso; return () => { mostrar = null } }, [])
  if (!aviso) return null
  const { detalles, texto } = aviso, cerrar = () => setAviso(null)
  return <Modal isOpen onClose={cerrar} title={detalles.length > 1 ? `${detalles.length} guías ya registradas en otro servicio` : 'Guía ya registrada en otro servicio'} maxWidth="max-w-2xl"
    footer={<div className="flex justify-end"><button type="button" onClick={cerrar} className="min-h-11 rounded-lg bg-[#1F1D1B] px-4 text-sm font-medium text-white hover:bg-[#45413D]">Entendido</button></div>}>
    <div role="alert" className="space-y-4 text-sm">
      <p className="flex gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-red-800"><TriangleAlert aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
        <span>{detalles.length ? 'No se registró: una guía de remisión solo puede estar en un servicio.' : texto}</span></p>
      {detalles.map(d => {
        const filas: [string, string | null][] = [
          ['Fecha del servicio', dia(d.fecha)], ['Despacho', d.despacho != null ? String(d.despacho) : 'Sin programar'], ['OT', d.ot], ['Cliente', d.cliente],
          ['Unidad', d.placa], ['Conductor', d.conductor], ['Estado', d.estado ? d.estado.replace(/_/g, ' ') : null], ['Registrada como', d.origen],
          ['Registrada por', [d.registrada_por, momento(d.registrada_at)].filter(Boolean).join(' · ') || null],
        ]
        return <section key={d.guia} aria-label={`Guía ${d.guia}`} className="rounded-lg border border-slate-200">
          <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2">
            <p className="font-semibold text-[#1F1D1B]">{d.guia} <span className="font-normal text-slate-600">está en el servicio</span> {d.servicio ?? '—'}</p>
            <a href={`/despacho/guias?servicio=${encodeURIComponent(d.request_id)}`} target="_blank" rel="noopener" className="inline-flex items-center gap-1 text-xs font-semibold text-[#1F5C99] hover:underline">Abrir servicio<ExternalLink aria-hidden className="h-3.5 w-3.5" /></a>
          </header>
          <dl className="grid gap-x-4 gap-y-2 p-3 sm:grid-cols-2">{filas.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt className="text-xs text-slate-500">{k}</dt><dd className="text-[#1F1D1B]">{v}</dd></div>)}</dl>
        </section>
      })}
      {detalles.length > 0 && <p className="text-xs text-slate-600">Revise el número. Si la guía corresponde a este servicio, primero quítela del otro en Guías y retorno («Quitar») y vuelva a registrarla aquí.</p>}
    </div>
  </Modal>
}
