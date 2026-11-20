/**
 * [GA OFE-UP · diseño `wip-20/ga-c6-design.md` §3.5] Lógica pura del editor «Pago anual y oferta» de Plataforma ›
 * Precios: el estado de cada Drawer, el dirty-guard, la validación antes de enviar, el payload exacto de `updateOffer`
 * y los textos de los renglones y del historial.
 *
 * Por qué aparte del componente: el editor es `"use client"` y los tests (`[GA-OFE-UP2/3/6]`) afirman la validación y
 * el payload sin montar React. Client-safe: sin `next/*`, sin Prisma en runtime.
 *
 * - La validación es el espejo de `lib/platform-offer-schemas.ts` (que es la barrera real en el server): acá solo
 *   adelanta el error para que no haga falta un viaje.
 * - Plata (C-OFE8): el precio del Sitio sale de `MoneyInput` en centavos enteros y se manda así. El porcentaje y los
 *   días se escriben como texto y se mandan como enteros (nunca `Number()*100`: no hay plata en esos campos).
 * - La vista previa (C-OFE10) usa `offerPreviewRows`, que llama a la aritmética única de `lib/marketing/offer.ts`.
 */
import type { SaasPlan } from "@prisma/client";
import { formatARS } from "@/lib/format";
import { toARDateKey } from "@/lib/datetime-ar";
import { OFFER_LIMITS, isOfferDateKey, offerPreviewRows } from "@/lib/saas-offer-logic";
import type { OfferChangeKind, OfferPlan, OfferPreviewRow, OfferSettings } from "@/lib/saas-offer-types";

/** Qué edita un Drawer: un tipo, y para los días de prueba también el plan. */
export type OfferTarget =
  | { kind: Exclude<OfferChangeKind, "TRIAL_DAYS"> }
  | { kind: "TRIAL_DAYS"; plan: OfferPlan };

/** Estado de un Drawer. Cada tipo usa sus campos; los demás viajan con lo vigente y no se mandan. */
export type OfferFormState = {
  annualPublic: boolean;
  /** Texto del campo (entero de 0 a 50). */
  discountPct: string;
  launchEnabled: boolean;
  /** `YYYY-MM-DD` o "" (sin esa punta). */
  launchStartsOn: string;
  launchEndsOn: string;
  launchPlans: OfferPlan[];
  sitePriceCents: number | null;
  /** Texto del campo (entero de 0 a 90). */
  trialDays: string;
  effectiveFrom: string;
  note: string;
};

export const OFFER_PLAN_LABEL: Record<SaasPlan, string> = {
  LIBRE: "Libre",
  INDIVIDUAL: "Individual",
  CONSULTORIO: "Consultorio",
  CLINICA: "Clínica",
};

export const OFFER_KIND_LABEL: Record<OfferChangeKind, string> = {
  ANNUAL_PUBLIC: "Mostrar pago anual y oferta en el sitio",
  ANNUAL_DISCOUNT: "Descuento por pagar el año",
  LAUNCH_OFFER: "Oferta lanzamiento",
  SITE_PRICE: "Precio del Sitio",
  TRIAL_DAYS: "Días de prueba",
};

/** [GA-OFE-UP4] Aviso fijo del Drawer de la etapa (§3.5): el pago del año todavía no se cobra solo. */
export const ANNUAL_PUBLIC_NOTICE =
  "Con esto prendido, la página de precios y la home muestran el precio pagando el año, el interruptor «Pagar mensual», la oferta lanzamiento y los niveles del Sitio con su precio. El pago del año todavía no se cobra solo: lo cobrás a mano (transferencia y pago manual en Facturación) y le otorgás el Sitio desde el consultorio.";

export const LAUNCH_HELP = "Pagando el año al empezar en estos planes, el Sitio va bonificado. Sin fechas rige mientras esté prendida.";

export const TRIAL_HELP =
  "Vale para las altas nuevas desde el sitio. No cambia las pruebas que ya están corriendo. En el alta que hacés vos desde Consultorios, los días se eligen en ese formulario.";

