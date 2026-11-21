"use client";

import { displayUserName } from "@/lib/display-name";
import { useEffect, useId, useRef, useState } from "react";
import type { Role, TenantVertical } from "@prisma/client";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Tag } from "@/components/ui/tag";
import { Modal } from "@/components/ui/modal";
import { FormField } from "@/components/ui/form-field";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { IconCheck, IconPlus } from "@/components/ui/icons";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { StepUpProvider } from "@/components/account/step-up-modal";
import { useSaveAction, type Saveable } from "@/hooks/use-save-action";
import type { InvitationRow, InvitationSendResult, TeamMemberRow } from "@/lib/invitations-types";
import { CO_OWNER_LABEL, roleLabelWithCoOwner, type TeamMemberView } from "@/lib/co-owner-types";
import type { TenantPlanUsageView } from "@/lib/tenant-plan-usage-logic";
import { inviteEmailStatusCopy, passwordResetEmailStatusCopy } from "@/lib/invitations-constants";
import {
  createInvitation,
  resendInvitation,
  revokeInvitation,
  regenerateInvitationUrl,
  changeMemberRole,
  archiveMember,
  suspendMember,
  reactivateMember,
  sendMemberPasswordReset,
  setMemberClinical,
  setMemberCoOwner,
  setMemberGrants,
  transferOwnership,
} from "@/lib/invitations";
import { restoreArchived } from "@/lib/archive";
import { ARCHIVE_COPY } from "@/lib/archive-copy";
import type { ArchiveDone } from "@/lib/archive-types";
import { archivedToast, undoRefOf } from "./catalog-save-copy";
import { ROLE_ORDER, INVITABLE_ROLES, roleLabel, roleDescription, isClinicalMember } from "@/lib/roles";
import { isCoOwner } from "@/lib/roles-core";
import { canAddSeat, seatKindOf } from "@/lib/plan-catalog";
import { useTenantModules } from "@/components/layout/tenant-modules-context";
import { PathHintLink } from "@/components/ui/path-hint-link";
import { PATH_HINTS } from "@/lib/path-hints";
import { ErrorBox, Switch } from "../controls";
import {
  CO_OWNER_GRANTS_NOTE,
  CO_OWNER_HINT,
  CO_OWNER_ROLE_CHANGE_SUFFIX,
  CO_OWNER_VIEWER_NOTE,
  NO_LICENSE_COPY,
  coOwnerConfirm,
  memberLicenseText,
  teamRowAccess,
  type TeamViewer,
} from "./users-co-owner-logic";
import { TEAM_BUSY_TEXT, TEAM_TOAST, activeTeamAction, emailToast, suspendNotice, type TeamActionKey } from "./users-actions-logic";
import styles from "../configuracion.module.css";

/**
 * BC2 (C-HCR7) «Transferir historia clínica» estuvo acá (un `dynamic` sin SSR). GA SET-2GE (§2.4 `hc.custodia`): su
 * hogar es «Acceso a la historia clínica» (`general-panel.tsx`, vista `acceso-hc`), que la importa estática desde su
 * chunk. Se fue el montaje y su `dynamic`: dos lugares para transferir la misma historia clínica era el problema que SET
 * vino a sacar.
 */

/**
 * GA SET-2GE (D-SET-8, §2.4 `turnero.profesional`): en Usuarios, el turnero de cada uno es un ESTADO con enlace, no un
 * interruptor. Su hogar es la ficha del profesional (Profesionales › Turnero); acá estaba el mismo interruptor por
 * segunda vez y no se sabía cuál mandaba. Con el turnero del consultorio apagado, nadie aparece aunque tenga el suyo
 * prendido: se dice así, con el motivo (antes el interruptor se veía apagado y gris, sin explicar).
 */
export function memberTurneroStatus(publicBookingEnabled: boolean, tenantOpen: boolean): string {
  if (!tenantOpen) return "En el turnero: No aparece. Los turnos online del consultorio están apagados.";
  return publicBookingEnabled ? "En el turnero: Aparece." : "En el turnero: No aparece.";
}

// [PF1.1-config · C-PF4] Sin `router.refresh()` después de las actions de este archivo: todas revalidan `/configuracion`
// y la respuesta de la action ya trae el árbol nuevo (un refresh era un segundo render entero, PF-0d).

/** Roles del selector de un miembro. OWNER no: la titularidad se transfiere aparte (con confirmación y step-up). */
const ASSIGNABLE_ROLES: readonly Role[] = ROLE_ORDER.filter((r) => r !== "OWNER");

/**
 * Rótulo de un miembro (PL-3b): «Titular» / «Titular (sin agenda)» según atienda; el resto por su rol
 * («Administrador/a», «Profesional», «Secretario/a», «Facturación»). CF3b: «Co-titular» para el
 * profesional que lo tiene (lo dicen las confirmaciones: «De Co-titular a Administrador/a…»). Exportada para el test.
 */
export function memberRoleLabel(
  m: Pick<TeamMemberRow, "role" | "clinical"> & Pick<TeamMemberView, "grantCoOwner">,
  vertical: TenantVertical
): string {
  return roleLabelWithCoOwner(m.role, vertical, { clinical: isClinicalMember(m), coOwner: isCoOwner(m) });
}

/**
 * «¿Atiende?» al invitar (§20.17): lo define el rol. Profesional sí; Administrador/a, Secretaria y Facturación no.
 * Exportada para el test.
 */
export function inviteAttendsCopy(role: Role): string {
  if (role === "PRACTITIONER") return "Atiende pacientes: tiene agenda propia y ocupa un lugar del plan.";
  const base = "No atiende pacientes: no tiene agenda ni ve historias clínicas.";
  // T3 (C-AS1): el ADMIN entra con «Configuración» y, si quien invita maneja el plan (Titular o «Planes y pagos»),
  // también con «Planes y pagos» (lib/invite-activation-internal.ts).
  return role === "ADMIN"
    ? `${base} Entra con permiso para cambiar la Configuración y, si vos los manejás, el plan y los pagos.`
    : base;
}

/**
 * T3 (C-AS1, corte de staff): la Secretaria y Facturación nunca reciben lo delicado ni «Planes y pagos»
 * (`capabilitiesForMember` los corta y `setMemberGrantsInTx` rechaza «Planes y pagos»). Un Set y no comparaciones de
 * rol (guard `tests/unit/pl-ownership-guard.test.ts`).
 */
const STAFF_ROLES: ReadonlySet<Role> = new Set<Role>(["ASSISTANT", "BILLING"]);

