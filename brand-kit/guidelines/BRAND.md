# Guía de marca · Consultorio Online

MKT-1 · 19-nov-2026 · Plan «GA» §5.4, con las decisiones de Martin de §2, §2b y §2c. Es la guía para quien arma una
pieza (una publicación, un mail, una placa, una pantalla) sin tener que abrir los prototipos. Lo que dice acá sale de lo
aprobado en LAB-1 (logo), LAB-2 (patrones) y LAB-4 (sistema visual y landing v2); el sistema navegable está en
[`prototipos/lab-4-sistema/sistema.html`](../prototipos/lab-4-sistema/sistema.html).

- Para redes, seguir con [`SOCIAL.md`](SOCIAL.md).
- Los archivos de los que habla esta guía están en `brand-kit/logo/`, `logo-motion/`, `tokens/` y `backgrounds/`
  (ver [`README.md`](../README.md)).

---

## 1. La idea

**La C del consultorio que se cierra con el punto lima del «online».** Todo el sistema sale de esas dos piezas: la C
(un trazo grueso, abierto hacia la derecha) y el punto. El punto es el único acento: cierra el logo, cierra los
titulares, marca la hora en la agenda y guía la carga.

- **Nombre:** Consultorio Online. Siempre las dos palabras, con mayúscula inicial en las dos. No se abrevia a «CO» en
  textos (la sigla existe solo como recurso gráfico de reserva).
- **Bajada:** «Gestión para consultorios de salud».
- **Titular de la marca:** «Toda la gestión de tu consultorio, en un solo lugar.»

---

## 2. Logo

El logo es el **Sello C** (decisión 10 de GA: se mantiene; el monograma CO quedó descartado como logo).

### 2.1 Versiones y cuándo va cada una

| Archivo (`logo/svg/` y `logo/png/`) | Qué es | Sobre qué fondo |
|---|---|---|
| `lockup-color` | Baldosa en degradé + «**Consultorio** Online» en navy y sky 700 | **Claro** y **App**. Es la versión principal. |
| `lockup-sobre-navy` | La misma baldosa, con el nombre en blanco y sky 300 | **Navy** y fotos o videos oscuros. |
| `lockup-sobre-sky` | Baldosa **blanca** con la C sky y el punto lima 500; nombre en blanco y sky 300 | **Sky**. Sobre el degradé Sky la baldosa de color se pierde (es el mismo azul): ahí va siempre esta. |
| `lockup-monocromo` | Una tinta navy, con el glifo calado | Impresión a una tinta, sellos, documentos en blanco y negro. |
| `lockup-negativo` | Una tinta blanca, con el glifo calado | Sobre una foto o un color que no es de la marca. |
| `isotipo-color`, `-sobre-sky`, `-monocromo`, `-negativo` | Solo la baldosa, con las mismas reglas | Donde no entra el nombre: ícono de app, avatar, esquina de un video, favicon. |
| `avatar-instagram` | La baldosa a sangre, 1080 × 1080 | Foto de perfil. Instagram la recorta en círculo: no lleva esquinas redondeadas. |
| `favicon` | La baldosa con el glifo al 84 % (igual a `app/icon.svg`) | Tamaños de 16 a 48 px. |

PNG con fondo transparente en 512, 1024 y 2048 px (de lado en los isotipos, de ancho en los lockups). Para Canva y
CapCut conviene el PNG de 2048; para la web y para imprimir, el SVG.

### 2.2 Construcción (no se redibuja: se usan los archivos)

- Baldosa cuadrada con radio de esquina de **14/48 del lado**. Degradé a 135°, de sky 700 (`#1f4fbe`, arriba a la
  izquierda) a sky 500 (`#5e92cc`).
- C blanca de radio 12 y trazo 6,5 (sobre una baldosa de 60), con una **apertura de 110°** hacia la derecha y remates
  redondos. Punto lima de radio 4,4, sobre la misma órbita que la C.
- Nombre en Onest: «Consultorio» en 700 y «Online» en 500, cuerpo de 0,6 del lado de la baldosa, separado 0,34 del
  lado, con interletra de −0,025 em. En los SVG está trazado: no depende de tener la tipografía.

### 2.3 Área de respeto

