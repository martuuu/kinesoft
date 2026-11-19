# LAB-2 · Patrones y fondos — notas

Prototipo para elegir, no código de producción. Abrí `index.html` (doble clic): ahí están los patrones en movimiento,
en sus combinaciones de color y con texto encima en 9:16, 4:5, 1:1 y 16:9.

## Elección de Martin (19-nov, aplicada en MKT-1a)

> «Los colores que van son claramente Sky profundo y Navy, quedan tremendos, y el App claro no está mal tampoco. Los
> aprobados sin dudar son: Ondas de la C, Trama de puntos, Bruma con grano (con ajustes al grano, no me gusta que esté
> solid), Cadena de trazos me gusta. Los que no descarto porque podrían ser útiles en secciones o en redes sociales:
> Grilla de agenda (me gusta el concepto, pero capaz va más para una sección), CO a escala y Retícula de sellos.»

| Grupo | Patrones | Colores en la galería |
|---|---|---|
| **Aprobados** | 02 Ondas de la C · 03 Trama de puntos · 07 Bruma con grano · 08 Cadena de trazos | Sky profundo, Navy, App claro |
| **De reserva** | 06 Grilla de agenda (sobre todo para la sección de agenda) · 10 CO a escala · 01 Retícula de sellos | Sky profundo, Navy, App claro |
| **Descartados** | 04 Recorte del isotipo · 05 CO en contorno · 09 Constelación | Los cuatro, lima incluido; plegados al final |

La galería sigue ese orden. Cada patrón abre en Sky profundo o en Navy (nunca en lima), el selector «Color en todos»
ofrece solo Sky, Navy y App claro, y la combinación lima existe únicamente dentro de «Descartados». La paleta
`claro` ahora se llama **App claro** en la galería y en el `<title>` de los SVG. Los números (01..10) se conservan
como identificador de cada patrón.

## La Bruma sin el punto lima sólido (MKT-1, 19-nov)

> «A la sección con el difuminado sacale el punto en color lima sólido, que quede solo el difuminado de color lima,
> porque el punto queda re tosco.»

- Se fue el círculo lima de 12 px que iba en el centro de la luz. Queda **solo el difuminado**.
- El difuminado cambió su caída: antes era un degradé de dos pasos (0,6 → 0) que, sin el punto, se leía como un disco;
  ahora tiene cuatro (0,6 · 0,4 · 0,14 · 0) y es un poco más ancho (radio 0,19 del lado corto, era 0,15). Al moverse
  crece hasta 1,18 (era 1,25).
- El eclipse del color del fondo que va debajo de la luz (para que el lima no se ensucie con el aro) se conserva.
- Regenerados con `LAB2.svg` los 15 SVG de la Bruma (3 cuadrados, 9 formatos y 3 loops). Los anteriores, con el punto,
  quedaron en `assets/_archivo/bruma-punto-lima/`.
- La misma receta está en `lab-4-sistema/_fuente/patterns.mjs` (home, páginas y sistema, rearmados) y en los PNG de
  `brand-kit/backgrounds/`.

## Qué cambió en el grano de la Bruma

**Antes («Anterior», queda en el conmutador):** `feTurbulence` fractalNoise a 0,72 ciclos por píxel con 2 octavas, y
un `feColorMatrix` con alfa = R − 0,4, sobre un rectángulo con opacidad 0,30 a 0,50. Como el ruido ronda R ≈ 0,5, casi
todo el cuadro quedaba tapado de un 4 % a un 20 %: era un velo lechoso que apagaba el color (el «sólido») y el ruido
salía en gusanitos de 2 o 3 px.

**Ahora («Fino», bitono y sin velo):**

- Mismo ruido, pero a **1,25 ciclos por píxel con 2 octavas** (`seed` 7, `stitchTiles`): motas de un píxel.
- **Dos capas del mismo ruido:** motas claras donde R > 0,53 y motas oscuras donde R < 0,47. En el medio no hay nada,
  así que no hay velo, y como las claras y las oscuras se compensan, el color del fondo no se corre.
- **Alfa en rampa** desde el umbral (alfa = opacidad × 5 × distancia al umbral): cada mota tiene su intensidad, como el
  grano de película, y ninguna llega a pleno. No hay opacidad extra sobre el rectángulo.
- Opacidad por color (clara / oscura): **Sky** 0,11 blanco / 0,13 azul noche `#091a40` · **Navy** 0,08 blanco / 0,18
  `#000612` · **App claro** 0,30 blanco / 0,095 `#0f3781` · Lima 0,30 blanco / 0,16 `#3d7010` (solo en descartados).
- La escala sigue la del dibujo: en la galería se calcula por píxel de pantalla (marcos y ahora también las
  miniaturas, que antes aplastaban el ruido); en los SVG sueltos, por píxel del archivo (1080 o 1920).

**Probados y descartados:** solo motas de un color a 0,9 ciclos y 1 octava (se ve la retícula del ruido de Perlin como
una trama regular de puntos); bitono a 0,9 y 1 octava (granuloso al 200 %); bitono a 1,9 ciclos (pasa el límite del
píxel y al 200 % casi desaparece).

En la sección de la Bruma hay un interruptor **«Grano anterior»** para compararlo en vivo (miniaturas, marcos y
ampliación). En consola: `LAB2.grainMode = 'v1'` o `'fino'`, o `{ grainMode: 'v1' }` como opción de `LAB2.svg`.

