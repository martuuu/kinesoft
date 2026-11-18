import { describe, it, expect, vi } from "vitest";
// PL-Z (a2#4): el provider de Plataforma monta el `StepUpProvider`, que trae la server action `getStepUpOptions`.
vi.mock("@/lib/two-factor", () => ({ getStepUpOptions: async () => ({ ok: false, error: "x" }) }));
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [CF6-SUP-USR] CF6c W3 (SUP-UI-USR) · C-SUP11 (parte de Usuarios) + C-SUP10: en Plataforma › Usuarios, el bloque
 * «Archivar cuenta del portal» que llama a `archivePortalAccount` (`lib/platform-users.ts`, clave `user.disable`, high).
 *  - solo para cuentas de paciente del portal sin archivar (equipo y superadmin no lo ven: el núcleo los rechaza igual);
 *  - `useConfirm` ANTES de la action (molde «Restaurar cuenta»), con el copy de lo que pasa y cómo se deshace;
 *  - el error del server queda visible en el bloque (inline, `role="alert"`);
 *  - después de archivar, la ficha muestra el bloque de BC4 «Cuenta archivada» con «Restaurar cuenta» (QA C.7 (11)).
 * Sin jsdom (como el resto de `tests/unit/render`): `renderToStaticMarkup` con props reales del componente, y la parte
 * async con la helper exportada sobre el núcleo REAL del guardado (`runSave`). Se mockean las actions, el router, el
 * toast y el confirm; nunca los componentes bajo test.
 */
