/**
 * Mails de la supresión a pedido del titular (CF6c · SUP-TOK, ADR-054, Ley 25.326 art. 16; P0C-14 de
 * `wip-20/cf6-design-sup-leg.md`). PURAS como `templates.ts`: ni red ni env ni `server-only` (las importan los tests).
 * SUP-TOK las escribe y emite la de confirmación (`lib/patient-erasure-confirm-internal.ts`); SUP-ERASE (W2) solo llama a
 * las otras dos desde `finalizePatientErasure` (C-SUP6, después del commit).
 *
 * Las tres, con el layout de la plataforma (`compose`), no el del consultorio: quien escribe es Plataforma.
 *
 *  - `privacy_erasure_confirm` (C-SUP2): el link de un solo uso, a `UserProfile.email` (nunca a `leadEmail`: lo decide el
 *    núcleo, la plantilla no recibe destinatario). El link es una CREDENCIAL: va solo en el cuerpo, nunca en el asunto ni
 *    en el preheader (se ven con el teléfono bloqueado y en los listados del proveedor). `EmailLog` guarda solo el host.
 *  - `privacy_erasure_done` (C-SUP7): qué se suprimió de la cuenta, en cuántos consultorios se borró la ficha y cuáles la
 *    conservan, por NOMBRE DEL CONSULTORIO (D-CF6-C6) con el motivo genérico (ley 26.529 / registros de cobro) y cómo
 *    pedirle copia. Con el flag de C-SUP12 apagado, las fichas borrables salen `TERMS_PENDING`: «se conserva hasta que
 *    habilitemos el borrado y le avisamos a tu consultorio» (ZB-2, ver `PRIVACY_ERASURE_TERMS_PENDING_COPY`). El
 *    consultorio que BORRÓ no se nombra: el conteo alcanza y el nombre sería un dato más de la persona en un mail que
 *    puede reenviarse.
 *  - `privacy_erasure_platform` (C-SUP6.6): la constancia a `PLATFORM_INBOX_EMAIL` con `requestId`, `userId` y fecha, para
 *    repetir la supresión si se restaura un backup anterior (C.7, riesgo «restore»).
 *
 * Sin PHI: ninguna firma acepta nombre, DNI, email, teléfono ni nada clínico del paciente; los tests le pasan campos trampa
 * por un cast y no tienen que aparecer. Fechas en hora AR con `formatExpiryAR`. Copy en voseo, sin emojis.
 */
import { BRAND_NAME } from "@/lib/brand";
import type { RenderedEmail } from "@/lib/email/types";
import { EMAIL_COLORS as C, EMAIL_FONT as FONT, compose, escapeHtml, formatExpiryAR, para } from "@/lib/email/templates";
import { ERASURE_REASON_KIND, type ErasureReason } from "@/lib/patient-erasure-types";

// ── privacy_erasure_confirm ──────────────────────────────────────────────────────────────────────────────────────

/**
 * C-SUP2: link de confirmación (72 h, un uso). `url` = `/privacidad/confirmar?r=<id>&t=<token>` absoluto; lo arma el
 * núcleo con `NEXT_PUBLIC_APP_URL`.
 */
export function privacyErasureConfirmEmail(p: { url: string; expiresAt: Date }): RenderedEmail {
  const lead = `Recibimos un pedido para suprimir tu cuenta del portal de pacientes de ${BRAND_NAME} y tus datos.`;
  const why = "Para seguir, confirmalo desde este link. Lo mandamos solo a la dirección de tu cuenta, para estar seguros de que el pedido es tuyo.";
  const validity = `El link vence el ${formatExpiryAR(p.expiresAt)} (hora de Argentina) y sirve una sola vez.`;
  // CF6c ZF1 (ZB-16): no «lo que cada consultorio tiene que conservar por ley»: con el borrado de fichas apagado (C-SUP12)
  // se conserva todo, no solo lo que exige la ley.
  const next =
    "Cuando lo confirmes, nuestro equipo revisa el pedido y hace la supresión. Te avisamos por mail cuando esté hecha, con lo que se borró y lo que conserva cada consultorio.";
  return compose({
    subject: `Confirmá el pedido de supresión de tu cuenta de ${BRAND_NAME}`,
    // Sin el link ni el vencimiento: el preheader se ve en la notificación del teléfono bloqueado.
    preheader: "Confirmá que el pedido de supresión es tuyo.",
    context: "Privacidad",
    title: "Confirmá que querés suprimir tu cuenta",
    paragraphs: [lead, why, validity, next],
    ctas: [{ label: "Revisar y confirmar el pedido", url: p.url }],
    footer: [
      "Si no pediste suprimir tu cuenta, ignorá este mail: sin tu confirmación no se borra nada.",
      `Nadie de ${BRAND_NAME} te va a pedir este link: no lo reenvíes.`,
    ],
  });
}

