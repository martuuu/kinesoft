/**
 * PP-K-TOK · link y cookie de gestión del invitado (lib/booking-manage-token.ts, símbolo real; plan §33 C-PP4, R3).
 * Se mockea solo el ENV (la service key de la que se deriva la clave) y la cookie de `next/headers` (la importa
 * two-factor-cookie, que se usa para el cruce de etiquetas); `timingSafeEqual` se espía sin reemplazarlo.
 * Vencimientos en epoch puro: no dependen del huso (corre igual en TZ=UTC y TZ=AR).
 */
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const spy = vi.hoisted(() => ({ calls: 0 }));
vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  const timingSafeEqual = (a: NodeJS.ArrayBufferView, b: NodeJS.ArrayBufferView) => {
    spy.calls++;
    return actual.timingSafeEqual(a, b);
  };
  return { ...actual, default: { ...actual, timingSafeEqual }, timingSafeEqual };
});
vi.mock("next/headers", () => ({ cookies: () => ({ get: () => undefined, set: () => {}, delete: () => {} }) }));
const over = vi.hoisted(() => ({ key: "service-key-A" as string | undefined }));
vi.mock("@/lib/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/env")>();
  const env = new Proxy(actual.env, {
    get: (t, k: string) => (k === "SUPABASE_SERVICE_ROLE_KEY" ? over.key : (t as Record<string, unknown>)[k]),
  });
  return { ...actual, env };
});

import {
  BOOKING_MANAGE_COOKIE,
  BOOKING_MANAGE_COOKIE_TTL_S,
  BOOKING_MANAGE_GRACE_S,
  BOOKING_MANAGE_MAX_TTL_S,
  BOOKING_MANAGE_RESPONSE_HEADERS,
  BOOKING_MANAGE_TOKEN_MAX_LEN,
  bookingManageClearCookieHeader,
  bookingIcsLinkPath,
  bookingManageCookieOptions,
  bookingManageCookiePath,
  bookingManageLinkPath,
  bookingManageSetCookieHeader,
  isBookingIcsTokenFor,
  isBookingManageStale,
  makeBookingManageCookie,
  signBookingIcsToken,
  signBookingManageToken,
  verifyBookingIcsToken,
  verifyBookingManageCookie,
  verifyBookingManageToken,
} from "@/lib/booking-manage-token";
import { makePortalClaimCookie, makePortalClaimMailToken } from "@/lib/portal-claim-token";
import { makePortalInviteToken, readPortalInviteToken } from "@/lib/portal-invite-token";
import { makePatientFileUploadToken, readPatientFileUploadToken } from "@/lib/patient-file-upload-token";
import { makeRecoveryCookieValue } from "@/lib/recovery-cookie";

const LABEL = "kinesoft:booking-manage:v1";
const B = "cmb7k2x9a0001bk0123456789";
const P = "cmp7k2x9a0001pt0123456789";
const T = "cmt7k2x9a0001tn0123456789";
const NOW = Date.UTC(2026, 10, 11, 15, 0, 0);
const HOUR = 3600_000;
const DAY = 24 * HOUR;
/** Turno en 3 días (10:30 AR = 13:30 UTC). */
const SCHED = new Date(Date.UTC(2026, 10, 14, 13, 30, 0));
const sec = (ms: number) => Math.floor(ms / 1000);

function macWith(payload: string, label: string, domain: string | null, key = over.key!): string {
  const k = createHmac("sha256", key).update(label).digest();
  return createHmac("sha256", k)
    .update(domain === null ? payload : `${domain}\0${payload}`)
    .digest("base64url");
}
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
/** Token de link fabricado con la clave correcta: para probar los chequeos posteriores a la firma. */
const forgeLink = (o: unknown) => `${b64(o)}.${macWith(b64(o), LABEL, "link")}`;
const forgeCookie = (o: unknown) => `${b64(o)}.${macWith(b64(o), LABEL, "cookie")}`;
const base = (sched = SCHED) => ({ b: B, p: P, t: T, s: sched.getTime(), x: sec(sched.getTime()) + 86_400 });
const sign = (sched = SCHED, now: number = NOW) =>
  signBookingManageToken({ bookingId: B, patientId: P, tenantId: T, scheduledFor: sched, now });
const flip = (tok: string) => tok.slice(0, -1) + (tok.at(-1) === "A" ? "B" : "A");

