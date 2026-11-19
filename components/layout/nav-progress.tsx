/**
 * [GA · LOAD-K] Barra de navegación que se va llenando (relevamiento LOAD-0 §4.3 con la enmienda de Martin del 19-nov:
 * solo la barra, sin la pastilla A4 que aparecía a partir de 1 s). Server component, 0 JS en los chunks.
 *
 * - Una línea de 3 px arriba (sky 700 con el punto lima en la punta, `sistema.html` §08), oculta salvo con
 *   `html[data-nav="loading"]`. El CSS (`.k-navprog*` en `app/globals.css`) la hace entrar a los 100 ms y avanzar
 *   rápido hasta ~86 %; con reduce motion queda llena y quieta, y la región viva se ve con «Cargando…».
 * - Monta también el script en línea (`lib/nav-progress-script.ts`) que prende y apaga el atributo: van juntos para que
 *   un layout no pueda montar uno sin el otro. El script es idempotente (`window.__kNav`): dos montajes no duplican.
 * - La región viva NO está acá: la crea el script fuera del árbol de React (ver el porqué en el script).
 *
 * Se monta en los layouts de grupo, una vez, nunca en el root (C-F3.1). Lo hace LOAD-MNT.
 */
import { NAV_PROGRESS_SCRIPT } from "@/lib/nav-progress-script";

export function NavProgress() {
  return (
    <>
      <div className="k-navprog" aria-hidden="true">
        <span className="k-navprog-bar" />
      </div>
      <script dangerouslySetInnerHTML={{ __html: NAV_PROGRESS_SCRIPT }} />
    </>
  );
}
