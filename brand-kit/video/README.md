# Videos cortos para reels y promos

MKT-2 · 19-nov-2026, MKT-3 · 20-nov-2026 y MKT-4 · 25-nov-2026 (copy final: sin montos ni %, sin la dirección web
debajo del logo, turnero «en tu sitio y en tu app», R3 sin «Cada consultorio ve lo suyo», oferta hasta el 31-03-2027) · Plan «GA» §5.4 y §13. Diez videos compuestos por código, **sin sonido** (la música
se suma después en un editor: §5), con la estética de la grilla B «Ondas sobre Navy» y las escenas de producto de LAB-4.
Cada uno tiene **aire** al principio y al final y dura un número entero de compases de 120 BPM, para que la pista entre,
salga con un fundido y no corte nada.

Se ven todos juntos, en loop y con pausa, en
[`prototipos/mkt-2-videos/index.html`](../prototipos/mkt-2-videos/index.html). Los guiones de los reels están en
[`guidelines/SOCIAL.md` §4](../guidelines/SOCIAL.md) (con los tiempos de antes del aire: acá mandan los de `cortes/`).

## 1. Qué hay

Los MP4 quedan en `brand-kit/out/video/<video>.mp4` (ignorado por git: se regeneran con `render.mjs`, §3).

| Video | Formato | Dura | Leyenda | Qué es |
|---|---|---|---|---|
| `r1-turnos-online` | 9:16 · 1080 × 1920 | 26 s (13 compases) | de 19,5 a 26 (6,5 s) | R1 · «Tus turnos entran solos, en tu propia app» (el «Tu agenda se llena sola» del plan). Abre A5, cierra A6. |
| `r2-consultorio-en-el-celular` | 9:16 | 28 s (14) | no lleva | R2 · «Tu consultorio, en el celular». Abre A5, cierra A6. |
| `r3-datos-cuidados` | 9:16 | 28 s (14) | no lleva | R3 · «Tus datos, cuidados» (el «Tus datos, seguros» del plan: «seguros» promete de más). Abre A5, cierra con C2 sobre Navy. |
| `promo-oferta-lanzamiento` | 9:16 | 16 s (8) | todo el video | Oferta lanzamiento: abonás el año entero y el sitio web queda bonificado, sin montos ni %. Vence el 31-03-2027; **le falta la fecha de inicio** (el día del push). |
| `promo-prueba-30-dias` | 9:16 | 16 s (8) | todo el video | Prueba gratis de **30 días**, sin tarjeta. |
| `promo-sitio-web` | 9:16 | 16 s (8) | no lleva | El sitio web del consultorio y sus tres niveles (sin precio). |
| `promo-toda-la-gestion` | 9:16 | 16 s (8) | no lleva | «Toda la gestión de tu consultorio, en un solo lugar.» |
| `promo-oferta-lanzamiento-4x5` | 4:5 · 1080 × 1350 | 16 s (8) | todo el video | La oferta, para el feed. |
| `promo-prueba-30-dias-4x5` | 4:5 | 16 s (8) | todo el video | La prueba gratis, para el feed. |
| `promo-toda-la-gestion-4x5` | 4:5 | 16 s (8) | no lleva | La pieza de marca, para el feed. |

Todos a 30 cuadros por segundo, H.264 (perfil High), BT.709, sin pista de audio. La promo del sitio no tiene versión 4:5:
depende de la pantalla alta.

```
video/
  <video>.html          una composición por video (generada: no se edita a mano)
  cortes/<video>.json   los cortes y acentos de cada una, para calzar la música
  render.mjs            HTML → cuadros PNG → MP4
  _fuente/
    videos.mjs          QUÉ dice cada video: planos, textos, tiempos, el aire (AIRE) y los datos a completar (DATOS)
    kit-video.mjs       el reloj (`seek`), el CSS y las piezas compartidas
    build.mjs           arma los HTML, los cortes y el prototipo
    png-a-mp4.swift     el codificador de MP4 de macOS, para cuando no hay ffmpeg (§3)
```

Nada se copia de LAB-4 ni de `logo-motion/`: las escenas, los patrones, `kit.css` y los SVG de A5, A6 y C2 se **importan**.
Si allá cambia una escena o una animación, se vuelve a correr `build.mjs` y los videos quedan al día.

