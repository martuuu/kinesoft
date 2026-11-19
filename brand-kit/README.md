# brand-kit · Kit de marca y redes de Consultorio Online

Material de marca, prototipos de diseño y piezas para redes (plan «GA», §5.1 LAB y §5.4 MKT). **No forma parte de la
app ni del deploy**: tiene su propio `package.json` y la app nunca importa nada de acá.

## Qué hay hoy

| Carpeta | Qué es |
|---|---|
| `prototipos/lab-1-logo/` | LAB-1 · marca en movimiento: galería (`index.html`) con las animaciones del logo actual y de las evoluciones a monograma CO, 28 SVG estáticos en `assets/` (isotipos y lockups en color, monocromo y negativo) y las fuentes que arman la galería en `_fuente/`. Recomendación en `NOTAS.md`. |
| `prototipos/lab-2-patrones/` | LAB-2 · patrones y fondos con la sigla CO: galería en movimiento (`index.html`), los SVG exportados en `assets/` y `NOTAS.md`. |
| `prototipos/lab-3-landing/` | LAB-3 · tres direcciones de landing (`direccion-a.html` sobria, `direccion-b.html` audaz, `direccion-c.html` libre) con su portada comparativa (`index.html`) y `NOTAS.md`. |
| `prototipos/set-0-configuracion/` | SET-0 · prototipo de la Configuración ordenada (un solo `index.html`, sin dependencias). |
| `prototipos/ayu-0-ayuda/` | AYU-0 · prototipos de la ayuda: portada de `/ayuda`, artículo, página por rol, ayuda del paciente y la ayuda dentro de la app. Portada en `index.html`, detalle en `NOTAS.md`. |
| `prototipos/bil-0-planes/` | BIL-0 · prototipos de planes y pago: «Plan y uso», elegir plan, pagar, facturación y avisos, con las fuentes que los arman en `_fuente/`. Portada en `index.html`, detalle en `NOTAS.md`. |
| `prototipos/sit-0-sitio/` | SIT-0 · tres direcciones del sitio público (`sitio-a.html` cálida, `sitio-b.html` precisa, `sitio-c.html` editorial). |
| `guidelines/investigacion-redes.md` | MKT-0 · investigación de cuentas de referencia y plan de contenidos para Instagram. |

Cada prototipo es un HTML autocontenido: se abre con doble clic y solo sale a internet por las tipografías (y GSAP en
la dirección B de LAB-3). Son material para elegir, **no código de producción**: lo que se elige se reconstruye en la app
con sus propias reglas (tokens de `app/globals.css`, presupuesto de bundle, superficies públicas sin framer).

Lo que viene (MKT-1 a MKT-3: guías `BRAND.md` y `SOCIAL.md`, logo maestro, tokens exportados, patrones, fondos,
plantillas, video e `instagram/`) está detallado en el §5.4 del plan.

## Cómo está aislada de la app

- `tsconfig.json` la excluye (`exclude`): un `.tsx` suelto acá entraba al type-check de `next build` y rompía el build
  de Vercel.
- `.vercelignore` no la sube al deploy.
- ESLint la ignora (`ignorePatterns` de `.eslintrc.json`).
- `.gitignore` ignora lo generado: `brand-kit/out/` (PNG, MP4, GIF renderizados) y los `node_modules/` de acá adentro.
- `tests/unit/ga-web0c-brand-kit-isolation.test.ts` fija esas cuatro barreras, que ningún archivo de la app importe de
  `brand-kit/` y que el `package.json` de la raíz no la declare como workspace ni dependa de ella.

Si una herramienta de acá necesita dependencias (Playwright para renderizar plantillas, Remotion para el video), van en
**este** `package.json` (que sigue `private`), nunca en el de la raíz: un `workspaces` o un `file:brand-kit` allá haría que
el build de Vercel las instale.
