"use server";

/**
 * PP-ACC (W2, plan §33 §5.1 «Perfil del hub»; D-PP-12/13/14/20, G3, R6): actions de la CUENTA del paciente. Contrato
 * (firmas, zod, DTO) de K-ACC en `lib/patient-user-profile-types.ts`; el `satisfies` del final hace que `tsc` falle si
 * una firma se aparta. La escritura vive en `lib/patient-user-profile-internal.ts`.
 *
 * Cada action: `getPortalUser()` (sesión verificada; staff ≠ paciente, AUDIT §5.22) → zod → canal service con el
 * userId de la SESIÓN (las tablas son SERVICE_ONLY; ningún input lleva userId) → propagación opt-in a los consultorios.
 *
 * Propagación (D-PP-12/13): solo celular, fecha de nacimiento y el domicilio PRINCIPAL, y solo a los consultorios que
 * el paciente eligió (`propagateToSlugs`); nunca nombre, DNI ni email. Es un PEDIDO de cambio que el consultorio
 * aprueba (la ficha no se toca desde el portal: S24d).
 *
 * BC4 (ARC-PORT, C-ARC8, D-ARC-14): «Eliminar mi cuenta» ARCHIVA la cuenta en el acto (antes, G3: solo un ticket que no
 * tocaba nada) y solo Plataforma la restaura. «Restaurar» un domicilio quitado y su lista («Archivados» en Ajustes)
 * también viven acá. La escritura de la cuenta está en `lib/patient-account-archive-internal.ts`.
 *
 * Logs `portal.account.*`: solo motivo y slug; nunca valores, email ni el id del domicilio (C-PP6).
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import {
  ADDRESS_PLAN_COPY,
  AddAddressInput,
  ArchiveAddressInput,
  BillingDataInput,
  MyProfileInput,
  PORTAL_ACCOUNT_COPY,
  RequestAccountDeletionInput,
  RestoreAddressInput,
  SetPrimaryAddressInput,
  UpdateAddressInput,
  type AddAddressInputRaw,
  type ArchiveAddressInputRaw,
  type BillingDataInputRaw,
  type MyAccountDTO,
  type MyArchivedAddressDTO,
  type MyBillingDTO,
  type MyProfileInputRaw,
  type PatientUserProfileActions,
  type PropagationResult,
  type RequestAccountDeletionInputRaw,
  type RestoreAddressInputRaw,
  type SetPrimaryAddressInputRaw,
  type UpdateAddressInputRaw,
} from "@/lib/patient-user-profile-types";
import { getPortalUser, type PortalUser } from "@/lib/portal-identity-internal";
import {
  AccountWriteRefused,
  addMyAddress,
  archiveMyAddress,
  listMyArchivedAddresses,
  readMyAccount,
  restoreMyAddress as restoreMyAddressInternal,
  setMyPrimaryAddress,
  updateMyAddress,
  writeMyBilling,
  writeMyProfile,
} from "@/lib/patient-user-profile-internal";
import { archivePatientAccount } from "@/lib/patient-account-archive-internal";
import { propagateAccountChange } from "@/lib/portal-profile-internal";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { hubAddresses, hubBilling, hubProfile, hubProfileDetails } from "@/lib/portal-paths";
import { logger } from "@/lib/logger";
import type { ActionResult } from "@/lib/validation";

const COPY = {
  noSession: "Tu sesión venció. Volvé a ingresar.",
  stale: "Cambiaste estos datos en otra pestaña. Actualizá la página para ver la versión actual.",
  failed: "No pudimos guardar los cambios. Probá de nuevo en un momento.",
  invalid: "Revisá los datos.",
} as const;

/**
 * Sesión del portal que puede tener cuenta de paciente. Staff → null (AUDIT §5.22: el staff que también es paciente usa
 * otro email, R8). `getPortalUser` ya descarta sin sesión, email sin verificar (y, con ID, deshabilitados/superadmin).
 */
async function accountUser(): Promise<PortalUser | null> {
  const me = await getPortalUser();
  return me && !me.isStaff ? me : null;
}

function zodFailure(e: z.ZodError): { ok: false; error: string; fieldErrors: Record<string, string[]> } {
  const fieldErrors: Record<string, string[]> = {};
  for (const issue of e.issues) {
    const key = issue.path.map(String).join(".") || "_";
    (fieldErrors[key] ??= []).push(issue.message);
  }
  const first = e.issues[0]?.message;
  return { ok: false, error: first ?? COPY.invalid, fieldErrors };
}

