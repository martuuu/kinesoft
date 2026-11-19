# LAB-4 · Sistema visual y landing B v2 — notas

19-nov-2026 · Plan «GA» §5.1 (LAB-4), con las elecciones de Martin de §2 y §2b. Prototipos para aprobar, no código de
producción. No se tocó la app.

## Qué hay en esta carpeta

| Archivo | Qué es |
|---|---|
| `sistema.html` | El sistema visual, navegable: idea, color y los cuatro fondos, tipografía, las siete animaciones oficiales del logo con dónde va cada una, patrones (con la Bruma corregida), escenas, movimiento, carga (A4 en botones y al navegar), copy, piezas de redes y tokens. |
| `landing-home.html` | La home v2 sobre B, completa: hero con **tres titulares** (conmutador arriba a la derecha), un día en el consultorio, roles, módulos, importar, sitio web y oferta, seguridad, precios, cómo empezás, preguntas y cierre. |
| `landing-paginas.html` | Siete páginas en un archivo, con la barra de rutas de abajo: `/funcionalidades`, `/funcionalidades/agenda`, `/precios`, `/seguridad`, `/para/kinesiologia`, `/para/general` y `/consultorios`. |
| `_fuente/` | Las fuentes con las que se arman los tres HTML (`node brand-kit/prototipos/lab-4-sistema/_fuente/build.mjs`). `kit.css` es el sistema; `patterns.mjs` los patrones; `scenes.mjs` las escenas; `parts.mjs` encabezado, pie, precios y preguntas. Los HTML son autocontenidos: `_fuente/` no hace falta para abrirlos. |

Se abren con doble clic. Solo salen a buscar las tipografías (Onest y JetBrains Mono). No usan ninguna librería.

## Las tres alternativas de titular

1. **«Toda la gestión de tu consultorio, en un solo lugar.»** Dice qué es. La más clara; es la que queda por defecto.
2. **«Menos administración. Más tiempo para atender.»** El beneficio, en dos tiempos. Conserva el ritmo de B sin el
   tono canchero.
3. **«Del primer turno al cierre de caja.»** El recorrido; engancha con «Un día en tu consultorio» (era el titular de
   la dirección A).

Cada una cambia también la bajada, para que no se repitan. Recomiendo la 1 para la home y guardar la 2 para redes.

## Decisiones que tomé

- **Un solo bloque lima fuerte por página:** la oferta. El panel «Aviso» de «Un día» pasó a Sky y el cierre dejó de
  ser lima: ahora es Sky con Bruma y el logo que se dibuja (A1), que conecta con LAB-1.
- **Ritmo de fondos de la home:** Sky (hero) → Navy → paneles Claro / Sky / App / Navy → Claro (roles) → Navy (módulos)
  → Claro (importar) → **Lima** (oferta) → Navy (seguridad) → Claro (precios) → Sky (pasos) → App (preguntas) → Sky
  (cierre) → Navy (pie).
- **Patrones en uso:** Ondas en el hero, Trama en seguridad (bajita, de textura), Cadena como banda en «Cómo empezás»,
  Bruma con grano en el cierre. En las páginas: Trama entera en el encabezado de `/seguridad` y Retícula de sellos
  (reserva) en `/consultorios`, que es justo su idea: consultorios que se prenden.
- **Bruma, corregida.** El grano era un filtro de ruido en unidades del dibujo: al achicar la pieza se promediaba y
  quedaba un velo. Ahora vive en píxeles de pantalla (mosaico de 200 px que no escala), con motas claras y oscuras y
  mezcla `overlay`. En `sistema.html` está el antes y el después. Otra sesión trabaja en `lab-2-patrones/`: hay que
  unificar la receta (la mía está en `.grain`, en `_fuente/kit.css`).
