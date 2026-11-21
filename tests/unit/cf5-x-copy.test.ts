/**
 * CF5-X (CF5b A-W2, UX §4 «Server errors and push messages» y «Emails»): los caminos con separador
 * («Configuración → Facturación», «Sala de espera → Pantallas», «/plataforma → Tickets») salen del copy que vive fuera
 * de la UI con link: mails, WhatsApp, errores del server, landing, legales, `/sin-acceso` y la pantalla de la TV.
 *
 *  - [CF5-X1] Mails: texto sin separador + la URL ABSOLUTA del lugar. Si el lugar es el del botón, el botón (su URL
 *    absoluta va en el html y en el texto plano); si no (el pie de «Nuevo turno online» nombra Avisos y el botón es la
 *    agenda), un botón secundario con `pathHintUrl`.
 *  - [CF5-X2] Errores del server, avisos de la campana y copy plano: `pathHintText` («Facturación, en Configuración»).
 *  - [CF5-X3] Ratchets en cero para los archivos de la sesión (separadores y guardado), lista propia.
 */
import { readFileSync, readdirSync, statSync } from "fs";
import { join } from "path";
import { describe, expect, it } from "vitest";
import { formatOffenders, loadScanFiles, saveOffenders } from "../helpers/save-scan";
import { findPathSeparators } from "./cf5-path-separators.test";
import { PATH_HINTS, pathHintText, pathHintUrl, type PathHintKey } from "@/lib/path-hints";
import type { RenderedEmail } from "@/lib/email/types";
import { supportAccessEmail, tenantExportRequestEmail, trialReminderEmail } from "@/lib/email/templates";
import { supportReplyTenantEmail } from "@/lib/email/templates-support";
import { bookingCreatedProEmail } from "@/lib/email/templates-bookings";
import {
  billingCancelScheduledEmail,
  billingCancelledEmail,
  billingChargeCreatedEmail,
  billingDebitActivatedEmail,
  billingDebitCancelledEmail,
  billingDebitFailedEmail,
  billingPaymentRejectedEmail,
  billingPlanChangeEmail,
} from "@/lib/email/templates-billing";
import { MODULE_DENIED_COPY, PLAN_CHANGE_HINT } from "@/lib/tenant-modules";
import { SUPPORT_SESSION_COPY } from "@/lib/support-threads-types";
import { TICKET_ERROR_COPY } from "@/lib/tickets-types";
import { PAIR_FAILED_MESSAGE } from "@/lib/reception-displays-types";
import { PLAN_EDITOR_COPY } from "@/lib/plan-editor-state";
import { SERVICE_DISABLED_ERROR } from "@/lib/bookings-constants";
import { WA_ERROR_CLASS_LABEL } from "@/lib/whatsapp/copy";

const APP = "https://app.example.com";
const url = (k: PathHintKey): string => pathHintUrl(PATH_HINTS[k], APP) ?? "(sin link)";
const SEP = /[→›]/;

function walk(p: string): string[] {
  if (!statSync(p).isDirectory()) return /\.(ts|tsx)$/.test(p) ? [p] : [];
  return readdirSync(p).flatMap((f) => walk(join(p, f)));
}

/** Los archivos de CF5-X (dueño único en A-W2). */
export const CF5_X_FILES = [
  "lib/email",
  "lib/whatsapp",
  "lib/tickets-types.ts",
  "lib/tenant-modules.ts",
  "lib/team-internal.ts",
  "lib/support-threads-types.ts",
  "lib/reception-displays-types.ts",
  "lib/plan-editor-state.ts",
  "lib/bookings-constants.ts",
  "components/landing/faq.tsx",
  "components/legal",
  "app/sin-acceso",
  "components/tv/tv-pair-screen.tsx",
].flatMap(walk);

