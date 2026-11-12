/**
 * [PP-PUSH-U*] Piezas puras de los avisos al PACIENTE (plan §33 §5.1, D-PP-16, D-PP-17, G2) y el service worker.
 *
 *  U1  payload sin PHI: consultorio + fecha y hora; nunca servicio, profesional, plan, documento ni montos (campos
 *      trampa: la firma ni los recibe, y un caller que los cuele igual no los ve salir).
 *  U2  hora AR del cron horario con el host en UTC (el de Vercel): la hora del consultorio (6..11) ya llegó (≤,
 *      PP-W3F2: una corrida atrasada se recupera).
 *  U3  ventanas AR: hoy desde ahora y mañana entero, también de noche (23:30 AR = 02:30 UTC del día siguiente).
 *  U4  marcas de otro horario no cuentan (H-RSC-2 (b)).
 *  U5  preferencias del paciente: solo un `false` explícito apaga; la rama del staff no interfiere.
 *  U6  qué cambios de la agenda le avisan al paciente (consultorio sí, el propio paciente no; mismo horario no).
 *  U7  ícono: solo un path del mismo origen.
 *  U8  audiencia digital del mail.
 *  U9  service worker: ícono del consultorio, destino por defecto del portal y el aviso del staff igual que antes.
 *  U10 workflow de GitHub Actions: horario, secret y URL fuera de la línea de comandos.
 *
 * Corre con `TZ=UTC` (npm test): en AR-local los errores de zona se esconden.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import {
  arHourOf,
  isDayReminderHourNow,
  isDigitalAudience,
  nextDayWindowAR,
  patientChangeCandidates,
  patientNotificationPrefs,
  patientPushDedupeKey,
  patientPushIcon,
  patientPushPayload,
  PATIENT_PUSH_EVENTS,
  reminderMarkIsCurrent,
  sameDayWindowAR,
  type PatientPushInput,
} from "@/lib/patient-push-logic";

/** 12-nov-2026 08:30 AR = 11:30 UTC. */
const AT_0830_AR = new Date("2026-11-12T11:30:00.000Z");
const BOOKING = { id: "ckbooking0001", scheduledFor: new Date("2026-11-13T13:00:00.000Z") }; // vie 13/11 10:00 AR

describe("[PP-PUSH-U1] payload sin PHI", () => {
  const TRAPS = {
    serviceName: "Rehabilitación de rodilla",
    practitionerName: "Lic. Trampa Profesional",
    planName: "Plan Lumbalgia 10 sesiones",
    documentTitle: "Informe resonancia",
    amountCents: 4_500_000,
    diagnosis: "Hernia L5-S1",
    patientName: "Rigoberta Zapiola",
  };

  it.each(PATIENT_PUSH_EVENTS)("%s: título = consultorio, cuerpo con fecha y hora; ninguna trampa sale", (event) => {
    const input = {
      event,
      clinicName: "Kinesio Sur",
      slug: "kinesio-sur",
      logoPath: "/kinesio-sur/logo?v=1700000000000",
      booking: { ...BOOKING, prevScheduledFor: new Date("2026-11-12T13:00:00.000Z") },
      ...TRAPS,
    } as PatientPushInput;
    const p = patientPushPayload(input);
    expect(p.title).toBe("Kinesio Sur");
    expect(p.audience).toBe("patient");
    expect(p.icon).toBe("/kinesio-sur/logo?v=1700000000000");
    expect(p.url.startsWith("/portal/c/kinesio-sur")).toBe(true);
    const all = JSON.stringify(p);
    for (const v of Object.values(TRAPS)) expect(all).not.toContain(String(v));
    expect(all).not.toMatch(/\$|\d+,\d{2}|plan|servicio|profesional/i);
    if (event !== "document_shared") expect(p.body).toContain("10:00");
  });

  it("el cuerpo trae la fecha AR del turno, nunca «mañana» (el cron se puede atrasar)", () => {
    const p = patientPushPayload({ event: "reminder_24h", clinicName: "K", slug: "k-s", booking: BOOKING });
    expect(p.body).toBe("Recordatorio: tu turno es el vie 13/11 a las 10:00.");
    expect(p.body).not.toMatch(/mañana/i);
    expect(p.url).toBe("/portal/c/k-s/turnos/ckbooking0001");
  });

  it("D-PP-16: varios turnos del mismo evento = UN aviso con la cuenta y el primero", () => {
    const p = patientPushPayload({ event: "same_day", clinicName: "K", slug: "k-s", booking: BOOKING, count: 3 });
    expect(p.body).toBe("Hoy tenés 3 turnos, el primero a las 10:00.");
    expect(p.url).toBe("/portal/c/k-s/turnos");
    const k1 = patientPushDedupeKey("u1", "same_day", BOOKING.scheduledFor);
    const k2 = patientPushDedupeKey("u1", "same_day", new Date(BOOKING.scheduledFor.getTime() + 3600_000));
    expect(k1).toBe(k2);
    expect(patientPushDedupeKey("u1", "reminder_24h", BOOKING.scheduledFor)).not.toBe(k1);
    expect(patientPushDedupeKey("u2", "same_day", BOOKING.scheduledFor)).not.toBe(k1);
  });

  it("movido: horario viejo y nuevo; el tag cambia con el horario nuevo (dos movimientos = dos avisos)", () => {
    const prev = new Date("2026-11-12T13:00:00.000Z");
    const a = patientPushPayload({ event: "booking_moved", clinicName: "K", slug: "k-s", booking: { ...BOOKING, prevScheduledFor: prev } });
    expect(a.body).toBe("Tu turno del jue 12/11 a las 10:00 pasó al vie 13/11 a las 10:00.");
    const b = patientPushPayload({
      event: "booking_moved",
      clinicName: "K",
      slug: "k-s",
      booking: { id: BOOKING.id, scheduledFor: new Date("2026-11-13T14:00:00.000Z"), prevScheduledFor: prev },
    });
    expect(a.tag).not.toBe(b.tag);
  });

  it("slug con forma rara → link al hub (nunca un path con texto de afuera); nombre con saltos → una línea", () => {
    const p = patientPushPayload({ event: "document_shared", clinicName: "Kine\nBcc: x", slug: "../evil", booking: null });
    expect(p.url).toBe("/portal");
    expect(p.title).toBe("Kine Bcc: x");
  });
});

