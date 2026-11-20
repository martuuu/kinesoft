import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

/**
 * [PP-UI-AUTH] PP-W4 · ingreso al portal, incorporación, bienvenida e invitación (plan §33 §5.1, C-PP2, R8, D-PP-11/23,
 * H-ID-4, PP0-c/PP0-f). Render sin jsdom (`renderToStaticMarkup`) de los componentes y páginas REALES; se mockea solo
 * lo que sale del proceso o lee la sesión: el flag (`portalAuthMode`), los proveedores de Supabase, la sesión del portal
 * (`getPortalUser` y los DTO de ID), la base (`prismaService`) y las actions (red).
 *
 *   [PP-UI-AUTH1]  ingreso con `link`: Google + Facebook al `next`, link mágico, pie legal + R8; sin código.
 *   [PP-UI-AUTH2]  ingreso con `otp`: «Ingresar con código», «Te mandamos un código por email» (sin el largo: 6 a 8,
 *                  PP-ZF1/ZA-1), «Prefiero un link».
 *   [PP-UI-AUTH3]  destino: `?c=`/`?n=` como siempre, `?next=` solo `/portal…`; `?error=` traducido; sin proveedores.
 *   [PP-UI-AUTH4]  pantalla del código: one-time-code, 6 celdas, reenviar a los 60 s, error único, R8, sin «te mandamos».
 *   [PP-UI-AUTH5]  dígitos: tolera espacios y guiones pegados; etiqueta del reenvío.
 *   [PP-UI-AUTH6]  nada de auth en la URL ni en logs (fuente de la isla).
 *   [PP-UI-AUTH7]  la isla del form pesa ≤ 4 kB gz.
 *   [PP-UI-AUTH8]  CSS: sin colores literales; D-PP-23 (código primero en la PWA instalada) por `display-mode`.
 *   [PP-UI-AUTH9]  incorporación: sin sesión, denegada (H-ID-4), ya incorporada, precarga.
 *   [PP-UI-AUTH10] bienvenida: consultorios con próximo turno en AR, pedidos de vínculo pendientes, «Ir a mis turnos».
 *   [PP-UI-AUTH11] /portal/vincular: marca del consultorio (PP0-c), sin sesión, rechazos H-ID-4, otro email, lista,
 *                  vencida con WhatsApp, inválida.
 *   [CF6D-PORT1b]  CF6d QF-PORT: la página pinta la precarga de la ficha vinculada (la regla de privacidad se prueba contra
 *                  la base en `tests/integration/cf6d-port.test.ts`), editable y sin ningún aviso de error.
 */

const ext = vi.hoisted(() => ({
  mode: "link" as "link" | "otp",
  providers: ["google", "facebook"] as ("google" | "facebook")[],
  me: null as null | { id: string; email: string; fullName: string | null; isStaff: boolean; denied: null | "staff" | "platform-admin" | "disabled" },
  profile: null as null | Record<string, unknown>,
  hub: { status: "signed-out" } as unknown,
  pending: [] as Array<{ tenantSlug: string; tenantName: string; createdAt: Date }>,
  ctx: null as unknown,
  patient: null as null | { userId: string | null },
  /** CF6d QF-PORT: lo que devuelve la lectura de la ficha vinculada (`loadLinkedPatientPrefill`, un `$queryRaw`). */
  linked: [] as Array<{ firstName: string; lastName: string; documentId: string | null; phone: string | null; inSlug: boolean }>,
  redirects: [] as string[],
}));