/** Un rechazo de negocio (tope, ajeno, principal, CAS) o un error de la base → copy. Nunca el texto crudo. */
function writeFailure(e: unknown, op: string): { ok: false; error: string } {
  if (e instanceof AccountWriteRefused) {
    logger.info("portal.account.refused", { op, reason: e.reason });
    const error =
      e.reason === "stale"
        ? COPY.stale
        : e.reason === "not_restorable"
          ? PORTAL_ACCOUNT_COPY.addressNotRestorable
          : ADDRESS_PLAN_COPY[e.reason];
    return { ok: false, error };
  }
  // Sin `e.message`: un error de Prisma puede traer valores del domicilio o del DNI. Alcanza con el código.
  logger.error("portal.account.failed", {
    op,
    name: e instanceof Error ? e.name : typeof e,
    code: e instanceof Prisma.PrismaClientKnownRequestError ? e.code : undefined,
  });
  return { ok: false, error: COPY.failed };
}

function revalidateAccount(...paths: string[]) {
  for (const p of new Set([hubProfile(), ...paths])) revalidatePath(p);
}

export async function getMyAccount(): Promise<ActionResult<MyAccountDTO>> {
  const me = await accountUser();
  if (!me) return { ok: false, error: COPY.noSession };
  return { ok: true, data: await readMyAccount(me) };
}

export async function updateMyProfile(input: MyProfileInputRaw): Promise<ActionResult<PropagationResult>> {
  const me = await accountUser();
  if (!me) return { ok: false, error: COPY.noSession };
  const parsed = MyProfileInput.safeParse(input);
  if (!parsed.success) return zodFailure(parsed.error);
  let snap;
  try {
    snap = await writeMyProfile(me.id, parsed.data);
  } catch (e) {
    return writeFailure(e, "profile");
  }
  const propagation = await propagateAccountChange(me.id, parsed.data.propagateToSlugs, snap);
  revalidateAccount(hubProfileDetails());
  return { ok: true, data: propagation };
}

export async function addAddress(input: AddAddressInputRaw): Promise<ActionResult<{ id: string } & PropagationResult>> {
  const me = await accountUser();
  if (!me) return { ok: false, error: COPY.noSession };
  const parsed = AddAddressInput.safeParse(input);
  if (!parsed.success) return zodFailure(parsed.error);
  let w;
  try {
    w = await addMyAddress(me.id, parsed.data);
  } catch (e) {
    return writeFailure(e, "address.add");
  }
  const propagation = await propagateAccountChange(me.id, parsed.data.propagateToSlugs, w);
  revalidateAccount(hubAddresses());
  return { ok: true, data: { id: w.data.id, ...propagation } };
}

export async function updateAddress(input: UpdateAddressInputRaw): Promise<ActionResult<PropagationResult>> {
  const me = await accountUser();
  if (!me) return { ok: false, error: COPY.noSession };
  const parsed = UpdateAddressInput.safeParse(input);
  if (!parsed.success) return zodFailure(parsed.error);
  let w;
  try {
    w = await updateMyAddress(me.id, parsed.data);
  } catch (e) {
    return writeFailure(e, "address.update");
  }
  const propagation = await propagateAccountChange(me.id, parsed.data.propagateToSlugs, w);
  revalidateAccount(hubAddresses());
  return { ok: true, data: propagation };
}

export async function archiveAddress(
  input: ArchiveAddressInputRaw
): Promise<ActionResult<{ newPrimaryId: string | null } & PropagationResult>> {
  const me = await accountUser();
  if (!me) return { ok: false, error: COPY.noSession };
  const parsed = ArchiveAddressInput.safeParse(input);
  if (!parsed.success) return zodFailure(parsed.error);
  let w;
  try {
    w = await archiveMyAddress(me.id, parsed.data.id);
  } catch (e) {
    return writeFailure(e, "address.archive");
  }
  const propagation = await propagateAccountChange(me.id, parsed.data.propagateToSlugs, w);
  revalidateAccount(hubAddresses());
  return { ok: true, data: { newPrimaryId: w.data.newPrimaryId, ...propagation } };
}

