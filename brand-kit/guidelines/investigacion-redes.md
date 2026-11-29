# Investigación de redes y plan de contenidos · MKT-0

Sesión MKT-0 del plan «GA» (§5.4). Fecha: 19-nov-2026. Base para MKT-1 (guías y logo), MKT-2 (plantillas y piezas) y
MKT-3 (video). Acá no se diseña ninguna pieza: se fija qué dice cada una, en qué formato y con qué recaudos.

> **25-nov:** los precios, %, días de prueba y textos de P1-P4 de este documento quedaron viejos. Manda
> [`SOCIAL.md`](SOCIAL.md) (redes sin montos ni %, 30 días, oferta hasta el 31-03-2027) y [`BRAND.md` §8](BRAND.md).
> Lo de normas, zonas seguras y referentes sigue valiendo.

**Cómo leer este documento**

- **Observado** = lo leí en una página o en el fragmento que muestra el buscador. **Inferido** = conclusión mía a partir
  de lo observado. **No verificado** = lo busqué y no lo pude confirmar.
- Instagram no deja leer perfiles sin iniciar sesión: los intentos directos y con visores de terceros (picuki, imginn,
  tikvib) devolvieron una página vacía o error 403. Los datos de cada cuenta salen de los fragmentos del buscador
  (seguidores y cantidad de publicaciones a la fecha en que se indexó la página, que no conozco) y de los sitios y blogs
  de cada empresa. **No pude ver qué publica cada cuenta ni con qué frecuencia.**
- Lo legal (§1.4) es **una orientación para el equipo, no asesoramiento legal**. Antes de publicar precios u ofertas,
  lo revisa el abogado (ya está en curso la consulta de legales, `.docs/LEGALES-ABOGADO.md`).

---

## 0. Lo esencial en una página

1. **Nadie en el rubro muestra el producto de verdad.** Los competidores comunican con cifras grandes («+20.000
   profesionales», «hasta 90 % menos turnos perdidos», «líder en LATAM») y promesas de IA. Nosotros no podemos usar
   cifras de ese tipo (D-GA-7) y no conviene: la diferencia es **mostrar la pantalla real** (escenas capturadas con datos
   ficticios), **precios claros** y **voseo sin jerga**.
2. **Formato de feed: 4:5 (1080 × 1350)** con una **zona segura central 3:4**: desde enero de 2025 el perfil muestra cada
   publicación como un rectángulo 3:4 y le recorta ~34 px a cada costado. Reels e historias: 1080 × 1920, con el texto
   lejos de los bordes de arriba, abajo y derecha.
3. **Máximo 5 hashtags por publicación** (Instagram, diciembre de 2025). Pesan más las palabras clave en el texto, en el
   nombre del perfil y en el texto alternativo: desde julio de 2025 Google indexa las publicaciones de cuentas
   profesionales públicas.
4. **La grilla de 9 se rompe con la primera publicación suelta.** Se mantiene entera si se publica **de a 3** (una fila
   completa). Desde junio de 2026 existe «Reordenar grilla» para acomodarla. Cada pieza tiene que tener sentido sola,
   porque en el feed se ve una por vez y a pantalla completa.
5. **Toda pieza con precio u oferta lleva la leyenda de la Res. SIyC 446/2025** («PARA MÁS INFORMACIÓN O LIMITACIONES
   APLICABLES CONSULTE EN www.…», al pie, de lado a lado, ≥5 % del alto, en negrita; en video, ≥5 s). El precio se muestra
   como **precio final** y, si se ofrece a consumidores finales, también **sin impuestos nacionales** en letra más chica
   (Res. SIyC 4/2025). La oferta lleva **fecha de inicio y de fin** (Ley 24.240 art. 7).
   IMPORTANTE: PROCURAMOS NO INCLUIR PRECIOS ASI NO MOSTRAMOS ESTA LEYENDA. TODO LO REFERIDO A PRECIOS O COSTOS SE DERIBA AL SITIO DONDE PUEDEN CONSUTLAR
6. **El sitio tiene que tener «Botón de arrepentimiento» y «Botón de baja de servicio»** en el primer acceso, sin pedir
   registro (Disposición 954/2025, que reemplazó a la Res. 424/2020). Hoy figura como pendiente con el abogado (A13 en
   `components/legal/next/terminos-content.tsx`). **Resolverlo antes de publicar planes u oferta.**
   TENEMOS QUE DESARROLLAR LA SPEC
7. **Nada con pacientes reales.** Ni nombres, ni caras, ni capturas con datos reales. Datos ficticios rotulados. Un caso
   de consultorio, solo con consentimiento escrito (D-GA-7).
8. **Ojo con lo que no tienen todos los planes ni todos los tipos de consultorio** (verificado en `lib/tenant-modules.ts`):
   la sala de espera con llamado y la pantalla de TV son de **Clínica**; planes de tratamiento, sesiones, evaluaciones y
   ejercicios son del tipo de consultorio **Kinesiología**. No se le prometen a un psicólogo o una nutricionista.
9. **Remotion es gratis para una empresa de hasta 3 personas** (licencia vigente, consultada hoy). Desde 4 personas, o si
   una agencia externa opera el proyecto de video y la suma supera 3, hace falta la Company License.
10. **Ritmo realista para una persona sola:** 3 publicaciones de feed por semana (una es reel) y 3 a 5 historias. El
    calendario de §5 está armado así y respeta la grilla.

### 0.1 Antes de publicar: lo que tiene que estar resuelto

| # | Qué | Afecta a | Quién |
|---|---|---|---|
| 1 | Precios cargados en Plataforma › Precios (hoy en NULL) | P1, P2, plantilla de cuenta regresiva | Martin |
| 2 | Prueba de 14 días, pago anual y cobro del Sitio funcionando (bloque BIL) | G9, P1, P2, P3, cierres de reels | BIL |
| 3 | Fecha de inicio y de fin de la oferta lanzamiento (D-GA-4) | P2, cuenta regresiva | Martin |
| 4 | Página web de condiciones de la oferta y de los planes (vigencia, nombre, domicilio y CUIT del oferente, condiciones) | La leyenda de todas las piezas con precio | Martin + abogado |
| 5 | Precio final con IVA y, si corresponde, «PRECIO SIN IMPUESTOS NACIONALES» (D-GA-1, Res. 4/2025) | P1, P2, P3 | Contador |
| 6 | Botón de arrepentimiento y botón de baja en el sitio (Disp. 954/2025, A13) | Todo lo que vende | Abogado + producto |
| 7 | Logo: se mantiene el «Sello C» o pasa a «CO» (D-GA-15) | La grilla de 9 y el avatar | Martin (LAB-1) |
| 8 | Usuario de Instagram disponible (ver §6) | Todo | Martin |

Si 1 a 6 no están, se publica igual la grilla (con la variante de G9 sin prueba gratis) y las funcionalidades; planes y
oferta esperan.

---

## 1. Hallazgos de la investigación

### 1.1 Cuentas de referencia

**Contexto de mercado (observado).** Grupo Cormos (Argentina) concentró buena parte del rubro: compró ConsultorioMOVIL en
septiembre de 2025 y ya tenía DrApp, Meducar, Docturno, iTurnos, Wiri Salud y Receto; lanzó Crontu, una plataforma para
que los pacientes busquen profesionales y saquen turno. La prensa le atribuye «más del 50 % de los turnos ambulatorios
privados del país» (cifra de la empresa, no verificada). Inferido: el competidor grande habla de escala; un producto
nuevo compite por cercanía, claridad y por mostrar cómo se usa.

| Cuenta | Qué se ve (observado) | Qué funciona | Qué se ve genérico |
|---|---|---|---|
| **DrApp** · `@drapp.oficial` · ~3,8 K seguidores, 204 publicaciones | Sitio con voseo: «Tu consultorio se gestiona solo, vos concentrate en tus pacientes». Precios a la vista (desde $33.999 por agenda por mes, tres niveles), 15 días gratis, «Sin tarjeta de crédito», «Cancelás cuando quieras». IA (copiloto, asistente), recetas, facturación ARCA, llamador. Testimonios con nombre. «+20.000 profesionales», «+14.000.000 turnos por año». | Voseo, precio visible, frases de tranquilidad cerca del botón («sin tarjeta», «cancelás cuando quieras»). | Cifras de escala y la IA como protagonista. Inferido: pocos seguidores para su tamaño, Instagram no es su canal principal. |
| **ConsultorioMOVIL** · `@consultmovil` · 137 seguidores, 0 publicaciones (fragmento) | Casi sin presencia en Instagram. Los profesionales que lo usan ponen el link de su turnero en la bio. | Inferido: el turnero del profesional circula por Instagram aunque la marca no publique. | — |
| **TurnoApp** | **No encontré un producto con ese nombre.** Similares: TurnoBoost (14 días sin tarjeta; reseñas sobre dejar de dar turnos por WhatsApp), SoloTurnos, ReservaSimple («reduce las inasistencias hasta un 80 %»). | El dolor «dejar de dar turnos por WhatsApp» aparece en reseñas reales. | Promesas con porcentaje. |
| **Doctoralia / Docplanner** · `@doctoralia_co` ~25 K · `@doctoralia_cl` ~13 K · `@doctoralia.es` ~11 K · `@doctoraliamed` (Brasil, para profesionales) ~101 K, 776 publicaciones | No encontré cuenta argentina. Las de país hablan al paciente («vivir más y con mejor salud»); la de Brasil, al profesional. Muchos profesionales exhiben en su bio el premio «Doctoralia Awards». | Separar la cuenta para pacientes de la cuenta para profesionales. El premio como prueba social que publica el propio profesional. | Inferido: el tono institucional de marketplace. |
| **AgendaPro** · `@agendapro_software` ~88 K seguidores, 157 publicaciones · `@lucas.agendapro` (Argentina y Uruguay) | Página para kinesiólogos en Argentina con voseo: «más pacientes, menos caos». Asistente de IA que responde WhatsApp e Instagram. Muchas cifras («+135.000 profesionales», «hasta 90 % menos turnos perdidos», testimonios con +30 % de ingresos). Desde $13.900/mes, 14 días sin tarjeta. Su blog «Instagram para médicos» (abril de 2025) recomienda educar y humanizar, link de reservas en la bio, destacadas por tema y no prometer curas. | Página por profesión. Link de reserva como llamado a la acción. | Promesas de resultado con porcentaje, testimonios repetidos. Inferido: 88 K seguidores con 157 publicaciones sugiere crecimiento por pauta o limpieza de publicaciones viejas. Su blog recomienda 10 a 12 hashtags: hoy el tope es 5. |
| **Reservo** · `@reservo_software` ~13 K seguidores, 715 publicaciones | «Software clínico líder en LATAM», «+43 millones de citas». Página para Argentina: factura ARCA, turnero, ficha clínica, Mercado Pago, cobro en pesos. | Habla de lo local (ARCA, Mercado Pago, pesos). | «Líder» sin respaldo visible. Inferido: publica con constancia (715 publicaciones). |
| **Medesk** | **No encontré cuenta de Instagram.** Su sitio en español lista Facebook, X y LinkedIn. «15K médicos», plan gratis. Mezcla «tú» y «usted». | — | Tono inconsistente. |
| **Afines con buen contenido** | **Jane App** (Canadá, clínicas de kinesiología): blog y podcast sobre redes para clínicas; recomienda al menos una publicación por semana y tres como ideal; cuenta el caso de una clínica que nació como cuenta de Instagram. **Zocdoc** (EE. UU.): humor sobre la experiencia del paciente; su campaña 2025-2026 «You've got options» va por ese lado. **Cleveland Clinic**: carruseles con consejos cortos y mitos. **Nubimed** (España): ~73 seguidores, 16 publicaciones. | Educar con carruseles guardables; humor sobre situaciones reales, no sobre pacientes; historias de clientes. | — |

