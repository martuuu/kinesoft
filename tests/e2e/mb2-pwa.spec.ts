import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, expect, test } from "@playwright/test";
import { E2E_BASE_URL, E2E_STATE_DIR } from "./support/e2e-constants.mjs";

/**
 * MB2-E2E (§33 §6, «PWA con `launchPersistentContext`») · el staff puede instalar la app: Chrome no reporta errores de
 * instalabilidad, el manifest se parsea sin errores y el service worker precachea SOLO la página offline y el ícono
 * (`public/sw.js`, PRECACHE: nada de datos de pacientes en CacheStorage).
 *
 * Por qué un contexto persistente y no el `context` de siempre: los contextos de Playwright son incógnito y Chrome
 * nunca considera instalable una página en incógnito (`in-incognito`), así que `getInstallabilityErrors` daría un
 * error que no existe en el navegador del usuario. El perfil temporal se borra al terminar.
 *
 * Sin `@390/@tablet/@desk`: corre una vez, en el proyecto `chromium`, con la sesión del owner del fixture global
 * (`owner.json`, solo lectura).
 */

test("[MB2-E2E-W1] PWA: instalable, manifest sin errores y CacheStorage solo con offline.html + ícono", async () => {
  test.setTimeout(90_000);
  const dir = mkdtempSync(join(tmpdir(), "kinesoft-mb2-pwa-"));
  const ctx = await chromium.launchPersistentContext(dir, {
    // `channel: "chromium"` = el Chrome completo en modo headless nuevo. El headless-shell de Playwright no evalúa la
    // instalabilidad (devuelve [] para cualquier página: lo mostró el control negativo de abajo).
    channel: "chromium",
    baseURL: E2E_BASE_URL,
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
    viewport: { width: 1366, height: 768 },
  });
  try {
    const state = JSON.parse(readFileSync(resolve(E2E_STATE_DIR, "owner.json"), "utf8")) as { cookies: Parameters<typeof ctx.addCookies>[0] };
    await ctx.addCookies(state.cookies);
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    await page.goto("/dashboard", { waitUntil: "load" });
    expect(new URL(page.url()).pathname).toBe("/dashboard");

    // El SW se registra en el cliente (`sw-register`): se espera a que esté activo y controlando la página.
    const swReady = await page.evaluate(async () => {
      if (!("serviceWorker" in navigator)) return "sin-api";
      const reg = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<null>((r) => setTimeout(() => r(null), 20_000)),
      ]);
      return reg?.active ? reg.active.scriptURL : "sin-sw";
    });
    expect(swReady).toMatch(/\/sw\.js/);

    const cdp = await ctx.newCDPSession(page);
    const manifest = (await cdp.send("Page.getAppManifest")) as { url: string; errors: { message: string; critical: number }[]; data?: string };
    expect(manifest.url).toMatch(/\/manifest\.webmanifest$/);
    expect(manifest.errors, JSON.stringify(manifest.errors)).toEqual([]);

    // La instalabilidad se calcula con el SW controlando: se reintenta unos segundos (Chrome la evalúa en diferido).
    let installabilityErrors: { errorId: string }[] = [];
    await expect
      .poll(
        async () => {
          installabilityErrors = ((await cdp.send("Page.getInstallabilityErrors")) as { installabilityErrors: { errorId: string }[] }).installabilityErrors;
          return installabilityErrors.map((e) => e.errorId);
        },
        { timeout: 20_000 }
      )
      .toEqual([]);

    const cached = await page.evaluate(async () => {
      const out: string[] = [];
      for (const k of await caches.keys()) {
        const c = await caches.open(k);
        for (const r of await c.keys()) {
          const u = new URL(r.url);
          out.push(u.pathname + u.search);
        }
      }
      return out.sort();
    });
    expect(cached).toEqual(["/icons/icon-192.png?v=2", "/offline.html"]);

    // Control negativo (anti-false-green): la página offline no enlaza el manifest y Chrome TIENE que decir que no es
    // instalable. Si esto diera [] también, el `[]` de arriba no probaría nada (headless que no evalúa instalabilidad).
    await page.goto("/offline.html", { waitUntil: "load" });
    const negative = ((await cdp.send("Page.getInstallabilityErrors")) as { installabilityErrors: { errorId: string }[] }).installabilityErrors;
    expect(negative.map((e) => e.errorId)).toContain("no-manifest");
  } finally {
    await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
