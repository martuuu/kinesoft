/**
 * [MB2-PAC] Pacientes y perfil del paciente en el celular y el tablet (plan §33, C-MB2-SCR + C-MB2-T «Pacientes en
 * cards»; R-MB-02, 06, 08, 16, 19, 24, 25; AUDIT `perfil-volver-listado-44`).
 *
 * Vitest en `node` (sin jsdom, como el resto de `tests/unit/render`): markup real por SSR y el CSS Module real. Las
 * reglas de tablet (`@media (--k-tablet)` / `(--k-tablet-down)`, E7) se pasan por el plugin real de PostCSS
 * (`scripts/postcss-ui-tier.cjs`, el primero de `postcss.config.js`): se afirma la salida que llega al navegador, con
 * la copia natural (768-1023) y la forzada (≥ 1024 con `html[data-ui-tier="tablet"]`). Las medidas en vivo (alto del
 * hero, overflow X a 360/390, cards a 768) las mide la verificación con Playwright de la sesión y el revisor ZB.
 *
 * Se mockean solo la red (server actions), el router y la caché de Next; los componentes son los reales.
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postcss from "postcss";
import { describe, it, expect, vi } from "vitest";
import React from "react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/pacientes",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});
vi.mock("@/lib/patients", () => ({
  setPatientArchived: vi.fn(),
  bulkArchivePatients: vi.fn(),
  sendPatientPortalInvite: vi.fn(),
  createPatient: vi.fn(),
  getPatientBookingsAll: vi.fn(),
}));
vi.mock("@/lib/bookings", () => ({ setBookingInsurerPaid: vi.fn(), setBookingCopagoPaid: vi.fn() }));
vi.mock("@/lib/plans-read", () => ({ getPatientPlans: vi.fn(), getPatientPlanBalances: vi.fn() }));
vi.mock("@/lib/clinical-notes-read", () => ({ getPatientClinicalSummary: vi.fn() }));

import { PatientsList } from "@/components/patients/patients-list";
import { PatientProfile, PatientAdminProfile } from "@/components/patients/patient-profile";
import { heroMetaLine, heroNextBookingText } from "@/components/patients/profile/hero";
import { PatientBreadcrumbs } from "@/components/patients/profile/breadcrumbs";
import { NewPatientModal } from "@/components/patients/new-patient-drawer";
import { ScrollFadeRow } from "@/components/patients/scroll-fade-row";
import { scrollFadeState } from "@/components/patients/scroll-fade";
import { tabsFadeState } from "@/components/patients/profile/tabs-bar";
import { AdvancedPatientFilters } from "@/components/patients/advanced-filters";
import { BulkSelectProvider } from "@/components/patients/bulk-select";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { ToastProvider } from "@/components/ui/toast";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { modulesFor } from "@/lib/tenant-modules";
import type { PatientAdminCore, PatientCore, PatientRow } from "@/lib/patients-types";

const ROOT = join(__dirname, "..", "..", "..");
const KINE = Array.from(
  modulesFor({ vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] }),
);
const raw = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");

const req = createRequire(import.meta.url);
const uiTier = req(req.resolve("./scripts/postcss-ui-tier.cjs", { paths: [ROOT] })) as postcss.PluginCreator<unknown>;
/** El CSS tal como sale del plugin de tier (lo que el build le entrega al css-loader), sin comentarios. */
function tiered(rel: string): string {
  return strip(postcss([uiTier()]).process(raw(rel), { from: join(ROOT, rel) }).css);
}

