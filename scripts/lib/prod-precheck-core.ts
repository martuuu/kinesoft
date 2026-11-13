/**
 * INF-S · núcleo de `scripts/prod-precheck.ts` (plan §26.7, decisión 1 de Martin del 22-oct): prechecks y postchecks
 * de SOLO LECTURA del día del push. Nació para las 7 de T3..PV (M12 → M14 → M18 → M17 → M15 → M16 → M19); desde el
 * reset de prod (29/30-oct) esas 7 ya están aplicadas allá, M20 (CF) y M21 (CF2) se aplicaron el 02-nov con el push de
 * `c288e5d`, M22..M24 (CF3 + CF3b) con el push de CF3 (05-nov), y las pendientes son **M25** (CF4,
 * `cf4_version_servicios_avisos`, 09-nov, sin push todavía), **M26** (CF5, `cf5_cobros_imputacion`, 10-nov), **M27**
 * (PP, `pp_portal_paciente`, 11-nov), **M28** (PP, `pp_cobro_plan`, 11-nov), **M30** (BC1, `bc_import_pacientes`,
 * 12-nov; M29 reservada) y **M31** (F1, `bc_ejercicios`, 13-nov): el `--pre` exige que M12..M24 estén PRESENTES
 * (aplicadas con su checksum y con sus objetos) y corre los prechecks de M25, M26, M27, M28, M30 y M31 (cada uno se
 * saltea si su migración ya está aplicada); el `--post` verifica las 18 objeto por objeto.
 *
 * Por qué existe: hasta T5 cada migración tenía su bloque de SQL suelto en el RUNBOOK y Martin lo copiaba a mano en el
 * SQL editor de Supabase, uno por uno, comparando a ojo contra el comentario («-- 0 filas», «-- = el md5 de M9»). Con
 * seis migraciones juntas eso son ~60 queries y un error de lectura deja pasar justo lo que el precheck tenía que frenar
 * (el md5 de `clinical_note_guard` que M14 reemplaza línea por línea, un `mpCheckoutPreferenceId` que rompería el CHECK
 * nuevo de M16, una tx larga sobre `Booking` que hace caer el deploy por `lock_timeout`). Acá cada query trae su
 * veredicto (PASS / WARN / FAIL / SKIP) y el script sale con código ≠ 0 si hay un FAIL.
 *
 * Reglas:
 *  - UNA transacción `READ ONLY` (`withReadOnlyTx`): Postgres rechaza cualquier write, aunque una query de acá
 *    estuviera mal escrita. Cada chequeo va en su SAVEPOINT: un error de una consulta (permiso de `pg_stat_activity`,
 *    un objeto que no existe) marca ESA fila en FAIL y el resto sigue, en vez de abortar la tx entera.
 *  - Nunca `'"X"'::regclass` (tira si no existe y aborta): siempre `to_regclass`.
 *  - No imprime valores secretos: conteos, nombres de objetos, ids, versiones y el NOMBRE del rol. Ni la URL, ni
 *    passwords, ni texto de queries ajenas (`pg_stat_activity.query` puede traer PHI de un INSERT de paciente).
 *  - Los valores esperados salen del RUNBOOK (M12, M14, M18) y de la verificación local de MIG (M17, M15, M16, ver
 *    `wip-20/t6t7-handoffs.md`). Si el código real cambia un objeto, cambia acá también: el test de integración
 *    (`tests/integration/inf-prod-precheck.test.ts`) corre `--post` contra el Docker y exige PASS en todo.
 *
 * Sin `server-only` y con imports relativos: lo corre `tsx` fuera de Next (mismo criterio que `lib/tenant-bootstrap.ts`).
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Prisma, PrismaClient } from "@prisma/client";

export type CheckStatus = "PASS" | "WARN" | "FAIL" | "SKIP";
export type CheckRow = { id: string; group: string; title: string; status: CheckStatus; detail: string };
/**
 * `roles` (CF4 OPS, plan §31.6): solo los chequeos de roles de base (`rolesChecks`), sin migraciones: es el paso 1 y
 * el 4 del cambio a `kinesoft_app` / `kinesoft_service` (DEPLOYMENT §1), antes y después de `roles.supabase.sql`.
 */
export type PrecheckMode = "pre" | "post" | "roles";

/**
 * Las 7 de T3..PV, en el orden en que `migrate deploy` las aplicó (timestamp). `sha256` = el checksum que Prisma
 * guarda en `_prisma_migrations` (sha256 del `migration.sql`): RUNBOOK para M12/M14/M18, handoff de MIG para el resto.
 * CF (30-oct): YA APLICADAS en prod (reset del 29/30-oct, las 47 del repo). Siguen acá porque su checksum y sus objetos
 * son contrato: el `--pre` las exige presentes y el `--post` las re-verifica.
 * CF3 (04-nov): M20 y M21 también (push de CF2 del 02-nov, `c288e5d`); sus prechecks de «no existe» y de Booking se
 * borraron (ya no hay nada que aplicar: con M20/M21 exigidas, un «pendiente» es FAIL de `pre.state.*`).
 * CF4 (09-nov): M22, M23 y M24 también (push de CF3 + CF3b del 05-nov); sus `pre.M2x.absent` se borraron por lo mismo.
 * `pre.M22.reservedSlugs` queda: no mira la migración sino si algún consultorio quedó con un slug que la app ya
 * reserva (su sede y su turnero no se verían), y eso sigue siendo cierto después del push.
 */
export const APPLIED_MIGRATIONS = [
  { key: "M12", name: "20261020120000_agenda_secretaria_config", sha256: "a0849c4d28c7154acb3b9a0cf47075bbbde608161d32d126d7ae9d85f9fd7485" },
  { key: "M14", name: "20261021120000_fichas_clinicas", sha256: "f7b12bab45002308751095ee12deb717c4f375ad39e9a3e8470f16afbe4967c9" },
  { key: "M18", name: "20261022120000_turnero_cobros_mp", sha256: "0ffc0c9157d5d9df71770f6d62019a6c916f673db7529eceaa00768d5c88006e" },
  { key: "M17", name: "20261023120000_reception_displays", sha256: "af7426dc3334f6aaa2fb1a9529d4acefc2e27b57f586212f2fffadd52748f430" },
  { key: "M15", name: "20261024120000_whatsapp_messaging", sha256: "e8637727af84b64b38c303be5dc0d762006baa402fdcd989bace81674471cf0d" },
  { key: "M16", name: "20261025120000_saas_mp_subscriptions", sha256: "b235454f0ceceef95394d752f1fe879ec2ec0baf6b7f052ae3e253e47f207798" },
  // PV (27-oct): tickets de Plataforma. Sumada a la misma tanda porque va en el mismo push (decisión de Martin).
  { key: "M19", name: "20261027120000_support_tickets", sha256: "7ac440677f5f80098b6245f1de70b556cc7ea9d4aeeb923b2c6eb9825803f7a2" },
  { key: "M20", name: "20261030120000_cf_agenda_rules", sha256: "e5d84eec9eba6f11ed6181fc0e18e34b5d220a637808906d445381207ea5b032" },
  { key: "M21", name: "20261102120000_cf2_profesional_caja", sha256: "48aee329bf97404613044f0ce239e1186ca88f21eae16943448091c8130e588b" },
  // CF3 + CF3b (push del 05-nov): las tres en el mismo `db:prod:deploy`.
  { key: "M22", name: "20261104120000_cf3_precios_sede", sha256: "82ac0f6fdc7d8998264720f1b0347b4a69c77a5dcb4c995032f2bd557fb2c238" },
  { key: "M23", name: "20261105120000_cf3_co_titular", sha256: "35ddd0dc4e658a72bdf1a4f617f93f367e492edde6ce6067e9e765eb2c41efa6" },
  { key: "M24", name: "20261105130000_cf3_practitioner_photo", sha256: "cbb3d8383ff96e0d1afdf8c957aa3bded28fc8ba2cfb0d11f73b7fbb6ffd0e30" },
] as const;
/** La última que el `--pre` de esta salida espera aplicada en prod (`pre.M25.lastMigration`). */
export const LAST_APPLIED_BEFORE_PENDING = "20261105130000_cf3_practitioner_photo";
/**
 * Las pendientes en prod de esta salida, en orden de aplicación. sha256 verificado en local (`migrate deploy` sobre el
 * Docker; = `_prisma_migrations.checksum`).
 *  - M25 (CF4, 09-nov, versión de Service y avisos por persona): si CF4 se pushea antes que CF5, va sola en su
 *    `db:prod:deploy` y acá queda «ya aplicada».
 *  - M26 (CF5, 10-nov, imputación de cobros online + `slot_blocked`): MIG de CF5. Si M25 sigue pendiente, las dos van en
 *    el mismo `db:prod:deploy` (M25 primero, por timestamp).
 *  - M27 (PP, 11-nov, portal del paciente): MIG de PP-W0a. Las que sigan pendientes antes que ella van en el mismo
 *    `db:prod:deploy`, en orden (M25 → M26 → M27).
 *  - M28 (PP, 11-nov, cobro por plan): MIG2 de PP-W0b. Va en el mismo push de PP, después de M27 (M25 → M26 → M27 →
 *    M28). M29 queda reservada (reintegro parcial del plan) y el Bloque C arranca en M30.
 *  - M30 (BC1, 12-nov, importar pacientes): IMP-MIG de BC1-W0, rama `dev-bloque-c`. Si develop (M25..M28) se pushea
 *    antes, va sola en su `db:prod:deploy`; si no, después de M28 en el mismo (M25 → … → M28 → M30).
 *  - M31 (F1, 13-nov, ejercicios con imágenes y link público): EJ-MIG de F1-W0, rama `dev-bloque-c`. Después de M30, en
 *    el mismo `db:prod:deploy` que las que sigan pendientes (… → M30 → M31).
 */
export const PENDING_MIGRATIONS = [
  { key: "M25", name: "20261109120000_cf4_version_servicios_avisos", sha256: "b1e8d1d3059ec89e75cc4cfe8a766bbea9d552b244aad3dfec01f924ef620fb2" },
  { key: "M26", name: "20261110120000_cf5_cobros_imputacion", sha256: "2a797e448d1fb555cf0a6c7f8b9580c57d4a7574e5debfcd8f78c8a0016383fa" },
  { key: "M27", name: "20261111120000_pp_portal_paciente", sha256: "a2955502a41326a60c4becf2c15d5a51ff8a940657adde8d013ff7111ca27316" },
  { key: "M28", name: "20261111130000_pp_cobro_plan", sha256: "fc1c278d7b00bb62404abb0451be813573be1c3beaf00ecea0c307100f080f60" },
  { key: "M30", name: "20261112120000_bc_import_pacientes", sha256: "6f7b849b1bac16eaadc7943490298149f815e30950dae85bf95113f76a533210" },
  { key: "M31", name: "20261113120000_bc_ejercicios", sha256: "36b002291205aaeed98adc36729acd88446576cdde8511ff760a84e32a5fe8c0" },
] as const;
/** Todas las que el precheck conoce, en orden de aplicación (checksums del --pre/--post y orden de la tabla impresa). */
export const TRACKED_MIGRATIONS = [...APPLIED_MIGRATIONS, ...PENDING_MIGRATIONS] as const;
type MigKey = (typeof TRACKED_MIGRATIONS)[number]["key"];
type AppliedKey = (typeof APPLIED_MIGRATIONS)[number]["key"];
type PendingKey = (typeof PENDING_MIGRATIONS)[number]["key"];

/** md5(prosrc) esperados después del deploy. `clinical_note_guard` = el de M14 (RUNBOOK «M14 en prod»). */
export const EXPECTED_MD5 = {
  clinical_note_guard: "d0164760670b55036a575042e945adcf",
  patient_document_guard: "677758023a72e44e21c8af18aa2c952b",
  // PP M28: las dos funciones de OnlineCharge reemplazadas OTRA vez con CREATE OR REPLACE (guard de M26 + "programId";
  // la seña sale de booking_online_deposit_total, que suma las asignaciones del plan). md5 del Docker local tras
  // `migrate deploy` (11-nov). Las de M26 quedan en `M26_MD5` para el `pre.M28.md5` (y las de M18 en `M18_MD5`).
  online_charge_guard: "ddcd83cd52ae33d928347750557def83",
  online_charge_sync_booking: "e5e6d1b006f420cbf53121e995bc0806",
  // PP M28: «lo cobrado de antemano» del turno (una sola fórmula), su escritura, y el guard + la sincronía de la asignación.
  booking_online_deposit_total: "40aac19d9ccfab7cd393c97b71bd7a4c",
  booking_resync_online_deposit: "ce09ea3b6d9dede7cbd65be4cf2b5551",
  online_charge_allocation_guard: "920b47025ffda766d43a00e954cc4588",
  online_charge_allocation_sync_booking: "1e85d39d65ea4c14a4bde6feaa93e82e",
  saas_adjustment_guard: "fd8790f4959e9f56ea743dead6bb6d2b",
  // CF2 M21: trigger de solo cierre del reparto (md5 del Docker local tras `migrate deploy`).
  practitioner_revenue_share_guard: "dceb9da5179967d39f6b6b0132e96f7a",
  // CF3b M23: la base estampa UserProfile.licenseUpdatedAt (md5 del Docker local tras `migrate deploy`).
  user_profile_license_stamp: "112d2ddbe23470c7762896c6987f721f",
  // PP M27: guard de los ejercicios compartidos con el paciente (md5 del Docker local tras `migrate deploy`, 11-nov).
  patient_exercise_share_guard: "3ad298a29db9125dbc126a950df19d1e",
  // PP M27 (D-PP-20 en la base): DELETE directo rechazado en perfil, domicilios, compartidos y pedidos; pasan las cascadas.
  pp_no_hard_delete: "cb3b6ac325a83c73be10b128643e9389",
  // BC1 M30: DNI normalizado (IMMUTABLE, índice de expresión), guard de la marca/motivo y auto-asignación al primer turno
  // (md5 del Docker local tras `migrate deploy`, 12-nov).
  patient_dni_norm: "9fbb7726e3a6f9a86d859db9d3aaeea6",
  patient_import_guard: "e6d7046cff01d93755eca003b95a46c6",
  booking_import_autoassign: "bd59bfc8a42c1d0fbb6dc305f36e048f",
} as const;

/**
 * md5(prosrc) de las funciones de M18 que M26 reemplaza (los que había en `EXPECTED_MD5` hasta CF4). El `pre.M26.md5`
 * exige estos en prod ANTES del deploy: si alguien las parchó a mano, el `CREATE OR REPLACE` de M26 pisaría ese parche
 * sin que nadie lo vea.
 */
export const M18_MD5 = {
  online_charge_guard: "202110977dac927eb5957aa67f3de345",
  online_charge_sync_booking: "f98cc831211d6d5aa559900d3b82bccc",
} as const;

/**
 * md5(prosrc) de las funciones de M26 que M28 reemplaza (los de `EXPECTED_MD5` hasta PP-W0a). El `pre.M28.md5` los exige
 * en prod antes del deploy si M26 ya está aplicada (si M26 va en el mismo deploy, exige los de M18): un parche a mano lo
 * pisaría el CREATE OR REPLACE de M28 sin que nadie lo vea.
 */
export const M26_MD5 = {
  online_charge_guard: "75f2a64ac6a42cda92de5c9ddd71af9f",
  online_charge_sync_booking: "e9ef8ace78937504923b8414b19ee0cc",
} as const;

export type PrecheckOptions = {
  /** Conexión owner (DIRECT_URL): con BYPASSRLS, si no los conteos de tablas con RLS darían 0 falsos. */
  db: PrismaClient;
  mode: PrecheckMode;
  /** `prisma/migrations` del repo (lo que el deploy va a aplicar). */
  migrationsDir: string;
  /** Salida de `pg_dump --version` local (la de `db:prod:backup`); null = no está en el PATH. */
  pgDumpVersion: string | null;
  /** `--post`: el relfilenode de `Booking` que anotó el `--pre` (ni M18 ni M26 tienen que reescribir la tabla). */
  bookingRelfilenode?: number | null;
  /**
   * Solo tests: corre los prechecks de `--pre` de las PENDIENTES (M25, M26) aunque ya estén aplicadas. En el Docker
   * están aplicadas y sin esto su SQL no se ejecutaría nunca antes del día del push (el «no existe» da FAIL, que es lo
   * esperado; lo que se valida es que ninguna consulta tire).
   */
  evaluateApplied?: boolean;
};
export type PrecheckResult = { mode: PrecheckMode; rows: CheckRow[]; failed: boolean };

type Tx = Prisma.TransactionClient;
type Verdict = { status: CheckStatus; detail: string };

/**
 * Corre `fn` en una tx READ ONLY con timeouts cortos. `SET TRANSACTION READ ONLY` es la primera sentencia de la tx
 * (Postgres lo exige antes de cualquier query). El `lock_timeout` evita que el precheck MISMO se quede esperando un
 * lock de un deploy en curso: un precheck colgado es peor que uno que falla.
 */
export async function withReadOnlyTx<T>(db: PrismaClient, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(`SET TRANSACTION READ ONLY`);
      await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '20s'`);
      await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '3s'`);
      return fn(tx);
    },
    { maxWait: 15_000, timeout: 180_000 }
  );
}

// ─── helpers de consulta ────────────────────────────────────────────────────

function num(v: unknown): number {
  return typeof v === "bigint" ? Number(v) : Number(v ?? 0);
}

async function rows<T = Record<string, unknown>>(tx: Tx, sql: string, ...params: unknown[]): Promise<T[]> {
  return tx.$queryRawUnsafe<T[]>(sql, ...params);
}

async function scalar(tx: Tx, sql: string, ...params: unknown[]): Promise<number> {
  const r = await rows<{ n: unknown }>(tx, sql, ...params);
  return num(r[0]?.n);
}

const pass = (detail: string): Verdict => ({ status: "PASS", detail });
const warn = (detail: string): Verdict => ({ status: "WARN", detail });
const fail = (detail: string): Verdict => ({ status: "FAIL", detail });
const skip = (detail: string): Verdict => ({ status: "SKIP", detail });

/** Varios sub-chequeos en una fila: el primero que no da PASS manda; si todos pasan, se suman los detalles. */
async function allOf(...steps: (() => Promise<Verdict>)[]): Promise<Verdict> {
  const details: string[] = [];
  for (const step of steps) {
    const v = await step();
    if (v.status !== "PASS") return v;
    details.push(v.detail);
  }
  return pass(details.join(" · "));
}

function list(xs: readonly string[], max = 12): string {
  if (xs.length === 0) return "—";
  return xs.length <= max ? xs.join(", ") : `${xs.slice(0, max).join(", ")} … (+${xs.length - max})`;
}

/** Primera línea del error de Postgres, sin la query (Prisma la repite con parámetros). */
function errLine(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  const db = /(?:Code: `\w+`\. )?Message: `([^`]+)`/.exec(m);
  return (db?.[1] ?? m).split("\n").map((s) => s.trim()).filter(Boolean).slice(-1)[0]?.slice(0, 200) ?? "error";
}

class Collector {
  readonly rows: CheckRow[] = [];
  constructor(private tx: Tx) {}
  /** Un chequeo = un SAVEPOINT: si la consulta tira, la fila queda en FAIL y la tx sigue viva. */
  async check(id: string, group: string, title: string, fn: () => Promise<Verdict>): Promise<void> {
    await this.tx.$executeRawUnsafe(`SAVEPOINT inf_s_check`);
    try {
      const v = await fn();
      await this.tx.$executeRawUnsafe(`RELEASE SAVEPOINT inf_s_check`);
      this.rows.push({ id, group, title, ...v });
    } catch (e) {
      await this.tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT inf_s_check`);
      this.rows.push({ id, group, title, status: "FAIL", detail: `la consulta falló: ${errLine(e)}` });
    }
  }
  add(id: string, group: string, title: string, v: Verdict): void {
    this.rows.push({ id, group, title, ...v });
  }
}

/** Tablas de `public` que existen, de la lista. */
async function existingTables(tx: Tx, names: readonly string[]): Promise<string[]> {
  const r = await rows<{ n: string }>(
    tx,
    `SELECT n FROM unnest($1::text[]) AS n WHERE to_regclass('public.' || quote_ident(n)) IS NOT NULL ORDER BY n`,
    names
  );
  return r.map((x) => x.n);
}
async function existingTypes(tx: Tx, names: readonly string[]): Promise<string[]> {
  const r = await rows<{ n: string }>(
    tx,
    `SELECT t.typname AS n FROM pg_type t JOIN pg_namespace s ON s.oid = t.typnamespace
      WHERE s.nspname = 'public' AND t.typname = ANY($1::text[]) ORDER BY 1`,
    names
  );
  return r.map((x) => x.n);
}
/** «Tabla.columna» existentes de la lista. */
async function existingColumns(tx: Tx, pairs: readonly string[]): Promise<string[]> {
  const r = await rows<{ n: string }>(
    tx,
    `SELECT table_name || '.' || column_name AS n FROM information_schema.columns
      WHERE table_schema = 'public' AND (table_name || '.' || column_name) = ANY($1::text[]) ORDER BY 1`,
    pairs
  );
  return r.map((x) => x.n);
}
async function existingProcs(tx: Tx, names: readonly string[]): Promise<string[]> {
  const r = await rows<{ n: string }>(
    tx,
    `SELECT DISTINCT p.proname AS n FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace
      WHERE s.nspname = 'public' AND p.proname = ANY($1::text[]) ORDER BY 1`,
    names
  );
  return r.map((x) => x.n);
}
async function md5Of(tx: Tx, proname: string): Promise<string[]> {
  const r = await rows<{ m: string }>(
    tx,
    `SELECT md5(p.prosrc) AS m FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace
      WHERE s.nspname = 'public' AND p.proname = $1`,
    proname
  );
  return r.map((x) => x.m);
}

/** Nada de esto existe todavía (precheck de «objetos inexistentes»). */
async function absent(
  tx: Tx,
  o: { tables?: readonly string[]; types?: readonly string[]; columns?: readonly string[]; procs?: readonly string[] }
): Promise<Verdict> {
  const found = [
    ...(o.tables ? await existingTables(tx, o.tables) : []).map((t) => `tabla ${t}`),
    ...(o.types ? await existingTypes(tx, o.types) : []).map((t) => `enum ${t}`),
    ...(o.columns ? await existingColumns(tx, o.columns) : []).map((c) => `columna ${c}`),
    ...(o.procs ? await existingProcs(tx, o.procs) : []).map((p) => `función ${p}`),
  ];
  const total = (o.tables?.length ?? 0) + (o.types?.length ?? 0) + (o.columns?.length ?? 0) + (o.procs?.length ?? 0);
  return found.length === 0
    ? pass(`ninguno de los ${total} objetos existe todavía`)
    : fail(`ya existen (alguien los creó a mano o la migración quedó a medias): ${list(found)}`);
}

/** Todo esto existe (postcheck). */
async function present(
  tx: Tx,
  o: { tables?: readonly string[]; types?: readonly string[]; columns?: readonly string[]; procs?: readonly string[] }
): Promise<Verdict> {
  const missing: string[] = [];
  if (o.tables) {
    const f = new Set(await existingTables(tx, o.tables));
    missing.push(...o.tables.filter((t) => !f.has(t)).map((t) => `tabla ${t}`));
  }
  if (o.types) {
    const f = new Set(await existingTypes(tx, o.types));
    missing.push(...o.types.filter((t) => !f.has(t)).map((t) => `enum ${t}`));
  }
  if (o.columns) {
    const f = new Set(await existingColumns(tx, o.columns));
    missing.push(...o.columns.filter((c) => !f.has(c)).map((c) => `columna ${c}`));
  }
  if (o.procs) {
    const f = new Set(await existingProcs(tx, o.procs));
    missing.push(...o.procs.filter((p) => !f.has(p)).map((p) => `función ${p}`));
  }
  const total = (o.tables?.length ?? 0) + (o.types?.length ?? 0) + (o.columns?.length ?? 0) + (o.procs?.length ?? 0);
  return missing.length === 0 ? pass(`los ${total} objetos existen`) : fail(`faltan: ${list(missing)}`);
}

/** RLS ENABLE + FORCE y el set EXACTO de policies (nombre:cmd) de cada tabla. */
async function rlsAndPolicies(tx: Tx, expected: Record<string, readonly string[]>): Promise<Verdict> {
  const tables = Object.keys(expected);
  const rls = await rows<{ relname: string; e: boolean; f: boolean }>(
    tx,
    `SELECT c.relname, c.relrowsecurity AS e, c.relforcerowsecurity AS f FROM pg_class c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname = ANY($1::text[])`,
    tables
  );
  const pol = await rows<{ tablename: string; p: string }>(
    tx,
    `SELECT tablename, policyname || ':' || cmd AS p FROM pg_policies WHERE schemaname = 'public' AND tablename = ANY($1::text[])`,
    tables
  );
  const problems: string[] = [];
  for (const t of tables) {
    const r = rls.find((x) => x.relname === t);
    if (!r) {
      problems.push(`${t}: no existe`);
      continue;
    }
    if (!r.e || !r.f) problems.push(`${t}: RLS ${r.e ? "" : "sin ENABLE "}${r.f ? "" : "sin FORCE"}`.trim());
    const got = pol.filter((x) => x.tablename === t).map((x) => x.p).sort();
    const want = [...expected[t]].sort();
    if (got.join("|") !== want.join("|")) problems.push(`${t}: policies [${got.join(", ") || "ninguna"}] ≠ [${want.join(", ") || "ninguna"}]`);
  }
  const nPol = tables.reduce((a, t) => a + expected[t].length, 0);
  return problems.length === 0
    ? pass(`${tables.length} tablas con ENABLE + FORCE; ${nPol} policies exactas`)
    : fail(list(problems, 8));
}

/** Índices que existen Y son parciales (llevan WHERE): drift aceptado, `migrate dev` los propondría borrar. */
async function partialIndexes(tx: Tx, names: readonly string[]): Promise<Verdict> {
  const r = await rows<{ indexname: string; partial: boolean }>(
    tx,
    `SELECT indexname, indexdef ILIKE '% WHERE %' AS partial FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY($1::text[])`,
    names
  );
  const bad = names.filter((n) => !r.find((x) => x.indexname === n && x.partial));
  return bad.length === 0 ? pass(`${names.length} índices parciales presentes`) : fail(`faltan o no son parciales: ${list(bad)}`);
}

async function constraintsByName(tx: Tx, names: readonly string[], contype: "c" | "f"): Promise<Verdict> {
  const r = await rows<{ conname: string; v: boolean }>(
    tx,
    `SELECT conname, convalidated AS v FROM pg_constraint WHERE contype = $2 AND conname = ANY($1::text[])`,
    names,
    contype
  );
  const bad = names.filter((n) => !r.find((x) => x.conname === n && x.v));
  const what = contype === "c" ? "CHECK" : "FK";
  return bad.length === 0 ? pass(`${names.length} ${what} validados`) : fail(`${what} faltantes o sin validar: ${list(bad)}`);
}

/** Cantidad de CHECK validados sobre un set de tablas nuevas (los nombres los generó la migración). */
async function checkCount(tx: Tx, tables: readonly string[], expected: number): Promise<Verdict> {
  const n = await scalar(
    tx,
    `SELECT count(*) AS n FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
      WHERE c.contype = 'c' AND c.convalidated AND t.relnamespace = 'public'::regnamespace AND t.relname = ANY($1::text[])`,
    tables
  );
  return n === expected ? pass(`${n} CHECK validados`) : fail(`${n} CHECK validados (se esperaban ${expected})`);
}

async function triggers(tx: Tx, table: string, expected: readonly string[]): Promise<Verdict> {
  const r = await rows<{ tgname: string }>(
    tx,
    `SELECT tgname FROM pg_trigger WHERE tgrelid = to_regclass('public.' || quote_ident($1)) AND NOT tgisinternal AND tgenabled <> 'D' ORDER BY 1`,
    table
  );
  const got = r.map((x) => x.tgname).sort();
  const want = [...expected].sort();
  return got.join("|") === want.join("|")
    ? pass(`${table}: ${want.join(", ")}`)
    : fail(`${table}: triggers [${got.join(", ") || "ninguno"}] ≠ [${want.join(", ")}]`);
}

async function md5Check(tx: Tx, proname: keyof typeof EXPECTED_MD5): Promise<Verdict> {
  const got = await md5Of(tx, proname);
  if (got.length === 0) return fail(`${proname}() no existe`);
  if (got.length > 1) return fail(`${proname}() tiene ${got.length} sobrecargas`);
  return got[0] === EXPECTED_MD5[proname]
    ? pass(`md5 = ${got[0]}`)
    : fail(`md5 = ${got[0]} (se esperaba ${EXPECTED_MD5[proname]}): la función de prod no es la del repo`);
}

async function invokerWithSearchPath(tx: Tx, names: readonly string[]): Promise<Verdict> {
  const r = await rows<{ proname: string; prosecdef: boolean; cfg: string | null }>(
    tx,
    `SELECT p.proname, p.prosecdef, array_to_string(p.proconfig, ';') AS cfg FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY($1::text[])`,
    names
  );
  const bad = names.filter((n) => {
    const x = r.find((y) => y.proname === n);
    return !x || x.prosecdef || !(x.cfg ?? "").includes("search_path=pg_catalog, public");
  });
  return bad.length === 0 ? pass(`INVOKER con search_path fijo: ${names.join(", ")}`) : fail(`sin INVOKER o sin search_path fijo: ${list(bad)}`);
}

async function enumLabels(tx: Tx, typname: string): Promise<string[]> {
  const r = await rows<{ l: string }>(
    tx,
    `SELECT e.enumlabel AS l FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
      WHERE t.typnamespace = 'public'::regnamespace AND t.typname = $1 ORDER BY e.enumsortorder`,
    typname
  );
  return r.map((x) => x.l);
}