// GA LOAD-PUB: el botón de la server action es una isla con `useFormStatus` (el react-dom de node_modules es el 18
// estable y no lo trae; en la app lo da el React canary de Next).
vi.mock("react-dom", async (orig) => ({
  ...(await orig<typeof import("react-dom")>()),
  useFormStatus: () => ({ pending: false, data: null, method: null, action: null }),
}));
vi.mock("@/lib/env", async (orig) => ({
  ...(await orig<typeof import("@/lib/env")>()),
  portalAuthMode: () => ext.mode,
}));
vi.mock("@/lib/oauth-providers-public", () => ({ visibleOAuthProviders: async () => ext.providers }));
vi.mock("@/lib/portal-auth", () => ({
  requestPortalCode: vi.fn(),
  verifyPortalCode: vi.fn(),
  requestPortalLink: vi.fn(),
}));
vi.mock("@/lib/portal-vincular", () => ({ submitPortalInvite: vi.fn() }));
vi.mock("@/app/(portal)/portal/incorporacion/actions", () => ({ completePortalOnboarding: vi.fn(), acceptPortalLegalUpdate: vi.fn() }));
// CF6c INT-W2 (W2-REV-2): la re-aceptación ofrece la hoja «Eliminar mi cuenta» (su action, como referencia).
vi.mock("@/lib/patient-user-profile", () => ({ requestAccountDeletion: vi.fn() }));
// CF6c INT-W3 (SUP-UI-PORT-H4): la hoja «Eliminar mi cuenta» importa también la supresión (frontera del server action).
vi.mock("@/lib/portal-erasure", () => ({ requestAccountErasure: vi.fn() }));
vi.mock("@/lib/portal-claim", () => ({ listPendingPortalLinkRequests: async () => ext.pending }));
vi.mock("@/lib/portal-identity-internal", () => ({
  getPortalUser: async () => ext.me,
  loadPortalHubContext: async () => ext.hub,
  loadPortalClinicContext: async () => ext.ctx,
}));
vi.mock("@/lib/db", () => ({
  prismaService: {
    patientUserProfile: { findUnique: async () => ext.profile },
    patient: { findFirst: async () => ext.patient },
    $queryRaw: async () => ext.linked,
  },
}));
class Redirect extends Error {}
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    ext.redirects.push(to);
    throw new Redirect(to);
  },
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
}));

import { renderToStaticMarkup } from "react-dom/server";
import { PortalSignIn } from "@/components/portal/auth/portal-sign-in";
import { EmailStep, WaitStep, portalWaitFocus } from "@/components/portal/auth/email-code-form";
import { PORTAL_AUTH_COPY, portalCodeDigits, portalResendLabel } from "@/components/portal/auth/auth-copy";
import { shortBookingWhen } from "@/components/portal/auth/auth-paths";
import { readExpiredInviteClaims } from "@/components/portal/auth/invite-claims";
import { makePortalInviteToken, PORTAL_INVITE_TTL_S, portalEmailHash } from "@/lib/portal-invite-token";
import OnboardingPage from "@/app/(portal)/portal/incorporacion/page";
import WelcomePage from "@/app/(portal)/portal/bienvenida/page";
import VincularPage from "@/app/(portal)/portal/vincular/page";
import { LEGAL_VERSION } from "@/lib/legal";

const ROOT = process.cwd();
const noop = () => {};

beforeEach(() => {
  ext.mode = "link";
  ext.providers = ["google", "facebook"];
  ext.me = null;
  ext.profile = null;
  ext.hub = { status: "signed-out" };
  ext.pending = [];
  ext.ctx = null;
  ext.patient = null;
  ext.linked = [];
  ext.redirects = [];
});

async function html(el: Promise<JSX.Element> | JSX.Element): Promise<string> {
  return renderToStaticMarkup(await el);
}
async function redirectOf(p: Promise<JSX.Element>): Promise<string> {
  await expect(p).rejects.toBeInstanceOf(Redirect);
  return ext.redirects.at(-1)!;
}
const me = (over: Partial<NonNullable<typeof ext.me>> = {}) =>
  (ext.me = { id: "u1", email: "lucia@test.local", fullName: "Lucía Fernández", isStaff: false, denied: null, ...over });

