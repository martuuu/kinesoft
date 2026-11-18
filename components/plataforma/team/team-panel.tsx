"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { Role, TenantVertical } from "@prisma/client";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Tag } from "@/components/ui/tag";
import { Modal } from "@/components/ui/modal";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { IconPlus } from "@/components/ui/icons";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { usePlatformSave } from "@/components/plataforma/use-platform-save";
import {
  platformChangeMemberRole,
  platformReactivateMember,
  platformRemoveMember,
  platformResendInvitation,
  platformRestoreMember,
  platformRevokeInvitation,
  platformSendMemberPasswordReset,
  platformSetMemberClinical,
  platformSetMemberGrants,
  platformSuspendMember,
  platformTransferOwnership,
} from "@/lib/platform-team";
import { inviteEmailStatusCopy, passwordResetEmailStatusCopy } from "@/lib/invitations-constants";
import { isClinicalRole, roleDescription, roleLabel } from "@/lib/roles";
import { isCoOwner } from "@/lib/roles-core";
import type {
  InvitationSendResult,
  PlatformTeamArchivedRow,
  PlatformTeamInvitationRow,
  PlatformTeamMemberRow,
  PlatformTenantTeam,
} from "@/lib/invitations-types";
import {
  ASSIGNABLE_ROLES,
  archivedMemberLine,
  archivedRestoreState,
  archivedRoleLabel,
  disabledReasons,
  OWNER_LOCKED_REASON,
  emailStatusLabel,
  formatARDate,
  formatARDateTime,
  invitationStatusLabel,
  memberActions,
  memberDisplayName,
  platformMemberRoleLabel,
  publicBookingLabel,
  restoreMemberConfirm,
  restoreMemberInput,
  seatsSummary,
  type ActionState,
} from "./team-logic";
import { InviteDrawer } from "./invite-drawer";
import { InviteResultNotice } from "./invite-result";
import { TransferOwnershipDialog } from "./transfer-dialog";
import { CO_OWNER_LABEL, CO_OWNER_ROLE_CHANGE_SUFFIX } from "@/lib/co-owner-types";

/**
 * /plataforma/consultorios/[id]/equipo (BO3-C, plan §19.5). El superadmin gestiona el equipo de un consultorio ajeno
 * con las MISMAS reglas que Configuración → Usuarios (los núcleos de `lib/team-internal.ts`, `via: "platform"`).
 * Molde: `components/configuracion/panels/users-panel.tsx`, sin importarlo (arrastra contextos del consultorio).
 *
 * Errores del server → Toast con el mensaje tal cual (el server ya habla en rioplatense y explica qué hacer).
 * Después de cada acción OK → `router.refresh()` (las actions también revalidan `/plataforma`).
 */
