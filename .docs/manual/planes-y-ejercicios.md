---
area: planes-y-ejercicios
titulo: Planes y ejercicios
estado: parcial
---
# Planes y ejercicios

> info: Esta área es del tipo de consultorio Kinesiología y osteopatía. «Plan» acá es el plan de tratamiento de un paciente: no es el plan de Consultorio Online ni el de la obra social. <!-- verif: lib/tenant-modules.ts:388-391 -->

## armar-un-plan · Armar un plan de tratamiento
<!-- meta: roles=Titular,Profesional; donde=app:planes; requiere=-; modulo=planes; vertical=kine; buscar=plan,plan de tratamiento,sesiones,paquete,precio por sesión,autorización,obra social,plantilla -->

Un plan de tratamiento es el conjunto de sesiones de un paciente: con qué profesional, en qué días y horas, cuántas y cuánto cuestan. Al confirmarlo, se crean los turnos en la agenda.

1. En [[lugar:app:planes]] tocá [[ui:Nuevo plan]]. Elegí el paciente y tocá [[ui:Continuar]]: el plan se arma en su perfil. También podés armarlo desde la pestaña [[ui:Planes]] del paciente. <!-- verif: components/planes/planes-model.ts:204-207 ; components/patients/profile/tabs-bar.tsx:84 -->
2. En el cajón [[ui:Nuevo plan]] elegí la [[ui:Disciplina]], el [[ui:Servicio]] y el [[ui:Profesional responsable]]. Si el servicio no tiene disciplina, el cajón dice dónde asignarla en Servicios. <!-- verif: components/planes/plan-form.tsx:197,211,222 ; lib/plan-editor-state.ts:55,64 -->
3. Si hace falta, elegí la [[ui:Sede]] y la [[ui:Duración]] en minutos (vacía = la del servicio). <!-- verif: components/planes/plan-form.tsx:235,246 -->
4. Elegí el [[ui:Inicio]] y la [[ui:Cantidad de sesiones]]. <!-- verif: components/planes/plan-form.tsx:263,272 -->
5. En [[ui:Horario]] elegí la repetición («Todas las semanas», «Cada 2 semanas», «Una vez por mes»), los [[ui:Días]] y la hora de cada uno. <!-- verif: components/planes/schedule-slots-editor.tsx:50-54,162,185 -->
6. En [[ui:Precio]] elegí «Sin precio · sigue la cobertura», «Por sesión» o «Paquete» y cargá el monto. <!-- verif: lib/plan-editor-state.ts:57-59 ; components/planes/plan-form.tsx:307-315 -->
7. Tocá [[ui:Ver turnos]]. En [[ui:Revisá los turnos]] se ve fila por fila qué día y hora le toca a cada sesión y qué choca con la agenda; resolvé cada caso. <!-- verif: lib/plan-editor-state.ts:60-61 -->
8. Confirmá con «Crear plan y N turnos». El aviso dice «Plan creado». <!-- verif: lib/plan-editor-state.ts:757-766 ; components/planes/plan-editor-drawer.tsx:532 -->

> info: Si el paciente tiene una autorización de la obra social, completá el bloque «Autorización de la obra social» (código, sesiones autorizadas, desde y vence). Podés sumar un [[ui:Título]] y [[ui:Notas]]. <!-- verif: components/planes/plan-form.tsx:339-400 -->

> info: Si la agenda cambia mientras armás el plan, te avisa «La agenda cambió mientras armabas el plan. Revisá las filas marcadas y confirmá de nuevo.». Si cerrás el cajón a medias, se pierde. <!-- verif: lib/plan-editor-state.ts:53,67 -->

> info: Con las [[ui:Plantillas]] podés partir de un plan armado antes. Mirá la lista de plantillas debajo de los planes. <!-- verif: components/planes/planes-model.ts:224 -->

