/**
 * CF3 (SD-K, §30 D-CF3-9/D-CF3-10): contrato de datos de la sede digital pública `/<slug>`.
 *
 * Es el ÚNICO payload que la página de la sede (W4) le pasa al HTML: un DTO cerrado. Por qué cerrado (`.strict()` en
 * el schema de abajo, que usan los tests): la sede es una superficie anónima e indexable; un campo que se cuele por
 * spread (email del profesional, su WhatsApp, notas, userId) queda publicado y en el cache de Google. D-CF3-9 lo dice
 * literal: nunca el WhatsApp de un profesional ni el email de nadie. Un campo nuevo acá pasa por revisión de privacidad.
 *
 * Solo tipos y el schema (zod no arrastra nada al cliente si la página importa con `import type`).
 */
import { z } from "zod";
import { ALL_PALETTES } from "@/lib/brand-palettes";

// ──────────────────────────────────────────────────────────────────────
// GA SIT-K (corrida 6, M42 `ga_sitio_niveles`): niveles, variantes y estilos
// ──────────────────────────────────────────────────────────────────────

/** Dominio del CHECK `TenantSite_template_check` (y de `requestedTemplate`). NULL en la base = diseño clásico. */
export const SITE_TEMPLATES = ["CALIDA", "PRECISA", "EDITORIAL"] as const;
export type SiteTemplate = (typeof SITE_TEMPLATES)[number];

/**
 * Recorte de Martin del 21-nov: por ahora se construye UN solo estilo, «Precisa». El CHECK admite los tres para cuando
 * se sumen; el editor y el render ofrecen SOLO estos. Un valor del CHECK que no esté acá se pinta como el default
 * (`siteTemplateView`), nunca con un estilo que no existe.
 */
export const SITE_TEMPLATES_AVAILABLE = ["PRECISA"] as const satisfies readonly SiteTemplate[];
export type AvailableSiteTemplate = (typeof SITE_TEMPLATES_AVAILABLE)[number];
/** C-SIT16: un Sitio nuevo nunca queda con `template` NULL; toma el pedido (si está disponible) o este. */
export const SITE_TEMPLATE_DEFAULT: AvailableSiteTemplate = "PRECISA";

/** Dominio del CHECK `TenantSite_baseLayout_check`. */
export const SITE_BASE_LAYOUTS = ["CENTERED", "SPLIT"] as const;
export type SiteBaseLayout = (typeof SITE_BASE_LAYOUTS)[number];
/** D-SIT-3: «Partida» (y el DEFAULT de la columna). */
export const SITE_BASE_LAYOUT_DEFAULT: SiteBaseLayout = "SPLIT";

/** Dominio de `TenantSite.requestedPayment`. */
export const SITE_REQUEST_PAYMENTS = ["ONE_TIME", "ANNUAL"] as const;
export type SiteRequestPayment = (typeof SITE_REQUEST_PAYMENTS)[number];

/** Vistas del DTO (minúsculas, en castellano: es lo que eligen el render y la vista previa). */
export const SITE_TIER_VIEWS = ["base", "sitio"] as const;
export const SITE_BASE_LAYOUT_VIEWS = ["centrada", "partida"] as const;
export const SITE_TEMPLATE_VIEWS = ["clasica", "calida", "precisa", "editorial"] as const;
export type SiteTierView = (typeof SITE_TIER_VIEWS)[number];
export type SiteBaseLayoutView = (typeof SITE_BASE_LAYOUT_VIEWS)[number];
export type SiteTemplateView = (typeof SITE_TEMPLATE_VIEWS)[number];

/** Interruptores de sección del editor (columnas `show*` de `TenantSite`). */
export const SITE_SECTION_TOGGLES = [
  "showPractitioners",
  "showBios",
  "showServices",
  "showServiceDescriptions",
  "showHours",
  "showLocations",
  "showCoverages",
  "showVisitNote",
  "showGallery",
  "showPrices",
] as const;
export type SiteSectionToggle = (typeof SITE_SECTION_TOGGLES)[number];

