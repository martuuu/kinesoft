import "server-only";
/**
 * PP-UI-AUTH (W4, §5.1 «incorporación»): ¿la cuenta del portal tiene que pasar por la incorporación?
 *
 * Regla: SÍ mientras no haya `PatientUserProfile` con los Términos aceptados (`termsAcceptedAt`). Es lo que escribe
 * `completePortalOnboarding` al final, después de nombre, DNI y celular (`updateMyProfile` de ACC): una fila con datos
 * pero sin términos (p. ej. alguien que entró a Perfil antes de PP-W4) también vuelve a la incorporación, que le
 * precarga lo que ya tiene. Las cuentas de antes de PP (fichas vinculadas por ES4, sin fila) pasan UNA vez.
 *
 * La llama el hub (UI-HUB) con el userId de `getPortalUser()` ya no denegado; si devuelve true, `redirect` a
 * `portalOnboardingHref(<path actual>)`. 1 sentencia por el canal service (la tabla es SERVICE_ONLY, sin tenantId): la
 * única barrera es el `userId` de la sesión verificada, que entra como argumento (nunca del navegador).
 */
import { prismaService } from "@/lib/db";

export async function portalNeedsOnboarding(userId: string): Promise<boolean> {
  if (!userId) return true;
  const row = await prismaService.patientUserProfile.findUnique({
    where: { userId },
    select: { termsAcceptedAt: true },
  });
  return !row?.termsAcceptedAt;
}
