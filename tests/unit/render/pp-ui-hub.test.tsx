/**
 * [PP-UI-HUB] Hub del portal del paciente (W4): layout raíz mínimo, layout del hub, Inicio (`/portal`) y Consultorios
 * (`/portal/consultorios`), con los estados del prototipo aprobado (`design_source/pp0/hub.html`).
 *
 * Se montan las pages y layouts REALES (render sin jsdom). Solo se mockea la frontera: la lectura de la sesión y del
 * contexto (`loadPortalHubContext`, `getVerifiedSessionUser`, los pedidos de vínculo), la cookie, `redirect`, el
 * ingreso de UI-AUTH (otra sesión, con sus tests) y el `SwRegister` (para VER que se monta: en el server devuelve null).
 *
 * Lo que fija:
 *   - [PP-UI-HUB1] fechas AR puras (hoy / mañana / día de la semana / más lejos) con cualquier TZ del host;
 *   - [PP-UI-HUB2] sin sesión → `PortalSignIn` SIN marco del hub, sin barra y sin SW;
 *   - [PP-UI-HUB3] rechazada (H-ID-4): «Esta cuenta es del equipo» SOLO con `staff`; superadmin/deshabilitada el otro
 *     copy; las dos con «Cerrar sesión»; sin barra ni SW;
 *   - [PP-UI-HUB4] con sesión: barra `portalHubNav()` (4 pestañas, hrefs de portal-paths), flotante y oculta al bajar
 *     por defecto (PP0-a), la preferencia de `ks_ui` manda, SW montado (H-PWA-3), avatar a Perfil;
 *   - [PP-UI-HUB5] Inicio: próximos turnos de todos los consultorios ordenados, con la paleta de cada uno y link al
 *     detalle; «Sacar turno» directo / hoja / nada según `canBook`; vacío; sin consultorios; pedido de vínculo (R1);
 *     tarjeta «Instalar» con el nombre de la app según D-PP-16;
 *   - [PP-UI-HUB6] Consultorios: tarjetas con logo (iniciales debajo), próximo turno y «Sacar turno» solo con `canBook`;
 *   - [PP-UI-HUB7] metadata (H-PWA-2): manifest por D-PP-16, `themeColor` del hub, root con el manifest del hub;
 *   - [PP-UI-HUB8] incorporación: con sesión y sin Términos aceptados, el layout redirige a `/portal/incorporacion`;
 *   - [PP-UI-HUB9] carga y error.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PortalHubContext } from "@/lib/portal-identity-internal";

const st = vi.hoisted(() => ({
  hub: { status: "signed-out" } as PortalHubContext,
  user: null as null | { id: string; email: string | null; emailConfirmedAt: string | null; fullName: string | null },
  pending: [] as Array<{ tenantSlug: string; tenantName: string; createdAt: Date }>,
  cookie: undefined as string | undefined,
  needsOnboarding: false,
  hubCalls: 0,
  // W5-EA-1: la fila de `PatientUserProfile` que lee `loadHubViewer` (el nombre de la incorporación).
  profile: null as null | { firstName: string | null; lastName?: string | null },
  profileWhere: [] as unknown[],
}));

// React `cache()` solo existe en el build react-server que empaqueta Next: acá, pass-through (como integration-setup).
// GA LOAD-PUB: el botón de la server action es una isla con `useFormStatus` (el react-dom de node_modules es el 18
// estable y no lo trae; en la app lo da el React canary de Next).
vi.mock("react-dom", async (orig) => ({
  ...(await orig<typeof import("react-dom")>()),
  useFormStatus: () => ({ pending: false, data: null, method: null, action: null }),
}));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/portal-identity-internal", async (orig) => ({
  ...(await orig<typeof import("@/lib/portal-identity-internal")>()),
  loadPortalHubContext: async () => {
    st.hubCalls++;
    return st.hub;
  },
}));
vi.mock("@/lib/session-user", () => ({ getVerifiedSessionUser: async () => st.user, getSessionUser: async () => st.user }));
vi.mock("@/lib/portal-claim", () => ({ listPendingPortalLinkRequests: async () => st.pending }));
vi.mock("@/lib/portal", () => ({ searchMyPortalPatients: vi.fn() }));
vi.mock("@/lib/db", () => ({
  prismaService: {
    patientUserProfile: {
      findUnique: async (args: { where: unknown }) => {
        st.profileWhere.push(args.where);
        return st.profile;
      },
    },
  },
}));
vi.mock("@/components/portal/auth/onboarding-gate", () => ({ portalNeedsOnboarding: async () => st.needsOnboarding }));
vi.mock("@/components/portal/auth/portal-sign-in", () => ({
  PortalSignIn: ({ searchParams }: { searchParams?: Record<string, unknown> }) => (
    <div data-test-sign-in={JSON.stringify(searchParams ?? {})}>INGRESO</div>
  ),
}));
vi.mock("@/components/pwa/sw-register", () => ({ SwRegister: () => <i data-test-sw="" /> }));
vi.mock("next/headers", () => ({
  cookies: () => ({ get: (n: string) => (n === "ks_ui" && st.cookie ? { name: n, value: st.cookie } : undefined) }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/portal",
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));

import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import RootLayout, { metadata as rootMetadata, viewport as rootViewport } from "@/app/(portal)/portal/layout";
import HubLayout, { generateMetadata, viewport as hubViewport } from "@/app/(portal)/portal/(hub)/layout";
import HubHome from "@/app/(portal)/portal/(hub)/page";
import HubClinics from "@/app/(portal)/portal/(hub)/consultorios/page";
import HubLoading from "@/app/(portal)/portal/(hub)/loading";
import HubError from "@/app/(portal)/portal/(hub)/error";
import HubTemplate from "@/app/(portal)/portal/(hub)/template";
import { arDayDiff, hubDateTile, hubGreetingDate, hubNextLine, hubWhen, viewerInitials } from "@/components/portal/hub/hub-format";
import { portalPwaColors } from "@/lib/portal-pwa";
import { DEFAULT_PALETTE } from "@/lib/brand-palettes";

type Clinic = Extract<PortalHubContext, { status: "ok" }>["clinics"][number];

const clinic = (over: Partial<Clinic> & { slug: string }): Clinic => ({
  name: `Consultorio ${over.slug}`,
  palette: "sky",
  logoUrl: null,
  canBook: true,
  nextBooking: null,
  ...over,
});
const booking = (id: string, iso: string, status: "PENDING" | "CONFIRMED" = "CONFIRMED") => ({
  id,
  scheduledForIso: iso,
  durationMin: 45,
  status,
  serviceName: `Servicio ${id}`,
  practitionerName: `Lic. ${id}`,
});
const ok = (clinics: Clinic[]): PortalHubContext => ({
  status: "ok",
  clinics,
  install:
    clinics.length === 1
      ? { scope: "clinic", slug: clinics[0].slug, manifest: `/portal/c/${clinics[0].slug}/manifest.webmanifest`, pwaScope: `/portal/c/${clinics[0].slug}/` }
      : { scope: "hub", manifest: "/portal/manifest.webmanifest", pwaScope: "/portal/" },
});

const html = async (el: Promise<ReactElement> | ReactElement) => renderToStaticMarkup(await el);
const page = (sp: Record<string, string> = {}) => html(HubHome({ searchParams: sp }));
const layout = (children: ReactElement = <p>contenido</p>) => html(HubLayout({ children }));

beforeEach(() => {
  st.hub = { status: "signed-out" };
  st.user = { id: "u1", email: "Lucia@Mail.com", emailConfirmedAt: "2026-01-01", fullName: "Lucía Fernández" };
  st.pending = [];
  st.cookie = undefined;
  st.needsOnboarding = false;
  st.hubCalls = 0;
  st.profile = null;
  st.profileWhere = [];
});

describe("[PP-UI-HUB1] fechas del hub en hora AR", () => {
  // 10-nov-2026 22:30 AR = 11-nov 01:30 UTC: en un host UTC «hoy» sería el 11. Tiene que seguir siendo martes 10.
  const now = new Date("2026-11-11T01:30:00Z");
  it("saludo y diferencia de días por clave AR, no por el reloj del host", () => {
    expect(hubGreetingDate(now)).toBe("Martes 10 de noviembre");
    expect(arDayDiff(new Date("2026-11-11T02:59:00Z"), now)).toBe(0); // 23:59 AR del 10
    expect(arDayDiff(new Date("2026-11-11T03:00:00Z"), now)).toBe(1); // 00:00 AR del 11
  });
  it("hoy / mañana / esta semana / más lejos", () => {
    expect(hubWhen(new Date("2026-11-11T02:00:00Z"), now)).toBe("hoy, 23:00");
    expect(hubWhen(new Date("2026-11-11T12:30:00Z"), now)).toBe("mañana, 9:30");
    expect(hubWhen(new Date("2026-11-16T11:30:00Z"), now)).toBe("lunes 16, 8:30");
    expect(hubWhen(new Date("2026-12-03T11:30:00Z"), now)).toBe("3 de diciembre, 8:30");
    expect(hubNextLine(null, now)).toBe("Sin turnos próximos");
    expect(hubNextLine("2026-11-11T12:30:00Z", now)).toBe("Próximo turno: mañana, 9:30");
  });
  it("baldosa: «Hoy» o el mes corto, sin el punto de ICU", () => {
    expect(hubDateTile(new Date("2026-11-11T02:00:00Z"), now)).toEqual({ top: "Hoy", day: "10", weekday: "mar", today: true });
    expect(hubDateTile(new Date("2026-11-12T13:30:00Z"), now)).toEqual({ top: "Nov", day: "12", weekday: "jue", today: false });
  });
  it("iniciales del avatar", () => {
    expect(viewerInitials("Lucía Fernández", "x@y.z")).toBe("LF");
    expect(viewerInitials("  ana ", null)).toBe("A");
    expect(viewerInitials(null, "zoe@x.com")).toBe("Z");
  });
});

describe("[PP-UI-HUB2] /portal sin sesión", () => {
  it("la page delega en PortalSignIn con los searchParams; el layout no agrega marco, barra ni SW", async () => {
    const out = await page({ c: "palermo", n: "documentos" });
    expect(out).toContain("INGRESO");
    expect(out).toContain("palermo");
    const frame = await layout(<p>contenido</p>);
    expect(frame).toBe("<p>contenido</p>");
  });
  it("Consultorios sin sesión manda al ingreso", async () => {
    await expect(HubClinics()).rejects.toThrow("REDIRECT:/portal");
  });
  it("[PP-W4F7] W4R-7: Consultorios sin sesión → ingreso con ?next= de vuelta a Consultorios", async () => {
    await expect(HubClinics()).rejects.toThrow(/^REDIRECT:\/portal\?next=%2Fportal%2Fconsultorios$/);
  });
});

describe("[PP-UI-HUB3] cuenta rechazada (H-ID-4)", () => {
  it("staff: «Esta cuenta es del equipo» + salir", async () => {
    st.hub = { status: "denied", reason: "staff" };
    const out = await page();
    expect(out).toContain("Esta cuenta es del equipo");
    expect(out).toContain('action="/api/auth/sign-out?next=%2Fportal"');
    expect(out).toContain("Cerrar sesión");
  });
  it.each(["platform-admin", "disabled"] as const)("%s: NO dice «del equipo»", async (reason) => {
    st.hub = { status: "denied", reason };
    const out = await page();
    expect(out).toContain("Esta cuenta no puede usar el portal de pacientes");
    expect(out).not.toContain("del equipo");
    expect(out).toContain("Cerrar sesión");
  });
  it("el marco no tiene barra ni SW", async () => {
    st.hub = { status: "denied", reason: "staff" };
    const frame = await layout();
    expect(frame).not.toContain("<nav");
    expect(frame).not.toContain("data-test-sw");
  });
});

describe("[PP-UI-HUB4] marco con sesión", () => {
  beforeEach(() => {
    st.hub = ok([clinic({ slug: "palermo" }), clinic({ slug: "belgrano" })]);
  });
  // GA SET-3P (C-SET23): tres pestañas; Perfil y Ajustes se juntaron en «Mi cuenta».
  it("barra del hub (3 pestañas de portalHubNav), flotante y oculta al bajar por defecto, SW montado", async () => {
    const out = await layout();
    const nav = out.slice(out.indexOf("<nav"), out.indexOf("</nav>"));
    for (const [href, label] of [
      ["/portal", "Inicio"],
      ["/portal/consultorios", "Consultorios"],
      ["/portal/perfil", "Mi cuenta"],
    ]) {
      expect(nav).toContain(`href="${href}"`);
      expect(nav).toContain(label);
    }
    expect(nav).toContain('data-variant="floating"');
    expect(nav).toContain("data-autohide");
    expect(out).toContain("data-test-sw");
    // Avatar a Mi cuenta (GA SET-3P) + pie del riel con la cuenta.
    expect(out).toMatch(/<a[^>]*aria-label="Mi cuenta"[^>]*href="\/portal\/perfil"/);
    expect(out).toContain("LF");
    expect(out).toContain("lucia@mail.com");
    expect(out).toContain("<p>contenido</p>");
  });
  it("PP0-a: la preferencia del dispositivo (`ks_ui`) manda", async () => {
    st.cookie = "v1:tier=auto&bar=fixed&hide=0&chrome=sidebar&rail=1";
    const nav = await layout();
    expect(nav).toContain('data-variant="fixed"');
    expect(nav).not.toContain("data-autohide");
  });
  it("el layout y la page comparten la lectura (una por request con el cache() de React)", async () => {
    // Sin el memo serían 3 lecturas (metadata, layout, page). Acá `cache` es pass-through: se afirma que el layout
    // pasa por `loadHubContext` (memoizada) y no por `loadPortalHubContext` directo, leyendo el import.
    const src = (await import("node:fs")).readFileSync("app/(portal)/portal/(hub)/layout.tsx", "utf8");
    expect(src).toContain("loadHubContext");
    expect(src).not.toMatch(/import\s*{[^}]*loadPortalHubContext/);
  });
});

describe("[PP-UI-HUB5] Inicio con sesión", () => {
  it("próximos turnos de todos los consultorios, ordenados, con la paleta de cada uno y link al detalle", async () => {
    st.hub = ok([
      clinic({ slug: "palermo", name: "Kine Palermo", palette: "mint", nextBooking: booking("b2", "2099-11-16T11:30:00Z", "PENDING") }),
      clinic({ slug: "belgrano", name: "Osteo Belgrano", nextBooking: booking("b1", "2099-11-12T13:30:00Z") }),
      clinic({ slug: "nunez", nextBooking: null }),
    ]);
    const out = await page();
    expect(out).toContain("Hola, Lucía");
    const b1 = out.indexOf('href="/portal/c/belgrano/turnos/b1"');
    const b2 = out.indexOf('href="/portal/c/palermo/turnos/b2"');
    expect(b1).toBeGreaterThan(-1);
    expect(b2).toBeGreaterThan(b1);
    expect(out).toMatch(/href="\/portal\/c\/palermo\/turnos\/b2"[^>]*data-palette="mint"|data-palette="mint"[^>]*href="\/portal\/c\/palermo\/turnos\/b2"/);
    expect(out).toContain("Servicio b1");
    expect(out).toContain("Lic. b1");
    expect(out).toContain("Confirmado");
    expect(out).toContain("A confirmar");
    // Dos consultorios que dan turnos → la hoja «¿En qué consultorio?» con los dos turneros.
    expect(out).toContain("¿En qué consultorio?");
    expect(out).toContain('href="/c/palermo/booking"');
    expect(out).toContain('href="/c/belgrano/booking"');
    // Columna de escritorio.
    expect(out).toContain("Tus consultorios");
    expect(out).toContain('href="/portal/c/nunez"');
  });
  it("vacío: «No tenés turnos próximos» y, con un solo consultorio que da turnos, link directo", async () => {
    st.hub = ok([clinic({ slug: "palermo" }), clinic({ slug: "cerrado", canBook: false })]);
    const out = await page();
    expect(out).toContain("No tenés turnos próximos");
    expect(out).toContain('href="/c/palermo/booking"');
    expect(out).not.toContain('href="/c/cerrado/booking"');
    expect(out).not.toContain("¿En qué consultorio?");
  });
  it("ningún consultorio da turnos: no se ofrece «Sacar turno»", async () => {
    st.hub = ok([clinic({ slug: "cerrado", canBook: false })]);
    const out = await page();
    expect(out).not.toContain("Sacar turno");
    expect(out).not.toContain("/booking");
  });
  it("sin consultorios: el vacío con el email y «Buscar»", async () => {
    st.hub = ok([]);
    const out = await page({ buscar: "nada" });
    expect(out).toContain("Todavía no tenés consultorios");
    expect(out).toContain("lucia@mail.com");
    expect(out).toContain("No encontramos consultorios nuevos con tu email");
    expect(out).not.toContain("Próximos turnos");
  });
  it("R1: pedido de vínculo pendiente (uno por consultorio, no el de uno ya vinculado)", async () => {
    st.hub = ok([clinic({ slug: "palermo", name: "Kine Palermo" })]);
    st.pending = [
      { tenantSlug: "sur", tenantName: "Consultorio Sur", createdAt: new Date() },
      { tenantSlug: "sur", tenantName: "Consultorio Sur", createdAt: new Date() },
      { tenantSlug: "palermo", tenantName: "Kine Palermo", createdAt: new Date() },
    ];
    const out = await page();
    expect(out.match(/Le pedimos a Consultorio Sur que te vincule\./g)).toHaveLength(1);
    expect(out).not.toContain("Le pedimos a Kine Palermo");
  });
  it("D-PP-16: «Instalar» con la app del consultorio si hay uno solo, la del hub si hay 2+", async () => {
    st.hub = ok([clinic({ slug: "palermo", name: "Kine Palermo" })]);
    const one = await page();
    expect(one).toContain("Instalá la app");
    expect(one).toContain('data-hub-install="clinic"');
    st.hub = ok([clinic({ slug: "a" }), clinic({ slug: "b" })]);
    expect(await page()).toContain('data-hub-install="hub"');
  });
  it("solo campos del DTO (sin PHI clínica): ni montos ni notas en el HTML", async () => {
    st.hub = ok([clinic({ slug: "palermo", nextBooking: booking("b1", "2099-11-12T13:30:00Z") })]);
    const out = await page();
    expect(out).not.toMatch(/\$\s?\d|notes|evoluci/i);
  });
});

describe("[PP-UI-HUB6] Consultorios", () => {
  it("tarjeta con logo (iniciales debajo), próximo turno, «Entrar» y «Sacar turno» solo con canBook", async () => {
    st.hub = ok([
      clinic({ slug: "palermo", name: "Kine Palermo", logoUrl: "/palermo/logo?v=12", nextBooking: booking("b1", "2099-11-12T13:30:00Z") }),
      clinic({ slug: "cerrado", name: "Cerrado", canBook: false }),
    ]);
    const out = await html(HubClinics());
    expect(out).toContain("<h1");
    expect(out).toContain("Consultorios");
    const palermo = out.slice(out.indexOf('data-hub-clinic="palermo"'), out.indexOf('data-hub-clinic="cerrado"'));
    expect(palermo).toContain("KP");
    expect(palermo).toContain('src="/palermo/logo?v=12"');
    expect(palermo).toContain("Próximo turno:");
    expect(palermo).toContain('href="/portal/c/palermo"');
    expect(palermo).toContain('href="/c/palermo/booking"');
    const cerrado = out.slice(out.indexOf('data-hub-clinic="cerrado"'));
    expect(cerrado).toContain("Sin turnos próximos");
    expect(cerrado).not.toContain("/booking");
    expect(out).toContain("lucia@mail.com");
  });
  it("una URL de logo que no es la ruta propia no se pinta", async () => {
    st.hub = ok([clinic({ slug: "x", logoUrl: "https://evil.example/logo.png" })]);
    expect(await html(HubClinics())).not.toContain("evil.example");
  });
});

describe("[PP-UI-HUB7] metadata y PWA (H-PWA-2)", () => {
  it("manifest por D-PP-16; sin sesión el del hub; themeColor de la plataforma", async () => {
    st.hub = ok([clinic({ slug: "palermo" })]);
    expect((await generateMetadata()).manifest).toBe("/portal/c/palermo/manifest.webmanifest");
    st.hub = ok([clinic({ slug: "a" }), clinic({ slug: "b" })]);
    expect((await generateMetadata()).manifest).toBe("/portal/manifest.webmanifest");
    st.hub = { status: "signed-out" };
    const m = await generateMetadata();
    expect(m.manifest).toBe("/portal/manifest.webmanifest");
    expect(m.appleWebApp).toMatchObject({ capable: true });
    expect(hubViewport.themeColor).toBe(portalPwaColors(DEFAULT_PALETTE).theme);
  });
  it("el layout raíz es mínimo y pisa el manifest del staff con el del hub", async () => {
    expect(rootMetadata.manifest).toBe("/portal/manifest.webmanifest");
    expect(rootViewport.themeColor).toBe(portalPwaColors(DEFAULT_PALETTE).theme);
    const out = renderToStaticMarkup(RootLayout({ children: <p>x</p> }));
    expect(out).not.toContain("<header");
    expect(out).not.toContain("<nav");
    expect(out).toContain("<p>x</p>");
  });
});

describe("[PP-UI-HUB8] incorporación", () => {
  it("con sesión y sin Términos aceptados → /portal/incorporacion", async () => {
    st.hub = ok([clinic({ slug: "palermo" })]);
    st.needsOnboarding = true;
    await expect(HubLayout({ children: <p /> })).rejects.toThrow(/REDIRECT:\/portal\/incorporacion/);
  });
});

// W5-EA-1 (E2E `[PP-E2E-A1b]`): el saludo usaba `UserProfile.fullName` (el `full_name` de GoTrue: vacío en una cuenta
// creada por código, el de Google con Google) y no el nombre que el paciente cargó en la incorporación, que es el que usa
// la bienvenida: «¡Listo, Lucía!» y un segundo después «Hola» a secas.
describe("[PP-UI-HUB10] el saludo usa el nombre de la incorporación (W5-EA-1)", () => {
  it("cuenta por código (full_name vacío) → «Hola, <firstName>», leído por el userId de la sesión", async () => {
    st.hub = ok([clinic({ slug: "palermo" })]);
    st.user = { id: "u1", email: "lucia@mail.com", emailConfirmedAt: "2026-01-01", fullName: null };
    st.profile = { firstName: "Lucía" };
    const out = await page();
    expect(out).toContain("Hola, Lucía");
    expect(st.profileWhere).toContainEqual({ userId: "u1" });
  });
  it("el nombre de la incorporación manda sobre el de Google", async () => {
    st.hub = ok([clinic({ slug: "palermo" })]);
    st.user = { id: "u1", email: "lucia@mail.com", emailConfirmedAt: "2026-01-01", fullName: "Lu Google" };
    st.profile = { firstName: "Lucía" };
    const out = await page();
    expect(out).toContain("Hola, Lucía");
    expect(out).not.toMatch(/Hola, Lu</);
  });
  it("sin fila o con firstName en blanco → cae al nombre de la sesión", async () => {
    st.hub = ok([clinic({ slug: "palermo" })]);
    st.profile = { firstName: "   " };
    expect(await page()).toContain("Hola, Lucía");
    st.profile = null;
    expect(await page()).toContain("Hola, Lucía");
  });
});

describe("[PP-UI-HUB9] carga, error y entrada", () => {
  it("skeleton anunciado una vez", () => {
    const out = renderToStaticMarkup(<HubLoading />);
    expect(out).toContain('role="status"');
    expect(out).toContain("Cargando tus turnos");
  });
  it("error: copy del prototipo, «Probar de nuevo», nunca el mensaje del error", () => {
    const out = renderToStaticMarkup(<HubError error={Object.assign(new Error("relation Patient secret"), { digest: "d1" })} reset={() => {}} />);
    expect(out).toContain("No pudimos cargar tus turnos");
    expect(out).toContain("Probar de nuevo");
    expect(out).toContain("d1");
    expect(out).not.toContain("secret");
  });
  it("template: entrada de página", () => {
    expect(renderToStaticMarkup(<HubTemplate>hola</HubTemplate>)).toContain("hola");
  });
});

// PP-ZF1 (ZB-8): el fix de W5-EA-1 dejaba `fullName` = solo el nombre: el avatar del hub decía «V» (el del consultorio,
// «VR») y el riel «Valentina» sin apellido. `loadHubViewer` devuelve por separado el nombre (saludo) y nombre + apellido.
describe("[PP-ZF1-ZB8] saludo con el nombre; avatar y riel con nombre y apellido", () => {
  it("incorporación con nombre y apellido: «Hola, Valentina», avatar «VR» y el riel con el nombre completo", async () => {
    st.hub = ok([clinic({ slug: "palermo" })]);
    st.user = { id: "u1", email: "vale@mail.com", emailConfirmedAt: "2026-01-01", fullName: null };
    st.profile = { firstName: "Valentina", lastName: "Ruiz" };
    expect(await page()).toContain("Hola, Valentina");
    const shell = await layout();
    expect(shell).toMatch(/aria-hidden="true">VR<\/span>/);
    expect(shell).not.toMatch(/aria-hidden="true">V<\/span>/);
    expect(shell).toContain(">Valentina Ruiz<");
  });
  it("sin apellido cargado: el nombre solo; sin fila: el nombre de la sesión para todo", async () => {
    st.hub = ok([clinic({ slug: "palermo" })]);
    st.user = { id: "u1", email: "vale@mail.com", emailConfirmedAt: "2026-01-01", fullName: "Vale Google Pérez" };
    st.profile = { firstName: "Valentina", lastName: "  " };
    expect(await page()).toContain("Hola, Valentina");
    expect(await layout()).toContain(">Valentina<");
    st.profile = null;
    expect(await page()).toContain("Hola, Vale");
    expect(await layout()).toContain(">Vale Google Pérez<");
  });
});
