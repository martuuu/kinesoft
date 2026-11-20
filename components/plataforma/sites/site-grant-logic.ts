/**
 * GA · SIT-UP (corrida 6, W2b; diseño §4.9 y §4.10): lógica pura de la tarjeta «Sitio web» del detalle del consultorio y
 * de Plataforma › Sitios. Sin "use client" ni Prisma: la importan la tarjeta (cliente), las listas (server) y el test.
 *
 * Por qué se valida también acá: las actions (`lib/platform-site-grants.ts`, `lib/platform-showcase.ts`) vuelven a
 * exigir todo, pero el superadmin tiene que ver el error en el campo antes de mandar y no un «Datos inválidos».
 *
 * La nota de un otorgamiento es OBLIGATORIA en la pantalla ([GA-SIT-UP1]) aunque la base la admita vacía: es el único
 * rastro de por qué Plataforma regaló o registró algo que se cobra (el monto de una compra lo reconoce BIL después).
 */
import { BRAND_NAME } from "@/lib/brand";
import { formatARS, parseARS } from "@/lib/format";
import { formatDayKeyAR } from "@/components/plataforma/tenants/labels";
import {
  SITE_GRANT_AMOUNT_MAX_CENTS,
  SITE_GRANT_NOTE_MAX,
  SITE_GRANT_REASON_MAX,
  SITE_GRANT_REASON_MIN,
  type GrantableSiteSource,
  type TenantSiteGrantDTO,
} from "@/lib/platform-site-grants-schemas";
import type { SitePausedReason, SiteTierStatus } from "@/lib/site-tier";

export const SITES_ADMIN_PATH = "/plataforma/sitios";

/** Cómo se nombra cada origen en Plataforma (el editor del consultorio usa su propio copy). */
export const SITE_SOURCE_LABEL: Record<string, string> = {
  PURCHASE: "Comprado",
  LEGACY: "Lo tenía de antes",
  PLATFORM: "Cortesía",
  ANNUAL_BONUS: "Bonificado por el pago anual",
};

export const siteSourceLabel = (s: string | null): string => (s ? SITE_SOURCE_LABEL[s] ?? s : "—");

/** Opciones del Drawer «Otorgar el Sitio» (sin `LEGACY`: solo lo crea el backfill de M42). */
export const GRANT_SOURCE_OPTIONS: readonly { value: GrantableSiteSource; label: string; hint: string }[] = [
  { value: "PLATFORM", label: "Cortesía", hint: `Un regalo de ${BRAND_NAME}. Puede tener fecha de fin o no.` },
  { value: "PURCHASE", label: "Compra registrada a mano", hint: "Pagó el Sitio por transferencia. Lleva el monto y no vence." },
  {
    value: "ANNUAL_BONUS",
    label: "Bonificación del pago anual",
    hint: "Cuenta solo mientras la suscripción esté paga y el plan no sea Individual. Cae y vuelve sola.",
  },
];

export const PAUSED_REASON_TEXT: Record<SitePausedReason, string> = {
  plan: "el consultorio está en Individual",
  unpaid: "la suscripción tiene un pago pendiente fuera de la gracia",
  cancelled: "el consultorio dio de baja la suscripción",
  account: "el consultorio está suspendido o dado de baja por Plataforma",
};

/** «Sitio · Cortesía, hasta el 30/6/2027» / «Base» / «Base · Bonificado · hoy no cuenta: …» ([GA-SIT-UP3]). */
export function siteStatusLines(st: SiteTierStatus): { tier: string; detail: string | null; paused: string | null } {
  const tier = st.tier === "SITIO" ? "Sitio" : "Base";
  let detail: string | null = null;
  if (st.tier === "SITIO" && st.source) {
    detail = `${siteSourceLabel(st.source)}${st.keepsUntil ? `, hasta el ${formatDayKeyAR(st.keepsUntil)}` : ", sin fecha de fin"}`;
  } else if (st.tier === "BASE") {
    detail = st.hadSite ? "Tuvo el Sitio y volvió al Base. El contenido sigue guardado." : "Nunca tuvo el Sitio.";
  }
  const reason = st.bonusPaused ?? st.paused;
  const paused = reason ? `Bonificado · hoy no cuenta: ${PAUSED_REASON_TEXT[reason]}.` : null;
  return { tier, detail, paused };
}

export type GrantState = "live" | "scheduled" | "ended" | "revoked";

/** Estado de una fila del historial hoy (`todayKey` = día AR). */
export function grantState(g: TenantSiteGrantDTO, now: Date, todayKey: string): GrantState {
  if (g.revokedAt) return "revoked";
  if (new Date(g.startsAt).getTime() > now.getTime()) return "scheduled";
  if (g.endsOn && g.endsOn < todayKey) return "ended";
  return "live";
}

