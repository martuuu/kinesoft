/**
 * [PP-UI-HUB] Carga de las pages del hub (prototipo «Inicio · Cargando (skeleton)»). Lo ve el paciente mientras la page
 * lee sus turnos; el marco (header y barra) ya está pintado por el layout.
 */
import { HubLoadingState } from "@/components/portal/hub/hub-states";

export default function HubLoading() {
  return <HubLoadingState />;
}