async function roleExists(tx: Tx, name: string): Promise<boolean> {
  return (await scalar(tx, `SELECT count(*) AS n FROM pg_roles WHERE rolname = $1`, name)) > 0;
}

// ─── objetos por migración ──────────────────────────────────────────────────

const M12_COLUMNS = [
  "Tenant.moduleGrants",
  "Tenant.moduleRevokes",
  "Tenant.bookingCapCount",
  "Tenant.bookingCapIntervalMin",
  "Booking.copagoPaymentMethod",
  "Booking.copagoCollectedById",
] as const;
const M12_CHECKS = [
  "Tenant_moduleOverrides_check",
  "Tenant_bookingCap_check",
  "Practitioner_bookingCap_check",
  "Booking_copago_method_check",
  "Booking_copago_collector_check",
] as const;

const M14_TABLES = ["PatientDocument", "DiagnosisCode", "TenantDiagnosis", "DiagnosisFavorite"] as const;
const M14_TYPES = ["DiagnosisSystem", "PatientDocumentKind", "PatientDocumentRevokeReason"] as const;
const M14_COLUMNS = [
  "ClinicalNote.bodyDoc",
  "ClinicalNote.diagnoses",
  "ClinicalNote.authorLicense",
  "ClinicalNote.importSource",
  "ClinicalNoteRevision.bodyDoc",
  "ClinicalNoteRevision.diagnoses",
  "Practitioner.honorific",
  "Practitioner.signatureStorageKey",
  "Practitioner.signatureUpdatedAt",
  "Tenant.logoStorageKey",
  "Tenant.logoUpdatedAt",
] as const;
const M14_CHECKS = [
  "ClinicalNote_authorLicense_check", "ClinicalNote_bodyDoc_check", "ClinicalNote_diagnoses_check", "ClinicalNote_importSource_check",
  "DiagnosisCode_code_check", "DiagnosisCode_language_check", "DiagnosisCode_release_check", "DiagnosisCode_retired_check",
  "DiagnosisCode_searchText_check", "DiagnosisCode_title_check", "DiagnosisCode_uri_check", "DiagnosisFavorite_target_check",
  "PatientDocument_digests_check", "PatientDocument_idempotencyKey_check", "PatientDocument_noteRevision_check",
  "PatientDocument_pdf_check", "PatientDocument_revoke_check", "PatientDocument_snapshotVersion_check",
  "PatientDocument_snapshot_check", "PatientDocument_title_check", "Practitioner_honorific_check",
  "Practitioner_signature_check", "TenantDiagnosis_code_check", "TenantDiagnosis_searchText_check",
  "TenantDiagnosis_title_check", "Tenant_logo_check",
] as const;

const M18_TABLES = ["OnlineCharge", "MpAccount", "MpCredential", "BookingPaymentPolicy"] as const;
const M18_TYPES = [
  "BookingPaymentMode", "BookingChargeKind", "MpAccountKind", "MpAccountStatus", "OnlineChargeOrigin", "OnlineChargeKind", "OnlineChargeStatus",
] as const;
const M18_PARTIAL = [
  "MpAccount_tenant_practitioner_live_key", "MpAccount_tenant_clinic_live_key", "MpCredential_purgeAfter_idx",
  "OnlineCharge_bookingId_turnero_key", "OnlineCharge_bookingId_live_link_key", "OnlineCharge_tenantId_approvedAt_paid_idx",
] as const;
const M18_FKS = [
  "MpAccount_practitioner_tenant_fkey", "MpCredential_account_tenant_fkey", "OnlineCharge_account_tenant_fkey",
  "OnlineCharge_practitioner_tenant_fkey", "OnlineCharge_patient_tenant_fkey", "OnlineCharge_booking_tenant_patient_fkey",
] as const;

const M17_TYPES = ["DisplayNameMode", "DisplayTheme", "DisplayMediaKind", "DisplayMediaLayout", "DisplayMediaDuringCall"] as const;
const M17_PARTIAL = ["ReceptionDisplay_pairingCodeHash_key", "ReceptionDisplay_tenant_name_live_key"] as const;

const M15_TABLES = ["WhatsAppAccount", "WhatsAppCredential", "WhatsAppTemplate", "WhatsAppMessage", "WhatsAppInbound"] as const;
const M15_TYPES = [
  "WhatsAppAccountStatus", "WhatsAppSetupStep", "WhatsAppTemplateKey", "WhatsAppTemplateStatus", "WhatsAppMessageKind",
  "WhatsAppMessageTrigger", "WhatsAppMessageStatus", "WhatsAppInboundKind", "WhatsAppConsentStatus", "WhatsAppConsentSource",
] as const;
const M15_COLUMNS = [
  "Patient.waConsent", "Patient.waConsentAt", "Patient.waConsentSource", "Patient.waConsentByUserId", "Patient.waConsentVersion",
  "Patient.waPhoneE164", "Booking.patientConfirmedAt", "Booking.patientCancelRequestedAt", "Booking.patientReplyFor",
] as const;
const M15_PARTIAL = [
  "WhatsAppAccount_tenant_live_key", "WhatsAppAccount_phone_live_key", "WhatsAppAccount_waba_live_key",
  "WhatsAppMessage_due_idx", "Patient_tenantId_waPhoneE164_idx",
] as const;

const M16_TYPES = ["SaasCollectionMethod", "SaasAdjustmentKind"] as const;
// M19 (PV · tickets): RUNBOOK «M19 en prod».
const M19_TYPES = ["SupportTicketSource"] as const;
const M19_COLUMNS = ["SupportThread.source", "SupportThread.platformTakenAt", "SupportThread.platformTakenById"] as const;
const M16_COLUMNS = [
  ...[
    "collectionMethod", "billableFrom", "cancelAtPeriodEnd", "cancelEffectiveOn", "cancelRequestedAt", "cancelRequestedById",
    "pendingPlan", "pendingPlanEffectiveOn", "pendingPlanDisableIds", "pendingPlanRequestedById", "pendingPlanRequestedAt",
    "customPricePlan", "mpPendingPreapprovalId", "mpPendingInitPoint", "mpPendingPayerEmail", "mpPendingCreatedAt",
    "mpRetiredPreapprovalId", "mpPreapprovalNextAt", "mpPreapprovalSyncedAt",
  ].map((c) => `SaasSubscription.${c}`),
  ...["baseAmountCents", "adjustmentsCents", "mpCheckoutExpectedCents", "mpCheckoutCreatedAt"].map((c) => `SaasCharge.${c}`),
  ...["mpPreapprovalId", "splitFromId", "mpPayload"].map((c) => `SaasPayment.${c}`),
];
// M20 (CF · reglas de agenda): RUNBOOK «M20 en prod». Sin tablas, sin índices, sin tocar Booking.
const M20_COLUMNS = [
  "Tenant.agendaSlotStepMin",
  "Tenant.publicSlotStepMin",
  "Tenant.publicMinLeadMinutes",
  "Practitioner.allowParallelServices",
  "Practitioner.agendaSlotStepMin",
  "Practitioner.publicSlotStepMin",
] as const;
const M20_CHECKS = [
  "Tenant_agendaSlotStepMin_check",
  "Tenant_publicSlotStepMin_check",
  "Tenant_publicMinLeadMinutes_check",
  "Practitioner_agendaSlotStepMin_check",
  "Practitioner_publicSlotStepMin_check",
] as const;
// M21 (CF2 · profesional y caja, §29.4): RUNBOOK «M21 en prod». 7 columnas en Practitioner, 2 tablas, 12 CHECK, 1 único
// parcial + 2 parciales en Booking (tabla caliente: CREATE INDEX en la tx toma SHARE, frena las escrituras mientras
// dura), 1 trigger y RLS (PushSubscription SERVICE_ONLY).
const M21_TABLES = ["PushSubscription", "PractitionerRevenueShare"] as const;
const M21_COLUMNS = [
  "Practitioner.publicMinLeadMinutes",
  "Practitioner.contactWhatsapp",
  "Practitioner.showContactInLeadWindow",
  "Practitioner.contactConsentAt",
  "Practitioner.contactConsentVersion",
  "Practitioner.notifyBookingEmail",
  "Practitioner.notifyBookingPush",
] as const;
/** «tipo NULLABLE default» esperado de cada columna (information_schema), como el SQL del Anexo D. */
const M21_COLUMN_SHAPE: Record<(typeof M21_COLUMNS)[number], string> = {
  "Practitioner.publicMinLeadMinutes": "integer YES -",
  "Practitioner.contactWhatsapp": "text YES -",
  "Practitioner.showContactInLeadWindow": "boolean NO false",
  "Practitioner.contactConsentAt": "timestamp without time zone YES -",
  "Practitioner.contactConsentVersion": "text YES -",
  "Practitioner.notifyBookingEmail": "boolean NO false",
  "Practitioner.notifyBookingPush": "boolean NO false",
};
const M21_CHECKS = [
  "Practitioner_publicMinLeadMinutes_check",
  "Practitioner_contactWhatsapp_check",
  "Practitioner_contactConsentVersion_check",
  "Practitioner_leadContact_check",
  "PushSubscription_endpoint_check",
  "PushSubscription_keys_check",
  "PushSubscription_label_check",
  "PushSubscription_failureCount_check",
  "PractitionerRevenueShare_bps_check",
  "PractitionerRevenueShare_sources_check",
  "PractitionerRevenueShare_not_self_check",
  "PractitionerRevenueShare_period_check",
] as const;
const M21_FKS = [
  "PushSubscription_userId_fkey",
  "PractitionerRevenueShare_tenantId_fkey",
  "PractitionerRevenueShare_giver_tenant_fkey",
  "PractitionerRevenueShare_receiver_tenant_fkey",
] as const;
const M21_BOOKING_INDEXES = ["Booking_tenantId_copagoPaidAt_idx", "Booking_tenantId_insurerPaidAt_idx"] as const;
const M21_PARTIAL = ["PractitionerRevenueShare_giver_open_key", ...M21_BOOKING_INDEXES] as const;
const M21_INDEXES = [
  ...M21_PARTIAL,
  "PractitionerRevenueShare_tenantId_giver_from_idx",
  "PractitionerRevenueShare_tenantId_receiver_idx",
  "PushSubscription_endpoint_key",
  "PushSubscription_userId_idx",
] as const;

// M22 (CF3 · precio por profesional y sede digital, §30.3): RUNBOOK «M22 en prod». 6 columnas, 3 CHECK; sin tablas,
// sin índices, sin tocar Booking (solo catálogo: ADD COLUMN NULL o con DEFAULT constante).
const M22_COLUMNS = [
  "PractitionerService.priceCents",
  "Practitioner.showPublicPrice",
  "Practitioner.showContactForInsured",
  "Tenant.siteEnabled",
  "Tenant.siteEnabledAt",
  "Tenant.siteTagline",
] as const;
const M22_COLUMN_SHAPE: Record<(typeof M22_COLUMNS)[number], string> = {
  "PractitionerService.priceCents": "integer YES -",
  "Practitioner.showPublicPrice": "boolean NO true",
  "Practitioner.showContactForInsured": "boolean NO false",
  "Tenant.siteEnabled": "boolean NO false",
  "Tenant.siteEnabledAt": "timestamp without time zone YES -",
  "Tenant.siteTagline": "text YES -",
};
const M22_CHECKS = ["PractitionerService_priceCents_check", "Practitioner_insuredContact_check", "Tenant_siteTagline_check"] as const;
/**
 * Slugs que CF3 (SD-R, `lib/onboarding-logic.ts`) pasa a reservar: rutas de primer nivel de `app/` y archivos de
 * metadata de Next. La sede digital vive en `/<slug>`, así que un consultorio (o un alias viejo de TenantSlugAlias) con
 * uno de estos dejaría de andar: la ruta fija de Next gana y su sede/turnero nunca se ve. FAIL, no WARN: hay que
 * renombrarlo (Plataforma → consultorio → slug, que deja el viejo como alias… que también cae acá) ANTES del deploy.
 * Literal y no importado de onboarding-logic: este script corre con tsx sin alias, y la lista es la de ESTA salida.
 */
export const M22_NEW_RESERVED_SLUGS = [
  "caja", "cobros", "planes", "sala", "pagar", "profesionales", "consultorios", "privacidad", "terminos", "contacto",
  "mantenimiento", "plataforma-mfa", "icons", "apple-icon", "opengraph-image", "icon", "favicon", "manifest", "robots",
  "sitemap", "offline",
  // CF3b (BR-H): `public/sede/` (fotos del encabezado de la sede) crea el segmento `/sede`.
  "sede",
] as const;

// M23 (CF3b · co-titular y matrícula de la persona, 05-nov): RUNBOOK «M23 en prod». 5 columnas, 4 CHECK, 1 función con
// su trigger; sin tablas, sin índices, sin tocar Booking (ADD COLUMN NULL o con DEFAULT constante: solo catálogo).
const M23_COLUMNS = [
  "Membership.grantCoOwner",
  "UserProfile.licenseKind",
  "UserProfile.licenseNumber",
  "UserProfile.licenseJurisdiction",
  "UserProfile.licenseUpdatedAt",
] as const;
const M23_COLUMN_SHAPE: Record<(typeof M23_COLUMNS)[number], string> = {
  "Membership.grantCoOwner": "boolean NO false",
  "UserProfile.licenseKind": "text YES -",
  "UserProfile.licenseNumber": "text YES -",
  "UserProfile.licenseJurisdiction": "text YES -",
  "UserProfile.licenseUpdatedAt": "timestamp without time zone YES -",
};
const M23_CHECKS = [
  "Membership_coOwner_role_check",
  "UserProfile_licenseNumber_check",
  "UserProfile_licenseJurisdiction_check",
  "UserProfile_license_check",
] as const;
const M23_PROCS = ["user_profile_license_stamp"] as const;
const M23_TRIGGER = "UserProfile_license_stamp";

// M24 (CF3b · foto de la persona, 05-nov): RUNBOOK «M24 en prod». 3 columnas, 2 CHECK; sin tablas, sin índices, sin
// trigger, sin tocar Booking (ADD COLUMN NULL o con DEFAULT constante: solo catálogo).
const M24_COLUMNS = ["UserProfile.photoStorageKey", "UserProfile.photoUpdatedAt", "Practitioner.showPhotoPublic"] as const;
const M24_COLUMN_SHAPE: Record<(typeof M24_COLUMNS)[number], string> = {
  "UserProfile.photoStorageKey": "text YES -",
  "UserProfile.photoUpdatedAt": "timestamp without time zone YES -",
  "Practitioner.showPhotoPublic": "boolean NO false",
};
/**
 * Definición EXACTA (`pg_get_constraintdef`, Docker local tras `migrate deploy`). No alcanza con el nombre: la forma de
 * la clave es lo que impide que una fila de UserProfile (sin RLS) apunte a la firma o al logo de un consultorio en el
 * mismo bucket y el turnero o la sede la publiquen como foto. Un CHECK homónimo más laxo (creado a mano) pasaría
 * `constraintsByName`.
 */
const M24_CHECK_DEFS = {
  UserProfile_photoStorageKey_check:
    `CHECK ((("photoStorageKey" IS NULL) OR ((char_length("photoStorageKey") <= 200) AND ` +
    `starts_with("photoStorageKey", (('users/'::text || id) || '/'::text)) AND ` +
    `("photoStorageKey" ~ '^users(/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$'::text))))`,
  UserProfile_photo_check: `CHECK ((("photoStorageKey" IS NULL) = ("photoUpdatedAt" IS NULL)))`,
} as const;
const M24_CHECKS = Object.keys(M24_CHECK_DEFS) as (keyof typeof M24_CHECK_DEFS)[];

// M25 (CF4 · versión de Service y avisos por persona, 09-nov): RUNBOOK «M25 en prod». 2 columnas, 1 CHECK; sin tablas,
// sin índices, sin trigger, sin tocar Booking. Service."updatedAt" NOT NULL DEFAULT CURRENT_TIMESTAMP es solo catálogo en
// PG ≥ 11 (now() es STABLE: «missing value», sin reescribir la tabla).
const M25_COLUMNS = ["Service.updatedAt", "UserPreferences.notificationPrefs"] as const;
const M25_COLUMN_SHAPE: Record<(typeof M25_COLUMNS)[number], string> = {
  "Service.updatedAt": "timestamp without time zone NO CURRENT_TIMESTAMP",
  "UserPreferences.notificationPrefs": "jsonb YES -",
};
/** Definición EXACTA (`pg_get_constraintdef`, Docker local tras `migrate deploy`): la misma forma que dashboardPrefs. */
const M25_CHECK_DEFS = {
  UserPreferences_notificationPrefs_object_check:
    `CHECK ((("notificationPrefs" IS NULL) OR (jsonb_typeof("notificationPrefs") = 'object'::text)))`,
} as const;
const M25_CHECKS = Object.keys(M25_CHECK_DEFS) as (keyof typeof M25_CHECK_DEFS)[];

// M26 (CF5 · imputación de cobros online, 10-nov): RUNBOOK «M26 en prod». 4 columnas en OnlineCharge, 1 CHECK nuevo + el
// de anulación reemplazado (+ 'slot_blocked'), 2 FK hacia Booking, 1 índice parcial, las 2 funciones de M18 con CREATE
// OR REPLACE y el trigger de la seña con `UPDATE OF status, "imputedBookingId"`. Sin tablas, sin reescribir nada.
const M26_COLUMNS = [
  "OnlineCharge.imputedBookingId",
  "OnlineCharge.imputedKind",
  "OnlineCharge.imputedAt",
  "OnlineCharge.imputedByUserId",
] as const;
/** «udt NULLABLE default» (information_schema; `udt_name` porque el enum sale USER-DEFINED en `data_type`). */
const M26_COLUMN_SHAPE: Record<(typeof M26_COLUMNS)[number], string> = {
  "OnlineCharge.imputedBookingId": "text YES -",
  "OnlineCharge.imputedKind": "OnlineChargeKind YES -",
  "OnlineCharge.imputedAt": "timestamp YES -",
  "OnlineCharge.imputedByUserId": "text YES -",
};
/** Definiciones EXACTAS (`pg_get_constraintdef`, Docker local tras `migrate deploy`). */
const M26_CHECK_DEFS = {
  OnlineCharge_imputation_check:
    `CHECK (COALESCE(((("imputedBookingId" IS NULL) AND ("imputedKind" IS NULL) AND ("imputedAt" IS NULL) AND ("imputedByUserId" IS NULL)) OR ` +
    `(("imputedBookingId" IS NOT NULL) AND ("imputedKind" = ANY (ARRAY['FULL'::"OnlineChargeKind", 'DEPOSIT'::"OnlineChargeKind"])) AND ` +
    `("imputedAt" IS NOT NULL) AND ("imputedByUserId" IS NOT NULL) AND (status = ANY (ARRAY['PAID'::"OnlineChargeStatus", 'REFUNDED'::"OnlineChargeStatus"])) AND ` +
    `("imputedBookingId" IS DISTINCT FROM "bookingId"))), false))`,
  OnlineCharge_cancel_check:
    `CHECK (COALESCE(((("cancelledAt" IS NULL) AND ("cancelledByUserId" IS NULL) AND ("cancelReason" IS NULL) AND (status <> 'CANCELLED'::"OnlineChargeStatus")) OR ` +
    `(("cancelledAt" IS NOT NULL) AND ("cancelReason" = ANY (ARRAY['manual'::text, 'collected'::text, 'preference_failed'::text, ` +
    `'account_disconnected'::text, 'booking_cancelled'::text, 'slot_blocked'::text])))), false))`,
} as const;
const M26_CHECKS = Object.keys(M26_CHECK_DEFS) as (keyof typeof M26_CHECK_DEFS)[];
/** El CHECK que M26 CREA (el de anulación ya existe desde M18 y se reemplaza). */
const M26_NEW_CHECK = "OnlineCharge_imputation_check";
const M26_FK_DEFS = {
  OnlineCharge_imputedBookingId_fkey: `FOREIGN KEY ("imputedBookingId") REFERENCES "Booking"(id) ON DELETE RESTRICT`,
  OnlineCharge_imputed_booking_tenant_patient_fkey:
    `FOREIGN KEY ("imputedBookingId", "tenantId", "patientId") REFERENCES "Booking"(id, "tenantId", "patientId") ON DELETE RESTRICT`,
} as const;
const M26_FKS = Object.keys(M26_FK_DEFS) as (keyof typeof M26_FK_DEFS)[];
const M26_INDEX = "OnlineCharge_imputedBookingId_idx";
const M26_INDEX_DEF = `CREATE INDEX "OnlineCharge_imputedBookingId_idx" ON public."OnlineCharge" USING btree ("imputedBookingId") WHERE ("imputedBookingId" IS NOT NULL)`;
const M26_TRIGGER_DEF =
  `CREATE TRIGGER "OnlineCharge_sync_booking" AFTER UPDATE OF status, "imputedBookingId" ON public."OnlineCharge" ` +
  `FOR EACH ROW EXECUTE FUNCTION online_charge_sync_booking()`;
/** Motivos de anulación del CHECK de M18: lo que puede haber en prod antes de M26 (el de M26 es superconjunto). */
const M18_CANCEL_REASONS = ["manual", "collected", "preference_failed", "account_disconnected", "booking_cancelled"] as const;

// M27 (PP · portal del paciente, 11-nov): RUNBOOK «M27 en prod». 5 tablas (3 SERVICE_ONLY: PatientUserProfile,
// PatientUserAddress, PortalOtpChallenge; 2 por tenant: PatientExerciseShare, PortalLinkRequest), 3 columnas en Tenant,
// 7 en Patient y 2 en Booking (TIMESTAMP NULL sin DEFAULT: solo catálogo, la tabla caliente no se reescribe), 29 CHECK,
// 8 FK (2 compuestas a Patient(id, tenantId)), 3 únicos parciales + 1 índice parcial, 2 funciones con 5 triggers (el
// guard de los compartidos y pp_no_hard_delete() en 4 tablas: D-PP-20, sin borrado duro salvo cascadas).
// Definiciones EXACTAS (`pg_get_constraintdef` / `pg_get_indexdef`, Docker local tras `migrate deploy`, como M24..M26):
// son la barrera de PHI (perfil y domicilios SERVICE_ONLY) y de «nada se borra» (únicos de lo vivo); un objeto
// homónimo más laxo creado a mano pasaría un chequeo por nombre.
const M27_TABLES = ["PatientUserProfile", "PatientUserAddress", "PortalOtpChallenge", "PatientExerciseShare", "PortalLinkRequest"] as const;
const M27_SERVICE_ONLY = ["PatientUserProfile", "PatientUserAddress", "PortalOtpChallenge"] as const;
const M27_COLUMNS = [
  "Tenant.portalCancelMinMinutes",
  "Tenant.portalRescheduleMinMinutes",
  "Tenant.patientDayReminderHour",
  "Patient.selfCreatedAt",
  "Patient.addressLine",
  "Patient.addressUnit",
  "Patient.addressCity",
  "Patient.addressProvinceCode",
  "Patient.addressPostalCode",
  "Patient.addressUpdatedAt",
  "Booking.patientDayReminderSentAt",
  "Booking.patientReminder24hSentAt",
] as const;
/** «udt NULLABLE default» (todas NULL y sin DEFAULT: ninguna fila existente cambia ni se reescribe). */
const M27_COLUMN_SHAPE: Record<(typeof M27_COLUMNS)[number], string> = {
  "Tenant.portalCancelMinMinutes": "int4 YES -",
  "Tenant.portalRescheduleMinMinutes": "int4 YES -",
  "Tenant.patientDayReminderHour": "int2 YES -",
  "Patient.selfCreatedAt": "timestamp YES -",
  "Patient.addressLine": "text YES -",
  "Patient.addressUnit": "text YES -",
  "Patient.addressCity": "text YES -",
  "Patient.addressProvinceCode": "text YES -",
  "Patient.addressPostalCode": "text YES -",
  "Patient.addressUpdatedAt": "timestamp YES -",
  "Booking.patientDayReminderSentAt": "timestamp YES -",
  "Booking.patientReminder24hSentAt": "timestamp YES -",
};
/** Las 24 de Location_provinceCode_check (M11), como las imprime `pg_get_constraintdef`. */
const M27_PROVINCES = `ARRAY[${"CBKHUXWEPYLFMNQRAJDZSGVT".split("").map((p) => `'${p}'::text`).join(", ")}]`;
const M27_CHECK_DEFS = {
  PatientUserProfile_names_check:
    `CHECK (((("firstName" IS NULL) OR ((char_length("firstName") <= 80) AND (btrim("firstName") <> ''::text))) AND ` +
    `(("lastName" IS NULL) OR ((char_length("lastName") <= 80) AND (btrim("lastName") <> ''::text)))))`,
  PatientUserProfile_documentId_check:
    `CHECK ((("documentId" IS NULL) OR ("documentId" ~ '^[0-9A-Za-z][0-9A-Za-z. -]{2,18}[0-9A-Za-z]$'::text)))`,
  PatientUserProfile_dateOfBirth_check: `CHECK ((("dateOfBirth" IS NULL) OR ("dateOfBirth" >= '1900-01-01'::date)))`,
  PatientUserProfile_phone_check: `CHECK (((phone IS NULL) OR ((char_length(phone) >= 6) AND (char_length(phone) <= 30))))`,
  PatientUserProfile_billingName_check:
    `CHECK ((("billingName" IS NULL) OR ((char_length("billingName") <= 120) AND (btrim("billingName") <> ''::text))))`,
  PatientUserProfile_billingTaxId_check: `CHECK ((("billingTaxId" IS NULL) OR ("billingTaxId" ~ '^([0-9]{7,8}|[0-9]{11})$'::text)))`,
  PatientUserProfile_billingTaxCondition_check:
    `CHECK ((("billingTaxCondition" IS NULL) OR ("billingTaxCondition" = ANY (ARRAY['CONSUMIDOR_FINAL'::text, ` +
    `'MONOTRIBUTO'::text, 'RESPONSABLE_INSCRIPTO'::text, 'EXENTO'::text]))))`,
  PatientUserProfile_terms_check:
    `CHECK (COALESCE(((("termsVersion" IS NULL) AND ("termsAcceptedAt" IS NULL)) OR ` +
    `(("termsVersion" ~ '^[0-9A-Za-z._-]{1,32}$'::text) AND ("termsAcceptedAt" IS NOT NULL))), false))`,
  PatientUserAddress_label_check: `CHECK (((label IS NULL) OR ((char_length(label) <= 40) AND (btrim(label) <> ''::text))))`,
  PatientUserAddress_line_check: `CHECK (((char_length(line) <= 120) AND (char_length(btrim(line)) >= 3)))`,
  PatientUserAddress_unit_check: `CHECK (((unit IS NULL) OR ((char_length(unit) <= 40) AND (btrim(unit) <> ''::text))))`,
  PatientUserAddress_city_check: `CHECK (((char_length(city) <= 80) AND (char_length(btrim(city)) >= 2)))`,
  PatientUserAddress_provinceCode_check: `CHECK (("provinceCode" = ANY (${M27_PROVINCES})))`,
  PatientUserAddress_postalCode_check: `CHECK ((("postalCode" IS NULL) OR ("postalCode" ~ '^[A-Za-z0-9]{4,8}$'::text)))`,
  PatientUserAddress_notes_check: `CHECK (((notes IS NULL) OR ((char_length(notes) <= 200) AND (btrim(notes) <> ''::text))))`,
  PortalOtpChallenge_keys_check: `CHECK ((("emailKey" ~ '^[0-9a-f]{64}$'::text) AND ("ipKey" ~ '^[0-9a-f]{64}$'::text)))`,
  PortalOtpChallenge_attempts_check: `CHECK (((attempts >= 0) AND (attempts <= 10)))`,
  PortalOtpChallenge_expires_check: `CHECK ((("expiresAt" > "createdAt") AND ("expiresAt" <= ("createdAt" + '00:15:00'::interval))))`,
  PortalOtpChallenge_consumed_check: `CHECK ((("consumedAt" IS NULL) OR (issued AND ("consumedAt" >= "createdAt"))))`,
  PortalOtpChallenge_superseded_check: `CHECK ((("supersededAt" IS NULL) OR ("supersededAt" >= "createdAt")))`,
  PatientExerciseShare_prescription_check:
    `CHECK ((((sets IS NULL) OR ((sets >= 1) AND (sets <= 20))) AND ((reps IS NULL) OR ((reps >= 1) AND (reps <= 200))) AND ` +
    `(("durationSeconds" IS NULL) OR (("durationSeconds" >= 1) AND ("durationSeconds" <= 3600)))))`,
  PatientExerciseShare_text_check:
    `CHECK ((((frequency IS NULL) OR ((char_length(frequency) <= 80) AND (btrim(frequency) <> ''::text))) AND ` +
    `((instructions IS NULL) OR ((char_length(instructions) <= 1000) AND (btrim(instructions) <> ''::text)))))`,
  PatientExerciseShare_revoke_check:
    `CHECK (((("revokedAt" IS NULL) = ("revokedByUserId" IS NULL)) AND (("revokedAt" IS NULL) OR ("revokedAt" >= "sharedAt"))))`,
  PortalLinkRequest_status_check: `CHECK ((status = ANY (ARRAY['PENDING'::text, 'LINKED'::text, 'DISMISSED'::text])))`,
  PortalLinkRequest_decided_check:
    `CHECK (COALESCE((((status = 'PENDING'::text) AND ("decidedAt" IS NULL) AND ("decidedByUserId" IS NULL)) OR ` +
    `((status <> 'PENDING'::text) AND ("decidedAt" IS NOT NULL) AND ("decidedAt" >= "createdAt"))), false))`,
  Tenant_portalCancelMinMinutes_check:
    `CHECK ((("portalCancelMinMinutes" IS NULL) OR (("portalCancelMinMinutes" >= 0) AND ("portalCancelMinMinutes" <= 20160))))`,
  Tenant_portalRescheduleMinMinutes_check:
    `CHECK ((("portalRescheduleMinMinutes" IS NULL) OR (("portalRescheduleMinMinutes" >= 0) AND ("portalRescheduleMinMinutes" <= 20160))))`,
  Tenant_patientDayReminderHour_check:
    `CHECK ((("patientDayReminderHour" IS NULL) OR (("patientDayReminderHour" >= 6) AND ("patientDayReminderHour" <= 11))))`,
  Patient_address_check:
    `CHECK (COALESCE(((("addressLine" IS NULL) AND ("addressUnit" IS NULL) AND ("addressCity" IS NULL) AND ` +
    `("addressProvinceCode" IS NULL) AND ("addressPostalCode" IS NULL) AND ("addressUpdatedAt" IS NULL)) OR ` +
    `((char_length("addressLine") <= 120) AND (char_length(btrim("addressLine")) >= 3) AND (("addressUnit" IS NULL) OR ` +
    `((char_length("addressUnit") <= 40) AND (btrim("addressUnit") <> ''::text))) AND (char_length("addressCity") <= 80) AND ` +
    `(char_length(btrim("addressCity")) >= 2) AND ("addressProvinceCode" = ANY (${M27_PROVINCES})) AND ` +
    `(("addressPostalCode" IS NULL) OR ("addressPostalCode" ~ '^[A-Za-z0-9]{4,8}$'::text)) AND ("addressUpdatedAt" IS NOT NULL))), false))`,
} as const;
const M27_CHECKS = Object.keys(M27_CHECK_DEFS) as (keyof typeof M27_CHECK_DEFS)[];
/** Los 4 que van sobre tablas que YA existen (el resto nace con su tabla): los mira el `pre.M27.absent`. */
const M27_EXISTING_TABLE_CHECKS = [
  "Tenant_portalCancelMinMinutes_check",
  "Tenant_portalRescheduleMinMinutes_check",
  "Tenant_patientDayReminderHour_check",
  "Patient_address_check",
] as const;
const M27_FK_DEFS = {
  PatientUserProfile_userId_fkey: `FOREIGN KEY ("userId") REFERENCES "UserProfile"(id) ON UPDATE CASCADE ON DELETE CASCADE`,
  PatientUserAddress_userId_fkey: `FOREIGN KEY ("userId") REFERENCES "UserProfile"(id) ON UPDATE CASCADE ON DELETE CASCADE`,
  PatientExerciseShare_tenantId_fkey: `FOREIGN KEY ("tenantId") REFERENCES "Tenant"(id) ON UPDATE CASCADE ON DELETE CASCADE`,
  PatientExerciseShare_patient_tenant_fkey: `FOREIGN KEY ("patientId", "tenantId") REFERENCES "Patient"(id, "tenantId") ON DELETE CASCADE`,
  PatientExerciseShare_exerciseId_fkey: `FOREIGN KEY ("exerciseId") REFERENCES "Exercise"(id) ON UPDATE CASCADE ON DELETE RESTRICT`,
  PortalLinkRequest_tenantId_fkey: `FOREIGN KEY ("tenantId") REFERENCES "Tenant"(id) ON UPDATE CASCADE ON DELETE CASCADE`,
  PortalLinkRequest_patient_tenant_fkey: `FOREIGN KEY ("patientId", "tenantId") REFERENCES "Patient"(id, "tenantId") ON DELETE CASCADE`,
  PortalLinkRequest_userId_fkey: `FOREIGN KEY ("userId") REFERENCES "UserProfile"(id) ON UPDATE CASCADE ON DELETE CASCADE`,
} as const;
const M27_FKS = Object.keys(M27_FK_DEFS) as (keyof typeof M27_FK_DEFS)[];
/** Los 4 parciales (drift aceptado) con su definición exacta; los 3 primeros son ÚNICOS. */
const M27_PARTIAL_DEFS = {
  PatientUserAddress_primary_key:
    `CREATE UNIQUE INDEX "PatientUserAddress_primary_key" ON public."PatientUserAddress" USING btree ("userId") WHERE ("isPrimary" AND ("archivedAt" IS NULL))`,
  PatientExerciseShare_live_key:
    `CREATE UNIQUE INDEX "PatientExerciseShare_live_key" ON public."PatientExerciseShare" USING btree ("tenantId", "patientId", "exerciseId") WHERE ("revokedAt" IS NULL)`,
  PortalLinkRequest_pending_key:
    `CREATE UNIQUE INDEX "PortalLinkRequest_pending_key" ON public."PortalLinkRequest" USING btree ("tenantId", "patientId", "userId") WHERE (status = 'PENDING'::text)`,
  PortalOtpChallenge_emailKey_live_idx:
    `CREATE INDEX "PortalOtpChallenge_emailKey_live_idx" ON public."PortalOtpChallenge" USING btree ("emailKey", "createdAt" DESC) WHERE (("consumedAt" IS NULL) AND ("supersededAt" IS NULL))`,
} as const;
const M27_PARTIALS = Object.keys(M27_PARTIAL_DEFS) as (keyof typeof M27_PARTIAL_DEFS)[];
const M27_UNIQUE_PARTIALS = ["PatientUserAddress_primary_key", "PatientExerciseShare_live_key", "PortalLinkRequest_pending_key"] as const;
/** Todos los índices de las 5 tablas (PK + los de Prisma + los parciales), con `indisvalid`. */
const M27_INDEXES = [
  "PatientUserProfile_pkey",
  "PatientUserAddress_pkey",
  "PatientUserAddress_userId_idx",
  "PortalOtpChallenge_pkey",
  "PortalOtpChallenge_emailKey_createdAt_idx",
  "PortalOtpChallenge_ipKey_createdAt_idx",
  "PatientExerciseShare_pkey",
  "PatientExerciseShare_tenantId_patientId_idx",
  "PatientExerciseShare_exerciseId_idx",
  "PortalLinkRequest_pkey",
  "PortalLinkRequest_tenantId_status_idx",
  "PortalLinkRequest_userId_idx",
  ...M27_PARTIALS,
] as const;
const M27_PROCS = ["patient_exercise_share_guard", "pp_no_hard_delete"] as const;
/** D-PP-20: tablas con el trigger BEFORE DELETE de pp_no_hard_delete() (PortalOtpChallenge NO: es operativa y se purga). */
const M27_NO_DELETE_TABLES = ["PatientUserProfile", "PatientUserAddress", "PatientExerciseShare", "PortalLinkRequest"] as const;
const m27NoDeleteTriggerDef = (t: string) =>
  `CREATE TRIGGER "${t}_no_hard_delete" BEFORE DELETE ON public."${t}" FOR EACH ROW EXECUTE FUNCTION pp_no_hard_delete()`;
