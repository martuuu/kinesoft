/**
 * [PP-UI-RSC] Copy y paths de la gestión del invitado (`/booking/<id>/gestionar`, `/booking/<id>/reprogramar`; plan §33
 * C-PP4, R3, R7, R9; prototipo `design_source/pp0/turnero.html#gestionar`, `#g-reprogramar`, `#gestionar~vencido`).
 *
 * Fuera de las pages porque Next no deja exportar otra cosa de un `page.tsx`, y así lo leen los tests. Puro (sin
 * imports de server): lo importan la page, la isla de «Guardá este link» y la route del canje. El copy de cancelar,
 * avisar y cambiar día y horario es el de K-SELF (`lib/portal-self-service-copy.ts`) y el del detalle el de UI-CLI
 * (`components/portal/clinic/clinic-copy.ts`): acá solo lo propio del invitado. Voseo; «seña», «reintegro»,
 * «Mercado Pago» completo.
 */
import { bookingManage } from "@/lib/portal-paths";

export const GUEST_COPY = {
  /** h1 de la página (prototipo «Tu turno»). */
  title: "Tu turno",
  /** «‹ Tu turno» del header de «Cambiar día y horario». */
  back: "Tu turno",
  /** «Listo» de «Cambiar día y horario» (H-RSC-UI-3): el invitado no tiene «Mis turnos»; vuelve a ESTE turno. */
  backToBooking: "Volver a tu turno",
  depositPaid: "Seña pagada",
  /**
   * Link vencido, viejo (se reprogramó), de otro turno o sin cookie (prototipo `#gestionar~vencido`). Al usuario no se
   * le distingue el motivo (K-TOK: `invalid` / `expired` / `stale` dan el mismo copy).
   */
  expiredTitle: "Este link ya no sirve",
  expiredText:
    "Puede que el turno haya cambiado de día o que ya haya pasado. Si lo cambiaste, buscá el mail o el link más nuevo. Si no, escribile al consultorio.",
  saveTitle: "Guardá este link",
  /**
   * R7 + R3: el link de esta página vale hasta el día después del turno. Al cambiar el día y horario el anterior deja de
   * servir; quien dejó solo el celular no recibe el mail con el nuevo, así que lo tiene que guardar de acá.
   */
  saveLead: "Es la forma de volver a cambiar o cancelar tu turno online. Si cambiás el día y horario, el link anterior deja de servir: guardá el nuevo.",
  copy: "Copiar",
  copied: "Copiado",
  accountTitle: "¿Querés ver todos tus turnos?",
  accountLead: "Creá tu cuenta y seguí tus turnos, tus pagos y lo que te comparta tu profesional.",
  accountCta: "Crear mi cuenta",
} as const;

/**
 * Route del canje (C-PP4): `GET /booking/<id>/gestionar/canje?t=<link>` valida la firma SIN tocar la base, deja la
 * cookie `ks_bm` y responde 303 a `/booking/<id>/gestionar` sin `t`.
 *
 * Por qué una sub-ruta y no la page misma: en el App Router una `page.tsx` no puede escribir cookies (solo una route o
 * una action), y una `route.ts` no puede convivir con la `page.tsx` en el mismo segmento. El middleware tampoco: corre
 * en edge y `lib/booking-manage-token.ts` usa `node:crypto` y `server-only`. Así que la page, si recibe `t`, redirige
 * acá sin leer nada; con el handoff H-RSC-UI-1 (rewrite en el middleware) el 303 sale del mismo GET de `gestionar?t=`.
 */
export function bookingManageExchange(bookingId: string, token: string): string {
  return `${bookingManage(bookingId)}/canje?t=${encodeURIComponent(token)}`;
}

/**
 * HF-TRN: «Tu turno» recién reprogramado (`?reprogramado=1`): la page muestra la tarjeta «Turno reprogramado». Solo es
 * copy: no autoriza nada (la identidad sigue siendo la cookie `ks_bm`) y recargar la deja igual, que sigue siendo cierto.
 */
export function bookingManageRescheduled(detailPath: string): string {
  return `${detailPath}?reprogramado=1`;
}
