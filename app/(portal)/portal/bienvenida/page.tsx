// load-ok: redirect() al ingreso sin sesión; hoy sale como 307 real (sin loading en la ruta) y con loading.tsx iría dentro del stream (#310, AUDIT:3491).
/**
 * PP-UI-AUTH (W4, PP0-f) · `/portal/bienvenida`: el resultado de la incorporación (prototipo `entrada.html#bienvenida`).
 * «¡Listo, <nombre>!» + los consultorios donde la cuenta ya tiene ficha vinculada (marca y próximo turno, de
 * `loadPortalHubContext`, el mismo DTO del hub) + los pedidos de vínculo que quedaron esperando al consultorio (R1:
 * «Le pedimos a <Consultorio> que te vincule», `listPendingPortalLinkRequests`; es el resultado del reclamo C-PP3 que
 * no se pudo hacer solo). Sin fichas ni pedidos: cómo conseguir la invitación. «Ir a mis turnos» → `next` o el hub.
 *
 * Sin sesión → ingreso con `?next=` de vuelta acá; cuenta denegada → `PortalDenied` (H-ID-4). Solo datos públicos del
 * consultorio y del turno (fecha, hora): nada de la ficha (C-PP6). `force-dynamic`, sin cache.
 *
 * Marca de cada consultorio (PP-ZF1, ZB-7): `HubClinicLogo`, el mismo del hub y de Consultorios: iniciales con la paleta
 * DEL CONSULTORIO (`data-palette`, dato del DTO del hub) y el radio del hub. Con `AuthClinicMark` salían en Celeste
 * (la paleta de la plataforma) y el logo iba cuadrado.
 */
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { BRAND_NAME } from "@/lib/brand";
import { prismaService } from "@/lib/db";
import { getPortalUser, loadPortalHubContext } from "@/lib/portal-identity-internal";
import { listPendingPortalLinkRequests } from "@/lib/portal-claim";
import { clinicHome, safePortalNext } from "@/lib/portal-paths";
import { greetingFirstName } from "@/lib/display-name";
import { PortalAuthFrame } from "@/components/portal/auth/auth-frame";
import { PortalDenied } from "@/components/portal/auth/portal-denied";
import { HubClinicLogo } from "@/components/portal/hub/clinic-logo";
import { IconCheck } from "@/components/portal/auth/auth-icons";
import { ChevronRight } from "@/components/portal/ui/icons";
import {
  firstParam,
  portalSignInHref,
  portalWelcomeHref,
  shortBookingWhen,
  type PortalSearchParams,
} from "@/components/portal/auth/auth-paths";
import s from "@/components/portal/auth/auth.module.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: `Bienvenida · ${BRAND_NAME}`, robots: { index: false } };

export default async function PortalWelcomePage({ searchParams }: { searchParams?: PortalSearchParams }) {
  const next = safePortalNext(firstParam(searchParams?.next));
  const me = await getPortalUser();
  if (!me) redirect(portalSignInHref(portalWelcomeHref(next)));
  if (me.denied) return <PortalDenied reason={me.denied} />;

  const [hub, pending, profile] = await Promise.all([
    loadPortalHubContext(),
    listPendingPortalLinkRequests(me.id),
    // El nombre que acaba de cargar en la incorporación (el de Google puede no estar o ser otro).
    prismaService.patientUserProfile.findUnique({ where: { userId: me.id }, select: { firstName: true } }),
  ]);
  if (hub.status === "denied") return <PortalDenied reason={hub.reason} />;
  const clinics = hub.status === "ok" ? hub.clinics : [];
  const linked = new Set(clinics.map((c) => c.slug));
  const waiting = pending.filter((p) => !linked.has(p.tenantSlug));
  const name = profile?.firstName?.trim() || greetingFirstName(me.fullName);
  const now = new Date();

  return (
    <PortalAuthFrame>
      <div className={`${s.hero} ${s.center}`}>
        <div className={s.success}>
          <IconCheck />
        </div>
        <h1>{name ? `¡Listo, ${name}!` : "¡Listo!"}</h1>
        <p>
          {clinics.length > 0
            ? clinics.length === 1
              ? "Encontramos tus turnos en este consultorio. Desde ahora los ves acá."
              : "Encontramos tus turnos en estos consultorios. Desde ahora los ves todos acá."
            : "Tu cuenta está lista."}
        </p>
      </div>

      {clinics.length > 0 && (
        <ul className={s.list}>
          {clinics.map((c) => (
            <li key={c.slug}>
              <Link href={clinicHome(c.slug)} className={s.row}>
                <HubClinicLogo name={c.name} logoUrl={c.logoUrl} palette={c.palette} size={40} />
                <span className={s.rowMain}>
                  <span className={s.rowTitle}>{c.name}</span>
                  <span className={s.rowSub}>
                    {c.nextBooking ? `Próximo turno: ${shortBookingWhen(c.nextBooking.scheduledForIso, now)}` : "Sin turnos próximos"}
                  </span>
                </span>
                <ChevronRight className={s.chev} />
              </Link>
            </li>
          ))}
        </ul>
      )}

      {waiting.length > 0 && (
        <ul className={s.list}>
          {waiting.map((p) => (
            <li key={p.tenantSlug} className={s.row}>
              <span className={s.rowMain}>
                <span className={s.rowTitle}>{p.tenantName}</span>
                <span className={s.rowSub}>Le pedimos a {p.tenantName} que te vincule.</span>
              </span>
            </li>
          ))}
        </ul>
      )}

      <p className={s.hint}>
        {clinics.length > 0 || waiting.length > 0
          ? "¿Falta alguno? Pedile al consultorio que te invite desde tu perfil de paciente."
          : "Si ya te atendés en un consultorio, pedile que te invite al portal desde tu perfil de paciente. Te llega un email para vincular tu cuenta."}
      </p>
      <Link href={next} className={`${s.btn} ${s.primary}`}>
        {clinics.length > 0 ? "Ir a mis turnos" : "Ir al inicio"}
      </Link>
    </PortalAuthFrame>
  );
}
