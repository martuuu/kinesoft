import { headers } from "next/headers";
import { exportPatientsCsv } from "@/lib/patients-export-internal";
import { tryGetActor } from "@/lib/session";
import { rateLimit } from "@/lib/rate-limit";
import { toARDateKey } from "@/lib/datetime-ar";
import { readIdleShellState } from "@/lib/idle-logout-internal";
import { PATIENTS_EXPORT_COPY } from "@/lib/patients-export-copy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/pacientes/export — streams a CSV of every visible patient
 * for the active tenant.
 *
 * Auth: requires an authenticated practitioner session. `tryGetActor()`
 * returns null when the visitor has no Supabase session — the route then
 * responds 401 without ever calling `exportPatientsCsv`.
 *
 * Rate-limit: 5 exports per minute per user to stop scrape attacks. This
 * route is the ONLY door to `exportPatientsCsv` (server-only since the A2
 * review: as a "use server" export it was callable as an RPC, skipping this
 * rate-limit and the 1000-id cap).
 *
 * A2b-S-vis: el export se audita (`patient.export`) y escapa fórmulas dentro
 * de `exportPatientsCsv`; acá solo se parsean `ids` y `archived`.
 */
export async function GET(req: Request) {
  // PV-Z (ZA M2): cierre por inactividad (IN, §27). Con la cookie `kine_idle` de ESTA sesión vencida (más la gracia)
  // → 401 ANTES de armar el actor o leer nada: el layout `(app)` ya redirigía al login, pero este GET no pasa por ese
  // layout y en la PC compartida que Chrome reabrió bajaba el padrón entero con un solo request. Sin cuerpo con datos.
  if ((await readIdleShellState()).kind === "expired") {
    return new Response("Unauthorized", { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  const actor = await tryGetActor();
  if (!actor) {
    return new Response("Unauthorized", { status: 401 });
  }
  // BO2-E (plan §19.5): soporte nunca baja datos del consultorio. La exportación masiva es la vía más corta para
  // sacar PHI en bloque y soporte solo mira en pantalla (lo que ve la Secretaria) y queda auditado lectura por lectura.
  // GA · 4b-ZF ([GA-4B-ZF-4]): los cuerpos van en castellano; el botón los traduce igual por status.
  if (actor.support) return new Response(PATIENTS_EXPORT_COPY.forbidden, { status: 403 });
  const rl = await rateLimit(`export:patients:${actor.userId}`, {
    limit: 5,
    windowMs: 60_000,
  });
  if (!rl.ok) {
    return new Response(PATIENTS_EXPORT_COPY.rateLimited, {
      status: 429,
      headers: { "Retry-After": String(Math.ceil(rl.retryAfterMs / 1000)) },
    });
  }

  const url = new URL(req.url);
  // Tope de ids: la selección masiva de la UI es de una página; un query
  // gigante no tiene uso legítimo y se descarta el excedente.
  const ids = url.searchParams.get("ids")?.split(",").filter(Boolean).slice(0, 1000);
  // `?archived=include|only` — la pestaña "Archivados" pide "only"; sin el
  // parámetro se exportan solo los activos (comportamiento previo).
  const a = url.searchParams.get("archived");
  const archived = a === "include" || a === "only" ? a : "exclude";
  const csv = await exportPatientsCsv(actor, ids && ids.length ? { ids } : { archived });
  // HD-14: el día AR, no el del host: en Vercel (UTC) un export de las 21:00-23:59 AR salía con la fecha de mañana.
  const filename = `pacientes-${toARDateKey(new Date())}.csv`;
  return new Response(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
