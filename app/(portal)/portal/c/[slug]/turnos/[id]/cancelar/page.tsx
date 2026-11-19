// load-ok: la página solo hace redirect() al detalle del turno: no pinta nada, no hay forma que mostrar ni conviene otro Suspense alrededor del redirect (#310, AUDIT:3491).
import { redirect } from "next/navigation";
import { clinicBooking } from "@/lib/portal-paths";

/**
 * [PP-UI-CLI] `clinicBookingCancel` (K-NAV) es un path canónico: «Cancelar» / «Avisar que no puedo ir» viven en la hoja
 * del detalle (la variante la decide el server, R4), así que este path lleva al detalle. Sin lecturas: el detalle
 * autoriza (C-PP1) y da el mismo 404 a un turno ajeno.
 */
export const dynamic = "force-dynamic";

export default function ClinicBookingCancelPage({ params }: { params: { slug: string; id: string } }) {
  redirect(clinicBooking(params.slug, params.id));
}
