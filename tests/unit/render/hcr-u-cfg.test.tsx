import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * BC2 W3 · U-CFG (ADR-046; `wip-20/bc-design-hcr.md` §E «U-CFG», C-HCR1, C-HCR7, C-HCR8). Configuración:
 *   - General: el radio de `sharedPatientView` habla de DATOS; la historia clínica es siempre de quien la escribe (copy
 *     literal del brief) y ya no dice que el Titular ve la de todos (decisión 7);
 *   - Usuarios: «Transferir historia clínica» de quien ya no atiende, solo Titular / co-titular, solo conteos, 2FA por
 *     step-up y `useConfirm` antes del await;
 *   - Exportar datos: el export completo incluye toda la historia clínica de todos los autores.
 * Render real sin DOM; se mockean solo las server actions (red/DB) y la navegación.
 */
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
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn(async () => true), useOptionalConfirm: () => vi.fn(async () => true) }));
vi.mock("@/lib/clinical-grants", () => proxy());
vi.mock("@/lib/invitations", () => proxy());
vi.mock("@/lib/two-factor", () => proxy());
vi.mock("@/lib/practitioner-public", () => proxy());
vi.mock("@/lib/tenant-settings", () => proxy());
// General importa `useTweaks` → `lib/preferences` → `lib/session` (`cache()` de React server): como en fc3i.
vi.mock("@/lib/preferences", () => proxy());
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});

import { ToastProvider } from "@/components/ui/toast";
import { HC_VISIBILITY_COPY } from "@/components/configuracion/panels/fichas-settings-logic";
import { HcVisibilityCard } from "@/components/configuracion/panels/general-panel";
import { ExportPanel } from "@/components/configuracion/panels/export-panel";
import { CustodyTransferList } from "@/components/configuracion/panels/custody-transfer-card";
import {
  CUSTODY_COPY,
  canTransferCustody,
  custodiansLine,
  custodyConfirmCopy,
  custodyRecipientOptions,
  custodySuccessCopy,
} from "@/components/configuracion/panels/custody-transfer-logic";
import type { CustodyCandidatesView } from "@/lib/clinical-grants-types";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/&quot;/g, '"');
const LITERAL = "Todo el consultorio ve los datos de los pacientes. La historia clínica es siempre de quien la escribe.";

describe("[HCR-UCFG] General · «¿Quién ve los datos de cada paciente?»", () => {
  const card = (shared: boolean) =>
    renderToStaticMarkup(
      <HcVisibilityCard shared={shared} onApply={() => {}} pending={false} saving={false} error={null} support={false} />
    );

  it("[HCR-UCFG1] la opción «Todo el consultorio» lleva el copy literal del brief", () => {
    expect(HC_VISIBILITY_COPY.visibilityAllHint).toBe(LITERAL);
    expect(text(card(false))).toContain(LITERAL);
  });

  it("[HCR-UCFG2] el radio habla de datos; ni el rol ni la opción abren historia clínica ajena (decisión 7)", () => {
    const t = text(card(true));
    expect(t).toContain("¿Quién ve los datos de cada paciente?");
    expect(t).not.toContain("¿Quién ve la historia clínica");
    // El copy viejo afirmaba que el Titular que atiende ve la HC de todos los pacientes: falso desde BC2.
    expect(t).not.toMatch(/ven la historia clínica de todos los pacientes/);
    expect(t).not.toMatch(/ve la historia clínica de todos/);
    // Y que con «Todos» no hacía falta compartir: desde BC2 la HC se sigue compartiendo desde el paciente.
    expect(t).not.toContain("no hace falta compartir");
    expect(t).toContain(HC_VISIBILITY_COPY.visibilityAllWarning);
    expect(HC_VISIBILITY_COPY.widenMessage).toContain("La historia clínica sigue siendo de quien la escribe");
  });
});

const VIEW: CustodyCandidatesView = {
  candidates: [
    { practitionerId: "p-gone", name: "Ana Ida", patients: 12, custodians: [] },
    {
      practitionerId: "p-gone2",
      name: "Beto Fue",
      patients: 1,
      custodians: [{ practitionerId: "p-k1", name: "Kine Uno", patients: 1 }],
    },
  ],
  recipients: [
    { practitionerId: "p-me", name: "Titular Yo" },
    { practitionerId: "p-k1", name: "Kine Uno" },
    { practitionerId: "p-k2", name: "Kine Dos" },
  ],
};

