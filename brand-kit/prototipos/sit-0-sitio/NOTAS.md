# SIT-0 · Sitio del consultorio — notas y recomendación

19-nov-2026 · Plan «GA» §2 (decisiones 4 y 5) y §5.3. Prototipos, no código de producción. No se tocó la app.

## Qué hay en esta carpeta

| Archivo | Qué es |
|---|---|
| `index.html` | Portada: miniaturas vivas, tres líneas de intención por propuesta, tabla de datos (qué existe y qué es nuevo) y tabla de movimiento (qué pide JS). |
| `base.html` | Nivel **Base**: dos variantes (Centrada y Partida), con conmutador de consultorio y un botón «Con dirección». |
| `sitio-a.html` | Nivel **Sitio · A «Cálida»**. Bricolage Grotesque + Onest. Foto de portada en un arco. |
| `sitio-b.html` | Nivel **Sitio · B «Precisa»**. Onest + JetBrains Mono. Tipográfica, sin fotos. |
| `sitio-c.html` | Nivel **Sitio · C «Editorial»**. Instrument Serif + Onest. La frase es el titular. |
| `configuracion.html` | Configuración › «Sitio web»: estado Base con la comparación y la oferta, pedido enviado y «ya lo tenés» con el editor. |

Cada HTML es autocontenido (CSS, JS y SVG inline; solo sale a buscar las fuentes a Google Fonts). Atajos por URL:
`?c=salvatierra` (el otro consultorio), `?bare=1` (sin la barra del prototipo), `base.html?v=2&info=1`,
`configuracion.html?s=pedido|sitio`.

Los dos consultorios son ficticios: **Alameda Kinesiología** (Rosario, 4 profesionales, 2 sedes, 10 obras sociales,
valores a la vista, galería; paleta Verde) y **Salvatierra Osteopatía** (Córdoba, 1 profesional, sin obras sociales,
sin valores, sin teléfono fijo, sin galería; paleta de marca TMP). El segundo está armado a propósito con menos datos:
prueba que cada plantilla aguanta que falten secciones enteras.

## Recomendación

**Un solo modelo de contenido y que el consultorio elija el estilo. Al lanzar, dos: A «Cálida» (por defecto) y
B «Precisa». C «Editorial» queda lista para sumarse después sin migración nueva.**

1. **Elegir es parte de lo que se paga.** Con una sola plantilla, todos los consultorios de una ciudad quedan con el
   mismo sitio y el producto se siente «la página que te da el sistema». Con dos estilos bien distintos, el Titular
   siente que el sitio es suyo. El contenido es el mismo en todos: cambiar de estilo no pierde nada.
2. **A y B cubren los dos casos reales.** A gana con una buena foto del consultorio y es la más amable para quien llega
   desde Instagram o WhatsApp. B no pide ni una foto y se ve terminada el día que se habilita: es la red para el
   consultorio que nunca va a subir nada (son muchos). C comparte con A la dependencia de la foto y además depende de
   que la frase esté bien escrita, porque es el titular.
3. **Cada estilo cuesta QA.** Tres estilos × cinco paletas × consultorios de 1 a N profesionales × datos que faltan.
   Dos es un número que se puede sostener en SIT-2; el tercero entra cuando los dos primeros estén rodando.
4. **C es la de más carácter** y la que mejor muestra el salto respecto de Base. Si preferís salir con las tres, es
   viable: usa los mismos campos que A. La dejaría también como punto de partida visual de Sitio PRO.

Para **Base**, recomiendo la **variante 2 «Partida»**: tiene más presencia de marca con los mismos cuatro elementos,
resuelve mejor el celular (botones a la altura del pulgar) y se distingue a simple vista del Sitio, que es lo que
invita a mejorar sin que Base se vea pobre. La variante 1 es más neutra y más parecida a una pantalla de login.

## Qué justifica los $149.000 frente a Base

Sin cifras inventadas: lo que cambia de verdad.

