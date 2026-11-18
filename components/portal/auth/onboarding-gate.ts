import "server-only";
/**
 * PP-UI-AUTH (W4, §5.1 «incorporación»): ¿la cuenta del portal tiene que pasar por la incorporación?
 *
 * Regla: SÍ mientras no haya `PatientUserProfile` con los Términos VIGENTES aceptados. Es lo que escribe
 * `completePortalOnboarding` al final, después de nombre, DNI y celular (`updateMyProfile` de ACC): una fila con datos
 * pero sin términos (p. ej. alguien que entró a Perfil antes de PP-W4) también vuelve a la incorporación, que le
 * precarga lo que ya tiene. Las cuentas de antes de PP (fichas vinculadas por ES4, sin fila) pasan UNA vez.
 *
 * CF6c LEG-GATE (§36 Anexo C, L6 / C-LEG4): el gate compara por IGUALDAD de versión (`termsVersion !== LEGAL_VERSION`),
 * no por fecha ni por «hay aceptación». Antes devolvía `!termsAcceptedAt`: el día que se suba `LEGAL_VERSION` (push B,
 * C-LEG7) ningún paciente iba a volver a aceptar, que es lo que el aviso de 15 días le promete al titular (D-CF6-C14).
 * Igualdad y no `<`: un rollback del push B (versión del deploy anterior a la aceptada) también vuelve a pedir, en vez
 * de dejar pasar a alguien que aceptó un texto que hoy no rige. Mientras `LEGAL_VERSION` no cambie el gate es INERTE
 * para todo perfil que aceptó la vigente: las fixtures escriben `LEGAL_VERSION` (LEG-FIX) y `pre.LEG.portalTerms`
 * verifica en prod, antes del push, que no queda ninguna fila con otra versión.
 *
 * `portalLegalState` es la regla pura que comparten el gate (layouts) y `/portal/incorporacion`, que con «outdated»
 * muestra la re-aceptación liviana (`LegalUpdateForm`, L7) y con «missing» la incorporación completa: si cada uno
 * comparaba por su lado, una diferencia era un bucle layout → incorporación → destino → layout.
 *
 * La llama el hub (UI-HUB) con el userId de `getPortalUser()` ya no denegado; si devuelve true, `redirect` a
 * `portalOnboardingHref(<path actual>)`. 1 sentencia por el canal service (la tabla es SERVICE_ONLY, sin tenantId): la
 * única barrera es el `userId` de la sesión verificada, que entra como argumento (nunca del navegador).
 */
import { prismaService } from "@/lib/db";
import { LEGAL_NEXT, LEGAL_VERSION } from "@/lib/legal";
import { legalAcceptWindowNotice } from "@/components/legal/legal-next-route";

/**
 * - `missing`: sin fila o sin Términos aceptados → incorporación completa (datos + casilla);
 * - `outdated`: aceptó OTRA versión → solo la casilla (L7);
 * - `current`: aceptó `LEGAL_VERSION` → pasa.
 * El CHECK `PatientUserProfile_terms_check` (M27) ata `termsVersion` y `termsAcceptedAt`: con fecha hay versión.
 */
export type PortalLegalState = "missing" | "outdated" | "current";

export function portalLegalState(
  row: { termsAcceptedAt: Date | null; termsVersion: string | null } | null | undefined
): PortalLegalState {
  if (!row?.termsAcceptedAt) return "missing";
  return row.termsVersion === LEGAL_VERSION ? "current" : "outdated";
}

export async function portalNeedsOnboarding(userId: string): Promise<boolean> {
  if (!userId) return true;
  const row = await prismaService.patientUserProfile.findUnique({
    where: { userId },
    select: { termsAcceptedAt: true, termsVersion: true },
  });
  return portalLegalState(row) !== "current";
}

/**
 * C-LEG5 en el portal: «El <fecha> entra en vigencia una versión nueva: leela acá» junto a la casilla, solo con
 * `LEGAL_NEXT.status = "announced"` (con `draft` las páginas `/proxima` dan 404: nunca un link roto). Quien se incorpora o
 * re-acepta dentro de la ventana de aviso queda avisado al aceptar. El portal no usa `LegalAcceptCheckbox` (que lleva
 * C-LEG5 para el resto, LEG-PUB): por eso va acá. Se arma en el server y viaja como strings: cero bytes en el cliente.
 * El parámetro existe para el test (LEG-GATE no sube `LEGAL_NEXT`).
 *
 * CF6c INT-W3 (LEG-GATE-H3 / LEG-PUB-H2): delega en `legalAcceptWindowNotice` de LEG-PUB, la MISMA regla de la casilla
 * (`LegalAcceptCheckbox`), con la constante `TERMS_NEXT_PATH`: una sola fuente para la fecha y la ruta `/terminos/proxima`
 * (antes era el literal `${TERMS_PATH}/proxima`, duplicado). Mismo resultado `{ date, href }` (`[CF6-LEG-G5]`).
 */
export function portalLegalWindowNotice(
  next: { version: string; label: string; status: "draft" | "announced" } | null = LEGAL_NEXT
): { date: string; href: string } | null {
  return legalAcceptWindowNotice(next);
}