/** Cuerpo de cada bloque `@media <query>` (llaves balanceadas), juntos. */
function blocks(source: string, query: string): string {
  const out: string[] = [];
  let from = 0;
  for (;;) {
    const at = source.indexOf(`@media ${query}`, from);
    if (at < 0) break;
    const open = source.indexOf("{", at);
    let depth = 1;
    let i = open + 1;
    while (depth > 0 && i < source.length) {
      if (source[i] === "{") depth++;
      else if (source[i] === "}") depth--;
      i++;
    }
    out.push(source.slice(open + 1, i - 1));
    from = i;
  }
  return out.join("\n");
}
/** Lo que queda fuera de toda media query (escritorio). */
function outsideMedia(source: string): string {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const at = source.indexOf("@media", i);
    if (at < 0) return out + source.slice(i);
    out += source.slice(i, at);
    const open = source.indexOf("{", at);
    let depth = 1;
    let j = open + 1;
    while (depth > 0 && j < source.length) {
      if (source[j] === "{") depth++;
      else if (source[j] === "}") depth--;
      j++;
    }
    i = j;
  }
  return out;
}
/** Declaraciones de la primera regla cuyo selector (o lista de selectores) incluye `selector`. */
function rule(source: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`(?:^|[}\\s,])${esc}\\s*(?:,[^{}]*)?\\{([^}]*)\\}`, "m").exec(source);
  return m ? m[1].replace(/\s+/g, " ") : "";
}
const px = (decls: string, prop: string): number => {
  const m = new RegExp(`(?:^|;|\\s)${prop}:\\s*(\\d+(?:\\.\\d+)?)px`).exec(decls);
  if (!m) throw new Error(`falta ${prop} en «${decls}»`);
  return Number(m[1]);
};

const PHONE = "(max-width: 767px)";
const TABLET_NATURAL = "(min-width:768px) and (max-width:1023px)";
const TABLET_DOWN_NATURAL = "(max-width:1023px)";
const FORCED = "(min-width:1024px)";
const FORCED_PREFIX = ':where(html[data-ui-tier="tablet"]) ';

function wrap(node: ReactNode) {
  return renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>
        <TenantModulesProvider modules={KINE}>{node}</TenantModulesProvider>
      </ConfirmProvider>
    </ToastProvider>,
  );
}

/** Interactivos anidados (mismo detector que mb1d-pacientes / PF1-Z). */
function nestedInteractive(html: string): string[] {
  const found: string[] = [];
  const stack: string[] = [];
  const tagRe = /<(\/?)([a-z][a-z0-9-]*)([^>]*)>/g;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(html))) {
    const [, close, name, attrs] = m;
    const interactive =
      (name === "a" && /\shref=/.test(attrs)) ||
      name === "button" ||
      name === "select" ||
      name === "textarea" ||
      (name === "input" && !/type="hidden"/.test(attrs));
    if (close) {
      if ((name === "a" || name === "button") && stack.length && stack[stack.length - 1] === name) stack.pop();
      continue;
    }
    if (interactive && stack.length) found.push(`<${name}${attrs.slice(0, 60)}> dentro de <${stack[stack.length - 1]}>`);
    if (name === "button" || (name === "a" && /\shref=/.test(attrs))) stack.push(name);
  }
  return found;
}

function row(over: Partial<PatientRow> = {}): PatientRow {
  return {
    id: "p1",
    firstName: "Valentina",
    lastName: "Herrera",
    email: "valen@example.test",
    phone: "1158234410",
    documentId: "35482910",
    dateOfBirth: null,
    notes: null,
    createdAt: new Date("2026-01-01T12:00:00Z"),
    activeProgramTitle: null,
    sessionsTotal: 0,
    sessionsDone: 0,
    lastVisit: null,
    upcomingAt: new Date("2026-11-12T13:30:00Z"),
    obraSocial: "Galeno",
    access: "full",
    activePlans: [],
    ...over,
  } as PatientRow;
}

