/**
 * BC2 · HC por registro (M32, ADR-046) · R-EXP (W2). Exports y documentos compartidos, lecturas R10-R16 de
 * bc-design-hcr §0.1, con la matriz de 15 actores (`tests/integration/hcr-matrix-harness.ts`). Corre en `test:integration`
 * (kinesoft_app, RLS), `:owner` (BYPASSRLS = prod) y `:service`.
 *
 * C-HCR8 (literal): «El export completo del consultorio (AUDIT §5.50) incluye **toda** la HC, más grants, resúmenes y
 * confirmaciones. Los exports por paciente o por ficha y la impresión incluyen solo lo visible para quien los pide.»
 *
 * Se llaman los símbolos REALES (las rutas GET de descarga y del export completo, las actions de compartir/revocar, la
 * entrega por mail y por WhatsApp). Solo se reemplaza la sesión (cookie + token de Supabase, para la 2FA del Titular), el
 * transporte del mail, la red de Meta (simulador) y un ESPÍA del render del PDF que delega en el real (guarda el documento
 * armado para escanearlo además del texto del PDF).
 *
 *   [HCR-R-EXP1] R10 ficha (PDF): 200 solo a quien ve la raíz (autor, atajo, grant NOTE; el custodio la del que se fue),
 *                con la raíz y su enmienda; el resto (Titular, co-titular, a cargo, «todo el consultorio», turno, equipo
 *                del plan…) 404 sin un byte ni audit. ⛔ = el centinela no está en la respuesta, el documento ni el PDF.
 *   [HCR-R-EXP2] R11 HC completa (PDF) = [HCR-T3] por paciente: 200 a quien tiene la puerta de datos, con SOLO las raíces
 *                visibles (y sus enmiendas); el conteo del audit es de lo visible. Los no clínicos → 404.
 *   [HCR-R-EXP3] R12/R13 compartir con el paciente y dejar de compartir: solo el autor de la raíz o su custodio
 *                (HCR-K-CAP-H2, C-HCR5); quien la ve por un grant → «no tenés acceso»; quien no la ve → «no encontramos».
 *                El snapshot lleva solo la ficha pedida (raíz + enmiendas), ningún centinela ajeno.
 *   [HCR-R-EXP4] R14 aviso por mail: no sale si la raíz no es visible para quien pide; sin centinela en el mail.
 *   [HCR-R-EXP5] R15 WhatsApp: con la raíz no visible para quien pide no hay audit, ni cola, ni mensaje.
 *   [HCR-T1]     R16 export completo: el Titular baja TODA la HC (los 24 centinelas), los grants (vivos), los resúmenes, las
 *                confirmaciones del suplente, el autor de los archivos y las indicaciones de ejercicios (sin el link).
 *   [HCR-T2]     el Titular SIN agenda (en la app no ve HC) baja el export completo; con la 2FA pendiente → 401 sin datos;
 *                el resto del equipo → 403 sin datos.
 */
const tok = vi.hoisted(() => ({ claims: null as null | { session_id: string; aal: string } }));
vi.mock("@/lib/supabase/server", async () => {
  const { currentTestUser } = await import("@/tests/helpers/actor");
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const token = (): string | null => {
    const u = currentTestUser();
    if (!u || !tok.claims) return null;
    const payload = {
      sub: u.id,
      email: u.email,
      role: "authenticated",
      aud: "authenticated",
      exp: Math.floor(Date.now() / 1000) + 3600,
      ...tok.claims,
    };
    return `${b64({ alg: "HS256", typ: "JWT" })}.${b64(payload)}.firma-que-verifica-gotrue`;
  };
  return {
    getSupabaseServerClient: () => ({
      auth: {
        getSession: async () => {
          const t = token();
          if (!t) throw new Error("sin getSession");
          return { data: { session: { access_token: t } }, error: null };
        },
        getUser: async () => ({ data: { user: currentTestUser() }, error: null }),
        getClaims: async () => ({ data: null, error: { message: "sin JWKS" } }),
      },
    }),
  };
});

