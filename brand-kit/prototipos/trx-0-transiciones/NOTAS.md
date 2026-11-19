# TRX-0 · Transiciones entre páginas — notas

Noviembre de 2026 · Plan «GA» §5.6 (contrato) y §2c. Prototipo para que Martin elija la intensidad. No se tocó la app.

## Qué hay en esta carpeta

| Archivo | Qué es |
|---|---|
| `index.html` | Portada: los tres prototipos, una línea por intensidad, la línea de tiempo y la tabla de duraciones. |
| `app.html` | Maqueta del workspace (barra lateral, barra superior, contenido): Agenda semanal, Pacientes, un paciente y Caja. Mando arriba: intensidad (Hoy, A, B, C), red (80, 150, 400 ms y 1,5 s), esqueleto (el del plan o «suave»), «Lento ×4» y «Repetir». |
| `landing.html` | Inicio, Precios y Funcionalidades › Agenda en el lenguaje de `lab-4-sistema/landing-home.html`. Intensidad: Hoy, 1 · Entrada, 2 · Escalonada. |
| `turnero.html` | El asistente del turnero en celular (profesional → servicio → fecha → datos → listo), con ida y vuelta. Hoy o con entrada. |

Se abren con doble clic. Solo salen a buscar Onest y JetBrains Mono. Sin librerías.
Parámetros: `app.html?trx=a|b|c|hoy&net=80|150|400|1500&sk=suave&route=pacientes|paciente|caja`,
`landing.html?trx=hoy|1|2&page=precios|agenda`, `turnero.html?trx=hoy|on&step=0..3`.

**Qué es JavaScript y qué no.** En los tres archivos el script solo hace de router y de red: decide qué nodo entra al
DOM y cuándo (lo que en producción hacen Next y React). Ninguna animación está escrita en JS. Todo el CSS de las
transiciones está junto, en un bloque marcado «TRANSICIONES», y es el que se propone llevar a producción.

## Las intensidades

**App (solo opacidad).**
- **Hoy:** el template se funde en 120 ms, pero lo que se funde es el esqueleto; el contenido lo reemplaza de golpe.
  Cambiar de semana no avisa nada hasta que llega.
- **A · Sutil:** esqueleto 120 ms tras 80 ms de espera; el contenido entra entero en 160 ms.
- **B · Media:** mismo esqueleto; la página asoma entera en 120 ms y el encabezado, los filtros y el cuerpo terminan de
  aparecer con 40 ms entre uno y otro (200 ms cada uno). Total ≈ 280 ms.
- **C · Marcada:** mismo esqueleto; secciones cada 70 ms (280 ms cada una) y, adentro, filas y tarjetas en cascada de
  30 ms (tope de 8). Total ≈ 420 ms en la agenda y ≈ 630 ms en una lista.

**Landing (opacidad + 8 px).** **1 · Entrada:** el contenido de cada sección, 240 ms. **2 · Escalonada:** título →
bajada → contenido → resto, 320 ms cada pieza y 80 ms entre piezas (≈ 560 ms).

**Turnero (opacidad + 12 px de costado).** El cuerpo del paso entra en 180 ms: desde la derecha al avanzar, desde la
izquierda al volver.

## Recomendación por superficie

| Superficie | Recomiendo | Por qué |
|---|---|---|
| App y Plataforma | **A · Sutil**, con el **esqueleto «suave»** | Es una herramienta que se navega cientos de veces por día: la animación tiene que sacar el salto, no agregarse como espera. A termina 160 ms después de que llegan los datos; C deja la última fila legible ≈ 630 ms después. B es una alternativa razonable si se quiere algo más de presencia (no deja huecos y suma ≈ 120 ms). C, no: lo que se vino a leer (la lista) es lo último que aparece. |
| Cambio de semana | Lo mismo que la página: grilla a 50 % mientras carga y la semana nueva sube desde 50 % | Hoy es el peor caso: no hay ninguna señal. Con red rápida queda un parpadeo corto que confirma que la semana cambió (dos semanas parecidas se confunden). |
| Landing y públicas | **1 · Entrada** (240 ms, como dice el plan) | En producción el primer pantallazo ya tiene su propia entrada (los titulares que suben por máscara y `data-rv` de LAB-4). La 1 es el envoltorio corto que convive con eso. La 2 hace lo mismo que LAB-4 con otro gesto: si se elige, **reemplaza** al `rise` del primer pantallazo en la navegación interna; las dos juntas no. |
| Turnero | **Con entrada, 180 ms** | La dirección dice si vas o volvés, que es lo único que un asistente necesita comunicar. La tarjeta y los botones no se mueven. |
| Portal y auth | Sin cambios | Ya tienen entrada propia (plan §5.6). |

