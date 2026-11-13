"use client";

import { useTransition, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";

/**
 * BC1 · REP-U · la ÚNICA isla cliente de `/reportes` (C-REP7: bundle ≤ 140 kB, y la ruta ya pesa ~139 por lo común).
 *
 * Por qué tan chica: los campos, las pestañas y las flechas los pinta el server (`ReportFilterBar`, que llega acá como
 * `children`) y no suman JS. Esto solo hace dos cosas que sin JS no se pueden:
 *   1. enviar el form como navegación del App Router (`router.push` en una transición, con «Actualizando…») en vez de
 *      recargar la página entera;
 *   2. aplicar al instante los `<select data-autosubmit>` (profesional, trimestre, año) sin tocar «Ver».
 * Sin JS (antes de hidratar o si falla) el `<form method="get">` hace lo mismo con una recarga: los nombres de los
 * campos SON los parámetros de la URL (`periodo`, `fecha`, `desde`, `hasta`, `pro`), los que lee `parseReportSearchParams`.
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
  const router = useRouter();
  const [pending, start] = useTransition();

  const go = (form: HTMLFormElement) => {
    const q = new URLSearchParams();
    new FormData(form).forEach((v, k) => {
      const s = typeof v === "string" ? v.trim() : "";
      // Vacíos fuera («Todo el equipo» = sin `pro`) y el período por default fuera: la misma URL que arma `reportHref`.
      if (s && !(k === "periodo" && s === "mes")) q.set(k, s);
    });
    const qs = q.toString();
    start(() => router.push(qs ? `${action}?${qs}` : action));
  };

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    go(e.currentTarget);
  };

  return (
    <form
      action={action}
      method="get"
      className={className}
      aria-busy={pending || undefined}
      data-pending={pending ? "" : undefined}
      onSubmit={onSubmit}
      onChange={(e) => {
        const t = e.target as HTMLElement;
        if (t.tagName === "SELECT" && t.hasAttribute("data-autosubmit")) go(e.currentTarget);
      }}
    >
      {children}
      {pending ? (
        <span className={pendingClassName} role="status">
          Actualizando…
        </span>
      ) : null}
    </form>
  );
}
