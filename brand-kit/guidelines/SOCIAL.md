# Plan de redes · Consultorio Online

MKT-1 · 19-nov-2026 · Plan «GA» §5.4. Es el plan de Instagram **reescrito con la identidad final** (Sello C, fondos Sky y
Navy, patrones aprobados, animaciones oficiales y tono profesional).

> **25-nov (MKT-4, copy final):** redes **sin montos ni %** (decisión 4 de la tanda WA2: «Pagando el año tenés descuento y
> tu sitio web bonificado. Mirá los precios en la web.»), prueba de **30 días sin tarjeta**, oferta **hasta el
> 31-03-2027**, turnero «desde tu sitio web y tu app» (no «tu link»), sin contador de pasos en los carruseles, leyenda
> solo donde hay prueba gratis u oferta y en banda fina, y sin la dirección web debajo del logo en los videos. Cómo se
> exporta y se lleva a Canva / CapCut: [`../ENTREGA.md`](../ENTREGA.md).

- **Parte de** [`investigacion-redes.md`](investigacion-redes.md) (MKT-0) y **no lo repite**: allá siguen valiendo la
  investigación, las normas, las zonas seguras y los textos largos de cada publicación. Acá está lo que cambió y lo que
  hay que producir. Cuando los dos documentos difieren, **manda este**.
- **Se ve en** [`prototipos/mkt-1-redes/index.html`](../prototipos/mkt-1-redes/index.html): la grilla de 9 (dos
  variantes) y los 6 posteos, en HTML, para aprobar antes de exportar. **Los videos** (los tres reels y las promos de
  §4b) se ven en [`prototipos/mkt-2-videos/index.html`](../prototipos/mkt-2-videos/index.html).
- **Grilla elegida (Martin, 19-nov): B «Ondas sobre Navy»** para arrancar; la A «Baldosa» queda para reusar. Las dos son
  base de publicaciones y de reels.
- Las reglas de marca (logo, color, tipografía, tono, precios) están en [`BRAND.md`](BRAND.md).

---

## 0. Qué cambió respecto del brief de MKT-0

| Tema | Brief de MKT-0 | Ahora |
|---|---|---|
| Logo | Pendiente (Sello C o CO) | **Sello C.** El concepto B «CO» de la grilla queda descartado. |
| Fondo de las piezas | Degradé de la baldosa en todas | **Sky profundo y Navy** en portadas y piezas de marca; **App claro con Bruma** detrás de las escenas; Claro para planes. El degradé de la baldosa queda para la grilla de 9 (que es el logo) y el avatar. |
| Patrones | No había | Ondas (portadas y oferta), Trama (datos), Cadena (pasos) y Bruma (detrás de pantallas, **sin punto lima sólido**). |
| Precios | Precio de lista en grande | **Sin montos ni % en redes** (25-nov). Los precios viven solo en la web (`/precios`); las piezas de planes dicen «Precios en la web». La regla del precio equivalente en grande ([`BRAND.md` §8](BRAND.md)) rige para la web. |
| Oferta | «Bonificado» | «Abonás el año entero. El sitio web queda bonificado.» Sin más detalle en la pieza (el detalle va en `/condiciones`). Vigencia: del día del push (M42d) al **31-03-2027**. |
| Tono | Con guiños («Bueno: la llenan tus pacientes») | **Claro y profesional.** Titulares que dicen qué es (tabla de [`BRAND.md` §7.1](BRAND.md)). |
| Titular de la marca | Bajada de `lib/brand.ts` | «Toda la gestión de tu consultorio, en un solo lugar.» (G5, bio y cierre de reels). |
| Reels | Cierre con «logo animado» | **A5** abre y **A6** cierra; **C2** para cierres donde el nombre es el mensaje. Escenas de producto de LAB-4. |
| Salas | En duda (Clínica o Consultorio) | **Desde Consultorio** (decisión 8). |
| IVA | «Precio sin impuestos nacionales» debajo | Precios finales, sin discriminar IVA mientras el titular sea monotributista (§2c). Lo confirma el contador. |

---

## 1. Cómo es una pieza

| | Regla |
|---|---|
| **Formato** | Feed: 1080 × 1350 (4:5). Reel e historia: 1080 × 1920. Zonas seguras en [`investigacion-redes.md` §1.2](investigacion-redes.md): en el feed, texto entre x 94 y 986 y entre y 60 y 1290. |
| **Fondo** | Uno de los cuatro de marca. Portada o pieza de marca: Sky o Navy con un patrón. Pantalla del producto: App con Bruma. Planes y tablas: Claro, Sky o Navy lisos. |
| **Diagonal** | Logo arriba a la izquierda, titular abajo a la izquierda, foco del patrón arriba a la derecha. En las piezas con escena, el titular va arriba y la pantalla abajo. |
| **Logo** | Lockup de 58 px de alto. `sobre-sky` en Sky, `sobre-navy` en Navy, `color` en App y Claro. |
| **Lima** | Un solo foco por pieza: el punto del patrón, **o** una etiqueta, **o** el botón del cierre. |
| **Titular** | Onest 800, 112 px (90 si pasa de dos líneas), terminado en el punto del acento. Hasta 3 líneas. |
| **Carrusel** | Contador arriba a la derecha («2/6»). La portada dice «Deslizá →». La última pieza cierra con un solo llamado a la acción. |
| **Pantallas** | Escenas de producto con el elenco ficticio de LAB-4 (Consultorio Almagro) y el rótulo **«Datos ficticios»** abajo a la izquierda. Nunca una captura con datos reales. |
| **Leyenda** | Toda pieza con precio, prueba gratis u oferta: banda navy de 112 px al pie con la leyenda en negrita ([`BRAND.md` §8.2](BRAND.md)). |
| **Datos a completar** | En el prototipo van con borde punteado: `[fecha de inicio]`, `[fecha de fin]`, `[fecha]` de vigencia de precios, el dominio y el usuario. **Una pieza no se exporta con un dato punteado.** |

