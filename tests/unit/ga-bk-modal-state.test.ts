/**
 * GA WA2 · BK-K (plan GA §13, diseño `wip-20/ga-wa2-design.md` §C): lógica pura del modal «Nuevo turno».
 * Pedido de Martin (24-nov): «al seleccionar un profesional se deshabilita el servicio y me obliga a elegir horario;
 * tiene que ser al revés: el servicio libera días y horarios; lo de abajo depende de lo de arriba».
 * Corre igual en TZ=UTC y TZ=America/Argentina/Buenos_Aires (fechas por `lib/datetime-ar.ts`).
 */
import { describe, expect, it } from "vitest";
import {
  cellPendingLine,
  initialSchedule,
  notOfferedCopy,
  offeredByLine,
  otherServiceOptionLabel,
  pairState,
  pickedLine,
  practitionerGroupLabels,
  practitionerOptionGroups,
  reconcileServiceOnPractitionerChange,
  SCHEDULE_MISSING_ERROR,
  SCHEDULE_NEEDS_SERVICE_COPY,
  scheduleGate,
  scheduleSubmitError,
  serviceGroupLabels,
  serviceOptionGroups,
} from "@/lib/booking-modal-state";
import {
  manualEntryReducer,
  manualEntryView,
  MANUAL_ENTRY_INITIAL,
  nextDayWithFree,
  nextDayWithFreeLabel,
} from "@/lib/slot-picker-state";

const SERVICES = [
  { id: "s-kine", name: "Kinesiología", durationMin: 45 },
  { id: "s-osteo", name: "Osteopatía", durationMin: 60 },
  { id: "s-rpg", name: "RPG", durationMin: 50 },
  { id: "s-nadie", name: "Drenaje", durationMin: 30 },
];
const MAP: Record<string, readonly string[]> = {
  "pr-ana": ["s-kine"],
  "pr-luis": ["s-osteo", "s-kine"],
  "pr-marta": ["s-osteo", "s-rpg"],
};
const PRACTITIONERS = [{ id: "pr-ana" }, { id: "pr-luis" }, { id: "pr-marta" }, { id: "pr-sin-mapa" }];
const ids = (xs: ReadonlyArray<{ id: string }>) => xs.map((x) => x.id);

describe("[GA-BK-K1] serviceOptionGroups: el servicio nunca queda sin opciones", () => {
  it("con profesional y mapa: los suyos + los de otros con quién los atiende; nadie → afuera", () => {
    const g = serviceOptionGroups(SERVICES, MAP, "pr-ana");
    expect(g.flat).toBeNull();
    expect(ids(g.offered)).toEqual(["s-kine"]);
    expect(g.others.map((o) => [o.service.id, o.by])).toEqual([
      ["s-osteo", ["pr-luis", "pr-marta"]],
      ["s-rpg", ["pr-marta"]],
    ]);
  });

  it("el ya elegido que no atiende nadie se conserva con by vacío", () => {
    const g = serviceOptionGroups(SERVICES, MAP, "pr-ana", "s-nadie");
    expect(g.others.at(-1)).toEqual({ service: SERVICES[3], by: [] });
  });

  it("profesional sin servicios: grupo propio vacío pero hay opciones (la UI mantiene el aviso)", () => {
    const g = serviceOptionGroups(SERVICES, { ...MAP, "pr-x": [] }, "pr-x");
    expect(g.offered).toEqual([]);
    expect(g.others.length).toBe(3);
  });

  it("sin mapa, sin profesional o sin entrada del profesional → lista plana con todo", () => {
    expect(ids(serviceOptionGroups(SERVICES, undefined, "pr-ana").flat!)).toHaveLength(4);
    expect(ids(serviceOptionGroups(SERVICES, MAP, "").flat!)).toHaveLength(4);
    expect(ids(serviceOptionGroups(SERVICES, MAP, "pr-sin-mapa").flat!)).toHaveLength(4);
  });

  it("rótulos y opciones literales", () => {
    expect(serviceGroupLabels("Ana Pérez")).toEqual({ offered: "Servicios de Ana Pérez", others: "De otros profesionales" });
    expect(otherServiceOptionLabel("Osteopatía", ["Luis Gómez"])).toBe("Osteopatía — lo atiende Luis Gómez");
    expect(otherServiceOptionLabel("Osteopatía", ["Luis Gómez", "Marta Ruiz"])).toBe(
      "Osteopatía — lo atienden 2 profesionales"
    );
    expect(otherServiceOptionLabel("Drenaje", [])).toBe("Drenaje — no lo atiende ningún profesional");
  });
});

describe("[GA-BK-K2] practitionerOptionGroups", () => {
  it("con servicio: «Atienden» / «No atienden»; sin entrada en el mapa = atiende", () => {
    const g = practitionerOptionGroups(PRACTITIONERS, MAP, "s-osteo");
    expect(g.flat).toBeNull();
    expect(ids(g.offering)).toEqual(["pr-luis", "pr-marta", "pr-sin-mapa"]);
    expect(ids(g.others)).toEqual(["pr-ana"]);
    expect(practitionerGroupLabels("Osteopatía")).toEqual({
      offering: "Atienden Osteopatía",
      others: "No atienden Osteopatía",
    });
  });

  it("sin servicio o sin mapa → lista plana", () => {
    expect(ids(practitionerOptionGroups(PRACTITIONERS, MAP, "").flat!)).toHaveLength(4);
    expect(ids(practitionerOptionGroups(PRACTITIONERS, null, "s-osteo").flat!)).toHaveLength(4);
  });
});

