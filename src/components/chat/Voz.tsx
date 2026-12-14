'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Mic, MicOff, PhoneOff, Users } from 'lucide-react'
import { seguro, timbre, unirseConversacion, type ChatEntorno } from './chatUtil'

// Llamada de voz por conversación: malla WebRTC (cada sesión conectada con cada otra; pensado para 2–8 personas).
// - Cada sesión anuncia «hola» al entrar y cada 8 s: quien todavía no tiene conexión con ella le envía la oferta.
//   Así nadie queda «esperando» si se perdió un anuncio, y una conexión caída se rehace sola.
// - Ofertas cruzadas (2 sesiones se ofrecen a la vez): cede la de clave menor (par «cortés»).
// - Conexiones por sesión («usuario:sid»): la misma persona puede estar en 2 pestañas o PC.
// - «fin» lo publica quien sale cuando ya no queda ninguna otra sesión presente.
// Señalización por el canal privado «chat-c:<conversación>» (solo miembros), evento «voz».
function iceServers(): RTCIceServer[] {
  try { return JSON.parse(process.env.NEXT_PUBLIC_CHAT_ICE || '[]') as RTCIceServer[] } catch { return [] }
}
type Senal = { t: 'hola' | 'oferta' | 'respuesta' | 'ice' | 'adios' | 'rechazo'; de: string; sid: string; para?: string; psid?: string; nombre?: string; sdp?: RTCSessionDescriptionInit; cand?: RTCIceCandidateInit }
type Par = { pc: RTCPeerConnection; nombre: string; usuario: string; cola: RTCIceCandidateInit[]; stream: MediaStream | null; plazo: number; ofrezco: boolean }
export type Participante = { clave: string; nombre: string; conectado: boolean; stream: MediaStream | null }
export type Llamada = { conv: string; titulo: string; silencio: boolean; participantes: Participante[] }
type Actual = {
  conv: string; titulo: string; sid: string; mic: MediaStream; pares: Map<string, Par>; presentes: Map<string, number>
  iceEnEspera: Map<string, RTCIceCandidateInit[]>; canal: ReturnType<typeof unirseConversacion>; anuncio: number
  directo: boolean; tono: (() => void) | null; plazoTono: number
}
const ANUNCIO_MS = 8000
const PLAZO_MS = 20_000

