import { startPublicPayRetry } from "@/lib/public-booking-retry-internal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * CF5 (PUB, F6, D-CF5-12): «Intentar de nuevo» de `/booking/<id>/failed` y `/pending`. Antes el botón era un
 * `next/link` al `checkoutUrl` de la preferencia: lo pedía el prefetch solo, nadie le preguntaba a Mercado Pago si ya
 * había un pago aprobado sin avisar y el paciente podía pagar dos veces. Ahora es un `<form method="post">` a esta ruta
 * (UIP), que hace todo del lado del server (`startPublicPayRetry`: vencer → buscar → consumir o reabrir, fail closed) y
 * responde un 303 al checkout o a la pantalla de estado que corresponda.
 *
 *   - POST → 303.
 *   - GET de un prefetch (`Next-Router-Prefetch`, `RSC`, `Purpose`/`Sec-Purpose: prefetch`) → 204 SIN efectos: un
 *     prefetch no puede vencer ni reabrir nada, ni gastar el tope de la reserva.
 *   - GET normal → igual que POST (lo usa el replay del wizard y quien abre el link a mano).
 * Siempre `Cache-Control: no-store`: ni el navegador ni un CDN pueden reusar la redirección (el checkout de hace un
 * minuto puede ya no ser el que corresponde).
 */
const NO_STORE = { "Cache-Control": "no-store" } as const;

function isPrefetch(req: Request): boolean {
  const h = req.headers;
  if (h.get("next-router-prefetch") || h.get("rsc")) return true;
  const purpose = `${h.get("purpose") ?? ""} ${h.get("sec-purpose") ?? ""}`.toLowerCase();
  return purpose.includes("prefetch");
}

async function retry(req: Request, id: string): Promise<Response> {
  const r = await startPublicPayRetry(id);
  // El checkout es una URL absoluta de MP (o del fake); el resto, rutas propias.
  const target = r.kind === "checkout" ? r.url : new URL(r.path, req.url).toString();
  return new Response(null, { status: 303, headers: { Location: target, ...NO_STORE } });
}

export async function POST(req: Request, { params }: { params: { id: string } }) {
  return retry(req, params.id);
}

export async function GET(req: Request, { params }: { params: { id: string } }) {
  if (isPrefetch(req)) return new Response(null, { status: 204, headers: NO_STORE });
  return retry(req, params.id);
}
