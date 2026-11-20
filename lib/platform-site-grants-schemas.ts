/**
 * GA · SIT-G (corrida 6, W1b): entrada de las actions de Plataforma sobre los otorgamientos del Sitio
 * (`lib/platform-site-grants.ts`). PURO: zod y fechas por clave, sin Prisma ni reloj.
 *
 * Es el espejo estricto de los CHECK de M42 sobre `TenantSiteGrant` (y un poco más estricto, porque el canal service
 * de Plataforma saltea la RLS y el error de la base llega como 500 en lugar de un mensaje):
 *   - `TenantSiteGrant_amount_check`: el monto va solo con `PURCHASE`. Además acá es OBLIGATORIO y > 0: una «compra»
 *     de $ 0 es una cortesía (`PLATFORM`), y el monto es lo que BIL reconoce después (SIT-D §7.2).
 *   - `TenantSiteGrant_permanent_check`: lo comprado no vence (sin fecha de fin).
 *   - `TenantSiteGrant_revoked_check`: motivo de 3 a 500.
 *   - `LEGACY` no se otorga: solo lo crea el backfill de M42 (D-GA-5).
 * El monto entra como TEXTO en pesos y pasa por `parseARS` (AGENTS §4: nunca `Number() * 100`).
 *
 * Fechas: el «hasta» de Plataforma es un día AR INCLUSIVO (`YYYY-MM-DD`, «sigue hasta el 30/6»). En la base `endsAt`
 * es EXCLUSIVO (`lib/site-tier.ts#grantLive`: `now < endsAt`), así que `endsAt` = 00:00 AR del día siguiente. AR no
 * tiene horario de verano: el offset fijo (`AR_OFFSET`) no depende del TZ del host.
 */
import { z } from "zod";
import { parseARS } from "@/lib/format";
import { AR_OFFSET, toARDateKey } from "@/lib/datetime-ar";
import { addDaysKey, type SiteTierStatus } from "@/lib/site-tier";

/** Lo que Plataforma puede otorgar a mano. `LEGACY` queda afuera (solo el backfill de M42). */
export const GRANTABLE_SITE_SOURCES = ["PLATFORM", "PURCHASE", "ANNUAL_BONUS"] as const;
export type GrantableSiteSource = (typeof GRANTABLE_SITE_SOURCES)[number];

export const SITE_GRANT_REASON_MIN = 3;
export const SITE_GRANT_REASON_MAX = 500;
export const SITE_GRANT_NOTE_MAX = 500;
/** Techo del monto de una compra registrada a mano ($ 20.000.000, el mismo tope que el precio del Sitio en OFE). */
export const SITE_GRANT_AMOUNT_MAX_CENTS = 2_000_000_000;

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** Día calendario real (`2027-02-30` no). */
function isRealDayKey(k: string): boolean {
  if (!DAY_KEY.test(k)) return false;
  const [y, m, d] = k.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** `YYYY-MM-DD` (último día AR en que sigue) → `endsAt` exclusivo = 00:00 AR del día siguiente. */
export function endsOnToEndsAt(endsOn: string): Date {
  return new Date(`${addDaysKey(endsOn, 1)}T00:00:00${AR_OFFSET}`);
}

/** Inversa de `endsOnToEndsAt`: el último día AR vivo de un otorgamiento con fin (lo que muestra la tarjeta). */
export function lastDayOfGrant(endsAt: Date): string {
  return toARDateKey(new Date(endsAt.getTime() - 1));
}

const id = z.string().trim().min(1).max(100);
/** "" / null / ausente = sin fecha. */
const optionalDay = z
  .union([z.string(), z.null()])
  .optional()
  .transform((v) => (v == null || v.trim() === "" ? null : v.trim()))
  .refine((v) => v === null || isRealDayKey(v), { message: "Elegí una fecha válida." });
const optionalNote = z
  .union([z.string(), z.null()])
  .optional()
  .transform((v) => (v == null || v.trim() === "" ? null : v.trim()))
  .refine((v) => v === null || v.length <= SITE_GRANT_NOTE_MAX, { message: `La nota admite hasta ${SITE_GRANT_NOTE_MAX} caracteres.` });

const GrantSiteRaw = z
  .object({
    tenantId: id,
    source: z.enum(GRANTABLE_SITE_SOURCES),
    endsOn: optionalDay,
    /** Texto en pesos («149.000»). Solo con `PURCHASE`. */
    amount: z.union([z.string(), z.null()]).optional(),
    note: optionalNote,
  })
  .strict();

export type GrantSiteInput = {
  tenantId: string;
  source: GrantableSiteSource;
  endsOn: string | null;
  amountCents: number | null;
  note: string | null;
};

export type Parsed<T> = { ok: true; data: T } | { ok: false; error: string; fieldErrors: Record<string, string[]> };

function fail<T>(field: string, msg: string): Parsed<T> {
  return { ok: false, error: msg, fieldErrors: { [field]: [msg] } };
}

function fromZod<T>(err: z.ZodError): Parsed<T> {
  const fieldErrors: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(err.flatten().fieldErrors)) if (v && v.length) fieldErrors[k] = v as string[];
  const first = Object.values(fieldErrors)[0]?.[0];
  return { ok: false, error: first ?? "Datos inválidos", fieldErrors };
}

