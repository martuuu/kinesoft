"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useSaveAction } from "@/hooks/use-save-action";
import { Drawer } from "@/components/ui/drawer";
import { useFormDirty } from "@/components/ui/use-form-dirty";
import { FormField } from "@/components/ui/form-field";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { MoneyInput } from "@/components/ui/money-input";
import { PhoneInput } from "@/components/ui/phone-input";
import { PASSPORT_INVALID_COPY, PASSPORT_LABEL, isValidPassport, normalizePassport, samePassport } from "@/lib/passport";
import { formatARS } from "@/lib/format";
import {
  assignPatientToPractitioner,
  setPatientAddress,
  setPatientCoverage,
  setPatientDefaultCopago,
  updatePatient,
} from "@/lib/patients";
import { PatientAddressFields } from "@/components/patients/patient-address-fields";
import { PATIENT_ADDRESS_COPY, addressFromForm, samePatientAddress, validateAddressForm } from "@/lib/patient-address";
import { patientAddressFromColumns, type PortalPendingAddressT } from "@/lib/portal-pending-changes";
import type { PatientAdminCore } from "@/lib/patients-types";
import {
  CLINICAL_SUMMARY_TOO_LONG,
  PATIENT_SUMMARY_FORM_COPY,
  clinicalSummaryFieldErrors,
  copagoFieldFromCents,
  patientExtrasPayload,
  patientUpdatePayload,
  type PatientFormMode,
} from "@/components/patients/patient-form-payload";
import { listPayerPlans, proposePayerPlan } from "@/lib/catalog";
import type { PayerPlanOption } from "@/lib/catalog-schemas";
import { useTenantModules } from "@/components/layout/tenant-modules-context";
import { Section, Grid2 } from "./ui";
import { WA_CONSENT_UI_COPY, WhatsAppConsentRow, consentPhoneError } from "@/components/patients/whatsapp-consent-field";
import { WA_CONSENT_VERSION } from "@/lib/whatsapp/types";
import type { PatientWaConsentState } from "@/lib/whatsapp-patient-ui-types";
import { ContactListField, PatientSexField, useContactList } from "./patient-extra-fields";
import type { PatientWithRelations, InsurerOption, PractitionerOption } from "./types";

/**
 * WA-E (T6, X8): el import diferido de la action va a NIVEL DE MÓDULO y no adentro del `useEffect`. Next 14 borra los
 * `useEffect` del build de SSR (optimizeServerReact), y el registro de Server Actions recorre ESE grafo: con el
 * `import()` adentro del efecto, `lib/whatsapp-patient-ui` no quedaba en el manifest y el server contestaba «Failed to
 * find Server Action» (la fila de WhatsApp decía «No pudimos leer el estado…» y compartir nunca ofrecía WhatsApp).
 * Lo fija `tests/unit/server-action-dynamic-imports.test.ts`.
 */
const loadWhatsAppPatientUi = () => import("@/lib/whatsapp-patient-ui");

/**
 * GA WA2 · TEL-U-PAT2 · copy propia de «Editar paciente». D-WA2-11: con el consentimiento por defecto del consultorio
 * (D-WA2-10), el alta arranca con la casilla tildada; acá NO (un paciente existente sin respuesta no se da por aceptado
 * al guardar otra cosa): se avisa y la tilda quien edita si el paciente acepta.
 */
export const EDIT_PATIENT_COPY = {
  waDefaultHint: "El consultorio tiene los avisos activados por defecto: tildala si el paciente acepta.",
} as const;

/**
 * T3d-1u: lo que «Editar datos» necesita de la ficha `admin` (se le pasa `PatientAdminCore` tal cual). T3e-2p (H-1u-1):
 * la proyección trae `insurerId`, `payerPlanId`, `copagoCents` y `updatedAt`, así que el formulario arranca igual que
 * el del perfil completo: la OS del catálogo por id (antes por nombre, que un renombre perdía), el copago propio
 * cargado, el aviso antes de borrarlo al cambiar de OS y `expectedUpdatedAt` en `updatePatient`.
 */
export type AdminEditablePatient = Pick<
  PatientAdminCore,
  | "id"
  | "firstName"
  | "lastName"
  | "documentId"
  | "email"
  | "phone"
  | "dateOfBirth"
  | "updatedAt"
  | "coverage"
> &
  // BC1 (INT-W3): `PatientAdminCore` ya los trae obligatorios, pero el drawer los sigue aceptando AUSENTES (no muestra el
  // bloque y no los manda): una proyección vieja no puede borrarle los otros contactos a la ficha al guardar
  // (`[IMP-U4]` «proyección vieja»).
  Partial<Pick<PatientAdminCore, "sex" | "otherPhones" | "otherEmails" | "passport">> &
  Partial<AddressColumns>;

/**
 * PP-STAFF2 (D-PP-13): columnas del domicilio de la ficha. En la proyección `admin` son OPCIONALES hasta que el loader
 * las sume (handoff H-STAFF2-1): sin ellas el drawer NO muestra el bloque, porque arrancar vacío y guardar le borraría
 * el domicilio a la ficha sin que la Secretaria lo haya visto.
 */
