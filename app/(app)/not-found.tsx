import { WorkspaceNotFound } from "@/components/layout/workspace-not-found";

/**
 * 404 dentro del workspace (VX2-b2): lo que muestra un `notFound()` de una página de `(app)` (paciente, plan,
 * sesión o ejercicio que no existe o es de otro consultorio), dentro del shell con el menú, en vez del 404 de
 * pantalla completa de `app/not-found.tsx`. Sin datos del recurso: «no existe» y «no es tuyo» se ven igual.
 *
 * CF6a ZF2: el contenido vive en `WorkspaceNotFound` porque el detalle de la biblioteca lo renderiza directo (sin
 * `notFound()`, EJP-E2E-H1); los dos caminos muestran exactamente lo mismo.
 */
export default function AppNotFound() {
  return <WorkspaceNotFound />;
}
