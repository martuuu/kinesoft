import "server-only";
import type { ReactElement } from "react";
import type { SegmentBlock, SegmentScene } from "@/lib/marketing/segmentos";
import { AgendaScene } from "@/components/scenes/agenda";
import { CajaScene } from "@/components/scenes/caja";
import { EjerciciosScene } from "@/components/scenes/ejercicios";
import { FichaScene } from "@/components/scenes/ficha";
import { PlanScene } from "@/components/scenes/plan";
import { PortalScene } from "@/components/scenes/portal";
import { RecepcionScene, TvScene } from "@/components/scenes/recepcion";
import { ReportesScene } from "@/components/scenes/reportes";
import { SesionScene } from "@/components/scenes/sesion";
import { TurneroPickScene } from "@/components/scenes/turnero";
import { rv } from "@/components/marketing/motion";
import s from "./segment.module.css";

/**
 * GA WEB-2 SEG · La escena de producto de cada bloque de `/para/<tipo>`, en su marco (`.blk-sc` del diseño).
 *
 * Las escenas son de `components/scenes/` (server, `aria-hidden`, `inert`): acá solo se elige cuál va y a qué tamaño
 * (`--sc-u` y ancho, en `segment.module.css`). Van con la sombra baja (`soft`): el marco tiene el fondo App.
 *
 * Kinesiología y osteopatía usan las tres escenas de su diseño (el plan de tratamiento, los ejercicios compartidos por
 * link y la sesión con terapia manual), de WEB-1c; las sumó el integrador de la corrida 5 (INT-5) y con eso se fue el
 * mapa de reemplazos que las cubría mientras no existían.
 */

/** `deposit`: la seña pagada online solo con los cobros online prendidos (`flags.onlinePayments`, INT-5). */
const SCENES: Record<SegmentScene, (o: { deposit: boolean }) => ReactElement> = {
  agenda: () => <AgendaScene soft className={s.agenda} />,
  turnero: () => <TurneroPickScene soft className={s.fit} />,
  ficha: () => <FichaScene soft className={s.fit} />,
  // Sin el bloque de medios de pago: la tabla por profesional es lo que el bloque cuenta (como en el diseño).
  caja: () => <CajaScene soft methods={false} className={s.fit} />,
  portal: () => <PortalScene className={s.fit} />,
  recepcion: () => <RecepcionScene soft className={s.wide} />,
  tv: () => <TvScene className={s.tv} />,
  reportes: () => <ReportesScene soft className={s.fit} />,
  plan: ({ deposit }) => <PlanScene soft deposit={deposit} className={s.fit} />,
  ejercicios: () => <EjerciciosScene soft className={s.fit} />,
  sesion: () => <SesionScene soft className={s.fit} />,
};

/**
 * Qué escena monta cada bloque de una página: la que pide el contenido, tal cual (todas están en `SCENES`). Se
 * conserva como punto único para la página y los tests (`[GA-WEB2-SEG5]`: ninguna escena se repite en una página).
 */
export function resolveScenes(blocks: readonly Pick<SegmentBlock, "scene">[]): SegmentScene[] {
  return blocks.map((b) => b.scene);
}

/** El marco con la escena adentro. La escena es decorativa: el texto del bloque es el que cuenta. */
export function SceneSlot({ scene, deposit = false }: { scene: SegmentScene; deposit?: boolean }) {
  return <div {...rv({ fade: true, className: s.sceneBox })}>{SCENES[scene]({ deposit })}</div>;
}