describe("[GA-BK-K3] cambiar de profesional", () => {
  it("[GA-BK-K3] cambiar de profesional no borra el servicio", () => {
    expect(reconcileServiceOnPractitionerChange("s-osteo", MAP, "pr-ana")).toBe("s-osteo");
    expect(reconcileServiceOnPractitionerChange("s-kine", MAP, "pr-ana")).toBe("s-kine");
    expect(reconcileServiceOnPractitionerChange("", MAP, "pr-ana")).toBe("");
  });
});

describe("[GA-BK-K4] pairState: el chequeo en vivo gana sobre el mapa", () => {
  it("estados", () => {
    expect(pairState(MAP, "", "s-kine")).toBe("incomplete");
    expect(pairState(MAP, "pr-ana", "")).toBe("incomplete");
    expect(pairState(MAP, "pr-ana", "s-kine")).toBe("ok");
    expect(pairState(MAP, "pr-ana", "s-osteo")).toBe("notOffered");
    expect(pairState(MAP, "pr-sin-mapa", "s-osteo")).toBe("unknown");
    expect(pairState(undefined, "pr-ana", "s-osteo")).toBe("unknown");
  });

  it("probe true/false pisa al mapa; null/undefined lo deja", () => {
    expect(pairState(MAP, "pr-ana", "s-osteo", true)).toBe("ok");
    expect(pairState(MAP, "pr-ana", "s-kine", false)).toBe("notOffered");
    expect(pairState(MAP, "pr-ana", "s-osteo", null)).toBe("notOffered");
    expect(pairState(MAP, "pr-ana", "", true)).toBe("incomplete");
  });
});

describe("[GA-BK-K5] scheduleGate: lo de abajo depende de lo de arriba", () => {
  it("sin servicio → plegado aunque haya profesional", () => {
    expect(scheduleGate("", "pr-ana", "incomplete")).toBe("needService");
    expect(scheduleGate("", "", "incomplete")).toBe("needService");
  });
  it("servicio sin profesional → selector «cualquiera»", () => {
    expect(scheduleGate("s-osteo", "", "incomplete")).toBe("pickPractitioner");
  });
  it("par inválido → tarjeta; ok/unknown → horarios", () => {
    expect(scheduleGate("s-osteo", "pr-ana", "notOffered")).toBe("notOffered");
    expect(scheduleGate("s-kine", "pr-ana", "ok")).toBe("slots");
    expect(scheduleGate("s-osteo", "pr-sin-mapa", "unknown")).toBe("slots");
  });
  it("textos del bloque plegado", () => {
    expect(SCHEDULE_NEEDS_SERVICE_COPY).toEqual({
      title: "Fecha y hora",
      hint: "Se habilita al elegir el servicio",
      serviceHelp: "Elegí el servicio para ver días y horarios.",
    });
  });
});

describe("[GA-BK-K6] initialSchedule: celda vs botón", () => {
  it("desde una celda: día y hora en pared AR, truncado al minuto", () => {
    // 2026-10-05 12:00Z = lun 05/10 09:00 AR.
    const s = initialSchedule({ defaultISO: "2026-10-05T12:00:30.000Z", defaultDayKey: "2026-10-01", today: "2026-10-01" });
    expect(s.fromCell).toBe(true);
    expect(s.pickerDay).toBe("2026-10-05");
    expect(Date.parse(s.instantIso!)).toBe(Date.parse("2026-10-05T12:00:00.000Z"));
  });

  it("una celda a las 23:30 AR cae en ese día AR (no el día UTC)", () => {
    const s = initialSchedule({ defaultISO: "2026-10-06T02:30:00.000Z", today: "2026-10-01" });
    expect(s.pickerDay).toBe("2026-10-05");
  });

  it("desde el botón «Nuevo turno» o ?new=1: solo el día, sin hora", () => {
    expect(initialSchedule({ defaultDayKey: "2026-10-07", today: "2026-10-01" })).toEqual({
      instantIso: null,
      pickerDay: "2026-10-07",
      fromCell: false,
    });
    expect(initialSchedule({ defaultISO: "", defaultDayKey: null, today: "2026-10-01" })).toEqual({
      instantIso: null,
      pickerDay: "2026-10-01",
      fromCell: false,
    });
  });

  it("líneas «Elegido» y «Horario de la celda»", () => {
    expect(pickedLine("2026-10-05T12:00:00.000Z")).toBe("Elegido: lun 05/10 · 09:00");
    expect(cellPendingLine("2026-10-05T12:00:00.000Z")).toBe(
      "Horario de la celda: lun 05/10 · 09:00. Elegí el servicio para confirmarlo"
    );
  });
});

