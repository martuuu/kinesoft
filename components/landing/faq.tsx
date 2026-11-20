import type { SaasBillingMode } from "@/lib/env";
import { VERTICAL_LABEL } from "@/lib/tenant-modules";

/**
 * [VX2-c1 → GA WEB-2 HOME] Preguntas frecuentes de la home: `faqItems()` es la ÚNICA fuente. La pinta
 * `components/marketing/home/faq.tsx` (`<details>` nativo: abre y cierra sin JS y con teclado) y la misma lista arma el
 * `FAQPage` del JSON-LD (`faqPageJsonLd` de `lib/seo/jsonld.ts`), así lo que lee Google es lo que ve la persona.
 *
 * `id` (GA WEB-2 HOME) es el identificador corto que viaja a GA4 en `faq_open` (`data-ga-faq`): un token, nunca el
 * texto de la pregunta.
 *
 * «¿Cómo pago?» solo con `SAAS_BILLING_MODE` ≠ `off` (D-VX17): con `off` (default en prod) no se cobra todavía y la
 * pregunta no aplica. La respuesta sigue al modo: con `manual` habla solo del pago manual (PL-F, M8c: comprobante desde
 * Configuración → Facturación); con `mp` (T6, MPS-4a) suma el débito automático y el pago con Mercado Pago de cada mes,
 * que viven en la misma pestaña. Antes `mp` mostraba la pregunta con la respuesta de `manual` (handoff de MPS-4a).
 * `hasTransfer` (ZF3): sin `SAAS_BILLING_TRANSFER_INFO` Facturación no ofrece «Transferencia» (no hay a dónde
 * transferir), así que la FAQ tampoco la promete. Llega como booleano: el alias/CBU no se imprime en la landing.
 *
 * «¿Cómo reservan turno mis pacientes?» no nombra Mercado Pago: la FAQ no recibe `mpConnectMode()` y el cobro del
 * turnero depende de que el consultorio conecte su cuenta (T5, `lib/mp-connect-types.ts:14`). Con el flag prendido lo
 * cuentan los bloques de la home que sí lo reciben (HD-18), no esta respuesta.
 *
 * `trialDays` [GA OFE-WEB, D-OFE-10]: la home pasa `uniformTrialDays(plans)` del catálogo: un número solo si
 * Individual, Consultorio y Clínica tienen los mismos días y más de 0; si no, `null` y la respuesta no nombra días. Por
 * eso el texto dice «en cualquier plan» (antes nombraba solo a Individual, que era el único con prueba).
 */
export type FaqItem = { id: string; q: string; a: string };

export function faqItems({
  trialDays,
  billingMode,
  hasTransfer = true,
}: {
  trialDays: number | null;
  billingMode: SaasBillingMode;
  hasTransfer?: boolean;
}): FaqItem[] {
  const hasTrial = trialDays != null && trialDays > 0;
  const items: FaqItem[] = [
    {
      id: "tarjeta",
      q: "¿Necesito tarjeta para probar?",
      a: hasTrial
        ? `No. Tenés ${trialDays} días gratis en cualquier plan y no te pedimos medio de pago.`
        : "No. Para crear tu cuenta no te pedimos medio de pago.",
    },
    {
      id: "otro-tipo",
      q: "¿Sirve si mi consultorio no es de kinesiología?",
      a: `Sí. Con el tipo ${VERTICAL_LABEL.GENERAL} tenés agenda, turnos online, pacientes, historia clínica, cobros y reportes. El tipo ${VERTICAL_LABEL.KINESIOLOGY} suma planes de tratamiento, ejercicios y terapia manual.`,
    },
    {
      id: "reservar-turno",
      q: "¿Cómo reservan turno mis pacientes?",
      a: "Desde el link de tu consultorio: eligen profesional, servicio y horario.",
    },
    {
      id: "quien-ve-historia",
      q: "¿Quién ve la historia clínica?",
      a: "Quien atiende. La secretaría y la administración manejan la agenda y los datos de contacto, sin entrar a la historia clínica.",
    },
    {
      // BC1 (ADR-047): importar desde Excel o CSV, con revisión previa y «Deshacer importación».
      id: "importar-pacientes",
      q: "¿Puedo traer mis pacientes de otro sistema?",
      a: "Sí. Importás una planilla de Excel o CSV, revisás los datos antes de confirmar y, si hace falta, deshacés la importación.",
    },
    {
      id: "cambiar-plan",
      q: "¿Puedo cambiar de plan?",
      a: "Sí. Si pasás a un plan con menos usuarios, elegís quiénes dejan de tener acceso. Nadie se borra.",
    },
    {
      id: "mis-datos",
      q: "¿Puedo llevarme mis datos?",
      a: "Sí. Desde Configuración exportás los datos de tu consultorio.",
    },
  ];
  if (billingMode === "manual") {
    items.push({
      id: "como-pago",
      q: "¿Cómo pago?",
      a: "Con un pago manual: pagás por transferencia u otro medio e informás el pago con su comprobante desde la pestaña Facturación de la Configuración.",
    });
  } else if (billingMode === "mp") {
    items.push({
      id: "como-pago",
      q: "¿Cómo pago?",
      // Es la suscripción del consultorio (T6), no el cobro del turnero de VX-Z. // claim-ok: lib/saas-billing-mp.ts:185
      a: hasTransfer
        ? "Desde la pestaña Facturación de la Configuración elegís cómo pagás: débito automático o Mercado Pago cada mes, o transferencia informando el comprobante." // claim-ok: lib/saas-billing-mp.ts:185
        : "Desde la pestaña Facturación de la Configuración elegís cómo pagás: débito automático o Mercado Pago cada mes.", // claim-ok: lib/saas-billing-mp.ts:185
    });
  }
  return items;
}
