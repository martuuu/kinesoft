/**
 * CF5-U (§32, diseño UX §2/§5) · equipo, pagos y plan.
 * - [CF5-U1] Usuarios: una `key` por acción (el `run` propio de la fila pasó a `useSaveAction` con `stepUp`) y un toast
 *   por acción («Rol actualizado», «Acceso suspendido», «Invitación reenviada»…); la fila dice qué está guardando.
 * - [CF5-U2] Mercado Pago (propio y del consultorio): busy SEPARADO para conectar y desconectar.
 * - [CF5-U3] Cobros online: «Guardar cambios» es un `SaveButton` («Sin cambios» sin cambios, nunca apagado sin texto).
 *
 * vitest corre React estable con `renderToStaticMarkup` (sin clics, diseño §0): la lógica va pura y el render afirma
 * estados. Las fuentes se leen sin comentarios para fijar que cada action corre en `run` con su `key`.
 */
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({
  usePathname: () => "/configuracion",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});
// El challenge del step-up es diferido; el mock corta la cadena `lib/two-factor` → `lib/session` (UIB H-UIB-1).
vi.mock("@/lib/two-factor", () => ({ getStepUpOptions: async () => ({ ok: false, error: "x" }) }));
vi.mock("@/lib/booking-payment-policy", () => ({
  savePaymentPolicy: async () => ({ ok: true, data: { updatedAt: "2026-11-10T12:00:00.000Z" } }),
}));
vi.mock("@/lib/mp-connect-actions", () => ({
  startMpConnect: async () => ({ ok: true, data: { url: "https://auth.example/x" } }),
  disconnectMpAccount: async () => ({ ok: true, data: { cancelledLinks: 0 } }),
  setMpLinksDelegated: async () => ({ ok: true, data: undefined }),
}));
vi.mock("@/lib/practitioner-public", () => ({ setPractitionerPublicBooking: async () => ({ ok: true, data: undefined }) }));
vi.mock("@/lib/invitations", () => ({}));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ToastProvider } from "@/components/ui/toast";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { modulesFor } from "@/lib/tenant-modules";
import { DEFAULT_PAYMENT_POLICY } from "@/lib/booking-payment-policy-types";
import { MP_ACCOUNT_NONE, type MpAccountView, type OnlinePaymentsSettingsView } from "@/lib/mp-connect-types";
import type { TeamMemberRow } from "@/lib/invitations-types";
import {
  TEAM_ACTION_KEYS,
  TEAM_BUSY_TEXT,
  TEAM_TOAST,
  activeTeamAction,
  emailToast,
  suspendNotice,
} from "@/components/configuracion/panels/users-actions-logic";
import { UsersPanel } from "@/components/configuracion/panels/users-panel";
import { MP_BUSY_TEXT, MyMpPanel, mpButtonBusy, ownDisconnectedToast } from "@/components/configuracion/panels/my-mp-panel";
import { ClinicMpAccountCard } from "@/components/configuracion/panels/clinic-mp-account-card";
import { OnlinePaymentsPanel, ONLINE_PAYMENTS_COPY } from "@/components/configuracion/panels/online-payments-panel";
import { SAVE_BUTTON_COPY } from "@/components/ui/save-button";

const ROOT = join(__dirname, "..", "..", "..");
/** Fuente sin líneas de comentario (los `//` y `*` del porqué no cuentan como código). */
const code = (rel: string) =>
  readFileSync(join(ROOT, rel), "utf8")
    .split("\n")
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join("\n");
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/\s+/g, " ");

const KINE = [...modulesFor({ vertical: "GENERAL", plan: "CLINICA", publicBookingEnabled: true, moduleGrants: [], moduleRevokes: [] })];
const wrap = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>
        <TenantModulesProvider modules={KINE} vertical="GENERAL">
          {node}
        </TenantModulesProvider>
      </ConfirmProvider>
    </ToastProvider>
  );

const member = (p: Partial<TeamMemberRow> & Pick<TeamMemberRow, "membershipId" | "fullName" | "role">): TeamMemberRow => ({
  userId: `u-${p.membershipId}`,
  email: `${p.membershipId}@x.test`,
  specialty: null,
  joinedAt: new Date("2026-01-01T12:00:00Z"),
  clinical: p.role === "PRACTITIONER" || p.role === "OWNER",
  grantSettings: false,
  grantBilling: false,
  grantCoOwner: false,
  license: null,
  isYou: false,
  disabledAt: null,
  hasAgenda: p.role === "PRACTITIONER" || p.role === "OWNER",
  practitionerId: null,
  publicBookingEnabled: false,
  lastPasswordResetEmail: null,
  ...p,
} as TeamMemberRow);

