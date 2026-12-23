'use client'

import { useEffect, useMemo, useState } from 'react'
import { Loader2, Save } from 'lucide-react'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { validRuc } from '@/lib/ruc'

type Company = { company_name: string; company_ruc: string; company_address: string }
const KEYS = ['company_name', 'company_ruc', 'company_address'] as const
// Propuesta inicial mientras nadie haya guardado los datos en la base.
const INITIAL: Company = { company_name: 'ESTANTERIAS METALICAS JRM S.A.C.', company_ruc: '20475428634', company_address: 'Calle Los Duraznos 645, San Juan de Lurigancho, Lima' }
const INPUT = 'mt-1.5 min-h-11 w-full rounded-lg border bg-white px-3 text-sm text-slate-900 outline-none focus:ring-2 focus:ring-[#1F1D1B]'

/** Datos de la empresa: una sola copia en la base, igual para todos los usuarios. */
export function CompanySettings() {
  const supabase = useMemo(() => createClient(), [])
  const [form, setForm] = useState<Company>(INITIAL)
  const [saved, setSaved] = useState<Company | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    void supabase.from('system_settings').select('key, value').in('key', [...KEYS]).then(({ data, error: loadError }) => {
      if (cancelled) return
      if (loadError) { setError(`No se pudieron consultar los datos de la empresa: ${loadError.message}`); setStatus('failed'); return }
      if (data?.length) {
        const stored = Object.fromEntries(KEYS.map(key => [key, String(data.find(row => row.key === key)?.value ?? '')])) as Company
        setForm(stored); setSaved(stored)
      }
      setStatus('ready')
    })
    return () => { cancelled = true }
  }, [supabase])

  const rucError = form.company_ruc && !validRuc(form.company_ruc) ? (/^\d{11}$/.test(form.company_ruc) ? 'Ese RUC no existe: revisa los dígitos.' : 'El RUC tiene 11 dígitos.') : ''
  const complete = KEYS.every(key => form[key].trim())
  const dirty = !saved || KEYS.some(key => form[key].trim() !== saved[key])
  const set = (key: keyof Company, value: string) => setForm(previous => ({ ...previous, [key]: value }))

  const save = async () => {
    setSaving(true); setError('')
    const clean = Object.fromEntries(KEYS.map(key => [key, form[key].trim()])) as Company
    const { error: saveError } = await supabase.from('system_settings').upsert(KEYS.map(key => ({ key, value: clean[key] })))
    setSaving(false)
    if (saveError) { const message = `No se guardaron los datos: ${saveError.message}`; setError(message); toast.error(message); return }
    setForm(clean); setSaved(clean)
    toast.success('Datos de la empresa guardados')
  }

  if (status === 'loading') return <p className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />Consultando datos de la empresa…</p>

  return <div className="space-y-5">
    <div><h2 className="font-semibold text-[#1F1D1B]">Datos de la empresa</h2><p className="mt-1 text-sm text-slate-600">Son los mismos para todos los usuarios y salen en la liquidación mensual de alquileres.</p></div>
    {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    {status === 'ready' && !saved && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">Aún no se han guardado. Revisa los datos propuestos y pulsa «Guardar datos».</p>}
    <fieldset disabled={status === 'failed' || saving} className="space-y-5 disabled:opacity-60">
      <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_14rem]">
        <label className="block text-sm font-medium text-slate-700">Razón social
          <input type="text" value={form.company_name} onChange={event => set('company_name', event.target.value)} className={`${INPUT} border-slate-300`} />
        </label>
        <label className="block text-sm font-medium text-slate-700">RUC
          <input type="text" inputMode="numeric" maxLength={11} value={form.company_ruc} aria-invalid={!!rucError} onChange={event => set('company_ruc', event.target.value.replace(/\D/g, ''))} className={`${INPUT} tabular-nums ${rucError ? 'border-red-400' : 'border-slate-300'}`} />
          {rucError && <span role="alert" className="mt-1 block text-xs font-normal text-red-700">{rucError}</span>}
        </label>
        <label className="block text-sm font-medium text-slate-700 md:col-span-2">Dirección principal
          <input type="text" value={form.company_address} onChange={event => set('company_address', event.target.value)} className={`${INPUT} border-slate-300`} />
        </label>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-3 border-t border-slate-100 pt-4">
        <span className="text-xs text-slate-500">{!complete ? 'Completa los tres datos para guardar.' : !dirty ? 'Sin cambios por guardar.' : ''}</span>
        <button type="button" onClick={() => void save()} disabled={!complete || !!rucError || !dirty} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[#1F1D1B] px-4 text-sm font-medium text-white hover:bg-[#45413D] disabled:opacity-50">{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}Guardar datos</button>
      </div>
    </fieldset>
  </div>
}
