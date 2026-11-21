import { beforeAll, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { existsSync, readFileSync } from "node:fs";

/**
 * GA SET-1D2 (diseño `wip-20/ga-set-design.md` §2.2, C-SET3, C-SET10.1, D-SET-9, D-SET-11): cortes de Cobros, Usuarios y
 * Avisos. Render real (`renderToStaticMarkup`, sin jsdom) de los componentes; se mockean `next/dynamic` (resuelto en
 * `beforeAll`), el router y las server actions (red).
 *   [GA-SET-1D2-1] `politica` («Cancelaciones, seña y ausencias») con y sin cobros online (`settings = null`), en el orden
 *                  final que dejó SET-2C (plazos · seña online · cargo · planes · por profesional; el detalle, en
 *                  `ga-set-2c.test.tsx`); `cobros-online` sin la política;
 *   [GA-SET-1D2-2] `UsersPanel` sin custodia (SET-2E la sacó del todo: su hogar es «Acceso a la historia clínica»);
 *   [GA-SET-1D2-3] Avisos sin eventos no pinta Dispositivos, Instalar, eventos ni el pie; los de hoy, igual;
 *   [GA-SET-1D2-4] ninguna action ni cálculo de plata cambia: los seis paneles importan las mismas server actions que en
 *                  `d5c00fe` y la vista previa de la seña es la misma en `politica` que en la pestaña de siempre.
 */
const { dynamicLoads } = vi.hoisted(() => ({ dynamicLoads: [] as Promise<unknown>[] }));
vi.mock("next/dynamic", () => ({
  default: (loader: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
    let Loaded: React.ComponentType<Record<string, unknown>> | null = null;
    dynamicLoads.push(loader().then((C) => (Loaded = C)));
    return function DynamicMock(props: Record<string, unknown>) {
      return Loaded ? <Loaded {...props} /> : null;
    };
  },
}));
beforeAll(async () => {
  let n = -1;
  while (n !== dynamicLoads.length) {
    n = dynamicLoads.length;
    await Promise.all(dynamicLoads);
  }
});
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
vi.mock("@/lib/portal-settings", () => ({
  savePortalSettings: async () => ({ ok: true, data: undefined }),
  savePlanPaymentMode: async () => ({ ok: true, data: { created: false } }),
}));
vi.mock("@/lib/booking-payment-policy", () => ({
  savePaymentPolicy: async () => ({ ok: true, data: { updatedAt: "2026-11-11T12:00:00.000Z" } }),
}));
vi.mock("@/lib/mp-connect-actions", () => ({
  startMpConnect: async () => ({ ok: true, data: { url: "https://auth.example/x" } }),
  disconnectMpAccount: async () => ({ ok: true, data: { cancelledLinks: 0 } }),
  setMpLinksDelegated: async () => ({ ok: true, data: undefined }),
  getMyMpAccount: async () => null,
}));
vi.mock("@/lib/absence-fee-rules", () => ({
  setAbsenceFeeRule: async () => ({ ok: true, data: { id: "r" } }),
  inheritAbsenceFeeRule: async () => ({ ok: true, data: null }),
}));
vi.mock("@/lib/practitioner-booking-policy", () => ({
  setPractitionerBookingPolicy: async () => ({ ok: true, data: { updatedAt: null } }),
}));
vi.mock("@/lib/two-factor", () => ({ getStepUpOptions: async () => ({ ok: false, error: "x" }) }));
vi.mock("@/lib/invitations", () => ({}));
vi.mock("@/lib/archive", () => ({ restoreArchived: async () => ({ ok: true, data: {} }) }));
vi.mock("@/lib/practitioner-public", () => ({ setPractitionerPublicBooking: async () => ({ ok: true, data: undefined }) }));
vi.mock("@/lib/practitioner-self-settings", () => ({ setOwnBookingNotifications: async () => ({ ok: true, data: undefined }) }));
vi.mock("@/lib/preferences", () => ({ updateNotificationPrefs: async () => ({ ok: true, data: undefined }) }));
vi.mock("@/lib/web-push-actions", () => ({
  savePushSubscription: async () => ({ ok: true, data: { deviceId: "d" } }),
  deletePushSubscription: async () => ({ ok: true, data: { removed: true } }),
  deleteMyPushDevice: async () => ({ ok: true, data: { removed: true } }),
  listMyPushDevices: async () => ({ ok: true, data: [] }),
  sendTestPush: async () => ({ ok: true, data: { sent: 0 } }),
}));
// La tarjeta real pide sus candidatos en un efecto (SSR = nada): para ver si se MONTA, un marcador en su lugar.
vi.mock("@/components/configuracion/panels/custody-transfer-card", () => ({
  CustodyTransferCard: () => <div data-custody-mock="" />,
}));

import { MercadoPagoTab } from "@/components/configuracion/panels/online-payments-panel";
import { UsersPanel } from "@/components/configuracion/panels/users-panel";
import { AvisosPanel, avisosShowsPush } from "@/components/configuracion/panels/avisos-panel";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { modulesFor } from "@/lib/tenant-modules";
import type { ConfiguracionAvisosData, ConfiguracionBookingPolicyData } from "@/lib/configuracion-page-loader";
import { DEFAULT_PAYMENT_POLICY, type PaymentPolicyInput } from "@/lib/booking-payment-policy-types";
import { MP_ACCOUNT_NONE, type OnlinePaymentsSettingsView } from "@/lib/mp-connect-types";
import { DEFAULT_NOTIFICATION_PREFS, PUSH_EVENT_KEYS } from "@/lib/notification-prefs";
import type { TeamMemberView } from "@/lib/co-owner-types";

const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const MODULES = [...modulesFor({ vertical: "GENERAL", plan: "CLINICA", publicBookingEnabled: true, moduleGrants: [], moduleRevokes: [] })];
const wrap = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>
        <TenantModulesProvider modules={MODULES} vertical="GENERAL">
          {node}
        </TenantModulesProvider>
      </ConfirmProvider>
    </ToastProvider>
  );
