/**
 * PP (§33, UI-TRN-BR; decisión 4 de Martin, D-PP-15/21): la marca del CONSULTORIO en las superficies del paciente
 * (turnero, portal y mails), en un solo lugar.
 *
 * Por qué existe: hasta PP cada superficie armaba su marca por su lado (el turnero un monograma, la sede «Hecho con» +
 * el sello de la app, los mails `composeClinic`) y el crédito de la plataforma salía con el logo de la app al lado del
 * del consultorio. Decisión 4: en el contexto de un consultorio va SOLO su logo (o sus iniciales) y su nombre; la
 * plataforma aparece únicamente como crédito en texto chico al pie del turnero, de la sede y de los mails, nunca como
 * logo junto al del consultorio.
 *
 * Reglas:
 *   - Puro y sin I/O, sin `server-only`: lo carga el first load del turnero (techo 135 kB) y los mails. Solo importa la
 *     marca y las paletas (dos módulos de constantes).
 *   - Sin PHI: recibe solo datos públicos del consultorio (nombre, paleta, URL del logo). Nunca datos del paciente.
 *   - El logo es SIEMPRE la ruta pública propia `/<slug>/logo?v=<ms>` (`siteLogoUrl`, ADR-038): cualquier otra URL se
 *     descarta (un DTO público no puede colar una imagen de terceros, mismo criterio que `sitePhotoUrl`).
 */
import { BRAND_NAME } from "@/lib/brand";
import { DEFAULT_PALETTE, isAppPalette, type AppPalette } from "@/lib/brand-palettes";

/** Primera parte del crédito; la marca de la plataforma va en texto (link a `/`), nunca como logo. */
export const PLATFORM_CREDIT_LEAD = "Turnos online con";

/**
 * Crédito de la plataforma al pie del turnero, de la sede y de los mails. Mismo texto que `CLINIC_MAIL_CREDIT`
 * (`lib/email/templates.ts`, K-MAIL): la paridad la fija `[PP-UI-TRN-BR4]` (no se importa: ese módulo arrastra todos los
 * templates y el turnero no puede cargarlo).
 */
export const PLATFORM_CREDIT = `${PLATFORM_CREDIT_LEAD} ${BRAND_NAME}`;

/** Hasta dos iniciales del nombre (letras o números), para el monograma cuando no hay logo. */
export function clinicInitials(name: string): string {
  return name
    .split(/\s+/)
    .map((w) => w.replace(/[^\p{L}\p{N}]/gu, ""))
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
}

/**
 * Forma de un slug público: la MISMA que `isSiteSlugShape` (`lib/clinic-site-logic.ts`; paridad en `[PP-UI-TRN-BR4]`).
 * Copiada y no importada: ese módulo trae el armado entero de la sede y este lo carga el first load del turnero.
 */
const SLUG = "[a-z0-9][a-z0-9-]{0,79}";
const SLUG_RE = new RegExp(`^${SLUG}$`);

/** `/<slug>/logo` con `?v=<ms>` opcional: la única forma de logo que se acepta (ruta propia, mismo origen). */
const LOGO_PATH = new RegExp(`^/${SLUG}/logo(\\?v=\\d{1,15})?$`);

/** ¿Es la URL de la ruta pública del logo? (relativa; la absoluta de los mails la arma `absoluteClinicLogoUrl`). */
export function isClinicLogoPath(url: string | null | undefined): url is string {
  return typeof url === "string" && LOGO_PATH.test(url);
}

/**
 * Logo de un consultorio cuando la superficie solo conoce el slug (p. ej. el resultado del turnero: el estado público
 * del turno no trae el logo). Sin `v`: la ruta responde 308 a la versión vigente (5 min de cache) o 404 si no hay logo;
 * por eso quien lo pinta deja las iniciales debajo (`ClinicMark`). Slug con forma inválida → null.
 */
export function clinicLogoPath(slug: string | null | undefined): string | null {
  if (typeof slug !== "string" || !SLUG_RE.test(slug)) return null;
  return `/${slug}/logo`;
}

export type ClinicBrand = {
  name: string;
  /** Monograma (fallback del logo y fondo mientras carga). */
  initials: string;
  /** Ruta pública del logo o null (sin logo, o una URL que no es la ruta propia). */
  logoUrl: string | null;
  /** Paleta válida (desconocida → la default), para `data-palette` y la paleta del mail. */
  palette: AppPalette;
};

/** La marca de un consultorio para pintarla. Solo campos públicos del consultorio (sin PHI). */
export function clinicBrand(src: { name: string; palette?: string | null; logoUrl?: string | null }): ClinicBrand {
  const name = src.name.trim();
  return {
    name,
    initials: clinicInitials(name),
    logoUrl: isClinicLogoPath(src.logoUrl) ? src.logoUrl : null,
    palette: isAppPalette(src.palette) ? src.palette : DEFAULT_PALETTE,
  };
}

/**
 * Logo absoluto para un mail (`<img>` en un cliente de correo no resuelve rutas relativas). Solo la ruta propia y solo
 * sobre un `appUrl` http(s): cualquier otra cosa → null (el mail sale con las iniciales).
 */
export function absoluteClinicLogoUrl(logoUrl: string | null | undefined, appUrl: string): string | null {
  if (!isClinicLogoPath(logoUrl)) return null;
  try {
    const base = new URL(appUrl);
    if (base.protocol !== "https:" && base.protocol !== "http:") return null;
    return new URL(logoUrl, base).href;
  } catch {
    return null;
  }
}
