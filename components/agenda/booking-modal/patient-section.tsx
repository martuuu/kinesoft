"use client";

/**
 * Paciente del turno nuevo: picker de pacientes existentes o, con el switch
 * «Nuevo paciente», el alta inline (nombre, apellido, DNI, pasaporte opcional, teléfono, obra
 * social). Los inputs del alta inline son no controlados (`newFirstName`…):
 * los lee `submit` de `index.tsx` del FormData. La obra social es controlada
 * y vive en `index` porque entra en la foto del dirty-guard.
 *
 * GA WA2 · TEL-U-PAT1 (C-TEL-3, adopción #1; D-WA2-10):
 *   - «Teléfono» es el `PhoneInput` en modo `any`: el hidden `newPhone` lleva el E.164 (o el crudo si no parsea, para
 *     que `createPatient` devuelva su error) y dispara `input` para el dirty-guard de `index`.
 *   - Con `whatsappConsent.active`, la casilla de avisos por WhatsApp del paciente nuevo (la misma del alta del staff,
 *     `WhatsAppConsentField`). Con `consentDefault` arranca tildada con el texto legal a la vista; un fijo la
 *     deshabilita. No es estado de `index`: viaja en el `FormData` (`waConsent=on` y, si fue por defecto sin destildar,
 *     `waConsentPreset=1`), que es como `index` ya lee el alta inline (`inlineWaConsentFromForm`).
 *   - Los campos viven en `NewPatientInlineFields`, que se monta con el switch: al apagarlo y prenderlo los inputs no
 *     controlados vuelven a vacío y la casilla a su estado inicial, juntos.
 */
import { useState } from "react";
import { FormField } from "@/components/ui/form-field";
import { PhoneInput } from "@/components/ui/phone-input";
import { PASSPORT_LABEL } from "@/lib/passport";
import { PatientPicker } from "@/components/patients/patient-picker";
import {
  WA_CONSENT_UI_COPY,
  WhatsAppConsentField,
  useWaConsentChoice,
  waConsentBlockedByPhone,
  waConsentOnSubmit,
  type WaConsentSubmit,
  type WaConsentUiFlags,
} from "@/components/patients/whatsapp-consent-field";
import type { InsurerOption, PatientOption, PatientRef } from "./types";
import styles from "./booking-modal.module.css";

/**
 * Lo que `index` hace con la casilla del paciente nuevo al enviar, leído del `FormData` (pura). `active` = la prop
 * `whatsappConsent.active` que le pasó a la sección. `preset` sale del hidden `waConsentPreset` que pinta la casilla
 * solo si arrancó tildada y nadie la destildó.
 */
export function inlineWaConsentFromForm(formData: FormData, active: boolean): WaConsentSubmit {
  return waConsentOnSubmit(
    {
      active,
      checked: formData.get("waConsent") === "on",
      preset: formData.get("waConsentPreset") === "1",
    },
    String(formData.get("newPhone") ?? "")
  );
}

/**
 * GA WA2 · ZF2 (ZB-6): el error del teléfono que puso `index` (la casilla tildada con un fijo, el del server) se va
 * apenas la persona edita el teléfono, como el error propio de `PhoneInput`; antes quedaba en rojo hasta el próximo
 * envío aunque ya lo hubiera corregido. `dismissedFor` = el objeto de errores que estaba a la vista al editar: `index`
 * arma uno nuevo en cada intento (`setInlineErrors({...})`), así que el error de un envío nuevo vuelve a verse aunque
 * diga lo mismo. Pura (sin estado): exportada para el test.
 */
export function inlinePhoneError(
  inlineErrors: Record<string, string>,
  dismissedFor: Record<string, string> | null
): string | undefined {
  return dismissedFor === inlineErrors ? undefined : inlineErrors.newPhone;
}

