/**
 * [REP-S1-8] · BC1 Reportes · C-REP1 (alcance). Matriz de 7 roles + soporte, PURA sobre las capabilities reales
 * (`capabilitiesForMember` / `SUPPORT_CAPS`): nada se mockea, el símbolo bajo test es `reportScopeFor` tal cual lo usan
 * la página y la ruta del Excel.
 *
 * Decisión 12 de Martin (literal): Titular, co-titular y Facturación ven todo el consultorio con desglose por
 * profesional; el Profesional ve SU plata + «Consultorio» sin plata; la Secretaria ve todo menos plata. Soporte: sin
 * plata, sin listas de pacientes y sin Excel.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Role } from "@prisma/client";
import { SUPPORT_CAPS, capabilitiesForMember, type Capability } from "@/lib/capabilities";
import { revenueScopeFor } from "@/lib/dashboard-revenue";
import { reportScopeFor } from "@/lib/reports/report-scope";

const P = "prac-self";
const OTHER = "prac-other";
const TEAM = [P, OTHER];

function member(role: Role, extra: Partial<{ clinical: boolean; grantSettings: boolean; grantBilling: boolean; grantCoOwner: boolean }> = {}) {
  return capabilitiesForMember({
    role,
    clinical: extra.clinical ?? (role === "OWNER" || role === "PRACTITIONER"),
    grantSettings: extra.grantSettings ?? false,
    grantBilling: extra.grantBilling ?? false,
    grantCoOwner: extra.grantCoOwner ?? false,
  });
}

const scope = (caps: ReadonlySet<Capability>, practitionerId: string | null, opts: { support?: boolean; pro?: string | null } = {}) =>
  reportScopeFor({ caps, practitionerId, support: opts.support ?? false }, { requestedPro: opts.pro ?? null, teamPractitionerIds: TEAM });

/** Lo que ve un rol de «equipo con plata» (Titular, co-titular, Admin, Facturación). */
function expectTeamWithMoney(s: ReturnType<typeof scope>) {
  expect(s.view).toBe("team");
  expect(s.money).toEqual({ kind: "tenant" });
  expect(s.operations).toEqual({ kind: "team", practitionerId: null });
  expect(s.patientLists).toEqual({ kind: "all", practitionerId: null });
  expect(s.receivables).toEqual({ kind: "tenant", practitionerId: null, amounts: true });
  expect(s.byPractitioner).toBe(true);
  expect(s.canExport).toBe(true);
}

describe("[REP-S1-8] reportScopeFor · matriz de roles (C-REP1)", () => {
  it("[REP-S1] Titular que atiende: todo el consultorio con plata y desglose por profesional", () => {
    expectTeamWithMoney(scope(member("OWNER"), P));
  });

  it("[REP-S2] Titular que NO atiende: igual que el que atiende (la plata no depende de lo clínico)", () => {
    expectTeamWithMoney(scope(member("OWNER", { clinical: false }), null));
  });

  it("[REP-S3] co-titular: todo el consultorio con plata, aunque su fila sea PRACTITIONER", () => {
    expectTeamWithMoney(scope(member("PRACTITIONER", { grantCoOwner: true }), P));
  });

  it("[REP-S4] Administrador/a (con y sin «Configuración»): todo con plata", () => {
    expectTeamWithMoney(scope(member("ADMIN"), null));
    expectTeamWithMoney(scope(member("ADMIN", { grantSettings: true }), null));
  });

  it("[REP-S5] Facturación: todo con plata (aunque no opere la agenda)", () => {
    expectTeamWithMoney(scope(member("BILLING"), null));
  });

  it("[REP-S6] Secretaria: todo menos plata; por cobrar solo conteos; exporta (sin plata)", () => {
    for (const caps of [member("ASSISTANT"), member("ASSISTANT", { grantSettings: true, grantBilling: true })]) {
      const s = scope(caps, null);
      expect(s.view).toBe("team");
      expect(s.money).toEqual({ kind: "none" });
      expect(s.operations).toEqual({ kind: "team", practitionerId: null });
      expect(s.patientLists).toEqual({ kind: "all", practitionerId: null });
      expect(s.receivables).toEqual({ kind: "tenant", practitionerId: null, amounts: false });
      expect(s.byPractitioner).toBe(true);
      expect(s.canExport).toBe(true);
    }
  });

  it("[REP-S7] Profesional: SU plata y SU por cobrar; «Consultorio» agregado sin filas de colegas; listas de SUS pacientes", () => {
    for (const caps of [member("PRACTITIONER"), member("PRACTITIONER", { grantSettings: true, grantBilling: true })]) {
      const s = scope(caps, P, { pro: OTHER });
      expect(s.view).toBe("practitioner");
      expect(s.money).toEqual({ kind: "own", practitionerId: P });
      expect(s.operations).toEqual({ kind: "clinic", practitionerId: P });
      expect(s.patientLists).toEqual({ kind: "own", practitionerId: P });
      expect(s.receivables).toEqual({ kind: "own", practitionerId: P, amounts: true });
      expect(s.byPractitioner).toBe(false);
      // `?pro` de un colega no le abre nada: el filtro es solo de la vista de equipo.
      expect(s.practitionerFilter).toBeNull();
      expect(s.canExport).toBe(true);
    }
    // Un clínico sin profesional (no debería existir): falla cerrado, nunca «own» con null.
    const orphan = scope(member("PRACTITIONER"), null);
    expect(orphan.view).toBe("none");
    expect(orphan.money).toEqual({ kind: "none" });
    expect(orphan.canExport).toBe(false);
  });

  it("[REP-S8] soporte: sin plata, sin listas de pacientes, por cobrar en conteos y sin Excel; caps vacías → none", () => {
    const s = scope(SUPPORT_CAPS, null, { support: true });
    expect(s.view).toBe("team");
    expect(s.money).toEqual({ kind: "none" });
    expect(s.patientLists).toEqual({ kind: "none" });
    expect(s.receivables).toEqual({ kind: "tenant", practitionerId: null, amounts: false });
    expect(s.canExport).toBe(false);
    expect(s.support).toBe(true);
    // Aunque el soporte entrara con caps de Titular (no pasa: SUPPORT_CAPS), el flag manda.
    const forced = scope(member("OWNER"), P, { support: true });
    expect(forced.money).toEqual({ kind: "none" });
    expect(forced.patientLists).toEqual({ kind: "none" });
    expect(forced.canExport).toBe(false);

    const empty = scope(new Set<Capability>(), null);
    expect(empty.view).toBe("none");
    expect(empty.money).toEqual({ kind: "none" });
    expect(empty.operations).toEqual({ kind: "none" });
    expect(empty.patientLists).toEqual({ kind: "none" });
    expect(empty.receivables).toEqual({ kind: "none" });
    expect(empty.canExport).toBe(false);
  });
});

