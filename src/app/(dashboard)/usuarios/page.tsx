"use client"
import { SystemAdministration } from '@/components/admin/SystemAdministration'
import { PageHeader } from '@/components/ui/page-header'
import { DataTable } from '@/components/ui/data-table'

import { useState, useEffect, useCallback } from 'react'
import { Plus, User, Edit2, Search, Filter, Loader2, UserCheck, UserX, UserPlus } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { toast } from 'sonner'
import { UserFormModal, UserData } from '@/components/forms/UserFormModal'
import { usePagination } from '@/lib/use-pagination'
import { TablePagination } from '@/components/ui/table-pagination'

interface Profile extends Omit<UserData, 'password'> {
  id: string
  roles?: {
    id: string
    name: string
    permissions?: string[]
  }
}

interface Role {
  id: string
  name: string
}

// Registro público esperando aprobación: inactivo y sin rol (el administrador asigna el rol y luego activa)
const isPending = (user: Profile) => user.is_active === false && !user.roles?.id

function TmsUsuariosPage() {
  const [supabase] = useState(() => createClient())
  const [users, setUsers] = useState<Profile[]>([])
  const [roles, setRoles] = useState<Role[]>([])
  const [loading, setLoading] = useState(true)
  
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [editingUser, setEditingUser] = useState<UserData | null>(null)

  const [searchTerm, setSearchTerm] = useState('')
  const [showFilters, setShowFilters] = useState(false)
  const [filterStatus, setFilterStatus] = useState('TODOS')
  const filteredList = users.filter(item => {
    const query = searchTerm.trim().toLowerCase()
    const matchesSearch = !query || `${item.first_name} ${item.last_name}`.toLowerCase().includes(query) ||
      (item.username || '').toLowerCase().includes(query) || (item.document_number || '').includes(query)
    const matchesStatus = filterStatus === 'TODOS' ||
      (filterStatus === 'PENDIENTE' ? isPending(item) : filterStatus === 'ACTIVO' ? item.is_active === true : item.is_active === false)
    return matchesSearch && matchesStatus;
  });
  const pendingCount = users.filter(isPending).length

  const fetchData = useCallback(async () => {
    setLoading(true)
    try {
      // Fetch users
      const { data: usersData, error: usersError } = await supabase
        .from('profiles')
        .select('*, roles(id, name, permissions)')
        .order('created_at', { ascending: false })

      if (usersError) throw usersError

      // Fetch roles for the dropdown
      const { data: rolesData, error: rolesError } = await supabase
        .from('roles')
        .select('id, name')

      if (rolesError) throw rolesError

      setUsers(usersData || [])
      setRoles(rolesData || [])
    } catch (error: unknown) {
      toast.error('Error al cargar datos: ' + (error instanceof Error ? error.message : 'Error inesperado'))
    } finally {
      setLoading(false)
    }
  }, [supabase])

  useEffect(() => {
    // Load the external user directory after the client mounts.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchData()
  }, [fetchData])

  const handleEdit = (user: Profile) => {
    setEditingUser({
      id: user.id,
      first_name: user.first_name,
      last_name: user.last_name,
      username: user.username || '',
      document_number: user.document_number,
      phone: user.phone,
      area: user.area || '',
      role_id: user.roles?.id || '',
    })
    setIsModalOpen(true)
  }

  const openCreateModal = () => {
    setEditingUser(null)
    setIsModalOpen(true)
  }

  const toggleStatus = async (user: Profile) => {
    // Sin rol la cuenta entraría sin ningún módulo: primero se asigna el rol (p. ej. Solicitante de Transporte)
    if (!user.is_active && !user.roles?.id) {
      toast.error('Asigna un rol antes de activar la cuenta. Elige el rol y guarda; luego actívala.')
      handleEdit(user)
      return
    }
    try {
      const { error } = await supabase
        .from('profiles')
        .update({ is_active: !user.is_active })
        .eq('id', user.id)

      if (error) throw error
      
      toast.success(`Usuario ${!user.is_active ? 'activado' : 'desactivado'}`)
      await fetchData()
    } catch {
      toast.error('Error al actualizar estado.')
    }
  }

  const pg = usePagination(filteredList, 'usuarios', (user, c) => [`${user.first_name} ${user.last_name}`, user.username, user.document_number, user.phone, user.area, user.roles?.name || 'Sin rol', user.roles?.permissions?.length || null,
    user.is_active ? 'Activo' : isPending(user) ? 'Pendiente de aprobación' : 'Inactivo', null][c])
  return (
    <div className="space-y-3 max-w-7xl mx-auto">
      <PageHeader showTitle title="Usuarios" description="Gestión de personal y accesos" actions={<>
<button 
          onClick={openCreateModal}
          className="flex items-center gap-2 bg-[#1F1D1B] text-white px-4 py-2 rounded-lg font-medium hover:bg-[#45413D] transition-colors shadow-sm"
        >
          <Plus className="w-4 h-4" />
          Nuevo Usuario
        </button>
</>} />

      {pendingCount > 0 && (
        <div role="status" className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <UserPlus className="h-5 w-5 shrink-0" aria-hidden="true" />
          <p className="min-w-0 flex-1"><b>{pendingCount === 1 ? '1 registro espera aprobación.' : `${pendingCount} registros esperan aprobación.`}</b> Revisa sus datos y su área, asígnales un rol (las áreas que piden transporte usan «Solicitante de Transporte»; Administración de Contratos, «Administrador de Contratos») y actívalos.</p>
          <button type="button" onClick={() => { setFilterStatus('PENDIENTE'); setShowFilters(true) }} className="inline-flex min-h-10 items-center rounded-lg bg-[#1F1D1B] px-3 font-semibold text-white hover:bg-[#45413D]">Ver pendientes</button>
        </div>
      )}

            {/* Filtros y Búsqueda */}
      <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-4">
        <div className="flex flex-col md:flex-row gap-4 justify-between items-center">
          <div className="relative w-full md:w-96">
            <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
              <Search className="h-4 w-4 text-slate-400" />
            </div>
            <input
              type="text"
              placeholder="Buscar por nombre, email o DNI..."
              className="block w-full pl-10 pr-3 py-2 border border-slate-300 rounded-lg bg-slate-50 focus:bg-white focus:ring-2 focus:ring-[#1F1D1B] focus:border-transparent transition-colors sm:text-sm"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
          <button
            onClick={() => setShowFilters(!showFilters)}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg font-medium transition-colors border ${showFilters ? 'bg-slate-100 border-slate-300 text-slate-800' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}
          >
            <Filter className="w-4 h-4" />
            Filtros Avanzados
          </button>
        </div>
        {showFilters && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-4 pt-4 border-t border-slate-100">
            <div>
              <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1">Estado</label>
              <select
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-[#1F1D1B] outline-none"
                value={filterStatus}
                onChange={(e) => setFilterStatus(e.target.value)}
              >
                <option value="TODOS">Todos</option>
                <option value="PENDIENTE">Pendiente de aprobación</option>
                <option value="ACTIVO">Activo</option>
                <option value="INACTIVO">Inactivo</option>
              </select>
            </div>
          </div>
        )}
      </div>
      <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
        <div className="overflow-auto max-h-[calc(100vh-220px)]">
          <DataTable className="whitespace-nowrap w-full text-left border-collapse relative" onSortChange={pg.onSortChange}>
            <thead className="sticky top-0 z-10 shadow-[0_1px_0_0_#e2e8f0]">
              <tr className="bg-slate-50 text-slate-500 text-xs uppercase tracking-wider ">
                <th className="p-4 font-semibold">Usuario</th>
                <th className="p-4 font-semibold">Correo</th>
                <th className="p-4 font-semibold">Documento</th>
                <th className="p-4 font-semibold">Teléfono</th>
                <th className="p-4 font-semibold">Área</th>
                <th className="p-4 font-semibold">Rol</th>
                <th className="p-4 font-semibold">Permisos</th>
                <th className="p-4 font-semibold">Estado</th>
                <th className="p-4 font-semibold text-right">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={9} className="p-8 text-center text-slate-500">
                    <Loader2 className="w-6 h-6 animate-spin mx-auto mb-2" />
                    Cargando usuarios...
                  </td>
                </tr>
              ) : filteredList.length === 0 ? (
                <tr>
                  <td colSpan={9} className="p-8 text-center text-slate-500">
                    {users.length === 0 ? 'No hay usuarios registrados.' : 'No hay usuarios que coincidan con los filtros.'}
                  </td>
                </tr>
              ) : (
                pg.pageRows.map(user => (
                  <tr key={user.id} className="hover:bg-slate-50 transition-colors">
                    <td className="p-4">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-full bg-slate-200 flex items-center justify-center text-slate-500">
                          <User className="w-4 h-4" />
                        </div>
                        <span className="font-semibold text-slate-800">{user.first_name} {user.last_name}</span>
                      </div>
                      </td>
                      <td className="p-4 text-xs text-slate-500">{user.username || '—'}</td>
                    <td className="p-4 text-sm text-slate-600">{user.document_number}</td>
                    <td className="p-4 text-sm text-slate-600">{user.phone}</td>
                    <td className="p-4 text-sm text-slate-600">{user.area || '—'}</td>
                    <td className="p-4"><span className="text-sm font-medium text-slate-700 bg-slate-100 px-2 py-1 rounded">{user.roles?.name || 'Sin rol'}</span></td>
                    <td className="p-4">
                      {user.roles?.permissions?.length ? (
                        <div className="flex items-center gap-1" title={user.roles.permissions.join('\n')}>
                          {user.roles.permissions.slice(0, 2).map(p => (
                            <span key={p} className="bg-blue-50 text-blue-700 border border-blue-100 px-1.5 py-0.5 rounded text-[10px] uppercase font-semibold">{p}</span>
                          ))}
                          {user.roles.permissions.length > 2 && <span className="text-xs font-semibold text-slate-500">+{user.roles.permissions.length - 2} más</span>}
                        </div>
                      ) : '—'}
                    </td>
                    <td className="p-4">
                      <span className={`px-2 py-1 text-xs font-semibold rounded-md ${
                        user.is_active ? 'bg-green-100 text-green-700' : isPending(user) ? 'bg-amber-100 text-amber-800' : 'bg-red-100 text-red-700'
                      }`}>
                        {user.is_active ? 'Activo' : isPending(user) ? 'Pendiente de aprobación' : 'Inactivo'}
                      </span>
                    </td>
                    <td className="p-4 text-right">
                      <div className="flex justify-end gap-2">
                        <button 
                          onClick={() => handleEdit(user)}
                          title="Editar"
                          className="p-2 text-slate-400 hover:text-[#1F1D1B] transition-colors rounded hover:bg-blue-50"
                        >
                          <Edit2 className="w-4 h-4" />
                        </button>
                        <button 
                          onClick={() => toggleStatus(user)}
                          title={user.is_active ? 'Desactivar' : isPending(user) ? 'Asignar rol y activar' : 'Activar'}
                          className={`p-2 transition-colors rounded ${user.is_active ? 'text-slate-400 hover:text-red-600 hover:bg-red-50' : 'text-slate-400 hover:text-green-600 hover:bg-green-50'}`}
                        >
                          {user.is_active ? <UserX className="w-4 h-4" /> : <UserCheck className="w-4 h-4" />}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </DataTable>
          <TablePagination total={pg.total} page={pg.page} pageSize={pg.pageSize} onPageChange={pg.setPage} onPageSizeChange={pg.setPageSize} itemLabel="usuarios" compact />
        </div>
      </div>

      <UserFormModal 
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSuccess={() => fetchData()}
        editingUser={editingUser}
        roles={roles}
      />
    </div>
  )
}

export default function UsuariosPage() {
  return <SystemAdministration mode="users"><TmsUsuariosPage /></SystemAdministration>
}
