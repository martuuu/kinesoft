---
area: agenda
titulo: Agenda y recepción
estado: parcial
---
# Agenda y recepción

## dar-un-turno · Dar un turno desde la agenda
<!-- meta: roles=Titular,Profesional,Secretaría; donde=app:agenda; requiere=-; modulo=-; vertical=-; buscar=agendar,nuevo turno,reservar,cita,paciente nuevo,otro horario,sobreturno -->

Cargás el turno en un solo modal: servicio, profesional, paciente y horario. Si el paciente es nuevo, lo das de alta ahí mismo.

> info: Facturación no da turnos: solo mira la agenda. <!-- verif: lib/capabilities.ts:239-261 -->

> info: Para que aparezcan horarios libres, el profesional tiene que tener cargados sus días y horarios y el servicio habilitado. Mirá [[art:agenda/dias-y-horarios]].

1. Abrí [[lugar:app:agenda]] y tocá [[ui:Nuevo turno]], arriba a la derecha. Si ya sabés el horario, tocá el hueco libre de la grilla: el modal se abre con ese día y esa hora. <!-- verif: components/agenda/agenda-toolbar.tsx:256 ; lib/booking-modal-state.ts:326-329 -->
2. Arriba del modal dejá elegido [[ui:Turno]]. Los otros dos modos son [[ui:Varias sesiones]] y [[ui:Bloquear horario]]. <!-- verif: lib/booking-modal-state.ts:51-55 ; components/agenda/booking-modal/index.tsx:1459 -->
3. Elegí el [[ui:Servicio]]. Hasta que lo elijas, el modal dice «Elegí el servicio para ver días y horarios.» y la fecha queda cerrada: el servicio va primero porque es el que libera los horarios. <!-- verif: components/agenda/booking-modal/service-section.tsx:165,176 ; lib/booking-modal-state.ts:305-311 -->
4. Elegí el [[ui:Profesional]]. Si hay uno solo ya viene elegido; con varios y sin un filtro puesto, tenés que elegirlo («— Elegí un profesional —»). La lista se agrupa como «Servicios de <profesional>» y «De otros profesionales», y en el select de profesional como «Atienden <servicio>» y «No atienden <servicio>». <!-- verif: components/agenda/booking-modal/service-section.tsx:133,142 ; components/agenda/booking-modal/service-section.tsx:31-37 ; lib/booking-modal-state.ts:332-340 -->
5. En [[ui:Paciente]] buscá y elegí al paciente. Si todavía no está cargado, mirá la nota «Paciente nuevo en el momento», más abajo. Al elegirlo aparece el [[ui:Copago]] sugerido según su cobertura, que podés cambiar para este turno. <!-- verif: components/agenda/booking-modal/patient-section.tsx:70-90 ; components/agenda/controls.tsx:91-146 -->
6. En [[ui:Fecha y hora]] elegí el día en la tira de días: cada día dice cuántos horarios libres tiene («6 libres»), «Lleno» si atiende pero no queda nada, o «—» si no atiende, está bloqueado o ya pasó. Después tocá la hora entre los horarios del día. <!-- verif: components/agenda/booking-modal/day-chips.ts:123-139 ; components/agenda/booking-modal/slot-picker.tsx:453,582 -->
7. Revisá la [[ui:Duración]] (viene la del profesional para ese servicio) y, si tu consultorio tiene sedes o salas, la [[ui:Sede]] y la [[ui:Sala]]. Con la sala en «Según el horario del profesional» se toma la del horario. <!-- verif: components/agenda/booking-modal/schedule-section.tsx:266 ; components/agenda/booking-modal/telemedicine-section.tsx:78-95 ; lib/booking-modal-state.ts:481 -->
8. Tocá [[ui:Crear turno]]. En el celular, arriba del botón una línea te dice qué falta («Falta elegir paciente y horario») o qué se va a crear. <!-- verif: lib/booking-modal-state.ts:825-829 ; components/agenda/booking-modal/create-summary.ts:36-56 -->

> info: ¿El día elegido está sin horarios? Tocá «Próximo día con horarios» y te lleva al próximo día de la tira que tenga libres; no salta solo. <!-- verif: components/agenda/booking-modal/slot-picker.tsx:372 ; components/agenda/booking-modal/day-chips.ts:140-150 -->

> info: ¿Querés un horario que no está en la grilla? Tocá [[ui:¿Otro horario? Cargalo a mano]]: aparece [[ui:Fecha y hora exacta]], donde podés cargar cualquier hora, también fuera de la grilla o en el pasado. Si choca con algo, te lo avisamos antes de guardar. Al plegarlo, el modal muestra «Elegido: lun 05/10 · 09:00». Si no elegís ningún horario, al guardar te lo pide: «Elegí un horario de la lista o cargalo a mano con «¿Otro horario?»». <!-- verif: lib/slot-picker-state.ts:324,344-352 ; lib/booking-modal-state.ts:322-324,380 -->

> info: Paciente nuevo en el momento. En [[ui:Paciente]] activá [[ui:Nuevo paciente]] y completá [[ui:Nombre]], [[ui:Apellido]], [[ui:DNI]] (los tres son obligatorios), el [[ui:Pasaporte (opcional)]] si es extranjero y el [[ui:Teléfono]]. El teléfono acepta celular, fijo o del exterior y debajo dice cómo se guarda (mirá [[art:pacientes/alta-de-paciente]]). La [[ui:Obra social]] arranca en «Particular (sin cobertura)». Los datos que falten los corregís después en el perfil del paciente. <!-- verif: components/agenda/booking-modal/patient-section.tsx:90-130 ; components/agenda/booking-modal/patient-section.tsx:5,94-101 -->

