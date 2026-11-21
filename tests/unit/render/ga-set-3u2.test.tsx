import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * GA SET-3U2 (corrida 7, ola 3; C-SET17, C-SET16 y el corte de sesiones M42b) · la página del link del cambio de email
 * (`app/cuenta/email/confirmar/page.tsx`) y los avisos del login. Render real sin jsdom. Se mockean la foto de acceso
 * (cookie/sesión), la lectura del libro (DB) y las actions (red, como espías para afirmar que el GET no llama ninguna);
 * el token se arma y se verifica con las funciones REALES del núcleo (`signEmailChangeToken` / `verifyEmailChangeToken`).
 */
const h = vi.hoisted(() => ({
  snapshot: null as unknown,
  live: null as unknown,
  liveCalls: 0,
  actions: {} as Record<string, ReturnType<typeof vi.fn>>,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => "/cuenta/email/confirmar",
  redirect: (to: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${to};307;` });
  },
}));
vi.mock("@/lib/session", () => ({
  getAccessSnapshot: async () => h.snapshot,
  // Las clases que importan `lib/two-factor-step-up` (cadena del núcleo); la página no las usa.
  ForbiddenError: class extends Error {},
  UnauthenticatedError: class extends Error {},
}));
vi.mock("@/lib/account-security", () => {
  const names = [
    "getAccountSecurityOverview",
    "changeOwnPassword",
    "sendOwnPasswordSetupLink",
    "requestOwnEmailChange",
    "cancelOwnEmailChange",
    "confirmOwnEmailChange",
    "signOutOtherSessions",
  ];
  for (const n of names) h.actions[n] = vi.fn(async () => ({ ok: true, data: {} }));
  return Object.fromEntries(names.map((n) => [n, (...a: unknown[]) => h.actions[n](...a)]));
});
vi.mock("@/lib/account-security-internal", async (orig) => ({
  ...(await orig<typeof import("@/lib/account-security-internal")>()),
  loadLiveEmailChange: async () => {
    h.liveCalls++;
    return h.live;
  },
}));
vi.mock("@/lib/oauth-providers-public", () => ({ visibleOAuthProviders: async () => ["google"] }));
vi.mock("next/headers", () => ({ cookies: () => ({ get: () => undefined }), headers: () => new Headers() }));
vi.mock("@/lib/session-user", () => ({ getSessionUser: async () => null }));

import ConfirmarEmailPage, { metadata } from "@/app/cuenta/email/confirmar/page";
import LoginPage from "@/app/(auth)/login/page";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { CONFIRM_EMAIL_COPY, confirmRedirectOf } from "@/components/account/confirm-email-change";
import { loginNotice } from "@/components/screens/auth-feedback";
import { signEmailChangeToken } from "@/lib/account-security-internal";
import { ACCOUNT_COPY, LOGIN_REASON, LOGIN_REASON_COPY } from "@/lib/account-security-types";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const U = "user-ana";
const OLD = "ana.gomez@viejo.test";
const NEW = "ana@nuevo.test";

function snap(o: { userId?: string; email?: string; usable?: number; twoFactor?: "ok" | "required"; profile?: boolean } = {}) {
  if (o.profile === false) return null;
  return {
    userId: o.userId ?? U,
    profile: { email: o.email ?? OLD, disabledAt: null, isPlatformAdmin: false },
    usable: Array.from({ length: o.usable ?? 1 }, () => ({})),
    twoFactor: { state: o.twoFactor ?? "ok" },
  };
}
const tokenFor = (o: { userId?: string; from?: string; to?: string; nowMs?: number } = {}) =>
  signEmailChangeToken({ userId: o.userId ?? U, currentEmail: o.from ?? OLD, newEmail: o.to ?? NEW, nowMs: o.nowMs });
const liveFor = (nonce: string, o: { blocked?: boolean } = {}) => ({
  nonce,
  toMasked: "a***@nuevo.test",
  expiresAt: new Date(Date.now() + 3_600_000),
  blocked: !!o.blocked,
});
async function render(t: string | undefined): Promise<string> {
  const el = await ConfirmarEmailPage({ searchParams: t === undefined ? {} : { t } });
  return renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{el}</ConfirmProvider>
    </ToastProvider>
  );
}
async function redirectOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const d = (e as { digest?: string }).digest ?? "";
    return d.split(";")[2] ?? "";
  }
  throw new Error("no redirigió");
}

beforeEach(() => {
  h.snapshot = snap();
  h.live = null;
  h.liveCalls = 0;
  for (const f of Object.values(h.actions)) f.mockClear();
});

describe("[GA-SET-3U2-1] el GET solo valida y muestra", () => {
  it("link válido de esta cuenta con el pedido vivo: «Vas a cambiar…» + «Confirmar el cambio», sin llamar ninguna action", async () => {
    const { token, nonce } = tokenFor();
    h.live = liveFor(nonce);
    const html = await render(token);
    expect(text(html)).toContain(`Vas a cambiar tu email de acceso de a***@viejo.test a ${NEW} .`);
    expect(text(html)).toContain(CONFIRM_EMAIL_COPY.confirm);
    expect(text(html)).toContain(CONFIRM_EMAIL_COPY.cancel);
    expect(html).not.toContain(OLD); // el actual, enmascarado
    expect(h.liveCalls).toBe(1);
    for (const [n, f] of Object.entries(h.actions)) expect(f, n).not.toHaveBeenCalled();
  });

  it("sin `Referer` ni indexación (el token viaja en la URL) y el «Cancelar» va a Seguridad de la cuenta", async () => {
    expect(metadata.referrer).toBe("no-referrer");
    expect(metadata.robots).toMatchObject({ index: false });
    const { token, nonce } = tokenFor();
    h.live = liveFor(nonce);
    expect(await render(token)).toContain('href="/configuracion?tab=seguridad"');
    h.snapshot = snap({ usable: 0 }); // superadmin sin consultorio
    expect(await render(token)).toContain('href="/cuenta/seguridad"');
  });

  it("la página no escribe: no importa ninguna función del núcleo que escriba", () => {
    const s = readFileSync("app/cuenta/email/confirmar/page.tsx", "utf8");
    for (const w of ["commitEmailChange", "recordEmailChangeRequest", "cancelEmailChange", "closeAllSessions", "revokeSessionsInTx", "logger"]) {
      expect(s, w).not.toContain(w);
    }
  });
});

describe("[GA-SET-3U2-2] inválido, vencido, de otro usuario o ya usado: el mismo mensaje", () => {
  it("todos los casos pintan exactamente lo mismo", async () => {
    const good = tokenFor();
    const cases: Record<string, () => Promise<string>> = {
      "sin token": () => render(undefined),
      basura: () => render("no-es-un-token"),
      "un byte cambiado": () => {
        h.live = liveFor(good.nonce);
        const t = good.token.slice(0, -2) + (good.token.endsWith("AA") ? "BB" : "AA");
        return render(t);
      },
      vencido: () => {
        const old = tokenFor({ nowMs: Date.now() - 2 * 3_600_000 });
        h.live = liveFor(old.nonce);
        return render(old.token);
      },
      "de otro usuario": () => {
        const other = tokenFor({ userId: "user-otro" });
        h.live = liveFor(other.nonce);
        return render(other.token);
      },
      "el email ya cambió (f)": () => {
        h.live = liveFor(good.nonce);
        h.snapshot = snap({ email: "otra@cosa.test" });
        return render(good.token);
      },
      "ya usado / reemplazado (otro nonce en el libro)": () => {
        h.live = liveFor("A".repeat(22));
        return render(good.token);
      },
      "sin pedido vivo": () => {
        h.live = null;
        return render(good.token);
      },
      bloqueado: () => {
        h.live = liveFor(good.nonce, { blocked: true });
        return render(good.token);
      },
      "más largo que el tope": () => render("v1." + "a".repeat(1100) + ".b"),
    };
    const outs: Array<[string, string]> = [];
    for (const [name, run] of Object.entries(cases)) {
      h.snapshot = snap();
      outs.push([name, await run()]);
    }
    const [first] = outs;
    expect(text(first[1])).toContain(ACCOUNT_COPY.linkInvalid);
    expect(first[1]).toContain('role="alert"');
    expect(text(first[1])).not.toContain(CONFIRM_EMAIL_COPY.confirm);
    for (const [name, html] of outs) expect(html, name).toBe(first[1]);
    for (const [n, f] of Object.entries(h.actions)) expect(f, n).not.toHaveBeenCalled();
  });
});

describe("[GA-SET-3U2-3] sin sesión, con la 2FA pendiente", () => {
  it("sin sesión → al login con `next` = esta URL (vuelve al link después de entrar)", async () => {
    h.snapshot = snap({ profile: false });
    const { token } = tokenFor();
    const to = await redirectOf(ConfirmarEmailPage({ searchParams: { t: token } }));
    expect(to.startsWith("/login?next=")).toBe(true);
    expect(decodeURIComponent(to.slice("/login?next=".length))).toBe(`/cuenta/email/confirmar?t=${encodeURIComponent(token)}`);
  });

  it("con la 2FA pendiente → `/verificar-acceso` con el mismo `next`", async () => {
    h.snapshot = snap({ twoFactor: "required" });
    const to = await redirectOf(ConfirmarEmailPage({ searchParams: { t: tokenFor().token } }));
    expect(to.startsWith("/verificar-acceso?next=")).toBe(true);
  });

  it("el botón solo sigue un destino del login (nunca un path ajeno que devolviera el server)", () => {
    expect(confirmRedirectOf("/login?reason=email_changed")).toBe("/login?reason=email_changed");
    expect(confirmRedirectOf("https://evil.test/login")).toBe("/login?reason=email_changed");
    expect(confirmRedirectOf("/dashboard")).toBe("/login?reason=email_changed");
    expect(confirmRedirectOf(undefined)).toBe("/login?reason=email_changed");
  });
});

describe("[GA-SET-3U2-4] los avisos del login", () => {
  it("lista cerrada: los tres motivos de la cuenta con el copy de `LOGIN_REASON_COPY`; lo desconocido no pinta nada", () => {
    expect(loginNotice(LOGIN_REASON.passwordChanged)).toBe("Cambiaste tu contraseña. Entrá de nuevo.");
    expect(loginNotice(LOGIN_REASON.emailChanged)).toBe("Listo. Entrá con tu email nuevo.");
    expect(loginNotice(LOGIN_REASON.sessionClosed)).toBe(LOGIN_REASON_COPY.session_closed);
    for (const r of ["PASSWORD_CHANGED", "email_changed ", "Tu cuenta fue suspendida", "__proto__", "constructor"]) {
      expect(loginNotice(r), r).toBeNull();
    }
  });

  it.each(Object.values(LOGIN_REASON))("/login?reason=%s pinta el aviso role=status (no alert), sin reflejar la query", async (reason) => {
    const html = renderToStaticMarkup(await LoginPage({ searchParams: { reason } }));
    const notice = html.match(/<div[^>]*role="status"[^>]*data-testid="login-notice"[\s\S]*?<\/div><\/div>/)?.[0] ?? "";
    expect(text(notice)).toContain(LOGIN_REASON_COPY[reason]);
    expect(html).not.toContain('role="alert"');
  });

  it("handoff de SET-3K: los layouts del equipo y de Plataforma mandan al login con el motivo del corte", () => {
    for (const f of ["app/(app)/layout.tsx", "app/(platform)/layout.tsx", "app/cuenta/seguridad/page.tsx"]) {
      const s = readFileSync(f, "utf8");
      expect(s, f).toContain("loginPathForMissingSession(");
      expect(s, f).not.toMatch(/redirect\(\s*["`]\/login(\?next=|["`])/);
    }
  });
});
