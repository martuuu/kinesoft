/**
 * PP-OTP-PORT (§33 PP-W1, C-PP2) · El puerto de OTP (`lib/identity/otp-port.ts`) contra el fake de GoTrue.
 *
 * Corre el puerto REAL: lo único inyectado es la red (el puerto admin = `GotrueFake`, el cliente que canjea =
 * `fake.authClient()`, con la misma forma `{ data, error }` de supabase-js) y el reloj. El logger se reemplaza por un
 * registro que guarda los argumentos CRUDOS (antes de `lib/redact.ts`): C-PP2 dice que el código y el email no se
 * loguean, no que se loguean y después se tapan. `next` no es entrada del puerto (lo maneja la action de W2).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const logged: Array<{ level: string; args: unknown[] }> = [];
vi.mock("@/lib/logger", () => {
  const rec =
    (level: string) =>
    (...args: unknown[]) => {
      logged.push({ level, args });
    };
  return { logger: { debug: rec("debug"), info: rec("info"), warn: rec("warn"), error: rec("error") } };
});

import { __setAuthAdminOtpForTests } from "@/lib/identity/auth-admin";
import {
  __setOtpPortForTests,
  createOtpPort,
  otpPort,
  PORTAL_OTP_LENGTH,
  PORTAL_OTP_TTL_MS,
  type OtpPort,
} from "@/lib/identity/otp-port";
import { GotrueFake } from "../helpers/gotrue-fake";

const T0 = new Date("2026-11-11T12:00:00Z");
let t: number;
const now = () => new Date(t);
let fake: GotrueFake;
let port: OtpPort;
const consoleOut: string[] = [];
const spies: Array<{ mockRestore(): void }> = [];

beforeEach(() => {
  t = T0.getTime();
  logged.length = 0;
  consoleOut.length = 0;
  fake = new GotrueFake({ now });
  __setAuthAdminOtpForTests(fake);
  port = createOtpPort({ client: () => fake.authClient(), now });
  for (const m of ["log", "info", "warn", "error", "debug"] as const) {
    spies.push(
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => {
        consoleOut.push(a.map(String).join(" "));
      })
    );
  }
});
afterEach(() => {
  __setAuthAdminOtpForTests(null);
  __setOtpPortForTests(null);
  while (spies.length) spies.pop()?.mockRestore();
});

/** Todo lo que salió por el logger o la consola, serializado tal cual (sin redactar). */
function allLogs(): string {
  return JSON.stringify(logged) + "\n" + consoleOut.join("\n");
}

describe("issueEmailOtp", () => {
  it("[PP-OTPP10] emite el código de 6 dígitos de GoTrue (el del fake) con el email normalizado", async () => {
    const r = await port.issueEmailOtp("  Ana@Kine.TEST ");
    expect(r).toMatchObject({ issued: true, newUser: true });
    if (!r.issued) return;
    expect(r.code).toMatch(/^[0-9]{6}$/);
    expect(r.code).toHaveLength(PORTAL_OTP_LENGTH);
    expect(r.code).toBe(fake.lastOtp("ana@kine.test"));
    expect(fake.calls).toEqual([{ method: "generateEmailOtp", args: ["ana@kine.test"] }]);
  });

  it("[PP-OTPP10b] email sin forma de email → no toca GoTrue", async () => {
    expect(await port.issueEmailOtp("no-es-un-email")).toEqual({ issued: false, reason: "invalid_email" });
    expect(await port.issueEmailOtp("")).toEqual({ issued: false, reason: "invalid_email" });
    expect(fake.calls).toHaveLength(0);
  });

  it("[PP-OTPP14] fallas de GoTrue al emitir → reason cerrada, nunca tira", async () => {
    fake.failNext("rate_limited", "generateEmailOtp");
    expect(await port.issueEmailOtp("ana@kine.test")).toEqual({ issued: false, reason: "rate_limited" });
    fake.failNext("config", "generateEmailOtp");
    expect(await port.issueEmailOtp("ana@kine.test")).toEqual({ issued: false, reason: "config" });
    fake.failNext("error", "generateEmailOtp");
    expect(await port.issueEmailOtp("ana@kine.test")).toEqual({ issued: false, reason: "error" });
    fake.failNext("email_exists", "generateEmailOtp");
    expect(await port.issueEmailOtp("ana@kine.test")).toEqual({ issued: false, reason: "error" });
  });
});