**Qué hacemos distinto (inferido de lo anterior):**

- **Mostrar el producto de verdad**: escenas capturadas de la app (`brand-kit/scenes/`), con datos ficticios rotulados.
  Ninguna de las cuentas revisadas lo pone en primer plano en su sitio.
- **Cero cifras de resultado** y cero «líder». En su lugar, la mecánica: «tu paciente saca turno desde tu link».
- **Precios en el feed**, claros y con condiciones: DrApp y AgendaPro los muestran en la web, y ahí está la confianza.
- **El día a día del consultorio** (el mensaje de las 23 h, la seña, el paciente que no vino, la planilla) con un humor
  suave tipo Zocdoc, siempre del lado del profesional y sin burlarse de pacientes.
- **Para quién**: hablarle por separado al que atiende solo y al consultorio con Secretaría.

### 1.2 Buenas prácticas de Instagram vigentes (noviembre de 2026)

| Tema | Qué hacer | Confianza y fuente |
|---|---|---|
| **Post de feed** | 1080 × 1350 (4:5). El perfil lo muestra como 3:4 y le recorta ~34 px por costado (1012 × 1350 visibles). **Zona segura para texto: x 94 a 986, y 60 a 1290.** | Alta en el 3:4 (cambio de enero de 2025 anunciado por Mosseri). Las guías no coinciden en dónde recorta (costados o arriba y abajo); la cuenta da costados. Algunas guías dicen que ya se puede subir 3:4 nativo (1080 × 1440), pero las herramientas que publican por la API aceptan hasta 4:5: **quedarse en 4:5.** |
| **Carrusel** | Hasta 20 piezas desde la app; 10 si se programa por herramientas que usan la API de Meta. La primera define la proporción de todas: todas 4:5. Portada con el titular, una idea por pieza, cierre con llamado a la acción. | Media (guías de terceros coinciden). |
| **Reel** | 1080 × 1920 (9:16). **Texto entre x 60 y 960 (lejos de la columna de íconos de la derecha) y entre y 250 y 1470** (la descripción y los botones tapan los últimos 350 a 450 px). | Media-baja: no hay especificación oficial; las guías dan 150 a 250 px arriba, 250 a 450 abajo y ~120 a la derecha. Tomé el criterio más conservador. Verificar con la vista previa en un celular. |
| **Portada de reel** | Se diseña en 1080 × 1920, pero la grilla la recorta al centro 3:4 (y 240 a 1680): **el título va entre y 420 y 1500.** | Media: hay guías que todavía hablan de recorte cuadrado; la más nueva, 3:4. |
| **Historia** | 1080 × 1920; mismas zonas que el reel. Stickers de link, encuesta y preguntas. | Media. |
| **Portadas de destacadas** | 1080 × 1920 con el ícono centrado dentro de un círculo de ~600 px; revisar el recorte en la app. | Media: las guías dicen entre 600 y 900 px. |
| **Duración y retención** | Reels de 15 a 30 s para esta etapa. Gancho en los primeros 1 a 3 s, una idea por plano, texto en pantalla y subtítulos, cierre con un solo llamado a la acción. Instagram permite hasta 3 min (algunas cuentas, 20). | Mosseri nombró en enero de 2025 tres señales: tiempo de visualización, «me gusta» por alcance y envíos por mensaje directo por alcance (citado por terceros). Que «los primeros 3 s deciden» y que «la mayoría mira sin sonido» son afirmaciones repetidas **sin dato primario**: se toman como criterio, no como regla. |
| **Formatos que rinden** | Carrusel para profundidad y guardados; reel para alcance; historias para constancia. Según Socialinsider (35 M de publicaciones de 2025), interacción: carrusel 0,55 %, reel 0,52 %, imagen sola 0,37 %. | Media. Las métricas cambian según quién mide (Dash Social, por visualizaciones, pone al reel adelante). |
| **Reels de prueba** | «Prueba» muestra un reel solo a quien no te sigue, para testear el gancho. Requiere cuenta profesional pública; el mínimo de seguidores no está claro (200 o 1.000 según la fuente). | Media. Útil desde el segundo mes. |
| **Frecuencia** | Para una cuenta que arranca: **3 publicaciones de feed por semana** (una reel) y 3 a 5 historias. | Fuentes en desacuerdo: Mosseri (2021) hablaba de 2 de feed por semana y 2 historias por día; Later (2023) mide 2 por semana de promedio en cuentas chicas; Buffer (2025) ve ~12 % más alcance con 3 a 5 por semana; Jane App aconseja 1 como mínimo y 3 como ideal. |
| **Hashtags** | **Máximo 5** (anuncio de Instagram del 18-dic-2025, para posts, reels y carruseles). Relevantes y específicos; nada de #reels ni #explore. | Alta en el tope; no está claro si los del comentario suman al mismo total. |
| **Búsqueda (SEO)** | Palabra clave en el **campo «Nombre»** (es buscable; se puede cambiar dos veces cada 14 días), en la bio, en las primeras líneas del texto y en el texto alternativo. Desde el 10-jul-2025 Google indexa publicaciones de cuentas profesionales públicas. | Media-alta. |
| **Texto alternativo** | En cada imagen: «Configuración avanzada» → «Escribir texto alternativo»; se puede editar después. Describir lo que se ve y el texto de la imagen. | Alta (ayuda de Instagram). El tope de 100 caracteres que da una guía **no está verificado**. |
| **Enlaces** | Hasta 5 enlaces en la bio, con etiqueta; el primero es el que se ve. En historias, sticker de link. | Alta. |
| **Originalidad** | Instagram le baja el alcance al contenido reciclado de otros (reels desde 2024; fotos y carruseles desde abril de 2026). Nada de subir videos con marca de agua de otra plataforma ni plantillas ajenas sin transformar. | Media-alta. |
| **Música** | Una cuenta de empresa tiene acceso a una biblioteca más chica (Meta Sound Collection, libre de derechos para uso comercial). Usar esa, o música con licencia comercial. | Media (fuentes de vendedores de música). |
| **Programar** | Meta Business Suite programa posts, carruseles, reels e historias (hasta 75 días antes, según terceros). Hay reportes anecdóticos de menos vistas en reels programados ahí: comparar con publicar desde la app. | Media / anecdótico. |

### 1.3 La grilla de 9 que forma el logo

**Lo que se sabe (observado en guías):**

- El perfil ordena de la más nueva a la más vieja: **se sube al revés**, empezando por la de abajo a la derecha (G9) y
  terminando por la de arriba a la izquierda (G1).
- Con la grilla 3:4, el mosaico entero es **vertical (3:4)**, no cuadrado. Cada baldosa visible mide 1012 × 1350 dentro de
  un archivo 1080 × 1350.
- **Las costuras cortan todo lo que cruza**: un punto, una cara o una letra sobre la línea entre dos piezas se ve mal. El
  foco tiene que caer dentro de una sola pieza.
- **Cada pieza suelta se ve rota en el feed** si es solo un pedazo de imagen. Las guías recomiendan que cada una funcione
  sola y que el texto se pueda leer sin abrir.
- **Un mosaico llama la atención pero no convierte por sí mismo** (palabras de una guía): el llamado a la acción tiene
  que estar en alguna de las piezas y en los textos.
- No encontré **casos de marcas con resultados documentados**: las guías hablan del recurso en general.

**Método técnico recomendado (inferido de la geometría):**

1. Armar el mosaico en un lienzo de **3036 × 4050** (3 × 1012 por 3 × 1350): es lo que se ve en el perfil.
2. Cortarlo en 9 ventanas de **1012 × 1350**.
3. Pegar cada ventana en el centro de un archivo **1080 × 1350**: quedan 34 px a cada costado que solo se ven en el feed.
   **Ahí se continúa el fondo (el degradé), nunca una franja blanca**, y ningún trazo del logo entra en esos 34 px.
   Si se corta un lienzo continuo de 3240 de ancho, los trazos que cruzan una costura vertical saltan 68 px en el
   perfil.
4. El perfil pone una línea fina entre piezas (inferido de cómo se ve hoy): nada de detalles finos sobre las costuras.
5. Probar el mosaico en una **cuenta de prueba privada** antes de publicarlo en la real.

**Qué pasa cuando se sigue publicando (inferido):**

- Cada publicación nueva corre todo una posición. **Con 1 o 2 publicaciones de más, el logo se desarma; con 3, vuelve a
  quedar entero, una fila más abajo.** Por eso el calendario (§5) publica el feed de a 3 por semana: entre semana el
  mosaico está corrido y el fin de semana queda entero.
- **Las publicaciones fijadas** ocupan los primeros lugares de la grilla. Fijar 1 o 2 desarma el mosaico; fijar 3
  equivale a una fila y lo deja entero. Recomendación: no fijar nada durante el primer mes o fijar exactamente 3.
- Desde el 8-jun-2026 se puede **«Reordenar grilla»** (mantener apretada una publicación): mueve publicaciones sin cambiar
  fechas ni métricas, y las fijadas no se mueven. Sirve para arreglar un desarme o para dejar el logo entero cuando se
  quiera.
- Los reels también ocupan lugar en la grilla. Un reel «de prueba» no aparece en la grilla.
- Alternativas a largo plazo que toleran mejor las publicaciones sueltas: grilla por filas, damero o un borde común a
  todas las piezas. El mosaico es **un momento de lanzamiento, no una portada permanente**.

### 1.4 Comunicar software de salud en Argentina (orientación, no asesoramiento legal)

