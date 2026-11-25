/**
 * [ES4-S26p] Matriz de autorización del PORTAL del paciente (brief ES4 §5, tabla «Columnas portal»; ES4-D12: archivo
 * aparte de `authz-matrix.test.ts`, que es la matriz del staff).
 *
 * Por qué una matriz: el portal corre por el canal service (BYPASSRLS, sin Actor). La única barrera es el vínculo
 * `Patient.userId` por (tenantId, userId) que resuelve `requirePortalPatient` / `listPortalPatients`
 * (lib/portal-identity-internal.ts). Hasta ES4 se autorizaba por coincidencia de email y una ficha sin vincular ya
 * mostraba PHI (AUDIT `portal-auth-por-email-no-userid`). Cada celda de la tabla se prueba acá contra Postgres con el
 * símbolo REAL (actions, lecturas y pages), y cada ⛔ afirma que no se escribió NADA (fichas, EVA, pedidos,
 * notificaciones, notas clínicas: foto antes/después de todas las filas de los consultorios del test).
 *
 * Sujetos (brief §5):
 *   P            vinculado en K (Kinesiología) · P-otro: vinculado en K2, pide con el slug de K
 *   P-sinvínculo verificado, con el email de una ficha de K sin `userId`
 *   P-sinverif   sesión con email SIN confirmar (y, peor caso, con su ficha de K ya vinculada)
 *   STAFF        Membership en otro consultorio (O), con una ficha en K con su email y encima vinculada (§5.22)
 *   P-General    vinculado en G (Clínica general: sin `planes`, `evaluaciones` ni `ejercicios`), con filas de plan viejas
 *   P-susp       vinculado en S (Kinesiología suspendida, `surfacesOpen = false`)
 *
 * Fila «sin evoluciones»: cada ficha de los sujetos tiene una evolución sembrada con textos centinela; se barre el
 * payload SERIALIZADO de todas las lecturas, actions y pages del portal (los props de los server components son lo que
 * viaja en el RSC) y no puede aparecer ni el contenido ni el identificador del modelo.
 *
 * Lo que la tabla dice y el código no hace queda como `it.fails("[ES4-S26p] …")` (hallazgo; no se toca producción).
 *
 * Fronteras mockeadas: la sesión de Supabase (con `email_confirmed_at` controlable, para P-sinverif), la consulta de
 * proveedores OAuth de la home (red a GoTrue) y, solo con el interruptor prendido, la caída de la base de audit
 * ([FC-1e], para el 503 de la descarga).
 *
 * [FC-1e] «Documentos» (T4, C-FC8): filas `it.fails` de lo compartido con el paciente (solo el propio y vivo, ningún
 * id de nota, staff → 404, audit antes de los bytes). Las dan vuelta FC-2h (lectura + ruta) y FC-4a (páginas).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";

/** Sesión de Supabase del test: `confirmed = false` es P-sinverif. */
const session = vi.hoisted(() => ({ user: null as null | { id: string; email: string; confirmed: boolean } }));
vi.mock("@/lib/supabase/server", () => ({
  getSupabaseServerClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: null }, error: null }),
      getUser: async () => ({
        data: {
          user: session.user
            ? {
                id: session.user.id,
                email: session.user.email,
                email_confirmed_at: session.user.confirmed ? new Date(0).toISOString() : null,
                user_metadata: {},
              }
            : null,
        },
        error: null,
      }),
    },
  }),
}));
vi.mock("@/lib/oauth-providers-public", () => ({ visibleOAuthProviders: async () => ["google"] }));

/**
 * [FC-1e] Frontera «la base de auditoría no responde»: la descarga del portal tiene que fallar cerrada (503 sin bytes,
 * C-FC8). Es la única forma de provocarlo sin tirar Postgres; con `on = false` corre el `auditSecurityEvent` REAL.
 */
const auditFault = vi.hoisted(() => ({ on: false }));
vi.mock("@/lib/audit", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/audit")>();
  return {
    ...real,
    auditSecurityEvent: async (...args: Parameters<typeof real.auditSecurityEvent>) => {
      if (auditFault.on) throw new Error("[FC-1e] audit caído (falla inyectada)");
      return real.auditSecurityEvent(...args);
    },
  };
});

// La config de integración compila JSX con el runtime clásico: las pages se ejecutan como funciones (server components).
import * as ReactNs from "react";
(globalThis as { React?: unknown }).React = ReactNs;

import { getPortalAuth, getPortalPlan } from "@/lib/portal";
import { getPortalAccount, getPortalAccountPage } from "@/lib/portal-account";
import { getPortalExercisesView } from "@/lib/portal-exercises";
import { requestPortalProfileChange } from "@/lib/portal-profile";
import { loadPortalProfile } from "@/lib/portal-profile-internal";
import { requirePortalPatient } from "@/lib/portal-identity-internal";
import { linkPortalByInvite } from "@/lib/portal-vincular";
import { makePortalInviteToken } from "@/lib/portal-invite-token";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { PORTAL_DOCUMENTS_COPY } from "@/lib/portal-copy";
import PortalHome from "@/app/(portal)/portal/(hub)/page";
import PortalMe from "@/app/(portal)/portal/me/page";
import PortalTenantPage from "@/app/(portal)/portal/c/[slug]/page";
import { GET as portalAccountRedirect } from "@/app/(portal)/portal/c/[slug]/cuenta/route";
import PortalPaymentsPage from "@/app/(portal)/portal/c/[slug]/pagos/page";
import { getPortalPaymentsPage } from "@/lib/portal-payments-page-internal";
import PortalExercisesPage from "@/app/(portal)/portal/c/[slug]/ejercicios/page";
import {
  ownerClient,
  createEphemeralTenant,
  addPatient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { addPlanBooking, addPlanSession, createPlan } from "@/tests/helpers/plan-factory";
// [PP-MTX] (W5) C-PP5: turnos, gestión del invitado, pagos, cuenta, push, ejercicios compartidos y reclamo.
import { cookies } from "next/headers";
import { getGuestBookingDetail, getPortalBookingDetail, getPortalBookings } from "@/lib/portal-bookings-internal";
import {
  cancelPortalBookingAction,
  listPortalRescheduleSlots,
  notifyPortalCannotAttendAction,
  reschedulePortalBookingAction,
  startPortalBookingPaymentAction,
} from "@/lib/portal-booking-manage";
import {
  BOOKING_MANAGE_COOKIE,
  bookingManageLinkPath,
  makeBookingManageCookie,
  signBookingManageToken,
} from "@/lib/booking-manage-token";
import { getPortalPaymentReceipt, startPortalPlanPayment } from "@/lib/portal-payments-page-internal";
import { POST as portalPayPOST } from "@/app/(portal)/portal/c/[slug]/pagos/pagar/route";
import {
  addAddress,
  archiveAddress,
  getMyAccount,
  requestAccountDeletion,
  setPrimaryAddress,
  updateAddress,
  updateBillingData,
  updateMyProfile,
} from "@/lib/patient-user-profile";
import {
  deletePortalPushSubscription,
  getPortalPushSettings,
  savePortalPushSubscription,
  setPortalDayReminder,
} from "@/lib/portal-push";
import { getMyWhatsAppConsent, setMyWhatsAppConsent } from "@/lib/portal-whatsapp-consent";
import { loadPortalClinicProfile } from "@/lib/portal-profile-internal";
import { consumePortalClaimOnSignIn } from "@/lib/portal-claim";
import { PORTAL_CLAIM_COOKIE, makePortalClaimCookie, makePortalClaimMailToken } from "@/lib/portal-claim-token";
import { GET as portalClaimEntry } from "@/app/(portal)/portal/reclamar/route";
import { GET as guestCanjeGET } from "@/app/(booking)/booking/[id]/gestionar/canje/route";
import ClinicBookingsPage from "@/app/(portal)/portal/c/[slug]/turnos/page";
import ClinicBookingPage from "@/app/(portal)/portal/c/[slug]/turnos/[id]/page";
import ClinicBookingReschedulePage from "@/app/(portal)/portal/c/[slug]/turnos/[id]/reprogramar/page";
import PaymentReceiptPage from "@/app/(portal)/portal/c/[slug]/pagos/[id]/page";
import ClinicProfilePage from "@/app/(portal)/portal/c/[slug]/perfil/page";
import ClinicTreatmentPage from "@/app/(portal)/portal/c/[slug]/tratamiento/page";
import PortalExerciseDetailPage from "@/app/(portal)/portal/c/[slug]/ejercicios/[id]/page";
import PortalEditAddressPage from "@/app/(portal)/portal/(hub)/perfil/domicilios/[id]/page";
import { connectFakeAccount, installFakeMp, setPaymentPolicy, type InstalledFakeMp } from "@/tests/helpers/mp-connect-fake";
import { ppMtxAccountDtos, ppMtxKeys, ppMtxSerialize, ppMtxState } from "@/tests/helpers/pp-mtx";

const RUN = process.env.INTEGRATION === "1";
const DAY = 86_400_000;

type Account = { id: string; email: string };

/** Allowlist literal de `PortalAccountDTO` (brief §3.5): cualquier otra clave en el DTO rompe la celda «✅ allowlist». */
const ACCOUNT_KEYS = new Set([
  "plans",
  "looseBookings",
  "totals",
  "programId",
  "title",
  "sessionWord",
  "agreed",
  "collectedCents",
  "pendingCents",
  "creditCents",
  "inProcessCents",
  "id",
  "date",
  "serviceName",
  "amount",
  "paid",
  "inProcess",
  "pending",
  "cancelled",
  "kind",
  "cents",
  // PP PLANPAY-b (P3 + H-PPA-4; sumadas por INT-W3, PLANPAY-b actualizó `portal-account.test` pero no esta matriz):
  // estado del plan, «Falta pagar» (null = «A confirmar») y «Saldo a favor» por plan y en `totals`. Plata del propio
  // paciente, sin PHI ni ids nuevos.
  "status",
  "dueCents",
  "overpaidCents",
]);

function allKeys(v: unknown, out: string[] = []): string[] {
  if (Array.isArray(v)) v.forEach((x) => allKeys(x, out));
  else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      out.push(k);
      allKeys(x, out);
    }
  }
  return out;
}

/** Serializa lo que viaja: datos y props de los elementos (las funciones/símbolos no viajan; los ciclos se cortan). */
function serialize(v: unknown): string {
  const seen = new WeakSet<object>();
  return JSON.stringify(v, (_k, x) => {
    if (typeof x === "function" || typeof x === "symbol") return undefined;
    if (x && typeof x === "object") {
      if (seen.has(x)) return undefined;
      seen.add(x);
    }
    return x;
  });
}

/** Resultado de una page: lo que devolvió, o el 404 / redirect que tiró Next. */
type PageOutcome = { kind: "ok"; tree: unknown } | { kind: "notFound" } | { kind: "redirect"; url: string };
async function pageOf(p: Promise<unknown> | unknown): Promise<PageOutcome> {
  try {
    return { kind: "ok", tree: await p };
  } catch (err) {
    const digest = (err as { digest?: unknown }).digest;
    if (digest === "NEXT_NOT_FOUND") return { kind: "notFound" };
    if (typeof digest === "string" && digest.startsWith("NEXT_REDIRECT")) {
      return { kind: "redirect", url: digest.split(";")[2] ?? "" };
    }
    throw err;
  }
}

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

