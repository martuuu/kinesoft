/**
 * CF3 (SD-S, §30 D-CF3-9/D-CF3-10): validación y tipos de Configuración → «Sitio web» (la sede digital `/<slug>`).
 *
 * Puro (sin Prisma ni `server-only`): lo usan la action (`lib/clinic-site-settings.ts`, `"use server"`, que solo puede
 * exportar funciones async), el formulario de SD-C (mismos mensajes que el server) y los tests.
 *
 * Reglas de cada campo y por qué:
 *   • `siteTagline` 1..120 code points (CHECK `Tenant_siteTagline_check` de M22; `char_length` cuenta code points, por
 *     eso `[...s].length` y no `.length`, como la descripción del directorio). Una sola línea: va en el encabezado y en
 *     el `<title>`/OG de la sede; un salto de línea o un control se rechaza.
 *   • `publicDescription` ≤ 800 (CHECK `Tenant_publicDescription_check`, M11). Reusa la columna del directorio a
 *     propósito (§30.3: un solo texto del consultorio). Saltos de línea sí; otros controles no.
 *   • `whatsapp`: celular argentino normalizado a E.164 (`+549…`, `lib/phone-e164.ts`). La sede arma `wa.me/<número>`
 *     con él: un fijo o un número sin área abre «el número no está en WhatsApp», así que se rechaza al guardar y no
 *     en la cara pública.
 *   • `phone`: celular o fijo argentino (un consultorio suele tener fijo). Se valida con el mismo parser (el motivo
 *     `landline` = fijo válido) y se guarda como lo escribió la persona (recortado): para un fijo no hay forma
 *     canónica en `phone-e164` y `phoneActionsFor` arma el `tel:` de cualquiera de las dos formas.
 *   • `publicEmail`: email válido, en minúsculas, ≤ 120 (mismo tope que `TenantProfileFields` de /plataforma). Hoy la
 *     sede NO lo publica (D-CF3-9: «nunca el email de nadie»; `clinicSiteSchema` no tiene el campo).
 *   • "" o null = borrar (el form manda vacío). Todos los campos van siempre: es un formulario entero, no un patch.
 *
 * GA SET-2S (C-SET8, D-SET-10): el contacto (teléfono, WhatsApp, email) tiene UN solo hogar, «Datos del consultorio» ›
 * Contacto (`lib/clinic-contact.ts`, `ClinicContactInput`). Los tres validadores de arriba son los mismos de CF3 y viven
 * acá para no duplicarlos. «Sitio web» dejó de escribirlo: `SiteSettingsInput` todavía ACEPTA las tres claves (un
 * navegador con el JS de antes del deploy las sigue mandando y su guardado no tiene que romper) pero el server las
 * ignora; ya no las exige.
 *   • BR-P · `palette` («Colores del sitio y del turnero», `Tenant.palette`): una de `ALL_PALETTES` (zod rechaza el
 *     resto). Es la única opcional (ausente = no tocar): el form de SD-C y sus tests no la mandaban. Que sea una de las
 *     que este consultorio puede elegir (las generales + la de marca que tenga ASIGNADA, `palettesForTenant`) lo
 *     decide la action contra la fila bloqueada: depende del valor guardado, no del input.
 */
import { z } from "zod";
import type { SaasPlan } from "@prisma/client";
import { offerForStage, siteBonusApplies, type MarketingOffer, type PricingStage } from "@/lib/marketing/offer";
import { PLAN_DEFAULTS, SAAS_PLANS } from "@/lib/saas-plans-logic";
import { PUBLIC_DESCRIPTION_MAX } from "@/lib/directory-constants";
import { normalizeArMobile } from "@/lib/phone-e164";
import { ALL_PALETTES, type AppPalette } from "@/lib/brand-palettes";
import {
  SITE_BASE_LAYOUTS,
  SITE_REQUEST_PAYMENTS,
  SITE_SECTION_TOGGLES,
  SITE_TEMPLATES_AVAILABLE,
  type AvailableSiteTemplate,
  type SiteBaseLayout,
  type SiteRequestPayment,
  type SiteSectionToggle,
  type SiteTemplate,
} from "@/lib/clinic-site-types";
import type { SiteTierStatus } from "@/lib/site-tier";
import type { ShowcaseSettings } from "@/lib/clinic-showcase-logic";