type AddressColumns = {
  addressLine: string | null;
  addressUnit: string | null;
  addressCity: string | null;
  addressProvinceCode: string | null;
  addressPostalCode: string | null;
};

/**
 * Aviso antes de cambiar la OS de un paciente con copago propio (H2, A2a-S08): cambiar la cobertura lo borra
 * (`resetCopago`). `null` = no hay copago propio, no se pregunta. Mismo texto en los dos modos del drawer.
 */
export function coverageChangeConfirm(ownCopagoCents: number | null) {
  if (ownCopagoCents == null) return null;
  return {
    title: "Cambiar la obra social",
    message: `Este paciente tiene un copago propio de ${formatARS(ownCopagoCents)}. Al cambiar la cobertura, el copago propio se va a borrar y los próximos turnos van a cobrar el de la nueva cobertura.`,
    confirmLabel: "Cambiar y borrar el copago",
    tone: "danger" as const,
  };
}

/** La ficha que edita el formulario, igual en los dos modos. */
type EditableCoverage = {
  insurer: string;
  insurerId: string | null;
  planName: string | null;
  payerPlanId: string | null;
  memberId: string | null;
  copagoCents: number | null;
};
type EditablePatient = {
  id: string;
  firstName: string;
  lastName: string;
  documentId: string | null;
  email: string | null;
  phone: string | null;
  dateOfBirth: Date | string | null;
  updatedAt: string | null;
  coverage: EditableCoverage | null;
  assignedPractitionerId: string | null;
  diagnosisTitle: string | null;
  diagnosisNote: string | null;
  notes: string | null;
  /** PP-STAFF2: `undefined` = la proyección no lo trae (no se muestra ni se escribe); `null` = sin domicilio. */
  address: PortalPendingAddressT | null | undefined;
  /**
   * BC1 M30 (IMP-UI4): sexo y «Otros teléfonos / emails». `undefined` = la proyección no los trae (mismo criterio que el
   * domicilio): no se muestran ni se mandan, porque arrancar vacío y guardar le borraría a la ficha lo que tenía.
   */
  extras: { sex: string | null; otherPhones: string[]; otherEmails: string[] } | undefined;
  /**
   * HF-PASS (M42e): pasaporte opcional. `undefined` = la proyección no lo trae (mismo criterio que `extras`): el campo no
   * se muestra ni se manda, porque arrancar vacío y guardar le borraría el pasaporte a la ficha.
   */
  passport: string | null | undefined;
};

/** CF5-P (diseño §1d: Drawer que se cierra al guardar → toast). Antes el drawer se cerraba sin confirmar nada. */
export const PATIENT_SAVED_TOAST = "Datos guardados";

const toIso = (d: Date | string) => new Date(d).toISOString();

function fromFull(p: PatientWithRelations): EditablePatient {
  const c = p.coverages[0];
  return {
    id: p.id,
    firstName: p.firstName,
    lastName: p.lastName,
    documentId: p.documentId,
    email: p.email,
    phone: p.phone,
    dateOfBirth: p.dateOfBirth,
    updatedAt: toIso(p.updatedAt),
    coverage: c
      ? {
          insurer: c.insurer,
          insurerId: c.insurerId,
          planName: c.planName,
          payerPlanId: c.payerPlanId ?? null,
          memberId: c.memberId,
          copagoCents: c.copagoCents ?? null,
        }
      : null,
    assignedPractitionerId: p.assignedPractitionerId,
    diagnosisTitle: p.diagnosisTitle,
    diagnosisNote: p.diagnosisNote,
    notes: p.notes,
    address: patientAddressFromColumns(p),
    extras: { sex: p.sex, otherPhones: p.otherPhones ?? [], otherEmails: p.otherEmails ?? [] },
    passport: p.passport,
  };
}

function fromAdmin(p: AdminEditablePatient): EditablePatient {
  const c = p.coverage;
  return {
    id: p.id,
    firstName: p.firstName,
    lastName: p.lastName,
    documentId: p.documentId,
    email: p.email,
    phone: p.phone,
    dateOfBirth: p.dateOfBirth,
    updatedAt: toIso(p.updatedAt),
    // Texto libre (`insurerId` null) queda como «Otra» con su nombre, igual que en el perfil completo.
    coverage: c
      ? {
          insurer: c.insurer,
          insurerId: c.insurerId,
          planName: c.planName,
          payerPlanId: c.payerPlanId,
          memberId: c.memberId,
          copagoCents: c.copagoCents,
        }
      : null,
    assignedPractitionerId: null,
    diagnosisTitle: null,
    diagnosisNote: null,
    notes: null,
    address: "addressLine" in p && p.addressLine !== undefined ? patientAddressFromColumns(p as AddressColumns) : undefined,
    // La proyección `admin` los trae desde W3 (REV-W2 → IMP-UI4); las tres claves juntas o el bloque no se muestra.
    extras:
      p.otherPhones !== undefined && p.otherEmails !== undefined && p.sex !== undefined
        ? { sex: p.sex, otherPhones: p.otherPhones, otherEmails: p.otherEmails }
        : undefined,
    passport: p.passport,
  };
}