## Qué se vio en las secuencias de capturas

Método: screencast de Chromium vía Playwright (un cuadro cada 16 a 30 ms), con el clic como tiempo cero, armado en
hojas de contacto por escenario. 1366 × 768 y 390 × 844, las cuatro intensidades con red de 80, 150, 400 y 1500 ms,
más movimiento reducido. Consola sin errores y sin scroll horizontal en los cuatro archivos. Los tiempos de las
capturas llevan 20 a 60 ms de atraso respecto de los nominales (temporizadores y captura).

1. **Hoy, confirmado.** El esqueleto se funde de 0 a 120 ms y el contenido aparece en un solo cuadro. En el cambio de
   semana, entre el clic y la llegada no cambia un solo píxel (el screencast no emitió ningún cuadro).
2. **Red rápida (80 ms): el esqueleto no llega a verse** en A, B ni C. Se ve: página anterior → área vacía ≈ 100 ms →
   contenido. Con «Hoy» y la misma red, el esqueleto alcanza a pintarse un instante.
3. **El hueco de 80 ms existe.** Next reemplaza la página por el `loading.tsx` en el mismo clic, así que durante la
   espera el área de contenido queda vacía (solo el fondo). No molesta porque el ítem del menú ya respondió, pero es
   el costo del retardo: no conviene subirlo de 80 ms.
4. **Red «justa» (150 ms): el esqueleto del plan parpadea.** Entra a los 80 ms, llega a verse unos 60 a 100 ms y lo
   reemplaza el contenido. Es el rango más probable en producción con la base cerca. La variante **«suave»** (mismo
   retardo, 260 ms con `ease-in`) lo resuelve sin JS: a los 150 ms está casi transparente y no se percibe; con 400 ms
   llega entero igual. Es un cambio sobre los valores del §5.6 (120 ms → 260 ms): lo decide Martin.
5. **Entre el esqueleto y el contenido hay un cuadro vacío** (uno, ≈ 16 ms) en las tres intensidades: React saca el
   esqueleto y el contenido arranca en opacidad 0. Sin JS no hay fundido cruzado. Con la curva elegida a los 30 ms ya
   está al 60 % y no se lee como parpadeo.
6. **B y C, primera versión, dejaban la pantalla vacía.** Con cada bloque esperando su turno en opacidad 0, entre el
   esqueleto lleno y la lista pasaban 150 a 300 ms de pantalla en blanco. Corregido: la página asoma entera en 120 ms y
   los bloques suben desde 30 % (no desde 0). En las capturas ya no hay hueco: esqueleto → página tenue → se termina
   de definir de arriba hacia abajo.
7. **Las tarjetas de vidrio no saltan.** Era el riesgo de fundir un contenedor con `backdrop-filter` adentro; en las
   capturas el desenfoque no cambia al terminar el fundido.
8. **Cambio de semana.** La grilla empieza a atenuarse a los ≈ 190 ms y la barra aparece arriba; al llegar, la semana
   nueva sube desde 50 % sin salto. En celular, igual (tres días).
9. **Landing.** Con la 1 y la 2 el fondo de la sección cambia en el acto y entra el contenido. Probé fundir el
   contenedor entero (`landing.html?trx=1&wrap=1`): entre Inicio y Precios se ve **un destello oscuro de ≈ 60 ms** (el
   fondo del `body`). Por eso la regla anima el contenido de las secciones y no el contenedor.
10. **Turnero.** A los 14 ms el cuerpo está vacío, a los 54 ms al 80 % y a los 120 ms terminó. La tarjeta cambia de
    alto en el acto (no se anima el alto de un bloque con texto) y los botones acompañan.
11. **Movimiento reducido.** Sin fundidos ni desplazamientos en los tres. En la app el esqueleto aparece entero
    después de su espera, sin brillo; la barra queda llena y quieta; el contenido aparece entero.
