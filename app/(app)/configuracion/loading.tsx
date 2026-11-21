import { PageSkeleton, Skel, SkelForm, SkelHeader } from "@/components/ui/skeleton";
import styles from "@/components/configuracion/configuracion.module.css";

/**
 * Esqueleto de Configuración (PF-0c; GA SET-1B, C-SET5): la forma de la barra nueva. En compu, la columna de
 * secciones (el grupo de arriba abierto, como el de la pestaña activa) y el panel con su encabezado; en el celular,
 * la lista de secciones (`data-view="home"`: `loading.tsx` no recibe `searchParams`, y la entrada sin `?tab=` del menú
 * es la lista). Sin JS: server component con las mismas clases que `ConfigShell`, así no hay salto al llegar la página.
 */
const GROUPS = [5, 0, 0, 0, 0, 0, 0] as const;

export default function ConfiguracionLoading() {
  return (
    <PageSkeleton label="Cargando la configuración">
      <SkelHeader actions={0} titleW={220} />
      <div className={styles.layout} data-view="home" data-config-skeleton="" aria-hidden="true">
        <div className={`k-glass ${styles.cfgNav}`}>
          {GROUPS.map((n, i) => (
            <div key={i} className={styles.cfgGroup}>
              <div className={styles.cfgSkelGroup}>
                <Skel w={i === 0 ? 96 : 120 - (i % 3) * 16} h={13} />
                <Skel w={14} h={11} style={{ marginLeft: "auto" }} />
              </div>
              {n > 0 && (
                <div className={styles.cfgSkelList}>
                  {Array.from({ length: n }, (_, j) => (
                    <Skel key={j} w={`${78 - (j % 3) * 14}%`} h={12} />
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
        <div className={styles.content}>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <Skel w={140} h={10} />
            <Skel w={220} h={22} />
            <Skel w={320} h={12} style={{ maxWidth: "80%" }} />
          </div>
          <SkelForm fields={5} />
        </div>
      </div>
    </PageSkeleton>
  );
}
