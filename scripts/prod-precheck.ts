/**
 * INF-S · Prechecks y postchecks de SOLO LECTURA del día del push (plan §26.7, `.docs/historico/PUSH-DIA.md` paso D) —
 * wrapper fino del CLI. La lógica vive en `scripts/lib/prod-precheck-core.ts` (con su test de integración contra el
 * Docker, `tests/integration/inf-prod-precheck.test.ts`).
 *
 * Lo corre Martin, nunca un agente (decisión 1 del 22-oct). Pega la salida en el chat y el agente la verifica antes
 * de cada paso:
 *   1. `--pre`  → backup (`db:prod:backup`) → `db:prod:deploy`. M12..M24 ya están en prod (M22..M24 desde el push de
 *      CF3 del 05-nov) y las pendientes son M25 `cf4_version_servicios_avisos` (CF4, 09-nov), M26
 *      `cf5_cobros_imputacion` (CF5, 10-nov), M27 `pp_portal_paciente` y M28 `pp_cobro_plan` (PP, 11-nov) y M30
 *      `bc_import_pacientes` (BC1, 12-nov; M29 reservada), M31 `bc_ejercicios` (F1, 13-nov), M32 `bc_hc_por_registro`
 *      (BC2, 14-nov: HC por registro; con el MENSAJE A TMP entre el `--pre` y el backup, con los números de R2) y M33
 *      `bc_cargos_ausencia` (BC3, 15-nov: cargos por ausencia + 4B; fuera del horario del turnero, con `pre.M33.liveHolds`
 *      = 0, anotando `pre.M33.f2Deferred` para el `--post`), M34 `bc_archivados` + M35 `bc_archivados_unicos` (BC4,
 *      16-nov: Archivados; juntas y fuera del horario del turnero, con `pre.M35.oldUniques` y `pre.M35.collisions` = 0; si
 *      M35 cae por lock, M34 queda y se reintenta solo M35); MIGRACIONES-RUNBOOK «M25 en prod» … «M34+M35 en prod». La que
 *      ya se aplicó con un push anterior sale «ya aplicada» y sus prechecks SKIP; las que siguen pendientes van juntas, en
 *      orden (M25 → M26 → M27 → M28 → M30 → M31 → M32 → M33 → M34 → M35).
 *   2. `--post` → push. `--booking-relfilenode=<el que imprimió el --pre>` es opcional: ni M25, ni M26, ni M27, ni M28,
 *      ni M30, ni M31, ni M32, ni M33, ni M34, ni M35 reescriben "Booking" (M26 y M28 le agregan FKs entrantes; M27, 2
 *      columnas NULL sin DEFAULT; M30, un trigger; M32, un índice parcial; M33, 9 columnas NULL sin DEFAULT, 3 CHECK, 2
 *      parciales y el segundo trigger; M34, 2 columnas NULL y un CHECK NOT VALID; M35, el VALIDATE de ese CHECK).
 *      `--f2-deferred=<el pre.M33.f2Deferred del --pre>` es opcional: `post.M33.f2Backfill` compara el total del
 *      backfill 4B (sin él, solo verifica que cada marca salga del audit). El `--post` de M32/M33 va INMEDIATAMENTE después
 *      del deploy: `post.M32.backfill` y `post.M33.f2Backfill` comparan contra lo que existía al aplicar cada una.
 *   3. `--roles` (CF4 OPS, plan §31.6): solo los roles de base (`kinesoft_app` / `kinesoft_service`: atributos, GRANTs
 *      sobre todas las tablas y secuencias, default privileges, RLS en las tablas con tenantId, `max_connections`).
 *      Antes y después de `prisma/roles.supabase.sql` (DEPLOYMENT §1); no mira migraciones.
 *
 * Seguridad:
 *  - Una sola tx `READ ONLY`: Postgres rechaza cualquier write.
 *  - Conexión: DIRECT_URL (owner, BYPASSRLS) si está, si no DATABASE_URL; se imprime el NOMBRE de la variable, nunca
 *    el valor. Sin fallback a localhost.
 *  - `assertSafeTarget`: local libre; remoto solo con KINESOFT_CONFIRM_PROD=<project ref>.
 *  - La tabla no lleva valores secretos (conteos, nombres de objetos, ids, versiones, el nombre del rol).
 *  - `pg_dump --version` se lee del PATH local (el mismo binario que usa `db:prod:backup`); no se conecta a nada.
 *  - Exit code 1 si hay algún FAIL (o si el script no pudo correr), 0 si no.
 *
 * Uso:
 *   npm run db:prod:precheck -- --pre                      (= dotenv -e .env.prod.local -- tsx scripts/prod-precheck.ts)
 *   KINESOFT_CONFIRM_PROD=<ref> npm run db:prod:precheck -- --pre
 *   KINESOFT_CONFIRM_PROD=<ref> npm run db:prod:precheck -- --post [--booking-relfilenode=<n>] [--f2-deferred=<n>]
 *   KINESOFT_CONFIRM_PROD=<ref> npm run db:prod:precheck -- --roles
 * Local (Docker :5433, para ensayar):
 *   npx dotenv -e .env.local -- npx tsx scripts/prod-precheck.ts --post   (o --roles)
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { formatPrecheckTable, runProdPrecheck, type PrecheckMode } from "./lib/prod-precheck-core";
import { assertSafeTarget } from "./lib/assert-safe-target";

const NAME = "prod-precheck";

function arg(name: string): string | undefined {
  const pref = `--${name}=`;
  return process.argv.find((a) => a.startsWith(pref))?.slice(pref.length);
}

function pgDumpVersion(): string | null {
  try {
    return execFileSync("pg_dump", ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

async function main(): Promise<number> {
  const modes = (["pre", "post", "roles"] as const).filter((m) => process.argv.includes(`--${m}`));
  if (modes.length !== 1) {
    console.error(
      `[${NAME}] Indicá UNO: --pre (antes del backup y el deploy), --post (después del deploy) o --roles (roles de base, DEPLOYMENT §1).`
    );
    return 1;
  }
  const mode: PrecheckMode = modes[0];
  const rfnArg = arg("booking-relfilenode");
  const bookingRelfilenode = rfnArg !== undefined ? Number(rfnArg) : null;
  if (rfnArg !== undefined && !(Number.isInteger(bookingRelfilenode) && (bookingRelfilenode ?? 0) > 0)) {
    console.error(`[${NAME}] --booking-relfilenode tiene que ser un entero positivo (el que imprimió el --pre).`);
    return 1;
  }
  const f2Arg = arg("f2-deferred");
  const f2Deferred = f2Arg !== undefined ? Number(f2Arg) : null;
  if (f2Arg !== undefined && !(Number.isInteger(f2Deferred) && (f2Deferred ?? -1) >= 0)) {
    console.error(`[${NAME}] --f2-deferred tiene que ser un entero ≥ 0 (el pre.M33.f2Deferred que imprimió el --pre).`);
    return 1;
  }

  const envName = process.env.DIRECT_URL ? "DIRECT_URL" : "DATABASE_URL";
  const url = process.env[envName];
  console.log(`[${NAME}] conexión: ${envName} · modo --${mode} · tx READ ONLY`);
  assertSafeTarget({ url, allowRemote: true, confirm: process.env.KINESOFT_CONFIRM_PROD, scriptName: NAME });

  const pgDump = pgDumpVersion();
  console.log(`[${NAME}] pg_dump local: ${pgDump ?? "no encontrado en el PATH"}`);

  const db = new PrismaClient({ datasources: { db: { url } } });
  try {
    const r = await runProdPrecheck({
      db,
      mode,
      migrationsDir: path.join(process.cwd(), "prisma", "migrations"),
      pgDumpVersion: pgDump,
      bookingRelfilenode,
      f2Deferred,
    });
    console.log(formatPrecheckTable(r));
    return r.failed ? 1 : 0;
  } finally {
    await db.$disconnect();
  }
}

// Importable sin disparar el CLI (mismo patrón que saas-reanchor).
if (!process.env.VITEST) {
  main()
    .then((code) => process.exit(code))
    .catch((e) => {
      console.error(`[${NAME}] ${e instanceof Error ? e.message : String(e)}`);
      process.exit(1);
    });
}
