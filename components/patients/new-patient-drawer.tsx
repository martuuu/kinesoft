"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Drawer } from "@/components/ui/drawer";
import { useFormDirty } from "@/components/ui/use-form-dirty";
import { FormField } from "@/components/ui/form-field";
import { Section } from "@/components/patients/profile/ui";
import { createPatient } from "@/lib/patients";
import { useTenantModules } from "@/components/layout/tenant-modules-context";
import {
  CLINICAL_SUMMARY_TOO_LONG,
  PATIENT_SUMMARY_FORM_COPY,
  clinicalSummaryFieldErrors,
  patientCreatePayload,
} from "@/components/patients/patient-form-payload";
import { useToast } from "@/components/ui/toast";
import { useSaveAction } from "@/hooks/use-save-action";
import {
  WA_CONSENT_UI_COPY,
  WhatsAppConsentField,
  registerWaConsentAfterCreate,
  useWaConsentChoice,
  waConsentBlockedByPhone,
  waConsentOnSubmit,
} from "@/components/patients/whatsapp-consent-field";
import { PhoneInput } from "@/components/ui/phone-input";
import { PASSPORT_LABEL } from "@/lib/passport";
import { PatientAddressFields } from "@/components/patients/patient-address-fields";
import { PATIENT_ADDRESS_COPY, addressFromForm, validateAddressForm } from "@/lib/patient-address";
import { ContactListField, PatientSexField, useContactList } from "@/components/patients/profile/patient-extra-fields";
import footerStyles from "./new-patient-drawer.module.css";

/** CF5-P (diseño §1d: alta que navega a lo nuevo → toast, sobrevive a la navegación). */
export const PATIENT_CREATED_TOAST = "Paciente creado";

type InsurerOption = { id: string; name: string };
type PractitionerOption = { id: string; name: string };

/*
 * PF1.1 (C-PF2): el formulario de alta salió de `new-patient-button.tsx` para cargarlo con `next/dynamic` (precarga
 * en hover/foco de «Nuevo paciente»). El código es el mismo; solo cambió de archivo.
 */