const pos = (h: string, marker: string) => h.indexOf(marker);

function settings(policy: Partial<PaymentPolicyInput> = {}): OnlinePaymentsSettingsView {
  return {
    policy: { ...DEFAULT_PAYMENT_POLICY, ...policy },
    policyUpdatedAt: null,
    connectMode: "fake",
    publicBookingEnabled: true,
    clinicAccount: MP_ACCOUNT_NONE,
    canManageClinicAccount: true,
    practitioners: [{ practitionerId: "p1", name: "Ana Pérez", status: "ACTIVE", linksDelegated: true }],
    withoutMpCount: 0,
    particularCopagoCents: 1_500_000,
  };
}
const PORTAL = { cancelMinMinutes: 1440, rescheduleMinMinutes: null, dayReminderHour: 8 };
const BP: ConfiguracionBookingPolicyData = {
  clinic: { cancelMinMinutes: 1440, rescheduleMinMinutes: null, deposit: null, feeRule: null },
  practitioners: [{ practitionerId: "pr_1", name: "Bruno Díaz", policy: null, feeRule: null, depositAccountReady: true }],
};
const SENA = { mode: "OPTIONAL", chargeKind: "PERCENT", percentBps: 3000 } as const;

describe("[GA-SET-1D2-1] «Cancelaciones, seña y ausencias» y «Mercado Pago del consultorio»", () => {
  it("con cobros online: plazos · seña online · cargo · planes · por profesional, en ese orden, y sin las cuentas", () => {
    const h = wrap(
      <MercadoPagoTab
        tab="politica"
        portal={PORTAL}
        bookingPolicy={BP}
        settings={settings(SENA)}
        previewServicePriceCents={2_000_000}
      />
    );
    const order = ['id="plazos"', 'id="sena"', 'id="cargo"', 'id="planes"', 'id="por-profesional"'].map((m) => pos(h, m));
    for (const p of order) expect(p).toBeGreaterThan(-1);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(h).toContain("data-plan-payment-card");
    expect(h).toContain('data-testid="online-payments-save"');
    expect(text(h)).toContain("Bruno Díaz");
    // Las cuentas son de `cobros-online`: ni la del consultorio ni la lista de profesionales con su Mercado Pago.
    expect(h).not.toContain("data-online-payments-panel");
    expect(text(h)).not.toContain("Ana Pérez");
    // Los plazos son la parte `plazos` del portal (el aviso del día está en «Turnero y portal»).
    expect(h).not.toContain('aria-label="Aviso el día del turno"');
  });

  it("sin cobros online (`settings = null`): quedan los plazos y los cargos; sin seña online ni cobro de planes", () => {
    const h = wrap(<MercadoPagoTab tab="politica" portal={PORTAL} bookingPolicy={BP} settings={null} previewServicePriceCents={null} />);
    expect(h).toContain('id="plazos"');
    expect(h).toContain('id="cargo"');
    expect(h).toContain('id="por-profesional"');
    expect(h).not.toContain('id="sena"');
    expect(h).not.toContain('id="planes"');
    expect(h).not.toContain("data-plan-payment-card");
    // Y sin nada del loader, no rompe: panel vacío.
    expect(wrap(<MercadoPagoTab tab="politica" portal={null} bookingPolicy={null} settings={null} previewServicePriceCents={null} />)).toContain(
      "data-politica-panel"
    );
  });

  it("soporte: solo lectura, con la nota", () => {
    const h = wrap(<MercadoPagoTab tab="politica" portal={PORTAL} bookingPolicy={BP} settings={settings()} previewServicePriceCents={null} support />);
    expect(text(h)).toContain("Estás en una sesión de soporte");
    expect(h).not.toContain('data-testid="online-payments-save"');
  });

  it("`cobros-online` queda con las cuentas: sin la seña ni el cobro de planes", () => {
    const h = wrap(<MercadoPagoTab tab="cobros-online" settings={settings(SENA)} previewServicePriceCents={2_000_000} mpReturn={null} />);
    expect(h).toContain('data-online-payments-view="cuentas"');
    expect(text(h)).toContain("Ana Pérez");
    expect(h).not.toContain('data-testid="online-payments-save"');
    expect(h).not.toContain("data-plan-payment-card");
    expect(h).not.toContain("data-preview");
  });
});

