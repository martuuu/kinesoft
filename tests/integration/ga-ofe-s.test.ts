/**
 * [GA-OFE-S1..S9, S11] La oferta editable (plan «GA» §5.9, M41, diseño §3.2-§3.4, C-OFE1..C-OFE11) contra Postgres en
 * los dos roles. Símbolos REALES: `updateOffer` / `getOfferSettings` / `listOfferHistory` (con `requirePlatformAdmin`
 * real), el escritor único `scheduleOfferChangeInTx`, el cron `runOfferChanges` y el lector `getPublicOffer`. Se mockea
 * solo el paso extra de la 2FA (igual que `platform-billing.test.ts`) y, en S6, la respuesta de la base.
 *
 * `SaasOfferConfig` es UNA fila global: cada test la deja como la encontró (foto en `beforeAll`, restauración en
 * `afterEach`), y las filas del historial que crea un test se borran al terminar con `session_replication_role =
 * replica` (lo único que el trigger de solo inserción deja pasar en un test), para que el cron de otro test no las vea.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient, SaasPlan } from "@prisma/client";

vi.mock("@/lib/two-factor-step-up", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/two-factor-step-up")>()),
  requireStepUp: async () => {},
}));

import { ForbiddenError } from "@/lib/session";
import { prismaService } from "@/lib/db";
import { runWithRls } from "@/lib/rls";
import { getOfferSettings, listOfferHistory, updateOffer } from "@/lib/platform-offer";
import { runOfferChanges, scheduleOfferChangeInTx } from "@/lib/saas-offer-internal";
import { getPublicOffer } from "@/lib/saas-offer-public";
import { FALLBACK_PUBLIC_OFFER } from "@/lib/marketing/offer";
import { SAAS_PLANS_TAG } from "@/lib/cache-tags";
import { toARDateKey } from "@/lib/datetime-ar";
import { addDaysKey } from "@/lib/saas-billing-logic";
import type { OfferChangeInput } from "@/lib/saas-offer-types";
import { revalidatePathSpy, revalidateTagSpy, usePassthroughUnstableCache } from "@/tests/helpers/integration-setup";
import { asUser } from "@/tests/helpers/actor";
import { ownerClient, createEphemeralTenant, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const DAY = 86_400_000;

describe.skipIf(!RUN)("[GA-OFE-S] oferta editable desde Plataforma", () => {
  let db: PrismaClient;
  let S: EphemeralTenant; // superadmin
  let A: EphemeralTenant; // consultorio común
  let preexisting = new Set<string>();
  let cfg0: Awaited<ReturnType<PrismaClient["saasOfferConfig"]["findUniqueOrThrow"]>>;
  let trial0: { plan: SaasPlan; trialDays: number; updatedById: string | null }[] = [];

  const today = () => toARDateKey(new Date());
  const cfg = () => db.saasOfferConfig.findUniqueOrThrow({ where: { id: "default" } });
  const schedule = (input: OfferChangeInput, effectiveFrom: Date, now: Date, note: string | null = null) =>
    prismaService.$transaction((tx) => scheduleOfferChangeInTx(tx, { input, effectiveFrom, note, actorId: S.userId, now }));
  const changeCount = () => db.saasOfferChange.count();

  beforeAll(async () => {
    db = ownerClient();
    S = await createEphemeralTenant(db);
    await db.userProfile.update({ where: { id: S.userId }, data: { isPlatformAdmin: true } });
    A = await createEphemeralTenant(db, { saasPlan: "CONSULTORIO" });
    preexisting = new Set((await db.saasOfferChange.findMany({ select: { id: true } })).map((r) => r.id));
    cfg0 = await cfg();
    trial0 = await db.saasPlanConfig.findMany({ select: { plan: true, trialDays: true, updatedById: true } });
    usePassthroughUnstableCache();
  });

  /** Borra las filas del historial (y su auditoría) que no estaban antes del archivo. Un test que programa con un `now`
   * adelantado deja `createdAt` en el futuro: si quedara, el cron del test siguiente lo vería como «más nuevo» y pisaría
   * sus cambios. `session_replication_role = replica` es lo único que pasa por el trigger de solo inserción. */
  async function purgeMine() {
    const ids = (await db.saasOfferChange.findMany({ select: { id: true } })).map((r) => r.id).filter((id) => !preexisting.has(id));
    if (!ids.length) return;
    await db.$transaction([
      db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
      db.$executeRaw`DELETE FROM "SaasOfferChange" WHERE "id" = ANY(${ids})`,
      db.$executeRaw`DELETE FROM "PlatformAuditEvent" WHERE "entityId" = ANY(${ids})`,
    ]);
  }

  afterEach(async () => {
    await purgeMine();
    const { id: _id, updatedAt: _u, ...rest } = cfg0;
    await db.saasOfferConfig.update({ where: { id: "default" }, data: rest });
    for (const t of trial0) {
      await db.saasPlanConfig.update({ where: { plan: t.plan }, data: { trialDays: t.trialDays, updatedById: t.updatedById } });
    }
  });

  afterAll(async () => {
    if (db) await purgeMine();
    await A?.cleanup();
    await S?.cleanup();
    await db?.$disconnect();
  });

  beforeEach(() => {
    revalidateTagSpy.mockClear();
    revalidatePathSpy.mockClear();
    asUser(S.userId);
  });

  it("[GA-OFE-S1] cambio con fecha de hoy: fila aplicada, vigente actualizado y `previous` con el valor anterior; columnas ajenas en NULL", async () => {
    const before = await cfg();
    const pct = before.annualDiscountPct === 20 ? 25 : 20;
    const r = await updateOffer({ kind: "ANNUAL_DISCOUNT", annualDiscountPct: pct, effectiveFrom: today(), note: "Prueba" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.appliedNow).toBe(true);
    expect((await cfg()).annualDiscountPct).toBe(pct);
    expect((await cfg()).updatedById).toBe(S.userId);
    const row = await db.saasOfferChange.findUniqueOrThrow({ where: { id: r.data.changeId } });
    expect(row).toMatchObject({ kind: "ANNUAL_DISCOUNT", annualDiscountPct: pct, plan: null, note: "Prueba", createdById: S.userId });
    expect(row.appliedAt).not.toBeNull();
    expect(row.previous).toEqual({ annualDiscountPct: before.annualDiscountPct });
    // C-OFE2: el INSERT crudo deja NULL (no `{}`) la lista de planes de una fila que no es LAUNCH_OFFER.
    const [raw] = await db.$queryRaw<{ plansNull: boolean; others: number }[]>`
      SELECT "launchPlans" IS NULL AS "plansNull",
             num_nonnulls("sitePriceCents","annualPublic","launchEnabled","launchStartsOn","launchEndsOn","trialDays")::int AS "others"
        FROM "SaasOfferChange" WHERE "id" = ${r.data.changeId}`;
    expect(raw).toEqual({ plansNull: true, others: 0 });

    // La oferta lanzamiento con fechas: el día que se guarda es el que se lee (C-OFE9).
    const l = await updateOffer({
      kind: "LAUNCH_OFFER",
      launchEnabled: true,
      launchStartsOn: "2026-12-01",
      launchEndsOn: "2027-01-31",
      launchPlans: ["CLINICA", "CONSULTORIO"],
      effectiveFrom: today(),
    });
    expect(l.ok).toBe(true);
    const pub = await getPublicOffer();
    expect(pub.offer.launch).toEqual({ enabled: true, startsOn: "2026-12-01", endsOn: "2027-01-31", plans: ["CLINICA", "CONSULTORIO"] });
    const settings = await getOfferSettings();
    expect(settings.current.launch).toEqual({ enabled: true, startsOn: "2026-12-01", endsOn: "2027-01-31", plans: ["CONSULTORIO", "CLINICA"] });
    const hist = await listOfferHistory();
    expect(hist[0]).toMatchObject({ kind: "LAUNCH_OFFER", value: { launchStartsOn: "2026-12-01", launchEndsOn: "2027-01-31" } });
    expect(hist[0].createdByEmail).toContain("@");
  });

  it("[GA-OFE-S2] cambio futuro: lo vigente no cambia y el cron lo aplica una sola vez", async () => {
    const before = await cfg();
    const price = before.sitePriceCents + 100_000;
    const r = await updateOffer({ kind: "SITE_PRICE", sitePriceCents: price, effectiveFrom: addDaysKey(today(), 1) });
    expect(r.ok && !r.data.appliedNow).toBe(true);
    if (!r.ok) return;
    expect((await cfg()).sitePriceCents).toBe(before.sitePriceCents);
    expect((await getOfferSettings()).pending.SITE_PRICE).toMatchObject({ changeId: r.data.changeId, value: { sitePriceCents: price } });

    const later = new Date(Date.now() + 2 * DAY);
    const first = await runOfferChanges(later);
    expect(first).toMatchObject({ applied: 1, errors: 0, revalidated: true });
    const second = await runOfferChanges(later);
    expect(second).toMatchObject({ applied: 0, superseded: 0, errors: 0 });
    expect((await cfg()).sitePriceCents).toBe(price);
    expect((await db.saasOfferChange.findUniqueOrThrow({ where: { id: r.data.changeId } })).appliedAt).not.toBeNull();
  });

  it("[GA-OFE-S3] un cambio aplicado no es revertido por uno más viejo que quedó pendiente; reprogramar con la misma vigencia deja sin efecto al anterior", async () => {
    const t0 = new Date();
    const old = await schedule({ kind: "ANNUAL_DISCOUNT", annualDiscountPct: 31 }, new Date(t0.getTime() + DAY), t0);
    expect(old.ok && !old.appliedNow).toBe(true);
    // Dos días después (el cron no corrió), se aplica uno nuevo en el acto: pisa al viejo ya vencido.
    const t2 = new Date(t0.getTime() + 2 * DAY);
    const neu = await schedule({ kind: "ANNUAL_DISCOUNT", annualDiscountPct: 32 }, t2, t2);
    expect(neu.ok && neu.appliedNow).toBe(true);
    if (!old.ok) return;
    expect((await db.saasOfferChange.findUniqueOrThrow({ where: { id: old.changeId } })).appliedAt).not.toBeNull();
    await runOfferChanges(new Date(t0.getTime() + 3 * DAY));
    expect((await cfg()).annualDiscountPct).toBe(32);

    // D-OFE-9: no hay «cancelar»; uno programado más tarde con la misma vigencia gana (el cron va por creación).
    const a = await schedule({ kind: "ANNUAL_DISCOUNT", annualDiscountPct: 40 }, new Date(t0.getTime() + 5 * DAY), new Date(t0.getTime() + 3 * DAY));
    const b = await schedule({ kind: "ANNUAL_DISCOUNT", annualDiscountPct: 32 }, new Date(t0.getTime() + 5 * DAY), new Date(t0.getTime() + 4 * DAY));
    expect(a.ok && b.ok).toBe(true); // b es igual al vigente, pero hay un pendiente: no es «sin cambios»
    await runOfferChanges(new Date(t0.getTime() + 6 * DAY));
    expect((await cfg()).annualDiscountPct).toBe(32);
  });

  it("[GA-C6-ZF-1] un cambio aplicado ya pisa también los pendientes FUTUROS del mismo tipo y plan (D-OFE-9); los de otro tipo siguen", async () => {
    const t0 = new Date();
    const fut = await schedule({ kind: "ANNUAL_DISCOUNT", annualDiscountPct: 41 }, new Date(t0.getTime() + 3 * DAY), t0);
    const other = await schedule({ kind: "SITE_PRICE", sitePriceCents: 16_100_000 }, new Date(t0.getTime() + 3 * DAY), t0);
    expect(fut.ok && other.ok).toBe(true);
    if (!fut.ok || !other.ok) return;
    const now = await schedule({ kind: "ANNUAL_DISCOUNT", annualDiscountPct: 42 }, t0, t0);
    expect(now.ok && now.appliedNow).toBe(true);
    expect((await db.saasOfferChange.findUniqueOrThrow({ where: { id: fut.changeId } })).appliedAt).not.toBeNull();
    expect((await db.saasOfferChange.findUniqueOrThrow({ where: { id: other.changeId } })).appliedAt).toBeNull();
    const settings = await getOfferSettings();
    expect(settings.pending.ANNUAL_DISCOUNT).toBeNull();
    expect(settings.pending.SITE_PRICE).toMatchObject({ changeId: other.changeId });
    // El cron del día 4 no vuelve al 41: el pendiente quedó pisado.
    await runOfferChanges(new Date(t0.getTime() + 4 * DAY));
    expect((await cfg()).annualDiscountPct).toBe(42);
  });

  it("[GA-C6-ZF-1b] el próximo pendiente que muestra Plataforma es el que va a regir: con dos de la misma vigencia, el último programado", async () => {
    const t0 = new Date();
    const eff = new Date(t0.getTime() + 5 * DAY);
    const a = await schedule({ kind: "ANNUAL_DISCOUNT", annualDiscountPct: 43 }, eff, t0);
    const b = await schedule({ kind: "ANNUAL_DISCOUNT", annualDiscountPct: 44 }, eff, new Date(t0.getTime() + 1000));
    expect(a.ok && b.ok).toBe(true);
    if (!b.ok) return;
    expect((await getOfferSettings()).pending.ANNUAL_DISCOUNT).toMatchObject({ changeId: b.changeId, value: { annualDiscountPct: 44 } });
    await runOfferChanges(new Date(t0.getTime() + 6 * DAY));
    expect((await cfg()).annualDiscountPct).toBe(44);
  });

  it("[GA-OFE-S4] dos tipos programados no se pisan: el porcentaje en D+1 y el precio del Sitio en D+2", async () => {
    const before = await cfg();
    const t0 = new Date();
    const pct = await schedule({ kind: "ANNUAL_DISCOUNT", annualDiscountPct: 33 }, new Date(t0.getTime() + DAY), t0);
    const site = await schedule({ kind: "SITE_PRICE", sitePriceCents: 15_900_000 }, new Date(t0.getTime() + 2 * DAY), t0);
    expect(pct.ok && site.ok).toBe(true);
    const r1 = await runOfferChanges(new Date(t0.getTime() + 1.5 * DAY));
    expect(r1.applied).toBe(1);
    expect(await cfg()).toMatchObject({ annualDiscountPct: 33, sitePriceCents: before.sitePriceCents });
    const r2 = await runOfferChanges(new Date(t0.getTime() + 2.5 * DAY));
    expect(r2.applied).toBe(1);
    expect(await cfg()).toMatchObject({ annualDiscountPct: 33, sitePriceCents: 15_900_000 });
  });

  it("[GA-OFE-S5] TRIAL_DAYS escribe SaasPlanConfig.trialDays y no toca el trialEndsAt de un consultorio en prueba", async () => {
    const endsAt = new Date(Date.now() + 10 * DAY);
    await db.tenant.update({ where: { id: A.tenantId }, data: { subscriptionStatus: "TRIALING", trialEndsAt: endsAt } });
    const before = await db.saasPlanConfig.findUniqueOrThrow({ where: { plan: "CONSULTORIO" } });
    const days = before.trialDays === 30 ? 45 : 30;
    const r = await updateOffer({ kind: "TRIAL_DAYS", plan: "CONSULTORIO", trialDays: days, effectiveFrom: today() });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect((await db.saasPlanConfig.findUniqueOrThrow({ where: { plan: "CONSULTORIO" } })).trialDays).toBe(days);
    expect(await db.saasOfferChange.findUniqueOrThrow({ where: { id: r.data.changeId } })).toMatchObject({
      kind: "TRIAL_DAYS",
      plan: "CONSULTORIO",
      trialDays: days,
      previous: { plan: "CONSULTORIO", trialDays: before.trialDays },
    });
    const t = await db.tenant.findUniqueOrThrow({ where: { id: A.tenantId } });
    expect(t.trialEndsAt?.getTime()).toBe(endsAt.getTime());
    expect((await getOfferSettings()).trialDays.find((x) => x.plan === "CONSULTORIO")?.trialDays).toBe(days);
  });

  it("[GA-OFE-S7] sin superadmin: rechazado y nada escrito; con superadmin: auditoría platform.offer.change en la misma tx", async () => {
    asUser(A.userId);
    const n0 = await changeCount();
    await expect(updateOffer({ kind: "ANNUAL_PUBLIC", annualPublic: true, effectiveFrom: today() })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(getOfferSettings()).rejects.toBeInstanceOf(ForbiddenError);
    await expect(listOfferHistory()).rejects.toBeInstanceOf(ForbiddenError);
    expect(await changeCount()).toBe(n0);
    expect((await cfg()).annualPublic).toBe(cfg0.annualPublic);

    asUser(S.userId);
    const r = await updateOffer({ kind: "ANNUAL_PUBLIC", annualPublic: !cfg0.annualPublic, effectiveFrom: today(), note: "Lanzamiento" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const audit = await db.platformAuditEvent.findMany({ where: { entityId: r.data.changeId } });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ action: "platform.offer.change", entity: "SaasOfferChange" });
    expect(audit[0].payload).toMatchObject({
      kind: "ANNUAL_PUBLIC",
      value: { annualPublic: !cfg0.annualPublic },
      previous: { annualPublic: cfg0.annualPublic },
      appliedNow: true,
    });
  });

  it("[GA-OFE-S8] «sin cambios» no deja fila ni auditoría", async () => {
    const n0 = await changeCount();
    const r = await updateOffer({ kind: "SITE_PRICE", sitePriceCents: cfg0.sitePriceCents, effectiveFrom: today() });
    expect(r).toEqual({ ok: false, error: "No cambiaste nada." });
    expect(revalidateTagSpy).not.toHaveBeenCalledWith(SAAS_PLANS_TAG);
    const l = await updateOffer({
      kind: "LAUNCH_OFFER",
      launchEnabled: cfg0.launchEnabled,
      launchStartsOn: null,
      launchEndsOn: null,
      launchPlans: [...cfg0.launchPlans].reverse(),
      effectiveFrom: today(),
    });
    // Solo es «sin cambios» si la siembra no tiene fechas (lo de M41); con fechas es un cambio legítimo.
    if (cfg0.launchStartsOn === null && cfg0.launchEndsOn === null) expect(l.ok).toBe(false);
    else expect(l.ok).toBe(true);
    if (!l.ok) expect(await changeCount()).toBe(n0);
    // GA WA2 M42d le pone fechas a la oferta: sacárselas es un cambio aplicado y revalida (C-OFE6). Sin fechas, nada.
    if (l.ok) expect(revalidateTagSpy).toHaveBeenCalledWith(SAAS_PLANS_TAG);
    else expect(revalidateTagSpy).not.toHaveBeenCalledWith(SAAS_PLANS_TAG);
  });

  it("[GA-OFE-S9] revalida saas-plans, / y /precios solo si aplicó", async () => {
    const future = await updateOffer({ kind: "ANNUAL_DISCOUNT", annualDiscountPct: 34, effectiveFrom: addDaysKey(today(), 3) });
    expect(future.ok && !future.data.appliedNow).toBe(true);
    expect(revalidateTagSpy).not.toHaveBeenCalledWith(SAAS_PLANS_TAG);
    expect(revalidatePathSpy).not.toHaveBeenCalledWith("/precios");
    expect(revalidatePathSpy).toHaveBeenCalledWith("/plataforma/precios");

    const now = await updateOffer({ kind: "ANNUAL_DISCOUNT", annualDiscountPct: 35, effectiveFrom: today() });
    expect(now.ok && now.data.appliedNow).toBe(true);
    expect(revalidateTagSpy).toHaveBeenCalledWith(SAAS_PLANS_TAG);
    expect(revalidatePathSpy).toHaveBeenCalledWith("/");
    expect(revalidatePathSpy).toHaveBeenCalledWith("/precios");
    // D-OFE-9 (C6-ZA-1, `[GA-C6-ZF-1]`): el aplicado hoy pisa también al de D+3 del mismo tipo.
    if (future.ok) expect((await db.saasOfferChange.findUniqueOrThrow({ where: { id: future.data.changeId } })).appliedAt).not.toBeNull();
  });

  it("[GA-OFE-S11] con kinesoft_app y el GUC de un consultorio la oferta vigente se lee; getPublicOffer sigue el interruptor", async () => {
    const row = await runWithRls(A.tenantId, (tx) => tx.saasOfferConfig.findUnique({ where: { id: "default" } }));
    expect(row?.annualDiscountPct).toBe(cfg0.annualDiscountPct);
    expect((await getPublicOffer()).stage).toBe(cfg0.annualPublic ? "anual" : "lista");
    const r = await updateOffer({ kind: "ANNUAL_PUBLIC", annualPublic: !cfg0.annualPublic, effectiveFrom: today() });
    expect(r.ok).toBe(true);
    expect((await getPublicOffer()).stage).toBe(cfg0.annualPublic ? "lista" : "anual");
  });
  // Va ÚLTIMO a propósito: el espía sobre el delegado de `prismaService` no se puede restaurar (es un proxy:
  // `mockRestore` lo deja sin el método y, consumido el «once», el original llamado por el espía pierde su `this`).
  it("[GA-OFE-S6] getPublicOffer con la tabla vacía o con la base que rechaza → respaldo «lista», sin tirar", async () => {
    const { id: _id, ...snapshot } = await cfg();
    await db.saasOfferConfig.update({ where: { id: "default" }, data: { annualPublic: true } });
    expect((await getPublicOffer()).stage).toBe("anual");
    await db.saasOfferConfig.delete({ where: { id: "default" } });
    try {
      await expect(getPublicOffer()).resolves.toEqual({ offer: FALLBACK_PUBLIC_OFFER.offer, stage: "lista" });
    } finally {
      await db.saasOfferConfig.create({ data: { id: "default", ...snapshot, annualPublic: true } });
    }

    vi.spyOn(prismaService.saasOfferConfig, "findUnique").mockRejectedValueOnce(new Error("connection refused"));
    await expect(getPublicOffer()).resolves.toEqual({ offer: FALLBACK_PUBLIC_OFFER.offer, stage: "lista" });
  });
});