| | Base | Sitio |
|---|---|---|
| Contenido | Una pantalla: logo, nombre, frase y dos botones. | La presentación completa: profesionales, servicios, horarios, cómo llegar, obras sociales, contacto y galería. |
| Turnos | Un botón general. | «Sacar turno con Julieta», un link por servicio y el botón fijo abajo en el celular. Menos pasos hasta el turno. |
| Buscadores | Google lee un nombre y una frase. | Texto real para indexar: servicios, especialidades, barrio, coberturas. Sumaría datos estructurados del consultorio (JSON-LD) solo en este nivel. |
| Diseño | Cuidado, pero genérico. | Tipografía propia por estilo, foto de portada, movimiento con oficio, estilo a elección. |
| Mantenimiento | — | Se actualiza solo desde la app: si cambia un horario o entra un profesional, el sitio cambia. |
| Puesta a punto | — | La hacemos nosotros (D-GA-3): subimos fotos, revisamos textos y lo dejamos publicado. |

El argumento de venta más fuerte es el último par: **un sitio que nunca queda viejo y que no hay que armar**.

**Ojo con el punto de partida.** Hoy `/<slug>` ya muestra gratis profesionales, semana, horarios, sedes, obras sociales
y contacto. Con D-GA-5 los sitios publicados quedan como Sitio, pero para un consultorio nuevo Base es *menos* de lo
que el producto da hoy. Es una decisión comercial válida; conviene tenerla presente en el copy de precios y en soporte.

## Campos nuevos que harían falta (candidatos a M41)

| Campo | Para qué | Quién lo usa |
|---|---|---|
| Nivel del sitio (`Tenant.siteTier`: base / sitio / pro) | Qué página se sirve. Lo habilita Plataforma a mano hasta BIL. | Todos |
| Estilo (`Tenant.siteTemplate`) | Cálida / Precisa / Editorial. | Sitio |
| Foto de portada | Hero de A y C. Sin foto: lámina con los colores del consultorio (ya resuelta en C). | A, C |
| Galería (hasta 6 fotos con epígrafe) | «El consultorio por dentro». Sin fotos, la sección no aparece. | A, C |
| Instagram del consultorio | Botón en contacto. | A, B, C |
| Indicaciones para llegar, por sede | «Tocá el timbre 3 A. Hay ascensor.» | A, B, C |
| «Antes de venir» (texto corto) | Tercer paso de «Turnos» en A. | A |
| Mostrar valores, a nivel consultorio | Interruptor general por encima de `showPublicPrice` de cada profesional. | A, B, C |

**Existen en la base pero hoy no se publican** (sumarlos al DTO pide revisión de privacidad, `clinic-site-types.ts`):
`Practitioner.bio` (la presentación de cada profesional) y `Service.description`. Los tres estilos los usan y los tres
aguantan que falten.

No hace falta campo nuevo para: profesionales, especialidad, matrícula, foto (opt-in), servicios, duración, valor,
horarios por profesional, sedes, link al mapa, obras sociales, teléfono, WhatsApp, frase, descripción, logo y paleta.

## Producción: lo que conviene saber antes de SIT-2

- **JS.** Hoy la sede es un componente de servidor sin JS (guard `public-surface-imports`). Todo el movimiento del
  hero, los hover, la regla de avance de B y el desplazamiento de la lámina de C son CSS. Piden JS: las entradas al
  hacer scroll (la isla `reveal` que el plan ya prevé para la landing), el botón fijo que aparece al pasar el hero
  (opcional: sin JS queda siempre visible) y la marca «Hoy» (la página se sirve cacheada). En total, menos de 1 kB.
- **Fuentes.** Cada estilo suma una familia (Bricolage Grotesque, JetBrains Mono, que ya está en la app, o Instrument
  Serif). En producción van self-hosteadas y solo se carga la del estilo elegido.
