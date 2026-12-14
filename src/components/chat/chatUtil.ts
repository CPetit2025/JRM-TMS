'use client'

import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js'

// Tipos y utilidades del chat interno (parche on-prem chat-interno.sql).
export type Ultimo = { id: number; texto: string; creado_at: string; mio: boolean; autor: string }
export type Contacto = { id: string; nombre: string; rol: string | null; area: string | null; en_linea: boolean; visto_at: string | null; desde_at: string | null }
export type ConvResumen = { id: string; tipo: 'directo' | 'grupo'; otro: string | null; nombre: string; miembros: number; no_leidos: number; ultimo: Ultimo | null }
export type Latido = { yo: string; mi_nombre: string; en_linea: number; no_leidos: number; ultimo_recibido: number | null; contactos: Contacto[]; conversaciones: ConvResumen[] }
export type Adjunto = { path: string; nombre: string; tipo: string; tamano: number | null; ancho?: number | null; alto?: number | null }
export type Mensaje = {
  id: number; de: string; autor: string; mio: boolean; tipo: 'texto' | 'adjunto' | 'sistema' | 'pantalla' | 'llamada'
  creado_at: string; eliminado: boolean; texto: string | null; adjunto: Adjunto | null
}
export type Miembro = { id: string; nombre: string; admin: boolean; leido_hasta: number; en_linea: boolean }
export type EventoChat = { evento: 'nuevo' | 'leido' | 'eliminado'; conv: string; id?: number; de?: string; n: number }

