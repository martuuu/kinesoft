/**
 * PP-OTP-PORT (§33 PP-W1, C-PP2) · `AuthAdminOtpPort.generateEmailOtp`, la implementación REAL sobre supabase-js.
 *
 * Hasta PP el wrapper descartaba `properties.email_otp` de `admin.generateLink` (`lib/identity/auth-admin.ts`). Ahora
 * lo expone SOLO este método (el `generateLink` de los links sigue devolviendo únicamente el `hashed_token`). Lo único
 * reemplazado es el cliente admin (la red), con la forma `{ data, error }` de supabase-js; el logger se reemplaza por un
 * registro de argumentos crudos para afirmar que el código no sale nunca (ni en el camino de error).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

let currentClient: SupabaseClient | null = null;
vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdminClient: () => currentClient,
}));
const logged: Array<{ level: string; args: unknown[] }> = [];
vi.mock("@/lib/logger", () => {
  const rec =
    (level: string) =>
    (...args: unknown[]) => {
      logged.push({ level, args });
    };
  return { logger: { debug: rec("debug"), info: rec("info"), warn: rec("warn"), error: rec("error") } };
});

import { __setAuthAdminOtpForTests, authAdmin, authAdminOtp } from "@/lib/identity/auth-admin";

type Resp = { data: unknown; error: unknown } | { throws: unknown };

function apiError(message: string, status: number, code?: string) {
  return Object.assign(new Error(message), { name: "AuthApiError", status, code, __isAuthError: true });
}

function makeClient(resp: Resp) {
  const calls: unknown[][] = [];
  const generateLink = async (...args: unknown[]) => {
    calls.push(args);
    if ("throws" in resp) throw resp.throws;
    return resp;
  };
  return { client: { auth: { admin: { generateLink } } } as unknown as SupabaseClient, calls };
}

function linkData(props: Record<string, unknown>, userId = "u-1") {
  return {
    data: {
      properties: { hashed_token: "h".repeat(56), action_link: "https://x/verify", ...props },
      user: { id: userId, email: "ana@kine.test" },
    },
    error: null,
  };
}

beforeEach(() => {
  currentClient = null;
  logged.length = 0;
  __setAuthAdminOtpForTests(null);
});
afterEach(() => {
  __setAuthAdminOtpForTests(null);
});

describe("generateEmailOtp (real)", () => {
  it("[PP-OTPP20] pide un magiclink con el email normalizado, sin password ni redirect, y devuelve el email_otp", async () => {
    const { client, calls } = makeClient(linkData({ email_otp: "042137", verification_type: "magiclink" }));
    currentClient = client;
    const r = await authAdminOtp().generateEmailOtp("  Ana@Kine.TEST ");
    expect(r).toEqual({ ok: true, data: { otp: "042137", userId: "u-1", newUser: false } });
    expect(calls).toEqual([[{ type: "magiclink", email: "ana@kine.test" }]]);
  });

  it("[PP-OTPP20b] verification_type signup (S4: GoTrue creó la cuenta) → newUser", async () => {
    currentClient = makeClient(linkData({ email_otp: "123456", verification_type: "signup" }, "u-new")).client;
    expect(await authAdminOtp().generateEmailOtp("nuevo@kine.test")).toEqual({
      ok: true,
      data: { otp: "123456", userId: "u-new", newUser: true },
    });
  });

  it("[PP-OTPP21] email_otp ausente o fuera de 6 a 8 dígitos (Email OTP Length 9 o 10) → config, sin loguear el valor", async () => {
    for (const bad of [undefined, "", "12345", "123456789", "12a456", 123456]) {
      currentClient = makeClient(linkData({ email_otp: bad, verification_type: "magiclink" })).client;
      expect(await authAdminOtp().generateEmailOtp("ana@kine.test")).toMatchObject({ ok: false, code: "config" });
    }
    const out = JSON.stringify(logged);
    expect(out).not.toContain("123456789");
    expect(out).not.toContain("12a456");
    expect(out).not.toContain("ana@kine.test");
    // El aviso dice QUÉ configurar (el largo), no el código.
    expect(logged.some((l) => l.args[0] === "identity.auth_admin.otp_shape")).toBe(true);
  });

  it("[PP-OTPP21b] respuesta sin usuario → error", async () => {
    currentClient = makeClient({
      data: { properties: { email_otp: "123456", hashed_token: "h" }, user: null },
      error: null,
    }).client;
    expect(await authAdminOtp().generateEmailOtp("ana@kine.test")).toMatchObject({ ok: false, code: "error" });
  });

  it("[PP-OTPP22] { error } de supabase-js → código cerrado; tirado → error; sin cliente → config; nunca tira", async () => {
    currentClient = makeClient({ data: null, error: apiError("Email rate limit exceeded", 429, "over_email_send_rate_limit") })
      .client;
    expect(await authAdminOtp().generateEmailOtp("ana@kine.test")).toMatchObject({ ok: false, code: "rate_limited" });
    currentClient = makeClient({ data: null, error: apiError("Database error for ana@kine.test", 500) }).client;
    expect(await authAdminOtp().generateEmailOtp("ana@kine.test")).toMatchObject({ ok: false, code: "error" });
    currentClient = makeClient({ throws: new TypeError("fetch failed") }).client;
    expect(await authAdminOtp().generateEmailOtp("ana@kine.test")).toMatchObject({ ok: false, code: "error" });
    currentClient = null;
    expect(await authAdminOtp().generateEmailOtp("ana@kine.test")).toMatchObject({ ok: false, code: "config" });
    // El texto de GoTrue puede traer el email: en el camino del OTP no se loguea el mensaje, solo códigos y status.
    expect(JSON.stringify(logged)).not.toContain("ana@kine.test");
  });

  it("[PP-OTPP23] generateLink (links) sigue sin exponer el email_otp: solo hashedToken, verificationType y userId", async () => {
    currentClient = makeClient(linkData({ email_otp: "654321", verification_type: "magiclink" })).client;
    const r = await authAdmin().generateLink({ type: "magiclink", email: "ana@kine.test" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(Object.keys(r.data).sort()).toEqual(["hashedToken", "userId", "verificationType"]);
    expect(JSON.stringify(r)).not.toContain("654321");
  });
});
