'use client'

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { toast } from 'sonner'
import {
  ArrowLeft, Camera, Phone, Check, CheckCheck, Download, FileText, Loader2, Maximize2, Minimize2, MonitorUp, Paperclip,
  Send, Trash2, UserMinus, UserPlus, Users, X,
} from 'lucide-react'
import {
  BUCKET, MAX_ARCHIVO, color, esImagen, etiquetaDia, dia, hora, iniciales, puedeCapturar, tamano, unirseConversacion, visto,
  type Adjunto, type Contacto, type ConvResumen, type EventoChat, type Mensaje, type Miembro,
} from './chatUtil'

type Props = {
  supabase: SupabaseClient; yo: string; miNombre: string; convId: string; resumen?: ConvResumen; contactos: Contacto[]
  suscribir: (fn: (e: EventoChat) => void) => () => void; expandido: boolean; dosColumnas: boolean
  onVolver: () => void; onCerrar: () => void; onExpandir: () => void; onCambio: () => void
  app: string; urlHttps: string
  enLlamadaAqui: boolean; onLlamar: (conv: string, titulo: string, iniciar: boolean) => void
  compartiendoAqui: boolean; onCompartir: (conv: string, titulo: string) => void; onVer: (conv: string, de: string, nombre: string) => void
}
type Pendiente = { id: string; file: File; vista: string | null }

const RE_URL = /(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g
function Texto({ t }: { t: string }) {
  const partes = t.split(RE_URL)
  return <>{partes.map((p, i) => i % 2 === 1
    ? <a key={i} href={p} target="_blank" rel="noreferrer noopener" className="break-all underline">{p}</a>
    : <Fragment key={i}>{p}</Fragment>)}</>
}
const adjuntosDe = (ms: Mensaje[]) => ms.map(m => m.adjunto?.path).filter((x): x is string => !!x)
const nombreSeguro = (n: string) => (n.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w.-]+/g, '_').slice(-80)) || 'archivo'