12. **La barra con respuestas cortas.** Con 150 ms aparece a los 100 ms y enseguida «llega» y se va: es un destello
    de ≈ 250 ms. Es un tema de LOAD (ver abajo), no de TRX.

## Cómo se traduce a producción

### App y Plataforma — `app/globals.css` (sesión TRX-A, después de LOAD-K)

Con la opción A y el esqueleto suave. Los valores de B y C están en el bloque de `app.html`.

```css
/* Reemplaza a .k-page-in. Solo opacidad: un transform en el wrapper lo vuelve containing block de los
   position: fixed (PF-0c). `backwards`: durante la espera vale el `from`; al terminar no queda nada pisado. */
@keyframes k-route-in { from { opacity: 0; } }
@keyframes k-swap-in  { from { opacity: 0.5; } }

/* El esqueleto espera 80 ms: una respuesta rápida no lo llega a mostrar. */
.k-route > [data-skeleton] { animation: k-route-in 260ms ease-in 80ms backwards; }   /* contrato: 120ms ease-out 80ms */
/* El contenido real entra con su propio fundido. */
.k-route > :not([data-skeleton]) { animation: k-route-in 160ms var(--ease-out) backwards; }

/* Cambio de solo consulta. */
.k-swap { animation: k-swap-in 160ms var(--ease-out) backwards; transition: opacity 120ms ease-out; }
html[data-nav="loading"] .k-swap { opacity: 0.5; transition: opacity 160ms ease-out 100ms; }

@media (prefers-reduced-motion: reduce) {
  .k-route > :not([data-skeleton]), .k-swap { animation: none; transition: none; }
  .k-route > [data-skeleton] { animation-duration: 1ms; }   /* conserva la espera, sin fundido */
}
```

- **Templates.** `app/(app)/template.tsx` cambia `k-page-in` por `k-route` (sigue siendo server component, un `<div>`).
  Template nuevo igual en `app/(platform)/plataforma/`.
- **Por qué funciona sin JS.** La animación está en los hijos del template, no en el template: corre cada vez que
  React inserta un nodo ahí (el esqueleto primero, la página después). Por eso también cubre `/pacientes` →
  `/pacientes/[id]`, donde el template no se remonta.
- **A verificar al construir (lo que el plan dejó pendiente):**
  1. **Los ocho sub-layouts de `(app)`** (`caja`, `sala`, `planes`, `reportes`, `biblioteca`, `diagnostico`,
     `seguimiento`, `terapia-manual`). Ahí el `loading.tsx` y la página no son hijos directos del template: quedan
     dentro del layout de la sección y el selector `>` no los alcanza. Propuesta: que esos layouts envuelvan su
     `{children}` en `<div className="k-route">` (una línea por archivo). En el prototipo todas las páginas son hijas directas del
     template, Caja incluida: este caso **no está probado acá**.
  2. **Páginas con más de un nodo raíz o con fragmentos:** cada hijo directo se funde por separado (mismo tiempo, no
     se nota). Si alguna página monta un `position: fixed` como hijo directo, la opacidad no lo rompe.
  3. **LCP:** el contenido arranca en opacidad 0. En la app no importa para SEO; medirlo igual en `/agenda`.
  4. **`tests/unit/render/pf0c-loading.test.tsx`** afirma la clase del template: se actualiza con `[GA-TRX-A1..3]`.
- **Cambio de semana (`.k-swap`).** Dos maneras, de menor a mayor:
  - *Sin tocar React:* solo la regla de `html[data-nav]` (la grilla se atenúa y vuelve a 100 % cuando LOAD apaga
    `data-nav`). Con red rápida no pasa nada visible.
  - *Con `key`:* la capa de turnos de la grilla lleva `key={semana}` y la clase `.k-swap`; al llegar, sube desde 50 %.
    Conviene poner la `key` en la capa de turnos y no en la grilla entera, para no perder el scroll ni el estado.
    Es lo que muestra el prototipo. Ojo con el presupuesto de `/agenda` (179,9 de 180 kB): esto no suma JS.
- **Si se elige B o C:** las reglas usan `:nth-child` sobre los bloques de la página (`--i`) y, en C, una clase
  `.k-cascade` en las listas y grillas (`--j`, tope 8). C obliga a tocar cada lista para ponerle la clase.

