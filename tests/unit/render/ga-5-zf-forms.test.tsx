/**
 * [GA-5-ZF-9..13] Fixer 5-ZF de la corrida 5 del plan «GA»: los forms y botones del alta y del contacto.
 *
 * Por qué:
 *   - M4: los forms del embudo tienen que llevar el atributo que lee el script de GA4 (`data-ga-submit`, sintaxis de
 *     `lib/analytics/events.ts`): `sign_up_submit` sin parámetros en `/signup` y `generate_lead` con `lead_type`
 *     (`contacto` o `sitio_pro` según el motivo) en el contacto. `sign_up_start` sale al primer foco del form.
 *   - B5: `/contacto` (todas sus variantes) y `/signup` declaran su canónica absoluta sin consulta.
 *   - B3: en `/elegir-consultorio`, mientras una tarjeta entra, las otras quedan frenadas (estado compartido).
 *   - B4: en el pie del alta, «Volver» muestra «ocupado» solo si fue él quien navegó.
 * Sin DOM: `useFormState` / `useFormStatus` y `useTransition` se mockean (el react-dom 18 de node no trae los primeros;
 * el segundo da el `pending` de la navegación a gusto). Nunca se mockea el componente bajo test.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const h = vi.hoisted(() => ({ navigating: false }));

// `lib/session` usa `react.cache` (solo existe en el runtime RSC de Next). `useTransition` da el `pending` de
// `useNavigate` (B4).
vi.mock("react", async (orig) => {
  const actual = await orig<typeof import("react")>();
  const useTransition = () => [h.navigating, (fn: () => void) => fn()] as const;
  return { ...actual, default: { ...actual, useTransition }, cache: <T,>(fn: T) => fn, useTransition };
});
vi.mock("react-dom", async (orig) => ({
  ...(await orig<typeof import("react-dom")>()),
  useFormState: () => [null, "/"],
  useFormStatus: () => ({ pending: false, data: null, method: null, action: null }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  // GA WEB-PUL 3: `/contacto` monta `MarketingShell`, cuya barra (isla cliente) lee la ruta.
  usePathname: () => "/contacto",
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));
vi.mock("@/lib/session", async (orig) => ({
  ...(await orig<typeof import("@/lib/session")>()),
  getAccessSnapshot: vi.fn(async () => null),
}));
vi.mock("@/lib/session-user", () => ({
  getSessionUser: vi.fn(async () => null),
  getVerifiedSessionUser: vi.fn(async () => null),
  getStrictSessionUser: vi.fn(async () => null),
}));
vi.mock("@/lib/leads", () => ({ submitLeadForm: vi.fn() }));
// GA WA2 · ZF3: la home difiere el formulario con `next/dynamic` (`contact-form-lazy.tsx`; en el SSR de prod sale el mismo
// marcado). `renderToStaticMarkup` no espera un chunk diferido (pintaba el fallback según el orden de los tests): acá el
// envoltorio es el `ContactForm` real, directo. El diferido lo custodia `[GA-WA2-ZF3-5]`.
vi.mock("@/components/landing/contact-form-lazy", async () => ({
  LazyContactForm: (await import("@/components/landing/contact-form")).ContactForm,
}));
vi.mock("@/lib/tickets", () => ({ submitSessionTicket: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  signUpPractitioner: async () => ({ ok: false, error: "x" }),
  resendVerification: async () => ({ ok: true, data: undefined }),
}));

import ContactoPage, { generateMetadata as contactoMetadata } from "@/app/contacto/page";
import { metadata as signupMetadata } from "@/app/(auth)/signup/page";
import { ChooseTenantButton, ChooseTenantList, chooseCardBlocked } from "@/app/elegir-consultorio/choose-button";
import { LandingContact } from "@/components/landing/contact";
import { StepFooter } from "@/components/onboarding/step-nav";
import { SignupScreen } from "@/components/screens/signup-screen";
import { GA_EVENT_SPEC, GA_LEAD_TYPES, GA_SUBMIT_ATTR, gaParamAttr } from "@/lib/analytics/events";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const formTags = (html: string) => [...html.matchAll(/<form\b[^>]*>/g)].map((m) => m[0]);
const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];

describe("[GA-5-ZF-9] M4 · /signup: `data-ga-submit=\"sign_up_submit\"` sin parámetros, y `sign_up_start` al primer foco", () => {
  it("el form del alta lleva el atributo y ningún parámetro de GA4 (§5.8: idéntico exista o no la cuenta)", () => {
    const forms = formTags(renderToStaticMarkup(<SignupScreen />)).filter((f) => f.includes(GA_SUBMIT_ATTR));
    expect(forms).toHaveLength(1);
    expect(attr(forms[0], GA_SUBMIT_ATTR)).toBe("sign_up_submit");
    expect(Object.keys(GA_EVENT_SPEC.sign_up_submit)).toEqual([]);
    expect(forms[0]).not.toMatch(/data-ga-(?!submit)[a-z-]+=/);
  });

  it("`sign_up_start` va por `track` (una vez, al primer foco del form) con `location` token", () => {
    const src = read("components/screens/signup-screen.tsx");
    expect(src).toMatch(/track\("sign_up_start", \{ location: "signup" \}\)/);
    expect(src).toMatch(/onFocusCapture=\{onFormFocus\}/);
    expect(src).toMatch(/if \(started\.current\) return;/);
    expect(Object.keys(GA_EVENT_SPEC.sign_up_start)).toEqual(["location"]);
  });
});

describe("[GA-5-ZF-10] M4 · contacto: `generate_lead` con `lead_type` según el motivo", () => {
  const leadForm = (html: string) => {
    const f = formTags(html).find((t) => attr(t, GA_SUBMIT_ATTR) === "generate_lead");
    if (!f) throw new Error("no hay form con generate_lead");
    return f;
  };

  it("la home: `contacto` en `home_contacto`", () => {
    const f = leadForm(renderToStaticMarkup(<LandingContact startedAt={1} />));
    expect(attr(f, gaParamAttr("lead_type"))).toBe("contacto");
    expect(attr(f, gaParamAttr("location"))).toBe("home_contacto");
  });

  it("/contacto pelado: `contacto`; con `motivo=sitio-pro`: `sitio_pro` (siempre de la lista cerrada)", async () => {
    const page = async (motivo?: string) => renderToStaticMarkup(await ContactoPage({ searchParams: motivo ? { motivo } : {} }));
    const plain = leadForm(await page());
    expect(attr(plain, gaParamAttr("lead_type"))).toBe("contacto");
    expect(attr(plain, gaParamAttr("location"))).toBe("contacto");
    expect(attr(leadForm(await page("sitio-pro")), gaParamAttr("lead_type"))).toBe("sitio_pro");
    expect(attr(leadForm(await page("precio")), gaParamAttr("lead_type"))).toBe("contacto");
    expect(GA_LEAD_TYPES).toContain("sitio_pro");
  });
});

describe("[GA-5-ZF-11] B5 · canónicas sin consulta en /contacto y /signup", () => {
  it("/contacto: la misma canónica absoluta en todas las variantes", () => {
    for (const sp of [{}, { motivo: "sitio-pro" }, { plan: "CLINICA" }]) {
      const c = String(contactoMetadata({ searchParams: sp }).alternates?.canonical);
      expect(c, JSON.stringify(sp)).toMatch(/^https?:\/\/[^/]+\/contacto$/);
    }
  });

  it("/signup: canónica absoluta", () => {
    expect(String(signupMetadata.alternates?.canonical)).toMatch(/^https?:\/\/[^/]+\/signup$/);
    expect(signupMetadata.title).toBe("Crear cuenta");
  });
});

describe("[GA-5-ZF-12] B3 · /elegir-consultorio: mientras una tarjeta entra, las otras se frenan", () => {
  it("chooseCardBlocked: frena a las demás, nunca a la que entra, y nada si ninguna entra", () => {
    expect(chooseCardBlocked({ pending: false, busy: "Entrar a A", label: "Entrar a B" })).toBe(true);
    expect(chooseCardBlocked({ pending: true, busy: "Entrar a A", label: "Entrar a A" })).toBe(false);
    expect(chooseCardBlocked({ pending: false, busy: "Entrar a A", label: "Entrar a A" })).toBe(false);
    expect(chooseCardBlocked({ pending: false, busy: null, label: "Entrar a B" })).toBe(false);
  });

  it("la lista comparte el estado: la página la usa y la tarjeta frena el clic (también Enter/Espacio) estando frenada", () => {
    const html = renderToStaticMarkup(
      <ChooseTenantList style={{ listStyle: "none" }}>
        <li>
          <ChooseTenantButton label="Entrar a A" style={{}}>
            A
          </ChooseTenantButton>
        </li>
      </ChooseTenantList>
    );
    expect(html).toMatch(/^<ul style="list-style:none"><li><button type="submit" aria-label="Entrar a A"/);
    expect(html).not.toMatch(/aria-disabled|aria-busy/);
    const src = read("app/elegir-consultorio/choose-button.tsx");
    expect(src).toMatch(/if \(pending \|\| blocked\) e\.preventDefault\(\);/);
    expect(src).toMatch(/aria-disabled=\{pending \|\| blocked \|\| undefined\}/);
    expect(read("app/elegir-consultorio/page.tsx")).toMatch(/<ChooseTenantList[\s\S]*<\/ChooseTenantList>/);
  });
});

describe("[GA-5-ZF-13] B4 · pie del alta: «Volver» ocupado solo si fue él quien navegó", () => {
  const volver = (html: string) => html.match(/<button[^>]*>(?:(?!<\/button>).)*Volver(?:(?!<\/button>).)*<\/button>/)?.[0] ?? "";

  it("con una navegación en vuelo que no disparó «Volver»: deshabilitado, pero sin aria-busy", () => {
    h.navigating = true;
    try {
      const b = volver(renderToStaticMarkup(<StepFooter back={1} primaryLabel="Seguir" onPrimary={() => {}} />));
      expect(b).toMatch(/disabled/);
      expect(b).not.toMatch(/aria-busy/);
    } finally {
      h.navigating = false;
    }
  });

  it("se anota quién navegó, como `step-team` (y se olvida al terminar)", () => {
    const src = read("components/onboarding/step-nav.tsx");
    expect(src).toMatch(/busy=\{!onBack && navigating && backClicked\}/);
    expect(src).toMatch(/setBackClicked\(true\);\s*go\(back!\);/);
    expect(src).toMatch(/if \(!navigating\) setBackClicked\(false\);/);
  });
});
