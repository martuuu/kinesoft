/**
 * [PP-UIK] Skeletons del portal (para los `loading.tsx` de W4). Server components, sin JS.
 *
 * Accesibilidad: las barras son `aria-hidden`; `PortalSkeletonList` envuelve con `role="status"` y un texto solo para
 * lector de pantalla, así «cargando» se anuncia una vez y no se leen N cajas vacías.
 */
import s from "./skeleton.module.css";

export type PortalSkeletonProps = {
  /** Número = px; string = cualquier largo CSS («60%»). */
  width?: number | string;
  height?: number | string;
  /** line = renglón (radio 6), block = caja (radio 10), pill, circle. */
  shape?: "line" | "block" | "pill" | "circle";
  className?: string;
};

export function PortalSkeleton({ width, height = 14, shape = "line", className }: PortalSkeletonProps) {
  return (
    <span
      aria-hidden="true"
      className={className ? `${s.sk} ${className}` : s.sk}
      data-shape={shape}
      style={{ width, height }}
    />
  );
}

export type PortalSkeletonListProps = {
  rows?: number;
  /** Caja de ícono de 32 a la izquierda (como `PortalListRow` con `icon`). */
  withIcon?: boolean;
  /** Texto para lector de pantalla. */
  label?: string;
};

export function PortalSkeletonList({ rows = 3, withIcon = false, label = "Cargando…" }: PortalSkeletonListProps) {
  return (
    <div role="status" aria-live="polite" className={s.wrap}>
      <span className="k-sr-only">{label}</span>
      <ul className={s.list} aria-hidden="true">
        {Array.from({ length: rows }, (_, i) => (
          <li key={i} className={s.row} data-sk-row="">
            {withIcon ? <PortalSkeleton shape="block" width={32} height={32} /> : null}
            <span className={s.lines}>
              <PortalSkeleton width={i % 2 ? "48%" : "62%"} height={14} />
              <PortalSkeleton width="34%" height={12} />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