export const SITE_TAGLINE_MAX = 120;
export const SITE_DESCRIPTION_MAX = PUBLIC_DESCRIPTION_MAX;
export const SITE_EMAIL_MAX = 120;

export const SITE_SETTINGS_COPY = {
  taglineTooLong: `La frase puede tener hasta ${SITE_TAGLINE_MAX} caracteres.`,
  taglineOneLine: "La frase va en una sola línea.",
  descriptionTooLong: `La descripción puede tener hasta ${SITE_DESCRIPTION_MAX} caracteres.`,
  invalidChars: "El texto tiene caracteres inválidos.",
  phone: "Revisá el teléfono: con código de área (por ejemplo, 0341 455-1234 o 341 555-1234).",
  whatsapp: "El WhatsApp tiene que ser un celular con código de área (por ejemplo, 341 555-1234).",
  email: "Revisá el email.",
  stale: "Otro cambio se guardó antes. Recargá y revisá.",
  palette: "Elegí uno de los colores de la lista.",
  paletteNotAllowed: "Esos colores son los de la marca de otro consultorio.",
  notFound: "No encontramos el consultorio. Recargá la página.",
  invalid: "Revisá los datos.",
  // GA SIT-S (corrida 6): ajustes de `TenantSite`, indicaciones por sede y «Pedir el Sitio».
  instagram: "Revisá el usuario de Instagram: letras, números, puntos y guiones bajos (por ejemplo, @alameda.kine).",
  visitNoteTooLong: "«Antes de venir» puede tener hasta 240 caracteres.",
  arrivalNoteTooLong: "Las indicaciones para llegar pueden tener hasta 200 caracteres.",
  oneLine: "Este texto va en una sola línea.",
  templateUnavailable: "Ese estilo todavía no está disponible.",
  templateNeedsSite: "El estilo se elige cuando tenés el Sitio.",
  classicIsGone: "El diseño anterior no se puede volver a elegir.",
  locationNotFound: "Una de las sedes ya no existe. Recargá la página.",
  locationRepeated: "Una sede aparece dos veces. Recargá la página.",
  supportPublish: "Soporte puede ayudar con el contenido del sitio, pero publicarlo o despublicarlo lo decide el consultorio.",
  requestSupport: "El pedido del Sitio lo hace el consultorio: soporte no lo puede pedir en su nombre.",
  requestAlreadySite: "Ya tenés el Sitio.",
  requestNoAnnual: "La bonificación con el pago anual no rige hoy para tu plan. Podés pedirlo con el pago único.",
  requestMessageTooLong: "El mensaje puede tener hasta 1000 caracteres.",
  requestPayment: "Elegí cómo lo querés pagar.",
} as const;

/** "" / espacios / null → null; si no, recortado. */
function blankToNull(v: string | null | undefined): string | null {
  const t = (v ?? "").trim();
  return t === "" ? null : t;
}

// eslint-disable-next-line no-control-regex
const CONTROL_ANY = /[\u0000-\u001f\u007f]/;
// Controles salvo \n y \r (la descripción es multilínea; \t tampoco: no se ve en HTML y rompe el JSON-LD a ojo).
// eslint-disable-next-line no-control-regex
const CONTROL_BUT_NEWLINE = /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f]/;

const text = z.string().max(4000).nullable().optional().transform(blankToNull);

const tagline = text
  .refine((v) => v === null || !/[\r\n]/.test(v), { message: SITE_SETTINGS_COPY.taglineOneLine })
  .refine((v) => v === null || !CONTROL_ANY.test(v), { message: SITE_SETTINGS_COPY.invalidChars })
  .refine((v) => v === null || [...v].length <= SITE_TAGLINE_MAX, { message: SITE_SETTINGS_COPY.taglineTooLong });

const description = text
  .refine((v) => v === null || !CONTROL_BUT_NEWLINE.test(v), { message: SITE_SETTINGS_COPY.invalidChars })
  .refine((v) => v === null || [...v].length <= SITE_DESCRIPTION_MAX, {
    message: SITE_SETTINGS_COPY.descriptionTooLong,
  });

/** Celular o fijo argentino; se guarda recortado como vino. */
const phone = z
  .string()
  .max(30, SITE_SETTINGS_COPY.phone)
  .nullable()
  .optional()
  .transform(blankToNull)
  .refine(
    (v) => {
      if (v === null) return true;
      if (!/^[0-9+().\-\s]+$/.test(v)) return false;
      const r = normalizeArMobile(v);
      return r.ok || r.reason === "landline";
    },
    { message: SITE_SETTINGS_COPY.phone }
  );