export function parseGrantSite(raw: unknown): Parsed<GrantSiteInput> {
  const p = GrantSiteRaw.safeParse(raw);
  if (!p.success) return fromZod(p.error);
  const { tenantId, source, endsOn, amount, note } = p.data;
  const amountText = typeof amount === "string" ? amount.trim() : "";

  if (source === "PURCHASE") {
    if (endsOn !== null) return fail("endsOn", "Lo comprado no vence: no lleva fecha de fin.");
    if (amountText === "") return fail("amount", "Cargá el monto que pagó.");
    const cents = parseARS(amountText);
    if (cents === null || !Number.isSafeInteger(cents) || cents <= 0 || cents > SITE_GRANT_AMOUNT_MAX_CENTS) {
      return fail("amount", "El monto tiene que ser mayor que $ 0.");
    }
    return { ok: true, data: { tenantId, source, endsOn: null, amountCents: cents, note } };
  }
  if (amountText !== "") return fail("amount", "El monto va solo en una compra.");
  return { ok: true, data: { tenantId, source, endsOn, amountCents: null, note } };
}

const GrantRef = {
  tenantId: id,
  grantId: id,
  /** CAS sobre `TenantSiteGrant.updatedAt` (otro superadmin pudo cambiarlo en el medio). */
  expectedUpdatedAt: z.string().datetime({ offset: true }),
};

const SiteGrantEndRaw = z.object({ ...GrantRef, endsOn: optionalDay }).strict();
export type SiteGrantEndInput = { tenantId: string; grantId: string; expectedUpdatedAt: string; endsOn: string | null };

/** Poner (`endsOn`) o quitar (`null`) la fecha de fin. */
export function parseSiteGrantEnd(raw: unknown): Parsed<SiteGrantEndInput> {
  if (raw && typeof raw === "object" && !("endsOn" in raw)) return fail("endsOn", "Falta la fecha de fin (o null para quitarla).");
  const p = SiteGrantEndRaw.safeParse(raw);
  if (!p.success) return fromZod(p.error);
  return { ok: true, data: p.data };
}

const SiteGrantRevokeRaw = z
  .object({
    ...GrantRef,
    reason: z
      .string()
      .transform((v) => v.trim())
      .refine((v) => v.length >= SITE_GRANT_REASON_MIN && v.length <= SITE_GRANT_REASON_MAX, {
        message: `Escribí el motivo (de ${SITE_GRANT_REASON_MIN} a ${SITE_GRANT_REASON_MAX} caracteres).`,
      }),
  })
  .strict();
export type SiteGrantRevokeInput = { tenantId: string; grantId: string; expectedUpdatedAt: string; reason: string };

export function parseSiteGrantRevoke(raw: unknown): Parsed<SiteGrantRevokeInput> {
  const p = SiteGrantRevokeRaw.safeParse(raw);
  if (!p.success) return fromZod(p.error);
  return { ok: true, data: p.data };
}

// ─── DTO de la tarjeta «Sitio web» de Plataforma (lo devuelve `getTenantSiteGrants`) ───

export type TenantSiteGrantDTO = {
  id: string;
  source: string;
  startsAt: string;
  /** Último día AR en que sigue (inclusivo). null = sin fecha de fin. */
  endsOn: string | null;
  endsReason: string | null;
  revokedAt: string | null;
  revokedReason: string | null;
  amountCents: number | null;
  note: string | null;
  grantedByUserId: string | null;
  revokedByUserId: string | null;
  /** Sello para el CAS de «poner o quitar la fecha» y «Revocar». */
  updatedAt: string;
};

export type TenantSiteGrantsView = {
  tenant: { id: string; name: string; slug: string };
  status: SiteTierStatus;
  grants: TenantSiteGrantDTO[];
};
