import { AgendaScene } from "@/components/scenes/agenda";
import { CajaScene } from "@/components/scenes/caja";
import { CobroScene, CobrosOnlineScene } from "@/components/scenes/cobro";
import { EjerciciosScene } from "@/components/scenes/ejercicios";
import { FichaScene } from "@/components/scenes/ficha";
import { MailScene } from "@/components/scenes/notification";
import { PlanScene } from "@/components/scenes/plan";
import { PortalScene } from "@/components/scenes/portal";
import { ReportesScene } from "@/components/scenes/reportes";
import { SemanaScene } from "@/components/scenes/semana";
import { SesionScene } from "@/components/scenes/sesion";
import { StripAgendaScene } from "@/components/scenes/strip-agenda";
import { TurneroPickScene, TurneroScene } from "@/components/scenes/turnero";
import type { FeatureFlags, SceneId } from "@/lib/marketing/modulos";
import { AgendaLegend } from "./legend";
import s from "./features.module.css";

/**
 * GA WEB-2 «Funcionalidades» · qué escena de producto se monta para cada id.
 *
 * Es el ÚNICO lugar de estas páginas que conoce los componentes de `components/scenes/`: el contenido
 * (`lib/marketing/modulos.ts`) pide la escena por su nombre y acá se elige el componente y sus props. Así, cambiar una
 * escena por otra es tocar un `case`.
 *
 * Incluye cinco de WEB-1c «Escenas III» (`semana`, `strip-agenda`, `plan`, `ejercicios`, `sesion`), que llegaron
 * durante esta misma corrida: se montaron cuando ya tenían su test en verde (`ga-web1-scenes-c`). `MiAgendaScene` no
 * se usa: a su tamaño natural la fila de días es más ancha que la tarjeta y los precios quedan afuera (aviso a WEB-1c
 * en el informe); el bloque «Cada profesional, con sus reglas» lleva la tarjeta del turnero, como en el diseño.
 *
 * Tamaño: cada escena se dibuja en `--sc-u`. El marco (`.shSc`, `.blkSc`, `.modSc`) fija la unidad según la escena
 * (`data-scene`) y acá se les da ancho a las que son fluidas (`.fluid`, `.agenda2`, `.portal`).
 *
 * `where` = dónde va: en el hero la agenda se muestra entera (tres profesionales); en un bloque o una tarjeta, dos.
 */
type Where = "hero" | "block" | "card";

export function SceneSlot({ id, flags, where }: { id: SceneId; flags: FeatureFlags; where: Where }) {
  // Todas corren al entrar en pantalla: la isla `Reveal` deja quieta la que ya estaba a la vista al cargar la página.
  // Turnero, mail y plan muestran la seña solo con los cobros online prendidos (`deposit`, INT-5).
  const run = "view" as const;
  switch (id) {
    case "agenda":
      return <AgendaScene soft run={run} className={where === "hero" ? undefined : s.agenda2} />;
    case "semana":
      return <SemanaScene soft run={run} />;
    case "strip-agenda":
      return <StripAgendaScene soft run={run} />;
    case "estados":
      return <AgendaLegend flags={flags} />;
    case "turnero":
      return <TurneroScene run={run} deposit={flags.onlinePayments} />;
    case "turnero-pick":
      return <TurneroPickScene soft className={s.fluid} />;
    case "mail":
      return <MailScene soft run={run} deposit={flags.onlinePayments} className={s.fluid} />;
    case "ficha":
      return <FichaScene soft />;
    case "plan":
      return <PlanScene soft run={run} deposit={flags.onlinePayments} />;
    case "ejercicios":
      return <EjerciciosScene soft run={run} />;
    case "sesion":
      return <SesionScene soft run={run} />;
    case "cobro":
      return <CobroScene soft run={run} />;
    case "cobros-online":
      return <CobrosOnlineScene soft className={s.fluid} />;
    case "caja":
      return <CajaScene soft run={run} />;
    case "caja-corta":
      return <CajaScene soft methods={false} />;
    case "reportes":
      return <ReportesScene soft run={run} />;
    case "portal":
      return <PortalScene shadow={where !== "block"} className={s.portal} />;
  }
}
