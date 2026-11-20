/**
 * GA · SIT-IMG (corrida 6, W1b; SIT-D §1.3 y §4.4, C-SIT7, C-SIT8, C-SIT11, C-SIT15) · fotos del sitio contra Postgres
 * real: las actions REALES (`uploadSiteImage`, `removeSiteImage`) y la ruta REAL `/<slug>/foto/<file>`.
 *
 * Red mockeada: solo el admin client de Supabase Storage (`tests/helpers/storage-fake.ts`); `next/cache` es el del
 * setup. `@/lib/audit` se envuelve (la función real) para poder hacer fallar UNA transacción en [GA-SIT-IMG5]. Se corre
 * con los dos roles.
 *
 * Recorte del 21-nov («Precisa» sin portada ni galería): las actions aceptan solo la lateral de Base «Partida». Los
 * casos del diseño que eran de portada o galería se prueban con la lateral (IMG4: dos subidas a la vez → una fila;
 * IMG5: reemplazo) o afirman que la portada hoy se rechaza sin tocar Storage (IMG6).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { addStaff, createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { storageFake } from "@/tests/helpers/storage-fake";
import { jpeg, png } from "@/tests/helpers/image-bytes";
import { asUser } from "@/tests/helpers/actor";
import { revalidateTagSpy } from "@/tests/helpers/integration-setup";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { SITE_IMAGE_DIMS_COPY, siteImageStorageKeys } from "@/lib/site-image-logic";

vi.mock("@/lib/supabase/admin", async () => {
  const { storageFake: fake } = await import("@/tests/helpers/storage-fake");
  return { getSupabaseAdminClient: () => fake.client() };
});
const auditFail = { next: false };
vi.mock("@/lib/audit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/audit")>();
  return {
    ...actual,
    auditInTx: async (...args: Parameters<typeof actual.auditInTx>) => {
      if (auditFail.next) {
        auditFail.next = false;
        throw new Error("tx rota a propósito");
      }
      return actual.auditInTx(...args);
    },
  };
});

const RUN = process.env.INTEGRATION === "1";
const BUCKET = "practice-assets";
const enc = (x: string) => new TextEncoder().encode(x);
const cat = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((p) => Array.from(p)));

/** JPEG con un APP1 «Exif» que trae coordenadas GPS (lo que deja la cámara del celular). */
function jpegWithGps(w: number, h: number): Uint8Array {
  const payload = cat(enc("Exif\0\0"), enc("GPS-34.6037,-58.3816"));
  const app1 = cat(new Uint8Array([0xff, 0xe1, (payload.length + 2) >> 8, (payload.length + 2) & 0xff]), payload);
  const sof = new Uint8Array([0xff, 0xc0, 0, 11, 8, h >> 8, h & 0xff, w >> 8, w & 0xff, 1, 1, 0x11, 0]);
  return cat(new Uint8Array([0xff, 0xd8]), app1, sof, new Uint8Array([0xff, 0xd9]));
}

function form(o: { kind?: string; large?: Uint8Array; small?: Uint8Array; largeType?: string; smallType?: string }) {
  const f = new FormData();
  f.set("kind", o.kind ?? "BASE_SIDE");
  f.set("large", new File([(o.large ?? jpeg(1600, 1600)).slice()], "l.jpg", { type: o.largeType ?? "image/jpeg" }));
  f.set("small", new File([(o.small ?? jpeg(800, 800)).slice()], "s.jpg", { type: o.smallType ?? "image/jpeg" }));
  return f;
}