> info: Si el consultorio tiene una regla de seña y multa para los planes, el cajón la muestra en [[ui:Seña y cargo por ausencia]]. Mirá [[art:planes-y-ejercicios/sena-y-cargo-de-un-plan]]. <!-- verif: components/planes/plan-form.tsx:67-69 -->

> pedir: Si sos Secretaría no ves «Planes» en el menú: los planes los arman el Titular y quienes atienden. Pedíselo a ellos. <!-- verif: lib/nav.ts:106 ; lib/capabilities.ts:227-229 -->

captura: planes-y-ejercicios-armar-un-plan-1 — La lista de planes con el botón Nuevo plan.
captura: planes-y-ejercicios-armar-un-plan-2 — El cajón Nuevo plan con la disciplina, el servicio y el profesional.
captura: planes-y-ejercicios-armar-un-plan-3 — El horario semanal y el precio.
captura: planes-y-ejercicios-armar-un-plan-4 — La revisión de los turnos y el botón Crear plan y turnos.

## agendar-las-sesiones-de-un-plan · Agendar las sesiones de un plan
<!-- meta: roles=Titular,Profesional,Secretaría; donde=app:planes; requiere=-; modulo=planes; vertical=kine; buscar=sesiones sin turno,agendar sesiones,turnos del plan,reprogramar plan -->

Si un plan tiene sesiones que todavía no tienen turno, las agendás desde la lista de planes o desde el seguimiento.

1. En [[lugar:app:planes]] elegí el filtro [[ui:Sesiones sin turno]]: son los planes activos con sesiones sin turno. <!-- verif: components/planes/planes-model.ts:209-210 -->
2. En el plan que querés, tocá [[ui:Agendar]]. Se abre «Agendar sesiones del plan». <!-- verif: components/planes/planes-model.ts:212 ; lib/plan-editor-state.ts:65 -->
3. Revisá los turnos propuestos en [[ui:Revisá los turnos]], resolvé los conflictos y confirmá con «Crear N turnos» (o «Confirmar» si no hay nada nuevo). <!-- verif: lib/plan-editor-state.ts:60,760-763 -->

> info: Si el plan no tiene sesiones para agendar, dice «Este plan ya no tiene sesiones para agendar.». Si no hay ninguna pendiente en toda la lista: «No hay sesiones sin turno. Todo agendado.». <!-- verif: components/planes/planes-model.ts:213,216 -->

> info: Desde [[lugar:app:seguimiento]] también se agenda una sesión suelta con [[ui:Agendar]]. Mirá [[art:planes-y-ejercicios/seguimiento-de-sesiones]]. <!-- verif: components/seguimiento/seguimiento-model.ts:49,56-57 -->

TODO(manual): confirmar el camino de la Secretaría. «Planes» no está en su menú (el menú pide acceso clínico), pero el código le da el permiso de agendar sesiones y el filtro «Sesiones sin turno». Relevar con una cuenta de Secretaría dónde lo hace (perfil del paciente o agenda).

captura: planes-y-ejercicios-agendar-las-sesiones-de-un-plan-1 — El filtro Sesiones sin turno.
captura: planes-y-ejercicios-agendar-las-sesiones-de-un-plan-2 — El cajón Agendar sesiones del plan.
captura: planes-y-ejercicios-agendar-las-sesiones-de-un-plan-3 — La revisión de turnos con el botón de confirmar.

## seguimiento-de-sesiones · Seguimiento: sesiones hechas y por hacer
<!-- meta: roles=Titular,Profesional; donde=app:seguimiento; requiere=-; modulo=sesiones; vertical=kine; buscar=seguimiento,sesión,registrar sesión,sin ficha,sin turno,alta,rpe,anotaciones -->

El seguimiento junta lo que falta hacer con los planes: sesiones sin turno, sesiones realizadas sin ficha y planes para dar el alta.

