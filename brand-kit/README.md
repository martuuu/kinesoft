# brand-kit · Kit de marca y redes de Consultorio Online

Material de marca, prototipos de diseño y piezas para redes (plan «GA», §5.1 LAB y §5.4 MKT). **No forma parte de la
app ni del deploy**: tiene su propio `package.json` y la app nunca importa nada de acá.

## Por dónde empezar

- **Para armar una pieza:** [`guidelines/BRAND.md`](guidelines/BRAND.md) (logo, color, tipografía, patrones, movimiento,
  tono y recaudos de precios).
- **Para publicar en Instagram:** [`guidelines/SOCIAL.md`](guidelines/SOCIAL.md) (grilla de 9, posteos, reels,
  calendario, bio y cómo usar el kit con Canva y CapCut).
- **Para los videos (reels y promos):** [`video/README.md`](video/README.md): qué hay, cómo se exportan y cómo sumarles
  música.
- **Para mirar y elegir:** `prototipos/galeria.html` abre todos los prototipos.

## El kit base (MKT-1)

| Carpeta | Qué hay | Cómo se regenera |
|---|---|---|
| `logo/` | **Logo maestro (Sello C).** `svg/`: 11 SVG — isotipo (color, sobre Sky, monocromo, negativo), lockup (color, sobre Navy, sobre Sky, monocromo, negativo), avatar de Instagram y favicon de referencia. `png/`: 32 PNG con transparencia — cada isotipo y cada lockup en 512, 1024 y 2048 px, el avatar en 1080 y el favicon en 16, 32, 48 y 180. | `node brand-kit/logo/build.mjs` |
| `logo-motion/` | **Las siete animaciones oficiales** (A1, A2, A4, A5, A6, C1, C2) en 13 SVG animados autocontenidos, con `index.html` para verlas. `render.mjs` las exporta a cuadros PNG con transparencia y, si hay ffmpeg, a WebM y MP4. Detalle en su [`README.md`](logo-motion/README.md). | `node brand-kit/logo-motion/build.mjs` · `node brand-kit/logo-motion/render.mjs` |
| `tokens/` | **Colores, tipografía, radios y movimiento** exportados de `app/globals.css`: `tokens.json`, `tokens.css` y la paleta para Canva (`paleta-canva.md` con los HEX, y la misma en SVG y PNG). | `node brand-kit/tokens/build.mjs` |
| `backgrounds/` | **Fondos estáticos en PNG**: los cuatro patrones aprobados (Ondas, Trama, Bruma, Cadena) en Sky, Navy y App claro, a 1080 × 1350, 1080 × 1920 y 1920 × 1080 (36 archivos) y `muestra.jpg`. Los PNG no están en git (pesan ~47 MB): ver su [`README.md`](backgrounds/README.md). | `node brand-kit/backgrounds/build.mjs` |
| `guidelines/` | `BRAND.md` (guía de marca) · `SOCIAL.md` (plan de redes con la identidad final) · `investigacion-redes.md` (MKT-0: investigación, normas y el brief original de las 18 piezas). | A mano |
| `video/` | **Los videos cortos (MKT-2, MKT-3):** 3 reels de 26 a 28 s, 4 promos de 16 s y 3 versiones 4:5 para el feed, cada uno como una composición HTML con una línea de tiempo determinística (`seek(ms)`), más sus cortes para la música en `cortes/` y `render.mjs`, que los pasa a MP4 (con ffmpeg o, en macOS sin ffmpeg, con el codificador del sistema). Detalle y guía de música en su [`README.md`](video/README.md). | `node brand-kit/video/_fuente/build.mjs` · `node brand-kit/video/render.mjs` |
| `out/` | Lo renderizado que no se versiona: las secuencias de cuadros de `logo-motion/` y las hojas y los MP4 de `video/` (y sus cuadros, si se piden: un reel en PNG pesa 1 GB o más). Ignorado por git. | Los scripts de arriba |

Los scripts se corren **desde la raíz del repo**: usan el Playwright que ya está instalado ahí, sin sumar dependencias.
También están como scripts de este `package.json` (`logo`, `motion`, `motion:render`, `tokens`, `fondos`, `redes`, `video`,
`video:render`).

Orden si se regenera todo: `logo` → `motion` → `tokens` → `fondos` → `redes` → `video` (las animaciones leen el nombre
trazado de `logo/svg/lockup-color.svg`; los videos incrustan A5, A6 y C2 de `logo-motion/` y las escenas de LAB-4).

## Prototipos

