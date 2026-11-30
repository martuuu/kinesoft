"use client";

/**
 * Public booking wizard — what a stranger sees at `/c/<slug>/booking`.
 *
 * Steps:
 *   1. Profesional (skip if only one) — con filtros opcionales de sede y
 *      cobertura y la opción "Primer turno disponible" (B5.6)
 *   2. Servicio (los que ofrece el profesional: `practitionerIds`)
 *   3. Fecha + hora: ventana de 5 días hábiles de `listPublicSlotWindow` (TP-1, `wizard/slot-window-step.tsx`), o en
 *      modo "cualquiera" el primer horario libre de `findFirstPublicSlot`
 *   4. Tus datos — Google sign-in or HC form
 *   5. Confirmación: reserva sin cobro («Confirmar turno» → `/booking/<id>/ok`) o, si el consultorio cobra online
 *      (T5, C-TP8 `onlinePayment`), Mercado Pago con la cuenta del profesional: REQUIRED siempre; OPTIONAL según la
 *      elección del paciente, sin preselección (`wizard/payment-choice.tsx`). Adónde ir lo decide el `next` del server.
 *
 * The component is responsive: on desktop the steps run as a 2-column
 * layout (form left + summary right); on mobile they're a stack (VX2-d1:
 * todo en `public-booking.module.css`, sin `<style>` embebido ni reglas
 * `.booking-*` globales). State
 * is fully client-side; submission goes through the `submitPublicBooking`
 * server action which creates Patient + Booking (+ MP preference only when it charges online).
 * La lógica pura (filtros, rotación de la key, selección "cualquiera") está
 * en `lib/public-wizard-state.ts` con sus unit tests.
 */
