/**
 * Entrada de página del workspace (PF-0c; GA TRX-A).
 *
 * Next re-monta `template.tsx` en cada cambio de segmento (a diferencia del
 * `layout.tsx`, que persiste). Hasta PF-0c era un `motion.div` de framer (fade +
 * subida de 8 px, 220 ms) y un client component: sumaba framer al camino de cada
 * navegación y la animación arrancaba recién al hidratar. PF-0c lo pasó a un
 * server component con `.k-page-in` (solo opacidad, 120 ms), pero el fundido se
 * gastaba en el esqueleto: el contenido real lo reemplazaba de golpe.
 *
 * GA TRX-A (elección de Martin del 19-nov, «A · Sutil» con el esqueleto «suave»):
 * `.k-route` de `app/globals.css` anima los HIJOS directos y no el wrapper. El
 * esqueleto (`[data-skeleton]`, de `PageSkeleton`) entra con 80 ms de espera y
 * 260 ms, y la página real entra con su propio fundido de 160 ms cuando React la
 * inserta. Por eso también cubre `/pacientes` → `/pacientes/[id]`, donde este
 * template no se remonta (la key es el segmento hijo de `(app)`). Solo opacidad:
 * un `transform` volvería al wrapper el containing block de los `position: fixed`
 * de la página. Sin nada con `prefers-reduced-motion`.
 *
 * ¿Sacarlo? Se evaluó en PF-0c: el re-montaje no pierde estado que importe
 * (envuelve solo a `{children}` del layout de `(app)`; el shell, la sidebar y
 * los providers viven en el layout) y con CSS el costo es un `<div>` más.
 */
export default function WorkspaceTemplate({ children }: { children: React.ReactNode }) {
  return (
    <div className="k-route" style={{ height: "100%" }}>
      {children}
    </div>
  );
}