| Tema | Qué dice la norma (resumen) | Qué hacemos |
|---|---|---|
| **Datos de salud** | Ley 25.326: los datos de salud son **sensibles** (arts. 2 y 7); los profesionales los tratan con **secreto profesional** (arts. 8 y 10). Para usarlos con otro fin, consentimiento libre, expreso e informado (criterio de la AAIP). Ley 26.529: derecho del paciente a la intimidad y a la confidencialidad de su historia clínica. | **Ningún dato real de pacientes** en piezas ni capturas. Datos ficticios con nombres obviamente inventados, sin DNI ni obra social con número real, y la leyenda «Datos ficticios» en capturas y reels. |
| **Imagen y voz** | Código Civil y Comercial, art. 53: para **captar o reproducir** la imagen o la voz de una persona hace falta su consentimiento, limitado a la finalidad para la que se dio. Hay fallos recientes (2025) por uso de imagen sin permiso en la web de una empresa. | Ninguna cara ni voz de terceros sin autorización escrita que diga dónde y por cuánto tiempo se usa. Tampoco fotos de «pacientes» de bancos de imágenes que parezcan casos reales. |
| **Promesas de salud** | Ley 17.132 art. 10: la publicidad de las profesiones de la salud se ajusta a la reglamentación. Los códigos de ética de los colegios piden no prometer curas ni resultados (no pude leer el texto vigente del código de COKIBA; el de FePRA, según un trabajo académico, pide no publicar honorarios en la publicidad del psicólogo). | Hablamos de **gestión**, nunca de resultados clínicos. Nada de «tus pacientes se recuperan más rápido». En casos de consultorios, no se publican honorarios del profesional sin chequear el código de su colegio. |
| **Publicidad engañosa y testimonios** | Ley 24.240 arts. 4 y 8 (información cierta, clara y detallada; lo que se publicita obliga y es parte del contrato), Código Civil y Comercial art. 1103, Decreto 274/2019 art. 11 (prohíbe la publicidad que por inexactitudes u ocultamientos induzca a error). Testimonios inventados o reseñas sin operación real son publicidad engañosa; todo lo que se afirme tiene que poder probarse. La comparativa no está prohibida si es verificable y no denigra. | Testimonios solo reales, con consentimiento escrito y respaldo guardado. **Nada de «el mejor», «líder» ni porcentajes.** Sin comparaciones con competidores por nombre. |
| **Oferta y vigencia** | Ley 24.240 art. 7: la oferta a consumidores indeterminados obliga mientras dure y debe tener **fecha precisa de comienzo y de finalización**, modalidades, condiciones y limitaciones. | La oferta lanzamiento lleva fecha de fin visible (D-GA-4) y condiciones en la web. |
| **Leyenda de la publicidad** | **Res. SIyC 446/2025** (vigente desde el 3-dic-2025; reemplazó a la 12/2024): la publicidad que es una oferta debe permitir acceder por web a la vigencia, nombre, domicilio y CUIT del oferente y condiciones, e incluir **«PARA MÁS INFORMACIÓN O LIMITACIONES APLICABLES CONSULTE EN www.…»** al pie, de lado a lado, con al menos el **5 % del alto** de la pieza, caracteres de 4 mm, horizontal y en negrita. En video y digital, **al menos 5 s** (o todo el aviso si dura menos). En promociones con sorteo, «SIN OBLIGACIÓN DE COMPRA». | Banda inferior de 68 px (5 % de 1350) en navy con la leyenda en blanco y negrita en toda pieza con precio, prueba gratis u oferta; en reels, los últimos 5 s. Los 4 mm no tienen equivalente directo en píxeles: propongo texto de 30 px o más en negrita y **lo valida el abogado**. La frase completa no entra en una línea de 30 px dentro de los 1012 px visibles: va en dos líneas y la banda crece (el 5 % es un mínimo). Nada de sorteos sin revisión legal. |
| **Precio** | **Res. SIyC 4/2025**: quien ofrece a destinatarios finales exhibe el **precio final** en pesos y, también en anuncios de cualquier medio, el precio **sin IVA ni otros impuestos nacionales indirectos** con la leyenda «PRECIO SIN IMPUESTOS NACIONALES», en letra más chica. Apunta a consumidores finales; un profesional que contrata para su actividad puede no serlo, pero la publicidad es para cualquiera. | Precio final en grande. Si el contador confirma que corresponde (D-GA-1), el precio sin impuestos nacionales debajo, más chico. Nunca precios «+ IVA». |
| **Botones obligatorios** | **Disposición 954/2025** (SSDCyLC, vigente desde el 4-sep-2025; derogó las Res. 316/2018 y 424/2020): quien vende servicios a distancia tiene que mostrar **«BOTÓN DE ARREPENTIMIENTO»** y **«BOTÓN DE BAJA DE SERVICIO»** a la vista, en el primer acceso, sin registro previo; en 24 h se le da al usuario un código del trámite. | No es una pieza de Instagram, pero condiciona publicitar la venta: hoy está pendiente (A13). Que el link de la bio lleve a un sitio que ya lo tenga. |
| **Pauta paga (si se promociona)** | Meta no acepta anuncios que afirmen o den a entender atributos personales del que mira, incluida la salud («¿Te duele la espalda?»), y restringe segmentar por condiciones de salud. | Los ganchos hablan del consultorio, no de la salud de quien mira. Ejemplo válido: «¿Dónde están las historias clínicas de tus pacientes?» |

**Reglas para el equipo, en corto:** datos ficticios y rotulados; nada de caras ni voces sin permiso escrito; nada de
resultados de salud; nada de cifras sin respaldo; precio final y vigencia; leyenda en toda oferta; testimonios solo con
consentimiento escrito; ante la duda, la pieza espera al abogado.

### 1.5 Herramientas y cómo encajan con lo que genera el código

| Herramienta | Qué hace bien | Cómo se usa con nuestros PNG, SVG y MP4 | Ojo |
|---|---|---|---|
| **Canva** | Brand Kit (logo, paleta, fuentes), plantillas editables, «Creación masiva» (una plantilla + una planilla CSV = una pieza por fila). | Logo SVG al Brand Kit (un SVG con más de 5 colores no se puede recolorear: el nuestro tiene 3). **Subir Onest** (OTF/TTF) al Brand Kit. Las plantillas PNG de `brand-kit/templates/` entran como fondo bloqueado y el texto se edita arriba. Creación masiva para la cuenta regresiva y la funcionalidad de la semana. | Brand Kit completo, subir fuentes, creación masiva y exportar SVG son de Canva Pro. |
| **CapCut** | Subtítulos automáticos en español, cortes, plantillas, música. | Recibe el MP4 de Remotion para subtítulos y música. | Sus términos de junio de 2025 le dan una licencia amplia sobre lo que subís (hay debate sobre el alcance). Sus plantillas y su música no son seguras para uso comercial salvo que lo diga explícitamente. Nunca subir material con datos reales. |
| **Edits (de Instagram)** | Gratis, sin marca de agua, subtítulos automáticos editables, publica directo a Instagram. | Alternativa a CapCut para los subtítulos de los reels. | Menos plantillas y efectos; requiere cuenta de Instagram. |
| **Meta Business Suite** | Gratis. Programa posts, carruseles, reels e historias; bandeja de mensajes; estadísticas. | Subir PNG y MP4 finales con su texto, texto alternativo y hora. | Comparar el alcance de reels programados contra publicados desde la app. |
| **Metricool** | Calendario visual de la grilla, programación y métricas en un lugar. | Para ver la grilla antes de publicar y medir. | Plan gratis: 1 marca y **20 publicaciones por mes** (ayuda oficial); alcanza para este calendario (~13 de feed + historias). El buscador de hashtags de Instagram no está en el plan gratis. |
| **Remotion** | Video por código: compone escenas, fondos y texto con la marca exacta. | `brand-kit/video/` genera los MP4 de los reels y los loops del logo. | Ver la licencia abajo. |

**Licencia de Remotion (consultada hoy en `remotion.dev` y en su `LICENSE.md`):**

- **Gratis** para personas, para **empresas con fines de lucro de hasta 3 empleados**, para organizaciones sin fines de lucro
  y para evaluar. El uso comercial está permitido y no hay diferencias de funciones con la versión paga.
- **Desde 4 personas** hace falta la **Company License**: «Remotion for Creators» a USD 25 por mes por puesto (uso
  manual), «Remotion for Automators» a USD 0,01 por render con un mínimo de USD 100 por mes (renders automatizados) y
  Enterprise desde USD 500 por mes.
- Cuenta la **cantidad total de personas de la empresa**, no solo las que lo usan. Si un estudio o freelancers externos
  operan el mismo proyecto de Remotion, su cantidad se suma; un cliente que solo recibe el video no cuenta.
- Remotion 5.0 cambia los términos para hacer obligatoria la telemetría **solo en Automators**.
- **Para nosotros:** si la empresa tiene 1 a 3 personas y el video lo hace alguien de adentro, entra en la licencia
  gratis. Revisarlo de nuevo antes de MKT-3 (D-GA-13) y si el equipo crece o se terceriza el video.

---

## 2. Pilares de contenido

| Pilar | Para qué | Ejemplos de temas | Peso |
|---|---|---|---|
| **1 · El consultorio por dentro** | Mostrar el producto en uso, con escenas reales y datos ficticios. | La agenda de un martes con Secretaría · cómo saca turno un paciente desde tu link · cobrar una seña · la caja del día · importar pacientes desde una planilla · reportes del mes · la pantalla de TV de la sala (Clínica). | 30 % |
| **2 · Un día en el consultorio** | Identificación: los momentos que todo profesional reconoce, con humor suave y del lado del profesional. | El mensaje de las 23 h para pedir turno · «¿me pasás el alias?» · el paciente que no vino · la planilla que solo entiende una persona · la carpeta que no aparece · el lunes con tres sedes. | 20 % |
| **3 · Gestión sin vueltas** | Consejos prácticos y guardables de **gestión** (nunca clínicos). | Cómo escribir una política de cancelación · cuándo pedir seña y cuánto · cómo pasar de la planilla a un sistema · cómo ordenar obras sociales y copagos · cómo repartir entre profesionales · qué poner en el link de tu bio. | 20 % |
| **4 · Datos cuidados** | Confianza: seguridad y privacidad explicadas fácil. | Verificación en dos pasos · quién ve qué según el rol · exportar tus datos · qué pasa si un paciente pide borrar sus datos · lo que eliminás se archiva y se puede restaurar · secreto profesional y datos sensibles. | 10 % |
| **5 · Planes y novedades** | Convertir y mostrar que el producto avanza. | Planes y qué suma cada uno · oferta lanzamiento con su vigencia · el sitio web del consultorio · novedad del mes · cómo empezar en 3 pasos. | 15 % |
| **6 · Hecho con consultorios** | Prueba social real (solo con consentimiento) y cara humana. | Caso de un consultorio · pedidos de clientes que se volvieron función · detrás de escena del equipo · preguntas de la comunidad. | 5 % |