- **Bruma sin el punto lima sólido (MKT-1, 19-nov, pedido de Martin, §2c del plan).** En `_fuente/patterns.mjs` se fue el punto del
  centro de la luz y el difuminado tiene una caída más suave; los tres HTML se rearmaron con `build.mjs`. Afecta el
  cierre de la home y de las páginas, y los marcos de Bruma de `sistema.html`. La receta es la misma que en
  `lab-2-patrones/` (detalle en sus NOTAS).
- **«Sky» como fondo de sección es el profundo** (`#1f4fbe → #0f3781`). El degradé de la baldosa (`→ #5e92cc`) queda
  para el logo. Sobre Sky el logo va en negativo; sobre Navy, el de siempre.
- **El punto final:** lima sobre Sky y Navy; sky 700 sobre Claro, App y Lima (el lima 300 no se ve sobre claro).
- **«Un día» sin librería.** La tira horizontal de B usaba GSAP + ScrollTrigger (45,7 kB). Está rehecha con
  `position: sticky` y una isla propia de 1,4 kB. Tira horizontal desde 900 × 620 px; mazo vertical en el celular; con
  pantalla muy baja, movimiento reducido o sin JS, paneles apilados con la escena terminada. El reloj de cada panel
  corre con la escena (lo que proponía LAB-3).
- **Roles y módulos sin JavaScript:** son radios y CSS. Módulos toma de A el índice con lámina fija, vestido con B.
- **Precios:** regla nueva aplicada en la home, en `/precios` y en la comparación. Abre en anual (el mensual equivalente
  en grande, debajo el total del año y el precio regular); el interruptor «Pagar mensual» muestra los de lista y cambia
  «+ Sitio web bonificado» por «Sitio web: $ 149.000 por única vez». Los precios no ruedan al cambiar: un número que
  cuenta parece que todavía no está definido. Sumé «un punto por persona» (1, 5, 10) de la dirección C.
- **Individual con pago anual:** 10 % sin el Sitio (D-GA-2). Se muestra «Sitio web: $ 149.000 por única vez».
- **Escenas nuevas** (lo que LAB-3 marcó como faltante): importar pacientes (planilla → mapeo → revisión), ficha de
  historia clínica, plan y ejercicios, sesión con terapia manual, cobros online y cargos, reportes, portal y «Mi
  agenda». Cambié el servicio «Evaluación inicial» por «Primera consulta», para no rozar el vocabulario de evaluaciones
  que salió de la app.
- **Alcance por plan y por tipo, dicho en el lugar:** planes de tratamiento, ejercicios y terapia manual llevan
  «Solo Kinesiología y osteopatía»; Salas «Desde Consultorio»; sala de espera y pantalla de TV «Plan Clínica». «Llegó»
  y «En atención» se cuentan como de todos los planes (así está en `lib/tenant-modules.ts`).
- **Seguridad:** solo lo que ya afirma la Política de privacidad (`components/legal/privacidad-content.tsx`) y
  `.docs/SECURITY.md`: HTTPS, cifrado de los datos guardados provisto por el proveedor, aislamiento por consultorio,
  verificación en dos pasos, copias periódicas, auditoría, credenciales selladas, proveedores y regiones (Supabase y
  Vercel en São Paulo, Resend en EE. UU., Mercado Pago en Argentina), accesos de soporte registrados, archivado y
  export. Sin siglas ni sellos.
- **Pie:** suma «Botón de arrepentimiento» y «Botón de baja de servicio» (Disp. 954/2025) y la leyenda de la Res.
  446/2025, como marcadores. Los textos en rojo punteado son **pendientes a completar**, no diseño.
- **Carga (A4):** propuse el comportamiento en botones (normal, cargando, deshabilitado; primario, secundario, chico,
  de ícono y el principal de la landing), la barra de navegación con el punto lima en la punta, el sello del menú que
  orbita y el cargador de pantalla. Los botones de la tabla se pueden probar. Es el insumo del bloque LOAD.

## JavaScript: qué necesita y cuánto (medido, gzip)

