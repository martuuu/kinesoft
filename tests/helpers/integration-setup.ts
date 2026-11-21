/**
 * Global mocks for the integration project (vitest.integration.config.ts).
 *
 * Anti-false-green rule (.docs/TESTING.md): mock the EXTERNAL dependency —
 * the cookie/header APIs, the Supabase network call, Next's cache runtime —
 * never the function under test. Server actions from lib/*.ts run for real
 * against Postgres, through `runWithRls` and the real `getActor()`.
 */
import { afterAll, beforeAll, beforeEach, vi } from "vitest";
import { realtimeFake as fakeRegistry } from "./realtime-fake";

// PF-Z: `next start` instala `globalThis.AsyncLocalStorage` antes de cargar nada de Next; acá también, y en el setup
// (no solo en los tests que lo usan). Motivo medido: la suite corre en UN fork (`singleFork`) y Node cachea
// `next/dist/client/components/request-async-storage-instance.js` en su `require` nativo entre archivos. Si otro
// archivo lo cargaba primero sin el global, quedaba la instancia falsa de Next y `requestAsyncStorage.run` tiraba
// «Invariant: AsyncLocalStorage accessed in runtime where it is not available» en actor-memo y pf2-tx-budget
// (12 fallas solo en `test:integration:owner`, cuyo orden de archivos difiere; aislados pasaban).
vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  const g = globalThis as { AsyncLocalStorage?: unknown };
  g.AsyncLocalStorage ??= AsyncLocalStorage;
});

// React's `cache()` only exists in the react-server build that Next bundles;
// the plain `react` package used by vitest doesn't export it. Pass-through:
// every call resolves fresh, which is also what lets a test switch actors.
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, cache: <T extends (...a: never[]) => unknown>(fn: T) => fn };
});

// Next's data cache needs the incremental-cache runtime ("Invariant:
// incrementalCache missing" outside Next). Pass-through + spies so tests can
// assert which paths/tags an action invalidated.
//
// SR-D5I: el pass-through hace que un test NUNCA vea una fuga por clave de
// cache (dos actores con la misma clave y datos distintos): cada llamada
// recalcula. Con `useRealUnstableCache()` el mock guarda en un Map real con la
// clave que arma Next 14.2 (`unstable-cache.js`: `${fn}-${keyParts}-${JSON
// args}`), serializa a JSON como Next (las fechas vuelven string) y
// `revalidateTag` borra las entradas de ese tag. Es OPT-IN: un cache real en
// toda la suite volvería stale las lecturas de los tests que escriben y leen
// sin pasar por una mutación que revalide. `usePassthroughUnstableCache()`
// (o el `afterEach` del test) lo apaga.
//
// SRZ (FX1): además devuelve el registro de los `keyParts` de cada llamada
// (hit o miss), en orden. Motivo: la clave del mock también lleva los args
// serializados y `practitionerId` viaja como arg, así que un test que solo mira
// "cada actor ve su número" sigue verde aunque se borre el scope de los
// `keyParts` (revisión (a) de SR). Con el registro, el test fija el contrato
// "la clave lleva el scope" (`own:<pid>` / `tenant`) sin depender de los args.
const realCache = vi.hoisted(() => ({
  store: null as Map<string, { json: string; tags: string[] }> | null,
  keyParts: [] as string[][],
}));
export function useRealUnstableCache(): { keyParts: ReadonlyArray<readonly string[]> } {
  realCache.store = new Map();
  realCache.keyParts = [];
  return { keyParts: realCache.keyParts };
}
export function usePassthroughUnstableCache(): void {
  realCache.store = null;
  realCache.keyParts = [];
}
export const revalidatePathSpy = vi.fn();
export const revalidateTagSpy = vi.fn();

// GA C6 (gate): desde la corrida 4a (LOAD, `663ca603`) las páginas server que renderizan estas suites montan
// `SubmitButton` (`useFormStatus` de react-dom: existe en el React canary que trae Next, no en el react-dom 18 de
// node_modules) y `NavForm` (`useRouter` pelado, que tira «app router to be mounted» fuera de Next). Los render tests
// de unit ya los mockean; acá faltaban y 9 tests de página fallaban (cf6-leg-gate, lg-g, lg-s, portal-invite,
// cf2-caja-page). Se mockea solo lo que falta: el resto de cada módulo es el real.
vi.mock("react-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-dom") & { useFormStatus?: unknown }>();
  return {
    ...actual,
    useFormStatus: actual.useFormStatus ?? (() => ({ pending: false, data: null, method: null, action: null })),
  };
});
vi.mock("next/navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/navigation")>();
  const noop = () => {};
  return {
    ...actual,
    useRouter: () => ({ push: noop, replace: noop, refresh: noop, back: noop, forward: noop, prefetch: noop }),
  };
});