## 2. Cómo se ven y cómo se cambian

```
node brand-kit/video/_fuente/build.mjs        # desde la raíz del repo (o: npm run video, en brand-kit/)
```

- **Verlos:** abrir `prototipos/mkt-2-videos/index.html`. Cada video tiene pausa, barra, y `−½` / `+½` para moverse de a
  un pulso (medio segundo). «Mostrar zona segura» dibuja la zona de texto y, en 9:16, la línea de los 340 px de abajo.
- **Uno solo:** abrir `video/<video>.html`. Espacio pausa; las flechas mueven un pulso; con mayúscula, un cuadro.
  `?t=6500` lo deja quieto en ese milisegundo y `?safe=1` muestra la zona segura.
- **Cambiar un texto o un tiempo:** `_fuente/videos.mjs`. Los renglones están cortados a mano (un render no puede
  depender de dónde corta el navegador): si un texto crece, se reparte en más renglones o se le pasa un tamaño menor
  (`{ c: 'm' }`).
- **Datos a completar:** el objeto `DATOS` de `videos.mjs` (dominio y fecha de inicio de la oferta; la de fin ya está). Con las fechas vacías la
  promo de la oferta las muestra con borde punteado, y `build.mjs` y `render.mjs` avisan. **Un video con un dato
  punteado no se publica.**

### Cómo está hecho

- **Una línea de tiempo determinística.** Todas las animaciones son CSS y están en pausa; `seek(ms)` las lleva a mano a
  ese instante. Un cuadro depende solo de `ms`: dos renders dan exactamente lo mismo.
- **Aire (MKT-3).** El reloj del video (`now`) y el de la composición (`t`) están corridos: los primeros 0,5 s muestran
  el primer cuadro quieto y, al terminar la composición, el último cuadro queda quieto hasta el final (`AIRE` en
  `videos.mjs`; el motor en `kit-video.mjs`). Los planos se escriben en el tiempo de la composición; `cortes/` y el
  prototipo usan el del video entero.
- **Planos con corte seco** (`data-at` / `data-end`). Las únicas transiciones de marca son el iris de A5 y el aro de A6.
- **El gancho va escrito sobre A5 desde el primer cuadro:** blanco sobre el azul y, cuando la pantalla se encoge al
  sello, navy sobre el fondo claro. El iris lima lo borra.
- **Escenas de producto** de LAB-4 con su elenco ficticio (Consultorio Almagro) y el rótulo «Datos ficticios». Cuatro
  pantallas son nuevas, con las mismas reglas: verificación en dos pasos, consultorios y roles, exportación y
  Archivados (las que SOCIAL.md daba por faltantes), más el marco de celular.
- **Fondos:** Navy con Ondas, el resplandor sky y los aros lima (grilla B) en portadas, cierres y promos; App con Bruma
  detrás de las pantallas. La Bruma va sin punto lima sólido.

### Decisiones que cambian algo respecto de las piezas quietas