export function PlatformTeamPanel({
  team,
  vertical,
}: {
  team: PlatformTenantTeam;
  vertical: TenantVertical;
}) {
  const [inviting, setInviting] = useState(false);
  const seats = seatsSummary(team.seats);
  const owner = team.members.find((m) => m.role === "OWNER") ?? null;
  const archived = team.archived ?? [];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, minWidth: 0 }}>
      <Card style={{ padding: "16px 20px" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <div style={{ minWidth: 0 }}>
            <EyebrowLabel>Cupos</EyebrowLabel>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4, flexWrap: "wrap" }}>
              <span data-testid="seats" style={{ fontSize: 16, fontWeight: 700, color: "var(--navy-900)" }}>
                {seats.text}
              </span>
              {seats.full && <Tag tone="soft">Cupo lleno</Tag>}
            </div>
            <div style={{ fontSize: 12, color: seats.full ? "var(--warn-fg)" : "var(--navy-500)", marginTop: 4, lineHeight: 1.45 }}>
              {seats.hint}
            </div>
          </div>
          <Button variant="primary" onClick={() => setInviting(true)}>
            <IconPlus size={14} /> Invitar
          </Button>
        </div>
      </Card>

      <Card style={{ padding: 0, overflow: "hidden" }}>
        <header style={{ padding: "16px 20px", borderBottom: "1px solid rgba(15,30,51,0.06)" }}>
          <EyebrowLabel>Miembros</EyebrowLabel>
          <div style={{ fontSize: 12, color: "var(--navy-500)", marginTop: 4 }}>
            {team.members.length === 1 ? "1 persona" : `${team.members.length} personas`} con acceso al consultorio.
          </div>
        </header>
        {team.members.length === 0 ? (
          <div style={{ padding: "16px 20px", fontSize: 13, color: "var(--navy-500)" }}>
            El consultorio no tiene miembros. Invitá a alguien y, cuando acepte, transferile la titularidad.
          </div>
        ) : (
          <ul aria-label="Miembros del equipo" style={{ listStyle: "none", margin: 0, padding: 0 }}>
            {team.members.map((m) => (
              <MemberRow key={m.membershipId} tenantId={team.tenantId} member={m} owner={owner} vertical={vertical} />
            ))}
          </ul>
        )}
      </Card>

      {team.invitations.length > 0 && (
        <Card style={{ padding: 0, overflow: "hidden" }}>
          <header style={{ padding: "16px 20px", borderBottom: "1px solid rgba(15,30,51,0.06)" }}>
            <EyebrowLabel>Invitaciones sin aceptar</EyebrowLabel>
            <div style={{ fontSize: 12, color: "var(--navy-500)", marginTop: 4 }}>
              «Reenviar» manda otro mail (y reabre una vencida, si hay lugar). «Anular» hace que el link deje de valer.
            </div>
          </header>
          <ul aria-label="Invitaciones" style={{ listStyle: "none", margin: 0, padding: 0 }}>
            {team.invitations.map((i) => (
              <InvitationItem key={i.id} tenantId={team.tenantId} invite={i} vertical={vertical} />
            ))}
          </ul>
        </Card>
      )}

      {/* CF6a RM-U (C-RM5): debajo de «Invitaciones», solo si hay filas. `archived` es opcional en el tipo (RM-S-H1). */}
      {archived.length > 0 && (
        <Card style={{ padding: 0, overflow: "hidden" }} data-archived-card>
          <header style={{ padding: "16px 20px", borderBottom: "1px solid rgba(15,30,51,0.06)" }}>
            <EyebrowLabel>Archivados</EyebrowLabel>
            <div style={{ fontSize: 12, color: "var(--navy-500)", marginTop: 4 }}>
              Personas que salieron del equipo. «Restaurar» las devuelve con el rol que tenían, sin permisos delegados.
            </div>
          </header>
          <ul aria-label="Miembros archivados" style={{ listStyle: "none", margin: 0, padding: 0 }}>
            {archived.map((a) => (
              <ArchivedMemberItem key={a.membershipId} tenantId={team.tenantId} row={a} vertical={vertical} />
            ))}
          </ul>
        </Card>
      )}

      <InviteDrawer
        open={inviting}
        onClose={() => setInviting(false)}
        tenantId={team.tenantId}
        vertical={vertical}
        seatsFull={team.seats.total.full}
      />
    </div>
  );
}

const ROW_STYLE: React.CSSProperties = {
  padding: "14px 20px",
  display: "flex",
  flexWrap: "wrap",
  gap: "10px 16px",
  alignItems: "center",
  borderBottom: "1px solid rgba(15,30,51,0.04)",
};

/** PL-3b: checkboxes de «Atiende» y permisos (nativos: teclado y lector sin trabajo extra; 32 px de alto táctil). */
const PLATFORM_CHECK: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  fontSize: 12.5,
  color: "var(--navy-900)",
  minHeight: 32,
  cursor: "pointer",
};
const CHECK_INPUT: React.CSSProperties = { width: 18, height: 18, accentColor: "var(--sky-700)" };

const LINK_BTN: React.CSSProperties = {
  background: "transparent",
  border: "none",
  color: "var(--sky-700)",
  cursor: "pointer",
  fontSize: 12,
  fontWeight: 700,
  padding: "4px 0",
};

