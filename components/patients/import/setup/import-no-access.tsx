/**
 * BC1 · IMP-UI1: pantalla de «no podés importar» (C-IMP2: solo Titular y co-titular, nunca soporte; el consultorio en
 * solo lectura tampoco). El repo no tiene una pantalla genérica de sin permiso (las páginas redirigen a /dashboard o
 * dan 404); acá se explica el motivo con el copy de las actions (`IMPORT_ERROR_COPY` o el de solo lectura), porque al
 * botón «Importar pacientes» se llega desde Pacientes y un 404 o un salto al Inicio parecería un error.
 *
 * Server component, sin datos del consultorio: lo ve quien no tiene acceso.
 */
import { Card } from "@/components/ui/card";
import { ButtonLink } from "@/components/ui/button";
import { IconShield } from "@/components/ui/icons";
import { SETUP_COPY } from "./setup-copy";
import styles from "./setup.module.css";

export function ImportNoAccess({ reason }: { reason: string }) {
  return (
    <Card className={styles.card} data-import-no-access="">
      <div className={styles.howItem}>
        <span className={`${styles.howIcon} ${styles.howIconInfo}`} aria-hidden="true">
          <IconShield size={16} />
        </span>
        <div className={styles.stepHead}>
          <h2 className={styles.cardTitle}>{SETUP_COPY.noAccessTitle}</h2>
          <p className={styles.muted}>{reason}</p>
        </div>
      </div>
      <div className={styles.actions}>
        <ButtonLink href="/pacientes" variant="ghost">
          {SETUP_COPY.back}
        </ButtonLink>
      </div>
    </Card>
  );
}
