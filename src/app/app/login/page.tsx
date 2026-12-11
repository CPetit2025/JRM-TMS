"use client"
import Image from 'next/image'
import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2, Eye, EyeOff, UserCircle, Download } from 'lucide-react'
import { toast } from 'sonner'
import { Capacitor } from '@capacitor/core'
import { createClient } from '@/lib/supabase/client'
import { AppUpdateNotice } from '@/components/AppUpdateNotice'
import { AppVersionInfo } from '@/components/AppVersionInfo'

export default function OperativeLogin() {
  const router = useRouter()
  const [identifier, setIdentifier] = useState('')
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [showPin, setShowPin] = useState(false)
  const [rememberMe, setRememberMe] = useState(false)

  useEffect(() => {
    const initial = window.setTimeout(() => {
      const savedId = localStorage.getItem('jrm_saved_operative_id')
      if (savedId) { setIdentifier(savedId); setRememberMe(true) }
    }, 0)
    return () => window.clearTimeout(initial)
  }, [])

  // JRM local: el portal de conductores es lo único público por tms.<dominio>, así que la descarga del APK va aquí
  // (en /login quedaba detrás de Access). Dentro de la app instalada no se muestra: ahí avisa AppUpdateNotice.
  const [apk, setApk] = useState<{ url: string; version: string; build: number | null } | null>(null)
  useEffect(() => {
    if (Capacitor.isNativePlatform()) return
    fetch('/api/app-version', { cache: 'no-store' }).then(r => r.json()).then(data => {
      const a = data.android
      if (a && typeof a.installer_url === 'string' && new URL(a.installer_url).protocol === 'https:') {
        setApk({ url: a.installer_url, version: a.version, build: a.build_number ?? null })
      }
    }).catch(() => {})
  }, [])

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault()
    
    if (!identifier.trim()) {
      toast.error('Ingrese un Usuario o DNI válido')
      return
    }
    
    if (!password.trim()) {
      toast.error('Ingrese su contraseña o PIN')
      return
    }
    
    setLoading(true)
    
    try {
      const supabase = createClient()
      
      const cleanId = identifier.trim()
      const cleanPass = password.trim()
      
      // Si es solo números (DNI), le agregamos @jrm.com (formato estándar operativo)
      const email = /^\d+$/.test(cleanId) ? `${cleanId}@jrm.com` : cleanId

      const { data, error } = await supabase.auth.signInWithPassword({
        email: email,
        password: cleanPass
      })

      if (error) {
        toast.error('Credenciales incorrectas')
        setLoading(false)
        return
      }

      const { data: profile } = await supabase.from('profiles')
        .select('is_active, employee_type').eq('id', data.user.id).maybeSingle()
      if (!profile?.is_active) {
        await supabase.auth.signOut()
        toast.error('Cuenta pendiente de aprobación.')
        setLoading(false)
        return
      }

      toast.success('Bienvenido al Portal Operativo')
      
      if (rememberMe) {
        localStorage.setItem('jrm_saved_operative_id', cleanId)
      } else {
        localStorage.removeItem('jrm_saved_operative_id')
      }
      
      // Check if user is a driver (exists in drivers table)
      const { data: driver } = await supabase
        .from('drivers')
        .select('*')
        .eq('profile_id', data.user.id)
        .maybeSingle()
        
      if (profile.employee_type === 'CONDUCTOR' || driver) {
        if (!driver) {
          await supabase.auth.signOut()
          toast.error('Tu perfil de conductor no está vinculado. Contacta al administrador.')
          setLoading(false)
          return
        }
        if (!driver.is_active) {
          await supabase.auth.signOut()
          toast.error('Conductor pendiente de aprobación.')
          setLoading(false)
          return
        }
        localStorage.setItem('jrm_driver', JSON.stringify(driver))
        router.replace('/app')
      } else {
        router.replace('/app/actividades')
      }
      
    } catch {
      toast.error('Ocurrió un error al intentar acceder')
      setLoading(false)
    }
  }

  return (
    <div className="min-h-dvh bg-[#1F1D1B] flex flex-col items-center justify-center p-3">
      <AppUpdateNotice />
      <div className="w-full max-w-sm bg-white rounded-2xl shadow-2xl px-6 py-5">
        <div className="flex flex-col items-center mb-4 text-center">
          <Image 
            src="/jrm-logo-v2.png" 
            alt="JRM Logo" 
            width={118}
            height={46}
            className="object-contain mb-2 drop-shadow-sm"
          />
          <h1 className="text-xl font-black text-[#1F1D1B] tracking-wide">JRM Portal Operativo</h1>
          <p className="text-sm text-slate-500 mt-1 font-medium">Acceso al personal operativo</p>
        </div>

        <form onSubmit={handleLogin} className="space-y-3.5">
          <div>
            <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5 ml-1">
              Usuario o DNI
            </label>
            <div className="relative group">
              <UserCircle className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 w-5 h-5 group-focus-within:text-[#1F1D1B] transition-colors" />
              <input 
                type="text"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder="Ej. 74859632"
                className="w-full pl-11 pr-4 py-3 bg-slate-50/50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#1F1D1B]/20 focus:border-[#1F1D1B] transition-all font-semibold text-slate-700"
                autoComplete="username"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5 ml-1">
              Contraseña
            </label>
            <div className="relative group">
              <input 
                type={showPin ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full pl-4 pr-12 py-3 bg-slate-50/50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#1F1D1B]/20 focus:border-[#1F1D1B] transition-all tracking-widest font-mono text-base font-bold text-slate-800"
              />
              <button 
                type="button"
                onClick={() => setShowPin(!showPin)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-[#1F1D1B] focus:outline-none p-2 transition-colors"
              >
                {showPin ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
              </button>
            </div>
          </div>

          <div className="flex items-center">
            <input 
              id="remember"
              type="checkbox"
              checked={rememberMe}
              onChange={(e) => setRememberMe(e.target.checked)}
              className="w-4 h-4 text-[#1F1D1B] bg-slate-100 border-slate-300 rounded focus:ring-[#1F1D1B]"
            />
            <label htmlFor="remember" className="ml-2 text-sm text-slate-600 font-medium cursor-pointer">
              Recordar mi usuario
            </label>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full bg-[#1F1D1B] hover:bg-[#001f40] text-white font-bold py-3 px-4 rounded-xl transition-colors duration-200 flex items-center justify-center shadow-lg active:scale-[0.98]"
          >
            {loading ? (
              <Loader2 className="w-5 h-5 animate-spin" />
            ) : (
              'Iniciar sesión'
            )}
          </button>
        </form>

        <p className="mt-3 text-center text-xs text-slate-500">Tu sesión se mantiene abierta en este dispositivo hasta que cierres sesión. Usa un dispositivo personal.</p>

        <div className="mt-4 text-center">
          <p className="text-sm text-slate-600">
            ¿No tienes acceso?{' '}
            <button 
              onClick={() => router.push('/app/register')}
              className="text-[#1F1D1B] font-bold hover:underline"
            >
              Solicítalo aquí
            </button>
          </p>
        </div>

        {apk && (
          <div className="mt-4 pt-3 border-t border-slate-100">
            <a href={apk.url} rel="noopener noreferrer"
              className="w-full min-h-11 py-3 px-4 bg-green-600 hover:bg-green-700 text-white font-bold rounded-xl flex items-center justify-center gap-2">
              <Download className="h-5 w-5 shrink-0" /><span>Descargar app para conductores (APK)</span>
            </a>
            <p className="mt-2 text-center text-xs text-slate-500">
              Android · versión {apk.version}{apk.build ? ` (build ${apk.build})` : ''}. Instálala encima de la anterior.
            </p>
          </div>
        )}

        <div className="mt-4 pt-3 border-t border-slate-100 text-center">
          <p className="text-xs text-slate-400 font-bold uppercase tracking-wider">
            Portal Operativo
          </p>
          <AppVersionInfo className="mt-1" />
        </div>
      </div>
    </div>
  )
}
