/**
 * PP-OTP-PORT (§33 PP-W1, C-PP2) · El fake de GoTrue (`tests/helpers/gotrue-fake.ts`) con el OTP por email.
 *
 * Cada caso es un SUPUESTO [S13..S17] que `scripts/diagnose-auth.ts` verifica contra Supabase real (plan §6). Si el
 * script da FAIL, se corrige el fake (y el puerto si hace falta), no este test. Los flujos de W2 (`requestPortalCode` /
 * `verifyPortalCode`) corren contra este fake: si el fake promete algo que GoTrue no hace, esos tests dan verde y prod no.
 */
import { describe, expect, it } from "vitest";
import { GotrueFake } from "../helpers/gotrue-fake";

const T0 = new Date("2026-11-11T12:00:00Z");

function clock(start = T0) {
  let t = start.getTime();
  return { now: () => new Date(t), advance: (ms: number) => (t += ms) };
}

async function seedConfirmed(fake: GotrueFake, email: string) {
  const c = await fake.createUser({ email, emailConfirm: true });
  if (!c.ok) throw new Error("alta");
  return c.data.id;
}

describe("GotrueFake · OTP por email (supuestos S13-S17)", () => {
  it("[PP-OTPP1] S13: generateEmailOtp trae un código de 6 dígitos; con email nuevo crea la cuenta sin confirmar", async () => {
    const fake = new GotrueFake();
    const r = await fake.generateEmailOtp("  Nueva@Kine.test ");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.otp).toMatch(/^[0-9]{6}$/);
    expect(r.data.newUser).toBe(true);
    const u = await fake.findUserByEmail("nueva@kine.test");
    expect(u).toMatchObject({ ok: true, data: { id: r.data.userId, emailConfirmedAt: null } });
    // Es el mismo token que el de un magic link (GoTrue emite los dos juntos): queda en `links` como magiclink→signup.
    expect(fake.links.at(-1)).toMatchObject({ type: "magiclink", verificationType: "signup", emailOtp: r.data.otp });
    expect(fake.lastOtp("NUEVA@kine.test")).toBe(r.data.otp);
  });

  it("[PP-OTPP1b] S13: sobre una cuenta existente, newUser=false y el mismo userId", async () => {
    const fake = new GotrueFake();
    const id = await seedConfirmed(fake, "ana@kine.test");
    const r = await fake.generateEmailOtp("ana@kine.test");
    expect(r).toMatchObject({ ok: true, data: { userId: id, newUser: false } });
  });

  it("[PP-OTPP2] S14: verifyOtp type email acepta el código de un usuario nuevo, confirma el email y abre sesión", async () => {
    const c = clock();
    const fake = new GotrueFake({ now: c.now });
    const r = await fake.generateEmailOtp("nueva@kine.test");
    if (!r.ok) throw new Error("emisión");
    c.advance(30_000);
    const v = await fake.authClient().auth.verifyOtp({ email: "nueva@kine.test", token: r.data.otp, type: "email" });
    expect(v.error).toBeNull();
    expect(v.data?.user?.id).toBe(r.data.userId);
    expect(v.data?.user?.email_confirmed_at).toBe(new Date(T0.getTime() + 30_000).toISOString());
    expect(v.data?.session?.access_token).toBeTruthy();
    expect(fake.users.get(r.data.userId)?.emailConfirmedAt).not.toBeNull();
  });

  it("[PP-OTPP3] S15: el código es de un solo uso", async () => {
    const fake = new GotrueFake();
    const r = await fake.generateEmailOtp("ana@kine.test");
    if (!r.ok) throw new Error("emisión");
    const client = fake.authClient();
    expect((await client.auth.verifyOtp({ email: "ana@kine.test", token: r.data.otp, type: "email" })).error).toBeNull();
    const again = await client.auth.verifyOtp({ email: "ana@kine.test", token: r.data.otp, type: "email" });
    expect(again.error).toMatchObject({ status: 403, code: "otp_expired" });
    expect(again.data).toEqual({ user: null, session: null });
  });

  it("[PP-OTPP4] S16: sobre una cuenta confirmada, un generateLink nuevo invalida el código anterior", async () => {
    let n = 0;
    const codes = ["111111", "222222", "333333"];
    const fake = new GotrueFake({ otpCode: () => codes[n++] });
    await seedConfirmed(fake, "ana@kine.test");
    const a = await fake.generateEmailOtp("ana@kine.test");
    const b = await fake.generateEmailOtp("ana@kine.test");
    if (!a.ok || !b.ok) throw new Error("emisión");
    const auth = fake.authClient().auth;
    expect((await auth.verifyOtp({ email: "ana@kine.test", token: a.data.otp, type: "email" })).error).toMatchObject({
      code: "otp_expired",
    });
    expect((await auth.verifyOtp({ email: "ana@kine.test", token: b.data.otp, type: "email" })).error).toBeNull();
  });

  it("[PP-OTPP4b] S16: el link mágico y el código conviven: el más nuevo de los dos invalida al otro", async () => {
    const fake = new GotrueFake();
    await seedConfirmed(fake, "ana@kine.test");
    const otp = await fake.generateEmailOtp("ana@kine.test");
    const link = await fake.generateLink({ type: "magiclink", email: "ana@kine.test" });
    if (!otp.ok || !link.ok) throw new Error("emisión");
    const auth = fake.authClient().auth;
    // El magic link nuevo pisó el código (mismo token de recovery en GoTrue).
    expect((await auth.verifyOtp({ email: "ana@kine.test", token: otp.data.otp, type: "email" })).error).toMatchObject({
      code: "otp_expired",
    });
    // …y el link sigue sirviendo por `token_hash` (lo que hace `/auth/confirm`).
    const byHash = await auth.verifyOtp({ token_hash: link.data.hashedToken, type: "magiclink" });
    expect(byHash.error).toBeNull();
    expect(byHash.data?.session?.access_token).toBeTruthy();
  });

  it("[PP-OTPP5] S16n: cuenta nueva sin confirmar → el 2.º código va a otro token de GoTrue y el 1.º sigue vivo", async () => {
    // Supuesto conservador (lo verifica diagnose-auth): el 1.º sale como signup (confirmation_token) y el 2.º como
    // magiclink (recovery_token). La app NO puede usar a GoTrue para «matar» el código viejo: lo hace con
    // `PortalOtpChallenge.supersededAt` (cuenta los intentos contra el último vivo y lo vence a los 10 min).
    let n = 0;
    const codes = ["111111", "222222"];
    const fake = new GotrueFake({ otpCode: () => codes[n++] });
    const a = await fake.generateEmailOtp("nueva@kine.test");
    const b = await fake.generateEmailOtp("nueva@kine.test");
    if (!a.ok || !b.ok) throw new Error("emisión");
    expect(a.data.newUser).toBe(true);
    expect(b.data.newUser).toBe(false);
    const v = await fake.authClient().auth.verifyOtp({ email: "nueva@kine.test", token: a.data.otp, type: "email" });
    expect(v.error).toBeNull();
  });

  it("[PP-OTPP6] S17: dentro de los 60 s, el generateLink admin RE-EMITE (sin rate limit) y el anterior muere", async () => {
    const c = clock();
    const fake = new GotrueFake({ now: c.now });
    await seedConfirmed(fake, "ana@kine.test");
    const a = await fake.generateEmailOtp("ana@kine.test");
    c.advance(5_000);
    const b = await fake.generateEmailOtp("ana@kine.test");
    expect(a.ok && b.ok).toBe(true);
    expect(fake.links).toHaveLength(2);
  });

  it("[PP-OTPP6b] S17 (alternativa modelable): con `resendThrottleMs` el 2.º dentro de la ventana → rate_limited", async () => {
    const c = clock();
    const fake = new GotrueFake({ now: c.now, resendThrottleMs: 60_000 });
    await seedConfirmed(fake, "ana@kine.test");
    expect((await fake.generateEmailOtp("ana@kine.test")).ok).toBe(true);
    c.advance(59_000);
    expect(await fake.generateEmailOtp("ana@kine.test")).toMatchObject({ ok: false, code: "rate_limited" });
    c.advance(2_000);
    expect((await fake.generateEmailOtp("ana@kine.test")).ok).toBe(true);
  });

  it("[PP-OTPP7] vencimiento de GoTrue (1 h compartida), código incorrecto y email desconocido → otp_expired", async () => {
    const c = clock();
    const fake = new GotrueFake({ now: c.now });
    const r = await fake.generateEmailOtp("ana@kine.test");
    if (!r.ok) throw new Error("emisión");
    const auth = fake.authClient().auth;
    const wrong = r.data.otp === "000000" ? "000001" : "000000";
    expect((await auth.verifyOtp({ email: "ana@kine.test", token: wrong, type: "email" })).error).toMatchObject({
      status: 403,
      code: "otp_expired",
    });
    expect((await auth.verifyOtp({ email: "nadie@kine.test", token: r.data.otp, type: "email" })).error).toMatchObject({
      code: "otp_expired",
    });
    c.advance(3_600_000 + 1_000);
    expect((await auth.verifyOtp({ email: "ana@kine.test", token: r.data.otp, type: "email" })).error).toMatchObject({
      code: "otp_expired",
    });
  });

  it("[PP-OTPP7b] cuenta baneada (deshabilitada en GoTrue) → no abre sesión", async () => {
    const c = clock();
    const fake = new GotrueFake({ now: c.now });
    const id = await seedConfirmed(fake, "ana@kine.test");
    await fake.updateUserById(id, { banDuration: "24h" });
    const r = await fake.generateEmailOtp("ana@kine.test");
    if (!r.ok) throw new Error("emisión");
    const v = await fake.authClient().auth.verifyOtp({ email: "ana@kine.test", token: r.data.otp, type: "email" });
    expect(v.error).toMatchObject({ code: "user_banned" });
  });

  it("[PP-OTPP8] failNext por método y registro de calls (generateEmailOtp / verifyOtp)", async () => {
    const fake = new GotrueFake();
    fake.failNext("rate_limited", "generateEmailOtp");
    expect(await fake.generateEmailOtp("ana@kine.test")).toMatchObject({ ok: false, code: "rate_limited" });
    const r = await fake.generateEmailOtp("ana@kine.test");
    if (!r.ok) throw new Error("emisión");
    fake.failNext("rate_limited", "verifyOtp");
    const v = await fake.authClient().auth.verifyOtp({ email: "ana@kine.test", token: r.data.otp, type: "email" });
    expect(v.error).toMatchObject({ status: 429, code: "over_request_rate_limit" });
    fake.failNext("error", "verifyOtp");
    expect(
      (await fake.authClient().auth.verifyOtp({ email: "ana@kine.test", token: r.data.otp, type: "email" })).error
    ).toMatchObject({ status: 500 });
    // El código sigue vivo: las fallas inyectadas no lo gastan.
    expect(
      (await fake.authClient().auth.verifyOtp({ email: "ana@kine.test", token: r.data.otp, type: "email" })).error
    ).toBeNull();
    expect(fake.calls.map((x) => x.method)).toEqual([
      "generateEmailOtp",
      "generateEmailOtp",
      "verifyOtp",
      "verifyOtp",
      "verifyOtp",
    ]);
  });
});

