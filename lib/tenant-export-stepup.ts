"use server";
/**
 * CZ-EXP (CZ W1, ZA-8 de BC2; decisión 4 de Martin del 15-nov): el paso previo del botón «Descargar export».
 *
 * Por qué existe: el export completo (`GET /api/consultorio/export`) trae TODA la historia clínica del consultorio y
 * desde CZ pide la 2FA prendida y el código fresco de esta sesión (`requireStepUp` en la ruta). Una descarga es una
 * navegación del navegador: si la ruta contestara 403 directo, el modal del código no tiene dónde engancharse (el
 * `<a download>` baja un archivo con el texto del error). Por eso el botón llama primero a esta action, que SOLO hace
 * `requireStepUp`: si falta el código tira `StepUpRequiredError` (digest `KINE_STEP_UP_REQUIRED`) y el cliente
 * (`useStepUpAction` en Configuración, la variante en línea en /suspendido) lo pide, deja la cookie de 10 min y
 * reintenta; recién con `{ ok: true }` navega a la URL. La barrera real sigue siendo la ruta, que vuelve a exigir el
 * step-up: esta action es UX, pegar la URL directo da 403 igual ([CZ-EXP2]).
 *
 * Sin `getActor()` a propósito: el Titular de un consultorio suspendido o dado de baja no tiene Actor (`/suspendido`,
 * BO-D4) y tiene que poder confirmar igual. Decide con la foto de acceso de la sesión, como la ruta. No lee ni escribe
 * nada de la base: quién puede exportar qué consultorio lo sigue decidiendo la ruta (`chooseExportTenant`).
 *
 * INT-W1 (CZ): el cliente la importa ESTÁTICA (`export-download.tsx`). Next 14.2 no registra en
 * `server-reference-manifest.json` una action que el cliente solo alcanza por `import()` (AUDIT:2333, CF-RT): con el
 * import dinámico de CZ-EXP el server habría respondido «Failed to find Server Action» y el botón no descargaba nunca
 * (lo mide `check:actions` tras el build). Por eso `lib/session` y `two-factor-step-up` entran acá recién al LLAMAR (en
 * el server), como `lib/realtime-token-action.ts`: un import estático de `lib/session` rompe la colección de los tests de
 * render del panel («cache is not a function»).
 */
import type { ActionResult } from "@/lib/validation";

// Sin sesión o con la 2FA pendiente (solo la contraseña): la ruta da 401 en los dos casos (PL-Z a2#2). No se pide
// step-up acá: con la 2FA pendiente el código va por /verificar-acceso, no por el modal.
const NO_SESSION = "Tu sesión venció. Volvé a entrar para descargar el export.";

export async function confirmTenantExportStepUp(): Promise<ActionResult<null>> {
  const [{ getAccessSnapshot }, { requireStepUp }] = await Promise.all([
    import("@/lib/session"),
    import("@/lib/two-factor-step-up"),
  ]);
  const s = await getAccessSnapshot();
  if (!s || !s.profile || s.twoFactor.state === "required") return { ok: false, error: NO_SESSION };
  // Tira `StepUpRequiredError` / `TwoFactorSetupRequiredError` (no se atrapan: los lee el cliente por el digest).
  await requireStepUp({ userId: s.userId });
  return { ok: true, data: null };
}
