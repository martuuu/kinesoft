/**
 * CF4 · [CF4-MPR] Renovación del token de Mercado Pago serializada por cuenta (cf4-design §C.a, sesión MPR, W1).
 *
 * El bug: el refresh token de MP es ROTATIVO (el usado deja de servir). Dos refreshers a la vez (dos requests, o el
 * cron y un request) canjeaban el mismo refresh token: uno ganaba en MP y el otro recibía `invalid_grant`. El CAS por
 * `version` evitaba casi siempre la marca falsa de REAUTH, pero no en todas las intercalaciones: el caso concurrente
 * de `tp2o-mp-connect` era flaky con el rol owner, y el cron (que tenía su propio canje) podía mandar un «Reconectá tu
 * Mercado Pago» FALSO. El fix: advisory lock de tx `kinesoft:mpref:<tenant>:<cuenta>` + doble chequeo + HTTP adentro.
 *
 * Contra Postgres en los dos roles y con el MP FALSO (`installFakeMp`: solo se reemplaza la red). Las carreras se
 * arman en la RED: el POST /oauth/token se demora 300 ms (un `fetch` envuelto por el test), así las dos llamadas se
 * superponen siempre y el resultado es determinístico. Nunca MP real (regla de T5).
 */
import { vi, describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import type { PrismaClient } from "@prisma/client";
import {
  withAccountToken,
  refreshAccountToken,
  mpRefreshLockKey,
  setMpRefreshLockTimeoutForTests,
  type MpAccountRef,
} from "@/lib/mp-connect/account-client";
import { runMpConnectMaintenance } from "@/lib/mp-connect/cron-internal";
import { prismaService } from "@/lib/db";
import { mpCredentialAad, openSecret } from "@/lib/secret-box";
import { ownerClient, createEphemeralTenant, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { connectFakeAccount, fakeMpForceReauth, installFakeMp, type InstalledFakeMp } from "@/tests/helpers/mp-connect-fake";

const RUN = process.env.INTEGRATION === "1";
const DAY = 86_400_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!RUN)("[CF4-MPR] refresh del token de Mercado Pago serializado por cuenta", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let fake: InstalledFakeMp | null = null;
  let current: EphemeralTenant | null = null;

  beforeAll(async () => {
    db = ownerClient();
  });

  afterEach(async () => {
    // `uninstall` restaura el fetch real (también pisa el envoltorio de la demora).
    fake?.uninstall();
    fake = null;
    setMpRefreshLockTimeoutForTests(null);
    vi.restoreAllMocks();
    await current?.cleanup();
    current = null;
  });

  afterAll(async () => {
    await db?.$disconnect();
  });

  async function freshTenant() {
    T = await createEphemeralTenant(db);
    current = T;
  }

  async function refOf(accountId: string): Promise<MpAccountRef> {
    const a = await db.mpAccount.findUniqueOrThrow({ where: { id: accountId } });
    return { id: a.id, tenantId: a.tenantId, kind: a.kind, status: a.status, mpUserId: a.mpUserId, webhookRef: a.webhookRef };
  }

  const tokenCalls = () => (fake?.calls ?? []).filter((u) => u.endsWith("/oauth/token")).length;

  /** Demora cada POST /oauth/token `ms` (después de `during`, que corre mientras el canje está «en vuelo»). */
  function delayToken(ms: number, during?: () => Promise<void>) {
    const inner = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/oauth/token")) {
        await during?.();
        await sleep(ms);
      }
      return inner(input, init);
    }) as typeof fetch;
  }

  /** ¿Alguien tiene el advisory lock de refresh de esta cuenta? (clave int8 = classid alto + objid bajo, objsubid 1). */
  async function refreshLockHolders(ref: MpAccountRef): Promise<number> {
    const [r] = await db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n
        FROM pg_locks l, (SELECT hashtextextended(${mpRefreshLockKey(ref)}, 0) AS k) h
       WHERE l.locktype = 'advisory' AND l.objsubid = 1 AND l.granted
         AND l.classid::bigint = ((h.k >> 32) & 4294967295) AND l.objid::bigint = (h.k & 4294967295)`;
    return r.n;
  }

  async function storedAccess(accountId: string) {
    const c = await db.mpCredential.findUniqueOrThrow({ where: { mpAccountId: accountId } });
    return { cred: c, access: openSecret(c.accessTokenBox, mpCredentialAad(accountId, "accessToken")) };
  }

  const reauthAudits = (accountId: string) =>
    db.auditEvent.count({ where: { tenantId: T.tenantId, action: "mpAccount.reauth_required", entityId: accountId } });

  it("[CF4-MPR1] dos withAccountToken a la vez con el canje demorado → 1 sola llamada a MP, el mismo token, versión 2, ACTIVE, 0 REAUTH", async () => {
    await freshTenant();
    fake = installFakeMp();
    const acc = await connectFakeAccount(db, T, { accessExpiresAt: new Date(Date.now() + 60_000) });
    const ref = await refOf(acc.accountId);
    let holdersDuringHttp = -1;
    delayToken(300, async () => {
      holdersDuringHttp = await refreshLockHolders(ref);
    });

    const [a, b] = await Promise.all([withAccountToken(ref, async (t) => t), withAccountToken(ref, async (t) => t)]);

    expect(typeof a).toBe("string");
    expect(a).toBe(b);
    expect(a).not.toBe(acc.accessToken);
    expect(tokenCalls()).toBe(1);
    // El HTTP corre con el lock tomado (prueba también que la clave de `refreshLockHolders` es la buena para MPR4).
    expect(holdersDuringHttp).toBe(1);
    const { cred, access } = await storedAccess(acc.accountId);
    expect(cred.version).toBe(2);
    expect(access).toBe(a);
    expect((await db.mpAccount.findUniqueOrThrow({ where: { id: acc.accountId } })).status).toBe("ACTIVE");
    expect(await reauthAudits(acc.accountId)).toBe(0);
    expect(await refreshLockHolders(ref)).toBe(0);
  });

  it("[CF4-MPR2] el cron y un pedido a la vez → 1 renovación y ningún aviso «Reconectá»", async () => {
    await freshTenant();
    fake = installFakeMp();
    const acc = await connectFakeAccount(db, T, { accessExpiresAt: new Date(Date.now() + 60_000) });
    const ref = await refOf(acc.accountId);
    delayToken(300);

    const [cron, token] = await Promise.all([
      runMpConnectMaintenance(new Date(), 8_000, { tenantIds: [T.tenantId] }),
      withAccountToken(ref, async (t) => t),
    ]);

    expect(tokenCalls()).toBe(1);
    expect(cron).toMatchObject({ reauth: 0, errors: 0 });
    expect(cron.refreshed).toBeLessThanOrEqual(1);
    const { cred, access } = await storedAccess(acc.accountId);
    expect(cred.version).toBe(2);
    expect(token).toBe(access);
    expect((await db.mpAccount.findUniqueOrThrow({ where: { id: acc.accountId } })).status).toBe("ACTIVE");
    expect(await reauthAudits(acc.accountId)).toBe(0);
    expect(await db.notification.count({ where: { tenantId: T.tenantId, kind: "SYSTEM" } })).toBe(0);
  });

  it("[CF4-MPR3] revocación real → REAUTH, 1 audit, `marked: true`; el cron avisa una vez", async () => {
    await freshTenant();
    fake = installFakeMp();
    // Pedido: marca y lo dice (`marked`); el segundo intento no vuelve a marcar ni a llamar a MP.
    const acc = await connectFakeAccount(db, T, { accessExpiresAt: new Date(Date.now() + 60_000) });
    const ref = await refOf(acc.accountId);
    fakeMpForceReauth(acc.mpUserId);
    expect(await refreshAccountToken(ref, 30 * DAY, { source: "request" })).toEqual({ error: "reauth", marked: true });
    expect((await db.mpAccount.findUniqueOrThrow({ where: { id: acc.accountId } })).status).toBe("REAUTH_REQUIRED");
    expect(await reauthAudits(acc.accountId)).toBe(1);
    const calls = tokenCalls();
    // El `ref` viejo dice ACTIVE: igual, adentro del lock se re-lee la cuenta (REAUTH) y no se insiste contra MP; el
    // token todavía no venció y sirve.
    const again = await refreshAccountToken(ref, 30 * DAY, { source: "request" });
    expect(again).toEqual({ ok: true, refreshed: false });
    expect(tokenCalls()).toBe(calls);
    expect(await reauthAudits(acc.accountId)).toBe(1);

    // Cron (otra cuenta, del consultorio, también revocada): marca, audita y avisa UNA vez en dos corridas.
    const clinic = await connectFakeAccount(db, T, { seller: 2, kind: "CLINIC", accessExpiresAt: new Date(Date.now() + DAY) });
    fakeMpForceReauth(clinic.mpUserId);
    const r1 = await runMpConnectMaintenance(new Date(), 8_000, { tenantIds: [T.tenantId] });
    const r2 = await runMpConnectMaintenance(new Date(), 8_000, { tenantIds: [T.tenantId] });
    expect(r1).toMatchObject({ refreshed: 0, reauth: 1, errors: 0 });
    expect(r2).toMatchObject({ refreshed: 0, reauth: 0 });
    expect(await reauthAudits(clinic.accountId)).toBe(1);
    const notes = await db.notification.findMany({ where: { tenantId: T.tenantId, kind: "SYSTEM" } });
    // CF5 MPX (F5): el pedido que marca REAUTH también avisa (al profesional dueño); el cron avisa la del consultorio.
    expect(notes.map((n) => [n.userId, n.title, n.link]).sort()).toEqual([
      [T.userId, "Reconectá tu Mercado Pago", "/configuracion?tab=cobros-online"],
      [T.userId, "Reconectá tu Mercado Pago", "/configuracion?tab=mercado-pago"],
    ]);
  });

  it("[CF4-MPR3] revocación con cron y pedido a la vez → una sola marca y un solo audit", async () => {
    await freshTenant();
    fake = installFakeMp();
    const acc = await connectFakeAccount(db, T, { accessExpiresAt: new Date(Date.now() + 60_000) });
    const ref = await refOf(acc.accountId);
    fakeMpForceReauth(acc.mpUserId);
    delayToken(300);
    const [cron, req] = await Promise.all([
      runMpConnectMaintenance(new Date(), 8_000, { tenantIds: [T.tenantId] }),
      refreshAccountToken(ref, 30 * DAY, { source: "request" }),
    ]);
    // Uno solo canjeó (y marcó); el otro vio REAUTH después del lock y no fue a MP.
    expect(tokenCalls()).toBe(1);
    expect(await reauthAudits(acc.accountId)).toBe(1);
    const markedByRequest = "error" in req && req.marked === true;
    expect(cron.reauth).toBe(markedByRequest ? 0 : 1);
    // CF5 MPX (F5): avisa quien marcó (el pedido desde CF5, o el cron): siempre uno.
    expect(await db.notification.count({ where: { tenantId: T.tenantId, kind: "SYSTEM" } })).toBe(1);
  });

  it("[CF4-MPR4] camino rápido (token vigente): sin tx, sin SQL crudo, sin advisory lock y sin MP", async () => {
    await freshTenant();
    fake = installFakeMp();
    const acc = await connectFakeAccount(db, T); // +180 días
    const ref = await refOf(acc.accountId);
    const txSpy = vi.spyOn(prismaService, "$transaction");
    const execSpy = vi.spyOn(prismaService, "$executeRaw");
    const querySpy = vi.spyOn(prismaService, "$queryRaw");
    // Sin espía sobre `prismaService.mpCredential.findFirst`: los delegates de Prisma son proxies y espiarlos rompe el
    // cliente para el resto del archivo. Lo que se afirma es lo que distingue al camino lento: tx, SQL crudo, lock, MP.
    let holders = -1;
    const t = await withAccountToken(ref, async (tok) => {
      holders = await refreshLockHolders(ref);
      return tok;
    });
    expect(t).toBe(acc.accessToken);
    expect(txSpy).not.toHaveBeenCalled();
    expect(execSpy).not.toHaveBeenCalled();
    expect(querySpy).not.toHaveBeenCalled();
    expect(holders).toBe(0);
    expect(tokenCalls()).toBe(0);
  });

  it("[CF4-MPR5] lock tomado por otra tx (timeout corto de test) → token viejo si sigue vigente, `network` si venció", async () => {
    await freshTenant();
    fake = installFakeMp();
    setMpRefreshLockTimeoutForTests(300);
    const soon = await connectFakeAccount(db, T, { accessExpiresAt: new Date(Date.now() + 60_000) });
    const gone = await connectFakeAccount(db, T, { seller: 2, kind: "CLINIC", accessExpiresAt: new Date(Date.now() - 60_000) });
    const refSoon = await refOf(soon.accountId);
    const refGone = await refOf(gone.accountId);

    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const holder = db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${mpRefreshLockKey(refSoon)}, 0))`;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${mpRefreshLockKey(refGone)}, 0))`;
        locked();
        await released;
      },
      { timeout: 15_000 }
    );
    try {
      await isLocked;
      const t0 = Date.now();
      const a = await withAccountToken(refSoon, async (t) => t);
      const b = await withAccountToken(refGone, async (t) => t);
      expect(a).toBe(soon.accessToken);
      expect(b).toEqual({ error: "network" });
      // No esperó los 10 s de prod ni fue a MP.
      expect(Date.now() - t0).toBeLessThan(5_000);
      expect(tokenCalls()).toBe(0);
      expect((await db.mpCredential.findUniqueOrThrow({ where: { mpAccountId: soon.accountId } })).version).toBe(1);
      expect((await db.mpAccount.findUniqueOrThrow({ where: { id: soon.accountId } })).status).toBe("ACTIVE");
    } finally {
      release();
      await holder;
    }
  });
});
