"use client";

/**
 * Paso «Tus datos» del turnero (último paso) + el cobro online de T5 (`./payment-choice`). TP-3h: vive en su propio
 * módulo y el wizard lo baja con `next/dynamic` (precargado al llegar a «Fecha y hora»), así el first load del turnero
 * no carga el formulario ni el cobro hasta que hacen falta: con el cobro adentro, el turnero medía 115,9 kB gz contra un
 * techo de 115 (§25.11, `perf:bundle --explain`). Exportado también para el render test (VX2-d1): el paso 4 no se
 * alcanza con un render estático del wizard.
 */
import { useState } from "react";
import { Field } from "@/components/ui/field";
import { PhoneInput, type PhoneChangeMeta } from "@/components/ui/phone-input";
import { PHONE_INPUT_COPY } from "@/components/ui/phone-input-logic";
import { GoogleIcon } from "@/components/ui/brand-icons";
import { IconAlert } from "@/components/ui/icons";
import type { PublicClinic } from "@/lib/public-booking-types";
import { turneroReasonField } from "@/lib/public-wizard-state";
import { PASSPORT_INPUT_MAX, PASSPORT_INVALID_COPY } from "@/lib/passport";
import type { TenantVertical } from "@prisma/client";
import type { PatientHC } from "../public-booking-wizard";
import { turneroPassportInvalid } from "./passport";
import { StepHeader } from "./shared";
import s from "../public-booking.module.css";

export { PaymentChoice, PaymentInterstitial } from "./payment-choice";

type WizardClinic = PublicClinic & { vertical?: TenantVertical | null };

/**
 * BORRADOR (C-WA9): el texto legal lo revisa Martin antes de pasar WhatsApp a live (igual que `WA_CONSENT_TEXT`).
 *
 * WA-U4 (§26.5, C-WA9): copia literal de `WA_CONSENT_TEXT` (`lib/whatsapp/copy.ts`), con paridad fijada por
 * `tests/unit/render/wa-u4-turnero.test.tsx`. No se importa: el módulo de copy trae todas las etiquetas de la UI de
 * WhatsApp y el turnero mide 114,3 de 115 kB (TV-I). Si Martin cambia el texto legal, cambia acá también (el test
 * falla hasta que coincidan) y sube `WA_CONSENT_VERSION`.
 */
export const TURNERO_WA_CONSENT_TEXT = // claim-ok: lib/public-booking-types.ts:92
  "Vas a recibir por WhatsApp avisos de tus turnos (cuando se agendan, se reprograman, se cancelan y el día anterior) desde el número del consultorio o del profesional que te atiende. Los mensajes no incluyen datos de salud. Podés darte de baja cuando quieras respondiendo BAJA.";
export const TURNERO_WA_CONSENT_LABEL = "Quiero recibir avisos de mis turnos por WhatsApp"; // claim-ok: lib/public-booking-types.ts:92

/**
 * OAuth de Google del turnero (paso «Tus datos»): form POST a la ruta canónica `/api/auth/oauth/google` (PL-2e; el
 * alias viejo `/api/auth/google` sigue vivo para otros llamadores). POST porque un `<Link>` GET daba 405 (A3b-S-auth).
 */
function googleAction(slug: string) {
  return `/api/auth/oauth/google?next=${encodeURIComponent(`/c/${slug}/booking`)}`;
}

/** PP (C-PP3, D-PP-10): para quién es el turno cuando hay una sesión de paciente usable; null = turnero anónimo. */
export type TurneroForWhom = "self" | "other";

/** La sesión que ve el paso: la de `loadPublicBookingPage` (con `canBookForSelf` / `linked` desde PP). */
export type DataStepSession = { email: string; fullName: string | null; canBookForSelf?: boolean; linked?: boolean };

/** PP0-e (gate de Martin): en Kinesiología el obligatorio se rotula así, para que quien no tiene diagnóstico médico sepa qué escribir. */
export const TURNERO_KINE_REASON_LABEL = "Motivo de consulta / Diagnóstico";

