# LAB-3 · Direcciones de landing — notas y recomendación

19-nov-2026 · Plan «GA» §5.1 (LAB-3). Prototipos, no código de producción.

## Qué hay en esta carpeta

| Archivo | Qué es |
|---|---|
| `index.html` | Portada: las tres direcciones con miniatura viva, intención, comparación y la tabla «efecto por efecto». |
| `direccion-a.html` | **A · Sobria / editorial.** Sección extra: Módulos (índice con lámina fija). JS propio, sin librería. |
| `direccion-b.html` | **B · Audaz.** Sección extra: Precios + oferta lanzamiento. GSAP 3.12.5 + ScrollTrigger (cdnjs). |
| `direccion-c.html` | **C · Libre, «La vuelta del día».** Sección extra: Precios como órbitas. JS propio, sin librería. |

Cada HTML es autocontenido (CSS, JS y SVG inline; solo sale a buscar Onest + JetBrains Mono y, en B, GSAP). Las
tres comparten el mismo **kit de escenas**: turnero en el celular, aviso push + mail, Recepción + pantalla de la
sala, cobro y caja del día. El kit está copiado dentro de cada archivo; la versión de referencia es la de A.

## Recomendación

**B como base, con dos préstamos de A y uno de C.**

1. **B es la que resuelve lo que pidió Martin.** Salir del marco cómodo, que cada sección tenga carácter propio y
   que el producto se vea: en B las escenas son lo más grande de la pantalla y no hay una sola grilla de tarjetas
   en lo prototipado. Es también la que mejor empuja la oferta lanzamiento (decisión 5 del plan) y la que más
   material deja para redes: cada panel de «Un día» ya es una pieza de Instagram.
2. **Sigue siendo un producto de salud.** Lo audaz está en la escala y en el color; las pantallas del producto se
   muestran tal cual son, con sus rótulos reales, sin deformar ni inclinar (salvo el sitio web de la oferta). No hay
   cifras ni testimonios inventados.
3. **A es la red de seguridad, no el destino.** Está muy bien resuelta y es la más barata de producir, pero es la
   que menos se aleja de «una landing prolija». La usaría como fuente de recursos para las secciones densas.
4. **C tiene la mejor idea de marca**, pero una landing que hay que «entender» vende peor que una que se lee de un
   vistazo. La idea vale más como relato de marca (logo en movimiento, video, cierre) que como estructura de toda
   la página.

### Qué mezclaría

| Sección de la home | De dónde sale | Nota |
|---|---|---|
| Encabezado | B | La píldora que se cierra al bajar. Mantener los links (C los reemplaza por el reloj: no lo haría). |
| Hero | B | Titular con el punto lima + la agenda que se sale de la caja. El titular de A queda como alternativa de copy. |
| Un día en tu consultorio | B + A | La tira de B (mazo en el celular) con el **reloj que corre** de A: hoy la hora de B es fija por panel. |
| Para cada rol | boceto de B | Acordeón horizontal con la pantalla de inicio de cada rol. |
| Módulos | **A** | El índice con lámina fija es la mejor salida para ocho módulos sin caer en tarjetas. Vestirlo con el color de B. |
| ¿Venís de otro sistema? | boceto de B | Escena nueva: la planilla que se ordena. |
| Sitio web + oferta | B | El bloque lima con el «$ 149.000 → $ 0». Es el momento más promocional de la página; que sea uno solo. |
| Seguridad y datos | **A** | Renglones con filete, sin íconos. El tema pide sobriedad: acá B tiene que bajar la voz. |
| Precios | B (+ C) | Renglones gigantes de B. De C tomaría solo el recurso «un punto por persona» (1, 5, 10) como marca chica en cada renglón. |
| Cómo empezás / Preguntas | A o B | Lista simple; no necesitan lucirse. |
| Cierre | **C** | El dial que engorda hasta ser el logo. Es el mejor final de los tres y conecta con LAB-1. |

Y fuera de la landing: la lectura **«la C es el día del consultorio; el punto, lo que sigue online»** debería
pasar a LAB-1 (logo en movimiento) y LAB-4 (sistema). Es un relato de marca que hoy no existe y sale del logo
tal como está, sin rediseñarlo.

### Qué le ajustaría a B antes de bajarla a sistema (LAB-4)

- **Dosificar el lima.** Hoy hay tres bloques lima a sangre (panel «Aviso», oferta, cierre). Dejaría dos: la oferta
  y uno más. Si el cierre pasa a ser el de C, el problema se resuelve solo.
- **La tira horizontal sin librería.** Rehacerla con `position: sticky` y una isla propia de 3 a 4 kB (ver abajo).
- **Pantallas bajas.** Con menos de ~700 px de alto los paneles quedan justos: definir un corte para pasar al mazo.
- **Tono.** «Te enterás al toque» es más coloquial que el resto del copy. Es intencional, pero es una decisión.

## Producción: qué pide cada una (medido en los prototipos)

| | JS propio (gzip) | Librería | Encaja en el contrato de hoy |
|---|---|---|---|
| A | 1,5 kB | ninguna | Sí. CSS/SVG + la isla «reveal» y un listener de scroll. |
| B | 2,3 kB | GSAP 28,1 kB + ScrollTrigger 17,6 kB = **45,7 kB** | No con la librería: supera los 10,7 kB libres de `/` y pide enmendar C-F7. Sí si la tira se rehace con JS propio en una isla diferida. |
| C | 3,5 kB | ninguna | Sí en peso (isla diferida), pero es la que más QA pide: iOS, repintado del fondo, pantallas bajas. |

