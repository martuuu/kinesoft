import { getAccessSnapshot, tryGetActor, UnauthenticatedError } from "@/lib/session";
import {
  STEP_UP_REQUIRED_COPY,
  TWO_FACTOR_SETUP_COPY,
  StepUpRequiredError,
  TwoFactorSetupRequiredError,
  requireStepUp,
} from "@/lib/two-factor-step-up";
import { rateLimit } from "@/lib/rate-limit";
import { loadExportTenant, streamTenantExport } from "@/lib/tenant-export-internal";
import { readIdleShellState } from "@/lib/idle-logout-internal";
import { TENANT_EXPORT_RATE_LIMIT, chooseExportTenant, exportFilename } from "@/lib/tenant-export-logic";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Sin `maxDuration` acá a propósito: el límite vive en UN solo lugar, vercel.json, con una clave propia para esta
// ruta (60 s) ANTES de `app/**/*` (30 s): el orden de las claves importa cuando un archivo matchea dos globs. 60 s
// entra en Hobby; en Pro se puede subir a 300. El export es streaming, así que el límite es el TIEMPO total de
// armarlo, no la memoria; si se corta, el archivo queda como JSON inválido (el manifest va al final) y el audit dice
// `completed: false` o solo `tenant.export.started`.

/**
 * GET /api/consultorio/export[?tenant=<id>] — export completo del consultorio en un único JSON (BO5-C, plan §19.5).
 *
 * Quién: SOLO el Titular (aceptado y habilitado): el principal (OWNER) o, desde CT-K1 (CF3b, M23), el co-titular
 * (`account.export`; «sí exporta los datos: siempre es profesional»), también con el consultorio suspendido, en solo
 * lectura o dado de baja (BO-D4; la lectura nunca se bloquea). ADMIN y el resto → 403. Soporte → 403 (BO2-E: soporte
 * nunca baja datos del consultorio, y el superadmin desde Plataforma solo PIDE el export: lib/platform-export-request.ts).
 *
 * Por qué no alcanza con `getActor()`: con el consultorio suspendido o dado de baja `buildActor` no entra ahí
 * (`accessView` lo marca como membresía no usable y el layout manda a /suspendido), así que un OWNER bloqueado no
 * tiene Actor. Esta ruta decide con la foto de acceso de la sesión (`getAccessSnapshot`: las membresías crudas,
 * incluidas las de consultorios bloqueados) y usa el Actor solo para dos cosas: detectar soporte y saber cuál es
 * el consultorio activo cuando hay uno.
 *
 * Rate limit: 3 por hora POR CONSULTORIO (no por usuario: dos titulares no suman cupo).
 *
 * BC2 (C-HCR8, AUDIT §5.50 ampliado): el archivo trae TODA la HC (de todos los autores), los permisos, los resúmenes por
 * autor y las confirmaciones del suplente, también para el Titular sin agenda, que en la app no ve HC (decisión 7). Es
 * la vía para llevarse la HC entera: por eso la 2FA pendiente corta antes de todo (arriba).
 *
 * CZ-EXP (ZA-8 de BC2, decisión 4 del 15-nov): y por eso también pide la 2FA prendida y el código fresco de esta sesión
 * (`requireStepUp`; 403 si falta cualquiera de los dos). Configuración y /suspendido piden el código antes de navegar.
 */