---

## 2. La grilla de lanzamiento: nueve piezas que forman el Sello C

Es un **momento de lanzamiento, no una portada permanente**: con la décima publicación el logo se corre, y vuelve a
quedar entero cada vez que se suman tres ([`investigacion-redes.md` §1.3](investigacion-redes.md)).

### 2.1 Geometría (resuelta en el prototipo)

- El mosaico que muestra el perfil mide **3036 × 4050** (3 × 1012 por 3 × 1350): es vertical, no cuadrado.
- La C está centrada en G5, con **radio 900**, trazo de 487 y punto de radio 330. Es el Sello C **sin deformar**: conserva
  la apertura de 110°. Con ese radio el punto lima cae **entero dentro de G6**, a 64 px de la costura.
- Cada archivo es de 1080 × 1350: su ventana de 1012 más **34 px a cada lado que solo se ven en el feed**. En esos 34 px
  **el dibujo sigue** (el archivo vecino empieza 34 px antes). Así, en el perfil las piezas calzan sin salto y en el feed
  ningún trazo termina antes del borde. Es un ajuste al método del brief, que pedía dejar esos márgenes sin trazos.
- **Lo que no se pudo evitar:** los remates redondos de la C caen cerca de las esquinas donde se juntan G2, G3, G5 y G6
  (y G5, G6, G8, G9). Para sacarlos de ahí había que abrir la C unos 10°, y se prefirió no tocar el logo. En el perfil se
  ve bien; en G3 y G9 sueltas queda una porción del remate en una esquina.

### 2.2 Dos variantes

| | **A · Baldosa** | **B · Ondas sobre Navy** |
|---|---|---|
| Fondo | El degradé de la baldosa, de esquina a esquina | Navy, con un resplandor sky detrás de la C |
| Alrededor de la C | Nada | Las ondas de la C (el patrón aprobado) y dos aros finos alrededor del punto |
| Banda de abajo | Navy | Sky 700 |
| A favor | Es el logo, literal: el perfil se lee como el ícono de la app. La más simple de sostener. | Más contraste (blanco y lima sobre navy) y más textura: las piezas de las esquinas no quedan vacías cuando se ven sueltas. |
| En contra | G1, G3, G7 y G9 sueltas son casi un fondo liso. Abajo a la derecha el azul es claro y el texto blanco contrasta menos (3,6:1, alcanza para texto grande). | El perfil deja de ser azul: el azul de la marca queda en la banda y el resplandor. |

**Decidido (Martin, 19-nov): B para arrancar**; A queda para reusar. La recomendación de MKT-1 era A (el perfil **es** el
logo). Los videos de §4b ya usan el lenguaje de B.

### 2.3 Qué dice cada pieza

| Pieza | Tema | Titular | Bajada | Dónde va el texto |
|---|---|---|---|---|
| **G1** | Agenda | Tu día, de un vistazo. | Agenda por profesional: quién llegó y quién está en atención. | Arriba a la izquierda |
| **G2** | Turnero | Turnos online, desde tu sitio. | Tus pacientes eligen día y horario. Vos ajustás los parámetros. | Arriba (el arco ocupa la mitad de abajo) |
| **G3** | Para quién | Para quien atiende solo y para el consultorio con secretario/a. | Kinesiología, osteopatía, psicología, nutrición, medicina de consultorio. | Arriba a la izquierda |
| **G4** | Historia clínica | La historia clínica, ordenada. | Cada registro con su fecha y su autor. | En navy, **sobre el trazo blanco** de la C |
| **G5** | Marca | **Toda la gestión de tu consultorio, en un solo lugar.** | «Consultorio Online» arriba · «Gestión para consultorios de salud» abajo | En el hueco de la C |
| **G6** | Portal del paciente | Online. (**adentro del punto lima**, en navy) | Tus pacientes cancelan, reprograman y pagan desde el celular. | La bajada, debajo del punto |
| **G7** | Cobros | Cobrá la seña antes del turno. | Links de pago con Mercado Pago, cargos por ausencia y caja del día. | Abajo a la izquierda · banda: usuario |
| **G8** | Datos | Tus datos, cuidados. | Verificación en dos pasos, exportación y supresión a pedido. | Abajo · banda: dirección web |
| **G9** | Llamado a la acción | Probalo 30 días gratis. | Sin tarjeta. Link en la bio. | Abajo · banda: **leyenda legal** |

- **Banda de la fila de abajo:** de 112 px en G7 y G8 (usuario y dirección web). En G9 la leyenda va en una banda fina de
  68 px (5 % del alto, el piso de la norma) y en letra chica (25-nov).
- **«Secretaría» no va en redes** (25-nov, Martin): para el cliente se dice «secretario/a». En la app el rol sigue siendo
  «Secretaría» (ver §9).
