import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { env } from "@/lib/env";
import { clientIp } from "@/lib/client-ip";
import { getExerciseLinkView } from "@/lib/public-exercise-link-internal";
import { ExerciseLinkView } from "@/components/exercise-link/view";
import { exerciseLinkMetadata } from "@/components/exercise-link/view-logic";

/**
 * F1 EJ-UL · `/e/<code>`: el link corto de un ejercicio que el consultorio le compartió al paciente (§A.4, C-EJ6,
 * C-EJ7, C-EJ8, C-EJ10). Solo lectura, sin login: lo abre el paciente desde WhatsApp, cualquiera a quien se lo reenvíen
 * y el crawler de la vista previa.
 *
 * Vive en `app/(booking)/` a propósito, como `/pagar/[token]`: lo cubre el guard de superficies públicas (sin framer,
 * `lib/motion*`, Drawer, Modal ni Toast) y cae en el grupo de bundle `public` (≤ 120 kB, `/^\/e\//`).
 *
 * - **Una lectura por request.** `getExerciseLinkView` es `React.cache`: `generateMetadata` y la página lo llaman con
 *   los MISMOS dos strings (`params.code`, `clientIp(headers())`) → una query, un juego de firmas (600 s) y un solo
 *   cupo del rate limit de 60/min/IP. La imagen OG es otro request (`opengraph-image.tsx`) y comparte ese cupo.
 * - **Sin oráculo.** `null` cubre todo lo negativo (desconocido, mal formado, revocado, archivado, sin módulo,
 *   suspendido, rate limit) → `notFound()` → el 404 único de `not-found.tsx`. La metadata con `null` también es una
 *   sola (sin nombres).
 * - **El GET nunca escribe** (el resolver solo lee; el rate limit no toca la base).
 * - `noindex, nofollow` en la metadata (C-EJ6). El header `X-Robots-Tag` no se puede poner desde un server component:
 *   lo suma `next.config.mjs` para `/e/:code*` (handoff de EJ-UL al integrador). Sin `Disallow` en robots: el crawler
 *   de la vista previa tiene que poder leer la página.
 * - `force-dynamic` + `revalidate = 0` + `fetchCache = force-no-store`: el compartido se revoca o el link se regenera
 *   y la página no puede quedar en ningún caché (Next manda `Cache-Control: private, no-cache, no-store, max-age=0,
 *   must-revalidate` en las rutas dinámicas: incluye el `private, no-store` de C-EJ6).
 * - Nunca se loguea el código (ni acá ni en el resolver).
 */
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";

type Props = { params: { code: string } };

/** Mismos argumentos en las dos llamadas: es lo que hace que `React.cache` lea una sola vez. */
const load = (code: string) => getExerciseLinkView(code, clientIp(headers()));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return exerciseLinkMetadata(await load(params.code), env.NEXT_PUBLIC_APP_URL);
}

export default async function ExerciseLinkPage({ params }: Props) {
  const view = await load(params.code);
  if (!view) notFound();
  return <ExerciseLinkView view={view} />;
}
