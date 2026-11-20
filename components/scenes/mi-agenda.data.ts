import { DAYS } from "@/components/agenda/agenda-utils";
import { MI_AGENDA_COPY } from "@/components/configuracion/panels/mi-agenda-logic";
import { practitionerInitials } from "@/lib/agenda-layout";
import { DEMO_BOOKINGS, DEMO_JULIA_HOURS, DEMO_PRACTITIONERS, DEMO_SERVICES } from "@/lib/demo-data";
import { CONFIG_TAB_LABEL } from "@/lib/path-hints";

/**
 * GA WEB-1c · Escenas III · lo propio de «Mi agenda», armado con el elenco único: lo que la Lic. Julia Paredes
 * configura de SU agenda. Datos ficticios (D-GA-8).
 *
 * Qué es «Mi agenda» en el producto: la pestaña personal de Configuración (`?tab=mi-agenda`, CF2) donde cada
 * profesional pone sus días y horarios, sus servicios y precios y cómo aparece en el turnero. NO es una vista del día:
 * el diseño (`miAgenda()` de `scenes.mjs`) dibujaba la lista de turnos del día con ese título, y eso en la app es la
 * Agenda filtrada (la escena `strip-agenda`). Acá va lo que la app llama así.
 *
 * Anclas al producto: el nombre de la pestaña es `CONFIG_TAB_LABEL`; las secciones y el interruptor del precio son
 * `MI_AGENDA_COPY` (el copy del panel real); los días, `DAYS` de la agenda.
 */

const JULIA = "demo-pr-julia";

export function miAgendaSceneView() {
  const pro = DEMO_PRACTITIONERS.find((p) => p.id === JULIA);
  if (!pro) throw new Error("demo-data: falta la profesional de Mi agenda");
  // Sus servicios: los que atiende en la semana de la demo, en el orden del catálogo.
  const own = new Set(DEMO_BOOKINGS.filter((b) => b.practitionerId === JULIA).map((b) => b.serviceId));
  return {
    tab: CONFIG_TAB_LABEL["mi-agenda"],
    pro: { name: pro.name, initials: practitionerInitials(pro.name), color: pro.color },
    weekTitle: MI_AGENDA_COPY.sectionWeek,
    // INT-5 (corrida 5): desde y hasta van en dos renglones (`from` / `until`). En uno («08:00 – 13:00») cada chip medía
    // ~62u y cinco no entraban en la tarjeta de 320u: la fila de días desbordaba la escena a su ancho natural.
    week: DEMO_JULIA_HOURS.map((h) => ({ day: DAYS[h.weekday], from: h.from, until: `– ${h.to}` })),
    servicesTitle: MI_AGENDA_COPY.sectionServices,
    services: DEMO_SERVICES.filter((sv) => own.has(sv.id)).map((sv) => ({
      id: sv.id,
      name: sv.name,
      durationMin: sv.durationMin,
      priceCents: sv.priceCents,
      color: sv.color,
    })),
    turneroTitle: MI_AGENDA_COPY.cardTurnero,
    priceSwitch: MI_AGENDA_COPY.priceLabel,
    priceHint: MI_AGENDA_COPY.priceHintOn,
  };
}