export const GRANT_STATE_LABEL: Record<GrantState, string> = {
  live: "Vigente",
  scheduled: "Programado",
  ended: "Vencido",
  revoked: "Revocado",
};

/** Lo comprado y lo de antes no vencen (CHECK de M42 y `permanent` del escritor): no se les pone fecha. */
export const grantTakesEndDate = (source: string): boolean => source === "PLATFORM" || source === "ANNUAL_BONUS";

/** El texto de una fila del historial, sin la fecha de inicio (la pinta la tarjeta con `formatDateAR`). */
export function grantSummary(g: TenantSiteGrantDTO): string {
  const parts = [siteSourceLabel(g.source)];
  if (g.amountCents != null) parts.push(formatARS(g.amountCents));
  parts.push(g.endsOn ? `hasta el ${formatDayKeyAR(g.endsOn)}` : "sin fecha de fin");
  return parts.join(" · ");
}

// ─── Otorgar ───

export type GrantForm = { source: GrantableSiteSource; endsOn: string; amount: string; note: string };
export const EMPTY_GRANT_FORM: GrantForm = { source: "PLATFORM", endsOn: "", amount: "", note: "" };

export const isGrantFormDirty = (f: GrantForm): boolean =>
  f.source !== EMPTY_GRANT_FORM.source || f.endsOn !== "" || f.amount.trim() !== "" || f.note.trim() !== "";

export function validateGrantForm(f: GrantForm, todayKey: string): Record<string, string> {
  const e: Record<string, string> = {};
  const note = f.note.trim();
  if (note.length < SITE_GRANT_REASON_MIN) e.note = "Escribí una nota: por qué se otorga (queda en el historial).";
  else if (note.length > SITE_GRANT_NOTE_MAX) e.note = `La nota admite hasta ${SITE_GRANT_NOTE_MAX} caracteres.`;
  if (f.source === "PURCHASE") {
    const cents = f.amount.trim() === "" ? null : parseARS(f.amount);
    if (f.amount.trim() === "") e.amount = "Cargá el monto que pagó.";
    else if (cents === null || cents <= 0 || cents > SITE_GRANT_AMOUNT_MAX_CENTS) e.amount = "El monto tiene que ser mayor que $ 0.";
  } else if (f.endsOn && f.endsOn < todayKey) {
    e.endsOn = "La fecha de fin no puede ser anterior a hoy.";
  }
  return e;
}

/** Payload exacto de `grantTenantSite`: el monto viaja como texto en pesos (lo pasa `parseARS` en el server). */
export function buildGrantPayload(tenantId: string, f: GrantForm) {
  const purchase = f.source === "PURCHASE";
  return {
    tenantId,
    source: f.source,
    endsOn: purchase || f.endsOn === "" ? null : f.endsOn,
    amount: purchase ? f.amount.trim() : null,
    note: f.note.trim(),
  };
}

// ─── Revocar / ocultar: motivo 3..500 ───

export function reasonError(reason: string): string | null {
  const r = reason.trim();
  if (r.length < SITE_GRANT_REASON_MIN) return `Escribí el motivo (mínimo ${SITE_GRANT_REASON_MIN} caracteres).`;
  if (r.length > SITE_GRANT_REASON_MAX) return `El motivo puede tener hasta ${SITE_GRANT_REASON_MAX} caracteres.`;
  return null;
}

export function endDateError(endsOn: string, todayKey: string): string | null {
  if (!endsOn) return "Elegí la fecha de fin.";
  if (endsOn < todayKey) return "La fecha de fin no puede ser anterior a hoy.";
  return null;
}

// ─── Plataforma › Sitios ───

export type ShowcaseAdminRow = {
  tenantId: string;
  name: string;
  slug: string;
  listed: boolean;
  listedAt: string | null;
  label: string | null;
  hidden: { at: string; reason: string } | null;
  /** Está hoy en la lista pública (C-SIT17, misma regla que `/consultorios`). */
  visible: boolean;
};

export function showcaseRowStatus(r: ShowcaseAdminRow): { text: string; tone: "lime" | "sky" | "soft" } {
  if (r.hidden) return { text: "Oculto por Plataforma", tone: "soft" };
  if (r.visible) return { text: "Aparece", tone: "lime" };
  if (!r.listed) return { text: "Apagado por el consultorio", tone: "soft" };
  return { text: "Prendido, pero no aparece (sin sitio ni turnero abiertos, o suspendido)", tone: "sky" };
}

export const REVIEW_KIND_TEXT = {
  bonus_paused: (reason: SitePausedReason) => `Bonificación que hoy no cuenta: ${PAUSED_REASON_TEXT[reason]}.`,
  courtesy_ending: (until: string) => `Cortesía que vence: sigue hasta el ${formatDayKeyAR(until)}.`,
} as const;