---

## 3. Brief de las 18 piezas iniciales

**Reglas comunes a todas las piezas**

- Feed: PNG 1080 × 1350, sRGB, texto en la zona segura (§1.2). Reels: MP4 1080 × 1920, H.264, 30 fps.
- Tipografía Onest. Colores: sky #1f4fbe (`--sky-700`) y #5e92cc (`--sky-500`), lima #c8f564 (`--lime-300`) solo como
  acento y nunca para texto sobre blanco, navy #0f1e33 (`--navy-900`) para texto y banda legal.
- Capturas: datos ficticios y la leyenda «Datos ficticios» (14 a 16 px, esquina inferior izquierda, dentro de la zona
  segura). Montos ficticios permitidos en escenas (D-GA-8); métricas, nunca.
- Vocabulario de la app: «seña», «link de pago» (nunca «preferencia» ni «cupón»), «reintegro» (nunca «reembolso»),
  «Mercado Pago» completo, «Secretaría» con tilde, «sitio web» (en redes no usar «sede» para el sitio: en la app «sede»
  es el lugar físico).
- Los bullets de cada plan **se copian de `lib/saas-plans-public.ts` el día que se diseña** (salen de la matriz real), no
  de este documento.
- Texto del posteo: la primera línea dice de qué se trata con una palabra clave; 3 a 6 líneas; un solo llamado a la
  acción; hasta 5 hashtags al final. Sin emojis o con uno o dos, nunca en lugar de palabras.
- Cada imagen lleva su texto alternativo.
- `[web]` = la página de condiciones (§0.1, punto 4). `[fecha]` = a definir por Martin.

**Hashtags base** (elegir hasta 5 por pieza; **no pude verificar volúmenes**: revisarlos en la app antes de fijarlos):
`#gestiondeconsultorios` · `#consultorio` · `#turnosonline` · `#historiaclinica` · `#agendaonline` ·
`#softwaremedico` · `#saludargentina` · y uno por profesión: `#kinesiologia` · `#osteopatia` · `#psicologia` ·
`#nutricion` · `#medicina`. Sin hashtag de marca al principio: «consultorio online» es una frase genérica que hoy usan
la telemedicina y otros servicios (no lo busqué para no exponer el nombre del proyecto); decidirlo mirando la búsqueda
en la app.

### 3.1 Grilla de 9 (concepto A · «Sello C»)

**Cómo arma el logo.** El fondo de las 9 piezas es la baldosa del logo agrandada: degradé a 135° de #1f4fbe (arriba a la
izquierda) a #5e92cc (abajo a la derecha). La C blanca, con su trazo grueso y sus remates redondeados, recorre las
piezas de los bordes; el hueco de la C cae en el centro (G5) y el punto lima, en el medio de la derecha (G6). La lectura
es la del logo: «la C del consultorio que se cierra con el punto lima del online» (comentario de `kine-logo.tsx`).

```
 G1  G2  G3        G1 un borde del arco, abajo a la derecha (casi todo fondo)
 G4  G5  G6        G2 el arco de arriba, en la mitad de abajo de la pieza
 G7  G8  G9        G3 el remate superior, abajo a la izquierda (casi todo fondo)
                   G4 el trazo de la izquierda, entero de arriba a abajo
                   G5 el hueco de la C (fondo casi limpio) con los remates en las esquinas derechas
                   G6 el punto lima
                   G7 un borde del arco, arriba a la derecha (casi todo fondo)
                   G8 el arco de abajo, en la mitad de arriba de la pieza
                   G9 el remate inferior, arriba a la izquierda (casi todo fondo)
```

**Ajuste obligatorio de geometría** (cuentas hechas con `kine-logo.tsx`: C de radio 12, trazo 6,5, apertura de ±55° y
punto de radio 4,4 en una caja de 48):

- Si la C se escala para que entre holgada en una pieza, **el punto lima cae sobre la costura entre G5 y G6**. Para que
  el punto quede **entero dentro de G6** con ~60 px de aire hacia la costura, con la C centrada en G5, el radio de la C
  (eje del trazo) tiene que ser de **~900 px** sobre el lienzo de 3036 × 4050. Así: trazo de ~490 px, punto de ~330 px
  de radio entre x 2088 y 2748 (G6 va de 2024 a 3036), y la C entera dentro del lienzo, con ~880 px de fondo libre arriba
  y abajo para el texto de G2 y G8.
- Con esa escala, **los remates redondeados de la C caen cerca de las esquinas** donde se juntan G2, G3, G5 y G6 (y G5,
  G6, G8, G9). Que el anillo cruce costuras es inevitable y está bien (es el mosaico); con un trazo de ~490 px, el remate va
  a cruzar alguna costura igual. Lo que conviene evitar es que quede **justo** en la esquina, partido en cuatro: se
  corrige abriendo o cerrando unos grados la apertura (sin deformar la C). Lo decide el diseño con la prueba en la cuenta
  privada.
- Nada del logo entra en los 34 px laterales de cada archivo (§1.3).

**Texto en cada pieza.** Las piezas con mucho trazo (G2, G4, G8) llevan poco texto (titular de 2 a 5 palabras y bajada
corta) en la parte libre: G2 arriba, G8 abajo, G4 en navy sobre el trazo blanco o en el fondo de al lado. Las piezas casi vacías (G1, G3,
G7, G9), G5 (el logotipo) y G6 llevan los mensajes más largos. En el perfil
el texto se ve chico: lo que manda en la grilla es el logo; en el feed, el texto.

**Banda inferior:** la fila de abajo (G7, G8, G9) lleva una banda navy continua de la misma altura en las tres (mínimo
68 px; con la leyenda en dos líneas, ~110 px). En G9 contiene la leyenda
legal; en G7 y G8, el usuario de Instagram y la dirección web en blanco. Así la banda se ve intencional en el mosaico.

**Orden de subida:** G9 → G8 → G7 (día 1), G6 → G5 → G4 (día 2), G3 → G2 → G1 (día 3). Cada día queda una fila entera.

| Pieza | Objetivo | Titular (imagen) | Bajada (imagen) | Texto alternativo |
|---|---|---|---|---|
| **G1** | Agenda | «Tu día, de un vistazo.» | «Agenda por profesional, en vivo: quién llegó y quién está en atención.» | Fondo azul con parte de una C blanca gruesa. Texto: Tu día, de un vistazo. Agenda por profesional, en vivo. |
| **G2** | Turnero | «Turnos online, con tu link.» | «Tus pacientes eligen día y horario. Vos ponés las reglas.» | Fondo azul con el arco superior de una C blanca. Texto: Turnos online, con tu link. |
| **G3** | Para quién | «Para quien atiende solo y para el consultorio con Secretaría.» | «Kinesiología, osteopatía, psicología, nutrición, medicina de consultorio.» | Fondo azul con el extremo de una C blanca. Texto: Para quien atiende solo y para el consultorio con Secretaría. |
| **G4** | Historia clínica | «La historia clínica, ordenada.» | «Cada registro con su fecha y su autor.» | Fondo azul con el trazo izquierdo de una C blanca. Texto: La historia clínica, ordenada. |
| **G5** | Marca | Logotipo «Consultorio Online» | «Gestión para consultorios de salud.» (la bajada de `lib/brand.ts`) | Logotipo de Consultorio Online sobre fondo azul, con la frase Gestión para consultorios de salud. |
| **G6** | Portal del paciente | El punto lima + «Online.» | «Tus pacientes cancelan, reprograman y pagan desde el celular.» | Un punto verde lima sobre fondo azul con la palabra Online. |
| **G7** | Cobros | «Cobrá la seña antes del turno.» | «Links de pago con Mercado Pago, cargos por ausencia y caja del día.» | Fondo azul con un borde de una C blanca. Texto: Cobrá la seña antes del turno. |
| **G8** | Datos | «Tus datos, cuidados.» | «Verificación en dos pasos, exportación y supresión a pedido.» | Fondo azul con el arco inferior de una C blanca. Texto: Tus datos, cuidados. |
| **G9** | Llamado a la acción | «Probalo 14 días gratis.» (variante sin BIL: «Conocelo: link en la bio.») | «Sin tarjeta. Link en la bio.» + leyenda legal en la banda | Fondo azul con el extremo inferior de una C blanca. Texto: Probalo 14 días gratis, sin tarjeta. Link en la bio. |

**Textos de los posteos (borradores):**

**G1**
> Abrís la agenda y ya sabés cómo viene el día: qué turnos hay, quién llegó y quién está en atención. Si trabajás con
> Secretaría, las dos pantallas muestran lo mismo, al mismo tiempo.
>
> Esta pieza es parte de una grilla de nueve: entrá al perfil y mirala completa.
>
> #gestiondeconsultorios #agendaonline #consultorio #turnosonline #saludargentina

**G2**
> Compartís tu link por WhatsApp, en tu bio o en tu sitio, y tus pacientes sacan turno solos, a la hora que les quede
> cómoda. Vos definís qué servicios se reservan, con cuánta anticipación y si se paga una seña. Cuando entra un turno, te
> llega el aviso por mail y al celular.
>
> Link en la bio para conocer el turnero.
>
> #turnosonline #consultorio #gestiondeconsultorios #agendaonline #kinesiologia

**G3**
> Hay consultorios de una persona y consultorios con varios profesionales y una Secretaría que coordina todo.
> Consultorio Online está pensado para los dos: cada persona del equipo ve lo que su rol necesita.
>
> ¿Cómo es tu consultorio? Contanos en los comentarios.
>
> #consultorio #gestiondeconsultorios #psicologia #nutricion #kinesiologia

**G4**
> Cada registro de la historia clínica queda con su fecha y con quién lo escribió. Vos decidís con qué colegas
> compartirla. Chau carpetas que no aparecen y archivos sueltos en el celular.
>
> #historiaclinica #consultorio #gestiondeconsultorios #softwaremedico #saludargentina

**G5**
> Hola, somos Consultorio Online: agenda, turnos online, historia clínica, cobros y portal del paciente, en un solo
> lugar. Lo hicimos para profesionales de la salud que quieren dedicarle menos tiempo a la administración. En esta cuenta
> te vamos a mostrar cómo funciona, sin vueltas.
>
> Seguinos y mirá la grilla completa.
>
> #gestiondeconsultorios #consultorio #softwaremedico #turnosonline #historiaclinica

**G6**
> El punto lima de nuestro logo cierra la C del consultorio: es la parte online. Tus pacientes tienen su portal para ver
> sus turnos, cancelar o reprogramar dentro de las reglas que pongas vos, y pagar. Lo pueden instalar en el celular como
> una app.
>
> #turnosonline #consultorio #gestiondeconsultorios #saludargentina #agendaonline