- **Variante de G9 sin BIL** (si la prueba de 30 días todavía no funciona): «Conocelo: link en la bio.» y la banda con la
  dirección web, sin leyenda.
- **Textos de cada publicación y textos alternativos:** los de [`investigacion-redes.md` §3.1](investigacion-redes.md),
  con tres cambios: en G5 la primera línea pasa a ser «Consultorio Online: toda la gestión de tu consultorio, en un solo
  lugar.»; en G4 se va «Chau carpetas que no aparecen y archivos sueltos en el celular»; en G6 el texto alternativo es
  «Un punto verde lima sobre fondo azul con la palabra Online adentro».

### 2.4 Cómo se sube

1. **De abajo hacia arriba, de a tres:** día 1 G9 → G8 → G7 · día 2 G6 → G5 → G4 · día 3 G3 → G2 → G1. Al final de cada
   día queda una fila entera.
2. **Antes, en una cuenta privada de prueba:** las nueve, para mirar las costuras y el recorte real.
3. **Nada fijado** durante el primer mes (o exactamente tres publicaciones fijadas).
4. Después, **el feed siempre de a tres por semana**: el logo queda entero cada fin de semana.

---

## 3. Los seis posteos

Todos son carruseles a 4:5. Están completos en el prototipo, pieza por pieza. `[web]` es la página de condiciones.

### P1 · Planes (6 piezas)

| # | Fondo | Qué dice |
|---|---|---|
| 1 | Sky + Ondas · leyenda | **Elegí tu plan.** Tres planes y uno a medida. Probalo 30 días gratis: no te pedimos tarjeta. |
| 2 | Claro | **Individual** · 1 usuario · Para atender solo. · Agenda y turnero online · Avisos y recordatorios por WhatsApp · Historia clínica con fichas en PDF · Cobros, obras sociales y reportes · Portal del paciente · «Precios en la web · link en la bio». |
| 3 | Sky | **Consultorio** · hasta 5 usuarios · Para un equipo. · Todo lo del plan Individual · Agenda compartida con tu equipo · WhatsApp del consultorio o de cada profesional · Salas. |
| 4 | Navy | **Clínica** · hasta 10 usuarios · Para equipos más grandes. · Todo lo del plan Consultorio · Sala de espera con llamado · Pantalla de TV. |
| 5 | App + Bruma | **Libre.** A medida, para instituciones o necesidades especiales. Escribinos. |
| 6 | Navy + Ondas · leyenda | **Pagando el año, tenés descuento.** Y en Consultorio y Clínica, tu sitio web bonificado. Mirá los precios en la web. · Botón «Probalo 30 días gratis · link en la bio». |

- **Sin montos ni %** (decisión 4 de WA2). Las piezas 2 a 5 no llevan leyenda; la 1 y la 6 sí (prueba gratis y oferta).
- **WhatsApp:** la app lo trae en todos los planes (no hay módulo por plan), pero sale con `WHATSAPP_MODE=off` hasta que
  Meta apruebe. **P1 no se publica con la línea de WhatsApp hasta que esté en `live`**; si hay que salir antes, se saca
  esa línea en `_fuente/build.mjs`.
- Los puntos de cada plan se revisan contra `lib/saas-plans-public.ts` el día que se exporta.
- **Prueba:** hoy solo Individual tiene 30 días (Consultorio y Clínica en 0 hasta BIL); por eso las piezas dicen
  «Probalo 30 días gratis», nunca «todos los planes con prueba».
- **Texto de la publicación:**

> Planes de Consultorio Online: tres planes y uno a medida. Todos traen agenda, turnero online integrado a tu sitio,
> avisos por WhatsApp, historia clínica, cobros, reportes y portal del paciente; cambia cuántas personas usan la cuenta y
> algunas funciones para equipos. Pagando el año tenés descuento y, en Consultorio y Clínica, tu sitio web bonificado.
> Mirá los precios en la web. Probalo 30 días gratis: no te pedimos tarjeta.
>
> Condiciones en [web].
>
> #gestiondeconsultorios #softwaremedico #consultorio #turnosonline #historiaclinica

- **Texto alternativo (pieza 1):** «Carrusel de planes de Consultorio Online. Elegí tu plan: tres planes y uno a medida.
  Probalo 30 días gratis, sin tarjeta.»

### P2 · Oferta lanzamiento (3 piezas)

| # | Fondo | Qué dice |
|---|---|---|
| 1 | Sky + Ondas · leyenda | Etiqueta lima «Oferta lanzamiento» · Planes Consultorio y Clínica · **Pagás el año completo y tu sitio web va bonificado.** · Hasta el 31 de marzo de 2027. |
| 2 | App + Bruma · leyenda | **La página de tu consultorio.** Turnos, servicios, profesionales y contacto, con tus fotos y tus colores. · Escena del sitio. |
| 3 | Navy + Cadena · leyenda | **Tres pasos.** 1. Elegís el plan Consultorio o Clínica. 2. Abonás el año entero. 3. El sitio web queda bonificado. · Vigencia: del `[fecha de inicio]` al 31 de marzo de 2027. |

- **Texto de la publicación:**

