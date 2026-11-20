/**
 * GA · SIT-SHOW (corrida 6, W1b; §4.10 del diseño, C-SIT17, D-SIT-29/30/31): la lista pública `/consultorios`.
 *
 * PURO (sin Prisma, sin `next/*`, sin reloj propio): tipos, schema del DTO cerrado, quién entra, armado del cache y
 * expansión, y el filtro del buscador (lo usa la isla de cliente de la página, ≤ 0,5 kB gz). Lo usan
 * `lib/clinic-showcase-internal.ts` (snapshot cacheado), `lib/clinic-showcase-settings.ts` (permiso del consultorio),
 * `lib/platform-showcase.ts` (moderación) y la página de W2b.
 *
 * Por qué un permiso PROPIO y no `Tenant.directoryListed` (D-SIT-29): el directorio (DIR, M11) es otra superficie, con
 * su ficha `/consultorios/<slug>`, su consentimiento y `DIRECTORY_MODE`. `/consultorios` es la lista de la marca: se
 * prende desde «Sitio web», no depende de `DIRECTORY_MODE` y no linkea a la ficha (C6-H10).
 *
 * DTO cerrado (`.strict()`, C-SIT17): nombre, logo o iniciales, qué atiende, ciudad, provincia y los dos links. NUNCA
 * teléfonos, mails, precios ni nombres de profesionales. Se copia campo por campo: un campo de más en el candidato
 * (un `select` que trajo de más) no llega a la página.
 *
 * Cache compacto: la entrada vive en el data cache (tope silencioso de 2 MB) y el diseño pide < 100 kB con 500 filas
 * (`[GA-SIT-SHOW8]`). Las URLs y las iniciales se derivan al expandir: en el cache viaja una tupla por consultorio.
 */
import { z } from "zod";
import { SHOWCASE_LABEL_MAX, SHOWCASE_LABEL_MIN, showcaseDefaultLabel } from "@/lib/clinic-site-types";
import { personInitials } from "@/lib/person-initials";

/** Clave del data cache (tags `global:directory` + `global:sites`, §4.4). Subirla si cambia la forma de la tupla. */
export const SHOWCASE_CACHE_KEY = "clinic-showcase:v1";

/** Q-4 / brief del 21-nov: la página se ve desde el día 1; se indexa recién con al menos 3 consultorios listados. */
export const SHOWCASE_INDEX_MIN = 3;

export const SHOWCASE_COPY = {
  forbidden:
    "La página de consultorios la maneja el titular, o un administrador o profesional con permiso de «Configuración». Secretaría y Facturación no tienen acceso.",
  support: "Aparecer en la página de consultorios lo decide el consultorio: soporte no lo prende ni lo apaga.",
  labelShort: `«Qué atienden» tiene que tener al menos ${SHOWCASE_LABEL_MIN} caracteres.`,
  labelLong: `«Qué atienden» puede tener hasta ${SHOWCASE_LABEL_MAX} caracteres.`,
  labelOneLine: "«Qué atienden» va en una sola línea.",
  invalid: "Revisá los datos.",
  notFound: "No encontramos ese consultorio. Volvé a la lista.",
  reasonShort: "Escribí un motivo (mínimo 3 caracteres).",
  reasonLong: "El motivo puede tener hasta 500 caracteres.",
} as const;

// ──────────────────────────────────────────────────────────────────────
// DTO público
// ──────────────────────────────────────────────────────────────────────

export const showcaseEntrySchema = z
  .object({
    slug: z.string(),
    name: z.string(),
    /** Iniciales del nombre: lo que se ve sin logo. */
    initials: z.string(),
    /** `/<slug>/logo?v=<ms>` (la ruta del logo sirve con la sede publicada o con el consultorio activo). */
    logoUrl: z.string().nullable(),
    /** «Qué atienden» (`showcaseLabel`) o el tipo de consultorio. */
    label: z.string(),
    city: z.string().nullable(),
    province: z.string().nullable(),
    /** `/<slug>` solo con la sede publicada (C-SIT13). */
    siteUrl: z.string().nullable(),
    /** `/c/<slug>/booking` solo con el turnero abierto. */
    bookingUrl: z.string().nullable(),
  })
  .strict();
export type ShowcaseEntry = z.infer<typeof showcaseEntrySchema>;

export const clinicShowcaseSchema = z
  .object({ version: z.literal(1), builtAt: z.string(), entries: z.array(showcaseEntrySchema) })
  .strict();
