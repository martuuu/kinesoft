import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";

/**
 * GA SET-2A (corrida 7, ola 2; D-SET-11, §2.4 `avisos.sala`, C-SET6, C-SET10.4) · «Avisos de la sala de espera» es la
 * sección `#sala` de Configuración › Avisos (su único hogar), para quien atiende (la llegada) y para quien opera la
 * agenda de todos (el llamado). En el menú «Vista» de la agenda quedó el estado con un enlace, sin controles, y la
 * constante del enlace no importa nada (/agenda está en el borde del presupuesto).
 *
 * Símbolos REALES: `AvisosPanel`, `SalaAlertsSection`, `AvisosMenuSection`, `salaAlertsStatus`, `SALA_ALERTS_HREF`,
 * `configTabHref` y el helper de hogar único. Se mockean el contexto de avisos (`useAlertPrefs`, el provider real lo
 * cubre `arrival-alerts.test.tsx`) y las actions.
 */
const { alertPrefs } = vi.hoisted(() => ({
  alertPrefs: {
    arrivalAlert: "visual",
    callAlert: "off",
    setArrivalAlert: () => {},
    setCallAlert: () => {},
    appliesArrival: true,
    appliesCall: false,
    live: true,
  } as Record<string, unknown>,
}));
vi.mock("@/components/providers/arrival-alerts", () => ({ useAlertPrefs: () => alertPrefs }));
vi.mock("@/lib/preferences", () => ({ updateNotificationPrefs: async () => ({ ok: true, data: {} }) }));
vi.mock("@/lib/practitioner-self-settings", () => ({ setOwnBookingNotifications: async () => ({ ok: true, data: {} }) }));
vi.mock("@/lib/web-push-actions", () => ({
  listMyPushDevices: async () => ({ ok: true, data: [] }),
  savePushSubscription: async () => ({ ok: true, data: { deviceId: "d" } }),
  deletePushSubscription: async () => ({ ok: true, data: { removed: true } }),
  deleteMyPushDevice: async () => ({ ok: true, data: { removed: true } }),
  sendTestPush: async () => ({ ok: true, data: {} }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/configuracion",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}));

import { AvisosPanel, SalaAlertsSection, SALA_ALERTS_COPY } from "@/components/configuracion/panels/avisos-panel";
import {
  AvisosMenuSection,
  SALA_ALERTS_HREF,
  salaAlertsStatus,
} from "@/components/agenda/view-options-panel";
import { configTabHref } from "@/lib/path-hints";
import { ToastProvider } from "@/components/ui/toast";
import type { ConfiguracionAvisosData } from "@/lib/configuracion-page-loader";
import { homesOf, linksOf } from "../../helpers/single-home";

const set = (p: Record<string, unknown>) => Object.assign(alertPrefs, p);
const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const PRO = { appliesArrival: true, appliesCall: false, arrivalAlert: "visual", callAlert: "off", live: true };
const SECRE = { appliesArrival: false, appliesCall: true, arrivalAlert: "off", callAlert: "sound", live: true };

/** Secretaría: el loader le manda `events: []` y sin turnos online (GA SET-1D2). */
const SECRE_DATA = {
  events: [],
  prefs: { push: {} },
  onlineBooking: null,
  pushConfigured: false,
  vapidPublicKey: null,
} as unknown as ConfiguracionAvisosData;

describe("[GA-SET-2A-1] la sala en `avisos#sala`, para quien atiende y para quien opera", () => {
  it("profesional: la llegada; Secretaría: el llamado; con el ancla y el alcance", () => {
    set(PRO);
    const pro = renderToStaticMarkup(<SalaAlertsSection />);
    expect(pro).toMatch(/<[^>]+id="sala"/);
    expect(text(pro)).toContain(SALA_ALERTS_COPY.arrival);
    expect(text(pro)).not.toContain(SALA_ALERTS_COPY.call);
    expect(text(pro)).toContain("Tuyo, en todos tus consultorios");

    set(SECRE);
    const secre = renderToStaticMarkup(<SalaAlertsSection />);
    expect(text(secre)).toContain(SALA_ALERTS_COPY.call);
    expect(text(secre)).not.toContain(SALA_ALERTS_COPY.arrival);
    expect(secre).toMatch(/aria-checked="true"[^>]*>Visual y sonido</);
  });

  it("la Secretaría sin push ve igual la pestaña con la sala; el soporte no", () => {
    set(SECRE);
    const h = renderToStaticMarkup(
      <ToastProvider>
        <AvisosPanel data={SECRE_DATA} />
      </ToastProvider>
    );
    expect(h).toContain('data-avisos-section="sala"');
    expect(h).not.toContain('data-avisos-section="dispositivos"');
    const sup = renderToStaticMarkup(
      <ToastProvider>
        <AvisosPanel data={SECRE_DATA} support />
      </ToastProvider>
    );
    expect(sup).not.toContain('id="sala"');
  });

  it("sin ninguna fila que le aplique (Facturación), la sección no se dibuja", () => {
    set({ appliesArrival: false, appliesCall: false });
    expect(renderToStaticMarkup(<SalaAlertsSection />)).toBe("");
  });
});

describe("[GA-SET-2A-2] sin canal en vivo, la sección se ve con la nota", () => {
  it("con canal: sin nota; sin canal: con la nota y los controles", () => {
    set({ ...PRO, live: true });
    expect(renderToStaticMarkup(<SalaAlertsSection />)).not.toContain(SALA_ALERTS_COPY.offNote);
    set({ ...PRO, live: false });
    const off = renderToStaticMarkup(<SalaAlertsSection />);
    expect(off).toContain(SALA_ALERTS_COPY.offNote);
    expect(off).toContain('role="radiogroup"');
  });
});

describe("[GA-SET-2A-3] menú «Vista»: estado con enlace, sin controles", () => {
  it("menú y hoja: el estado, el enlace a `avisos#sala` y ningún radio ni switch", () => {
    set({ ...SECRE, live: true });
    for (const variant of ["menu", "sheet"] as const) {
      const h = renderToStaticMarkup(<AvisosMenuSection variant={variant} />);
      expect(text(h)).toContain("Avisos de la sala: prendidos.");
      expect(text(h)).toContain("Se cambian en Avisos.");
      expect(h).toContain(`href="${SALA_ALERTS_HREF.replace("&", "&amp;")}"`);
      expect(h).toContain('data-set-link="avisos.sala"');
      expect(h).not.toMatch(/role="radio(group)?"|role="switch"|<input/);
    }
  });

  it("estado: prendidos si alguno de los que le aplican no está apagado", () => {
    expect(salaAlertsStatus({ appliesArrival: true, appliesCall: false, arrivalAlert: "off", callAlert: "sound" })).toBe(
      "Avisos de la sala: apagados."
    );
    expect(salaAlertsStatus({ appliesArrival: true, appliesCall: true, arrivalAlert: "off", callAlert: "visual" })).toBe(
      "Avisos de la sala: prendidos."
    );
  });

  it("sin canal en vivo, el menú no muestra «Avisos»", () => {
    set({ ...PRO, live: false });
    expect(renderToStaticMarkup(<AvisosMenuSection />)).toBe("");
  });

  it("un solo hogar: el control vive solo en Avisos; el menú lo nombra con `data-set-link`", () => {
    expect(homesOf("avisos.sala")).toHaveLength(1);
    expect(homesOf("avisos.sala")[0]).toMatch(/^components\/configuracion\/panels\/avisos-panel\.tsx:\d+$/);
    expect(linksOf("avisos.sala").every((l) => l.startsWith("components/agenda/view-options-panel.tsx:"))).toBe(true);
    expect(linksOf("avisos.sala")).toHaveLength(2);
  });
});

describe("[GA-SET-2A-4] /agenda no suma nada: la constante es literal y coincide con el registro", () => {
  it("SALA_ALERTS_HREF === configTabHref(\"avisos\", \"sala\")", () => {
    expect(SALA_ALERTS_HREF).toBe(configTabHref("avisos", "sala"));
  });

  it("el panel del menú no importa `lib/path-hints` ni el control de avisos (ni estático ni diferido)", () => {
    const src = readFileSync("components/agenda/view-options-panel.tsx", "utf8");
    expect(src).not.toMatch(/["']@\/lib\/path-hints["']/);
    expect(src).not.toMatch(/["']@\/components\/realtime\/alert-prefs-controls["']/);
    expect(src).not.toMatch(/from ["']next\/dynamic["']/);
  });
});