/** Copy de «Para mí / Para otra persona» (prototipo PP0, `design_source/pp0/turnero.html`). */
export const FOR_WHOM_COPY = {
  legend: "¿Para quién es el turno?",
  self: "Para mí",
  other: "Para otra persona",
  selfLocked: "de tu cuenta",
  selfEmail: (email: string) => `Usamos el email de tu cuenta: ${email}`,
  otherNote: "El turno queda a nombre de esa persona y no se suma a tu cuenta.",
} as const;

/** Copy del contacto (teléfono O email, R7). */
export const CONTACT_COPY = {
  legend: "¿Cómo te contactamos?",
  hint: "Completá al menos uno. Con el email te llega el link para cambiar o cancelar el turno.",
} as const;

/**
 * HF-TRN (pedido de Martin del 29-nov): el pliegue de los opcionales dice QUÉ hay adentro. Antes era «Más datos
 * (opcional)» y quien tenía obra social no sabía que ahí se cargaba.
 */
export const MORE_DATA_COPY = { title: "Más datos: obra social, afiliado, etc.", optional: "(opcional)" } as const;

/** HF-TRN (M42e): ayuda del pasaporte (opcional, para extranjeros). */
export const TURNERO_PASSPORT_HINT = "Si sos de otro país.";

/** GA WA2 · TEL-U-PUB: los dos teléfonos del paso (Celular y emergencia), los que pasan por `PhoneInput`. */
export type TurneroPhoneField = "phone" | "emergencyPhone";

/**
 * GA WA2 · TEL-U-PUB (C-TEL-3): lo que el paso guarda en `hc` cuando cambia un teléfono. Puro (testeado).
 *   - Sirve → el E.164 (`+5491123456789`): el server lo vuelve a validar con `phoneField` (fila 5: celular; fila 6:
 *     cualquiera) y lo guarda tal cual.
 *   - Vacío → `""` (el contacto «teléfono O email» lo decide `isTurneroContactComplete`).
 *   - No sirve (incompleto, inválido, fijo en «Celular») → lo tipeado: el wizard lo marca y apaga «Confirmar» con
 *     `TURNERO_PHONE_BLOCKER` (el server, si igual llegara, lo rechaza). Antes se mandaba el texto libre y la ficha
 *     nueva quedaba con el número como se tipeó (`011 15…`).
 */
export function turneroPhoneValue(e164: string | null, meta: Pick<PhoneChangeMeta, "empty" | "raw">): string {
  if (e164) return e164;
  return meta.empty ? "" : meta.raw;
}

/** Campos que van plegados en «Más datos» (todos opcionales): con alguno cargado, el bloque arranca abierto. */
const OPTIONAL_KEYS = ["dateOfBirth", "coverageInsurer", "coveragePlan", "emergencyName", "emergencyPhone", "description"] as const;