1. Abrí [[lugar:app:seguimiento]]. <!-- verif: lib/nav.ts:114-119 -->
2. En [[ui:Sin turno]] ves sesiones de planes activos que no tienen turno en la agenda. Tocá [[ui:Agendar]] y confirmá con [[ui:Agendar turno]]. <!-- verif: components/seguimiento/seguimiento-model.ts:39,49,56-57 -->
3. En [[ui:Sin ficha]] ves sesiones realizadas en los últimos 14 días sin ficha ni registro. Tocá [[ui:Cargar ficha]] para escribir la ficha del turno, o [[ui:Registrar sesión]] para guardar las anotaciones, el RPE y los ejercicios hechos. <!-- verif: components/seguimiento/seguimiento-model.ts:41-47 -->
4. En [[ui:Para dar el alta]] tocá [[ui:Ver el plan]] para cerrar el tratamiento. <!-- verif: components/seguimiento/seguimiento-model.ts:50-51 -->

> info: En una sesión podés [[ui:Guardar anotaciones]] y, al terminar, cerrarla: el aviso dice «Sesión cerrada». <!-- verif: components/seguimiento/seguimiento-model.ts:69,72 -->

TODO(manual): relevar con capturas el detalle de una sesión (ejercicios, series, RPE, estados) y el cierre.

captura: planes-y-ejercicios-seguimiento-de-sesiones-1 — La portada de Seguimiento con Sin turno, Sin ficha y Para dar el alta.
captura: planes-y-ejercicios-seguimiento-de-sesiones-2 — El detalle de una sesión.
captura: planes-y-ejercicios-seguimiento-de-sesiones-3 — Agendar una sesión suelta.

## sena-y-cargo-de-un-plan · Seña y cargo por ausencia de un plan
<!-- meta: roles=Titular,Profesional; donde=politica; requiere=-; modulo=planes; vertical=kine; buscar=seña del plan,multa,cargo por ausencia,regla del plan,planes seña,mercado pago,perdonar seña -->

La regla del plan define la seña que se pide al empezar un plan (una sola vez) y el cargo si el paciente falta o cancela tarde una sesión. La seña del plan no es la seña de un turno suelto.

1. Abrí [[lugar:politica]]. La tarjeta se llama [[ui:Planes: seña y multa]]. <!-- verif: lib/path-hints.ts:93 ; components/configuracion/panels/plan-policy-logic.ts:40 -->
2. En [[ui:Seña del plan]] elegí [[ui:Sin seña]], [[ui:Monto fijo]] o [[ui:Porcentaje del total del plan]]. Se pide una sola vez, al crear el plan, y se descuenta de lo que falta pagar. Un plan sin precio no lleva seña. <!-- verif: components/configuracion/panels/plan-policy-logic.ts:49-54 -->
3. En [[ui:Cargo por ausencia en los planes]] elegí [[ui:Sin cargo]], [[ui:Monto fijo]] o [[ui:Porcentaje del precio de la sesión]], y en [[ui:Cuándo se cobra]] tildá [[ui:Si no viene (Ausente)]] y [[ui:Si cancela tarde]]. Para cobrar la cancelación tardía hace falta un plazo para cancelar desde la app. <!-- verif: components/configuracion/panels/plan-policy-logic.ts:55-63 -->
4. Tocá [[ui:Guardar seña y multa]]. <!-- verif: components/configuracion/panels/plan-policy-logic.ts:75 -->

> info: Cada plan se queda con la regla vigente el día que se crea: los cambios valen para los planes nuevos y los que ya existen siguen con la suya. Quien marca «Ausente» o cancela tarde decide en el momento si se cobra. <!-- verif: components/configuracion/panels/plan-policy-logic.ts:42-44 -->

> info: Cada profesional puede tener su propia regla: en [[lugar:mi-agenda]] elige [[ui:Usar la del consultorio]] o [[ui:Propia]]. <!-- verif: components/configuracion/panels/plan-policy-logic.ts:46-48,50 ; components/configuracion/panels/portal-settings-card.tsx:183 -->