const member = (p: Partial<TeamMemberView> & Pick<TeamMemberView, "membershipId" | "fullName" | "role">): TeamMemberView => ({
  userId: `u-${p.membershipId}`,
  email: `${p.membershipId}@test.local`,
  specialty: null,
  joinedAt: new Date("2026-10-01T12:00:00Z"),
  clinical: true,
  grantSettings: false,
  grantBilling: false,
  disabledReason: null,
  isYou: false,
  disabledAt: null,
  hasAgenda: true,
  practitionerId: `pr-${p.membershipId}`,
  publicBookingEnabled: true,
  lastPasswordResetEmail: null,
  grantCoOwner: false,
  ...p,
});
const TEAM = [member({ membershipId: "own", fullName: "Titular Uno", role: "OWNER", isYou: true }), member({ membershipId: "kin", fullName: "Kine Dos", role: "PRACTITIONER" })];

describe("[GA-SET-1D2-2] Usuarios sin la custodia de la HC", () => {
  // GA SET-2E: la prop `showCustody` se borró (un solo hogar, `acceso-hc#custodia`).
  it("no la monta (GA SET-2E: un solo hogar, `acceso-hc#custodia`)", () => {
    const h = wrap(<UsersPanel team={TEAM} pending={[]} viewerRole="OWNER" />);
    expect(h).not.toContain("data-custody-mock");
    // El resto de Usuarios sigue ahí.
    expect(text(h)).toContain("Kine Dos");
    expect(text(h)).toContain("Invitar usuario");
  });
});

const VAPID = "B" + "A".repeat(86);
const PRO: ConfiguracionAvisosData = {
  prefs: DEFAULT_NOTIFICATION_PREFS,
  events: [...PUSH_EVENT_KEYS],
  patientNewScope: "mine",
  onlineBooking: { email: true, push: false },
  pushConfigured: true,
  vapidPublicKey: VAPID,
};
/** C-SET3: quien entra a «Avisos» solo por operar la agenda de todos (Secretaría, Admin): sin eventos ni push. */
const OPERATES_ONLY: ConfiguracionAvisosData = {
  prefs: DEFAULT_NOTIFICATION_PREFS,
  events: [],
  patientNewScope: "mine",
  onlineBooking: null,
  pushConfigured: false,
  vapidPublicKey: null,
};

describe("[GA-SET-1D2-3] Avisos sin eventos", () => {
  it("no pinta Dispositivos, eventos ni el pie (tampoco con VAPID en el server)", () => {
    for (const data of [OPERATES_ONLY, { ...OPERATES_ONLY, pushConfigured: true, vapidPublicKey: VAPID }]) {
      const h = wrap(<AvisosPanel data={data} />);
      expect(h).toContain('data-avisos-push="off"');
      expect(h).not.toContain('data-avisos-section="dispositivos"');
      expect(h).not.toContain('data-avisos-section="eventos"');
      expect(h).not.toContain('data-avisos-section="turnos-online"');
      expect(h).not.toContain("data-avisos-footer");
    }
  });

  it("quien no atiende ve el push solo con VAPID; quien atiende, como siempre", () => {
    const ownerNoPush = { ...PRO, events: ["patientNew"], onlineBooking: null, pushConfigured: false, vapidPublicKey: null } as ConfiguracionAvisosData;
    expect(avisosShowsPush(ownerNoPush)).toBe(false);
    expect(avisosShowsPush({ ...ownerNoPush, pushConfigured: true })).toBe(true);
    const h = wrap(<AvisosPanel data={PRO} />);
    expect(h).toContain('data-avisos-push="on"');
    expect(h).toContain('data-avisos-section="dispositivos"');
    expect(h).toContain('data-avisos-section="eventos"');
    expect(h).toContain('data-avisos-section="turnos-online"');
    expect(h).toContain("data-avisos-footer");
    // Quien atiende sin VAPID: «Dispositivos» (explica que no hay push) y «Turnos online», como hoy.
    const noVapid = wrap(<AvisosPanel data={{ ...PRO, pushConfigured: false, vapidPublicKey: null }} />);
    expect(noVapid).toContain('data-avisos-section="dispositivos"');
    expect(noVapid).toContain('data-avisos-section="turnos-online"');
    expect(noVapid).not.toContain('data-avisos-section="eventos"');
  });
});

