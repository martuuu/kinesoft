"use client";

import { useEffect, useId, useRef, useState, useTransition, type ReactNode } from "react";
import { useToast } from "@/components/ui/toast";
import dynamic from "next/dynamic";
import { Card } from "@/components/ui/card";
import { Avatar } from "@/components/ui/avatar";
import { Button, ButtonLink } from "@/components/ui/button";
import { Tag } from "@/components/ui/tag";
import { IconCal, IconChevR, IconMail, IconPlus } from "@/components/ui/icons";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { getPatientAddressOrigin, sendPatientPortalInvite, setPatientArchived } from "@/lib/patients";
import {
  SELF_CREATED_CHIP,
  addressFromPortalText,
  patientAddressText,
  selfCreatedTooltip,
  type PatientAddressColumnsLike,
} from "@/lib/patient-address-display";
import type { PatientAdminCore, PatientOfficeNoteView } from "@/lib/patients-types";
import { SharePatientButton } from "@/components/patients/share-patient-button";
import type { ArchivePatientResult } from "@/components/patients/archive-patient-dialog";
import { DisciplineChip } from "@/components/planes/discipline-chip";
import type { HeroPlanChip, PatientHeroProps } from "@/components/planes/plan-editor-types";
import { disciplineLabel } from "@/lib/plan-display";
import type { PatientArchivePlansAction } from "@/lib/plans-lifecycle-state";
import { WhatsAppIcon } from "@/components/ui/brand-icons";
import type { Capability } from "@/lib/capabilities";
import { formatDateAR } from "@/lib/format";
import { usePhoneLabel } from "./phone-labels";
import { toARDateKey } from "@/lib/datetime-ar";
import type { ContactPaymentLinkInput } from "@/components/patients/contact-actions-logic";
import { PATIENT_SEX_LABELS, isPatientSex } from "@/lib/patient-sex";
import { OfficeNoteAddButton, OfficeNoteBlock, useOfficeNote } from "./office-note";
import type { PatientWithRelations, InsurerOption, PractitionerOption } from "./types";

import heroStyles from "./hero.module.css";
import contactStyles from "@/components/patients/contact-actions.module.css";

/**
 * CF3 (D-CF3-8, SH-U): menú del teléfono (WhatsApp, llamar, copiar, recordatorios, turnero, link de pago, portal).
 * DIFERIDO: acá queda solo el botón; el panel, su lectura (`getPatientShareBundle`) y el `PaymentLinkDrawer` bajan
 * con `import()` al primer click (precarga en hover/foco). `/pacientes/[id]` está a ≈10 kB de su techo de 180.
 */
const loadContactActions = () => import("@/components/patients/contact-actions");
function preloadContactActions() {
  void loadContactActions().catch(() => {});
}
const ContactActionsPanel = dynamic(() => loadContactActions().then((m) => m.ContactActionsPanel), {
  ssr: false,
  loading: () => null,
});
/** PF1.1 (C-PF2): «Editar paciente» diferido; `preloadEditPatient` lo baja en hover/foco del botón. */
const loadEditPatient = () => import("./edit-patient-drawer");
function preloadEditPatient() {
  void loadEditPatient().catch(() => {});
}
const EditPatientModal = dynamic(() => loadEditPatient().then((m) => m.EditPatientModal), {
  ssr: false,
  loading: () => null,
});

/**
 * FC-3d (§24.2 hallazgo 15, §24.9): el diálogo L9 de archivar arrastraba `Modal` al first load del perfil (≈3 kB gz)
 * para algo que casi nadie abre; ahora baja recién al pedir «Archivar» (se precarga en hover/foco del botón). La
 * pregunta «¿hay planes vivos?» (`shouldAskArchivePlans`) vive en el mismo módulo y se lee de ahí al hacer click: es
 * una sola fuente con la fila y el bulk, y el `import()` ya en vuelo deja el diálogo listo para abrirse.
 */
/**
 * FC-3d (§24.9, compensación del tope de 175 kB): el banner del pedido de «Mis datos» del portal se carga solo con una
 * server action al montar y en el SSR no pinta nada (sin pedido tampoco después), así que bajarlo en un chunk aparte no
 * cambia lo que se ve: llega en paralelo con su lectura. Vale para los dos heroes (`full` y `admin`).
 */
const PortalRequestBanner = dynamic(() => import("./portal-request-banner").then((m) => m.PortalRequestBanner), {
  ssr: false,
  loading: () => null,
});
/**
 * PP-STAFF2 (R1, H-CLAIM-7, filas 64/101): bandeja de pedidos de vínculo del portal. Mismo criterio que el banner de
 * arriba: se carga sola al montar, sin pedidos no pinta nada, y su `useConfirm` + `useSaveAction` bajan en otro chunk.
 */
const PortalLinkRequestsBanner = dynamic(
  () => import("./portal-link-requests-banner").then((m) => m.PortalLinkRequestsBanner),
  { ssr: false, loading: () => null }
);

/** CF5-P: copy del archivar del hero (el éxito antes no decía nada; la ficha solo cambiaba la etiqueta). */
export const HERO_ARCHIVE_COPY = {
  archived: "Paciente archivado",
  restored: "Paciente reactivado",
  thrown: "No pudimos conectar. Revisá la conexión y probá de nuevo.",
  portalThrown: "No pudimos conectar. Revisá la conexión y probá de nuevo.",
} as const;

const loadArchiveDialog = () => import("@/components/patients/archive-patient-dialog");
function preloadArchiveDialog() {
  void loadArchiveDialog().catch(() => {});
}
// HF-ARC (29-nov): la Secretaría y el Titular sin agenda (`admin` + `patients.editAdmin`) también eliminan (archivan)
// pacientes; el flujo compartido vive aparte y entra diferido.
const PatientArchiveButton = dynamic(
  () => import("@/components/patients/patient-archive-flow").then((m) => m.PatientArchiveButton),
  { ssr: false }
);
const ArchivePatientDialog = dynamic(() => loadArchiveDialog().then((m) => m.ArchivePatientDialog), {
  ssr: false,
  loading: () => null,
});

/**
 * Avatar del hero (D5 de VX0-b): iniciales sobre color, como en la lista, hasta que haya foto. Antes era el
 * `PhotoSlot` rayado con el rótulo «paciente» en monoespaciada (un placeholder de maqueta en producción).
 */
function HeroAvatar({ firstName, lastName }: { firstName: string; lastName: string }) {
  // MB2-PAC: el envoltorio deja que el celular lo baje a 48 (el tamaño de `Avatar` va inline).
  return (
    <span className={heroStyles.avatar}>
    <Avatar
      // Primer nombre + apellido: «María José Pérez» → «MP», no «MJ».
      name={`${firstName.trim().split(/\s+/)[0] ?? ""} ${lastName.trim()}`}
      size={72}
      tone="sky"
      style={{ borderRadius: 20 }}
    />
    </span>
  );
}

/**
 * Hero del perfil `full`. S22h (ES3): el chip único de plan
 * (`HeroPlanState`, P0-S02u-perfil) pasa a un chip POR PLAN VIVO con su
 * disciplina (`heroPlanChips`: ACTIVE antes que PAUSED). Un paciente puede
 * tener Kine y Osteo en paralelo, y "Plan activo +1" no decía cuál.
 * "Plan" significa tres cosas: el plan de la OBRA SOCIAL sigue siendo
 * `coverageLabel` (fact "Cobertura"), nunca un chip de acá.
 * Los chips no llevan título (PHI, PD-11): `HeroPlanChip` no lo trae.
 */
