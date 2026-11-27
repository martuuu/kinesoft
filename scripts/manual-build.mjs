#!/usr/bin/env node
/**
 * Arma el manual completo: concatena `.docs/manual/` en un solo Markdown con índice al principio
 * (`.docs/manual/out/manual-completo.md`, ignorado por git).
 *
 *   npm run manual:build            genera el completo
 *   node scripts/manual-build.mjs --estado   imprime el estado de cada área y no genera nada
 *
 * Orden: README, `_por-rol`, las 8 áreas del diseño de AYU, `_faq` y `_requiere`. Si falta un archivo lo dice, no genera
 * nada y sale con código 1: un manual con un hueco no se reparte (el hueco se nota en el índice, no al leerlo).
 *
 * Qué le hace al texto (solo fuera de los bloques de código):
 *   - quita los comentarios ocultos `<!-- verif -->`, `<!-- meta -->`, `<!-- requiere -->` y `<!-- extra -->`;
 *   - `[[ui:x]]` → **x**; `[[lugar:clave]]` → **Rótulo**, en Configuración; `[[art:área/slug]]` → link al artículo con su título;
 *   - `captura: clave — alt` → una línea en cursiva con el texto alternativo (las imágenes no viajan en el Markdown).
 *
 * Los rótulos de los lugares salen de `lib/path-hints.ts` (la fuente: pestañas y secciones de Configuración). Los lugares
 * de fuera de Configuración (`app:`, `paciente:`, `portal:`, `publico:`) no están ahí: se resuelven con la tabla de abajo,
 * que es solo para que el Markdown se lea bien. La fuente de verdad de AYU es `lib/ayuda/lugares.ts`, no este script.
 *
 * Node puro, sin dependencias.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MANUAL = join(ROOT, ".docs", "manual");
const OUT_DIR = join(MANUAL, "out");
const OUT_FILE = join(OUT_DIR, "manual-completo.md");

/** El orden del diseño (`wip-20/ga-ayu-design.md` §2). */
const AREAS = [
  "primeros-pasos",
  "agenda",
  "pacientes",
  "planes-y-ejercicios",
  "cobros",
  "turnero-y-sitio",
  "portal",
  "cuenta",
];
const FILES = [
  { file: "README.md", kind: "doc" },
  { file: "_por-rol.md", kind: "doc" },
  ...AREAS.map((a) => ({ file: `${a}.md`, kind: "area", area: a })),
  { file: "_faq.md", kind: "doc" },
  { file: "_requiere.md", kind: "doc" },
];

const warnings = [];
const warn = (msg) => warnings.push(msg);

// ─── Lectura y front-matter ──────────────────────────────────────────────────

function splitFrontMatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([a-z]+):\s*(.*)$/.exec(line.trim());
    if (kv) meta[kv[1]] = kv[2];
  }
  return { meta, body: text.slice(m[0].length) };
}

