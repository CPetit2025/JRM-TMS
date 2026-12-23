'use client'

import { useEffect, useMemo, useState, type ChangeEvent } from 'react'
import { CheckCircle2, FileImage, Loader2, Save, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { protectedFileHref } from '@/lib/protected-files'

/** Firma del Administrador General. Solo se guarda desde aquí: las demás pestañas no la tocan. */
export function SignatureSettings() {
  const supabase = useMemo(() => createClient(), [])
  const [url, setUrl] = useState('')
  const [saved, setSaved] = useState('')
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [busy, setBusy] = useState<'' | 'upload' | 'save'>('')
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    void supabase.from('system_settings').select('value').eq('key', 'admin_signature_url').maybeSingle().then(({ data, error: loadError }) => {
      if (cancelled) return
      if (loadError) { setError(`No se pudo consultar la firma: ${loadError.message}`); setStatus('failed'); return }
      setUrl(String(data?.value ?? '')); setSaved(String(data?.value ?? '')); setStatus('ready')
    })
    return () => { cancelled = true }
  }, [supabase])

  const upload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (!['image/png', 'image/jpeg'].includes(file.type)) { toast.error('Selecciona una imagen PNG o JPG'); return }
    if (file.size > 2 * 1024 * 1024) { toast.error('La imagen no debe superar los 2 MB'); return }
    setBusy('upload'); setError('')
    const name = `admin_signature_${Date.now()}.${file.type === 'image/png' ? 'png' : 'jpg'}`
    const { error: uploadError } = await supabase.storage.from('signatures').upload(name, file, { upsert: true })
    setBusy('')
    if (uploadError) { setError(`No se pudo subir la firma: ${uploadError.message}`); return }
    setUrl(supabase.storage.from('signatures').getPublicUrl(name).data.publicUrl)
  }

  const save = async () => {
    setBusy('save'); setError('')
    const { error: saveError } = await supabase.from('system_settings').upsert([{ key: 'admin_signature_url', value: url }])
    setBusy('')
    if (saveError) { const message = `No se guardó la firma: ${saveError.message}`; setError(message); toast.error(message); return }
    setSaved(url)
    toast.success(url ? 'Firma guardada' : 'Firma quitada')
  }

  if (status === 'loading') return <p className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />Consultando firma…</p>

  const dirty = url !== saved
  return <div className="space-y-5">
    <div><h2 className="font-semibold text-[#1F1D1B]">Firma del Administrador General</h2><p className="mt-1 text-sm text-slate-600">Se adjunta en la liquidación mensual de alquileres cuando está aprobada.</p></div>
    {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    <fieldset disabled={status === 'failed' || !!busy} className="space-y-5 disabled:opacity-60">
      <div className="grid h-44 place-items-center rounded-lg border border-slate-200 bg-slate-50 p-4">
        {/* eslint-disable-next-line @next/next/no-img-element -- archivo protegido con enlace temporal */}
        {url ? <img src={protectedFileHref(url)} alt="Firma del Administrador General" className="max-h-36 max-w-full object-contain" /> : <p className="text-sm text-slate-500">Sin firma cargada</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 focus-within:ring-2 focus-within:ring-[#1F1D1B] hover:bg-slate-50">
          {busy === 'upload' ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileImage className="h-4 w-4" />}{url ? 'Cambiar imagen' : 'Seleccionar imagen'}
          <input type="file" className="sr-only" accept="image/png, image/jpeg" onChange={event => void upload(event)} />
        </label>
        {url && <button type="button" onClick={() => setUrl('')} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-red-700 hover:bg-red-50"><Trash2 className="h-4 w-4" />Quitar</button>}
        <span className="text-xs text-slate-500">PNG con fondo transparente o JPG, hasta 2 MB.</span>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-3 border-t border-slate-100 pt-4">
        <span className={`inline-flex items-center gap-1 text-xs ${dirty ? 'text-amber-800' : 'text-slate-500'}`}>{dirty ? 'Cambio sin guardar.' : saved ? <><CheckCircle2 className="h-4 w-4 text-emerald-600" />Firma guardada</> : ''}</span>
        <button type="button" onClick={() => void save()} disabled={!dirty} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[#1F1D1B] px-4 text-sm font-medium text-white hover:bg-[#45413D] disabled:opacity-50">{busy === 'save' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}Guardar firma</button>
      </div>
    </fieldset>
  </div>
}
