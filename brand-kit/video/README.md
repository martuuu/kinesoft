# Videos cortos para reels y promos

MKT-2 · 19-nov-2026 · Plan «GA» §5.4. Diez videos compuestos por código, **sin sonido** (la música se suma después: §5),
con la estética de la grilla B «Ondas sobre Navy» y las escenas de producto de LAB-4.

Se ven todos juntos, en loop y con pausa, en
[`prototipos/mkt-2-videos/index.html`](../prototipos/mkt-2-videos/index.html). Los guiones de los reels están en
[`guidelines/SOCIAL.md` §4](../guidelines/SOCIAL.md).

## 1. Qué hay

| Video | Formato | Dura | Leyenda | Qué es |
|---|---|---|---|---|
| `r1-turnos-online` | 9:16 · 1080 × 1920 | 24,5 s | últimos 5,5 s | R1 · «Tus turnos entran solos, desde tu link». Abre A5, cierra A6. |
| `r2-consultorio-en-el-celular` | 9:16 | 26 s | no lleva | R2 · «Tu consultorio, en el celular». Abre A5, cierra A6. |
| `r3-datos-cuidados` | 9:16 | 26,5 s | no lleva | R3 · «Tus datos, cuidados». Abre A5, cierra con C2 sobre Navy. |
| `promo-oferta-lanzamiento` | 9:16 | 10 s | todo el video | Oferta lanzamiento: el Sitio bonificado pagando el año. **Le faltan las fechas.** |
| `promo-prueba-14-dias` | 9:16 | 8 s | todo el video | Prueba gratis de 14 días, sin tarjeta. |
| `promo-sitio-web` | 9:16 | 9 s | no lleva | El sitio web del consultorio y sus tres niveles (sin precio). |
| `promo-toda-la-gestion` | 9:16 | 8 s | no lleva | «Toda la gestión de tu consultorio, en un solo lugar.» |
| `promo-oferta-lanzamiento-4x5` | 4:5 · 1080 × 1350 | 10 s | todo el video | La oferta, para el feed. |
| `promo-prueba-14-dias-4x5` | 4:5 | 8 s | todo el video | La prueba gratis, para el feed. |
| `promo-toda-la-gestion-4x5` | 4:5 | 8 s | no lleva | La pieza de marca, para el feed. |

Todos a 30 cuadros por segundo. La promo del sitio no tiene versión 4:5: depende de la pantalla alta.

```
video/
  <video>.html          una composición por video (generada: no se edita a mano)
  cortes/<video>.json   los cortes y acentos de cada una, para calzar la música
  render.mjs            HTML → cuadros PNG → MP4
  _fuente/
    videos.mjs          QUÉ dice cada video: planos, textos, tiempos y los datos a completar (DATOS)
    kit-video.mjs       el reloj (`seek`), el CSS y las piezas compartidas
    build.mjs           arma los HTML, los cortes y el prototipo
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
- **Datos a completar:** el objeto `DATOS` de `videos.mjs` (dominio y fechas de la oferta). Con las fechas vacías la
  promo de la oferta las muestra con borde punteado, y `build.mjs` y `render.mjs` avisan. **Un video con un dato
  punteado no se publica.**

### Cómo está hecho

- **Una línea de tiempo determinística.** Todas las animaciones son CSS y están en pausa; `seek(ms)` las lleva a mano a
  ese instante. Un cuadro depende solo de `ms`: dos renders dan exactamente lo mismo.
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
| Tiempos del guion | Corridos al pulso: A5 termina en 4,0 (no 3,7), los planos cortan en 7 / 10 / 12,5… | Para que la música calce sin editar (§5). R1 sigue durando 24,5 s. |
| Leyenda en 9:16 | La banda navy **llega hasta el pie** (de y 1400 a 1920) y el texto va arriba, entre y 1430 y 1545. | Una banda de 112 px pegada al pie queda debajo de la descripción y los botones de Instagram: no se leería. **Lo valida el abogado**, igual que el resto de la leyenda. |
| Leyenda en las promos | Todo el video (8 y 10 s), no solo el final. | La norma pide 5 s o más; en un video tan corto es más simple y más seguro dejarla siempre. |
| «Datos ficticios» | En el renglón de la marca, arriba a la derecha (en las piezas quietas va abajo a la izquierda). | Abajo lo pisa el celular que entra desde el pie. |
| R1, plano de la agenda | La tira del día donde cae el turno nuevo (`stripAgenda`), no la semana. | El guion decía `semana`; a tamaño de celular la tira se lee y la semana no. |
| R1, plano del turnero | El celular con día y horario (`phoneTurnero`), sin la pantalla «¡Turno confirmado!». | Esa pantalla ya muestra la seña pagada, que es el plano siguiente. |
| Zona segura | Texto entre x 60 y 960 y entre y 250 y 1470; nada que importe por debajo de y 1580. | [`investigacion-redes.md` §1.2](../guidelines/investigacion-redes.md). Los celulares que entran desde abajo sí pasan esa línea: lo que importa de la pantalla queda arriba. |

## 3. Cómo se exportan

```
node brand-kit/video/render.mjs                    # los diez            (npm run video:render)
node brand-kit/video/render.mjs r1 promo-prueba    # solo los que empiecen así
node brand-kit/video/render.mjs r1 --hoja          # suma una hoja de cuadros, uno cada medio segundo
node brand-kit/video/render.mjs r1 --desde=10 --hasta=13 --hoja    # solo un tramo, para revisar un plano
node brand-kit/video/render.mjs --limpiar          # borra los PNG de cada video cuando su MP4 salió bien
```

Se corre desde la raíz del repo (usa el Playwright de ahí) y **necesita internet** para las tipografías: si no cargan,
avisa y ese render no sirve. Deja todo en `brand-kit/out/video/`, que git ignora:

- **Siempre:** `<video>/<video>-0001.png`… un PNG por cuadro. Tarda un tercio de segundo por cuadro (un reel, unos 4
  minutos) y **pesa**: un cuadro va de 0,8 MB (Navy) a más de 2 MB (Bruma, por el grano). Un reel entero son 1 a 1,5 GB;
  los diez, del orden de 5 GB. Por eso `--limpiar`.
- **Con `--hoja`:** `<video>-hoja.jpg`.
- **Si hay ffmpeg:** `<video>.mp4` en H.264, `yuv420p`, 30 cuadros por segundo, CRF 20, sin audio.

**En esta máquina no hay ffmpeg** (`which ffmpeg` no lo encuentra; el que trae Playwright solo sabe hacer WebM): el
19-nov quedaron **solo las secuencias PNG** de `r1-turnos-online` y `promo-prueba-14-dias`. Para tener los MP4:

```
brew install ffmpeg
node brand-kit/video/render.mjs --limpiar
```

O a mano, desde una secuencia ya capturada:

```
ffmpeg -y -framerate 30 -i brand-kit/out/video/r1-turnos-online/r1-turnos-online-%04d.png \
  -vf "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p" -c:v libx264 -preset slow -crf 20 \
  -colorspace bt709 -color_primaries bt709 -color_trc bt709 -movflags +faststart -an \
  brand-kit/out/video/r1-turnos-online.mp4
