'use client'

import Link from 'next/link'
import { Cut } from '@/components/ui/cut'
import { ArrowUpRight } from 'lucide-react'
import { DataTable } from '@/components/ui/data-table'
import { fmtDateTime, fmtDec1, fmtTn } from '@/lib/apt/format'
import { operationalDecision, operationalReadinessState, operationalOt, operationalTraceHref, type OperationalReadiness, type OperationalSourceRow } from '@/lib/apt/operations'

export function OperationsTable({ rows, fresh, cutoff, alertDays, readiness = [], canEdit = false, onEdit, rebuiltAt = null }: { rows: OperationalSourceRow[]; fresh: boolean; cutoff: string | null; alertDays: number | null; readiness?: OperationalReadiness[]; canEdit?: boolean; onEdit?: (row: OperationalSourceRow) => void; rebuiltAt?: string | null }) {
  return <div className="overflow-x-auto"><DataTable dense className="whitespace-nowrap min-w-[1100px] w-full text-xs">
    <caption className="sr-only">Control del saldo por lote y almacén. Las acciones son de revisión; no acreditan autorización para despachar.</caption>
    <thead><tr>{['OT', 'Lote', 'Cliente', 'Ubicación', 'Saldo TN', 'Antigüedad', 'Revisión necesaria', 'Motivo de la revisión', 'Disponibilidad', 'Última evaluación', 'Causa', 'Responsable', 'Próxima acción', 'Detalle'].map(label => <th key={label} scope="col" title={label === 'Antigüedad' ? 'Ponderada por TN' : undefined} className={label === 'Detalle' ? 'sticky right-0 bg-white' : undefined}>{label}</th>)}</tr></thead>
    <tbody>{rows.map(row => {
      const decision = operationalDecision(row, fresh, alertDays)
      const registered = readiness.find(item => item.almacen === row.almacen && item.lote === row.lote && item.producto === '*')
      const availability = operationalReadinessState(registered, rebuiltAt)
      const ot = operationalOt(row.lote)
      const style = decision.tone === 'red' ? 'bg-red-50 text-red-700' : decision.tone === 'amber' ? 'bg-amber-50 text-amber-800' : 'bg-slate-100 text-slate-700'
      return <tr key={`${row.almacen}|${row.lote}`} className="group">
        <td><span className="font-bold text-[#1F1D1B]">{ot || 'No identificada'}</span></td>
        <td>{row.lote}</td>
        <td className="max-w-48"><span className="block truncate" title={row.cliente || ''}>{row.cliente || 'Sin cliente identificado'}</span></td>
        <td className="font-semibold">{row.almacen === 'ST' ? 'ST VENTAS' : row.almacen}</td>
        <td className="text-right font-bold tabular-nums">{fmtTn(row.stock_tn)}</td>
        <td className="tabular-nums whitespace-nowrap">{row.age_days === null ? 'No evaluable' : `${fmtDec1(row.age_days)} d`}</td>
        <td><span className={`inline-flex rounded-full px-2 py-1 text-[10px] font-bold ${style}`}>{decision.label}</span></td>
        <td className="text-slate-600"><Cut max="max-w-56">{decision.reason}</Cut></td>
        <td><span className={availability.status === 'BLOQUEADO' ? 'font-bold text-red-700' : 'text-slate-600'}>{availability.status === 'DISPONIBLE' ? 'Disponible según revisión' : availability.status === 'BLOQUEADO' ? 'Bloqueado' : 'No evaluada'}</span></td>
        <td className={availability.needsReview ? 'font-semibold text-amber-700' : 'text-slate-600'} title={availability.needsReview ? 'Revisión anterior al recálculo. Requiere confirmar nuevamente.' : 'Evaluación manual'}>{registered ? fmtDateTime(registered.updated_at) : '—'}{availability.needsReview && ' · reconfirmar'}</td>
        <td><Cut max="max-w-48">{registered?.reason || '—'}</Cut></td>
        <td><Cut max="max-w-40">{registered?.responsible_name || 'Sin asignar'}</Cut></td>
        <td className="text-slate-600"><Cut max="max-w-60">{availability.needsReview ? 'Actualizar la revisión operativa con el saldo recalculado.' : registered?.next_action || decision.nextAction}</Cut></td>
        <td className="sticky right-0 bg-white group-hover:bg-slate-50"><div className="flex items-center gap-1.5"><Link href={operationalTraceHref(row.lote, cutoff)} className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-slate-200 px-2 font-semibold text-[#1F1D1B] hover:bg-slate-50" aria-label={`Ver trazabilidad de ${row.lote}`}><ArrowUpRight className="h-4 w-4" />Trazabilidad</Link>{canEdit && row.stock_tn > 0 && onEdit && <button onClick={() => onEdit(row)} className="min-h-8 rounded-lg bg-[#1F1D1B] px-2 font-semibold text-white">Registrar revisión</button>}</div></td>
      </tr>
    })}{!rows.length && <tr><td colSpan={14} className="py-12 text-center text-slate-500">No hay saldo con estos filtros.</td></tr>}</tbody>
  </DataTable></div>
}
