/**
 * [GA-WEB-1B-1..18] Contrato de las escenas de producto de «Escenas II» (plan «GA» §5.2, sesión WEB-1): Recepción y
 * pantalla de TV, cobro del turno y cobros online, Caja con reparto, historia clínica, importar pacientes y Reportes.
 *
 * Por qué existe: una escena es un DIBUJO de una pantalla del producto, y el mock de la landing anterior se
 * desincronizó sin que nadie lo notara (decía «Atendido» donde la app dice «Hecho»). Acá se fija lo que la ata:
 *  - es de servidor y decorativa: sin `"use client"`, sin `href` ni nada enfocable, raíz `aria-hidden` e `inert`;
 *  - los rótulos salen de las constantes del producto. Los que viven en un archivo que no se puede importar (un
 *    componente cliente, un literal de JSX) van copiados en la escena y este test los compara contra el original;
 *  - los montos salen de `formatARS` sobre el elenco único (`lib/demo-data.ts`) y las cuentas cierran;
 *  - sin hex: tokens;
 *  - medidas en `--sc-u` y movimiento como función de `--p`, con el reloj de la base (WEB-0 D): ninguna pieza queda
 *    oculta sin JS ni con movimiento reducido;
 *  - el guard de claims públicos (`public-claims.test.ts`) no marca nada.
 *
 * Los imports prohibidos por C-F7 (framer, toast, modal, drawer…) los cubre `public-surface-imports.test.ts`, que ya
 * toma `components/scenes` como entrada. La comparación visual contra el diseño aprobado (LAB-4) se hizo aparte con
 * Playwright a 390 y 1366; está en el informe de la sesión.
 */
import { describe, expect, it } from "vitest";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CAJA_COPY } from "@/components/caja/caja-view";
import { REPORTS_COPY, seriesTick } from "@/components/reportes/report-view-logic";
import { FICHA_VISIBILITY_COPY } from "@/components/fichas/ficha-visibility-logic";
import { FICHA_CARD_COPY, HC_HOME_COPY } from "@/components/fichas/fichas-copy";
import { copagoRemainingCents } from "@/lib/booking-collect";
import { CLINICAL_NOTE_KIND_LABEL } from "@/lib/clinical-notes-types";
import { CHARGE_SOURCE_LABEL, COBROS_COPY } from "@/lib/cobros-view";
import { copagoTag } from "@/lib/copago-tag";
import {
  DEMO_ABSENCE_FEE_CENTS,
  DEMO_BALANCE_CENTS,
  DEMO_CASH_BY_METHOD,
  DEMO_CASH_COUNT,
  DEMO_CASH_ROWS,
  DEMO_CASH_TOTAL_CENTS,
  DEMO_CLINIC,
  DEMO_DEPOSIT_CENTS,
  DEMO_PATIENTS,
  DEMO_PRACTITIONERS,
  DEMO_SERVICES,
} from "@/lib/demo-data";
import { formatARS } from "@/lib/format";
import { CHARGE_KIND_LABEL, MONEY_BADGE_COPY } from "@/lib/online-payments-copy";
import { IMPORT_BADGES } from "@/lib/patient-import/badges";
import { IMPORT_COPY, IMPORT_FIELD_LABELS, IMPORT_TABS } from "@/lib/patient-import/copy";
import { PAYMENT_METHODS, PAYMENT_METHOD_LABEL } from "@/lib/payment-method";
import { RECEPTION_ACTION_LABEL, RECEPTION_STATE_LABEL } from "@/lib/reception-state";
import { RECEPTION_FILTERS, receptionCounters, stateTagText } from "@/lib/reception-view-state";
import { REPORT_BLOCK_TITLES } from "@/lib/reports/report-types";
import { CAJA_SCENE_COPY, CajaScene } from "@/components/scenes/caja";
import { cajaSceneView } from "@/components/scenes/caja.data";
import { COBRO_COPY, CobroScene, CobrosOnlineScene } from "@/components/scenes/cobro";
import { COBRO_METHODS, COBRO_PICKED, COBRO_TURNO, COBROS_ONLINE_ROWS } from "@/components/scenes/cobro.data";
import { FichaScene } from "@/components/scenes/ficha";
import { FICHA_ROWS } from "@/components/scenes/ficha.data";
import { ImportarScene, PlanillaScene, rowTagLabel } from "@/components/scenes/importar";
import { IMPORTAR_MAPPING, IMPORTAR_SUMMARY, PLANILLA, PLANILLA_ROW_COUNT, importarRows } from "@/components/scenes/importar.data";
import { RecepcionScene, TvScene } from "@/components/scenes/recepcion";
import { RECEPCION_ROWS, tvSceneData } from "@/components/scenes/recepcion.data";
import { ReportesScene } from "@/components/scenes/reportes";
import { REPORTES_MONTHS, reportesSceneView } from "@/components/scenes/reportes.data";
import { findClaims, publicCopyFiles } from "./public-claims.test";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
/** Código sin comentarios: un comentario que explica por qué NO hay un `href` puede nombrarlo. */
const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
const HEX = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/g;