> info: Con WhatsApp activo, si cargás un paciente nuevo en el modal aparece la casilla «El paciente acepta recibir avisos de sus turnos por WhatsApp». Viene destildada, salvo que el consultorio haya prendido «Avisos por WhatsApp activados por defecto»: en ese caso viene tildada y con el texto a la vista, para que lo leas con el paciente. Si el teléfono es un fijo, la casilla se deshabilita; si la dejás tildada por defecto y no cargás celular, no se registra nada. Mirá [[art:agenda/whatsapp-en-el-turno]]. <!-- verif: lib/whatsapp/copy.ts:149 ; components/patients/whatsapp-consent-field.tsx:229-285 ; components/agenda/booking-modal/patient-section.tsx:96-115 ; lib/whatsapp/copy.ts:179-190 -->

> ojo: Si el profesional no atiende ese servicio, aparece una tarjeta: «<Profesional> no atiende <Servicio>. Lo atiende <Otro profesional>: elegí uno de sus horarios abajo, o habilitáselo en Profesionales.». Podés elegir un horario de quien sí lo atiende (el modal cambia de profesional) o habilitar el servicio en [[lugar:profesionales]]. Sin nadie que lo atienda dice «Ningún profesional lo atiende todavía». <!-- verif: lib/booking-modal-state.ts:365-378 ; components/agenda/booking-modal/service-section.tsx:211-250 -->

> pedir: Si sos Secretaría y no ves cómo habilitar el servicio a un profesional, pedíselo al Titular. <!-- verif: components/agenda/booking-modal/services-hint.ts:9-12 -->

> ojo: Si el horario está ocupado, bloqueado o fuera del horario del profesional, el modal te lo avisa antes de crear y ofrece [[ui:Usar próximo libre]] o cargar como sobreturno. Mirá [[art:agenda/cargar-un-sobreturno]]. <!-- verif: components/agenda/booking-modal/conflict-prompts.tsx:462-493,528-540 -->

> plan: «Sede» y «Sala» aparecen desde el plan Consultorio. <!-- verif: lib/tenant-modules.ts:313 -->

captura: agenda-dar-un-turno-1 — La barra de la agenda con el botón Nuevo turno marcado.
captura: agenda-dar-un-turno-2 — El modal Nuevo turno con Servicio y Profesional elegidos.
captura: agenda-dar-un-turno-3 — El bloque Fecha y hora con la tira de días («6 libres», «Lleno») y los horarios del día.
captura: agenda-dar-un-turno-4 — El botón ¿Otro horario? Cargalo a mano y el campo Fecha y hora exacta.
captura: agenda-dar-un-turno-5 — La tarjeta «no atiende este servicio» con el link a Profesionales.
captura: agenda-dar-un-turno-6 — El alta de paciente nuevo dentro del modal, con teléfono y casilla de WhatsApp.
captura: agenda-dar-un-turno-7 — El pie del modal con el botón Crear turno.

## cambiar-un-turno · Cambiar un turno de día u horario
<!-- meta: roles=Titular,Profesional,Secretaría; donde=app:agenda; requiere=-; modulo=-; vertical=-; buscar=reprogramar,mover turno,cambiar horario,pasar el turno -->

Movés un turno a otro día u hora sin cancelarlo ni cargar otro. Si es parte de un plan o de una serie, elegís si movés solo ese o también los siguientes.

1. En [[lugar:app:agenda]] tocá el turno: se abre su detalle. <!-- verif: components/agenda/booking-drawer/index.tsx:17 -->
2. Tocá [[ui:Reprogramar]]. Está deshabilitado si el turno está cancelado («El turno está cancelado»): primero reactivalo desde [[ui:Cambiar estado]]. <!-- verif: components/agenda/booking-drawer/edit-toggles.tsx:41-51 -->
3. En [[ui:Nueva fecha y hora]] elegí el día y la hora. Acá se escribe la fecha y la hora: no muestra los horarios libres como el modal de turno nuevo. <!-- verif: components/agenda/booking-drawer/reschedule-form.tsx:115-116 -->
4. Si el turno es de un plan o de una serie, en [[ui:¿Qué turnos movés?]] elegí [[ui:Solo este]] («los demás turnos del plan quedan como están») o [[ui:Este y los siguientes]] («las sesiones siguientes se corren lo mismo»). <!-- verif: components/agenda/booking-drawer/reschedule-form.tsx:120,189-194 -->
5. Con un turno suelto, tocá [[ui:Guardar nuevo horario]]. <!-- verif: components/agenda/booking-drawer/reschedule-form.tsx:162 -->
6. Con «Este y los siguientes», tocá [[ui:Ver cómo quedan los turnos]]: te muestra fila por fila adónde va cada uno («Mover a …», «Mover igual», «Dejar donde está»). Después confirmá con [[ui:Mover 1 turno]] o «Mover N turnos». <!-- verif: components/agenda/booking-drawer/reschedule-form.tsx:199,266-275,314 -->

> ojo: Si el nuevo horario choca con otro turno, está bloqueado o queda fuera del horario del profesional, el panel te lo explica y ofrece usar el próximo libre o forzarlo como sobreturno. Si el paciente ya tiene otro turno a esa hora, pregunta «¿Reprogramar igual?». <!-- verif: components/agenda/booking-drawer/reschedule-form.tsx:134-146 ; components/agenda/booking-drawer/index.tsx:813-814 -->

> info: Si el consultorio tiene WhatsApp y el paciente aceptó los avisos, al reprogramar sale el aviso «Turno reprogramado». Mirá [[art:agenda/whatsapp-en-el-turno]]. <!-- verif: lib/whatsapp/copy.ts:49 ; lib/whatsapp/templates.ts:62 -->

captura: agenda-cambiar-un-turno-1 — El detalle del turno con el botón Reprogramar.
captura: agenda-cambiar-un-turno-2 — El panel Nueva fecha y hora con la opción Solo este / Este y los siguientes.
captura: agenda-cambiar-un-turno-3 — La vista previa de los turnos de un plan al moverlos.

