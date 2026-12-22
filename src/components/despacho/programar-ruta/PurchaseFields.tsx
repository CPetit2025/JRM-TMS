'use client'
import { MailCheck } from 'lucide-react'
import { localDate } from '@/lib/outsourcing-form'
import { PURCHASE_FILES, type PurchaseForm } from '@/lib/route-purchase'

const control = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:ring-2 focus:ring-[#1F1D1B]'
const label = 'mb-1 block text-xs font-semibold text-slate-700'
const star = <span className="text-red-700">*</span>

/** Tercero sin tarifario: el gasto se confirma aquí con el correo de Compras, o se registra la urgencia. */
export function PurchaseFields({ value: v, onChange, missing, freight }: { value: PurchaseForm; onChange: (v: PurchaseForm) => void; missing: string; freight: number }) {
  const set = (patch: Partial<PurchaseForm>) => onChange({ ...v, ...patch })
  return (
    <section aria-label="Confirmación de Compras" className={`space-y-3 rounded-lg border p-3 ${missing ? 'border-amber-300 bg-amber-50/60' : 'border-emerald-200 bg-emerald-50/60'}`}>
      <div>
        <h5 className="flex items-center gap-2 text-sm font-semibold text-slate-900"><MailCheck className="h-4 w-4" aria-hidden />Confirmación de Compras</h5>
        <p className="mt-0.5 text-xs text-slate-600">Este transportista no usa tarifario: Compras debe confirmar el gasto antes de programar. {freight > 0 && <>Compruebe que el correo diga <strong>S/ {freight.toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong> sin IGV y el mismo proveedor.</>}</p>
      </div>
      {!v.exception && <div className="grid gap-3 sm:grid-cols-2">
        <label><span className={label}>Quién confirmó en Compras {star}</span><input className={control} maxLength={120} placeholder="Nombre y apellido" value={v.by} onChange={e => set({ by: e.target.value })} /></label>
        <label><span className={label}>Fecha y hora del correo {star}</span><input type="datetime-local" className={control} max={localDate(new Date().toISOString())} value={v.at} onChange={e => set({ at: e.target.value })} /></label>
        <label><span className={label}>Correo de Compras · PDF, PNG o JPG {star}</span><input type="file" accept={PURCHASE_FILES} className={control} onChange={e => set({ file: e.target.files?.[0] || null })} />{v.file && <span className="mt-0.5 block truncate text-[11px] text-slate-600">{v.file.name}</span>}</label>
        <label><span className={label}>Observación (opcional)</span><input className={control} maxLength={500} value={v.note} onChange={e => set({ note: e.target.value })} /></label>
      </div>}
      <label className="flex items-center gap-2 text-xs font-semibold text-slate-800"><input type="checkbox" checked={v.exception} onChange={e => set({ exception: e.target.checked, reason: '', file: null })} />Urgencia: programar sin la confirmación de Compras</label>
      {v.exception && <label><span className={label}>Motivo de la urgencia {star}</span><input className={control} maxLength={500} placeholder="Mínimo 10 caracteres. Se avisa al Jefe de Distribución y al administrador." value={v.reason} onChange={e => set({ reason: e.target.value })} /></label>}
      {missing && <p role="status" className="text-xs font-semibold text-amber-900">Falta: {missing}.</p>}
    </section>
  )
}
