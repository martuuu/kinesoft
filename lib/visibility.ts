/**
 * Multi-user visibility + per-patient sharing helpers (Sprint 16).
 *
 * Access model:
 *
 *   1. **OWNER / ADMIN que atienden** (`Membership.clinical`) always have FULL
 *      access to every patient (audit / oversight requirement). PL-1b (H-PL1,
 *      decisión 8 de Martin): el Titular/Admin que NO atiende cae en (0), nunca
 *      acá: el rol solo ya no abre la HC.
 *   2. **`Tenant.sharedPatientView = true`** is the legacy "everyone
 *      sees everything" override — when on, every member of the
 *      tenant gets FULL access regardless of ownership / shares.
 *      Surfaced in /configuracion with a warning since it short-circuits
 *      per-patient grants. BC2 (C-HCR1/C-HCR2): da DATOS de todos, nunca
 *      HC ajena.
 *   3. **Owner** (`Patient.assignedPractitionerId == actor.practitionerId`)
 *      → FULL access. Sprint 16 dropped the "null = consultorio común"
 *      semantic; every patient now has exactly one owner. IAM-4a: un actor
 *      sin profesional (`practitionerId` null: rol no clínico) nunca es
 *      dueño: la comparación va por `isActorPractitioner`, que no matchea
 *      `null === null` contra un paciente sin asignar.
 *   4. **Grant vivo hacia mí** (BC2, M32, C-HCR1): una fila de
 *      `ClinicalAccessGrant` de CUALQUIER scope (AUTHOR, NOTE, FILE, PLAN,
 *      CUSTODY) con `granteePractitionerId = actor.practitionerId` y
 *      `revokedAt IS NULL` → FULL. Reemplaza a `PatientShare`, que quedó
 *      CONGELADA desde M32 (el backfill G3 la pasó a grants AUTHOR) y ya no
 *      da nada: dejarla abriría datos que el autor ya revocó.
 *   4b. **Turno no cancelado conmigo** (C-HCR1; detrás de
 *      `HCR_BOOKING_DATA_ACCESS`, que prende el integrador de W2): de
 *      cualquier fecha, NO_SHOW cuenta, la reserva pública vencida no
 *      (`notLapsedPublicHoldSql`) → FULL.
 *   5. **Otherwise** → BASIC access: the patient row appears in the
 *      directory and on the agenda, but only first/last name + DNI
 *      + next appointment time are exposed. Everything else (HC, plans,
 *      sessions, contact info) is hidden until shared.
 *
 *   **BC2 · dos ejes (C-HCR1, ADR-046).** Desde M32 el nivel es de DATOS:
 *   `full` abre contacto, cobertura, nacimiento, domicilio y turnos, operar
 *   según `canOperateBooking` y escribir HC PROPIA (`clinicalWriteError`).
 *   `full` NUNCA abre la HC de otro autor: cada registro clínico se decide
 *   aparte con `lib/clinical-visibility-*` (C-HCR2/C-HCR3), donde ni el rol
 *   ni `sharedPatientView` suman nada. Por eso (1)-(4b) pueden dar `full` sin
 *   abrir HC ajena.
 *
 *   0. **Nivel `admin` (Planes E1, PD-13, S02p) — se evalúa ANTES que 1-5.**
 *      Un MIEMBRO que no atiende (`!isClinicalMember`: ASSISTANT = Secretaria,
 *      BILLING = Facturación y, desde PL-1b, el Titular/Admin con
 *      `clinical = false`) tiene SIEMPRE exactamente `admin` sobre todos los
 *      pacientes del tenant:
 *        - nunca `full`: ni por `sharedPatientView`, ni por un grant (M32: el
 *          trigger ni deja crearlo hacia quien no atiende; C-HCR10),
 *          ni por `assignedPractitionerId` (en prod hay pacientes asignados
 *          a la Secretaria: precheck 15). Antes de S02p la Secretaria con
 *          "Consultorio común" caía en (2) y leía la HC completa;
 *        - nunca menos: ve los datos administrativos de todos los pacientes
 *          sin depender de "Consultorio común" (opera la agenda de todos).
 *      `admin` = nombre, DNI, contacto, obra social y cobertura, contacto de
 *      emergencia, turnos y estado de cobro. **Nunca** HC (diagnóstico,
 *      notas, EVA, título de planes, archivos, actividad, Seguimiento) ni
 *      escritura clínica ni las acciones que piden full (borrar turnos,
 *      cobros): operar turnos va por `agenda.operateAll`.
 *      **Regla de compatibilidad:** todo chequeo que habilita HC o escritura
 *      se escribe `=== "full"` (forma positiva), nunca `!== "basic"`: con
 *      `admin` la forma negativa lo dejaría pasar. Los recortes de PHI que
 *      hoy preguntan `=== "basic"` tratan a `admin` como full hasta que su
 *      dueño escriba la proyección admin.
 *
 * Public surface:
 *   - `visibilityForActor(actor)` → coarse Prisma where-fragment used for
 *     LISTING patients/bookings. Lists return EVERY patient of the
 *     tenant; per-row access is decided downstream via `bulkPatientAccess`.
 *   - `patientAccessFor(actor, patientId)` → fine-grained `"full" |
 *     "admin" | "basic" | "none"` decision for a SINGLE patient. Detail pages and
 *     mutations gate on this.
 *   - `bulkPatientAccess(actor, ids[])` → batched version that returns
 *     a `Map<patientId, AccessLevel>` in one round trip. Used by list /
 *     agenda renderers to decide row-by-row.
 *
 * RLS (Ola B2): these read Patient / Tenant / Membership / ClinicalAccessGrant / Booking —
 * all RLS-governed. Each public function self-primes a tenant-scoped
 * transaction via `withTenantDb`, so a caller can either invoke it
 * standalone (a fresh `runWithRls` is opened) or, when already inside a
 * `runWithRls`, pass its `tx` as the trailing `db` argument to avoid
 * nesting. A silent empty read here would mis-authorize, so this is the
 * highest-stakes module to get right.
 */