- **Alrededor del lockup o del isotipo: medio lado de baldosa libre** por los cuatro costados. Ahí no entra texto, ni
  el borde de la pieza, ni otra marca.
- **Sobre un patrón: un lado entero de baldosa** libre de formas fuertes (regla de LAB-2). Si el patrón ya tiene un punto
  lima grande, el logo va chico y en la esquina opuesta.
- En redes, el logo va **arriba a la izquierda**, dentro de la zona segura (a 94 px del borde lateral en una pieza de
  1080).

### 2.4 Tamaños mínimos

| Uso | Mínimo | Nota |
|---|---|---|
| Isotipo en pantalla | **24 px** de lado | Por debajo, usar `favicon` (glifo más grande): aguanta hasta 16 px. |
| Lockup en pantalla | **20 px** de alto de baldosa (≈ 128 px de ancho) | Más chico, el nombre baja de 12 px: va el isotipo solo. |
| Lockup en una pieza de 1080 px | **56 px** de alto de baldosa | Es el tamaño de las plantillas de redes. |
| Impreso | 6 mm de lado el isotipo; 30 mm de ancho el lockup | Sin verificar en imprenta: probar antes de una tirada. |

### 2.5 Usos incorrectos

- Cambiarle los colores, girarlo, estirarlo, inclinarlo o sacarle el punto.
- Usar la baldosa de color **sobre el fondo Sky** (se pierde) o el lockup de texto navy sobre un fondo oscuro.
- Reescribir el nombre con otra tipografía, en una sola palabra, todo en mayúsculas o con las dos palabras del mismo
  peso.
- Ponerle sombra, contorno, brillo o un fondo propio (un recuadro blanco detrás del lockup).
- Usar el punto lima **solo, sobre blanco** con el lima 300 (no se ve): sobre claro, el punto suelto es lima 500.
- Usar la C blanca del logo como forma de un patrón: en los patrones la C va siempre en un tono del fondo.
- Achicarlo por debajo de los mínimos o apoyarlo contra el borde de la pieza.
- Usar el monograma «CO» o las variantes B1, B2 y B3 de LAB-1 como logo: quedaron como exploración.

---

## 3. Color

Los valores salen de `app/globals.css` y están exportados en [`tokens/`](../tokens/) (`tokens.json`, `tokens.css` y la
paleta para Canva).

### 3.1 Paleta

| Color | HEX | Para qué |
|---|---|---|
| **Sky 700** | `#1F4FBE` | El azul de la marca. Fondo Sky, botones, links, «Online» del nombre sobre claro. |
| **Sky 800** | `#0F3781` | El final del degradé del fondo Sky. |
| **Navy 900** | `#0F1E33` | Fondo Navy, texto sobre claro, banda de la leyenda legal. |
| **Lima 300** | `#C8F564` | El acento. El punto del logo, el punto final de un titular, **un** botón o **una** etiqueta por pieza. |
| **Blanco** | `#FFFFFF` | Texto sobre Sky y Navy. La C del logo. |
| Sky 500 | `#5E92CC` | El final del degradé de la baldosa. Formas de los patrones sobre Sky. |
| Sky 300 | `#B5CFEC` | «Online» del nombre sobre oscuro. Texto secundario sobre Sky. |
| Sky 100 · 50 | `#E6EFFA` · `#F3F8FE` | Fondos de tarjeta y de campo sobre claro. |
| Navy 500 · 300 | `#3A4D6C` · `#6A7B96` | Texto secundario y rótulos sobre claro. |
| Lima 500 | `#8ECC30` | El punto lima sobre fondos claros. |
| Lima 700 | `#3D7010` | Texto verde sobre claro (6:1 sobre blanco). |

### 3.2 Los cuatro fondos de marca

| Fondo | Valor | Logo | Tinta | Cuándo |
|---|---|---|---|---|
| **Sky** (principal) | Degradé a 135° de `#1F4FBE` a `#0F3781` | `sobre-sky` | Blanco; secundario sky 300 | Portadas, heros, piezas de marca, oferta. |
| **Navy** (principal) | `#0F1E33` | `sobre-navy` | Blanco; secundario `#C6CFDD` | Cierres, seguridad, reglas, piezas de texto. |
| **App** (de apoyo) | Degradé a 165° de `#C7DBEF` a `#F2F6FC` | `color` | Navy | Detrás de una **escena de producto**. |
| **Claro** (de apoyo) | `#F7FAFE` | `color` | Navy | Lectura larga, tablas, planes. |

