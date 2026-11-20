/**
 * GA · SIT-IMG (corrida 6, W1b; SIT-D §4.4, C-SIT8) · la ruta pública de fotos `GET /<slug>/foto/<id>-<l|s>.jpg` en
 * unidad: el route handler REAL con sus dependencias de red y base mockeadas (la sede, el lookup de claves, Storage y el
 * rate limit). La cadena completa contra Postgres va en `tests/integration/ga-sit-images.test.ts` ([GA-SIT-IMG7]).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { jpeg, png } from "@/tests/helpers/image-bytes";

const m = vi.hoisted(() => ({
  getClinicSite: vi.fn(),
  getSitePhotoRefs: vi.fn(),
  storageDownload: vi.fn(),
  rateLimit: vi.fn(),
}));
vi.mock("@/lib/clinic-site-internal", () => ({ getClinicSite: m.getClinicSite }));
vi.mock("@/lib/clinic-site-images-internal", () => ({ getSitePhotoRefs: m.getSitePhotoRefs }));
vi.mock("@/lib/storage-internal", () => ({ storageDownload: m.storageDownload }));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: m.rateLimit }));

import { GET } from "@/app/(sede)/[slug]/foto/[file]/route";

const ID = "abcdefghij0123456789abcd";
const SITE = { slug: "alameda", tier: "base" };
const REFS = { [ID]: { kind: "BASE_SIDE", l: `t1/site/${ID}/l.jpg`, s: `t1/site/${ID}/s.jpg` } };
const get = (slug: string, file: string, query = "") =>
  GET(new Request(`https://consultorio.online/${slug}/foto/${file}${query}`), { params: { slug, file } });

beforeEach(() => {
  vi.clearAllMocks();
  m.getClinicSite.mockResolvedValue(SITE);
  m.getSitePhotoRefs.mockResolvedValue(REFS);
  m.storageDownload.mockResolvedValue({ ok: true, data: jpeg(1600, 1600) });
  m.rateLimit.mockResolvedValue({ ok: true });
});

describe("[GA-SIT-IMG7u] ruta pública de fotos del sitio", () => {
  it("[GA-SIT-IMG7u-1] slug o archivo con forma inválida → 404 sin tocar la sede ni Storage", async () => {
    for (const [slug, file] of [
      ["../etc", `${ID}-l.jpg`],
      ["alameda", `${ID}-x.jpg`],
      ["alameda", `${ID}-l.png`],
      ["alameda", "corto-l.jpg"],
      ["alameda", `${ID.toUpperCase()}-l.jpg`],
    ]) {
      const r = await get(slug, file);
      expect(r.status).toBe(404);
      expect(r.headers.get("cache-control")).toBe("public, max-age=60, s-maxage=60");
    }
    expect(m.getClinicSite).not.toHaveBeenCalled();
    expect(m.storageDownload).not.toHaveBeenCalled();
  });

  it("[GA-SIT-IMG7u-2] sede no publicada o alias → 404 sin pedir el lookup", async () => {
    m.getClinicSite.mockResolvedValueOnce(null);
    expect((await get("alameda", `${ID}-l.jpg`)).status).toBe(404);
    m.getClinicSite.mockResolvedValueOnce({ redirectTo: "otra" });
    expect((await get("alameda", `${ID}-l.jpg`)).status).toBe(404);
    expect(m.getSitePhotoRefs).not.toHaveBeenCalled();
    expect(m.storageDownload).not.toHaveBeenCalled();
  });

  it("[GA-SIT-IMG7u-3] foto que el nivel de hoy no pinta (fuera del lookup) → 404 sin bajar bytes", async () => {
    m.getSitePhotoRefs.mockResolvedValueOnce({});
    expect((await get("alameda", `${ID}-l.jpg`)).status).toBe(404);
    m.getSitePhotoRefs.mockResolvedValueOnce(null);
    expect((await get("alameda", `${ID}-l.jpg`)).status).toBe(404);
    expect(m.storageDownload).not.toHaveBeenCalled();
  });

  it("[GA-SIT-IMG7u-4] cualquier query → 308 a la URL pelada, sin rate limit ni Storage", async () => {
    const r = await get("alameda", `${ID}-l.jpg`, "?v=1&x=2");
    expect(r.status).toBe(308);
    expect(r.headers.get("location")).toBe(`https://consultorio.online/alameda/foto/${ID}-l.jpg`);
    expect(m.rateLimit).not.toHaveBeenCalled();
    expect(m.storageDownload).not.toHaveBeenCalled();
  });

  it("[GA-SIT-IMG7u-5] OK → JPEG con cache de un día SIN immutable; la variante elige la clave", async () => {
    const r = await get("alameda", `${ID}-s.jpg`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/jpeg");
    expect(r.headers.get("cache-control")).toBe("public, max-age=86400, s-maxage=86400");
    expect(r.headers.get("cache-control")).not.toContain("immutable");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(m.storageDownload).toHaveBeenCalledWith("practice-assets", `t1/site/${ID}/s.jpg`, 1024 * 1024);
    expect(m.rateLimit.mock.calls[0][0]).toMatch(/^site-photo:ip:/);
  });

  it("[GA-SIT-IMG7u-6] Storage caído, objeto que no es JPEG o más grande que el tipo → 404 no-store", async () => {
    m.storageDownload.mockResolvedValueOnce({ ok: false, reason: "not_found" });
    m.storageDownload.mockResolvedValueOnce({ ok: true, data: png(1600, 1600) });
    m.storageDownload.mockResolvedValueOnce({ ok: true, data: jpeg(2400, 2400) });
    for (let i = 0; i < 3; i++) {
      const r = await get("alameda", `${ID}-l.jpg`);
      expect(r.status).toBe(404);
      expect(r.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("[GA-SIT-IMG7u-7] rate limit agotado → 429 no-store, sin Storage", async () => {
    m.rateLimit.mockResolvedValueOnce({ ok: false, retryAfterMs: 2500 });
    const r = await get("alameda", `${ID}-l.jpg`);
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBe("3");
    expect(m.storageDownload).not.toHaveBeenCalled();
  });
});
