import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * GA SET-3U1 (corrida 7, ola 3; C-SET22, C-SET14.6/.7, C-SET19 con la enmienda del 21-nov, D-SET-14, D-SET-17) · la
 * pantalla de seguridad de la cuenta: `PasswordCard`, `EmailCard`, `SessionsCard`, `SecuritySettings` (con su variante
 * `embedded`) y el panel de Configuración. Render real sin jsdom (`renderToStaticMarkup`): se mockean solo las server
 * actions (red) y el router. Lo interactivo (abrir el Drawer, el modal del código) no corre en SSR: se fija con la
 * lógica pura exportada y con anclas sobre la fuente (que cada guardado pase por `useSaveAction` con `stepUp: true`).
 */
const { proxy } = vi.hoisted(() => ({
  proxy: () =>
    new Proxy(
      {},
      {
        get: (_t: object, k: string | symbol) =>
          k === "__esModule" ? true : k === "then" ? undefined : async () => ({ ok: true, data: {} }),
      }
    ),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/configuracion",
  useSearchParams: () => new URLSearchParams("tab=seguridad"),
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}));
vi.mock("@/lib/two-factor", () => proxy());
vi.mock("@/lib/account-security", () => proxy());

import type { ReactElement } from "react";
import { SecuritySettings, SECURITY_BLOCK_TITLE } from "@/components/account/security-settings";
import { SecurityPanel, SECURITY_PANEL_COPY } from "@/components/configuracion/panels/security-panel";
import { PASSWORD_CHANGED_LOGIN, PASSWORD_COPY, passwordChangedToast } from "@/components/account/password-card";
import { EMAIL_COPY, emailLockedHint, pendingEmailText } from "@/components/account/email-card";
import { SESSIONS_COPY, SESSIONS_LOGIN_HREF, sessionsOutcomeOf } from "@/components/account/sessions-card";
import { SECURITY_TAB_HREF, securityFallbackHref } from "@/components/layout/security-href";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { ACCOUNT_COPY, LOGIN_REASON_COPY, type AccountSecurityOverview } from "@/lib/account-security-types";
import { configTabHref } from "@/lib/path-hints";
import type { TwoFactorOverview } from "@/lib/two-factor-internal";
import { formatLoadOffenders, loadOffenders, loadScanFiles } from "../../helpers/load-scan";
import { homesOf, stripComments } from "../../helpers/single-home";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const src = (p: string) => readFileSync(p, "utf8");
const wrap = (ui: ReactElement) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{ui}</ConfirmProvider>
    </ToastProvider>
  );

const TF_OFF: TwoFactorOverview = { methods: { totp: false, email: false }, updatedAt: null, recoveryCodesLeft: 0, events: [] };
const TF_ON: TwoFactorOverview = {
  methods: { totp: true, email: false },
  updatedAt: null,
  recoveryCodesLeft: 8,
  events: [{ id: "e1", kind: "account.password_changed", createdAt: "2026-11-21T15:00:00.000Z", ip: null }],
};
const account = (o: Partial<AccountSecurityOverview> = {}): AccountSecurityOverview => ({
  email: "ana.gomez@consultorio.test",
  canChangeEmail: true,
  emailLocked: o.canChangeEmail === false ? "oauth" : null,
  oauthProviders: [],
  pendingEmailChange: null,
  twoFactor: TF_OFF,
  bypass: { active: false, until: null },
  ...o,
});
const page = (a: AccountSecurityOverview) =>
  wrap(<SecuritySettings overview={a.twoFactor} emailMasked="a***@consultorio.test" backHref="/dashboard" account={a} />);
const panel = (a: AccountSecurityOverview) => wrap(<SecurityPanel initial={a} />);

const FILES = [
  "components/account/password-card.tsx",
  "components/account/email-card.tsx",
  "components/account/sessions-card.tsx",
  "components/account/security-parts.tsx",
  "components/account/security-settings.tsx",
  "components/configuracion/panels/security-panel.tsx",
  "components/account/confirm-email-change.tsx",
] as const;

