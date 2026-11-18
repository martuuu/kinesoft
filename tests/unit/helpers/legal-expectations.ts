/**
 * CF6c LEG-TXT: expectativas compartidas de los textos legales, para que el v1 (`[LG-2]`/`[LG-3]` de
 * `lg-p-legal-pages`) y el v2 (`[CF6-LEG-TXT*]` de `cf6-leg-next-pages`) se midan contra LA MISMA vara:
 * - los dos textos de la Disp. AAIP 10/2008, LITERALES y copiados acá a mano (no importados del componente: un test
 *   que compara el texto consigo mismo da verde aunque alguien lo edite);
 * - los subencargados del v1 con su región;
 * - el barrido de cookies `kine_*` / `ks_*` del código real (no una lista copiada).
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export const ROOT = process.cwd();

/** Texto plano (sin tags) y con las entidades que React escapa devueltas a su carácter. */
export const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

export const AAIP_ACCESS =
  "El titular de los datos personales tiene la facultad de ejercer el derecho de acceso a los mismos en forma gratuita a intervalos no inferiores a seis meses, salvo que se acredite un interés legítimo al efecto conforme lo establecido en el artículo 14, inciso 3 de la Ley Nº 25.326.";
export const AAIP_AUTHORITY =
  "La AGENCIA DE ACCESO A LA INFORMACIÓN PÚBLICA, en su carácter de Órgano de Control de la Ley N° 25.326, tiene la atribución de atender las denuncias y reclamos que interpongan quienes resulten afectados en sus derechos por incumplimiento de las normas vigentes en materia de protección de datos personales.";

/** Subencargados del v1 (`SUBPROCESSORS` de `privacidad-content.tsx`), nombre y región. El v2 los conserva todos. */
export const SUBPROCESSORS_V1: [string, string][] = [
  ["Supabase", "São Paulo, sa-east-1"],
  ["Vercel", "São Paulo, gru1"],
  ["Upstash", "sa-east-1"],
  ["Resend", "EE. UU."],
  ["Mercado Pago", "Argentina"],
  ["Meta WhatsApp Business", "EE. UU., solo si se conecta"],
  ["Sentry", "EE. UU."],
];

export function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (f === "node_modules" || f === ".next") return [];
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(f) ? [p] : [];
  });
}

/** Nombres de cookie propios: literales de string `"kine_…"` / `"ks_…"` en el código que corre (no en comentarios). */
export function cookieNamesInCode(): string[] {
  const files = [...["lib", "app", "components", "hooks"].flatMap((d) => walk(join(ROOT, d))), join(ROOT, "middleware.ts")];
  const names = new Set<string>();
  for (const f of files) {
    if (!existsSync(f)) continue;
    // Se sacan los comentarios: ahí los nombres van entre backticks y no son cookies que se setean.
    const src = readFileSync(f, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    for (const m of src.matchAll(/["'`]((?:kine|ks)_[a-z0-9_]+)["'`]/g)) names.add(m[1]);
  }
  return [...names].sort();
}
