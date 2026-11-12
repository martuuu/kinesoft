import { ImageResponse } from "next/og";
import {
  PORTAL_PWA_ICONS,
  clinicPwaIconVersion,
  isPortalPwaIconName,
  portalPwaColors,
} from "@/lib/portal-pwa";
import { loadClinicPwaBrand } from "@/lib/portal-pwa-internal";
import { tenantInitials } from "@/lib/person-initials";
import { PUBLIC_PHOTO_BYTES_RATE_LIMIT, isCanonicalPhotoQuery } from "@/lib/user-photo-logic";
import { PRACTICE_ASSET_LIMITS, readImageInfo } from "@/lib/file-sniff";
import { storageDownload } from "@/lib/storage-internal";
import { rateLimit } from "@/lib/rate-limit";
import { clientIp } from "@/lib/client-ip";
import { logger } from "@/lib/logger";

/**
 * PP-PWA (§33 §5.1): íconos PNG de la PWA de un consultorio, `GET /portal/c/<slug>/icons/<name>?v=<versión>`, con
 * `next/og` (sin PNG a mano, igual que `app/icons/[name]` del staff). Nombres: `icon-192.png`, `icon-512.png`
 * (`purpose: any`) y `maskable-512.png`.
 *
 * - **Dibujo:** con logo, el logo «contain» sobre baldosa blanca (los logos se diseñan sobre blanco); sin logo, las
 *   iniciales del consultorio (`tenantInitials`, las del selector) en blanco sobre el `--sky-700` de su paleta. El
 *   maskable va a sangre y con el dibujo dentro del 80 % central (zona segura: el SO recorta círculo, squircle, etc.).
 * - **Solo consultorios ACTIVOS** (`loadClinicPwaBrand`, misma regla que el logo del portal): si no, 404. Sin PHI:
 *   logo, nombre y paleta son la marca pública del consultorio.
 * - **Cache por versión:** `v` = hash de logo + paleta + iniciales + dibujo (`clinicPwaIconVersion`). Exactamente
 *   `?v=<vigente>` → se dibuja con un año de cache en navegador y CDN (`s-maxage`: sin él el edge no guarda la
 *   respuesta de una función). Cualquier otra query → 308 a la vigente (5 min) SIN bajar el logo: el mismo cierre
 *   que CF3 ZF2 M3 en `/<slug>/logo` (cada `?v=<random>` sería otra clave de CDN que baja el objeto de Storage).
 * - **Rate limit** por IP solo en el camino que baja bytes de Storage (mismo cupo que el logo de la sede, clave propia).
 * - Logo caído en Storage o que no es imagen → las iniciales con `no-store` (se reintenta; nunca un ícono roto).
 *   Nunca la clave del objeto en el log.
 * - Fuera del matcher de `middleware.ts`: sin sesión ni mantenimiento (la instalación no puede recibir un 503).
 */
export const dynamic = "force-dynamic";

const IMMUTABLE = "public, max-age=31536000, s-maxage=31536000, immutable";
const SHORT = "public, max-age=300, s-maxage=300";
const NOT_FOUND_CACHE = "public, max-age=60, s-maxage=60";

function notFound(): Response {
  return new Response(null, { status: 404, headers: { "cache-control": NOT_FOUND_CACHE } });
}

type Logo = { dataUri: string; width: number; height: number };

/** Baja el logo y lo valida por magic bytes (como `/<slug>/logo`). null = usar las iniciales. */
async function loadLogo(key: string): Promise<Logo | null> {
  const dl = await storageDownload("practice-assets", key, PRACTICE_ASSET_LIMITS.logo.maxBytes);
  if (!dl.ok) {
    logger.warn("portal.pwa.icon.logo_unavailable", { reason: dl.reason });
    return null;
  }
  const info = readImageInfo(dl.data);
  const { maxPx } = PRACTICE_ASSET_LIMITS.logo;
  if (!info || info.width > maxPx || info.height > maxPx) {
    logger.warn("portal.pwa.icon.logo_unavailable", { reason: "type" });
    return null;
  }
  return {
    dataUri: `data:${info.mime};base64,${Buffer.from(dl.data).toString("base64")}`,
    width: info.width,
    height: info.height,
  };
}

/** Lado del dibujo dentro de la baldosa: 62 % en el maskable (holgado dentro del 80 % seguro), 76 % en el `any`. */
function markBox(size: number, maskable: boolean): number {
  return Math.round(size * (maskable ? 0.62 : 0.76));
}

function LogoMark({ logo, box }: { logo: Logo; box: number }) {
  const scale = Math.min(box / logo.width, box / logo.height);
  const w = Math.max(1, Math.round(logo.width * scale));
  const h = Math.max(1, Math.round(logo.height * scale));
  // eslint-disable-next-line @next/next/no-img-element -- satori (next/og) solo entiende <img>.
  return <img src={logo.dataUri} width={w} height={h} alt="" />;
}

function InitialsMark({ text, box }: { text: string; box: number }) {
  // Dos letras ocupan ~1,2 em de ancho: con 0,5 del lado entran holgadas en la caja.
  const fontSize = Math.round(box * (text.length > 1 ? 0.5 : 0.62));
  return (
    <div style={{ display: "flex", color: "#FFFFFF", fontSize, letterSpacing: -fontSize * 0.02, lineHeight: 1 }}>
      {text}
    </div>
  );
}

export async function GET(req: Request, ctx: { params: { slug: string; name: string } }): Promise<Response> {
  const name = ctx.params?.name;
  if (typeof name !== "string" || !isPortalPwaIconName(name)) return notFound();
  const brand = await loadClinicPwaBrand(ctx.params?.slug);
  if (!brand) return notFound();

  const v = clinicPwaIconVersion(brand);
  const url = new URL(req.url);
  if (!isCanonicalPhotoQuery(url.searchParams, v)) {
    url.search = "";
    url.searchParams.set("v", v);
    return new Response(null, { status: 308, headers: { location: url.toString(), "cache-control": SHORT } });
  }

  let logo: Logo | null = null;
  let cache = IMMUTABLE;
  if (brand.logoKey) {
    const rl = await rateLimit(`portal-pwa-icon:ip:${clientIp(req.headers)}`, PUBLIC_PHOTO_BYTES_RATE_LIMIT);
    if (!rl.ok) {
      return new Response(null, {
        status: 429,
        headers: { "retry-after": String(Math.max(1, Math.ceil(rl.retryAfterMs / 1000))), "cache-control": "no-store" },
      });
    }
    logo = await loadLogo(brand.logoKey);
    if (!logo) cache = "no-store";
  }

  const { size, maskable } = PORTAL_PWA_ICONS[name];
  const box = markBox(size, maskable);
  const background = logo ? "#FFFFFF" : portalPwaColors(brand.palette).theme;
  const mark = logo ? <LogoMark logo={logo} box={box} /> : <InitialsMark text={tenantInitials(brand.name)} box={box} />;

  const tile = (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background,
        // `any`: la misma baldosa redondeada del staff (radio 14/48); el maskable a sangre (la forma la pone el SO).
        borderRadius: maskable ? 0 : size * (14 / 48),
      }}
    >
      {mark}
    </div>
  );

  const img = new ImageResponse(tile, { width: size, height: size });
  const headers = new Headers(img.headers);
  headers.set("cache-control", cache);
  headers.set("x-content-type-options", "nosniff");
  return new Response(img.body, { status: 200, headers });
}