// ── privacy_erasure_done ─────────────────────────────────────────────────────────────────────────────────────────

/** Una ficha del `result` (§C.2) con el nombre de su consultorio. Sin datos del paciente. */
export type PrivacyErasureDoneRecord = {
  tenantId: string;
  tenantName: string;
  outcome: "ERASED" | "RETAINED";
  reasons: readonly ErasureReason[];
};

/** Motivo genérico de C-SUP7 por consultorio que conserva. */
export type PrivacyRetainMotive = "HC" | "MONEY" | "HC_MONEY";

export type PrivacyErasureDoneSummary = {
  /** Consultorios distintos donde se borró al menos una ficha. */
  erasedTenants: number;
  /** Consultorios que conservan (HC o plata), ordenados por nombre. */
  retained: { tenantName: string; motive: PrivacyRetainMotive }[];
  /** Consultorios cuya ficha sería borrable pero el flag de C-SUP12 está apagado (`TERMS_PENDING` y nada más). */
  pending: { tenantName: string }[];
};

/**
 * C-SUP12 enmendado por ZB-2 (decisión de Martin del 18-nov, plan §37.2; CF6d QF-SUP): lo que dice el mail de las fichas
 * que se conservan solo por el flag. El literal anterior («…le avisamos a tu consultorio; pedíselo a él.») le mandaba al
 * titular a pedirle al consultorio algo que el consultorio no puede hacer: en la app «eliminar» es archivar (ADR-050) y el
 * borrado de fichas lo habilita solo `TENANT_RECORD_ERASURE_ENABLED`. La campana al Titular ya lo decía (CF6c ZF1).
 */
export const PRIVACY_ERASURE_TERMS_PENDING_COPY =
  "En estos consultorios tu ficha no tiene historia clínica ni registros de cobro, pero todavía no la podemos borrar: se conserva hasta que habilitemos el borrado y le avisamos a tu consultorio.";

const MOTIVE_COPY: Record<PrivacyRetainMotive, string> = {
  HC: "conserva tu historia clínica, como lo exige la ley 26.529.",
  MONEY: "conserva los registros de cobro, que tiene que guardar.",
  HC_MONEY: "conserva tu historia clínica, como lo exige la ley 26.529, y los registros de cobro.",
};

const byName = (a: { tenantName: string }, b: { tenantName: string }) => a.tenantName.localeCompare(b.tenantName, "es");

/**
 * Agrupa por consultorio (un usuario puede tener dos fichas en el mismo: la vinculada y un rastro). Un consultorio con
 * una ficha conservada por HC o plata va a «conservan» aunque otra suya se haya borrado; `TERMS_PENDING` solo cuenta si
 * no hay evidencia. Una conservada sin códigos conocidos (no debería existir) se trata como HC: el texto conservador.
 */