/** Lo de `TenantSite` que usa el DTO. Sin fila (la tabla es perezosa) = `TENANT_SITE_DEFAULTS`. */
export type TenantSiteSettings = {
  baseLayout: SiteBaseLayout | string;
  template: SiteTemplate | string | null;
  instagram: string | null;
  visitNote: string | null;
} & Record<SiteSectionToggle, boolean>;

/** Espejo de los DEFAULT de M42: todo prendido salvo los valores (D-SIT-6). */
export const TENANT_SITE_DEFAULTS: TenantSiteSettings = {
  baseLayout: SITE_BASE_LAYOUT_DEFAULT,
  template: null,
  instagram: null,
  visitNote: null,
  showPractitioners: true,
  showBios: true,
  showServices: true,
  showServiceDescriptions: true,
  showHours: true,
  showLocations: true,
  showCoverages: true,
  showVisitNote: true,
  showGallery: true,
  showPrices: false,
};

/** D-SIT-9: largo del extracto de la descripción de un servicio. */
export const SITE_SERVICE_EXCERPT_MAX = 200;

/**
 * GA SIT-K (§4.10, C-SIT17, D-SIT-30): «Qué atienden» en `/consultorios` (espejo de `TenantSite_showcaseLabel_check`).
 * Vacío = el tipo de consultorio (`showcaseDefaultLabel`). El DTO y el armado de la lista viven en
 * `lib/clinic-showcase-logic.ts` (SIT-SHOW); el permiso (`showcase*`) NUNCA viaja en el DTO de la sede.
 */
export const SHOWCASE_LABEL_MIN = 2;
export const SHOWCASE_LABEL_MAX = 60;
export function showcaseDefaultLabel(vertical: "GENERAL" | "KINESIOLOGY" | string): string {
  return vertical === "KINESIOLOGY" ? "Kinesiología y osteopatía" : "Clínica general";
}

const service = z
  .object({
    id: z.string(),
    name: z.string(),
    durationMin: z.number().int().positive(),
    /** Lo que paga un particular con este profesional (`particularQuoteCents`). null = no se muestra: el profesional
     *  apagó `showPublicPrice` (D-CF3-3) o el resultado es $0 (Particular nace en $0: «$0» confundiría). */
    priceCents: z.number().int().positive().nullable(),
    /**
     * GA SIT-K (D-SIT-9): extracto de hasta 200 de `Service.description` (ya pública en el turnero). null en Base, en el
     * clásico, con `showServiceDescriptions` apagado o sin descripción. Viaja en el DETALLE del cache, no en el índice.
     */
    description: z.string().max(SITE_SERVICE_EXCERPT_MAX).nullable(),
  })
  .strict();

/**
 * CF3 (SD-U): una franja semanal del profesional, ya unida por día y vigente hoy (día AR del armado del snapshot).
 * Sale de las mismas franjas que ofrece el turnero (`publicOpeningRanges`, con su red de seguridad); no es PHI: es el
 * horario en que el profesional toma turnos, que el turnero ya muestra al elegirlo. Sin sede ni sala (v1).
 */
const weeklyRange = z
  .object({
    /** 0 = domingo … 6 = sábado (el `dow` de `PractitionerSchedule`). */
    dow: z.number().int().min(0).max(6),
    startMin: z.number().int().min(0).max(1440),
    endMin: z.number().int().min(0).max(1440),
  })
  .strict();

const practitioner = z
  .object({
    id: z.string(),
    name: z.string(),
    specialty: z.string().nullable(),
    license: z.string().nullable(),
    /** `/c/<slug>/booking?pro=<id>`: «Sacar turno con X». */
    bookingUrl: z.string(),
    services: z.array(service),
    /** CF3 (SD-U): «Quién atiende cada día». Lunes primero, por hora de inicio. Vacío = sin franjas vigentes. */
    hours: z.array(weeklyRange),
    /**
     * CF3b PH-S (M24, contrato FOTO): `/api/public/pro-photo/<id>?v=<ms>` (la de `getPublicClinic`) SOLO con el opt-in
     * de este consultorio (`Practitioner.showPhotoPublic`) y una foto subida; null = iniciales. Revisión de privacidad:
     * es la imagen de la persona, opt-in explícito (Ley 25.326), nunca `avatarUrl` de Google/Facebook.
     */
    photoUrl: z.string().nullable(),
    /**
     * GA SIT-K (D-SIT-8, C6-H6): `Practitioner.bio` (≤ 400, la escribe CADA profesional la suya sabiendo que se publica en
     * el sitio de este consultorio). NO es la del directorio (`ProfessionalPublicProfile.bio`). null en Base, en el
     * clásico o con `showBios` apagado. Viaja en el DETALLE del cache.
     */
    bio: z.string().max(400).nullable(),
  })
  .strict();