describe("[PP-UI-AUTH1..3] ingreso", () => {
  it("[PP-UI-AUTH1] con `link`: Google y Facebook al hub, link mágico, pie legal y R8; sin código", async () => {
    const h = await html(PortalSignIn({}));
    expect(h).toContain('action="/api/auth/oauth/google?next=%2Fportal"');
    expect(h).toContain('action="/api/auth/oauth/facebook?next=%2Fportal"');
    expect(h).toContain("Continuar con Facebook");
    expect(h).toContain(PORTAL_AUTH_COPY.linkCta);
    expect(h).not.toContain(PORTAL_AUTH_COPY.codeCta);
    expect(h).toContain(PORTAL_AUTH_COPY.heroTitle);
    expect(h).toContain('href="/terminos"');
    expect(h).toContain('href="/privacidad"');
    expect(h).toContain("Si trabajás en un consultorio, usá otro email para el portal de pacientes.");
    expect(h).toContain('href="/login"');
    expect(h.match(/<h1\b/g)?.length).toBe(1);
    expect(h).not.toMatch(/recuperaci|dolor|evoluci/i);
    expect(h).toMatch(/<input[^>]*autoComplete="email"/);
  });

  it("[PP-UI-AUTH2] con `otp`: el código (con «Prefiero un link»), y el email no viaja en ningún hidden ni query", async () => {
    ext.mode = "otp";
    const h = await html(PortalSignIn({}));
    expect(h).toContain(PORTAL_AUTH_COPY.codeCta);
    expect(h).toContain("Te mandamos un código por email");
    expect(h).not.toMatch(/código de \d números/);
    expect(h).toContain(PORTAL_AUTH_COPY.preferLink);
    expect(h).not.toContain(PORTAL_AUTH_COPY.linkCta);
    expect(h).toContain('data-mode="otp"');
    expect(h).not.toMatch(/method="get"/i);
  });

  it("[PP-UI-AUTH3] destino: ?c=/?n= como siempre; ?next= solo dentro del portal; ?error= traducido; sin proveedores no hay divisor", async () => {
    const c = await html(PortalSignIn({ searchParams: { c: "consultorio-sur", n: "documentos" } }));
    expect(c).toContain('action="/api/auth/oauth/google?next=%2Fportal%2Fc%2Fconsultorio-sur%2Fdocumentos"');
    const inPortal = await html(PortalSignIn({ searchParams: { next: "/portal/incorporacion" } }));
    expect(inPortal).toContain("next=%2Fportal%2Fincorporacion");
    for (const bad of ["https://evil.com", "//evil.com", "/dashboard", "/portal/../dashboard"]) {
      const h = await html(PortalSignIn({ searchParams: { next: bad } }));
      expect(h, bad).toContain('action="/api/auth/oauth/google?next=%2Fportal"');
    }
    const err = await html(PortalSignIn({ searchParams: { error: "algo-raro" } }));
    expect(err).toMatch(/role="alert"/);
    expect(err).not.toContain("algo-raro");
    ext.providers = [];
    const none = await html(PortalSignIn({}));
    expect(none).not.toContain("k-btn-social");
    expect(none).not.toContain(PORTAL_AUTH_COPY.dividerWeb);
  });
});

