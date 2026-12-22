// El aviso «falta para aprobar» del formulario debe coincidir con outsourcing_assignment_validate.
const assert = require("node:assert/strict"), fs = require("node:fs"), ts = require("typescript");
const { setupResources, id } = require("./fixtures/outsourcing-resources-setup.cjs");
const { spec, services } = require("./fixtures/outsourcing-wizard-data.cjs");
const mod = { exports: {} };
new Function("exports", "module", ts.transpileModule(fs.readFileSync("src/lib/outsourcing-resources.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(mod.exports, mod);
const { approvalGaps } = mod.exports;
const equipment = { equipment: "EQ-1", capacity: "20", operator: "Operador QA", operator_document: "12345678", certificates: "Vigentes", location: "Lima", documents_verified: "true" };
const complete = {
  FLETE: { plate: "ABC-123", unit_type: "Plataforma", capacity_t: "10", length_m: "10", width_m: "3", height_m: "4", cargo_weight_kg: "100", volume_m3: "2", driver: "Chofer QA", document: "12345678", phone: "999999999", license: "L12345678", license_category: "AIIIB", license_expiration: "2027-01-01", vehicle_documents: "SOAT", driver_documents: "Licencia", origin: "Lima", destination: "Callao", documents_verified: "true" },
  MONTACARGAS: { ...equipment, height: "5" },
  GRUA: { ...equipment, reach: "9", maneuver_review: "Radio y tabla de carga revisados" },
  STOCKA: equipment,
  ESTIBA: { responsible: "Jefe QA", activity: "Carga", location: "Lima", safety: "EPP", documents_verified: "true" },
  OTROS: { description: "Lonas de protección", documents_verified: "true" },
};
const wrong = {
  FLETE: [["plate", "A B"], ["unit_type", "Furgón"], ["unit_type", "PLATAFORMA"], ["capacity_t", "0.5"], ["length_m", "5"], ["width_m", "0"], ["cargo_weight_kg", "20000"], ["cargo_weight_kg", "201"], ["cargo_weight_kg", "203"], ["cargo_weight_kg", "0"], ["volume_m3", "121"], ["license_expiration", "2026-11-30"], ["license_expiration", "2026-12-01"]],
  MONTACARGAS: [["capacity", "1"], ["height", "3"]],
  GRUA: [["capacity", "9"], ["reach", "7"], ["maneuver_review", "corto"]],
  STOCKA: [["capacity", "0"], ["capacity", "0.5"]],
  ESTIBA: [],
  OTROS: [["description", "abc"]],
};
(async () => {
  const db = await setupResources();
  try {
    await db.exec(fs.readFileSync("supabase/migrations/20261228090003_outsourcing_service_only.sql", "utf8"));
    const starts = "2026-12-01T08:00:00-05:00", full = { ...spec, services, required_at: starts };
    const parent = (await db.query("SELECT outsourcing_save($1,$2) id", [id(2), full])).rows[0].id;
    await db.query("UPDATE transport_outsourcing SET stage=1 WHERE id=$1", [parent]);
    const row = (await db.query("SELECT outsourcing_assignment_save($1,'FLETE',$2,null,null,'Prueba de avisos') id", [parent, { supplier_id: id(4), quantity: 1, starts_at: starts, ends_at: "2026-12-01T20:00:00-05:00", quoted_amount: 500, confirmed_amount: 500, currency: "PEN", exchange_rate: 1, terms: "Servicio total", resource: complete.FLETE }])).rows[0].id;
    let cases = 0;
    for (const [service, base] of Object.entries(complete)) {
      const requested = service === "FLETE" ? full : services.find((s) => s.kind === service).details;
      const list = [[null, null], ...Object.keys(base).map((k) => [k, ""]), ...wrong[service]];
      for (const [key, value] of list) {
        const resource = key ? { ...base, [key]: value } : base;
        await db.query("UPDATE transport_outsourcing_assignments SET service=$2,resource=$3 WHERE id=$1", [row, service, resource]);
        let reason = "";
        try { await db.query("SELECT outsourcing_assignment_validate($1)", [row]); } catch (e) { reason = e.message; }
        const gaps = approvalGaps(service, resource, requested, { startsAt: "2026-12-01T08:00" });
        assert.equal(gaps.length > 0, reason !== "", `${service} ${key}=${value}: base «${reason}», formulario ${JSON.stringify(gaps)}`);
        if (gaps.length) assert.ok(gaps.some((g) => g.key === key), `${service}: el aviso debe señalar ${key}`);
        cases++;
      }
    }
    // Carga repartida entre varias unidades y límites opcionales de la solicitud.
    assert.equal(approvalGaps("FLETE", complete.FLETE, full, { otherWeightKg: 150 })[0].key, "cargo_weight_kg");
    assert.equal(approvalGaps("MONTACARGAS", { ...complete.MONTACARGAS, height: "" }, { capacity: "2" }).length, 0);
    assert.equal(approvalGaps("GRUA", { ...complete.GRUA, reach: "" }, { capacity: "2" }).length, 0);
    console.log(`PASS avisos de aprobación: ${cases} casos iguales a la base`);
  } finally { await db.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