/** Botón-link con su estado. Apagado: el porqué va en `title` del contenedor (un botón disabled no dispara hover en todos los browsers). */
function RowAction({
  state,
  label,
  onClick,
  danger,
  busy,
  working = null,
}: {
  state: ActionState | null;
  label: string;
  onClick: () => void;
  danger?: boolean;
  busy: boolean;
  /** CF5-Y: el texto mientras ESTA acción guarda («Suspendiendo…»); null = no es la que corre. */
  working?: string | null;
}) {
  if (!state) return null;
  const disabled = !state.enabled || busy;
  return (
    <span title={state.reason} style={{ display: "inline-flex" }}>
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-disabled={disabled}
        aria-label={state.reason ? `${label} (no disponible: ${state.reason})` : undefined}
        aria-busy={working ? true : undefined}
        style={{
          ...LINK_BTN,
          color: danger ? "var(--danger-fg)" : LINK_BTN.color,
          opacity: state.enabled ? 1 : 0.45,
          cursor: disabled ? "not-allowed" : "pointer",
        }}
      >
        {working ?? label}
      </button>
    </span>
  );
}

/** `{ changed: false }` de suspender/reactivar: la action no revalidó (no había nada que cambiar). */
function isUnchanged(data: unknown): boolean {
  return typeof data === "object" && data !== null && "changed" in data && (data as { changed: unknown }).changed === false;
}

/**
 * BC4 (C-ARC11, §A-9/§A-14): «Quitar» desde Plataforma ARCHIVA la membresía (`platformRemoveMember` → `archiveMemberInTx`,
 * mismas guardas que quitar): sale del equipo y del cupo, queda en Archivados del consultorio y vuelve si el consultorio la
 * restaura ahí o desde el card «Archivados» de este panel (CF6a RM-U, C-RM5: antes Plataforma no restauraba, ARC-TEAM-H7,
 * y la única vuelta desde acá era reinvitarla). Exportado para el render test: el confirm vive adentro del handler.
 * CF6d · ZB-12 de CF6a (decisión de Martin del 18-nov): «o desde acá» no decía quién restaura ni que reinvitar también lo
 * trae de vuelta; ahora nombra las tres vueltas (`[CF6D-UIX2]`).
 */
export function archiveMemberConfirm(who: string): { title: string; message: string; confirmLabel: string; tone: "danger" } {
  return {
    title: `¿Archivar a ${who}?`,
    message:
      "Deja de tener acceso al consultorio. Se mueve a Archivados del consultorio. Vuelve si lo restauran ahí, si lo restaurás desde acá o si lo invitás de nuevo. Si tiene turnos futuros o pacientes asignados, primero hay que reasignarlos. Si solo hay que cortarle el acceso por un tiempo, usá «Suspender».",
    confirmLabel: "Archivar",
    tone: "danger",
  };
}

