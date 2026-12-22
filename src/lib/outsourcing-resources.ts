import type { OutsourcingService } from "./outsourcing";
export type AssignedResource = {
  id: string;
  outsourcing_id: string;
  service: OutsourcingService;
  supplier_id: string;
  supplier_name: string;
  quantity: number;
  resource: Record<string, string>;
  starts_at: string;
  ends_at: string;
  quoted_amount: number;
  confirmed_amount: number | null;
  currency: "PEN" | "USD";
  exchange_rate: number;
  amount_pen: number;
  terms: string;
  version: number;
  state: "DRAFT" | "APPROVED" | "CONFIRMED" | "CANCELLED" | "COMPLETED";
  dispatch_id: string | null;
  request_id?: string;
  request_number?: string;
  carrier_id?: string;
  /** Respuesta de Compras por correo, registrada por el supervisor (outsourcing_assignment_confirm_mail). */
  purchase_confirmation?: { by: string; at: string; evidence: string; note: string | null } | null;
};
export const RESOURCE_STATES = {
  DRAFT: "En gestión",
  APPROVED: "Aprobada",
  CONFIRMED: "Confirmada",
  CANCELLED: "Cancelada",
  COMPLETED: "Finalizada",
};
export const RESOURCE_FIELDS: Record<
  OutsourcingService,
  [string, string, string?][]
> = {
  FLETE: [
    ["plate", "Placa"],
    ["trailer", "Placa de semirremolque (si aplica)"],
    ["unit_type", "Tipo / configuración"],
    ["capacity_t", "Capacidad (t)", "number"],
    ["length_m", "Largo útil (m)", "number"],
    ["width_m", "Ancho útil (m)", "number"],
    ["height_m", "Alto útil (m)", "number"],
    ["cargo_weight_kg", "Peso asignado a esta unidad (kg)", "number"],
    ["volume_m3", "Volumen asignado (m³)", "number"],
    ["driver", "Conductor"],
    ["document", "Documento del conductor"],
    ["phone", "Teléfono"],
    ["license", "Licencia"],
    ["license_category", "Categoría de licencia"],
    ["license_expiration", "Vencimiento de licencia", "date"],
    ["vehicle_documents", "Documentación de unidad / vigencias"],
    ["driver_documents", "Documentación del conductor"],
    ["origin", "Origen"],
    ["destination", "Destino"],
    ["stops", "Puntos intermedios"],
  ],
  MONTACARGAS: [
    ["equipment", "Identificador / modelo del equipo"],
    ["capacity", "Capacidad (t)", "number"],
    ["height", "Altura de elevación (m)", "number"],
    ["operator", "Operador"],
    ["operator_document", "Documento del operador"],
    ["certificates", "Certificaciones y vigencias"],
    ["location", "Lugar de operación"],
  ],
  GRUA: [
    ["equipment", "Identificador / tipo de grúa"],
    ["capacity", "Capacidad nominal (t)", "number"],
    ["reach", "Alcance aprobado (m)", "number"],
    ["operator", "Operador"],
    ["operator_document", "Documento del operador"],
    ["certificates", "Certificaciones y vigencias"],
    ["location", "Lugar de maniobra"],
    [
      "maneuver_review",
      "Evaluación de maniobra: responsable, carga, radio, tabla de carga, accesorios y condiciones",
    ],
  ],
  STOCKA: [
    ["equipment", "Identificador / tipo de stocka"],
    ["capacity", "Capacidad (t)", "number"],
    ["operator", "Operador / responsable"],
    ["operator_document", "Documento del responsable"],
    ["certificates", "Documentación / inspección"],
    ["location", "Lugar de operación"],
  ],
  ESTIBA: [
    ["responsible", "Responsable del grupo"],
    ["staff", "Relación de personal (según requisitos de ingreso)"],
    ["activity", "Actividad"],
    ["location", "Lugar de trabajo"],
    ["safety", "EPP, inducciones y condiciones de seguridad"],
  ],
  OTROS: [
    ["description", "Descripción y características del recurso"],
    ["attributes", "Especificaciones adicionales"],
    ["location", "Lugar de atención"],
    ["responsible", "Responsable"],
  ],
};
/** Campos que outsourcing_assignment_validate exige para aprobar y confirmar. */
export const APPROVAL_FIELDS: Record<OutsourcingService, readonly string[]> = {
  FLETE: ["plate", "unit_type", "capacity_t", "length_m", "width_m", "height_m", "cargo_weight_kg", "driver", "document", "phone", "license", "license_category", "license_expiration", "vehicle_documents", "driver_documents", "origin", "destination"],
  MONTACARGAS: ["equipment", "capacity", "height", "operator", "operator_document", "certificates", "location"],
  GRUA: ["equipment", "capacity", "reach", "operator", "operator_document", "certificates", "location", "maneuver_review"],
  STOCKA: ["equipment", "capacity", "operator", "operator_document", "certificates", "location"],
  ESTIBA: ["responsible", "activity", "location", "safety"],
  OTROS: ["description"],
};
/** La altura del montacargas y el alcance de la grúa solo se exigen si la solicitud los pide. */
export const mandatoryFields = (service: OutsourcingService, requested: Record<string, unknown> | undefined) =>
  APPROVAL_FIELDS[service].filter((k) => !["MONTACARGAS.height", "GRUA.reach"].includes(`${service}.${k}`) || Number(requested?.[k]) > 0);
