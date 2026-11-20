/**
 * [GA-WEB1-ESC1..11] Contrato de las escenas de producto de «Escenas III» (plan «GA» §5.2, sesión WEB-1c ESC de la
 * corrida 5): plan de tratamiento, ejercicio compartido, sesión del plan, agenda de la semana, «Mi agenda», tira del
 * día y sitio del consultorio en el nivel Base. Y la decisión de Martin del 21-nov sobre el elenco: sin obras sociales
 * reales ni DNI verosímiles.
 *
 * Es el mismo contrato de `ga-web1-scenes-b.test.ts` (Escenas II) extendido a las siete nuevas: una escena es un
 * DIBUJO de servidor de una pantalla del producto, y lo que la ata a la app (para que no se desincronice como el mock
 * viejo, que decía «Atendido» donde la app dice «Hecho») es que los rótulos salgan de las constantes reales o, si
 * viven en un archivo cliente, que este test los compare contra ese archivo.
 *
 * Los imports prohibidos por C-F7 los cubre `public-surface-imports.test.ts`, que ya toma `components/scenes` como
 * entrada. Las escenas nuevas todavía no las monta nadie (las suma WEB-2): quedan en el allowlist de huérfanos de
 * `cf6d-orphans.test.ts`, que es del integrador.
 */
import { describe, expect, it } from "vitest";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BOOKING_STATUS_LABEL } from "@/components/ui/status-tag";
import { DAYS } from "@/components/agenda/agenda-utils";
import { MI_AGENDA_COPY } from "@/components/configuracion/panels/mi-agenda-logic";
import { EXERCISE_LINK_COPY } from "@/components/exercise-link/view-logic";
import { nextSessionLabel, progressLabel } from "@/components/planes/planes-model";
import { TREATMENT_COPY } from "@/components/portal/treatment/treatment-copy";
import { sessionHeading } from "@/components/seguimiento/seguimiento-model";
import { SEDE_COPY } from "@/components/sede/sede-copy";
import { minutesOfDayAR } from "@/lib/availability/day";
import {
  DEMO_BOOKINGS,
  DEMO_CLINIC,
  DEMO_DAY,
  DEMO_EXERCISES,
  DEMO_EXERCISE_CODE,
  DEMO_JULIA_HOURS,
  DEMO_PATIENTS,
  DEMO_PLAN,
  DEMO_PRACTITIONERS,
  DEMO_SERVICES,
  demoBookingsOn,
} from "@/lib/demo-data";
import { isExerciseImageAspectOk } from "@/lib/exercise-images-types";
import { isValidExerciseCode } from "@/lib/exercise-link-logic";
import { formatARS } from "@/lib/format";
import { marketingRoute } from "@/lib/marketing/routes";
import { NAV_ITEMS } from "@/lib/nav";
import { CONFIG_TAB_LABEL } from "@/lib/path-hints";
import { normalizeImportDni } from "@/lib/patient-import/normalize";
import { planChip } from "@/lib/plan-display";
import { PLAN_DEPOSIT_CHARGE_CONCEPT } from "@/lib/plan-deposit-types";
import { PLAN_DEPOSIT_PANEL_COPY, PLAN_PAYMENTS_PANEL_COPY } from "@/lib/plan-payments-staff-types";
import { EjerciciosScene } from "@/components/scenes/ejercicios";
import { ejerciciosSceneView } from "@/components/scenes/ejercicios.data";
import { MiAgendaScene } from "@/components/scenes/mi-agenda";
import { miAgendaSceneView } from "@/components/scenes/mi-agenda.data";
import { PlanScene } from "@/components/scenes/plan";
import { planSceneView } from "@/components/scenes/plan.data";
import { SemanaScene } from "@/components/scenes/semana";
import { SEMANA_FROM_MIN, SEMANA_SPAN_MIN, SEMANA_VIEW_TABS, semanaSceneView } from "@/components/scenes/semana.data";
import { SesionScene } from "@/components/scenes/sesion";
import { SESION_COPIED, sesionSceneView } from "@/components/scenes/sesion.data";
import { SiteScene } from "@/components/scenes/site";
import { siteSceneView } from "@/components/scenes/site.data";
import { StripAgendaScene } from "@/components/scenes/strip-agenda";
import { stripAgendaSceneView } from "@/components/scenes/strip-agenda.data";
import { findClaims, publicCopyFiles } from "./public-claims.test";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
/** Código sin comentarios: un comentario que explica por qué NO hay un `href` puede nombrarlo. */
const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
const HEX = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/g;