import "server-only";
import { cache } from "react";
import { Prisma, type Role } from "@prisma/client";
import { withTenantDb, type DbClient } from "@/lib/rls";
import type { Actor } from "@/lib/session";
import { notLapsedPublicHoldSql } from "@/lib/booking-visibility";
import type { PatientAccessLevel } from "@/lib/capabilities";
import { isActorPractitioner } from "@/lib/practitioner-scope";
import { isClinicalMember } from "@/lib/roles";
import { isOversightMember } from "@/lib/roles-core";

/**
 * = `PatientAccessLevel` de `lib/capabilities.ts` (el puro que importa la UI):
 * un solo tipo para que los predicados `canOperateBooking`/`canWriteClinical`
 * y `bookingFieldAccess` reciban exactamente lo que devuelve este módulo.
 */
export type AccessLevel = PatientAccessLevel;

/**
 * BC2 (C-HCR1, D-HCR-8): «un turno no cancelado conmigo» da `full` (DATOS) solo con esta constante prendida. Nace
 * apagada porque entre W1 y W2 los lectores clínicos todavía abren HC con `full`: prenderla antes ampliaría la HC
 * ajena a cualquiera con un turno. La prende el integrador de W2, con la matriz `[HCR-R*]` + `[HCR-V*]` en verde en
 * los 3 roles. Sin flag en runtime (D-HCR-8): es código, no configuración.
 * INT-W2 (13-nov): prendida, con `[HCR-R*]` + `[HCR-V*]` en verde en `kinesoft_app`, `:owner` y `:service` (todos los
 * lectores de §0.1 filtran con el resolver; el ratchet quedó en 0).
 */
export const HCR_BOOKING_DATA_ACCESS = true;

/** Solo tests (`[HCR-V*]`): fuerza la ampliación por turno sin tocar la constante; `null` = la constante. */
let bookingDataAccessOverride: boolean | null = null;

export function __setHcrBookingDataAccessForTests(on: boolean | null): void {
  bookingDataAccessOverride = on;
}

/**
 * ¿Rige la ampliación por turno? Los que arman `ownPatientsWhere` (lib/practitioner-scope.ts, puro: no puede leer
 * este módulo server-only) la pasan como `{ bookingDataAccess: hcrBookingDataAccessOn() }` para no divergir de
 * `patientAccessFor`.
 */
export function hcrBookingDataAccessOn(): boolean {
  return bookingDataAccessOverride ?? HCR_BOOKING_DATA_ACCESS;
}

