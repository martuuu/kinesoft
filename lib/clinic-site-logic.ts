/**
 * CF3 (SD-K, §30 D-CF3-9/D-CF3-10): lógica PURA de la sede digital `/<slug>`. Sin Prisma, sin `next/*`, sin reloj
 * propio: la usan el builder del snapshot (`lib/clinic-site-internal.ts`), la página (W4) y los tests.
 *
 *   • `assembleClinicSite`: arma el DTO cerrado (`ClinicSite`) con lo que ya leyó el builder. Copia campo por campo
 *     (nunca spread): lo que entra puede traer más columnas que las públicas y no deben salir.
 *   • `lookupClinicSite`: sede / redirect (alias o mayúsculas) / null sobre el snapshot cacheado.
 *   • `clinicSiteJsonLd`: `MedicalClinic` de schema.org (escape con `jsonLdScript` del directorio).
 *   • SD-U: `weeklyHoursOf` (franjas vigentes por profesional), `siteWeekTable` / `siteWhoByDay` (lo que pinta la
 *     página en «Horarios» y «Quién atiende cada día») y `hoursLabel` («8 a 14 h»).
 *
 * GA SIT-K (corrida 6, §4.1–4.3, C-SIT1/3/13/14/15/16): niveles. `assembleClinicSite` recibe el nivel ya calculado
 * (`lib/site-tier.ts`), la configuración de `TenantSite` y las fotos, y RECORTA antes de cachear (C-SIT3): en Base no
 * viajan profesionales, coberturas, descripción, galería, portada, Instagram ni «Antes de venir»; en el clásico
 * (`template` NULL) el DTO es el de antes del deploy y los interruptores no rigen (C-SIT14); en un estilo nuevo rigen
 * los interruptores y solo viaja lo que ese estilo pinta. Sin nivel en la entrada (código anterior a W1b) = Sitio
 * clásico: todo lo publicado hoy tiene su otorgamiento LEGACY (D-GA-5). `sitePublishable` es el gate de C-SIT13.
 *
 * Quién es reservable NO se decide acá: llega resuelto por `getPublicClinic` (la regla del turnero, como el
 * directorio, DIR-D14). Si el turnero cambia, la sede lo sigue sin drift.
 */
import { particularQuoteCents } from "@/lib/copago";
import { bookingHref } from "@/lib/public-booking-links";
import { normalizeCity } from "@/lib/directory-logic";
import type { PublicClinic } from "@/lib/public-booking-types";
import type { OpeningRange } from "@/lib/opening-hours-summary";
import { PUBLIC_PRO_PHOTO_PATH } from "@/lib/user-photo-logic";
import { personInitials } from "@/lib/person-initials";
import { RESERVED_SLUGS } from "@/lib/onboarding-logic";
import { tenantAccessFor, isTenantBlocked, type TenantAccessInput } from "@/lib/tenant-access";
import type { SiteTier } from "@/lib/site-tier";
import {
  SITE_GALLERY_MAX,
  clampFocus,
  logoNeedsBox,
  sitePhotoPath,
  templateUsesPhotos,
  visibleSiteImageKinds,
  isSiteImageIdShape,
} from "@/lib/site-image-logic";
import {
  SITE_PALETTES,
  SITE_SERVICE_EXCERPT_MAX,
  SITE_TEMPLATES,
  SITE_TEMPLATES_AVAILABLE,
  SITE_TEMPLATE_DEFAULT,
  TENANT_SITE_DEFAULTS,
  type AvailableSiteTemplate,
  type ClinicSiteImage,
  type ClinicSiteRich,
  type SiteBaseLayoutView,
  type SiteTemplateView,
  type TenantSiteSettings,
  type ClinicSite,
  type ClinicSiteLocation,
  type ClinicSiteLookup,
  type ClinicSitePractitioner,
  type ClinicSiteSnapshot,
  type ClinicSiteWeeklyRange,
  type CompactClinicSite,
  type SitePalette,
} from "@/lib/clinic-site-types";

/**
 * Tag propio de la sede (además de `global:directory`, que ya invalida todo lo que cambia quién es reservable vía
 * `tenantEntitlementTags`). Lo revalidan, después del commit, los escritores que cambian la sede pero no el
 * directorio: «Sitio web» (switch, frase, descripción, contacto), logo, precios y `showPublicPrice`, sedes, OS.
 * Vive en `lib/cache-tags.ts` (puro, como el resto de los tags); se re-exporta acá para los callers de la sede.
 */
export { CLINIC_SITES_TAG } from "@/lib/cache-tags";

/**
 * Forma de un slug de sede. Más laxa que `SLUG_RE` del onboarding (3..40) a propósito: un alias viejo o un slug
 * creado antes de esa regla tienen que poder redirigir. Lo que no matchea ni llega al cache (una URL basura no
 * cuesta nada).
 */
const SITE_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;

export function isSiteSlugShape(slug: string): boolean {
  return SITE_SLUG_RE.test(slug);
}

function cleanText(s: string | null | undefined): string | null {
  const t = s?.trim();
  return t ? t : null;
}

