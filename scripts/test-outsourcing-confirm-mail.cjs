// Confirmación de Compras por correo: exige permiso, quién, fecha, adjunto, monto y datos completos.
const assert = require("node:assert/strict"), fs = require("node:fs");
const { setupResources, id } = require("./fixtures/outsourcing-resources-setup.cjs");
const { spec } = require("./fixtures/outsourcing-wizard-data.cjs");
(async () => {
  const db = await setupResources();
  try {
    await db.exec(fs.readFileSync("supabase/migrations/20261228090003_outsourcing_service_only.sql", "utf8"));
    await db.exec(`CREATE TABLE roles(name text,permissions jsonb); INSERT INTO roles VALUES('Supervisor de Transporte','["despacho:write"]'),('Supervisor de Despacho','["despacho:write"]')`);
    const patch = fs.readFileSync("onprem/parches/zz-tercerizaciones-confirmacion.sql", "utf8");
    await db.exec(patch); await db.exec(patch);
    const roles = (await db.query("SELECT name,permissions FROM roles ORDER BY name")).rows;
    assert.deepEqual(roles.map((r) => r.permissions), [["despacho:write"], ["despacho:write", "compras-tercerizaciones:write"]]);
    const starts = "2026-12-01T08:00:00-05:00";
    const parent = (await db.query("SELECT outsourcing_save($1,$2) id", [id(2), { ...spec, services: [], unit_count: "1", required_at: starts }])).rows[0].id;
    await db.query("UPDATE transport_outsourcing SET stage=1 WHERE id=$1", [parent]);
    const resource = { plate: "ABC-123", unit_type: "Plataforma", capacity_t: "10", length_m: "10", width_m: "3", height_m: "4", cargo_weight_kg: "100", driver: "Chofer QA", document: "12345678", phone: "999999999", license: "L12345678", license_category: "AIIIB", license_expiration: "2027-01-01", vehicle_documents: "SOAT", driver_documents: "Licencia", origin: "Lima", destination: "Callao", documents_verified: "true" };
    const data = { supplier_id: id(4), quantity: 1, starts_at: starts, ends_at: "2026-12-01T20:00:00-05:00", quoted_amount: 500, confirmed_amount: "", currency: "PEN", exchange_rate: 1, terms: "Servicio total", resource: { ...resource, driver: "" } };
    const as = (p) => db.query("SELECT set_config('test.permission',$1,false)", [p]);
    await as("compras-tercerizaciones");
    const save = async (p, a = null) => (await db.query("SELECT outsourcing_assignment_save($1,'FLETE',$2,$3,$4,'Prueba correo') id", [parent, p, a, a ? (await get(a)).version : null])).rows[0].id;
    const get = async (a) => (await db.query("SELECT * FROM transport_outsourcing_assignments WHERE id=$1", [a])).rows[0];
    const mail = `${parent}/correo.pdf`, foreign = `${id(99)}/correo.pdf`;
    await db.query("INSERT INTO storage.objects VALUES('outsourcing',$1),('outsourcing',$2)", [mail, foreign]);
    const at = new Date(Date.now() - 3600000).toISOString();
    const confirm = async (a, over = {}) => { const p = { version: (await get(a)).version, by: "Compras QA", at, path: mail, note: null, ...over }; return db.query("SELECT outsourcing_assignment_confirm_mail($1,$2,$3,$4,$5,$6)", [a, p.version, p.by, p.at, p.path, p.note]); };
    const a = await save(data);
    await assert.rejects(confirm(a), /monto confirmado/);
    await save({ ...data, confirmed_amount: 480 }, a);
    await assert.rejects(confirm(a), /complete driver/);
    await save({ ...data, confirmed_amount: 480, resource }, a);
    await assert.rejects(confirm(a, { by: " " }), /quién confirmó/);
    await assert.rejects(confirm(a, { at: null }), /fecha/);
    await assert.rejects(confirm(a, { at: new Date(Date.now() + 86400000).toISOString() }), /futura/);
    await assert.rejects(confirm(a, { path: null }), /Adjunte/);
    await assert.rejects(confirm(a, { path: `${parent}/no-existe.pdf` }), /Adjunte/);
    await assert.rejects(confirm(a, { path: foreign }), /Adjunte/);
    await assert.rejects(confirm(a, { version: 999 }), /cambió/);
    await as("despacho"); await assert.rejects(confirm(a), /Sin permiso/);
    await as("compras-tercerizaciones");
    await assert.rejects(db.query("SELECT outsourcing_assignment_action($1,$2,'APPROVE','Sin correo')", [a, (await get(a)).version]), /Sin permiso/);
    assert.equal((await get(a)).state, "DRAFT");
    await confirm(a, { note: "Incluye peajes" });
    const done = await get(a);
    assert.equal(done.state, "CONFIRMED"); assert.equal(done.confirmed_by, id(1)); assert.equal(done.purchase_confirmation.evidence, mail);
    const event = (await db.query("SELECT * FROM transport_outsourcing_events WHERE snapshot->>'action'='RESOURCE_CONFIRM_MAIL'")).rows;
    assert.equal(event.length, 1); assert.equal(event[0].evidence, mail); assert.match(event[0].note, /Compras QA.*Incluye peajes/);
    await assert.rejects(confirm(a), /ya fue confirmada/);
    // Cambiar el precio después de confirmar obliga a una confirmación nueva.
    await save({ ...data, confirmed_amount: 600, resource }, a);
    assert.equal((await get(a)).state, "DRAFT");
    await confirm(a); assert.equal((await get(a)).state, "CONFIRMED");
    console.log("PASS confirmación de Compras por correo");
  } finally { await db.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