function NewPatientInlineFields({
  inlineErrors,
  insurers,
  newCoverage,
  onNewCoverageChange,
  newOtherInsurer,
  onNewOtherInsurerChange,
  whatsappConsent,
}: {
  inlineErrors: Record<string, string>;
  insurers: InsurerOption[];
  newCoverage: string;
  onNewCoverageChange: (v: string) => void;
  newOtherInsurer: string;
  onNewOtherInsurerChange: (v: string) => void;
  whatsappConsent: WaConsentUiFlags | null;
}) {
  const waActive = whatsappConsent?.active === true;
  const waDefault = waActive && whatsappConsent?.consentDefault === true;
  const wa = useWaConsentChoice(waDefault);
  const [phoneValue, setPhoneValue] = useState<string | null>(null);
  const [phoneErrorDismissedFor, setPhoneErrorDismissedFor] = useState<Record<string, string> | null>(null);
  return (
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
      <FormField label="Nombre" name="newFirstName" required error={inlineErrors.newFirstName} />
      <FormField label="Apellido" name="newLastName" required error={inlineErrors.newLastName} />
      <FormField label="DNI" name="newDocumentId" required error={inlineErrors.newDocumentId} />
      {/* HF-PASS (M42e): aparte del DNI y opcional. Para no sumar un renglón al alta en línea (la PC de recepción es justa,
          `[MB2-E2E-D6]`), va al lado del DNI y la obra social pasa al lado del teléfono. */}
      <FormField
        label={PASSPORT_LABEL}
        name="newPassport"
        autoComplete="off"
        error={inlineErrors.newPassport}
      />
      <PhoneInput
        label="Teléfono"
        name="newPhone"
        mode="any"
        defaultValue=""
        onChange={(v, meta) => {
          setPhoneValue(v ?? meta.raw);
          if (inlineErrors.newPhone) setPhoneErrorDismissedFor(inlineErrors);
        }}
        error={inlinePhoneError(inlineErrors, phoneErrorDismissedFor)}
      />
      <div>
        <FormField
          as="select"
          label="Obra social"
          value={newCoverage}
          onChange={(v) => onNewCoverageChange(v)}
          options={[
            { value: "particular", label: "Particular (sin cobertura)" },
            ...insurers.map((i) => ({ value: `ins:${i.id}`, label: i.name })),
            { value: "other", label: "Otra (escribir manualmente)" },
          ]}
        />
      </div>
      {waActive && (
        // GA WA2 · ZF2 (ZB-9): con el default del consultorio el texto legal va a la vista (D-WA2-10) y sumaba ~4
        // renglones al alta en línea del modal, que en la PC de recepción (1366×695, `[MB2-E2E-D6]`) ya es justo. Se
        // topa a 3 renglones con scroll propio (`.inlineConsent`): sigue a la vista, sin plegarse en «Ver el texto».
        <div style={{ gridColumn: "1 / -1" }} className={styles.inlineConsent}>
          <WhatsAppConsentField
            active
            checked={wa.checked}
            onChange={wa.onChange}
            defaultOn={waDefault}
            preset={wa.preset}
            blocked={waConsentBlockedByPhone(phoneValue)}
            note={wa.preset && !phoneValue ? WA_CONSENT_UI_COPY.presetNeedsMobile : null}
          />
        </div>
      )}
      {newCoverage === "other" && (
        <div style={{ gridColumn: "1 / -1" }}>
          <FormField
            label="Nombre de la obra social"
            value={newOtherInsurer}
            onChange={(v) => onNewOtherInsurerChange(v)}
            placeholder="Ej: PAMI, IOSFA…"
          />
        </div>
      )}
    </div>
  );
}

