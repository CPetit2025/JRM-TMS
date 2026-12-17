'use client'
import { GuiasPanel } from '@/components/documentario/GuiasPanel'

/** Guías y retorno documentario (on-prem): reemplaza el Excel «DESPACHOS» del Asistente Documentario.
 *  Contrato: docs/onprem/guias-documentarias.md. Acceso: opción del menú con permiso 'documentario'. */
export default function GuiasRetornoPage() {
  return <GuiasPanel />
}
