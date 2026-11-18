import "server-only";
/**
 * CF6c · SUP-TOK (W1) · núcleo del link de confirmación de la supresión (`identityVia = EMAIL_LINK`; ADR-054, Ley 25.326
 * art. 16; M39 `cf6_supresion`). Server-only, canal service: `PatientErasureRequest` es SERVICE_ONLY (ENABLE + FORCE sin
 * policies) y la cuenta del paciente no tiene Actor de consultorio.
 *
 * Lo llaman:
 *  - `requestErasureConfirmation` de `lib/platform-privacy.ts` (SUP-PLAT, W2) → `issueErasureConfirmation`, con su
 *    `requirePlatformAdmin("privacy.manage")` y el audit de Plataforma por el hook `inTx` (misma tx);
 *  - la página `/privacidad/confirmar` (SUP-PUB, W2): el GET solo `parseErasureConfirmParams` (no escribe), el POST
 *    `redeemErasureConfirmation`.
 *
 * C-SUP2 (literal): «`requestErasureConfirmation` genera 32 bytes aleatorios, guarda el sha256 y manda el link a
 * `UserProfile.email`, nunca a `leadEmail`. Vence a las 72 h; reenvío máximo 3, con 60 s entre envíos.
 * `GET /privacidad/confirmar?r=<id>&t=<token>` no escribe: muestra «Confirmo que quiero suprimir mi cuenta y mis datos».
 * El POST compara con `timingSafeEqual`, suma `confirmAttempts` (10 → `CLOSED/not_confirmed`) y hace CAS
 * `AWAITING → CONFIRMED` limpiando `confirmTokenHash`. La respuesta es idéntica para token inválido, vencido o ya usado.»
 * «Al confirmar se escribe `UserSecurityEvent` `privacy.erasure.confirmed { via, requestId }`.»
 *
 * Decisiones de esta sesión (el contrato no las fija):
 *  - El token son 32 bytes de `randomBytes` en base64url (43 caracteres, sin `=`: viaja en una query). El hash es el
 *    sha256 de los 32 BYTES, no del texto, y se exige la codificación canónica: base64url tolera variantes del último
 *    carácter que decodifican a lo mismo, y aceptarlas haría que dos links distintos «sirvan».
 *  - Todo canje sobre un pedido AWAITING y vigente suma un intento, también el bueno (queda en `confirmAttempts` cuántas
 *    veces se probó). El décimo fallido cierra `not_confirmed`. Un pedido vencido, ya usado, inexistente o que no pidió
 *    confirmación NO cambia nada: no hay contador que proteger y no se escribe por un link muerto.
 *  - Un token ajeno (el de otro pedido) contra un pedido vivo es un intento fallido de ESE pedido: no se distingue de un
 *    token inventado, y es justo lo que el contador frena.
 *  - El pedido vencido se queda AWAITING: lo cierra Plataforma (`closeErasureRequest`, `expired`) o se le reenvía el link
 *    (cuenta como envío). El canje público no cierra nada por vencimiento: un GET de un previsualizador ya no escribe y
 *    tampoco debería poder cerrar un pedido un POST con un link viejo.
 *  - Antes de emitir se re-chequea lo barato de C-SUP1 (cuenta existente, sin membresía ni superadmin ni rastro de equipo)
 *    y que el ticket sea LEAD + PRIVACY (P0C-7): mandar un link a una cuenta que no se va a suprimir es ruido en una
 *    casilla ajena al pedido. La ejecución (SUP-ERASE) lo vuelve a chequear bajo lock: esto no reemplaza a C-SUP1.
 *
 * Concurrencia: las dos operaciones toman la fila del pedido `FOR UPDATE` y escriben con `updateMany` + CAS sobre el
 * estado (SUP-MIG-H1: Prisma pone `updatedAt` en cada UPDATE y el guard de M39 rechaza tocar un pedido CLOSED o EXECUTED,
 * así que nunca hay un `update` ciego). Dos POST simultáneos se serializan en la fila: el segundo ve CONFIRMED y sale con la
 * respuesta genérica.
 *
 * Sin PHI en logs ni eventos: ids, enums y conteos. El token vive en memoria hasta el mail y no se loguea; `sendEmail`
 * guarda en `EmailLog` solo el host del link.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prismaService } from "@/lib/db";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { sendEmail } from "@/lib/email";
import "@/lib/email/log";
import { privacyErasureConfirmEmail } from "@/lib/email/templates-privacy";
import { recordUserSecurityEventInTx } from "@/lib/two-factor-internal";
import {
  ERASURE_CONFIRM_MAX_ATTEMPTS,
  ERASURE_CONFIRM_MAX_SENDS,
  ERASURE_CONFIRM_RESEND_COOLDOWN_MS,
  ERASURE_CONFIRM_TTL_MS,
  ERASURE_COPY,
  type ErasureStatus,
} from "@/lib/patient-erasure-types";

type Tx = Prisma.TransactionClient;

/** Ruta pública del canje (SUP-PUB). */
export const ERASURE_CONFIRM_PATH = "/privacidad/confirmar";
/** `EmailLog.entity` de los mails del pedido (C-SUP6.3 los barre por `entityId` = id del pedido; y por `toHash`). */
export const ERASURE_REQUEST_EMAIL_ENTITY = "PatientErasureRequest";

