/**
 * CF5-MES · MES-C (ola MES-W0, cf5-design-mes §2 y §7 tests 1-3): contratos del Mes con «Turnos» y «Carga».
 *
 *   [CF5-MES1] `AgendaMonthQuery` (zod real): `include` turnos | carga | null; `pros` ≤ 50, sin repetidos y ordenado;
 *              `noShow` con default true; el pedido de v1 (CF2) parsea igual que antes en lo que ya existía.
 *   [CF5-MES2] `AgendaMonthDayQuery`: `dayKey` válido; `""` → todas las sedes.
 *   [CF5-MES3] prefs: `monthMode` se conserva; basura → se omite; patch con «semana» → error; el default sigue sin la
 *              clave (D-CF5-MES7: como `zoomSet`, quien nunca eligió queda igual que antes).
 *
 * Sin mocks: son los schemas y la lectura de prefs reales que corren en prod.
 */
import { describe, expect, it } from "vitest";
import { AgendaMonthDayQuery, AgendaMonthQuery } from "@/lib/agenda-month-schemas";
import { AGENDA_MONTH_MODES, MONTH_MAX_PROS } from "@/lib/agenda-month-types";
import {
  AGENDA_MAX_FAVORITES,
  AGENDA_MONTH_MODE_PREFS,
  DEFAULT_AGENDA_VIEW_PREFS,
  DEFAULT_PREFERENCES,
} from "@/lib/preferences-constants";
import { AgendaViewPrefsPatchSchema, mergeAgendaViewPrefs, sanitizeAgendaViewPrefs } from "@/lib/preferences-schemas";

const FROM = "2027-11-01"; // lunes
const TO = "2027-12-12"; // domingo, 42 días

describe("[CF5-MES1] AgendaMonthQuery: include, pros y noShow", () => {
  it("include acepta turnos, carga, null y ausente; otro valor no", () => {
    for (const include of ["turnos", "carga"] as const) {
      const r = AgendaMonthQuery.safeParse({ from: FROM, to: TO, include });
      expect(r.success && r.data.include).toBe(include);
    }
    const n = AgendaMonthQuery.safeParse({ from: FROM, to: TO, include: null });
    expect(n.success && n.data.include).toBe(null);
    expect(AgendaMonthQuery.safeParse({ from: FROM, to: TO, include: "semana" }).success).toBe(false);
    expect(AgendaMonthQuery.safeParse({ from: FROM, to: TO, include: "" }).success).toBe(false);
  });

  it("el pedido de v1 parsea igual que antes: from/to/locationId intactos, sin include, pros [] (Todos) y noShow true", () => {
    const r = AgendaMonthQuery.safeParse({ from: FROM, to: TO, locationId: "" });
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.data.from).toBe(FROM);
    expect(r.data.to).toBe(TO);
    expect(r.data.locationId).toBe(null);
    expect(r.data.include).toBeUndefined();
    expect(r.data.pros).toEqual([]);
    expect(r.data.noShow).toBe(true);
    // Las reglas de CF2 siguen: lunes y ≤ 42 días.
    expect(AgendaMonthQuery.safeParse({ from: "2027-11-02", to: TO, include: "turnos" }).success).toBe(false);
    expect(AgendaMonthQuery.safeParse({ from: FROM, to: "2027-12-13", include: "carga" }).success).toBe(false);
  });

  it("pros: se ordena (la cache no depende del orden de los chips), ≤ 50, sin repetidos ni ids inválidos", () => {
    const r = AgendaMonthQuery.safeParse({ from: FROM, to: TO, pros: ["p-c", "p-a", "p-b"] });
    expect(r.success && r.data.pros).toEqual(["p-a", "p-b", "p-c"]);

    const max = Array.from({ length: MONTH_MAX_PROS }, (_, i) => `p-${String(i).padStart(2, "0")}`);
    expect(AgendaMonthQuery.safeParse({ from: FROM, to: TO, pros: max }).success).toBe(true);
    expect(AgendaMonthQuery.safeParse({ from: FROM, to: TO, pros: [...max, "p-50"] }).success).toBe(false);
    // MONTH_MAX_PROS es el tope de favoritos (los chips nunca mandan más).
    expect(MONTH_MAX_PROS).toBe(AGENDA_MAX_FAVORITES);

    expect(AgendaMonthQuery.safeParse({ from: FROM, to: TO, pros: ["p-a", "p-b", "p-a"] }).success).toBe(false);
    expect(AgendaMonthQuery.safeParse({ from: FROM, to: TO, pros: [""] }).success).toBe(false);
    expect(AgendaMonthQuery.safeParse({ from: FROM, to: TO, pros: ["x".repeat(65)] }).success).toBe(false);
    expect(AgendaMonthQuery.safeParse({ from: FROM, to: TO, pros: "p-a" }).success).toBe(false);
  });

  it("noShow: default true, false se respeta, no-booleano se rechaza", () => {
    const f = AgendaMonthQuery.safeParse({ from: FROM, to: TO, noShow: false });
    expect(f.success && f.data.noShow).toBe(false);
    expect(AgendaMonthQuery.safeParse({ from: FROM, to: TO, noShow: "false" }).success).toBe(false);
  });

  it("AGENDA_MONTH_MODES es el dominio literal del contrato", () => {
    expect([...AGENDA_MONTH_MODES]).toEqual(["turnos", "carga"]);
  });
});