## Assets

Todos salen de las mismas funciones que la galería (`LAB2.svg` y `LAB2.tile`), con el grano «Fino».

Vigentes en `assets/` (114 SVG: siete patrones × Sky, Navy y App claro):

- `assets/patron-<nombre>--<color>.svg`: cuadrado 1080×1080 (21).
- `assets/formatos/patron-<nombre>--<color>--4x5.svg`, `--9x16.svg`, `--16x9.svg` (63). No es un recorte: cada
  formato reubica las formas para dejar libre la zona del logo y del titular.
- `assets/mosaicos/mosaico-<nombre>--<color>.svg`: baldosas sin costura sobre color plano, de cadena, agenda y
  retícula (9).
- `assets/animados/loop-<nombre>--<color>--16x9.svg`: el loop dentro del propio SVG (CSS embebido) (21).

`<nombre>`: `ondas`, `trama`, `bruma`, `cadena` (aprobados) y `agenda`, `gigante` (= CO a escala), `reticula`
(reserva). `<color>`: `sky`, `navy`, `claro`.

Archivados en `assets/_archivo/` (no se borró nada; misma estructura de carpetas):

- Los tres descartados (`recorte`, `co`, `constelacion`) en los cuatro colores, más el mosaico de `co`.
- La combinación `lima` de los siete que quedan.
- `assets/_archivo/bruma-grano-anterior/`: la Bruma en sky, navy y claro con el grano viejo (cuadrado, formatos y
  loop), para comparar fuera de la galería.
- `assets/_archivo/bruma-punto-lima/`: la Bruma con el grano nuevo pero todavía con el punto lima sólido (hasta MKT-1).

## Cómo conviven con el logo

1. **La C blanca es del logo.** En los patrones la C va siempre en un tono del fondo. El único elemento a pleno
   contraste, además del logo, es el punto lima.
2. **Un solo foco lima por pieza.** Si el patrón ya tiene un punto grande (Ondas, Trama), el logo va chico y en la
   esquina opuesta. Si el logo es protagonista, van Bruma o Retícula.
3. **Diagonal.** Logo arriba a la izquierda, titular abajo a la izquierda, foco del patrón arriba a la derecha.
4. **Área de respeto.** Alrededor del logo, un alto de baldosa libre de formas fuertes. En Trama y CO a escala hubo
   que correr la composición en el formato cuadrado para cumplirlo: quedó justo, conviene mirarlo.
5. **Velo bajo el texto.** Los marcos de la galería llevan un velo suave del color del fondo detrás del titular. Hay
   que conservarlo en las plantillas.

## Legibilidad (medido en LAB-2)

| Color | Titular | Rótulo chico | Titular sobre el tono más fuerte del patrón |
|---|---|---|---|
| App claro | 11,8:1 | 5,1 a 6,1:1 | 7,8:1 |
| Sky | 7,2:1 | 4,5:1 | 3,3:1 a tono pleno · 4,8:1 con el tono medio |
| Navy | 16,7:1 | 7,1:1 | 4,8:1 |

El punto flojo es **Sky**: una forma a tono pleno (#5e92cc) justo debajo de un titular blanco da 3,3:1, que alcanza
para texto grande pero no para chico. Regla para las plantillas: nada de texto chico sobre el patrón en Sky sin velo.
El grano nuevo no cambia estas medidas (no corre el color medio del fondo).

## Movimiento

- Todo es CSS sobre el SVG (opacidad, escala, traslación, grosor y `stroke-dashoffset`). Sin canvas, sin librerías.
- El estado quieto es siempre el dibujo completo: cada loop sale de ahí y vuelve ahí.
- El grano es quieto: va en una capa aparte encima de lo que se mueve.
- Con «reducir movimiento» activado en el sistema no se anima nada.
- La Bruma es la más pesada de pintar (degradés grandes y el filtro del grano): en la web, una sola por pantalla.

## Para tener en cuenta

- **El grano es un filtro SVG** (`feTurbulence`). En el navegador se ve como en las capturas; Canva y otras
  herramientas pueden no importarlo bien. Para redes y Canva conviene exportar a PNG o video (MKT).
- **La sigla CO de «CO a escala» es provisoria**: está armada con la geometría del isotipo. Si LAB-1 define otro
  monograma, se cambia esa pieza y el patrón no se toca.
- **El logo sobre Sky.** La baldosa del logo tiene el mismo azul que el fondo y se despega poco; en los marcos lleva
  un filo claro. Para piezas reales en Sky hace falta la versión en negativo del logo.
- **Tono fuera de la paleta:** en `sky`, el color plano de los mosaicos #17439f (punto medio del degradé).
- Los titulares de los marcos son texto de relleno, no copy aprobado.

## Cómo se regeneran los SVG

Los generadores viven en `index.html` (bloque `<script id="lab2-gen">`, objeto `LAB2`). En la consola del navegador:
`LAB2.svg('ondas', 'navy', '4x5', { standalone: true })` devuelve el SVG (el cuadrado es el formato `'1x1'`);
`LAB2.tile('reticula', 'sky')` el mosaico; con `{ standalone: true, anim: true }` sale el loop. Cualquier tamaño: pasar
`{ w, h }` en lugar del formato. `LAB2.GROUPS` tiene la elección y `LAB2.KEEP_PALS` los tres colores vigentes.
