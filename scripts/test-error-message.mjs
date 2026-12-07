// errorMessage: los errores de Supabase (objetos con message) ya no se muestran como «[object Object]».
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { errorMessage } from '../src/lib/error-message.ts'

test('errorMessage da un texto legible para cada tipo de error', () => {
  assert.equal(errorMessage(new Error('falló')), 'falló')
  assert.equal(errorMessage({ code: 'PGRST202', message: 'Función no encontrada' }), 'Función no encontrada')
  assert.equal(errorMessage('sin conexión'), 'sin conexión')
  assert.equal(errorMessage({ code: 'X' }), 'Error inesperado')
  assert.equal(errorMessage(null), 'Error inesperado')
})