describe("[GA-SET-3U1-1] las tarjetas por estado", () => {
  it("cuenta con email y contraseña, sin 2FA: los tres bloques con sus anclas y sus hogares", () => {
    const html = page(account());
    const t = text(html);
    for (const id of ["acceso", "dos-pasos", "sesiones"]) expect(html, id).toContain(`id="${id}"`);
    for (const title of Object.values(SECURITY_BLOCK_TITLE)) expect(t).toContain(title);
    expect(t).toContain(EMAIL_COPY.title);
    expect(t).toContain("ana.gomez@consultorio.test"); // el propio, entero (C-SET22)
    expect(t).toContain(EMAIL_COPY.hint);
    expect(t).toContain(EMAIL_COPY.open);
    expect(t).toContain(PASSWORD_COPY.open);
    expect(t).not.toContain("Entrás con");
    expect(t).not.toContain(PASSWORD_COPY.setupButton);
    expect(t).toContain(SESSIONS_COPY.button);
    expect(t).toContain(SESSIONS_COPY.hint);
    expect(t).toContain("Desactivada");
    expect(t).not.toContain("Códigos de recuperación");
    for (const h of ["email-acceso", "password", "dos-pasos", "sesiones"]) expect(html, h).toContain(`data-set-home="${h}"`);
  });

  it("con 2FA: el método activado, los códigos de recuperación y la actividad de la cuenta con su rótulo", () => {
    const t = text(page(account({ twoFactor: TF_ON })));
    expect(t).toContain("Activada");
    expect(t).toContain("Te quedan 8 códigos");
    expect(t).toContain("Cambiaste tu contraseña");
    expect(t).not.toContain("Cambio de seguridad");
  });

  it("con Google (D-SET-17): no se ofrece el cambio de email, se explica por qué y se ofrece crear la contraseña", () => {
    const html = page(account({ canChangeEmail: false, oauthProviders: ["google"] }));
    const t = text(html);
    expect(t).toContain("Entrás con Google: tu email de acceso es el de esa cuenta.");
    expect(t).toContain(ACCOUNT_COPY.oauthEmail("google"));
    expect(t).not.toContain(EMAIL_COPY.open);
    expect(html).not.toContain('data-security-form="email"');
    expect(t).toContain(PASSWORD_COPY.setupHint("google"));
    expect(t).toContain(PASSWORD_COPY.setupButton);
  });

  it("[GA-C7-ZF-10] (ZA-1/QA-3) portal: «escribinos»; Auth sin responder: «No pudimos ver tu cuenta» con «Reintentar»", () => {
    const portal = text(page(account({ canChangeEmail: false, emailLocked: "portal" })));
    expect(portal).toContain("Con este email entrás al portal. Para cambiarlo, escribinos.");
    expect(portal).not.toContain("Entrás con");
    expect(portal).not.toContain(EMAIL_COPY.open);
    const unknownHtml = page(account({ canChangeEmail: false, emailLocked: "unknown" }));
    expect(text(unknownHtml)).toContain("No pudimos ver tu cuenta. Probá de nuevo en un rato.");
    expect(unknownHtml).toContain("data-security-email-retry");
    expect(text(unknownHtml)).not.toContain("Entrás con");
    expect(emailLockedHint("oauth", false, ["facebook"])).toBe(ACCOUNT_COPY.oauthEmail("facebook"));
    expect(emailLockedHint(null, true, [])).toBe(EMAIL_COPY.hint);
  });

  it("[GA-C7-ZF-11] (ZA-6/ZA-8) sin esta sesión, al login con `session_closed`; los avisos al celular, con link a Dispositivos de Avisos", () => {
    expect(SESSIONS_LOGIN_HREF).toBe("/login?reason=session_closed");
    const html = page(account());
    expect(html).toContain("data-sessions-push-note");
    expect(text(html)).toContain(SESSIONS_COPY.pushNote);
    expect(html).toContain(`href="${configTabHref("avisos", "dispositivos")}"`);
  });

  it("con un pedido pendiente: el aviso con el buzón enmascarado y «Cancelar el cambio»", () => {
    const pending = { toMasked: "n***@nuevo.test", expiresAt: "2026-11-21T18:30:00.000Z" };
    const html = page(account({ pendingEmailChange: pending }));
    const notice = /data-security-notice="email-pending"[\s\S]*?<\/div><\/div>/.exec(html)?.[0] ?? "";
    expect(text(notice)).toContain("Te mandamos un link a n***@nuevo.test. Vence a las 15:30.");
    expect(text(notice)).toContain(EMAIL_COPY.cancelChange);
    expect(html).not.toContain("nuevo.test\""); // nunca el email pedido entero
    // Recién pedido: el literal del Anexo C.
    expect(pendingEmailText(pending, true)).toBe("Te mandamos un link a n***@nuevo.test. Vence en una hora.");
  });
});