| Carpeta | Qué es |
|---|---|
| `prototipos/lab-1-logo/` | LAB-1 · marca en movimiento: galería (`index.html`) con las animaciones del logo y de las evoluciones a monograma CO, 28 SVG estáticos en `assets/` y las fuentes que arman la galería en `_fuente/`. Elegido: el Sello C. |
| `prototipos/lab-2-patrones/` | LAB-2 · patrones y fondos: galería en movimiento (`index.html`, que además es la **fuente** de todos los patrones: objeto `LAB2`), los SVG exportados en `assets/` y `NOTAS.md`. La Bruma va sin el punto lima sólido desde MKT-1. |
| `prototipos/lab-3-landing/` | LAB-3 · tres direcciones de landing (`direccion-a.html` sobria, `direccion-b.html` audaz, `direccion-c.html` libre) con su portada comparativa y `NOTAS.md`. Elegida: B. |
| `prototipos/lab-4-sistema/` | LAB-4 · **el sistema visual aprobado** (`sistema.html`), la home v2 (`landing-home.html`) y las páginas secundarias (`landing-paginas.html`), con sus fuentes en `_fuente/` (`kit.css`, patrones y escenas, que también usa el prototipo de redes). |
| `prototipos/mkt-1-redes/` | MKT-1 · **la grilla de 9 (dos variantes) y los 6 posteos** en un HTML. `NOTAS.md`, `_fuente/build.mjs` (arma el HTML) y `_fuente/export.mjs` (los PNG finales). |
| `prototipos/mkt-2-videos/` | MKT-2 · **los diez videos reproduciéndose en loop**, a tamaño de celular, con pausa, barra y zona segura, para aprobar antes de exportar. Lo genera `video/_fuente/build.mjs`; cada marco carga su composición de `video/`. |
| `prototipos/set-0-configuracion/` | SET-0 · prototipo de la Configuración ordenada (un solo `index.html`). |
| `prototipos/ayu-0-ayuda/` | AYU-0 · prototipos de la ayuda: portada de `/ayuda`, artículo, página por rol, ayuda del paciente y la ayuda dentro de la app. |
| `prototipos/bil-0-planes/` | BIL-0 · prototipos de planes y pago: «Plan y uso», elegir plan, pagar, facturación y avisos. |
| `prototipos/sit-0-sitio/` | SIT-0 · el sitio del consultorio: Base y tres estilos (`sitio-a.html`, `sitio-b.html`, `sitio-c.html`), con el editor de Configuración. |

Cada prototipo es un HTML autocontenido: se abre con doble clic y solo sale a internet por las tipografías (y GSAP en
la dirección B de LAB-3). Son material para elegir, **no código de producción**: lo que se elige se reconstruye en la app
con sus propias reglas (tokens de `app/globals.css`, presupuesto de bundle, superficies públicas sin framer).

## Lo que viene

- **Hecho en MKT-2 (19-nov):** los videos de `video/` (los tres reels, cuatro promos y tres versiones para el feed),
  compuestos en HTML con lo que ya había, sin Remotion.
- **Hecho en MKT-3 (20-nov):** los diez MP4 en `out/video/` (H.264 con el codificador de macOS, sin instalar nada),
  aire al principio y al final para la música, promos de 16 s, prueba de **30 días** y **15 %** pagando el año.
- **Hecho en MKT-4 (25-nov):** copy final de redes (sin montos ni %, 30 días sin tarjeta, turnero integrado al sitio,
  oferta hasta el 31-03-2027), `npm run redes:png` (las 39 piezas a PNG de 1080 × 1350 en `out/redes/`), A6 sin la
  dirección web, y el test `tests/unit/ga-mkt-brand-kit-no-prices.test.ts` en la raíz.
- **Cómo se publica todo:** [`ENTREGA.md`](ENTREGA.md) (exportar, Canva, CapCut, música, orden de publicación).
- **Para otros productos (Traze, track SC):** [`INDICE-CONTEXTO.md`](INDICE-CONTEXTO.md).
- **Falta:** la música, la fecha de inicio de la oferta, el dominio y el usuario finales, y las portadas de destacadas.

## Cómo está aislada de la app

- `tsconfig.json` la excluye (`exclude`): un `.tsx` suelto acá entraba al type-check de `next build` y rompía el build
  de Vercel.
- `.vercelignore` no la sube al deploy.
- ESLint la ignora (`ignorePatterns` de `.eslintrc.json`).
- `.gitignore` ignora lo generado: `brand-kit/out/` (PNG, MP4, GIF renderizados) y los `node_modules/` de acá adentro.
  Además, `backgrounds/.gitignore` deja afuera los PNG de fondos.
- `tests/unit/ga-web0c-brand-kit-isolation.test.ts` fija esas cuatro barreras, que ningún archivo de la app importe de
  `brand-kit/` y que el `package.json` de la raíz no la declare como workspace ni dependa de ella.

Al revés sí se puede leer: `tokens/build.mjs` **lee** `app/globals.css` y `backgrounds/build.mjs` usa el Playwright de la
raíz. Lo que no puede pasar es que la app importe algo de acá.

Si una herramienta de acá llega a necesitar dependencias propias, van en **este** `package.json` (que sigue `private`),
nunca en el de la raíz: un `workspaces` o un `file:brand-kit` allá haría que el build de Vercel las instale. Hoy no hay
ninguna (los videos se hicieron sin Remotion, con el Playwright de la raíz).
