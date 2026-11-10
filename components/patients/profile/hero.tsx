"use client";

import { useEffect, useId, useRef, useState, useTransition, type ReactNode } from "react";
import { useToast } from "@/components/ui/toast";
import dynamic from "next/dynamic";
import { Card } from "@/components/ui/card";
import { Avatar } from "@/components/ui/avatar";
import { Button, ButtonLink } from "@/components/ui/button";
import { Tag } from "@/components/ui/tag";
import { IconPlus } from "@/components/ui/icons";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { sendPatientPortalInvite, setPatientArchived } from "@/lib/patients";
import type { PatientAdminCore } from "@/lib/patients-types";
import { SharePatientButton } from "@/components/patients/share-patient-button";
import type { ArchivePatientResult } from "@/components/patients/archive-patient-dialog";
import { DisciplineChip } from "@/components/planes/discipline-chip";
import type { HeroPlanChip, PatientHeroProps } from "@/components/planes/plan-editor-types";
import { disciplineLabel } from "@/lib/plan-display";
import type { PatientArchivePlansAction } from "@/lib/plans-lifecycle-state";
import { WhatsAppIcon } from "@/components/ui/brand-icons";
import type { Capability } from "@/lib/capabilities";
import type { ContactPaymentLinkInput } from "@/components/patients/contact-actions-logic";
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
const ArchivePatientDialog = dynamic(() => loadArchiveDialog().then((m) => m.ArchivePatientDialog), {
  ssr: false,
  loading: () => null,
});

/**
 * Avatar del hero (D5 de VX0-b): iniciales sobre color, como en la lista, hasta que haya foto. Antes era el
 * `PhotoSlot` rayado con el rótulo «paciente» en monoespaciada (un placeholder de maqueta en producción).
 */
