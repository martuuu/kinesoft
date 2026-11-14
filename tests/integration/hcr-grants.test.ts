/**
 * BC2 W1 · K-GRANT · `[HCR-G1..10]` (compartir) y `[HCR-X1..5]` (custodia) sobre las actions REALES de
 * `lib/clinical-grants.ts` contra Postgres (M32). ADR-046; `wip-20/bc-design-hcr.md` C-HCR5..C-HCR7, D-HCR-2, §F.
 *
 * Tres roles de base: `npm run test:integration -- hcr-grants` (kinesoft_app, RLS), `:owner` (BYPASSRLS = prod) y
 * `:service`. Se mockea SOLO lo externo: la sesión de Supabase (el token con `aal`/`session_id`, como
 * hd11-debit-cancelled) y las cookies (integration-setup). La 2FA de la custodia es la REAL: `requireStepUp` lee el
 * flag TOTP del perfil y la cookie de step-up firmada; sin método → «Activá la verificación…», sin cookie → step-up.
 *
 * Efecto observable en cada caso: la fila de `ClinicalAccessGrant` (viva/revocada, autor, destinatario, motivo) y el
 * `AuditEvent` (`hc.grant`/`hc.revoke`/`hc.confirm`, payload solo con ids). Centinelas `HCR-SENTINEL-<tipo>-<autor>` en
 * todo lo clínico: ninguna respuesta ni audit los contiene.
 *
 * Lo que depende de otras sesiones de W1/W2 (que un grant ABRA la lectura: K-VIS + K-SCOPE + R-HC; que el custodio
 * anule: K-CAP) va como `it.fails` con su motivo: el integrador de W2 los da vuelta cuando la matriz esté en verde.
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

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import type { PrismaClient } from "@prisma/client";
import {
  confirmSessionClinical,
  listCustodyCandidates,
  listPatientClinicalGrants,
  revokeAllClinicalGrants,
  revokeClinicalGrant,
  shareAuthorClinicalRecord,
  shareClinicalPlan,
  shareClinicalRecord,
  transferClinicalCustody,
} from "@/lib/clinical-grants";
import { CLINICAL_GRANT_COPY as C } from "@/lib/clinical-grants-types";
import { getPatientTimeline } from "@/lib/clinical-notes-read";
import { __setHcrBookingDataAccessForTests } from "@/lib/visibility";
import { voidClinicalNote } from "@/lib/clinical-notes";
import { setStepUpCookie, STEP_UP_COOKIE, TWO_FACTOR_COOKIE } from "@/lib/two-factor-cookie";
import { StepUpRequiredError, TwoFactorSetupRequiredError } from "@/lib/two-factor-step-up";
import { asUser } from "@/tests/helpers/actor";
import { createPlan } from "@/tests/helpers/plan-factory";
import {
  addPatient,
  addPractitioner,
  addStaff,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";

type Pro = { userId: string; practitionerId: string };
const SENT = /HCR-SENTINEL/;

describe.skipIf(!RUN)("[HCR-G] [HCR-X] permisos de HC (K-GRANT)", () => {
  let db: PrismaClient;
  let A: EphemeralTenant; // consultorio principal; su OWNER atiende (Titular clínico)
  let B: EphemeralTenant; // otro consultorio
  let owner: Pro;
  let k1: Pro; // autor principal, a cargo de p1
  let k2: Pro;
  let k3: Pro;
  let secPro: Pro; // Secretaria con fila Practitioner vieja (nunca recibe)
  let sec: { userId: string };
  let bil: { userId: string };

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    A = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    B = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    owner = { userId: A.userId, practitionerId: A.practitionerId };
    k1 = await addPractitioner(db, A);
    k2 = await addPractitioner(db, A);
    k3 = await addPractitioner(db, A);
    sec = await addStaff(db, A, "ASSISTANT");
    bil = await addStaff(db, A, "BILLING");
    const s2 = await addStaff(db, A, "ASSISTANT");
    const sp = await db.practitioner.create({ data: { tenantId: A.tenantId, userId: s2.userId, specialty: "Test" }, select: { id: true } });
    secPro = { userId: s2.userId, practitionerId: sp.id };
  });
  afterAll(async () => {
    tok.claims = null;
    await A?.cleanup();
    await B?.cleanup();
    await db?.$disconnect();
  });
  afterEach(() => {
    tok.claims = null;
    cookies().delete(TWO_FACTOR_COOKIE);
    cookies().delete(STEP_UP_COOKIE);
  });

  // ─── fixtures (owner: siembra la base, no pasa por las actions bajo test) ─────────────────────────────────────

  async function suspend(p: Pro) {
    await db.membership.update({
      where: { userId_tenantId: { userId: p.userId, tenantId: A.tenantId } },
      data: { disabledAt: new Date(), disabledReason: "MANUAL" },
    });
  }

  async function insertNote(o: { author: Pro; patientId: string; amendsNoteId?: string; voided?: boolean }): Promise<string> {
    const id = `hcrg-note-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "ClinicalNote" (id, "tenantId", "patientId", "amendsNoteId", body, "occurredAt", "authorUserId",
         "authorPractitionerId", "authorName", "idempotencyKey", "createdAt", "updatedAt", "voidedAt", "voidedByUserId", "voidReason")
       VALUES ($1, $2, $3, $4, $5, now() AT TIME ZONE 'UTC', $6, $7, 'Kine HCR', $8, now() AT TIME ZONE 'UTC',
               now() AT TIME ZONE 'UTC', $9, $10, $11)`,
      id,
      A.tenantId,
      o.patientId,
      o.amendsNoteId ?? null,
      `HCR-SENTINEL-note-${o.author.practitionerId}`,
      o.author.userId,
      o.author.practitionerId,
      randomUUID(),
      o.voided ? new Date() : null,
      o.voided ? o.author.userId : null,
      o.voided ? "Cargada en el paciente equivocado" : null
    );
    return id;
  }

  async function insertFile(o: { patientId: string; author: Pro | null }): Promise<string> {
    const id = `hcrg-file-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "PatientFile" (id, "tenantId", "patientId", "uploaderId", name, mime, "sizeBytes", "storageKey", "authorPractitionerId")
       VALUES ($1, $2, $3, $4, 'HCR-SENTINEL-file.pdf', 'application/pdf', 1000, $5, $6)`,
      id,
      A.tenantId,
      o.patientId,
      o.author?.userId ?? owner.userId,
      `stub:${id}`,
      o.author?.practitionerId ?? null
    );
    return id;
  }

  const live = (where: Record<string, unknown>) =>
    db.clinicalAccessGrant.findMany({ where: { tenantId: A.tenantId, revokedAt: null, ...where } });
  const grantsOf = (patientId: string) => db.clinicalAccessGrant.findMany({ where: { tenantId: A.tenantId, patientId } });
  const auditsOf = (patientId: string, action: string) =>
    db.auditEvent.findMany({ where: { tenantId: A.tenantId, entity: "Patient", entityId: patientId, action } });

  /** Titular con 2FA prendida y step-up fresco de ESTA sesión (lo real que `requireStepUp` mira). */
  async function titularWith2FA(opts: { totp: boolean; stepUp: boolean }) {
    await db.userProfile.update({ where: { id: owner.userId }, data: { twoFactorTotp: opts.totp } });
    tok.claims = opts.totp ? { session_id: `sess-${owner.userId}`, aal: "aal2" } : null;
    if (opts.stepUp) setStepUpCookie(owner.userId, `sess-${owner.userId}`);
    asUser(owner.userId);
  }
  async function titularOff2FA() {
    await db.userProfile.update({ where: { id: owner.userId }, data: { twoFactorTotp: false } });
    tok.claims = null;
  }

  // ─── [HCR-G] compartir ──────────────────────────────────────────────────────────────────────────────────────────

  it("[HCR-G1] el autor comparte una ficha, un archivo y su plan: un grant vivo por destinatario, autor = el del registro", async () => {
    const p = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId });
    const note = await insertNote({ author: k1, patientId: p });
    const file = await insertFile({ patientId: p, author: k1 });
    const plan = await createPlan(db, A, { patientId: p, sessions: 0, practitionerId: k1.practitionerId });
    asUser(k1.userId);

    const rn = await shareClinicalRecord({ kind: "NOTE", recordId: note, granteePractitionerIds: [k2.practitionerId, k3.practitionerId] });
    expect(rn).toMatchObject({ ok: true, data: { created: 2, alreadyShared: 0 } });
    const rf = await shareClinicalRecord({ kind: "FILE", recordId: file, granteePractitionerIds: [k2.practitionerId] });
    expect(rf).toMatchObject({ ok: true, data: { created: 1 } });
    const rp = await shareClinicalPlan({ programId: plan.programId, granteePractitionerIds: [k2.practitionerId] });
    expect(rp).toMatchObject({ ok: true, data: { created: 1 } });

    const rows = await live({ patientId: p });
    expect(rows).toHaveLength(4);
    for (const g of rows) {
      expect(g).toMatchObject({ authorPractitionerId: k1.practitionerId, source: "MANUAL", createdByUserId: k1.userId });
    }
    expect(rows.filter((g) => g.scope === "NOTE").map((g) => g.noteId)).toEqual([note, note]);
    expect(rows.find((g) => g.scope === "FILE")).toMatchObject({ fileId: file, granteePractitionerId: k2.practitionerId });
    expect(rows.find((g) => g.scope === "PLAN")).toMatchObject({ programId: plan.programId, granteePractitionerId: k2.practitionerId });

    // La lista del selector: lo que k1 maneja + destinatarios (sin él), sin contenido.
    const list = await listPatientClinicalGrants({ patientId: p });
    expect(list.ok && list.data.grants).toHaveLength(4);
    expect(list.ok && list.data.recipients.map((r) => r.practitionerId)).not.toContain(k1.practitionerId);
    expect(list.ok && list.data.recipients.map((r) => r.practitionerId)).not.toContain(secPro.practitionerId);
    expect(JSON.stringify(list)).not.toMatch(SENT);
  });

  it("[HCR-G2] el custodio comparte lo del que se fue (autor del grant = el que se fue, nunca el custodio)", async () => {
    const d = await addPractitioner(db, A);
    const p = await addPatient(db, A, { assignedPractitionerId: d.practitionerId });
    const note = await insertNote({ author: d, patientId: p });
    await suspend(d);
    await db.clinicalAccessGrant.create({
      data: {
        tenantId: A.tenantId,
        patientId: p,
        scope: "CUSTODY",
        authorPractitionerId: d.practitionerId,
        granteePractitionerId: k3.practitionerId,
        source: "CUSTODY_TRANSFER",
        createdByUserId: owner.userId,
      },
    });
    asUser(k3.userId);
    const r = await shareClinicalRecord({ kind: "NOTE", recordId: note, granteePractitionerIds: [k2.practitionerId] });
    expect(r).toMatchObject({ ok: true, data: { created: 1 } });
    const r2 = await shareAuthorClinicalRecord({ patientId: p, authorPractitionerId: d.practitionerId, granteePractitionerIds: [k2.practitionerId] });
    expect(r2).toMatchObject({ ok: true, data: { created: 1 } });
    const rows = await live({ patientId: p, scope: { in: ["NOTE", "AUTHOR"] } });
    expect(rows).toHaveLength(2);
    for (const g of rows) expect(g).toMatchObject({ authorPractitionerId: d.practitionerId, createdByUserId: k3.userId });
    // El custodio de OTRO paciente no actúa sobre este.
    const p2 = await addPatient(db, A, { assignedPractitionerId: d.practitionerId });
    const note2 = await insertNote({ author: d, patientId: p2 });
    expect(await shareClinicalRecord({ kind: "NOTE", recordId: note2, granteePractitionerIds: [k2.practitionerId] })).toEqual({
      ok: false,
      error: C.notAuthor,
    });
  });

  it("[HCR-G3] nadie comparte lo de otro autor: ni otro profesional, ni el Titular, ni el a cargo; ni la Secretaria", async () => {
    const p = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId });
    const noteK2 = await insertNote({ author: k2, patientId: p });
    const fileK2 = await insertFile({ patientId: p, author: k2 });
    const plan = await createPlan(db, A, { patientId: p, sessions: 0, practitionerId: k1.practitionerId });

    for (const who of [k1, k3, owner]) {
      asUser(who.userId);
      const other = who.practitionerId === k3.practitionerId ? k1.practitionerId : k3.practitionerId;
      expect(await shareClinicalRecord({ kind: "NOTE", recordId: noteK2, granteePractitionerIds: [other] })).toEqual({ ok: false, error: C.notAuthor });
      expect(await shareClinicalRecord({ kind: "FILE", recordId: fileK2, granteePractitionerIds: [other] })).toEqual({ ok: false, error: C.notAuthor });
    }
    // W0-REV-3: el PLAN lo comparte el responsable (k1), no un miembro ni el Titular.
    asUser(k2.userId);
    expect(await shareClinicalPlan({ programId: plan.programId, granteePractitionerIds: [k3.practitionerId] })).toEqual({ ok: false, error: C.planForbidden });
    asUser(owner.userId);
    expect(await shareClinicalPlan({ programId: plan.programId, granteePractitionerIds: [k3.practitionerId] })).toEqual({ ok: false, error: C.planForbidden });
    // Atajo en nombre de otro autor sin custodia.
    asUser(k3.userId);
    expect(await shareAuthorClinicalRecord({ patientId: p, authorPractitionerId: k2.practitionerId, granteePractitionerIds: [k1.practitionerId] })).toEqual({ ok: false, error: C.notAuthor });
    // No clínicos (C-HCR10): ni comparten.
    for (const u of [sec.userId, bil.userId]) {
      asUser(u);
      expect(await shareAuthorClinicalRecord({ patientId: p, granteePractitionerIds: [k1.practitionerId] })).toEqual({ ok: false, error: C.notClinical });
    }
    expect(await grantsOf(p)).toHaveLength(0);
    expect(await auditsOf(p, "hc.grant")).toHaveLength(0);
  });

  it("[HCR-G4] destinatario no clínico, suspendido, de otro consultorio o el mismo autor → error y nada escrito", async () => {
    const p = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId });
    const note = await insertNote({ author: k1, patientId: p });
    const s = await addPractitioner(db, A);
    await suspend(s);
    asUser(k1.userId);
    const share = (ids: string[]) => shareClinicalRecord({ kind: "NOTE", recordId: note, granteePractitionerIds: ids });
    expect(await share([secPro.practitionerId])).toEqual({ ok: false, error: C.recipientInvalid });
    expect(await share([s.practitionerId])).toEqual({ ok: false, error: C.recipientInvalid });
    expect(await share([B.practitionerId])).toEqual({ ok: false, error: C.recipientInvalid });
    expect(await share([k1.practitionerId])).toEqual({ ok: false, error: C.recipientSelf });
    // Uno malo en la lista = no se comparte con nadie.
    expect(await share([k2.practitionerId, secPro.practitionerId])).toEqual({ ok: false, error: C.recipientInvalid });
    expect(await shareAuthorClinicalRecord({ patientId: p, granteePractitionerIds: [B.practitionerId] })).toEqual({ ok: false, error: C.recipientInvalid });
    expect(await grantsOf(p)).toHaveLength(0);
  });

  it("[HCR-G5] el atajo AUTHOR cubre lo cargado y lo que venga (un grant, sin registros)", async () => {
    const p = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId });
    await insertNote({ author: k1, patientId: p });
    asUser(k1.userId);
    expect(await shareAuthorClinicalRecord({ patientId: p, granteePractitionerIds: [k2.practitionerId] })).toMatchObject({
      ok: true,
      data: { created: 1 },
    });
    await insertNote({ author: k1, patientId: p }); // «lo que venga»
    const rows = await live({ patientId: p });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ scope: "AUTHOR", authorPractitionerId: k1.practitionerId, granteePractitionerId: k2.practitionerId, noteId: null, fileId: null, programId: null });
  });

  it("[HCR-G12] INT-W3 (HCR-U-PAT-H2): el atajo avisa «Te compartieron un paciente» a cada destinatario NUEVO, una vez; sin el nombre del paciente", async () => {
    const p = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId });
    const notes = (userId: string) =>
      db.notification.findMany({ where: { tenantId: A.tenantId, userId, kind: "PATIENT_SHARED", link: `/pacientes/${p}` } });
    asUser(k1.userId);
    expect(await shareAuthorClinicalRecord({ patientId: p, granteePractitionerIds: [k2.practitionerId] })).toMatchObject({ ok: true, data: { created: 1 } });
    const n2 = await notes(k2.userId);
    expect(n2).toHaveLength(1);
    expect(n2[0]).toMatchObject({ title: "Te compartieron un paciente", body: null });
    // k2 ya lo tenía vivo (no se re-avisa); k3 es nuevo (1 aviso); quien comparte nunca recibe el suyo.
    expect(await shareAuthorClinicalRecord({ patientId: p, granteePractitionerIds: [k2.practitionerId, k3.practitionerId] })).toMatchObject({
      ok: true,
      data: { created: 1, alreadyShared: 1 },
    });
    expect(await notes(k2.userId)).toHaveLength(1);
    expect(await notes(k3.userId)).toHaveLength(1);
    expect(await notes(k1.userId)).toHaveLength(0);
  });

  it("[HCR-G11] INT-W2 (HCR-R-PAT-H3, C-HCR1): un profesional sin acceso `full` al paciente no «comparte su HC» (vacía) con un colega: el grant le abriría los datos", async () => {
    // Paciente a cargo de k1; k3 no tiene turno, grant ni nada sobre él (ampliación por turno apagada: dato `basic`).
    const p = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId });
    __setHcrBookingDataAccessForTests(false);
    try {
      asUser(k3.userId);
      const r = await shareAuthorClinicalRecord({ patientId: p, granteePractitionerIds: [k2.practitionerId] });
      expect(r).toEqual({ ok: false, error: "No tenés acceso completo a este paciente." });
      expect(await grantsOf(p)).toHaveLength(0);
      // Control: el a cargo (datos `full`) sí comparte la suya.
      asUser(k1.userId);
      expect(await shareAuthorClinicalRecord({ patientId: p, granteePractitionerIds: [k2.practitionerId] })).toMatchObject({ ok: true, data: { created: 1 } });
    } finally {
      __setHcrBookingDataAccessForTests(null);
    }
  });

  // Depende de K-VIS (grant vivo → `full`) + K-SCOPE/R-HC (la timeline filtra por autor). Dado vuelta por R-HC (W2).
  it("[HCR-G5b] con el atajo, k2 ve en la timeline lo cargado y lo que venga de k1, y no lo de k3", async () => {
    const p = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId });
    const before = await insertNote({ author: k1, patientId: p });
    await insertNote({ author: k3, patientId: p });
    asUser(k1.userId);
    await shareAuthorClinicalRecord({ patientId: p, granteePractitionerIds: [k2.practitionerId] });
    const after = await insertNote({ author: k1, patientId: p });
    asUser(k2.userId);
    const t = await getPatientTimeline({ patientId: p });
    const s = JSON.stringify(t);
    expect(s).toContain(before);
    expect(s).toContain(after);
    expect(s).toContain(`HCR-SENTINEL-note-${k1.practitionerId}`);
    expect(s).not.toContain(`HCR-SENTINEL-note-${k3.practitionerId}`);
  });

  it("[HCR-G6] revocar: una vez, queda la fila (revokedAt, quién, MANUAL); solo el autor o su custodio", async () => {
    const p = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId });
    const note = await insertNote({ author: k1, patientId: p });
    asUser(k1.userId);
    const r = await shareClinicalRecord({ kind: "NOTE", recordId: note, granteePractitionerIds: [k2.practitionerId] });
    const id = r.ok ? r.data.grantIds[0] : "";
    for (const who of [k2, k3, owner]) {
      asUser(who.userId);
      expect(await revokeClinicalGrant({ grantId: id })).toEqual({ ok: false, error: C.revokeForbidden });
    }
    asUser(sec.userId);
    expect(await revokeClinicalGrant({ grantId: id })).toMatchObject({ ok: false });
    asUser(k1.userId);
    const rv = await revokeClinicalGrant({ grantId: id });
    expect(rv.ok).toBe(true);
    expect(await revokeClinicalGrant({ grantId: id })).toEqual({ ok: false, error: C.alreadyRevoked });
    const row = await db.clinicalAccessGrant.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ revokedByUserId: k1.userId, revokeReason: "MANUAL" });
    expect(row.revokedAt!.getTime()).toBeGreaterThanOrEqual(row.createdAt.getTime());
    // Otro consultorio no lo encuentra.
    asUser(B.userId);
    expect(await revokeClinicalGrant({ grantId: id })).toEqual({ ok: false, error: C.grantNotFound });
    // Re-compartir después de revocar = grant NUEVO (el revocado queda como rastro).
    asUser(k1.userId);
    expect(await shareClinicalRecord({ kind: "NOTE", recordId: note, granteePractitionerIds: [k2.practitionerId] })).toMatchObject({ ok: true, data: { created: 1 } });
    expect(await grantsOf(p)).toHaveLength(2);
  });

  // Con K-VIS (grant vivo → `full`) ya en el árbol: el grant abre la lectura y revocarlo la corta.
  it("[HCR-G6b] revocar corta: el centinela deja de llegar al destinatario", async () => {
    const p = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId });
    const note = await insertNote({ author: k1, patientId: p });
    asUser(k1.userId);
    const r = await shareClinicalRecord({ kind: "NOTE", recordId: note, granteePractitionerIds: [k2.practitionerId] });
    asUser(k2.userId);
    expect(JSON.stringify(await getPatientTimeline({ patientId: p }))).toContain(`HCR-SENTINEL-note-${k1.practitionerId}`);
    asUser(k1.userId);
    await revokeClinicalGrant({ grantId: r.ok ? r.data.grantIds[0] : "" });
    asUser(k2.userId);
    expect(JSON.stringify(await getPatientTimeline({ patientId: p }))).not.toMatch(SENT);
  });

  it("[HCR-G7] «Revocar todo» (D-HCR-2): corta el atajo, ofrece los por registro y con includeRecords los corta", async () => {
    const p = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId });
    const note = await insertNote({ author: k1, patientId: p });
    const file = await insertFile({ patientId: p, author: k1 });
    const plan = await createPlan(db, A, { patientId: p, sessions: 0, practitionerId: k1.practitionerId });
    asUser(k1.userId);
    await shareAuthorClinicalRecord({ patientId: p, granteePractitionerIds: [k2.practitionerId, k3.practitionerId] });
    await shareClinicalRecord({ kind: "NOTE", recordId: note, granteePractitionerIds: [k2.practitionerId] });
    await shareClinicalRecord({ kind: "FILE", recordId: file, granteePractitionerIds: [k2.practitionerId] });
    await shareClinicalPlan({ programId: plan.programId, granteePractitionerIds: [k2.practitionerId] });

    const r1 = await revokeAllClinicalGrants({ patientId: p, granteePractitionerId: k2.practitionerId });
    expect(r1).toEqual({ ok: true, data: { revokedAuthor: 1, revokedRecords: 0, remainingRecords: 2 } });
    const r2 = await revokeAllClinicalGrants({ patientId: p, granteePractitionerId: k2.practitionerId, includeRecords: true });
    expect(r2).toEqual({ ok: true, data: { revokedAuthor: 0, revokedRecords: 2, remainingRecords: 0 } });
    // Idempotente.
    expect(await revokeAllClinicalGrants({ patientId: p, granteePractitionerId: k2.practitionerId, includeRecords: true })).toEqual({
      ok: true,
      data: { revokedAuthor: 0, revokedRecords: 0, remainingRecords: 0 },
    });
    // Quedan: el atajo hacia k3 y el PLAN hacia k2 (seguir un plan se corta desde el plan).
    const left = await live({ patientId: p });
    expect(left.map((g) => `${g.scope}:${g.granteePractitionerId}`).sort()).toEqual(
      [`AUTHOR:${k3.practitionerId}`, `PLAN:${k2.practitionerId}`].sort()
    );
    const revoked = await db.clinicalAccessGrant.findMany({ where: { tenantId: A.tenantId, patientId: p, revokedAt: { not: null } } });
    expect(revoked).toHaveLength(3);
    for (const g of revoked) expect(g.revokeReason).toBe("REVOKE_ALL");
    // Otro profesional no corta lo de k1.
    asUser(k3.userId);
    expect(await revokeAllClinicalGrants({ patientId: p, granteePractitionerId: k3.practitionerId, authorPractitionerId: k1.practitionerId })).toEqual({
      ok: false,
      error: C.revokeForbidden,
    });
  });

  it("[HCR-G8] audit hc.grant / hc.revoke en la tx, solo ids (sin texto ni nombres)", async () => {
    const p = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId, firstName: "HCR-SENTINEL-name" });
    const note = await insertNote({ author: k1, patientId: p });
    asUser(k1.userId);
    const r = await shareClinicalRecord({ kind: "NOTE", recordId: note, granteePractitionerIds: [k2.practitionerId] });
    expect(JSON.stringify(r)).not.toMatch(SENT);
    const id = r.ok ? r.data.grantIds[0] : "";
    await revokeClinicalGrant({ grantId: id });
    const [g] = await auditsOf(p, "hc.grant");
    const [v] = await auditsOf(p, "hc.revoke");
    expect(g).toMatchObject({ actorId: k1.userId });
    expect(g.payload).toEqual({
      grantId: id,
      scope: "NOTE",
      authorPractitionerId: k1.practitionerId,
      granteePractitionerId: k2.practitionerId,
      noteId: note,
      source: "MANUAL",
    });
    expect(v.payload).toEqual({
      grantId: id,
      scope: "NOTE",
      authorPractitionerId: k1.practitionerId,
      granteePractitionerId: k2.practitionerId,
      noteId: note,
      reason: "MANUAL",
    });
    expect(JSON.stringify([g, v])).not.toMatch(SENT);
  });

  it("[HCR-G9] doble clic / dos pestañas = un solo grant vivo (y los dos responden ok)", async () => {
    const p = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId });
    asUser(k1.userId);
    const [a, b] = await Promise.all([
      shareAuthorClinicalRecord({ patientId: p, granteePractitionerIds: [k2.practitionerId] }),
      shareAuthorClinicalRecord({ patientId: p, granteePractitionerIds: [k2.practitionerId] }),
    ]);
    expect(a.ok && b.ok).toBe(true);
    expect([a, b].map((x) => (x.ok ? x.data.created : -1)).sort()).toEqual([0, 1]);
    expect(await live({ patientId: p })).toHaveLength(1);
    expect(await auditsOf(p, "hc.grant")).toHaveLength(1);
  });

  it("[HCR-G10] compartir una enmienda comparte la RAÍZ; una anulada o una de otro paciente no se comparte", async () => {
    const p = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId });
    const root = await insertNote({ author: k1, patientId: p });
    const amend = await insertNote({ author: k1, patientId: p, amendsNoteId: root });
    const voided = await insertNote({ author: k1, patientId: p, voided: true });
    asUser(k1.userId);
    expect(await shareClinicalRecord({ kind: "NOTE", recordId: amend, granteePractitionerIds: [k2.practitionerId] })).toMatchObject({ ok: true, data: { created: 1 } });
    const [g] = await live({ patientId: p });
    expect(g).toMatchObject({ scope: "NOTE", noteId: root });
    // La raíz ya estaba compartida: compartir la raíz otra vez = «ya estaba», sin un segundo vivo.
    expect(await shareClinicalRecord({ kind: "NOTE", recordId: root, granteePractitionerIds: [k2.practitionerId] })).toMatchObject({ ok: true, data: { created: 0, alreadyShared: 1 } });
    expect(await shareClinicalRecord({ kind: "NOTE", recordId: voided, granteePractitionerIds: [k2.practitionerId] })).toEqual({ ok: false, error: C.noteNotShareable });
    // Un archivo sin autor (PA-13) no es de nadie.
    const orphan = await insertFile({ patientId: p, author: null });
    expect(await shareClinicalRecord({ kind: "FILE", recordId: orphan, granteePractitionerIds: [k2.practitionerId] })).toEqual({ ok: false, error: C.fileNotShareable });
    // Registro de otro consultorio = no existe.
    asUser(B.userId);
    expect(await shareClinicalRecord({ kind: "NOTE", recordId: root, granteePractitionerIds: [B.practitionerId] })).toEqual({ ok: false, error: C.recordNotFound });
    expect(await live({ patientId: p })).toHaveLength(1);
  });

  // ─── confirmar la sesión del suplente (C-HCR6; los [HCR-S*] son de R-SES, esto prueba la action de K-GRANT) ─────

  it("[HCR-GC1] confirma el responsable o un miembro PLAN; nunca el propio suplente; una vez; sin mover updatedAt", async () => {
    const p = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId });
    const plan = await createPlan(db, A, { patientId: p, sessions: 2, practitionerId: k1.practitionerId, sessionPractitionerId: k1.practitionerId });
    const pending = async (sessionId: string) =>
      db.session.update({
        where: { id: sessionId },
        data: {
          practitionerId: k3.practitionerId,
          notes: `HCR-SENTINEL-session-${k3.practitionerId}`,
          clinicalAuthorPractitionerId: k3.practitionerId,
          clinicalAuthorUserId: k3.userId,
          clinicalAuthoredAt: new Date(),
        },
        select: { updatedAt: true },
      });
    const [s1, s2] = plan.sessionIds;
    const u1 = await pending(s1);
    await pending(s2);

    asUser(k3.userId); // el suplente no es del equipo
    expect(await confirmSessionClinical({ sessionId: s1 })).toEqual({ ok: false, error: C.sessionConfirmForbidden });
    asUser(k2.userId);
    expect(await confirmSessionClinical({ sessionId: s1 })).toEqual({ ok: false, error: C.sessionConfirmForbidden });
    asUser(owner.userId); // el Titular no es del equipo por ser Titular
    expect(await confirmSessionClinical({ sessionId: s1 })).toEqual({ ok: false, error: C.sessionConfirmForbidden });

    asUser(k1.userId);
    const ok = await confirmSessionClinical({ sessionId: s1 });
    expect(ok.ok).toBe(true);
    expect(JSON.stringify(ok)).not.toMatch(SENT);
    expect(await confirmSessionClinical({ sessionId: s1 })).toEqual({ ok: false, error: C.sessionNothingToConfirm });
    const row = await db.session.findUniqueOrThrow({ where: { id: s1 } });
    expect(row).toMatchObject({ clinicalConfirmedByUserId: k1.userId, clinicalConfirmedByPractitionerId: k1.practitionerId });
    expect(row.clinicalConfirmedAt).not.toBeNull();
    expect(row.updatedAt.getTime()).toBe(u1.updatedAt.getTime());
    const [a] = await db.auditEvent.findMany({ where: { tenantId: A.tenantId, action: "hc.confirm", entityId: s1 } });
    expect(a.payload).toEqual({ programId: plan.programId, patientId: p, authorPractitionerId: k3.practitionerId });

    // Un miembro PLAN también confirma.
    await shareClinicalPlan({ programId: plan.programId, granteePractitionerIds: [k2.practitionerId] });
    asUser(k2.userId);
    expect((await confirmSessionClinical({ sessionId: s2 })).ok).toBe(true);
    // Otro consultorio no la encuentra.
    asUser(B.userId);
    expect(await confirmSessionClinical({ sessionId: s2 })).toEqual({ ok: false, error: C.sessionNotFound });
  });

  it("[HCR-GC2] el autor no se confirma a sí mismo aunque sea del equipo (CHECK) y sin autor no hay nada que confirmar", async () => {
    const p = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId });
    const plan = await createPlan(db, A, { patientId: p, sessions: 2, practitionerId: k1.practitionerId, sessionPractitionerId: k1.practitionerId });
    const [s1, s2] = plan.sessionIds;
    await db.session.update({
      where: { id: s1 },
      data: { clinicalAuthorPractitionerId: k2.practitionerId, clinicalAuthorUserId: k2.userId, clinicalAuthoredAt: new Date() },
    });
    asUser(k1.userId);
    await shareClinicalPlan({ programId: plan.programId, granteePractitionerIds: [k2.practitionerId] });
    asUser(k2.userId);
    expect(await confirmSessionClinical({ sessionId: s1 })).toEqual({ ok: false, error: C.sessionSelfConfirm });
    asUser(k1.userId);
    expect(await confirmSessionClinical({ sessionId: s2 })).toEqual({ ok: false, error: C.sessionNothingToConfirm });
  });

  // ─── [HCR-X] custodia (C-HCR7) ──────────────────────────────────────────────────────────────────────────────────

  it("[HCR-X1] el Titular con 2FA crea un CUSTODY por paciente con HC del que se fue; re-transferir reemplaza (SUPERSEDED)", async () => {
    const d = await addPractitioner(db, A);
    const pa = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId });
    const pb = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId });
    const pc = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId }); // sin HC de d
    await insertNote({ author: d, patientId: pa });
    await insertFile({ patientId: pb, author: d });
    await suspend(d);

    await titularWith2FA({ totp: true, stepUp: true });
    try {
      const r = await transferClinicalCustody({ fromPractitionerId: d.practitionerId, toPractitionerId: k3.practitionerId });
      expect(r).toEqual({ ok: true, data: { patients: 2, created: 2, superseded: 0 } });
      const rows = await live({ scope: "CUSTODY", authorPractitionerId: d.practitionerId });
      expect(rows.map((g) => g.patientId).sort()).toEqual([pa, pb].sort());
      for (const g of rows) {
        expect(g).toMatchObject({ granteePractitionerId: k3.practitionerId, source: "CUSTODY_TRANSFER", createdByUserId: owner.userId });
      }
      expect(await live({ patientId: pc })).toHaveLength(0);
      expect(await auditsOf(pa, "hc.grant")).toHaveLength(1);

      // Idempotente hacia el mismo destino; hacia otro, reemplaza.
      expect(await transferClinicalCustody({ fromPractitionerId: d.practitionerId, toPractitionerId: k3.practitionerId })).toEqual({
        ok: true,
        data: { patients: 2, created: 0, superseded: 0 },
      });
      expect(await transferClinicalCustody({ fromPractitionerId: d.practitionerId, toPractitionerId: k2.practitionerId })).toEqual({
        ok: true,
        data: { patients: 2, created: 2, superseded: 2 },
      });
      const all = await db.clinicalAccessGrant.findMany({ where: { tenantId: A.tenantId, scope: "CUSTODY", authorPractitionerId: d.practitionerId } });
      expect(all.filter((g) => g.revokedAt).every((g) => g.revokeReason === "SUPERSEDED" && g.granteePractitionerId === k3.practitionerId)).toBe(true);
      expect(all.filter((g) => !g.revokedAt).map((g) => g.granteePractitionerId)).toEqual([k2.practitionerId, k2.practitionerId]);

      // Cortar una custodia: solo el Titular, con 2FA, motivo CUSTODY_ENDED.
      const one = all.find((g) => !g.revokedAt)!;
      expect((await revokeClinicalGrant({ grantId: one.id })).ok).toBe(true);
      expect(await db.clinicalAccessGrant.findUniqueOrThrow({ where: { id: one.id } })).toMatchObject({ revokeReason: "CUSTODY_ENDED" });
    } finally {
      await titularOff2FA();
    }
  });

  it("[HCR-X2] sin 2FA o sin account.manage → error y nada escrito", async () => {
    const d = await addPractitioner(db, A);
    const p = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId });
    await insertNote({ author: d, patientId: p });
    await suspend(d);
    const input = { fromPractitionerId: d.practitionerId, toPractitionerId: k3.practitionerId };

    await titularWith2FA({ totp: false, stepUp: false });
    await expect(transferClinicalCustody(input)).rejects.toBeInstanceOf(TwoFactorSetupRequiredError);
    await titularWith2FA({ totp: true, stepUp: false });
    try {
      await expect(transferClinicalCustody(input)).rejects.toBeInstanceOf(StepUpRequiredError);
    } finally {
      await titularOff2FA();
    }
    for (const u of [k1.userId, k3.userId, sec.userId, bil.userId]) {
      asUser(u);
      expect(await transferClinicalCustody(input)).toEqual({ ok: false, error: C.custodyForbidden });
      expect(await listCustodyCandidates()).toEqual({ ok: false, error: C.custodyForbidden });
    }
    // Una custodia viva tampoco la corta un profesional (ni el custodio).
    const g = await db.clinicalAccessGrant.create({
      data: { tenantId: A.tenantId, patientId: p, scope: "CUSTODY", authorPractitionerId: d.practitionerId, granteePractitionerId: k3.practitionerId, source: "CUSTODY_TRANSFER", createdByUserId: owner.userId },
    });
    asUser(k3.userId);
    expect(await revokeClinicalGrant({ grantId: g.id })).toEqual({ ok: false, error: C.custodyForbidden });
    expect(await live({ patientId: p })).toHaveLength(1);
    expect(await auditsOf(p, "hc.grant")).toHaveLength(0);
  });

  it("[HCR-X3] el Titular ve solo conteos: ni la transferencia ni la lista llevan contenido", async () => {
    const d = await addPractitioner(db, A);
    const p1 = await addPatient(db, A, { assignedPractitionerId: d.practitionerId, firstName: "HCR-SENTINEL-name" });
    const p2 = await addPatient(db, A, { assignedPractitionerId: d.practitionerId });
    await insertNote({ author: d, patientId: p1 });
    await insertNote({ author: d, patientId: p2 });
    await suspend(d);
    await titularWith2FA({ totp: true, stepUp: true });
    try {
      const before = await listCustodyCandidates();
      expect(before.ok).toBe(true);
      const cand = before.ok ? before.data.candidates.find((c) => c.practitionerId === d.practitionerId) : undefined;
      expect(cand).toMatchObject({ patients: 2, custodians: [] });
      expect(before.ok && before.data.candidates.map((c) => c.practitionerId)).not.toContain(k1.practitionerId);
      expect(before.ok && before.data.recipients.map((r) => r.practitionerId)).not.toContain(d.practitionerId);
      const r = await transferClinicalCustody({ fromPractitionerId: d.practitionerId, toPractitionerId: k3.practitionerId });
      const after = await listCustodyCandidates();
      const cand2 = after.ok ? after.data.candidates.find((c) => c.practitionerId === d.practitionerId) : undefined;
      expect(cand2?.custodians).toEqual([expect.objectContaining({ practitionerId: k3.practitionerId, patients: 2 })]);
      const out = JSON.stringify([before, r, after]);
      expect(out).not.toMatch(SENT);
      expect(out).not.toContain(p1);
      expect(out).not.toContain(p2);
      const audits = await db.auditEvent.findMany({ where: { tenantId: A.tenantId, action: "hc.grant", entityId: { in: [p1, p2] } } });
      expect(audits).toHaveLength(2);
      expect(JSON.stringify(audits)).not.toMatch(SENT);
    } finally {
      await titularOff2FA();
    }
  });

  it("[HCR-X4] el custodio actúa como autor de la HC del que se fue (comparte y revoca)", async () => {
    const d = await addPractitioner(db, A);
    const p = await addPatient(db, A, { assignedPractitionerId: d.practitionerId });
    const note = await insertNote({ author: d, patientId: p });
    await suspend(d);
    await titularWith2FA({ totp: true, stepUp: true });
    try {
      expect((await transferClinicalCustody({ fromPractitionerId: d.practitionerId, toPractitionerId: k3.practitionerId })).ok).toBe(true);
    } finally {
      await titularOff2FA();
    }
    asUser(k3.userId);
    const r = await shareClinicalRecord({ kind: "NOTE", recordId: note, granteePractitionerIds: [k2.practitionerId] });
    expect(r).toMatchObject({ ok: true, data: { created: 1 } });
    expect((await revokeClinicalGrant({ grantId: r.ok ? r.data.grantIds[0] : "" })).ok).toBe(true);
    // El Titular (que hizo la transferencia) no actúa como autor.
    asUser(owner.userId);
    expect(await shareClinicalRecord({ kind: "NOTE", recordId: note, granteePractitionerIds: [k2.practitionerId] })).toEqual({ ok: false, error: C.notAuthor });
  });

  // Depende de K-VIS (custodia → `full`), K-CAP (anular ajena = custodio, EV2-D15 enmendado) y R-HC (el gate pasa
  // `custodyAuthorIds` del scope a `voidDecision`). Dado vuelta por R-HC (W2).
  it("[HCR-X4b] el custodio ve y anula la ficha del que se fue", async () => {
    const d = await addPractitioner(db, A);
    const p = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId });
    const note = await insertNote({ author: d, patientId: p });
    await suspend(d);
    await db.clinicalAccessGrant.create({
      data: { tenantId: A.tenantId, patientId: p, scope: "CUSTODY", authorPractitionerId: d.practitionerId, granteePractitionerId: k3.practitionerId, source: "CUSTODY_TRANSFER", createdByUserId: owner.userId },
    });
    asUser(k3.userId);
    expect(JSON.stringify(await getPatientTimeline({ patientId: p }))).toContain(`HCR-SENTINEL-note-${d.practitionerId}`);
    const v = await voidClinicalNote({ noteId: note, expectedRevision: 1, reason: "Cargada en el paciente equivocado" });
    expect(v.ok).toBe(true);
  });

  it("[HCR-X5] destino no clínico, suspendido, de otro consultorio o el mismo; origen que todavía atiende → error", async () => {
    const d = await addPractitioner(db, A);
    const p = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId });
    await insertNote({ author: d, patientId: p });
    const k1Patient = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId });
    await insertNote({ author: k1, patientId: k1Patient });
    const s = await addPractitioner(db, A);
    await suspend(s);
    await suspend(d);
    await titularWith2FA({ totp: true, stepUp: true });
    try {
      const t = (to: string, from = d.practitionerId) => transferClinicalCustody({ fromPractitionerId: from, toPractitionerId: to });
      expect(await t(secPro.practitionerId)).toEqual({ ok: false, error: C.recipientInvalid });
      expect(await t(s.practitionerId)).toEqual({ ok: false, error: C.recipientInvalid });
      expect(await t(B.practitionerId)).toEqual({ ok: false, error: C.recipientInvalid });
      expect(await t(d.practitionerId)).toEqual({ ok: false, error: C.custodySame });
      expect(await t(k3.practitionerId, k1.practitionerId)).toEqual({ ok: false, error: C.custodyFromActive });
      expect(await t(k3.practitionerId, B.practitionerId)).toEqual({ ok: false, error: C.custodyFromNotFound });
      // Se fue sin HC: nada que transferir.
      const empty = await addPractitioner(db, A);
      await suspend(empty);
      expect(await t(k3.practitionerId, empty.practitionerId)).toEqual({ ok: false, error: C.custodyNothing });
    } finally {
      await titularOff2FA();
    }
    expect(await live({ scope: "CUSTODY", authorPractitionerId: { in: [d.practitionerId, k1.practitionerId] } })).toHaveLength(0);
  });
  // W1-REV-1 (INT-W1, default seguro; lo confirma Martin): el Titular que atiende no se nombra custodio mientras haya
  // otro profesional que atienda (vería el contenido de una HC ajena, contra la decisión 7). Si es el único, sí.
  it("[HCR-X6] el Titular no se transfiere a sí mismo la HC de quien se fue, salvo que sea el único que atiende", async () => {
    const d = await addPractitioner(db, A);
    const p = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId });
    await insertNote({ author: d, patientId: p });
    await suspend(d);
    await titularWith2FA({ totp: true, stepUp: true });
    // Todas las membresías vivas del consultorio salvo el Titular (las de casos anteriores también): se restauran al final.
    const others = await db.membership.findMany({
      where: { tenantId: A.tenantId, disabledAt: null, userId: { not: owner.userId } },
      select: { userId: true },
    });
    try {
      const self = () => transferClinicalCustody({ fromPractitionerId: d.practitionerId, toPractitionerId: owner.practitionerId });
      expect(await self()).toEqual({ ok: false, error: C.custodySelf });
      expect(await live({ scope: "CUSTODY", authorPractitionerId: d.practitionerId })).toHaveLength(0);
      // Único que atiende: no hay a quién más dársela.
      await db.membership.updateMany({
        where: { tenantId: A.tenantId, userId: { in: others.map((o) => o.userId) } },
        data: { disabledAt: new Date(), disabledReason: "MANUAL" },
      });
      expect(await self()).toEqual({ ok: true, data: { patients: 1, created: 1, superseded: 0 } });
      const rows = await live({ scope: "CUSTODY", authorPractitionerId: d.practitionerId });
      expect(rows.map((g) => g.granteePractitionerId)).toEqual([owner.practitionerId]);
    } finally {
      await db.membership.updateMany({
        where: { tenantId: A.tenantId, userId: { in: others.map((o) => o.userId) } },
        data: { disabledAt: null, disabledReason: null },
      });
      await titularOff2FA();
    }
  });
});