const M27_TRIGGER = "PatientExerciseShare_guard";
const M27_TRIGGER_DEF =
  `CREATE TRIGGER "PatientExerciseShare_guard" BEFORE INSERT OR UPDATE ON public."PatientExerciseShare" ` +
  `FOR EACH ROW EXECUTE FUNCTION patient_exercise_share_guard()`;

// M28 (PP · cobro por plan, 11-nov): RUNBOOK «M28 en prod». 3 columnas (BookingPaymentPolicy.planPaymentMode con DEFAULT
// constante —solo catálogo—, TreatmentProgram.paymentMode, OnlineCharge.programId), la tabla OnlineChargeAllocation (RLS
// por tenant), 5 CHECK, 10 FK (6 compuestas), 2 parciales en OnlineCharge, 4 funciones nuevas + las 2 de OnlineCharge
// reemplazadas, 3 triggers en la asignación. Definiciones EXACTAS (`pg_get_*def`, Docker local tras `migrate deploy`,
// como M24..M27): son las que impiden asignar plata de un plan a un turno de otro consultorio o paciente, cobrar dos
// veces un plan y contar dos veces lo cobrado de un turno.
const M28_TABLE = "OnlineChargeAllocation";
const M28_COLUMNS = ["BookingPaymentPolicy.planPaymentMode", "TreatmentProgram.paymentMode", "OnlineCharge.programId"] as const;
/** «udt NULLABLE default» (information_schema). */
const M28_COLUMN_SHAPE: Record<(typeof M28_COLUMNS)[number], string> = {
  "BookingPaymentPolicy.planPaymentMode": "text NO 'PER_BOOKING'::text",
  "TreatmentProgram.paymentMode": "text YES -",
  "OnlineCharge.programId": "text YES -",
};
/** Las 12 columnas de la tabla nueva, en orden. */
const M28_ALLOC_COLUMN_SHAPE: Record<string, string> = {
  id: "text NO -",
  tenantId: "text NO -",
  chargeId: "text NO -",
  programId: "text NO -",
  patientId: "text NO -",
  bookingId: "text NO -",
  cents: "int4 NO -",
  createdByUserId: "text YES -",
  createdAt: "timestamp NO CURRENT_TIMESTAMP",
  reversedAt: "timestamp YES -",
  reversedByUserId: "text YES -",
  reverseReason: "text YES -",
};
const M28_MODES = `ARRAY['PER_BOOKING'::text, 'TOTAL'::text, 'BOTH'::text]`;
const M28_CHECK_DEFS = {
  BookingPaymentPolicy_planPaymentMode_check: `CHECK (("planPaymentMode" = ANY (${M28_MODES})))`,
  TreatmentProgram_paymentMode_check: `CHECK ((("paymentMode" IS NULL) OR ("paymentMode" = ANY (${M28_MODES}))))`,
  OnlineCharge_program_shape_check:
    `CHECK ((("programId" IS NULL) OR ((origin = 'LINK'::"OnlineChargeOrigin") AND (kind = 'FREE'::"OnlineChargeKind") AND ` +
    `("bookingId" IS NULL) AND ("imputedBookingId" IS NULL))))`,
  OnlineChargeAllocation_cents_check: `CHECK (((cents >= 1) AND (cents <= 100000000)))`,
  OnlineChargeAllocation_reverse_check:
    `CHECK (COALESCE(((("reversedAt" IS NULL) AND ("reversedByUserId" IS NULL) AND ("reverseReason" IS NULL)) OR ` +
    `(("reversedAt" IS NOT NULL) AND ("reverseReason" = ANY (ARRAY['refunded'::text, 'released'::text])))), false))`,
} as const;
const M28_CHECKS = Object.keys(M28_CHECK_DEFS) as (keyof typeof M28_CHECK_DEFS)[];
/** Los 3 que van sobre tablas que YA existen (el resto nace con su tabla): los mira el `pre.M28.absent`. */
const M28_EXISTING_TABLE_CHECKS = [
  "BookingPaymentPolicy_planPaymentMode_check",
  "TreatmentProgram_paymentMode_check",
  "OnlineCharge_program_shape_check",
] as const;
const M28_FK_DEFS = {
  OnlineCharge_programId_fkey: `FOREIGN KEY ("programId") REFERENCES "TreatmentProgram"(id) ON DELETE RESTRICT`,
  OnlineCharge_program_tenant_fkey: `FOREIGN KEY ("programId", "tenantId") REFERENCES "TreatmentProgram"(id, "tenantId") ON DELETE RESTRICT`,
  OnlineCharge_program_patient_fkey: `FOREIGN KEY ("programId", "patientId") REFERENCES "TreatmentProgram"(id, "patientId") ON DELETE RESTRICT`,
  OnlineChargeAllocation_tenantId_fkey: `FOREIGN KEY ("tenantId") REFERENCES "Tenant"(id) ON DELETE RESTRICT`,
  OnlineChargeAllocation_chargeId_fkey: `FOREIGN KEY ("chargeId") REFERENCES "OnlineCharge"(id) ON DELETE RESTRICT`,
  OnlineChargeAllocation_programId_fkey: `FOREIGN KEY ("programId") REFERENCES "TreatmentProgram"(id) ON DELETE RESTRICT`,
  OnlineChargeAllocation_program_tenant_fkey:
    `FOREIGN KEY ("programId", "tenantId") REFERENCES "TreatmentProgram"(id, "tenantId") ON DELETE RESTRICT`,
  OnlineChargeAllocation_program_patient_fkey:
    `FOREIGN KEY ("programId", "patientId") REFERENCES "TreatmentProgram"(id, "patientId") ON DELETE RESTRICT`,
  OnlineChargeAllocation_bookingId_fkey: `FOREIGN KEY ("bookingId") REFERENCES "Booking"(id) ON DELETE RESTRICT`,
  OnlineChargeAllocation_booking_tenant_patient_fkey:
    `FOREIGN KEY ("bookingId", "tenantId", "patientId") REFERENCES "Booking"(id, "tenantId", "patientId") ON DELETE RESTRICT`,
} as const;
const M28_FKS = Object.keys(M28_FK_DEFS) as (keyof typeof M28_FK_DEFS)[];
/** Las 3 FK sobre OnlineCharge (tabla que ya existe): las mira el `pre.M28.absent`. */
const M28_EXISTING_TABLE_FKS = ["OnlineCharge_programId_fkey", "OnlineCharge_program_tenant_fkey", "OnlineCharge_program_patient_fkey"] as const;
/** Los 2 parciales (drift aceptado) con su definición exacta; el segundo es ÚNICO (un link vivo por plan). */
const M28_PARTIAL_DEFS = {
  OnlineCharge_programId_idx:
    `CREATE INDEX "OnlineCharge_programId_idx" ON public."OnlineCharge" USING btree ("programId") WHERE ("programId" IS NOT NULL)`,
  OnlineCharge_programId_live_link_key:
    `CREATE UNIQUE INDEX "OnlineCharge_programId_live_link_key" ON public."OnlineCharge" USING btree ("programId") ` +
    `WHERE (("programId" IS NOT NULL) AND (status = ANY (ARRAY['ACTIVE'::"OnlineChargeStatus", 'AUTHORIZED'::"OnlineChargeStatus"])))`,
} as const;
const M28_PARTIALS = Object.keys(M28_PARTIAL_DEFS) as (keyof typeof M28_PARTIAL_DEFS)[];
/** Todos los índices de M28 (PK + los de Prisma de la tabla nueva + los 2 parciales), con `indisvalid`. */
const M28_INDEXES = [
  "OnlineChargeAllocation_pkey",
  "OnlineChargeAllocation_tenantId_createdAt_idx",
  "OnlineChargeAllocation_chargeId_idx",
  "OnlineChargeAllocation_programId_idx",
  "OnlineChargeAllocation_bookingId_idx",
  ...M28_PARTIALS,
] as const;
/** Las 4 funciones que M28 CREA (las 2 de OnlineCharge ya existen y se reemplazan). */
const M28_NEW_PROCS = [
  "booking_online_deposit_total",
  "booking_resync_online_deposit",
  "online_charge_allocation_guard",
  "online_charge_allocation_sync_booking",
] as const;
const M28_PROCS = [...M28_NEW_PROCS, "online_charge_guard", "online_charge_sync_booking"] as const;
const M28_TRIGGER_DEFS = {
  OnlineChargeAllocation_guard:
    `CREATE TRIGGER "OnlineChargeAllocation_guard" BEFORE INSERT OR DELETE OR UPDATE ON public."OnlineChargeAllocation" ` +
    `FOR EACH ROW EXECUTE FUNCTION online_charge_allocation_guard()`,
  OnlineChargeAllocation_no_truncate:
    `CREATE TRIGGER "OnlineChargeAllocation_no_truncate" BEFORE TRUNCATE ON public."OnlineChargeAllocation" ` +
    `FOR EACH STATEMENT EXECUTE FUNCTION online_charge_allocation_guard()`,
  OnlineChargeAllocation_sync_booking:
    `CREATE TRIGGER "OnlineChargeAllocation_sync_booking" AFTER INSERT OR UPDATE OF "reversedAt" ON public."OnlineChargeAllocation" ` +
    `FOR EACH ROW EXECUTE FUNCTION online_charge_allocation_sync_booking()`,
} as const;
const M28_TRIGGERS = Object.keys(M28_TRIGGER_DEFS) as (keyof typeof M28_TRIGGER_DEFS)[];
/**
 * «Lo cobrado de antemano» que CADA turno tiene que tener. Antes de M28 (`pre`): la suma de M26 (señas efectivas PAID)
 * o, si M26 va en el mismo deploy, la de M18 (señas PAID con ese bookingId; las columnas imputed* no existen todavía).
 * Después (`post`): booking_online_deposit_total(). Un turno distinto = drift: el primer recálculo de M28 lo «arreglaría»
 * en silencio moviendo updatedAt. Devuelve ids opacos (sin PHI), a lo sumo 20.
 */
const DEPOSIT_DRIFT_M18 =
  `SELECT b."id" FROM "Booking" b WHERE b."onlineDepositCents" IS DISTINCT FROM COALESCE((SELECT sum(c."amountCents") ` +
  `FROM "OnlineCharge" c WHERE c."tenantId" = b."tenantId" AND c."bookingId" = b."id" AND c."kind" = 'DEPOSIT' ` +
  `AND c."status" = 'PAID'), 0) ORDER BY 1 LIMIT 20`;
const DEPOSIT_DRIFT_M26 =
  `SELECT b."id" FROM "Booking" b WHERE b."onlineDepositCents" IS DISTINCT FROM COALESCE((SELECT sum(c."amountCents") ` +
  `FROM "OnlineCharge" c WHERE c."tenantId" = b."tenantId" ` +
  `AND ((c."bookingId" = b."id" AND c."imputedBookingId" IS NULL) OR c."imputedBookingId" = b."id") ` +
  `AND COALESCE(c."imputedKind", c."kind") = 'DEPOSIT' AND c."status" = 'PAID'), 0) ORDER BY 1 LIMIT 20`;
const DEPOSIT_DRIFT_M28 =
  `SELECT b."id" FROM "Booking" b WHERE b."onlineDepositCents" IS DISTINCT FROM booking_online_deposit_total(b."tenantId", b."id") ` +
  `ORDER BY 1 LIMIT 20`;

/**
 * Veredicto del drift de `Booking.onlineDepositCents` con la fórmula de M18 / M26 (`pre.M28.depositDrift`) o la de M28
 * (`post.M28.depositDrift`). Exportado para que el test lo corra en una tx con un drift forzado y ROLLBACK (B-4).
 */
export async function depositDriftCheck(tx: Tx, formula: "M18" | "M26" | "M28"): Promise<Pick<CheckRow, "status" | "detail">> {
  const r = await rows<{ id: string }>(tx, formula === "M18" ? DEPOSIT_DRIFT_M18 : formula === "M26" ? DEPOSIT_DRIFT_M26 : DEPOSIT_DRIFT_M28);
  if (r.length > 0) {
    const what = formula === "M28" ? "booking_online_deposit_total" : "la suma de sus señas";
    return fail(`${r.length}${r.length === 20 ? "+" : ""} turnos con onlineDepositCents ≠ ${what}: ${list(r.map((x) => x.id), 10)}`);
  }
  if (formula === "M28") return pass("0 turnos con drift");
  return pass(`0 turnos con drift (fórmula de ${formula === "M18" ? "M18: M26 va en el mismo deploy" : "M26"})`);
}

// M30 (BC1 · importar pacientes, 12-nov): RUNBOOK «M30 en prod». 2 tablas de staging con RLS de tenant
// (PatientImportBatch, PatientImportRow), 8 columnas en Patient (DEFAULT constante → solo catálogo), 12 CHECK, 4 FK (3
// compuestas por consultorio), el único NORMALIZADO del DNI (índice de expresión + parcial) y 4 parciales más, los 2
// únicos de email/teléfono BORRADOS (decisión 3 de Martin, la única parte no aditiva), 3 funciones y 2 triggers (el de
// Booking escribe Patient y AuditEvent). Definiciones EXACTAS (`pg_get_*def`, Docker local tras `migrate deploy`, como
// M24..M28): el único normalizado es la barrera contra el duplicado de C-IMP1 y el trigger toca la tabla caliente.
const M30_TABLES = ["PatientImportBatch", "PatientImportRow"] as const;
const M30_COLUMNS = [
  "Patient.sex",
  "Patient.otherPhones",
  "Patient.otherEmails",
  "Patient.importBatchId",
  "Patient.externalSource",
  "Patient.externalId",
  "Patient.autoAssignOnFirstBooking",
  "Patient.archivedReason",
] as const;
/** «udt NULLABLE default» (information_schema). Los 3 con DEFAULT constante: solo catálogo (atthasmissing). */
const M30_COLUMN_SHAPE: Record<(typeof M30_COLUMNS)[number], string> = {
  "Patient.sex": "text YES -",
  "Patient.otherPhones": "_text NO '{}'::text[]",
  "Patient.otherEmails": "_text NO '{}'::text[]",
  "Patient.importBatchId": "text YES -",
  "Patient.externalSource": "text YES -",
  "Patient.externalId": "text YES -",
  "Patient.autoAssignOnFirstBooking": "bool NO false",
  "Patient.archivedReason": "text YES -",
};
/** Las columnas de las 2 tablas nuevas, en orden (timestamp siempre con precisión 3). */
const M30_TABLE_COLUMN_SHAPE: Record<(typeof M30_TABLES)[number], Record<string, string>> = {
  PatientImportBatch: {
    id: "text NO -",
    tenantId: "text NO -",
    status: "text NO 'DRAFT'::text",
    source: "text NO -",
    fileKind: "text NO -",
    fileName: "text YES -",
    fileSha256: "text NO -",
    rowCount: "int4 NO -",
    mapping: "jsonb NO '{}'::jsonb",
    insurerMap: "jsonb NO '{}'::jsonb",
    counts: "jsonb NO '{}'::jsonb",
    assignPractitionerId: "text YES -",
    version: "int4 NO 0",
    createdById: "text NO -",
    createdAt: "timestamp NO CURRENT_TIMESTAMP",
    updatedAt: "timestamp NO -",
    committedAt: "timestamp YES -",
    committedById: "text YES -",
    undoUntil: "timestamp YES -",
    undoneAt: "timestamp YES -",
    undoneById: "text YES -",
    purgeAfter: "timestamp NO -",
    purgedAt: "timestamp YES -",
  },
  PatientImportRow: {
    id: "text NO -",
    tenantId: "text NO -",
    batchId: "text NO -",
    rowNumber: "int4 NO -",
    unitKey: "text NO -",
    externalId: "text YES -",
    source: "jsonb YES -",
    data: "jsonb YES -",
    kind: "text NO -",
    conflict: "text YES -",
    matchPatientId: "text YES -",
    plannedPatientId: "text NO -",
    decision: "text YES -",
    decidedById: "text YES -",
    decidedAt: "timestamp YES -",
    fillFields: "_text NO '{}'::text[]",
    warnings: "_text NO '{}'::text[]",
    keptReasons: "_text NO '{}'::text[]",
    status: "text NO 'PENDING'::text",
    resultPatientId: "text YES -",
    appliedAt: "timestamp YES -",
  },
};
const M30_CHECK_DEFS = {
  Patient_sex_check: `CHECK ((sex = ANY (ARRAY['FEMALE'::text, 'MALE'::text, 'X'::text, 'UNDISCLOSED'::text])))`,
  Patient_other_contacts_check: `CHECK (((cardinality("otherPhones") <= 5) AND (cardinality("otherEmails") <= 5)))`,
  Patient_external_check:
    `CHECK (((("externalSource" IS NULL) = ("externalId" IS NULL)) AND (("externalSource" IS NULL) OR ` +
    `("externalSource" = ANY (ARRAY['drapp'::text, 'csv'::text])))))`,
  Patient_autoassign_check:
    `CHECK (((NOT "autoAssignOnFirstBooking") OR (("importBatchId" IS NOT NULL) AND ("assignedPractitionerId" IS NULL))))`,
  Patient_archivedReason_check:
    `CHECK ((("archivedReason" IS NULL) OR (("archivedAt" IS NOT NULL) AND ("archivedReason" = 'import_undo'::text))))`,
  PatientImportBatch_status_check:
    `CHECK ((status = ANY (ARRAY['DRAFT'::text, 'COMMITTING'::text, 'COMMITTED'::text, 'UNDOING'::text, 'UNDONE'::text, 'DISCARDED'::text])))`,
  PatientImportBatch_source_check: `CHECK ((source = ANY (ARRAY['drapp'::text, 'generic'::text])))`,
  PatientImportBatch_fileKind_check: `CHECK (("fileKind" = ANY (ARRAY['csv'::text, 'xlsx'::text])))`,
  PatientImportBatch_rowCount_check: `CHECK ((("rowCount" >= 1) AND ("rowCount" <= 10000)))`,
  PatientImportRow_kind_check:
    `CHECK ((kind = ANY (ARRAY['NEW'::text, 'MERGED'::text, 'FILL'::text, 'SAME'::text, 'REACTIVATE'::text, 'CONFLICT'::text, 'ERROR'::text])))`,
  PatientImportRow_decision_check:
    `CHECK ((decision = ANY (ARRAY['KEEP'::text, 'NO_DNI'::text, 'DISCARD'::text, 'SAME_PERSON'::text, 'REACTIVATE'::text, ` +
    `'CREATE'::text, 'SPLIT'::text])))`,
  PatientImportRow_status_check:
    `CHECK ((status = ANY (ARRAY['PENDING'::text, 'NEEDS_REVIEW'::text, 'APPLIED'::text, 'SKIPPED'::text, 'UNDONE'::text, 'KEPT'::text])))`,
} as const;
const M30_CHECKS = Object.keys(M30_CHECK_DEFS) as (keyof typeof M30_CHECK_DEFS)[];
/** Los 5 CHECK + la FK que van sobre Patient (tabla que ya existe): los mira el `pre.M30.absent`. */
const M30_PATIENT_CONSTRAINTS = [
  "Patient_sex_check",
  "Patient_other_contacts_check",
  "Patient_external_check",
  "Patient_autoassign_check",
  "Patient_archivedReason_check",
  "Patient_importBatch_fkey",
] as const;
const M30_FK_DEFS = {
  Patient_importBatch_fkey:
    `FOREIGN KEY ("importBatchId", "tenantId") REFERENCES "PatientImportBatch"(id, "tenantId") ON DELETE RESTRICT`,
  PatientImportBatch_tenantId_fkey: `FOREIGN KEY ("tenantId") REFERENCES "Tenant"(id) ON UPDATE CASCADE ON DELETE CASCADE`,
  PatientImportBatch_assign_fkey:
    `FOREIGN KEY ("assignPractitionerId", "tenantId") REFERENCES "Practitioner"(id, "tenantId") ON DELETE RESTRICT`,
  PatientImportRow_batch_fkey: `FOREIGN KEY ("batchId", "tenantId") REFERENCES "PatientImportBatch"(id, "tenantId") ON DELETE CASCADE`,
} as const;
const M30_FKS = Object.keys(M30_FK_DEFS) as (keyof typeof M30_FK_DEFS)[];
/** El de expresión + los 4 parciales (drift aceptado) con su definición exacta; 3 son ÚNICOS. */
const M30_PARTIAL_DEFS = {
  Patient_tenantId_documentIdNorm_key:
    `CREATE UNIQUE INDEX "Patient_tenantId_documentIdNorm_key" ON public."Patient" USING btree ("tenantId", patient_dni_norm("documentId")) ` +
    `WHERE ("archivedAt" IS NULL)`,
  Patient_tenantId_external_key:
    `CREATE UNIQUE INDEX "Patient_tenantId_external_key" ON public."Patient" USING btree ("tenantId", "externalSource", "externalId") ` +
    `WHERE ("externalId" IS NOT NULL)`,
  Patient_tenantId_importBatchId_idx:
    `CREATE INDEX "Patient_tenantId_importBatchId_idx" ON public."Patient" USING btree ("tenantId", "importBatchId") WHERE ("importBatchId" IS NOT NULL)`,
  Patient_tenantId_missingDni_idx:
    `CREATE INDEX "Patient_tenantId_missingDni_idx" ON public."Patient" USING btree ("tenantId") WHERE (("documentId" IS NULL) AND ("archivedAt" IS NULL))`,
  PatientImportBatch_open_key:
    `CREATE UNIQUE INDEX "PatientImportBatch_open_key" ON public."PatientImportBatch" USING btree ("tenantId") ` +
    `WHERE (status = ANY (ARRAY['DRAFT'::text, 'COMMITTING'::text, 'UNDOING'::text]))`,
} as const;
const M30_PARTIALS = Object.keys(M30_PARTIAL_DEFS) as (keyof typeof M30_PARTIAL_DEFS)[];
const M30_UNIQUE_PARTIALS = ["Patient_tenantId_documentIdNorm_key", "Patient_tenantId_external_key", "PatientImportBatch_open_key"] as const;
/** Los índices nuevos sobre Patient (los mira el `pre.M30.absent`): los parciales + los 2 comunes de email/teléfono. */
const M30_PATIENT_INDEXES = [
  "Patient_tenantId_documentIdNorm_key",
  "Patient_tenantId_external_key",
  "Patient_tenantId_importBatchId_idx",
  "Patient_tenantId_missingDni_idx",
  "Patient_tenantId_email_idx",
  "Patient_tenantId_phone_idx",
] as const;
/** Todos los índices de M30 (PK + los de las 2 tablas + los de Patient), con `indisvalid`. */
const M30_INDEXES = [
  "PatientImportBatch_pkey",
  "PatientImportBatch_id_tenantId_key",
  "PatientImportBatch_open_key",
  "PatientImportRow_pkey",
  "PatientImportRow_batch_row_key",
  "PatientImportRow_batch_status_idx",
  ...M30_PATIENT_INDEXES,
] as const;
/** Decisión 3 de Martin (10-nov): los 2 únicos que M30 BORRA (el DROP va sin IF EXISTS: tienen que estar antes). */
const M30_DROPPED_KEYS = ["Patient_tenantId_email_key", "Patient_tenantId_phone_key"] as const;
const M30_PROCS = ["patient_dni_norm", "patient_import_guard", "booking_import_autoassign"] as const;
const M30_TRIGGER_DEFS = {
  Patient_import_guard:
    `CREATE TRIGGER "Patient_import_guard" BEFORE UPDATE OF "assignedPractitionerId", "archivedAt" ON public."Patient" ` +
    `FOR EACH ROW EXECUTE FUNCTION patient_import_guard()`,
  Booking_import_autoassign:
    `CREATE TRIGGER "Booking_import_autoassign" AFTER INSERT OR UPDATE OF "patientId" ON public."Booking" FOR EACH ROW ` +
    `WHEN ((new."patientId" IS NOT NULL)) EXECUTE FUNCTION booking_import_autoassign()`,
} as const;
const M30_TRIGGERS = Object.keys(M30_TRIGGER_DEFS) as (keyof typeof M30_TRIGGER_DEFS)[];
/**
 * El DNI normalizado de patient_dni_norm() escrito en línea (en el `--pre` la función todavía no existe). Tiene que ser
 * EXACTAMENTE el cuerpo de la función: si difieren, el precheck podría dar 0 grupos y el CREATE UNIQUE INDEX fallar igual.
 */
