import "server-only";
/**
 * PP-ACC (W2, plan §33 §5.1 «Perfil del hub»; D-PP-12/13/14/20, G3, R6): escrituras y lectura de la CUENTA del
 * paciente (`PatientUserProfile` + `PatientUserAddress`, M27). Las actions viven en `lib/patient-user-profile.ts`
 * ("use server"); el contrato (zod, DTO, `planAddressMutation`) en `lib/patient-user-profile-types.ts` (K-ACC).
 *
 * Canal: las dos tablas son SERVICE_ONLY (ENABLE + FORCE, cero policies; no tienen `tenantId` ni GUC de usuario), así
 * que van por `prismaService`. La ÚNICA barrera es el `userId` de la sesión verificada (`getPortalUser`), que entra acá
 * como argumento y va en el `where` de TODA lectura y escritura. Un id de domicilio que manda el cliente nunca se usa
 * solo: siempre `where: { id, userId, archivedAt: null }`; uno ajeno da `not_found` y no se escribe nada (C-PP5).
 *
 * Concurrencia: cada mutación de la cuenta toma `pg_advisory_xact_lock('kinesoft:portal-account:<userId>')` antes de
 * leer. Sin el lock, dos «Agregar» simultáneos leen 4 vivos y los dos insertan (6 > tope de 5, que la base no conoce),
 * y dos «Hacer principal» cruzados chocan con el único parcial del principal vivo (23505 → «Algo salió mal»). Un lock
 * por cuenta: solo se serializan los guardados de la misma persona.
 *
 * D-PP-20: nada se borra. «Quitar» = `archivedAt` (+ `isPrimary = false` si era el principal, para que un «Restaurar»
 * del Bloque C no choque con el único parcial). El trigger `pp_no_hard_delete` da P0001 si alguien intenta un DELETE.
 *
 * Orden del principal (handoff de MIG / K-ACC): `demoteId` → operación → `promoteId`, en UNA tx. Al revés, el único
 * parcial `PatientUserAddress_primary_key` da 23505.
 */
import { Prisma } from "@prisma/client";
// Superficie del paciente, sin Actor: canal service (BYPASSRLS). Ver lib/db.ts#prismaService.
import { prismaService as prisma } from "@/lib/db";
import { listPortalPatients, type PortalUser } from "@/lib/portal-identity-internal";
import {
  MAX_ACCOUNT_ADDRESSES,
  addressCoreChanged,
  planAddressMutation,
  sortAccountAddresses,
  toMyAddressDTO,
  toMyBillingDTO,
  toMyProfileDTO,
  type AddressFieldsT,
  type AddressOp,
  type AddressPlan,
  type BillingDataInputT,
  type MyAccountDTO,
  type MyArchivedAddressDTO,
  type MyBillingDTO,
  type MyProfileInputT,
} from "@/lib/patient-user-profile-types";
import type { AccountPropagationSnapshot } from "@/lib/portal-pending-changes";

type Tx = Prisma.TransactionClient;

/** Namespace `kinesoft:*` (no se renombra con la marca; como los demás locks del repo). */
export const accountLockKey = (userId: string) => `kinesoft:portal-account:${userId}`;

