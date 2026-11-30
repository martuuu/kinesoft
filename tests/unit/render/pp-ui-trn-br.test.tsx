/**
 * PP (§33, W3 · UI-TRN-BR): turnero con «Para mí / Para otra persona», teléfono O email, diagnóstico obligatorio por
 * vertical (PP0-e), contacto del consultorio (D-PP-4), resultado con calendario / «Guardá este link» / CTA de cuenta
 * (H-CLAIM-6, R7, R9/R11) y marca del consultorio + crédito en texto (decisión 4).
 *
 * Render estático con los componentes REALES (`renderToStaticMarkup`, sin DOM: los efectos no corren). Las piezas puras
 * que decide el wizard (identidad del submit, bloqueo de identidad, marca del resultado) se testean con el símbolo que
 * corre en prod; nada de lo que se afirma está mockeado.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DataStep, FOR_WHOM_COPY, CONTACT_COPY, TURNERO_KINE_REASON_LABEL } from "@/components/booking/wizard/data-step";
import {
  PublicBookingWizard,
  SummaryAside,
  selfIdentityLocked,
  turneroSubmitIdentity,
  type PatientHC,
} from "@/components/booking/public-booking-wizard";
import { BookingResult, RESULT_OUTCOME_COPY } from "@/components/booking/booking-result";
import { RESULT_EXTRAS_COPY } from "@/components/booking/result-extras";
import { ClinicContact, clinicContactLinks, CLINIC_CONTACT_MESSAGE } from "@/components/booking/clinic-contact";
import {
  outcomeFromSubmit,
  readTurneroOutcome,
  rememberTurneroOutcome,
  turneroOutcomeKey,
  type TurneroOutcome,
} from "@/components/booking/turnero-outcome";
import {
  PLATFORM_CREDIT,
  absoluteClinicLogoUrl,
  clinicBrand,
  clinicLogoPath,
  isClinicLogoPath,
} from "@/lib/portal-branding";
import { CLINIC_MAIL_CREDIT } from "@/lib/email/templates";
import { isSiteSlugShape } from "@/lib/clinic-site-logic";
import { portalLinkRequestedMessage } from "@/lib/portal-link-internal";
import { BRAND_NAME } from "@/lib/brand";
import { clinicBookings, portalSignIn } from "@/lib/portal-paths";
import type { PublicBookingStatus, PublicClinic } from "@/lib/public-booking-types";
import { checkoutCopyFor } from "@/lib/public-wizard-state";

const HC: PatientHC = {
  firstName: "Ana",
  lastName: "Pérez",
  email: "",
  phone: "",
  documentId: "30111222",
  dateOfBirth: "",
  coverageInsurer: "",
  coveragePlan: "",
  emergencyName: "",
  emergencyPhone: "",
  notes: "",
  title: "",
  description: "",
  passport: "",
};

const clinic = (over: Partial<PublicClinic> & { vertical?: "GENERAL" | "KINESIOLOGY"; clinicWhatsapp?: string | null } = {}) =>
  ({
    slug: "norte",
    name: "Consultorio Norte",
    legalName: null,
    palette: "sky",
    practitioners: [{ id: "p1", name: "Ana Pérez", specialty: null, licenseNumber: null, yearsExp: null }],
    services: [{ id: "s1", name: "Kinesiología", description: null, durationMin: 45, priceCents: 1_000_000, practitionerId: "p1" }],
    ...over,
  }) as PublicClinic & { vertical?: "GENERAL" | "KINESIOLOGY"; clinicWhatsapp?: string | null };

const SESSION = { email: "ana@test.local", fullName: "Ana Pérez", canBookForSelf: true, linked: false };

const step = (p: Partial<Parameters<typeof DataStep>[0]> = {}) =>
  renderToStaticMarkup(<DataStep clinic={clinic()} session={null} hc={HC} setHc={() => {}} error={null} {...p} />);

const control = (html: string, id: string) =>
  html.match(new RegExp(`<(?:input|textarea)[^>]*id="booking-${id}"[^>]*>`))?.[0] ?? "";
const details = (html: string) => html.match(/<details[\s\S]*<\/details>/)?.[0] ?? "";
const outsideDetails = (html: string) => html.replace(/<details[\s\S]*<\/details>/, "");

describe("[PP-UI-TRN-BR1] «Tus datos»: Para mí / Para otra persona", () => {
  it("con cuenta de paciente: radios «Para mí» (elegido) y «Para otra persona»; «Para mí» usa el email de la cuenta", () => {
    const html = step({ session: SESSION, forWhom: "self", onForWhomChange: () => {} });
    expect(html).toContain(`<legend class="`);
    expect(html).toContain(FOR_WHOM_COPY.legend);
    const radio = (v: string) => html.match(new RegExp(`<input type="radio" name="forWhom"[^>]*value="${v}"[^>]*>`))?.[0] ?? "";
    expect(radio("self")).toContain('checked=""');
    expect(radio("other")).not.toBe("");
    expect(radio("other")).not.toContain("checked");
    expect(html).toContain(FOR_WHOM_COPY.selfEmail("ana@test.local"));
    expect(control(html, "email")).toBe(""); // sin input de email: va el de la cuenta
    expect(control(html, "firstName")).toContain('autoComplete="given-name"');
  });

  it("«Para mí» con la ficha vinculada: nombre y DNI de la ficha, sin inputs de identidad", () => {
    const html = step({ session: { ...SESSION, linked: true }, forWhom: "self", onForWhomChange: () => {}, identityLocked: true });
    expect(html).toContain("data-identity-locked");
    expect(html).toMatch(/Ana(<!-- -->)? (<!-- -->)?Pérez/);
    expect(html).toContain(FOR_WHOM_COPY.selfLocked);
    for (const id of ["firstName", "lastName", "documentId"]) expect(control(html, id), id).toBe("");
  });

  it("«Para otra persona»: aviso, email propio de esa persona y sin autocompletar con los datos de quien reserva", () => {
    const html = step({ session: SESSION, forWhom: "other", onForWhomChange: () => {} });
    expect(html).toContain(FOR_WHOM_COPY.otherNote);
    expect(control(html, "email")).not.toBe("");
    for (const id of ["firstName", "lastName", "email", "phone"]) expect(control(html, id), id).toContain('autoComplete="off"');
    expect(html).toContain(CONTACT_COPY.hint);
  });

  it("sin cuenta: sin radios, «¿Cómo te contactamos?» con celular y email sin required, e ingreso con Google", () => {
    const html = step({ googleEnabled: true });
    expect(html).not.toContain('name="forWhom"');
    expect(html).toContain(CONTACT_COPY.legend);
    expect(html).toContain(CONTACT_COPY.hint);
    for (const id of ["phone", "email"]) expect(control(html, id), id).not.toMatch(/\brequired\b/);
    expect(html).toContain("Ingresar con Google");
  });

  it("selfIdentityLocked: solo «Para mí» vinculada con la ficha completa (si falta el DNI, se deja tipearlo)", () => {
    const pre = { firstName: "Ana", lastName: "Pérez", documentId: "30111222" };
    expect(selfIdentityLocked({ ...SESSION, linked: true }, pre)).toBe(true);
    expect(selfIdentityLocked({ ...SESSION, linked: false }, pre)).toBe(false);
    expect(selfIdentityLocked({ ...SESSION, canBookForSelf: false, linked: true }, pre)).toBe(false);
    expect(selfIdentityLocked({ ...SESSION, linked: true }, { ...pre, documentId: "" })).toBe(false);
    expect(selfIdentityLocked({ ...SESSION, linked: true }, null)).toBe(false);
    expect(selfIdentityLocked(null, pre)).toBe(false);
  });

  it("turneroSubmitIdentity: «Para mí» manda el email de la cuenta y `forWhom`; anónimo, sin `forWhom`", () => {
    const hc = { ...HC, email: " Otra@Mail.com ", phone: "1144556677" };
    expect(turneroSubmitIdentity({ forWhom: "self", session: { email: "Ana@Test.local" }, hc })).toEqual({
      patient: { ...hc, email: "ana@test.local" },
      forWhom: "self",
    });
    expect(turneroSubmitIdentity({ forWhom: "other", session: { email: "ana@test.local" }, hc })).toEqual({
      patient: { ...hc, email: "otra@mail.com" },
      forWhom: "other",
    });
    const anon = turneroSubmitIdentity({ forWhom: null, session: null, hc: { ...hc, email: "" } });
    expect(anon).toEqual({ patient: { ...hc, email: "" }, forWhom: undefined });
    expect("forWhom" in { ...(anon.forWhom ? { forWhom: anon.forWhom } : {}) }).toBe(false);
  });

  it("el wizard con cuenta de paciente arranca en «Para mí» y manda `forWhom`/identidad por la pieza pura (cableado)", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("components/booking/public-booking-wizard.tsx", "utf8");
    expect(src).toContain('useState<TurneroForWhom | null>(session?.canBookForSelf ? "self" : null)');
    expect(src).toMatch(/turneroSubmitIdentity\(\{ forWhom, session, hc \}\)/);
    expect(src).toMatch(/patient: contactHc,[\s\S]*\.\.\.\(submitForWhom \? \{ forWhom: submitForWhom \} : \{\}\)/);
    expect(src).toContain('isTurneroHcComplete(contactHc, clinic.vertical, { contact: "either" })');
  });
});

describe("[PP-UI-TRN-BR2] diagnóstico obligatorio por vertical (PP0-e) y opcionales plegados", () => {
  it("Kinesiología: «Motivo de consulta / Diagnóstico» obligatorio A LA VISTA; el motivo libre y los opcionales en «Más datos»", () => {
    const html = step({ clinic: clinic({ vertical: "KINESIOLOGY" }) });
    const visible = outsideDetails(html);
    expect(visible).toContain(`>${TURNERO_KINE_REASON_LABEL}<`);
    expect(control(visible, "title")).toMatch(/\brequired\b/);
    const more = details(html);
    // HF-TRN: el pliegue dice qué hay adentro («Más datos: obra social, afiliado, etc.»), envuelto en un `<span>`.
    expect(more).toMatch(/<summary[^>]*><span>Más datos: obra social, afiliado, etc\./);
    for (const id of ["dateOfBirth", "coverageInsurer", "coveragePlan", "emergencyName", "emergencyPhone", "notes", "description"]) {
      expect(control(more, id), id).not.toBe("");
      expect(control(more, id), id).not.toMatch(/\brequired\b/);
    }
    // Ningún obligatorio adentro del plegado.
    expect(more).not.toMatch(/\brequired\b/);
    // Cerrado de entrada sin opcionales cargados.
    expect(html).not.toMatch(/<details[^>]*\bopen\b/);
  });

  it("Clínica general: «Motivo de consulta» obligatorio a la vista y sin el campo de diagnóstico", () => {
    const html = step({ clinic: clinic({ vertical: "GENERAL" }) });
    expect(html).not.toContain('id="booking-title"');
    expect(control(outsideDetails(html), "notes")).toMatch(/\brequired\b/);
    expect(outsideDetails(html)).toContain(">Motivo de consulta<");
    expect(control(details(html), "notes")).toBe("");
  });

  it("con un opcional ya cargado (la obra social del filtro, el prefill) «Más datos» arranca abierto", () => {
    expect(step({ hc: { ...HC, coverageInsurer: "OSDE" } })).toMatch(/<details[^>]*\bopen=""/);
  });
});

describe("[PP-UI-TRN-BR3] contacto del consultorio para dudas (D-PP-4)", () => {
  it("clinicContactLinks: WhatsApp normalizado a E.164 (fijo → sin chat), teléfono a tel:, mensaje sin datos del paciente", () => {
    const l = clinicContactLinks({ whatsapp: "011 15 2345-6789", phone: "(011) 4321-5678" });
    expect(l.waUrl).toBe(`https://wa.me/5491123456789?text=${encodeURIComponent(CLINIC_CONTACT_MESSAGE)}`);
    expect(l.telUrl).toBe("tel:01143215678");
    expect(clinicContactLinks({ whatsapp: "011 4321-5678", phone: null })).toEqual({ waUrl: null, telUrl: null, phoneLabel: null });
    expect(CLINIC_CONTACT_MESSAGE).not.toMatch(/turno de|DNI|@/);
  });

  it("el resumen del turnero lo muestra desde el primer render; sin canales publicados no pinta nada", () => {
    const aside = (c: ReturnType<typeof clinic>) =>
      renderToStaticMarkup(
        <SummaryAside
          clinic={c}
          practitioner={null}
          anyPractitioner={false}
          service={null}
          slotISO={null}
          location={null}
          checkout={checkoutCopyFor({ payment: null, choice: null, priceCents: null })}
        />,
      );
    const html = aside(clinic({ clinicPhone: "011 4321-5678", clinicWhatsapp: "11 2345 6789" }));
    expect(html).toContain("data-clinic-contact");
    expect(html).toContain('href="https://wa.me/5491123456789?text=');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('href="tel:01143215678"');
    expect(aside(clinic({ clinicPhone: null }))).not.toContain("data-clinic-contact");
    expect(
      renderToStaticMarkup(
        <ClinicContact clinicName="X" links={{ waUrl: null, telUrl: null, phoneLabel: null }} classes={{ root: "", title: "", row: "", link: "" }} />,
      ),
    ).toBe("");
  });
});

describe("[PP-UI-TRN-BR4] marca: logo del consultorio arriba, crédito en texto chico abajo (decisión 4)", () => {
  it("el header del turnero pinta el logo del consultorio (iniciales debajo hasta que carga) y nunca el de la plataforma", () => {
    const html = renderToStaticMarkup(
      <PublicBookingWizard clinic={clinic({ logoUrl: "/norte/logo?v=1730000000000" })} session={null} prefill={null} />,
    );
    const nav = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
    expect(nav).toMatch(/<img[^>]*src="\/norte\/logo\?v=1730000000000"[^>]*alt=""/);
    expect(nav).toContain(">CN<");
    expect(nav).not.toContain("<svg");
    const foot = html.slice(html.lastIndexOf("<footer"));
    expect(foot).toMatch(new RegExp(`Turnos online con <a[^>]*aria-label="${BRAND_NAME}, inicio"[^>]*>${BRAND_NAME}</a>`));
    expect(foot).not.toContain("<svg"); // sin el sello de la app
  });

  it("crédito = el de los mails (K-MAIL); el slug del logo = la regla de la sede; la marca no acepta URLs de terceros", () => {
    expect(PLATFORM_CREDIT).toBe(CLINIC_MAIL_CREDIT);
    for (const slug of ["norte", "tmp-2", "a", "-x", "X", "a/b", "a".repeat(81), "a".repeat(80), ""]) {
      expect(clinicLogoPath(slug) !== null, slug).toBe(isSiteSlugShape(slug));
    }
    expect(isClinicLogoPath("/norte/logo?v=123")).toBe(true);
    expect(isClinicLogoPath("/norte/logo")).toBe(true);
    for (const bad of ["https://evil.test/logo.png", "//evil.test/norte/logo", "/norte/logo?v=1&x=2", "/norte/logo.png", null])
      expect(isClinicLogoPath(bad), String(bad)).toBe(false);
    expect(clinicBrand({ name: " Consultorio Norte ", palette: "tmp", logoUrl: "https://evil.test/x.png" })).toEqual({
      name: "Consultorio Norte",
      initials: "CN",
      logoUrl: null,
      palette: "tmp",
    });
    expect(clinicBrand({ name: "Kine", palette: "rosa" }).palette).toBe("sky");
    expect(absoluteClinicLogoUrl("/norte/logo?v=1", "https://app.test")).toBe("https://app.test/norte/logo?v=1");
    expect(absoluteClinicLogoUrl("https://evil.test/x", "https://app.test")).toBeNull();
    expect(absoluteClinicLogoUrl("/norte/logo?v=1", "javascript:alert(1)")).toBeNull();
  });
});

const base: PublicBookingStatus = {
  bookingId: "bk_1",
  status: "CONFIRMED",
  paymentStatus: "UNPAID",
  tenantSlug: "norte",
  tenantName: "Consultorio Norte",
  serviceName: "Kinesiología",
  practitionerName: "Ana Pérez",
  scheduledFor: "2026-10-14T23:30:00.000Z",
  durationMin: 45,
  patientInitials: "J. P.",
  amountCents: null,
  onlinePayment: false,
};
const MANAGE = "/booking/bk_1/gestionar?t=abc.DEF_123";
const ICS = "/booking/bk_1/ics?t=ics.TOKEN_1";
const OUT: TurneroOutcome = {
  who: "anon",
  manageLinkPath: MANAGE,
  icsLinkPath: null,
  emailSent: false,
  emailGiven: false,
  portalLink: null,
};
const result = (outcome: TurneroOutcome | null, over: Partial<PublicBookingStatus> = {}) =>
  renderToStaticMarkup(<BookingResult initial={{ ...base, ...over }} variant="ok" outcome={outcome} />);

describe("[PP-UI-TRN-BR5] resultado: CTA de cuenta, «Guardá este link» y calendario (H-CLAIM-6, R7, R9/R11)", () => {
  it("invitado que dejó solo el celular: «Guardá este link» + copiar + gestionar, CTA de cuenta y sin prometer email", () => {
    const html = result(OUT);
    expect(html).toContain(RESULT_EXTRAS_COPY.saveTitle);
    expect(html).toContain(RESULT_EXTRAS_COPY.saveLeadNoEmail);
    expect(html).toContain(`<code class="`);
    expect(html).toContain(MANAGE.replace(/&/g, "&amp;"));
    expect(html).toMatch(/<button type="button"[^>]*>Copiar<\/button>/);
    expect(html).toContain(`href="${MANAGE}"`);
    expect(html).toContain(RESULT_EXTRAS_COPY.accountTitle);
    expect(html).toContain("Podés seguir tus turnos, cancelarlos, modificar datos y tener un seguimiento con tu profesional");
    expect(html).toContain(`href="${portalSignIn({ slug: "norte" }).replace(/&/g, "&amp;")}"`);
    expect(html).not.toContain(RESULT_OUTCOME_COPY.emailSent);
    expect(html).not.toMatch(/te mandamos un (e-?mail|correo)/i);
    // Sin marca de «Para mí»: no lleva «Ver mis turnos» (no hay cuenta todavía).
    expect(html).not.toContain("Ver mis turnos");
  });

  it("con email que salió: lo dice; con email que NO salió, solo «Guardá este link» sin el «sin email…»", () => {
    expect(result({ ...OUT, emailGiven: true, emailSent: true })).toContain(RESULT_OUTCOME_COPY.emailSent);
    const notSent = result({ ...OUT, emailGiven: true, emailSent: false });
    expect(notSent).not.toContain(RESULT_OUTCOME_COPY.emailSent);
    expect(notSent).toContain(RESULT_EXTRAS_COPY.saveLead);
    expect(notSent).not.toContain(RESULT_EXTRAS_COPY.saveLeadNoEmail);
  });

  it("calendario: Google con «Turno en <Consultorio>» (sin el servicio) y el .ics solo con el path firmado", () => {
    const html = result(OUT);
    const g = html.match(/href="(https:\/\/calendar\.google\.com\/calendar\/render\?[^"]+)"/)?.[1] ?? "";
    expect(g).not.toBe("");
    const q = new URLSearchParams(g.replace(/&amp;/g, "&").split("?")[1]);
    expect(q.get("text")).toBe("Turno en Consultorio Norte");
    expect(q.get("dates")).toBe("20261014T233000Z/20261015T001500Z");
    expect(g).not.toContain("Kinesiolog");
    expect(html).not.toContain('data-cal="apple"');
    const withIcs = result({ ...OUT, icsLinkPath: ICS });
    expect(withIcs).toContain(`href="${ICS}"`);
    expect(withIcs).toContain(RESULT_EXTRAS_COPY.icsSub);
    // SSR: Google primero (la plataforma se detecta después de hidratar).
    expect(withIcs.indexOf('data-cal="google"')).toBeLessThan(withIcs.indexOf('data-cal="apple"'));
  });

  it("«Para mí» vinculada: «Ver mis turnos» del consultorio en el portal, sin link para guardar ni CTA de cuenta", () => {
    const html = result({ ...OUT, who: "self", portalLink: "linked", emailGiven: true });
    expect(html).toContain(`href="${clinicBookings("norte")}"`);
    expect(html).toContain("Ver mis turnos");
    expect(html).not.toContain(RESULT_EXTRAS_COPY.saveTitle);
    expect(html).not.toContain(RESULT_EXTRAS_COPY.accountTitle);
  });

  it("«Para mí» con pedido al consultorio (R1): «Le pedimos a <Consultorio> que te vincule» + el link para guardar", () => {
    const html = result({ ...OUT, who: "self", portalLink: "requested", emailGiven: true });
    expect(html).toContain(RESULT_OUTCOME_COPY.linkRequested("Consultorio Norte"));
    expect(RESULT_OUTCOME_COPY.linkRequested("Consultorio Norte")).toBe(portalLinkRequestedMessage("Consultorio Norte"));
    expect(html).toContain(RESULT_EXTRAS_COPY.saveTitle);
    expect(html).not.toContain(RESULT_EXTRAS_COPY.accountTitle);
  });

  it("«Para otra persona»: lo aclara y no ofrece «Ver mis turnos» ni el CTA de cuenta", () => {
    const html = result({ ...OUT, who: "other", emailGiven: true });
    expect(html).toContain(RESULT_OUTCOME_COPY.forOther);
    expect(html).not.toContain("Ver mis turnos");
    expect(html).not.toContain(RESULT_EXTRAS_COPY.accountTitle);
    expect(html).toContain(RESULT_EXTRAS_COPY.saveTitle);
  });

  it("sin marca (otra pestaña, storage bloqueado): como antes de PP, «Ver mis turnos» al portal y el calendario", () => {
    const html = result(null);
    expect(html).toMatch(/<a class="k-btn k-btn-primary k-btn-lg k-btn-block" href="\/portal">Ver mis turnos/);
    expect(html).toContain('data-cal="google"');
    expect(html).not.toContain(RESULT_EXTRAS_COPY.saveTitle);
    expect(html).not.toContain(RESULT_EXTRAS_COPY.accountTitle);
  });

  it("con el turno caído (pago fallido) no hay calendario, link ni CTA", () => {
    const html = renderToStaticMarkup(
      <BookingResult initial={{ ...base, status: "PENDING", paymentStatus: "FAILED", onlinePayment: true }} variant="failed" outcome={OUT} />,
    );
    expect(html).not.toContain('data-cal="google"');
    expect(html).not.toContain(RESULT_EXTRAS_COPY.saveTitle);
    expect(html).not.toContain(RESULT_EXTRAS_COPY.accountTitle);
  });

  it("marca del resultado: logo del consultorio por su slug (sin `v`, la ruta redirige) y crédito en texto", () => {
    const html = result(OUT);
    expect(html).toMatch(/<header[\s\S]*<img[^>]*src="\/norte\/logo"[\s\S]*Consultorio Norte[\s\S]*<\/header>/);
    expect(html).toMatch(new RegExp(`<footer[\\s\\S]*Turnos online con <a[^>]*>${BRAND_NAME}</a>`));
  });
});

describe("[PP-UI-TRN-BR6] marca de sesión del resultado (turnero-outcome)", () => {
  const mem = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
  };

  it("ida y vuelta: lo que devolvió el submit llega igual al resultado de ESE turno", () => {
    const st = mem();
    const o = outcomeFromSubmit(
      { bookingId: "bk_1", next: "reserved", initPoint: null, amountCents: null, manageLinkPath: MANAGE, confirmationEmailSent: true },
      { who: "anon", emailGiven: true },
    );
    rememberTurneroOutcome("bk_1", o, st);
    expect(readTurneroOutcome("bk_1", st)).toEqual({ ...OUT, emailSent: true, emailGiven: true });
    expect(readTurneroOutcome("bk_2", st)).toBeNull();
  });

  it("revalida al leer: un link de otro turno o de afuera se descarta; el vínculo solo cuenta con «Para mí»", () => {
    const st = mem();
    st.setItem(
      turneroOutcomeKey("bk_1"),
      JSON.stringify({
        who: "anon",
        manageLinkPath: "/booking/bk_9/gestionar?t=abc",
        icsLinkPath: "https://evil.test/booking/bk_1/ics?t=x",
        emailSent: "yes",
        emailGiven: true,
        portalLink: "linked",
      }),
    );
    expect(readTurneroOutcome("bk_1", st)).toEqual({
      who: "anon",
      manageLinkPath: null,
      icsLinkPath: null,
      emailSent: false,
      emailGiven: true,
      portalLink: null,
    });
    st.setItem(turneroOutcomeKey("bk_1"), "{no es json");
    expect(readTurneroOutcome("bk_1", st)).toBeNull();
    expect(readTurneroOutcome("bk_1", null)).toBeNull();
  });

  it("storage que tira (Safari privado, cuota): no rompe el submit ni el resultado", () => {
    const boom = { getItem: () => { throw new Error("x"); }, setItem: () => { throw new Error("x"); } };
    expect(() => rememberTurneroOutcome("bk_1", OUT, boom)).not.toThrow();
    expect(readTurneroOutcome("bk_1", boom)).toBeNull();
  });
});
