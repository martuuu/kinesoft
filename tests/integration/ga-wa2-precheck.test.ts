/**
 * GA · WA2 · W0a · sesión WA2-MIG (25-nov): los chequeos del precheck de M42c (`wip-20/ga-wa2-design.md` §B «M42c») contra el
 * Docker con M42c aplicada. Los «antes» se prueban DESHACIENDO M42c dentro de una tx con ROLLBACK (molde ga-c6-precheck); las
 * roturas del «después», también en ROLLBACK. Nada queda escrito.
 *   [GA-WA2-PRE3] `pre.M42c.absent` FAIL aplicada; deshecha, WARN si solo quedan los valores de enum (ADD VALUE va fuera de la
 *                 tx: un deploy caído los deja) y PASS sin ellos.
 *   [GA-WA2-PRE4] `pre.M42c.oldIndex` FAIL aplicada (el índice ya no está); deshecha, PASS; cae si el índice o el CHECK de temas
 *                 tienen otra definición.
 *   [GA-WA2-PRE5] `pre.M42c.fkTarget` PASS y cae sin el destino; `pre.M42c.liveAccounts` PASS y FAIL con 2 cuentas vivas en un
 *                 consultorio (lo que haría tirar el único nuevo con 23505).
 *   [GA-WA2-PRE6] `post.M42c.*` en PASS y cada uno cae con su rotura (índice viejo de vuelta, CHECK cambiado, FK en CASCADE, enum
 *                 renombrado, DEFAULT distinto, policy de escritura); `post.M15.*` y `post.M42.checks` acumulan M42c.
 *   [GA-WA2-PRE7] `--pre` local: M42c «ya aplicada» con sus gates en SKIP; forzado, ninguna consulta tira y lastMigration cae;
 *                 `--post` sin FAIL y con la lista exacta de `post.M42c.*`.
 *   [GA-WA2-PRE8] ningún detalle trae teléfonos, nombres, mails ni el texto de la respuesta automática (sin PHI).
 */
