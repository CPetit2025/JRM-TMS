"use client"
import { useState, useEffect, useMemo } from 'react'
import { DollarSign, FileText, Camera, CheckCircle2, Wand2, Loader2, Fuel, Receipt, Utensils, Package, BedDouble, Wrench, ParkingCircle, Pencil } from 'lucide-react'
import Link from 'next/link'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { useRouter } from 'next/navigation'
import { useActiveTrip } from '@/contexts/ActiveTripContext'
import { db } from '@/lib/offline/db'
import { AdvanceRequestCard } from '@/components/driver/AdvanceRequestCard'
export default function GastosPage() {
  const [activeTab, setActiveTab] = useState<'gastos' | 'documentos'>('gastos')
  const [gastos, setGastos] = useState<{ tipo: string; monto: string; photo: string | null; status: string; id?: string; comment?: string | null; approved?: number | null }[]>([])
  const [fixing, setFixing] = useState<{ id: string; monto: string; file: File | null } | null>(null)
  const [gastoForm, setGastoForm] = useState({ tipo: 'PEAJE', monto: '', galones: '', odometro: '' })
  const [gastoPhoto, setGastoPhoto] = useState<string | null>(null)
  const [gastoFile, setGastoFile] = useState<File | null>(null)
  const [isExtracting, setIsExtracting] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [dispatch, setDispatch] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const router = useRouter()
  const supabase = useMemo(() => createClient(), [])
  const { user, driver, trip, summary, loading: contextLoading, refresh } = useActiveTrip()
  // Sin viaje activo: los comprobantes del viaje recién cerrado se cargan eligiéndolo (últimos 7 días)
  const [pickedId, setPickedId] = useState<string | null>(null)
  const [since] = useState(() => Date.now() - 7 * 86400_000)
  const recentTrips = useMemo(() => summary.recent.filter(r => !r.scheduled_departure || new Date(r.scheduled_departure).getTime() >= since), [summary.recent, since])

  useEffect(() => {
    if (contextLoading) return
    if (!user) { router.push('/app'); return }
    const source = trip ?? recentTrips.find(r => r.id === pickedId)
    if (!source) { setDispatch(null); setLoading(false); return }
    const current = { id: source.id, dispatch_number: source.dispatch_number, vehicle_plate: source.vehicle_plate, status: source.status }
    setDispatch(current)
    void fetchExpenses(current.id)
  }, [contextLoading, router, trip, user, pickedId, recentTrips])

  const fetchExpenses = async (dispatchId: string) => {
    setLoading(true)
    try {
      const { data: expData, error } = await supabase.from('dispatch_expenses')
        .select('id, expense_type, amount, approved_amount, receipt_url, status, review_comment, paid_by')
        .eq('dispatch_id', dispatchId).order('created_at', { ascending: false })
      if (error) throw error
      setGastos((expData || []).filter(e => e.paid_by !== 'EMPRESA' && e.paid_by !== 'CAJA').map(e => ({ tipo: e.expense_type, monto: String(e.amount),
        photo: e.receipt_url || null, status: e.status || 'PENDIENTE', id: e.id, comment: e.review_comment, approved: e.approved_amount })))
    } catch (err: any) {
      toast.error('Error: ' + err.message)
    } finally {
      setLoading(false)
    }
  }

  const handlePhotoCapture = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) { setGastoFile(file); setGastoPhoto(URL.createObjectURL(file)) }
  }

  const handleAIExtraction = async () => {
    if (!gastoFile) return toast.error('Primero toma una foto del comprobante')
    setIsExtracting(true)
    const formData = new FormData()
    formData.append('file', gastoFile)
    try {
      const res = await fetch('/api/extract-invoice', { method: 'POST', body: formData })
      if (!res.ok) throw new Error((await res.json()).error)
      const data = await res.json()
      if (data.amount) setGastoForm(prev => ({ ...prev, monto: String(data.amount) }))
      toast.success('Monto leído del comprobante')
    } catch (error: any) {
      toast.error(error.message)
    } finally {
      setIsExtracting(false)
    }
  }

  const handleAddGasto = async () => {
    if (!gastoForm.monto || isNaN(Number(gastoForm.monto))) return toast.error('Ingresa un monto válido')
    if (!gastoPhoto) return toast.error('Debes subir la foto del comprobante')
    if (!dispatch) return toast.error('No hay despacho activo')

    setIsSubmitting(true)
    let receipt_url: string | null = null
    try {
      if (!user || !driver) throw new Error('Perfil de conductor no disponible')
      if (gastoFile) {
        const filePath = `${user.id}/${dispatch.id}/gastos/${crypto.randomUUID()}-${gastoFile.name}`
        const { error: upErr } = await supabase.storage.from('driver_evidence').upload(filePath, gastoFile, { contentType: gastoFile.type })
        if (upErr) throw upErr
        receipt_url = filePath
      }
      const position = await new Promise<GeolocationPosition | null>(resolve => navigator.geolocation
        ? navigator.geolocation.getCurrentPosition(resolve, () => resolve(null), { enableHighAccuracy: true, timeout: 8000 }) : resolve(null))
      const operationId = crypto.randomUUID()
      
      if (!navigator.onLine) {
        await db.expenses.add({
          dispatch_id: dispatch.id,
          driver_id: driver.id,
          expense_type: gastoForm.tipo,
          amount: Number(gastoForm.monto),
          gallons: gastoForm.galones ? Number(gastoForm.galones) : undefined,
          odometer: gastoForm.odometro ? Number(gastoForm.odometro) : undefined,
          receipt_blob: gastoFile || undefined,
          description: `Gasto - ${gastoForm.tipo}`,
          client_operation_id: operationId,
          synced: 0,
          created_at: new Date().toISOString()
        });
        toast.success('Gasto guardado sin conexión. Se sincronizará al recuperar el internet.');
        let photo_url = null;
        if (gastoFile) photo_url = URL.createObjectURL(gastoFile);
        setGastos([{ tipo: gastoForm.tipo, monto: gastoForm.monto, photo: photo_url, status: 'PENDIENTE' }, ...gastos]);
        
        setGastoForm({ tipo: 'PEAJE', monto: '', galones: '', odometro: '' });
        setGastoPhoto(null); setGastoFile(null);
        setIsSubmitting(false);
        return;
      }
      if (gastoForm.tipo === 'COMBUSTIBLE') {
        if (!gastoForm.galones || isNaN(Number(gastoForm.galones))) throw new Error('Ingresa los galones válidos')
        if (!gastoForm.odometro || isNaN(Number(gastoForm.odometro))) throw new Error('Ingresa el odómetro válido')
        
        const { error } = await supabase.rpc('register_fuel_expense', {
          p_dispatch_id: dispatch.id,
          p_driver_id: driver.id,
          p_amount: Number(gastoForm.monto),
          p_gallons: Number(gastoForm.galones),
          p_odometer: Number(gastoForm.odometro),
          p_receipt_url: receipt_url,
          p_description: `Gasto - ${gastoForm.tipo}`,
          p_client_operation_id: operationId
        })
        if (error) throw error
        
        await fetchExpenses(dispatch.id)
      } else {
        const { data: inserted, error } = await supabase.from('dispatch_expenses')
          .insert([{ dispatch_id: dispatch.id, driver_id: driver.id, expense_type: gastoForm.tipo,
            amount: Number(gastoForm.monto), description: `Gasto - ${gastoForm.tipo}`, receipt_url,
            status: 'PENDIENTE', created_by: user.id, latitude: position?.coords.latitude || null,
            longitude: position?.coords.longitude || null, client_operation_id: operationId }])
          .select().single()
        if (error) throw error
        setGastos([{ tipo: gastoForm.tipo, monto: gastoForm.monto, photo: receipt_url, status: 'PENDIENTE', id: inserted.id }, ...gastos])
      }
      
      setGastoForm({ tipo: 'PEAJE', monto: '', galones: '', odometro: '' })
      setGastoPhoto(null); setGastoFile(null)
      toast.success('Gasto registrado correctamente')
      await refresh()
    } catch (err: any) {
      if (receipt_url) {
        await supabase.storage.from('driver_evidence').remove([receipt_url])
      }
      toast.error('Error: ' + err.message)
    } finally {
      setIsSubmitting(false)
    }
  }

  const totalGastos = gastos.filter(g => g.status !== 'RECHAZADO').reduce((acc, g) => acc + Number(g.monto), 0)

  // Corrección de un gasto observado: nuevo importe y/o nueva foto; vuelve a la bandeja de aprobación
  const saveFix = async () => {
    if (!fixing || !user || !dispatch) return
    if (!fixing.monto || isNaN(Number(fixing.monto)) || Number(fixing.monto) <= 0) return toast.error('Ingresa un monto válido')
    setIsSubmitting(true)
    let path: string | null = null
    try {
      if (fixing.file) {
        path = `${user.id}/${dispatch.id}/gastos/${crypto.randomUUID()}-${fixing.file.name}`
        const { error: upErr } = await supabase.storage.from('driver_evidence').upload(path, fixing.file, { contentType: fixing.file.type })
        if (upErr) throw upErr
      }
      const { error } = await supabase.from('dispatch_expenses').update({ amount: Number(fixing.monto), ...(path ? { receipt_url: path } : {}) }).eq('id', fixing.id)
      if (error) throw error
      toast.success('Corrección enviada para aprobación')
      setFixing(null)
      await fetchExpenses(dispatch.id)
    } catch (err) {
      if (path) await supabase.storage.from('driver_evidence').remove([path])
      toast.error('Error: ' + (err instanceof Error ? err.message : String((err as { message?: string })?.message || err)))
    } finally { setIsSubmitting(false) }
  }

  const statusCls: Record<string, string> = {
    PENDIENTE: 'text-slate-600', OBSERVADO: 'text-amber-700', APROBADO: 'text-emerald-700', RECHAZADO: 'text-red-700',
  }

  const tipoConfig: Record<string, { icon: any; color: string }> = {
    PEAJE: { icon: Receipt, color: 'text-blue-600 bg-blue-50' },
    COMBUSTIBLE: { icon: Fuel, color: 'text-orange-600 bg-orange-50' },
    VIATICOS: { icon: Utensils, color: 'text-green-600 bg-green-50' },
    HOSPEDAJE: { icon: BedDouble, color: 'text-indigo-600 bg-indigo-50' },
    ESTACIONAMIENTO: { icon: ParkingCircle, color: 'text-sky-600 bg-sky-50' },
    LLANTAS_PARCHADO: { icon: Wrench, color: 'text-slate-700 bg-slate-100' },
    REPUESTOS: { icon: Wrench, color: 'text-slate-700 bg-slate-100' },
    OTROS: { icon: Package, color: 'text-purple-600 bg-purple-50' },
  }

  if (loading) return (
    <div className="flex-1 flex items-center justify-center h-full py-20">
      <div className="text-center">
        <Loader2 className="w-10 h-10 animate-spin text-[#002855] mx-auto mb-3" />
        <p className="text-sm text-slate-500 font-medium">Cargando liquidación...</p>
      </div>
    </div>
  )

  if (!dispatch) return (
    <div className="flex-1 flex items-center justify-center p-6 py-16">
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-8 max-w-xs w-full text-center">
        <div className="w-16 h-16 rounded-full bg-slate-100 flex items-center justify-center mx-auto mb-4">
          <DollarSign className="w-8 h-8 text-slate-400" />
        </div>
        <h2 className="text-lg font-black text-slate-800 mb-2">Sin Ruta Activa</h2>
        <p className="text-slate-500 text-sm mb-4">{recentTrips.length ? 'Elige el viaje del comprobante:' : 'No tienes despacho activo para registrar gastos.'}</p>
        {recentTrips.length > 0 && <div className="mb-4 space-y-2">{recentTrips.map(r => <button key={r.id} type="button" onClick={() => setPickedId(r.id)}
          className="min-h-11 w-full rounded-xl border border-slate-300 px-3 text-sm font-semibold text-[#002855]">{r.dispatch_number} · {r.vehicle_plate || '—'}{r.scheduled_departure ? ` · ${new Date(r.scheduled_departure).toLocaleDateString('es-PE')}` : ''}</button>)}</div>}
        <button onClick={() => router.push('/app/ruta')} className="w-full bg-[#002855] text-white py-3 rounded-xl font-bold">
          Ir a Mi Ruta
        </button>
      </div>
    </div>
  )

  return (
    <div className="min-h-full bg-slate-100 pb-6">
      {/* Page Header */}
      <div className="bg-white border-b border-slate-200 px-4 py-4 mb-4">
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-lg font-black text-[#002855]">Liquidación de Ruta</h1>
            <p className="text-xs text-slate-500 mt-0.5">{dispatch.dispatch_number} • {dispatch.vehicle_plate}</p>
          </div>
          {gastos.length > 0 && (
            <div className="bg-[#002855] text-white px-3 py-1.5 rounded-xl text-right">
              <p className="text-[9px] font-semibold uppercase tracking-wide opacity-75">Total</p>
              <p className="font-black text-sm">S/ {totalGastos.toFixed(2)}</p>
            </div>
          )}
        </div>
      </div>

      <div className="px-4 max-w-md mx-auto space-y-4">
        <AdvanceRequestCard dispatchId={dispatch.id} spent={totalGastos}
          canRequest={['PROGRAMADO', 'EN_CURSO', 'EN RUTA', 'ESPERANDO_AUTORIZACION', 'RETORNO'].includes(dispatch.status)} />

        {/* Tabs */}
        <div className="flex bg-white border border-slate-200 p-1 rounded-2xl shadow-sm gap-1">
          <button
            onClick={() => setActiveTab('gastos')}
            className={`flex-1 py-2.5 text-sm font-bold rounded-xl flex justify-center items-center gap-1.5 transition-all ${activeTab === 'gastos' ? 'bg-[#002855] text-white shadow-md' : 'text-slate-500 hover:bg-slate-50'}`}
          >
            <DollarSign className="w-4 h-4" /> Gastos
          </button>
          <button
            onClick={() => setActiveTab('documentos')}
            className={`flex-1 py-2.5 text-sm font-bold rounded-xl flex justify-center items-center gap-1.5 transition-all ${activeTab === 'documentos' ? 'bg-[#002855] text-white shadow-md' : 'text-slate-500 hover:bg-slate-50'}`}
          >
            <FileText className="w-4 h-4" /> Documentos
          </button>
        </div>

        {activeTab === 'gastos' ? (
          <div className="space-y-4">
            {/* Form Card */}
            <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-100 bg-slate-50">
                <h3 className="font-bold text-slate-800 text-sm">Registrar Nuevo Gasto</h3>
              </div>
              <div className="p-4 space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 uppercase tracking-wide mb-1.5">Tipo</label>
                    <select
                      className="w-full px-3 py-3 rounded-xl border-2 border-slate-200 focus:border-[#002855] outline-none text-slate-900 text-sm bg-slate-50 transition-colors"
                      value={gastoForm.tipo}
                      onChange={(e) => setGastoForm({ ...gastoForm, tipo: e.target.value })}
                    >
                      <option value="PEAJE">Peaje</option>
                      <option value="COMBUSTIBLE">Combustible</option>
                      <option value="VIATICOS">Viáticos / alimentación</option>
                      <option value="HOSPEDAJE">Hospedaje</option>
                      <option value="ESTACIONAMIENTO">Estacionamiento / balanza</option>
                      <option value="LLANTAS_PARCHADO">Parchado / llantas</option>
                      <option value="REPUESTOS">Repuestos / reparación rápida</option>
                      <option value="OTROS">Otros</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 uppercase tracking-wide mb-1.5">Monto (S/)</label>
                    <input
                      type="number"
                      placeholder="0.00"
                      className="w-full px-3 py-3 rounded-xl border-2 border-slate-200 focus:border-[#002855] outline-none text-slate-900 text-sm bg-slate-50 transition-colors font-bold"
                      value={gastoForm.monto}
                      onChange={(e) => setGastoForm({ ...gastoForm, monto: e.target.value })}
                    />
                  </div>
                </div>

                {gastoForm.tipo === 'COMBUSTIBLE' && (
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[10px] font-bold text-slate-500 uppercase tracking-wide mb-1.5">Galones</label>
                      <input
                        type="number"
                        step="0.01"
                        placeholder="0.00"
                        className="w-full px-3 py-3 rounded-xl border-2 border-slate-200 focus:border-[#002855] outline-none text-slate-900 text-sm bg-slate-50 transition-colors font-bold"
                        value={gastoForm.galones || ''}
                        onChange={(e) => setGastoForm({ ...gastoForm, galones: e.target.value })}
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-slate-500 uppercase tracking-wide mb-1.5">Odómetro</label>
                      <input
                        type="number"
                        placeholder="0"
                        className="w-full px-3 py-3 rounded-xl border-2 border-slate-200 focus:border-[#002855] outline-none text-slate-900 text-sm bg-slate-50 transition-colors font-bold"
                        value={gastoForm.odometro || ''}
                        onChange={(e) => setGastoForm({ ...gastoForm, odometro: e.target.value })}
                      />
                    </div>
                  </div>
                )}

                {/* Photo area */}
                {gastoPhoto ? (
                  <div className="space-y-2">
                    <div className="relative rounded-xl overflow-hidden border-2 border-slate-200 h-28">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={gastoPhoto} alt="Comprobante" className="w-full h-full object-cover" />
                      <button
                        onClick={() => { setGastoPhoto(null); setGastoFile(null) }}
                        className="absolute top-2 right-2 bg-black/60 text-white rounded-full text-xs px-3 py-1 font-bold"
                      >Quitar</button>
                    </div>
                    <button
                      type="button"
                      onClick={handleAIExtraction}
                      disabled={isExtracting}
                      className="w-full bg-violet-600 text-white py-2.5 rounded-xl text-sm font-bold flex justify-center items-center gap-2 hover:bg-violet-700 transition-all"
                    >
                      {isExtracting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wand2 className="w-4 h-4" />}
                      {isExtracting ? 'Leyendo comprobante…' : 'Leer comprobante'}
                    </button>
                  </div>
                ) : (
                  <label className="border-2 border-dashed border-slate-300 bg-slate-50 rounded-xl h-24 flex flex-col items-center justify-center cursor-pointer hover:bg-slate-100 hover:border-[#002855] transition-all group">
                    <Camera className="w-6 h-6 text-slate-400 group-hover:text-[#002855] mb-1 transition-colors" />
                    <span className="text-xs font-bold text-slate-500 group-hover:text-[#002855]">Foto del Comprobante</span>
                    <input type="file" accept="image/*" capture="environment" className="hidden" onChange={handlePhotoCapture} />
                  </label>
                )}

                <button
                  onClick={handleAddGasto}
                  disabled={isSubmitting}
                  className="w-full bg-[#002855] text-white py-3.5 rounded-xl font-bold text-sm shadow-md hover:bg-[#001f44] active:scale-95 flex justify-center items-center gap-2 transition-all"
                >
                  {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <DollarSign className="w-4 h-4" />}
                  {isSubmitting ? 'Guardando...' : 'Agregar Gasto'}
                </button>
              </div>
            </div>

            {/* Gastos list */}
            {gastos.length > 0 && (
              <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-100 flex justify-between items-center">
                  <h3 className="font-bold text-slate-800 text-sm">Gastos Registrados</h3>
                  <span className="font-black text-[#002855] text-sm">S/ {totalGastos.toFixed(2)}</span>
                </div>
                <div className="divide-y divide-slate-100">
                  {gastos.map((g, i) => {
                    const Icon = tipoConfig[g.tipo]?.icon || Package
                    const colorCls = tipoConfig[g.tipo]?.color || 'text-slate-500 bg-slate-100'
                    return (
                      <div key={g.id || i} className="px-4 py-3">
                        <div className="flex items-center gap-3">
                          <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${colorCls}`}>
                            <Icon className="w-4 h-4" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="text-xs font-bold text-slate-700 capitalize">{g.tipo.replace('_', ' ').toLowerCase()}</p>
                            {g.comment && ['OBSERVADO', 'RECHAZADO'].includes(g.status) && <p className="text-[11px] text-slate-500 mt-0.5">“{g.comment}”</p>}
                          </div>
                          <div className="text-right">
                            <span className="block font-black text-[#002855] text-sm">S/ {Number(g.monto).toFixed(2)}</span>
                            <span className={`text-[10px] font-bold ${statusCls[g.status] || 'text-slate-600'}`}>{g.status}</span>
                            {g.status === 'APROBADO' && g.approved != null && Number(g.approved) !== Number(g.monto) && <span className="block text-[10px] text-emerald-700">aprob. S/ {Number(g.approved).toFixed(2)}</span>}
                          </div>
                        </div>
                        {g.status === 'OBSERVADO' && g.id && (fixing?.id === g.id ? (
                          <div className="mt-2 bg-amber-50 border border-amber-200 rounded-xl p-3 space-y-2">
                            <input type="number" step="0.01" value={fixing.monto} onChange={e => setFixing({ ...fixing, monto: e.target.value })}
                              className="w-full px-3 py-2 rounded-lg border-2 border-amber-200 font-bold text-sm" />
                            <label className="flex items-center gap-2 text-xs font-bold text-amber-800 cursor-pointer">
                              <Camera className="w-4 h-4" />{fixing.file ? fixing.file.name : 'Nueva foto del comprobante (opcional)'}
                              <input type="file" accept="image/*" capture="environment" className="hidden" onChange={e => setFixing({ ...fixing, file: e.target.files?.[0] || null })} />
                            </label>
                            <div className="flex gap-2">
                              <button onClick={() => setFixing(null)} className="flex-1 py-2 rounded-lg text-xs font-bold text-slate-600 bg-white border">Cancelar</button>
                              <button disabled={isSubmitting} onClick={saveFix} className="flex-1 py-2 rounded-lg text-xs font-bold text-white bg-[#002855] disabled:opacity-50">Enviar corrección</button>
                            </div>
                          </div>
                        ) : (
                          <button onClick={() => setFixing({ id: g.id!, monto: g.monto, file: null })} className="mt-2 w-full py-2 rounded-lg text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 flex items-center justify-center gap-1">
                            <Pencil className="w-3 h-3" />Corregir gasto observado
                          </button>
                        ))}
                      </div>
                    )
                  })}
                </div>
              </div>
            )}

            <Link href="/app/liquidacion" className="w-full bg-gradient-to-r from-green-500 to-green-600 text-white py-4 rounded-2xl font-black text-base shadow-lg hover:from-green-600 hover:to-green-700 active:scale-95 flex justify-center items-center gap-2 transition-all">
              <CheckCircle2 className="w-5 h-5" />
              Cerrar ruta y liquidar
            </Link>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="bg-amber-50 border border-amber-200 px-4 py-3 rounded-2xl flex items-start gap-3">
              <FileText className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <h4 className="font-bold text-amber-800 text-sm">Guías de Remisión</h4>
                <p className="text-xs text-amber-700 mt-0.5">Las guías selladas se suben al cerrar la ruta, junto con el odómetro de llegada.</p>
              </div>
            </div>
            <Link href="/app/liquidacion" className="bg-[#002855] text-white px-6 py-3 rounded-xl font-bold text-sm flex items-center justify-center gap-2">
              <Camera className="w-4 h-4" /> Ir al cierre de ruta
            </Link>
          </div>
        )}
      </div>
    </div>
  )
}