> info: En el panel del plan, la seña se ve como «Seña del plan» con su estado («Seña pendiente», cobrada, perdonada). Los botones son [[ui:Cobrar seña]] (elegís el medio de pago y confirmás), [[ui:Anular cobro]] y [[ui:Perdonar seña]]. Perdonar es irreversible. Si al plan le falta pagar menos que la seña, no se cobra: dice «Al plan le falta pagar menos que la seña: perdoná la seña y, si falta algo, cobralo como pago del plan.». <!-- verif: lib/plan-payments-staff-types.ts:185-200 ; lib/plan-deposit-types.ts:98 ; components/planes/plan-payments-panel.tsx:118-140 -->

> plan: Cobrar la seña y los cargos por Mercado Pago es opcional: con [[ui:Cobrar por Mercado Pago]] el paciente paga desde el portal o con un link; sin una cuenta conectada se paga en el consultorio («Se paga en el consultorio»). <!-- verif: components/configuracion/panels/plan-policy-logic.ts:65-70 ; lib/plan-deposit-types.ts:82 -->

> pedir: Si no ves esta pestaña, pedíselo al Titular. <!-- verif: lib/configuracion-page-loader.ts:566 -->

captura: planes-y-ejercicios-sena-y-cargo-de-un-plan-1 — La tarjeta Planes: seña y multa en Cancelaciones, seña y ausencias.
captura: planes-y-ejercicios-sena-y-cargo-de-un-plan-2 — La seña del plan elegida por porcentaje.
captura: planes-y-ejercicios-sena-y-cargo-de-un-plan-3 — La seña del plan en el panel de pagos con los botones Cobrar seña y Perdonar seña.

## cobrar-un-plan · Cobrar un plan
<!-- meta: roles=Titular,Profesional,Secretaría,Facturación; donde=paciente:planes; requiere=-; modulo=planes; vertical=kine; buscar=cobrar plan,pagos del plan,falta pagar,pactado,saldo,debe del plan,seña -->

El panel «Pagos del plan» te dice cuánto se pactó, cuánto se pagó y cuánto falta, y desde ahí cobrás la seña del plan.

1. Abrí el perfil del paciente en la pestaña [[ui:Planes]] y buscá la sección [[ui:Pagos del plan]] del plan. <!-- verif: components/patients/profile/tabs-bar.tsx:84 ; lib/plan-payments-staff-types.ts:205-206 -->
2. Mirá el resumen: «Pactado», «Pagado» y «Falta pagar». Con cargos por ausencia pendientes, aparece «Debe del plan» y la línea «Cargos por ausencia pendientes: $X. Se cobran desde el turno, en la agenda.». <!-- verif: components/planes/plan-payments-section.tsx:4 ; components/planes/plan-balance.tsx:50 ; lib/plan-payments-staff-types.ts:202 -->
3. Para cobrar la seña, tocá [[ui:Cobrar seña]], elegí cómo pagó y confirmá con el botón «Cobrar» con el monto. Queda en la Caja del día. <!-- verif: components/planes/plan-payments-panel.tsx:118-121,703-707 -->

> info: Los turnos cubiertos por el plan dicen «Pagado con el plan» o «Parte paga con el plan $X». «Pagado por adelantado» es el crédito de un plan pagado antes de los turnos. <!-- verif: components/planes/plan-payments-panel.tsx:14 ; components/planes/plan-balance.tsx:114 -->

> info: Los cobros de cada turno suelto van en la Caja. Mirá [[art:cobros/cobrar-un-turno]] y [[art:cobros/la-caja-del-dia-y-del-mes]].

TODO(manual): relevar quién puede cobrar la seña del plan según el rol (Secretaría y Facturación cobran en la caja, pero falta confirmar si ven «Cobrar seña» en el plan) y cómo se cobra un pago a cuenta del plan (no la seña).

