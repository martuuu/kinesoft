/**
 * [ARC-G] BC4 W1 · ARC-G · guard estático de C-ARC6 «Nada se borra en duro desde la app» (ADR-050, M34 + M35).
 * Molde: `tests/unit/hcr-no-grant-delete.test.ts`. Escanea `lib/`, `app/` y `components/` SIN comentarios (un comentario
 * que explica la regla no es una violación; los strings y templates se respetan, así «image/*» no abre un comentario).
 *   1. Cero `.(delete|deleteMany)(` sobre los modelos archivables de §0.2 A y B. Nació `it.fails` en W1 (con `[ARC-G1r]`
 *      congelando los borrados que sacaba W2); INT-W2 lo dio vuelta y borró `W2_REMOVES` y `[ARC-G1r]` (14-nov).
 *   2. Allowlist exacta `(archivo, modelo, motivo, n)` de los demás borrados de Prisma: §0.2 D (internos) + C (Plataforma).
 *      Ratchet: un borrado nuevo, uno de más o una fila que ya no existe rompen el test.
 *   3. `DELETE FROM` crudo solo para "PortalOtpChallenge"; `TRUNCATE` nunca.
 *   4. `storageRemove(` del bucket "patient-files" solo en `lib/files.ts` (`[ARC-G4a]`), y ahí solo en el rollback del
 *      alta y en `discardObject` (`[ARC-G4b]`; ARC-FILE sacó el `storageRemove` de `deletePatientFile` y INT-W2 lo dio
 *      vuelta a `it`).
 *   5. Desde ZF1, ningún export `delete*` de los tipos archivables ni `removeMemberInTx` (ZF1 sacó los 8 deprecados).
 *   6. (W1-REV) Cero borrados ANIDADOS de Prisma (`{ rel: { deleteMany: {} } }` dentro de un write), que 1-2 no ven.
 *   7. (CF6c SUP-G, C-SUP9, ADR-054) La ÚNICA excepción: la supresión a pedido del titular borra en un solo módulo
 *      (`ERASURE_FILE`), con cantidades exactas por modelo (`[ARC-G7]`), un solo importador (`[ARC-G8]`) y es el único que
 *      reescribe el audit del consultorio (`[ARC-G9]`). `[ARC-G1]` y `[ARC-G2]` no miran ese archivo (P0C-11 a): la
 *      allowlist general no se abre y sigue prohibiendo los archivables en todo el resto. Nacieron `it.fails` en W1 (el
 *      módulo lo escribió SUP-ERASE en W2a y el importador SUP-PLAT en W2b); INT-W2 los dio vuelta a `it` (18-nov).
 *
 * Las mutaciones en memoria (ZA) viven en `tests/unit/cf6-sup-guard.test.ts`, que importa los predicados de este archivo
 * (el símbolo real, no una copia). Para eso este archivo exporta sus tablas y funciones y, cuando lo importan con la marca
 * `__ARC_G_AS_LIBRARY__`, no registra sus tests (si no, correrían dos veces, una en cada archivo).
 */
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const AS_LIBRARY = (globalThis as { __ARC_G_AS_LIBRARY__?: boolean }).__ARC_G_AS_LIBRARY__ === true;

const ROOT = join(__dirname, "..", "..");

function walk(dir: string, acc: string[] = []): string[] {
  if (!existsSync(dir)) return acc;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, acc);
    else if (/\.(ts|tsx|mjs|js)$/.test(name)) acc.push(p);
  }
  return acc;
}

