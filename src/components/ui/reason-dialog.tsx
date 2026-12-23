'use client'

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { Modal } from '@/components/ui/modal'

export type ReasonContent = { body?: ReactNode; /** Impide confirmar y explica por qué. */ blocked?: string }
export type ReasonRequest = {
  title: string
  description?: ReactNode
  /** Detalle que se consulta al abrir (qué se va a cambiar). */
  load?: () => Promise<ReasonContent>
  /** Resultado a elegir; se antepone al detalle escrito. */
  options?: string[]
  label?: string
  placeholder?: string
  minLength?: number
  confirmLabel?: string
  /** Ejecuta la acción. Si devuelve un texto, es el error: la ventana sigue abierta y no se pierde lo escrito. */
  onConfirm?: (reason: string) => Promise<string | null | void>
}
type Open = ReasonRequest & { id: number; resolve: (reason: string | null) => void }

let show: ((request: Open) => void) | null = null
let nextId = 0

/** Pide un motivo en una ventana del sistema (reemplaza a window.prompt). Devuelve el texto o null si se cancela. */
export function askReason(request: ReasonRequest): Promise<string | null> {
  return new Promise(resolve => { if (show) show({ ...request, id: ++nextId, resolve }); else resolve(null) })
}

export function ReasonDialogHost() {
  const [open, setOpen] = useState<Open | null>(null)
  useEffect(() => {
    show = request => setOpen(previous => { previous?.resolve(null); return request })
    return () => { show = null }
  }, [])
  const finish = useCallback((reason: string | null) => setOpen(current => { current?.resolve(reason); return null }), [])
  return open ? <ReasonDialog key={open.id} request={open} finish={finish} /> : null
}

function ReasonDialog({ request, finish }: { request: Open; finish: (reason: string | null) => void }) {
  const { options, minLength = 5 } = request
  const id = useId()
  const field = useRef<HTMLTextAreaElement>(null)
  const [content, setContent] = useState<ReasonContent | null>(request.load ? null : {})
  const [option, setOption] = useState('')
  const [detail, setDetail] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    request.load?.().then(result => { if (alive) setContent(result) })
      .catch(() => { if (alive) setContent({ body: <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">No se pudo consultar el detalle. Puedes continuar: el sistema valida la acción al confirmar.</p> }) })
    return () => { alive = false }
  }, [request])
  useEffect(() => { if (!options) field.current?.focus() }, [options])

  const close = useCallback(() => { if (!saving) finish(null) }, [saving, finish])
  const missing = minLength - detail.trim().length
  const ready = !!content && !content.blocked && (!options || !!option) && missing <= 0
  const confirm = async () => {
    if (!ready || saving) return
    const reason = option ? `${option}: ${detail.trim()}` : detail.trim()
    if (request.onConfirm) {
      setSaving(true); setError('')
      let failure: string | null | void
      try { failure = await request.onConfirm(reason) } catch (cause) { failure = (cause as { message?: string })?.message || 'No se pudo completar la acción.' }
      setSaving(false)
      if (failure) { setError(failure); return }
    }
    finish(reason)
  }

  return <Modal isOpen onClose={close} title={request.title} maxWidth="max-w-2xl" footer={<div className="flex flex-wrap items-center justify-end gap-2">
    <button type="button" onClick={close} disabled={saving} className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">{content?.blocked ? 'Cerrar' : 'Cancelar'}</button>
    {!content?.blocked && <button type="button" onClick={() => void confirm()} disabled={!ready || saving} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[#1F1D1B] px-4 text-sm font-medium text-white hover:bg-[#45413D] disabled:opacity-50">{saving && <Loader2 className="h-4 w-4 animate-spin" />}{request.confirmLabel || 'Confirmar'}</button>}
  </div>}>
    <div className="space-y-4">
      {request.description && <div className="text-sm text-slate-600">{request.description}</div>}
      {!content ? <p className="flex items-center gap-2 text-sm text-slate-500" role="status"><Loader2 className="h-4 w-4 animate-spin" />Consultando detalle…</p> : content.body}
      {content?.blocked && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{content.blocked}</p>}
      {!content?.blocked && <fieldset disabled={saving} className="space-y-4">
        {options && <div role="radiogroup" aria-label="Resultado" className="space-y-1.5">
          <p className="text-sm font-medium text-slate-700">Resultado</p>
          <div className="flex flex-wrap gap-2">{options.map(value => <button key={value} type="button" role="radio" aria-checked={option === value} onClick={() => { setOption(value); field.current?.focus() }}
            className={`min-h-10 rounded-lg border px-3 text-sm font-medium ${option === value ? 'border-[#1F1D1B] bg-[#1F1D1B] text-white' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'}`}>{value}</button>)}</div>
        </div>}
        <div>
          <label htmlFor={id} className="text-sm font-medium text-slate-700">{request.label || 'Motivo'}</label>
          <textarea id={id} ref={field} rows={3} value={detail} placeholder={request.placeholder} onChange={event => { setDetail(event.target.value); setError('') }}
            className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:ring-2 focus:ring-[#1F1D1B]" />
          <p className="mt-1 text-xs text-slate-500">{options && !option ? 'Elige un resultado. ' : ''}{missing > 0 ? `Mínimo ${minLength} caracteres; faltan ${missing}.` : 'Queda registrado con tu nombre.'}</p>
        </div>
      </fieldset>}
      {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
    </div>
  </Modal>
}
