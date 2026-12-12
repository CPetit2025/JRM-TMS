'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { toast } from 'sonner'
import { Loader2, Maximize2, Minimize2, MonitorUp, X } from 'lucide-react'
import { puedeCapturar, unirseConversacion, URL_HTTPS } from './chatUtil'

// Pantalla compartida: WebRTC punto a punto dentro de la red (sin servidor de medios). Quien comparte crea una conexión
// por espectador; la señalización (oferta, respuesta, candidatos ICE) va por el canal privado «chat-c:<conversación>».
// Servidores ICE opcionales (p. ej. un TURN interno) en NEXT_PUBLIC_CHAT_ICE como JSON; por defecto, solo la red local.
function iceServers(): RTCIceServer[] {
  try { return JSON.parse(process.env.NEXT_PUBLIC_CHAT_ICE || '[]') as RTCIceServer[] } catch { return [] }
}
type Senal = { t: string; de: string; para?: string; nombre?: string; sdp?: RTCSessionDescriptionInit; cand?: RTCIceCandidateInit }
type Compartiendo = { conv: string; titulo: string; espectadores: number }
type Viendo = { conv: string; de: string; nombre: string; estado: 'conectando' | 'en_vivo' | 'terminado' | 'error'; stream: MediaStream | null }

export function usePantalla(supabase: SupabaseClient, yo: string | null, miNombre: string) {
  const [compartiendo, setCompartiendo] = useState<Compartiendo | null>(null)
  const [viendo, setViendo] = useState<Viendo | null>(null)
  const emisor = useRef<{ conv: string; stream: MediaStream; peers: Map<string, RTCPeerConnection>; canal: ReturnType<typeof unirseConversacion> } | null>(null)
  const receptor = useRef<{ conv: string; de: string; pc: RTCPeerConnection | null; canal: ReturnType<typeof unirseConversacion>; cola: RTCIceCandidateInit[]; espera: number } | null>(null)
  const colaEmisor = useRef(new Map<string, RTCIceCandidateInit[]>())

  const detener = useCallback(async (avisar = true) => {
    const e = emisor.current
    if (!e) return
    emisor.current = null
    e.stream.getTracks().forEach(t => t.stop())
    e.peers.forEach(pc => pc.close())
    colaEmisor.current.clear()
    setCompartiendo(null)
    if (avisar && yo) {
      await e.canal.enviar('pantalla', { t: 'fin', de: yo } satisfies Senal).catch(() => undefined)
      await supabase.rpc('chat_enviar', { p_conv: e.conv, p_texto: 'fin', p_tipo: 'pantalla' })
    }
    e.canal.salir()
  }, [supabase, yo])

  const dejarDeVer = useCallback(() => {
    const r = receptor.current
    if (r) {
      receptor.current = null
      window.clearTimeout(r.espera)
      if (yo) void r.canal.enviar('pantalla', { t: 'salir', de: yo, para: r.de } satisfies Senal).catch(() => undefined)
      r.pc?.close()
      r.canal.salir()
    }
    setViendo(null)
  }, [yo])

  const compartir = useCallback(async (conv: string, titulo: string) => {
    if (!yo) return
    if (!puedeCapturar()) {
      toast.error(`Para compartir pantalla entre al TMS por ${URL_HTTPS} (el navegador lo exige con conexión segura).`, { duration: 12_000 })
      return
    }
    if (emisor.current) await detener()
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15, max: 30 } }, audio: false })
    } catch { return }                                                       // canceló la selección
    const peers = new Map<string, RTCPeerConnection>()
    const canal = unirseConversacion(supabase, conv, (evento, d) => {
      if (evento !== 'pantalla') return
      const s = d as unknown as Senal
      const e = emisor.current
      if (!e || e.conv !== conv || (s.para && s.para !== yo)) return
      if (s.t === 'unirse') {
        peers.get(s.de)?.close()
        const pc = new RTCPeerConnection({ iceServers: iceServers() })
        peers.set(s.de, pc)
        e.stream.getTracks().forEach(t => pc.addTrack(t, e.stream))
        pc.onicecandidate = ev => { if (ev.candidate) void canal.enviar('pantalla', { t: 'ice', de: yo, para: s.de, cand: ev.candidate.toJSON() }) }
        pc.onconnectionstatechange = () => {
          if (['failed', 'closed'].includes(pc.connectionState)) { pc.close(); if (peers.get(s.de) === pc) peers.delete(s.de) }
          setCompartiendo(c => c && { ...c, espectadores: [...peers.values()].filter(p => p.connectionState === 'connected').length })
        }
        void (async () => {
          const oferta = await pc.createOffer()
          await pc.setLocalDescription(oferta)
          await canal.enviar('pantalla', { t: 'oferta', de: yo, para: s.de, nombre: miNombre, sdp: pc.localDescription!.toJSON() })
        })()
      } else if (s.t === 'respuesta' && s.sdp) {
        const pc = peers.get(s.de)
        if (pc) void pc.setRemoteDescription(s.sdp).then(async () => {
          for (const c of colaEmisor.current.get(s.de) || []) await pc.addIceCandidate(c).catch(() => undefined)
          colaEmisor.current.delete(s.de)
        })
      } else if (s.t === 'ice' && s.cand) {
        const pc = peers.get(s.de)
        if (pc?.remoteDescription) void pc.addIceCandidate(s.cand).catch(() => undefined)
        else colaEmisor.current.set(s.de, [...(colaEmisor.current.get(s.de) || []), s.cand])
      } else if (s.t === 'salir') {
        peers.get(s.de)?.close(); peers.delete(s.de)
        setCompartiendo(c => c && { ...c, espectadores: peers.size })
      }
    })
    emisor.current = { conv, stream, peers, canal }
    stream.getVideoTracks()[0]?.addEventListener('ended', () => { void detener() })   // «Dejar de compartir» del navegador
    setCompartiendo({ conv, titulo, espectadores: 0 })
    await canal.enviar('pantalla', { t: 'inicio', de: yo, nombre: miNombre } satisfies Senal)
    const { data, error } = await supabase.rpc('chat_enviar', { p_conv: conv, p_texto: 'inicio', p_tipo: 'pantalla' })
    if (error || !data?.success) toast.error('No se pudo avisar en el chat; los demás no verán el botón «Ver pantalla».')
  }, [supabase, yo, miNombre, detener])

  const ver = useCallback((conv: string, de: string, nombre: string) => {
    if (!yo || de === yo) return
    dejarDeVer()
    const canal = unirseConversacion(supabase, conv, (evento, d) => {
      if (evento !== 'pantalla') return
      const s = d as unknown as Senal
      const r = receptor.current
      if (!r || r.conv !== conv || s.de !== r.de) return
      if (s.t === 'fin') {
        r.pc?.close(); r.pc = null
        setViendo(v => v && { ...v, estado: 'terminado', stream: null })
      } else if (s.t === 'oferta' && s.para === yo && s.sdp) {
        window.clearTimeout(r.espera)
        r.pc?.close()
        const pc = new RTCPeerConnection({ iceServers: iceServers() })
        r.pc = pc
        pc.ontrack = ev => setViendo(v => v && { ...v, estado: 'en_vivo', stream: ev.streams[0] || new MediaStream([ev.track]) })
        pc.onicecandidate = ev => { if (ev.candidate) void canal.enviar('pantalla', { t: 'ice', de: yo, para: s.de, cand: ev.candidate.toJSON() }) }
        pc.onconnectionstatechange = () => {
          if (pc.connectionState === 'failed') setViendo(v => v && { ...v, estado: 'error' })
        }
        void (async () => {
          await pc.setRemoteDescription(s.sdp!)
          for (const c of r.cola) await pc.addIceCandidate(c).catch(() => undefined)
          r.cola = []
          const resp = await pc.createAnswer()
          await pc.setLocalDescription(resp)
          await canal.enviar('pantalla', { t: 'respuesta', de: yo, para: s.de, sdp: pc.localDescription!.toJSON() })
        })()
      } else if (s.t === 'ice' && s.para === yo && s.cand) {
        if (r.pc?.remoteDescription) void r.pc.addIceCandidate(s.cand).catch(() => undefined)
        else r.cola.push(s.cand)
      }
    })
    // Si en 12 s no llega la oferta, quien compartía ya no está transmitiendo
    const espera = window.setTimeout(() => setViendo(v => v && v.estado === 'conectando' ? { ...v, estado: 'terminado' } : v), 12_000)
    receptor.current = { conv, de, pc: null, canal, cola: [], espera }
    setViendo({ conv, de, nombre, estado: 'conectando', stream: null })
    void canal.enviar('pantalla', { t: 'unirse', de: yo, para: de } satisfies Senal)
  }, [supabase, yo, dejarDeVer])

  // Al salir de la página o desmontar: cortar todo
  const limpiar = useRef(() => { void detener(); dejarDeVer() })
  useEffect(() => { limpiar.current = () => { void detener(); dejarDeVer() } }, [detener, dejarDeVer])
  useEffect(() => {
    const f = () => limpiar.current()
    window.addEventListener('pagehide', f)
    return () => { window.removeEventListener('pagehide', f); f() }
  }, [])

  return { compartiendo, viendo, compartir, detener, ver, dejarDeVer }
}

