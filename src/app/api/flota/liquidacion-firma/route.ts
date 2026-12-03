import { NextResponse } from 'next/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'

// Firma del aprobador para el documento de liquidación de alquiler. El bucket «signatures» es privado y su lectura
// solo la tienen Usuarios/Mantenimiento; aquí el acceso lo decide lease_settlement_document con la sesión del usuario
// (sede y permisos de Flota o Caja), y la firma solo se entrega si la liquidación está APROBADA. Mismo dominio: el PDF
// (html-to-image) puede leerla sin CORS.
export async function GET(request: Request) {
  const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' }
  const id = new URL(request.url).searchParams.get('id') || ''
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return NextResponse.json({ error: 'Liquidación inválida' }, { status: 400, headers })

  const session = await createClient()
  const { data: { user } } = await session.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Inicie sesión' }, { status: 401, headers })
  const { data: doc } = await session.rpc('lease_settlement_document', { p_settlement_id: id })
  const url = doc?.success && doc.settlement?.status === 'APROBADA' ? String(doc.signature_url || '') : ''
  const path = decodeURIComponent(url.split('/signatures/')[1]?.split('?')[0] || '')
  if (!path || path.startsWith('/') || path.split('/').some(s => !s || s === '.' || s === '..')) return NextResponse.json({ error: 'Sin firma' }, { status: 404, headers })

  const key = process.env.SUPABASE_SERVICE_ROLE_KEY, base = process.env.NEXT_PUBLIC_SUPABASE_URL
  if (!key || !base) return NextResponse.json({ error: 'Configuración del servidor incompleta' }, { status: 500, headers })
  const admin = createAdminClient(base, key, { auth: { autoRefreshToken: false, persistSession: false } })
  const { data: file, error } = await admin.storage.from('signatures').download(path)
  if (error || !file) return NextResponse.json({ error: 'Firma no encontrada' }, { status: 404, headers })
  return new NextResponse(file, { headers: { ...headers, 'Content-Type': file.type || 'image/png' } })
}
