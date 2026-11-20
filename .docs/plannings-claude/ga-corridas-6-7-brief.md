# GA · Corridas 6 y 7 · brief común (21-nov)

Plan: `~/.claude/plans/necesito-que-asumas-el-nifty-flask.md` (§2, §2b, §2c, §5.3 SIT, §5.9 OFE, §6.1 SET, §6.2 AYU, §5.4
MKT, §9, §9b, §10, §11). Rama `refactor-landing-social-manual` (contiene todo `develop`: CF6, M36→M40). Lo leen todas las
sesiones antes de empezar. Manda sobre el brief de la corrida 5 donde se contradigan.

## Decisiones de Martin del 21-nov para estas corridas

- Corridas 6 y 7 se ejecutan ahora. **M41 y M42 se escriben y se aplican en el Docker local** (timestamp posterior a
  `20261122120000_cf6d_nota_consultorio`); salen a prod en el mismo push que CF6, con su precheck.
- Calidad antes que velocidad: se perdió calidad en la corrida 5 (hero roto que tres verificaciones dieron por bueno).
- Precios: la etapa «lista»/«anual» (`PRICING_STAGE`) pasa a ser un **interruptor de Plataforma › Precios** (OFE).

## Recortes de Martin del 21-nov (mandan sobre `wip-20/ga-c6-design.md`, `ga-set-design.md` y `ga-ayu-design.md`)

- **AYU (manual y ayuda) diferido** entero: lo hace Martin aparte (Sonnet). Ninguna sesión de estas corridas escribe
  artículos, capturas ni `lib/ayuda/`.
- **Diferidos de SIT:** los demos y la vista previa con link privado (`/v/<token>`, SIT-TOK, SIT-PV, `previewNonce`
  queda en el SQL sin uso) y los tres estilos del Sitio. **Se construye un solo estilo de Sitio: «Precisa» (B)**,
  que es el default del diseño; el CHECK de `template` admite los tres para cuando se sumen. Base va con sus dos
  variantes (centrada y partida).
- **Sin revisor ni integrador por ola.** Cada ola cierra con un chequeo liviano del orquestador (tsc, tests del área,
  ratchets, aplicar handoffs). Un solo revisor completo sobre el diff entero al final de cada corrida, más un fixer.
- **Modelo:** Opus 5.5 en medium por defecto; Opus en high solo en migraciones, plata y seguridad (CLAUDE.md). Sesiones
  más grandes (se fusionan las del diseño) con el techo de ~50-60 tool calls.
- **Prueba gratis de 1 mes: 30 días** (reemplaza los 14 de la decisión 3). Default en código (`PLAN_DEFAULTS`) en 30 para
  Individual, Consultorio y Clínica; en prod Martin lo confirma desde Plataforma › Precios después del deploy.
- **Descuento por pagar el año: 15 %** (antes 10 %): `OFFER_DEFAULTS.annualDiscountPct = 15` y el DEFAULT de M41. Consultorio
  y Clínica siguen con `trialDays: 0` en el código hasta BIL (con 30, toda alta desde Plataforma nacería en prueba sin cobro
  que la cierre); Individual ya está en 30.
- **Cierre de sesiones instantáneo** al cambiar la contraseña o el email (reemplaza la ventana de 1 h de C-SET19):
  migración **M42b** `ga_sesiones_revocadas` (`UserProfile.sessionsValidAfter TIMESTAMPTZ NULL`), que viaja en la W0 de
  la corrida 6 junto a M41 y M42. Todo token con `iat` anterior se rechaza en el servidor; la sesión actual se renueva
  después de estampar.
- Defaults de los diseños: todos aprobados por Martin (interruptor de etapa apagado, Sitio comprado se mantiene salvo
  suspendido o baja, `/consultorios` visible desde el día 1 e indexado con ≥ 3, «Suscripción», buscador «¿Dónde
  cambio…?», cambio de email con sesión iniciada sujeto a S20..S28).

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
   con `next dev` en http://localhost:3200 (base local de Docker; **:3100 es de otro proyecto de Martin, no usarlo**). Después de editar:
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
