import { clinicPayments } from "@/lib/portal-paths";
import { startPortalPayment } from "@/lib/portal-payments-page-internal";
import { isSheetUuid, parsePayChoice, paymentsErrorHref } from "@/components/portal/payments/payments-logic";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * [PP-UI-PAY] Destino del form POST de la hoja «Pagar» de la pestaña Pagos (plan §33 §5.1: «pagar y cancelar son forms
 * POST»; C-PP-M1 y C-PP-M5). Un form y no una server action: la isla de la hoja queda en ~2 kB (sin `useLightSave` ni el
 * cliente de actions) y el navegador sigue el 303 al checkout de Mercado Pago solo, sin JS.
 *
 *   - POST con `choice` (`turno:<id>:<DEPOSIT|REST>`, `plan:<programId>`, `cargo:<feeId>` (BC3) o `sena:<programId>` (CF6b, «Pagar la seña»)) y `sheetUuid` (uno por apertura de la hoja:
 *     replay = el mismo cobro) → 303 al checkout, o 303 de vuelta a Pagos con `?error=<motivo>` (sin PHI; el copy lo
 *     pone la page). El monto NO viaja: lo decide el server bajo lock.
 *   - GET (un prefetch, alguien que pega la URL, el «atrás» después del 303): 303 a Pagos SIN efectos. Un GET nunca
 *     crea un cobro (los antivirus y los previews abren links).
 *   - Origen: un POST con `Origin` de otro host se rechaza sin tocar la base. La cookie de sesión de Supabase ya es
 *     `SameSite=Lax` (un form de otro sitio llega sin sesión → «no encontrado»); esto es la segunda barrera, la que las
 *     server actions traen de fábrica y un route handler no.
 * Siempre `Cache-Control: no-store`: ni el navegador ni un CDN pueden reusar la redirección a un checkout.
 */
const NO_STORE = { "Cache-Control": "no-store" } as const;

function see(req: Request, to: string): Response {
  // El checkout es una URL absoluta de Mercado Pago (o del simulador); lo propio se resuelve contra el request.
  const location = /^https?:\/\//.test(to) ? to : new URL(to, req.url).toString();
  return new Response(null, { status: 303, headers: { Location: location, ...NO_STORE } });
}

function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  // Sin `Origin` (navegadores viejos en un POST del mismo sitio): decide la cookie SameSite.
  if (!origin) return true;
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? new URL(req.url).host;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export async function POST(req: Request, { params }: { params: { slug: string } }) {
  const slug = params.slug;
  if (!sameOrigin(req)) return see(req, paymentsErrorHref(slug, "invalid"));
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return see(req, paymentsErrorHref(slug, "invalid"));
  }
  const choice = parsePayChoice(form.get("choice"));
  const uuid = form.get("sheetUuid");
  if (!choice || !isSheetUuid(uuid)) return see(req, paymentsErrorHref(slug, "invalid"));
  const r = await startPortalPayment(slug, choice, uuid);
  return see(req, r.ok ? r.checkoutUrl : paymentsErrorHref(slug, r.code));
}

export async function GET(req: Request, { params }: { params: { slug: string } }) {
  return see(req, clinicPayments(params.slug));
}