export function MemberRow({
  tenantId,
  member,
  owner,
  vertical,
}: {
  tenantId: string;
  /**
   * CF3b (M23): `grantCoOwner` se muestra como badge «Co-titular», SOLO LECTURA: lo da y lo saca el Titular principal
   * desde Configuración (decisión de Martin del 05-nov), no Plataforma.
   */
  member: PlatformTeamMemberRow;
  owner: PlatformTeamMemberRow | null;
  vertical: TenantVertical;
}) {
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  // BO4: suspender, quitar y transferir la titularidad son riesgo high (re-verificación con MFA en enforce).
  // CF5-Y: `usePlatformSave` ya envuelve con `runPlatform`; antes un throw adentro de la transition async tiraba la
  // pantalla al error boundary. Cada acción tiene su `key` para que diga «Suspendiendo…» la que se tocó.
  const save = usePlatformSave();
  const busy = save.busy;
  const [transferring, setTransferring] = useState(false);
  const who = memberDisplayName(member);
  const label = (r: Role) => roleLabel(r, vertical);
  const suspended = !!member.disabledAt;
  const isOwner = member.role === "OWNER";
  const acts = memberActions(member);
  const ref = { tenantId, membershipId: member.membershipId };

  /**
   * Corre la action; error → Toast con el mensaje del server tal cual; OK → el toast de cada acción (algunos son
   * `warning` o dependen del estado del mail, por eso van en `onOk` y no en `success`) y refresh si no cambió nada.
   */
  const run = <T,>(
    key: string,
    fn: () => Promise<{ ok: true; data: T } | { ok: false; error: string }>,
    onOk?: (data: T) => void,
    after?: () => void
  ) => {
    void save.run(fn, { key, errorTitle: "No se pudo completar" }).then((o) => {
      after?.();
      if (o.kind !== "ok") return;
      onOk?.(o.data);
      // PF1.2 (C-PF4): toda action de `lib/platform-team.ts` revalida `/plataforma` cuando cambió algo, así que su
      // respuesta ya trae el equipo nuevo. refresh-ok: suspender/reactivar «sin cambio» (`changed: false`) no revalida
      // y la fila que ofrecía la acción estaba vieja.
      if (isUnchanged(o.data)) router.refresh();
    });
  };

  const changeRole = async (role: Exclude<Role, "OWNER">) => {
    if (role === member.role) return;
    const agenda = isClinicalRole(role)
      ? member.hasAgenda
        ? ""
        : " Se le crea su agenda con el horario del consultorio."
      : member.hasAgenda
        ? " Deja de atender: sale de la agenda y del turnero. Si tiene turnos futuros o pacientes asignados, primero hay que reasignarlos."
        : "";
    const ok = await confirm({
      title: `¿Cambiar el rol de ${who}?`,
      message: `De ${label(member.role)} a ${label(role)}: ${roleDescription(role, vertical)}${agenda}${isCoOwner(member) ? CO_OWNER_ROLE_CHANGE_SUFFIX : ""}`,
      confirmLabel: "Cambiar rol",
    });
    if (!ok) return;
    run("role", () => platformChangeMemberRole({ ...ref, role }), () => toast.success(`${who} ahora es ${label(role)}.`));
  };

  const suspend = async () => {
    const ok = await confirm({
      title: `¿Suspender el acceso de ${who}?`,
      message:
        "No va a poder entrar a este consultorio ni recibir turnos nuevos hasta que lo reactiven. No se borra nada: sus turnos, pacientes e historia quedan como están.",
      confirmLabel: "Suspender",
      tone: "danger",
    });
    if (!ok) return;
    run(
      "suspend",
      () => platformSuspendMember(ref),
      ({ futureBookings: n }) => {
        if (n > 0) {
          toast.warning(`${who} quedó suspendido/a`, {
            description: `Tiene ${n} turno${n === 1 ? "" : "s"} futuro${n === 1 ? "" : "s"}: siguen agendados. El consultorio tiene que reasignarlos o cancelarlos.`,
            duration: 0,
          });
        } else toast.success(`${who} quedó suspendido/a.`);
      }
    );
  };

  const reactivate = async () => {
    const ok = await confirm({
      title: `¿Reactivar a ${who}?`,
      message: `Vuelve a entrar al consultorio como ${label(member.role)}.${isClinicalRole(member.role) ? " Ocupa un lugar de profesional del cupo." : ""}`,
      confirmLabel: "Reactivar",
    });
    if (!ok) return;
    run("reactivate", () => platformReactivateMember(ref), () => toast.success(`${who} volvió a tener acceso.`));
  };

  const remove = async () => {
    const ok = await confirm(archiveMemberConfirm(who));
    if (!ok) return;
    run("remove", () => platformRemoveMember(ref), () => toast.success(`${who} pasó a Archivados del consultorio.`));
  };

  const sendReset = async () => {
    const ok = await confirm({
      title: `¿Mandarle a ${who} un link para cambiar la contraseña?`,
      message: `Le llega por mail a ${member.email}; no lo ves vos. La contraseña actual sigue funcionando hasta que la cambie.`,
      confirmLabel: "Mandar link",
    });
    if (!ok) return;
    run(
      "reset",
      () => platformSendMemberPasswordReset(ref),
      (d) => {
        const c = passwordResetEmailStatusCopy(d.emailStatus, d.emailReason);
        toast.show(c.tone === "ok" ? "success" : c.tone === "warn" ? "warning" : "error", c.text);
      }
    );
  };

  const attends = member.clinical;
  const setAttends = async () => {
    const next = !attends;
    const ok = await confirm({
      title: next ? `¿${who} va a atender pacientes?` : `¿${who} deja de atender pacientes?`,
      message: next
        ? "Tiene agenda propia, ve historias clínicas y puede aparecer en el turnero. Ocupa un lugar de profesional del plan; si no tenía agenda, se crea con el horario del consultorio."
        : "Deja de tener agenda y de ver historias clínicas, y sale del turnero. Ocupa un lugar no clínico. Si tiene turnos futuros, pacientes asignados o planes activos, primero hay que reasignarlos.",
      confirmLabel: next ? "Sí, atiende" : "Deja de atender",
      tone: next ? undefined : "danger",
    });
    if (!ok) return;
    run("clinical", () => platformSetMemberClinical({ ...ref, clinical: next }), () => toast.success(next ? `${who} ahora atiende.` : `${who} ya no atiende.`));
  };

  const setGrant = async (key: "grantSettings" | "grantBilling", value: boolean) => {
    const what = key === "grantSettings" ? "cambiar la Configuración del consultorio" : "ver y cambiar el plan y los pagos";
    const ok = await confirm({
      title: value ? `¿Darle permiso a ${who}?` : `¿Sacarle el permiso a ${who}?`,
      message: value ? `Va a poder ${what}.` : `Deja de poder ${what}.`,
      confirmLabel: value ? "Dar permiso" : "Sacar permiso",
      tone: value ? undefined : "danger",
    });
    if (!ok) return;
    run(
      "grants",
      () =>
        platformSetMemberGrants({
          ...ref,
          grantSettings: key === "grantSettings" ? value : member.grantSettings,
          grantBilling: key === "grantBilling" ? value : member.grantBilling,
        }),
      () => toast.success("Permisos actualizados.")
    );
  };
  const turnero = publicBookingLabel(member);

  const transfer = () =>
    run(
      "transfer",
      () => platformTransferOwnership(ref),
      () => toast.success(`${who} es ahora ${label("OWNER")} del consultorio.`),
      () => setTransferring(false)
    );

  return (
    <li style={ROW_STYLE} data-member={member.membershipId}>
      <div style={{ flex: "1 1 200px", minWidth: 0, opacity: suspended ? 0.65 : 1 }}>
        <div style={{ fontSize: 14, fontWeight: 600, display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <span style={{ overflowWrap: "anywhere" }}>{who}</span>
          {isOwner && <Tag tone="lime">{platformMemberRoleLabel(member, vertical)}</Tag>}
          {isCoOwner(member) && (
            <span data-co-owner-badge style={{ display: "inline-flex" }}>
              <Tag>{CO_OWNER_LABEL}</Tag>
            </span>
          )}
          {suspended ? <Tag tone="soft">Suspendido</Tag> : null}
          {!member.joinedAt && <Tag tone="soft">Sin aceptar</Tag>}
        </div>
        <div style={{ fontSize: 12, color: "var(--navy-500)", overflowWrap: "anywhere" }}>{member.email}</div>
        <div style={{ fontSize: 11, color: "var(--navy-500)", marginTop: 2 }}>
          {suspended && member.disabledAt ? `Sin acceso desde el ${formatARDate(member.disabledAt)} · ` : "Activo · "}
          {member.hasAgenda ? "Tiene agenda" : isClinicalRole(member.role) && member.clinical ? "Sin agenda (revisar en Salud)" : "Sin agenda"}
          {turnero ? ` · ${turnero}` : ""}
        </div>
      </div>

      <span title={isOwner ? OWNER_LOCKED_REASON : undefined} style={{ display: "inline-flex", flex: "0 0 auto" }}>
        <select
          value={member.role}
          disabled={!acts.changeRole?.enabled || busy}
          onChange={(e) => changeRole(e.target.value as Exclude<Role, "OWNER">)}
          aria-label={`Rol de ${who}`}
          style={{
            padding: "8px 10px",
            borderRadius: 10,
            border: "1px solid rgba(15,30,51,0.1)",
            background: "rgba(255,255,255,0.7)",
            fontSize: 12.5,
            fontWeight: 600,
            maxWidth: "100%",
          }}
        >
          {/* El dueño muestra su rol (apagado); al resto no se le ofrece OWNER: eso es «Transferir titularidad». */}
          {isOwner && <option value="OWNER">{label("OWNER")}</option>}
          {ASSIGNABLE_ROLES.map((r) => (
            <option key={r} value={r}>
              {label(r)}
            </option>
          ))}
        </select>
      </span>

      <div style={{ display: "flex", gap: "4px 12px", flexWrap: "wrap", flex: "1 1 100%", justifyContent: "flex-end" }}>
        <RowAction state={acts.transfer} label="Transferir titularidad" onClick={() => setTransferring(true)} busy={busy} />
        <RowAction state={acts.passwordReset} label="Mandar link para cambiar la contraseña" onClick={sendReset} busy={busy} working={save.isBusy("reset") ? "Mandando…" : null} />
        <RowAction state={acts.reactivate} label="Reactivar" onClick={reactivate} busy={busy} working={save.isBusy("reactivate") ? "Reactivando…" : null} />
        <RowAction state={acts.suspend} label="Suspender" onClick={suspend} danger busy={busy} working={save.isBusy("suspend") ? "Suspendiendo…" : null} />
        <RowAction state={acts.remove} label="Archivar" onClick={remove} danger busy={busy} working={save.isBusy("remove") ? "Archivando…" : null} />
      </div>
      {isOwner && (
        <label data-attends style={PLATFORM_CHECK}>
          <input type="checkbox" checked={attends} disabled={busy} onChange={setAttends} style={CHECK_INPUT} />
          Atiende pacientes
        </label>
      )}
      {!isOwner && (
        <fieldset data-grants disabled={busy} style={{ border: "none", margin: 0, padding: 0, display: "flex", flexWrap: "wrap", gap: "4px 18px", flex: "1 1 100%" }}>
          <legend style={{ fontSize: 11, fontWeight: 700, color: "var(--navy-500)", padding: 0 }}>Permisos</legend>
          <label style={PLATFORM_CHECK}>
            <input
              type="checkbox"
              checked={member.grantSettings}
              onChange={(e) => setGrant("grantSettings", e.target.checked)}
              style={CHECK_INPUT}
            />
            Puede cambiar la Configuración
          </label>
          <label style={PLATFORM_CHECK}>
            <input
              type="checkbox"
              checked={member.grantBilling}
              onChange={(e) => setGrant("grantBilling", e.target.checked)}
              style={CHECK_INPUT}
            />
            Puede ver y cambiar el plan y los pagos
          </label>
        </fieldset>
      )}
      {isOwner && (
        <div style={{ flex: "1 1 100%", fontSize: 11.5, color: "var(--navy-500)" }}>
          Para cambiarle el rol, suspenderlo o archivarlo, primero transferí la titularidad a otra persona del equipo.
        </div>
      )}
      {/* BO-Z C5: el porqué de lo apagado, visible (antes solo en el tooltip). */}
      {disabledReasons(acts, isOwner).map((r) => (
        <div key={r} data-disabled-reason style={{ flex: "1 1 100%", fontSize: 11.5, color: "var(--navy-500)", lineHeight: 1.4 }}>
          {r}
        </div>
      ))}

      {transferring && (
        <TransferOwnershipDialog
          member={member}
          currentOwner={owner}
          vertical={vertical}
          pending={save.isBusy("transfer")}
          onCancel={() => setTransferring(false)}
          onConfirm={transfer}
        />
      )}
    </li>
  );
}

export function InvitationItem({
  tenantId,
  invite,
  vertical,
}: {
  tenantId: string;
  invite: PlatformTeamInvitationRow;
  vertical: TenantVertical;
}) {
  const confirm = useConfirm();
  // CF5-Y: por el hook (envuelve con `runPlatform`); antes un throw adentro de la transition async tiraba la pantalla al
  // error boundary. Re-render: (a) las actions revalidan `/plataforma` y la invitación llega actualizada por props.
  const save = usePlatformSave();
  const busy = save.busy;
  const [linkResult, setLinkResult] = useState<InvitationSendResult | null>(null);
  const ref = { tenantId, invitationId: invite.id };
  const expired = invite.status === "expired";
  const mail = emailStatusLabel(invite.lastEmailStatus);
  const mailColor = mail.tone === "ok" ? "var(--navy-500)" : mail.tone === "warn" ? "var(--warn-fg)" : "var(--danger-fg)";

  const resend = async () => {
    const ok = await confirm({
      title: `¿Reenviar la invitación a ${invite.email}?`,
      message: expired
        ? "Estaba vencida: se reabre por otros 7 días y le llega un mail nuevo. Si es para un profesional, ocupa un lugar del cupo."
        : "Le llega otro mail con el link. El que ya tenía sigue valiendo.",
      confirmLabel: "Reenviar",
    });
    if (!ok) return;
    const o = await save.run(() => platformResendInvitation(ref), {
      key: "resend",
      errorTitle: "No se pudo reenviar",
      success: (d) => (d.emailSent ? inviteEmailStatusCopy(d.emailStatus, d.emailReason).text : null),
    });
    // El mail no salió: se muestra el link para pasarlo a mano.
    if (o.kind === "ok" && !o.data.emailSent) setLinkResult(o.data);
  };

  const revoke = async () => {
    const ok = await confirm({
      title: `¿Anular la invitación a ${invite.email}?`,
      message: "El link deja de funcionar. Si después hay que sumarlo, se lo invita de nuevo.",
      confirmLabel: "Anular",
      tone: "danger",
    });
    if (!ok) return;
    await save.run(() => platformRevokeInvitation(ref), {
      key: "revoke",
      errorTitle: "No se pudo anular",
      success: "Invitación anulada.",
    });
  };

  return (
    <li style={ROW_STYLE} data-invitation={invite.id}>
      <div style={{ flex: "1 1 200px", minWidth: 0 }}>
        <div style={{ fontSize: 13.5, fontWeight: 600, display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          <span style={{ overflowWrap: "anywhere" }}>
            {invite.firstName} {invite.lastName}
          </span>
          <Tag tone={expired ? "soft" : "sky"}>{invitationStatusLabel(invite)}</Tag>
          <Tag tone="soft">{roleLabel(invite.role, vertical)}</Tag>
        </div>
        <div style={{ fontSize: 12, color: "var(--navy-500)", overflowWrap: "anywhere" }}>{invite.email}</div>
        <div style={{ fontSize: 11, marginTop: 2, color: "var(--navy-500)" }}>
          {invite.lastSentAt ? `Último envío: ${formatARDateTime(invite.lastSentAt)}` : "Sin envíos"}
          {invite.sendCount > 1 ? ` · ${invite.sendCount} envíos` : ""}
          {" · "}
          <span style={{ color: mailColor }}>{mail.text}</span>
          {" · "}
          <span style={{ color: expired ? "var(--danger-fg)" : "var(--navy-500)" }}>
            {expired ? "Venció el " : "Vence el "}
            {formatARDate(invite.expiresAt)}
          </span>
        </div>
      </div>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", justifyContent: "flex-end", flex: "0 0 auto" }}>
        <button type="button" onClick={() => void resend()} disabled={busy} aria-busy={save.isBusy("resend") || undefined} style={LINK_BTN}>
          {save.isBusy("resend") ? "Reenviando…" : "Reenviar"}
        </button>
        <button
          type="button"
          onClick={() => void revoke()}
          disabled={busy}
          aria-busy={save.isBusy("revoke") || undefined}
          style={{ ...LINK_BTN, color: "var(--danger-fg)" }}
        >
          {save.isBusy("revoke") ? "Anulando…" : "Anular"}
        </button>
      </div>
      {linkResult && (
        <Modal onClose={() => setLinkResult(null)} title="Invitación reenviada" width={520}>
          <InviteResultNotice result={linkResult} />
          <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 12 }}>
            <Button variant="ghost" onClick={() => setLinkResult(null)}>
              Cerrar
            </Button>
          </div>
        </Modal>
      )}
    </li>
  );
}

/**
 * CF6a RM-U (C-RM5) · fila del card «Archivados»: nombre, rol, email y «Archivado el … por …». «Restaurar» pregunta
 * con `useConfirm` ANTES de `save.run` (nunca adentro de la transition) y corre por `usePlatformSave` (re-verificación de
 * Plataforma, «Restaurando…», sin doble clic, error del server tal cual en el toast). El CAS es el `archivedAt` de la
 * fila que se vio: si cambió en el medio, el server contesta «cambió mientras mirabas». Si no se puede (cuenta
 * deshabilitada o cupo lleno), el motivo VISIBLE va en lugar del botón. Al volver OK, la action revalida `/plataforma` y
 * la fila sale del card y aparece en Miembros por props.
 */
export function ArchivedMemberItem({
  tenantId,
  row,
  vertical,
}: {
  tenantId: string;
  row: PlatformTeamArchivedRow;
  vertical: TenantVertical;
}) {
  const confirm = useConfirm();
  const save = usePlatformSave();
  const who = memberDisplayName(row);
  const role = archivedRoleLabel(row, vertical);
  const state = archivedRestoreState(row);

  const restore = async () => {
    const ok = await confirm(restoreMemberConfirm(who, role));
    if (!ok) return;
    await save.run(() => platformRestoreMember(restoreMemberInput(tenantId, row)), {
      key: "restore",
      errorTitle: "No se pudo restaurar",
      success: `${who} volvió al equipo.`,
    });
  };

  return (
    <li style={ROW_STYLE} data-archived-member={row.membershipId}>
      <div style={{ flex: "1 1 200px", minWidth: 0 }}>
        <div style={{ fontSize: 13.5, fontWeight: 600, display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          <span style={{ overflowWrap: "anywhere" }}>{who}</span>
          <Tag tone="soft">{role}</Tag>
        </div>
        <div style={{ fontSize: 12, color: "var(--navy-500)", overflowWrap: "anywhere" }}>{row.email}</div>
        <div style={{ fontSize: 11, marginTop: 2, color: "var(--navy-500)" }}>{archivedMemberLine(row)}</div>
      </div>
      {state.kind === "restore" ? (
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", justifyContent: "flex-end", flex: "0 0 auto" }}>
          <button
            type="button"
            onClick={() => void restore()}
            disabled={save.busy}
            aria-busy={save.isBusy("restore") || undefined}
            // ZB-11 (CF6a): 44 px de alto (PWA en celular); el `LINK_BTN` solo medía ~22. Solo este botón: es la única
            // acción de la fila.
            style={{ ...LINK_BTN, minHeight: 44, display: "inline-flex", alignItems: "center" }}
          >
            {save.isBusy("restore") ? "Restaurando…" : "Restaurar"}
          </button>
        </div>
      ) : (
        <div data-restore-blocked style={{ flex: "1 1 100%", fontSize: 11.5, color: "var(--navy-500)", lineHeight: 1.4 }}>
          {state.reason}
        </div>
      )}
    </li>
  );
}
