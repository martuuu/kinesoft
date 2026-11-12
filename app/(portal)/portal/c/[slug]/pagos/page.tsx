/**
 * [PP-UI-PAY] Pestaña «Pagos» del consultorio (`/portal/c/<slug>/pagos`; plan §33 §5.1 y §5.5; prototipo
 * `design_source/pp0/consultorio.html#pagos`). Reemplaza al «Estado de cuenta» de ES4 (`cuenta` redirige acá).
 *
 * - Identidad y marca: las pone el layout del consultorio (UI-CLI). Acá `loadPortalClinicShell` (memo, 0 sentencias) y
 *   `getPortalPaymentsPage(slug)` (vuelve a cruzar sesión ↔ ficha: un slug sin vínculo da 404 aunque se llame directo).
 * - Datos: estado de cuenta P3 + «Para pagar» + historial (PAY) + la oferta «Pagar el plan» (UI-PAY) con los montos del
 *   server. La hoja es un form POST a `pagos/pagar` (303 al checkout); un error vuelve con `?error=<motivo>`, que esta
 *   page traduce con un copy fijo (nunca pinta texto de la URL).
 * - Cobro online posible (`onlineOpen`) = consultorio abierto (BO2-D) + Mercado Pago conectado + política ≠ OFF, del
 *   contexto del consultorio. Con false no se ofrece nada y aparece el contacto (el server igual rechazaría).
 * - PHI y plata: `force-dynamic`, sin caché; DTOs por allow-list de las funciones de server.
 */
import { notFound } from "next/navigation";
import { loadPortalClinicShell } from "@/lib/portal-clinic-shell-internal";
import { getPortalPaymentsPage, portalPayErrorMessage } from "@/lib/portal-payments-page-internal";
import { PaymentsView } from "@/components/portal/payments/payments-view";
import { paymentStartHref } from "@/components/portal/payments/payments-logic";

export const dynamic = "force-dynamic";
export const metadata = { title: "Pagos" };

export default async function ClinicPaymentsPage({
  params,
  searchParams,
}: {
  params: { slug: string };
  searchParams?: { [k: string]: string | string[] | undefined };
}) {
  const shell = await loadPortalClinicShell(params.slug);
  if (!shell) notFound();
  const { ctx } = shell;
  const now = new Date();
  const data = await getPortalPaymentsPage(ctx.slug, now);
  if (!data) notFound();
  const onlineOpen = ctx.surfacesOpen && ctx.payments.mpConnected && ctx.payments.policyMode !== "OFF";
  const rawError = searchParams?.error;
  return (
    <PaymentsView
      slug={ctx.slug}
      payments={data.payments}
      offers={data.offers}
      planOfBooking={data.planOfBooking}
      onlineOpen={onlineOpen}
      contact={ctx.contact}
      action={paymentStartHref(ctx.slug)}
      error={portalPayErrorMessage(typeof rawError === "string" ? rawError : null)}
      now={now}
    />
  );
}