export function Conversacion(p: Props) {
  const { supabase, yo, convId } = p
  const [mensajes, setMensajes] = useState<Mensaje[]>([])
  const [miembros, setMiembros] = useState<Miembro[]>([])
  const [hayMas, setHayMas] = useState(false)
  const [cargando, setCargando] = useState(true)
  const [texto, setTexto] = useState('')
  const [pendientes, setPendientes] = useState<Pendiente[]>([])
  const [enviando, setEnviando] = useState(false)
  const [arrastrando, setArrastrando] = useState(false)
  const [escribiendo, setEscribiendo] = useState<Record<string, { nombre: string; hasta: number }>>({})
  const [panelMiembros, setPanelMiembros] = useState(false)
  const [urls, setUrls] = useState<Record<string, string>>({})
  const vence = useRef(new Map<string, number>())   // path → cuándo vence su URL firmada
  const [visor, setVisor] = useState<Adjunto | null>(null)
  const lista = useRef<HTMLDivElement>(null)
  const archivo = useRef<HTMLInputElement>(null)
  const entrada = useRef<HTMLTextAreaElement>(null)
  const ultimoId = useRef<number | null>(null)
  const pegadoAbajo = useRef(true)
  const canal = useRef<ReturnType<typeof unirseConversacion> | null>(null)
  const avisoEscribiendo = useRef(0)

  const esGrupo = p.resumen?.tipo === 'grupo'
  const otro = p.resumen?.otro ? p.contactos.find(c => c.id === p.resumen!.otro) : undefined
  const titulo = p.resumen?.nombre || 'Conversación'
  const yoAdmin = miembros.find(m => m.id === yo)?.admin ?? false

  useEffect(() => { ultimoId.current = mensajes.length ? mensajes[mensajes.length - 1].id : null }, [mensajes])

  // URLs firmadas (1 h); se renuevan antes de vencer (conversaciones abiertas toda la jornada)
  const firmar = useCallback(async (paths: string[]) => {
    if (!paths.length) return
    const { data } = await supabase.storage.from(BUCKET).createSignedUrls(paths, 3600)
    if (!data) return
    const hasta = Date.now() + 3500_000
    setUrls(u => { const n = { ...u }; data.forEach(d => { if (d.path && d.signedUrl) { n[d.path] = d.signedUrl; vence.current.set(d.path, hasta) } }); return n })
  }, [supabase])

  const primerId = useRef<number | null>(null)
  useEffect(() => { primerId.current = mensajes[0]?.id ?? null }, [mensajes])
  // Con la pestaña oculta se traen los mensajes sin marcarlos leídos (así suena el aviso y el otro no ve «leído»)
  const traer = useCallback(async (modo: 'inicial' | 'nuevos' | 'anteriores') => {
    const marcar = document.visibilityState === 'visible'
    let desde = modo === 'nuevos' ? ultimoId.current : null
    for (let vuelta = 0; vuelta < 10; vuelta++) {
      const { data, error } = await supabase.rpc('chat_conversacion', {
        p_conv: convId, p_desde_id: desde, p_antes_id: modo === 'anteriores' ? primerId.current : null, p_marcar: marcar,
      })
      setCargando(false)
      if (error) { if (modo === 'inicial') toast.error(error.code === '42501' ? 'Ya no participa en esta conversación' : 'No se pudo abrir la conversación'); return }
      const nuevos = (data?.mensajes || []) as Mensaje[]
      setMiembros((data?.miembros || []) as Miembro[])
      void firmar(adjuntosDe(nuevos))
      if (modo === 'inicial') { setMensajes(nuevos); setHayMas(!!data?.hay_mas); pegadoAbajo.current = true; return }
      if (modo === 'anteriores') {
        const caja = lista.current, alto = caja?.scrollHeight ?? 0
        setMensajes(prev => [...nuevos, ...prev]); setHayMas(!!data?.hay_mas)
        requestAnimationFrame(() => { if (caja) caja.scrollTop = caja.scrollHeight - alto })
        return
      }
      if (nuevos.length) setMensajes(prev => [...prev, ...nuevos.filter(n => !prev.some(x => x.id === n.id))])
      if (!data?.hay_mas_nuevos || !nuevos.length) return                       // de a 200, sin huecos
      desde = nuevos[nuevos.length - 1].id
    }
  }, [supabase, convId, firmar])
  const traerRef = useRef(traer)
  useEffect(() => { traerRef.current = traer }, [traer])

  // Al abrir: historial, canal «escribiendo…» y respaldo por consulta cada 15 s (si Realtime fallara)
  useEffect(() => {
    void traerRef.current('inicial')
    const c = unirseConversacion(supabase, convId, (evento, d) => {
      if (evento === 'escribiendo' && typeof d.de === 'string' && d.de !== yo) {
        setEscribiendo(e => ({ ...e, [d.de as string]: { nombre: String(d.nombre || ''), hasta: Date.now() + 5000 } }))
      }
    })
    canal.current = c
    const t = window.setInterval(() => { if (document.visibilityState === 'visible') void traerRef.current('nuevos') }, 15_000)
    const alVolver = () => { if (document.visibilityState === 'visible') void traerRef.current('nuevos') }   // marca leído al volver
    document.addEventListener('visibilitychange', alVolver)
    const limpiar = window.setInterval(() => setEscribiendo(e => {
      const ahora = Date.now(), n = Object.fromEntries(Object.entries(e).filter(([, v]) => v.hasta > ahora))
      return Object.keys(n).length === Object.keys(e).length ? e : n
    }), 1000)
    return () => { window.clearInterval(t); window.clearInterval(limpiar); document.removeEventListener('visibilitychange', alVolver); c.salir(); canal.current = null }
  }, [supabase, convId, yo])

  // Avisos instantáneos del canal personal (los trae ChatFlotante)
  const { suscribir } = p
  useEffect(() => suscribir(ev => {
    if (ev.conv !== convId) return
    if (ev.evento === 'eliminado') setMensajes(ms => ms.map(m => m.id === ev.id ? { ...m, eliminado: true, texto: null, adjunto: null } : m))
    else void traerRef.current('nuevos')
    if (ev.evento === 'nuevo' && ev.de) setEscribiendo(e => { const n = { ...e }; delete n[ev.de!]; return n })
  }), [suscribir, convId])

  useEffect(() => {
    if (pegadoAbajo.current) lista.current?.scrollTo({ top: lista.current.scrollHeight })
  }, [mensajes.length, escribiendo])

  // Renovar las URL firmadas que vencen en menos de 10 min
  const mensajesRef = useRef(mensajes)
  useEffect(() => { mensajesRef.current = mensajes }, [mensajes])
  useEffect(() => {
    const t = window.setInterval(() => {
      const pronto = Date.now() + 600_000
      void firmar(adjuntosDe(mensajesRef.current).filter(x => (vence.current.get(x) ?? 0) < pronto))
    }, 300_000)
    return () => window.clearInterval(t)
  }, [firmar])

  // Vistas previas: se liberan al quitar o enviar cada archivo, y todas al cerrar la conversación
  const pendientesRef = useRef(pendientes)
  useEffect(() => { pendientesRef.current = pendientes }, [pendientes])
  useEffect(() => () => { pendientesRef.current.forEach(x => x.vista && URL.revokeObjectURL(x.vista)) }, [])
  const quitarPendiente = (id: string) => setPendientes(ps => {
    const x = ps.find(y => y.id === id)
    if (x?.vista) URL.revokeObjectURL(x.vista)
    return ps.filter(y => y.id !== id)
  })

  const agregarArchivos = (files: File[]) => {
    const ok = files.filter(f => {
      if (f.size > MAX_ARCHIVO) { toast.error(`«${f.name}» supera 25 MB`); return false }
      return true
    })
    if (!ok.length) return
    setPendientes(ps => [...ps, ...ok.map(f => ({ id: crypto.randomUUID(), file: f, vista: esImagen(f.type) ? URL.createObjectURL(f) : null }))].slice(0, 10))
    entrada.current?.focus()
  }

  const capturar = async () => {
    if (!puedeCapturar()) return void toast.error(`Para capturar la pantalla entre al ${p.app} por ${p.urlHttps}. También puede usar Win + Shift + S y pegar aquí con Ctrl + V.`, { duration: 10_000 })
    let stream: MediaStream
    try { stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false }) } catch { return }
    try {
      const v = document.createElement('video')
      v.srcObject = stream; v.muted = true
      await v.play()
      await new Promise(r => setTimeout(r, 250))
      const cv = document.createElement('canvas')
      cv.width = v.videoWidth; cv.height = v.videoHeight
      cv.getContext('2d')!.drawImage(v, 0, 0)
      const blob = await new Promise<Blob | null>(r => cv.toBlob(r, 'image/png'))
      if (blob) {
        const ts = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')
        agregarArchivos([new File([blob], `captura-${ts}.png`, { type: 'image/png' })])
      }
    } finally { stream.getTracks().forEach(t => t.stop()) }
  }

  const subir = async (f: File): Promise<Adjunto> => {
    const path = `${convId}/${crypto.randomUUID()}/${nombreSeguro(f.name)}`
    const { error } = await supabase.storage.from(BUCKET).upload(path, f, { contentType: f.type || 'application/octet-stream' })
    if (error) throw new Error(`No se pudo subir «${f.name}»: ${error.message}`)
    let ancho: number | null = null, alto: number | null = null
    if (esImagen(f.type)) { try { const b = await createImageBitmap(f); ancho = b.width; alto = b.height; b.close() } catch { /* sin medidas */ } }
    return { path, nombre: f.name, tipo: f.type || 'application/octet-stream', tamano: f.size, ancho, alto }
  }

  const enviar = async () => {
    const t = texto.trim()
    if ((!t && !pendientes.length) || enviando) return
    setEnviando(true)
    try {
      if (pendientes.length) {
        let comentario = t || null
        for (const x of pendientes) {
          const adj = await subir(x.file)
          const { data, error } = await supabase.rpc('chat_enviar', { p_conv: convId, p_texto: comentario, p_adjunto: adj })
          if (error || !data?.success) {
            void supabase.storage.from(BUCKET).remove([adj.path])                    // no dejar el archivo huérfano
            throw new Error(error?.message || data?.error || 'No se pudo enviar')
          }
          if (comentario) { comentario = null; setTexto('') }                         // el comentario va una sola vez
          quitarPendiente(x.id)
        }
      } else {
        const { data, error } = await supabase.rpc('chat_enviar', { p_conv: convId, p_texto: t })
        if (error || !data?.success) throw new Error(error?.message || data?.error || 'No se pudo enviar')
      }
      setTexto('')
      pegadoAbajo.current = true
      void traer('nuevos')
    } catch (e) {
      toast.error((e as Error).message)
    } finally { setEnviando(false) }
  }

  const eliminar = async (m: Mensaje) => {
    if (!window.confirm('¿Eliminar este mensaje para todos?')) return
    const { data, error } = await supabase.rpc('chat_eliminar', { p_id: m.id })
    if (error || !data?.success) return void toast.error(error?.message || data?.error || 'No se pudo eliminar')
    if (data.archivo) void supabase.storage.from(BUCKET).remove([data.archivo])
    setMensajes(ms => ms.map(x => x.id === m.id ? { ...x, eliminado: true, texto: null, adjunto: null } : x))
  }

  const alEscribir = (v: string) => {
    setTexto(v)
    const ahora = Date.now()
    if (v.trim() && ahora - avisoEscribiendo.current > 3000) {
      avisoEscribiendo.current = ahora
      void canal.current?.enviar('escribiendo', { de: yo, nombre: p.miNombre }).catch(() => undefined)
    }
  }

  // Marcas de leído: directo = el otro lo vio; grupo = cuántos de los demás lo vieron
  const otros = useMemo(() => miembros.filter(m => m.id !== yo), [miembros, yo])
  const lectura = (id: number) => {
    const n = otros.filter(m => m.leido_hasta >= id).length
    return { todos: otros.length > 0 && n === otros.length, n, total: otros.length }
  }
  const pantallaVigente = useMemo(() => {
    const v = new Map<string, number>()
    for (const m of mensajes) if (m.tipo === 'pantalla') { if (m.texto === 'fin') v.delete(m.de); else v.set(m.de, m.id) }
    return new Set(v.values())
  }, [mensajes])
  // Llamada vigente: el último «inicio» sin un «fin» posterior
  const llamadaVigente = useMemo(() => {
    let id: number | null = null
    for (const m of mensajes) if (m.tipo === 'llamada') id = m.texto === 'fin' ? null : m.id
    return id
  }, [mensajes])
  const quienes = Object.values(escribiendo).map(e => e.nombre.split(' ')[0]).filter(Boolean)

  const encabezado = (
    <header className="flex items-center gap-2 bg-[#1F1D1B] px-3 py-2.5 text-white">
      {!p.dosColumnas && <button type="button" onClick={p.onVolver} aria-label="Volver a la lista" className="rounded p-1 hover:bg-white/10"><ArrowLeft size={18} /></button>}
      <span className={`relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-white ${esGrupo ? 'bg-slate-600' : color(p.resumen?.otro || convId)}`}>
        {esGrupo ? <Users size={15} /> : iniciales(titulo)}
        {!esGrupo && <span className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full ring-2 ring-[#1F1D1B] ${otro?.en_linea ? 'bg-emerald-500' : 'bg-slate-400'}`} />}
      </span>
      <button type="button" onClick={() => esGrupo && setPanelMiembros(v => !v)} className={`min-w-0 flex-1 text-left ${esGrupo ? 'hover:opacity-80' : 'cursor-default'}`}>
        <span className="block truncate text-sm font-semibold">{titulo}</span>
        <span className="block truncate text-[11px] text-[#D6D2CD]">
          {quienes.length ? `${quienes.join(', ')} escribiendo…`
            : esGrupo ? `${miembros.length} miembros · ${otros.filter(m => m.en_linea).length} en línea · ver miembros`
            : otro ? `${visto(otro)}${otro.rol ? ` · ${otro.rol}` : ''}` : ''}
        </span>
      </button>
      <button type="button" onClick={() => p.onLlamar(convId, titulo, llamadaVigente === null)} disabled={p.enLlamadaAqui}
        title={p.enLlamadaAqui ? 'Ya está en la llamada' : llamadaVigente !== null ? 'Unirse a la llamada de voz' : 'Iniciar llamada de voz'}
        aria-label="Llamada de voz" className={`rounded p-1.5 hover:bg-white/10 disabled:opacity-40 ${llamadaVigente !== null && !p.enLlamadaAqui ? 'animate-pulse text-emerald-300' : ''}`}><Phone size={17} /></button>
      <button type="button" onClick={() => p.onCompartir(convId, titulo)} disabled={p.compartiendoAqui}
        title={p.compartiendoAqui ? 'Ya está compartiendo su pantalla aquí' : 'Compartir mi pantalla en esta conversación'}
        aria-label="Compartir pantalla" className="rounded p-1.5 hover:bg-white/10 disabled:opacity-40"><MonitorUp size={18} /></button>
      <button type="button" onClick={p.onExpandir} aria-label={p.expandido ? 'Achicar chat' : 'Agrandar chat'} title={p.expandido ? 'Achicar' : 'Agrandar'}
        className="rounded p-1.5 hover:bg-white/10">{p.expandido ? <Minimize2 size={16} /> : <Maximize2 size={16} />}</button>
      <button type="button" onClick={p.onCerrar} aria-label="Cerrar chat" className="rounded p-1 hover:bg-white/10"><X size={18} /></button>
    </header>
  )

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col"
      onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setArrastrando(true) } }}
      onDragLeave={e => { if (e.currentTarget === e.target) setArrastrando(false) }}
      onDrop={e => { e.preventDefault(); setArrastrando(false); agregarArchivos([...e.dataTransfer.files]) }}>
      {encabezado}
      {panelMiembros && esGrupo && (
        <PanelMiembros supabase={supabase} convId={convId} titulo={titulo} yo={yo} yoAdmin={yoAdmin} miembros={miembros} contactos={p.contactos}
          onCerrar={() => setPanelMiembros(false)} onCambio={() => { void traer('nuevos'); p.onCambio() }} onSalio={() => { p.onCambio(); p.onVolver() }} />
      )}
      <div ref={lista} className="flex-1 space-y-1 overflow-y-auto bg-slate-50 px-3 py-3" aria-live="polite"
        onScroll={e => { const c = e.currentTarget; pegadoAbajo.current = c.scrollHeight - c.scrollTop - c.clientHeight < 60 }}>
        {hayMas && <button type="button" onClick={() => void traer('anteriores')} className="mx-auto mb-2 block rounded-full bg-white px-3 py-1 text-xs font-semibold text-slate-600 shadow-sm hover:bg-slate-100">Ver mensajes anteriores</button>}
        {cargando && <p className="flex items-center justify-center gap-2 py-6 text-xs text-slate-500"><Loader2 size={14} className="animate-spin" />Cargando…</p>}
        {!cargando && !mensajes.length && <p className="py-6 text-center text-xs text-slate-500">Escriba el primer mensaje. Puede pegar capturas con Ctrl + V o arrastrar archivos aquí.</p>}
        {mensajes.map((m, i) => {
          const prev = mensajes[i - 1]
          const nuevoDia = !prev || dia(prev.creado_at) !== dia(m.creado_at)
          const mostrarAutor = esGrupo && !m.mio && (nuevoDia || prev?.de !== m.de || prev?.tipo === 'sistema')
          return (
            <Fragment key={m.id}>
              {nuevoDia && <p className="py-2 text-center text-[11px] font-semibold text-slate-400 first-letter:uppercase">{etiquetaDia(m.creado_at)}</p>}
              {m.tipo === 'sistema' ? (
                <p className="mx-auto my-1 max-w-[90%] rounded-full bg-slate-200/70 px-3 py-1 text-center text-[11px] text-slate-600">{m.texto} · {hora(m.creado_at)}</p>
              ) : m.tipo === 'llamada' ? (
                <div className="mx-auto my-1 flex max-w-[90%] items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 shadow-sm">
                  <Phone size={16} className={m.texto === 'fin' ? 'text-slate-400' : 'text-emerald-600'} />
                  <span className="flex-1">{m.texto === 'fin' ? 'La llamada de voz terminó' : `${m.mio ? 'Usted' : m.autor} inició una llamada de voz`} · {hora(m.creado_at)}</span>
                  {llamadaVigente === m.id && (p.enLlamadaAqui
                    ? <span className="font-semibold text-emerald-700">En la llamada</span>
                    : <button type="button" onClick={() => p.onLlamar(convId, titulo, false)} className="rounded-lg bg-emerald-600 px-2.5 py-1 font-semibold text-white hover:bg-emerald-700">Unirse</button>)}
                </div>
              ) : m.tipo === 'pantalla' ? (
                <div className="mx-auto my-1 flex max-w-[90%] items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 shadow-sm">
                  <MonitorUp size={16} className={m.texto === 'fin' ? 'text-slate-400' : 'text-red-600'} />
                  <span className="flex-1">{m.mio ? 'Usted' : m.autor} {m.texto === 'fin' ? 'dejó de compartir su pantalla' : 'compartió su pantalla'} · {hora(m.creado_at)}</span>
                  {pantallaVigente.has(m.id) && !m.mio && <button type="button" onClick={() => p.onVer(convId, m.de, m.autor)} className="rounded-lg bg-red-600 px-2.5 py-1 font-semibold text-white hover:bg-red-700">Ver pantalla</button>}
                </div>
              ) : (
                <div className={`group flex items-end gap-1 ${m.mio ? 'justify-end' : 'justify-start'}`}>
                  {m.mio && !m.eliminado && (
                    <button type="button" onClick={() => void eliminar(m)} aria-label="Eliminar mensaje" title="Eliminar para todos"
                      className="mb-2 rounded p-1 text-slate-400 opacity-0 hover:bg-slate-200 hover:text-red-600 focus:opacity-100 group-hover:opacity-100"><Trash2 size={13} /></button>
                  )}
                  <div className={`max-w-[80%] rounded-2xl px-3 py-1.5 text-sm shadow-sm ${m.mio ? 'rounded-br-sm bg-[#1F1D1B] text-white' : 'rounded-bl-sm bg-white text-slate-800'}`}>
                    {mostrarAutor && <p className={`mb-0.5 text-[11px] font-bold ${color(m.de).replace('bg-', 'text-')}`}>{m.autor}</p>}
                    {m.eliminado ? <p className="italic opacity-70">Mensaje eliminado</p> : <>
                      {m.adjunto && <AdjuntoVista a={m.adjunto} url={urls[m.adjunto.path]} mio={m.mio} onAbrir={() => setVisor(m.adjunto)} />}
                      {m.texto && <p className="whitespace-pre-wrap break-words"><Texto t={m.texto} /></p>}
                    </>}
                    <p className={`mt-0.5 flex items-center justify-end gap-1 text-[10px] ${m.mio ? 'text-[#D6D2CD]' : 'text-slate-400'}`}>
                      {hora(m.creado_at)}
                      {m.mio && !m.eliminado && (() => {
                        const l = lectura(m.id)
                        return l.todos ? <CheckCheck size={12} aria-label="Leído" className="text-emerald-300" />
                          : l.n > 0 ? <span title={`Leído por ${l.n} de ${l.total}`} className="flex items-center"><CheckCheck size={12} aria-label={`Leído por ${l.n} de ${l.total}`} /></span>
                          : <Check size={12} aria-label="Enviado" />
                      })()}
                    </p>
                  </div>
                </div>
              )}
            </Fragment>
          )
        })}
        {quienes.length > 0 && <p className="px-1 pt-1 text-[11px] italic text-slate-500">{quienes.join(', ')} {quienes.length === 1 ? 'está' : 'están'} escribiendo…</p>}
      </div>

      {pendientes.length > 0 && (
        <div className="flex gap-2 overflow-x-auto border-t border-slate-100 bg-white px-2 pt-2">
          {pendientes.map(x => (
            <div key={x.id} className="relative shrink-0">
              {x.vista
                // eslint-disable-next-line @next/next/no-img-element
                ? <img src={x.vista} alt={x.file.name} className="h-16 w-16 rounded-lg border border-slate-200 object-cover" />
                : <div className="flex h-16 w-28 flex-col justify-center rounded-lg border border-slate-200 bg-slate-50 px-2 text-[10px] text-slate-600"><FileText size={16} /><span className="truncate">{x.file.name}</span><span>{tamano(x.file.size)}</span></div>}
              <button type="button" onClick={() => quitarPendiente(x.id)} aria-label={`Quitar ${x.file.name}`}
                className="absolute -right-1.5 -top-1.5 rounded-full bg-slate-800 p-0.5 text-white"><X size={12} /></button>
            </div>
          ))}
        </div>
      )}
      <form className="flex items-end gap-1.5 border-t border-slate-100 bg-white p-2" onSubmit={e => { e.preventDefault(); void enviar() }}>
        <input ref={archivo} type="file" multiple hidden onChange={e => { agregarArchivos([...(e.target.files || [])]); e.target.value = '' }} />
        <button type="button" onClick={() => archivo.current?.click()} aria-label="Adjuntar archivo" title="Adjuntar archivo o imagen (máx. 25 MB)"
          className="flex h-10 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"><Paperclip size={18} /></button>
        <button type="button" onClick={() => void capturar()} aria-label="Capturar pantalla" title="Capturar una pantalla o ventana y adjuntarla"
          className="flex h-10 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"><Camera size={18} /></button>
        <textarea ref={entrada} value={texto} onChange={e => alEscribir(e.target.value)} rows={1} maxLength={4000}
          placeholder={pendientes.length ? 'Agregue un comentario (opcional)…' : 'Escriba un mensaje o pegue una captura…'} aria-label={`Mensaje para ${titulo}`}
          onPaste={e => { const fs = [...e.clipboardData.files]; if (fs.length) { e.preventDefault(); agregarArchivos(fs) } }}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void enviar() } }}
          className="max-h-32 min-h-10 flex-1 resize-none rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-[#1F1D1B] focus:outline-none" />
        <button type="submit" disabled={(!texto.trim() && !pendientes.length) || enviando} aria-label="Enviar"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#1F1D1B] text-white disabled:opacity-40">
          {enviando ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
        </button>
      </form>

      {arrastrando && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-[#1F1D1B]/70 text-sm font-semibold text-white">
          Suelte los archivos para adjuntarlos</div>
      )}
      {visor && <VisorImagen supabase={supabase} a={visor} url={urls[visor.path]} onCerrar={() => setVisor(null)} />}
    </div>
  )
}