export function PatientHero({
  patient,
  age,
  coverageLabel,
  plans,
  insurers,
  practitioners,
  canReassign,
  plansEnabled,
  onOpenPlan,
  editRequest = 0,
  whatsappActive = false,
  whatsappConsentDefault = false,
  canSeeEmailReason = false,
  capabilities = [],
  viewerPractitionerId = null,
  nextBooking = null,
  officeNoteView = null,
  canEditOfficeNote = false,
}: PatientHeroProps & {
  /**
   * MB2-PAC (C-MB2-SCR): el próximo turno real (futuro, no cancelado ni ausente) que ya carga el loader
   * (`nextBooking`, CF3). Solo lo pinta el hero del celular; null = sin turnos próximos (no se muestra la fila).
   */
  nextBooking?: HeroNextBookingData | null;
  /**
   * PF1.1 (D6): contador que sube cuando otra superficie de la ficha pide «Editar paciente» (el «Cargar mi diagnóstico»
   * de Resumen). Cada cambio > 0 abre el drawer; el estado del drawer sigue viviendo acá.
   */
  editRequest?: number;
  /** WA-U3: el consultorio manda avisos por WhatsApp; «Editar paciente» muestra el consentimiento. */
  whatsappActive?: boolean;
  /** GA WA2 (D-WA2-11): pista de «Editar paciente» con los avisos activados por defecto. */
  whatsappConsentDefault?: boolean;
  /**
   * CF-MAIL (§28 G): quien administra (OWNER/ADMIN o `tenant.admin`) ve el código técnico de por qué no salió el mail
   * de «Enviar al portal» (`link_*`, `provider_error:…`), que es lo que se busca en Resend. El resto ve solo el copy.
   */
  canSeeEmailReason?: boolean;
  /** CF3 (SH-U): capabilities del MIEMBRO, para a quién se le puede hacer un link de pago desde el teléfono. */
  capabilities?: readonly Capability[];
  /** CF3 (SH-U): `actor.practitionerId` (`billing.collectOwn` cobra solo lo suyo). */
  viewerPractitionerId?: string | null;
  /**
   * CF6d (C-QF-NOTE5): la «Nota del consultorio» de la vista `full` (`patientCoreInTx`). Va aparte de `patient` porque
   * `PatientWithRelations` es el tipo de las pestañas y la nota solo se pinta acá.
   */
  officeNoteView?: PatientOfficeNoteView | null;
  /** CF6d: `!actor.support && writableError(actor) === null`, calculado en la página. */
  canEditOfficeNote?: boolean;
}) {
  // Modals lifted here — outside the <Card glass> — so backdrop-filter
  // on the card doesn't create a stacking context that traps position:fixed.
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (editRequest > 0) setEditing(true);
  }, [editRequest]);
  const [askPlans, setAskPlans] = useState(false);
  const livePlanCount = plansEnabled ? plans.length : 0;
  // CF3 (SH-U): el estado de «Enviar al portal» sube acá para que el menú del teléfono dispare el MISMO flujo que el
  // botón (mismo aviso, mismo «Enviando…»).
  const portal = usePortalInvite(patient.id);
  // HF-NOTE: un solo estado para el recuadro (en los datos) y «Agregar nota» (en las acciones, al lado de «Agregar turno»).
  const note = useOfficeNote({ patientId: patient.id, officeNoteView, canEdit: canEditOfficeNote });

  // L9: el diálogo junta la elección; la action va acá (single, no bulk).
  const archiveWithPlans = async (plansAction: PatientArchivePlansAction): Promise<ArchivePatientResult> => {
    const r = await setPatientArchived({ id: patient.id, archived: true, plansAction });
    if (!r.ok) return { ok: false, error: r.error };
    // PF-0d: sin `router.refresh()`; `setPatientArchived` revalida la ficha.
    return { ok: true };
  };

  return (
    <>
      <Card glass className={heroStyles.hero} data-testid="patient-hero">
        <HeroAvatar firstName={patient.firstName} lastName={patient.lastName} />
        <div className={heroStyles.info}>
          <div className={heroStyles.badges}>
            <span
              className="k-mono"
              style={{
                padding: "2px 7px",
                borderRadius: 6,
                background: "var(--navy-900)",
                color: "#fff",
                fontSize: 10,
                fontWeight: 700,
              }}
            >
              HC-{patient.id.slice(-6).toUpperCase()}
            </span>
            <SelfCreatedChip at={patient.selfCreatedAt} />
            {plansEnabled && <HeroPlanChips plans={plans} onOpenPlan={onOpenPlan} />}
          </div>
          <div className={heroStyles.nameRow}>
            <h1 className={`k-display ${heroStyles.name}`}>
              {patient.firstName} {patient.lastName}
            </h1>
            <span className={heroStyles.meta}>
              {heroMetaLine(age, patient.documentId, (patient as { passport?: string | null }).passport)}
              <span className={heroStyles.metaCoverage}>
                {age != null || patient.documentId || (patient as { passport?: string | null }).passport ? " · " : ""}
                {coverageLabel}
              </span>
            </span>
            <HeroFlags flags={heroFlags(patient, "full")} />
          </div>
          <div className={heroStyles.facts}>
            <HeroFact
              label="Tel."
              empty={!patient.phone?.trim()}
              value={
                <PatientPhoneAction
                  patientId={patient.id}
                  patientName={`${patient.firstName} ${patient.lastName}`}
                  phone={patient.phone}
                  paymentLink={{ practitioners, capabilities, viewerPractitionerId }}
                  onPortalInvite={portal.send}
                  portalLinked={!!patient.userId}
                  hero
                />
              }
            />
            <HeroFact label="Email" empty={!patient.email} value={<HeroEmail email={patient.email} />} />
            <HeroExtraFacts sex={patient.sex} otherPhones={patient.otherPhones} otherEmails={patient.otherEmails} />
            <HeroAddressFact patientId={patient.id} patient={patient} />
            <HeroFact secondary label="Cobertura" value={coverageLabel} />
            <HeroFact
              secondary
              label={PRACTITIONER_FACT_LABEL}
              value={
                patient.assignedPractitionerId
                  ? practitioners.find((p) => p.id === patient.assignedPractitionerId)?.name ?? "—"
                  : "Consultorio común"
              }
            />
          </div>
          {/* CF6d (C-QF-NOTE5): debajo de los datos (domicilio, cobertura, profesional); en el celular, fila entera.
              HF-NOTE: solo con nota (o su «Borrada por…»); sin nota, «Agregar nota» va en las acciones. */}
          <OfficeNoteBlock note={note} />
          <HeroNextBooking booking={nextBooking} />
        </div>
        <PatientHeroActions
          patient={patient}
          insurers={insurers}
          practitioners={practitioners}
          canReassign={canReassign}
          livePlanCount={livePlanCount}
          plansEnabled={plansEnabled}
          onAskArchivePlans={() => setAskPlans(true)}
          onEdit={() => setEditing(true)}
          canSeeEmailReason={canSeeEmailReason}
          portal={portal}
          capabilities={capabilities}
          viewerPractitionerId={viewerPractitionerId}
          noteAction={
            <OfficeNoteAddButton note={note} className={heroStyles.action} style={{ fontSize: 12, padding: "8px 14px" }} />
          }
        />
      </Card>
      {/* El Drawer de la nota porta a `body`; hermano del Card glass como los otros modales del hero. */}
      {note.drawer}

      {/* ES4 S24r: pedido de «Mis datos» del portal (se carga solo; sin pedido no renderiza nada). */}
      <PortalRequestBanner patientId={patient.id} />
      {/* PP-STAFF2 (R1): pedidos de vínculo. `full` vincula y descarta. */}
      <PortalLinkRequestsBanner patientId={patient.id} patientEmail={patient.email} canLink canDismiss />

      {askPlans && (
        <ArchivePatientDialog
          open
          onClose={() => setAskPlans(false)}
          patientName={`${patient.firstName} ${patient.lastName}`}
          livePlanCount={livePlanCount}
          onConfirm={archiveWithPlans}
          successToast={HERO_ARCHIVE_COPY.archived}
        />
      )}

      {/* Modals rendered as siblings of the Card, not inside it.
          This avoids backdrop-filter creating a new stacking context
          that traps position:fixed inside the glass card. */}
      {editing && (
        <EditPatientModal
          patient={patient}
          insurers={insurers}
          practitioners={practitioners}
          canReassign={canReassign}
          whatsappActive={whatsappActive}
          whatsappConsentDefault={whatsappConsentDefault}
          onClose={() => setEditing(false)}
        />
      )}
    </>
  );
}

