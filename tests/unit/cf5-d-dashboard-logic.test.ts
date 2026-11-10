/**
 * [CF5-D] Lógica pura de Inicio (`lib/dashboard-logic.ts`), con el reloj fijo y en TZ=UTC (como Vercel).
 * Diseño: `wip-20/cf5-design-ux.md` §3 y §8 decisiones 1, 2, 3 y 10 (aprobadas por Martin el 10-nov).
 *
 * Símbolos REALES; no se mockea nada. El scope y el saludo se cruzan además contra Postgres en
 * `tests/integration/cf5-d-dashboard.test.ts`.
 */
import { describe, it, expect } from "vitest";
import {
  NO_PRACTITIONER_SCOPE,
  SHARED_VIEW_PENDING,
  adherencePctOf,
  barsSignature,
  bookingOutcome,
  chartSync,
  countBookings,
  dashboardScopeToken,
  dashboardWindows,
  greetingHonorific,
  greetingLine,
  resolveDashboardScope,
  nextApptTimeLabel,
  todayHeadlineLead,
  weekBars,
} from "@/lib/dashboard-logic";
import { loadScanFiles, saveOffenders, formatOffenders } from "@/tests/helpers/save-scan";
import { classifyThrown } from "@/lib/save-action-core";
import { readFileSync } from "node:fs";

/** Martes 10-nov-2026 09:30 AR (12:30 UTC): ANTES del mediodía, donde el piso viejo de «Próximos» fallaba. */
const NOW = new Date("2026-11-10T12:30:00.000Z");
const at = (iso: string) => new Date(iso);

describe("[CF5-D1] bookingOutcome (decisión 1)", () => {
  it("COMPLETED → realizado; NO_SHOW → ausente, aunque la fecha sea futura (alguien los marcó)", () => {
    expect(bookingOutcome("COMPLETED", at("2026-11-09T13:00:00Z"), NOW)).toBe("done");
    expect(bookingOutcome("COMPLETED", at("2026-11-12T13:00:00Z"), NOW)).toBe("done");
    expect(bookingOutcome("NO_SHOW", at("2026-11-09T13:00:00Z"), NOW)).toBe("missed");
    expect(bookingOutcome("NO_SHOW", at("2026-11-12T13:00:00Z"), NOW)).toBe("missed");
  });

  it("CONFIRMED que ya pasó → realizado (nada cierra los turnos solo); futuro → todavía no tiene resultado", () => {
    expect(bookingOutcome("CONFIRMED", at("2026-11-10T11:00:00Z"), NOW)).toBe("done");
    // El que empieza justo ahora ya cuenta (en curso).
    expect(bookingOutcome("CONFIRMED", NOW, NOW)).toBe("done");
    expect(bookingOutcome("CONFIRMED", at("2026-11-10T12:31:00Z"), NOW)).toBe("upcoming");
    expect(bookingOutcome("PENDING", at("2026-11-11T12:00:00Z"), NOW)).toBe("upcoming");
  });

  it("CANCELLED no es ausente ni realizado; PENDING que pasó sin confirmarse no cuenta", () => {
    expect(bookingOutcome("CANCELLED", at("2026-11-09T13:00:00Z"), NOW)).toBeNull();
    expect(bookingOutcome("CANCELLED", at("2026-11-12T13:00:00Z"), NOW)).toBeNull();
    expect(bookingOutcome("PENDING", at("2026-11-09T13:00:00Z"), NOW)).toBeNull();
  });
});