export type Visibility = {
  /**
   * Actor's role grants full access to every row in the tenant. PD-13: un
   * rol sin `clinical.read` nunca lo tiene (ni con `sharedPatientView`).
   * BC2 (C-HCR1): `full` = DATOS de todo el consultorio, NUNCA la HC ajena;
   * un consumidor que lo use para abrir contenido clínico
   * (`getDashboardData`, `listOpenSessions`) tiene que pasar además por
   * `lib/clinical-visibility-*` (C-HCR2: ni el rol ni `sharedPatientView`
   * suman nada a la HC).
   */
  seesAll: boolean;
  /**
   * PD-13 (S02p): el rol no lee clínica → nivel `admin` sobre TODOS los
   * pacientes del tenant (datos administrativos, nunca HC). Excluyente con
   * `seesAll`.
   */
  adminView: boolean;
  /** Tenant has shared-view mode enabled (overrides per-patient shares). */
  sharedView: boolean;
  /**
   * Prisma `where` fragment for **LISTING** patients. Sprint 16 broadens
   * this from the per-kine restriction: every member can SEE every
   * patient in the tenant (even basic-only ones). Access tier is decided
   * downstream by `bulkPatientAccess`.
   */
  patientWhere: Prisma.PatientWhereInput;
  /**
   * Prisma `where` fragment for **LISTING** bookings. Same idea: agenda
   * shows every booking of the tenant; basic-only ones get a stripped
   * card via UI logic.
   */
  bookingWhere: Prisma.BookingWhereInput;
};

// Internal reads take the primed client explicitly. No `react.cache` here:
// memoisation lives on the public entry points, and these must run on the
// same tenant-scoped transaction the caller opened.
function readTenantSettings(db: DbClient, tenantId: string) {
  return db.tenant.findUnique({
    where: { id: tenantId },
    select: { sharedPatientView: true },
  });
}

// PL-1b: `clinical` viaja en la misma fila (sin query extra). Se lee en la tx del llamador y no de
// `actor.membership` a propósito: es la barrera de la HC y tiene que ver lo mismo que el resto de la tx.
// CT-INT (CF3b, H1): + `grantCoOwner` (M23), misma sentencia; sin él el co-titular quedaba como un Profesional común
// (solo sus pacientes asignados/compartidos) aunque tenga lo del Titular.
function readMembership(db: DbClient, userId: string, tenantId: string) {
  return db.membership.findUnique({
    where: { userId_tenantId: { userId, tenantId } },
    select: { role: true, clinical: true, grantCoOwner: true },
  });
}

type MemberTier = { adminOnly: boolean; oversight: boolean };

/**
 * PD-13 + PL-1b (H-PL1): ¿el MIEMBRO queda en el nivel `admin`? = no atiende
 * (`isClinicalMember` de `lib/roles.ts`: ASSISTANT, BILLING y el Titular/Admin
 * con `clinical = false`). Es la misma regla que le saca `clinical.read` en
 * `capabilitiesForMember`, así que nivel y capacidades no se pueden
 * contradecir. Hasta PL-1b se derivaba de `capabilitiesFor(role)`, que por rol
 * le daba `clinical.read` a todo OWNER/ADMIN.
 *
 * Membresía ausente: se conserva el default histórico de este módulo
 * (`PRACTITIONER`), que tiene `clinical.read` y por lo tanto sigue el camino
 * asignado/share/básico. No se cambia acá porque `getActor()` ya exige
 * membresía (sin ella no hay Actor) y pasarla a `admin` le abriría contacto y
 * cobertura de todo el tenant a una identidad sin rol.
 *
 * BO2-E (PHI): el superadmin que entra «como soporte» NO tiene membresía en el
 * consultorio, así que caía en ese default `PRACTITIONER` y, con «Consultorio
 * común», veía la HC completa. Decisión 3 de Martin: soporte ve lo que ve la
 * Secretaria → se fuerza `ASSISTANT` (nivel `admin`) cuando `actor.support`,
 * aunque el superadmin además sea miembro del consultorio.
 */
function memberTier(
  actor: Actor,
  membership: { role: Role; clinical: boolean; grantCoOwner?: boolean } | null | undefined
): MemberTier {
  if (actor.support) return { adminOnly: true, oversight: false };
  const m = membership ?? { role: "PRACTITIONER" as Role, clinical: true };
  // PL-1b (H-PL1): «¿atiende?» va ANTES que el rol. Un Titular/Admin que no atiende es `admin` como la
  // Secretaria; hasta PL-1b el `role === OWNER|ADMIN` de abajo le devolvía `full` sin mirar.
  if (!isClinicalMember(m)) return { adminOnly: true, oversight: false };
  // Supervisión (ve todo el consultorio): Titular, Administrador/a y, desde CT-INT (H1), el co-titular. CF3 ZF4a: un
  // solo predicado (`isOversightMember`, lib/roles-core.ts) para esto y el token de los counts del dashboard.
  return { adminOnly: false, oversight: isOversightMember(m) };
}

