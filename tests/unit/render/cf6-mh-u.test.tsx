import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [CF6-MH-U] CF6a W3 · MH-U (C-MH3; DTO del handoff «MH-S → MH-U») · «Ver cambios» del cargo por ausencia.
 *
 *   [CF6-MH-U1] No hay pedido hasta abrir: el editor (consultorio y profesional, que es el que montan Configuración y
 *               «Mi agenda») muestra «Ver cambios» cerrado, sin la lista y sin llamar a `getAbsenceFeeRuleHistory`; el
 *               chunk de la lista no se importa estático desde el editor (solo `import()` al tocar), y el panel de la
 *               lista pide recién en su effect (al montarse en el cliente, no al renderizar).
 *   [CF6-MH-U2] Render: «Vigente» arriba por `rulingId` (no por `effectiveTo: null`), el resto en el orden del server;
 *               fechas en hora AR, montos con `formatARS`, % desde bps; «Creado por / Cerrado por» con «Soporte»; sin
 *               nombres cuando `namesHidden`; alcance «Del consultorio / Propio» solo en el historial de un profesional;
 *               la versión de duración cero se atenúa; «Se muestran los últimos 30 cambios» si `truncated`; vacío; y
 *               nada editable (sin inputs ni botones en la lista).
 *   [CF6-MH-U3] 390 px sin desborde (por estructura): filas en grid con `min-width:0`, encabezado con `flex-wrap`,
 *               textos con `overflow-wrap:anywhere`, sin anchos fijos ni `nowrap` en la lista.
 *
 * Componentes REALES. Se mockean solo las server actions (red): la de la multa y la del historial (un spy).
 */
const { historySpy } = vi.hoisted(() => ({ historySpy: vi.fn(async () => ({ ok: false as const, error: "x" })) }));
vi.mock("@/lib/absence-fee-history", () => ({ getAbsenceFeeRuleHistory: historySpy }));
vi.mock("@/lib/absence-fee-rules", () => ({
  setAbsenceFeeRule: async () => ({ ok: true, data: { id: "r" } }),
  inheritAbsenceFeeRule: async () => ({ ok: true, data: null }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/configuracion",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
}));

import { AbsenceFeeEditor } from "@/components/configuracion/panels/absence-fee-card";
import {
  AbsenceFeeHistory,
  AbsenceFeeHistoryList,
  ABSENCE_FEE_HISTORY_UI_COPY as UI,
} from "@/components/configuracion/panels/absence-fee-history";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import type { AbsenceFeeRuleHistoryEntry, AbsenceFeeRuleHistoryView } from "@/lib/absence-fee-history-types";
import type { AbsenceFeeRuleView } from "@/lib/practitioner-booking-policy-types";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const wrap = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{node}</ConfirmProvider>
    </ToastProvider>
  );
const src = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

const CLINIC_RULE: AbsenceFeeRuleView = {
  id: "c2",
  practitionerId: null,
  effectiveFrom: "2026-11-10T12:00:00.000Z",
  active: true,
  amountKind: "FIXED",
  fixedCents: 500_000,
  percentBps: null,
  onNoShow: true,
  onLateCancel: true,
  chargeViaMp: true,
};

const entry = (p: Partial<AbsenceFeeRuleHistoryEntry> & Pick<AbsenceFeeRuleHistoryEntry, "id">): AbsenceFeeRuleHistoryEntry => ({
  scope: "clinic",
  practitionerId: null,
  effectiveFrom: "2026-11-01T12:00:00.000Z",
  effectiveTo: null,
  createdBy: null,
  closedBy: null,
  namesHidden: false,
  active: true,
  amountKind: "FIXED",
  fixedCents: 500_000,
  percentBps: null,
  onNoShow: true,
  onLateCancel: false,
  chargeViaMp: false,
  ...p,
});

/**
 * Historial de un profesional (`pr_2`) visto POR ÉL sin `tenant.sensitive`: sus versiones con nombres y las del
 * consultorio sin nombres. La del consultorio abierta (`c2`) es la MÁS NUEVA pero no rige: rige la propia `p2`.
 */
const PRO_VIEW: AbsenceFeeRuleHistoryView = {
  practitionerId: "pr_2",
  rulingId: "p2",
  entries: [
    entry({ id: "c2", effectiveFrom: "2026-11-10T12:00:00.000Z", namesHidden: true, onLateCancel: true }),
    entry({
      id: "p2",
      scope: "practitioner",
      practitionerId: "pr_2",
      effectiveFrom: "2026-11-05T12:00:00.000Z",
      amountKind: "PERCENT",
      fixedCents: null,
      percentBps: 2550,
      chargeViaMp: true,
      createdBy: { kind: "member", name: "Bruno Díaz" },
    }),
    entry({
      id: "p1",
      scope: "practitioner",
      practitionerId: "pr_2",
      effectiveFrom: "2026-11-03T12:00:00.000Z",
      effectiveTo: "2026-11-05T12:00:00.000Z",
      active: false,
      createdBy: { kind: "member", name: "Bruno Díaz" },
      closedBy: { kind: "support" },
    }),
    entry({
      id: "p0",
      scope: "practitioner",
      practitionerId: "pr_2",
      effectiveFrom: "2026-11-02T12:00:00.000Z",
      effectiveTo: "2026-11-02T12:00:00.000Z",
      createdBy: { kind: "member", name: "Bruno Díaz" },
      closedBy: { kind: "member", name: "Bruno Díaz" },
    }),
    entry({
      id: "c1",
      effectiveFrom: "2026-10-01T03:00:00.000Z",
      effectiveTo: "2026-11-10T12:00:00.000Z",
      namesHidden: true,
      fixedCents: 150_050,
    }),
  ],
  limit: 30,
  truncated: true,
};