| Tema | Qué se hizo | Por qué |
|---|---|---|
| Tiempos del guion | Corridos al pulso: A5 termina en 4,0 (no 3,7), los planos cortan en 7 / 10 / 12,5… | Para que la música calce sin editar (§5). Con el aire, todo corre medio segundo: el iris cae en 3,5. |
| Leyenda en 9:16 | La banda navy **llega hasta el pie** (de y 1400 a 1920) y el texto va arriba, entre y 1430 y 1545. | Una banda de 112 px pegada al pie queda debajo de la descripción y los botones de Instagram: no se leería. **Lo valida el abogado**, igual que el resto de la leyenda. |
| Leyenda en las promos | Todo el video (16 s), no solo el final. | La norma pide 5 s o más; en un video corto es más simple y más seguro dejarla siempre. |
| Promos de 16 s (MKT-3) | Eran de 8 a 10 s. No se sumaron pantallas: cada plano tiene más tiempo de lectura y el cierre queda quieto 5 s. | El plan pide piezas de 15 a 30 s, y la letra chica de la oferta no se leía en 10 s. |
| Prueba gratis (MKT-3) | 30 días (eran 14) y ya no dice «en todos los planes». | Decisión de Martin del 21-nov. Por defecto la prueba es la del plan Individual y Plataforma la configura por plan: hasta confirmar que vale en todos, no se promete. |
| El contador de la prueba | Llega a 30, entra con un fundido (no muestra un «1» quieto durante el aire) y pasó de JetBrains Mono a Onest 800 con cifras tabulares. | El 0 de la mono trae un punto adentro: a 560 px se leía «3O·», y la variante sin punto no viene en Google Fonts. |
| «Datos ficticios» | En el renglón de la marca, arriba a la derecha (en las piezas quietas va abajo a la izquierda). | Abajo lo pisa el celular que entra desde el pie. |
| R1, plano de la agenda | La tira del día donde cae el turno nuevo (`stripAgenda`), no la semana. | El guion decía `semana`; a tamaño de celular la tira se lee y la semana no. |
| R1, plano del turnero | El celular con día y horario (`phoneTurnero`), sin la pantalla «¡Turno confirmado!». | Esa pantalla ya muestra la seña pagada, que es el plano siguiente. |
| Zona segura | Texto entre x 60 y 960 y entre y 250 y 1470; nada que importe por debajo de y 1580. | [`investigacion-redes.md` §1.2](../guidelines/investigacion-redes.md). Los celulares que entran desde abajo sí pasan esa línea: lo que importa de la pantalla queda arriba. |

## 3. Cómo se exportan

```
node brand-kit/video/_fuente/build.mjs             # primero: arma los HTML y los cortes   (npm run video)
node brand-kit/video/render.mjs                    # los diez MP4                           (npm run video:render)
node brand-kit/video/render.mjs r1 promo-prueba    # solo los que empiecen así
node brand-kit/video/render.mjs r1 --hoja          # suma una hoja de cuadros, uno cada medio segundo
node brand-kit/video/render.mjs r1 --desde=10 --hasta=13 --hoja    # solo un tramo, para revisar un plano (sin MP4)
node brand-kit/video/render.mjs r1 --cuadros       # además del MP4, la secuencia PNG entera
```

Se corre desde la raíz del repo (usa el Playwright de ahí) y **necesita internet** para las tipografías: si no cargan,
avisa y ese render no sirve. Tarda unos 0,4 s por cuadro (un reel, unos 6 minutos; los diez, unos 35 minutos en serie).
Se pueden correr dos o tres a la vez, con nombres distintos, en terminales separadas (el 20-nov se hizo así, en tres
tandas de unos 15 minutos). Deja todo en `brand-kit/out/video/`, que git ignora:

- **`<video>.mp4`**: H.264 perfil High, `yuv420p`, BT.709, 30 cuadros por segundo, sin pista de audio. Una promo pesa
  de 10 a 16 MB y un reel de 35 a 40 MB.
- **Con `--hoja`:** `<video>-hoja.jpg`.
- **Con `--cuadros`** (o si no hay con qué codificar): `<video>/<video>-0001.png`… Pesan: un cuadro va de 0,8 MB (Navy)
  a más de 2 MB (Bruma, por el grano); un reel entero son 1 a 1,5 GB.

**Con qué codifica.** Los cuadros van de la captura al codificador por un caño, sin pasar por el disco:

1. **ffmpeg**, si está en el PATH (libx264, CRF 20; `--crf=18` para más calidad).
2. Si no, **en macOS, el codificador del sistema** (AVFoundation y VideoToolbox): `render.mjs` compila
   [`_fuente/png-a-mp4.swift`](_fuente/png-a-mp4.swift) con `swiftc` la primera vez (unos 10 s) y deja el binario en
   `out/video/.bin/`. Necesita las herramientas de línea de comandos de Xcode, que ya estaban en esta máquina: **no se
   instaló nada**. Pide 16 Mb/s (`--mbps=20` para más); VideoToolbox usa menos en los planos lisos (las promos salieron a
   5-7 Mb/s y los reels a 11 Mb/s promedio, sin bloques visibles).
3. Si no hay ninguno de los dos, quedan las secuencias PNG. El ffmpeg que trae Playwright no sirve: solo sabe hacer WebM.