describe("[PP-UI-AUTH4..8] código", () => {
  const wait = (over: Partial<Parameters<typeof WaitStep>[0]> = {}) =>
    renderToStaticMarkup(
      <WaitStep
        kind="code"
        email="lucia@test.local"
        message="Si tu email puede usar el portal, te llega un código de 6 números. Vence en 10 minutos."
        code=""
        error={null}
        resent={false}
        secondsLeft={59}
        busyKey={null}
        social
        onChangeEmail={noop}
        onCode={noop}
        onVerify={noop}
        onResend={noop}
        {...over}
      />
    );

  it("[PP-UI-AUTH4] one-time-code, 6 celdas, reenviar a los 60 s, error único y R8; la espera no dice «te mandamos»", () => {
    const h = wait();
    expect(h).toMatch(/<input[^>]*autoComplete="one-time-code"/);
    expect(h).toMatch(/<input[^>]*inputMode="numeric"/);
    expect(h).toMatch(/<input[^>]*maxLength="20"/); // holgado: pegar «482 913» no se corta antes del filtro
    expect(h.match(/aria-hidden="true"><\/span>|aria-hidden="true">\d<\/span>/g)?.length).toBe(6);
    expect(h).toContain("Reenviar código en 0:59");
    expect(h).toMatch(/aria-disabled="true"[^>]*>Reenviar código en 0:59/);
    expect(h).toContain("Si trabajás en un consultorio, usá otro email para el portal de pacientes.");
    expect(h).toContain("También podés ingresar con Google o Facebook");
    expect(h).not.toMatch(/te mandamos/i);
    expect(h).not.toContain('role="alert"');

    const bad = wait({ code: "000000", error: PORTAL_AUTH_COPY.invalid, secondsLeft: 0 });
    expect(bad).toMatch(/role="alert"[^>]*>Código incorrecto o vencido</);
    expect(bad).toMatch(/>Reenviar código<\/button>/);
    expect(bad).not.toMatch(/aria-disabled="true"[^>]*>Reenviar código</);

    const again = wait({ resent: true });
    expect(again).toContain("te llega un código nuevo. El anterior ya no sirve.");
    expect(wait({ busyKey: "verify", code: "123456" })).toContain("Ingresando…");
    // Modo link: «Revisá tu email» sin el input del código.
    const link = wait({ kind: "link", message: "Si tu email está registrado…" });
    expect(link).not.toContain("one-time-code");
    expect(link).toContain("Reenviar el link en 0:59");
  });

  it("[PP-UI-AUTH4b] paso del email: «Enviando…» mientras pide; el error de formato con role=alert", () => {
    const busy = renderToStaticMarkup(
      <EmailStep mode="otp" email="x" error="Ingresá un email válido." busyKey="send" onEmail={noop} onCode={noop} onLink={noop} />
    );
    expect(busy).toContain("Enviando…");
    expect(busy).toMatch(/role="alert"[^>]*>Ingresá un email válido\.</);
    expect(busy).toMatch(/aria-invalid="true"/);
  });

  it("[PP-UI-AUTH5] dígitos: tolera espacios y guiones pegados; corta en 8 (PP-ZF1/ZA-1)", () => {
    expect(portalCodeDigits("482 913")).toBe("482913");
    expect(portalCodeDigits("482-913")).toBe("482913");
    expect(portalCodeDigits(" 4 8 2 9 1 3 7 5 9 ")).toBe("48291375");
    expect(portalCodeDigits("abc")).toBe("");
    expect(portalResendLabel(60)).toBe("Reenviar código en 1:00");
    expect(portalResendLabel(5)).toBe("Reenviar código en 0:05");
    expect(portalResendLabel(0)).toBe("Reenviar código");
  });

  it("[PP-UI-AUTH6] la isla no pone auth en la URL ni en logs", () => {
    for (const f of ["email-code-form.tsx", "onboarding-form.tsx", "auth-copy.ts"]) {
      const src = readFileSync(join(ROOT, "components/portal/auth", f), "utf8");
      expect(src, f).not.toMatch(/console\.|logger\./);
      expect(src, f).not.toMatch(/router\.(push|replace)|location\.(href|assign)|searchParams|URLSearchParams/);
      expect(src, f).not.toMatch(/method="get"/i);
    }
  });

  it("[PP-UI-AUTH7] la isla del form (con useLightSave, las actions como referencia y su CSS) pesa ≤ 4 kB gz", async () => {
    const { build } = await import("esbuild");
    const res = await build({
      entryPoints: [join(ROOT, "components/portal/auth/email-code-form.tsx")],
      bundle: true,
      minify: true,
      write: false,
      format: "esm",
      outdir: "/tmp/pp-ui-auth-island",
      platform: "browser",
      jsx: "automatic",
      loader: { ".css": "local-css" },
      // En el cliente las actions son referencias (`createServerReference`): no traen su código.
      external: ["react", "react/*", "react-dom", "next", "next/*"],
      alias: { "@": ROOT },
      plugins: [
        {
          name: "server-actions-as-references",
          setup(b) {
            b.onResolve({ filter: /^@\/lib\/portal-auth$/ }, (a) => ({ path: a.path, external: true }));
          },
        },
      ],
      logLevel: "silent",
    });
    const js = res.outputFiles.find((o) => o.path.endsWith(".js"))!;
    const size = gzipSync(Buffer.from(js.contents)).length;
    console.log(`[PP-UI-AUTH7] email-code-form ${size} B gz`);
    expect(size).toBeLessThanOrEqual(4096);
  });

  it("[PP-UI-AUTH8] CSS: solo tokens; en la PWA instalada el email (código) va primero", () => {
    const css = readFileSync(join(ROOT, "components/portal/auth/auth.module.css"), "utf8");
    expect(css.match(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|(?<![\w-])(?:white|black)(?![\w-])/gi) ?? []).toEqual([]);
    const pwa = css.slice(css.indexOf("@media (display-mode: standalone)"));
    expect(pwa).toMatch(/\.login > \.email \{\s*order: 1;/);
    expect(pwa).toMatch(/\.login > \.social \{\s*order: 3;/);
    expect(css).toMatch(/min-height: 50px/);
    expect(css).toMatch(/prefers-reduced-motion: reduce/);
  });
});

describe("[PP-UI-AUTH9] /portal/incorporacion", () => {
  it("sin sesión → ingreso que vuelve acá (solo el path, nada de auth)", async () => {
    const to = await redirectOf(OnboardingPage({ searchParams: { next: "/portal/c/sur" } }));
    expect(to).toBe("/portal?next=%2Fportal%2Fincorporacion%3Fnext%3D%252Fportal%252Fc%252Fsur");
  });

  it("H-ID-4: «Esta cuenta es del equipo» solo para staff; superadmin y deshabilitada → «no puede usar el portal»", async () => {
    me({ denied: "staff", isStaff: true });
    const staff = await html(OnboardingPage({}));
    expect(staff).toContain("Esta cuenta es del equipo");
    expect(staff).toContain("Cerrar sesión");
    for (const reason of ["platform-admin", "disabled"] as const) {
      me({ denied: reason, isStaff: true });
      const h = await html(OnboardingPage({}));
      expect(h, reason).toContain("Esta cuenta no puede usar el portal de pacientes");
      expect(h, reason).not.toContain("es del equipo");
      expect(h, reason).not.toContain("Crear mi cuenta");
    }
  });

  it("ya incorporada → al destino (saneado)", async () => {
    me();
    // CF6c LEG-GATE (C-LEG4): el gate compara por versión; sin `termsVersion` (imposible en la base) sería «outdated».
    ext.profile = { termsAcceptedAt: new Date(), termsVersion: LEGAL_VERSION, updatedAt: new Date() };
    expect(await redirectOf(OnboardingPage({ searchParams: { next: "/portal/c/sur" } }))).toBe("/portal/c/sur");
    expect(await redirectOf(OnboardingPage({ searchParams: { next: "https://evil.com" } }))).toBe("/portal");
  });

  it("[CF6-INT-W2-1] aceptó otra versión: re-aceptación liviana + la salida «dar de baja» fuera del gate (W2-REV-2)", async () => {
    me();
    ext.profile = { termsAcceptedAt: new Date(), termsVersion: "2026-01-15", updatedAt: new Date() };
    const h = await html(OnboardingPage({ searchParams: { next: "/portal/c/sur" } }));
    expect(h).toContain("Actualizamos los Términos y la Política de privacidad");
    expect(h).toContain("Aceptar y seguir");
    expect(h).not.toContain('id="ob-documentId"');
    // Quien no acepta puede irse sin aceptar: la hoja «Eliminar mi cuenta» de BC4 (en /portal/ajustes queda detrás del gate).
    expect(h).toContain("¿No estás de acuerdo con la versión nueva?");
    expect(h).toContain("Eliminar mi cuenta");
    expect(h.indexOf("Aceptar y seguir")).toBeLessThan(h.indexOf("Eliminar mi cuenta"));
    // La incorporación completa (sin aceptación previa) no la ofrece: ahí no hay nada que rechazar todavía.
    ext.profile = null;
    expect(await html(OnboardingPage({}))).not.toContain("Eliminar mi cuenta");
  });

  it("cuenta nueva: precarga el nombre de Google, casilla de Términos sin tildar, «Crear mi cuenta»", async () => {
    me();
    const h = await html(OnboardingPage({}));
    expect(h).toContain("Completá tus datos");
    expect(h).toMatch(/id="ob-firstName"[^>]*value="Lucía"/);
    expect(h).toMatch(/id="ob-lastName"[^>]*value="Fernández"/);
    expect(h).toMatch(/type="checkbox"(?![^>]*checked)/);
    expect(h).toContain('href="/terminos"');
    expect(h).toContain("Crear mi cuenta");
    expect(h).toContain("Ingresaste como lucia@test.local");
    // Con fila previa (sin términos) precarga lo de la cuenta, no lo de Google.
    ext.profile = {
      firstName: "Lu",
      lastName: "F",
      documentId: "34567890",
      phone: "1150234417",
      dateOfBirth: new Date("1990-05-04T00:00:00.000Z"),
      termsAcceptedAt: null,
      updatedAt: new Date("2026-11-10T12:00:00.000Z"),
    };
    const pre = await html(OnboardingPage({}));
    expect(pre).toMatch(/id="ob-firstName"[^>]*value="Lu"/);
    expect(pre).toMatch(/id="ob-documentId"[^>]*value="34567890"/);
  });

  it("[CF6D-PORT1b] precarga de la ficha vinculada: nombre, apellido, DNI y celular editables, sin avisos de error", async () => {
    me();
    ext.linked = [{ firstName: "Lucía", lastName: "Fernández Paz", documentId: "34.567.890", phone: "+5491150234417", inSlug: false }];
    const h = await html(OnboardingPage({}));
    expect(h).toMatch(/id="ob-firstName"[^>]*value="Lucía"/);
    expect(h).toMatch(/id="ob-lastName"[^>]*value="Fernández Paz"/);
    expect(h).toMatch(/id="ob-documentId"[^>]*value="34.567.890"/);
    expect(h).toMatch(/id="ob-phone"[^>]*value="11 5023-4417"/);
    expect(h).not.toMatch(/readOnly|readonly|disabled=""/);
    expect(h).not.toContain('role="alert"');
    expect(h).toContain("Crear mi cuenta");
  });

  // Hallazgo 158 (W4R-4): todo el portal redirige a la incorporación hasta completarla; quien entró con la cuenta
  // equivocada tiene que poder salir sin cargar DNI ni borrar cookies. POST nativo a la salida de sesión (sin JS),
  // fuera del form de los datos (un form anidado no es HTML válido) y con target de 44 (`linkBtn`).
  it("[PP-ZF4-2] «Usar otra cuenta» debajo de «Ingresaste como…»: POST a la salida de sesión con next al hub", async () => {
    me();
    const h = await html(OnboardingPage({}));
    const at = h.indexOf("Ingresaste como lucia@test.local");
    const m = /<form action="\/api\/auth\/sign-out\?next=%2Fportal" method="post"[^>]*>\s*<button type="submit" class="([^"]*)"[^>]*>Usar otra cuenta<\/button>\s*<\/form>/.exec(h);
    expect(m, h.slice(at)).not.toBeNull();
    expect(m!.index).toBeGreaterThan(at);
    expect(m![1]).toContain("linkBtn");
    // No anidado: el form de los datos («Crear mi cuenta») cierra antes de que abra el de la salida.
    expect(h.slice(h.indexOf("Crear mi cuenta"), m!.index)).toContain("</form>");
  });
});