/** Saca comentarios respetando strings ('…', "…" hasta fin de línea) y templates (con `${…}` anidados). */
export function stripComments(src: string): string {
  let out = "";
  let mode: "code" | "sq" | "dq" | "tpl" | "line" | "block" = "code";
  const tplBraces: number[] = [];
  let braces = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const d = src[i + 1];
    if (mode === "line") {
      if (c === "\n") {
        mode = "code";
        out += c;
      }
      continue;
    }
    if (mode === "block") {
      if (c === "*" && d === "/") {
        mode = "code";
        i++;
      } else if (c === "\n") out += c;
      continue;
    }
    if (mode === "sq" || mode === "dq") {
      out += c;
      if (c === "\\") {
        out += d ?? "";
        i++;
      } else if (c === "\n" || (mode === "sq" ? c === "'" : c === '"')) mode = "code";
      continue;
    }
    if (mode === "tpl") {
      out += c;
      if (c === "\\") {
        out += d ?? "";
        i++;
      } else if (c === "`") mode = "code";
      else if (c === "$" && d === "{") {
        out += d;
        i++;
        braces++;
        tplBraces.push(braces);
        mode = "code";
      }
      continue;
    }
    if (c === "/" && d === "/") {
      mode = "line";
      i++;
      continue;
    }
    if (c === "/" && d === "*") {
      mode = "block";
      i++;
      continue;
    }
    out += c;
    if (c === "\\") {
      out += d ?? "";
      i++;
    } else if (c === "'") mode = "sq";
    else if (c === '"') mode = "dq";
    else if (c === "`") mode = "tpl";
    else if (c === "{") braces++;
    else if (c === "}") {
      if (tplBraces.length > 0 && tplBraces[tplBraces.length - 1] === braces) {
        tplBraces.pop();
        mode = "tpl";
      }
      braces--;
    }
  }
  return out;
}