const CORE = {
  id: "pat_000000abcdef",
  tenantId: "t1",
  firstName: "Valentina",
  lastName: "Herrera",
  documentId: "35482910",
  dateOfBirth: new Date("1992-03-10T00:00:00Z"),
  phone: "1158234410",
  email: "valen.herrera@example.test",
  notes: null,
  diagnosisTitle: null,
  assignedPractitionerId: null,
  coverages: [{ id: "c1", insurer: "Galeno", planName: "220", memberId: null }],
  emergency: [],
  archivedAt: null,
  portalUserId: null,
  userId: null,
  createdAt: new Date("2026-01-01T12:00:00Z"),
  updatedAt: new Date("2026-09-01T12:00:00Z"),
} as unknown as PatientCore;

const NEXT = {
  bookingId: "b1",
  startsAt: "2026-11-12T13:30:00.000Z",
  serviceName: "Kinesiología",
  practitionerName: "Laura Pérez",
  durationMin: 45,
  locationName: null,
  telemedicineUrl: null,
};

function fullProfile(nextBooking: typeof NEXT | null = NEXT) {
  return wrap(
    <PatientProfile
      patientCore={CORE}
      recentBookings={[]}
      billableCount={0}
      capabilities={["plans.manage", "clinical.read", "clinical.write"] as never}
      role="OWNER"
      initialPlans={[]}
      initialTab="resumen"
      nextBooking={nextBooking}
    />,
  );
}

const ADMIN: PatientAdminCore = {
  id: "pat_admin",
  firstName: "Valentina",
  lastName: "Herrera",
  documentId: "35482910",
  email: "valentina.herrera.una.direccion.muy.larga@example.test",
  phone: "1158234410",
  dateOfBirth: new Date("1992-03-10T00:00:00Z"),
  coverage: { insurer: "Galeno", insurerId: null, planName: "220", payerPlanId: null, memberId: "123456789012", copagoCents: null },
  emergency: [],
  assignedPractitionerName: "Laura Pérez",
  nextBookingAt: new Date("2026-11-12T13:30:00Z"),
  updatedAt: new Date("2026-09-01T12:00:00Z"),
  selfCreatedAt: null, addressLine: null, addressUnit: null, addressCity: null, addressProvinceCode: null, addressPostalCode: null,
  // BC1 (INT-W3): campos de M30 y del archivo, obligatorios en `PatientAdminCore`.
  sex: null,
  otherPhones: [],
  otherEmails: [],
  archivedAt: null,
  archivedReason: null,
  officeNoteView: null,
  access: "admin",
};

