/**
 * GA SET-3K · libro de pedidos de cambio de email (C-SET18, `[GA-SET-3K-8]`) y la escritura Auth → perfil con su
 * compensación (C-SET17.6-.9), contra Postgres en los dos roles. Símbolos REALES de `lib/account-security-internal.ts`;
 * GoTrue es el fake (`tests/helpers/gotrue-fake.ts`) inyectado en el puerto.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { GotrueFake } from "@/tests/helpers/gotrue-fake";
import { __setAuthAdminForTests } from "@/lib/identity/auth-admin";
import {
  cancelEmailChange,
  commitEmailChange,
  isConfirmable,
  isEmailTakenForAccount,
  loadLiveEmailChange,
  recordEmailChangeRequest,
  verifyEmailChangeToken,
  type VerifiedEmailChange,
} from "@/lib/account-security-internal";
import { ownerClient } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";

describe.skipIf(!RUN)("[GA-SET-3K-8] libro de pedidos y cambio de email", () => {
  let db: PrismaClient;
  let fake: GotrueFake;
  let U: string;
  let oldEmail: string;
  const users: string[] = [];

  async function profile(email: string, id: string = randomUUID()): Promise<string> {
    await db.userProfile.create({ data: { id, email, fullName: "Ana Libro" } });
    users.push(id);
    return id;
  }

  beforeAll(async () => {
    db = ownerClient();
  });

  afterAll(async () => {
    __setAuthAdminForTests(null);
    if (!db) return;
    if (users.length) {
      await db.$transaction([
        db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
        db.$executeRaw`DELETE FROM "UserSecurityEvent" WHERE "userId" = ANY(${users}::text[])`,
      ]);
      await db.userProfile.deleteMany({ where: { id: { in: users } } });
    }
    await db.$disconnect();
  });

  beforeEach(async () => {
    fake = new GotrueFake();
    __setAuthAdminForTests(fake);
    oldEmail = `ana-${randomUUID().slice(0, 8)}@viejo.test`;
    const u = fake.seedUser({ email: oldEmail, password: "Clave-1234" });
    U = await profile(oldEmail, u.id);
  });

  const fresh = () => `nueva-${randomUUID().slice(0, 8)}@dominio.test`;
  async function request(to: string, blocked = false) {
    return recordEmailChangeRequest({ userId: U, currentEmail: oldEmail, newEmail: to, blocked });
  }
  function changeOf(token: string | null): VerifiedEmailChange {
    const r = verifyEmailChangeToken(token);
    if (!r.ok) throw new Error(`token inválido: ${r.reason}`);
    return r.change;
  }
  async function kinds(): Promise<string[]> {
    const rows = await db.userSecurityEvent.findMany({ where: { userId: U }, orderBy: { createdAt: "asc" }, select: { kind: true } });
    return rows.map((r) => r.kind);
  }

  it("vivo: el pedido queda con nonce, email ENMASCARADO y vencimiento; sin email entero ni token en el evento", async () => {
    const to = fresh();
    const r = await request(to);
    expect(r.token).toBeTruthy();
    const live = await loadLiveEmailChange(U);
    expect(live).toMatchObject({ nonce: r.nonce, toMasked: `n***@dominio.test`, blocked: false });
    expect(isConfirmable(live, r.nonce)).toBe(true);
    const ev = await db.userSecurityEvent.findFirstOrThrow({ where: { userId: U, kind: "account.email_change_requested" }, select: { payload: true } });
    expect(JSON.stringify(ev.payload)).not.toContain(to);
    expect(JSON.stringify(ev.payload)).not.toContain(r.token!.split(".")[2]);
    // Vence en una hora.
    expect(await loadLiveEmailChange(U, db, Date.now() + 3601_000)).toBeNull();
  });

  it("reemplazado: un pedido nuevo mata el link anterior", async () => {
    const a = await request(fresh());
    const b = await request(fresh());
    const live = await loadLiveEmailChange(U);
    expect(isConfirmable(live, a.nonce)).toBe(false);
    expect(isConfirmable(live, b.nonce)).toBe(true);
    expect(await commitEmailChange({ change: changeOf(a.token), currentEmail: oldEmail })).toEqual({ ok: false, reason: "link_invalid" });
    expect(fake.calls.filter((c) => c.method === "updateUserById")).toHaveLength(0);
  });

  it("cancelado: sin pedido vivo; cancelar de nuevo es idempotente", async () => {
    const a = await request(fresh());
    expect(await cancelEmailChange(U)).toBe(true);
    expect(await loadLiveEmailChange(U)).toBeNull();
    expect(await cancelEmailChange(U)).toBe(false);
    expect(await commitEmailChange({ change: changeOf(a.token), currentEmail: oldEmail })).toEqual({ ok: false, reason: "link_invalid" });
    expect(await kinds()).toEqual(["account.email_change_requested", "account.email_change_cancelled"]);
  });

  it("bloqueado (email tomado): no hay token, el pedido figura (misma respuesta) y no se puede confirmar", async () => {
    const r = await request(fresh(), true);
    expect(r.token).toBeNull();
    const live = await loadLiveEmailChange(U);
    expect(live?.blocked).toBe(true);
    expect(isConfirmable(live, r.nonce)).toBe(false);
  });

  it("usado: confirmar cambia Auth y perfil, deja el evento, corta TODAS las sesiones; el mismo link otra vez no sirve", async () => {
    const to = fresh();
    const r = await request(to);
    const before = fake.openSession(U);
    const out = await commitEmailChange({ change: changeOf(r.token), currentEmail: oldEmail });
    expect(out).toMatchObject({ ok: true, from: oldEmail, to, already: false });
    expect(fake.users.get(U)?.email).toBe(to);
    const row = await db.userProfile.findUniqueOrThrow({ where: { id: U }, select: { email: true, sessionsValidAfter: true } });
    expect(row.email).toBe(to);
    // Corte global: el segundo siguiente a now() → ni el token de antes ni uno del mismo segundo pasan.
    const iat = JSON.parse(Buffer.from(before.access_token.split(".")[1], "base64url").toString()).iat as number;
    expect(row.sessionsValidAfter!.getTime()).toBeGreaterThan(iat * 1000);
    expect(row.sessionsValidAfter!.getTime() % 1000).toBe(0);
    const changed = await db.userSecurityEvent.findFirstOrThrow({ where: { userId: U, kind: "account.email_changed" }, select: { payload: true } });
    expect(changed.payload).toEqual({ n: r.nonce, from: maskOf(oldEmail), to: maskOf(to) });
    expect(await kinds()).toEqual(["account.email_change_requested", "account.email_changed", "account.sessions_revoked"]);
    // Segundo uso: con el email nuevo la huella no coincide; con el viejo, el libro ya no tiene el pedido.
    expect(await commitEmailChange({ change: changeOf(r.token), currentEmail: to })).toEqual({ ok: false, reason: "link_invalid" });
    expect(await commitEmailChange({ change: changeOf(r.token), currentEmail: oldEmail })).toEqual({ ok: false, reason: "link_invalid" });
  });

  it("tomado al confirmar (otra cuenta de Auth lo agarró después del pedido) → failed { taken } y nada cambia", async () => {
    const to = fresh();
    const r = await request(to);
    fake.seedUser({ email: to, password: "Otra-1234" });
    expect(await commitEmailChange({ change: changeOf(r.token), currentEmail: oldEmail })).toEqual({ ok: false, reason: "taken" });
    expect(fake.users.get(U)?.email).toBe(oldEmail);
    const ev = await db.userSecurityEvent.findFirstOrThrow({ where: { userId: U, kind: "account.email_change_failed" }, select: { payload: true } });
    expect(ev.payload).toEqual({ n: r.nonce, reason: "taken" });
  });

  it("P2002 en el perfil (un alta ganó la carrera entre el chequeo y la escritura) → Auth vuelve al email viejo", async () => {
    const to = fresh();
    const r = await request(to);
    // La carrera: justo cuando Auth cambia, otro perfil toma el email (el chequeo de «libre» ya había pasado).
    const real = fake.updateUserById.bind(fake);
    let raced = false;
    fake.updateUserById = async (id, p) => {
      const res = await real(id, p);
      if (p.email === to && !raced) {
        raced = true;
        await profile(to);
      }
      return res;
    };
    expect(await commitEmailChange({ change: changeOf(r.token), currentEmail: oldEmail })).toEqual({ ok: false, reason: "taken" });
    expect(fake.users.get(U)?.email).toBe(oldEmail);
    const row = await db.userProfile.findUniqueOrThrow({ where: { id: U }, select: { email: true, sessionsValidAfter: true } });
    expect(row).toEqual({ email: oldEmail, sessionsValidAfter: null });
    const emails = fake.calls.filter((c) => c.method === "updateUserById").map((c) => (c.args[1] as { email?: string }).email);
    expect(emails).toEqual([to, oldEmail]);
  });

  it("¿libre?: otro perfil (sin distinguir mayúsculas) o una cuenta de Auth → taken; el propio email no cuenta", async () => {
    const other = `otro-${randomUUID().slice(0, 8)}@x.test`;
    await profile(other);
    expect(await isEmailTakenForAccount({ userId: U, email: other.toUpperCase() })).toBe("taken");
    const authOnly = fresh();
    fake.seedUser({ email: authOnly, password: null });
    expect(await isEmailTakenForAccount({ userId: U, email: authOnly })).toBe("taken");
    expect(await isEmailTakenForAccount({ userId: U, email: oldEmail })).toBe("free");
    expect(await isEmailTakenForAccount({ userId: U, email: fresh() })).toBe("free");
    fake.failNext("error", "findUserByEmail");
    expect(await isEmailTakenForAccount({ userId: U, email: fresh() })).toBe("unavailable");
  });
});

function maskOf(addr: string): string {
  const at = addr.lastIndexOf("@");
  return `${addr[0]}***@${addr.slice(at + 1)}`;
}