/** `/<slug>/logo?v=<ms>`: el `v` rompe el cache del navegador/CDN cuando se sube otro logo. */
export function siteLogoUrl(slug: string, logoStorageKey: string | null, logoUpdatedAt: Date | null): string | null {
  if (!logoStorageKey || !logoUpdatedAt) return null;
  return `/${encodeURIComponent(slug)}/logo?v=${logoUpdatedAt.getTime()}`;
}

/**
 * CF3b PH-S: la foto del profesional en la sede. Solo pasa una URL de la ruta pública de ESE profesional
 * (`/api/public/pro-photo/<id>?v=<ms>`, la que arma `publicProPhotoUrl`); cualquier otra cosa → null (iniciales). El DTO
 * es público e indexable: una URL de terceros que se colara por un lector futuro no se publica.
 */
export function sitePhotoUrl(practitionerId: string, photoUrl: string | null | undefined): string | null {
  if (typeof photoUrl !== "string") return null;
  const prefix = `${PUBLIC_PRO_PHOTO_PATH}/${practitionerId}?v=`;
  return photoUrl.startsWith(prefix) && /^\d{1,16}$/.test(photoUrl.slice(prefix.length)) ? photoUrl : null;
}

/** Link de búsqueda de Google Maps (formato documentado `?api=1&query=`): sin embed ni API key ni cookies de terceros. */
export function locationMapsUrl(l: { address: string | null; city: string | null; province: string | null }): string | null {
  if (!l.address && !l.city) return null;
  const q = [l.address, l.city, l.province, "Argentina"].filter(Boolean).join(", ");
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
}

// ──────────────────────────────────────────────────────────────────────
// Armado
// ──────────────────────────────────────────────────────────────────────

export type ClinicSiteTenantInput = {
  slug: string;
  name: string;
  /** `Tenant.palette` (SD-U). Ausente o desconocida = `sky`. */
  palette?: string | null;
  siteTagline: string | null;
  publicDescription: string | null;
  phone: string | null;
  whatsapp: string | null;
  logoStorageKey: string | null;
  logoUpdatedAt: Date | null;
};

export type ClinicSiteLocationInput = {
  name: string;
  address: string | null;
  addressLine2: string | null;
  city: string | null;
  province: string | null;
  /** GA SIT-K (M42): indicaciones para llegar. Ausente = null. */
  arrivalNote?: string | null;
};

/** GA SIT-K: una fila de `TenantSiteImage` (sin las claves de Storage: no viajan, C-SIT7). */
export type ClinicSiteImageInput = {
  id: string;
  kind: string;
  position: number;
  width: number;
  height: number;
  focusX: number;
  focusY: number;
  caption: string | null;
};

/** Obra social activa del consultorio, con el nombre del catálogo ya resuelto si está vinculada. */
export type ClinicSiteInsurerInput = { id: string; name: string; isParticular: boolean };

/** Lo que usa la sede de `getPublicClinic` (null = turnero cerrado: la sede existe, sin profesionales). */
export type ClinicSiteClinicInput = {
  openingSummary?: PublicClinic["openingSummary"];
  /** CF3b PH-S: + `photoUrl` (ya resuelta por `getPublicClinic` con opt-in Y foto; ausente = null). */
  practitioners: Pick<
    PublicClinic["practitioners"][number],
    "id" | "name" | "specialty" | "licenseNumber" | "acceptedInsurerIds" | "photoUrl"
  >[];
  services: Pick<
    PublicClinic["services"][number],
    "id" | "name" | "durationMin" | "priceCents" | "practitionerId" | "practitionerIds" | "durationByPractitioner"
  >[];
};

export type ClinicSiteInput = {
  tenant: ClinicSiteTenantInput;
  clinic: ClinicSiteClinicInput | null;
  /** Sedes activas, la principal primero (orden de `getPublicClinic`). */
  locations: ClinicSiteLocationInput[];
  /** Obras sociales activas (puede incluir Particular: se descarta). */
  insurers: ClinicSiteInsurerInput[];
  /** practitionerId → `Practitioner.showPublicPrice`. Ausente = true (el DEFAULT de M22). */
  showPublicPrice: Record<string, boolean>;
  /** `${practitionerId}:${serviceId}` → `PractitionerService.priceCents` (solo los no null). */
  practitionerPrices: Record<string, number>;
  /** Copago de la fila Particular (`getParticularCopagoCents`): null = el consultorio no tiene fila. */
  particularCopagoCents: number | null;
  /**
   * SD-U: practitionerId → franjas que el turnero le ofrece (`publicOpeningRanges` de UN profesional: con la red de
   * seguridad del motor si no configuró ninguna). Ausente = sin horario («Quién atiende» no lo muestra).
   */
  practitionerHours?: Record<string, OpeningRange[]>;
  /** SD-U: hoy en Argentina (`toARDateKey(now)` del builder) para las vigencias. Ausente = no se filtra por vigencia. */
  today?: string | null;
  // ── GA SIT-K (corrida 6) ──
  /** Nivel efectivo (`siteTierFor`). Ausente = "SITIO" (todo lo publicado antes de los niveles tiene LEGACY). */
  tier?: SiteTier;
  /** Fila de `TenantSite`. Ausente o null = sin fila = `TENANT_SITE_DEFAULTS` (la tabla es perezosa). */
  site?: TenantSiteSettings | null;
  /** Fotos del sitio (todas las del consultorio: el recorte por nivel y estilo lo hace el armado). */
  images?: ClinicSiteImageInput[];
  /** practitionerId → `Practitioner.bio`. */
  practitionerBios?: Record<string, string | null>;
  /** serviceId → `Service.description` (completa: el extracto lo hace el armado). */
  serviceDescriptions?: Record<string, string | null>;
};