const actions = vi.hoisted(() => ({
  sendPlatformAccessLink: vi.fn(),
  setPlatformUserDisabled: vi.fn(),
  setPlatformSuperadmin: vi.fn(),
  repairSyncProfileEmail: vi.fn(),
  resetPlatformUserTwoFactor: vi.fn(),
  restorePortalAccount: vi.fn(),
  archivePortalAccount: vi.fn(),
}));
vi.mock("@/lib/platform-users", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/components/ui/toast", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn(async () => true), useOptionalConfirm: () => vi.fn(async () => true) }));

import * as userActions from "@/components/plataforma/users/user-actions";
import * as usersLogic from "@/components/plataforma/users/users-logic";
import { createSaveGate, runSave, type SaveEffects, type SaveOptions, type Saveable } from "@/lib/save-action-core";
import type { PlatformUserDetail } from "@/lib/platform-health-logic";
import type { PlatformAccountArchive } from "@/lib/platform-users-read";

// Acceso laxo: los exports nuevos no existen antes del cambio (it.fails) y tsc tiene que cerrar igual.
const UA = userActions as unknown as Record<string, unknown>;
const UL = usersLogic as unknown as Record<string, unknown>;
type UserActionsProps = { user: PlatformUserDetail; actorId: string; archive?: PlatformAccountArchive | null };
const UserActions = userActions.UserActions as unknown as (p: UserActionsProps) => JSX.Element;

type ConfirmOpts = { title: string; message: string; confirmLabel: string; tone?: string };
type RunFn = <T>(fn: () => Promise<Saveable<T> | null>, o?: SaveOptions<T>) => Promise<unknown>;
type Flow = (a: { confirm: (o: ConfirmOpts) => Promise<boolean>; run: RunFn; userId: string; disabled: boolean }) => Promise<unknown>;

const patient = (over: Partial<PlatformUserDetail> = {}): PlatformUserDetail => ({
  id: "u9",
  email: "paciente@x.com",
  fullName: "Paula Paciente",
  kind: "portal",
  isPlatformAdmin: false,
  disabled: false,
  disabledAt: null,
  disabledReason: null,
  createdAt: "2026-09-01T15:00:00.000Z",
  memberships: [],
  portalLinkCount: 2,
  auth: { status: "ok", email: "paciente@x.com", emailConfirmed: true, lastSignInAt: null, banned: false, emailMismatch: false },
  ...over,
});

const teamMembership = {
  membershipId: "m1",
  tenantId: "t1",
  tenantName: "Movare",
  tenantSlug: "movare",
  tenantStatus: "ACTIVE",
  tenantVertical: "KINESIOLOGY",
  role: "PRACTITIONER",
  clinical: true,
  accepted: true,
  suspended: false,
  hasPractitioner: true,
} as unknown as PlatformUserDetail["memberships"][number];

const BLOCK_TITLE = "Archivar cuenta del portal";
const ARCHIVE_BUTTON = /<button[^>]*(?<!disabled="")>Archivar cuenta<\/button>/;

const src = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

/** El `save.run` de `usePlatformSave` sin React: el núcleo real (`runSave`) con efectos que se registran. */
function fakeSave() {
  const gate = createSaveGate();
  const log = { inline: [] as (string | null)[], toastError: [] as string[], toastSuccess: [] as string[] };
  const fx: SaveEffects = {
    toast: {
      success: (t: string) => log.toastSuccess.push(t),
      error: (t: string, o?: { description?: string }) => log.toastError.push(`${t} · ${o?.description ?? ""}`),
    },
    setInline: (e) => void log.inline.push(e),
    report: () => {},
  };
  const run: RunFn = (fn, o) => runSave(gate, fn, o ?? {}, fx);
  return { run, log };
}

describe("[CF6-SUP-USR] Plataforma › Usuarios · «Archivar cuenta del portal»", () => {
  it("[CF6-SUP-USR1] cuenta de paciente del portal sin archivar: el bloque con [Archivar cuenta] habilitado", () => {
    for (const user of [patient(), patient({ disabled: true, disabledAt: "2026-11-10T15:00:00.000Z", disabledReason: "abuso" })]) {
      const html = renderToStaticMarkup(<UserActions user={user} actorId="admin" archive={null} />);
      expect(html).toContain(BLOCK_TITLE);
      expect(html).toMatch(ARCHIVE_BUTTON);
      // PHI: ni el nombre de la persona ni de qué consultorio son sus fichas.
      expect(html).not.toContain("Paula Paciente");
    }
    // Una cuenta del portal que se quedó sin fichas vinculadas («Sin acceso») tampoco es del equipo: el núcleo la acepta.
    const orphan = renderToStaticMarkup(<UserActions user={patient({ kind: "orphan", portalLinkCount: 0 })} actorId="admin" />);
    expect(orphan).toContain(BLOCK_TITLE);
  });

  it("[CF6-SUP-USR2] equipo, superadmin, la propia cuenta y la cuenta ya archivada no lo ven", () => {
    const team = patient({ kind: "team", memberships: [teamMembership], portalLinkCount: 1 });
    const admin = patient({ kind: "team", isPlatformAdmin: true, portalLinkCount: 0 });
    for (const user of [team, admin]) {
      const html = renderToStaticMarkup(<UserActions user={user} actorId="admin" />);
      expect(html).not.toContain(BLOCK_TITLE);
      expect(html).not.toMatch(ARCHIVE_BUTTON);
    }
    const self = renderToStaticMarkup(<UserActions user={patient({ id: "admin" })} actorId="admin" />);
    expect(self).not.toContain(BLOCK_TITLE);

    const can = UL.canOfferPortalArchive as (u: PlatformUserDetail, o: { archived: boolean; isSelf: boolean }) => boolean;
    expect(typeof can).toBe("function");
    expect(can(patient(), { archived: false, isSelf: false })).toBe(true);
    expect(can(patient({ kind: "orphan", portalLinkCount: 0 }), { archived: false, isSelf: false })).toBe(true);
    expect(can(patient(), { archived: true, isSelf: false })).toBe(false);
    expect(can(patient(), { archived: false, isSelf: true })).toBe(false);
    expect(can(team, { archived: false, isSelf: false })).toBe(false);
    expect(can(admin, { archived: false, isSelf: false })).toBe(false);
    // Defensa: una membresía (aunque el `kind` viniera mal) o el flag de superadmin cortan igual que el núcleo.
    expect(can(patient({ memberships: [teamMembership] }), { archived: false, isSelf: false })).toBe(false);
    expect(can(patient({ isPlatformAdmin: true }), { archived: false, isSelf: false })).toBe(false);
  });

  it("[CF6-SUP-USR3] ida y vuelta: archivada, la ficha muestra «Cuenta archivada · Restaurar cuenta» (BC4) y no el bloque", () => {
    const archive: PlatformAccountArchive = { archivedAt: "2026-11-18T13:00:00.000Z", reason: "platform", unlinkedCount: 2 };
    const html = renderToStaticMarkup(
      <UserActions user={patient({ disabled: true, disabledReason: "platform_account_archived" })} actorId="admin" archive={archive} />
    );
    expect(html).not.toContain(BLOCK_TITLE);
    expect(html).toContain("Cuenta archivada");
    expect(html).toContain("La archivó Plataforma");
    expect(html).toMatch(/<button[^>]*(?<!disabled="")>Restaurar cuenta<\/button>/);
  });

  it("[CF6-SUP-USR4] confirmación ANTES de la action; cancelar no llama al server", async () => {
    const flow = UA.archivePortalAccountWithConfirm as Flow;
    expect(typeof flow).toBe("function");
    const order: string[] = [];
    actions.archivePortalAccount.mockReset();
    actions.archivePortalAccount.mockImplementation(async () => {
      order.push("action");
      return { ok: true, data: { unlinked: 2 } };
    });

    const cancel = vi.fn(async () => {
      order.push("confirm");
      return false;
    });
    const s1 = fakeSave();
    await flow({ confirm: cancel, run: s1.run, userId: "u9", disabled: false });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(actions.archivePortalAccount).not.toHaveBeenCalled();
    expect(order).toEqual(["confirm"]);

    order.length = 0;
    const accept = vi.fn(async () => {
      order.push("confirm");
      return true;
    });
    const s2 = fakeSave();
    await flow({ confirm: accept, run: s2.run, userId: "u9", disabled: false });
    expect(order).toEqual(["confirm", "action"]);
    expect(actions.archivePortalAccount).toHaveBeenCalledWith({ userId: "u9" });
    expect(s2.log.toastSuccess).toEqual(["Cuenta archivada"]);

    // Estático: en el componente el confirm va antes de `save.run` (nunca adentro de la transition).
    const s = src("components/plataforma/users/user-actions.tsx");
    const fn = s.slice(s.indexOf("export async function archivePortalAccountWithConfirm"));
    expect(fn.indexOf("await confirm(")).toBeGreaterThan(-1);
    expect(fn.indexOf("await confirm(")).toBeLessThan(fn.indexOf("run("));
    expect(s.slice(s.indexOf("function PortalArchiveAction"))).toContain("usePlatformSave()");
  });

  it("[CF6-SUP-USR5] el confirm explica qué pasa, el mail y cómo se deshace (y avisa si ya estaba deshabilitada)", () => {
    const confirmOf = UL.portalArchiveConfirm as (disabled: boolean) => ConfirmOpts;
    expect(typeof confirmOf).toBe("function");
    const c = confirmOf(false);
    expect(c.title).toBe("¿Archivar la cuenta del portal?");
    expect(c.confirmLabel).toBe("Archivar cuenta");
    expect(c.tone).toBe("danger");
    for (const piece of ["portal", "desvinculan sus fichas", "dispositivos", "«Dimos de baja tu cuenta a tu pedido»", "«Restaurar cuenta»"]) {
      expect(c.message).toContain(piece);
    }
    expect(c.message).not.toContain("habilitada");
    // SUP-ARCH-H2: restaurar una cuenta que Plataforma ya había deshabilitado la deja habilitada.
    expect(confirmOf(true).message).toContain("Ya está deshabilitada: si después la restaurás, queda habilitada.");

    const toast = UL.portalArchiveToast as (d: { unlinked: number }) => { title: string; description: string };
    expect(toast({ unlinked: 0 })).toEqual({ title: "Cuenta archivada", description: "No tenía fichas vinculadas al portal." });
    expect(toast({ unlinked: 1 }).description).toBe("Se desvinculó 1 ficha del portal.");
    expect(toast({ unlinked: 3 }).description).toBe("Se desvincularon 3 fichas del portal.");
  });

  it("[CF6-SUP-USR6] el error del server queda visible en el bloque (inline, role=alert)", async () => {
    const flow = UA.archivePortalAccountWithConfirm as Flow;
    expect(typeof flow).toBe("function");
    const staff = "Esta cuenta también es del equipo de un consultorio o de Plataforma: no se archiva como cuenta del portal.";
    actions.archivePortalAccount.mockReset();
    actions.archivePortalAccount.mockResolvedValue({ ok: false, error: staff });
    const s = fakeSave();
    const out = (await flow({ confirm: async () => true, run: s.run, userId: "u9", disabled: false })) as { kind: string; error?: string };
    expect(out).toEqual({ kind: "rejected", error: staff });
    // El último `setInline` es el error del server (el primero limpia el anterior); sin toast duplicado.
    expect(s.log.inline.at(-1)).toBe(staff);
    expect(s.log.toastError).toEqual([]);

    const Block = UA.PortalArchiveBlock as (p: { busy: boolean; pending: boolean; error: string | null; onArchive: () => void }) => JSX.Element;
    expect(typeof Block).toBe("function");
    const html = renderToStaticMarkup(<Block busy={false} pending={false} error={staff} onArchive={() => {}} />);
    expect(html).toMatch(new RegExp(`role="alert"[^>]*>${staff.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}<`));
    const idle = renderToStaticMarkup(<Block busy={false} pending={false} error={null} onArchive={() => {}} />);
    expect(idle).not.toContain('role="alert"');
    expect(idle).toMatch(ARCHIVE_BUTTON);
    // En vuelo: apagado y «Archivando…».
    const busy = renderToStaticMarkup(<Block busy pending error={null} onArchive={() => {}} />);
    expect(busy).toContain("Archivando…");
    expect(busy).not.toMatch(ARCHIVE_BUTTON);
  });
});