type EditPatientModalProps =
  | {
      mode?: "full";
      patient: PatientWithRelations;
      insurers: InsurerOption[];
      practitioners: PractitionerOption[];
      canReassign: boolean;
      /** WA-U3: el consultorio manda avisos por WhatsApp (lo calcula la página; con `off`, false sin queries). */
      whatsappActive?: boolean;
      /** D-WA2-11: el consultorio prendió el consentimiento por defecto (`whatsAppPatientUiFlags().consentDefault`). */
      whatsappConsentDefault?: boolean;
      onClose: () => void;
    }
  | {
      /**
       * T3d-1u (plan §23.5): «Editar datos» de la ficha `admin` (Secretaria, Admin con `patients.editAdmin`). Datos
       * personales, cobertura y copago propio; NO manda `notes`/`diagnosisTitle`/`diagnosisNote` (ni vacías:
       * `updatePatient` rechaza el pedido entero) ni reasigna.
       */
      mode: "admin";
      patient: AdminEditablePatient;
      insurers: InsurerOption[];
      /** WA-U3: la Secretaría registra el consentimiento (dato administrativo, `patients.editAdmin`). */
      whatsappActive?: boolean;
      /** D-WA2-11: ídem modo `full`. */
      whatsappConsentDefault?: boolean;
      onClose: () => void;
    };

/*
 * PF1.1 (C-PF2): el drawer «Editar paciente» salió de `hero.tsx` a su propio módulo para cargarlo con `next/dynamic`
 * (precarga en hover/foco de «Editar»). Son ~400 líneas de formulario (cobertura, planes de la prestadora, profesional
 * a cargo) que la mayoría de las visitas a la ficha no abre. El código es el mismo de antes; solo cambió de archivo.
 */
