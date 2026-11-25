import "server-only";
import { Prisma } from "@prisma/client";
import { prismaService } from "@/lib/db";
import { logger } from "@/lib/logger";
import { whatsappMode } from "@/lib/env";
import type { BookingChangeRef } from "@/lib/booking-events-internal";
import { getLiveAccountsCached, type LiveWaAccount } from "@/lib/whatsapp/account-internal";
import { phoneHash, maskPhone } from "@/lib/whatsapp/crypto";
import { GRAPH_INLINE_TIMEOUT_MS } from "@/lib/whatsapp/graph";
import {
  cancelEligibility,
  classifyRef,
  eligibility,
  groupSeries,
  idemKey,
  senderAllows,
  WA_MIN_LEAD_MS,
  WA_NOTICE_SENT_STATUSES,
  type WaSeriesItem,
} from "@/lib/whatsapp/logic";
import { resolveWaSender, type WaSender } from "@/lib/whatsapp/sender";
import { TEMPLATE_SPECS } from "@/lib/whatsapp/templates";
import type { WaConsentStatus, WaMessageKind, WaTemplateStatus } from "@/lib/whatsapp/types";
import { dispatch, enqueue, type WaEnqueueRow } from "@/lib/whatsapp/outbox-internal";

/**
 * WA-S2 (T6, C-WA8, brief §26.5) · Paso 3 de `afterBookingsCommitted`: los avisos de WhatsApp de un cambio de turno.
 *
 * Por qué acá y no en cada write path (WA-D18): el hook post-commit ya es el punto único por el que pasan TODOS los
 * write paths de `Booking` (agenda, Planes, turnero, webhook de MP, candado; lo fija SV08), y ya corre después del
 * commit y fuera de la tx. Encolar adentro de cada tx sumaría sentencias a la tabla caliente y haría que un problema
 * de WhatsApp pudiera abortar el alta de un turno.
 *
 * Contrato:
 *   - Con `WHATSAPP_MODE=off` lo corta el caller ANTES de importar este módulo: CERO sentencias (el test cuenta).
 *     Igual se re-chequea acá (defensa en profundidad).
 *   - NUNCA tira: el turno ya está escrito. Todo va en un try y se loguea sin PHI.
 *   - Solo refs de turno (`kind` booking o sin kind): Recepción y el llamado de la sala no le escriben al paciente.
 *   - GA WA2 (C-WA2-1, D-WA2-1): el remitente es POR TURNO (`resolveWaSender`): la cuenta del consultorio si está ACTIVE
 *     en el modo vigente; si no, la del profesional del turno. Sin segunda caída: deciden la llave `autoBookingNotice` y
 *     las plantillas de la cuenta ELEGIDA. Cuentas cacheadas (`getLiveAccountsCached`, 0 sentencias en caliente); si
 *     ningún turno del commit tiene remitente con la llave prendida, sale sin leer nada más.
 *   - UNA sentencia para los turnos + el consentimiento del paciente (+ «¿le llegó algún aviso de este turno?», solo
 *     para los cancelados, en la misma sentencia); otra (solo si hay candidatos a «agendado» o a serie) para ver qué
 *     avisos ya existen; otra (solo si hay cancelaciones que salen) para las plantillas de cancelación; UNA para encolar.
 *   - Claves: `bc:<id>` (agendado), `bm:<id>:<epoch>` (reprogramado), `bs:<serie>:<epoch>` (una por serie o plan),
 *     `bx:<id>:<epoch>` (cancelado) y `bxs:<serie>:<epoch del primero>` (serie o plan cancelado, con `seriesCount`).
 *   - GA WA2 (B3, D-WA2-7): la cancelación se avisa solo si la hizo el equipo (`by.userId`), con `cancelSource`
 *     STAFF/BLOCK/PLAN, de un turno futuro que el paciente conocía (`cancelEligibility`). La del paciente (portal,
 *     link), el archivado, la reserva vencida o un writer sin `by` no avisan; un commit que solo trae cancelaciones sin
 *     `by` del equipo sale ANTES de leer las cuentas (0 sentencias).
 *   - Envío inline de hasta 3 mensajes en ≤ 2,5 s, con breaker: 3 timeouts seguidos → 60 s sin inline (Meta caído no
 *     le suma 2,5 s a cada alta de turno). Lo que no salió inline lo drena el webhook de estados o el cron.
 */