describe("[CF5-D2] barras y conteos con el reloj fijo", () => {
  const { weekStart } = dashboardWindows("2026-11-10", NOW);
  // Lunes 9 (AR): un CONFIRMED pasado, un CANCELLED y un NO_SHOW. Martes 10: un COMPLETED a las 8 AR, un CONFIRMED a las
  // 15 AR (futuro) y un PENDING futuro. Domingo 15: un CONFIRMED futuro.
  const rows = [
    { scheduledFor: at("2026-11-09T13:00:00Z"), status: "CONFIRMED" },
    { scheduledFor: at("2026-11-09T14:00:00Z"), status: "CANCELLED" },
    { scheduledFor: at("2026-11-09T15:00:00Z"), status: "NO_SHOW" },
    { scheduledFor: at("2026-11-10T11:00:00Z"), status: "COMPLETED" },
    { scheduledFor: at("2026-11-10T18:00:00Z"), status: "CONFIRMED" },
    { scheduledFor: at("2026-11-10T19:00:00Z"), status: "PENDING" },
    { scheduledFor: at("2026-11-15T13:00:00Z"), status: "CONFIRMED" },
  ];

  it("la semana: realizados y ausentes por día AR, sin futuros ni cancelados", () => {
    expect(weekStart.toISOString()).toBe("2026-11-09T03:00:00.000Z"); // lunes 00:00 AR
    expect(weekBars(rows, weekStart, NOW)).toEqual([
      { d: "L", c: 1, a: 1 },
      { d: "M", c: 1, a: 0 },
      { d: "M", c: 0, a: 0 },
      { d: "J", c: 0, a: 0 },
      { d: "V", c: 0, a: 0 },
      { d: "S", c: 0, a: 0 },
      { d: "D", c: 0, a: 0 },
    ]);
    // Antes: L 1/2 (cancelado = ausente), M 2/0 (el CONFIRMED de la tarde ya «realizado»), D 1/0.
    expect(adherencePctOf(weekBars(rows, weekStart, NOW))).toBe(67);
  });

  it("countBookings (el gráfico por rango) usa la misma regla, también con fechas serializadas (cache)", () => {
    const end = new Date(weekStart.getTime() + 7 * 86_400_000);
    expect(countBookings(rows, weekStart, end, "S2", NOW)).toEqual({ label: "S2", done: 2, missed: 1 });
    const json = rows.map((r) => ({ ...r, scheduledFor: r.scheduledFor.toISOString() }));
    expect(countBookings(json, weekStart, end, "S2", NOW)).toEqual({ label: "S2", done: 2, missed: 1 });
  });

  it("adherencia null sin turnos con resultado (nunca 100 sobre 0)", () => {
    expect(adherencePctOf(weekBars([], weekStart, NOW))).toBeNull();
    expect(adherencePctOf(weekBars([rows[4]], weekStart, NOW))).toBeNull();
  });
});

describe("[CF5-D3] dashboardScopeToken (decisión 2)", () => {
  const pid = "pr_1";
  it("quien no atiende ve todo el consultorio (antes: su token «propio», que daba 0)", () => {
    expect(dashboardScopeToken({ role: "ASSISTANT", clinical: true }, false, null)).toBe("all");
    expect(dashboardScopeToken({ role: "BILLING", clinical: false }, false, null)).toBe("all");
    expect(dashboardScopeToken({ role: "ADMIN", clinical: false }, false, null)).toBe("all");
    expect(dashboardScopeToken({ role: "OWNER", clinical: false }, false, null)).toBe("all");
  });

  it("soporte → todo (lo clínico lo filtra el acceso por actor, fuera del cache)", () => {
    expect(dashboardScopeToken(null, true, null)).toBe("all");
  });

  it("Titular clínico y co-titular → todo; profesional → depende de la vista compartida", () => {
    expect(dashboardScopeToken({ role: "OWNER", clinical: true }, false, pid)).toBe("all");
    expect(dashboardScopeToken({ role: "PRACTITIONER", clinical: true, grantCoOwner: true }, false, pid)).toBe("all");
    expect(dashboardScopeToken({ role: "PRACTITIONER", clinical: true }, false, pid)).toBe(`${SHARED_VIEW_PENDING}${pid}`);
    // Sin membresía (Actor a mano): el default de `memberTier`, profesional clínico.
    expect(dashboardScopeToken(null, false, pid)).toBe(`${SHARED_VIEW_PENDING}${pid}`);
    // Un clínico sin profesional nunca cae en `IS NULL`.
    expect(dashboardScopeToken(null, false, null)).toBe(`${SHARED_VIEW_PENDING}${NO_PRACTITIONER_SCOPE}`);
  });

  it("resolveDashboardScope: la vista compartida abre todo; sin ella, lo propio", () => {
    const t = `${SHARED_VIEW_PENDING}${pid}`;
    expect(resolveDashboardScope(t, true)).toBe("all");
    expect(resolveDashboardScope(t, false)).toBe(pid);
    expect(resolveDashboardScope("all", false)).toBe("all");
  });
});

