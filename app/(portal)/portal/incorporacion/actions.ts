"use server";

/**
 * PP-UI-AUTH (W4, §5.1 «incorporación», PP0-f) · «Crear mi cuenta»: nombre, apellido, DNI, celular y los Términos (más el
 * pasaporte opcional desde el hotfix HF-PASS del 29-nov, M42e).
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
 *
 * CF6d QF-PORT (C-QF-PORT): las dos actions de este archivo declaran `Promise<ActionResult<never> | undefined>`. Al
 * redirigir, en el cliente resuelven `undefined` (Next 14) y la navegación llega después: leer `r.ok` ahí tiraba un
 * TypeError que `useLightSave` pintaba como «Algo falló al guardar» durante ~1 s. Con el `| undefined` declarado, TS
 * obliga al form a tratarlo como «navegando» (`components/portal/auth/redirect-result.ts`); lo custodia el ratchet
 * `tests/unit/cf6d-redirect-result.test.ts`.
 * La fecha de nacimiento NO está en el form (no la pide el prototipo) pero el schema de ACC es «reemplazo completo»:
 * viaja oculta la que ya tenía la cuenta, para no borrarla.
 *
 * Logs: solo el motivo (`portal.onboarding.*`), nunca nombre, DNI, celular ni email (C-PP6).
 *
 * CF6c LEG-GATE (§36 Anexo C, C-LEG4 / L7) · `acceptPortalLegalUpdate`: la re-aceptación liviana (`LegalUpdateForm`)
 * para quien ya había aceptado OTRA versión (el gate compara por igualdad, `portalLegalState`). Solo la casilla: los
 * datos ya los dio en la incorporación.
 */
import { redirect } from "next/navigation";
import { z } from "zod";
import { prismaService } from "@/lib/db";
import { getPortalUser } from "@/lib/portal-identity-internal";
import { updateMyProfile } from "@/lib/patient-user-profile";
import { PHONE_COPY, phoneField } from "@/lib/phone-schema";
import { LEGAL_ACCEPT_ERROR, LEGAL_VERSION, legalAcceptedFromForm } from "@/lib/legal";
import { recordLegalAcceptanceInTx } from "@/lib/legal-acceptance-internal";
import { logger } from "@/lib/logger";
import type { ActionResult } from "@/lib/validation";
import { safePortalNext } from "@/lib/portal-paths";
import { portalWelcomeHref } from "@/components/portal/auth/auth-paths";

const NO_SESSION = "Tu sesión venció. Volvé a ingresar.";
const FAILED = "No pudimos guardar tus datos. Probá de nuevo en un momento.";

function text(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === "string" ? v : "";
}

