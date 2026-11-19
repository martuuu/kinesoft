/**
 * Layout raíz del portal del paciente: MÍNIMO a propósito (PP, plan §33 §5.1: «layout raíz mínimo»).
 *
 * El portal tiene dos contextos con marcas distintas y cada uno pone su marco:
 *   - hub `/portal` (marca de la plataforma): `app/(portal)/portal/(hub)/layout.tsx`;
 *   - consultorio `/portal/c/<slug>` (solo la marca del consultorio, sin crédito): `c/[slug]/layout.tsx`;
 *   - las pantallas sueltas de UI-AUTH (`vincular`, `incorporacion`, `bienvenida`) llevan el suyo.
 * Si este layout pintara header o pie (como hasta ES4/VX: logo de la plataforma + «Mis datos» + legales), el
 * consultorio quedaría con la marca de la plataforma arriba, que es justo lo que D-PP-15 y el gate de PP prohíben.
 *
 * Acá queda solo lo común:
 *   - `.k-app` (fuente y color base) y el fondo de las públicas;
 *   - superficie pública (C-F7): sin providers de cliente, sin framer (C-F3), presupuesto de 125 kB (D-VX22);
 *   - el manifest del HUB por defecto (H-PWA-2): sin esto, toda pantalla del portal sin manifest propio (vincular,
 *     bienvenida) heredaba el `/manifest.webmanifest` del root, y un paciente que «agregaba a inicio» ahí instalaba la
 *     app del EQUIPO (`start_url: /dashboard`). Los layouts del hub y del consultorio lo pisan (merge de metadata de
 *     Next: gana el más profundo), así que acá no impone nada.
 *   - GA LOAD-MNT: la barra de navegación (`NavProgress`, barra + script en línea, server y 0 JS): una sola vez para el
 *     hub y el consultorio. Hallazgo M3: React no ejecuta un `<script>` insertado en una navegación del cliente, así que
 *     va en cada layout que puede ser la entrada de la sesión (lista en `[GA-LOAD-MNT1]`), nunca en el root (C-F3.1).
 */
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { DEFAULT_PALETTE } from "@/lib/brand-palettes";
import { hubManifest } from "@/lib/portal-paths";
import { portalPwaColors } from "@/lib/portal-pwa";
import { NavProgress } from "@/components/layout/nav-progress";

export const metadata: Metadata = {
  title: "Mi portal",
  manifest: hubManifest(),
};

export const viewport: Viewport = { themeColor: portalPwaColors(DEFAULT_PALETTE).theme };

export default function PortalLayout({ children }: { children: ReactNode }) {
  return (
    <div className="k-app" style={{ minHeight: "100dvh", background: "var(--bg-panel)" }}>
      <NavProgress />
      {children}
    </div>
  );
}
