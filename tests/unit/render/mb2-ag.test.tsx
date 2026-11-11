import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import postcss from "postcss";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgendaToolbar, AgendaNavGroup } from "@/components/agenda/agenda-toolbar";
import {
  AgendaDaySheetBody,
  AgendaMoreSheetBody,
  calendarMonthKeys,
} from "@/components/agenda/agenda-toolbar-sheets";
import { TimelineView } from "@/components/agenda/views/timeline-view";
import { occupancyText } from "@/components/agenda/grid/slot-cell";
import type { BookingDTO } from "@/components/agenda/agenda-utils";
import { DEFAULT_AGENDA_VISIBILITY } from "@/lib/agenda-filters";
import { AGENDA_MODE_OPTIONS } from "@/components/agenda/mode-toggle";

/**
 * [MB2-AG] Agenda MB2 (§33, C-MB2-SCR agenda + C-MB2-T agenda + C-MB2-D; enmiendas E3, E5, E7, E10).
 * Render estático (sin jsdom) + el CSS que decide qué se ve en cada ancho, pasado por el MISMO plugin de tier que corre
 * en el build. Las medidas reales (y del primer turno, alto del header, horas visibles) las toma la verificación con
 * Playwright de la sesión y el revisor ZB: acá se fija la estructura que las hace posibles.
 */

const DAY = "2026-11-10"; // martes
const noop = () => {};
const ROOT = process.cwd();
const src = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-var-requires
const uiTier = require(require.resolve("./scripts/postcss-ui-tier.cjs", { paths: [resolve(ROOT)] })) as postcss.PluginCreator<unknown>;
const tier = (rel: string) => postcss([uiTier()]).process(src(rel), { from: join(ROOT, rel) }).css;
/** Bloque de una media query (hasta el cierre de nivel 0). */
const block = (css: string, q: string) => {
  const i = css.indexOf(q);
  expect(i, q).toBeGreaterThan(-1);
  return css.slice(i, css.indexOf("\n}\n", i));
};

type Extra = Partial<Parameters<typeof AgendaToolbar>[0]>;
const toolbar = (x: Extra = {}) =>
  renderToStaticMarkup(
    <AgendaToolbar
      anchor={new Date(`${DAY}T12:00:00-03:00`)}
      segment="day"
      segments={["day", "week", "month", "list", "reception"]}
      onSegmentChange={noop}
      hiddenLabel={null}
      onShowAll={noop}
      onNavigateWeeks={noop}
      onToday={noop}
      practitioners={[]}
      practitionerFilterId={null}
      onPractitionerFilterChange={noop}
      density="comfortable"
      onDensityChange={noop}
      visibility={DEFAULT_AGENDA_VISIBILITY}
      onVisibilityChange={noop}
      exportFromKey={DAY}
      onCreate={noop}
      {...x}
    />
  );
const CHIPS = <div role="group" aria-label="Profesionales a mostrar" data-test-chips="1" />;