- **Un bug que encontré y dejé resuelto en C:** un elemento recortado entero por su propio `clip-path` no cuenta como
  visible para `IntersectionObserver`, así que nunca se revelaba. El recorte tiene que ir en el hijo.
- **Mapa.** ~~No hay mapa embebido (pide una API key…)~~ Corregido el 25-nov: el embed por texto no pide clave ni tiene
  costo; ver la sección de abajo.
- **Titular de C.** La frase se parte en el último « en » y lo que sigue va en itálica («…*en Rosario*»). Si la frase
  no tiene « en », va toda recta. Conviene guiar la frase desde el editor («Qué hacés + dónde»).
- **Cosas de prototipo que no van:** el armado desde datos en el navegador, los conmutadores, las ilustraciones en el
  lugar de las fotos, Google Fonts por `<link>` y los hex literales.

## Dudas para Martin

1. **¿Base muestra la dirección y el WhatsApp?** La decisión dice «logo y acceso a turnero/login». Mi recomendación:
   sí, una sola línea (botón «Con dirección» en `base.html`). No le quita valor al Sitio y evita que un paciente llegue
   a la página y no sepa dónde queda el consultorio.
2. **«Ingresar», ¿a dónde lleva?** Lo traté como el ingreso del paciente (portal del consultorio), con la ayuda
   «¿Ya tenés un turno? Ingresá para verlo o cambiarlo». Si también es la entrada del equipo, hay que decirlo distinto.
3. **Valores en el sitio.** El 05-nov decidiste que la sede no muestra precios; el brief de SIT-0 pide «precio
   opcional». Lo prototipé como opcional (Alameda los muestra, Salvatierra no). ¿Queda apagado por defecto?
4. **¿Dos estilos o tres al lanzar?** Y si el consultorio puede cambiar de estilo cuando quiera (lo prototipé así).
5. **Paletas de marca.** Usé la paleta TMP en el consultorio de un profesional porque el brief lo pedía para probar la
   plantilla. En el producto, ¿el Sitio queda con las cuatro generales y la paleta propia es solo de Sitio PRO?
6. **Presentación del profesional y descripción del servicio.** ¿Se publican? Propongo un interruptor por sección y
   que la presentación la confirme cada profesional, como la foto.
7. **Fotos.** Portada y galería piden subir, recortar y guardar imágenes del consultorio. ¿Entra en M41 o la primera
   versión del Sitio sale con B y con A usando la lámina, y las fotos llegan en una segunda ola?
8. **«Pedir el Sitio» antes de BIL.** Lo prototipé como un pedido que no cobra nada y que respondemos por mail. ¿Abre
   un ticket en Plataforma? ¿Qué pasa con el Sitio bonificado si el consultorio deja el pago anual a mitad de año?
9. **Textos que hay que validar contra el guard de claims:** «te llega el aviso con el día, la hora y la dirección»,
   «¿Necesitás cambiarlo? Lo hacés desde el mismo aviso» y «Turnos: online, a cualquier hora».
10. **Consultorios que ya tienen la página de hoy** (D-GA-5 los deja como Sitio): ¿se les asigna un estilo por defecto
    (propongo B, que no necesita nada nuevo) o conservan el diseño actual hasta que elijan?

## 25-nov · Tamaños de las fotos y mapa con la dirección exacta

Pedido de Martin: que se respeten los tamaños de las imágenes, que la ubicación en Google Maps sea la exacta (con
autocompletado) y que cada sitio muestre el mapa de su dirección con el botón para abrirlo. Manda la app: donde el
prototipo no coincidía, se llevó a lo que la app recorta y guarda.

**Medidas (fuente: `SITE_IMAGE_SPECS`, `lib/site-image-logic.ts:36`; foto de persona: `lib/photo-resize.ts:24`; logo:
`lib/file-sniff.ts:141`).**

