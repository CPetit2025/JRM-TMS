import { createClient } from '@/lib/supabase/client'

export type EligibilityStatus = 'APTO' | 'APTO_CON_OBSERVACION' | 'BLOQUEADO'

export interface EligibilityResult {
  eligible: boolean
  status: EligibilityStatus
  blocking_reasons: string[]
  observation_reasons: string[]
  checks: Record<string, boolean>
}

export interface DispatchEligibilityResult {
  eligible: boolean
  status: EligibilityStatus
  vehicle: EligibilityResult
  driver: EligibilityResult
  blocking_reasons: string[]
  observation_reasons: string[]
}

export async function checkVehicleEligibility(
  vehiclePlate: string,
  requiredCapacity?: number
): Promise<EligibilityResult> {
  const supabase = createClient()
  const { data, error } = await supabase.rpc('check_vehicle_eligibility', {
    p_vehicle_plate: vehiclePlate,
    p_required_capacity: requiredCapacity ?? null,
  })
  if (error) throw new Error(error.message)
  return data as EligibilityResult
}

export async function checkDriverEligibility(
  driverId: string
): Promise<EligibilityResult> {
  const supabase = createClient()
  const { data, error } = await supabase.rpc('check_driver_eligibility', {
    p_driver_id: driverId,
  })
  if (error) throw new Error(error.message)
  return data as EligibilityResult
}

export async function checkDispatchEligibility(
  vehiclePlate: string,
  driverId: string,
  requiredCapacity?: number
): Promise<DispatchEligibilityResult> {
  const supabase = createClient()
  const { data, error } = await supabase.rpc('check_dispatch_eligibility', {
    p_vehicle_plate: vehiclePlate,
    p_driver_id: driverId,
    p_required_capacity: requiredCapacity ?? null,
  })
  if (error) throw new Error(error.message)
  return data as DispatchEligibilityResult
}

// Liberación operativa (release_unit_for_operation): cancela OT sin iniciar y cierra fallas que bloquean la unidad.
// Devuelve true si se liberó; avisa los motivos que aún impiden programarla.
export async function releaseUnitForOperation(plate: string): Promise<boolean> {
  const { toast } = await import('sonner')
  const reason = prompt(`Motivo para liberar ${plate} para operar.\nSe cancelan las OT sin iniciar y se cierran las fallas que la bloquean; las OT ya iniciadas se cierran en el Gestor de OT.`)
  if (!reason?.trim()) return false
  const { data, error } = await createClient().rpc('release_unit_for_operation', { p_plate: plate, p_reason: reason.trim() })
  if (error || !data?.success) {
    toast.error(error?.message || data?.error || 'No se pudo liberar la unidad')
    return false
  }
  if (data.eligibility?.status === 'NO_APTO') toast.warning(data.message, { duration: 10000 })
  else toast.success(data.message)
  return true
}