## cancelar-un-turno · Cancelar un turno
<!-- meta: roles=Titular,Profesional,Secretaría; donde=app:agenda; requiere=-; modulo=-; vertical=-; buscar=cancelar,anular turno,liberar horario,reactivar,eliminar turno,no mostrar,ocultar cancelado,sacar de la agenda -->

Cancelás el turno y el horario queda libre. No se borra: queda en el historial del paciente y lo podés reactivar.

1. En [[lugar:app:agenda]] tocá el turno. <!-- verif: components/agenda/booking-drawer/index.tsx:17 -->
2. En [[ui:Cambiar estado]] tocá [[ui:Cancelar turno]]. <!-- verif: components/agenda/booking-drawer/status-actions.tsx:195,344 -->
3. Confirmá en el cuadro «¿Cancelar el turno de <paciente> del <día>?» con [[ui:Cancelar turno]]. Si fue un error, tocá [[ui:Volver]]. El cuadro aclara: «El horario queda libre en la agenda. Si fue un error, lo podés reactivar desde «Cambiar estado»». <!-- verif: components/agenda/booking-drawer/status-actions.tsx:318-326 -->

> info: Para reactivar un turno cancelado, abrilo y elegí [[ui:Confirmar]] en [[ui:Cambiar estado]]. Si mientras tanto el horario se ocupó, la agenda lo vuelve a chequear. <!-- verif: components/agenda/booking-drawer/status-actions.tsx:340-345 ; components/agenda/booking-drawer/index.tsx:553 -->

> info: Si cancela el equipo un turno futuro de un paciente que ya sabía de ese turno, y el consultorio tiene WhatsApp activo con el paciente con avisos aceptados, sale el aviso «Turno cancelado». Si el paciente cancela por el portal o por su link, no sale. Mirá [[art:agenda/whatsapp-en-el-turno]]. <!-- verif: lib/whatsapp/logic.ts:153-160 ; lib/whatsapp/booking-hook-internal.ts:47-49 -->

> plan: Si el turno tenía una seña pagada por Mercado Pago, el cuadro avisa que podés reintegrarla. Es del paciente y del consultorio decidir si corresponde: mirá [[art:cobros/reintegros]]. <!-- verif: components/agenda/booking-drawer/status-actions.tsx:293 -->

> info: Cancelar a tiempo o tarde puede tener un cargo por ausencia, según cómo lo haya configurado el Titular. Mirá [[art:cobros/configurar-el-cargo-por-ausencia]]. <!-- verif: lib/booking-fees-types.ts:250 -->

> info: Un turno cancelado queda en la agenda como «Cancelado». Para sacarlo de la vista, tocá la × de su tarjeta ([[ui:No mostrar]]) y confirmá con [[ui:Ocultar]]: el aviso dice «Listo, ya no aparece en la agenda.». Sigue en la ficha del paciente; si lo reactivás, o lo cancelás de nuevo, vuelve a la agenda. Lo puede hacer quien puede cancelar el turno. La × está en la vista Día, por profesional, por sala, Semana y Lista. <!-- verif: components/agenda/grid/hide-cancelled.tsx:19 ; components/agenda/grid/hide-cancelled-run.tsx:10-16 ; lib/agenda-hidden.ts:5-24 -->

> info: [[ui:Eliminar turno]] es otra cosa: tocá el turno y, en el detalle, [[ui:Eliminar turno]]. Pide confirmar «¿Eliminar este turno?» con [[ui:Eliminar]]. Si el turno estaba vivo, se cancela con los mismos avisos que al cancelarlo; en todos los casos se mueve a Archivados, en Configuración, desde donde lo podés restaurar (vuelve cancelado). Lo hace el Titular, la Secretaría o el profesional del turno. No está en un turno de un plan (ahí se cancela) y la app no deja eliminar uno con cobro, cargo o evolución. <!-- verif: components/agenda/booking-drawer/status-actions.tsx:78-90,149-160,192 -->

captura: agenda-cancelar-un-turno-1 — El panel Cambiar estado con la opción Cancelar turno.
captura: agenda-cancelar-un-turno-2 — El cuadro de confirmación de la cancelación.
captura: agenda-cancelar-un-turno-3 — El turno cancelado y la opción Confirmar para reactivarlo.
captura: agenda-cancelar-un-turno-4 — La tarjeta de un turno cancelado con la × de «No mostrar».
captura: agenda-cancelar-un-turno-5 — El botón Eliminar turno en el detalle y su confirmación.

## cargar-varias-sesiones · Cargar varias sesiones de una vez
<!-- meta: roles=Titular,Profesional,Secretaría; donde=app:agenda; requiere=-; modulo=-; vertical=-; buscar=serie,sesiones,repetir turnos,turnos semanales,varios turnos -->

Con el modo de varias sesiones cargás una serie de turnos repetidos (por semana, cada dos semanas o por mes) para el mismo paciente, de una vez.

1. Abrí [[ui:Nuevo turno]] y elegí [[ui:Varias sesiones]] arriba del modal. En un consultorio sin planes de tratamiento (clínica general) se llama [[ui:Varios turnos]]. <!-- verif: lib/booking-modal-state.ts:51-70 -->
2. Elegí servicio, profesional, paciente y el primer día y hora, como en [[art:agenda/dar-un-turno]].
3. Indicá la cantidad en el campo [[ui:Sesiones]] (o «Turnos»): de 1 a 20. <!-- verif: components/agenda/booking-modal/sessions-mode.tsx:200 ; lib/sessions-mode-state.ts:44-45 ; lib/copy/booking-unit.ts:39-43 -->
4. Elegí la [[ui:Frecuencia]]: «Semanal», «Cada 2 semanas» o «Mensual». Con las dos primeras podés marcar los [[ui:Días de la semana]]; sin marcar, se repite el mismo día de la semana del primer turno. <!-- verif: components/agenda/booking-modal/sessions-mode.tsx:218,269-283 ; lib/availability/recurrence.ts:126-130 -->
5. Mirá el resumen de las fechas: te dice cuántas están libres y cuáles chocan («Todas las fechas están libres»). <!-- verif: components/agenda/booking-modal/sessions-mode.tsx:339 -->
6. Tocá el botón de crear: dice «Crear N sesiones». <!-- verif: lib/booking-modal-state.ts:825-829 -->