const M30_DNI_NORM_SQL = `NULLIF(pg_catalog.upper(pg_catalog.regexp_replace(COALESCE("documentId",''),'[^0-9A-Za-z]','','g')),'')`;

/**
 * Grupos de fichas NO archivadas del mismo consultorio con el mismo DNI normalizado («30.123.456» y «30123456»): con uno
 * solo, el CREATE UNIQUE INDEX de M30 falla con 23505 y el deploy cae (P3009). Devuelve ids de consultorio y conteos,
 * NUNCA el DNI (PHI). Exportado para que el test lo corra con un grupo forzado en una tx con ROLLBACK.
 */
export async function m30DniDuplicatesCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const r = await rows<{ t: string; g: unknown; n: unknown }>(
    tx,
    `SELECT "tenantId" AS t, count(*) AS g, sum(n) AS n FROM (
       SELECT "tenantId", count(*) AS n FROM "Patient"
        WHERE "archivedAt" IS NULL AND ${M30_DNI_NORM_SQL} IS NOT NULL
        GROUP BY "tenantId", ${M30_DNI_NORM_SQL} HAVING count(*) > 1) d
     GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 20`
  );
  if (r.length === 0) return pass("0 grupos: el único normalizado se puede crear");
  const groups = r.reduce((a, x) => a + num(x.g), 0);
  return fail(
    `${groups}${r.length === 20 ? "+" : ""} grupos de DNI repetido entre fichas vivas (consultorio: grupos/fichas): ` +
      `${list(r.map((x) => `${x.t}: ${num(x.g)}/${num(x.n)}`), 10)} → el consultorio archiva el duplicado o corrige el DNI antes del deploy`
  );
}

// M31 (F1 · ejercicios con imágenes 4:5 y link público, 13-nov): RUNBOOK «M31 en prod». 1 tabla con RLS de tenant
// (ExerciseImage), 3 columnas en Exercise ("updatedAt" con DEFAULT CURRENT_TIMESTAMP → solo catálogo) y 4 en
// PatientExerciseShare, 9 CHECK, 2 FK (1 compuesta por consultorio), el único DIFERIBLE de posición (drift aceptado) y
// los únicos Exercise(id, tenantId) —destino de la FK compuesta— y PatientExerciseShare(publicCode). Definiciones EXACTAS
// (`pg_get_*def`, Docker local tras `migrate deploy`, como M24..M30): la FK compuesta y el CHECK de la clave de Storage
// son la barrera entre consultorios con BYPASSRLS, y el código del link es lo único que separa un compartido de internet.
const M31_TABLE = "ExerciseImage";
const M31_COLUMNS = [
  "Exercise.updatedAt",
  "Exercise.defaultWeightGrams",
  "Exercise.defaultRestSeconds",
  "PatientExerciseShare.weightGrams",
  "PatientExerciseShare.restSeconds",
  "PatientExerciseShare.publicCode",
  "PatientExerciseShare.publicCodeIssuedAt",
] as const;
/** «udt NULLABLE default» (information_schema). "updatedAt" con DEFAULT estable: solo catálogo (atthasmissing). */
const M31_COLUMN_SHAPE: Record<(typeof M31_COLUMNS)[number], string> = {
  "Exercise.updatedAt": "timestamp NO CURRENT_TIMESTAMP",
  "Exercise.defaultWeightGrams": "int4 YES -",
  "Exercise.defaultRestSeconds": "int4 YES -",
  "PatientExerciseShare.weightGrams": "int4 YES -",
  "PatientExerciseShare.restSeconds": "int4 YES -",
  "PatientExerciseShare.publicCode": "text YES -",
  "PatientExerciseShare.publicCodeIssuedAt": "timestamp YES -",
};
/** Las columnas de ExerciseImage (timestamp siempre con precisión 3). */
const M31_TABLE_COLUMN_SHAPE: Record<string, string> = {
  id: "text NO -",
  tenantId: "text NO -",
  exerciseId: "text NO -",
  position: "int4 NO -",
  storageKey: "text NO -",
  mime: "text NO -",
  width: "int4 NO -",
  height: "int4 NO -",
  sizeBytes: "int4 NO -",
  caption: "text YES -",
  createdByUserId: "text NO -",
  createdAt: "timestamp NO CURRENT_TIMESTAMP",
  updatedAt: "timestamp NO -",
};
const M31_CHECK_DEFS = {
  Exercise_f1_defaults_check:
    `CHECK (((("defaultWeightGrams" IS NULL) OR (("defaultWeightGrams" >= 1) AND ("defaultWeightGrams" <= 300000))) AND ` +
    `(("defaultRestSeconds" IS NULL) OR (("defaultRestSeconds" >= 1) AND ("defaultRestSeconds" <= 900)))))`,
  ExerciseImage_position_check: `CHECK ((("position" >= 0) AND ("position" <= 9)))`,
  ExerciseImage_mime_check: `CHECK ((mime = ANY (ARRAY['image/jpeg'::text, 'image/png'::text])))`,
  ExerciseImage_dims_check: `CHECK ((((width >= 320) AND (width <= 4096)) AND ((height >= 320) AND (height <= 4096))))`,
  ExerciseImage_size_check: `CHECK ((("sizeBytes" >= 1) AND ("sizeBytes" <= 2097152)))`,
  ExerciseImage_caption_check: `CHECK (((caption IS NULL) OR ((char_length(caption) <= 140) AND (btrim(caption) <> ''::text))))`,
  ExerciseImage_storageKey_check:
    `CHECK ((starts_with("storageKey", (((('tenants/'::text || "tenantId") || '/exercises/'::text) || "exerciseId") || '/'::text)) ` +
    `AND (char_length("storageKey") <= 200) AND (POSITION(('..'::text) IN ("storageKey")) = 0)))`,
  PatientExerciseShare_f1_prescription_check:
    `CHECK (((("weightGrams" IS NULL) OR (("weightGrams" >= 1) AND ("weightGrams" <= 300000))) AND ` +
    `(("restSeconds" IS NULL) OR (("restSeconds" >= 1) AND ("restSeconds" <= 900)))))`,
  PatientExerciseShare_public_code_check:
    `CHECK (((("publicCode" IS NULL) = ("publicCodeIssuedAt" IS NULL)) AND (("publicCode" IS NULL) OR ` +
    `("publicCode" ~ '^[1-9A-HJ-NP-Za-km-z]{12}$'::text))))`,
} as const;
const M31_CHECKS = Object.keys(M31_CHECK_DEFS) as (keyof typeof M31_CHECK_DEFS)[];
/** Los 3 CHECK que van sobre tablas que YA existen (el resto nace con ExerciseImage): los mira el `pre.M31.absent`. */
const M31_EXISTING_TABLE_CHECKS = [
  "Exercise_f1_defaults_check",
  "PatientExerciseShare_f1_prescription_check",
  "PatientExerciseShare_public_code_check",
] as const;
const M31_FK_DEFS = {
  ExerciseImage_tenantId_fkey: `FOREIGN KEY ("tenantId") REFERENCES "Tenant"(id) ON UPDATE CASCADE ON DELETE CASCADE`,
  ExerciseImage_exercise_tenant_fkey: `FOREIGN KEY ("exerciseId", "tenantId") REFERENCES "Exercise"(id, "tenantId") ON DELETE CASCADE`,
} as const;
const M31_FKS = Object.keys(M31_FK_DEFS) as (keyof typeof M31_FK_DEFS)[];
/** Los índices de M31 con su definición exacta; todos menos el de búsqueda son ÚNICOS. */
const M31_INDEX_DEFS = {
  ExerciseImage_pkey: `CREATE UNIQUE INDEX "ExerciseImage_pkey" ON public."ExerciseImage" USING btree (id)`,
  ExerciseImage_exercise_position_key:
    `CREATE UNIQUE INDEX "ExerciseImage_exercise_position_key" ON public."ExerciseImage" USING btree ("exerciseId", "position")`,
  ExerciseImage_exerciseId_tenantId_idx:
    `CREATE INDEX "ExerciseImage_exerciseId_tenantId_idx" ON public."ExerciseImage" USING btree ("exerciseId", "tenantId")`,
  Exercise_id_tenantId_key: `CREATE UNIQUE INDEX "Exercise_id_tenantId_key" ON public."Exercise" USING btree (id, "tenantId")`,
  PatientExerciseShare_publicCode_key:
    `CREATE UNIQUE INDEX "PatientExerciseShare_publicCode_key" ON public."PatientExerciseShare" USING btree ("publicCode")`,
} as const;
const M31_INDEXES = Object.keys(M31_INDEX_DEFS) as (keyof typeof M31_INDEX_DEFS)[];
const M31_UNIQUE_INDEXES = [
  "ExerciseImage_pkey",
  "ExerciseImage_exercise_position_key",
  "Exercise_id_tenantId_key",
  "PatientExerciseShare_publicCode_key",
] as const;
/** Los 2 índices nuevos sobre tablas que YA existen: los mira el `pre.M31.absent`. */
const M31_EXISTING_TABLE_INDEXES = ["Exercise_id_tenantId_key", "PatientExerciseShare_publicCode_key"] as const;
/** El único de posición es una CONSTRAINT diferible (drift aceptado): el reorden permuta posiciones en una tx. */
const M31_DEFERRABLE = "ExerciseImage_exercise_position_key";
const M31_DEFERRABLE_DEF = `UNIQUE ("exerciseId", "position") DEFERRABLE INITIALLY DEFERRED`;
/** Bucket de las imágenes (C-EJ2: el de la media del catálogo, con el prefijo `tenants/`). Tope del server: 1,5 MB. */
const M31_BUCKET = "exercise-media";
const M31_MAX_UPLOAD_BYTES = 1_572_864;

/** Objetos de cada migración ya aplicada: el `--pre` los exige presentes (mismo inventario que el `--post`). */
const APPLIED_OBJECTS: Record<AppliedKey, Parameters<typeof present>[1]> = {
  M12: { columns: M12_COLUMNS, types: ["BookingCapMode", "BookingPaymentMethod"] },
  M14: { tables: M14_TABLES, types: M14_TYPES, columns: M14_COLUMNS, procs: ["patient_document_guard"] },
  M18: { tables: M18_TABLES, types: M18_TYPES, columns: ["Booking.onlineDepositCents"], procs: ["online_charge_guard", "online_charge_sync_booking"] },
  M17: { tables: ["ReceptionDisplay"], types: M17_TYPES },
  M15: { tables: M15_TABLES, types: M15_TYPES, columns: M15_COLUMNS },
  M16: { tables: ["SaasAdjustment"], types: M16_TYPES, columns: M16_COLUMNS, procs: ["saas_adjustment_guard"] },
  M19: { tables: ["SupportTicketNote"], types: M19_TYPES, columns: M19_COLUMNS },
  M20: { columns: M20_COLUMNS },
  M21: { tables: M21_TABLES, columns: M21_COLUMNS, procs: ["practitioner_revenue_share_guard"] },
  M22: { columns: M22_COLUMNS },
  M23: { columns: M23_COLUMNS, procs: M23_PROCS },
  M24: { columns: M24_COLUMNS },
};

const M16_CHECKS_EXISTING = [
  "SaasSubscription_cancel_check", "SaasSubscription_pendingPlan_check", "SaasSubscription_mpPending_check",
  "SaasCharge_breakdown_check", "SaasCharge_checkout_check", "SaasPayment_mpPayload_check", "SaasPayment_source_mp_check",
] as const;
const M16_PARTIAL = ["SaasSubscription_pendingPlan_idx", "SaasSubscription_cancel_idx", "SaasAdjustment_pending_idx"] as const;

/** Tablas nuevas de la tanda: las que el rol de la app tiene que poder leer (DEFAULT PRIVILEGES) y anon nunca. */
const NEW_TABLES = [
  ...M14_TABLES, ...M18_TABLES, "ReceptionDisplay", ...M15_TABLES, "SaasAdjustment", ...M21_TABLES, ...M27_TABLES, M28_TABLE,
  ...M30_TABLES, M31_TABLE,
] as const;

/** Buckets privados que el código usa (EXTERNAL-CONFIG §0.11 y PL-2b). Límites solo donde el RUNBOOK los fija. */
const BUCKETS: readonly { id: string; limit?: number; mimes?: readonly string[] }[] = [
  { id: "patient-documents", limit: 10 * 1024 * 1024, mimes: ["application/pdf"] },
  { id: "practice-assets", limit: 1024 * 1024, mimes: ["image/jpeg", "image/png"] },
  { id: "patient-files", limit: 25 * 1024 * 1024 },
  { id: "billing-receipts" },
];

// ─── estado de migraciones ──────────────────────────────────────────────────

type MigRow = { migration_name: string; finished_at: Date | null; rolled_back_at: Date | null; checksum: string };

/** Carpetas de `prisma/migrations` con `migration.sql` (lo que `migrate deploy` conoce), en orden. */
export function repoMigrations(dir: string): string[] {
  if (!existsSync(dir)) throw new Error(`no existe ${dir}`);
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(path.join(dir, d.name, "migration.sql")))
    .map((d) => d.name)
    .sort();
}

export function fileSha256(dir: string, name: string): string {
  return createHash("sha256").update(readFileSync(path.join(dir, name, "migration.sql"))).digest("hex");
}

/** Mayor de `pg_dump --version` («pg_dump (PostgreSQL) 17.2 (Homebrew)» → 17). */
export function parsePgDumpMajor(v: string | null): number | null {
  const m = v ? /pg_dump \(PostgreSQL\) (\d+)/.exec(v) : null;
  return m ? Number(m[1]) : null;
}

type MigState = {
  repo: string[];
  db: MigRow[];
  applied: Set<string>;
  failed: MigRow[];
  rolledBack: MigRow[];
  pending: string[];
  unknownInDb: string[];
};

async function loadMigState(tx: Tx, dir: string): Promise<MigState> {
  const repo = repoMigrations(dir);
  const exists = (await scalar(tx, `SELECT count(*) AS n FROM pg_class WHERE oid = to_regclass('public._prisma_migrations')`)) > 0;
  const db = exists
    ? await rows<MigRow>(tx, `SELECT migration_name, finished_at, rolled_back_at, checksum FROM _prisma_migrations ORDER BY started_at`)
    : [];
  const applied = new Set(db.filter((r) => r.finished_at && !r.rolled_back_at).map((r) => r.migration_name));
  const failed = db.filter((r) => !r.finished_at && !r.rolled_back_at);
  const rolledBack = db.filter((r) => r.rolled_back_at && !applied.has(r.migration_name));
  const pending = repo.filter((n) => !applied.has(n));
  const repoSet = new Set(repo);
  const unknownInDb = [...applied].filter((n) => !repoSet.has(n)).sort();
  return { repo, db, applied, failed, rolledBack, pending, unknownInDb };
}

// ─── chequeos comunes ───────────────────────────────────────────────────────

async function commonChecks(c: Collector, tx: Tx, o: PrecheckOptions, phase: string): Promise<void> {
  await c.check(`${phase}.role.bypassrls`, "base", "Rol de la conexión y BYPASSRLS", async () => {
    const r = await rows<{ u: string; b: boolean; s: boolean }>(
      tx,
      `SELECT current_user AS u, r.rolbypassrls AS b, r.rolsuper AS s FROM pg_roles r WHERE r.rolname = current_user`
    );
    const x = r[0];
    if (!x) return fail("no se pudo leer el rol actual");
    // Sin BYPASSRLS las tablas con FORCE RLS se ven vacías: los conteos de abajo darían 0 «buenos» que no son ciertos.
    return x.b || x.s
      ? pass(`rol ${x.u}: ${x.s ? "superusuario" : "BYPASSRLS"} (conteos reales)`)
      : fail(`rol ${x.u} sin BYPASSRLS: usá la conexión owner (DIRECT_URL); con RLS los conteos dan 0 falsos`);
  });
  await c.check(`${phase}.server.version`, "base", "Versión del server (≥ 13)", async () => {
    const n = await scalar(tx, `SELECT current_setting('server_version_num')::int AS n`);
    const major = Math.floor(n / 10000);
    return n >= 130000 ? pass(`PostgreSQL ${major} (${n})`) : fail(`PostgreSQL ${major}: M14 exige ≥ 13`);
  });
  await c.check("dataapi.anon", "base", "Data API: anon/authenticated sin privilegios sobre public", async () => {
    const roles = (await rows<{ r: string }>(tx, `SELECT rolname AS r FROM pg_roles WHERE rolname IN ('anon','authenticated') ORDER BY 1`)).map(
      (x) => x.r
    );
    if (roles.length === 0) return skip("no existen los roles anon/authenticated (no es Supabase)");
    // AUDIT `data-api-anon-sin-rls`: con la Data API exponiendo `public`, la anon key leía y escribía las tablas
    // sin RLS. M2 revocó los grants; esto confirma que ninguno volvió (un GRANT a mano, un DEFAULT PRIVILEGES).
    const r = await rows<{ x: string }>(
      tx,
      `SELECT r.rolname || ':' || c.relname AS x FROM pg_roles r CROSS JOIN pg_class c
        WHERE r.rolname = ANY($1::text[]) AND c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p','v','m','f')
          AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        ORDER BY 1`,
      roles
    );
    return r.length === 0
      ? pass(`${roles.join(" y ")} sin privilegios sobre ninguna tabla de public`)
      : fail(`${r.length} privilegios de la Data API sobre public (revocalos / sacá public de la Data API): ${list(r.map((x) => x.x), 10)}`);
  });
}

// ─── --pre ──────────────────────────────────────────────────────────────────