/** Cada mail con el lugar que nombra: el botón (o uno de ellos) tiene que llevar a esa URL absoluta. */
const facturacion = url("facturacion");
const MAILS: Array<{ name: string; mail: RenderedEmail; place: PathHintKey; placeUrl: string }> = [
  {
    name: "support_access",
    mail: supportAccessEmail({ tenantName: "Kine Sur", superadminEmail: "s@x.com", startedAt: new Date(), url: url("accesos-soporte") }),
    // GA SET-2X: el mail lleva a la pestaña propia (la clave vieja `soporte#accesos` se borró de PATH_HINTS).
    place: "accesos-soporte",
    placeUrl: url("accesos-soporte"),
  },
  {
    name: "trial_reminder",
    mail: trialReminderEmail({ tenantName: "Kine Sur", daysLeft: 3, expired: false, url: url("plan") }),
    place: "plan",
    placeUrl: url("plan"),
  },
  {
    name: "tenant_export_request",
    mail: tenantExportRequestEmail({ tenantName: "Kine Sur", url: `${url("exportar")}&tenant=t1` }),
    place: "exportar",
    placeUrl: `${url("exportar")}&tenant=t1`,
  },
  {
    name: "support_reply_tenant",
    mail: supportReplyTenantEmail({ tenantName: "Kine Sur", subject: "Hola", url: `${url("soporte")}&hilo=h1` }),
    place: "soporte",
    placeUrl: `${url("soporte")}&hilo=h1`,
  },
  ...(["MP_CHECKOUT", "TRANSFER", null] as const).map((collection) => ({
    name: `billing_charge_created (${collection ?? "sin collection"})`,
    mail: billingChargeCreatedEmail({
      tenantName: "Kine Sur",
      amountCents: 1_000_000,
      periodStart: "2026-11-01",
      periodEnd: "2026-11-30",
      dueDate: "2026-11-09",
      url: facturacion,
      collection,
    }),
    place: "facturacion" as const,
    placeUrl: facturacion,
  })),
  ...[
    billingPaymentRejectedEmail({ tenantName: "Kine Sur", amountCents: 100, reason: "ilegible", url: facturacion }),
    billingDebitActivatedEmail({ tenantName: "Kine Sur", url: facturacion }),
    billingDebitFailedEmail({ tenantName: "Kine Sur", amountCents: 100, dueDate: "2026-11-09", url: facturacion }),
    billingDebitCancelledEmail({ tenantName: "Kine Sur", url: facturacion }),
    billingCancelScheduledEmail({ tenantName: "Kine Sur", accessUntil: "2026-11-30", url: facturacion }),
    billingCancelledEmail({ tenantName: "Kine Sur", url: facturacion }),
    billingPlanChangeEmail({ tenantName: "Kine Sur", outcome: "scheduled", planToLabel: "Consultorio", url: facturacion }),
  ].map((mail) => ({ name: `billing: ${mail.subject}`, mail, place: "facturacion" as const, placeUrl: facturacion })),
  {
    // El lugar del pie (Avisos) NO es el del botón (la agenda): va como botón secundario con su URL absoluta.
    name: "booking_created_pro",
    mail: bookingCreatedProEmail({
      tenantName: "Kine Sur",
      patientShort: "Juan P.",
      scheduledFor: new Date("2026-11-09T13:30:00.000Z"),
      durationMin: 45,
      locationName: null,
      url: `${APP}/agenda?date=2026-11-09`,
    }),
    place: "avisos",
    placeUrl: url("avisos"),
  },
];