export async function visibilityForActor(
  actor: Actor,
  db?: DbClient
): Promise<Visibility> {
  return withTenantDb(actor.tenantId, db, async (c) => {
    const [tenant, membership] = await Promise.all([
      readTenantSettings(c, actor.tenantId),
      readMembership(c, actor.userId, actor.tenantId),
    ]);

    const sharedView = tenant?.sharedPatientView ?? false;
    const tier = memberTier(actor, membership);
    const adminView = tier.adminOnly;
    // PD-13: sin clinical.read, "Consultorio común" ya no abre todo.
    const seesAll = !adminView && (tier.oversight || sharedView);

    // Sprint 16: lists are NO LONGER filtered by ownership at the SQL
    // layer. Every member sees every patient + booking; per-row access
    // tier (full vs basic) is resolved by the renderer. The patientWhere /
    // bookingWhere fragments are kept as `{}` so existing callsites that
    // spread them don't break, but they no longer scope by practitioner.
    return {
      seesAll,
      adminView,
      sharedView,
      patientWhere: {},
      bookingWhere: {},
    };
  });
}

/**
 * Resolve a SINGLE patient's access level for the given actor.
 *
 * Resolves to "none" if the patient doesn't exist or is from another
 * tenant. Used by `getPatientCore` and friends to decide whether to
 * return the full payload or the basic projection.
 *
 * Cache: `react.cache` memoises per (actor, patientId) within the same
 * request. Callers already inside a `runWithRls` should pass their `tx`
 * as the third arg (that key variant is memoised separately).
 */
export const patientAccessFor = cache(
  async (actor: Actor, patientId: string, db?: DbClient): Promise<AccessLevel> =>
    withTenantDb(actor.tenantId, db, async (c) => {
      const [patient, tenant, membership] = await Promise.all([
        c.patient.findUnique({
          where: { id: patientId },
          select: { tenantId: true, assignedPractitionerId: true },
        }),
        readTenantSettings(c, actor.tenantId),
        readMembership(c, actor.userId, actor.tenantId),
      ]);

      if (!patient || patient.tenantId !== actor.tenantId) return "none";

      const tier = memberTier(actor, membership);
      // PD-13 + PL-1b: antes que la supervisión del Titular/Admin, sharedPatientView, asignación y share, que
      // darían full.
      if (tier.adminOnly) return "admin";
      if (tier.oversight) return "full";
      if (tenant?.sharedPatientView) return "full";
      // IAM-4a: sin profesional (no debería pasar con un rol clínico: `buildActor` lo exige) no hay «propio» ni
      // share posible. Nunca `null === null` contra un paciente sin asignar.
      const pid = actor.practitionerId;
      if (!pid) return "basic";
      if (isActorPractitioner(actor, patient.assignedPractitionerId)) return "full";

      // BC2 (C-HCR1): grant vivo hacia mí (cualquier scope) o, con la constante, un turno no cancelado conmigo.
      // Una sola sentencia, igual que el `PatientShare` de antes (los presupuestos de sentencias no cambian).
      const linked = await patientsLinkedToPractitioner(c, actor.tenantId, pid, [patientId], hcrBookingDataAccessOn());
      return linked.has(patientId) ? "full" : "basic";
    })
);

/**
 * Batched access resolver. Issues ONE share-lookup query for the whole
 * id list instead of N individual ones. Use this in directory listing
 * + agenda renderers where many patients are rendered side-by-side.
 *
 * Returns a `Map` keyed by patientId. Missing keys = "none" (patient
 * isn't in the actor's tenant); look those up with caller-side defaults.
 */
export async function bulkPatientAccess(
  actor: Actor,
  patientIds: readonly string[],
  db?: DbClient
): Promise<Map<string, AccessLevel>> {
  const result = new Map<string, AccessLevel>();
  if (patientIds.length === 0) return result;

  return withTenantDb(actor.tenantId, db, async (c) => {
    const [patients, tenant, membership] = await Promise.all([
      c.patient.findMany({
        where: { id: { in: patientIds as string[] }, tenantId: actor.tenantId },
        select: { id: true, assignedPractitionerId: true },
      }),
      readTenantSettings(c, actor.tenantId),
      readMembership(c, actor.userId, actor.tenantId),
    ]);

    const tier = memberTier(actor, membership);

    // PD-13: sin clinical.read, `admin` para todos los pacientes del tenant
    // (los ausentes del mapa siguen siendo "none": no son del tenant). Mismo
    // orden que `patientAccessFor`: antes del corto circuito de sharedView.
    if (tier.adminOnly) {
      for (const p of patients) result.set(p.id, "admin");
      return result;
    }

    const seesAll = tier.oversight || !!tenant?.sharedPatientView;

    if (seesAll) {
      for (const p of patients) result.set(p.id, "full");
      return result;
    }

    // Practitioner: full for owned + grant vivo (+ turno conmigo con la constante), basic otherwise.
    // IAM-4a: sin profesional, todo básico (ni «propios» por `null === null` ni query de grants).
    const pid = actor.practitionerId;
    const ownedIds = new Set(
      patients
        .filter((p) => isActorPractitioner(actor, p.assignedPractitionerId))
        .map((p) => p.id)
    );
    const otherIds = patients.filter((p) => !ownedIds.has(p.id)).map((p) => p.id);

    // BC2 (C-HCR1): grants vivos hacia mí + turno conmigo (con la constante), en UNA sentencia para todo el lote.
    const sharedIds =
      pid && otherIds.length > 0
        ? await patientsLinkedToPractitioner(c, actor.tenantId, pid, otherIds, hcrBookingDataAccessOn())
        : new Set<string>();

    for (const p of patients) {
      if (ownedIds.has(p.id)) result.set(p.id, "full");
      else if (sharedIds.has(p.id)) result.set(p.id, "full");
      else result.set(p.id, "basic");
    }
    return result;
  });
}

