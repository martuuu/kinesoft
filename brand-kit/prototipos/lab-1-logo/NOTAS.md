# LAB-1 · Marca en movimiento — notas y recomendación

Prototipos para elegir (decisión D-GA-15: ¿el logo se mantiene o evoluciona?). Nada de esto es código de producción.

- `index.html`: la galería. Se abre con doble clic; solo necesita internet para la tipografía.
- `assets/`: 28 SVG estáticos (los cuatro isotipos y sus lockups, en color, monocromo y negativo).
- Verificado solo en Chromium (Playwright), a 390 y 1366 px. **Falta probarlo en Safari y Firefox** (ver «Por pulir»).

## Qué hay

| | Opción | En una línea |
|---|---|---|
| A1 | Trazo y cierre | Entrada: el punto lima es la pluma, dibuja la C y se queda cerrándola. |
| A2 | Latido | Reposo: dos pulsos y un aro que se va, como señal de «en línea». |
| A3 | Respira | Reposo más calmo: la C se abre apenas y el punto se enciende. |
| A4 | Órbita | Carga: el punto guía y la C lo sigue; con baldosa o suelto al lado de un texto. |
| A5 | Apertura | Video: la pantalla es la baldosa, se encoge al sello y el punto se abre como iris. |
| A6 | Cierre | Video: un aro lima se cierra hasta ser el punto, la C lo abraza y salen nombre y dirección. |
| B1 | Punto abierto | El punto lima se abre en anillo y pasa a ser la O («Co»). El cambio mínimo. |
| B2 | Encastre | C y O del mismo tamaño, la O en la boca de la C con el punto adentro. El más tipográfico. |
| B3 | C cerrada | La C blanca y un cierre lima forman un anillo: es C y O a la vez. |
| C1 | El punto escribe | Una línea: el punto recorre el renglón y deja el nombre. |
| C2 | La O encendida | Dos líneas, grande: «Consultorio» toma peso y la O se dibuja alrededor del punto. |

## Recomendación

**Mantener el Sello C como logo y sumarle el movimiento. Que «CO» aparezca en movimiento, no en el ícono.**

1. **El Sello C ya dice lo que hay que decir.** La C del consultorio que se cierra con el punto del «online» es la idea
   de la marca, y animada (A1) se entiende sola: el punto dibuja la C y la cierra. Lo que le faltaba al logo no era otra
   letra, era vida.
2. **Es el que mejor se lee chico.** En la lupa de favicon, a 16 px el Sello C es el único que conserva las dos piezas
   bien separadas (C y punto). B1 aguanta, B3 se vuelve un anillo y B2 se empasta.
3. **Cambiar el ícono tiene un costo que hoy no se justifica.** Hay un cliente en producción con la app instalada. El
   ícono de una PWA ya instalada no se actualiza de un día para el otro (en iPhone, en general, queda el viejo hasta
   reinstalar), así que durante un tiempo convivirían dos logos. Además hay que rehacer favicon, íconos, imagen para
   compartir, manifest y mails.
4. **«CO» puede vivir en el movimiento y en los patrones.** El loop de B3 («Abre y cierra») es literalmente la
   transición Sello C → CO: sirve como firma para redes y cierres de video sin tocar el ícono. Y la sigla CO puede ser
   la protagonista de LAB-2 (patrones y fondos).

**Kit que propongo adoptar:** A1 (entrada), A2 (reposo; A3 si se quiere algo todavía más quieto), A4 (carga), A5 + A6
(video), C1 para encabezados y C2 para el cierre de reels.

**Si igual querés evolucionar el logo, el orden es B1 → B3 → B2:**

- **B1 · Punto abierto** es la evolución más segura: es el Sello C con el punto abierto, se sigue reconociendo y es el
  mejor de los tres en favicon.
- **B3 · C cerrada** es la idea más linda y la más propia, pero como ícono quieto se lee «anillo» antes que «CO».
- **B2 · Encastre** es el que mejor se lee como «CO» en grande y el más débil en chico; también es el menos propio (dos
  letras en una baldosa) y pierde la idea de la C que se cierra.

## Riesgos de cada opción

