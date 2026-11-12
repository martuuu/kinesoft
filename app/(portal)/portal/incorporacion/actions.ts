"use server";

/**
 * PP-UI-AUTH (W4, §5.1 «incorporación», PP0-f) · «Crear mi cuenta»: nombre, apellido, DNI, celular y los Términos.
 *
 * Por qué una action propia y no solo `updateMyProfile` desde el cliente: la incorporación tiene que dejar los Términos
 * aceptados (`PatientUserProfile.termsVersion` + `termsAcceptedAt`, el par que M27 creó para esto y que el CHECK
 * `PatientUserProfile_terms_check` exige juntos), y eso NO lo escribe ACC (el perfil del hub no toca los términos). Acá:
 *   1. sesión del portal verificada y NO denegada (`getPortalUser`; staff, superadmin y deshabilitada → sin escribir);
 *   2. la casilla con la regla común del repo (`legalAcceptedFromForm`: solo un sí explícito); sin ella no se escribe
 *      nada, ni el perfil;
 *   3. los datos por la action REAL de ACC (`updateMyProfile`: zod con los CHECK de M27, lock de la cuenta, CAS con
 *      `expectedUpdatedAt`, upsert). Sin propagación: la incorporación no le manda pedidos de cambio a los consultorios
 *      (D-PP-12: DNI y nombre nunca se propagan; el celular lo propaga el paciente después desde Perfil, si quiere);
 *   4. los Términos con `LEGAL_VERSION` (la misma versión que acepta el staff) en UN UPDATE acotado por el userId de la
 *      sesión, solo si faltaban o eran de otra versión (canal service: la tabla es SERVICE_ONLY), y en la MISMA tx el
 *      evento `legal.accepted` (`via: "portal_onboarding"`, con ip y user-agent: H-AUTH-3, integrador de W4) que deja el
 *      resto del repo como prueba del consentimiento. El evento sale solo si el UPDATE cambió la fila (reenviar el form
 *      con los Términos vigentes no duplica la prueba);
 *   5. `redirect(303)` a la bienvenida con el `next` saneado (`safePortalNext`, solo `/portal…`).
 * La fecha de nacimiento NO está en el form (no la pide el prototipo) pero el schema de ACC es «reemplazo completo»:
 * viaja oculta la que ya tenía la cuenta, para no borrarla.
 *
 * Logs: solo el motivo (`portal.onboarding.*`), nunca nombre, DNI, celular ni email (C-PP6).
 */
import { redirect } from "next/navigation";
import { prismaService } from "@/lib/db";
import { getPortalUser } from "@/lib/portal-identity-internal";
import { updateMyProfile } from "@/lib/patient-user-profile";
import { LEGAL_ACCEPT_ERROR, LEGAL_VERSION, legalAcceptedFromForm } from "@/lib/legal";
import { recordLegalAcceptanceInTx } from "@/lib/legal-acceptance-internal";
import { logger } from "@/lib/logger";
import type { ActionResult } from "@/lib/validation";
import { portalWelcomeHref } from "@/components/portal/auth/auth-paths";

const NO_SESSION = "Tu sesión venció. Volvé a ingresar.";
const FAILED = "No pudimos guardar tus datos. Probá de nuevo en un momento.";

function text(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === "string" ? v : "";
}

export async function completePortalOnboarding(formData: FormData): Promise<ActionResult<never>> {
  const me = await getPortalUser();
  if (!me || me.denied) return { ok: false, error: NO_SESSION };

  if (!legalAcceptedFromForm(formData.get("acceptLegal"))) {
    return { ok: false, error: LEGAL_ACCEPT_ERROR, fieldErrors: { acceptLegal: [LEGAL_ACCEPT_ERROR] } };
  }

  const expected = text(formData, "expectedUpdatedAt");
  const saved = await updateMyProfile({
    firstName: text(formData, "firstName"),
    lastName: text(formData, "lastName"),
    documentId: text(formData, "documentId"),
    phone: text(formData, "phone"),
    dateOfBirth: text(formData, "dateOfBirth") || null,
    propagateToSlugs: [],
    ...(expected ? { expectedUpdatedAt: expected } : {}),
  });
  if (!saved.ok) return saved;

  try {
    // `updateMyProfile` ya hizo el upsert: la fila existe. Solo si faltaban o eran de otra versión (no se pisa la fecha
    // de una aceptación vigente si alguien vuelve a mandar el form).
    await prismaService.$transaction(async (tx) => {
      const r = await tx.patientUserProfile.updateMany({
        where: { userId: me.id, OR: [{ termsAcceptedAt: null }, { termsVersion: { not: LEGAL_VERSION } }] },
        data: { termsVersion: LEGAL_VERSION, termsAcceptedAt: new Date() },
      });
      if (r.count > 0) await recordLegalAcceptanceInTx(tx, { userId: me.id, via: "portal_onboarding" });
    });
  } catch (e) {
    logger.error("portal.onboarding.terms_failed", { name: e instanceof Error ? e.name : typeof e });
    return { ok: false, error: FAILED };
  }
  logger.info("portal.onboarding.done", {});
  redirect(portalWelcomeHref(text(formData, "next")));
}