describe("[CF5-X1] mails sin separadores y con la URL absoluta del lugar", () => {
  it.each(MAILS.map((m) => [m.name, m] as const))("%s", (_n, { mail, place, placeUrl }) => {
    for (const part of [mail.subject, mail.html, mail.text]) expect(part).not.toMatch(SEP);
    // El lugar se nombra en texto («Facturación, en Configuración»)…
    expect(mail.text).toContain(pathHintText(PATH_HINTS[place]));
    // …y su URL absoluta está como link en el html y cruda en el texto plano.
    expect(placeUrl.startsWith(`${APP}/configuracion?tab=`)).toBe(true);
    expect(mail.html).toContain(`href="${placeUrl.replace(/&/g, "&amp;")}"`);
    expect(mail.text).toContain(`\n${placeUrl}\n`);
  });

  it("booking_created_pro: la agenda sigue siendo el botón principal y el de Avisos es secundario", () => {
    const m = MAILS.find((x) => x.name === "booking_created_pro")!.mail;
    expect(m.text.indexOf("Ver en la agenda:")).toBeLessThan(m.text.indexOf("Configurar mis avisos:"));
    expect(m.text).toContain("Configurar mis avisos:\nhttps://app.example.com/configuracion?tab=avisos\n");
  });

  it("booking_created_pro con un url ilegible: sin botón de Avisos, el pie igual nombra el lugar", () => {
    const m = bookingCreatedProEmail({
      tenantName: "Kine Sur",
      patientShort: "Juan P.",
      scheduledFor: new Date("2026-11-09T13:30:00.000Z"),
      durationMin: 45,
      locationName: null,
      url: "no es una url",
    });
    expect(m.text).not.toContain("Configurar mis avisos");
    expect(m.text).toContain("Avisos, en Configuración");
  });
});

describe("[CF5-X2] errores del server y copy plano con pathHintText", () => {
  const cases: Array<[string, string, PathHintKey]> = [
    ["PLAN_CHANGE_HINT", PLAN_CHANGE_HINT, "plan"],
    ["MODULE_DENIED_COPY.salas", MODULE_DENIED_COPY.salas, "plan"],
    ["MODULE_DENIED_COPY.salaEspera", MODULE_DENIED_COPY.salaEspera, "plan"],
    ["SUPPORT_SESSION_COPY", SUPPORT_SESSION_COPY, "plataforma/mensajes"],
    ["TICKET_ERROR_COPY.usableTenant", TICKET_ERROR_COPY.usableTenant, "soporte"],
    ["PAIR_FAILED_MESSAGE", PAIR_FAILED_MESSAGE, "sala/pantallas"],
    ["PLAN_EDITOR_COPY.serviceHint", PLAN_EDITOR_COPY.serviceHint, "servicios"],
    ["SERVICE_DISABLED_ERROR", SERVICE_DISABLED_ERROR("Masaje"), "profesionales"],
    ["WA_ERROR_CLASS_LABEL.template", WA_ERROR_CLASS_LABEL.template, "whatsapp"],
  ];
  it.each(cases)("%s", (_n, copy, place) => {
    expect(copy).not.toMatch(SEP);
    expect(copy).toContain(pathHintText(PATH_HINTS[place]));
  });

  it("los literales: lo que lee la persona", () => {
    expect(SUPPORT_SESSION_COPY).toContain("Respondé desde Tickets, en Plataforma.");
    expect(PAIR_FAILED_MESSAGE).toBe("El código no es válido o venció. Pedí uno nuevo desde Pantallas, en Sala de espera.");
    expect(SERVICE_DISABLED_ERROR("Masaje")).toBe(
      "Este profesional no tiene habilitado el servicio «Masaje». Elegí otro profesional o habilitalo desde Profesionales, en Configuración.",
    );
  });
});

describe("[CF5-X3] ratchets en cero en los archivos de CF5-X", () => {
  it("sin separadores de ruta", () => {
    const hits = CF5_X_FILES.flatMap((f) => findPathSeparators(f, readFileSync(f, "utf8")));
    expect(hits.map((h) => `${h.file}:${h.line} ${h.snippet}`)).toEqual([]);
  });

  it("guardado: sin transitions sin guardia ni botones principales sin busy", () => {
    const off = saveOffenders(loadScanFiles(CF5_X_FILES));
    expect(off, formatOffenders(off)).toEqual([]);
  });
});
