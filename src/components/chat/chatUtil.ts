'use client'

import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js'

// Tipos y utilidades del chat interno (parche on-prem chat-interno.sql).
export type Ultimo = { id: number; texto: string; creado_at: string; mio: boolean; autor: string }
export type Contacto = { id: string; nombre: string; rol: string | null; area: string | null; en_linea: boolean; visto_at: string | null; desde_at: string | null }
export type ConvResumen = { id: string; tipo: 'directo' | 'grupo'; otro: string | null; nombre: string; miembros: number; no_leidos: number; ultimo: Ultimo | null }
export type Latido = { yo: string; mi_nombre: string; en_linea: number; no_leidos: number; ultimo_recibido: number | null; contactos: Contacto[]; conversaciones: ConvResumen[] }
export type Adjunto = { path: string; nombre: string; tipo: string; tamano: number | null; ancho?: number | null; alto?: number | null }
export type Mensaje = {
  id: number; de: string; autor: string; mio: boolean; tipo: 'texto' | 'adjunto' | 'sistema' | 'pantalla'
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
export const URL_HTTPS = 'https://10.30.100.13'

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
type Oyente = (evento: string, datos: Record<string, unknown>) => void
type Entrada = { ch: RealtimeChannel; listo: Promise<boolean>; oyentes: Set<Oyente> }
const canales = new Map<string, Entrada>()
export function unirseConversacion(supabase: SupabaseClient, conv: string, oyente: Oyente) {
  let e = canales.get(conv)
  if (!e) {
    const oyentes = new Set<Oyente>()
    const ch = supabase.channel(`chat-c:${conv}`, { config: { private: true, broadcast: { self: false } } })
    ch.on('broadcast', { event: '*' }, m => oyentes.forEach(o => o(m.event, (m.payload || {}) as Record<string, unknown>)))
    const listo = supabase.realtime.setAuth().then(() => new Promise<boolean>(res => {
      ch.subscribe(s => { if (s === 'SUBSCRIBED') res(true); else if (s !== 'CLOSED') res(false) })
    }))
    e = { ch, listo, oyentes }
    canales.set(conv, e)
  }
  const entrada = e
  entrada.oyentes.add(oyente)
  return {
    enviar: async (evento: string, datos: Record<string, unknown>) => {
      if (await entrada.listo) await entrada.ch.send({ type: 'broadcast', event: evento, payload: datos })
    },
    salir: () => {
      entrada.oyentes.delete(oyente)
      if (!entrada.oyentes.size && canales.get(conv) === entrada) { canales.delete(conv); void supabase.removeChannel(entrada.ch) }
    },
  }
}