/**
 * Copy de la página pública (default de SUP-TOK para SUP-PUB). `prompt` es literal de C-SUP2. `invalid` es LA respuesta
 * para todo canje que no confirma (inválido, vencido, usado, inexistente, cerrado): no dice cuál fue.
 */
export const ERASURE_CONFIRM_PUBLIC_COPY = {
  prompt: "Confirmo que quiero suprimir mi cuenta y mis datos",
  confirmed:
    "Listo: confirmaste el pedido. Nuestro equipo lo revisa y hace la supresión; te avisamos por mail cuando esté hecha.",
  // CF6c ZF1 (ZB-16): «el formulario de privacidad» (lo que hay debajo, con su link), no «la página» (que es la política).
  invalid:
    "Este link no sirve: puede haber vencido o ya se usó. Si todavía querés suprimir tu cuenta, escribinos de nuevo desde el formulario de privacidad.",
} as const;

/** Rechazos de la emisión (los muestra Plataforma). */
export type ErasureConfirmIssueRefusal =
  | "not_found" // el pedido no existe
  | "bad_thread" // el ticket no es LEAD + PRIVACY (P0C-7)
  | "bad_status" // el pedido no está OPEN ni AWAITING
  | "account_not_found" // la cuenta del pedido no existe (C-SUP1 a)
  | "staff" // superadmin, membresía, profesional o sesión de soporte (C-SUP1 b, c)
  | "max_sends" // ya se mandó 3 veces
  | "too_soon"; // menos de 60 s desde el último envío

export const ERASURE_CONFIRM_ISSUE_COPY: Record<ErasureConfirmIssueRefusal, string> = {
  not_found: "No encontramos ese pedido.",
  bad_thread: "Este ticket no es un pedido de privacidad de la web: no se puede pedir confirmación desde acá.",
  bad_status: "Este pedido ya no espera la confirmación del titular.",
  account_not_found: ERASURE_COPY.notFound,
  staff: ERASURE_COPY.staff,
  max_sends: `Ya mandamos el link ${ERASURE_CONFIRM_MAX_SENDS} veces: no se puede reenviar más.`,
  too_soon: "Esperá un minuto antes de reenviar el link.",
};

export type ErasureConfirmIssueResult =
  | { ok: true; data: { sentAt: Date; expiresAt: Date; sends: number; mail: "sent" | "not_sent" } }
  | { ok: false; code: ErasureConfirmIssueRefusal; error: string; retryAfterS?: number };

