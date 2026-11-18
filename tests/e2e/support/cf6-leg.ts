import { readFileSync, writeFileSync } from "node:fs";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { uniqueSuffix } from "../../helpers/tenant-factory";
import { INSTALL_GUIDE_KEY_E2E, TIER_SUGGEST_KEY_E2E } from "./mb2";
import { addPortalPatientWithBooking, cleanupPp, createPpClinic, portalContext, weekdaysFrom, type PpClinic } from "./pp-e2e-a";
import { E2E_PASSWORD, E2E_USERS_FILE } from "./e2e-constants.mjs";

/**
 * CF6c · W4 (sesión LEG-E2E) · piezas de `tests/e2e/cf6-leg.spec.ts` (`[CF6-LEG-E*]`): el gate de re-aceptación del
 * portal (C-LEG4 / L6 / L7) contra el server de la suite (GoTrue falso, Docker local). NUNCA prod, nunca seeds: un
 * consultorio PROPIO de la factory (`createPpClinic`) y cuentas propias, borrados en el `afterAll` del spec con
 * `cleanupPp` (si la corrida se corta, `sweepOrphanTestTenants` barre el consultorio a los 30'; las cuentas quedan
 * huérfanas con el prefijo `test-user-cf6leg-`).
 *
 * Por qué una versión VIEJA escrita en la base y no un cambio de `LEGAL_VERSION`: la E2E no puede cambiar constantes sin
 * un build aparte (y `LEGAL_VERSION` / `LEGAL_NEXT` no se tocan en CF6c). Una fila con `termsVersion` distinto de la
 * vigente es EXACTAMENTE el estado que deja el push B (C-LEG7) en cada paciente que aceptó la v1: el gate compara por
 * igualdad (`portalLegalState`), así que es el mismo camino. La versión vieja es la de `[CF6-LEG-G*]`
 * (`tests/integration/cf6-leg-gate.test.ts`), anterior a la vigente.
 *
 * Nombres sintéticos con el prefijo «LegE2E» (nunca nombres reales). Lo que se prueba (ingreso, gate, casilla,
 * aceptación, vuelta al turno) va SIEMPRE por la UI; la base solo arma el «estado anterior» y lee el efecto.
 */
export const LEG_OLD_VERSION = "2026-01-15";
const LEG_OLD_ACCEPTED_AT = new Date("2026-02-01T12:00:00.000Z");
const LEG_USER_PREFIX = "test-user-cf6leg-";

export type LegUser = { id: string; email: string; password: string; fullName: string };
export type LegPortalAccount = LegUser & { patientId: string | null; bookingId: string | null };

function readUsers(): LegUser[] {
  try {
    return JSON.parse(readFileSync(E2E_USERS_FILE, "utf8")) as LegUser[];
  } catch {
    return [];
  }
}

/** Consultorio propio de la corrida (tenant efímero de la factory; el nombre lleva el prefijo). */
export async function createLegClinic(db: PrismaClient): Promise<PpClinic> {
  return createPpClinic(db, `Kine LegE2E ${uniqueSuffix().slice(-6)}`);
}

/**
 * Cuenta del portal con contraseña (GoTrue falso: `users.json`, que el server relee en cada request), sin Membership.
 *  - `terms: "old"`: aceptó la versión VIEJA (`LEG_OLD_VERSION`) → el gate la manda a la re-aceptación (L7);
 *  - `terms: "none"`: sin `PatientUserProfile` → la incorporación completa (registro del portal);
 *  - `superadmin`: además `isPlatformAdmin` (C-PP1: el portal la rechaza antes del gate);
 *  - `clinic`: una ficha VINCULADA (`Patient.userId`) con un turno CONFIRMED en un día hábil a 3+ días (el link directo).
 */
export async function createLegPortalAccount(
  db: PrismaClient,
  o: { tag: string; terms: "old" | "none"; superadmin?: boolean; clinic?: PpClinic }
): Promise<LegPortalAccount> {
  const id = `${LEG_USER_PREFIX}${o.tag}-${uniqueSuffix()}`;
  const firstName = `LegE2E${o.tag.replace(/[^a-z0-9]/gi, "")}`;
  const u: LegUser = { id, email: `${id}@test.local`, password: E2E_PASSWORD, fullName: `${firstName} Portal` };
  await db.userProfile.create({ data: { id, email: u.email, fullName: u.fullName, isPlatformAdmin: o.superadmin ?? false } });
  if (o.terms === "old") {
    await db.patientUserProfile.create({
      data: {
        userId: id,
        firstName,
        lastName: "Portal",
        documentId: `LEGE2E-${uniqueSuffix().slice(-8)}`,
        phone: "+5491155550199",
        termsVersion: LEG_OLD_VERSION,
        termsAcceptedAt: LEG_OLD_ACCEPTED_AT,
      },
    });
  }
  writeFileSync(E2E_USERS_FILE, JSON.stringify([...readUsers(), u], null, 2));
  let patientId: string | null = null;
  let bookingId: string | null = null;
  if (o.clinic) {
    const day = weekdaysFrom(3, 1)[0];
    const r = await addPortalPatientWithBooking(db, o.clinic, {
      firstName,
      lastName: "Portal",
      email: u.email,
      day,
      hour: 10,
      userId: id,
    });
    patientId = r.patientId;
    bookingId = r.bookingId;
  }
  return { ...u, patientId, bookingId };
}

/** Limpieza de lo de este spec: el consultorio (fichas y turnos) y las cuentas por email (`cleanupPp`). */
export async function deleteLegFixtures(db: PrismaClient, clinic: PpClinic | undefined, accounts: LegUser[]): Promise<void> {
  await cleanupPp(db, [clinic], accounts.map((a) => a.email));
}

/** La fila del portal y las aceptaciones registradas de la cuenta (lo que el spec afirma después de la UI). */
export async function readLegState(db: PrismaClient, userId: string) {
  const [row, events] = await Promise.all([
    db.patientUserProfile.findUnique({ where: { userId }, select: { termsVersion: true, termsAcceptedAt: true } }),
    db.userSecurityEvent.findMany({ where: { userId, kind: "legal.accepted" }, select: { payload: true }, orderBy: { createdAt: "asc" } }),
  ]);
  return { row, events: events.map((e) => e.payload) };
}

/**
 * Contexto del portal (IP propia por el rate limit del login, hora AR, sin red externa: `portalContext`) sin la guía de
 * instalación ni la sugerencia de vista, que se abren a los pocos segundos y tapan los clics (molde `quiet` de
 * `support/aus.ts`, que no se exporta).
 */
export async function legPortalContext(browser: Browser, width = 1366): Promise<{ ctx: BrowserContext; page: Page }> {
  const { ctx, page } = await portalContext(browser, { width, height: width < 900 ? 844 : 768 });
  await ctx.addInitScript(
    ([a, b]) => {
      try {
        if (localStorage.getItem(a) === null) localStorage.setItem(a, "shown");
        localStorage.setItem(b, "1");
      } catch {
        /* sin storage: la guía podría abrirse */
      }
    },
    [INSTALL_GUIDE_KEY_E2E, TIER_SUGGEST_KEY_E2E] as const
  );
  return { ctx, page };
}

/** Link directo a un turno, como el de un mail (con query: tiene que volver con ella). */
export function legBookingLink(clinic: PpClinic, bookingId: string): string {
  return `/portal/c/${encodeURIComponent(clinic.slug)}/turnos/${bookingId}?desde=mail`;
}