describe("[PP-UI-AUTH10] /portal/bienvenida", () => {
  it("consultorios con su próximo turno (AR), pedidos pendientes y «Ir a mis turnos» al destino", async () => {
    me();
    ext.profile = { firstName: "Lucía" };
    const now = new Date();
    // Hoy a las 21:00 UTC = 18:00 AR (si ya pasó, igual sirve para la etiqueta: es una fecha de hoy en AR).
    const todayAt18AR = new Date(`${new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Buenos_Aires" }).format(now)}T21:00:00.000Z`);
    ext.hub = {
      status: "ok",
      install: { scope: "hub", manifest: "/portal/manifest.webmanifest", pwaScope: "/portal/" },
      clinics: [
        { slug: "sur", name: "Kine Sur", palette: "sky", logoUrl: null, canBook: true, nextBooking: { id: "b1", scheduledForIso: todayAt18AR.toISOString(), durationMin: 45, status: "CONFIRMED", serviceName: "x", practitionerName: "y" } },
        { slug: "norte", name: "Osteo Norte", palette: "sky", logoUrl: "/norte/logo", canBook: false, nextBooking: null },
      ],
    };
    ext.pending = [{ tenantSlug: "oeste", tenantName: "Centro Oeste", createdAt: new Date() }];
    const h = await html(WelcomePage({ searchParams: { next: "/portal/c/sur" } }));
    expect(h).toContain("¡Listo, Lucía!");
    expect(h).toContain('href="/portal/c/sur"');
    expect(h).toContain("Próximo turno: hoy, 18:00");
    expect(h).toContain("Sin turnos próximos");
    expect(h).toContain("Le pedimos a Centro Oeste que te vincule.");
    expect(h).toContain("Ir a mis turnos");
    expect(h).toMatch(/href="\/portal\/c\/sur"[^>]*>Ir a mis turnos/);
    // Sin nada: la cuenta está lista y cómo conseguir la invitación.
    ext.hub = { status: "ok", clinics: [], install: { scope: "hub", manifest: "", pwaScope: "" } };
    ext.pending = [];
    const empty = await html(WelcomePage({}));
    expect(empty).toContain("Tu cuenta está lista.");
    expect(empty).toContain("pedile que te invite");
  });

  it("shortBookingWhen: hoy / mañana / día y número, en hora de Argentina aunque el server corra en UTC", () => {
    const now = new Date("2026-11-11T13:00:00.000Z"); // 10:00 AR del miércoles 11
    expect(shortBookingWhen("2026-11-11T21:00:00.000Z", now)).toBe("hoy, 18:00");
    expect(shortBookingWhen("2026-11-12T02:30:00.000Z", now)).toBe("hoy, 23:30"); // 12 en UTC, 11 en AR
    expect(shortBookingWhen("2026-11-12T11:30:00.000Z", now)).toBe("mañana, 8:30");
    expect(shortBookingWhen("2026-11-16T11:30:00.000Z", now)).toBe("lunes 16, 8:30");
  });
});

