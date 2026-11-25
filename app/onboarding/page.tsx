// load-ok: redirect() a /login sin sesión y a /dashboard con el alta cerrada; hoy salen como 307 real y con loading.tsx irían en el stream (#310, como /diagnostico, AUDIT:3491).
import { redirect } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ResendVerification } from "@/components/screens/resend-verification";
import { OnboardingShell, StepHeader } from "@/components/onboarding/onboarding-shell";
import { StepClinic, StepDone, StepHours } from "@/components/onboarding/steps-basic";
// GA WA2 · ZF3: Servicios y Obras sociales, diferidos (`lazy-steps.tsx`): su JS no entra en la carga inicial del alta.
import { StepInsurers, StepServices } from "@/components/onboarding/lazy-steps";
import { PendingInvites, StepTeam } from "@/components/onboarding/step-team";
import { StepLocation, StepMyHours } from "@/components/onboarding/steps-agenda";
import { getSessionUser, loadOnboardingContext } from "@/lib/onboarding-internal";
import { getAccessSnapshot } from "@/lib/session";
import { maxReachableStep, resolveStep, STEP } from "@/lib/onboarding-logic";
import { env } from "@/lib/env";

/** GA · SLUG-UX: host público con el que se muestra «Tu dirección» (la sede vive en `/<slug>` del mismo deploy). */
function publicHost(): string {
  try {
    return new URL(env.NEXT_PUBLIC_APP_URL).host;
  } catch {
    return "";
  }
}

export const dynamic = "force-dynamic";
export const metadata = { title: "Alta del consultorio" };

/**
 * Stepper de alta self-service (A3c-S-signup). Fuera del grupo `(app)` a
 * propósito: el layout de la app manda acá a quien no tiene consultorio (o
 * lo tiene sin terminar), y este árbol no puede depender de un Actor.
 *
 * El paso se toma de `?step=` y se acota con lo que ya existe
 * (`resolveStep`): sin tenant solo hay Consultorio; sin servicios no se pasa
 * de Servicios. Un tenant con el alta cerrada nunca llega acá
 * (`loadOnboardingContext` → "done" → /dashboard).
 *
 * IAM-3a: «done» solo con una membresía USABLE. Quien tiene membresías pero
 * ninguna usable (suspendido, sin profesional) ve acá sus invitaciones o el
 * alta de su propio consultorio, en vez de rebotar a /dashboard → layout →
 * /onboarding (bucle del 14-oct). El layout a ese usuario lo manda a
 * /sin-acceso, que tiene un link a esta pantalla.
 */
export default async function OnboardingPage({
  searchParams,
}: {
  searchParams: { step?: string; crear?: string };
}) {
  const user = await getSessionUser();
  if (!user) redirect("/login?next=/onboarding");

  // [CZ-SA] El superadmin ve «Ir a Plataforma» en todas las pantallas del alta: en la PWA no puede escribir la URL.
  // La foto de acceso es +1 sentencia en el alta (cacheada por request, en paralelo con el contexto).
  const [ctx, snapshot] = await Promise.all([
    loadOnboardingContext(user, { skipInvites: searchParams.crear === "1" }),
    getAccessSnapshot(),
  ]);
  const platformExit = !!snapshot?.profile?.isPlatformAdmin && !snapshot.profile.disabledAt;

  if (ctx.kind === "done") redirect("/dashboard");

  if (ctx.kind === "unverified") {
    // IAM-2d: antes la única salida era «Volver al login» (que con la sesión abierta no lleva a ningún
    // lado). Ahora: reenviar la verificación (C-IAM6) y «Cambiar de email», que cierra la sesión y vuelve
    // a /signup — un email mal tipeado no se corrige en la cuenta pendiente: se crea otra.
    return (
      <OnboardingShell current={null} platformExit={platformExit}>
        <StepHeader
          eyebrow="Confirmá tu email"
          title="Te falta un paso"
          blurb={`Te mandamos un email a ${ctx.email} para confirmar tu cuenta. Abrí el link y volvé: seguimos desde acá.`}
        />
        <div style={{ display: "grid", gap: 12, maxWidth: 360 }}>
          <ResendVerification email={ctx.email} label="Reenviar el email" variant="primary" />
          <form action="/api/auth/sign-out?next=/signup" method="post">
            <Button type="submit" variant="ghost" style={{ width: "100%", justifyContent: "center" }}>
              Cambiar de email
            </Button>
          </form>
          <p style={{ fontSize: 13, color: "var(--navy-500)", margin: 0 }}>
            ¿No llega? Revisá spam o promociones.
          </p>
        </div>
      </OnboardingShell>
    );
  }

  if (ctx.kind === "invites") {
    return (
      <OnboardingShell current={null} platformExit={platformExit}>
        <PendingInvites invites={ctx.invites} />
      </OnboardingShell>
    );
  }

  // VX2-e: ¿el Titular atiende? Con tenant, el Practitioner propio es la evidencia (`bootstrapTenant` lo crea solo si
  // `ownerClinical`; sin él `loadOnboardingContext` deja `schedule` en null). Sin tenant todavía no eligió: rige el
  // default (atiende) hasta que el paso Consultorio lo pregunte.
  const ownerClinical = !ctx.tenant || ctx.schedule != null;
  const progress = { ...ctx.progress, ownerClinical };
  const step = resolveStep(searchParams.step, progress);

  return (
    // Hasta dónde se puede saltar desde el riel: lo ya recorrido según el estado.
    <OnboardingShell
      current={step}
      maxReachable={maxReachableStep(progress)}
      ownerClinical={ownerClinical}
      platformExit={platformExit}
    >
      {step === STEP.clinic || !ctx.tenant ? (
        <StepClinic
          tenant={ctx.tenant}
          patientIdentity={ctx.patientIdentity}
          legalAccepted={ctx.legalAccepted}
          siteHost={publicHost()}
        />
      ) : step === STEP.location ? (
        <StepLocation location={ctx.location} />
      ) : step === STEP.hours ? (
        <StepHours tenant={ctx.tenant} />
      ) : step === STEP.myHours && ctx.schedule ? (
        // key = versión: si la semana cambió (otra pestaña, conflicto), el
        // refresh remonta el editor con lo guardado en vez de mostrar el borrador viejo.
        <StepMyHours key={ctx.schedule.view.version ?? "plantilla"} schedule={ctx.schedule} locations={ctx.locations} />
      ) : step === STEP.services || step === STEP.myHours ? (
        // (Tu horario sin practitioner propio no llega acá: `resolveStep` lo manda a Servicios.)
        <StepServices services={ctx.services} vertical={ctx.tenant?.vertical} />
      ) : step === STEP.insurers ? (
        <StepInsurers insurers={ctx.insurers} vertical={ctx.tenant?.vertical} />
      ) : step === STEP.team ? (
        <StepTeam invitations={ctx.invitations} vertical={ctx.tenant?.vertical} />
      ) : (
        <StepDone
          tenant={ctx.tenant}
          location={ctx.location}
          schedule={ctx.schedule}
          servicesCount={ctx.services.length}
          insurers={ctx.insurers}
          invitationsCount={ctx.invitations.length}
        />
      )}
    </OnboardingShell>
  );
}