export function PatientSection({
  isGuest,
  onToggleGuest,
  createdPatient,
  inlineErrors,
  insurers,
  newCoverage,
  onNewCoverageChange,
  newOtherInsurer,
  onNewOtherInsurerChange,
  selectedPatient,
  patients,
  onPatientChange,
  whatsappConsent = null,
}: {
  /** Switch «Nuevo paciente». */
  isGuest: boolean;
  onToggleGuest: () => void;
  /** Ficha ya creada en un intento anterior: se reusa y no se muestran los campos. */
  createdPatient: PatientRef | null;
  /** Errores por input del alta inline (`newFirstName`, `newDocumentId`, …). */
  inlineErrors: Record<string, string>;
  insurers: InsurerOption[];
  /** "particular" | "ins:<id>" | "other". */
  newCoverage: string;
  onNewCoverageChange: (v: string) => void;
  newOtherInsurer: string;
  onNewOtherInsurerChange: (v: string) => void;
  selectedPatient: PatientRef | null;
  patients: PatientOption[];
  onPatientChange: (p: PatientRef | null) => void;
  /**
   * GA WA2 (D-WA2-10): flags de la casilla de WhatsApp del paciente nuevo (`whatsAppPatientUiFlags` del server).
   * null/ausente = sin casilla (consultorio sin WhatsApp activo).
   */
  whatsappConsent?: WaConsentUiFlags | null;
}) {
  return (
    <div>
      {/* Single row: "Paciente *" label on the left, toggle on the right.
          MB-1b: el switch es un <button role="switch"> con «Nuevo paciente» adentro (su nombre accesible). Antes era
          un <span> de 36×20 sin nombre dentro de un <label> sin control: en el celular había que acertarle al
          óvalo, el texto no respondía y el lector de pantalla anunciaba «interruptor» a secas. Enter y Espacio son
          los del botón (antes solo Espacio). */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: 8,
        }}
      >
        <span style={{ fontSize: 12, fontWeight: 600, color: "var(--navy-500)" }}>Paciente</span>
        <button
          type="button"
          role="switch"
          aria-checked={isGuest}
          onClick={onToggleGuest}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: 0,
            border: "none",
            background: "transparent",
            font: "inherit",
            fontSize: 12,
            fontWeight: 600,
            color: isGuest ? "var(--sky-700)" : "var(--navy-400)",
            cursor: "pointer",
            userSelect: "none",
          }}
        >
          Nuevo paciente
          <span
            aria-hidden
            style={{
              display: "inline-flex",
              width: 36,
              height: 20,
              borderRadius: 10,
              background: isGuest ? "var(--sky-700)" : "rgba(15,30,51,0.15)",
              position: "relative",
              transition: "background 0.15s",
              flexShrink: 0,
            }}
          >
            <span
              style={{
                position: "absolute",
                top: 2,
                left: isGuest ? 18 : 2,
                width: 16,
                height: 16,
                borderRadius: "50%",
                background: "#fff",
                boxShadow: "0 1px 3px rgba(0,0,0,0.2)",
                transition: "left 0.15s",
              }}
            />
          </span>
        </button>
      </div>
      {isGuest && createdPatient ? (
        // La ficha ya se creó en un intento anterior: se reusa (ver
        // `createdPatient` en index.tsx). Los campos no se muestran para que
        // no parezca que editarlos cambia la ficha ya guardada.
        <div
          role="status"
          style={{
            padding: "10px 12px",
            borderRadius: 12,
            background: "var(--success-bg)",
            border: "1px solid var(--success-border)",
            fontSize: 12.5,
            color: "var(--navy-700)",
            lineHeight: 1.45,
          }}
        >
          Ya registramos a <b>{createdPatient.name}</b>. El turno se crea para ese paciente;
          los datos se corrigen después desde su perfil.
        </div>
      ) : isGuest ? (
        <NewPatientInlineFields
          inlineErrors={inlineErrors}
          insurers={insurers}
          newCoverage={newCoverage}
          onNewCoverageChange={onNewCoverageChange}
          newOtherInsurer={newOtherInsurer}
          onNewOtherInsurerChange={onNewOtherInsurerChange}
          whatsappConsent={whatsappConsent}
        />
      ) : (
        <PatientPicker
          name="patientId"
          label={null}
          // Al volver de «Nuevo paciente» el picker se re-monta: que
          // arranque con el paciente que ya estaba elegido (y cuyo
          // copago se muestra), no con el del deep-link.
          initialPatientId={selectedPatient?.id ?? null}
          initialPatients={selectedPatient ? [selectedPatient, ...patients] : patients}
          onChange={onPatientChange}
        />
      )}
    </div>
  );
}