/** Las server actions que importa cada panel, iguales a `d5c00fe` (antes de SET-1): los cortes no tocan ninguna. */
const ACTIONS_AT_D5C00FE: Record<string, string[]> = {
  "general-panel": [
    "@/lib/tenant-settings: setBusinessHours,setPublicBookingEnabled,setSharedPatientView,setTenantAgendaRules,setTenantBookingCap,updateTenantBasics",
  ],
  "portal-settings-card": ["@/lib/portal-settings: savePortalSettings"],
  "fichas-panel": [
    "@/lib/diagnoses: archiveTenantDiagnosis,listTenantDiagnoses,updateTenantDiagnosis",
    "@/lib/practice-assets: updateOwnSignatureInfo",
  ],
  "online-payments-panel": ["@/lib/booking-payment-policy: savePaymentPolicy"],
  "users-panel": [
    "@/lib/archive: restoreArchived",
    "@/lib/invitations: archiveMember,changeMemberRole,createInvitation,reactivateMember,regenerateInvitationUrl,resendInvitation,revokeInvitation,sendMemberPasswordReset,setMemberClinical,setMemberCoOwner,setMemberGrants,suspendMember,transferOwnership",
  ],
  "avisos-panel": [
    "@/lib/practitioner-self-settings: setOwnBookingNotifications",
    "@/lib/preferences: updateNotificationPrefs",
  ],
};

function serverActionImports(file: string): string[] {
  const src = readFileSync(file, "utf8");
  const out: string[] = [];
  for (const m of src.matchAll(/^import\s+(?!type)\{([^}]*)\}\s+from\s+"(@\/lib\/[^"]+)"/gm)) {
    const path = `${m[2].replace("@/", "")}.ts`;
    if (!existsSync(path)) continue;
    if (!/^["']use server["']/.test(readFileSync(path, "utf8").trimStart())) continue;
    const names = m[1]
      .split(",")
      .map((n) => n.trim())
      .filter((n) => n && !n.startsWith("type "));
    out.push(`${m[2]}: ${names.sort().join(",")}`);
  }
  return out.sort();
}

describe("[GA-SET-1D2-4] ninguna action ni cálculo de plata cambia", () => {
  it("cada panel importa exactamente las mismas server actions que antes de los cortes", () => {
    for (const [name, expected] of Object.entries(ACTIONS_AT_D5C00FE)) {
      expect(serverActionImports(`components/configuracion/panels/${name}.tsx`), name).toEqual(expected);
    }
    // La parte nueva del portal es lógica pura, sin actions.
    expect(serverActionImports("components/configuracion/panels/portal-settings-parts.ts")).toEqual([]);
  });

  it("los llamados a las actions de plata siguen siendo los mismos (mismos argumentos)", () => {
    const op = readFileSync("components/configuracion/panels/online-payments-panel.tsx", "utf8");
    expect(op).toContain("savePaymentPolicy(next, expected)");
    expect(op.match(/savePaymentPolicy\(/g)?.length).toBe(1);
    const portal = readFileSync("components/configuracion/panels/portal-settings-card.tsx", "utf8");
    expect(portal).toContain("savePortalSettings(parsed.data)");
    expect(portal.match(/savePortalSettings\(/g)?.length).toBe(1);
  });

  it("la vista previa de la seña es la misma en «Cancelaciones, seña y ausencias» que en la pestaña de siempre", async () => {
    const { OnlinePaymentsPanel } = await import("@/components/configuracion/panels/online-payments-panel");
    const preview = (h: string) => text(h.match(/<p[^>]*data-preview=""[^>]*>[\s\S]*?<\/p>/)?.[0] ?? "").trim();
    const before = preview(wrap(<OnlinePaymentsPanel settings={settings(SENA)} previewServicePriceCents={2_000_000} mpReturn={null} />));
    const after = preview(
      wrap(<MercadoPagoTab tab="politica" portal={null} bookingPolicy={null} settings={settings(SENA)} previewServicePriceCents={2_000_000} />)
    );
    expect(before).not.toBe("");
    expect(after).toBe(before);
    expect(after).toContain("$");
  });
});
