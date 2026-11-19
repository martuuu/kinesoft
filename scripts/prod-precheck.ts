/**
 * INF-S · Prechecks y postchecks de SOLO LECTURA del día del push (plan §26.7, `.docs/historico/PUSH-DIA.md` paso D) —
 * wrapper fino del CLI. La lógica vive en `scripts/lib/prod-precheck-core.ts` (con su test de integración contra el
 * Docker, `tests/integration/inf-prod-precheck.test.ts`).
 *
 * Lo corre Martin, nunca un agente (decisión 1 del 22-oct). Pega la salida en el chat y el agente la verifica antes
 * de cada paso:
 *   1. `--pre`  → backup (`db:prod:backup`) → `db:prod:deploy`. Estado al 22-nov (CF6d W0): prod tiene las 63
 *      migraciones del repo (M12..M24 de antes, y M25 → … → M35 → M33b con el push único del Bloque C del 16-nov, `f843f84`)
 *      y las pendientes son M36 `cf6_guardas` (CF6a W0a), M37 `cf6_ejercicios_autor` (CF6a W0b), M38 `cf6_plan_sena_multa`
 *      (CF6b W0), M39 `cf6_supresion` (CF6c W0) y M40 `cf6d_nota_consultorio` (CF6d W0), en ese orden: el `--pre` exige las
 *      23 aplicadas PRESENTES (`pre.state.*` + `pre.<key>.present`) y corre los `pre.M36.*` … `pre.M40.*`
 *      (`pre.M37.authors`, `pre.M38.planBookingDeposits`, `pre.M39.info` y `pre.M40.info` son informativos, solo conteos,
 *      nunca FAIL; `pre.M38.activity` y `pre.M40.activity` son WARN); con una ya aplicada saltea los suyos («ya aplicada»).
 *      `pre.LEG.portalTerms` corre siempre (no depende de una migración), como `pre.WEB.reservedSlugs` (GA, WEB-0 A: ningún
 *      consultorio ni alias con `funcionalidades`, `precios`, `seguridad`, `ayuda` o `para`; va ANTES del push que lleva
 *      esa reserva, no del de las páginas) y `pre.WEB.dormantRooms` (GA, WEB-0E: informativo, WARN si un consultorio en
 *      plan Consultorio tiene salas que despiertan con el deploy; nunca FAIL). Los gates de aplicación de M25..M33b se podaron
 *      (C-P0-2 de `wip-20/cf6-design-a.md`). Secciones «M36 en prod» … «M40 en prod» del RUNBOOK (M38: deploy FUERA del
 *      horario del turnero; M40: sin importaciones abiertas; con 55P03 / 40P01, `migrate resolve --rolled-back <la que cayó>`
 *      y reintentar sola).
 *   2. `--post` → push. `--booking-relfilenode=<el que imprimió el --pre>` es opcional (ninguna migración aplicada
 *      reescribe "Booking"). Verifica las 23 y M36 … M40 objeto por objeto (con M38, las formas de M28/M33 que cambia van
 *      acumuladas: enmienda P0-3 de CF6b; con M40, las de M30); `post.M32.backfill` y `post.M33.f2Backfill` salen SKIP con
 *      el sello «verificado en el push del 16-nov» (comparaban contra el instante del deploy: con prod viva darían FAIL
 *      falso). El flag `--f2-deferred` se borró con ellos.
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
 *   KINESOFT_CONFIRM_PROD=<ref> npm run db:prod:precheck -- --post [--booking-relfilenode=<n>]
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