describe("[MB2-AG] celular: una sola fila de controles (E3)", () => {
  it("[MB2-AG1] «Hoy», selector de día con la cantidad de turnos, «Profesionales (n)» y «⋯» (abre una hoja)", () => {
    const html = toolbar({ dayCount: 20, practitionerChips: CHIPS, practitionersCount: 3 });
    expect(html).toMatch(/<button[^>]*>Hoy<\/button>/);
    // Selector de día: botón que abre un diálogo, con la fecha (corta y larga) y el conteo.
    const day = html.match(/<button[^>]*data-agenda-day-picker[^>]*>.*?<\/button>/)?.[0] ?? "";
    expect(day).toContain('aria-haspopup="dialog"');
    expect(day).toContain("mar 10");
    expect(day).toContain("martes 10 de noviembre");
    expect(day).toMatch(/20<\/span>/);
    expect(day).toContain('aria-label="Elegir día: martes 10 de noviembre, 20 turnos"');
    // Profesionales: botón con el conteo; los chips NO se dibujan en la barra (van en la hoja).
    expect(html).toMatch(/<button[^>]*data-agenda-pros[^>]*aria-haspopup="dialog"[^>]*aria-label="Profesionales \(3\)"/);
    expect(html).toMatch(/Profesionales <\/span>\(3\)/);
    // Los chips en línea solo van en su fila de escritorio alto (`.chipsRow`, oculta por CSS en el resto), después
    // de toda la barra; en el celular y la tablet se eligen en la hoja.
    expect(html.match(/data-test-chips="1"/g)).toHaveLength(1);
    expect(html.indexOf('data-test-chips="1"')).toBeGreaterThan(html.indexOf("data-agenda-more"));
    const css = src("components/agenda/agenda-toolbar.module.css");
    expect(css).toMatch(/\.chipsRow \{\s*display: none;/);
    // [MB2-W2 revisor B3] Escritorio alto vía `--k-desktop` (sin breakpoint crudo de 1024): la salida real del plugin
    // muestra los chips solo sin el tablet forzado.
    const out = tier("components/agenda/agenda-toolbar.module.css");
    expect(out).toMatch(
      /@media \(min-width:1024px\) \{\s*@media \(min-height: 900px\) \{\s*:where\(html:not\(\[data-ui-tier="tablet"\]\)\) \.chipsRow \{\s*display: flex;/
    );
    expect(out).toMatch(/:where\(html:not\(\[data-ui-tier="tablet"\]\)\) \.prosBtn \{\s*display: none;/);
    expect(css).not.toContain("(min-width: 1024px)");
    // «⋯»: hoja, no un desplegable en línea.
    expect(html).toMatch(/<button[^>]*data-agenda-more[^>]*aria-haspopup="dialog"/);
  });

  it("[MB2-AG2] CSS < 768: una fila sin wrap; vista, modo, filtros, «Vista», .ics, candado y el corte de fila se ocultan", () => {
    const css = src("components/agenda/agenda-toolbar.module.css");
    const m = block(css, "@media (max-width: 767px)");
    expect(m).toMatch(/\.topRow \{[^}]*flex-wrap: nowrap;/);
    for (const cls of ["rowBreak", "viewSeg", "modeSlot", "filters", "secondary", "lockSlot", "createBtn"]) {
      expect(m, cls).toMatch(new RegExp(`\\.${cls}[^{]*\\{[^}]*display: none;`));
    }
    // Las flechas de semana/día no van en el celular (swipe + calendario); «Hoy» sí.
    expect(m).toMatch(/\.navArrow \{[^}]*display: none;/);
    // El título queda para el lector de pantalla (un solo h1), sin ocupar alto.
    expect(m).toMatch(/\.titleBlock \{[^}]*position: absolute;[^}]*clip:/);
    // «⋯» visible a 44.
    expect(m).toMatch(/\.moreBtn \{[^}]*display: inline-flex;[^}]*width: 44px;[^}]*height: 44px;/);
  });

  it("[MB2-AG3] sin tira de días bajo 768 ni en tablet: solo en escritorio alto (≥ 1024 y ≥ 900 de alto)", () => {
    const css = tier("components/agenda/views/views.module.css");
    expect(css).toMatch(/\.stripWrap \{\s*display: none;/);
    // [MB2-W2 revisor B3] Escritorio alto vía `--k-desktop`: el tablet forzado (≥ 1024 con el atributo) queda excluido
    // por el selector, no por un bloque posterior que lo deshaga.
    expect(css).toMatch(
      /@media \(min-width:1024px\) \{\s*@media \(min-height: 900px\) \{\s*:where\(html:not\(\[data-ui-tier="tablet"\]\)\) \.stripWrap \{\s*display: block;/
    );
    expect(css).not.toContain(':where(html[data-ui-tier="tablet"]) .stripWrap');
    expect(src("components/agenda/views/views.module.css")).not.toContain("(min-width: 1024px)");
    const client = src("components/agenda/agenda-client.tsx");
    expect(client).toMatch(/<div className=\{viewStyles\.stripWrap\}>\s*<SsrHold ready=\{weekStripReady\}>\s*<WeekStripC/);
    // E10: fuera del first load (import dinámico, no estático).
    expect(client).not.toMatch(/^import \{ WeekStrip \}/m);
    expect(client).toContain('dynamic(() => import("./views/week-strip")');
  });

  it("[MB2-AG4] la hoja de «⋯» lleva arriba la vista (5), después Por día / Por profesional, el día y la leyenda", () => {
    const html = renderToStaticMarkup(
      <AgendaMoreSheetBody
        segments={["day", "week", "month", "list", "reception"]}
        segment="day"
        onSegmentChange={noop}
        modeState={{
          mode: "practitioner",
          options: [AGENDA_MODE_OPTIONS.day, AGENDA_MODE_OPTIONS.practitioner],
          onChange: noop,
        }}
        dayLock={<button type="button" data-test-lock="1">Bloquear días</button>}
        legend={<span data-test-legend="1" />}
        exportFromKey={DAY}
        onDone={noop}
      />
    );
    const order = ["Día", "Semana", "Mes", "Lista", "Recepción", "Por día", "Por profesional", 'data-test-lock="1"', 'data-test-legend="1"'];
    let at = -1;
    for (const s of order) {
      const i = html.indexOf(s, at + 1);
      expect(i, s).toBeGreaterThan(at);
      at = i;
    }
    // [MB2-ZF1] (ZA-B2) `group` + `aria-pressed` (antes `radiogroup` + `radio` sin flechas).
    expect(html).toMatch(/aria-pressed="true"[^>]*>(<[^>]+>)*Día/);
    expect(html).toMatch(/aria-pressed="true"[^>]*>(<[^>]+>)*Por profesional/);
    // Filas tocables de 44 (clase con min-height en el módulo de la hoja).
    expect(src("components/agenda/agenda-toolbar-sheets.module.css")).toMatch(/\.row \{[^}]*min-height: 44px;/);
    // Regla de color dicha en texto (AGENTS §5).
    expect(html).toContain("La barra de color es el servicio");
  });

  it("[MB2-AG5] selector de día: calendario lunes primero y el conteo de los días que la agenda tiene cargados", () => {
    const weeks = calendarMonthKeys("2026-11");
    expect(weeks[0]).toEqual([null, null, null, null, null, null, "2026-11-01"]); // 1-nov-2026 es domingo
    expect(weeks.flat().filter(Boolean)).toHaveLength(30);
    expect(weeks.every((w) => w.length === 7)).toBe(true);
    const html = renderToStaticMarkup(
      <AgendaDaySheetBody dayKey={DAY} todayKey="2026-11-09" counts={{ [DAY]: 20, "2026-11-11": 0 }} onPick={noop} />
    );
    expect(html).toContain("noviembre de 2026");
    // [MB2-W2 revisor B4] El elegido va `aria-pressed`; `aria-current="date"` es solo hoy.
    expect(html).toMatch(/aria-pressed="true"[^>]*aria-label="martes 10 de noviembre, 20 turnos"/);
    expect(html).toMatch(/aria-current="date"[^>]*aria-pressed="false"[^>]*aria-label="lunes 9 de noviembre \(hoy\)"/);
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(html).not.toContain('role="grid"');
    expect(html).toContain('aria-label="miércoles 11 de noviembre, sin turnos"');
    expect(html).toContain('aria-label="lunes 9 de noviembre (hoy)"');
  });

  it("[MB2-AG6] hojas y menús nuevos con next/dynamic (E10); el toolbar no importa la hoja ni los chips", () => {
    const t = src("components/agenda/agenda-toolbar.tsx");
    expect(t).not.toMatch(/^import[^;]*from ["']\.\/agenda-toolbar-sheets["']/m);
    expect(t).toMatch(/dynamic\(\s*\(\) => import\("\.\/agenda-toolbar-sheets"\)/);
    expect(t).not.toMatch(/from ["']\.\/practitioner-chips["']/);
    expect(t).not.toMatch(/from ["']@\/components\/ui\/drawer["']/);
  });
});

describe("[MB2-AG] tablet y escritorio chico (C-MB2-T, C-MB2-D, E5, E7)", () => {
  it("[MB2-AG7] botón de fecha + «‹ Hoy ›»: en las vistas de un día las flechas mueven de a un día", () => {
    const calls: string[] = [];
    const nav = (segment: "day" | "week" | "list" | "reception") =>
      AgendaNavGroup({
        segment,
        onNavigateWeeks: (d) => void calls.push(`w${d}`),
        onNavigateDays: (d) => void calls.push(`d${d}`),
        onToday: noop,
      }) as { props: { children: ReactNode[] } };
    const click = (tree: { props: { children: ReactNode[] } }, label: string) =>
      (tree.props.children as Array<{ props: { "aria-label"?: string; onClick?: () => void } }>)
        .find((c) => c?.props?.["aria-label"] === label)
        ?.props.onClick?.();
    click(nav("day"), "Día siguiente");
    click(nav("list"), "Día anterior");
    click(nav("reception"), "Día siguiente");
    click(nav("week"), "Semana siguiente");
    expect(calls).toEqual(["d1", "d-1", "d1", "w1"]);
  });

  it("[MB2-AG8] CSS de tablet por el plugin: controles a 44 (natural 768-1023 y forzado ≥ 1024)", () => {
    const raw = src("components/agenda/agenda-toolbar.module.css");
    expect(raw).toContain("@media (--k-tablet)");
    const out = tier("components/agenda/agenda-toolbar.module.css");
    expect(out).not.toContain("--k-tablet");
    const natural = block(out, "@media (min-width:768px) and (max-width:1023px)");
    expect(natural).toMatch(/--ag-ctl-h: 44px;/);
    expect(out).toMatch(/:where\(html\[data-ui-tier="tablet"\]\) \.header \{\s*--ag-ctl-h: 44px;/);
  });

  it("[MB2-AG9] «Por día / Por profesional» y la vista pasan a menú cuando la barra es angosta (container query)", () => {
    const css = src("components/agenda/agenda-toolbar.module.css");
    expect(css).toMatch(/\.header \{[^}]*container-type: inline-size;/);
    const mode = block(css, "@container agtb (max-width: 1099px)");
    expect(mode).toMatch(/\.modeSlot \{\s*display: none;/);
    expect(mode).toMatch(/\.modeSelect \{\s*display: inline-flex;/);
    const views = block(css, "@container agtb (max-width: 859px)");
    expect(views).toMatch(/\.viewSeg \{\s*display: none;/);
    expect(views).toMatch(/\.viewSelect \{\s*display: inline-flex;/);
    const html = toolbar({
      modeState: { mode: "day", options: [AGENDA_MODE_OPTIONS.day, AGENDA_MODE_OPTIONS.practitioner], onChange: noop },
    });
    expect(html).toMatch(/<select[^>]*aria-label="Modo de la agenda"[^>]*>/);
    expect(html).toMatch(/<select[^>]*aria-label="Vista de la agenda"[^>]*>/);
  });

  it("[MB2-AG10] Día en escritorio: 36 px por media hora (tablet ≥ 44) y cards de ancho fluido", () => {
    const dto = {
      id: "a",
      scheduledFor: new Date(`${DAY}T09:00:00-03:00`).toISOString(),
      durationMin: 30,
      status: "CONFIRMED",
      serviceId: "s",
      serviceName: "Kinesiología",
      serviceColor: "#3d74b5",
      practitionerId: "p1",
      patientId: "pat",
      patientName: "Agustina Fernández",
      updatedAt: new Date().toISOString(),
    } as unknown as BookingDTO;
    const html = renderToStaticMarkup(
      <TimelineView
        bookings={[dto]}
        dayKey={DAY}
        onCreate={noop}
        onEdit={noop}
        density="comfortable"
        businessHours={{ start: 8, end: 20, slotMinutes: 30 }}
        highlight={null}
      />
    );
    expect(html).toContain("--day-row-min:36px");
    expect(html).not.toContain("min-height:44px");
    // Fluida: crece (antes `flex-grow:0` con la base fija de 1/5 → 228 px a 1366 y el 60 % vacío).
    expect(html).toMatch(/title="09:00 · 30 min · Agustina Fernández[^"]*"[^>]*style="[^"]*flex-grow:1/);
    const css = tier("components/agenda/views/views.module.css");
    expect(css).toMatch(/\.dayRow \{\s*min-height: var\(--day-row-min\);/);
    expect(block(css, "@media (min-width:768px) and (max-width:1023px)")).toMatch(
      /\.dayRow \{\s*min-height: max\(var\(--day-row-min\), 44px\);/
    );
  });

  it("[MB2-AG11] capacidad legible: «Sin tope» / «1 de 3» (R-MB-27)", () => {
    expect(occupancyText(1, null)).toEqual({ text: "Sin tope", title: "1 turno en esta franja, sin tope de cupo" });
    expect(occupancyText(3, null).title).toBe("3 turnos en esta franja, sin tope de cupo");
    expect(occupancyText(1, 3)).toEqual({ text: "1 de 3", title: "1 de 3 lugares ocupados" });
  });

  it("[MB2-AG12] «Por profesional» en el celular: sin scroll anidado (sin alto máximo), scroll horizontal y horas sticky", () => {
    const css = src("components/agenda/views/views.module.css");
    expect(css).not.toMatch(/\.columnsCard \{\s*max-height: calc/);
    expect(block(css, "@media (max-width: 767px) {\n  .columnsCard")).toMatch(/max-height: none;\s*height: auto !important;/);
    const m = block(css, "@media (max-width: 767px) {\n  .columnsScroll");
    expect(m).toMatch(/overflow-x: auto !important;/);
    // Candado de la columna a 44 tocables bajo 1024 (R-MB-13).
    const out = tier("components/agenda/views/views.module.css");
    expect(block(out, "@media (max-width:1023px)")).toMatch(/\.colLock \{[^}]*min-height: 44px;/);
  });

  it("[MB2-AG13] Semana angosta (R-MB-05): la hora del turno en el borde de la fila se esconde bajo 150 px de celda", () => {
    const css = src("components/agenda/views/views.module.css");
    expect(css).toMatch(/\.wkCell \{\s*container-type: inline-size;/);
    expect(block(css, "@container (max-width: 150px)")).toMatch(/\.wkHour\[data-on-row\] \{\s*display: none;/);
    const wk = src("components/agenda/views/week-grid-view.tsx");
    expect(wk).toContain("onRowStart={toARMinutes(b.scheduledFor) % slotMinutes === 0}");
    expect(wk).toMatch(/data-week-cell="lines"\s*className=\{styles\.wkCell\}/);
  });

  it("[MB2-AG14] barra angosta: candado solo con el ícono bajo 1100; bajo 860 fecha corta y «Nuevo turno» solo «+»", () => {
    const css = src("components/agenda/agenda-toolbar.module.css");
    expect(block(css, "@container agtb (max-width: 1099px)")).toMatch(/\.lockSlot \[data-lock-status\] > span \{\s*display: none;/);
    const narrow = block(css, "@container agtb (max-width: 859px)");
    expect(narrow).toMatch(/\.dateLong \{\s*display: none;/);
    expect(narrow).toMatch(/\.createBtn \{[^}]*font-size: 0;/);
    // Sin texto visible el botón conserva su nombre accesible.
    expect(toolbar()).toMatch(/<button class="[^"]*createBtn[^"]*" aria-label="Nuevo turno">/);
  });
});
