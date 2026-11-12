"use server";

/**
 * [PP · PUSH] Avisos al celular del PACIENTE desde el portal (plan §33 §5.1, D-PP-16, G2). Reusa `PushSubscription`
 * (M21: por PERSONA, SERVICE_ONLY, sin `tenantId` ni policies) y la regla de dispositivos de ADR-039 / D-CF2-12.
 *
 * Identidad (C-PP1): el `userId` sale SIEMPRE de `getPortalUser()` (sesión verificada); ninguna action recibe un
 * `userId`, un `tenantId` ni un `patientId`. Una cuenta del equipo, superadmin o deshabilitada (`denied`) no registra
 * nada acá: el staff tiene su propia pantalla (Configuración › Avisos) y sus propias reglas.
 *
 * D-PP-16: una sola instalación. El dispositivo es de la persona (no del consultorio): el paciente con dos
 * consultorios recibe los avisos de los dos en el mismo teléfono, y el envío deduplica por persona + evento
 * (`lib/patient-push-events-internal.ts`). Se reusa la cookie `ks_push_sub` del staff: `/api/auth/sign-out` la usa
 * para borrar ESTE dispositivo al salir (si no, un teléfono compartido seguiría avisando a quien se fue).
 *
 * El endpoint se valida con `parsePushSubscriptionInput` (https, host de un push service conocido, claves con la forma
 * del CHECK de M21): sin eso cualquier cuenta del portal podría hacer que el server le pegue a un host suyo (SSRF).
 *
 * Exporta SOLO funciones async (AGENTS §4). Tipos en `lib/patient-push-logic.ts` (`PortalPushSettings`).
 */
import { Prisma } from "@prisma/client";
import { cookies, headers } from "next/headers";
import { z } from "zod";
import { prismaService } from "@/lib/db";
import { webPushVapid } from "@/lib/env";
import { logger } from "@/lib/logger";
import { getPortalUser } from "@/lib/portal-identity-internal";
import { patientNotificationPrefs, PATIENT_PREFS_KEY, type PortalPushSettings } from "@/lib/patient-push-logic";
import type { ActionResult } from "@/lib/validation";
import { upsertPushDevice } from "@/lib/web-push-internal";
import {
  parsePushSubscriptionInput,
  PUSH_ENDPOINT_MAX,
  PUSH_SUB_COOKIE,
  pushDeviceLabel,
  type PushSubscriptionInput,
} from "@/lib/web-push-types";

const NO_SESSION = "Tu sesión venció. Volvé a entrar.";
const DENIED = "Esta cuenta no puede usar el portal de pacientes.";
const UNSUPPORTED_BROWSER = "Este navegador no es compatible con los avisos al celular.";
const SAVE_FAILED = "No pudimos activar los avisos en este dispositivo. Probá de nuevo.";
const PREFS_FAILED = "No pudimos guardar el cambio. Probá de nuevo.";
const INVALID = "No encontramos ese dispositivo.";

/** Misma vida que la cookie del staff (`lib/web-push-actions.ts`): la del dispositivo, no la de la sesión. */
const PUSH_COOKIE_MAX_AGE_S = 400 * 24 * 60 * 60;

const EndpointInput = z.string().trim().min(1).max(PUSH_ENDPOINT_MAX);
const DayReminderInput = z.object({ enabled: z.boolean() }).strict();

type Who = { ok: true; userId: string } | { ok: false; error: string };

async function resolvePatientUser(): Promise<Who> {
  const me = await getPortalUser();
  if (!me) return { ok: false, error: NO_SESSION };
  if (me.denied !== null) return { ok: false, error: DENIED };
  return { ok: true, userId: me.id };
}

/**
 * Preferencias del paciente, leídas por SQL (una sentencia, por `userId` de la sesión). `findFirst` y no `findUnique`
 * por convención del portal (`portal-identity-guard`: en `lib/portal*` nada busca por `userId` con `findUnique`).
 */
async function readPrefs(userId: string): Promise<unknown> {
  const row = await prismaService.userPreferences.findFirst({ where: { userId }, select: { notificationPrefs: true } });
  return row?.notificationPrefs ?? null;
}

/** Ajustes › Avisos: clave pública para suscribirse y la preferencia del aviso del mismo día. */
export async function getPortalPushSettings(): Promise<ActionResult<PortalPushSettings>> {
  const who = await resolvePatientUser();
  if (!who.ok) return who;
  const prefs = patientNotificationPrefs(await readPrefs(who.userId));
  return { ok: true, data: { vapidPublicKey: webPushVapid()?.publicKey ?? null, dayReminder: prefs.dayReminder } };
}

