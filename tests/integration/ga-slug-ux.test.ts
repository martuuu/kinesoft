/**
 * [GA-SLUG-UX7..9] Dirección pública del alta contra Postgres (decisión de Martin del 20-nov, plan «GA»): la dirección
 * es la elegida (o el nombre tal cual), nunca se numera ni se le pega un sufijo sola; tomada o reservada se rechaza con
 * 2 o 3 sugerencias LIBRES; y en una carrera entre dos altas el único de `Tenant.slug` decide y la perdedora ve «tomada».
 *
 * Actions REALES (`checkOnboardingSlug`, `saveOnboardingClinic`); solo se mockea quién es el usuario de Supabase. Para la
 * carrera, cada pedido lleva su usuario en un `AsyncLocalStorage` (los dos corren a la vez).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { AsyncLocalStorage } from "node:async_hooks";
import { checkOnboardingSlug, saveOnboardingClinic } from "@/lib/onboarding";
import { SLUG_STATUS_MESSAGE } from "@/lib/onboarding-logic";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { ownerClient, createEphemeralTenant, deleteTenantDeep, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

type SbUser = { id: string; email: string; email_confirmed_at: string | null; user_metadata: Record<string, unknown> };
const sb = vi.hoisted(() => ({ user: null as null | SbUser, als: null as null | { getStore(): unknown } }));
vi.mock("@/lib/supabase/server", () => ({
  getSupabaseServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: (sb.als?.getStore() as SbUser | undefined) ?? sb.user }, error: null }) },
  }),
}));

const RUN = process.env.INTEGRATION === "1";
const PREFIX = "test-user-slg-";

describe.skipIf(!RUN)("[GA-SLUG-UX] dirección pública del alta", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let closed: EphemeralTenant;
  let aSlug: string;
  let closedSlug: string;
  const aliasSlug = `slg-alias-${uniqueSuffix()}`.toLowerCase();
  const als = new AsyncLocalStorage<SbUser>();

  beforeAll(async () => {
    sb.als = als;
    db = ownerClient();
    A = await createEphemeralTenant(db);
    closed = await createEphemeralTenant(db, { status: "CLOSED" });
    aSlug = (await db.tenant.findUniqueOrThrow({ where: { id: A.tenantId }, select: { slug: true } })).slug;
    closedSlug = (await db.tenant.findUniqueOrThrow({ where: { id: closed.tenantId }, select: { slug: true } })).slug;
    await db.tenantSlugAlias.create({ data: { slug: aliasSlug, tenantId: A.tenantId } });
  });
  afterAll(async () => {
    const leaked = await db.membership.findMany({
      where: { userId: { startsWith: PREFIX }, role: "OWNER" },
      select: { tenantId: true },
    });
    for (const t of new Set(leaked.map((m) => m.tenantId))) await deleteTenantDeep(db, t);
    await db.userProfile.deleteMany({ where: { id: { startsWith: PREFIX } } });
    await db.tenantSlugAlias.deleteMany({ where: { slug: aliasSlug } });
    await A?.cleanup();
    await closed?.cleanup();
    sb.als = null;
    await db?.$disconnect();
  });
  beforeEach(() => __rateLimitInternals.reset());

  const identity = (): SbUser => {
    const id = `${PREFIX}${uniqueSuffix()}`;
    return { id, email: `${id}@test.local`, email_confirmed_at: new Date(0).toISOString(), user_metadata: { full_name: "Ana Paz" } };
  };
  const as = <T>(u: SbUser, fn: () => Promise<T>) => als.run(u, fn);
  const exists = async (slugs: string[]) =>
    (await db.tenant.count({ where: { slug: { in: slugs } } })) + (await db.tenantSlugAlias.count({ where: { slug: { in: slugs } } }));

  it("[GA-SLUG-UX7] checkOnboardingSlug: libre, tomada (activo, dado de baja y alias) y reservada, con 2-3 sugerencias libres", async () => {
    const u = identity();
    const free = await as(u, () => checkOnboardingSlug({ slug: `Movare ${uniqueSuffix()}` }));
    expect(free.ok && free.data.status).toBe("free");
    expect(free.ok && free.data.suggestions).toEqual([]);

    for (const taken of [aSlug, closedSlug, aliasSlug]) {
      const r = await as(u, () => checkOnboardingSlug({ slug: taken, vertical: "KINESIOLOGY" }));
      expect(r.ok, taken).toBe(true);
      if (!r.ok) return;
      expect(r.data.status, taken).toBe("taken");
      expect(r.data.suggestions.length, taken).toBeGreaterThanOrEqual(2);
      expect(r.data.suggestions.length, taken).toBeLessThanOrEqual(3);
      expect(new Set(r.data.suggestions).size).toBe(r.data.suggestions.length);
      expect(r.data.suggestions).not.toContain(taken);
      expect(await exists(r.data.suggestions), taken).toBe(0);
    }

    // Una sugerencia que ya existe no se ofrece: se toma `<A>-consultorio` y deja de aparecer.
    const first = await as(u, () => checkOnboardingSlug({ slug: aSlug, vertical: "KINESIOLOGY" }));
    expect(first.ok && first.data.suggestions[0]).toBe(`${aSlug}-consultorio`);
    await db.tenantSlugAlias.create({ data: { slug: `${aSlug}-consultorio`, tenantId: A.tenantId } });
    try {
      const again = await as(u, () => checkOnboardingSlug({ slug: aSlug, vertical: "KINESIOLOGY" }));
      expect(again.ok && again.data.suggestions).not.toContain(`${aSlug}-consultorio`);
      expect(again.ok && again.data.suggestions.length).toBe(3);
    } finally {
      await db.tenantSlugAlias.delete({ where: { slug: `${aSlug}-consultorio` } });
    }

    const reserved = await as(u, () => checkOnboardingSlug({ slug: "Osteopatía", vertical: "KINESIOLOGY" }));
    expect(reserved.ok && reserved.data).toMatchObject({ slug: "osteopatia", status: "reserved" });
    expect(reserved.ok && reserved.data.suggestions).toContain("osteopatia-consultorio");

    // Sin sesión no responde (no es un buscador público de slugs).
    sb.user = null;
    const anon = await checkOnboardingSlug({ slug: aSlug });
    expect(anon.ok).toBe(false);
  });

  it("[GA-SLUG-UX8] el alta no numera ni agrega sufijo: tomada o reservada rebota en el campo; la sugerencia elegida se guarda tal cual", async () => {
    const u = identity();
    // Elegida y tomada.
    const taken = await as(u, () => saveOnboardingClinic({ name: "Movare", slug: aSlug, acceptLegal: true }));
    expect(taken.ok).toBe(false);
    if (taken.ok) return;
    expect(taken.fieldErrors?.slug).toEqual([SLUG_STATUS_MESSAGE.taken]);
    const sugg = taken.fieldErrors?.slugSuggestions ?? [];
    expect(sugg.length).toBeGreaterThanOrEqual(2);
    expect(await exists(sugg)).toBe(0);
    expect(await db.membership.count({ where: { userId: u.id } })).toBe(0);

    // Sin elegir, el nombre tal cual: «Osteopatía» es reservada y NO se convierte en «osteopatia-consultorio».
    const reserved = await as(u, () => saveOnboardingClinic({ name: "Osteopatía", acceptLegal: true }));
    expect(!reserved.ok && reserved.fieldErrors?.slug).toEqual([SLUG_STATUS_MESSAGE.reserved]);
    expect(await db.membership.count({ where: { userId: u.id } })).toBe(0);

    // La sugerencia elegida se guarda exactamente así.
    const ok = await as(u, () => saveOnboardingClinic({ name: "Movare", slug: sugg[0], acceptLegal: true }));
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    const t = await db.tenant.findUniqueOrThrow({ where: { id: ok.data.tenantId }, select: { slug: true, name: true } });
    expect(t).toEqual({ slug: sugg[0], name: "Movare" });

    // Otro alta con el MISMO nombre y sin elegir dirección: rebota (antes `freeSlugFor` le daba `<nombre>-2` sola).
    const name = `Centro Slug ${uniqueSuffix()}`;
    const u1 = identity();
    const first = await as(u1, () => saveOnboardingClinic({ name, acceptLegal: true }));
    expect(first.ok).toBe(true);
    const u2 = identity();
    const second = await as(u2, () => saveOnboardingClinic({ name, acceptLegal: true }));
    expect(!second.ok && second.fieldErrors?.slug).toEqual([SLUG_STATUS_MESSAGE.taken]);
    expect(await db.membership.count({ where: { userId: u2.id } })).toBe(0);
  });

  it("[GA-SLUG-UX9] carrera: dos altas con la misma dirección a la vez → una gana y la otra ve «tomada» con sugerencias", async () => {
    const slug = `slg-carrera-${uniqueSuffix()}`.toLowerCase();
    const u1 = identity();
    const u2 = identity();
    const [r1, r2] = await Promise.all([
      as(u1, () => saveOnboardingClinic({ name: "Carrera Uno", slug, acceptLegal: true })),
      as(u2, () => saveOnboardingClinic({ name: "Carrera Dos", slug, acceptLegal: true })),
    ]);
    const wins = [r1, r2].filter((r) => r.ok);
    const loses = [r1, r2].filter((r) => !r.ok);
    expect(wins).toHaveLength(1);
    expect(loses).toHaveLength(1);
    const lost = loses[0];
    if (lost.ok) return;
    expect(lost.fieldErrors?.slug).toEqual([SLUG_STATUS_MESSAGE.taken]);
    const sugg = lost.fieldErrors?.slugSuggestions ?? [];
    expect(sugg.length).toBeGreaterThanOrEqual(2);
    expect(sugg).not.toContain(slug);
    expect(await db.tenant.count({ where: { slug } })).toBe(1);
    // La perdedora no quedó con un consultorio a medias.
    const loser = r1.ok ? u2 : u1;
    expect(await db.membership.count({ where: { userId: loser.id } })).toBe(0);
  });
});
