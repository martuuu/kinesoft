import { DEMO_CLINIC } from "@/lib/demo-data";
import { marketingRoute } from "@/lib/marketing/routes";
import { SEDE_COPY, clinicMonogram } from "@/components/sede/sede-copy";
import { SCENE_STORY } from "./turnero.data";

/**
 * GA WEB-1c · Escenas III · lo propio del sitio del consultorio (`/<slug>`) en el nivel **Base** del plan «GA» (SIT,
 * `ga-sit-design.md`: «el logo, el nombre, la frase y los accesos para sacar turno e ingresar»). Datos del elenco
 * (`DEMO_CLINIC`); el dominio es el de ejemplo de las escenas (`SCENE_STORY.siteHost`).
 *
 * Anclas al producto:
 *  - «Sacar turno» es `SEDE_COPY.book` y el monograma, `clinicMonogram`: los de la sede real (`components/sede/`);
 *  - «Ingresar» todavía no está en la sede (lo suma SIT; adónde lleva es D-SIT-5): el rótulo es el mismo que el de la
 *    entrada `/login` de las rutas públicas (`marketingRoute`), así que si se renombra, cambia acá también.
 */
export function siteSceneView() {
  return {
    url: `${SCENE_STORY.siteHost}/${DEMO_CLINIC.slug}`,
    monogram: clinicMonogram(DEMO_CLINIC.name),
    name: DEMO_CLINIC.name,
    tagline: DEMO_CLINIC.tagline,
    book: SEDE_COPY.book,
    login: marketingRoute("/login").label,
  };
}