describe("[PP-UI-AUTH11] /portal/vincular", () => {
  const ctx = {
    slug: "palermo",
    name: "Kine Palermo",
    vertical: "KINESIOLOGY",
    palette: "mint",
    logoUrl: "/palermo/logo?v=1",
    contact: { whatsapp: "11 5023-4417", phone: "011 4555-1234" },
    windows: { cancelMinMinutes: null, rescheduleMinMinutes: null },
    dayReminderHour: null,
    payments: { policyMode: "OPTIONAL", planPaymentMode: "PER_BOOKING", mpConnected: true },
    modules: ["planes"],
    bookingOpen: true,
    surfacesOpen: true,
  };
  const token = () => makePortalInviteToken({ patientId: "p1", tenantId: "t1", email: "lucia@test.local" });

  it("PP0-c sin sesión: la marca del consultorio (sin la de la plataforma) y el ingreso que vuelve a la invitación", async () => {
    ext.ctx = ctx;
    const t = token();
    const h = await html(VincularPage({ searchParams: { t } }));
    expect(h).toContain('data-palette="mint"');
    expect(h).toContain("Kine Palermo te invita a su portal de pacientes");
    expect(h).toContain("Portal de pacientes de Kine Palermo");
    expect(h).not.toContain("Portal de pacientes</"); // sin el link de la marca de la plataforma
    expect(h).not.toMatch(/aria-label="[^"]*· Portal de pacientes"/);
    expect(h).toContain("Pagar con Mercado Pago");
    expect(h).toContain(`next=${encodeURIComponent(`/portal/vincular?t=${t}`)}`);
    expect(h).toContain("Entrá con el email al que te llegó la invitación.");
  });

  it("H-ID-4: staff → «es del equipo»; superadmin y deshabilitada → «no puede usar el portal»", async () => {
    ext.ctx = ctx;
    me({ denied: "staff", isStaff: true });
    expect(await html(VincularPage({ searchParams: { t: token() } }))).toContain("Esta cuenta es del equipo");
    for (const reason of ["platform-admin", "disabled"] as const) {
      me({ denied: reason, isStaff: true });
      const h = await html(VincularPage({ searchParams: { t: token() } }));
      expect(h, reason).toContain("Esta cuenta no puede usar el portal de pacientes");
      expect(h, reason).not.toContain("es del equipo");
      expect(h, reason).not.toContain("Aceptar invitación");
    }
  });

  it("otro email → sin form; lista → «Aceptar invitación» con la cuenta y el vencimiento; ya vinculada → al consultorio", async () => {
    ext.ctx = ctx;
    me({ email: "otra@test.local" });
    const other = await html(VincularPage({ searchParams: { t: token() } }));
    expect(other).toContain("Esta invitación es para otro email");
    expect(other).not.toContain("Aceptar invitación");

    me();
    ext.patient = { userId: null };
    const ready = await html(VincularPage({ searchParams: { t: token() } }));
    expect(ready).toContain("Aceptar invitación");
    expect(ready).toContain("Lucía Fernández");
    expect(ready).toContain("No soy yo · usar otra cuenta");
    expect(ready).toMatch(/La invitación vence el \S+ \d+ de \S+\./);
    expect(portalEmailHash("Lucia@Test.local ")).toBe(portalEmailHash("lucia@test.local"));

    ext.patient = { userId: "u1" };
    expect(await html(VincularPage({ searchParams: { t: token() } }))).toContain('href="/portal/c/palermo"');
  });

  it("vencida: con la marca y WhatsApp/teléfono del consultorio; un token alterado no da marca", async () => {
    ext.ctx = ctx;
    const old = makePortalInviteToken({ patientId: "p1", tenantId: "t1", email: "lucia@test.local" }, Date.now() - (PORTAL_INVITE_TTL_S + 60) * 1000);
    expect(readExpiredInviteClaims(old)?.tenantId).toBe("t1");
    const h = await html(VincularPage({ searchParams: { t: old } }));
    expect(h).toContain("Esta invitación ya venció");
    expect(h).toContain("Pedile a Kine Palermo que te mande una nueva.");
    expect(h).toContain('href="https://wa.me/5491150234417?text=');
    expect(h).toContain('href="tel:01145551234"');
    expect(h).toContain('data-palette="mint"');

    const [payload, mac] = old.split(".");
    const forged = `${payload}.${mac.slice(0, -2)}xx`;
    expect(readExpiredInviteClaims(forged)).toBeNull();
    expect(readExpiredInviteClaims(token())).toBeNull(); // vigente: no es «vencida»
    const generic = await html(VincularPage({ searchParams: { t: "basura" } }));
    expect(generic).toContain("Esta invitación ya venció");
    expect(generic).not.toContain("data-palette");
    expect(generic).not.toContain("wa.me");
  });
});