export function useLlamada(entorno: ChatEntorno, yo: string | null, miNombre: string) {
  const supabase = entorno.supabase
  const [llamada, setLlamada] = useState<Llamada | null>(null)
  const actual = useRef<Actual | null>(null)
  const entrando = useRef(false)
  const montado = useRef(true)
  useEffect(() => { montado.current = true; return () => { montado.current = false } }, [])

  const refrescar = useCallback(() => {
    const a = actual.current
    if (!a) return setLlamada(null)
    setLlamada(l => ({
      conv: a.conv, titulo: a.titulo, silencio: l?.conv === a.conv ? l.silencio : false,
      participantes: [...a.pares.entries()].map(([clave, p]) => ({ clave, nombre: p.nombre, conectado: p.pc.connectionState === 'connected', stream: p.stream })),
    }))
  }, [])

  const avisarFin = useCallback((conv: string, alCerrar: boolean) => {
    const tk = entorno.token()
    if (alCerrar && tk) {
      void fetch(`${entorno.apiUrl}/rest/v1/rpc/chat_enviar`, {
        method: 'POST', keepalive: true,
        headers: { 'Content-Type': 'application/json', apikey: entorno.anonKey, Authorization: `Bearer ${tk}` },
        body: JSON.stringify({ p_conv: conv, p_texto: 'fin', p_tipo: 'llamada' }),
      }).catch(() => undefined)
    } else {
      // supabase.rpc solo envía la petición cuando alguien espera su resultado
      void supabase.rpc('chat_enviar', { p_conv: conv, p_texto: 'fin', p_tipo: 'llamada' }).then(() => undefined, () => undefined)
    }
  }, [supabase, entorno])

  const colgar = useCallback((alCerrar = false) => {
    const a = actual.current
    if (!a) return
    actual.current = null
    window.clearInterval(a.anuncio)
    a.tono?.(); window.clearTimeout(a.plazoTono)
    if (yo) void a.canal.enviar('voz', { t: 'adios', de: yo, sid: a.sid } satisfies Senal).catch(() => undefined)
    a.pares.forEach(p => { window.clearTimeout(p.plazo); p.pc.close() })
    a.mic.getTracks().forEach(t => t.stop())
    // Presentes = otras sesiones con señales en los últimos 20 s (la despedida de alguien pudo perderse)
    const vivas = [...a.presentes.values()].filter(t => Date.now() - t < 20_000).length
    if (!vivas) avisarFin(a.conv, alCerrar)                       // era la última sesión: la llamada terminó
    setLlamada(null)
    if (!alCerrar) window.setTimeout(() => a.canal.salir(), 1500)
  }, [yo, avisarFin])

  const unirse = useCallback(async (conv: string, titulo: string, iniciar: boolean, directo = false) => {
    if (!yo || entrando.current || actual.current?.conv === conv) return
    if (!seguro() || !navigator.mediaDevices?.getUserMedia) {
      toast.error(`Para usar el micrófono entre al ${entorno.app} por ${entorno.urlHttps} (el navegador lo exige con conexión segura).`, { duration: 12_000 })
      return
    }
    entrando.current = true
    let mic: MediaStream
    try {
      mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false })
    } catch (e) {
      entrando.current = false
      toast.error((e as Error).name === 'NotAllowedError'
        ? 'El navegador no tiene permiso para el micrófono. Permítalo en el candado de la barra de direcciones.'
        : 'No se encontró un micrófono en esta PC.')
      return
    }
    entrando.current = false
    if (!montado.current || actual.current?.conv === conv) { mic.getTracks().forEach(t => t.stop()); return }
    if (actual.current) colgar()

    const sid = crypto.randomUUID()
    const miClave = `${yo}:${sid}`
    const pares = new Map<string, Par>()
    const presentes = new Map<string, number>()   // clave → última señal
    const iceEnEspera = new Map<string, RTCIceCandidateInit[]>()
    const callarTono = () => { const a = actual.current; if (a?.sid === sid && a.tono) { a.tono(); a.tono = null; window.clearTimeout(a.plazoTono) } }
    const cerrar = (clave: string, p?: Par) => {
      const x = pares.get(clave)
      if (!x || (p && x !== p)) return
      window.clearTimeout(x.plazo); x.pc.close(); pares.delete(clave); refrescar()
    }
    const nuevoPar = (clave: string, usuario: string, psid: string, nombre: string, ofrezco: boolean) => {
      cerrar(clave)
      const pc = new RTCPeerConnection({ iceServers: iceServers() })
      const par: Par = { pc, nombre, usuario, cola: iceEnEspera.get(clave) || [], stream: null, plazo: 0, ofrezco }
      iceEnEspera.delete(clave)
      // Si no conecta en 20 s, se descarta (el próximo «hola» lo vuelve a intentar)
      par.plazo = window.setTimeout(() => { if (pc.connectionState !== 'connected') cerrar(clave, par) }, PLAZO_MS)
      pares.set(clave, par)
      mic.getTracks().forEach(t => pc.addTrack(t, mic))
      pc.ontrack = ev => { par.stream = ev.streams[0] || new MediaStream([ev.track]); refrescar() }
      pc.onicecandidate = ev => { if (ev.candidate) void canal.enviar('voz', { t: 'ice', de: yo, sid, para: usuario, psid, cand: ev.candidate.toJSON() } satisfies Senal) }
      pc.onconnectionstatechange = () => {
        if (['failed', 'closed'].includes(pc.connectionState)) return cerrar(clave, par)
        if (pc.connectionState === 'connected') callarTono()                  // alguien contestó
        refrescar()
      }
      refrescar()
      return par
    }
    const canal = unirseConversacion(supabase, conv, (evento, d) => {
      if (evento !== 'voz') return
      const s = d as unknown as Senal
      const a = actual.current
      if (!a || a.sid !== sid || !s.de || !s.sid || s.sid === sid) return
      const clave = `${s.de}:${s.sid}`
      if (s.t === 'rechazo') {
        if (!a.tono) return                                                   // solo importa mientras suena el tono de espera
        toast(`${s.nombre || 'El otro usuario'} no puede contestar ahora.`)
        if (a.directo && ![...pares.values()].some(p => p.pc.connectionState === 'connected')) colgar()
        return
      }
      if (s.t === 'adios') { presentes.delete(clave); cerrar(clave); return }
      presentes.set(clave, Date.now())
      if (s.t === 'hola') {
        if (pares.has(clave)) return                                          // ya hay conexión (o en curso) con esa sesión
        void (async () => {
          const { data: ok, error } = await supabase.rpc('chat_es_miembro_de', { p_conv: conv, p_user: s.de })
          if (error || !ok || actual.current !== a || pares.has(clave)) return  // si la RPC falló, el próximo «hola» reintenta
          const par = nuevoPar(clave, s.de, s.sid, s.nombre || 'Participante', true)
          const oferta = await par.pc.createOffer()
          if (pares.get(clave) !== par) return
          await par.pc.setLocalDescription(oferta)
          if (pares.get(clave) !== par) return
          await canal.enviar('voz', { t: 'oferta', de: yo, sid, para: s.de, psid: s.sid, nombre: miNombre, sdp: par.pc.localDescription!.toJSON() } satisfies Senal)
        })().catch(() => { const p = pares.get(clave); if (p?.ofrezco && !p.pc.remoteDescription) cerrar(clave, p) })
        return
      }
      if (s.para !== yo || s.psid !== sid) return                             // no es para esta sesión
      if (s.t === 'oferta' && s.sdp) {
        const previo = pares.get(clave)
        // Ofertas cruzadas: si yo también estoy ofreciendo a esa sesión, cede la clave menor
        if (previo?.ofrezco && !previo.pc.remoteDescription && miClave > clave) return
        const par = nuevoPar(clave, s.de, s.sid, s.nombre || 'Participante', false)
        void (async () => {
          await par.pc.setRemoteDescription(s.sdp!)
          for (const c of par.cola) await par.pc.addIceCandidate(c).catch(() => undefined)
          par.cola = []
          const resp = await par.pc.createAnswer()
          if (pares.get(clave) !== par) return
          await par.pc.setLocalDescription(resp)
          await canal.enviar('voz', { t: 'respuesta', de: yo, sid, para: s.de, psid: s.sid, sdp: par.pc.localDescription!.toJSON() } satisfies Senal)
        })().catch(() => cerrar(clave, par))
        return
      }
      const par = pares.get(clave)
      if (s.t === 'ice' && s.cand) {
        if (!par) { iceEnEspera.set(clave, [...(iceEnEspera.get(clave) || []), s.cand].slice(-50)); return }   // llegó antes que la oferta
        if (par.pc.remoteDescription) void par.pc.addIceCandidate(s.cand).catch(() => undefined)
        else par.cola.push(s.cand)
      } else if (s.t === 'respuesta' && s.sdp && par && par.pc.signalingState === 'have-local-offer') {
        void par.pc.setRemoteDescription(s.sdp).then(async () => {
          for (const c of par.cola) await par.pc.addIceCandidate(c).catch(() => undefined)
          par.cola = []
        }).catch(() => cerrar(clave, par))
      }
    })
    const hola = () => canal.enviar('voz', { t: 'hola', de: yo, sid, nombre: miNombre } satisfies Senal).catch(() => false)
    const anuncio = window.setInterval(() => { if (actual.current?.sid === sid) void hola() }, ANUNCIO_MS)
    actual.current = { conv, titulo, sid, mic, pares, presentes, iceEnEspera, canal, anuncio, directo, tono: null, plazoTono: 0 }
    if (iniciar) {
      // Tono de espera hasta que alguien conteste (máx. 45 s; la llamada sigue abierta)
      const a = actual.current
      a.tono = timbre('saliente')
      a.plazoTono = window.setTimeout(() => {
        if (actual.current !== a || !a.tono) return
        callarTono()
        if (![...pares.values()].some(p => p.pc.connectionState === 'connected')) toast('Nadie contestó todavía. Puede seguir esperando o colgar.')
      }, 45_000)
    }
    setLlamada({ conv, titulo, silencio: false, participantes: [] })
    if (iniciar) {
      const { data, error } = await supabase.rpc('chat_enviar', { p_conv: conv, p_texto: 'inicio', p_tipo: 'llamada' })
      if (error || !data?.success) toast.error('No se pudo avisar de la llamada en el chat.')
    }
    if (!(await hola()) && actual.current?.sid === sid) toast.error('No se pudo conectar con la llamada todavía; se seguirá intentando.')
  }, [supabase, entorno, yo, miNombre, colgar, refrescar])

  // Rechazar una llamada entrante: avisa a quien llama (deja de sonarle el tono)
  const rechazar = useCallback((conv: string) => {
    if (!yo) return
    const canal = unirseConversacion(supabase, conv, () => undefined)
    void canal.enviar('voz', { t: 'rechazo', de: yo, sid: crypto.randomUUID(), nombre: miNombre } satisfies Senal)
      .catch(() => false).finally(() => window.setTimeout(() => canal.salir(), 1500))
  }, [supabase, yo, miNombre])

  const silenciar = useCallback(() => {
    const a = actual.current
    if (!a) return
    const silencio = a.mic.getAudioTracks().some(t => t.enabled)
    a.mic.getAudioTracks().forEach(t => { t.enabled = !silencio })
    setLlamada(l => l && { ...l, silencio })
  }, [])

  const salida = useRef((alCerrar: boolean) => colgar(alCerrar))
  useEffect(() => { salida.current = (alCerrar: boolean) => colgar(alCerrar) }, [colgar])
  useEffect(() => {
    const f = () => salida.current(true)
    window.addEventListener('pagehide', f)
    return () => { window.removeEventListener('pagehide', f); salida.current(false) }
  }, [])

  return { llamada, unirse, colgar, silenciar, rechazar }
}