> info: Si algunas fechas están ocupadas, bloqueadas, fuera de horario o sin lugar en la sala, el modal te pregunta si las omitís o las agendás igual como sobreturno. <!-- verif: components/agenda/booking-modal/conflict-prompts.tsx:142-170,262-300 -->

> info: Con [[ui:Crealo como plan…]] pasás los datos al editor de un plan de tratamiento: abre el perfil del paciente con el plan prellenado y no crea ningún turno. <!-- verif: components/agenda/booking-modal/multi-section.tsx:112-118 -->

captura: agenda-cargar-varias-sesiones-1 — El selector Turno / Varias sesiones / Bloquear horario con Varias sesiones elegido.
captura: agenda-cargar-varias-sesiones-2 — La cantidad, la frecuencia y los días de la semana.
captura: agenda-cargar-varias-sesiones-3 — El resumen de las fechas con los conflictos marcados.

## cargar-un-sobreturno · Cargar un sobreturno
<!-- meta: roles=Titular,Profesional,Secretaría; donde=app:agenda; requiere=-; modulo=-; vertical=-; buscar=sobreturno,turno extra,horario ocupado,forzar -->

Un sobreturno es un turno que cargás sobre un horario ocupado o bloqueado. No hace falta un botón aparte: la agenda te lo ofrece cuando el horario choca.

1. Cargá el turno como en [[art:agenda/dar-un-turno]] y tocá [[ui:Crear turno]]. <!-- verif: lib/booking-modal-state.ts:825-829 -->
2. Si el profesional ya tiene un turno a esa hora, el modal te avisa y te ofrece [[ui:Usar próximo libre]] o [[ui:Forzar sobreturno]]. Con [[ui:Volver atrás]] salís sin crear. <!-- verif: components/agenda/booking-modal/conflict-prompts.tsx:462-493 -->
3. Si el horario cae sobre un bloqueo de la agenda, las opciones son [[ui:Usar próximo libre]], [[ui:Cargar como sobreturno]] o [[ui:Volver]]. <!-- verif: components/agenda/booking-modal/conflict-prompts.tsx:528-540 -->

> info: Otros avisos que pueden aparecer: fuera del horario del profesional («Cargar igual»), el paciente ya tiene otro turno ese día, la sala está llena («Agendar igual», que no es sobreturno), el profesional llegó a su tope de turnos por intervalo o ya atiende otro servicio a esa hora. Cada uno pide confirmación antes de guardar. <!-- verif: components/agenda/booking-modal/conflict-prompts.tsx:10-27 -->

> info: El tope de turnos por intervalo lo pone el Titular. Mirá [[art:agenda/tope-y-reglas-de-la-agenda]]. <!-- verif: components/configuracion/panels/general-panel.tsx:615-624 -->

captura: agenda-cargar-un-sobreturno-1 — El aviso de horario ocupado con Usar próximo libre y Forzar sobreturno.
captura: agenda-cargar-un-sobreturno-2 — El aviso de bloqueo con Cargar como sobreturno.

## bloquear-un-horario · Bloquear un horario o tomarte el día
<!-- meta: roles=Titular,Profesional,Secretaría; donde=app:agenda; requiere=-; modulo=-; vertical=-; buscar=bloquear,vacaciones,feriado,candado,cerrar la agenda,licencia,no atiendo -->

Bloqueás una franja o días enteros para que no se den turnos ahí. Sirve para un trámite, un feriado o tus vacaciones. Los turnos que ya estaban no se cancelan solos.

1. En [[lugar:app:agenda]] abrí [[ui:Nuevo turno]] y elegí [[ui:Bloquear horario]] arriba del modal. También sirve el candado del día de la agenda, que dice [[ui:Bloquear días]]. <!-- verif: lib/booking-modal-state.ts:54 ; lib/day-lock-state.ts:44-46 -->
2. En [[ui:A quién aplica]] elegí [[ui:Este profesional]] o [[ui:Todo el equipo]]. «Todo el equipo» alcanza también a los profesionales que se sumen después. Todo el equipo solo lo ve quien puede bloquear a otros. <!-- verif: components/agenda/booking-modal/block-mode.tsx:318-345 ; lib/booking-modal-state.ts:78-80 -->
3. En [[ui:Qué se bloquea]] elegí [[ui:Una franja]] o [[ui:Día completo]]. <!-- verif: components/agenda/booking-modal/block-mode.tsx:351-370 -->
4. Elegí la fecha. Con «Día completo» se llama [[ui:Desde el día]] y aparece [[ui:Hasta el día]] (inclusive: para un solo día, la misma fecha). Con «Una franja» elegís [[ui:Desde]] y [[ui:Hasta]] la hora. <!-- verif: components/agenda/booking-modal/block-mode.tsx:378-411 -->
5. Elegí un [[ui:Motivo (opcional)]] o escribilo en [[ui:Otro motivo]]. <!-- verif: components/agenda/booking-modal/block-mode.tsx:424,440 -->
6. Tocá [[ui:Bloquear horario]]. <!-- verif: components/agenda/booking-modal/block-mode.tsx:476-478 -->

