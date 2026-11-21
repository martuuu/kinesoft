import { createRequire } from "node:module";
import path from "node:path";
import { readFileSync } from "node:fs";
import postcss from "postcss";
import { describe, it, expect, vi, beforeAll } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [MB2-CFG] (§33 §4, R-MB-20/21 + `mbz-tap-backlog-44` en Configuración + handoff PWA → CFG): Configuración en el
 * celular y en tablet (768-1023 natural, ≥ 1024 forzado con `html[data-ui-tier="tablet"]`).
 *
 * - Las áreas tocables de 44 las decide el CSS (`configuracion.module.css`): se lee el CSS REAL pasado por el plugin
 *   REAL (`scripts/postcss-ui-tier.cjs`), como `mb2-chrome.test.tsx`, y se afirma que la regla sale en las DOS copias
 *   (teléfono/tablet natural y la forzada).
 * - Lo demás es markup de los componentes REALES (`MiAgendaPanel`, `ServicesEditor`, `ExceptionsEditor`,
 *   `AvisosPanel`, `GeneralPanel` no: su grilla se lee del código porque montar General pide medio consultorio).
 * Las medidas en vivo (360/390/768/1024×695 forzado, Titular y Profesional) las toma la sesión con Playwright ad hoc.
 */
const { dynamicLoads } = vi.hoisted(() => ({ dynamicLoads: [] as Promise<unknown>[] }));
vi.mock("next/dynamic", () => ({
  default: (loader: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
    let Loaded: React.ComponentType<Record<string, unknown>> | null = null;
    dynamicLoads.push(loader().then((C) => (Loaded = C)));
    return function DynamicMock(props: Record<string, unknown>) {
      return Loaded ? <Loaded {...props} /> : null;
    };
  },
}));
beforeAll(async () => {
  let n = -1;
  while (n !== dynamicLoads.length) {
    n = dynamicLoads.length;
    await Promise.all(dynamicLoads);
  }
});
vi.mock("next/navigation", () => ({
  usePathname: () => "/configuracion",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});
vi.mock("@/lib/practitioner-self-settings", () => ({
  setOwnLeadContact: async () => ({ ok: true, data: { contactWhatsapp: null, show: false } }),
  setOwnBookingNotifications: async () => ({ ok: true, data: { email: false, push: false } }),
  setPractitionerPublicLead: async () => ({ ok: true, data: { publicMinLeadMinutes: null } }),
  hidePractitionerLeadContact: async () => ({ ok: true, data: { show: false } }),
  setOwnShowPublicPrice: async () => ({ ok: true, data: undefined }),
  setOwnInsuredContact: async () => ({ ok: true, data: { showContactForInsured: false } }),
}));
vi.mock("@/lib/web-push-actions", () => ({
  savePushSubscription: async () => ({ ok: true, data: { deviceId: "d" } }),
  deletePushSubscription: async () => ({ ok: true, data: { removed: true } }),
  deleteMyPushDevice: async () => ({ ok: true, data: { removed: true } }),
  listMyPushDevices: async () => ({ ok: true, data: [] }),
  sendTestPush: async () => ({ ok: true, data: { sent: 1, removed: 0, failed: 0 } }),
}));
vi.mock("@/lib/practitioner-public", () => ({ setPractitionerPublicBooking: async () => ({ ok: true, data: undefined }) }));
vi.mock("@/lib/preferences", () => ({
  updateUserPreferences: async () => ({ ok: true, data: undefined }),
  updateNotificationPrefs: async () => ({ ok: true, data: undefined }),
}));
// La entrada real no pinta nada en el server (recién en el cliente sabe si la app está instalada, C-MB2-INSTALL): acá
// importa DÓNDE la monta Avisos y con qué variante.
vi.mock("@/components/layout/install-entry", () => ({
  InstallEntry: ({ variant }: { variant: string }) => <div data-install-entry-stub={variant} />,
}));

import { MiAgendaPanel } from "@/components/configuracion/panels/mi-agenda-panel";
import { AvisosPanel } from "@/components/configuracion/panels/avisos-panel";
import { ServicesEditor } from "@/components/configuracion/panels/practitioners/services-editor";
import { ExceptionsEditor } from "@/components/configuracion/panels/practitioners/exceptions-editor";
import { MI_AGENDA_COPY } from "@/components/configuracion/panels/mi-agenda-logic";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { TweaksProvider } from "@/components/layout/tweaks-context";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { DEFAULT_NOTIFICATION_PREFS, PUSH_EVENT_KEYS } from "@/lib/notification-prefs";
import { modulesFor } from "@/lib/tenant-modules";
import type { ConfiguracionAvisosData, ConfiguracionMiAgendaData } from "@/lib/configuracion-page-loader";

const ROOT = path.resolve(__dirname, "../../..");
const src = (f: string) => readFileSync(path.join(ROOT, f), "utf8");
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const CSS_FILE = "components/configuracion/configuracion.module.css";
const uiTier = createRequire(import.meta.url)(
  createRequire(import.meta.url).resolve("./scripts/postcss-ui-tier.cjs", { paths: [ROOT] })
) as postcss.PluginCreator<unknown>;
const OUT = strip(postcss([uiTier()]).process(src(CSS_FILE), { from: path.join(ROOT, CSS_FILE) }).css);

/** Cuerpos (concatenados) de todos los `@media <query> { … }`, con llaves anidadas. */
function blocks(css: string, query: string): string {
  const esc = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const out: string[] = [];
  for (const b of css.matchAll(new RegExp(`@media ${esc}\\s*\\{`, "g"))) {
    let depth = 0;
    const start = b.index! + b[0].length - 1;
    for (let i = start; i < css.length; i++) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}" && --depth === 0) {
        out.push(css.slice(start + 1, i));
        break;
      }
    }
  }
  return out.join("\n");
}
// Las dos copias que arma el plugin para `(--k-tablet-down)`: < 1024 (teléfono y tablet natural) y ≥ 1024 forzado.
const NATURAL = blocks(OUT, "(max-width:1023px)");
const FORCED = blocks(OUT, "(min-width:1024px)");
const FORCED_PREFIX = ':where(html[data-ui-tier="tablet"]) ';
const decl = (css: string, selector: string): string => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Todas las reglas cuyo selector (o uno de su lista) es `selector`, concatenadas.
  const re = new RegExp(`(?:^|[}\\s,])${esc}\\s*(?:,[^{]*)?\\{([^}]*)\\}`, "g");
  return Array.from(css.matchAll(re), (m) => m[1]).join("\n");
};
const both = (selector: string) => [decl(NATURAL, selector), decl(FORCED, FORCED_PREFIX + selector)];

