"use server";

/**
 * ES4 S24d · «Mis datos» del portal: el paciente pide cambiar su contacto o su obra social y puede cerrar la sesión
 * en todos sus dispositivos. Solo funciones async (archivo `"use server"`); la lógica de escritura y la lectura del
 * perfil viven en `lib/portal-profile-internal.ts` (`server-only`), los tipos en `lib/portal-profile-types.ts`.
 *
 * `requestPortalProfileChange`, en orden:
 *   1. `requirePortalPatient(slug)`: ficha VINCULADA por (tenantId, userId), sin staff ni archivadas;
 *   2. `surfacesOpen`: un consultorio suspendido no recibe escrituras sin Actor (nadie del equipo las atendería);
 *   3. zod del contrato `PortalPendingChangesInput` (`.strict()`, topes, ≤ 4 KB, al menos un campo; desde GA WA2 ·
 *      TEL-S1 los teléfonos salen en E.164, C-TEL-2);
 *   4. rate-limit 3/h por (cuenta, consultorio): es una escritura que notifica al equipo; tres pedidos por hora
 *      alcanzan para corregir un error de tipeo y frenan que un loop llene la campana del consultorio;
 *   5. pedido PENDING (INSERT o UPDATE con CAS) — NUNCA la ficha;
 *   6. aviso al profesional asignado, a OWNER/ADMIN (ES4-D9) y a quien opera la agenda de todos (`agenda.operateAll`,
 *      la Secretaria que lo aprueba; ES4-Z b7) con los NOMBRES de los campos, sin valores.
 * Logs `portal.profile.*` con slug y campos: nunca valores ni el email.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requirePortalPatient } from "@/lib/portal-identity-internal";
import {
  notifyPortalProfileChange,
  portalProfileRateKey,
  upsertPendingChangeRequest,
} from "@/lib/portal-profile-internal";
import {
  PortalPendingChangesInput,
  pendingAddressFromAccount,
  type PortalPendingChangesT,
} from "@/lib/portal-pending-changes";
import type { PortalProfileFormState, PortalSignOutState } from "@/lib/portal-profile-types";
import { readMyLiveAddress } from "@/lib/patient-user-profile-internal";
import { clinicProfile, hubHome, hubProfile } from "@/lib/portal-paths";
import { rateLimit, rateLimitedMessage } from "@/lib/rate-limit";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { clearActiveTenantCookie } from "@/lib/tenant-choice";
import { clearTwoFactorCookies } from "@/lib/two-factor-cookie";
import { logger } from "@/lib/logger";
import { PHONE_COPY } from "@/lib/phone-schema";
import type { ActionResult } from "@/lib/validation";

const Slug = z.string().trim().min(1).max(100);
/** PP-ACC: id de un domicilio de la CUENTA («Se cargan desde tu cuenta»); la pertenencia se valida con `userId`. */
const AccountAddressId = z.string().trim().min(1).max(64);

const NO_REF = "No encontramos tu ficha en este consultorio. Volvé a Mis consultorios y probá de nuevo.";

/**
 * Mensaje por campo (voseo, sin jerga): el error de zod crudo no le sirve al paciente. GA WA2 · TEL-S1: un teléfono que
 * no se entiende muestra el copy de `PHONE_COPY` (falta el área, revisalo), que dice qué corregir; el de abajo queda
 * para el resto de los errores del grupo.
 */
const FIELD_ERRORS: Record<string, string> = {
  phone: PHONE_COPY.invalid,
  email: "Revisá el email: no parece válido.",
  emergencyContact: "Para el contacto de emergencia necesitamos nombre y un teléfono.",
  coverage: "Para la obra social necesitamos al menos su nombre.",
  dateOfBirth: "Revisá la fecha de nacimiento.",
  address: "Revisá el domicilio.",
};