export function privacyErasureDoneSummary(records: readonly PrivacyErasureDoneRecord[]): PrivacyErasureDoneSummary {
  const tenants = new Map<string, { name: string; erased: boolean; retained: boolean; hc: boolean; money: boolean }>();
  for (const r of records) {
    const t = tenants.get(r.tenantId) ?? { name: r.tenantName, erased: false, retained: false, hc: false, money: false };
    if (r.outcome === "ERASED") {
      t.erased = true;
    } else {
      t.retained = true;
      const kinds = r.reasons.map((x) => ERASURE_REASON_KIND[x]);
      if (kinds.includes("HC")) t.hc = true;
      if (kinds.includes("MONEY")) t.money = true;
      if (!kinds.includes("HC") && !kinds.includes("MONEY") && !kinds.includes("FLAG")) t.hc = true;
    }
    tenants.set(r.tenantId, t);
  }
  const all = [...tenants.values()];
  return {
    erasedTenants: all.filter((t) => t.erased).length,
    retained: all
      .filter((t) => t.hc || t.money)
      .map((t) => ({ tenantName: t.name, motive: (t.hc && t.money ? "HC_MONEY" : t.hc ? "HC" : "MONEY") as PrivacyRetainMotive }))
      .sort(byName),
    pending: all
      .filter((t) => t.retained && !t.hc && !t.money)
      .map((t) => ({ tenantName: t.name }))
      .sort(byName),
  };
}

function list(items: string[]): string {
  const li = items
    .map((s) => `<li style="margin:0 0 6px;font-family:${FONT};font-size:16px;line-height:24px;color:${C.body};">${s}</li>`)
    .join("");
  return `<ul style="margin:0 0 16px;padding:0 0 0 22px;">${li}</ul>`;
}

/**
 * C-SUP7: resultado al paciente, a la dirección capturada en memoria antes de borrar la cuenta (C-SUP6.2). `eraseRecords`
 * es el flag con el que se ejecutó (C-SUP12); el texto de las pendientes sale de `TERMS_PENDING` en `records`.
 */
export function privacyErasureDoneEmail(p: {
  at: Date;
  eraseRecords: boolean;
  records: readonly PrivacyErasureDoneRecord[];
  privacyUrl: string;
}): RenderedEmail {
  const s = privacyErasureDoneSummary(p.records);
  const lead = `Hicimos la supresión que pediste. Borramos tu cuenta del portal de pacientes de ${BRAND_NAME}: tu perfil, tus datos de contacto y fiscales, tus domicilios, los dispositivos con avisos y tus preferencias.`;
  const access = "Ya no podés ingresar con esa cuenta. Si volvés a ingresar con este email, se crea una cuenta nueva y vacía.";
  const when = `Fecha: ${formatExpiryAR(p.at)} (hora de Argentina).`;
  const constancy = "Guardamos una constancia del pedido sin tus datos personales: solo números de referencia y fechas.";

  const text: string[] = [lead, access];
  const html: string[] = [para(escapeHtml(lead)), para(escapeHtml(access))];

  if (p.records.length === 0) {
    const none = "No tenías fichas vinculadas a tu cuenta en ningún consultorio.";
    text.push(none);
    html.push(para(escapeHtml(none)));
  }
  if (s.erasedTenants > 0) {
    const n = s.erasedTenants;
    const erased = `Borramos tu ficha en ${n} ${n === 1 ? "consultorio" : "consultorios"}: no ${n === 1 ? "tenía" : "tenían"} historia clínica ni registros de cobro. Los turnos que tenías ahí también se borraron.`;
    text.push(erased);
    html.push(para(escapeHtml(erased)));
  }
  if (s.retained.length > 0) {
    const head = "Estos consultorios conservan tu ficha, ya desvinculada de tu cuenta:";
    const rows = s.retained.map((r) => ({ name: r.tenantName, why: MOTIVE_COPY[r.motive] }));
    const copy = "Si querés una copia de lo que conserva un consultorio, pedísela directamente a ese consultorio: es el responsable de esos datos.";
    text.push(head, ...rows.map((r) => `• ${r.name}: ${r.why}`), copy);
    html.push(
      para(escapeHtml(head)),
      list(rows.map((r) => `<strong style="color:${C.ink};font-weight:600;">${escapeHtml(r.name)}</strong>: ${escapeHtml(r.why)}`)),
      para(escapeHtml(copy))
    );
  }
  if (s.pending.length > 0) {
    text.push(PRIVACY_ERASURE_TERMS_PENDING_COPY, ...s.pending.map((r) => `• ${r.tenantName}`));
    html.push(
      para(escapeHtml(PRIVACY_ERASURE_TERMS_PENDING_COPY)),
      list(s.pending.map((r) => `<strong style="color:${C.ink};font-weight:600;">${escapeHtml(r.tenantName)}</strong>`))
    );
  }
  text.push(constancy, when);
  html.push(para(escapeHtml(constancy)), para(escapeHtml(when)));

  return compose({
    subject: `Suprimimos tu cuenta de ${BRAND_NAME}`,
    preheader: "Hicimos la supresión que pediste: acá está lo que se borró y lo que se conserva.",
    context: "Privacidad",
    title: "Suprimimos tu cuenta",
    paragraphs: text,
    bodyBlocksHtml: html,
    ctas: [{ label: "Leer la política de privacidad", url: p.privacyUrl, variant: "secondary" }],
    footer: [
      `Te llegó este mail porque pediste suprimir tu cuenta de ${BRAND_NAME}.`,
      "Es el último mail que te mandamos a esta dirección.",
    ],
  });
}