// ──────────────────────────────────────────────────────────────────────
// Horarios (SD-U)
// ──────────────────────────────────────────────────────────────────────

const MINUTES_PER_DAY = 24 * 60;
/** Lunes primero: así lo lee un paciente argentino (como `summarizeOpeningHours`). */
export const SITE_WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
const DAY_LONG: Record<number, string> = {
  0: "Domingo", 1: "Lunes", 2: "Martes", 3: "Miércoles", 4: "Jueves", 5: "Viernes", 6: "Sábado",
};
const DAY_SHORT: Record<number, string> = { 0: "Dom", 1: "Lun", 2: "Mar", 3: "Mié", 4: "Jue", 5: "Vie", 6: "Sáb" };
const weekIndex = (dow: number) => SITE_WEEK_ORDER.indexOf(dow as (typeof SITE_WEEK_ORDER)[number]);

export function sitePalette(raw: string | null | undefined): SitePalette {
  return (SITE_PALETTES as readonly string[]).includes(raw ?? "") ? (raw as SitePalette) : "sky";
}

/** Une las franjas que se pisan o se tocan (8-12 y 11-14 → 8-14), ordenadas por inicio. */
function mergeRanges(ranges: ReadonlyArray<{ startMin: number; endMin: number }>): { startMin: number; endMin: number }[] {
  const sorted = [...ranges].sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
  const out: { startMin: number; endMin: number }[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.startMin <= last.endMin) last.endMin = Math.max(last.endMin, r.endMin);
    else out.push({ ...r });
  }
  return out;
}

/**
 * Franjas de un profesional vigentes `today`, unidas por día, lunes primero. Mismas reglas que
 * `summarizeOpeningHours` (rango 0..1440, invertidas fuera, vigencia `YYYY-MM-DD` contra el día AR): la sede y el
 * resumen del turnero no pueden contradecirse. Es un resumen: feriados y vacaciones se ven al sacar turno.
 */
export function weeklyHoursOf(ranges: ReadonlyArray<OpeningRange>, today: string | null | undefined): ClinicSiteWeeklyRange[] {
  const byDow = new Map<number, { startMin: number; endMin: number }[]>();
  for (const r of ranges) {
    if (!Number.isInteger(r.dow) || r.dow < 0 || r.dow > 6) continue;
    const startMin = Math.max(0, Math.trunc(r.startMin));
    const endMin = Math.min(MINUTES_PER_DAY, Math.trunc(r.endMin));
    if (!(startMin < endMin)) continue;
    if (today && r.validFrom && r.validFrom > today) continue;
    if (today && r.validUntil && r.validUntil < today) continue;
    byDow.set(r.dow, [...(byDow.get(r.dow) ?? []), { startMin, endMin }]);
  }
  const out: ClinicSiteWeeklyRange[] = [];
  for (const dow of SITE_WEEK_ORDER) for (const m of mergeRanges(byDow.get(dow) ?? [])) out.push({ dow, ...m });
  return out;
}

/** «8», «8:30». */
function hourText(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m === 0 ? String(h) : `${h}:${String(m).padStart(2, "0")}`;
}

/** «8 a 14 h» · «8 a 12 y 15 a 20 h» · «Cerrado» sin franjas. */
export function hoursLabel(ranges: ReadonlyArray<{ startMin: number; endMin: number }>): string {
  if (ranges.length === 0) return "Cerrado";
  return `${ranges.map((r) => `${hourText(r.startMin)} a ${hourText(r.endMin)}`).join(" y ")} h`;
}

export type SiteWeekRow = { dow: number; day: string; ranges: { startMin: number; endMin: number }[]; label: string };

/**
 * «Horarios» del consultorio: los 7 días (lunes a domingo) con la unión de las franjas de sus profesionales
 * reservables. null = no hay ninguna franja (turnero cerrado o sin horario vigente): la página no muestra la tabla
 * (mejor nada que un horario falso, como el turnero).
 */
export function siteWeekTable(site: Pick<ClinicSite, "practitioners">): SiteWeekRow[] | null {
  const all = site.practitioners.flatMap((p) => p.hours);
  if (all.length === 0) return null;
  return SITE_WEEK_ORDER.map((dow) => {
    const ranges = mergeRanges(all.filter((r) => r.dow === dow));
    return { dow, day: DAY_LONG[dow], ranges, label: hoursLabel(ranges) };
  });
}

export type SiteDaySlot = { practitionerId: string; name: string; initials: string; label: string };
export type SiteDay = { dow: number; day: string; short: string; slots: SiteDaySlot[] };

/**
 * Iniciales para el avatar (canal no cromático del profesional, AGENTS §5): «Lic. Ana María Pérez» → «AP». CF3 (ZF4b):
 * la regla vive en `lib/person-initials.ts` (la comparten el `Avatar`, la foto y el directorio); se re-exporta acá para
 * la sede (`components/sede/sede-page.tsx`) y sus tests.
 */
