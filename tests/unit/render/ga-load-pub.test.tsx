import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [GA-LOAD-PUB2..5] Lo visible de LOAD-PUB (relevamiento `.docs/plannings-claude/ga-load0-relevamiento.md` §2.d/§2.f):
 * - las islas de los forms con server action (`PortalFormSubmit` del portal, `ChooseTenantButton` de
 *   `/elegir-consultorio`) dicen que trabajan mientras la action corre: `aria-busy`, la A4 y el texto de envío; en
 *   reposo son el botón de antes;
 * - el pie del alta pone la A4 en «Ahora no» cuando ese es el que navega, no en «Seguir»;
 * - el ingreso por email del portal: la A4 (`.k-busy` + `aria-busy`) en el botón cuya acción está en vuelo, no en los
 *   demás.
 *
 * Sin DOM: `useFormStatus` se mockea (el react-dom de node_modules es el 18 estable y no lo trae; en la app lo da el
 * React canary de Next) con `pending` a gusto. Se mockea el hook y el router, nunca el componente.
 */
const st = vi.hoisted(() => ({ pending: false }));
vi.mock("react-dom", async (orig) => ({
  ...(await orig<typeof import("react-dom")>()),
  useFormStatus: () => ({ pending: st.pending, data: null, method: null, action: null }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}));

import { PortalFormSubmit } from "@/components/portal/ui/form-submit";
import { ChooseTenantButton } from "@/app/elegir-consultorio/choose-button";
import { StepFooter } from "@/components/onboarding/step-nav";
import { EmailStep, WaitStep } from "@/components/portal/auth/email-code-form";

afterEach(() => {
  st.pending = false;
});

const noop = () => {};
const buttonWith = (html: string, label: string) =>
  html.match(new RegExp(`<button[^>]*>(?:(?!</button>).)*${label}(?:(?!</button>).)*</button>`))?.[0] ?? "";

describe("[GA-LOAD-PUB2] PortalFormSubmit: la server action del portal da señal", () => {
  it("enviando: aria-busy, .k-busy (la A4 del CSS), aria-disabled y el texto de envío", () => {
    st.pending = true;
    const html = renderToStaticMarkup(
      <PortalFormSubmit className="btn primary" busyText="Vinculando…">
        Aceptar invitación
      </PortalFormSubmit>
    );
    expect(html).toMatch(/^<button type="submit" class="btn primary k-busy" aria-busy="true" aria-disabled="true">Vinculando…<\/button>$/);
  });

  it("en reposo: el botón de antes (sin aria-busy ni aria-disabled), con su texto", () => {
    const html = renderToStaticMarkup(<PortalFormSubmit className="btn">Buscar</PortalFormSubmit>);
    expect(html).not.toMatch(/aria-busy|aria-disabled|disabled/);
    expect(html).toContain(">Buscar</button>");
  });
});

describe("[GA-LOAD-PUB3] /elegir-consultorio: la tarjeta tocada muestra la A4 en lugar de la flecha", () => {
  const card = () =>
    renderToStaticMarkup(
      <ChooseTenantButton label="Entrar a Movare" style={{ cursor: "pointer" }}>
        <span>Movare</span>
      </ChooseTenantButton>
    );

  it("entrando: aria-busy y la A4 (svg `k-orbit`); sin flecha", () => {
    st.pending = true;
    const html = card();
    expect(html).toMatch(/<button[^>]*aria-label="Entrar a Movare"[^>]*aria-busy="true"/);
    expect(html).toMatch(/<svg class="k-orbit"/);
    expect(html).not.toContain("→");
  });

  it("en reposo: la flecha y nada ocupado", () => {
    const html = card();
    expect(html).toContain("→");
    expect(html).not.toMatch(/aria-busy|k-orbit/);
  });
});

describe("[GA-LOAD-PUB4] pie del alta: la A4 en el botón que navega", () => {
  it("«Ahora no» navegando: ese con aria-busy; «Seguir» deshabilitado sin A4", () => {
    const html = renderToStaticMarkup(
      <StepFooter primaryLabel="Seguir" onPrimary={noop} pending busy={false} skip={{ label: "Ahora no", onClick: noop, busy: true }} />
    );
    expect(buttonWith(html, "Ahora no")).toMatch(/aria-busy="true"/);
    const go = buttonWith(html, "Seguir");
    expect(go).toMatch(/disabled/);
    expect(go).not.toMatch(/aria-busy/);
  });

  it("«Seguir» navegando con `busyText`: dice «Cargando…» (no «Guardando…», que no guarda nada)", () => {
    const html = renderToStaticMarkup(<StepFooter primaryLabel="Seguir" onPrimary={noop} pending busy busyText="Cargando…" />);
    expect(buttonWith(html, "Cargando…")).toMatch(/aria-busy="true"/);
    expect(html).not.toContain("Guardando…");
  });
});

describe("[GA-LOAD-PUB5] ingreso por email del portal: la A4 en el botón en vuelo", () => {
  const wait = (busyKey: string | null) =>
    renderToStaticMarkup(
      <WaitStep
        kind="code"
        email="lucia@test.local"
        message="Te llega un código."
        code="123456"
        error={null}
        resent={false}
        secondsLeft={0}
        busyKey={busyKey}
        social={false}
        onChangeEmail={noop}
        onCode={noop}
        onVerify={noop}
        onResend={noop}
      />
    );

  it("reenviando: «Reenviar» con aria-busy y .k-busy; «Verificar» sin A4", () => {
    const html = wait("resend");
    const busy = html.match(/<button[^>]*aria-busy="true"[^>]*>/g) ?? [];
    expect(busy).toHaveLength(1);
    expect(busy[0]).toMatch(/k-busy/);
    expect(busy[0]).toMatch(/type="button"/);
  });

  it("verificando: solo el submit con aria-busy", () => {
    const busy = wait("verify").match(/<button[^>]*aria-busy="true"[^>]*>/g) ?? [];
    expect(busy).toHaveLength(1);
    expect(busy[0]).toMatch(/type="submit"/);
  });

  it("paso 1 con código: «Prefiero un link» en vuelo lleva la A4, el principal no", () => {
    const html = renderToStaticMarkup(
      <EmailStep mode="otp" email="x@y.z" error={null} busyKey="link" onEmail={noop} onCode={noop} onLink={noop} />
    );
    const busy = html.match(/<button[^>]*aria-busy="true"[^>]*>/g) ?? [];
    expect(busy).toHaveLength(1);
    expect(busy[0]).toMatch(/type="button"/);
  });

  it("en reposo: ningún botón ocupado", () => {
    expect(wait(null)).not.toMatch(/aria-busy/);
  });
});
