/**
 * GA WA2 LEGC-K (decisión 7 de Martin, 24-nov; diseño `wip-20/ga-wa2-design.md` §E) · Contenido de `/condiciones`.
 *
 * Puro: recibe el catálogo público (`getPublicPlanCatalog`), la oferta pública (`getPublicOffer`), la fecha de hoy en
 * Argentina y el modo de cobro, y arma las secciones. NINGÚN precio, día de prueba ni fecha de la oferta está escrito
 * acá: todo sale de Plataforma › Precios. Lo usa la página (`conditions-page.tsx`) y lo afirma el test `[GA-LEGC-*]`
 * sin montar la página.
 *
 * Reglas del copy (guard `public-claims`): solo lo que el producto hace hoy, con su evidencia al lado. Los párrafos
 * que tiene que revisar el abogado llevan `// LEG-ABOGADO:` con la pregunta de `.docs/LEGALES-ABOGADO.md` (A19-A21).
 *
 * Qué NO dice y por qué:
 *   - No discrimina el IVA ni nombra el tipo de factura (D-GA-1: Martin es monotributista; el tipo de comprobante y el
 *     tope del monotributo los confirma el contador antes de decir nada más).
 *   - No promete plazos de respuesta ni de reintegro en días: no hay un proceso que los mida (el ticket entra a
 *     Plataforma › Tickets y lo atiende una persona).
 *   - En la etapa «lista» (Plataforma › Precios, «Mostrar pago anual y oferta» apagado) no habla del pago anual ni de la
 *     oferta lanzamiento: no se ofrecen, igual que en `/precios` (C-OFE1).
 */
import type { SaasBillingMode } from "@/lib/env";
import { formatARS } from "@/lib/format";
import {
  annualMonthlyEquivalentCents,
  annualTotalCents,
  isLaunchOfferOn,
  offerForStage,
  type MarketingOffer,
  type PricingStage,
} from "@/lib/marketing/offer";
import type { PublicPlan } from "@/lib/saas-plans-public";
import { uniformTrialDays } from "@/lib/saas-offer-logic";
import { LEGAL_REQUEST_HREF, LEGAL_REQUEST_LABEL } from "@/lib/support-ticket-sources";

const NBSP = " ";

export type ConditionsInput = {
  plans: readonly PublicPlan[];
  offer: MarketingOffer;
  stage: PricingStage;
  /** Hoy en Argentina, `YYYY-MM-DD` (`toARDateKey`). Decide si la oferta lanzamiento rige. */
  today: string;
  billingMode: SaasBillingMode;
  entity: { name: string | null; cuit: string | null; address: string | null };
};

/** Una fila de la tabla de precios. `annual` solo en la etapa «anual» con descuento. */
export type ConditionsPriceRow = {
  plan: string;
  monthly: string;
  annual: { total: string; equivalent: string } | null;
};

export type ConditionsLink = { href: string; label: string };

export type ConditionsSection = {
  id: string;
  title: string;
  paragraphs: string[];
  /** Solo «Precios». */
  prices?: ConditionsPriceRow[];
  /** Botones al pie de la sección (arrepentimiento, baja). */
  actions?: ConditionsLink[];
};

export type ConditionsModel = {
  sections: ConditionsSection[];
  /** «Razón social · CUIT … · domicilio» si está cargado (`LEGAL_ENTITY`); si no, null (nunca un dato inventado). */
  entityLine: string | null;
};

const MONTHS = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
];

/** `2027-03-31` → «31 de marzo de 2027». Del texto de la clave, sin armar un `Date` (sin zona horaria en juego). */
export function longDateOfKey(key: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) throw new RangeError(`[condiciones] fecha inválida: ${key}`);
  const month = MONTHS[Number(m[2]) - 1];
  if (!month) throw new RangeError(`[condiciones] mes inválido: ${key}`);
  return `${Number(m[3])} de ${month} de ${m[1]}`;
}

