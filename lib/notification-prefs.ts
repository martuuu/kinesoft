/**
 * CF4 (plan §31, diseño A.3, D-CF4-1): preferencias de avisos push POR PERSONA, en `UserPreferences.notificationPrefs`
 * (M25, JSONB nullable). Las mismas en todos sus consultorios: el dispositivo también es de la persona (M21).
 *
 * Sin imports a propósito: lo usan el server (`lib/push-events-internal.ts`, el loader de `/configuracion`, la action de
 * `lib/preferences.ts`) y el panel cliente «Avisos». Nada de acá puede arrastrar Prisma ni env a un bundle de cliente.
 *
 * `NULL` en la base = todo prendido (D-CF4-1): en la práctica «prendido» quiere decir «cuando la persona active un
 * dispositivo», porque el push solo llega a dispositivos registrados.
 */

/** Los cuatro eventos que se pueden apagar (A.6). El orden es el de la pantalla. */
export const PUSH_EVENT_KEYS = ["bookingForMe", "bookingChanged", "patientArrived", "patientNew"] as const;
export type PushEventKey = (typeof PUSH_EVENT_KEYS)[number];

export type NotificationPrefs = { push: Record<PushEventKey, boolean> };

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = Object.freeze({
  push: Object.freeze({ bookingForMe: true, bookingChanged: true, patientArrived: true, patientNew: true }),
}) as NotificationPrefs;

function freshDefaults(): NotificationPrefs {
  return { push: { ...DEFAULT_NOTIFICATION_PREFS.push } };
}

/**
 * TOTAL: cualquier cosa que venga de la base (NULL, un JSON viejo, uno roto a mano) da un objeto completo. Claves
 * desconocidas se descartan; un valor que no es booleano cae al default (prendido). Por qué el default y no `false`:
 * apagar un aviso es una decisión explícita de la persona; un dato corrupto no puede silenciarla sin que lo sepa.
 */
export function sanitizeNotificationPrefs(raw: unknown): NotificationPrefs {
  const out = freshDefaults();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const push = (raw as { push?: unknown }).push;
  if (!push || typeof push !== "object" || Array.isArray(push)) return out;
  for (const k of PUSH_EVENT_KEYS) {
    const v = (push as Record<string, unknown>)[k];
    if (typeof v === "boolean") out.push[k] = v;
  }
  return out;
}

export type NotificationPrefsPatch = { push?: Partial<Record<PushEventKey, boolean>> };

/** Aplica un patch (ya validado por zod en la action) sobre las actuales. Puro: devuelve un objeto nuevo y completo. */
export function mergeNotificationPrefs(cur: NotificationPrefs, patch: NotificationPrefsPatch): NotificationPrefs {
  const out = sanitizeNotificationPrefs(cur);
  const p = patch?.push;
  if (p && typeof p === "object") {
    for (const k of PUSH_EVENT_KEYS) {
      const v = p[k];
      if (typeof v === "boolean") out.push[k] = v;
    }
  }
  return out;
}