const DIR = "components/scenes";
const NAMES = ["plan", "ejercicios", "sesion", "semana", "mi-agenda", "strip-agenda", "site"] as const;
const TSX = NAMES.map((n) => `${DIR}/${n}.tsx`);
const DATA = NAMES.map((n) => `${DIR}/${n}.data.ts`);
const CSS = NAMES.map((n) => `${DIR}/${n}.module.css`);
const CODE = [...TSX, ...DATA];

type AnyScene = ComponentType<Record<string, unknown>>;
const SCENES: { name: (typeof NAMES)[number]; C: AnyScene }[] = [
  { name: "plan", C: PlanScene as AnyScene },
  { name: "ejercicios", C: EjerciciosScene as AnyScene },
  { name: "sesion", C: SesionScene as AnyScene },
  { name: "semana", C: SemanaScene as AnyScene },
  { name: "mi-agenda", C: MiAgendaScene as AnyScene },
  { name: "strip-agenda", C: StripAgendaScene as AnyScene },
  { name: "site", C: SiteScene as AnyScene },
];
const html = (C: AnyScene, props: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(C, props));
const byName = (n: (typeof NAMES)[number]) => html(SCENES.find((s) => s.name === n)!.C);
const all = () => SCENES.map((s) => html(s.C));
/** El texto visible, sin etiquetas. */
const text = (markup: string) => markup.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, "\n").replace(/&#x27;/g, "'").replace(/&amp;/g, "&");
const lines = (markup: string) => text(markup).split("\n").map((l) => l.trim()).filter(Boolean);

/** Todo `components/scenes/**` (las escenas de antes también) más el elenco. */
const SCENE_TREE = () => readdirSync(join(ROOT, DIR)).map((f) => `${DIR}/${f}`);

// ─── Elenco ficticio (decisión de Martin, 21-nov) ───────────────────────────────────────────────────────────────────

/**
 * Prepagas y obras sociales reales de Argentina que una captura de la landing NO puede mostrar. No es exhaustiva: es la
 * lista de las conocidas, para que no vuelvan por un copy-paste del prototipo (que las tenía) o de un dato real.
 */
const REAL_COVERAGES = [
  /\bOSDE\b/i,
  /swiss\s*medical/i,
  /\bPAMI\b/i,
  /\bgaleno\b/i,
  /\bIOMA\b/i,
  /\bmedif[eé]\b/i,
  /\bomint\b/i,
  /sancor\s*salud/i,
  /\bOSECAC\b/i,
  /accord\s*salud/i,
  /prevenci[oó]n\s*salud/i,
  /\bmedicus\b/i,
  /hospital\s*(italiano|alem[aá]n|brit[aá]nico)/i,
  /federada\s*salud/i,
  /\bAPROSS\b/i,
  /\bOSPE\b/i,
  /\bavalian\b/i,
  /\bjer[aá]rquicos\b/i,
  /\bOSPRERA\b/i,
  /\bIOSFA\b/i,
  /uni[oó]n\s*personal/i,
  /\bIOSPER\b/i,
  /\bIAPOS\b/i,
  /\bOSEP\b/i,
  /\bDOSEP\b/i,
  /luis\s*pasteur/i,
  /\bOSPACA\b/i,
  /\bOSDEPYM\b/i,
];

describe("[GA-WEB1-ESC] elenco ficticio sin coberturas reales ni DNI verosímiles", () => {
  it("[GA-WEB1-ESC1] ni `lib/demo-data.ts` ni `components/scenes/**` nombran prepagas reales; los DNI son de ejemplo", () => {
    const files = ["lib/demo-data.ts", ...SCENE_TREE()];
    expect(files.length).toBeGreaterThan(40);
    for (const f of files) {
      // El código, sin comentarios: el comentario de `demo-data.ts` cuenta qué se sacó y por qué.
      const code = stripComments(read(f));
      for (const re of REAL_COVERAGES) expect(code.match(re)?.[0] ?? null, `${f}: ${re}`).toBeNull();
      // Ningún número de 7-8 cifras con forma de DNI (con o sin puntos) que no empiece con ceros de ejemplo.
      expect(code.match(/(?<![\d_.])[1-9]\d{0,1}\.?\d{3}\.?\d{3}(?![\d_])/g) ?? [], `${f}: DNI verosímil`).toEqual([]);
    }
    // Lo que sale renderizado tampoco (una cobertura llega por un dato del elenco).
    for (const m of all()) for (const re of REAL_COVERAGES) expect(text(m).match(re)?.[0] ?? null, String(re)).toBeNull();

    // Los DNI del elenco son `00000xxx`: 8 dígitos que el importador acepta sin aviso y que nadie lee como de una persona.
    const dnis: string[] = DEMO_PATIENTS.flatMap((p) => (p.documentId === null ? [] : [p.documentId as string]));
    expect(dnis.length).toBe(4);
    for (const d of dnis) {
      expect(d, d).toMatch(/^00000\d{3}$/);
      expect(normalizeImportDni(d), d).toEqual({ value: d, warning: null });
    }
    // Las coberturas: «Particular» o un nombre inventado; ninguna repetida.
    const coverages = DEMO_PATIENTS.map((p) => p.obraSocial).filter((c) => c !== "Particular");
    expect(coverages).toEqual(["Cobertura Río", "Prestar Salud", "Mutual Arrayán", "Salud Ceibo"]);
  });
});

// ─── Contrato de escena ─────────────────────────────────────────────────────────────────────────────────────────────

describe("[GA-WEB1-ESC] escenas III: plan, ejercicios, sesión, semana, Mi agenda, tira del día y sitio", () => {
  it("[GA-WEB1-ESC2] dibujo de servidor: `server-only`, sin cliente, sin links ni nada enfocable, raíz `aria-hidden` e `inert`, `run`", () => {
    for (const f of TSX) expect(read(f).startsWith('import "server-only";'), f).toBe(true);
    for (const f of CODE) {
      const code = stripComments(read(f));
      expect(code, f).not.toMatch(/^\s*["']use client["']/m);
      expect(code, `${f}: hook`).not.toMatch(/\buse[A-Z]\w*\(/);
      expect(code, `${f}: navegador`).not.toMatch(/\b(window|document|localStorage|navigator)\./);
      // `href` como atributo; `i.href === "/agenda"` (buscar el rótulo del nav) es lectura de una constante.
      expect(code, f).not.toMatch(/\bhref\s*=(?!=)|<a[\s>]|<button|<input|<select|<textarea|<img|tabIndex|from\s+["']next\/(link|image)["']/);
      expect(code, `${f}: handler`).not.toMatch(/\bon[A-Z]\w+=\{/);
      // Render estable: nada del reloj ni del azar.
      expect(code, f).not.toMatch(/Date\.now\(|new Date\(\s*\)|Math\.random\(/);
    }
    for (const s of SCENES) {
      const m = html(s.C);
      expect(m, s.name).not.toMatch(/<a[\s>]|href=|<button|<input|<select|<img|tabindex|contenteditable/i);
      const root = /^<div ([^>]*)>/.exec(m)?.[1] ?? "";
      expect(root, s.name).toContain('aria-hidden="true"');
      expect(root, s.name).toContain('inert=""');
      expect(root, s.name).toContain(`data-scene="${s.name}"`);
      expect((m.match(/data-scene=/g) ?? []).length, s.name).toBe(1);
      expect((m.match(/aria-hidden=/g) ?? []).length, s.name).toBe(1);
      // Todas tienen piezas atadas a `--p`: por defecto esperan a entrar en pantalla; `load` corre sola; `off` hereda.
      expect(root, s.name).toContain('data-play=""');
      expect(root, s.name).toContain('data-run="view"');
      const load = /^<div ([^>]*)>/.exec(html(s.C, { run: "load" }))?.[1] ?? "";
      expect(load, s.name).toContain('data-run="load"');
      const off = /^<div ([^>]*)>/.exec(html(s.C, { run: "off" }))?.[1] ?? "";
      expect(off, s.name).not.toContain("data-play");
      expect(off, s.name).toContain('data-run="off"');
    }
  });

  it("[GA-WEB1-ESC3] sin hex ni colores literales; los estilos en línea son tokens o posiciones en %", () => {
    for (const f of [...CODE, ...CSS]) {
      const code = stripComments(read(f));
      expect(code.match(HEX) ?? [], f).toEqual([]);
      expect(code, `${f}: color literal`).not.toMatch(/\b(rgba?|hsla?)\(/);
    }
    const inline = all().flatMap((m) => Array.from(m.matchAll(/style="([^"]*)"/g), (x) => x[1]));
    expect(inline.length).toBeGreaterThan(40);
    const token = /^background:var\(--(sky|lime)-\d+\)$/;
    const place = /^(?:(top|height|left|width):[\d.]+%;?)+$/;
    for (const s of inline) expect(token.test(s) || place.test(s), s).toBe(true);
  });

  it("[GA-WEB1-ESC4] movimiento con `--p` y su respaldo, medidas en `--sc-u`, nada oculto sin el reloj", () => {
    for (const f of CSS) {
      const css = stripComments(read(f));
      expect(css, `${f}: animación propia`).not.toMatch(/@keyframes|\banimation(-[a-z-]+)?\s*:|\btransition(-[a-z-]+)?\s*:/);
      for (const use of css.match(/var\(--p[^)]*\)/g) ?? []) expect(use, f).toBe("var(--p, 1)");
      for (const decl of css.match(/\bopacity\s*:[^;]+;/g) ?? []) {
        const value = decl.replace(/^opacity\s*:\s*/, "").replace(/;$/, "");
        expect(value.includes("var(--p, 1)") || Number(value) > 0, `${f}: ${decl}`).toBe(true);
      }
      expect(css, `${f}: oculto fijo`).not.toMatch(/visibility\s*:\s*hidden|display\s*:\s*none/);
      // Todas cuentan algo: al menos dos piezas atadas a `--p`.
      expect((css.match(/var\(--p, 1\)/g) ?? []).length, f).toBeGreaterThanOrEqual(2);
      expect(css, `${f}: zoom`).not.toMatch(/\bzoom\s*:/);
      const px = (css.match(/-?[\d.]+px/g) ?? []).filter((v) => !["1px", "-1px", "999px"].includes(v));
      expect(px, f).toEqual([]);
      for (const use of css.match(/var\(--sc-u[^)]*\)/g) ?? []) expect(use, f).toBe("var(--sc-u, 1px)");
      expect(css, `${f}: rem`).not.toMatch(/[\d.]rem\b/);
    }
    // El reloj es el de la base (`play()` vía `Scene` del kit): ninguna escena nueva arma su raíz a mano.
    for (const f of TSX) expect(stripComments(read(f)), f).toMatch(/<Scene name="/);
  });

  it("[GA-WEB1-ESC5] render estable: no depende del huso del host y no cambia entre dos renders", () => {
    const first = all();
    expect(all()).toEqual(first);
    const tz = process.env.TZ;
    try {
      for (const zone of ["UTC", "Asia/Tokyo", "America/Argentina/Buenos_Aires"]) {
        process.env.TZ = zone;
        expect(all(), zone).toEqual(first);
      }
    } finally {
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
  });

  it("[GA-WEB1-ESC6] plan: chip, avance y próxima con las funciones de /planes; pagos del plan y seña con el copy de CF6b", () => {
    const shown = lines(byName("plan"));
    const v = planSceneView();
    // La historia cierra con la agenda: la 5.ª sesión es el turno hecho del jueves y la 6.ª, el del viernes.
    const last = DEMO_BOOKINGS.find((b) => b.scheduledFor.getTime() === DEMO_PLAN.lastSessionAt.getTime() && b.patientId === DEMO_PLAN.patientId);
    const next = DEMO_BOOKINGS.find((b) => b.scheduledFor.getTime() === DEMO_PLAN.nextSessionAt.getTime() && b.patientId === DEMO_PLAN.patientId);
    for (const b of [last, next]) {
      expect(b?.practitionerId).toBe(DEMO_PLAN.practitionerId);
      expect(b?.serviceId).toBe(DEMO_PLAN.serviceId);
    }
    expect(last?.status).toBe("COMPLETED");
    // Plata: pactado = sesiones × precio; falta = pactado − pagado; la seña es parte de lo pagado.
    expect(DEMO_PLAN.agreedCents).toBe(DEMO_PLAN.totalSessions * DEMO_SERVICES.find((s) => s.id === DEMO_PLAN.serviceId)!.priceCents);
    expect(DEMO_PLAN.depositCents).toBeLessThanOrEqual(DEMO_PLAN.paidCents);
    expect(v.totals.map((t) => t.label)).toEqual([PLAN_PAYMENTS_PANEL_COPY.agreed, PLAN_PAYMENTS_PANEL_COPY.paid, PLAN_PAYMENTS_PANEL_COPY.due]);
    expect(v.totals[2].cents).toBe(v.totals[0].cents - v.totals[1].cents);
    for (const t of v.totals) {
      expect(shown).toContain(t.label);
      expect(shown).toContain(formatARS(t.cents));
    }
    expect(shown).toContain(PLAN_PAYMENTS_PANEL_COPY.title);
    expect(shown).toContain(PLAN_DEPOSIT_PANEL_COPY.status.paidOnline(formatARS(DEMO_PLAN.depositCents)));
    expect(PLAN_DEPOSIT_PANEL_COPY.title).toBe(PLAN_DEPOSIT_CHARGE_CONCEPT);
    // Rótulos de /planes y del chip de la agenda.
    expect(shown).toContain(planChip({ discipline: "KINESIOLOGY", ordinal: 5, totalLive: 10 }).label);
    expect(shown).toContain("Kine · 5/10");
    expect(shown).toContain(progressLabel({ done: 5, totalLive: 10 }));
    expect(shown).toContain(nextSessionLabel({ nextSession: { sessionId: "x", ordinal: 6, at: DEMO_PLAN.nextSessionAt } })!);
    expect(shown).toContain("Próxima: vie 20/11 · 09:00");
    expect(shown).toContain(TREATMENT_COPY.planEyebrow);
    // Una marca por sesión: 5 hechas, la próxima y las que faltan.
    expect(v.dots.filter((d) => d === "done").length).toBe(DEMO_PLAN.done);
    expect(v.dots.indexOf("next")).toBe(DEMO_PLAN.done);
    expect(v.dots.length).toBe(DEMO_PLAN.totalSessions);
  });

  it("[GA-WEB1-ESC7] ejercicios: el link corto real, fotos 4:5 sin imagen y la dosis con el copy de `/e/<code>`", () => {
    const m = byName("ejercicios");
    const shown = lines(m);
    const v = ejerciciosSceneView();
    expect(isValidExerciseCode(DEMO_EXERCISE_CODE)).toBe(true);
    expect(shown).toContain(`consultorio-online.com/e/${DEMO_EXERCISE_CODE}`);
    for (const label of [EXERCISE_LINK_COPY.eyebrow, EXERCISE_LINK_COPY.doseHeading, EXERCISE_LINK_COPY.frequency, DEMO_CLINIC.name])
      expect(shown, label).toContain(label);
    expect(shown).toContain("Sentadilla asistida");
    expect(shown).toContain("Todos los días");
    expect(shown).toContain(EXERCISE_LINK_COPY.sharedOn("19 de noviembre de 2026"));
    // Fichitas: rótulo arriba y valor abajo, como la página.
    expect(v.dose.map((d) => [d.label, d.value])).toEqual([
      ["Series", "3"],
      ["Repeticiones", "12"],
      ["Descanso", "60 s"],
    ]);
    // Fotos: marcos 4:5 (la proporción que acepta F1), un punto por foto y ninguna imagen de verdad.
    expect(isExerciseImageAspectOk(1080, 1350)).toBe(true);
    expect(stripComments(read(`${DIR}/ejercicios.module.css`))).toContain("aspect-ratio: 4 / 5;");
    expect(v.photos).toBe(DEMO_EXERCISES.find((e) => e.id === "demo-ex-sentadilla")!.photos);
    expect(m).not.toMatch(/<img|url\(|background-image/);
    // Solo se comparten ejercicios: las maniobras las hace el profesional.
    expect(DEMO_EXERCISES.filter((e) => e.kind === "MANUAL_THERAPY").every((e) => e.photos === 0)).toBe(true);
  });

  it("[GA-WEB1-ESC8] sesión: «Sesión 5 de 10» de Seguimiento y los rótulos copiados de `session-detail.tsx`", () => {
    const shown = lines(byName("sesion"));
    const v = sesionSceneView();
    expect(shown).toContain(`Lucía Giménez · ${sessionHeading({ ordinal: 5, totalLive: 10 })}`);
    expect(shown).toContain("Jue 19 nov · 08:00 · Rehabilitación de rodilla");
    // Literales del componente cliente: si la pantalla cambia el texto, rompe acá.
    const real = read("components/seguimiento/session-detail.tsx");
    expect(real).toContain(`<IconCheck size={10} stroke={3} /> ${SESION_COPIED.done}`);
    expect(real).toContain(`<IconCheck size={11} stroke={3} /> ${SESION_COPIED.exerciseDone}`);
    expect(real).toContain(SESION_COPIED.exercisesTitle);
    expect(real).toContain(SESION_COPIED.notesTitle);
    expect(real).toContain(`label="${SESION_COPIED.rpe}"`);
    expect(real).toContain(`label="${SESION_COPIED.sets}"`);
    expect(real).toContain(`label="${SESION_COPIED.reps}"`);
    for (const label of Object.values(SESION_COPIED)) expect(shown, label).toContain(label);
    // Una fila por ejercicio o maniobra del plan, en orden, cada una «Hecho».
    expect(v.rows.map((r) => r.name)).toEqual(DEMO_EXERCISES.map((e) => e.name));
    expect(shown.filter((l) => l === SESION_COPIED.exerciseDone).length).toBe(DEMO_EXERCISES.length);
    // Sin texto clínico: las anotaciones son renglones vacíos; solo el RPE es un número.
    const notes = shown.slice(shown.indexOf(SESION_COPIED.notesTitle));
    expect(notes).toEqual([SESION_COPIED.notesTitle, SESION_COPIED.rpe, String(v.rpe)]);
  });

  it("[GA-WEB1-ESC9] semana: pestañas, días y estados del producto; los 25 turnos en su hora y los totales contados", () => {
    const m = byName("semana");
    const shown = lines(m);
    const v = semanaSceneView();
    // Pestañas: copia del archivo cliente, comparada contra él (como `[GA-WEB-0D-3]`).
    const toolbar = read("components/agenda/agenda-toolbar.tsx");
    const segment = /SEGMENT_LABEL[^=]*=\s*\{([\s\S]*?)\}/.exec(toolbar)![1];
    const label = (key: string) => new RegExp(`${key}:\\s*"([^"]+)"`).exec(segment)![1];
    expect([...SEMANA_VIEW_TABS]).toEqual([label("day"), label("week"), label("month"), label("list")]);
    expect(shown.slice(0, 5)).toEqual([NAV_ITEMS.find((i) => i.href === "/agenda")!.label, ...SEMANA_VIEW_TABS]);
    expect(v.tabs.filter((t) => t.on).map((t) => t.label)).toEqual([label("week")]);
    expect(shown).toContain("lun 16");
    expect(v.days.map((d) => d.label.split(" ")[0])).toEqual(DAYS.slice(0, 5));
    expect(v.days.filter((d) => d.today).map((d) => d.key)).toEqual([DEMO_DAY]);
    // Un bloque por turno, adentro de la ventana de 08:00 a 13:00.
    expect((m.match(/data-status="/g) ?? []).length).toBe(DEMO_BOOKINGS.length);
    for (const b of DEMO_BOOKINGS) {
      const start = minutesOfDayAR(b.scheduledFor);
      expect(start, b.id).toBeGreaterThanOrEqual(SEMANA_FROM_MIN);
      expect(start + b.durationMin, b.id).toBeLessThanOrEqual(SEMANA_FROM_MIN + SEMANA_SPAN_MIN);
    }
    // Totales: los rótulos de `BOOKING_STATUS_LABEL` con la cuenta real (11 hechos, 9 confirmados, 4 pendientes, 1 ausente).
    expect(v.totals.map((t) => `${t.label} ${t.count}`)).toEqual(["Confirmado 9", "Pendiente 4", "Hecho 11", "Ausente 1"]);
    for (const t of v.totals) {
      expect(t.label).toBe(BOOKING_STATUS_LABEL[t.status]);
      expect(shown).toContain(`${t.label} ${t.count}`);
    }
    expect(v.totals.reduce((n, t) => n + t.count, 0)).toBe(DEMO_BOOKINGS.length);
    // El fuente no escribe los rótulos de estado.
    const src = stripComments(read(`${DIR}/semana.tsx`)) + stripComments(read(`${DIR}/semana.data.ts`));
    for (const l of Object.values(BOOKING_STATUS_LABEL)) expect(src, l).not.toContain(`"${l}"`);
  });

  it("[GA-WEB1-ESC10] Mi agenda: la pestaña de Configuración con su copy; horarios y servicios de Julia cierran con su agenda", () => {
    const shown = lines(byName("mi-agenda"));
    const v = miAgendaSceneView();
    for (const label of [
      CONFIG_TAB_LABEL["mi-agenda"],
      MI_AGENDA_COPY.sectionWeek,
      MI_AGENDA_COPY.sectionServices,
      MI_AGENDA_COPY.cardTurnero,
      MI_AGENDA_COPY.priceLabel,
      MI_AGENDA_COPY.priceHintOn,
    ])
      expect(shown, label).toContain(label);
    // Todos los turnos de Julia caen en sus días y horarios.
    const julia = DEMO_BOOKINGS.filter((b) => b.practitionerId === "demo-pr-julia");
    expect(julia.length).toBeGreaterThan(5);
    for (const b of julia) {
      const weekday = (b.scheduledFor.getUTCDay() + 6) % 7; // 0 = lunes; los turnos son de día (sin cruce de fecha)
      const h = DEMO_JULIA_HOURS.find((x) => x.weekday === weekday);
      expect(h, b.id).toBeDefined();
      const start = minutesOfDayAR(b.scheduledFor);
      const [fh, fm] = h!.from.split(":").map(Number);
      const [th, tm] = h!.to.split(":").map(Number);
      expect(start, b.id).toBeGreaterThanOrEqual(fh * 60 + fm);
      expect(start + b.durationMin, b.id).toBeLessThanOrEqual(th * 60 + tm);
    }
    // Sus servicios son los que atiende, con su precio formateado.
    expect(v.services.map((s) => s.id).sort()).toEqual([...new Set(julia.map((b) => b.serviceId))].sort());
    for (const s of v.services) {
      expect(shown).toContain(s.name);
      expect(shown).toContain(formatARS(s.priceCents));
    }
    expect(v.week.map((d) => d.day)).toEqual(DAYS.slice(0, 5));
    // INT-5: cada horario en dos renglones cortos (desde / «– hasta»): en uno la fila de días desbordaba la tarjeta.
    for (const d of v.week) {
      expect(shown).toContain(d.from);
      expect(shown).toContain(d.until);
      expect(Math.max(d.from.length, d.until.length), d.day).toBeLessThanOrEqual(7);
    }
  });

  it("[GA-WEB1-ESC11] tira del día: los 13 turnos del jueves, uno por profesional y por fila, sin pisarse, y «ahora» 09:40", () => {
    const m = byName("strip-agenda");
    const shown = lines(m);
    const v = stripAgendaSceneView();
    expect(v.rows.map((r) => r.id)).toEqual(DEMO_PRACTITIONERS.map((p) => p.id));
    expect(v.rows.flatMap((r) => r.blocks).length).toBe(demoBookingsOn(DEMO_DAY).length);
    expect((m.match(/data-status="/g) ?? []).length).toBe(13);
    for (const r of v.rows) {
      const sorted = [...r.blocks].sort((a, b) => a.left - b.left);
      for (let i = 0; i < sorted.length; i++) {
        expect(sorted[i].left).toBeGreaterThanOrEqual(0);
        expect(sorted[i].left + sorted[i].width).toBeLessThanOrEqual(100);
        if (i > 0) expect(sorted[i].left, `${r.id}: se pisan`).toBeGreaterThanOrEqual(sorted[i - 1].left + sorted[i - 1].width - 0.01);
      }
    }
    expect(shown).toContain("09:40");
    expect(shown).toContain("Jue 19 nov");
    // INT-5: la fecha va en su renglón, fuera de la fila de las horas (en la columna del avatar pisaba «08:00»).
    const strip = stripComments(read(`${DIR}/strip-agenda.tsx`));
    expect(strip.indexOf("className={s.when}")).toBeGreaterThan(0);
    expect(strip.indexOf("className={s.when}")).toBeLessThan(strip.indexOf("className={s.axis}"));
    // Nombres cortos (nombre + inicial), como la tele: nunca el apellido entero.
    expect(shown).toContain("Lucía G.");
    expect(shown.join(" ")).not.toContain("Giménez");
  });

  it("[GA-WEB1-ESC12] sitio Base: monograma, nombre, frase y los dos accesos con los rótulos reales; nada del nivel Sitio", () => {
    const shown = lines(byName("site"));
    const v = siteSceneView();
    expect(v.book).toBe(SEDE_COPY.book);
    expect(v.login).toBe(marketingRoute("/login").label);
    expect(shown).toEqual([
      `consultorio-online.com/${DEMO_CLINIC.slug}`,
      DEMO_CLINIC.initials,
      DEMO_CLINIC.name,
      DEMO_CLINIC.tagline,
      "Sacar turno",
      "Ingresar",
    ]);
  });

  it("[GA-WEB1-ESC13] montos solo de `formatARS` sobre el elenco; claims públicos limpios y las escenas en su alcance", () => {
    const known = new Set(
      [
        ...DEMO_SERVICES.map((s) => s.priceCents),
        DEMO_PLAN.agreedCents,
        DEMO_PLAN.paidCents,
        DEMO_PLAN.agreedCents - DEMO_PLAN.paidCents,
        DEMO_PLAN.depositCents,
      ].map((c) => formatARS(c)),
    );
    const shown = all().flatMap((m) => text(m).match(/\$\s?[\d.]+(?:,\d+)?/g) ?? []);
    expect(shown.length).toBeGreaterThanOrEqual(7);
    for (const amount of shown) expect(known.has(amount), amount).toBe(true);
    for (const f of CODE) {
      const code = stripComments(read(f));
      expect(code, `${f}: monto escrito a mano`).not.toMatch(/\$\s?\d/);
      expect(code, `${f}: Number()*100`).not.toMatch(/\*\s*100\b(?!0)/);
    }
    const scope = publicCopyFiles();
    for (const f of CODE) {
      expect(scope, f).toContain(f);
      expect(findClaims(f, read(f)), f).toEqual([]);
    }
    for (const m of all()) expect(findClaims("escena.html", text(m))).toEqual([]);
    for (const f of [...CODE, ...CSS]) expect(read(f), f).not.toMatch(/movare|camila/i);
  });
});
