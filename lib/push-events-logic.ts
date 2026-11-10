/**
 * CF4 (plan §31, diseño A.2/A.3, D-CF4-2/3): piezas PURAS de los avisos push por evento (turno nuevo para vos,
 * cancelado o movido, llegó tu paciente, paciente nuevo). Sin Prisma, sin env, sin red: las usan el paso 4 del hook
 * (`lib/push-events-internal.ts`), el panel «Avisos» y los tests.
 *
 * Qué viaja y por qué (D-CF2-11): la notificación se ve en la PANTALLA BLOQUEADA, la lee cualquiera con el celular en
 * la mano. Por eso ninguna función de acá recibe al paciente (ni nombre, ni DNI, ni servicio, que puede ser clínico):
 * solo día, hora y consultorio. Un cambio futuro no puede colar un nombre por descuido sin cambiar la firma.
 *
 * Tags con prefijo por tipo (`bk-new-`, `bk-cxl-`, `bk-mv-`, `bk-arr-`, `bk-agg-`, `pt-new-`, `pt-asg-`): el service
 * worker reemplaza EN SILENCIO una notificación con el mismo tag (`public/sw.js`, sin `renotify`). Si la cancelación
 * usara el tag del alta, reemplazaría «Turno nuevo para vos» sin sonar y el profesional no se enteraría.
 */
import { bookingAgendaUrl, bookingWhenAR } from "@/lib/booking-pro-notify-logic";
import type { PushEventKey } from "@/lib/notification-prefs";
import type { PushPayload } from "@/lib/web-push-types";

export type BookingNotifyKind = "created" | "cancelled" | "moved" | "arrived";

/** Quién hizo el cambio. `userId` null = el paciente o el sistema (se avisa a quien corresponda). */
export type BookingChangeBy = { userId: string | null; practitionerId: string | null };

/**
 * D-CF4-3: un evento de un turno de hace más de 1 h no se avisa (cerrar la agenda de ayer, cancelar en lote lo viejo,
 * cargar sesiones pasadas de un plan): sería ruido en el celular sobre algo que ya ocurrió.
 */
export const PUSH_PAST_GRACE_MS = 60 * 60_000;

export type BookingPushItem = {
  bookingId: string;
  kind: BookingNotifyKind;
  scheduledFor: Date;
  prevScheduledFor: Date | null;
};

type TaggableRef = {
  bookingId: string;
  practitionerId: string;
  scheduledFor: Date;
  prev?: { scheduledFor: Date } | null;
  notify?: BookingNotifyKind;
};

/**
 * Refs etiquetados → candidatos por `practitionerId` (el profesional que ATIENDE el turno después del cambio). 0 queries.
 * Descarta: refs sin `notify` (notas, cobro, «Llamar», «En atención»: no avisan), los del propio profesional que hizo
 * el cambio (`by.practitionerId`) y los del pasado (D-CF4-3). Si un mismo turno viene dos veces en el commit, gana el
 * ÚLTIMO ref (es el estado final; por ejemplo, un alta y un movimiento en la misma operación).
 */
export function bookingPushCandidates(
  refs: ReadonlyArray<TaggableRef>,
  by: BookingChangeBy,
  now: Date
): Map<string, BookingPushItem[]> {
  const last = new Map<string, TaggableRef>();
  for (const r of refs) {
    if (!r || !r.bookingId) continue;
    // `delete` + `set`: el orden de salida es el del último ref, no el del primero.
    last.delete(r.bookingId);
    last.set(r.bookingId, r);
  }
  const floor = now.getTime() - PUSH_PAST_GRACE_MS;
  const out = new Map<string, BookingPushItem[]>();
  for (const r of last.values()) {
    if (!r.notify) continue;
    if (by.practitionerId && r.practitionerId === by.practitionerId) continue;
    const prev = r.prev?.scheduledFor ?? null;
    // Un movimiento cuenta por el más tardío de los dos horarios: pasar un turno de mañana a ayer (corrección de carga)
    // sigue siendo un cambio sobre algo futuro para el profesional.
    const when = Math.max(r.scheduledFor.getTime(), prev && r.notify === "moved" ? prev.getTime() : -Infinity);
    if (!(when >= floor)) continue;
    const item: BookingPushItem = {
      bookingId: r.bookingId,
      kind: r.notify,
      scheduledFor: r.scheduledFor,
      prevScheduledFor: r.notify === "moved" ? prev : null,
    };
    const list = out.get(r.practitionerId);
    if (list) list.push(item);
    else out.set(r.practitionerId, [item]);
  }
  return out;
}

/** El chequeo barato del hook, ANTES del `import()` del paso 4: sin candidatos, 0 sentencias y ni se carga el módulo. */
export function hasBookingPushCandidates(refs: ReadonlyArray<TaggableRef>, by: BookingChangeBy, now: Date): boolean {
  if (!refs.some((r) => r?.notify)) return false;
  return bookingPushCandidates(refs, by, now).size > 0;
}

/** Qué preferencia gobierna cada tipo (A.6). */
export function prefKeyForBooking(kind: BookingNotifyKind): PushEventKey {
  switch (kind) {
    case "created":
      return "bookingForMe";
    case "cancelled":
    case "moved":
      return "bookingChanged";
    case "arrived":
      return "patientArrived";
  }
}