Los diez MP4 del 20-nov se hicieron con el codificador de macOS (no hay ffmpeg en esta máquina). Se revisaron abriéndolos
con AVFoundation (códec, tamaño, duración, sin audio) y comparando un cuadro decodificado con el HTML: mismo navy, mismo
lima, texto nítido.

**No se suben videos ni secuencias a git**: lo que se versiona es el código que los genera.

## 4. Los cortes (`cortes/<video>.json`)

Todo está sobre una grilla de **120 pulsos por minuto**: un pulso cada **0,5 s (15 cuadros)**. Cada archivo lista, en
orden, lo que pasa en cada pulso:

```json
{ "t": 7, "cuadro": 210, "codigo": "00:07:00", "pulso": 15, "tipo": "corte", "que": "El link del consultorio" }
```

- `tipo`: **`corte`** (cambia el plano) · **`acento`** (cambia algo adentro del plano: entra un aviso, un turno pasa a
  «Pagado») · **`marca`** (animación del logo: A5, el iris, A6) · **`aire`** (empieza o termina un tramo quieto).
- `aire_inicio_s` y `aire_final_s`: cuánto dura el cuadro quieto del principio y del final.
- `codigo` es minutos : segundos : cuadros. `pulso` es el número de pulso contando desde 1 (el 1 es el cuadro 0).
- `leyenda`: desde y hasta cuándo se ve, y cuántos segundos.
- Los únicos tiempos fuera del medio segundo son los seis números del código de R3 (uno cada 0,25 s).

### Puntos de corte sugeridos para la música

Tiempos del video entero (con el aire), en segundos. **Entrada:** el primer golpe de la pista en el cuadro 0; el medio
segundo de aire es para que la música arranque antes del primer movimiento. **Golpes fuertes:** donde conviene que la
pista tenga un acento (un cambio de sección, un platillo). **Fundido:** desde dónde bajar la música; el video ya está
quieto y termina en una barra entera.

| Video | Dura | Golpes fuertes (cortes de plano) | Logo | Todo quieto desde | Fundido sugerido |
|---|---|---|---|---|---|
| R1 | 26 s · 13 compases | 3,5 (iris) · 7,5 · 10,5 · 13 · 16 | A6 en 19,5 (entra la leyenda) | 24 | 24 → 26 |
| R2 | 28 s · 14 compases | 3,5 (iris) · 8 · 11,5 · 15 · 19 | A6 en 21,5 | 26 | 26 → 28 |
| R3 | 28 s · 14 compases | 3,5 (iris) · 8 · 12 · 15,5 · 19 | C2 en 22 (el punto se enciende en 23,5) | 26 | 26 → 28 |
| Oferta (9:16 y 4:5) | 16 s · 8 compases | 4 · 8 | A1 en 7,7 | 11,5 | 13,5 → 16 |
| Prueba 30 días (9:16 y 4:5) | 16 s · 8 compases | 4,5 · 8,5 | A1 en 8,2 | 11 | 13,5 → 16 |
| Sitio web | 16 s · 8 compases | 3,5 · 8,5 | A1 en 8,2 | 11 | 13,5 → 16 |
| Toda la gestión (9:16 y 4:5) | 16 s · 8 compases | 5 · 9 | A1 en 8,7 | 11 | 13,5 → 16 |

- **Corte limpio:** los videos no tienen fundido a negro ni de entrada ni de salida; el primer y el último cuadro son
  cuadros de verdad. Si el editor agrega una transición al principio o al final, sacarla.
- Si la pista dura más que el video, **cortarla en la barra del final** (26 o 28 s en los reels, 16 en las promos) con
  el fundido de la tabla. No estirar el video para que entre la música.
- En los reels, los primeros 3,5 s son A5 con el gancho escrito: conviene que la pista no tenga ahí su parte más fuerte,
  y que el iris (3,5) coincida con el arranque de la sección principal.

## 5. La música: cómo sumarla sin que se vea el cartel de la canción

Los videos se entienden **sin sonido** (todo está escrito en pantalla): la música es un plus, no una necesidad.

### El problema

Cuando la música se elige **desde Instagram** (el editor de reels o el sticker de música de las historias), Instagram
muestra el nombre de la canción y del artista sobre el video, y en las historias pone el sticker. No conozco una forma
de sacarlo usando esa biblioteca. Además, según la investigación de MKT-0, una cuenta de empresa ve una biblioteca más
chica que una personal, y una pieza que vende algo con una canción comercial es un riesgo de derechos.

