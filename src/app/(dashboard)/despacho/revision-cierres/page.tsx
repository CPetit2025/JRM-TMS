'use client'
import { Suspense } from 'react'
import { DocumentosPendientes } from '@/components/documentario/DocumentosPendientes'

/** «Pendientes» de Documentos y guías. Conserva la dirección de la antigua Revisión de cierres. */
export default function PendientesPage() {
  return <Suspense fallback={null}><DocumentosPendientes /></Suspense>
}