| Pieza | Peso | ¿Va a producción? |
|---|---|---|
| Isla común: encabezado que se cierra, menú del celular y aparición al entrar (IntersectionObserver) | **0,64 kB** | Sí. Es el `reveal.tsx` del plan, sin `matchMedia`. |
| Isla de la home: tira de «Un día», reloj, hover de módulos y atajo de la oferta | **1,44 kB** | Sí, diferida. No cuenta en el JS inicial. |
| Conmutador de titulares, ruteo por hash, buscador de consultorios, demos de `sistema.html` | 0,25 a 0,9 kB c/u | No: son del prototipo. |

- **Total de la home: unos 2,1 kB de JS propio y ninguna librería.** Entra holgado en los ~10 kB libres de `/` y no
  hace falta la enmienda C-F7.1.
- **Todo lo demás es CSS y SVG:** logo (A1, A2, A4), patrones, titulares por máscara, escenas (función de `--p`, con
  `@property`), acordeón de roles, índice de módulos, interruptor de precios, preguntas (`<details>`), comparación por
  plan en el celular.
- **El interruptor de precios usa `:has()`.** Sin soporte se ve el modo anual, que es el estado por defecto. Si se
  quiere cubrir navegadores viejos: 0,1 kB de JS que alterne un atributo.
- **`/consultorios`:** el buscador en producción puede ser un `<form method="get">` con la lista filtrada en el
  servidor (cero JS) o una isla de ~0,4 kB que filtre lo ya renderizado. Recomiendo la isla: la lista va a ser corta.
- **Si algo pidiera librería:** nada de lo prototipado. Lo único que podría es una secuencia de video (A5 y A6), que
  es para Remotion en `brand-kit/`, no para la web.

### Lo que es de prototipo y no va tal cual

- `zoom` para agrandar las escenas: cada escena se construye a su tamaño.
- Google Fonts por `<link>`: fuentes self-hosteadas.
- Hex literales: salen de los tokens.
- Dos SVG por patrón (escritorio y celular) en el hero: en producción, uno por corte con `<picture>` o un componente
  que recibe el formato. La Trama pesa unos 20 kB sin comprimir por uso: conviene servirla como archivo estático.
- El elenco ficticio suelto: va a `lib/demo-data.ts`.

### Para el guard de claims (`tests/unit/public-claims.test.ts`)

- «10 % de descuento» y «−10 %» caen en la regla de porcentajes: necesitan `// claim-ok:` cuando exista BIL.
- La escena del turnero dice «Te mandamos un email con los datos del turno.», que es copy real
  (`components/booking/booking-result.tsx:70`), pero la frase está en la lista negra: la escena tiene que tomarla de la
  constante o llevar `// claim-ok:`.
- Escribí «pantalla de TV» y no «pantalla de la sala», que está frenada.
- «Matrícula» no aparece en ningún lado.

## `/consultorios`: la propuesta

- **Hoy:** `/consultorios/[slug]` existe como ficha del directorio (ADR-023, M11) y está apagada
  (`DIRECTORY_MODE=off`). El índice `/consultorios` no existe. El slug ya está reservado.
- **Propuesta:** `/consultorios` como índice estático con revalidación. Cada fila lleva al sitio (`/<slug>`, si
  `Tenant.siteEnabled`) y al turnero (`/c/<slug>/booking`). No pasa por la ficha del directorio.
- **Quién aparece:** solo consultorios que lo autorizaron. Ya existe el opt-in con su registro
  (`Tenant.directoryListed`, `directoryListedAt`, y la moderación de Plataforma con `directoryHiddenAt`): se puede
  reusar sin migración. Además tienen que tener el turnero o el sitio abiertos.
- **Datos públicos:** nombre, logo o iniciales, tipo de consultorio o especialidades, ciudad y provincia de la sede, y
  los dos links. **Sin** emails, teléfonos, precios ni nombres de profesionales (eso es consentimiento de cada persona,
  DIR-D1, y queda para el directorio).
- **A resolver en el diseño de WEB:** el opt-in hoy cuelga de `DIRECTORY_MODE`. Hace falta un modo que prenda solo el
  índice de consultorios sin prender las fichas de profesionales, y revisar el texto de consentimiento (hoy habla del
  directorio).