describe("[PP-PUSH-U2] hora AR del cron horario (TZ=UTC)", () => {
  // Con `TZ=UTC` (npm test) se confirma que el host no es AR; con `npm run test:tz-ar` el resto del bloque igual vale.
  it.runIf(process.env.TZ === "UTC")("el proceso corre en UTC (si no, este bloque no prueba nada)", () => {
    expect(new Date("2026-11-12T11:30:00.000Z").getHours()).toBe(11);
  });

  // PP-W3F2 (M2): la hora del consultorio YA LLEGADA (≤), no la igual: el de las 7 se recupera a las 8:30.
  it("08:30 AR (11:30 UTC): el consultorio de las 8 y el de las 7 (atrasado) sí; el de las 11 no", () => {
    expect(arHourOf(AT_0830_AR)).toBe(8);
    expect(isDayReminderHourNow(8, AT_0830_AR)).toBe(true);
    expect(isDayReminderHourNow(11, AT_0830_AR)).toBe(false);
    expect(isDayReminderHourNow(7, AT_0830_AR)).toBe(true);
  });

  it("bordes: 07:59 AR no es la hora 8; 08:00 sí; fuera de 6..11 o NULL nunca", () => {
    expect(isDayReminderHourNow(8, new Date("2026-11-12T10:59:59.000Z"))).toBe(false);
    expect(isDayReminderHourNow(8, new Date("2026-11-12T11:00:00.000Z"))).toBe(true);
    const at5 = new Date("2026-11-12T08:10:00.000Z");
    expect(arHourOf(at5)).toBe(5);
    expect(isDayReminderHourNow(5, at5)).toBe(false);
    expect(isDayReminderHourNow(12, new Date("2026-11-12T15:10:00.000Z"))).toBe(false);
    expect(isDayReminderHourNow(null, AT_0830_AR)).toBe(false);
    expect(isDayReminderHourNow(8.5, AT_0830_AR)).toBe(false);
  });
});

