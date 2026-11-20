import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import type { ClinicSite, ClinicSiteLookup } from "@/lib/clinic-site-types";

/**
 * GA SIT-OG (corrida 6, W2b; SIT-D §4.6, `wip-20/ga-c6-design.md` §8 W2) · la imagen para compartir `/<slug>`. Se corre
 * la ruta REAL (`opengraph-image.tsx`); se mockea la red (sede, lookup de fotos y Storage) y `next/og` para leer el
 * árbol que recibiría satori.
 */
const state = vi.hoisted(() => ({
  lookup: null as ClinicSiteLookup,
  refs: null as Record<string, { l: string; s: string; kind: string }> | null,
  dl: null as null | { ok: true; data: Uint8Array } | { ok: false; reason: string },
  downloads: [] as string[],
}));
vi.mock("@/lib/clinic-site-internal", () => ({ getClinicSite: async () => state.lookup }));
vi.mock("@/lib/clinic-site-images-internal", () => ({ getSitePhotoRefs: async () => state.refs }));
vi.mock("@/lib/storage-internal", () => ({
  storageDownload: async (_b: string, key: string) => {
    state.downloads.push(key);
    if (!state.dl) throw new Error("storage caído");
    return state.dl;
  },
}));
vi.mock("next/og", () => ({
  ImageResponse: class {
    constructor(public element: ReactElement) {}
  },
}));

import SedeOpengraphImage from "@/app/(sede)/[slug]/opengraph-image";
import { sedeOgBackdrop } from "@/components/sede/sede-og";

// JPEG mínimo que reconoce `readImageInfo` (SOI + SOF0 de 1600×1200).
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x04, 0xb0, 0x06, 0x40, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9]);
const ID = "abcdefghijklmnopqrstu";

function site(over: Partial<ClinicSite> = {}): ClinicSite {
  return {
    slug: "alameda-kine",
    name: "Alameda Kinesiología",
    palette: "mint",
    tagline: "Kinesiología en Rosario",
    description: null,
    logoUrl: null,
    contact: { phone: null, whatsapp: null },
    locations: [],
    openingSummary: null,
    coverages: [],
    bookingUrl: "/c/alameda-kine/booking",
    practitioners: [],
    online: { bookingOpen: true },
    tier: "sitio",
    baseLayout: "partida",
    template: "precisa",
    instagram: null,
    visitNote: null,
    logoBoxed: false,
    images: { baseSide: null, cover: null, gallery: [] },
    ...over,
  };
}
const withCover = () => site({ template: "calida", images: { baseSide: null, cover: { url: `/alameda-kine/foto/${ID}-l.jpg`, thumbUrl: `/alameda-kine/foto/${ID}-s.jpg`, width: 1600, height: 1200, focusX: 30, focusY: 70 }, gallery: [] } as never });

/** Todas las `<img src>` y los textos del árbol. */
function walk(el: unknown, out: { imgs: { src: string; style: Record<string, unknown> }[]; text: string[] } = { imgs: [], text: [] }) {
  if (el == null || typeof el === "boolean") return out;
  if (typeof el === "string" || typeof el === "number") return out.text.push(String(el)), out;
  if (Array.isArray(el)) return el.forEach((c) => walk(c, out)), out;
  const e = el as { type?: unknown; props?: { src?: string; style?: Record<string, unknown>; children?: unknown } };
  if (e.type === "img" && e.props?.src) out.imgs.push({ src: e.props.src, style: e.props.style ?? {} });
  walk(e.props?.children, out);
  return out;
}
const run = async (slug = "alameda-kine") => walk(((await SedeOpengraphImage({ params: { slug } })) as unknown as { element: ReactElement }).element);

beforeEach(() => {
  state.lookup = null;
  state.refs = null;
  state.dl = null;
  state.downloads = [];
});

describe("[GA-SIT-OG] imagen para compartir la sede", () => {
  it("[GA-SIT-OG1] con portada usa la foto (variante grande, con el foco); si Storage falla, el color y nunca un 500", async () => {
    state.lookup = withCover();
    state.refs = { [ID]: { l: "t1/site/x/l.jpg", s: "t1/site/x/s.jpg", kind: "COVER" } };
    state.dl = { ok: true, data: JPEG };
    const ok = await run();
    expect(state.downloads).toEqual(["t1/site/x/l.jpg"]);
    expect(ok.imgs).toHaveLength(1);
    expect(ok.imgs[0].src).toBe(`data:image/jpeg;base64,${Buffer.from(JPEG).toString("base64")}`);
    expect(ok.imgs[0].style.objectPosition).toBe("30% 70%");
    expect(ok.text).toContain("Alameda Kinesiología");

    // Storage caído (tira), objeto que falta (ok:false) o un lookup que ya no la lista: sale sobre el color.
    state.dl = null;
    expect((await run()).imgs).toHaveLength(0);
    state.dl = { ok: false, reason: "download" };
    expect((await run()).imgs).toHaveLength(0);
    state.dl = { ok: true, data: new Uint8Array([1, 2, 3]) };
    expect((await run()).imgs).toHaveLength(0);
    state.refs = {};
    state.downloads = [];
    expect((await run()).imgs).toHaveLength(0);
    expect(state.downloads).toEqual([]);
  });

  it("[GA-SIT-OG2] sede inexistente → la genérica, sin nombre; Base y «Precisa» sin foto ajena; el clásico conserva la foto de siempre", async () => {
    const generic = await run("no-existe");
    expect(generic.text.join(" ")).not.toContain("Alameda");
    expect(generic.text).toContain("Sacá turno online");
    expect(generic.imgs.every((i) => i.src.startsWith("data:image/jpeg"))).toBe(true);

    state.lookup = site();
    expect((await run()).imgs).toHaveLength(0);
    state.lookup = site({ tier: "base", template: null });
    expect((await run()).imgs).toHaveLength(0);
    expect(state.downloads).toEqual([]);

    expect(sedeOgBackdrop(site({ template: "clasica" }))).toEqual({ kind: "generic" });
    expect(sedeOgBackdrop(null)).toEqual({ kind: "generic" });
    expect(sedeOgBackdrop(site())).toEqual({ kind: "color" });
    expect(sedeOgBackdrop(withCover())).toEqual({ kind: "cover", imageId: ID, focusX: 30, focusY: 70 });
  });
});
