import { UIProviders } from "@/components/providers/ui-providers";
import { NavProgress } from "@/components/layout/nav-progress";

/**
 * VX F-d (C-F3): `UIProviders` (motion + toast + confirm) ya no vive en el root. El stepper de alta lo necesita: sus
 * pasos usan Drawer, toasts y confirmaciones, y `useToast`/`useConfirm` tiran sin provider. Sin lógica: los guards
 * siguen en la página.
 *
 * GA LOAD-MNT: monta la barra de navegación (`NavProgress`, barra + script en línea). Hallazgo M3: React no ejecuta un
 * `<script>` insertado en una navegación del cliente, así que va en cada layout que puede ser la entrada de la sesión
 * (lista en `[GA-LOAD-MNT1]`), nunca en el root (C-F3.1).
 */
export default function OnboardingLayout({ children }: { children: React.ReactNode }) {
  return (
    <UIProviders>
      <NavProgress />
      {children}
    </UIProviders>
  );
}
