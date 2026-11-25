/**
 * PP-UI-AUTH (W4) · «Crear mi cuenta» de la incorporación (`completePortalOnboarding`) y el gate del hub
 * (`portalNeedsOnboarding`). Símbolos reales contra Postgres en los 3 roles:
 *   `npm run test:integration -- pp-ui-auth`, `:owner` (BYPASSRLS, = prod hoy) y `:service` (`prismaService` =
 *   kinesoft_service, el rol real de `PatientUserProfile`, SERVICE_ONLY).
 * Se mockea solo lo externo: la sesión de Supabase (tests/helpers/actor.ts vía integration-setup), cookies y `next/cache`.
 * Cada rechazo afirma el efecto observable: la fila no existe o quedó como estaba.
 *
 *   [PP-UI-AUTH-I1] cuenta nueva: guarda nombre, DNI normalizado y celular + Términos (`LEGAL_VERSION`) y redirige a la
 *                   bienvenida con el `next` saneado; el gate deja de pedir la incorporación.
 *   [PP-UI-AUTH-I2] sin la casilla no se escribe NADA (ni el perfil).
 *   [PP-UI-AUTH-I3] un DNI inválido devuelve el error del campo y no deja Términos.
 *   [PP-UI-AUTH-I4] sin sesión, superadmin o deshabilitada → rechazo sin escribir.
 *   [PP-UI-AUTH-I5] la fecha de nacimiento previa no se borra; reenviar no pisa la fecha de aceptación.
 *   [PP-UI-AUTH-I6] el gate: sin fila o sin Términos → incorporación; con Términos → no.
 *   [PP-INT-W4-6]   H-AUTH-3: la aceptación deja además `legal.accepted {version, via: "portal_onboarding"}` en la misma
 *                   tx, UNA vez (reenviar con los Términos vigentes no la duplica); sin casilla, ninguna.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { ownerClient, uniqueSuffix } from "@/tests/helpers/tenant-factory";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { completePortalOnboarding } from "@/app/(portal)/portal/incorporacion/actions";
import { portalNeedsOnboarding } from "@/components/portal/auth/onboarding-gate";
import { LEGAL_ACCEPT_ERROR, LEGAL_VERSION } from "@/lib/legal";

const RUN = process.env.INTEGRATION === "1";

/** `redirect()` de Next tira un error con `digest` «NEXT_REDIRECT;<tipo>;<url>;<status>». */
async function redirectOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const d = (e as { digest?: string }).digest ?? "";
    if (d.startsWith("NEXT_REDIRECT")) return d.split(";")[2];
    throw e;
  }
  throw new Error("no redirigió");
}