async function preChecks(c: Collector, tx: Tx, o: PrecheckOptions, ms: MigState): Promise<void> {
  await c.check("pre.migrations.failed", "base", "_prisma_migrations: ninguna fallida", async () => {
    if (ms.failed.length > 0) {
      return fail(`fallidas sin resolver (P3009, el deploy no avanza): ${list(ms.failed.map((r) => r.migration_name))}`);
    }
    // Una rolled back que después se re-aplicó es historia (RUNBOOK §2.4, P3009 por lock_timeout): solo se avisa.
    return ms.rolledBack.length > 0
      ? warn(`rolled back sin re-aplicar: ${list(ms.rolledBack.map((r) => r.migration_name))}`)
      : pass(`${ms.applied.size} aplicadas, ninguna fallida ni rolled back`);
  });

  const expected = new Set<string>(PENDING_MIGRATIONS.map((m) => m.name));
  await c.check("pre.migrations.pending", "base", "Pendientes ⊆ M25, M26, M27, M28, M30, M31 (CF4 + CF5 + PP + BC1 + F1; M12..M24 ya aplicadas)", async () => {
    const unexpected = ms.pending.filter((n) => !expected.has(n));
    if (unexpected.length > 0) {
      return fail(`pendientes que NO son de esta salida (revisar antes de deployar): ${list(unexpected)}`);
    }
    if (ms.unknownInDb.length > 0) {
      return warn(`${ms.pending.length} pendientes; la base tiene aplicadas migraciones que el repo no conoce: ${list(ms.unknownInDb)}`);
    }
    const keys = PENDING_MIGRATIONS.filter((m) => ms.pending.includes(m.name)).map((m) => m.key);
    return pass(`${ms.pending.length} pendientes${keys.length ? `: ${keys.join(" → ")}` : " (la base ya está al día)"}`);
  });

  await c.check("pre.repo.checksums", "base", "Repo: migration.sql de M12..M31 = el sha256 verificado en local", async () => {
    const bad = TRACKED_MIGRATIONS.filter((m) => fileSha256(o.migrationsDir, m.name) !== m.sha256).map((m) => m.key);
    return bad.length === 0
      ? pass(`los ${TRACKED_MIGRATIONS.length} sha256 coinciden con el RUNBOOK y los handoffs`)
      : fail(`migration.sql cambiado: ${bad.join(", ")}`);
  });

  // Ya aplicadas (M12..M24): el reset de prod (M12..M19), el push de CF2 (M20, M21) y el de CF3 (M22..M24). Pendiente
  // o con otro checksum = prod no es lo que creemos.
  for (const m of APPLIED_MIGRATIONS) {
    const row = ms.db.find((r) => r.migration_name === m.name && r.finished_at && !r.rolled_back_at);
    c.add(
      `pre.state.${m.key}`,
      m.key,
      `${m.key} ${m.name}`,
      !row
        ? fail("pendiente: tenía que estar aplicada (reset del 29/30-oct, push de CF2 del 02-nov o de CF3 del 05-nov); frená y revisá _prisma_migrations")
        : row.checksum !== m.sha256
          ? fail(`ya aplicada pero con otro checksum (${row.checksum.slice(0, 12)}… ≠ ${m.sha256.slice(0, 12)}…): el SQL de prod no es el del repo`)
          : pass(`ya aplicada (${row.finished_at ? new Date(row.finished_at).toISOString().slice(0, 16) + "Z" : "?"}) con el checksum verificado`)
    );
    await c.check(`pre.${m.key}.present`, m.key, `${m.key}: sus objetos existen`, () => present(tx, APPLIED_OBJECTS[m.key]));
  }

  // Pendientes (M25, M26, M27, M28, M30, M31): la que ya está aplicada no tiene nada que aplicar y sus prechecks se saltean.
  for (const m of PENDING_MIGRATIONS) {
    const row = ms.db.find((r) => r.migration_name === m.name && r.finished_at && !r.rolled_back_at);
    c.add(
      `pre.state.${m.key}`,
      m.key,
      `${m.key} ${m.name}`,
      ms.pending.includes(m.name)
        ? pass("pendiente: la aplica este deploy")
        : warn(`ya aplicada (${row?.finished_at ? new Date(row.finished_at).toISOString().slice(0, 16) + "Z" : "?"}): no hay nada que aplicar; sus prechecks se saltean`)
    );
  }
  const run = (key: PendingKey) => o.evaluateApplied === true || ms.pending.includes(PENDING_MIGRATIONS.find((m) => m.key === key)!.name);
  const gate = async (id: string, key: PendingKey, title: string, fn: () => Promise<Verdict>) => {
    if (!run(key)) c.add(id, key, title, skip(`${key} ya aplicada`));
    else await c.check(id, key, title, fn);
  };

  // M25 (RUNBOOK «M25 en prod»). Sin precheck de datos: el CHECK es sobre una columna nueva (NULL al crearse) y el
  // DEFAULT llena updatedAt sin tocar filas, así que ninguna fila existente puede violar nada.
  await gate("pre.M25.absent", "M25", "M25: Service.updatedAt, UserPreferences.notificationPrefs y su CHECK no existen", () =>
    allOf(
      () => absent(tx, { columns: M25_COLUMNS }),
      async () => {
        const r = await rows<{ n: string }>(
          tx,
          `SELECT conname AS n FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conname = ANY($1::text[]) ORDER BY 1`,
          [...M25_CHECKS]
        );
        return r.length === 0 ? pass("ni el CHECK") : fail(`ya existen (a mano o la migración quedó a medias): ${list(r.map((x) => `CHECK ${x.n}`))}`);
      }
    )
  );
  // La última aplicada tiene que ser M24: si prod tiene otra al final (una migración a mano, un deploy de otra rama),
  // el estado no es el que este runbook supone. `pre.migrations.pending` ya frena pendientes ajenas; esto frena lo
  // aplicado de más.
  await gate("pre.M25.lastMigration", "M25", `M25: la última migración aplicada es ${LAST_APPLIED_BEFORE_PENDING}`, async () => {
    const last = await rows<{ n: string }>(
      tx,
      `SELECT migration_name AS n FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
        ORDER BY finished_at DESC LIMIT 1`
    );
    const got = last[0]?.n ?? "ninguna";
    return got === LAST_APPLIED_BEFORE_PENDING
      ? pass(`última = ${got}`)
      : fail(`última = ${got} (≠ ${LAST_APPLIED_BEFORE_PENDING}): prod no está donde el runbook supone`);
  });

  // M26 (RUNBOOK «M26 en prod»). Columnas, CHECK, FKs e índice nuevos no existen todavía.
  await gate("pre.M26.absent", "M26", "M26: las 4 columnas imputed*, su CHECK, las 2 FK y el índice parcial no existen", () =>
    allOf(
      () => absent(tx, { columns: M26_COLUMNS }),
      async () => {
        const r = await rows<{ n: string }>(
          tx,
          `SELECT conname AS n FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conname = ANY($1::text[])
           UNION ALL
           SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = $2
           ORDER BY 1`,
          [M26_NEW_CHECK, ...M26_FKS],
          M26_INDEX
        );
        return r.length === 0
          ? pass("ni el CHECK, ni las 2 FK, ni el índice")
          : fail(`ya existen (a mano o la migración quedó a medias): ${list(r.map((x) => x.n))}`);
      }
    )
  );
  // La última aplicada: M25 si CF4 ya se pusheó; M24 si M25 sigue pendiente (entonces van las dos en el mismo deploy).
  await gate("pre.M26.lastMigration", "M26", "M26: la última migración aplicada es M25 (o M24 si M25 va en el mismo deploy)", async () => {
    const m25 = PENDING_MIGRATIONS.find((m) => m.key === "M25")!.name;
    const want = ms.pending.includes(m25) ? LAST_APPLIED_BEFORE_PENDING : m25;
    const last = await rows<{ n: string }>(
      tx,
      `SELECT migration_name AS n FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
        ORDER BY finished_at DESC LIMIT 1`
    );
    const got = last[0]?.n ?? "ninguna";
    return got === want
      ? pass(`última = ${got}${want === LAST_APPLIED_BEFORE_PENDING ? " (M25 y M26 van juntas, en ese orden)" : ""}`)
      : fail(`última = ${got} (≠ ${want}): prod no está donde el runbook supone`);
  });
  // M26 reemplaza las dos funciones de M18 con CREATE OR REPLACE: tienen que ser las de M18 tal cual. Un parche a mano
  // se perdería sin aviso (y el cuerpo nuevo de M26 copia el de M18 literal).
  await gate("pre.M26.md5", "M26", "M26: online_charge_guard() y online_charge_sync_booking() son las de M18 (md5)", async () => {
    const bad: string[] = [];
    const ok: string[] = [];
    for (const p of ["online_charge_guard", "online_charge_sync_booking"] as const) {
      const got = await md5Of(tx, p);
      if (got.length !== 1) bad.push(`${p}(): ${got.length === 0 ? "no existe" : `${got.length} sobrecargas`}`);
      else if (got[0] !== M18_MD5[p]) bad.push(`${p}() md5 ${got[0]} (≠ ${M18_MD5[p]} de M18): alguien la cambió a mano`);
      else ok.push(`${p} = ${got[0]}`);
    }
    return bad.length === 0 ? pass(ok.join(" · ")) : fail(list(bad));
  });
  // El CHECK nuevo de anulación es superconjunto del de M18: con los 5 motivos de M18 ninguna fila lo viola.
  await gate("pre.M26.cancelReasons", "M26", "M26: los motivos de anulación de OnlineCharge son los 5 de M18", async () => {
    const r = await rows<{ reason: string; n: unknown }>(
      tx,
      `SELECT "cancelReason" AS reason, count(*) AS n FROM "OnlineCharge" WHERE "cancelReason" IS NOT NULL GROUP BY 1 ORDER BY 1`
    );
    const extra = r.filter((x) => !(M18_CANCEL_REASONS as readonly string[]).includes(x.reason));
    return extra.length === 0
      ? pass(r.length === 0 ? "ningún cobro anulado todavía" : list(r.map((x) => `${x.reason}: ${num(x.n)}`)))
      : fail(`motivos fuera del CHECK de M18 (el ADD CONSTRAINT de M26 fallaría): ${list(extra.map((x) => `${x.reason}: ${num(x.n)}`))}`);
  });
  // Las FK nuevas toman SHARE ROW EXCLUSIVE sobre Booking hasta el COMMIT: una reserva del turnero en curso (pasarela de
  // 15 min + 10 de margen, D-CF4-11) frena su webhook unos segundos o hace caer el deploy por lock_timeout. WARN: esperá.
  await gate("pre.M26.liveHolds", "M26", "M26: reservas online pagándose ahora (turnero, últimos 25 min)", async () => {
    const n = await scalar(
      tx,
      `SELECT count(*) AS n FROM "Booking" WHERE status = 'PENDING' AND "idempotencyKey" LIKE 'pub:%'
          AND "createdAt" > (now() AT TIME ZONE 'UTC') - interval '25 minutes'`
    );
    return n === 0 ? pass("ninguna: buen momento para migrar") : warn(`${n} reservas online en la pasarela: esperá a que se resuelvan y repetí`);
  });

  // M27 (RUNBOOK «M27 en prod»). Tablas, columnas, función y los CHECK sobre Tenant/Patient no existen todavía. Sin
  // precheck de datos de los CHECK nuevos: todos van sobre columnas NUEVAS (NULL al crearse) o tablas nuevas, así que
  // ninguna fila existente puede violarlos (no hay un «domicilio a medias» posible antes de M27).
  await gate("pre.M27.absent", "M27", "M27: las 5 tablas, las 12 columnas de Tenant/Patient/Booking, las 2 funciones y sus 4 CHECK no existen", () =>
    allOf(
      () => absent(tx, { tables: M27_TABLES, columns: M27_COLUMNS, procs: M27_PROCS }),
      async () => {
        const r = await rows<{ n: string }>(
          tx,
          `SELECT conname AS n FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conname = ANY($1::text[]) ORDER BY 1`,
          [...M27_EXISTING_TABLE_CHECKS]
        );
        return r.length === 0 ? pass("ni los 4 CHECK de Tenant/Patient") : fail(`ya existen (a mano o la migración quedó a medias): ${list(r.map((x) => `CHECK ${x.n}`))}`);
      }
    )
  );
  // La última aplicada es la anterior a la PRIMERA pendiente de esta salida (todas van en el mismo deploy, en orden):
  // M26 si CF4 y CF5 ya se pushearon; M25 o M24 si siguen pendientes.
  await gate("pre.M27.lastMigration", "M27", "M27: la última migración aplicada es la anterior a la primera pendiente (M26, M25 o M24)", async () => {
    const own = PENDING_MIGRATIONS.findIndex((m) => m.key === "M27");
    const first = PENDING_MIGRATIONS.findIndex((m) => ms.pending.includes(m.name));
    const at = first === -1 || first > own ? own : first;
    const want = at === 0 ? LAST_APPLIED_BEFORE_PENDING : PENDING_MIGRATIONS[at - 1].name;
    const last = await rows<{ n: string }>(
      tx,
      `SELECT migration_name AS n FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
        ORDER BY finished_at DESC LIMIT 1`
    );
    const got = last[0]?.n ?? "ninguna";
    const together = PENDING_MIGRATIONS.slice(at, own + 1).map((m) => m.key);
    return got === want
      ? pass(`última = ${got}${together.length > 1 ? ` (${together.join(" → ")} van juntas, en ese orden)` : ""}`)
      : fail(`última = ${got} (≠ ${want}): prod no está donde el runbook supone`);
  });
  // Lo que M27 da por sentado del esquema vivo: el destino de las 2 FK compuestas (único Patient(id, tenantId) de M1),
  // la función de las policies de tenant y el valor 'EXERCISE' del enum que compara el trigger. Si falta algo, el
  // deploy falla a mitad de la tx (P3009): mejor saberlo antes.
  await gate("pre.M27.targets", "M27", "M27: Patient_id_tenantId_key único, app_current_tenant_id() y ExerciseKind.EXERCISE existen", async () => {
    const r = await rows<{ uniq: boolean | null; fn: unknown; kind: unknown }>(
      tx,
      `SELECT (SELECT i.indisunique AND i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
                WHERE c.relnamespace = 'public'::regnamespace AND c.relname = 'Patient_id_tenantId_key') AS uniq,
              (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'app_current_tenant_id') AS fn,
              (SELECT count(*) FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
                WHERE t.typnamespace = 'public'::regnamespace AND t.typname = 'ExerciseKind' AND e.enumlabel = 'EXERCISE') AS kind`
    );
    const x = r[0];
    const bad: string[] = [];
    if (!x?.uniq) bad.push("Patient_id_tenantId_key no existe o no es único y válido (destino de las FK compuestas)");
    if (num(x?.fn) !== 1) bad.push(`app_current_tenant_id(): ${num(x?.fn)} definiciones (se espera 1)`);
    if (num(x?.kind) !== 1) bad.push("ExerciseKind sin 'EXERCISE' (lo compara el trigger)");
    return bad.length === 0 ? pass("destino de las FK, función de las policies y enum presentes") : fail(list(bad));
  });

  // M28 (RUNBOOK «M28 en prod»). Columnas, tabla, funciones nuevas y los CHECK/FK/parciales sobre tablas que ya existen
  // no existen todavía. Sin precheck de datos de los CHECK nuevos: van sobre columnas NUEVAS (NULL o el DEFAULT
  // 'PER_BOOKING' al crearse) o sobre la tabla nueva: ninguna fila existente puede violarlos.
  await gate("pre.M28.absent", "M28", "M28: OnlineChargeAllocation, las 3 columnas, las 4 funciones nuevas, 3 CHECK, 3 FK y 2 parciales no existen", () =>
    allOf(
      () => absent(tx, { tables: [M28_TABLE], columns: M28_COLUMNS, procs: M28_NEW_PROCS }),
      async () => {
        const r = await rows<{ n: string }>(
          tx,
          `SELECT conname AS n FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conname = ANY($1::text[])
           UNION ALL
           SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = ANY($2::text[])
           ORDER BY 1`,
          [...M28_EXISTING_TABLE_CHECKS, ...M28_EXISTING_TABLE_FKS],
          [...M28_PARTIALS]
        );
        return r.length === 0
          ? pass("ni los 3 CHECK, ni las 3 FK de OnlineCharge, ni los 2 parciales")
          : fail(`ya existen (a mano o la migración quedó a medias): ${list(r.map((x) => x.n))}`);
      }
    )
  );
  // La última aplicada es la anterior a la PRIMERA pendiente de esta salida (todas van en el mismo deploy, en orden).
  await gate("pre.M28.lastMigration", "M28", "M28: la última migración aplicada es la anterior a la primera pendiente (M27, M26, M25 o M24)", async () => {
    const own = PENDING_MIGRATIONS.findIndex((m) => m.key === "M28");
    const first = PENDING_MIGRATIONS.findIndex((m) => ms.pending.includes(m.name));
    const at = first === -1 || first > own ? own : first;
    const want = at === 0 ? LAST_APPLIED_BEFORE_PENDING : PENDING_MIGRATIONS[at - 1].name;
    const last = await rows<{ n: string }>(
      tx,
      `SELECT migration_name AS n FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
        ORDER BY finished_at DESC LIMIT 1`
    );
    const got = last[0]?.n ?? "ninguna";
    const together = PENDING_MIGRATIONS.slice(at, own + 1).map((m) => m.key);
    return got === want
      ? pass(`última = ${got}${together.length > 1 ? ` (${together.join(" → ")} van juntas, en ese orden)` : ""}`)
      : fail(`última = ${got} (≠ ${want}): prod no está donde el runbook supone`);
  });
  // M28 reemplaza las dos funciones de OnlineCharge con CREATE OR REPLACE: tienen que ser las de M26 (o las de M18 si
  // M26 va en el mismo deploy). Un parche a mano se perdería sin aviso.
  await gate("pre.M28.md5", "M28", "M28: online_charge_guard() y online_charge_sync_booking() son las de M26 (o las de M18 si M26 va junto)", async () => {
    const m26Pending = ms.pending.includes(PENDING_MIGRATIONS.find((m) => m.key === "M26")!.name);
    const want = m26Pending ? M18_MD5 : M26_MD5;
    const of = m26Pending ? "M18" : "M26";
    const bad: string[] = [];
    const ok: string[] = [];
    for (const p of ["online_charge_guard", "online_charge_sync_booking"] as const) {
      const got = await md5Of(tx, p);
      if (got.length !== 1) bad.push(`${p}(): ${got.length === 0 ? "no existe" : `${got.length} sobrecargas`}`);
      else if (got[0] !== want[p]) bad.push(`${p}() md5 ${got[0]} (≠ ${want[p]} de ${of}): alguien la cambió a mano`);
      else ok.push(`${p} = ${got[0]} (${of})`);
    }
    return bad.length === 0 ? pass(ok.join(" · ")) : fail(list(bad));
  });
  // Lo que M28 da por sentado del esquema vivo: los destinos de las FK compuestas (únicos de M1 y de EV2) y la función
  // de la policy de tenant. Si falta algo, el deploy falla a mitad de la tx (P3009): mejor saberlo antes.
  await gate("pre.M28.fkTargets", "M28", "M28: TreatmentProgram_id_{tenantId,patientId}_key, Booking_id_tenantId_patientId_key y app_current_tenant_id() existen", async () => {
    const r = await rows<{ n: string; ok: boolean }>(
      tx,
      `SELECT c.relname AS n, (i.indisunique AND i.indisvalid) AS ok FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
        WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[])`,
      ["TreatmentProgram_id_tenantId_key", "TreatmentProgram_id_patientId_key", "Booking_id_tenantId_patientId_key"]
    );
    const fn = await scalar(tx, `SELECT count(*) AS n FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'app_current_tenant_id'`);
    const bad: string[] = [];
    for (const n of ["TreatmentProgram_id_tenantId_key", "TreatmentProgram_id_patientId_key", "Booking_id_tenantId_patientId_key"]) {
      if (!r.find((x) => x.n === n && x.ok)) bad.push(`${n} no existe o no es único y válido (destino de una FK compuesta)`);
    }
    if (fn !== 1) bad.push(`app_current_tenant_id(): ${fn} definiciones (se espera 1)`);
    return bad.length === 0 ? pass("los 3 destinos de las FK compuestas y la función de las policies presentes") : fail(list(bad));
  });
  // Con 0 asignaciones, la fórmula nueva da EXACTAMENTE lo de hoy en cada turno: si algún turno ya no coincide con la
  // suma vigente, el primer recálculo de M28 lo cambiaría en silencio (y movería su updatedAt). Frenar y entender antes.
  await gate("pre.M28.depositDrift", "M28", "M28: Booking.onlineDepositCents = la suma de señas vigente en todos los turnos (tiene que dar 0)", async () => {
    const m26Pending = ms.pending.includes(PENDING_MIGRATIONS.find((m) => m.key === "M26")!.name);
    return depositDriftCheck(tx, m26Pending ? "M18" : "M26");
  });

  // M30 (RUNBOOK «M30 en prod»). Tablas, columnas, funciones y los CHECK/FK/índices sobre Patient no existen todavía. Los
  // CHECK nuevos van sobre columnas NUEVAS (NULL / '{}' / false al crearse) o tablas nuevas: ninguna fila existente puede
  // violarlos. Lo que SÍ depende de los datos de hoy es el único normalizado del DNI (`pre.M30.dniDuplicates`).
  await gate("pre.M30.absent", "M30", "M30: las 2 tablas, las 8 columnas de Patient, las 3 funciones y sus 6 constraints y 6 índices sobre Patient no existen", () =>
    allOf(
      () => absent(tx, { tables: M30_TABLES, columns: M30_COLUMNS, procs: M30_PROCS }),
      async () => {
        const r = await rows<{ n: string }>(
          tx,
          `SELECT conname AS n FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conname = ANY($1::text[])
           UNION ALL
           SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = ANY($2::text[])
           ORDER BY 1`,
          [...M30_PATIENT_CONSTRAINTS],
          [...M30_PATIENT_INDEXES]
        );
        return r.length === 0
          ? pass("ni los 6 constraints ni los 6 índices de Patient")
          : fail(`ya existen (a mano o la migración quedó a medias): ${list(r.map((x) => x.n))}`);
      }
    )
  );
  // La última aplicada es la anterior a la PRIMERA pendiente de esta salida (todas van en el mismo deploy, en orden): M28
  // si develop ya se pusheó; M27..M24 si siguen pendientes.
  await gate("pre.M30.lastMigration", "M30", "M30: la última migración aplicada es la anterior a la primera pendiente (M28, M27, M26, M25 o M24)", async () => {
    const own = PENDING_MIGRATIONS.findIndex((m) => m.key === "M30");
    const first = PENDING_MIGRATIONS.findIndex((m) => ms.pending.includes(m.name));
    const at = first === -1 || first > own ? own : first;
    const want = at === 0 ? LAST_APPLIED_BEFORE_PENDING : PENDING_MIGRATIONS[at - 1].name;
    const last = await rows<{ n: string }>(
      tx,
      `SELECT migration_name AS n FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
        ORDER BY finished_at DESC LIMIT 1`
    );
    const got = last[0]?.n ?? "ninguna";
    const together = PENDING_MIGRATIONS.slice(at, own + 1).map((m) => m.key);
    return got === want
      ? pass(`última = ${got}${together.length > 1 ? ` (${together.join(" → ")} van juntas, en ese orden)` : ""}`)
      : fail(`última = ${got} (≠ ${want}): prod no está donde el runbook supone`);
  });
  // Lo que M30 da por sentado del esquema vivo: el destino de la FK compuesta del profesional asignado (único de M9), la
  // función de las policies, gen_random_uuid() (el id del audit del trigger; core desde PG 13) y la policy de AuditEvent
  // que deja escribir al trigger bajo kinesoft_app. Si falta algo, el deploy falla a mitad de la tx (P3009) o el trigger
  // tira en el primer turno de un importado.
  await gate("pre.M30.targets", "M30", "M30: Practitioner_id_tenantId_key, app_current_tenant_id(), gen_random_uuid() y AuditEvent_tenant_isolation existen", async () => {
    const r = await rows<{ uniq: boolean | null; fn: unknown; uuid: string | null; pol: unknown }>(
      tx,
      `SELECT (SELECT i.indisunique AND i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
                WHERE c.relnamespace = 'public'::regnamespace AND c.relname = 'Practitioner_id_tenantId_key') AS uniq,
              (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'app_current_tenant_id') AS fn,
              to_regprocedure('gen_random_uuid()')::text AS uuid,
              (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'AuditEvent'
                  AND policyname = 'AuditEvent_tenant_isolation' AND cmd = 'ALL') AS pol`
    );
    const x = r[0];
    const bad: string[] = [];
    if (!x?.uniq) bad.push("Practitioner_id_tenantId_key no existe o no es único y válido (destino de PatientImportBatch_assign_fkey)");
    if (num(x?.fn) !== 1) bad.push(`app_current_tenant_id(): ${num(x?.fn)} definiciones (se espera 1)`);
    if (!x?.uuid) bad.push("gen_random_uuid() no existe (PG < 13): el trigger del primer turno no podría auditar");
    if (num(x?.pol) !== 1) bad.push("AuditEvent sin la policy FOR ALL de tenant: el trigger no podría auditar bajo kinesoft_app");
    return bad.length === 0 ? pass("destino de la FK, función de las policies, gen_random_uuid() y policy de AuditEvent presentes") : fail(list(bad));
  });
  // El DROP INDEX de los 2 únicos va SIN IF EXISTS a propósito: tienen que estar. Si alguien los borró o renombró a mano,
  // prod no es lo que el runbook supone (y el deploy caería a mitad de la tx).
  await gate("pre.M30.contactKeys", "M30", "M30: los únicos Patient_tenantId_email_key y _phone_key existen (M30 los borra: decisión 3 de Martin)", async () => {
    const r = await rows<{ n: string; ok: boolean }>(
      tx,
      `SELECT c.relname AS n, (i.indisunique AND i.indisvalid) AS ok FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
        WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[])`,
      [...M30_DROPPED_KEYS]
    );
    const bad = M30_DROPPED_KEYS.filter((n) => !r.find((x) => x.n === n && x.ok));
    return bad.length === 0
      ? pass("los 2 únicos están (el DROP de M30 no falla)")
      : fail(`faltan o no son únicos: ${list(bad)} → prod no es lo que el runbook supone; frená y revisá`);
  });
  // C-IMP1: el único normalizado se crea sobre los datos de hoy. Un grupo de DNI repetido entre fichas vivas (con y sin
  // puntos) hace caer el deploy: el consultorio lo resuelve (archivar el duplicado o corregir el DNI) ANTES.
  await gate("pre.M30.dniDuplicates", "M30", "M30: fichas vivas del mismo consultorio con el mismo DNI normalizado (tiene que dar 0)", () =>
    m30DniDuplicatesCheck(tx)
  );

  // M31 (RUNBOOK «M31 en prod»). La tabla, las 7 columnas y los CHECK/índices sobre Exercise y PatientExerciseShare no
  // existen todavía. Ningún dato de hoy puede violar nada: los CHECK van sobre columnas NUEVAS (NULL / la hora del ALTER)
  // y el único (id, tenantId) de Exercise es único por construcción (id es PK). Sin precheck de datos.
  await gate("pre.M31.absent", "M31", "M31: ExerciseImage, las 7 columnas de Exercise/PatientExerciseShare y sus 3 CHECK y 2 índices no existen", () =>
    allOf(
      () => absent(tx, { tables: [M31_TABLE], columns: M31_COLUMNS }),
      async () => {
        const r = await rows<{ n: string }>(
          tx,
          `SELECT conname AS n FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conname = ANY($1::text[])
           UNION ALL
           SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = ANY($2::text[])
           ORDER BY 1`,
          [...M31_EXISTING_TABLE_CHECKS],
          [...M31_EXISTING_TABLE_INDEXES]
        );
        return r.length === 0
          ? pass("ni los 3 CHECK ni los 2 índices sobre Exercise / PatientExerciseShare")
          : fail(`ya existen (a mano o la migración quedó a medias): ${list(r.map((x) => x.n))}`);
      }
    )
  );
  // La última aplicada es la anterior a la PRIMERA pendiente de esta salida (todas van en el mismo deploy, en orden): M30
  // si BC1 ya se pusheó; M28..M24 si siguen pendientes.
  await gate("pre.M31.lastMigration", "M31", "M31: la última migración aplicada es la anterior a la primera pendiente (M30, M28, M27, M26, M25 o M24)", async () => {
    const own = PENDING_MIGRATIONS.findIndex((m) => m.key === "M31");
    const first = PENDING_MIGRATIONS.findIndex((m) => ms.pending.includes(m.name));
    const at = first === -1 || first > own ? own : first;
    const want = at === 0 ? LAST_APPLIED_BEFORE_PENDING : PENDING_MIGRATIONS[at - 1].name;
    const last = await rows<{ n: string }>(
      tx,
      `SELECT migration_name AS n FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
        ORDER BY finished_at DESC LIMIT 1`
    );
    const got = last[0]?.n ?? "ninguna";
    const together = PENDING_MIGRATIONS.slice(at, own + 1).map((m) => m.key);
    return got === want
      ? pass(`última = ${got}${together.length > 1 ? ` (${together.join(" → ")} van juntas, en ese orden)` : ""}`)
      : fail(`última = ${got} (≠ ${want}): prod no está donde el runbook supone`);
  });
  // Lo que M31 da por sentado del esquema vivo: la función de las policies y starts_with() (CHECK de la clave de
  // Storage; core desde PG 11) y que el guard de M27 sea EL de M27: M31 no lo toca porque no lista columnas (deja
  // corregir peso, descanso y código en un compartido vivo y congela lo revocado). Si alguien lo parchó a mano para
  // listar columnas, las nuevas quedarían congeladas también en los vivos. Si M27 va en el mismo deploy, el guard lo crea
  // ella (no hay nada que mirar todavía).
  await gate("pre.M31.targets", "M31", "M31: app_current_tenant_id(), starts_with(text, text) y el guard de M27 sin parches", async () => {
    const r = await rows<{ fn: unknown; sw: string | null }>(
      tx,
      `SELECT (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'app_current_tenant_id') AS fn,
              to_regprocedure('pg_catalog.starts_with(text, text)')::text AS sw`
    );
    const bad: string[] = [];
    if (num(r[0]?.fn) !== 1) bad.push(`app_current_tenant_id(): ${num(r[0]?.fn)} definiciones (se espera 1)`);
    if (!r[0]?.sw) bad.push("starts_with(text, text) no existe (PG < 11): el CHECK de la clave de Storage no se puede crear");
    const m27Pending = ms.pending.includes(PENDING_MIGRATIONS.find((m) => m.key === "M27")!.name);
    let guard = "el guard lo crea M27 en este mismo deploy";
    if (!m27Pending) {
      const v = await md5Check(tx, "patient_exercise_share_guard");
      if (v.status !== "PASS") bad.push(`patient_exercise_share_guard(): ${v.detail}`);
      else guard = `patient_exercise_share_guard() = el de M27 (${v.detail})`;
    }
    return bad.length === 0 ? pass(`función de las policies, starts_with() y ${guard}`) : fail(list(bad));
  });
  // C-EJ2: las imágenes van al bucket `exercise-media` (el de la media del catálogo, privado) con el prefijo `tenants/`.
  // El bucket se crea a mano (EXTERNAL-CONFIG): sin él, o si su allow-list de MIME no deja JPEG o su tope es menor que el
  // del server (1,5 MB), toda subida de F1 falla. El prefijo `tenants/` tiene que estar vacío: si hay objetos ahí, alguien
  // los subió por fuera y una clave del server podría chocar (upsert: false) o mostrarse una imagen ajena.
  await gate("pre.M31.storage", "M31", `M31: bucket ${M31_BUCKET} privado, acepta image/jpeg y ≥ 1,5 MB; 0 objetos con el prefijo tenants/`, async () => {
    const has = await scalar(
      tx,
      `SELECT count(*) AS n FROM pg_class WHERE oid IN (to_regclass('storage.buckets'), to_regclass('storage.objects'))`
    );
    if (has < 2) return skip("sin schema storage (no es Supabase)");
    const b = await rows<{ public: boolean; lim: unknown; mimes: string[] | null }>(
      tx,
      `SELECT public, file_size_limit AS lim, allowed_mime_types AS mimes FROM storage.buckets WHERE id = $1`,
      M31_BUCKET
    );
    const x = b[0];
    if (!x) return fail(`${M31_BUCKET} no existe: crealo PRIVADO antes del push del código de F1 (EXTERNAL-CONFIG)`);
    const bad: string[] = [];
    if (x.public) bad.push(`${M31_BUCKET} es PÚBLICO (tiene que ser privado: se sirve con URLs firmadas)`);
    if (x.mimes && x.mimes.length > 0 && !x.mimes.includes("image/jpeg")) {
      bad.push(`${M31_BUCKET} no acepta image/jpeg (tipos: ${x.mimes.join(", ")})`);
    }
    if (x.lim !== null && x.lim !== undefined && num(x.lim) < M31_MAX_UPLOAD_BYTES) {
      bad.push(`${M31_BUCKET} con límite ${num(x.lim)} bytes (< ${M31_MAX_UPLOAD_BYTES}, el tope del server)`);
    }
    const n = await scalar(
      tx,
      `SELECT count(*) AS n FROM storage.objects WHERE bucket_id = $1 AND name LIKE 'tenants/%'`,
      M31_BUCKET
    );
    if (n > 0) bad.push(`${n} objetos con el prefijo tenants/ en ${M31_BUCKET} (tiene que dar 0 antes de F1)`);
    return bad.length === 0
      ? pass(`${M31_BUCKET} privado, ${x.mimes?.length ? "acepta image/jpeg" : "sin allow-list de MIME"}, ${x.lim == null ? "sin límite" : `límite ${num(x.lim)} bytes`}; 0 objetos en tenants/`)
      : fail(list(bad));
  });
  // §B de bc-design-f1 pide los conteos de las dos tablas que M31 altera: M31 no agrega ni borra filas, así que el
  // `post.M31.rows` tiene que dar los mismos totales (se comparan a ojo). Si M27 va en este deploy, PatientExerciseShare
  // todavía no existe (to_regclass → NULL, sin error que tire la tx READ ONLY).
  await gate("pre.M31.counts", "M31", "M31: ejercicios y compartidos de hoy (informativo: el --post tiene que dar los mismos totales)", async () => {
    const r = await rows<{ e: unknown; own: unknown; s: boolean }>(
      tx,
      `SELECT (SELECT count(*) FROM "Exercise") AS e, (SELECT count(*) FROM "Exercise" WHERE "tenantId" IS NOT NULL) AS own,
              to_regclass('public."PatientExerciseShare"') IS NOT NULL AS s`
    );
    const x = r[0];
    const shares = x?.s ? await scalar(tx, `SELECT count(*) AS n FROM "PatientExerciseShare"`) : null;
    return pass(
      `${num(x?.e)} ejercicios (${num(x?.own)} propios) · ${shares === null ? "PatientExerciseShare la crea M27 en este deploy" : `${shares} compartidos`}`
    );
  });

  // No depende de M22 (la lista la reserva el CÓDIGO de CF3) pero la consecuencia es de M22 (la sede en /<slug>): corre
  // siempre. Con CF3 en prod sigue valiendo: un consultorio con uno de estos slugs tiene la sede y el turnero rotos.
  await c.check("pre.M22.reservedSlugs", "M22", "CF3: consultorios o alias cuyo slug pasa a estar reservado (tiene que dar 0)", async () => {
    const r = await rows<{ src: string; slug: string; tenantId: string }>(
      tx,
      `SELECT 'Tenant' AS src, slug, id AS "tenantId" FROM "Tenant" WHERE lower(slug) = ANY($1::text[])
       UNION ALL
       SELECT 'TenantSlugAlias' AS src, slug, "tenantId" FROM "TenantSlugAlias" WHERE lower(slug) = ANY($1::text[])
       ORDER BY 1, 2`,
      [...M22_NEW_RESERVED_SLUGS]
    );
    return r.length === 0
      ? pass(`ninguno de los ${M22_NEW_RESERVED_SLUGS.length} slugs nuevos reservados está en uso`)
      : fail(
          `${r.length} en uso (dejarían de andar con el código de CF3): ${list(r.map((x) => `${x.src} «${x.slug}» → ${x.tenantId}`), 20)} → renombralos antes del deploy`
        );
  });

  // Sesiones y locks: M25 toma ACCESS EXCLUSIVE en Service y UserPreferences (ALTER TABLE, solo catálogo) y M26 en
  // OnlineCharge (+ SHARE ROW EXCLUSIVE en Booking por las FK); M27 ACCESS EXCLUSIVE en Tenant, Patient y Booking (ADD
  // COLUMN, solo catálogo) y SHARE ROW EXCLUSIVE en UserProfile, Tenant, Patient y Exercise por las FK de las tablas
  // nuevas; M28 ACCESS EXCLUSIVE en TreatmentProgram, BookingPaymentPolicy y OnlineCharge (ADD COLUMN, solo catálogo) y
  // EXCLUSIVE en Booking (LOCK explícito, antes que OnlineCharge) y SHARE ROW EXCLUSIVE en Tenant por las FK; M30 ACCESS
  // EXCLUSIVE en Patient (ADD COLUMN, CHECK, índices y los 2 DROP), SHARE ROW EXCLUSIVE en Booking (su trigger nuevo) y en
  // Tenant y Practitioner (FK de las tablas nuevas); M31 ACCESS EXCLUSIVE en Exercise y PatientExerciseShare (ADD COLUMN,
  // solo catálogo, + los únicos nuevos) y SHARE ROW EXCLUSIVE en Tenant (FK de ExerciseImage); todo con lock_timeout 5 s.
  // Tenant y UserProfile se leen en CADA request, Service y Booking en cada carga de agenda y del turnero, Exercise en
  // cada carga de la biblioteca y del portal, UserPreferences en cada carga del layout, OnlineCharge en cada webhook de
  // MP: una tx larga sobre ellas (aunque sea un AccessShareLock de un SELECT) hace caer el deploy con P3009.
  await c.check("pre.activity.longTx", "base", "Transacciones de más de 30 s (pg_stat_activity)", async () => {
    const r = await rows<{ pid: number; u: string | null; app: string | null; state: string | null; age: unknown }>(
      tx,
      `SELECT pid, usename AS u, application_name AS app, state, extract(epoch FROM now() - xact_start)::int AS age
         FROM pg_stat_activity WHERE xact_start IS NOT NULL AND now() - xact_start > interval '30 seconds' AND pid <> pg_backend_pid()
        ORDER BY xact_start`
    );
    return r.length === 0
      ? pass("ninguna")
      : warn(`${r.length}: ${list(r.map((x) => `pid ${x.pid} ${x.u ?? "?"}/${x.app || "-"} ${x.state ?? "?"} ${num(x.age)} s`), 6)} (esperá a que terminen)`);
  });
  await c.check("pre.activity.locks", "base", "Locks sobre las tablas que alteran o referencian M25, M26, M27, M28, M30 y M31", async () => {
    const r = await rows<{ pid: number; rel: string; mode: string; granted: boolean; age: unknown }>(
      tx,
      `SELECT l.pid, c.relname AS rel, l.mode, l.granted, coalesce(extract(epoch FROM now() - a.xact_start)::int, 0) AS age
         FROM pg_locks l JOIN pg_class c ON c.oid = l.relation LEFT JOIN pg_stat_activity a ON a.pid = l.pid
        WHERE c.relnamespace = 'public'::regnamespace
          AND c.relname IN ('Service','UserPreferences','OnlineCharge','Booking','Tenant','Patient','UserProfile','Exercise',
                            'TreatmentProgram','BookingPaymentPolicy','Practitioner','PatientExerciseShare')
          AND l.pid <> pg_backend_pid()
          AND (NOT l.granted OR l.mode IN ('ShareLock','ShareRowExclusiveLock','ExclusiveLock','AccessExclusiveLock')
               OR now() - a.xact_start > interval '30 seconds')
        ORDER BY 1`
    );
    return r.length === 0
      ? pass("sin locks fuertes, en espera ni de tx largas")
      : fail(`${r.length}: ${list(r.map((x) => `pid ${x.pid} ${x.rel} ${x.mode}${x.granted ? "" : " (esperando)"} ${num(x.age)} s`), 6)}: el deploy caería por lock_timeout`);
  });

  await c.check("pre.pgdump.version", "base", "pg_dump local ≥ versión del server (db:prod:backup)", async () => {
    const major = parsePgDumpMajor(o.pgDumpVersion);
    const n = await scalar(tx, `SELECT current_setting('server_version_num')::int AS n`);
    const serverMajor = Math.floor(n / 10000);
    if (major === null) return fail("no se encontró pg_dump en el PATH: db:prod:backup no va a andar");
    return major >= serverMajor
      ? pass(`pg_dump ${major} ≥ server ${serverMajor}`)
      : fail(
          `pg_dump ${major} < server ${serverMajor}: el backup aborta («server version mismatch»). ` +
            `Poné primero en el PATH el de la versión del server (p. ej. export PATH="/opt/homebrew/opt/postgresql@${Math.max(serverMajor, 17)}/bin:$PATH")`
        );
  });

  await c.check("storage.buckets", "base", "Storage: buckets privados que usa el código", async () => {
    const has = (await scalar(tx, `SELECT count(*) AS n FROM pg_class WHERE oid = to_regclass('storage.buckets')`)) > 0;
    if (!has) return skip("sin schema storage (no es Supabase)");
    const r = await rows<{ id: string; public: boolean; lim: unknown; mimes: string[] | null }>(
      tx,
      `SELECT id, public, file_size_limit AS lim, allowed_mime_types AS mimes FROM storage.buckets WHERE id = ANY($1::text[])`,
      BUCKETS.map((b) => b.id)
    );
    const failures: string[] = [];
    const warnings: string[] = [];
    for (const b of BUCKETS) {
      const x = r.find((y) => y.id === b.id);
      if (!x) {
        failures.push(`${b.id} no existe`);
        continue;
      }
      if (x.public) failures.push(`${b.id} es PÚBLICO`);
      if (b.limit !== undefined && num(x.lim) !== b.limit) warnings.push(`${b.id} límite ${x.lim ?? "sin límite"} (≠ ${b.limit})`);
      if (b.mimes && [...(x.mimes ?? [])].sort().join(",") !== [...b.mimes].sort().join(",")) {
        warnings.push(`${b.id} tipos [${(x.mimes ?? []).join(", ")}] (≠ ${b.mimes.join(", ")})`);
      }
    }
    if (failures.length) return fail(list([...failures, ...warnings]));
    if (warnings.length) return warn(list(warnings));
    return pass(`${BUCKETS.map((b) => b.id).join(", ")}: privados y con sus límites`);
  });
}