| | Reconocimiento | Favicon (16 px) | PWA ya instaladas |
|---|---|---|---|
| **A · Sello C** | Sin riesgo: es el de hoy. | El mejor: C y punto separados. | Nada que hacer. |
| **B1 · Punto abierto** | Bajo: misma C, mismo lugar del punto. Se puede leer «Co» (con o minúscula). | Aceptable: el anillo queda en 2 px con 1 de hueco; pierde la fuerza del punto lleno. | Conviven dos íconos un tiempo. |
| **B2 · Encastre** | Medio: cambia la silueta y se va la idea del punto que cierra. | El más flojo: C y O se tocan y se empasta. Necesitaría un favicon propio, simplificado. | Ídem, y el salto se nota más. |
| **B3 · C cerrada** | Medio: se reconocen el color y el trazo, pero la forma pasa de C a anillo. Puede leerse como aro de progreso. | Se lee como anillo con un tramo lima; la C desaparece. En monocromo, abajo de 24 px los cortes se cierran. | Ídem. |

Común a las tres B: una sesión propia para `kine-logo.tsx`, íconos, imagen para compartir, manifest y mails (ya
prevista en el plan §5.1).

## Hallazgos mientras lo armaba

- **El punto lima necesita el azul.** Suelto sobre fondo claro, el lima 300 casi no contrasta. En los wordmarks (C1,
  C2) y en el spinner sin baldosa usé lima 500 sobre claro y lima 300 sobre oscuro. Es una regla a confirmar.
- **Sobre el degradé sky la baldosa se pierde** (es el mismo degradé). Ahí va la versión en negativo; está mostrada al
  lado en la prueba de tamaños.
- **B2 empezó como «eslabón»** (C y O entrelazadas con un solo trazo) y lo descarté: se leía como un infinito o dos
  anillos, no como CO. La versión que quedó separa las letras.
- **B3 necesitó abrir la C** de 250° a 210° para que el cierre lima tenga largo de arco y no de pastilla. Con la
  abertura original del Sello C el cierre era casi un punto.

## Por pulir (según lo que se elija)

- **Probar en Safari y Firefox.** Las piezas usan `@property`, `linear()`, `offset-path`, animación de `r`, unidades de
  contenedor y `:has()`. Están pensadas para caer al estado final si algo no anda, pero no lo verifiqué fuera de
  Chromium.
- **Llevar a video.** A5 y A6 son HTML: para un reel hay que grabarlas cuadro a cuadro o rearmarlas en un editor de
  motion con los mismos tiempos. Falta definir formatos (hay 16:9 y 9:16; no hice 1:1) y si llevan sonido.
- **En la app,** el logo usa los tokens `--sky-*` (siguen la paleta de Apariencia) y tiene sombra y brillo interior por
  CSS. Los prototipos y los SVG usan los hex de la paleta base y van planos: al bajar a producción se vuelven a atar a
  los tokens.
- **Íconos de app.** Los SVG son la baldosa a sangre. Para el ícono «maskable» de la PWA falta la versión con zona
  segura.
- **B1:** ajustar el grosor del anillo contra el de la C (hoy 4,6 y 6) y dibujar un favicon con el anillo más grueso.
- **B2:** un corte propio para 16 y 24 px, y revisar la luz entre la C y la O (hoy 1,6 de 60).
- **B3:** decidir el largo del cierre lima y los cortes; en monocromo chico hace falta una versión con cortes más
  abiertos.
- **C2:** el punto adentro de la O es una variante del wordmark. Hay que decidir si vale solo en movimiento o también
  quieto.
- **Wordmark de los SVG:** está trazado desde Onest 500 y 700 (Google Fonts), cuerpo 0,6 del lado, separación 0,34 e
  interletra −0,025 em, las proporciones del componente. Si cambia la tipografía hay que volver a trazarlo.

## Cómo está hecho

- Todo es CSS y SVG, sin librerías. El JavaScript de la página es de la galería: «Repetir», arrancar cada pieza al
  entrar en pantalla y la lupa de favicon. El detalle por animación está en la tabla del final de `index.html`.
- El estado base de cada pieza es su estado final; las animaciones arrancan desde el estado oculto. Por eso con
  «reducir movimiento», o sin JavaScript, se ve todo terminado.
- Geometría: baldosa de 60 con radio 17,5 (14/48 del lado). El Sello C es el del componente, sin tocar: C de radio 12,
  trazo 6,5, abertura de 110° y punto de radio 4,4 sobre la misma órbita.
- `index.html` y `assets/` salieron de un script armador que quedó en el scratchpad de la sesión (temporal). La fuente
  de verdad es lo que está en esta carpeta; si conviene conservar el armador, se copia acá.