// «Cargá el teléfono.» no entra: el contacto de emergencia sin teléfono muestra el mensaje del grupo, que dice qué falta.
const PHONE_MESSAGES = new Set<string>([
  PHONE_COPY.invalid,
  PHONE_COPY.missingArea,
  PHONE_COPY.landlineForWa,
  PHONE_COPY.foreignNotAllowed,
]);

function fieldErrorsOf(error: z.ZodError): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const key = typeof issue.path[0] === "string" ? issue.path[0] : "";
    if (!FIELD_ERRORS[key] || out[key]) continue;
    // El teléfono propio o el del contacto de emergencia: el mensaje de `phoneField` ya es para el paciente.
    const phoneIssue = issue.path[issue.path.length - 1] === "phone" && PHONE_MESSAGES.has(issue.message);
    out[key] = [phoneIssue ? issue.message : FIELD_ERRORS[key]];
  }
  return out;
}

export async function requestPortalProfileChange(input: {
  tenantSlug: string;
  changes: unknown;
  /**
   * PP-ACC (§5.1, prototipo «Pedir un cambio»): el domicilio se elige de los de la cuenta. El server lo lee con
   * `where: { id, userId }` y lo pone como `changes.address` (sin etiqueta ni indicaciones); un id ajeno o archivado es
   * rechazo y no se escribe nada.
   */
  accountAddressId?: string | null;
}): Promise<ActionResult<{ fields: string[] }>> {
  const slug = Slug.safeParse(input.tenantSlug);
  // ES4-Z (b): «Sin acceso.» no decía qué hacer.
  if (!slug.success) return { ok: false, error: NO_REF };
  const ref = await requirePortalPatient(slug.data);
  if (!ref) return { ok: false, error: NO_REF };
  if (!ref.surfacesOpen) {
    return {
      ok: false,
      error: "Tu consultorio no está recibiendo pedidos por acá por ahora. Escribiles directamente.",
    };
  }

  let rawChanges: unknown = input.changes;
  if (input.accountAddressId != null) {
    const addrId = AccountAddressId.safeParse(input.accountAddressId);
    const addr = addrId.success ? await readMyLiveAddress(ref.userId, addrId.data) : null;
    if (!addr) {
      return { ok: false, error: "Ese domicilio ya no está en tu cuenta. Actualizá la página y elegí otro." };
    }
    const base = rawChanges && typeof rawChanges === "object" && !Array.isArray(rawChanges) ? rawChanges : {};
    rawChanges = { ...base, address: pendingAddressFromAccount(addr) };
  }

  const parsed = PortalPendingChangesInput.safeParse(rawChanges);
  if (!parsed.success) {
    const fieldErrors = fieldErrorsOf(parsed.error);
    const first = Object.values(fieldErrors)[0]?.[0];
    return { ok: false, error: first ?? "Completá al menos un dato para cambiar.", fieldErrors };
  }

  const rl = await rateLimit(portalProfileRateKey(ref.userId, ref.tenantId), { limit: 3, windowMs: 3_600_000 });
  if (!rl.ok) {
    logger.warn("portal.profile.refused", { tenantSlug: ref.tenant.slug, reason: "rate_limited" });
    return { ok: false, error: rateLimitedMessage(rl.retryAfterMs) };
  }

  const r = await upsertPendingChangeRequest(ref, parsed.data);
  if (!r.ok) {
    logger.warn("portal.profile.refused", { tenantSlug: ref.tenant.slug, reason: r.reason });
    return {
      ok: false,
      error:
        r.reason === "invalid"
          ? "Ya tenés un pedido abierto con muchos cambios. Esperá a que el consultorio lo revise o escribiles directamente."
          : "No pudimos guardar tu pedido. Probá de nuevo en un momento.",
    };
  }

  // ES4-D9: sin valores (son datos personales y la campana los replicaría); el equipo los ve en la ficha (S24r).
  await notifyPortalProfileChange(ref, r.fields, "portal");
  logger.info("portal.profile.requested", { tenantSlug: ref.tenant.slug, mode: r.mode, fields: r.fields });
  // PP (K-NAV): las rutas nuevas salen de `lib/portal-paths.ts`. `/portal/me` redirige a `hubProfile()` (UI-PERFIL).
  revalidatePath(hubProfile());
  revalidatePath(clinicProfile(ref.tenant.slug));
  return { ok: true, data: { fields: r.fields } };
}