captura: planes-y-ejercicios-cobrar-un-plan-1 — La sección Pagos del plan con Pactado, Pagado y Falta pagar.
captura: planes-y-ejercicios-cobrar-un-plan-2 — El cajón Cobrar la seña del plan con el medio de pago.
captura: planes-y-ejercicios-cobrar-un-plan-3 — La línea de cargos por ausencia pendientes.

## biblioteca-de-ejercicios-y-terapia-manual · La biblioteca de ejercicios y de terapia manual
<!-- meta: roles=Titular,Profesional; donde=app:ejercicios; requiere=-; modulo=ejercicios; vertical=kine; buscar=biblioteca,ejercicios,maniobras,terapia manual,favoritos,filtros,buscar ejercicio -->

La biblioteca es el catálogo de ejercicios; la de terapia manual es el catálogo de maniobras. Los combinás al armar una sesión.

1. Abrí [[lugar:app:ejercicios]] para ejercicios o [[lugar:app:terapia-manual]] para maniobras. <!-- verif: lib/nav.ts:122-140 ; components/biblioteca/biblioteca-client.tsx:129-133 -->
2. Buscá por nombre, músculo o descripción en la barra de búsqueda. <!-- verif: components/biblioteca/biblioteca-client.tsx:282 -->
3. Filtrá con [[ui:Acceso rápido]] («Mis ejercicios», «Del consultorio»), [[ui:Dificultad]], [[ui:Grupo muscular]], [[ui:Equipo]] y [[ui:Diagnóstico]]. En el celular se abren con [[ui:Filtros]]. <!-- verif: components/biblioteca/biblioteca-client.tsx:172-226,425 -->
4. Tocá un ejercicio para ver su detalle: tiempo, dificultad, series, repeticiones, descripción, indicaciones y equipo. <!-- verif: components/biblioteca/biblioteca-client.tsx:784-843 -->

> info: Cada ejercicio dice de dónde viene: «Catálogo» (el de la plataforma), «Mío» o «Del consultorio». Con la estrella lo sumás a favoritos. [[ui:Seleccionar]] te deja elegir varios para asignarlos a un plan. <!-- verif: components/biblioteca/exercise-audience-chips.ts:45-55 ; components/biblioteca/biblioteca-client.tsx:303-306,653 -->

> info: Para crear uno propio, mirá [[art:planes-y-ejercicios/crear-un-ejercicio-con-fotos]]. Para dárselo a un paciente, [[art:planes-y-ejercicios/compartir-ejercicios-con-un-paciente]].

> pedir: Si no ves «Ejercicios» ni «Terapia Manual» en el menú, tu rol no usa la parte clínica (Secretaría y Facturación): pedíselo a un profesional. <!-- verif: lib/nav.ts:122-140 -->

captura: planes-y-ejercicios-biblioteca-de-ejercicios-y-terapia-manual-1 — La biblioteca con los filtros y las tarjetas de ejercicios.
captura: planes-y-ejercicios-biblioteca-de-ejercicios-y-terapia-manual-2 — El detalle de un ejercicio.
captura: planes-y-ejercicios-biblioteca-de-ejercicios-y-terapia-manual-3 — La biblioteca de terapia manual.

## crear-un-ejercicio-con-fotos · Crear un ejercicio con fotos
<!-- meta: roles=Titular,Profesional; donde=app:ejercicios; requiere=-; modulo=ejercicios; vertical=kine; buscar=crear ejercicio,fotos,imágenes,galería,solo yo,todo el consultorio,video,youtube,epígrafe -->

Creás un ejercicio propio, con hasta 10 fotos paso a paso, y elegís si lo ve solo vos o todo el consultorio.

