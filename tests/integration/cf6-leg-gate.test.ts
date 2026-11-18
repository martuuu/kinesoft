/**
 * CF6c LEG-GATE (§36 Anexo C, C-LEG4 / L6 / L7, y C-LEG5 en el portal) · el gate del portal por IGUALDAD de versión, la
 * pantalla liviana de re-aceptación y el copy de `/aceptar-terminos` para quien ya había aceptado otra versión.
 * Símbolos reales contra Postgres en los 3 roles:
 *   `npm run test:integration -- cf6-leg-gate`, `:owner` (BYPASSRLS, = prod hoy) y `:service` (`prismaService` =
 *   kinesoft_service, el rol real de `PatientUserProfile`, SERVICE_ONLY).
 * Se mockea solo lo externo (integration-setup): la sesión de Supabase (`asUser`), cookies, `next/headers` y `next/cache`.
 *
 * `LEGAL_VERSION` NO se sube en CF6c (el gate tiene que quedar inerte para todo perfil que aceptó la vigente; lo
 * verifica `pre.LEG.portalTerms` en prod). Para probar la re-aceptación sin tocar `lib/legal.ts`, el test escribe una
 * versión vieja en la fila (`OLD`), como quedaría todo perfil del portal el día del push B (C-LEG7).
 *
 *   [CF6-LEG-G1] `portalNeedsOnboarding`: sin fila, sin Términos o con otra versión (vieja o «futura»: igualdad, no
 *                fechas) → true; con `LEGAL_VERSION` → false (inerte para quien aceptó la vigente).
 *   [CF6-LEG-G2] `/portal/incorporacion` distingue: otra versión → «Actualizamos los Términos y la Política de
 *                privacidad» (casilla sin tildar y botón, sin los datos); sin aceptación → «Completá tus datos»;
 *                vigente → al destino. El `next` de un link directo a un turno viaja intacto.
 *   [CF6-LEG-G3] `acceptPortalLegalUpdate`: sin casilla no escribe; con casilla, versión vigente + fecha nueva +
 *                `legal.accepted {version, via: "portal_reaccept"}` en la misma tx, y vuelve al turno pedido (next ajeno →
 *                hub). Después el gate deja pasar.
 *   [CF6-LEG-G4] no pisa: una aceptación vigente conserva su fecha y no suma evento (reenvío, otra pestaña); una fila
 *                sin aceptación previa no se acepta por acá (la incorporación pide los datos); sin sesión, superadmin
 *                o deshabilitada → rechazo sin escribir.
 *   [CF6-LEG-G5] `/aceptar-terminos` con una aceptación anterior (otra versión) → copy de «Actualizamos…»; sin ninguna
 *                → el copy de siempre; con la vigente → al destino. Y C-LEG5 en el portal: el aviso de la ventana solo
 *                con `announced`.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { renderToStaticMarkup } from "react-dom/server";
import { ownerClient, uniqueSuffix } from "@/tests/helpers/tenant-factory";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import * as actions from "@/app/(portal)/portal/incorporacion/actions";
import * as gate from "@/components/portal/auth/onboarding-gate";
import OnboardingPage from "@/app/(portal)/portal/incorporacion/page";
import AceptarTerminosPage from "@/app/aceptar-terminos/page";
import { LEGAL_ACCEPT_ERROR, LEGAL_NEXT, LEGAL_VERSION } from "@/lib/legal";

const RUN = process.env.INTEGRATION === "1";

/** Una versión anterior a la vigente (forma válida para `PatientUserProfile_terms_check`). */
const OLD = "2026-01-15";
const TITLE = "Actualizamos los Términos y la Política de privacidad";
/** Link directo a un turno (path + query): tiene que volver intacto después de la pantalla. */
const TURNO = "/portal/c/sur/turnos/bk_123?desde=mail";

/** `redirect()` de Next tira un error con `digest` «NEXT_REDIRECT;<tipo>;<url>;<status>». */
async function redirectOf(p: Promise<unknown> | (() => Promise<unknown>)): Promise<string> {
  try {
    await (typeof p === "function" ? p() : p);
  } catch (e) {
    const d = (e as { digest?: string }).digest ?? "";
    if (d.startsWith("NEXT_REDIRECT")) return d.split(";")[2];
    throw e;
  }
  throw new Error("no redirigió");
}