describe("[HCR-UCFG] Usuarios · «Transferir historia clínica» (C-HCR7)", () => {
  const list = (view: CustodyCandidatesView, self: string | null = "p-me") =>
    renderToStaticMarkup(
      <ToastProvider>
        <CustodyTransferList view={view} selfPractitionerId={self} onChanged={() => {}} />
      </ToastProvider>
    );

  it("[HCR-UCFG3] una fila por profesional que se fue, con conteos y a cargo de quién; select con label y botón", () => {
    const html = list(VIEW);
    const t = text(html);
    expect(t).toContain(CUSTODY_COPY.eyebrow);
    expect(t).toContain(CUSTODY_COPY.countsOnly);
    expect(t).toContain("Ana Ida");
    expect(t).toContain("12 pacientes con historia clínica");
    expect(t).toContain("Nadie la tiene a cargo todavía.");
    expect(t).toContain("1 paciente con historia clínica");
    expect(t).toContain("La tiene a cargo: Kine Uno (1 paciente).");
    // Accesibilidad: cada select tiene su <label for> y describe la fila; la tarjeta es una sección con nombre.
    const selects = html.match(/<select id="([^"]+)"/g) ?? [];
    expect(selects).toHaveLength(2);
    for (const s of selects) {
      const id = s.match(/id="([^"]+)"/)![1];
      expect(html).toContain(`for="${id}"`);
    }
    expect(html).toMatch(/<section aria-labelledby="[^"]+"/);
    // Sin destino elegido el botón no se puede usar.
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Transferir historia clínica<\/button>/);
  });

  it("[HCR-UCFG4] el Titular ve solo conteos: ningún link a un paciente ni a una ficha", () => {
    const html = list(VIEW);
    expect(html).not.toMatch(/href=/);
    expect(html).not.toMatch(/pacientes\//);
  });

  it("[HCR-UCFG5] sin candidatos no se dibuja nada", () => {
    expect(list({ candidates: [], recipients: VIEW.recipients })).toBe("");
  });

  it("[HCR-UCFG6] destinatarios: sin uno mismo salvo que sea el único que atiende (espejo de `custodySelf`)", () => {
    expect(custodyRecipientOptions(VIEW.recipients, "p-gone", "p-me").map((r) => r.practitionerId)).toEqual(["p-k1", "p-k2"]);
    expect(custodyRecipientOptions([{ practitionerId: "p-me", name: "Yo" }], "p-gone", "p-me").map((r) => r.practitionerId)).toEqual([
      "p-me",
    ]);
    expect(custodyRecipientOptions(VIEW.recipients, "p-k1", null).map((r) => r.practitionerId)).toEqual(["p-me", "p-k2"]);
    expect(text(list(VIEW))).not.toContain("Titular Yo");
  });

  it("[HCR-UCFG7] solo Titular o co-titular (`account.manage`)", () => {
    expect(canTransferCustody({ principal: true, coOwner: false })).toBe(true);
    expect(canTransferCustody({ principal: false, coOwner: true })).toBe(true);
    expect(canTransferCustody({ principal: false, coOwner: false })).toBe(false);
  });

  it("[HCR-UCFG8] confirmación: qué gana el destino, quién la pierde y el aviso de 2FA; éxito con conteo", () => {
    const c = custodyConfirmCopy(VIEW.candidates[1], { practitionerId: "p-k2", name: "Kine Dos" });
    expect(c.title).toBe("¿Transferir la historia clínica de Beto Fue a Kine Dos?");
    expect(c.message).toContain("Kine Uno deja de tenerla a cargo.");
    expect(c.message).toContain("código de verificación");
    const same = custodyConfirmCopy(VIEW.candidates[1], { practitionerId: "p-k1", name: "Kine Uno" });
    expect(same.message).not.toContain("deja de tenerla");
    expect(custodiansLine(VIEW.candidates[0])).toBe(CUSTODY_COPY.noCustodian);
    expect(custodySuccessCopy({ patients: 12, created: 12, superseded: 0 }, "Ana Ida", "Kine Dos")).toBe(
      "Listo: Kine Dos tiene a cargo la historia clínica de Ana Ida (12 pacientes)."
    );
  });

  it("[HCR-UCFG9] la escritura va con step-up y `useConfirm` ANTES de `save.run` (C-HCR7, cf5-confirm-before-await)", () => {
    const src = readFileSync(join(__dirname, "../../../components/configuracion/panels/custody-transfer-card.tsx"), "utf8");
    expect(src).toMatch(/useSaveAction\(\{ stepUp: true/);
    const iConfirm = src.indexOf("await confirm(");
    const iRun = src.indexOf("save.run(");
    expect(iConfirm).toBeGreaterThan(0);
    expect(iRun).toBeGreaterThan(iConfirm);
    // GA SET-2GE (§2.4 `hc.custodia`): la tarjeta se mudó de Usuarios a «Acceso a la historia clínica». El gate es el
    // mismo (Titular principal o co-titular), ahora como prop `canTransferCustody` que arma el cliente.
    const users = readFileSync(join(__dirname, "../../../components/configuracion/panels/users-panel.tsx"), "utf8");
    expect(users).not.toContain("<CustodyTransferCard");
    const general = readFileSync(join(__dirname, "../../../components/configuracion/panels/general-panel.tsx"), "utf8");
    expect(general).toMatch(/view === "acceso-hc" && sensitive && canTransferCustody && \(/);
    const client = readFileSync(join(__dirname, "../../../components/configuracion/configuracion-client.tsx"), "utf8");
    expect(client).toContain("canTransferCustody={!!props.custodyManager && !props.support}");
  });
});

describe("[HCR-UCFG] Exportar datos (C-HCR8)", () => {
  it("[HCR-UCFG10] el export completo aclara que incluye toda la historia clínica de todos los profesionales", () => {
    const t = text(renderToStaticMarkup(<ExportPanel />));
    expect(t).toContain("Toda la historia clínica, de todos los profesionales");
    expect(t).toContain("el diagnóstico de cada profesional");
    // ZB-19: una sola línea de HC (la genérica de antes la repetía).
    expect(t).not.toContain("Historia clínica: diagnósticos, evaluaciones y notas.");
    expect(t.match(/historia clínica/gi)?.length ?? 0).toBeGreaterThan(0);
  });
});