- **«Sky» como fondo es el profundo.** El degradé que termina en sky 500 es solo de la baldosa del logo (y de la grilla
  de 9 de Instagram, que es el logo agrandado).
- **Lima como fondo: solo el bloque de la oferta en la landing.** No hay patrones ni piezas de redes en lima pleno.
- **Un solo foco lima por pieza.** Si el patrón ya trae un punto lima, no se suma un botón lima; si hay una etiqueta
  lima, el patrón va sin punto o lejos.
- **El punto final:** los titulares terminan en un punto del color del acento, no en un punto tipográfico. Lima 300
  sobre Sky y Navy; sky 700 sobre Claro y App.

### 3.3 Legibilidad (medido en LAB-2)

| Fondo | Titular | Rótulo chico | Titular sobre el tono más fuerte de un patrón |
|---|---|---|---|
| App | 11,8:1 | 5,1 a 6,1:1 | 7,8:1 |
| Sky | 7,2:1 | 4,5:1 | 3,3:1 a tono pleno |
| Navy | 16,7:1 | 7,1:1 | 4,8:1 |

El punto flojo es **Sky**: nada de texto chico encima de una forma del patrón sin un velo del color del fondo detrás.
Nunca texto lima sobre blanco ni texto blanco sobre lima.

---

## 4. Tipografía

| | Familia | Pesos | Para qué |
|---|---|---|---|
| Texto y titulares | **Onest** (Google Fonts, licencia abierta) | 800 titulares · 700 destacados · 450 a 500 texto | Todo. |
| Datos | **JetBrains Mono** (Google Fonts, licencia abierta) | 400 · 500 | Rótulos en mayúsculas, precios, horas, direcciones web. |

- **Titulares:** Onest 800, interletra de −0,055 em, interlínea de 0,94. Frases cortas, en minúscula con mayúscula
  inicial. Nunca todo en mayúsculas.
- **Rótulos:** JetBrains Mono en mayúsculas, interletra de +0,08 em, precedidos por un punto del color del acento.
- **Precios:** en JetBrains Mono 500 con interletra de −0,07 em. El signo `$` va más chico y separado.
- **Mayúsculas sostenidas:** solo en los rótulos y en la leyenda legal.

Escala para una pieza de **1080 px de ancho** (publicación o reel):

| Nivel | Cuerpo | Peso | Nota |
|---|---|---|---|
| Titular | 112 px (90 px si pasa de dos líneas) | 800 | Hasta 3 líneas. |
| Bajada | 40 px | 450 | Hasta 3 líneas, 20 palabras como mucho. |
| Texto de lista | 32 a 40 px | 450 | |
| Rótulo | 24 px | 500 mono | |
| Leyenda legal | 25 px | 700, en mayúsculas | Banda navy de 112 px (el mínimo legal es 68). |
| «Datos ficticios» | 20 px | 400 mono | |
| **Mínimo** | **24 px** | | Por debajo no se lee en el celular (la excepción es «Datos ficticios»). |

---

## 5. Patrones

Cuatro aprobados y tres de reserva (decisión de §2b). Se generan con una sola función
(`prototipos/lab-2-patrones/index.html`, objeto `LAB2`); los fondos listos en PNG están en
[`backgrounds/`](../backgrounds/).

| Patrón | Qué es | Dónde va |
|---|---|---|
| **Ondas de la C** | La C con sus ecos, como ondas | El protagonista: portadas, hero, oferta. |
| **Trama de puntos** | El isotipo en semitono | Seguridad y datos. Entero en una portada; muy bajo, como textura de una sección. |
| **Bruma con grano** | Las ondas fuera de foco, con grano fino y una luz lima difuminada | El fondo callado: detrás de una escena de producto o de mucho texto. |
| **Cadena de trazos** | Las C enganchadas en un trazo continuo | Recorridos y pasos («cómo funciona»), bandas. |
| *Grilla de agenda* (reserva) | Los bloques de una agenda | La sección o la pieza que habla de la agenda. |
| *CO a escala* (reserva) | La sigla en contorno, gigante | Piezas de marca sin texto. |
| *Retícula de sellos* (reserva) | El isotipo repetido | Consultorios clientes, cabecera de mail. |

