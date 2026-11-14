/**
 * [ARC-G] BC4 W1 · ARC-G · guard estático de C-ARC6 «Nada se borra en duro desde la app» (ADR-050, M34 + M35).
 * Molde: `tests/unit/hcr-no-grant-delete.test.ts`. Escanea `lib/`, `app/` y `components/` SIN comentarios (un comentario
 * que explica la regla no es una violación; los strings y templates se respetan, así «image/*» no abre un comentario).
 *   1. Cero `.(delete|deleteMany)(` sobre los modelos archivables de §0.2 A y B. Arranca `it.fails` (lo da vuelta INT-W2);
 *      mientras tanto `[ARC-G1r]` congela los borrados que W2 saca (no crece).
 *   2. Allowlist exacta `(archivo, modelo, motivo, n)` de los demás borrados de Prisma: §0.2 D (internos) + C (Plataforma).
 *      Ratchet: un borrado nuevo, uno de más o una fila que ya no existe rompen el test.
 *   3. `DELETE FROM` crudo solo para "PortalOtpChallenge"; `TRUNCATE` nunca.
 *   4. `storageRemove(` del bucket "patient-files" solo en `lib/files.ts` (`[ARC-G4a]`), y ahí solo en el rollback del
 *      alta y en `discardObject` (`[ARC-G4b]`, `it.fails` hasta que ARC-FILE saque el `storageRemove` de
 *      `deletePatientFile`; lo da vuelta INT-W2).
 *   5. Desde ZF1, ningún export `delete*` de los tipos archivables ni `removeMemberInTx` (`it.fails`; lo da vuelta ZF1).
 *   6. (W1-REV) Cero borrados ANIDADOS de Prisma (`{ rel: { deleteMany: {} } }` dentro de un write), que 1-2 no ven.
 */
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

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
function stripComments(src: string): string {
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

const MODELS: ReadonlySet<string> = new Set(
  [...readFileSync(join(ROOT, "prisma", "schema.prisma"), "utf8").matchAll(/^model\s+(\w+)\s*\{/gm)].map(
    (m) => m[1][0].toLowerCase() + m[1].slice(1),
  ),
);

/** `(modelo)` de cada `.<modelo>.delete(` / `.deleteMany(` de Prisma en un fuente sin comentarios. */
function prismaDeletes(src: string, models: ReadonlySet<string> = MODELS): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/\.\s*([A-Za-z_]\w*)\s*\.\s*(?:delete|deleteMany)\s*\(/g)) {
    if (models.has(m[1])) out.push(m[1]);
  }
  return out;
}

const SOURCES = [...walk(join(ROOT, "lib")), ...walk(join(ROOT, "app")), ...walk(join(ROOT, "components"))].map((f) => ({
  rel: relative(ROOT, f).split("\\").join("/"),
  src: stripComments(readFileSync(f, "utf8")),
}));

/** `archivo|modelo` → cantidad de llamadas. */
function deleteSites(): Map<string, number> {
  const sites = new Map<string, number>();
  for (const f of SOURCES) {
    for (const model of prismaDeletes(f.src)) {
      const k = `${f.rel}|${model}`;
      sites.set(k, (sites.get(k) ?? 0) + 1);
    }
  }
  return sites;
}