function adminProfile(canBook = true, caps: string[] = ["patients.editAdmin"]) {
  return wrap(
    <PatientAdminProfile
      patient={ADMIN}
      initialBookings={{ rows: [], hasMore: false, nextCursor: null } as never}
      canBook={canBook}
      capabilities={caps as never}
    />,
  );
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────

describe("[MB2-PAC] Pacientes en cards en tablet (C-MB2-T, R-MB-02 A)", () => {
  const OUT = tiered("components/patients/patients-directory.module.css");

  it("[MB2-PAC1] a 768-1023 y en tablet forzado ≥ 1024 la tabla pasa a cards; el escritorio normal sigue con tabla", () => {
    const natural = blocks(OUT, TABLET_NATURAL);
    expect(rule(natural, ".head")).toMatch(/display: none/);
    const card = rule(natural, ".row");
    // La card pisa las columnas inline de la tabla (`patientsGridColumns`): solo `!important` le gana a un inline.
    expect(card).toMatch(/grid-template-columns: minmax\(0, 1\.2fr\) minmax\(0, 1fr\) auto auto !important/);
    expect(card).toMatch(/grid-template-areas: "name pros state actions" "name meta meta meta"/);
    expect(rule(natural, ".cellName")).toMatch(/grid-area: name/);
    expect(rule(natural, ".rowMenuBtn")).toMatch(/min-height: 44px/);

    // Copia forzada: ≥ 1024 solo con el atributo en <html> (mismo layout que el natural).
    const forced = blocks(OUT, FORCED);
    expect(rule(forced, `${FORCED_PREFIX}.head`)).toMatch(/display: none/);
    expect(rule(forced, `${FORCED_PREFIX}.row`)).toBe(card);

    // Escritorio sin el atributo: la cabecera de la tabla se ve y nada fuera de media query la esconde.
    const desk = outsideMedia(OUT);
    expect(rule(desk, ".head")).not.toMatch(/display: none/);
    expect(rule(desk, ".row")).toMatch(/display: grid/);
  });

  it("[MB2-PAC1b] la fila tiene las clases de las áreas de la card (celdas de la tabla, una sola vez en el DOM)", () => {
    const html = wrap(
      <BulkSelectProvider>
        <PatientsList rows={[row()]} archived={false} practitionerNames={{}} />
      </BulkSelectProvider>,
    );
    for (const c of ["cellName", "cellPros", "cellState", "cellActions", "cellInsurer", "cellNext"]) {
      expect(html.match(new RegExp(`class="[^"]*_${c}_`, "g"))?.length ?? 0).toBe(1);
    }
    expect(nestedInteractive(html)).toEqual([]);
  });

  it("[MB2-PAC1c] celular y tablet: el nombre (la fila se toca por ahí) y «Filtros avanzados» llegan a 44", () => {
    const down = blocks(OUT, TABLET_DOWN_NATURAL);
    expect(rule(down, ".nameLink")).toMatch(/min-height: 44px/);
    expect(down).toMatch(/\.filtersToggle,\s*\.filtersForm :where\(input:not\(\[type="hidden"\]\), select, button, a\)\s*\{\s*min-height: 44px/);
    const html = wrap(<AdvancedPatientFilters conditions={[]} preservedParams={{}} current={{ ageMin: "20" }} clinicalRead />);
    expect(html).toMatch(/<button type="button" aria-expanded="true" class="[^"]*filtersToggle/);
    expect(html).toMatch(/<form[^>]*class="[^"]*filtersForm/);
  });

  it("[MB2-PAC1d] la fila de orden lleva fade de borde según el overflow real (no corta «Más recient…» sin pista)", () => {
    const html = renderToStaticMarkup(
      <ScrollFadeRow className="x">
        <a href="/pacientes?sort=recent">Más recientes</a>
      </ScrollFadeRow>,
    );
    // SSR sin fade (no se sabe el ancho): lo prende el efecto. Es solo máscara: no mueve layout.
    expect(html).toBe('<div class="x" data-testid="patients-sort-row"><a href="/pacientes?sort=recent">Más recientes</a></div>');
    const css = strip(raw("components/patients/patients-directory.module.css"));
    expect(css).toMatch(/\.sortRow\[data-fade-end\]\s*\{[^}]*mask-image:\s*linear-gradient/);
    expect(css).toMatch(/\.sortRow\[data-fade-start\]\s*\{[^}]*mask-image:\s*linear-gradient/);
    expect(scrollFadeState({ scrollLeft: 0, clientWidth: 360, scrollWidth: 700 })).toEqual({ start: false, end: true });
    expect(scrollFadeState({ scrollLeft: 340, clientWidth: 360, scrollWidth: 700 })).toEqual({ start: true, end: false });
    // Las pestañas del perfil usan la misma cuenta (una sola fuente).
    expect(tabsFadeState).toBe(scrollFadeState);
    expect(raw("app/(app)/pacientes/page.tsx")).toMatch(/<ScrollFadeRow\s+className=\{directory\.sortRow\}/);
  });

  it("[MB2-PAC1e] FAB «Nuevo paciente»: `main` reserva su franja (no tapa «Próx. turno» de la última card, R-MB-08)", () => {
    const g = strip(raw("app/globals.css"));
    expect(g).toMatch(/\.k-app main:has\(\.k-fab\)\s*\{\s*padding-bottom:\s*calc\(8px \+ var\(--k-bottom-nav-h, 0px\) \+ 72px\)/);
  });
});

describe("[MB2-PAC] perfil: hero compacto en el celular (C-MB2-SCR, R-MB-16)", () => {
  const HERO = strip(raw("components/patients/profile/hero.module.css"));
  const phone = blocks(HERO, PHONE);

  it("[MB2-PAC2] estructura: grilla de una columna de texto `minmax(0, 1fr)` y alto ≤ 200 por construcción", () => {
    const hero = rule(phone, ".hero");
    expect(hero).toMatch(/display: grid/);
    expect(hero).toMatch(/grid-template-columns: 48px minmax\(0, 1fr\) auto auto/);
    // Alto = padding + fila del avatar (48) + próximo turno (44) + fila de contacto (44) + 2 gaps.
    const pad = px(hero, "padding");
    const gap = px(hero, "gap");
    const avatar = px(rule(phone, ".avatar > span"), "height");
    const next = px(rule(phone, ".next"), "min-height");
    const contact = px(rule(phone, ".phoneTrigger"), "height");
    const more = px(rule(phone, ".moreToggle"), "height");
    expect(avatar).toBe(48);
    expect(contact).toBe(44);
    expect(more).toBe(44);
    expect(rule(phone, ".actionRow > a")).toMatch(/grid-column: 4/);
    expect(2 * pad + avatar + next + Math.max(contact, more) + 2 * gap).toBeLessThanOrEqual(200);
    // Lo que no entra en 200 sale del hero del celular: rótulos, HC/planes, cobertura/profesional como dato, «Última
    // actualización», el número y el email en texto, y las acciones secundarias (detrás de «⋯»).
    expect(phone).toMatch(/\.badges,\s*\.factSecondary,\s*\.factLabel,\s*\.factEmpty,\s*\.updated,\s*\.emailText,\s*\.phoneNumber,\s*\.turnoLong\s*\{\s*display: none/);
    expect(rule(phone, ".secondary")).toMatch(/display: none/);
    expect(rule(phone, ".secondary[data-open]")).toMatch(/display: grid/);
    // Sin desborde horizontal: el texto se achica, el nombre parte, la meta corta en 2 líneas.
    expect(rule(phone, ".nameRow")).toMatch(/min-width: 0/);
    expect(rule(phone, ".name")).toMatch(/overflow-wrap: anywhere/);
    expect(rule(phone, ".meta")).toMatch(/-webkit-line-clamp: 2/);
    // Escritorio igual que antes (los valores inline de siempre, ahora por clase).
    const desk = outsideMedia(HERO);
    expect(rule(desk, ".hero")).toMatch(/padding: 18px; display: flex; align-items: center; gap: 18px; flex-wrap: wrap/);
    expect(rule(desk, ".next")).toMatch(/display: none/);
    expect(rule(desk, ".moreToggle")).toMatch(/display: none/);
    expect(rule(desk, ".secondary")).toMatch(/display: contents/);
  });

  it("[MB2-PAC2b] markup: próximo turno (link de 44 a la agenda de ese día), contacto 44, «⋯» como disclosure, sin inline de layout", () => {
    const html = fullProfile();
    const hero = /<div class="[^"]*_hero_[^"]*"[^>]*data-testid="patient-hero"[^>]*>/.exec(html);
    expect(hero).not.toBeNull();
    // El layout ya no va inline (un inline no se pisa desde la media query del celular).
    expect(hero![0]).not.toMatch(/display:flex|flex-wrap|padding:18px/);
    expect(html).toMatch(/<a href="\/agenda\?date=2026-11-12" class="[^"]*_next_[^"]*" data-testid="hero-next-booking">/);
    expect(html).toContain("Próximo: <b>");
    expect(html).toContain("Kinesiología · Laura Pérez");
    // Contacto: el teléfono es el MISMO botón del menú (una vez), con su clase de ícono; el email, `mailto:`.
    expect(html.match(/data-testid="patient-phone-action"/g)).toHaveLength(1);
    expect(html).toMatch(/class="[^"]*_trigger_[^"]* [^"]*_phoneTrigger_/);
    expect(html).toMatch(/<a href="mailto:valen\.herrera@example\.test" class="[^"]*_emailLink_[^"]*" aria-label="Escribir a valen\.herrera@example\.test">/);
    // «⋯»: botón con `aria-expanded` y `aria-controls` que apunta al contenedor de las secundarias (cerrado en el SSR).
    const toggle = /<button type="button" class="[^"]*_moreToggle_[^"]*" aria-expanded="false" aria-controls="([^"]+)" aria-label="Más acciones del paciente">/.exec(html);
    expect(toggle).not.toBeNull();
    expect(html).toContain(`<div id="${toggle![1]}" class="`);
    // Cada acción una sola vez (el CSS decide dónde se ve: el server no conoce el ancho).
    // («Compartir con un profesional» no se pinta sin otros profesionales en el consultorio: a lo sumo una vez.)
    // HF-ARC (29-nov, pedido de Martin): el botón «Archivar» del hero pasa a decir «Eliminar paciente» (sigue archivando).
    for (const label of ["Enviar al portal", ">Editar<", ">Eliminar paciente<"]) {
      expect(html.split(label).length - 1).toBe(1);
    }
    expect(html.split("Compartir con un profesional").length - 1).toBeLessThanOrEqual(1);
    expect(html).toMatch(/_turnoLong_[^"]*">Agregar turno<\/span><span class="[^"]*_turnoShort_[^"]*">Turno<\/span>/);
    // Cobertura en la línea del nombre (celular); el dato «Cobertura» sigue para escritorio.
    expect(html).toMatch(/_metaCoverage_[^"]*"> · (<!-- -->)?Galeno 220<\/span>/);
    expect(nestedInteractive(html)).toEqual([]);
  });

  it("[MB2-PAC2c] sin próximo turno la fila no existe; sin email ni teléfono, el dato sale del hero del celular", () => {
    const html = wrap(
      <PatientProfile
        patientCore={{ ...CORE, email: null, phone: null } as PatientCore}
        recentBookings={[]}
        billableCount={0}
        capabilities={["clinical.read"] as never}
        role="OWNER"
        initialPlans={[]}
        initialTab="resumen"
      />,
    );
    expect(html).not.toContain('data-testid="hero-next-booking"');
    expect(html.match(/class="[^"]*_factEmpty_/g)).toHaveLength(2);
  });

  it("[MB2-PAC2d] perfil administrativo (Secretaria): mismo hero compacto, «Editar datos» detrás de «⋯», 0 anidados", () => {
    const html = adminProfile();
    expect(html).toMatch(/data-testid="patient-hero"/);
    expect(html).toMatch(/<a href="\/agenda\?date=2026-11-12" class="[^"]*_next_/);
    expect(html).toMatch(/_moreToggle_[^"]*" aria-expanded="false"/);
    expect(html.split("Editar datos").length - 1).toBe(1);
    expect(nestedInteractive(html)).toEqual([]);
    // Facturación (sin agenda ni edición): sin acciones, sin «⋯».
    const billing = adminProfile(false, []);
    expect(billing).not.toContain("_moreToggle_");
    expect(billing).not.toContain("Agregar turno");
  });

  it("[MB2-PAC2e] el menú del teléfono abierto sube el hero sobre las pestañas sticky (y solo entonces)", () => {
    // ZB-1 (BC2): la regla salió de la media query del celular (vale en todo ancho, ver [HCR-ZB1]).
    expect(outsideMedia(HERO)).toMatch(/\.hero:has\(\[aria-expanded="true"\]:not\(\.moreToggle\)\)\s*\{\s*position: relative;\s*z-index: 16/);
  });

  it("[HCR-ZB1] la regla que sube el hero vale en todo ancho (el panel de «Compartir…» no queda tapado a ≥ 768)", () => {
    // Fuera de toda media query, y ninguna media query la pisa con otro z-index.
    expect(outsideMedia(HERO)).toMatch(/\.hero:has\(\[aria-expanded="true"\]:not\(\.moreToggle\)\)\s*\{\s*position: relative;\s*z-index: 16/);
    expect(blocks(HERO, PHONE)).not.toMatch(/\.hero:has/);
  });

  it("[HCR-ZB2] a 390 el ancho completo pega solo en las acciones del hero, no en los botones del panel de adentro", () => {
    expect(phone).not.toMatch(/\.secondary\[data-open\] button\s*[{,]/);
    expect(phone).toMatch(/\.secondary\[data-open\] > button,\s*\.secondary\[data-open\] > div > button\s*\{[^}]*width: 100%/);
  });

  it("[MB2-PAC2g] tablet (768-1023 y forzado): acciones, chips y teléfono del hero a 44 (D-MB2-17); el celular gana a `.trigger`", () => {
    const OUT = tiered("components/patients/profile/hero.module.css");
    const natural = blocks(OUT, TABLET_NATURAL);
    expect(natural).toMatch(/\.action,\s*\.chip\s*\{\s*min-height: 44px/);
    expect(rule(natural, ".facts .phoneTrigger")).toMatch(/min-height: 44px/);
    expect(blocks(OUT, FORCED)).toMatch(/:where\(html\[data-ui-tier="tablet"\]\) \.action/);
    // En el celular la caja de 44 va con `.facts` delante (pesa más que `.trigger` de contact-actions.module.css).
    expect(phone).toMatch(/\.facts \.phoneTrigger,\s*\.facts \.emailLink\s*\{[^}]*width: 44px;\s*height: 44px/);
  });

  it("[MB2-PAC2f] textos puros del hero: meta y próximo turno en hora AR", () => {
    expect(heroMetaLine(34, "35482910")).toBe("34 años · DNI 35482910");
    expect(heroMetaLine(null, "35482910")).toBe("DNI 35482910");
    expect(heroMetaLine(34, null)).toBe("34 años");
    expect(heroMetaLine(null, null)).toBe("");
    // 13:30 UTC = 10:30 AR (en TZ=UTC el host no lo corre).
    const t = heroNextBookingText({ startsAt: "2026-11-12T13:30:00.000Z", serviceName: "Kinesiología", practitionerName: "" });
    expect(t.when).toMatch(/12 nov.*10:30/);
    expect(t.rest).toBe("Kinesiología");
  });
});

describe("[MB2-PAC] perfil: pestañas sticky con scroll y fade (C-MB2-SCR)", () => {
  it("[MB2-PAC3] sticky en tablet hacia abajo (top 0) y en el celular debajo de la barra móvil (top 72), z por debajo de 20", () => {
    const OUT = tiered("components/patients/profile/tabs-bar.module.css");
    const down = rule(blocks(OUT, TABLET_DOWN_NATURAL), ".tabs");
    expect(down).toMatch(/position: sticky; top: 0; z-index: 15/);
    expect(rule(blocks(OUT, FORCED), `${FORCED_PREFIX}.tabs`)).toMatch(/position: sticky/);
    expect(rule(blocks(OUT, "(max-width: 767px)").replace(/\.tab \{[^}]*\}/, ""), ".tabs")).toMatch(/top: 72px/);
    // Escritorio sin sticky.
    expect(outsideMedia(OUT)).not.toMatch(/sticky/);
    // El scroll horizontal y el fade de MB-1d siguen.
    expect(rule(outsideMedia(OUT), ".tabs")).toMatch(/overscroll-behavior-x: contain/);
  });
});

describe("[MB2-PAC] una columna bajo 480 (R-MB-06: overflow de 385 px en «Datos administrativos»)", () => {
  it("[MB2-PAC4] `Grid2` = 2 × minmax(0, 1fr) y una sola columna < 480; ningún `1fr 1fr` inline en el perfil", () => {
    const css = strip(raw("components/patients/profile/ui.module.css"));
    expect(rule(css, ".grid2")).toMatch(/grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
    expect(rule(blocks(css, "(max-width: 479px)"), ".grid2")).toMatch(/grid-template-columns: minmax\(0, 1fr\)/);
    expect(rule(css, ".grid2 > *")).toMatch(/min-width: 0; overflow-wrap: anywhere/);
    const html = adminProfile();
    expect(html).not.toMatch(/grid-template-columns:1fr 1fr/);
    // «Datos»: Contacto/Cobertura y sus pares, todos por la clase.
    expect(html.match(/class="[^"]*_grid2_/g)!.length).toBeGreaterThanOrEqual(4);
    for (const f of ["components/patients/profile/ui.tsx", "components/patients/profile/views/antecedentes-view.tsx"]) {
      expect(raw(f)).not.toContain('"1fr 1fr"');
    }
  });
});

describe("[MB2-PAC] drawer «Nuevo paciente» (R-MB-25)", () => {
  it("[MB2-PAC5] encabezado con título y pie fijo (`data-drawer-footer`) con «Crear paciente» primero", () => {
    const html = wrap(<NewPatientModal insurers={[]} onClose={() => {}} />);
    expect(html).toMatch(/<div class="k-drawer-head" data-titled="">[\s\S]*?<h2 class="k-display k-drawer-title">Cargar paciente<\/h2>/);
    const foot = /<div class="([^"]*_footer_[^"]*)" data-drawer-footer="">([\s\S]*?)<\/div>/.exec(html);
    expect(foot).not.toBeNull();
    expect(foot![2]).toMatch(/^<button [^>]*type="submit"[^>]*>Crear paciente<\/button><button [^>]*type="button"[^>]*>Cancelar<\/button>$/);
    // Un solo «Crear paciente» (no queda la fila vieja al final del formulario).
    expect(html.split("Crear paciente").length - 1).toBe(1);
    const css = strip(raw("components/patients/new-patient-drawer.module.css"));
    expect(rule(css, ".footer")).toMatch(/position: sticky; bottom: -22px/);
    expect(rule(css, ".footer")).toMatch(/flex-direction: row-reverse/);
    expect(rule(blocks(css, "(max-width: 639px)"), ".footer")).toMatch(/grid-template-columns: minmax\(0, 1fr\)/);
  });
});

describe("[MB2-PAC] «← Volver» y migas a 44 (R-MB-19, `perfil-volver-listado-44`)", () => {
  it("[MB2-PAC6] los dos links llevan clase (sin inline) y en tablet hacia abajo miden 44 de alto", () => {
    const html = renderToStaticMarkup(<PatientBreadcrumbs name="Valentina Herrera" />);
    expect(html).toMatch(/<a class="[^"]*_crumb_[^"]*" href="\/pacientes">Pacientes<\/a>/);
    expect(html).toMatch(/<a class="[^"]*_back_[^"]*" href="\/pacientes">← Volver<\/a>/);
    expect(html).not.toMatch(/<a[^>]*style=/);
    const OUT = tiered("components/patients/profile/breadcrumbs.module.css");
    const down = blocks(OUT, TABLET_DOWN_NATURAL);
    expect(rule(down, ".crumb")).toMatch(/min-height: 44px/);
    expect(down).toMatch(/\.crumb,\s*\.back\s*\{[^}]*min-height: 44px/);
    expect(blocks(OUT, FORCED)).toMatch(/:where\(html\[data-ui-tier="tablet"\]\) \.back\s*\{[^}]*min-height: 44px/);
    // Escritorio igual que antes.
    expect(rule(outsideMedia(OUT), ".back")).toMatch(/padding: 6px 12px/);
    const page = raw("app/(app)/pacientes/[id]/page.tsx");
    expect(page).not.toMatch(/function Breadcrumbs/);
    expect(page.match(/<PatientBreadcrumbs name=/g)).toHaveLength(3);
  });
});

void React;