export type ClinicShowcase = z.infer<typeof clinicShowcaseSchema>;

// ──────────────────────────────────────────────────────────────────────
// Candidatos y armado
// ──────────────────────────────────────────────────────────────────────

/**
 * Lo que el loader resuelve por consultorio. Los booleanos los calcula el loader con las reglas de siempre (para no
 * duplicarlas acá): `blocked` = suspendido o dado de baja con el modo REAL (`isTenantBlocked(tenantAccessFor)`),
 * `sitePublished` = `sitePublishable` (C-SIT13), `turneroOpen` = `isPublicTurneroOpen`, `reservedOrInvalidSlug` =
 * slug sin forma de sede o tapado por una ruta fija (`RESERVED_SLUGS`).
 */
export type ShowcaseCandidate = {
  slug: string;
  name: string;
  vertical: string;
  listed: boolean;
  hidden: boolean;
  blocked: boolean;
  reservedOrInvalidSlug: boolean;
  sitePublished: boolean;
  turneroOpen: boolean;
  label: string | null;
  logoStorageKey: string | null;
  logoUpdatedAt: Date | null;
  city: string | null;
  province: string | null;
};

/** C-SIT17: prendido ∧ no oculto ∧ no bloqueado ∧ slug válido ∧ al menos un acceso (sitio o turnero). */
export function showcaseEligible(c: ShowcaseCandidate): boolean {
  return c.listed && !c.hidden && !c.blocked && !c.reservedOrInvalidSlug && (c.sitePublished || c.turneroOpen);
}

/** Flags de la tupla compacta. */
const F_SITE = 1;
const F_BOOKING = 2;

/**
 * Tupla del cache: `[slug, name, logoMs, label, vertical, city, province, flags]`. `logoMs` = 0 sin logo; `label`
 * null = el tipo de consultorio (se resuelve al expandir: un cambio del copy del tipo no pide rearmar el cache).
 */
export type CompactShowcaseRow = [string, string, number, string | null, string, string | null, string | null, number];
export type CompactShowcase = { version: 1; builtAt: string; rows: CompactShowcaseRow[] };

function clean(v: string | null | undefined): string | null {
  const t = (v ?? "").replace(/\s+/g, " ").trim();
  return t === "" ? null : t;
}

const collator = new Intl.Collator("es", { sensitivity: "base", numeric: true });