- En las tres, cada escena es una **función de una variable CSS `--p` (0 → 1)**: el JS solo publica el avance y el
  CSS resuelve el resto. Sin JS, o con movimiento reducido, `--p` vale 1 y la escena queda en su estado final. Ese
  patrón es el que llevaría a `components/scenes/`: sirve igual con `animation-timeline: view()` dentro de
  `@supports` (lo que propone §5.2) y con un listener chico de respaldo.
- La tabla efecto por efecto está en `index.html`.
- Cosas de prototipo que **no** van a producción: `zoom` para agrandar escenas (cada escena se construye a su
  tamaño), Google Fonts por `<link>` (fuentes self-hosteadas), hex literales (tokens) y el elenco ficticio suelto
  (va a `lib/demo-data.ts`).

## Fidelidad al producto

- Estados del turno tal cual `status-tag.tsx`: «Pendiente», «Confirmado», «Hecho», «Ausente», «Pendiente de pago».
  Estados de Recepción tal cual `reception-state.ts`: «Por llegar», «En sala N'», «Llamado», «En atención»,
  «Atendido»; acciones «Llegó» y «Llamar». (El brief decía «En espera»: el rótulo real es «En sala».)
- Colores de estado con los valores de `--st-*` y `--rc-*` de `globals.css`. Agenda: barra = servicio, fondo =
  estado, profesional por avatar con iniciales.
- Turnero: «Elegí día y horario», «Tu turno», «Confirmar turno», «¡Turno confirmado!», «Seña pagada». Caja:
  «Cobrado hoy», «Por medio de pago», «Cobrado por profesional», Total / Destina / Recibe / Neto. Portal: «Hola,
  …», «Tu próximo turno», «Cambiar día y horario».
- Plata con el formato de `formatARS` («$ 29.900», con espacio).
- Elenco ficticio: Consultorio Almagro; Lic. Julia Paredes, Lic. Martín Sosa, Dra. Carla Benítez; pacientes con
  nombres argentinos corrientes. La caja cierra: 412.000 por medio de pago, por profesional y en el reparto.
- No se nombra WhatsApp. «En vivo» aparece solo dentro de la pantalla de la sala, donde el producto lo muestra.

## Lo que quedó flojo

- **Escenas.** Las tres muestran las mismas cinco del día. No hay una escena grande de historia clínica/fichas, de
  planes y ejercicios ni de importar pacientes: en A aparecen como fragmentos chicos dentro de Módulos.
- **A.** El margen izquierdo del hero queda liviano (lo llena un índice de la página). En el celular la lámina de
  Módulos va al 80 % y algunos textos de las figuras quedan chicos.
- **B.** El boceto del resto quedó en tarjetas: es lo más «plantilla» del archivo y no representa cómo deberían
  verse esas secciones. La hora de cada panel es fija (no corre como en A y C).
- **C.** El hero muestra poco producto (solo los avisos de la noche). Entre la noche y la mañana la mezcla de
  color pasa un momento por un azul grisáceo. En escritorio el texto del capítulo queda chico al lado del dial.
- **Verificación.** Todo se probó en Chromium (Playwright) a 390×844 y 1366×768, con y sin movimiento reducido.
  **Falta Safari en un iPhone real**, sobre todo para C (sticky + repintado del fondo) y para el mazo de B. Sin
  medición de rendimiento.
- **Copy.** Los titulares son propuestas de dirección de arte, no copy cerrado.

## Para decidir (Martin)

1. **Dirección.** ¿B como base con la mezcla de arriba, u otra combinación?
2. **Librería o JS propio para la tira de B.** Recomiendo JS propio en una isla diferida (sin enmendar C-F7).
3. **Hero azul.** B y C abren con fondo oscuro o saturado; la app es clara. ¿Está bien que la cara pública tenga
   más contraste que el producto, o el hero tiene que ser claro?
4. **Titular.** «Agenda llena. Cabeza libre.» (B) · «Del primer turno al cierre de caja.» (A) · «El consultorio
   cierra. La agenda sigue abierta.» (C). Se pueden cruzar con cualquier dirección.
5. **Precios: qué se ve primero.** Los prototipos abren en **mensual** (precio de lista) y la oferta invita a pasar
   a anual. ¿O conviene abrir en anual para que la oferta se vea sin tocar nada?
6. **Lo que la landing promete y hoy depende de otros bloques.** Antes de publicar hay que confirmar: precios
   cargados en Plataforma (hoy NULL); **prueba de 14 días en Consultorio y Clínica, pago anual y cobro del Sitio**
   (dependen de BIL); **Salas desde Consultorio** (WEB-0 0-E); cobros online con Mercado Pago y pantalla de TV
   (hoy apagados por flag en prod). El prototipo los muestra porque el brief los da como construidos.
7. **El logo.** La lectura «la C es el día, el punto lo online» funciona con el logo actual. ¿Se toma como relato
   de marca para LAB-1?

## Cómo se verificó

Script de Playwright (temporal, fuera del repo) que abre cada HTML por `file://` a 390×844 y 1366×768, baja por
tramos sacando una captura en cada posición (para ver las animaciones a mitad de camino), arma hojas de contacto,
saca la página completa con `prefers-reduced-motion: reduce`, y reporta errores de consola, pedidos fallidos y
desborde horizontal. Se revisaron las capturas de las tres direcciones y de la portada en los dos tamaños, más
los precios en modo anual de B y C.