- **Colores:** Sky y Navy primero; App claro de apoyo. No hay patrones en lima.
- **La Bruma no lleva punto lima sólido** (§2c del plan): queda solo el difuminado. Vale para el patrón y para
  toda sección o pieza que la use.
- **La diagonal:** logo arriba a la izquierda, titular abajo a la izquierda, foco del patrón arriba a la derecha.
- **Detrás de una escena de producto va Bruma o un fondo liso.** Nunca Trama ni Cadena: compiten con la pantalla.
- **Velo bajo el texto:** si una forma pasa por debajo del titular, lleva detrás un degradé suave del color del fondo.
- **En la web, una sola Bruma por pantalla** (es la más pesada de pintar).

---

## 6. Movimiento

Las siete animaciones oficiales (decisión 10 de GA) están en [`logo-motion/`](../logo-motion/) como SVG animados; ahí
mismo `index.html` las muestra todas.

| | Animación | Dura | Dónde va |
|---|---|---|---|
| **A1** | Entrada: el punto dibuja la C y la cierra | 2,1 s, una vez | La primera vez que aparece la marca: inicio de sesión, portada, cierre de la landing. |
| **A2** | Latido: dos pulsos y un aro que se va | 2,9 s, loop | Lugares quietos y **sutiles**: una esquina de la app, la marca de agua de un video. Nunca dos a la vez. |
| **A4** | Carga: el punto guía y la C lo sigue | 1,5 s, loop | **El único indicador de carga**: botones, navegación, pantalla entera. |
| **A5** | Apertura de video: la pantalla es la baldosa, se encoge al sello y el punto se abre como un iris | 3,7 s | El comienzo de un reel o de un video de ayuda. |
| **A6** | Cierre de video: un aro lima se cierra hasta ser el punto, la C lo abraza y salen el nombre y la dirección | 4,6 s | El final de todo video. Con precio u oferta, la leyenda legal va en estos segundos. |
| **C1** | Wordmark «el punto escribe»: el punto recorre el renglón y deja el nombre | 3,4 s | El wordmark **principal**: encabezados, placas horizontales, portadas. |
| **C2** | Wordmark «la O encendida»: en dos líneas, la O se dibuja alrededor del punto | 3,5 s | Cierre de piezas verticales donde el nombre es el mensaje. |

**Lenguaje del movimiento**

- Cinco duraciones: micro 0,16 s · interfaz 0,32 s · entrada 0,7 s · marca 2,1 s · escena 2,6 s.
- Cinco curvas (en `tokens/tokens.css`): `salida` para lo que entra, `io` para cambios grandes, `calma` para interfaz y
  loops, `trazo` para la pluma del logo y `resorte` **solo para el punto lima**.
- El estado quieto de toda pieza es su estado final. Con «reducir movimiento» no se anima nada y se ve todo completo.
- El grano de la Bruma no se mueve.
- Un solo movimiento de marca por pantalla: si el logo se dibuja, el patrón está quieto.

---

## 7. Voz y tono

**Claro y profesional, sin canchereo.** Español rioplatense, de vos. Decimos qué hace el producto, con frases cortas.

### 7.1 Antes y después

| Antes (LAB-3 y el brief de MKT-0) | Ahora | Por qué |
|---|---|---|
| Agenda llena. Cabeza libre. | **Toda la gestión de tu consultorio, en un solo lugar.** | Dice qué es. El ritmo lo dan los renglones. |
| Te enterás al toque. | El aviso llega en el momento. | El mismo dato, sin modismo. |
| Reservan solos. | El paciente reserva online. | Sujeto claro: quién hace qué. |
| Tuyos. Completos. A salvo. | Los datos de tus pacientes, cuidados. | En seguridad, bajar la voz. |
| Una tarde. Tres pasos. | Empezás en tres pasos. | Sin prometer tiempos que no medimos. |
| Traé tus pacientes. | Importá tus pacientes y seguí trabajando. | El verbo del producto: «Importar». |
| Tu agenda se llena sola. (Bueno: la llenan tus pacientes.) | Tus pacientes sacan turno desde tu link. | Sin guiño ni promesa: la mecánica. |
| Dar turnos sin contestar mensajes. | Turnos online, con tu link. | Qué es, antes que la queja. |
| Tus pacientes también tienen su app. | Tus pacientes resuelven desde el celular. | No es una app de tienda: no lo insinuamos. |
| Chau carpetas que no aparecen. | La historia clínica, ordenada. | Sin «chau», sin burlarse de cómo trabajan hoy. |
| Cobros sin perseguir a nadie. | Cobrá la seña antes del turno. | La función, no la anécdota. |

