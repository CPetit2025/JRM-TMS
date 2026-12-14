'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import { toast } from 'sonner'
import { Bell, Check, Loader2, Maximize2, MessageCircle, Minimize2, Search, Users, X } from 'lucide-react'
import { Conversacion } from './Conversacion'
import { BarraCompartiendo, VisorPantalla, usePantalla } from './Pantalla'
import { BarraLlamada, useLlamada } from './Voz'
import {
  color, diaHora, iniciales, prepararAudio, puedeNotificar, sonar, timbre, visto,
  type ChatEntorno, type Contacto, type ConvResumen, type EventoChat, type Latido,
} from './chatUtil'

// Chat interno: burbuja flotante con usuarios en línea, conversaciones directas y grupos, adjuntos y pantalla
// compartida. Datos y reglas en la base (parche on-prem chat-interno.sql). Avisos instantáneos por Realtime privado
// («chat-u:<usuario>»); el latido (30 s, 10 s con el chat abierto) mantiene la presencia y sirve de respaldo.
const LATIDO_MS = 30_000
const LATIDO_ABIERTO_MS = 10_000

function Avatar({ id, nombre, enLinea, grupo, size = 'h-9 w-9' }: { id: string; nombre: string; enLinea?: boolean; grupo?: boolean; size?: string }) {
  return (
    <span className={`relative flex ${size} shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-white ${grupo ? 'bg-slate-600' : color(id)}`}>
      {grupo ? <Users size={15} /> : iniciales(nombre)}
      {!grupo && <span className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full ring-2 ring-white ${enLinea ? 'bg-emerald-500' : 'bg-slate-300'}`} aria-hidden="true" />}
    </span>
  )
}

export function ChatBurbuja({ entorno }: { entorno: ChatEntorno }) {
  const supabase = entorno.supabase
  const ruta = usePathname()
  const [datos, setDatos] = useState<Latido | null>(null)
  const [sinAcceso, setSinAcceso] = useState(false)
  const [abierto, setAbierto] = useState(false)
  const [expandido, setExpandido] = useState(false)
  const [convId, setConvId] = useState<string | null>(null)
  const [vista, setVista] = useState<'lista' | 'grupo'>('lista')
  const [buscar, setBuscar] = useState('')
  const oyentes = useRef(new Set<(e: EventoChat) => void>())
  const suscribir = useCallback((fn: (e: EventoChat) => void) => { oyentes.current.add(fn); return () => { oyentes.current.delete(fn) } }, [])
  const [permiso, setPermiso] = useState<NotificationPermission | 'no'>(() => (puedeNotificar() ? Notification.permission : 'no'))
  const ultimoRecibido = useRef<number | null | undefined>(undefined)   // undefined = aún no hubo latido
  const convIdRef = useRef<string | null>(null)
  const abiertoRef = useRef(false)
  const rutaRef = useRef(ruta)
  useEffect(() => { rutaRef.current = ruta }, [ruta])
  useEffect(() => { convIdRef.current = convId }, [convId])
  useEffect(() => { abiertoRef.current = abierto }, [abierto])

  const yo = datos?.yo ?? null
  const miNombre = datos?.mi_nombre || 'Usuario'
  const pantalla = usePantalla(entorno, yo, miNombre)
  const voz = useLlamada(entorno, yo, miNombre)

  const abrirConv = useCallback((id: string) => { setAbierto(true); setVista('lista'); setConvId(id) }, [])

  // Llamada entrante: timbre que se repite (máx. 45 s) con «Contestar» y «Rechazar»
  const vozRef = useRef(voz)
  useEffect(() => { vozRef.current = voz }, [voz])
  const sonando = useRef<{ conv: string; parar: () => void; plazo: number; noti: Notification | null } | null>(null)
  const pararTimbre = useCallback(() => {
    const s = sonando.current
    if (!s) return
    sonando.current = null
    s.parar(); window.clearTimeout(s.plazo); s.noti?.close(); toast.dismiss(`llamada-${s.conv}`)
  }, [])
  const timbrar = useCallback((c: ConvResumen) => {
    pararTimbre()
    const conv = c.id
    const quien = c.tipo === 'grupo' ? `${c.ultimo!.autor} en ${c.nombre}` : c.nombre
    let noti: Notification | null = null
    if (document.visibilityState !== 'visible' && puedeNotificar() && Notification.permission === 'granted') {
      try {
        noti = new Notification(`📞 Llamada de ${quien}`, { body: 'Toque para abrir el chat y contestar', tag: `llamada-${conv}`, requireInteraction: true })
        noti.onclick = () => { window.focus(); abrirConv(conv); noti?.close() }
      } catch { /* sin notificación */ }
    }
    const plazo = window.setTimeout(() => {
      pararTimbre()
      toast(`Llamada perdida de ${quien}`, { id: `perdida-${conv}`, duration: 30_000, closeButton: true, action: { label: 'Abrir', onClick: () => abrirConv(conv) } })
    }, 45_000)
    sonando.current = { conv, parar: timbre('entrante'), plazo, noti }
    toast(`📞 Llamada de ${quien}`, {
      id: `llamada-${conv}`, description: 'Llamada de voz entrante', duration: Infinity,
      action: { label: 'Contestar', onClick: () => { pararTimbre(); abrirConv(conv); void vozRef.current.unirse(conv, c.nombre, false, c.tipo === 'directo') } },
      cancel: { label: 'Rechazar', onClick: () => { pararTimbre(); vozRef.current.rechazar(conv) } },
    })
  }, [abrirConv, pararTimbre])
  // Si entró a la llamada por otro lado (botón «Unirse»), deja de sonar; al desmontar, también
  useEffect(() => { if (voz.llamada && sonando.current?.conv === voz.llamada.conv) pararTimbre() }, [voz.llamada, pararTimbre])
  useEffect(() => () => pararTimbre(), [pararTimbre])

  // Cada latido lleva un número: si las respuestas llegan en desorden, solo se aplica la más reciente
  const pedido = useRef(0)
  const aplicado = useRef(0)
  const latir = useCallback(async () => {
    const n = ++pedido.current
    const { data, error } = await supabase.rpc('chat_latido', { p_ruta: entorno.app === 'TMS' ? rutaRef.current : `${entorno.app.toLowerCase()}:${rutaRef.current}` })
    if (n < aplicado.current) return
    aplicado.current = n
    if (error) { if (error.code === '42501') setSinAcceso(true); return }
    const d = data as Latido
    const previo = ultimoRecibido.current
    ultimoRecibido.current = Math.max(previo ?? 0, d.ultimo_recibido ?? 0) || null
    setDatos(d)
    if (previo === undefined) {
      if (d.no_leidos > 0) {
        const c = d.conversaciones.find(x => x.no_leidos > 0)
        toast(`Tiene ${d.no_leidos} mensaje${d.no_leidos === 1 ? '' : 's'} sin leer en el chat`, {
          id: 'chat-pendientes', duration: 20_000, closeButton: true,
          action: c ? { label: 'Abrir', onClick: () => abrirConv(c.id) } : undefined,
        })
      }
    } else if ((d.ultimo_recibido ?? 0) > (previo ?? 0)) {
      // La conversación del mensaje que llegó (no otra con no leídos viejos); si ya está leída o a la vista, no avisar
      const c = d.conversaciones.filter(x => x.ultimo && !x.ultimo.mio && x.ultimo.id > (previo ?? 0)).sort((a, b) => b.ultimo!.id - a.ultimo!.id)[0]
      const viendo = c && abiertoRef.current && document.visibilityState === 'visible' && convIdRef.current === c.id
      const texto = c?.ultimo?.texto ?? ''
      if (c && texto.startsWith('📞 Llamada de voz')) {
        if (vozRef.current.llamada?.conv !== c.id) timbrar(c)                // suena aunque tenga el chat abierto
      } else if (c && texto === '📞 Llamada terminada') {
        if (sonando.current?.conv === c.id) {                                 // colgó antes de que contestara
          const quien = c.tipo === 'grupo' ? `${c.ultimo!.autor} en ${c.nombre}` : c.nombre
          pararTimbre()
          toast(`Llamada perdida de ${quien}`, { id: `perdida-${c.id}`, duration: 30_000, closeButton: true, action: { label: 'Abrir', onClick: () => abrirConv(c.id) } })
        }
      } else if (c && c.no_leidos > 0 && !viendo) {
        sonar()
        const titulo = c.tipo === 'grupo' ? `${c.ultimo!.autor} en ${c.nombre}` : c.nombre
        toast(`Mensaje de ${titulo}`, {
          id: `chat-${c.id}`, description: c.ultimo!.texto, duration: 20_000, closeButton: true,
          action: { label: c.ultimo!.texto.startsWith('📞 Llamada de voz') ? 'Ver llamada' : 'Abrir', onClick: () => abrirConv(c.id) },
        })
        if (document.visibilityState !== 'visible' && puedeNotificar() && Notification.permission === 'granted') {
          try {
            const n = new Notification(`Mensaje de ${titulo}`, { body: c.ultimo!.texto, tag: `chat-${c.id}` })
            n.onclick = () => { window.focus(); abrirConv(c.id); n.close() }
          } catch { /* sin notificación */ }
        }
      }
    }
  }, [supabase, entorno.app, abrirConv, timbrar, pararTimbre])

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

  // Canal personal privado: mensajes nuevos, leídos y eliminados llegan al instante
  const latirRef = useRef(latir)
  useEffect(() => { latirRef.current = latir }, [latir])
  useEffect(() => {
    if (!yo) return
    let n = 0, vivo = true, espera = 0
    let ch: ReturnType<typeof supabase.channel> | null = null
    void supabase.realtime.setAuth().catch(() => undefined).then(() => {
      if (!vivo) return                                                       // ya se desmontó: no dejar un canal fantasma
      ch = supabase.channel(`chat-u:${yo}`, { config: { private: true } })
      ch.on('broadcast', { event: '*' }, m => {
        const d = (m.payload || {}) as { conv?: string; id?: number; de?: string }
        if (!d.conv) return
        const ev: EventoChat = { evento: m.event as EventoChat['evento'], conv: d.conv, id: d.id, de: d.de, n: ++n }
        oyentes.current.forEach(fn => fn(ev))
        if (m.event === 'nuevo' && d.de !== yo) {                             // varios seguidos (adjuntos) = un solo latido
          window.clearTimeout(espera)
          espera = window.setTimeout(() => void latirRef.current(), 300)
        }
      })
      ch.subscribe()
    })
    return () => { vivo = false; window.clearTimeout(espera); if (ch) void supabase.removeChannel(ch) }
  }, [supabase, yo])

  // El navegador exige un clic o tecla antes de permitir sonido
  useEffect(() => {
    const listo = () => prepararAudio()
    window.addEventListener('pointerdown', listo); window.addEventListener('keydown', listo)
    return () => { window.removeEventListener('pointerdown', listo); window.removeEventListener('keydown', listo) }
  }, [])

  // Mensajes sin leer en el título de la pestaña: «(2) JRM TMS»
  const noLeidos = datos?.no_leidos ?? 0
  useEffect(() => {
    const base = document.title.replace(/^\(\d+\+?\) /, '')
    document.title = noLeidos > 0 ? `(${noLeidos > 99 ? '99+' : noLeidos}) ${base}` : base
  }, [noLeidos, ruta])

  const abrirDirecto = async (c: Contacto) => {
    const { data, error } = await supabase.rpc('chat_abrir_directo', { p_con: c.id })
    if (error) return void toast.error(error.message)
    abrirConv(data as string)
    void latir()
  }

  if (sinAcceso || !datos) return null

  const contactos = datos.contactos
  const enLineaDe = (id: string | null) => !!id && !!contactos.find(c => c.id === id)?.en_linea
  const q = buscar.trim().toLowerCase()
  const coincide = (t: string | null | undefined) => !!t && t.toLowerCase().includes(q)
  const convs = datos.conversaciones.filter(c => !q || coincide(c.nombre))
  const conConv = new Set(datos.conversaciones.filter(c => c.tipo === 'directo').map(c => c.otro))
  const enLinea = contactos.filter(c => c.en_linea && (!q || coincide(c.nombre) || coincide(c.rol) || coincide(c.area)))
  const otrosContactos = q ? contactos.filter(c => !c.en_linea && !conConv.has(c.id) && (coincide(c.nombre) || coincide(c.rol) || coincide(c.area))) : []
  const resumen = datos.conversaciones.find(c => c.id === convId)
  const dosColumnas = expandido

  const filaConv = (c: ConvResumen) => (
    <li key={c.id}>
      <button type="button" onClick={() => abrirConv(c.id)}
        className={`flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left hover:bg-slate-50 ${c.id === convId && dosColumnas ? 'bg-slate-100' : ''}`}>
        <Avatar id={c.otro || c.id} nombre={c.nombre} enLinea={enLineaDe(c.otro)} grupo={c.tipo === 'grupo'} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className={`truncate text-sm ${c.no_leidos ? 'font-bold text-slate-900' : 'font-semibold text-slate-800'}`}>{c.nombre}</span>
            {c.ultimo && <span className="shrink-0 text-[10px] text-slate-400">{diaHora(c.ultimo.creado_at)}</span>}
          </span>
          <span className="block truncate text-xs text-slate-500">
            {c.ultimo ? `${c.ultimo.mio ? 'Usted: ' : c.tipo === 'grupo' ? `${c.ultimo.autor.split(' ')[0]}: ` : ''}${c.ultimo.texto}` : c.tipo === 'grupo' ? `${c.miembros} miembros` : 'Sin mensajes'}
          </span>
        </span>
        {c.no_leidos > 0 && <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1.5 text-[10px] font-bold text-white">{c.no_leidos}</span>}
      </button>
    </li>
  )
  const filaContacto = (c: Contacto) => (
    <li key={c.id}>
      <button type="button" onClick={() => void abrirDirecto(c)} className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-slate-50">
        <Avatar id={c.id} nombre={c.nombre} enLinea={c.en_linea} size="h-8 w-8" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold text-slate-800">{c.nombre}</span>
          <span className="block truncate text-[11px] text-slate-500">{[c.rol, c.area].filter(Boolean).join(' · ') || visto(c)}</span>
        </span>
      </button>
    </li>
  )

  const lista = (
    <div className={`flex min-h-0 flex-col ${dosColumnas ? 'w-80 shrink-0 border-r border-slate-200' : 'flex-1'}`}>
      <header className="flex items-center justify-between gap-2 bg-[#1F1D1B] px-4 py-3 text-white">
        <span>
          <span className="block text-sm font-bold">Chat interno</span>
          <span className="flex items-center gap-1.5 text-[11px] text-[#D6D2CD]"><span className="h-2 w-2 rounded-full bg-emerald-400" aria-hidden="true" />{datos.en_linea} en línea</span>
        </span>
        <span className="flex items-center gap-1">
          <button type="button" onClick={() => setVista('grupo')} title="Nuevo grupo" className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold hover:bg-white/10"><Users size={15} />Nuevo grupo</button>
          {!dosColumnas && <>
            <button type="button" onClick={() => setExpandido(true)} aria-label="Agrandar chat" title="Agrandar" className="rounded p-1.5 hover:bg-white/10"><Maximize2 size={16} /></button>
            <button type="button" onClick={() => setAbierto(false)} aria-label="Cerrar chat" className="rounded p-1 hover:bg-white/10"><X size={18} /></button>
          </>}
        </span>
      </header>
      {permiso === 'default' && (
        <button type="button" onClick={async () => { try { setPermiso(await Notification.requestPermission()) } catch { /* ignorado */ } }}
          className="mx-3 mt-3 flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-left text-xs text-amber-900 hover:bg-amber-100">
          <Bell size={14} className="shrink-0" />Activar avisos de Windows para mensajes nuevos con el TMS en segundo plano</button>
      )}
      <label className="relative mx-3 mt-3 block">
        <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
        <input value={buscar} onChange={e => setBuscar(e.target.value)} placeholder="Buscar persona, rol, área o grupo" aria-label="Buscar"
          className="min-h-9 w-full rounded-lg border border-slate-300 pl-8 pr-2 text-sm" />
      </label>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        <p className="px-2 pb-1 pt-1 text-[11px] font-bold uppercase tracking-wide text-slate-500">En línea ({enLinea.length})</p>
        {enLinea.length ? (
          <ul className="flex gap-1 overflow-x-auto px-1 pb-2">
            {enLinea.map(c => (
              <li key={c.id}>
                <button type="button" onClick={() => void abrirDirecto(c)} title={`${c.nombre}${c.rol ? ` · ${c.rol}` : ''}`}
                  className="flex w-16 flex-col items-center gap-1 rounded-lg px-1 py-1.5 hover:bg-slate-50">
                  <Avatar id={c.id} nombre={c.nombre} enLinea />
                  <span className="w-full truncate text-center text-[10px] text-slate-600">{c.nombre.split(' ')[0]}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : <p className="px-2 pb-2 text-xs text-slate-400">Nadie más conectado ahora.</p>}
        <p className="px-2 pb-1 pt-2 text-[11px] font-bold uppercase tracking-wide text-slate-500">Conversaciones</p>
        {convs.length ? <ul>{convs.map(filaConv)}</ul>
          : <p className="px-2 pb-2 text-xs text-slate-400">{q ? 'Ninguna conversación coincide.' : 'Toque a una persona en línea o busque a alguien para empezar.'}</p>}
        {otrosContactos.length > 0 && <>
          <p className="px-2 pb-1 pt-3 text-[11px] font-bold uppercase tracking-wide text-slate-500">Otros usuarios</p>
          <ul>{otrosContactos.map(filaContacto)}</ul>
        </>}
        {!q && <p className="px-2 pt-3 text-[11px] text-slate-400">Para escribir a alguien que no está en línea, búsquelo por su nombre.</p>}
      </div>
    </div>
  )

  return (
    <div className="print:hidden">
      {pantalla.compartiendo && <BarraCompartiendo c={pantalla.compartiendo} onDetener={() => void pantalla.detener()} />}
      {voz.llamada && <BarraLlamada l={voz.llamada} onSilenciar={voz.silenciar} onColgar={() => voz.colgar()} arriba={pantalla.compartiendo ? 'top-14' : 'top-3'} />}
      {pantalla.viendo && <VisorPantalla v={pantalla.viendo} onCerrar={pantalla.dejarDeVer} />}
      {abierto && (
        <section role="dialog" aria-label="Chat interno"
          className={`fixed ${entorno.subir ? 'bottom-[15rem] sm:bottom-40' : 'bottom-20'} right-3 z-40 flex overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl sm:right-5 ${expandido
            ? `${entorno.subir ? 'h-[min(46rem,calc(100vh-12rem))]' : 'h-[min(46rem,calc(100vh-7rem))]'} w-[min(62rem,calc(100vw-1.5rem))]`
            : `${entorno.subir ? 'h-[min(36rem,calc(100vh-12rem))]' : 'h-[min(36rem,calc(100vh-7rem))]'} w-[min(24rem,calc(100vw-1.5rem))] flex-col`}`}>
          {vista === 'grupo' ? (
            <NuevoGrupo contactos={contactos} onCancelar={() => setVista('lista')} onCreado={id => { void latir(); abrirConv(id) }}
              crear={async (nombre, miembros) => {
                const { data, error } = await supabase.rpc('chat_grupo_crear', { p_nombre: nombre, p_miembros: miembros })
                if (error) { toast.error(error.message); return null }
                return data as string
              }} />
          ) : <>
            {(dosColumnas || !convId) && lista}
            {convId && yo ? (
              <Conversacion key={convId} supabase={supabase} app={entorno.app} urlHttps={entorno.urlHttps} yo={yo} miNombre={miNombre} convId={convId} resumen={resumen} contactos={contactos}
                suscribir={suscribir} expandido={expandido} dosColumnas={dosColumnas}
                onVolver={() => setConvId(null)} onCerrar={() => setAbierto(false)} onExpandir={() => setExpandido(e => !e)} onCambio={() => void latir()}
                enLlamadaAqui={voz.llamada?.conv === convId} onLlamar={(c, t, i) => void voz.unirse(c, t, i, resumen?.tipo === 'directo')}
                compartiendoAqui={pantalla.compartiendo?.conv === convId}
                onCompartir={(c, t) => void pantalla.compartir(c, t)} onVer={pantalla.ver} />
            ) : dosColumnas && (
              <div className="flex flex-1 flex-col">
                <div className="flex justify-end gap-1 bg-[#1F1D1B] px-3 py-2.5 text-white">
                  <button type="button" onClick={() => setExpandido(false)} aria-label="Achicar chat" className="rounded p-1.5 hover:bg-white/10"><Minimize2 size={16} /></button>
                  <button type="button" onClick={() => setAbierto(false)} aria-label="Cerrar chat" className="rounded p-1 hover:bg-white/10"><X size={18} /></button>
                </div>
                <div className="flex flex-1 flex-col items-center justify-center gap-2 bg-slate-50 p-6 text-center text-sm text-slate-500">
                  <MessageCircle size={36} className="text-slate-300" />
                  <p>Elija una conversación o una persona en línea.</p>
                  <p className="text-xs">Puede pegar capturas (Ctrl + V), arrastrar archivos, crear grupos y compartir su pantalla.</p>
                </div>
              </div>
            )}
          </>}
        </section>
      )}
      <button type="button" onClick={() => setAbierto(a => !a)} aria-expanded={abierto}
        aria-label={`Chat interno: ${datos.en_linea} en línea${datos.no_leidos ? `, ${datos.no_leidos} mensajes sin leer` : ''}`}
        className={`fixed ${entorno.subir ? 'bottom-[10.5rem] sm:bottom-24' : 'bottom-4'} right-3 z-40 flex h-14 w-14 items-center justify-center rounded-full bg-[#1F1D1B] text-white shadow-xl transition-transform hover:scale-105 sm:right-5`}>
        {datos.no_leidos > 0 && !abierto && <span className="absolute inset-0 animate-ping rounded-full bg-red-500/40" aria-hidden="true" />}
        {abierto ? <X size={24} /> : <MessageCircle size={24} />}
        {datos.no_leidos > 0 ? (
          <span className="absolute -right-1 -top-1 flex h-6 min-w-6 items-center justify-center rounded-full bg-red-600 px-1.5 text-[11px] font-bold ring-2 ring-white">
            {datos.no_leidos > 99 ? '99+' : datos.no_leidos}</span>
        ) : datos.en_linea > 0 && (
          <span className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-emerald-500 px-1 text-[10px] font-bold ring-2 ring-white">
            {datos.en_linea}</span>
        )}
      </button>
    </div>
  )
}

function NuevoGrupo({ contactos, crear, onCancelar, onCreado }: {
  contactos: Contacto[]; crear: (nombre: string, miembros: string[]) => Promise<string | null>; onCancelar: () => void; onCreado: (id: string) => void
}) {
  const [nombre, setNombre] = useState('')
  const [elegidos, setElegidos] = useState<string[]>([])
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const lista = contactos.filter(c => !q.trim() || `${c.nombre} ${c.rol || ''} ${c.area || ''}`.toLowerCase().includes(q.trim().toLowerCase()))
  const alternar = (id: string) => setElegidos(e => e.includes(id) ? e.filter(x => x !== id) : [...e, id])
  return (
    <form className="flex min-h-0 flex-1 flex-col" onSubmit={async e => {
      e.preventDefault()
      if (!nombre.trim() || !elegidos.length || busy) return
      setBusy(true); const id = await crear(nombre.trim(), elegidos); setBusy(false)
      if (id) onCreado(id)
    }}>
      <header className="flex items-center justify-between bg-[#1F1D1B] px-4 py-3 text-white">
        <span className="text-sm font-bold">Nuevo grupo</span>
        <button type="button" onClick={onCancelar} aria-label="Cancelar" className="rounded p-1 hover:bg-white/10"><X size={18} /></button>
      </header>
      <div className="space-y-2 px-3 pt-3">
        <input value={nombre} onChange={e => setNombre(e.target.value)} maxLength={80} placeholder="Nombre del grupo (p. ej. Despacho turno mañana)" aria-label="Nombre del grupo" autoFocus
          className="min-h-9 w-full rounded-lg border border-slate-300 px-2 text-sm" />
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Buscar personas" aria-label="Buscar personas" className="min-h-9 w-full rounded-lg border border-slate-300 px-2 text-sm" />
        <p className="text-[11px] text-slate-500">{elegidos.length} seleccionado{elegidos.length === 1 ? '' : 's'}</p>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto px-2 py-1">
        {lista.map(c => {
          const si = elegidos.includes(c.id)
          return (
            <li key={c.id}>
              <button type="button" onClick={() => alternar(c.id)} aria-pressed={si} className={`flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-slate-50 ${si ? 'bg-emerald-50' : ''}`}>
                <Avatar id={c.id} nombre={c.nombre} enLinea={c.en_linea} size="h-8 w-8" />
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold text-slate-800">{c.nombre}</span>
                  <span className="block truncate text-[11px] text-slate-500">{[c.rol, c.area].filter(Boolean).join(' · ')}</span></span>
                <span className={`flex h-5 w-5 items-center justify-center rounded border ${si ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-slate-300'}`}>{si && <Check size={13} />}</span>
              </button>
            </li>
          )
        })}
      </ul>
      <div className="border-t border-slate-100 p-3">
        <button type="submit" disabled={!nombre.trim() || !elegidos.length || busy}
          className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#1F1D1B] py-2 text-sm font-semibold text-white disabled:opacity-40">
          {busy && <Loader2 size={14} className="animate-spin" />}Crear grupo</button>
      </div>
    </form>
  )
}
