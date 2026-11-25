/**
 * GA · SIT-TK (corrida 6, W1a; C-SIT18, M42 `SupportThread.topic`). Símbolos REALES contra Postgres, en los dos roles
 * (`test:integration` = `kinesoft_app` con RLS; `:owner` = BYPASSRLS como prod). Se reemplaza solo el despacho del
 * mail y `next/headers` (integration-setup).
 *
 *   [GA-SIT-TK2] `/contacto?motivo=sitio-pro` (form público, `submitLead` / `submitLeadForm`): hilo LEAD con origen
 *                PRICING y tema SITE_PRO, asunto «Sitio PRO · …»; un tema con otro origen se descarta en silencio.
 *   [GA-SIT-TK3] Un hilo del consultorio con tema SITE_REQUEST (origen PLAN_CHANGE) pasa la policy de INSERT con
 *                `kinesoft_app` (`asApp` en una tx que se deshace: corre igual en los dos roles) y por `runWithRls` +
 *                `createThreadInTx`; un tema con un origen que no es el suyo se corta ANTES de escribir; el CHECK de M42
 *                rechaza un tema fuera del catálogo.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { submitLead, submitLeadForm } from "@/lib/leads";
import { runWithRls } from "@/lib/rls";
import { SupportThreadError, createThreadInTx } from "@/lib/support-threads-internal";
import { __setEmailTransportForTests, type SendEmailInput, type SendEmailResult } from "@/lib/email";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { asAnonymous } from "@/tests/helpers/actor";
import { asApp, attempt, inTx } from "@/tests/helpers/migration-sql";
import { createEphemeralTenant, ownerClient, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const MARK = `gasittk${Date.now().toString(36)}`;
const INBOX = "soporte-ga-sit-tk@test.local";

const mail = {
  sent: [] as SendEmailInput[],
  transport: async (i: SendEmailInput): Promise<SendEmailResult> => {
    mail.sent.push(i);
    return { ok: true, transport: "resend", providerId: `re_${mail.sent.length}` };
  },
};

describe.skipIf(!RUN)("[GA-SIT-TK] tema del ticket contra Postgres", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  const prevInbox = process.env.PLATFORM_INBOX_EMAIL;
  let n = 0;
  const email = () => `${MARK}-${++n}@test.local`;
  const lead = (over: Record<string, unknown> = {}) => ({
    name: "Ana Gómez",
    email: email(),
    clinicName: "Kine Sur",
    message: "Quiero un presupuesto del Sitio PRO con dominio propio.",
    website: "",
    startedAt: Date.now() - 8_000,
    ...over,
  });
  const threadOf = (leadEmail: string) =>
    db.supportThread.findFirstOrThrow({ where: { kind: "LEAD", leadEmail }, select: { kind: true, source: true, topic: true, subject: true, tenantId: true } });

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
  });

  afterAll(async () => {
    if (prevInbox === undefined) delete process.env.PLATFORM_INBOX_EMAIL;
    else process.env.PLATFORM_INBOX_EMAIL = prevInbox;
    __setEmailTransportForTests(null);
    if (db) {
      const rows = await db.supportThread.findMany({ where: { kind: "LEAD", leadEmail: { startsWith: MARK } }, select: { id: true } });
      const ids = rows.map((r) => r.id);
      await db.emailLog.deleteMany({ where: { entityId: { in: ids } } });
      await db.supportTicketNote.deleteMany({ where: { threadId: { in: ids } } });
      await db.supportMessage.deleteMany({ where: { threadId: { in: ids } } });
      await db.supportThread.deleteMany({ where: { id: { in: ids } } });
    }
    await A?.cleanup();
    await db?.$disconnect();
  });

  beforeEach(() => {
    process.env.PLATFORM_INBOX_EMAIL = INBOX;
    mail.sent.length = 0;
    __setEmailTransportForTests(mail.transport);
    __rateLimitInternals.reset();
    asAnonymous();
  });
  afterEach(() => __setEmailTransportForTests(null));

  it("[GA-SIT-TK2] motivo=sitio-pro → LEAD + PRICING + SITE_PRO, asunto y mail con «Sitio PRO»", async () => {
    const input = lead({ source: "PRICING", topic: "SITE_PRO" });
    expect(await submitLead(input)).toMatchObject({ ok: true, data: { received: true } });
    const t = await threadOf(input.email as string);
    expect(t).toEqual({ kind: "LEAD", source: "PRICING", topic: "SITE_PRO", subject: "Sitio PRO · Consulta de Ana Gómez · Kine Sur", tenantId: null });
    expect(mail.sent).toHaveLength(1);
    expect(JSON.stringify(mail.sent[0])).toContain("Sitio PRO");
  });

  it("[GA-SIT-TK2] el form sin JS (FormData) lleva el tema", async () => {
    const fd = new FormData();
    const e = email();
    for (const [k, v] of Object.entries({ name: "Beto", email: e, message: "Presupuesto", website: "", startedAt: String(Date.now() - 8_000), source: "PRICING", topic: "SITE_PRO" })) {
      fd.set(k, v);
    }
    expect(await submitLeadForm(null, fd)).toMatchObject({ ok: true, data: { received: true } });
    expect(await threadOf(e)).toMatchObject({ source: "PRICING", topic: "SITE_PRO" });
  });

  it("[GA-SIT-TK2] un tema con otro origen, uno de consultorio o basura: el ticket entra igual, SIN tema", async () => {
    const cases: Record<string, unknown>[] = [
      { source: "LANDING", topic: "SITE_PRO" },
      { source: "PRICING", topic: "SITE_REQUEST" },
      { source: "PRICING", topic: "<script>" },
      { topic: "SITE_PRO" },
    ];
    for (const c of cases) {
      const input = lead(c);
      expect(await submitLead(input), JSON.stringify(c)).toMatchObject({ ok: true, data: { received: true } });
      expect((await threadOf(input.email as string)).topic, JSON.stringify(c)).toBeNull();
    }
  });

  it("[GA-SIT-TK3] hilo TENANT con SITE_REQUEST: policy de INSERT con kinesoft_app (los dos roles)", async () => {
    await inTx(db, async (tx) => {
      await asApp(tx, A.tenantId);
      const t = await tx.supportThread.create({
        data: { kind: "TENANT", tenantId: A.tenantId, subject: "Pedido del Sitio · TK3", createdById: A.userId, status: "OPEN", source: "PLAN_CHANGE", topic: "SITE_REQUEST" },
        select: { topic: true, source: true },
      });
      expect(t).toEqual({ topic: "SITE_REQUEST", source: "PLAN_CHANGE" });
      // El CHECK de M42: fuera del catálogo, 23514.
      const bad = await attempt(tx, () =>
        tx.supportThread.create({
          data: { kind: "TENANT", tenantId: A.tenantId, subject: "x", createdById: A.userId, status: "OPEN", source: "PLAN_CHANGE", topic: "SITE_DEMO" },
        })
      );
      expect(bad.message).toMatch(/SupportThread_topic_check|23514/);
    });
  });

  it("[GA-SIT-TK3] createThreadInTx por runWithRls: SITE_REQUEST con PLAN_CHANGE se escribe; con otro origen se corta antes", async () => {
    const created = await runWithRls(A.tenantId, (tx) =>
      createThreadInTx(tx, {
        tenantId: A.tenantId,
        userId: A.userId,
        subject: "Pedido del Sitio · Quiero el Sitio",
        body: "Pago único, estilo Precisa.",
        now: new Date(),
        source: "PLAN_CHANGE",
        topic: "SITE_REQUEST",
      })
    );
    const row = await db.supportThread.findUniqueOrThrow({ where: { id: created.threadId }, select: { kind: true, source: true, topic: true, tenantId: true } });
    expect(row).toEqual({ kind: "TENANT", source: "PLAN_CHANGE", topic: "SITE_REQUEST", tenantId: A.tenantId });

    const before = await db.supportThread.count({ where: { tenantId: A.tenantId } });
    await expect(
      runWithRls(A.tenantId, (tx) =>
        createThreadInTx(tx, { tenantId: A.tenantId, userId: A.userId, subject: "x", body: "y", now: new Date(), source: "TENANT_SUPPORT", topic: "SITE_REQUEST" })
      )
    ).rejects.toBeInstanceOf(SupportThreadError);
    expect(await db.supportThread.count({ where: { tenantId: A.tenantId } })).toBe(before);

    // Sin tema: lo de siempre, topic NULL.
    const plain = await runWithRls(A.tenantId, (tx) =>
      createThreadInTx(tx, { tenantId: A.tenantId, userId: A.userId, subject: "Consulta", body: "Hola", now: new Date() })
    );
    expect((await db.supportThread.findUniqueOrThrow({ where: { id: plain.threadId }, select: { topic: true } })).topic).toBeNull();
  });
});
