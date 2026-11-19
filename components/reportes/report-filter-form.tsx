"use client";

import type { ReactNode } from "react";
import { NavForm } from "@/components/ui/nav-form";

/**
 * BC1 · REP-U · la ÚNICA isla cliente de `/reportes` (C-REP7: bundle ≤ 140 kB, y la ruta ya pesa ~139 por lo común).
 *
 * Por qué tan chica: los campos, las pestañas y las flechas los pinta el server (`ReportFilterBar`, que llega acá como
 * `children`) y no suman JS. Esto solo hace dos cosas que sin JS no se pueden:
 *   1. enviar el form como navegación del App Router (en una transición, con «Actualizando…») en vez de recargar la
 *      página entera;
 *   2. aplicar al instante los `<select data-autosubmit>` (profesional, trimestre, año) sin tocar «Ver».
 * Sin JS (antes de hidratar o si falla) el form hace un GET con una recarga: los nombres de los campos SON los
 * parámetros de la URL (`periodo`, `fecha`, `desde`, `hasta`, `pro`), los que lee `parseReportSearchParams`.
 *
 * [GA · LOAD-SUB] Las dos cosas pasaron a `NavForm` (`components/ui/nav-form.tsx`), que generaliza esta isla para los
 * otros filtros GET de la app. Acá queda solo lo de Reportes: el período por default (`mes`) no va a la URL, así es la
 * misma que arma `reportHref`.
 *
 * Solo cambia la URL: no lee ni escribe nada (sin action, sin `useSaveAction`). No importa `lib/reports/*` a propósito
 * (cada kB cuenta): la URL se arma con los campos tal cual; el server la normaliza al leerla.
 */
export function ReportFilterForm({
  action,
  className,
  pendingClassName,
  children,
}: {
  action: string;
  className?: string;
  pendingClassName?: string;
  children: ReactNode;
}) {
  return (
    <NavForm action={action} className={className} pendingClassName={pendingClassName} omit={omitDefaultPeriod}>
      {children}
    </NavForm>
  );
}

/** Vacíos fuera los saca `NavForm`; el período por default fuera: la misma URL que arma `reportHref`. */
export function omitDefaultPeriod(name: string, value: string): boolean {
  return name === "periodo" && value === "mes";
}