/** Controles, saltos y separadores de línea → espacio; espacios colapsados. El nombre del consultorio lo escribe el Titular. */
function oneLine(s: string | null | undefined): string {
  return (s ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim();
}

/** Recorta por code point (no parte un emoji) con «…». */
function clip(s: string, max: number): string {
  const chars = Array.from(s);
  return chars.length <= max ? s : `${chars.slice(0, max - 1).join("").trimEnd()}…`;
}

/** Mismo techo que el aviso de CF2 (`booking-pro-notify-logic`): el SW recorta el cuerpo a 160. */
const PUSH_TENANT_MAX = 80;

function withTenant(text: string, tenantName: string): string {
  const tenant = clip(oneLine(tenantName), PUSH_TENANT_MAX);
  return tenant ? `${text} · ${tenant}` : text;
}

/**
 * UN payload por destinatario por commit (A.3): un plan de 20 sesiones o un candado que cancela 5 turnos suena una vez,
 * no 20. No recibe al paciente (D-CF2-11). `items` no vacío (lo garantiza el caller); vacío devuelve un genérico.
 */
export function bookingEventsPushPayload(items: readonly BookingPushItem[], tenantName: string): PushPayload {
  const sorted = [...items].sort(
    (a, b) => a.scheduledFor.getTime() - b.scheduledFor.getTime() || a.bookingId.localeCompare(b.bookingId)
  );
  const first = sorted[0];
  if (!first) {
    return { title: "Cambiaron turnos tuyos", body: withTenant("Revisá tu agenda", tenantName), url: "/agenda" };
  }
  const w = bookingWhenAR(first.scheduledFor);
  const url = bookingAgendaUrl(w.dayKey);
  const n = sorted.length;

  if (n === 1) {
    switch (first.kind) {
      case "created":
        return { title: "Turno nuevo para vos", body: withTenant(`${w.dayLabel} · ${w.time}`, tenantName), url, tag: `bk-new-${first.bookingId}` };
      case "cancelled":
        return { title: "Se canceló un turno tuyo", body: withTenant(`${w.dayLabel} · ${w.time}`, tenantName), url, tag: `bk-cxl-${first.bookingId}` };
      case "arrived":
        return { title: "Llegó tu paciente", body: withTenant(`Turno de las ${w.time}`, tenantName), url, tag: `bk-arr-${first.bookingId}` };
      case "moved": {
        const to = `${w.dayLabel} ${w.time}`;
        const from = first.prevScheduledFor ? bookingWhenAR(first.prevScheduledFor) : null;
        const text = from ? `${from.dayLabel} ${from.time} → ${to}` : to;
        // El epoch en el tag: dos movimientos seguidos del mismo turno son dos avisos (el segundo suena), pero el
        // reintento de UN movimiento reemplaza al anterior.
        return { title: "Se movió un turno tuyo", body: withTenant(text, tenantName), url, tag: `bk-mv-${first.bookingId}-${first.scheduledFor.getTime()}` };
      }
    }
  }

  const tag = `bk-agg-${first.bookingId}`;
  const kinds = new Set(sorted.map((i) => i.kind));
  const only = kinds.size === 1 ? first.kind : null;
  const since = withTenant(`Desde el ${w.dayLabel}`, tenantName);
  if (only === "created") return { title: `Te agendaron ${n} turnos`, body: since, url, tag };
  if (only === "cancelled") {
    const lastW = bookingWhenAR(sorted[n - 1].scheduledFor);
    const range = lastW.dayKey === w.dayKey ? `Del ${w.dayLabel}` : `Entre el ${w.dayLabel} y el ${lastW.dayLabel}`;
    return { title: `Se cancelaron ${n} turnos tuyos`, body: withTenant(range, tenantName), url, tag };
  }
  if (only === "moved") return { title: `Se movieron ${n} turnos tuyos`, body: since, url, tag };
  return { title: `Cambiaron ${n} turnos tuyos`, body: since, url, tag };
}

/** Solo ids con forma de cuid/uuid entran a la URL: nunca se arma un path con texto de afuera. */
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Paciente nuevo / asignado (D-CF4-2). Sin el nombre del paciente (pantalla bloqueada): la URL lleva el id y la ficha
 * se abre con sesión.
 */
export function patientEventsPushPayload(p: {
  patientId: string;
  kind: "new" | "assigned";
  role: "assignee" | "owner";
  tenantName: string;
}): PushPayload {
  const url = ID_RE.test(p.patientId) ? `/pacientes/${p.patientId}` : "/pacientes";
  const tenant = clip(oneLine(p.tenantName), PUSH_TENANT_MAX);
  if (p.kind === "assigned") {
    return { title: "Te asignaron un paciente", body: tenant, url, tag: `pt-asg-${p.patientId}` };
  }
  if (p.role === "assignee") {
    return { title: "Paciente nuevo a tu cargo", body: tenant, url, tag: `pt-new-${p.patientId}` };
  }
  return { title: "Paciente nuevo", body: tenant ? `Se cargó en ${tenant}` : "Se cargó en el consultorio", url, tag: `pt-new-${p.patientId}` };
}

/**
 * Titular(es) para «Paciente nuevo» (D-CF4-2): el OWNER y el co-titular (PRACTITIONER con `grantCoOwner`, CF3b). El
 * Administrador/a (ADMIN) queda afuera aunque la campana lo incluya (`notifyTenantOwners`): no atiende ni es dueño.
 */
export function isPatientOwnerRecipient(m: { role: string; grantCoOwner?: boolean | null }): boolean {
  return m.role === "OWNER" || (m.role === "PRACTITIONER" && m.grantCoOwner === true);
}