> Oferta lanzamiento: si elegís el plan Consultorio o Clínica y abonás el año entero, el sitio web de tu consultorio queda
> bonificado. Mirá los precios en la web.
>
> Válida del [fecha de inicio] al 31 de marzo de 2027. Condiciones en [web].
>
> #gestiondeconsultorios #consultorio #softwaremedico #turnosonline #saludargentina

- Nunca «gratis» ni «para siempre». La fecha de inicio es el día en que corre M42d (el push): sin ella, no sale.

### P3 · Sitio web del consultorio (5 piezas)

| # | Fondo | Qué dice |
|---|---|---|
| 1 | Navy + Trama | **Tu consultorio, con página propia.** Tres niveles, según lo que necesites. |
| 2 | Claro | Nivel 1 · incluido en todos los planes · **Base.** Tu logo, tu nombre y los accesos para sacar turno e ingresar. |
| 3 | App + Bruma | Nivel 2 · pago único · **Sitio.** Turnos, servicios, profesionales, contacto y mapa. Tres estilos para elegir, con tus fotos y tus colores. |
| 4 | Sky + Bruma | Nivel 3 · a presupuesto · **Sitio PRO.** Dominio propio y diseño a medida, con tu identidad también en el portal del paciente. Escribinos. |
| 5 | Navy + Ondas | **Se configura desde la app.** En Configuración › Sitio web: tus textos, tus fotos y tus colores. |

- Sin monto: no lleva leyenda. No prometer «aparecer en Google». Texto de la publicación: el de
  [`investigacion-redes.md` §3.2 · P3](investigacion-redes.md), cambiando «por $149.000 una sola vez (o bonificado con la
  oferta lanzamiento)» por «con un pago único (mirá el precio en la web)».
- «Mapa»: el sitio muestra la dirección con el mapa de Google para abrir (prototipo SIT-0 del 25-nov; en la app es un
  ítem a planificar, ver `prototipos/sit-0-sitio/NOTAS.md`). Si sale antes de que esté en la app, se saca «y mapa».

### P4 · Turnero online (5 piezas)

| # | Fondo | Qué dice | Escena |
|---|---|---|---|
| 1 | Sky + Cadena | **Tus pacientes sacan turno desde tu sitio web.** Así funciona, paso a paso. | |
| 2 | Claro | Paso 1 · **Tu sitio ya trae el turnero.** El botón «Sacar turno» está en tu página. Y el mismo turnero va en tu bio o por WhatsApp. | El sitio Base |
| 3 | App + Bruma | Paso 2 · **Tu paciente elige.** Profesional, servicio, día y horario, desde el celular. | `turneroPick` |
| 4 | App + Bruma | Paso 3 · **Te llega el aviso.** Por mail y en el celular. El turno ya está en tu agenda. | `lockPush` |
| 5 | Navy + Ondas | **Vos decidís cómo se reserva.** Qué servicios, con cuánta anticipación y si se paga una seña. | |

- El mensaje es que el turnero **viene integrado al sitio del consultorio** (no es solo un link). Se sacó «Paga la seña»
  (25-nov). Texto de la publicación: el de [`investigacion-redes.md` §3.2 · P4](investigacion-redes.md), cambiando «desde
  tu link» por «desde tu sitio web».

### P5 · Portal del paciente (5 piezas)

| # | Fondo | Qué dice | Escena |
|---|---|---|---|
| 1 | Sky + Bruma | **Tus pacientes resuelven desde el celular.** Ven sus turnos, cancelan, reprograman y pagan. | |
| 2 | App + Bruma | **Ven lo que viene.** El próximo turno y los anteriores, en un solo lugar. | `portal` |
| 3 | App + Bruma | **Cancelan o reprograman.** Dentro del plazo que definas vos. | `mailTurno` |
| 4 | App + Bruma | **Pagan online.** La seña o el turno completo, con Mercado Pago. | `cobrosOnline` (cambiar por una del portal) |
| 5 | Navy + Ondas | **Lo instalan como una app.** Desde el navegador, sin pasar por la tienda. | Ícono en la pantalla de inicio |

- Texto de la publicación: el de [`investigacion-redes.md` §3.2 · P5](investigacion-redes.md), sin «Tus pacientes
  también tienen su app» en la imagen.

### P6 · Cobros (6 piezas)

| # | Fondo | Qué dice | Escena |
|---|---|---|---|
| 1 | Navy + Ondas | **Cobrá antes, durante y después del turno.** El circuito completo, de la seña a la caja. | |
| 2 | App + Bruma | Antes del turno · **La seña.** O el turno completo, con un link de pago de Mercado Pago. | `lockPush` |
| 3 | App + Bruma | Si no viene · **El cargo por ausencia.** Por ausencia o por cancelación tarde, según tu regla. | `cobrosOnline` |
| 4 | App + Bruma | En el consultorio · **El cobro del turno.** En efectivo, transferencia, tarjeta o Mercado Pago. Queda en la caja del día. | `cobro` |
| 5 | App + Bruma | Al cierre · **La caja y el reparto.** Qué entró, por qué medio y cuánto le corresponde a cada profesional. | `caja` |
| 6 | App + Bruma | A fin de mes · **Los reportes.** Ingresos, turnos y pacientes, exportables a Excel. | `reportes` |

- Texto de la publicación: el de [`investigacion-redes.md` §3.2 · P6](investigacion-redes.md), empezando por «Cobros, de
  la seña a la caja.» en lugar de «Cobros sin perseguir a nadie.».
