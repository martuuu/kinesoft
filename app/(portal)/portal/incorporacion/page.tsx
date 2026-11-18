/**
 * PP-UI-AUTH (W4, §5.1, PP0-f) · `/portal/incorporacion`: «Completá tus datos» la primera vez que una cuenta entra al
 * portal (sin `PatientUserProfile` con los Términos aceptados: `portalNeedsOnboarding`). La manda el hub después del
 * ingreso; si se entra a mano ya incorporado, va directo al destino.
 *
 *   - sin sesión → al ingreso con `?next=` de vuelta acá (nada de auth en la URL: solo el path del portal);
 *   - cuenta del equipo, superadmin o deshabilitada → «Esta cuenta no puede usar el portal» (H-ID-4: el copy del staff
 *     solo para `staff`); no se escribe nada;
 *   - ya incorporada con la versión vigente → `next` (o el hub).
 * Precarga lo que la cuenta ya tenía (ACC) o, si no tiene nada, el nombre de Google partido en nombre y apellido.
 * Superficie pública: sin Drawer/Modal/Toast/framer; `force-dynamic` (datos de la cuenta, nunca cacheados).
 *
 * CF6c LEG-GATE (§36 Anexo C, C-LEG4 / L6 / L7): la página distingue con la MISMA regla que el gate
 * (`portalLegalState`). Con una aceptación de OTRA versión muestra `LegalUpdateForm` («Actualizamos los Términos y la
 * Política de privacidad»: casilla y botón); sin aceptación, la incorporación de siempre. Antes «ya incorporada» era
 * `termsAcceptedAt` a secas: con el gate por versión, una aceptación vieja rebotaba acá → `next` → gate → acá (bucle).
 * El `next` (un link directo a un turno, con su query: `x-pathname` del layout del consultorio) viaja a las dos y la
 * action vuelve ahí. C-LEG5: con `LEGAL_NEXT` `announced`, el aviso de la ventana junto a la casilla.
 */
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { BRAND_NAME } from "@/lib/brand";
import { prismaService } from "@/lib/db";
import { getPortalUser } from "@/lib/portal-identity-internal";
import { PRIVACY_PATH, TERMS_PATH } from "@/lib/legal";
import { hubHome, safePortalNext } from "@/lib/portal-paths";
import { ACCOUNT_DELETION_INFO_HREF } from "@/lib/patient-user-profile-types";
import { PortalList } from "@/components/portal/ui/list";
import { DeleteAccount } from "@/components/portal/profile/delete-account";
import { PortalAuthFrame } from "@/components/portal/auth/auth-frame";
import { PortalDenied } from "@/components/portal/auth/portal-denied";
import { OnboardingForm, type OnboardingInitial } from "@/components/portal/auth/onboarding-form";
import { LegalUpdateForm } from "@/components/portal/auth/legal-update-form";
import { portalLegalState, portalLegalWindowNotice } from "@/components/portal/auth/onboarding-gate";
import {
  firstParam,
  portalOnboardingHref,
  portalSignInHref,
  type PortalSearchParams,
} from "@/components/portal/auth/auth-paths";
import s from "@/components/portal/auth/auth.module.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: `Completá tus datos · ${BRAND_NAME}`, robots: { index: false } };

/** W2-REV-2: la salida de quien no acepta la versión nueva (default de INT-W2; lo mira ZB con LEG-GATE-H2 / LEG-NOTICE-H4). */
const DECLINE_COPY = {
  title: "¿No estás de acuerdo con la versión nueva?",
  // CF6c ZB-1: sin la frase de las fichas («Tus fichas quedan en cada consultorio» deja de ser cierto con el push B, que es
  // cuando esta pantalla existe): la hoja de baja lo explica según el flag.
  footer: "Podés dar de baja tu cuenta del portal sin aceptarla y, si querés, pedir que supriman tus datos.",
} as const;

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
      termsVersion: true,
      updatedAt: true,
    },
  });
  const legal = portalLegalState(row);
  if (legal === "current") redirect(next);
  const notice = portalLegalWindowNotice();

  if (legal === "outdated") {
    return (
      <PortalAuthFrame>
        <div className={s.hero}>
          <h1>Actualizamos los Términos y la Política de privacidad</h1>
          <p>Para seguir usando el portal, leé la versión nueva y aceptala. Se abren en otra pestaña.</p>
        </div>
        <LegalUpdateForm email={me.email} next={next} termsHref={TERMS_PATH} privacyHref={PRIVACY_PATH} notice={notice} />
        {/* INT-W2 (W2-REV-2, LEG-GATE-H2): el mail del aviso (C-LEG3) dice «si no estás de acuerdo podés dar de baja tu
            cuenta», pero «Eliminar mi cuenta» vive en /portal/ajustes, detrás de este mismo gate. La misma hoja de BC4
            (`DeleteAccount`: liviana, `useLightSave`, `requestAccountDeletion` sin gate legal) se ofrece acá, fuera del
            gate: quien no acepta se puede ir sin aceptar nada. SUP-UI-PORT (W3) le suma la casilla de supresión y llega
            sola a las dos pantallas. */}
        <PortalList title={DECLINE_COPY.title} footer={DECLINE_COPY.footer}>
          <DeleteAccount infoHref={ACCOUNT_DELETION_INFO_HREF} doneHref={hubHome()} />
        </PortalList>
      </PortalAuthFrame>
    );
  }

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
        {/* C-LEG5: `OnboardingForm` (PP-UI-AUTH) no recibe el aviso; va acá, arriba del formulario. */}
        {notice && (
          <p className={s.hint}>
            El {notice.date} entra en vigencia una versión nueva:{" "}
            <a href={notice.href} target="_blank" rel="noopener noreferrer">
              leela acá
            </a>
            .
          </p>
        )}
      </div>
      <OnboardingForm initial={initial} email={me.email} next={next} termsHref={TERMS_PATH} privacyHref={PRIVACY_PATH} />
    </PortalAuthFrame>
  );
}