describe("[REP-S] alcance · paridad con las fuentes y `?pro`", () => {
  it("[REP-S-money] la plata es SIEMPRE `revenueScopeFor` (C-REP1), rol por rol", () => {
    const cases: Array<[ReadonlySet<Capability>, string | null]> = [
      [member("OWNER"), P],
      [member("OWNER", { clinical: false }), null],
      [member("PRACTITIONER", { grantCoOwner: true }), P],
      [member("ADMIN"), null],
      [member("BILLING"), null],
      [member("ASSISTANT"), null],
      [member("PRACTITIONER"), P],
      [member("PRACTITIONER"), null],
    ];
    for (const [caps, pid] of cases) expect(scope(caps, pid).money).toEqual(revenueScopeFor(caps, pid));
  });

  it("[REP-S-pro] `?pro` válido del equipo filtra todo; uno ajeno o basura se ignora", () => {
    const ok = scope(member("OWNER"), P, { pro: OTHER });
    expect(ok.practitionerFilter).toBe(OTHER);
    expect(ok.operations).toEqual({ kind: "team", practitionerId: OTHER });
    expect(ok.patientLists).toEqual({ kind: "all", practitionerId: OTHER });
    expect(ok.receivables).toEqual({ kind: "tenant", practitionerId: OTHER, amounts: true });
    // La plata sigue siendo la del rol (`revenueScopeFor`); el filtro viaja aparte en `practitionerFilter`.
    expect(ok.money).toEqual({ kind: "tenant" });

    for (const bad of ["prac-de-otro-consultorio", "", "   "]) {
      const s = scope(member("OWNER"), P, { pro: bad });
      expect(s.practitionerFilter).toBeNull();
      expect(s.operations).toEqual({ kind: "team", practitionerId: null });
    }
    // La Secretaria también filtra por profesional (sin plata).
    expect(scope(member("ASSISTANT"), null, { pro: P }).practitionerFilter).toBe(P);
  });

  it("[REP-S-static] report-scope no usa `dashboardScopeToken` (C-REP1)", () => {
    // Sin comentarios: la cabecera EXPLICA por qué no se usa y eso no es usarlo.
    const src = readFileSync(path.join(process.cwd(), "lib/reports/report-scope.ts"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(src).not.toMatch(/dashboardScopeToken|dashboard-logic/);
    expect(src).toMatch(/revenueScopeFor/);
    expect(src).toMatch(/canSeeTeamOccupancy/);
    expect(src).not.toMatch(/server-only/);
  });
});