export { personInitials };

/**
 * «Quién atiende cada día» (de la dirección B del prototipo): solo los días con alguien, lunes primero; en cada día
 * los profesionales por hora de inicio (después por nombre, estable). Vacío = no se muestra la sección.
 */
export function siteWhoByDay(site: Pick<ClinicSite, "practitioners">): SiteDay[] {
  const days: SiteDay[] = [];
  for (const dow of SITE_WEEK_ORDER) {
    const slots = site.practitioners
      .map((p) => ({ p, ranges: p.hours.filter((r) => r.dow === dow) }))
      .filter((x) => x.ranges.length > 0)
      .sort((a, b) => a.ranges[0].startMin - b.ranges[0].startMin || collator(a.p.name, b.p.name))
      .map(({ p, ranges }) => ({ practitionerId: p.id, name: p.name, initials: personInitials(p.name), label: hoursLabel(ranges) }));
    if (slots.length > 0) days.push({ dow, day: DAY_LONG[dow], short: DAY_SHORT[dow], slots });
  }
  return days;
}

/** Días sin nadie, para la nota de «Quién atiende» («Domingo cerrado.»). */
export function siteClosedDays(days: ReadonlyArray<SiteDay>): string[] {
  const open = new Set(days.map((d) => d.dow));
  return SITE_WEEK_ORDER.filter((d) => !open.has(d)).map((d) => DAY_LONG[d]);
}

const collator = (a: string, b: string) => a.localeCompare(b, "es", { sensitivity: "base" });

function coveragesOf(input: ClinicSiteInput): string[] {
  const real = input.insurers.filter((i) => !i.isParticular);
  const pros = input.clinic?.practitioners ?? [];
  // Con turnero: las que acepta al menos un profesional reservable (la misma lista que filtra el turnero; sin fila
  // `PractitionerPayer` = aceptada). Sin turnero no hay a quién preguntarle: las activas del consultorio.
  const accepted = pros.length > 0 ? new Set(pros.flatMap((p) => p.acceptedInsurerIds ?? [])) : null;
  const byKey = new Map<string, string>();
  for (const i of real) {
    if (accepted && !accepted.has(i.id)) continue;
    const name = cleanText(i.name);
    if (!name) continue;
    const key = normalizeCity(name); // sin tildes ni mayúsculas: «OSDE» y «Osde» son una
    if (!byKey.has(key)) byKey.set(key, name);
  }
  return [...byKey.values()].sort(collator);
}

function servicesOf(input: ClinicSiteInput, practitionerId: string, hidePrices: boolean): ClinicSitePractitioner["services"] {
  // GA SIT-K (D-SIT-6): en un estilo nuevo, «Mostrar los valores» (`showPrices`) manda por encima del de cada uno.
  const showPrice = !hidePrices && (input.showPublicPrice[practitionerId] ?? true);
  return (input.clinic?.services ?? [])
    .filter((s) => (s.practitionerIds ? s.practitionerIds.includes(practitionerId) : s.practitionerId === practitionerId))
    .map((s) => {
      // D-CF3-3: con el flag apagado el server NO manda el precio (ni se calcula). D-CF3-1: lo que paga un particular
      // es el precio del profesional → Particular → servicio (`particularQuoteCents`, la misma rama de la escalera).
      const quote = showPrice
        ? particularQuoteCents({
            practitionerPriceCents: input.practitionerPrices[`${practitionerId}:${s.id}`] ?? null,
            particularCopagoCents: input.particularCopagoCents,
            servicePriceCents: s.priceCents,
          })
        : 0;
      return {
        id: s.id,
        name: s.name,
        durationMin: s.durationByPractitioner?.[practitionerId] ?? s.durationMin,
        priceCents: quote > 0 ? quote : null,
        description: null,
      };
    });
}

// ──────────────────────────────────────────────────────────────────────
// GA SIT-K: nivel, variante y estilo
// ──────────────────────────────────────────────────────────────────────

/** `TenantSite.baseLayout` → vista. Un valor fuera del CHECK cae al default (D-SIT-3, «Partida»). */
export function siteBaseLayoutView(raw: string | null | undefined): SiteBaseLayoutView {
  return raw === "CENTERED" ? "centrada" : "partida";
}

/**
 * `TenantSite.template` → vista del Sitio. NULL = «clasica» (D-SIT-2). Un estilo del CHECK que todavía no se construyó
 * (recorte del 21-nov: solo «Precisa») o un valor desconocido se pintan con el default: nunca con un estilo que no existe.
 */
export function siteTemplateView(raw: string | null | undefined): SiteTemplateView {
  if (raw === null || raw === undefined) return "clasica";
  const t = (SITE_TEMPLATES_AVAILABLE as readonly string[]).includes(raw) ? raw : SITE_TEMPLATE_DEFAULT;
  return t.toLowerCase() as SiteTemplateView;
}

/** C-SIT16: el estilo con el que nace un Sitio nuevo (nunca NULL): el pedido, si está disponible, o el default. */
export function templateForNewSite(requested: string | null | undefined): AvailableSiteTemplate {
  return (SITE_TEMPLATES_AVAILABLE as readonly string[]).includes(requested ?? "")
    ? (requested as AvailableSiteTemplate)
    : SITE_TEMPLATE_DEFAULT;
}