describe("verifyEmailOtp", () => {
  async function issue(email = "ana@kine.test") {
    const r = await port.issueEmailOtp(email);
    if (!r.issued) throw new Error("emisión");
    return r;
  }

  it("[PP-OTPP11] ok → el usuario con el email confirmado; el mismo código otra vez → invalid (S15)", async () => {
    const r = await issue();
    t += 60_000;
    const v = await port.verifyEmailOtp("ANA@kine.test ", r.code, { issuedAt: T0 });
    expect(v).toEqual({
      ok: true,
      user: {
        id: r.userId,
        email: "ana@kine.test",
        emailConfirmedAt: new Date(T0.getTime() + 60_000).toISOString(),
        fullName: null,
        avatarUrl: null,
      },
    });
    expect(await port.verifyEmailOtp("ana@kine.test", r.code)).toEqual({ ok: false, reason: "invalid" });
  });

  it("[PP-OTPP12] código reemplazado (S16) o incorrecto → invalid", async () => {
    await fake.createUser({ email: "ana@kine.test", emailConfirm: true });
    const a = await issue();
    const b = await issue();
    if (a.code === b.code) return; // 1 en un millón: el fake sortea igual que GoTrue
    expect(await port.verifyEmailOtp("ana@kine.test", a.code)).toEqual({ ok: false, reason: "invalid" });
    const wrong = b.code === "000000" ? "000001" : "000000";
    expect(await port.verifyEmailOtp("ana@kine.test", wrong)).toEqual({ ok: false, reason: "invalid" });
    expect((await port.verifyEmailOtp("ana@kine.test", b.code)).ok).toBe(true);
  });

  it("[PP-OTPP12b] forma inválida → invalid SIN llamar a GoTrue (no gasta su rate limit por IP)", async () => {
    await issue();
    // PP-ZF1 (ZA-1): 7 y 8 dígitos ahora son válidos («Email OTP Length» de 6 a 8); 9 no.
    for (const bad of ["12345", "123456789", "12a456", "", "١٢٣٤٥٦"]) {
      expect(await port.verifyEmailOtp("ana@kine.test", bad)).toEqual({ ok: false, reason: "invalid" });
    }
    expect(await port.verifyEmailOtp("", "123456")).toEqual({ ok: false, reason: "invalid" });
    expect(fake.calls.filter((c) => c.method === "verifyOtp")).toHaveLength(0);
  });

  it("[PP-OTPP12c] el código pegado con espacios o guion se acepta (se limpia antes de verificar)", async () => {
    const r = await issue();
    const pasted = ` ${r.code.slice(0, 3)} ${r.code.slice(3)} `;
    expect((await port.verifyEmailOtp("ana@kine.test", pasted)).ok).toBe(true);
    const r2 = await issue();
    expect((await port.verifyEmailOtp("ana@kine.test", `${r2.code.slice(0, 3)}-${r2.code.slice(3)}`)).ok).toBe(true);
  });

  it("[PP-OTPP13] TTL de la APP (10 min, no la hora de GoTrue): vencido → expired sin tocar GoTrue", async () => {
    const r = await issue();
    t = T0.getTime() + PORTAL_OTP_TTL_MS;
    expect(await port.verifyEmailOtp("ana@kine.test", r.code, { issuedAt: T0 })).toEqual({ ok: false, reason: "expired" });
    expect(fake.calls.filter((c) => c.method === "verifyOtp")).toHaveLength(0);
    // Un segundo antes del borde todavía vale (y GoTrue lo acepta: su ventana es de 1 h).
    t = T0.getTime() + PORTAL_OTP_TTL_MS - 1_000;
    expect((await port.verifyEmailOtp("ana@kine.test", r.code, { issuedAt: T0 })).ok).toBe(true);
  });

  it("[PP-OTPP13b] vencido en GoTrue (más de 1 h, sin issuedAt) → invalid: GoTrue no distingue vencido de incorrecto", async () => {
    const r = await issue();
    t += 3_600_000 + 1_000;
    expect(await port.verifyEmailOtp("ana@kine.test", r.code)).toEqual({ ok: false, reason: "invalid" });
  });

  it("[PP-OTPP14b] rate limit, 5xx, cliente ausente o que tira → reason cerrada, nunca tira", async () => {
    const r = await issue();
    fake.failNext("rate_limited", "verifyOtp");
    expect(await port.verifyEmailOtp("ana@kine.test", r.code)).toEqual({ ok: false, reason: "rate_limited" });
    fake.failNext("error", "verifyOtp");
    expect(await port.verifyEmailOtp("ana@kine.test", r.code)).toEqual({ ok: false, reason: "error" });

    const noClient = createOtpPort({ client: () => null, now });
    expect(await noClient.verifyEmailOtp("ana@kine.test", r.code)).toEqual({ ok: false, reason: "error" });
    const throwing = createOtpPort({
      client: () => ({
        auth: {
          verifyOtp: async () => {
            throw new Error("fetch failed");
          },
        },
      }),
      now,
    });
    expect(await throwing.verifyEmailOtp("ana@kine.test", r.code)).toEqual({ ok: false, reason: "error" });
    const factoryThrows = createOtpPort({
      client: () => {
        throw new Error("cookies() fuera de un request");
      },
      now,
    });
    expect(await factoryThrows.verifyEmailOtp("ana@kine.test", r.code)).toEqual({ ok: false, reason: "error" });
    // 200 sin sesión: no se toma como ingreso.
    const noSession = createOtpPort({
      client: () => ({
        auth: { verifyOtp: async () => ({ data: { user: { id: "u" }, session: null }, error: null }) },
      }),
      now,
    });
    expect(await noSession.verifyEmailOtp("ana@kine.test", r.code)).toEqual({ ok: false, reason: "error" });
    // El código sigue vivo: ninguna de esas fallas lo gastó.
    expect((await port.verifyEmailOtp("ana@kine.test", r.code)).ok).toBe(true);
  });

  it("[PP-OTPP14c] cuenta baneada en GoTrue → invalid (mismo error visible)", async () => {
    const c = await fake.createUser({ email: "ana@kine.test", emailConfirm: true });
    if (!c.ok) throw new Error("alta");
    await fake.updateUserById(c.data.id, { banDuration: "24h" });
    const r = await issue();
    expect(await port.verifyEmailOtp("ana@kine.test", r.code)).toEqual({ ok: false, reason: "invalid" });
  });
});

