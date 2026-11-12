/**
 * PP-PWA (§33 §5.1 «PWA por consultorio», D-PP-16) · manifest e íconos del consultorio contra la base real.
 *
 * Corre los route handlers REALES (`app/(portal)/portal/c/[slug]/manifest.webmanifest/route.ts` e
 * `icons/[name]/route.tsx`) con `loadClinicPwaBrand` por el canal service. Red mockeada: solo el admin client de
 * Supabase Storage (`tests/helpers/storage-fake.ts`). Por qué cada caso:
 *   - activo → manifest con su nombre y paleta; suspendido / inexistente / reservado → 404 (no se ofrece instalar el
 *     portal de un consultorio que no atiende, y la ruta no confirma qué slugs existen más allá de lo público);
 *   - «activo» es la MISMA regla que el logo del portal (`portalClinicLogoUrl`, D-PP-15): si divergen, el ícono de la
 *     app y el `<img>` del header mostrarían marcas distintas;
 *   - íconos: solo con `?v=` vigente se dibuja (cache de un año); otra query → 308 sin bajar el logo (el amplificador
 *     de CF3 ZF2 M3); logo caído → iniciales sin cache (nunca un ícono roto).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { deflateSync } from "node:zlib";
import type { PrismaClient } from "@prisma/client";
import { createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { storageFake } from "@/tests/helpers/storage-fake";
import { buildClinicPortalManifest, clinicPwaIconVersion } from "@/lib/portal-pwa";
import { portalClinicLogoUrl } from "@/lib/portal-identity-internal";
import { __rateLimitInternals } from "@/lib/rate-limit";

vi.mock("@/lib/supabase/admin", async () => {
  const { storageFake: fake } = await import("@/tests/helpers/storage-fake");
  return { getSupabaseAdminClient: () => fake.client() };
});

const RUN = process.env.INTEGRATION === "1";
const BUCKET = "practice-assets";
const PNG_SIG = "89504e470d0a1a0a";

/** PNG REAL (decodificable por resvg/satori) de 2×2 RGBA: `image-bytes.png()` trae solo la cabecera. */
function realPng(): Uint8Array {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0);
  ihdr.writeUInt32BE(2, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const row = Buffer.from([0, 255, 0, 0, 255, 0, 0, 255, 255]);
  const raw = Buffer.concat([row, row]);
  return new Uint8Array(
    Buffer.concat([Buffer.from(PNG_SIG, "hex"), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]),
  );
}

