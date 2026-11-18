/**
 * [CF6-TOK1..8] · CF6c W1 (SUP-TOK): núcleo del link de confirmación de la supresión (`EMAIL_LINK`), en
 * `lib/patient-erasure-confirm-internal.ts` (canal service, `server-only`). La página GET/POST `/privacidad/confirmar` es de
 * SUP-PUB (W2) y la action «Pedir confirmación al titular» de SUP-PLAT (W2): acá se prueba el núcleo que las dos llaman.
 *
 * C-SUP2 (literal): «`requestErasureConfirmation` genera 32 bytes aleatorios, guarda el sha256 y manda el link a
 * `UserProfile.email`, nunca a `leadEmail`. Vence a las 72 h; reenvío máximo 3, con 60 s entre envíos.
 * `GET /privacidad/confirmar?r=<id>&t=<token>` no escribe: muestra «Confirmo que quiero suprimir mi cuenta y mis datos».
 * El POST compara con `timingSafeEqual`, suma `confirmAttempts` (10 → `CLOSED/not_confirmed`) y hace CAS
 * `AWAITING → CONFIRMED` limpiando `confirmTokenHash`. La respuesta es idéntica para token inválido, vencido o ya usado.»
 * «Al confirmar se escribe `UserSecurityEvent` `privacy.erasure.confirmed { via, requestId }`.»
 * SUP-MIG-H1: todo UPDATE del pedido va por `updateMany` con CAS (`where status`): Prisma pone `updatedAt` y el guard
 * rechaza tocar un pedido CLOSED / EXECUTED.
 *
 *   [CF6-TOK1] el mail sale a `UserProfile.email` (no al `leadEmail` del ticket), con el link `?r=<id>&t=<token>`.
 *   [CF6-TOK2] la base guarda solo el sha256 hex (ni el token en la fila ni en `EmailLog`), 72 h de vida, `confirmSends` 1.
 *   [CF6-TOK3] (núcleo) leer los parámetros del GET no toca la base y rechaza formas raras. La ruta la cierra SUP-PUB.
 *   [CF6-TOK4] POST válido → CAS a CONFIRMED (`EMAIL_LINK`, `confirmedAt`, hash NULL) + `privacy.erasure.confirmed`.
 *   [CF6-TOK5] token vencido, ya usado, ajeno, de otro pedido o con forma rara → la MISMA respuesta y el pedido sin
 *              confirmar (vencido / usado / inexistente: 0 cambios; ajeno sobre un pedido vivo: solo suma el intento).
 *   [CF6-TOK6] 10 intentos fallidos cierran el pedido (`CLOSED / not_confirmed`, hash NULL); el token bueno ya no sirve.
 *   [CF6-TOK7] reenvío: 60 s entre envíos, cuarto envío rechazado, el token anterior muere; rechazos de estado, cuenta del
 *              equipo, cuenta inexistente y ticket que no es LEAD + PRIVACY; el hook `inTx` va en la misma tx.
 *   [CF6-TOK8] dos POST simultáneos con el token bueno → uno solo confirma (un solo evento).
 *
 * Contra Postgres en los 3 roles (`test:integration`, `:owner`, `:service`). Se mockea solo el transporte del mail.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  ERASURE_CONFIRM_PATH,
  erasureConfirmTokenHash,
  issueErasureConfirmation,
  parseErasureConfirmParams,
  redeemErasureConfirmation,
} from "@/lib/patient-erasure-confirm-internal";
import { ERASURE_CONFIRM_TTL_MS } from "@/lib/patient-erasure-types";
import { __setEmailTransportForTests, type SendEmailInput, type SendEmailResult } from "@/lib/email";
import { createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { cleanupErasureRequests } from "@/tests/helpers/erasure-cleanup";

const RUN = process.env.INTEGRATION === "1";

/** Registro a mano (no `vi.fn`: vitest 2.1.9 rompe con un fn que tira a través de un mock). */
const mail = {
  sent: [] as SendEmailInput[],
  transport: async (i: SendEmailInput): Promise<SendEmailResult> => {
    mail.sent.push(i);
    return { ok: true, transport: "resend", providerId: `re_${mail.sent.length}` };
  },
};

const MIN = 60_000;