const ARCHIVABLE: ReadonlySet<string> = new Set([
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

type Row = { file: string; model: string; n: number; reason: string; pending?: string };

const W2_REMOVES: readonly Row[] = [
  { file: "lib/bookings.ts", model: "booking", n: 1, reason: "deleteBooking → archiveBooking", pending: "ARC-BK" },
  { file: "lib/bookings.ts", model: "payment", n: 1, reason: "deleteBooking borra el Payment huérfano", pending: "ARC-BK" },
  { file: "lib/files.ts", model: "patientFile", n: 1, reason: "deletePatientFile → archivar", pending: "ARC-FILE" },
  { file: "lib/services.ts", model: "service", n: 1, reason: "deleteService → archivar", pending: "ARC-SVC" },
  { file: "lib/insurers.ts", model: "insurer", n: 1, reason: "deleteInsurer → archivar", pending: "ARC-SVC" },
  { file: "lib/conditions.ts", model: "condition", n: 1, reason: "deleteCustomCondition → archivar", pending: "ARC-CAT" },
  { file: "lib/plan-templates.ts", model: "planTemplate", n: 1, reason: "deletePlanTemplate → archivar", pending: "ARC-CAT" },
  { file: "lib/practitioner-schedule.ts", model: "scheduleException", n: 1, reason: "deleteException → archivar", pending: "ARC-AG" },
  { file: "lib/team-internal.ts", model: "membership", n: 1, reason: "removeMemberInTx → archiveMemberInTx", pending: "ARC-TEAM" },
  { file: "lib/exercises-admin.ts", model: "exercise", n: 1, reason: "hardDeleteGlobalExercise se saca (D-ARC-19)", pending: "ARC-SES" },
];

const ALLOWLIST: readonly Row[] = [
  { file: "lib/patients.ts", model: "coverage", n: 2, reason: "reemplazo por edición: cobertura" },
  { file: "lib/patient-portal-requests-internal.ts", model: "coverage", n: 2, reason: "reemplazo por edición: cobertura pedida desde el portal" },
  { file: "lib/patient-portal-requests-internal.ts", model: "emergencyContact", n: 1, reason: "reemplazo por edición: contacto de emergencia" },
  { file: "lib/practitioner-schedule.ts", model: "practitionerSchedule", n: 1, reason: "reemplazo por edición: horario semanal" },
  { file: "lib/directory-settings.ts", model: "practitionerSpecialty", n: 1, reason: "reemplazo por edición: especialidades" },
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
  { file: "lib/patient-account-archive-internal.ts", model: "pushSubscription", n: 1, reason: "dispositivos: baja de la cuenta del paciente (C-ARC8 paso 7)", pending: "ARC-PORT" },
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

function resolveBucket(arg: string, own: string): string | null {
  const lit = /^["'`]([\w-]+)["'`]$/.exec(arg);
  if (lit) return lit[1];
  if (!/^[A-Za-z_]\w*$/.test(arg)) return null;
  const alias = new RegExp(`\\b(\\w+)\\s+as\\s+${arg}\\b`).exec(own);
  if (alias && alias[1] !== arg) return resolveBucket(alias[1], "");
  const re = new RegExp(`\\b(?:const|let|var)\\s+${arg}\\s*(?::[^=]+)?=\\s*["'\`]([\\w-]+)["'\`]`);
  const local = re.exec(own);
  if (local) return local[1];
  const values = new Set(SOURCES.map((f) => re.exec(f.src)?.[1]).filter((v): v is string => !!v));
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

describe("[ARC-G] C-ARC6: nada se borra en duro desde la app", () => {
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

  it.fails("[ARC-G1] cero delete/deleteMany sobre los modelos archivables (§0.2 A y B; lo da vuelta INT-W2)", () => {
    const hits = [...deleteSites().keys()].filter((k) => ARCHIVABLE.has(k.split("|")[1]));
    expect(hits).toEqual([]);
  });

  it("[ARC-G1r] hasta INT-W2 los borrados de archivables son SOLO los que saca W2 (no crecen)", () => {
    const expected = new Map(W2_REMOVES.map((r) => [key(r), r.n]));
    const extra: string[] = [];
    for (const [k, n] of deleteSites()) {
      if (!ARCHIVABLE.has(k.split("|")[1])) continue;
      if ((expected.get(k) ?? 0) < n) extra.push(`${k} ×${n}`);
    }
    expect(extra).toEqual([]);
  });

  it("[ARC-G2] los demás borrados de Prisma son exactamente la allowlist con motivo (ratchet)", () => {
    for (const r of ALLOWLIST) {
      expect(MODELS.has(r.model), `${key(r)}: modelo inexistente`).toBe(true);
      expect(ARCHIVABLE.has(r.model), `${key(r)}: archivable en la allowlist`).toBe(false);
      expect(r.reason.length, `${key(r)}: sin motivo`).toBeGreaterThan(0);
    }
    const allowed = new Map(ALLOWLIST.map((r) => [key(r), r]));
    expect(allowed.size, "filas repetidas en la allowlist").toBe(ALLOWLIST.length);
    const found = new Map([...deleteSites()].filter(([k]) => !ARCHIVABLE.has(k.split("|")[1])));
    const unexpected = [...found].filter(([k, n]) => allowed.get(k)?.n !== n && !(allowed.get(k)?.pending && n <= allowed.get(k)!.n));
    expect(unexpected.map(([k, n]) => `${k} ×${n} (allowlist ×${allowed.get(k)?.n ?? 0})`)).toEqual([]);
    const stale = ALLOWLIST.filter((r) => !r.pending && !found.has(key(r)));
    expect(stale.map(key)).toEqual([]);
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
  // m.delete(…)`) y el acceso dinámico (`tx[model].delete(…)`).
  it("[ARC-G6] sin borrados anidados de Prisma (`delete:` / `deleteMany:` dentro de un write)", () => {
    const nested = SOURCES.flatMap((f) =>
      [...f.src.matchAll(/[{,]\s*(delete|deleteMany)\s*:\s*(?:\{|\[|true\b)/g)].map((m) => `${f.rel}|${m[1]}`),
    );
    expect(nested).toEqual([]);
  });

  it("[ARC-G4a] storageRemove del bucket \"patient-files\" solo en lib/files.ts", () => {
    const bad: string[] = [];
    for (const f of SOURCES) {
      if (f.rel === "lib/files.ts" || f.rel === "lib/storage-internal.ts") continue;
      for (const { arg } of storageRemoveArgs(f.src)) {
        const bucket = resolveBucket(arg, f.src);
        if (bucket === null || bucket.split(",").includes("patient-files")) bad.push(`${f.rel}: storageRemove(${arg}) → ${bucket}`);
      }
    }
    expect(bad).toEqual([]);
    const sweep = SOURCES.find((f) => f.rel === "lib/storage-internal.ts")!;
    expect(storageRemoveArgs(sweep.src).map((c) => enclosingFn(sweep.src, c.index))).toEqual(["storageSweepPending"]);
  });

  it.fails("[ARC-G4b] en lib/files.ts, storageRemove solo en el rollback del alta y en discardObject (lo da vuelta INT-W2)", () => {
    const files = SOURCES.find((f) => f.rel === "lib/files.ts")!;
    const where = storageRemoveArgs(files.src).map((c) => enclosingFn(files.src, c.index));
    expect(where.filter((fn) => fn !== "uploadPatientFile" && fn !== "discardObject")).toEqual([]);
  });

  it.fails("[ARC-G5] ningún export delete* de los tipos archivables ni removeMemberInTx (lo da vuelta ZF1)", () => {
    const names = [
      "deleteBooking",
      "deletePatientFile",
      "deleteService",
      "deleteInsurer",
      "deleteCustomCondition",
      "deletePlanTemplate",
      "deleteException",
      "hardDeleteGlobalExercise",
      "removeMemberInTx",
    ];
    const hits = SOURCES.flatMap((f) => names.filter((n) => fnExported(f.src, n)).map((n) => `${f.rel}|${n}`));
    expect(hits).toEqual([]);
  });
});