- Montos ficticios en las escenas; métricas, nunca. Si se habla de devoluciones: «reintegro».

---

## 4. Los tres reels

**Están compuestos** (MKT-2, 19-nov) en [`brand-kit/video/`](../video/README.md) y se ven en
[`prototipos/mkt-2-videos/index.html`](../prototipos/mkt-2-videos/index.html). Las tablas de abajo son el guion; **los
tiempos reales están corridos al pulso** (un corte cada medio segundo, a 120 BPM, para que la música calce) y son los de
`video/cortes/<video>.json`: R1 dura 24,5 s, R2 26 s y R3 26,5 s. Lo que cambió del guion está en
[`video/README.md` §2](../video/README.md).

**Comunes a los tres**

- 1080 × 1920, 30 cuadros por segundo, sin voz en off. El texto en pantalla hace de subtítulo y va entre x 60 y 960 y
  entre y 250 y 1470.
- **Abre A5** (`logo-motion/a5-apertura-9x16.svg`, 3,7 s) y **cierra A6** (`a6-cierre-9x16.svg`, 4,6 s). Los dos dejan
  transparente la zona del video: se ponen encima.
- **El gancho va escrito sobre A5 desde el primer cuadro** (abajo, en blanco sobre el azul): la apertura hace de placa
  de título y el reel no arranca mudo. Si un reel retiene poco, probar la variante corta: A5 desde el segundo 1,5 (cuando
  la pantalla ya se encoge al sello).
- **Escenas de producto** de LAB-4 (`prototipos/lab-4-sistema/_fuente/scenes.mjs`): cada una se anima sola de principio a
  fin (2,6 s). Van sobre **App con Bruma**, con el rótulo «Datos ficticios» fijo abajo a la izquierda.
- Entre planos, corte seco. Una sola transición de marca por reel: el iris lima de A5 y el aro de A6.
- Si el cierre nombra la prueba gratis o un precio, **la leyenda legal se ve al menos 5 segundos**: el último cuadro de
  A6 se sostiene hasta completar 5,5 s con la banda al pie.
- Música con licencia comercial, **sumada afuera de Instagram** para que no aparezca el cartel de la canción: la guía
  está en [`video/README.md` §5](../video/README.md). Los videos se exportan sin sonido y se entienden sin él.
- En 9:16 la banda de la leyenda llega hasta el pie y **el texto va arriba** (entre y 1430 y 1545), donde no lo tapa la
  interfaz de Instagram.
- Portada (se elige al subir): el titular entre y 420 y 1500, sobre Sky con Ondas.

### R1 · «Tus turnos entran solos, en tu propia app» (24 s)

Nombre de trabajo en el plan: «Tu agenda se llena sola». El titular en pantalla baja la promesa a la mecánica.

| Tiempo | Plano | En pantalla | Texto |
|---|---|---|---|
| 0,0 a 3,7 | **A5.** La pantalla azul es la baldosa, el punto dibuja la C, se encoge al sello y el iris lima abre. | Texto abajo desde el primer cuadro | «Son las 23:47. Y entró un turno.» |
| 3,7 a 6,5 | `lockPush`: la pantalla bloqueada con el aviso «Nuevo turno online». Hora de la escena: 23:47. | App + Bruma | «Tus pacientes sacan turno desde tu sitio web.» |
| 6,5 a 9,5 | Dónde está el turnero: tres etiquetas (25-nov). | Claro | «Ya viene integrado en todo tu consultorio.» · En tu sitio web · En la app de tus pacientes · Y en tu bio o por WhatsApp |
| 9,5 a 13 | `turneroPick`: elige profesional y horario (se marca 10:30). | App + Bruma | «Eligen profesional, día y horario.» |
| 13 a 16 | `cobrosOnline`: la fila de la seña pasa a «Pagado». | App + Bruma | «Si la pedís, pagan la seña.» |
| 16 a 19 | `semana`: la semana de la agenda se va completando. | App + Bruma | «Y el turno aparece en tu agenda.» |
| 19 a 24,5 | **A6.** El aro lima se cierra, la C abraza el punto, sale el nombre (sin la dirección web debajo, 25-nov). Leyenda al pie los 5,5 s. | Sobre el último plano | «Turnos online, en tu propia app. Probalo 30 días gratis · link en la bio.» |

- Texto de la publicación: el de [`investigacion-redes.md` §3.3 · R1](investigacion-redes.md), sin «(bueno: la llenan tus
  pacientes, desde tu link)» y con «desde tu sitio web y tu app» en lugar de «desde tu link»: «Tus turnos entran solos,
  desde tu sitio web y tu app. Elegís qué se puede reservar…».

### R2 · «Tu consultorio en el celular» (25 s)

| Tiempo | Plano | En pantalla | Texto |
|---|---|---|---|
| 0,0 a 3,7 | **A5.** | Texto abajo | «Tu consultorio, en el celular.» |
| 3,7 a 7,5 | `miAgenda`: la agenda del día de una profesional; un turno pasa a «En sala». | App + Bruma, en marco de celular | «La agenda del día.» |
| 7,5 a 11 | `ficha`: la historia clínica con una ficha nueva. | App + Bruma | «La historia clínica.» |
| 11 a 14,5 | `cobro`: se elige «Transferencia» y queda «Pagado». | App + Bruma | «Los cobros.» |
| 14,5 a 18,5 | `portal`: el portal del paciente con su próximo turno. | **Sky** + Bruma (cambia el fondo: cambia el lado) | «Y del otro lado, tus pacientes.» |
| 18,5 a 21 | `stripAgenda` y `caja`, juntas, en dos tamaños. | App + Bruma | «En el celular, la tablet o la compu.» |
| 21 a 25,6 | **A6.** Sin precio ni prueba: no lleva leyenda. | | «Consultorio Online · link en la bio.» |