/** Arma la entrada del cache: solo los que entran, ordenados por nombre (sin acentos ni mayúsculas) y slug. */
export function assembleShowcase(cands: ReadonlyArray<ShowcaseCandidate>, now: Date): CompactShowcase {
  const rows: CompactShowcaseRow[] = cands
    .filter(showcaseEligible)
    .map((c): CompactShowcaseRow => [
      c.slug,
      clean(c.name) ?? c.slug,
      c.logoStorageKey && c.logoUpdatedAt ? c.logoUpdatedAt.getTime() : 0,
      clean(c.label)?.slice(0, SHOWCASE_LABEL_MAX) ?? null,
      c.vertical === "KINESIOLOGY" ? "K" : "G",
      clean(c.city),
      clean(c.province),
      (c.sitePublished ? F_SITE : 0) | (c.turneroOpen ? F_BOOKING : 0),
    ])
    .sort((a, b) => collator.compare(a[1], b[1]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return { version: 1, builtAt: now.toISOString(), rows };
}

/** Tupla → DTO cerrado (copia campo por campo). */
export function expandShowcase(c: CompactShowcase): ClinicShowcase {
  return {
    version: 1,
    builtAt: c.builtAt,
    entries: c.rows.map(([slug, name, logoMs, label, vertical, city, province, flags]) => {
      const s = encodeURIComponent(slug);
      return {
        slug,
        name,
        initials: personInitials(name),
        logoUrl: logoMs > 0 ? `/${s}/logo?v=${logoMs}` : null,
        label: label ?? showcaseDefaultLabel(vertical === "K" ? "KINESIOLOGY" : "GENERAL"),
        city,
        province,
        siteUrl: flags & F_SITE ? `/${s}` : null,
        bookingUrl: flags & F_BOOKING ? `/c/${s}/booking` : null,
      };
    }),
  };
}

/** Q-4: indexable (y en el sitemap) recién con `SHOWCASE_INDEX_MIN` consultorios. */
export function showcaseIndexable(sc: Pick<ClinicShowcase, "entries">): boolean {
  return sc.entries.length >= SHOWCASE_INDEX_MIN;
}

// ──────────────────────────────────────────────────────────────────────
// Buscador (isla de cliente)
// ──────────────────────────────────────────────────────────────────────

/** Minúsculas y sin acentos: «Córdoba» = «cordoba». */
export function normalizeShowcaseQuery(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** Filtra por texto (nombre, qué atiende, ciudad, provincia) y por «qué atiende» exacto (null = todos). */
export function filterShowcase<T extends Pick<ShowcaseEntry, "name" | "label" | "city" | "province">>(
  entries: ReadonlyArray<T>,
  query: string,
  label: string | null
): T[] {
  const q = normalizeShowcaseQuery(query);
  return entries.filter(
    (e) =>
      (label === null || e.label === label) &&
      (q === "" || normalizeShowcaseQuery([e.name, e.label, e.city ?? "", e.province ?? ""].join(" ")).includes(q))
  );
}

/** Opciones del filtro por tipo: los «qué atiende» presentes, sin repetir, en orden alfabético. */
export function showcaseLabels(entries: ReadonlyArray<Pick<ShowcaseEntry, "label">>): string[] {
  return [...new Set(entries.map((e) => e.label))].sort(collator.compare);
}

// ──────────────────────────────────────────────────────────────────────
// Entradas de las actions (consultorio y Plataforma)
// ──────────────────────────────────────────────────────────────────────

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/** «Qué atienden»: espejo de `TenantSite_showcaseLabel_check` (2..60 code points, una línea, sin controles). */
const ShowcaseLabel = z
  .string()
  .max(400, SHOWCASE_COPY.labelLong)
  .nullable()
  .optional()
  .transform((v) => {
    const t = (v ?? "").trim();
    return t === "" ? null : t;
  })
  .refine((v) => v === null || !/[\r\n]/.test(v), { message: SHOWCASE_COPY.labelOneLine })
  .refine((v) => v === null || !CONTROL.test(v), { message: SHOWCASE_COPY.labelOneLine })
  .refine((v) => v === null || [...v].length >= SHOWCASE_LABEL_MIN, { message: SHOWCASE_COPY.labelShort })
  .refine((v) => v === null || [...v].length <= SHOWCASE_LABEL_MAX, { message: SHOWCASE_COPY.labelLong });

/** `setShowcaseListing`: el consultorio sale del actor, nunca del input (`.strict()` rechaza un `tenantId`). */
export const ShowcaseListingInput = z.object({ listed: z.boolean(), label: ShowcaseLabel }).strict();
export type ShowcaseListingValues = z.input<typeof ShowcaseListingInput>;

const PlatformId = z.string().trim().min(1).max(64);
/** Mismo rango que `TenantSite_showcaseHidden_check` (btrim 3..500). */
const HideReason = z.string().trim().min(3, SHOWCASE_COPY.reasonShort).max(500, SHOWCASE_COPY.reasonLong);
export const ShowcaseHideInput = z.object({ tenantId: PlatformId, reason: HideReason }).strict();
export const ShowcaseShowInput = z.object({ tenantId: PlatformId }).strict();

/** Lo que pinta la tarjeta «Página de consultorios» de «Sitio web» (y devuelve `setShowcaseListing`). */
export type ShowcaseSettings = {
  listed: boolean;
  /** ISO de la última vez que se prendió (queda como rastro al apagar). */
  listedAt: string | null;
  label: string | null;
  /** Lo que se muestra con «Qué atienden» vacío. */
  defaultLabel: string;
  /** Moderación de Plataforma: el consultorio ve el motivo (§4.10). */
  hiddenAt: string | null;
  hiddenReason: string | null;
};

export function showcaseSettingsOf(
  row: {
    showcaseListed: boolean;
    showcaseListedAt: Date | null;
    showcaseLabel: string | null;
    showcaseHiddenAt: Date | null;
    showcaseHiddenReason: string | null;
  } | null,
  vertical: string
): ShowcaseSettings {
  return {
    listed: row?.showcaseListed ?? false,
    listedAt: row?.showcaseListedAt?.toISOString() ?? null,
    label: row?.showcaseLabel ?? null,
    defaultLabel: showcaseDefaultLabel(vertical),
    hiddenAt: row?.showcaseHiddenAt?.toISOString() ?? null,
    hiddenReason: row?.showcaseHiddenAt ? row.showcaseHiddenReason : null,
  };
}