| Lugar | Proporción | Recomendado (lo que guarda) | Mínimo | Dónde se ve |
|---|---|---|---|---|
| Portada (`COVER`) | 4:3 | 1600 × 1200 px | 1200 × 900 | A (en el arco) y C (lámina) |
| Galería (`GALLERY`, hasta 6) | 4:3 | 1200 × 900 px | 800 × 600 | A y C |
| Lateral de «Partida» (`BASE_SIDE`) | 1:1 | 1600 × 1600 px | 1200 × 1200 | Base 2 (`?v=2&foto=1`, botón «Con foto») |
| Foto del profesional | 1:1 | 512 × 512 px (recorte centrado) | — | A y C |
| Logo | libre, sin recorte | PNG o JPG, ≤ 3000 px y ≤ 1 MB | — | todos |

- **Cambiado respecto del 19-nov:** el arco de A era 1:1,08 (y 4:4,9 en escritorio) → 4:3; la lámina de C era 4:3,4 y
  3:4 en escritorio → 4:3; el mosaico de C mezclaba 1:1, 16:10 y 4:5 → todo 4:3; la primera foto de la galería de A se
  estiraba al alto de dos → 4:3 grande; las fotos de profesionales eran 1:0,86, 1:0,9 y 4:5 → 1:1. B «Precisa» no usa
  fotos (igual que la app).
- **Ojo en la app:** el lateral de «Partida» se guarda 1:1 pero se pinta con `object-fit: cover` en un panel que no es
  exactamente cuadrado (≈ 1:1 en escritorio, algo más ancho en el celular); el punto de foco cubre la diferencia.
  Portada y galería todavía no se suben desde la app (el recortador hoy es solo del lateral): cuando se construyan A y C
  tienen que salir con estas medidas.
- `configuracion.html` muestra en cada subida «Recomendado: … px, proporción · mínimo …» y una miniatura del recorte (el
  marco 4:3 o 1:1 sobre la foto, con lo de afuera oscurecido).

**Mapa.**
- Cada sede (A, B, C y Base con «Con dirección») muestra el **mapa de Google embebido**, 16:9, con el pin en la dirección,
  y el botón **«Abrir en Google Maps»** (otra pestaña). Embed sin clave por texto (`google.com/maps?q=…&output=embed`,
  `loading="lazy"`) y el link oficial `maps/search/?api=1&query=…`, el mismo formato que ya arma la app. Debajo del
  iframe queda la lámina de siempre: si el mapa no carga, siguen la dirección y el botón.
- **La búsqueda va sin piso ni depto.** Los datos de ejemplo ahora separan `address` («Mendoza 3840») de `line2` («PB»,
  «3.º A»): la línea 2 se muestra pero no se manda a Google. Hoy la app los junta (`lib/clinic-site-logic.ts:452`) y los
  manda juntos a Maps (línea 460), lo que puede correr el pin.
- Las direcciones de ejemplo siguen siendo las de los consultorios ficticios (Rosario y Córdoba), no de Buenos Aires,
  para no romper el resto del prototipo.
- En Base el mapa hace que la pantalla pueda pasar el alto del celular (antes no tenía scroll): **decisión de Martin** si
  Base lleva mapa o solo el link «Abrir en Google Maps».
- `configuracion.html` suma la tarjeta **«Dónde queda»** (en los tres estados): buscador con sugerencias tipo Google
  Places (lista ficticia fija, con teclado: flechas, Enter, Escape), al elegir llena calle, número, localidad, provincia y
  CP; el piso o depto van aparte. Escribir sin elegir deja «Sin verificar». Abajo, un plano con el pin, arrastrable (o con
  las flechas): «¿El pin está bien? Si no, arrastralo hasta la puerta», «Volver al pin de la dirección» y «Ver en Google
  Maps».
- QA (Playwright, 1366 y 390): sin errores de consola ni scroll horizontal. En headless, dos mapas (C en escritorio y
  Base «Partida» en el celular) se pintaron a medias hasta un resize: el iframe medía bien (602 × 338) y el mapa de Google
  se redibujó entero al cambiar el tamaño; revisar en Chrome con ventana.
