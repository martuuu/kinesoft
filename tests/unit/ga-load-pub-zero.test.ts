/**
 * GA · LOAD-PUB (§38, ola W2 del bloque LOAD; relevamiento `.docs/plannings-claude/ga-load0-relevamiento.md` §2.c, §2.d,
 * §2.f y §6) · las superficies livianas quedan en CERO en los siete ratchets del estado de carga:
 * - los forms con server action de pantallas server (`/elegir-consultorio`, `/aceptar-terminos`, «Aceptar invitación»
 *   de `/portal/vincular` y «Buscar mis consultorios» del hub) con su botón isla de `useFormStatus`;
 * - el turno del portal y el ingreso por email con la A4 (`.k-busy` + `aria-busy`) en el botón que trabaja;
 * - domicilio y facturación del portal, y el alta (pasos y «Listo»), navegando con `navigateTo` de `useLightSave` o con
 *   `useNavigate` (nada de `router.push` pelado ni después de guardar).
 *
 * Las islas con `useFormStatus` y el `loading.tsx` de `/portal/vincular` van en la lista: el escáner arma el conjunto
 * de componentes «con pending» y los esqueletos con los archivos que recibe.
 */
import { describe, expect, it } from "vitest";
import { formatLoadOffenders, loadOffenders, loadScanFiles } from "../helpers/load-scan";

const FILES = [
  "app/elegir-consultorio/page.tsx",
  "app/elegir-consultorio/choose-button.tsx",
  "app/aceptar-terminos/page.tsx",
  "app/(portal)/portal/vincular/page.tsx",
  "app/(portal)/portal/vincular/loading.tsx",
  "components/portal/hub/hub-states.tsx",
  "components/portal/ui/form-submit.tsx",
  "components/portal/clinic/booking-manage.tsx",
  "components/portal/auth/email-code-form.tsx",
  "components/portal/profile/address-form.tsx",
  "components/portal/profile/billing-form.tsx",
  "components/onboarding/step-nav.tsx",
  "components/onboarding/steps-basic.tsx",
  "components/onboarding/step-team.tsx",
  "components/ui/submit-button.tsx",
] as const;

describe("[GA-LOAD-PUB1] superficies livianas sin deuda de carga", () => {
  it("los siete contadores están en cero", () => {
    const list = loadOffenders(loadScanFiles(FILES));
    expect(list, formatLoadOffenders(list)).toEqual([]);
  });
});