describe.skipIf(!RUN)("[ES4-S26p] matriz de autorización del portal", () => {
  let db: PrismaClient;
  let K: EphemeralTenant; // Kinesiología: planes + evaluaciones + ejercicios + turnero
  let K2: EphemeralTenant; // otro Kine (P-otro)
  let G: EphemeralTenant; // Clínica general
  let G2: EphemeralTenant; // otro General (vínculo por invitación de P-General)
  let O: EphemeralTenant; // consultorio del STAFF
  let S: EphemeralTenant; // Kine suspendido
  const profiles: string[] = [];

  // Sujetos.
  let P: Account, POtro: Account, PFree: Account, PUnver: Account, PGen: Account, PSusp: Account;
  let STAFF: Account;

  // Fichas.
  let pK: string, pOtherK: string, pOtroK2: string, pFreeK: string, pUnverK: string, pStaffK: string, pG: string;
  let pSusp: string;

  // Planes / sesiones.
  let planK: string, sK: string, sOtherK: string, sUnverK: string, sStaffK: string, sG: string, sSusp: string;
  let looseK: string, looseG: string, legacyPlanG: string;

  // Centinelas.
  const SFX = uniqueSuffix();
  const EVO_BODY = `EVO-CUERPO-${SFX}`;
  const EVO_TITLE = `EVO-TITULO-${SFX}`;
  const EVO_AUTHOR = `EVO-FIRMA-${SFX}`;
  const NOTE_PROGRAM = `NOTA-PLAN-${SFX}`;
  const NOTE_SESSION = `NOTA-SESION-${SFX}`;
  const NOTE_SE = `NOTA-EJERCICIO-${SFX}`;
  const MANEUVER = `Maniobra-${SFX}`;
  const NOTE_PATIENT = `NOTA-FICHA-${SFX}`;
  const evolutionIds: string[] = [];

  const account = async (): Promise<Account> => {
    const id = `test-s26p-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id, email: `${id}@test.local` } });
    profiles.push(id);
    return { id, email: `${id}@test.local` };
  };
  const as = (a: Account | null, confirmed = true) => {
    session.user = a ? { id: a.id, email: a.email, confirmed } : null;
  };
  const linked = async (t: EphemeralTenant, a: Account, data: Parameters<typeof addPatient>[2] = {}) => {
    const id = await addPatient(db, t, { email: a.email, notes: NOTE_PATIENT, ...data });
    await db.patient.update({ where: { id }, data: { userId: a.id } });
    return id;
  };
  /** Plan ACTIVE vinculado (con turno) de una sesión futura; notas del kine centinela en plan y sesión. */
  const plan = async (t: EphemeralTenant, patientId: string, daysAhead: number, title = "Plan lumbar") => {
    const program = await db.treatmentProgram.create({
      data: { tenantId: t.tenantId, patientId, title, startDate: new Date(), notes: NOTE_PROGRAM },
    });
    const scheduledFor = new Date(Date.now() + daysAhead * DAY);
    const sessionId = await addPlanSession(db, program.id, { index: 1, practitionerId: t.practitionerId, scheduledFor });
    await db.session.update({ where: { id: sessionId }, data: { notes: NOTE_SESSION } });
    await addPlanBooking(db, t, { programId: program.id, sessionId, patientId, scheduledFor });
    return { programId: program.id, sessionId };
  };
  const evolution = async (t: EphemeralTenant, patientId: string) => {
    const row = await db.clinicalNote.create({
      data: {
        tenantId: t.tenantId,
        patientId,
        kind: "EVOLUTION",
        title: EVO_TITLE,
        body: EVO_BODY,
        occurredAt: new Date(Date.now() - DAY),
        authorUserId: t.userId,
        authorPractitionerId: t.practitionerId,
        authorName: EVO_AUTHOR,
        idempotencyKey: randomUUID(),
      },
      select: { id: true },
    });
    evolutionIds.push(row.id);
  };

  /**
   * Foto de TODO lo que el portal podría escribir en los consultorios del test. Un ⛔ la compara antes/después: no
   * alcanza con mirar la fila «esperada» (un bug escribiría en otra).
   */
  const writeState = async () => {
    const tenantIds = [K, K2, G, G2, O, S].map((t) => t.tenantId);
    const [patients, eva, requests, notifications, notes, documents] = await Promise.all([
      db.patient.findMany({
        where: { tenantId: { in: tenantIds } },
        select: { id: true, userId: true, updatedAt: true, phone: true, email: true, notes: true },
        orderBy: { id: "asc" },
      }),
      db.evaScore.findMany({
        where: { patient: { tenantId: { in: tenantIds } } },
        select: { id: true, value: true, sessionId: true },
        orderBy: { id: "asc" },
      }),
      db.patientChangeRequest.findMany({
        where: { tenantId: { in: tenantIds } },
        select: { id: true, updatedAt: true, status: true },
        orderBy: { id: "asc" },
      }),
      db.notification.findMany({ where: { tenantId: { in: tenantIds } }, select: { id: true }, orderBy: { id: "asc" } }),
      db.clinicalNote.findMany({
        where: { tenantId: { in: tenantIds } },
        select: { id: true, updatedAt: true },
        orderBy: { id: "asc" },
      }),
      // [FC-1e] el portal solo LEE lo compartido: nunca crea ni revoca documentos.
      db.patientDocument.findMany({
        where: { tenantId: { in: tenantIds } },
        select: { id: true, revokedAt: true },
        orderBy: { id: "asc" },
      }),
    ]);
    return serialize({ patients, eva, requests, notifications, notes, documents });
  };
  /** ⛔: corre la llamada y afirma que no cambió nada. Devuelve el resultado para afirmar el rechazo. */
  async function refusedWithoutWrite<T>(run: () => Promise<T>): Promise<T> {
    __rateLimitInternals.reset();
    const before = await writeState();
    const r = await run();
    expect(await writeState()).toBe(before);
    return r;
  }

  beforeAll(async () => {
    db = ownerClient();
    K = await createEphemeralTenant(db);
    K2 = await createEphemeralTenant(db);
    G = await createEphemeralTenant(db, { vertical: "GENERAL" });
    G2 = await createEphemeralTenant(db, { vertical: "GENERAL" });
    O = await createEphemeralTenant(db);
    S = await createEphemeralTenant(db, { status: "SUSPENDED" });

    [P, POtro, PFree, PUnver, PGen, PSusp] = [
      await account(),
      await account(),
      await account(),
      await account(),
      await account(),
      await account(),
    ];
    STAFF = { id: O.userId, email: `${O.userId}@test.local` };

    // P en K: plan vinculado con ejercicio propio (notas del kine) + maniobra, turno suelto, evolución.
    pK = await linked(K, P);
    ({ programId: planK, sessionId: sK } = await plan(K, pK, 2));
    const puente = await db.exercise.create({
      data: { slug: `s26p-${uniqueSuffix()}`, name: "Puente de glúteos", tenantId: K.tenantId },
    });
    const maniobra = await db.exercise.create({
      data: { slug: `s26p-${uniqueSuffix()}`, name: MANEUVER, tenantId: K.tenantId, kind: "MANUAL_THERAPY" },
    });
    await db.sessionExercise.create({
      data: { sessionId: sK, exerciseId: puente.id, order: 0, sets: 3, reps: 12, notes: NOTE_SE },
    });
    await db.sessionExercise.create({ data: { sessionId: sK, exerciseId: maniobra.id, order: 1, sets: 1, reps: 1 } });
    looseK = await addPlanBooking(db, K, {
      patientId: pK,
      scheduledFor: new Date(Date.now() - 3 * DAY),
      status: "COMPLETED",
      copagoCents: 150_000,
    });
    await evolution(K, pK);

    // Otro paciente de K (sin cuenta), con su plan: su sesión no es de P.
    pOtherK = await addPatient(db, K);
    ({ sessionId: sOtherK } = await plan(K, pOtherK, 3, "Plan de otro paciente"));

    // P-otro: vinculado en K2.
    pOtroK2 = await linked(K2, POtro);
    await plan(K2, pOtroK2, 2, "Plan en K2");
    await evolution(K2, pOtroK2);

    // P-sinvínculo: ficha de K con su email, sin userId.
    pFreeK = await addPatient(db, K, { email: PFree.email, notes: NOTE_PATIENT });
    await plan(K, pFreeK, 4, "Plan de la ficha libre");
    await evolution(K, pFreeK);

    // P-sinverif: su ficha de K está vinculada (peor caso); la sesión no confirmó el email.
    pUnverK = await linked(K, PUnver);
    ({ sessionId: sUnverK } = await plan(K, pUnverK, 5, "Plan de sinverif"));
    await evolution(K, pUnverK);

    // STAFF: OWNER de O, con ficha en K con su email y vinculada (dato viejo, AUDIT §5.22).
    pStaffK = await linked(K, STAFF);
    ({ sessionId: sStaffK } = await plan(K, pStaffK, 6, "Plan del staff"));
    await evolution(K, pStaffK);

    // P-General: vinculado en G, con filas de plan viejas (el módulo no existe) y un turno suelto.
    pG = await linked(G, PGen);
    ({ programId: legacyPlanG, sessionId: sG } = await plan(G, pG, 2, "Plan legacy en General"));
    looseG = await addPlanBooking(db, G, {
      patientId: pG,
      scheduledFor: new Date(Date.now() - 2 * DAY),
      status: "COMPLETED",
      copagoCents: 40_000,
    });
    await evolution(G, pG);

    // P-susp: Kine suspendido.
    pSusp = await linked(S, PSusp);
    ({ sessionId: sSusp } = await plan(S, pSusp, 2, "Plan en suspendido"));
    await evolution(S, pSusp);
  });

  afterAll(async () => {
    // K primero: tiene una ficha vinculada al OWNER de O (FK Patient.userId → UserProfile de O).
    for (const t of [K, K2, G, G2, O, S]) await t?.cleanup();
    if (profiles.length) await db.userProfile.deleteMany({ where: { id: { in: profiles } } });
    await db?.$disconnect();
  });

  beforeEach(() => {
    __rateLimitInternals.reset();
    as(null);
  });

  // ── getPortalAuth ────────────────────────────────────────────────────────────────────────────────────────────────

  describe("getPortalAuth", () => {
    it("P en K: lista K con su plan", async () => {
      as(P);
      const auth = await getPortalAuth();
      expect(auth.signedIn).toBe(true);
      if (!auth.signedIn) return;
      expect(auth.patients.map((p) => [p.id, p.tenantSlug])).toEqual([[pK, K.slug]]);
      expect(auth.patients[0].programs.map((p) => p.id)).toEqual([planK]);
    });

    it("P-otro: lista K2, nunca K", async () => {
      as(POtro);
      const auth = await getPortalAuth();
      if (!auth.signedIn) throw new Error("debería tener sesión");
      expect(auth.patients.map((p) => p.tenantSlug)).toEqual([K2.slug]);
    });

    it("P-sinvínculo: sesión sin fichas (el email de la ficha no autoriza) y no se auto-vincula al leer", async () => {
      as(PFree);
      const auth = await refusedWithoutWrite(() => getPortalAuth());
      expect(auth).toMatchObject({ signedIn: true, patients: [] });
    });

    it("P-sinverif: signedIn:false aunque su ficha esté vinculada", async () => {
      as(PUnver, false);
      expect(await getPortalAuth()).toEqual({ signedIn: false });
    });

    it("STAFF: sesión sin fichas aunque tenga una vinculada con su email (§5.22)", async () => {
      as(STAFF);
      expect(await getPortalAuth()).toMatchObject({ signedIn: true, patients: [] });
    });

    it("P-General: lista G sin programs (gate `planes`) aunque haya filas de plan", async () => {
      as(PGen);
      const auth = await getPortalAuth();
      if (!auth.signedIn) throw new Error("debería tener sesión");
      expect(auth.patients.map((p) => p.tenantSlug)).toEqual([G.slug]);
      expect(auth.patients[0].programs).toEqual([]);
      expect(auth.patients[0].sections).not.toContain("plan");
      expect(serialize(auth)).not.toContain(legacyPlanG);
    });
  });

  // ── getPortalPlan ────────────────────────────────────────────────────────────────────────────────────────────────

  describe("getPortalPlan(K)", () => {
    it("P en K: su plan, sin notas del kine", async () => {
      as(P);
      const plan = await getPortalPlan(K.slug);
      expect(plan?.programId).toBe(planK);
      expect(plan?.sessions.map((s) => s.id)).toEqual([sK]);
      const json = serialize(plan);
      for (const s of [NOTE_PROGRAM, NOTE_SESSION, NOTE_SE, "\"notes\""]) expect(json).not.toContain(s);
    });

    it.each([
      ["P-otro", () => as(POtro)],
      ["P-sinvínculo", () => as(PFree)],
      ["P-sinverif", () => as(PUnver, false)],
      ["STAFF", () => as(STAFF)],
    ])("%s → null", async (_who, login) => {
      login();
      expect(await getPortalPlan(K.slug)).toBeNull();
    });

    it("P-General → null en G (sin `planes`) aunque el plan exista", async () => {
      as(PGen);
      expect(await getPortalPlan(G.slug)).toBeNull();
      expect(await getPortalPlan(K.slug)).toBeNull();
    });
  });

  // CF (30-oct, §28.1 punto 4): acá vivía la matriz de `submitCheckIn` (⛔ otro paciente / sin vínculo / sin verificar /
  // staff / General sin `evaluaciones`; ✅ EvaScore con note + sessionId). El check-in del portal se borró con la EVA:
  // no hay escritura que autorizar. Que no exista lo fija `[CF-L3]` en tests/integration/portal.test.ts.

  // ── Estado de cuenta ─────────────────────────────────────────────────────────────────────────────────────────────

  describe("cuenta /c/<slug>/cuenta → Pagos /c/<slug>/pagos (PP UI-PAY)", () => {
    it("✅ P en K: DTO por allowlist, con su plan y su turno suelto; la page de Pagos pinta", async () => {
      as(P);
      const acc = await getPortalAccount(K.slug);
      expect(acc).not.toBeNull();
      expect(allKeys(acc).filter((k) => !ACCOUNT_KEYS.has(k))).toEqual([]);
      expect(acc!.plans.map((p) => p.programId)).toEqual([planK]);
      expect(acc!.looseBookings.map((b) => b.id)).toEqual([looseK]);
      const page = await getPortalPaymentsPage(K.slug);
      expect(page?.payments.account.plans.map((p) => p.programId)).toEqual([planK]);
      expect((await pageOf(PortalPaymentsPage({ params: { slug: K.slug } }))).kind).toBe("ok");
    });

    // §5.5: `cuenta` es un alias. Redirige SIEMPRE (no lee nada ni confirma el consultorio): decide la page de Pagos.
    it.each([
      ["P", () => as(P)],
      ["P-otro", () => as(POtro)],
      ["sin sesión", () => as(null)],
    ])("%s: /cuenta → 308 a /pagos (route, sin layout)", async (_who, login) => {
      login();
      const res = portalAccountRedirect(new Request(`http://localhost/portal/c/${K.slug}/cuenta`), { params: { slug: K.slug } });
      expect(res.status).toBe(308);
      expect(res.headers.get("location")).toBe(`http://localhost/portal/c/${K.slug}/pagos`);
    });

    it.each([
      ["P-otro", () => as(POtro)],
      ["P-sinvínculo", () => as(PFree)],
      ["STAFF", () => as(STAFF)],
    ])("%s → 404", async (_who, login) => {
      login();
      expect(await getPortalAccount(K.slug)).toBeNull();
      expect(await getPortalPaymentsPage(K.slug)).toBeNull();
      expect(await pageOf(PortalPaymentsPage({ params: { slug: K.slug } }))).toEqual({ kind: "notFound" });
    });

    // ES4 P4.Z (`portal-cuenta-sin-sesion-404`): sin sesión el LAYOUT del consultorio manda al ingreso con `?c=<slug>`
    // (UI-CLI, `resolvePortalClinicShell`); la page sola no tiene datos.
    it("P-sinverif: sin datos (la lectura devuelve null)", async () => {
      as(PUnver, false);
      expect(await getPortalAccount(K.slug)).toBeNull();
      expect(await getPortalAccountPage(K.slug)).toBeNull();
      expect(await getPortalPaymentsPage(K.slug)).toBeNull();
    });

    it("✅ P-General: solo turnos sueltos (sin sección de planes)", async () => {
      as(PGen);
      const page = await getPortalAccountPage(G.slug);
      expect(page?.showPlans).toBe(false);
      expect(page?.account.plans).toEqual([]);
      expect(page?.account.looseBookings.map((b) => b.id)).toEqual([looseG]);
      expect(serialize(page)).not.toContain(legacyPlanG);
      const pay = await getPortalPaymentsPage(G.slug);
      expect(pay?.payments.account.plans).toEqual([]);
      expect(serialize(pay)).not.toContain(legacyPlanG);
    });
  });

  // ── Ejercicios ───────────────────────────────────────────────────────────────────────────────────────────────────

  describe("ejercicios /c/<slug>/ejercicios", () => {
    it("✅ P en K: el ejercicio, sin notas del kine ni maniobras", async () => {
      as(P);
      const view = await getPortalExercisesView(K.slug);
      expect(view.kind).toBe("ok");
      const json = serialize(view);
      expect(json).toContain("Puente de glúteos");
      for (const s of [MANEUVER, NOTE_SE, NOTE_SESSION, NOTE_PROGRAM]) expect(json).not.toContain(s);
      expect((await pageOf(PortalExercisesPage({ params: { slug: K.slug } }))).kind).toBe("ok");
    });

    it.each([
      ["P-otro", () => as(POtro), () => K.slug],
      ["P-sinvínculo", () => as(PFree), () => K.slug],
      ["STAFF", () => as(STAFF), () => K.slug],
      ["P-General (sin `planes` ∧ `ejercicios`)", () => as(PGen), () => G.slug],
    ])("%s → 404", async (_who, login, slug) => {
      login();
      expect(await getPortalExercisesView(slug())).toEqual({ kind: "notFound", movedSlug: null });
      expect(await pageOf(PortalExercisesPage({ params: { slug: slug() } }))).toEqual({ kind: "notFound" });
    });

    it("P-sinverif → login (CTA a /portal?c=<slug>)", async () => {
      as(PUnver, false);
      expect(await getPortalExercisesView(K.slug)).toEqual({ kind: "signedOut" });
      const out = await pageOf(PortalExercisesPage({ params: { slug: K.slug } }));
      expect(out.kind).toBe("ok");
      expect(serialize(out)).toContain(`/portal?c=${K.slug}`);
    });
  });

  // ── «Mis datos» ──────────────────────────────────────────────────────────────────────────────────────────────────

  describe("«Mis datos»: enviar pedido", () => {
    // GA WA2 · TEL-S1 (C-TEL-2): en E.164, como se guarda el pedido.
    const PHONE = "+5491144440000";

    it.each([
      ["P-otro", () => as(POtro)],
      ["P-sinvínculo", () => as(PFree)],
      ["P-sinverif", () => as(PUnver, false)],
      ["STAFF", () => as(STAFF)],
    ])("⛔ %s sobre K: no escribe", async (_who, login) => {
      login();
      const r = await refusedWithoutWrite(() =>
        requestPortalProfileChange({ tenantSlug: K.slug, changes: { phone: PHONE } })
      );
      expect(r).toEqual({
        ok: false,
        error: "No encontramos tu ficha en este consultorio. Volvé a Mis consultorios y probá de nuevo.",
      });
    });

    it.each([
      ["P en K", () => as(P), () => K, () => pK],
      ["P-General en G", () => as(PGen), () => G, () => pG],
    ])("✅ %s: deja un pedido PENDING y no toca la ficha", async (_who, login, t, patientId) => {
      login();
      const before = await db.patient.findUniqueOrThrow({
        where: { id: patientId() },
        select: { phone: true, email: true, updatedAt: true },
      });
      const r = await requestPortalProfileChange({ tenantSlug: t().slug, changes: { phone: PHONE } });
      expect(r).toEqual({ ok: true, data: { fields: ["phone"] } });
      const reqs = await db.patientChangeRequest.findMany({ where: { patientId: patientId(), tenantId: t().tenantId } });
      expect(reqs).toHaveLength(1);
      expect(reqs[0]).toMatchObject({ status: "PENDING", changes: { phone: PHONE } });
      expect(
        await db.patient.findUniqueOrThrow({
          where: { id: patientId() },
          select: { phone: true, email: true, updatedAt: true },
        })
      ).toEqual(before);
    });
  });

  // ── Consultorio suspendido ───────────────────────────────────────────────────────────────────────────────────────

  describe("consultorio suspendido (surfacesOpen = false)", () => {
    it("lectura ✅: lista, plan, cuenta y ejercicios", async () => {
      as(PSusp);
      const auth = await getPortalAuth();
      if (!auth.signedIn) throw new Error("debería tener sesión");
      expect(auth.patients.map((p) => p.tenantSlug)).toEqual([S.slug]);
      expect((await getPortalPlan(S.slug))?.sessions.map((s) => s.id)).toEqual([sSusp]);
      expect(await getPortalAccount(S.slug)).not.toBeNull();
      expect((await getPortalExercisesView(S.slug)).kind).toBe("ok");
    });

    it("escrituras ⛔: «Mis datos» no escribe (el check-in se fue en CF)", async () => {
      as(PSusp);
      const m = await refusedWithoutWrite(() =>
        requestPortalProfileChange({ tenantSlug: S.slug, changes: { phone: "11-1234" } })
      );
      expect(m.ok).toBe(false);
    });
  });

  // ── «sin evoluciones»: barrido del payload serializado ───────────────────────────────────────────────────────────

  describe("«sin evoluciones»: ninguna respuesta del portal las trae", () => {
    // Evolución sembrada + (de paso) las demás notas del kine: ficha, plan, sesión, ejercicio de la sesión, maniobra.
    const BANNED_LITERALS = [EVO_BODY, EVO_TITLE, EVO_AUTHOR, NOTE_PATIENT, NOTE_PROGRAM, NOTE_SESSION, NOTE_SE, MANEUVER];
    // Identificadores del modelo y sus columnas propias: si aparecen, alguien hizo `include` de la relación.
    const BANNED_PATTERN = /clinicalNote|ClinicalNote|clinical-notes|EVOLUTION|amendsNoteId|voidReason|authorPractitionerId/;

    /** Todo lo que el portal le devuelve a una sesión: lecturas, actions (con entradas que no escriben) y pages. */
    async function everything(slugs: string[]): Promise<string> {
      const out: unknown[] = [];
      out.push(await getPortalAuth());
      out.push(await loadPortalProfile());
      out.push(await pageOf(PortalHome({ searchParams: {} })));
      out.push(await pageOf(PortalMe()));
      for (const slug of slugs) {
        out.push(await getPortalPlan(slug));
        out.push(await getPortalAccountPage(slug));
        out.push(await getPortalExercisesView(slug));
        out.push(await pageOf(PortalTenantPage({ params: { slug } })));
        out.push(portalAccountRedirect(new Request(`http://localhost/portal/c/${slug}/cuenta`), { params: { slug } }).headers.get("location"));
        // PP UI-PAY: la pestaña Pagos (estado de cuenta P3, «Para pagar», historial y la oferta del plan).
        out.push(await getPortalPaymentsPage(slug));
        out.push(await pageOf(PortalPaymentsPage({ params: { slug } })));
        out.push(await pageOf(PortalExercisesPage({ params: { slug } })));
        // Actions con entradas que se rechazan antes de escribir (las escrituras ya se probaron arriba).
        __rateLimitInternals.reset();
        out.push(await requestPortalProfileChange({ tenantSlug: slug, changes: {} }));
      }
      out.push(await linkPortalByInvite(form({ t: "no-es-un-token" })));
      return serialize(out);
    }

    it("la evolución sembrada existe (el barrido no es un falso verde)", async () => {
      const rows = await db.clinicalNote.findMany({ where: { id: { in: evolutionIds } }, select: { body: true } });
      expect(rows).toHaveLength(evolutionIds.length);
      expect(rows.every((r) => r.body === EVO_BODY)).toBe(true);
    });

    it.each([
      ["P en K", () => as(P), () => [K.slug], () => [planK, "Puente de glúteos"]],
      ["P-otro", () => as(POtro), () => [K.slug, K2.slug], () => ["Plan en K2"]],
      ["P-sinvínculo", () => as(PFree), () => [K.slug], () => [] as string[]],
      ["P-sinverif", () => as(PUnver, false), () => [K.slug], () => [] as string[]],
      ["STAFF", () => as(STAFF), () => [K.slug], () => [] as string[]],
      ["P-General", () => as(PGen), () => [G.slug], () => [looseG]],
      ["sin sesión", () => as(null), () => [K.slug], () => [] as string[]],
    ])("%s: ausente", async (_who, login, slugs, mustContain) => {
      login();
      const json = await refusedWithoutWrite(() => everything(slugs()));
      // Control positivo: el barrido ve el payload real de ese sujeto.
      for (const s of mustContain()) expect(json).toContain(s);
      for (const s of BANNED_LITERALS) expect(json).not.toContain(s);
      for (const id of evolutionIds) expect(json).not.toContain(id);
      expect(json).not.toMatch(BANNED_PATTERN);
    });
  });

  // ── [FC-1e] «Documentos» (T4, C-FC8): solo lo compartido y vivo de la ficha propia ────────────────────────────────
  //
  // T4 deshace EV2-D5 de forma ACOTADA: el portal lee `PatientDocument` (la foto HcPrintable v1 que el profesional
  // compartió), nunca la nota. Las filas nacen `it.fails` porque la lectura, la ruta del PDF (FC-2h) y las páginas
  // (FC-4a) todavía no existen; se cargan con `import()` dinámico para que este archivo compile y corra sin ellas. Las
  // da vuelta el integrador de cada tanda (FC-2i / FC-4i) cuando el símbolo real exista.
  //
  // Fixture: la NOTA de origen lleva un centinela propio (NOTE_SRC_BODY) que el snapshot no tiene. Si el portal lo
  // muestra, leyó la nota y no la foto. Los ids de las notas tampoco pueden viajar.

  describe("[FC-1e] «Documentos»: solo lo compartido y vivo del paciente propio (C-FC8)", () => {
    const SHARED_BODY = `SHARED-BODY-${SFX}`;
    const SHARED_BODY_NEWER = `SHARED-BODY-NUEVO-${SFX}`;
    const SHARED_TITLE = `Ficha compartida ${SFX}`;
    const SHARED_TITLE_NEWER = `Ficha compartida nueva ${SFX}`;
    const NOTE_SRC_BODY = `NOTA-ORIGEN-${SFX}`;
    const REVOKED_BODY = `REVOCADO-${SFX}`;
    const FOREIGN_BODY = `AJENO-${SFX}`;
    const UA = "FC1e-matriz/1.0";
    const IP = "203.0.113.7";
    const docNoteIds: string[] = [];
    let dLive = "", dNewer = "", dRevoked = "", dOther = "", dStaff = "", dUnver = "", dFree = "", dK2 = "";

    const sha = (s: string) => createHash("sha256").update(s).digest("hex");
    /** HcPrintable v1 mínima (lib/hc-print-types.ts) con el centinela en el cuerpo; `label` es texto, nunca el enum. */
    const snapshot = (title: string, body: string) => ({
      v: 1,
      content: {
        letterhead: { tenantName: "Consultorio FC-1e", addressLine: null, phone: null, hasLogo: false },
        patient: { fullName: "Paciente FC-1e", documentId: null, dateOfBirth: null },
        fichas: [
          {
            main: {
              label: "Evolución",
              title,
              occurredAt: new Date(Date.now() - 3 * DAY).toISOString(),
              dateLabel: "hace 3 días",
              body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: body }] }] },
              diagnoses: [],
              signature: { line: "Lic. Ana Pérez · MN 1234", imageRef: null },
              marks: { lateEntry: null, imported: null, voided: null },
              revisionLabel: "",
            },
            amendments: [],
          },
        ],
        icdAttribution: null,
      },
      meta: { generatedAt: new Date().toISOString(), purpose: "shared", generatedByName: "Ana Pérez", verificationCode: "A1B2-C3D4-E5F6", truncated: false },
    });
    /** Nota raíz viva + documento vivo (insert directo, sin la action de compartir: acá se mide la lectura). */
    const shareDoc = async (t: EphemeralTenant, patientId: string, title: string, body: string, sharedAgoDays: number) => {
      const note = await db.clinicalNote.create({
        data: {
          tenantId: t.tenantId,
          patientId,
          kind: "EVOLUTION",
          title,
          body: NOTE_SRC_BODY,
          occurredAt: new Date(Date.now() - 3 * DAY),
          authorUserId: t.userId,
          authorPractitionerId: t.practitionerId,
          authorName: "Ana Pérez",
          idempotencyKey: randomUUID(),
        },
        select: { id: true },
      });
      docNoteIds.push(note.id);
      const snap = snapshot(title, body);
      const doc = await db.patientDocument.create({
        data: {
          tenantId: t.tenantId,
          patientId,
          noteId: note.id,
          noteRevision: 1,
          sourceDigest: sha(`src-${note.id}`),
          title,
          occurredAt: new Date(Date.now() - 3 * DAY),
          snapshot: snap,
          snapshotSha256: sha(JSON.stringify(snap)),
          pdfStorageKey: `stub:${note.id}`,
          pdfSha256: sha(`pdf-${note.id}`),
          pdfSizeBytes: 1000,
          sharedByUserId: t.userId,
          sharedByPractitionerId: t.practitionerId,
          sharedAt: new Date(Date.now() - sharedAgoDays * DAY),
          idempotencyKey: randomUUID(),
        },
        select: { id: true },
      });
      return doc.id;
    };

    // Contratos C-FC8 (los tipos reales los publica FC-2h; acá alcanza la forma que se afirma).
    type Ref = NonNullable<Awaited<ReturnType<typeof requirePortalPatient>>>;
    type DocsLib = {
      listPortalDocuments(ref: Ref): Promise<{ id: string; title: string; occurredAt: string; sharedAt: string }[]>;
      getPortalDocument(ref: Ref, id: string): Promise<{ id: string; title: string; content: unknown } | null>;
    };
    type Page = (props: { params: Record<string, string>; searchParams?: Record<string, string> }) => unknown;
    type Route = (req: Request, ctx: { params: { slug: string; id: string } }) => Promise<Response>;
    // `import()` con specifier variable: si el módulo no existe, falla la fila (it.fails), no el archivo entero.
    const load = (spec: string) => import(/* @vite-ignore */ spec);
    const docsLib = async () => (await load("@/lib/portal-documents-internal")) as DocsLib;
    const listPage = async () => ((await load("@/app/(portal)/portal/c/[slug]/documentos/page")) as { default: Page }).default;
    const viewPage = async () => ((await load("@/app/(portal)/portal/c/[slug]/documentos/[id]/page")) as { default: Page }).default;
    const pdfRoute = async () => ((await load("@/app/(portal)/portal/c/[slug]/documentos/[id]/pdf/route")) as { GET: Route }).GET;
    const pdfRequest = (slug: string, id: string) =>
      new Request(`http://localhost/portal/c/${slug}/documentos/${id}/pdf`, {
        headers: { "x-forwarded-for": IP, "user-agent": UA },
      });
    const downloadAudits = (id: string) =>
      db.auditEvent.findMany({ where: { action: "patientDocument.download", payload: { path: ["documentId"], equals: id } }, select: { tenantId: true, actorId: true, ip: true, userAgent: true } });
    const allSentinels = () => [SHARED_BODY, SHARED_BODY_NEWER, SHARED_TITLE, SHARED_TITLE_NEWER, NOTE_SRC_BODY, REVOKED_BODY, FOREIGN_BODY];
    /** Ni el modelo de notas, ni sus columnas propias, ni los ids de las notas de origen, ni las claves internas del doc. */
    const expectNoNoteTrace = (json: string) => {
      expect(json).not.toMatch(BANNED_PATTERN_DOCS);
      for (const id of [...docNoteIds, ...evolutionIds]) expect(json).not.toContain(id);
      expect(json).not.toContain(NOTE_SRC_BODY);
      for (const k of ["noteId", "sourceDigest", "pdfStorageKey", "idempotencyKey", "sharedByUserId", "sharedByPractitionerId", "snapshotSha256"]) {
        expect(json, k).not.toContain(`"${k}"`);
      }
    };
    const BANNED_PATTERN_DOCS = /clinicalNote|ClinicalNote|clinical-notes|EVOLUTION|amendsNoteId|voidReason|authorPractitionerId/;

    beforeAll(async () => {
      dLive = await shareDoc(K, pK, SHARED_TITLE, SHARED_BODY, 2);
      dNewer = await shareDoc(K, pK, SHARED_TITLE_NEWER, SHARED_BODY_NEWER, 1);
      dRevoked = await shareDoc(K, pK, `Revocada ${SFX}`, REVOKED_BODY, 3);
      await db.patientDocument.update({
        where: { id: dRevoked },
        data: { revokedAt: new Date(), revokedByUserId: K.userId, revokeReason: "MANUAL" },
      });
      dOther = await shareDoc(K, pOtherK, `Ajena ${SFX}`, FOREIGN_BODY, 1);
      dStaff = await shareDoc(K, pStaffK, `Del staff ${SFX}`, FOREIGN_BODY, 1);
      dUnver = await shareDoc(K, pUnverK, `De sinverif ${SFX}`, FOREIGN_BODY, 1);
      dFree = await shareDoc(K, pFreeK, `De la ficha libre ${SFX}`, FOREIGN_BODY, 1);
      dK2 = await shareDoc(K2, pOtroK2, `De K2 ${SFX}`, FOREIGN_BODY, 1);
    });

    it("la fixture existe (el barrido no es un falso verde): 2 vivos de P, 1 revocado, ajenos vivos", async () => {
      const rows = await db.patientDocument.findMany({
        where: { id: { in: [dLive, dNewer, dRevoked, dOther, dStaff, dUnver, dFree, dK2] } },
        select: { id: true, revokedAt: true },
      });
      expect(rows).toHaveLength(8);
      expect(rows.filter((r) => r.revokedAt).map((r) => r.id)).toEqual([dRevoked]);
    });

    it("[FC-2h] matriz del portal: P ve el suyo (centinela SHARED_BODY); revocado y ajeno → null", async () => {
      as(P);
      const ref = await requirePortalPatient(K.slug);
      if (!ref) throw new Error("P debería tener ficha en K");
      const lib = await docsLib();
      const list = await lib.listPortalDocuments(ref);
      // Solo los vivos propios, el más nuevo primero.
      expect(list.map((d) => d.id)).toEqual([dNewer, dLive]);
      const view = await lib.getPortalDocument(ref, dLive);
      const json = serialize({ list, view });
      expect(json).toContain(SHARED_BODY); // vista desde el snapshot
      expect(json).toContain(SHARED_TITLE_NEWER);
      expect(json).not.toContain(REVOKED_BODY);
      expect(json).not.toContain(FOREIGN_BODY);
      expectNoNoteTrace(json);
      expect(await lib.getPortalDocument(ref, dRevoked)).toBeNull();
      expect(await lib.getPortalDocument(ref, dOther)).toBeNull();
      expect(await lib.getPortalDocument(ref, dK2)).toBeNull();
    });

    it("[FC-4a] matriz del portal: P ve el suyo en las páginas (centinela SHARED_BODY)", async () => {
      as(P);
      const [List, View] = [await listPage(), await viewPage()];
      const list = await pageOf(List({ params: { slug: K.slug } }));
      const view = await pageOf(View({ params: { slug: K.slug, id: dLive } }));
      expect(list.kind).toBe("ok");
      expect(view.kind).toBe("ok");
      const json = serialize({ list, view });
      expect(json).toContain(SHARED_TITLE);
      expect(json).toContain(SHARED_TITLE_NEWER);
      expect(json).toContain(SHARED_BODY);
      expect(json).not.toContain(REVOKED_BODY);
      expect(json).not.toContain(FOREIGN_BODY);
      expectNoNoteTrace(json);
      for (const id of [dRevoked, dOther, dK2]) {
        expect((await pageOf(View({ params: { slug: K.slug, id } }))).kind, id).toBe("notFound");
      }
    });

    // P-otro, otro consultorio, sin vínculo, sin verificar, STAFF y sin sesión: ni la lista ni la vista de K (ni K2
    // para P) devuelven contenido. 404 o login (P-sinverif / sin sesión, como cuenta y ejercicios), nunca «ok».
    const DENIED: [string, () => void, () => string, () => string][] = [
      ["P-otro", () => as(POtro), () => K.slug, () => dLive],
      ["P en otro consultorio (K2)", () => as(P), () => K2.slug, () => dK2],
      ["P-sinvínculo", () => as(PFree), () => K.slug, () => dFree],
      ["P-sinverif", () => as(PUnver, false), () => K.slug, () => dUnver],
      ["STAFF", () => as(STAFF), () => K.slug, () => dStaff],
      ["sin sesión", () => as(null), () => K.slug, () => dLive],
    ];
    for (const [who, login, slug, id] of DENIED) {
      it(`[FC-4a] matriz del portal: ${who} no ve documentos (lista, vista ni PDF)`, async () => {
        const [List, View, GET] = [await listPage(), await viewPage(), await pdfRoute()];
        login();
        const auditsBefore = (await downloadAudits(id())).length;
        const list = await pageOf(List({ params: { slug: slug() } }));
        const view = await pageOf(View({ params: { slug: slug(), id: id() } }));
        expect(list.kind, who).not.toBe("ok");
        expect(view.kind, who).not.toBe("ok");
        __rateLimitInternals.reset();
        const res = await GET(pdfRequest(slug(), id()), { params: { slug: slug(), id: id() } });
        expect(res.status, who).toBe(404);
        const json = serialize({ list, view }) + (await res.text());
        for (const s of allSentinels()) expect(json, who).not.toContain(s);
        expectNoNoteTrace(json);
        expect((await downloadAudits(id())).length).toBe(auditsBefore); // un 404 no deja rastro de descarga
      });
    }

    it("[FC-2h] descarga: audit (ip/ua) antes de los bytes; revocado y ajeno → 404", async () => {
      const GET = await pdfRoute();
      as(P);
      const res = await GET(pdfRequest(K.slug, dLive), { params: { slug: K.slug, id: dLive } });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toMatch(/application\/pdf/);
      // ANTES de leer el cuerpo: la fila de audit ya existe (la ruta audita antes de entregar los bytes).
      expect(await downloadAudits(dLive)).toEqual([{ tenantId: K.tenantId, actorId: P.id, ip: IP, userAgent: UA }]);
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect(Buffer.from(bytes.slice(0, 5)).toString("latin1")).toBe("%PDF-");
      expect(res.headers.get("content-disposition") ?? "").not.toMatch(new RegExp(docNoteIds.join("|")));
      for (const id of [dRevoked, dOther, dK2]) {
        __rateLimitInternals.reset();
        const r = await GET(pdfRequest(K.slug, id), { params: { slug: K.slug, id } });
        expect(r.status, id).toBe(404);
        expect(await downloadAudits(id)).toEqual([]);
      }
    });

    it("[FC-2h] descarga: audit caído → 503 sin bytes", async () => {
      const GET = await pdfRoute();
      as(P);
      auditFault.on = true;
      try {
        const res = await GET(pdfRequest(K.slug, dNewer), { params: { slug: K.slug, id: dNewer } });
        expect(res.status).toBe(503);
        const body = new Uint8Array(await res.arrayBuffer());
        expect(Buffer.from(body.slice(0, 5)).toString("latin1")).not.toBe("%PDF-");
      } finally {
        auditFault.on = false;
      }
    });

    // T4-Z (A3): el `<a>` de la página es una navegación; un status vacío dejaba al paciente en una pestaña en blanco.
    const browserPdfRequest = (slug: string, id: string) =>
      new Request(`http://localhost/portal/c/${slug}/documentos/${id}/pdf`, {
        headers: { "x-forwarded-for": IP, "user-agent": UA, accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
      });

    it("[T4-Z] descarga desde el navegador: audit caído → 303 a la página con ?e=503, sin bytes", async () => {
      const GET = await pdfRoute();
      as(P);
      auditFault.on = true;
      try {
        __rateLimitInternals.reset();
        const res = await GET(browserPdfRequest(K.slug, dNewer), { params: { slug: K.slug, id: dNewer } });
        expect(res.status).toBe(303);
        expect(res.headers.get("location")).toBe(`/portal/c/${encodeURIComponent(K.slug)}/documentos/${encodeURIComponent(dNewer)}?e=503`);
        expect(res.headers.get("cache-control")).toBe("no-store");
        expect((await res.arrayBuffer()).byteLength).toBe(0);
      } finally {
        auditFault.on = false;
      }
    });

    it("[T4-Z] descarga desde el navegador: 429 → 303 con ?e=429; sin Accept HTML sigue el 429 vacío", async () => {
      const GET = await pdfRoute();
      as(null); // sin sesión: cada pedido cuenta para el límite por IP y responde 404 sin renderizar nada
      __rateLimitInternals.reset();
      for (let i = 0; i < 30; i++) {
        expect((await GET(pdfRequest(K.slug, dLive), { params: { slug: K.slug, id: dLive } })).status).toBe(404);
      }
      const html = await GET(browserPdfRequest(K.slug, dLive), { params: { slug: K.slug, id: dLive } });
      expect(html.status).toBe(303);
      expect(html.headers.get("location")).toBe(`/portal/c/${encodeURIComponent(K.slug)}/documentos/${encodeURIComponent(dLive)}?e=429`);
      const api = await GET(pdfRequest(K.slug, dLive), { params: { slug: K.slug, id: dLive } });
      expect(api.status).toBe(429);
      expect(api.headers.get("retry-after")).toBeTruthy();
      __rateLimitInternals.reset();
    });

    it("[T4-Z] la página del documento pinta ?e= de la allow-list (role=alert) e ignora cualquier otro valor", async () => {
      const View = await viewPage();
      as(P);
      for (const [e, text] of Object.entries(PORTAL_DOCUMENTS_COPY.downloadError)) {
        const view = await pageOf(View({ params: { slug: K.slug, id: dLive }, searchParams: { e } }));
        expect(view.kind).toBe("ok");
        const json = serialize({ view });
        expect(json).toContain(text);
        expect(json).toContain('"role":"alert"');
      }
      for (const e of ["404", "<script>", "javascript:alert(1)", ""]) {
        const json = serialize({ view: await pageOf(View({ params: { slug: K.slug, id: dLive }, searchParams: { e } })) });
        for (const text of Object.values(PORTAL_DOCUMENTS_COPY.downloadError)) expect(json, e).not.toContain(text);
        expect(json, e).not.toContain('"role":"alert"');
      }
    });
  });

  // ── linkPortalByInvite (al final: escribe vínculos) ──────────────────────────────────────────────────────────────

  describe("linkPortalByInvite", () => {
    const token = (patientId: string, t: EphemeralTenant, email: string) =>
      makePortalInviteToken({ patientId, tenantId: t.tenantId, email });

    it("✅ P con el token propio (ya vinculada): ok, sin escribir", async () => {
      as(P);
      const r = await refusedWithoutWrite(() => linkPortalByInvite(form({ t: token(pK, K, P.email) })));
      expect(r).toEqual({ ok: true, data: { slug: K.slug } });
    });

    it("⛔ P-otro con un token ajeno (el de P-sinvínculo): no escribe", async () => {
      as(POtro);
      const r = await refusedWithoutWrite(() => linkPortalByInvite(form({ t: token(pFreeK, K, PFree.email) })));
      expect(r.ok).toBe(false);
    });

    it("⛔ P-sinverif con el token de su ficha libre: no escribe", async () => {
      const free = await addPatient(db, K2, { email: PUnver.email });
      as(PUnver, false);
      const r = await refusedWithoutWrite(() => linkPortalByInvite(form({ t: token(free, K2, PUnver.email) })));
      expect(r.ok).toBe(false);
    });

    it("⛔ STAFF con un token a una ficha libre con su email: no escribe", async () => {
      const free = await addPatient(db, K2, { email: STAFF.email });
      as(STAFF);
      const r = await refusedWithoutWrite(() => linkPortalByInvite(form({ t: token(free, K2, STAFF.email) })));
      expect(r.ok).toBe(false);
    });

    it("✅ P-sinvínculo con su token: vincula la ficha y desde ahí el portal la ve", async () => {
      as(PFree);
      const r = await linkPortalByInvite(form({ t: token(pFreeK, K, PFree.email) }));
      expect(r).toEqual({ ok: true, data: { slug: K.slug } });
      expect((await db.patient.findUniqueOrThrow({ where: { id: pFreeK }, select: { userId: true } })).userId).toBe(
        PFree.id
      );
      const auth = await getPortalAuth();
      if (!auth.signedIn) throw new Error("debería tener sesión");
      expect(auth.patients.map((p) => p.id)).toEqual([pFreeK]);
    });

    it("✅ P-General con el token de otro consultorio General: vincula", async () => {
      const free = await addPatient(db, G2, { email: PGen.email });
      as(PGen);
      const r = await linkPortalByInvite(form({ t: token(free, G2, PGen.email) }));
      expect(r).toEqual({ ok: true, data: { slug: G2.slug } });
      expect((await db.patient.findUniqueOrThrow({ where: { id: free }, select: { userId: true } })).userId).toBe(PGen.id);
    });

    // Hallazgo [ES4-S26p] `portal-vincular-consultorio-suspendido`, decidido en ES4 P4.Z (default del orquestador, lo
    // confirma Martin): vincular NO es una escritura del consultorio. Solo habilita LECTURAS (plan, turnos, cuenta), que
    // con el consultorio suspendido siguen permitidas (Ley 26.529, BO2-D). Las escrituras del paciente («Mis
    // datos») siguen cortadas por `publicSurfacesOpenFor`. Antes era un it.fails que pedía el rechazo.
    it("[ES4-S26p] consultorio suspendido: la invitación SÍ vincula (vincular habilita solo lecturas)", async () => {
      const someone = await account();
      const free = await addPatient(db, S, { email: someone.email });
      as(someone);
      const r = await linkPortalByInvite(form({ t: token(free, S, someone.email) }));
      expect(r).toEqual({ ok: true, data: { slug: S.slug } });
      expect((await db.patient.findUniqueOrThrow({ where: { id: free }, select: { userId: true } })).userId).toBe(
        someone.id
      );
    });
  });
});

// ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// [PP-MTX] (PP-W5) C-PP5 · las filas nuevas del portal del paciente (plan §33 §5.2, literal):
//
//   «historial/detalle, cancelar/reprogramar en y fuera de ventana, turno de plan, pagar turno, pagar plan, perfil y
//   domicilios (ids de otro usuario), push, ejercicios compartidos y reclamo, cruzadas por: paciente en su consultorio /
//   en otro con id ajeno / otra cuenta / invitado con token / token de otro turno o viejo / STAFF / sin verificar.
//   Toda respuesta pasa el barrido «sin evoluciones» y la allow-list de `portal-account`.»
//
// ⛔ = rechaza **y** las filas quedan intactas: cada celda compara una foto de TODO lo que el portal puede escribir en
// los dos consultorios y las cuentas del test (`ppMtxState`: turnos, sesiones, planes, cobros, asignaciones, audits,
// fichas, pedidos, vínculos, notificaciones, notas, documentos, compartidos, perfil y domicilios de la cuenta, push,
// preferencias y pedidos de baja). Un bug de autorización escribe en OTRA fila; mirar solo la «esperada» no alcanza.
//
// Cada fila trae su control positivo (el dueño SÍ puede): sin él, una matriz verde podía ser una que no funciona.
// Símbolos reales: actions `"use server"`, lecturas server-only, pages (server components) y route handlers; el
// middleware real para el canje del invitado (H-RSC-UI-1: el 303 de C-PP4 sale del mismo GET de `gestionar?t=`).
// Fronteras mockeadas: la sesión de Supabase (la de arriba, con `confirmed` para «sin verificar»), el jar de cookies de
// `next/headers` (integration-setup) y la red de Mercado Pago (fake).
//
// Lo que ya prueban a fondo otros archivos (núcleos, carreras, montos) no se repite: acá se mide la AUTORIZACIÓN de
// cada superficie con el mismo elenco. Lo que la tabla dice y el código no hace queda como `it.fails("[PP-MTX<n>] …")`.
// ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════════

