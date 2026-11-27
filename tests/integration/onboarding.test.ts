/**
 * Stepper de alta del consultorio (A3c-S-signup, 2026-09-30).
 *
 * - sin email verificado no hay tenant;
 * - el paso 2 crea Tenant + Practitioner + OWNER (aceptada) + "Particular" en
 *   una transacción, con el alta sin terminar (`onboardingCompletedAt` null);
 * - re-ejecutar el paso 2 EDITA: no duplica tenant, membresía ni Particular
 *   (tampoco con dos pedidos simultáneos);
 * - staff ≠ paciente: una identidad de portal no crea consultorio;
 * - el paso 7 exige al menos un servicio y es idempotente;
 * - la invitación pendiente se reabre solo para el email invitado;
 * - B5.5 ONB: flujo completo con Sede, Tu horario, práctica y prestadora del
 *   catálogo; el retome (`deriveResumeStep`) sale de datos reales; la sede es
 *   idempotente y se crea si falta; un tenant con el alta cerrada no ve el
 *   stepper.
 *
 * Actions REALES contra Postgres (lib/onboarding.ts, lib/services.ts); solo se
 * mockea el cliente de Supabase (quién es el usuario y si verificó el email).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  saveOnboardingClinic,
  saveOnboardingLocation,
  completeOnboarding,
  openPendingInvitation,
} from "@/lib/onboarding";
import { loadOnboardingContext, type SessionUser } from "@/lib/onboarding-internal";
import { deriveResumeStep, STEP } from "@/lib/onboarding-logic";
import { agendaDefaultIds } from "@/lib/agenda-defaults";
import { createService } from "@/lib/services";
import { addInsurerFromCatalog, updateInsurer } from "@/lib/insurers";
import { setBusinessHours } from "@/lib/tenant-settings";
import { savePractitionerWeek } from "@/lib/practitioner-schedule";
import { hashInviteToken } from "@/lib/invitations-tokens";
import { findInvitationByRawToken } from "@/lib/invitations-internal";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { runWithRls } from "@/lib/rls";
import { applyTenantEntitlementsInTx } from "@/lib/tenant-entitlements-internal";
import { tenantEntitlementTags } from "@/lib/cache-tags";
import { initialSubscriptionFor } from "@/lib/platform-provisioning-schemas";
import { revalidateTagSpy } from "@/tests/helpers/integration-setup";
import {
  ownerClient,
  createEphemeralTenant,
  deleteTenantDeep,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const sb = vi.hoisted(() => ({
  user: null as null | {
    id: string;
    email: string;
    email_confirmed_at: string | null;
    user_metadata: Record<string, unknown>;
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  getSupabaseServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: sb.user }, error: null }) },
  }),
}));

const RUN = process.env.INTEGRATION === "1";

describe.skipIf(!RUN)("onboarding · alta del consultorio", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  const createdTenants: string[] = [];
  const extraUsers: string[] = [];
  const catalogPayers: string[] = [];
  const catalogPractices: string[] = [];

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
    // Como el cliente vivo tras el backfill de la migración: alta completa.
    await db.tenant.update({ where: { id: A.tenantId }, data: { onboardingCompletedAt: new Date() } });
  });
  afterAll(async () => {
    // Lo creado por el stepper + lo que haya dejado una corrida anterior caída
    // (todo tenant cuyo OWNER es una identidad `test-user-onb-*`).
    const leaked = await db.membership.findMany({
      where: { userId: { startsWith: "test-user-onb-" }, role: "OWNER" },
      select: { tenantId: true },
    });
    for (const t of new Set([...createdTenants, ...leaked.map((m) => m.tenantId)])) {
      await deleteTenantDeep(db, t);
    }
    // Practitioner de un OWNER cuyo tenant ya se borró cascadea con el tenant.
    await db.userProfile.deleteMany({ where: { id: { startsWith: "test-user-onb-" } } });
    await A?.cleanup();
    // Catálogo global creado por estos tests (Service/Insurer → SET NULL, ya borrados arriba).
    if (catalogPayers.length) await db?.payer.deleteMany({ where: { id: { in: catalogPayers } } });
    if (catalogPractices.length) await db?.practice.deleteMany({ where: { id: { in: catalogPractices } } });
    if (extraUsers.length) {
      await db?.patient.updateMany({ where: { userId: { in: extraUsers } }, data: { userId: null } });
      await db?.userProfile.deleteMany({ where: { id: { in: extraUsers } } });
    }
    await db?.$disconnect();
  });
  beforeEach(() => __rateLimitInternals.reset());

  /** Identidad nueva (sin nada en la DB todavía; /auth/confirm hace el upsert del perfil). */
  const newIdentity = (verified = true) => {
    const id = `test-user-onb-${uniqueSuffix()}`;
    extraUsers.push(id);
    sb.user = {
      id,
      email: `${id}@test.local`,
      email_confirmed_at: verified ? new Date(0).toISOString() : null,
      user_metadata: { full_name: "Camila Rossi" },
    };
    return id;
  };

  const ownedState = async (userId: string) => {
    const ms = await db.membership.findMany({ where: { userId }, include: { tenant: true } });
    const tenantIds = ms.map((m) => m.tenantId);
    return {
      memberships: ms,
      practitioners: await db.practitioner.count({ where: { userId } }),
      particulars: await db.insurer.count({ where: { tenantId: { in: tenantIds }, isParticular: true } }),
    };
  };

  it("sin email verificado no crea tenant", async () => {
    const uid = newIdentity(false);
    const tenantsBefore = await db.tenant.count();
    const r = await saveOnboardingClinic({ acceptLegal: true, name: "Consultorio Sin Verificar" });
    expect(r.ok).toBe(false);
    expect(await db.tenant.count()).toBe(tenantsBefore);
    expect((await ownedState(uid)).memberships).toHaveLength(0);
  });

  it("paso 2 crea Tenant + Practitioner + OWNER + Particular atómico, con el alta abierta", async () => {
    const uid = newIdentity();
    const r = await saveOnboardingClinic({
      acceptLegal: true,
      name: "Centro Kinésico Onboarding",
      phone: "011 4555-1234",
      whatsapp: "+54 9 11 5555-1234",
      publicEmail: "Turnos@Onb.test",
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    createdTenants.push(r.data.tenantId);
    expect(r.data.created).toBe(true);

    const t = await db.tenant.findUniqueOrThrow({ where: { id: r.data.tenantId } });
    expect(t).toMatchObject({
      name: "Centro Kinésico Onboarding",
      // GA WA2 · TEL-S1 (filas 15-16): se guardan en E.164 (antes, como se tipearon).
      phone: "+541145551234",
      whatsapp: "+5491155551234",
      publicEmail: "turnos@onb.test",
      onboardingCompletedAt: null,
    });
    expect(t.slug).toMatch(/^centro-kinesico-onboarding(-\d+)?$/);

    const s = await ownedState(uid);
    expect(s.memberships).toHaveLength(1);
    expect(s.memberships[0]).toMatchObject({ role: "OWNER", tenantId: t.id });
    expect(s.memberships[0].acceptedAt).not.toBeNull();
    expect(s.practitioners).toBe(1);
    expect(s.particulars).toBe(1);
    const profile = await db.userProfile.findUniqueOrThrow({ where: { id: uid } });
    expect(profile).toMatchObject({ email: `${uid}@test.local`, fullName: "Camila Rossi" });
    expect(await db.auditEvent.count({ where: { tenantId: t.id, action: "tenant.create" } })).toBe(1);
  });

  it("re-ejecutar el paso 2 edita el consultorio: no duplica tenant, membresía ni Particular", async () => {
    const uid = newIdentity();
    const first = await saveOnboardingClinic({ acceptLegal: true, name: "Primero" });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    createdTenants.push(first.data.tenantId);
    const tenantsAfterFirst = await db.tenant.count();

    const second = await saveOnboardingClinic({ acceptLegal: true, name: "Nombre Corregido", whatsapp: "11 5555 0000" });
    expect(second).toEqual({ ok: true, data: { tenantId: first.data.tenantId, created: false } });

    expect(await db.tenant.count()).toBe(tenantsAfterFirst);
    const s = await ownedState(uid);
    expect(s.memberships).toHaveLength(1);
    expect(s.practitioners).toBe(1);
    expect(s.particulars).toBe(1);
    const t = await db.tenant.findUniqueOrThrow({ where: { id: first.data.tenantId } });
    expect(t).toMatchObject({ name: "Nombre Corregido", whatsapp: "+5491155550000" }); // GA WA2 · TEL-S1: E.164
  });

  it("dos pedidos simultáneos del paso 2 dejan un solo consultorio", async () => {
    const uid = newIdentity();
    const [a, b] = await Promise.all([
      saveOnboardingClinic({ acceptLegal: true, name: "Doble Click" }),
      saveOnboardingClinic({ acceptLegal: true, name: "Doble Click" }),
    ]);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    createdTenants.push(a.data.tenantId);
    expect(b.data.tenantId).toBe(a.data.tenantId);
    const s = await ownedState(uid);
    expect(s.memberships).toHaveLength(1);
    expect(s.particulars).toBe(1);
  });

  it("una identidad de portal de pacientes no crea consultorio", async () => {
    const uid = newIdentity();
    await db.userProfile.create({ data: { id: uid, email: `${uid}@test.local` } });
    await db.patient.create({
      data: { tenantId: A.tenantId, firstName: "P", lastName: "Portal", email: `${uid}@test.local`, userId: uid, documentId: `DNI-${uid}` },
    });
    const tenantsBefore = await db.tenant.count();
    const r = await saveOnboardingClinic({ acceptLegal: true, name: "No Debería" });
    expect(r.ok).toBe(false);
    expect(await db.tenant.count()).toBe(tenantsBefore);
  });

  it("quien ya es miembro de otro consultorio no crea uno nuevo desde el stepper", async () => {
    sb.user = { id: A.userId, email: `${A.userId}@test.local`, email_confirmed_at: new Date(0).toISOString(), user_metadata: {} };
    const tenantsBefore = await db.tenant.count();
    const r = await saveOnboardingClinic({ acceptLegal: true, name: "Segundo Consultorio" });
    expect(r.ok).toBe(false);
    expect(await db.tenant.count()).toBe(tenantsBefore);
  });

  // IAM-1 (M6): antes, el Practitioner viejo de A (el único global) hacía tirar PractitionerElsewhereError y el
  // stepper respondía «escribinos a soporte» (callejón de §19.1). Ahora puede tener el suyo.
  it("[IAM-1] quien quedó como profesional de otro consultorio sin membresías (lo quitaron) crea el suyo", async () => {
    const uid = newIdentity();
    await db.userProfile.create({ data: { id: uid, email: `${uid}@test.local` } });
    const old = await db.practitioner.create({ data: { tenantId: A.tenantId, userId: uid } });
    try {
      const r = await saveOnboardingClinic({ acceptLegal: true, name: "Mi Propio Consultorio" });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      createdTenants.push(r.data.tenantId);
      expect(r.data.created).toBe(true);
      const pracs = await db.practitioner.findMany({ where: { userId: uid }, select: { tenantId: true } });
      expect(pracs.map((p) => p.tenantId).sort()).toEqual([A.tenantId, r.data.tenantId].sort());
      const s = await ownedState(uid);
      expect(s.memberships.map((m) => [m.tenantId, m.role])).toEqual([[r.data.tenantId, "OWNER"]]);
    } finally {
      // Practitioner → UserProfile es RESTRICT: el afterAll borra los perfiles test-user-onb-* antes que A.
      await db.practitioner.delete({ where: { id: old.id } });
    }
  });

  it("paso 7: exige un servicio, marca onboardingCompletedAt y es idempotente", async () => {
    newIdentity();
    const r = await saveOnboardingClinic({ acceptLegal: true, name: "Para Completar" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    createdTenants.push(r.data.tenantId);

    const early = await completeOnboarding();
    expect(early.ok).toBe(false);
    expect((await db.tenant.findUniqueOrThrow({ where: { id: r.data.tenantId } })).onboardingCompletedAt).toBeNull();

    // Paso 4 con la action real de Configuración (el OWNER ya tiene Actor).
    const svc = await createService({ name: "Sesión", durationMin: 45, priceCents: 1_500_000, maxConcurrent: 3 });
    expect(svc.ok).toBe(true);

    const done = await completeOnboarding();
    expect(done.ok).toBe(true);
    const at = (await db.tenant.findUniqueOrThrow({ where: { id: r.data.tenantId } })).onboardingCompletedAt;
    expect(at).not.toBeNull();

    const again = await completeOnboarding();
    expect(again.ok).toBe(true);
    expect((await db.tenant.findUniqueOrThrow({ where: { id: r.data.tenantId } })).onboardingCompletedAt).toEqual(at);

    // Con el alta cerrada, el paso 2 ya no edita (la cuenta "ya pertenece").
    const late = await saveOnboardingClinic({ acceptLegal: true, name: "Tarde" });
    expect(late.ok).toBe(false);
  });

  // IAM-2a: reabrir ya NO rota el token. Antes `openPendingInvitation` pisaba `Invitation.token` y el link del mail
  // que el invitado todavía tenía dejaba de valer (hallazgo del 14-oct, cuentas muertas). Ahora el link de esta
  // pantalla es un token ADICIONAL (su hash va a `priorTokens`) y el vigente queda igual.
  it("invitación pendiente: se reabre solo para el email invitado y sin rotar el token del mail", async () => {
    const uid = newIdentity();
    const oldRaw = randomBytes(24).toString("base64url");
    const inv = await db.invitation.create({
      data: {
        tenantId: A.tenantId,
        email: `${uid}@test.local`,
        firstName: "Inv",
        lastName: "Pendiente",
        token: hashInviteToken(oldRaw),
        invitedById: A.userId,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });

    const r = await openPendingInvitation(inv.id);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const newRaw = r.data.url.replace("/invite/", "");
    const row = await db.invitation.findUniqueOrThrow({ where: { id: inv.id } });
    // El token del mail sigue siendo el vigente y sigue resolviendo.
    expect(row.token).toBe(hashInviteToken(oldRaw));
    expect(row.expiresAt).toEqual(inv.expiresAt);
    expect((await findInvitationByRawToken(oldRaw))?.id).toBe(inv.id);
    // El link de la pantalla también resuelve a la misma invitación.
    expect(newRaw).not.toBe(oldRaw);
    expect(row.priorTokens).toEqual([hashInviteToken(newRaw)]);
    expect((await findInvitationByRawToken(newRaw))?.id).toBe(inv.id);

    // Otra identidad no puede reabrir (ni tocar) una invitación ajena.
    newIdentity();
    const other = await openPendingInvitation(inv.id);
    expect(other.ok).toBe(false);
    const after = await db.invitation.findUniqueOrThrow({ where: { id: inv.id } });
    expect(after.token).toBe(row.token);
    expect(after.priorTokens).toEqual(row.priorTokens);
  });

  it("invitación anulada: no se reabre", async () => {
    const uid = newIdentity();
    const inv = await db.invitation.create({
      data: {
        tenantId: A.tenantId,
        email: `${uid}@test.local`,
        firstName: "Inv",
        lastName: "Anulada",
        token: hashInviteToken(randomBytes(24).toString("base64url")),
        invitedById: A.userId,
        expiresAt: new Date(Date.now() + 86_400_000),
        revokedAt: new Date(),
      },
    });
    const r = await openPendingInvitation(inv.id);
    expect(r.ok).toBe(false);
    expect((await db.invitation.findUniqueOrThrow({ where: { id: inv.id } })).priorTokens).toEqual([]);
  });

  // ── B5.5 ONB: pasos de agenda ──────────────────────────────────────

  const sessionUser = (): SessionUser => ({
    id: sb.user!.id,
    email: sb.user!.email,
    emailVerified: true,
    fullName: null,
  });

  const stepperCtx = async () => {
    const ctx = await loadOnboardingContext(sessionUser());
    if (ctx.kind !== "stepper") throw new Error(`esperaba stepper, vino ${ctx.kind}`);
    return ctx;
  };

  it("flujo completo: sede → horario → tu horario → servicio con práctica → OS del catálogo → listo", async () => {
    newIdentity();
    const sfx = uniqueSuffix();
    const practice = await db.practice.create({
      data: {
        slug: `onb-practica-${sfx}`,
        name: `Fisiokinesioterapia ONB ${sfx}`,
        matchKey: `fisiokinesioterapia onb ${sfx}`,
        aliases: [],
        defaultDurationMin: 40,
        source: "CURATED",
        sourceDate: new Date("2026-09-01T00:00:00Z"),
      },
    });
    catalogPractices.push(practice.id);
    const payer = await db.payer.create({
      data: {
        slug: `onb-prestadora-${sfx}`,
        name: `Prestadora ONB ${sfx}`,
        kind: "PREPAGA",
        matchKey: `prestadora onb ${sfx}`,
        aliases: [],
        source: "CURATED",
        sourceDate: new Date("2026-09-01T00:00:00Z"),
      },
    });
    catalogPayers.push(payer.id);

    // Consultorio: el bootstrap deja sede "Principal" sin dirección y la plantilla.
    const r = await saveOnboardingClinic({ acceptLegal: true, name: "Agenda Onboarding" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const tenantId = r.data.tenantId;
    createdTenants.push(tenantId);
    let ctx = await stepperCtx();
    expect(ctx.location).toMatchObject({ name: "Principal", address: null });
    expect(ctx.schedule?.custom).toBe(false);
    expect(ctx.progress).toMatchObject({ locationReady: false, ownScheduleSaved: false });
    expect(deriveResumeStep(ctx.progress)).toBe(STEP.location);

    // Sede: edita LA principal (no crea otra), y es idempotente.
    const loc = await saveOnboardingLocation({
      name: "Palermo",
      address: "Av. Santa Fe 1234",
      city: "CABA",
      province: "Buenos Aires",
      phone: "",
    });
    expect(loc.ok).toBe(true);
    const again = await saveOnboardingLocation({ name: "Palermo", address: "Av. Santa Fe 1234, 3° B", city: "CABA" });
    expect(again.ok).toBe(true);
    const locs = await db.location.findMany({ where: { tenantId } });
    expect(locs).toHaveLength(1);
    expect(locs[0]).toMatchObject({
      id: agendaDefaultIds.location(tenantId),
      isPrimary: true,
      name: "Palermo",
      address: "Av. Santa Fe 1234, 3° B",
      city: "CABA",
      // Campo omitido en el segundo guardado: no se toca.
      province: "Buenos Aires",
      phone: null,
    });
    ctx = await stepperCtx();
    expect(ctx.progress.locationReady).toBe(true);
    expect(deriveResumeStep(ctx.progress)).toBe(STEP.hours);

    // Horario del consultorio: arrastra la plantilla del OWNER (sigue siendo plantilla).
    expect((await setBusinessHours({ start: 9, end: 18, slotMinutes: 30 })).ok).toBe(true);
    ctx = await stepperCtx();
    const sched = ctx.schedule!;
    expect(sched.custom).toBe(false);
    expect(sched.view.ranges).toHaveLength(6);
    expect(sched.view.ranges.every((x) => x.startMin === 540 && x.endMin === 1080)).toBe(true);
    expect(sched.view.tenantHours).toEqual({ startMin: 540, endMin: 1080 });
    expect(deriveResumeStep(ctx.progress)).toBe(STEP.hours);

    // Tu horario: lun-vie partido, sábado libre. Reemplazo atómico con lock.
    const week = [1, 2, 3, 4, 5].flatMap((dow) => [
      { dow, startMin: 540, endMin: 780, locationId: locs[0].id },
      { dow, startMin: 840, endMin: 1080, locationId: locs[0].id },
    ]);
    const saved = await savePractitionerWeek(sched.practitionerId, week, sched.view.version);
    expect(saved.ok).toBe(true);
    const rows = await db.practitionerSchedule.findMany({
      where: { tenantId, practitionerId: sched.practitionerId },
      orderBy: [{ dow: "asc" }, { startMin: "asc" }],
    });
    expect(rows.map((x) => [x.dow, x.startMin, x.endMin])).toEqual(week.map((w) => [w.dow, w.startMin, w.endMin]));
    ctx = await stepperCtx();
    expect(ctx.schedule?.custom).toBe(true);
    expect(deriveResumeStep(ctx.progress)).toBe(STEP.services);

    // Servicio con práctica del catálogo: queda vinculado y habilitado para el OWNER.
    const svc = await createService({
      name: "Sesión de kinesio",
      durationMin: practice.defaultDurationMin!,
      priceCents: 2_000_000,
      maxConcurrent: 3,
      practiceId: practice.id,
    });
    expect(svc.ok).toBe(true);
    if (!svc.ok) return;
    expect(await db.service.findUniqueOrThrow({ where: { id: svc.data.id } })).toMatchObject({
      practiceId: practice.id,
      durationMin: 40,
    });
    expect(
      await db.practitionerService.count({ where: { tenantId, serviceId: svc.data.id, practitionerId: sched.practitionerId } })
    ).toBe(1);
    ctx = await stepperCtx();
    expect(ctx.services[0]).toMatchObject({ practiceName: practice.name });
    expect(deriveResumeStep(ctx.progress)).toBe(STEP.insurers);

    // Obra social del catálogo + copago (dos actions, como la UI).
    const ins = await addInsurerFromCatalog(payer.id);
    expect(ins.ok).toBe(true);
    if (!ins.ok || ins.data.status !== "created") throw new Error("esperaba created");
    expect((await updateInsurer(ins.data.insurerId, { copagoCents: 350_000 })).ok).toBe(true);
    expect(await db.insurer.findUniqueOrThrow({ where: { id: ins.data.insurerId } })).toMatchObject({
      tenantId,
      name: payer.name,
      payerId: payer.id,
      copagoCents: 350_000,
      active: true,
    });
    expect(
      await db.practitionerPayer.count({ where: { tenantId, insurerId: ins.data.insurerId, practitionerId: sched.practitionerId } })
    ).toBe(1);
    // Elegirla dos veces no duplica.
    const dup = await addInsurerFromCatalog(payer.id);
    expect(dup.ok && dup.data.status).toBe("exists");
    expect(await db.insurer.count({ where: { tenantId, payerId: payer.id } })).toBe(1);
    ctx = await stepperCtx();
    expect(deriveResumeStep(ctx.progress)).toBe(STEP.team);

    // Listo: cierra el alta y el stepper ya no se muestra.
    expect((await completeOnboarding()).ok).toBe(true);
    expect((await loadOnboardingContext(sessionUser())).kind).toBe("done");
    // Lo cargado en el alta sigue intacto.
    expect(await db.practitionerSchedule.count({ where: { tenantId } })).toBe(10);
  });

  it("sede: sin dirección no escribe; si falta la principal, la crea (mismo id que el alta)", async () => {
    newIdentity();
    const r = await saveOnboardingClinic({ acceptLegal: true, name: "Sede Faltante" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const tenantId = r.data.tenantId;
    createdTenants.push(tenantId);

    const bad = await saveOnboardingLocation({ name: "Principal", address: "   " });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.fieldErrors?.address?.[0]).toBeTruthy();
    expect((await db.location.findFirstOrThrow({ where: { tenantId } })).address).toBeNull();

    // Alta abierta antes de B2.3: sin sede (y por ende sin franjas).
    await db.practitionerSchedule.deleteMany({ where: { tenantId } });
    await db.location.deleteMany({ where: { tenantId } });
    let ctx = await stepperCtx();
    expect(ctx.location).toBeNull();
    expect(ctx.schedule?.view.isFallback).toBe(true);

    const ok = await saveOnboardingLocation({ name: "Centro", address: "Calle 7 nro 800", city: "La Plata" });
    expect(ok.ok).toBe(true);
    const locs = await db.location.findMany({ where: { tenantId } });
    expect(locs).toHaveLength(1);
    expect(locs[0]).toMatchObject({
      id: agendaDefaultIds.location(tenantId),
      isPrimary: true,
      active: true,
      name: "Centro",
      address: "Calle 7 nro 800",
    });
    ctx = await stepperCtx();
    expect(ctx.progress.locationReady).toBe(true);
  });

  it("un tenant con el alta cerrada nunca ve el stepper", async () => {
    sb.user = { id: A.userId, email: `${A.userId}@test.local`, email_confirmed_at: new Date(0).toISOString(), user_metadata: {} };
    const ctx = await loadOnboardingContext({ id: A.userId, email: `${A.userId}@test.local`, emailVerified: true, fullName: null });
    expect(ctx.kind).toBe("done");
  });

  // ── EV0 · EV-O: tipo de consultorio en el alta (plan §15.4, EV-D2, EV-D5) ──
  describe("EV-O · vertical en el alta", () => {
    it("alta con vertical GENERAL guarda GENERAL y el turnero nace apagado", async () => {
      newIdentity();
      const r = await saveOnboardingClinic({ acceptLegal: true, name: "Consultorio General Onb", vertical: "GENERAL" });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      createdTenants.push(r.data.tenantId);
      const t = await db.tenant.findUniqueOrThrow({ where: { id: r.data.tenantId } });
      expect(t).toMatchObject({ vertical: "GENERAL", publicBookingEnabled: false, onboardingCompletedAt: null });
    });

    it("alta sin vertical → KINESIOLOGY, con el turnero apagado (opt-in, EV-D2)", async () => {
      newIdentity();
      const r = await saveOnboardingClinic({ acceptLegal: true, name: "Kine Por Defecto" });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      createdTenants.push(r.data.tenantId);
      const t = await db.tenant.findUniqueOrThrow({ where: { id: r.data.tenantId } });
      expect(t).toMatchObject({ vertical: "KINESIOLOGY", publicBookingEnabled: false });
    });

    it("una vertical fuera del enum no pasa zod ni crea tenant", async () => {
      newIdentity();
      const before = await db.tenant.count();
      const r = await saveOnboardingClinic({ acceptLegal: true, name: "Vertical Rara", vertical: "DENTAL" as never });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.fieldErrors?.vertical?.[0]).toBeTruthy();
      expect(await db.tenant.count()).toBe(before);
    });

    it("la vertical se cambia re-entrando al paso 2 con el alta abierta, y no después (onboarding-closed)", async () => {
      const uid = newIdentity();
      const r = await saveOnboardingClinic({ acceptLegal: true, name: "Cambia Vertical", vertical: "KINESIOLOGY" });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const tenantId = r.data.tenantId;
      createdTenants.push(tenantId);

      revalidateTagSpy.mockClear();
      const edit = await saveOnboardingClinic({ acceptLegal: true, name: "Cambia Vertical", vertical: "GENERAL" });
      expect(edit).toEqual({ ok: true, data: { tenantId, created: false } });
      expect((await db.tenant.findUniqueOrThrow({ where: { id: tenantId } })).vertical).toBe("GENERAL");
      // Escritor único (C-EV5): audit `tenant.entitlements` en el tenant, misma tx. [BO-Z] El primero es el de la
      // creación (PL-1a: prueba Individual; ya nace INDIVIDUAL, así que el plan no figura como cambio); el segundo, el
      // cambio de vertical.
      const ev = await db.auditEvent.findMany({ where: { tenantId, action: "tenant.entitlements" }, orderBy: { createdAt: "asc" } });
      expect(ev).toHaveLength(2);
      expect(ev[0].payload).toMatchObject({ source: "onboarding", changed: ["subscriptionStatus", "trialEndsAt"] });
      expect(ev[1]).toMatchObject({ actorId: uid, entity: "Tenant", entityId: tenantId });
      expect(ev[1].payload).toMatchObject({ source: "onboarding", changed: ["vertical"], before: { vertical: "KINESIOLOGY" }, after: { vertical: "GENERAL" } });
      // Cache de módulos invalidada después del commit.
      for (const tag of tenantEntitlementTags(tenantId)) expect(revalidateTagSpy).toHaveBeenCalledWith(tag);

      // Re-entrar sin vertical (o con la misma) no audita de nuevo.
      expect((await saveOnboardingClinic({ acceptLegal: true, name: "Cambia Vertical" })).ok).toBe(true);
      expect((await saveOnboardingClinic({ acceptLegal: true, name: "Cambia Vertical", vertical: "GENERAL" })).ok).toBe(true);
      expect(await db.auditEvent.count({ where: { tenantId, action: "tenant.entitlements" } })).toBe(2);
      expect((await db.tenant.findUniqueOrThrow({ where: { id: tenantId } })).vertical).toBe("GENERAL");

      // Cierra el alta.
      expect((await createService({ name: "Consulta", durationMin: 30, priceCents: 1_000_000 })).ok).toBe(true);
      expect((await completeOnboarding()).ok).toBe(true);

      // Después: el paso 2 ya no entra (la cuenta "ya pertenece") …
      const late = await saveOnboardingClinic({ acceptLegal: true, name: "Cambia Vertical", vertical: "KINESIOLOGY" });
      expect(late.ok).toBe(false);
      // … y el escritor único rechaza la source `onboarding` aunque la llame
      // alguien que se saltee ese chequeo (carrera con completeOnboarding).
      const direct = await runWithRls(tenantId, (tx) =>
        applyTenantEntitlementsInTx(tx, {
          tenantId,
          source: "onboarding",
          patch: { vertical: "KINESIOLOGY" },
          actor: { userId: uid, homeTenantId: tenantId },
        })
      );
      expect(direct).toEqual({ ok: false, reason: "onboarding-closed" });
      expect((await db.tenant.findUniqueOrThrow({ where: { id: tenantId } })).vertical).toBe("GENERAL");
      expect(await db.auditEvent.count({ where: { tenantId, action: "tenant.entitlements" } })).toBe(2);
    });
  });

  // ── BO-Z · B4: BO-D1 (prueba PRO de 14 días) y BO-D11 (SIGNUP_MODE) ──
  describe("[BO-Z] alta web: prueba (PL-1a: Individual) y SIGNUP_MODE", () => {
    const prevMode = process.env.SIGNUP_MODE;
    afterAll(() => {
      if (prevMode === undefined) delete process.env.SIGNUP_MODE;
      else process.env.SIGNUP_MODE = prevMode;
    });
    beforeEach(() => {
      delete process.env.SIGNUP_MODE;
    });

    // PL-1a (plan §20.5.8, PL-D10): las altas web nacen INDIVIDUAL en TRIALING (antes, BO-D1: PRO). El plan
    // nuevo vive en `saasPlan`; `plan` (legado) queda espejado por el escritor único (FREE = LEGACY_PLAN_OF.INDIVIDUAL).
    // GA corrida 6 (Martin, 21-nov): la prueba de Individual pasó de 14 a 30 días en `PLAN_DEFAULTS`, pero el alta web
    // lee `SaasPlanConfig.trialDays` (VX2.1) y M41 no toca esa fila (la confirma Martin desde Plataforma › Precios). Por
    // eso los días esperados salen del catálogo y no de `PLAN_DEFAULTS` ni de un 14/30 fijo: antes coincidían por azar.
    it("[PL-1a] el alta web nace PRO → nace INDIVIDUAL en TRIALING con los días del catálogo", async () => {
      const uid = newIdentity();
      const now = new Date();
      const r = await saveOnboardingClinic({ acceptLegal: true, name: "Prueba Individual" });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      createdTenants.push(r.data.tenantId);
      const t = await db.tenant.findUniqueOrThrow({ where: { id: r.data.tenantId } });
      const catalog = await db.saasPlanConfig.findUniqueOrThrow({ where: { plan: "INDIVIDUAL" } });
      const expected = initialSubscriptionFor("INDIVIDUAL", catalog.trialDays, now);
      expect(expected.trialDays).toBeGreaterThan(0);
      expect(t.saasPlan).toBe("INDIVIDUAL");
      expect(t.plan).toBe("FREE");
      expect(t.subscriptionStatus).toBe("TRIALING");
      expect(t.trialEndsAt?.toISOString()).toBe(expected.trialEndsAt?.toISOString());
      const ev = await db.auditEvent.findMany({ where: { tenantId: t.id, action: "tenant.entitlements" } });
      expect(ev).toHaveLength(1);
      expect(ev[0]).toMatchObject({ actorId: uid });
      expect(ev[0].payload).toMatchObject({ source: "onboarding", after: { subscriptionStatus: "TRIALING" } });
      // Ya nace INDIVIDUAL (default de la columna): el plan no figura como cambio.
      expect((ev[0].payload as { changed: string[] }).changed).not.toContain("saasPlan");
    });

    // VX2.1 (handoff 11 de VX2-a): el signup promete los días de `SaasPlanConfig.trialDays` (catálogo, lo edita
    // Plataforma), pero el alta usaba `PLAN_DEFAULTS` (14 fijo). Si Plataforma cambiaba la prueba, la pantalla y el
    // consultorio decían cosas distintas. Ahora el alta lee la fila INDIVIDUAL en la misma tx.
    it("[VX2.1] la prueba del alta web sale de SaasPlanConfig.trialDays del catálogo, no de PLAN_DEFAULTS", async () => {
      const before = await db.saasPlanConfig.findUniqueOrThrow({ where: { plan: "INDIVIDUAL" } });
      try {
        await db.saasPlanConfig.update({ where: { plan: "INDIVIDUAL" }, data: { trialDays: 7 } });
        newIdentity();
        const now = new Date();
        const r = await saveOnboardingClinic({ acceptLegal: true, name: "Prueba Catalogo" });
        if (!r.ok) throw new Error(r.error);
        createdTenants.push(r.data.tenantId);
        const t = await db.tenant.findUniqueOrThrow({ where: { id: r.data.tenantId } });
        expect(t.subscriptionStatus).toBe("TRIALING");
        expect(t.trialEndsAt?.toISOString()).toBe(initialSubscriptionFor("INDIVIDUAL", 7, now).trialEndsAt?.toISOString());

        // 0 en el catálogo = sin prueba: nace ACTIVE sin fecha (mismo contrato que el alta desde Plataforma).
        await db.saasPlanConfig.update({ where: { plan: "INDIVIDUAL" }, data: { trialDays: 0 } });
        newIdentity();
        const r0 = await saveOnboardingClinic({ acceptLegal: true, name: "Sin Prueba" });
        if (!r0.ok) throw new Error(r0.error);
        createdTenants.push(r0.data.tenantId);
        const t0 = await db.tenant.findUniqueOrThrow({ where: { id: r0.data.tenantId } });
        expect(t0.subscriptionStatus).toBe("ACTIVE");
        expect(t0.trialEndsAt).toBeNull();
      } finally {
        await db.saasPlanConfig.update({
          where: { plan: "INDIVIDUAL" },
          data: { trialDays: before.trialDays, updatedById: before.updatedById },
        });
      }
    });

    // VX-Z (B4): el signup lee los días del catálogo PÚBLICO (`getPublicPlanCatalog` filtra `isPublic`) y, sin fila
    // pública, cae a `PLAN_DEFAULTS`; el alta leía la fila sin filtrar. Con el plan oculto, la pantalla prometía 14 y
    // el consultorio nacía con los días de la fila oculta. Ahora el alta lee igual que el signup.
    it("[VX-Z B4] con la fila del plan oculta (isPublic=false) el alta usa PLAN_DEFAULTS, igual que el signup", async () => {
      const before = await db.saasPlanConfig.findUniqueOrThrow({ where: { plan: "INDIVIDUAL" } });
      try {
        await db.saasPlanConfig.update({ where: { plan: "INDIVIDUAL" }, data: { trialDays: 7, isPublic: false } });
        newIdentity();
        const now = new Date();
        const r = await saveOnboardingClinic({ acceptLegal: true, name: "Plan Oculto" });
        if (!r.ok) throw new Error(r.error);
        createdTenants.push(r.data.tenantId);
        const t = await db.tenant.findUniqueOrThrow({ where: { id: r.data.tenantId } });
        expect(t.subscriptionStatus).toBe("TRIALING");
        expect(t.trialEndsAt?.toISOString()).toBe(
          initialSubscriptionFor("INDIVIDUAL", undefined, now).trialEndsAt?.toISOString(),
        );
      } finally {
        await db.saasPlanConfig.update({
          where: { plan: "INDIVIDUAL" },
          data: { trialDays: before.trialDays, isPublic: before.isPublic, updatedById: before.updatedById },
        });
      }
    });

    it("[BO-Z] `onboarding` sin `initial` sigue sin poder escribir el plan (allowlist intacta)", async () => {
      const uid = newIdentity();
      const r = await saveOnboardingClinic({ acceptLegal: true, name: "Allowlist" });
      if (!r.ok) throw new Error(r.error);
      createdTenants.push(r.data.tenantId);
      await expect(
        runWithRls(r.data.tenantId, (tx) =>
          applyTenantEntitlementsInTx(tx, {
            tenantId: r.data.tenantId,
            source: "onboarding",
            patch: { saasPlan: "LIBRE" } as never,
            actor: { userId: uid, homeTenantId: r.data.tenantId },
          })
        )
      ).rejects.toThrow(/no puede escribir "saasPlan"/);
      // Y `initial` sobre un consultorio que ya tiene la prueba tampoco (solo vale en la creación).
      await expect(
        runWithRls(r.data.tenantId, (tx) =>
          applyTenantEntitlementsInTx(tx, {
            tenantId: r.data.tenantId,
            source: "onboarding",
            initial: true,
            patch: { saasPlan: "LIBRE" },
            actor: { userId: uid, homeTenantId: r.data.tenantId },
          })
        )
      ).rejects.toThrow(/estado de creación/);
      expect(await db.tenant.findUniqueOrThrow({ where: { id: r.data.tenantId }, select: { saasPlan: true, plan: true } })).toEqual({
        saasPlan: "INDIVIDUAL",
        plan: "FREE",
      });
    });

    it("[PL-1a] ownerClinical: default true (Titular con Practitioner); false nace sin Practitioner; tipo inválido rebota", async () => {
      newIdentity();
      const bad = await saveOnboardingClinic({ acceptLegal: true, name: "Tipo Malo", ownerClinical: "no" as unknown as boolean });
      expect(bad).toMatchObject({ ok: false, fieldErrors: { ownerClinical: expect.any(Array) } });

      const yes = await saveOnboardingClinic({ acceptLegal: true, name: "Atiende" });
      if (!yes.ok) throw new Error(yes.error);
      createdTenants.push(yes.data.tenantId);
      const m1 = await db.membership.findFirstOrThrow({ where: { tenantId: yes.data.tenantId, role: "OWNER" } });
      expect(m1.clinical).toBe(true);
      expect(await db.practitioner.count({ where: { tenantId: yes.data.tenantId, userId: m1.userId } })).toBe(1);

      newIdentity();
      const no = await saveOnboardingClinic({ acceptLegal: true, name: "No Atiende", ownerClinical: false });
      if (!no.ok) throw new Error(no.error);
      createdTenants.push(no.data.tenantId);
      const m2 = await db.membership.findFirstOrThrow({ where: { tenantId: no.data.tenantId, role: "OWNER" } });
      expect(m2.clinical).toBe(false);
      expect(await db.practitioner.count({ where: { tenantId: no.data.tenantId, userId: m2.userId } })).toBe(0);
    });

    // VX-Z (decisión 24 del orquestador, default para Martin): un Titular que NO atiende (`ownerClinical=false`) en
    // un plan Individual (1 lugar) ocupa ese lugar sin agenda y no puede invitar a nadie que atienda: un consultorio
    // sin salida. Esa alta nace en prueba CONSULTORIO; desde GO-A1 (26-nov) con los días de la fila INDIVIDUAL (la de
    // Consultorio se ignora: con 0 días el alta abierta nacía ACTIVE sin fin, un Consultorio gratis).
    it("[VX-Z] alta web con ownerClinical=false nace en prueba CONSULTORIO (días de la fila Individual, GO-A1)", async () => {
      const before = await db.saasPlanConfig.findUnique({ where: { plan: "CONSULTORIO" } });
      try {
        if (before) await db.saasPlanConfig.update({ where: { plan: "CONSULTORIO" }, data: { trialDays: 9 } });
        const uid = newIdentity();
        const now = new Date();
        const r = await saveOnboardingClinic({ acceptLegal: true, name: "Titular Gestor", ownerClinical: false });
        if (!r.ok) throw new Error(r.error);
        createdTenants.push(r.data.tenantId);
        const t = await db.tenant.findUniqueOrThrow({ where: { id: r.data.tenantId } });
        const ind = await db.saasPlanConfig.findFirst({ where: { plan: "INDIVIDUAL", isPublic: true } });
        const expected = initialSubscriptionFor("INDIVIDUAL", ind?.trialDays, now); // misma fecha: solo depende de los días
        expect(t.saasPlan).toBe("CONSULTORIO");
        expect(t.plan).toBe("STARTER");
        expect(t.subscriptionStatus).toBe("TRIALING");
        expect(t.trialEndsAt?.toISOString()).toBe(expected.trialEndsAt?.toISOString());
        const ev = await db.auditEvent.findMany({ where: { tenantId: t.id, action: "tenant.entitlements" } });
        expect(ev).toHaveLength(1);
        expect(ev[0]).toMatchObject({ actorId: uid });
        expect((ev[0].payload as { changed: string[] }).changed).toContain("saasPlan");

        // El que atiende sigue naciendo INDIVIDUAL (no cambia el contrato de PL-1a).
        newIdentity();
        const yes = await saveOnboardingClinic({ acceptLegal: true, name: "Titular Que Atiende" });
        if (!yes.ok) throw new Error(yes.error);
        createdTenants.push(yes.data.tenantId);
        expect((await db.tenant.findUniqueOrThrow({ where: { id: yes.data.tenantId } })).saasPlan).toBe("INDIVIDUAL");
      } finally {
        if (before) {
          await db.saasPlanConfig.update({
            where: { plan: "CONSULTORIO" },
            data: { trialDays: before.trialDays, updatedById: before.updatedById },
          });
        }
      }
    });

    it("[BO-Z] SIGNUP_MODE=assisted: no crea un consultorio nuevo (copy de «escribinos»)", async () => {
      process.env.SIGNUP_MODE = "assisted";
      const uid = newIdentity();
      const before = await db.tenant.count();
      const r = await saveOnboardingClinic({ acceptLegal: true, name: "Asistido" });
      expect(r).toEqual({ ok: false, error: expect.stringContaining("Por ahora las altas son asistidas: escribinos desde la página de contacto") });
      expect(await db.tenant.count()).toBe(before);
      expect((await ownedState(uid)).memberships).toHaveLength(0);
    });

    it("[BO-Z] SIGNUP_MODE=assisted: un alta abierta (p. ej. creada desde Plataforma) se sigue editando en el paso 2", async () => {
      const uid = newIdentity();
      const r = await saveOnboardingClinic({ acceptLegal: true, name: "Abierta Antes" });
      if (!r.ok) throw new Error(r.error);
      createdTenants.push(r.data.tenantId);
      process.env.SIGNUP_MODE = "assisted";
      const edit = await saveOnboardingClinic({ acceptLegal: true, name: "Abierta Después" });
      expect(edit).toEqual({ ok: true, data: { tenantId: r.data.tenantId, created: false } });
      expect((await db.tenant.findUniqueOrThrow({ where: { id: r.data.tenantId } })).name).toBe("Abierta Después");
      expect((await ownedState(uid)).memberships).toHaveLength(1);
    });
  });
});