export const BUCKET = 'chat'
export const MAX_ARCHIVO = 25 * 1024 * 1024
const colores = ['bg-blue-600', 'bg-emerald-600', 'bg-violet-600', 'bg-amber-600', 'bg-rose-600', 'bg-cyan-700']
export const color = (id: string) => colores[[...id].reduce((a, c) => a + c.charCodeAt(0), 0) % colores.length]
export const iniciales = (n: string) => n.split(' ').filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?'
const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('es-PE', { timeZone: 'America/Lima', ...o })
export const hora = (v: string) => fmt({ hour: '2-digit', minute: '2-digit' }).format(new Date(v))
export const dia = (v: string | Date) => fmt({ year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(v))
export function diaHora(v: string) {
  return dia(v) === dia(new Date()) ? hora(v) : fmt({ day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(v))
}
export function etiquetaDia(v: string) {
  const hoy = new Date(), ayer = new Date(Date.now() - 86_400_000)
  if (dia(v) === dia(hoy)) return 'Hoy'
  if (dia(v) === dia(ayer)) return 'Ayer'
  return fmt({ weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(v))
}
export function visto(c: Pick<Contacto, 'en_linea' | 'visto_at'>) {
  if (c.en_linea) return 'En línea'
  if (!c.visto_at) return 'Sin conexión reciente'
  const min = Math.round((Date.now() - Date.parse(c.visto_at)) / 60000)
  if (min < 60) return `Visto hace ${Math.max(1, min)} min`
  if (min < 24 * 60) return `Visto hace ${Math.round(min / 60)} h`
  return `Visto el ${diaHora(c.visto_at)}`
}
export const tamano = (b: number | null | undefined) => b == null ? '' : b < 1024 ? `${b} B` : b < 1048576 ? `${Math.round(b / 1024)} KB` : `${(b / 1048576).toFixed(1)} MB`
export const esImagen = (tipo: string | null | undefined) => !!tipo && /^image\/(png|jpe?g|gif|webp|bmp)$/i.test(tipo)
// Entorno del chat: el mismo chat (base del TMS) se usa desde el TMS y desde el WMS.
export type ChatEntorno = {
  supabase: SupabaseClient
  token: () => string | null          // token vigente, para avisos con fetch keepalive al cerrar la pestaña
  apiUrl: string; anonKey: string     // API del TMS para esos avisos
  urlHttps: string                    // dirección segura de esta app (micrófono, pantalla y notificaciones lo exigen)
  app: string                         // 'TMS' | 'WMS'
  subir?: boolean                     // la burbuja va más arriba (en el WMS abajo está el asistente IA)
}

// Sonido corto de dos notas (Web Audio, sin archivos). El navegador solo deja sonar tras un clic o tecla.
let audio: AudioContext | null = null
export function prepararAudio() {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    if (!Ctx) return
    audio ??= new Ctx()
    if (audio.state === 'suspended') void audio.resume()
  } catch { /* sin audio */ }
}
// Timbre de llamada (máx. 48 s) hasta que se detiene: «entrante» (trino) o «saliente» (tono de espera).
// Se programa entero en el reloj de audio: Chrome frena los temporizadores de las pestañas en segundo plano, el audio no.
export function timbre(tipo: 'entrante' | 'saliente'): () => void {
  const nodos: OscillatorNode[] = []
  let reintento = 0
  const tono = (ctx: AudioContext, frecs: number[], inicio: number, dur: number, vol: number) => {
    for (const f of frecs) {
      const o = ctx.createOscillator(), g = ctx.createGain()
      o.type = 'sine'; o.frequency.value = f; o.connect(g); g.connect(ctx.destination)
      g.gain.setValueAtTime(0, inicio); g.gain.linearRampToValueAtTime(vol, inicio + 0.02)
      g.gain.setValueAtTime(vol, inicio + dur - 0.04); g.gain.linearRampToValueAtTime(0, inicio + dur)
      o.start(inicio); o.stop(inicio + dur + 0.01); nodos.push(o)
    }
  }
  const programar = () => {
    try {
      prepararAudio()
      if (!audio || audio.state !== 'running') return false
      const t0 = audio.currentTime + 0.03
      const periodo = tipo === 'entrante' ? 3.2 : 4
      for (let k = 0; k * periodo < 48; k++) {
        const t = t0 + k * periodo
        if (tipo === 'entrante') { for (let r = 0; r < 2; r++) for (let i = 0; i < 10; i++) tono(audio, [i % 2 ? 988 : 784], t + r * 1.2 + i * 0.08, 0.075, 0.22) }
        else tono(audio, [440, 480], t, 1.4, 0.09)
      }
      return true
    } catch { return true }
  }
  // Si el navegador aún no deja sonar (falta un clic en la página), reintenta cada segundo
  if (!programar()) reintento = window.setInterval(() => { if (programar()) window.clearInterval(reintento) }, 1000)
  return () => {
    window.clearInterval(reintento)
    for (const o of nodos) { try { o.stop() } catch { /* ya terminó */ } }
    nodos.length = 0
  }
}
export function sonar() {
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
// Notificación del sistema y captura/compartir pantalla: solo en contexto seguro (HTTPS).
export const seguro = () => typeof window !== 'undefined' && window.isSecureContext
export const puedeNotificar = () => seguro() && 'Notification' in window
export const puedeCapturar = () => seguro() && !!navigator.mediaDevices?.getDisplayMedia

// Canal privado por conversación («chat-c:<id>»), compartido entre «escribiendo…» y la pantalla compartida.
// - Se crea recién cuando terminó de cerrarse el anterior del mismo tema (supabase-js reutiliza por tema).
// - «enviar» espera a que el canal esté unido (Phoenix reintenta solo si la primera unión falló).
// - Si todos salen antes de que termine de unirse, no queda un canal fantasma.
type Oyente = (evento: string, datos: Record<string, unknown>) => void
type Entrada = { ch: RealtimeChannel | null; oyentes: Set<Oyente>; cerrado: boolean }
const canales = new Map<string, Entrada>()
const saliendo = new Map<string, Promise<unknown>>()
const unido = async (e: Entrada, ms = 8000) => {
  const hasta = Date.now() + ms
  while (Date.now() < hasta && !e.cerrado) {
    if (e.ch?.state === 'joined') return true
    await new Promise(r => setTimeout(r, 150))
  }
  return false
}
export function unirseConversacion(supabase: SupabaseClient, conv: string, oyente: Oyente) {
  let e = canales.get(conv)
  if (!e) {
    const entrada: Entrada = { ch: null, oyentes: new Set(), cerrado: false }
    canales.set(conv, entrada)
    void (async () => {
      await saliendo.get(conv)?.catch(() => undefined)
      await supabase.realtime.setAuth().catch(() => undefined)
      if (entrada.cerrado) return
      const ch = supabase.channel(`chat-c:${conv}`, { config: { private: true, broadcast: { self: false } } })
      ch.on('broadcast', { event: '*' }, m => entrada.oyentes.forEach(o => o(m.event, (m.payload || {}) as Record<string, unknown>)))
      entrada.ch = ch
      ch.subscribe()
    })()
    e = entrada
  }
  const entrada = e
  entrada.oyentes.add(oyente)
  return {
    enviar: async (evento: string, datos: Record<string, unknown>): Promise<boolean> => {
      if (!(await unido(entrada))) return false
      return (await entrada.ch!.send({ type: 'broadcast', event: evento, payload: datos })) === 'ok'
    },
    salir: () => {
      entrada.oyentes.delete(oyente)
      if (entrada.oyentes.size || entrada.cerrado) return
      entrada.cerrado = true
      if (canales.get(conv) === entrada) canales.delete(conv)
      if (entrada.ch) {
        const p = supabase.removeChannel(entrada.ch).finally(() => { if (saliendo.get(conv) === p) saliendo.delete(conv) })
        saliendo.set(conv, p)
      }
    },
  }
}