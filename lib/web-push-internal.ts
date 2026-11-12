import "server-only";
import { prismaService } from "@/lib/db";
import { webPushVapid, type WebPushVapid } from "@/lib/env";
import { logger } from "@/lib/logger";
import { patientPushIcon } from "@/lib/patient-push-logic";
import {
  clampPushPayload,
  PUSH_MAX_DEVICES_PER_USER,
  PUSH_MAX_FAILURES,
  PUSH_SEND_TIMEOUT_MS,
  PUSH_TTL_SECONDS,
  type PushPayload,
  type PushSendResult,
  type PushSubscriptionInput,
} from "@/lib/web-push-types";

/**
 * CF2 (§29, D-CF2-12, brief T.C «Push»): manda un push web a TODOS los dispositivos de un usuario.
 *
 * `PushSubscription` es SERVICE_ONLY (sin tenantId, cero policies): se lee y escribe por `prismaService` con el userId
 * que resolvió quien llama (el profesional del turno o el usuario de la sesión), nunca con uno del input del cliente.
 *
 * `web-push` entra SOLO por `import()` dinámico y SOLO si hay VAPID y al menos un dispositivo: el turnero y el webhook
 * importan este módulo, y con push apagado (o un profesional sin dispositivos, el caso común) no tiene que costar ni la
 * carga del paquete (crypto/https/jws) ni una query de más.
 *
 * Nunca tira: el aviso corre después del commit del turno; un push service caído no puede convertir una reserva hecha
 * en un error para el paciente.
 */

type WebPushModule = typeof import("web-push");

const EMPTY: PushSendResult = { sent: 0, removed: 0, failed: 0 };

class PushTimeoutError extends Error {
  constructor() {
    super("push timeout");
  }
}

/**
 * CF4: una sola carga por proceso, compartida. Desde CF4 el paso de avisos manda a VARIOS usuarios en paralelo
 * (`Promise.allSettled` en `push-events-internal`), y con N `import()` concurrentes el mocker de vitest a veces
 * resolvía el paquete REAL en uno de ellos (medido en `[CF4-PNK16]`: `ERR_CRYPTO_ECDH_INVALID_PUBLIC_KEY` del
 * `web-push` verdadero con las claves de prueba). Memoizar la promesa lo evita y en prod ahorra re-resolver el módulo
 * en cada envío. Si la carga falla, se olvida la promesa para que el próximo envío reintente.
 */
let webPushLoad: Promise<WebPushModule> | null = null;

function loadWebPush(): Promise<WebPushModule> {
  webPushLoad ??= import("web-push").then(
    (m) => {
      const mod = m as WebPushModule & { default?: WebPushModule };
      // CommonJS: según el bundler llega como namespace o como `default`.
      return mod.default ?? mod;
    },
    (err) => {
      webPushLoad = null;
      throw err;
    }
  );
  return webPushLoad;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new PushTimeoutError()), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

function statusOf(err: unknown): number | null {
  const code = (err as { statusCode?: unknown } | null)?.statusCode;
  return typeof code === "number" ? code : null;
}

type SubRow = { id: string; endpoint: string; p256dh: string; auth: string };
type Outcome = "sent" | "gone" | "failed" | "dropped";

