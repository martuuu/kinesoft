import Link from "next/link";
import styles from "./breadcrumbs.module.css";

/**
 * Migas del perfil del paciente («Pacientes › Nombre» + «← Volver»). MB2-PAC: salió de `app/(app)/pacientes/[id]/page.tsx`
 * (estilos inline) a un componente con CSS Module para que en tablet hacia abajo los links tengan 44 de alto (R-MB-19,
 * `perfil-volver-listado-44`). Sin "use client": lo pinta el Server Component de la página.
 */
export function PatientBreadcrumbs({ name }: { name: string }) {
  return (
    <div className={styles.row} data-testid="patient-breadcrumbs">
      <Link href="/pacientes" className={styles.crumb}>
        Pacientes
      </Link>
      <span aria-hidden>›</span>
      <span className={styles.current}>{name}</span>
      <div className={styles.spacer} />
      <Link href="/pacientes" className={styles.back}>
        ← Volver
      </Link>
    </div>
  );
}
