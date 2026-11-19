# LAB-2 · Patrones y fondos — notas

Prototipo para elegir, no código de producción. Abrí `index.html` (doble clic): ahí están los diez patrones en
movimiento, en las cuatro combinaciones de color y con texto encima en 9:16, 4:5, 1:1 y 16:9.

## Qué hay

| # | Patrón | En una línea |
|---|---|---|
| 01 | Retícula de sellos | El isotipo repetido como trama fina; los puntos lima se prenden de a uno |
| 02 | Ondas de la C | La C se expande en arcos desde el punto lima, como una señal |
| 03 | Trama de puntos | El isotipo en semitono: una grilla de puntos que engordan donde pasa la C |
| 04 | Recorte del isotipo | Un pedazo enorme del isotipo que se sale del cuadro, con sus líneas de construcción |
| 05 | CO en contorno | La sigla en línea fina, en renglones que corren para lados opuestos; cada tanto una se llena |
| 06 | Grilla de agenda | Franjas horarias, turnos como bloques y la línea de «ahora» con el punto |
| 07 | Bruma con grano | Las ondas fuera de foco: degradés sky, grano fino y un solo punto nítido |
| 08 | Cadena de trazos | Las C enganchadas en un trazo continuo, con ecos en línea fina y un punto que lo recorre |
| 09 | Constelación | Estrellas sobre una grilla que dibujan la C; el punto lima late |
| 10 | CO a escala | La sigla a tamaño cartel, hecha de carriles finos; la O lleva un carril lima |

Carpetas de `assets/` (216 SVG, todos salen de las mismas funciones que la galería):

- `assets/patron-<nombre>--<color>.svg`: cuadrado 1080×1080, uno por patrón y por color (40).
- `assets/formatos/…--4x5.svg`, `…--9x16.svg`, `…--16x9.svg`: la misma composición recalculada para cada formato (120).
  No es un recorte: cada formato reubica las formas para dejar libre la zona del logo y del titular.
- `assets/mosaicos/mosaico-<nombre>--<color>.svg`: baldosas que repiten sin costura, sobre color plano (16:
  retícula, CO, agenda y cadena).
- `assets/animados/loop-<nombre>--<color>--16x9.svg`: el loop dentro del propio SVG (CSS embebido). Sirve como
  fondo en la web o para grabarlo; Instagram no acepta SVG, eso se exporta a video en MKT.

Colores: `claro` (fondo de la app), `sky` (#1f4fbe → #0f3781), `navy` (#0f1e33) y `lima` (fondo lima, con el azul
como acento: es la inversión del logo).

## Recomendación de sistema

**Protagonista: 02 · Ondas de la C.** Es el que más dice con menos: sale directo del isotipo, explica la idea de
la marca (el consultorio que emite hacia afuera, «en línea») y tiene un movimiento natural, el pulso que viaja.
Funciona en los cuatro colores, aguanta texto largo porque los arcos se apagan hacia el borde, y se puede usar
con el foco adentro del cuadro (posteo, carga) o casi afuera (hero de la landing, donde solo quedan los arcos).

**Apoyo 1: 01 · Retícula de sellos.** Es la textura del sistema: escala chica, densidad pareja, sin foco. Va donde
Ondas sería demasiado (fondos de sección, mails, piezas con mucho contenido) y existe como mosaico, así que cubre
cualquier tamaño.

**Apoyo 2: 07 · Bruma con grano.** Es el fondo callado: las mismas ondas fuera de foco. Para cuando manda el texto o
una captura del producto (login, hero con mucho copy, historias largas).

Por qué estos tres: son la misma forma a tres distancias (nítida y grande, repetida y chica, desenfocada), así que
se reconocen como familia sin repetirse, y entre los tres cubren hero, textura y fondo neutro.

Los otros siete quedan como repertorio para redes, cada uno con su lugar:

- 03 Trama y 04 Recorte: portadas, destacadas e imagen para compartir (son los más «afiche»).
- 05 CO en contorno y 10 CO a escala: reels, cierres y piezas donde la sigla es el mensaje.
- 06 Agenda: todo lo que hable de turnos y agenda (es el único que sale del producto y no del logo).
- 08 Cadena y 09 Constelación: separadores, pie de página, novedades.

## Cómo conviven con el logo

1. **La C blanca es del logo.** En los patrones la C va siempre en un tono del fondo (nunca blanca sobre azul ni
   azul pleno sobre claro). El único elemento a pleno contraste, además del logo, es el punto lima.