import path from "node:path";
import { Prisma, type PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inTx } from "@/tests/helpers/migration-sql";
import { addPractitioner, createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import {
  M42C_OLD_INDEX_DEF,
  m42ChecksCheck,
  m42cAbsentCheck,
  m42cChecksCheck,
  m42cColumnsCheck,
  m42cConsentsCheck,
  m42cEnumsCheck,
  m42cFkCheck,
  m42cFkTargetCheck,
  m42cIndexesCheck,
  m42cLiveAccountsCheck,
  m42cOldIndexCheck,
  m42cPhoneShapesCheck,
  m42cRlsCheck,
  m42cRowsCheck,
  PENDING_MIGRATIONS,
  runProdPrecheck,
} from "@/scripts/lib/prod-precheck-core";

const RUN = process.env.INTEGRATION === "1";
type Tx = Prisma.TransactionClient;
const MIGRATIONS_DIR = path.join(process.cwd(), "prisma", "migrations");
const PRECHECK = { mode: "pre", migrationsDir: MIGRATIONS_DIR, pgDumpVersion: "pg_dump (PostgreSQL) 17.2" } as const;

/** Deshace M42c dentro de la tx (salvo los valores de enum, que no se borran: `RENAME_ENUM` los saca del medio). */
const UNDO_M42C = [
  `ALTER TABLE "Tenant" DROP CONSTRAINT "Tenant_waConsentDefault_check", DROP COLUMN "waConsentDefault", DROP COLUMN "waConsentDefaultAt",
     DROP COLUMN "waConsentDefaultByUserId", DROP COLUMN "waConsentDefaultVersion"`,
  `ALTER TABLE "SupportThread" DROP CONSTRAINT "SupportThread_topic_check",
     ADD CONSTRAINT "SupportThread_topic_check" CHECK ("topic" IS NULL OR "topic" IN ('SITE_PRO','SITE_REQUEST'))`,
  `ALTER TABLE "WhatsAppMessage" DROP CONSTRAINT "WhatsAppMessage_cancel_refs_check"`,
  `CREATE UNIQUE INDEX "WhatsAppAccount_tenant_live_key" ON "WhatsAppAccount"("tenantId") WHERE "status" <> 'DISCONNECTED'`,
  `DROP INDEX "WhatsAppAccount_tenant_clinic_live_key"`,
  `DROP INDEX "WhatsAppAccount_tenant_practitioner_live_key"`,
  `DROP INDEX "WhatsAppAccount_practitionerId_idx"`,
  `ALTER TABLE "WhatsAppAccount" DROP CONSTRAINT "WhatsAppAccount_practitioner_tenant_fkey", DROP CONSTRAINT "WhatsAppAccount_autoReply_check",
     DROP COLUMN "practitionerId", DROP COLUMN "coexistence", DROP COLUMN "autoReplyMessage"`,
];
/** Los 4 valores nuevos, renombrados (el owner puede, en la tx): así `absent` los ve como «no existen». */
const RENAME_ENUM = ["WhatsAppTemplateKey", "WhatsAppMessageKind"].flatMap((t) => [
  `ALTER TYPE "${t}" RENAME VALUE 'BOOKING_CANCELLED' TO 'ZZ_BC_${t.length}'`,
  `ALTER TYPE "${t}" RENAME VALUE 'BOOKINGS_CANCELLED' TO 'ZZ_BSC_${t.length}'`,
]);

async function account(tx: Tx, tenantId: string, o: { practitionerId?: string | null; autoReplyMessage?: string | null; displayPhone?: string } = {}) {
  const id = `wa2p-acc-${uniqueSuffix()}`;
  const n = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  await tx.$executeRaw`
    INSERT INTO "WhatsAppAccount" (id, "tenantId", "practitionerId", mode, "wabaId", "phoneNumberId", "displayPhone", status, "setupStep",
      "autoReplyMessage", coexistence, "connectedByUserId", "connectedAt", "updatedAt")
    VALUES (${id}, ${tenantId}, ${o.practitionerId ?? null}, 'fake', ${`9${n}`}, ${`8${n}`}, ${o.displayPhone ?? null}, 'ACTIVE', 'DONE',
      ${o.autoReplyMessage ?? null}, true, 'test-user', now(), now())`;
  return id;
}

describe.skipIf(!RUN)("[GA-WA2-PRE] precheck de M42c", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let pA2: string;

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
    pA2 = (await addPractitioner(db, A)).practitionerId;
  }, 60_000);
  afterAll(async () => {
    await A?.cleanup();
    await db?.$disconnect();
  });

  const exec = async (tx: Tx, sqls: string[]) => {
    for (const s of sqls) await tx.$executeRawUnsafe(s);
  };

  it("[GA-WA2-PRE3] pre.M42c.absent FAIL aplicada; deshecha, WARN con solo los valores de enum y PASS sin ellos", async () => {
    const out = await inTx(db, async (tx) => {
      const applied = await m42cAbsentCheck(tx);
      await exec(tx, UNDO_M42C);
      const onlyEnums = await m42cAbsentCheck(tx);
      await exec(tx, RENAME_ENUM);
      return { applied, onlyEnums, undone: await m42cAbsentCheck(tx) };
    });
    expect(out.applied.status).toBe("FAIL");
    expect(out.applied.detail).toMatch(/^ya existen \(alguien los creó a mano o la migración quedó a medias\): columna Tenant\.waConsentDefault, /);
    expect(out.applied.detail).toMatch(/además: .*restricción WhatsAppAccount_practitioner_tenant_fkey.*índice WhatsAppAccount_tenant_clinic_live_key/);
    expect(out.onlyEnums.status).toBe("WARN");
    expect(out.onlyEnums.detail).toMatch(/WhatsAppMessageKind\.BOOKING_CANCELLED.*re-aplicar es seguro/);
    expect(out.undone).toEqual({ status: "PASS", detail: "ninguno de los 14 objetos ni los 4 valores de enum existe todavía" });
  });

  it("[GA-WA2-PRE4] pre.M42c.oldIndex FAIL aplicada; deshecha, PASS; cae si el índice o el CHECK de temas cambian", async () => {
    const out = await inTx(db, async (tx) => {
      const applied = await m42cOldIndexCheck(tx);
      await exec(tx, UNDO_M42C);
      const undone = await m42cOldIndexCheck(tx);
      await tx.$executeRawUnsafe(`ALTER TABLE "SupportThread" DROP CONSTRAINT "SupportThread_topic_check",
        ADD CONSTRAINT "SupportThread_topic_check" CHECK ("topic" IS NULL OR "topic" IN ('SITE_PRO','SITE_REQUEST','OTRO'))`);
      const otherTopic = await m42cOldIndexCheck(tx);
      await tx.$executeRawUnsafe(`DROP INDEX "WhatsAppAccount_tenant_live_key"`);
      await tx.$executeRawUnsafe(`CREATE UNIQUE INDEX "WhatsAppAccount_tenant_live_key" ON "WhatsAppAccount"("tenantId")`);
      return { applied, undone, otherTopic, noWhere: await m42cOldIndexCheck(tx) };
    });
    expect(out.applied).toEqual({
      status: "FAIL",
      detail: "WhatsAppAccount_tenant_live_key no existe: el DROP INDEX de M42c tiraría (y nada garantiza una cuenta viva por consultorio)",
    });
    expect(out.undone.status).toBe("PASS");
    expect(out.otherTopic.status).toBe("FAIL");
    expect(out.otherTopic.detail).toMatch(/^SupportThread_topic_check con otra definición \(≠ la de M42\)/);
    expect(out.noWhere.status).toBe("FAIL");
    expect(out.noWhere.detail).toMatch(/^WhatsAppAccount_tenant_live_key con otra definición/);
    expect(out.noWhere.detail).not.toContain(M42C_OLD_INDEX_DEF);
  });

  it("[GA-WA2-PRE5] fkTarget PASS (y cae sin el destino); liveAccounts PASS y FAIL con 2 cuentas vivas en un consultorio", async () => {
    const out = await inTx(db, async (tx) => {
      const fk = await m42cFkTargetCheck(tx);
      const live = await m42cLiveAccountsCheck(tx);
      // Con M42c aplicada se pueden tener 2 vivas (consultorio + profesional): ANTES de M42c eso es lo que el único nuevo rechaza.
      await account(tx, A.tenantId);
      await account(tx, A.tenantId, { practitionerId: pA2 });
      const two = await m42cLiveAccountsCheck(tx);
      // Es un índice único (no una constraint): CASCADE se lleva las FK compuestas que cuelgan de él (en ROLLBACK).
      await tx.$executeRawUnsafe(`DROP INDEX "Practitioner_id_tenantId_key" CASCADE`);
      return { fk, live, two, noTarget: await m42cFkTargetCheck(tx) };
    });
    expect(out.fk).toEqual({ status: "PASS", detail: "Practitioner_id_tenantId_key (id, tenantId) único y válido" });
    expect(out.live.status).toBe("PASS");
    expect(out.two).toEqual({ status: "FAIL", detail: `consultorios con más de una cuenta viva (el único nuevo daría 23505): ${A.tenantId} (2)` });
    expect(out.noTarget.status).toBe("FAIL");
  });

  it("[GA-WA2-PRE6] post.M42c.* PASS y cada uno cae con su rotura; post.M15.* y post.M42.checks acumulan M42c", async () => {
    const out = await inTx(db, async (tx) => {
      const ok = {
        columns: await m42cColumnsCheck(tx),
        indexes: await m42cIndexesCheck(tx),
        checks: await m42cChecksCheck(tx),
        fk: await m42cFkCheck(tx),
        enums: await m42cEnumsCheck(tx),
        rls: await m42cRlsCheck(tx),
        rows: await m42cRowsCheck(tx),
        m42: await m42ChecksCheck(tx, true),
        m42Old: await m42ChecksCheck(tx, false),
      };
      const sp = async (fn: () => Promise<unknown>, check: () => Promise<{ status: string; detail: string }>) => {
        await tx.$executeRawUnsafe(`SAVEPOINT brk`);
        await fn();
        const v = await check();
        await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT brk`);
        return v;
      };
      const broken = {
        oldIndexBack: await sp(
          () => tx.$executeRawUnsafe(`CREATE UNIQUE INDEX "WhatsAppAccount_tenant_live_key" ON "WhatsAppAccount"("tenantId") WHERE "status" <> 'DISCONNECTED'`),
          () => m42cIndexesCheck(tx)
        ),
        clinicNoWhere: await sp(async () => {
          await tx.$executeRawUnsafe(`DROP INDEX "WhatsAppAccount_tenant_clinic_live_key"`);
          await tx.$executeRawUnsafe(`CREATE UNIQUE INDEX "WhatsAppAccount_tenant_clinic_live_key" ON "WhatsAppAccount"("tenantId") WHERE "status" <> 'DISCONNECTED'`);
        }, () => m42cIndexesCheck(tx)),
        checkChanged: await sp(
          () => tx.$executeRawUnsafe(`ALTER TABLE "WhatsAppAccount" DROP CONSTRAINT "WhatsAppAccount_autoReply_check",
            ADD CONSTRAINT "WhatsAppAccount_autoReply_check" CHECK ("autoReplyMessage" IS NULL OR char_length("autoReplyMessage") <= 600)`),
          () => m42cChecksCheck(tx)
        ),
        extraCheck: await sp(
          () => tx.$executeRawUnsafe(`ALTER TABLE "WhatsAppMessage" ADD CONSTRAINT "WhatsAppMessage_extra_check" CHECK (attempts >= 0)`),
          () => m42cChecksCheck(tx)
        ),
        fkCascade: await sp(
          () => tx.$executeRawUnsafe(`ALTER TABLE "WhatsAppAccount" DROP CONSTRAINT "WhatsAppAccount_practitioner_tenant_fkey",
            ADD CONSTRAINT "WhatsAppAccount_practitioner_tenant_fkey" FOREIGN KEY ("practitionerId","tenantId") REFERENCES "Practitioner"("id","tenantId") ON DELETE CASCADE`),
          () => m42cFkCheck(tx)
        ),
        enumRenamed: await sp(() => exec(tx, RENAME_ENUM.slice(0, 1)), () => m42cEnumsCheck(tx)),
        defaultChanged: await sp(
          () => tx.$executeRawUnsafe(`ALTER TABLE "WhatsAppAccount" ALTER COLUMN coexistence SET DEFAULT true`),
          () => m42cColumnsCheck(tx)
        ),
        writePolicy: await sp(
          () => tx.$executeRawUnsafe(`CREATE POLICY "WhatsAppAccount_tenant_write" ON "WhatsAppAccount" FOR UPDATE USING ("tenantId" = app_current_tenant_id())`),
          () => m42cRlsCheck(tx)
        ),
      };
      return { ok, broken };
    });
    for (const [k, v] of Object.entries(out.ok)) if (k !== "m42Old") expect(v.status, `${k}: ${v.detail}`).toBe("PASS");
    expect(out.ok.indexes.detail).toMatch(/^8 índices válidos y exactos \(4 parciales con su WHERE: drift aceptado\); WhatsAppAccount_tenant_live_key ausente$/);
    // Sin la acumulación, `post.M42.checks` daría FAIL después de M42c (el CHECK de temas ya no es el de M42).
    expect(out.ok.m42Old.status).toBe("FAIL");
    expect(out.ok.m42Old.detail).toMatch(/SupportThread_topic_check/);
    expect(out.broken.oldIndexBack.status).toBe("FAIL");
    expect(out.broken.oldIndexBack.detail).toMatch(/índices de más: WhatsAppAccount_tenant_live_key/);
    expect(out.broken.clinicNoWhere).toEqual({ status: "FAIL", detail: "con otra definición (¿sin el WHERE?): WhatsAppAccount_tenant_clinic_live_key" });
    expect(out.broken.checkChanged.status).toBe("FAIL");
    expect(out.broken.checkChanged.detail).toMatch(/WhatsAppAccount_autoReply_check/);
    expect(out.broken.extraCheck.status).toBe("FAIL");
    expect(out.broken.fkCascade.status).toBe("FAIL");
    expect(out.broken.enumRenamed.status).toBe("FAIL");
    expect(out.broken.defaultChanged.status).toBe("FAIL");
    expect(out.broken.defaultChanged.detail).toMatch(/WhatsAppAccount\.coexistence: bool NO true/);
    expect(out.broken.writePolicy.status).toBe("FAIL");
  });

  it("[GA-WA2-PRE7] --pre local: M42c «ya aplicada» con sus gates en SKIP; forzado, ninguna consulta tira; --post sin FAIL", async () => {
    const pre = await runProdPrecheck({ ...PRECHECK, db });
    expect(pre.rows.find((r) => r.id === "pre.state.M42c")?.status).toBe("WARN");
    const gates = pre.rows.filter((r) => r.group === "M42c" && !r.id.startsWith("pre.state."));
    expect(gates.map((g) => g.id)).toEqual([
      "pre.M42c.absent", "pre.M42c.lastMigration", "pre.M42c.oldIndex", "pre.M42c.fkTarget", "pre.M42c.liveAccounts", "pre.M42c.consents", "pre.M42c.phoneShapes",
    ]);
    for (const g of gates) expect(g, g.id).toMatchObject({ status: "SKIP", detail: "M42c ya aplicada" });
    expect(pre.rows.find((r) => r.id === "pre.activity.locks")?.title).toMatch(/, UserProfile, WhatsAppAccount, WhatsAppMessage\)$/);

    const forced = await runProdPrecheck({ ...PRECHECK, db, evaluateApplied: true });
    expect(forced.rows.filter((r) => /la consulta falló/.test(r.detail))).toEqual([]);
    const f = Object.fromEntries(forced.rows.map((r) => [r.id, r]));
    const last = PENDING_MIGRATIONS[PENDING_MIGRATIONS.length - 1].name;
    expect(f["pre.M42c.lastMigration"].status).toBe("FAIL");
    expect(f["pre.M42c.lastMigration"].detail).toMatch(new RegExp(`^última = ${last} \\(≠ 20261125120000_ga_sesiones_revocadas\\)`));
    expect(f["pre.M42c.absent"].status).toBe("FAIL");
    expect(f["pre.M42c.oldIndex"].status).toBe("FAIL");
    for (const id of ["pre.M42c.fkTarget", "pre.M42c.liveAccounts", "pre.M42c.consents", "pre.M42c.phoneShapes"]) {
      expect(f[id].status, `${id}: ${f[id].detail}`).toBe("PASS");
    }

    const post = await runProdPrecheck({ ...PRECHECK, db, mode: "post" });
    const fails = post.rows.filter((r) => r.status === "FAIL");
    expect(fails, JSON.stringify(fails, null, 2)).toEqual([]);
    expect(post.rows.filter((r) => r.group === "M42c").map((r) => r.id)).toEqual([
      "post.M42c.columns", "post.M42c.indexes", "post.M42c.checks", "post.M42c.fk", "post.M42c.enums", "post.M42c.rls", "post.M42c.rows",
    ]);
    const p = Object.fromEntries(post.rows.map((r) => [r.id, r]));
    expect(p["post.M15.indexes"]).toMatchObject({ status: "PASS", title: "M15: 6 índices parciales (con los 2 de M42c en lugar del de consultorio)" });
    expect(p["post.M15.checks"]).toMatchObject({ status: "PASS", title: "M15: 13 CHECK en las tablas nuevas + Patient/Booking (+2 de M42c)" });
    expect(p["post.M42.checks"].status).toBe("PASS");
  });

  it("[GA-WA2-PRE8] ningún detalle trae teléfonos, nombres, mails ni el texto de la respuesta automática", async () => {
    const names = await db.userProfile.findUnique({ where: { id: A.userId }, select: { email: true, fullName: true } });
    const PHONE_RAW = "011 4567-8910";
    const PHONE_E164 = "+5491145678910";
    const REPLY = "Texto libre de la respuesta automática";
    const out = await inTx(db, async (tx) => {
      await tx.$executeRawUnsafe(`UPDATE "Tenant" SET phone = $1, whatsapp = $2 WHERE id = $3`, PHONE_RAW, PHONE_E164, A.tenantId);
      await tx.$executeRawUnsafe(`UPDATE "Practitioner" SET "contactWhatsapp" = $1 WHERE id = $2`, PHONE_E164, A.practitionerId);
      await account(tx, A.tenantId, { autoReplyMessage: REPLY, displayPhone: PHONE_E164 });
      const details: string[] = [];
      for (const fn of [m42cPhoneShapesCheck, m42cConsentsCheck, m42cRowsCheck, m42cLiveAccountsCheck, m42cColumnsCheck]) details.push((await fn(tx)).detail);
      return { details };
    });
    const shapes = out.details[0];
    expect(shapes).toMatch(/Tenant\.phone: \d+ cel · \d+ otro E\.164 · \d+ vacío · [1-9]\d* crudo/);
    expect(shapes).toMatch(/Tenant\.whatsapp: [1-9]\d* cel/);
    const all = out.details.join("\n");
    for (const s of [PHONE_RAW, PHONE_E164, "45678910", REPLY, names?.email ?? "@", names?.fullName ?? "Kine"]) expect(all, s).not.toContain(s);
  });
});
