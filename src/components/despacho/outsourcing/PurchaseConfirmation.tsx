"use client";
import { useMemo, useState, type FormEvent } from "react";
import { MailCheck } from "lucide-react";
import { toast } from "sonner";
import { Modal } from "@/components/ui/modal";
import { createClient } from "@/lib/supabase/client";
import { errorMessage } from "@/lib/caja";
import { cellDateTime } from "@/lib/table-format";
import { isoLima, localDate } from "@/lib/outsourcing-form";
import type { AssignedResource } from "@/lib/outsourcing-resources";

const input = "mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm";
const EXTENSION: Record<string, string> = { "application/pdf": "pdf", "image/png": "png", "image/jpeg": "jpg" };
const star = <span className="text-red-700" title="Obligatorio"> *</span>;

/** El supervisor registra la respuesta de Compras: el correo adjunto es el sustento de la aprobación. */
export function PurchaseConfirmation({ assignment: a, onClose, onSaved }: { assignment: AssignedResource; onClose: () => void; onSaved: () => void }) {
  const db = useMemo(() => createClient(), []);
  const [by, setBy] = useState(""), [at, setAt] = useState(""), [note, setNote] = useState("");
  const [file, setFile] = useState<File | null>(null), [busy, setBusy] = useState(false);
  // Si el registro falla después de subir el archivo, el reintento no lo sube otra vez.
  const [uploaded, setUploaded] = useState<{ file: File; path: string } | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      if (!file || !EXTENSION[file.type] || file.size > 10485760) throw new Error("Adjunte el correo de Compras: PDF, PNG o JPG de hasta 10 MB");
      if (Date.parse(isoLima(at)) > Date.now() + 5 * 60000) throw new Error("La fecha del correo no puede ser futura");
      let path = uploaded?.file === file ? uploaded.path : "";
      if (!path) {
        path = `${a.outsourcing_id}/${crypto.randomUUID()}.${EXTENSION[file.type]}`;
        const upload = await db.storage.from("outsourcing").upload(path, file);
        if (upload.error) throw upload.error;
        setUploaded({ file, path });
      }
      const { error } = await db.rpc("outsourcing_assignment_confirm_mail", {
        p_id: a.id, p_version: a.version, p_by: by, p_at: isoLima(at), p_evidence: path, p_note: note,
      });
      if (error) throw error;
      toast.success("Confirmación de Compras registrada. Ya puede armar la ruta.");
      onSaved();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal isOpen onClose={() => { if (!busy) onClose(); }} title="Registrar confirmación de Compras" maxWidth="max-w-xl">
      <form className="space-y-4" onSubmit={(e) => void submit(e)}>
        <div className="rounded-lg border border-jrm-line bg-[#F5F4F2] p-3 text-sm">
          <p className="font-semibold">{a.supplier_name}{a.resource.plate ? ` · ${a.resource.plate}` : ""}</p>
          <p>{a.currency} {Number(a.confirmed_amount).toFixed(2)} confirmado · {cellDateTime(a.starts_at)}</p>
          <p className="mt-1 text-xs text-slate-600">Compruebe que el proveedor y el monto sean los mismos del correo de Compras.</p>
        </div>
        <label className="block text-sm">Quién confirmó en Compras{star}
          <input required minLength={3} maxLength={120} className={input} value={by} onChange={(e) => setBy(e.target.value)} placeholder="Nombre y apellido" />
        </label>
        <label className="block text-sm">Fecha y hora del correo (Lima){star}
          <input required type="datetime-local" max={localDate(new Date().toISOString())} className={input} value={at} onChange={(e) => setAt(e.target.value)} />
        </label>
        <label className="block text-sm">Correo de Compras · PDF, PNG o JPG, máximo 10 MB{star}
          <input required type="file" accept="application/pdf,image/png,image/jpeg" className={input} onChange={(e) => setFile(e.target.files?.[0] || null)} />
          <span className="mt-1 block text-xs text-slate-600">En Outlook: Archivo → Imprimir → Guardar como PDF, o una captura donde se lean remitente, fecha, proveedor y monto.</span>
        </label>
        <label className="block text-sm">Observación (opcional)
          <textarea rows={2} maxLength={500} className={input} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <div className="flex justify-end gap-2">
          <button type="button" disabled={busy} className="rounded-lg border px-3 py-2 text-sm font-semibold" onClick={onClose}>Volver</button>
          <button disabled={busy} className="inline-flex items-center gap-2 rounded-lg bg-[#1F1D1B] px-3 py-2 text-sm font-semibold text-white hover:bg-[#45413D] disabled:opacity-50">
            <MailCheck className="h-4 w-4" aria-hidden /> {busy ? "Registrando…" : "Registrar confirmación"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