async function lockAccountInTx(tx: Tx, userId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${accountLockKey(userId)}, 0))`;
}

/** Falla con motivo de negocio adentro de la tx (corta y revierte; se traduce a copy en la action). */
export class AccountWriteRefused extends Error {
  // BC4: `not_restorable` = un domicilio que se archivó CON la cuenta (`account`): no se restaura desde Ajustes.
  constructor(readonly reason: "stale" | "not_restorable" | Exclude<AddressPlan, { ok: true }>["reason"]) {
    super(reason);
  }
}

// ─── Lectura ───────────────────────────────────────────────────────────────────────────────────────────────────────

const PROFILE_SELECT = {
  firstName: true,
  lastName: true,
  documentId: true,
  passport: true,
  dateOfBirth: true,
  phone: true,
  billingName: true,
  billingTaxId: true,
  billingTaxCondition: true,
  termsAcceptedAt: true,
  updatedAt: true,
} as const;

const ADDRESS_SELECT = {
  id: true,
  label: true,
  line: true,
  unit: true,
  city: true,
  provinceCode: true,
  postalCode: true,
  notes: true,
  isPrimary: true,
  createdAt: true,
  updatedAt: true,
} as const;

type AddressRow = Prisma.PatientUserAddressGetPayload<{ select: typeof ADDRESS_SELECT }>;

/** Domicilios VIVOS de la cuenta (nunca los archivados), en el orden de la lista. */
export async function liveAddresses(userId: string, tx: Tx | typeof prisma = prisma): Promise<AddressRow[]> {
  const rows = await tx.patientUserAddress.findMany({
    where: { userId, archivedAt: null },
    select: ADDRESS_SELECT,
  });
  return sortAccountAddresses(rows);
}

/**
 * Consultorios a los que se puede mandar un pedido de cambio (D-PP-12): fichas VINCULADAS por userId y con escrituras
 * sin Actor abiertas (`surfacesOpen`; un consultorio suspendido no atiende pedidos, como `requestPortalProfileChange`).
 */
export async function propagationClinics(userId: string) {
  const refs = await listPortalPatients(userId);
  return refs.filter((r) => r.surfacesOpen);
}

/** «Mi cuenta» del hub (allow-list de K-ACC). */
export async function readMyAccount(me: PortalUser): Promise<MyAccountDTO> {
  const [profile, addresses, clinics] = await Promise.all([
    prisma.patientUserProfile.findUnique({ where: { userId: me.id }, select: PROFILE_SELECT }),
    liveAddresses(me.id),
    propagationClinics(me.id),
  ]);
  return {
    email: me.email,
    // `getPortalUser` no trae el proveedor del login: no se inventa (K-ACC).
    signInProvider: null,
    onboarded: !!(
      profile?.firstName &&
      profile.lastName &&
      profile.documentId &&
      profile.phone &&
      profile.termsAcceptedAt
    ),
    profile: toMyProfileDTO(profile),
    billing: toMyBillingDTO(profile),
    addresses: addresses.map(toMyAddressDTO),
    canAddAddress: addresses.length < MAX_ACCOUNT_ADDRESSES,
    clinics: clinics.map((r) => ({ slug: r.tenant.slug, name: r.tenant.name })),
  };
}

// ─── Snapshots para la propagación (D-PP-12/13) ────────────────────────────────────────────────────────────────────

function dateOnly(d: Date | null | undefined): string | null {
  return d ? d.toISOString().slice(0, 10) : null;
}

function primaryOf(rows: readonly AddressRow[]): AddressRow | null {
  return rows.find((a) => a.isPrimary) ?? null;
}

export type AccountWrite<T> = { before: AccountPropagationSnapshot; after: AccountPropagationSnapshot; data: T };

// ─── Perfil y facturación ──────────────────────────────────────────────────────────────────────────────────────────

/**
 * Datos personales (reemplazo completo del form). CAS opcional con `expectedUpdatedAt` (otra pestaña guardó en el
 * medio → `stale`). Devuelve el antes y el después del celular, la fecha y (HF-PASS) el pasaporte, lo único de acá que se
 * propaga: nunca nombre ni DNI, D-PP-12.
 */
export async function writeMyProfile(userId: string, input: MyProfileInputT): Promise<AccountWrite<null>> {
  return prisma.$transaction(async (tx) => {
    await lockAccountInTx(tx, userId);
    const current = await tx.patientUserProfile.findUnique({
      where: { userId },
      select: { phone: true, dateOfBirth: true, passport: true, updatedAt: true },
    });
    if (input.expectedUpdatedAt && (!current || +current.updatedAt !== +new Date(input.expectedUpdatedAt))) {
      throw new AccountWriteRefused("stale");
    }
    // `@db.Date`: fecha de calendario a medianoche UTC (AUDIT §5.11), nunca anclada a AR.
    const dateOfBirth = input.dateOfBirth ? new Date(`${input.dateOfBirth}T00:00:00.000Z`) : null;
    const data = {
      firstName: input.firstName,
      lastName: input.lastName,
      documentId: input.documentId,
      dateOfBirth,
      // GA WA2 · TEL-S1 (D-TEL-4): `undefined` = el form no lo mandó → Prisma no toca la columna (un crudo viejo queda
      // como está, lectura tolerante D-TEL-2); si vino, ya es E.164 (`MyProfileInput`). `after.phone` undefined no
      // propaga nada (`accountPropagationChanges` solo manda lo que cambió y tiene valor).
      phone: input.phone,
      // HF-PASS (M42e): `undefined` = no tocar (el llamador no conoce el campo); null = borrar; si no, ya normalizado.
      passport: input.passport,
    };
    await tx.patientUserProfile.upsert({ where: { userId }, create: { userId, ...data }, update: data });
    return {
      before: { phone: current?.phone ?? null, dateOfBirth: dateOnly(current?.dateOfBirth), passport: current?.passport ?? null },
      after: { phone: input.phone, dateOfBirth: input.dateOfBirth, passport: input.passport },
      data: null,
    };
  });
}

/** «Datos de facturación» (R6): no se propagan, los lee el consultorio cuando factura. `billingTaxId` ya normalizado. */
export async function writeMyBilling(userId: string, input: BillingDataInputT): Promise<MyBillingDTO> {
  return prisma.$transaction(async (tx) => {
    await lockAccountInTx(tx, userId);
    const data = {
      billingName: input.billingName,
      // El output de `BillingDataInput` (sin separadores, CUIT con verificador): nunca el crudo del form.
      billingTaxId: input.billingTaxId,
      billingTaxCondition: input.billingTaxCondition,
    };
    const row = await tx.patientUserProfile.upsert({
      where: { userId },
      create: { userId, ...data },
      update: data,
      select: PROFILE_SELECT,
    });
    return toMyBillingDTO(row);
  });
}

// ─── Domicilios ────────────────────────────────────────────────────────────────────────────────────────────────────

type AddressCoreAndExtras = Pick<AddressFieldsT, "line" | "unit" | "city" | "provinceCode" | "postalCode" | "label" | "notes">;

function addressData(a: AddressCoreAndExtras) {
  return {
    label: a.label ?? null,
    line: a.line,
    unit: a.unit ?? null,
    city: a.city,
    provinceCode: a.provinceCode,
    postalCode: a.postalCode ?? null,
    notes: a.notes ?? null,
  };
}

/** Los dos pasos del principal que rodean la operación (siempre acotados por `userId` y vivos). */
async function demote(tx: Tx, userId: string, id: string | null) {
  if (!id) return;
  await tx.patientUserAddress.updateMany({ where: { id, userId, archivedAt: null }, data: { isPrimary: false } });
}
async function promote(tx: Tx, userId: string, id: string | null) {
  if (!id) return;
  await tx.patientUserAddress.updateMany({ where: { id, userId, archivedAt: null }, data: { isPrimary: true } });
}

function planOrThrow(live: readonly AddressRow[], op: AddressOp): Extract<AddressPlan, { ok: true }> {
  const plan = planAddressMutation(live, op);
  if (!plan.ok) throw new AccountWriteRefused(plan.reason);
  return plan;
}

/**
 * Corre una mutación de domicilios bajo el lock de la cuenta y arma el antes/después del PRINCIPAL para la
 * propagación: `after.primaryAddress` va solo si el plan dice que cambió lo que ve el consultorio (`primaryChanged`);
 * si no, `undefined` = «el guardado no tocó el domicilio que se propaga».
 */
async function mutateAddresses<T>(
  userId: string,
  run: (tx: Tx, live: AddressRow[]) => Promise<{ plan: Extract<AddressPlan, { ok: true }>; data: T }>
): Promise<AccountWrite<T>> {
  return prisma.$transaction(async (tx) => {
    await lockAccountInTx(tx, userId);
    const live = await liveAddresses(userId, tx);
    const beforePrimary = primaryOf(live);
    const { plan, data } = await run(tx, live);
    const before: AccountPropagationSnapshot = { primaryAddress: beforePrimary };
    if (!plan.primaryChanged) return { before, after: {}, data };
    const afterPrimary = primaryOf(await liveAddresses(userId, tx));
    return { before, after: { primaryAddress: afterPrimary }, data };
  });
}

export async function addMyAddress(
  userId: string,
  input: AddressCoreAndExtras & { isPrimary: boolean }
): Promise<AccountWrite<{ id: string }>> {
  return mutateAddresses(userId, async (tx, live) => {
    // El tope de 5 se cuenta DENTRO de la tx y bajo el lock (handoff de K-ACC): `planAddressMutation` da `max`.
    const plan = planOrThrow(live, { kind: "add", isPrimary: input.isPrimary });
    await demote(tx, userId, plan.demoteId);
    const row = await tx.patientUserAddress.create({
      data: { userId, ...addressData(input), isPrimary: plan.newIsPrimary },
      select: { id: true },
    });
    return { plan, data: { id: row.id } };
  });
}

export async function updateMyAddress(
  userId: string,
  input: AddressCoreAndExtras & { id: string; isPrimary: boolean; expectedUpdatedAt?: string }
): Promise<AccountWrite<null>> {
  return mutateAddresses(userId, async (tx, live) => {
    const target = live.find((a) => a.id === input.id);
    // Ajeno o archivado: no está en `live` (que ya es solo de esta cuenta) → `not_found`, sin escribir nada.
    if (!target) throw new AccountWriteRefused("not_found");
    if (input.expectedUpdatedAt && +target.updatedAt !== +new Date(input.expectedUpdatedAt)) {
      throw new AccountWriteRefused("stale");
    }
    const next = addressData(input);
    const plan = planOrThrow(live, {
      kind: "update",
      id: target.id,
      isPrimary: input.isPrimary,
      coreChanged: addressCoreChanged(target as AddressFieldsT, next as AddressFieldsT),
    });
    await demote(tx, userId, plan.demoteId);
    const { count } = await tx.patientUserAddress.updateMany({
      where: { id: target.id, userId, archivedAt: null },
      data: { ...next, ...(plan.promoteId === target.id ? { isPrimary: true } : {}) },
    });
    if (count !== 1) throw new AccountWriteRefused("not_found");
    if (plan.promoteId !== target.id) await promote(tx, userId, plan.promoteId);
    return { plan, data: null };
  });
}

export async function setMyPrimaryAddress(userId: string, id: string): Promise<AccountWrite<null>> {
  return mutateAddresses(userId, async (tx, live) => {
    const plan = planOrThrow(live, { kind: "setPrimary", id });
    await demote(tx, userId, plan.demoteId);
    await promote(tx, userId, plan.promoteId);
    return { plan, data: null };
  });
}

/**
 * «Quitar» (D-PP-20): `archivedAt`, nunca DELETE. Si era el principal, sube el vivo más viejo. BC4 (C-ARC8): con motivo
 * `user`, que es lo que separa «lo quitó el paciente» (lo restaura él desde Ajustes) de «se fue con la cuenta»
 * (`account`, lo devuelve solo Plataforma al restaurar la cuenta).
 */
export async function archiveMyAddress(userId: string, id: string): Promise<AccountWrite<{ newPrimaryId: string | null }>> {
  return mutateAddresses(userId, async (tx, live) => {
    const plan = planOrThrow(live, { kind: "archive", id });
    const { count } = await tx.patientUserAddress.updateMany({
      where: { id, userId, archivedAt: null },
      // `isPrimary = false` también: un «Restaurar» con otro principal vivo chocaría con el único parcial.
      data: { archivedAt: new Date(), archivedReason: "user", isPrimary: false },
    });
    if (count !== 1) throw new AccountWriteRefused("not_found");
    await promote(tx, userId, plan.promoteId);
    return { plan, data: { newPrimaryId: plan.promoteId } };
  });
}

/** Domicilio que el paciente PUEDE restaurar: quitado por él (`user`) o de antes de BC4 (sin motivo). Nunca `account`. */
const restorableWhere = (userId: string) => ({
  userId,
  archivedAt: { not: null },
  OR: [{ archivedReason: null }, { archivedReason: "user" }],
});

/**
 * BC4 (C-ARC8, C-ARC5 «Domicilio principal con otro vivo»): «Restaurar» desde los Archivados de Ajustes. Corre por el
 * mismo plan que «Agregar» (`planAddressMutation` con `add`): respeta el tope de 5 vivos, y si vuelve como principal
 * (una fila de antes de BC4 que se archivó siendo principal) o es el único, BAJA al principal vivo primero, en la tx
 * (el único parcial `PatientUserAddress_primary_key` mira solo vivos). Limpia `archivedAt` y `archivedReason` en el
 * MISMO update. Uno archivado con la cuenta (`account`) → `not_restorable`, sin escribir.
 */
export async function restoreMyAddress(userId: string, id: string): Promise<AccountWrite<null>> {
  return mutateAddresses(userId, async (tx, live) => {
    const row = await tx.patientUserAddress.findFirst({
      where: { id, ...restorableWhere(userId) },
      select: { id: true, isPrimary: true },
    });
    if (!row) {
      const other = await tx.patientUserAddress.findFirst({ where: { id, userId }, select: { archivedReason: true } });
      throw new AccountWriteRefused(other?.archivedReason === "account" ? "not_restorable" : "not_found");
    }
    const plan = planOrThrow(live, { kind: "add", isPrimary: row.isPrimary });
    await demote(tx, userId, plan.demoteId);
    const { count } = await tx.patientUserAddress.updateMany({
      where: { id, ...restorableWhere(userId) },
      data: { archivedAt: null, archivedReason: null, isPrimary: plan.newIsPrimary },
    });
    if (count !== 1) throw new AccountWriteRefused("not_found");
    return { plan, data: null };
  });
}

/** «Archivados» de Ajustes: solo los que el paciente puede restaurar, el más reciente primero (máx. 20). */
export async function listMyArchivedAddresses(userId: string): Promise<MyArchivedAddressDTO[]> {
  const rows = await prisma.patientUserAddress.findMany({
    where: restorableWhere(userId),
    select: { ...ADDRESS_SELECT, archivedAt: true },
    orderBy: [{ archivedAt: "desc" }, { id: "desc" }],
    take: 20,
  });
  return rows.map((r) => ({ ...toMyAddressDTO(r), archivedAt: (r.archivedAt as Date).toISOString() }));
}

/** Un domicilio VIVO de la cuenta, para el «Pedir un cambio» del consultorio. null si no es de la cuenta. */
export async function readMyLiveAddress(userId: string, id: string): Promise<AddressRow | null> {
  return prisma.patientUserAddress.findFirst({ where: { id, userId, archivedAt: null }, select: ADDRESS_SELECT });
}