/** «Activar avisos en este dispositivo»: el cliente manda `subscription.toJSON()`. */
export async function savePortalPushSubscription(input: PushSubscriptionInput): Promise<ActionResult<{ deviceId: string }>> {
  const who = await resolvePatientUser();
  if (!who.ok) return who;
  const parsed = parsePushSubscriptionInput(input);
  if (!parsed.ok) return { ok: false, error: parsed.reason === "endpoint" ? UNSUPPORTED_BROWSER : SAVE_FAILED };

  const label = pushDeviceLabel(headers().get("user-agent"));
  let deviceId: string;
  try {
    deviceId = await upsertPushDevice(who.userId, parsed.value, label);
  } catch (err) {
    // Dos altas simultáneas del mismo endpoint (dos pestañas): el `create` de una choca con el único; un reintento ve
    // la fila y la actualiza (mismo criterio que el staff).
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      try {
        deviceId = await upsertPushDevice(who.userId, parsed.value, label);
      } catch (retryErr) {
        logger.warn("portal.push.subscribe_error", { userId: who.userId, error: retryErr instanceof Error ? retryErr.name : "unknown" });
        return { ok: false, error: SAVE_FAILED };
      }
    } else {
      // Sin endpoint en el log: es una URL-capacidad.
      logger.warn("portal.push.subscribe_error", { userId: who.userId, error: err instanceof Error ? err.name : "unknown" });
      return { ok: false, error: SAVE_FAILED };
    }
  }
  cookies().set(PUSH_SUB_COOKIE, deviceId, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: PUSH_COOKIE_MAX_AGE_S,
  });
  return { ok: true, data: { deviceId } };
}

/**
 * «Desactivar avisos en este dispositivo»: el endpoint de `pushManager.getSubscription()`. Solo borra filas de la
 * persona de la sesión; una ajena o inexistente responde igual (`removed: false`), sin confirmar que existe.
 */
export async function deletePortalPushSubscription(endpoint: string): Promise<ActionResult<{ removed: boolean }>> {
  const who = await resolvePatientUser();
  if (!who.ok) return who;
  const parsed = EndpointInput.safeParse(endpoint);
  if (!parsed.success) return { ok: false, error: INVALID };
  const rows = await prismaService.pushSubscription.findMany({
    where: { endpoint: parsed.data, userId: who.userId },
    select: { id: true },
  });
  if (rows.length === 0) return { ok: true, data: { removed: false } };
  const ids = rows.map((r) => r.id);
  const del = await prismaService.pushSubscription.deleteMany({ where: { id: { in: ids }, userId: who.userId } });
  const current = cookies().get(PUSH_SUB_COOKIE)?.value ?? null;
  if (current && ids.includes(current)) cookies().delete(PUSH_SUB_COOKIE);
  return { ok: true, data: { removed: del.count > 0 } };
}

/**
 * G2: «Aviso el mismo día» prendido/apagado. Escribe SOLO la rama `patient` de `UserPreferences.notificationPrefs` con
 * un merge EN LA BASE (`||` de JSONB en un upsert): dos toggles seguidos, o la rama `push` del staff si la hubiera, no
 * se pisan por leer-y-escribir. `updatedAt` a mano: el `@updatedAt` de Prisma no corre en SQL crudo y la columna no
 * tiene default.
 */
export async function setPortalDayReminder(input: { enabled: boolean }): Promise<ActionResult<{ dayReminder: boolean }>> {
  const who = await resolvePatientUser();
  if (!who.ok) return who;
  const parsed = DayReminderInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: PREFS_FAILED };
  const enabled = parsed.data.enabled;
  try {
    await prismaService.$executeRaw`
      INSERT INTO "UserPreferences" ("userId", "notificationPrefs", "updatedAt")
      VALUES (${who.userId}, jsonb_build_object(${PATIENT_PREFS_KEY}::text, jsonb_build_object('dayReminder', ${enabled}::boolean)), now())
      ON CONFLICT ("userId") DO UPDATE SET
        "notificationPrefs" = COALESCE("UserPreferences"."notificationPrefs", '{}'::jsonb)
          || jsonb_build_object(
               ${PATIENT_PREFS_KEY}::text,
               COALESCE("UserPreferences"."notificationPrefs" -> ${PATIENT_PREFS_KEY}::text, '{}'::jsonb)
                 || jsonb_build_object('dayReminder', ${enabled}::boolean)
             ),
        "updatedAt" = now()`;
  } catch (err) {
    logger.warn("portal.push.prefs_error", { userId: who.userId, error: err instanceof Error ? err.name : "unknown" });
    return { ok: false, error: PREFS_FAILED };
  }
  return { ok: true, data: { dayReminder: enabled } };
}