### R3 · «Tus datos, cuidados» (26 s)

Nombre de trabajo en el plan: «Tus datos, seguros». «Seguros» promete más de lo que se puede probar; «cuidados» es el
término de la landing. Sin precio ni oferta: no lleva leyenda. **Contrastar cada frase con `.docs/SECURITY.md` antes de
producir.**

| Tiempo | Plano | En pantalla | Texto |
|---|---|---|---|
| 0,0 a 3,7 | **A5.** | Texto abajo | «¿Dónde están hoy las historias clínicas de tus pacientes?» |
| 3,7 a 7,5 | Ingreso con código de verificación. | **Navy + Trama**, pantalla al centro | «Verificación en dos pasos.» |
| 7,5 a 11,5 | El consultorio con tres personas y su rol (25-nov: sin «Cada consultorio ve solo lo suyo»). | Navy | «Cada persona, lo que su rol necesita.» |
| 11,5 a 15 | `ficha`: una ficha «Compartida con vos» y otra «Solo vos». | App + Bruma | «La historia clínica la ve quien atiende.» |
| 15 a 18,5 | Exportación: el botón y el archivo que baja. | App + Bruma | «Exportás tus datos cuando quieras.» |
| 18,5 a 21,5 | Configuración › Archivados: algo se restaura. | App + Bruma | «Lo que eliminás se archiva. Y se puede restaurar.» |
| 21,5 a 26,1 | **C2** («la O encendida») sobre Navy, sin la dirección debajo (25-nov). | Navy | «Tus datos, cuidados. Más en la bio.» |

- R3 cierra con **C2 y no con A6**: es el reel de la marca, y el nombre es el mensaje.
- **Las escenas que faltaban** (verificación en dos pasos, consultorios y roles, exportación, Archivados y el marco de
  celular de R2) se construyeron en MKT-2 con las mismas reglas: están en `video/_fuente/videos.mjs`, no en LAB-4.

---

## 4b. Promos cortas y versiones para el feed

Videos de 16 segundos (8 compases de 120 BPM: 13 de composición, medio segundo de aire al principio y 2,5 s quietos al final para la música) con la estética de la grilla B (Navy, Ondas, resplandor sky y aros lima), para historias,
reels cortos y anuncios. Cierran con el lockup entrando con A1. Detalle y exportación en
[`video/README.md`](../video/README.md).

| Video | Dura | 9:16 | 4:5 (feed) | Leyenda | Qué dice |
|---|---|---|---|---|---|
| **Oferta lanzamiento** | 16 s | sí | sí | todo el video | «Pagás el año completo y tu sitio web va bonificado.» · la página del consultorio (sin precio) · tres pasos («Abonás el año entero.» «El sitio web queda bonificado.») y las dos fechas. |
| **Prueba gratis de 30 días** | 16 s | sí | sí | todo el video | El contador llega a 30 · «días gratis. Sin tarjeta.» · «Agenda, turnos online, historia clínica y cobros.» · «Probalo 30 días gratis.» |
| **Sitio web del consultorio** | 16 s | sí | no | no lleva (sin precio) | «Tu consultorio, con página propia.» · los tres niveles (Base, Sitio, Sitio PRO) · «Se configura desde la app.» |
| **Toda la gestión, en un solo lugar** | 16 s | sí | sí | no lleva | El titular de la marca, un renglón por pulso · la agenda y el turnero · el logo. |

- **La oferta no sale sin las dos fechas.** La de fin ya está (31-03-2027); la de inicio es el día del push (se carga en
  `video/_fuente/videos.mjs` › `DATOS.ofertaDesde` y se vuelve a renderizar).
- Ningún video nombra montos ni % (25-nov).
- La de la prueba gratis depende de BIL, igual que G9: si la prueba todavía no funciona, no se publica. Ya **no dice «en
  todos los planes»**: desde el 21-nov la prueba por defecto es la del plan Individual y Plataforma la configura por plan
  (si se confirma que vale en todos, se puede volver a sumar).

---

## 5. Plantillas recurrentes

Los campos variables de cada una siguen en [`investigacion-redes.md` §4](investigacion-redes.md). Acá, cómo se ve cada
una con la identidad final.

