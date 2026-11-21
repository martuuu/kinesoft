/**
 * GA SET-3U1 (C-SET22) · piezas de presentación compartidas por las tarjetas de la seguridad de la cuenta
 * (`password-card.tsx`, `email-card.tsx`, `sessions-card.tsx`) y `security-settings.tsx`. Sin estado ni actions: las
 * tarjetas las montan igual en `/cuenta/seguridad` (dentro de `AuthShell`) y en la pestaña «Seguridad» de Configuración
 * (`embedded`, cada bloque en una `Card` del design system). Separado para que las tarjetas no importen
 * `security-settings.tsx` (que las importa a ellas).
 */
import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";
import { Tag } from "@/components/ui/tag";

const AR_TZ = "America/Argentina/Buenos_Aires";

/** «21 nov 2026, 14:05» en hora AR, sea cual sea el TZ del host (AGENTS §4: todo `toLocale*` con la zona). */
export function formatSecurityWhen(iso: string): string {
  return new Date(iso).toLocaleString("es-AR", {
    timeZone: AR_TZ,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
}

/** «14:05» en hora AR (el vencimiento de un pedido de cambio de email). */
export function formatSecurityTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("es-AR", { timeZone: AR_TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

/**
 * Un bloque de la pantalla (`#acceso`, `#dos-pasos`, `#sesiones`): en Configuración (`embedded`) es una `Card`, en
 * `/cuenta/seguridad` una sección con el título grande de siempre (la card ya la pone `AuthShell`).
 */
export function SecurityBlock({
  id,
  title,
  embedded,
  aside,
  children,
  ...rest
}: {
  id: string;
  title: string;
  embedded: boolean;
  aside?: ReactNode;
  children: ReactNode;
  "data-set-home"?: string;
}) {
  const head = (
    <div style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
      <h2
        id={`${id}-title`}
        className={embedded ? undefined : "k-display"}
        style={
          embedded
            ? { fontSize: 15, fontWeight: 700, color: "var(--navy-900)", margin: 0 }
            : { fontSize: 22, margin: "0 0 4px", lineHeight: 1.2 }
        }
      >
        {title}
      </h2>
      {aside}
    </div>
  );
  if (embedded) {
    return (
      <Card id={id} aria-labelledby={`${id}-title`} data-security-block={id} style={{ padding: 20, display: "grid", gap: 4 }} {...rest}>
        {head}
        {children}
      </Card>
    );
  }
  return (
    <section id={id} aria-labelledby={`${id}-title`} data-security-block={id} style={{ display: "grid", gap: 4, paddingTop: 18 }} {...rest}>
      {head}
      {children}
    </section>
  );
}

/** Una fila: título (+ estado), una línea que explica y la acción. */
export function SecurityRow({
  title,
  hint,
  status,
  children,
  ...rest
}: {
  title: string;
  hint?: ReactNode;
  status?: boolean;
  children?: ReactNode;
  "data-set-home"?: string;
  "data-security-row"?: string;
}) {
  return (
    <div style={{ display: "grid", gap: 10, padding: "14px 0", borderTop: "1px solid rgba(15,30,51,0.06)" }} {...rest}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <h3 style={{ fontSize: 13.5, fontWeight: 700, color: "var(--navy-900)", margin: 0 }}>{title}</h3>
        {status !== undefined && <Tag tone={status ? "lime" : "soft"}>{status ? "Activada" : "Desactivada"}</Tag>}
      </div>
      {hint && <div style={{ margin: 0, fontSize: 12.5, color: "var(--navy-500)", lineHeight: 1.45 }}>{hint}</div>}
      {children && <div>{children}</div>}
    </div>
  );
}

export function SecurityError({ children }: { children: ReactNode }) {
  return (
    <p role="alert" style={{ margin: 0, color: "var(--danger-fg)", fontSize: 12.5 }}>
      {children}
    </p>
  );
}

/** Aviso informativo (no es un error): pedido pendiente, otras sesiones que no se cerraron. */
export function SecurityNotice({ children, ...rest }: { children: ReactNode; "data-security-notice"?: string }) {
  return (
    <div
      role="status"
      style={{
        display: "grid",
        gap: 8,
        padding: "10px 12px",
        borderRadius: "var(--r-md, 12px)",
        background: "var(--sky-50)",
        border: "1px solid var(--sky-100)",
        color: "var(--navy-700)",
        fontSize: 12.5,
        lineHeight: 1.45,
      }}
      {...rest}
    >
      {children}
    </div>
  );
}