// ── Token (puro) ──────────────────────────────────────────────────────────────

const TOKEN_BYTES = 32;
/** 32 bytes en base64url sin relleno = 43 caracteres. */
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
/** Forma de id (cuid / los de test). Lo mismo que acepta el `result` del pedido (`patient-erasure-types.ts`). */
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function tokenBytes(token: string): Buffer | null {
  if (!TOKEN_RE.test(token)) return null;
  const buf = Buffer.from(token, "base64url");
  // Solo la codificación canónica (ver cabecera): el último carácter tiene 2 bits que base64url ignora al decodificar.
  if (buf.length !== TOKEN_BYTES || buf.toString("base64url") !== token) return null;
  return buf;
}

/** sha256 hex de los 32 bytes del token; `null` si el token no tiene la forma exacta. Exportado para los tests. */
export function erasureConfirmTokenHash(token: string): string | null {
  const buf = tokenBytes(token);
  return buf ? createHash("sha256").update(buf).digest("hex") : null;
}

function sameHex(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

/** Link absoluto del mail. */
export function erasureConfirmUrl(requestId: string, token: string): string {
  const base = env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");
  return `${base}${ERASURE_CONFIRM_PATH}?r=${encodeURIComponent(requestId)}&t=${encodeURIComponent(token)}`;
}

/**
 * GET de `/privacidad/confirmar` (SUP-PUB): valida la FORMA de `r` y `t` sin tocar la base. `null` = link roto (la
 * página muestra la misma respuesta genérica). Que la forma sea válida no dice nada del pedido: el GET no consulta, así
 * un previsualizador de links no aprende si el pedido existe.
 */
export function parseErasureConfirmParams(input: { r?: unknown; t?: unknown }): { requestId: string; token: string } | null {
  const r = input?.r;
  const t = input?.t;
  if (typeof r !== "string" || typeof t !== "string") return null;
  if (!REQUEST_ID_RE.test(r) || tokenBytes(t) === null) return null;
  return { requestId: r, token: t };
}

// ── Emisión ───────────────────────────────────────────────────────────────────

class IssueRefused extends Error {
  constructor(
    readonly code: ErasureConfirmIssueRefusal,
    readonly retryAfterS?: number
  ) {
    super(code);
    this.name = "IssueRefused";
  }
}

type RequestRow = {
  id: string;
  status: ErasureStatus;
  userId: string;
  confirmSends: number;
  confirmSentAt: Date | null;
  threadKind: string;
  threadSource: string | null;
};

/**
 * Emite (o reemite) el link de confirmación y lo manda a `UserProfile.email` DESPUÉS del commit. OPEN o AWAITING →
 * AWAITING con hash nuevo, `confirmSentAt = now`, vence a las 72 h y `confirmSends + 1`; el token anterior muere.
 *
 * `inTx` (SUP-PLAT): el `auditPlatformGlobalInTx` de la action, en la MISMA tx (si tira, se revierte y no sale el mail).
 * `now` solo para los tests. Los rechazos no escriben nada; un error de la base se propaga.
 */
export async function issueErasureConfirmation(p: {
  requestId: string;
  now?: Date;
  inTx?: (tx: Tx, out: { sends: number; sentAt: Date; expiresAt: Date }) => Promise<unknown>;
}): Promise<ErasureConfirmIssueResult> {
  const now = p.now ?? new Date();
  if (!REQUEST_ID_RE.test(p.requestId)) return refuse("not_found");
  let issued: { email: string; userId: string; token: string; sends: number; expiresAt: Date };
  try {
    issued = await prismaService.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
        const rows = await tx.$queryRaw<RequestRow[]>`
          SELECT r.id, r.status, r."userId", r."confirmSends", r."confirmSentAt",
                 t.kind::text AS "threadKind", t.source::text AS "threadSource"
            FROM "PatientErasureRequest" r
            JOIN "SupportThread" t ON t.id = r."threadId"
           WHERE r.id = ${p.requestId}
             FOR UPDATE OF r`;
        const row = rows[0];
        if (!row) throw new IssueRefused("not_found");
        if (row.threadKind !== "LEAD" || row.threadSource !== "PRIVACY") throw new IssueRefused("bad_thread");
        if (row.status !== "OPEN" && row.status !== "AWAITING") throw new IssueRefused("bad_status");

        const account = await tx.userProfile.findUnique({
          where: { id: row.userId },
          select: { email: true, isPlatformAdmin: true },
        });
        if (!account) throw new IssueRefused("account_not_found");
        const [memberships, practitioners, sessions] = await Promise.all([
          tx.membership.count({ where: { userId: row.userId } }),
          tx.practitioner.count({ where: { userId: row.userId } }),
          tx.supportSession.count({ where: { superadminId: row.userId } }),
        ]);
        if (account.isPlatformAdmin || memberships + practitioners + sessions > 0) throw new IssueRefused("staff");

        if (row.confirmSends >= ERASURE_CONFIRM_MAX_SENDS) throw new IssueRefused("max_sends");
        if (row.confirmSentAt) {
          const wait = row.confirmSentAt.getTime() + ERASURE_CONFIRM_RESEND_COOLDOWN_MS - now.getTime();
          if (wait > 0) throw new IssueRefused("too_soon", Math.ceil(wait / 1000));
        }

        const raw = randomBytes(TOKEN_BYTES);
        const token = raw.toString("base64url");
        const hash = createHash("sha256").update(raw).digest("hex");
        const sends = row.confirmSends + 1;
        const expiresAt = new Date(now.getTime() + ERASURE_CONFIRM_TTL_MS);
        // CAS (SUP-MIG-H1): el estado y el contador que se leyeron bajo lock.
        const cas = await tx.patientErasureRequest.updateMany({
          where: { id: row.id, status: row.status, confirmSends: row.confirmSends },
          data: { status: "AWAITING", confirmTokenHash: hash, confirmSentAt: now, confirmExpiresAt: expiresAt, confirmSends: sends },
        });
        if (cas.count !== 1) throw new Error("patient_erasure_confirm_issue_cas"); // imposible con el FOR UPDATE
        if (p.inTx) await p.inTx(tx, { sends, sentAt: now, expiresAt });
        return { email: account.email, userId: row.userId, token, sends, expiresAt };
      },
      { timeout: 15_000, maxWait: 5_000 }
    );
  } catch (err) {
    if (err instanceof IssueRefused) return refuse(err.code, err.retryAfterS);
    throw err;
  }

  // Después del commit: un mail que no sale no deshace el envío (cuenta como envío; Plataforma ve «no salió» y reenvía).
  const rendered = privacyErasureConfirmEmail({ url: erasureConfirmUrl(p.requestId, issued.token), expiresAt: issued.expiresAt });
  const sent = await sendEmail({
    ...rendered,
    kind: "privacy_erasure_confirm",
    to: issued.email,
    tenantId: null,
    entity: ERASURE_REQUEST_EMAIL_ENTITY,
    entityId: p.requestId,
  });
  logger.info("privacy.erasure.confirm_issued", { requestId: p.requestId, sends: issued.sends, mailOk: sent.ok });
  return { ok: true, data: { sentAt: now, expiresAt: issued.expiresAt, sends: issued.sends, mail: sent.ok ? "sent" : "not_sent" } };
}