| Plantilla | Fondo y patrón | Receta | Ritmo |
|---|---|---|---|
| **Frase** | Navy + Ondas (foco abajo a la derecha) o Sky liso | Frase de 8 a 16 palabras en Onest 800, 90 px, con el punto final lima. Isotipo abajo a la izquierda. | 1 cada 2 semanas |
| **Consejo** (carrusel) | Portada Sky + Cadena; pasos en Claro; cierre Navy | Número del paso en JetBrains Mono dentro de un aro. Una idea por pieza. Cierre «Guardalo». | 1 por semana desde el mes 2 |
| **Novedad** | App + Bruma | Etiqueta lima «Nuevo», la escena de la función y la ruta en mono («Configuración › …»). | Cuando haya |
| **Funcionalidad de la semana** | Portada Sky o Navy + Ondas; pasos App + Bruma | El molde de P4: portada, 3 pasos con escena y cierre con las reglas. | 1 por semana |
| **Antes y después** | Arriba Claro (el «antes», en texto); abajo App + Bruma (la escena) | Antes y después **de la gestión**, nunca del paciente. Sin burlarse del «antes». | 1 cada 2 semanas |
| **Cuenta regresiva de la oferta** | Sky + Ondas, 9:16 | El número de días en JetBrains Mono, gigante; «Oferta lanzamiento» en la etiqueta lima; fecha de fin; leyenda. | Días −14, −7, −3 y −1 |
| **Caso de un consultorio** | Navy + Retícula de sellos (reserva) | Solo con consentimiento escrito. Sin cifras, sin datos de pacientes, sin honorarios. | Cuando haya consentimiento |

Plantillas HTML → PNG y la exportación de las 15 piezas: MKT-2.

---

## 6. Calendario de los primeros 30 días

Arranca un lunes. Una persona sola, 4 a 5 horas por semana con las piezas ya exportadas. **Feed de a tres por semana**
para que el logo quede entero cada fin de semana; sin publicaciones fijadas.

| Semana | Día | Feed | Historias |
|---|---|---|---|
| **1 · La grilla** | 1 · lun | **G9 → G8 → G7** (con 5 a 10 minutos entre cada una) | «Arrancamos» + sticker de link |
| | 2 · mar | **G6 → G5 → G4** | Encuesta: «¿Cómo das turnos hoy?» |
| | 3 · mié | **G3 → G2 → G1** | «La grilla está completa: mirá el perfil» |
| | 4 · jue | | Resultado de la encuesta + G2 |
| | 5 · vie | | Caja de preguntas: «¿Qué te gustaría que te mostremos?» |
| **2 · Turnos** | 8 · lun | **P4 · Turnero** | La pieza 3 de P4 + «mirá el posteo» |
| | 9 · mar | | Cómo se arma una escena con datos ficticios |
| | 10 · mié | **R1 · Tus turnos entran solos** | Compartir el reel |
| | 11 · jue | | Encuesta: «¿Pedís seña?» |
| | 12 · vie | **P5 · Portal del paciente** | |
| **3 · Cobros y sitio** | 15 · lun | **P6 · Cobros** | Resultado de la encuesta de la seña |
| | 16 · mar | | «Esto o aquello»: planilla o sistema |
| | 17 · mié | **R2 · Tu consultorio en el celular** | Compartir el reel |
| | 18 · jue | | Respuesta a una pregunta de la caja |
| | 19 · vie | **P3 · Sitio web** | La escena del Sitio + sticker de link |
| **4 · Planes y oferta** | 22 · lun | **P1 · Planes** | Cuenta regresiva de la oferta (día −14, si ya tiene fechas) |
| | 23 · mar | | Pregunta frecuente: «¿Qué plan me conviene?» |
| | 24 · mié | **R3 · Tus datos, cuidados** | Compartir el reel |
| | 25 · jue | | Encuesta: «¿Usás verificación en dos pasos?» |
| | 26 · vie | **P2 · Oferta lanzamiento** | La escena del Sitio + condiciones |
| **5** | 29 · lun | **Consejo:** «Cómo escribir tu política de cancelación» | Cuenta regresiva (día −7, si corresponde) |
| | 30 · mar | | Resumen del mes con links a las publicaciones |

- **Total:** 9 piezas de grilla + 6 posteos + 3 reels + 1 consejo = 19 de feed, y unas 16 historias.
- **Si en la semana 4 no están** los precios cargados, BIL, las fechas de la oferta, la página de condiciones y el OK
  del abogado ([`investigacion-redes.md` §0.1](investigacion-redes.md)): P1 y P2 se corren, y en su lugar van un
  «Consejo» y un «Antes y después». G9 sale con su variante sin prueba gratis.
- **Medir cada lunes, 10 minutos:** alcance, guardados, envíos por mensaje, visitas al perfil y toques en el link.

---

## 7. Perfil: bio y destacadas

| Campo | Qué va |
|---|---|
| **Foto** | `logo/png/avatar-instagram-1080.png` (la baldosa a sangre; Instagram la recorta en círculo). |
| **Usuario** | `consultorioonline` como primera opción. **Sin verificar disponibilidad**; alternativas en [`investigacion-redes.md` §6](investigacion-redes.md). |
| **Nombre** (es buscable) | «Consultorio Online \| Turnos y agenda» · si la app pide menos caracteres: «Consultorio Online · Turnos». |
| **Categoría** | Software. Cuenta de empresa. |
| **Bio, con BIL** | «Toda la gestión de tu consultorio, en un solo lugar: agenda, turnos online, historia clínica y cobros. Probalo 30 días, sin tarjeta.» (132 caracteres) |
| **Bio, antes de BIL** | «Toda la gestión de tu consultorio, en un solo lugar: agenda, turnos online, historia clínica, cobros y portal del paciente.» (123 caracteres) |
| **Enlaces** (el primero es el que se ve) | 1. Probar gratis (o «Conocer», antes de BIL) · 2. Planes y precios · 3. Oferta lanzamiento (condiciones) · 4. Seguridad y datos · 5. Ayuda y contacto. |

