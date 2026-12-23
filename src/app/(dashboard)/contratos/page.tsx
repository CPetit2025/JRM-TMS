"use client"
import { usePagination } from '@/lib/use-pagination'
import { TablePagination } from '@/components/ui/table-pagination'
import { allPages } from '@/lib/analytics/model'
import { PageHeader } from '@/components/ui/page-header'
import { DataTable } from '@/components/ui/data-table'

import { operatingFromBalance } from '@/lib/transport-budget'
import { useState, useEffect, useRef } from 'react'
import { Plus, Search, Layers, FileWarning, Briefcase, CheckCircle2, Upload, Download, Edit2, Filter, MapPin, UserCog, ChevronRight, AlertTriangle, ShieldCheck, Database, History, Settings2 } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { toast } from 'sonner'
import { Modal } from '@/components/ui/modal'
import { SearchableSelect } from '@/components/ui/SearchableSelect'
import * as XLSX from 'xlsx'
import { useRouter } from 'next/navigation'
import { usePermissions } from '@/hooks/usePermissions'
import { MAX_TONS, checkVolume, kgHint, tonsToKg } from '@/lib/contract-weight'
import { ContractQuickView } from '@/components/contratos/ContractQuickView'
import { ClaimContractsModal } from '@/components/contratos/ClaimContractsModal'
import { clientDocLabel } from '@/lib/countries'
import { InlineClientCreator } from '@/components/contratos/InlineClientCreator'
import { ErpContratoCeldas, ErpConfigModal, ErpCorreccionesModal, ErpCorteAviso, ErpSinAltaModal, useErpContratos, type ErpSinAltaFila } from '@/components/erp/ErpContratos'
import { Cut } from '@/components/ui/cut'

// Documento del ERP para prellenar el alta (misma numeración que el TMS)
type ErpDoc = { en_erp: boolean; documento?: string; tipo?: string | null; tipo_erp?: string | null; cliente?: string | null; ruc?: string | null
  ruc_valido?: boolean; client_id?: string | null; client_name?: string | null; ya_en_tms?: boolean; madre_id?: string | null }

interface Contract {
  id: string
  code: string
  type: 'CONTRATO' | 'SUBCONTRATO' | 'ERROR' | 'GARANTIA' | 'OT_INDEPENDIENTE'
  client_id: string
  parent_contract_id?: string | null
  status: string
  created_at: string
  total_weight_kg?: number
  total_volume_m3?: number
  destination_department?: string
  destination_province?: string
  destination_district?: string
  destination_address?: string
  clients?: {
    id: string
    business_name: string
  }
  subcontracts_count?: number
  errors_count?: number
  requests_count?: number
  budget?: {
    allocated_usd: number
    allocated_pen: number
    own_allocated_pen: number
    balance_pen: number
    family_reserved_pen?: number | null
    family_consumed_pen?: number | null
  }
}