/** Celular argentino → E.164. */
const whatsapp = z
  .string()
  .max(30, SITE_SETTINGS_COPY.whatsapp)
  .nullable()
  .optional()
  .transform((v, ctx) => {
    const t = blankToNull(v);
    if (t === null) return null;
    const r = /^[0-9+().\-\s]+$/.test(t) ? normalizeArMobile(t) : null;
    if (!r?.ok) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: SITE_SETTINGS_COPY.whatsapp });
      return z.NEVER;
    }
    return r.e164;
  });

const email = z
  .string()
  .max(SITE_EMAIL_MAX, SITE_SETTINGS_COPY.email)
  .nullable()
  .optional()
  .transform((v) => blankToNull(v)?.toLowerCase() ?? null)
  .refine((v) => v === null || z.string().email().safeParse(v).success, { message: SITE_SETTINGS_COPY.email });

// ──────────────────────────────────────────────────────────────────────
// GA SET-2S (C-SET8): contacto del consultorio, «Datos del consultorio» › Contacto
// ──────────────────────────────────────────────────────────────────────

export const CLINIC_CONTACT_COPY = {
  // Mismo molde que el de Sitio web (lo que dice el gate `tenant.sensitive`, CF3 ZF2 B3).
  forbidden:
    "El contacto del consultorio lo maneja el titular, o un administrador o profesional con permiso de «Configuración». Secretaría y Facturación no tienen acceso.",
  stale: SITE_SETTINGS_COPY.stale,
  notFound: SITE_SETTINGS_COPY.notFound,
  invalid: SITE_SETTINGS_COPY.invalid,
} as const;

/** El formulario entero del contacto (los tres campos van siempre; "" = borrar). `.strict()`: no escribe otras columnas. */
export const ClinicContactInput = z.object({ phone, whatsapp, publicEmail: email }).strict();
export type ClinicContactInputValues = z.input<typeof ClinicContactInput>;
export type ClinicContactKey = keyof z.output<typeof ClinicContactInput>;
export const CLINIC_CONTACT_KEYS: readonly ClinicContactKey[] = ["phone", "whatsapp", "publicEmail"];

/** Lo que lee la tarjeta (`getClinicContact`). `updatedAt` = `Tenant.updatedAt` (ISO), el CAS del guardado. */
export type ClinicContact = { phone: string | null; whatsapp: string | null; publicEmail: string | null; updatedAt: string };

/** Ya no se guarda desde «Sitio web» (ver la cabecera): se acepta cualquier texto corto o null y se descarta. */
const ignoredContact = z.string().max(200).nullable().optional();

// ──────────────────────────────────────────────────────────────────────
// GA SIT-S (corrida 6, M42): `TenantSite` y `Location.arrivalNote`
// ──────────────────────────────────────────────────────────────────────

export const SITE_VISIT_NOTE_MAX = 240;
export const LOCATION_ARRIVAL_NOTE_MAX = 200;
export const SITE_REQUEST_MESSAGE_MAX = 1000;

/** Espejo de `TenantSite_instagram_check` (M42). */
const INSTAGRAM_RE = /^[a-z0-9_]([a-z0-9._]{0,28}[a-z0-9_])?$/;

/**
 * Instagram del CONSULTORIO: acepta `@usuario`, `usuario` o la URL de su perfil (`instagram.com/usuario/?igsh=…`, con o
 * sin `https://` y `www.`) y devuelve solo el usuario en minúsculas (lo que guarda la columna y lo que el render vuelve
 * a armar como link). null = no es un usuario válido. Una URL de otra cosa (una publicación, un reel) no es un perfil:
 * se rechaza en vez de guardar «p».
 */