### 7.2 Reglas

1. **Voseo siempre:** «probá», «elegís», «tenés». Nunca «usted» ni «tú».
2. **Primero qué es, después para qué sirve.** Un titular se entiende sin la bajada.
3. **Sin canchereo:** nada de «al toque», «olvidate», «chau planillas», signos de exclamación ni emojis en la imagen. En
   el texto de la publicación, a lo sumo uno o dos emojis y nunca en lugar de una palabra.
4. **Hablamos de gestión, nunca de salud.** Nada de resultados clínicos ni de la salud de quien lee («¿Te duele la
   espalda?»).
5. **Sin cifras inventadas.** Nada de «+500 consultorios», porcentajes de mejora ni «líder». Lo que se afirma se puede
   probar en el producto.
6. **Testimonios, solo reales** y con consentimiento escrito.
7. **Cada función con su alcance.** Si es de un plan o de un tipo de consultorio, se dice en el mismo lugar: Salas «desde
   Consultorio»; sala de espera y pantalla de TV «plan Clínica»; planes de tratamiento y ejercicios «Kinesiología y
   osteopatía».
8. **Los mismos nombres que la app.** Si el botón dice «Llegó», la pieza dice «Llegó».

### 7.3 Vocabulario

| Se dice | No se dice |
|---|---|
| seña | adelanto, reserva paga |
| link de pago | preferencia, cupón |
| reintegro | reembolso |
| Mercado Pago | MP, MercadoPago |
| En la app: Secretaría (con tilde, el rol). En redes y la web: secretario/a (25-nov, Martin) | «Secretaría» en el copy de redes, recepcionista |
| turnero integrado a tu sitio web y tu app | «tu link» como mensaje principal (el link existe, pero el turnero viene en el sitio) |
| turnero | agenda pública, booking |
| sitio web · Base · Sitio · Sitio PRO | sede (en la app «sede» es el lugar físico), landing del consultorio |
| bonificado (el Sitio con la oferta) | gratis, de regalo |
| historia clínica · ficha | expediente, HC |
| pantalla de TV | pantalla de la sala |
| archivar · restaurar | eliminar, borrar (salvo la supresión a pedido del paciente) |

**WhatsApp (25-nov):** los avisos y recordatorios por WhatsApp entran con la tanda WA2 y salen con `WHATSAPP_MODE=off`
hasta que Meta apruebe. Recién con `live` en prod se pueden nombrar en redes (P1 ya los nombra: no se publica antes) y
se saca WhatsApp de la lista de abajo y de `public-claims.test.ts`.

**No se promete** (lo frena un test de la app, `tests/unit/public-claims.test.ts`): integración con WhatsApp, Google
Calendar, factura electrónica, siglas de normas de seguridad, «servidores en Argentina», app en las tiendas, IA,
dictado, porcentajes de mejora, «+N consultorios», testimonios, escalas de dolor o evaluaciones. Decir que el link del
turnero **se comparte** por WhatsApp está bien (lo hace la persona); decir que el sistema **manda** mensajes por
WhatsApp, no.

---

## 8. Precios y ofertas: recaudos

Orientación para el equipo, **no asesoramiento legal**: antes de publicar un precio o la oferta, lo revisa el abogado. El
detalle de cada norma está en [`investigacion-redes.md` §1.4](investigacion-redes.md).

### 8.0 En redes, sin montos ni % (decisión 4 de la tanda WA2, 24-nov)