export async function completePortalOnboarding(formData: FormData): Promise<ActionResult<never> | undefined> {
  const me = await getPortalUser();
  if (!me || me.denied) return { ok: false, error: NO_SESSION };

  if (!legalAcceptedFromForm(formData.get("acceptLegal"))) {
    return { ok: false, error: LEGAL_ACCEPT_ERROR, fieldErrors: { acceptLegal: [LEGAL_ACCEPT_ERROR] } };
  }

  // GA WA2 (TEL-S1, fila 7): la incorporación pide un CELULAR (es el canal de avisos); `MyProfileInput` acepta cualquier
  // teléfono porque lo comparte con «Datos personales».
  const ph = phoneField({ mobileOnly: true }).safeParse(text(formData, "phone"));
  if (!ph.success) {
    const m = ph.error.issues[0]?.message ?? PHONE_COPY.invalid;
    return { ok: false, error: m, fieldErrors: { phone: [m] } };
  }

  const expected = text(formData, "expectedUpdatedAt");
  const saved = await updateMyProfile({
    firstName: text(formData, "firstName"),
    lastName: text(formData, "lastName"),
    documentId: text(formData, "documentId"),
    // HF-PASS (M42e): «Pasaporte (opcional)». Solo si el form trae el campo (ausente = no tocar: un form viejo en caché no
    // borra el de la cuenta); vacío = sin pasaporte. Lo valida y normaliza `MyProfileInput` (copy en `fieldErrors.passport`).
    ...(formData.get("passport") === null ? {} : { passport: text(formData, "passport") }),
    phone: ph.data ?? "",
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

/**
 * Lo único que la re-aceptación lee del form, con forma cerrada (`.strict()`): la casilla (se decide con la regla común,
 * `legalAcceptedFromForm`) y el destino (se sanea con `safePortalNext`: solo `/portal…`).
 */
const ReacceptInput = z
  .object({ acceptLegal: z.unknown(), next: z.string().max(2048).nullable() })
  .strict();

/**
 * CF6c LEG-GATE (C-LEG4, literal): «`acceptPortalLegalUpdate` hace el `updateMany` de `actions.ts:69-70` y
 * `recordLegalAcceptanceInTx({ via: "portal_reaccept" })` en la misma tx. La fecha de una aceptación vigente no se pisa.»
 *   1. sesión del portal verificada y NO denegada (staff, superadmin y deshabilitada → sin escribir);
 *   2. la casilla (solo un sí explícito); sin ella no se escribe nada;
 *   3. UN UPDATE acotado por el userId de la sesión, con los mismos `data` y la misma compuerta de versión que la
 *      incorporación (`termsVersion: { not: LEGAL_VERSION }`: una aceptación vigente no se pisa, ni por un reenvío ni por
 *      otra pestaña), y en la MISMA tx `legal.accepted {version, via: "portal_reaccept"}` solo si cambió la fila.
 *      Decisión de sesión (LEG-GATE-D1): el `where` exige además `termsAcceptedAt` NO nulo, en vez del `OR [null, otra
 *      versión]` de la incorporación. Esta action es solo para quien ya aceptó otra versión; con el `OR`, una fila con
 *      datos a medias y sin Términos (o un POST armado a mano) quedaba incorporada sin pasar por nombre, DNI y celular.
 *      Sin fila o sin aceptación previa: 0 filas, ningún evento, y el gate del destino lo manda a la incorporación;
 *   4. `redirect(303)` al `next` saneado: un link directo a un turno pasa por esta pantalla y vuelve a ese turno.
 * Logs: solo el motivo (`portal.legal_reaccept.*`), nunca el email (C-PP6).
 */
export async function acceptPortalLegalUpdate(formData: FormData): Promise<ActionResult<never> | undefined> {
  const me = await getPortalUser();
  if (!me || me.denied) return { ok: false, error: NO_SESSION };

  const rawNext = formData.get("next");
  const input = ReacceptInput.safeParse({
    acceptLegal: formData.get("acceptLegal"),
    next: typeof rawNext === "string" ? rawNext : null,
  });
  if (!input.success) return { ok: false, error: FAILED };
  if (!legalAcceptedFromForm(input.data.acceptLegal)) {
    return { ok: false, error: LEGAL_ACCEPT_ERROR, fieldErrors: { acceptLegal: [LEGAL_ACCEPT_ERROR] } };
  }

  let changed = false;
  try {
    await prismaService.$transaction(async (tx) => {
      const r = await tx.patientUserProfile.updateMany({
        where: { userId: me.id, termsAcceptedAt: { not: null }, termsVersion: { not: LEGAL_VERSION } },
        data: { termsVersion: LEGAL_VERSION, termsAcceptedAt: new Date() },
      });
      if (r.count > 0) {
        changed = true;
        await recordLegalAcceptanceInTx(tx, { userId: me.id, via: "portal_reaccept" });
      }
    });
  } catch (e) {
    logger.error("portal.legal_reaccept.failed", { name: e instanceof Error ? e.name : typeof e });
    return { ok: false, error: FAILED };
  }
  logger.info(changed ? "portal.legal_reaccept.done" : "portal.legal_reaccept.noop", {});
  redirect(safePortalNext(input.data.next));
}
