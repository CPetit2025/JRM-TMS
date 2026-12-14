'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { toast } from 'sonner'
import { Loader2, Maximize2, Minimize2, MonitorUp, Volume2, VolumeX, X } from 'lucide-react'
import { puedeCapturar, unirseConversacion, URL_HTTPS } from './chatUtil'

// Pantalla compartida: WebRTC punto a punto dentro de la red (sin servidor de medios). Quien comparte crea una conexión
// por espectador; la señalización (oferta, respuesta, candidatos ICE) va por el canal privado «chat-c:<conversación>»,
// al que solo se unen sus miembros (RLS de Realtime). Cada «Ver» abre una sesión con su propio id (sid) y cada señal dice
// quién la manda (r: 'e' emisor, 'v' espectador): así no se mezclan sesiones ni conexiones en ambos sentidos.
// Servidores ICE opcionales (p. ej. un TURN interno) en NEXT_PUBLIC_CHAT_ICE como JSON; por defecto, solo la red local.
function iceServers(): RTCIceServer[] {
  try { return JSON.parse(process.env.NEXT_PUBLIC_CHAT_ICE || '[]') as RTCIceServer[] } catch { return [] }
}
type Senal = { t: string; r: 'e' | 'v'; de: string; para?: string; sid?: string; nombre?: string; sdp?: RTCSessionDescriptionInit; cand?: RTCIceCandidateInit }
type Compartiendo = { conv: string; titulo: string; espectadores: number }
type Viendo = { conv: string; de: string; nombre: string; estado: 'conectando' | 'en_vivo' | 'terminado' | 'error'; stream: MediaStream | null }
type Par = { pc: RTCPeerConnection; sid: string; cola: RTCIceCandidateInit[]; plazo: number }
const PLAZO_MS = 20_000

