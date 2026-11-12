/**
 * [PP-ZF2-2] (ZB-4) URL desconocida DENTRO de un consultorio (`/portal/c/<slug>/no-existe`). El layout del consultorio
 * ya resolvió la identidad (sin sesión → ingreso, slug ajeno → el 404 del portal), así que el `notFound()` de acá cae en
 * `c/[slug]/not-found.tsx`: el 404 con la marca y la barra del consultorio, con «Volver al inicio» a SU Inicio.
 *
 * No tapa rutas reales: las secciones (`turnos`, `tratamiento`, `documentos`, `ejercicios`, `pagos`, `perfil`) y los
 * route handlers (`cuenta`, `pagos/pagar`, `pagos/plan`, `documentos/<id>/pdf`, `manifest.webmanifest`, `icons/<name>`)
 * son segmentos estáticos y ganan; el catch-all no es opcional, así que `/portal/c/<slug>` sigue siendo Inicio.
 */
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

export default function ClinicUnknownPage(): never {
  notFound();
}