1. En [[lugar:app:ejercicios]] tocá [[ui:Nuevo ejercicio]] (en terapia manual, [[ui:Nueva maniobra]]). <!-- verif: components/biblioteca/biblioteca-client.tsx:310 -->
2. Completá [[ui:Nombre]] y, si querés, [[ui:Grupo muscular]], [[ui:Series]], [[ui:Repeticiones]], [[ui:Dificultad]] (de 1 a 5), [[ui:Equipo]], [[ui:Descripción]] e [[ui:Indicaciones para el paciente]]. <!-- verif: components/biblioteca/create-exercise-drawer.tsx:158-172 -->
3. Elegí [[ui:¿Quién lo ve?]]: [[ui:Todo el consultorio]] (viene elegido) o [[ui:Solo yo]]. <!-- verif: components/biblioteca/create-exercise-drawer.tsx:60,198 ; components/biblioteca/exercise-editor-drawer.tsx:291 ; lib/exercise-audience.ts:27-28 -->
4. Tocá [[ui:Crear ejercicio]]. El cajón dice que el ejercicio ya está en tu biblioteca y ofrece [[ui:Agregar fotos]]. <!-- verif: components/biblioteca/create-exercise-drawer.tsx:137-147,210-212 -->
5. En [[ui:Fotos]] tocá [[ui:Agregar fotos]] y elegí las imágenes. Aceptan PNG, JPEG o WEBP de hasta 20 MB y quedan en formato vertical 4:5. Más adelante, para volver a este editor, abrí el ejercicio y tocá [[ui:Editar ejercicio]]. <!-- verif: components/biblioteca/exercise-editor-drawer.tsx:685 ; components/biblioteca/image-queue.ts:23,25 ; app/(app)/biblioteca/[slug]/exercise-edit-launcher.tsx:87 -->
6. Tocá cada foto de la bandeja para ajustar el recorte y después [[ui:Subir la foto]] (o «Subir N fotos»). Se guardan al instante. <!-- verif: components/biblioteca/image-queue.ts:32-33 ; components/biblioteca/exercise-editor-drawer.tsx:690 -->
7. Para cada foto podés escribir un [[ui:Epígrafe (opcional)]] y moverla con [[ui:Antes]] y [[ui:Después]] o arrastrándola. La galería numera los pasos sola. [[ui:Borrar]] la saca. <!-- verif: components/biblioteca/image-queue.ts:57-71 -->

> info: Hasta 10 fotos por ejercicio. Las ve el equipo en la biblioteca, el paciente en su portal y en los links que compartas. Si querés, agregá un video: pegá un link de YouTube. <!-- verif: lib/exercise-images-types.ts:24 ; components/biblioteca/exercise-editor-drawer.tsx:74,690 -->

> info: [[ui:Solo yo]]: el resto del equipo no lo ve ni lo puede sumar a sus planes (el Titular y el Co-titular lo ven igual). [[ui:Todo el consultorio]]: lo ve y lo suma todo el equipo. Quien lo creó puede cambiarlo después; pasarlo a «Solo yo» pide confirmar con «Dejarlo solo para mí». Si lo creó alguien que ya no está en el consultorio, el Titular puede pasarlo a «Todo el consultorio», pero después no puede volver a «Solo yo». <!-- verif: components/biblioteca/exercise-editor-drawer.tsx:276-307 -->

> info: [[ui:Archivar ejercicio]] lo saca de la biblioteca y de lo compartido; los planes que lo usan no cambian. Se restaura desde Archivados. <!-- verif: components/biblioteca/exercise-editor-drawer.tsx:860-861 -->

> ojo: Las fotos solo se cargan en ejercicios propios del consultorio, no en los del catálogo. <!-- verif: lib/exercise-images-types.ts:254 -->

captura: planes-y-ejercicios-crear-un-ejercicio-con-fotos-1 — El cajón Nuevo ejercicio.
captura: planes-y-ejercicios-crear-un-ejercicio-con-fotos-2 — El editor con el gestor de fotos y la bandeja.
captura: planes-y-ejercicios-crear-un-ejercicio-con-fotos-3 — El recorte 4:5 de una foto.
captura: planes-y-ejercicios-crear-un-ejercicio-con-fotos-4 — La opción ¿Quién lo ve? con Solo yo y Todo el consultorio.