/** Los `##` de un área: `## slug · Título`. */
function articlesOf(body) {
  const out = [];
  let fenced = false;
  for (const line of body.split(/\r?\n/)) {
    if (/^```/.test(line)) fenced = !fenced;
    if (fenced) continue;
    const m = /^## ([a-z0-9-]+) · (.+?)\s*$/.exec(line);
    if (m) out.push({ slug: m[1], title: m[2] });
  }
  return out;
}

const missing = FILES.filter((f) => !existsSync(join(MANUAL, f.file)));

// ─── --estado ────────────────────────────────────────────────────────────────

if (process.argv.includes("--estado")) {
  const rows = [];
  for (const f of FILES.filter((x) => x.kind === "area")) {
    const p = join(MANUAL, f.file);
    if (!existsSync(p)) {
      rows.push([f.area, "FALTA EL ARCHIVO", "-", "-"]);
      continue;
    }
    const { meta, body } = splitFrontMatter(readFileSync(p, "utf8"));
    const arts = articlesOf(body);
    const todos = body.split(/\r?\n/).filter((l) => l.includes("TODO(manual)")).length;
    rows.push([f.area, meta.estado ?? "(sin estado)", String(arts.length), String(todos)]);
  }
  const head = ["área", "estado", "artículos", "TODO(manual)"];
  const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const fmt = (r) => r.map((c, i) => c.padEnd(w[i])).join("  ");
  console.log(fmt(head));
  for (const r of rows) console.log(fmt(r));
  for (const f of FILES.filter((x) => x.kind === "doc")) {
    if (!existsSync(join(MANUAL, f.file))) console.log(`falta ${f.file}`);
  }
  process.exit(0);
}

if (missing.length > 0) {
  console.error("manual:build · faltan archivos en .docs/manual/, no se genera nada:");
  for (const f of missing) console.error(`  - ${f.file}`);
  process.exit(1);
}

// ─── Rótulos de los lugares ──────────────────────────────────────────────────

function pathHintLabels() {
  const src = readFileSync(join(ROOT, "lib", "path-hints.ts"), "utf8");
  const labels = new Map(); // clave → { label, within }
  const tabs = /export const CONFIG_TAB_LABEL[^=]*=\s*\{([\s\S]*?)\n\};/.exec(src);
  if (tabs) {
    for (const m of tabs[1].matchAll(/^\s*"?([a-z-]+)"?:\s*"([^"]+)",?\s*$/gm)) {
      labels.set(m[1], { label: m[2], within: "Configuración" });
    }
  }
  for (const m of src.matchAll(/"([a-z-]+#[a-z-]+)":\s*\{\s*label:\s*"([^"]+)"/g)) {
    labels.set(m[1], { label: m[2], within: "Configuración" });
  }
  for (const m of src.matchAll(/"([a-z]+\/[a-z-]+)":\s*\{\s*label:\s*"([^"]+)",\s*within:\s*"([^"]+)"/g)) {
    labels.set(m[1], { label: m[2], within: m[3] });
  }
  return labels;
}

/** Solo presentación (ver la cabecera). Sin `within`: el rótulo se lee solo. */
const LUGARES_FUERA_DE_CONFIG = {
  "app:inicio": { label: "Inicio" },
  "app:agenda": { label: "Agenda" },
  "app:sala": { label: "Sala de espera" },
  "app:pacientes": { label: "Pacientes" },
  "app:planes": { label: "Planes" },
  "app:seguimiento": { label: "Seguimiento" },
  "app:ejercicios": { label: "Ejercicios" },
  "app:terapia-manual": { label: "Terapia Manual" },
  "app:caja": { label: "Caja" },
  "app:cobros": { label: "Cobros" },
  "app:reportes": { label: "Reportes" },
  "app:configuracion": { label: "Configuración" },
  "app:importar": { label: "Importar pacientes", within: "Pacientes" },
  "app:apariencia": { label: "Apariencia" },
  "app:onboarding": { label: "Pasos del alta" },
  "app:perfil-publico": { label: "Mi perfil público" },
  "paciente:historia": { label: "Historia clínica", within: "el perfil del paciente" },
  "paciente:resumen": { label: "Resumen", within: "el perfil del paciente" },
  "paciente:turnos": { label: "Turnos", within: "el perfil del paciente" },
  "paciente:planes": { label: "Planes", within: "el perfil del paciente" },
  "paciente:archivos": { label: "Archivos", within: "el perfil del paciente" },
  "paciente:facturacion": { label: "Facturación", within: "el perfil del paciente" },
  "portal:inicio": { label: "Inicio", within: "el portal del paciente" },
  "portal:turnos": { label: "Turnos", within: "el portal del paciente" },
  "portal:tratamiento": { label: "Tratamiento", within: "el portal del paciente" },
  "portal:pagos": { label: "Pagos", within: "el portal del paciente" },
  "portal:mis-datos": { label: "Mis datos", within: "el portal del paciente" },
  "portal:consultorios": { label: "Consultorios", within: "el portal del paciente" },
  "portal:mi-cuenta": { label: "Mi cuenta", within: "el portal del paciente" },
  "publico:turnero": { label: "turnero online" },
  "publico:sitio": { label: "sitio web del consultorio" },
  "publico:ingreso": { label: "Ingresá a tu consultorio" },
  "publico:alta": { label: "Creá tu consultorio" },
};

const HINTS = pathHintLabels();
const lugarInfo = (key) => HINTS.get(key) ?? LUGARES_FUERA_DE_CONFIG[key] ?? null;

// ─── Transformación del texto ────────────────────────────────────────────────

const NOTE_LABEL = { ojo: "Ojo", info: "Info", plan: "Plan", pedir: "Pedir" };

/** Aplica `fn` a cada línea que no está dentro de un bloque de código; las de dentro pasan tal cual. */
function outsideFences(text, fn) {
  let fenced = false;
  return text
    .split(/\r?\n/)
    .map((line) => {
      if (/^```/.test(line)) {
        fenced = !fenced;
        return line;
      }
      return fenced ? line : fn(line);
    })
    .filter((line) => line !== null)
    .join("\n");
}

const HIDDEN_COMMENT = /<!--\s*(?:verif|meta|extra|requiere)\b[\s\S]*?-->/g;