export function isSiteTemplate(v: unknown): v is (typeof SITE_TEMPLATES)[number] {
  return typeof v === "string" && (SITE_TEMPLATES as readonly string[]).includes(v);
}

/** Usuario de Instagram del consultorio (espejo de `TenantSite_instagram_check`). */
const INSTAGRAM_RE = /^[a-z0-9_]([a-z0-9._]{0,28}[a-z0-9_])?$/;

export function siteInstagramUrl(user: string): string {
  return `https://www.instagram.com/${encodeURIComponent(user)}/`;
}

/** Segmenta en grafemas (un emoji con ZWJ o con tono es UNO): el extracto no parte un emoji. */
function graphemes(s: string): string[] {
  const Seg = (Intl as unknown as { Segmenter?: new (l: string, o: { granularity: "grapheme" }) => { segment(s: string): Iterable<{ segment: string }> } }).Segmenter;
  return Seg ? Array.from(new Seg("es", { granularity: "grapheme" }).segment(s), (x) => x.segment) : Array.from(s);
}

/**
 * D-SIT-9: extracto de `Service.description` de hasta `max` grafemas («…» incluido), en una línea, cortado en palabra.
 * null si no hay texto. Una palabra más larga que el tope se corta a mano (no queda vacío).
 */
export function serviceExcerpt(raw: string | null | undefined, max: number = SITE_SERVICE_EXCERPT_MAX): string | null {
  const text = (raw ?? "").replace(/\s+/g, " ").trim();
  if (!text) return null;
  const g = graphemes(text);
  if (g.length <= max) return text;
  const head = g.slice(0, max - 1); // un lugar para «…»
  const lastSpace = head.lastIndexOf(" ");
  const cut = lastSpace > 0 ? lastSpace : head.length; // sin espacios: corte duro (nunca vacío)
  return `${head.slice(0, cut).join("").replace(/[\s.,;:]+$/, "")}…`;
}

/**
 * C-SIT13: ¿la sede se publica? `siteEnabled` ∧ slug con forma y no reservado ∧ el consultorio NO suspendido ni dado
 * de baja, con el modo REAL (sin `effectiveMode`): el solo lectura por falta de pago NO despublica (§2c, D-SIT-15),
 * y suspender o dar de baja cierra la sede con cualquier `TENANT_ACCESS_ENFORCEMENT`.
 */
export function sitePublishable(
  t: { siteEnabled: boolean; slug: string } & TenantAccessInput,
  now: Date
): boolean {
  return t.siteEnabled && isSiteSlugShape(t.slug) && !RESERVED_SLUGS.has(t.slug) && !isTenantBlocked(tenantAccessFor(t, now).mode);
}

function siteImageDto(slug: string, img: ClinicSiteImageInput, caption: boolean): ClinicSiteImage {
  return {
    url: sitePhotoPath(slug, img.id, "l"),
    thumbUrl: sitePhotoPath(slug, img.id, "s"),
    width: img.width,
    height: img.height,
    focusX: clampFocus(img.focusX),
    focusY: clampFocus(img.focusY),
    caption: caption ? cleanText(img.caption)?.slice(0, 80) ?? null : null,
  };
}

const NO_IMAGES: ClinicSite["images"] = { baseSide: null, cover: null, gallery: [] };