function AdjuntoVista({ a, url, mio, onAbrir }: { a: Adjunto; url?: string; mio: boolean; onAbrir: () => void }) {
  if (esImagen(a.tipo)) {
    const ratio = a.ancho && a.alto ? `${a.ancho} / ${a.alto}` : undefined
    return (
      <button type="button" onClick={onAbrir} className="mb-1 block overflow-hidden rounded-lg bg-slate-200" style={{ aspectRatio: ratio, maxHeight: 260, width: 240, maxWidth: '100%' }}>
        {url
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={url} alt={a.nombre} className="h-full w-full object-cover" />
          : <span className="flex h-24 items-center justify-center"><Loader2 size={16} className="animate-spin text-slate-500" /></span>}
      </button>
    )
  }
  return (
    <a href={url ? `${url}&download=${encodeURIComponent(a.nombre)}` : undefined} target="_blank" rel="noreferrer"
      className={`mb-1 flex min-w-48 items-center gap-2 rounded-lg px-2 py-2 ${mio ? 'bg-white/10 hover:bg-white/20' : 'bg-slate-100 hover:bg-slate-200'}`}>
      <FileText size={22} className="shrink-0" />
      <span className="min-w-0 flex-1"><span className="block truncate text-xs font-semibold">{a.nombre}</span><span className="text-[10px] opacity-70">{tamano(a.tamano)}</span></span>
      <Download size={15} className="shrink-0 opacity-70" />
    </a>
  )
}