const CLINIC_VIEW: AbsenceFeeRuleHistoryView = {
  practitionerId: null,
  rulingId: "c2",
  entries: [
    entry({ id: "c2", effectiveFrom: "2026-11-10T12:00:00.000Z", createdBy: { kind: "member", name: "Ana Gómez" } }),
    entry({
      id: "c1",
      effectiveTo: "2026-11-10T12:00:00.000Z",
      createdBy: { kind: "support" },
      closedBy: { kind: "member", name: "Ana Gómez" },
    }),
  ],
  limit: 30,
  truncated: false,
};

/** `<li …>…</li>` de cada versión, en el orden del HTML. */
const items = (html: string) => [...html.matchAll(/<li [^>]*data-fee-history-entry="([^"]+)"[^>]*>([\s\S]*?)<\/li>/g)];

describe("[CF6-MH-U] «Ver cambios» del cargo por ausencia", () => {
  beforeEach(() => historySpy.mockClear());

  it("[CF6-MH-U1] no hay pedido hasta abrir: «Ver cambios» cerrado, sin lista, sin llamar al server ni importar el chunk", () => {
    const clinic = wrap(
      <AbsenceFeeEditor practitionerId={null} own={CLINIC_RULE} clinicRule={CLINIC_RULE} cancelMinMinutes={1440} mpEnabled />
    );
    const pro = wrap(
      <AbsenceFeeEditor practitionerId="pr_2" own={null} clinicRule={CLINIC_RULE} cancelMinMinutes={1440} mpEnabled={false} self />
    );
    const readOnly = wrap(
      <AbsenceFeeEditor practitionerId={null} own={null} clinicRule={null} cancelMinMinutes={null} mpEnabled={false} readOnly />
    );
    for (const html of [clinic, pro, readOnly]) {
      // El botón vive DENTRO del fieldset del editor (un solo montaje para Configuración y «Mi agenda»).
      const fieldset = html.slice(html.indexOf("<fieldset"), html.indexOf("</fieldset>"));
      expect(fieldset).toContain("data-fee-history-toggle");
      expect(text(fieldset)).toContain("Ver cambios");
      expect(fieldset).toMatch(/<button[^>]*aria-expanded="false"[^>]*>Ver cambios<\/button>/);
      // Solo lectura: «Ver cambios» no se deshabilita con `readOnly` (el historial se mira, no se edita).
      expect(fieldset).not.toMatch(/<button[^>]*disabled=""[^>]*>Ver cambios/);
      expect(html).not.toContain("data-fee-history-list");
      expect(html).not.toContain("data-fee-history=");
      expect(text(html)).not.toContain(UI.loading);
    }
    expect(historySpy).not.toHaveBeenCalled();

    // El editor trae la lista SOLO por `import()` (chunk diferido): ningún import estático del chunk ni de la action.
    const card = src("components/configuracion/panels/absence-fee-card.tsx");
    const staticImports = [...card.matchAll(/^import[\s\S]*?from\s+["']([^"']+)["'];?$/gm)].map((m) => m[1]);
    expect(staticImports).not.toContain("./absence-fee-history");
    expect(staticImports.some((s) => s.includes("absence-fee-history"))).toBe(false);
    expect(card).toContain('import("./absence-fee-history")');
    // La lista sí importa la action (es su único llamador de producción: sale del ALLOWLIST del surface guard).
    expect(src("components/configuracion/panels/absence-fee-history.tsx")).toMatch(
      /import \{ getAbsenceFeeRuleHistory \} from "@\/lib\/absence-fee-history";/
    );

    // El panel de la lista pide en su effect (al montarse en el cliente, = al abrir), no al renderizar.
    const panel = wrap(<AbsenceFeeHistory practitionerId={null} />);
    expect(panel).toContain("data-fee-history");
    expect(text(panel)).toContain(UI.loading);
    expect(historySpy).not.toHaveBeenCalled();
  });

  it("[CF6-MH-U2] render: «Vigente» arriba por rulingId, fechas AR, montos, quién, alcance y nada editable", () => {
    const html = wrap(<AbsenceFeeHistoryList view={PRO_VIEW} />);
    const li = items(html);
    // «Vigente» arriba: la propia `p2`, aunque `c2` (del consultorio, también abierta) sea más nueva. Resto en orden.
    expect(li.map((m) => m[1])).toEqual(["p2", "c2", "p1", "p0", "c1"]);
    expect(li[0][0]).toContain('data-ruling="true"');
    expect(text(li[0][2])).toContain(UI.ruling);
    expect(html.match(/data-ruling="true"/g)).toHaveLength(1);
    expect(text(li[1][2])).not.toContain(UI.ruling);
    expect(text(li[1][2])).toContain(UI.clinicOpenNotRuling);

    // Valores: % desde bps, monto con formatARS (centavos incluidos), link de MP, apagada.
    expect(text(li[0][2])).toContain("25,5 % del precio de la sesión si no viene · con link de Mercado Pago");
    expect(text(li[1][2])).toMatch(/\$\s?5\.000 si no viene o cancela tarde/);
    expect(text(li[4][2])).toContain("1.500,50");
    expect(text(li[2][2])).toContain(UI.off);

    // Fechas en hora AR (12:00Z = 09:00; 03:00Z del 1-oct = 00:00 del 1-oct en AR) y «hasta hoy» en la abierta.
    expect(text(li[0][2])).toMatch(/2026 09:00 – hasta hoy/);
    expect(text(li[4][2])).toMatch(/01 (de )?oct\.? (de )?2026 00:00/);

    // Quién: con nombres en las propias, «Soporte» para quien no es miembro; sin nombres en las del consultorio.
    expect(text(li[0][2])).toContain("Creado por Bruno Díaz");
    expect(text(li[2][2])).toContain("Creado por Bruno Díaz · Cerrado por Soporte");
    expect(li[1][2]).not.toContain("data-fee-history-who");
    expect(li[4][2]).not.toContain("data-fee-history-who");
    expect(text(html)).not.toContain("Creado por —");

    // Alcance: en el historial de un profesional se distinguen las dos.
    expect(text(li[0][2])).toContain(UI.scopeOwn);
    expect(text(li[1][2])).toContain(UI.scopeClinic);

    // Duración cero (MH-S-H4): marcada y dicha. ZB-9 (c): con borde punteado y SIN `opacity` (dejaba el texto en ~3:1).
    expect(li[3][0]).toContain("border:1px dashed var(--line)");
    expect(li[3][0]).not.toContain("opacity");
    expect(li[0][0]).not.toContain("dashed");
    expect(text(li[3][2])).toContain(UI.zeroDuration);
    expect(text(html)).toContain("Se muestran los últimos 30 cambios");

    // El historial no se edita.
    expect(html).not.toMatch(/<(input|button|select|textarea)\b/);

    // Consultorio: sin etiquetas de alcance, con nombres; sin aviso de tope.
    const clinic = wrap(<AbsenceFeeHistoryList view={CLINIC_VIEW} />);
    const cl = items(clinic);
    expect(cl.map((m) => m[1])).toEqual(["c2", "c1"]);
    expect(text(cl[0][2])).toContain(UI.ruling);
    expect(text(clinic)).not.toContain(UI.scopeClinic);
    expect(text(clinic)).not.toContain(UI.scopeOwn);
    expect(text(cl[1][2])).toContain("Creado por Soporte · Cerrado por Ana Gómez");
    expect(text(clinic)).not.toContain("Se muestran los últimos");

    // Vacío (sin multa nunca).
    const empty = wrap(
      <AbsenceFeeHistoryList view={{ practitionerId: null, rulingId: null, entries: [], limit: 30, truncated: false }} />
    );
    expect(text(empty)).toContain(UI.empty);
    expect(empty).not.toContain("data-fee-history-list");
  });

  it("[CF6-MH-U3] 390 px sin desborde: grid con min-width 0, flex-wrap, overflow-wrap y sin anchos fijos", () => {
    const html = wrap(<AbsenceFeeHistoryList view={PRO_VIEW} />);
    for (const [, , body] of items(html)) {
      expect(body).toMatch(/flex-wrap:wrap/);
      expect(body).toMatch(/overflow-wrap:anywhere/);
    }
    for (const m of html.matchAll(/<li [^>]*>/g)) expect(m[0]).toMatch(/display:grid;[^"]*min-width:0/);
    expect(html).toMatch(/<ol [^>]*style="[^"]*min-width:0/);
    expect(html).not.toMatch(/white-space:nowrap/);
    expect(html).not.toMatch(/(?<![-\w])width:\s*\d{3,}px/);
    expect(html).not.toMatch(/min-width:\s*[1-9]\d{2,}px/);

    // El contenedor del botón en el editor tampoco empuja el ancho.
    const editor = wrap(
      <AbsenceFeeEditor practitionerId={null} own={CLINIC_RULE} clinicRule={CLINIC_RULE} cancelMinMinutes={1440} mpEnabled />
    );
    expect(editor).toMatch(/<div style="[^"]*min-width:0[^"]*" data-fee-history-toggle/);
  });
});
