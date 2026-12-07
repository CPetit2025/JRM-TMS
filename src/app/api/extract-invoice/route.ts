import { NextResponse } from 'next/server'
import { GoogleGenerativeAI } from '@google/generative-ai'
import { getAiIdentity, reserveAiRequest } from '@/lib/ai/auth'
import { writeAiAudit } from '@/lib/ai/audit'

export const runtime = 'nodejs'

export async function POST(request: Request) {
  const identity = await getAiIdentity()
  if (!identity) return NextResponse.json({ error: 'Sesión no autorizada.' }, { status: 401 })

  const staffAllowed = ['caja-gastos', 'mantenimiento-ot', 'caja-liquidaciones']
    .some(module => identity.canRead(module))
  let driverAllowed = false
  if (identity.employeeType === 'CONDUCTOR') {
    const { data: driver } = await identity.supabase.from('drivers')
      .select('id').eq('profile_id', identity.userId).eq('is_active', true).maybeSingle()
    driverAllowed = Boolean(driver)
  }
  if (!staffAllowed && !driverAllowed) {
    return NextResponse.json({ error: 'Sin permiso para analizar comprobantes.' }, { status: 403 })
  }

  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey || !process.env.SUPABASE_SERVICE_ROLE_KEY) return NextResponse.json({ error: 'La lectura automática de comprobantes no está configurada.' }, { status: 503 })

  const modelName = process.env.GEMINI_OCR_MODEL || 'gemini-1.5-flash'
  let reserved = false
  let recorded = false
  let inputTokens = 0
  let outputTokens = 0

  try {
    const formData = await request.formData()
    const file = formData.get('file')
    if (!(file instanceof File) || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 5_000_000) {
      return NextResponse.json({ error: 'Envía una imagen JPG, PNG o WebP de hasta 5 MB.' }, { status: 400 })
    }
    if (!await reserveAiRequest(identity.supabase, 'ocr')) {
      return NextResponse.json({ error: 'Límite de lecturas alcanzado. Intenta más tarde.' }, { status: 429 })
    }
    reserved = true

    const image = Buffer.from(await file.arrayBuffer()).toString('base64')
    const prompt = 'Extrae de este comprobante un JSON con supplier_name, supplier_ruc, document_type, document_number, amount (número) y description. No incluyas texto adicional.'
    let content: string
    const model = new GoogleGenerativeAI(apiKey).getGenerativeModel({ model: modelName })
    const result = await model.generateContent([prompt, { inlineData: { data: image, mimeType: file.type } }])
    content = result.response.text()
    inputTokens = result.response.usageMetadata?.promptTokenCount || 0
    outputTokens = result.response.usageMetadata?.candidatesTokenCount || 0
    const parsed = JSON.parse(content.replace(/^```(?:json)?|```$/g, '').trim())
    await writeAiAudit({ user_id: identity.userId, scope: 'ocr', model: modelName,
      input_tokens: inputTokens, output_tokens: outputTokens, status: 'completed' })
    recorded = true
    return NextResponse.json(parsed, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    console.error('Error al leer el comprobante:', error)
    if (reserved && !recorded) await writeAiAudit({ user_id: identity.userId, scope: 'ocr',
      model: modelName, input_tokens: inputTokens, output_tokens: outputTokens, status: 'failed' })
      .catch(auditError => console.error('No se pudo auditar OCR:', auditError))
    return NextResponse.json({ error: 'No se pudo procesar el comprobante.' }, { status: 500 })
  }
}