export function assembleClinicSite(input: ClinicSiteInput): ClinicSite {
  const { tenant, clinic } = input;
  const tier: SiteTier = input.tier ?? "SITIO";
  const cfg: TenantSiteSettings = input.site ?? TENANT_SITE_DEFAULTS;
  const baseLayout = siteBaseLayoutView(cfg.baseLayout);
  const template: SiteTemplateView | null = tier === "SITIO" ? siteTemplateView(cfg.template) : null;
  // Estilo nuevo: rigen los interruptores. El clásico es el de antes del deploy, tal cual (C-SIT14).
  const fresh = template !== null && template !== "clasica";
  const on = (k: keyof TenantSiteSettings) => !fresh || cfg[k] === true;

  const allLocations: ClinicSiteLocation[] = input.locations.map((l) => {
    const address = [cleanText(l.address), cleanText(l.addressLine2)].filter(Boolean).join(", ") || null;
    const city = cleanText(l.city);
    const province = cleanText(l.province);
    return {
      name: l.name,
      address,
      city,
      province,
      mapsUrl: locationMapsUrl({ address, city, province }),
      arrivalNote: fresh ? cleanText(l.arrivalNote)?.slice(0, 200) ?? null : null,
    };
  });
  const reservable: ClinicSitePractitioner[] = (clinic?.practitioners ?? [])
    .map((p) => ({
      id: p.id,
      name: p.name,
      specialty: cleanText(p.specialty),
      license: cleanText(p.licenseNumber),
      bookingUrl: bookingHref(tenant.slug, p.id),
      services: servicesOf(input, p.id, fresh && !cfg.showPrices),
      hours: weeklyHoursOf(input.practitionerHours?.[p.id] ?? [], input.today),
      // CF3b PH-S: solo una URL de la ruta pública (lo que `getPublicClinic` decidió con opt-in Y foto); cualquier otra
      // cosa que llegara por acá (una URL de terceros, un `avatarUrl`) no sale.
      // C6-ZA-11 (C-SIT3, `[GA-C6-ZF-11]`): en un estilo nuevo solo viaja si el estilo pinta fotos; el clásico la pinta
      // como antes del deploy. Hotfix del 29-nov (Martin): «Precisa» también pinta la foto del profesional (tercio
      // superior de la tarjeta); `templateUsesPhotos` sigue gobernando solo la portada y la galería.
      photoUrl:
        !fresh || template === "precisa" || (template !== null && templateUsesPhotos(template))
          ? sitePhotoUrl(p.id, p.photoUrl)
          : null,
      bio: null as string | null,
    }))
    .filter((p) => p.services.length > 0);
  // Se calcula ANTES de cualquier recorte: Base y un Sitio sin la sección de profesionales igual ofrecen «Sacar turno».
  const bookingOpen = reservable.length > 0;
  const logoUrl = siteLogoUrl(tenant.slug, tenant.logoStorageKey, tenant.logoUpdatedAt);
  const logoBoxed = logoUrl !== null && logoNeedsBox(tenant.logoStorageKey);

  // Fotos: solo las que el nivel, la variante y el estilo de HOY pintan (la ruta de fotos usa la misma regla).
  const visible = visibleSiteImageKinds({
    tier,
    baseLayout: baseLayout === "centrada" ? "CENTERED" : "SPLIT",
    template: template ?? "clasica",
    showGallery: fresh && cfg.showGallery,
  });
  const imgs = (input.images ?? []).filter((i) => isSiteImageIdShape(i.id));
  const single = (kind: "BASE_SIDE" | "COVER") => {
    const row = visible.has(kind) ? imgs.find((i) => i.kind === kind) : undefined;
    return row ? siteImageDto(tenant.slug, row, false) : null;
  };
  const images: ClinicSite["images"] = {
    baseSide: single("BASE_SIDE"),
    cover: single("COVER"),
    gallery: visible.has("GALLERY")
      ? imgs
          .filter((i) => i.kind === "GALLERY")
          .sort((a, b) => a.position - b.position)
          .slice(0, SITE_GALLERY_MAX)
          .map((i) => siteImageDto(tenant.slug, i, true))
      : [],
  };

  const common = {
    slug: tenant.slug,
    name: tenant.name,
    palette: sitePalette(tenant.palette),
    tagline: cleanText(tenant.siteTagline),
    logoUrl,
    bookingUrl: bookingHref(tenant.slug),
    online: { bookingOpen },
    baseLayout,
    logoBoxed,
  };

  if (tier === "BASE") {
    // C-SIT3 + D-SIT-4: «Centrada» suma la dirección de la sede principal y el WhatsApp del consultorio; «Partida»,
    // ninguno (y su imagen lateral). Nada más del consultorio viaja.
    const centered = baseLayout === "centrada";
    return {
      ...common,
      tier: "base",
      template: null,
      description: null,
      contact: { phone: null, whatsapp: centered ? cleanText(tenant.whatsapp) : null },
      locations: centered && allLocations[0] ? [{ ...allLocations[0], arrivalNote: null }] : [],
      openingSummary: null,
      coverages: [],
      practitioners: [],
      instagram: null,
      visitNote: null,
      images: { ...NO_IMAGES, baseSide: images.baseSide },
    };
  }

  const bios = input.practitionerBios ?? {};
  const descriptions = input.serviceDescriptions ?? {};
  const practitioners = on("showPractitioners")
    ? reservable.map((p) => ({
        ...p,
        hours: on("showHours") ? p.hours : [],
        bio: fresh && cfg.showBios ? cleanText(bios[p.id])?.slice(0, 400) ?? null : null,
        services: on("showServices")
          ? p.services.map((svc) => ({
              ...svc,
              description: fresh && cfg.showServiceDescriptions ? serviceExcerpt(descriptions[svc.id]) : null,
            }))
          : [],
      }))
    : [];
  const instagram = fresh && cfg.instagram && INSTAGRAM_RE.test(cfg.instagram) ? cfg.instagram : null;

  return {
    ...common,
    tier: "sitio",
    template,
    description: cleanText(tenant.publicDescription),
    contact: { phone: cleanText(tenant.phone), whatsapp: cleanText(tenant.whatsapp) },
    locations: on("showLocations") ? allLocations : [],
    openingSummary: on("showHours") ? clinic?.openingSummary ?? null : null,
    coverages: on("showCoverages") ? coveragesOf(input) : [],
    practitioners,
    instagram,
    // D-SIT-25: «Antes de venir» solo lo pinta «Cálida».
    visitNote: template === "calida" && cfg.showVisitNote ? cleanText(cfg.visitNote)?.slice(0, 240) ?? null : null,
    images: template !== null && templateUsesPhotos(template) ? { ...images, baseSide: null } : NO_IMAGES,
  };
}

// ──────────────────────────────────────────────────────────────────────
// Forma compacta del cache (ver `CompactClinicSite`)
// ──────────────────────────────────────────────────────────────────────

