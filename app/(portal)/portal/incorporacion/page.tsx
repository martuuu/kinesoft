/**
 * PP-UI-AUTH (W4, §5.1, PP0-f) · `/portal/incorporacion`: «Completá tus datos» la primera vez que una cuenta entra al
 * portal (sin `PatientUserProfile` con los Términos aceptados: `portalNeedsOnboarding`). La manda el hub después del
 * ingreso; si se entra a mano ya incorporado, va directo al destino.
 *
 *   - sin sesión → al ingreso con `?next=` de vuelta acá (nada de auth en la URL: solo el path del portal);
 *   - cuenta del equipo, superadmin o deshabilitada → «Esta cuenta no puede usar el portal» (H-ID-4: el copy del staff
 *     solo para `staff`); no se escribe nada;
 *   - ya incorporada → `next` (o el hub).
 * Precarga lo que la cuenta ya tenía (ACC) o, si no tiene nada, el nombre de Google partido en nombre y apellido.
 * Superficie pública: sin Drawer/Modal/Toast/framer; `force-dynamic` (datos de la cuenta, nunca cacheados).
 */
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { BRAND_NAME } from "@/lib/brand";
import { prismaService } from "@/lib/db";
import { getPortalUser } from "@/lib/portal-identity-internal";
import { PRIVACY_PATH, TERMS_PATH } from "@/lib/legal";
import { safePortalNext } from "@/lib/portal-paths";
import { PortalAuthFrame } from "@/components/portal/auth/auth-frame";
import { PortalDenied } from "@/components/portal/auth/portal-denied";
import { OnboardingForm, type OnboardingInitial } from "@/components/portal/auth/onboarding-form";
import {
  firstParam,
  portalOnboardingHref,
  portalSignInHref,
  type PortalSearchParams,
} from "@/components/portal/auth/auth-paths";
import s from "@/components/portal/auth/auth.module.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: `Completá tus datos · ${BRAND_NAME}`, robots: { index: false } };

/** «Lucía Fernández» → nombre «Lucía», apellido «Fernández» (solo como precarga: la persona lo corrige). */
function splitFullName(full: string | null): { firstName: string; lastName: string } {
  const parts = (full ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: "", lastName: "" };
  if (parts.length === 1) return { firstName: parts[0], lastName: "" };
  return { firstName: parts.slice(0, -1).join(" "), lastName: parts[parts.length - 1] };
}

export default async function PortalOnboardingPage({ searchParams }: { searchParams?: PortalSearchParams }) {
  const next = safePortalNext(firstParam(searchParams?.next));
  const me = await getPortalUser();
  if (!me) redirect(portalSignInHref(portalOnboardingHref(next)));
  if (me.denied) return <PortalDenied reason={me.denied} />;

  // Canal service (tabla SERVICE_ONLY, sin tenantId): la única barrera es el userId de la sesión verificada.
  const row = await prismaService.patientUserProfile.findUnique({
    where: { userId: me.id },
    select: {
      firstName: true,
      lastName: true,
      documentId: true,
      phone: true,
      dateOfBirth: true,
      termsAcceptedAt: true,
      updatedAt: true,
    },
  });
  if (row?.termsAcceptedAt) redirect(next);

  const fromGoogle = splitFullName(me.fullName);
  const initial: OnboardingInitial = {
    firstName: row?.firstName ?? fromGoogle.firstName,
    lastName: row?.lastName ?? fromGoogle.lastName,
    documentId: row?.documentId ?? "",
    phone: row?.phone ?? "",
    // `@db.Date`: medianoche UTC, se lee con toISOString (AUDIT §5.11).
    dateOfBirth: row?.dateOfBirth ? row.dateOfBirth.toISOString().slice(0, 10) : null,
    expectedUpdatedAt: row ? row.updatedAt.toISOString() : null,
  };

  return (
    <PortalAuthFrame>
      <div className={s.hero}>
        <h1>Completá tus datos</h1>
        <p>Es una sola vez. Con esto te reconocen los consultorios donde te atendés y no tenés que cargarlo en cada turno.</p>
      </div>
      <OnboardingForm initial={initial} email={me.email} next={next} termsHref={TERMS_PATH} privacyHref={PRIVACY_PATH} />
    </PortalAuthFrame>
  );
}