describe.skipIf(!RUN)("[PP-PWA] manifest e íconos del consultorio", () => {
  let db: PrismaClient;
  const tenants: EphemeralTenant[] = [];
  let PLAIN: EphemeralTenant;
  let LOGO: EphemeralTenant;
  let BROKEN: EphemeralTenant;
  const logoAt = new Date("2026-11-01T12:00:00.000Z");
  const manifestRoute = () => import("@/app/(portal)/portal/c/[slug]/manifest.webmanifest/route");
  const iconRoute = () => import("@/app/(portal)/portal/c/[slug]/icons/[name]/route");
  const getManifest = async (slug: string) =>
    (await manifestRoute()).GET(new Request(`http://localhost/portal/c/${slug}/manifest.webmanifest`), { params: { slug } });
  const getIcon = async (slug: string, name: string, query = "") =>
    (await iconRoute()).GET(new Request(`http://localhost/portal/c/${slug}/icons/${name}${query}`), {
      params: { slug, name },
    });
  const brandRow = async (t: EphemeralTenant) =>
    db.tenant.findUniqueOrThrow({
      where: { id: t.tenantId },
      select: {
        slug: true,
        logoStorageKey: true,
        logoUpdatedAt: true,
        status: true,
        subscriptionStatus: true,
        trialEndsAt: true,
        subscriptionStatusChangedAt: true,
      },
    });
  const suspend = (t: EphemeralTenant) =>
    db.tenant.update({ where: { id: t.tenantId }, data: { status: "SUSPENDED", statusChangedAt: new Date() } });
  const reactivate = (t: EphemeralTenant) =>
    db.tenant.update({ where: { id: t.tenantId }, data: { status: "ACTIVE", statusChangedAt: null } });

  beforeAll(async () => {
    if (!RUN) return;
    db = ownerClient();
    storageFake.reset();
    __rateLimitInternals.reset();
    PLAIN = await createEphemeralTenant(db);
    LOGO = await createEphemeralTenant(db);
    BROKEN = await createEphemeralTenant(db);
    tenants.push(PLAIN, LOGO, BROKEN);
    await db.tenant.update({ where: { id: PLAIN.tenantId }, data: { name: "Centro Kinésico Movare", palette: "mint" } });
    const key = `${LOGO.tenantId}/logo/${uniqueSuffix()}.png`;
    await db.tenant.update({ where: { id: LOGO.tenantId }, data: { logoStorageKey: key, logoUpdatedAt: logoAt } });
    storageFake.put(BUCKET, key, realPng(), "image/png");
    // Clave que no está en Storage: el logo «se cayó».
    await db.tenant.update({
      where: { id: BROKEN.tenantId },
      data: { logoStorageKey: `${BROKEN.tenantId}/logo/missing.png`, logoUpdatedAt: logoAt },
    });
  });

  afterAll(async () => {
    for (const t of tenants) await t.cleanup();
    await db?.$disconnect();
    storageFake.reset();
  });

  afterEach(() => {
    storageFake.calls = [];
  });

  it("[PP-PWA-I1] consultorio activo → manifest con su nombre, paleta, id/scope propios y cache pública con s-maxage", async () => {
    const res = await getManifest(PLAIN.slug);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/manifest+json; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("public, max-age=3600, s-maxage=3600");
    const m = await res.json();
    expect(m).toEqual(buildClinicPortalManifest({ slug: PLAIN.slug, name: "Centro Kinésico Movare", palette: "mint", logoVersion: null }));
    expect(m.id).toBe(`/portal/c/${PLAIN.slug}/`);
    expect(m.scope).toBe(`/portal/c/${PLAIN.slug}`);
    expect(m.theme_color).toBe("#166E48");
    expect(JSON.stringify(m)).not.toContain(PLAIN.tenantId);
  });

  it("[PP-PWA-I2] suspendido → 404 (manifest e íconos), y la regla coincide con el logo del portal (D-PP-15)", async () => {
    await suspend(PLAIN);
    try {
      const m = await getManifest(PLAIN.slug);
      expect(m.status).toBe(404);
      expect(m.headers.get("cache-control")).toBe("public, max-age=60, s-maxage=60");
      expect((await getIcon(PLAIN.slug, "icon-192.png", "?v=x")).status).toBe(404);
      await suspend(LOGO);
      expect((await getManifest(LOGO.slug)).status).toBe(404);
      expect(portalClinicLogoUrl(await brandRow(LOGO))).toBeNull();
    } finally {
      await reactivate(PLAIN);
      await reactivate(LOGO);
    }
    expect((await getManifest(LOGO.slug)).status).toBe(200);
    expect(portalClinicLogoUrl(await brandRow(LOGO))).not.toBeNull();
  });

  it("[PP-PWA-I3] inexistente, reservado o con forma inválida → 404", async () => {
    for (const slug of [`no-existe-${uniqueSuffix()}`, "portal", "api", "Mayus", "a/b", ""]) {
      expect((await getManifest(slug)).status, slug).toBe(404);
      expect((await getIcon(slug, "icon-192.png", "?v=1")).status, slug).toBe(404);
    }
  });

  it("[PP-PWA-I4] ícono con nombre desconocido → 404", async () => {
    expect((await getIcon(PLAIN.slug, "icon-64.png", "?v=1")).status).toBe(404);
  });

  it("[PP-PWA-I5] sin ?v, con uno viejo o con query extra → 308 a la versión vigente, sin tocar Storage", async () => {
    const row = await db.tenant.findUniqueOrThrow({ where: { id: LOGO.tenantId }, select: { name: true } });
    const vigente = clinicPwaIconVersion({ name: row.name, palette: "sky", logoVersion: String(logoAt.getTime()) });
    for (const q of ["", "?v=viejo", `?v=${vigente}&x=1`]) {
      const res = await getIcon(LOGO.slug, "icon-512.png", q);
      expect(res.status, q).toBe(308);
      expect(new URL(res.headers.get("location")!).search).toBe(`?v=${vigente}`);
      expect(res.headers.get("cache-control")).toBe("public, max-age=300, s-maxage=300");
    }
    expect(storageFake.calls).toEqual([]);
  });

  it.each(["icon-192.png", "icon-512.png", "maskable-512.png"])(
    "[PP-PWA-I6] iniciales + paleta (sin logo): %s → PNG, cache de un año, sin Storage",
    async (name) => {
      const m = await (await getManifest(PLAIN.slug)).json();
      const src: string = m.icons.find((i: { src: string }) => i.src.includes(`/icons/${name}`)).src;
      const res = await getIcon(PLAIN.slug, name, src.slice(src.indexOf("?")));
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/png");
      expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, s-maxage=31536000, immutable");
      const body = Buffer.from(await res.arrayBuffer());
      expect(body.subarray(0, 8).toString("hex")).toBe(PNG_SIG);
      const size = name === "icon-192.png" ? 192 : 512;
      expect(body.readUInt32BE(16)).toBe(size);
      expect(body.readUInt32BE(20)).toBe(size);
      expect(storageFake.calls).toEqual([]);
    },
  );

  it("[PP-PWA-I7] con logo: baja el logo de Storage y lo dibuja (PNG 512, cache de un año)", async () => {
    const m = await (await getManifest(LOGO.slug)).json();
    const src: string = m.icons[1].src;
    const res = await getIcon(LOGO.slug, "icon-512.png", src.slice(src.indexOf("?")));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, s-maxage=31536000, immutable");
    const body = Buffer.from(await res.arrayBuffer());
    expect(body.subarray(0, 8).toString("hex")).toBe(PNG_SIG);
    expect(body.readUInt32BE(16)).toBe(512);
    expect(storageFake.calls.some((c) => c.bucket === BUCKET)).toBe(true);
  });

  it("[PP-PWA-I8] logo caído en Storage → iniciales con no-store (se reintenta; nunca un ícono roto)", async () => {
    const m = await (await getManifest(BROKEN.slug)).json();
    const src: string = m.icons[0].src;
    const res = await getIcon(BROKEN.slug, "icon-192.png", src.slice(src.indexOf("?")));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = Buffer.from(await res.arrayBuffer());
    expect(body.subarray(0, 8).toString("hex")).toBe(PNG_SIG);
  });
});