describe("[GA-SET-3U1-2] formularios en Drawer con dirty-guard; las contraseñas no salen del Drawer", () => {
  it("cerrados no pintan nada (el Drawer monta recién al abrir)", () => {
    const html = page(account());
    expect(html).not.toContain('data-security-form="password"');
    expect(html).not.toContain('data-security-form="email"');
    expect(html).not.toContain('type="password"');
  });

  it.each(["components/account/password-card.tsx", "components/account/email-card.tsx"])("%s: Drawer con `dirty`, aviso al cancelar y autocompletado correcto", (f) => {
    const s = src(f);
    expect(s).toMatch(/<Drawer[\s\S]*?dirty=\{dirty\}[\s\S]*?dirtyMessage=/);
    expect(s).toMatch(/const cancel = async \(\) => \{\s*if \(dirty && !\(await confirm\(/);
    expect(s).toContain('autoComplete="current-password"');
    expect(s).toContain("useSaveAction(");
    // Las contraseñas se borran al cerrar o al terminar (C-SET14.10).
    expect(s).toMatch(/const close = \(\) => \{[\s\S]*?setCurrent\(""\)/);
    expect(s).not.toMatch(/console\.|logger\./);
  });

  it("la contraseña nueva pide `new-password` (el gestor ofrece generar una)", () => {
    expect(src("components/account/password-card.tsx")).toContain('autoComplete="new-password"');
  });
});

describe("[GA-SET-3U1-3] el código de la 2FA aparece y reintenta; los resultados del cambio de contraseña", () => {
  it("cada guardado que cambia credenciales pasa por `useSaveAction` con `stepUp: true`, adentro de un StepUpProvider", () => {
    const calls: Array<[string, string]> = [
      ["components/account/password-card.tsx", "changeOwnPassword("],
      ["components/account/email-card.tsx", "requestOwnEmailChange("],
      ["components/account/sessions-card.tsx", "signOutOtherSessions("],
      ["components/account/confirm-email-change.tsx", "confirmOwnEmailChange("],
    ];
    for (const [f, fn] of calls) {
      const s = src(f);
      const at = s.indexOf(fn);
      expect(at, `${f} llama ${fn}`).toBeGreaterThan(0);
      const call = s.slice(s.lastIndexOf(".run(", at), s.indexOf("});", at));
      expect(call, `${f}: ${fn}`).toContain("stepUp: true");
    }
    expect(src("components/account/security-settings.tsx")).toMatch(/<StepUpProvider>\s*<SecuritySettingsInner/);
    expect(src("components/account/confirm-email-change.tsx")).toMatch(/<StepUpProvider>\s*<ConfirmEmailChangeInner/);
  });

  it("C-SET14.6/.7: todo cerrado → al login; otras sin cerrar → aviso con el botón; bien → el copy en el acto", () => {
    expect(passwordChangedToast({ sessionKept: true, othersClosed: true })).toBe(ACCOUNT_COPY.passwordChanged);
    expect(passwordChangedToast({ sessionKept: true, othersClosed: false })).toEqual({
      title: PASSWORD_COPY.changedTitle,
      description: SESSIONS_COPY.notClosed,
    });
    expect(passwordChangedToast({ sessionKept: false, othersClosed: true })).toBeNull();
    expect(PASSWORD_CHANGED_LOGIN).toBe("/login?reason=password_changed");
    expect(LOGIN_REASON_COPY.password_changed).toBe("Cambiaste tu contraseña. Entrá de nuevo.");
    expect(sessionsOutcomeOf({ othersClosed: false, sessionKept: true })).toEqual({ othersClosed: false, currentKept: true });
  });

  it("enmienda del 21-nov: el cierre es en el acto; nada dice «hasta una hora»", () => {
    expect(ACCOUNT_COPY.sessionsClosed).toBe("Cerramos tu sesión en los otros dispositivos.");
    // Sobre el código sin comentarios: los comentarios nombran el copy viejo para explicar por qué se fue.
    for (const f of FILES) expect(stripComments(src(f)), f).not.toMatch(/hasta una hora/);
    expect(src("components/account/sessions-card.tsx")).toContain("ACCOUNT_COPY.sessionsClosed");
  });
});

describe("[GA-SET-3U1-4] la misma pieza en la pestaña y en /cuenta/seguridad", () => {
  it("el panel monta `SecuritySettings` embebido: cada bloque en una Card, con el alcance y sin «Volver»", () => {
    const html = panel(account({ twoFactor: TF_ON }));
    expect(html).toContain('data-security-panel="ready"');
    expect(html).toContain('data-security-settings="embedded"');
    // Las tres `Card` (fondo `--card-bg`) con su bloque; la página no las tiene (la card es la de `AuthShell`).
    const CARD_BLOCK = /<div[^>]*style="background:var\(--card-bg\)[^"]*"[^>]*data-security-block="/g;
    expect(html.match(CARD_BLOCK)).toHaveLength(3);
    expect(text(html)).toContain("Tuyo, en todos tus consultorios");
    expect(text(html)).not.toContain("Volver");
    // La página: la misma pieza, sin Cards, con «Volver».
    const p = page(account({ twoFactor: TF_ON }));
    expect(p).toContain('data-security-settings="page"');
    expect(p.match(CARD_BLOCK)).toBeNull();
    expect(p).toContain('href="/dashboard"');
    expect(text(p)).toContain("Volver");
  });

  it("sin datos todavía: el panel pide la vista al abrir (estado de carga con `aria-busy`, 0 lecturas en el render de la página)", () => {
    const html = wrap(<SecurityPanel />);
    expect(html).toContain('data-security-panel="loading"');
    expect(html).toContain('aria-busy="true"');
    expect(text(html)).toContain(SECURITY_PANEL_COPY.loading);
    expect(src("components/configuracion/panels/security-panel.tsx")).toMatch(/getAccountSecurityOverview\(\)/);
  });

  it("con la pausa del superadmin: la banda arriba (como en la página)", () => {
    const html = panel(account({ bypass: { active: true, until: "2026-11-22T03:00:00.000Z" } }));
    expect(html.indexOf('role="status"')).toBeLessThan(html.indexOf('data-security-settings="embedded"'));
  });

  it("los dos montajes importan las mismas piezas y la página pasa la vista completa", () => {
    const pg = src("app/cuenta/seguridad/page.tsx");
    expect(pg).toContain('from "@/components/account/security-settings"');
    expect(pg).toMatch(/getAccountSecurityOverview\(\)/);
    expect(pg).toMatch(/<SecuritySettings[^>]*account=\{account\}/);
    expect(src("components/configuracion/panels/security-panel.tsx")).toMatch(/<SecuritySettings\s+embedded\s+account=\{data\}/);
    // Cada hogar existe una sola vez en `components/**` (C-SET6), aunque la pieza se monte en dos lugares.
    for (const h of ["email-acceso", "password", "dos-pasos", "sesiones"]) expect(homesOf(h), h).toHaveLength(1);
  });
});

describe("[GA-SET-3U1-5] 3-T: el destino de los menús y la sesión de soporte", () => {
  it("`SECURITY_TAB_HREF` es `configTabHref(\"seguridad\")` (constante sin imports para el first load del equipo)", () => {
    expect(SECURITY_TAB_HREF).toBe(configTabHref("seguridad"));
    expect(src("components/layout/security-href.ts")).not.toMatch(/^import\s/m);
    expect(src("components/configuracion/configuracion-client.tsx")).toMatch(/securityFallbackHref\(window\.location\.href/);
  });

  it("D-SET-27: el soporte que llega a `?tab=seguridad` va a `/cuenta/seguridad`; un miembro se queda", () => {
    expect(securityFallbackHref("https://app.test/configuracion?tab=seguridad", ["general", "soporte"])).toBe("/cuenta/seguridad");
    expect(securityFallbackHref("https://app.test/configuracion?tab=seguridad", ["mi-perfil", "seguridad"])).toBeNull();
    expect(securityFallbackHref("https://app.test/configuracion?tab=general", ["general"])).toBeNull();
    expect(securityFallbackHref("no es una url", [])).toBeNull();
  });

  it("los archivos de la sesión quedan en cero en los siete escáneres de carga", () => {
    const list = loadOffenders(loadScanFiles(FILES));
    expect(list, formatLoadOffenders(list)).toEqual([]);
  });
});