const KINE = Array.from(
  modulesFor({ vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: true, moduleGrants: [], moduleRevokes: [] })
);
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const VAPID = "B" + "A".repeat(86);

const DATA: ConfiguracionMiAgendaData = {
  practitionerId: "pr_1",
  name: "Ana Gómez",
  publicBookingEnabled: true,
  tenantPublicBookingEnabled: true,
  publicMinLeadMinutes: 180,
  tenantPublicMinLeadMinutes: 60,
  contactWhatsapp: "+5491123456789",
  showContactInLeadWindow: false,
  contactConsentAt: null,
  notifyBookingEmail: true,
  notifyBookingPush: false,
  ownPublicBookingEnabled: true,
  showPublicPrice: true,
  showContactForInsured: false,
  tenantSlug: "tmp",
  bookingUrl: "/c/tmp/booking?pro=pr_1",
  license: { license: null, updatedAt: null },
  photo: { url: null, showPublic: false },
};
const AVISOS: ConfiguracionAvisosData = {
  prefs: DEFAULT_NOTIFICATION_PREFS,
  events: [...PUSH_EVENT_KEYS],
  patientNewScope: "mine",
  onlineBooking: { email: true, push: false },
  pushConfigured: true,
  vapidPublicKey: VAPID,
};
const CATALOG = { locations: [], rooms: [] };

function wrap(node: React.ReactNode) {
  return renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>
        <TenantModulesProvider modules={KINE} vertical="KINESIOLOGY">
          <TweaksProvider>{node}</TweaksProvider>
        </TenantModulesProvider>
      </ConfirmProvider>
    </ToastProvider>
  );
}

describe("[MB2-CFG] áreas tocables de 44 en teléfono y tablet (CSS real por el plugin real)", () => {
  it("[MB2-CFG1] botones, selects e inputs de la página llegan a 44 también en tablet, y le ganan al inline", () => {
    // [MB2-ZF2] fila 52: el selector excluye las cards de 64 de Profesionales (su `minHeight: 64` inline).
    for (const body of both('.page button:not([role="switch"]):not([role="radio"]):not([style*="min-height:64px"]):not([style*="min-height: 64px"])')) {
      expect(body).toMatch(/min-height:\s*44px\s*!important/);
      expect(body).toMatch(/min-width:\s*44px\s*!important/);
    }
    for (const body of both(".page select")) expect(body).toMatch(/min-height:\s*44px\s*!important/);
    for (const body of both(".page a:global(.k-btn)")) expect(body).toMatch(/min-height:\s*44px\s*!important/);
  });

  it("[MB2-CFG2] el radio nativo (13×13) pasa a una caja de 44 que se ve de 20 (margen negativo) en las dos copias", () => {
    for (const body of both('.page input[type="radio"]')) {
      expect(body).toMatch(/appearance:\s*none/);
      expect(body).toMatch(/width:\s*44px/);
      expect(body).toMatch(/height:\s*44px/);
      expect(body).toMatch(/margin:\s*-12px\s*!important/);
    }
  });

  it("[MB2-CFG3] el segmentado de avisos y el switch chico de Servicios suman área tocable en tablet", () => {
    for (const body of both('.page [role="radiogroup"] > button[role="radio"]::before')) {
      expect(body).toMatch(/position:\s*absolute/);
      expect(body).toMatch(/inset:\s*-8px 0 -4px/);
    }
    for (const body of both(".page :global(.pse-switch)::before")) expect(body).toMatch(/inset:\s*-11px -3px/);
  });

  it("[MB2-CFG4] General a 360: la grilla no se estira por el select más largo (overflow de 14 px)", () => {
    const panel = src("components/configuracion/panels/general-panel.tsx");
    expect(panel).not.toMatch(/gridTemplateColumns: "1fr"/);
    expect(panel).toMatch(/gridTemplateColumns: "minmax\(0, 1fr\)"/);
    expect(decl(strip(src(CSS_FILE)), ".select")).toMatch(/max-width:\s*100%/);
  });
});

