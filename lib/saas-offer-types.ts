/**
 * [GA OFE · plan «GA» §5.9, M41] Tipos de la oferta editable desde Plataforma › Precios. Solo tipos (client-safe).
 *
 * - `OfferConfigRow`: la fila vigente de `SaasOfferConfig` tal como llega de Prisma (las columnas `DATE` llegan como
 *   medianoche UTC: se leen con `dbDateKey`, nunca con `toARDateKey`).
 * - `OfferChangeInput`: un cambio, por TIPO (unión discriminada por `kind`). Cada tipo lleva sus columnas y ninguna otra:
 *   es el espejo del CHECK `SaasOfferChange_shape_check`. Las fechas de la oferta van como día de Argentina `YYYY-MM-DD`.
 * - `PublicOffer`: lo que consumen `/precios`, la home y la app (C-OFE1).
 */
import type { SaasPlan } from "@prisma/client";
import type { MarketingOffer, PricingStage } from "@/lib/marketing/offer";

export type OfferChangeKind = "ANNUAL_DISCOUNT" | "SITE_PRICE" | "ANNUAL_PUBLIC" | "LAUNCH_OFFER" | "TRIAL_DAYS";

/** Planes que se pueden marcar en la oferta lanzamiento y a los que se les editan los días de prueba (Libre nunca). */
export type OfferPlan = Exclude<SaasPlan, "LIBRE">;

export type OfferConfigRow = {
  annualDiscountPct: number;
  sitePriceCents: number;
  annualPublic: boolean;
  launchEnabled: boolean;
  launchStartsOn: Date | null;
  launchEndsOn: Date | null;
  /** TEXT[] en la base: un texto que no es un plan se descarta al publicar. */
  launchPlans: readonly string[];
};

export type OfferChangeInput =
  | { kind: "ANNUAL_DISCOUNT"; annualDiscountPct: number }
  | { kind: "SITE_PRICE"; sitePriceCents: number }
  | { kind: "ANNUAL_PUBLIC"; annualPublic: boolean }
  | {
      kind: "LAUNCH_OFFER";
      launchEnabled: boolean;
      launchStartsOn: string | null;
      launchEndsOn: string | null;
      launchPlans: readonly OfferPlan[];
    }
  | { kind: "TRIAL_DAYS"; plan: OfferPlan; trialDays: number };

export type PublicOffer = { offer: MarketingOffer; stage: PricingStage };

/** Un cambio pendiente (todavía no aplicado) de un tipo (y plan). */
export type OfferPendingChange = { changeId: string; value: OfferChangeInput; effectiveFrom: string };

export type OfferPreviewRow = {
  plan: SaasPlan;
  label: string;
  monthlyCents: number;
  annualTotalCents: number;
  monthlyEquivalentCents: number;
  savingsCents: number;
};

/** `getOfferSettings()` (Plataforma › Precios, sección «Pago anual y oferta»). */
export type OfferSettings = {
  current: {
    annualDiscountPct: number;
    sitePriceCents: number;
    annualPublic: boolean;
    launch: { enabled: boolean; startsOn: string | null; endsOn: string | null; plans: OfferPlan[] };
  };
  /** El próximo cambio pendiente de cada tipo (sin TRIAL_DAYS: va por plan en `trialDays`). */
  pending: Record<Exclude<OfferChangeKind, "TRIAL_DAYS">, OfferPendingChange | null>;
  trialDays: Array<{ plan: OfferPlan; label: string; trialDays: number; pending: OfferPendingChange | null }>;
  /** Precios de lista vigentes, para la vista previa del descuento. */
  listPrices: Array<{ plan: SaasPlan; label: string; priceCents: number | null }>;
  updatedAt: string;
};

export type OfferHistoryRow = {
  id: string;
  kind: OfferChangeKind;
  plan: SaasPlan | null;
  /** El valor nuevo, leído por `kind` (C-OFE2). `null` = fila que no se pudo leer (no debería pasar: CHECK de forma). */
  value: OfferChangeInput | null;
  /** Lo que regía al programarlo (mismas claves que las columnas de su tipo). */
  previous: Record<string, unknown> | null;
  effectiveFrom: string;
  appliedAt: string | null;
  note: string | null;
  createdAt: string;
  createdByEmail: string | null;
};
