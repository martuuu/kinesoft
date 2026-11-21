/**
 * GA SET-2GE (corrida 7, ola 2; diseño `wip-20/ga-set-design.md` §2.2 «Equipo» y «Ayuda», §2.4, C-SET6, D-SET-8) ·
 * Equipo y ayuda:
 *   [GA-SET-2E-1] Usuarios muestra «En el turnero: Aparece / No aparece» con enlace a Profesionales y SIN interruptor
 *                 (hogar del de otro: su ficha, `turnero.profesional`); con el turnero del consultorio apagado lo dice;
 *   [GA-SET-2E-2] la custodia de la HC solo vive en «Acceso a la historia clínica»: Usuarios ya no la monta (ni con
 *                 `showCustody`), y la tarjeta es el hogar de `hc.custodia`, con estado vacío para esa pestaña;
 *   [GA-SET-2E-3] «Accesos de soporte» sin el ancla `#accesos` (los links viejos los resuelve el alias) y con sus dos
 *                 secciones nombradas; «Mensajes con soporte» no repite el título de la pestaña.
 *
 * Render real sin jsdom; se mockean las server actions (DB/red), el router y el confirm.
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";

const { proxy } = vi.hoisted(() => ({
  proxy: () =>
    new Proxy(
      {},
      {
        get: (_t: object, k: string | symbol) =>
          k === "__esModule" ? true : k === "then" ? undefined : async () => ({ ok: true, data: {} }),
      }
    ),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }) }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn(async () => true), useOptionalConfirm: () => vi.fn(async () => true) }));
vi.mock("@/lib/invitations", () => proxy());
vi.mock("@/lib/archive", () => ({ restoreArchived: vi.fn(async () => ({ ok: true, data: {} })) }));
vi.mock("@/lib/two-factor", () => proxy());
vi.mock("@/lib/practitioner-public", () => proxy());
vi.mock("@/lib/clinical-grants", () => proxy());
vi.mock("@/lib/support-sessions", () => proxy());
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ show: vi.fn(), dismiss: vi.fn() }), useOptionalToast: () => null }));

import type { ReactElement } from "react";
import { UsersPanel, memberTurneroStatus } from "@/components/configuracion/panels/users-panel";
import { CUSTODY_EMPTY_COPY, CustodyTransferList } from "@/components/configuracion/panels/custody-transfer-card";
import { SupportAccessPanel } from "@/components/configuracion/panels/support-access-panel";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { modulesFor } from "@/lib/tenant-modules";
import type { TeamMemberView } from "@/lib/co-owner-types";
import { homesOf, linksOf, stripComments } from "../../helpers/single-home";

const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const src = (p: string) => stripComments(readFileSync(p, "utf8"));

const member = (p: Partial<TeamMemberView> & Pick<TeamMemberView, "membershipId" | "fullName" | "role">): TeamMemberView => ({
  userId: `u-${p.membershipId}`,
  email: `${p.membershipId}@test.local`,
  specialty: null,
  joinedAt: new Date("2026-10-01T12:00:00Z"),
  clinical: p.role === "PRACTITIONER" || p.role === "OWNER",
  grantSettings: false,
  grantBilling: false,
  disabledReason: null,
  isYou: false,
  disabledAt: null,
  hasAgenda: p.role === "PRACTITIONER" || p.role === "OWNER",
  practitionerId: p.role === "PRACTITIONER" || p.role === "OWNER" ? `pr-${p.membershipId}` : null,
  publicBookingEnabled: true,
  lastPasswordResetEmail: null,
  grantCoOwner: false,
  ...p,
});

const TEAM: TeamMemberView[] = [
  member({ membershipId: "own", fullName: "Titular Uno", role: "OWNER", isYou: true }),
  member({ membershipId: "on", fullName: "Kine Dos", role: "PRACTITIONER" }),
  member({ membershipId: "off", fullName: "Kine Tres", role: "PRACTITIONER", publicBookingEnabled: false }),
  member({ membershipId: "sec", fullName: "Secre Cuatro", role: "ASSISTANT" }),
];

function inTenant(ui: ReactElement, turnero = true) {
  const modules = modulesFor({ vertical: "GENERAL", plan: "CLINICA", publicBookingEnabled: turnero, moduleGrants: [], moduleRevokes: [] });
  return renderToStaticMarkup(
    <TenantModulesProvider modules={[...modules]} vertical="GENERAL">
      {ui}
    </TenantModulesProvider>
  );
}
function row(html: string, membershipId: string): string {
  const start = html.indexOf(`data-member="${membershipId}"`);
  expect(start, `fila ${membershipId}`).toBeGreaterThan(-1);
  return html.slice(start, html.indexOf("</li>", start));
}
const turneroLine = (r: string) => r.match(/<div[^>]*data-set-link="turnero\.profesional"[^>]*>[\s\S]*?<\/div>/)?.[0] ?? "";

describe("[GA-SET-2E-1] Usuarios: el turnero de cada uno es un estado con enlace", () => {
  it("el texto, puro", () => {
    expect(memberTurneroStatus(true, true)).toBe("En el turnero: Aparece.");
    expect(memberTurneroStatus(false, true)).toBe("En el turnero: No aparece.");
    expect(memberTurneroStatus(true, false)).toBe("En el turnero: No aparece. Los turnos online del consultorio están apagados.");
  });

  it("cada profesional muestra su estado, con enlace a Profesionales y sin interruptor del turnero", () => {
    const html = inTenant(<UsersPanel team={TEAM} pending={[]} viewerRole="OWNER" />);
    const on = turneroLine(row(html, "on"));
    expect(text(on)).toContain("En el turnero: Aparece. Se cambia en su ficha, en Profesionales");
    expect(on).toContain('href="/configuracion?tab=profesionales"');
    expect(on).toContain('data-member-turnero="on"');
    expect(text(turneroLine(row(html, "off")))).toContain("En el turnero: No aparece.");
    // La Secretaria no atiende: sin línea del turnero.
    expect(row(html, "sec")).not.toContain('data-set-link="turnero.profesional"');
    // El interruptor se fue de Usuarios (era `PublicBookingSwitch compact`).
    expect(html).not.toContain('aria-label="Aparece en el turnero online');
    for (const id of ["own", "on", "off"]) expect(turneroLine(row(html, id))).not.toMatch(/role="switch"|<input|<select/);
  });

  it("con los turnos online del consultorio apagados, nadie aparece y se dice por qué", () => {
    const html = inTenant(<UsersPanel team={TEAM} pending={[]} viewerRole="OWNER" />, false);
    const on = turneroLine(row(html, "on"));
    expect(on).toContain('data-member-turnero="off"');
    expect(text(on)).toContain("Los turnos online del consultorio están apagados.");
  });

  it("en la fuente: ni el componente del interruptor ni el marcador de hogar del turnero", () => {
    const code = src("components/configuracion/panels/users-panel.tsx");
    expect(code).not.toContain("PublicBookingSwitch");
    expect(code).not.toContain('data-set-home="turnero');
    expect(linksOf("turnero.profesional").some((l) => l.startsWith("components/configuracion/panels/users-panel.tsx:"))).toBe(true);
  });
});

describe("[GA-SET-2E-2] la custodia de la HC vive solo en «Acceso a la historia clínica»", () => {
  // La prop `showCustody` se borró en la integración de la ola 2: no hay forma de pedirle la custodia a Usuarios.
  it("Usuarios no la monta", () => {
    const html = inTenant(<UsersPanel team={TEAM} pending={[]} viewerRole="OWNER" />);
    expect(html).not.toContain("data-custody-transfer");
    expect(html).not.toContain("Historia clínica de quien ya no atiende");
    expect(src("components/configuracion/panels/users-panel.tsx")).not.toContain("showCustody");
    const code = src("components/configuracion/panels/users-panel.tsx");
    expect(code).not.toContain("CustodyTransferCard");
    expect(code).not.toContain("custody-transfer-card");
  });

  it("la tarjeta es el hogar de `hc.custodia`, una vez", () => {
    expect(homesOf("hc.custodia")).toHaveLength(1);
    expect(homesOf("hc.custodia")[0]).toMatch(/^components\/configuracion\/panels\/custody-transfer-card\.tsx:\d+$/);
  });

  it("sin candidatos: nada (como siempre) o, con `showEmpty`, el título y «no hay nada que transferir»", () => {
    const view = { candidates: [], recipients: [] };
    expect(renderToStaticMarkup(<CustodyTransferList view={view} selfPractitionerId={null} onChanged={() => {}} />)).toBe("");
    const h = renderToStaticMarkup(<CustodyTransferList view={view} selfPractitionerId={null} onChanged={() => {}} showEmpty />);
    expect(h).toContain('data-custody-transfer="empty"');
    expect(text(h)).toContain("Historia clínica de quien ya no atiende");
    expect(text(h)).toContain(CUSTODY_EMPTY_COPY);
    expect(text(h)).toContain("Del consultorio");
    expect(h).not.toContain("<ul");
  });
});

describe("[GA-SET-2E-3] Accesos de soporte y Mensajes con soporte", () => {
  const html = renderToStaticMarkup(<SupportAccessPanel sessions={[]} />);

  it("sin el ancla `#accesos`: es su propia pestaña", () => {
    expect(html).not.toContain('id="accesos"');
    expect(src("components/configuracion/panels/support-access-panel.tsx")).not.toMatch(/\bid=["{]+accesos/);
  });

  it("dos secciones con nombre y su alcance", () => {
    expect(html).toContain('data-support-access-section="que-puede"');
    expect(html).toContain('data-support-access-section="accesos"');
    const t = text(html);
    expect(t.indexOf("Qué puede hacer soporte")).toBeLessThan(t.indexOf("Accesos "));
    expect((t.match(/Del consultorio/g) ?? []).length).toBe(2);
    expect(t).toContain("Soporte todavía no entró a tu consultorio.");
  });

  it("«Mensajes con soporte» no repite el título de la pestaña: su tarjeta es «Conversaciones»", () => {
    const code = src("components/configuracion/panels/support-messages-panel.tsx");
    expect(code).toContain("<EyebrowLabel>Conversaciones</EyebrowLabel>");
    // Solo queda en la tarjeta de la sesión de soporte (que no tiene conversaciones que listar).
    expect((code.match(/<EyebrowLabel>Mensajes con soporte<\/EyebrowLabel>/g) ?? []).length).toBe(1);
  });
});
