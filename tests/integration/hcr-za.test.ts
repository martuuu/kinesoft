/**
 * BC2 · cierre Z · ZA (revisión de SEGURIDAD de la HC por registro, 13-nov). Tests de ATAQUE `[HCR-ZA<n>]`: cada uno
 * es un escenario por el que un actor ve (o deduce) HC que C-HCR2 no le da, o rompe un contrato literal (C-HCR4,
 * C-HCR5, C-HCR7). Nacen `it.fails` (el ataque HOY funciona); ZF1 los da vuelta a `it` al aplicar el fix exacto que
 * dejó ZA en `wip-20/bc2-hallazgos.md` «## ZA». Nunca borrarlos.
 * ZF1 (cierre Z, 13-nov): ZA1..5 dados vuelta a `it` con su fix; ZA2b (la defensa del resolver: una custodia cuyo autor
 * volvió a atender no cuenta aunque nadie la haya revocado), ZA3b (hc.grant del atajo y diagnóstico del autor) y ZA4b
 * (compartir el plan sin datos `full`) son casos nuevos de ZF1.
 *
 * Tres roles de base: `npm run test:integration -- hcr-za` (kinesoft_app, RLS), `:owner` (BYPASSRLS = prod) y
 * `:service`. Se mockea SOLO lo externo: la sesión de Supabase (token con `aal`/`session_id` para la 2FA real de la
 * custodia, molde `hcr-grants`) y las cookies (integration-setup). Las actions son las REALES.
 *
 * Datos sintéticos: centinelas `HCR-SENTINEL-<tipo>-<autor>` (nunca `.docs/*.csv|xlsx`).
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
import { shareAuthorClinicalRecord, shareClinicalPlan, shareClinicalRecord, transferClinicalCustody } from "@/lib/clinical-grants";
import { createClinicalNote } from "@/lib/clinical-notes";
import { getPatientTimeline } from "@/lib/clinical-notes-read";
import { getPatientActivity, setPatientDiagnosis } from "@/lib/patients";
import { updatePlanDetails } from "@/lib/plans-lifecycle";
import { PLAN_NOTES_TEAM_ONLY } from "@/lib/plans-lifecycle-internal";
import { updateBooking } from "@/lib/bookings";
import { reactivateMember, suspendMember } from "@/lib/invitations";
import { patientAccessFor } from "@/lib/visibility";
import { setStepUpCookie, STEP_UP_COOKIE, TWO_FACTOR_COOKIE } from "@/lib/two-factor-cookie";
import { asUser } from "@/tests/helpers/actor";
import { createPlan, nextSlot } from "@/tests/helpers/plan-factory";
import {
  addPatient,
  addPractitioner,
  createEphemeralTenant,
  ownerClient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { getActor } from "@/lib/session";

const RUN = process.env.INTEGRATION === "1";

type Pro = { userId: string; practitionerId: string };

describe.skipIf(!RUN)("[HCR-ZA] ataques a la HC por registro (cierre Z de BC2)", () => {
  let db: PrismaClient;
  let A: EphemeralTenant; // consultorio principal; su OWNER atiende (Titular clínico)
  let owner: Pro;
  let k1: Pro; // autor
  let k2: Pro;
  let k3: Pro;

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    owner = { userId: A.userId, practitionerId: A.practitionerId };
    k1 = await addPractitioner(db, A);
    k2 = await addPractitioner(db, A);
    k3 = await addPractitioner(db, A);
  });
  afterAll(async () => {
    tok.claims = null;
    await A?.cleanup();
    await db?.$disconnect();
  });
  afterEach(() => {
    tok.claims = null;
    cookies().delete(TWO_FACTOR_COOKIE);
    cookies().delete(STEP_UP_COOKIE);
  });

  async function insertNote(t: EphemeralTenant, o: { author: Pro; patientId: string }): Promise<string> {
    const id = `hcrza-note-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "ClinicalNote" (id, "tenantId", "patientId", body, "occurredAt", "authorUserId",
         "authorPractitionerId", "authorName", "idempotencyKey", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, now() AT TIME ZONE 'UTC', $5, $6, 'Kine HCR', $7, now() AT TIME ZONE 'UTC',
               now() AT TIME ZONE 'UTC')`,
      id,
      t.tenantId,
      o.patientId,
      `HCR-SENTINEL-note-${o.author.practitionerId}`,
      o.author.userId,
      o.author.practitionerId,
      randomUUID()
    );
    return id;
  }

  async function titularWith2FA(t: EphemeralTenant) {
    await db.userProfile.update({ where: { id: t.userId }, data: { twoFactorTotp: true } });
    tok.claims = { session_id: `sess-${t.userId}`, aal: "aal2" };
    setStepUpCookie(t.userId, `sess-${t.userId}`);
    asUser(t.userId);
  }
  async function titularOff2FA(t: EphemeralTenant) {
    await db.userProfile.update({ where: { id: t.userId }, data: { twoFactorTotp: false } });
    tok.claims = null;
  }

  // ─── ZA-1 · oráculo de igualdad sobre las notas del plan (C-HCR4 / C-HCR6) ─────────────────────────────────────

  it(
    "[HCR-ZA1] un no-equipo (Titular) distingue «el plan tiene notas» y confirma su texto con updatePlanDetails",
    async () => {
      const p = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId });
      const withNotes = await createPlan(db, A, {
        patientId: p,
        sessions: 0,
        practitionerId: k1.practitionerId,
        data: { notes: "HCR-SENTINEL-plannotes-k1" },
      });
      const withoutNotes = await createPlan(db, A, { patientId: p, sessions: 0, practitionerId: k1.practitionerId });
      const at = async (id: string) =>
        (await db.treatmentProgram.findUniqueOrThrow({ where: { id }, select: { updatedAt: true } })).updatedAt.toISOString();

      asUser(owner.userId); // Titular que atiende: plans.manage + datos full, NO es equipo del plan de k1
      const a = await updatePlanDetails({ programId: withNotes.programId, expectedUpdatedAt: await at(withNotes.programId), notes: null });
      const b = await updatePlanDetails({ programId: withoutNotes.programId, expectedUpdatedAt: await at(withoutNotes.programId), notes: null });
      const guess = await updatePlanDetails({
        programId: withNotes.programId,
        expectedUpdatedAt: await at(withNotes.programId),
        notes: "HCR-SENTINEL-plannotes-k1",
      });
      // Seguro: quien no es del equipo recibe SIEMPRE el mismo rechazo si manda `notes`, haya o no notas y adivine o no.
      for (const r of [a, b, guess]) expect(r).toEqual({ ok: false, error: PLAN_NOTES_TEAM_ONLY });
    }
  );

  // ─── ZA-2 · la custodia sobrevive a la reactivación: el Titular se lleva la HC de un colega ACTIVO (C-HCR7) ─────

  it(
    "[HCR-ZA2] Titular solo: suspende al autor, se transfiere su HC (único que atiende) y lo reactiva → sigue leyendo",
    async () => {
      const T = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
      try {
        const d = await addPractitioner(db, T);
        const p = await addPatient(db, T, { assignedPractitionerId: d.practitionerId });
        await insertNote(T, { author: d, patientId: p });
        const m = await db.membership.findFirstOrThrow({ where: { tenantId: T.tenantId, userId: d.userId }, select: { id: true } });

        await titularWith2FA(T);
        try {
          expect((await suspendMember(m.id)).ok).toBe(true);
          const tr = await transferClinicalCustody({ fromPractitionerId: d.practitionerId, toPractitionerId: T.practitionerId });
          expect(tr.ok).toBe(true); // hoy pasa: el Titular quedó como único que atiende (excepción de W1-REV-1)
          expect((await reactivateMember(m.id)).ok).toBe(true);
        } finally {
          await titularOff2FA(T);
        }
        // d vuelve a atender; su HC no es «de alguien que se fue». C-HCR7: el Titular ve solo conteos, nunca contenido.
        asUser(T.userId);
        expect(JSON.stringify(await getPatientTimeline({ patientId: p }))).not.toContain(`HCR-SENTINEL-note-${d.practitionerId}`);
        const liveCustody = await db.clinicalAccessGrant.count({
          where: { tenantId: T.tenantId, scope: "CUSTODY", authorPractitionerId: d.practitionerId, revokedAt: null },
        });
        expect(liveCustody).toBe(0);
      } finally {
        await T.cleanup();
      }
    }
  );

  // ─── ZA-3 · la Actividad del paciente lista las fichas de otros autores (autor, tipo, fecha) ───────────────────

  it("[HCR-ZA3] getPatientActivity muestra «Ficha cargada» de una ficha que el actor no ve (noteId, autor, tipo)", async () => {
    const p = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId });
    asUser(k1.userId);
    const created = await createClinicalNote({ patientId: p, body: "HCR-SENTINEL-note-za3", idempotencyKey: randomUUID() });
    expect(created.ok).toBe(true);
    const noteId = created.ok ? created.data.note.id : "";

    asUser(owner.userId); // Titular que atiende: datos full, no ve la ficha de k1 (decisión 7)
    expect(JSON.stringify(await getPatientTimeline({ patientId: p }))).not.toContain("HCR-SENTINEL-note-za3");
    const feed = await getPatientActivity(p, { limit: 200 });
    // Seguro: ningún evento de una ficha invisible (ni su id, ni que existe, ni quién ni cuándo la escribió).
    expect(feed.filter((e) => JSON.stringify(e.payload ?? {}).includes(noteId))).toEqual([]);
  });

  // ─── ZA-4 · compartir un registro sin acceso de datos le abre la ficha (datos full) a un colega (C-HCR1/C-HCR5) ─

  it("[HCR-ZA4] el autor SIN datos full comparte su ficha y el destinatario pasa a tener datos full del paciente", async () => {
    const p = await addPatient(db, A, { assignedPractitionerId: k2.practitionerId }); // a cargo k2; k1 sin turno ni grant
    const note = await insertNote(A, { author: k1, patientId: p });
    asUser(k1.userId);
    expect(await patientAccessFor(await getActor(), p)).toBe("basic");
    const r = await shareClinicalRecord({ kind: "NOTE", recordId: note, granteePractitionerIds: [k3.practitionerId] });
    // Seguro (mismo gate que el atajo AUTHOR desde INT-W2, HCR-R-PAT-H3): sin datos full no abre la ficha a nadie.
    expect(r.ok).toBe(false);
    expect(await db.clinicalAccessGrant.count({ where: { tenantId: A.tenantId, patientId: p, noteId: note } })).toBe(0);
  });

  // ─── ZA-5 · re-vincular un turno con texto ajeno lo mueve a otra HC sin verlo (C-HCR9) ─────────────────────────

  it("[HCR-ZA5] el Titular (no ve el texto del turno de k1) cambia el paciente del turno y arrastra ese texto", async () => {
    const p1 = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId });
    const p2 = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId });
    const b = await db.booking.create({
      data: {
        tenantId: A.tenantId,
        patientId: p1,
        practitionerId: k1.practitionerId,
        serviceId: A.serviceId,
        scheduledFor: nextSlot(),
        durationMin: 45,
        idempotencyKey: randomUUID(),
        status: "CONFIRMED",
        copagoCents: 0,
        title: "HCR-SENTINEL-bookingtext-k1",
        description: "HCR-SENTINEL-bookingtext-k1",
        notes: "HCR-SENTINEL-bookingtext-k1",
      },
      select: { id: true, updatedAt: true },
    });
    asUser(owner.userId);
    const u = await updateBooking({ id: b.id, patientId: p2, expectedUpdatedAt: b.updatedAt.toISOString() });
    // Seguro: como la Secretaria (`clinical-relink`), quien no escribe el texto del turno no lo cambia de paciente.
    expect(u.ok).toBe(false);
    expect((await db.booking.findUniqueOrThrow({ where: { id: b.id }, select: { patientId: true } })).patientId).toBe(p1);
  });

  // ─── ZF1 · casos nuevos ──────────────────────────────────────────────────────────────────────────────────────────

  it("[HCR-ZA2b] defensa del resolver: una CUSTODY viva cuyo autor ATIENDE no abre nada; si deja de atender, vuelve", async () => {
    const d = await addPractitioner(db, A); // autor
    const c = await addPractitioner(db, A); // custodio
    const p = await addPatient(db, A, { assignedPractitionerId: c.practitionerId });
    const note = await insertNote(A, { author: d, patientId: p });
    // Escrita directo (como la dejaría un camino futuro que reabre al autor sin pasar por `endCustodyOfReturningAuthorInTx`).
    await db.clinicalAccessGrant.create({
      data: {
        tenantId: A.tenantId, patientId: p, scope: "CUSTODY", authorPractitionerId: d.practitionerId,
        granteePractitionerId: c.practitionerId, source: "CUSTODY_TRANSFER", createdByUserId: A.userId,
      },
    });
    const sentinel = `HCR-SENTINEL-note-${d.practitionerId}`;
    asUser(c.userId);
    // Autor activo: ni lectura (resolver) ni «actuar como autor» (custodyAuthorsInTx) por la custodia.
    expect(JSON.stringify(await getPatientTimeline({ patientId: p }))).not.toContain(sentinel);
    const share = await shareClinicalRecord({ kind: "NOTE", recordId: note, granteePractitionerIds: [k3.practitionerId] });
    expect(share.ok).toBe(false);
    // El autor deja de atender (suspendido): la custodia vuelve a valer (C-HCR7), sin tocar el grant.
    await db.membership.updateMany({ where: { tenantId: A.tenantId, userId: d.userId }, data: { disabledAt: new Date() } });
    try {
      asUser(c.userId);
      expect(JSON.stringify(await getPatientTimeline({ patientId: p }))).toContain(sentinel);
    } finally {
      await db.membership.updateMany({ where: { tenantId: A.tenantId, userId: d.userId }, data: { disabledAt: null } });
    }
  });

  it("[HCR-ZA3b] Actividad: el atajo (hc.grant) y el diagnóstico de k1 no le aparecen al Titular; a k1 y al destinatario sí", async () => {
    const p = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId });
    asUser(k1.userId);
    const g = await shareAuthorClinicalRecord({ patientId: p, granteePractitionerIds: [k2.practitionerId] });
    expect(g.ok).toBe(true);
    const grantId = g.ok ? g.data.grantIds[0] : "";
    expect((await setPatientDiagnosis(p, "HCR-SENTINEL-dx-k1", "HCR-SENTINEL-dx-k1")).ok).toBe(true);
    const actionsOf = async (u: string) => {
      asUser(u);
      return (await getPatientActivity(p, { limit: 200 })).map((e) => ({ action: e.action, grant: JSON.stringify(e.payload ?? {}).includes(grantId) }));
    };
    const titular = await actionsOf(owner.userId);
    expect(titular.filter((e) => e.grant || e.action === "patient.diagnosis.update")).toEqual([]);
    const author = await actionsOf(k1.userId);
    expect(author.some((e) => e.grant)).toBe(true);
    expect(author.some((e) => e.action === "patient.diagnosis.update")).toBe(true);
    const grantee = await actionsOf(k2.userId); // ve la HC de k1 por el atajo: el permiso y el diagnóstico son visibles
    expect(grantee.some((e) => e.grant)).toBe(true);
    expect(grantee.some((e) => e.action === "patient.diagnosis.update")).toBe(true);
  });

  it("[HCR-ZA4b] el responsable SIN datos full no comparte el plan (PLAN también da datos full al destinatario)", async () => {
    const p = await addPatient(db, A, { assignedPractitionerId: k2.practitionerId }); // a cargo k2; k1 sin turno ni grant
    const plan = await createPlan(db, A, { patientId: p, sessions: 0, practitionerId: k1.practitionerId });
    asUser(k1.userId);
    expect(await patientAccessFor(await getActor(), p)).toBe("basic");
    const r = await shareClinicalPlan({ programId: plan.programId, granteePractitionerIds: [k3.practitionerId] });
    expect(r.ok).toBe(false);
    expect(await db.clinicalAccessGrant.count({ where: { tenantId: A.tenantId, patientId: p, programId: plan.programId } })).toBe(0);
  });
});
