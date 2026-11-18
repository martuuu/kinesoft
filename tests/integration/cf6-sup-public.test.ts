/**
 * [CF6-TOK-P1..P9] · CF6c W2 (SUP-PUB): la ruta pública del link de confirmación de la supresión,
 * `app/(legal)/privacidad/confirmar/{page.tsx,actions.ts}`. El núcleo (emitir, canjear, CAS, contador) es de SUP-TOK y ya
 * lo cierra `cf6-sup-confirm.test.ts` (`[CF6-TOK1..8]`); acá se prueba la PÁGINA real (render del server component) y la
 * SERVER ACTION real (`confirmErasure`) contra Postgres. Solo se mockea lo de afuera: `next/headers` (la IP del request),
 * el transporte del mail y Upstash apagado (el cupo es el de memoria, que `__rateLimitInternals.reset()` vacía).
 *
 * C-SUP2 (literal, rama EMAIL_LINK, la parte pública): «`GET /privacidad/confirmar?r=<id>&t=<token>` no escribe: muestra
 * «Confirmo que quiero suprimir mi cuenta y mis datos». El POST compara con `timingSafeEqual`, suma `confirmAttempts`
 * (10 → `CLOSED/not_confirmed`) y hace CAS `AWAITING → CONFIRMED` limpiando `confirmTokenHash`. La respuesta es idéntica
 * para token inválido, vencido o ya usado. La ruta lleva `Referrer-Policy: no-referrer` y `noindex`.» «Al confirmar se
 * escribe `UserSecurityEvent` `privacy.erasure.confirmed { via, requestId }`.»
 *
 *   [CF6-TOK-P1] el GET no cambia filas (ni el pedido ni eventos), muestra el texto literal con un form, y su HTML no
 *                depende de que el pedido exista (un previsualizador no aprende nada); parámetros rotos → el aviso de
 *                link inválido sin form. La página es dinámica, `noindex, nofollow` y `no-referrer` en la metadata.
 *   [CF6-TOK-P2] POST válido → CONFIRMED (`EMAIL_LINK`, hash NULL) + un `privacy.erasure.confirmed { via, requestId }`.
 *   [CF6-TOK-P3] vencido, ya usado, de otro pedido, inexistente y con forma rara → la MISMA respuesta; vencido, usado e
 *                inexistente con 0 cambios; el token de otro pedido no confirma ninguno de los dos (el pedido dueño del
 *                token queda intacto; el del `r` solo suma el intento, SUP-TOK-H2).
 *   [CF6-TOK-P4] 10 intentos fallidos por la action cierran el pedido (`CLOSED / not_confirmed`); el token bueno ya no sirve.
 *   [CF6-TOK-P5] dos POST simultáneos con el token bueno → uno confirma, el otro recibe la respuesta genérica; un evento.
 *   [CF6-TOK-P6] cupo por IP del POST (10 cada 10 min, molde `app/invite/[token]/accept-action.ts:62`): el 11.º no llega a
 *                la base (0 cambios, ni el intento); otra IP sigue pudiendo.
 *   [CF6-TOK-P7] la entrada pasa por zod `.strict()`: claves de más o tipos raros → la respuesta genérica, sin escribir.
 *   [CF6-TOK-P8] un error de la base (la fila tomada por otra tx más que el `lock_timeout` de 5 s) → «probá de nuevo»,
 *                NUNCA «link inválido»; el pedido sigue AWAITING y el mismo link confirma después.
 *   [CF6-TOK-P9] `next.config.mjs` manda `Referrer-Policy: no-referrer` y `X-Robots-Tag: noindex, nofollow` en
 *                `/privacidad/confirmar` (P0C-12: lo aplicó INT-W2 por handoff de SUP-PUB; nació `it.fails`).
 *
 * Contra Postgres en los 3 roles (`test:integration`, `:owner`, `:service`).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { PrismaClient } from "@prisma/client";

const hdr = vi.hoisted(() => ({ ip: "203.0.113.10" }));
vi.mock("next/headers", () => ({
  cookies: () => ({ get: () => undefined, getAll: () => [], set: () => {}, delete: () => {}, has: () => false }),
  headers: () => new Headers({ "x-request-id": "integration-test", "user-agent": "vitest", "x-forwarded-for": hdr.ip }),
}));

// Upstash apagado: el rate limit es el de memoria y `__rateLimitInternals.reset()` lo vacía entre tests.
vi.mock("@/lib/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/env")>();
  const env = new Proxy(actual.env, {
    get: (t, k: string) =>
      k === "UPSTASH_REDIS_REST_URL" || k === "UPSTASH_REDIS_REST_TOKEN" ? undefined : (t as Record<string, unknown>)[k],
  });
  return { ...actual, env };
});

import { __rateLimitInternals } from "@/lib/rate-limit";
import { ERASURE_CONFIRM_PUBLIC_COPY, issueErasureConfirmation } from "@/lib/patient-erasure-confirm-internal";
import { ERASURE_CONFIRM_MAX_ATTEMPTS, ERASURE_CONFIRM_TTL_MS } from "@/lib/patient-erasure-types";
import { __setEmailTransportForTests, type SendEmailInput, type SendEmailResult } from "@/lib/email";
import { ownerClient, uniqueSuffix } from "@/tests/helpers/tenant-factory";
import { cleanupErasureRequests } from "@/tests/helpers/erasure-cleanup";
import ConfirmErasurePage, * as pageModule from "@/app/(legal)/privacidad/confirmar/page";
import { confirmErasure } from "@/app/(legal)/privacidad/confirmar/actions";

const RUN = process.env.INTEGRATION === "1";

/** Registro a mano (no `vi.fn`: vitest 2.1.9 rompe con un fn que tira a través de un mock). */
const mail = {
  sent: [] as SendEmailInput[],
  transport: async (i: SendEmailInput): Promise<SendEmailResult> => {
    mail.sent.push(i);
    return { ok: true, transport: "resend", providerId: `re_${mail.sent.length}` };
  },
};