/**
 * P0-S07v · Hero del perfil administrativo (nivel `admin`, PD-13): lo que ve
 * un rol sin `clinical.read` (Secretaria/ASSISTANT, BILLING).
 *
 * Es un componente aparte, no `PatientHero` con flags, porque recibe otro
 * tipo (`PatientAdminCore`, sin notas ni diagnóstico): así el compilador
 * impide que un campo clínico llegue a este render por error.
 *
 * Qué NO tiene, a propósito:
 *  - chip de plan: el título y el estado del plan son HC;
 *  - Compartir y Portal: exigen `full` en el server (archivar ya no: HF-ARC, `canArchivePatient`).
 * "Agregar turno" solo con `canBook` (`agenda.operateAll`): BILLING no crea turnos.
 *
 * T3d-1u (plan §23.5): «Editar datos» con `canEdit` (= `patients.editAdmin`: Secretaria, Admin, Titular sin agenda;
 * Facturación no). Abre el mismo drawer de edición en modo `admin`: datos personales, cobertura y copago propio, sin
 * notas ni diagnóstico (antes la ficha admin era de solo lectura porque `updatePatient` exigía `full`). El mismo
 * `canEdit` decide si el pedido del portal se puede aprobar (`decidePatientPortalRequest`, #26).
 */