vi.mock("next/cache", () => ({
  unstable_cache:
    <T extends (...a: never[]) => unknown>(
      fn: T,
      keyParts?: string[],
      opts?: { tags?: string[]; revalidate?: number | false }
    ) =>
    (...args: Parameters<T>) => {
      const store = realCache.store;
      if (!store) return fn(...args);
      realCache.keyParts.push([...(keyParts ?? [])]);
      const key = `${fn.toString()}-${Array.isArray(keyParts) && keyParts.join(",")}-${JSON.stringify(args)}`;
      const hit = store.get(key);
      if (hit) return Promise.resolve(JSON.parse(hit.json));
      return Promise.resolve(fn(...args)).then((v) => {
        store.set(key, { json: JSON.stringify(v), tags: opts?.tags ?? [] });
        return JSON.parse(JSON.stringify(v));
      });
    },
  revalidatePath: (...args: unknown[]) => revalidatePathSpy(...args),
  revalidateTag: (...args: unknown[]) => {
    const store = realCache.store;
    if (store) for (const [k, e] of store) if (e.tags.includes(String(args[0]))) store.delete(k);
    return revalidateTagSpy(...args);
  },
  unstable_noStore: () => {},
}));

vi.mock("next/headers", () => {
  const jar = new Map<string, string>();
  return {
    cookies: () => ({
      get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
      getAll: () => [...jar.entries()].map(([name, value]) => ({ name, value })),
      set: (name: string, value: string) => void jar.set(name, value),
      delete: (name: string) => void jar.delete(name),
      has: (name: string) => jar.has(name),
    }),
    headers: () => new Headers({ "x-request-id": "integration-test", "user-agent": "vitest" }),
  };
});

// The Supabase session: returns whichever user tests/helpers/actor.ts set.
vi.mock("@/lib/supabase/server", async () => {
  const { currentTestUser } = await import("./actor");
  return {
    getSupabaseServerClient: () => ({
      auth: {
        getUser: async () => ({ data: { user: currentTestUser() }, error: null }),
      },
    }),
  };
});

// SAFETY: the local `.env` may carry the service-role key of a REAL Supabase
// project (Prisma loads it into process.env). An integration test calling an
// invite/storage action must never send a real email or touch real Storage.
// `null` is the documented "not configured" contract (callers skip/degrade);
// tests that need the admin client mock it explicitly.
vi.mock("@/lib/supabase/admin", () => ({ getSupabaseAdminClient: () => null }));

// SV04a · SAFETY (misma razón que el admin de arriba): `.env.local` puede traer
// la service key y la URL de un proyecto Supabase REAL, y `afterBookingsCommitted`
// publica después de cada commit. Ningún test de integración ni de perf (este
// setup es el de los dos configs) puede hacer un POST real a Broadcast: el
// publisher se reemplaza por el fake de registro a mano. El default
// `REALTIME_DRIVER=off` de `lib/env.ts` es la segunda defensa, no la primera.
// Se mantiene el resto del módulo real (tipos/constantes) y se pisan SOLO las
// dos funciones que llama el hook. Los tests afirman con `realtimeFake.calls`
// (SV08: una llamada por action, refs exactos, post-commit vía `onCall`).
vi.mock("@/lib/realtime-publisher-internal", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/realtime-publisher-internal")>();
  const { realtimePublisherFake } = await import("./realtime-fake");
  return {
    ...actual,
    publishBookingChanges: realtimePublisherFake.publishBookingChanges,
    publishAvailability: realtimePublisherFake.publishAvailability,
  };
});

// Re-export (no `export { x }` de un binding importado: vitest reescribe los
// imports del setup por los `vi.mock` hoisteados y el binding quedaba sin definir).
export { realtimeFake } from "./realtime-fake";

// Cada test arranca con el registro vacío y sin fallos/latencia inyectados.
beforeEach(() => fakeRegistry.reset());

// ZG (23-oct): cada archivo arranca y termina con el MISMO process.env. Con `singleFork` todos los archivos comparten
// el proceso, y `vi.stubEnv` guarda el valor «original» la primera vez que se stubbea una clave: si un test hacía
// `vi.stubEnv("WHATSAPP_MODE", "off")` con el Meta falso instalado (que pone `fake` a mano), el original quedaba en
// `fake` y el `vi.unstubAllEnvs()` de OTRO archivo lo resucitaba. Así `mps-3a` corría con WhatsApp prendido y los
// archivos siguientes veían +1 sentencia en `createBooking` y la cuenta de WhatsApp en el caché del directorio.
// Este hook corre al final del archivo (los `after*` van en orden inverso), después de los `uninstall()` propios.
let envAtFileStart: Record<string, string | undefined> = {};
beforeAll(() => {
  envAtFileStart = { ...process.env };
});
afterAll(() => {
  vi.unstubAllEnvs();
  for (const k of Object.keys(process.env)) if (!(k in envAtFileStart)) delete process.env[k];
  Object.assign(process.env, envAtFileStart);
});
