'use client'
import { useEffect, useState } from 'react'
import { Loader2, Send } from 'lucide-react'
import Link from 'next/link'
import { toast } from 'sonner'
import { Modal } from '@/components/ui/modal'
import { createClient } from '@/lib/supabase/client'
import { rpcEscritura } from '@/lib/documentario/guias-ui'
import { fecha } from '@/lib/despacho/fr-dt-004'

export type FiltroPrograma = { p_from: string; p_to: string; p_plate: string | null; p_driver: string | null; p_modalidad: string | null }
type Previa = { success: boolean; error?: string; modo: 'SIMULACION' | 'PILOTO' | 'ACTIVO'; piloto: string | null; gestor: boolean; paradas: number; sin_ot: number
  grupos: { correo: string; nombre: string | null; ots: string[]; paradas: number }[]; sin_admin: { ot: string; cliente: string | null; paradas: number }[] }

/** Envío del Programa de despacho: nada sale hasta que el usuario revisa quién lo recibe y confirma. */
export function ProgramaCorreoModal({ filtro, descripcion, onClose }: { filtro: FiltroPrograma; descripcion: string; onClose: () => void }) {
  const [previa, setPrevia] = useState<Previa | null>(null)
  const [sel, setSel] = useState<string[]>([])
  const [error, setError] = useState('')
  const [enviando, setEnviando] = useState(false)
  useEffect(() => {
    let vigente = true
    void createClient().rpc('correo_prog_previa', filtro).then(({ data, error: e }) => {
      if (!vigente) return
      const p = data as Previa | null
      if (e || !p?.success) setError(e?.message || p?.error || 'No se pudo preparar el envío'); else { setPrevia(p); setSel(p.grupos.map(g => g.correo)) }
    })
    return () => { vigente = false }
  }, [filtro])
  const enviar = async () => {
    setEnviando(true); setError('')
    try { await rpcEscritura(createClient(), 'correo_prog_enviar', { ...filtro, p_correos: sel }); toast.success(previa?.modo === 'PILOTO' ? `En cola: llegará en unos minutos a ${previa.piloto}` : 'Programa en cola: sale en unos minutos'); onClose() }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo enviar') } finally { setEnviando(false) }
  }
  const pie = <div className="flex flex-wrap items-center justify-end gap-2">
    {error && <p role="alert" className="mr-auto min-w-0 flex-1 text-sm font-semibold text-rose-800">{error}</p>}
    <button type="button" onClick={onClose} disabled={enviando} className="min-h-10 rounded-md border border-[#C9C4BE] bg-white px-3 text-sm font-semibold text-[#1F1D1B] hover:bg-[#F5F4F2] disabled:opacity-50">Cancelar</button>
    <button type="button" onClick={() => void enviar()} disabled={enviando || !sel.length} className="inline-flex min-h-10 items-center gap-2 rounded-md bg-jrm-navy px-3 text-sm font-semibold text-white hover:bg-jrm-navy-dark disabled:opacity-50">
      {enviando ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : <Send aria-hidden className="h-4 w-4" />}Confirmar y enviar{sel.length ? ` a ${sel.length}` : ''}</button></div>
  return <Modal isOpen onClose={enviando ? () => {} : onClose} title="Enviar el Programa de despacho" maxWidth="max-w-xl" footer={pie}>
    <div className="space-y-4 text-sm text-[#1F1D1B]">
      <p>Período: <b>{fecha(filtro.p_from)} al {fecha(filtro.p_to)}</b>{descripcion && ` · ${descripcion}`}. Cada administrador recibe solo las paradas de sus OT, en PDF y Excel.</p>
      {!previa ? !error && <p role="status" className="flex justify-center p-6"><Loader2 aria-hidden className="h-5 w-5 animate-spin text-[#8A847E]" /><span className="sr-only">Preparando…</span></p> : <>
        {previa.modo !== 'ACTIVO' && <p className="rounded-md bg-[#FBEBD9] px-3 py-2 text-[#7A3F0D]">{previa.modo === 'PILOTO' ? `Modo piloto: todo llega solo a ${previa.piloto}, no a los administradores.` : 'Modo simulación: no sale ningún correo.'}</p>}
        {previa.grupos.length ? <ul aria-label="Administradores que lo reciben" className="divide-y divide-[#EFECE8] rounded-md border border-jrm-line">{previa.grupos.map(g => <li key={g.correo}><label className="flex cursor-pointer items-start gap-3 px-3 py-2 hover:bg-[#F5F4F2]">
          <input type="checkbox" checked={sel.includes(g.correo)} onChange={e => setSel(e.target.checked ? [...sel, g.correo] : sel.filter(x => x !== g.correo))} className="mt-0.5 h-4 w-4" />
          <span><span className="block font-semibold">{g.nombre || g.correo}</span><span className="block text-xs text-[#6B655F]">{g.nombre && `${g.correo} · `}{g.paradas} parada(s) · OT {g.ots.join(', ')}</span></span></label></li>)}</ul>
          : <p className="rounded-md bg-[#F5F4F2] px-3 py-2">Ninguna OT de este período tiene administrador registrado: no hay a quién enviarlo.</p>}
        {previa.sin_admin.length > 0 && <div><p className="font-semibold text-[#A85A1E]">No se envían: {previa.sin_admin.length} OT sin administrador</p>
          <ul className="mt-1 max-h-36 overflow-auto text-xs text-[#5E5954]">{previa.sin_admin.map(s => <li key={s.ot}>{s.ot} · {s.cliente || '—'} · {s.paradas} parada(s)</li>)}</ul>
          {previa.gestor && <Link href="/despacho/guias?vista=envios" className="mt-1 inline-block font-semibold text-[#1F5C99] hover:underline">Registrar administradores</Link>}</div>}
        {previa.sin_ot > 0 && <p className="text-xs text-[#6B655F]">{previa.sin_ot} parada(s) sin OT (compras, servicios) tampoco se envían.</p>}
      </>}
    </div>
  </Modal>
}