export function PatientAdminHero({
  patient,
  canBook,
  canEdit = false,
  insurers = [],
  whatsappActive = false,
  whatsappConsentDefault = false,
  paymentLink = null,
  canEditOfficeNote = false,
}: {
  patient: PatientAdminCore;
  canBook: boolean;
  canEdit?: boolean;
  /** Obras sociales activas del consultorio (sin «Particular»), para el select de cobertura. Solo con `canEdit`. */
  insurers?: InsurerOption[];
  /** WA-U3: la Secretaría registra el consentimiento de WhatsApp desde «Editar datos». */
  whatsappActive?: boolean;
  /** GA WA2 (D-WA2-11): pista de «Editar paciente» con los avisos activados por defecto. */
  whatsappConsentDefault?: boolean;
  /**
   * CF3 (SH-U): candidatos del link de pago del menú del teléfono (los profesionales de sus turnos) y el permiso del
   * miembro. null = sin link de pago. El portal no se ofrece: exige `full`.
   */
  paymentLink?: ContactPaymentLinkInput | null;
  /**
   * CF6d (C-QF-NOTE5): la «Nota del consultorio» la edita todo el que abre el perfil, Facturación incluida (no es
   * `patients.editAdmin`, que es el permiso de los DATOS): `!actor.support && writableError(actor) === null`.
   */
  canEditOfficeNote?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  // HF-NOTE: recuadro (datos) y «Agregar nota» (acciones) comparten el estado. Facturación sin `canEdit` igual edita la
  // nota (C-QF-NOTE3): por eso la fila de acciones también se pinta solo por el botón de la nota.
  const note = useOfficeNote({ patientId: patient.id, officeNoteView: patient.officeNoteView, canEdit: canEditOfficeNote });
  const noteAdd = note.canEdit && note.display.kind === "empty";
  const age = patient.dateOfBirth
    ? Math.floor((Date.now() - +new Date(patient.dateOfBirth)) / (365.25 * 86_400_000))
    : null;
  const cov = patient.coverage;
  const coverageLabel = cov ? `${cov.insurer}${cov.planName ? " " + cov.planName : ""}` : "Particular";
  return (
    <>
      <Card glass className={heroStyles.hero} data-testid="patient-hero">
        <HeroAvatar firstName={patient.firstName} lastName={patient.lastName} />
        <div className={heroStyles.info}>
          <div className={heroStyles.badges}>
            <Tag tone="soft">Datos administrativos</Tag>
            <SelfCreatedChip at={(patient as { selfCreatedAt?: Date | string | null }).selfCreatedAt ?? null} />
          </div>
          <div className={heroStyles.nameRow}>
            <h1 className={`k-display ${heroStyles.name}`}>
              {patient.firstName} {patient.lastName}
            </h1>
            <span className={heroStyles.meta}>
              {heroMetaLine(age, patient.documentId, (patient as { passport?: string | null }).passport)}
              <span className={heroStyles.metaCoverage}>
                {age != null || patient.documentId || (patient as { passport?: string | null }).passport ? " · " : ""}
                {coverageLabel}
              </span>
            </span>
            {/* «Import deshecho» en la ficha `admin`: `archivedReason` todavía no está en `PatientAdminCore` (handoff
                IMP-UI4 → integrador); sin la clave no se pinta y «Falta DNI» sale igual (el DNI sí está). */}
            <HeroFlags
              flags={heroFlags(
                patient as PatientAdminCore & { archivedAt?: Date | string | null; archivedReason?: string | null },
                "admin"
              )}
            />
          </div>
          <div className={heroStyles.facts}>
            <HeroFact
              label="Tel."
              empty={!patient.phone?.trim()}
              value={
                <PatientPhoneAction
                  patientId={patient.id}
                  patientName={`${patient.firstName} ${patient.lastName}`}
                  phone={patient.phone}
                  paymentLink={paymentLink}
                  hero
                />
              }
            />
            <HeroFact label="Email" empty={!patient.email} value={<HeroEmail email={patient.email} />} />
            <HeroExtraFacts sex={patient.sex} otherPhones={patient.otherPhones} otherEmails={patient.otherEmails} />
            {/* PP-STAFF2: la proyección `admin` trae el domicilio cuando se aplique H-STAFF2-1; sin columnas no pinta nada. */}
            <HeroAddressFact patientId={patient.id} patient={patient as PatientAddressColumnsLike} />
            <HeroFact secondary label="Cobertura" value={coverageLabel} />
            <HeroFact secondary label={PRACTITIONER_FACT_LABEL} value={patient.assignedPractitionerName ?? "Consultorio común"} />
          </div>
          {/* CF6d (C-QF-NOTE5): la proyección `admin` trae la vista de la nota (nunca el texto crudo de la columna). */}
          <OfficeNoteBlock note={note} />
          <HeroNextBooking
            booking={patient.nextBookingAt ? { startsAt: new Date(patient.nextBookingAt).toISOString() } : null}
          />
        </div>
        {(canBook || canEdit || noteAdd) && (
          <div className={heroStyles.actions}>
            <div className={heroStyles.actionRow}>
              {/* ZB-7: a un archivado (p. ej. cientos de «Import deshecho» tras un deshacer) no se le ofrece «Agregar turno»:
                  terminaba en el rechazo «Restauralo antes de darle un turno». */}
              {canBook && !(patient as { archivedAt?: Date | string | null }).archivedAt && (
                // PF1-Z-F2: un solo <a> con aspecto de botón (antes <Link><Button/></Link>: <button> dentro de <a>).
                <ButtonLink href={`/agenda?new=1&patient=${patient.id}`} variant="primary" className={heroStyles.action} style={{ fontSize: 12, padding: "8px 14px" }}>
                  <IconPlus size={12} /> <HeroTurnoLabel />
                </ButtonLink>
              )}
              <OfficeNoteAddButton note={note} className={heroStyles.action} style={{ fontSize: 12, padding: "8px 14px" }} />
              {canEdit && (
                <HeroSecondary>
                  <Button
                    variant="ghost"
                    onClick={() => setEditing(true)}
                    className={heroStyles.action}
                    onPointerEnter={preloadEditPatient}
                    onFocus={preloadEditPatient}
                    style={{ fontSize: 12, padding: "8px 14px" }}
                  >
                    Editar datos
                  </Button>
                </HeroSecondary>
              )}
              {canEdit && (
                <HeroSecondary>
                  <PatientArchiveButton
                    patientId={patient.id}
                    patientName={`${patient.firstName} ${patient.lastName}`}
                    archived={!!(patient as { archivedAt?: Date | string | null }).archivedAt}
                    className={heroStyles.action}
                    style={{ fontSize: 12, padding: "8px 14px" }}
                  />
                </HeroSecondary>
              )}
            </div>
          </div>
        )}
      </Card>
      {/* ES4 S24r · PD-13: la Secretaria aprueba contacto y cobertura del pedido del portal; Facturación solo lo ve. */}
      <PortalRequestBanner patientId={patient.id} canDecide={canEdit} />
      {/* PP-STAFF2 (fila 64): la Secretaria ve y descarta (`patients.editAdmin`), pero no vincula (pide acceso full). */}
      <PortalLinkRequestsBanner patientId={patient.id} patientEmail={patient.email} canLink={false} canDismiss={canEdit} />
      {/* Hermano del Card glass, como en el hero completo (el backdrop-filter atrapa los position:fixed). */}
      {note.drawer}
      {editing && canEdit && (
        <EditPatientModal
          mode="admin"
          patient={patient}
          insurers={insurers}
          whatsappActive={whatsappActive}
          whatsappConsentDefault={whatsappConsentDefault}
          onClose={() => setEditing(false)}
        />
      )}
    </>
  );
}

function PatientHeroActions({
  patient,
  practitioners,
  livePlanCount,
  plansEnabled,
  onAskArchivePlans,
  onEdit,
  canSeeEmailReason,
  portal,
  capabilities,
  viewerPractitionerId,
  noteAction,
}: {
  patient: PatientWithRelations;
  insurers: InsurerOption[];
  practitioners: PractitionerOption[];
  canReassign: boolean;
  /** Planes vivos (ACTIVE/PAUSED) del paciente: decide si archivar pregunta L9. */
  livePlanCount: number;
  plansEnabled: boolean;
  /** Abre el diálogo L9 (vive fuera del Card glass, como el de Editar). */
  onAskArchivePlans: () => void;
  onEdit: () => void;
  canSeeEmailReason: boolean;
  portal: PortalInviteState;
  /** BC2 · U-PAT: capabilities del miembro y su profesional, para «Compartir mi historia clínica con…». */
  capabilities: readonly Capability[];
  viewerPractitionerId: string | null;
  /** HF-NOTE: «Agregar nota» (nota del consultorio), al lado de «Agregar turno» y fuera del «⋯» del celular. */
  noteAction?: ReactNode;
}) {
  const confirm = useConfirm();
  const toast = useToast();
  const [archiving, startArchive] = useTransition();
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const isArchived = !!patient.archivedAt;

  // A2a-S08 (decisión del dueño 30-sep): se quitó "Eliminar definitivamente"
  // — borraba en cascada turnos, cobros, planes y archivos sin retorno. Queda
  // Archivar: oculta la ficha del listado y se revierte desde "archivados".
  const toggleArchive = async () => {
    // L9 (PD-10): con planes vivos, archivar pregunta qué hacer con ellos
    // (pausar por default o cancelar los turnos futuros). Sin planes sigue el
    // confirm de siempre, y el server aplica su default (`pause`, no-op).
    if (!isArchived) {
      let ask: boolean;
      try {
        ask = (await loadArchiveDialog()).shouldAskArchivePlans({ plansEnabled, livePlanCount });
      } catch (e) {
        // Sin el chunk (red caída) no se archiva a ciegas: con planes vivos el server pausaría sin preguntar.
        console.error("archive-patient-dialog chunk failed", e);
        setArchiveError("No pudimos abrir el archivado. Probá de nuevo.");
        return;
      }
      if (ask) {
        setArchiveError(null);
        onAskArchivePlans();
        return;
      }
    }
    const ok = await confirm(
      isArchived
        ? {
            title: "Reactivar paciente",
            message: `${patient.firstName} ${patient.lastName} vuelve a aparecer en el listado de pacientes.`,
            confirmLabel: "Reactivar",
          }
        : {
            title: "¿Eliminar este paciente?",
            message: `${patient.firstName} ${patient.lastName} deja de aparecer en el listado. Sus datos, los turnos, la historia clínica y el historial se conservan, y lo podés reactivar cuando quieras. Si usaba el portal, se desvincula su cuenta.`,
            confirmLabel: "Eliminar",
          }
    );
    if (!ok) return;
    setArchiveError(null);
    // CF5-P: try/catch explícito y NO `useSaveAction`: el hero entra estático al first load de `/pacientes/[id]`
    // (178,9 de 180 kB) y el hook arrastra el step-up y la red (~20 módulos). Un throw (red caída) ya no tira «Algo
    // salió mal» sobre el perfil: queda el error al lado del botón. El éxito confirma con un toast (diseño §1d).
    startArchive(async () => {
      try {
        const r = await setPatientArchived({ id: patient.id, archived: !isArchived });
        if (!r.ok) {
          setArchiveError(r.error);
          return;
        }
        toast.success(isArchived ? HERO_ARCHIVE_COPY.restored : HERO_ARCHIVE_COPY.archived);
        // PF-0d: sin `router.refresh()`; `setPatientArchived` revalida la ficha y la respuesta de la action ya trae el
        // árbol nuevo (re-render: (a) props).
      } catch (e) {
        console.error("setPatientArchived failed", e);
        setArchiveError(HERO_ARCHIVE_COPY.thrown);
      }
    });
  };

  const { sending: portalSending, result: portalResult, send: sendToPortal } = portal;

  const archiveButton = (
    <Button
      variant="ghost"
      onClick={toggleArchive}
      className={heroStyles.action}
      onPointerEnter={isArchived ? undefined : preloadArchiveDialog}
      onFocus={isArchived ? undefined : preloadArchiveDialog}
      disabled={archiving}
      title={
        isArchived
          ? "Volver a mostrar el paciente en el listado"
          : "Ocultar del listado sin borrar sus datos ni su historia clínica"
      }
      style={{ fontSize: 12, padding: "8px 14px", color: "var(--warn-fg)" }}
    >
      {archiving ? "Guardando…" : isArchived ? "Reactivar" : "Eliminar paciente"}
    </Button>
  );

  return (
    <div className={heroStyles.actions}>
      <div className={heroStyles.actionRow}>
        {/* ZB-7: archivado (o «Import deshecho»): sin «Agregar turno», que terminaba en «Restauralo antes de darle un turno».
            «Reactivar» pasa a ser la acción visible (afuera del «⋯» del celular). */}
        {isArchived ? (
          archiveButton
        ) : (
          <ButtonLink href={`/agenda?new=1&patient=${patient.id}`} variant="primary" className={heroStyles.action} style={{ fontSize: 12, padding: "8px 14px" }}>
            <IconPlus size={12} /> <HeroTurnoLabel />
          </ButtonLink>
        )}
        {noteAction}
        <HeroSecondary>
        {/* BC2 · U-PAT: «Compartir mi historia clínica con…» (atajo AUTHOR de quien mira; decisión 8). Solo con
            `clinical.read` + profesional propio: lo decide el botón (C-HCR10). */}
        <SharePatientButton
          patientId={patient.id}
          viewerPractitionerId={viewerPractitionerId}
          capabilities={capabilities}
          practitioners={practitioners}
        />
        <Button
          variant="ghost"
          onClick={sendToPortal}
          className={heroStyles.action}
          disabled={portalSending || !patient.email}
          title={patient.email ? "Invitar al paciente al portal" : "Cargá un email primero"}
          style={{ fontSize: 12, padding: "8px 14px" }}
        >
          {portalSending ? "Enviando…" : patient.userId ? "Reenviar portal" : "Enviar al portal"}
        </Button>
        <Button
          variant="ghost"
          onClick={onEdit}
          className={heroStyles.action}
          onPointerEnter={preloadEditPatient}
          onFocus={preloadEditPatient}
          style={{ fontSize: 12, padding: "8px 14px" }}
        >
          Editar
        </Button>
        {isArchived ? null : archiveButton}
        </HeroSecondary>
      </div>
      {archiveError && (
        <div
          className={heroStyles.notice}
          style={{
            padding: 8,
            borderRadius: 8,
            fontSize: 11.5,
            background: "var(--danger-bg)",
            color: "var(--danger-fg)",
            textAlign: "right",
          }}
        >
          {archiveError}
        </div>
      )}
      {portalResult && (
        <div className={heroStyles.notice}>
          <PortalInviteNotice result={portalResult} canSeeReason={canSeeEmailReason} />
        </div>
      )}
      <div className={heroStyles.updated}>
        Última actualización:{" "}
        {patient.updatedAt.toLocaleString("es-AR", {
          dateStyle: "short",
          timeStyle: "short",
          // Fixed AR timezone so the server (UTC) and the client format the
          // same string — otherwise it's a hydration mismatch.
          timeZone: "America/Argentina/Buenos_Aires",
          // FC-E (e2e, 18-oct): con reloj de 12 h el ICU de Node escribe «11:11 p. m.» y el de Chrome «11:11 p. m.»
          // con otro espacio (U+202F): React #425/#422 en CADA carga del perfil (descarta el SSR y re-renderiza todo).
          // 24 h no lleva marca a. m./p. m. y es el formato del resto de la app (DateTime24Picker).
          hourCycle: "h23",
        })}
      </div>
    </div>
  );
}

type PortalInviteState = { sending: boolean; result: PortalInviteResult | null; send: () => void };

/** «Enviar al portal» del hero completo (botón y menú del teléfono comparten este estado). */
function usePortalInvite(patientId: string): PortalInviteState {
  const [sending, start] = useTransition();
  const [result, setResult] = useState<PortalInviteResult | null>(null);
  const send = () => {
    setResult(null);
    // CF5-P: try/catch (mismo motivo que archivar: estático en el first load, sin el hook). El resultado ya se pinta
    // en `PortalInviteNotice`; un throw se pinta igual, como error.
    start(async () => {
      try {
        const r = await sendPatientPortalInvite({ patientId });
        if (r.ok) setResult({ ok: true, ...r.data });
        else setResult({ ok: false, error: r.error });
      } catch (e) {
        console.error("sendPatientPortalInvite failed", e);
        setResult({ ok: false, error: HERO_ARCHIVE_COPY.portalThrown });
      }
    });
  };
  return { sending, result, send };
}

/**
 * CF3 (D-CF3-8, SH-U): el teléfono del paciente como botón (ícono de WhatsApp) que abre el menú de contacto. Lo usan el
 * hero (`full` y `admin`) y «Datos» del perfil admin. Sin teléfono cargado queda «—» (no hay a quién mandarle nada; el
 * link sin destinatario de cada turno sigue en Turnos y en el drawer).
 *
 * El número se ve tal cual (es el mismo dato que antes era texto plano: `full` y `admin` ya lo ven). Lo que el menú
 * ofrece lo decide el server al abrir (`getPatientShareBundle`): el botón no habilita nada por sí mismo.
 */
export function PatientPhoneAction({
  patientId,
  patientName,
  phone,
  paymentLink = null,
  onPortalInvite,
  portalLinked = false,
  hero = false,
}: {
  patientId: string;
  patientName: string;
  phone: string | null | undefined;
  paymentLink?: ContactPaymentLinkInput | null;
  onPortalInvite?: () => void;
  portalLinked?: boolean;
  /**
   * MB2-PAC: el del hero. Bajo 768 el botón pasa a ícono de 44 (el número se esconde; el `aria-label` ya lo dice) y
   * en escritorio queda igual. «Datos» del perfil admin lo sigue usando con el número a la vista.
   */
  hero?: boolean;
}) {
  const [open, setOpen] = useState(false);
  // El panel se monta al primer click y queda montado: el `PaymentLinkDrawer` que abre vive en él.
  const [armed, setArmed] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuId = useId();
  // GA WA2 TEL-U-SHOW (D-TEL-2): se muestra como se dicta («+54 9 11 2345-6789»), sea E.164 o el crudo de antes de WA2;
  // lo que no parsea sale tal cual (lectura tolerante, sin backfill).
  // GA WA2 · ZF3: el texto ya viene formateado del server (`phone-labels.tsx`); el parser no viaja en la carga inicial.
  const shown = usePhoneLabel()(phone);
  if (!shown) return <>—</>;
  return (
    <span className={contactStyles.wrap}>
      <button
        ref={triggerRef}
        type="button"
        className={hero ? `${contactStyles.trigger} ${heroStyles.phoneTrigger}` : contactStyles.trigger}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`Contactar al paciente: ${shown}`}
        data-testid="patient-phone-action"
        onClick={() => {
          setArmed(true);
          setOpen((v) => !v);
        }}
        onPointerEnter={preloadContactActions}
        onFocus={preloadContactActions}
      >
        <WhatsAppIcon size={hero ? 18 : 14} brand />
        <span className={hero ? heroStyles.phoneNumber : undefined}>{shown}</span>
      </button>
      {armed && (
        <ContactActionsPanel
          open={open}
          onClose={(restoreFocus) => {
            setOpen(false);
            if (restoreFocus) triggerRef.current?.focus();
          }}
          menuId={menuId}
          triggerRef={triggerRef}
          patientId={patientId}
          patientName={patientName}
          displayedPhone={shown}
          paymentLink={paymentLink}
          onPortalInvite={onPortalInvite}
          portalLinked={portalLinked}
        />
      )}
    </span>
  );
}