describe("[CF5-U1] Usuarios: una key por acción y su toast", () => {
  it("claves únicas, cada una con su texto de «guardando»", () => {
    expect(new Set(TEAM_ACTION_KEYS).size).toBe(TEAM_ACTION_KEYS.length);
    for (const k of TEAM_ACTION_KEYS) expect(TEAM_BUSY_TEXT[k], k).toMatch(/…$/);
  });

  it("copy de los toasts", () => {
    expect(TEAM_TOAST.role).toBe("Rol actualizado");
    expect(TEAM_TOAST.suspend).toBe("Acceso suspendido");
    expect(TEAM_TOAST.reactivate).toBe("Acceso reactivado");
    expect(TEAM_TOAST.resend).toBe("Invitación reenviada");
    expect(TEAM_TOAST.revoke).toBe("Invitación anulada");
    expect(TEAM_TOAST.invite).toBe("Invitación creada");
    expect(TEAM_TOAST.transfer).toBe("Titularidad transferida");
    expect(TEAM_TOAST.grant(true)).toBe("Permiso dado");
    expect(TEAM_TOAST.grant(false)).toBe("Permiso sacado");
    expect(TEAM_TOAST.coOwner("Ana", true)).toBe("Ana ahora es co-titular");
    expect(TEAM_TOAST.coOwner("Ana", false)).toBe("Ana dejó de ser co-titular");
    expect(TEAM_TOAST.remove("Ana")).toBe("Ana ya no está en el equipo");
  });

  it("los mails: toast solo si salió; suspender con turnos futuros deja el aviso en la fila", () => {
    expect(emailToast(true, TEAM_TOAST.resend)).toBe("Invitación reenviada");
    expect(emailToast(false, TEAM_TOAST.resend)).toBeNull();
    expect(suspendNotice(0)).toBeNull();
    expect(suspendNotice(1)).toContain("Tiene 1 turno futuro:");
    expect(suspendNotice(3)).toContain("Tiene 3 turnos futuros:");
  });

  it("`activeTeamAction` = la key que está guardando (solo una)", () => {
    expect(activeTeamAction(() => false)).toBeNull();
    expect(activeTeamAction((k) => k === "suspend")).toBe("suspend");
  });

  it("cada action del equipo corre en `run`/`save.run` con su key (sin `useTransition` ni llamadas peladas)", () => {
    const src = code("components/configuracion/panels/users-panel.tsx");
    expect(src).not.toContain("useTransition");
    expect(src).not.toMatch(/\bstart\(async/);
    expect(src).toMatch(/useSaveAction\(\{ stepUp: true, errorTo: "inline" \}\)/);
    const calls: Record<string, RegExp> = {
      role: /run\("role", \(\) => changeMemberRole\(/,
      attends: /run\("attends", \(\) => setMemberClinical\(/,
      grant: /run\(\s*"grant",\s*\(\) =>\s*setMemberGrants\(/,
      coOwner: /run\("coOwner", \(\) => setMemberCoOwner\(/,
      transfer: /run\("transfer", \(\) => transferOwnership\(/,
      suspend: /run\("suspend", \(\) => suspendMember\(/,
      reactivate: /run\("reactivate", \(\) => reactivateMember\(/,
      reset: /run\("reset", \(\) => sendMemberPasswordReset\(/,
      // BC4 W3 (ARC-U-CONF): «Quitar del equipo» archiva (`archiveMember`, toast con [Deshacer]); la key sigue "remove".
      remove: /save\.run\(\(\) => archiveMember\(member\.membershipId\), \{\s*key: "remove"/,
      resend: /run\("resend", \(\) => resendInvitation\(/,
      regen: /run\("regen", \(\) => regenerateInvitationUrl\(/,
      revoke: /save\.run\(\(\) => revokeInvitation\([^)]*\), \{ key: "revoke"/,
      invite: /key: "invite", success: TEAM_TOAST\.invite/,
    };
    for (const k of TEAM_ACTION_KEYS) expect(src, k).toMatch(calls[k]);
    for (const fn of ["changeMemberRole", "suspendMember", "archiveMember", "createInvitation", "revokeInvitation"]) {
      expect(src, fn).not.toMatch(new RegExp(`await\\s+${fn}\\(`));
    }
  });

  it("render: la región de estado de la fila está montada (vacía y oculta sin nada que decir)", () => {
    const html = wrap(
      <UsersPanel
        team={[
          member({ membershipId: "own", fullName: "Titular Uno", role: "OWNER", isYou: true }),
          member({ membershipId: "kin", fullName: "Kine Dos", role: "PRACTITIONER" }),
        ]}
        pending={[]}
        viewerRole="OWNER"
      />
    );
    expect(html.match(/data-row-status="true"/g)?.length).toBe(2);
    expect(html).toMatch(/role="status" data-row-status="true" class="k-sr-only"/);
    // Nada en «guardando»: ningún texto de busy en la pantalla.
    for (const t of Object.values(TEAM_BUSY_TEXT)) expect(text(html)).not.toContain(t);
  });
});

describe("[CF5-U2] Mercado Pago: busy separado para conectar y desconectar", () => {
  const none = { confirming: false, navigating: false };
  it("conectar: desde el clic y mientras el navegador se va; desconectar no lo prende", () => {
    expect(mpButtonBusy("connect", { ...none, isBusy: (k) => k === "connect" })).toBe(true);
    expect(mpButtonBusy("disconnect", { ...none, isBusy: (k) => k === "connect" })).toBe(false);
    expect(mpButtonBusy("connect", { ...none, navigating: true, isBusy: () => false })).toBe(true);
  });

  it("desconectar: solo DESPUÉS de confirmar (con el diálogo abierto no dice «Desconectando…»)", () => {
    expect(mpButtonBusy("disconnect", { ...none, confirming: true, isBusy: (k) => k === "disconnect" })).toBe(false);
    expect(mpButtonBusy("disconnect", { ...none, isBusy: (k) => k === "disconnect" })).toBe(true);
    expect(mpButtonBusy("connect", { ...none, isBusy: (k) => k === "disconnect" })).toBe(false);
  });

  it("copy y toast al desconectar la propia", () => {
    expect(MP_BUSY_TEXT).toEqual({ connect: "Conectando…", disconnect: "Desconectando…" });
    expect(ownDisconnectedToast(0)).toBe("Desconectaste tu Mercado Pago.");
    expect(ownDisconnectedToast(1)).toBe("Desconectaste tu Mercado Pago. Se anuló 1 link de pago activo.");
    expect(ownDisconnectedToast(2)).toBe("Desconectaste tu Mercado Pago. Se anularon 2 links de pago activos.");
  });

  it("las dos cards usan una key por botón (y ningún `pending` compartido con `setPending`)", () => {
    for (const f of ["my-mp-panel.tsx", "clinic-mp-account-card.tsx"]) {
      const src = code(`components/configuracion/panels/${f}`);
      expect(src, f).toMatch(/busy=\{busyOf\("connect"\)\}/);
      expect(src, f).toMatch(/busy=\{busyOf\("disconnect"\)\}/);
      expect(src, f).toMatch(/key: "connect"/);
      expect(src, f).toMatch(/key: "disconnect"/);
      expect(src, f).not.toContain("setPending");
    }
  });

  it("render: en reposo ningún botón de Mercado Pago está en «…»", () => {
    const ACTIVE: MpAccountView = { ...MP_ACCOUNT_NONE, status: "REAUTH_REQUIRED", nickname: "KINE", connectedAt: "2026-10-20T13:00:00.000Z" };
    const html = wrap(
      <>
        <MyMpPanel account={ACTIVE} mpReturn={null} />
        <ClinicMpAccountCard account={ACTIVE} canManage mpReturn={null} />
      </>
    );
    expect(text(html)).toContain("Reconectar Mercado Pago");
    expect(text(html)).toContain("Desconectar");
    expect(html).not.toContain('aria-busy="true"');
    expect(text(html)).not.toContain(MP_BUSY_TEXT.connect);
    expect(text(html)).not.toContain(MP_BUSY_TEXT.disconnect);
  });
});

describe("[CF5-U3] Cobros online: «Sin cambios»", () => {
  const settings: OnlinePaymentsSettingsView = {
    policy: { ...DEFAULT_PAYMENT_POLICY },
    policyUpdatedAt: null,
    connectMode: "fake",
    publicBookingEnabled: true,
    clinicAccount: MP_ACCOUNT_NONE,
    canManageClinicAccount: true,
    practitioners: [],
    withoutMpCount: 0,
    particularCopagoCents: 1_500_000,
  };

  it("sin cambios el botón dice «Sin cambios» (aria-disabled, no el disabled nativo) y no «Guardar cambios»", () => {
    const html = wrap(<OnlinePaymentsPanel settings={settings} previewServicePriceCents={null} mpReturn={null} />);
    const btn = html.match(/<button[^>]*data-testid="online-payments-save"[^>]*>[^<]*<\/button>/)?.[0] ?? "";
    expect(btn).toContain(`>${SAVE_BUTTON_COPY.noChanges}<`);
    expect(btn).toContain('aria-disabled="true"');
    expect(btn).toContain('data-save-state="clean"');
    expect(btn).not.toMatch(/\sdisabled=""/);
    expect(text(html)).not.toContain(ONLINE_PAYMENTS_COPY.save);
  });

  it("el guardado pasa por `useSaveAction` con `SaveButton` y sin toast (editor en línea, §1d)", () => {
    const src = code("components/configuracion/panels/online-payments-panel.tsx");
    expect(src).toMatch(/saveAction\.run\(\(\) => savePaymentPolicy\(next, expected\), \{ key: "policy" \}\)/);
    expect(src).toMatch(/<SaveButton[\s\S]*?justSaved=\{saveAction\.justSaved\("policy"\)\}/);
    expect(src).not.toContain("toast.success");
    expect(src).not.toContain("useTransition");
  });
});
