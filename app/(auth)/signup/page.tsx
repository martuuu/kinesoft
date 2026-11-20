import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { absoluteUrl } from "@/lib/seo/metadata";
import { GaMount } from "@/components/analytics/ga-mount";
import { SignupScreen } from "@/components/screens/signup-screen";
import { getSessionUser } from "@/lib/onboarding-internal";
import { signupMode } from "@/lib/env";
import { signupAssistedMessage } from "@/lib/onboarding-logic";
import { visibleOAuthProviders } from "@/lib/oauth-providers-public";
import { getPublicPlanCatalog } from "@/lib/saas-plans-public";
import { PLAN_DEFAULTS } from "@/lib/saas-plans-logic";

// [GA-5-ZF B5] Canónica absoluta sin consulta: `?invite=` (que igual redirige) o cualquier `?utm_*` no son otra página.
export const metadata: Metadata = { title: "Crear cuenta", alternates: { canonical: absoluteUrl("/signup") } };
export const dynamic = "force-dynamic";

/**
 * Paso 1 del alta: la cuenta (A3c-S-signup). El consultorio se carga en `/onboarding` después de verificar
 * el email.
 *
 * IAM-2d: `/signup?invite=<token>` ya no es un modo de esta pantalla. La unión a un consultorio se activa en
 * `/invite/<token>` (IAM-2b: nombre + contraseña → cuenta confirmada + membresía), así que los links viejos
 * (mails de invitación anteriores a IAM-2, el «¿No tenés cuenta?» de versiones previas) se redirigen del
 * lado del server, antes de pintar nada y con o sin sesión: `/invite` decide qué mostrar en cada caso.
 *
 * GA4-MNT (plan «GA» §5.8; decisión de Martin del 21-nov: GA4 mide solo el sitio público y el alta): `GaMount` va en
 * las dos variantes (form y alta asistida), DESPUÉS de los redirects: quien llega con sesión o con `?invite=` no ve
 * nada de Google. Sin `NEXT_PUBLIC_GA_ID` no renderiza nada. Salir del alta hacia la app es navegación dura (§5.8
 * barrera 4): el submit no navega (muestra «Revisá tu email» acá mismo; la app se abre desde el link del mail, en un
 * documento nuevo) y el OAuth sale del sitio; los links a `/login` de la pantalla los fija `[GA-GA4-MNT4]`.
 */
export default async function SignupPage({
  searchParams,
}: {
  searchParams: { invite?: string | string[] };
}) {
  const inviteToken = typeof searchParams.invite === "string" ? searchParams.invite.trim() : "";
  // Mismo tope que `signUpPractitioner` (lib/auth.ts): un token más largo no es un token nuestro.
  if (inviteToken && inviteToken.length <= 200) redirect(`/invite/${encodeURIComponent(inviteToken)}`);

  // Con sesión no hay nada que registrar: la app decide.
  const user = await getSessionUser();
  if (user) redirect("/dashboard");

  // BO-Z (BO-D11): con SIGNUP_MODE=assisted no se ofrece el form (el server igual lo rechaza): el consultorio lo da de
  // alta el equipo. El copy se arma acá, del lado del server, con el mismo texto que el rechazo; el «Escribinos» va al
  // form de contacto con `motivo=alta` (PV §27, LG-U: todo contacto entra como ticket en Plataforma).
  if (signupMode() === "assisted") {
    return (
      <>
        <SignupScreen assisted={{ message: signupAssistedMessage() }} />
        <GaMount />
      </>
    );
  }
  // VX2-a: los días de prueba del plan Individual salen del catálogo público (`SaasPlanConfig`, lo edita Plataforma);
  // sin base (`[]`, el catálogo nunca tira) caen al default del código, que es el mismo con el que nace la prueba.
  // Los dos lookups van en paralelo: cada uno tiene su propio tope y ninguno tira.
  const [catalog, providers] = await Promise.all([getPublicPlanCatalog(), visibleOAuthProviders()]);
  const trialDays = catalog.find((p) => p.plan === "INDIVIDUAL")?.trialDays ?? PLAN_DEFAULTS.INDIVIDUAL.trialDays;
  return (
    <>
      <SignupScreen providers={providers} trialDays={trialDays} />
      <GaMount />
    </>
  );
}