/**
 * PP-W1-FIX (revisor de W1, M1; `pp-hallazgos.md` fila 51) · supuesto S18. No es un bug del fake: es el riesgo que el
 * fake tiene que reproducir para que los tests de OTP (W2) lo cubran. GoTrue acepta con `type: "email"` el `email_otp`
 * de un `generateLink` de RECOVERY (o de invitación) del staff, porque busca en confirmation_token y recovery_token.
 * Por eso el verify del portal exige `AND "issued" = true` en el challenge y re-chequea C-PP1 (Membership, superadmin,
 * `disabledAt`) después de un verify ok. `scripts/diagnose-auth.ts` [S18] lo confirma contra Supabase real.
 */
describe("GotrueFake · S18 (PP-W1-FIX, M1)", () => {
  it("[PP-W1F13] el email_otp de un generateLink recovery (staff) se canjea con type email", async () => {
    const fake = new GotrueFake();
    await seedConfirmed(fake, "secre@kine.test");
    const rec = await fake.generateLink({ type: "recovery", email: "secre@kine.test" });
    expect(rec.ok).toBe(true);
    // Como el puerto real, `generateLink` no expone el código; el fake lo guarda (lo que «llega al mail» del staff).
    const code = fake.lastOtp("secre@kine.test");
    expect(code).toMatch(/^[0-9]{6}$/);
    const v = await fake.authClient().auth.verifyOtp({ email: "secre@kine.test", token: code!, type: "email" });
    expect(v.error).toBeNull();
    expect(v.data?.session?.access_token).toBeTruthy();
  });
});