describe.skipIf(!RUN)("CF6c LEG-GATE · gate del portal por versión y re-aceptación", () => {
  let db: PrismaClient;
  const users: string[] = [];

  beforeAll(() => {
    db = ownerClient();
  });
  afterAll(async () => {
    if (users.length) {
      // `UserSecurityEvent` es solo inserción (trigger de M8): se limpia en modo réplica LOCAL a la tx (molde
      // `deleteTenantDeep`). El perfil del portal se va por cascada desde UserProfile (`pp_no_hard_delete` la deja pasar).
      await db.$transaction([
        db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
        db.userSecurityEvent.deleteMany({ where: { userId: { in: users } } }),
      ]);
      await db.userProfile.deleteMany({ where: { id: { in: users } } });
    }
    await db?.$disconnect();
  });
  afterEach(() => asAnonymous());

  async function account(extra: { isPlatformAdmin?: boolean; disabledAt?: Date } = {}): Promise<string> {
    const id = `cf6-leg-gate-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id, email: `${id}@test.local`, fullName: "Lucía Paciente", ...extra } });
    users.push(id);
    return id;
  }
  /** Perfil del portal con datos y, si se pide, la aceptación de `version` en `at`. */
  async function profile(userId: string, version: string | null, at = new Date("2026-02-01T12:00:00.000Z")) {
    await db.patientUserProfile.create({
      data: {
        userId,
        firstName: "Lucía",
        lastName: "Fernández",
        documentId: "34567890",
        phone: "1150234417",
        ...(version ? { termsVersion: version, termsAcceptedAt: at } : {}),
      },
    });
  }
  const form = (o: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(o)) f.set(k, v);
    return f;
  };
  const row = (userId: string) =>
    db.patientUserProfile.findUnique({ where: { userId }, select: { termsVersion: true, termsAcceptedAt: true, updatedAt: true } });
  const legalEvents = (userId: string) =>
    db.userSecurityEvent.findMany({ where: { userId, kind: "legal.accepted" }, select: { payload: true }, orderBy: { createdAt: "asc" } });
  const page = async (next?: string) => renderToStaticMarkup(await OnboardingPage({ searchParams: next ? { next } : {} }));

  it("[CF6-LEG-G1] gate por igualdad de versión: inerte con la vigente, activo con cualquier otra", async () => {
    const none = await account();
    expect(await gate.portalNeedsOnboarding(none)).toBe(true); // sin fila

    const noTerms = await account();
    await profile(noTerms, null);
    expect(await gate.portalNeedsOnboarding(noTerms)).toBe(true); // datos sin Términos

    const current = await account();
    await profile(current, LEGAL_VERSION);
    expect(await gate.portalNeedsOnboarding(current)).toBe(false); // inerte: lo que escriben las fixtures (LEG-FIX)

    const old = await account();
    await profile(old, OLD);
    expect(await gate.portalNeedsOnboarding(old)).toBe(true);

    // L6: igualdad, no fechas. Una versión «más nueva» que la del deploy (rollback del push B) también vuelve a pedir.
    const future = await account();
    await profile(future, "2099-01-01");
    expect(await gate.portalNeedsOnboarding(future)).toBe(true);

    expect(await gate.portalNeedsOnboarding("")).toBe(true);

    // La regla pura que comparten el gate y la página.
    expect(gate.portalLegalState(null)).toBe("missing");
    expect(gate.portalLegalState({ termsAcceptedAt: null, termsVersion: null })).toBe("missing");
    expect(gate.portalLegalState({ termsAcceptedAt: new Date(), termsVersion: LEGAL_VERSION })).toBe("current");
    expect(gate.portalLegalState({ termsAcceptedAt: new Date(), termsVersion: OLD })).toBe("outdated");
  });

  it("[CF6-LEG-G2] /portal/incorporacion distingue re-aceptación, incorporación y vigente; el next del turno viaja", async () => {
    const old = await account();
    await profile(old, OLD);
    asUser(old);
    const h = await page(TURNO);
    expect(h).toContain(TITLE);
    expect(h.match(/<h1\b/g)?.length).toBe(1);
    expect(h).toMatch(/<input[^>]*type="checkbox"(?![^>]*checked)/); // la casilla nunca viene tildada
    expect(h).toContain('href="/terminos"');
    expect(h).toContain('href="/privacidad"');
    expect(h).toContain("Aceptar y seguir");
    // Liviana (L7): ni nombre, ni DNI, ni celular, ni «Crear mi cuenta».
    expect(h).not.toContain('id="ob-documentId"');
    expect(h).not.toContain("Crear mi cuenta");
    expect(h).not.toContain("Completá tus datos");
    // Salida para quien entró con otra cuenta (molde W4R-4).
    expect(h).toContain(`Ingresaste como ${old}@test.local`);
    expect(h).toContain("Usar otra cuenta");

    const fresh = await account();
    await profile(fresh, null);
    asUser(fresh);
    const f = await page(TURNO);
    expect(f).toContain("Completá tus datos");
    expect(f).toContain("Crear mi cuenta");
    expect(f).not.toContain(TITLE);

    const current = await account();
    await profile(current, LEGAL_VERSION);
    asUser(current);
    expect(await redirectOf(OnboardingPage({ searchParams: { next: TURNO } }))).toBe(TURNO);
    expect(await redirectOf(OnboardingPage({ searchParams: { next: "https://evil.com" } }))).toBe("/portal");
  });

  it("[CF6-LEG-G3] re-aceptar: casilla obligatoria; versión, fecha y evento en la misma tx; vuelve al turno", async () => {
    const me = await account();
    const before = new Date("2026-02-01T12:00:00.000Z");
    await profile(me, OLD, before);
    asUser(me);

    for (const fd of [form({ next: TURNO }), form({ next: TURNO, acceptLegal: "off" }), form({ next: TURNO, acceptLegal: "false" })]) {
      const r = await actions.acceptPortalLegalUpdate(fd);
      expect(r).toEqual({ ok: false, error: LEGAL_ACCEPT_ERROR, fieldErrors: { acceptLegal: [LEGAL_ACCEPT_ERROR] } });
    }
    expect(await row(me)).toMatchObject({ termsVersion: OLD, termsAcceptedAt: before });
    expect(await legalEvents(me)).toEqual([]);

    const t0 = Date.now();
    expect(await redirectOf(actions.acceptPortalLegalUpdate(form({ acceptLegal: "on", next: TURNO })))).toBe(TURNO);
    const after = await row(me);
    expect(after?.termsVersion).toBe(LEGAL_VERSION);
    expect(after!.termsAcceptedAt!.getTime()).toBeGreaterThanOrEqual(t0 - 1000);
    expect((await legalEvents(me)).map((e) => e.payload)).toEqual([{ version: LEGAL_VERSION, via: "portal_reaccept" }]);
    expect(await gate.portalNeedsOnboarding(me)).toBe(false);
    // Y la página ya no lo retiene: va directo al turno.
    expect(await redirectOf(OnboardingPage({ searchParams: { next: TURNO } }))).toBe(TURNO);

    // Un next de afuera nunca sale del portal.
    const other = await account();
    await profile(other, OLD);
    asUser(other);
    expect(await redirectOf(actions.acceptPortalLegalUpdate(form({ acceptLegal: "on", next: "https://evil.com" })))).toBe("/portal");
    expect(await redirectOf(actions.acceptPortalLegalUpdate(form({ acceptLegal: "on" })))).toBe("/portal");
  });

  it("[CF6-LEG-G4] no pisa la aceptación vigente, no acepta sin datos y rechaza cuentas sin portal", async () => {
    // Vigente: reenvío / otra pestaña → misma fecha, sin evento nuevo.
    const current = await account();
    const at = new Date("2026-11-01T12:00:00.000Z");
    await profile(current, LEGAL_VERSION, at);
    asUser(current);
    expect(await redirectOf(actions.acceptPortalLegalUpdate(form({ acceptLegal: "on", next: TURNO })))).toBe(TURNO);
    expect(await row(current)).toMatchObject({ termsVersion: LEGAL_VERSION, termsAcceptedAt: at });
    expect(await legalEvents(current)).toEqual([]);

    // Re-aceptó y vuelve a mandar: UN solo evento, la fecha de la primera.
    const twice = await account();
    await profile(twice, OLD);
    asUser(twice);
    await redirectOf(actions.acceptPortalLegalUpdate(form({ acceptLegal: "on" })));
    const first = await row(twice);
    await redirectOf(actions.acceptPortalLegalUpdate(form({ acceptLegal: "on" })));
    expect((await row(twice))?.termsAcceptedAt?.getTime()).toBe(first?.termsAcceptedAt?.getTime());
    expect(await legalEvents(twice)).toHaveLength(1);

    // Sin aceptación previa (datos a medias, o sin fila): la re-aceptación no lo incorpora; vuelve al destino y el gate
    // lo manda a la incorporación completa.
    const noTerms = await account();
    await profile(noTerms, null);
    asUser(noTerms);
    expect(await redirectOf(actions.acceptPortalLegalUpdate(form({ acceptLegal: "on", next: TURNO })))).toBe(TURNO);
    expect(await row(noTerms)).toMatchObject({ termsVersion: null, termsAcceptedAt: null });
    expect(await legalEvents(noTerms)).toEqual([]);
    const noRow = await account();
    asUser(noRow);
    await redirectOf(actions.acceptPortalLegalUpdate(form({ acceptLegal: "on" })));
    expect(await row(noRow)).toBeNull();
    expect(await legalEvents(noRow)).toEqual([]);

    // Sin sesión, superadmin o deshabilitada → rechazo sin escribir (aunque tengan una fila vieja).
    asAnonymous();
    expect(await actions.acceptPortalLegalUpdate(form({ acceptLegal: "on" }))).toEqual({
      ok: false,
      error: "Tu sesión venció. Volvé a ingresar.",
    });
    for (const extra of [{ isPlatformAdmin: true }, { disabledAt: new Date() }]) {
      const u = await account(extra);
      await profile(u, OLD);
      asUser(u);
      const r = await actions.acceptPortalLegalUpdate(form({ acceptLegal: "on" }));
      expect(r, JSON.stringify(extra)).toEqual({ ok: false, error: "Tu sesión venció. Volvé a ingresar." });
      expect((await row(u))?.termsVersion).toBe(OLD);
      expect(await legalEvents(u)).toEqual([]);
    }
  });

  it("[CF6-LEG-G5] /aceptar-terminos cambia el copy con una aceptación anterior; C-LEG5 en el portal", async () => {
    const prior = await account();
    await db.userSecurityEvent.create({ data: { userId: prior, kind: "legal.accepted", payload: { version: OLD, via: "signup" } } });
    asUser(prior);
    const h = renderToStaticMarkup(await AceptarTerminosPage({ searchParams: { next: "/agenda", via: "app_gate" } }));
    expect(h).toContain(TITLE);
    expect(h).not.toContain("Antes de empezar a usar");
    expect(h).toContain('name="acceptLegal"');
    expect(h).toContain('name="next" value="/agenda"');
    expect(h).toContain('name="via" value="app_gate"');

    const never = await account();
    asUser(never);
    const n = renderToStaticMarkup(await AceptarTerminosPage({ searchParams: { next: "/dashboard" } }));
    expect(n).toContain("Antes de empezar a usar");
    expect(n).not.toContain(TITLE);

    const current = await account();
    await db.userSecurityEvent.create({
      data: { userId: current, kind: "legal.accepted", payload: { version: LEGAL_VERSION, via: "signup" } },
    });
    asUser(current);
    expect(await redirectOf(() => AceptarTerminosPage({ searchParams: { next: "/agenda" } }))).toBe("/agenda");

    // C-LEG5 (portal): el aviso de la ventana sale solo con `announced`. Hoy LEGAL_NEXT es `draft` → nada.
    expect(LEGAL_NEXT?.status).toBe("draft");
    expect(gate.portalLegalWindowNotice()).toBeNull();
    expect(gate.portalLegalWindowNotice({ version: "2026-12-31", label: "x", status: "draft" })).toBeNull();
    expect(gate.portalLegalWindowNotice(null)).toBeNull();
    expect(gate.portalLegalWindowNotice({ version: "2026-12-31", label: "x", status: "announced" })).toEqual({
      date: "31 de diciembre de 2026",
      href: "/terminos/proxima",
    });
    const old = await account();
    await profile(old, OLD);
    asUser(old);
    expect(await page()).not.toContain("entra en vigencia una versión nueva");
  });
});