## compartir-ejercicios-con-un-paciente · Compartir ejercicios con un paciente
<!-- meta: roles=Titular,Profesional; donde=paciente:resumen; requiere=-; modulo=ejercicios; vertical=kine; buscar=compartir ejercicio,link,whatsapp,portal,indicación,tarea para casa,regenerar link,ejercicios compartidos -->

Le das ejercicios para hacer en casa, fuera del plan. El paciente los ve en su portal y, si querés, también por un link que se abre sin iniciar sesión.

1. Abrí el perfil del paciente, en la pestaña [[ui:Resumen]], y buscá [[ui:Ejercicios compartidos]]. <!-- verif: components/patients/patient-profile.tsx:713 ; components/patients/profile/exercise-share-logic.ts:17 -->
2. Tocá [[ui:Compartir ejercicio]] y elegí un ejercicio de tu biblioteca (podés buscar por nombre, músculo o descripción). <!-- verif: components/patients/profile/exercise-share-logic.ts:20,47-48 -->
3. En [[ui:Indicación (opcional)]] cargá series, repeticiones, tiempo, [[ui:Peso (kg)]] y [[ui:Descanso (segundos)]]. Lo que dejes vacío, el paciente lo ve como lo tiene el ejercicio. <!-- verif: components/patients/profile/exercise-share-logic.ts:50-58 -->
4. Tocá [[ui:Compartir ejercicio]] para guardar. El aviso dice «Ejercicio compartido». <!-- verif: components/patients/profile/exercise-shares-panel.tsx:569 ; components/patients/profile/exercise-share-logic.ts:24 -->

> info: En [[ui:Compartir]] elegís cómo le llega: [[ui:En el portal]] (aparece en su portal con esa indicación) o [[ui:Link para el paciente]] (se abre sin iniciar sesión): [[ui:Copiar link]], [[ui:Enviar por WhatsApp]], «Compartir…», [[ui:Imprimir]]. <!-- verif: components/patients/profile/exercise-share-logic.ts:198-221 -->

> info: [[ui:Regenerar link]] crea un link nuevo y el anterior deja de andar al instante. [[ui:Desactivar link]] lo apaga. [[ui:Quitar]] saca el ejercicio del portal y también apaga el link; queda en «Compartidos antes» y lo podés volver a compartir con [[ui:Volver a compartir]]. <!-- verif: components/patients/profile/exercise-share-logic.ts:22,32-40,220-229 ; components/patients/profile/exercise-shares-panel.tsx:250-251 -->

> ojo: «Enviar por WhatsApp» arma un mensaje con el link para que lo mandes vos desde tu WhatsApp: no es el aviso automático de turnos. <!-- verif: components/patients/profile/exercise-share-logic.ts:206-215 ; lib/whatsapp/copy.ts:150 -->

> info: Si el ejercicio se archiva, el paciente deja de verlo: «El ejercicio se archivó: el paciente ya no lo ve.». <!-- verif: components/patients/profile/exercise-share-logic.ts:23 -->

> pedir: Si no ves «Ejercicios compartidos», tu rol no ve la parte clínica del paciente (Secretaría y Facturación): pedíselo al profesional. <!-- verif: components/patients/patient-profile.tsx:711-713 -->

captura: planes-y-ejercicios-compartir-ejercicios-con-un-paciente-1 — La sección Ejercicios compartidos en el Resumen del paciente.
captura: planes-y-ejercicios-compartir-ejercicios-con-un-paciente-2 — El cajón para compartir con la indicación.
captura: planes-y-ejercicios-compartir-ejercicios-con-un-paciente-3 — Las formas de compartir: portal y link.
captura: planes-y-ejercicios-compartir-ejercicios-con-un-paciente-4 — El ejercicio que ve el paciente en su celular.