### La alternativa: subir el video ya con el audio adentro

1. **Conseguir una pista con licencia** para uso comercial en redes (opciones abajo) y **bajarla como archivo**.
2. **Editar afuera de Instagram** (CapCut o Canva): poner el MP4 y la pista, y exportar un solo video con audio.
3. **Subirlo a Instagram sin elegir música.** Instagram lo publica como **«Audio original»** de la cuenta: se ve el
   nombre de la cuenta, no el de una canción.

Otra opción, igual de válida: publicarlos **sin música**.

### En CapCut

1. Proyecto nuevo en **9:16** (o 4:5 para las versiones de feed), a **30 cuadros por segundo**. Importar el MP4.
2. Agregar el audio **desde el archivo que bajaste** (no desde la biblioteca de sonidos de CapCut, salvo que esa pista
   diga expresamente que sirve para uso comercial).
3. Alinear el **primer golpe de la pista con el cuadro 0** del video. Con una pista de **120 BPM** todos los cortes caen
   solos; revisar dos o tres de la tabla de §4 (por ejemplo, el iris del segundo 3,5 y el corte del 7,5 en R1).
4. Bajar el volumen si hace falta, cortar la pista al largo del video y hacerle el **fundido de salida** de la tabla de
   §4 (unos 2 s, sobre el cuadro quieto del final).
5. Exportar a **1080p, 30 cuadros por segundo**. Antes, **borrar el clip final con el logo de CapCut** que la app agrega
   sola: Instagram le baja el alcance a un video con la marca de otra aplicación.

### En Canva

1. Diseño nuevo de video en 1080 × 1920 (o 1080 × 1350). Subir el MP4 y ponerlo a página completa.
2. Subir la pista (o elegir una de Canva: ver «lo que no sé», abajo) y arrastrarla a la línea de tiempo, con el primer
   golpe en el cuadro 0.
3. Recortarla al largo del video, con fundido de salida. Descargar en **MP4**.

### Qué pista elegir

- **Tempo: 120 BPM** (las bibliotecas suelen dejar filtrar por tempo). También sirve una pista de **60 BPM**: cada
  golpe son dos pulsos del video. Si la pista que gusta está en 118 o en 124, lo más simple es **cambiarle la velocidad
  a la música** (un 2 o 3 % no se nota), nunca al video.
- **Sin voz** y sin cambios bruscos: tiene que acompañar durante la leyenda, que es lo último que se ve.
- **Una sola pista para todo** (o dos): que los reels suenen a la misma marca.
- Duraciones, en compases de 4 tiempos a 120 BPM (2 s cada uno): R1 13 compases · R2 y R3 14 · las promos 8. Todos
  terminan en una barra entera.

### Derechos: lo que hay que cuidar

- **Guardar la prueba de la licencia** de cada pista (el comprobante o el PDF) junto con el proyecto. Si Instagram
  silencia un video o llega un reclamo, es lo único que sirve.
- **Mirar para qué plataformas vale la licencia.** Hay licencias que valen solo dentro de una plataforma: un video con
  esa pista no se puede reusar en otra.
- **«Libre de derechos» no es «gratis» ni «sin condiciones»**: quiere decir que se paga una vez (o nada) y no por cada
  uso, pero cada biblioteca pone sus límites (uso comercial sí o no, atribución sí o no).
- **Subir el audio adentro del video no lo vuelve tuyo.** Instagram reconoce canciones conocidas aunque vengan en el
  archivo y puede silenciar el video, bajarle el alcance o darlo de baja. Que diga «Audio original» es solo una
  etiqueta.
- **Nada de canciones conocidas** (ni «un pedacito»): la cuenta es de una empresa y las piezas venden un servicio.

### Lo que no sé (verificar antes de elegir de dónde sale la música)

No investigué licencias en esta sesión. Lo que sigue son puntos de partida, **no afirmaciones**:

- **Meta Sound Collection:** [`investigacion-redes.md`](../guidelines/investigacion-redes.md) la recomienda como
  biblioteca libre de derechos para uso comercial, con fuentes de terceros y no de Meta. No verifiqué sus términos: en
  particular, **si la pista se puede bajar y usar en un video editado afuera, y si vale solo para Facebook e Instagram**.