/** Espía del render (delega en el real): el documento armado es lo que se escanea además del texto del PDF. */
const fx = vi.hoisted(() => ({ lastDoc: null as unknown }));
vi.mock("@/lib/hc-pdf/render-internal", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/hc-pdf/render-internal")>();
  return {
    ...real,
    renderHcPdf: async (...args: Parameters<typeof real.renderHcPdf>) => {
      fx.lastDoc = args[0];
      return real.renderHcPdf(...args);
    },
  };
});

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// [CZ-EXP] Desde CZ (ZA-8 de BC2) la ruta del export pide la 2FA prendida y el step-up (`requireStepUp`). Este archivo
// prueba otra cosa (qué HC trae el export y a quién se le niega); el corte real del step-up se prueba en tests/integration/cz-exp.test.ts. Se reemplaza la
// dependencia, no la ruta bajo test (molde de tenant-export.test.ts y ct-k1-co-owner.test.ts).
vi.mock("@/lib/two-factor-step-up", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/two-factor-step-up")>()),
  requireStepUp: async () => {},
}));
import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import type { PrismaClient } from "@prisma/client";
import { GET as getFicha } from "@/app/api/pacientes/[id]/fichas/[noteId]/[format]/route";
import { GET as getRecord } from "@/app/api/pacientes/[id]/historia-clinica/[format]/route";
import { GET as exportTenant } from "@/app/api/consultorio/export/route";
import { revokePatientDocument, shareClinicalNoteWithPatient } from "@/lib/patient-documents";
import { PATIENT_DOCUMENT_COPY as C } from "@/lib/patient-documents-types";
import { deliverPatientDocument } from "@/lib/patient-documents-delivery-internal";
import { deliverDocumentWhatsApp } from "@/lib/whatsapp/document-internal";
import { loadClinicalScope } from "@/lib/clinical-visibility-internal";
import type { ClinicalScope } from "@/lib/clinical-visibility-types";
import { __setEmailTransportForTests, type SendEmailInput } from "@/lib/email";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { runWithRls } from "@/lib/rls";
import { getActor } from "@/lib/session";
import { __setHcrBookingDataAccessForTests } from "@/lib/visibility";
import { TWO_FACTOR_COOKIE } from "@/lib/two-factor-cookie";
import { WA_CONSENT_VERSION } from "@/lib/whatsapp/types";
import { pdfPlainText } from "@/tests/helpers/pdf-text";
import { connectFakeWhatsApp, installFakeGraph } from "@/tests/helpers/whatsapp-fake";
import { ownerClient, sweepOrphanTestTenants, uniqueSuffix } from "@/tests/helpers/tenant-factory";
import {
  HCR_ACTORS,
  HCR_RECORDS,
  createHcrMatrix,
  hcrExpectVisible,
  hcrLeaked,
  hcrMissing,
  hcrSentinel,
  type HcrActor,
  type HcrMatrix,
  type HcrRecord,
} from "@/tests/integration/hcr-matrix-harness";

const RUN = process.env.INTEGRATION === "1";

/**
 * Quién pasa la puerta de DATOS de la HC del paciente de la matriz (`clinicalNoteGateInTx.canRead` = `clinical.read` +
 * `full`, C-HCR1) con la ampliación por turno prendida: profesionales con turno, grant, a cargo, Titular/co-titular que
 * atienden y «todo el consultorio». El suplente no (sus sesiones no son turnos ni grants); los no clínicos tampoco.
 * Pasar la puerta NO abre la HC ajena: lo que sale lo decide el scope (C-HCR2).
 */
const DATA_READERS: readonly HcrActor[] = [
  "author",
  "recordGrantee",
  "shortcut",
  "bookingOnly",
  "assigned",
  "owner",
  "coOwner",
  "sharedView",
  "custodian",
  "planTeam",
];

/** Las raíces de la matriz sobre el paciente, con lo que muestra la descarga de cada una (la enmienda hereda). */
const FICHAS: ReadonlyArray<{ key: HcrRecord; shows: readonly HcrRecord[] }> = [
  { key: "root-author", shows: ["root-author", "amendment-author"] },
  { key: "rootb-author", shows: ["rootb-author"] },
  { key: "root-departed", shows: ["root-departed"] },
];
const RECORD_SHOWS: readonly HcrRecord[] = ["root-author", "amendment-author", "rootb-author", "root-departed"];