> info: Con el candado del día ([[ui:Bloquear días]]) elegís [[ui:Todo el día]] o [[ui:Una franja]], un rango con [[ui:Hasta el día (opcional)]] («para vacaciones o licencias») y los motivos «Feriado», «Congreso», «Vacaciones» y «Capacitación». Si hay turnos en ese horario, te los muestra y podés mantenerlos o cancelarlos al bloquear. Un día ya bloqueado se desbloquea desde el mismo candado, que pasa a decir «Bloqueado». <!-- verif: components/agenda/day-lock/day-lock-dialog.tsx:840-900 ; lib/day-lock-form.ts:33 ; lib/day-lock-state.ts:42-50 -->

> ojo: El cuadro del candado dice «El paciente no recibe aviso: avisale vos» al cancelar turnos. Con WhatsApp activo y el paciente con avisos aceptados, la cancelación hecha por el equipo por un bloqueo sí manda el aviso «Turno cancelado». Confirmalo en el historial del turno antes de avisarle a mano. TODO(manual): confirmar con el equipo de producto cuál es el texto final del cuadro. <!-- verif: components/agenda/day-lock/day-lock-dialog.tsx:664 ; lib/whatsapp/logic.ts:153-156 -->

> info: Tus propias vacaciones y días especiales también se cargan en [[lugar:mi-agenda#excepciones]]. Mirá [[art:agenda/dias-y-horarios]].

captura: agenda-bloquear-un-horario-1 — El modo Bloquear horario del modal con el alcance y el tipo de bloqueo.
captura: agenda-bloquear-un-horario-2 — El candado «Bloquear días» en la barra de la agenda.
captura: agenda-bloquear-un-horario-3 — El cuadro del candado con el rango «Hasta el día» y los motivos.

## vistas-y-filtros-de-la-agenda · Ver la agenda por día, por profesional o por sala
<!-- meta: roles=Titular,Profesional,Secretaría,Facturación; donde=app:agenda; requiere=-; modulo=-; vertical=-; buscar=vista,semana,mes,lista,por profesional,por sala,filtrar,recepción,.ics,calendario -->

La agenda tiene varias vistas y filtros para ver lo que te importa: un día, una semana, el mes, una lista, la recepción del día o una columna por profesional o por sala.

> info: Facturación mira la agenda, pero no carga ni cambia turnos. <!-- verif: lib/capabilities.ts:261 -->

1. En [[lugar:app:agenda]] elegí la vista arriba: [[ui:Día]], [[ui:Semana]], [[ui:Mes]], [[ui:Lista]] o [[ui:Recepción]]. <!-- verif: components/agenda/agenda-toolbar.tsx:23-27,270 -->
2. Para moverte entre días, semanas o meses usá las flechas y [[ui:Hoy]]. <!-- verif: components/agenda/agenda-toolbar.tsx:546-553 -->
3. Elegí el modo de la agenda: [[ui:Por día]] (todos los turnos del día en una sola línea de tiempo), [[ui:Por profesional]] (una columna por profesional) o [[ui:Por sala]] (una columna por sala). <!-- verif: components/agenda/mode-toggle.tsx:33-35,54 -->
4. Para ver solo a uno, elegí un profesional en el selector («Todos los profesionales») o tocá su chip en [[ui:Profesionales]]. También hay filtros de sede y de obra social. <!-- verif: components/agenda/agenda-toolbar.tsx:342-345,323-331 -->
5. Para llevarte la semana a tu calendario, tocá [[ui:.ics]]. <!-- verif: components/agenda/agenda-toolbar.tsx:367 -->

> info: En «Por profesional» y «Por sala» las tarjetas de una franja se reparten en columnas según el ancho de la celda: con un solo profesional (celda ancha) un turno ocupa un tercio, dos van mitad y mitad, tres en tercios y cuatro o más en cuartos; con varias columnas angostas se apilan. El rótulo de cupo («2 de 3») solo aparece cuando la franja admite más de un turno o hay sobreturno: con cupo 1 no se muestra «1 de 1». <!-- verif: components/agenda/grid/slot-cell.tsx:105-119 ; components/agenda/grid/slot-cell.module.css:1-20,66-110 -->

> info: «Por profesional» aparece cuando el consultorio tiene más de un profesional con agenda. «Por sala» necesita salas cargadas. <!-- verif: lib/agenda-client-state.ts:99-104,112-120 -->

> plan: Las salas vienen desde el plan Consultorio. La vista [[ui:Recepción]] es de la sala de espera: viene con los planes Clínica y Libre y la ven quienes tienen acceso a la recepción (Titular, Profesional y Secretaría). <!-- verif: lib/tenant-modules.ts:309-313 ; app/(app)/agenda/page.tsx:110 ; lib/capabilities.ts:239-261 -->

> info: Con sala de espera, en la vista Recepción hay un atajo a [[ui:Escritorio de Recepción]]. Mirá [[art:agenda/llego-y-llamar-al-paciente]]. <!-- verif: components/agenda/agenda-toolbar.tsx:380-392 ; components/agenda/agenda-client.tsx:1564 -->

captura: agenda-vistas-y-filtros-de-la-agenda-1 — La barra de la agenda con las vistas Día, Semana, Mes, Lista y Recepción.
captura: agenda-vistas-y-filtros-de-la-agenda-2 — La agenda por profesional con una columna por cada uno.
captura: agenda-vistas-y-filtros-de-la-agenda-3 — La agenda por sala.
captura: agenda-vistas-y-filtros-de-la-agenda-4 — El filtro de profesionales con los chips.
captura: agenda-vistas-y-filtros-de-la-agenda-5 — La vista de la agenda en el celular.

## llego-y-llamar-al-paciente · Marcar que el paciente llegó y llamarlo
<!-- meta: roles=Titular,Profesional,Secretaría; donde=app:agenda; requiere=-; modulo=salaEspera; vertical=-; buscar=llegó,llegada,llamar,sala de espera,recepción,en atención,atendido,deshacer -->

Cuando el paciente llega, lo marcás desde su turno: eso funciona en todos los planes. Con sala de espera, además lo llamás y el tablero muestra quién espera, quién está llamado y quién está en atención.

1. En [[lugar:app:agenda]] tocá el turno de hoy. En el grupo «Recepción» del detalle, tocá [[ui:Llegó]]: el turno pasa a «En sala de espera». Solo se marca la llegada de turnos de hoy. <!-- verif: components/agenda/booking-drawer/reception-actions.tsx:1-20,116 ; lib/reception-state.ts:81,92,179-185 -->
2. Cuando lo van a atender, tocá [[ui:En atención]]. Si te equivocaste, [[ui:Deshacer]] vuelve al estado anterior. <!-- verif: lib/reception-state.ts:83,86,115 -->
3. Al terminar, el estado es «Atendido»: lo marcás con [[ui:Realizado]] en [[ui:Cambiar estado]] (o [[ui:Atendido]] en la vista Recepción). Si no vino, [[ui:Ausente]]. <!-- verif: components/agenda/booking-drawer/status-actions.tsx:340-342 ; lib/reception-state.ts:84-85 ; components/agenda/booking-drawer/reception-actions.tsx:11-13 -->

> plan: Con sala de espera (planes Clínica y Libre) tenés además la vista [[ui:Recepción]] de la agenda y la pantalla [[lugar:app:sala]], con el botón [[ui:Llamar]]: el paciente pasa a «Llamado». Si todavía no marcaste «Llegó», el sistema te lo recuerda: «Primero marcá «Llegó»». El mismo tablero se abre desde [[ui:Escritorio de Recepción]]. <!-- verif: lib/tenant-modules.ts:309-311 ; app/(app)/agenda/page.tsx:110 ; lib/reception-state.ts:82,172-177 ; components/agenda/agenda-toolbar.tsx:387 -->

> info: «Recepción» y «Llamar» los usa quien tiene acceso a la recepción: Titular, Profesional y Secretaría. Facturación no. <!-- verif: lib/capabilities.ts:239-261 ; components/agenda/booking-drawer/reception-actions.tsx:14-15 -->

> info: Si el paciente debe un cargo por ausencia, el tablero lo muestra con un chip «Debe $X» que abre el cobro. Mirá [[art:cobros/configurar-el-cargo-por-ausencia]]. <!-- verif: components/agenda/reception/fee-due-chip.tsx -->

TODO(manual): relevar con capturas el tablero de [[lugar:app:sala]] (columnas, contadores de «Resumen de hoy», agrupar «Por profesional» / «Por sala» y búsqueda) y la fila de acciones de la vista Recepción en el celular.

captura: agenda-llego-y-llamar-al-paciente-1 — El detalle del turno con el botón Llegó en el grupo Recepción.
captura: agenda-llego-y-llamar-al-paciente-2 — La vista Recepción con los turnos del día y el botón Llamar.
captura: agenda-llego-y-llamar-al-paciente-3 — El tablero de la sala de espera.
captura: agenda-llego-y-llamar-al-paciente-4 — Las acciones de recepción en el celular.

## marcar-ausente · Marcar un turno como ausente
<!-- meta: roles=Titular,Profesional,Secretaría; donde=app:agenda; requiere=-; modulo=-; vertical=-; buscar=ausente,no vino,faltó,no show,cargo por ausencia -->

Si el paciente no vino, marcás el turno como ausente: queda registrado en su historial.

1. En [[lugar:app:agenda]] tocá el turno. <!-- verif: components/agenda/booking-drawer/index.tsx:17 -->
2. En [[ui:Cambiar estado]] tocá [[ui:Ausente]]. El aviso dice «Turno marcado como ausente». <!-- verif: components/agenda/booking-drawer/status-actions.tsx:14,342 -->

> info: Si el consultorio configuró un cargo por ausencia, la agenda te pregunta en ese momento «¿Cobrar cargo por ausencia de $X?». Decidís vos si se cobra. Mirá [[art:cobros/configurar-el-cargo-por-ausencia]]. <!-- verif: lib/booking-fees-types.ts:250 -->

> info: En la vista [[ui:Recepción]] el mismo estado se marca con [[ui:Ausente]]. <!-- verif: lib/reception-state.ts:85 -->

captura: agenda-marcar-ausente-1 — El panel Cambiar estado con la opción Ausente.
captura: agenda-marcar-ausente-2 — La pregunta por el cargo por ausencia.

## dias-y-horarios · Días y horarios, vacaciones y días especiales
<!-- meta: roles=Titular,Profesional; donde=mi-agenda#horarios; requiere=-; modulo=-; vertical=-; buscar=horario,días de atención,vacaciones,feriado,excepciones,franja,sede -->

Cargás los días y horarios en que atendés cada semana y las excepciones: vacaciones, feriados o un día con otro horario. Sin esto, el modal de turnos no tiene horarios libres para ofrecer.

1. Si atendés vos, abrí [[lugar:mi-agenda#horarios]]. Es la sección [[ui:Días y horarios]]: «los días y horarios en que atendés cada semana, en cada sede». <!-- verif: components/configuracion/panels/mi-agenda-logic.ts:110-111 ; lib/path-hints.ts:272 -->
2. Para cada día tocá [[ui:Agregar franja]] y completá desde y hasta qué hora. Con varias sedes, cada franja lleva su sede. <!-- verif: components/schedule/range-rows-editor.tsx:286,83 -->
3. Las vacaciones y los días especiales van en [[lugar:mi-agenda#excepciones]]: «los días que no atendés o que atendés en otro horario». <!-- verif: components/configuracion/panels/mi-agenda-logic.ts:112-115 -->

> pedir: Si sos Secretaría y no ves «Mi agenda», el horario de cada profesional lo carga el Titular: pedíselo a él. <!-- verif: lib/configuracion-page-loader.ts:545-560 -->

> info: El Titular carga el horario de cada profesional desde [[lugar:profesionales#horarios]]. <!-- verif: lib/path-hints.ts:256 -->

TODO(manual): relevar con capturas el editor de franjas (guardado, copiar a todos los días) y el formulario de excepciones; confirmar qué roles ven «Mi agenda» y «Horarios de Profesionales».

captura: agenda-dias-y-horarios-1 — La sección Días y horarios de Mi agenda con las franjas de cada día.
captura: agenda-dias-y-horarios-2 — El botón Agregar franja con la sede elegida.
captura: agenda-dias-y-horarios-3 — La sección Vacaciones y días especiales.
captura: agenda-dias-y-horarios-4 — Los horarios de un profesional en Profesionales.

## tope-y-reglas-de-la-agenda · Tope de turnos y reglas de la agenda
<!-- meta: roles=Titular; donde=agenda; requiere=-; modulo=-; vertical=-; buscar=tope,turnos por intervalo,intervalo,horario del consultorio,anticipación mínima,cada cuánto,reglas -->

Definís el horario general del consultorio, cuántos turnos puede tener cada profesional en el mismo intervalo y cada cuánto se dibujan los horarios de la agenda y del turnero.

1. Abrí [[lugar:agenda]]. <!-- verif: lib/path-hints.ts:87 -->
2. En [[ui:Horario del consultorio]] elegí [[ui:Apertura]] y [[ui:Cierre]] y tocá [[ui:Guardar horario]]. Es la franja que se ve en la agenda y en los turnos online. <!-- verif: components/configuracion/panels/general-panel.tsx:461-483,519 -->
3. En [[ui:Turnos por profesional]] cargá el [[ui:Máximo de turnos por profesional]] y el intervalo en [[ui:Cada]] (por ejemplo, 15 o 30 min) y tocá [[ui:Guardar tope]]. Vacío = sin tope. <!-- verif: components/configuracion/panels/general-panel.tsx:615-671 -->
4. En [[ui:Reglas de la agenda]] elegí [[ui:Horarios de la agenda cada]], [[ui:Horarios del turnero cada]] y la [[ui:Anticipación mínima del turnero]], y tocá [[ui:Guardar reglas]]. <!-- verif: components/configuracion/panels/general-panel.tsx:808-894 -->

> info: Desde el segundo turno que empieza en el mismo intervalo la agenda avisa; pasado el tope, el turno se carga como sobreturno si lo confirmás y el turnero online no lo ofrece. Cada profesional puede tener su propio tope en [[lugar:profesionales]]. <!-- verif: components/configuracion/panels/general-panel.tsx:617-621 -->

> pedir: Si no ves esta pestaña, pedíselo al Titular. <!-- verif: lib/configuracion-page-loader.ts:536-570 -->

captura: agenda-tope-y-reglas-de-la-agenda-1 — La pestaña Horarios y reglas con el horario del consultorio.
captura: agenda-tope-y-reglas-de-la-agenda-2 — La tarjeta Turnos por profesional con el máximo y el intervalo.
captura: agenda-tope-y-reglas-de-la-agenda-3 — La tarjeta Reglas de la agenda.

## pantalla-de-la-sala-de-espera · La pantalla de la sala de espera
<!-- meta: roles=Titular,Secretaría; donde=sala/pantallas; requiere=tv; modulo=salaEspera; vertical=-; buscar=pantalla,tele,tv,televisor,sala de espera,llamar,código,vincular,youtube -->

Mostrás en una tele de la sala a quién se llama y quién sigue. Solo se ve el nombre abreviado o la hora del turno, nunca datos de salud.

1. Abrí [[lugar:app:sala]] y tocá [[ui:Pantallas]]. El botón lo ve quien opera la agenda de todos (Titular y Secretaría). <!-- verif: components/sala/displays/displays-button.tsx:65 ; app/(app)/sala/page.tsx:105 -->
2. Tocá [[ui:Agregar pantalla]]. <!-- verif: components/sala/displays/displays-drawer.tsx:62 -->
3. Completá el [[ui:Nombre]] de la pantalla, la [[ui:Sede]] (o «Todas las sedes»), «Cómo se llama al paciente» («Nombre y apellido abreviado» u «Hora del turno») y el [[ui:Tema]] («Oscuro» o «Claro»). Si querés un video, pegá el [[ui:Link de YouTube]]. <!-- verif: components/sala/displays/display-form.tsx:34-53 -->
4. Tocá [[ui:Agregar y generar código]]. <!-- verif: components/sala/displays/display-form.tsx:62 -->
5. En la tele, abrí en el navegador la dirección que te muestra el cuadro y cargá el código en [[ui:Vincular]]. El código se muestra una sola vez y vence: si cerrás o se vence, [[ui:Generar uno nuevo]]. <!-- verif: components/sala/displays/pairing-code-card.tsx:21-29 ; components/tv/tv-pair-screen.tsx:81,142,185 -->

> info: Para cambiar algo de una pantalla, [[ui:Editar]]; para sacarle el vínculo, [[ui:Desvincular]]; para vincularla otra vez, [[ui:Nuevo código]]. El estado se lee como «En línea», «Sin conexión», «Esperando el código» o «Sin vincular». <!-- verif: components/sala/displays/displays-drawer.tsx:44-47,67-69 -->

> ojo: Los derechos de exhibición del video son del consultorio (SADAIC / AADI-CAPIF si hay música). <!-- verif: components/sala/displays/display-form.tsx:60 -->

> info: La pantalla de la sala aparece solo cuando el servicio de tiempo real está activo en este deploy; si no lo ves, escribile a soporte. La condición está en `_requiere.md`.

> plan: La sala de espera viene con los planes Clínica y Libre. <!-- verif: lib/tenant-modules.ts:311 -->

captura: agenda-pantalla-de-la-sala-de-espera-1 — El botón Pantallas de la sala de espera.
captura: agenda-pantalla-de-la-sala-de-espera-2 — El formulario Agregar pantalla.
captura: agenda-pantalla-de-la-sala-de-espera-3 — El código para vincular la tele.

## whatsapp-en-el-turno · Ver y mandar los avisos de WhatsApp de un turno
<!-- meta: roles=Titular,Profesional,Secretaría; donde=app:agenda; requiere=whatsapp; modulo=-; vertical=-; buscar=whatsapp,aviso,recordatorio,confirmo,no puedo ir,baja,historial,entregado,leído -->

Si el consultorio tiene WhatsApp conectado, los pacientes que aceptaron reciben avisos de sus turnos solos. En cada turno ves qué se mandó y podés enviar un recordatorio a mano.

> info: Este artículo no está en la lista cerrada de slugs del diseño de la ayuda (que ubica «Avisos por WhatsApp» en Turnero y sitio). Se agrega acá para el detalle del turno. TODO(manual): sumar el slug a `AYUDA_SLUGS` o fundirlo con `turnero-y-sitio/avisos-por-whatsapp`.

> info: Los avisos que salen solos, desde el número del consultorio (o del profesional, si el consultorio no tiene uno), son cuatro. «Turno agendado» sale al cargar un turno confirmado. «Turno reprogramado» sale al cambiar el día o la hora. «Turno cancelado» sale cuando cancela el equipo (a mano, por un bloqueo o al cerrar un plan) un turno futuro que el paciente ya conocía. «Recordatorio» sale a las 18 h del día anterior, con los botones «Confirmo» y «No puedo ir». No sale ninguno si falta menos de una hora para el turno, si el turno no está confirmado o si el paciente no aceptó los avisos. Los mensajes no incluyen datos de salud. <!-- verif: lib/whatsapp/copy.ts:48-55 ; lib/whatsapp/logic.ts:32-35,131,155 ; components/configuracion/panels/whatsapp-panel-logic.ts:106-109 ; lib/whatsapp/templates.ts:49,62,88,117 -->

1. En [[lugar:app:agenda]] tocá el turno y buscá la sección [[ui:WhatsApp]]. Solo aparece si el consultorio tiene WhatsApp y el turno tiene paciente. Arriba dice «El paciente recibe avisos de sus turnos por WhatsApp.» o por qué no (por ejemplo, «El paciente todavía no aceptó recibir avisos por WhatsApp.»). <!-- verif: components/agenda/booking-drawer/whatsapp-section.tsx:59,70,223 ; lib/whatsapp/copy.ts:78-86 -->
2. En [[ui:Historial de WhatsApp]] ves cada mensaje con su tipo, cómo salió («Automático», «Programado», «Enviado a mano») y su estado: «En cola», «Enviado», «Entregado», «Leído» o «No se pudo enviar». Si falló, abajo dice por qué, sin el error de Meta. Vacío dice «Todavía no se mandó nada por WhatsApp para este turno.». <!-- verif: lib/whatsapp/copy.ts:60-72,144-145 ; components/agenda/booking-drawer/whatsapp-section.tsx:284-295 -->
3. Para mandar el recordatorio ahora, tocá [[ui:Enviar recordatorio por WhatsApp]]. Después de enviar no se puede repetir enseguida: dice «Ya se mandó un recordatorio hace poco. Probá de nuevo en unos minutos.». <!-- verif: lib/whatsapp/copy.ts:142-143 ; components/agenda/booking-drawer/whatsapp-section.tsx:214,270 -->
4. Si el paciente respondió, en [[ui:Respuesta del paciente]] ves «Confirmó» o «Pidió cancelar». Con [[ui:Descartar aviso]] lo sacás de la vista. <!-- verif: components/agenda/booking-drawer/whatsapp-section.tsx:66,253 ; lib/whatsapp/copy.ts:125-126 -->

> info: Lo que hace el paciente: con «Confirmo» el turno queda con la marca «Confirmó» en la agenda; el turno no cambia de estado. Con «No puedo ir» el turno NO se cancela solo: queda marcado «Pidió cancelar» y le llega un aviso al profesional y a quien opera la agenda: «El turno sigue agendado: cancelalo o reprogramalo desde la agenda.». Si el paciente escribe cualquier otra cosa, recibe la respuesta automática del consultorio, como máximo una vez por día. <!-- verif: lib/whatsapp/reply-internal.ts:323-330 ; lib/whatsapp/copy.ts:125-126 ; components/configuracion/panels/whatsapp-panel-logic.ts:110-111 -->

> info: BAJA y ALTA. Si el paciente responde BAJA deja de recibir avisos de todo el consultorio y se cancelan los que estaban en cola; el historial lo muestra como «Se dio de baja por WhatsApp». Si más adelante responde ALTA, vuelve a recibirlos solo si antes había aceptado. Alguien del equipo también puede volver a registrar su consentimiento desde [[art:pacientes/editar-datos-y-cobertura]]. <!-- verif: lib/whatsapp/reply-internal.ts:454-475 ; components/patients/whatsapp-consent-field.tsx:185-190 -->

> pedir: Conectar el número, ver las plantillas y prender o apagar los avisos lo hace el Titular desde [[lugar:whatsapp]]. El profesional conecta su propio número desde [[lugar:mi-whatsapp]]. <!-- verif: components/configuracion/panels/whatsapp-panel-logic.ts:65 ; lib/whatsapp/copy.ts:203-209 -->

> info: Los avisos por WhatsApp aparecen solo cuando están habilitados en este deploy. Mientras estén apagados no existen la sección del turno, la casilla del paciente ni las pestañas de WhatsApp. La condición está en `_requiere.md`.

captura: agenda-whatsapp-en-el-turno-1 — La sección WhatsApp del detalle del turno con el historial.
captura: agenda-whatsapp-en-el-turno-2 — El botón Enviar recordatorio por WhatsApp.
captura: agenda-whatsapp-en-el-turno-3 — La respuesta del paciente («Confirmó») en el turno.