/** La respuesta única para todo lo que no confirma (C-SUP2). */
const INVALID = { status: "invalid", message: ERASURE_CONFIRM_PUBLIC_COPY.invalid } as const;
const CONFIRMED = { status: "confirmed", message: ERASURE_CONFIRM_PUBLIC_COPY.confirmed } as const;

/** Un token con la forma exacta (43 caracteres base64url canónicos) que no es el de ningún pedido. */
const FORGED = Buffer.alloc(32, 7).toString("base64url");

let ipSeq = 20;
const freshIp = () => `203.0.113.${ipSeq++}`;

describe.skipIf(!RUN)("[CF6-TOK-P] /privacidad/confirmar: página y action reales (C-SUP2, parte pública)", () => {
  let db: PrismaClient;
  const users: string[] = [];
  const threads: string[] = [];
  const requests: string[] = [];

  beforeAll(() => {
    db = ownerClient();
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
      await db.userProfile.deleteMany({ where: { id: { in: users } } });
    }
    await db.$disconnect();
  });

  beforeEach(() => {
    mail.sent.length = 0;
    __setEmailTransportForTests(mail.transport);
    __rateLimitInternals.reset();
    hdr.ip = freshIp();
  });

  afterEach(() => {
    __setEmailTransportForTests(null);
  });

  // ── fixtures (owner) ────────────────────────────────────────────────────────────────────────────────────────────

  /** Cuenta del portal + ticket LEAD de privacidad + pedido OPEN, como lo dejaría `linkPrivacyTicketAccount`. */
  async function pending() {
    const userId = `cf6pub-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id: userId, email: `${userId}@test.local`, fullName: "Persona Sintética" } });
    users.push(userId);
    const t = await db.supportThread.create({
      data: {
        kind: "LEAD",
        subject: "Privacidad · Pedido de supresión",
        leadName: "Persona sintética",
        leadEmail: `tipeado-${uniqueSuffix()}@example.test`,
        source: "PRIVACY",
      },
      select: { id: true },
    });
    threads.push(t.id);
    const r = await db.patientErasureRequest.create({ data: { threadId: t.id, userId }, select: { id: true } });
    requests.push(r.id);
    return { id: r.id, userId };
  }

  /** Pedido AWAITING con el link emitido por el núcleo real; el token sale del mail (la base no lo tiene). */
  async function issued(o: { now?: Date } = {}) {
    const p = await pending();
    const res = await issueErasureConfirmation({ requestId: p.id, now: o.now });
    expect(res.ok).toBe(true);
    const m = /[?&]r=([A-Za-z0-9_-]+)&t=([A-Za-z0-9_-]+)/.exec(mail.sent[mail.sent.length - 1].text);
    if (!m) throw new Error("el mail no trae el link");
    expect(m[1]).toBe(p.id);
    return { ...p, r: m[1], t: m[2] };
  }

  const row = (id: string) => db.patientErasureRequest.findUniqueOrThrow({ where: { id } });
  const events = (userId: string) =>
    db.userSecurityEvent.findMany({ where: { userId, kind: "privacy.erasure.confirmed" }, orderBy: { createdAt: "asc" } });
  const render = (searchParams: Record<string, string | string[] | undefined>) =>
    renderToStaticMarkup(ConfirmErasurePage({ searchParams }));
  const PROMPT = "Confirmo que quiero suprimir mi cuenta y mis datos";
  /** El texto visible de la página (sin etiquetas ni atributos). */
  const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

  // ── [CF6-TOK-P1] ─────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-TOK-P1] el GET no escribe: muestra el texto literal con un form y no consulta el pedido", async () => {
    const p = await issued();
    const before = await row(p.id);
    const html = render({ r: p.r, t: p.t });
    // Literal de C-SUP2, como el botón del form.
    expect(html).toContain(PROMPT);
    expect(html).toMatch(/<form[\s>]/);
    expect(html).toContain('type="submit"');
    // 0 cambios: la fila entera (también `updatedAt` y el contador) y ningún evento.
    expect(await row(p.id)).toEqual(before);
    expect(await events(p.userId)).toHaveLength(0);

    // El HTML no depende de que el pedido exista: un id inexistente con un token de forma válida se ve igual.
    const ghost = render({ r: `cf6pub-nada-${uniqueSuffix()}`, t: FORGED });
    expect(textOf(ghost)).toBe(textOf(html));

    // Parámetros rotos (sin `t`, `t` corto, repetidos, `r` con caracteres raros) → el aviso de link inválido, sin form.
    for (const sp of [{ r: p.r }, { r: p.r, t: "corto" }, { r: [p.r, p.r], t: p.t }, { r: "x y", t: p.t }, {}]) {
      const bad = render(sp as Record<string, string | string[]>);
      expect(bad, JSON.stringify(sp)).toContain(ERASURE_CONFIRM_PUBLIC_COPY.invalid);
      expect(bad).not.toContain(PROMPT);
      expect(bad).not.toMatch(/<form[\s>]/);
    }
    expect(await row(p.id)).toEqual(before);

    // Dinámica (lee `searchParams`), fuera de los buscadores y sin mandar la URL con el token como Referer.
    expect(pageModule.dynamic).toBe("force-dynamic");
    expect(pageModule.metadata.robots).toEqual({ index: false, follow: false });
    expect(pageModule.metadata.referrer).toBe("no-referrer");
  });

  // ── [CF6-TOK-P2] ─────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-TOK-P2] POST válido → CONFIRMED por EMAIL_LINK, hash limpio y `privacy.erasure.confirmed`", async () => {
    const p = await issued();
    expect(await confirmErasure({ r: p.r, t: p.t })).toEqual(CONFIRMED);
    const after = await row(p.id);
    expect(after).toMatchObject({ status: "CONFIRMED", identityVia: "EMAIL_LINK", confirmTokenHash: null, confirmAttempts: 1 });
    expect(after.confirmedAt).toBeInstanceOf(Date);
    const ev = await events(p.userId);
    expect(ev).toHaveLength(1);
    expect(ev[0].payload).toEqual({ via: "EMAIL_LINK", requestId: p.id });
  });

  // ── [CF6-TOK-P3] ─────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-TOK-P3] vencido, usado, ajeno, inexistente o con forma rara → la misma respuesta y ninguno confirma", async () => {
    // Vencido: emitido hace 73 h (vence a las 72).
    const old = await issued({ now: new Date(Date.now() - ERASURE_CONFIRM_TTL_MS - 3_600_000) });
    const oldBefore = await row(old.id);
    expect(await confirmErasure({ r: old.r, t: old.t })).toEqual(INVALID);
    expect(await row(old.id)).toEqual(oldBefore);

    // Ya usado: el segundo canje del mismo link.
    const used = await issued();
    expect(await confirmErasure({ r: used.r, t: used.t })).toEqual(CONFIRMED);
    const usedBefore = await row(used.id);
    expect(await confirmErasure({ r: used.r, t: used.t })).toEqual(INVALID);
    expect(await row(used.id)).toEqual(usedBefore);
    expect(await events(used.userId)).toHaveLength(1);

    // De otro pedido: el token de B con el `r` de A. No confirma ninguno; B (dueño del token) queda intacto y A solo
    // suma el intento (SUP-TOK-H2: un token ajeno contra un pedido vivo es un intento fallido de ESE pedido).
    const a = await issued();
    const b = await issued();
    const aBefore = await row(a.id);
    const bBefore = await row(b.id);
    expect(await confirmErasure({ r: a.r, t: b.t })).toEqual(INVALID);
    expect(await row(b.id)).toEqual(bBefore);
    const aAfter = await row(a.id);
    expect(aAfter).toMatchObject({ status: "AWAITING", confirmTokenHash: aBefore.confirmTokenHash, confirmedAt: null });
    expect(aAfter.confirmAttempts).toBe(aBefore.confirmAttempts + 1);
    expect(await events(a.userId)).toHaveLength(0);
    expect(await events(b.userId)).toHaveLength(0);

    // Inexistente (forma válida) y forma rara: la misma respuesta, sin tocar nada.
    expect(await confirmErasure({ r: `cf6pub-nada-${uniqueSuffix()}`, t: FORGED })).toEqual(INVALID);
    expect(await confirmErasure({ r: a.r, t: "no-es-un-token" })).toEqual(INVALID);
    expect(await confirmErasure({ r: "x y", t: a.t })).toEqual(INVALID);
    expect(await row(a.id)).toEqual(aAfter);
    expect(await row(b.id)).toEqual(bBefore);

    // Y el link bueno de A sigue sirviendo (los fallidos no lo gastaron).
    expect(await confirmErasure({ r: a.r, t: a.t })).toEqual(CONFIRMED);
  });

  // ── [CF6-TOK-P4] ─────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-TOK-P4] 10 intentos fallidos por la action cierran el pedido; después el link bueno no sirve", async () => {
    const p = await issued();
    for (let i = 0; i < ERASURE_CONFIRM_MAX_ATTEMPTS; i++) {
      expect(await confirmErasure({ r: p.r, t: FORGED })).toEqual(INVALID);
    }
    const closed = await row(p.id);
    expect(closed).toMatchObject({
      status: "CLOSED",
      closeReason: "not_confirmed",
      confirmTokenHash: null,
      confirmAttempts: ERASURE_CONFIRM_MAX_ATTEMPTS,
    });
    hdr.ip = freshIp(); // otra IP: lo que corta es el pedido cerrado, no el cupo
    expect(await confirmErasure({ r: p.r, t: p.t })).toEqual(INVALID);
    expect(await row(p.id)).toEqual(closed);
    expect(await events(p.userId)).toHaveLength(0);
  });

  // ── [CF6-TOK-P5] ─────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-TOK-P5] dos POST simultáneos con el link bueno → uno solo confirma", async () => {
    const p = await issued();
    const res = await Promise.all([confirmErasure({ r: p.r, t: p.t }), confirmErasure({ r: p.r, t: p.t })]);
    expect(res.filter((x) => x.status === "confirmed")).toHaveLength(1);
    expect(res.filter((x) => x.status === "invalid")).toEqual([INVALID]);
    expect((await row(p.id)).status).toBe("CONFIRMED");
    expect(await events(p.userId)).toHaveLength(1);
  });

  // ── [CF6-TOK-P6] ─────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-TOK-P6] cupo por IP: el 11.º POST en 10 min no llega a la base; otra IP sigue pudiendo", async () => {
    const p = await issued();
    const other = await issued();
    for (let i = 0; i < 10; i++) expect(await confirmErasure({ r: other.r, t: "x" })).toEqual(INVALID);
    const before = await row(p.id);
    const limited = await confirmErasure({ r: p.r, t: p.t });
    expect(limited.status).toBe("retry");
    expect(limited.message).toMatch(/^Demasiados intentos\. Probá de nuevo en \d+ s\.$/);
    // Ni confirmó ni contó el intento: el cupo corta antes de leer el pedido.
    expect(await row(p.id)).toEqual(before);
    hdr.ip = freshIp();
    expect(await confirmErasure({ r: p.r, t: p.t })).toEqual(CONFIRMED);
  });

  // ── [CF6-TOK-P7] ─────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-TOK-P7] zod `.strict()`: claves de más o tipos raros → la respuesta genérica, sin escribir", async () => {
    const p = await issued();
    const before = await row(p.id);
    const bad: unknown[] = [
      { r: p.r, t: p.t, requestId: p.id },
      { r: p.r, t: p.t, userId: p.userId },
      { r: p.r, t: [p.t] },
      { r: 1, t: p.t },
      { r: p.r },
      { r: p.r, t: `${p.t}${"A".repeat(200)}` },
      null,
      "r=x&t=y",
    ];
    for (const b of bad) {
      // `confirmErasure` es un endpoint POST: recibe lo que el atacante mande, no lo que dice su tipo.
      expect(await confirmErasure(b as { r: string; t: string }), JSON.stringify(b)).toEqual(INVALID);
    }
    expect(await row(p.id)).toEqual(before);
    expect(await events(p.userId)).toHaveLength(0);
  });

  // ── [CF6-TOK-P8] ─────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-TOK-P8] un error de la base → «probá de nuevo», no «link inválido»; el link sigue sirviendo", async () => {
    const p = await issued();
    const before = await row(p.id);
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    // Otra tx toma la fila del pedido más que el `lock_timeout` (5 s) del canje: el núcleo tira 55P03 (error de la base).
    const holder = db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "PatientErasureRequest" WHERE id = ${p.id} FOR UPDATE`;
        locked();
        await released;
      },
      { timeout: 25_000, maxWait: 5_000 }
    );
    await isLocked;
    let res: Awaited<ReturnType<typeof confirmErasure>>;
    try {
      res = await confirmErasure({ r: p.r, t: p.t });
    } finally {
      release();
      await holder;
    }
    expect(res.status).toBe("retry");
    expect(res.message).not.toBe(ERASURE_CONFIRM_PUBLIC_COPY.invalid);
    expect(res.message).toMatch(/Probá de nuevo/);
    expect(await row(p.id)).toEqual(before);
    expect(await confirmErasure({ r: p.r, t: p.t })).toEqual(CONFIRMED);
  }, 30_000);

  // ── [CF6-TOK-P9] ─────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * P0C-12: el header vive en `next.config.mjs` (archivo caliente de INT-W2; handoff SUP-PUB → INT-W2). Nació `it.fails`
   * en W2; INT-W2 lo dio vuelta al aplicar el bloque. Valor efectivo como lo resuelve Next 14 (por clave, gana la
   * última entrada que matchea: así `no-referrer` reemplaza a la global `strict-origin-when-cross-origin`), molde
   * `[PP-INT-W4-2]` de `tests/unit/pp-k-tok-booking-manage.test.ts`.
   */
  it("[CF6-TOK-P9] next.config: /privacidad/confirmar con no-referrer y X-Robots-Tag noindex (handoff a INT-W2)", async () => {
    type Rule = { source: string; headers: { key: string; value: string }[] };
    const effective = (rules: Rule[], path: string, key: string) => {
      const toRe = (src: string) =>
        new RegExp(`^${src.replace("/(.*)", "/.*").replace(/:[a-z]+\*/g, ".*").replace(/:[a-z]+/g, "[^/]+")}$`);
      let v: string | undefined;
      for (const r of rules) if (toRe(r.source).test(path)) v = r.headers.find((h) => h.key === key)?.value ?? v;
      return v;
    };
    vi.doMock("@sentry/nextjs/config", () => ({ withSentryConfig: (cfg: object) => cfg }));
    const mod = await import("../../next.config.mjs");
    const rules = await (mod.default as { headers: () => Promise<Rule[]> }).headers();
    expect(effective(rules, "/privacidad/confirmar", "Referrer-Policy")).toBe("no-referrer");
    expect(effective(rules, "/privacidad/confirmar", "X-Robots-Tag")).toBe("noindex, nofollow");
    // El resto de los legales sigue con la global y sin X-Robots-Tag (son indexables).
    for (const path of ["/privacidad", "/terminos"]) {
      expect(effective(rules, path, "Referrer-Policy"), path).toBe("strict-origin-when-cross-origin");
      expect(effective(rules, path, "X-Robots-Tag"), path).toBeUndefined();
    }
  });
});