function HeroAvatar({ firstName, lastName }: { firstName: string; lastName: string }) {
  return (
    <Avatar
      // Primer nombre + apellido: «María José Pérez» → «MP», no «MJ».
      name={`${firstName.trim().split(/\s+/)[0] ?? ""} ${lastName.trim()}`}
      size={72}
      tone="sky"
      style={{ borderRadius: 20 }}
    />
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
  canSeeEmailReason = false,
  capabilities = [],
  viewerPractitionerId = null,
}: PatientHeroProps & {
  /**
   * PF1.1 (D6): contador que sube cuando otra superficie de la ficha pide «Editar paciente» (el «Cargar diagnóstico»
   * de Resumen). Cada cambio > 0 abre el drawer; el estado del drawer sigue viviendo acá.
   */
  editRequest?: number;
  /** WA-U3: el consultorio manda avisos por WhatsApp; «Editar paciente» muestra el consentimiento. */
  whatsappActive?: boolean;
  /**
   * CF-MAIL (§28 G): quien administra (OWNER/ADMIN o `tenant.admin`) ve el código técnico de por qué no salió el mail
   * de «Enviar al portal» (`link_*`, `provider_error:…`), que es lo que se busca en Resend. El resto ve solo el copy.
   */
  canSeeEmailReason?: boolean;
  /** CF3 (SH-U): capabilities del MIEMBRO, para a quién se le puede hacer un link de pago desde el teléfono. */
  capabilities?: readonly Capability[];
  /** CF3 (SH-U): `actor.practitionerId` (`billing.collectOwn` cobra solo lo suyo). */
  viewerPractitionerId?: string | null;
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

  // L9: el diálogo junta la elección; la action va acá (single, no bulk).
  const archiveWithPlans = async (plansAction: PatientArchivePlansAction): Promise<ArchivePatientResult> => {
    const r = await setPatientArchived({ id: patient.id, archived: true, plansAction });
    if (!r.ok) return { ok: false, error: r.error };
    // PF-0d: sin `router.refresh()`; `setPatientArchived` revalida la ficha.
    return { ok: true };
  };

  return (
    <>
      <Card glass style={{ padding: 18, display: "flex", alignItems: "center", gap: 18, flexWrap: "wrap" }}>
        <HeroAvatar firstName={patient.firstName} lastName={patient.lastName} />
        <div style={{ flex: 1, minWidth: 220 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6, flexWrap: "wrap" }}>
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
            {plansEnabled && <HeroPlanChips plans={plans} onOpenPlan={onOpenPlan} />}
          </div>
          <div style={{ display: "flex", alignItems: "baseline", gap: 14, flexWrap: "wrap" }}>
            <h1 className="k-display" style={{ fontSize: 28, margin: 0, letterSpacing: "-0.02em" }}>
              {patient.firstName} {patient.lastName}
            </h1>
            <span style={{ fontSize: 13, color: "var(--navy-500)" }}>
              {age != null ? `${age} años` : ""}
              {patient.documentId ? ` · DNI ${patient.documentId}` : ""}
            </span>
          </div>
          <div style={{ display: "flex", gap: 24, marginTop: 12, fontSize: 12, color: "var(--navy-500)", flexWrap: "wrap" }}>
            <HeroFact
              label="Tel."
              value={
                <PatientPhoneAction
                  patientId={patient.id}
                  patientName={`${patient.firstName} ${patient.lastName}`}
                  phone={patient.phone}
                  paymentLink={{ practitioners, capabilities, viewerPractitionerId }}
                  onPortalInvite={portal.send}
                  portalLinked={!!patient.userId}
                />
              }
            />
            <HeroFact label="Email" value={patient.email ?? "—"} />
            <HeroFact label="Cobertura" value={coverageLabel} />
            <HeroFact
              label={PRACTITIONER_FACT_LABEL}
              value={
                patient.assignedPractitionerId
                  ? practitioners.find((p) => p.id === patient.assignedPractitionerId)?.name ?? "—"
                  : "Consultorio común"
              }
            />
          </div>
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
        />
      </Card>

      {/* ES4 S24r: pedido de «Mis datos» del portal (se carga solo; sin pedido no renderiza nada). */}
      <PortalRequestBanner patientId={patient.id} />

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
 *  - Compartir, Archivar y Portal: exigen `full` en el server.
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
  paymentLink = null,
}: {
  patient: PatientAdminCore;
  canBook: boolean;
  canEdit?: boolean;
  /** Obras sociales activas del consultorio (sin «Particular»), para el select de cobertura. Solo con `canEdit`. */
  insurers?: InsurerOption[];
  /** WA-U3: la Secretaría registra el consentimiento de WhatsApp desde «Editar datos». */
  whatsappActive?: boolean;
  /**
   * CF3 (SH-U): candidatos del link de pago del menú del teléfono (los profesionales de sus turnos) y el permiso del
   * miembro. null = sin link de pago. El portal no se ofrece: exige `full`.
   */
  paymentLink?: ContactPaymentLinkInput | null;
}) {
  const [editing, setEditing] = useState(false);
  const age = patient.dateOfBirth
    ? Math.floor((Date.now() - +new Date(patient.dateOfBirth)) / (365.25 * 86_400_000))
    : null;
  const cov = patient.coverage;
  const coverageLabel = cov ? `${cov.insurer}${cov.planName ? " " + cov.planName : ""}` : "Particular";
  return (
    <>
      <Card glass style={{ padding: 18, display: "flex", alignItems: "center", gap: 18, flexWrap: "wrap" }}>
        <HeroAvatar firstName={patient.firstName} lastName={patient.lastName} />
        <div style={{ flex: 1, minWidth: 220 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6, flexWrap: "wrap" }}>
            <Tag tone="soft">Datos administrativos</Tag>
          </div>
          <div style={{ display: "flex", alignItems: "baseline", gap: 14, flexWrap: "wrap" }}>
            <h1 className="k-display" style={{ fontSize: 28, margin: 0, letterSpacing: "-0.02em" }}>
              {patient.firstName} {patient.lastName}
            </h1>
            <span style={{ fontSize: 13, color: "var(--navy-500)" }}>
              {age != null ? `${age} años` : ""}
              {patient.documentId ? `${age != null ? " · " : ""}DNI ${patient.documentId}` : ""}
            </span>
          </div>
          <div style={{ display: "flex", gap: 24, marginTop: 12, fontSize: 12, color: "var(--navy-500)", flexWrap: "wrap" }}>
            <HeroFact
              label="Tel."
              value={
                <PatientPhoneAction
                  patientId={patient.id}
                  patientName={`${patient.firstName} ${patient.lastName}`}
                  phone={patient.phone}
                  paymentLink={paymentLink}
                />
              }
            />
            <HeroFact label="Email" value={patient.email ?? "—"} />
            <HeroFact label="Cobertura" value={coverageLabel} />
            <HeroFact label={PRACTITIONER_FACT_LABEL} value={patient.assignedPractitionerName ?? "Consultorio común"} />
          </div>
        </div>
        {(canBook || canEdit) && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
            {canBook && (
              // PF1-Z-F2: un solo <a> con aspecto de botón (antes <Link><Button/></Link>: <button> dentro de <a>).
              <ButtonLink href={`/agenda?new=1&patient=${patient.id}`} variant="primary" className={heroStyles.action} style={{ fontSize: 12, padding: "8px 14px" }}>
                <IconPlus size={12} /> Agregar turno
              </ButtonLink>
            )}
            {canEdit && (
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
            )}
          </div>
        )}
      </Card>
      {/* ES4 S24r · PD-13: la Secretaria aprueba contacto y cobertura del pedido del portal; Facturación solo lo ve. */}
      <PortalRequestBanner patientId={patient.id} canDecide={canEdit} />
      {/* Hermano del Card glass, como en el hero completo (el backdrop-filter atrapa los position:fixed). */}
      {editing && canEdit && (
        <EditPatientModal
          mode="admin"
          patient={patient}
          insurers={insurers}
          whatsappActive={whatsappActive}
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
            title: "Archivar paciente",
            message: `${patient.firstName} ${patient.lastName} deja de aparecer en el listado. Sus datos, los turnos, la historia clínica y el historial se conservan, y lo podés reactivar cuando quieras. Si usaba el portal, se desvincula su cuenta.`,
            confirmLabel: "Archivar",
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

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, alignItems: "flex-end" }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
        <ButtonLink href={`/agenda?new=1&patient=${patient.id}`} variant="primary" className={heroStyles.action} style={{ fontSize: 12, padding: "8px 14px" }}>
          <IconPlus size={12} /> Agregar turno
        </ButtonLink>
        <SharePatientButton
          patientId={patient.id}
          ownerPractitionerId={patient.assignedPractitionerId}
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
          {archiving ? "Guardando…" : isArchived ? "Reactivar" : "Archivar"}
        </Button>
      </div>
      {archiveError && (
        <div
          style={{
            maxWidth: 320,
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
      {portalResult && <PortalInviteNotice result={portalResult} canSeeReason={canSeeEmailReason} />}
      <div style={{ fontSize: 11, color: "var(--navy-500)" }}>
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
}: {
  patientId: string;
  patientName: string;
  phone: string | null | undefined;
  paymentLink?: ContactPaymentLinkInput | null;
  onPortalInvite?: () => void;
  portalLinked?: boolean;
}) {
  const [open, setOpen] = useState(false);
  // El panel se monta al primer click y queda montado: el `PaymentLinkDrawer` que abre vive en él.
  const [armed, setArmed] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuId = useId();
  const shown = (phone ?? "").trim();
  if (!shown) return <>—</>;
  return (
    <span className={contactStyles.wrap}>
      <button
        ref={triggerRef}
        type="button"
        className={contactStyles.trigger}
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
        <WhatsAppIcon size={14} brand />
        <span>{shown}</span>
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

function HeroFact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <div
        style={{
          fontSize: 9.5,
          color: "var(--navy-300)",
          textTransform: "uppercase",
          letterSpacing: "0.06em",
          fontWeight: 600,
        }}
      >
        {label}
      </div>
      <div style={{ fontSize: 12.5, color: "var(--navy-900)", fontWeight: 500, marginTop: 1 }}>
        {value}
      </div>
    </div>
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
