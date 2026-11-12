/**
 * [PP-ZF2-2] (ZB-4) Cualquier URL desconocida bajo `/portal/**` (un link viejo, una URL tipeada mal). Sin esto respondía
 * el 404 RAÍZ del staff (`app/not-found.tsx`): «Ir al inicio» llevaba a la landing y el pie era de la plataforma. Con el
 * catch-all, el `notFound()` cae en `app/(portal)/portal/not-found.tsx` (marca de la plataforma, «Ir a mi portal»).
 *
 * No tapa rutas reales: Next prefiere los segmentos estáticos y dinámicos (`c/[slug]`, `manifest.webmanifest`,
 * `reclamar`, `me`, `vincular`, `bienvenida`, `incorporacion`, el hub) antes que un catch-all, y este NO es opcional
 * (`[[...rest]]` atraparía `/portal`). Lo que `middleware.ts` excluye (manifests, íconos) son route handlers con su propio
 * segmento estático. Sin lecturas ni sesión: no revela nada.
 */
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

export default function PortalUnknownPage(): never {
  notFound();
}