/** Qué cubre «Configuración» delegada a la Secretaria o Facturación (T3d-1g). Exportada para el test. */
export const STAFF_SETTINGS_HINT =
  "Servicios, obras sociales, horarios, sedes y salas. El turnero, los cobros online, quién ve los datos de los pacientes, los datos del consultorio y el equipo los maneja el titular o el administrador.";

// PL-Z M3: el copy anterior hablaba de «lugar de profesional / no clínico del plan», una distinción que el plan no
// muestra en ningún lado (el cupo es uno: «Lugares»). Se dice solo lo que cambia para la persona.
const ATTENDS_ON_COPY = "Tenés agenda propia, ves historias clínicas y podés aparecer en el turnero online.";
/**
 * ZA-2 (BC2, C-HCR7): al volver a atender, la custodia de su historia clínica se corta en el server (`CUSTODY_ENDED`).
 * Se avisa en el confirm de «Reactivar», sin nombrar al custodio (el panel no lo tiene y no hace falta otra lectura
 * antes del confirm): es cierto haya o no custodia.
 */
export const REACTIVATE_CUSTODY_NOTE = "Si su historia clínica quedó a cargo de otro profesional, vuelve a ser solo suya.";
/**
 * ZA-2 (ZG): el mismo aviso para «Atiendo pacientes» = sí, que es el switch del propio Titular (de ahí el voseo en
 * segunda persona). El server corta la custodia también por ese camino (`setMemberClinicalInTx`).
 */
export const ATTENDS_CUSTODY_NOTE = "Si tu historia clínica quedó a cargo de otro profesional, vuelve a ser solo tuya.";
const ATTENDS_OFF_COPY = "No tenés agenda ni aparecés en el turnero, y no ves historias clínicas (como la Secretaria).";

/*
 * IAM-D3 → PL-3b: el equipo lo gestiona quien tiene «Configuración» (`tenant.admin`): el Titular, o quien la tenga
 * delegada, con los límites del Administrador/a (no toca al Titular ni lo transfiere). SOLO el Titular ve y cambia
 * los permisos delegados, su propio «Atiendo pacientes» y transfiere la titularidad; esas tres piden step-up
 * (`StepUpProvider`, PL-D11). El server lo rechaza igual (`lib/invitations.ts`): esto solo evita ofrecerlo.
 *
 * CF3b (CT-U, M23): «Co-titular». Solo el Titular principal lo da o lo saca (switch en cada profesional activo, con la
 * matrícula a la vista). El co-titular ve esto como el Titular salvo el switch, «Planes y pagos» y cualquier acción
 * sobre el Titular principal u otro co-titular (filas bloqueadas con el motivo). Quién es co-titular sale de su propia
 * fila del equipo (`isYou` + `grantCoOwner`): sin prop nueva desde la página. Reglas en `users-co-owner-logic.ts`.
 */
export function UsersPanel({
  team,
  pending: pendingInvites,
  viewerRole = "OWNER",
  seats,
}: {
  team: TeamMemberView[];
  pending: InvitationRow[];
  viewerRole?: Role;
  /** Cupos del plan (`planUsage.seats` de Configuración, `seatsSummary`). Sin él no se muestra el indicador. */
  seats?: TenantPlanUsageView["seats"];
}) {
  const [inviting, setInviting] = useState(false);
  const [inviteResult, setInviteResult] = useState<InvitationSendResult | null>(null);
  const viewerIsOwner = viewerRole === "OWNER";
  // CF3b: el co-titular se reconoce por su propia fila (la del Actor), sin prop nueva desde la página.
  const viewer: TeamViewer = { principal: viewerIsOwner, coOwner: !viewerIsOwner && team.some((m) => m.isYou && isCoOwner(m)) };
  // BC4 W3 (ARC-U-CONF, C-ARC11, D-ARC-22): «Quitar del equipo» ahora ARCHIVA la membresía. El [Deshacer] del toast corre
  // acá: la fila archivada sale del listado con la revalidación (`TeamRow` se desmonta). Restaurar re-chequea el cupo y la
  // cuenta en Plataforma (copy del server en el toast si no se puede) y vuelve sin «Co-titular» ni delegaciones.
  const undo = useSaveAction();
  const undoArchive = (done: ArchiveDone) =>
    void undo.run(() => restoreArchived(undoRefOf(done)), { key: "undo", success: ARCHIVE_COPY.restored });

  return (
    <StepUpProvider>
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <Card style={{ padding: 0, overflow: "hidden" }}>
        <header
          style={{
            padding: "16px 20px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
            borderBottom: "1px solid rgba(15,30,51,0.06)",
          }}
        >
          <div style={{ minWidth: 0, flex: "1 1 240px" }}>
            <EyebrowLabel>Equipo</EyebrowLabel>
            <div style={{ fontSize: 13, color: "var(--navy-500)", marginTop: 4 }}>
              Profesionales y administrativos con acceso al consultorio.
            </div>
            {viewer.coOwner && (
              <div data-co-owner-note style={{ fontSize: 12, color: "var(--navy-700)", marginTop: 6, lineHeight: 1.45 }}>
                {CO_OWNER_VIEWER_NOTE}
              </div>
            )}
            {seats && (
              <div data-testid="team-seats" style={{ marginTop: 6, display: "grid", gap: 2 }}>
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--navy-900)" }}>Lugares: {seats.value}</span>
                  {seats.full && <Tag tone="soft">Cupo lleno</Tag>}
                </div>
                {seats.detail && (
                  <div style={{ fontSize: 11.5, color: seats.full ? "var(--warn-fg)" : "var(--navy-500)", lineHeight: 1.4 }}>
                    {seats.detail}
                  </div>
                )}
              </div>
            )}
          </div>
          <Button variant="primary" onClick={() => setInviting(true)}>
            <IconPlus size={14} /> Invitar usuario
          </Button>
        </header>
        <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {team.map((m) => (
            <TeamRow
              key={m.membershipId}
              member={m}
              viewerIsOwner={viewerIsOwner}
              viewer={viewer}
              currentOwner={team.find((x) => x.role === "OWNER") ?? null}
              onUndoArchive={undoArchive}
            />
          ))}
        </ul>
      </Card>

      {pendingInvites.length > 0 && (
        <Card style={{ padding: 0, overflow: "hidden" }}>
          <header style={{ padding: "16px 20px", borderBottom: "1px solid rgba(15,30,51,0.06)" }}>
            <EyebrowLabel>Invitaciones pendientes</EyebrowLabel>
            <div style={{ fontSize: 12, color: "var(--navy-500)", marginTop: 4 }}>
              {/* IAM-4c: antes decía «Compartí el link», pero la lista nunca muestra el link (se guarda hasheado). */}
              Le mandamos un mail con el link. Si no le llegó, usá «Reenviar». Al aceptarlo, se suma al equipo.
            </div>
          </header>
          <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
            {pendingInvites.map((i) => (
              <PendingInviteRow key={i.id} invite={i} />
            ))}
          </ul>
        </Card>
      )}

      {inviting && (
        <InviteModal
          seats={seats}
          onClose={() => setInviting(false)}
          onSuccess={(result) => {
            setInviting(false);
            setInviteResult(result);
          }}
        />
      )}
      {inviteResult && (
        <ShareInviteModal result={inviteResult} onClose={() => setInviteResult(null)} />
      )}
    </div>
    </StepUpProvider>
  );
}