2. **Un solo foco lima por pieza.** El punto del patrón y el del logo son el mismo gesto: si el patrón ya tiene un
   punto grande (Recorte, Trama, Ondas), el logo va chico y en la esquina opuesta. Si el logo es protagonista, van
   Retícula o Bruma.
3. **Diagonal.** Logo arriba a la izquierda, titular abajo a la izquierda, foco del patrón arriba a la derecha.
   Todas las composiciones ya están armadas así, y ningún acento cae en las zonas del logo y del titular.
4. **Área de respeto.** Alrededor del logo, un alto de baldosa libre de formas fuertes. En Trama y CO a escala hubo
   que correr la composición en el formato cuadrado para cumplirlo: quedó justo, conviene mirarlo.
5. **El lima con medida.** Las piezas en color `lima` son para acentuar (una oferta, una portada de destacada), no
   para el fondo de todos los días. Como criterio: una pieza lima cada varias azules en la grilla.
6. **Velo bajo el texto.** Los marcos de la galería llevan un velo suave del color del fondo detrás del titular.
   Hay que conservarlo en las plantillas: es lo que mantiene la lectura cuando una forma pasa por debajo.

## Legibilidad (medido)

Contraste del texto de ejemplo contra el fondo de cada color:

| Color | Titular | Rótulo chico | Titular sobre el tono más fuerte del patrón |
|---|---|---|---|
| Claro | 11,8:1 | 5,1 a 6,1:1 | 7,8:1 |
| Sky | 7,2:1 | 4,5:1 | 3,3:1 a tono pleno · 4,8:1 con el tono medio |
| Navy | 16,7:1 | 7,1:1 | 4,8:1 |
| Lima | 13,3:1 | 8,9:1 | 8,6:1 |

Todos pasan AA contra el fondo. El punto flojo es **sky**: si una forma a tono pleno (#5e92cc) queda justo debajo
de un titular blanco, da 3,3:1, que alcanza para texto grande pero no para texto chico. En las composiciones las
formas llegan atenuadas a la zona del texto y además está el velo; la regla para las plantillas es no poner texto
chico sobre el patrón en sky sin velo.

## Movimiento

- Todo es CSS sobre el SVG (opacidad, escala, traslación, grosor y `stroke-dashoffset`). Sin canvas, sin librerías.
- El estado quieto es siempre el dibujo completo: cada loop sale de ahí y vuelve ahí, así que el PNG y el primer
  cuadro del video coinciden.
- Con «reducir movimiento» activado en el sistema no se anima nada.
- Más pesados de pintar: 05 CO en contorno (se mueve todo el cuadro) y 07 Bruma (degradés grandes). Para la web,
  uno solo por pantalla.

## Para tener en cuenta

- **La sigla CO es provisoria.** En 05 y 10 está armada con la geometría del isotipo (la C más un aro del mismo
  grosor, la O en lima). Si LAB-1 define otro monograma, se cambia esa pieza y el patrón no se toca.
- **Bruma usa un filtro SVG para el grano** (`feTurbulence`). En el navegador se ve bien; no probé cómo lo importa
  Canva. Para Canva conviene usar el PNG que se exporte en MKT-1.
- **El logo sobre sky.** La baldosa del logo tiene el mismo azul que el fondo sky y se despega poco; en los marcos
  le puse un filo claro. Para piezas reales en sky hace falta la versión en negativo del logo.
- **Dos tonos fuera de la paleta**, los dos derivados: en `lima` el verde medio #659e20 (mezcla de lime-500 y
  lime-700) y en `sky` el color plano de los mosaicos #17439f (punto medio del degradé).
- Los titulares de los marcos son texto de relleno para probar la lectura, no copy aprobado.
- Las guías de «Zona segura» son orientativas: el recorte 3:4 de la grilla del perfil en el 4:5 y las franjas que
  tapa la interfaz en la historia.

## Cómo se regeneran los SVG

Los generadores viven en `index.html` (bloque `<script id="lab2-gen">`, objeto `LAB2`). En la consola del
navegador: `LAB2.svg('ondas', 'navy', '4x5', { standalone: true })` devuelve el SVG; `LAB2.tile('reticula', 'sky')`
el mosaico; con `{ standalone: true, anim: true }` sale el loop. Cualquier tamaño: pasar `{ w, h }` en lugar del
formato.