export type ApprovalGap = { key: string; message: string };
/**
 * Lo que impediría aprobar el recurso, con las mismas reglas de la base. No cubre lo que solo
 * ella puede comprobar: placa de flota propia, cruces de horario y despachos activos.
 */
export function approvalGaps(
  service: OutsourcingService,
  resource: Record<string, string>,
  requested: Record<string, unknown> | undefined,
  { startsAt = "", otherWeightKg = 0 }: { startsAt?: string; otherWeightKg?: number } = {},
): ApprovalGap[] {
  const text = (k: string) => String(resource[k] ?? "").trim(),
    num = (k: string) => Number(text(k)) || 0,
    min = (k: string) => Number(requested?.[k]) || 0,
    gaps: ApprovalGap[] = [],
    add = (key: string, message: string) => gaps.push({ key, message });
  for (const key of mandatoryFields(service, requested)) if (!text(key)) add(key, "Falta completar");
  const missing = new Set(gaps.map((g) => g.key)),
    check = (key: string, bad: boolean, message: string) => {
      if (!missing.has(key) && bad) add(key, message);
    },
    atLeast = (key: string) =>
      check(key, num(key) <= 0 || num(key) < min(key), min(key) ? `Mínimo solicitado: ${min(key)}` : "Debe ser mayor que cero");
  if (service === "FLETE") {
    const type = String((requested?.unit_type === "Otros" ? requested?.unit_other : requested?.unit_type) ?? "");
    check("plate", !/^[A-Za-z0-9-]{5,10}$/.test(text("plate")), "Solo letras, números y guion (5 a 10)");
    check("unit_type", text("unit_type").toLowerCase() !== type.toLowerCase(), `Debe coincidir con lo solicitado: ${type}`);
    ["capacity_t", "length_m", "width_m", "height_m"].forEach(atLeast);
    const weight = num("cargo_weight_kg");
    check("cargo_weight_kg", weight <= 0 || weight > num("capacity_t") * 1000, "Debe caber en la capacidad de la unidad");
    if (!gaps.some((g) => g.key === "cargo_weight_kg"))
      check("cargo_weight_kg", otherWeightKg + weight > min("cargo_weight_kg") * 1.01, `Supera la carga de la solicitud: ${min("cargo_weight_kg")} kg`);
    check("volume_m3", num("volume_m3") < 0 || num("volume_m3") > num("length_m") * num("width_m") * num("height_m"), "Excede el espacio útil");
    check("license_expiration", !!startsAt && text("license_expiration") < startsAt.slice(0, 10), "Licencia vencida para la fecha del servicio");
  } else if (["MONTACARGAS", "GRUA", "STOCKA"].includes(service)) {
    atLeast("capacity");
    if (service === "MONTACARGAS" && min("height")) atLeast("height");
    if (service === "GRUA") {
      check("reach", num("reach") < min("reach"), `Mínimo solicitado: ${min("reach")}`);
      check("maneuver_review", text("maneuver_review").length < 10, "Al menos 10 caracteres");
    }
  } else if (service === "OTROS") check("description", text("description").length < 5, "Al menos 5 caracteres");
  if (resource.documents_verified !== "true") add("documents_verified", "Marque la revisión documental");
  return gaps;
}
export const gapLabel = (service: OutsourcingService, key: string) =>
  key === "documents_verified"
    ? "Documentación revisada"
    : RESOURCE_FIELDS[service].find(([k]) => k === key)?.[1] || key;