describe.skipIf(!RUN)("[GA-SIT-IMG] fotos del sitio del consultorio", () => {
  let db: PrismaClient;
  const tenants: EphemeralTenant[] = [];
  const s = uniqueSuffix();
  let T: EphemeralTenant;
  let OTHER: EphemeralTenant;
  let secretaria: { userId: string };
  const actions = () => import("@/lib/clinic-site-images");
  const route = () => import("@/app/(sede)/[slug]/foto/[file]/route");
  const get = async (slug: string, file: string, query = "") =>
    (await route()).GET(new Request(`http://localhost/${slug}/foto/${file}${query}`), { params: { slug, file } });
  const rows = (tenantId: string) => db.tenantSiteImage.findMany({ where: { tenantId }, orderBy: { createdAt: "asc" } });
  const objects = (tenantId: string) => storageFake.keys(BUCKET).filter((k) => k.startsWith(`${tenantId}/site/`)).sort();

  async function tenant(siteEnabled = true) {
    const t = await createEphemeralTenant(db, { saasPlan: "CONSULTORIO" });
    tenants.push(t);
    await db.tenant.update({ where: { id: t.tenantId }, data: { siteEnabled, siteEnabledAt: siteEnabled ? new Date() : null } });
    return t;
  }
  /** Fila + objetos directo (sin la action), para la ruta. */
  async function seedImage(t: EphemeralTenant, kind: "BASE_SIDE" | "GALLERY", id: string) {
    const keys = siteImageStorageKeys(t.tenantId, id);
    const [w, h, tw, th] = kind === "BASE_SIDE" ? [1600, 1600, 800, 800] : [1200, 900, 600, 450];
    await db.tenantSiteImage.create({
      data: { id, tenantId: t.tenantId, kind, position: 0, ...keys, width: w, height: h, thumbWidth: tw, thumbHeight: th, sizeBytes: 100, createdByUserId: t.userId },
    });
    storageFake.put(BUCKET, keys.storageKey, jpeg(w, h), "image/jpeg");
    storageFake.put(BUCKET, keys.thumbKey, jpeg(tw, th), "image/jpeg");
  }

  beforeAll(async () => {
    if (!RUN) return;
    db = ownerClient();
    storageFake.reset();
    T = await tenant();
    OTHER = await tenant();
    secretaria = await addStaff(db, T, "ASSISTANT", { grantSettings: true });
  });

  afterAll(async () => {
    if (!RUN) return;
    const ids = tenants.map((t) => t.tenantId);
    await db.tenantSiteImage.deleteMany({ where: { tenantId: { in: ids } } });
    await db.tenantSiteGrant.deleteMany({ where: { tenantId: { in: ids } } });
    for (const t of tenants) await t.cleanup();
    await db.$disconnect();
    storageFake.reset();
  });

  afterEach(() => {
    storageFake.calls = [];
    storageFake.failOps.clear();
    auditFail.next = false;
    __rateLimitInternals.reset();
  });

  it("[GA-SIT-IMG1] PNG declarado JPEG → «El archivo no es lo que dice ser.» y nada en Storage", async () => {
    asUser(T.userId);
    const r = await (await actions()).uploadSiteImage(form({ large: png(1600, 1600) }));
    expect(r).toEqual({ ok: false, error: "El archivo no es lo que dice ser." });
    expect(storageFake.calls.filter((c) => c.op === "upload")).toEqual([]);
    expect(await rows(T.tenantId)).toEqual([]);
  });

  it("[GA-SIT-IMG2] lateral de 1000 × 1000 → rechazada (chica para el lugar)", async () => {
    asUser(T.userId);
    const r = await (await actions()).uploadSiteImage(form({ large: jpeg(1000, 1000), small: jpeg(500, 500) }));
    expect(r).toEqual({ ok: false, error: SITE_IMAGE_DIMS_COPY.too_small });
    expect(storageFake.calls.filter((c) => c.op === "upload")).toEqual([]);
  });

  it("[GA-SIT-IMG3] el EXIF con GPS no llega al objeto guardado; la fila y el audit quedan", async () => {
    asUser(T.userId);
    const r = await (await actions()).uploadSiteImage(form({ large: jpegWithGps(1600, 1600), small: jpegWithGps(800, 800) }));
    expect(r.ok).toBe(true);
    const [row] = await rows(T.tenantId);
    expect(row).toMatchObject({ kind: "BASE_SIDE", width: 1600, height: 1600, thumbWidth: 800, thumbHeight: 800, createdByUserId: T.userId });
    for (const key of [row.storageKey, row.thumbKey]) {
      const stored = Buffer.from(storageFake.get(BUCKET, key)!.bytes);
      expect(stored.includes(Buffer.from("GPS"))).toBe(false);
      expect(stored.includes(Buffer.from("Exif"))).toBe(false);
    }
    expect(await db.auditEvent.count({ where: { tenantId: T.tenantId, action: "tenant.site.image.upload", entityId: row.id } })).toBe(1);
    expect(revalidateTagSpy).toHaveBeenCalledWith("global:sites");
  });

  it("[GA-SIT-IMG4] dos subidas de la lateral a la vez → una sola fila y solo sus dos objetos", async () => {
    asUser(T.userId);
    const a = await actions();
    const [r1, r2] = await Promise.all([a.uploadSiteImage(form({})), a.uploadSiteImage(form({}))]);
    expect([r1.ok, r2.ok]).toEqual([true, true]);
    const list = await rows(T.tenantId);
    expect(list).toHaveLength(1);
    expect(objects(T.tenantId)).toEqual([list[0].storageKey, list[0].thumbKey].sort());
  });

  it("[GA-SIT-IMG5] reemplazar borra la vieja DESPUÉS del commit; si la transacción falla, borra la nueva", async () => {
    asUser(T.userId);
    const a = await actions();
    const [before] = await rows(T.tenantId);
    // Storage no puede borrar: igual la fila nueva quedó (el borrado de la vieja corre después del commit).
    storageFake.failOps.add("remove");
    const ok = await a.uploadSiteImage(form({}));
    expect(ok.ok).toBe(true);
    const [now] = await rows(T.tenantId);
    expect(now.id).not.toBe(before.id);
    expect(objects(T.tenantId)).toEqual(expect.arrayContaining([before.storageKey, now.storageKey]));
    storageFake.failOps.clear();
    // Con Storage sano, el reemplazo siguiente deja solo lo nuevo.
    const ok2 = await a.uploadSiteImage(form({}));
    expect(ok2.ok).toBe(true);
    const [last] = await rows(T.tenantId);
    // (el huérfano de la vuelta anterior queda privado y logueado; las claves de `before` siguen ahí)
    expect(objects(T.tenantId)).not.toContain(now.storageKey);
    expect(objects(T.tenantId)).toEqual(expect.arrayContaining([last.storageKey, last.thumbKey]));
    // La tx falla → la fila sigue siendo la de antes y los objetos nuevos se borran.
    const keysBefore = objects(T.tenantId);
    auditFail.next = true;
    const bad = await a.uploadSiteImage(form({}));
    expect(bad.ok).toBe(false);
    expect((await rows(T.tenantId)).map((x) => x.id)).toEqual([last.id]);
    expect(objects(T.tenantId)).toEqual(keysBefore);
  });

  it("[GA-SIT-IMG6] portada (hoy sin estilo que la pinte) → rechazada sin tocar Storage; lateral en Base → entra", async () => {
    asUser(OTHER.userId); // OTHER no tiene otorgamiento: nivel Base
    const a = await actions();
    const cover = await a.uploadSiteImage(form({ kind: "COVER", large: jpeg(1600, 1200), small: jpeg(800, 600) }));
    expect(cover.ok).toBe(false);
    expect(storageFake.calls.filter((c) => c.op === "upload")).toEqual([]);
    const side = await a.uploadSiteImage(form({}));
    expect(side.ok).toBe(true);
    expect((await rows(OTHER.tenantId)).map((x) => x.kind)).toEqual(["BASE_SIDE"]);
  });

  it("[GA-SIT-IMG6b] Secretaria con «Configuración» → prohibido y nada escrito (C-SIT11)", async () => {
    asUser(secretaria.userId);
    const a = await actions();
    const r = await a.uploadSiteImage(form({}));
    expect(r.ok).toBe(false);
    const [row] = await rows(T.tenantId);
    expect((await a.removeSiteImage({ imageId: row.id })).ok).toBe(false);
    expect(await rows(T.tenantId)).toHaveLength(1);
    expect(storageFake.calls).toEqual([]);
  });

  it("[GA-SIT-IMG7] ruta: sede apagada 404 · query 308 · galería en Base 404 · lateral con «Centrada» 404 · un día sin immutable", async () => {
    const R = await tenant();
    const OFFT = await tenant(false);
    const side = `side${s}`.replace(/[^a-z0-9]/g, "").padEnd(24, "0").slice(0, 24);
    const gal = `gal${s}`.replace(/[^a-z0-9]/g, "").padEnd(24, "1").slice(0, 24);
    const offSide = `off${s}`.replace(/[^a-z0-9]/g, "").padEnd(24, "2").slice(0, 24);
    await seedImage(R, "BASE_SIDE", side);
    await seedImage(R, "GALLERY", gal);
    await seedImage(OFFT, "BASE_SIDE", offSide);

    const ok = await get(R.slug, `${side}-l.jpg`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("image/jpeg");
    expect(ok.headers.get("cache-control")).toBe("public, max-age=86400, s-maxage=86400");
    expect(ok.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await get(R.slug, `${side}-s.jpg`)).status).toBe(200);

    const q = await get(R.slug, `${side}-l.jpg`, "?v=123");
    expect(q.status).toBe(308);
    expect(q.headers.get("location")).toBe(`http://localhost/${R.slug}/foto/${side}-l.jpg`);

    expect((await get(R.slug, `${gal}-l.jpg`)).status).toBe(404); // galería con el consultorio en Base
    expect((await get(OFFT.slug, `${offSide}-l.jpg`)).status).toBe(404); // sede apagada
    expect((await get(R.slug, `${side}.png`)).status).toBe(404);
    expect((await get(R.slug.toUpperCase(), `${side}-l.jpg`)).status).toBe(404);

    await db.tenantSite.create({ data: { tenantId: R.tenantId, baseLayout: "CENTERED" } });
    expect((await get(R.slug, `${side}-l.jpg`)).status).toBe(404); // «Centrada» no pinta la lateral
  });

  it("[GA-SIT-IMG8] `imageId` de otro consultorio → «no existe» y la fila sigue", async () => {
    const [mine] = await rows(OTHER.tenantId);
    asUser(T.userId);
    const r = await (await actions()).removeSiteImage({ imageId: mine.id });
    expect(r).toEqual({ ok: false, error: "La foto no existe o ya la quitaste." });
    expect(await rows(OTHER.tenantId)).toHaveLength(1);
    // Su dueño sí la quita: fila fuera, objetos fuera, audit.
    asUser(OTHER.userId);
    expect((await (await actions()).removeSiteImage({ imageId: mine.id })).ok).toBe(true);
    expect(await rows(OTHER.tenantId)).toEqual([]);
    expect(objects(OTHER.tenantId)).toEqual([]);
    expect(await db.auditEvent.count({ where: { tenantId: OTHER.tenantId, action: "tenant.site.image.remove" } })).toBe(1);
  });
});
