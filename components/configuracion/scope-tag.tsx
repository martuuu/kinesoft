import { Tag } from "@/components/ui/tag";

/**
 * GA SET-1B (D-SET-6, regla 4 de §2.1): la etiqueta de alcance de cada tarjeta de Configuración. SET-0 encontró que
 * la queja de fondo («no sé si esto lo cambio para mí o para todos») venía de tarjetas vecinas con alcances distintos
 * sin decirlo: la paleta personal al lado del horario del consultorio, el turnero propio al lado del de otro. Cada
 * tarjeta dice el suyo con una de estas cinco, siempre con el mismo texto (Anexo C). La montan los paneles en SET-2.
 *
 * Sobre `Tag` (primitiva del design system), sin estilos propios. El color es redundante con el texto, nunca el único
 * canal: «Tuyo…» en lima (lo personal), «Por profesional» en sky, lo del consultorio y lo del dispositivo neutros
 * (este último con borde, porque no viaja a otros dispositivos).
 */
export type ConfigScope = "consultorio" | "profesional" | "tuyo" | "tuyo-aqui" | "dispositivo";

export const CONFIG_SCOPE_LABEL: Readonly<Record<ConfigScope, string>> = {
  consultorio: "Del consultorio",
  profesional: "Por profesional",
  tuyo: "Tuyo, en todos tus consultorios",
  "tuyo-aqui": "Tuyo, en este consultorio",
  dispositivo: "En este dispositivo",
};

const TONE: Readonly<Record<ConfigScope, { tone: "lime" | "sky" | "soft"; variant?: "outline" }>> = {
  consultorio: { tone: "soft" },
  profesional: { tone: "sky" },
  tuyo: { tone: "lime" },
  "tuyo-aqui": { tone: "lime" },
  dispositivo: { tone: "soft", variant: "outline" },
};

export function ScopeTag({ scope }: { scope: ConfigScope }) {
  const t = TONE[scope];
  return (
    <Tag tone={t.tone} variant={t.variant}>
      {CONFIG_SCOPE_LABEL[scope]}
    </Tag>
  );
}