/** Texto del form: recortado; vacío = «no lo cambio». */
function text(fd: FormData, name: string): string {
  const v = fd.get(name);
  return typeof v === "string" ? v.trim() : "";
}

const FORM_KEYS = ["phone", "email", "ecName", "ecRelation", "ecPhone", "insurerName", "planName", "memberId"] as const;

/**
 * Del form a la forma del contrato. Un grupo (contacto de emergencia, obra social) entra si el paciente completó
 * cualquiera de sus campos: si falta el obligatorio, lo dice zod con el mensaje del grupo.
 */
function changesFromForm(fd: FormData): PortalPendingChangesT {
  const c: PortalPendingChangesT = {};
  const phone = text(fd, "phone");
  if (phone) c.phone = phone;
  const email = text(fd, "email");
  if (email) c.email = email.toLowerCase();
  const [ecName, ecRelation, ecPhone] = [text(fd, "ecName"), text(fd, "ecRelation"), text(fd, "ecPhone")];
  if (ecName || ecRelation || ecPhone) c.emergencyContact = { name: ecName, relation: ecRelation || null, phone: ecPhone };
  const [insurerName, planName, memberId] = [text(fd, "insurerName"), text(fd, "planName"), text(fd, "memberId")];
  if (insurerName || planName || memberId) {
    c.coverage = { insurerName, planName: planName || null, memberId: memberId || null };
  }
  return c;
}

/** Action del form «Pedir un cambio» con la forma de `useFormState` (anda sin JS). */
export async function submitPortalProfileChange(
  _prev: PortalProfileFormState,
  fd: FormData
): Promise<PortalProfileFormState> {
  const slug = text(fd, "slug");
  const r = await requestPortalProfileChange({ tenantSlug: slug, changes: changesFromForm(fd) });
  if (r.ok) return { status: "sent", slug, fields: r.data.fields, at: Date.now() };
  const values: Record<string, string> = {};
  for (const k of FORM_KEYS) values[k] = text(fd, k).slice(0, 200);
  return { status: "error", slug, error: r.error, values, ...(r.fieldErrors ? { fieldErrors: r.fieldErrors } : {}) };
}

/**
 * «Cerrar sesión en todos lados»: revoca TODOS los refresh tokens de la cuenta en GoTrue (`scope: "global"`), no solo
 * el de este navegador; para un celular perdido o una PC compartida. supabase-js no tira: el `{ error }` se chequea y
 * se muestra (sin eso, una falla de red dejaba al paciente creyendo que cerró las otras sesiones). Si sale bien,
 * borra las cookies propias como `/api/auth/sign-out` y vuelve al portal.
 *
 * CF6d QF-PORT (barrido, ratchet `cf6d-redirect-result`): `| undefined` porque al redirigir el cliente recibe
 * `undefined` (Next 14); los dos llamadores ya leen con `?.`.
 */
export async function signOutPortalEverywhere(
  _prev: PortalSignOutState | undefined,
  _fd: FormData
): Promise<PortalSignOutState | undefined> {
  const supabase = getSupabaseServerClient();
  const { error } = await supabase.auth.signOut({ scope: "global" });
  if (error) {
    logger.warn("portal.signout_global.failed", { error: error.name, status: error.status ?? null });
    return {
      status: "error",
      error: "No pudimos cerrar tus otras sesiones. Revisá tu conexión y probá de nuevo.",
    };
  }
  clearActiveTenantCookie();
  clearTwoFactorCookies();
  logger.info("portal.signout_global.done", {});
  redirect(hubHome());
}
