"use client";

/**
 * [GA-GO-WAG] (GO-A5) · Instructivo plegable «Cómo configurar WhatsApp», montado arriba de Configuración, pestaña
 * WhatsApp (`whatsapp-panel.tsx`, variante `clinic`) y de «Mi WhatsApp» (`my-whatsapp-panel.tsx`, variante `own`). Solo
 * se monta con el modo ≠ off (los dos paneles cortan antes con off) y viaja en el chunk diferido de cada panel: no se
 * importa desde ningún otro lado.
 *
 * Por qué un botón con `aria-expanded` y no `<details>`: los tests de WA2 afirman que la explicación de la casilla de
 * coexistencia y la declaración del consentimiento por defecto NO están plegadas (`not.toContain("<details")` sobre el
 * panel entero), y un `<details>` acá los rompería sin que esas piezas cambien. Plegado, el contenido no se pinta: el
 * render de los paneles conectados queda como antes.
 *
 * Abierto por defecto si no hay cuenta «Conectado» (alta, configuración en curso o reconexión): es cuando sirve.
 * Conectado, arranca plegado. `key` en quien monta no hace falta: el estado inicial se toma una vez y, si el alta
 * termina con el panel abierto, queda abierto (no se le cierra al usuario lo que está leyendo).
 *
 * Sin enlace «Ver el manual»: `/ayuda` existe pero es un esqueleto sin manual todavía (AYU); se suma cuando haya ruta.
 */
import { useId, useState } from "react";
import { Card } from "@/components/ui/card";
import { whatsappGuide, type WaGuideVariant } from "./whatsapp-guide-copy";

export function WhatsAppGuide({
  variant,
  connected,
  coexistence,
}: {
  variant: WaGuideVariant;
  /** La cuenta está ACTIVE («Conectado»): arranca plegado. */
  connected: boolean;
  /** Se ofrece la casilla de coexistencia o la cuenta ya está en coexistencia. */
  coexistence: boolean;
}) {
  const [open, setOpen] = useState(!connected);
  const id = useId();
  const guide = whatsappGuide({ variant, coexistence });
  return (
    <Card style={{ padding: 18, display: "grid", gap: 10 }} data-wa-guide={open ? "open" : "closed"} data-wa-guide-variant={variant}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={`${id}-body`}
        onClick={() => setOpen((v) => !v)}
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          minHeight: 44,
          margin: 0,
          padding: 0,
          border: 0,
          background: "transparent",
          cursor: "pointer",
          textAlign: "left",
          font: "inherit",
          color: "var(--navy-900)",
        }}
      >
        <span style={{ display: "grid", gap: 2 }}>
          <span style={{ fontSize: 15, fontWeight: 800 }}>{guide.title}</span>
          <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--navy-500)", lineHeight: 1.45 }}>{guide.lead}</span>
        </span>
        <span aria-hidden="true" style={{ fontSize: 13, fontWeight: 700, color: "var(--sky-700)", flexShrink: 0 }}>
          {open ? "Ocultar" : "Ver"}
        </span>
      </button>
      {open && (
        <div id={`${id}-body`} style={{ display: "grid", gap: 14 }}>
          {guide.sections.map((s) => {
            const List = s.kind === "steps" ? "ol" : "ul";
            return (
              <section key={s.id} data-wa-guide-section={s.id} style={{ display: "grid", gap: 6 }}>
                <h3 style={{ margin: 0, fontSize: 13.5, fontWeight: 800, color: "var(--navy-900)" }}>{s.title}</h3>
                <List style={{ margin: 0, paddingLeft: 20, display: "grid", gap: 6, fontSize: 13, color: "var(--navy-700)", lineHeight: 1.5 }}>
                  {s.items.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </List>
              </section>
            );
          })}
        </div>
      )}
    </Card>
  );
}