beforeEach(() => {
  over.key = "service-key-A";
  spy.calls = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("[PP-KTOK1] ida y vuelta del link", () => {
  it("lo firmado se lee igual: s = scheduledFor, x = scheduledFor + 24 h", () => {
    const r = verifyBookingManageToken(sign(), { expectedBookingId: B, now: NOW });
    expect(r).toEqual({
      status: "ok",
      claims: { bookingId: B, patientId: P, tenantId: T, scheduledForMs: SCHED.getTime(), exp: sec(SCHED.getTime()) + BOOKING_MANAGE_GRACE_S },
    });
  });

  it("acepta `now` como Date y el token es URL-safe, de un solo punto y acotado", () => {
    const tok = signBookingManageToken({ bookingId: B, patientId: P, tenantId: T, scheduledFor: SCHED, now: new Date(NOW) });
    expect(tok).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
    expect(tok.length).toBeLessThanOrEqual(BOOKING_MANAGE_TOKEN_MAX_LEN);
    expect(verifyBookingManageToken(tok, { expectedBookingId: B, now: new Date(NOW) }).status).toBe("ok");
  });

  it("el payload es exactamente {b,p,t,s,x}", () => {
    const json = JSON.parse(Buffer.from(sign().split(".")[0], "base64url").toString("utf8"));
    expect(Object.keys(json).sort()).toEqual(["b", "p", "s", "t", "x"]);
  });

  it("expectedBookingId igual → ok; distinto → invalid", () => {
    expect(verifyBookingManageToken(sign(), { now: NOW, expectedBookingId: B }).status).toBe("ok");
    expect(verifyBookingManageToken(sign(), { now: NOW, expectedBookingId: "cmb_otro_turno" })).toEqual({ status: "invalid" });
  });

  it("vacío, null, undefined o basura → invalid (nunca tira)", () => {
    for (const v of [null, undefined, "", "x", "a.b.c", ".", "abc.", ".abc", "a..b"]) {
      expect(verifyBookingManageToken(v, { expectedBookingId: B, now: NOW })).toEqual({ status: "invalid" });
    }
  });
});

describe("[PP-KTOK2] vencimiento en el borde", () => {
  const x = sec(SCHED.getTime()) + BOOKING_MANAGE_GRACE_S;
  it("vale 1 s antes de x", () => {
    expect(verifyBookingManageToken(sign(), { expectedBookingId: B, now: x * 1000 - 1000 }).status).toBe("ok");
  });
  it("vencido justo en x y 1 s después", () => {
    expect(verifyBookingManageToken(sign(), { expectedBookingId: B, now: x * 1000 })).toEqual({ status: "expired" });
    expect(verifyBookingManageToken(sign(), { expectedBookingId: B, now: x * 1000 + 1000 })).toEqual({ status: "expired" });
  });
  it("un turno que ya pasó hace más de 24 h firma un link ya vencido", () => {
    const past = new Date(NOW - 2 * DAY);
    expect(verifyBookingManageToken(sign(past), { expectedBookingId: B, now: NOW })).toEqual({ status: "expired" });
  });
});

describe("[PP-KTOK3] techo de 90 días", () => {
  const far = new Date(NOW + 200 * DAY);
  it("turno a 200 días → x = ahora + 90 días (no s + 24 h)", () => {
    const r = verifyBookingManageToken(sign(far), { expectedBookingId: B, now: NOW });
    expect(r.status).toBe("ok");
    if (r.status === "ok") expect(r.claims.exp).toBe(sec(NOW) + BOOKING_MANAGE_MAX_TTL_S);
  });
  it("vale 1 s antes del techo y vence en el techo", () => {
    const tok = sign(far);
    expect(verifyBookingManageToken(tok, { expectedBookingId: B, now: NOW + BOOKING_MANAGE_MAX_TTL_S * 1000 - 1000 }).status).toBe("ok");
    expect(verifyBookingManageToken(tok, { expectedBookingId: B, now: NOW + BOOKING_MANAGE_MAX_TTL_S * 1000 })).toEqual({ status: "expired" });
  });
  it("bien firmado con x más allá de ahora + 90 días (nunca lo emitimos) → invalid", () => {
    const o = { b: B, p: P, t: T, s: far.getTime(), x: sec(NOW) + BOOKING_MANAGE_MAX_TTL_S + 3600 };
    expect(verifyBookingManageToken(forgeLink(o), { expectedBookingId: B, now: NOW })).toEqual({ status: "invalid" });
  });
  it("bien firmado con x más allá de s + 24 h (nunca lo emitimos) → invalid", () => {
    const o = { ...base(), x: sec(SCHED.getTime()) + BOOKING_MANAGE_GRACE_S + 60 };
    expect(verifyBookingManageToken(forgeLink(o), { expectedBookingId: B, now: NOW })).toEqual({ status: "invalid" });
  });
  it("control: el helper del test reproduce la firma (si no, los rechazos de arriba no prueban nada)", () => {
    expect(verifyBookingManageToken(forgeLink(base()), { expectedBookingId: B, now: NOW }).status).toBe("ok");
  });
});

describe("[PP-KTOK4] s viejo → stale (reprogramar mata el link viejo, R3)", () => {
  it("currentScheduledFor distinto → stale con los claims; igual → ok", () => {
    const moved = new Date(SCHED.getTime() + 2 * DAY);
    const r = verifyBookingManageToken(sign(), { expectedBookingId: B, now: NOW, currentScheduledFor: moved });
    expect(r.status).toBe("stale");
    if (r.status === "stale") expect(r.claims.bookingId).toBe(B);
    expect(verifyBookingManageToken(sign(), { expectedBookingId: B, now: NOW, currentScheduledFor: new Date(SCHED.getTime()) }).status).toBe("ok");
  });
  it("un minuto de diferencia alcanza para stale", () => {
    const r = verifyBookingManageToken(sign(), { expectedBookingId: B, now: NOW, currentScheduledFor: new Date(SCHED.getTime() + 60_000) });
    expect(r.status).toBe("stale");
  });
  it("isBookingManageStale para cuando el server compara después de leer el turno", () => {
    const r = verifyBookingManageToken(sign(), { expectedBookingId: B, now: NOW });
    if (r.status !== "ok") throw new Error("esperaba ok");
    expect(isBookingManageStale(r.claims, SCHED)).toBe(false);
    expect(isBookingManageStale(r.claims, new Date(SCHED.getTime() + 30 * 60_000))).toBe(true);
  });
  it("vencido y viejo a la vez → expired (el reloj se mira antes que la base)", () => {
    const x = sec(SCHED.getTime()) + BOOKING_MANAGE_GRACE_S;
    expect(verifyBookingManageToken(sign(), { expectedBookingId: B, now: x * 1000, currentScheduledFor: new Date(NOW + 9 * DAY) })).toEqual({ status: "expired" });
  });
});

describe("[PP-KTOK5] tamper de cada campo y firma", () => {
  it("cambiar b, p, t, s o x con el MAC viejo → invalid", () => {
    const [, mac] = sign().split(".");
    const o = base();
    for (const forged of [
      { ...o, b: "cmb_otro_turno_000000000" },
      { ...o, p: "cmp_otro_paciente_0000000" },
      { ...o, t: "cmt_otro_consultorio_0000" },
      { ...o, s: o.s + 60_000 },
      { ...o, x: o.x - 1 },
    ]) {
      expect(verifyBookingManageToken(`${b64(forged)}.${mac}`, { expectedBookingId: B, now: NOW })).toEqual({ status: "invalid" });
    }
  });
  it("un byte del MAC alterado → invalid", () => {
    expect(verifyBookingManageToken(flip(sign()), { expectedBookingId: B, now: NOW })).toEqual({ status: "invalid" });
  });
  it("otra service key (otro entorno / rotación) → invalid", () => {
    const tok = sign();
    over.key = "service-key-B";
    expect(verifyBookingManageToken(tok, { expectedBookingId: B, now: NOW })).toEqual({ status: "invalid" });
  });
  it("bien firmado pero con forma inválida → invalid", () => {
    const o = base();
    for (const bad of [
      { ...o, b: "" },
      { ...o, b: "con/barra" },
      { ...o, b: "con;punto-y-coma" },
      { ...o, p: 7 },
      { ...o, t: null },
      { ...o, s: "mañana" },
      { ...o, s: 1.5 },
      { ...o, x: "x" },
      { ...o, extra: 1 },
      [B, P, T],
    ]) {
      expect(verifyBookingManageToken(forgeLink(bad), { expectedBookingId: B, now: NOW })).toEqual({ status: "invalid" });
    }
  });
  it("sign rechaza ids vacíos, con caracteres fuera de [A-Za-z0-9_-] o fecha inválida", () => {
    const ok = { bookingId: B, patientId: P, tenantId: T, scheduledFor: SCHED, now: NOW };
    expect(() => signBookingManageToken({ ...ok, bookingId: "" })).toThrow();
    expect(() => signBookingManageToken({ ...ok, bookingId: "a/b" })).toThrow();
    expect(() => signBookingManageToken({ ...ok, patientId: "a b" })).toThrow();
    expect(() => signBookingManageToken({ ...ok, scheduledFor: new Date("nope") })).toThrow();
  });
});

describe("[PP-KTOK6] tamaño máximo y base64", () => {
  it("un token más largo que el tope → invalid sin decodificar", () => {
    const huge = `${"A".repeat(BOOKING_MANAGE_TOKEN_MAX_LEN)}.${"B".repeat(43)}`;
    expect(verifyBookingManageToken(huge, { expectedBookingId: B, now: NOW })).toEqual({ status: "invalid" });
  });
  it("ids de más de 64 caracteres no se firman (el token quedaría fuera del tope)", () => {
    expect(() =>
      signBookingManageToken({ bookingId: "a".repeat(65), patientId: P, tenantId: T, scheduledFor: SCHED, now: NOW }),
    ).toThrow();
    const tok = signBookingManageToken({
      bookingId: "a".repeat(64), patientId: "b".repeat(64), tenantId: "c".repeat(64), scheduledFor: SCHED, now: NOW,
    });
    expect(tok.length).toBeLessThanOrEqual(BOOKING_MANAGE_TOKEN_MAX_LEN);
  });
  it("payload con caracteres fuera de base64url (aunque el MAC cierre) → invalid", () => {
    for (const payload of [`${b64(base())}!`, `${b64(base())}=`, `${b64(base()).slice(0, 10)}+/${b64(base()).slice(10)}`]) {
      expect(verifyBookingManageToken(`${payload}.${macWith(payload, LABEL, "link")}`, { expectedBookingId: B, now: NOW })).toEqual({ status: "invalid" });
    }
  });
  it("payload que no es JSON → invalid", () => {
    const notJson = Buffer.from("{nope").toString("base64url");
    expect(verifyBookingManageToken(`${notJson}.${macWith(notJson, LABEL, "link")}`, { expectedBookingId: B, now: NOW })).toEqual({ status: "invalid" });
  });
  it("MAC de otro largo o con caracteres raros → invalid", () => {
    const [pl, mac] = sign().split(".");
    expect(verifyBookingManageToken(`${pl}.${mac.slice(0, -1)}`, { expectedBookingId: B, now: NOW })).toEqual({ status: "invalid" });
    expect(verifyBookingManageToken(`${pl}.${mac}A`, { expectedBookingId: B, now: NOW })).toEqual({ status: "invalid" });
    expect(verifyBookingManageToken(`${pl}.${mac.slice(0, -1)}=`, { expectedBookingId: B, now: NOW })).toEqual({ status: "invalid" });
  });
});

describe("[PP-KTOK7] etiquetas cruzadas", () => {
  it("el mismo payload firmado con otra etiqueta del repo, o sin dominio, → invalid", () => {
    const pl = b64(base());
    for (const [label, domain] of [
      ["kinesoft:portal-claim:v1", "link"],
      ["kinesoft:portal-claim:v1", "cookie"],
      ["kinesoft:portal-claim:v1", "mail"],
      ["kinesoft:portal-invite:v1", null],
      ["kinesoft:patient-file-upload:v1", null],
      ["kinesoft:recovery-cookie:v1", null],
      [LABEL, null],
    ] as const) {
      expect(verifyBookingManageToken(`${pl}.${macWith(pl, label, domain)}`, { expectedBookingId: B, now: NOW })).toEqual({ status: "invalid" });
    }
  });
  it("tokens reales del reclamo, de invitación, de subida y de recovery no valen como gestión", () => {
    const ids = { tenantId: T, patientId: P, bookingId: B };
    for (const v of [
      makePortalClaimCookie({ ...ids, now: NOW }),
      makePortalClaimMailToken({ ...ids, scheduledFor: SCHED, now: NOW })!,
      makePortalInviteToken({ patientId: P, tenantId: T, email: "ana@example.com" }, NOW),
      makePatientFileUploadToken(
        { tenantId: T, patientId: P, fileId: "0123456789abcdef01234567", mime: "application/pdf", sizeBytes: 10, category: "REPORT", fileName: "a.pdf", userId: "u" },
        NOW,
      ),
      makeRecoveryCookieValue("7f9c2b1e-3a4d-4e5f-8a6b-1c2d3e4f5a6b", NOW),
    ]) {
      expect(verifyBookingManageToken(v, { expectedBookingId: B, now: NOW })).toEqual({ status: "invalid" });
      expect(verifyBookingManageCookie(v, { now: NOW, expectedBookingId: B })).toEqual({ status: "invalid" });
    }
  });
  it("un link de gestión no vale como invitación ni como subida", () => {
    expect(readPortalInviteToken(sign(), NOW)).toBeNull();
    expect(readPatientFileUploadToken(sign(), NOW)).toBeNull();
  });
  it("el link no vale como cookie, ni la cookie como link", () => {
    const tok = sign();
    expect(verifyBookingManageCookie(tok, { now: NOW, expectedBookingId: B })).toEqual({ status: "invalid" });
    const c = makeBookingManageCookie({ bookingId: B, patientId: P, tenantId: T, scheduledFor: SCHED, now: NOW })!;
    expect(verifyBookingManageToken(c.value, { expectedBookingId: B, now: NOW })).toEqual({ status: "invalid" });
  });
});

describe("[PP-KTOK8] cookie de canje (≤ 1 h, Path=/booking/<id>)", () => {
  const input = { bookingId: B, patientId: P, tenantId: T, scheduledFor: SCHED, now: NOW };
  it("se emite con maxAge 1 h y valida para ese turno", () => {
    const c = makeBookingManageCookie(input)!;
    expect(c.maxAge).toBe(BOOKING_MANAGE_COOKIE_TTL_S);
    expect(BOOKING_MANAGE_COOKIE_TTL_S).toBeLessThanOrEqual(3600);
    const r = verifyBookingManageCookie(c.value, { now: NOW, expectedBookingId: B, currentScheduledFor: SCHED });
    expect(r).toEqual({
      status: "ok",
      claims: { bookingId: B, patientId: P, tenantId: T, scheduledForMs: SCHED.getTime(), exp: sec(NOW) + 3600 },
    });
  });
  it("vence a la hora (borde) y no vale para otro turno", () => {
    const c = makeBookingManageCookie(input)!;
    expect(verifyBookingManageCookie(c.value, { now: NOW + 3600_000 - 1000, expectedBookingId: B }).status).toBe("ok");
    expect(verifyBookingManageCookie(c.value, { now: NOW + 3600_000, expectedBookingId: B })).toEqual({ status: "expired" });
    expect(verifyBookingManageCookie(c.value, { now: NOW, expectedBookingId: "cmb_otro_turno" })).toEqual({ status: "invalid" });
  });
  it("nunca dura más que el link que la canjeó (notAfter) ni que s + 24 h", () => {
    const linkExp = sec(NOW) + 600;
    const c = makeBookingManageCookie({ ...input, notAfter: linkExp })!;
    expect(c.maxAge).toBe(600);
    const soon = new Date(NOW - 24 * HOUR + 20 * 60_000); // s + 24 h = ahora + 20 min
    expect(makeBookingManageCookie({ ...input, scheduledFor: soon })!.maxAge).toBe(20 * 60);
  });
  it("si no queda vida para emitir → null", () => {
    expect(makeBookingManageCookie({ ...input, notAfter: sec(NOW) })).toBeNull();
    expect(makeBookingManageCookie({ ...input, scheduledFor: new Date(NOW - 2 * DAY) })).toBeNull();
  });
  it("bien firmada con exp más allá de 1 h → invalid (nunca la emitimos)", () => {
    const o = { b: B, p: P, t: T, s: SCHED.getTime(), x: sec(NOW) + 2 * 3600 };
    expect(verifyBookingManageCookie(forgeCookie(o), { now: NOW, expectedBookingId: B })).toEqual({ status: "invalid" });
    const okO = { ...o, x: sec(NOW) + 3600 };
    expect(verifyBookingManageCookie(forgeCookie(okO), { now: NOW, expectedBookingId: B }).status).toBe("ok");
  });
  it("R3: al reprogramar se re-emite con el s nuevo; la cookie y el link viejos quedan stale", () => {
    const old = makeBookingManageCookie(input)!;
    const moved = new Date(SCHED.getTime() + 2 * DAY);
    const fresh = makeBookingManageCookie({ ...input, scheduledFor: moved })!;
    expect(verifyBookingManageCookie(fresh.value, { now: NOW, expectedBookingId: B, currentScheduledFor: moved }).status).toBe("ok");
    expect(verifyBookingManageCookie(old.value, { now: NOW, expectedBookingId: B, currentScheduledFor: moved }).status).toBe("stale");
    expect(verifyBookingManageToken(sign(), { expectedBookingId: B, now: NOW, currentScheduledFor: moved }).status).toBe("stale");
  });
  it("tamper de un campo de la cookie → invalid", () => {
    const c = makeBookingManageCookie(input)!;
    const [, mac] = c.value.split(".");
    const o = { b: B, p: P, t: T, s: SCHED.getTime(), x: sec(NOW) + 3600 };
    for (const f of [{ ...o, p: "cmp_otro_paciente_0000000" }, { ...o, t: "cmt_otro" }, { ...o, s: o.s + 1 }]) {
      expect(verifyBookingManageCookie(`${b64(f)}.${mac}`, { now: NOW, expectedBookingId: B })).toEqual({ status: "invalid" });
    }
  });
});

describe("[PP-KTOK9] headers de la cookie y de la respuesta", () => {
  it("path, link y opciones", () => {
    expect(BOOKING_MANAGE_COOKIE).toBe("ks_bm");
    expect(bookingManageCookiePath(B)).toBe(`/booking/${B}`);
    const tok = sign();
    expect(bookingManageLinkPath(B, tok)).toBe(`/booking/${B}/gestionar?t=${tok}`);
    expect(bookingManageCookieOptions(B, 3600)).toEqual({
      httpOnly: true, secure: false, sameSite: "lax", path: `/booking/${B}`, maxAge: 3600,
    });
  });
  it("[PP-INT-W1-4] una sola fuente: el `Path` de la cookie y el link coinciden con `lib/portal-paths.ts`", async () => {
    // Integrador de W1 (hallazgo #24): antes había dos implementaciones; si divergían, la cookie no viajaba al link.
    const paths = await import("@/lib/portal-paths");
    const tok = sign();
    expect(bookingManageCookiePath(B)).toBe(paths.bookingManageCookiePath(B));
    expect(bookingManageLinkPath(B, tok)).toBe(paths.bookingManage(B, tok));
    for (const p of [paths.bookingManage(B), paths.bookingReschedule(B), paths.bookingIcs(B)]) {
      expect(p.startsWith(`${bookingManageCookieOptions(B, 60).path}/`)).toBe(true);
    }
  });
  it("maxAge nunca pasa de 1 h aunque se pida más", () => {
    expect(bookingManageCookieOptions(B, 99_999).maxAge).toBe(BOOKING_MANAGE_COOKIE_TTL_S);
  });
  it("Set-Cookie: HttpOnly, SameSite=Lax, Path del turno, Max-Age; Secure en producción", () => {
    vi.stubEnv("NODE_ENV", "production");
    const c = makeBookingManageCookie({ bookingId: B, patientId: P, tenantId: T, scheduledFor: SCHED, now: NOW })!;
    const h = bookingManageSetCookieHeader(B, c.value, c.maxAge);
    expect(h).toBe(`ks_bm=${c.value}; Path=/booking/${B}; Max-Age=3600; HttpOnly; Secure; SameSite=Lax`);
    expect(bookingManageCookieOptions(B, 60).secure).toBe(true);
    expect(bookingManageClearCookieHeader(B)).toBe(`ks_bm=; Path=/booking/${B}; Max-Age=0; HttpOnly; Secure; SameSite=Lax`);
  });
  it("un id o un valor que rompería el header → tira", () => {
    expect(() => bookingManageCookiePath("a/b")).toThrow();
    expect(() => bookingManageCookiePath("a;b")).toThrow();
    expect(() => bookingManageSetCookieHeader(B, "x; Path=/", 60)).toThrow();
    expect(() => bookingManageLinkPath("a b", sign())).toThrow();
  });
  it("headers del GET: noindex, sin cache (el no-referrer viene de next.config: [PP-INT-W4-2])", () => {
    expect(BOOKING_MANAGE_RESPONSE_HEADERS).toMatchObject({
      "X-Robots-Tag": "noindex, nofollow",
      "Cache-Control": "no-store",
    });
    // Si la route lo mandara también, Next lo agrega DESPUÉS del de la config: dos valores en la respuesta.
    expect(BOOKING_MANAGE_RESPONSE_HEADERS).not.toHaveProperty("Referrer-Policy");
  });
});

/**
 * [PP-INT-W4-2] H-RSC-UI-2 (C-PP4: `Referrer-Policy: no-referrer` en el canje, el `.ics` y las pages de gestión). Vive
 * en `next.config.mjs`: la ÚLTIMA entrada de `headers()` que matchea el path y pone la clave es la que gana (así reemplaza
 * a la global `strict-origin-when-cross-origin`); el E2E `[PP-UI-RSC-E2E]` pide el valor exacto en la respuesta real.
 */
describe("[PP-INT-W4-2] Referrer-Policy de la gestión del invitado en next.config", () => {
  type Rule = { source: string; headers: { key: string; value: string }[] };
  /** Valor efectivo como lo resuelve Next 14 (`resolve-routes`: por clave, gana la última entrada que matchea). */
  function effective(rules: Rule[], path: string, key: string): string | undefined {
    const toRe = (src: string) =>
      new RegExp(`^${src.replace("/(.*)", "/.*").replace(/:[a-z]+\*/g, ".*").replace(/:[a-z]+/g, "[^/]+")}$`);
    let v: string | undefined;
    for (const r of rules) if (toRe(r.source).test(path)) v = r.headers.find((h) => h.key === key)?.value ?? v;
    return v;
  }
  it("canje, .ics, gestionar y reprogramar → no-referrer; el resto sigue con la global", async () => {
    vi.doMock("@sentry/nextjs/config", () => ({ withSentryConfig: (cfg: object) => cfg }));
    const mod = await import("../../next.config.mjs");
    const rules = await (mod.default as { headers: () => Promise<Rule[]> }).headers();
    expect(rules[0].source).toBe("/(.*)");
    for (const p of ["/booking/b1/gestionar", "/booking/b1/gestionar/canje", "/booking/b1/reprogramar", "/booking/b1/ics"]) {
      expect(effective(rules, p, "Referrer-Policy"), p).toBe("no-referrer");
    }
    for (const p of ["/booking/b1", "/c/kine/booking", "/portal", "/booking/b1/gestionar/otra"]) {
      expect(effective(rules, p, "Referrer-Policy"), p).toBe("strict-origin-when-cross-origin");
    }
  });
  // Hallazgo 150 (PP-Z): las otras tres routes que redirigen con un token en la URL de entrada (el reclamo del portal,
  // el confirm de Supabase y el callback de OAuth de MP) mandaban su propio `no-referrer` → dos valores. Ahora también
  // viven en la config y las routes ya no lo mandan (sus tests de integración piden `toBeNull()`).
  it("[PP-ZF4-1] reclamar, auth/confirm y el callback de MP → no-referrer desde la config", async () => {
    vi.doMock("@sentry/nextjs/config", () => ({ withSentryConfig: (cfg: object) => cfg }));
    const mod = await import("../../next.config.mjs");
    const rules = await (mod.default as { headers: () => Promise<Rule[]> }).headers();
    for (const p of ["/portal/reclamar", "/auth/confirm", "/api/mp/oauth/callback"]) {
      expect(effective(rules, p, "Referrer-Policy"), p).toBe("no-referrer");
    }
    for (const p of ["/auth/confirm/continuar", "/portal/reclamarx", "/api/mp/oauth/start", "/auth/callback"]) {
      expect(effective(rules, p, "Referrer-Policy"), p).toBe("strict-origin-when-cross-origin");
    }
    for (const f of ["app/(portal)/portal/reclamar/route.ts", "app/auth/confirm/route.ts", "app/api/mp/oauth/callback/route.ts"]) {
      expect(readFileSync(f, "utf8"), f).not.toMatch(/["']referrer-policy["']\s*[:,]/i);
    }
  });
});

describe("[PP-KTOK10] comparación en tiempo constante", () => {
  it("el MAC se compara con timingSafeEqual (válido y alterado de igual largo)", () => {
    const tok = sign();
    spy.calls = 0;
    expect(verifyBookingManageToken(tok, { expectedBookingId: B, now: NOW }).status).toBe("ok");
    expect(spy.calls).toBe(1);
    expect(verifyBookingManageToken(flip(tok), { expectedBookingId: B, now: NOW }).status).toBe("invalid");
    expect(spy.calls).toBe(2);
  });
  it("no hay `===` sobre el MAC en el fuente", () => {
    const src = readFileSync("lib/booking-manage-token.ts", "utf8");
    expect(src).toMatch(/timingSafeEqual\(/);
    expect(src).not.toMatch(/(mac|got|expected|sig)\s*[!=]==\s*(mac|got|expected|sig|sign)/);
  });
});

describe("[PP-KTOK17] sin service key", () => {
  it("fuera de Vercel la clave es determinista (firma una instancia, verifica otra) y distinta de la de prod", () => {
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("VERCEL_ENV", "");
    const withKey = sign();
    over.key = undefined;
    const local = sign();
    expect(verifyBookingManageToken(local, { expectedBookingId: B, now: NOW }).status).toBe("ok");
    expect(verifyBookingManageToken(withKey, { expectedBookingId: B, now: NOW })).toEqual({ status: "invalid" });
    // La clave local es la derivada de "kinesoft-local-dev" con la etiqueta (misma convención que oauth-state).
    const [pl] = local.split(".");
    expect(local).toBe(`${pl}.${macWith(pl, LABEL, "link", "kinesoft-local-dev")}`);
  });
  it("en Vercel sin service key no se usa la clave local conocida (falla cerrado)", () => {
    vi.stubEnv("VERCEL", "1");
    over.key = undefined;
    const pl = b64(base());
    expect(verifyBookingManageToken(`${pl}.${macWith(pl, LABEL, "link", "kinesoft-local-dev")}`, { expectedBookingId: B, now: NOW })).toEqual({ status: "invalid" });
    expect(verifyBookingManageToken(sign(), { expectedBookingId: B, now: NOW }).status).toBe("ok");
  });
});

/**
 * PP-W1-FIX (revisor de W1, B1 y M5; `pp-hallazgos.md` fila 54).
 *  - B1: `expectedBookingId` era opcional en `verifyBookingManageToken`; un caller que lo olvidara aceptaba el link de
 *    OTRO turno en la ruta de este. Ahora es obligatorio (en el tipo y en runtime).
 *  - M5: el `.ics` del mail llevaba el token de gestión completo. Un calendario suscripto (o un cliente de mail que
 *    previsualiza links) lo guarda, y ese token canjea la cookie de gestión (cancelar, reprogramar). Token propio de
 *    SOLO LECTURA con dominio de MAC `ics`: no sirve para gestionar, no se canjea por cookie, y vence como el link.
 */
describe("[PP-W1-FIX] link de gestión con turno obligatorio (B1) y token .ics de solo lectura (M5)", () => {
  const mod = async () => (await import("@/lib/booking-manage-token")) as Record<string, unknown>;

  it("[PP-W1F5] B1: sin expectedBookingId → invalid (runtime); con el turno de la ruta → ok; con otro → invalid", async () => {
    const m = await mod();
    const verify = m.verifyBookingManageToken as unknown as (t: string, o: object) => { status: string };
    expect(verify(sign(), { now: NOW }).status).toBe("invalid");
    expect(verify(sign(), { now: NOW, expectedBookingId: "" }).status).toBe("invalid");
    expect(verify(sign(), { now: NOW, expectedBookingId: B }).status).toBe("ok");
    expect(verify(sign(), { now: NOW, expectedBookingId: "cmb_otro_turno" }).status).toBe("invalid");
  });

  it("[PP-W1F6] M5: token .ics ida y vuelta, vence como el link, stale al reprogramar, turno obligatorio", async () => {
    const m = await mod();
    const signIcs = signBookingIcsToken;
    const verifyIcs = verifyBookingIcsToken;
    const ics = signIcs({ bookingId: B, patientId: P, tenantId: T, scheduledFor: SCHED, now: NOW });
    const x = sec(SCHED.getTime()) + BOOKING_MANAGE_GRACE_S;
    expect(verifyIcs(ics, { now: NOW, expectedBookingId: B })).toEqual({
      status: "ok",
      claims: { bookingId: B, patientId: P, tenantId: T, scheduledForMs: SCHED.getTime(), exp: x },
    });
    // Mismo vencimiento que el link de gestión (min(s + 24 h, ahora + 90 d)).
    const far = new Date(NOW + 200 * DAY);
    const farIcs = signIcs({ bookingId: B, patientId: P, tenantId: T, scheduledFor: far, now: NOW });
    const farLink = signBookingManageToken({ bookingId: B, patientId: P, tenantId: T, scheduledFor: far, now: NOW });
    const expOf = (r: ReturnType<typeof verifyIcs>) => ("claims" in r ? r.claims.exp : null);
    expect(expOf(verifyIcs(farIcs, { now: NOW, expectedBookingId: B }))).toBe(
      expOf(verifyBookingManageToken(farLink, { now: NOW, expectedBookingId: B })),
    );
    expect(verifyIcs(ics, { now: x * 1000, expectedBookingId: B })).toEqual({ status: "expired" });
    expect(verifyIcs(ics, { now: NOW, expectedBookingId: B, currentScheduledFor: new Date(SCHED.getTime() + DAY) }).status).toBe("stale");
    expect(verifyIcs(ics, { now: NOW, expectedBookingId: "cmb_otro_turno" })).toEqual({ status: "invalid" });
    // Sin turno esperado (caller JS, B1): invalid en runtime aunque el tipo ya lo exija.
    expect(verifyIcs(ics, { now: NOW } as unknown as Parameters<typeof verifyIcs>[1])).toEqual({ status: "invalid" });
    expect(verifyIcs(null, { now: NOW, expectedBookingId: B })).toEqual({ status: "invalid" });
    // Sin forma de cookie: no hay `makeBookingIcsCookie` ni nada que lo canjee.
    expect(Object.keys(m).filter((k) => /ics/i.test(k) && /cookie/i.test(k))).toEqual([]);
    // Sin reloj, solo «firmado por nosotros como .ics para ESTE turno» (lo usa el armado del mail).
    expect(isBookingIcsTokenFor(ics, B)).toBe(true);
    expect(isBookingIcsTokenFor(ics, "cmb_otro_turno")).toBe(false);
    expect(isBookingIcsTokenFor(sign(), B)).toBe(false);
    expect(isBookingIcsTokenFor(null, B)).toBe(false);
    // Link del mail: forma de portal-paths, id y token validados.
    expect(bookingIcsLinkPath(B, ics)).toBe(`/booking/${B}/ics?t=${ics}`);
    expect(() => bookingIcsLinkPath("a/b", ics)).toThrow();
    expect(() => bookingIcsLinkPath(B, "x y")).toThrow();
  });

  it("[PP-W1F6b] M5: etiquetas cruzadas: .ics ≠ link de gestión ≠ cookie, en las dos direcciones", () => {
    const signIcs = signBookingIcsToken;
    const verifyIcs = verifyBookingIcsToken;
    const opts = { now: NOW, expectedBookingId: B };
    const ics = signIcs({ bookingId: B, patientId: P, tenantId: T, scheduledFor: SCHED, now: NOW });
    const link = sign();
    const cookie = makeBookingManageCookie({ bookingId: B, patientId: P, tenantId: T, scheduledFor: SCHED, now: NOW })!.value;
    // El .ics no gestiona: ni como link (`?t=` de gestionar) ni como cookie.
    expect(verifyBookingManageToken(ics, opts)).toEqual({ status: "invalid" });
    expect(verifyBookingManageCookie(ics, opts)).toEqual({ status: "invalid" });
    // Y al revés: ni el link de gestión ni la cookie valen como .ics (el mail viejo con el token de gestión en el
    // `.ics` deja de servir para el calendario: es lo buscado, ese token no tenía que estar ahí).
    expect(verifyIcs(link, opts)).toEqual({ status: "invalid" });
    expect(verifyIcs(cookie, opts)).toEqual({ status: "invalid" });
    // El mismo payload firmado con el dominio `ics` es lo único que vale; con `link`/`cookie`/sin dominio, no.
    const pl = b64(base());
    expect(verifyIcs(`${pl}.${macWith(pl, LABEL, "ics")}`, opts).status).toBe("ok");
    for (const d of ["link", "cookie", null] as const) {
      expect(verifyIcs(`${pl}.${macWith(pl, LABEL, d)}`, opts)).toEqual({ status: "invalid" });
    }
    expect(verifyBookingManageToken(`${pl}.${macWith(pl, LABEL, "ics")}`, opts)).toEqual({ status: "invalid" });
    // Tampoco valen los tokens de reclamo.
    const ids = { tenantId: T, patientId: P, bookingId: B };
    expect(verifyIcs(makePortalClaimMailToken({ ...ids, scheduledFor: SCHED, now: NOW })!, opts)).toEqual({ status: "invalid" });
    expect(verifyIcs(makePortalClaimCookie({ ...ids, now: NOW }), opts)).toEqual({ status: "invalid" });
  });
});