**G7**
> Conectás tu cuenta de Mercado Pago y cobrás la seña o el turno completo con un link de pago. Si alguien no viene o
> cancela tarde, el cargo por ausencia queda registrado según tu regla. Y al cierre, la caja te muestra qué entró y por
> qué medio.
>
> #gestiondeconsultorios #consultorio #turnosonline #saludargentina #kinesiologia

**G8**
> La información de salud es sensible y la tratamos así. Podés activar la verificación en dos pasos y exportar tus datos
> cuando quieras, y tus pacientes pueden pedir la supresión de los suyos. Cada consultorio ve solo lo suyo.
>
> #historiaclinica #consultorio #gestiondeconsultorios #softwaremedico #saludargentina

**G9**
> Creá tu cuenta, cargá tus horarios y compartí tu link de turnos. Tenés 14 días para probar todo, sin poner tarjeta. Si
> venís de otro sistema o de una planilla, podés importar tus pacientes.
>
> Link en la bio. Condiciones en [web].
>
> #gestiondeconsultorios #turnosonline #consultorio #historiaclinica #agendaonline

**Concepto B · «CO» (si D-GA-15 elige el monograma):** fila del medio con el monograma grande (C en G4-G5, O en G5-G6,
cuidando que ninguna letra se corte en una costura: la C entera en G4 y la O entera en G6, con el punto lima en G5 como
unión), y las filas de arriba y de abajo con el patrón derivado de CO (LAB-2), cada una con uno de los mismos mensajes de
G1 a G9. Ventaja: las 6 piezas de patrón son más fáciles de leer solas. Desventaja: el logo ocupa solo una fila.

### 3.2 Los 6 posteos

Todos son carruseles 4:5 (1080 × 1350), salvo que se indique. Leyenda legal en cada pieza con precio u oferta.

#### P1 · Planes

- **Objetivo:** que se entienda en 30 segundos qué plan corresponde y cuánto sale. **Requiere** §0.1 puntos 1, 2, 4, 5 y 6.
- **Formato:** carrusel de 6 piezas.

> **Histórico (29-nov):** esta propuesta tenía montos; las redes salen **sin precios** (decisión 4 de WA2) y los
> vigentes son $ 23.400 / $ 78.900 / $ 136.900 (BRAND.md §8.1).

| # | Titular | Texto de la imagen |
|---|---|---|
| 1 | «Elegí tu plan.» | «Precios finales por mes. Todos con 14 días de prueba, sin tarjeta.» |
| 2 | «Individual · $29.900 por mes» | «1 usuario. Agenda, turnero online, historia clínica, cobros, obras sociales, reportes, portal del paciente y tu sitio web base.» (+ en Kinesiología: planes de tratamiento, sesiones, evaluaciones y ejercicios) |
| 3 | «Consultorio · $79.900 por mes» | «Hasta 5 usuarios. Todo lo de Individual, más salas (consultorios físicos). En Kinesiología: plantillas, favoritos y catálogo de ejercicios.» |
| 4 | «Clínica · $139.900 por mes» | «Hasta 10 usuarios. Todo lo de Consultorio, más sala de espera con llamado y pantalla de TV.» |
| 5 | «Libre · a medida» | «Para más usuarios o necesidades especiales. Lo armamos con vos.» |
| 6 | «Pagando el año, 10 % menos.» | «Individual $322.920 · Consultorio $862.920 · Clínica $1.510.920 por año. Link en la bio.» |

- Debajo de cada precio, si corresponde: «PRECIO SIN IMPUESTOS NACIONALES: $…» en letra más chica (Res. 4/2025).
- «Salas desde Consultorio» depende de WEB-0-E (decisión 8); hasta entonces, salas va en Clínica. Por eso los bullets se
  copian del código el día del diseño.
- **Texto del posteo:**

> Planes de Consultorio Online: tres con precio cerrado y uno a medida. Todos traen agenda, turnero online, historia
> clínica, cobros, reportes y portal del paciente; lo que cambia es cuántas personas usan la cuenta y algunas funciones
> para equipos más grandes. Probalo 14 días gratis, sin tarjeta. Si pagás el año entero, tenés 10 % de descuento.
>
> Precios finales en pesos, vigentes desde [fecha]. Condiciones en [web].
>
> #gestiondeconsultorios #softwaremedico #consultorio #turnosonline #historiaclinica

- **Llamado a la acción:** «Probalo gratis: link en la bio.»
- **Texto alternativo (pieza 1):** «Carrusel de planes. Elegí tu plan. Precios finales por mes, todos con 14 días de prueba
  sin tarjeta.»

#### P2 · Oferta lanzamiento

- **Objetivo:** empujar el pago anual en Consultorio y Clínica. **Requiere** §0.1 puntos 1 a 6.
- **Formato:** carrusel de 3 piezas.

| # | Titular | Texto de la imagen |
|---|---|---|
| 1 | «Pagá el año y tu sitio web va bonificado.» | «En los planes Consultorio y Clínica. Hasta el [fecha de fin].» |
| 2 | «Qué es el Sitio» | «La página de tu consultorio con turnos, servicios, profesionales, horarios, sedes y obras sociales, con tus fotos y tus colores. Vale $149.000 por única vez.» |
| 3 | «Cómo se aplica» | «1. Elegí Consultorio o Clínica. 2. Pagá el año (10 % menos). 3. El Sitio queda bonificado. Vigencia: del [inicio] al [fin].» |

- Mockup del Sitio con un consultorio **ficticio** («Consultorio Ejemplo»), nunca con la marca de un cliente real.
- **Texto del posteo:**

> Oferta lanzamiento: si elegís Consultorio o Clínica y pagás el año entero, el Sitio web de tu consultorio (que vale
> $149.000 por única vez) te queda bonificado. Además, el pago anual tiene 10 % de descuento.
>
> Válido del [inicio] al [fin]. Condiciones en [web].
>
> #gestiondeconsultorios #consultorio #softwaremedico #turnosonline #saludargentina

- **Llamado a la acción:** «Aprovechala: link en la bio.»
- No usar «gratis» para el Sitio: es «bonificado» y solo con el pago anual.

#### P3 · Sitio web del consultorio

- **Objetivo:** explicar los tres niveles y vender el Sitio. **Requiere** §0.1 puntos 2, 4 y 6 (por el precio).
- **Formato:** carrusel de 5 piezas, con mockups en marco de celular y de compu (`brand-kit/extras/`).

| # | Titular | Texto de la imagen |
|---|---|---|
| 1 | «Tu consultorio también tiene que estar en Google.» — alternativa sin promesa de posicionamiento: «Tu consultorio, con página propia.» | «Tres niveles, según lo que necesites.» |
| 2 | «Base · incluido» | «Logo, nombre, una frase y los botones «Sacar turno» e «Ingresar». En todos los planes.» |
| 3 | «Sitio · $149.000 una vez» | «Turnos, servicios, profesionales, contacto, horarios, sedes y obras sociales. Tus fotos, tus textos y tus colores. Bonificado con la oferta lanzamiento.» |
| 4 | «Sitio PRO · a presupuesto» | «Dominio propio y diseño a medida. Escribinos.» |
| 5 | «Se edita desde Configuración › Sitio web.» | «Link en la bio.» |

- Usar la alternativa del titular 1 salvo que haya algo concreto sobre buscadores para respaldarlo (no prometer
  «aparecer en Google»).
- Qué incluye el Sitio de $149.000 sigue el default D-GA-3 (plantilla extendida + puesta a punto inicial): confirmar.
- **Texto del posteo:**

> El sitio web de tu consultorio, en tres niveles. Base viene incluido en todos los planes: tu logo, una frase y los
> botones para sacar turno e ingresar. El Sitio suma servicios, profesionales, horarios, sedes y obras sociales, con tus
> fotos y tus colores, por $149.000 una sola vez (o bonificado con la oferta lanzamiento). Y si querés dominio propio,
> está el Sitio PRO a presupuesto.
>
> Condiciones en [web].
>
> #consultorio #gestiondeconsultorios #turnosonline #saludargentina #kinesiologia

#### P4 · Turnero online

- **Objetivo:** mostrar la mecánica de punta a punta.
- **Formato:** carrusel de 6 piezas con escenas del turnero (lado del paciente) y de la agenda (lado del profesional).

| # | Titular | Texto de la imagen |
|---|---|---|
| 1 | «Dar turnos sin contestar mensajes.» | «Así funciona tu turnero online →» |
| 2 | «1. Compartís tu link.» | «Por WhatsApp, en tu bio de Instagram o en tu sitio.» |
| 3 | «2. Tu paciente elige.» | «Servicio, profesional, día y horario, desde el celular.» |
| 4 | «3. Paga la seña (si la pedís).» | «Con un link de pago de Mercado Pago, a tu cuenta.» |
| 5 | «4. Te llega el aviso.» | «Por mail y al celular. El turno ya está en tu agenda.» |
| 6 | «Vos ponés las reglas.» | «Horarios, anticipación, servicios y seña. Link en la bio.» |

- **Texto del posteo:**

> Turnero online con tu propio link. Tus pacientes eligen servicio, profesional, día y horario; si lo configurás, pagan
> la seña con Mercado Pago, y a vos te llega el aviso por mail y al celular. Vos decidís qué se puede reservar y con
> cuánta anticipación.
>
> Guardá este posteo para cuando armes tu link.
>
> #turnosonline #agendaonline #consultorio #gestiondeconsultorios #kinesiologia

- **Llamado a la acción:** «Probalo: link en la bio.» (Si dice «14 días gratis», lleva la leyenda.)
- No prometer recordatorios automáticos al paciente sin confirmar qué está activo en prod (WhatsApp está apagado).

#### P5 · Portal del paciente

- **Objetivo:** que el profesional vea el valor para sus pacientes (y que se lo cuente a ellos).
- **Formato:** carrusel de 5 piezas con escenas del portal en marco de celular.

| # | Titular | Texto de la imagen |
|---|---|---|
| 1 | «Tus pacientes también tienen su app.» | «Sin bajar nada de la tienda.» |
| 2 | «Ven sus turnos.» | «Los próximos y los pasados, en un lugar.» |
| 3 | «Cancelan o reprograman.» | «Dentro del plazo que definas vos.» |
| 4 | «Pagan desde el celular.» | «Señas y saldos con Mercado Pago.» |
| 5 | «La instalan en el celular.» | «Como cualquier app, desde el navegador. Link en la bio.» |

- **Texto del posteo:**

> El portal del paciente: tus pacientes ven sus turnos, cancelan o reprograman dentro de las reglas que pongas vos, y
> pagan desde el celular. Lo instalan como una app, sin pasar por la tienda. Menos mensajes para vos, más autonomía para
> ellos.
>
> #turnosonline #consultorio #gestiondeconsultorios #saludargentina #agendaonline