import { useMemo, useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { LegalLinks } from "@/components/legal/legal-links";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { IconAlert, IconArrow, IconCheck, IconChevL, IconClock } from "@/components/ui/icons";
import { formatARS } from "@/lib/format";
import { submitPublicBooking } from "@/lib/public-booking";
import { toARDateKey } from "@/lib/datetime-ar";
import { paletteAttr } from "@/lib/brand-palettes";
import type { PublicClinic, PublicLocation, PrefillPatient } from "@/lib/public-booking-types";
import type { TenantVertical } from "@prisma/client";
import {
  amountDiffers,
  attemptSignature,
  canConfirmPayment,
  checkoutCopyFor,
  checkoutPricingFor,
  coverageInsurerPrefill,
  destinationAfterSubmit,
  durationFor,
  entryPractitionerHeading,
  filterPractitioners,
  findLocation,
  formatLocationAddress,
  initialWindowNav,
  initialWizardSelection,
  isTurneroContactComplete,
  isTurneroHcComplete,
  locationsForPractitioner,
  missingTurneroReason,
  nextAttempt,
  payNowFor,
  quotedForInterstitial,
  reconcileSelection,
  reservesWithoutOnlinePayment,
  servicesForAny,
  servicesForPractitioner,
  windowNavAt,
  wizardOnlinePaymentFor,
  wizardPolicyNoticeFor,
  insuredCoverageTextAfterContact,
  TURNERO_CONTACT_MISSING,
  type Attempt,
  type CheckoutCopy,
  type PayChoice,
  type WindowNav,
  type WizardFilters,
  type WizardSelection,
} from "@/lib/public-wizard-state";
import { PractitionerStep } from "./wizard/practitioner-step";
import { EmptyBox, StepHeader, focusStepHeadingWhenReady, formatWhenAR } from "./wizard/shared";
import type { DataStepSession, TurneroForWhom, TurneroPhoneField } from "./wizard/data-step";
import { rememberWaSaved } from "./wa-saved-flag";
import { outcomeFromSubmit, rememberTurneroOutcome } from "./turnero-outcome";
import { ClinicMark } from "./clinic-mark";
import { PlatformCredit } from "./platform-credit";
import { ClinicContact, clinicContactLinks } from "./clinic-contact";
import { lightThrownMessage } from "@/hooks/use-light-save";
import { PASSPORT_INVALID_COPY } from "@/lib/passport";
import { turneroPassportInvalid } from "./wizard/passport";
import s from "./public-booking.module.css";

// TP-3h: «Tus datos» + cobro online en un chunk diferido (ver cabecera de `wizard/data-step.tsx`). Un solo loader para
// los tres = un solo chunk; se precarga al llegar a «Fecha y hora» (`useEffect` de abajo) para que el paso 4 no espere.
const loadDataStep = () => import("./wizard/data-step");
const DataStep = dynamic(() => loadDataStep().then((m) => m.DataStep), { loading: () => <p className={s.loading}>Cargando…</p> });
const PaymentChoice = dynamic(() => loadDataStep().then((m) => m.PaymentChoice));
const PaymentInterstitial = dynamic(() => loadDataStep().then((m) => m.PaymentInterstitial));
// ZF3 (§26.10, turnero 115,9 / 115 kB): «Fecha y hora» (la ventana de 5 días y el primer turno disponible, ~3,7 kB gz)
// tampoco entra al first load. El wizard arranca SIEMPRE en el paso 0 o 1 (`initialWizardSelection`), así que el SSR
// no cambia; se precarga desde el paso 1 (efecto de abajo) para que «Continuar» no espere. Descartado mover
// `checkoutCopyFor` al chunk diferido (idea de ZB): el resumen lo usa desde el primer render del server.
const loadSlotWindow = () => import("./wizard/slot-window-step");
const loadFirstSlot = () => import("./wizard/first-slot-step");
const stepLoading = () => <p className={s.loading}>Cargando…</p>;
const SlotWindowStep = dynamic(() => loadSlotWindow().then((m) => m.SlotWindowStep), { loading: stepLoading });
const FirstSlotStep = dynamic(() => loadFirstSlot().then((m) => m.FirstSlotStep), { loading: stepLoading });
// CF3 (D-CF3-5): botón del WhatsApp del profesional para un paciente con obra social. Diferido: solo existe con obra
// social declarada (nunca en el SSR: los filtros arrancan vacíos) y trae el ícono + la llamada a `getInsuredContact`.
const InsuredContact = dynamic(() => import("./wizard/insured-contact").then((m) => m.InsuredContact));

export type PatientHC = {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  documentId: string;
  dateOfBirth: string;
  coverageInsurer: string;
  coveragePlan: string;
  emergencyName: string;
  emergencyPhone: string;
  notes: string;
  title: string;
  description: string;
  /** HF-TRN (M42e): pasaporte opcional (para un paciente extranjero); `""` = no lo dio. */
  passport: string;
};

const EMPTY_HC: PatientHC = {
  firstName: "",
  lastName: "",
  email: "",
  phone: "",
  documentId: "",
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

const STEPS = ["Profesional", "Servicio", "Fecha y hora", "Tus datos"] as const;
type Step = 0 | 1 | 2 | 3;

/**
 * EV1-C2: la vertical del consultorio, para el copy (Clínica general no es
 * kinesiología). Opcional: sin ella (o antes de que `getPublicClinic` la sume
 * a `PublicClinic`) el wizard muestra el copy de Kinesiología de siempre.
 */
type WizardClinic = PublicClinic & {
  vertical?: TenantVertical | null;
  /**
   * PP (D-PP-4 / E4): WhatsApp público del consultorio (`Tenant.whatsapp`, el que publican la sede y el directorio)
   * para «¿Dudas antes de reservar?». `PublicClinic` lo trae desde INT-W3 (H-TRN-2); queda acá solo como documentación
   * del campo que lee el wizard (el tipo se intersecta igual).
   */
  clinicWhatsapp?: string | null; // claim-ok: prisma/schema.prisma:58
};

/**
 * PP (H-CLAIM-6): ¿la identidad de «Para mí» se puede bloquear? Solo con la ficha VINCULADA precargada y completa (el
 * server la usa e ignora lo tipeado, pero el schema igual pide nombre, apellido y DNI: si la ficha vinculada no tiene
 * DNI se deja tipearlo). Puro, exportado para el test.
 */
export function selfIdentityLocked(
  session: DataStepSession | null,
  prefill: Pick<PrefillPatient, "firstName" | "lastName" | "documentId"> | null,
): boolean {
  return (
    !!session?.canBookForSelf &&
    !!session.linked &&
    !!prefill &&
    prefill.firstName.trim() !== "" &&
    prefill.lastName.trim() !== "" &&
    prefill.documentId.trim().length >= 4
  );
}

export function PublicBookingWizard({
  clinic,
  session,
  prefill,
  googleEnabled = true,
  initialPractitionerId = null,
  siteHref = null,
}: {
  clinic: WizardClinic;
  /** PP: con `canBookForSelf` (cuenta de paciente usable) ofrece «Para mí / Para otra persona»; `linked` bloquea la identidad. */
  session: DataStepSession | null;
  prefill: PrefillPatient | null;
  /**
   * [VX-Z · D-VX16] Google apagado en Supabase (`visibleOAuthProviders`) → no se ofrece: el botón llevaba a
   * `/login?error=provider_disabled`, un callejón para un paciente. Default `true` (el render test y la duda
   * —Supabase caído— lo muestran, igual que el login).
   */
  googleEnabled?: boolean;
  /** DIR-2d: `?pro=` del deep link del directorio. No reservable acá = se ignora (`initialWizardSelection`). */
  initialPractitionerId?: string | null;
  /** CF3 (SD-U): `/<slug>` si la sede digital del consultorio está publicada; la marca del nav vuelve a ella. */
  siteHref?: string | null;
}) {
  const singlePractitioner = clinic.practitioners.length === 1;
  // Piso del «Volver»: con el deep link se arranca en el paso 1 pero se puede volver a elegir profesional.
  const firstStep: Step = singlePractitioner ? 1 : 0;
  // Estado inicial en lógica pura (testeada): deep link válido o un solo profesional → paso 1 con él; si no, paso 0.
  const [initial] = useState(() => initialWizardSelection(clinic, initialPractitionerId));
  const [step, setStep] = useState<Step>(initial.step);
  // "pick" = eligió profesional; "any" = primer turno disponible con
  // cualquiera (el profesional lo resuelve `findFirstPublicSlot` en el paso 3).
  const [mode, setMode] = useState<"pick" | "any">(initial.mode);
  const [filters, setFilters] = useState<WizardFilters>({ insurerId: null, locationId: null });
  const [practitionerId, setPractitionerId] = useState<string | null>(initial.practitionerId);
  const [serviceId, setServiceId] = useState<string | null>(null);
  // TP-1: desde qué día pide la ventana de 5 días hábiles (+ pila de «Anteriores»). Antes era `dateISO`, un solo día.
  // Hoy en calendario AR: `toISOString().slice(0,10)` pasadas las 21:00 AR (00:00 UTC) arrancaba el wizard en mañana.
  const [windowNav, setWindowNav] = useState<WindowNav>(() => initialWindowNav(toARDateKey(new Date())));
  const [slotISO, setSlotISO] = useState<string | null>(null);
  // Sede del horario elegido (cada slot la trae; el submit la asigna sola en
  // el server: es solo para mostrar la dirección).
  const [slotLocationId, setSlotLocationId] = useState<string | null>(null);
  const [ownHc, setOwnHc] = useState<PatientHC>(() => {
    if (prefill) return { ...EMPTY_HC, ...prefill };
    if (session) {
      const [first, ...rest] = (session.fullName ?? "").split(" ");
      return {
        ...EMPTY_HC,
        email: session.email,
        firstName: first ?? "",
        lastName: rest.join(" ") ?? "",
      };
    }
    return EMPTY_HC;
  });
  // PP (C-PP3, D-PP-10): «Para mí / Para otra persona» solo con una cuenta de paciente usable; arranca en «Para mí»
  // (lo común). Cada opción tiene SUS datos: los de la cuenta no se mezclan con los de la otra persona (que arranca
  // vacía y no se autocompleta), y volver a «Para mí» devuelve lo que había.
  const [forWhom, setForWhom] = useState<TurneroForWhom | null>(session?.canBookForSelf ? "self" : null);
  const [otherHc, setOtherHc] = useState<PatientHC>(EMPTY_HC);
  const hc = forWhom === "other" ? otherHc : ownHc;
  const setHc: typeof setOwnHc = forWhom === "other" ? setOtherHc : setOwnHc;
  const identityLocked = forWhom === "self" && selfIdentityLocked(session, prefill);
  // «Para mí» usa el email de la cuenta (el server crea o usa la ficha con ese email, C-PP3): el contacto ya está.
  const { patient: contactHc, forWhom: submitForWhom } = turneroSubmitIdentity({ forWhom, session, hc });

  // Key de idempotencia POR INTENTO de este wizard (A2b-S-pub): un doble
  // click o un reintento tras un error de Mercado Pago reencuentran el mismo
  // turno; si el paciente cambia profesional/servicio/horario es otro intento
  // → key nueva (el server rechaza una key reusada con otros datos).
  // También aplica a "cualquier profesional": la firma usa el profesional que
  // devolvió `findFirstPublicSlot`.
  const attemptRef = useRef<Attempt | null>(null);
  const keyFor = (sig: string) => {
    attemptRef.current = nextAttempt(attemptRef.current, sig, newIdempotencyKey);
    return attemptRef.current.key;
  };

  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  // T3 (AS-D9 / C-AS3): el horario elegido dejó de ser reservable (paso nuevo, tope lleno, se ocupó).
  const [slotGone, setSlotGone] = useState<string | null>(null);

  const practitioner = clinic.practitioners.find((p) => p.id === practitionerId) ?? null;
  const service = clinic.services.find((s) => s.id === serviceId) ?? null;
  // TP-3h: cobro online de ESTE turno (profesional con cuenta usable + política) cotizado con el precio del servicio,
  // y la elección del paciente en OPTIONAL (null = no eligió; sin preselección, TP-UI-D5). Botón y resumen son copy:
  // adónde ir lo decide el `next` del server.
  const coverage = { insurerId: filters.insurerId, coverageInsurer: hc.coverageInsurer };
  // CF3 (D-CF3-1/3): con `serviceId`, la cotización de un particular con ESE profesional (`particularQuotes`); precio
  // oculto → `amountHidden` (sin número: el monto real se ve en el interstitial antes de Mercado Pago).
  const payment = wizardOnlinePaymentFor(clinic, practitionerId, service?.priceCents ?? 0, coverage, serviceId);
  const [payChoice, setPayChoice] = useState<PayChoice>(null);
  // WA-U4 (§26.5): la casilla de WhatsApp de «Tus datos». Vive acá (no en `DataStep`) para sobrevivir el «Atrás» y para
  // mandarla en el submit. GA WA2 (D-WA2-10): `null` = el paciente no la tocó → vale lo que diga el profesional elegido
  // (`turneroWaConsentBox`: tildada solo con los avisos por defecto del consultorio). Lo que tocó a mano manda, aunque
  // cambie de profesional: destildar es un acto suyo y no se lo volvemos a tildar.
  const [waChoice, setWaChoice] = useState<boolean | null>(null);
  const waConsent = waChoice ?? turneroWaConsentBox(clinic, practitionerId).preset;
  // GA WA2 · TEL-U-PUB: el valor que quedó en `hc` de cada teléfono que no sirve (incompleto, inválido, fijo en
  // «Celular»). Se guarda EL VALOR y no un booleano: si `hc` cambia por otro lado («Para mí» ↔ «Para otra persona»,
  // el prefill) la marca deja de aplicar sola, y sobrevive el «Atrás» (al volver, `PhoneInput` no re-avisa).
  const [phoneFlags, setPhoneFlags] = useState<TurneroPhoneFlags>({});
  const onPhoneValidity = (field: TurneroPhoneField, value: string, valid: boolean) =>
    setPhoneFlags((f) => turneroPhoneFlagsNext(f, field, value, valid));
  const phoneBlocked = turneroPhoneBlocked(phoneFlags, hc);
  // CF3: precio del resumen por profesional; con obra social declarada, sin precio y con el bloque de cobertura
  // (`pricing.insured`, decisión 1 de Martin). Con «cualquier profesional» sin resolver no hay precio (D-CF3-4).
  const pricing = checkoutPricingFor(clinic, practitionerId, serviceId, coverage);
  const checkout = checkoutCopyFor({
    payment,
    choice: payChoice,
    ...pricing,
    withoutOnlinePayment: reservesWithoutOnlinePayment(clinic, practitionerId, coverage, serviceId),
  });
  // D-CF3-12: entró por el link propio (`?pro=`) → «Turnos con {Nombre}» mientras siga con ese profesional; «Ver otros
  // profesionales» (solo con más de uno) vuelve al paso 0 y apaga el encabezado.
  const [entryActive, setEntryActive] = useState(true);
  const entryHeading =
    // En el paso 0 (volvió con «Atrás») está eligiendo entre todos: ahí el encabezado no aplica.
    entryActive && step > 0 && mode === "pick" && practitionerId === initialPractitionerId
      ? entryPractitionerHeading(clinic, initialPractitionerId)
      : null;
  const seeOtherPractitioners = () => {
    setEntryActive(false);
    setStep(0);
  };
  // Interstitial antes de navegar (TP-UI-D6 monto distinto; MP caído en OPTIONAL). `href` = adónde sigue.
  const [interstitial, setInterstitial] = useState<{ kind: "amount" | "hidden" | "unavailable" | "reserved"; amountCents: number | null; href: string } | null>(null);

  // Servicios del profesional elegido (`practitionerIds`, B3.2). En modo
  // "cualquiera": los que ofrece al menos un profesional que pasa los filtros.
  const visibleServices = useMemo(() => {
    if (mode === "any") return servicesForAny(clinic, filters);
    if (!practitionerId) return clinic.services;
    return servicesForPractitioner(clinic, practitionerId);
  }, [mode, practitionerId, filters, clinic]);

  const setSlot = (iso: string | null, locationId: string | null) => {
    if (iso) setSlotGone(null);
    setSlotISO(iso);
    setSlotLocationId(iso ? locationId : null);
  };

  const changeFilters = (next: WizardFilters) => {
    setFilters(next);
    // "Cualquiera" solo se ofrece con 2+ profesionales filtrados: si el
    // filtro deja uno o ninguno, la opción desaparece y no puede quedar
    // elegida sin verse.
    if (mode === "any" && filterPractitioners(clinic, next).length <= 1) setMode("pick");
    const kept = reconcileSelection(clinic, next, {
      practitionerId: mode === "pick" ? practitionerId : null,
      serviceId,
    });
    if (mode === "pick") setPractitionerId(kept.practitionerId);
    setServiceId(kept.serviceId);
    setSlot(null, null);
  };

  const pickPractitioner = (id: string) => {
    setMode("pick");
    setPractitionerId(id);
    if (serviceId && !servicesForPractitioner(clinic, id).some((s) => s.id === serviceId)) {
      setServiceId(null);
    }
    setSlot(null, null);
  };

  const pickAny = () => {
    setMode("any");
    setPractitionerId(null);
    if (serviceId && !servicesForAny(clinic, filters).some((s) => s.id === serviceId)) {
      setServiceId(null);
    }
    setSlot(null, null);
  };

  const applyFirstSlot = (sel: WizardSelection) => {
    setPractitionerId(sel.practitionerId);
    // La ventana arranca en el día encontrado: «Ver más horarios de X» muestra ese día y los 4 hábiles siguientes.
    setWindowNav(windowNavAt(sel.dateISO, toARDateKey(new Date())));
    setSlot(sel.slotISO, sel.slotLocationId);
  };

  // HF-TRN (M42e): un pasaporte tipeado que no pasa la regla del CHECK apaga «Confirmar» (el error va en el campo); vacío
  // = no lo dio. Misma regla que el server (`PatientHCSchema.passport`).
  const passportBad = turneroPassportInvalid(hc.passport);
  const canAdvance =
    (step === 0 && (mode === "any" || !!practitionerId)) ||
    (step === 1 && !!serviceId) ||
    (step === 2 && !!slotISO && !!practitionerId) ||
    // CF-FORM: misma regla que el submit (fecha opcional, «diagnóstico» según la vertical): `lib/public-wizard-state.ts`.
    // PP (H-CLAIM-6): teléfono O email (`contact: "either"`, lo que acepta el server desde PP).
    (step === 3 &&
      isTurneroHcComplete(contactHc, clinic.vertical, { contact: "either" }) &&
      !phoneBlocked &&
      !passportBad &&
      canConfirmPayment(payment, payChoice));
  // CF-ZF4 (M5): «Confirmar turno» apagado sin decir por qué cuando falta el campo obligatorio de la vertical (el
  // diagnóstico en Kinesiología, el motivo en General): se lo dice en texto, no solo con el color del botón.
  // PP (H-CLAIM-6): lo mismo sin teléfono ni email (`TURNERO_CONTACT_MISSING`, el mismo texto que devuelve el server).
  const reasonMissing =
    step === 3
      ? missingTurneroReason(hc, clinic.vertical)?.error ??
        (isTurneroContactComplete(contactHc) ? null : TURNERO_CONTACT_MISSING) ??
        (phoneBlocked ? TURNERO_PHONE_BLOCKER : null) ??
        (passportBad ? PASSPORT_INVALID_COPY : null)
      : null;

  const next = () => {
    if (!canAdvance) return;
    if (step === 3) {
      submit();
      return;
    }
    if (step === 2) {
      // Si filtró por una obra social, la precargamos en "Tus datos" (sin
      // pisar lo que ya haya: prefill o lo que escribió).
      setHc((h) => ({ ...h, coverageInsurer: coverageInsurerPrefill(h.coverageInsurer, clinic, filters.insurerId) }));
    }
    setStep((s) => (Math.min(3, s + 1) as Step));
  };
  const back = () => setStep((s) => Math.max(firstStep, s - 1) as Step);

  // VX-Z: foco al título del paso nuevo al avanzar/retroceder (también «Elegir profesional» desde el primer turno).
  // No en el primer render: robarle el foco a quien recién llega rompe el recorrido normal de la página.
  useEffect(() => {
    if (step >= 1) {
      void loadSlotWindow();
      void loadFirstSlot();
    }
    if (step >= 2) void loadDataStep();
  }, [step]);
  const cardRef = useRef<HTMLDivElement>(null);
  const prevStep = useRef(step);
  useEffect(() => {
    if (prevStep.current === step) return;
    prevStep.current = step;
    return focusStepHeadingWhenReady(cardRef.current);
  }, [step]);
  // ZB-2: el interstitial desmonta el paso «Tus datos» y el foco caía al body; va a su título (con scroll arriba: en
  // 390 px el botón que lo abrió quedaba al pie). `WhenReady`: el interstitial es `dynamic` y su primer render suspende,
  // así que el título no está todavía cuando corre este efecto (hallazgo de TP-E, ver `wizard/shared.tsx`).
  useEffect(() => {
    if (!interstitial) return;
    window.scrollTo({ top: 0 });
    return focusStepHeadingWhenReady(cardRef.current);
  }, [interstitial]);

  const submit = () => {
    if (pending) return;
    setError(null);
    if (!practitionerId || !serviceId || !slotISO) {
      setError("Faltan datos para confirmar.");
      return;
    }
    // CF5-F: try/catch explícito (no `useSaveAction`: el turnero no puede cargar toast/modal/step-up, guard
    // `public-surface-imports`, y su presupuesto es 135 kB). Antes, sin red o con un deploy nuevo, el throw llegaba al
    // error boundary y el paciente perdía sus datos. El reintento usa la misma `idempotencyKey`: mismo turno (TP-D29).
    start(async () => {
      try {
        await submitOnce();
      } catch (err) {
        const msg = lightThrownMessage(err);
        if (msg === null) throw err;
        setError(msg);
      }
    });
  };

  /** El envío en sí (lo que antes vivía adentro de la transition). Los faltantes ya los atajó `submit`. */
  const submitOnce = async () => {
    if (!practitionerId || !serviceId || !slotISO) return;
    const r = await submitPublicBooking({
      tenantSlug: clinic.slug,
      idempotencyKey: keyFor(attemptSignature({ practitionerId, serviceId, slotISO })),
      practitionerId,
      serviceId,
      scheduledFor: slotISO,
      patient: contactHc,
      payNow: payNowFor(payment, payChoice),
      waConsent: waConsentForSubmit(clinic, practitionerId, waConsent),
      // PP (C-PP3): solo con una cuenta de paciente usable; sin ella, ausente (turnero anónimo, no se lee la sesión).
      ...(submitForWhom ? { forWhom: submitForWhom } : {}),
    });
    if (!r.ok) {
      // T3: el server marca `fieldErrors.scheduledFor` cuando el horario ya no se puede reservar: volver a la ventana
      // (se recarga al montar) sin el horario elegido, en vez de dejar al paciente trabado en «Tus datos».
      if (r.fieldErrors?.scheduledFor) {
        setSlot(null, null);
        setSlotGone(r.error);
        setStep(2);
        return;
      }
      setError(r.error);
      return;
    }
    // WA-U4: la confirmación dice «Te vamos a avisar por WhatsApp» solo con `saved` (marca en la sesión del navegador,
    // ver `wa-saved-flag`: sobrevive también la ida y vuelta de Mercado Pago).
    rememberWaSaved(r.data.bookingId, r.data.whatsappConsent); // claim-ok: lib/public-booking-types.ts:92
    // PP (H-CLAIM-6, R7): link de gestión, mail enviado y vínculo para el resultado (misma marca de sesión).
    rememberTurneroOutcome(
      r.data.bookingId,
      outcomeFromSubmit(r.data, { who: forWhom ?? "anon", emailGiven: contactHc.email.trim() !== "" }),
    );
    // `reserved` → resultado (/ok); `checkout` → Mercado Pago. Navegación dura (`location.assign`, TP-UI-D3: sin
    // tocar la CSP) a propósito: el resultado consulta el estado real y no hay nada del wizard que conservar.
    // Antes de irse, el interstitial si el server cobra otro monto (TP-UI-D6) o si Mercado Pago no respondió en
    // OPTIONAL (el turno quedó reservado). REQUIRED con MP caído llega como error y el reintento usa la misma key,
    // o sea el mismo cobro (TP-D29).
    if (r.data.notice === "payment-unavailable") {
      setInterstitial({ kind: "unavailable", amountCents: null, href: destinationAfterSubmit(r.data) });
    } else if (amountDiffers(r.data, quotedForInterstitial(payment, checkout.online))) {
      // TP-ZF2: `reserved` acá = el wizard cotizó un cobro y el server no cobró (copago $ 0): se avisa en vez de ir
      // directo a `/ok` después de prometer «Pagar y reservar».
      setInterstitial({
        // CF3 (D-CF3-3): con el precio oculto no hubo número que «cambie»: el interstitial lo muestra por primera vez.
        kind: r.data.next === "reserved" ? "reserved" : payment?.amountHidden ? "hidden" : "amount",
        amountCents: r.data.amountCents,
        href: destinationAfterSubmit(r.data),
      });
    } else {
      window.location.assign(destinationAfterSubmit(r.data));
    }
  };

  return (
    // BR-P: los colores del consultorio (`Tenant.palette`, la elige el titular en «Sitio web» o Plataforma). Antes el
    // turnero recibía `clinic.palette` y no la usaba: todos salían Celeste. Sky o un valor desconocido = sin atributo.
    <div className={`k-app ${s.root}`} data-palette={paletteAttr(clinic.palette)}>
      <Nav clinic={clinic} session={session} siteHref={siteHref} />
      <Header
        clinic={clinic}
        step={step}
        heading={entryHeading}
        onSeeOthers={entryHeading && !singlePractitioner ? seeOtherPractitioners : null}
      />

      <main className={s.body}>
        <Card glass className={s.card}>
          <div ref={cardRef} className={s.stepBody}>
          {step === 0 && (
            <PractitionerStep
              clinic={clinic}
              filters={filters}
              onFiltersChange={changeFilters}
              mode={mode}
              value={practitionerId}
              onPick={pickPractitioner}
              onAny={pickAny}
            />
          )}
          {step === 1 && (
            <ServiceStep
              clinic={clinic}
              services={visibleServices}
              practitionerId={mode === "pick" ? practitionerId : null}
              declaredObraSocial={!!pricing.insured}
              value={serviceId}
              onChange={(id) => {
                setServiceId(id);
                // changing service might invalidate the slot
                setSlot(null, null);
                // En modo "cualquiera" el profesional sale del servicio.
                if (mode === "any") setPractitionerId(null);
              }}
            />
          )}
          {step === 2 && slotGone && (
            <div className="k-alert" role="alert">
              <IconAlert size={18} />
              <span>{slotGone}</span>
            </div>
          )}
          {step === 2 && mode === "pick" && practitionerId && serviceId && (
            <SlotWindowStep
              tenantSlug={clinic.slug}
              practitionerId={practitionerId}
              serviceId={serviceId}
              locations={locationsForPractitioner(clinic, practitionerId)}
              locationId={filters.locationId}
              onLocationChange={(locationId) => {
                // La sede de la grilla ES el filtro del paso 1: un solo estado.
                setFilters((f) => ({ ...f, locationId }));
                setSlot(null, null);
              }}
              nav={windowNav}
              setNav={setWindowNav}
              slotISO={slotISO}
              setSlot={setSlot}
            />
          )}
          {step === 2 && mode === "any" && serviceId && (
            <FirstSlotStep
              clinic={clinic}
              serviceId={serviceId}
              filters={filters}
              onFound={applyFirstSlot}
              onClear={() => {
                setPractitionerId(null);
                setSlot(null, null);
              }}
              onPickPractitioner={() => {
                setMode("pick");
                setPractitionerId(null);
                setSlot(null, null);
                setStep(firstStep);
              }}
              onMoreTimes={() => {
                // Queda el profesional, el día y el horario encontrados; la
                // grilla los muestra y permite cambiar.
                setMode("pick");
              }}
            />
          )}
          {step === 3 && !interstitial && (
            <DataStep
              clinic={clinic}
              session={session}
              googleEnabled={googleEnabled}
              hc={hc}
              setHc={setHc}
              error={error}
              payment={payment && <PaymentChoice payment={payment} choice={payChoice} onChange={setPayChoice} />}
              waConsent={waConsent}
              onWaConsentChange={setWaChoice}
              practitionerId={practitionerId}
              onPhoneValidity={onPhoneValidity}
              forWhom={forWhom}
              onForWhomChange={setForWhom}
              identityLocked={identityLocked}
            />
          )}
          {interstitial && (
            <PaymentInterstitial
              kind={interstitial.kind}
              amountCents={interstitial.amountCents}
              onContinue={() => window.location.assign(interstitial.href)}
            />
          )}
          </div>

          {/* HF-TRN (pedido de Martin del 29-nov): en los pasos de elegir (profesional, servicio y sobre todo «Fecha y
              hora», cuya ventana de 5 días es larga) «Continuar» quedaba al pie de la tarjeta y casi nunca se veía: la
              barra va PEGADA abajo (`position: sticky`, solo CSS) mientras la tarjeta sigue más abajo de la pantalla, en
              todo ancho. En «Tus datos» no: ahí el botón va después del formulario, con el motivo de por qué está apagado.
              En celular la barra repite el horario elegido (el resumen va debajo de la tarjeta y no se ve). */}
          {!interstitial && <footer className={step < 3 ? `${s.actions} ${s.actionsSticky}` : s.actions} data-sticky-actions={step < 3 ? "" : undefined}>
            {step > firstStep ? (
              <Button variant="ghost" size="md" onClick={back} disabled={pending}>
                <IconChevL size={12} /> Atrás
              </Button>
            ) : (
              <span />
            )}
            {step === 2 && slotISO && (
              <span className={s.actionsPick} data-actions-pick="">
                {formatSlotShortAR(slotISO)}
              </span>
            )}
            <Button variant="primary" size="md" onClick={next} busy={pending} disabled={!canAdvance}>
              {step === 3
                ? pending
                  ? checkout.ctaPending
                  : checkout.cta
                : "Continuar"}{" "}
              <IconArrow size={14} />
            </Button>
          </footer>}
          {/* CF-ZF4 (M5): la región vive montada en el paso 3 para que el lector anuncie cuando aparece o se va. */}
          {!interstitial && step === 3 && (
            <p
              data-turnero-confirm-blocker
              aria-live="polite"
              style={{ margin: 0, fontSize: 13, color: "var(--navy-500)", textAlign: "right", minHeight: "1.4em" }}
            >
              {reasonMissing}
            </p>
          )}
        </Card>

        <SummaryAside
          clinic={clinic}
          practitioner={practitioner}
          anyPractitioner={mode === "any"}
          service={service}
          slotISO={slotISO}
          location={findLocation(clinic, slotLocationId)}
          checkout={checkout}
          cancellationNote={payment?.cancellationNote ?? null}
        />
      </main>

      {/* VX-Z: como `BookingFrame` (booking-unavailable.tsx): adelante la marca del consultorio. PP (decisión 4): la
          plataforma solo como crédito en TEXTO chico (antes iba el sello de la app). */}
      {/* LG-P: links legales en su propia fila (a 360 px no entran al lado de «Turnos online con»). */}
      <footer className={s.foot} style={{ flexWrap: "wrap" }}>
        <PlatformCredit />
        <LegalLinks block />
      </footer>
    </div>
  );
}

type WaBoxClinic = Pick<PublicClinic, "whatsappNoticesByPractitioner" | "whatsappConsentDefault">; // claim-ok: lib/public-booking-types.ts:92

/**
 * GA WA2 (WA2-CONS, D-WA2-10) · La casilla de WhatsApp para el profesional elegido. Puro (testeado).
 *   - `shown`: el turno de ESE profesional sale avisado (`whatsappNoticesByPractitioner[practitionerId]`, C-WA2-1: el
 *     remitente es el número del consultorio o el del profesional). Sin profesional resuelto o sin la clave, no hay
 *     casilla. Antes miraba `whatsappNotices` (todo el consultorio): con avisos por profesional, prometía avisos que
 *     con otro profesional no salen.
 *   - `preset`: arranca tildada (con el texto legal a la vista) solo si además el consultorio activó los avisos por
 *     defecto (`whatsappConsentDefault`).
 */
export function turneroWaConsentBox(
  clinic: WaBoxClinic,
  practitionerId: string | null
): { shown: boolean; preset: boolean } {
  const shown = !!practitionerId && clinic.whatsappNoticesByPractitioner?.[practitionerId] === true; // claim-ok: lib/public-booking-types.ts:92
  return { shown, preset: shown && clinic.whatsappConsentDefault === true };
}

/**
 * WA-U4: `waConsent` del submit. Solo con la casilla tildada y a la vista (el turno de ese profesional sale avisado,
 * `turneroWaConsentBox`); si no, ausente (el server no escribe nada ni devuelve `whatsappConsent`). Nunca `false`:
 * destildada = no se pidió, no es una baja (el turnero anónimo no revoca ni re-otorga nada por un DNI, hallazgo H-1 de
 * WA-S8). Sin `preset` (WA2-CONS): el turnero no audita el consentimiento (T6); lo decide Z con el abogado.
 */
export function waConsentForSubmit(
  clinic: WaBoxClinic,
  practitionerId: string | null,
  checked: boolean
): true | undefined {
  return turneroWaConsentBox(clinic, practitionerId).shown && checked ? true : undefined;
}

/**
 * HF-TRN: el horario elegido en la barra pegada de «Fecha y hora» (celular y tablet), corto para que entre entre «Atrás» y
 * «Continuar» a 390 px («lun 30/11 · 10:00»; con «lun, 30 nov, 10:00» se cortaba). 24 h y hora AR, como `formatWhenAR`.
 */
export function formatSlotShortAR(iso: string): string {
  const parts = new Intl.DateTimeFormat("es-AR", {
    weekday: "short",
    day: "numeric",
    month: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "America/Argentina/Buenos_Aires",
  }).formatToParts(new Date(iso));
  const v = (t: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === t)?.value ?? "";
  return `${v("weekday").replace(/\.$/, "")} ${v("day")}/${v("month")} · ${v("hour")}:${v("minute")}`;
}

/** GA WA2 · TEL-U-PUB: texto de por qué «Confirmar» está apagado con un teléfono que no sirve (el error va en el campo). */
export const TURNERO_PHONE_BLOCKER = "Revisá el teléfono antes de confirmar.";

/** Por teléfono, el valor de `hc` que quedó marcado como «no sirve» (ausente = sirve o vacío). */
export type TurneroPhoneFlags = Partial<Record<TurneroPhoneField, string>>;

/** Puro (testeado): la marca nueva tras un cambio del teléfono. */
export function turneroPhoneFlagsNext(
  flags: TurneroPhoneFlags,
  field: TurneroPhoneField,
  value: string,
  valid: boolean
): TurneroPhoneFlags {
  if (!valid) return flags[field] === value ? flags : { ...flags, [field]: value };
  if (!(field in flags)) return flags;
  const next = { ...flags };
  delete next[field];
  return next;
}

/** Puro (testeado): ¿algún teléfono de `hc` es el que quedó marcado? Bloquea «Confirmar». */
export function turneroPhoneBlocked(flags: TurneroPhoneFlags, hc: Pick<PatientHC, TurneroPhoneField>): boolean {
  return (["phone", "emergencyPhone"] as const).some((k) => flags[k] !== undefined && flags[k] === hc[k]);
}

/**
 * PP (C-PP3, H-CLAIM-6): identidad que viaja en el submit, según para quién es el turno. Puro (testeado).
 *   - «Para mí»: el email es el de la CUENTA (el server crea o usa la ficha con ese email; lo tipeado no cuenta).
 *   - «Para otra persona»: lo tipeado para esa persona (su email puede quedar vacío si dejó celular).
 *   - Sin sesión de paciente: el turnero anónimo de siempre y SIN `forWhom` (el server no lee la sesión).
 * El email siempre recortado y en minúsculas, como antes.
 */
export function turneroSubmitIdentity<T extends { email: string }>(p: {
  forWhom: TurneroForWhom | null;
  session: Pick<DataStepSession, "email"> | null;
  hc: T;
}): { patient: T; forWhom: TurneroForWhom | undefined } {
  const email = p.forWhom === "self" && p.session ? p.session.email : p.hc.email;
  return { patient: { ...p.hc, email: email.trim().toLowerCase() }, forWhom: p.forWhom ?? undefined };
}

/** UUID v4 (el server lo valida). `randomUUID` exige contexto seguro; fallback a `getRandomValues`. */
function newIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function Nav({
  clinic,
  session,
  siteHref = null,
}: {
  clinic: PublicClinic;
  session: { email: string } | null;
  siteHref?: string | null;
}) {
  const brand = (
    <>
      {siteHref && <span aria-hidden="true">←</span>}
      {/* PP (UI-TRN-BR, decisión 4): el logo del consultorio si subió uno (`/<slug>/logo`, D-PP-15); si no, o mientras
          carga, su monograma. Nunca el logo de la plataforma al lado. */}
      <ClinicMark name={clinic.name} logoUrl={clinic.logoUrl ?? null} monoClassName={s.navMono} size={32} />
      <p className={s.navClinic}>
        {siteHref && <span className="k-sr-only">Volver al sitio de </span>}
        {clinic.name}
      </p>
    </>
  );
  return (
    <header className={`k-glass ${s.nav}`}>
      {/* VX-Z: la marca es la DEL CONSULTORIO (monograma + nombre, como `BookingFrame`): el paciente llegó por su link
          y no conoce la app. La marca de la app queda chica en el pie. El nombre es un `<p>`: la única h1 es la del head. */}
      {/* CF3 (SD-U): con la sede digital publicada, «← {Consultorio}» vuelve a `/<slug>` (link plano: es otra página). */}
      {siteHref ? (
        <a href={siteHref} className={`${s.navBrand} ${s.navLink}`} style={{ color: "inherit", minHeight: 44 }}>
          {brand}
        </a>
      ) : (
        <div className={s.navBrand}>{brand}</div>
      )}
      <div className={s.navSpacer} />
      {/* VX2-d1 (AUDIT `turnero-texto-fijo-lun-sab`): antes «lun-sáb 8 a 19hs» fijo para todos. Ahora el resumen de
          las franjas reales (`summarizeOpeningHours`); sin franjas vigentes no se muestra nada. */}
      {/* CF6d (C-QF-PUB, `error.jpeg` del 18-nov): en celular el horario baja a su propia fila, en UNA línea con
          elipsis (antes partía en dos y, con el `flex-wrap`, la cápsula se hacía gigante). El texto completo sigue en
          el DOM (el lector de pantalla lo lee entero) y en `title` (puntero). */}
      {clinic.openingSummary && (
        <span className={s.navHours} title={clinic.openingSummary}>
          <IconClock size={14} />
          <span className="k-sr-only">Horario de atención: </span>
          <span className={s.navHoursText}>{clinic.openingSummary}</span>
        </span>
      )}
      {/* VX-Z: «Iniciar sesión» lleva SIEMPRE al portal (ingreso por email o Google, con su propio criterio). Antes,
          con Google prendido, era un form POST directo a Google: quien no tiene Google se quedaba sin entrar, y el
          mismo texto hacía dos cosas distintas según la config. Google sigue ofrecido en «Tus datos» (`DataStep`).
          CF6d: `navLogin` lo deja en la primera fila, a la derecha del nombre, sin partirse. */}
      <Link href="/portal" className={`${s.navLink} ${s.navLogin}`}>
        {session ? "Mis turnos" : "Iniciar sesión"}
      </Link>
    </header>
  );
}

function Header({
  clinic,
  step,
  heading = null,
  onSeeOthers = null,
}: {
  clinic: PublicClinic;
  step: Step;
  /** D-CF3-12: «Turnos con {Nombre}» con el link propio; null = «Reservá tu turno». Sigue siendo la única h1. */
  heading?: string | null;
  onSeeOthers?: (() => void) | null;
}) {
  return (
    <div className={s.head}>
      {/* CF6d (C-QF-PUB): sin el eyebrow con el nombre del consultorio: repetía la marca del header, justo arriba, y en
          celular empujaba el paso 1 fuera de la primera pantalla. */}
      {/* VX2-d1: sin «en 30 segundos» (§3: solo claims con evidencia; nadie lo midió). */}
      <h1 className={`k-display ${s.title}`}>{heading ?? "Reservá tu turno"}</h1>
      {onSeeOthers && (
        <button type="button" className={s.otherPros} onClick={onSeeOthers}>
          Ver otros profesionales
        </button>
      )}
      <Steps step={step} hidePractitioner={clinic.practitioners.length === 1} />
    </div>
  );
}

/**
 * CF6d (C-QF-PUB): en celular (< 561 px) el stepper es «Paso 1 de 4 · Profesional» + 4 puntos en una línea; antes las
 * cuatro etiquetas no entraban y «4 Tus datos» bajaba a una segunda línea (`error.jpeg`). Es el mismo markup para todos
 * los anchos (sin JS de medición): la línea compacta es `aria-hidden` (repite lo que dice la lista) y en celular las
 * etiquetas de la lista quedan solo para el lector de pantalla (`.stepLabel`). Desde 561 px, el stepper de antes.
 */
function Steps({ step, hidePractitioner }: { step: Step; hidePractitioner: boolean }) {
  const items = STEPS.filter((_, i) => !(hidePractitioner && i === 0));
  const offset = hidePractitioner ? 1 : 0;
  const current = Math.min(Math.max(step - offset, 0), items.length - 1);
  return (
    <div className={s.stepsBar}>
      <p className={s.stepsNow} aria-hidden="true">{`Paso ${current + 1} de ${items.length} · ${items[current]}`}</p>
      <ol className={s.steps} aria-label="Pasos de la reserva">
        {items.map((label, idx) => {
          const i = idx + offset;
          const done = step > i;
          const active = step === i;
          return (
            <li
              key={label}
              className={`${s.step} ${active ? s.stepActive : done ? s.stepDone : ""}`}
              aria-current={active ? "step" : undefined}
            >
              <span className={s.stepDot} aria-hidden>
                {done ? <IconCheck size={12} stroke={3} /> : idx + 1}
              </span>
              <span className={s.stepLabel}>{label}</span>
              {done && <span className="k-sr-only"> (listo)</span>}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

// ─── Step 0 ─ Practitioner: components/booking/wizard/practitioner-step.tsx

// ─── Step 1 ─ Service ──────────────────────────────────────────────────
/** Exportado para el render test (CF3 PR-W): «cualquier profesional» y obra social no se alcanzan por render estático. */
export function ServiceStep({
  clinic,
  services,
  practitionerId,
  declaredObraSocial,
  value,
  onChange,
}: {
  clinic: PublicClinic;
  services: PublicClinic["services"];
  /** Para la duración y el precio por profesional; null = modo "cualquiera". */
  practitionerId: string | null;
  /** CF3 (decisión 1): declaró obra social → sin precio (el valor depende de su cobertura, lo dice el resumen). */
  declaredObraSocial: boolean;
  value: string | null;
  onChange: (id: string) => void;
}) {
  // Martin (05-nov): el paso de servicio no muestra precios. El valor aparece recién en el resumen, cuando ya hay
  // servicio y horario elegidos (`SummaryAside`).
  const subtitle = declaredObraSocial
    ? "Cada servicio tiene su duración. El valor depende de tu cobertura."
    : "Cada servicio tiene su duración. El valor lo ves en el resumen cuando elegís el horario.";
  return (
    <>
      <StepHeader title="¿Qué servicio necesitás?" subtitle={subtitle} />
      {services.length === 0 ? (
        <EmptyBox>No hay servicios para reservar online con esta elección. Volvé y probá otra.</EmptyBox>
      ) : (
        <div className={s.list}>
          {services.map((sv) => (
            <button
              key={sv.id}
              type="button"
              aria-pressed={sv.id === value}
              onClick={() => onChange(sv.id)}
              className={`${s.choice} ${s.choiceRow}`}
            >
              <div className={s.choiceMain}>
                <div className={s.choiceTitle}>{sv.name}</div>
                {sv.description && <div className={s.choiceSub}>{sv.description}</div>}
                <div className={s.choiceMeta}>{durationFor(sv, practitionerId)} min</div>
              </div>
            </button>
          ))}
        </div>
      )}
    </>
  );
}

// ─── Step 2 ─ Slot: components/booking/wizard/slot-window-step.tsx (TP-1: ventana de 5 días hábiles)

// ─── Step 3 ─ Patient HC: components/booking/wizard/data-step.tsx (TP-3h: diferido junto con el cobro online)

/** Exportado para el render test (TP-0): con un servicio elegido no se llega por render estático del wizard. */
export function SummaryAside({
  clinic,
  practitioner,
  anyPractitioner,
  service,
  slotISO,
  location,
  checkout,
  cancellationNote = null,
}: {
  clinic: WizardClinic;
  practitioner: PublicClinic["practitioners"][number] | null;
  /** Modo "Primer turno disponible": antes de resolverlo no hay nombre. */
  anyPractitioner: boolean;
  service: PublicClinic["services"][number] | null;
  slotISO: string | null;
  /** Sede del horario elegido (cada slot trae la suya). */
  location: PublicLocation | null;
  checkout: CheckoutCopy;
  /** Nota de cancelación de la política (≤280), en texto plano: React la escapa, nunca HTML. */
  cancellationNote?: string | null;
}) {
  const when = slotISO ? formatWhenAR(slotISO) : null;
  const address = location ? formatLocationAddress(location) : "";
  // BC3 C-AUS10: la política DEL PROFESIONAL elegido (plazos, seña y multa), con las líneas armadas en el server
  // (`bookingPolicies`); con el servicio, las de ese servicio (la multa en % en pesos, §H-8). Sin servicio todavía no:
  // la línea del cargo cambiaría al elegirlo.
  const policyLines = practitioner && service ? wizardPolicyNoticeFor(clinic, practitioner.id, service.id) : [];
  // CF3 ZF3: `getInsuredContact` dijo que no para ESTE profesional (cambiar de profesional vuelve al texto con nombre).
  const [failedFor, setFailedFor] = useState<{ pid: string | null } | null>(null);
  const contactFailed = !!failedFor && failedFor.pid === (practitioner?.id ?? null);
  // VX2-d1 (handoff 12): fuera la tarjeta «100% seguro» + «Tu información clínica está cifrada»: sin evidencia
  // (guard `tests/unit/public-claims.test.ts`).
  return (
    <aside className={s.summary} aria-label="Resumen del turno">
      <Card glass className={s.summaryCard}>
        <h2 className={`k-display ${s.summaryTitle}`}>Tu turno</h2>
        <dl className={s.rows}>
          <Row label="Consultorio" value={clinic.name} />
          <Row label="Profesional" value={practitioner?.name ?? (anyPractitioner ? "Primer disponible" : "—")} />
          <Row
            label="Servicio"
            value={service ? service.name : "—"}
            sub={service ? `${durationFor(service, practitioner?.id ?? null)} min` : undefined}
          />
          <Row label="Fecha y hora" value={when ?? "—"} />
          {location && <Row label="Dónde" value={location.name} sub={address || undefined} />}
        </dl>
        <div className={s.total}>
          {/* Sin servicio u horario elegido: «—» (Martin, 05-nov: el valor se muestra recién con el horario elegido).
              Elegido, sin cobro y con precio 0: sin fila (antes «$ 0», H-TP2). */}
          {(!service || !slotISO || checkout.showTotal) && !(service && slotISO && checkout.insured) && (
            <div className={s.totalRow}>
              <span className={s.totalLabel}>{checkout.totalLabel}</span>
              <span className={`k-display ${s.totalValue}`}>{service && slotISO ? formatARS(checkout.totalCents) : "—"}</span>
            </div>
          )}
          {slotISO && checkout.split && (
            <>
              <div className={s.totalRow}>
                <span className={s.totalLabel}>{"Seña a pagar ahora"}</span>
                <span className={s.splitValue}>{formatARS(checkout.split.nowCents)}</span>
              </div>
              <div className={s.totalRow}>
                <span className={s.totalLabel}>{"Resto en el consultorio"}</span>
                <span className={s.splitValue}>{formatARS(checkout.split.restCents)}</span>
              </div>
            </>
          )}
          {/* CF3 (D-CF3-5): con obra social no hay número; el texto y, con opt-in, el WhatsApp del profesional al tocar. */}
          {service && slotISO && checkout.insured && (
            <>
              <div className={s.totalRow}>
                <span className={s.totalLabel}>Valor del turno</span>
                <span className={s.splitValue}>Según tu cobertura</span>
              </div>
              {/* El texto va afuera del chunk diferido para que se vea en el primer render (InsuredContact es
                  `next/dynamic`). CF3 ZF3: si la action dice que no, `onFallback` lo cambia al del consultorio (antes
                  quedaban los dos: «Consultá con {Nombre}…» y, debajo, «Consultá tu cobertura con el consultorio»). */}
              <p className={s.insuredText}>
                {contactFailed
                  ? insuredCoverageTextAfterContact(practitioner?.name ?? null, checkout.insured.contactAvailable, true)
                  : checkout.insured.text}
              </p>
              <InsuredContact
                slug={clinic.slug}
                practitionerId={practitioner?.id ?? null}
                contactAvailable={checkout.insured.contactAvailable}
                practitionerName={practitioner?.name ?? null}
                clinicPhone={clinic.clinicPhone ?? null}
                onFallback={() => setFailedFor({ pid: practitioner?.id ?? null })}
              />
            </>
          )}
          <p className={s.totalNote}>{checkout.note}</p>
          {cancellationNote && <p className={s.cancelNote}>{cancellationNote}</p>}
          {policyLines.length > 0 && (
            <p className={s.cancelNote} data-policy-notice="">
              {policyLines.join("\n")}
            </p>
          )}
        </div>
        {/* PP (D-PP-4 / E4): WhatsApp y teléfono del consultorio para dudas antes de reservar, en todos los pasos. */}
        <ClinicContact
          clinicName={clinic.name}
          // claim-ok: prisma/schema.prisma:58
          links={clinicContactLinks({ whatsapp: clinic.clinicWhatsapp, phone: clinic.clinicPhone })}
          classes={{ root: s.contact, title: s.contactTitle, row: s.contactRow, link: s.contactLink }}
        />
      </Card>
    </aside>
  );
}

function Row({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className={s.row}>
      <dt className={s.rowLabel}>{label}</dt>
      <dd className={s.rowValue}>
        {value}
        {sub && <span className={s.rowSub}>{sub}</span>}
      </dd>
    </div>
  );
}
