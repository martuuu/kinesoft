/**
 * GA SET-3K · núcleo de la seguridad de la cuenta, en unit con el fake de GoTrue (`tests/helpers/gotrue-fake.ts`).
 *
 * - `[GA-SET-3K-1]` C-SET12: `verifyCurrentPassword` no escribe cookies ni cambia el `session_id` (y `kine_2fa` /
 *   `kine_stepup` siguen valiendo); cierra su sesión descartable; clave mal / 429 / cuenta de Google.
 * - `[GA-SET-3K-5..7]` C-SET16: el token del cambio de email (firma, vencimiento, un byte cambiado, `f` de otro email,
 *   > 1.024).
 * - `[GA-SET-3K-10]` C-SET21: el fake cumple S20..S24 y S28 (los mismos casos que corre `scripts/diagnose-auth.ts`
 *   contra Supabase real; si allá algo da FAIL, se corrige el fake, no este test).
 * - `[GA-SET-3K-11]` el puerto: `updateUserById({ email })` normaliza y manda SIEMPRE `email_confirm: true`;
 *   `providers` sale de `app_metadata`.
 * - `[GA-SET-3K-12]` `isIssuedBeforeCutoff` (M42b): NULL no corta, `iat` del mismo segundo pasa, sin `iat` falla cerrado.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// `lib/session.ts` (que llega por `account-security-internal` → `two-factor-step-up`) usa `cache()` al cargar: el react 18
// pelado del runner de unit no lo trae.
vi.mock("react", async (importOriginal) => ({ ...(await importOriginal<typeof import("react")>()), cache: <T,>(fn: T) => fn }));

const cookieWrites = vi.hoisted(() => ({ n: 0 }));
vi.mock("next/headers", () => ({
  cookies: () => ({
    get: () => undefined,
    getAll: () => [],
    set: () => void cookieWrites.n++,
    delete: () => void cookieWrites.n++,
  }),
  headers: () => new Headers(),
}));

const adminCalls = vi.hoisted(() => ({ updateUserById: [] as Array<Record<string, unknown>> }));
vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdminClient: () => ({
    auth: {
      admin: {
        updateUserById: async (_id: string, attrs: Record<string, unknown>) => {
          adminCalls.updateUserById.push(attrs);
          return {
            data: {
              user: {
                id: "u-1",
                email: attrs.email ?? "ana@x.test",
                email_confirmed_at: "2026-11-21T00:00:00Z",
                last_sign_in_at: null,
                created_at: "2026-11-01T00:00:00Z",
                app_metadata: { provider: "google", providers: ["google", "Email", "google"] },
                identities: [],
              },
            },
            error: null,
          };
        },
      },
    },
  }),
}));

import { GotrueFake } from "@/tests/helpers/gotrue-fake";
import { __setPasswordCheckClientForTests, classifyPasswordCheckError, verifyCurrentPassword } from "@/lib/identity/password-check";
import { __setAuthAdminForTests, authAdmin } from "@/lib/identity/auth-admin";
import { makeTwoFactorProofValue, verifySessionProof } from "@/lib/two-factor-cookie";
import {
  canChangeEmailWith,
  commitEmailChange,
  emailFingerprint,
  oauthProvidersOf,
  signEmailChangeToken,
  verifyEmailChangeToken,
} from "@/lib/account-security-internal";
import { EMAIL_CHANGE_TOKEN_MAX_LEN, EMAIL_CHANGE_TTL_S } from "@/lib/account-security-types";
import { isIssuedBeforeCutoff } from "@/lib/session-jwt";

let fake: GotrueFake;
beforeEach(() => {
  fake = new GotrueFake();
  cookieWrites.n = 0;
  adminCalls.updateUserById = [];
  __setPasswordCheckClientForTests(() => fake.passwordCheckClient());
});
afterEach(() => {
  __setPasswordCheckClientForTests(null);
  __setAuthAdminForTests(null);
});

describe("[GA-SET-3K-1] verifyCurrentPassword (C-SET12): la contraseña se prueba sin tocar la sesión", () => {
  it("bien: 'ok', ninguna cookie escrita, misma sesión viva (y sus pruebas de 2FA), las otras intactas y la descartable cerrada", async () => {
    const u = fake.seedUser({ email: "ana@x.test", password: "Clave-1234" });
    const cur = fake.openSession(u.id, "aal1");
    const jar = fake.newJar(cur);
    const other = fake.openSession(u.id);
    const sid = cur.session.id;
    const twoFa = makeTwoFactorProofValue("session", u.id, sid);
    const stepUp = makeTwoFactorProofValue("step_up", u.id, sid);

    expect(await verifyCurrentPassword("  ANA@x.test ", "Clave-1234")).toBe("ok");

    expect(cookieWrites.n).toBe(0);
    expect(jar.writes).toBe(0);
    expect(jar.session?.access_token).toBe(cur.access_token);
    expect(fake.sessionOfToken(cur.access_token)?.id).toBe(sid);
    expect(fake.sessionOfToken(other.access_token)).not.toBeNull();
    expect(verifySessionProof(twoFa, u.id, sid, "session")).toBe(true);
    expect(verifySessionProof(stepUp, u.id, sid, "step_up")).toBe(true);
    // La sesión que abrió la verificación es la única revocada.
    const mine = [...fake.authSessions.values()].filter((s) => s.userId === u.id);
    expect(mine).toHaveLength(3);
    expect(mine.filter((s) => s.revoked).map((s) => s.id)).not.toContain(sid);
    expect(mine.filter((s) => s.revoked)).toHaveLength(1);
    expect(fake.calls.filter((c) => c.method === "signOut").map((c) => c.args[1])).toEqual(["local"]);
  });

  it("mal: 'wrong' sin abrir sesión; 429 → 'rate_limited'; cuenta de Google sin clave ([S25]) → 'wrong'", async () => {
    const u = fake.seedUser({ email: "ana@x.test", password: "Clave-1234" });
    expect(await verifyCurrentPassword("ana@x.test", "otra-1234")).toBe("wrong");
    expect([...fake.authSessions.values()].filter((s) => s.userId === u.id)).toHaveLength(0);
    fake.failNext("rate_limited", "signInWithPassword");
    expect(await verifyCurrentPassword("ana@x.test", "Clave-1234")).toBe("rate_limited");
    fake.seedUser({ email: "g@x.test", password: null, providers: ["google"] });
    expect(await verifyCurrentPassword("g@x.test", "cualquiera-1")).toBe("wrong");
    expect(await verifyCurrentPassword("", "x")).toBe("wrong");
    expect(cookieWrites.n).toBe(0);
  });

  it("clasificación: invalid_credentials / texto viejo → wrong; 429 → rate_limited; lo demás → unavailable", () => {
    expect(classifyPasswordCheckError({ code: "invalid_credentials", status: 400 })).toBe("wrong");
    expect(classifyPasswordCheckError({ status: 400, message: "Invalid login credentials" })).toBe("wrong");
    expect(classifyPasswordCheckError({ status: 429 })).toBe("rate_limited");
    expect(classifyPasswordCheckError({ code: "email_not_confirmed", status: 400 })).toBe("unavailable");
    expect(classifyPasswordCheckError({ status: 500 })).toBe("unavailable");
  });
});

describe("[GA-SET-3K-5..7] token del cambio de email (C-SET16)", () => {
  const base = { userId: "u-1", currentEmail: "Ana@Viejo.test", newEmail: " Nueva@Dominio.test " };

  it("[GA-SET-3K-5] firma y contenido: v1.<payload>.<firma>, `t` normalizado, `f` = huella del actual, vence en una hora", () => {
    const now = Date.UTC(2026, 10, 21, 12, 0, 0);
    const s = signEmailChangeToken({ ...base, nowMs: now });
    expect(s.token.split(".")).toHaveLength(3);
    expect(s.token.startsWith("v1.")).toBe(true);
    const r = verifyEmailChangeToken(s.token, now + 1000);
    expect(r).toEqual({
      ok: true,
      change: {
        userId: "u-1",
        fromFingerprint: emailFingerprint("ana@viejo.test"),
        to: "nueva@dominio.test",
        nonce: s.nonce,
        expiresAt: new Date(now + EMAIL_CHANGE_TTL_S * 1000),
      },
    });
    expect(emailFingerprint(" ANA@viejo.test")).toBe(emailFingerprint("ana@viejo.test"));
    expect(emailFingerprint("ana@viejo.test")).toMatch(/^[0-9a-f]{32}$/);
    // El token no lleva ningún email en claro… salvo el nuevo dentro del payload firmado (no se loguea ni se guarda).
    expect(s.token).not.toContain("viejo");
  });

  it("[GA-SET-3K-6] vencido, un byte cambiado (payload o firma), otra versión o basura → rechazo", () => {
    const now = Date.UTC(2026, 10, 21, 12, 0, 0);
    const { token } = signEmailChangeToken({ ...base, nowMs: now });
    expect(verifyEmailChangeToken(token, now + EMAIL_CHANGE_TTL_S * 1000)).toEqual({ ok: false, reason: "expired" });
    const [v, p, sig] = token.split(".");
    const flip = (x: string, i: number) => x.slice(0, i) + (x[i] === "A" ? "B" : "A") + x.slice(i + 1);
    expect(verifyEmailChangeToken(`${v}.${flip(p, 5)}.${sig}`, now)).toEqual({ ok: false, reason: "signature" });
    expect(verifyEmailChangeToken(`${v}.${p}.${flip(sig, 3)}`, now)).toEqual({ ok: false, reason: "signature" });
    expect(verifyEmailChangeToken(`v2.${p}.${sig}`, now)).toEqual({ ok: false, reason: "malformed" });
    expect(verifyEmailChangeToken(`${v}.${p}`, now)).toEqual({ ok: false, reason: "malformed" });
    expect(verifyEmailChangeToken(undefined, now)).toEqual({ ok: false, reason: "malformed" });
    expect(verifyEmailChangeToken(`${v}.${p}.${sig}=`, now)).toEqual({ ok: false, reason: "malformed" });
  });

  it("[GA-SET-3K-7] > 1.024 caracteres → too_long sin parsear; `f` de otro email → el cambio no se aplica (CAS, sin tocar Auth)", async () => {
    expect(verifyEmailChangeToken("v1." + "a".repeat(EMAIL_CHANGE_TOKEN_MAX_LEN))).toEqual({ ok: false, reason: "too_long" });
    const { token } = signEmailChangeToken(base);
    const r = verifyEmailChangeToken(token);
    if (!r.ok) throw new Error("token inválido");
    __setAuthAdminForTests(fake);
    // La cuenta ya cambió de email desde que se pidió el link: la huella no coincide.
    expect(await commitEmailChange({ change: r.change, currentEmail: "otro@viejo.test" })).toEqual({ ok: false, reason: "link_invalid" });
    expect(fake.calls.filter((c) => c.method === "updateUserById")).toHaveLength(0);
  });
});

describe("[GA-SET-3K-10] el fake de GoTrue cumple S20..S24 y S28 (los mismos casos que corre diagnose-auth)", () => {
  it("[S20] updateUserById con email lo cambia en el acto: entra con el nuevo y no con el viejo", async () => {
    const u = fake.seedUser({ email: "a@x.test", password: "Clave-1234" });
    const r = await fake.updateUserById(u.id, { email: " B@X.test ", emailConfirm: true });
    expect(r.ok && r.data.email).toBe("b@x.test");
    const c = fake.passwordCheckClient();
    expect((await c.signInWithPassword({ email: "b@x.test", password: "Clave-1234" })).error).toBeNull();
    expect((await c.signInWithPassword({ email: "a@x.test", password: "Clave-1234" })).error?.code).toBe("invalid_credentials");
  });

  it("[S21] con el email de otra cuenta → email_exists y no cambia nada", async () => {
    const a = fake.seedUser({ email: "a@x.test", password: "Clave-1234" });
    fake.seedUser({ email: "b@x.test", password: "Clave-1234" });
    const r = await fake.updateUserById(a.id, { email: "B@x.test", emailConfirm: true });
    expect(r.ok ? null : r.code).toBe("email_exists");
    expect(fake.users.get(a.id)?.email).toBe("a@x.test");
  });

  it("[S22] updateUser({ password }) desde la sesión anda sin nonce", async () => {
    const u = fake.seedUser({ email: "a@x.test", password: "Clave-1234" });
    const jar = fake.newJar(fake.openSession(u.id));
    const r = await fake.cookieClient(jar).auth.updateUser({ password: "Nueva-5678" });
    expect(r.error).toBeNull();
    expect(fake.users.get(u.id)?.password).toBe("Nueva-5678");
  });

  it("[S23] signOut others: la actual sigue, la otra no valida en getUser ni renueva", async () => {
    const u = fake.seedUser({ email: "a@x.test", password: "Clave-1234" });
    const cur = fake.openSession(u.id);
    const other = fake.openSession(u.id);
    const jar = fake.newJar(cur);
    const c = fake.cookieClient(jar).auth;
    expect((await c.signOut({ scope: "others" })).error).toBeNull();
    expect(jar.session?.access_token).toBe(cur.access_token);
    expect((await c.getUser()).data.user?.id).toBe(u.id);
    expect((await c.getUser(other.access_token)).data.user).toBeNull();
    expect(fake.refresh(other.refresh_token)).toBeNull();
    expect(fake.refresh(cur.refresh_token)).not.toBeNull();
  });

  it("[S24] cliente sin persistencia: login + signOut local no toca las demás; clave mal = invalid_credentials (no 429)", async () => {
    const u = fake.seedUser({ email: "a@x.test", password: "Clave-1234" });
    const keep = fake.openSession(u.id);
    const c = fake.passwordCheckClient();
    for (let i = 0; i < 5; i++) {
      expect((await c.signInWithPassword({ email: "a@x.test", password: "mal" })).error?.code).toBe("invalid_credentials");
    }
    expect((await c.signInWithPassword({ email: "a@x.test", password: "Clave-1234" })).error).toBeNull();
    await c.signOut({ scope: "local" });
    expect(fake.sessionOfToken(keep.access_token)).not.toBeNull();
  });

  it("[S25] cuenta de Google sin clave: providers sin email; [S26] S20 no le cambia los providers", async () => {
    const g = fake.seedUser({ email: "g@x.test", password: null, providers: ["google"] });
    const lite = await fake.getUser(g.id);
    expect(lite.ok && lite.data.providers).toEqual(["google"]);
    expect(oauthProvidersOf(lite.ok ? lite.data : {})).toEqual(["google"]);
    expect(canChangeEmailWith(["google"])).toBe(false);
    expect(canChangeEmailWith([])).toBe(true);
    expect(canChangeEmailWith(oauthProvidersOf({}))).toBe(false); // sin dato: falla cerrado
    await fake.updateUserById(g.id, { email: "g2@x.test", emailConfirm: true });
    const after = await fake.getUser(g.id);
    expect(after.ok && after.data.providers).toEqual(["google"]);
  });

  it("[S27] el access token dura accessTtlS (exp − iat)", () => {
    const f = new GotrueFake({ accessTtlS: 3600 });
    const u = f.seedUser({ email: "a@x.test", password: "Clave-1234" });
    const p = JSON.parse(Buffer.from(f.openSession(u.id).access_token.split(".")[1], "base64url").toString());
    expect(p.exp - p.iat).toBe(3600);
    expect(typeof p.session_id).toBe("string");
  });

  it("[S28] TOTP verificado + AAL1: updateUser → insufficient_aal; por el admin cambia y cierra TODAS las sesiones", async () => {
    const u = fake.seedUser({ email: "a@x.test", password: "Clave-1234" });
    fake.factors.set(u.id, [{ id: "f1", factorType: "totp", status: "verified" }]);
    const s1 = fake.openSession(u.id, "aal1");
    const s2 = fake.openSession(u.id, "aal2");
    const r = await fake.cookieClient(fake.newJar(s1)).auth.updateUser({ password: "Nueva-5678" });
    expect(r.error?.code).toBe("insufficient_aal");
    expect(fake.users.get(u.id)?.password).toBe("Clave-1234");
    expect((await fake.updateUserById(u.id, { password: "Nueva-5678" })).ok).toBe(true);
    expect(fake.sessionOfToken(s1.access_token)).toBeNull();
    expect(fake.sessionOfToken(s2.access_token)).toBeNull();
  });
});

describe("[GA-SET-3K-11] puerto: email siempre confirmado y normalizado; providers de app_metadata", () => {
  it("updateUserById({ email }) → email normalizado + email_confirm: true; providers en minúsculas y sin repetidos", async () => {
    const r = await authAdmin().updateUserById("u-1", { email: "  Nueva@Dominio.TEST " });
    expect(adminCalls.updateUserById).toEqual([{ email: "nueva@dominio.test", email_confirm: true }]);
    expect(r.ok && r.data.providers).toEqual(["email", "google"]);
  });

  it("email vacío → error sin llamar a GoTrue", async () => {
    const r = await authAdmin().updateUserById("u-1", { email: "   " });
    expect(r.ok).toBe(false);
    expect(adminCalls.updateUserById).toHaveLength(0);
  });
});

describe("[GA-SET-3K-12] isIssuedBeforeCutoff (M42b)", () => {
  const cut = new Date(Date.UTC(2026, 10, 21, 12, 0, 0, 400));
  const sec = Math.floor(cut.getTime() / 1000);
  it("NULL no corta nada; anterior al segundo del corte corta; el mismo segundo y posterior pasan; sin iat falla cerrado", () => {
    expect(isIssuedBeforeCutoff(1, null)).toBe(false);
    expect(isIssuedBeforeCutoff(null, null)).toBe(false);
    expect(isIssuedBeforeCutoff(sec - 1, cut)).toBe(true);
    expect(isIssuedBeforeCutoff(sec, cut)).toBe(false);
    expect(isIssuedBeforeCutoff(sec + 10, cut)).toBe(false);
    expect(isIssuedBeforeCutoff(null, cut)).toBe(true);
    expect(isIssuedBeforeCutoff(undefined, cut)).toBe(true);
    expect(isIssuedBeforeCutoff(sec, new Date(Number.NaN))).toBe(true);
  });
});