export async function GET(req: Request) {
  // BC2 Z (ZA-8, parte que no depende de Martin): el mismo cierre por inactividad (IN, §27) que los otros exports
  // (`pacientes/export`, `agenda/export`). Esta ruta tampoco pasa por el layout `(app)` y desde BC2 es la vía a TODA la
  // HC: en la PC compartida que Chrome reabrió, un GET bajaba el consultorio entero. 401 ANTES de leer nada. No depende
  // del consultorio activo (cookie de ESTA sesión), así que el Titular de un consultorio suspendido sigue exportando.
  // CZ-EXP: Martin lo decidió el 15-nov (ZA-8 / HCR-R-EXP-H3, decisión 4): 2FA prendida + step-up, abajo.
  if ((await readIdleShellState()).kind === "expired") {
    return new Response("Unauthorized", { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  const snapshot = await getAccessSnapshot();
  if (!snapshot || !snapshot.profile) return new Response("Unauthorized", { status: 401 });
  // PL-Z (a2#2, ALTO): la 2FA del usuario pendiente corta acá también. Esta ruta no pasa por `getActor` (donde se
  // corta en el resto de la app) y `tryGetActor` devuelve null con la 2FA pendiente sin cortar: con solo la
  // contraseña robada del Titular se bajaba el consultorio entero (pacientes e historia clínica).
  if (snapshot.twoFactor.state === "required") return new Response("Unauthorized", { status: 401 });
  // CZ-EXP (CZ W1, ZA-8 de BC2; decisión 4 de Martin del 15-nov): además, la 2FA PRENDIDA y el código fresco (10 min)
  // de ESTA sesión, como la custodia de HC. Por qué: el archivo trae la HC de todo el consultorio; con la sesión abierta
  // en una PC compartida (o la 2FA pasada hace horas) un GET la bajaba entera. Va acá, DESPUÉS de la 2FA pendiente (que
  // sigue en 401) y ANTES de todo lo demás: antes del rate limit, para que pegar la URL sin código no gaste el cupo de
  // 3 por hora del Titular ([CZ-EXP6]), y antes de leer nada (sin `tenant.export.started`). Los dos rechazos del
  // step-up son 403 (la sesión es válida, falta un paso): sin 2FA → «Activá la verificación…»; sin código fresco →
  // «Confirmá que sos vos…». El botón llama antes a `confirmTenantExportStepUp` (lib/tenant-export-stepup.ts), que
  // pide el código con el modal; esto es la barrera, aquello la UX. `requireStepUp` cruza la cookie con el
  // `session_id` del token: una cookie de otra PC no sirve ([CZ-EXP4]).
  try {
    await requireStepUp({ userId: snapshot.userId });
  } catch (err) {
    const noStore = { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" };
    if (err instanceof TwoFactorSetupRequiredError) return new Response(TWO_FACTOR_SETUP_COPY, { status: 403, headers: noStore });
    if (err instanceof StepUpRequiredError) return new Response(STEP_UP_REQUIRED_COPY, { status: 403, headers: noStore });
    // La foto y el usuario de la sesión no coinciden (sesión cerrada en el medio): como sin sesión.
    if (err instanceof UnauthenticatedError) return new Response("Unauthorized", { status: 401, headers: noStore });
    throw err;
  }
  const actor = await tryGetActor();
  if (actor?.support) return new Response("Forbidden", { status: 403 });

  const requested = new URL(req.url).searchParams.get("tenant")?.trim().slice(0, 64) || null;
  const choice = chooseExportTenant({
    memberships: snapshot.memberships,
    userDisabled: !!snapshot.profile.disabledAt,
    activeTenantId: actor?.tenantId ?? null,
    requestedTenantId: requested,
  });
  if (!choice.ok) {
    return new Response(
      choice.reason === "choose_tenant"
        ? "Sos titular o co-titular de más de un consultorio: elegí cuál exportar."
        : "Solo el titular o un co-titular del consultorio puede descargar el export completo.",
      { status: choice.status }
    );
  }

  const rl = await rateLimit(`export:tenant:${choice.tenantId}`, TENANT_EXPORT_RATE_LIMIT);
  if (!rl.ok) {
    return new Response("Ya descargaste el export varias veces en la última hora. Probá más tarde.", {
      status: 429,
      headers: { "Retry-After": String(Math.ceil(rl.retryAfterMs / 1000)) },
    });
  }

  const tenant = await loadExportTenant(choice.tenantId);
  if (!tenant) return new Response("Not found", { status: 404 });

  const now = new Date();
  const body = streamTenantExport({ tenant, actorUserId: snapshot.userId, now });
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${exportFilename(tenant.slug, now)}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
