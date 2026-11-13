/**
 * BC1 · IMP-UI1: «Cómo funciona» + zona de subida (cuando no hay una importación abierta). Server component: la única
 * isla es `UploadPanel`.
 *
 * La explicación va ANTES del archivo a propósito: lo que más asusta de importar 6.000 pacientes es pisar o duplicar
 * lo que ya está; las cuatro garantías (solo pacientes, un paciente por DNI, nada se pisa, se puede deshacer) son las
 * de C-IMP4 / C-IMP6 dichas sin jerga.
 */
import { Card } from "@/components/ui/card";
import { IconCheck } from "@/components/ui/icons";
import { UploadPanel } from "./upload-panel";
import { SETUP_COPY } from "./setup-copy";
import styles from "./setup.module.css";

export function ImportIntro() {
  return (
    <>
      <Card className={styles.card}>
        <h2 className={styles.cardTitle}>{SETUP_COPY.howTitle}</h2>
        <ul className={styles.how}>
          {SETUP_COPY.how.map((item) => (
            <li key={item.title} className={styles.howItem}>
              <span className={styles.howIcon} aria-hidden="true">
                <IconCheck size={16} />
              </span>
              <div style={{ minWidth: 0 }}>
                <p className={styles.howTitle}>{item.title}</p>
                <p className={styles.howBody}>{item.body}</p>
              </div>
            </li>
          ))}
        </ul>
      </Card>
      <Card className={styles.card}>
        <UploadPanel />
      </Card>
    </>
  );
}
