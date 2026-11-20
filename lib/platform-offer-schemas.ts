/**
 * [GA OFE · diseño §3.4, C-OFE8] Entrada de `updateOffer` (Plataforma › Precios, «Pago anual y oferta»). Fuera del
 * archivo `"use server"` (que exporta solo async): lo importan la action, el editor y los tests.
 *
 * Es el espejo de los CHECK de M41 (`SaasOfferChange_shape_check`) y un poco más estricto donde la base deja pasar algo
 * que no tiene sentido publicar: el Sitio a $ 0 (la base lo admite para un futuro «gratis»; el formulario no) y los
 * días de prueba de Libre (no tiene alta propia). Cada tipo es `.strict()`: un campo de otro tipo es un error, no se
 * descarta en silencio (C-OFE2: cada fila lleva sus columnas y ninguna otra).
 *
 * Plata: el precio del Sitio entra en centavos enteros (lo que entrega `MoneyInput`) o como texto en pesos con
 * `parseARS`. Nunca `Number() * 100` (AGENTS §4).
 */
import { z } from "zod";
import { parseARS } from "@/lib/format";
import type { OfferChangeInput } from "@/lib/saas-offer-types";
import { OFFER_LIMITS, OFFER_PLANS, isOfferDateKey } from "@/lib/saas-offer-logic";

const OFFER_PLAN = z.enum(OFFER_PLANS as unknown as ["INDIVIDUAL", "CONSULTORIO", "CLINICA"]);
const DATE_KEY = z.string().refine(isOfferDateKey, "Fecha inválida");
/** Fecha opcional de la oferta: "" o null = sin esa punta. */
const OPTIONAL_DAY = z
  .union([z.literal(""), z.null(), DATE_KEY])
  .optional()
  .transform((v) => (v ? v : null));
const NOTE = z
  .string()
  .trim()
  .max(OFFER_LIMITS.maxNote, `Hasta ${OFFER_LIMITS.maxNote} caracteres`)
  .optional()
  .nullable()
  .transform((v) => (v ? v : null));

const SITE_PRICE = z.preprocess(
  (v) => (typeof v === "string" ? parseARS(v) : v),
  z
    .number({ invalid_type_error: "Monto inválido" })
    .int("Monto inválido")
    .positive("El precio tiene que ser mayor que $ 0")
    .max(OFFER_LIMITS.maxSitePriceCents, "Hasta $ 20.000.000")
);

const common = { effectiveFrom: DATE_KEY, note: NOTE };

const OfferUpdateSchema = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("ANNUAL_PUBLIC"), annualPublic: z.boolean(), ...common }).strict(),
    z
      .object({
        kind: z.literal("ANNUAL_DISCOUNT"),
        annualDiscountPct: z.number().int("Tiene que ser un número entero").min(0).max(OFFER_LIMITS.maxDiscountPct, "Hasta 50 %"),
        ...common,
      })
      .strict(),
    z.object({ kind: z.literal("SITE_PRICE"), sitePriceCents: SITE_PRICE, ...common }).strict(),
    z
      .object({
        kind: z.literal("LAUNCH_OFFER"),
        launchEnabled: z.boolean(),
        launchStartsOn: OPTIONAL_DAY,
        launchEndsOn: OPTIONAL_DAY,
        launchPlans: z.array(OFFER_PLAN).max(OFFER_PLANS.length),
        ...common,
      })
      .strict(),
    z
      .object({
        kind: z.literal("TRIAL_DAYS"),
        plan: OFFER_PLAN,
        trialDays: z.number().int("Tiene que ser un número entero").min(0).max(OFFER_LIMITS.maxTrialDays, "Hasta 90 días"),
        ...common,
      })
      .strict(),
  ])
  .superRefine((v, ctx) => {
    if (v.kind !== "LAUNCH_OFFER") return;
    if (new Set(v.launchPlans).size !== v.launchPlans.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["launchPlans"], message: "Hay un plan repetido" });
    }
    if (v.launchEnabled && v.launchPlans.length === 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["launchPlans"], message: "Elegí al menos un plan" });
    }
    if (v.launchStartsOn && v.launchEndsOn && v.launchEndsOn < v.launchStartsOn) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["launchEndsOn"], message: "«Hasta» no puede ser antes de «Desde»" });
    }
  });

export type OfferUpdate = { input: OfferChangeInput; effectiveFrom: string; note: string | null };

export type OfferUpdateParse =
  | { ok: true; data: OfferUpdate }
  | { ok: false; error: string; fieldErrors: Record<string, string[]> };

export function parseOfferUpdate(raw: unknown): OfferUpdateParse {
  const parsed = OfferUpdateSchema.safeParse(raw);
  if (!parsed.success) {
    const fieldErrors: Record<string, string[]> = {};
    for (const issue of parsed.error.issues) {
      const k = issue.path.join(".") || "_";
      (fieldErrors[k] ??= []).push(issue.message);
    }
    return { ok: false, error: "Datos inválidos", fieldErrors };
  }
  const { effectiveFrom, note, ...rest } = parsed.data;
  return { ok: true, data: { input: rest as OfferChangeInput, effectiveFrom, note } };
}
