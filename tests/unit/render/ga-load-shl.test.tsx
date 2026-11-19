import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [GA-LOAD-SHL2..4] Lo visible de LOAD-SHL (relevamiento `.docs/plannings-claude/ga-load0-relevamiento.md` §6 W2):
 * el botón elegido de `/verificar-acceso` queda en `busy` mientras navega, y «Mandame otro código» del segundo paso da
 * señal propia (`aria-busy` + «Mandando…») sin poner «Verificando…» en el botón de entrar.
 *
 * Sin DOM (`renderToStaticMarkup` no corre handlers): el estado intermedio se fuerza mockeando `useState` de React con
 * una cola de valores iniciales que consume el componente bajo test, en orden (no hay otros `useState` antes que él:
 * se renderiza sin providers) y `useTransition` con `pending` a gusto. Se mockea React y el router, nunca el componente.
 */
const st = vi.hoisted(() => ({ queue: [] as unknown[], pending: false }));
vi.mock("react", async (importOriginal) => {
  const real = await importOriginal<typeof import("react")>();
  return {
    ...real,
    useState: (init: unknown) => real.useState(st.queue.length ? st.queue.shift() : init),
    useTransition: () => [st.pending, (cb: () => void) => cb()] as const,
  };
});
vi.mock("next/navigation", () => ({
  usePathname: () => "/verificar-acceso",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}));
vi.mock("@/lib/two-factor", () => ({}));

import { VerifyAccessForm } from "@/components/account/verify-access-form";
import { TwoFactorChallenge } from "@/components/account/two-factor-challenge";

afterEach(() => {
  st.queue = [];
  st.pending = false;
});

const buttonWith = (html: string, label: string) => {
  const m = html.match(new RegExp(`<button[^>]*>(?:(?!</button>).)*${label}(?:(?!</button>).)*</button>`));
  return m?.[0] ?? "";
};

describe("[GA-LOAD-SHL2] /verificar-acceso: la salida elegida queda en busy mientras navega", () => {
  it("navegando a Seguridad: ese botón con aria-busy y «Seguir» deshabilitado sin busy", () => {
    st.pending = true;
    st.queue = [2, "security"]; // lowCodes, target
    const html = renderToStaticMarkup(<VerifyAccessForm next="/agenda" methods={{ totp: true, email: false }} emailMasked="" />);
    const sec = buttonWith(html, "Ir a Seguridad de la cuenta");
    const go = buttonWith(html, "Seguir");
    expect(sec).toMatch(/aria-busy="true"/);
    expect(go).not.toMatch(/aria-busy/);
    expect(go).toMatch(/disabled/);
  });

  it("en reposo: ninguno ocupado ni deshabilitado (comportamiento de antes)", () => {
    st.queue = [3, null];
    const html = renderToStaticMarkup(<VerifyAccessForm next="/agenda" methods={{ totp: true, email: false }} emailMasked="" />);
    for (const l of ["Ir a Seguridad de la cuenta", "Seguir"]) {
      const b = buttonWith(html, l);
      expect(b).not.toBe("");
      expect(b).not.toMatch(/aria-busy|disabled/);
    }
  });
});

describe("[GA-LOAD-SHL3] segundo paso: «Mandame otro código» da señal propia", () => {
  const render = () =>
    renderToStaticMarkup(
      <TwoFactorChallenge purpose="login" methods={{ totp: false, email: true }} emailMasked="m***@x.test" submitLabel="Entrar" onDone={() => {}} />
    );

  it("reenviando: el link con aria-busy y «Mandando…»; «Entrar» deshabilitado pero sin «Verificando…»", () => {
    // mode, code, error, pending, sending, sentTo, cooldown
    st.queue = ["email", "", null, true, true, "m***@x.test", 0];
    const html = render();
    const link = buttonWith(html, "Mandando…");
    expect(link).toMatch(/aria-busy="true"/);
    const submit = buttonWith(html, "Entrar");
    expect(submit).not.toMatch(/aria-busy/);
    expect(submit).toMatch(/disabled/);
    expect(html).not.toContain("Verificando…");
  });

  it("verificando: «Entrar» en busy y el link sin aria-busy", () => {
    st.queue = ["email", "123456", null, true, false, "m***@x.test", 0];
    const html = render();
    expect(buttonWith(html, "Mandame otro código")).not.toMatch(/aria-busy/);
    expect(html).toContain("Verificando…");
  });
});
