// Mensaje legible de cualquier error: los de Supabase (PostgrestError) no son Error de JavaScript y con String()
// se mostraban como «[object Object]».
export const errorMessage = (e: unknown) => (
  e instanceof Error ? e.message
    : typeof e === 'string' && e ? e
      : typeof e === 'object' && e && 'message' in e ? String((e as { message: unknown }).message)
        : 'Error inesperado'
)