describe("[PP-PUSH-U3] ventanas AR", () => {
  it("mismo día: desde ahora hasta la medianoche AR", () => {
    const w = sameDayWindowAR(AT_0830_AR);
    expect(w.dayKey).toBe("2026-11-12");
    expect(w.from.toISOString()).toBe(AT_0830_AR.toISOString());
    expect(w.dayStart.toISOString()).toBe("2026-11-12T03:00:00.000Z");
    expect(w.to.toISOString()).toBe("2026-11-13T03:00:00.000Z");
  });

  it("24 h: mañana entero; a las 23:30 AR (02:30 UTC del día siguiente) «mañana» sigue siendo el día AR + 1", () => {
    const w = nextDayWindowAR(AT_0830_AR);
    expect(w.dayKey).toBe("2026-11-13");
    expect(w.from.toISOString()).toBe("2026-11-13T03:00:00.000Z");
    expect(w.to.toISOString()).toBe("2026-11-14T03:00:00.000Z");
    const late = nextDayWindowAR(new Date("2026-11-13T02:30:00.000Z")); // 12-nov 23:30 AR
    expect(late.dayKey).toBe("2026-11-13");
    const eom = nextDayWindowAR(new Date("2026-11-30T12:00:00.000Z"));
    expect(eom.dayKey).toBe("2026-12-01");
  });
});

describe("[PP-PUSH-U4] marcas de otro horario no cuentan (H-RSC-2 (b))", () => {
  it("mismo día: una marca de ayer no frena el aviso de hoy; una de hoy sí", () => {
    const yesterday = new Date("2026-11-11T11:05:00.000Z");
    const today = new Date("2026-11-12T11:05:00.000Z");
    expect(reminderMarkIsCurrent("same_day", null, BOOKING.scheduledFor, AT_0830_AR)).toBe(false);
    expect(reminderMarkIsCurrent("same_day", yesterday, BOOKING.scheduledFor, AT_0830_AR)).toBe(false);
    expect(reminderMarkIsCurrent("same_day", today, BOOKING.scheduledFor, AT_0830_AR)).toBe(true);
  });

  it("24 h: la marca vale si es de hasta 48 h antes del turno; un turno movido a la semana siguiente vuelve a avisar", () => {
    const sentAt = new Date("2026-11-12T11:00:00.000Z"); // 26 h antes del turno de BOOKING
    expect(reminderMarkIsCurrent("24h", sentAt, BOOKING.scheduledFor, AT_0830_AR)).toBe(true);
    const movedTo = new Date("2026-11-20T13:00:00.000Z");
    expect(reminderMarkIsCurrent("24h", sentAt, movedTo, AT_0830_AR)).toBe(false);
  });
});

describe("[PP-PUSH-U5] preferencias del paciente (G2: lo apaga en Ajustes)", () => {
  it.each([
    ["NULL", null, true],
    ["objeto vacío", {}, true],
    ["solo la rama del staff", { push: { bookingForMe: false } }, true],
    ["rama del paciente rota", { patient: "no" }, true],
    ["dayReminder no booleano", { patient: { dayReminder: "false" } }, true],
    ["array", [], true],
    ["apagado explícito", { patient: { dayReminder: false } }, false],
    ["prendido explícito", { patient: { dayReminder: true }, push: { patientNew: false } }, true],
  ])("%s → dayReminder %s", (_l, raw, expected) => {
    expect(patientNotificationPrefs(raw).dayReminder).toBe(expected);
  });
});

describe("[PP-PUSH-U6] qué cambios de la agenda le avisan al paciente", () => {
  const now = new Date("2026-11-12T12:00:00.000Z");
  const future = new Date("2026-11-14T13:00:00.000Z");
  const staff = { userId: "staff-1", practitionerId: null };

  it("cancelado o movido de horario por el equipo → sí; por el paciente (`userId: null`) o sin `by` → no", () => {
    const refs = [
      { bookingId: "b1", scheduledFor: future, notify: "cancelled" as const },
      { bookingId: "b2", scheduledFor: future, prev: { scheduledFor: new Date("2026-11-13T13:00:00.000Z") }, notify: "moved" as const },
    ];
    expect(patientChangeCandidates(refs, staff, now).map((c) => [c.bookingId, c.kind])).toEqual([
      ["b1", "cancelled"],
      ["b2", "moved"],
    ]);
    expect(patientChangeCandidates(refs, { userId: null }, now)).toEqual([]);
    expect(patientChangeCandidates(refs, undefined, now)).toEqual([]);
  });

  it("mismo horario (cambió el profesional o la sala), turno pasado, alta, «Llegó» o sin etiqueta → no", () => {
    const refs = [
      { bookingId: "b1", scheduledFor: future, prev: { scheduledFor: future }, notify: "moved" as const },
      { bookingId: "b2", scheduledFor: new Date("2026-11-12T11:00:00.000Z"), notify: "cancelled" as const },
      { bookingId: "b3", scheduledFor: future, notify: "created" as const },
      { bookingId: "b4", scheduledFor: future, notify: "arrived" as const },
      { bookingId: "b5", scheduledFor: future },
    ];
    expect(patientChangeCandidates(refs, staff, now)).toEqual([]);
  });

  it("el mismo turno dos veces en el lote → un candidato", () => {
    const r = { bookingId: "b1", scheduledFor: future, notify: "cancelled" as const };
    expect(patientChangeCandidates([r, r], staff, now)).toHaveLength(1);
  });
});

