import type { ReactNode } from 'react'

/** Texto de una celda en una sola línea: si no entra se corta con «…» y el texto completo aparece al pasar el cursor. */
export function Cut({ children, title, max = 'max-w-56', className = '' }: { children: ReactNode; title?: string; max?: string; className?: string }) {
  return <span className={`block truncate ${max} ${className}`} title={title ?? (typeof children === 'string' ? children : undefined)}>{children}</span>
}