### Barra de navegación — nota para LOAD-K

El prototipo mantiene la barra mientras hay un esqueleto montado con una sola regla, sin JS:
`html:has(.k-route > [data-skeleton]) .k-navprog i { … }`. Hace falta porque el script de LOAD apaga `data-nav` cuando
cambia la URL, y con `loading.tsx` eso pasa en el mismo clic: **sin esa regla, en las rutas con esqueleto la barra no
llega a verse nunca** (entra a los 100 ms) y queda solo para los cambios de consulta y las rutas sin `loading.tsx`.
Las dos lecturas son válidas («un solo indicador a la vista» de LAB-4 dice lo segundo); lo decide LOAD. En el
prototipo, al llegar la página la barra salta al final y se desvanece en 200 ms, todo en CSS.

### Landing y páginas públicas — `PageEnter` (sesión TRX-W, con WEB-0 B/D)

```css
@keyframes k-page-enter { from { opacity: 0; transform: translateY(8px); } }
/* Entra el contenido de cada sección; el fondo de la sección cambia en el acto. */
.k-page-enter > * > * { animation: k-page-enter 240ms var(--e-salida) backwards; }
@media (prefers-reduced-motion: reduce) { .k-page-enter > * > * { animation: none; } }
```

- `PageEnter` en `(marketing)/template.tsx` y en los anidados (`funcionalidades/`, `para/`) pone la clase **solo en
  una navegación interna**. Para saberlo hace falta un componente cliente mínimo (una bandera de módulo que se prende
  después de la primera hidratación, ≈ 0,1 kB): en la primera carga el HTML sale sin la clase y el LCP no cambia. Es
  el único JS de todo TRX y es de la landing, no de la app.
- La regla supone que cada página es una lista de `<section>` con su contenido adentro (así está LAB-4). Los patrones
  de fondo que sean hijos directos de la sección también entran con el contenido: si molesta, excluirlos con `:not()`.
- El encabezado y el pie son del layout: no se animan.
- Si se elige la 2: `[data-enter="1..4"]` en título, bajada, contenido y resto, 320 ms y 80 ms de escalón (bloque de
  `landing.html`), y se saca el `rise` del primer pantallazo cuando hay `k-page-enter`.

### Turnero — `components/booking/public-booking.module.css`

```css
@keyframes k-step-in   { from { opacity: 0; transform: translateX(12px); } }
@keyframes k-step-back { from { opacity: 0; transform: translateX(-12px); } }
.stepBody { animation: k-step-in 180ms var(--ease-out) backwards; }
[data-dir="back"] .stepBody { animation-name: k-step-back; }
@media (prefers-reduced-motion: reduce) { .stepBody { animation: none; } }
```

- El cuerpo del paso lleva `key={step}` y la tarjeta `data-dir="fwd" | "back"`; el asistente ya sabe si va o vuelve.
  Es estado de cliente que ya existe: no suma JS.
- Acá el desplazamiento es seguro: se mueve el cuerpo del paso, que no contiene elementos fijos. Si un paso abriera un
  overlay propio, tiene que salir por portal (como los de la app).
- La carga de horarios del paso «Fecha y hora» conserva su propio esqueleto: la entrada es del paso, no de los datos.

## Lo que queda afuera

- **Salida de la página anterior.** Sin JS y sin View Transitions no se puede animar lo que se va: desaparece en el
  clic. Se retoma con la tanda NX (plan §5.6).
- **Elementos que viajan** de la lista al detalle: igual, con NX.
- **Fundido cruzado** entre esqueleto y contenido: necesitaría mantener el esqueleto montado (JS). El cuadro vacío que
  queda no se percibe (punto 5).
- La pastilla «Cargando…» al segundo de espera y el punto del ítem del menú son de LOAD: no están en este prototipo.

## Lo que es de prototipo y no va tal cual

- `html[data-trx]`, `data-sk` y `--slow` (elegir intensidad y cámara lenta): en producción queda una sola regla con
  valores fijos.
- El mando de arriba, la lectura de tiempos y «Repetir».
- Las pantallas están reconstruidas a mano con datos ficticios («Kinesio Sur»): sirven para ver la transición, no
  como referencia de diseño de la agenda ni de la caja.
- Google Fonts por `<link>` y colores literales.