- Verificar antes de diseñar qué medios de pago ve el paciente en el portal (señas, saldos, cargos).

#### P6 · Cobros

- **Objetivo:** mostrar el circuito de la plata, de la seña a la caja.
- **Formato:** carrusel de 6 piezas.

| # | Titular | Texto de la imagen |
|---|---|---|
| 1 | «Cobrá antes, durante y después del turno.» | «El circuito completo →» |
| 2 | «Antes: la seña.» | «O el turno completo, con un link de pago de Mercado Pago. Entra a tu cuenta.» |
| 3 | «Si no viene: el cargo.» | «Cargo por ausencia o por cancelación tarde, según tu regla.» |
| 4 | «En el consultorio: la caja.» | «Qué entró hoy y por qué medio. Copagos y obras sociales.» |
| 5 | «Entre profesionales: el reparto.» | «El porcentaje de cada uno, calculado.» |
| 6 | «Y a fin de mes, los reportes.» | «Link en la bio.» |

- **Texto del posteo:**

> Cobros sin perseguir a nadie. Pedí seña o el turno completo con un link de pago de Mercado Pago; si alguien no viene o
> cancela tarde, el cargo por ausencia queda registrado según tu regla. En el consultorio, la caja del día muestra qué
> entró y por qué medio, con copagos y obras sociales. Y si trabajan varios profesionales, el reparto sale solo.
>
> #gestiondeconsultorios #consultorio #turnosonline #saludargentina #softwaremedico

- Si se habla de devoluciones: «reintegro». Sin montos reales de clientes; montos ficticios en las escenas.

### 3.3 Los 3 reels (15 a 30 s)

Comunes: sin voz en off (no la generamos); el texto en pantalla hace de subtítulo y va en la zona segura (§1.2).
Música de la Meta Sound Collection o con licencia comercial. Rótulo «Datos ficticios» fijo y chico. Cierre con logo
animado (`brand-kit/logo-motion/`). Si el cierre menciona la prueba gratis o un precio, **la leyenda legal se ve los
últimos 5 s.** Portada: título entre y 420 y 1500. Primer cuadro ya con texto (no arrancar en negro).

#### R1 · «Tu agenda se llena sola» (22 a 25 s)

- **Objetivo:** alcance; mostrar el turnero. **Formato:** reel 1080 × 1920; también como historia en tres partes.
- **Recaudo:** el título es una promesa; el reel la aterriza en la mecánica (la llenan tus pacientes desde tu link). Nada
  de «más pacientes».

| Tiempo | Plano | Texto en pantalla |
|---|---|---|
| 0,0-1,5 s | **Gancho.** Celular bloqueado, 23:47, notificación «Nuevo turno online · Jueves 10:30» (paciente ficticio). | «Son las 23:47 y no estás contestando mensajes.» |
| 1,5-4 s | Zoom a la notificación; aparece el título. | «Tu agenda se llena sola.» → «(Bueno: la llenan tus pacientes.)» |
| 4-8 s | Burbuja de chat genérica (sin logo de WhatsApp) con el link; tap. | «Compartís tu link.» |
| 8-12 s | Escena del turnero: elegir servicio y profesional. | «Tu paciente elige servicio…» |
| 12-15 s | Escena: día y horario. | «…día y horario.» |
| 15-18 s | Escena: «Pagar seña» con Mercado Pago (opcional). | «Si querés, paga la seña.» |
| 18-21 s | Vista semanal de la agenda que se va completando (lapso). | «Y el turno aparece en tu agenda.» |
| 21-25 s | **Cierre.** Logo + llamado a la acción + leyenda legal. | «Turnos online con tu link. Probalo 14 días gratis · link en la bio.» |

- **Portada:** «Tu agenda se llena sola» sobre la vista semanal.
- **Texto del posteo:**

> Tu agenda se llena sola (bueno: la llenan tus pacientes, desde tu link). Elegís qué se puede reservar, ellos eligen día
> y horario, y vos recibís el aviso. Probalo 14 días gratis, sin tarjeta: link en la bio. Condiciones en [web].
>
> #turnosonline #agendaonline #consultorio #gestiondeconsultorios #kinesiologia

#### R2 · «Tu consultorio en el celular» (22 a 26 s)

- **Objetivo:** mostrar que todo funciona desde el celular, para el profesional y para el paciente.
- **Formato:** reel; escenas en marco de celular (`brand-kit/extras/`), con transiciones del patrón de marca.

| Tiempo | Plano | Texto en pantalla |
|---|---|---|
| 0,0-1,5 s | **Gancho.** Un celular entra a cuadro y la pantalla se enciende con el logo. | «Todo tu consultorio entra acá.» |
| 1,5-5 s | Agenda del día en el celular; tap en «Llegó». | «La agenda del día.» |
| 5-9 s | Ficha de un paciente ficticio; se agrega un registro. | «La historia clínica.» |
| 9-13 s | Se registra un cobro en la caja o se envía un link de pago. | «Los cobros.» |
| 13-18 s | Cambio de lado: el portal del paciente instalado; reprograma un turno. | «Y del otro lado, tus pacientes.» |
| 18-22 s | Celular, tablet y compu juntos con la misma agenda. | «En el celular, la tablet o la compu.» |
| 22-26 s | **Cierre.** Logo + llamado a la acción. | «Consultorio Online · link en la bio.» |

- **Texto del posteo:**

> Tu consultorio en el celular: la agenda del día, la historia clínica y los cobros, y del otro lado tus pacientes con su
> portal. También en la tablet y en la compu, con lo mismo al mismo tiempo.
>
> #consultorio #gestiondeconsultorios #turnosonline #historiaclinica #saludargentina

#### R3 · «Tus datos, seguros» (24 a 28 s)

- **Objetivo:** confianza. Sin precio ni oferta: no lleva leyenda.
- **Recaudo:** nada de «100 % seguro», «inhackeable» ni cumplimientos que no estén verificados. Solo medidas concretas.
  Contrastar cada frase con `.docs/SECURITY.md` antes de producir.

| Tiempo | Plano | Texto en pantalla |
|---|---|---|
| 0,0-2 s | **Gancho.** Pila de carpetas que se dispersa. | «¿Dónde están las historias clínicas de tus pacientes ahora mismo?» |
| 2-6 s | Pantalla de verificación en dos pasos (código). | «Verificación en dos pasos, con app o con email.» |
| 6-10 s | Dos consultorios ficticios separados por una línea; un equipo con roles. | «Cada consultorio ve solo lo suyo. Cada persona, lo que su rol necesita.» |
| 10-14 s | Descarga de la exportación. | «Exportás tus datos cuando quieras.» |
| 14-18 s | Pedido de supresión que pasa a «Ejecutado». | «Si un paciente pide borrar sus datos, hay un camino para hacerlo.» |
| 18-22 s | Algo «eliminado» aparece en Configuración › Archivados y se restaura. | «Lo que eliminás se archiva. Y se puede restaurar.» |
| 22-28 s | **Cierre.** Logo. | «Tus datos, seguros. Y siempre tuyos. Más en la bio.» |

- **Texto del posteo:**

> La información de salud es sensible. Por eso: verificación en dos pasos, cada consultorio ve solo lo suyo, exportás tus
> datos cuando quieras, tus pacientes pueden pedir la supresión de los suyos y lo que eliminás se archiva para que no se
> pierda por un error. Contamos el detalle en la web (link en la bio).
>
> #historiaclinica #consultorio #gestiondeconsultorios #softwaremedico #saludargentina

---

## 4. Plantillas recurrentes

Cada una se arma como plantilla HTML → PNG (`brand-kit/templates/`) y se sube a Canva para editar el texto. Los
**campos variables** son las columnas de la planilla para la creación masiva.

| Plantilla | Objetivo y pilar | Formato | Estructura | Campos variables | Ritmo |
|---|---|---|---|---|---|
| **Frase** | Identificación (pilar 2) | Post 4:5 | Fondo de color de marca liso o patrón; frase de 8 a 16 palabras centrada en navy o blanco; isotipo chico abajo. | `frase`, `color_fondo` | 1 cada 2 semanas |
| **Consejo** | Guardados (pilar 3) | Carrusel 4:5 de 5 a 7 piezas | Portada con promesa concreta («Cómo escribir tu política de cancelación»); una idea por pieza con número grande; pieza final «Guardalo» + cómo se hace en la app. | `titulo`, `paso_1..5`, `cierre` | 1 por semana desde el mes 2 |
| **Novedad** | Producto que avanza (pilar 5) | Post 4:5 + historia | Etiqueta lima «Nuevo»; captura de la función (datos ficticios); qué cambia en una frase; dónde se encuentra (ruta en la app). | `nombre_funcion`, `que_cambia`, `ruta`, `captura` | Cuando haya |
| **Funcionalidad de la semana** | Mostrar el producto (pilar 1) | Carrusel o reel corto (10 a 15 s) | Problema → función → 3 pasos → resultado operativo (no clínico) → llamado a la acción. | `problema`, `funcion`, `paso_1..3`, `captura_1..3` | 1 por semana |
| **Antes y después** | Contraste (pilares 1 y 2) | Post 4:5 partido o carrusel de 2 | Arriba «Antes» (planilla, chat, carpeta, ilustrado o genérico) y abajo «Ahora» (la escena de la app). **Antes y después de la gestión, nunca del paciente.** | `antes_texto`, `ahora_texto`, `ahora_captura` | 1 cada 2 semanas |
| **Cuenta regresiva de la oferta** | Urgencia honesta (pilar 5) | Historia 9:16 (+ post en la última semana) | Número grande de días restantes; «Oferta lanzamiento: el Sitio bonificado pagando el año»; fecha de fin; sticker de link; leyenda legal. | `dias_restantes`, `fecha_fin` | Días −14, −7, −3, −1 |
| **Caso de un consultorio** | Prueba social (pilar 6) | Carrusel 4:5 de 5 piezas | Quiénes son (nombre del consultorio, profesión, ciudad) → cómo trabajaban → qué usan → una cita textual → llamado a la acción. **Solo con consentimiento escrito** que cubra nombre, foto, cita y plazo; sin cifras de resultado; sin datos de pacientes; sin honorarios del profesional sin chequear su colegio. | `consultorio`, `profesion`, `ciudad`, `cita`, `foto_autorizada` | Cuando haya consentimiento |

**Para las historias del día a día** (no son plantillas de feed): encuesta («¿Cómo das turnos hoy?»), caja de preguntas,
«esto o aquello», detrás de escena del equipo, recordatorio del último posteo con sticker.

---

## 5. Calendario de los primeros 30 días

