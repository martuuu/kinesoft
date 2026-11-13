import { redirect } from "next/navigation";
import { AccessWall } from "@/components/ui/access-wall";
import { moduleWall } from "@/lib/module-wall";

/**
 * Guard de módulo del segmento /reportes (EV0, plan §15.4): requiere `reportes`.
 * BC1 (C-REP6, decisión 14): `reportes` está en TODAS las verticales y planes (`ALL_PLANS` de `lib/tenant-modules.ts`,
 * no `CORE`, para que Plataforma lo pueda revocar). En la práctica este muro solo frena un consultorio al que
 * Plataforma se lo sacó a mano. Sin actor es no-op: el layout padre `(app)` ya manda a /login.
 *
 * El layout es UX: en el App Router un layout no se re-ejecuta en cada navegación, así que la página corta con el
 * mismo `moduleWall` antes de cualquier consulta (VX-Z B1); la ruta del Excel (`app/api/reportes/export`) no pasa por
 * acá y hace sus propios chequeos (C-REP5). Quién ve qué lo decide `reportScopeFor` (C-REP1), no el muro.
 *
 * Historia: PL-F1c la había dejado redirigiendo a /dashboard (era una Card placeholder); BC1 la reemplazó por la página
 * real (REP-U).
 *
 * VX2-b2 (D-VX20): si un plan MAYOR trae el módulo en la vertical del consultorio, muro con upsell (`AccessWall`) en
 * vez del redirect; si ningún plan lo trae para la vertical, /dashboard como antes. El muro no abre nada.
 */
export default async function ReportesLayout({ children }: { children: React.ReactNode }) {
  const wall = await moduleWall("reportes");
  if (wall === "redirect") redirect("/dashboard");
  // T3c-1p: `wall` es el upsell (`plan` + `canBuy`) o `{ disabled: true }` si Plataforma lo deshabilitó a mano.
  if (wall !== "ok") return <AccessWall module="reportes" {...wall} />;
  return <>{children}</>;
}
