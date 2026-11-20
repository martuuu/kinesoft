# GA · Corridas 6 y 7 · brief común (21-nov)

Plan: `~/.claude/plans/necesito-que-asumas-el-nifty-flask.md` (§2, §2b, §2c, §5.3 SIT, §5.9 OFE, §6.1 SET, §6.2 AYU, §5.4
MKT, §9, §9b, §10, §11). Rama `refactor-landing-social-manual` (contiene todo `develop`: CF6, M36→M40). Lo leen todas las
sesiones antes de empezar. Manda sobre el brief de la corrida 5 donde se contradigan.

## Decisiones de Martin del 21-nov para estas corridas

- Corridas 6 y 7 se ejecutan ahora. **M41 y M42 se escriben y se aplican en el Docker local** (timestamp posterior a
  `20261122120000_cf6d_nota_consultorio`); salen a prod en el mismo push que CF6, con su precheck.
- Calidad antes que velocidad: se perdió calidad en la corrida 5 (hero roto que tres verificaciones dieron por bueno).
- Precios: la etapa «lista»/«anual» (`PRICING_STAGE`) pasa a ser un **interruptor de Plataforma › Precios** (OFE).

## Reglas duras (AGENTS.md §4, sin excepciones)

- Nada de git que escriba. No leer ni imprimir `.env`. Nada contra prod. Sin seeds, `migrate reset`, `migrate dev`.
- **Nunca `next build` ni `next dev` en el repo** (Martin tiene su `next dev` en :3000 y comparten `.next`). El build
  aislado lo corre el orquestador.
- Migraciones solo en local: `npx dotenv -e .env.local -- npx prisma migrate deploy` y `npx prisma generate`.
- **Un dueño por archivo.** Lo ajeno va como *handoff* exacto al final del informe. Seriales salvo dueño explícito:
  `app/globals.css`, `next.config.mjs`, `lib/onboarding-logic.ts`, `app/sitemap.ts`, `app/robots.ts`,
  `lib/marketing/routes.ts`, `prisma/schema.prisma`, `lib/tenant-modules.ts`, `lib/path-hints.ts`,
  `tests/unit/ga-load-ratchets.baseline.json`, `tests/unit/cf6d-orphans.test.ts`, `tests/unit/cf6d-feature-map.test.ts`,
  `scripts/guard-tenant-isolation.mjs`, `lib/bookings.ts` (siempre serial).
- **Tests primero** en todo lo que escriba datos: `it.fails("[<ID>] …")` y se da vuelta. Testear el símbolo real.
- Actions: `getActor()` → zod → `where: { tenantId }` a mano → `runWithRls`. Ids de entrada validados contra el tenant.
  Plata en centavos `Int` con `parseARS`/`formatARS`. Fechas con `lib/datetime-ar.ts`. `"use server"` exporta solo async.
- UI: primitivas de `components/ui/`, Drawer con dirty-guard para formularios, `useConfirm`, `useSaveAction`
  (`useLightSave` en superficies livianas, `usePlatformSave` en Plataforma), A4/`busy` en toda acción (ratchet
  `ga-load-ratchets` solo baja), copy rioplatense con voseo, sin jerga, sin claims inventados.
- Nada se borra en duro (BC4): archivar/restaurar.

## Verificación obligatoria de toda sesión con UI (lección del 20-nov)

1. **Chrome real con ventana**: `chromium.launch({ channel: "chrome", headless: false })`, `deviceScaleFactor: 2`,
   1728×960 (pantalla de Martin) y 390×844 (`isMobile`, `hasTouch`). Además **WebKit**. Nunca solo headless.
2. Carga en frío (navegador recién abierto), capturas a 0,7 s y 3 s, rueda abajo y arriba, y cada interacción nueva
   probada con clic por coordenadas (no `page.click`, que scrollea solo) midiendo que el scroll no salte.
3. Comparar contra el prototipo aprobado (`brand-kit/prototipos/…`) en las mismas posiciones.
4. Arnés: copia aislada sin `.env*` en
   `/private/tmp/claude-501/-Users-martinnavarro-Documents-kinesoft/073e1d7d-a6e0-435e-8c86-0e06b3a3c46f/scratchpad/iso/app`
   con `next dev` en http://localhost:3100 (base local de Docker). Después de editar:
   `/private/tmp/claude-501/-Users-martinnavarro-Documents-kinesoft/073e1d7d-a6e0-435e-8c86-0e06b3a3c46f/scratchpad/iso/sync.sh`.
   Scripts Playwright como `_tmp-<sesión>-*.mjs` en la raíz del repo (escribilos con la herramienta de archivos y
   borralos al final con su ruta literal). Capturas en el scratchpad, carpeta de la sesión.
5. Pantallas con sesión: usar el arnés E2E existente (GoTrue falso, `tests/helpers/tenant-factory.ts`) o el login de la
   copia aislada contra la base local; nunca datos reales.
6. El informe lista las rutas de las capturas clave; el orquestador las mira antes de aceptar.

## Cierre de cada sesión

`npx tsc --noEmit` = 0 · tests del área + ratchets (`public-claims`, `public-surface-imports`, `cf6d-orphans`,
`mb2-tier-ratchets`, `design-tokens`, `ga-load-ratchets`, `cf5-save-ratchets`) con `TZ=UTC` · integración afectada
(`npm run test:integration -- <patrón>` y `npm run test:integration:owner -- <patrón>`) si toca datos ·
`npm run guard:isolation` · informe corto en castellano: archivos, tests con ID, handoffs, lo que quedó afuera.

## IDs

Tests `[GA-<BLOQUE>-<sesión><n>]` (ej. `[GA-OFE-K3]`, `[GA-SIT-MIG2]`, `[GA-SET-1-4]`, `[GA-AYU-K2]`,
`[GA-SLUG-UX1]`). Migraciones: **M41** `ga_planes_oferta`, **M42** `ga_sitio_niveles` (incluye el permiso propio de
`/consultorios` y, si cabe aditivo, el origen de ticket `SITE_PRO` — handoff de SEO-1 de la corrida 5).