export function NewPatientModal({
  insurers,
  assignees,
  whatsappActive = false,
  whatsappConsentDefault = false,
  onClose,
}: {
  insurers: InsurerOption[];
  /**
   * T3d-1u (plan §23.5): presente = alta de la recepción (`agenda.operateAll` sin `clinical.read`). Son los
   * profesionales reservables (`listPractitioners`, cacheado) y «Profesional a cargo» es obligatorio: `createPatient`
   * exige `assignTo` sin `clinical.read`. Sin notas ni diagnóstico (los carga el profesional). Ausente = el alta del
   * profesional de siempre, que queda a su cargo.
   */
  assignees?: PractitionerOption[];
  /**
   * WA-U3 (brief §26.5): el consultorio manda avisos por WhatsApp (modo ≠ off + cuenta ACTIVE, lo calcula la página).
   * Con true aparece la casilla de consentimiento, destildada. La Secretaría también la ve: es un dato administrativo.
   */
  whatsappActive?: boolean;
  /**
   * GA WA2 (D-WA2-10): el consultorio tiene los avisos por WhatsApp activados por defecto (`whatsAppPatientUiFlags`
   * de la página). La casilla arranca tildada con el texto legal a la vista; el paciente es nuevo, así que nunca tiene
   * un REVOKED que respetar. Sin `whatsappActive` no tiene efecto.
   */
  whatsappConsentDefault?: boolean;
  onClose: () => void;
}) {
  const mode = assignees ? "admin" : "full";
  // CF5-P: el alta pasa por `useSaveAction` (un throw de red ya no tira «Algo salió mal» y pierde la ficha cargada).
  // El error del server sigue inline (el drawer queda abierto); el éxito es un toast que sobrevive a la navegación.
  const save = useSaveAction({ errorTo: "inline", errorTitle: "No pudimos crear el paciente" });
  const pending = save.busy;
  // EV1-C2: Clínica general no tiene `diagnostico` (lib/tenant-modules.ts). Los
  // campos son los mismos (`diagnosisTitle/Note`), rotulados como motivo de consulta.
  const isKine = useTenantModules().has("diagnostico");
  // Validación del cliente (antes de llamar al server); los errores del server los guarda `save`.
  const [clientError, setError] = useState<string | null>(null);
  const [clientFieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const error = clientError ?? save.error;
  const fieldErrors: Record<string, string[]> = { ...(save.fieldErrors ?? {}), ...clientFieldErrors };
  // Coverage (obra social): "particular" | "ins:<id>" | "other".
  const [coverage, setCoverage] = useState("particular");
  const [otherInsurer, setOtherInsurer] = useState("");
  // Sin preselección aunque haya uno solo: la ficha queda a cargo de quien se elija y decide quién ve la HC.
  const [assignTo, setAssignTo] = useState("");
  const wa = useWaConsentChoice(whatsappActive && whatsappConsentDefault);
  const waConsent = wa.checked;
  // GA WA2 · TEL-U-PAT1: el E.164 (o el crudo) del `PhoneInput`, para deshabilitar la casilla con un fijo y avisar
  // que el default necesita un celular. El valor que viaja sigue siendo el hidden `phone` del FormData.
  const [phoneValue, setPhoneValue] = useState<string | null>(null);
  // GA WA2 · ZF2 (ZB-6): el error del teléfono (el de la casilla con un fijo o el del server) se va al editar el
  // teléfono, como el propio de `PhoneInput`; vuelve con el próximo envío (`submit` lo resetea).
  const [phoneErrorDismissed, setPhoneErrorDismissed] = useState(false);
  // BC1 M30 (IMP-UI4): «Otros teléfonos / emails» (chips, ≤ 5). No viajan en el FormData: van aparte al payload.
  const otherPhones = useContactList("phone", []);
  const otherEmails = useContactList("email", []);
  const toast = useToast();
  // Dirty-guard (A2b-S-ui): Esc / fondo / X ya no tiran la ficha a medio cargar. Las listas (y lo escrito sin agregar)
  // cuentan como cambios.
  const formRef = useRef<HTMLFormElement | null>(null);
  const { dirty, onFormInput } = useFormDirty(formRef, {
    coverage,
    otherInsurer,
    assignTo,
    waConsent,
    otherPhones: otherPhones.toSubmit(),
    otherEmails: otherEmails.toSubmit(),
  });

  // GA · 4b-ZF (M1 del revisor, [GA-4B-ZF-2]): desde LOAD-PAC1 el drawer NO se cierra al crear (se va con la página
  // cuando llega la ficha). En esa espera, un segundo Enter creaba un duplicado si `busy` ya había bajado, y la X
  // preguntaba «¿descartar cambios?» por una ficha que ya estaba guardada. El latch corta los dos: es un ref (no estado)
  // para que el segundo `submit` lo vea aunque todavía no se haya vuelto a pintar.
  const created = useRef(false);

  const submit = (formData: FormData) => {
    // Enter envía aunque el botón esté deshabilitado: la guarda va acá (diseño §1b).
    if (save.busy || created.current) return;
    setError(null);
    setFieldErrors({});
    setPhoneErrorDismissed(false);
    if (mode === "admin" && !assignTo) {
      setFieldErrors({ assignTo: ["Elegí el profesional a cargo."] });
      return;
    }
    // BC2 · U-PAT: «Mi diagnóstico» y «Mis notas generales» topan en 80 / 2000 / 4000 (resumen del autor, M32).
    const tooLong = clinicalSummaryFieldErrors(mode, formData);
    if (Object.keys(tooLong).length > 0) {
      setFieldErrors(tooLong);
      setError(CLINICAL_SUMMARY_TOO_LONG);
      return;
    }
    // WA-U3: el consentimiento se ancla al celular cargado (WA-D17); tildada A MANO sin celular, se frena ANTES de crear
    // para no dejar un alta a medias. GA WA2: tildada por defecto y sin celular (o con un fijo), el alta sigue sin
    // registrar nada (`waConsentOnSubmit`).
    const waPlan = waConsentOnSubmit(
      { active: whatsappActive, checked: waConsent, preset: wa.preset },
      String(formData.get("phone") ?? "")
    );
    if (waPlan.kind === "error") {
      setFieldErrors({ phone: [waPlan.message] });
      return;
    }
    // PP-STAFF2 (D-PP-13): domicilio opcional, todo o nada; se valida acá con el schema del server y viaja en la MISMA
    // action del alta (tercer argumento de `createPatient`, una sola tx).
    const address = validateAddressForm(addressFromForm(formData));
    if (!address.ok) {
      setFieldErrors(address.fieldErrors);
      setError(PATIENT_ADDRESS_COPY.invalid);
      return;
    }
    void save
      .run(
        async () => {
          const result = await createPatient(
            patientCreatePayload(mode, formData, coverage, otherInsurer, {
              otherPhones: otherPhones.toSubmit(),
              otherEmails: otherEmails.toSubmit(),
            }),
            mode === "admin" ? { assignTo } : undefined,
            address.value
          );
          if (!result.ok) return result;
          created.current = true;
          // WA-U3: después del alta (la action ancla al teléfono guardado). Si falla, el paciente ya quedó creado: se
          // avisa con un toast (sobrevive a la navegación) y se sigue a su ficha, donde se puede volver a registrar.
          // GA WA2: `preset` (tildada por defecto, sin destildar) va al audit.
          if (waPlan.kind === "register") {
            await registerWaConsentAfterCreate(result.data.id, waPlan.preset, (title, description) =>
              toast.warning(title, { description })
            );
          }
          return result;
        },
        {
          success: PATIENT_CREATED_TOAST,
          // GA · LOAD-PAC1 (relevamiento LOAD-0 §2.c): antes `.then(() => { onClose(); router.push(…) })`: el drawer se
          // cerraba y la lista quedaba quieta hasta que llegaba la ficha, sin señal. Con `navigateTo` el hook navega
          // adentro de su transición: «Creando…» sigue hasta que se pinta la ficha nueva, y el drawer se va con la
          // página (solo se monta en /pacientes). Sin `onClose()`: cerrarlo antes era volver a la pantalla quieta.
          // PF-0d: sin `router.refresh()`: `createPatient` ya revalidó "/pacientes" y la navegación renderiza la ficha.
          navigateTo: (d) => `/pacientes/${d.id}`,
        }
      );
  };

  return (
    // MB2-PAC (R-MB-25): el título va en el encabezado del Drawer (en la hoja del celular es sticky, al lado de la ×;
    // antes el encabezado quedaba vacío con solo la × y el título scrolleaba con el formulario), como «Nuevo turno». Se
    // queda el texto «Cargar paciente» (el h2 de antes): los E2E de pacientes, WhatsApp y planes lo buscan por rol.
    <Drawer open onClose={onClose} width={560} dirty={dirty && !created.current} title="Cargar paciente">

      <form
        ref={formRef}
        action={submit}
        onInput={onFormInput}
        onChange={onFormInput}
        style={{ display: "flex", flexDirection: "column", gap: 12 }}
      >
        <FormField label="Nombre" name="firstName" required error={fieldErrors.firstName?.[0]} />
        <FormField label="Apellido" name="lastName" required error={fieldErrors.lastName?.[0]} />
        <FormField label="DNI" name="documentId" required error={fieldErrors.documentId?.[0]} />
        {/* HF-PASS (M42e): aparte del DNI y opcional; el server lo guarda recortado y en mayúsculas. */}
        <FormField label={PASSPORT_LABEL} name="passport" autoComplete="off" error={fieldErrors.passport?.[0]} />
        <FormField label="Nacimiento" name="dateOfBirth" type="date" error={fieldErrors.dateOfBirth?.[0]} />
        <PatientSexField error={fieldErrors.sex?.[0]} />
        <FormField label="Email" name="email" type="email" error={fieldErrors.email?.[0]} />
        {/* GA WA2 · TEL-U-PAT1 (C-TEL-3, adopción #2): modo `any` (celular, fijo o del exterior); el hidden `phone`
            lleva el E.164 y dispara `input` para el dirty-guard. Que sirva para WhatsApp lo decide la casilla. */}
        <PhoneInput
          label="Teléfono"
          name="phone"
          mode="any"
          defaultValue=""
          onChange={(v, meta) => {
            setPhoneValue(v ?? meta.raw);
            setPhoneErrorDismissed(true);
          }}
          error={phoneErrorDismissed ? undefined : fieldErrors.phone?.[0]}
        />
        <ContactListField kind="phone" state={otherPhones} disabled={pending} serverError={fieldErrors.otherPhones?.[0]} />
        <ContactListField kind="email" state={otherEmails} disabled={pending} serverError={fieldErrors.otherEmails?.[0]} />
        <FormField
          as="select"
          label="Obra social"
          value={coverage}
          onChange={(v) => setCoverage(v)}
          options={[
            { value: "particular", label: "Particular (sin cobertura)" },
            ...insurers.map((i) => ({ value: `ins:${i.id}`, label: i.name })),
            { value: "other", label: "Otra (escribir manualmente)" },
          ]}
        />
        {coverage === "other" && (
          <FormField
            label="Nombre de la obra social"
            value={otherInsurer}
            onChange={(v) => setOtherInsurer(v)}
            placeholder="Ej: PAMI, IOSFA…"
          />
        )}

        <PatientAddressFields fieldErrors={fieldErrors} />

        <WhatsAppConsentField
          active={whatsappActive}
          checked={waConsent}
          onChange={wa.onChange}
          disabled={pending}
          defaultOn={whatsappConsentDefault}
          preset={wa.preset}
          blocked={waConsentBlockedByPhone(phoneValue)}
          note={wa.preset && !phoneValue ? WA_CONSENT_UI_COPY.presetNeedsMobile : null}
        />

        {assignees && (
          <FormField
            as="select"
            label="Profesional a cargo"
            required
            value={assignTo}
            onChange={(v) => setAssignTo(v)}
            error={fieldErrors.assignTo?.[0]}
            hint={
              assignees.length === 0
                ? "No hay profesionales que atiendan en el consultorio. Pedile al titular o al administrador que sume uno para poder dar de alta pacientes."
                : "Es quien atiende al paciente y carga su historia clínica."
            }
            options={[
              { value: "", label: "Elegí un profesional" },
              ...assignees.map((p) => ({ value: p.id, label: p.name })),
            ]}
          />
        )}

        {/* BC2 · U-PAT: lo clínico del alta es de quien la carga («Mi diagnóstico», decisión 1 de Martin): lo ven él y
            a quien le comparta su historia clínica, aunque la ficha quede a cargo de otro profesional. */}
        {mode === "full" && (
          <>
            <Section title={isKine ? PATIENT_SUMMARY_FORM_COPY.diagnosisKine : PATIENT_SUMMARY_FORM_COPY.diagnosisGeneral}>
              <p style={{ fontSize: 12, color: "var(--navy-500)", margin: "0 0 8px" }}>{PATIENT_SUMMARY_FORM_COPY.privacy}</p>
              <FormField
                label="Título"
                name="diagnosisTitle"
                placeholder={isKine ? "ej: Lumbalgia" : "ej: Control anual"}
                error={fieldErrors.diagnosisTitle?.[0]}
                hint="Máx. 80 caracteres."
              />
              <FormField
                as="textarea"
                label="Descripción"
                name="diagnosisNote"
                placeholder="Detalle del cuadro, objetivos, indicaciones…"
                error={fieldErrors.diagnosisNote?.[0]}
                hint={PATIENT_SUMMARY_FORM_COPY.autofillHint}
              />
            </Section>

            <FormField as="textarea" label={PATIENT_SUMMARY_FORM_COPY.notes} name="notes" error={fieldErrors.notes?.[0]} />
          </>
        )}

        {error && (
          <div
            style={{
              padding: "8px 12px",
              borderRadius: 10,
              background: "var(--danger-bg)",
              color: "var(--danger-fg)",
              fontSize: 12,
            }}
          >
            {error}
          </div>
        )}

        {/* MB2-PAC (R-MB-25): pie fijo (`data-drawer-footer`), como «Nuevo turno». La primaria va primera en el DOM
            (lectura y tabulación); en escritorio se ve a la derecha por `row-reverse`. */}
        <div className={footerStyles.footer} data-drawer-footer="">
          <Button
            type="submit"
            variant="primary"
            disabled={pending || assignees?.length === 0}
            busy={save.isBusy()}
            busyText="Creando…"
            style={{ justifyContent: "center" }}
          >
            Crear paciente
          </Button>
          <Button type="button" variant="ghost" onClick={onClose} disabled={pending} style={{ justifyContent: "center" }}>
            Cancelar
          </Button>
        </div>
      </form>
    </Drawer>
  );
}