export function normalizeInstagram(raw: string): string | null {
  let t = raw.trim();
  const url = /^(?:https?:\/\/)?(?:www\.|m\.)?instagram\.com\/([^/?#]+)\/?(?:[?#].*)?$/i.exec(t);
  if (url) t = url[1];
  else if (/instagram\.com/i.test(t)) return null;
  t = t.replace(/^@/, "").toLowerCase();
  if (t === "p" || t === "reel" || t === "stories" || t === "explore") return null;
  return INSTAGRAM_RE.test(t) ? t : null;
}

const instagram = z
  .string()
  .max(200, SITE_SETTINGS_COPY.instagram)
  .nullable()
  .optional()
  .transform((v, ctx) => {
    // Ausente = no tocar (sin esto el form de CF3, que no lo manda, «borraría» el Instagram).
    if (v === undefined) return undefined;
    const t = blankToNull(v);
    if (t === null) return null;
    const u = normalizeInstagram(t);
    if (u === null) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: SITE_SETTINGS_COPY.instagram });
      return z.NEVER;
    }
    return u;
  });

/** Una línea, sin controles, 1..max code points (CHECK `~ '\S' AND !~ '[[:cntrl:]]'`). */
function oneLine(max: number, tooLong: string) {
  return z
    .string()
    .max(4000, tooLong)
    .nullable()
    .optional()
    // Ausente = no tocar; "" o null = borrar.
    .transform((v) => (v === undefined ? undefined : blankToNull(v)))
    .refine((v) => v == null || !CONTROL_ANY.test(v), { message: SITE_SETTINGS_COPY.oneLine })
    .refine((v) => v == null || [...v].length <= max, { message: tooLong });
}

const ArrivalNote = z
  .object({
    locationId: z.string().trim().min(1).max(64),
    arrivalNote: oneLine(LOCATION_ARRIVAL_NOTE_MAX, SITE_SETTINGS_COPY.arrivalNoteTooLong),
  })
  .strict();

/** Interruptores de sección: opcionales (ausente = no tocar), como la paleta. */
const toggles = Object.fromEntries(SITE_SECTION_TOGGLES.map((k) => [k, z.boolean().optional()])) as Record<
  SiteSectionToggle,
  z.ZodOptional<z.ZodBoolean>
>;

/**
 * Formulario entero de «Sitio web». Lo de CF3 (switch, frase, descripción, contacto, colores) va siempre; lo de GA
 * (`TenantSite` y las indicaciones por sede) es opcional campo por campo: ausente = no tocar. Así el panel de CF3 sigue
 * guardando igual hasta que W2 monte el editor nuevo, y el editor nuevo manda solo lo que muestra en su estado.
 * Con cualquiera de los campos de GA presente, el guardado pide el sello del editor (`expectedSiteUpdatedAt`).
 */
export const SiteSettingsInput = z
  .object({
    siteEnabled: z.boolean(),
    siteTagline: tagline,
    publicDescription: description,
    // GA SET-2S (C-SET8.6): aceptadas e IGNORADAS (ver la cabecera). Sin validar el contenido: un valor que ya no se
    // guarda no puede frenar el guardado del resto. El contacto se edita con `ClinicContactInput`.
    phone: ignoredContact,
    whatsapp: ignoredContact,
    publicEmail: ignoredContact,
    palette: z.enum(ALL_PALETTES, { message: SITE_SETTINGS_COPY.palette }).optional(),
    baseLayout: z.enum(SITE_BASE_LAYOUTS, { message: SITE_SETTINGS_COPY.invalid }).optional(),
    // Recorte del 21-nov: solo los estilos construidos. null = quedarse con el diseño clásico (solo si ya lo tiene).
    template: z.enum(SITE_TEMPLATES_AVAILABLE, { message: SITE_SETTINGS_COPY.templateUnavailable }).nullable().optional(),
    instagram,
    visitNote: oneLine(SITE_VISIT_NOTE_MAX, SITE_SETTINGS_COPY.visitNoteTooLong),
    ...toggles,
    arrivalNotes: z
      .array(ArrivalNote)
      .max(100)
      .optional()
      .refine((l) => !l || new Set(l.map((x) => x.locationId)).size === l.length, {
        message: SITE_SETTINGS_COPY.locationRepeated,
      }),
  })
  .strict();

/** Las claves de `SiteSettingsInput` que viven en `TenantSite` (o en `Location`): las que piden el sello del editor. */
export const SITE_CONTENT_KEYS = ["baseLayout", "template", "instagram", "visitNote", ...SITE_SECTION_TOGGLES, "arrivalNotes"] as const;
export type SiteContentKey = (typeof SITE_CONTENT_KEYS)[number];