describe("[PP-PUSH-U7] ícono: solo un path del mismo origen", () => {
  it.each([
    ["/kinesio-sur/logo?v=1", "/kinesio-sur/logo?v=1"],
    ["https://evil.test/x.png", null],
    ["//evil.test/x.png", null],
    ["/\\evil.test", null],
    ["/a b", null],
    ["", null],
    [null, null],
    [`/${"a".repeat(300)}`, null],
  ])("%s → %s", (raw, expected) => {
    expect(patientPushIcon(raw as string | null)).toBe(expected);
  });
});

describe("[PP-PUSH-U8] audiencia digital del mail", () => {
  it("cuenta del portal o turno del turnero sí; ficha cargada por el consultorio sin cuenta no", () => {
    expect(isDigitalAudience({ patientUserId: "u1", idempotencyKey: "abc" })).toBe(true);
    expect(isDigitalAudience({ patientUserId: null, idempotencyKey: "pub:x:y" })).toBe(true);
    expect(isDigitalAudience({ patientUserId: null, idempotencyKey: "0f4b-uuid-del-drawer" })).toBe(false);
  });
});

// ── Service worker ───────────────────────────────────────────────────────────────────────────────────────────────

const SW_SRC = readFileSync(resolve(process.cwd(), "public/sw.js"), "utf8");
const ORIGIN = "https://app.kinesoft.test";

function loadSw(windows: Array<{ url: string; focus: () => Promise<unknown>; navigate: (u: string) => Promise<unknown> }> = []) {
  const listeners: Record<string, (e: unknown) => void> = {};
  const log = { notifications: [] as Array<{ title: string; options: Record<string, unknown> }>, opened: [] as string[] };
  const self = {
    location: new URL(`${ORIGIN}/sw.js`),
    addEventListener: (t: string, fn: (e: unknown) => void) => void (listeners[t] = fn),
    clients: { matchAll: async () => windows, openWindow: async (u: string) => void log.opened.push(u), claim: async () => {} },
    registration: { showNotification: async (title: string, options: Record<string, unknown>) => void log.notifications.push({ title, options }) },
  };
  vm.runInContext(SW_SRC, vm.createContext({ self, caches: {}, URL, Promise, fetch: () => Promise.resolve({}) }), { filename: "sw.js" });
  return { listeners, log };
}

function pushEvent(data: unknown) {
  const waits: Promise<unknown>[] = [];
  return {
    event: { data: { json: () => data }, waitUntil: (p: Promise<unknown>) => void waits.push(p) },
    done: () => Promise.all(waits),
  };
}