describe("[MB2-CFG] Mi agenda más corta y sin targets chicos", () => {
  const html = wrap(<MiAgendaPanel data={DATA} agendaCatalog={CATALOG} clinicName="TMP" />);

  it("[MB2-CFG5] los editores no repiten la intro de la sección (servicios y excepciones)", () => {
    const t = text(html);
    expect(t).toContain(MI_AGENDA_COPY.servicesIntro);
    expect(t).not.toContain("Elegí qué servicios atendés");
    expect(t).toContain("Si dejás el precio vacío, se usa el del consultorio. Cada fila se guarda por separado.");
    expect(t).toContain(MI_AGENDA_COPY.exceptionsIntro);
    expect(t).not.toContain("Días puntuales en que Ana Gómez");
    // En Profesionales (otro profesional, sin la sección de Mi agenda) la intro sigue.
    const pro = wrap(<ExceptionsEditor practitionerId="pr_2" practitionerName="Leo Paz" locations={[]} rooms={[]} />);
    expect(text(pro)).toContain("Días puntuales en que Leo Paz");
    const svc = wrap(<ServicesEditor practitionerId="pr_2" practitionerName="Leo Paz" />);
    expect(text(svc)).toContain("Qué servicios ofrece Leo Paz");
  });

  it("[MB2-CFG6] las flechas del mes y «Hoy» de Excepciones miden 44 (el inline de 32/36 ya no manda)", () => {
    for (const label of ["Mes anterior", "Mes siguiente"]) {
      const tag = html.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`))?.[0] ?? "";
      expect(tag).toMatch(/width:44px/);
      expect(tag).toMatch(/height:44px/);
      expect(tag).toMatch(/min-height:44px/);
    }
  });

  // GA SET-2F (C-SET7): la línea «Avisos» del pie se fue (Avisos es vecina en la barra); el link de texto que queda en
  // Mi agenda es el índice de secciones, y se le pide lo mismo.
  it("[MB2-CFG7] los links del índice de Mi agenda son un target de 44 (antes 17 px la línea «Avisos»)", () => {
    const a = html.match(/<a[^>]*data-mi-agenda-index-link="servicios"[^>]*>/)?.[0] ?? "";
    expect(a).toMatch(/display:inline-flex/);
    expect(a).toMatch(/min-height:44px/);
  });

  it("[MB2-CFG8] «Copiar» y «Compartir por WhatsApp» entran en una fila: «Compartir por» se pliega en el celular", () => {
    const a = html.match(/<a[^>]*wa\.me[^>]*>[\s\S]*?<\/a>/)?.[0] ?? "";
    expect(a).toMatch(/aria-label="Compartir por WhatsApp"/);
    expect(a).toMatch(/<span class="[^"]*shareLong[^"]*">Compartir por <\/span>WhatsApp/);
  });

  it("[MB2-CFG9] «Duración» de Servicios no lleva el min-width inline de 132 (a 360 quedaba cortado)", () => {
    const svcSrc = src("components/configuracion/panels/practitioners/services-editor.tsx");
    expect(svcSrc).not.toMatch(/style=\{\{ minWidth: 132 \}\}/);
    expect(svcSrc).toMatch(/\.pse \.pse-scroll\[data-scope="self"\] \.pse-dur-cell \{ grid-column: 1 \/ -1; \}/);
  });
});

describe("[MB2-CFG] Avisos › «Instalar la app» (handoff PWA → CFG, C-MB2-INSTALL)", () => {
  it("[MB2-CFG10] monta `InstallEntry variant=\"settings\"` después de «Dispositivos»", () => {
    const html = wrap(<AvisosPanel data={AVISOS} />);
    const entry = html.indexOf('data-install-entry-stub="settings"');
    expect(entry).toBeGreaterThan(-1);
    expect(entry).toBeGreaterThan(html.indexOf('data-avisos-section="dispositivos"'));
    expect(entry).toBeLessThan(html.indexOf('data-avisos-section="eventos"'));
  });
});