const INLINE_MAX = 3;
const INLINE_BUDGET_MS = GRAPH_INLINE_TIMEOUT_MS;
const BREAKER_TIMEOUTS = 3;
const BREAKER_OPEN_MS = 60_000;
/** Por debajo de esto no se intenta otro envío inline. */
const INLINE_MIN_LEFT_MS = 300;
const SENT_LIKE = new Set(["SENDING", "SENT", "DELIVERED", "READ"]);
const CANCEL_KINDS: ReadonlySet<WaMessageKind> = new Set<WaMessageKind>(["BOOKING_CANCELLED", "BOOKINGS_CANCELLED"]);

// Estado del breaker por instancia (lambda). No hace falta compartirlo: cada lambda caliente aprende sola.
const breaker = { timeouts: 0, openUntil: 0 };

/** Tests: el breaker arranca cerrado en cada caso. */
export function __resetWaHookBreakerForTests(): void {
  breaker.timeouts = 0;
  breaker.openUntil = 0;
}

export type WaHookResult = { enqueued: string[]; inline: number; reason?: string };

type Row = {
  id: string;
  status: string;
  practitionerId: string;
  patientId: string | null;
  scheduledFor: Date;
  createdAt: Date;
  seriesId: string | null;
  programId: string | null;
  cancelSource: string | null;
  /**
   * Algún aviso de WhatsApp de este turno (o el «tenés N turnos» de su serie o plan, ZA-1) en SENT/DELIVERED/READ.
   * Solo se calcula para los CANCELLED (si no, false).
   */
  noticeSent: boolean;
  phone: string | null;
  waConsent: WaConsentStatus | null;
  waPhoneE164: string | null;
};

type Candidate = WaSeriesItem & {
  patientId: string;
  e164: string;
  cls: "created" | "moved";
  /** El ref trae un cambio de horario (con o sin la ventana de «recién creado»). */
  timeChanged: boolean;
  /** La cuenta que lo manda (`resolveWaSender`); `senderId` = su id. */
  sender: WaSender<LiveWaAccount>;
};

type CancelCandidate = WaSeriesItem & { patientId: string; e164: string; sender: WaSender<LiveWaAccount> };

/** `by` de `afterBookingsCommitted` (estructural: `lib/push-events-logic.ts` no hace falta acá). */
export type WaHookBy = { userId: string | null } | null | undefined;

const hasStaffActor = (by: WaHookBy): boolean => typeof by?.userId === "string" && by.userId.length > 0;

const seriesKeyOf = (c: { seriesId: string | null; programId: string | null }) => c.seriesId ?? (c.programId ? `p.${c.programId}` : null);
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (ch) => `\\${ch}`);

/**
 * `onNoticed` (PP-W3F12, B4 del revisor de W3): se llama UNA vez, apenas el aviso quedó en la cola (antes del envío
 * inline, que puede tardar 2,5 s), con los turnos que ese aviso cubre (una serie = todos sus turnos). El paso 5 de
 * `afterBookingsCommitted` lo usa para no mandarle además el mail del mismo cambio al paciente. Una fila que ya existía
 * con la misma clave (`skipDuplicates`) cuenta igual: es el mismo aviso, ya encolado antes. Si el hook corta antes de
 * encolar (apagado, sin cuenta, nada elegible, error), no se llama: el caller resuelve con «ninguno». GA WA2 (B4 de
 * B3): los cancelados con aviso encolado también entran (no sale el mail; el push sí).
 *
 * `by` (GA WA2, B3): quién hizo el cambio, el mismo de `afterBookingsCommitted`. Sin `by` (o con `userId` NULL: lo hizo
 * el paciente) no sale ningún aviso de cancelación; los demás avisos no lo miran.
 */