```

Ese comando **no se probó** (no había ffmpeg para correrlo): mirar el primer MP4 que salga, sobre todo los colores (el
navy y el lima tienen que verse igual que en el prototipo). Si salen lavados, sacar el `-vf …` y los tres `-color*` y
dejar `-pix_fmt yuv420p`.

**No se suben videos ni secuencias a git**: lo que se versiona es el código que los genera.

## 4. Los cortes (`cortes/<video>.json`)

Todo está sobre una grilla de **120 pulsos por minuto**: un pulso cada **0,5 s (15 cuadros)**. Cada archivo lista, en
orden, lo que pasa en cada pulso:

```json
{ "t": 7, "cuadro": 210, "codigo": "00:07:00", "pulso": 15, "tipo": "corte", "que": "El link del consultorio" }
```

- `tipo`: **`corte`** (cambia el plano) · **`acento`** (cambia algo adentro del plano: entra un aviso, un turno pasa a
  «Pagado») · **`marca`** (animación del logo: A5, el iris, A6).
- `codigo` es minutos : segundos : cuadros. `pulso` es el número de pulso contando desde 1 (el 1 es el cuadro 0).
- `leyenda`: desde y hasta cuándo se ve, y cuántos segundos.
- Los únicos tiempos fuera del medio segundo son los seis números del código de R3 (uno cada 0,25 s).

Los cortes fuertes de cada reel:

| Video | Cortes (s) | Cierre |
|---|---|---|
| R1 | 0 · iris 3 · 7 · 10 · 12,5 · 15,5 | A6 en 19 |
| R2 | 0 · iris 3 · 7,5 · 11 · 14,5 · 18,5 | A6 en 21 |
| R3 | 0 · iris 3 · 7,5 · 11,5 · 15 · 18,5 | C2 en 21,5 |
| Promos | 0 · 3 (o 2,5 / 3,5) · 5,5 o 6,5 | logo con A1 en el último plano |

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
   solos; revisar dos o tres de `cortes/<video>.json` (por ejemplo, el iris del segundo 3 y el corte del 7).
4. Bajar el volumen si hace falta, cortar la pista al largo del video y hacerle un **fundido de salida de medio
   segundo**.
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
- Duraciones, en compases de 4 tiempos a 120 BPM (2 s cada uno): R1 12 compases y un golpe · R2 13 · R3 13 y un
  golpe · promos de 8 s, 4 · de 9 s, 4 y medio · de 10 s, 5.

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
- [ ] Mirado **en un celular**, con la vista previa de Instagram: nada importante debajo de la descripción ni de los
      botones de la derecha.
- [ ] R3: cada frase contrastada otra vez con `.docs/SECURITY.md`.
- [ ] La pista tiene licencia comercial y el comprobante está guardado; o el video va sin música.
- [ ] Portada elegida al subir (el titular entre y 420 y 1500) y texto alternativo cargado.

## 7. Verificado y sin verificar

- **Verificado (19-nov, Chromium de Playwright):** los diez videos mirados en hojas de cuadros cada medio segundo;
  `r1-turnos-online` y `promo-prueba-14-dias` renderizados enteros a PNG y mirados en su hoja; una pasada automática
  cada 0,25 s sobre los diez midiendo que ningún texto salga de la zona segura; la leyenda, 5,3 s o más en R1 y todo el
  video en las dos promos que la llevan; el mismo cuadro sale igual yendo directo o volviendo desde el final; el
  prototipo, sin errores de consola ni scroll horizontal a 1500 y a 390 px.
- **Sin verificar:** los MP4 (no hay ffmpeg) · Safari y Firefox (el reloj usa `document.getAnimations()`, `@property`
  y máscaras animadas; el prototipo se mira en Chrome) · cómo se ven en un celular de verdad y con la interfaz de
  Instagram encima · las licencias de música (§5).
