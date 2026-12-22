"use client";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Boxes, Info, MapPin, MessageSquare, TriangleAlert, Truck, UserRound, Wallet, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { errorMessage } from "@/lib/caja";
import { usePermissions } from "@/hooks/usePermissions";
import {
  OUTSOURCING_SERVICES,
  OUTSOURCING_STEPS,
  outsourcingStepsDone,
  type OutsourcingService,
} from "@/lib/outsourcing";
const NEXT_ACTION = [
  "Complete la ficha y envíela a Compras con «Abrir / corregir ficha».",
  "Con la respuesta de Compras, arme la ruta en Programación y ruteo y confirme allí el gasto con su correo. Si prefiere adelantarlo, use «Asignar proveedor / recurso».",
  "Adjunte el correo de Compras con «Registrar confirmación de Compras».",
  "Arme la ruta con el recurso confirmado y, tras el cierre económico, finalice el servicio.",
  "Servicio ejecutado y cerrado.",
];
import {
  approvalGaps,
  gapLabel,
  mandatoryFields,
  RESOURCE_FIELDS,
  RESOURCE_STATES,
  type AssignedResource,
} from "@/lib/outsourcing-resources";
import { localDate, isoLima } from "@/lib/outsourcing-form";
import { cellDateTime } from "@/lib/table-format";
import { Modal } from "@/components/ui/modal";
import { PurchaseConfirmation } from "./PurchaseConfirmation";
const star = <span className="text-red-700" title="Obligatorio para confirmar"> *</span>;
const input = "w-full rounded-lg border border-slate-300 bg-white p-2 text-sm";
const button =
  "rounded-lg bg-[#1F1D1B] hover:bg-[#45413D] px-3 py-2 text-sm font-semibold text-white disabled:opacity-50";