describe("C-PP2 · logs", () => {
  it("[PP-OTPP15] ni el código ni el email (en ninguna forma) salen por el logger ni la consola", async () => {
    const email = "Paciente.Secreta@Kine.test";
    const ok = await port.issueEmailOtp(email);
    if (!ok.issued) throw new Error("emisión");
    await port.verifyEmailOtp(email, "000000");
    await port.verifyEmailOtp(email, ok.code, { issuedAt: new Date(t - PORTAL_OTP_TTL_MS - 1) });
    await port.verifyEmailOtp(email, ok.code);
    await port.verifyEmailOtp(email, ok.code); // ya usado
    fake.failNext("rate_limited", "generateEmailOtp");
    await port.issueEmailOtp(email);
    fake.failNext("error", "verifyOtp");
    await port.verifyEmailOtp(email, ok.code);

    expect(logged.length).toBeGreaterThan(0); // algo se loguea (si no, el test no prueba nada)
    const out = allLogs();
    expect(out).not.toContain(ok.code);
    expect(out.toLowerCase()).not.toContain("paciente.secreta");
    expect(out.toLowerCase()).not.toContain("kine.test");
  });
});

describe("inyección", () => {
  it("[PP-OTPP16] otpPort() devuelve el inyectado y vuelve al real con null", async () => {
    const stub: OtpPort = {
      issueEmailOtp: async () => ({ issued: false, reason: "config" }),
      verifyEmailOtp: async () => ({ ok: false, reason: "invalid" }),
    };
    __setOtpPortForTests(stub);
    expect(otpPort()).toBe(stub);
    __setOtpPortForTests(null);
    expect(otpPort()).not.toBe(stub);
    // El real usa el puerto admin vigente (el fake inyectado arriba).
    const r = await otpPort().issueEmailOtp("ana@kine.test");
    expect(r.issued).toBe(true);
  });
});