describe("[PP-PUSH-U9] service worker · aviso al paciente", () => {
  it("ícono del consultorio, URL del portal y la marca `audience` en `data`", async () => {
    const sw = loadSw();
    const p = patientPushPayload({ event: "same_day", clinicName: "Kinesio Sur", slug: "kinesio-sur", logoPath: "/kinesio-sur/logo?v=9", booking: BOOKING });
    const e = pushEvent(p);
    sw.listeners.push(e.event);
    await e.done();
    expect(sw.log.notifications).toEqual([
      {
        title: "Kinesio Sur",
        options: {
          body: "Hoy te esperamos a las 10:00.",
          icon: "/kinesio-sur/logo?v=9",
          tag: p.tag,
          data: { url: "/portal/c/kinesio-sur/turnos/ckbooking0001", audience: "patient" },
        },
      },
    ]);
  });

  it.each([
    ["ícono de otro host", { icon: "https://evil.test/i.png" }],
    ["ícono protocol-relative", { icon: "//evil.test/i.png" }],
    ["sin ícono", { icon: null }],
  ])("%s → ícono de la app", async (_l, extra) => {
    const sw = loadSw();
    const e = pushEvent({ title: "K", body: "b", url: "/portal", audience: "patient", ...extra });
    sw.listeners.push(e.event);
    await e.done();
    expect(sw.log.notifications[0]!.options.icon).toBe("/icons/icon-192.png?v=2");
  });

  it("URL rota del paciente → /portal (no el panel del staff); al tocar también", async () => {
    const sw = loadSw();
    const e = pushEvent({ title: "K", body: "b", url: "https://evil.test", audience: "patient" });
    sw.listeners.push(e.event);
    await e.done();
    expect(sw.log.notifications[0]!.options.data).toEqual({ url: "/portal", audience: "patient" });

    const waits: Promise<unknown>[] = [];
    sw.listeners.notificationclick({
      notification: { close: () => {}, data: { url: "//evil.test", audience: "patient" } },
      waitUntil: (p: Promise<unknown>) => void waits.push(p),
    });
    await Promise.all(waits);
    expect(sw.log.opened).toEqual(["/portal"]);
  });

  it("el aviso del staff no cambia: sin `audience`, ícono de la app y `/dashboard` por defecto", async () => {
    const sw = loadSw();
    const e = pushEvent({ title: "Nuevo turno online", body: "x", url: "//evil.test", icon: "/otro/logo" });
    sw.listeners.push(e.event);
    await e.done();
    expect(sw.log.notifications[0]!.options).toEqual({ body: "x", icon: "/icons/icon-192.png?v=2", data: { url: "/dashboard" } });
  });
});

describe("[PP-W3F2u] M2 del revisor de W3: el aviso del mismo día se recupera si la corrida se atrasa", () => {
  it("una corrida a las 9 o a las 12 AR todavía avisa a un consultorio de las 8 (≤); antes de su hora no", () => {
    // 08:30 AR: los de las 6, 7 y 8 sí (una corrida perdida o atrasada se recupera en la siguiente); los de las 9 y 11 no.
    for (const h of [6, 7, 8]) expect(isDayReminderHourNow(h, AT_0830_AR), String(h)).toBe(true);
    for (const h of [9, 11]) expect(isDayReminderHourNow(h, AT_0830_AR), String(h)).toBe(false);
    // 12:10 AR (15:10 UTC, la última corrida del workflow): el de las 11 se recupera; la hora del consultorio sigue
    // siendo 6..11 (CHECK de M27): 12 nunca es una hora válida de consultorio.
    const at1210 = new Date("2026-11-12T15:10:00.000Z");
    expect(isDayReminderHourNow(11, at1210)).toBe(true);
    expect(isDayReminderHourNow(12, at1210)).toBe(false);
  });

  it("el workflow corre de 06 a 12 AR (09..15 UTC): una corrida más para recuperar la de las 11", () => {
    const yml = readFileSync(resolve(process.cwd(), ".github/workflows/cron-hourly.yml"), "utf8");
    expect(yml).toMatch(/cron:\s*"7 9-15 \* \* \*"/);
  });
});

describe("[PP-PUSH-U10] workflow `cron-hourly.yml`", () => {
  const yml = readFileSync(resolve(process.cwd(), ".github/workflows/cron-hourly.yml"), "utf8");

  it("corre cada hora de 6 a 12 AR (09..15 UTC: la ventana 6..11 + una de recuperación) y se puede disparar a mano", () => {
    expect(yml).toMatch(/cron:\s*"7 9-15 \* \* \*"/);
    expect(yml).toContain("workflow_dispatch:");
  });

  it("el secret y la URL salen de GitHub (secrets/vars), por env y nunca en la línea de comandos", () => {
    expect(yml).toContain("CRON_SECRET: ${{ secrets.CRON_SECRET }}");
    expect(yml).toMatch(/CRON_HOURLY_URL: \$\{\{ secrets\.CRON_HOURLY_URL \|\| vars\.CRON_HOURLY_URL \}\}/);
    expect(yml).toContain("Authorization: Bearer %s");
    expect(yml).toContain("-H @-");
    expect(yml).not.toMatch(/-H\s+"Authorization/);
    expect(yml).toContain("permissions: {}");
  });
});
