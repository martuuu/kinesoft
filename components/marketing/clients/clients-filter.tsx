"use client";
import { useEffect } from "react";

/**
 * GA · SIT-WEB (corrida 6, W2b; §4.10 del diseño, C-SIT17/C-SIT20) · Isla del buscador de `/consultorios`.
 *
 * No pinta nada: filtra lo que el server ya renderizó (`clients-page.tsx`). Sin JS la lista se ve entera y la barra no
 * aparece (lleva `hidden` en el HTML; la isla se lo saca al montar). Tope ≤ 0,5 kB gz (`[GA-SIT-WEB4]`): por eso no
 * importa `filterShowcase` de `lib/clinic-showcase-logic.ts` (ese módulo arma schemas de zod al cargarse y arrastraría
 * zod al bundle). El texto de cada fila viene ya normalizado del server (`data-q`, `normalizeShowcaseQuery`); acá se
 * normaliza solo lo que se escribe, con la misma regla (sin acentos, minúsculas, espacios simples). El filtro por tipo
 * compara `data-l` exacto, como `filterShowcase`.
 *
 * El contador solo aparece como resultado de una búsqueda (D-SIT-31): con la barra vacía no hay cifra en la página.
 */
export function ClientsFilter() {
  useEffect(() => {
    const d = document;
    const q = d.getElementById("cs-q") as HTMLInputElement | null;
    // La barra, el contador y el aviso los pinta el server junto con el campo: si está el campo, están los tres.
    if (!q) return;
    const bar = d.getElementById("cs-bar") as HTMLElement;
    const n = d.getElementById("cs-n") as HTMLElement;
    const empty = d.getElementById("cs-empty") as HTMLElement;
    const rows = [...d.querySelectorAll<HTMLElement>("#cs-list>li")];
    const fs = [...d.querySelectorAll<HTMLButtonElement>("[data-cs-f]")];
    let f = "";
    const run = () => {
      const t = q.value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
      let c = 0;
      for (const r of rows) {
        const ok = (!f || r.dataset.l === f) && (!t || (r.dataset.q ?? "").includes(t));
        r.hidden = !ok;
        if (ok) c++;
      }
      empty.hidden = c > 0;
      n.textContent = t || f ? (c === 1 ? "1 consultorio" : `${c} consultorios`) : "";
    };
    // `on*` y no `addEventListener`: asignar es idempotente (el doble efecto de StrictMode no duplica nada) y no hace
    // falta limpiar (los nodos son del server y se van con la página). Ahorra los bytes del tope de 0,5 kB.
    q.oninput = run;
    for (const b of fs)
      b.onclick = () => {
        f = b.dataset.csF ?? "";
        for (const x of fs) x.setAttribute("aria-pressed", String(x === b));
        run();
      };
    bar.hidden = false;
    // El navegador puede restaurar lo escrito al volver atrás: se aplica de entrada.
    run();
  }, []);
  return null;
}
