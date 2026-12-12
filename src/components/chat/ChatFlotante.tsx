'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import { toast } from 'sonner'
import { ArrowLeft, Bell, Check, CheckCheck, Loader2, MessageCircle, Search, Send, X } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'

// Chat interno: burbuja flotante con los usuarios del TMS en línea y mensajes directos. Datos y reglas en la base
// (parche on-prem chat-interno.sql): latido cada 30 s, conversación abierta se refresca cada 4 s.
type Ultimo = { texto: string; creado_at: string; mio: boolean }
type Contacto = {
  id: string; nombre: string; rol: string | null; area: string | null; en_linea: boolean
  visto_at: string | null; desde_at: string | null; no_leidos: number; ultimo: Ultimo | null
}
type Latido = { yo: string; en_linea: number; no_leidos: number; ultimo_recibido: number | null; contactos: Contacto[] }
type Mensaje = { id: number; mio: boolean; texto: string; creado_at: string; leido_at: string | null }

const LATIDO_MS = 30_000
const LATIDO_ABIERTO_MS = 10_000
const CONVERSACION_MS = 4_000
const colores = ['bg-blue-600', 'bg-emerald-600', 'bg-violet-600', 'bg-amber-600', 'bg-rose-600', 'bg-cyan-700']
const color = (id: string) => colores[[...id].reduce((a, c) => a + c.charCodeAt(0), 0) % colores.length]
const iniciales = (n: string) => n.split(' ').filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?'
const hora = (v: string) => new Intl.DateTimeFormat('es-PE', { timeZone: 'America/Lima', hour: '2-digit', minute: '2-digit' }).format(new Date(v))
const diaHora = (v: string) => {
  const d = new Date(v), hoy = new Date()
  const mismoDia = d.toLocaleDateString('es-PE', { timeZone: 'America/Lima' }) === hoy.toLocaleDateString('es-PE', { timeZone: 'America/Lima' })
  return mismoDia ? hora(v) : new Intl.DateTimeFormat('es-PE', { timeZone: 'America/Lima', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }).format(d)
}
function visto(c: Contacto) {
  if (c.en_linea) return 'En línea'
  if (!c.visto_at) return 'Sin conexión reciente'
  const min = Math.round((Date.now() - Date.parse(c.visto_at)) / 60000)
  if (min < 60) return `Visto hace ${Math.max(1, min)} min`
  if (min < 24 * 60) return `Visto hace ${Math.round(min / 60)} h`
  return `Visto el ${diaHora(c.visto_at)}`
}

// Sonido corto de dos notas (Web Audio, sin archivos). El navegador solo deja sonar tras un clic o tecla en la página:
// el contexto se crea/reanuda en la primera interacción.
let audio: AudioContext | null = null
function prepararAudio() {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    if (!Ctx) return
    audio ??= new Ctx()
    if (audio.state === 'suspended') void audio.resume()
  } catch { /* sin audio */ }
}
function sonar() {
  try {
    prepararAudio()
    if (!audio || audio.state !== 'running') return
    const t0 = audio.currentTime
    for (const [i, f] of [880, 1320].entries()) {
      const o = audio.createOscillator(), g = audio.createGain()
      o.type = 'sine'; o.frequency.value = f; o.connect(g); g.connect(audio.destination)
      const s = t0 + i * 0.16
      g.gain.setValueAtTime(0, s); g.gain.linearRampToValueAtTime(0.35, s + 0.02); g.gain.exponentialRampToValueAtTime(0.001, s + 0.35)
      o.start(s); o.stop(s + 0.36)
    }
  } catch { /* sin audio */ }
}
// Notificación del sistema: solo en contexto seguro (HTTPS) y con permiso concedido.
const puedeNotificar = () => typeof window !== 'undefined' && window.isSecureContext && 'Notification' in window