export const MODELS: ReadonlySet<string> = new Set(
  [...readFileSync(join(ROOT, "prisma", "schema.prisma"), "utf8").matchAll(/^model\s+(\w+)\s*\{/gm)].map(
    (m) => m[1][0].toLowerCase() + m[1].slice(1),
  ),
);

/**
 * `(modelo)` de cada `.<modelo>.delete(` / `.deleteMany(` de Prisma en un fuente sin comentarios. CF6c ZF1 (ZA-6): también
 * el acceso por corchetes con el nombre literal (`tx["booking"].deleteMany(`), que antes pasaba de largo.
 */
function prismaDeletes(src: string, models: ReadonlySet<string> = MODELS): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/\.\s*([A-Za-z_]\w*)\s*\.\s*(?:delete|deleteMany)\s*\(|\[\s*["'`]([A-Za-z_]\w*)["'`]\s*\]\s*\.\s*(?:delete|deleteMany)\s*\(/g)) {
    const model = m[1] ?? m[2];
    if (models.has(model)) out.push(model);
  }
  return out;
}

/** Un fuente ya sin comentarios, con su ruta relativa al repo (separador `/`). */
export type Source = { rel: string; src: string };

export const SOURCES: readonly Source[] = [...walk(join(ROOT, "lib")), ...walk(join(ROOT, "app")), ...walk(join(ROOT, "components"))].map((f) => ({
  rel: relative(ROOT, f).split("\\").join("/"),
  src: stripComments(readFileSync(f, "utf8")),
}));

/** `archivo|modelo` → cantidad de llamadas. `sources` existe para las mutaciones de `cf6-sup-guard`; el guard usa SOURCES. */
export function deleteSites(sources: readonly Source[] = SOURCES): Map<string, number> {
  const sites = new Map<string, number>();
  for (const f of sources) {
    for (const model of prismaDeletes(f.src)) {
      const k = `${f.rel}|${model}`;
      sites.set(k, (sites.get(k) ?? 0) + 1);
    }
  }
  return sites;
}

export const ARCHIVABLE: ReadonlySet<string> = new Set([
  "booking",
  "payment",
  "patientFile",
  "service",
  "insurer",
  "condition",
  "planTemplate",
  "membership",
  "scheduleException",
  "timeBlock",
  "exercise",
  "tenantDiagnosis",
  "patient",
  "userProfile",
  "patientUserProfile",
  "patientUserAddress",
  "patientExerciseShare",
]);

export type Row = { file: string; model: string; n: number; reason: string; pending?: string };

export const ALLOWLIST: readonly Row[] = [
  { file: "lib/patients.ts", model: "coverage", n: 2, reason: "reemplazo por edición: cobertura" },
  { file: "lib/patient-portal-requests-internal.ts", model: "coverage", n: 2, reason: "reemplazo por edición: cobertura pedida desde el portal" },
  { file: "lib/patient-portal-requests-internal.ts", model: "emergencyContact", n: 1, reason: "reemplazo por edición: contacto de emergencia" },
  { file: "lib/practitioner-schedule.ts", model: "practitionerSchedule", n: 1, reason: "reemplazo por edición: horario semanal" },
  { file: "lib/directory-settings.ts", model: "practitionerSpecialty", n: 1, reason: "reemplazo por edición: especialidades" },
  { file: "lib/clinic-site-images-internal.ts", model: "tenantSiteImage", n: 1, reason: "reemplazo de asset: foto del sitio (M42 sin archivedAt; GA SIT-IMG)" },
  { file: "lib/exercises.ts", model: "exerciseTag", n: 1, reason: "reemplazo por edición: etiquetas del ejercicio" },
  { file: "lib/catalog-tags.ts", model: "exerciseTag", n: 2, reason: "reemplazo por edición: etiquetas del ejercicio" },
  { file: "lib/diagnosis-internal.ts", model: "sessionExercise", n: 1, reason: "regeneración de la rampa del plan recién creado" },
  { file: "lib/sessions.ts", model: "sessionExercise", n: 2, reason: "quitar o sustituir un ejercicio sin registro clínico (§A-1, D-ARC-3; con registro lo rechaza ARC-SES)" },
  { file: "lib/favourites.ts", model: "favorite", n: 1, reason: "toggle: favorito de ejercicio" },
  { file: "lib/diagnoses.ts", model: "diagnosisFavorite", n: 1, reason: "toggle: favorito de diagnóstico" },
  { file: "lib/notifications.ts", model: "dismissedReminder", n: 1, reason: "toggle: recordatorio descartado" },
  { file: "lib/two-factor-internal.ts", model: "twoFactorRecoveryCode", n: 2, reason: "credenciales: códigos de recuperación 2FA" },
  { file: "lib/whatsapp/account-internal.ts", model: "whatsAppCredential", n: 1, reason: "credenciales: WhatsApp" },
  { file: "lib/whatsapp/webhook-internal.ts", model: "whatsAppCredential", n: 1, reason: "credenciales: WhatsApp" },
  { file: "lib/mp-connect/cron-internal.ts", model: "mpCredential", n: 1, reason: "credenciales: purga de Mercado Pago" },
  { file: "app/api/auth/sign-out/route.ts", model: "pushSubscription", n: 1, reason: "dispositivos: cerrar sesión" },
  { file: "lib/portal-push.ts", model: "pushSubscription", n: 1, reason: "dispositivos: push del portal" },
  { file: "lib/web-push-actions.ts", model: "pushSubscription", n: 2, reason: "dispositivos: quitar un dispositivo" },
  { file: "lib/web-push-internal.ts", model: "pushSubscription", n: 3, reason: "dispositivos: 404/410 y tope por usuario" },
  { file: "lib/patient-account-archive-internal.ts", model: "pushSubscription", n: 1, reason: "dispositivos: baja de la cuenta del paciente (C-ARC8 paso 7)" },
  { file: "lib/exercise-images.ts", model: "exerciseImage", n: 1, reason: "reemplazo de asset: foto de ejercicio propio (§A-3)" },
  { file: "lib/patient-import-stage-internal.ts", model: "patientImportRow", n: 1, reason: "staging del import: re-stage" },
  { file: "lib/exercise-media.ts", model: "exerciseMedia", n: 1, reason: "Plataforma: media del ejercicio (D-ARC-19, §H-8)" },
  { file: "lib/tags-admin.ts", model: "exerciseTag", n: 1, reason: "Plataforma: categoría (§H-8)" },
  { file: "lib/tags-admin.ts", model: "conditionTag", n: 1, reason: "Plataforma: categoría (§H-8)" },
  { file: "lib/tags-admin.ts", model: "tag", n: 1, reason: "Plataforma: categoría (§H-8)" },
  { file: "lib/catalog-admin.ts", model: "payerPlan", n: 1, reason: "Plataforma: fusión de catálogo" },
  { file: "lib/catalog-admin.ts", model: "practiceSpecialty", n: 1, reason: "Plataforma: fusión de catálogo" },
];

const key = (r: Pick<Row, "file" | "model">) => `${r.file}|${r.model}`;

/** CF6 (ADR-054): ÚNICA excepción a «nada se borra en duro». Un módulo, cantidades exactas, un solo importador. */
export const ERASURE_FILE = "lib/patient-erasure-internal.ts";
export const ERASURE_REASON = "supresión a pedido expreso del titular (Ley 25.326 art. 16, ADR-054), solo Plataforma";
export const ERASURE: readonly { model: string; n: number }[] = [
  { model: "userProfile", n: 1 }, { model: "patient", n: 1 }, { model: "booking", n: 1 }, { model: "payment", n: 1 },
  { model: "whatsAppInbound", n: 1 }, { model: "whatsAppMessage", n: 1 }, { model: "notification", n: 2 },
  { model: "emailLog", n: 3 }, { model: "userPreferences", n: 1 }, { model: "favorite", n: 1 },
  { model: "dismissedReminder", n: 1 },
];
export const inErasure = (k: string) => k.startsWith(`${ERASURE_FILE}|`);

/** [ARC-G1]: sitios archivables que NO están en ERASURE_FILE. */
export function archivableHits(sites: Map<string, number> = deleteSites()): string[] {
  return [...sites.keys()].filter((k) => ARCHIVABLE.has(k.split("|")[1]) && !inErasure(k));
}

/** [ARC-G2]: borrados no archivables fuera de ERASURE_FILE (P0C-11 a) que no coinciden con la allowlist, y filas viejas. */
export function allowlistDiff(sites: Map<string, number> = deleteSites()): { unexpected: string[]; stale: string[] } {
  const allowed = new Map(ALLOWLIST.map((r) => [key(r), r]));
  const found = new Map([...sites].filter(([k]) => !ARCHIVABLE.has(k.split("|")[1]) && !inErasure(k)));
  const unexpected = [...found].filter(([k, n]) => allowed.get(k)?.n !== n && !(allowed.get(k)?.pending && n <= allowed.get(k)!.n));
  return {
    unexpected: unexpected.map(([k, n]) => `${k} ×${n} (allowlist ×${allowed.get(k)?.n ?? 0})`),
    stale: ALLOWLIST.filter((r) => !r.pending && !found.has(key(r))).map(key),
  };
}

/** [ARC-G7]: `modelo×n` de los borrados de Prisma dentro de ERASURE_FILE (cualquier modelo, no solo los de ERASURE). */
export function erasureGot(sites: Map<string, number> = deleteSites()): string[] {
  return [...sites].filter(([k]) => inErasure(k)).map(([k, n]) => `${k.split("|")[1]}×${n}`).sort();
}

export const erasureExpected = (): string[] => ERASURE.map((r) => `${r.model}×${r.n}`).sort();

/**
 * [ARC-G8]: archivos que importan el módulo de supresión. C-SUP9 miraba solo `from "@/lib/patient-erasure-internal"`;
 * SUP-G (hallazgo SUP-G-H1) suma la ruta relativa (`./patient-erasure-internal`, `../../lib/…`), el `.ts` explícito, el
 * `import("…")` dinámico, el import de efecto (`import "…"`) y el `export … from`, que antes daban un segundo importador
 * invisible. Corre sobre el fuente sin comentarios: un comentario que nombra el módulo no cuenta.
 */
const ERASURE_IMPORT_RE =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["'`](?:@\/|(?:\.\.?\/)+)(?:[\w.-]+\/)*patient-erasure-internal(?:\.ts)?["'`]/;
export function erasureImporters(sources: readonly Source[] = SOURCES): string[] {
  return sources.filter((f) => ERASURE_IMPORT_RE.test(f.src)).map((f) => f.rel);
}

/**
 * [ARC-G9]: archivos que reescriben el audit del consultorio (`.auditEvent.update(` / `.updateMany(` / `.upsert(`, o un
 * `UPDATE "AuditEvent"` crudo; CF6c ZF1, ZA-6: el upsert y el SQL crudo pasaban de largo).
 */
export function auditRewriters(sources: readonly Source[] = SOURCES): string[] {
  return sources
    .filter((f) => /\.\s*auditEvent\s*\.\s*(?:update|updateMany|upsert)\s*\(|\bUPDATE\s+"?AuditEvent"?\b/i.test(f.src))
    .map((f) => f.rel);
}

/**
 * [ARC-G10] (CF6c ZF1, ZA-6): el cliente de Prisma desestructurado (`const { booking } = tx;` y después
 * `booking.deleteMany(…)`) esconde el borrado de `prismaDeletes`. Hoy hay 0 en el árbol: queda en cero. No cuenta
 * desestructurar un RESULTADO (`const { data } = db.algo(…)`): solo el cliente pelado.
 */
const DESTRUCTURED_CLIENT_RE = /\b(?:const|let|var)\s*\{[^}]*\}\s*=\s*(?:await\s+)?(?:tx|prisma|prismaService|db)\b(?!\s*[.([?!])/g;
export function destructuredClients(sources: readonly Source[] = SOURCES): string[] {
  return sources.flatMap((f) => [...f.src.matchAll(DESTRUCTURED_CLIENT_RE)].map((m) => `${f.rel}|${m[0].replace(/\s+/g, " ")}`));
}

function fnExported(src: string, name: string): boolean {
  return (
    new RegExp(`\\bexport\\s+(?:async\\s+)?function\\s*\\*?\\s*${name}\\b`).test(src) ||
    new RegExp(`\\bexport\\s+(?:const|let|var)\\s+${name}\\b`).test(src) ||
    new RegExp(`\\bexport\\s*\\{[^}]*\\b${name}\\b[^}]*\\}`).test(src)
  );
}

/** Primer argumento de cada `storageRemove(…)`. */
function storageRemoveArgs(src: string): { arg: string; index: number }[] {
  return [...src.matchAll(/(?<!function\s*)\bstorageRemove\s*\(\s*([^,)]+)/g)].map((m) => ({ arg: m[1].trim(), index: m.index! }));
}

function resolveBucket(arg: string, own: string, sources: readonly Source[] = SOURCES): string | null {
  const lit = /^["'`]([\w-]+)["'`]$/.exec(arg);
  if (lit) return lit[1];
  if (!/^[A-Za-z_]\w*$/.test(arg)) return null;
  const alias = new RegExp(`\\b(\\w+)\\s+as\\s+${arg}\\b`).exec(own);
  if (alias && alias[1] !== arg) return resolveBucket(alias[1], "", sources);
  const re = new RegExp(`\\b(?:const|let|var)\\s+${arg}\\s*(?::[^=]+)?=\\s*["'\`]([\\w-]+)["'\`]`);
  const local = re.exec(own);
  if (local) return local[1];
  const values = new Set(sources.map((f) => re.exec(f.src)?.[1]).filter((v): v is string => !!v));
  if (values.size === 1) return [...values][0];
  return values.has("patient-files") || values.size === 0 ? null : [...values].join(",");
}

/** Nombre de la función de nivel superior que contiene `index`. */
function enclosingFn(src: string, index: number): string | null {
  let name: string | null = null;
  for (const m of src.matchAll(/^(?:export\s+)?(?:async\s+)?function\s*\*?\s*(\w+)|^(?:export\s+)?const\s+(\w+)\s*=\s*(?:async\s*)?(?:\(|function)/gm)) {
    if (m.index! > index) break;
    name = m[1] ?? m[2];
  }
  return name;
}

/** [ARC-G4a]: `storageRemove(` fuera de lib/files.ts cuyo bucket no se resuelve o es "patient-files" (P0C-11 b). */
export function storageRemoveViolations(sources: readonly Source[] = SOURCES): string[] {
  const bad: string[] = [];
  for (const f of sources) {
    if (f.rel === "lib/files.ts" || f.rel === "lib/storage-internal.ts") continue;
    for (const { arg } of storageRemoveArgs(f.src)) {
      const bucket = resolveBucket(arg, f.src, sources);
      if (bucket === null || bucket.split(",").includes("patient-files")) bad.push(`${f.rel}: storageRemove(${arg}) → ${bucket}`);
    }
  }
  return bad;
}

/** [ARC-G5]: exports `delete*` prohibidos (CF6c suma los tres nombres que la supresión no puede exportar, C-SUP9). */
export const FORBIDDEN_DELETE_EXPORTS: readonly string[] = [
  "deleteBooking",
  "deletePatientFile",
  "deleteService",
  "deleteInsurer",
  "deleteCustomCondition",
  "deletePlanTemplate",
  "deleteException",
  "hardDeleteGlobalExercise",
  "removeMemberInTx",
  "deletePatient",
  "deleteAccount",
  "deleteUserProfile",
];
export function forbiddenDeleteExports(sources: readonly Source[] = SOURCES): string[] {
  return sources.flatMap((f) => FORBIDDEN_DELETE_EXPORTS.filter((n) => fnExported(f.src, n)).map((n) => `${f.rel}|${n}`));
}

if (!AS_LIBRARY) describe("[ARC-G] C-ARC6: nada se borra en duro desde la app", () => {
  it("[ARC-G0] el escáner ve los borrados de Prisma y salta comentarios, strings y Map/Set", () => {
    const src = stripComments(
      [
        "const a = 'image/*'; await tx.booking",
        "  .delete({ where: { id } });",
        "// await tx.patient.delete({})",
        "/* tx.service.deleteMany({}) */",
        "const u = `x ${tx.insurer.deleteMany({ where: { id: `${b}` } })} y`;",
        "seen.delete(obj); url.searchParams.delete('tab'); cookies().delete(k);",
        "const r = /\\/\\//; await prisma.membership.deleteMany({});",
      ].join("\n"),
    );
    expect(prismaDeletes(src)).toEqual(["booking", "insurer", "membership"]);
  });

  it("[ARC-G1] cero delete/deleteMany sobre los modelos archivables fuera de la supresión (§0.2 A y B; dado vuelta por INT-W2)", () => {
    expect(archivableHits()).toEqual([]);
  });

  it("[ARC-G2] los demás borrados de Prisma son exactamente la allowlist con motivo (ratchet; la supresión va aparte)", () => {
    for (const r of ALLOWLIST) {
      expect(MODELS.has(r.model), `${key(r)}: modelo inexistente`).toBe(true);
      expect(ARCHIVABLE.has(r.model), `${key(r)}: archivable en la allowlist`).toBe(false);
      expect(r.reason.length, `${key(r)}: sin motivo`).toBeGreaterThan(0);
    }
    const allowed = new Map(ALLOWLIST.map((r) => [key(r), r]));
    expect(allowed.size, "filas repetidas en la allowlist").toBe(ALLOWLIST.length);
    // P0C-11: la supresión tiene su bloque ERASURE, no filas acá (una fila de ERASURE_FILE quedaría «stale»: `found` lo excluye).
    expect(ALLOWLIST.filter((r) => r.file === ERASURE_FILE).map(key), "la allowlist general no se abre para la supresión").toEqual([]);
    const { unexpected, stale } = allowlistDiff();
    expect(unexpected).toEqual([]);
    expect(stale).toEqual([]);
  });

  // [ARC-G7..G9] nacieron `it.fails` en CF6c W1 (el módulo no existía: G7, G8 y G9 veían `[]`); INT-W2 los dio vuelta a
  // `it` (18-nov), con `lib/patient-erasure-internal.ts` (SUP-ERASE, W2a) y su único importador `lib/platform-privacy.ts`
  // (SUP-PLAT, W2b). Las mutaciones de `cf6-sup-guard` prueban que siguen cayendo por la razón correcta.
  it("[ARC-G7] la supresión borra exactamente esto, en un solo archivo (ratchet en los dos sentidos)", () => {
    expect(ERASURE_REASON.length).toBeGreaterThan(0);
    expect(erasureGot()).toEqual(erasureExpected());
  });

  it("[ARC-G8] solo lib/platform-privacy.ts importa el módulo de supresión", () => {
    expect(erasureImporters()).toEqual(["lib/platform-privacy.ts"]);
  });

  it("[ARC-G9] el audit del consultorio se reescribe solo en la supresión", () => {
    expect(auditRewriters()).toEqual([ERASURE_FILE]);
  });

  it("[ARC-G10] sin clientes de Prisma desestructurados (esconden el borrado de los puntos 1-2; CF6c ZF1, ZA-6)", () => {
    expect(destructuredClients()).toEqual([]);
  });

  it("[ARC-G3] DELETE FROM crudo solo para \"PortalOtpChallenge\"; TRUNCATE nunca", () => {
    const raw = SOURCES.flatMap((f) =>
      // W1-REV: también la tabla interpolada (`DELETE FROM ${…}`), que antes no matcheaba y pasaba de largo.
      [...f.src.matchAll(/\bDELETE\s+FROM\s+(\$\{[^}]*\}|"?[\w.]+"?)/gi)].map((m) => `${f.rel}|${m[1].replace(/"/g, "")}`),
    );
    expect(raw).toEqual(["lib/portal-auth-internal.ts|PortalOtpChallenge"]);
    expect(SOURCES.filter((f) => /\bTRUNCATE\s+(?:TABLE\s+)?(?:"\w+"|\$\{|\w+)/i.test(f.src)).map((f) => f.rel)).toEqual([]);
  });

  // W1-REV (mutación del 14-nov): `tx.patient.update({ data: { coverages: { deleteMany: {} } } })` borra en duro por la
  // escritura ANIDADA de Prisma y los puntos 1-2 no la veían (solo miran `.<modelo>.delete(`). Hoy hay 0 en el árbol:
  // queda en cero (el valor de una escritura anidada es `{`, `[` o `true`; un rótulo `delete: "Borrar"` no
  // cuenta). Residual sin cubrir (lo mira ZA con grep): el delegado en una variable (`const m = tx.booking;
  // m.delete(…)`) y el acceso dinámico con una variable (`tx[model].delete(…)`). CF6c ZF1 (ZA-6) cubre el acceso por
  // corchetes con el nombre literal (`prismaDeletes`) y el cliente desestructurado (`[ARC-G10]`).
  it("[ARC-G6] sin borrados anidados de Prisma (`delete:` / `deleteMany:` dentro de un write)", () => {
    const nested = SOURCES.flatMap((f) =>
      [...f.src.matchAll(/[{,]\s*(delete|deleteMany)\s*:\s*(?:\{|\[|true\b)/g)].map((m) => `${f.rel}|${m[1]}`),
    );
    expect(nested).toEqual([]);
  });

  it("[ARC-G4a] storageRemove del bucket \"patient-files\" solo en lib/files.ts", () => {
    expect(storageRemoveViolations()).toEqual([]);
    const sweep = SOURCES.find((f) => f.rel === "lib/storage-internal.ts")!;
    expect(storageRemoveArgs(sweep.src).map((c) => enclosingFn(sweep.src, c.index))).toEqual(["storageSweepPending"]);
  });

  it("[ARC-G4b] en lib/files.ts, storageRemove solo en el rollback del alta y en discardObject (dado vuelta por INT-W2)", () => {
    const files = SOURCES.find((f) => f.rel === "lib/files.ts")!;
    const where = storageRemoveArgs(files.src).map((c) => enclosingFn(files.src, c.index));
    expect(where.filter((fn) => fn !== "uploadPatientFile" && fn !== "discardObject")).toEqual([]);
  });

  it("[ARC-G5] ningún export delete* de los tipos archivables ni removeMemberInTx (ZF1 lo dio vuelta; CF6c suma deletePatient, deleteAccount y deleteUserProfile)", () => {
    expect(forbiddenDeleteExports()).toEqual([]);
  });
});
