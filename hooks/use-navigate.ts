"use client";

/**
 * [GA · LOAD-NAV] El único dueño de `router.push|replace` (relevamiento `.docs/plannings-claude/ga-load0-relevamiento.md`
 * §4.3/§4.4; el ratchet `rawRouterNav` de `tests/unit/ga-load-ratchets.test.ts` cuenta los de afuera).
 *
 *     const { navigate, pending } = useNavigate();
 *     navigate("/agenda?date=" + d);                     // o navigate(href, { replace: true, scroll: false })
 *
 * Qué suma sobre un `router.push` pelado:
 * - **La señal global:** avisa al script de la barra (`window.__kNav.start(href)`, `lib/nav-progress-script.ts`), que se
 *   apaga solo cuando el router escribe la URL nueva. Si devuelve `false` (misma URL) no se espera nada: navega igual.
 *   Sin script montado (`__kNav` ausente: el root, un render test) navega igual ([GA-LOAD-NAV4]).
 * - **`pending` hasta el commit:** el `router.push` va adentro de `startTransition`. El router de Next 14 mete su propio
 *   `startTransition` (`next/dist/client/components/app-router.js`) y React lo entrelaza con el nuestro, así `pending`
 *   sigue en true hasta que se pinta la página nueva (el patrón de `cobros-client.tsx`, `startNav`) ([GA-LOAD-NAV1]).
 *
 * `navigateWith` es lo mismo sin el hook: lo usa `useSaveAction` (opción `navigateTo`) y `useLightSave` adentro de SU
 * transición, así el botón sigue en «Guardando…» hasta que la página nueva se pinta (§4.4).
 *
 * `cancelNav()` apaga la barra (`k:nav-cancel` en `window`): lo llama `useConfirm` al cancelar (hallazgo M4: un link que
 * hace `preventDefault` y espera un confirm dejaba la barra prendida si el usuario cancelaba).
 *
 * Los literales `"k:nav-cancel"` y `__kNav` van escritos acá y NO se importan de `lib/nav-progress-script.ts`: ese
 * módulo arma el string entero del script y metería ~2,5 kB (minificado) en el chunk de cada pantalla (`/agenda` está a 1,6 kB del
 * tope). `[GA-LOAD-NAV3]` compara el literal con `NAV_CANCEL_EVENT`. Con Next 16 (NX) la detección de inicio se cambia
 * acá, sin tocar los usos.
 */
import { useCallback, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { NavTarget } from "@/lib/save-action-core";

export type { NavTarget } from "@/lib/save-action-core";
export type NavRouter = { push(href: string, o?: { scroll?: boolean }): void; replace(href: string, o?: { scroll?: boolean }): void };

type KNav = { start(href: string): boolean };
const kNav = (): KNav | undefined =>
  typeof window === "undefined" ? undefined : (window as unknown as { __kNav?: KNav }).__kNav;

/** Avisa al script y navega. Un fallo del script nunca frena la navegación. */
export function navigateWith(router: NavRouter, to: NavTarget): void {
  const t = typeof to === "string" ? { href: to } : to;
  try {
    kNav()?.start(t.href);
  } catch {
    // La barra es cosmética.
  }
  const o = t.scroll === false ? { scroll: false } : undefined;
  if (t.replace) router.replace(t.href, o);
  else router.push(t.href, o);
}

/** Apaga la barra de navegación (si estaba prendida). No-op sin `window` o sin script. */
export function cancelNav(): void {
  try {
    window.dispatchEvent(new Event("k:nav-cancel"));
  } catch {
    // Sin `window` (server, test): no hay barra que apagar.
  }
}

/**
 * El router, o `null` fuera del App Router (un render test sin `next/navigation` mockeado). Para `useSaveAction`, que se
 * monta en cientos de render tests: con `useRouter()` pelado tiraría «invariant expected app router to be mounted».
 * En la app siempre hay router (no hay `pages/`).
 */
export function useOptionalRouter(): NavRouter | null {
  try {
    return useRouter();
  } catch {
    return null;
  }
}

export function useNavigate(): { navigate(href: string, o?: { replace?: boolean; scroll?: boolean }): void; pending: boolean } {
  const router = useRouter();
  const [pending, start] = useTransition();
  const navigate = useCallback(
    (href: string, o?: { replace?: boolean; scroll?: boolean }) => start(() => navigateWith(router, { ...o, href })),
    [router]
  );
  return { navigate, pending };
}