**Ninguna pieza de redes muestra montos ni porcentajes.** Se dicen los beneficios y se manda a la web: «Pagando el año
tenés descuento y tu sitio web bonificado. Mirá los precios en la web.» Así las piezas de planes no necesitan leyenda,
y los precios se cambian en un solo lugar (Plataforma › Precios), sin rehacer piezas. Las únicas excepciones son los montos
ficticios dentro de escenas rotuladas «Datos ficticios» (D-MKT-1). La leyenda sigue en las piezas con **prueba gratis u
oferta**.

### 8.1 Cómo se muestran los precios en la web (regla de §2b y §2c)

Los valores son los de la migración M42d (tanda WA2, con el ajuste de Martin del 29-nov): Individual $ 23.400, Consultorio
$ 78.900, Clínica $ 136.900 por mes; pagando el año, **15 % menos**; Sitio $ 149.000 por única vez; prueba de **30 días sin tarjeta** en Individual
(Consultorio y Clínica en 0 hasta BIL); oferta lanzamiento desde el día del push **hasta el 31-03-2027**. Son datos de
Plataforma: si cambian ahí, manda Plataforma.

| Plan | En grande: por mes, pagando el año | Más chico, **sin tachar** | Total por año |
|---|---|---|---|
| Individual · 1 usuario | **$ 19.890** | Precio regular: $ 23.400 por mes | $ 238.680 |
| Consultorio · hasta 5 usuarios | **$ 67.065** | Precio regular: $ 78.900 por mes | $ 804.780 |
| Clínica · hasta 10 usuarios | **$ 116.365** | Precio regular: $ 136.900 por mes | $ 1.396.380 |
| Libre | A medida | | |

- El precio grande lleva siempre al lado **«por mes, pagando el año»**. Sin esa aclaración, el número engaña.
- El precio regular **no se tacha**: va más chico o no se muestra.
- No decir «en todos los planes» por la prueba.
- **Sitio web:** con la oferta lanzamiento va **bonificado** (nunca «gratis») pagando el año en Consultorio o Clínica.
  En Individual se muestra el precio.
- Formato: `$ 67.065` (signo, espacio fino, punto de miles, sin decimales). Nunca «+ IVA»: son precios finales.

### 8.2 Lo que lleva toda pieza con prueba gratis u oferta

1. **La leyenda** «Para más información o limitaciones aplicables consulte en www.[web]/condiciones»: al pie, de lado a
   lado, en negrita, sobre una banda navy de **68 px** (el 5 % del alto de 1350, el piso de la norma) y en letra chica
   (18 px), sin mayúsculas sostenidas (25-nov, Martin: «bien chicos»). En video, **al menos 5 segundos** (Res. SIyC
   446/2025). Lo confirma el abogado.
2. Si algún día vuelve un precio a una pieza: precio final en pesos y, si el titular deja de ser monotributista,
   «PRECIO SIN IMPUESTOS NACIONALES» debajo en letra más chica (Res. SIyC 4/2025).
3. **La oferta, con fecha de inicio y de fin** a la vista (Ley 24.240, art. 7): no sale sin las dos.
4. **Una página de condiciones que exista** antes de publicar (`/condiciones`, tanda WA2 · LEGC).
5. El sitio al que lleva el link tiene que tener el **botón de arrepentimiento** y el **botón de baja** (Disp. 954/2025;
   tanda WA2 · LEGC).

### 8.3 Lo que no se hace

- Tachar el precio regular, o mostrar un «antes $ X».
- Decir «gratis» por el Sitio, o «para siempre» por la bonificación (cae con la baja, la falta de pago o al bajar a
  Individual).
- Publicar el precio grande sin «pagando el año».
- Sorteos, descuentos por tiempo limitado sin fecha, o «últimos lugares».
- Comparar precios con otra marca por su nombre.

---

## 9. Pendientes de esta guía

- Dominio final (los prototipos usan `consultorio-online.com`) y usuario de Instagram.
- El test `brand-kit-no-prices` (plan §13.3, MKT) está escrito: `tests/unit/ga-mkt-brand-kit-no-prices.test.ts`.
- Tamaños mínimos de impresión: sin probar en imprenta.
- Ícono «maskable» de la app con zona segura (lo arrastra LAB-1).
- El test de sincronía entre `tokens/tokens.json` y `app/globals.css` (`tests/unit/brand-kit-sync.test.ts`, plan §5.4) no
  está escrito: es de la raíz del repo y esta sesión solo escribe en `brand-kit/`.