describe.skipIf(!RUN)("[PP-MTX] C-PP5 · matriz del portal del paciente (PP)", { timeout: 300_000 }, () => {
  const HOUR = 3_600_000;
  const ORIGIN = "http://localhost:3000";
  let db: PrismaClient;
  let A: EphemeralTenant; // Kine: ventanas 24 h (cancelar) / 60' (reprogramar), MP falso conectado, planes «Ambos»
  let B: EphemeralTenant; // otro Kine donde P también es paciente
  let fake: InstalledFakeMp | null = null;
  const prevMpMode = process.env.MP_CONNECT_MODE;
  const profiles: string[] = [];

  let ME: Account, OTHER: Account, UNVER: Account, NEWBIE: Account, STAFF: Account;
  let meA = "", meB = "", otherA = "", unverA = "", staffA = "";

  const SFX = uniqueSuffix();
  /** Centinelas que NINGUNA respuesta del portal puede traer, a nadie. */
  const NEVER = {
    evoBody: `MTX-EVO-CUERPO-${SFX}`,
    evoTitle: `MTX-EVO-TITULO-${SFX}`,
    evoAuthor: `MTX-EVO-FIRMA-${SFX}`,
    patientNote: `MTX-NOTA-FICHA-${SFX}`,
    bookingNote: `MTX-NOTA-TURNO-${SFX}`,
    bookingTitle: `MTX-TITULO-TURNO-${SFX}`,
  };
  const BANNED_PATTERN = /clinicalNote|ClinicalNote|clinical-notes|EVOLUTION|amendsNoteId|voidReason|authorPractitionerId/;
  /** La indicación del ejercicio compartido con OTRO paciente: P nunca la ve (su dueño sí). */
  const FOREIGN_SHARE = `MTX-INDICACION-AJENA-${SFX}`;
  const evolutionIds: string[] = [];

  /** Todo lo que el portal devolvió en este bloque (para el barrido final). */
  const seen: unknown[] = [];
  function rec<T>(x: T): T {
    seen.push(x);
    return x;
  }

  type Bk = { id: string; scheduledFor: Date };
  type Scope = { kind: "patient"; slug: string } | { kind: "guest" };
  type Cell = { label: string; who: () => void; scope: Scope; target: Bk };
  const pa = (t: EphemeralTenant): Scope => ({ kind: "patient", slug: t.slug });
  const GUEST: Scope = { kind: "guest" };

  const login = (a: Account | null, confirmed = true) => {
    session.user = a ? { id: a.id, email: a.email, confirmed } : null;
  };
  const guest = (value: string | null) =>
    value == null ? cookies().delete(BOOKING_MANAGE_COOKIE) : cookies().set(BOOKING_MANAGE_COOKIE, value);
  const signOutAll = () => {
    login(null);
    guest(null);
    cookies().delete(PORTAL_CLAIM_COOKIE);
  };

  let S: EphemeralTenant | null = null; // Kine suspendido ([PP-MTX12]); entra a la foto cuando existe
  const scopeOf = () => ({
    tenantIds: [A.tenantId, B.tenantId, ...(S ? [S.tenantId] : [])],
    userIds: [...profiles, A.userId, B.userId],
  });
  /** ⛔: corre la llamada con la identidad de la celda y afirma que la foto no cambió. */
  async function refused<T>(label: string, run: () => Promise<T>): Promise<T> {
    __rateLimitInternals.reset();
    const before = await ppMtxState(db, scopeOf());
    const r = rec(await run());
    expect(await ppMtxState(db, scopeOf()), `${label}: escribió algo`).toBe(before);
    return r;
  }

  const account = async (name = "Paciente Matriz"): Promise<Account> => {
    const id = `test-ppmtx-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id, email: `${id}@test.local`, fullName: name } });
    profiles.push(id);
    return { id, email: `${id}@test.local` };
  };
  let phoneSeq = 0;
  const linkedIn = async (t: EphemeralTenant, a: Account) => {
    // Celular único por consultorio (índice `tenantId, phone`): uno distinto por ficha.
    const id = await addPatient(db, t, { email: a.email, notes: NEVER.patientNote, phone: `11${String(4_000_0000 + ++phoneSeq)}` });
    await db.patient.update({ where: { id }, data: { userId: a.id } });
    return id;
  };
  const evolution = async (t: EphemeralTenant, patientId: string) => {
    const row = await db.clinicalNote.create({
      data: {
        tenantId: t.tenantId,
        patientId,
        kind: "EVOLUTION",
        title: NEVER.evoTitle,
        body: NEVER.evoBody,
        occurredAt: new Date(Date.now() - DAY),
        authorUserId: t.userId,
        authorPractitionerId: t.practitionerId,
        authorName: NEVER.evoAuthor,
        idempotencyKey: randomUUID(),
      },
      select: { id: true },
    });
    evolutionIds.push(row.id);
  };

  let farIdx = 0;
  /** Turno CONFIRMED del turnero (`pub:`), con copago (pagable) y texto del kine centinela. Default: 8+ días (en plazo). */
  async function booking(
    t: EphemeralTenant,
    patientId: string,
    o: { inMs?: number; programId?: string; sessionId?: string } = {}
  ): Promise<Bk> {
    const when = new Date(Date.now() + (o.inMs ?? 8 * DAY + farIdx++ * 97 * 60_000));
    return db.booking.create({
      data: {
        tenantId: t.tenantId,
        patientId,
        practitionerId: t.practitionerId,
        serviceId: t.serviceId,
        scheduledFor: when,
        durationMin: 60,
        status: "CONFIRMED",
        idempotencyKey: `pub:${t.tenantId}:${randomUUID()}`,
        title: NEVER.bookingTitle,
        notes: NEVER.bookingNote,
        copagoCents: 500_000,
        programId: o.programId ?? null,
        sessionId: o.sessionId ?? null,
      },
      select: { id: true, scheduledFor: true },
    });
  }
  /** Turno de un plan (sesión 1 de un plan de 1, cuota $ 5.000). */
  async function planBooking(t: EphemeralTenant, patientId: string, inMs?: number): Promise<Bk> {
    const plan = await createPlan(db, t, { patientId, sessions: 1 });
    return booking(t, patientId, { inMs, programId: plan.programId, sessionId: plan.sessionIds[0] });
  }
  const manageCookie = (t: EphemeralTenant, patientId: string, b: Bk, o: { now?: number; at?: Date } = {}) =>
    makeBookingManageCookie({ bookingId: b.id, patientId, tenantId: t.tenantId, scheduledFor: o.at ?? b.scheduledFor, now: o.now })!
      .value;

  /**
   * El elenco de C-PP5 sobre un tipo de turno (`make`): paciente en su consultorio con id ajeno, en otro consultorio con
   * id ajeno (en los dos sentidos), otra cuenta, STAFF (con ficha vinculada: AUDIT §5.22), sin verificar, sin sesión, e
   * invitado sin cookie / con el token de otro turno / viejo (otro horario) / vencido / con su token sobre otro turno.
   */
  async function cast(make: (t: EphemeralTenant, patientId: string) => Promise<Bk>): Promise<{ own: Bk; cells: Cell[] }> {
    const own = await make(A, meA);
    const ownB = await make(B, meB);
    const theirs = await make(A, otherA);
    const staffOwn = await make(A, staffA);
    const unverOwn = await make(A, unverA);
    const sibling = await make(A, meA);
    const cells: Cell[] = [
      { label: "P en su consultorio con el id de otro paciente", who: () => login(ME), scope: pa(A), target: theirs },
      { label: "P en su consultorio con el id de su turno de otro consultorio", who: () => login(ME), scope: pa(A), target: ownB },
      { label: "P en otro consultorio con el id de su turno de A", who: () => login(ME), scope: pa(B), target: own },
      { label: "otra cuenta sobre el turno de P", who: () => login(OTHER), scope: pa(A), target: own },
      { label: "STAFF sobre su propia ficha vinculada", who: () => login(STAFF), scope: pa(A), target: staffOwn },
      { label: "STAFF sobre el turno de P", who: () => login(STAFF), scope: pa(A), target: own },
      { label: "sin verificar sobre su propia ficha", who: () => login(UNVER, false), scope: pa(A), target: unverOwn },
      { label: "sin sesión", who: () => login(null), scope: pa(A), target: own },
      { label: "invitado sin cookie", who: () => guest(null), scope: GUEST, target: own },
      { label: "invitado con el token de otro turno", who: () => guest(manageCookie(A, meA, sibling)), scope: GUEST, target: own },
      {
        label: "invitado con un token viejo (firmado sobre otro horario)",
        who: () => guest(manageCookie(A, meA, own, { at: new Date(own.scheduledFor.getTime() + HOUR) })),
        scope: GUEST,
        target: own,
      },
      {
        label: "invitado con la cookie vencida",
        who: () => guest(manageCookie(A, meA, own, { now: Date.now() - 2 * HOUR })),
        scope: GUEST,
        target: own,
      },
      { label: "invitado con su token sobre el turno de otro paciente", who: () => guest(manageCookie(A, meA, own)), scope: GUEST, target: theirs },
      {
        label: "STAFF con la cookie de invitado de P sobre su propio turno",
        who: () => {
          login(STAFF);
          guest(manageCookie(A, meA, own));
        },
        scope: GUEST,
        target: staffOwn,
      },
    ];
    return { own, cells };
  }

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db);
    for (const t of [A, B]) {
      await db.tenant.update({
        where: { id: t.tenantId },
        data: {
          portalCancelMinMinutes: 24 * 60,
          portalRescheduleMinMinutes: 60,
          whatsapp: "+5491122223333",
          phone: "011 4444-5555",
        },
      });
    }
    [ME, OTHER, UNVER, NEWBIE] = [await account(), await account(), await account(), await account("Paciente Nueva")];
    STAFF = { id: A.userId, email: `${A.userId}@test.local` };
    meA = await linkedIn(A, ME);
    meB = await linkedIn(B, ME);
    otherA = await linkedIn(A, OTHER);
    unverA = await linkedIn(A, UNVER);
    staffA = await linkedIn(A, STAFF);
    for (const [t, p] of [[A, meA], [B, meB], [A, otherA], [A, unverA], [A, staffA]] as const) await evolution(t, p);

    // Mercado Pago PRENDIDO y con cuenta: cada ⛔ de «Pagar» tiene que ser por autorización, no por MP apagado.
    fake = installFakeMp();
    process.env.MP_CONNECT_MODE = "fake";
    await connectFakeAccount(db, A, { practitionerId: A.practitionerId });
    await setPaymentPolicy(db, A.tenantId, { mode: "OPTIONAL", chargeKind: "FIXED", fixedCents: 100_000, useClinicAccount: false });
    await db.bookingPaymentPolicy.update({ where: { tenantId: A.tenantId }, data: { planPaymentMode: "BOTH" } });
  }, 180_000);

  afterAll(async () => {
    fake?.uninstall();
    if (prevMpMode === undefined) delete process.env.MP_CONNECT_MODE;
    else process.env.MP_CONNECT_MODE = prevMpMode;
    signOutAll();
    await A?.cleanup();
    await B?.cleanup();
    await S?.cleanup();
    if (profiles.length) await db.userProfile.deleteMany({ where: { id: { in: profiles } } }).catch(() => {});
    await db?.$disconnect();
  }, 180_000);

  beforeEach(() => {
    __rateLimitInternals.reset();
    signOutAll();
  });

  // ── La foto no es un falso verde ─────────────────────────────────────────────────────────────────────────────────

  it("[PP-MTX0] la foto de `refused` ve una escritura en cada familia de filas (turno, cuenta, push, ficha)", async () => {
    const b = await booking(A, meA);
    const writes: [string, () => Promise<unknown>][] = [
      ["turno", () => db.booking.update({ where: { id: b.id }, data: { scheduledFor: new Date(b.scheduledFor.getTime() + 60_000) } })],
      ["cuenta", () => db.patientUserProfile.upsert({ where: { userId: ME.id }, create: { userId: ME.id, firstName: "Foto" }, update: { firstName: "Foto2" } })],
      ["push", () => db.pushSubscription.create({ data: { userId: ME.id, endpoint: `https://fcm.googleapis.com/fcm/send/ppmtx-foto-${uniqueSuffix()}`, p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 9)]).toString("base64url"), auth: Buffer.alloc(16, 3).toString("base64url"), label: "foto" } })],
      ["vínculo", () => db.patient.update({ where: { id: meA }, data: { selfCreatedAt: new Date() } })],
    ];
    for (const [label, write] of writes) {
      const before = await ppMtxState(db, scopeOf());
      await write();
      expect(await ppMtxState(db, scopeOf()), label).not.toBe(before);
    }
    // Deshacer lo que podría cambiar celdas posteriores (la ficha de P vuelve a no ser «creada online»; push fuera).
    await db.patient.update({ where: { id: meA }, data: { selfCreatedAt: null } });
    await db.pushSubscription.deleteMany({ where: { userId: ME.id } });
  });

  // ── Historial y detalle ──────────────────────────────────────────────────────────────────────────────────────────

  it("[PP-MTX1] historial/detalle: el elenco ⛔ no ve el turno (lecturas, pages ni gestión); P y el invitado con su token sí", async () => {
    const { own, cells } = await cast((t, p) => booking(t, p));
    for (const c of cells) {
      signOutAll();
      c.who();
      await refused(c.label, async () => {
        if (c.scope.kind === "guest") {
          const d = await getGuestBookingDetail(c.target.id);
          expect(d, c.label).toBeNull();
          return d;
        }
        const slug = c.scope.slug;
        const out = {
          detail: await getPortalBookingDetail(slug, c.target.id),
          next: await getPortalBookings(slug, "proximos"),
          history: await getPortalBookings(slug, "historial"),
          page: await pageOf(ClinicBookingPage({ params: { slug, id: c.target.id } })),
          reschedulePage: await pageOf(ClinicBookingReschedulePage({ params: { slug, id: c.target.id } })),
          list: await pageOf(ClinicBookingsPage({ params: { slug }, searchParams: {} })),
        };
        expect(out.detail, c.label).toBeNull();
        expect(out.page.kind, c.label).not.toBe("ok");
        expect(out.reschedulePage.kind, c.label).not.toBe("ok");
        for (const rows of [out.next, out.history]) expect((rows ?? []).map((r) => r.bookingId), c.label).not.toContain(c.target.id);
        expect(ppMtxSerialize(out.list), c.label).not.toContain(c.target.id);
        return out;
      });
    }

    // Controles: P lo ve en su consultorio (lista, detalle y page); el invitado con SU token, solo ese turno.
    login(ME);
    const mine = rec(await getPortalBookingDetail(A.slug, own.id));
    expect(mine?.viewer).toBe("patient");
    expect(rec(await getPortalBookings(A.slug, "proximos"))?.map((r) => r.bookingId)).toContain(own.id);
    expect(rec(await pageOf(ClinicBookingPage({ params: { slug: A.slug, id: own.id } }))).kind).toBe("ok");
    signOutAll();
    guest(manageCookie(A, meA, own));
    expect(rec(await getGuestBookingDetail(own.id))?.viewer).toBe("guest");
  });

  // ── Cancelar / avisar ────────────────────────────────────────────────────────────────────────────────────────────

  const cancelOf = (scope: Scope, b: Bk, mode: "cancel" | "refund" = "cancel") =>
    cancelPortalBookingAction({
      scope,
      bookingId: b.id,
      expectedScheduledFor: b.scheduledFor.toISOString(),
      expected: { mode, refundCents: 0 },
      sheetUuid: randomUUID(),
    });
  const notifyOf = (scope: Scope, b: Bk) =>
    notifyPortalCannotAttendAction({ scope, bookingId: b.id, expectedScheduledFor: b.scheduledFor.toISOString() });

  it.each([
    ["suelto en plazo", (t: EphemeralTenant, p: string) => booking(t, p)],
    ["suelto fuera de plazo (a 3 h; cancelar pide 24 h)", (t: EphemeralTenant, p: string) => booking(t, p, { inMs: 3 * HOUR + farIdx++ * 60_000 })],
    ["de plan", (t: EphemeralTenant, p: string) => planBooking(t, p)],
  ])("[PP-MTX2] cancelar y «Avisar que no puedo ir», turno %s: el elenco ⛔ no escribe", async (_kind, make) => {
    const { cells } = await cast(make);
    for (const c of cells) {
      signOutAll();
      c.who();
      const rs = await refused(c.label, async () => [await cancelOf(c.scope, c.target), await notifyOf(c.scope, c.target)]);
      // El mismo rechazo que un turno inexistente: nada confirma que el id existe. Única excepción, medida: la cookie
      // VIEJA es nuestra y de ESTE turno (el invitado legítimo después de que el turno se movió) y cancelar/avisar
      // responden `stale` («recargá»); al recargar, el detalle ya da «este link ya no vale». No es un oráculo: para
      // tenerla hay que haber recibido el link de ese turno.
      const expected = c.label.startsWith("invitado con un token viejo") ? "stale" : "notAllowed";
      expect(rs.map((r) => (r.ok ? "ok" : r.code)), c.label).toEqual([expected, expected]);
    }
  });

  it("[PP-MTX2] controles del dueño: en plazo cancela; fuera de plazo y de plan, cancelar ⛔ sin escribir; «Avisar» solo el de plan", async () => {
    login(ME);
    // Fuera de plazo: la hoja «vio» cancelar, el server dice tarde → rechazo sin escribir (no se saltea el plazo). BC3
    // C-AUS4 (E14): sin seña ni multa es `whatsapp` (sin botón): «Avisar» tampoco escribe en un turno suelto.
    const near = await booking(A, meA, { inMs: 3 * HOUR });
    expect((await refused("P cancela fuera de plazo", () => cancelOf(pa(A), near))).ok).toBe(false);
    const n1 = rec(await notifyOf(pa(A), near));
    expect(n1).toMatchObject({ ok: false, code: "stale" });
    expect((await db.booking.findUniqueOrThrow({ where: { id: near.id } })).patientCancelRequestedAt).toBeNull();

    // Turno de plan (C-PP-M4 / D-PP-3): nunca se cancela desde el portal, ni en plazo.
    const plan = await planBooking(A, meA);
    expect((await refused("P cancela su turno de plan", () => cancelOf(pa(A), plan))).ok).toBe(false);
    expect(rec(await notifyOf(pa(A), plan)).ok).toBe(true);
    expect((await db.booking.findUniqueOrThrow({ where: { id: plan.id } })).status).toBe("CONFIRMED");

    // En plazo y sin plata: cancela.
    const far = await booking(A, meA);
    expect(rec(await cancelOf(pa(A), far))).toEqual({ ok: true, data: { replay: false, refund: null } });
    expect((await db.booking.findUniqueOrThrow({ where: { id: far.id } })).status).toBe("CANCELLED");
  });

  // ── Reprogramar ──────────────────────────────────────────────────────────────────────────────────────────────────

  const rescheduleOf = (scope: Scope, b: Bk) =>
    reschedulePortalBookingAction({
      scope,
      bookingId: b.id,
      expectedScheduledFor: b.scheduledFor.toISOString(),
      toScheduledFor: new Date(b.scheduledFor.getTime() + DAY).toISOString(),
    });

  it.each([
    ["suelto en plazo", (t: EphemeralTenant, p: string) => booking(t, p)],
    ["suelto fuera de plazo (a 30'; reprogramar pide 60')", (t: EphemeralTenant, p: string) => booking(t, p, { inMs: 30 * 60_000 + farIdx++ * 60_000 })],
    ["de plan", (t: EphemeralTenant, p: string) => planBooking(t, p)],
  ])("[PP-MTX3] reprogramar y sus horarios, turno %s: el elenco ⛔ no escribe", async (_kind, make) => {
    const { cells } = await cast(make);
    for (const c of cells) {
      signOutAll();
      c.who();
      const rs = await refused(c.label, async () => [
        await rescheduleOf(c.scope, c.target),
        await listPortalRescheduleSlots({ scope: c.scope, bookingId: c.target.id }),
      ]);
      expect(rs.map((r) => (r.ok ? "ok" : r.code)), c.label).toEqual(["notAllowed", "notAllowed"]);
    }
  });

  it("[PP-MTX3] controles del dueño: en plazo ve la grilla; fuera de plazo la grilla dice «no» y reprogramar ⛔ sin escribir", async () => {
    login(ME);
    const far = await booking(A, meA);
    const grid = rec(await listPortalRescheduleSlots({ scope: pa(A), bookingId: far.id }));
    expect(grid.ok && grid.data.kind).toBe("window");
    const plan = await planBooking(A, meA);
    const planGrid = rec(await listPortalRescheduleSlots({ scope: pa(A), bookingId: plan.id }));
    expect(planGrid.ok && planGrid.data.kind).toBe("window"); // D-PP-3: el de plan SÍ se reprograma

    const near = await booking(A, meA, { inMs: 30 * 60_000 });
    const closed = await refused("P: grilla fuera de plazo", () => listPortalRescheduleSlots({ scope: pa(A), bookingId: near.id }));
    expect(closed.ok && closed.data.kind).toBe("unavailable");
    expect((await refused("P reprograma fuera de plazo", () => rescheduleOf(pa(A), near))).ok).toBe(false);
  });

  // ── Pagar un turno ───────────────────────────────────────────────────────────────────────────────────────────────

  const payForm = (slug: string, choice: string, origin = ORIGIN) => {
    const body = new FormData();
    body.set("choice", choice);
    body.set("sheetUuid", randomUUID());
    return portalPayPOST(new Request(`${ORIGIN}/portal/c/${slug}/pagos/pagar`, { method: "POST", body, headers: { origin, host: "localhost:3000" } }), {
      params: { slug },
    });
  };
  const isPaymentsError = (res: Response, slug: string) => {
    expect(res.status).toBe(303);
    const to = new URL(res.headers.get("location") ?? "");
    expect(to.pathname).toBe(`/portal/c/${slug}/pagos`);
    expect(to.searchParams.get("error")).toBeTruthy();
  };

  it.each([
    ["suelto", (t: EphemeralTenant, p: string) => booking(t, p)],
    ["de plan (modo «Ambos»: se puede pagar suelto)", (t: EphemeralTenant, p: string) => planBooking(t, p)],
  ])("[PP-MTX4] pagar un turno %s (action de la hoja y form POST de Pagos): el elenco ⛔ no crea cobro; P sí", async (_kind, make) => {
    const { own, cells } = await cast(make);
    for (const c of cells) {
      signOutAll();
      c.who();
      await refused(c.label, async () => {
        const action = await startPortalBookingPaymentAction({ scope: c.scope, bookingId: c.target.id, purpose: "REST", sheetUuid: randomUUID() });
        expect(action, c.label).toMatchObject({ ok: false, code: "not-found" });
        if (c.scope.kind === "guest") return action;
        const res = await payForm(c.scope.slug, `turno:${c.target.id}:REST`);
        isPaymentsError(res, c.scope.slug);
        return { action, location: res.headers.get("location") };
      });
    }

    login(ME);
    // Otro sitio con la sesión de P (CSRF): el form se rechaza antes de tocar la base.
    isPaymentsError(await refused("POST de otro origen", () => payForm(A.slug, `turno:${own.id}:REST`, "https://evil.example")), A.slug);
    // Control: P paga el suyo → un link del portal, creado por la cuenta.
    const ok = rec(await startPortalBookingPaymentAction({ scope: pa(A), bookingId: own.id, purpose: "REST", sheetUuid: randomUUID() }));
    expect(ok.ok).toBe(true);
    const rows = await db.onlineCharge.findMany({ where: { bookingId: own.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ origin: "LINK", patientId: meA, createdByUserId: ME.id, status: "ACTIVE" });
  });

  // ── Pagar el plan ────────────────────────────────────────────────────────────────────────────────────────────────

  it("[PP-MTX5] pagar el plan (núcleo y form POST): plan ajeno, de otro consultorio, STAFF, sin verificar y sin sesión ⛔; P sí", async () => {
    const planOf = async (t: EphemeralTenant, p: string) => (await createPlan(db, t, { patientId: p, sessions: 2 })).programId;
    const mine = await planOf(A, meA);
    const mineB = await planOf(B, meB);
    const theirs = await planOf(A, otherA);
    const staffs = await planOf(A, staffA);
    const unvers = await planOf(A, unverA);
    const guestBooking = await booking(A, meA);
    const cells: [string, () => void, EphemeralTenant, string][] = [
      ["P en su consultorio con el plan de otro paciente", () => login(ME), A, theirs],
      ["P en su consultorio con su plan de otro consultorio", () => login(ME), A, mineB],
      ["P en otro consultorio con su plan de A", () => login(ME), B, mine],
      ["otra cuenta con el plan de P", () => login(OTHER), A, mine],
      ["STAFF con el plan de su ficha vinculada", () => login(STAFF), A, staffs],
      ["STAFF con el plan de P", () => login(STAFF), A, mine],
      ["sin verificar con su plan", () => login(UNVER, false), A, unvers],
      ["sin sesión con el plan de P", () => login(null), A, mine],
      ["invitado con el token de un turno de P (el plan no es del invitado)", () => guest(manageCookie(A, meA, guestBooking)), A, mine],
    ];
    for (const [label, who, t, programId] of cells) {
      signOutAll();
      who();
      await refused(label, async () => {
        const r = await startPortalPlanPayment(t.slug, { programId, sheetUuid: randomUUID() });
        expect(r, label).toEqual({ ok: false, code: "plan-not-found" });
        const res = await payForm(t.slug, `plan:${programId}`);
        isPaymentsError(res, t.slug);
        return { r, location: res.headers.get("location") };
      });
    }

    login(ME);
    const ok = rec(await startPortalPlanPayment(A.slug, { programId: mine, sheetUuid: randomUUID() }));
    expect(ok.ok).toBe(true);
    const rows = await db.onlineCharge.findMany({ where: { programId: mine } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ origin: "LINK", kind: "FREE", bookingId: null, patientId: meA, createdByUserId: ME.id });

    // Comprobante (`pagos/<id>`): el pago acreditado (como lo deja el webhook) solo lo ve P, en SU consultorio.
    await db.$executeRawUnsafe(
      `UPDATE "OnlineCharge" SET status = 'PAID', "mpStatus" = 'approved', "mpPaymentId" = $2, "paidAmountCents" = "amountCents",
         "approvedAt" = now() AT TIME ZONE 'UTC', "settledAt" = now() AT TIME ZONE 'UTC', "paymentMethodId" = 'account_money',
         "paymentTypeId" = 'account_money', installments = 1, "updatedAt" = now() AT TIME ZONE 'UTC' WHERE id = $1`,
      rows[0]!.id,
      String(Math.floor(Math.random() * 1e9))
    );
    const chargeId = rows[0]!.id;
    for (const [label, who, t] of [
      ["P en otro consultorio", () => login(ME), B],
      ["otra cuenta", () => login(OTHER), A],
      ["STAFF", () => login(STAFF), A],
      ["sin verificar", () => login(UNVER, false), A],
      ["sin sesión", () => login(null), A],
    ] as const) {
      signOutAll();
      who();
      await refused(`comprobante: ${label}`, async () => {
        const out = {
          receipt: await getPortalPaymentReceipt(t.slug, chargeId),
          page: await pageOf(PaymentReceiptPage({ params: { slug: t.slug, id: chargeId } })),
        };
        expect(out.receipt, label).toBeNull();
        expect(out.page.kind, label).not.toBe("ok");
        return out;
      });
    }
    signOutAll();
    login(ME);
    expect(rec(await getPortalPaymentReceipt(A.slug, chargeId))).not.toBeNull();
    expect(rec(await pageOf(PaymentReceiptPage({ params: { slug: A.slug, id: chargeId } }))).kind).toBe("ok");
  });

  // ── Perfil, domicilios, facturación, baja y WhatsApp ─────────────────────────────────────────────────────────────

  it("[PP-MTX6] perfil y domicilios: ids de otra cuenta ⛔; STAFF, sin verificar y sin sesión no leen ni escriben la cuenta", async () => {
    const addr = (line: string) => ({ line, city: "Rosario", provinceCode: "S", postalCode: "S2000" });
    login(ME);
    const a1 = await addAddress(addr("Thames 1520"));
    login(OTHER);
    const a2 = await addAddress(addr("Ajena 900"));
    if (!a1.ok || !a2.ok) throw new Error("fixture: no se pudieron crear los domicilios");
    const [mineAddr, theirsAddr] = [a1.data.id, a2.data.id];
    const PROFILE = { firstName: "Lucía", lastName: "Fernández", documentId: "34.567.890", dateOfBirth: "1989-03-14", phone: "+54 11 5023-4417" };

    // Domicilios de OTRA cuenta (en los dos sentidos): editar, quitar, hacer principal, pedirlo al consultorio y su page.
    for (const [label, who, foreign, slug] of [
      ["P con el domicilio de otra cuenta", () => login(ME), theirsAddr, A.slug],
      ["otra cuenta con el domicilio de P", () => login(OTHER), mineAddr, A.slug],
    ] as const) {
      signOutAll();
      who();
      await refused(label, async () => {
        const out = {
          update: await updateAddress({ id: foreign, ...addr("Pisado 1"), isPrimary: true }),
          primary: await setPrimaryAddress({ id: foreign }),
          archive: await archiveAddress({ id: foreign }),
          request: await requestPortalProfileChange({ tenantSlug: slug, changes: {}, accountAddressId: foreign }),
          page: await pageOf(PortalEditAddressPage({ params: { id: foreign } })),
        };
        for (const r of [out.update, out.primary, out.archive, out.request]) expect(r.ok, label).toBe(false);
        expect(out.page.kind, label).toBe("notFound"); // ajeno = inventado: el mismo 404
        expect(ppMtxSerialize(out), label).not.toMatch(/Thames 1520|Ajena 900|Pisado/);
        return out;
      });
    }

    // Cuentas que no son de paciente (STAFF), sin verificar y sin sesión: nada de la cuenta, nada del consultorio.
    for (const [label, who] of [
      ["STAFF", () => login(STAFF)],
      ["sin verificar", () => login(UNVER, false)],
      ["sin sesión", () => login(null)],
    ] as const) {
      signOutAll();
      who();
      await refused(label, async () => {
        const out = {
          account: await getMyAccount(),
          profile: await updateMyProfile(PROFILE),
          add: await addAddress(addr("Nueva 1")),
          update: await updateAddress({ id: mineAddr, ...addr("Pisado 2"), isPrimary: true }),
          billing: await updateBillingData({ billingName: "X", billingTaxIdKind: "DNI", billingTaxId: "30111222", billingTaxCondition: "CONSUMIDOR_FINAL" }),
          deletion: await requestAccountDeletion({ confirm: true }),
          clinic: await loadPortalClinicProfile(A.slug),
          wa: await setMyWhatsAppConsent({ slug: A.slug, granted: true, version: "wa-2026-10-v1" }),
          waRead: await getMyWhatsAppConsent(A.slug),
          request: await requestPortalProfileChange({ tenantSlug: A.slug, changes: { phone: "1166667777" } }),
          clinicPage: await pageOf(ClinicProfilePage({ params: { slug: A.slug } })),
          addrPage: await pageOf(PortalEditAddressPage({ params: { id: mineAddr } })),
        };
        for (const r of [out.account, out.profile, out.add, out.update, out.billing, out.deletion, out.wa, out.request]) {
          expect(r.ok, label).toBe(false);
        }
        expect(out.clinic, label).toBeNull();
        expect(out.waRead, label).toBeNull();
        expect(out.clinicPage.kind, label).not.toBe("ok");
        // La page del domicilio con una cuenta que no es de paciente pinta el aviso de `loadAccountPage` («denied»): es
        // un render, pero sin la cuenta. Lo que importa es que no viaje el domicilio.
        // Sin sesión / sin verificar: redirect al ingreso con `next` = la misma URL (el id ya estaba en ella).
        const addrJson = ppMtxSerialize(out.addrPage);
        if (out.addrPage.kind === "redirect") expect(out.addrPage.url, label).toMatch(/^\/portal\?/);
        else expect(addrJson, label).not.toContain(mineAddr);
        expect(addrJson, label).not.toContain("Thames 1520");
        return out;
      });
    }

    // La otra cuenta en un consultorio donde no es paciente (B): ni el perfil del consultorio ni el WhatsApp.
    signOutAll();
    login(OTHER);
    await refused("otra cuenta en un consultorio ajeno", async () => {
      const out = {
        clinic: await loadPortalClinicProfile(B.slug),
        wa: await setMyWhatsAppConsent({ slug: B.slug, granted: true, version: "wa-2026-10-v1" }),
        page: await pageOf(ClinicProfilePage({ params: { slug: B.slug } })),
      };
      expect(out.clinic).toBeNull();
      expect(out.wa.ok).toBe(false);
      expect(out.page.kind).not.toBe("ok");
      return out;
    });

    // Control: P ve su cuenta con SU domicilio (y no el ajeno) y el perfil de su consultorio.
    signOutAll();
    login(ME);
    const acc = rec(await getMyAccount());
    expect(acc.ok).toBe(true);
    expect(ppMtxSerialize(acc)).toContain(mineAddr);
    expect(ppMtxSerialize(acc)).not.toContain(theirsAddr);
    expect(rec(await loadPortalClinicProfile(A.slug))).not.toBeNull();
    expect(rec(await pageOf(PortalEditAddressPage({ params: { id: mineAddr } }))).kind).toBe("ok");
  });

  // ── Push ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[PP-MTX7] push: STAFF, sin verificar y sin sesión no suscriben ni tocan preferencias; nadie borra un dispositivo ajeno", async () => {
    const b64url = (b: Buffer) => b.toString("base64url");
    const keys = { p256dh: b64url(Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 9)])), auth: b64url(Buffer.alloc(16, 3)) };
    const theirsEndpoint = `https://fcm.googleapis.com/fcm/send/ppmtx-${uniqueSuffix()}`;
    await db.pushSubscription.create({ data: { userId: OTHER.id, endpoint: theirsEndpoint, ...keys, label: "Chrome en Android" } });

    for (const [label, who] of [
      ["STAFF", () => login(STAFF)],
      ["sin verificar", () => login(UNVER, false)],
      ["sin sesión", () => login(null)],
    ] as const) {
      signOutAll();
      who();
      await refused(label, async () => {
        const out = {
          settings: await getPortalPushSettings(),
          save: await savePortalPushSubscription({ endpoint: `https://fcm.googleapis.com/fcm/send/ppmtx-new-${uniqueSuffix()}`, keys }),
          del: await deletePortalPushSubscription(theirsEndpoint),
          day: await setPortalDayReminder({ enabled: true }),
        };
        for (const r of Object.values(out)) expect(r.ok, label).toBe(false);
        return out;
      });
    }

    // P con el endpoint de OTRA cuenta: «no estaba» (la misma respuesta que uno inexistente), sin borrar nada.
    signOutAll();
    login(ME);
    expect(await refused("P borra el dispositivo de otra cuenta", () => deletePortalPushSubscription(theirsEndpoint))).toEqual({
      ok: true,
      data: { removed: false },
    });
    expect(await db.pushSubscription.count({ where: { endpoint: theirsEndpoint, userId: OTHER.id } })).toBe(1);
    expect(rec(await getPortalPushSettings()).ok).toBe(true);
  });

  // ── Ejercicios compartidos ───────────────────────────────────────────────────────────────────────────────────────

  it("[PP-MTX8] ejercicios compartidos: solo los de la propia ficha; id ajeno, otro consultorio, STAFF y sin verificar ⛔", async () => {
    const ex = await db.exercise.create({
      data: { slug: `ppmtx-${uniqueSuffix()}`, name: `Sentadilla MTX ${SFX}`, tenantId: A.tenantId },
      select: { id: true },
    });
    const share = (patientId: string, instructions: string) =>
      db.patientExerciseShare.create({
        data: { tenantId: A.tenantId, patientId, exerciseId: ex.id, sets: 3, reps: 10, instructions, sharedByUserId: A.userId },
        select: { id: true },
      });
    const mine = (await share(meA, "Indicación propia")).id;
    const theirs = (await share(otherA, FOREIGN_SHARE)).id;
    const staffs = (await share(staffA, "Indicación del staff")).id;
    const unvers = (await share(unverA, "Indicación de sinverif")).id;

    const cells: [string, () => void, EphemeralTenant, string][] = [
      ["P en su consultorio con el compartido de otro paciente", () => login(ME), A, theirs],
      ["P en otro consultorio con su compartido de A", () => login(ME), B, mine],
      ["otra cuenta con el compartido de P", () => login(OTHER), A, mine],
      ["STAFF con el compartido de su ficha vinculada", () => login(STAFF), A, staffs],
      ["sin verificar con su compartido", () => login(UNVER, false), A, unvers],
      ["sin sesión con el compartido de P", () => login(null), A, mine],
    ];
    for (const [label, who, t, id] of cells) {
      signOutAll();
      who();
      await refused(label, async () => {
        const out = {
          detail: await pageOf(PortalExerciseDetailPage({ params: { slug: t.slug, id } })),
          view: await getPortalExercisesView(t.slug),
          treatment: await pageOf(ClinicTreatmentPage({ params: { slug: t.slug } })),
        };
        expect(out.detail.kind, label).not.toBe("ok");
        // Lo que SÍ pueda ver (su propia vista, si tiene) nunca trae el compartido pedido: en cada celda es ajeno o de
        // otro consultorio.
        expect(ppMtxSerialize({ view: out.view, treatment: out.treatment }), label).not.toContain(id);
        return out;
      });
    }

    // Control: P ve el suyo (vista, Tratamiento y detalle) y nunca la indicación ajena.
    signOutAll();
    login(ME);
    const view = rec(await getPortalExercisesView(A.slug));
    expect(view.kind).toBe("ok");
    const json = ppMtxSerialize(view);
    expect(json).toContain("Indicación propia");
    expect(json).not.toContain(FOREIGN_SHARE);
    expect(rec(await pageOf(PortalExerciseDetailPage({ params: { slug: A.slug, id: mine } }))).kind).toBe("ok");
    expect(ppMtxSerialize(rec(await pageOf(ClinicTreatmentPage({ params: { slug: A.slug } }))))).not.toContain(FOREIGN_SHARE);
  });

  // ── Reclamo de una ficha creada online (C-PP3) ───────────────────────────────────────────────────────────────────

  it("[PP-MTX9] reclamo: STAFF, sin verificar, otra cuenta, prueba de otro turno o vencida ⛔ sin pedido ni vínculo; la dueña sí", async () => {
    // Ficha creada por el turnero, con el email de NEWBIE, sin cuenta; su turno `pub:` a 2 días.
    const self = await db.patient.create({
      data: { tenantId: A.tenantId, firstName: "Nueva", lastName: `Online ${SFX}`, email: NEWBIE.email, selfCreatedAt: new Date() },
      select: { id: true },
    });
    const sb = await booking(A, self.id, { inMs: 2 * DAY });
    const foreignBooking = await booking(A, otherA, { inMs: 2 * DAY + HOUR });
    const proof = (o: { bookingId?: string; now?: number } = {}) =>
      makePortalClaimCookie({ tenantId: A.tenantId, patientId: self.id, bookingId: o.bookingId ?? sb.id, now: o.now, notAfter: sb.scheduledFor });
    const verified = (a: Account) => ({ id: a.id, email: a.email, emailVerified: true });

    const cells: [string, { id: string; email: string; emailVerified: boolean }, () => string][] = [
      ["STAFF con la prueba válida", verified(STAFF), () => proof()],
      ["sin verificar con la prueba válida", { ...verified(NEWBIE), emailVerified: false }, () => proof()],
      ["otra cuenta (otro email) con la prueba válida", verified(OTHER), () => proof()],
      ["P (ya paciente de A, otro email) con la prueba válida", verified(ME), () => proof()],
      ["la dueña con la prueba de otro turno", verified(NEWBIE), () => proof({ bookingId: foreignBooking.id })],
      ["la dueña con la prueba vencida", verified(NEWBIE), () => proof({ now: Date.now() - 3 * HOUR })],
    ];
    for (const [label, user, value] of cells) {
      signOutAll();
      cookies().set(PORTAL_CLAIM_COOKIE, value());
      const r = await refused(label, () => consumePortalClaimOnSignIn(user, "/portal"));
      expect(r, label).toEqual({ status: "refused" });
    }

    // El canje del link del mail (`/portal/reclamar?t=`) nunca escribe, ni con el token bueno ni con uno de otro turno.
    const mailToken = makePortalClaimMailToken({ tenantId: A.tenantId, patientId: self.id, bookingId: sb.id, scheduledFor: sb.scheduledFor })!;
    const crossToken = makePortalClaimMailToken({ tenantId: A.tenantId, patientId: self.id, bookingId: foreignBooking.id, scheduledFor: foreignBooking.scheduledFor })!;
    for (const [label, t] of [["token bueno", mailToken], ["token de otro turno", crossToken]] as const) {
      signOutAll();
      const res = await refused(`reclamar: ${label}`, () => portalClaimEntry(new Request(`${ORIGIN}/portal/reclamar?t=${encodeURIComponent(t)}`)));
      expect(res.status).toBe(303);
      expect(res.headers.get("location") ?? "").not.toContain(t);
    }

    // Con destino fuera del portal (el staff que entra al dashboard): ni se usa ni se gasta.
    signOutAll();
    cookies().set(PORTAL_CLAIM_COOKIE, proof());
    expect(await refused("destino fuera del portal", () => consumePortalClaimOnSignIn(verified(NEWBIE), "/dashboard"))).toBeNull();

    // Control: la dueña (cuenta verificada, mismo email) con su prueba → vinculada.
    signOutAll();
    cookies().set(PORTAL_CLAIM_COOKIE, proof());
    expect(rec(await consumePortalClaimOnSignIn(verified(NEWBIE), "/portal"))).toMatchObject({ status: "linked", patientId: self.id });
    expect((await db.patient.findUniqueOrThrow({ where: { id: self.id }, select: { userId: true } })).userId).toBe(NEWBIE.id);
  });

  // ── Invitado: link del mail → middleware → canje → cookie ────────────────────────────────────────────────────────

  it("[PP-MTX10] invitado (H-RSC-UI-1): el 303 sale del GET de `gestionar?t=`; token de otro turno o viejo no habilita nada", async () => {
    const { middleware } = await import("@/middleware");
    const { NextRequest } = await import("next/server");
    /** GET del link del mail: middleware real → (rewrite) → route del canje. Devuelve la respuesta del canje. */
    const openLink = async (pathId: string, token: string) => {
      const url = `${ORIGIN}${bookingManageLinkPath(pathId, token)}`;
      const mw = await middleware(new NextRequest(url, { headers: { host: "localhost:3000" } }));
      expect(mw.headers.get("location")).toBeNull(); // sin 3xx intermedio
      const to = new URL(mw.headers.get("x-middleware-rewrite") ?? "");
      expect(to.pathname).toBe(`/booking/${pathId}/gestionar/canje`);
      return guestCanjeGET(new Request(to.toString()), { params: { id: pathId } });
    };
    const cookieOf = (res: Response) => {
      const raw = res.headers.get("set-cookie");
      if (!raw) return null;
      const pair = raw.split(";")[0]!;
      expect(pair.slice(0, pair.indexOf("="))).toBe(BOOKING_MANAGE_COOKIE);
      return pair.slice(pair.indexOf("=") + 1);
    };
    const link = (b: Bk, patientId = meA) =>
      signBookingManageToken({ bookingId: b.id, patientId, tenantId: A.tenantId, scheduledFor: b.scheduledFor });

    const mine = await booking(A, meA);
    const sibling = await booking(A, meA);
    const theirs = await booking(A, otherA);

    // Link bueno: 303 a la misma página SIN `t`, cookie del turno, y el GET no escribió nada.
    const res = await refused("GET del link bueno", () => openLink(mine.id, link(mine)));
    expect(res.status).toBe(303);
    const loc = new URL(res.headers.get("location") ?? "", ORIGIN);
    expect(loc.pathname).toBe(`/booking/${mine.id}/gestionar`);
    expect(loc.searchParams.has("t")).toBe(false);
    const value = cookieOf(res);
    expect(value).toBeTruthy();

    // Token de OTRO turno pegado en el path de este: 303 sin cookie, nada escrito.
    const cross = await refused("token de otro turno en el path", () => openLink(mine.id, link(sibling)));
    expect(cross.status).toBe(303);
    expect(cookieOf(cross)).toBeNull();

    // Con la cookie buena: ve ESE turno y nada más; sobre el hermano y el ajeno, todo ⛔.
    guest(value);
    expect(rec(await getGuestBookingDetail(mine.id))?.viewer).toBe("guest");
    for (const target of [sibling, theirs]) {
      const rs = await refused("cookie buena sobre otro turno", async () => [
        await getGuestBookingDetail(target.id),
        await cancelOf(GUEST, target),
        await notifyOf(GUEST, target),
        await rescheduleOf(GUEST, target),
        await startPortalBookingPaymentAction({ scope: GUEST, bookingId: target.id, purpose: "REST", sheetUuid: randomUUID() }),
      ]);
      expect(rs[0]).toBeNull();
      for (const r of rs.slice(1)) expect((r as { ok: boolean }).ok).toBe(false);
    }

    // Link VIEJO: el turno se movió después de mandar el mail. La firma vale (el canje no lee la base) pero el horario no:
    // la cookie que deja no habilita ni ver ni tocar el turno.
    const moved = await booking(A, meA);
    const oldLink = link(moved);
    await db.booking.update({ where: { id: moved.id }, data: { scheduledFor: new Date(moved.scheduledFor.getTime() + 2 * HOUR) } });
    const now = { id: moved.id, scheduledFor: new Date(moved.scheduledFor.getTime() + 2 * HOUR) };
    const oldRes = await refused("GET del link viejo", () => openLink(moved.id, oldLink));
    const oldCookie = cookieOf(oldRes);
    guest(oldCookie);
    const rs = await refused("cookie del link viejo", async () => [
      await getGuestBookingDetail(moved.id),
      await cancelOf(GUEST, now),
      await notifyOf(GUEST, now),
      await rescheduleOf(GUEST, now),
    ]);
    expect(rs[0]).toBeNull();
    for (const r of rs.slice(1)) expect((r as { ok: boolean }).ok).toBe(false);

    // Control: con la cookie del link bueno, el invitado cancela SU turno.
    guest(value);
    expect(rec(await cancelOf(GUEST, mine))).toEqual({ ok: true, data: { replay: false, refund: null } });
  });

  // ── Consultorio suspendido: lee, no escribe ──────────────────────────────────────────────────────────────────────

  it("[PP-MTX12] consultorio suspendido (surfacesOpen = false): P ve su turno pero cancelar, avisar, reprogramar y pagar ⛔ sin escribir", async () => {
    const sus = await createEphemeralTenant(db, { status: "SUSPENDED" });
    S = sus;
    await db.tenant.update({ where: { id: sus.tenantId }, data: { portalCancelMinMinutes: 24 * 60, portalRescheduleMinMinutes: 60 } });
    const pS = await linkedIn(sus, ME);
    await evolution(sus, pS);
    const b = await booking(sus, pS);
    const programId = (await createPlan(db, sus, { patientId: pS, sessions: 1 })).programId;
    login(ME);
    // ES4 P4.Z / BO2-D: las lecturas siguen (Ley 26.529).
    expect(rec(await getPortalBookingDetail(sus.slug, b.id))?.viewer).toBe("patient");
    const rs = await refused("P en su consultorio suspendido", async () => [
      await cancelOf(pa(sus), b),
      await notifyOf(pa(sus), b),
      await rescheduleOf(pa(sus), b),
      await startPortalBookingPaymentAction({ scope: pa(sus), bookingId: b.id, purpose: "REST", sheetUuid: randomUUID() }),
      await startPortalPlanPayment(sus.slug, { programId, sheetUuid: randomUUID() }),
    ]);
    for (const r of rs) expect(r.ok, ppMtxSerialize(r)).toBe(false);
    // El invitado con su token, tampoco.
    signOutAll();
    guest(manageCookie(sus, pS, b));
    const g = await refused("invitado en un consultorio suspendido", async () => [await cancelOf(GUEST, b), await notifyOf(GUEST, b), await rescheduleOf(GUEST, b)]);
    for (const r of g) expect(r.ok, ppMtxSerialize(r)).toBe(false);
  });

  // ── Barrido final: «sin evoluciones» y allow-list de `portal-account` en CADA respuesta ──────────────────────────

  it("[PP-MTX11] barrido: ninguna respuesta del bloque trae evoluciones ni notas del kine, y todo estado de cuenta pasa la allow-list", async () => {
    // Además de lo que devolvieron las celdas, las superficies de lectura de cada sujeto en A y B.
    const subjects: [string, () => void][] = [
      ["P", () => login(ME)],
      ["otra cuenta", () => login(OTHER)],
      ["STAFF", () => login(STAFF)],
      ["sin verificar", () => login(UNVER, false)],
      ["sin sesión", () => login(null)],
    ];
    for (const [, who] of subjects) {
      signOutAll();
      who();
      for (const slug of [A.slug, B.slug]) {
        rec(await getPortalAccount(slug));
        rec(await getPortalPaymentsPage(slug));
        rec(await pageOf(PortalPaymentsPage({ params: { slug } })));
        rec(await pageOf(PortalTenantPage({ params: { slug } })));
        rec(await pageOf(ClinicTreatmentPage({ params: { slug } })));
        rec(await pageOf(ClinicBookingsPage({ params: { slug }, searchParams: { ver: "historial" } })));
        rec(await getPortalBookings(slug, "historial"));
        rec(await loadPortalClinicProfile(slug));
      }
      rec(await getMyAccount());
      rec(await pageOf(PortalHome({ searchParams: {} })));
    }

    // No vacuo: hay evoluciones sembradas, y el barrido ve payload real de P (un turno suyo y su estado de cuenta).
    expect(await db.clinicalNote.count({ where: { id: { in: evolutionIds }, body: NEVER.evoBody } })).toBe(evolutionIds.length);
    const json = ppMtxSerialize(seen);
    const accounts = ppMtxAccountDtos(seen);
    // P tiene planes (MTX2/3/5): al menos un estado de cuenta con planes pasó por el barrido.
    expect(accounts.some((a) => ((a as { plans?: unknown[] }).plans ?? []).length > 0)).toBe(true);

    for (const s of Object.values(NEVER)) expect(json, s).not.toContain(s);
    for (const id of evolutionIds) expect(json).not.toContain(id);
    expect(json).not.toMatch(BANNED_PATTERN);
    for (const dto of accounts) expect(ppMtxKeys(dto).filter((k) => !ACCOUNT_KEYS.has(k))).toEqual([]);
  });
});
