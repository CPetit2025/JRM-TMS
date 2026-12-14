'use client'

import { useEffect, useMemo, useRef } from 'react'
import { createClient } from '@/lib/supabase/client'
import { ChatBurbuja } from './Burbuja'
import type { ChatEntorno } from './chatUtil'

// Chat en el TMS: usa la sesión normal del TMS. (El WMS tiene su propio envoltorio con un pase de sesión.)
export function ChatFlotante() {
  const supabase = useMemo(() => createClient(), [])
  const token = useRef<string | null>(null)
  useEffect(() => {
    const leer = () => { void supabase.auth.getSession().then(({ data }) => { token.current = data.session?.access_token ?? null }) }
    leer()
    const { data } = supabase.auth.onAuthStateChange((_e, s) => { token.current = s?.access_token ?? null })
    const alVolver = () => { if (document.visibilityState === 'visible') leer() }   // renueva el token si venció en segundo plano
    document.addEventListener('visibilitychange', alVolver)
    return () => { data.subscription.unsubscribe(); document.removeEventListener('visibilitychange', alVolver) }
  }, [supabase])
  const entorno = useMemo<ChatEntorno>(() => ({
    supabase, token: () => token.current,
    apiUrl: process.env.NEXT_PUBLIC_SUPABASE_URL!, anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    urlHttps: 'https://10.30.100.13', app: 'TMS',
  }), [supabase])
  return <ChatBurbuja entorno={entorno} />
}
