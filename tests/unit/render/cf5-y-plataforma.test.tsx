import { describe, it, expect, vi } from "vitest";
// El provider de Plataforma / `useSaveAction` arrastran el challenge diferido de la 2FA (`lib/two-factor`, "use server").
vi.mock("@/lib/two-factor", () => ({ getStepUpOptions: async () => null }));
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [CF5-Y] Plataforma (superadmin) sobre el núcleo del guardado de CF5-A y los links de CF5-B. Render con
 * `renderToStaticMarkup` (sin clics, diseño UX §0 «test runtime caveat»): la lógica nueva (`withPlatformRun`) va pura y
 * el render afirma estados (busy, copy, links). Se mockean las actions (no hay DB en unit), el router, el toast y el
 * confirm; nunca los componentes bajo test.
 */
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
}));
vi.mock("@/lib/exercises-admin", () => ({
  createGlobalExercise: vi.fn(),
  updateGlobalExercise: vi.fn(),
  archiveGlobalExercise: vi.fn(),
  restoreGlobalExercise: vi.fn(),
  hardDeleteGlobalExercise: vi.fn(),
  getGlobalExerciseForAdmin: vi.fn(async () => null),
  upsertExerciseArticle: vi.fn(),
}));
vi.mock("@/lib/exercise-media", () => ({ addExerciseMedia: vi.fn(), reorderExerciseMedia: vi.fn(), deleteExerciseMedia: vi.fn() }));
vi.mock("@/lib/tags-admin", () => ({ ensurePlatformTag: vi.fn(), createTag: vi.fn(), renameTag: vi.fn(), deleteTag: vi.fn() }));
vi.mock("@/lib/catalog-admin", () => ({ refreshCatalogCache: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/plataforma",
}));
vi.mock("@/components/ui/toast", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn(async () => true), useOptionalConfirm: () => vi.fn(async () => true) }));

import { withPlatformRun } from "@/components/plataforma/use-platform-save";
import { REAUTH_CANCELLED, type RunPlatformAction } from "@/components/plataforma/reauth-modal";
import { STEP_UP_CANCELLED } from "@/components/account/step-up-modal";
import { TransferOwnershipForm } from "@/components/plataforma/team/transfer-dialog";
import { InviteDrawerBody } from "@/components/plataforma/team/invite-drawer";
import { ExerciseDrawer } from "@/components/plataforma/exercise-drawer";
import { ImportRunsClient } from "@/components/plataforma/catalog/import-runs-client";
import type { PlatformTeamMemberRow } from "@/lib/invitations-types";

/** `runPlatform` de mentira: corre `fn` (como el provider sin re-verificación) o devuelve el fallo dado. */
const passThrough: RunPlatformAction = async (fn) => fn();
const failing =
  (error: string): RunPlatformAction =>
  async () => ({ ok: false as const, error });

describe("[CF5-Y2] withPlatformRun: el hook del guardado sobre `runPlatform` (re-verificación / step-up)", () => {
  it("corre la action adentro de `runPlatform` y devuelve su resultado tal cual", async () => {
    const seen: string[] = [];
    const run: RunPlatformAction = async (fn) => {
      seen.push("platform");
      return fn();
    };
    const out = await withPlatformRun(run, async () => ({ ok: true as const, data: 7 }))();
    expect(seen).toEqual(["platform"]);
    expect(out).toEqual({ ok: true, data: 7 });
  });

  it("cancelar la re-verificación de Plataforma o el step-up = null (cancelled, sin toast de error)", async () => {
    const fn = async () => ({ ok: true as const, data: 1 });
    expect(await withPlatformRun(failing(REAUTH_CANCELLED), fn)()).toBeNull();
    expect(await withPlatformRun(failing(STEP_UP_CANCELLED), fn)()).toBeNull();
  });

  it("cualquier otro fallo (rate limit, falta la 2FA, error de la action) se muestra", async () => {
    const fn = async () => ({ ok: true as const, data: 1 });
    expect(await withPlatformRun(failing("Demasiados intentos. Probá de nuevo en 30 s."), fn)()).toEqual({
      ok: false,
      error: "Demasiados intentos. Probá de nuevo en 30 s.",
    });
    expect(await withPlatformRun(passThrough, async () => ({ ok: false as const, error: "Ya existe" }))()).toEqual({
      ok: false,
      error: "Ya existe",
    });
  });

  it("`null` de la action (un confirm cancelado adentro) sigue siendo null", async () => {
    expect(await withPlatformRun(passThrough, async () => null)()).toBeNull();
  });
});

const at = new Date("2026-09-01T15:00:00Z");
const member = (over: Partial<PlatformTeamMemberRow> = {}): PlatformTeamMemberRow => ({
  membershipId: "m2",
  userId: "u2",
  fullName: "Bruno Kine",
  email: "bruno@movare.test",
  role: "PRACTITIONER",
  joinedAt: at,
  disabledAt: null,
  hasAgenda: true,
  clinical: true,
  grantSettings: false,
  grantBilling: false,
  publicBookingEnabled: true,
  ...over,
});

describe("[CF5-Y3] botones que guardan dicen que están guardando (busy + aria-busy)", () => {
  it("Transferir titularidad en vuelo: «Transfiriendo…» con aria-busy", () => {
    const html = renderToStaticMarkup(
      <TransferOwnershipForm
        member={member()}
        currentOwner={member({ membershipId: "m1", role: "OWNER", fullName: "Ana Dueña" })}
        vertical="GENERAL"
        typed="bruno@movare.test"
        onTypedChange={() => {}}
        pending
        onCancel={() => {}}
        onConfirm={() => {}}
      />
    );
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*aria-busy="true"[^>]*>Transfiriendo…<\/button>/);
  });

  it("Transferir titularidad en reposo: sin aria-busy y con su texto", () => {
    const html = renderToStaticMarkup(
      <TransferOwnershipForm
        member={member()}
        currentOwner={member({ membershipId: "m1", role: "OWNER", fullName: "Ana Dueña" })}
        vertical="GENERAL"
        typed=""
        onTypedChange={() => {}}
        pending={false}
        onCancel={() => {}}
        onConfirm={() => {}}
      />
    );
    expect(html).toContain("Transferir titularidad</button>");
    expect(html).not.toContain("aria-busy");
  });

  it("Invitar (por el hook): «Mandar invitación» habilitado y sin aria-busy en reposo", () => {
    const html = renderToStaticMarkup(
      <InviteDrawerBody open onClose={() => {}} tenantId="t1" vertical="GENERAL" seatsFull={false} />
    );
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>Mandar invitación<\/button>/);
    expect(html).not.toContain("aria-busy");
  });

  it("Refrescar catálogo (por el hook): su texto en reposo", () => {
    const html = renderToStaticMarkup(<ImportRunsClient runs={[]} />);
    expect(html).toContain("Refrescar catálogo</button>");
    expect(html).not.toContain("aria-busy");
  });
});

describe("[CF5-Y4] separadores → links (UX §4)", () => {
  it("Nuevo ejercicio: «Creá categorías nuevas en [Tags] de Plataforma», con link y sin «→»", () => {
    const html = renderToStaticMarkup(<ExerciseDrawer mode="create" tagOptions={[]} onClose={() => {}} />);
    expect(html).toMatch(/Creá categorías nuevas en <a[^>]*href="\/plataforma\/tags"[^>]*>Tags<\/a> de Plataforma/);
    expect(html).not.toContain("Plataforma → Tags");
    // Alta: el botón dice «Crear» (no «Guardado ✓», que es solo del modo edición).
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>Crear<\/button>/);
  });
});
