/**
 * [PP-UI-RSC] `GET /booking/<id>/gestionar` · gestión del turno del invitado (plan §33 C-PP4, R3, R7, R9; prototipo
 * `design_source/pp0/turnero.html#gestionar`).
 *
 *   - Con `?t=<link>` (el link del mail, del resultado del turnero o «Guardá este link»): la page NO lee nada ni pinta el
 *     turno; redirige al canje (`/gestionar/canje?t=`, route), que valida la firma sin tocar la base, deja la cookie
 *     `ks_bm` (httpOnly, `Path=/booking/<id>`, ≤ 1 h) y responde 303 acá sin `t`. Una page no puede escribir cookies y
 *     no puede convivir con una route en el mismo segmento (ver `bookingManageExchange`).
 *     Desde el integrador de W4 (H-RSC-UI-1) el middleware ya reescribe ese GET al canje y el 303 sale de ahí mismo:
 *     este redirect queda de respaldo (p. ej. si el matcher del middleware cambiara).
 *   - Sin `t`: la cookie de ESTE turno (`getGuestBookingDetail`, MGA: firma, turno, vencimiento y horario contra la
 *     fila; nunca escribe). Sin cookie, vencida, de otro turno o vieja → «Este link ya no sirve» (con el contacto del
 *     consultorio solo si la cookie es nuestra y de este turno).
 *
 * Headers: `force-dynamic` → `Cache-Control: private, no-cache, no-store` de Next; `noindex` y `referrer: no-referrer`
 * por metadata (meta tags) y además por header HTTP desde `next.config.mjs` (H-RSC-UI-2). La URL de la página nunca lleva el
 * token, así que un Referer no lo puede filtrar.
 * Sin `loading.tsx` en este segmento a propósito: con un boundary de carga Next empieza a transmitir antes del
 * `redirect()` del canje y el 307 se vuelve un meta refresh (la URL con `t` quedaría pintada como documento).
 */
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { getGuestBookingDetail } from "@/lib/portal-bookings-internal";
import { GuestFrame } from "@/components/booking/manage/guest-frame";
import { GuestBookingView } from "@/components/booking/manage/guest-booking";
import { GuestExpired } from "@/components/booking/manage/guest-expired";
import { guestExpiredClinic, guestManageLink } from "@/components/booking/manage/guest-manage-internal";
import { GUEST_COPY, bookingManageExchange } from "@/components/booking/manage/manage-copy";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: GUEST_COPY.title,
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export default async function GuestManagePage({
  params,
  searchParams,
}: {
  params: { id: string };
  searchParams?: Record<string, string | string[] | undefined>;
}) {
  const raw = searchParams?.t;
  const t = Array.isArray(raw) ? raw[0] : raw;
  // Con un id que nunca emitimos no hay canje posible (y `bookingManage` no se arma con cualquier cosa): directo a la
  // pantalla genérica.
  if (t && ID_RE.test(params.id)) redirect(bookingManageExchange(params.id, t));

  const res = await getGuestBookingDetail(params.id);
  if (!res) return <GuestExpired clinic={await guestExpiredClinic(params.id)} />;
  return (
    <GuestFrame clinic={res.clinic}>
      <GuestBookingView
        res={res}
        manageLink={guestManageLink(params.id, res.booking.scheduledForIso)}
        now={new Date()}
        userAgent={headers().get("user-agent")}
        // HF-TRN: el «Listo» de «Cambiar día y horario» vuelve con `?reprogramado=1` → tarjeta «Turno reprogramado».
        justRescheduled={searchParams?.reprogramado === "1"}
      />
    </GuestFrame>
  );
}