export function usePantalla(supabase: SupabaseClient, yo: string | null, miNombre: string) {
  const [compartiendo, setCompartiendo] = useState<Compartiendo | null>(null)
  const [viendo, setViendo] = useState<Viendo | null>(null)
  const emisor = useRef<{ conv: string; stream: MediaStream; peers: Map<string, Par>; canal: ReturnType<typeof unirseConversacion> } | null>(null)
  const receptor = useRef<{ conv: string; de: string; sid: string; pc: RTCPeerConnection | null; canal: ReturnType<typeof unirseConversacion>; cola: RTCIceCandidateInit[]; espera: number; corte: number } | null>(null)
  // Token para avisar «fin» con keepalive al cerrar la pestaña (no se puede esperar a getSession en pagehide)
  const token = useRef<string | null>(null)
  useEffect(() => {
    void supabase.auth.getSession().then(({ data }) => { token.current = data.session?.access_token ?? null })
    const { data } = supabase.auth.onAuthStateChange((_e, s) => { token.current = s?.access_token ?? null })
    return () => data.subscription.unsubscribe()
  }, [supabase])

  const contar = (peers: Map<string, Par>) => setCompartiendo(c => c && { ...c, espectadores: [...peers.values()].filter(p => p.pc.connectionState === 'connected').length })

  const detener = useCallback(async (avisar = true, alCerrar = false) => {
    const e = emisor.current
    if (!e) return
    emisor.current = null
    e.stream.getTracks().forEach(t => t.stop())
    e.peers.forEach(p => { window.clearTimeout(p.plazo); p.pc.close() })
    setCompartiendo(null)
    if (avisar && yo) {
      void e.canal.enviar('pantalla', { t: 'fin', r: 'e', de: yo } satisfies Senal).catch(() => undefined)
      if (alCerrar && token.current) {
        // La pestaña se cierra: fetch con keepalive sobrevive a la descarga de la página
        void fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/rpc/chat_enviar`, {
          method: 'POST', keepalive: true,
          headers: { 'Content-Type': 'application/json', apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, Authorization: `Bearer ${token.current}` },
          body: JSON.stringify({ p_conv: e.conv, p_texto: 'fin', p_tipo: 'pantalla' }),
        }).catch(() => undefined)
      } else {
        await supabase.rpc('chat_enviar', { p_conv: e.conv, p_texto: 'fin', p_tipo: 'pantalla' })
      }
    }
    if (!alCerrar) window.setTimeout(() => e.canal.salir(), 1500)        // dar tiempo a que salga el «fin»
  }, [supabase, yo])

  const dejarDeVer = useCallback(() => {
    const r = receptor.current
    if (r) {
      receptor.current = null
      window.clearTimeout(r.espera); window.clearTimeout(r.corte)
      if (yo) void r.canal.enviar('pantalla', { t: 'salir', r: 'v', de: yo, para: r.de, sid: r.sid } satisfies Senal).catch(() => undefined)
      r.pc?.close()
      window.setTimeout(() => r.canal.salir(), 1000)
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
      stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15, max: 30 } }, audio: true })   // Chrome ofrece «Compartir también el audio»
    } catch { return }                                                       // canceló la selección
    const peers = new Map<string, Par>()
    const cerrarPar = (quien: string, p?: Par) => {
      const x = peers.get(quien)
      if (!x || (p && x !== p)) return
      window.clearTimeout(x.plazo); x.pc.close(); peers.delete(quien); contar(peers)
    }
    const canal = unirseConversacion(supabase, conv, (evento, d) => {
      if (evento !== 'pantalla') return
      const s = d as unknown as Senal
      const e = emisor.current
      if (!e || e.conv !== conv || s.r !== 'v' || s.para !== yo || !s.sid) return
      if (s.t === 'unirse') {
        void (async () => {
          // Solo miembros actuales de la conversación (alguien quitado del grupo podría seguir conectado al canal)
          const { data: ok } = await supabase.rpc('chat_es_miembro_de', { p_conv: conv, p_user: s.de })
          if (!ok || emisor.current !== e) return
          cerrarPar(s.de)
          const pc = new RTCPeerConnection({ iceServers: iceServers() })
          const par: Par = { pc, sid: s.sid!, cola: [], plazo: 0 }
          par.plazo = window.setTimeout(() => { if (pc.connectionState !== 'connected') cerrarPar(s.de, par) }, PLAZO_MS)
          peers.set(s.de, par)
          e.stream.getTracks().forEach(t => pc.addTrack(t, e.stream))
          pc.onicecandidate = ev => { if (ev.candidate) void canal.enviar('pantalla', { t: 'ice', r: 'e', de: yo, para: s.de, sid: par.sid, cand: ev.candidate.toJSON() }) }
          pc.onconnectionstatechange = () => {
            if (['failed', 'closed'].includes(pc.connectionState)) cerrarPar(s.de, par)
            else contar(peers)
          }
          const oferta = await pc.createOffer()
          await pc.setLocalDescription(oferta)
          await canal.enviar('pantalla', { t: 'oferta', r: 'e', de: yo, para: s.de, sid: par.sid, nombre: miNombre, sdp: pc.localDescription!.toJSON() })
        })().catch(() => cerrarPar(s.de))
        return
      }
      const par = peers.get(s.de)
      if (!par || par.sid !== s.sid) return                                   // señal de otra sesión
      if (s.t === 'respuesta' && s.sdp) {
        void par.pc.setRemoteDescription(s.sdp).then(async () => {
          for (const c of par.cola) await par.pc.addIceCandidate(c).catch(() => undefined)
          par.cola = []
        }).catch(() => cerrarPar(s.de, par))
      } else if (s.t === 'ice' && s.cand) {
        if (par.pc.remoteDescription) void par.pc.addIceCandidate(s.cand).catch(() => undefined)
        else par.cola.push(s.cand)
      } else if (s.t === 'salir') cerrarPar(s.de, par)
    })
    emisor.current = { conv, stream, peers, canal }
    stream.getVideoTracks()[0]?.addEventListener('ended', () => { void detener() })   // «Dejar de compartir» del navegador
    setCompartiendo({ conv, titulo, espectadores: 0 })
    const { data, error } = await supabase.rpc('chat_enviar', { p_conv: conv, p_texto: 'inicio', p_tipo: 'pantalla' })
    if (error || !data?.success) toast.error('No se pudo avisar en el chat; los demás no verán el botón «Ver pantalla».')
  }, [supabase, yo, miNombre, detener])

  const ver = useCallback((conv: string, de: string, nombre: string) => {
    if (!yo || de === yo) return
    dejarDeVer()
    const sid = crypto.randomUUID()
    const canal = unirseConversacion(supabase, conv, (evento, d) => {
      if (evento !== 'pantalla') return
      const s = d as unknown as Senal
      const r = receptor.current
      if (!r || r.sid !== sid || s.r !== 'e' || s.de !== r.de) return
      if (s.t === 'fin') {
        r.pc?.close(); r.pc = null
        setViendo(v => v && { ...v, estado: 'terminado', stream: null })
        return
      }
      if (s.para !== yo || s.sid !== sid) return
      if (s.t === 'oferta' && s.sdp) {
        if (r.pc) return                                                      // ya hay una oferta en curso para esta sesión
        window.clearTimeout(r.espera)
        const pc = new RTCPeerConnection({ iceServers: iceServers() })
        r.pc = pc
        pc.ontrack = ev => setViendo(v => v && { ...v, estado: 'en_vivo', stream: ev.streams[0] || new MediaStream([ev.track]) })
        pc.onicecandidate = ev => { if (ev.candidate) void canal.enviar('pantalla', { t: 'ice', r: 'v', de: yo, para: s.de, sid, cand: ev.candidate.toJSON() }) }
        pc.onconnectionstatechange = () => {
          window.clearTimeout(r.corte)
          if (pc.connectionState === 'failed') setViendo(v => v && { ...v, estado: v.stream ? 'terminado' : 'error' })
          else if (pc.connectionState === 'closed') setViendo(v => v && { ...v, estado: 'terminado' })
          // «disconnected» puede ser un corte breve: si dura 6 s, se da por terminada
          else if (pc.connectionState === 'disconnected') r.corte = window.setTimeout(() => setViendo(v => v && { ...v, estado: 'terminado' }), 6000)
        }
        void (async () => {
          await pc.setRemoteDescription(s.sdp!)
          for (const c of r.cola) await pc.addIceCandidate(c).catch(() => undefined)
          r.cola = []
          const resp = await pc.createAnswer()
          await pc.setLocalDescription(resp)
          await canal.enviar('pantalla', { t: 'respuesta', r: 'v', de: yo, para: s.de, sid, sdp: pc.localDescription!.toJSON() })
        })().catch(() => setViendo(v => v && { ...v, estado: 'error' }))
      } else if (s.t === 'ice' && s.cand) {
        if (r.pc?.remoteDescription) void r.pc.addIceCandidate(s.cand).catch(() => undefined)
        else r.cola.push(s.cand)
      }
    })
    // Si en 12 s no llega la oferta, quien compartía ya no está transmitiendo
    const espera = window.setTimeout(() => setViendo(v => v && v.estado === 'conectando' ? { ...v, estado: 'terminado' } : v), 12_000)
    receptor.current = { conv, de, sid, pc: null, canal, cola: [], espera, corte: 0 }
    setViendo({ conv, de, nombre, estado: 'conectando', stream: null })
    void canal.enviar('pantalla', { t: 'unirse', r: 'v', de: yo, para: de, sid } satisfies Senal)
  }, [supabase, yo, dejarDeVer])

  // Al cerrar la pestaña o desmontar: cortar todo (con keepalive para que llegue el aviso «fin»)
  const limpiar = useRef((alCerrar: boolean) => { void detener(true, alCerrar); dejarDeVer() })
  useEffect(() => { limpiar.current = (alCerrar: boolean) => { void detener(true, alCerrar); dejarDeVer() } }, [detener, dejarDeVer])
  useEffect(() => {
    const f = () => limpiar.current(true)
    window.addEventListener('pagehide', f)
    return () => { window.removeEventListener('pagehide', f); limpiar.current(false) }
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
  const [mudo, setMudo] = useState(false)
  const conAudio = !!v.stream?.getAudioTracks().length
  useEffect(() => { if (video.current && video.current.srcObject !== v.stream) video.current.srcObject = v.stream }, [v.stream])
  const completa = () => { void caja.current?.requestFullscreen?.() }
  return (
    <div ref={caja} role="dialog" aria-label={`Pantalla de ${v.nombre}`}
      className={`fixed z-[65] flex flex-col overflow-hidden rounded-xl bg-black shadow-2xl print:hidden ${mini ? 'bottom-24 left-4 h-56 w-96 max-w-[calc(100vw-2rem)]' : 'inset-3 md:inset-8'}`}>
      <div className="flex items-center gap-2 bg-[#1F1D1B] px-3 py-2 text-white">
        <MonitorUp size={16} />
        <span className="min-w-0 flex-1 truncate text-sm font-semibold">Pantalla de {v.nombre}</span>
        {conAudio && <button type="button" onClick={() => setMudo(m => !m)} aria-pressed={mudo} aria-label={mudo ? 'Activar sonido' : 'Silenciar sonido'} title={mudo ? 'Activar sonido' : 'Silenciar sonido'} className="rounded p-1 hover:bg-white/10">
          {mudo ? <VolumeX size={16} /> : <Volume2 size={16} />}</button>}
        {!mini && <button type="button" onClick={completa} className="rounded px-2 py-1 text-xs hover:bg-white/10">Pantalla completa</button>}
        <button type="button" onClick={() => setMini(m => !m)} aria-label={mini ? 'Agrandar' : 'Achicar'} className="rounded p-1 hover:bg-white/10">
          {mini ? <Maximize2 size={16} /> : <Minimize2 size={16} />}</button>
        <button type="button" onClick={onCerrar} aria-label="Dejar de ver" className="rounded p-1 hover:bg-white/10"><X size={18} /></button>
      </div>
      <div className="relative flex flex-1 items-center justify-center">
        <video ref={video} autoPlay playsInline muted={mudo} className={`h-full w-full object-contain ${v.estado === 'en_vivo' ? '' : 'hidden'}`} />
        {v.estado === 'conectando' && <p className="flex items-center gap-2 text-sm text-slate-300"><Loader2 size={16} className="animate-spin" />Conectando con la pantalla de {v.nombre}…</p>}
        {v.estado === 'terminado' && <p className="text-sm text-slate-300">{v.nombre} ya no está compartiendo su pantalla.</p>}
        {v.estado === 'error' && <p className="max-w-md px-4 text-center text-sm text-slate-300">No se pudo conectar con la PC de {v.nombre}. Ambas PC deben estar en la red de la oficina; si el problema sigue, avise a sistemas.</p>}
      </div>
    </div>
  )
}