async function deliver(
  wp: WebPushModule,
  vapid: WebPushVapid,
  sub: SubRow,
  body: string,
  timeoutMs: number,
  ttlSeconds: number
): Promise<{ outcome: Outcome; status: number | null; timeout: boolean }> {
  try {
    await withTimeout(
      wp.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, body, {
        vapidDetails: { subject: vapid.subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
        TTL: ttlSeconds,
        urgency: "high",
        // Timeout de socket de web-push: aborta el request colgado. No alcanza solo (es por inactividad, no total), por
        // eso además el `Promise.race`.
        timeout: timeoutMs,
      }),
      timeoutMs
    );
    await prismaService.pushSubscription.updateMany({
      where: { id: sub.id },
      data: { lastSuccessAt: new Date(), failureCount: 0 },
    });
    return { outcome: "sent", status: null, timeout: false };
  } catch (err) {
    const status = statusOf(err);
    // 404/410 = la suscripción ya no existe (el usuario revocó el permiso, desinstaló o el navegador la rotó): no
    // vuelve. Se borra sin esperar a 5.
    if (status === 404 || status === 410) {
      await prismaService.pushSubscription.deleteMany({ where: { id: sub.id } });
      return { outcome: "gone", status, timeout: false };
    }
    // Cualquier otra cosa (5xx, 429, timeout, 401/403 por claves VAPID rotadas) puede ser pasajera: se cuenta, y a la
    // 5.ª seguida se descarta. `updateMany`/`deleteMany`: si otra entrega concurrente ya la borró, no tira.
    await prismaService.pushSubscription.updateMany({
      where: { id: sub.id },
      data: { failureCount: { increment: 1 } },
    });
    const dropped = await prismaService.pushSubscription.deleteMany({
      where: { id: sub.id, failureCount: { gte: PUSH_MAX_FAILURES } },
    });
    return { outcome: dropped.count > 0 ? "dropped" : "failed", status, timeout: err instanceof PushTimeoutError };
  }
}

/**
 * `opts.ttlSeconds` (CF4, aditivo): cuánto guarda el push service el aviso si el teléfono está apagado. Default
 * `PUSH_TTL_SECONDS` (1 h, el de CF2). «Llegó tu paciente» usa 900 s: si el teléfono vuelve una hora después, el
 * paciente ya está atendido y el aviso solo confunde. Valores fuera de rango caen al default.
 */
/**
 * PP (PUSH, §5.1): el aviso al PACIENTE suma dos campos al payload del staff. `clampPushPayload` (de
 * `lib/web-push-types.ts`) devuelve solo los cuatro de siempre; acá se agregan DESPUÉS del recorte y validados:
 *  - `icon`: el logo del consultorio, SOLO como path del mismo origen (`patientPushIcon`); otra cosa no viaja y el SW
 *    pone el ícono de la app;
 *  - `audience: "patient"`: el SW usa el portal (no el panel del staff) como destino si la URL viniera rota.
 * El aviso del staff no cambia byte a byte (sin estos campos el cuerpo es el mismo JSON de antes).
 */
export type SendablePushPayload = PushPayload & { icon?: string | null; audience?: "patient" };

function pushBody(payload: SendablePushPayload): string {
  const base: Record<string, unknown> = { ...clampPushPayload(payload) };
  const icon = patientPushIcon(payload.icon);
  if (icon) base.icon = icon;
  if (payload.audience === "patient") base.audience = "patient";
  return JSON.stringify(base);
}

export async function sendPushToUser(
  userId: string,
  payload: SendablePushPayload,
  opts?: { timeoutMs?: number; ttlSeconds?: number }
): Promise<PushSendResult> {
  const vapid = webPushVapid();
  if (!vapid) return { ...EMPTY };
  const timeoutMs = opts?.timeoutMs ?? PUSH_SEND_TIMEOUT_MS;
  const ttl = opts?.ttlSeconds;
  const ttlSeconds = typeof ttl === "number" && Number.isInteger(ttl) && ttl > 0 && ttl <= PUSH_TTL_SECONDS ? ttl : PUSH_TTL_SECONDS;
  try {
    const subs = await prismaService.pushSubscription.findMany({
      where: { userId },
      select: { id: true, endpoint: true, p256dh: true, auth: true },
    });
    if (subs.length === 0) return { ...EMPTY };

    const wp = await loadWebPush();
    const body = pushBody(payload);
    // ≤ 10 por usuario (D-CF2-12): en paralelo, para que el tope de tiempo sea el de UNA entrega.
    const results = await Promise.allSettled(subs.map((s) => deliver(wp, vapid, s, body, timeoutMs, ttlSeconds)));

    const out: PushSendResult = { ...EMPTY };
    const statuses: number[] = [];
    let timeouts = 0;
    let errors = 0;
    for (const r of results) {
      if (r.status === "rejected") {
        // Solo si falló la escritura de la base al registrar el resultado: la entrega cuenta como fallida.
        out.failed += 1;
        errors += 1;
        continue;
      }
      const { outcome, status, timeout } = r.value;
      if (outcome === "sent") out.sent += 1;
      else if (outcome === "gone") out.removed += 1;
      else {
        out.failed += 1;
        if (outcome === "dropped") out.removed += 1;
      }
      if (status !== null && outcome !== "sent") statuses.push(status);
      if (timeout) timeouts += 1;
    }
    // Sin endpoint en el log: es una URL-capacidad (con ella cualquiera con las claves podría mandar a ese dispositivo).
    if (out.failed > 0 || out.removed > 0) {
      logger.warn("push.send", { userId, ...out, statuses, timeouts, dbErrors: errors });
    }
    return out;
  } catch (err) {
    logger.warn("push.send_error", { userId, error: err instanceof Error ? err.message : String(err) });
    return { ...EMPTY };
  }
}