function Audio({ stream }: { stream: MediaStream | null }) {
  const ref = useRef<HTMLAudioElement>(null)
  useEffect(() => { if (ref.current && ref.current.srcObject !== stream) { ref.current.srcObject = stream; void ref.current.play().catch(() => undefined) } }, [stream])
  return <audio ref={ref} autoPlay />
}

// Barra de la llamada en curso (arriba al centro) y el audio de cada participante
export function BarraLlamada({ l, onSilenciar, onColgar, arriba }: { l: Llamada; onSilenciar: () => void; onColgar: () => void; arriba: string }) {
  const conectados = l.participantes.filter(p => p.conectado)
  const nombres = [...new Set(conectados.map(p => p.nombre.split(' ')[0]))]
  return (
    <div role="status" className={`fixed left-1/2 ${arriba} z-[70] flex max-w-[calc(100vw-1rem)] -translate-x-1/2 items-center gap-2 rounded-full bg-emerald-700 py-1.5 pl-4 pr-1.5 text-sm font-semibold text-white shadow-xl print:hidden`}>
      <Users size={16} className={conectados.length ? '' : 'animate-pulse'} />
      <span className="truncate" title={conectados.map(p => p.nombre).join(', ')}>
        Llamada · {l.titulo} · {nombres.length ? nombres.join(', ') : 'esperando a otros…'}
      </span>
      <button type="button" onClick={onSilenciar} aria-pressed={l.silencio} aria-label={l.silencio ? 'Activar micrófono' : 'Silenciar micrófono'}
        title={l.silencio ? 'Activar micrófono' : 'Silenciar micrófono'}
        className={`rounded-full p-1.5 ${l.silencio ? 'bg-white text-emerald-800' : 'hover:bg-white/15'}`}>{l.silencio ? <MicOff size={16} /> : <Mic size={16} />}</button>
      <button type="button" onClick={onColgar} aria-label="Colgar" title="Salir de la llamada" className="flex items-center gap-1 rounded-full bg-red-600 px-3 py-1 text-xs font-bold hover:bg-red-700">
        <PhoneOff size={14} />Colgar</button>
      {l.participantes.map(p => <Audio key={p.clave} stream={p.stream} />)}
    </div>
  )
}