describe.skipIf(!RUN)("PP-UI-AUTH · incorporación", () => {
  let db: PrismaClient;
  const users: string[] = [];

  beforeAll(() => {
    db = ownerClient();
  });
  afterAll(async () => {
    // Cascada desde UserProfile: el guard `pp_no_hard_delete` la deja pasar (depth 2).
    if (users.length) await db.userProfile.deleteMany({ where: { id: { in: users } } });
    await db?.$disconnect();
  });
  afterEach(() => asAnonymous());

  async function account(extra: { isPlatformAdmin?: boolean; disabledAt?: Date } = {}): Promise<string> {
    const id = `pp-ui-auth-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id, email: `${id}@test.local`, fullName: "Lucía Paciente", ...extra } });
    users.push(id);
    return id;
  }
  const form = (o: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(o)) f.set(k, v);
    return f;
  };
  const OK = { firstName: " Lucía ", lastName: "Fernández", documentId: "34.567.890", phone: "11 5023-4417", acceptLegal: "on" };
  const row = (userId: string) => db.patientUserProfile.findUnique({ where: { userId } });
  const legalEvents = (userId: string) =>
    db.userSecurityEvent.findMany({ where: { userId, kind: "legal.accepted" }, select: { payload: true } });

  it("[PP-UI-AUTH-I1] guarda los datos y los Términos y va a la bienvenida con el next saneado", async () => {
    const me = await account();
    asUser(me);
    expect(await portalNeedsOnboarding(me)).toBe(true);
    const to = await redirectOf(completePortalOnboarding(form({ ...OK, next: "/portal/c/sur" })));
    expect(to).toBe("/portal/bienvenida?next=%2Fportal%2Fc%2Fsur");
    const r = await row(me);
    // GA WA2 · TEL-S1 (C-TEL-2): el celular se guarda en E.164.
    expect(r).toMatchObject({ firstName: "Lucía", lastName: "Fernández", documentId: "34567890", phone: "+5491150234417" });
    expect(r?.termsVersion).toBe(LEGAL_VERSION);
    expect(r?.termsAcceptedAt).toBeInstanceOf(Date);
    // [PP-INT-W4-6] la prueba del consentimiento, como en el resto del repo.
    expect((await legalEvents(me)).map((e) => e.payload)).toEqual([{ version: LEGAL_VERSION, via: "portal_onboarding" }]);
    expect(await portalNeedsOnboarding(me)).toBe(false);
    // Un next de afuera nunca sale del portal.
    const other = await account();
    asUser(other);
    expect(await redirectOf(completePortalOnboarding(form({ ...OK, next: "https://evil.com" })))).toBe("/portal/bienvenida");
  });

  it("[PP-UI-AUTH-I2] sin la casilla no se escribe nada", async () => {
    const me = await account();
    asUser(me);
    const { acceptLegal: _drop, ...noLegal } = OK;
    for (const fd of [form(noLegal), form({ ...noLegal, acceptLegal: "off" }), form({ ...noLegal, acceptLegal: "false" })]) {
      const r = await completePortalOnboarding(fd);
      expect(r).toEqual({ ok: false, error: LEGAL_ACCEPT_ERROR, fieldErrors: { acceptLegal: [LEGAL_ACCEPT_ERROR] } });
    }
    expect(await row(me)).toBeNull();
    expect(await legalEvents(me)).toEqual([]);
  });

  it("[PP-UI-AUTH-I3] DNI inválido → error del campo, sin Términos", async () => {
    const me = await account();
    asUser(me);
    const r = await completePortalOnboarding(form({ ...OK, documentId: "12" }));
    // CF6d QF-PORT: la action declara `| undefined` (lo que resuelve en el cliente al redirigir); un rechazo vuelve siempre.
    expect(r?.ok).toBe(false);
    if (r && !r.ok) expect(r.fieldErrors?.documentId?.length).toBeGreaterThan(0);
    expect((await row(me))?.termsAcceptedAt ?? null).toBeNull();
  });

  it("[PP-UI-AUTH-I4] sin sesión, superadmin o deshabilitada → rechazo sin escribir", async () => {
    asAnonymous();
    expect((await completePortalOnboarding(form(OK)))?.ok).toBe(false);
    for (const extra of [{ isPlatformAdmin: true }, { disabledAt: new Date() }]) {
      const me = await account(extra);
      asUser(me);
      const r = await completePortalOnboarding(form(OK));
      expect(r, JSON.stringify(extra)).toEqual({ ok: false, error: "Tu sesión venció. Volvé a ingresar." });
      expect(await row(me)).toBeNull();
    }
  });

  it("[PP-UI-AUTH-I5] conserva la fecha de nacimiento y no pisa la aceptación vigente", async () => {
    const me = await account();
    await db.patientUserProfile.create({
      data: { userId: me, firstName: "Lu", phone: "1150234417", dateOfBirth: new Date("1990-05-04T00:00:00.000Z") },
    });
    asUser(me);
    const before = await row(me);
    await redirectOf(
      completePortalOnboarding(
        form({ ...OK, dateOfBirth: "1990-05-04", expectedUpdatedAt: before!.updatedAt.toISOString() })
      )
    );
    const first = await row(me);
    expect(first?.dateOfBirth?.toISOString().slice(0, 10)).toBe("1990-05-04");
    expect(first?.termsAcceptedAt).toBeInstanceOf(Date);
    await redirectOf(completePortalOnboarding(form({ ...OK, dateOfBirth: "1990-05-04" })));
    expect((await row(me))?.termsAcceptedAt?.getTime()).toBe(first?.termsAcceptedAt?.getTime());
    expect(await legalEvents(me)).toHaveLength(1); // [PP-INT-W4-6] reenviar no duplica la prueba
    // CAS viejo: «otra pestaña», sin escribir.
    const stale = await completePortalOnboarding(form({ ...OK, firstName: "Otra", expectedUpdatedAt: before!.updatedAt.toISOString() }));
    expect(stale?.ok).toBe(false);
    expect((await row(me))?.firstName).toBe("Lucía");
  });

  it("[PP-UI-AUTH-I6] gate: sin fila o sin Términos → incorporación; con Términos → no", async () => {
    const me = await account();
    expect(await portalNeedsOnboarding(me)).toBe(true);
    await db.patientUserProfile.create({ data: { userId: me, firstName: "Lu" } });
    expect(await portalNeedsOnboarding(me)).toBe(true);
    await db.patientUserProfile.update({ where: { userId: me }, data: { termsVersion: LEGAL_VERSION, termsAcceptedAt: new Date() } });
    expect(await portalNeedsOnboarding(me)).toBe(false);
    expect(await portalNeedsOnboarding("")).toBe(true);
  });
});