/** «Consultorio y Clínica», «Individual, Consultorio y Clínica». */
export function joinPlans(plans: readonly SaasPlan[]): string {
  const labels = plans.map((p) => OFFER_PLAN_LABEL[p]);
  if (labels.length <= 1) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} y ${labels[labels.length - 1]}`;
}

/** `YYYY-MM-DD` → «21/11/2026» sin pasar por la zona del host (es un día, no un instante). */
export function dayText(key: string): string {
  const [y, m, d] = key.split("-");
  return `${d}/${m}/${y}`;
}

export function annualPublicText(on: boolean): string {
  return on ? "Prendido · el sitio muestra el precio pagando el año" : "Apagado · el sitio muestra los precios por mes";
}

export function discountText(pct: number): string {
  return `${pct} %`;
}

export function sitePriceText(cents: number): string {
  return `${formatARS(cents)} por única vez`;
}

export function launchText(l: { enabled: boolean; startsOn: string | null; endsOn: string | null; plans: readonly SaasPlan[] }): string {
  if (!l.enabled) return "Apagada";
  const plans = l.plans.length ? joinPlans(l.plans) : "sin planes";
  const from = l.startsOn ? ` · desde el ${dayText(l.startsOn)}` : "";
  const to = l.endsOn ? ` · hasta el ${dayText(l.endsOn)}` : " · sin fecha de fin";
  return `Prendida · ${plans}${from}${to}`;
}

export function trialDaysText(days: number): string {
  if (days === 0) return "Sin prueba";
  return days === 1 ? "1 día" : `${days} días`;
}

/** «Individual 30 · Consultorio 0 · Clínica 0». */
export function trialSummaryText(rows: OfferSettings["trialDays"]): string {
  return rows.map((r) => `${r.label} ${r.trialDays}`).join(" · ");
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/**
 * El valor de un tipo, leído de un objeto con las columnas de su tipo (un `OfferChangeInput` o el JSON `previous` del
 * historial). `"—"` si no cierra (una fila vieja o un `previous` vacío).
 */
export function offerValueText(kind: OfferChangeKind, v: Record<string, unknown> | null | undefined): string {
  if (!v) return "—";
  switch (kind) {
    case "ANNUAL_PUBLIC":
      return typeof v.annualPublic === "boolean" ? (v.annualPublic ? "Prendido" : "Apagado") : "—";
    case "ANNUAL_DISCOUNT": {
      const p = num(v.annualDiscountPct);
      return p === null ? "—" : discountText(p);
    }
    case "SITE_PRICE": {
      const c = num(v.sitePriceCents);
      return c === null ? "—" : formatARS(c);
    }
    case "TRIAL_DAYS": {
      const d = num(v.trialDays);
      return d === null ? "—" : trialDaysText(d);
    }
    case "LAUNCH_OFFER": {
      if (typeof v.launchEnabled !== "boolean") return "—";
      const plans = Array.isArray(v.launchPlans)
        ? (v.launchPlans.filter((p) => typeof p === "string" && p in OFFER_PLAN_LABEL) as SaasPlan[])
        : [];
      return launchText({ enabled: v.launchEnabled, startsOn: str(v.launchStartsOn), endsOn: str(v.launchEndsOn), plans });
    }
  }
}

/** El estado inicial de un Drawer: lo vigente, «rige desde» hoy (día AR) y la nota vacía. */
export function offerFormFor(target: OfferTarget, s: OfferSettings, now: Date): OfferFormState {
  const trial = target.kind === "TRIAL_DAYS" ? s.trialDays.find((r) => r.plan === target.plan) : undefined;
  return {
    annualPublic: s.current.annualPublic,
    discountPct: String(s.current.annualDiscountPct),
    launchEnabled: s.current.launch.enabled,
    launchStartsOn: s.current.launch.startsOn ?? "",
    launchEndsOn: s.current.launch.endsOn ?? "",
    launchPlans: [...s.current.launch.plans],
    sitePriceCents: s.current.sitePriceCents,
    trialDays: String(trial?.trialDays ?? 0),
    effectiveFrom: toARDateKey(now),
    note: "",
  };
}

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** [GA-OFE-UP5] ¿Hay algo para perder al cerrar? Solo cuentan los campos del tipo, la vigencia y la nota. */
export function isOfferFormDirty(target: OfferTarget, s: OfferFormState, base: OfferFormState): boolean {
  if (s.effectiveFrom !== base.effectiveFrom || s.note.trim() !== "") return true;
  switch (target.kind) {
    case "ANNUAL_PUBLIC":
      return s.annualPublic !== base.annualPublic;
    case "ANNUAL_DISCOUNT":
      return s.discountPct.trim() !== base.discountPct;
    case "SITE_PRICE":
      return s.sitePriceCents !== base.sitePriceCents;
    case "TRIAL_DAYS":
      return s.trialDays.trim() !== base.trialDays;
    case "LAUNCH_OFFER":
      return (
        s.launchEnabled !== base.launchEnabled ||
        s.launchStartsOn !== base.launchStartsOn ||
        s.launchEndsOn !== base.launchEndsOn ||
        !sameSet(s.launchPlans, base.launchPlans)
      );
  }
}

/** Entero de un campo de texto, o `null` si no es un entero escrito tal cual («15», no «15,5» ni «1e1»). */
export function parseWholeNumber(text: string): number | null {
  const t = text.trim();
  return /^\d{1,3}$/.test(t) ? Number.parseInt(t, 10) : null;
}

/** [GA-OFE-UP3] Errores por campo antes de enviar (espejo de `parseOfferUpdate`). Vacío = se puede enviar. */
export function validateOfferForm(target: OfferTarget, s: OfferFormState): Record<string, string> {
  const e: Record<string, string> = {};
  switch (target.kind) {
    case "ANNUAL_DISCOUNT": {
      const p = parseWholeNumber(s.discountPct);
      if (p === null || p > OFFER_LIMITS.maxDiscountPct) e.annualDiscountPct = `Un número entero de 0 a ${OFFER_LIMITS.maxDiscountPct}.`;
      break;
    }
    case "SITE_PRICE":
      if (s.sitePriceCents == null || s.sitePriceCents <= 0) e.sitePriceCents = "Ingresá el precio del Sitio.";
      else if (s.sitePriceCents > OFFER_LIMITS.maxSitePriceCents) e.sitePriceCents = "Hasta $ 20.000.000.";
      break;
    case "TRIAL_DAYS": {
      const d = parseWholeNumber(s.trialDays);
      if (d === null || d > OFFER_LIMITS.maxTrialDays) e.trialDays = `Un número entero de 0 a ${OFFER_LIMITS.maxTrialDays}.`;
      break;
    }
    case "LAUNCH_OFFER":
      if (s.launchStartsOn && !isOfferDateKey(s.launchStartsOn)) e.launchStartsOn = "Fecha inválida.";
      if (s.launchEndsOn && !isOfferDateKey(s.launchEndsOn)) e.launchEndsOn = "Fecha inválida.";
      if (s.launchEnabled && s.launchPlans.length === 0) e.launchPlans = "Elegí al menos un plan.";
      if (!e.launchStartsOn && !e.launchEndsOn && s.launchStartsOn && s.launchEndsOn && s.launchEndsOn < s.launchStartsOn) {
        e.launchEndsOn = "«Hasta» no puede ser antes de «Desde».";
      }
      break;
    case "ANNUAL_PUBLIC":
      break;
  }
  if (!isOfferDateKey(s.effectiveFrom)) e.effectiveFrom = "Elegí desde qué día rige.";
  if (s.note.length > OFFER_LIMITS.maxNote) e.note = `La nota puede tener hasta ${OFFER_LIMITS.maxNote} caracteres.`;
  return e;
}

const PLAN_ORDER: readonly OfferPlan[] = ["INDIVIDUAL", "CONSULTORIO", "CLINICA"];

/**
 * [GA-OFE-UP6] El payload exacto de `updateOffer` (unión por `kind`, `.strict()` en el server: solo las claves del tipo).
 * Llamar solo con `validateOfferForm` vacío.
 */
export function buildOfferPayload(target: OfferTarget, s: OfferFormState): Record<string, unknown> {
  const common = { effectiveFrom: s.effectiveFrom, note: s.note.trim() ? s.note.trim() : null };
  switch (target.kind) {
    case "ANNUAL_PUBLIC":
      return { kind: target.kind, annualPublic: s.annualPublic, ...common };
    case "ANNUAL_DISCOUNT":
      return { kind: target.kind, annualDiscountPct: parseWholeNumber(s.discountPct), ...common };
    case "SITE_PRICE":
      return { kind: target.kind, sitePriceCents: s.sitePriceCents, ...common };
    case "TRIAL_DAYS":
      return { kind: target.kind, plan: target.plan, trialDays: parseWholeNumber(s.trialDays), ...common };
    case "LAUNCH_OFFER":
      return {
        kind: target.kind,
        launchEnabled: s.launchEnabled,
        launchStartsOn: s.launchStartsOn || null,
        launchEndsOn: s.launchEndsOn || null,
        launchPlans: PLAN_ORDER.filter((p) => s.launchPlans.includes(p)),
        ...common,
      };
  }
}

/** Lo que muestra el Drawer como «nuevo» para la confirmación: el mismo texto que el renglón. */
export function formValueText(target: OfferTarget, s: OfferFormState): string {
  const p = buildOfferPayload(target, s);
  return offerValueText(target.kind, p);
}

/** [GA-OFE-UP2] Vista previa del descuento: `null` mientras el porcentaje no es válido (no se muestra una cuenta a medias). */
export function previewFor(listPrices: OfferSettings["listPrices"], discountText: string): OfferPreviewRow[] | null {
  const p = parseWholeNumber(discountText);
  if (p === null || p > OFFER_LIMITS.maxDiscountPct) return null;
  return offerPreviewRows(listPrices, p);
}

export function confirmMessage(target: OfferTarget, before: string, after: string, effectiveFrom: string, now: Date): string {
  const when = effectiveFrom <= toARDateKey(now) ? "desde hoy" : `desde el ${dayText(effectiveFrom)}`;
  const tail =
    target.kind === "TRIAL_DAYS"
      ? " No cambia las pruebas que ya están corriendo."
      : " Cambiar la oferta no manda mails a los consultorios.";
  return `${before} → ${after}, ${when}.${tail}`;
}

export function offerTargetTitle(target: OfferTarget): string {
  return target.kind === "TRIAL_DAYS" ? `Días de prueba de ${OFFER_PLAN_LABEL[target.plan]}` : OFFER_KIND_LABEL[target.kind];
}