/**
 * PP (PUSH, D-PP-16): ¿qué usuarios de la lista tienen al menos un dispositivo? UNA sentencia para el lote del cron:
 * decide push o mail por persona sin pedirle los dispositivos a cada uno. Sin VAPID no hay push posible: conjunto
 * vacío y 0 sentencias (todo sale por mail).
 */
export async function usersWithPushDevices(userIds: readonly string[]): Promise<Set<string>> {
  const ids = [...new Set(userIds.filter((u) => typeof u === "string" && u.length > 0))];
  if (ids.length === 0 || !webPushVapid()) return new Set();
  const rows = await prismaService.pushSubscription.findMany({
    where: { userId: { in: ids } },
    select: { userId: true },
    distinct: ["userId"],
  });
  return new Set(rows.map((r) => r.userId));
}

/**
 * PP (PUSH): alta o re-sincronización de un dispositivo, para el portal del paciente (`lib/portal-push.ts`). Es la
 * MISMA regla que `upsertDevice` de `lib/web-push-actions.ts` (CF2, D-CF2-12), copiada acá porque ese archivo es
 * `"use server"` y solo exporta actions; el staff puede pasar a usar esta (handoff opcional, sin cambio de conducta):
 *  - upsert por endpoint: si el navegador era de OTRA persona (el staff y el paciente comparten la compu de recepción,
 *    o un familiar), pasa a la actual y arranca limpio; un navegador tiene UNA suscripción y los avisos de quien salió
 *    no le pueden llegar a quien entró;
 *  - tope de `PUSH_MAX_DEVICES_PER_USER` por persona: se borran los vistos hace más tiempo.
 * El `userId` lo resuelve el caller de la sesión verificada, nunca del input.
 */
export async function upsertPushDevice(userId: string, sub: PushSubscriptionInput, label: string): Promise<string> {
  return prismaService.$transaction(async (tx) => {
    const now = new Date();
    const prev = await tx.pushSubscription.findUnique({ where: { endpoint: sub.endpoint }, select: { userId: true } });
    const reassigned = prev !== null && prev.userId !== userId;
    const row = await tx.pushSubscription.upsert({
      where: { endpoint: sub.endpoint },
      create: { userId, endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth, label, lastSeenAt: now },
      update: {
        userId,
        p256dh: sub.keys.p256dh,
        auth: sub.keys.auth,
        label,
        lastSeenAt: now,
        failureCount: 0,
        ...(reassigned ? { lastSuccessAt: null } : {}),
      },
      select: { id: true },
    });
    const extra = await tx.pushSubscription.findMany({
      where: { userId, id: { not: row.id } },
      orderBy: [{ lastSeenAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      skip: PUSH_MAX_DEVICES_PER_USER - 1,
      select: { id: true },
    });
    if (extra.length > 0) {
      await tx.pushSubscription.deleteMany({ where: { userId, id: { in: extra.map((e) => e.id) } } });
    }
    return row.id;
  });
}