/**
 * CF3 (SD-U): paletas de `Tenant.palette` que la sede sabe pintar (`[data-palette]` de globals.css). BR-P: son TODAS
 * las de `lib/brand-palettes.ts` (las generales + las de marca, hoy «tmp»): la de marca la asigna Plataforma y la sede
 * y el turnero de ese consultorio la pintan como cualquier otra.
 */
export const SITE_PALETTES = ALL_PALETTES;
export type SitePalette = (typeof SITE_PALETTES)[number];

const location = z
  .object({
    name: z.string(),
    /** Calle y piso/depto unidos («Córdoba 1234, 2.º B»). */
    address: z.string().nullable(),
    city: z.string().nullable(),
    province: z.string().nullable(),
    /** Link de búsqueda de Google Maps (sin embed ni API key). null = la sede no tiene dirección ni ciudad. */
    mapsUrl: z.string().nullable(),
    /** GA SIT-K (M42 `Location.arrivalNote`): «Tocá el timbre 3 A». Texto del consultorio sobre el lugar. */
    arrivalNote: z.string().max(200).nullable(),
  })
  .strict();

/**
 * GA SIT-K: una foto del sitio en el DTO. `url`/`thumbUrl` = `/<slug>/foto/<id>-{l,s}.jpg` (la clave de Storage NO
 * viaja, C-SIT7). `width`/`height` de la grande (CLS 0); la chica es la mitad. El foco va como `object-position`.
 */