export function EditPatientModal(props: EditPatientModalProps) {
  const { insurers, onClose } = props;
  const mode: PatientFormMode = props.mode === "admin" ? "admin" : "full";
  const practitioners = props.mode === "admin" ? [] : props.practitioners;
  const canReassign = props.mode === "admin" ? false : props.canReassign;
  // Se normaliza una vez (la ficha no cambia mientras el drawer está abierto: al guardar se cierra).
  const [patient] = useState<EditablePatient>(() =>
    props.mode === "admin" ? fromAdmin(props.patient) : fromFull(props.patient)
  );
  const confirm = useConfirm();
  // CF5-P: el guardado pasa por `useSaveAction`: un throw de red ya no tira «Algo salió mal» (se perdía lo editado), el
  // error del server sigue inline (el drawer queda abierto) y el éxito confirma con «Datos guardados» al cerrar.
  const save = useSaveAction({ errorTo: "inline", errorTitle: "No pudimos guardar los cambios" });
  const pending = save.busy;
  // Validación del cliente y la carga del consentimiento de WhatsApp; los errores de las actions los guarda `save`.
  const [clientError, setError] = useState<string | null>(null);
  const error = clientError ?? save.error;
  // PP-STAFF2: errores del domicilio por campo (validación del cliente con el schema del server, antes de escribir).
  const [addressErrors, setAddressErrors] = useState<Record<string, string[]>>({});
  // HF-PASS (M42e): error del campo «Pasaporte (opcional)» (local o el que devuelve `updatePatient`).
  const [passportError, setPassportError] = useState<string | null>(null);
  // BC2 · U-PAT: errores de largo de «Mi diagnóstico» / «Mis notas generales» (topes del resumen por autor, M32).
  const [summaryErrors, setSummaryErrors] = useState<Record<string, string[]>>({});
  const currentCoverage = patient.coverage;
  const initialCoverageMode = currentCoverage
    ? currentCoverage.insurerId
      ? `ins:${currentCoverage.insurerId}`
      : "other"
    : "particular";
  const [coverageMode, setCoverageMode] = useState(initialCoverageMode);
  const [otherInsurerName, setOtherInsurerName] = useState(
    currentCoverage && !currentCoverage.insurerId ? currentCoverage.insurer : ""
  );
  // T3-Z B1: copago propio en `MoneyInput` (centavos, teclado numérico en el celular) en vez de texto libre.
  const [ownCopagoCents, setOwnCopagoCents] = useState<number | null>(currentCoverage?.copagoCents ?? null);
  const [ownCopagoInvalid, setOwnCopagoInvalid] = useState(false);
  const [assignedKine, setAssignedKine] = useState<string>(
    patient.assignedPractitionerId ?? ""
  );
  // BC1 M30 (IMP-UI4): chips de «Otros teléfonos / emails». El principal de la ficha va como `main`: sumarlo como
  // «otro» es un error de carga.
  const otherPhones = useContactList("phone", patient.extras?.otherPhones, patient.phone);
  const otherEmails = useContactList("email", patient.extras?.otherEmails, patient.email);
  // EV1-C2: en Clínica general no hay «diagnóstico» de kinesiología; los campos
  // (`diagnosisTitle/Note`) son los mismos, pero se rotulan como motivo de consulta.
  const isKine = useTenantModules().has("diagnostico");

  // ── WhatsApp (WA-U3, brief §26.5) ─────────────────────────────────────
  // El estado se lee al abrir (diferido, fresco: el paciente pudo responder BAJA con la ficha abierta) y solo con
  // WhatsApp activo. `null` del server = el consultorio no lo tiene activo (se desconectó): la sección no se muestra.
  // Revocar es inmediato (con `useConfirm`); otorgar se aplica al guardar, DESPUÉS de los datos, porque se ancla al
  // teléfono que quede guardado (WA-D17) y el staff puede estar corrigiéndolo en este mismo formulario.
  const whatsappActive = props.whatsappActive === true;
  const whatsappConsentDefault = props.whatsappConsentDefault === true;
  const [waState, setWaState] = useState<PatientWaConsentState | null | undefined>(undefined);
  const [waError, setWaError] = useState<string | null>(null);
  const [waGrant, setWaGrant] = useState(false);
  const [waRevoking, setWaRevoking] = useState(false);
  useEffect(() => {
    if (!whatsappActive) return;
    let alive = true;
    loadWhatsAppPatientUi()
      .then((m) => m.getPatientWhatsAppConsentState({ patientId: patient.id }))
      .then((r) => {
        if (!alive) return;
        if (r.ok) setWaState(r.data);
        else setWaError(r.error);
      })
      .catch(() => {
        if (alive) setWaError(WA_CONSENT_UI_COPY.loadFailed);
      });
    return () => {
      alive = false;
    };
  }, [whatsappActive, patient.id]);

  const revokeWa = async () => {
    if (!(await confirm(WA_CONSENT_UI_COPY.revokeConfirm))) return;
    setWaRevoking(true);
    setWaError(null);
    try {
      const { setPatientWhatsAppConsent } = await import("@/lib/whatsapp-consent-actions");
      const r = await setPatientWhatsAppConsent({ patientId: patient.id, granted: false, version: WA_CONSENT_VERSION });
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setWaGrant(false);
      setWaState((s) =>
        s ? { ...s, status: "REVOKED", at: new Date().toISOString(), source: "STAFF", phoneChanged: false, versionOutdated: false } : s
      );
    } catch {
      setError(WA_CONSENT_UI_COPY.loadFailed);
    } finally {
      setWaRevoking(false);
    }
  };

  // ── Plan del catálogo (B1) ────────────────────────────────────────────
  // Si la OS elegida está vinculada a una prestadora del catálogo, el plan
  // se elige de sus planes (globales + propuestos por este consultorio) y se
  // guarda como `payerPlanId`; "Otro plan…" lo propone (`proposePayerPlan`,
  // idempotente: si ya existe con ese nombre devuelve el mismo). Sin
  // prestadora queda el texto libre de siempre.
  const selectedInsurer = coverageMode.startsWith("ins:")
    ? insurers.find((i) => `ins:${i.id}` === coverageMode)
    : undefined;
  const payerId = selectedInsurer?.payerId ?? null;
  const initialPayerId = insurers.find((i) => `ins:${i.id}` === initialCoverageMode)?.payerId ?? null;
  // Estado inicial del picker, solo con prestadora: plan vinculado → su id;
  // plan escrito a mano antes del catálogo → "Otro plan…" con ese texto (al
  // guardar se propone y queda vinculado); sin plan → "".
  const initialPlanChoice = !initialPayerId
    ? ""
    : currentCoverage?.payerPlanId
      ? currentCoverage.payerPlanId
      : currentCoverage?.planName
        ? OTHER_PLAN
        : "";
  const initialNewPlanName =
    initialPlanChoice === OTHER_PLAN ? (currentCoverage?.planName ?? "") : "";
  const [planChoice, setPlanChoice] = useState(initialPlanChoice);
  const [newPlanName, setNewPlanName] = useState(initialNewPlanName);
  const [plans, setPlans] = useState<PayerPlanOption[] | null>(null);
  useEffect(() => {
    if (!payerId) {
      setPlans(null);
      return;
    }
    let alive = true;
    setPlans(null);
    listPayerPlans(payerId)
      .then((rows) => {
        if (alive) setPlans(rows);
      })
      .catch(() => {
        if (alive) setPlans([]);
      });
    return () => {
      alive = false;
    };
  }, [payerId]);

  const changeCoverageMode = (v: string) => {
    setCoverageMode(v);
    // Volver a la OS original recupera su plan; otra OS arranca sin plan.
    if (v === initialCoverageMode) {
      setPlanChoice(initialPlanChoice);
      setNewPlanName(initialNewPlanName);
    } else {
      setPlanChoice("");
      setNewPlanName("");
    }
  };

  // Optimistic lock (A2a-S08): el `updatedAt` que vio este formulario. Se
  // actualiza tras un guardado OK, así un reintento (p. ej. si falló la
  // cobertura después de guardar los datos) no choca contra sí mismo.
  const expectedUpdatedAt = useRef<string | null>(patient.updatedAt);
  // Dirty-guard (A2b-S-ui): Esc / fondo / X piden confirmación si hay cambios.
  const formRef = useRef<HTMLFormElement | null>(null);
  // CF5 FR-3: un envío en curso (incluye el diálogo de la obra social, que va antes de `save.run`).
  const submitting = useRef(false);
  const { dirty, onFormInput } = useFormDirty(formRef, {
    coverageMode,
    otherInsurerName,
    assignedKine,
    planChoice,
    newPlanName,
    ownCopagoCents,
    waGrant,
    otherPhones: otherPhones.toSubmit(),
    otherEmails: otherEmails.toSubmit(),
  });
  const initialPlan = currentCoverage?.planName ?? "";
  const initialMember = currentCoverage?.memberId ?? "";
  const initialOther = currentCoverage && !currentCoverage.insurerId ? currentCoverage.insurer : "";

  const submit = async (formData: FormData) => {
    // Enter envía aunque el botón esté deshabilitado: la guarda va acá (diseño §1b).
    if (save.busy) return;
    setError(null);
    setAddressErrors({});
    // BC2 · U-PAT: el resumen propio topa en 80 / 2000 / 4000 (M32); se frena antes de escribir nada.
    const tooLong = clinicalSummaryFieldErrors(mode, formData);
    setSummaryErrors(tooLong);
    if (Object.keys(tooLong).length > 0) {
      setError(CLINICAL_SUMMARY_TOO_LONG);
      return;
    }
    // PP-STAFF2: el domicilio se valida ANTES de escribir nada (todo o nada, `Patient_address_check`): un domicilio a
    // medias no tiene que dejar guardado el resto del formulario y el drawer abierto con un error a mitad de camino.
    let addressChange: { value: PortalPendingAddressT | null } | null = null;
    if (patient.address !== undefined) {
      const checked = validateAddressForm(addressFromForm(formData));
      if (!checked.ok) {
        setAddressErrors(checked.fieldErrors);
        setError(PATIENT_ADDRESS_COPY.invalid);
        return;
      }
      if (!samePatientAddress(patient.address, checked.value)) addressChange = { value: checked.value };
    }
    const planName = String(formData.get("coveragePlan") ?? "").trim();
    const memberId = String(formData.get("coverageMember") ?? "").trim();
    // Copago propio (solo modo admin; el profesional lo cambia desde el modal del turno, como siempre).
    const copago =
      mode === "admin"
        ? copagoFieldFromCents(ownCopagoCents, ownCopagoInvalid, currentCoverage?.copagoCents ?? null)
        : ({ kind: "none" } as const);
    if (copago.kind === "invalid") {
      setError("Revisá el copago propio: tiene que ser un monto en pesos, por ejemplo 6.000.");
      return;
    }
    // HF-PASS (M42e): el pasaporte se revisa antes de mandar (misma regla que el CHECK); solo si se tocó (D-TEL-4).
    const passportRaw = formData.get("passport");
    if (typeof passportRaw === "string" && !samePassport(passportRaw, patient.passport)) {
      const pv = normalizePassport(passportRaw);
      if (pv !== null && !isValidPassport(pv)) {
        setPassportError(PASSPORT_INVALID_COPY);
        setError(PASSPORT_INVALID_COPY);
        return;
      }
    }
    setPassportError(null);
        // WA-U3: sin celular válido no se puede registrar el consentimiento; se frena antes de guardar nada.
    const wantsWa = whatsappActive && !!waState && waGrant;
    const waPhoneError = consentPhoneError(wantsWa, String(formData.get("phone") ?? ""));
    if (waPhoneError) {
      setError(waPhoneError);
      return;
    }
    // H2 (A2a-S08): dirty-check de la cobertura. Antes se re-guardaba siempre
    // con OS "Otra" (y el server hacía delete+create), borrando el copago
    // propio del paciente sin avisar.
    const norm = (v: string) => v.trim().toLowerCase();
    const osChanged =
      coverageMode !== initialCoverageMode ||
      (coverageMode === "other" && norm(otherInsurerName) !== norm(initialOther));
    const planDirty = payerId
      ? planChoice !== initialPlanChoice ||
        (planChoice === OTHER_PLAN && newPlanName.trim() !== initialNewPlanName.trim())
      : planName !== initialPlan;
    const coverageDirty =
      osChanged || (coverageMode !== "particular" && (planDirty || memberId !== initialMember));
    if (payerId && coverageDirty && planChoice === OTHER_PLAN && !newPlanName.trim()) {
      setError("Escribí el nombre del plan o elegí uno de la lista.");
      return;
    }
    let resetCopago = false;
    const ask = osChanged ? coverageChangeConfirm(currentCoverage?.copagoCents ?? null) : null;
    if (ask) {
      const ok = await confirm(ask);
      if (!ok) return;
      resetCopago = true;
    }

    const outcome = await save.run(async () => {
      // T3d-1u: en modo admin el payload sale SIN claves clínicas (`patientUpdatePayload`).
      // BC1 M30 (IMP-UI4): las listas REEMPLAZAN las guardadas; solo viajan si la proyección las trajo (`extras`).
      const updateResult = await updatePatient({
        // GA WA2 · TEL-U-PAT2 (D-TEL-4): el teléfono y «Otros teléfonos» que no se tocaron no viajan (un crudo viejo que
        // no parsea no bloquea guardar otro dato).
        // HF-PASS (M42e): el pasaporte, igual (`initial.passport`).
        ...patientUpdatePayload(mode, patient.id, expectedUpdatedAt.current, formData, {
          phone: patient.phone,
          ...(patient.passport !== undefined ? { passport: patient.passport } : {}),
        }),
        ...patientExtrasPayload(
          patient.extras ? { otherPhones: otherPhones.toSubmit(), otherEmails: otherEmails.toSubmit() } : undefined,
          patient.extras ? { otherPhones: patient.extras.otherPhones } : undefined
        ),
      });
      if (!updateResult.ok) {
        // HF-PASS: el error del pasaporte (si lo hubo) en su campo y en el aviso, en vez del «Datos inválidos» general.
        const passportMsg = updateResult.fieldErrors?.passport?.[0];
        if (passportMsg) setPassportError(passportMsg);
        return { ok: false as const, error: passportMsg ?? updateResult.error };
      }
      expectedUpdatedAt.current = updateResult.data.updatedAt;

      // PP-STAFF2: el domicilio, con el `updatedAt` que acaba de devolver `updatePatient` (mismo lock optimista).
      if (addressChange) {
        const a = await setPatientAddress({
          patientId: patient.id,
          address: addressChange.value,
          ...(expectedUpdatedAt.current ? { expectedUpdatedAt: expectedUpdatedAt.current } : {}),
        });
        if (!a.ok) {
          if (a.fieldErrors) setAddressErrors(a.fieldErrors);
          return { ok: false as const, error: PATIENT_ADDRESS_COPY.savedWithoutAddress + a.error };
        }
        expectedUpdatedAt.current = a.data.updatedAt;
      }

      // Coverage update — only when something actually changed.
      if (coverageDirty) {
        let cov;
        if (coverageMode === "particular") {
          cov = await setPatientCoverage({ patientId: patient.id, resetCopago });
        } else if (coverageMode === "other") {
          cov = await setPatientCoverage({
            patientId: patient.id,
            insurerName: otherInsurerName,
            planName,
            memberId,
            resetCopago,
          });
        } else {
          const insurerId = coverageMode.replace("ins:", "");
          let payerPlanId: string | undefined;
          let planText = planName;
          if (payerId) {
            planText = "";
            if (planChoice === OTHER_PLAN) {
              const proposed = await proposePayerPlan(payerId, newPlanName.trim());
              if (!proposed.ok) {
                return { ok: false as const, error: proposed.error };
              }
              payerPlanId = proposed.data.id;
            } else if (planChoice && (plans === null || plans.some((p) => p.id === planChoice))) {
              // `plans === null` = todavía cargando: se manda el id y lo valida el server.
              payerPlanId = planChoice;
            } else if (planChoice) {
              // El plan vinculado ya no está en el catálogo (Plataforma lo
              // archivó): se conserva como texto en vez de rechazar el guardado.
              planText = currentCoverage?.planName ?? "";
            }
          }
          cov = await setPatientCoverage({
            patientId: patient.id,
            insurerId,
            planName: planText,
            payerPlanId,
            memberId,
            resetCopago,
          });
        }
        if (!cov.ok) {
          return { ok: false as const, error: cov.error };
        }
      }

      // Copago propio, después de la cobertura: si la OS cambió y el copago viejo se borró (`resetCopago`), el monto
      // nuevo queda sobre la cobertura nueva.
      if (copago.kind === "set") {
        const r = await setPatientDefaultCopago({ patientId: patient.id, copagoCents: copago.cents });
        if (!r.ok) {
          return { ok: false as const, error: r.error };
        }
      }

      // Reasignar: `tenant.sensitive` (T3-Z M2), lo decide `canReassign` del server.
      if (canReassign && assignedKine !== (patient.assignedPractitionerId ?? "")) {
        const r = await assignPatientToPractitioner({
          patientId: patient.id,
          practitionerId: assignedKine || null,
        });
        if (!r.ok) {
          return { ok: false as const, error: r.error };
        }
      }

      // WA-U3: el consentimiento, al final (ancla al teléfono recién guardado). Si falla, los datos ya quedaron: el
      // drawer sigue abierto con el motivo y un reintento no choca (`expectedUpdatedAt` ya se actualizó).
      if (wantsWa) {
        try {
          const { setPatientWhatsAppConsent } = await import("@/lib/whatsapp-consent-actions");
          const r = await setPatientWhatsAppConsent({ patientId: patient.id, granted: true, version: WA_CONSENT_VERSION });
          if (!r.ok) {
            return { ok: false as const, error: WA_CONSENT_UI_COPY.savedWithoutConsent + r.error };
          }
        } catch {
          return { ok: false as const, error: WA_CONSENT_UI_COPY.savedWithoutConsent + WA_CONSENT_UI_COPY.loadFailed };
        }
      }

      return { ok: true as const, data: undefined };
    }, { success: PATIENT_SAVED_TOAST });
    // PF-0d: sin `router.refresh()`. `updatePatient`, `setPatientCoverage` y `assignPatientToPractitioner` revalidan
    // `/pacientes/<id>` en su OK: cada respuesta trae la ficha nueva (la última, el estado final). Re-render: (a).
    if (outcome.kind === "ok") onClose();
  };

  // `dateOfBirth` es fecha civil (excepción de AGENTS §4): el ISO tal cual, sin TZ.
  const dobIso = patient.dateOfBirth ? toIso(patient.dateOfBirth).slice(0, 10) : "";

  return (
    <Drawer open onClose={onClose} title={mode === "admin" ? "Editar datos" : "Editar paciente"} width={560} dirty={dirty}>
      {/* CF5 FR-3: `onSubmit` y no `action`. Una form action es una transition async (en el React canary de Next 14.2) y
          el `useConfirm` de «Cambiar la obra social» (antes del primer `await` de `submit`) quedaba retenido por ella,
          que a su vez esperaba al diálogo: el diálogo no aparecía nunca y «Guardar» no hacía nada. La validación nativa
          (`required`) corre igual antes del evento `submit`. */}
      <form
        ref={formRef}
        onSubmit={(e) => {
          e.preventDefault();
          // Doble envío: `save.busy` cubre el guardado; `submitting` cubre además la ventana del diálogo de la obra
          // social (antes de `save.run`), en la que Enter otra vez abriría un segundo diálogo.
          if (submitting.current) return;
          submitting.current = true;
          void submit(new FormData(e.currentTarget)).finally(() => {
            submitting.current = false;
          });
        }}
        onInput={onFormInput}
        onChange={onFormInput}
        style={{ display: "flex", flexDirection: "column", gap: 14 }}
      >
        <Section title="Datos personales">
          <Grid2>
            <FormField label="Nombre" name="firstName" required defaultValue={patient.firstName} />
            <FormField label="Apellido" name="lastName" required defaultValue={patient.lastName} />
          </Grid2>
          <Grid2>
            <FormField label="DNI" name="documentId" defaultValue={patient.documentId ?? ""} />
            <FormField label="Fecha de nacimiento" name="dateOfBirth" type="date" defaultValue={dobIso} />
          </Grid2>
          {patient.passport !== undefined && (
            <FormField
              label={PASSPORT_LABEL}
              name="passport"
              autoComplete="off"
              defaultValue={patient.passport ?? ""}
              error={passportError ?? undefined}
            />
          )}
          {patient.extras && <PatientSexField defaultValue={patient.extras.sex} />}
          <Grid2>
            {/* T3-Y (decisión de Martin 19-oct): la recepción carga y corrige el email (se revirtió el bloqueo de
                T3-Z A1). La red del portal es PD-15: auto-vínculo solo con email verificado y una sola ficha. */}
            <FormField label="Email" name="email" type="email" defaultValue={patient.email ?? ""} />
            {/* GA WA2 · TEL-U-PAT2 (C-TEL-3, «Adopción» fila 4): modo `any` (fijo, celular o del exterior). Un valor viejo
                que no parsea se muestra con un aviso (no un error) y, si nadie lo toca, no viaja (D-TEL-4). */}
            <PhoneInput label="Teléfono" name="phone" mode="any" optional defaultValue={patient.phone ?? ""} />
          </Grid2>
          {patient.extras && (
            <>
              <ContactListField kind="phone" state={otherPhones} disabled={pending} />
              <ContactListField kind="email" state={otherEmails} disabled={pending} />
            </>
          )}
        </Section>

        {patient.address !== undefined && (
          <PatientAddressFields initial={patient.address} fieldErrors={addressErrors} />
        )}

        {whatsappActive && waState !== null && (
          <Section title={WA_CONSENT_UI_COPY.sectionTitle}>
            <WhatsAppConsentRow
              state={waState}
              error={waError}
              grantChecked={waGrant}
              onGrantChange={setWaGrant}
              onRevoke={() => void revokeWa()}
              revoking={waRevoking}
              disabled={pending}
            />
            {/* D-WA2-11: sin respuesta del paciente (estado NULL) la casilla NO se pretilda aunque el consultorio tenga el
                consentimiento por defecto, y el guardado nunca manda `preset`: solo se avisa. */}
            {whatsappConsentDefault && waState?.status === null && (
              <p data-wa-default-hint style={{ margin: 0, fontSize: 12, color: "var(--navy-500)" }}>
                {EDIT_PATIENT_COPY.waDefaultHint}
              </p>
            )}
          </Section>
        )}

        <Section title="Cobertura - Obra social">
          <FormField
            as="select"
            label=""
            value={coverageMode}
            onChange={changeCoverageMode}
            options={[
              { value: "particular", label: "Particular (sin cobertura)" },
              ...insurers.map((i) => ({ value: `ins:${i.id}`, label: i.name })),
              { value: "other", label: "Otra (escribir manualmente)" },
            ]}
          />
          {coverageMode === "other" && (
            <FormField
              label="Nombre de la obra social"
              value={otherInsurerName}
              onChange={(v) => setOtherInsurerName(v)}
              placeholder="Ej: PAMI, IOSFA…"
            />
          )}
          {coverageMode !== "particular" && (
            <Grid2>
              {payerId ? (
                <FormField
                  as="select"
                  label="Plan"
                  value={planChoice}
                  onChange={setPlanChoice}
                  disabled={plans === null}
                  options={planOptions({
                    plans,
                    planChoice,
                    fallbackName: currentCoverage?.planName ?? null,
                  })}
                />
              ) : (
                <FormField
                  label="Plan"
                  name="coveragePlan"
                  defaultValue={currentCoverage?.planName ?? ""}
                  placeholder="210, Black, …"
                />
              )}
              <FormField
                label="N° de afiliado"
                name="coverageMember"
                defaultValue={currentCoverage?.memberId ?? ""}
              />
            </Grid2>
          )}
          {coverageMode !== "particular" && payerId && planChoice === OTHER_PLAN && (
            <FormField
              label="Nombre del plan"
              value={newPlanName}
              onChange={setNewPlanName}
              placeholder="Ej: 310, Plan Joven…"
              hint="Si no está en la lista, lo sumamos para este consultorio."
            />
          )}
          {mode === "admin" && (
            <MoneyInput
              label="Copago propio (opcional)"
              value={ownCopagoCents}
              onChange={setOwnCopagoCents}
              onInvalidChange={setOwnCopagoInvalid}
              placeholder="ej: 6.000"
              hint="Reemplaza el copago de la cobertura en los próximos turnos. Si lo borrás no cambia: para volver al de la obra social, cambiá la cobertura."
            />
          )}
        </Section>

        {canReassign && (
          <Section title="Asignación - Profesional asignado">
            {/* CF4 (PRO): «Profesional» en todas las verticales (antes «Kinesiólogo asignado» en Kinesiología). */}
            <FormField
              as="select"
              label="Profesional asignado"
              // A2b: el hint anterior ("visible para todos los kines") era falso —
              // sin asignación, la HC completa la ven OWNER/ADMIN y los demás
              // profesionales solo ven datos básicos (salvo que se la compartan).
              hint="Sin profesional asignado: la historia clínica la ven el Titular y los administradores que atienden, y a quien se la compartas. El resto del equipo ve los datos básicos."
              value={assignedKine}
              onChange={(v) => setAssignedKine(v)}
              options={[
                { value: "", label: "Consultorio común" },
                ...practitioners.map((p) => ({ value: p.id, label: p.name })),
              ]}
            />
          </Section>
        )}

        {/* Modo admin: sin notas ni diagnóstico (la historia clínica la escribe cada profesional que lo atiende, BC2).
            BC2 · U-PAT: en `full` los tres campos son el resumen PROPIO de quien edita («Mi diagnóstico»; el core trae
            el suyo, nunca el de otro autor) y `updatePatient` los escribe en SU `PatientClinicalSummary`. */}
        {mode === "full" && (
          <>
            <Section title={isKine ? PATIENT_SUMMARY_FORM_COPY.diagnosisKine : PATIENT_SUMMARY_FORM_COPY.diagnosisGeneral}>
              <p style={{ fontSize: 12, color: "var(--navy-500)", margin: "0 0 8px" }}>{PATIENT_SUMMARY_FORM_COPY.privacy}</p>
              <FormField
                label="Título"
                name="diagnosisTitle"
                placeholder={isKine ? "ej: Lumbalgia" : "ej: Control anual"}
                defaultValue={patient.diagnosisTitle ?? ""}
                error={summaryErrors.diagnosisTitle?.[0]}
                hint="Máx. 80 caracteres."
              />
              <FormField
                as="textarea"
                label="Descripción"
                name="diagnosisNote"
                placeholder="Detalle del cuadro, objetivos, indicaciones…"
                defaultValue={patient.diagnosisNote ?? ""}
                error={summaryErrors.diagnosisNote?.[0]}
                hint={PATIENT_SUMMARY_FORM_COPY.autofillHint}
              />
            </Section>

            {/* A11y: antes era una `Section` con `label=""` y el textarea quedaba sin nombre accesible; ahora el rótulo
                es del campo, como en «Nuevo paciente». */}
            <FormField
              as="textarea"
              label={PATIENT_SUMMARY_FORM_COPY.notes}
              name="notes"
              defaultValue={patient.notes ?? ""}
              error={summaryErrors.notes?.[0]}
            />
          </>
        )}

        {error && (
          <div
            style={{
              padding: 10,
              borderRadius: 10,
              background: "var(--danger-bg)",
              color: "var(--danger-fg)",
              fontSize: 12,
            }}
          >
            {error}
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={pending}>
            Cancelar
          </Button>
          <Button type="submit" variant="primary" disabled={pending} busy={save.isBusy()} busyText="Guardando…">
            Guardar cambios
          </Button>
        </div>
      </form>
    </Drawer>
  );
}

/** Valor del select de plan que abre el campo "Nombre del plan". */
const OTHER_PLAN = "__other";

/**
 * Opciones del select de plan. Mientras cargan, el plan ya vinculado se
 * muestra igual (su nombre está en `Coverage.planName`) para que el select
 * no salte; si después no aparece en la lista (archivado por Plataforma), se
 * mantiene como opción con su nombre.
 */
function planOptions({
  plans,
  planChoice,
  fallbackName,
}: {
  plans: PayerPlanOption[] | null;
  planChoice: string;
  fallbackName: string | null;
}): { value: string; label: string }[] {
  const opts: { value: string; label: string }[] = [
    { value: "", label: plans === null ? "Cargando planes…" : "Sin plan" },
  ];
  for (const p of plans ?? []) {
    opts.push({ value: p.id, label: p.proposed ? `${p.name} (cargado por el consultorio)` : p.name });
  }
  if (planChoice && planChoice !== OTHER_PLAN && !(plans ?? []).some((p) => p.id === planChoice)) {
    opts.push({ value: planChoice, label: fallbackName ?? "Plan actual" });
  }
  opts.push({ value: OTHER_PLAN, label: "Otro plan…" });
  return opts;
}