type Supplier = {
  id: string;
  business_name: string;
  tax_id?: string;
  contact_name?: string;
  contact_phone?: string;
  contact_email?: string;
  category: string;
};
type Catalog = {
  id: string;
  supplier_id: string;
  [key: string]: string | number | boolean | null;
};
type Context = {
  outsourcing: { specification: Record<string, unknown>; revision: number;stage:number;review_status:string };
  requirements: { service: OutsourcingService; quantity: number }[];
  assignments: AssignedResource[];
  suppliers: Supplier[];
  vehicles: Catalog[];
  personnel: Catalog[];
};
// Categorías de proveedor que se ofrecen por servicio (subconjunto de las que acepta outsourcing_assignment_save).
const ALL_LOGISTIC = ["TRANSPORTE", "GRUA", "MONTACARGA", "ESTIBA", "SERVICIOS"];
const SERVICE_SUPPLIERS: Record<OutsourcingService, string[]> = {
  FLETE: ["TRANSPORTE"],
  MONTACARGAS: ["MONTACARGA"],
  GRUA: ["GRUA"],
  ESTIBA: ["ESTIBA"],
  STOCKA: ALL_LOGISTIC,
  OTROS: ALL_LOGISTIC,
};
// Agrupación de los campos del recurso en las tarjetas del modal.
const PERSON_KEYS = new Set(["driver", "document", "phone", "license", "license_category", "license_expiration", "driver_documents", "operator", "operator_document", "certificates", "responsible", "staff"]);
const ROUTE_KEYS = new Set(["origin", "destination", "stops", "location"]);
type QuickField = [string, string, string?];
const QUICK_SUPPLIER: QuickField[] = [
  ["tax_id", "RUC (11 dígitos)"],
  ["business_name", "Razón social"],
  ["contact_name", "Contacto"],
  ["contact_phone", "Teléfono", "tel"],
  ["contact_email", "Correo", "email"],
];
const QUICK_OPERATOR: QuickField[] = [
  ["full_name", "Nombre completo"],
  ["document_number", "Documento de identidad"],
  ["phone", "Teléfono", "tel"],
];
const QUICK_DRIVER: QuickField[] = [
  ...QUICK_OPERATOR,
  ["license_number", "Licencia"],
  ["license_expiration", "Vencimiento de licencia", "date"],
];
const empty = () => ({
  supplier_id: "",
  quantity: "1",
  starts_at: "",
  ends_at: "",
  quoted_amount: "",
  confirmed_amount: "",
  currency: "PEN",
  exchange_rate: "1",
  terms: "",
  resource: {} as Record<string, string>,
});
export function ResourceManager({
  parent,
  service,
  onChanged,
  onManaged,
}: {
  parent: string;
  service: OutsourcingService;
  onChanged: () => void;
  onManaged?: (value: boolean) => void;
}) {
  const db = useMemo(() => createClient(), []),
    { canWrite } = usePermissions();
  const [context, setContext] = useState<Context | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<AssignedResource | null | undefined>(
      undefined,
    ),
    [form, setForm] = useState(empty),
    [confirming, setConfirming] = useState<AssignedResource | null>(null),
    [reason, setReason] = useState(""),
    [ack, setAck] = useState(false),
    [quick, setQuick] = useState<{ kind: "supplier" | "person"; data: Record<string, string> } | null>(null),
    [personId, setPersonId] = useState("");
  const load = useCallback(async () => {
    const { data, error } = await db.rpc("outsourcing_assignment_context", {
      p_id: parent,
    });
    if (error) setError(errorMessage(error));
    else {
      setContext(data);
      onManaged?.(
        data.assignments.some((a: AssignedResource) => a.state !== "CANCELLED"),
      );
      setError("");
    }
    return error ? null : (data as Context);
  }, [db, parent, onManaged]);
  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);
  const assignments =
      context?.assignments.filter((a) => a.service === service) || [],
    supplier = context?.suppliers.find((s) => s.id === form.supplier_id);
  const suppliers = (context?.suppliers || []).filter(
      (s) => SERVICE_SUPPLIERS[service].includes(s.category) || s.id === form.supplier_id,
    ),
    people = (context?.personnel || []).filter((p) => p.supplier_id === form.supplier_id),
    personRole = service === "FLETE" ? "Conductor" : service === "ESTIBA" ? "Responsable" : "Operador";
  function selectSupplier(id: string) {
    setPersonId("");
    setQuick(null);
    setForm((f) => ({
      ...f,
      supplier_id: id,
      resource: { origin: f.resource.origin || "", destination: f.resource.destination || "" },
    }));
  }
  // Copia los datos del conductor u operador registrado a los campos del recurso según el servicio.
  function applyPerson(p: Catalog) {
    const text = (v: unknown) => (v == null ? "" : String(v));
    setPersonId(p.id);
    setForm((f) => ({
      ...f,
      resource: {
        ...f.resource,
        ...(service === "FLETE"
          ? { driver: text(p.full_name), document: text(p.document_number), phone: text(p.phone), license: text(p.license_number), license_expiration: text(p.license_expiration) }
          : service === "ESTIBA"
            ? { responsible: text(p.full_name) }
            : { operator: text(p.full_name), operator_document: text(p.document_number) }),
      },
    }));
  }
  // «Otros» no tiene tarjeta de persona: su responsable va con el recurso.
  const isPerson = (k: string) => service !== "OTROS" && PERSON_KEYS.has(k);
  const fields = RESOURCE_FIELDS[service],
    personFields = fields.filter(([k]) => isPerson(k)),
    routeFields = fields.filter(([k]) => ROUTE_KEYS.has(k)),
    unitFields = fields.filter(([k]) => !isPerson(k) && !ROUTE_KEYS.has(k));
  const card = (Icon: LucideIcon, title: string, body: ReactNode) => (
    <section className="min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
      <h3 className="flex items-center gap-2 font-semibold text-jrm-navy">
        <Icon className="h-5 w-5" aria-hidden /> {title}
      </h3>
      {body}
    </section>
  );
  const requested = service==='FLETE' ? context?.outsourcing.specification : (context?.outsourcing.specification.services as {kind:string;details?:Record<string,string>}[]|undefined)?.find(s=>s.kind===service)?.details;
  // Lo que impediría aprobar: del formulario abierto o de una asignación ya guardada.
  const gapsFor = (resource: Record<string, string>, startsAt: string, id?: string) =>
    approvalGaps(service, resource, requested, {
      startsAt,
      otherWeightKg: assignments
        .filter((a) => a.id !== id && a.state !== "CANCELLED")
        .reduce((sum, a) => sum + (Number(a.resource.cargo_weight_kg) || 0), 0),
    });
  const gaps = editing === undefined ? [] : gapsFor(form.resource, form.starts_at, editing?.id),
    // Los vacíos ya llevan asterisco; en el campo solo se explica el valor que no cumple.
    wrongValue = (key: string) => gaps.find((g) => g.key === key && g.message !== "Falta completar")?.message,
    mandatory = new Set(mandatoryFields(service, requested));
  const gapText = (list: ReturnType<typeof gapsFor>) => list.map((g) => gapLabel(service, g.key)).join(", ");
  // Números en dos columnas; textos largos ocupan el ancho de la tarjeta.
  const fieldGrid = (list: [string, string, string?][], wide = false) => (
    <div className="grid grid-cols-2 gap-2">
      {list.map(([key, label, type]) => (
        <label key={key} className={`text-sm ${wide || !["number", "date"].includes(type || "") ? "col-span-2" : ""}`}>
          {label}
          {mandatory.has(key) && star}
          <input
            className={`${input} ${wrongValue(key) ? "!border-amber-500 !bg-amber-50" : ""}`}
            aria-required={mandatory.has(key)}
            aria-invalid={!!wrongValue(key)}
            aria-describedby={wrongValue(key) ? `gap-${key}` : undefined}
            type={type || "text"}
            min={type === "number" ? "0" : undefined}
            step={type === "number" ? "any" : undefined}
            value={form.resource[key] || ""}
            onChange={(e) => setForm({ ...form, resource: { ...form.resource, [key]: e.target.value } })}
          />
          {wrongValue(key) && (
            <span id={`gap-${key}`} className="block text-xs text-amber-800">{wrongValue(key)}</span>
          )}
        </label>
      ))}
    </div>
  );
  async function register() {
    if (!quick) return;
    setBusy(true);
    try {
      const { data, error } = await db.rpc("outsourcing_quick_register", {
        p_service: service,
        p: quick.kind === "person" ? { ...quick.data, supplier_id: form.supplier_id } : quick.data,
      });
      if (error) throw error;
      const fresh = await load();
      if (quick.kind === "supplier") selectSupplier(data);
      else {
        const person = fresh?.personnel.find((p) => p.id === data);
        if (person) applyPerson(person);
      }
      setQuick(null);
      toast.success(quick.kind === "supplier" ? "Proveedor registrado y seleccionado" : `${personRole} registrado y asignado`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const required =
    context?.requirements.find((r) => r.service === service)?.quantity || 0;
  const assignable=context?.outsourcing.review_status==='ACTIVE'&&context.outsourcing.stage>0&&context.outsourcing.stage<6;
  const assigned = assignments
    .filter((a) => a.state !== "CANCELLED")
    .reduce((s, a) => s + Number(a.quantity), 0);
  function open(a: AssignedResource | null) {
    setEditing(a);
    setReason("");
    setAck(false);
    setQuick(null);
    setPersonId("");
    setForm(
      a
        ? {
            ...a,
            quantity: String(a.quantity),
            quoted_amount: String(a.quoted_amount),
            confirmed_amount:
              a.confirmed_amount == null ? "" : String(a.confirmed_amount),
            exchange_rate: String(a.exchange_rate),
            starts_at: localDate(a.starts_at),
            ends_at: localDate(a.ends_at),
          }
        : {
            ...empty(),
            starts_at: localDate(
              String(context?.outsourcing.specification.required_at || ""),
            ),
            resource: {
              origin: String(context?.outsourcing.specification.pickup || ""),
              destination: String(
                context?.outsourcing.specification.delivery || "",
              ),
            },
          },
    );
  }
  async function save() {
    setBusy(true);
    try {
      const { error } = editing?.dispatch_id
        ? await db.rpc("outsourcing_assignment_rectify", {
            p_id: editing.id,
            p_version: editing.version,
            p_resource: form.resource,
            p_note: reason,
            p_acknowledge: ack,
          })
        : await db.rpc("outsourcing_assignment_save", {
            p_parent: parent,
            p_service: service,
            p: {
              ...form,
              starts_at: isoLima(form.starts_at),
              ends_at: isoLima(form.ends_at),
            },
            p_id: editing?.id || null,
            p_version: editing?.version || null,
            p_reason: reason,
          });
      if (error) throw error;
      setEditing(undefined);
      await load();
      onChanged();
      toast.success("Asignación guardada; falta registrar la confirmación de Compras");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function act(a: AssignedResource, action: string) {
    const note = window.prompt("Sustento de la acción (mínimo 5 caracteres)");
    if (note === null) return;
    setBusy(true);
    try {
      const { error } = await db.rpc("outsourcing_assignment_action", {
        p_id: a.id,
        p_version: a.version,
        p_action: action,
        p_note: note,
      });
      if (error) throw error;
      await load();
      onChanged();
      toast.success("Estado actualizado");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function viewMail(path: string) {
    const { data, error } = await db.storage.from("outsourcing").createSignedUrl(path, 120);
    if (error) { toast.error(errorMessage(error)); return; }
    window.open(data.signedUrl, "_blank", "noopener,noreferrer");
  }
  if (error)
    return (
      <p role="alert" className="text-red-700">
        {error}
        <button onClick={() => void load()} className={button}>
          Reintentar
        </button>
      </p>
    );
  if (!context) return <p role="status">Cargando recursos…</p>;
  // Apoyos por hora o jornada: no se confirma un monto total; se acuerdan en la ruta y se liquidan en el cierre económico.
  if (service !== "FLETE" && !assignments.length)
    return (
      <section className="space-y-2 rounded-xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-950" aria-label="Costo del servicio de apoyo">
        <h3 className="font-semibold">{OUTSOURCING_SERVICES[service]} · el costo se liquida al cierre</h3>
        <p>Solicitado: {required}. Este servicio no necesita un monto total confirmado, porque el costo depende de lo que realmente se use.</p>
        <ol className="list-decimal space-y-1 pl-5">
          <li>Al armar la ruta, en «Servicios adicionales», registre proveedor, tarifa por hora (o jornada) y cantidad prevista. El total es un estimado.</li>
          <li>Después del servicio, registre las horas reales en el Cierre económico. Ahí se calcula el costo final.</li>
        </ol>
      </section>
    );
  const done = outsourcingStepsDone(context.outsourcing.stage, required, assignments);
  return (
    <>
    <ol className="grid grid-cols-4 gap-2" aria-label="Avance del servicio">
      {OUTSOURCING_STEPS.map((step, i) => (
        <li
          key={step}
          aria-current={i === done ? "step" : undefined}
          className={`rounded-lg border-t-4 px-2 py-1 text-xs ${i < done ? "border-emerald-500 bg-emerald-50 text-emerald-900" : i === done ? "border-[#1F1D1B] bg-[#F5F4F2] font-semibold text-[#1F1D1B]" : "border-slate-200 text-slate-500"}`}
        >
          {i + 1}. {step}
        </li>
      ))}
    </ol>
    {context.outsourcing.review_status !== "CANCELLED" && (
      <p className="text-sm"><strong>Siguiente acción:</strong> {NEXT_ACTION[done]}</p>
    )}
    <section
      className="space-y-3 rounded-xl border border-jrm-line bg-white p-4"
      aria-label="Asignaciones por proveedor"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-semibold">
            {OUTSOURCING_SERVICES[service]} · Recursos y proveedores
          </h3>
          <p className="text-sm">
            Solicitado: {required} · Asignado: {assigned} · Pendiente:{" "}
            {Math.max(0, required - assigned)}
          </p>
        </div>
        {canWrite("compras-tercerizaciones") && (
          <button
            className={button}
            disabled={busy || assigned >= required || !assignable}
            onClick={() => open(null)}
          >
            Asignar proveedor / recurso
          </button>
        )}
      </div>
      <p className="text-xs text-slate-600">
        La confirmación de Compras no reserva presupuesto. El compromiso se
        registra al programar la ruta. Cada unidad o equipo tiene su propia
        ficha.
      </p>
      {!assignments.length && (
        <p className="text-sm text-slate-500">Pendiente de proveedor.</p>
      )}
      {assignments.map((a) => (
        <article
          key={a.id}
          className="space-y-2 rounded-lg border bg-white p-3"
        >
          <div className="flex flex-wrap justify-between gap-2">
            <strong>
              {a.supplier_name} ·{" "}
              {a.resource.plate ||
                a.resource.equipment ||
                a.resource.responsible ||
                OUTSOURCING_SERVICES[a.service]}
            </strong>
            <span className="rounded-full bg-slate-100 px-2 text-sm">
              {RESOURCE_STATES[a.state]}
            </span>
          </div>
          <p className="text-sm">
            Cantidad {a.quantity} · {cellDateTime(a.starts_at)} —{" "}
            {cellDateTime(a.ends_at)} · {a.currency}{" "}
            {Number(a.confirmed_amount ?? a.quoted_amount).toFixed(2)}{" "}
            {a.confirmed_amount ? "confirmado" : "cotizado"}
          </p>
          <details>
            <summary className="cursor-pointer text-sm">
              Datos técnicos y condiciones
            </summary>
            <dl className="grid gap-2 py-2 text-sm md:grid-cols-2">
              {RESOURCE_FIELDS[a.service].map(([key, label]) => (
                <div key={key}>
                  <dt className="text-slate-500">{label}</dt>
                  <dd className="whitespace-pre-wrap">
                    {a.resource[key] || "—"}
                  </dd>
                </div>
              ))}
            </dl>
            <p className="whitespace-pre-wrap text-sm">{a.terms}</p>
          </details>
          {["DRAFT", "APPROVED"].includes(a.state) && gapsFor(a.resource, localDate(a.starts_at), a.id).length > 0 && (
            <p className="rounded-lg border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900">
              Antes de registrar la confirmación de Compras, revise: {gapText(gapsFor(a.resource, localDate(a.starts_at), a.id))}.
            </p>
          )}
          {["DRAFT", "APPROVED"].includes(a.state) && a.confirmed_amount == null && (
            <p className="text-sm text-amber-800">Falta el monto total confirmado por Compras.</p>
          )}
          {["CONFIRMED", "COMPLETED"].includes(a.state) && a.purchase_confirmation && (
            <p className="rounded-lg border border-emerald-200 bg-emerald-50 p-2 text-sm text-emerald-900">
              Compras confirmó por correo: {a.purchase_confirmation.by} · {cellDateTime(a.purchase_confirmation.at)}{" "}
              <button type="button" className="font-semibold text-[#1F5C99] hover:underline" onClick={() => void viewMail(a.purchase_confirmation!.evidence)}>
                Ver correo
              </button>
            </p>
          )}
          {a.dispatch_id && (
            <Link
              className="text-sm font-semibold text-[#1F5C99] hover:underline"
              href={`/torre-control?despacho=${a.dispatch_id}`}
            >
              Ver despacho vinculado
            </Link>
          )}
          <div className="flex flex-wrap gap-2">
            {(!a.dispatch_id || canWrite("despacho-aprobacion")) &&
              !["CANCELLED", "COMPLETED"].includes(a.state) &&
              canWrite("compras-tercerizaciones") && (
                <button
                  disabled={busy}
                  className={button}
                  onClick={() => open(a)}
                >
                  {a.dispatch_id ? "Rectificar recurso programado" : "Editar"}
                </button>
              )}
            {["DRAFT", "APPROVED"].includes(a.state) && canWrite("compras-tercerizaciones") && (
              <button
                disabled={busy || a.confirmed_amount == null || gapsFor(a.resource, localDate(a.starts_at), a.id).length > 0}
                className={button}
                onClick={() => setConfirming(a)}
              >
                Registrar confirmación de Compras
              </button>
            )}
            {a.state === "CONFIRMED" &&
              !a.dispatch_id &&
              canWrite("despacho") && (
                <Link className={button} href={`/despacho?asignacion=${a.id}`}>
                  Armar ruta con este recurso
                </Link>
              )}
            {a.state === "CONFIRMED" &&
              a.dispatch_id &&
              canWrite("cierre-economico") && (
                <button
                  disabled={busy}
                  className={button}
                  onClick={() => void act(a, "COMPLETE")}
                >
                  Finalizar tras cierre
                </button>
              )}
            {!["CANCELLED", "COMPLETED"].includes(a.state) &&
              canWrite("compras-tercerizaciones") && (
                <button
                  disabled={busy}
                  className="rounded-lg border px-3 py-2 text-sm text-red-700"
                  onClick={() => void act(a, "CANCEL")}
                >
                  Cancelar asignación
                </button>
              )}
          </div>
        </article>
      ))}
      {confirming && (
        <PurchaseConfirmation
          assignment={confirming}
          onClose={() => setConfirming(null)}
          onSaved={() => { setConfirming(null); void load(); onChanged(); }}
        />
      )}
      {editing !== undefined && (
        <Modal
          isOpen
          onClose={() => {
            if (!busy) setEditing(undefined);
          }}
          title={`${editing ? "Editar" : "Asignar"} ${OUTSOURCING_SERVICES[service]}`}
          maxWidth="max-w-7xl"
        >
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <div className="rounded-xl border border-jrm-line bg-[#F5F4F2] p-3">
              <dl className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
                <dt className="font-semibold text-jrm-navy">Requerimiento original · Cantidad {required}</dt>
                {RESOURCE_FIELDS[service]
                  .filter(([key]) => requested?.[key] != null && requested[key] !== "")
                  .map(([key, label]) => (
                    <div key={key}>
                      <dt className="text-xs text-slate-500">{label}</dt>
                      <dd className="font-semibold">{String(requested?.[key])}</dd>
                    </div>
                  ))}
              </dl>
              <p className="mt-2 flex items-center gap-1 text-xs text-slate-600">
                <Info className="h-4 w-4" aria-hidden /> Registre abajo las características ofrecidas por el proveedor. Al confirmar se verifican los mínimos técnicos.
              </p>
            </div>
            {quick && (
              <fieldset className="grid gap-3 rounded-lg border border-emerald-300 bg-emerald-50 p-3 sm:grid-cols-2 lg:grid-cols-3" onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void register(); } }}>
                <legend className="px-1 text-sm font-semibold">
                  {quick.kind === "supplier"
                    ? `Nuevo proveedor de ${OUTSOURCING_SERVICES[service].toLowerCase()}`
                    : `Nuevo ${personRole.toLowerCase()} de ${supplier?.business_name}`}
                </legend>
                {(quick.kind === "supplier" ? QUICK_SUPPLIER : service === "FLETE" ? QUICK_DRIVER : QUICK_OPERATOR).map(([key, label, type]) => (
                  <label key={key} className="text-sm">
                    {label}
                    <input
                      className={input}
                      type={type || "text"}
                      value={quick.data[key] || ""}
                      onChange={(e) => setQuick({ ...quick, data: { ...quick.data, [key]: e.target.value } })}
                    />
                  </label>
                ))}
                <div className="flex items-end gap-2">
                  <button type="button" disabled={busy} className={button} onClick={() => void register()}>
                    {busy ? "Registrando…" : "Registrar y usar"}
                  </button>
                  <button type="button" disabled={busy} className="rounded-lg border px-3 py-2 text-sm" onClick={() => setQuick(null)}>
                    Cancelar
                  </button>
                </div>
              </fieldset>
            )}
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
              {card(Truck, "Proveedor y disponibilidad", <>
                <label className="block text-sm">
                  Proveedor de {OUTSOURCING_SERVICES[service].toLowerCase()}{star}
                  <select
                    aria-label="Proveedor"
                    disabled={!!editing?.dispatch_id}
                    required
                    className={input}
                    value={form.supplier_id}
                    onChange={(e) => selectSupplier(e.target.value)}
                  >
                    <option value="">
                      {suppliers.length ? "Seleccione proveedor activo" : "Sin proveedores registrados: registre uno nuevo"}
                    </option>
                    {suppliers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.business_name} · {s.tax_id || "Sin RUC"}
                      </option>
                    ))}
                  </select>
                </label>
                {supplier && (
                  <p className="flex items-center gap-2 rounded-lg bg-slate-50 px-2 py-1 text-sm text-slate-600">
                    <UserRound className="h-4 w-4 shrink-0" aria-hidden />
                    {[supplier.contact_name, supplier.contact_phone, supplier.contact_email].filter(Boolean).join(" · ") || "Sin contacto registrado"}
                  </p>
                )}
                {!editing?.dispatch_id && (
                  <button type="button" className="text-sm font-semibold text-[#1F5C99] hover:underline" onClick={() => setQuick({ kind: "supplier", data: {} })}>
                    + Registrar proveedor nuevo
                  </button>
                )}
                <div className="grid grid-cols-[5rem_1fr] gap-2">
                  <label className="text-sm">
                    Cantidad{star}
                    <input
                      disabled={!!editing?.dispatch_id}
                      required
                      type="number"
                      min={service === "OTROS" ? "0.01" : "1"}
                      step={service === "OTROS" ? "any" : "1"}
                      max={["FLETE", "MONTACARGAS", "GRUA", "STOCKA"].includes(service) ? 1 : undefined}
                      className={input}
                      value={form.quantity}
                      onChange={(e) => setForm({ ...form, quantity: e.target.value })}
                    />
                  </label>
                  <label className="text-sm">
                    Inicio de disponibilidad (Lima){star}
                    <input
                      disabled={!!editing?.dispatch_id}
                      required
                      type="datetime-local"
                      className={input}
                      value={form.starts_at}
                      onChange={(e) => setForm({ ...form, starts_at: e.target.value })}
                    />
                  </label>
                </div>
                <label className="block text-sm">
                  Fin de disponibilidad (Lima){star}
                  <input
                    disabled={!!editing?.dispatch_id}
                    required
                    type="datetime-local"
                    className={input}
                    value={form.ends_at}
                    onChange={(e) => setForm({ ...form, ends_at: e.target.value })}
                  />
                </label>
                {service === "FLETE" && (
                  <label className="block text-sm">
                    Unidad del catálogo (opcional)
                    <select
                      className={input}
                      defaultValue=""
                      onChange={(e) => {
                        const v = context.vehicles.find((v) => v.id === e.target.value);
                        if (v) {
                          setForm((f) => ({
                            ...f,
                            resource: {
                              ...f.resource,
                              plate: String(v.plate || ""),
                              unit_type: String(v.unit_type || ""),
                              capacity_t: String(v.capacity_tons || ""),
                            },
                          }));
                          // La unidad hereda su conductor habitual registrado en el catálogo.
                          const driver = context.personnel.find((p) => p.id === v.personnel_id);
                          if (driver) applyPerson(driver);
                        }
                      }}
                    >
                      <option value="">Datos manuales / seleccione unidad</option>
                      {context.vehicles
                        .filter((v) => v.supplier_id === form.supplier_id)
                        .map((v) => (
                          <option key={v.id} value={v.id}>
                            {String(v.plate)}
                          </option>
                        ))}
                    </select>
                  </label>
                )}
              </>)}
              {card(Boxes, service === "FLETE" ? "Unidad y configuración" : service === "ESTIBA" ? "Servicio" : "Equipo", fieldGrid(unitFields))}
              {service !== "OTROS" && card(UserRound, `${personRole} y documentación`, <>
                <label className="block text-sm">
                  {personRole} del catálogo del proveedor
                  <select
                    className={input}
                    disabled={!form.supplier_id}
                    value={personId}
                    onChange={(e) => {
                      const v = context.personnel.find((p) => p.id === e.target.value);
                      if (v) applyPerson(v);
                      else setPersonId("");
                    }}
                  >
                    <option value="">
                      {!form.supplier_id
                        ? "Seleccione primero el proveedor"
                        : people.length
                          ? `Datos manuales / seleccione ${personRole.toLowerCase()}`
                          : `Sin ${personRole.toLowerCase()}es registrados: registre uno nuevo`}
                    </option>
                    {people.map((v) => (
                      <option key={v.id} value={v.id}>
                        {String(v.full_name)} · {String(v.document_number || "Sin documento")}
                      </option>
                    ))}
                  </select>
                </label>
                {form.supplier_id && !editing?.dispatch_id && (
                  <button type="button" className="text-sm font-semibold text-[#1F5C99] hover:underline" onClick={() => setQuick({ kind: "person", data: {} })}>
                    + Registrar {personRole.toLowerCase()} nuevo
                  </button>
                )}
                {fieldGrid(personFields)}
              </>)}
              {routeFields.length > 0 && card(MapPin, service === "FLETE" ? "Ruta, asignación y puntos" : "Lugar de operación", fieldGrid(routeFields, true))}
            </div>
            <label className="flex gap-2 text-sm">
              <input
                type="checkbox"
                checked={form.resource.documents_verified === "true"}
                onChange={(e) =>
                  setForm({
                    ...form,
                    resource: { ...form.resource, documents_verified: String(e.target.checked) },
                  })
                }
              />
              <span>Documentación revisada internamente y vigente para la atención. No implica consulta a una entidad externa.{star}</span>
            </label>
            <div className="grid gap-3 lg:grid-cols-[2fr_1fr]">
              <fieldset disabled={!!editing?.dispatch_id} className="grid gap-3 rounded-xl border p-3 sm:grid-cols-2 lg:grid-cols-4">
                <legend className="flex items-center gap-2 px-1 font-semibold text-jrm-navy">
                  <Wallet className="h-5 w-5" aria-hidden /> Acuerdo económico
                </legend>
                <label className="text-sm">
                  Moneda
                  <select
                    className={input}
                    value={form.currency}
                    onChange={(e) => setForm({ ...form, currency: e.target.value, exchange_rate: "1" })}
                  >
                    <option>PEN</option>
                    <option>USD</option>
                  </select>
                </label>
                <label className="text-sm">
                  Tipo de cambio a PEN{star}
                  <input
                    required
                    disabled={form.currency === "PEN"}
                    type="number"
                    min="0.001"
                    step="any"
                    className={input}
                    value={form.exchange_rate}
                    onChange={(e) => setForm({ ...form, exchange_rate: e.target.value })}
                  />
                </label>
                <label className="text-sm">
                  Monto total cotizado{star}
                  <input
                    required
                    className={input}
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={form.quoted_amount}
                    onChange={(e) => setForm({ ...form, quoted_amount: e.target.value })}
                  />
                </label>
                <label className="text-sm">
                  Monto total confirmado{star}
                  <input
                    className={input}
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={form.confirmed_amount}
                    onChange={(e) => setForm({ ...form, confirmed_amount: e.target.value })}
                  />
                </label>
                <label className="text-sm sm:col-span-2 lg:col-span-4">
                  Unidad de cobro, alcance, impuestos, inclusiones y exclusiones{star}
                  <textarea
                    required
                    minLength={5}
                    rows={2}
                    className={input}
                    value={form.terms}
                    onChange={(e) => setForm({ ...form, terms: e.target.value })}
                  />
                </label>
              </fieldset>
              <label className="flex flex-col rounded-xl border p-3 text-sm">
                <span className="flex items-center gap-2 font-semibold text-jrm-navy">
                  <MessageSquare className="h-5 w-5" aria-hidden /> Motivo de registro / cambio{star}
                </span>
                <textarea
                  required
                  minLength={5}
                  rows={4}
                  className={`${input} mt-2 flex-1`}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
            </div>
            {editing?.dispatch_id && (
              <label className="flex gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
                <input type="checkbox" required checked={ack} onChange={(e) => setAck(e.target.checked)} />
                Autorizo actualizar los datos operativos del despacho {editing.dispatch_id}. El cambio y su motivo quedarán en ambos historiales; no altera el costo aprobado.
              </label>
            )}
            <div role="status" className={`rounded-lg border p-3 text-sm ${gaps.length || !form.confirmed_amount ? "border-amber-300 bg-amber-50 text-amber-900" : "border-emerald-300 bg-emerald-50 text-emerald-900"}`}>
              {gaps.length || !form.confirmed_amount ? (
                <>
                  <strong>Puede guardar la cotización, pero todavía faltan datos.</strong>
                  {gaps.length > 0 && <p>Revise {gaps.length === 1 ? "1 dato" : `${gaps.length} datos`}: {gapText(gaps)}.</p>}
                  {!form.confirmed_amount && <p>Falta el monto total confirmado por Compras.</p>}
                </>
              ) : (
                <strong>Datos completos: ya puede registrar la confirmación de Compras.</strong>
              )}
              <p className="mt-1 text-xs">* Dato obligatorio. Al confirmar, el sistema también comprueba que la unidad y el conductor no estén ocupados.</p>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="flex flex-1 items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
                <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden />
                Editar un recurso confirmado obliga a registrar otra vez la confirmación de Compras. Los recursos ya programados deben rectificarse desde su despacho.
              </p>
              <div className="flex gap-2">
                <button type="button" disabled={busy} className="rounded-lg border px-4 py-2 text-sm" onClick={() => setEditing(undefined)}>
                  Cancelar
                </button>
                <button disabled={busy} className={button}>
                  {busy ? "Guardando…" : "Guardar asignación"}
                </button>
              </div>
            </div>
          </form>
        </Modal>
      )}
    </section>
    </>
  );
}