## Lo que la landing promete y depende de otros bloques

Igual que en LAB-3: precios cargados en Plataforma (hoy NULL); prueba de 14 días en Consultorio y Clínica, pago anual
y cobro del Sitio (BIL); cobros online con Mercado Pago y pantalla de TV (apagados por flag en prod); Sitio en tres
niveles y los tres estilos (SIT); página de condiciones, botones de arrepentimiento y de baja, y razón social en el
pie (abogado). Los directorios de consultorios, con el punto anterior.

## Cómo se verificó

Playwright (Chromium) sobre `file://`, a 390 × 844 y 1366 × 768, por tramos de scroll, con capturas miradas una por
una en hojas de contacto:

- **Home:** recorrido completo en los dos tamaños; la tira horizontal y el mazo a mitad de camino; los tres
  titulares en los dos tamaños; precios en «Pagar mensual». Con movimiento reducido miré un tramo en escritorio
  («Un día» apilado, escenas terminadas); el resto, solo medidas.
- **Páginas:** las siete vistas en escritorio (las primeras pantallas de cada una y la comparación de precios) y
  cuatro en celular (funcionalidades, agenda, precios y consultorios). Kinesiología, clínica general y seguridad en
  celular: solo medidas.
- **Sistema:** en escritorio, todas las secciones salvo el tramo final de «Para desarrollo»; a resolución completa,
  las siete animaciones del logo en su estado final, el antes y después de la Bruma, la sección de carga y las tres
  piezas de redes. En celular, por muestreo (el comienzo y el tramo de movimiento, carga y copy).
- **Interacciones, por script (14 aserciones, todas bien):** conmutador de tonos, botón que pasa a cargando sin
  achicarse y vuelve, «Repetir», ruteo, buscador y filtro de consultorios, interruptor de precios (abre en anual y en
  mensual saca el Sitio bonificado), acordeón de roles y el atajo de la oferta.
- En todos los archivos y vistas, en los dos tamaños: consola sin errores, sin pedidos fallidos y `scrollWidth` igual
  al ancho de la ventana.

**No verificado:** Safari y Firefox (se usan `@property`, `:has()`, `zoom`, unidades de contenedor y `offset`), un
iPhone real para el mazo, anchos intermedios (tablet) y rendimiento.

## Dudas para Martin

1. **Titular:** ¿1, 2 o 3? (Recomiendo 1.)
2. **El hero sigue azul.** Quedó pendiente de LAB-3: ¿está bien que la cara pública tenga más contraste que el
   producto?
3. **Seguridad con Trama de fondo:** la dejé muy baja para que no compita con el texto. ¿La querés más presente, o
   preferís esa sección lisa?
4. **«Pagar mensual»:** lo resolví como interruptor apagado por defecto. ¿O preferís dos pestañas «Anual / Mensual»?
5. **Precio regular debajo del grande:** va sin tachar («Precio regular: $ 79.900 por mes»). Tachado vende más, pero
   conviene que lo mire el abogado.
6. **Fecha de inicio y de fin de la oferta** (D-GA-4) y **precios con o sin impuestos** (D-GA-1): están como
   pendientes visibles.
7. **Qué pasa al terminar la prueba de 14 días:** la respuesta de `/precios` es genérica hasta que lo defina BIL.
8. **Caja y reparto en Individual:** en la comparación figura incluido en todos los planes. Con un solo usuario el
   reparto no aplica: ¿lo dejamos así o lo mostramos «desde Consultorio»?
9. **`/consultorios`:** ¿va con el opt-in del directorio que ya existe, o preferís un permiso propio y más simple
   («Aparecer en la página de consultorios»)?
10. **Indicador de navegación:** propuse barra fina + sello que orbita. ¿Los dos, o solo uno?
11. **Soporte «de lunes a viernes, de 8 a 17»** está en el pie y en la franja de hechos. ¿Va también el canal (web,
    mail)?
