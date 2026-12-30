'use client'

import { useState } from 'react'
import { correctQueuedGuide, correctQueuedOdometer, isPermanentSyncError, type OfflineAction } from '@/lib/route-point-sync'

/** Guía guardada en el teléfono. Si el servidor rechazó el odómetro o el número de guía (ya registrado en otro
 *  servicio), se corrige aquí sin repetir las fotos. */
export function QueuedGuide({ action, busy, onRetry }: { action: OfflineAction | undefined; busy: boolean; onRetry: () => Promise<void> }) {
  const [value, setValue] = useState(''), [error, setError] = useState(''), [saving, setSaving] = useState(false)
  const rejected = !!action && isPermanentSyncError(action) && /od[oó]metro/i.test(action.last_error || '')
  const duplicated = !!action && isPermanentSyncError(action) && /ya está registrada en el servicio/i.test(action.last_error || '')
  const [guide, setGuide] = useState('')
  const working = busy || saving
  const correctGuide = async () => {
    const number = guide.trim().toUpperCase().replace(/\s+/g, '')
    if (!action || !/^[A-Z0-9]{1,6}-[0-9]{1,10}$/.test(number)) { setError('Escribe serie y número, por ejemplo T001-7151.'); return }
    setSaving(true); setError('')
    try { await correctQueuedGuide(action.id, number); setGuide(''); await onRetry() }
    catch (err) { setError(err instanceof Error ? err.message : 'No se pudo guardar la corrección.') }
    finally { setSaving(false) }
  }
  const correct = async () => {
    const km = Number(value.replace(',', '.'))
    if (!action || !(km > 0 && km < 5000000)) { setError('Escribe el odómetro (km) que marca el tablero.'); return }
    setSaving(true); setError('')
    try { await correctQueuedOdometer(action.id, km); setValue(''); await onRetry() }
    catch (err) { setError(err instanceof Error ? err.message : 'No se pudo guardar la corrección.') }
    finally { setSaving(false) }
  }
  return <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
    <p>Guía guardada en este dispositivo. Envío pendiente; el servicio continúa bloqueado.</p>
    <p className="mt-1 text-xs">{action?.last_error || 'Se requiere conexión para confirmar la recepción.'}</p>
    {rejected && <div className="mt-3 space-y-2 rounded-lg border border-amber-300 bg-white p-3">
      <label className="block font-semibold">Corregir odómetro de la parada (km)
        <input inputMode="decimal" value={value} disabled={working} placeholder={`Enviaste ${String(action?.payload.odometer ?? '')}`} onChange={e => setValue(e.target.value.replace(/[^0-9.,]/g, ''))} className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 px-3 font-normal text-slate-900" /></label>
      <p className="text-xs">Escribe solo lo que marca el tablero; las fotos se conservan. Si ya estaba bien, no lo cambies: avisa a Despacho para que revise la lectura anterior.</p>
      <button type="button" disabled={working || !value} onClick={() => void correct()} className="min-h-11 w-full rounded-lg bg-[#1F1D1B] px-3 font-semibold text-white disabled:opacity-50">{working ? 'Enviando…' : 'Corregir y enviar'}</button>
      {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
    </div>}
    {duplicated && <div className="mt-3 space-y-2 rounded-lg border border-amber-300 bg-white p-3">
      <label className="block font-semibold">Corregir número de guía
        <input value={guide} disabled={working} maxLength={18} autoCapitalize="characters" spellCheck={false} placeholder={`Enviaste ${String(action?.payload.guide ?? '')}`} onChange={e => setGuide(e.target.value.toUpperCase())} className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 px-3 font-normal text-slate-900" /></label>
      <p className="text-xs">Escribe el número impreso en la guía; las fotos se conservan. Si el que enviaste es correcto, avisa a Despacho para que lo retire del otro servicio y luego reintenta.</p>
      <button type="button" disabled={working || !guide} onClick={() => void correctGuide()} className="min-h-11 w-full rounded-lg bg-[#1F1D1B] px-3 font-semibold text-white disabled:opacity-50">{working ? 'Enviando…' : 'Corregir y enviar'}</button>
      {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
    </div>}
    <button type="button" disabled={working} onClick={() => void onRetry()} className="mt-2 min-h-11 rounded-lg border border-amber-300 px-3 font-semibold">Reintentar envío</button>
  </div>
}