describe.skipIf(!RUN)("[CF6-TOK] link de confirmación de la supresión (C-SUP2, núcleo)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  const users: string[] = [];
  const threads: string[] = [];
  const requests: string[] = [];

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
  });

  afterAll(async () => {
    if (!db) return;
    await cleanupErasureRequests(db, { threadIds: threads, userIds: users });
    if (requests.length) await db.emailLog.deleteMany({ where: { entity: "PatientErasureRequest", entityId: { in: requests } } });
    if (users.length) {
      // UserSecurityEvent es solo inserción: la limpieza de TEST la saltea en réplica.
      await db.$transaction([
        db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
        db.$executeRaw`DELETE FROM "UserSecurityEvent" WHERE "userId" = ANY(${users}::text[])`,
      ]);
      await db.membership.deleteMany({ where: { userId: { in: users } } });
      await T?.cleanup();
      await db.userProfile.deleteMany({ where: { id: { in: users } } });
    }
    await db.$disconnect();
  });

  beforeEach(() => {
    mail.sent.length = 0;
    __setEmailTransportForTests(mail.transport);
  });

  afterEach(() => {
    __setEmailTransportForTests(null);
  });

  // ── fixtures (owner) ────────────────────────────────────────────────────────────────────────────────────────────

  async function profile(o: { admin?: boolean } = {}): Promise<string> {
    const id = `cf6tok-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id, email: `${id}@test.local`, fullName: "Persona Sintética", isPlatformAdmin: o.admin ?? false } });
    users.push(id);
    return id;
  }

  /** Ticket LEAD de privacidad (con OTRO email tipeado) y su pedido OPEN, como lo dejaría `linkPrivacyTicketAccount`. */
  async function pending(o: { userId?: string; source?: "PRIVACY" | "LANDING" } = {}) {
    const userId = o.userId ?? (await profile());
    const leadEmail = `tipeado-${uniqueSuffix()}@example.test`;
    const t = await db.supportThread.create({
      data: { kind: "LEAD", subject: "Privacidad · Pedido de supresión", leadName: "Persona sintética", leadEmail, source: o.source ?? "PRIVACY" },
      select: { id: true },
    });
    threads.push(t.id);
    const r = await db.patientErasureRequest.create({ data: { threadId: t.id, userId }, select: { id: true } });
    requests.push(r.id);
    return { id: r.id, userId, email: `${userId}@test.local`, leadEmail, threadId: t.id };
  }

  const row = (id: string) => db.patientErasureRequest.findUniqueOrThrow({ where: { id } });
  const events = (userId: string) =>
    db.userSecurityEvent.findMany({ where: { userId, kind: "privacy.erasure.confirmed" }, orderBy: { createdAt: "asc" } });

  /** El token del último mail (la única forma de conocerlo: la base no lo tiene). */
  function tokenOf(m: SendEmailInput): { r: string; t: string } {
    const match = /[?&]r=([A-Za-z0-9_-]+)&t=([A-Za-z0-9_-]+)/.exec(m.text);
    if (!match) throw new Error("el mail no trae el link");
    return { r: match[1], t: match[2] };
  }

  async function issued(o: { userId?: string; now?: Date } = {}) {
    const p = await pending({ userId: o.userId });
    const r = await issueErasureConfirmation({ requestId: p.id, now: o.now });
    expect(r.ok).toBe(true);
    return { ...p, token: tokenOf(mail.sent[mail.sent.length - 1]).t };
  }

  // ── [CF6-TOK1] ───────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-TOK1] el link sale a `UserProfile.email` (nunca al `leadEmail` del ticket)", async () => {
    const p = await pending();
    const r = await issueErasureConfirmation({ requestId: p.id });
    expect(r).toMatchObject({ ok: true, data: { sends: 1, mail: "sent" } });
    expect(mail.sent).toHaveLength(1);
    const m = mail.sent[0];
    expect(m.to).toBe(p.email);
    expect(JSON.stringify(m)).not.toContain(p.leadEmail);
    expect(m.kind).toBe("privacy_erasure_confirm");
    expect(m).toMatchObject({ tenantId: null, entity: "PatientErasureRequest", entityId: p.id });
    const link = tokenOf(m);
    expect(link.r).toBe(p.id);
    expect(link.t).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 bytes en base64url
    expect(m.text).toContain(`${ERASURE_CONFIRM_PATH}?r=${p.id}&t=${link.t}`);
    expect(m.subject).not.toContain(link.t);
  });

  // ── [CF6-TOK2] ───────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-TOK2] la base guarda solo el sha256 hex del token, con 72 h de vida", async () => {
    const p = await issued();
    const r = await row(p.id);
    const expected = createHash("sha256").update(Buffer.from(p.token, "base64url")).digest("hex");
    expect(r.confirmTokenHash).toBe(expected);
    expect(erasureConfirmTokenHash(p.token)).toBe(expected);
    expect(r.confirmTokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(r)).not.toContain(p.token);
    expect(r).toMatchObject({ status: "AWAITING", confirmSends: 1, confirmAttempts: 0, identityVia: null, confirmedAt: null });
    expect(r.confirmExpiresAt!.getTime() - r.confirmSentAt!.getTime()).toBe(ERASURE_CONFIRM_TTL_MS);
    expect(ERASURE_CONFIRM_TTL_MS).toBe(72 * 60 * MIN);
    // El sink de EmailLog guarda el host del link, nunca el link (lleva el token).
    const logs = await db.emailLog.findMany({ where: { entity: "PatientErasureRequest", entityId: p.id } });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ kind: "privacy_erasure_confirm", tenantId: null, status: "sent" });
    expect(JSON.stringify(logs)).not.toContain(p.token);
    // Dos emisiones nunca dan el mismo token.
    const q = await issued();
    expect(q.token).not.toBe(p.token);
  });

  // ── [CF6-TOK3] ───────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-TOK3] leer los parámetros del GET no toca la base y rechaza formas raras", async () => {
    const p = await issued();
    const before = await row(p.id);
    for (let i = 0; i < 3; i++) expect(parseErasureConfirmParams({ r: p.id, t: p.token })).toEqual({ requestId: p.id, token: p.token });
    expect(await row(p.id)).toEqual(before);
    for (const bad of [
      {},
      { r: p.id },
      { t: p.token },
      { r: [p.id], t: p.token },
      { r: p.id, t: [p.token] },
      { r: "x".repeat(65), t: p.token },
      { r: "con espacio", t: p.token },
      { r: p.id, t: `${p.token}A` },
      { r: p.id, t: p.token.slice(1) },
      { r: p.id, t: p.token.replace(/.$/, "+") },
    ]) {
      expect(parseErasureConfirmParams(bad as never)).toBeNull();
    }
  });

  // ── [CF6-TOK4] ───────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-TOK4] POST válido → CAS AWAITING → CONFIRMED limpiando el hash, con `privacy.erasure.confirmed`", async () => {
    const p = await issued();
    const before = await row(p.id);
    const out = await redeemErasureConfirmation({ requestId: p.id, token: p.token });
    expect(out).toEqual({ confirmed: true });
    const r = await row(p.id);
    expect(r).toMatchObject({ status: "CONFIRMED", identityVia: "EMAIL_LINK", confirmTokenHash: null, confirmAttempts: 1, confirmSends: 1 });
    expect(r.confirmedAt).toBeInstanceOf(Date);
    // Lo demás queda como estaba (el envío y su vencimiento son parte de la constancia).
    expect(r.confirmSentAt).toEqual(before.confirmSentAt);
    expect(r.confirmExpiresAt).toEqual(before.confirmExpiresAt);
    expect(r.executedAt).toBeNull();
    const ev = await events(p.userId);
    expect(ev).toHaveLength(1);
    expect(ev[0].payload).toEqual({ via: "EMAIL_LINK", requestId: p.id });
    expect(ev[0].tenantId).toBeNull();
    expect(JSON.stringify(ev)).not.toContain(p.token);
    expect(JSON.stringify(ev)).not.toContain(before.confirmTokenHash!);
  });

  // ── [CF6-TOK5] ───────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-TOK5] vencido, usado, ajeno, inexistente o con forma rara → la misma respuesta y sin confirmar", async () => {
    const outs: unknown[] = [];

    // Vencido: emitido hace 73 h (vence hace 1 h). 0 cambios.
    const old = await issued({ now: new Date(Date.now() - 73 * 60 * MIN) });
    const oldBefore = await row(old.id);
    outs.push(await redeemErasureConfirmation({ requestId: old.id, token: old.token }));
    expect(await row(old.id)).toEqual(oldBefore);

    // Ya usado: el segundo canje con el mismo token. 0 cambios.
    const used = await issued();
    expect(await redeemErasureConfirmation({ requestId: used.id, token: used.token })).toEqual({ confirmed: true });
    const usedBefore = await row(used.id);
    outs.push(await redeemErasureConfirmation({ requestId: used.id, token: used.token }));
    expect(await row(used.id)).toEqual(usedBefore);

    // Ajeno: el token de A con el `r` de B (B vivo). B no se confirma; suma el intento (C-SUP2: «suma confirmAttempts»).
    const a = await issued();
    const b = await issued();
    const bBefore = await row(b.id);
    outs.push(await redeemErasureConfirmation({ requestId: b.id, token: a.token }));
    const bAfter = await row(b.id);
    expect(bAfter).toMatchObject({ status: "AWAITING", confirmTokenHash: bBefore.confirmTokenHash, confirmAttempts: 1, confirmedAt: null });
    // Y A sigue intacto (su token no se gastó).
    expect(await row(a.id)).toMatchObject({ status: "AWAITING", confirmAttempts: 0 });

    // Pedido inexistente y forma rara del token (sobre un pedido vivo: cuenta como intento fallido).
    outs.push(await redeemErasureConfirmation({ requestId: `cf6tok-nope-${uniqueSuffix()}`, token: a.token }));
    outs.push(await redeemErasureConfirmation({ requestId: a.id, token: "no-es-un-token" }));
    outs.push(await redeemErasureConfirmation({ requestId: "con espacio", token: a.token }));

    // Pedido que todavía no pidió confirmación (OPEN, sin hash). 0 cambios.
    const open = await pending();
    const openBefore = await row(open.id);
    outs.push(await redeemErasureConfirmation({ requestId: open.id, token: a.token }));
    expect(await row(open.id)).toEqual(openBefore);

    // La respuesta es idéntica en todos los casos (la página no puede distinguir por qué falló).
    for (const o of outs) expect(o).toEqual({ confirmed: false });
    for (const u of [old, used, a, b, open]) {
      expect(await events(u.userId)).toHaveLength(u === used ? 1 : 0);
    }
    for (const u of [old, a, b]) expect((await row(u.id)).status).toBe("AWAITING");
  });

  // ── [CF6-TOK6] ───────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-TOK6] 10 intentos fallidos cierran el pedido (`CLOSED / not_confirmed`) y el token bueno ya no sirve", async () => {
    const p = await issued();
    const wrong = Buffer.alloc(32, 7).toString("base64url");
    for (let i = 1; i <= 9; i++) {
      expect(await redeemErasureConfirmation({ requestId: p.id, token: wrong })).toEqual({ confirmed: false });
    }
    expect(await row(p.id)).toMatchObject({ status: "AWAITING", confirmAttempts: 9 });
    expect(await redeemErasureConfirmation({ requestId: p.id, token: wrong })).toEqual({ confirmed: false });
    const r = await row(p.id);
    expect(r).toMatchObject({
      status: "CLOSED",
      closeReason: "not_confirmed",
      confirmAttempts: 10,
      confirmTokenHash: null,
      closedByUserId: null,
      identityVia: null,
      confirmedAt: null,
    });
    expect(r.closedAt).toBeInstanceOf(Date);
    // Cerrado = congelado: el token bueno da la misma respuesta y no cambia nada (ni el `updatedAt`).
    expect(await redeemErasureConfirmation({ requestId: p.id, token: p.token })).toEqual({ confirmed: false });
    expect(await row(p.id)).toEqual(r);
    expect(await events(p.userId)).toHaveLength(0);
    // Y no se le puede reenviar el link.
    expect(await issueErasureConfirmation({ requestId: p.id })).toMatchObject({ ok: false, code: "bad_status" });
  });

  // ── [CF6-TOK7] ───────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-TOK7] reenvío: 60 s entre envíos, máximo 3, el token anterior muere; rechazos y el hook `inTx`", async () => {
    const p = await pending();
    const t0 = new Date();
    expect(await issueErasureConfirmation({ requestId: p.id, now: t0 })).toMatchObject({ ok: true, data: { sends: 1 } });
    const first = tokenOf(mail.sent[0]).t;

    const soon = await issueErasureConfirmation({ requestId: p.id, now: new Date(t0.getTime() + 30_000) });
    expect(soon).toMatchObject({ ok: false, code: "too_soon", retryAfterS: 30 });
    expect(mail.sent).toHaveLength(1);

    expect(await issueErasureConfirmation({ requestId: p.id, now: new Date(t0.getTime() + MIN) })).toMatchObject({ ok: true, data: { sends: 2 } });
    const second = tokenOf(mail.sent[1]).t;
    expect(second).not.toBe(first);
    expect(await issueErasureConfirmation({ requestId: p.id, now: new Date(t0.getTime() + 2 * MIN) })).toMatchObject({ ok: true, data: { sends: 3 } });
    const third = tokenOf(mail.sent[2]).t;

    const fourth = await issueErasureConfirmation({ requestId: p.id, now: new Date(t0.getTime() + 10 * MIN) });
    expect(fourth).toMatchObject({ ok: false, code: "max_sends" });
    expect(mail.sent).toHaveLength(3);
    const r = await row(p.id);
    expect(r).toMatchObject({ status: "AWAITING", confirmSends: 3 });
    expect(r.confirmSentAt!.getTime()).toBe(t0.getTime() + 2 * MIN);
    // Todos los mails a la casilla de la cuenta.
    expect(new Set(mail.sent.map((m) => m.to))).toEqual(new Set([p.email]));

    // El token anterior murió con el reenvío; el último sirve.
    expect(await redeemErasureConfirmation({ requestId: p.id, token: first })).toEqual({ confirmed: false });
    expect(await redeemErasureConfirmation({ requestId: p.id, token: second })).toEqual({ confirmed: false });
    expect(await redeemErasureConfirmation({ requestId: p.id, token: third })).toEqual({ confirmed: true });
    // Confirmado: no se reenvía.
    expect(await issueErasureConfirmation({ requestId: p.id, now: new Date(t0.getTime() + 20 * MIN) })).toMatchObject({ ok: false, code: "bad_status" });

    // Rechazos sin tocar nada: pedido inexistente, cuenta del equipo, superadmin, cuenta inexistente, ticket no PRIVACY.
    expect(await issueErasureConfirmation({ requestId: `cf6tok-nope-${uniqueSuffix()}` })).toMatchObject({ ok: false, code: "not_found" });

    const staffUser = await profile();
    await db.membership.create({ data: { userId: staffUser, tenantId: T.tenantId, role: "PRACTITIONER", acceptedAt: new Date() } });
    const staff = await pending({ userId: staffUser });
    const admin = await pending({ userId: await profile({ admin: true }) });
    const ghost = await pending({ userId: `cf6tok-ghost-${uniqueSuffix()}` });
    const landing = await pending({ source: "LANDING" });
    const refusals = {
      staff: await issueErasureConfirmation({ requestId: staff.id }),
      admin: await issueErasureConfirmation({ requestId: admin.id }),
      ghost: await issueErasureConfirmation({ requestId: ghost.id }),
      landing: await issueErasureConfirmation({ requestId: landing.id }),
    };
    expect(refusals.staff).toMatchObject({ ok: false, code: "staff" });
    expect(refusals.admin).toMatchObject({ ok: false, code: "staff" });
    expect(refusals.ghost).toMatchObject({ ok: false, code: "account_not_found" });
    expect(refusals.landing).toMatchObject({ ok: false, code: "bad_thread" });
    for (const x of Object.values(refusals)) expect(typeof (x as { error?: unknown }).error).toBe("string");
    for (const x of [staff, admin, ghost, landing]) expect(await row(x.id)).toMatchObject({ status: "OPEN", confirmSends: 0, confirmTokenHash: null });
    expect(mail.sent).toHaveLength(3);

    // El hook `inTx` corre en la misma tx (con lo emitido); si tira, se revierte todo y no sale el mail.
    const hooked = await pending();
    const seen: unknown[] = [];
    expect(
      await issueErasureConfirmation({
        requestId: hooked.id,
        inTx: async (tx, out) => {
          seen.push(out);
          const inside = await tx.patientErasureRequest.findUniqueOrThrow({ where: { id: hooked.id } });
          expect(inside.status).toBe("AWAITING");
        },
      })
    ).toMatchObject({ ok: true });
    expect(seen).toEqual([expect.objectContaining({ sends: 1, expiresAt: expect.any(Date) })]);
    const boom = await pending();
    await expect(
      issueErasureConfirmation({
        requestId: boom.id,
        inTx: async () => {
          throw new Error("audit roto");
        },
      })
    ).rejects.toThrow("audit roto");
    expect(await row(boom.id)).toMatchObject({ status: "OPEN", confirmSends: 0, confirmTokenHash: null });
    expect(mail.sent.filter((m) => m.entityId === boom.id)).toHaveLength(0);
  });

  // ── [CF6-TOK8] ───────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-TOK8] dos POST simultáneos con el token bueno → uno solo confirma", async () => {
    const p = await issued();
    const outs = await Promise.all([
      redeemErasureConfirmation({ requestId: p.id, token: p.token }),
      redeemErasureConfirmation({ requestId: p.id, token: p.token }),
      redeemErasureConfirmation({ requestId: p.id, token: p.token }),
    ]);
    expect(outs.filter((o) => o.confirmed)).toHaveLength(1);
    expect(outs.filter((o) => !o.confirmed)).toHaveLength(2);
    expect(await row(p.id)).toMatchObject({ status: "CONFIRMED", confirmAttempts: 1, confirmTokenHash: null });
    expect(await events(p.userId)).toHaveLength(1);
  });
});