/** Lo que devuelve `sendPatientPortalInvite`, aplanado para el aviso del hero. */
export type PortalInviteResult =
  | {
      ok: true;
      emailSent: boolean;
      portalUrl: string;
      emailStatus?: string;
      emailReason?: string | null;
    }
  | { ok: false; error: string };

/**
 * CF-MAIL (§28 G): el cliente veía «No pudimos mandar el mail…» tanto si fallaba la generación del link de acceso
 * (`issueAccessLink` → `link_<code>`, se arregla reintentando) como si Resend rechazaba el envío (`provider_error:…`,
 * configuración del dominio: reintentar no sirve y hay que pasar el link a mano). Ahora son dos copys distintos y el
 * link del portal va con «Copiar» en los dos.
 *
 * [ZF3] M6 (CF-ZB): «el proveedor rechazó» salía también para fallas que no son del proveedor. Por código
 * (`EmailNotSentReason`, lib/email/transport.ts): `invalid_to` lo arregla el profesional corrigiendo el email;
 * `rate_limited`/`timeout`/`network_error` se arreglan reintentando; el resto (`provider_error`, `internal_error`…)
 * sigue con pasar el link a mano.
 */
export const PORTAL_INVITE_COPY = {
  sent: "✓ Email enviado al paciente.",
  skipped: "Este entorno no manda mails: compartile el link del portal.",
  linkFailed: "No pudimos generar el link de acceso. Probá de nuevo en unos minutos.",
  providerFailed: "El proveedor de mails rechazó el envío. Pasale este link al paciente:",
  invalidTo: "El email del paciente no es válido: corregilo en «Editar paciente».",
  retryLater: "No pudimos mandar el mail ahora. Probá de nuevo en unos minutos o pasale este link:",
} as const;