function Avatar({ c, size = 'h-9 w-9' }: { c: Contacto; size?: string }) {
  return (
    <span className={`relative flex ${size} shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-white ${color(c.id)}`}>
      {iniciales(c.nombre)}
      <span className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full ring-2 ring-white ${c.en_linea ? 'bg-emerald-500' : 'bg-slate-300'}`}
        aria-hidden="true" />
    </span>
  )
}

export function ChatFlotante() {
  const supabase = useMemo(() => createClient(), [])
  const ruta = usePathname()
  const [datos, setDatos] = useState<Latido | null>(null)
  const [sinAcceso, setSinAcceso] = useState(false)
  const [abierto, setAbierto] = useState(false)
  const [conId, setConId] = useState<string | null>(null)
  const [mensajes, setMensajes] = useState<Mensaje[]>([])
  const [leidoHasta, setLeidoHasta] = useState<number | null>(null)
  const [cargandoConv, setCargandoConv] = useState(false)
  const [texto, setTexto] = useState('')
  const [enviando, setEnviando] = useState(false)
  const [buscar, setBuscar] = useState('')
  const [todos, setTodos] = useState(false)
  const [permiso, setPermiso] = useState<NotificationPermission | 'no'>(() => (puedeNotificar() ? Notification.permission : 'no'))
  const ultimoRecibido = useRef<number | null | undefined>(undefined)   // undefined = aún no hubo latido
  const conIdRef = useRef<string | null>(null)
  const abiertoRef = useRef(false)
  const lista = useRef<HTMLDivElement>(null)
  const rutaRef = useRef(ruta)
  useEffect(() => { rutaRef.current = ruta }, [ruta])
  useEffect(() => { conIdRef.current = conId }, [conId])
  useEffect(() => { abiertoRef.current = abierto }, [abierto])

  const abrirCon = useCallback((id: string) => {
    if (abiertoRef.current && conIdRef.current === id) return                // ya está abierta: no reiniciar
    setAbierto(true); setConId(id); setMensajes([]); setLeidoHasta(null); setCargandoConv(true); setTexto('')
  }, [])

  // Latido: presencia + contactos + no leídos. Avisa con un toast si llegó algo nuevo de quien no está abierto.
  const latir = useCallback(async () => {
    const { data, error } = await supabase.rpc('chat_latido', { p_ruta: rutaRef.current })
    if (error) { if (error.code === '42501') setSinAcceso(true); return }
    const d = data as Latido
    const previo = ultimoRecibido.current
    ultimoRecibido.current = d.ultimo_recibido ?? null
    setDatos(d)
    if (previo === undefined) {
      // Al entrar: avisar de lo que llegó mientras no estaba
      if (d.no_leidos > 0) {
        const de = d.contactos.find(c => c.no_leidos > 0)
        toast(`Tiene ${d.no_leidos} mensaje${d.no_leidos === 1 ? '' : 's'} sin leer en el chat`, {
          id: 'chat-pendientes', duration: 20_000, closeButton: true,
          action: de ? { label: 'Abrir', onClick: () => abrirCon(de.id) } : undefined,
        })
      }
    } else if ((d.ultimo_recibido ?? 0) > (previo ?? 0)) {
      const de = d.contactos.filter(c => c.no_leidos > 0 && c.ultimo && !c.ultimo.mio)
        .sort((a, b) => Date.parse(b.ultimo!.creado_at) - Date.parse(a.ultimo!.creado_at))[0]
      const viendo = abiertoRef.current && document.visibilityState === 'visible' && conIdRef.current === de?.id
      if (de && !viendo) {
        sonar()
        toast(`Mensaje de ${de.nombre}`, {
          id: `chat-${de.id}`, description: de.ultimo!.texto, duration: 20_000, closeButton: true,
          action: { label: 'Abrir', onClick: () => abrirCon(de.id) },
        })
        if (document.visibilityState !== 'visible' && puedeNotificar() && Notification.permission === 'granted') {
          try {
            const n = new Notification(`Mensaje de ${de.nombre}`, { body: de.ultimo!.texto, tag: `chat-${de.id}` })
            n.onclick = () => { window.focus(); abrirCon(de.id); n.close() }
          } catch { /* sin notificación */ }
        }
      }
    }
  }, [supabase, abrirCon])

  useEffect(() => {
    if (sinAcceso) return
    let vivo = true
    const tick = () => { if (vivo) void latir() }
    const alVolver = () => { if (vivo && document.visibilityState === 'visible') void latir() }
    void latir()
    const t = window.setInterval(tick, abierto ? LATIDO_ABIERTO_MS : LATIDO_MS)
    document.addEventListener('visibilitychange', alVolver)
    return () => { vivo = false; window.clearInterval(t); document.removeEventListener('visibilitychange', alVolver) }
  }, [latir, abierto, sinAcceso])

  // Conversación abierta: primero los últimos 100 mensajes, luego solo los nuevos.
  const ultimoId = useRef<number | null>(null)
  useEffect(() => { ultimoId.current = mensajes.length ? mensajes[mensajes.length - 1].id : null }, [mensajes])
  const traer = useCallback(async (id: string, inicial: boolean) => {
    const { data, error } = await supabase.rpc('chat_conversacion', { p_con: id, p_desde_id: inicial ? null : ultimoId.current })
    if (conIdRef.current !== id) return                                   // cambió de conversación mientras tanto
    setCargandoConv(false)
    if (error) { if (inicial) toast.error('No se pudo abrir la conversación'); return }
    const nuevos = (data?.mensajes || []) as Mensaje[]
    setLeidoHasta(data?.leido_hasta ?? null)
    if (inicial) setMensajes(nuevos)
    else if (nuevos.length) setMensajes(prev => [...prev, ...nuevos.filter(n => !prev.some(p => p.id === n.id))])
  }, [supabase])

  useEffect(() => {
    if (!abierto || !conId) return
    let vivo = true
    traer(conId, true).then(() => { if (vivo) void latir() })              // se marcaron leídos: actualizar la burbuja
    const t = window.setInterval(() => { if (vivo && document.visibilityState === 'visible') void traer(conId, false) }, CONVERSACION_MS)
    return () => { vivo = false; window.clearInterval(t) }
  }, [abierto, conId, traer, latir])

  // El navegador exige un clic o tecla antes de permitir sonido
  useEffect(() => {
    const listo = () => prepararAudio()
    window.addEventListener('pointerdown', listo, { once: true }); window.addEventListener('keydown', listo, { once: true })
    return () => { window.removeEventListener('pointerdown', listo); window.removeEventListener('keydown', listo) }
  }, [])

  // Mensajes sin leer en el título de la pestaña: «(2) JRM TMS»
  const noLeidos = datos?.no_leidos ?? 0
  useEffect(() => {
    const base = document.title.replace(/^\(\d+\+?\) /, '')
    document.title = noLeidos > 0 ? `(${noLeidos > 99 ? '99+' : noLeidos}) ${base}` : base
  }, [noLeidos, ruta])

  const pedirPermiso = async () => {
    if (!puedeNotificar()) return
    try { setPermiso(await Notification.requestPermission()) } catch { /* ignorado */ }
  }

  useEffect(() => { lista.current?.scrollTo({ top: lista.current.scrollHeight }) }, [mensajes.length, conId])

  const enviar = async () => {
    const t = texto.trim()
    if (!t || !conId || enviando) return
    setEnviando(true)
    const { data, error } = await supabase.rpc('chat_enviar', { p_para: conId, p_texto: t })
    setEnviando(false)
    if (error || !data?.success) return void toast.error(error?.message || data?.error || 'No se pudo enviar')
    setTexto('')
    void traer(conId, false)
  }

  if (sinAcceso || !datos) return null
  const con = datos.contactos.find(c => c.id === conId) || null
  const q = buscar.trim().toLowerCase()
  const filtrados = datos.contactos.filter(c => !q || c.nombre.toLowerCase().includes(q) || (c.rol || '').toLowerCase().includes(q) || (c.area || '').toLowerCase().includes(q))
  const enLinea = filtrados.filter(c => c.en_linea)
  const otros = filtrados.filter(c => !c.en_linea && (todos || q || c.ultimo || c.no_leidos))
  const ocultos = filtrados.filter(c => !c.en_linea).length - otros.length

  const fila = (c: Contacto) => (
    <li key={c.id}>
      <button type="button" onClick={() => abrirCon(c.id)} className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left hover:bg-slate-50">
        <Avatar c={c} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className="truncate text-sm font-semibold text-slate-800">{c.nombre}</span>
            {c.ultimo && <span className="shrink-0 text-[10px] text-slate-400">{diaHora(c.ultimo.creado_at)}</span>}
          </span>
          <span className="block truncate text-xs text-slate-500">
            {c.ultimo ? `${c.ultimo.mio ? 'Tú: ' : ''}${c.ultimo.texto}` : [c.rol, c.area].filter(Boolean).join(' · ') || visto(c)}
          </span>
        </span>
        {c.no_leidos > 0 && <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1.5 text-[10px] font-bold text-white">{c.no_leidos}</span>}
      </button>
    </li>
  )

  return (
    <div className="print:hidden">
      {abierto && (
        <section role="dialog" aria-label="Chat interno"
          className="fixed bottom-20 right-3 z-40 flex h-[min(34rem,calc(100vh-7rem))] w-[min(23rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl sm:right-5">
          {con ? (
            <>
              <header className="flex items-center gap-2 border-b border-slate-100 bg-[#1F1D1B] px-3 py-2.5 text-white">
                <button type="button" onClick={() => setConId(null)} aria-label="Volver a la lista" className="rounded p-1 hover:bg-white/10"><ArrowLeft size={18} /></button>
                <Avatar c={con} size="h-8 w-8" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">{con.nombre}</span>
                  <span className="block truncate text-[11px] text-[#D6D2CD]">{visto(con)}{con.rol ? ` · ${con.rol}` : ''}</span>
                </span>
                <button type="button" onClick={() => setAbierto(false)} aria-label="Cerrar chat" className="rounded p-1 hover:bg-white/10"><X size={18} /></button>
              </header>
              <div ref={lista} className="flex-1 space-y-1.5 overflow-y-auto bg-slate-50 px-3 py-3" aria-live="polite">
                {cargandoConv && <p className="flex items-center justify-center gap-2 py-6 text-xs text-slate-500"><Loader2 size={14} className="animate-spin" />Cargando…</p>}
                {!cargandoConv && !mensajes.length && <p className="py-6 text-center text-xs text-slate-500">Escriba el primer mensaje a {con.nombre}.</p>}
                {mensajes.map(m => (
                  <div key={m.id} className={`flex ${m.mio ? 'justify-end' : 'justify-start'}`}>
                    <div className={`max-w-[80%] rounded-2xl px-3 py-1.5 text-sm shadow-sm ${m.mio ? 'rounded-br-sm bg-[#1F1D1B] text-white' : 'rounded-bl-sm bg-white text-slate-800'}`}>
                      <p className="whitespace-pre-wrap break-words">{m.texto}</p>
                      <p className={`mt-0.5 flex items-center justify-end gap-1 text-[10px] ${m.mio ? 'text-[#D6D2CD]' : 'text-slate-400'}`}>
                        {diaHora(m.creado_at)}
                        {m.mio && (leidoHasta !== null && m.id <= leidoHasta
                          ? <CheckCheck size={12} aria-label="Leído" className="text-emerald-300" />
                          : <Check size={12} aria-label="Enviado" />)}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
              <form className="flex items-end gap-2 border-t border-slate-100 p-2" onSubmit={e => { e.preventDefault(); void enviar() }}>
                <textarea value={texto} onChange={e => setTexto(e.target.value)} rows={1} maxLength={2000} placeholder="Escriba un mensaje…"
                  aria-label={`Mensaje para ${con.nombre}`}
                  onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void enviar() } }}
                  className="max-h-28 min-h-10 flex-1 resize-none rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-[#1F1D1B] focus:outline-none" />
                <button type="submit" disabled={!texto.trim() || enviando} aria-label="Enviar"
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#1F1D1B] text-white disabled:opacity-40">
                  {enviando ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
                </button>
              </form>
            </>
          ) : (
            <>
              <header className="flex items-center justify-between gap-2 bg-[#1F1D1B] px-4 py-3 text-white">
                <span>
                  <span className="block text-sm font-bold">Chat interno</span>
                  <span className="flex items-center gap-1.5 text-[11px] text-[#D6D2CD]"><span className="h-2 w-2 rounded-full bg-emerald-400" aria-hidden="true" />{datos.en_linea} en línea</span>
                </span>
                <button type="button" onClick={() => setAbierto(false)} aria-label="Cerrar chat" className="rounded p-1 hover:bg-white/10"><X size={18} /></button>
              </header>
              {permiso === 'default' && (
                <button type="button" onClick={() => void pedirPermiso()}
                  className="mx-3 mt-3 flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-left text-xs text-amber-900 hover:bg-amber-100">
                  <Bell size={14} className="shrink-0" />Activar avisos de Windows para mensajes nuevos con el TMS en segundo plano</button>
              )}
              <label className="relative mx-3 mt-3 block">
                <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input value={buscar} onChange={e => setBuscar(e.target.value)} placeholder="Buscar por nombre, rol o área" aria-label="Buscar usuario"
                  className="min-h-9 w-full rounded-lg border border-slate-300 pl-8 pr-2 text-sm" />
              </label>
              <div className="flex-1 overflow-y-auto px-2 py-2">
                <p className="px-2 pb-1 pt-1 text-[11px] font-bold uppercase tracking-wide text-slate-500">En línea ({enLinea.length})</p>
                {enLinea.length ? <ul>{enLinea.map(fila)}</ul> : <p className="px-2 pb-2 text-xs text-slate-400">Nadie más conectado ahora.</p>}
                {(otros.length > 0 || ocultos > 0) && <p className="px-2 pb-1 pt-3 text-[11px] font-bold uppercase tracking-wide text-slate-500">{todos || q ? 'Otros usuarios' : 'Conversaciones'}</p>}
                <ul>{otros.map(fila)}</ul>
                {!q && ocultos > 0 && (
                  <button type="button" onClick={() => setTodos(true)} className="mx-2 mt-1 text-xs font-semibold text-[#1F1D1B] hover:underline">
                    Ver todos los usuarios ({ocultos} más)</button>
                )}
              </div>
            </>
          )}
        </section>
      )}
      <button type="button" onClick={() => setAbierto(a => !a)} aria-expanded={abierto}
        aria-label={`Chat interno: ${datos.en_linea} en línea${datos.no_leidos ? `, ${datos.no_leidos} mensajes sin leer` : ''}`}
        className="fixed bottom-4 right-3 z-40 flex h-14 w-14 items-center justify-center rounded-full bg-[#1F1D1B] text-white shadow-xl transition-transform hover:scale-105 sm:right-5">
        {abierto ? <X size={24} /> : <MessageCircle size={24} />}
        {datos.no_leidos > 0 && !abierto && <span className="absolute inset-0 animate-ping rounded-full bg-red-500/40" aria-hidden="true" />}
        {datos.no_leidos > 0 && (
          <span className="absolute -right-1 -top-1 flex h-6 min-w-6 items-center justify-center rounded-full bg-red-600 px-1.5 text-[11px] font-bold ring-2 ring-white">
            {datos.no_leidos > 99 ? '99+' : datos.no_leidos}</span>
        )}
        {!datos.no_leidos && datos.en_linea > 0 && (
          <span className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-emerald-500 px-1 text-[10px] font-bold ring-2 ring-white">
            {datos.en_linea}</span>
        )}
      </button>
    </div>
  )
}
