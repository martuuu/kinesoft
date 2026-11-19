import { UIProviders } from "@/components/providers/ui-providers";
import { NavProgress } from "@/components/layout/nav-progress";

/**
 * VX F-d (C-F3): `UIProviders` (motion + toast + confirm) ya no vive en el root. `/plataforma-mfa/*` lo necesita:
 * `mfa-forms.tsx` monta `StepUpProvider` (modal de re-verificación). Vive fuera de `(platform)` a propósito (sin
 * bucle de MFA), así que no hereda los providers de ese grupo. Sin lógica: el guard sigue en `guard.ts`/la página.
 *
 * GA LOAD-MNT: monta la barra de navegación (`NavProgress`, barra + script en línea). Hallazgo M3: React no ejecuta un
 * `<script>` insertado en una navegación del cliente, así que va en cada layout que puede ser la entrada de la sesión
 * (lista en `[GA-LOAD-MNT1]`), nunca en el root (C-F3.1). Tampoco hereda la de `(platform)`.
 */
export default function PlataformaMfaLayout({ children }: { children: React.ReactNode }) {
  return (
    <UIProviders>
      <NavProgress />
      {children}
    </UIProviders>
  );
}
