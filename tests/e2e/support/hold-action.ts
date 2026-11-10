import type { Page, Request, Route } from "@playwright/test";

/**
 * CF5-A (§32, diseño UX §5 E2E) · retiene el POST de una server action para poder afirmar el estado «guardando».
 *
 * Por qué: en local la action responde en ~50 ms y el «Guardando…» / `aria-busy` dura menos que un `expect` de
 * Playwright; un test que lo afirma sin retener pasa o falla según la máquina. Con esto el spec hace clic, afirma el
 * estado busy (y que el segundo clic no manda otro POST), y recién ahí suelta el request.
 *
 * Next 14.2 manda la server action como `POST` a la URL de la página con el header `Next-Action: <id>` (lo pone
 * `server-action-reducer.js`). Se retiene SOLO el primero que matchea; los siguientes pasan (o, si `countExtra`, se
 * cuentan para afirmar que el doble clic no salió).
 *
 *     const held = await holdNextAction(page);
 *     await page.getByRole("button", { name: "Guardar" }).click();
 *     await held.seen;                                   // el POST salió y quedó retenido
 *     await expect(page.getByRole("button", { name: "Guardando…" })).toHaveAttribute("aria-busy", "true");
 *     await held.release();                              // o held.failNetwork() para el caso sin red (CF5-E4)
 *     await held.dispose();
 *
 * `failNetwork()` aborta con `internetdisconnected`: en el navegador el fetch de la action tira `TypeError: Failed to
 * fetch` (o «Load failed» en WebKit), que es lo que clasifica `classifyThrown` como red.
 */
export type HeldAction = {
  /** Se resuelve con el request retenido apenas sale. */
  seen: Promise<Request>;
  /** Cuántos POST de action llegaron DESPUÉS del retenido mientras estaba retenido (doble clic). */
  extraWhileHeld(): number;
  release(): Promise<void>;
  failNetwork(): Promise<void>;
  dispose(): Promise<void>;
};

export type HoldOptions = {
  /** Filtro extra (p. ej. por URL de la página o por el id de la action). Default: cualquier server action. */
  match?: (req: Request) => boolean;
};

export function isServerActionRequest(req: Request): boolean {
  return req.method() === "POST" && typeof req.headers()["next-action"] === "string";
}

export async function holdNextAction(page: Page, opts: HoldOptions = {}): Promise<HeldAction> {
  let held: Route | null = null;
  let done = false;
  let extra = 0;
  let resolveSeen!: (r: Request) => void;
  const seen = new Promise<Request>((r) => (resolveSeen = r));

  const handler = async (route: Route, req: Request) => {
    if (!isServerActionRequest(req) || (opts.match && !opts.match(req))) return route.fallback();
    if (held || done) {
      if (held && !done) extra++;
      return route.fallback();
    }
    held = route;
    resolveSeen(req);
  };
  await page.route("**/*", handler);

  const settle = async (how: "continue" | "abort") => {
    if (done) return;
    const r = await seen.then(() => held!);
    done = true;
    if (how === "continue") await r.fallback();
    else await r.abort("internetdisconnected");
  };

  return {
    seen,
    extraWhileHeld: () => extra,
    release: () => settle("continue"),
    failNetwork: () => settle("abort"),
    dispose: async () => {
      if (held && !done) await settle("continue");
      await page.unroute("**/*", handler);
    },
  };
}