Supuestos: arranca un lunes; una persona sola; ~4 a 5 horas por semana con las piezas ya producidas en MKT-2 y MKT-3.
**Feed de a 3 por semana** para que el logo quede entero cada fin de semana (§1.3). Sin publicaciones fijadas.
Si los puntos 1 a 6 de §0.1 no están resueltos en la semana 4, P1 y P2 se corren y en su lugar van «Consejo» y
«Antes y después»; G9 sale con su variante sin prueba gratis.

| Día | Feed | Formato | Historias |
|---|---|---|---|
| 1 · lun | **Fila de abajo: G9, G8, G7** (en ese orden, con 5 a 10 min entre cada una) | 3 posts | «Arrancamos» + sticker de link |
| 2 · mar | **Fila del medio: G6, G5, G4** | 3 posts | Encuesta: «¿Cómo das turnos hoy? WhatsApp / teléfono / un sistema» |
| 3 · mié | **Fila de arriba: G3, G2, G1** | 3 posts | «La grilla está completa: mirá el perfil» |
| 4 · jue | — | — | Resultado de la encuesta + «G2: turnos con tu link» |
| 5 · vie | — | — | Caja de preguntas: «¿Qué te gustaría que te mostremos?» |
| 6 · sáb | — | — | — |
| 7 · dom | — | — | — |
| 8 · lun | **P4 · Turnero** | Carrusel | Pieza 3 de P4 + «mirá el posteo» |
| 9 · mar | — | — | Detrás de escena: cómo armamos la escena del turnero |
| 10 · mié | **R1 · «Tu agenda se llena sola»** | Reel | Compartir el reel |
| 11 · jue | — | — | Encuesta: «¿Pedís seña? Sí / No / Lo estoy pensando» |
| 12 · vie | **P5 · Portal del paciente** | Carrusel | — |
| 13 · sáb | — | — | — |
| 14 · dom | — | — | — |
| 15 · lun | **P6 · Cobros** | Carrusel | Resultado de la encuesta de la seña |
| 16 · mar | — | — | «Esto o aquello»: planilla o sistema |
| 17 · mié | **R2 · «Tu consultorio en el celular»** | Reel | Compartir el reel |
| 18 · jue | — | — | Respuesta a una pregunta de la caja |
| 19 · vie | **P3 · Sitio web** | Carrusel | Mockup del Sitio + sticker de link |
| 20 · sáb | — | — | — |
| 21 · dom | — | — | — |
| 22 · lun | **P1 · Planes** (requiere §0.1) | Carrusel | Cuenta regresiva de la oferta (día −14, si la oferta ya tiene fecha) |
| 23 · mar | — | — | Pregunta frecuente: «¿Qué plan me conviene?» |
| 24 · mié | **R3 · «Tus datos, seguros»** | Reel | Compartir el reel |
| 25 · jue | — | — | Encuesta: «¿Usás verificación en dos pasos?» |
| 26 · vie | **P2 · Oferta lanzamiento** (requiere §0.1) | Carrusel | Mockup del Sitio + condiciones |
| 27 · sáb | — | — | — |
| 28 · dom | — | — | — |
| 29 · lun | **Consejo:** «Cómo escribir tu política de cancelación» | Carrusel | Cuenta regresiva (día −7, si corresponde) |
| 30 · mar | — | — | Recap del mes: «Lo que mostramos» con links a los posteos |

**Total del mes:** 9 piezas de grilla + 6 posteos + 3 reels + 1 consejo = 19 de feed; ~16 historias. Entra en el plan
gratis de Metricool (20 por mes) si las historias se publican desde la app o desde Meta Business Suite.

**Medir cada lunes (10 minutos):** alcance y vistas de cada pieza, guardados y envíos por mensaje directo, visitas al
perfil y toques en el link de la bio. Al cerrar el mes, repetir el formato que más guardó y el gancho que más retuvo, y
probar el siguiente gancho con «reel de prueba».

---

## 6. Perfil: usuario, nombre, bio, destacadas y enlace

**Usuario sugerido** (en este orden; **no verifiqué disponibilidad**: probarlo en la app). Que coincida con el dominio si
se puede.

1. `consultorioonline`
2. `consultorio.online`
3. `consultorioonline.ar`
4. `consultorioonline.app`
5. `consultorioonline_ar`

**Campo «Nombre»** (buscable; se puede cambiar dos veces cada 14 días): «Consultorio Online | Turnos y agenda» (36
caracteres). Si la app pide 30 o menos (las guías no coinciden en el límite): «Consultorio Online · Turnos».

**Categoría:** Software (o «Producto/servicio»). Cuenta de empresa.

**Bio** (hasta 150 caracteres):

- Antes de BIL: «Gestión para consultorios de salud: agenda, turnos online, historia clínica, cobros y portal del paciente. Conocelo
  en el link.»
- Con BIL: «Agenda, turnos online, historia clínica y cobros para tu consultorio. Probalo 14 días gratis, sin tarjeta. Link
  abajo.»

**Enlaces de la bio** (hasta 5; el primero es el que se ve):

1. «Probar gratis» → alta (o «Conocer» → landing, antes de BIL).
2. «Planes y precios» → página de precios.
3. «Oferta lanzamiento» → condiciones con vigencia, oferente y CUIT (la web que nombra la leyenda).
4. «Seguridad y datos» → página `/seguridad` (WEB).
5. «Ayuda y contacto» → `/ayuda` o `/contacto`.

**Destacadas** (portadas 1080 × 1920 con ícono de `brand-kit/extras/`, en lima sobre sky o en blanco sobre navy):
«Empezá» (cómo arrancar en 3 pasos) · «Turnero» · «Portal» · «Cobros» · «Planes» · «Oferta» (mientras dure) ·
«Seguridad» · «Novedades».

---

## 7. Qué no hacer

- Publicar algo con datos, caras o voces de pacientes reales, aunque estén «tapados».
- Prometer resultados de salud, «más pacientes» o porcentajes de mejora.
- Usar «líder», «el mejor», «+N consultorios» o testimonios sin consentimiento escrito y respaldo.
- Publicar un precio o una oferta sin precio final, sin vigencia o sin la leyenda legal.
- Llamar «gratis» al Sitio: es «bonificado» con el pago anual.
- Prometer funciones que no tiene el plan o el tipo de consultorio (sala de espera y TV en Individual; ejercicios a un
  psicólogo; recordatorios por WhatsApp).
- Más de 5 hashtags, o hashtags genéricos tipo #reels, #explore o #fyp.
- Subir videos con marca de agua de otra app o plantillas y música sin licencia comercial.
- Fijar 1 o 2 publicaciones mientras se quiere conservar el mosaico.
- Poner texto pegado a los bordes: en la grilla y en los reels se corta o queda tapado.
- Usar ganchos sobre la salud de quien mira si después se promociona la pieza («¿Te duele…?»).
- Responder consultas clínicas por mensaje directo: se deriva al profesional.

---

## 8. Qué no pude verificar

- **Contenido y frecuencia de las cuentas de la competencia:** Instagram no se deja leer sin sesión; solo tengo seguidores
  y cantidad de publicaciones (de fecha desconocida) y lo que dicen sus sitios.
- **«TurnoApp»:** no encontré un producto con ese nombre. **Medesk** y **Doctoralia Argentina:** sin cuenta de Instagram
  encontrada.
- **Zonas seguras de reels e historias:** no hay especificación oficial de Meta; las cifras son de terceros y no coinciden.
- **Recorte de la grilla:** si los 4:5 se recortan de los costados (lo que da la cuenta) o de arriba y abajo (lo que
  dicen algunas guías). Probarlo en una cuenta privada.
- **Límites de caracteres** del campo «Nombre» (30 o 64) y del texto alternativo (100, según una guía).
- **Volumen de los hashtags sugeridos** y qué aparece hoy bajo «consultorio online» (no lo busqué para no exponer el nombre).
- **Código de ética de COKIBA** (el PDF no respondió) y el artículo 20 de la Ley 17.132 (no lo pude leer en texto oficial).
- **Si la leyenda de la Res. 446/2025 y el precio sin impuestos de la Res. 4/2025 aplican** a una suscripción que
  contratan profesionales para su actividad: depende de si son consumidores finales. Lo define el abogado con el
  contador.
- Un aviso del Boletín Oficial del 27-feb-2026 que menciona derogar la Res. 12/2024: solo vi los considerandos. La norma
  vigente según argentina.gob.ar y Marval es la 446/2025.
- **Música para cuentas de empresa:** el tamaño y los términos de la Meta Sound Collection salen de fuentes de
  vendedores de música, no de Meta.

---

## 9. Fuentes consultadas

**Cuentas de referencia y mercado**