describe.skipIf(!RUN)("[HCR-R-EXP] exports y documentos compartidos por registro (R-EXP)", () => {
  let db: PrismaClient;
  let m: HcrMatrix;
  const mails: SendEmailInput[] = [];
  let portalUserId: string | null = null;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    m = await createHcrMatrix(db);
    // El estado objetivo de W2 (lo prende el integrador): sin la ampliación por turno el autor no tiene datos `full`
    // sobre un paciente que no está a su cargo y no podría ni bajar lo suyo.
    __setHcrBookingDataAccessForTests(true);
    __setEmailTransportForTests(async (i) => {
      mails.push(i);
      return { ok: true, transport: "resend", providerId: `fake-${mails.length}` };
    });
  }, 120_000);

  afterAll(async () => {
    __setHcrBookingDataAccessForTests(null);
    __setEmailTransportForTests(null);
    tok.claims = null;
    if (m) await m.cleanup();
    if (db) {
      if (portalUserId) await db.userProfile.deleteMany({ where: { id: portalUserId } });
      await db.$disconnect();
    }
  });

  afterEach(() => {
    tok.claims = null;
    cookies().delete(TWO_FACTOR_COOKIE);
  });

  async function as(a: HcrActor) {
    __rateLimitInternals.reset();
    fx.lastDoc = null;
    await m.asActor(a);
  }

  const fichaUrl = (pid: string, nid: string, format: string) =>
    getFicha(new Request(`http://localhost:3000/api/pacientes/${pid}/fichas/${nid}/${format}`), { params: { id: pid, noteId: nid, format } });
  const recordUrl = (pid: string) =>
    getRecord(new Request(`http://localhost:3000/api/pacientes/${pid}/historia-clinica/pdf`), { params: { id: pid, format: "pdf" } });

  /** Todo lo que salió de una descarga: estado, cuerpo (texto del PDF si es PDF) y el documento armado. */
  async function payloadOf(res: Response): Promise<string> {
    const bytes = new Uint8Array(await res.arrayBuffer());
    const isPdf = new TextDecoder().decode(bytes.slice(0, 5)) === "%PDF-";
    const body = isPdf ? pdfPlainText(bytes) : new TextDecoder().decode(bytes);
    return JSON.stringify({ status: res.status, disposition: res.headers.get("content-disposition"), body, doc: fx.lastDoc });
  }

  const downloads = (actorId: string, action: string) =>
    db.auditEvent.findMany({ where: { tenantId: m.tenantId, actorId, action }, select: { payload: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });

  async function scopeOf(a: HcrActor): Promise<ClinicalScope> {
    await m.asActor(a);
    const actor = await getActor();
    return runWithRls(m.tenantId, (tx) => loadClinicalScope(tx, actor, [m.patientId]));
  }

  // ── R10 · ficha suelta ──────────────────────────────────────────────────────────────────────────────────────────

  it("[HCR-R-EXP1] R10 ficha en PDF: 200 solo a quien ve la raíz (con su enmienda); el resto 404 sin bytes ni audit; ningún centinela ajeno", async () => {
    for (const a of HCR_ACTORS) {
      for (const f of FICHAS) {
        await as(a);
        const before = (await downloads(m.actors[a].userId, "clinicalNote.download")).length;
        const res = await fichaUrl(m.patientId, m.records[f.key].id, "pdf");
        const visible = hcrExpectVisible(a, f.key);
        const expected = a === "support" ? 403 : visible ? 200 : 404;
        expect(res.status, `${a} × ${f.key}`).toBe(expected);
        const payload = await payloadOf(res);
        expect(hcrLeaked(a, payload), `${a} × ${f.key}`).toEqual([]);
        expect(hcrMissing(a, payload, visible ? f.shows : []), `${a} × ${f.key}`).toEqual([]);
        const after = await downloads(m.actors[a].userId, "clinicalNote.download");
        expect(after.length - before, `${a} × ${f.key} audit`).toBe(visible ? 1 : 0);
      }
    }
  }, 180_000);

  it("[HCR-R-EXP1b] R10 Word: la ficha ajena da 404 también en .docx (Titular, a cargo, «todo el consultorio»); el autor la baja", async () => {
    for (const a of ["owner", "assigned", "sharedView", "coOwner"] as const) {
      await as(a);
      const res = await fichaUrl(m.patientId, m.records["root-author"].id, "docx");
      expect(res.status, a).toBe(404);
      expect(hcrLeaked(a, await payloadOf(res))).toEqual([]);
    }
    await as("author");
    const ok = await fichaUrl(m.patientId, m.records["root-author"].id, "docx");
    expect(ok.status).toBe(200);
    expect(Array.from(new Uint8Array(await ok.arrayBuffer()).slice(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
  }, 60_000);

  // ── R11 · HC completa por paciente ([HCR-T3]) ───────────────────────────────────────────────────────────────────

  it("[HCR-R-EXP2] [HCR-T3] R11 HC completa: solo las raíces visibles (con enmiendas) y el conteo del audit es de lo visible; no clínicos 404/403", async () => {
    for (const a of HCR_ACTORS) {
      await as(a);
      const res = await recordUrl(m.patientId);
      const reader = DATA_READERS.includes(a);
      expect(res.status, a).toBe(a === "support" ? 403 : reader ? 200 : 404);
      const payload = await payloadOf(res);
      expect(hcrLeaked(a, payload), a).toEqual([]);
      expect(hcrMissing(a, payload, reader ? RECORD_SHOWS : []), a).toEqual([]);
      // Nunca la raíz del OTRO paciente (los grants y la custodia son por paciente).
      expect(payload).not.toContain(hcrSentinel("rootx-author"));
      if (reader) {
        const roots = FICHAS.filter((f) => hcrExpectVisible(a, f.key)).length;
        const ev = await downloads(m.actors[a].userId, "clinicalRecord.download");
        expect(ev.at(-1)?.payload, a).toMatchObject({ format: "pdf", count: roots, truncated: false });
        expect(JSON.stringify(ev.at(-1)?.payload)).not.toContain("HCR-SENTINEL");
      }
    }
  }, 180_000);

  // ── R14 · aviso por mail ────────────────────────────────────────────────────────────────────────────────────────

  it("[HCR-R-EXP4] R14 aviso por mail: no sale si quien pide no ve la raíz; con la raíz visible sale sin un centinela", async () => {
    portalUserId = `test-portal-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id: portalUserId, email: `${portalUserId}@paciente.test`, fullName: "Paciente Portal" } });
    await db.patient.update({ where: { id: m.patientId }, data: { userId: portalUserId } });
    const doc = await db.patientDocument.findFirstOrThrow({ where: { noteId: m.records["root-author"].id, revokedAt: null }, select: { id: true } });

    for (const a of ["owner", "assigned", "sharedView", "custodian", "planTeam"] as const) {
      mails.length = 0;
      const viewer = await scopeOf(a);
      __rateLimitInternals.reset();
      const r = await deliverPatientDocument({ tenantId: m.tenantId, documentId: doc.id, actorUserId: m.actors[a].userId, viewer, channel: "email", replaced: false });
      expect(r, a).toEqual({ channel: "email", status: "skipped" });
      expect(mails, a).toEqual([]);
    }
    for (const a of ["author", "recordGrantee", "shortcut"] as const) {
      mails.length = 0;
      const viewer = await scopeOf(a);
      __rateLimitInternals.reset();
      const r = await deliverPatientDocument({ tenantId: m.tenantId, documentId: doc.id, actorUserId: m.actors[a].userId, viewer, channel: "email", replaced: false });
      expect(r, a).toEqual({ channel: "email", status: "sent" });
      expect(mails, a).toHaveLength(1);
      expect(hcrLeaked(a, mails[0])).toEqual([]);
      expect(JSON.stringify(mails[0])).not.toContain("HCR-SENTINEL");
    }
  }, 60_000);

  // ── R15 · WhatsApp ──────────────────────────────────────────────────────────────────────────────────────────────

  it("[HCR-R-EXP5] R15 WhatsApp: con la raíz no visible para quien pide no hay audit, ni cola, ni mensaje; con la raíz visible se encola", async () => {
    const fake = installFakeGraph();
    try {
      await connectFakeWhatsApp(db, m.tenant);
      const phone = `+54911${String(Math.floor(Math.random() * 1e6)).padStart(6, "0")}91`;
      await db.patient.update({
        where: { id: m.patientId },
        data: { phone, waConsent: "GRANTED", waConsentAt: new Date(), waConsentSource: "STAFF", waConsentVersion: WA_CONSENT_VERSION, waPhoneE164: phone },
      });
      const doc = await db.patientDocument.findFirstOrThrow({ where: { noteId: m.records["root-author"].id, revokedAt: null }, select: { id: true } });
      const audits = () => db.auditEvent.count({ where: { tenantId: m.tenantId, action: "patientDocument.whatsapp" } });
      const queued = () => db.whatsAppMessage.count({ where: { tenantId: m.tenantId, documentId: doc.id } });

      for (const a of ["owner", "assigned", "sharedView", "custodian"] as const) {
        const viewer = await scopeOf(a);
        __rateLimitInternals.reset();
        const r = await deliverDocumentWhatsApp({ tenantId: m.tenantId, documentId: doc.id, shareKey: randomUUID(), actorUserId: m.actors[a].userId, viewer });
        expect(r, a).toEqual({ channel: "whatsapp", status: "skipped" });
        expect(await audits(), a).toBe(0);
        expect(await queued(), a).toBe(0);
      }
      const viewer = await scopeOf("author");
      __rateLimitInternals.reset();
      await deliverDocumentWhatsApp({ tenantId: m.tenantId, documentId: doc.id, shareKey: randomUUID(), actorUserId: m.actors.author.userId, viewer });
      expect(await audits()).toBe(1);
      expect(await queued()).toBe(1);
      const msg = await db.whatsAppMessage.findFirstOrThrow({ where: { tenantId: m.tenantId, documentId: doc.id } });
      expect(JSON.stringify(msg)).not.toContain("HCR-SENTINEL");
    } finally {
      fake.uninstall();
      await db.whatsAppMessage.deleteMany({ where: { tenantId: m.tenantId } });
      await db.whatsAppTemplate.deleteMany({ where: { tenantId: m.tenantId } });
      await db.whatsAppCredential.deleteMany({ where: { tenantId: m.tenantId } });
      await db.whatsAppAccount.deleteMany({ where: { tenantId: m.tenantId } });
    }
  }, 60_000);

  // ── R12 / R13 · compartir y dejar de compartir ──────────────────────────────────────────────────────────────────

  it("[HCR-R-EXP3] R12/R13 compartir con el paciente: solo el autor (o el custodio, lo del que se fue); por grant → «no tenés acceso»; sin verla → «no encontramos»; el snapshot no lleva nada ajeno", async () => {
    const r1 = m.records["root-author"].id;
    const expectedFor = (a: HcrActor): { ok: true } | { ok: false; error: string } => {
      if (a === "author") return { ok: true };
      if (a === "recordGrantee" || a === "shortcut") return { ok: false, error: C.notAuthor }; // la ve: con un grant solo se lee
      // Puerta de escritura de DATOS sin ver la raíz → como si no existiera.
      if (DATA_READERS.includes(a)) return { ok: false, error: C.notFound };
      return { ok: false, error: C.forbidden }; // suplente (sin datos `full`), no clínicos y soporte: ni la puerta
    };
    for (const a of HCR_ACTORS) {
      await as(a);
      const r = await shareClinicalNoteWithPatient({ noteId: r1, idempotencyKey: randomUUID(), notify: false });
      const exp = expectedFor(a);
      if (exp.ok) expect(r, a).toMatchObject({ ok: true, data: { replayed: false } });
      else expect(r, a).toEqual(exp);
      expect(hcrLeaked(a, r), a).toEqual([]);
    }
    const live = await db.patientDocument.findFirstOrThrow({ where: { noteId: r1, revokedAt: null } });
    expect(live.sharedByUserId).toBe(m.actors.author.userId);
    const snap = JSON.stringify(live.snapshot);
    expect(snap).toContain(hcrSentinel("root-author"));
    expect(snap).toContain(hcrSentinel("amendment-author"));
    for (const other of HCR_RECORDS.filter((k) => k !== "root-author" && k !== "amendment-author")) {
      expect(snap, other).not.toContain(hcrSentinel(other));
    }
    // Solo se compartió una vez (el autor): nadie más dejó un documento ni un audit de compartir.
    expect(await db.auditEvent.count({ where: { tenantId: m.tenantId, action: "patientDocument.share", entityId: m.patientId } })).toBe(1);

    // C-HCR7: el custodio comparte lo del que se fue (y solo eso).
    await as("custodian");
    const rd = m.records["root-departed"].id;
    const c = await shareClinicalNoteWithPatient({ noteId: rd, idempotencyKey: randomUUID(), notify: false });
    expect(c).toMatchObject({ ok: true });
    expect(hcrLeaked("custodian", c)).toEqual([]);
    const dDoc = await db.patientDocument.findFirstOrThrow({ where: { noteId: rd, revokedAt: null } });
    expect(dDoc.sharedByUserId).toBe(m.actors.custodian.userId);
    const dSnap = JSON.stringify(dDoc.snapshot);
    expect(dSnap).toContain(hcrSentinel("root-departed"));
    expect(hcrLeaked("custodian", dSnap)).toEqual([]);

    // R13 · dejar de compartir: el mismo criterio. Con un grant → «no tenés acceso»; sin verla → «no encontramos».
    const revokeAs = async (a: HcrActor, documentId: string) => {
      await as(a);
      return revokePatientDocument({ documentId });
    };
    for (const a of ["recordGrantee", "shortcut"] as const) expect(await revokeAs(a, live.id), a).toEqual({ ok: false, error: C.notAuthor });
    for (const a of ["owner", "coOwner", "assigned", "sharedView", "custodian", "planTeam", "bookingOnly"] as const) {
      expect(await revokeAs(a, live.id), a).toEqual({ ok: false, error: C.docNotFound });
    }
    for (const a of ["secretary", "billing", "ownerNoAgenda", "substitute"] as const) {
      expect(await revokeAs(a, live.id), a).toEqual({ ok: false, error: C.forbidden });
    }
    expect(await db.patientDocument.count({ where: { id: live.id, revokedAt: null } })).toBe(1);
    expect(await revokeAs("author", live.id)).toMatchObject({ ok: true, data: { documentId: live.id } });
    expect(await revokeAs("custodian", dDoc.id)).toMatchObject({ ok: true, data: { documentId: dDoc.id } });
    // Y el autor no retira lo del que se fue: no lo ve.
    expect(await revokeAs("author", dDoc.id)).toEqual({ ok: false, error: C.docNotFound });
  }, 180_000);

  // ── R16 · export completo del consultorio ([HCR-T1], [HCR-T2]) ──────────────────────────────────────────────────

  type ExportJson = { data: Record<string, Array<Record<string, unknown>>>; manifest: { counts: Record<string, number> } };
  async function exportAs(a: HcrActor): Promise<{ status: number; text: string }> {
    await as(a);
    const res = await exportTenant(new Request("http://localhost/api/consultorio/export"));
    return { status: res.status, text: await res.text() };
  }

  it("[HCR-T1] R16 export completo del Titular: TODA la HC (los 24 centinelas), grants, resúmenes, confirmaciones, autor de archivos e indicaciones (sin link)", async () => {
    const { status, text } = await exportAs("owner");
    expect(status).toBe(200);
    for (const r of HCR_RECORDS) expect(text, r).toContain(hcrSentinel(r));
    const json = JSON.parse(text) as ExportJson;

    const grants = json.data.clinicalAccessGrants;
    expect(grants.map((g) => g.scope).sort()).toEqual(["AUTHOR", "CUSTODY", "FILE", "NOTE", "PLAN"]);
    for (const g of grants) {
      expect(g).toMatchObject({ patientId: m.patientId, revokedAt: null });
      expect(g).not.toHaveProperty("tenantId");
    }
    expect(grants.find((g) => g.scope === "CUSTODY")).toMatchObject({
      authorPractitionerId: m.departed.practitionerId,
      granteePractitionerId: m.pid("custodian"),
      source: "CUSTODY_TRANSFER",
    });
    expect(json.manifest.counts.clinicalAccessGrants).toBe(grants.length);

    const summaries = json.data.patientClinicalSummaries;
    expect(summaries.map((s) => s.authorPractitionerId).sort()).toEqual([m.pid("author"), m.departed.practitionerId].sort());
    expect(summaries.find((s) => s.authorPractitionerId === m.pid("author"))).toMatchObject({ diagnosisTitle: hcrSentinel("summary-author") });

    const sessions = Object.fromEntries(json.data.sessions.map((s) => [s.id as string, s]));
    expect(sessions[m.sessions.s2]).toMatchObject({ clinicalAuthorPractitionerId: m.pid("substitute"), clinicalConfirmedAt: null });
    expect(sessions[m.sessions.s3]).toMatchObject({
      clinicalAuthorPractitionerId: m.pid("substitute"),
      clinicalConfirmedByPractitionerId: m.pid("author"),
      clinicalConfirmedByUserId: m.actors.author.userId,
    });
    expect(sessions[m.sessions.s3].clinicalConfirmedAt).not.toBeNull();

    const files = Object.fromEntries(json.data.patientFiles.map((f) => [f.id as string, f]));
    expect(files[m.records["file-author"].id]).toMatchObject({ authorPractitionerId: m.pid("author") });
    expect(files[m.records["file-departed"].id]).toMatchObject({ authorPractitionerId: m.departed.practitionerId });

    const shares = json.data.patientExerciseShares;
    expect(shares.map((s) => s.id)).toContain(m.records["exshare-author"].id);
    for (const s of shares) {
      expect(s).not.toHaveProperty("publicCode");
      expect(s).not.toHaveProperty("tenantId");
    }

    // Nada de esto en el audit del export (solo conteos).
    const ev = await db.auditEvent.findFirstOrThrow({ where: { tenantId: m.tenantId, action: "tenant.export" }, orderBy: { createdAt: "desc" } });
    expect(JSON.stringify(ev.payload)).not.toContain("HCR-SENTINEL");
  }, 60_000);

  it("[HCR-T2] el Titular SIN agenda (sin HC en la app) baja el export completo con 2FA; con la 2FA pendiente → 401 sin datos; el resto → 403 sin datos", async () => {
    const who = m.actors.ownerNoAgenda.userId;
    // En la app no ve HC: la ficha y la HC completa dan 404 (no clínico, C-HCR10).
    await as("ownerNoAgenda");
    expect((await fichaUrl(m.patientId, m.records["root-author"].id, "pdf")).status).toBe(404);

    await db.userProfile.update({ where: { id: who }, data: { twoFactorTotp: true } });
    try {
      // 2FA prendida y verificada en esta sesión (aal2): sale TODO.
      tok.claims = { session_id: `sess-${who}`, aal: "aal2" };
      const ok = await exportAs("ownerNoAgenda");
      expect(ok.status).toBe(200);
      for (const r of HCR_RECORDS) expect(ok.text, r).toContain(hcrSentinel(r));
      // 2FA prendida pero pendiente (solo la contraseña): 401 y ni un byte de HC.
      tok.claims = null;
      const pending = await exportAs("ownerNoAgenda");
      expect(pending.status).toBe(401);
      expect(pending.text).not.toContain("HCR-SENTINEL");
    } finally {
      tok.claims = null;
      await db.userProfile.update({ where: { id: who }, data: { twoFactorTotp: false } });
    }

    // El co-titular también exporta (CT-K1); el resto del equipo no, y nunca con un centinela en la respuesta.
    const co = await exportAs("coOwner");
    expect(co.status).toBe(200);
    for (const a of HCR_ACTORS.filter((x) => !["owner", "coOwner", "ownerNoAgenda"].includes(x))) {
      const r = await exportAs(a);
      expect([401, 403], a).toContain(r.status);
      expect(r.text, a).not.toContain("HCR-SENTINEL");
    }
  }, 120_000);
});