// ── PP-ZF1 (cierre de PP): hallazgos ZB-2, ZB-16 y ZB-7 de `wip-20/pp-z-findings.md` ───────────────────────────────
describe("[PP-ZF1] ingreso y bienvenida (ZB-2, ZB-16, ZB-7)", () => {
  const waitCode = (over: Partial<Parameters<typeof WaitStep>[0]> = {}) =>
    renderToStaticMarkup(
      <WaitStep
        kind="code"
        email="lucia@test.local"
        message="Si tu email puede usar el portal, te llega un código. Vence en 10 minutos."
        code=""
        error={null}
        resent={false}
        secondsLeft={59}
        busyKey={null}
        social={false}
        onChangeEmail={noop}
        onCode={noop}
        onVerify={noop}
        onResend={noop}
        {...over}
      />
    );

  it("[PP-ZF1-ZB2] en la espera del código el foco va al input (no al título) y el input anuncia el paso", () => {
    // El efecto de la isla enfoca lo que dice `portalWaitFocus`: el input en el código, el título en el link.
    expect(portalWaitFocus("code")).toBe("code");
    expect(portalWaitFocus("link")).toBe("title");
    expect(portalWaitFocus("email")).toBeNull();
    const h = waitCode();
    // Sin `autoFocus` compitiendo con el efecto, y la respuesta del server en la descripción del input (el lector de
    // pantalla la lee al recibir el foco, igual que antes con el título).
    expect(h).not.toMatch(/<input[^>]*autofocus/i);
    expect(h).toMatch(/<p id="portal-code-lead"[^>]*>Si tu email puede usar el portal, te llega un código\./);
    expect(h).toMatch(/<input[^>]*id="portal-code"[^>]*aria-describedby="portal-code-lead portal-code-help"/);
    expect(waitCode({ error: "Código incorrecto o vencido" })).toMatch(
      /aria-describedby="portal-code-lead portal-code-help portal-code-err"/
    );
    // El título sigue enfocable (lo usa la espera del link).
    expect(h).toMatch(/<h2 tabindex="-1"[^>]*>Revisá tu email/i);
  });

  it("[PP-ZF1-ZB16] la pista R8 sale una sola vez en la pantalla del código", async () => {
    const r8 = PORTAL_AUTH_COPY.staffHint;
    // /portal: el pie (`PortalSignInFoot`) la trae; la espera no la repite.
    ext.mode = "otp";
    const page = await html(PortalSignIn({}));
    expect(page.split(r8).length - 1).toBe(1);
    expect(waitCode({ staffHint: false })).not.toContain(r8);
    // /portal/vincular no tiene ese pie: ahí la espera la sigue diciendo (una vez).
    expect(waitCode().split(r8).length - 1).toBe(1);
    // La isla se la pasa a la espera solo cuando el pie no está (`staffHintInFoot`).
    const src = readFileSync(join(process.cwd(), "components/portal/auth/email-code-form.tsx"), "utf8");
    expect(src).toContain("staffHint={!staffHintInFoot}");
    const signIn = readFileSync(join(process.cwd(), "components/portal/auth/portal-sign-in.tsx"), "utf8");
    expect(signIn).toMatch(/<PortalSignInOptions[\s\S]*?staffHintInFoot\s*\/>/);
  });

  it("[PP-ZF1-1g] el código se pinta en 6 celdas que crecen hasta 8; «Ingresar» se habilita desde 6", () => {
    const cells = (h: string) => h.match(/aria-hidden="true"><\/span>|aria-hidden="true">\d<\/span>/g)?.length;
    expect(cells(waitCode())).toBe(6);
    expect(cells(waitCode({ code: "482913" }))).toBe(6);
    expect(cells(waitCode({ code: "4829137" }))).toBe(7);
    expect(cells(waitCode({ code: "48291375" }))).toBe(8);
    expect(waitCode({ code: "48291" })).toMatch(/aria-disabled="true"[^>]*>Ingresar</);
    expect(waitCode({ code: "482913" })).not.toMatch(/aria-disabled="true"[^>]*>Ingresar</);
    // El texto de la espera es el del server: sin «6 números».
    expect(waitCode()).not.toMatch(/\d números/);
  });

  it("[PP-ZF1-ZB7] bienvenida: las iniciales con la paleta del consultorio y el logo con el radio del hub", async () => {
    me();
    ext.profile = { firstName: "Lucía" };
    ext.hub = {
      status: "ok",
      install: { scope: "hub", manifest: "/portal/manifest.webmanifest", pwaScope: "/portal/" },
      clinics: [
        { slug: "os", name: "Osteo Sur", palette: "mint", logoUrl: null, canBook: true, nextBooking: null },
        { slug: "norte", name: "Kine Norte", palette: "coral", logoUrl: "/norte/logo", canBook: false, nextBooking: null },
      ],
    };
    const h = await html(WelcomePage({}));
    // Mismo componente que el hub (`HubClinicLogo`): `data-palette` del consultorio en la marca, iniciales debajo del logo.
    expect(h).toMatch(/<span class="[^"]*logo[^"]*" data-palette="mint"[^>]*>OS<\/span>/);
    expect(h).toMatch(/data-palette="coral"[^>]*>KN<img src="\/norte\/logo"/);
  });
});
