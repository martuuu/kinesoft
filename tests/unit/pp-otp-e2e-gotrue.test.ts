/**
 * PP-OTP-PORT (§33 PP-W1) · El GoTrue falso del E2E (`tests/e2e/support/gotrue-otp-fake.mjs`, montado por
 * `start-server.mjs`) contra supabase-js de verdad.
 *
 * Por qué por HTTP y no llamando al módulo: lo que tiene que coincidir con GoTrue es el CABLE (rutas, cuerpo, forma de
 * la respuesta que transforma auth-js, `code` del error). Se levanta el handler en un puerto efímero de 127.0.0.1 y se
 * le habla con el cliente de Auth real de supabase-js (`AuthClient` = el `.auth` de `createClient`; sin el cliente
 * entero porque realtime pide WebSocket nativo y Node 20 no lo trae), a través de los puertos REALES de la app
 * (`authAdminOtp()` / `authAdmin()` con el cliente admin apuntando acá, y `createOtpPort` con un cliente anónimo).
 * Mismo camino que en `next start` del E2E.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { AuthClient, type SupabaseClient } from "@supabase/supabase-js";

let adminClient: SupabaseClient | null = null;
vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdminClient: () => adminClient,
}));
vi.mock("@/lib/logger", () => {
  const noop = () => {};
  return { logger: { debug: noop, info: noop, warn: noop, error: noop } };
});

import { authAdmin, authAdminOtp } from "@/lib/identity/auth-admin";
import { createOtpPort } from "@/lib/identity/otp-port";
import { createGotrueLinkFake } from "../e2e/support/gotrue-otp-fake.mjs";

type FileUser = { id: string; email: string; password: string; fullName?: string };
const FILE_USERS: FileUser[] = [{ id: "11111111-1111-4111-8111-111111111111", email: "ana@e2e.test", password: "x" }];

let server: Server;
let base: string;
let fake: ReturnType<typeof createGotrueLinkFake>;

function toAuthUser(u: { id: string; email: string; fullName?: string | null; emailConfirmedAt?: string | null }) {
  return {
    id: u.id,
    aud: "authenticated",
    role: "authenticated",
    email: u.email,
    email_confirmed_at: u.emailConfirmedAt === undefined ? "2026-01-01T00:00:00Z" : u.emailConfirmedAt,
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: { full_name: u.fullName ?? "E2E" },
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}
function sessionFor(u: Parameters<typeof toAuthUser>[0]) {
  return { access_token: `a.${u.id}`, refresh_token: `r.${u.id}`, token_type: "bearer", expires_in: 3600, user: toAuthUser(u) };
}

function authClient(key: string) {
  return new AuthClient({
    url: `${base}/auth/v1`,
    headers: { apikey: key, Authorization: `Bearer ${key}` },
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
  });
}
const anon = () => ({ auth: authClient("e2e-anon-key") });

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", base);
    if (await fake.handle(req, res, url)) return;
    res.writeHead(404, { "content-type": "application/json" });
    res.end("{}");
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => ok()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((ok) => server.close(() => ok()));
});
beforeEach(() => {
  fake = createGotrueLinkFake({ fileUsers: () => FILE_USERS, toAuthUser, sessionFor });
  adminClient = { auth: authClient("e2e-service-key") } as unknown as SupabaseClient;
});
afterEach(() => {
  adminClient = null;
});

describe("GoTrue falso del E2E · OTP por email por el cable", () => {
  it("[PP-OTPP30] S13/S14/S15: email nuevo → código de 6 dígitos (capturable en /__e2e/otp), canje con sesión, un solo uso", async () => {
    const r = await authAdminOtp().generateEmailOtp("Nueva@E2E.test");
    expect(r).toMatchObject({ ok: true, data: { newUser: true } });
    if (!r.ok) return;
    expect(r.data.otp).toMatch(/^[0-9]{6}$/);

    const peek = await fetch(`${base}/__e2e/otp?email=${encodeURIComponent("nueva@e2e.test")}`);
    expect(peek.status).toBe(200);
    expect(await peek.json()).toEqual({ code: r.data.otp });

    const port = createOtpPort({ client: anon });
    const v = await port.verifyEmailOtp("nueva@e2e.test", r.data.otp);
    expect(v).toMatchObject({ ok: true, user: { id: r.data.userId, email: "nueva@e2e.test" } });
    if (v.ok) expect(v.user.emailConfirmedAt).not.toBeNull();
    // La cuenta creada por el código existe para el resto del GoTrue falso (GET /user, refresh).
    expect(fake.allUsers().some((u: { id: string }) => u.id === r.data.userId)).toBe(true);

    expect(await port.verifyEmailOtp("nueva@e2e.test", r.data.otp)).toEqual({ ok: false, reason: "invalid" });
  });

  it("[PP-OTPP31] S16/S17: usuario del archivo → re-emitir dentro de 60 s anda y el código viejo muere", async () => {
    const a = await authAdminOtp().generateEmailOtp("ana@e2e.test");
    const b = await authAdminOtp().generateEmailOtp("ana@e2e.test");
    expect(a).toMatchObject({ ok: true, data: { userId: FILE_USERS[0].id, newUser: false } });
    expect(b.ok).toBe(true);
    if (!a.ok || !b.ok || a.data.otp === b.data.otp) return;
    const port = createOtpPort({ client: anon });
    expect(await port.verifyEmailOtp("ana@e2e.test", a.data.otp)).toEqual({ ok: false, reason: "invalid" });
    expect((await port.verifyEmailOtp("ana@e2e.test", b.data.otp)).ok).toBe(true);
  });

  it("[PP-OTPP32] el link mágico de siempre: generateLink magiclink + verifyOtp por token_hash (lo que hace /auth/confirm)", async () => {
    const link = await authAdmin().generateLink({ type: "magiclink", email: "ana@e2e.test" });
    expect(link).toMatchObject({ ok: true, data: { verificationType: "magiclink", userId: FILE_USERS[0].id } });
    if (!link.ok) return;
    expect(link.data.hashedToken).toMatch(/^[0-9a-f]{56}$/);
    const { data, error } = await anon().auth.verifyOtp({ type: "magiclink", token_hash: link.data.hashedToken });
    expect(error).toBeNull();
    expect(data.session?.access_token).toBe(`a.${FILE_USERS[0].id}`);
    const again = await anon().auth.verifyOtp({ type: "magiclink", token_hash: link.data.hashedToken });
    expect(again.error).toMatchObject({ status: 403, code: "otp_expired" });
  });

  it("[PP-OTPP33] supuestos S3/S6/S7 en el cable: recovery sin cuenta → not_found; signup/invite sobre confirmada → email_exists", async () => {
    expect(await authAdmin().generateLink({ type: "recovery", email: "nadie@e2e.test" })).toMatchObject({
      ok: false,
      code: "not_found",
    });
    expect(await authAdmin().generateLink({ type: "signup", email: "ana@e2e.test" })).toMatchObject({
      ok: false,
      code: "email_exists",
    });
    expect(await authAdmin().generateLink({ type: "invite", email: "ana@e2e.test" })).toMatchObject({
      ok: false,
      code: "email_exists",
    });
    expect(await authAdmin().generateLink({ type: "signup", email: "otra@e2e.test" })).toMatchObject({
      ok: false,
      code: "error",
    });
    // /__e2e/otp de un email sin código → 404 (nunca un código inventado).
    expect((await fetch(`${base}/__e2e/otp?email=nadie%40e2e.test`)).status).toBe(404);
  });

  it("[PP-ZF1-1i] ZA-1: con otpLength 8 (E2E_OTP_LENGTH=8) emite 8 dígitos por el cable y el puerto real los canjea", async () => {
    fake = createGotrueLinkFake({ fileUsers: () => FILE_USERS, toAuthUser, sessionFor, otpLength: 8 });
    const r = await authAdminOtp().generateEmailOtp("ocho@e2e.test");
    expect(r).toMatchObject({ ok: true });
    if (!r.ok) return;
    expect(r.data.otp).toMatch(/^[0-9]{8}$/);
    expect(await (await fetch(`${base}/__e2e/otp?email=ocho%40e2e.test`)).json()).toEqual({ code: r.data.otp });
    const v = await createOtpPort({ client: anon }).verifyEmailOtp("ocho@e2e.test", r.data.otp);
    expect(v).toMatchObject({ ok: true, user: { id: r.data.userId } });
  });
});