/** Sello del editor (`expectedSiteUpdatedAt`): ISO de `TenantSite.updatedAt`, o null = «todavía no se guardó». */
export const SiteSettingsExpectedSite = z.string().datetime({ offset: true }).nullable();

/**
 * Sello del editor a partir de la fila. Una fila que nunca guardó el editor (la creó el pedido del Sitio, el permiso de
 * `/consultorios` o la moderación, que no tocan `updatedAt`) tiene `updatedAt = createdAt` y se lee como «sin guardar»
 * (null): así un formulario abierto antes de que otra tarjeta creara la fila no rebota. Todo guardado del editor deja
 * `updatedAt > createdAt`.
 */
export function siteEditorStamp(row: { createdAt: Date; updatedAt: Date } | null): string | null {
  return row && row.updatedAt.getTime() > row.createdAt.getTime() ? row.updatedAt.toISOString() : null;
}

// ── «Pedir el Sitio» (`lib/clinic-site-request.ts`) ───────────────────────────────────────────────────────────────

export const SiteRequestInput = z
  .object({
    payment: z.enum(SITE_REQUEST_PAYMENTS, { message: SITE_SETTINGS_COPY.requestPayment }),
    template: z.enum(SITE_TEMPLATES_AVAILABLE, { message: SITE_SETTINGS_COPY.templateUnavailable }).nullable().optional(),
    message: z
      .string()
      .max(SITE_REQUEST_MESSAGE_MAX * 4, SITE_SETTINGS_COPY.requestMessageTooLong)
      .nullable()
      .optional()
      .transform(blankToNull)
      .refine((v) => v === null || !CONTROL_BUT_NEWLINE.test(v), { message: SITE_SETTINGS_COPY.invalidChars })
      .refine((v) => v === null || [...v].length <= SITE_REQUEST_MESSAGE_MAX, {
        message: SITE_SETTINGS_COPY.requestMessageTooLong,
      }),
  })
  .strict();
export type SiteRequestValues = z.input<typeof SiteRequestInput>;

export const SITE_REQUEST_PAYMENT_LABEL: Record<SiteRequestPayment, string> = {
  ONE_TIME: "Pago único",
  ANNUAL: "Bonificado con el pago anual",
};

export type SiteRequestResult = { requestedAt: string; threadId: string | null; alreadySent: boolean };

/**
 * «Bonificado con el pago anual» (C6-ZA-4, `[GA-C6-ZF-4]`): rige solo si la oferta lanzamiento rige HOY (etapa «anual»
 * —en «lista» no se puede pagar el año—, interruptor prendido, dentro de sus fechas en hora de Argentina) y el plan del
 * consultorio está entre los de la oferta. Antes la línea y la opción del Drawer estaban escritas fijas («Consultorio o
 * Clínica») y se mostraban con la oferta apagada o vencida. Lo usan el panel (línea y opción ANNUAL) y el server
 * (`requestSiteUpgrade` rechaza ANNUAL si no rige). null = no rige.
 */
export type SiteAnnualBonus = { planLabels: string[] };
export function siteAnnualBonusOf(
  pub: { offer: MarketingOffer; stage: PricingStage },
  plan: SaasPlan,
  todayKey: string
): SiteAnnualBonus | null {
  const offer = offerForStage(pub.offer, pub.stage);
  if (!siteBonusApplies(offer, plan, todayKey)) return null;
  const plans = SAAS_PLANS.filter((p) => offer.launch.plans.includes(p));
  return { planLabels: plans.map((p) => PLAN_DEFAULTS[p].label) };
}

/** «Consultorio o Clínica» / «Consultorio, Clínica o Libre». */
export function planLabelsList(labels: readonly string[]): string {
  if (labels.length <= 1) return labels[0] ?? "";
  return `${labels.slice(0, -1).join(", ")} o ${labels[labels.length - 1]}`;
}

// ── Estado del editor (lo que suma `getSiteSettings`) ─────────────────────────────────────────────────────────────

/** Estados del panel de SIT-D §6.1. */
export type SitePanelState = "base" | "requested" | "site" | "fallen";

/** «Ya lo tenés» con nivel Sitio; «Pedido enviado» con un pedido en Base; «Caído» si alguna vez lo tuvo; si no, Base. */
export function sitePanelState(tier: Pick<SiteTierStatus, "tier" | "hadSite">, requestedAt: string | null): SitePanelState {
  if (tier.tier === "SITIO") return "site";
  if (requestedAt) return "requested";
  return tier.hadSite ? "fallen" : "base";
}

