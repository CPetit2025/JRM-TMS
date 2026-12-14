'use client'

import { useEffect, useState } from 'react'
import { createClient } from '@supabase/supabase-js'
import { ChatBurbuja } from './Burbuja'
import type { ChatEntorno } from './chatUtil'

// Chat del TMS dentro del WMS. El servidor del WMS verifica la sesión y entrega un pase (token de 1 h del mismo
// usuario en el TMS, buscado por correo); con él se usa el mismo chat que en el TMS. Se renueva antes de vencer.
// Los componentes del chat son copia de los del TMS (src/components/chat): mantenerlos iguales.
type Pase = { token: string; exp: number; url: string; anon: string }
const MARGEN_S = 300

async function pedirPase(): Promise<Pase | null> {
  const r = await fetch('/api/chat/pase', { cache: 'no-store', credentials: 'same-origin' })
  if (!r.ok) return null              // sin sesión, usuario sin acceso en el TMS o chat no configurado
  return (await r.json()) as Pase
}

export function ChatFlotante({ subir = false }: { subir?: boolean }) {
  const [entorno, setEntorno] = useState<ChatEntorno | null>(null)
  useEffect(() => {
    let vivo = true
    let pase: Pase | null = null
    let pidiendo: Promise<Pase | null> | null = null
    let temporizador = 0
    const renovar = () => {
      pidiendo ??= pedirPase().catch(() => null).then(p => { pidiendo = null; if (p) pase = p; return p })
      return pidiendo
    }
    const vence = () => (pase ? pase.exp - Date.now() / 1000 : -1)
    const programar = () => {
      window.clearTimeout(temporizador)
      temporizador = window.setTimeout(() => { void renovar().then(() => { if (vivo) programar() }) }, Math.max(60, vence() - MARGEN_S) * 1000)
    }
    // Al volver a la pestaña (los temporizadores se frenan en segundo plano) se renueva si está por vencer
    const alVolver = () => { if (document.visibilityState === 'visible' && vence() < MARGEN_S) void renovar().then(() => { if (vivo) programar() }) }
    document.addEventListener('visibilitychange', alVolver)
    void renovar().then(p => {
      if (!vivo || !p) return
      const supabase = createClient(p.url, p.anon, {
        accessToken: async () => { if (vence() < 60) await renovar(); return pase?.token ?? null },
      })
      setEntorno({
        supabase, token: () => (vence() > 0 ? pase!.token : null), apiUrl: p.url, anonKey: p.anon,
        urlHttps: process.env.NEXT_PUBLIC_WMS_ORIGIN || window.location.origin, app: 'WMS', subir,
      })
      programar()
    })
    return () => { vivo = false; window.clearTimeout(temporizador); document.removeEventListener('visibilitychange', alVolver) }
  }, [subir])
  if (!entorno) return null
  return <ChatBurbuja entorno={entorno} />
}
