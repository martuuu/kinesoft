/**
 * [CF4-PNK1..9] Piezas puras de los avisos push por evento (plan §31, diseño A.3/A.7): `lib/push-events-logic.ts` y
 * `lib/notification-prefs.ts`. Corre con TZ=UTC (script `npm test`): día y hora salen en hora AR aunque el host sea UTC.
 *
 *   [CF4-PNK1] Candidatos: sin etiqueta, del propio profesional y de hace más de 1 h → afuera; gana el último ref.
 *   [CF4-PNK2] Agregado: 20 altas → UN payload «Te agendaron 20 turnos».
 *   [CF4-PNK3] Candado: mismo día → «Del lun 9/11»; varios días → «Entre el … y el …».
 *   [CF4-PNK4] Movido: viejo → nuevo, URL del día nuevo, tag con el epoch.
 *   [CF4-PNK5] Llegó: «Llegó tu paciente», «Turno de las 10:30».
 *   [CF4-PNK6] Mezcla de tipos → «Cambiaron N turnos tuyos»; prefijos de tag por tipo.
 *   [CF4-PNK7] Sin PHI: ningún nombre del fixture aparece en ningún payload.
 *   [CF4-PNK8] `sanitizeNotificationPrefs` es total; `mergeNotificationPrefs` aplica solo booleanos conocidos.
 *   [CF4-PNK9] `isPatientOwnerRecipient` y `patientEventsPushPayload`.
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_NOTIFICATION_PREFS,
  mergeNotificationPrefs,
  PUSH_EVENT_KEYS,
  sanitizeNotificationPrefs,
} from "@/lib/notification-prefs";
import {
  bookingEventsPushPayload,
  bookingPushCandidates,
  hasBookingPushCandidates,
  isPatientOwnerRecipient,
  patientEventsPushPayload,
  prefKeyForBooking,
  PUSH_PAST_GRACE_MS,
  type BookingNotifyKind,
  type BookingPushItem,
} from "@/lib/push-events-logic";

// lun 9/11/2026 10:30 AR = 13:30Z.
const MON_1030 = new Date("2026-11-09T13:30:00.000Z");
const NOW = new Date("2026-11-08T12:00:00.000Z");
const TENANT = "Consultorio Sur";
const BY_SEC = { userId: "user-sec", practitionerId: null };

const ref = (over: Partial<{ bookingId: string; practitionerId: string; scheduledFor: Date; notify: BookingNotifyKind; prev: { practitionerId: string; scheduledFor: Date } | null }> = {}) => ({
  bookingId: "bk1",
  practitionerId: "pr1",
  scheduledFor: MON_1030,
  ...over,
});
const item = (over: Partial<BookingPushItem> = {}): BookingPushItem => ({
  bookingId: "bk1",
  kind: "created",
  scheduledFor: MON_1030,
  prevScheduledFor: null,
  ...over,
});
const plusDays = (d: Date, n: number, minutes = 0) => new Date(d.getTime() + n * 86_400_000 + minutes * 60_000);

describe("[CF4-PNK] avisos push por evento: lógica pura", () => {
  it("[CF4-PNK1] candidatos: sin etiqueta, propios y del pasado quedan afuera; gana el último ref", () => {
    const refs = [
      ref({ bookingId: "untagged" }),
      ref({ bookingId: "self", practitionerId: "pr-actor", notify: "created" }),
      ref({ bookingId: "old", notify: "cancelled", scheduledFor: new Date(NOW.getTime() - PUSH_PAST_GRACE_MS - 1) }),
      ref({ bookingId: "recent", notify: "cancelled", scheduledFor: new Date(NOW.getTime() - PUSH_PAST_GRACE_MS + 60_000) }),
      ref({ bookingId: "twice", notify: "created" }),
      ref({ bookingId: "twice", practitionerId: "pr2", notify: "moved", scheduledFor: plusDays(MON_1030, 1), prev: { practitionerId: "pr1", scheduledFor: MON_1030 } }),
    ];
    const by = { userId: "u-actor", practitionerId: "pr-actor" };
    const c = bookingPushCandidates(refs, by, NOW);
    expect([...c.keys()].sort()).toEqual(["pr1", "pr2"]);
    expect(c.get("pr1")!.map((i) => i.bookingId)).toEqual(["recent"]);
    expect(c.get("pr2")).toEqual([
      { bookingId: "twice", kind: "moved", scheduledFor: plusDays(MON_1030, 1), prevScheduledFor: MON_1030 },
    ]);
    // Movido a un horario pasado desde uno futuro: sigue contando (gana el más tardío).
    const back = bookingPushCandidates(
      [ref({ notify: "moved", scheduledFor: new Date("2026-11-01T13:30:00Z"), prev: { practitionerId: "pr1", scheduledFor: MON_1030 } })],
      BY_SEC,
      NOW
    );
    expect(back.get("pr1")).toHaveLength(1);

    expect(hasBookingPushCandidates([ref()], BY_SEC, NOW)).toBe(false);
    expect(hasBookingPushCandidates([ref({ practitionerId: "pr-actor", notify: "created" })], by, NOW)).toBe(false);
    expect(hasBookingPushCandidates([ref({ notify: "created" })], by, NOW)).toBe(true);
    // Paciente / sistema: by vacío avisa al profesional del turno.
    expect(hasBookingPushCandidates([ref({ notify: "cancelled" })], { userId: null, practitionerId: null }, NOW)).toBe(true);

    expect(prefKeyForBooking("created")).toBe("bookingForMe");
    expect(prefKeyForBooking("cancelled")).toBe("bookingChanged");
    expect(prefKeyForBooking("moved")).toBe("bookingChanged");
    expect(prefKeyForBooking("arrived")).toBe("patientArrived");
  });

  it("[CF4-PNK2] 20 altas en un commit → un solo payload «Te agendaron 20 turnos»", () => {
    const items = Array.from({ length: 20 }, (_, i) => item({ bookingId: `bk${String(i).padStart(2, "0")}`, scheduledFor: plusDays(MON_1030, 19 - i) }));
    const p = bookingEventsPushPayload(items, TENANT);
    expect(p).toEqual({
      title: "Te agendaron 20 turnos",
      body: "Desde el lun 9/11 · Consultorio Sur",
      // El primero por horario (bk19, el del lunes), no el primero del array.
      url: "/agenda?date=2026-11-09&view=timeline",
      tag: "bk-agg-bk19",
    });
    expect(bookingEventsPushPayload([item()], TENANT)).toEqual({
      title: "Turno nuevo para vos",
      body: "lun 9/11 · 10:30 · Consultorio Sur",
      url: "/agenda?date=2026-11-09&view=timeline",
      tag: "bk-new-bk1",
    });
  });

  it("[CF4-PNK3] candado: mismo día «Del …»; varios días «Entre el … y el …»; uno solo «Se canceló…»", () => {
    const sameDay = [0, 60, 120].map((m, i) => item({ bookingId: `c${i}`, kind: "cancelled", scheduledFor: new Date(MON_1030.getTime() + m * 60_000) }));
    expect(bookingEventsPushPayload(sameDay, TENANT)).toMatchObject({
      title: "Se cancelaron 3 turnos tuyos",
      body: "Del lun 9/11 · Consultorio Sur",
      tag: "bk-agg-c0",
    });
    const week = [0, 2, 4].map((d, i) => item({ bookingId: `w${i}`, kind: "cancelled", scheduledFor: plusDays(MON_1030, d) }));
    expect(bookingEventsPushPayload(week, TENANT)).toMatchObject({
      title: "Se cancelaron 3 turnos tuyos",
      body: "Entre el lun 9/11 y el vie 13/11 · Consultorio Sur",
    });
    expect(bookingEventsPushPayload([item({ kind: "cancelled" })], TENANT)).toEqual({
      title: "Se canceló un turno tuyo",
      body: "lun 9/11 · 10:30 · Consultorio Sur",
      url: "/agenda?date=2026-11-09&view=timeline",
      tag: "bk-cxl-bk1",
    });
  });

  it("[CF4-PNK4] movido: viejo → nuevo, URL del día nuevo, tag con el epoch; varios «Se movieron N…»", () => {
    // mar 10/11 09:00 AR = 12:00Z
    const to = new Date("2026-11-10T12:00:00.000Z");
    const p = bookingEventsPushPayload([item({ kind: "moved", scheduledFor: to, prevScheduledFor: MON_1030 })], TENANT);
    expect(p).toEqual({
      title: "Se movió un turno tuyo",
      body: "lun 9/11 10:30 → mar 10/11 09:00 · Consultorio Sur",
      url: "/agenda?date=2026-11-10&view=timeline",
      tag: `bk-mv-bk1-${to.getTime()}`,
    });
    expect(p.tag!.length).toBeLessThanOrEqual(64);
    const many = [1, 2].map((d, i) => item({ bookingId: `m${i}`, kind: "moved", scheduledFor: plusDays(MON_1030, d), prevScheduledFor: MON_1030 }));
    expect(bookingEventsPushPayload(many, TENANT)).toMatchObject({ title: "Se movieron 2 turnos tuyos", body: "Desde el mar 10/11 · Consultorio Sur" });
  });

  it("[CF4-PNK5] llegó: «Llegó tu paciente», hora del turno y agenda del día", () => {
    expect(bookingEventsPushPayload([item({ kind: "arrived" })], TENANT)).toEqual({
      title: "Llegó tu paciente",
      body: "Turno de las 10:30 · Consultorio Sur",
      url: "/agenda?date=2026-11-09&view=timeline",
      tag: "bk-arr-bk1",
    });
  });

  it("[CF4-PNK6] mezcla de tipos → «Cambiaron N turnos tuyos»; cada tipo con su prefijo de tag", () => {
    const mixed = [item({ bookingId: "a", kind: "created" }), item({ bookingId: "b", kind: "cancelled", scheduledFor: plusDays(MON_1030, 1) })];
    expect(bookingEventsPushPayload(mixed, TENANT)).toMatchObject({ title: "Cambiaron 2 turnos tuyos", body: "Desde el lun 9/11 · Consultorio Sur", tag: "bk-agg-a" });
    const tags = (["created", "cancelled", "moved", "arrived"] as const).map((kind) => bookingEventsPushPayload([item({ kind, prevScheduledFor: kind === "moved" ? MON_1030 : null })], TENANT).tag!);
    expect(tags.map((t) => t.split("-").slice(0, 2).join("-"))).toEqual(["bk-new", "bk-cxl", "bk-mv", "bk-arr"]);
    expect(new Set(tags).size).toBe(4);
  });

  it("[CF4-PNK7] sin PHI: ningún dato del paciente del fixture llega a un payload", () => {
    // Los refs reales no traen al paciente; acá se le cuelgan a propósito para probar que nada los copia.
    const patient = { firstName: "Zulema", lastName: "Quiroga", dni: "30111222", notes: "lumbalgia" };
    const refs = (["created", "cancelled", "moved", "arrived"] as const).map((notify, i) => ({
      ...ref({ bookingId: `p${i}`, notify, prev: { practitionerId: "pr1", scheduledFor: MON_1030 } }),
      patient,
    }));
    const c = bookingPushCandidates(refs, BY_SEC, NOW).get("pr1")!;
    const payloads = [
      bookingEventsPushPayload(c, TENANT),
      ...c.map((i) => bookingEventsPushPayload([i], TENANT)),
      patientEventsPushPayload({ patientId: "pat1", kind: "new", role: "assignee", tenantName: TENANT }),
      patientEventsPushPayload({ patientId: "pat1", kind: "new", role: "owner", tenantName: TENANT }),
      patientEventsPushPayload({ patientId: "pat1", kind: "assigned", role: "assignee", tenantName: TENANT }),
    ];
    const blob = JSON.stringify(payloads);
    for (const v of Object.values(patient)) expect(blob).not.toContain(v);
    // Ni el nombre del consultorio con saltos de línea rompe una línea.
    expect(bookingEventsPushPayload([item()], "Sur\n Norte").body).toBe("lun 9/11 · 10:30 · Sur Norte");
  });

  it("[CF4-PNK8] sanitizeNotificationPrefs es total; merge solo aplica booleanos conocidos", () => {
    const all = { push: { bookingForMe: true, bookingChanged: true, patientArrived: true, patientNew: true } };
    expect(DEFAULT_NOTIFICATION_PREFS).toEqual(all);
    expect(PUSH_EVENT_KEYS).toEqual(["bookingForMe", "bookingChanged", "patientArrived", "patientNew"]);
    for (const raw of [null, undefined, 3, "x", [], { push: null }, { push: [] }, { push: "no" }, {}]) {
      expect(sanitizeNotificationPrefs(raw)).toEqual(all);
    }
    expect(sanitizeNotificationPrefs({ push: { bookingForMe: false, patientNew: "false", extra: false }, other: 1 })).toEqual({
      push: { bookingForMe: false, bookingChanged: true, patientArrived: true, patientNew: true },
    });
    // No comparte referencias con el default (mutarlo no apaga a todos).
    const s = sanitizeNotificationPrefs(null);
    s.push.bookingForMe = false;
    expect(DEFAULT_NOTIFICATION_PREFS.push.bookingForMe).toBe(true);

    const cur = sanitizeNotificationPrefs({ push: { patientArrived: false } });
    const merged = mergeNotificationPrefs(cur, { push: { bookingChanged: false, patientArrived: true, nope: false } as never });
    expect(merged).toEqual({ push: { bookingForMe: true, bookingChanged: false, patientArrived: true, patientNew: true } });
    expect(cur.push.bookingChanged).toBe(true);
    expect(mergeNotificationPrefs(cur, {})).toEqual(cur);
  });

  it("[CF4-PNK9] Titular(es) para «Paciente nuevo» y payloads de paciente", () => {
    expect(isPatientOwnerRecipient({ role: "OWNER" })).toBe(true);
    expect(isPatientOwnerRecipient({ role: "PRACTITIONER", grantCoOwner: true })).toBe(true);
    expect(isPatientOwnerRecipient({ role: "PRACTITIONER", grantCoOwner: false })).toBe(false);
    expect(isPatientOwnerRecipient({ role: "PRACTITIONER" })).toBe(false);
    expect(isPatientOwnerRecipient({ role: "ADMIN", grantCoOwner: true })).toBe(false);
    expect(isPatientOwnerRecipient({ role: "ASSISTANT" })).toBe(false);

    expect(patientEventsPushPayload({ patientId: "pat1", kind: "new", role: "assignee", tenantName: TENANT })).toEqual({
      title: "Paciente nuevo a tu cargo",
      body: TENANT,
      url: "/pacientes/pat1",
      tag: "pt-new-pat1",
    });
    expect(patientEventsPushPayload({ patientId: "pat1", kind: "new", role: "owner", tenantName: TENANT })).toEqual({
      title: "Paciente nuevo",
      body: "Se cargó en Consultorio Sur",
      url: "/pacientes/pat1",
      tag: "pt-new-pat1",
    });
    expect(patientEventsPushPayload({ patientId: "pat1", kind: "assigned", role: "assignee", tenantName: TENANT })).toEqual({
      title: "Te asignaron un paciente",
      body: TENANT,
      url: "/pacientes/pat1",
      tag: "pt-asg-pat1",
    });
    // Un id con forma rara no arma un path.
    expect(patientEventsPushPayload({ patientId: "../x?y", kind: "new", role: "owner", tenantName: TENANT }).url).toBe("/pacientes");
  });
});