function VisorImagen({ a, url, onCerrar }: { supabase: SupabaseClient; a: Adjunto; url?: string; onCerrar: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onCerrar() }
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k)
  }, [onCerrar])
  return (
    <div role="dialog" aria-label={a.nombre} className="fixed inset-0 z-[80] flex flex-col bg-black/90" onClick={onCerrar}>
      <div className="flex items-center gap-3 px-4 py-3 text-white" onClick={e => e.stopPropagation()}>
        <span className="min-w-0 flex-1 truncate text-sm">{a.nombre} · {tamano(a.tamano)}</span>
        {url && <a href={`${url}&download=${encodeURIComponent(a.nombre)}`} className="flex items-center gap-1 rounded-lg bg-white/10 px-3 py-1.5 text-xs font-semibold hover:bg-white/20"><Download size={14} />Descargar</a>}
        <button type="button" onClick={onCerrar} aria-label="Cerrar" className="rounded p-1 hover:bg-white/10"><X size={20} /></button>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center p-4">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {url && <img src={url} alt={a.nombre} className="max-h-full max-w-full object-contain" onClick={e => e.stopPropagation()} />}
      </div>
    </div>
  )
}

function PanelMiembros(p: {
  supabase: SupabaseClient; convId: string; titulo: string; yo: string; yoAdmin: boolean; miembros: Miembro[]; contactos: Contacto[]
  onCerrar: () => void; onCambio: () => void; onSalio: () => void
}) {
  const [nombre, setNombre] = useState(p.titulo)
  const [agregar, setAgregar] = useState('')
  const [busy, setBusy] = useState(false)
  const disponibles = p.contactos.filter(c => !p.miembros.some(m => m.id === c.id))
  const editar = async (args: { p_nombre?: string; p_agregar?: string[]; p_quitar?: string[] }) => {
    setBusy(true)
    const { data, error } = await p.supabase.rpc('chat_grupo_editar', { p_conv: p.convId, ...args })
    setBusy(false)
    if (error || !data?.success) return void toast.error(error?.message || data?.error || 'No se pudo guardar')
    setAgregar(''); p.onCambio()
  }
  const salir = async () => {
    if (!window.confirm(`¿Salir del grupo «${p.titulo}»?`)) return
    const { data, error } = await p.supabase.rpc('chat_grupo_salir', { p_conv: p.convId })
    if (error || !data?.success) return void toast.error(error?.message || data?.error || 'No se pudo salir')
    p.onSalio()
  }
  return (
    <div className="max-h-[55%] overflow-y-auto border-b border-slate-200 bg-white px-3 py-3 text-sm">
      <div className="mb-2 flex items-center justify-between"><p className="text-xs font-bold uppercase tracking-wide text-slate-500">Grupo</p>
        <button type="button" onClick={p.onCerrar} aria-label="Cerrar miembros" className="rounded p-1 text-slate-500 hover:bg-slate-100"><X size={14} /></button></div>
      <form className="mb-3 flex gap-2" onSubmit={e => { e.preventDefault(); if (nombre.trim() && nombre.trim() !== p.titulo) void editar({ p_nombre: nombre.trim() }) }}>
        <input value={nombre} onChange={e => setNombre(e.target.value)} maxLength={80} aria-label="Nombre del grupo" className="min-h-8 flex-1 rounded-lg border border-slate-300 px-2 text-sm" />
        <button type="submit" disabled={busy || !nombre.trim() || nombre.trim() === p.titulo} className="rounded-lg bg-[#1F1D1B] px-2.5 text-xs font-semibold text-white disabled:opacity-40">Renombrar</button>
      </form>
      <ul className="space-y-1.5">
        {p.miembros.map(m => (
          <li key={m.id} className="flex items-center gap-2">
            <span className={`relative flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white ${color(m.id)}`}>{iniciales(m.nombre)}
              <span className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-white ${m.en_linea ? 'bg-emerald-500' : 'bg-slate-300'}`} /></span>
            <span className="min-w-0 flex-1 truncate">{m.nombre}{m.id === p.yo && <span className="text-slate-400"> (usted)</span>}</span>
            {m.admin && <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">Admin</span>}
            {p.yoAdmin && m.id !== p.yo && (
              <button type="button" disabled={busy} onClick={() => { if (window.confirm(`¿Quitar a ${m.nombre} del grupo?`)) void editar({ p_quitar: [m.id] }) }}
                aria-label={`Quitar a ${m.nombre}`} className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"><UserMinus size={14} /></button>
            )}
          </li>
        ))}
      </ul>
      <div className="mt-3 flex gap-2">
        <select value={agregar} onChange={e => setAgregar(e.target.value)} aria-label="Agregar miembro" className="min-h-8 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2 text-sm">
          <option value="">Agregar a…</option>
          {disponibles.map(c => <option key={c.id} value={c.id}>{c.nombre}{c.en_linea ? ' · en línea' : ''}</option>)}
        </select>
        <button type="button" disabled={!agregar || busy} onClick={() => void editar({ p_agregar: [agregar] })}
          className="flex items-center gap-1 rounded-lg bg-[#1F1D1B] px-2.5 text-xs font-semibold text-white disabled:opacity-40"><UserPlus size={14} />Agregar</button>
      </div>
      <button type="button" onClick={() => void salir()} className="mt-3 text-xs font-semibold text-red-600 hover:underline">Salir del grupo</button>
    </div>
  )
}