describe("[GA-BK-K7] guardado y tarjeta del par inválido", () => {
  const base = { serviceId: "s-osteo", practitionerId: "pr-ana", practitionerName: "Ana Pérez", serviceName: "Osteopatía" };

  it("sin horario va primero; después el par; sin servicio o profesional no es de esta validación", () => {
    expect(scheduleSubmitError({ ...base, instantIso: null, pair: "notOffered" })).toBe(SCHEDULE_MISSING_ERROR);
    expect(SCHEDULE_MISSING_ERROR).toBe("Elegí un horario de la lista o cargalo a mano con «¿Otro horario?».");
    expect(scheduleSubmitError({ ...base, instantIso: "2026-10-05T12:00:00.000Z", pair: "notOffered" })).toBe(
      "Ana Pérez no atiende Osteopatía: elegí otro servicio o un profesional que lo atienda."
    );
    expect(scheduleSubmitError({ ...base, instantIso: "2026-10-05T12:00:00.000Z", pair: "ok" })).toBeNull();
    expect(scheduleSubmitError({ ...base, instantIso: "2026-10-05T12:00:00.000Z", pair: "unknown" })).toBeNull();
    expect(scheduleSubmitError({ ...base, serviceId: "", instantIso: null, pair: "incomplete" })).toBeNull();
    expect(scheduleSubmitError({ ...base, practitionerId: "", instantIso: null, pair: "incomplete" })).toBeNull();
  });

  it("tarjeta: quién lo atiende y si hay selector «cualquiera»", () => {
    expect(notOfferedCopy({ practitionerName: "Ana Pérez", serviceName: "Osteopatía", byNames: ["Luis Gómez"] })).toEqual({
      title: "Ana Pérez no atiende Osteopatía.",
      lead: "Lo atiende Luis Gómez: elegí uno de sus horarios abajo, o habilitáselo en",
      showAnyPicker: true,
    });
    expect(notOfferedCopy({ practitionerName: "Ana", serviceName: "Drenaje", byNames: [] })).toEqual({
      title: "Ana no atiende Drenaje.",
      lead: "Ningún profesional lo atiende todavía: habilitáselo en",
      showAnyPicker: false,
    });
    expect(offeredByLine(["Luis Gómez", "Marta Ruiz", "Juan Paz"])).toBe("Lo atienden Luis Gómez, Marta Ruiz y Juan Paz");
    expect(offeredByLine([])).toBeNull();
  });
});

describe("[GA-BK-K8] hora manual plegada (D-BK-1)", () => {
  it("con selector: plegada hasta abrirla o editarla; sin selector nunca", () => {
    expect(manualEntryView(MANUAL_ENTRY_INITIAL, true).collapsed).toBe(true);
    const opened = manualEntryReducer(MANUAL_ENTRY_INITIAL, { type: "open" });
    expect(manualEntryView(opened, true).collapsed).toBe(false);
    const edited = manualEntryReducer(MANUAL_ENTRY_INITIAL, { type: "edit" });
    expect(manualEntryView(edited, true).collapsed).toBe(false);
    // Una vez editada queda abierta: otro «edit» no la pliega.
    expect(manualEntryView(manualEntryReducer(edited, { type: "edit" }), true).collapsed).toBe(false);
    // BK-U1 (D-BK-1, «queda abierta una vez editada»): editada, elegir después un chip NO la pliega; abierta sin
    // editar, sí (el chip es el horario y la línea «Elegido» lo muestra).
    expect(manualEntryView(manualEntryReducer(edited, { type: "picked" }), true).collapsed).toBe(false);
    expect(manualEntryView(manualEntryReducer(opened, { type: "picked" }), true).collapsed).toBe(true);
    expect(manualEntryView(MANUAL_ENTRY_INITIAL, false).collapsed).toBe(false);
  });
});

describe("[GA-BK-K9] próximo día con libres (no salta solo)", () => {
  const days = [
    { dayKey: "2026-11-09", free: 0, status: "full" },
    { dayKey: "2026-11-10", free: 0, status: "closed" },
    { dayKey: "2026-11-11", free: 0, status: "locked" },
    { dayKey: "2026-11-12", free: 6, status: "free" },
    { dayKey: "2026-11-13", free: 2, status: "free" },
  ];
  it("el primero estrictamente después, con libres y estado free", () => {
    expect(nextDayWithFree(days, "2026-11-09")).toBe("2026-11-12");
    expect(nextDayWithFree(days, "2026-11-12")).toBe("2026-11-13");
    expect(nextDayWithFree(days, "2026-11-13")).toBeNull();
    expect(nextDayWithFree([{ dayKey: "2026-11-10", free: 3, status: "past" }], "2026-11-09")).toBeNull();
    expect(nextDayWithFree([{ dayKey: "2026-11-10", free: 3 }], "2026-11-09")).toBe("2026-11-10");
  });
  it("rótulo con día de la semana del calendario", () => {
    expect(nextDayWithFreeLabel("2026-11-12")).toBe("Próximo día con horarios: jue 12/11 →");
  });
});