const siteImage = z
  .object({
    url: z.string(),
    thumbUrl: z.string(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    focusX: z.number().int().min(0).max(100),
    focusY: z.number().int().min(0).max(100),
    caption: z.string().max(80).nullable(),
  })
  .strict();

export const clinicSiteSchema = z
  .object({
    slug: z.string(),
    name: z.string(),
    /** `Tenant.palette` validada (un valor desconocido cae a `sky`): el color del consultorio en la sede. */
    palette: z.enum(SITE_PALETTES),
    tagline: z.string().nullable(),
    description: z.string().nullable(),
    /** `/<slug>/logo?v=<logoUpdatedAt ms>` (ruta pública de SD-S) o null sin logo. */
    logoUrl: z.string().nullable(),
    /** Del consultorio (`Tenant.phone/whatsapp`). Nunca el email ni datos de un profesional. */
    // phone-schema-ok: snapshot de lectura tolerante (D-TEL-2), no es una entrada
    contact: z.object({ phone: z.string().nullable(), whatsapp: z.string().nullable() }).strict(),
    locations: z.array(location),
    openingSummary: z.string().nullable(),
    /** Obras sociales (sin Particular, sin montos), nombre del catálogo si está vinculada. */
    coverages: z.array(z.string()),
    /** `/c/<slug>/booking`. */
    bookingUrl: z.string(),
    /** Reservables hoy en el turnero (misma regla que `getPublicClinic`). Vacío con el turnero cerrado. */
    practitioners: z.array(practitioner),
    online: z.object({ bookingOpen: z.boolean() }).strict(),
    // ── GA SIT-K (corrida 6, §4.3; C-SIT3: lo que el nivel, el estilo o un interruptor no muestran NO viaja) ─────────
    /** Nivel efectivo (C-SIT1, calculado por `lib/site-tier.ts`; ninguna columna lo guarda). */
    tier: z.enum(SITE_TIER_VIEWS),
    /** Variante de Base (`TenantSite.baseLayout`). Viaja siempre: el editor y la vista previa la usan. */
    baseLayout: z.enum(SITE_BASE_LAYOUT_VIEWS),
    /** Estilo del Sitio. null en Base (el estilo no sale, [GA-SIT-K12]). «clasica» = `template` NULL (D-SIT-2). */
    template: z.enum(SITE_TEMPLATE_VIEWS).nullable(),
    /** Instagram del CONSULTORIO (usuario sin @). Nunca el de un profesional. */
    instagram: z.string().nullable(),
    /** «Antes de venir» (D-SIT-25: solo lo pinta «Cálida»). */
    visitNote: z.string().max(240).nullable(),
    /** El logo es JPG (sin transparencia): sobre la foto de «Partida» va en un recuadro blanco. */
    logoBoxed: z.boolean(),
    images: z
      .object({
        /** Lateral de Base «Partida» (1:1). */
        baseSide: siteImage.nullable(),
        /** Portada de «Cálida» y «Editorial» (4:3 + foco). */
        cover: siteImage.nullable(),
        /** Galería (hasta 6). Viaja en el DETALLE del cache. */
        gallery: z.array(siteImage).max(6),
      })
      .strict(),
  })
  .strict();

export type ClinicSite = z.infer<typeof clinicSiteSchema>;
export type ClinicSiteImage = z.infer<typeof siteImage>;
export type ClinicSitePractitioner = ClinicSite["practitioners"][number];
export type ClinicSiteService = ClinicSitePractitioner["services"][number];
export type ClinicSiteLocation = ClinicSite["locations"][number];
export type ClinicSiteWeeklyRange = ClinicSitePractitioner["hours"][number];

/** El slug pedido es un alias viejo (o una variante en mayúsculas): la página hace `permanentRedirect`. */
export type ClinicSiteRedirect = { redirectTo: string };

/** `getClinicSite`: la sede, un redirect, o null (= 404 estático). */
export type ClinicSiteLookup = ClinicSite | ClinicSiteRedirect | null;

/**
 * Una sede en la forma COMPACTA del cache: los servicios una sola vez por sede y, por profesional, tuplas
 * `[índice del servicio, duración, precio|null]` y las franjas como `[dow, inicio, fin]`; el `bookingUrl` se rearma del
 * slug. Por qué: el data cache de Next 14
 * no guarda entradas de más de 2 MB y no avisa (el directorio ya lo sufrió); la expandida medía 1,7 MB con 200 sedes ×
 * 5 profesionales × 10 servicios (lo fija `tests/unit/clinic-site-logic.test.ts`).
 */
export type CompactClinicSite = Omit<ClinicSite, "practitioners" | "bookingUrl" | "images"> & {
  services: { id: string; name: string }[];
  /** GA SIT-K (C-SIT4): el índice lleva solo las fotos ÚNICAS; la galería va en el detalle (`ClinicSiteRich`). */
  images: { baseSide: ClinicSiteImage | null; cover: ClinicSiteImage | null };
  practitioners: (Omit<ClinicSitePractitioner, "services" | "bookingUrl" | "hours" | "bio"> & {
    s: [number, number, number | null][];
    /** `hours` como tuplas `[dow, startMin, endMin]` (SD-U): 200 sedes × 5 profesionales × ~8 franjas. */
    h: [number, number, number][];
  })[];
};

/**
 * GA SIT-K (C-SIT4, §4.4): el DETALLE de un Sitio (clave `clinic-site:rich:v1` + slug): presentaciones, extractos de
 * servicios y galería. Solo existe para un slug que ya está en el índice con nivel Sitio; en Base es null. Separado del
 * índice para que el índice no pase el tope silencioso de 2 MB del data cache (R-10).
 */
export type ClinicSiteRich = {
  slug: string;
  /** practitionerId → presentación. Solo las no nulas. */
  bios: Record<string, string>;
  /** serviceId → extracto. Solo los no nulos. */
  descriptions: Record<string, string>;
  gallery: ClinicSiteImage[];
};

/** Entrada del data cache: TODAS las sedes publicables + sus alias (alias → slug vigente). Solo JSON. */
export type ClinicSiteSnapshot = {
  version: 1;
  builtAt: string;
  sites: CompactClinicSite[];
  aliases: Record<string, string>;
};