**Destacadas**, en este orden: **Empezá** · **Turnero** · **Portal** · **Cobros** · **Planes** · **Oferta** (mientras
dure) · **Seguridad** · **Novedades**.

- Portadas de 1080 × 1920 con el motivo centrado dentro de un círculo de 600 px: **fondo Sky y Navy alternados**, con un
  ícono blanco de trazo de 6,5/12 (el grosor relativo de la C) y **el punto lima como único acento**. «Oferta» es la
  única con fondo lima y el ícono en navy.
- En el prototipo las destacadas están solo insinuadas (un punto lima sobre Sky o Navy): los íconos son de MKT-2.

---

## 8. Cómo usar el kit con Canva y CapCut

### Canva

1. **Kit de marca › Logos:** subir de `logo/svg/` los cinco lockups y los cuatro isotipos. Tienen tres colores o
   menos: Canva los deja recolorear, **y no hay que hacerlo**.
2. **Kit de marca › Colores:** las tres paletas de [`tokens/paleta-canva.md`](../tokens/paleta-canva.md), pegando los
   HEX. Para tenerlos a mano en un diseño, subir `tokens/paleta-canva.png` y tomarlos con el cuentagotas.
3. **Kit de marca › Tipografías:** Onest para títulos (800) y texto (450 a 500); JetBrains Mono para rótulos. Si no
   aparecen, se suben los archivos de Google Fonts (subir fuentes es de Canva Pro).
4. **Fondos:** subir los PNG de `backgrounds/` (hay de 1080 × 1350, 1080 × 1920 y 1920 × 1080), ponerlos como fondo y
   **bloquearlos**. El logo y el texto van encima, con la diagonal de §1.
5. **Plantillas:** las piezas ya salen en PNG (`npm run redes:png`, ver [`../ENTREGA.md`](../ENTREGA.md)); cada PNG
   entra como fondo bloqueado y, si hace falta, el texto se edita arriba. La
   cuenta regresiva y la «funcionalidad de la semana» se arman con «Creación masiva» (una planilla, una pieza por fila).
6. **Lo que no se hace en Canva:** redibujar el logo, cambiar un degradé a ojo, usar las plantillas y los elementos de
   Canva sin transformar (Instagram le baja el alcance a lo reciclado) ni sumar una tercera tipografía.

### CapCut (o Edits, de Instagram)

1. **Exportar las animaciones:** `node brand-kit/logo-motion/render.mjs` deja una secuencia de PNG con transparencia por
   animación en `brand-kit/out/logo-motion/`. Con ffmpeg instalado deja además un `.webm` con transparencia y un `.mp4`;
   con `--mov`, un `.mov` con transparencia (el que mejor toma CapCut). Detalle en
   [`logo-motion/README.md`](../logo-motion/README.md).
2. **Armado:** el video en la pista de abajo; **A5 en una pista de arriba al principio** y **A6 al final**. Lo de
   adentro del aro lima es transparente: el video se ve a través.
3. **Fondo detrás de una pantalla:** un PNG de `backgrounds/` en 1080 × 1920 (Bruma en App claro).
4. **Texto:** Onest 800 en blanco o en navy, dentro de la zona segura. Subtítulos automáticos, corregidos a mano.
5. **Leyenda:** en reels con precio o prueba gratis, la banda navy con la leyenda los últimos 5 segundos o más.
6. **Cuidado:** nada de material con datos reales; música y plantillas solo con licencia comercial; no subir a Instagram
   un video con la marca de agua de otra aplicación.

Los reels y las promos ya están compuestos por código en [`video/`](../video/README.md) (HTML animado, sin Remotion):
CapCut o Canva quedan para **sumarles la música** ([`video/README.md` §5](../video/README.md)) y para piezas sueltas.
El texto ya está escrito en pantalla: no hacen falta subtítulos automáticos.

---

## 9. Antes de publicar

- [ ] El fondo es uno de los cuatro de marca y hay un solo foco lima.
- [ ] El logo es el que corresponde a ese fondo y tiene su área de respeto.
- [ ] El titular se entiende solo, está en voseo y no promete resultados de salud ni cifras.
- [ ] Lo importante cae en la zona segura (botón «Mostrar zona segura» del prototipo).
- [ ] Si muestra una pantalla: datos ficticios, rótulos reales y «Datos ficticios».
- [ ] Si la función es de un plan o de Kinesiología, lo dice.
- [ ] **Sin montos ni %** (25-nov). Si hay prueba gratis u oferta: leyenda en banda fina, vigencia (la oferta, con las
      dos fechas) y `/condiciones` publicada.
- [ ] «Secretaría» solo dentro de una pantalla de la app; en el copy de redes, «secretario/a».
- [ ] Si nombra WhatsApp: `WHATSAPP_MODE=live` en prod.
- [ ] No queda ningún dato punteado.
- [ ] Texto alternativo cargado y hasta 5 hashtags.
- [ ] Si es un video: la lista de [`video/README.md` §6](../video/README.md) (música con licencia o sin música, leyenda
      5 s o más, mirado en un celular).

**Datos que faltan para exportar (25-nov):** dominio final · usuario de Instagram · fecha de inicio de la oferta (el día
del push; la de fin es el 31-03-2027) · `/condiciones` publicada (tanda WA2, LEGC).