export function compactClinicSite(site: ClinicSite): CompactClinicSite {
  const services: { id: string; name: string }[] = [];
  const index = new Map<string, number>();
  const practitioners = site.practitioners.map((p) => ({
    id: p.id,
    name: p.name,
    specialty: p.specialty,
    license: p.license,
    photoUrl: p.photoUrl,
    s: p.services.map((svc): [number, number, number | null] => {
      let i = index.get(svc.id);
      if (i === undefined) {
        i = services.push({ id: svc.id, name: svc.name }) - 1;
        index.set(svc.id, i);
      }
      return [i, svc.durationMin, svc.priceCents];
    }),
    h: p.hours.map((r): [number, number, number] => [r.dow, r.startMin, r.endMin]),
  }));
  return {
    slug: site.slug,
    name: site.name,
    palette: site.palette,
    tagline: site.tagline,
    description: site.description,
    logoUrl: site.logoUrl,
    contact: site.contact,
    locations: site.locations,
    openingSummary: site.openingSummary,
    coverages: site.coverages,
    online: site.online,
    services,
    practitioners,
    tier: site.tier,
    baseLayout: site.baseLayout,
    template: site.template,
    instagram: site.instagram,
    visitNote: site.visitNote,
    logoBoxed: site.logoBoxed,
    // GA SIT-K (C-SIT4): el índice lleva solo las fotos únicas; galería, presentaciones y extractos van al detalle.
    images: { baseSide: site.images.baseSide, cover: site.images.cover },
  };
}

/**
 * GA SIT-K (C-SIT4): el DETALLE de un Sitio para su propia entrada del cache. null en Base o sin nada que guardar (el
 * builder no pide ni cachea detalle para esos slugs).
 */
export function clinicSiteRichOf(site: ClinicSite): ClinicSiteRich | null {
  if (site.tier !== "sitio") return null;
  const bios: Record<string, string> = {};
  const descriptions: Record<string, string> = {};
  for (const p of site.practitioners) {
    if (p.bio) bios[p.id] = p.bio;
    for (const svc of p.services) if (svc.description) descriptions[svc.id] = svc.description;
  }
  const empty = Object.keys(bios).length === 0 && Object.keys(descriptions).length === 0 && site.images.gallery.length === 0;
  return empty ? null : { slug: site.slug, bios, descriptions, gallery: site.images.gallery };
}

/**
 * Suma el detalle a una sede expandida del índice. Solo si es el mismo slug y la sede está en nivel Sitio (C-SIT4: un
 * detalle viejo de un Sitio que hoy está en Base no se pinta). Copia con `Object.hasOwn` (el detalle vuelve de JSON).
 */
export function withClinicSiteRich(site: ClinicSite, rich: ClinicSiteRich | null | undefined): ClinicSite {
  if (!rich || rich.slug !== site.slug || site.tier !== "sitio") return site;
  const own = (r: Record<string, string>, k: string) => (Object.hasOwn(r, k) ? r[k] : null);
  return {
    ...site,
    practitioners: site.practitioners.map((p) => ({
      ...p,
      bio: own(rich.bios, p.id),
      services: p.services.map((svc) => ({ ...svc, description: own(rich.descriptions, svc.id) })),
    })),
    images: { ...site.images, gallery: rich.gallery.slice(0, SITE_GALLERY_MAX) },
  };
}

export function expandClinicSite(c: CompactClinicSite, rich?: ClinicSiteRich | null): ClinicSite {
  const site: ClinicSite = {
    slug: c.slug,
    name: c.name,
    palette: sitePalette(c.palette),
    tagline: c.tagline,
    description: c.description,
    logoUrl: c.logoUrl,
    contact: { phone: c.contact.phone, whatsapp: c.contact.whatsapp },
    locations: c.locations.map((l) => ({
      name: l.name,
      address: l.address,
      city: l.city,
      province: l.province,
      mapsUrl: l.mapsUrl,
      arrivalNote: l.arrivalNote ?? null,
    })),
    openingSummary: c.openingSummary,
    coverages: [...c.coverages],
    bookingUrl: bookingHref(c.slug),
    practitioners: c.practitioners.map((p) => ({
      id: p.id,
      name: p.name,
      specialty: p.specialty,
      license: p.license,
      bookingUrl: bookingHref(c.slug, p.id),
      services: p.s.map(([i, durationMin, priceCents]) => ({
        id: c.services[i].id,
        name: c.services[i].name,
        durationMin,
        priceCents,
        description: null,
      })),
      hours: (p.h ?? []).map(([dow, startMin, endMin]) => ({ dow, startMin, endMin })),
      // `?? null`: un snapshot v2 (sin el campo) no llega acá (la clave del cache subió a v3), pero no cuesta nada.
      photoUrl: p.photoUrl ?? null,
      bio: null,
    })),
    online: { bookingOpen: c.online.bookingOpen },
    // GA SIT-K: `??` por una entrada del cache armada antes de los niveles (la clave sube a v4 en SIT-SNAP): se lee como
    // el Sitio clásico de hoy, que es lo que era.
    tier: c.tier ?? "sitio",
    baseLayout: c.baseLayout ?? "partida",
    template: c.template === undefined ? (c.tier === "base" ? null : "clasica") : c.template,
    instagram: c.instagram ?? null,
    visitNote: c.visitNote ?? null,
    logoBoxed: c.logoBoxed ?? false,
    images: { baseSide: c.images?.baseSide ?? null, cover: c.images?.cover ?? null, gallery: [] },
  };
  return withClinicSiteRich(site, rich);
}