/**
 * BC2 (C-HCR1, PA-9): pacientes de `patientIds` sobre los que `practitionerId` tiene un vínculo que da DATOS:
 *   - un `ClinicalAccessGrant` vivo HACIA él, de cualquier scope (AUTHOR, NOTE, FILE, PLAN, CUSTODY);
 *   - con `withBookings`: un turno suyo con ese paciente, no cancelado, de cualquier fecha (NO_SHOW y COMPLETED
 *     cuentan) y que no sea una reserva pública vencida (`notLapsedPublicHoldSql`: la retención del turnero que venció
 *     sin pagar no es un turno, CF4 E2).
 * UNA sentencia para 1 o N pacientes (`[HCR-V13]`): `ClinicalAccessGrant_grantee_live_idx` y `Booking_hcr_mine_idx`
 * (M32) son parciales con exactamente estos predicados. `tenantId` explícito además de RLS (prod es BYPASSRLS).
 * `PatientShare` ya no se lee: quedó congelada en M32 y su backfill son los grants AUTHOR (`source = PATIENT_SHARE`).
 */
async function patientsLinkedToPractitioner(
  c: DbClient,
  tenantId: string,
  practitionerId: string,
  patientIds: readonly string[],
  withBookings: boolean
): Promise<Set<string>> {
  if (patientIds.length === 0) return new Set();
  const ids = [...new Set(patientIds)];
  const bookings = withBookings
    ? Prisma.sql`
      UNION
      SELECT b."patientId" FROM "Booking" b
       WHERE b."tenantId" = ${tenantId} AND b."practitionerId" = ${practitionerId}
         AND b."patientId" IS NOT NULL AND b."patientId" = ANY(${ids}::text[])
         AND b."status" <> 'CANCELLED'
         AND ${notLapsedPublicHoldSql(new Date(), "b")}`
    : Prisma.empty;
  const rows = await c.$queryRaw<{ patientId: string }[]>`
    SELECT g."patientId" FROM "ClinicalAccessGrant" g
     WHERE g."tenantId" = ${tenantId} AND g."granteePractitionerId" = ${practitionerId}
       AND g."revokedAt" IS NULL AND g."patientId" = ANY(${ids}::text[])
    ${bookings}`;
  return new Set(rows.map((r) => r.patientId));
}

/**
 * Destinatarios del atajo «Compartir mi HC con…» (BC2, PA-9): los `granteePractitionerId` con un grant AUTHOR VIVO
 * sobre el paciente. Con `authorPractitionerId`, solo los de ESE autor (el atajo es por autor, decisión 8); sin él,
 * los de cualquier autor (incluye el backfill de `PatientShare`: autor = el profesional a cargo). Antes leía
 * `PatientShare`, congelada desde M32. Sin duplicados. `tenantId` primes the RLS transaction y filtra a mano.
 */
export async function listPatientShares(
  patientId: string,
  tenantId: string,
  db?: DbClient,
  authorPractitionerId?: string
): Promise<string[]> {
  const rows = await withTenantDb(tenantId, db, (c) =>
    c.clinicalAccessGrant.findMany({
      where: {
        tenantId,
        patientId,
        scope: "AUTHOR",
        revokedAt: null,
        ...(authorPractitionerId ? { authorPractitionerId } : {}),
      },
      select: { granteePractitionerId: true },
      orderBy: { createdAt: "asc" },
    })
  );
  return [...new Set(rows.map((r) => r.granteePractitionerId))];
}