const DIR = "components/scenes";
const NAMES = ["recepcion", "cobro", "caja", "ficha", "importar", "reportes"] as const;
const TSX = ["kit-b", ...NAMES].map((n) => `${DIR}/${n}.tsx`);
const DATA = NAMES.map((n) => `${DIR}/${n}.data.ts`);
const CSS = ["kit-b", ...NAMES].map((n) => `${DIR}/${n}.module.css`);
const CODE = [...TSX, ...DATA];

type AnyScene = ComponentType<Record<string, unknown>>;
/** Todas las escenas de la sesión, por su `data-scene`. `moves` = tiene piezas atadas a `--p`. */
const SCENES: { name: string; C: AnyScene; moves: boolean; props?: Record<string, unknown> }[] = [
  { name: "recepcion", C: RecepcionScene as AnyScene, moves: true },
  { name: "tv", C: TvScene as AnyScene, moves: true },
  { name: "cobro", C: CobroScene as AnyScene, moves: true },
  { name: "cobros-online", C: CobrosOnlineScene as AnyScene, moves: false },
  { name: "caja", C: CajaScene as AnyScene, moves: true },
  { name: "caja", C: CajaScene as AnyScene, moves: false, props: { methods: false } },
  { name: "ficha", C: FichaScene as AnyScene, moves: false },
  { name: "planilla", C: PlanillaScene as AnyScene, moves: false },
  { name: "importar", C: ImportarScene as AnyScene, moves: true },
  { name: "reportes", C: ReportesScene as AnyScene, moves: true },
];
const html = (C: AnyScene, props: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(C, props));
const all = () => SCENES.map((s) => html(s.C, s.props));
/** El texto visible, sin etiquetas (los `·` y los espacios duros quedan). */
const text = (markup: string) => markup.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, "\n").replace(/&#x27;/g, "'").replace(/&amp;/g, "&");
const lines = (markup: string) => text(markup).split("\n").map((l) => l.trim()).filter(Boolean);

describe("[GA-WEB-1B] escenas de cobro, caja, ficha, recepción, importar y reportes", () => {
  it("[GA-WEB-1B-1] sin `href` ni nada que se pueda enfocar o accionar", () => {
    for (const f of CODE) {
      const code = stripComments(read(f));
      expect(code, f).not.toMatch(/\bhref\b|<a[\s>]|<button|<input|<select|<textarea|tabIndex|from\s+["']next\/link["']/);
      expect(code, `${f}: handler`).not.toMatch(/\bon[A-Z]\w+=\{/);
    }
    for (const m of all()) expect(m).not.toMatch(/<a[\s>]|href=|<button|<input|<select|tabindex|contenteditable/i);
  });

  it('[GA-WEB-1B-2] componentes de servidor: `server-only`, sin `"use client"`, sin hooks ni APIs del navegador', () => {
    for (const f of TSX) expect(read(f).startsWith('import "server-only";'), f).toBe(true);
    for (const f of CODE) {
      const code = stripComments(read(f));
      expect(code, f).not.toMatch(/^\s*["']use client["']/m);
      expect(code, `${f}: hook`).not.toMatch(/\buse[A-Z]\w*\(/);
      expect(code, `${f}: navegador`).not.toMatch(/\b(window|document|localStorage|navigator)\./);
    }
  });

  it("[GA-WEB-1B-3] sin hex ni colores literales: todo sale de los tokens de globals.css", () => {
    for (const f of [...CODE, ...CSS]) {
      const code = stripComments(read(f));
      expect(code.match(HEX) ?? [], f).toEqual([]);
      expect(code, `${f}: color literal`).not.toMatch(/\b(rgba?|hsla?)\(/);
    }
    for (const m of all()) expect(m.match(HEX) ?? []).toEqual([]);
    // Los únicos estilos en línea: el color del avatar (un token del elenco) y el tamaño de las barras (caja, reportes).
    const inline = all().flatMap((m) => Array.from(m.matchAll(/style="([^"]*)"/g), (x) => x[1]));
    expect(inline.length).toBeGreaterThan(8);
    for (const s of inline) expect(s, s).toMatch(/^(background:var\(--(sky|lime)-\d+\)|(width|height):[\d.]+%)$/);
  });

  it("[GA-WEB-1B-4] la raíz de cada escena es una sola, `aria-hidden` e `inert`, y `run` decide quién mueve `--p`", () => {
    for (const s of SCENES) {
      const m = html(s.C, s.props);
      const root = /^<div ([^>]*)>/.exec(m)?.[1] ?? "";
      expect(root, s.name).toContain('aria-hidden="true"');
      expect(root, s.name).toContain('inert=""');
      expect(root, s.name).toContain(`data-scene="${s.name}"`);
      expect((m.match(/data-scene=/g) ?? []).length, s.name).toBe(1);
      expect((m.match(/aria-hidden=/g) ?? []).length, s.name).toBe(1);
      // Con piezas atadas a `--p`: por defecto la isla la busca por `data-play`; una lámina quieta nunca pide reloj.
      expect(root.includes('data-play=""'), `${s.name}: data-play`).toBe(s.moves);
      expect(root, s.name).toContain(`data-run="${s.moves ? "view" : "off"}"`);
      // `off` = obedece al `--p` que herede (dos escenas en un contenedor con `play()`): sin `data-play` propio.
      const off = /^<div ([^>]*)>/.exec(html(s.C, { ...s.props, run: "off" }))?.[1] ?? "";
      expect(off, s.name).not.toContain("data-play");
      expect(off, s.name).toContain('data-run="off"');
    }
  });

  it("[GA-WEB-1B-5] Recepción: chips, pastillas y botones son los del producto, calculados sobre las filas de la escena", () => {
    const m = html(RecepcionScene as AnyScene);
    const shown = lines(m);
    // Chips: los filtros reales con los números de `receptionCounters` (el diseño traía «Todos 6» con cinco filas).
    const counters = receptionCounters(RECEPCION_ROWS);
    expect(counters.total).toBe(RECEPCION_ROWS.length);
    for (const f of RECEPTION_FILTERS) expect(shown, f.label).toContain(`${f.label} ${counters.byFilter[f.id]}`);
    // Pastillas: `stateTagText` de cada fila; la de la historia pasa por sus tres momentos.
    const story = RECEPCION_ROWS.filter((r) => r.story);
    expect(story.length).toBe(1);
    for (const r of RECEPCION_ROWS) expect(shown).toContain(stateTagText({ state: r.state, waitingMinutes: null, lateMinutes: null }));
    expect(shown).toContain(stateTagText({ state: "en-sala", waitingMinutes: story[0].story!.waitingMinutes, lateMinutes: null }));
    expect(shown).toContain("En sala 3'");
    expect(shown).toContain(RECEPTION_STATE_LABEL["por-llegar"]);
    // Botones: el paso que avanza cada estado, con su rótulo real.
    for (const a of ["llego", "llamar", "en-atencion"] as const) expect(shown).toContain(RECEPTION_ACTION_LABEL[a]);
    // Quién: pacientes, servicios y profesionales del elenco único.
    for (const r of RECEPCION_ROWS) {
      const p = DEMO_PATIENTS.find((x) => x.id === r.patient)!;
      expect(shown).toContain(`${p.firstName} ${p.lastName}`);
      expect(m).toContain(`${DEMO_SERVICES.find((x) => x.id === r.service)!.name} · ${DEMO_PRACTITIONERS.find((x) => x.id === r.practitioner)!.name}`);
    }
    // El fuente no escribe los rótulos de estado ni de acción: los pide.
    const src = stripComments(read(`${DIR}/recepcion.tsx`)) + stripComments(read(`${DIR}/recepcion.data.ts`));
    for (const label of [...Object.values(RECEPTION_STATE_LABEL), ...Object.values(RECEPTION_ACTION_LABEL), "En sala"])
      expect(src, label).not.toContain(`${label}<`);
    expect(src).not.toMatch(/"(Por llegar|Llegó|Llamar|Llamado|En atención|Atendido|En sala[^"]*)"/);
  });

  it("[GA-WEB-1B-6] pantalla de TV: el llamado de la fila de la historia, con los textos de la tele real", () => {
    const shown = lines(html(TvScene as AnyScene));
    const tv = tvSceneData();
    // Nombre corto (nombre + inicial): la tele nunca publica el apellido entero.
    expect(tv.call.name).toBe("Lucía G.");
    expect(shown).toContain(tv.call.name);
    expect(shown.join(" ")).not.toContain("Giménez");
    expect(shown).toContain(`${tv.call.room} · ${DEMO_PRACTITIONERS[0].name}`);
    expect(shown).toContain(stateTagText({ state: "llamado", waitingMinutes: null, lateMinutes: null }));
    expect(tv.waiting.map((w) => w.name)).toEqual(["Rocío M.", "Paula D."]);
    // Literales copiados de `components/tv/tv-screen.tsx` (cliente: no se importa). Si la tele cambia el texto, rompe acá.
    const real = read("components/tv/tv-screen.tsx");
    for (const literal of ["Te damos la bienvenida.", "En vivo", "Sala de espera"]) {
      expect(real, literal).toContain(literal);
      expect(shown.some((l) => l.includes(literal)), literal).toBe(true);
    }
    expect(shown).toContain(`${DEMO_CLINIC.name} · Sala de espera`);
  });

  it("[GA-WEB-1B-7] cobro: importe = lo que falta según la regla real, medios y resultado del producto", () => {
    const shown = lines(html(CobroScene as AnyScene));
    // Copago menos seña online, con la función que usan el modal y el server; coincide con el saldo del elenco.
    const remaining = copagoRemainingCents({ resolvedCopagoCents: COBRO_TURNO.copagoCents, onlineDepositCents: COBRO_TURNO.onlineDepositCents });
    expect(remaining).toBe(DEMO_BALANCE_CENTS);
    expect(COBRO_TURNO.onlineDepositCents).toBe(DEMO_DEPOSIT_CENTS);
    expect(shown).toContain(formatARS(remaining));
    // Medios: subconjunto del selector real, en su orden, con sus etiquetas.
    expect(PAYMENT_METHODS.filter((m) => (COBRO_METHODS as readonly string[]).includes(m))).toEqual([...COBRO_METHODS]);
    for (const m of COBRO_METHODS) expect(shown).toContain(PAYMENT_METHOD_LABEL[m]);
    // Resultado: el tag que la agenda le pone a un turno cobrado a mano con ese medio.
    const paid = copagoTag({ paymentStatus: "PAID", copagoPaymentMethod: COBRO_PICKED, copagoCents: COBRO_TURNO.copagoCents, status: "CONFIRMED" });
    expect(paid?.[1]).toBe(`Pagado · ${PAYMENT_METHOD_LABEL[COBRO_PICKED]}`);
    expect(shown).toContain(paid![1]);
    // Literales copiados del modal real (JSX de un componente cliente): se comparan contra su fuente.
    expect(read("components/agenda/booking-drawer/collect-modal.tsx")).toContain(`title="${COBRO_COPY.title}"`);
    const form = read("components/agenda/booking-drawer/collect-form.tsx");
    expect(form).toContain(`<span>${COBRO_COPY.amount}</span>`);
    expect(form).toContain("`Marcar pagado · ${formatARS(amountCents)}`");
    expect(shown).toContain(COBRO_COPY.title);
    expect(shown).toContain(COBRO_COPY.amount);
    expect(shown).toContain(`Marcar pagado · ${formatARS(remaining)}`);
    // Lo que decía el diseño y el producto no dice en esa pantalla.
    expect(shown.join(" ")).not.toMatch(/Resto en el consultorio|Cobrar \$/);
  });

  it("[GA-WEB-1B-8] cobros online: tipo de cobro, «Pagado MP» y el cargo por ausencia con los rótulos de /cobros", () => {
    const shown = lines(html(CobrosOnlineScene as AnyScene));
    expect(COBROS_ONLINE_ROWS.map((r) => r.amountCents)).toEqual([DEMO_DEPOSIT_CENTS, DEMO_SERVICES.find((s) => s.id === "demo-sv-osteo")!.priceCents, DEMO_ABSENCE_FEE_CENTS]);
    for (const r of COBROS_ONLINE_ROWS) {
      expect(shown).toContain(`${r.type === "fee" ? CHARGE_SOURCE_LABEL.fee : CHARGE_KIND_LABEL[r.kind]} · ${r.patient}`);
      expect(shown).toContain(formatARS(r.amountCents));
    }
    expect(shown.filter((l) => l === MONEY_BADGE_COPY.paidMp.label).length).toBe(2);
    expect(shown.filter((l) => l === COBROS_COPY.summaryLive).length).toBe(1);
    expect(shown).toContain(`La plata entra a la cuenta de ${PAYMENT_METHOD_LABEL.MERCADO_PAGO} del consultorio.`);
  });

  it("[GA-WEB-1B-9] caja: los rótulos son los de la Caja real y las cuentas cierran", () => {
    // Copia de `CAJA_COPY` y del JSX de `caja-view.tsx` (componente: no se importa desde la escena).
    expect(CAJA_SCENE_COPY.title).toBe(CAJA_COPY.title);
    expect(CAJA_SCENE_COPY.eyebrow).toBe(CAJA_COPY.deskEyebrow);
    expect(CAJA_SCENE_COPY.methodsTitle).toBe(CAJA_COPY.methodsTitle);
    expect(CAJA_SCENE_COPY.tableCaption).toBe(CAJA_COPY.tableCaption);
    const real = read("components/caja/caja-view.tsx");
    expect(real).toContain(`<th scope="col">${CAJA_SCENE_COPY.columns.practitioner}</th>`);
    for (const k of ["gross", "given", "received", "net"] as const)
      expect(real, k).toContain(`<th scope="col" className={styles.num}>${CAJA_SCENE_COPY.columns[k]}</th>`);
    expect(real).toContain(`isMonth ? "${CAJA_SCENE_COPY.month}" : "${CAJA_SCENE_COPY.day}"`);
    expect(real).toContain('n === 1 ? "1 cobro" : `${n} cobros`');
    expect(real).toContain(`<span className={styles.name}>${CAJA_SCENE_COPY.totalRow}</span>`);
    expect(CAJA_SCENE_COPY.count(1)).toBe("1 cobro");

    const v = cajaSceneView();
    const shown = lines(html(CajaScene as AnyScene));
    for (const label of [v.day, CAJA_COPY.deskEyebrow, CAJA_COPY.methodsTitle, CAJA_COPY.tableCaption, `${DEMO_CASH_COUNT} cobros`, formatARS(DEMO_CASH_TOTAL_CENTS)])
      expect(shown, label).toContain(label);
    expect(v.day).toBe("Jue 19 nov");
    for (const m of DEMO_CASH_BY_METHOD) {
      expect(m.method).not.toBe("UNKNOWN");
      expect(shown).toContain(PAYMENT_METHOD_LABEL[m.method as keyof typeof PAYMENT_METHOD_LABEL]);
      expect(shown).toContain(formatARS(m.cents));
    }
    for (const r of DEMO_CASH_ROWS) for (const c of [r.grossCents, r.givenCents, r.receivedCents, r.netCents]) expect(shown).toContain(formatARS(c));
    // La caja cierra: por medio = por profesional = «Cobrado hoy»; lo que unos destinan es lo que otro recibe.
    expect(v.methods.reduce((n, m) => n + m.cents, 0)).toBe(DEMO_CASH_TOTAL_CENTS);
    expect(v.total.gross).toBe(DEMO_CASH_TOTAL_CENTS);
    expect(v.total.net).toBe(v.total.gross);
    expect(v.total.given).toBe(v.total.received);
    for (const r of v.rows) expect(r.net, r.name).toBe(r.gross - r.given + r.received);
    // Barras: de mayor a menor, la primera entera.
    expect(v.methods.map((m) => m.share)).toEqual([...v.methods.map((m) => m.share)].sort((a, b) => b - a));
    expect(v.methods[0].share).toBe(100);
    // La versión corta no trae el bloque de medios (ni sus barras).
    const short = html(CajaScene as AnyScene, { methods: false });
    expect(lines(short)).not.toContain(CAJA_COPY.methodsTitle);
    expect(short).not.toContain("width:");
    expect(lines(short)).toContain(CAJA_COPY.tableCaption);
  });

  it("[GA-WEB-1B-10] historia clínica: tipo de ficha, quién la ve y formatos con el copy de fichas", () => {
    const shown = lines(html(FichaScene as AnyScene));
    expect(shown).toContain(`${HC_HOME_COPY.tabLabel} · Lucía Giménez`);
    for (const r of FICHA_ROWS) expect(shown).toContain(CLINICAL_NOTE_KIND_LABEL[r.kind]);
    expect(shown).toContain(FICHA_VISIBILITY_COPY.onlyMe);
    expect(shown).toContain(FICHA_VISIBILITY_COPY.sharedBy);
    expect(shown).toContain(FICHA_CARD_COPY.pdf);
    expect(shown).toContain(FICHA_CARD_COPY.word);
    expect(shown).toContain(DEMO_CLINIC.name);
    // Lo que decía el diseño: «Solo vos» no existe en la app (es «Solo yo») y el formato es «Word», no «WORD».
    expect(shown.join(" ")).not.toMatch(/Solo vos|WORD|Sesión de osteopatía/);
    // Sin contenido clínico, ni inventado: la lista completa de lo que se lee es quién la escribió, cuándo y quién la ve.
    expect(shown).toEqual([
      `${HC_HOME_COPY.tabLabel} · Lucía Giménez`,
      "JP",
      CLINICAL_NOTE_KIND_LABEL.FIRST_VISIT,
      `${DEMO_PRACTITIONERS[0].name} · 19 nov`,
      FICHA_VISIBILITY_COPY.onlyMe,
      "MS",
      CLINICAL_NOTE_KIND_LABEL.EVOLUTION,
      `${DEMO_PRACTITIONERS[1].name} · 12 nov`,
      FICHA_VISIBILITY_COPY.sharedBy,
      DEMO_CLINIC.initials,
      DEMO_CLINIC.name,
      FICHA_CARD_COPY.pdf,
      FICHA_CARD_COPY.word,
    ]);
  });

  it("[GA-WEB-1B-11] importar: título, datos, pestañas y «Falta DNI» del importador; la planilla es el elenco", () => {
    const shown = lines(html(ImportarScene as AnyScene));
    expect(shown).toContain(`${IMPORT_COPY.pageTitle} · ${IMPORT_COPY.previewTitle}`);
    for (const m of IMPORTAR_MAPPING) expect(shown).toContain(m.fields.map((f) => IMPORT_FIELD_LABELS[f]).join(" · "));
    // Las pastillas de fila nombran su pestaña en singular: el recorte sale de la etiqueta real.
    const tab = (key: string) => IMPORT_TABS.find((t) => t.key === key)!.label;
    expect(rowTagLabel("new")).toBe("Nuevo");
    expect(rowTagLabel("imported")).toBe("Ya importado");
    expect(tab("new").startsWith(rowTagLabel("new"))).toBe(true);
    expect(tab("imported").startsWith(rowTagLabel("imported"))).toBe(true);
    const rows = importarRows();
    expect(rows.map((r) => r.name)).toEqual(["Giménez, Lucía", "Ibáñez, Olga", "Herrera, Nicolás"]);
    expect(rows.map((r) => r.initials)).toEqual(["LG", "OI", "NH"]);
    for (const r of rows) {
      expect(shown).toContain(r.name);
      expect(shown).toContain(r.dni ? `${IMPORT_FIELD_LABELS.documentId} ${r.dni} · ${r.coverage}` : r.coverage);
    }
    expect(rows[0].dni).toBe("00.000.142");
    expect(shown).toContain(IMPORT_BADGES.missingDni);
    expect(shown).toContain(`${IMPORTAR_SUMMARY.new} ${tab("new").toLowerCase()}`);
    expect(shown).toContain(`${IMPORTAR_SUMMARY.imported} ${tab("imported").toLowerCase()}`);
    expect(shown.join(" ")).not.toContain("Revisá antes de confirmar");

    // Planilla: el archivo tal cual llega. Mismas cinco personas del elenco, en orden; las cuentas del resumen cierran.
    const sheet = lines(html(PlanillaScene as AnyScene));
    expect(PLANILLA_ROW_COUNT).toBe(IMPORTAR_SUMMARY.new + IMPORTAR_SUMMARY.review + IMPORTAR_SUMMARY.imported);
    expect(sheet).toContain(`${PLANILLA_ROW_COUNT} filas`);
    expect(PLANILLA.columns).toEqual(IMPORTAR_MAPPING.map((m) => m.column));
    // El «0» de larga distancia del teléfono («011 …») se saca; el DNI se compara entero (los de ejemplo empiezan con 0).
    const digits = (v: string | null) => (v ?? "").replace(/\D/g, "").replace(/^0/, "");
    const dniDigits = (v: string | null) => (v ?? "").replace(/\D/g, "");
    const fold = (v: string) => v.normalize("NFD").replace(/[^a-zA-Z]/g, "").toLowerCase();
    PLANILLA.rows.forEach((row, i) => {
      const p = DEMO_PATIENTS[i];
      expect(row.length).toBe(PLANILLA.columns.length);
      expect(fold(row[0].v ?? ""), p.id).toBe(fold(p.lastName + p.firstName));
      expect(dniDigits(row[1].v), `${p.id}: DNI`).toBe(p.documentId ?? "");
      expect(digits(row[2].v), `${p.id}: teléfono`).toBe(digits(p.phone));
      // Se marca exactamente lo que falta: el DNI de una, el teléfono de otro.
      expect(Boolean(row[1].flag), `${p.id}: marca DNI`).toBe(p.documentId === null);
      expect(Boolean(row[2].flag), `${p.id}: marca teléfono`).toBe(p.phone === null);
      for (const cell of row) if (cell.v) expect(sheet).toContain(cell.v);
    });
  });

  it("[GA-WEB-1B-18] reportes: bloque, botón y meses con el copy de /reportes; el total es la suma y no promete nada", () => {
    const m = html(ReportesScene as AnyScene);
    const shown = lines(m);
    const v = reportesSceneView();
    expect(shown).toContain(`${REPORT_BLOCK_TITLES.money} · últimos ${REPORTES_MONTHS.length} meses`);
    expect(shown).toContain(REPORTS_COPY.download);
    // El rótulo de cada barra es el de los gráficos reales («jun» … «nov»), en orden y sin saltos de mes.
    expect(shown.slice(-REPORTES_MONTHS.length)).toEqual(REPORTES_MONTHS.map((x) => seriesTick(x.key, "month")));
    expect(REPORTES_MONTHS.map((x) => x.key)).toEqual(["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"]);
    // Un solo monto a la vista: el total, que es la suma de los meses.
    expect(v.totalCents).toBe(REPORTES_MONTHS.reduce((n, x) => n + x.cents, 0));
    expect(text(m).match(/\$\s?[\d.]+/g)).toEqual([formatARS(v.totalCents)]);
    // Una barra por mes; la más alta deja aire arriba y ninguna queda en cero.
    const heights = Array.from(m.matchAll(/height:([\d.]+)%/g), (x) => Number(x[1]));
    expect(heights.length).toBe(REPORTES_MONTHS.length);
    expect(Math.max(...heights)).toBe(96);
    expect(Math.min(...heights)).toBeGreaterThan(0);
    // Sin variaciones ni comparaciones: una escena no promete mejoras (el guard de claims frena los porcentajes).
    expect(shown.join(" ")).not.toMatch(/%|\bvs\b|más que|creci/i);
  });

  it("[GA-WEB-1B-12] montos: todos salen de `formatARS` sobre el elenco; el fuente no escribe ninguno", () => {
    const known = new Set(
      [
        0,
        DEMO_BALANCE_CENTS,
        DEMO_DEPOSIT_CENTS,
        DEMO_ABSENCE_FEE_CENTS,
        DEMO_CASH_TOTAL_CENTS,
        ...DEMO_SERVICES.map((s) => s.priceCents),
        ...DEMO_CASH_BY_METHOD.map((m) => m.cents),
        ...DEMO_CASH_ROWS.flatMap((r) => [r.grossCents, r.givenCents, r.receivedCents, r.netCents]),
        cajaSceneView().total.given,
        reportesSceneView().totalCents,
      ].map((c) => formatARS(c)),
    );
    const shown = all().flatMap((m) => text(m).match(/\$\s?[\d.]+(?:,\d+)?/g) ?? []);
    expect(shown.length).toBeGreaterThan(30);
    for (const amount of shown) expect(known.has(amount), amount).toBe(true);
    for (const f of CODE) {
      const code = stripComments(read(f));
      expect(code, `${f}: monto escrito a mano`).not.toMatch(/\$\s?\d/);
      // Plata siempre en centavos enteros que vienen del elenco o de una función del producto (AGENTS §4).
      expect(code, `${f}: Number()*100`).not.toMatch(/\*\s*100\b(?!0)/);
    }
    for (const n of ["cobro", "caja", "reportes"]) expect(read(`${DIR}/${n}.tsx`)).toMatch(/import \{ formatARS \} from "@\/lib\/format"/);
  });

  it("[GA-WEB-1B-13] render estable: no depende del reloj ni del huso, y no cambia entre dos renders", () => {
    for (const f of CODE) {
      const code = stripComments(read(f));
      expect(code, f).not.toMatch(/Date\.now\(|new Date\(\s*\)|Math\.random\(/);
    }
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

  it("[GA-WEB-1B-14] movimiento: las piezas leen `--p`, el reloj es el de la base y nada queda oculto sin él", () => {
    for (const f of CSS) {
      const css = stripComments(read(f));
      // Ningún reloj propio: `--p` lo corre `play()` de `components/marketing/motion.ts`.
      expect(css, `${f}: animación propia`).not.toMatch(/@keyframes|\banimation(-[a-z-]+)?\s*:|\btransition(-[a-z-]+)?\s*:/);
      // Siempre con respaldo 1 (= escena terminada) por si `--p` no está registrada.
      for (const use of css.match(/var\(--p[^)]*\)/g) ?? []) expect(use, f).toBe("var(--p, 1)");
      // Nada se esconde con un valor fijo: lo que arranca oculto lo hace como función de `--p`.
      for (const decl of css.match(/\bopacity\s*:[^;]+;/g) ?? []) {
        const value = decl.replace(/^opacity\s*:\s*/, "").replace(/;$/, "");
        expect(value.includes("var(--p, 1)") || Number(value) > 0, `${f}: ${decl}`).toBe(true);
      }
      for (const decl of css.match(/\bclip-path\s*:[^;]+;/g) ?? []) expect(decl, f).toContain("var(--p, 1)");
    }
    // Las escenas que cuentan algo tienen piezas atadas a `--p`; las láminas quietas, ninguna.
    const uses = (n: string) => (stripComments(read(`${DIR}/${n}.module.css`)).match(/var\(--p, 1\)/g) ?? []).length;
    expect(uses("recepcion")).toBeGreaterThanOrEqual(5);
    expect(uses("cobro")).toBe(2);
    expect(uses("caja")).toBe(1);
    expect(uses("importar")).toBe(8);
    expect(uses("reportes")).toBe(REPORTES_MONTHS.length);
    expect(uses("ficha")).toBe(0);
    // La raíz usa el reloj de la base y no trae uno propio.
    expect(stripComments(read(`${DIR}/kit-b.tsx`))).toMatch(/import \{ play \} from "@\/components\/marketing\/motion"/);
    // Lo único que se oculta sin `--p`: el hueco que conserva el ancho de la columna de acciones y el corte angosto.
    const hidden = CSS.flatMap((f) => (stripComments(read(f)).match(/(visibility\s*:\s*hidden|display\s*:\s*none)/g) ?? []).map((d) => `${f}: ${d}`));
    expect(hidden).toEqual([`${DIR}/recepcion.module.css: visibility: hidden`, `${DIR}/recepcion.module.css: display: none`, `${DIR}/recepcion.module.css: display: none`]);
  });

  it("[GA-WEB-1B-15] medidas: todo en `--sc-u`, para que quien la monta la escale", () => {
    for (const f of CSS) {
      const css = stripComments(read(f));
      expect(css, `${f}: zoom`).not.toMatch(/\bzoom\s*:/);
      // Los únicos px sueltos: el respaldo de la unidad, los filetes de 1 px y el radio de píldora.
      const px = (css.match(/-?[\d.]+px/g) ?? []).filter((v) => !["1px", "-1px", "999px"].includes(v));
      expect(px, f).toEqual([]);
      for (const use of css.match(/var\(--sc-u[^)]*\)/g) ?? []) expect(use, f).toBe("var(--sc-u, 1px)");
      expect(css, `${f}: rem`).not.toMatch(/[\d.]rem\b/);
    }
    expect(stripComments(read(`${DIR}/kit-b.module.css`))).toContain("font-size: calc(12 * var(--sc-u, 1px));");
  });

  it("[GA-WEB-1B-16] las clases que comparten elemento con la raíz no pisan al kit (el orden entre módulos no está garantizado)", () => {
    // Todas las reglas `.clase { … }` del módulo (puede haber más de una), no solo la primera.
    const props = (css: string, cls: string) => {
      const bodies = Array.from(css.matchAll(new RegExp(`(?:^|\\n)\\.${cls} \\{([^}]*)\\}`, "g")), (m) => m[1]);
      expect(bodies.length, cls).toBeGreaterThan(0);
      return bodies.flatMap((body) => Array.from(body.matchAll(/^\s*([a-z-]+)\s*:/gm), (m) => m[1]));
    };
    const kit = stripComments(read(`${DIR}/kit-b.module.css`));
    const base = new Set(["scene", "card", "soft", "pad"].flatMap((c) => props(kit, c)));
    // [módulo, clase que va en la raíz junto a las del kit]
    const roots: [string, string][] = [
      ["recepcion", "root"],
      ["recepcion", "tv"],
      ["cobro", "root"],
      ["cobro", "online"],
      ["caja", "root"],
      ["ficha", "root"],
      ["importar", "sheet"],
      ["importar", "review"],
      ["reportes", "root"],
    ];
    for (const [mod, cls] of roots) {
      const own = props(stripComments(read(`${DIR}/${mod}.module.css`)), cls);
      const clash = own.filter((p) => base.has(p));
      // `cobro .root` y `.tv` arman su propia caja (no llevan `.pad`): `display`, `gap` y `padding` son suyos.
      const allowed = (mod === "cobro" && cls === "root") || cls === "tv" ? ["display", "gap", "padding", "border-radius", "background", "box-shadow"] : [];
      expect(clash.filter((p) => !allowed.includes(p)), `${mod}.${cls}`).toEqual([]);
    }
    // Y de verdad no conviven: la tele no lleva `.card` ni `.pad`, y el cobro no lleva `.pad`.
    const kitSrc = read(`${DIR}/kit-b.module.css`);
    const cls = (name: string) => new RegExp(`\\b[\\w-]*${name}[\\w-]*\\b`);
    expect(kitSrc).toMatch(/\.pad \{/);
    const tvRoot = /^<div class="([^"]*)"/.exec(html(TvScene as AnyScene))![1];
    const cobroRoot = /^<div class="([^"]*)"/.exec(html(CobroScene as AnyScene))![1];
    expect(tvRoot).not.toMatch(cls("card"));
    expect(tvRoot).not.toMatch(cls("pad"));
    expect(cobroRoot).not.toMatch(cls("pad"));
  });

  it("[GA-WEB-1B-17] el guard de claims públicos no marca nada, y las escenas están en su alcance", () => {
    const scope = publicCopyFiles();
    for (const f of CODE) {
      expect(scope, f).toContain(f);
      expect(findClaims(f, read(f)), f).toEqual([]);
    }
    // El HTML que sale tampoco promete nada de la lista negra (un claim podría llegar por un dato o una constante).
    for (const m of all()) expect(findClaims("escena.html", text(m))).toEqual([]);
    // Sin el nombre de ejemplo que cuenta el ratchet `demoPlaceholders` de `ui-ratchets.test.ts` (mira components/**).
    for (const f of [...CODE, ...CSS]) expect(read(f), f).not.toMatch(/movare|camila/i);
  });
});