export async function setPrimaryAddress(input: SetPrimaryAddressInputRaw): Promise<ActionResult<PropagationResult>> {
  const me = await accountUser();
  if (!me) return { ok: false, error: COPY.noSession };
  const parsed = SetPrimaryAddressInput.safeParse(input);
  if (!parsed.success) return zodFailure(parsed.error);
  let w;
  try {
    w = await setMyPrimaryAddress(me.id, parsed.data.id);
  } catch (e) {
    return writeFailure(e, "address.setPrimary");
  }
  const propagation = await propagateAccountChange(me.id, parsed.data.propagateToSlugs, w);
  revalidateAccount(hubAddresses());
  return { ok: true, data: propagation };
}

export async function updateBillingData(input: BillingDataInputRaw): Promise<ActionResult<MyBillingDTO>> {
  const me = await accountUser();
  if (!me) return { ok: false, error: COPY.noSession };
  const parsed = BillingDataInput.safeParse(input);
  if (!parsed.success) return zodFailure(parsed.error);
  try {
    const billing = await writeMyBilling(me.id, parsed.data);
    revalidateAccount(hubBilling());
    return { ok: true, data: billing };
  } catch (e) {
    return writeFailure(e, "billing");
  }
}

/**
 * BC4 (C-ARC8): restaurar un domicilio que quitó el paciente. Si vuelve como principal, baja al otro en la tx; si eso
 * cambia el principal que ve el consultorio, se propaga como cualquier cambio (D-PP-13).
 */
export async function restoreMyAddress(input: RestoreAddressInputRaw): Promise<ActionResult<PropagationResult>> {
  const me = await accountUser();
  if (!me) return { ok: false, error: COPY.noSession };
  const parsed = RestoreAddressInput.safeParse(input);
  if (!parsed.success) return zodFailure(parsed.error);
  let w;
  try {
    w = await restoreMyAddressInternal(me.id, parsed.data.id);
  } catch (e) {
    return writeFailure(e, "address.restore");
  }
  const propagation = await propagateAccountChange(me.id, parsed.data.propagateToSlugs, w);
  revalidateAccount(hubAddresses());
  return { ok: true, data: propagation };
}

/** «Archivados» de Ajustes: los domicilios que el paciente quitó y puede restaurar (nunca los que se fueron con la cuenta). */
export async function getMyArchivedAddresses(): Promise<ActionResult<MyArchivedAddressDTO[]>> {
  const me = await accountUser();
  if (!me) return { ok: false, error: COPY.noSession };
  return { ok: true, data: await listMyArchivedAddresses(me.id) };
}

/**
 * BC4 (C-ARC8, D-ARC-14): «Eliminar mi cuenta» archiva la cuenta de la SESIÓN en el acto (sin ticket). `message` se
 * valida y se descarta (no hay a quién mandarlo y nunca va a un log). `requested` = la baja quedó hecha (ver
 * `RequestAccountDeletionAction`). Después del commit, cierra la sesión actual: la cuenta ya está deshabilitada y
 * baneada, así que la próxima request igual la cortaría (`disabledAt`); cerrarla acá borra las cookies ya.
 */
export async function requestAccountDeletion(
  input: RequestAccountDeletionInputRaw
): Promise<ActionResult<{ status: "requested" | "already_requested" }>> {
  const me = await accountUser();
  if (!me) return { ok: false, error: COPY.noSession };
  const parsed = RequestAccountDeletionInput.safeParse(input);
  if (!parsed.success) return zodFailure(parsed.error);
  const r = await archivePatientAccount(me.id);
  if (!r.ok) return r;
  await signOutAfterArchive();
  revalidateAccount();
  return { ok: true, data: { status: "requested" } };
}

/** Cierre de la sesión actual (todas las del usuario: `global`). supabase-js no tira, pero el entorno puede: nunca rompe la baja. */
async function signOutAfterArchive(): Promise<void> {
  try {
    const { error } = await getSupabaseServerClient().auth.signOut({ scope: "global" });
    if (error) logger.warn("portal.account.archive_signout_failed", { status: (error as { status?: number }).status ?? null });
  } catch (e) {
    logger.warn("portal.account.archive_signout_failed", { status: e instanceof Error ? e.name : "throw" });
  }
}

// `tsc` falla acá si una firma se aparta del contrato de K-ACC (no se exporta: el archivo es "use server").
const _contract = {
  getMyAccount,
  updateMyProfile,
  addAddress,
  updateAddress,
  archiveAddress,
  setPrimaryAddress,
  updateBillingData,
  requestAccountDeletion,
} satisfies PatientUserProfileActions;
void _contract;