export function DataStep({
  clinic,
  session,
  googleEnabled = true,
  hc,
  setHc,
  error,
  payment,
  waConsent = false,
  onWaConsentChange,
  forWhom = null,
  onForWhomChange,
  identityLocked = false,
  practitionerId = null,
  onPhoneValidity,
}: {
  clinic: WizardClinic;
  session: DataStepSession | null;
  googleEnabled?: boolean;
  hc: PatientHC;
  setHc: (next: PatientHC) => void;
  error: string | null;
  /** TP-3h: elección/aviso de pago (`PaymentChoice`), arriba del error para que el error de MP quede cerca. */
  payment?: React.ReactNode;
  /**
   * WA-U4: la casilla de WhatsApp (estado en el wizard, que lo manda en el submit). GA WA2 (D-WA2-10): arranca tildada
   * solo con `whatsappConsentDefault` (lo decide el wizard, `turneroWaConsentBox`); si no, destildada.
   */
  waConsent?: boolean;
  onWaConsentChange?: (next: boolean) => void;
  /** PP: «Para mí / Para otra persona» (solo con `session.canBookForSelf`); null = turnero anónimo de siempre. */
  forWhom?: TurneroForWhom | null;
  onForWhomChange?: (next: TurneroForWhom) => void;
  /**
   * PP (H-CLAIM-6): «Para mí» con la ficha ya VINCULADA en este consultorio → nombre y DNI de la ficha, sin inputs (el
   * server usa la ficha vinculada e ignora lo tipeado). El wizard lo prende solo si la ficha precargada está completa.
   */
  identityLocked?: boolean;
  /**
   * GA WA2 (WA2-CONS, C-WA2-1): el profesional del turno. La casilla de WhatsApp se muestra solo si SU turno sale avisado
   * (`whatsappNoticesByPractitioner[practitionerId]`): el remitente es el número del consultorio o el suyo, y con otro
   * profesional puede no haber ninguno.
   */
  practitionerId?: string | null;
  /** GA WA2 · TEL-U-PUB: cada cambio de un teléfono, con el valor guardado en `hc` y si sirve (para bloquear «Confirmar»). */
  onPhoneValidity?: (field: TurneroPhoneField, value: string, valid: boolean) => void;
}) {
  const upd = <K extends keyof PatientHC>(k: K, v: PatientHC[K]) => setHc({ ...hc, [k]: v });
  const isGeneral = clinic.vertical === "GENERAL";
  // CF-FORM (§28, decisión 5): el obligatorio de la vertical (Kinesiología → `title`, General → `notes`), la misma regla
  // que habilita «Confirmar» (`isTurneroHcComplete`) y que vuelve a mirar el server. PP0-e: sigue obligatorio.
  const reason = turneroReasonField(clinic.vertical).field;
  const self = forWhom === "self";
  // «Más datos» abierto de entrada si ya hay algo cargado (prefill de la ficha, la obra social del filtro): no se
  // esconde un dato que el paciente tiene que poder revisar. Estado inicial, no controlado: el `<details>` lo abre y
  // cierra el navegador (sin JS también).
  const [moreOpen] = useState(
    () => OPTIONAL_KEYS.some((k) => hc[k].trim() !== "") || (reason !== "notes" && hc.notes.trim() !== "")
  );
  // VX2-d1: `Field` del design system (label real + ids estables) y `autoComplete` en lo que el navegador sabe
  // completar del propio paciente. El contacto de emergencia es OTRA persona: `off`, para que no se autocomplete
  // con el nombre y el teléfono del paciente. «Para otra persona» tampoco autocompleta la identidad (no es la propia).
  const text = (k: keyof PatientHC, extra: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <input
      className="k-input"
      type="text"
      name={k}
      value={hc[k]}
      onChange={(e) => upd(k, e.target.value)}
      {...extra}
    />
  );
  const own = forWhom !== "other";
  const [passportTouched, setPassportTouched] = useState(false);
  const passportError = passportTouched && turneroPassportInvalid(hc.passport) ? PASSPORT_INVALID_COPY : null;
  // GA WA2 · TEL-U-PUB (C-TEL-3, filas 5-6): los teléfonos pasan por `PhoneInput` (controlado, sin `name`: el turnero
  // no envía un form). «Celular» = `mobile` (tiene que servir para WhatsApp, `PatientHCSchema.phone`); emergencia =
  // `any` y `off` (es el teléfono de OTRA persona: que el navegador no sugiera el propio). `Field` pone el label y el id.
  // HF-TRN (pedido de Martin del 29-nov, «queda trabado en +54 y puede ser un extranjero»): el «+54» es un botón que pasa
  // a un número del exterior (`foreignSwitch`) y el Celular lo dice en la ayuda. Un fijo AR en «Celular» sigue siendo error.
  const phone = (k: TurneroPhoneField, o: { mode: "mobile" | "any"; autoComplete: "tel-national" | "off"; hint?: string }) => (
    <PhoneInput
      value={hc[k]}
      mode={o.mode}
      optional
      foreignSwitch
      hint={o.hint}
      autoComplete={o.autoComplete}
      onChange={(e164, meta) => {
        const value = turneroPhoneValue(e164, meta);
        upd(k, value);
        onPhoneValidity?.(k, value, meta.valid);
      }}
    />
  );
  // GA WA2 (WA2-CONS + D-WA2-10): casilla solo si el turno de ESTE profesional sale avisado; tildada de entrada (y con el
  // texto legal a la vista, no plegado) si el consultorio activó los avisos por defecto.
  const waShown = !!practitionerId && clinic.whatsappNoticesByPractitioner?.[practitionerId] === true; // claim-ok: lib/public-booking-types.ts:92
  const waPreset = waShown && clinic.whatsappConsentDefault === true;
  return (
    <>
      <StepHeader
        title="Completá tus datos"
        subtitle="Los necesitamos para tu historia clínica y para el pago del turno."
      />

      {!session && googleEnabled && (
        <div className={s.signIn}>
          <div className={s.signInText}>
            <p className={s.signInTitle}>¿Ya sos paciente?</p>
            <p className={s.help}>Iniciá sesión con Google y precargamos tus datos.</p>
          </div>
          {/* A3b-S-auth: form POST (el GET daba 405). */}
          <form action={googleAction(clinic.slug)} method="post" className={s.navForm}>
            <button type="submit" className={s.pillButton}>
              <GoogleIcon size={18} /> Ingresar con Google
            </button>
          </form>
        </div>
      )}

      {/* PP (C-PP3, D-PP-10): con una cuenta de paciente, primero para quién es. Radios nativos (teclado y lector sin
          JS de más), con la forma del segmentado del prototipo. */}
      {forWhom && onForWhomChange && (
        <fieldset className={s.forWhom}>
          <legend className={s.forWhomLegend}>{FOR_WHOM_COPY.legend}</legend>
          <div className={s.forWhomRow}>
            {(["self", "other"] as const).map((v) => (
              <label key={v} className={s.forWhomOption} data-checked={forWhom === v ? "" : undefined}>
                <input
                  type="radio"
                  name="forWhom"
                  value={v}
                  checked={forWhom === v}
                  onChange={() => onForWhomChange(v)}
                  className={s.forWhomInput}
                />
                {FOR_WHOM_COPY[v]}
              </label>
            ))}
          </div>
          {forWhom === "other" && <p className={s.help}>{FOR_WHOM_COPY.otherNote}</p>}
        </fieldset>
      )}

      {identityLocked ? (
        <div className={s.lockRow} data-identity-locked="">
          <span className={s.lockName}>
            {hc.firstName} {hc.lastName}
          </span>
          <span className={s.help}>
            DNI {hc.documentId} · {FOR_WHOM_COPY.selfLocked}
          </span>
        </div>
      ) : (
        <div className={s.grid2}>
          <Field id="booking-firstName" label="Nombre">
            {text("firstName", { autoComplete: own ? "given-name" : "off", required: true })}
          </Field>
          <Field id="booking-lastName" label="Apellido">
            {text("lastName", { autoComplete: own ? "family-name" : "off", required: true })}
          </Field>
          <Field id="booking-documentId" label="DNI">
            {text("documentId", { inputMode: "numeric", autoComplete: "off", required: true })}
          </Field>
          {/* HF-TRN (M42e, pedido de Martin): pasaporte opcional para un paciente extranjero. Se valida con la regla del
              CHECK (`turneroPassportInvalid`); el error se muestra al salir del campo (no mientras tipea) y, mientras no
              sirva, «Confirmar» queda apagado con el motivo en texto (el wizard). Se guarda en mayúsculas. */}
          <Field
            id="booking-passport"
            label="Pasaporte"
            optional
            hint={passportError ? undefined : TURNERO_PASSPORT_HINT}
            error={passportError ?? undefined}
          >
            {text("passport", {
              autoComplete: "off",
              autoCapitalize: "characters",
              spellCheck: false,
              maxLength: PASSPORT_INPUT_MAX,
              onBlur: () => setPassportTouched(true),
            })}
          </Field>
        </div>
      )}

      {/* PP (§33, R7; H-CLAIM-6): teléfono O email, ninguno `required` por separado: alcanza con uno
          (`isTurneroContactComplete`, la misma regla del server). «Para mí» usa el email de la cuenta. */}
      <fieldset className={s.contactSet}>
        <legend className={s.forWhomLegend}>{CONTACT_COPY.legend}</legend>
        <div className={s.grid2}>
          <Field id="booking-phone" label="Celular">
            {phone("phone", { mode: "mobile", autoComplete: own ? "tel-national" : "off", hint: PHONE_INPUT_COPY.foreignHint })}
          </Field>
          {self && session ? (
            <p className={s.help} data-account-email="" style={{ alignSelf: "end" }}>
              {FOR_WHOM_COPY.selfEmail(session.email)}
            </p>
          ) : (
            <Field id="booking-email" label="Email">
              {text("email", { type: "email", autoComplete: own ? "email" : "off", inputMode: "email" })}
            </Field>
          )}
        </div>
        {!self && <p className={s.help}>{CONTACT_COPY.hint}</p>}
      </fieldset>

      {/* CF-FORM (decisión 5) + PP0-e: el obligatorio de la vertical queda SIEMPRE a la vista (nunca plegado). En
          Kinesiología se rotula «Motivo de consulta / Diagnóstico» y lleva el hint para quien no tiene diagnóstico
          médico; en Clínica general es «Motivo de consulta» (EV1-C2: sin diagnóstico de kinesiología). */}
      {!isGeneral ? (
        <Field
          id="booking-title"
          label={TURNERO_KINE_REASON_LABEL}
          optional={reason !== "title"}
          hint={reason === "title" ? "Si no tenés un diagnóstico médico, contanos qué te pasa (ej. dolor de rodilla)." : undefined}
        >
          {text("title", {
            placeholder: "Ej. Lumbalgia, esguince de tobillo, dolor de rodilla…",
            autoComplete: "off",
            required: reason === "title",
          })}
        </Field>
      ) : (
        <Field id="booking-notes" label="Motivo de consulta">
          <textarea
            className="k-input"
            name="notes"
            rows={3}
            required
            value={hc.notes}
            onChange={(e) => upd("notes", e.target.value)}
            placeholder="Contanos brevemente qué te trae y desde cuándo."
          />
        </Field>
      )}

      {/* PP0-e: SOLO se pliegan los datos realmente opcionales (`<details>`: anda sin JS y el lector anuncia
          «contraído / expandido»). */}
      <details className={s.more} open={moreOpen}>
        <summary className={s.moreSummary}>
          {/* Un solo hijo del flex: a 390 el texto parte en dos líneas y «(opcional)» sigue al lado, no en otra columna. */}
          <span>
            {MORE_DATA_COPY.title} <span className="k-hint">{MORE_DATA_COPY.optional}</span>
          </span>
        </summary>
        <div className={s.moreBody}>
          <div className={s.grid2}>
            {/* CF-FORM: opcional (decisión 5 de Martin). */}
            <Field id="booking-dateOfBirth" label="Fecha de nacimiento" optional>
              {text("dateOfBirth", { type: "date", autoComplete: own ? "bday" : "off" })}
            </Field>
            <Field id="booking-coverageInsurer" label="Obra social" optional>
              {text("coverageInsurer", { placeholder: "OSDE, Swiss…", autoComplete: "off" })}
            </Field>
            <Field id="booking-coveragePlan" label="Plan / N° de afiliado" optional>
              {text("coveragePlan", { autoComplete: "off" })}
            </Field>
            <Field id="booking-emergencyName" label="Contacto de emergencia" optional>
              {text("emergencyName", { placeholder: "Nombre y vínculo", autoComplete: "off" })}
            </Field>
            <Field id="booking-emergencyPhone" label="Teléfono de emergencia" optional>
              {phone("emergencyPhone", { mode: "any", autoComplete: "off" })}
            </Field>
          </div>
          {!isGeneral && (
            // En Kinesiología el motivo libre es opcional (el obligatorio es el de arriba): otro rótulo para no repetir
            // «Motivo de consulta» dos veces en el mismo paso.
            <Field id="booking-notes" label="Contanos más sobre la consulta" optional>
              <textarea
                className="k-input"
                name="notes"
                rows={3}
                value={hc.notes}
                onChange={(e) => upd("notes", e.target.value)}
                placeholder="Zona, desde cuándo, qué actividad sentís limitada."
              />
            </Field>
          )}
          <Field id="booking-description" label="Descripción" optional>
            <textarea
              className="k-input"
              name="description"
              rows={3}
              value={hc.description}
              onChange={(e) => upd("description", e.target.value)}
              placeholder="Detalles que quieras que el profesional conozca."
            />
          </Field>
        </div>
      </details>

      {/* WA-U4 (§26.5): solo si el turno de ESTE profesional sale avisado por WhatsApp (GA WA2: `whatsappNoticesByPractitioner`,
          cuenta del consultorio o del profesional ACTIVE en el modo del env). Destildada salvo que el consultorio haya
          activado los avisos por defecto (D-WA2-10, decisión de Martin): ahí arranca tildada y el texto legal va A LA
          VISTA, no plegado (quien no lo quiere tiene que poder leer a qué dice que sí antes de confirmar). Label real
          envolviendo el input y 44 px de alto (tap target a 390); el texto legal referido por `aria-describedby`, así el
          lector de pantalla lo lee aunque esté plegado (`<details>`, anda sin JS). */}
      {/* // claim-ok: lib/public-booking-types.ts:92 */}
      {waShown && onWaConsentChange && (
        <div style={{ display: "grid", gap: 2 }}>
          <label
            htmlFor="booking-waConsent"
            style={{ display: "flex", alignItems: "center", gap: 10, minHeight: 44, cursor: "pointer", fontSize: 14 }}
          >
            <input
              id="booking-waConsent"
              type="checkbox"
              name="waConsent"
              checked={waConsent}
              onChange={(e) => onWaConsentChange(e.target.checked)}
              aria-describedby="booking-waConsent-legal"
              style={{ width: 20, height: 20, flex: "none", margin: 0, accentColor: "var(--sky-600)" }}
            />
            <span>{TURNERO_WA_CONSENT_LABEL}</span>
          </label>
          {waPreset ? (
            <p id="booking-waConsent-legal" className={s.consent} data-wa-legal-visible="" style={{ lineHeight: 1.5 }}>
              {TURNERO_WA_CONSENT_TEXT}
            </p>
          ) : (
            <details>
              <summary
                style={{ minHeight: 44, display: "flex", alignItems: "center", cursor: "pointer", fontSize: 13, color: "var(--sky-700)" }}
              >
                Qué significa
              </summary>
              <p id="booking-waConsent-legal" className={s.consent} style={{ lineHeight: 1.5 }}>
                {TURNERO_WA_CONSENT_TEXT}
              </p>
            </details>
          )}
        </div>
      )}

      {payment}
      {error && (
        <div className="k-alert" role="alert">
          <IconAlert size={18} />
          <span>{error}</span>
        </div>
      )}
      <p className={s.consent}>
        {/* PL-F1c: sin «Cancelás gratis hasta 6 hs antes»: el paciente no tiene cómo cancelar y no hay regla de
            6 hs. VX2-d1 lo mantiene afuera. */}
        Al continuar aceptás que el consultorio use estos datos para tu atención.
      </p>
    </>
  );
}