describe("[CF5-MES2] AgendaMonthDayQuery", () => {
  it("dayKey válido; inválido o ausente se rechaza", () => {
    const r = AgendaMonthDayQuery.safeParse({ dayKey: "2027-11-03" });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data).toEqual({ dayKey: "2027-11-03", locationId: null, pros: [], noShow: true });
    expect(AgendaMonthDayQuery.safeParse({ dayKey: "2027-02-30" }).success).toBe(false);
    expect(AgendaMonthDayQuery.safeParse({ dayKey: "3/11/2027" }).success).toBe(false);
    expect(AgendaMonthDayQuery.safeParse({}).success).toBe(false);
  });

  it('locationId "" → todas las sedes (null); un id se conserva', () => {
    const all = AgendaMonthDayQuery.safeParse({ dayKey: "2027-11-03", locationId: "" });
    expect(all.success && all.data.locationId).toBe(null);
    const one = AgendaMonthDayQuery.safeParse({ dayKey: "2027-11-03", locationId: "loc-north" });
    expect(one.success && one.data.locationId).toBe("loc-north");
  });

  it("pros y noShow con las mismas reglas que el Mes", () => {
    const r = AgendaMonthDayQuery.safeParse({ dayKey: "2027-11-03", pros: ["p-b", "p-a"], noShow: false });
    expect(r.success && r.data).toMatchObject({ pros: ["p-a", "p-b"], noShow: false });
    expect(AgendaMonthDayQuery.safeParse({ dayKey: "2027-11-03", pros: ["p-a", "p-a"] }).success).toBe(false);
  });
});

describe("[CF5-MES3] agendaPrefs.monthMode", () => {
  it("el default sigue sin la clave (las prefs de quien nunca eligió no cambian)", () => {
    expect("monthMode" in DEFAULT_AGENDA_VIEW_PREFS).toBe(false);
    expect("monthMode" in DEFAULT_PREFERENCES.agendaView).toBe(false);
    expect("monthMode" in sanitizeAgendaViewPrefs({})).toBe(false);
    expect(sanitizeAgendaViewPrefs(null)).toEqual(DEFAULT_AGENDA_VIEW_PREFS);
  });

  it("un valor válido se conserva", () => {
    expect(sanitizeAgendaViewPrefs({ monthMode: "carga" }).monthMode).toBe("carga");
    expect(sanitizeAgendaViewPrefs({ monthMode: "turnos" }).monthMode).toBe("turnos");
    // Junto con las otras claves opcionales, sin pisarlas.
    const p = sanitizeAgendaViewPrefs({ monthMode: "carga", zoomSet: true, selectedPractitionerIds: ["p-a"] });
    expect(p).toMatchObject({ monthMode: "carga", zoomSet: true, selectedPractitionerIds: ["p-a"] });
  });

  it("basura se omite (no rompe la lectura ni cae a otro modo)", () => {
    for (const monthMode of ["semana", "", null, 1, true, ["carga"], { v: "carga" }, "CARGA"]) {
      const p = sanitizeAgendaViewPrefs({ ...DEFAULT_AGENDA_VIEW_PREFS, monthMode });
      expect("monthMode" in p).toBe(false);
      expect(p).toEqual(DEFAULT_AGENDA_VIEW_PREFS);
    }
  });

  it("patch estricto: turnos/carga pasan; «semana» y otros dan error", () => {
    expect(AgendaViewPrefsPatchSchema.safeParse({ monthMode: "carga" }).success).toBe(true);
    expect(AgendaViewPrefsPatchSchema.safeParse({ monthMode: "turnos" }).success).toBe(true);
    for (const monthMode of ["semana", "", null, 2]) {
      expect(AgendaViewPrefsPatchSchema.safeParse({ monthMode }).success).toBe(false);
    }
  });

  it("merge: el patch persiste el modo y no toca el resto", () => {
    const patch = AgendaViewPrefsPatchSchema.parse({ monthMode: "carga" });
    const next = mergeAgendaViewPrefs({ ...DEFAULT_AGENDA_VIEW_PREFS, zoomSet: true }, patch);
    expect(next).toEqual({ ...DEFAULT_AGENDA_VIEW_PREFS, zoomSet: true, monthMode: "carga" });
  });

  it("el dominio de las prefs es el mismo que el de los modos del Mes", () => {
    expect([...AGENDA_MONTH_MODE_PREFS]).toEqual([...AGENDA_MONTH_MODES]);
  });
});
