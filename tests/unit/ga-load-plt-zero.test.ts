/**
 * GA · LOAD-PLT1/2 (§38, ola W2 del bloque LOAD; relevamiento `.docs/plannings-claude/ga-load0-relevamiento.md` §6) · las
 * piezas de Plataforma quedan en CERO en los siete ratchets del estado de carga: las acciones de suscripción,
 * moderación, salud y usuarios con su A4 en el botón tocado, «Salir de soporte» / «Entrar como soporte» y el MFA de
 * Plataforma navegando con la señal global, los catálogos y el buscador de usuarios con `useNavigate`, y las cinco
 * listas con filtros GET pasadas a `NavForm`.
 *
 * `submit-button.tsx` y `filters-drawer.tsx` van en la lista aunque no tengan casos: el escáner arma el conjunto de
 * componentes con `useFormStatus` con los archivos que recibe, y el Drawer de filtros envuelve los `NavForm`.
 */
import { describe, expect, it } from "vitest";
import { formatLoadOffenders, loadOffenders, loadScanFiles } from "../helpers/load-scan";

const FILES = [
  "components/plataforma/billing/subscription-mp-card.tsx",
  "components/plataforma/directory/moderation-actions.tsx",
  "components/plataforma/health/health-board.tsx",
  "components/plataforma/users/user-actions.tsx",
  "components/plataforma/platform-shell.tsx",
  "components/plataforma/tenants/support-button.tsx",
  "components/plataforma/catalog/catalog-admin-client.tsx",
  "components/plataforma/exercise-admin-client.tsx",
  "components/plataforma/users/user-search.tsx",
  "components/plataforma/audit/audit-view.tsx",
  "components/plataforma/billing/accounts-list.tsx",
  "components/plataforma/directory/directory-lists.tsx",
  "components/plataforma/inbox/inbox-list.tsx",
  "components/plataforma/tenants/tenant-list.tsx",
  "components/plataforma/filters-drawer.tsx",
  "app/plataforma-mfa/shared.tsx",
  "app/plataforma-mfa/mfa-forms.tsx",
  "components/ui/submit-button.tsx",
] as const;

describe("[GA-LOAD-PLT1] Plataforma sin deuda de carga", () => {
  it("los siete contadores están en cero", () => {
    const list = loadOffenders(loadScanFiles(FILES));
    expect(list, formatLoadOffenders(list)).toEqual([]);
  });
});