describe("[CF5-D4] saludo con honorífico (decisión 3)", () => {
  it("el honorífico de la ficha manda; «Lic.» de respaldo solo para quien atiende en Kine", () => {
    expect(greetingHonorific({ honorific: "KLGA", clinical: true, kine: true })).toBe("Klga.");
    expect(greetingHonorific({ honorific: "DR", clinical: true, kine: false })).toBe("Dr.");
    expect(greetingHonorific({ honorific: null, clinical: true, kine: true })).toBe("Lic.");
    expect(greetingHonorific({ honorific: null, clinical: true, kine: false })).toBeNull();
    // Valor fuera del CHECK: no se imprime crudo.
    expect(greetingHonorific({ honorific: "XYZ", clinical: true, kine: false })).toBeNull();
  });

  it("la Secretaria y el Titular que no atiende van sin honorífico (antes: «Hola, Lic. María»)", () => {
    expect(greetingHonorific({ honorific: null, clinical: false, kine: true })).toBeNull();
    expect(greetingLine("María", null)).toBe("Hola, María");
    expect(greetingLine("Ana", "Klga.")).toBe("Hola, Klga. Ana");
    expect(greetingLine("", "Lic.")).toBe("Hola");
  });
});

describe("[CF5-D5] ventanas: «Próximos» arranca en el reloj real, no a las 12:00 AR", () => {
  it("a las 09:30 AR el piso es 09:30 (antes 12:00: un turno de las 10:00 no aparecía)", () => {
    const w = dashboardWindows("2026-11-10", NOW);
    expect(w.upcomingFrom.toISOString()).toBe(NOW.toISOString());
    expect(w.upcomingFrom.toISOString()).not.toBe("2026-11-10T15:00:00.000Z");
    expect(w.today.toISOString()).toBe("2026-11-10T03:00:00.000Z");
    expect(w.tomorrow.toISOString()).toBe("2026-11-11T03:00:00.000Z");
    expect(w.nextWeekStart.toISOString()).toBe("2026-11-16T03:00:00.000Z");
    expect(w.monthStart.toISOString()).toBe("2026-11-01T03:00:00.000Z");
  });

  it("domingo 22:00 AR (lunes 01:00 UTC): sigue siendo la semana del lunes 9 (no la del host)", () => {
    const sun = new Date("2026-11-16T01:00:00.000Z");
    const w = dashboardWindows("2026-11-15", sun);
    expect(w.weekStart.toISOString()).toBe("2026-11-09T03:00:00.000Z");
  });
});

describe("[CF5-D10] chartSync: barras nuevas del server", () => {
  it("en Semana se adoptan; en Mes y 3 meses se vuelve a pedir el rango", () => {
    expect(chartSync("week")).toBe("adopt");
    expect(chartSync("month")).toBe("refetch");
    expect(chartSync("3m")).toBe("refetch");
  });

  it("la firma cambia con los números, no con la identidad del array", () => {
    const a = [{ label: "L", done: 1, missed: 0 }];
    expect(barsSignature(a)).toBe(barsSignature([{ ...a[0] }]));
    expect(barsSignature(a)).not.toBe(barsSignature([{ label: "L", done: 2, missed: 0 }]));
  });
});