const RETRYABLE_EMAIL_REASONS = new Set(["rate_limited", "timeout", "network_error"]);

/** Copy del aviso según estado y código (el de Resend llega como `<código>:<name>:<status>`: manda el primero). */
export function portalInviteMessage(emailStatus: string | null | undefined, reason: string): string {
  if (emailStatus === "skipped") return PORTAL_INVITE_COPY.skipped;
  if (reason.startsWith("link_")) return PORTAL_INVITE_COPY.linkFailed;
  const code = reason.split(":")[0];
  if (code === "invalid_to") return PORTAL_INVITE_COPY.invalidTo;
  if (RETRYABLE_EMAIL_REASONS.has(code)) return PORTAL_INVITE_COPY.retryLater;
  return PORTAL_INVITE_COPY.providerFailed;
}

/**
 * El `emailReason` es un código (`EmailNotSentReason` + `:<name>:<status>` de Resend, o `link_<code>`), nunca una
 * dirección. Igual se filtra por forma antes de pintarlo: si algún día un proveedor devuelve texto libre (con el email
 * del paciente adentro), no llega a la pantalla.
 */
const TECH_REASON_RE = /^[a-z0-9_:.-]{1,80}$/i;

export function PortalInviteNotice({ result, canSeeReason }: { result: PortalInviteResult; canSeeReason: boolean }) {
  const [copied, setCopied] = useState(false);
  const box = (bg: string, fg: string) => ({
    maxWidth: 320,
    padding: 8,
    borderRadius: 8,
    fontSize: 11.5,
    background: bg,
    color: fg,
    textAlign: "right" as const,
  });
  if (!result.ok) return <div style={box("var(--danger-bg)", "var(--danger-fg)")}>{result.error}</div>;
  if (result.emailSent) return <div style={box("var(--success-bg)", "var(--navy-900)")}>{PORTAL_INVITE_COPY.sent}</div>;

  const reason = result.emailReason ?? "";
  const message = portalInviteMessage(result.emailStatus, reason);
  const showReason = canSeeReason && result.emailStatus !== "skipped" && TECH_REASON_RE.test(reason);
  const copy = () => {
    navigator.clipboard
      .writeText(result.portalUrl)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => setCopied(false));
  };
  return (
    <div role="status" style={{ ...box("var(--warn-bg)", "var(--navy-900)"), display: "grid", gap: 6 }}>
      <span>{message}</span>
      {result.portalUrl && (
        <span style={{ display: "flex", gap: 6, alignItems: "center", justifyContent: "flex-end", flexWrap: "wrap" }}>
          <code style={{ fontSize: 11, overflowWrap: "anywhere", textAlign: "left" }}>{result.portalUrl}</code>
          {/* [ZF3] B22: tamaño del design system (`.k-btn-sm`) en vez del padding a mano. */}
          <Button variant="ghost" size="sm" onClick={copy}>
            {copied ? "Copiado" : "Copiar"}
          </Button>
        </span>
      )}
      {showReason && (
        <span data-testid="portal-invite-reason" style={{ fontSize: 10.5, color: "var(--navy-500)" }}>
          Código para soporte: <code>{reason}</code>
        </span>
      )}
    </div>
  );
}

/**
 * Rótulo del profesional asignado en el hero. EV1-C2 lo hacía depender de la vertical («Kine» en Kinesiología); CF4
 * (PRO, decisión de Martin del 09-nov): «Profesional» en todas, como `roleLabel`, porque también atienden osteópatas.
 */
const PRACTITIONER_FACT_LABEL = "Profesional";

/**
 * Un dato del hero. MB2-PAC: los estilos pasaron a clases (bajo 768 el rótulo se esconde y el valor es un ícono de
 * 44). `secondary` = no va en el hero del celular (Cobertura sube a la línea del nombre; el profesional está en
 * Resumen / Datos); `empty` = sin dato («—»): en el celular no se pinta un ícono que no lleva a ningún lado.
 */
/**
 * PP-STAFF2 (C-PP3): la ficha la creó el propio paciente desde el turnero (`Patient.selfCreatedAt`). Sirve para que el
 * consultorio revise los datos tipeados por el paciente en el primer turno. `title` + texto accesible: el Tag no tiene
 * tooltip propio y no sumamos una primitiva nueva por un chip.
 */
function SelfCreatedChip({ at }: { at: Date | string | null | undefined }) {
  if (!at) return null;
  const tip = selfCreatedTooltip(at);
  return (
    <span title={tip} data-testid="self-created-chip">
      <Tag tone="soft" variant="outline">
        {SELF_CREATED_CHIP}
      </Tag>
      <span className="k-sr-only">{`. ${tip}`}</span>
    </span>
  );
}

/**
 * BC1 (C-IMP4 / C-IMP6, IMP-UI4): avisos de la ficha al lado del nombre.
 *  - «Falta DNI»: sin DNI (NULL o vacío, el mismo criterio que el filtro `?dni=falta` de la lista). Son ~900 del import de
 *    drapp y las fichas viejas del turnero; sin DNI la ficha puede duplicarse (decisión 4 de Martin).
 *  - «Import deshecho»: archivada por «Deshacer importación» (`archivedReason = 'import_undo'`, C-IMP6). Se distingue de un
 *    archivado a mano: nadie la archivó a propósito y se puede reactivar.
 * Puro (lo usa el test). Van en la fila del nombre y no en `.badges`: en el celular los badges se esconden y estos dos
 * avisos son justamente lo que la recepción tiene que ver al abrir la ficha.
 */
export type HeroFlag = { key: "missingDni" | "importUndone"; label: string; tip: string };

export const HERO_FLAG_COPY = {
  missingDni: "Falta DNI",
  missingDniTip: "La ficha no tiene DNI. Cargalo desde «Editar» así no se duplica con otra ficha.",
  importUndone: "Import deshecho",
  importUndoneTipFull: "Se archivó al deshacer una importación. Con «Reactivar» vuelve a la lista de pacientes.",
  importUndoneTipAdmin: "Se archivó al deshacer una importación. El titular o el profesional a cargo la puede reactivar.",
} as const;