- [DrApp — sitio oficial](https://www.drapp.com.ar/)
- [Forbes Argentina: 10 Promesas, cómo es DrApp](https://www.forbesargentina.com/negocios/10-promesas-como-drapp-plataforma-gestion-consultorios-medicos-ya-aspira-expandirse-latam-n4674)
- [Instagram: DrApp (@drapp.oficial)](https://www.instagram.com/drapp.oficial/) (fragmento del buscador)
- [Mercado: Grupo Cormos adquiere ConsultorioMOVIL](https://mercado.com.ar/negocios/grupo-cormos-adquiere-consultoriomovil-e-invierte-1000-millones-para-expandir-soluciones-digitales-en-salud)
- [Mercado: Grupo Cormos presenta Crontu](https://mercado.com.ar/protagonistas/grupo-cormos-presenta-crontu-una-nueva-plataforma-de-conexion-entre-pacientes-y-profesionales)
- [Ámbito: Grupo Cormos compró otra startup para su marketplace de turnos](https://www.ambito.com/negocios/salud-grupo-cormos-compro-otra-startup-su-marketplace-turnos-medicos-y-ya-lleva-invertidos-us3-millones-n6086763)
- [Instagram: ConsultorioMOVIL (@consultmovil)](https://www.instagram.com/consultmovil/) (fragmento del buscador)
- [Capterra: TurnoBoost](https://www.capterra.co.uk/software/1089783/TurnoBoost)
- [Instagram: Doctoralia para Profissionais (@doctoraliamed)](https://www.instagram.com/doctoraliamed/), [Doctoralia Colombia](https://www.instagram.com/doctoralia_co/), [Doctoralia España](https://www.instagram.com/doctoralia.es/) (fragmentos del buscador)
- [AgendaPro: software para kinesiólogos en Argentina](https://agendapro.com/ar/kinesiologos/software-para-kinesiologos)
- [AgendaPro: Instagram para médicos (blog, abril de 2025)](https://agendapro.com/blog/instagram-para-medicos/)
- [Instagram: AgendaPro (@agendapro_software)](https://www.instagram.com/agendapro_software/) (fragmento del buscador)
- [Instagram: Reservo (@reservo_software)](https://www.instagram.com/reservo_software/) (fragmento del buscador) · [Reservo — sitio](https://www.reservo.cl/) · [Medesk: reseña de Reservo](https://www.medesk.net/es/blog/reservo-review/)
- [Medesk — sitio en español](https://www.medesk.net/es/)
- [Instagram: Nubimed (@nubimed)](https://www.instagram.com/nubimed/) (fragmento del buscador)
- [Jane: Social media to build your practice](https://frontdesk.jane.app/articles/social-media-build-your-practice) · [Jane: tips to start your clinic's social media presence](https://jane.app/blog/helpful-tips-to-start-your-clinic-s-social-media-presence)
- [Sked Social: 5 healthcare brands thriving on social media](https://skedsocial.com/blog/5-healthcare-brands-thriving-on-social-media)
- [Zocdoc: You've Got Options 2026](https://www.zocdoc.com/about/news/zocdoc-launches-youve-got-options-2026/)
- [Buffer: 10 ideas for your Instagram as a B2B company](https://buffer.com/resources/instagram-for-b2b/) · [Socialinsider: Instagram B2B marketing](https://www.socialinsider.io/blog/instagram-b2b-marketing-techniques/)

**Buenas prácticas de Instagram**

- [Inquirer: Bye squares, why Instagram switched to a taller grid](https://usa.inquirer.net/165044/bye-squares-why-instagram-switched-to-a-taller-grid)
- [Social Media Today: Instagram chief flags coming changes to profile grid](https://www.socialmediatoday.com/news/instagram-chief-flags-coming-changes-profile-grid-displays/724532/)
- [Sked Social: updated Instagram grid planner](https://skedsocial.com/blog/skeds-updated-instagram-grid-planner) · [Oktopost: Instagram grid size guide](https://www.oktopost.com/blog/instagram-grid-size-guide/)
- [Engadget: Instagram finally lets you reorder posts on your grid (8-jun-2026)](https://www.engadget.com/2190179/instagram-how-to-reorder-grid/)
- [Social Media Today: Instagram implements new limits on hashtag use](https://www.socialmediatoday.com/news/instagram-implements-new-limits-on-hashtag-use/808309/) · [Business Today: Instagram limits hashtags to 5](https://www.businesstoday.in/technology/news/story/no-more-hashtag-stuffing-instagram-limits-hashtag-usage-to-just-5-per-reel-and-post-507444-2025-12-19)
- [Storrito: 20-slide carousels](https://storrito.com/resources/how-instagrams-20-slide-carousels-work-and-what-the-new-limits-are/)
- [Lilach Bullock: ideal size for Reels](https://www.lilachbullock.com/ideal-size-instagram-reels-avoid-cropping/) · [AdaptlyPost: social media safe zones 2026](https://adaptlypost.com/blog/social-media-safe-zones-2026-complete-guide) · [Frameo: reel size](https://frameo.ai/blog/reel-size/)
- [Hootsuite: Instagram Reel size and length](https://blog.hootsuite.com/instagram-reel-size-length/)
- [Metricool: Instagram Reels length](https://metricool.com/instagram-reels-length/) · [Later: Instagram Reels algorithm](https://later.com/blog/instagram-reels-algorithm/)
- [Socialinsider: 2026 Instagram organic benchmarks](https://www.socialinsider.io/blog/instagram-benchmark-report/)
- [Planoly: are Instagram trial reels worth it](https://www.planoly.com/blog/are-instagram-trial-reels-worth-it)
- [SocialPilot: how often to post on Instagram](https://www.socialpilot.co/instagram-marketing/how-often-to-post-on-instagram) · [Dash Social: how often should you post on Instagram](https://www.dashsocial.com/blog/how-often-should-you-post-on-instagram) · [Shopify: how often to post on Instagram](https://www.shopify.com/blog/how-often-post-instagram)
- [Instagram Help Center: write alt text](https://help.instagram.com/iphone-app/503708446705527)
- [TechCrunch: up to 5 links in bio](https://techcrunch.com/2023/04/18/instagram-takes-on-linktree-and-others-with-support-for-up-to-5-links-in-bio/)
- [Metricool: Instagram content now appears in Google Search](https://metricool.com/instagram-indexing-on-google/)
- [Later: Instagram SEO](https://later.com/blog/instagram-seo/)
- [PetaPixel: new Instagram policies target reposted content (abril de 2026)](https://petapixel.com/2026/04/30/new-instagram-policies-target-reposted-content/)
- [Krumzi: highlight cover size](https://www.krumzi.com/blog/instagram-highlight-cover-size) · [Instasize: highlight cover](https://instasize.com/tools/image-resizer/instagram/highlight-cover)
- [Soundstripe: Instagram music library](https://www.soundstripe.com/blogs/instagram-music-library)
- [SocialBee: schedule Instagram Stories](https://socialbee.com/blog/schedule-instagram-stories/)

**Grilla de 9**

- [Your Social Team: 3, 6 or 9-part puzzle for the new 2025 IG layout](https://your-social-team.squarespace.com/blog/how-to-make-a-3-part-6-part-or-9-part-puzzle-or-grid-image-for-instagram-that-works-with-the-new-2025-ig-layout)
- [Your Social Team: puzzles and split images for the new grid](https://your-social-team.squarespace.com/blog/how-to-create-puzzle-posts-for-the-new-instagram-grid)
- [Storrito: Instagram grid maker](https://storrito.com/tools/instagram-grid/)
- [Statusbrew: 11 Instagram grid layout ideas](https://statusbrew.com/learn/instagram-grid-layout-ideas/)

**Marco legal (orientación)**

- [Ley 25.326 de Protección de Datos Personales (texto actualizado)](https://www.argentina.gob.ar/normativa/nacional/ley-25326-2000-64790/actualizacion)
- [Ley 26.529 de Derechos del Paciente](https://www.argentina.gob.ar/normativa/nacional/160432/texto)
- [Ley 24.240 de Defensa del Consumidor](https://www.argentina.gob.ar/normativa/nacional/ley-24240-638/texto)
- [Boletín Oficial: Disposición 954/2025 (botón de arrepentimiento y de baja)](https://www.boletinoficial.gob.ar/detalleAviso/primera/330827/20250904) · [Allende & Brea: comentario](https://allende.com/administrativo/el-gobierno-refuerza-la-proteccion-al-consumidor-en-el-comercio-electronico-09-05-2025/)
- [Marval: el nuevo régimen de la publicidad (Res. 446/2025)](https://www.marval.com/publicacion/el-nuevo-regimen-de-la-publicidad-en-defensa-al-consumidor-17391) · [abogados.com.ar: Res. 446/2025](https://abogados.com.ar/resolucion-4462025-secretaria-de-industria-y-comercio-ministerio-de-economia-una-nueva-regulacion-para-toda-publicidad-de-bienes-y-servicios/37857) · [argentina.gob.ar: Res. 12/2024 (abrogada)](https://www.argentina.gob.ar/normativa/nacional/resoluci%C3%B3n-12-2024-398486)
- [Boletín Oficial: Resolución SIyC 4/2025 (exhibición de precios)](https://www.boletinoficial.gob.ar/detalleAviso/primera/319787/20250117)
- [Marval: nuevo régimen de lealtad comercial (Decreto 274/2019)](https://www.marval.com/publicacion/nuevo-regimen-de-lealtad-comercial-en-la-argentina-13349)
- [Diario Judicial: publicidad en redes sociales, qué exige la normativa argentina](https://www.diariojudicial.com/news-104439-publicidad-en-redes-sociales-que-exige-la-normativa-argentina-a-marcas-e-influencers)
- [Diario Judicial: derecho a la imagen en redes sociales de empresas](https://www.diariojudicial.com/news-86393-derecho-a-la-imagen-en-redes-sociales-de-empresas) · [Marval: condenan a una aerolínea por uso indebido de imagen](https://www.marval.com/publicacion/condenan-a-una-aerolinea-por-uso-indebido-de-imagen-17415)
- [Ley 17.132 de Ejercicio de la Medicina (AFIP)](https://biblioteca.afip.gob.ar/dcp/LEY_C_017132_1967_01_24)
- [FePRA: Código de Ética](https://fepra.org.ar/wp-content/uploads/2021/06/Codigo-de-E%CC%81tica-de-la-FePRA.pdf) (citado por un trabajo académico; no lo leí completo) · [COKIBA: Código de Ética](https://www.cokiba.org.ar/wp-content/uploads/2022/05/Codigo-de-etica.pdf) (no respondió)
- [Meta: Privacy violations and personal attributes (normas de anuncios)](https://transparency.meta.com/policies/ad-standards/objectionable-content/privacy-violations-personal-attributes/)

**Herramientas**

- [Remotion: License & Pricing](https://www.remotion.dev/docs/license/pricing) · [Remotion: License FAQ](https://www.remotion.dev/docs/license/faq) · [Remotion: LICENSE.md](https://github.com/remotion-dev/remotion/blob/main/LICENSE.md)
- [Brenda Cadman: qué hace Canva Pro que el gratis no (marzo de 2026)](https://brendacadman.com/what-can-you-do-with-canva-pro-that-you-cant-do-for-free/) · [Louise Myers: cómo subir fuentes a Canva](https://louisem.com/400654/how-to-upload-fonts-canva)
- [TechRadar: los términos de CapCut](https://www.techradar.com/pro/popular-video-editing-app-capcut-wants-to-use-any-content-you-produce-for-free-forever-heres-what-you-should-know) · [Marketing4eCommerce: los nuevos términos de CapCut](https://marketing4ecommerce.net/en/capcut-new-terms/)
- [MacRumors: Instagram presenta Edits](https://www.macrumors.com/2025/01/20/instagram-unveils-edits-app/) · [CreatorFlow: Edits vs CapCut vs Captions](https://creatorflow.so/blog/best-video-editing-app-instagram-reels/)
- [Metricool: diferencias entre el plan gratis y el premium (ayuda)](https://help.metricool.com/es/main-differences-between-free-and-premium-plan-bl0v9) · [Metricool: Premium vs. Free](https://metricool.com/es/premium-vs-free-metricool)

**Del repo (solo lectura)**

- Plan GA §4 y §5.4 (`~/.claude/plans/necesito-que-asumas-el-nifty-flask.md`), decisiones D-GA-1 a D-GA-15.
- `components/ui/kine-logo.tsx` (geometría del «Sello C»), `app/globals.css` (tokens de color), `lib/brand.ts` (nombre y
  bajada), `lib/tenant-modules.ts` (qué módulo tiene cada plan y vertical), `app/cuenta/seguridad/page.tsx` (verificación
  en dos pasos con app o email), `.docs/ARCHITECTURE.md` ADR-034 (aviso al profesional por mail y push),
  `components/legal/next/terminos-content.tsx` (A13 pendiente: botón de baja o de arrepentimiento).
