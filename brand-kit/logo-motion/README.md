# Logo en movimiento

Las siete animaciones oficiales del Sello C (decisión 10 de GA), cada una en un **SVG animado autocontenido**: se abre
con doble clic, se pone en un `<img>` o se captura cuadro a cuadro. `index.html` las muestra todas, con «Repetir».

| Archivo | Qué es | Dura |
|---|---|---|
| `a1-entrada.svg` | A1 · el punto dibuja la C y la cierra | 2,1 s, una vez |
| `a2-latido.svg` | A2 · dos pulsos y un aro que se va (sutil) | 2,9 s, loop |
| `a4-carga.svg` · `a4-carga-suelto-claro.svg` · `a4-carga-suelto-oscuro.svg` | A4 · el indicador de carga, con baldosa y suelto (para fondos claros y para Sky o Navy) | 1,5 s, loop |
| `a5-apertura-16x9.svg` · `a5-apertura-9x16.svg` | A5 · apertura de video: la pantalla es la baldosa, se encoge al sello y el punto se abre como un iris | 3,7 s, una vez |
| `a6-cierre-16x9.svg` · `a6-cierre-9x16.svg` | A6 · cierre de video: un aro lima se cierra hasta ser el punto, la C lo abraza y salen el nombre y la dirección | 4,6 s, una vez |
| `c1-wordmark-claro.svg` · `c1-wordmark-oscuro.svg` | C1 · wordmark principal: el punto escribe el nombre | 3,4 s, una vez |
| `c2-wordmark-claro.svg` · `c2-wordmark-oscuro.svg` | C2 · wordmark en dos líneas: la O se dibuja alrededor del punto | 3,5 s, una vez |

- **A5 y A6 dejan transparente la zona del video**: van encima del video, no al lado.
- «claro» = para fondos Claro y App; «oscuro» = para Sky y Navy.
- Con «reducir movimiento» activado en el sistema, cada SVG muestra su estado final, quieto.
- Dónde va cada una: [`guidelines/BRAND.md` §6](../guidelines/BRAND.md).

## Cómo se arman

```
node brand-kit/logo-motion/build.mjs
```

Escribe los 13 SVG y `index.html`. Son un porte de las piezas aprobadas en LAB-1 y LAB-4 (mismos tiempos y curvas); las
diferencias con el original están comentadas al principio de `build.mjs`. La dirección web del cierre A6 es la constante
`WEB` de ese archivo (**hoy `consultorio-online.com`, a confirmar**).

## Cómo se llevan a video

```
node brand-kit/logo-motion/render.mjs               # todas
node brand-kit/logo-motion/render.mjs a5 a6         # solo las que empiecen así
node brand-kit/logo-motion/render.mjs --mov         # suma un .mov con transparencia (ProRes 4444)
```

Se corre desde la raíz del repo. Deja todo en `brand-kit/out/logo-motion/` (ignorado por git):

- **Siempre:** una carpeta por animación con **un PNG por cuadro, con transparencia**, a 30 cuadros por segundo
  (`a1-entrada/a1-entrada-0001.png`…). Las de isotipo, a 1080 × 1080; A5 y A6, a 1920 × 1080 y 1080 × 1920.
- **Si hay ffmpeg:** además `<animación>.webm` (VP9 con transparencia) y `<animación>.mp4` (H.264 sobre un fondo liso,
  porque el MP4 no tiene transparencia; se cambia con `--fondo=#0f1e33`).

**En esta máquina no hay ffmpeg** (`which ffmpeg` no lo encuentra): el 19-nov quedaron solo las secuencias PNG (1.266
cuadros, 234 MB). Para tener los videos:

```
brew install ffmpeg
node brand-kit/logo-motion/render.mjs
```

O a mano, desde una secuencia:

```
ffmpeg -framerate 30 -i brand-kit/out/logo-motion/a1-entrada/a1-entrada-%04d.png \
  -c:v libvpx-vp9 -pix_fmt yuva420p -b:v 0 -crf 30 a1-entrada.webm
```

Los comandos de ffmpeg que arma `render.mjs` **no se probaron** (no había ffmpeg para correrlos): revisar el primer
video que salga. Cada MP4 de estas piezas debería quedar muy por debajo de 3 MB; igual, los videos se quedan en `out/` y
lo que se versiona es el script.

Para usarlas en CapCut: [`guidelines/SOCIAL.md` §8](../guidelines/SOCIAL.md).

## Verificado y sin verificar

- Verificado en Chromium (Playwright), mirando cuadros de las trece piezas.
- **Sin verificar:** Safari y Firefox. Usan `@property`, las propiedades `scale` / `rotate` / `translate` y animaciones
  dentro de máscaras. Si algo no anda, la pieza queda en su estado final.
