/**
 * PP-K-TOK · prueba de reclamo de la ficha creada online (lib/portal-claim-token.ts, símbolo real; plan §33 C-PP3):
 * la cookie `ks_claim` (≤ 2 h) y el token del mail (≤ 7 días y ≤ scheduledFor). Se mockea solo el ENV y la cookie de
 * `next/headers`; `timingSafeEqual` se espía sin reemplazarlo. Epoch puro: corre igual en TZ=UTC y TZ=AR.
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
  PORTAL_CLAIM_COOKIE,
  PORTAL_CLAIM_COOKIE_TTL_S,
  PORTAL_CLAIM_MAIL_TTL_S,
  PORTAL_CLAIM_TOKEN_MAX_LEN,
  makePortalClaimCookie,
  makePortalClaimMailToken,
  portalClaimClearCookieOptions,
  portalClaimCookieOptions,
  portalClaimCookieTtlS,
  verifyPortalClaimCookie,
  verifyPortalClaimMailToken,
} from "@/lib/portal-claim-token";
import { makeBookingManageCookie, signBookingManageToken } from "@/lib/booking-manage-token";
import { makePortalInviteToken, readPortalInviteToken } from "@/lib/portal-invite-token";
import { makePatientFileUploadToken } from "@/lib/patient-file-upload-token";

const LABEL = "kinesoft:portal-claim:v1";
const B = "cmb7k2x9a0001bk0123456789";
const P = "cmp7k2x9a0001pt0123456789";
const T = "cmt7k2x9a0001tn0123456789";
const IDS = { tenantId: T, patientId: P, bookingId: B };
const NOW = Date.UTC(2026, 10, 11, 15, 0, 0);
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const FAR = new Date(NOW + 20 * DAY);
const sec = (ms: number) => Math.floor(ms / 1000);

function macWith(payload: string, label: string, domain: string | null, key = over.key!): string {
  const k = createHmac("sha256", key).update(label).digest();
  return createHmac("sha256", k)
    .update(domain === null ? payload : `${domain}\0${payload}`)
    .digest("base64url");
}
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const forge = (o: unknown, domain: "cookie" | "mail") => `${b64(o)}.${macWith(b64(o), LABEL, domain)}`;
const cookie = (now: number = NOW) => makePortalClaimCookie({ ...IDS, now });
const mail = (scheduledFor = FAR, now: number = NOW) => makePortalClaimMailToken({ ...IDS, scheduledFor, now });
const flip = (tok: string) => tok.slice(0, -1) + (tok.at(-1) === "A" ? "B" : "A");
const bad = (reason: string) => ({ ok: false, reason });

beforeEach(() => {
  over.key = "service-key-A";
  spy.calls = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("[PP-KTOK11] cookie ks_claim (≤ 2 h)", () => {
  it("ida y vuelta: ata tenant, paciente y turno; exp = ahora + 2 h", () => {
    expect(verifyPortalClaimCookie(cookie(), { now: NOW })).toEqual({
      ok: true,
      claims: { ...IDS, exp: sec(NOW) + PORTAL_CLAIM_COOKIE_TTL_S },
    });
    expect(PORTAL_CLAIM_COOKIE_TTL_S).toBeLessThanOrEqual(2 * 3600);
  });
  it("borde: vale 1 s antes de las 2 h, vence en las 2 h", () => {
    expect(verifyPortalClaimCookie(cookie(), { now: NOW + PORTAL_CLAIM_COOKIE_TTL_S * 1000 - 1000 }).ok).toBe(true);
    expect(verifyPortalClaimCookie(cookie(), { now: NOW + PORTAL_CLAIM_COOKIE_TTL_S * 1000 })).toEqual(bad("expired"));
  });
  it("bien firmada con exp más allá de 2 h (nunca la emitimos) → malformed", () => {
    const o = { t: T, p: P, b: B, x: sec(NOW) + 3 * 3600 };
    expect(verifyPortalClaimCookie(forge(o, "cookie"), { now: NOW })).toEqual(bad("malformed"));
    expect(verifyPortalClaimCookie(forge({ ...o, x: sec(NOW) + 7200 }, "cookie"), { now: NOW }).ok).toBe(true);
  });
  it("opciones: ks_claim, httpOnly, Lax, path /, 2 h; Secure en producción; borrar con maxAge 0", () => {
    expect(PORTAL_CLAIM_COOKIE).toBe("ks_claim");
    expect(portalClaimCookieOptions()).toEqual({ httpOnly: true, secure: false, sameSite: "lax", path: "/", maxAge: 7200 });
    vi.stubEnv("NODE_ENV", "production");
    expect(portalClaimCookieOptions().secure).toBe(true);
    expect(portalClaimClearCookieOptions()).toEqual({ httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 0 });
  });
});

describe("[PP-KTOK12] token del mail (≤ 7 días y ≤ scheduledFor)", () => {
  it("turno lejano → exp = ahora + 7 días", () => {
    expect(verifyPortalClaimMailToken(mail(), { now: NOW })).toEqual({
      ok: true,
      claims: { ...IDS, exp: sec(NOW) + PORTAL_CLAIM_MAIL_TTL_S },
    });
    expect(PORTAL_CLAIM_MAIL_TTL_S).toBe(7 * 24 * 3600);
  });
  it("turno en 3 h → exp = scheduledFor; borde en el turno", () => {
    const soon = new Date(NOW + 3 * HOUR);
    const tok = mail(soon)!;
    expect(verifyPortalClaimMailToken(tok, { now: soon.getTime() - 1000 }).ok).toBe(true);
    expect(verifyPortalClaimMailToken(tok, { now: soon.getTime() })).toEqual(bad("expired"));
  });
  it("borde de 7 días", () => {
    const tok = mail()!;
    expect(verifyPortalClaimMailToken(tok, { now: NOW + PORTAL_CLAIM_MAIL_TTL_S * 1000 - 1000 }).ok).toBe(true);
    expect(verifyPortalClaimMailToken(tok, { now: NOW + PORTAL_CLAIM_MAIL_TTL_S * 1000 })).toEqual(bad("expired"));
  });
  it("turno ya empezado o pasado → no se emite (null)", () => {
    expect(mail(new Date(NOW))).toBeNull();
    expect(mail(new Date(NOW - HOUR))).toBeNull();
  });
  it("bookingScheduledFor: si el turno (ya reprogramado antes) llegó, vence aunque el exp no", () => {
    const tok = mail()!;
    const moved = new Date(NOW + 2 * HOUR);
    expect(verifyPortalClaimMailToken(tok, { now: NOW + HOUR, bookingScheduledFor: moved }).ok).toBe(true);
    expect(verifyPortalClaimMailToken(tok, { now: moved.getTime(), bookingScheduledFor: moved })).toEqual(bad("expired"));
  });
  it("bien firmado con exp más allá de 7 días → malformed", () => {
    const o = { t: T, p: P, b: B, x: sec(NOW) + PORTAL_CLAIM_MAIL_TTL_S + 3600 };
    expect(verifyPortalClaimMailToken(forge(o, "mail"), { now: NOW })).toEqual(bad("malformed"));
  });
});

describe("[PP-KTOK13] expected: el server ata la prueba a su contexto", () => {
  it("igual → ok; tenant, paciente o turno distinto → mismatch", () => {
    for (const verify of [
      (e: object) => verifyPortalClaimCookie(cookie(), { now: NOW, expected: e }),
      (e: object) => verifyPortalClaimMailToken(mail(), { now: NOW, expected: e }),
    ]) {
      expect(verify(IDS).ok).toBe(true);
      expect(verify({ tenantId: T }).ok).toBe(true);
      expect(verify({ tenantId: "cmt_otro" })).toEqual(bad("mismatch"));
      expect(verify({ patientId: "cmp_otro" })).toEqual(bad("mismatch"));
      expect(verify({ bookingId: "cmb_otro" })).toEqual(bad("mismatch"));
    }
  });
});

describe("[PP-KTOK14] tamper, firma y forma", () => {
  it("cambiar t, p, b o x con el MAC viejo → bad_mac", () => {
    for (const [tok, domain] of [[cookie(), "cookie"], [mail()!, "mail"]] as const) {
      const [pl, mac] = tok.split(".");
      const o = JSON.parse(Buffer.from(pl, "base64url").toString("utf8"));
      for (const f of [{ ...o, t: "cmt_otro" }, { ...o, p: "cmp_otro" }, { ...o, b: "cmb_otro" }, { ...o, x: o.x + 1 }]) {
        const r = domain === "cookie"
          ? verifyPortalClaimCookie(`${b64(f)}.${mac}`, { now: NOW })
          : verifyPortalClaimMailToken(`${b64(f)}.${mac}`, { now: NOW });
        expect(r).toEqual(bad("bad_mac"));
      }
    }
  });
  it("un byte del MAC alterado → bad_mac", () => {
    expect(verifyPortalClaimCookie(flip(cookie()), { now: NOW })).toEqual(bad("bad_mac"));
    expect(verifyPortalClaimMailToken(flip(mail()!), { now: NOW })).toEqual(bad("bad_mac"));
  });
  it("otra service key → bad_mac", () => {
    const c = cookie();
    const m = mail()!;
    over.key = "service-key-B";
    expect(verifyPortalClaimCookie(c, { now: NOW })).toEqual(bad("bad_mac"));
    expect(verifyPortalClaimMailToken(m, { now: NOW })).toEqual(bad("bad_mac"));
  });
  it("bien firmado con forma inválida → malformed", () => {
    const o = { t: T, p: P, b: B, x: sec(NOW) + 60 };
    for (const f of [{ ...o, t: "" }, { ...o, p: "a/b" }, { ...o, b: 3 }, { ...o, x: "x" }, { ...o, extra: true }, [T, P, B]]) {
      expect(verifyPortalClaimCookie(forge(f, "cookie"), { now: NOW })).toEqual(bad("malformed"));
    }
  });
  it("make rechaza ids inválidos", () => {
    expect(() => makePortalClaimCookie({ ...IDS, patientId: "", now: NOW })).toThrow();
    expect(() => makePortalClaimMailToken({ ...IDS, bookingId: "a;b", scheduledFor: FAR, now: NOW })).toThrow();
    expect(() => makePortalClaimCookie({ ...IDS, tenantId: "x".repeat(65), now: NOW })).toThrow();
  });
  it("vacío, basura, base64 inválido o más largo que el tope → malformed (nunca tira)", () => {
    for (const v of [null, undefined, "", "x", "a.b.c", ".", "abc.", ".abc"]) {
      expect(verifyPortalClaimCookie(v, { now: NOW })).toEqual(bad("malformed"));
      expect(verifyPortalClaimMailToken(v, { now: NOW })).toEqual(bad("malformed"));
    }
    expect(verifyPortalClaimCookie(`${"A".repeat(PORTAL_CLAIM_TOKEN_MAX_LEN)}.${"B".repeat(43)}`, { now: NOW })).toEqual(bad("malformed"));
    const weird = `${b64({ t: T, p: P, b: B, x: sec(NOW) + 60 })}!`;
    expect(verifyPortalClaimCookie(`${weird}.${macWith(weird, LABEL, "cookie")}`, { now: NOW })).toEqual(bad("malformed"));
    const notJson = Buffer.from("{nope").toString("base64url");
    expect(verifyPortalClaimCookie(`${notJson}.${macWith(notJson, LABEL, "cookie")}`, { now: NOW })).toEqual(bad("malformed"));
    expect(cookie().length).toBeLessThanOrEqual(PORTAL_CLAIM_TOKEN_MAX_LEN);
    expect(cookie()).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
  });
});

describe("[PP-KTOK15] etiquetas cruzadas", () => {
  it("la cookie no vale como token del mail, ni al revés", () => {
    expect(verifyPortalClaimMailToken(cookie(), { now: NOW })).toEqual(bad("bad_mac"));
    expect(verifyPortalClaimCookie(mail()!, { now: NOW })).toEqual(bad("bad_mac"));
  });
  it("un link o una cookie de gestión no valen como reclamo", () => {
    const tok = signBookingManageToken({ bookingId: B, patientId: P, tenantId: T, scheduledFor: FAR, now: NOW });
    const c = makeBookingManageCookie({ bookingId: B, patientId: P, tenantId: T, scheduledFor: FAR, now: NOW })!;
    for (const v of [tok, c.value]) {
      expect(verifyPortalClaimCookie(v, { now: NOW }).ok).toBe(false);
      expect(verifyPortalClaimMailToken(v, { now: NOW }).ok).toBe(false);
    }
  });
  it("el mismo payload firmado con otra etiqueta del repo, o sin dominio → bad_mac", () => {
    const pl = b64({ t: T, p: P, b: B, x: sec(NOW) + 60 });
    for (const [label, domain] of [
      ["kinesoft:booking-manage:v1", "link"],
      ["kinesoft:booking-manage:v1", "cookie"],
      ["kinesoft:portal-invite:v1", null],
      ["kinesoft:recovery-cookie:v1", null],
      [LABEL, null],
    ] as const) {
      expect(verifyPortalClaimCookie(`${pl}.${macWith(pl, label, domain)}`, { now: NOW })).toEqual(bad("bad_mac"));
      expect(verifyPortalClaimMailToken(`${pl}.${macWith(pl, label, domain)}`, { now: NOW })).toEqual(bad("bad_mac"));
    }
  });
  it("invitación y subida no valen como reclamo; el reclamo no vale como invitación", () => {
    for (const v of [
      makePortalInviteToken({ patientId: P, tenantId: T, email: "ana@example.com" }, NOW),
      makePatientFileUploadToken(
        { tenantId: T, patientId: P, fileId: "0123456789abcdef01234567", mime: "application/pdf", sizeBytes: 10, category: "REPORT", fileName: "a.pdf", userId: "u" },
        NOW,
      ),
    ]) {
      expect(verifyPortalClaimCookie(v, { now: NOW }).ok).toBe(false);
      expect(verifyPortalClaimMailToken(v, { now: NOW }).ok).toBe(false);
    }
    expect(readPortalInviteToken(cookie(), NOW)).toBeNull();
    expect(readPortalInviteToken(mail()!, NOW)).toBeNull();
  });
});

describe("[PP-KTOK16] comparación en tiempo constante", () => {
  it("el MAC se compara con timingSafeEqual", () => {
    const c = cookie();
    spy.calls = 0;
    expect(verifyPortalClaimCookie(c, { now: NOW }).ok).toBe(true);
    expect(spy.calls).toBe(1);
    expect(verifyPortalClaimCookie(flip(c), { now: NOW }).ok).toBe(false);
    expect(spy.calls).toBe(2);
  });
  it("no hay `===` sobre el MAC en el fuente", () => {
    const src = readFileSync("lib/portal-claim-token.ts", "utf8");
    expect(src).toMatch(/timingSafeEqual\(/);
    expect(src).not.toMatch(/(mac|got|expected|sig)\s*[!=]==\s*(mac|got|expected|sig|sign)/);
  });
});

// Bajo del revisor de W2 (default del orquestador): `ks_claim` no tiene que vivir más que el turno que la originó. Un
// turno a 30 min deja una cookie de 30 min (firma y `maxAge`), y un turno que ya pasó no deja cookie.
describe("[PP-W2F5] ks_claim recortada al turno: min(2 h, scheduledFor − ahora)", () => {
  it("el TTL y el `exp` firmado se recortan; con el turno lejos quedan en 2 h", () => {
    const ttl = portalClaimCookieTtlS;
    expect(ttl(new Date(NOW + 30 * 60_000), NOW)).toBe(30 * 60);
    expect(ttl(new Date(NOW + 5 * HOUR), NOW)).toBe(PORTAL_CLAIM_COOKIE_TTL_S);
    expect(ttl(new Date(NOW - 1000), NOW)).toBeLessThanOrEqual(0);
    const v = makePortalClaimCookie({ ...IDS, now: NOW, notAfter: new Date(NOW + 30 * 60_000) });
    expect(verifyPortalClaimCookie(v, { now: NOW + 29 * 60_000 }).ok).toBe(true);
    expect(verifyPortalClaimCookie(v, { now: NOW + 31 * 60_000 })).toEqual(bad("expired"));
    expect(portalClaimCookieOptions(30 * 60).maxAge).toBe(30 * 60);
    expect(portalClaimCookieOptions(10 * HOUR / 1000).maxAge).toBe(PORTAL_CLAIM_COOKIE_TTL_S);
    // Un turno que ya llegó no deja cookie: la función tira y el caller no la emite (mira el TTL antes).
    expect(() => makePortalClaimCookie({ ...IDS, now: NOW, notAfter: new Date(NOW) })).toThrow();
    expect(portalClaimCookieOptions().maxAge).toBe(PORTAL_CLAIM_COOKIE_TTL_S);
  });
});