// ── privacy_erasure_platform ─────────────────────────────────────────────────────────────────────────────────────

/** Cómo se verificó la identidad del titular (C-SUP2), para la constancia. */
const IDENTITY_LABEL = {
  EMAIL_LINK: "link al email de la cuenta",
  PORTAL_SESSION: "sesión del portal («Eliminar mi cuenta»)",
} as const;

/**
 * C-SUP6.6: «Supresión ejecutada» a `PLATFORM_INBOX_EMAIL`, con `requestId`, `userId` y fecha (ids: no son PHI). Es la
 * constancia FUERA de la base: si se restaura un backup anterior, esta lista dice qué supresiones repetir. `url` opcional
 * (el ticket en /plataforma, detrás del login). `at` = cuándo se ejecutó.
 *
 * CF6c ZF1 (ZA-3): suma cómo se verificó la identidad y cuándo se confirmó (sin eso, después de un restore no se sabe si
 * el pedido ya estaba confirmado: el CHECK `identity` de M39 no deja recrear un CONFIRMED sin `identityVia`/`confirmedAt`)
 * y nombra la sección del RUNBOOK con el procedimiento. Un campo que falta no se inventa: la línea no sale.
 */
export function privacyErasurePlatformEmail(p: {
  requestId: string;
  userId: string;
  at: Date;
  identityVia?: keyof typeof IDENTITY_LABEL | null;
  confirmedAt?: Date | null;
  url?: string | null;
}): RenderedEmail {
  const lead = "Se ejecutó una supresión de datos a pedido del titular (Ley 25.326, art. 16).";
  const ids = [
    `Pedido: ${p.requestId}`,
    `Cuenta: ${p.userId}`,
    ...(p.identityVia ? [`Identidad: ${IDENTITY_LABEL[p.identityVia]}`] : []),
    ...(p.confirmedAt ? [`Confirmado: ${formatExpiryAR(p.confirmedAt)} (hora de Argentina).`] : []),
    `Ejecutado: ${formatExpiryAR(p.at)} (hora de Argentina).`,
  ];
  const keep =
    "Guardá este mail: es la constancia fuera de la base. Si se restaura un backup anterior a esta fecha, hay que repetir esta supresión: ver «Repetir supresiones después de un restore» en el runbook de migraciones.";
  return compose({
    subject: `Supresión ejecutada · pedido ${p.requestId}`,
    preheader: lead,
    context: "Plataforma",
    title: "Supresión ejecutada",
    paragraphs: [lead, ...ids, keep],
    ctas: p.url ? [{ label: "Abrir el pedido", url: p.url }] : [],
    footer: [
      `Te llegó porque tu dirección es la bandeja de Plataforma de ${BRAND_NAME}.`,
      "Sin datos personales: solo los números de referencia y la fecha.",
    ],
  });
}