export type SiteEditorContent = {
  baseLayout: SiteBaseLayout;
  /** null = diseño clásico (solo los sitios publicados antes de los niveles, D-SIT-2). */
  template: SiteTemplate | null;
  instagram: string | null;
  visitNote: string | null;
} & Record<SiteSectionToggle, boolean>;

export type SiteEditor = {
  /** Nivel calculado (C-SIT1) con origen, pausa y «hasta cuándo» para las bandas. */
  tier: SiteTierStatus;
  panel: SitePanelState;
  content: SiteEditorContent;
  /** Va como `expectedSiteUpdatedAt` del guardado (`siteEditorStamp`). */
  siteUpdatedAt: string | null;
  request: { requestedAt: string; payment: SiteRequestPayment; template: SiteTemplate | null } | null;
  /** Estilos que se pueden elegir hoy (recorte del 21-nov: «Precisa»). */
  templates: readonly AvailableSiteTemplate[];
  /** Sedes activas con su indicación para llegar (la principal primero). */
  locations: { id: string; name: string; isPrimary: boolean; arrivalNote: string | null }[];
  /** «Cada profesional escribe la suya en Mi perfil. La cargaron N de M.» (los que toman turnos online). */
  bios: { written: number; total: number };
  /** Precio del Sitio de la oferta vigente (`getPublicOffer`, D-SIT-23). */
  sitePriceCents: number;
  /** La bonificación con el pago anual, si rige hoy para el plan del consultorio (`siteAnnualBonusOf`); null = no. */
  annualBonus: SiteAnnualBonus | null;
  /** Tarjeta «Página de consultorios» (§4.10). */
  showcase: ShowcaseSettings;
  /** Imagen lateral de Base «Partida» ya subida (URL firmada de 60 s de la chica), o null. */
  baseSide?: import("@/lib/clinic-site-images-internal").SiteImageDTO | null;
  /** El logo es JPG: «Partida» lo pinta en un recuadro (aviso del panel). */
  logoBoxed?: boolean;
};

export type SiteSettingsInputValues = z.input<typeof SiteSettingsInput>;
export type SiteSettingsParsed = z.output<typeof SiteSettingsInput>;

/** `expectedUpdatedAt` = `Tenant.updatedAt` que vio el formulario (ISO). Obligatorio: el CAS no es opcional acá. */
export const SiteSettingsExpected = z.string().datetime({ offset: true });

/** Lo que lee Configuración → «Sitio web» (`getSiteSettings`). */
export type SiteSettings = {
  slug: string;
  /** `/<slug>`: «Ver mi sitio». */
  sitePath: string;
  siteEnabled: boolean;
  /** ISO de la última vez que se prendió (null = nunca). */
  siteEnabledAt: string | null;
  siteTagline: string | null;
  publicDescription: string | null;
  phone: string | null;
  whatsapp: string | null;
  publicEmail: string | null;
  /** Hay logo cargado (se edita en la tarjeta del logo de Configuración, `lib/practice-assets.ts`). */
  hasLogo: boolean;
  /**
   * El slug quedó tapado por una ruta fija de la app (`RESERVED_SLUGS`, `pre.M22.reservedSlugs`): aunque se prenda,
   * `/<slug>` muestra otra cosa y la sede no se publica (`buildClinicSiteSnapshot` la excluye). Lo resuelve Plataforma
   * cambiando el slug.
   */
  slugReserved: boolean;
  /** ISO de `Tenant.updatedAt`: va como `expectedUpdatedAt` del guardado. */
  updatedAt: string;
  /**
   * BR-P: `Tenant.palette` (los colores de la sede y del turnero; un valor desconocido llega como sky) y lo que se
   * puede elegir: las generales + la de marca si es la asignada. Opcionales solo por los fixtures de los tests de SD-C;
   * `getSiteSettings` siempre los manda.
   */
  palette?: AppPalette;
  paletteOptions?: AppPalette[];
  /** GA SIT-S: niveles, `TenantSite`, sedes, oferta y `/consultorios`. Opcional solo por los fixtures de CF3. */
  editor?: SiteEditor;
};

/** Campos que cambiaron (para el audit: solo las claves, nunca los valores). */
export type SiteSettingsKey = keyof SiteSettingsParsed;