/** «Consultorio y Clínica», «Individual, Consultorio y Clínica». */
function joinY(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} y ${items[items.length - 1]}`;
}

export const WITHDRAWAL_ACTION: ConditionsLink = { href: LEGAL_REQUEST_HREF.WITHDRAWAL, label: LEGAL_REQUEST_LABEL.WITHDRAWAL };
export const CANCELLATION_ACTION: ConditionsLink = {
  href: LEGAL_REQUEST_HREF.CANCELLATION,
  label: LEGAL_REQUEST_LABEL.CANCELLATION,
};

export function buildConditions(input: ConditionsInput): ConditionsModel {
  const offer = offerForStage(input.offer, input.stage);
  const annual = input.stage === "anual";
  const pct = offer.annualDiscountPct;
  const paid = input.plans.filter((p) => p.plan !== "LIBRE");
  const priced = paid.filter((p) => p.priceCents !== null);
  const sections: ConditionsSection[] = [];

  // ── Precios ──────────────────────────────────────────────────────────────
  const prices: ConditionsPriceRow[] = priced.map((p) => ({
    plan: p.label,
    monthly: formatARS(p.priceCents!),
    annual:
      annual && pct > 0
        ? {
            total: formatARS(annualTotalCents(p.priceCents!, pct)),
            equivalent: formatARS(annualMonthlyEquivalentCents(p.priceCents!, pct)),
          }
        : null,
  }));
  const priceParagraphs: string[] = [];
  if (prices.length > 0) {
    // LEG-ABOGADO: A19 · precio final sin IVA discriminado (D-GA-1, monotributo); falta confirmar con el contador si
    // corresponde informar también el «precio sin impuestos nacionales».
    priceParagraphs.push(
      "Son precios finales, en pesos argentinos, por consultorio. No discriminamos el IVA. El precio de cada plan es el que está publicado el día en que lo contratás."
    );
  } else {
    priceParagraphs.push("En este momento no pudimos cargar los precios. Los ves en la página de precios o escribinos y te los pasamos.");
  }
  if (input.plans.some((p) => p.plan === "LIBRE")) {
    priceParagraphs.push("El plan Libre es a medida: el precio lo acordamos con cada consultorio según los usuarios y los cupos que necesita.");
  }
  sections.push({ id: "precios", title: "Precios", paragraphs: priceParagraphs, prices });

  // ── Pago anual ───────────────────────────────────────────────────────────
  if (annual && pct > 0 && prices.length > 0) {
    sections.push({
      id: "pago-anual",
      title: "Pago anual",
      paragraphs: [
        `Si pagás el año por adelantado, tenés ${pct}${NBSP}% de descuento sobre el precio mensual: pagás los doce meses en un solo pago. En la tabla de arriba están el total del año y lo que equivale por mes.`,
        // LEG-ABOGADO: A19 · hasta BIL (M43) el año no se cobra desde la app: se coordina por ticket.
        "Mientras el cobro del año no esté disponible desde la app, el pago anual se coordina con nuestro equipo: escribinos desde la página de contacto y te pasamos cómo pagarlo.",
      ],
    });
  }

  // ── Prueba gratis ────────────────────────────────────────────────────────
  const uniform = uniformTrialDays(input.plans);
  const withTrial = paid.filter((p) => Number.isInteger(p.trialDays) && p.trialDays > 0);
  if (uniform !== null || withTrial.length > 0) {
    const first =
      uniform !== null
        ? `Los planes ${joinY(paid.map((p) => p.label))} arrancan con ${uniform} días de prueba gratis.`
        : `Días de prueba gratis: ${withTrial.map((p) => `${p.label}, ${p.trialDays}`).join("; ")}.`;
    sections.push({
      id: "prueba",
      title: "Prueba gratis",
      paragraphs: [
        // La cuenta se crea sin tarjeta: `/signup` no pide ningún medio de pago (lib/marketing/routes.ts, «/signup»).
        `${first} La cuenta se crea sin tarjeta, así que durante la prueba no se te cobra nada.`,
        // LEG-ABOGADO: A20 · qué pasa al terminar la prueba sin elegir plan (hoy: no se cobra nada; el consultorio sigue
        // los pasos de la baja: solo lectura, sin borrar datos).
        "Si al terminar la prueba no elegís un plan, no se te cobra nada.",
      ],
    });
  }

  // ── Oferta lanzamiento ───────────────────────────────────────────────────
  if (annual && isLaunchOfferOn(offer, input.today)) {
    const planLabels = offer.launch.plans
      .map((plan) => input.plans.find((p) => p.plan === plan)?.label)
      .filter((l): l is string => Boolean(l));
    if (planLabels.length > 0) {
      const from = offer.launch.startsOn ? `desde el ${longDateOfKey(offer.launch.startsOn)}` : null;
      const to = offer.launch.endsOn ? `hasta el ${longDateOfKey(offer.launch.endsOn)} inclusive` : null;
      const validity = [from, to].filter(Boolean).join(" ");
      sections.push({
        id: "oferta",
        title: "Oferta lanzamiento",
        paragraphs: [
          `Si empezás en ${planLabels.length > 1 ? "los planes" : "el plan"} ${joinY(planLabels)} pagando el año, el nivel Sitio del sitio web de tu consultorio va bonificado (su precio es ${formatARS(offer.sitePriceCents)} por única vez).`,
          validity
            ? `La oferta rige ${validity}, para quien contrata dentro de ese plazo.`
            : "La oferta rige mientras esté publicada en esta página.",
          // Mismo texto que la pregunta «¿Qué pasa con el Sitio bonificado si dejo de pagar?» de `/precios`
          // (components/marketing/pricing/faq.ts).
          "El Sitio bonificado se mantiene mientras tu suscripción esté paga. Si la cancelás, tu página vuelve al nivel Base: conservás tu link, tu turnero y tus datos.",
        ],
      });
    }
  }

  // ── Cómo se cancela ──────────────────────────────────────────────────────
  const cancel: string[] = [
    // LEG-ABOGADO: A13 / A21 · baja sin costo y sin pedir sesión; el botón de Configuración pide verificación en dos
    // pasos (LEGALES-ABOGADO §7).
    `Podés dar de baja la suscripción cuando quieras, sin costo y sin dar explicaciones. Usá el botón «${LEGAL_REQUEST_LABEL.CANCELLATION}» de esta página o del pie de la web: no hace falta iniciar sesión.`,
  ];
  if (input.billingMode === "mp") {
    // claim-ok: lib/saas-billing-view.ts:382 («Dar de baja la suscripción», solo con el cobro por Mercado Pago)
    cancel.push("Si sos Titular, también la podés dar de baja desde Facturación, en Configuración.");
  }
  // MPS-D6/D18 (`cancelEffectiveOnFor`, lib/saas-billing-logic.ts:289) y la banda de baja (lib/saas-billing-view.ts:386).
  cancel.push(
    "La baja rige al terminar el período que ya pagaste (o la prueba, si estás en ella): hasta ese día usás todo normalmente. Después el consultorio queda en solo lectura: tus datos no se borran y podés reactivarlo cuando quieras."
  );
  sections.push({ id: "baja", title: "Cómo se cancela", paragraphs: cancel, actions: [CANCELLATION_ACTION] });

  // ── Arrepentimiento ──────────────────────────────────────────────────────
  sections.push({
    id: "arrepentimiento",
    title: "Derecho de arrepentimiento",
    paragraphs: [
      // LEG-ABOGADO: A19 · 10 días corridos desde la contratación, Ley 24.240 art. 34 y Res. 424/2020; confirmar desde
      // cuándo corre el plazo en una suscripción que arranca con prueba gratis y si el reintegro es total.
      "Tenés 10 días corridos desde que contratás un plan para arrepentirte, sin costo y sin dar explicaciones (Ley 24.240 de Defensa del Consumidor, artículo 34, y Resolución 424/2020 de la Secretaría de Comercio Interior).",
      `Usá el «${LEGAL_REQUEST_LABEL.WITHDRAWAL}» de esta página o del pie de la web: no hace falta iniciar sesión. Al enviarlo te mostramos el número de pedido.`,
      // LEG-ABOGADO: A19 · medio y forma del reintegro.
      "Si ya pagaste, te hacemos el reintegro de lo que pagaste por el mismo medio de pago.",
    ],
    actions: [WITHDRAWAL_ACTION],
  });

  // ── Quién presta el servicio ─────────────────────────────────────────────
  const entityParts = [input.entity.name, input.entity.cuit ? `CUIT ${input.entity.cuit}` : null, input.entity.address].filter(
    (p): p is string => Boolean(p)
  );
  const entityLine = entityParts.length > 0 ? entityParts.join(" · ") : null;
  sections.push({
    id: "proveedor",
    title: "Quién presta el servicio",
    paragraphs: [
      entityLine
        ? `El servicio lo presta ${entityLine}.`
        : "Los datos de quién presta el servicio están en los Términos y condiciones.",
      "Estas condiciones se suman a los Términos y condiciones y a la Política de privacidad.",
    ],
  });

  return { sections, entityLine };
}