- **Biblioteca de CapCut:** la misma investigación dice que sus plantillas y su música **no son seguras para uso
  comercial salvo que lo digan expresamente**, y que sus términos de 2025 le dan a CapCut una licencia amplia sobre lo
  que se sube. No sé qué pistas marca CapCut como de uso comercial ni con qué alcance.
- **Biblioteca de Canva:** no verifiqué qué pistas se pueden usar en una publicidad ni si depende del plan. Leer la
  licencia de la pista elegida antes de exportar.
- **Bibliotecas pagas de música para creadores:** existen varias con licencia comercial para redes; no comparé precios
  ni condiciones.
- **Si Instagram deja renombrar el «Audio original»** de un reel y cómo: no lo verifiqué.
- **El lugar exacto donde Instagram muestra el nombre de la canción** cambia con las versiones de la app; lo que no
  cambia es que, eligiendo la música adentro de Instagram, se ve.

Mi recomendación para arrancar: **una sola pista instrumental de 120 BPM con licencia comercial paga y comprobante**,
usada en los diez videos, y **publicar la oferta y la prueba gratis sin música** si la licencia no está clara el día de
subirlas.

## 6. Antes de publicar un video

- [ ] No queda ningún dato punteado (`render.mjs` lo avisa) y el dominio es el final.
- [ ] Si nombra la prueba gratis, un precio o la oferta: la leyenda se ve 5 s o más y la página de condiciones existe.
- [ ] La oferta tiene fecha de inicio y de fin a la vista.
- [ ] La prueba de **30 días** y el **15 %** anual son los que muestra la página de precios ese día (Plataforma ›
      Precios), y la prueba vale en el plan que se nombra.
- [ ] Mirado **en un celular**, con la vista previa de Instagram: nada importante debajo de la descripción ni de los
      botones de la derecha.
- [ ] R3: cada frase contrastada otra vez con `.docs/SECURITY.md`.
- [ ] La pista tiene licencia comercial y el comprobante está guardado; o el video va sin música.
- [ ] Portada elegida al subir (el titular entre y 420 y 1500) y texto alternativo cargado.

## 7. Verificado y sin verificar

- **Verificado (20-nov, MKT-3):** los diez MP4 renderizados enteros con el codificador de macOS y abiertos con
  AVFoundation (H.264, 1080 × 1920 o 1080 × 1350, 30 cuadros por segundo, la duración exacta, sin pista de audio); un
  cuadro decodificado del MP4 comparado con el HTML (colores y nitidez); las hojas de cuadros de los diez, mirando
  cortes, saltos y el primer y el último cuadro; cuadros clave de cada plano con la zona segura dibujada; una pasada
  automática cada 0,25 s sobre los diez midiendo que ningún texto salga de x 56 a 1024 ni del cuadro (lo único que
  sale es la leyenda de R1 mientras sube, en 19,5 s); la leyenda, 6,5 s en R1 y todo el video en las cuatro promos que
  la llevan. El primer cuadro ya no sale a medio pintar (antes de capturar se recorre un segundo y se vuelve a 0).
- **Verificado (19-nov, MKT-2):** el mismo cuadro sale igual yendo directo o volviendo desde el final; el prototipo, sin
  errores de consola ni scroll horizontal a 1500 y a 390 px.
- **Sin verificar:** el camino con ffmpeg (no hay ffmpeg en esta máquina; el comando es el mismo de MKT-2, ahora por
  caño) · Safari y Firefox para el prototipo (el reloj usa `document.getAnimations()`, `@property` y máscaras animadas)
  · cómo se ven en un celular de verdad y con la interfaz de Instagram encima · las licencias de música (§5).
- **Pendiente de otra sesión:** en la escena `agendaBoard` de LAB-4 (promos de la prueba y de «Toda la gestión»), la
  etiqueta «✓ Hecho» / «Confirmado» pisa el renglón del servicio («Sesión de kinesiología») en las tarjetas angostas; se
  arregla en `prototipos/lab-4-sistema/_fuente/` y se vuelve a correr `build.mjs`.