function refuse(code: ErasureConfirmIssueRefusal, retryAfterS?: number): ErasureConfirmIssueResult {
  return {
    ok: false,
    code,
    error: ERASURE_CONFIRM_ISSUE_COPY[code],
    ...(retryAfterS !== undefined ? { retryAfterS } : {}),
  };
}

// ── Canje ─────────────────────────────────────────────────────────────────────

type RedeemRow = {
  id: string;
  status: ErasureStatus;
  userId: string;
  confirmTokenHash: string | null;
  confirmExpiresAt: Date | null;
  confirmAttempts: number;
};

/** Motivo interno (solo para el log; la respuesta es siempre la misma). */
type RedeemMiss = "malformed" | "not_found" | "not_awaiting" | "expired" | "mismatch" | "locked_out";

/**
 * POST de `/privacidad/confirmar` (SUP-PUB). Devuelve `{ confirmed: true }` solo si este canje hizo el CAS
 * AWAITING → CONFIRMED; cualquier otra cosa es `{ confirmed: false }`, igual para todos los motivos (C-SUP2). Un error de
 * la base se propaga (la página muestra un error genérico, no «link inválido»).
 */
export async function redeemErasureConfirmation(p: { requestId: string; token: string; now?: Date }): Promise<{ confirmed: boolean }> {
  const now = p.now ?? new Date();
  const fail = (miss: RedeemMiss) => {
    logger.info("privacy.erasure.confirm_rejected", { requestId: REQUEST_ID_RE.test(p.requestId) ? p.requestId : undefined, reason: miss });
    return { confirmed: false } as const;
  };
  if (typeof p.requestId !== "string" || !REQUEST_ID_RE.test(p.requestId)) return fail("malformed");
  const presented = typeof p.token === "string" ? erasureConfirmTokenHash(p.token) : null;

  const outcome = await prismaService.$transaction(
    async (tx): Promise<{ confirmed: true } | { miss: RedeemMiss }> => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
      const rows = await tx.$queryRaw<RedeemRow[]>`
        SELECT id, status, "userId", "confirmTokenHash", "confirmExpiresAt", "confirmAttempts"
          FROM "PatientErasureRequest"
         WHERE id = ${p.requestId}
           FOR UPDATE`;
      const row = rows[0];
      if (!row) return { miss: "not_found" };
      if (row.status !== "AWAITING" || !row.confirmTokenHash || !row.confirmExpiresAt) return { miss: "not_awaiting" };
      if (row.confirmExpiresAt.getTime() <= now.getTime()) return { miss: "expired" };

      const attempts = row.confirmAttempts + 1;
      const ok = presented !== null && sameHex(presented, row.confirmTokenHash);
      if (ok) {
        const cas = await tx.patientErasureRequest.updateMany({
          where: { id: row.id, status: "AWAITING", confirmTokenHash: row.confirmTokenHash },
          data: { status: "CONFIRMED", identityVia: "EMAIL_LINK", confirmedAt: now, confirmTokenHash: null, confirmAttempts: attempts },
        });
        if (cas.count !== 1) return { miss: "not_awaiting" };
        await recordUserSecurityEventInTx(tx, {
          userId: row.userId,
          kind: "privacy.erasure.confirmed",
          payload: { via: "EMAIL_LINK", requestId: row.id },
        });
        return { confirmed: true };
      }

      const lockOut = attempts >= ERASURE_CONFIRM_MAX_ATTEMPTS;
      await tx.patientErasureRequest.updateMany({
        where: { id: row.id, status: "AWAITING", confirmAttempts: row.confirmAttempts },
        data: lockOut
          ? { status: "CLOSED", closeReason: "not_confirmed", closedAt: now, confirmTokenHash: null, confirmAttempts: attempts }
          : { confirmAttempts: attempts },
      });
      return { miss: lockOut ? "locked_out" : "mismatch" };
    },
    { timeout: 15_000, maxWait: 5_000 }
  );

  if ("miss" in outcome) {
    if (outcome.miss === "locked_out") logger.warn("privacy.erasure.confirm_locked_out", { requestId: p.requestId });
    return fail(outcome.miss);
  }
  logger.info("privacy.erasure.confirmed", { requestId: p.requestId, via: "EMAIL_LINK" });
  return { confirmed: true };
}