export function heroFlags(
  p: { documentId: string | null; archivedAt?: Date | string | null; archivedReason?: string | null },
  mode: "full" | "admin"
): HeroFlag[] {
  const out: HeroFlag[] = [];
  if (!p.documentId?.trim()) {
    out.push({ key: "missingDni", label: HERO_FLAG_COPY.missingDni, tip: HERO_FLAG_COPY.missingDniTip });
  }
  // El CHECK de M30 exige `archivedAt` con el motivo; se mira igual por si una proyección trae solo el motivo.
  if (p.archivedReason === "import_undo" && p.archivedAt !== null) {
    out.push({
      key: "importUndone",
      label: HERO_FLAG_COPY.importUndone,
      tip: mode === "full" ? HERO_FLAG_COPY.importUndoneTipFull : HERO_FLAG_COPY.importUndoneTipAdmin,
    });
  }
  return out;
}

function HeroFlags({ flags }: { flags: HeroFlag[] }) {
  if (flags.length === 0) return null;
  return (
    <span className={heroStyles.flags}>
      {flags.map((f) => (
        // `title` + texto accesible, como «Creado online»: el chip no tiene tooltip propio.
        // ZB-16: mismos tonos que la lista de pacientes («Falta DNI» sky, «Import deshecho» gris); ámbar queda para avisos.
        <span
          key={f.key}
          title={f.tip}
          data-testid={`hero-flag-${f.key}`}
          className={`k-tag ${f.key === "importUndone" ? "k-tag-soft" : "k-tag-sky"} ${heroStyles.flag}`}
        >
          {f.label}
          <span className="k-sr-only">{`. ${f.tip}`}</span>
        </span>
      ))}
    </span>
  );
}

/** «Prefiero no decir» → null en el hero: no es un dato a mostrar, es la decisión de no darlo (puro; lo usa el test). */
export function heroSexText(sex: string | null | undefined): string | null {
  if (!isPatientSex(sex) || sex === "UNDISCLOSED") return null;
  return PATIENT_SEX_LABELS[sex];
}

/**
 * BC1 M30 (IMP-UI4): sexo y «Otros teléfonos / emails» en los datos del hero, secundarios como el domicilio (en el
 * celular se esconden con el resto de los secundarios). Sin dato no ocupan lugar: la mayoría de las fichas no los tiene.
 */
function HeroExtraFacts({
  sex,
  otherPhones,
  otherEmails,
}: {
  sex: string | null | undefined;
  otherPhones: string[] | undefined;
  otherEmails: string[] | undefined;
}) {
  const sexText = heroSexText(sex);
  const phoneLabel = usePhoneLabel();
  // ZB-18: «Sexo» al final, para no partir el grupo de contacto (Tel · Email · Otros tel. · Otros emails).
  return (
    <>
      {otherPhones && otherPhones.length > 0 && (
        <HeroFact
          secondary
          label="Otros tel."
          value={
            <span className={heroStyles.otherList} data-testid="hero-other-phones">
              {otherPhones.map((ph) => (
                <a key={ph} href={`tel:${ph.replace(/[^\d+]/g, "")}`} className={heroStyles.emailLink}>
                  {phoneLabel(ph)}
                </a>
              ))}
            </span>
          }
        />
      )}
      {otherEmails && otherEmails.length > 0 && (
        <HeroFact
          secondary
          label="Otros emails"
          value={
            <span className={heroStyles.otherList} data-testid="hero-other-emails">
              {otherEmails.map((em) => (
                <a key={em} href={`mailto:${em}`} className={heroStyles.emailLink}>
                  {em}
                </a>
              ))}
            </span>
          }
        />
      )}
      {sexText && <HeroFact secondary label="Sexo" value={sexText} />}
    </>
  );
}

/**
 * PP-STAFF2 (D-PP-13): domicilio de la ficha en los datos del hero (secundario, como la cobertura). Si existe, pide UNA
 * vez de dónde salió (`getPatientAddressOrigin`) y, si fue un pedido del portal aprobado, lo dice abajo. Sin domicilio
 * no se pinta ni se pide nada.
 */