export function BarraCompartiendo({ c, onDetener }: { c: { titulo: string; espectadores: number }; onDetener: () => void }) {
  return (
    <div role="status" className="fixed left-1/2 top-3 z-[70] flex -translate-x-1/2 items-center gap-3 rounded-full bg-red-600 py-1.5 pl-4 pr-1.5 text-sm font-semibold text-white shadow-xl print:hidden">
      <MonitorUp size={16} className="animate-pulse" />
      <span>Compartiendo pantalla con {c.titulo} · {c.espectadores} viendo</span>
      <button type="button" onClick={onDetener} className="rounded-full bg-white px-3 py-1 text-xs font-bold text-red-700 hover:bg-red-50">Detener</button>
    </div>
  )
}

export function VisorPantalla({ v, onCerrar }: { v: Viendo; onCerrar: () => void }) {
  const video = useRef<HTMLVideoElement>(null)
  const caja = useRef<HTMLDivElement>(null)
  const [mini, setMini] = useState(false)
  useEffect(() => { if (video.current && video.current.srcObject !== v.stream) video.current.srcObject = v.stream }, [v.stream])
  const completa = () => { void caja.current?.requestFullscreen?.() }
  return (
    <div ref={caja} role="dialog" aria-label={`Pantalla de ${v.nombre}`}
      className={`fixed z-[65] flex flex-col overflow-hidden rounded-xl bg-black shadow-2xl print:hidden ${mini ? 'bottom-24 left-4 h-56 w-96 max-w-[calc(100vw-2rem)]' : 'inset-3 md:inset-8'}`}>
      <div className="flex items-center gap-2 bg-[#1F1D1B] px-3 py-2 text-white">
        <MonitorUp size={16} />
        <span className="min-w-0 flex-1 truncate text-sm font-semibold">Pantalla de {v.nombre}</span>
        {!mini && <button type="button" onClick={completa} className="rounded px-2 py-1 text-xs hover:bg-white/10">Pantalla completa</button>}
        <button type="button" onClick={() => setMini(m => !m)} aria-label={mini ? 'Agrandar' : 'Achicar'} className="rounded p-1 hover:bg-white/10">
          {mini ? <Maximize2 size={16} /> : <Minimize2 size={16} />}</button>
        <button type="button" onClick={onCerrar} aria-label="Dejar de ver" className="rounded p-1 hover:bg-white/10"><X size={18} /></button>
      </div>
      <div className="relative flex flex-1 items-center justify-center">
        <video ref={video} autoPlay playsInline muted className={`h-full w-full object-contain ${v.estado === 'en_vivo' ? '' : 'hidden'}`} />
        {v.estado === 'conectando' && <p className="flex items-center gap-2 text-sm text-slate-300"><Loader2 size={16} className="animate-spin" />Conectando con la pantalla de {v.nombre}…</p>}
        {v.estado === 'terminado' && <p className="text-sm text-slate-300">{v.nombre} ya no está compartiendo su pantalla.</p>}
        {v.estado === 'error' && <p className="max-w-md px-4 text-center text-sm text-slate-300">No se pudo conectar con la PC de {v.nombre}. Ambas PC deben estar en la red de la oficina; si el problema sigue, avise a sistemas.</p>}
      </div>
    </div>
  )
}