// ─── --post ─────────────────────────────────────────────────────────────────

async function postChecks(c: Collector, tx: Tx, o: PrecheckOptions, ms: MigState): Promise<void> {
  await c.check("post.migrate.status", "base", "migrate status al día", async () => {
    if (ms.failed.length) return fail(`fallidas: ${list(ms.failed.map((r) => r.migration_name))}`);
    if (ms.pending.length) return fail(`pendientes: ${list(ms.pending)}`);
    return ms.unknownInDb.length
      ? warn(`${ms.applied.size} aplicadas; la base tiene migraciones que el repo no conoce: ${list(ms.unknownInDb)}`)
      : pass(`${ms.applied.size} aplicadas = ${ms.repo.length} del repo («Database schema is up to date!»)`);
  });
  await c.check("post.migrate.checksums", "base", "Checksum de M12..M31 en _prisma_migrations = sha256 del repo", async () => {
    const bad: string[] = [];
    for (const m of TRACKED_MIGRATIONS) {
      const r = ms.db.find((x) => x.migration_name === m.name && x.finished_at && !x.rolled_back_at);
      if (!r) bad.push(`${m.key} sin aplicar`);
      else if (r.checksum !== m.sha256 || fileSha256(o.migrationsDir, m.name) !== m.sha256) bad.push(`${m.key} checksum distinto`);
    }
    return bad.length === 0 ? pass(`${TRACKED_MIGRATIONS.map((m) => m.key).join(", ")} con el checksum verificado`) : fail(list(bad));
  });

  await c.check("post.grants.app", "base", `Rol de la app: SELECT sobre las ${NEW_TABLES.length} tablas nuevas (DEFAULT PRIVILEGES)`, async () => {
    const roles: string[] = [];
    for (const r of ["kinesoft_app", "kinesoft_service"]) if (await roleExists(tx, r)) roles.push(r);
    if (roles.length === 0) return skip("sin roles kinesoft_app/kinesoft_service (la app conecta como owner)");
    const r = await rows<{ x: string }>(
      tx,
      `SELECT r.rolname || ':' || t AS x FROM unnest($1::text[]) AS t CROSS JOIN pg_roles r
        WHERE r.rolname = ANY($2::text[]) AND to_regclass('public.' || quote_ident(t)) IS NOT NULL
          AND NOT has_table_privilege(r.oid, to_regclass('public.' || quote_ident(t)), 'SELECT')`,
      [...NEW_TABLES],
      roles
    );
    return r.length === 0 ? pass(`${roles.join(" y ")} leen las ${NEW_TABLES.length} tablas`) : fail(`sin SELECT: ${list(r.map((x) => x.x))}`);
  });

  // md5 de las funciones de inalterabilidad (el valor de prod tiene que ser el del repo). Las de OnlineCharge nacieron en
  // M18, CF5 las reemplazó (M26) y PP otra vez (M28, CREATE OR REPLACE): se agrupan en M28, que es de donde sale el md5
  // esperado.
  for (const p of ["clinical_note_guard", "online_charge_guard", "online_charge_sync_booking", "saas_adjustment_guard"] as const) {
    const group: MigKey = p === "clinical_note_guard" ? "M14" : p === "saas_adjustment_guard" ? "M16" : "M28";
    await c.check(`post.md5.${p}`, group, `md5 de ${p}()`, () => md5Check(tx, p));
  }

  // M12
  await c.check("post.M12.objects", "M12", "M12: columnas, enums y 5 CHECK", () =>
    allOf(
      () => present(tx, { columns: M12_COLUMNS, types: ["BookingCapMode", "BookingPaymentMethod"] }),
      () => constraintsByName(tx, M12_CHECKS, "c"),
      async () => {
        const cap = await enumLabels(tx, "BookingCapMode");
        return cap.join(",") === "INHERIT,NONE,CUSTOM"
          ? pass("BookingCapMode {INHERIT,NONE,CUSTOM}")
          : fail(`BookingCapMode = {${cap.join(",")}} (≠ {INHERIT,NONE,CUSTOM})`);
      },
      async () => {
        const fk = await scalar(
          tx,
          `SELECT count(*) AS n FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
            WHERE c.conrelid = to_regclass('public."Booking"') AND c.contype = 'f' AND a.attname = 'copagoCollectedById'`
        );
        return fk === 0 ? pass("copagoCollectedById sin FK") : fail("copagoCollectedById tiene una FK (no debería)");
      }
    )
  );

  // M14
  await c.check("post.M14.objects", "M14", "M14: tablas, enums, 11 columnas, función nueva", () =>
    present(tx, { tables: M14_TABLES, types: M14_TYPES, columns: M14_COLUMNS, procs: ["patient_document_guard"] })
  );
  await c.check("post.M14.patientDocumentGuard", "M14", "md5 de patient_document_guard() + INVOKER/search_path", () =>
    allOf(
      () => md5Check(tx, "patient_document_guard"),
      () => invokerWithSearchPath(tx, ["clinical_note_guard", "patient_document_guard"])
    )
  );
  await c.check("post.M14.triggers", "M14", "M14: triggers de PatientDocument", () =>
    triggers(tx, "PatientDocument", ["PatientDocument_guard", "PatientDocument_no_truncate"])
  );
  await c.check("post.M14.rls", "M14", "M14: RLS ENABLE + FORCE y policies", () =>
    rlsAndPolicies(tx, {
      DiagnosisCode: ["DiagnosisCode_read:SELECT"],
      TenantDiagnosis: ["TenantDiagnosis_tenant_isolation:ALL"],
      DiagnosisFavorite: ["DiagnosisFavorite_tenant_isolation:ALL"],
      PatientDocument: ["PatientDocument_tenant_isolation:ALL"],
    })
  );
  await c.check("post.M14.indexes", "M14", "M14: índices parciales + único de DiagnosisCode", async () => {
    const p = await partialIndexes(tx, ["PatientDocument_noteId_live_key", "TenantDiagnosis_tenantId_title_active_key"]);
    if (p.status !== "PASS") return p;
    const u = await scalar(tx, `SELECT count(*) AS n FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'DiagnosisCode_system_code_key'`);
    return u === 1 ? pass("2 parciales + DiagnosisCode_system_code_key") : fail("falta DiagnosisCode_system_code_key");
  });
  await c.check("post.M14.checks", "M14", "M14: 26 CHECK", () => constraintsByName(tx, M14_CHECKS, "c"));

  // M18
  await c.check("post.M18.objects", "M18", "M18: tablas, enums, columna y funciones", () =>
    present(tx, {
      tables: M18_TABLES,
      types: M18_TYPES,
      columns: ["Booking.onlineDepositCents"],
      procs: ["online_charge_guard", "online_charge_sync_booking"],
    })
  );
  await c.check("post.M18.functions", "M18", "M18: funciones INVOKER con search_path fijo", () =>
    invokerWithSearchPath(tx, ["online_charge_guard", "online_charge_sync_booking"])
  );
  await c.check("post.M18.triggers", "M18", "M18: triggers de OnlineCharge", () =>
    triggers(tx, "OnlineCharge", ["OnlineCharge_guard", "OnlineCharge_no_truncate", "OnlineCharge_sync_booking"])
  );
  await c.check("post.M18.rls", "M18", "M18: RLS ENABLE + FORCE y policies (ninguna en MpCredential)", () =>
    rlsAndPolicies(tx, {
      BookingPaymentPolicy: ["BookingPaymentPolicy_tenant_isolation:ALL"],
      MpAccount: ["MpAccount_tenant_read:SELECT"],
      MpCredential: [],
      OnlineCharge: ["OnlineCharge_tenant_isolation:ALL"],
    })
  );
  await c.check("post.M18.indexes", "M18", "M18: 6 índices parciales", () => partialIndexes(tx, M18_PARTIAL));
  await c.check("post.M18.fks", "M18", "M18: 6 FKs compuestas", () => constraintsByName(tx, M18_FKS, "f"));
  // 24 de M18 + OnlineCharge_imputation_check de M26 (que corre en el mismo deploy o antes del --post; el de anulación
  // lo reemplaza con el mismo nombre, no suma) + los 2 de M28 sobre estas tablas (OnlineCharge_program_shape_check y
  // BookingPaymentPolicy_planPaymentMode_check).
  await c.check("post.M18.checks", "M18", "M18: 24 CHECK en las tablas nuevas (+1 de M26, +2 de M28) + Booking_onlineDepositCents_check", () =>
    allOf(
      () => checkCount(tx, M18_TABLES, 27),
      () => constraintsByName(tx, ["Booking_onlineDepositCents_check"], "c")
    )
  );
  await c.check("post.M18.depositColumn", "M18", "M18: Booking.onlineDepositCents DEFAULT 0 NOT NULL, sin reescribir la tabla", async () => {
    const r = await rows<{ d: string | null; nullable: string; missing: boolean | null; rfn: unknown }>(
      tx,
      `SELECT col.column_default AS d, col.is_nullable AS nullable,
              (SELECT a.atthasmissing FROM pg_attribute a WHERE a.attrelid = to_regclass('public."Booking"') AND a.attname = 'onlineDepositCents') AS missing,
              (SELECT relfilenode FROM pg_class WHERE oid = to_regclass('public."Booking"')) AS rfn
         FROM information_schema.columns col
        WHERE col.table_schema = 'public' AND col.table_name = 'Booking' AND col.column_name = 'onlineDepositCents'`
    );
    const x = r[0];
    if (!x) return fail("no existe Booking.onlineDepositCents");
    if (x.d !== "0" || x.nullable !== "NO") return fail(`default ${x.d ?? "null"}, nullable ${x.nullable} (≠ 0, NO)`);
    const rfn = num(x.rfn);
    if (o.bookingRelfilenode != null && o.bookingRelfilenode !== rfn) {
      return fail(`relfilenode de Booking ${rfn} ≠ ${o.bookingRelfilenode} del --pre: la tabla se reescribió`);
    }
    // `atthasmissing` solo vale en la base donde se agregó la columna con filas: en una base vacía (o tras un
    // VACUUM FULL) puede dar f sin que haya pasado nada malo. Por eso es dato, no veredicto.
    return pass(
      `default 0, NOT NULL; atthasmissing ${x.missing ? "t" : "f"}; relfilenode ${rfn}${o.bookingRelfilenode != null ? " = el del --pre" : " (pasá --booking-relfilenode=<el del --pre> para compararlo)"}`
    );
  });

  // M17
  await c.check("post.M17.objects", "M17", "M17: ReceptionDisplay y 5 enums", () => present(tx, { tables: ["ReceptionDisplay"], types: M17_TYPES }));
  await c.check("post.M17.rls", "M17", "M17: RLS ENABLE + FORCE y policy por tenant", () =>
    rlsAndPolicies(tx, { ReceptionDisplay: ["ReceptionDisplay_tenant_isolation:ALL"] })
  );
  await c.check("post.M17.indexes", "M17", "M17: 2 índices parciales", () => partialIndexes(tx, M17_PARTIAL));
  await c.check("post.M17.constraints", "M17", "M17: 5 CHECK + FK compuesta a la sede", () =>
    allOf(
      () => checkCount(tx, ["ReceptionDisplay"], 5),
      () => constraintsByName(tx, ["ReceptionDisplay_location_tenant_fkey"], "f")
    )
  );

  // M15
  await c.check("post.M15.objects", "M15", "M15: 5 tablas, 10 enums, 9 columnas", () =>
    present(tx, { tables: M15_TABLES, types: M15_TYPES, columns: M15_COLUMNS })
  );
  await c.check("post.M15.notificationKind", "M15", "M15: NotificationKind += BOOKING_PATIENT_REPLY, WHATSAPP_ACCOUNT", async () => {
    const l = await enumLabels(tx, "NotificationKind");
    const miss = ["BOOKING_PATIENT_REPLY", "WHATSAPP_ACCOUNT"].filter((x) => !l.includes(x));
    return miss.length === 0 ? pass("2 valores nuevos") : fail(`faltan: ${miss.join(", ")}`);
  });
  await c.check("post.M15.rls", "M15", "M15: RLS ENABLE + FORCE; 4 de solo lectura por tenant, ninguna en WhatsAppCredential", () =>
    rlsAndPolicies(tx, {
      WhatsAppAccount: ["WhatsAppAccount_tenant_read:SELECT"],
      WhatsAppCredential: [],
      WhatsAppTemplate: ["WhatsAppTemplate_tenant_read:SELECT"],
      WhatsAppMessage: ["WhatsAppMessage_tenant_read:SELECT"],
      WhatsAppInbound: ["WhatsAppInbound_tenant_read:SELECT"],
    })
  );
  await c.check("post.M15.indexes", "M15", "M15: 5 índices parciales", () => partialIndexes(tx, M15_PARTIAL));
  await c.check("post.M15.checks", "M15", "M15: 11 CHECK en las tablas nuevas + Patient/Booking", () =>
    allOf(
      () => checkCount(tx, M15_TABLES, 11),
      () => constraintsByName(tx, ["Patient_wa_consent_check", "Booking_patient_reply_check"], "c")
    )
  );

  // M16
  await c.check("post.M16.objects", "M16", "M16: SaasAdjustment, 2 enums, 26 columnas, guard", () =>
    present(tx, { tables: ["SaasAdjustment"], types: M16_TYPES, columns: M16_COLUMNS, procs: ["saas_adjustment_guard"] })
  );
  await c.check("post.M16.rls", "M16", "M16: RLS ENABLE + FORCE y policy de solo lectura", () =>
    rlsAndPolicies(tx, { SaasAdjustment: ["SaasAdjustment_tenant_read:SELECT"] })
  );
  await c.check("post.M16.triggers", "M16", "M16: triggers de SaasAdjustment", () =>
    triggers(tx, "SaasAdjustment", ["SaasAdjustment_guard", "SaasAdjustment_no_truncate"])
  );
  await c.check("post.M16.indexes", "M16", "M16: 3 índices parciales", () => partialIndexes(tx, M16_PARTIAL));
  await c.check("post.M16.checks", "M16", "M16: 4 CHECK en SaasAdjustment + 7 en tablas existentes + 3 FKs compuestas", () =>
    allOf(
      () => checkCount(tx, ["SaasAdjustment"], 4),
      () => constraintsByName(tx, M16_CHECKS_EXISTING, "c"),
      () =>
        constraintsByName(
          tx,
          ["SaasAdjustment_charge_tenant_fkey", "SaasAdjustment_splitFrom_tenant_fkey", "SaasPayment_splitFrom_tenant_fkey"],
          "f"
        )
    )
  );
  await c.check("post.M16.defaults", "M16", "M16: anchorDay DEFAULT 4 y autoDebitAllowed DEFAULT true", async () => {
    const r = await rows<{ c: string; d: string | null }>(
      tx,
      `SELECT column_name AS c, column_default AS d FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'SaasSubscription' AND column_name IN ('anchorDay','autoDebitAllowed')`
    );
    const a = r.find((x) => x.c === "anchorDay")?.d;
    const b = r.find((x) => x.c === "autoDebitAllowed")?.d;
    return a === "4" && b === "true" ? pass("anchorDay 4, autoDebitAllowed true") : fail(`anchorDay ${a ?? "null"}, autoDebitAllowed ${b ?? "null"}`);
  });

  // M19 (PV · tickets): las notas internas son SERVICE_ONLY (ENABLE + FORCE, cero policies): el consultorio no las ve.
  await c.check("post.M19.objects", "M19", "M19: SupportTicketNote, SupportTicketSource y 3 columnas en SupportThread", () =>
    present(tx, { tables: ["SupportTicketNote"], types: M19_TYPES, columns: M19_COLUMNS })
  );
  await c.check("post.M19.rls", "M19", "M19: SupportTicketNote con RLS ENABLE + FORCE y ninguna policy", () =>
    rlsAndPolicies(tx, { SupportTicketNote: [] })
  );
  await c.check("post.M19.checks", "M19", "M19: CHECKs de origen y de «tomado» + cuerpo de la nota", () =>
    constraintsByName(tx, ["SupportThread_source_check", "SupportThread_taken_check", "SupportTicketNote_body_check"], "c")
  );
  await c.check("post.M19.backfill", "M19", "M19: ningún hilo sin origen", async () => {
    const n = await scalar(tx, `SELECT count(*) AS n FROM "SupportThread" WHERE "source" IS NULL`);
    return n === 0 ? pass("0 hilos con source NULL") : warn(`${n} hilos con source NULL (los escribió el código viejo entre M19 y el deploy; se leen con COALESCE)`);
  });

  // M20 (CF · reglas de agenda): 6 columnas y 5 CHECK; el interruptor nace apagado para todos (sin backfill, CF-D1).
  await c.check("post.M20.objects", "M20", "M20: 6 columnas en Tenant/Practitioner", () => present(tx, { columns: M20_COLUMNS }));
  await c.check("post.M20.columns", "M20", "M20: allowParallelServices boolean NOT NULL DEFAULT false; las otras 5 integer NULL sin DEFAULT", async () => {
    const r = await rows<{ n: string; t: string; nullable: string; d: string | null }>(
      tx,
      `SELECT table_name || '.' || column_name AS n, data_type AS t, is_nullable AS nullable, column_default AS d
         FROM information_schema.columns WHERE table_schema = 'public' AND (table_name || '.' || column_name) = ANY($1::text[])`,
      [...M20_COLUMNS]
    );
    const bad: string[] = [];
    for (const col of M20_COLUMNS) {
      const x = r.find((y) => y.n === col);
      const want = col === "Practitioner.allowParallelServices" ? "boolean NO false" : "integer YES -";
      const got = x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe";
      if (got !== want) bad.push(`${col}: ${got} (≠ ${want})`);
    }
    return bad.length === 0 ? pass("tipos, nulabilidad y DEFAULT como el SQL de M20") : fail(list(bad));
  });
  await c.check("post.M20.checks", "M20", "M20: 5 CHECK (paso 15/30/45/60, anticipación 0..80 640)", () => constraintsByName(tx, M20_CHECKS, "c"));
  await c.check("post.M20.parallel", "M20", "M20: profesionales con «Atiende servicios distintos a la vez» prendido (informativo)", async () => {
    const on = await scalar(tx, `SELECT count(*) AS n FROM "Practitioner" WHERE "allowParallelServices"`);
    const total = await scalar(tx, `SELECT count(*) AS n FROM "Practitioner"`);
    // Recién migrado da 0 de N (nadie lo tiene): prenderlo a los que listó pre.M20.crossService es tarea del día.
    return pass(`${on} de ${total} profesionales`);
  });

  // M21 (CF2 · profesional y caja): RUNBOOK «M21 en prod».
  await c.check("post.M21.objects", "M21", "M21: 7 columnas en Practitioner, PushSubscription, PractitionerRevenueShare y el guard", () =>
    present(tx, { tables: M21_TABLES, columns: M21_COLUMNS, procs: ["practitioner_revenue_share_guard"] })
  );
  await c.check("post.M21.columns", "M21", "M21: 3 boolean NOT NULL DEFAULT false; las otras 4 NULL sin DEFAULT", async () => {
    const r = await rows<{ n: string; t: string; nullable: string; d: string | null }>(
      tx,
      `SELECT table_name || '.' || column_name AS n, data_type AS t, is_nullable AS nullable, column_default AS d
         FROM information_schema.columns WHERE table_schema = 'public' AND (table_name || '.' || column_name) = ANY($1::text[])`,
      [...M21_COLUMNS]
    );
    const bad: string[] = [];
    for (const col of M21_COLUMNS) {
      const x = r.find((y) => y.n === col);
      const got = x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe";
      if (got !== M21_COLUMN_SHAPE[col]) bad.push(`${col}: ${got} (≠ ${M21_COLUMN_SHAPE[col]})`);
    }
    return bad.length === 0 ? pass("tipos, nulabilidad y DEFAULT como el SQL de M21") : fail(list(bad));
  });
  await c.check("post.M21.checks", "M21", "M21: 12 CHECK por nombre (4 Practitioner, 4 PushSubscription, 4 reparto)", () =>
    constraintsByName(tx, M21_CHECKS, "c")
  );
  await c.check("post.M21.fks", "M21", "M21: FK del dispositivo al usuario + 3 del reparto (2 compuestas a Practitioner(id, tenantId))", () =>
    constraintsByName(tx, M21_FKS, "f")
  );
  await c.check("post.M21.indexes", "M21", "M21: 3 parciales (vigente única + 2 de Booking) y los 7 índices válidos (indisvalid)", () =>
    allOf(
      () => partialIndexes(tx, M21_PARTIAL),
      async () => {
        const r = await rows<{ n: string; v: boolean; u: boolean }>(
          tx,
          `SELECT c.relname AS n, i.indisvalid AS v, i.indisunique AS u FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
            WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[])`,
          [...M21_INDEXES]
        );
        const bad = M21_INDEXES.filter((n) => !r.find((x) => x.n === n && x.v));
        const uniq = ["PractitionerRevenueShare_giver_open_key", "PushSubscription_endpoint_key"];
        const notUnique = uniq.filter((n) => !r.find((x) => x.n === n && x.u));
        if (bad.length) return fail(`faltan o quedaron inválidos (indisvalid = false): ${list(bad)}`);
        return notUnique.length ? fail(`no son únicos: ${list(notUnique)}`) : pass(`${M21_INDEXES.length} índices válidos; 2 únicos`);
      }
    )
  );
  await c.check("post.M21.trigger", "M21", "M21: trigger de solo cierre del reparto + md5 de practitioner_revenue_share_guard()", () =>
    allOf(
      () => triggers(tx, "PractitionerRevenueShare", ["PractitionerRevenueShare_guard"]),
      () => md5Check(tx, "practitioner_revenue_share_guard")
    )
  );
  await c.check("post.M21.rls", "M21", "M21: RLS ENABLE + FORCE; PushSubscription sin policies (SERVICE_ONLY), reparto con la de tenant", () =>
    rlsAndPolicies(tx, {
      PushSubscription: [],
      PractitionerRevenueShare: ["PractitionerRevenueShare_tenant_isolation:ALL"],
    })
  );
  await c.check("post.M21.optIn", "M21", "M21: profesionales con avisos o contacto prendidos (informativo: nacen apagados)", async () => {
    const r = await rows<{ mail: unknown; push: unknown; contact: unknown; total: unknown }>(
      tx,
      `SELECT count(*) FILTER (WHERE "notifyBookingEmail") AS mail, count(*) FILTER (WHERE "notifyBookingPush") AS push,
              count(*) FILTER (WHERE "showContactInLeadWindow") AS contact, count(*) AS total FROM "Practitioner"`
    );
    const x = r[0];
    // Recién migrado da 0: cada profesional los prende en Configuración → «Mi agenda» (tarea de Martin: avisarles).
    return pass(`de ${num(x?.total)} profesionales: mail ${num(x?.mail)}, push ${num(x?.push)}, contacto ${num(x?.contact)}`);
  });

  // M22 (CF3 · precio por profesional y sede digital): RUNBOOK «M22 en prod».
  await c.check("post.M22.objects", "M22", "M22: 6 columnas en PractitionerService/Practitioner/Tenant", () => present(tx, { columns: M22_COLUMNS }));
  await c.check("post.M22.columns", "M22", "M22: priceCents integer NULL; showPublicPrice DEFAULT true; showContactForInsured y siteEnabled DEFAULT false; siteEnabledAt y siteTagline NULL", async () => {
    const r = await rows<{ n: string; t: string; nullable: string; d: string | null }>(
      tx,
      `SELECT table_name || '.' || column_name AS n, data_type AS t, is_nullable AS nullable, column_default AS d
         FROM information_schema.columns WHERE table_schema = 'public' AND (table_name || '.' || column_name) = ANY($1::text[])`,
      [...M22_COLUMNS]
    );
    const bad: string[] = [];
    for (const col of M22_COLUMNS) {
      const x = r.find((y) => y.n === col);
      const got = x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe";
      if (got !== M22_COLUMN_SHAPE[col]) bad.push(`${col}: ${got} (≠ ${M22_COLUMN_SHAPE[col]})`);
    }
    return bad.length === 0 ? pass("tipos, nulabilidad y DEFAULT como el SQL de M22") : fail(list(bad));
  });
  await c.check("post.M22.checks", "M22", "M22: 3 CHECK por nombre (precio 0..100 000 000, contacto OS con consentimiento, frase 1..120)", () =>
    constraintsByName(tx, M22_CHECKS, "c")
  );
  await c.check("post.M22.optIn", "M22", "M22: precios propios, precio oculto, contacto OS y sedes encendidas (informativo)", async () => {
    const r = await rows<{ prices: unknown; hidden: unknown; insured: unknown; total: unknown; sites: unknown }>(
      tx,
      `SELECT (SELECT count(*) FROM "PractitionerService" WHERE "priceCents" IS NOT NULL) AS prices,
              count(*) FILTER (WHERE NOT "showPublicPrice") AS hidden, count(*) FILTER (WHERE "showContactForInsured") AS insured,
              count(*) AS total, (SELECT count(*) FROM "Tenant" WHERE "siteEnabled") AS sites FROM "Practitioner"`
    );
    const x = r[0];
    // Recién migrado: 0 precios propios, 0 ocultos, 0 contacto OS, 0 sedes (todo nace con la conducta de hoy).
    return pass(
      `de ${num(x?.total)} profesionales: ${num(x?.prices)} precios propios, ${num(x?.hidden)} con precio oculto, ${num(x?.insured)} con contacto OS; ${num(x?.sites)} sedes encendidas`
    );
  });

  // M23 (CF3b · co-titular y matrícula de la persona): RUNBOOK «M23 en prod».
  await c.check("post.M23.objects", "M23", "M23: 5 columnas en Membership/UserProfile y la función user_profile_license_stamp()", () =>
    present(tx, { columns: M23_COLUMNS, procs: M23_PROCS })
  );
  await c.check("post.M23.columns", "M23", "M23: grantCoOwner boolean NOT NULL DEFAULT false; las 4 de matrícula NULL sin DEFAULT", async () => {
    const r = await rows<{ n: string; t: string; nullable: string; d: string | null }>(
      tx,
      `SELECT table_name || '.' || column_name AS n, data_type AS t, is_nullable AS nullable, column_default AS d
         FROM information_schema.columns WHERE table_schema = 'public' AND (table_name || '.' || column_name) = ANY($1::text[])`,
      [...M23_COLUMNS]
    );
    const bad: string[] = [];
    for (const col of M23_COLUMNS) {
      const x = r.find((y) => y.n === col);
      const got = x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe";
      if (got !== M23_COLUMN_SHAPE[col]) bad.push(`${col}: ${got} (≠ ${M23_COLUMN_SHAPE[col]})`);
    }
    return bad.length === 0 ? pass("tipos, nulabilidad y DEFAULT como el SQL de M23") : fail(list(bad));
  });
  await c.check("post.M23.checks", "M23", "M23: 4 CHECK por nombre (co-titular solo PRACTITIONER; número, provincia y coherencia de la matrícula)", () =>
    constraintsByName(tx, M23_CHECKS, "c")
  );
  await c.check("post.M23.trigger", "M23", "M23: trigger de UserProfile + md5 de user_profile_license_stamp() + INVOKER/search_path", () =>
    allOf(
      () => triggers(tx, "UserProfile", [M23_TRIGGER]),
      () => md5Check(tx, "user_profile_license_stamp"),
      () => invokerWithSearchPath(tx, M23_PROCS)
    )
  );
  await c.check("post.M23.optIn", "M23", "M23: co-titulares y matrículas cargadas (informativo)", async () => {
    const r = await rows<{ co: unknown; lic: unknown; users: unknown }>(
      tx,
      `SELECT (SELECT count(*) FROM "Membership" WHERE "grantCoOwner") AS co,
              count(*) FILTER (WHERE "licenseNumber" IS NOT NULL) AS lic, count(*) AS users FROM "UserProfile"`
    );
    const x = r[0];
    // Recién migrado da 0 y 0: el Titular nombra co-titulares desde Usuarios y cada persona carga su matrícula.
    return pass(`${num(x?.co)} co-titulares; de ${num(x?.users)} usuarios, ${num(x?.lic)} con matrícula`);
  });

  // M24 (CF3b · foto de la persona): RUNBOOK «M24 en prod».
  await c.check("post.M24.objects", "M24", "M24: 3 columnas en UserProfile/Practitioner", () => present(tx, { columns: M24_COLUMNS }));
  await c.check("post.M24.columns", "M24", "M24: photoStorageKey text NULL; photoUpdatedAt timestamp NULL; showPhotoPublic boolean NOT NULL DEFAULT false", async () => {
    const r = await rows<{ n: string; t: string; nullable: string; d: string | null }>(
      tx,
      `SELECT table_name || '.' || column_name AS n, data_type AS t, is_nullable AS nullable, column_default AS d
         FROM information_schema.columns WHERE table_schema = 'public' AND (table_name || '.' || column_name) = ANY($1::text[])`,
      [...M24_COLUMNS]
    );
    const bad: string[] = [];
    for (const col of M24_COLUMNS) {
      const x = r.find((y) => y.n === col);
      const got = x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe";
      if (got !== M24_COLUMN_SHAPE[col]) bad.push(`${col}: ${got} (≠ ${M24_COLUMN_SHAPE[col]})`);
    }
    return bad.length === 0 ? pass("tipos, nulabilidad y DEFAULT como el SQL de M24") : fail(list(bad));
  });
  await c.check("post.M24.checks", "M24", "M24: 2 CHECK por nombre y con su definición exacta (clave bajo users/<id>/; clave y fecha juntas)", () =>
    allOf(
      () => constraintsByName(tx, M24_CHECKS, "c"),
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE contype = 'c' AND conrelid = to_regclass('public."UserProfile"') AND conname = ANY($1::text[])`,
          [...M24_CHECKS]
        );
        const bad = M24_CHECKS.filter((n) => r.find((x) => x.n === n)?.def !== M24_CHECK_DEFS[n]);
        return bad.length === 0
          ? pass("definiciones = las del SQL de M24")
          : fail(`definición distinta a la del repo (¿creado a mano?): ${list(bad)}`);
      }
    )
  );
  await c.check("post.M24.optIn", "M24", "M24: fotos subidas y profesionales que la publican (informativo)", async () => {
    const r = await rows<{ photos: unknown; users: unknown; pub: unknown; pracs: unknown }>(
      tx,
      `SELECT count(*) FILTER (WHERE "photoStorageKey" IS NOT NULL) AS photos, count(*) AS users,
              (SELECT count(*) FROM "Practitioner" WHERE "showPhotoPublic") AS pub, (SELECT count(*) FROM "Practitioner") AS pracs
         FROM "UserProfile"`
    );
    const x = r[0];
    // Recién migrado da 0 y 0: cada persona sube su foto y la publica por consultorio desde «Mi agenda».
    return pass(`de ${num(x?.users)} usuarios, ${num(x?.photos)} con foto; de ${num(x?.pracs)} profesionales, ${num(x?.pub)} la publican`);
  });

  // M25 (CF4 · versión de Service y avisos por persona): RUNBOOK «M25 en prod».
  await c.check("post.M25.objects", "M25", "M25: Service.updatedAt y UserPreferences.notificationPrefs", () => present(tx, { columns: M25_COLUMNS }));
  await c.check("post.M25.columns", "M25", "M25: updatedAt timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP y sin NULLs; notificationPrefs jsonb NULL", async () => {
    const r = await rows<{ n: string; t: string; nullable: string; d: string | null; prec: number | null }>(
      tx,
      `SELECT table_name || '.' || column_name AS n, data_type AS t, is_nullable AS nullable, column_default AS d,
              datetime_precision::int AS prec
         FROM information_schema.columns WHERE table_schema = 'public' AND (table_name || '.' || column_name) = ANY($1::text[])`,
      [...M25_COLUMNS]
    );
    const bad: string[] = [];
    for (const col of M25_COLUMNS) {
      const x = r.find((y) => y.n === col);
      const got = x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe";
      if (got !== M25_COLUMN_SHAPE[col]) bad.push(`${col}: ${got} (≠ ${M25_COLUMN_SHAPE[col]})`);
    }
    // Milisegundos como el resto de los DateTime de Prisma: el lock optimista de LU compara versiones al ms.
    const prec = r.find((y) => y.n === "Service.updatedAt")?.prec;
    if (prec != null && prec !== 3) bad.push(`Service.updatedAt: precisión ${prec} (≠ 3)`);
    if (bad.length > 0) return fail(list(bad));
    // NOT NULL ya lo garantiza, pero es lo que pide el runbook y cubre un ALTER hecho a mano sin el DEFAULT.
    const nulls = await scalar(tx, `SELECT count(*) AS n FROM "Service" WHERE "updatedAt" IS NULL`);
    const total = await scalar(tx, `SELECT count(*) AS n FROM "Service"`);
    return nulls === 0
      ? pass(`tipos, nulabilidad y DEFAULT como el SQL de M25; ${total} servicios, 0 con updatedAt NULL`)
      : fail(`${nulls} servicios con updatedAt NULL`);
  });
  await c.check("post.M25.checks", "M25", "M25: CHECK de notificationPrefs (NULL u objeto JSON) por nombre y con su definición exacta", () =>
    allOf(
      () => constraintsByName(tx, M25_CHECKS, "c"),
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE contype = 'c' AND conrelid = to_regclass('public."UserPreferences"') AND conname = ANY($1::text[])`,
          [...M25_CHECKS]
        );
        const bad = M25_CHECKS.filter((n) => r.find((x) => x.n === n)?.def !== M25_CHECK_DEFS[n]);
        return bad.length === 0
          ? pass("definición = la del SQL de M25")
          : fail(`definición distinta a la del repo (¿creado a mano?): ${list(bad)}`);
      }
    )
  );

  // M26 (CF5 · imputación de cobros online): RUNBOOK «M26 en prod». Definiciones EXACTAS (como M24/M25): un objeto
  // homónimo más laxo creado a mano pasaría un chequeo por nombre, y estos son los que impiden imputar a otro paciente.
  await c.check("post.M26.objects", "M26", "M26: 4 columnas imputed* en OnlineCharge", () => present(tx, { columns: M26_COLUMNS }));
  await c.check("post.M26.columns", "M26", "M26: imputedBookingId/imputedByUserId text NULL; imputedKind OnlineChargeKind NULL; imputedAt timestamp(3) NULL", async () => {
    const r = await rows<{ n: string; t: string; nullable: string; d: string | null; prec: number | null }>(
      tx,
      `SELECT table_name || '.' || column_name AS n, udt_name AS t, is_nullable AS nullable, column_default AS d,
              datetime_precision::int AS prec
         FROM information_schema.columns WHERE table_schema = 'public' AND (table_name || '.' || column_name) = ANY($1::text[])`,
      [...M26_COLUMNS]
    );
    const bad: string[] = [];
    for (const col of M26_COLUMNS) {
      const x = r.find((y) => y.n === col);
      const got = x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe";
      if (got !== M26_COLUMN_SHAPE[col]) bad.push(`${col}: ${got} (≠ ${M26_COLUMN_SHAPE[col]})`);
    }
    const prec = r.find((y) => y.n === "OnlineCharge.imputedAt")?.prec;
    if (prec != null && prec !== 3) bad.push(`OnlineCharge.imputedAt: precisión ${prec} (≠ 3)`);
    return bad.length === 0 ? pass("tipos, nulabilidad y sin DEFAULT, como el SQL de M26") : fail(list(bad));
  });
  await c.check("post.M26.checks", "M26", "M26: CHECK de imputación y de anulación (+ slot_blocked) por nombre y con su definición exacta", () =>
    allOf(
      () => constraintsByName(tx, M26_CHECKS, "c"),
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE contype = 'c' AND conrelid = to_regclass('public."OnlineCharge"') AND conname = ANY($1::text[])`,
          [...M26_CHECKS]
        );
        const bad = M26_CHECKS.filter((n) => r.find((x) => x.n === n)?.def !== M26_CHECK_DEFS[n]);
        return bad.length === 0 ? pass("definiciones = las del SQL de M26") : fail(`definición distinta a la del repo (¿creado a mano?): ${list(bad)}`);
      }
    )
  );
  await c.check("post.M26.fks", "M26", "M26: FK simple y compuesta (imputedBookingId, tenantId, patientId) → Booking, RESTRICT", () =>
    allOf(
      () => constraintsByName(tx, M26_FKS, "f"),
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE contype = 'f' AND conrelid = to_regclass('public."OnlineCharge"') AND conname = ANY($1::text[])`,
          [...M26_FKS]
        );
        const bad = M26_FKS.filter((n) => r.find((x) => x.n === n)?.def !== M26_FK_DEFS[n]);
        return bad.length === 0 ? pass("definiciones = las del SQL de M26") : fail(`definición distinta a la del repo: ${list(bad)}`);
      }
    )
  );
  await c.check("post.M26.index", "M26", "M26: OnlineCharge_imputedBookingId_idx parcial (WHERE NOT NULL) y válido", async () => {
    const r = await rows<{ def: string; v: boolean }>(
      tx,
      `SELECT pg_get_indexdef(i.indexrelid) AS def, i.indisvalid AS v FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
        WHERE c.relnamespace = 'public'::regnamespace AND c.relname = $1`,
      M26_INDEX
    );
    const x = r[0];
    if (!x) return fail(`no existe ${M26_INDEX}`);
    if (!x.v) return fail(`${M26_INDEX} quedó inválido (indisvalid = false)`);
    return x.def === M26_INDEX_DEF ? pass("parcial, válido y con la definición del SQL de M26") : fail(`definición distinta: ${x.def}`);
  });
  // El md5 de las 2 funciones ya no es el de M26: M28 las reemplazó (lo verifican post.md5.* y post.M28.functions).
  await c.check("post.M26.trigger", "M26", "M26: trigger de la seña AFTER UPDATE OF status, \"imputedBookingId\" + INVOKER/search_path", () =>
    allOf(
      async () => {
        const r = await rows<{ def: string }>(
          tx,
          `SELECT pg_get_triggerdef(oid) AS def FROM pg_trigger
            WHERE tgrelid = to_regclass('public."OnlineCharge"') AND tgname = 'OnlineCharge_sync_booking' AND NOT tgisinternal AND tgenabled <> 'D'`
        );
        return r[0]?.def === M26_TRIGGER_DEF
          ? pass(`OnlineCharge_sync_booking AFTER UPDATE OF status, "imputedBookingId"`)
          : fail(r[0] ? `definición distinta: ${r[0].def}` : "OnlineCharge_sync_booking no existe o está deshabilitado");
      },
      () => invokerWithSearchPath(tx, ["online_charge_guard", "online_charge_sync_booking"])
    )
  );
  await c.check("post.M26.imputed", "M26", "M26: cobros imputados y anulados por horario bloqueado (informativo)", async () => {
    const r = await rows<{ imp: unknown; blocked: unknown }>(
      tx,
      `SELECT count(*) FILTER (WHERE "imputedBookingId" IS NOT NULL) AS imp, count(*) FILTER (WHERE "cancelReason" = 'slot_blocked') AS blocked
         FROM "OnlineCharge"`
    );
    // Recién migrado da 0 y 0: imputar y anular por bloqueo los escribe el código de CF5 después del push.
    return pass(`${num(r[0]?.imp)} imputados · ${num(r[0]?.blocked)} anulados por horario bloqueado`);
  });

  // M27 (PP · portal del paciente): RUNBOOK «M27 en prod». Definiciones EXACTAS (como M24..M26).
  await c.check("post.M27.objects", "M27", "M27: 5 tablas, 12 columnas en Tenant/Patient/Booking y las funciones patient_exercise_share_guard() y pp_no_hard_delete()", () =>
    present(tx, { tables: M27_TABLES, columns: M27_COLUMNS, procs: M27_PROCS })
  );
  await c.check("post.M27.columns", "M27", "M27: las 12 columnas nuevas NULL y sin DEFAULT (int4/int2/text/timestamp(3)); Booking no se reescribió", async () => {
    const r = await rows<{ n: string; t: string; nullable: string; d: string | null; prec: number | null }>(
      tx,
      `SELECT table_name || '.' || column_name AS n, udt_name AS t, is_nullable AS nullable, column_default AS d,
              datetime_precision::int AS prec
         FROM information_schema.columns WHERE table_schema = 'public' AND (table_name || '.' || column_name) = ANY($1::text[])`,
      [...M27_COLUMNS]
    );
    const bad: string[] = [];
    for (const col of M27_COLUMNS) {
      const x = r.find((y) => y.n === col);
      const got = x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe";
      if (got !== M27_COLUMN_SHAPE[col]) bad.push(`${col}: ${got} (≠ ${M27_COLUMN_SHAPE[col]})`);
      if (x?.t === "timestamp" && x.prec !== 3) bad.push(`${col}: precisión ${x.prec} (≠ 3)`);
    }
    if (bad.length > 0) return fail(list(bad));
    // Informativo: recién migrado nadie las escribió (el código de PP las escribe después del push).
    const n = await rows<{ t: unknown; p: unknown; b: unknown }>(
      tx,
      `SELECT (SELECT count(*) FROM "Tenant" WHERE "portalCancelMinMinutes" IS NOT NULL OR "portalRescheduleMinMinutes" IS NOT NULL
                 OR "patientDayReminderHour" IS NOT NULL) AS t,
              (SELECT count(*) FROM "Patient" WHERE "selfCreatedAt" IS NOT NULL OR "addressLine" IS NOT NULL) AS p,
              (SELECT count(*) FROM "Booking" WHERE "patientDayReminderSentAt" IS NOT NULL OR "patientReminder24hSentAt" IS NOT NULL) AS b`
    );
    return pass(
      `tipos, nulabilidad y sin DEFAULT como el SQL de M27; con valor: ${num(n[0]?.t)} consultorios, ${num(n[0]?.p)} fichas, ${num(n[0]?.b)} turnos`
    );
  });
  await c.check("post.M27.checks", "M27", `M27: ${M27_CHECKS.length} CHECK por nombre y con su definición exacta`, () =>
    allOf(
      () => constraintsByName(tx, M27_CHECKS, "c"),
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`,
          [...M27_CHECKS]
        );
        const bad = M27_CHECKS.filter((n) => r.find((x) => x.n === n)?.def !== M27_CHECK_DEFS[n]);
        return bad.length === 0 ? pass("definiciones = las del SQL de M27") : fail(`definición distinta a la del repo (¿creado a mano?): ${list(bad)}`);
      }
    )
  );
  await c.check("post.M27.fks", "M27", "M27: 8 FK (2 compuestas a Patient(id, tenantId); Exercise RESTRICT) con su definición exacta", () =>
    allOf(
      () => constraintsByName(tx, M27_FKS, "f"),
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`,
          [...M27_FKS]
        );
        const bad = M27_FKS.filter((n) => r.find((x) => x.n === n)?.def !== M27_FK_DEFS[n]);
        return bad.length === 0 ? pass("definiciones = las del SQL de M27") : fail(`definición distinta a la del repo: ${list(bad)}`);
      }
    )
  );
  await c.check("post.M27.indexes", "M27", `M27: 4 parciales con su WHERE exacto (3 únicos) y los ${M27_INDEXES.length} índices válidos`, async () => {
    const r = await rows<{ n: string; def: string; v: boolean; u: boolean }>(
      tx,
      `SELECT c.relname AS n, pg_get_indexdef(i.indexrelid) AS def, i.indisvalid AS v, i.indisunique AS u
         FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
        WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[])`,
      [...M27_INDEXES]
    );
    const missing = M27_INDEXES.filter((n) => !r.find((x) => x.n === n && x.v));
    if (missing.length) return fail(`faltan o quedaron inválidos (indisvalid = false): ${list(missing)}`);
    const badDef = M27_PARTIALS.filter((n) => r.find((x) => x.n === n)?.def !== M27_PARTIAL_DEFS[n]);
    if (badDef.length) return fail(`parciales con otra definición: ${list(badDef)}`);
    const notUnique = M27_UNIQUE_PARTIALS.filter((n) => !r.find((x) => x.n === n)?.u);
    return notUnique.length ? fail(`no son únicos: ${list(notUnique)}`) : pass(`${M27_INDEXES.length} índices válidos; 4 parciales exactos, 3 únicos`);
  });
  await c.check("post.M27.trigger", "M27", "M27: trigger BEFORE INSERT OR UPDATE + md5 de patient_exercise_share_guard() + INVOKER/search_path", () =>
    allOf(
      async () => {
        const r = await rows<{ def: string }>(
          tx,
          `SELECT pg_get_triggerdef(oid) AS def FROM pg_trigger
            WHERE tgrelid = to_regclass('public."PatientExerciseShare"') AND tgname = $1 AND NOT tgisinternal AND tgenabled <> 'D'`,
          M27_TRIGGER
        );
        return r[0]?.def === M27_TRIGGER_DEF
          ? pass(`${M27_TRIGGER} BEFORE INSERT OR UPDATE`)
          : fail(r[0] ? `definición distinta: ${r[0].def}` : `${M27_TRIGGER} no existe o está deshabilitado`);
      },
      () => md5Check(tx, "patient_exercise_share_guard"),
      () => invokerWithSearchPath(tx, M27_PROCS)
    )
  );
  // D-PP-20 en la base: el DELETE directo de perfil, domicilios, compartidos y pedidos se rechaza (P0001); las cascadas
  // de RI pasan. Un trigger faltante o deshabilitado deja borrar datos del paciente sin rastro.
  await c.check("post.M27.noHardDelete", "M27", "M27: BEFORE DELETE con pp_no_hard_delete() en las 4 tablas (no en PortalOtpChallenge) + md5", () =>
    allOf(
      async () => {
        const r = await rows<{ t: string; def: string }>(
          tx,
          `SELECT c.relname AS t, pg_get_triggerdef(g.oid) AS def FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid
            WHERE c.relnamespace = 'public'::regnamespace AND NOT g.tgisinternal AND g.tgenabled <> 'D'
              AND g.tgfoid = to_regprocedure('public.pp_no_hard_delete()')`
        );
        const bad = M27_NO_DELETE_TABLES.filter((t) => !r.some((x) => x.t === t && x.def === m27NoDeleteTriggerDef(t)));
        const extra = r.filter((x) => !(M27_NO_DELETE_TABLES as readonly string[]).includes(x.t)).map((x) => x.t);
        if (bad.length) return fail(`falta o distinto (o deshabilitado): ${list(bad.map((t) => `${t}_no_hard_delete`))}`);
        return extra.length ? fail(`en tablas de más: ${list(extra)}`) : pass(`4 triggers BEFORE DELETE: ${M27_NO_DELETE_TABLES.join(", ")}`);
      },
      () => md5Check(tx, "pp_no_hard_delete")
    )
  );
  await c.check("post.M27.rls", "M27", "M27: RLS ENABLE + FORCE; 3 SERVICE_ONLY sin policies, 2 con la de tenant", () =>
    rlsAndPolicies(tx, {
      ...Object.fromEntries(M27_SERVICE_ONLY.map((t) => [t, [] as string[]])),
      PatientExerciseShare: ["PatientExerciseShare_tenant_isolation:ALL"],
      PortalLinkRequest: ["PortalLinkRequest_tenant_isolation:ALL"],
    })
  );
  await c.check("post.M27.rows", "M27", "M27: filas en las tablas nuevas (informativo: nacen vacías)", async () => {
    const r = await rows<{ t: string; n: unknown }>(
      tx,
      M27_TABLES.map((t) => `SELECT '${t}' AS t, count(*) AS n FROM "${t}"`).join(" UNION ALL ")
    );
    return pass(list(M27_TABLES.map((t) => `${t}: ${num(r.find((x) => x.t === t)?.n)}`), 5));
  });

  // M28 (PP · cobro por plan): RUNBOOK «M28 en prod». Definiciones EXACTAS (como M24..M27).
  await c.check("post.M28.objects", "M28", "M28: OnlineChargeAllocation, 3 columnas y las 6 funciones", () =>
    present(tx, { tables: [M28_TABLE], columns: M28_COLUMNS, procs: M28_PROCS })
  );
  await c.check("post.M28.columns", "M28", "M28: planPaymentMode text NOT NULL DEFAULT 'PER_BOOKING' (solo catálogo), paymentMode/programId text NULL y las 12 de la tabla", async () => {
    const r = await rows<{ n: string; t: string; nullable: string; d: string | null; prec: number | null }>(
      tx,
      `SELECT table_name || '.' || column_name AS n, udt_name AS t, is_nullable AS nullable, column_default AS d,
              datetime_precision::int AS prec
         FROM information_schema.columns
        WHERE table_schema = 'public' AND ((table_name || '.' || column_name) = ANY($1::text[]) OR table_name = $2)`,
      [...M28_COLUMNS],
      M28_TABLE
    );
    const bad: string[] = [];
    for (const col of M28_COLUMNS) {
      const x = r.find((y) => y.n === col);
      const got = x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe";
      if (got !== M28_COLUMN_SHAPE[col]) bad.push(`${col}: ${got} (≠ ${M28_COLUMN_SHAPE[col]})`);
    }
    const alloc = r.filter((y) => y.n.startsWith(`${M28_TABLE}.`));
    for (const [col, want] of Object.entries(M28_ALLOC_COLUMN_SHAPE)) {
      const x = alloc.find((y) => y.n === `${M28_TABLE}.${col}`);
      const got = x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe";
      if (got !== want) bad.push(`${M28_TABLE}.${col}: ${got} (≠ ${want})`);
      if (x?.t === "timestamp" && x.prec !== 3) bad.push(`${M28_TABLE}.${col}: precisión ${x.prec} (≠ 3)`);
    }
    if (alloc.length !== Object.keys(M28_ALLOC_COLUMN_SHAPE).length) {
      bad.push(`${M28_TABLE}: ${alloc.length} columnas (≠ ${Object.keys(M28_ALLOC_COLUMN_SHAPE).length})`);
    }
    if (bad.length > 0) return fail(list(bad));
    // Informativo: el DEFAULT constante quedó en el catálogo (atthasmissing) y la tabla no se reescribió; una reescritura
    // posterior (VACUUM FULL, otro ALTER) lo pone en false sin que sea un error.
    const m = await rows<{ missing: boolean | null; n: unknown }>(
      tx,
      `SELECT (SELECT a.atthasmissing FROM pg_attribute a WHERE a.attrelid = to_regclass('public."BookingPaymentPolicy"')
                AND a.attname = 'planPaymentMode') AS missing,
              (SELECT count(*) FROM "BookingPaymentPolicy" WHERE "planPaymentMode" <> 'PER_BOOKING') AS n`
    );
    return pass(
      `tipos, nulabilidad y DEFAULT como el SQL de M28; DEFAULT solo de catálogo: ${m[0]?.missing ? "sí" : "no (la tabla se reescribió después)"}; ` +
        `${num(m[0]?.n)} consultorios con otro modo`
    );
  });
  await c.check("post.M28.checks", "M28", `M28: ${M28_CHECKS.length} CHECK por nombre y con su definición exacta`, () =>
    allOf(
      () => constraintsByName(tx, M28_CHECKS, "c"),
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`,
          [...M28_CHECKS]
        );
        const bad = M28_CHECKS.filter((n) => r.find((x) => x.n === n)?.def !== M28_CHECK_DEFS[n]);
        return bad.length === 0 ? pass("definiciones = las del SQL de M28") : fail(`definición distinta a la del repo (¿creado a mano?): ${list(bad)}`);
      }
    )
  );
  await c.check("post.M28.fks", "M28", `M28: ${M28_FKS.length} FK (6 compuestas por consultorio y paciente) con su definición exacta`, () =>
    allOf(
      () => constraintsByName(tx, M28_FKS, "f"),
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`,
          [...M28_FKS]
        );
        const bad = M28_FKS.filter((n) => r.find((x) => x.n === n)?.def !== M28_FK_DEFS[n]);
        return bad.length === 0 ? pass("definiciones = las del SQL de M28") : fail(`definición distinta a la del repo: ${list(bad)}`);
      }
    )
  );
  await c.check("post.M28.indexes", "M28", `M28: 2 parciales con su WHERE exacto (1 único) y los ${M28_INDEXES.length} índices válidos`, async () => {
    const r = await rows<{ n: string; def: string; v: boolean; u: boolean }>(
      tx,
      `SELECT c.relname AS n, pg_get_indexdef(i.indexrelid) AS def, i.indisvalid AS v, i.indisunique AS u
         FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
        WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[])`,
      [...M28_INDEXES]
    );
    const missing = M28_INDEXES.filter((n) => !r.find((x) => x.n === n && x.v));
    if (missing.length) return fail(`faltan o quedaron inválidos (indisvalid = false): ${list(missing)}`);
    const badDef = M28_PARTIALS.filter((n) => r.find((x) => x.n === n)?.def !== M28_PARTIAL_DEFS[n]);
    if (badDef.length) return fail(`parciales con otra definición: ${list(badDef)}`);
    return r.find((x) => x.n === "OnlineCharge_programId_live_link_key")?.u
      ? pass(`${M28_INDEXES.length} índices válidos; 2 parciales exactos, el del link vivo único`)
      : fail("OnlineCharge_programId_live_link_key no es único: dos links vivos del mismo plan cobrarían dos veces");
  });
  await c.check("post.M28.triggers", "M28", "M28: 3 triggers de la asignación con su definición exacta; los de OnlineCharge siguen siendo 3", () =>
    allOf(
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT tgname AS n, pg_get_triggerdef(oid) AS def FROM pg_trigger
            WHERE tgrelid = to_regclass('public."OnlineChargeAllocation"') AND NOT tgisinternal AND tgenabled <> 'D'`
        );
        const bad = M28_TRIGGERS.filter((n) => r.find((x) => x.n === n)?.def !== M28_TRIGGER_DEFS[n]);
        if (bad.length) return fail(`faltan, deshabilitados o distintos: ${list(bad)}`);
        return r.length === M28_TRIGGERS.length ? pass(`${M28_TRIGGERS.join(", ")}`) : fail(`${r.length} triggers (≠ ${M28_TRIGGERS.length})`);
      },
      () => triggers(tx, "OnlineCharge", ["OnlineCharge_guard", "OnlineCharge_no_truncate", "OnlineCharge_sync_booking"])
    )
  );
  await c.check("post.M28.functions", "M28", "M28: md5 de las 6 funciones (4 nuevas + las 2 de OnlineCharge reemplazadas) + INVOKER/search_path", () =>
    allOf(
      ...M28_PROCS.map((p) => () => md5Check(tx, p)),
      () => invokerWithSearchPath(tx, M28_PROCS)
    )
  );
  await c.check("post.M28.rls", "M28", "M28: OnlineChargeAllocation con RLS ENABLE + FORCE y la policy de tenant", () =>
    rlsAndPolicies(tx, { [M28_TABLE]: ["OnlineChargeAllocation_tenant_isolation:ALL"] })
  );
  // Ningún turno quedó con «lo cobrado de antemano» distinto de la fórmula única (con 0 asignaciones = la de M26).
  await c.check("post.M28.depositDrift", "M28", "M28: onlineDepositCents = booking_online_deposit_total() en todos los turnos (tiene que dar 0)", async () => {
    return depositDriftCheck(tx, "M28");
  });
  await c.check("post.M28.rows", "M28", "M28: asignaciones, pagos del plan y planes con modo propio (informativo: recién migrado da 0)", async () => {
    const r = await rows<{ a: unknown; c: unknown; p: unknown }>(
      tx,
      `SELECT (SELECT count(*) FROM "OnlineChargeAllocation") AS a,
              (SELECT count(*) FROM "OnlineCharge" WHERE "programId" IS NOT NULL) AS c,
              (SELECT count(*) FROM "TreatmentProgram" WHERE "paymentMode" IS NOT NULL) AS p`
    );
    return pass(`${num(r[0]?.a)} asignaciones · ${num(r[0]?.c)} pagos del plan · ${num(r[0]?.p)} planes con modo propio`);
  });
  // M30 (BC1 · importar pacientes): RUNBOOK «M30 en prod». Definiciones EXACTAS (como M24..M28).
  await c.check("post.M30.objects", "M30", "M30: PatientImportBatch, PatientImportRow, 8 columnas en Patient y las 3 funciones", () =>
    present(tx, { tables: M30_TABLES, columns: M30_COLUMNS, procs: M30_PROCS })
  );
  await c.check("post.M30.columns", "M30", "M30: las 8 columnas de Patient (DEFAULT constante, solo catálogo) y las de las 2 tablas", async () => {
    const r = await rows<{ n: string; t: string; nullable: string; d: string | null; prec: number | null }>(
      tx,
      `SELECT table_name || '.' || column_name AS n, udt_name AS t, is_nullable AS nullable, column_default AS d,
              datetime_precision::int AS prec
         FROM information_schema.columns
        WHERE table_schema = 'public' AND ((table_name || '.' || column_name) = ANY($1::text[]) OR table_name = ANY($2::text[]))`,
      [...M30_COLUMNS],
      [...M30_TABLES]
    );
    const bad: string[] = [];
    const shape = (x: (typeof r)[number] | undefined) => (x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe");
    for (const col of M30_COLUMNS) {
      const got = shape(r.find((y) => y.n === col));
      if (got !== M30_COLUMN_SHAPE[col]) bad.push(`${col}: ${got} (≠ ${M30_COLUMN_SHAPE[col]})`);
    }
    for (const t of M30_TABLES) {
      const want = M30_TABLE_COLUMN_SHAPE[t];
      const got = r.filter((y) => y.n.startsWith(`${t}.`));
      for (const [col, w] of Object.entries(want)) {
        const x = got.find((y) => y.n === `${t}.${col}`);
        if (shape(x) !== w) bad.push(`${t}.${col}: ${shape(x)} (≠ ${w})`);
        if (x?.t === "timestamp" && x.prec !== 3) bad.push(`${t}.${col}: precisión ${x.prec} (≠ 3)`);
      }
      if (got.length !== Object.keys(want).length) bad.push(`${t}: ${got.length} columnas (≠ ${Object.keys(want).length})`);
    }
    if (bad.length > 0) return fail(list(bad));
    // Informativo: los 3 DEFAULT constantes quedaron en el catálogo (atthasmissing) y Patient no se reescribió; una
    // reescritura posterior (VACUUM FULL, otro ALTER) lo pone en false sin que sea un error.
    const m = await rows<{ n: unknown }>(
      tx,
      `SELECT count(*) AS n FROM pg_attribute WHERE attrelid = to_regclass('public."Patient"') AND atthasmissing
          AND attname IN ('otherPhones', 'otherEmails', 'autoAssignOnFirstBooking')`
    );
    return pass(`tipos, nulabilidad y DEFAULT como el SQL de M30; DEFAULT solo de catálogo: ${num(m[0]?.n) === 3 ? "sí" : "no (Patient se reescribió después)"}`);
  });
  await c.check("post.M30.checks", "M30", `M30: ${M30_CHECKS.length} CHECK por nombre y con su definición exacta`, () =>
    allOf(
      () => constraintsByName(tx, M30_CHECKS, "c"),
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`,
          [...M30_CHECKS]
        );
        const bad = M30_CHECKS.filter((n) => r.find((x) => x.n === n)?.def !== M30_CHECK_DEFS[n]);
        return bad.length === 0 ? pass("definiciones = las del SQL de M30") : fail(`definición distinta a la del repo (¿creado a mano?): ${list(bad)}`);
      },
      async () => {
        // Ninguno de más en las 2 tablas nuevas (uno creado a mano con otro nombre no lo vería el chequeo por nombre).
        const want = M30_CHECKS.filter((n) => n.startsWith("PatientImport")).length;
        const v = await checkCount(tx, M30_TABLES, want);
        return v.status === "PASS" ? pass(`las 2 tablas con sus ${want} CHECK y ninguno de más`) : v;
      }
    )
  );
  await c.check("post.M30.fks", "M30", `M30: ${M30_FKS.length} FK (3 compuestas por consultorio) con su definición exacta`, () =>
    allOf(
      () => constraintsByName(tx, M30_FKS, "f"),
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`,
          [...M30_FKS]
        );
        const bad = M30_FKS.filter((n) => r.find((x) => x.n === n)?.def !== M30_FK_DEFS[n]);
        return bad.length === 0 ? pass("definiciones = las del SQL de M30") : fail(`definición distinta a la del repo: ${list(bad)}`);
      }
    )
  );
  await c.check("post.M30.indexes", "M30", `M30: el de expresión y 4 parciales con su definición exacta (3 únicos) y los ${M30_INDEXES.length} índices válidos`, async () => {
    const r = await rows<{ n: string; def: string; v: boolean; u: boolean }>(
      tx,
      `SELECT c.relname AS n, pg_get_indexdef(i.indexrelid) AS def, i.indisvalid AS v, i.indisunique AS u
         FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
        WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[])`,
      [...M30_INDEXES]
    );
    const missing = M30_INDEXES.filter((n) => !r.find((x) => x.n === n && x.v));
    if (missing.length) return fail(`faltan o quedaron inválidos (indisvalid = false): ${list(missing)}`);
    const badDef = M30_PARTIALS.filter((n) => r.find((x) => x.n === n)?.def !== M30_PARTIAL_DEFS[n]);
    if (badDef.length) return fail(`con otra definición: ${list(badDef)}`);
    const notUnique = M30_UNIQUE_PARTIALS.filter((n) => !r.find((x) => x.n === n)?.u);
    if (notUnique.length) return fail(`no son únicos: ${list(notUnique)}`);
    const contactUnique = r.filter((x) => (x.n === "Patient_tenantId_email_idx" || x.n === "Patient_tenantId_phone_idx") && x.u);
    return contactUnique.length
      ? fail(`${list(contactUnique.map((x) => x.n))} es ÚNICO: email y teléfono no deben serlo (C-IMP8)`)
      : pass(`${M30_INDEXES.length} índices válidos; 5 de expresión/parciales exactos, 3 únicos`);
  });
  await c.check("post.M30.droppedKeys", "M30", "M30: Patient_tenantId_email_key y _phone_key ya no existen (decisión 3 de Martin)", async () => {
    const r = await rows<{ n: string }>(
      tx,
      `SELECT relname AS n FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = ANY($1::text[]) ORDER BY 1`,
      [...M30_DROPPED_KEYS]
    );
    return r.length === 0
      ? pass("los 2 únicos se borraron: email y teléfono repetidos entre fichas se aceptan")
      : fail(`siguen existiendo: ${list(r.map((x) => x.n))} (¿re-creados a mano?)`);
  });
  await c.check("post.M30.triggers", "M30", "M30: Patient_import_guard (BEFORE UPDATE OF …) y Booking_import_autoassign (AFTER INSERT OR UPDATE OF \"patientId\") exactos y habilitados", async () => {
    const r = await rows<{ n: string; def: string }>(
      tx,
      `SELECT tgname AS n, pg_get_triggerdef(oid) AS def FROM pg_trigger
        WHERE tgrelid IN (to_regclass('public."Patient"'), to_regclass('public."Booking"')) AND NOT tgisinternal
          AND tgenabled <> 'D' AND tgname = ANY($1::text[])`,
      [...M30_TRIGGERS]
    );
    const bad = M30_TRIGGERS.filter((n) => r.find((x) => x.n === n)?.def !== M30_TRIGGER_DEFS[n]);
    return bad.length === 0 ? pass(M30_TRIGGERS.join(", ")) : fail(`faltan, deshabilitados o distintos: ${list(bad)}`);
  });
  await c.check("post.M30.functions", "M30", "M30: md5 de las 3 funciones; patient_dni_norm IMMUTABLE; las 2 del trigger INVOKER con search_path fijo", () =>
    allOf(
      ...M30_PROCS.map((p) => () => md5Check(tx, p)),
      () => invokerWithSearchPath(tx, ["patient_import_guard", "booking_import_autoassign"]),
      async () => {
        const r = await rows<{ vol: string; secdef: boolean }>(
          tx,
          `SELECT provolatile::text AS vol, prosecdef AS secdef FROM pg_proc
            WHERE pronamespace = 'public'::regnamespace AND proname = 'patient_dni_norm'`
        );
        // Un índice de expresión exige IMMUTABLE; SECURITY DEFINER no tiene sentido para una función pura.
        return r.length === 1 && r[0].vol === "i" && !r[0].secdef
          ? pass("patient_dni_norm IMMUTABLE, INVOKER")
          : fail(`patient_dni_norm: ${r.length} definiciones, volatilidad ${r[0]?.vol ?? "?"}, secdef ${r[0]?.secdef ?? "?"}`);
      }
    )
  );
  await c.check("post.M30.rls", "M30", "M30: PatientImportBatch y PatientImportRow con RLS ENABLE + FORCE y la policy de tenant", () =>
    rlsAndPolicies(tx, {
      PatientImportBatch: ["PatientImportBatch_tenant_isolation:ALL"],
      PatientImportRow: ["PatientImportRow_tenant_isolation:ALL"],
    })
  );
  await c.check("post.M30.rows", "M30", "M30: lotes, filas y fichas importadas / con la marca / con motivo (informativo: recién migrado da 0)", async () => {
    const r = await rows<{ b: unknown; r: unknown; i: unknown; f: unknown; a: unknown }>(
      tx,
      `SELECT (SELECT count(*) FROM "PatientImportBatch") AS b, (SELECT count(*) FROM "PatientImportRow") AS r,
              (SELECT count(*) FROM "Patient" WHERE "importBatchId" IS NOT NULL) AS i,
              (SELECT count(*) FROM "Patient" WHERE "autoAssignOnFirstBooking") AS f,
              (SELECT count(*) FROM "Patient" WHERE "archivedReason" IS NOT NULL) AS a`
    );
    const x = r[0];
    return pass(
      `${num(x?.b)} lotes · ${num(x?.r)} filas · ${num(x?.i)} fichas importadas · ${num(x?.f)} con la marca · ${num(x?.a)} con motivo de archivo`
    );
  });

  // M31 (F1 · ejercicios con imágenes y link público): RUNBOOK «M31 en prod». Definiciones EXACTAS (como M24..M30).
  await c.check("post.M31.objects", "M31", "M31: ExerciseImage y las 7 columnas de Exercise / PatientExerciseShare", () =>
    present(tx, { tables: [M31_TABLE], columns: M31_COLUMNS })
  );
  await c.check("post.M31.columns", "M31", "M31: las 7 columnas (Exercise.updatedAt NOT NULL DEFAULT, solo catálogo) y las 13 de ExerciseImage", async () => {
    const r = await rows<{ n: string; t: string; nullable: string; d: string | null; prec: number | null }>(
      tx,
      `SELECT table_name || '.' || column_name AS n, udt_name AS t, is_nullable AS nullable, column_default AS d,
              datetime_precision::int AS prec
         FROM information_schema.columns
        WHERE table_schema = 'public' AND ((table_name || '.' || column_name) = ANY($1::text[]) OR table_name = $2)`,
      [...M31_COLUMNS],
      M31_TABLE
    );
    const bad: string[] = [];
    const shape = (x: (typeof r)[number] | undefined) => (x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe");
    for (const col of M31_COLUMNS) {
      const x = r.find((y) => y.n === col);
      if (shape(x) !== M31_COLUMN_SHAPE[col]) bad.push(`${col}: ${shape(x)} (≠ ${M31_COLUMN_SHAPE[col]})`);
      if (x?.t === "timestamp" && x.prec !== 3) bad.push(`${col}: precisión ${x.prec} (≠ 3)`);
    }
    const got = r.filter((y) => y.n.startsWith(`${M31_TABLE}.`));
    for (const [col, w] of Object.entries(M31_TABLE_COLUMN_SHAPE)) {
      const x = got.find((y) => y.n === `${M31_TABLE}.${col}`);
      if (shape(x) !== w) bad.push(`${M31_TABLE}.${col}: ${shape(x)} (≠ ${w})`);
      if (x?.t === "timestamp" && x.prec !== 3) bad.push(`${M31_TABLE}.${col}: precisión ${x.prec} (≠ 3)`);
    }
    if (got.length !== Object.keys(M31_TABLE_COLUMN_SHAPE).length) {
      bad.push(`${M31_TABLE}: ${got.length} columnas (≠ ${Object.keys(M31_TABLE_COLUMN_SHAPE).length})`);
    }
    if (bad.length > 0) return fail(list(bad));
    // Informativo: el DEFAULT estable quedó en el catálogo (atthasmissing) y Exercise no se reescribió; una reescritura
    // posterior (VACUUM FULL, otro ALTER) lo pone en false sin que sea un error. Ninguna fila sin versión.
    const m = await rows<{ missing: boolean | null; n: unknown }>(
      tx,
      `SELECT (SELECT a.atthasmissing FROM pg_attribute a WHERE a.attrelid = to_regclass('public."Exercise"')
                AND a.attname = 'updatedAt') AS missing,
              (SELECT count(*) FROM "Exercise" WHERE "updatedAt" IS NULL) AS n`
    );
    if (num(m[0]?.n) > 0) return fail(`${num(m[0]?.n)} ejercicios con updatedAt NULL (la columna es NOT NULL: ¿se cambió a mano?)`);
    return pass(`tipos, nulabilidad y DEFAULT como el SQL de M31; DEFAULT solo de catálogo: ${m[0]?.missing ? "sí" : "no (Exercise se reescribió después)"}`);
  });
  await c.check("post.M31.checks", "M31", `M31: ${M31_CHECKS.length} CHECK por nombre y con su definición exacta`, () =>
    allOf(
      () => constraintsByName(tx, M31_CHECKS, "c"),
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`,
          [...M31_CHECKS]
        );
        const bad = M31_CHECKS.filter((n) => r.find((x) => x.n === n)?.def !== M31_CHECK_DEFS[n]);
        return bad.length === 0 ? pass("definiciones = las del SQL de M31") : fail(`definición distinta a la del repo (¿creado a mano?): ${list(bad)}`);
      },
      async () => {
        // Ninguno de más en la tabla nueva (uno creado a mano con otro nombre no lo vería el chequeo por nombre).
        const want = M31_CHECKS.filter((n) => n.startsWith(`${M31_TABLE}_`)).length;
        const v = await checkCount(tx, [M31_TABLE], want);
        return v.status === "PASS" ? pass(`${M31_TABLE} con sus ${want} CHECK y ninguno de más`) : v;
      }
    )
  );
  await c.check("post.M31.fks", "M31", `M31: ${M31_FKS.length} FK (la compuesta a Exercise(id, tenantId)) con su definición exacta`, () =>
    allOf(
      () => constraintsByName(tx, M31_FKS, "f"),
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`,
          [...M31_FKS]
        );
        const bad = M31_FKS.filter((n) => r.find((x) => x.n === n)?.def !== M31_FK_DEFS[n]);
        return bad.length === 0 ? pass("definiciones = las del SQL de M31") : fail(`definición distinta a la del repo: ${list(bad)}`);
      }
    )
  );
  await c.check("post.M31.indexes", "M31", `M31: los ${M31_INDEXES.length} índices válidos y exactos (4 únicos) y el de posición DEFERRABLE INITIALLY DEFERRED`, async () => {
    const r = await rows<{ n: string; def: string; v: boolean; u: boolean }>(
      tx,
      `SELECT c.relname AS n, pg_get_indexdef(i.indexrelid) AS def, i.indisvalid AS v, i.indisunique AS u
         FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
        WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[])`,
      [...M31_INDEXES]
    );
    const missing = M31_INDEXES.filter((n) => !r.find((x) => x.n === n && x.v));
    if (missing.length) return fail(`faltan o quedaron inválidos (indisvalid = false): ${list(missing)}`);
    const badDef = M31_INDEXES.filter((n) => r.find((x) => x.n === n)?.def !== M31_INDEX_DEFS[n]);
    if (badDef.length) return fail(`con otra definición: ${list(badDef)}`);
    const notUnique = M31_UNIQUE_INDEXES.filter((n) => !r.find((x) => x.n === n)?.u);
    if (notUnique.length) return fail(`no son únicos: ${list(notUnique)}`);
    // Sin DEFERRABLE, el reorden de C-EJ2 (permutar posiciones en una tx) falla con 23505 en la primera sentencia.
    const d = await rows<{ t: string; def: string; d: boolean; dd: boolean }>(
      tx,
      `SELECT contype::text AS t, pg_get_constraintdef(oid) AS def, condeferrable AS d, condeferred AS dd FROM pg_constraint
        WHERE connamespace = 'public'::regnamespace AND conname = $1`,
      M31_DEFERRABLE
    );
    const x = d[0];
    if (!x || x.t !== "u" || !x.d || !x.dd || x.def !== M31_DEFERRABLE_DEF) {
      return fail(`${M31_DEFERRABLE} no es la constraint UNIQUE DEFERRABLE INITIALLY DEFERRED (${x ? x.def : "no existe"})`);
    }
    return pass(`${M31_INDEXES.length} índices válidos y exactos, 4 únicos; ${M31_DEFERRABLE} ${M31_DEFERRABLE_DEF.replace(/^UNIQUE \([^)]*\) /, "")}`);
  });
  await c.check("post.M31.rls", "M31", "M31: ExerciseImage con RLS ENABLE + FORCE y la policy de tenant", () =>
    rlsAndPolicies(tx, { [M31_TABLE]: ["ExerciseImage_tenant_isolation:ALL"] })
  );
  await c.check("post.M31.rows", "M31", "M31: totales (= pre.M31.counts) e imágenes, defaults, peso/descanso y links (informativo: recién migrado, 0)", async () => {
    // Los totales se comparan con los del `pre.M31.counts` (M31 no agrega ni borra filas).
    const r = await rows<{ te: unknown; ts: unknown; i: unknown; e: unknown; p: unknown; l: unknown }>(
      tx,
      `SELECT (SELECT count(*) FROM "Exercise") AS te, (SELECT count(*) FROM "PatientExerciseShare") AS ts,
              (SELECT count(*) FROM "ExerciseImage") AS i,
              (SELECT count(*) FROM "Exercise" WHERE "defaultWeightGrams" IS NOT NULL OR "defaultRestSeconds" IS NOT NULL) AS e,
              (SELECT count(*) FROM "PatientExerciseShare" WHERE "weightGrams" IS NOT NULL OR "restSeconds" IS NOT NULL) AS p,
              (SELECT count(*) FROM "PatientExerciseShare" WHERE "publicCode" IS NOT NULL) AS l`
    );
    const x = r[0];
    return pass(
      `${num(x?.te)} ejercicios · ${num(x?.ts)} compartidos · ${num(x?.i)} imágenes · ${num(x?.e)} ejercicios con peso/descanso por defecto · ${num(x?.p)} compartidos con peso/descanso · ${num(x?.l)} links públicos`
    );
  });
}

// ─── roles de base (CF4 OPS, plan §31.6) ─────────────────────────────────────

/** Los dos roles de `prisma/roles.supabase.sql` (y de `roles.local.sql` para el ensayo local). */
export const DB_ROLES = {
  kinesoft_app: { bypassRls: false },
  kinesoft_service: { bypassRls: true },
} as const;
type DbRoleName = keyof typeof DB_ROLES;
const DB_ROLE_NAMES = Object.keys(DB_ROLES) as DbRoleName[];

const TABLE_PRIVS = ["SELECT", "INSERT", "UPDATE", "DELETE"] as const;
const SEQ_PRIVS = ["USAGE", "SELECT"] as const;

/**
 * Tablas con `tenantId` SIN RLS a propósito: el ALLOWLIST de `scripts/guard-tenant-isolation.mjs` (son del usuario, el
 * `tenantId` es un puntero, no la pertenencia). Si el guard suma una, va acá también.
 */
export const RLS_TENANT_EXEMPT = ["UserPreferences", "Favorite"] as const;

async function existingRoles(tx: Tx): Promise<Set<string>> {
  const r = await rows<{ rolname: string }>(tx, `SELECT rolname FROM pg_roles WHERE rolname = ANY($1::text[])`, DB_ROLE_NAMES);
  return new Set(r.map((x) => x.rolname));
}

/**
 * Chequeos de `--roles` (CF4 OPS, plan §31.6). Por qué: el cambio de roles de prod es un GRANT faltante de distancia de
 * dejar el turnero o el webhook sin poder escribir una tabla (la app como `postgres` lo tapaba todo). Antes del cambio
 * lo esperado es FAIL en «existen» (y SKIP en lo que depende de los roles); después de `roles.supabase.sql`, todo PASS.
 *
 * - Atributos: los dos LOGIN y NOSUPERUSER; la app NOBYPASSRLS (si no, la RLS no aplica) y el service BYPASSRLS (si
 *   no, las superficies sin Actor no ven ningún consultorio).
 * - GRANTs: `has_table_privilege` / `has_sequence_privilege` (cuentan herencia y PUBLIC) sobre TODAS las tablas y
 *   secuencias de `public`, listando las que faltan. `_prisma_migrations` incluida: Sistema la lee por el service.
 * - Default privileges: por cada dueño de tablas de `public` (el que corre las migraciones: `postgres` en Supabase,
 *   `kinesoft` en el Docker), `pg_default_acl` del schema `public` (o global) tiene que dar a cada rol
 *   SELECT/INSERT/UPDATE/DELETE en tablas y USAGE/SELECT en secuencias. Sin eso, la próxima migración que cree una
 *   tabla la deja sin permisos para la app (el `GRANT … ON ALL TABLES` es una foto).
 * - RLS: toda tabla de `public` con columna `tenantId` (salvo `RLS_TENANT_EXEMPT`) con ENABLE + FORCE. El guard
 *   (`npm run guard:isolation`) mira las migraciones del repo; esto mira la base viva.
 * - `max_connections` y las conexiones abiertas ahora: informativo (WARN arriba del 80 %), para dimensionar el
 *   `connection_limit` de cada URL del pooler.
 */
export async function collectRolesChecks(tx: Tx): Promise<CheckRow[]> {
  const c = new Collector(tx);
  await rolesChecks(c, tx);
  return c.rows;
}

async function rolesChecks(c: Collector, tx: Tx): Promise<void> {
  const G = "roles";
  let have = new Set<string>();
  await c.check("roles.exist", G, "Roles kinesoft_app y kinesoft_service existen", async () => {
    have = await existingRoles(tx);
    const missing = DB_ROLE_NAMES.filter((r) => !have.has(r));
    return missing.length === 0
      ? pass("los dos existen")
      : fail(`faltan: ${list(missing)} (antes del cambio es lo esperado: corré roles.supabase.sql, DEPLOYMENT §1)`);
  });

  for (const role of DB_ROLE_NAMES) {
    const wantBypass = DB_ROLES[role].bypassRls;
    if (!have.has(role)) {
      for (const [id, title] of [
        ["attrs", "atributos"],
        ["schema", "USAGE en el schema public"],
        ["tables", "GRANT sobre todas las tablas"],
        ["sequences", "GRANT sobre todas las secuencias"],
        ["defaults", "default privileges (tablas y secuencias futuras)"],
      ] as const) {
        c.add(`roles.${role}.${id}`, G, `${role}: ${title}`, skip("el rol no existe"));
      }
      continue;
    }
    await c.check(`roles.${role}.attrs`, G, `${role}: atributos`, async () => {
      const [r] = await rows<{ login: boolean; sup: boolean; bypass: boolean }>(
        tx,
        `SELECT rolcanlogin AS login, rolsuper AS sup, rolbypassrls AS bypass FROM pg_roles WHERE rolname = $1`,
        role
      );
      const problems: string[] = [];
      if (!r.login) problems.push("sin LOGIN");
      if (r.sup) problems.push("es SUPERUSER (ignora la RLS)");
      if (r.bypass !== wantBypass) problems.push(wantBypass ? "sin BYPASSRLS (las superficies sin Actor no verían nada)" : "con BYPASSRLS (la RLS no aplica)");
      const label = `LOGIN · ${wantBypass ? "BYPASSRLS" : "NOBYPASSRLS"} · NOSUPERUSER`;
      return problems.length === 0 ? pass(label) : fail(`esperado ${label}: ${problems.join(", ")}`);
    });
    await c.check(`roles.${role}.schema`, G, `${role}: USAGE en el schema public`, async () =>
      (await scalar(tx, `SELECT count(*) AS n WHERE has_schema_privilege($1, 'public', 'USAGE')`, role)) === 1
        ? pass("USAGE")
        : fail("sin USAGE en public: no ve ninguna tabla")
    );
    await c.check(`roles.${role}.tables`, G, `${role}: GRANT sobre todas las tablas`, async () => {
      const r = await rows<{ t: string; missing: string[] }>(
        tx,
        `SELECT c.relname AS t,
                array_remove(ARRAY[
                  CASE WHEN has_table_privilege($1, c.oid, 'SELECT') THEN NULL ELSE 'SELECT' END,
                  CASE WHEN has_table_privilege($1, c.oid, 'INSERT') THEN NULL ELSE 'INSERT' END,
                  CASE WHEN has_table_privilege($1, c.oid, 'UPDATE') THEN NULL ELSE 'UPDATE' END,
                  CASE WHEN has_table_privilege($1, c.oid, 'DELETE') THEN NULL ELSE 'DELETE' END
                ], NULL) AS missing
           FROM pg_class c
          WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
          ORDER BY c.relname`,
        role
      );
      const bad = r.filter((x) => x.missing.length > 0).map((x) => `${x.t} (${x.missing.join("/")})`);
      return bad.length === 0
        ? pass(`${r.length} tablas con ${TABLE_PRIVS.join("/")}`)
        : fail(`faltan GRANTs en ${bad.length} de ${r.length}: ${list(bad, 10)}`);
    });
    await c.check(`roles.${role}.sequences`, G, `${role}: GRANT sobre todas las secuencias`, async () => {
      const r = await rows<{ s: string; usage: boolean; sel: boolean }>(
        tx,
        `SELECT c.relname AS s, has_sequence_privilege($1, c.oid, 'USAGE') AS usage, has_sequence_privilege($1, c.oid, 'SELECT') AS sel
           FROM pg_class c
          WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'S'
          ORDER BY c.relname`,
        role
      );
      const bad = r.filter((x) => !x.usage || !x.sel).map((x) => `${x.s} (${[x.usage ? "" : "USAGE", x.sel ? "" : "SELECT"].filter(Boolean).join("/")})`);
      return bad.length === 0
        ? pass(r.length === 0 ? "no hay secuencias en public" : `${r.length} secuencias con ${SEQ_PRIVS.join("/")}`)
        : fail(`faltan GRANTs en ${bad.length} de ${r.length}: ${list(bad, 10)}`);
    });
    await c.check(`roles.${role}.defaults`, G, `${role}: default privileges (tablas y secuencias futuras)`, async () => {
      // Por dueño de tablas de public (quien corre las migraciones). `defaclnamespace = 0` = global para ese dueño.
      const r = await rows<{ owner: string; objtype: string; privs: string[] | null }>(
        tx,
        `WITH owners AS (
           SELECT DISTINCT c.relowner AS oid FROM pg_class c
            WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
         ), kinds AS (SELECT unnest(ARRAY['r', 'S']) AS objtype)
         SELECT pg_get_userbyid(o.oid) AS owner, k.objtype,
                (SELECT array_agg(DISTINCT e.privilege_type)
                   FROM pg_default_acl d, aclexplode(d.defaclacl) e
                  WHERE d.defaclrole = o.oid
                    AND d.defaclobjtype::text = k.objtype
                    AND d.defaclnamespace IN (0, 'public'::regnamespace)
                    AND e.grantee = (SELECT oid FROM pg_roles WHERE rolname = $1)) AS privs
           FROM owners o CROSS JOIN kinds k
          ORDER BY 1, 2`,
        role
      );
      const problems: string[] = [];
      for (const x of r) {
        const want: readonly string[] = x.objtype === "r" ? TABLE_PRIVS : SEQ_PRIVS;
        const lack = want.filter((p) => !(x.privs ?? []).includes(p));
        if (lack.length) problems.push(`${x.owner} · ${x.objtype === "r" ? "tablas" : "secuencias"} sin ${lack.join("/")}`);
      }
      const owners = [...new Set(r.map((x) => x.owner))];
      return problems.length === 0
        ? pass(`para tablas y secuencias nuevas de ${list(owners)}`)
        : fail(`${list(problems, 6)} (ALTER DEFAULT PRIVILEGES FOR ROLE <dueño> de roles.supabase.sql)`);
    });
  }

  await c.check("roles.rls", G, "RLS ENABLE + FORCE en las tablas con tenantId", async () => {
    const r = await rows<{ t: string; e: boolean; f: boolean }>(
      tx,
      `SELECT c.relname AS t, c.relrowsecurity AS e, c.relforcerowsecurity AS f
         FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
          AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenantId' AND NOT a.attisdropped)
          AND c.relname <> ALL($1::text[])
        ORDER BY c.relname`,
      [...RLS_TENANT_EXEMPT]
    );
    const bad = r.filter((x) => !x.e || !x.f).map((x) => `${x.t}${x.e ? "" : " sin ENABLE"}${x.f ? "" : " sin FORCE"}`);
    return bad.length === 0
      ? pass(`${r.length} tablas con ENABLE + FORCE (exentas a propósito: ${list(RLS_TENANT_EXEMPT)})`)
      : fail(`sin RLS completa: ${list(bad, 10)}`);
  });

  await c.check("roles.maxConnections", G, "max_connections y conexiones abiertas", async () => {
    const [r] = await rows<{ max: number; open: unknown }>(
      tx,
      `SELECT current_setting('max_connections')::int AS max, (SELECT count(*) FROM pg_stat_activity) AS open`
    );
    const open = num(r.open);
    const detail = `max_connections = ${r.max} · abiertas ahora: ${open} (app connection_limit=3 + service 1 por instancia, por el pooler)`;
    return open > r.max * 0.8 ? warn(`${detail}: más del 80 % en uso`) : pass(detail);
  });
}

// ─── entrada ────────────────────────────────────────────────────────────────

export async function runProdPrecheck(o: PrecheckOptions): Promise<PrecheckResult> {
  const out = await withReadOnlyTx(o.db, async (tx) => {
    const c = new Collector(tx);
    if (o.mode === "roles") {
      await rolesChecks(c, tx);
      return c.rows;
    }
    const ms = await loadMigState(tx, o.migrationsDir);
    await commonChecks(c, tx, o, o.mode);
    if (o.mode === "pre") await preChecks(c, tx, o, ms);
    else await postChecks(c, tx, o, ms);
    return c.rows;
  });
  return { mode: o.mode, rows: out, failed: out.some((r) => r.status === "FAIL") };
}

/** Tabla de texto para pegar en el chat (sin colores: se copia tal cual). */
export function formatPrecheckTable(r: PrecheckResult): string {
  const lines: string[] = [];
  // Agrupado por bloque (Base y después M12 → M27 en orden de aplicación), estable dentro de cada uno: los chequeos
  // se ejecutan en el orden que conviene a la tx, pero se leen por migración.
  const rank = (g: string) => (g === "base" || g === "roles" ? 0 : 1 + TRACKED_MIGRATIONS.findIndex((m) => m.key === g));
  const sorted = r.rows.map((row, i) => ({ row, i })).sort((a, b) => rank(a.row.group) - rank(b.row.group) || a.i - b.i);
  const counts = { PASS: 0, WARN: 0, FAIL: 0, SKIP: 0 } as Record<CheckStatus, number>;
  let group = "";
  for (const { row } of sorted) {
    counts[row.status] += 1;
    if (row.group !== group) {
      group = row.group;
      lines.push("", `── ${group === "base" ? "Base" : group === "roles" ? "Roles de base" : group} ──`);
    }
    lines.push(`[${row.status}] ${row.title}`, `       ${row.detail}`);
  }
  lines.push(
    "",
    `Resultado --${r.mode}: ${counts.PASS} PASS · ${counts.WARN} WARN · ${counts.FAIL} FAIL · ${counts.SKIP} SKIP → ${
      r.failed ? "HAY FAIL: no sigas con el paso siguiente" : counts.WARN ? "sin FAIL (revisá los WARN)" : "todo en verde"
    }`
  );
  return lines.join("\n");
}