function HeroAddressFact({ patientId, patient }: { patientId: string; patient: PatientAddressColumnsLike }) {
  const text = patientAddressText(patient);
  const [origin, setOrigin] = useState<string | null>(null);
  useEffect(() => {
    setOrigin(null);
    if (!text) return;
    let alive = true;
    getPatientAddressOrigin(patientId)
      .then((o) => {
        if (alive && o?.source === "portal") setOrigin(addressFromPortalText(o.approvedAt));
      })
      // El origen es un dato de contexto: si la lectura falla, el domicilio se ve igual.
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [patientId, text]);
  if (!text) return null;
  return (
    <HeroFact
      secondary
      label="Domicilio"
      value={
        <span data-testid="hero-address">
          {text}
          {origin && (
            <span style={{ display: "block", fontSize: 11, color: "var(--navy-500)", fontWeight: 400 }}>{origin}</span>
          )}
        </span>
      }
    />
  );
}

function HeroFact({
  label,
  value,
  secondary = false,
  empty = false,
}: {
  label: string;
  value: ReactNode;
  secondary?: boolean;
  empty?: boolean;
}) {
  const cls = [secondary && heroStyles.factSecondary, empty && heroStyles.factEmpty].filter(Boolean).join(" ");
  return (
    <div className={cls || undefined}>
      <div className={heroStyles.factLabel}>{label}</div>
      <div className={heroStyles.factValue}>{value}</div>
    </div>
  );
}

/** «34 años · DNI 30.111.222» (puro; lo usa el test). Sin ninguno de los dos, vacío. */
export function heroMetaLine(
  age: number | null,
  documentId: string | null | undefined,
  passport?: string | null
): string {
  const parts: string[] = [];
  if (age != null) parts.push(`${age} años`);
  if (documentId) parts.push(`DNI ${documentId}`);
  // HF-PASS (29-nov): el pasaporte, solo si está cargado (campo opcional de M42e).
  if (passport) parts.push(`Pasaporte ${passport}`);
  return parts.join(" · ");
}

/**
 * Email del hero: en escritorio el texto de siempre (ahora también `mailto:`), en el celular un ícono de 44. Sin email,
 * «—» (y `HeroFact empty` lo saca del hero del celular).
 */
function HeroEmail({ email }: { email: string | null | undefined }) {
  if (!email) return <>—</>;
  return (
    <a href={`mailto:${email}`} className={heroStyles.emailLink} aria-label={`Escribir a ${email}`}>
      <span className={heroStyles.emailIcon} aria-hidden>
        <IconMail size={20} />
      </span>
      <span className={heroStyles.emailText}>{email}</span>
    </a>
  );
}

/** Lo mínimo del próximo turno que pinta el hero (`PatientShareBooking` del loader lo cumple; admin solo trae la hora). */
export type HeroNextBookingData = {
  startsAt: string;
  serviceName?: string | null;
  practitionerName?: string | null;
};

/** «jue., 12 nov., 10:30 · Kinesiología · Laura Pérez» en hora AR (puro; lo usa el test). */
export function heroNextBookingText(b: HeroNextBookingData): { when: string; rest: string } {
  const when = `${formatDateAR(b.startsAt, "weekdayDayMonth")}, ${formatDateAR(b.startsAt, "time")}`;
  const rest = [b.serviceName, b.practitionerName].filter((x): x is string => !!x && x.trim() !== "").join(" · ");
  return { when, rest };
}

/**
 * MB2-PAC (C-MB2-SCR): «Próximo: …» del hero del celular, un solo link de 44 a la agenda de ese día (en escritorio no
 * se pinta: ya está en Resumen / Datos). Sin turno próximo no ocupa lugar.
 */
function HeroNextBooking({ booking }: { booking: HeroNextBookingData | null | undefined }) {
  if (!booking) return null;
  const { when, rest } = heroNextBookingText(booking);
  return (
    <a
      href={`/agenda?date=${toARDateKey(booking.startsAt)}`}
      className={heroStyles.next}
      data-testid="hero-next-booking"
    >
      <span className={heroStyles.nextIcon} aria-hidden>
        <IconCal size={20} />
      </span>
      <span className={heroStyles.nextText}>
        Próximo: <b>{when}</b>
        {rest ? ` · ${rest}` : ""}
      </span>
      <span className={heroStyles.nextChevron} aria-hidden>
        <IconChevR size={18} />
      </span>
    </a>
  );
}

/** «Agregar turno» en escritorio, «Turno» en el celular (el `display: none` también lo saca del nombre accesible). */
function HeroTurnoLabel() {
  return (
    <>
      <span className={heroStyles.turnoLong}>Agregar turno</span>
      <span className={heroStyles.turnoShort}>Turno</span>
    </>
  );
}

/**
 * MB2-PAC: las acciones secundarias del hero. En escritorio `display: contents` (siguen en la fila, como antes) y el
 * «⋯» no existe; bajo 768 quedan detrás de «⋯» (disclosure: `aria-expanded` + `aria-controls`, en el flujo). Cada
 * acción se monta una sola vez: el CSS decide, no el ancho que el server no conoce.
 */
function HeroSecondary({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <button
        type="button"
        className={heroStyles.moreToggle}
        aria-expanded={open}
        aria-controls={id}
        aria-label="Más acciones del paciente"
        onClick={() => setOpen((v) => !v)}
      >
        <span aria-hidden>⋯</span>
      </button>
      <div id={id} className={heroStyles.secondary} data-open={open ? "" : undefined}>
        {children}
      </div>
    </>
  );
}

/**
 * Texto del chip de un plan vivo en el hero (puro, lo usa el render test).
 * "3/10" = realizadas / sesiones vivas (`done`/`totalLive`), NO "Sesión 3 de
 * 10": por eso no se usa el modo contador de `DisciplineChip` (ese es el
 * ordinal de UNA sesión). El aria lo dice entero, con la disciplina, porque el
 * color no puede ser el único canal (AGENTS §5).
 */
export function heroPlanChipText(chip: HeroPlanChip): { progress: string; ariaLabel: string } {
  const disc = chip.discipline ? `Plan de ${disciplineLabel(chip.discipline)}` : "Plan";
  const paused = chip.status === "PAUSED" ? ", pausado" : "";
  return {
    progress: `${chip.done}/${chip.totalLive}`,
    ariaLabel: `${disc}: ${chip.done} de ${chip.totalLive} ${chip.totalLive === 1 ? "sesión realizada" : "sesiones realizadas"}${paused}`,
  };
}

/** Desde cuántos planes vivos el hero muestra un chip resumen en vez de uno por plan (D7). */
export const HERO_PLAN_SUMMARY_FROM = 3;

/** Texto del chip resumen (puro): «3 planes activos», «2 planes activos · 1 pausado», «3 planes pausados». */
export function heroPlanSummaryText(plans: readonly HeroPlanChip[]): { text: string; ariaLabel: string } {
  const paused = plans.filter((p) => p.status === "PAUSED").length;
  const active = plans.length - paused;
  const parts: string[] = [];
  if (active > 0) parts.push(`${active} ${active === 1 ? "plan activo" : "planes activos"}`);
  if (paused > 0) {
    parts.push(
      active > 0
        ? `${paused} ${paused === 1 ? "pausado" : "pausados"}`
        : `${paused} ${paused === 1 ? "plan pausado" : "planes pausados"}`
    );
  }
  const text = parts.join(" · ");
  return { text, ariaLabel: `${plans.length} planes en curso (${text})` };
}

function HeroPlanChips({
  plans,
  onOpenPlan,
}: {
  plans: HeroPlanChip[];
  onOpenPlan?: (programId: string) => void;
}) {
  if (plans.length === 0) return <Tag tone="soft">Sin plan activo</Tag>;
  // D7 (VX0-b): con 3 o más planes vivos, una fila de chips «Plan 0/6 · Plan 0/8 · Plan 0/8 Pausado» arriba del
  // nombre era ruido. Pasa a UN chip resumen que lleva a Planes; el detalle queda en su `title`/aria. Con 1 o 2 se
  // mantienen los chips por disciplina de S22h (Kine y Osteo en paralelo, que «Plan activo +1» no distinguía).
  if (plans.length >= HERO_PLAN_SUMMARY_FROM) {
    const { text, ariaLabel } = heroPlanSummaryText(plans);
    const detail = plans.map((p) => heroPlanChipText(p).ariaLabel).join(" · ");
    const style: React.CSSProperties = {
      // `font` primero: el shorthand pisa `fontSize`/`fontWeight` si va después.
      font: "inherit",
      display: "inline-flex",
      alignItems: "center",
      gap: 6,
      padding: "3px 10px",
      borderRadius: 999,
      background: "#fff",
      border: "1px solid rgba(15,30,51,0.08)",
      fontSize: 11.5,
      fontWeight: 700,
      color: "var(--navy-700)",
    };
    return onOpenPlan ? (
      <button
        type="button"
        data-testid="hero-plan-summary"
        onClick={() => onOpenPlan(plans[0].programId)}
        title={detail}
        aria-label={`${ariaLabel}: ${detail}. Ver los planes`}
        className={heroStyles.chip}
        style={{ ...style, cursor: "pointer" }}
      >
        {text}
      </button>
    ) : (
      <span data-testid="hero-plan-summary" role="group" title={detail} aria-label={`${ariaLabel}: ${detail}`} style={style}>
        {text}
      </span>
    );
  }
  return (
    <ul
      aria-label="Planes en curso"
      style={{ display: "flex", gap: 6, flexWrap: "wrap", listStyle: "none", margin: 0, padding: 0 }}
    >
      {plans.map((p) => {
        const { progress, ariaLabel } = heroPlanChipText(p);
        const paused = p.status === "PAUSED";
        const body = (
          <>
            <DisciplineChip discipline={p.discipline} />
            <span className="k-mono" aria-hidden style={{ fontSize: 11, fontWeight: 700, color: "var(--navy-700)" }}>
              {progress}
            </span>
            {paused && (
              <span aria-hidden style={{ fontSize: 10.5, fontWeight: 600, color: "var(--navy-500)" }}>
                Pausado
              </span>
            )}
          </>
        );
        const boxStyle: React.CSSProperties = {
          display: "inline-flex",
          alignItems: "center",
          gap: 5,
          padding: "2px 8px 2px 3px",
          borderRadius: 999,
          background: paused ? "rgba(15,30,51,0.04)" : "#fff",
          border: "1px solid rgba(15,30,51,0.08)",
          opacity: paused ? 0.85 : 1,
          font: "inherit",
        };
        return (
          <li key={p.programId} data-testid="hero-plan-chip" data-status={p.status}>
            {onOpenPlan ? (
              <button
                type="button"
                onClick={() => onOpenPlan(p.programId)}
                aria-label={`${ariaLabel}. Ver el plan`}
                className={heroStyles.chip}
                style={{ ...boxStyle, cursor: "pointer" }}
              >
                {body}
              </button>
            ) : (
              <span role="group" aria-label={ariaLabel} style={boxStyle}>
                {body}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