/** Slugs de las sedes publicadas (sitemap), en orden estable. */
export function siteSlugsOf(snapshot: ClinicSiteSnapshot): string[] {
  return snapshot.sites.map((s) => s.slug).sort();
}

// ──────────────────────────────────────────────────────────────────────
// Búsqueda en el snapshot
// ──────────────────────────────────────────────────────────────────────

/**
 * Sede por slug sobre el snapshot. Orden: slug vigente → alias viejo (308 a la vigente) → la misma búsqueda en
 * minúsculas (`/TMP` impreso en una tarjeta → `/tmp`). `aliases` se lee con `Object.hasOwn`: `constructor` matchea la
 * forma de slug y `aliases["constructor"]` devolvería la función de `Object.prototype` (el snapshot vuelve de JSON
 * como objeto plano).
 */
export function lookupClinicSite(snapshot: ClinicSiteSnapshot, slug: string): ClinicSiteLookup {
  const direct = findSite(snapshot, slug);
  if (direct) return direct;
  const lower = slug.toLowerCase();
  if (lower !== slug && isSiteSlugShape(lower)) {
    const r = findSite(snapshot, lower);
    if (r) return { redirectTo: "redirectTo" in r ? r.redirectTo : r.slug };
  }
  return null;
}

function findSite(snapshot: ClinicSiteSnapshot, slug: string): ClinicSiteLookup {
  if (!isSiteSlugShape(slug)) return null;
  const site = snapshot.sites.find((s) => s.slug === slug);
  if (site) return expandClinicSite(site);
  if (Object.hasOwn(snapshot.aliases, slug)) {
    const target = snapshot.aliases[slug];
    if (target !== slug && snapshot.sites.some((s) => s.slug === target)) return { redirectTo: target };
  }
  return null;
}

// ──────────────────────────────────────────────────────────────────────
// JSON-LD
// ──────────────────────────────────────────────────────────────────────

/**
 * `MedicalClinic` de schema.org para `<script type="application/ld+json">` (serializar con `jsonLdScript` de
 * `lib/directory-logic.ts`, que escapa `</script>`). No reusa `clinicJsonLd` del directorio: ese recibe una
 * `DirectoryClinic` (con `provinceCode` y path `/consultorios/…`) y la sede tiene canonical `/<slug>` (D-CF3-10).
 * Sin email (D-CF3-9) ni precios ni profesionales (el `Person` de cada uno no es de v1). Opcionales vacíos no se emiten.
 */
export function clinicSiteJsonLd(site: ClinicSite, origin: string): Record<string, unknown> {
  const abs = (path: string) => new URL(path, origin).toString();
  // GA SIT-K (SIT-D §4.6): el JSON-LD describe LO QUE SE VE. Base: nombre, URL y logo, la dirección solo en «Centrada»
  // (el DTO ya la trae solo ahí) y la reserva. Sitio: lo de antes + portada (`image`), Instagram (`sameAs`) y, en un
  // estilo nuevo, los horarios de la tabla semanal. El clásico queda como antes del deploy.
  const base = site.tier === "base";
  const fresh = site.tier === "sitio" && site.template !== null && site.template !== "clasica";
  const week = fresh ? siteWeekTable(site) : null;
  const image = !base && site.images.cover ? abs(site.images.cover.url) : site.logoUrl ? abs(site.logoUrl) : null;
  return {
    "@context": "https://schema.org",
    "@type": "MedicalClinic",
    name: site.name,
    url: abs(`/${encodeURIComponent(site.slug)}`),
    ...(!base && (site.description ?? site.tagline) ? { description: site.description ?? site.tagline } : {}),
    ...(site.contact.phone ? { telephone: site.contact.phone } : {}),
    ...(site.logoUrl ? { logo: abs(site.logoUrl) } : {}),
    ...(image ? { image } : {}),
    ...(!base || site.locations.length > 0
      ? {
          address: site.locations.map((l) => ({
            "@type": "PostalAddress",
            ...(l.address ? { streetAddress: l.address } : {}),
            ...(l.city ? { addressLocality: l.city } : {}),
            ...(l.province ? { addressRegion: l.province } : {}),
            addressCountry: "AR",
          })),
        }
      : {}),
    ...(site.instagram ? { sameAs: [siteInstagramUrl(site.instagram)] } : {}),
    ...(week
      ? {
          openingHoursSpecification: week.flatMap((d) =>
            d.ranges.map((r) => ({
              "@type": "OpeningHoursSpecification",
              dayOfWeek: `https://schema.org/${SCHEMA_DAY[d.dow]}`,
              opens: clockText(r.startMin),
              closes: clockText(r.endMin),
            }))
          ),
        }
      : {}),
    ...(site.online.bookingOpen
      ? {
          potentialAction: {
            "@type": "ReserveAction",
            target: abs(site.bookingUrl),
          },
        }
      : {}),
  };
}

const SCHEMA_DAY: Record<number, string> = {
  0: "Sunday", 1: "Monday", 2: "Tuesday", 3: "Wednesday", 4: "Thursday", 5: "Friday", 6: "Saturday",
};
/** «08:00» (schema.org pide hh:mm); 1440 → «24:00». */
function clockText(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}