/**
 * Vertical del consultorio para la etiqueta del profesional (IAM-0c; desde CF4
 * es «Profesional» en todas, pero `roleLabel` la sigue recibiendo). Desde EV1 el contexto trae la vertical real
 * (antes se deducía de `has("sesiones")`). Fuera del provider (render tests)
 * el default es Kine, igual que el resto del contexto.
 */
function useTenantVertical(): TenantVertical {
  return useTenantModules().vertical;
}

type RowNotice = { tone: "ok" | "warn" | "error"; text: string };

const NOTICE_COLOR: Record<RowNotice["tone"], string> = { ok: "var(--navy-500)", warn: "var(--warn-fg)", error: "var(--danger-fg)" };

/**
 * Fila de un miembro (IAM-4c → PL-3b). El rol se cambia con el <select> (salvo el del Titular, que se transfiere);
 * el resto de las acciones van en el menú «⋯»: «Transferir titularidad» (solo el Titular), «Suspender acceso» /
 * «Reactivar», «Mandar link para nueva contraseña» y «Archivar» (BC4: antes «Quitar del equipo»). Debajo, según corresponda: «Atiendo
 * pacientes» (fila propia del Titular), los permisos delegados (solo los ve el Titular) y, de quien atiende, «En el
 * turnero: Aparece / No aparece» con enlace a su ficha (GA SET-2GE: antes era el interruptor). Todo confirma con `useConfirm` y el resultado (o el rechazo del server) queda escrito
 * debajo de la fila.
 */
