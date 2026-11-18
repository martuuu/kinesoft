import { describe, it, expect, vi } from "vitest";
// PL-Z (a2#4): el provider de Plataforma monta el `StepUpProvider`, que trae la server action `getStepUpOptions`.
vi.mock("@/lib/two-factor", () => ({ getStepUpOptions: async () => ({ ok: false, error: "x" }) }));
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [ARC-U-PLAT] BC4 W3 · Plataforma sin borrados en duro (C-ARC6, C-ARC8, C-ARC11, D-ARC-19):
 *  - el detalle de un usuario con la cuenta del portal archivada muestra «Cuenta archivada» con [Restaurar cuenta]
 *    (`restorePortalAccount`) en lugar de «Habilitar» (que el server rechaza con `ARCHIVE_COPY.accountRestoreFirst`);
 *  - el equipo desde Plataforma dice «Archivar» (`platformRemoveMember` ya archiva desde ARC-TEAM, W2);
 *  - el drawer de ejercicios globales no tiene «Borrar definitivamente» (lo sacó INT-W2; acá queda fijado).
 * Sin jsdom: `renderToStaticMarkup` con props reales. Se mockean las actions, el router, el toast y el confirm; nunca los
 * componentes bajo test.
 */
vi.mock("@/lib/platform-users", () => ({
  sendPlatformAccessLink: vi.fn(),
  setPlatformUserDisabled: vi.fn(),
  setPlatformSuperadmin: vi.fn(),
  repairSyncProfileEmail: vi.fn(),
  resetPlatformUserTwoFactor: vi.fn(),
  restorePortalAccount: vi.fn(),
  // CF6c SUP-UI-USR: `UserActions` importa también «Archivar cuenta del portal».
  archivePortalAccount: vi.fn(),
}));
vi.mock("@/lib/platform-team", () => ({
  platformInviteTeamMember: vi.fn(),
  platformResendInvitation: vi.fn(),
  platformRevokeInvitation: vi.fn(),
  platformChangeMemberRole: vi.fn(),
  platformTransferOwnership: vi.fn(),
  platformSuspendMember: vi.fn(),
  platformReactivateMember: vi.fn(),
  platformRemoveMember: vi.fn(),
  platformSendMemberPasswordReset: vi.fn(),
  platformSetMemberClinical: vi.fn(),
  platformSetMemberGrants: vi.fn(),
  platformRestoreMember: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/components/ui/toast", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn(async () => true), useOptionalConfirm: () => vi.fn(async () => true) }));

import * as userActions from "@/components/plataforma/users/user-actions";
import * as teamPanel from "@/components/plataforma/team/team-panel";
import { archivedRoleLabel, restoreMemberConfirm } from "@/components/plataforma/team/team-logic";
import type { PlatformUserDetail } from "@/lib/platform-health-logic";
import type { PlatformAccountArchive } from "@/lib/platform-users-read";
import type { PlatformTeamArchivedRow, PlatformTeamMemberRow, PlatformTenantTeam } from "@/lib/invitations-types";
import { PLATFORM_RESTORE_MEMBER_USER_DISABLED_MESSAGE } from "@/lib/invitations-types";

// Acceso laxo: los exports nuevos no existen antes del cambio (it.fails) y tsc tiene que cerrar igual.
const UA = userActions as unknown as Record<string, unknown>;
const TP = teamPanel as unknown as Record<string, unknown>;
type UserActionsProps = { user: PlatformUserDetail; actorId: string; archive?: PlatformAccountArchive | null };
const UserActions = userActions.UserActions as unknown as (p: UserActionsProps) => JSX.Element;
const MemberRow = teamPanel.MemberRow;

const patient = (over: Partial<PlatformUserDetail> = {}): PlatformUserDetail => ({
  id: "u9",
  email: "paciente@x.com",
  fullName: "Paula Paciente",
  kind: "portal",
  isPlatformAdmin: false,
  disabled: true,
  disabledAt: "2026-11-10T15:00:00.000Z",
  disabledReason: "portal_account_archived",
  createdAt: "2026-09-01T15:00:00.000Z",
  memberships: [],
  portalLinkCount: 0,
  auth: { status: "ok", email: "paciente@x.com", emailConfirmed: true, lastSignInAt: null, banned: true, emailMismatch: false },
  ...over,
});

const archived = (over: Partial<PlatformAccountArchive> = {}): PlatformAccountArchive => ({
  // 02:30 UTC del 11 = 23:30 del 10 en AR: la fecha tiene que salir en hora AR.
  archivedAt: "2026-11-11T02:30:00.000Z",
  reason: "portal_self",
  unlinkedCount: 2,
  ...over,
});

const at = new Date("2026-09-01T15:00:00Z");
const member = (over: Partial<PlatformTeamMemberRow> = {}): PlatformTeamMemberRow => ({
  membershipId: "m1",
  userId: "u1",
  fullName: "Ana Dueña",
  email: "ana@movare.test",
  role: "OWNER",
  joinedAt: at,
  disabledAt: null,
  hasAgenda: true,
  clinical: true,
  grantSettings: false,
  grantBilling: false,
  publicBookingEnabled: true,
  ...over,
});
const owner = member();
const secretaria = member({
  membershipId: "m2",
  userId: "u2",
  fullName: "Sole Recepción",
  email: "sole@movare.test",
  role: "ASSISTANT",
  hasAgenda: false,
  clinical: false,
  publicBookingEnabled: null,
});

function rowOf(html: string, membershipId: string): string {
  const start = html.indexOf(`data-member="${membershipId}"`);
  expect(start).toBeGreaterThan(-1);
  return html.slice(start, html.indexOf("</li>", start));
}

const src = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

describe("[ARC-U-PLAT] cuenta del paciente archivada en el detalle de Plataforma", () => {
  it("[ARC-U-PLAT1] archivada: «Cuenta archivada» con fecha AR y fichas a re-vincular, [Restaurar cuenta] y sin «Habilitar»", () => {
    const html = renderToStaticMarkup(<UserActions user={patient()} actorId="admin" archive={archived()} />);
    expect(html).toContain("Cuenta archivada");
    expect(html).toContain("La dio de baja desde el portal");
    expect(html).toMatch(/10.*nov.*2026/);
    expect(html).toContain("2 fichas para volver a vincular");
    expect(html).toMatch(/<button[^>]*(?<!disabled="")>Restaurar cuenta<\/button>/);
    expect(html).not.toMatch(/<button[^>]*>Habilitar<\/button>/);
    // PHI: nunca de qué consultorio son las fichas (el DTO tampoco lo trae).
    expect(html).not.toContain("consultorio Movare");
  });

  it("[ARC-U-PLAT2] sin archivo (null o sin la prop): el bloque de siempre, «Habilitar» si está deshabilitado", () => {
    for (const archive of [null, undefined]) {
      const html = renderToStaticMarkup(<UserActions user={patient({ disabledReason: "abuso" })} actorId="admin" archive={archive} />);
      expect(html).not.toContain("Cuenta archivada");
      expect(html).not.toContain("Restaurar cuenta");
      expect(html).toMatch(/<button[^>]*>Habilitar<\/button>/);
    }
  });

  it("[ARC-U-PLAT3] copy del motivo y del conteo (singular, cero, archivada por Plataforma, sin motivo)", () => {
    const hint = UA.accountArchiveHint as (a: PlatformAccountArchive) => string;
    expect(typeof hint).toBe("function");
    expect(hint(archived({ unlinkedCount: 1 }))).toContain("1 ficha para volver a vincular");
    expect(hint(archived({ unlinkedCount: 0 }))).toContain("Sin fichas para volver a vincular");
    expect(hint(archived({ reason: "platform" }))).toContain("La archivó Plataforma");
    expect(hint(archived({ reason: null }))).toMatch(/^Archivada el /);
    for (const r of ["portal_self", "platform", null] as const) expect(hint(archived({ reason: r }))).not.toContain("→");
  });

  it("[ARC-U-PLAT4] toast de restaurar: cuántas se re-vincularon y cuántas no", () => {
    const toast = UA.restoreAccountToast as (d: { relinked: number; skipped: number }) => { title: string; description?: string };
    expect(typeof toast).toBe("function");
    expect(toast({ relinked: 2, skipped: 0 })).toEqual({ title: "Cuenta restaurada", description: "Se volvieron a vincular 2 fichas." });
    expect(toast({ relinked: 1, skipped: 0 }).description).toBe("Se volvió a vincular 1 ficha.");
    expect(toast({ relinked: 0, skipped: 0 }).description).toBe("No había fichas para volver a vincular.");
    const partial = toast({ relinked: 1, skipped: 2 }).description ?? "";
    expect(partial).toContain("Se volvió a vincular 1 ficha.");
    expect(partial).toContain("2 no se pudieron vincular");
  });

  it("[ARC-U-PLAT5] confirm de restaurar antes de correr la action (useConfirm afuera de la transition)", () => {
    const c = UA.RESTORE_ACCOUNT_CONFIRM as { title: string; message: string; confirmLabel: string };
    expect(c.title).toBe("¿Restaurar la cuenta?");
    expect(c.confirmLabel).toBe("Restaurar cuenta");
    expect(c.message).toContain("portal");
    const s = src("components/plataforma/users/user-actions.tsx");
    expect(s).toContain("restorePortalAccount");
    expect(s).toContain("usePlatformSave");
    // El confirm va ANTES de `save.run` (nunca adentro).
    const fn = s.slice(s.indexOf("function AccountArchiveAction"));
    expect(fn.indexOf("await confirm(")).toBeGreaterThan(-1);
    expect(fn.indexOf("await confirm(")).toBeLessThan(fn.indexOf("save.run("));
  });
});

describe("[ARC-U-PLAT] equipo desde Plataforma: Quitar → Archivar", () => {
  it("[ARC-U-PLAT6] miembro común: «Archivar» habilitado y sin «Quitar del equipo»", () => {
    const html = renderToStaticMarkup(
      <ul>
        <MemberRow tenantId="t1" member={secretaria} owner={owner} vertical="KINESIOLOGY" />
      </ul>
    );
    const row = rowOf(html, "m2");
    expect(row).toMatch(/<button type="button"(?![^>]*disabled="")[^>]*>Archivar</);
    expect(row).not.toContain("Quitar del equipo");
  });

  it("[ARC-U-PLAT7] Titular: «Archivar» apagado con el porqué", () => {
    const html = renderToStaticMarkup(
      <ul>
        <MemberRow tenantId="t1" member={owner} owner={owner} vertical="KINESIOLOGY" />
      </ul>
    );
    const row = rowOf(html, "m1");
    expect(row).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Archivar \(no disponible:/);
    expect(row).toContain("suspenderlo o archivarlo");
  });

  it("[ARC-U-PLAT8] confirm de archivar: dónde queda y cómo vuelve", () => {
    const confirmOf = TP.archiveMemberConfirm as (who: string) => { title: string; message: string; confirmLabel: string };
    expect(typeof confirmOf).toBe("function");
    const c = confirmOf("Sole");
    expect(c.title).toBe("¿Archivar a Sole?");
    expect(c.confirmLabel).toBe("Archivar");
    // CF6a RM-U (C-RM5): desde CF6 Plataforma también restaura (card «Archivados» de este panel).
    // CF6d · ZB-12 de CF6a (decisión del 18-nov): nombra las tres vueltas (`[CF6D-UIX2]`, abajo).
    expect(c.message).toContain("Se mueve a Archivados del consultorio. Vuelve si lo restauran ahí,");
    expect(c.message).not.toMatch(/quitar|borrar|eliminar/i);
  });

  it("[CF6D-UIX2] ZB-12: «Vuelve si lo restauran ahí, si lo restaurás desde acá o si lo invitás de nuevo.» (resto igual)", () => {
    const c = (TP.archiveMemberConfirm as (who: string) => { title: string; message: string; confirmLabel: string; tone: string })("Sole");
    expect(c.message).toBe(
      "Deja de tener acceso al consultorio. Se mueve a Archivados del consultorio. Vuelve si lo restauran ahí, si lo restaurás desde acá o si lo invitás de nuevo. Si tiene turnos futuros o pacientes asignados, primero hay que reasignarlos. Si solo hay que cortarle el acceso por un tiempo, usá «Suspender»."
    );
    expect(c).toMatchObject({ title: "¿Archivar a Sole?", confirmLabel: "Archivar", tone: "danger" });
  });
});

describe("[ARC-U-PLAT] ejercicios globales sin borrado definitivo (D-ARC-19)", () => {
  it("[ARC-U-PLAT9] el drawer y la tabla no ofrecen borrar: solo Archivar / Restaurar", () => {
    for (const f of ["components/plataforma/exercise-drawer.tsx", "components/plataforma/exercise-admin-client.tsx"]) {
      const s = src(f);
      expect(s).not.toMatch(/hardDeleteGlobalExercise|Borrar definitivamente|Borrando…/);
      expect(s).toContain("archiveGlobalExercise");
      expect(s).toContain("restoreGlobalExercise");
    }
    expect(src("components/plataforma/exercise-drawer.tsx")).not.toMatch(/\bborrar\b/i);
  });
});

/**
 * [CF6-RM-U] CF6a W2 · card «Archivados» del equipo en Plataforma (C-RM5): debajo de «Invitaciones», solo si hay filas;
 * nombre, rol, email y «Archivado el … por …» en hora AR; «Restaurar» por `usePlatformSave` con `useConfirm` antes, o el
 * motivo visible (cuenta deshabilitada, cupo lleno) en lugar del botón. Render real del panel con props.
 */
describe("[CF6-RM-U] equipo desde Plataforma: card «Archivados» y «Restaurar»", () => {
  const PanelOf = teamPanel.PlatformTeamPanel;
  const archivedRow = (over: Partial<PlatformTeamArchivedRow> = {}): PlatformTeamArchivedRow => ({
    membershipId: "ma1",
    userId: "ua1",
    fullName: "Carla Kine",
    email: "carla@movare.test",
    role: "PRACTITIONER",
    clinical: true,
    // 02:30 UTC del 11 = 23:30 del 10 en AR: la fecha tiene que salir del 10.
    archivedAt: new Date("2026-11-11T02:30:00.000Z"),
    archivedByName: "Súper Admin",
    canRestore: true,
    blockedReason: null,
    pendingInvitation: false,
    ...over,
  });
  const teamOf = (over: Partial<PlatformTenantTeam> = {}): PlatformTenantTeam => ({
    tenantId: "t1",
    members: [owner, secretaria],
    invitations: [
      {
        id: "i1",
        email: "nuevo@movare.test",
        firstName: "Nico",
        lastName: "Nuevo",
        role: "PRACTITIONER",
        status: "pending",
        invitedAt: at,
        expiresAt: new Date("2026-12-08T15:00:00Z"),
        lastSentAt: at,
        sendCount: 1,
        lastEmailStatus: "sent",
      },
    ],
    seats: {
      total: { used: 3, limit: 10, remaining: 7, full: false },
      professional: { used: 2, limit: null, remaining: null, full: false },
      staff: { used: 1, limit: null, remaining: null, full: false },
    },
    archived: [],
    ...over,
  });
  const archivedItemOf = (html: string, membershipId: string): string => {
    const start = html.indexOf(`data-archived-member="${membershipId}"`);
    expect(start).toBeGreaterThan(-1);
    return html.slice(start, html.indexOf("</li>", start));
  };

  it("[CF6-RM-U1] card «Archivados» debajo de «Invitaciones» con nombre, rol, email y «Archivado el … por …» (AR); sin filas no hay card", () => {
    const html = renderToStaticMarkup(
      <PanelOf team={teamOf({ archived: [archivedRow(), archivedRow({ membershipId: "ma2", fullName: null, role: "ASSISTANT", clinical: false, email: "x@movare.test", archivedByName: null })] })} vertical="KINESIOLOGY" />
    );
    const inv = html.indexOf("Invitaciones sin aceptar");
    const card = html.indexOf("data-archived-card");
    expect(inv).toBeGreaterThan(-1);
    expect(card).toBeGreaterThan(inv);
    expect(html.slice(card)).toContain(">Archivados<");
    const row = archivedItemOf(html, "ma1");
    expect(row).toContain("Carla Kine");
    expect(row).toContain(`>${archivedRoleLabel(archivedRow(), "KINESIOLOGY")}<`);
    expect(row).toContain(">Profesional<");
    expect(row).toContain("carla@movare.test");
    expect(row).toContain("Archivado el 10/11/2026 por Súper Admin");
    // Sin «por»: la línea no inventa un nombre ni deja «por» colgando.
    const anon = archivedItemOf(html, "ma2");
    expect(anon).toContain("Archivado el 10/11/2026<");
    expect(anon).not.toContain(" por ");
    // La archivada no se mezcla con Miembros.
    expect(html).not.toContain('data-member="ma1"');

    for (const archived of [[], undefined]) {
      const none = renderToStaticMarkup(<PanelOf team={teamOf({ archived })} vertical="KINESIOLOGY" />);
      expect(none).not.toContain("data-archived-card");
      expect(none).not.toContain("data-archived-member");
    }
  });

  it("[CF6-RM-U2] si no se puede: el motivo VISIBLE en lugar del botón (cuenta deshabilitada, cupo lleno)", () => {
    const seats = "El plan del consultorio tiene 10 lugares y están todos ocupados. Cambiá el plan o el cupo a medida.";
    const html = renderToStaticMarkup(
      <PanelOf
        team={teamOf({
          archived: [
            archivedRow(),
            archivedRow({ membershipId: "mb1", canRestore: false, blockedReason: PLATFORM_RESTORE_MEMBER_USER_DISABLED_MESSAGE }),
            archivedRow({ membershipId: "mb2", canRestore: false, blockedReason: seats }),
          ],
        })}
        vertical="KINESIOLOGY"
      />
    );
    expect(archivedItemOf(html, "ma1")).toMatch(/<button type="button"(?![^>]*disabled="")[^>]*>Restaurar<\/button>/);
    const disabled = archivedItemOf(html, "mb1");
    expect(disabled).toContain(PLATFORM_RESTORE_MEMBER_USER_DISABLED_MESSAGE);
    expect(disabled).not.toContain("Restaurar</button>");
    const full = archivedItemOf(html, "mb2");
    expect(full).toContain(seats);
    expect(full).not.toContain("Restaurar</button>");
  });

  it("[CF6-RM-U3] confirmación literal de C-RM5, con el rol con el que vuelve, y antes de correr la action", () => {
    const c = restoreMemberConfirm("Carla Kine", archivedRoleLabel(archivedRow(), "KINESIOLOGY"));
    expect(c.title).toBe("¿Restaurar a Carla Kine?");
    expect(`${c.title} ${c.message}`).toBe(
      `¿Restaurar a Carla Kine? Vuelve a entrar al consultorio como ${archivedRoleLabel(archivedRow(), "KINESIOLOGY")}, sin permisos delegados. Si tenía una invitación pendiente, se anula.`
    );
    expect(c.confirmLabel).toBe("Restaurar");
    const s = src("components/plataforma/team/team-panel.tsx");
    const fn = s.slice(s.indexOf("export function ArchivedMemberItem"));
    expect(fn.indexOf("await confirm(restoreMemberConfirm(who, role))")).toBeGreaterThan(-1);
    expect(fn.indexOf("await confirm(")).toBeLessThan(fn.indexOf("save.run("));
  });

  it("[CF6-RM-U4] «Restaurar» corre `platformRestoreMember` por `usePlatformSave` con el CAS de la fila", () => {
    const s = src("components/plataforma/team/team-panel.tsx");
    const fn = s.slice(s.indexOf("export function ArchivedMemberItem"));
    expect(fn).toContain("const save = usePlatformSave()");
    expect(fn).toMatch(/save\.run\(\(\) => platformRestoreMember\(restoreMemberInput\(tenantId, row\)\)/);
    expect(fn).toContain('"Restaurando…"');
    // Nunca la action pelada (sin re-verificación de Plataforma ni «Guardando…»).
    expect(fn).not.toMatch(/await platformRestoreMember\(/);
  });
});
