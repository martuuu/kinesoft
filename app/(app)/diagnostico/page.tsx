import { redirect } from "next/navigation";

/**
 * `/diagnostico` (S23, ES3 · C10) → CF (decisión 8): «Próximamente» → CF4-NAV (§31.4, Martin 09-nov): fuera para
 * todos. La entrada salió del nav (sidebar, barra inferior, «Más» y ⌘K) y la URL directa o un link viejo (incluido el
 * deep-link `?patientId=&bookingId=` de C10) van a Inicio, como `/reportes`. El diagnóstico se carga en el perfil del
 * paciente; el módulo `diagnostico` sigue en la matriz (fichas, Configuración → Diagnósticos, Biblioteca).
 *
 * El layout del segmento queda igual (guard clínico + muro de módulo): sin el módulo o sin `clinical.read` también
 * termina en /dashboard. `DiagnosticoScreen` / `DiagnosticoWizard` y `components/diagnostico/*` quedan en el repo sin
 * borrar para cuando vuelva la guía.
 */
export default function DiagnosticoPage(): never {
  redirect("/dashboard");
}