function TeamRow({
  member,
  viewerIsOwner = false,
  viewer = { principal: viewerIsOwner, coOwner: false },
  currentOwner = null,
  onUndoArchive,
}: {
  member: TeamMemberView;
  viewerIsOwner?: boolean;
  /** CF3b: quién mira (Titular principal / co-titular). Default: lo que dice `viewerIsOwner`. */
  viewer?: TeamViewer;
  currentOwner?: TeamMemberRow | null;
  /** BC4: [Deshacer] del toast de archivar (lo corre el panel: esta fila se va del listado). */
  onUndoArchive?: (done: ArchiveDone) => void;
}) {
  const isOwnerRow = member.role === "OWNER";
  const tenantModules = useTenantModules();
  const vertical = tenantModules.vertical;
  // GA SET-2GE: el turnero del consultorio (módulo `turneroPublico`), para decir por qué alguien no aparece.
  const turneroOpen = tenantModules.has("turneroPublico");
  const label = (r: Role) => roleLabel(r, vertical);
  // CF5-U: un `useSaveAction` por fila con una `key` por acción (`users-actions-logic.ts`); antes era un solo
  // `useTransition` que deshabilitaba la fila sin decir nada y, al salir bien, tampoco. `stepUp` en todas: rol,
  // «Atiendo pacientes», permisos, co-titular y transferir lo piden (PL-D11, PL-Z H4); en el resto no cuesta nada y,
  // si el server lo empieza a pedir, abre el modal en vez de mostrar el error crudo. Error → debajo de la fila
  // (`errorTo: "inline"`, como antes); éxito → toast.
  const save = useSaveAction({ stepUp: true, errorTo: "inline" });
  const pending = save.busy;
  const busyAction = activeTeamAction(save.isBusy);
  // El modal de transferir dice «Transfiriendo…» en su botón: la fila no lo repite.
  const [notice, setNotice] = useState<RowNotice | null>(null);
  const rowLine = busyAction && busyAction !== "transfer" ? TEAM_BUSY_TEXT[busyAction] : (save.error ?? notice?.text ?? null);
  const [transferring, setTransferring] = useState(false);
  const suspended = !!member.disabledAt;
  const attends = isClinicalMember(member);
  const staff = STAFF_ROLES.has(member.role);
  // CF3b: qué ofrece la fila según quién mira. `lockedReason`: la fila del Titular principal (para todo el que no lo
  // es, como antes con `ownerLocked`) y la de otro co-titular (para quien no es el principal), sin selector ni menú.
  const access = teamRowAccess(member, { isOwnerRow, staff, viewer });
  const locked = access.lockedReason !== null;
  const coOwner = isCoOwner(member);
  const lockId = useId();
  const coOwnerHintId = useId();
  // DIR-0: nunca el email como nombre (el email ya va en su propia línea de la fila).
  const who = displayUserName(member.fullName);
  const tz = { timeZone: "America/Argentina/Buenos_Aires" } as const;

  const confirm = useConfirm();

  /**
   * Corre la action con su `key` y su toast (con step-up si la pide); error → debajo de la fila (`save.error`). Sin
   * `router.refresh()`: todas revalidan `/configuracion` y la respuesta de la action ya trae el árbol nuevo (PF-0d,
   * ratchet de refresh): el valor nuevo llega por props (§1d (a)).
   */
  const run = <T,>(key: TeamActionKey, fn: () => Promise<Saveable<T>>, success: string | ((data: T) => string | null)) => {
    setNotice(null);
    return save.run(fn, { key, success });
  };

  const changeRole = async (role: Role) => {
    if (member.isYou || role === member.role) return;
    // IAM-4c: el rol decide si atiende. Se avisa qué pasa con su agenda antes de confirmar.
    const agenda =
      role === "PRACTITIONER"
        ? member.hasAgenda
          ? ""
          : " Se le crea su agenda con el horario del consultorio."
        : member.hasAgenda
          ? " Deja de atender: sale de la agenda y del turnero. Si tiene turnos futuros o pacientes asignados, primero reasignalos."
          : "";
    // CF3b (M23): co-titular es solo de un Profesional; el server lo apaga en la misma escritura del rol (CT-K2).
    const coOwnerLoss = coOwner ? CO_OWNER_ROLE_CHANGE_SUFFIX : "";
    // ZA-2 (BC2): pasar a un rol que atiende corta en el server la custodia de su HC (`changeMemberRoleInTx`).
    const custody = role === "PRACTITIONER" && !attends ? ` ${REACTIVATE_CUSTODY_NOTE}` : "";
    const ok = await confirm({
      title: `¿Cambiar el rol de ${who}?`,
      message: `De ${memberRoleLabel(member, vertical)} a ${label(role)}: ${roleDescription(role, vertical)}${agenda}${coOwnerLoss}${custody}`,
      confirmLabel: "Cambiar rol",
    });
    if (!ok) return;
    // PL-Z (FX3 H4): pasar a Administrador/a pide step-up (`changeMemberRoleImpl` → `requireStepUp`). Sin `runStepUp`
    // el digest del step-up llegaba crudo como error de la fila; ahora abre el modal y reintenta. Sin
    // `router.refresh()`: la action revalida `/configuracion` (como `run`).
    void run("role", () => changeMemberRole(member.membershipId, role), TEAM_TOAST.role);
  };

  const toggleAttends = async () => {
    const next = !attends;
    const ok = await confirm({
      title: next ? "¿Vas a atender pacientes?" : "¿Dejás de atender pacientes?",
      message: next
        ? `${ATTENDS_ON_COPY} Si no tenías agenda, se crea con el horario del consultorio. ${ATTENDS_CUSTODY_NOTE}`
        : `${ATTENDS_OFF_COPY} Si tenés turnos futuros, pacientes asignados o planes activos, primero reasignalos.`,
      confirmLabel: next ? "Sí, atiendo" : "Dejar de atender",
      tone: next ? undefined : "danger",
    });
    if (!ok) return;
    void run("attends", () => setMemberClinical({ membershipId: member.membershipId, clinical: next }), TEAM_TOAST.attends(next));
  };

  const setGrant = async (key: "grantSettings" | "grantBilling", value: boolean) => {
    const what = key === "grantSettings" ? "cambiar la Configuración del consultorio" : "ver y cambiar el plan y los pagos";
    const ok = await confirm({
      title: value ? `¿Darle permiso a ${who}?` : `¿Sacarle el permiso a ${who}?`,
      message: value
        ? `Va a poder ${what}. Lo podés sacar cuando quieras.`
        : `Deja de poder ${what}.`,
      confirmLabel: value ? "Dar permiso" : "Sacar permiso",
      tone: value ? undefined : "danger",
    });
    if (!ok) return;
    void run(
      "grant",
      () =>
      setMemberGrants({
        membershipId: member.membershipId,
        grantSettings: key === "grantSettings" ? value : member.grantSettings,
        // T3d-1g: a la Secretaria/Facturación con «Planes y pagos» legado, mandarlo de vuelta en `true` hacía que el
        // server rechazara también el cambio de «Configuración» (`setMemberGrantsInTx`). No le daba nada (el corte de
        // staff ya le saca `account.billing`), así que se manda en `false`.
        grantBilling: key === "grantBilling" ? value : staff ? false : member.grantBilling,
      }),
      TEAM_TOAST.grant(value)
    );
  };

  /**
   * CF3b: «Co-titular» (solo el Titular principal). Confirma al prender (con la matrícula en el texto) y al apagar; corre
   * con step-up por si la action pide el código (como los permisos delegados). CF5-U: el toast (región viva) confirma
   * el cambio, también para el lector de pantalla (el badge aparece con el árbol nuevo de la action).
   */
  const toggleCoOwner = async () => {
    const next = !coOwner;
    const ok = await confirm(coOwnerConfirm(who, next, member.license));
    if (!ok) return;
    void run("coOwner", () => setMemberCoOwner(member.membershipId, next), TEAM_TOAST.coOwner(who, next));
  };

  const transfer = async () => {
    // El modal se cierra solo si salió (con error queda abierto con lo tipeado y el error debajo de la fila).
    const o = await run("transfer", () => transferOwnership(member.membershipId), TEAM_TOAST.transfer);
    if (o.kind === "ok") setTransferring(false);
  };

  const suspend = async () => {
    const ok = await confirm({
      title: `¿Suspender el acceso de ${who}?`,
      message:
        "No va a poder entrar a este consultorio ni recibir turnos nuevos hasta que lo reactives. No se borra nada: sus turnos, pacientes e historia quedan como están.",
      confirmLabel: "Suspender",
      tone: "danger",
    });
    if (!ok) return;
    const o = await run("suspend", () => suspendMember(member.membershipId), TEAM_TOAST.suspend);
    const warn = o.kind === "ok" ? suspendNotice(o.data.futureBookings) : null;
    if (warn) setNotice({ tone: "warn", text: warn });
  };

  const reactivate = async () => {
    const ok = await confirm({
      title: `¿Reactivar a ${who}?`,
      message: `Vuelve a entrar al consultorio como ${memberRoleLabel(member, vertical)}.${attends ? ` ${REACTIVATE_CUSTODY_NOTE}` : ""}`,
      confirmLabel: "Reactivar",
    });
    if (!ok) return;
    void run("reactivate", () => reactivateMember(member.membershipId), TEAM_TOAST.reactivate);
  };

  const sendReset = async () => {
    const ok = await confirm({
      title: `¿Mandarle a ${who} un link para crear una contraseña nueva?`,
      message: `Le llega un mail a ${member.email} con un link para elegir su contraseña. Vos no ves el link ni la contraseña. La actual sigue funcionando hasta que la cambie.`,
      confirmLabel: "Mandar link",
    });
    if (!ok) return;
    // El toast solo si el mail salió; si no, el motivo queda en la fila (es lo que hay que hacer después).
    const o = await run("reset", () => sendMemberPasswordReset(member.membershipId), (d) =>
      emailToast(d.emailStatus === "sent", TEAM_TOAST.reset)
    );
    if (o.kind === "ok" && o.data.emailStatus !== "sent") {
      setNotice(passwordResetEmailStatusCopy(o.data.emailStatus, o.data.emailReason));
    }
  };

  // BC4 (C-ARC11): «Quitar del equipo» → «Archivar». Mismas guardas que el quitar de antes (turnos futuros o pacientes
  // asignados → copy del server debajo de la fila); se mueve a Archivados y vuelve si lo restauran o si lo invitás de
  // nuevo (la invitación reusa la fila). La `key` sigue siendo "remove" (`TEAM_ACTION_KEYS`).
  const archive = async () => {
    const ok = await confirm({
      title: `¿Archivar a ${who}?`,
      message: `Deja de tener acceso al consultorio y libera su lugar. ${ARCHIVE_COPY.confirmArchive} Si tiene turnos futuros o pacientes asignados, primero tenés que reasignarlos. Si solo querés cortarle el acceso por un tiempo, usá «Suspender acceso».`,
      confirmLabel: ARCHIVE_COPY.archiveAction,
    });
    if (!ok) return;
    setNotice(null);
    void save.run(() => archiveMember(member.membershipId), {
      key: "remove",
      success: (done) => (onUndoArchive ? archivedToast(() => onUndoArchive(done)) : ARCHIVE_COPY.archivedToast),
    });
  };

  const lastReset = member.lastPasswordResetEmail;
  // La titularidad va a alguien que ya aceptó y no está suspendido (el server también lo frena).
  const canTransferTo = viewerIsOwner && !isOwnerRow && !suspended && !!member.joinedAt;
  const actions: MemberAction[] = isOwnerRow
    ? [{ label: "Mandar link para nueva contraseña", onSelect: sendReset }]
    : [
        ...(canTransferTo ? [{ label: "Transferir titularidad", onSelect: () => setTransferring(true) }] : []),
        suspended
          ? { label: "Reactivar", onSelect: reactivate }
          : { label: "Suspender acceso", onSelect: suspend, danger: true },
        // A un suspendido no se le manda un link para entrar: primero se reactiva (el server también lo frena).
        ...(suspended ? [] : [{ label: "Mandar link para nueva contraseña", onSelect: sendReset }]),
        // BC4 ZB-11: sin `danger` (se restaura desde Archivados; el confirm ya es neutro).
        { label: ARCHIVE_COPY.archiveAction, onSelect: archive },
      ];
  const showAttends = viewerIsOwner && isOwnerRow && member.isYou;
  const showGrants = access.grants;
  const showCoOwner = access.coOwnerSwitch;
  const showTurnero = attends && !!member.practitionerId && !suspended;
  const license = memberLicenseText(member.license);

  return (
    <li
      data-member={member.membershipId}
      style={{
        padding: "14px 20px",
        display: "flex",
        flexWrap: "wrap",
        gap: "10px 14px",
        alignItems: "center",
        borderBottom: "1px solid rgba(15,30,51,0.04)",
      }}
    >
      <div style={{ opacity: suspended ? 0.65 : 1, flex: "1 1 220px", minWidth: 0 }}>
        <div style={{ fontSize: 14, fontWeight: 600, display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <span style={{ overflowWrap: "anywhere" }}>{who}</span>
          {member.isYou && (
            <span style={{ fontSize: 11, color: "var(--sky-700)", fontWeight: 700 }}>(vos)</span>
          )}
          {coOwner && (
            <span data-co-owner-badge style={{ display: "inline-flex" }}>
              <Tag>{CO_OWNER_LABEL}</Tag>
            </span>
          )}
          {suspended && <Tag tone="soft">Suspendido</Tag>}
        </div>
        <div style={{ fontSize: 12, color: "var(--navy-500)", overflowWrap: "anywhere" }}>{member.email}</div>
        {access.lockedReason && (
          <div id={lockId} data-locked-reason style={{ fontSize: 11, color: "var(--navy-500)", marginTop: 2 }}>
            {access.lockedReason}
          </div>
        )}
        {member.specialty && <div style={{ fontSize: 12, color: "var(--navy-500)" }}>{member.specialty}</div>}
        {suspended && member.disabledAt && (
          <div style={{ fontSize: 11, color: "var(--navy-500)", marginTop: 2 }}>
            Sin acceso desde el {member.disabledAt.toLocaleDateString("es-AR", tz)}
          </div>
        )}
        {!notice && !save.error && lastReset && (
          <div style={{ fontSize: 11, marginTop: 2, color: lastReset.status === "sent" ? "var(--navy-500)" : "var(--danger-fg)" }}>
            {lastReset.status === "sent" ? "Link de contraseña enviado" : "Link de contraseña no enviado"}
            {` · ${lastReset.at.toLocaleDateString("es-AR", tz)}`}
          </div>
        )}
      </div>
      {isOwnerRow ? (
        // El Titular no se cambia con el selector: se transfiere (menú «⋯» de la persona que va a serlo).
        <span data-role-label style={{ flex: "0 0 auto" }}>
          <Tag tone="lime">{memberRoleLabel(member, vertical)}</Tag>
        </span>
      ) : (
        <select
          value={member.role}
          disabled={member.isYou || pending || locked}
          aria-busy={save.isBusy("role") || undefined}
          onChange={(e) => changeRole(e.target.value as Role)}
          aria-label={`Rol de ${who}`}
          aria-describedby={locked ? lockId : undefined}
          style={{
            padding: "8px 10px",
            borderRadius: 10,
            border: "1px solid rgba(15,30,51,0.1)",
            background: "rgba(255,255,255,0.7)",
            fontSize: 12.5,
            fontWeight: 600,
            maxWidth: "100%",
            flex: "0 0 auto",
          }}
        >
          {ASSIGNABLE_ROLES.map((r) => (
            <option key={r} value={r}>
              {label(r)}
            </option>
          ))}
        </select>
      )}
      <div style={{ textAlign: "right", flex: "0 0 32px" }}>
        {/* Sin menú en la fila propia; quien no es Titular no toca al Titular (IAM-D3) ni, CF3b, a otro co-titular. */}
        {!member.isYou && !locked && <MemberActionsMenu who={who} actions={actions} disabled={pending} busy={busyAction !== null && busyAction !== "role"} />}
      </div>

      {(showAttends || showCoOwner || showGrants || showTurnero) && (
        <div
          style={{
            flex: "1 1 100%",
            display: "flex",
            flexWrap: "wrap",
            gap: "10px 24px",
            paddingTop: 4,
          }}
        >
          {showAttends && (
            <div data-attends style={{ display: "grid", gap: 4, flex: "1 1 260px", minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <Switch on={attends} onChange={toggleAttends} disabled={pending} aria-label="Atiendo pacientes" />
                <span style={{ fontSize: 13, fontWeight: 600, color: "var(--navy-900)" }}>Atiendo pacientes</span>
              </div>
              <div style={{ fontSize: 11.5, color: "var(--navy-500)", lineHeight: 1.4 }}>
                {attends ? ATTENDS_ON_COPY : ATTENDS_OFF_COPY}
              </div>
            </div>
          )}
          {showCoOwner && (
            <div data-co-owner-switch style={{ display: "grid", gap: 4, flex: "1 1 260px", minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <Switch
                  on={coOwner}
                  onChange={toggleCoOwner}
                  disabled={pending}
                  aria-label={`${CO_OWNER_LABEL}: ${who}`}
                  aria-describedby={coOwnerHintId}
                />
                <span style={{ fontSize: 13, fontWeight: 600, color: "var(--navy-900)" }}>{CO_OWNER_LABEL}</span>
              </div>
              <div id={coOwnerHintId} style={{ fontSize: 11.5, color: "var(--navy-500)", lineHeight: 1.4 }}>
                {CO_OWNER_HINT}
                {coOwner && ` ${CO_OWNER_GRANTS_NOTE}`}
                {/* La matrícula la carga la persona en su cuenta (M23): el Titular la ve acá antes de decidir. */}
                <span data-co-owner-license style={{ display: "block", marginTop: 2, color: license ? "var(--navy-700)" : "var(--navy-500)" }}>
                  {license ? `Matrícula: ${license}` : NO_LICENSE_COPY}
                </span>
              </div>
            </div>
          )}
          {showGrants && (
            <fieldset
              data-grants
              disabled={pending}
              style={{ border: "none", margin: 0, padding: 0, display: "grid", gap: 6, flex: "1 1 260px", minWidth: 0 }}
            >
              <legend style={{ fontSize: 11, fontWeight: 700, color: "var(--navy-500)", padding: 0, marginBottom: 4 }}>
                Permisos
              </legend>
              <GrantCheckbox
                label="Puede cambiar la Configuración"
                checked={member.grantSettings}
                onChange={(v) => setGrant("grantSettings", v)}
              />
              {staff && (
                <div data-staff-settings-hint style={{ fontSize: 11.5, color: "var(--navy-500)", lineHeight: 1.4, marginTop: -6 }}>
                  {STAFF_SETTINGS_HINT}
                </div>
              )}
              {/* T3d-1g: a la Secretaria y Facturación el server les rechaza «Planes y pagos»; se ofrece solo para
                  sacárselo a quien lo tenía de antes (fila legada). */}
              {/* CF3b: «Planes y pagos» solo lo delega el Titular principal (nunca el co-titular). */}
              {access.billingGrant && (
                <GrantCheckbox
                  label="Puede ver y cambiar el plan y los pagos"
                  checked={member.grantBilling}
                  onChange={(v) => setGrant("grantBilling", v)}
                />
              )}
            </fieldset>
          )}
          {showTurnero && member.practitionerId && (
            <div
              data-set-link="turnero.profesional"
              data-member-turnero={turneroOpen && member.publicBookingEnabled ? "on" : "off"}
              style={{ flex: "1 1 260px", minWidth: 0, fontSize: 12.5, color: "var(--navy-700)", lineHeight: 1.45, alignSelf: "center" }}
            >
              <span style={{ fontWeight: 600, color: "var(--navy-900)" }}>{memberTurneroStatus(member.publicBookingEnabled, turneroOpen)}</span>{" "}
              <span style={{ color: "var(--navy-500)" }}>
                Se cambia en su ficha, en <PathHintLink hint={PATH_HINTS.profesionales} />.
              </span>
            </div>
          )}
        </div>
      )}

      {/* CF5-U: mientras guarda, la fila lo dice desde el clic; el error del server queda acá (como antes). La región
          viva se monta siempre (una que aparece junto con su texto no la anuncian todos los lectores). */}
      <div
        role="status"
        data-row-status
        className={rowLine ? undefined : "k-sr-only"}
        style={{ flex: "1 1 100%", fontSize: 11.5, color: rowLineColor(busyAction, save.error, notice) }}
      >
        {rowLine}
      </div>
      {transferring && (
        <TransferOwnershipModal
          member={member}
          currentOwner={currentOwner}
          vertical={vertical}
          pending={pending}
          onCancel={() => setTransferring(false)}
          onConfirm={transfer}
        />
      )}
    </li>
  );
}

/** Un permiso delegado: checkbox nativo (teclado y lector de pantalla sin trabajo extra), 44 px de alto táctil. */
function rowLineColor(busy: TeamActionKey | null, error: string | null, notice: RowNotice | null): string {
  if (busy) return "var(--navy-500)";
  if (error) return NOTICE_COLOR.error;
  return notice ? NOTICE_COLOR[notice.tone] : NOTICE_COLOR.ok;
}

function GrantCheckbox({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: "var(--navy-900)", minHeight: 44, cursor: "pointer" }}>
      <input
        type="checkbox"
        checked={checked}
        // Controlado por el server: el valor cambia recién después del refresh (si el step-up se cancela, no cambió).
        onChange={(e) => onChange(e.target.checked)}
        style={{ width: 18, height: 18, accentColor: "var(--sky-700)" }}
      />
      {label}
    </label>
  );
}

/** El email de la persona, tipeado (sin distinguir mayúsculas): la confirmación reforzada de transferir. */
export function transferConfirmMatches(typed: string, email: string): boolean {
  const t = typed.trim().toLowerCase();
  return t.length > 0 && t === email.trim().toLowerCase();
}

function TransferOwnershipModal({
  member,
  currentOwner,
  vertical,
  pending,
  onCancel,
  onConfirm,
}: {
  member: TeamMemberRow;
  currentOwner: TeamMemberRow | null;
  vertical: TenantVertical;
  pending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const [typed, setTyped] = useState("");
  const ok = transferConfirmMatches(typed, member.email);
  const who = displayUserName(member.fullName);
  // §20.17: el Administrador/a no atiende. Quien transfiere y atiende queda Profesional (conserva su agenda) con
  // «Configuración»; si no atiende, Administrador/a con «Configuración» (`changeMemberRoleInTx`).
  const youStay = currentOwner && isClinicalMember(currentOwner)
    ? `${roleLabel("PRACTITIONER", vertical)} (conservás tu agenda)`
    : roleLabel("ADMIN", vertical);
  return (
    <Modal onClose={onCancel} title="Transferir la titularidad" width={520}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (ok && !pending) onConfirm();
        }}
        style={{ display: "grid", gap: 12 }}
      >
        <p style={{ margin: 0, fontSize: 13.5, color: "var(--navy-700)", lineHeight: 1.5 }}>
          <strong>{who}</strong> pasa a ser {roleLabel("OWNER", vertical)} del consultorio: maneja el plan y los pagos, el
          equipo y quién puede hacer qué. Vos quedás como {youStay}, con permiso para cambiar la Configuración. Desde tu
          cuenta no lo vas a poder deshacer. Te vamos a pedir tu código de verificación.
        </p>
        <FormField
          label={`Para confirmar, escribí el email de ${who}`}
          name="confirmEmail"
          type="email"
          value={typed}
          onChange={setTyped}
          placeholder={member.email}
          hint={member.email}
          autoFocus
        />
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
          <Button type="button" variant="ghost" onClick={onCancel} disabled={pending}>
            Cancelar
          </Button>
          <Button type="submit" variant="primary" disabled={!ok || pending} busy={pending} busyText="Transfiriendo…">
            Transferir titularidad
          </Button>
        </div>
      </form>
    </Modal>
  );
}

type MemberAction = { label: string; onSelect: () => void; danger?: boolean };

/** Menú «⋯» de la fila (mismo patrón que `components/patients/patient-row-actions.tsx`: cierra con click afuera o Escape). */
function MemberActionsMenu({
  who,
  actions,
  disabled,
  busy,
}: {
  who: string;
  actions: MemberAction[];
  disabled?: boolean;
  /** CF5-U: una acción del menú está guardando (cursor de progreso; el texto lo dice la fila). */
  busy?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={wrapRef} style={{ position: "relative", display: "inline-flex", justifyContent: "flex-end" }}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={disabled}
        aria-label={`Acciones para ${who}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-busy={busy || undefined}
        // PL-Z M4: era 28×28, por debajo del target táctil de 44 px.
        style={{
          width: 44,
          height: 44,
          borderRadius: 10,
          border: "none",
          background: open ? "rgba(31,79,190,0.1)" : "transparent",
          color: "var(--navy-500)",
          cursor: busy ? "progress" : disabled ? "default" : "pointer",
          fontSize: 16,
          fontWeight: 700,
        }}
      >
        ⋯
      </button>
      {open && (
        <div
          role="menu"
          className="k-glass-strong"
          style={{ position: "absolute", top: 46, right: 0, width: 250, borderRadius: 12, padding: 4, zIndex: 25, textAlign: "left" }}
        >
          {actions.map((a) => (
            <button
              key={a.label}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                a.onSelect();
              }}
              style={{
                width: "100%",
                textAlign: "left",
                background: "transparent",
                border: "none",
                padding: "8px 12px",
                fontSize: 13,
                fontWeight: 500,
                color: a.danger ? "var(--danger-fg)" : "var(--navy-700)",
                borderRadius: 8,
                cursor: "pointer",
              }}
            >
              {a.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * IAM-2a: la fila muestra el estado de envío real (de `EmailLog`) y separa las tres acciones de C-IAM5:
 * «Reenviar» (otro mail; el link anterior sigue valiendo), «Generar link nuevo» (anula los anteriores: para un
 * link que se compartió donde no debía) y «Anular» (la invitación deja de valer; queda como historia).
 */
function PendingInviteRow({ invite }: { invite: InvitationRow }) {
  const vertical = useTenantVertical();
  // CF5-U: claves por acción y toast (solo si el mail salió: si no, el modal del resultado dice por qué).
  const save = useSaveAction({ stepUp: true, errorTo: "inline" });
  const pending = save.busy;
  const busyAction = activeTeamAction(save.isBusy);
  const [shareResult, setShareResult] = useState<InvitationSendResult | null>(null);
  const error = save.error;
  const confirm = useConfirm();

  const run = async (key: "resend" | "regen", fn: () => Promise<Saveable<InvitationSendResult>>) => {
    const o = await save.run(fn, { key, success: (d) => emailToast(d.emailSent, TEAM_TOAST[key]) });
    if (o.kind === "ok") setShareResult(o.data);
  };
  const resend = () => void run("resend", () => resendInvitation(invite.id));
  const regen = async () => {
    const ok = await confirm({
      title: "¿Generar un link nuevo?",
      message: "Los links que ya mandaste dejan de funcionar y le llega un mail nuevo al invitado.",
      confirmLabel: "Generar link nuevo",
    });
    if (ok) await run("regen", () => regenerateInvitationUrl(invite.id));
  };
  const revoke = async () => {
    const ok = await confirm({
      title: `¿Anular la invitación a ${invite.email}?`,
      message: "El link deja de funcionar. Si después querés sumarlo, lo invitás de nuevo.",
      confirmLabel: "Anular",
      tone: "danger",
    });
    if (!ok) return;
    await save.run(() => revokeInvitation(invite.id), { key: "revoke", success: TEAM_TOAST.revoke });
  };

  const tz = { timeZone: "America/Argentina/Buenos_Aires" } as const;
  const expired = invite.status === "expired";
  const last = invite.lastEmail ? inviteEmailStatusCopy(invite.lastEmail.status, invite.lastEmail.reason) : null;
  // [PF1.1-config · C7] Las tres acciones van al mismo menú «⋯» que las de un miembro (antes, tres links en dos
  // líneas desalineadas).
  const actions: MemberAction[] = [
    { label: "Reenviar invitación", onSelect: resend },
    { label: "Generar link nuevo", onSelect: () => void regen() },
    { label: "Anular invitación", onSelect: () => void revoke(), danger: true },
  ];

  return (
    <>
      {/* Misma estructura que la fila de un miembro (flex con wrap): a 390 no desborda. */}
      <li
        style={{
          padding: "12px 20px",
          display: "flex",
          flexWrap: "wrap",
          gap: "10px 14px",
          alignItems: "center",
          borderBottom: "1px solid rgba(15,30,51,0.04)",
        }}
      >
        <div style={{ flex: "1 1 220px", minWidth: 0 }}>
          <div style={{ fontSize: 13.5, fontWeight: 600 }}>
            {invite.firstName} {invite.lastName}
          </div>
          <div style={{ fontSize: 12, color: "var(--navy-500)", overflowWrap: "anywhere" }}>{invite.email}</div>
          {last && (
            <div style={{ fontSize: 11, marginTop: 2, color: last.tone === "ok" ? "var(--navy-500)" : last.tone === "warn" ? "var(--warn-fg)" : "var(--danger-fg)" }}>
              {last.tone === "ok" ? "Mail enviado" : "Mail no enviado"}
              {invite.lastSentAt && ` · ${invite.lastSentAt.toLocaleDateString("es-AR", tz)}`}
              {invite.sendCount > 1 && ` · ${invite.sendCount} envíos`}
            </div>
          )}
          {/* CF5-U: «Reenviando…» desde el clic (el menú «⋯» no tiene botón que lo diga); después, el error si lo hubo. */}
          <div role="status" data-invite-status className={busyAction || error ? undefined : "k-sr-only"} style={{ fontSize: 11, color: busyAction ? "var(--navy-500)" : "var(--danger-fg)", marginTop: 2 }}>
            {busyAction ? TEAM_BUSY_TEXT[busyAction] : error}
          </div>
        </div>
        {/* C7: el rol en texto, como lo muestra el selector de un miembro (el Tag lo ponía en mayúsculas). */}
        <span data-invite-role style={{ fontSize: 12.5, fontWeight: 600, color: "var(--navy-700)", flex: "0 0 auto" }}>
          {roleLabel(invite.role, vertical)}
        </span>
        <span style={{ fontSize: 12, color: expired ? "var(--danger-fg)" : "var(--navy-500)", flex: "0 0 auto", whiteSpace: "nowrap" }}>
          {expired ? "Venció el " : "Vence el "}
          {invite.expiresAt.toLocaleDateString("es-AR", tz)}
        </span>
        <div style={{ textAlign: "right", flex: "0 0 32px" }}>
          <MemberActionsMenu who={`${invite.firstName} ${invite.lastName}`.trim() || "la invitación"} actions={actions} disabled={pending} busy={pending} />
        </div>
      </li>
      {shareResult && <ShareInviteModal result={shareResult} onClose={() => setShareResult(null)} />}
    </>
  );
}

function InviteModal({
  onClose,
  onSuccess,
  seats,
}: {
  onClose: () => void;
  onSuccess: (result: InvitationSendResult) => void;
  seats?: TenantPlanUsageView["seats"];
}) {
  // CF5-U: «Creando…» desde el clic y toast al cerrar (§1d: Modal que se cierra → toast); error en el modal.
  const save = useSaveAction({ stepUp: true, errorTo: "inline" });
  const pending = save.busy;
  const error = save.error;
  const vertical = useTenantVertical();
  // Controlado solo para mostrar la descripción del rol elegido debajo: un
  // <option> nativo no admite una segunda línea. El valor sigue viajando por
  // FormData (`name="role"`), como antes.
  const [role, setRole] = useState<Role>("PRACTITIONER");
  // PL-3b (C-PL3): cada invitación reserva un lugar del tipo de su rol. Si no queda, se dice antes de cargar todo
  // (el server igual lo frena con `seatsFullCopy`).
  const noSeat = !!seats && !canAddSeat(seats.byKind, seatKindOf({ role, clinical: role === "PRACTITIONER" }));

  const submit = async (formData: FormData) => {
    // Enter envía igual con el botón en «Creando…»: la guardia va acá (§1b).
    if (save.busy || noSeat) return;
    const o = await save.run(
      () =>
        createInvitation({
        email: String(formData.get("email") ?? ""),
        firstName: String(formData.get("firstName") ?? ""),
        lastName: String(formData.get("lastName") ?? ""),
        role: formData.get("role") as
          | "PRACTITIONER"
          | "ADMIN"
          | "ASSISTANT"
          | "BILLING",
        specialty: String(formData.get("specialty") ?? ""),
        }),
      { key: "invite", success: TEAM_TOAST.invite }
    );
    if (o.kind === "ok") onSuccess(o.data);
  };

  return (
    <Modal onClose={onClose} title="Invitar usuario" width={520}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit(new FormData(e.currentTarget));
        }}
        style={{ display: "grid", gap: 12 }}
      >
        <FormField label="Email" name="email" type="email" required placeholder="nombre@ejemplo.com" />
        <div className={styles.twoCol}>
          <FormField label="Nombre" name="firstName" required />
          <FormField label="Apellido" name="lastName" required />
        </div>
        <FormField
          as="select"
          label="Rol"
          name="role"
          value={role}
          onChange={(v) => setRole(v as Role)}
          hint={roleDescription(role, vertical)}
          options={INVITABLE_ROLES.map((r) => ({ value: r, label: roleLabel(r, vertical) }))}
        />
        <div data-invite-attends style={{ fontSize: 12, color: "var(--navy-700)", lineHeight: 1.45, marginTop: -4 }}>
          {inviteAttendsCopy(role)}
        </div>
        {noSeat && (
          <div role="status" style={{ fontSize: 12, color: "var(--warn-fg)", lineHeight: 1.45 }}>
            No quedan lugares en el plan para sumar a alguien con este rol. Liberá un lugar o cambiá de plan en «Plan y
            uso».
          </div>
        )}
        <FormField
          label="Especialidad (opcional)"
          name="specialty"
          // EV1-C2: el ejemplo de Kine no sirve en Clínica general.
          placeholder={vertical === "GENERAL" ? "Clínica médica, Nutrición…" : "Osteopatía, RPG…"}
        />
        {error && <ErrorBox>{error}</ErrorBox>}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={pending}>
            Cancelar
          </Button>
          <Button type="submit" variant="primary" disabled={pending || noSeat} busy={save.isBusy("invite")} busyText="Creando…">
            Crear invitación
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Resultado de invitar / reenviar / generar link nuevo. IAM-2a: el estado del mail sale del resultado real de
 * `sendEmail` (antes: «Email enviado vía Supabase» o «Configurá SUPABASE_SERVICE_ROLE_KEY», ninguno cierto). El
 * link solo viene para el OWNER (`url` null para el ADMIN: es una credencial).
 */
function ShareInviteModal({ result, onClose }: { result: InvitationSendResult; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const url = result.url;
  const status = inviteEmailStatusCopy(result.emailStatus, result.emailReason);
  const copy = () => {
    if (!url) return;
    navigator.clipboard.writeText(url).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };
  return (
    <Modal
      onClose={onClose}
      title={url ? "Link de invitación" : "Invitación"}
      description={
        url
          ? "Si hace falta, también podés compartirle este link al invitado."
          : result.emailSent
            ? "Le llega un mail al invitado con el link para sumarse."
            : // IAM-4c: antes mandaba a «pedirle el link al dueño», que tampoco lo puede ver después de crear la invitación.
              "El mail no salió. Probá «Reenviar» en unos minutos."
      }
      width={520}
    >
      <div
        role="status"
        style={{
          padding: 10,
          borderRadius: 10,
          background: status.tone === "ok" ? "var(--success-bg)" : status.tone === "warn" ? "var(--warn-bg)" : "var(--danger-bg)",
          color: status.tone === "ok" ? "var(--success-fg)" : status.tone === "warn" ? "var(--warn-fg)" : "var(--danger-fg)",
          fontSize: 12.5,
          marginBottom: 10,
        }}
      >
        {status.text}
      </div>
      {url && (
      <div
        style={{
          padding: 14,
          borderRadius: 12,
          background: "rgba(15,30,51,0.04)",
          fontSize: 12,
          wordBreak: "break-all",
          fontFamily: "var(--font-mono, monospace)",
          marginBottom: 10,
        }}
      >
        {url}
      </div>
      )}
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
        <Button variant="ghost" onClick={onClose}>
          Cerrar
        </Button>
        {url && (
          <Button variant="primary" onClick={copy}>
            {copied ? <><IconCheck size={12} stroke={3} /> Copiado</> : "Copiar link"}
          </Button>
        )}
      </div>
    </Modal>
  );
}
