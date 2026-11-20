/**
 * GA · SIT-IMG (corrida 6, W1b; SIT-D §4.4, C-SIT7, C-SIT8): fotos públicas del sitio del consultorio,
 * `GET /<slug>/foto/<id>-<l|s>.jpg`. Hermana de `logo/route.ts`, con las mismas defensas.
 *
 * Por qué una ruta y no una URL firmada ni un bucket público: el bucket `practice-assets` es PRIVADO; una URL firmada
 * vence (no sirve en una página ISR ni en el cache de Google, ADR-036) y un bucket público sacaría del server la regla
 * «solo con la sede publicada y solo lo que el nivel de hoy muestra».
 *
 * Reglas:
 *   • Slug con forma inválida o archivo que no sea `<id>-<l|s>.jpg` → 404 sin tocar la base ni el cache.
 *   • Solo con la sede PUBLICADA (`getClinicSite`: el mismo gate C-SIT13 que la página). Alias o mayúsculas → 404 (la
 *     página ya usa el slug vigente).
 *   • La clave NO está en el DTO público: sale de `getSitePhotoRefs` (lookup cacheado por slug, mismos tags), que lista
 *     solo lo que el nivel, la variante y el estilo de hoy pintan. Una foto de un Sitio que cayó a Base, o la lateral
 *     con «Centrada», da 404 aunque el objeto exista.
 *   • Cualquier query → 308 a la URL pelada SIN bajar el objeto (cada `?x=<random>` sería otra clave de CDN que baja de
 *     Storage cada vez: el amplificador que cerró CF3 ZF2 en el logo). La canónica no lleva query: cada subida estrena id.
 *   • Bytes revalidados al servir (`readImageInfo`: JPEG real y dentro del tope del tipo), `nosniff`.
 *   • `public, max-age=86400, s-maxage=86400`, SIN `immutable`: quitar o reemplazar una foto tiene que surtir efecto en un
 *     día, no en un año (mismo criterio que la foto pública del profesional, ADR-038). 404 con 60 s (también en el CDN);
 *     Storage caído u objeto que no es lo que dice, `no-store` (se reintenta).
 *   • Rate limit por IP SOLO en el camino que baja bytes (`PUBLIC_PHOTO_BYTES_RATE_LIMIT`, clave `site-photo:ip:`).
 *   • Con sesión de Supabase el middleware pisa el Cache-Control con `private, no-store` (AUDIT §5.3): correcto.
 */
import { getClinicSite } from "@/lib/clinic-site-internal";
import { getSitePhotoRefs } from "@/lib/clinic-site-images-internal";
import { isSiteSlugShape } from "@/lib/clinic-site-logic";
import { SITE_IMAGE_BUCKET, SITE_IMAGE_FILE_MAX_BYTES, SITE_IMAGE_SPECS, parseSitePhotoFile } from "@/lib/site-image-logic";
import { PUBLIC_PHOTO_BYTES_RATE_LIMIT } from "@/lib/user-photo-logic";
import { readImageInfo } from "@/lib/file-sniff";
import { storageDownload } from "@/lib/storage-internal";
import { rateLimit } from "@/lib/rate-limit";
import { clientIp } from "@/lib/client-ip";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

// `s-maxage` = la vida en el CDN de Vercel: sin él, el edge no guarda la respuesta de la función.
const ONE_DAY = "public, max-age=86400, s-maxage=86400";
const SHORT = "public, max-age=300, s-maxage=300";

function notFound(cache = "public, max-age=60, s-maxage=60"): Response {
  return new Response(null, { status: 404, headers: { "cache-control": cache } });
}

export async function GET(req: Request, ctx: { params: { slug: string; file: string } }): Promise<Response> {
  const slug = ctx.params?.slug;
  const file = ctx.params?.file;
  if (typeof slug !== "string" || !isSiteSlugShape(slug) || typeof file !== "string") return notFound();
  const parsed = parseSitePhotoFile(file);
  if (!parsed) return notFound();

  const site = await getClinicSite(slug);
  if (!site || "redirectTo" in site) return notFound();
  const refs = await getSitePhotoRefs(slug);
  // `Object.hasOwn`: el lookup vuelve del cache como objeto plano (un id con forma no choca con `Object.prototype`,
  // pero no cuesta nada).
  const ref = refs && Object.hasOwn(refs, parsed.imageId) ? refs[parsed.imageId] : null;
  if (!ref) return notFound();

  const url = new URL(req.url);
  if (url.search !== "") {
    url.search = "";
    return new Response(null, { status: 308, headers: { location: url.toString(), "cache-control": SHORT } });
  }

  const rl = await rateLimit(`site-photo:ip:${clientIp(req.headers)}`, PUBLIC_PHOTO_BYTES_RATE_LIMIT);
  if (!rl.ok) {
    return new Response(null, {
      status: 429,
      headers: { "retry-after": String(Math.max(1, Math.ceil(rl.retryAfterMs / 1000))), "cache-control": "no-store" },
    });
  }
  const dl = await storageDownload(SITE_IMAGE_BUCKET, parsed.variant === "l" ? ref.l : ref.s, SITE_IMAGE_FILE_MAX_BYTES);
  if (!dl.ok) {
    // Storage caído o el objeto no está: no se cachea. Nunca la clave en el log.
    logger.warn("site.photo.unavailable", { reason: dl.reason });
    return notFound("no-store");
  }
  const info = readImageInfo(dl.data);
  const max = SITE_IMAGE_SPECS[ref.kind].large;
  if (!info || info.mime !== "image/jpeg" || info.width > max.w || info.height > max.h) {
    logger.warn("site.photo.unavailable", { reason: "type" });
    return notFound("no-store");
  }
  return new Response(new Uint8Array(dl.data), {
    status: 200,
    headers: {
      "content-type": "image/jpeg",
      "content-length": String(dl.data.byteLength),
      "cache-control": ONE_DAY,
      "x-content-type-options": "nosniff",
      "content-disposition": "inline",
    },
  });
}