/** Aplica `fn` solo al texto que no está entre comillas invertidas (`código`), que se muestra tal cual. */
function outsideCodeSpans(line, fn) {
  return line
    .split(/(`[^`]*`)/)
    .map((piece, i) => (i % 2 === 1 ? piece : fn(piece)))
    .join("");
}

function stripHidden(line) {
  const cleaned = outsideCodeSpans(line, (t) => t.replace(HIDDEN_COMMENT, "")).replace(/[ \t]+$/g, "");
  if (cleaned === line.replace(/[ \t]+$/g, "")) return line;
  // Si la línea era solo el comentario, desaparece entera (no deja un hueco).
  return cleaned.trim() === "" ? null : cleaned;
}

function renderTokens(line, titles, where) {
  return outsideCodeSpans(line, (t) => renderTokensIn(t, titles, where));
}

function renderTokensIn(line, titles, where) {
  return line
    .replace(/\[\[ui:([^\]]+)\]\]/g, (_m, x) => `**${x}**`)
    .replace(/\[\[lugar:([^\]|]+)(?:\|(corto))?\]\]/g, (_m, key, corto) => {
      const info = lugarInfo(key);
      if (!info) {
        warn(`${where}: lugar desconocido «${key}»`);
        return `**${key}**`;
      }
      return !corto && info.within ? `**${info.label}**, en ${info.within}` : `**${info.label}**`;
    })
    .replace(/\[\[art:([^\]]+)\]\]/g, (_m, id) => {
      const t = titles.get(id);
      if (!t) {
        warn(`${where}: artículo desconocido «${id}»`);
        return `«${id}»`;
      }
      return `[${t}](#${id.replace("/", "--")})`;
    });
}

function renderLine(line, titles, where, area) {
  const stripped = stripHidden(line);
  if (stripped === null) return null;
  let l = stripped;
  const art = /^## ([a-z0-9-]+) · (.+?)\s*$/.exec(l);
  if (art && area) return `<a id="${area}--${art[1]}"></a>\n\n## ${renderTokens(art[2], titles, where)}`;
  const cap = /^captura:\s*[^\s—]+\s*—\s*(.+)$/.exec(l);
  if (cap) return `*Captura: ${cap[1]}*`;
  const note = /^> (ojo|info|plan|pedir):\s*(.*)$/.exec(l);
  if (note) l = `> **${NOTE_LABEL[note[1]]}.** ${note[2]}`;
  return renderTokens(l, titles, where);
}

// ─── Armado ──────────────────────────────────────────────────────────────────

const loaded = FILES.map((f) => {
  const raw = readFileSync(join(MANUAL, f.file), "utf8");
  if (f.kind === "area") {
    const { meta, body } = splitFrontMatter(raw);
    return { ...f, meta, body, articles: articlesOf(body) };
  }
  return { ...f, meta: {}, body: raw, articles: [] };
});

const titles = new Map();
for (const f of loaded) for (const a of f.articles) titles.set(`${f.area}/${a.slug}`, a.title);

const toc = ["# Índice del manual completo", ""];
const docTitle = (f) => (/^# (.+)$/m.exec(f.body)?.[1] ?? f.file).trim();
for (const f of loaded.filter((x) => x.kind === "doc" && x.file === "README.md")) toc.push(`- ${docTitle(f)}`);
for (const f of loaded.filter((x) => x.file === "_por-rol.md")) toc.push(`- ${docTitle(f)}`);
toc.push("");
for (const f of loaded.filter((x) => x.kind === "area")) {
  const estado = f.meta.estado ? ` (${f.meta.estado})` : "";
  toc.push(`**${f.meta.titulo ?? f.area}**${estado}`, "");
  for (const a of f.articles) toc.push(`- [${a.title}](#${f.area}--${a.slug})`);
  toc.push("");
}
for (const f of loaded.filter((x) => x.kind === "doc" && x.file.startsWith("_") && x.file !== "_por-rol.md")) {
  toc.push(`- ${docTitle(f)}`);
}
toc.push("");

const parts = [toc.join("\n")];
for (const f of loaded) {
  const body = outsideFences(f.body, (line) => renderLine(line, titles, f.file, f.kind === "area" ? f.area : null));
  parts.push(`---\n\n${body.trim()}\n`);
}

mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(OUT_FILE, `${parts.join("\n")}`.replace(/\n{3,}/g, "\n\n"), "utf8");

for (const w of warnings) console.warn(`aviso: ${w}`);
const arts = [...titles.keys()].length;
console.log(`manual:build · ${loaded.length} archivos, ${arts} artículos → ${OUT_FILE.replace(`${ROOT}/`, "")}`);