export default function ContratosPage() {
  const router = useRouter()
  const [quickView, setQuickView] = useState<Contract | null>(null)
  const supabase = createClient()
  const { role, hasAccess } = usePermissions()
  const [contracts, setContracts] = useState<Contract[]>([])
  const [contractAdmins, setContractAdmins] = useState<Array<{ id: string, name: string }>>([])
  const [profileNames, setProfileNames] = useState<Record<string, string>>({})
  const [assignments, setAssignments] = useState<Array<{ id: string, contract_id: string, user_id: string, role: string, active: boolean, assigned_at: string, ended_at: string | null, assigned_by: string | null }>>([])
  const [assignmentTarget, setAssignmentTarget] = useState<Contract | null>(null)
  const [selectedAdminId, setSelectedAdminId] = useState('')
  const [assignmentReason, setAssignmentReason] = useState('')
  const [isAssigning, setIsAssigning] = useState(false)
  const [clients, setClients] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  // Alta de OT: registro del cliente dentro del mismo modal
  const [addingClient, setAddingClient] = useState(false)
  
  // Bulk upload
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [isUploading, setIsUploading] = useState(false)
  const [editingContract, setEditingContract] = useState<Contract | null>(null)
  const [isEditModalOpen, setIsEditModalOpen] = useState(false)
  // Edición guardada a medias (la partida falló): se informa en el modal y se reintenta solo ese paso
  const [editPartial, setEditPartial] = useState('')
  const [editFormData, setEditFormData] = useState({
    client_id: '',
    budget_pen: '',
    total_weight_kg: '',
    total_volume_m3: '',
    destination_department: '',
    destination_province: '',
    destination_district: '',
    destination_address: ''
  })

  const [newContract, setNewContract] = useState({
    correlative: '',
    type: 'CONTRATO',
    client_id: '',
    parent_contract_id: '',
    budget_pen: '',
    total_weight_kg: '',
    total_volume_m3: '',
    destination_department: '',
    destination_province: '',
    destination_district: '',
    destination_address: ''
  })


  const [searchTerm, setSearchTerm] = useState('')
  const [showFilters, setShowFilters] = useState(false)
  const [filterStatus, setFilterStatus] = useState('TODOS')
  const [filterType, setFilterType] = useState('TODOS')
  // Verificación con el ERP (Actualizable + Stock): diferencias, OT activa por último despacho, alta asistida y correcciones
  const [filterErp, setFilterErp] = useState('TODOS')
  const [filterBudget, setFilterBudget] = useState<'TODOS' | 'SIN_PARTIDA'>('TODOS')
  const erp = useErpContratos(contracts.map(c => c.code))
  const [sinAltaOpen, setSinAltaOpen] = useState(false)
  const [correccionesOpen, setCorreccionesOpen] = useState(false)
  const [erpConfigOpen, setErpConfigOpen] = useState(false)
  const canSyncErp = role === 'admin' || role === 'jefe de distribución' || hasAccess('apt-carga')

  const filteredContracts = contracts.filter(c => {
    const matchesSearch = searchTerm === '' || 
      c.code.toLowerCase().includes(searchTerm.toLowerCase()) ||
      (c.clients?.business_name || '').toLowerCase().includes(searchTerm.toLowerCase());
      
    const matchesStatus = filterStatus === 'TODOS' || c.status === filterStatus;
    const matchesType = filterType === 'TODOS' || c.type === filterType;
    const info = erp.filas[c.code]
    const matchesErp = filterErp === 'TODOS' || (!!info && (
      filterErp === 'DIFERENCIAS' ? info.diferencias.length > 0
        : filterErp === 'ACTIVAS' ? info.activa === true
        : filterErp === 'INACTIVAS' ? info.activa === false
        : filterErp === 'NO_EN_ERP' ? info.diferencias.includes('NO_EN_ERP')
        : filterErp === 'CLIENTE' ? info.diferencias.includes('CLIENTE_DISTINTO') || info.diferencias.includes('RUC_INVALIDO')
        : filterErp === 'SIN_ALTA' ? info.diferencias.includes('HIJOS_SIN_ALTA') : true));

    const matchesBudget = filterBudget === 'TODOS' || (c.status === 'ACTIVO' && !(Number(c.budget?.allocated_pen || 0) > 0));
    return matchesSearch && matchesStatus && matchesType && matchesErp && matchesBudget;
  });
  // OT activas sin partida de transporte (p. ej. creadas desde Solicitudes): las completa Contratos antes de programar con costo
  const withoutBudget = contracts.filter(c => c.status === 'ACTIVO' && !(Number(c.budget?.allocated_pen || 0) > 0)).length

  // Enlace desde el aviso «cliente corregido» (/contratos?ot=…): se aplica una vez, al cargar la lista
  const otFromLink = useRef(false)

  // Alta asistida: el código escrito (o elegido en «sin alta») se busca en el ERP para prellenar tipo, madre y cliente
  const [erpDocState, setErpDoc] = useState<{ code: string; doc: ErpDoc } | null>(null)
  const [erpClientBusy, setErpClientBusy] = useState(false)

  useEffect(() => {
    fetchContracts()
    fetchClients()
  }, [])

  useEffect(() => {
    if (role === 'admin') void fetchAssignmentData()
  }, [role])

  // Administrador de Contratos: elige sus OT como Responsable de OT; sin ninguna asignada se le pide al entrar.
  const isContractAdmin = role === 'administrador de contratos'
  const [claimOpen, setClaimOpen] = useState(false)
  const [claimFirstTime, setClaimFirstTime] = useState(false)
  useEffect(() => {
    if (!isContractAdmin) return
    void (async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return
      const { count } = await supabase.from('contract_user_assignments').select('id', { count: 'exact', head: true })
        .eq('user_id', user.id).eq('role', 'ADMIN_CONTRATO').eq('active', true)
      if ((count ?? 0) === 0) { setClaimFirstTime(true); setClaimOpen(true) }
    })()
  }, [isContractAdmin])

  const fetchAssignmentData = async () => {
    const [profilesResult, assignmentsResult] = await Promise.all([
      supabase.from('profiles').select('id, first_name, last_name, is_active, roles(name, permissions)'),
      supabase.from('contract_user_assignments').select('id, contract_id, user_id, role, active, assigned_at, ended_at, assigned_by').order('assigned_at', { ascending: false }),
    ])
    if (profilesResult.error || assignmentsResult.error) {
      toast.error('No se pudieron cargar los responsables de OT')
      return
    }
    setProfileNames(Object.fromEntries((profilesResult.data || []).map(profile => [
      profile.id, `${profile.first_name || ''} ${profile.last_name || ''}`.trim() || profile.id,
    ])))
    setContractAdmins((profilesResult.data || []).filter(profile => {
      const linkedRole = Array.isArray(profile.roles) ? profile.roles[0] : profile.roles
      return profile.is_active && (linkedRole?.name === 'Administrador de Contratos' ||
        (Array.isArray(linkedRole?.permissions) && linkedRole.permissions.includes('cartera-propia')))
    }).map(profile => ({ id: profile.id, name: `${profile.first_name || ''} ${profile.last_name || ''}`.trim() })))
    setAssignments(assignmentsResult.data || [])
  }

  const openAssignment = (contract: Contract) => {
    const current = assignments.find(item => item.contract_id === contract.id && item.role === 'ADMIN_CONTRATO' && item.active)
    setAssignmentTarget(contract)
    setSelectedAdminId(current?.user_id || '')
    setAssignmentReason('')
  }

  const saveAssignment = async () => {
    if (!assignmentTarget || role !== 'admin') return
    setIsAssigning(true)
    try {
      const { error } = await supabase.rpc('reassign_contract_administrator', {
        p_contract_id: assignmentTarget.id,
        p_user_id: selectedAdminId || null,
        p_reason: assignmentReason.trim() || null,
      })
      if (error) throw error
      await fetchAssignmentData()
      setAssignmentTarget(null)
      toast.success('Responsable actualizado; el historial se conservó')
    } catch (error: any) {
      toast.error('No se pudo reasignar la OT: ' + error.message)
    } finally {
      setIsAssigning(false)
    }
  }

  const fetchClients = async () => {
    try {
      // Por páginas: la API entrega como máximo 1.000 filas por consulta
      setClients(await allPages<{ id: string; business_name: string; tax_id: string | null; country_code: string | null; country_name: string | null }>((o, n) => supabase.from('clients').select('id, business_name, tax_id, country_code, country_name')
        .eq('is_active', true).order('business_name').order('id').range(o, o + n - 1), 1000))
    } catch (e) {
      console.error('Error fetching clients', e)
    }
  }

  const fetchContracts = async () => {
    setLoading(true)
    try {
      // Lista en una sola pasada en la base (la vista por fila excede el tiempo con miles de OT); si la función aún no
      // existe se usa la vista
      const rpc = await supabase.rpc('contracts_dashboard_list')
      const out = rpc.data as { success?: boolean; error?: string; filas?: Record<string, unknown>[] } | null
      let data: Record<string, unknown>[] | null
      if (!rpc.error && out?.success) data = out.filas ?? []
      else if (rpc.error && !['PGRST202', '42883'].includes(rpc.error.code)) throw rpc.error
      else if (!rpc.error) throw new Error(out?.error || 'No se pudo cargar la lista')
      else {
        data = await allPages<Record<string, unknown>>((o, n) => supabase
          .from('vw_contracts_dashboard')
          .select('*')
          .is('parent_contract_id', null)
          .order('created_at', { ascending: false }).order('id')
          .range(o, o + n - 1), 1000)
      }

      const formatted = (data || []).map((c: any) => ({
        ...c,
        clients: c.client_id ? { id: c.client_id, business_name: c.client_name } : undefined,
        budget: {
          allocated_usd: c.allocated_usd,
          allocated_pen: c.allocated_pen,
          own_allocated_pen: c.own_allocated_pen,
          balance_pen: c.balance_pen,
          family_reserved_pen: c.family_reserved_pen ?? c.reserved_pen,
          family_consumed_pen: c.family_consumed_pen ?? c.consumed_pen
        }
      }))

      setContracts(formatted)
      if (!otFromLink.current) {
        otFromLink.current = true
        const ot = new URLSearchParams(window.location.search).get('ot')
        if (ot) setSearchTerm(ot)
      }
    } catch (error: any) {
      toast.error('Error al cargar contratos: ' + error.message)
    } finally {
      setLoading(false)
    }
  }

  const handleCreateContract = async (e: React.FormEvent) => {
    e.preventDefault()
    setIsSubmitting(true)

    try {
      let finalCode = newContract.correlative.trim()
      const isChild = newContract.type === 'SUBCONTRATO' || newContract.type === 'ERROR' || newContract.type === 'GARANTIA'
      if (!isChild && !newContract.client_id) throw new Error('Seleccione el cliente de la OT (por RUC o razón social)')
      
      // Si es Subcontrato, Error o Garantía, prefijamos con el código del contrato madre
      if (isChild) {
        if (!newContract.parent_contract_id) {
          throw new Error('Debe seleccionar un Contrato Madre')
        }
        const parentContract = contracts.find(c => c.id === newContract.parent_contract_id)
        if (parentContract) {
          finalCode = `${parentContract.code}-${finalCode}`
        }
      }

      const payload = {
          code: finalCode,
          type: newContract.type,
          parent_contract_id: newContract.parent_contract_id || null,
          // Subcontratos y errores heredan el cliente de su OT madre en la base
          client_id: isChild ? null : newContract.client_id || null,
          status: 'ACTIVO',
          total_weight_kg: tonsToKg(newContract.total_weight_kg),
          total_volume_m3: checkVolume(newContract.total_volume_m3),
          destination_department: newContract.destination_department,
          destination_province: newContract.destination_province,
          destination_district: newContract.destination_district,
          destination_address: newContract.destination_address
      }
      // Alta en el servidor: permisos, sede, jerarquía, duplicados y partida en una sola operación
      const { data, error } = await supabase.rpc('create_contract', {
        p_payload: payload,
        p_budget_pen: newContract.type === 'GARANTIA' ? 0 : Number(newContract.budget_pen) || 0,
      })
      if (error) throw new Error(error.message)
      const result = data as { success?: boolean; error?: string; error_generado?: { code: string } | null } | null
      if (!result?.success) throw new Error(result?.error || 'No se pudo registrar el contrato')

      toast.success(result.error_generado ? `Garantía registrada con su Error de contrato ${result.error_generado.code}` : 'Contrato creado exitosamente')
      erp.reload()
      setIsModalOpen(false)
      setNewContract({ correlative: '', type: 'CONTRATO', client_id: '', parent_contract_id: '', budget_pen: '', total_weight_kg: '', total_volume_m3: '', destination_department: '', destination_province: '', destination_district: '', destination_address: '' })
      fetchContracts()
    } catch (error: any) {
      toast.error('No se pudo registrar el contrato: ' + (error?.message || 'error desconocido'))
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleEditClick = (contract: Contract) => {
    window.dispatchEvent(new CustomEvent('jrm:context', { detail: { contractId: contract.id } }))
    setEditingContract(contract)
    setEditPartial('')
    setEditFormData({
      client_id: contract.client_id || '',
      budget_pen: contract.budget?.own_allocated_pen?.toString() || '',
      total_weight_kg: contract.total_weight_kg ? (Number(contract.total_weight_kg) / 1000).toString() : '',
      total_volume_m3: contract.total_volume_m3?.toString() || '',
      destination_department: contract.destination_department || '',
      destination_province: contract.destination_province || '',
      destination_district: contract.destination_district || '',
      destination_address: contract.destination_address || ''
    })
    setIsEditModalOpen(true)
  }

  const handleUpdateContract = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!editingContract) return
    setIsSubmitting(true)

    try {
      // 0. Cliente: obligatorio. Completar uno que faltaba lo hace quien edita la OT; cambiar uno ya asignado, solo el
      //    Administrador (lo valida set_contract_client, que lo aplica a toda la familia y a sus solicitudes).
      if (!editFormData.client_id) throw new Error('Seleccione el cliente de la OT')
      // Todo se valida antes de guardar: así no queda una edición a medias por un dato inválido
      const rawBudget = editFormData.budget_pen.trim()
      const newBudget = rawBudget === '' ? null : Number(rawBudget)
      if (newBudget != null && (!Number.isFinite(newBudget) || newBudget < 0)) throw new Error('La partida debe ser un monto válido (cero o mayor)')
      if (editFormData.client_id !== (editingContract.client_id || '')) {
        const { error: clientError } = await supabase.rpc('set_contract_client', {
          p_contract_id: editingContract.id,
          p_client_id: editFormData.client_id,
        })
        if (clientError) throw new Error(clientError.message)
      }

      // 1. Datos de la OT. Si la RLS no permite editarla (p. ej. OT fuera de la cartera) no se actualiza ninguna fila:
      //    se informa en lugar de mostrar un "actualizado" falso.
      const { data: updated, error: contractError } = await supabase
        .from('contracts')
        .update({
          total_weight_kg: tonsToKg(editFormData.total_weight_kg),
          total_volume_m3: checkVolume(editFormData.total_volume_m3),
          destination_department: editFormData.destination_department,
          destination_province: editFormData.destination_province,
          destination_district: editFormData.destination_district,
          destination_address: editFormData.destination_address
        })
        .eq('id', editingContract.id)
        .select('id')

      if (contractError) throw contractError
      if (!updated?.length) throw new Error('No tiene permiso para editar esta OT o ya no existe')

      // 2. Partida de transporte: en el servidor (permisos, cartera, sede, OT raíz) y se crea si la OT no la tenía.
      //    Antes se hacía un UPDATE directo que, sin fila de partida, no guardaba nada y aun así mostraba "actualizado".
      if (newBudget != null) {
        const current = editingContract.budget?.own_allocated_pen
        if (current == null || Number(current) !== newBudget) {
          const { error: budgetError } = await supabase.rpc('set_contract_transport_budget', {
            p_contract_id: editingContract.id,
            p_amount: newBudget,
            p_reason: 'Edición de OT en Contratos',
          })
          if (budgetError) {
            // Cliente y datos ya quedaron guardados: el modal sigue abierto y «Guardar» reintenta solo la partida
            setEditingContract(prev => (prev ? { ...prev, client_id: editFormData.client_id } : prev))
            setEditPartial('Los datos de la OT y el cliente se guardaron; falta la partida: ' + budgetError.message + '. Corrija y pulse «Reintentar partida».')
            void fetchContracts()
            return
          }
        }
      }

      setEditPartial('')
      toast.success('Contrato actualizado exitosamente')
      setIsEditModalOpen(false)
      setEditingContract(null)
      fetchContracts()
    } catch (error: any) {
      toast.error('Error al actualizar: ' + error.message)
    } finally {
      setIsSubmitting(false)
    }
  }

  const downloadTemplate = () => {
    window.open('/api/templates/contratos', '_blank')
  }

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    setIsUploading(true)
    const reader = new FileReader()
    reader.onload = async (evt) => {
      try {
        const bstr = evt.target?.result
        const wb = XLSX.read(bstr, { type: 'binary' })
        const ws = wb.Sheets[wb.SheetNames[0]]
        const data = XLSX.utils.sheet_to_json(ws) as any[]

        let successCount = 0
        let errorCount = 0
        const errorDetails: string[] = []

        // Traemos contratos de la BD para mapear CodigoMadre -> UUID en memoria
        // Por páginas: la API entrega como máximo 1.000 filas por consulta
        const dbContracts = await allPages<{ id: string; code: string; destination_department: string | null; destination_province: string | null
          destination_district: string | null; destination_address: string | null }>((o, n) => supabase.from('contracts')
          .select('id, code, destination_department, destination_province, destination_district, destination_address').order('id').range(o, o + n - 1), 1000)
        const contractMap = new Map(dbContracts?.map(c => [c.code, c]))

        // Clientes por RUC (solo dígitos, coincidencia exacta) y por razón social exacta: nunca por parecido,
        // así una fila no queda con un cliente equivocado ni sin cliente.
        const dbClients = await allPages<{ id: string; tax_id: string | null; business_name: string | null }>((o, n) => supabase.from('clients')
          .select('id, tax_id, business_name').order('id').range(o, o + n - 1), 1000)
        const rucDigits = (v: unknown) => String(v ?? '').replace(/\D/g, '')
        const clientMapByRuc = new Map(dbClients?.filter(c => rucDigits(c.tax_id)).map(c => [rucDigits(c.tax_id), c.id]))
        const clientMapByName = new Map(dbClients?.filter(c => c.business_name).map(c => [String(c.business_name).trim().toUpperCase().replace(/\s+/g, ' '), c.id]))

        for (const row of data) {
          try {
            const tipo = (row.Tipo || '').toString().trim().toUpperCase().replace('GARANTÍA', 'GARANTIA')
            if (!tipo) continue

            // En el Excel: para CONTRATO el código está en CodigoMadre,
            // para SUBCONTRATO/ERROR el código propio está en Codigo y el padre en CodigoMadre
            const codigoMadreRaw = String(row.CodigoMadre || '').trim()
            const codigoPropio = String(row.Codigo || '').trim()

            // El código del contrato que vamos a registrar:
            // - CONTRATO: usa CodigoMadre como su propio código
            // - SUBCONTRATO/ERROR: usa Codigo como sufijo y CodigoMadre como padre
            let codigo = tipo === 'CONTRATO' ? codigoMadreRaw : codigoPropio
            const codigoMadre = tipo === 'CONTRATO' ? '' : codigoMadreRaw

            const presupuesto = Number(row.Presupuesto_Soles || row.Presupuesto || 0)
            const peso = Number(row.Peso_Total_KG || 0)
            const volumen = Number(row.Volumen_Total_M3 || 0)
            let dep = String(row.Destino_Departamento || '').trim().toUpperCase()
            let prov = String(row.Destino_Provincia || '').trim().toUpperCase()
            let dist = String(row.Destino_Distrito || '').trim().toUpperCase()
            let dir = String(row.Destino_Direccion || '').trim()
            
            const clienteRaw = String(row.Cliente_RUC || row.RUC || row.Cliente || '').trim()
            let clientId: string | null = null
            if (clienteRaw) {
              const ruc = rucDigits(clienteRaw)
              clientId = (/^\d{8,11}$/.test(ruc) ? clientMapByRuc.get(ruc) : undefined)
                ?? clientMapByName.get(clienteRaw.toUpperCase().replace(/\s+/g, ' ')) ?? null
            }
            // La OT madre necesita su cliente; subcontratos y errores lo heredan de la madre
            if (tipo === 'CONTRATO' && !clientId) {
              throw new Error(clienteRaw
                ? `Cliente "${clienteRaw}" no registrado. Regístrelo en Clientes (RUC) y vuelva a cargar "${codigo}".`
                : `Falta Cliente_RUC para el CONTRATO "${codigo}".`)
            }

            if (!codigo) continue

            let parentId = null
            let finalCode = codigo

            if (tipo === 'SUBCONTRATO' || tipo === 'ERROR' || tipo === 'GARANTIA') {
              if (codigoMadre && contractMap.has(codigoMadre)) {
                const parent = contractMap.get(codigoMadre)
                if (parent) {
                  parentId = parent.id
                  finalCode = `${codigoMadre}-${codigo}`

                  // Heredar destino si los campos están vacíos
                  if (!dep) dep = parent.destination_department || ''
                  if (!prov) prov = parent.destination_province || ''
                  if (!dist) dist = parent.destination_district || ''
                  if (!dir) dir = parent.destination_address || ''
                } else {
                  throw new Error(`Contrato Madre "${codigoMadre}" no existe en base de datos.`)
                }
              } else {
                throw new Error(`Contrato Madre "${codigoMadre}" no existe en base de datos.`)
              }
            } else if (tipo === 'CONTRATO') {
              if (!dep || !prov || !dist || !dir) {
                throw new Error(`Los campos de destino son obligatorios para el CONTRATO "${codigo}". Verifique Departamento, Provincia, Distrito y Dirección.`)
              }
            }


            const payload = {
                code: finalCode,
                type: tipo,
                parent_contract_id: parentId,
                client_id: clientId,
                status: 'ACTIVO',
                total_weight_kg: peso,
                total_volume_m3: volumen,
                destination_department: dep || null,
                destination_province: prov || null,
                destination_district: dist || null,
                destination_address: dir || null
            }
            const { data: created, error } = await supabase.rpc('create_contract', {
              p_payload: payload,
              p_budget_pen: tipo === 'GARANTIA' ? 0 : presupuesto,
            })
            if (error) throw new Error(error.message)
            const result = created as { success?: boolean; error?: string; id?: string } | null
            if (!result?.success || !result.id) throw new Error(result?.error || `No se pudo registrar ${finalCode}`)
            const insertedContract = { id: result.id, code: finalCode, destination_department: dep || null,
              destination_province: prov || null, destination_district: dist || null, destination_address: dir || null }

            // Register memory map just in case a sub-contract references it in the same file
            contractMap.set(finalCode, insertedContract)
            successCount++
          } catch (err: any) {
            console.error(err)
            errorCount++
            if (errorDetails.length < 3) errorDetails.push(err?.message || 'error desconocido')
          }
        }

        if (errorCount) toast.warning(`Carga masiva: ${successCount} registrados, ${errorCount} con error. ${errorDetails.join(' · ')}`)
        else toast.success(`Carga masiva completada: ${successCount} registrados`)
        fetchContracts()
      } catch (error: any) {
        toast.error('Error al procesar el archivo: ' + error.message)
      } finally {
        setIsUploading(false)
        if (fileInputRef.current) fileInputRef.current.value = ''
      }
    }
    reader.readAsBinaryString(file)
  }

  const STATUS_STYLE: Record<string, string> = {
    ACTIVO: 'bg-emerald-50 text-emerald-700', CERRADO: 'bg-slate-100 text-slate-600', SUSPENDIDO: 'bg-amber-50 text-amber-700',
  }
  const money = (n: number) => n.toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

  const getTypeBadge = (type: string) => {
    switch(type) {
      case 'CONTRATO': return <span className="bg-blue-100 text-blue-800 px-1.5 py-0.5 rounded text-[11px] font-semibold inline-flex items-center gap-1"><Briefcase className="w-3 h-3"/> Madre</span>
      case 'SUBCONTRATO': return <span className="bg-purple-100 text-purple-800 px-1.5 py-0.5 rounded text-[11px] font-semibold inline-flex items-center gap-1"><Layers className="w-3 h-3"/> Sub</span>
      case 'ERROR': return <span className="bg-red-100 text-red-800 px-1.5 py-0.5 rounded text-[11px] font-semibold inline-flex items-center gap-1"><FileWarning className="w-3 h-3"/> Error</span>
      case 'GARANTIA': return <span className="bg-teal-100 text-teal-800 px-1.5 py-0.5 rounded text-[11px] font-semibold inline-flex items-center gap-1"><ShieldCheck className="w-3 h-3"/> Garantía</span>
      default: return <span className="bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded text-[11px] font-semibold">{type === 'OT_INDEPENDIENTE' ? 'OT indep.' : type}</span>
    }
  }

  // Helper
  const getSelectedParentCode = () => {
    // Solo los hijos llevan el prefijo de la madre (al volver a «OT Madre» no queda el de una elección anterior)
    if (!newContract.parent_contract_id || !['SUBCONTRATO', 'ERROR', 'GARANTIA'].includes(newContract.type)) return ''
    const p = contracts.find(c => c.id === newContract.parent_contract_id)
    return p ? p.code + '-' : ''
  }
  const isChildType = newContract.type === 'SUBCONTRATO' || newContract.type === 'ERROR' || newContract.type === 'GARANTIA'
  const typedCode = isChildType ? (getSelectedParentCode() && newContract.correlative.trim() ? getSelectedParentCode() + newContract.correlative.trim() : '') : newContract.correlative.trim()

  // Abre el alta con un documento del ERP (desde «Documentos del ERP sin alta»)
  const altaDesdeErp = (f: ErpSinAltaFila) => {
    const tipo = f.tipo || 'CONTRATO'
    const madre = tipo === 'CONTRATO' ? undefined : contracts.find(c => c.code === f.ot && !c.parent_contract_id)
    setSinAltaOpen(false)
    setAddingClient(false)
    setNewContract(current => ({ ...current, type: tipo, correlative: tipo === 'CONTRATO' ? f.documento : f.documento.slice(f.ot.length + 1),
      parent_contract_id: madre?.id || '', client_id: '',
      ...(madre ? { destination_department: madre.destination_department || '', destination_province: madre.destination_province || '',
        destination_district: madre.destination_district || '', destination_address: madre.destination_address || '' } : {}) }))
    setIsModalOpen(true)
  }
  useEffect(() => {
    if (!isModalOpen || typedCode.length < 3) return
    let alive = true
    const t = setTimeout(() => {
      void supabase.rpc('erp_ref_documento', { p_codigo: typedCode }).then(({ data, error }) => {
        const out = data as ({ success?: boolean; sin_datos?: boolean } & ErpDoc) | null
        if (alive && !error && out?.success && !out.sin_datos) setErpDoc({ code: typedCode, doc: out })
      })
    }, 350)
    return () => { alive = false; clearTimeout(t) }
    // supabase es el mismo cliente en cada render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isModalOpen, typedCode])
  const erpDoc = isModalOpen && erpDocState?.code === typedCode ? erpDocState.doc : null
  const erpTipoDistinto = !!erpDoc?.en_erp && !!erpDoc.tipo && erpDoc.tipo !== newContract.type
  const usarClienteErp = async () => {
    if (!typedCode) return
    setErpClientBusy(true)
    const { data, error } = await supabase.rpc('erp_cliente_desde_erp', { p_codigo: typedCode })
    setErpClientBusy(false)
    const out = data as { success?: boolean; error?: string; client_id?: string; creado?: boolean; cliente?: string; ruc?: string } | null
    if (error || !out?.success || !out.client_id) { toast.error(error?.message || out?.error || 'No se pudo tomar el cliente del ERP'); return }
    const client = { id: out.client_id, business_name: out.cliente || '', tax_id: out.ruc || '' }
    setClients(list => list.some(c => c.id === client.id) ? list : [...list, client].sort((a, b) => String(a.business_name).localeCompare(String(b.business_name))))
    setNewContract(current => ({ ...current, client_id: out.client_id! }))
    toast.success(out.creado ? `Cliente ${out.cliente} registrado desde el ERP` : `Cliente del ERP: ${out.cliente}`)
  }

  const pg = usePagination(filteredContracts, "contratos")
  return (
    <div className="flex h-full min-h-0 w-full flex-col gap-3 mx-auto">
      <PageHeader showTitle title="Alta de Contratos" description="Gestión unificada de Contratos, Subcontratos y Errores (Partidas de Transporte)" actions={<>
<div className="flex flex-wrap items-center gap-3">
          {isContractAdmin && (
            <button type="button" onClick={() => { setClaimFirstTime(false); setClaimOpen(true) }}
              className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-[#1F1D1B] px-3 text-sm font-semibold text-[#1F1D1B] hover:bg-slate-50">
              <UserCog className="h-4 w-4" /> Mis contratos
            </button>
          )}
          <button type="button" onClick={() => setSinAltaOpen(true)} title="Documentos del Actualizable del ERP que aún no tienen alta en el TMS"
            className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50 px-3 text-sm font-semibold text-indigo-900 hover:bg-indigo-100">
            <Database className="h-4 w-4" aria-hidden="true" /> ERP sin alta
          </button>
          <button type="button" onClick={() => setCorreccionesOpen(true)} title="Cliente de OT corregido según el RUC del ERP"
            className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50">
            <History className="h-4 w-4" aria-hidden="true" /> Correcciones de cliente
          </button>
          <button type="button" onClick={() => setErpConfigOpen(true)} title="Regla de OT activa (umbral y eventos)" aria-label="Regla de OT activa"
            className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-600 hover:bg-slate-50">
            <Settings2 className="h-4 w-4" aria-hidden="true" />
          </button>
          <input
            type="file"
            accept=".xlsx, .xls"
            className="hidden"
            ref={fileInputRef}
            onChange={handleFileUpload}
          />
          <button
            onClick={downloadTemplate}
            className="flex items-center gap-2 bg-white text-slate-700 border border-slate-300 px-4 py-2 rounded-lg font-medium hover:bg-slate-50 transition-colors shadow-sm"
          >
            <Download className="w-4 h-4" />
            Plantilla Excel
          </button>
          <button
            onClick={() => fileInputRef.current?.click()}
            disabled={isUploading}
            className="flex items-center gap-2 bg-emerald-600 text-white px-4 py-2.5 rounded-lg font-medium hover:bg-emerald-700 transition-all text-sm disabled:opacity-50"
          >
            <Upload className="w-4 h-4" />
            {isUploading ? 'Procesando...' : 'Carga Masiva'}
          </button>

          <button
            onClick={() => setIsModalOpen(true)}
            className="flex items-center gap-2 bg-slate-900 text-white px-5 py-2.5 rounded-lg font-medium hover:bg-slate-800 transition-all shadow-md hover:shadow-lg text-sm"
          >
            <Plus className="w-4 h-4" />
            Nuevo Contrato
          </button>
        </div>
</>} />

      {withoutBudget > 0 && <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
        <span><b>{withoutBudget} OT activa{withoutBudget > 1 ? 's' : ''} sin partida de transporte.</b> Responsable: Contratos. Sin partida, sus servicios con costo no se pueden programar.</span>
        <button type="button" onClick={() => setFilterBudget(v => (v === 'SIN_PARTIDA' ? 'TODOS' : 'SIN_PARTIDA'))} className="font-semibold text-[#1F1D1B] underline">{filterBudget === 'SIN_PARTIDA' ? 'Ver todas' : 'Ver solo esas'}</button>
      </div>}

      {/* Buscador y Filtros */}
      <div className="flex flex-col md:flex-row gap-4">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
          <input
            type="text"
            placeholder="Buscar por código de contrato, empresa..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full pl-10 pr-4 py-2 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent text-sm"
          />
        </div>
        <button
          onClick={() => setShowFilters(!showFilters)}
          className={`flex items-center gap-2 px-4 py-2 border rounded-lg text-sm font-medium transition-colors ${
            showFilters 
              ? 'bg-blue-50 border-blue-200 text-blue-700' 
              : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
          }`}
        >
          <Filter className="w-4 h-4" />
          Filtros Avanzados
        </button>
      </div>

      {/* Panel de Filtros Avanzados */}
      {showFilters && (
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">Verificación con el ERP</label>
            <select value={filterErp} onChange={(e) => setFilterErp(e.target.value)}
              className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
              <option value="TODOS">Todas</option>
              <option value="DIFERENCIAS">Con diferencias con el ERP</option>
              <option value="ACTIVAS">OT activas</option>
              <option value="INACTIVAS">OT inactivas</option>
              <option value="NO_EN_ERP">No están en el ERP</option>
              <option value="CLIENTE">Cliente distinto o RUC no válido</option>
              <option value="SIN_ALTA">Con documentos del ERP sin alta</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">Estado</label>
            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="TODOS">Todos</option>
              <option value="ACTIVO">Activo</option>
              <option value="CERRADO">Cerrado</option>
              <option value="SUSPENDIDO">Suspendido</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">Tipo</label>
            <select
              value={filterType}
              onChange={(e) => setFilterType(e.target.value)}
              className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="TODOS">Todos</option>
              <option value="CONTRATO">Contrato Madre</option>
              <option value="SUBCONTRATO">Subcontrato</option>
              <option value="ERROR">Error</option>
              <option value="GARANTIA">Garantía</option>
              <option value="OT_INDEPENDIENTE">OT Independiente</option>
            </select>
          </div>
        </div>
      )}

      <ErpCorteAviso config={erp.config} estado={erp.estado} error={erp.error} onRetry={erp.reload} />

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div role="region" aria-label="Tabla de contratos" tabIndex={0} className="h-full overflow-auto">
          <DataTable className="whitespace-nowrap relative w-full min-w-[1040px] text-left text-sm">
            <thead className="sticky top-0 z-30 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500 shadow-[0_1px_0_0_#e2e8f0]">
              <tr>
                <th className="px-4 py-3 font-semibold">Contrato</th>
                <th className="px-4 py-3 font-semibold">Tipo</th>
                  <th className="px-4 py-3 font-semibold">Estado</th>
                <th className="px-4 py-3 font-semibold">Cliente</th>
                <th className="px-4 py-3 font-semibold">Destino</th>
                <th className="px-4 py-3 text-right font-semibold">Carga (kg)</th>
                <th className="px-4 py-3 font-semibold">Alta</th>
                <th className="px-4 py-3 text-right font-semibold">Saldo S/</th>
                <th className="px-4 py-3 font-semibold">Usado</th>
                <th className="px-4 py-3 text-right font-semibold">Partida bruta S/</th>
                <th className="px-4 py-3 text-right font-semibold">Operación %</th>
                <th className="px-4 py-3 text-right font-semibold">Operación S/</th>
                <th className="px-4 py-3 font-semibold" title="Verificación con el Actualizable y el Stock del ERP">ERP</th>
                <th className="px-4 py-3 font-semibold">Actividad ERP</th>
                <th className="px-4 py-3 font-semibold">Avance ERP</th>
                <th className="px-4 py-3 text-right font-semibold">Stock ERP</th>
                <th className="px-4 py-3 font-semibold">Diferencias ERP</th>
                <th className="px-4 py-3 text-right font-semibold">Sub</th>
                <th className="px-4 py-3 text-right font-semibold">Errores</th>
                <th className="px-4 py-3 text-right font-semibold">Solicitudes</th>
                {role === 'admin' && <th className="px-4 py-3 font-semibold">Responsable</th>}
                <th className="sticky right-0 z-40 bg-slate-50 px-2 py-3"><span className="sr-only">Acciones</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={role === 'admin' ? 22 : 21} className="px-6 py-10 text-center text-slate-500">Cargando contratos...</td>
                </tr>
              ) : filteredContracts.length === 0 ? (
                <tr>
                  <td colSpan={role === 'admin' ? 22 : 21} className="px-6 py-10 text-center text-slate-500">
                    {contracts.length === 0 ? 'No hay contratos en tu cartera.' : 'Ningún contrato coincide con la búsqueda o los filtros.'}
                  </td>
                </tr>
              ) : (
                pg.pageRows.map((contract) => {
                  const allocated = Number(contract.budget?.allocated_pen || 0)
                  const balance = Number(contract.budget?.balance_pen || 0)
                  const { operating, pct: operatingPct } = operatingFromBalance(allocated, contract.budget?.balance_pen, contract.budget?.family_reserved_pen, contract.budget?.family_consumed_pen)
                  const used = Math.max(operating - balance, 0)
                  const usedPct = operating > 0 ? Math.min(100, (used / operating) * 100) : (balance < 0 ? 100 : 0)
                  const tone = balance < 0 ? 'red' : operating > 0 && balance / operating < 0.15 ? 'amber' : allocated > 0 ? 'emerald' : 'slate'
                  const toneText = { red: 'text-red-600', amber: 'text-amber-600', emerald: 'text-emerald-700', slate: 'text-slate-500' }[tone]
                  const toneBar = { red: 'bg-red-500', amber: 'bg-amber-500', emerald: 'bg-emerald-500', slate: 'bg-slate-300' }[tone]
                  const responsible = profileNames[assignments.find(item => item.contract_id === contract.id && item.role === 'ADMIN_CONTRATO' && item.active)?.user_id || '']
                  const destination = [contract.destination_district, contract.destination_address].filter(Boolean).join(' · ')
                  return (
                  <tr key={contract.id} onClick={() => setQuickView(contract)} className="group cursor-pointer transition-colors hover:bg-slate-50">
                    <td className="px-4 py-3 text-[15px] font-bold text-slate-900" title={contract.parent_contract_id ? 'Derivado de otro contrato' : undefined}>{contract.parent_contract_id && <span className="mr-1 font-normal text-slate-400">↳</span>}{contract.code}</td>
                    <td className="px-4 py-3">{getTypeBadge(contract.type)}</td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${STATUS_STYLE[contract.status] || 'bg-slate-100 text-slate-600'}`}>
                        {contract.status === 'ACTIVO' && <CheckCircle2 className="h-3 w-3" />}
                        {contract.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-medium text-[#1F1D1B]">
                      {contract.clients?.business_name ? <Cut>{contract.clients.business_name}</Cut> : (
                        <button type="button" onClick={e => { e.preventDefault(); e.stopPropagation(); handleEditClick(contract) }}
                          className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-semibold text-red-700 ring-1 ring-red-200 hover:bg-red-100"
                          title="Esta OT no tiene cliente: asígnelo">
                          <AlertTriangle className="h-3 w-3" /> Sin cliente · asignar
                        </button>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-500">{destination ? <span className="flex items-center gap-1"><MapPin className="h-3 w-3 shrink-0 text-slate-400" /><Cut title={destination}>{destination}</Cut></span> : '—'}</td>
                    <td className="px-4 py-3 text-right tabular-nums text-slate-700">{Number(contract.total_weight_kg || 0).toLocaleString('es-PE')}</td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      {contract.created_at ? new Date(contract.created_at).toLocaleDateString('es-PE', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'}
                    </td>
                    <td className={`px-4 py-3 text-right font-semibold tabular-nums ${toneText}`} title={balance < 0 ? 'Partida excedida' : allocated > 0 ? 'Saldo de la partida consolidada' : 'Sin partida asignada'}>{money(balance)}</td>
                    <td className="px-4 py-3" title={`Consumido/reservado ${usedPct.toFixed(0)}%`}>
                      <span className="flex items-center gap-2 text-xs tabular-nums text-slate-600">
                        <span className="block h-1.5 w-12 overflow-hidden rounded-full bg-slate-100"><span className={`block h-full rounded-full ${toneBar}`} style={{ width: `${usedPct}%` }} /></span>
                        {balance < 0 ? <span className="font-semibold text-red-600">excedido</span> : `${usedPct.toFixed(0)}%`}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums text-slate-600">{allocated > 0 ? money(allocated) : <span className="text-xs text-slate-400">Sin partida</span>}</td>
                    <td className="px-4 py-3 text-right tabular-nums text-slate-600">{allocated > 0 ? `${operatingPct}%` : '—'}</td>
                    <td className="px-4 py-3 text-right tabular-nums text-slate-600">{allocated > 0 ? money(operating) : '—'}</td>
                    <ErpContratoCeldas className="px-4 py-3" info={erp.filas[contract.code]} estado={erp.estado} umbral={erp.config?.umbral_dias} />
                    <td className="px-4 py-3 text-right tabular-nums">{Number(contract.subcontracts_count) > 0 ? <span className="rounded bg-purple-50 px-1.5 py-0.5 text-xs font-medium text-purple-700">{contract.subcontracts_count}</span> : '—'}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{Number(contract.errors_count) > 0 ? <span className="rounded bg-red-50 px-1.5 py-0.5 text-xs font-medium text-red-700">{contract.errors_count}</span> : '—'}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{Number(contract.requests_count) > 0 ? <span className="rounded bg-blue-50 px-1.5 py-0.5 text-xs font-medium text-blue-700">{contract.requests_count}</span> : '—'}</td>
                    {role === 'admin' && <td className="px-4 py-3 text-xs">
                      {responsible ? <span className="text-slate-700">{responsible}</span> : <span className="text-slate-400">Sin asignar</span>}
                    </td>}
                    <td className="sticky right-0 z-[1] bg-white px-2 py-3 group-hover:bg-slate-50">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={(e) => { e.preventDefault(); e.stopPropagation(); handleEditClick(contract); }}
                          className="rounded-lg p-1.5 text-slate-500 hover:bg-blue-50 hover:text-[#1F1D1B]"
                          title="Editar contrato y partida" aria-label="Editar contrato y partida"
                        >
                          <Edit2 className="h-4 w-4" />
                        </button>
                        {role === 'admin' && <button
                          type="button"
                          onClick={e => { e.preventDefault(); e.stopPropagation(); openAssignment(contract) }}
                          className="rounded-lg p-1.5 text-slate-500 hover:bg-blue-50 hover:text-[#1F1D1B]"
                          title="Asignar Administrador de Contrato" aria-label="Asignar Administrador de Contrato"
                        >
                          <UserCog className="h-4 w-4" />
                        </button>}
                        <ChevronRight className="h-4 w-4 text-slate-300 group-hover:text-slate-500" aria-hidden />
                      </div>
                    </td>
                  </tr>
                  )
                })
              )}
            </tbody>
          </DataTable>
          <TablePagination total={pg.total} page={pg.page} pageSize={pg.pageSize} onPageChange={pg.setPage} onPageSizeChange={pg.setPageSize} itemLabel="contratos" compact />
        </div>
      </div>

      <ContractQuickView
        contract={quickView}
        isAdmin={role === 'admin'}
        responsible={quickView ? profileNames[assignments.find(item => item.contract_id === quickView.id && item.role === 'ADMIN_CONTRATO' && item.active)?.user_id || ''] : undefined}
        onClose={() => setQuickView(null)}
        onEdit={() => { const c = quickView; setQuickView(null); if (c) handleEditClick(c) }}
        onAssign={() => { const c = quickView; setQuickView(null); if (c) openAssignment(c) }}
        onOpen={() => { const c = quickView; setQuickView(null); if (c) router.push(`/contratos/${c.id}`) }}
      />

      <ErpSinAltaModal open={sinAltaOpen} onClose={() => setSinAltaOpen(false)} onAlta={altaDesdeErp}
        onAuto={() => { void fetchContracts(); erp.reload() }} />
      <ErpCorreccionesModal open={correccionesOpen} onClose={() => setCorreccionesOpen(false)} canSync={canSyncErp}
        onChanged={() => { void fetchContracts(); erp.reload() }} />
      {erpConfigOpen && <ErpConfigModal open onClose={() => setErpConfigOpen(false)} config={erp.config} onSaved={erp.reload} />}

      {claimOpen && <ClaimContractsModal open firstTime={claimFirstTime} onClose={() => setClaimOpen(false)} onClaimed={() => { void fetchContracts() }} />}

      <Modal isOpen={!!assignmentTarget} onClose={() => setAssignmentTarget(null)}
        title={`Responsable de OT ${assignmentTarget?.code || ''}`} maxWidth="max-w-xl">
        <div className="space-y-4">
          <label className="block text-sm font-medium text-slate-700">Administrador de Contrato
            <select value={selectedAdminId} onChange={e => setSelectedAdminId(e.target.value)}
              className="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2">
              <option value="">Sin responsable</option>
              {contractAdmins.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
            </select>
          </label>
          <label className="block text-sm font-medium text-slate-700">Motivo de la reasignación
            <input value={assignmentReason} onChange={e => setAssignmentReason(e.target.value)}
              className="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2"
              placeholder="Opcional" maxLength={250} />
          </label>
          <button type="button" onClick={saveAssignment} disabled={isAssigning}
            className="bg-[#1F1D1B] text-white rounded-lg px-4 py-2 disabled:opacity-50">
            {isAssigning ? 'Guardando...' : 'Guardar responsable'}
          </button>
          <div className="border-t pt-3">
            <p className="text-sm font-semibold text-slate-700 mb-2">Historial de responsabilidad</p>
            {assignments.filter(item => item.contract_id === assignmentTarget?.id && item.role === 'ADMIN_CONTRATO').map(item =>
              <p key={item.id} className="text-xs text-slate-600 py-1">
                {profileNames[item.user_id] || item.user_id} ·
                {' '}{new Date(item.assigned_at).toLocaleDateString('es-PE')} —
                {' '}{item.ended_at ? new Date(item.ended_at).toLocaleDateString('es-PE') : 'Actual'}
                {' · Asignado por: '}{profileNames[item.assigned_by || ''] || 'Sistema'}
              </p>)}
          </div>
        </div>
      </Modal>

      <Modal isOpen={isModalOpen} onClose={() => { setIsModalOpen(false); setAddingClient(false) }} title="Alta de Contrato / OT" maxWidth="max-w-4xl"
        footer={<div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-slate-500"><span className="text-red-500">*</span> Obligatorio. La partida se reserva y consume al planificar rutas.</p>
          <div className="flex gap-2">
            <button type="button" onClick={() => { setIsModalOpen(false); setAddingClient(false) }} className="min-h-11 rounded-lg border border-slate-300 px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50">Cancelar</button>
            <button type="submit" form="contract-create-form" disabled={isSubmitting || addingClient} title={addingClient ? 'Termine o cierre el registro del cliente' : undefined} className="min-h-11 rounded-lg bg-[#1F1D1B] px-6 text-sm font-semibold text-white shadow-md hover:bg-[#45413D] disabled:opacity-50">{isSubmitting ? 'Guardando…' : 'Guardar registro'}</button>
          </div>
        </div>}>
        <form id="contract-create-form" onSubmit={handleCreateContract} className="space-y-5">
          {/* 1. Tipo, código y cliente */}
          <section className="space-y-4">
            <h3 className="flex items-center gap-2 text-sm font-bold text-[#1F1D1B]"><span className="grid h-6 w-6 place-items-center rounded-full bg-[#1F1D1B] text-xs text-white">1</span>Registro y cliente</h3>
            <div role="radiogroup" aria-label="Tipo de registro" className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1 sm:grid-cols-4">
              {([['CONTRATO', 'OT Madre', 'Contrato principal'], ['SUBCONTRATO', 'Subcontrato', 'Hereda cliente y destino'], ['ERROR', 'Error / Reproceso', 'Hereda cliente y destino'],
                ['GARANTIA', 'Garantía', 'Genera su Error de contrato']] as const).map(([value, label, hint]) =>
                <button key={value} type="button" role="radio" aria-checked={newContract.type === value} onClick={() => { setNewContract({ ...newContract, type: value }); setAddingClient(false) }}
                  className={`min-h-11 rounded-md px-2 py-1.5 text-left text-sm ${newContract.type === value ? 'bg-white font-semibold text-[#1F1D1B] shadow-sm' : 'text-slate-600 hover:text-[#1F1D1B]'}`}>
                  <span className="block">{label}</span><span className="hidden text-[11px] font-normal text-slate-500 sm:block">{hint}</span>
                </button>)}
            </div>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {isChildType ? <div>
                <label className="mb-1 block text-sm font-medium text-slate-700">Contrato Madre <span className="text-red-500">*</span></label>
                <SearchableSelect
                  value={newContract.parent_contract_id}
                  onChange={(val) => {
                    const parent = contracts.find(c => c.id === val)
                    setNewContract({
                      ...newContract,
                      parent_contract_id: val,
                      ...(parent ? {
                        destination_department: parent.destination_department || '',
                        destination_province: parent.destination_province || '',
                        destination_district: parent.destination_district || '',
                        destination_address: parent.destination_address || ''
                      } : {})
                    })
                  }}
                  options={contracts.filter(c => c.type === 'CONTRATO').map(c => ({ value: c.id, label: c.code }))}
                  placeholder="-- Seleccionar Contrato Padre --"
                />
              </div> : null}
              <div>
                <label className="mb-1 block text-sm font-medium text-slate-700">{isChildType ? 'Correlativo' : 'Código de la OT'} <span className="text-red-500">*</span></label>
                <div className="flex overflow-hidden rounded-lg border border-slate-300 bg-white transition-all focus-within:border-[#1F1D1B] focus-within:ring-2 focus-within:ring-[#1F1D1B]">
                  {getSelectedParentCode() && <div className="flex items-center border-r border-slate-300 bg-slate-100 px-3 text-sm font-medium text-slate-600">{getSelectedParentCode()}</div>}
                  <input type="text" required value={newContract.correlative} onChange={(e) => setNewContract({...newContract, correlative: e.target.value})}
                    className="w-full p-2.5 text-sm outline-none" placeholder={newContract.type === 'SUBCONTRATO' ? 'S001' : newContract.type === 'ERROR' ? 'E001' : newContract.type === 'GARANTIA' ? 'G01' : '16584'} />
                </div>
              </div>
              {erpDoc && <div className={`md:col-span-2 rounded-lg border p-3 text-xs ${erpDoc.en_erp ? (erpTipoDistinto || erpDoc.ya_en_tms ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-indigo-200 bg-indigo-50 text-indigo-900') : 'border-slate-200 bg-slate-50 text-slate-600'}`}>
                <p className="flex items-center gap-1.5 font-semibold"><Database className="h-3.5 w-3.5" aria-hidden="true" />
                  {erpDoc.ya_en_tms ? `${typedCode} ya tiene alta en el TMS` : erpDoc.en_erp ? `${erpDoc.documento} está en el ERP: ${erpDoc.tipo_erp}` : `${typedCode} no está en el Actualizable del ERP`}</p>
                {erpDoc.en_erp && <p className="mt-1">Cliente del ERP: <strong>{erpDoc.cliente || '—'}</strong> · RUC {erpDoc.ruc || '—'}{erpDoc.ruc_valido ? '' : ' (no válido: registre el cliente a mano)'}
                  {erpDoc.client_name ? ` · registrado en el TMS como ${erpDoc.client_name}` : erpDoc.ruc_valido ? ' · aún no está registrado: se registra al usarlo' : ''}</p>}
                {erpTipoDistinto && <p className="mt-1 font-semibold">En el ERP es {erpDoc.tipo_erp}: revise el tipo elegido.</p>}
                {erpDoc.en_erp && !isChildType && erpDoc.ruc_valido && !erpDoc.ya_en_tms && newContract.client_id !== erpDoc.client_id &&
                  <button type="button" disabled={erpClientBusy} onClick={usarClienteErp} className="mt-2 min-h-9 rounded-lg bg-[#1F1D1B] px-3 text-xs font-semibold text-white disabled:opacity-50">
                    {erpClientBusy ? 'Tomando…' : erpDoc.client_id ? 'Usar el cliente del ERP' : 'Registrar y usar el cliente del ERP'}</button>}
              </div>}
              {isChildType ? <div className="md:col-span-2">
                <p className="text-sm font-medium text-slate-700">Cliente</p>
                <p className="mt-1 rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-sm text-slate-600">
                  {clients.find(c => c.id === contracts.find(x => x.id === newContract.parent_contract_id)?.client_id)?.business_name || 'Se toma el cliente del Contrato Madre'}
                </p>
              </div> : <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="block text-sm font-medium text-slate-700">Cliente <span className="text-red-500">*</span></label>
                  {!addingClient && <button type="button" onClick={() => setAddingClient(true)} className="flex items-center gap-1 text-xs font-semibold text-blue-700 hover:underline"><Plus className="h-3.5 w-3.5" />Nuevo cliente</button>}
                </div>
                {!addingClient && <SearchableSelect
                  value={newContract.client_id}
                  onChange={(val) => setNewContract({...newContract, client_id: val})}
                  options={clients.map(c => ({ value: c.id, label: `${c.business_name} (${clientDocLabel(c)})` }))}
                  placeholder="-- Buscar por RUC o razón social --"
                />}
                {!addingClient && <p className="mt-1 text-xs text-slate-500">¿No aparece? Use <b>Nuevo cliente</b>: se registra con el RUC de SUNAT sin salir de esta ventana.</p>}
              </div>}
            </div>
            {!isChildType && addingClient && <InlineClientCreator onCancel={() => setAddingClient(false)} onCreated={client => {
              setClients(list => list.some(c => c.id === client.id) ? list : [...list, client].sort((a, b) => a.business_name.localeCompare(b.business_name)))
              setNewContract(current => ({ ...current, client_id: client.id }))
              setAddingClient(false)
            }} />}
          </section>

          {/* 2. Destino */}
          <section className="space-y-3 border-t border-slate-100 pt-4">
            <h3 className="flex items-center gap-2 text-sm font-bold text-[#1F1D1B]"><span className="grid h-6 w-6 place-items-center rounded-full bg-[#1F1D1B] text-xs text-white">2</span>Destino / proyecto{isChildType && newContract.parent_contract_id ? <span className="text-xs font-normal text-slate-500">· copiado del Contrato Madre, puede ajustarlo</span> : null}</h3>
            <label className="block text-sm font-medium text-slate-700">Dirección exacta <span className="text-red-500">*</span>
              <input type="text" required value={newContract.destination_address} onChange={(e) => setNewContract({...newContract, destination_address: e.target.value})}
                className="mt-1 w-full rounded-lg border border-slate-300 p-2.5 text-sm outline-none focus:border-[#1F1D1B] focus:ring-2 focus:ring-[#1F1D1B]" placeholder="Ej. Av. Industrial 123" />
            </label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {([['destination_department', 'Departamento', 'LIMA'], ['destination_province', 'Provincia', 'LIMA'], ['destination_district', 'Distrito', 'ATE']] as const).map(([key, label, example]) =>
                <label key={key} className="block text-sm font-medium text-slate-700">{label} <span className="text-red-500">*</span>
                  <input type="text" required value={newContract[key]} onChange={(e) => setNewContract({...newContract, [key]: e.target.value.toUpperCase()})}
                    className="mt-1 w-full rounded-lg border border-slate-300 p-2.5 text-sm uppercase outline-none focus:border-[#1F1D1B] focus:ring-2 focus:ring-[#1F1D1B]" placeholder={`Ej. ${example}`} />
                </label>)}
            </div>
          </section>

          {/* 3. Partida y carga */}
          <section className="space-y-3 border-t border-slate-100 pt-4">
            <h3 className="flex items-center gap-2 text-sm font-bold text-[#1F1D1B]"><span className="grid h-6 w-6 place-items-center rounded-full bg-[#1F1D1B] text-xs text-white">3</span>Partida y carga <span className="text-xs font-normal text-slate-500">· opcional</span></h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {newContract.type === 'GARANTIA' ? <p className="rounded-lg border border-teal-200 bg-teal-50 p-2.5 text-xs text-teal-900">La garantía no lleva partida propia: al guardarla se genera su <strong>Error de contrato</strong> (siguiente correlativo libre), que es el que lleva el transporte y su costo con la partida de la OT madre.</p> :
              <label className="block text-sm font-medium text-slate-700">Partida propia (S/)
                <input type="number" step="0.01" min="0" value={newContract.budget_pen} onChange={(e) => setNewContract({...newContract, budget_pen: e.target.value})}
                  className="mt-1 w-full rounded-lg border border-slate-300 p-2.5 text-sm outline-none focus:border-[#1F1D1B] focus:ring-2 focus:ring-[#1F1D1B]" placeholder="0.00" />
                <span className="mt-1 block text-xs font-normal text-slate-500">{Number(newContract.budget_pen) > 0 ? `Operación (80%): S/ ${(Number(newContract.budget_pen) * 0.8).toFixed(2)}` : '80% disponible para operación'}</span>
              </label>}
              <label className="block text-sm font-medium text-slate-700">Peso (toneladas)
                <input type="number" step="0.01" min="0" max={MAX_TONS} value={newContract.total_weight_kg} onChange={(e) => setNewContract({...newContract, total_weight_kg: e.target.value})}
                  className="mt-1 w-full rounded-lg border border-slate-300 p-2.5 text-sm outline-none focus:border-[#1F1D1B] focus:ring-2 focus:ring-[#1F1D1B]" placeholder="Ej. 15" />
                <span className="mt-1 block text-xs font-normal text-slate-500">{kgHint(newContract.total_weight_kg)}</span>
              </label>
              <label className="block text-sm font-medium text-slate-700">Volumen (m³)
                <input type="number" step="0.01" min="0" value={newContract.total_volume_m3} onChange={(e) => setNewContract({...newContract, total_volume_m3: e.target.value})}
                  className="mt-1 w-full rounded-lg border border-slate-300 p-2.5 text-sm outline-none focus:border-[#1F1D1B] focus:ring-2 focus:ring-[#1F1D1B]" placeholder="Ej. 35.5" />
              </label>
            </div>
          </section>
        </form>
      </Modal>

      {/* Edit Modal */}
      <Modal isOpen={isEditModalOpen} onClose={() => setIsEditModalOpen(false)} title={`Editar Contrato: ${editingContract?.code}`} maxWidth="max-w-4xl">
        <form onSubmit={handleUpdateContract} className="space-y-6">
          {editPartial && <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">{editPartial}</p>}
          <div className={`rounded-lg border p-4 shadow-sm ${editingContract && !editingContract.client_id ? 'border-red-200 bg-red-50/50' : 'border-slate-200 bg-white'}`}>
            <label className="block text-sm font-semibold text-slate-800 mb-1">Cliente <span className="text-red-500">*</span></label>
            {editingContract?.client_id && role !== 'admin' ? (
              <>
                <p className="text-sm text-slate-700">{editingContract.clients?.business_name || 'Cliente asignado'}</p>
                <p className="mt-1 text-xs text-slate-500">Solo el Administrador puede cambiar el cliente ya asignado.</p>
              </>
            ) : (
              <>
                <SearchableSelect
                  value={editFormData.client_id}
                  onChange={(val) => setEditFormData({ ...editFormData, client_id: val })}
                  options={clients.map(c => ({ value: c.id, label: `${c.business_name} (${clientDocLabel(c)})` }))}
                  placeholder="-- Buscar por RUC o razón social --"
                />
                <p className="mt-1 text-xs text-slate-500">
                  {editingContract?.client_id ? 'Cambiarlo actualiza también sus subcontratos, errores y solicitudes.' : 'Esta OT no tiene cliente: asígnelo para guardar. Se aplica también a sus subcontratos, errores y solicitudes.'}
                </p>
              </>
            )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="bg-white p-4 rounded-lg border border-slate-200 shadow-sm">
              <h3 className="text-sm font-semibold text-slate-800 mb-4 border-b border-slate-100 pb-2">Presupuesto y Carga</h3>
              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">Partida propia de este registro (S/) · 80% para operación</label>
                  <input
                    type="number"
                    step="0.01"
                    value={editFormData.budget_pen}
                    onChange={(e) => setEditFormData({...editFormData, budget_pen: e.target.value})}
                    className="w-full border border-slate-300 rounded-lg p-2.5 outline-none focus:ring-2 focus:ring-[#1F1D1B] focus:border-[#1F1D1B] transition-all text-sm"
                    placeholder="0.00"
                  />
                  <p className="text-[10px] text-slate-500 mt-1 leading-tight">
                    Este monto es la partida principal reservada para servicios. Si ya hay servicios consumidos, se recalculará el saldo disponible automáticamente.
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">Peso (toneladas)</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      max={MAX_TONS}
                      placeholder="Ej. 15"
                      value={editFormData.total_weight_kg}
                      onChange={(e) => setEditFormData({...editFormData, total_weight_kg: e.target.value})}
                      className="w-full border border-slate-300 rounded-lg p-2.5 outline-none focus:ring-2 focus:ring-[#1F1D1B] focus:border-[#1F1D1B] transition-all text-sm"
                    />
                    <p className="mt-1 text-xs text-slate-500">{kgHint(editFormData.total_weight_kg)}</p>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">Volumen (M3)</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={editFormData.total_volume_m3}
                      onChange={(e) => setEditFormData({...editFormData, total_volume_m3: e.target.value})}
                      className="w-full border border-slate-300 rounded-lg p-2.5 outline-none focus:ring-2 focus:ring-[#1F1D1B] focus:border-[#1F1D1B] transition-all text-sm"
                    />
                  </div>
                </div>
              </div>
            </div>

            <div className="bg-white p-4 rounded-lg border border-slate-200 shadow-sm">
              <h3 className="text-sm font-semibold text-slate-800 mb-4 border-b border-slate-100 pb-2">Destino / Proyecto</h3>
              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Dirección Exacta</label>
                  <input
                    type="text"
                    value={editFormData.destination_address}
                    onChange={(e) => setEditFormData({...editFormData, destination_address: e.target.value})}
                    className="w-full border border-slate-300 rounded-lg p-2.5 outline-none focus:ring-2 focus:ring-[#1F1D1B] focus:border-[#1F1D1B] transition-all text-sm bg-slate-50"
                  />
                </div>
                <div className="grid grid-cols-1 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Departamento</label>
                    <input
                      type="text"
                      value={editFormData.destination_department}
                      onChange={(e) => setEditFormData({...editFormData, destination_department: e.target.value.toUpperCase()})}
                      className="w-full border border-slate-300 rounded-lg p-2.5 outline-none focus:ring-2 focus:ring-[#1F1D1B] focus:border-[#1F1D1B] transition-all text-sm bg-slate-50"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Provincia</label>
                    <input
                      type="text"
                      value={editFormData.destination_province}
                      onChange={(e) => setEditFormData({...editFormData, destination_province: e.target.value.toUpperCase()})}
                      className="w-full border border-slate-300 rounded-lg p-2.5 outline-none focus:ring-2 focus:ring-[#1F1D1B] focus:border-[#1F1D1B] transition-all text-sm bg-slate-50"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Distrito</label>
                    <input
                      type="text"
                      value={editFormData.destination_district}
                      onChange={(e) => setEditFormData({...editFormData, destination_district: e.target.value.toUpperCase()})}
                      className="w-full border border-slate-300 rounded-lg p-2.5 outline-none focus:ring-2 focus:ring-[#1F1D1B] focus:border-[#1F1D1B] transition-all text-sm bg-slate-50"
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-3 pt-4 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setIsEditModalOpen(false)}
              className="px-4 py-2 text-slate-600 font-medium hover:bg-slate-100 rounded-lg transition-colors"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-6 py-2 bg-[#1F1D1B] text-white font-medium rounded-lg hover:bg-[#45413D] transition-colors disabled:opacity-50 shadow-md"
            >
              {isSubmitting ? 'Guardando...' : editPartial ? 'Reintentar partida' : 'Guardar Cambios'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  )
}