export async function runWhatsAppBookingHook(
  tenantId: string,
  refs: ReadonlyArray<BookingChangeRef>,
  opts?: { onNoticed?: (bookingIds: ReadonlySet<string>) => void; by?: WaHookBy }
): Promise<WaHookResult> {
  const out: WaHookResult = { enqueued: [], inline: 0 };
  try {
    const mode = whatsappMode();
    if (mode === "off") return { ...out, reason: "off" };
    const staff = hasStaffActor(opts?.by);
    // El último ref de cada turno manda (un commit puede traer el mismo turno dos veces).
    const byId = new Map<string, BookingChangeRef>();
    for (const r of refs) if (!r.kind || r.kind === "booking") byId.set(r.bookingId, r);
    // B3: una cancelación sin un `by` del equipo nunca avisa (la del paciente desde el portal, un proceso sin actor).
    // Se descarta ANTES de leer nada: el portal cancela con el modo prendido sin sumar sentencias.
    if (!staff) for (const [id, r] of byId) if (r.notify === "cancelled") byId.delete(id);
    if (byId.size === 0) return { ...out, reason: "no_booking_refs" };

    // C-WA2-1 (D-WA2-1): remitente por turno. Las cuentas vienen del cache (0 sentencias en caliente).
    const accs = await getLiveAccountsCached(tenantId);
    const senderCache = new Map<string, WaSender<LiveWaAccount> | null>();
    const senderFor = (practitionerId: string): WaSender<LiveWaAccount> | null => {
      if (senderCache.has(practitionerId)) return senderCache.get(practitionerId)!;
      const s = resolveWaSender<LiveWaAccount>({ mode, clinic: accs.clinic, practitioner: accs.byPractitioner[practitionerId] ?? null });
      senderCache.set(practitionerId, s);
      return s;
    };
    // Corte previo con el profesional del REF (el writer lo arma con el de después del cambio, el mismo que se lee
    // abajo): sin remitente, o con la llave de avisos apagada en la cuenta elegida, no se lee el turno.
    let anySender = false;
    let anyOn = false;
    for (const r of byId.values()) {
      const s = senderFor(r.practitionerId);
      if (!s) continue;
      anySender = true;
      if (s.account.autoBookingNotice) anyOn = true;
    }
    if (!anySender) return { ...out, reason: "no_account" };
    if (!anyOn) return { ...out, reason: "disabled" };

    const ids = [...byId.keys()];
    const sentStatuses = [...WA_NOTICE_SENT_STATUSES];
    // `noticeSent` solo para los CANCELLED (el CASE no evalúa los EXISTS en el resto): «¿el paciente conocía el turno?»
    // de B3. Índice `[tenantId, bookingId, createdAt]` de WhatsAppMessage.
    // GA WA2 ZF1 (ZA-1): el «tenés N turnos» (`bs:<serie>:<epoch>`) cuelga SOLO del primer turno de su grupo, así que
    // mirar por `bookingId` dejaba a los demás en `unknown_to_patient`: una serie creada y cancelada en < 2 h avisaba
    // «tenés 4 turnos» y después «se canceló tu turno del <primero>». El aviso de la serie cuenta para TODOS sus turnos:
    // se busca un BOOKINGS_UPDATED enviado de cualquier turno del mismo grupo (misma clave que `groupSeries`: `seriesId`,
    // o el plan si no tiene serie), por los índices `[tenantId, seriesId]` / `[tenantId, programId]` de Booking y el de
    // `bookingId` del mensaje (un LIKE por prefijo de `idempotencyKey` no usa el índice único con la collation de la base).
    const rows = await prismaService.$queryRaw<Row[]>`
      SELECT b."id", b."status"::text AS "status", b."practitionerId", b."patientId", b."scheduledFor", b."createdAt",
             b."seriesId", b."programId", b."cancelSource",
             CASE WHEN b."status" = 'CANCELLED' THEN (
               EXISTS (
                 SELECT 1 FROM "WhatsAppMessage" m
                  WHERE m."tenantId" = b."tenantId" AND m."bookingId" = b."id"
                    AND m."status"::text = ANY(${sentStatuses}::text[])
               )
               OR (COALESCE(b."seriesId", b."programId") IS NOT NULL AND EXISTS (
                 SELECT 1 FROM "Booking" s
                   JOIN "WhatsAppMessage" m ON m."tenantId" = s."tenantId" AND m."bookingId" = s."id"
                  WHERE s."tenantId" = b."tenantId"
                    AND (CASE WHEN b."seriesId" IS NOT NULL THEN s."seriesId" = b."seriesId"
                              ELSE s."seriesId" IS NULL AND s."programId" = b."programId" END)
                    AND m."kind" = 'BOOKINGS_UPDATED'
                    AND starts_with(m."idempotencyKey", 'bs:' || COALESCE(b."seriesId", 'p.' || b."programId") || ':')
                    AND m."status"::text = ANY(${sentStatuses}::text[])
               ))
             ) ELSE false END AS "noticeSent",
             p."phone", p."waConsent"::text AS "waConsent", p."waPhoneE164"
        FROM "Booking" b
        LEFT JOIN "Patient" p ON p."id" = b."patientId" AND p."tenantId" = b."tenantId"
       WHERE b."tenantId" = ${tenantId} AND b."id" IN (${Prisma.join(ids)})`;

    const now = new Date();
    const cands: Candidate[] = [];
    const cancels: CancelCandidate[] = [];
    for (const b of rows) {
      const ref = byId.get(b.id)!;
      const sender = senderFor(b.practitionerId);
      if (!sender || !sender.account.autoBookingNotice) continue;
      const connectedAt = new Date(sender.account.connectedAt);
      const cls = classifyRef(ref, b, now, connectedAt);
      if (!cls) continue;
      const patient = b.patientId ? { phone: b.phone, waConsent: b.waConsent, waPhoneE164: b.waPhoneE164 } : null;
      if (cls === "cancelled") {
        const x = cancelEligibility(
          {
            by: opts?.by,
            status: b.status,
            cancelSource: b.cancelSource,
            scheduledFor: b.scheduledFor,
            createdAt: b.createdAt,
            patientId: b.patientId,
            patient,
            noticeSent: b.noticeSent === true,
            connectedAt,
          },
          now
        );
        if (!x.ok) continue;
        cancels.push({
          bookingId: b.id,
          seriesId: b.seriesId,
          programId: b.programId,
          scheduledFor: b.scheduledFor,
          senderId: sender.account.id,
          patientId: b.patientId!,
          e164: x.e164,
          sender,
        });
        continue;
      }
      const e = eligibility({ status: b.status, patientId: b.patientId, scheduledFor: b.scheduledFor, patient }, now);
      if (!e.ok) continue;
      cands.push({
        bookingId: b.id,
        seriesId: b.seriesId,
        programId: b.programId,
        scheduledFor: b.scheduledFor,
        senderId: sender.account.id,
        patientId: b.patientId!,
        e164: e.e164,
        cls,
        timeChanged: Boolean(ref.prev && ref.prev.scheduledFor.getTime() !== ref.scheduledFor.getTime()),
        sender,
      });
    }
    if (cands.length === 0 && cancels.length === 0) return { ...out, reason: "nothing_eligible" };

    // Agrupado por (remitente, serie): dos turnos de la misma serie con remitentes distintos son dos avisos.
    const groups = groupSeries(cands);

    // Qué avisos ya existen: el «agendado» de los recién creados y cualquier aviso de serie de esas series. Sin esto,
    // editar (sin mover) un turno de una serie dentro de las 2 h le mandaría un «agendado» suelto a quien ya recibió el
    // «tenés N turnos», y mover un turno cuyo «agendado» ya salió no avisaría la hora nueva (handoff WA-P1).
    const bcKeys: string[] = [];
    const seriesKeys = new Set<string>();
    for (const g of groups) {
      if (g.seriesKey) seriesKeys.add(g.seriesKey);
      else {
        const c = g.first;
        if (c.cls === "created") {
          bcKeys.push(idemKey({ t: "bc", bookingId: c.bookingId }));
          const sk = seriesKeyOf(c);
          if (sk) seriesKeys.add(sk);
        }
      }
    }
    const existing = new Map<string, { status: string; bookingScheduledFor: Date | null }>();
    const seriesWithNotice = new Set<string>();
    if (bcKeys.length > 0 || seriesKeys.size > 0) {
      const patterns = [...seriesKeys].map((k) => `bs:${likeEscape(k)}:%`);
      const found = await prismaService.$queryRaw<{ idempotencyKey: string; status: string; bookingScheduledFor: Date | null }[]>`
        SELECT "idempotencyKey", "status"::text AS "status", "bookingScheduledFor" FROM "WhatsAppMessage"
         WHERE "tenantId" = ${tenantId}
           AND ("idempotencyKey" = ANY(${bcKeys}::text[]) OR "idempotencyKey" LIKE ANY(${patterns}::text[]))`;
      for (const f of found) {
        if (f.idempotencyKey.startsWith("bs:")) seriesWithNotice.add(f.idempotencyKey.slice(3, f.idempotencyKey.lastIndexOf(":")));
        else existing.set(f.idempotencyKey, f);
      }
    }

    // Hash y máscara FUERA de toda tx: `phoneHash` tira en Vercel sin service key (falla cerrada, hallazgo 3 de WA-P3).
    const rowsToQueue: WaEnqueueRow[] = [];
    const noticed = new Set<string>();
    const push = (
      kind: WaMessageKind,
      key: string,
      c: { bookingId: string; patientId: string; scheduledFor: Date; e164: string; sender: WaSender<LiveWaAccount> },
      extra: Partial<WaEnqueueRow> = {},
      covers: readonly string[] = [c.bookingId]
    ) => {
      for (const id of covers) noticed.add(id);
      rowsToQueue.push({
        tenantId,
        accountId: c.sender.account.id,
        kind,
        trigger: "AUTO",
        idempotencyKey: key,
        patientId: c.patientId,
        bookingId: c.bookingId,
        bookingScheduledFor: c.scheduledFor,
        templateName: TEMPLATE_SPECS[kind as keyof typeof TEMPLATE_SPECS].name,
        toHash: phoneHash(c.e164),
        toMasked: maskPhone(c.e164),
        // WA-D4: después de esto el aviso ya no sirve (el paciente está en camino); el cron lo vence.
        expiresAt: new Date(c.scheduledFor.getTime() - WA_MIN_LEAD_MS),
        ...extra,
      });
    };
    const moved = (c: Candidate) => push("BOOKING_MOVED", idemKey({ t: "bm", bookingId: c.bookingId, scheduledFor: c.scheduledFor }), c);

    for (const g of groups) {
      if (g.seriesKey) {
        // Una serie que solo se editó (sin mover) y ya tiene su aviso no manda otro.
        if (!g.bookings.some((c) => c.timeChanged) && seriesWithNotice.has(g.seriesKey)) continue;
        push(
          "BOOKINGS_UPDATED",
          idemKey({ t: "bs", seriesKey: g.seriesKey, scheduledFor: g.first.scheduledFor }),
          g.first,
          { seriesCount: Math.min(g.bookings.length, 500) },
          g.bookings.map((b) => b.bookingId)
        );
        continue;
      }
      const c = g.first;
      if (c.cls === "moved") {
        moved(c);
        continue;
      }
      const sk = seriesKeyOf(c);
      if (sk && seriesWithNotice.has(sk)) {
        if (c.timeChanged) moved(c);
        continue;
      }
      const bcKey = idemKey({ t: "bc", bookingId: c.bookingId });
      const bc = existing.get(bcKey);
      if (!bc) {
        push("BOOKING_CREATED", bcKey, c);
        continue;
      }
      // El «agendado» ya salió (o está saliendo) con otra hora: avisar la nueva. Si sigue QUEUED, sale con la vigente.
      if (c.timeChanged && SENT_LIKE.has(bc.status) && bc.bookingScheduledFor?.getTime() !== c.scheduledFor.getTime()) moved(c);
    }

    // ── Cancelaciones (B3, D-WA2-7) ──
    // Un plan o una serie cancelada entera = UN mensaje con el conteo (`bxs:`), como el «tenés N turnos»; un turno
    // suelto = `bx:`. La plantilla tiene que estar APPROVED en la cuenta elegida (`senderAllows`): una cuenta conectada
    // antes de M42c puede no tener todavía las dos plantillas nuevas, y encolar igual haría que la cola la salteara
    // (`template_pending`) DESPUÉS de que `onNoticed` le sacó el mail al paciente (B4): se quedaría sin ningún aviso.
    if (cancels.length > 0) {
      const xGroups = groupSeries(cancels);
      const kindOf = (g: { seriesKey: string | null }): "BOOKING_CANCELLED" | "BOOKINGS_CANCELLED" =>
        g.seriesKey ? "BOOKINGS_CANCELLED" : "BOOKING_CANCELLED";
      const accountIds = [...new Set(xGroups.map((g) => g.first.sender.account.id))];
      const keys = [...new Set(xGroups.map(kindOf))];
      const tpl = await prismaService.$queryRaw<{ accountId: string; key: string; status: string }[]>`
        SELECT "accountId", "key"::text AS "key", "status"::text AS "status" FROM "WhatsAppTemplate"
         WHERE "tenantId" = ${tenantId} AND "accountId" = ANY(${accountIds}::text[]) AND "key"::text = ANY(${keys}::text[])`;
      const tplStatus = new Map<string, WaTemplateStatus>(tpl.map((t): [string, WaTemplateStatus] => [`${t.accountId}\u0000${t.key}`, t.status as WaTemplateStatus]));
      for (const g of xGroups) {
        const kind = kindOf(g);
        const first = g.first;
        if (!senderAllows(first.sender, "notice", tplStatus.get(`${first.sender.account.id}\u0000${kind}`)).ok) continue;
        // Sin el mínimo de 60′ (saber que el turno de dentro de media hora se canceló le sirve más): vence a la hora del
        // primer turno.
        const extra: Partial<WaEnqueueRow> = { expiresAt: first.scheduledFor };
        if (g.seriesKey) {
          push(
            kind,
            idemKey({ t: "bxs", seriesKey: g.seriesKey, scheduledFor: first.scheduledFor }),
            first,
            { ...extra, seriesCount: Math.min(g.bookings.length, 500) },
            g.bookings.map((b) => b.bookingId)
          );
        } else {
          push(kind, idemKey({ t: "bx", bookingId: first.bookingId, scheduledFor: first.scheduledFor }), first, extra);
        }
      }
    }
    if (rowsToQueue.length === 0) return { ...out, reason: "already_noticed" };
    // GA WA2 ZF1 (ZA-3): las cancelaciones van PRIMERO. Re-planificar cancela y crea en el mismo commit y, en el orden en
    // que se arman, el paciente recibía «tenés N turnos» y después «se cancelaron N turnos» (parece que se cayó todo).
    // Se ordena acá y no en el writer: la cola (`createManyAndReturn`) devuelve los ids en el orden del alta, el envío
    // inline va en ese orden y el drain desempata por `createdAt` (iguales en un mismo INSERT) → lo encolado primero
    // sale primero en el camino normal. Se descartó saltear el `bxs:` cuando el commit re-crea la serie: la serie nueva
    // puede tener otra clave (otro `seriesId`) y el paciente se quedaría sin saber que los horarios viejos no van.
    // `sort` es estable: dentro de cada grupo queda el orden de siempre.
    rowsToQueue.sort((a, b) => Number(!CANCEL_KINDS.has(a.kind)) - Number(!CANCEL_KINDS.has(b.kind)));
    out.enqueued = await enqueue(rowsToQueue);
    // B4: el aviso ya está en la cola (el reintento y el cron lo mandan aunque el envío inline falle).
    try {
      opts?.onNoticed?.(noticed);
    } catch {
      // El callback es del caller; nunca rompe el hook.
    }

    // ── Envío inline acotado ──
    if (Date.now() < breaker.openUntil) return { ...out, reason: "breaker_open" };
    const t0 = Date.now();
    for (const id of out.enqueued.slice(0, INLINE_MAX)) {
      const left = INLINE_BUDGET_MS - (Date.now() - t0);
      if (left < INLINE_MIN_LEFT_MS) break;
      const r = await dispatch(id, { tenantId, inline: true, budgetMs: left });
      out.inline += 1;
      if (r.outcome === "timeout") {
        breaker.timeouts += 1;
        if (breaker.timeouts >= BREAKER_TIMEOUTS) {
          breaker.openUntil = Date.now() + BREAKER_OPEN_MS;
          breaker.timeouts = 0;
          logger.warn("whatsapp.hook.breaker_open", { tenantId });
          break;
        }
      } else if (r.outcome !== "not_claimed") {
        breaker.timeouts = 0;
      }
    }
    return out;
  } catch (e) {
    try {
      logger.error("whatsapp.hook.failed", { tenantId, refs: refs.length, err: e instanceof Error ? e.name : "unknown" });
    } catch {
      // sin salida
    }
    return { ...out, reason: "error" };
  }
}