describe("[CF5-D] menú rápido: un throw de la action no tira Inicio", () => {
  // CF5-ZF3 (ZB-14): `thrownActionText` se fue; el menú usa `classifyThrown` del núcleo (un solo copy, `SAVE_COPY`).
  it("[CF5-ZF3-14] el menú rápido clasifica con `classifyThrown`: red, genérico y redirect/notFound se re-tiran", () => {
    expect(classifyThrown(new TypeError("Failed to fetch"))).toEqual({
      kind: "message",
      message: "No pudimos conectar. Revisá la conexión y probá de nuevo.",
    });
    expect(classifyThrown(Object.assign(new Error("x"), { digest: "123" }))).toEqual({
      kind: "message",
      message: "Algo falló al guardar. Probá de nuevo en un momento.",
    });
    expect(classifyThrown(Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/login;307;" }))).toEqual({
      kind: "rethrow",
    });
    expect(classifyThrown(Object.assign(new Error("NEXT_NOT_FOUND"), { digest: "NEXT_NOT_FOUND" }))).toEqual({ kind: "rethrow" });
    const menu = readFileSync("components/dashboard/recent-patient-menu.tsx", "utf8");
    expect(menu).toContain("classifyThrown(err");
    expect(menu).not.toMatch(/import \{[^}]*thrownActionText/);
  });

  it("los archivos de Inicio quedan en cero para el ratchet del guardado (CF5-A)", () => {
    const files = loadScanFiles([
      "components/dashboard/recent-patient-menu.tsx",
      "components/dashboard/sessions-chart.tsx",
      "components/screens/dashboard-screen.tsx",
    ]);
    const off = saveOffenders(files);
    expect(off, formatOffenders(off)).toEqual([]);
  });
});

describe("[CF5-ZF3] «Próximos turnos» y el título de Inicio (ZB-7, ZB-8)", () => {
  // NOW = martes 10-nov-2026 09:30 AR. Todo en TZ=UTC: el día sale de `datetime-ar`, no del host.
  const TODAY = "2026-11-10";
  it("[CF5-ZF3-7] hoy solo la hora; mañana «Mañana HH:MM»; otro día «jue 12/11 HH:MM»", () => {
    expect(nextApptTimeLabel(at("2026-11-10T13:00:00Z"), TODAY)).toBe("10:00");
    expect(nextApptTimeLabel(at("2026-11-11T12:00:00Z"), TODAY)).toBe("Mañana 09:00");
    expect(nextApptTimeLabel(at("2026-11-12T12:00:00Z"), TODAY)).toBe("jue 12/11 09:00");
    expect(nextApptTimeLabel(at("2026-11-13T12:00:00Z"), TODAY)).toBe("vie 13/11 09:00");
    // 23:30 AR del martes = 02:30 UTC del miércoles: sigue siendo HOY en AR (en UTC el host diría mañana).
    expect(nextApptTimeLabel(at("2026-11-11T02:30:00Z"), TODAY)).toBe("23:30");
    // 00:15 AR del miércoles = 03:15 UTC: mañana.
    expect(nextApptTimeLabel(at("2026-11-11T03:15:00Z"), TODAY)).toBe("Mañana 00:15");
    // Cambio de mes y de año.
    expect(nextApptTimeLabel(at("2026-12-01T11:05:00Z"), "2026-11-30")).toBe("Mañana 08:05");
    expect(nextApptTimeLabel(at("2027-01-02T20:00:00Z"), "2026-12-30")).toBe("sáb 02/01 17:00");
  });

  it("[CF5-ZF3-8] «Hoy hay» con números de todo el consultorio; «Hoy tenés» con los propios o sin dato", () => {
    expect(todayHeadlineLead("all")).toBe("Hoy hay");
    expect(todayHeadlineLead("own")).toBe("Hoy tenés");
    expect(todayHeadlineLead(undefined)).toBe("Hoy tenés");
  });
});
