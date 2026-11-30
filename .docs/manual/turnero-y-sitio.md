---
area: turnero-y-sitio
titulo: Turnero y sitio
estado: relevado
---
# Turnero y sitio

## prender-el-turnero · Prender el turnero online y compartir el link
<!-- meta: roles=Titular; donde=turnero#funciones; requiere=-; modulo=-; vertical=-; buscar=turnero,turnos online,prender turnero,link para sacar turno,compartir link,reservar solos,apagar turnero,turnero publico -->

El turnero es una página pública donde tus pacientes sacan turno solos, sin llamar. Se prende con un interruptor y se comparte con un link.

1. Abrí [[lugar:turnero#funciones]]. <!-- verif: lib/path-hints.ts:287; components/configuracion/panels/general-panel.tsx:1017 -->
2. En la tarjeta [[ui:Turnero del consultorio]], prendé [[ui:Turnos online]]. <!-- verif: components/configuracion/panels/general-panel.tsx:1017,1020 -->
3. Cuando está prendido, aparece el link del turnero. Tocá [[ui:Copiar link]] y pegalo donde quieras: WhatsApp, Instagram, tu firma de mail. <!-- verif: components/configuracion/panels/general-panel.tsx:1061 -->
4. Mirá debajo cuántos profesionales aparecen: por ejemplo «3 de 4 profesionales aparecen en el turnero.». Si es «Ninguno…», el turnero todavía no ofrece turnos. Mirá [[art:turnero-y-sitio/aparecer-en-el-turnero]]. <!-- verif: components/configuracion/panels/general-panel.tsx:122-126,1073 -->

> info: El turnero solo ofrece los servicios marcados como públicos y los profesionales que tengan prendido [[ui:Aparece en el turnero online]]. Un servicio con visibilidad «Privada» queda solo para la agenda del consultorio. <!-- verif: components/configuracion/panels/general-panel.tsx:1026; components/configuracion/panels/practitioners/services-editor.tsx:643-647 -->

> ojo: Para apagarlo, tocá [[ui:Turnos online]] y confirmá [[ui:Apagar]]. Los pacientes ya no pueden reservar y ven «Turnos online no disponibles». Los turnos que ya reservaron no se tocan. <!-- verif: components/configuracion/panels/general-panel.tsx:982,986; components/booking/booking-unavailable.tsx:115 -->

> info: Por ahora el turnero se comparte solo con el link: la app no genera un código QR. Si querés uno, generalo con cualquier herramienta de QR a partir del link.

> pedir: Prender o apagar el turnero lo hace el Titular. Si sos Profesional y no ves esta pestaña, pedíselo al Titular. <!-- verif: components/configuracion/controls.tsx:164 -->

captura: turnero-y-sitio-prender-el-turnero-1 — La tarjeta «Turnero del consultorio» con «Turnos online» prendido y el link.
captura: turnero-y-sitio-prender-el-turnero-2 — El conteo «3 de 4 profesionales aparecen en el turnero».
captura: turnero-y-sitio-prender-el-turnero-3 — La confirmación «¿Apagar los turnos online?».

## aparecer-en-el-turnero · Que un profesional aparezca en el turnero
<!-- meta: roles=Titular,Profesional; donde=mi-agenda,profesionales; requiere=-; modulo=-; vertical=-; buscar=aparece en el turnero,profesional en el turnero,mi link,tu link para sacar turno,mostrar precio,compartir por whatsapp,agenda propia -->

Aunque el turnero esté prendido, cada profesional decide si aparece. Cada uno tiene su propio link para que el paciente entre con él ya elegido.

1. Si sos profesional, abrí [[lugar:mi-agenda]] y buscá la sección [[ui:Turnero]]. Si sos Titular y querés hacerlo por otro, abrí [[lugar:profesionales]], elegí al profesional y entrá en [[ui:Turnero]]. <!-- verif: components/configuracion/panels/mi-agenda-logic.ts:94; components/configuracion/panels/practitioners/practitioner-panel-logic.ts:18 -->
2. Prendé [[ui:Aparece en el turnero online]]. <!-- verif: components/configuracion/panels/practitioners/public-booking-switch.tsx:105 -->
3. Copiá [[ui:Tu link para sacar turno]] con [[ui:Copiar]], o mandalo con [[ui:Compartir por WhatsApp]]. El paciente entra al turnero con vos ya elegido. <!-- verif: components/configuracion/panels/mi-agenda-logic.ts:119,120,123,126 -->
4. Si querés que el paciente vea cuánto cobrás, prendé [[ui:Mostrar mi precio en el turnero]]. <!-- verif: components/configuracion/panels/mi-agenda-logic.ts:128 -->

> ojo: Si el interruptor está apagado y dice «Primero el consultorio tiene que prender el turnero», el Titular tiene que prender [[ui:Turnos online]] antes (mirá [[art:turnero-y-sitio/prender-el-turnero]]). Tu link no funciona hasta entonces. <!-- verif: components/configuracion/panels/practitioners/public-booking-switch.tsx:31; components/configuracion/panels/mi-agenda-logic.ts:121,122 -->

> info: Quien no aparece en el turnero recibe turnos solo desde la agenda. Un profesional que aparece también necesita algún servicio con visibilidad «Pública». <!-- verif: components/configuracion/panels/practitioners/public-booking-switch.tsx:40,41 -->

> info: Con obra social, el precio no se muestra en el turnero: el paciente ve «Consultá tu cobertura con el consultorio». Si querés que consulte con vos, prendé [[ui:Mostrar mi WhatsApp a pacientes con obra social para que consulten su cobertura]]. <!-- verif: components/configuracion/panels/mi-agenda-logic.ts:133,136 -->

captura: turnero-y-sitio-aparecer-en-el-turnero-1 — La sección Turnero de Mi agenda con el interruptor y el link.
captura: turnero-y-sitio-aparecer-en-el-turnero-2 — La pestaña Turnero de la ficha de un profesional.

## que-ve-el-paciente-al-sacar-turno · Qué ve el paciente al sacar turno
<!-- meta: roles=Titular,Secretaría; donde=publico:turnero; requiere=-; modulo=-; vertical=-; buscar=que ve el paciente,pasos del turnero,sacar turno online,confirmar turno,guardar link,agregar al calendario,gestionar turno,celular,pasaporte,extranjero,+54,mail del turno -->

El paciente entra al link del consultorio y saca turno en cuatro pasos, sin necesidad de tener cuenta. Sirve para explicarle a un paciente cómo hacerlo, o para saber qué le llega al terminar.

1. [[ui:Profesional]]: elige con quién. Puede filtrar por sede («¿En qué sede?») y por cobertura («¿Con qué cobertura venís? (opcional)»), o tocar [[ui:Primer turno disponible]] si le da igual. <!-- verif: components/booking/wizard/practitioner-step.tsx:58,63,96,136 -->
2. [[ui:Servicio]]: elige qué se va a hacer, entre los servicios públicos de ese profesional. <!-- verif: components/booking/public-booking-wizard.tsx:139 -->
3. [[ui:Fecha y hora]]: ve los próximos días en que atiende, con sus horarios libres, y elige uno. El botón [[ui:Continuar]] queda pegado al pie de la pantalla en este paso y en los dos anteriores. <!-- verif: components/booking/wizard/slot-window-step.tsx:210 ; components/booking/public-booking-wizard.tsx:624-628 -->
4. [[ui:Tus datos]]: puede [[ui:Ingresar con Google]] o completar sus datos de contacto. Elige si el turno es [[ui:Para mí]] o [[ui:Para otra persona]]. <!-- verif: components/booking/wizard/data-step.tsx:200,57-59 -->
5. Toca [[ui:Confirmar turno]] (o [[ui:Pagar y reservar]] si el consultorio cobra una seña online). <!-- verif: lib/public-wizard-state.ts:598,581 --> <!-- requiere: mercadoPago -->
6. Ve «¡Turno confirmado!» (o «¡Turno reservado!» si paga en el consultorio) con los detalles. <!-- verif: components/booking/booking-result.tsx:130,160 -->

> info: En [[ui:Tus datos]], el [[ui:DNI]] sigue siendo obligatorio. Un paciente extranjero puede cargar además su [[ui:Pasaporte]] (opcional, de 3 a 30 letras o números). En [[ui:Celular]], el «+54» es un botón: tocándolo pasa a un número del exterior (también se puede escribir con + y el código del país). Los datos que no son de contacto (obra social, afiliado, etc.) están en [[ui:Más datos: obra social, afiliado, etc.]] (opcional). <!-- verif: components/booking/wizard/data-step.tsx:75-81,267-283 ; components/ui/phone-input-logic.ts:43-47 -->

> info: Si el DNI que escribe es de una ficha que el consultorio ya tenía cargada, la ficha no se modifica: lo que el paciente tipeó (por ejemplo, un pasaporte distinto) queda en la nota del turno para que el consultorio lo revise. Si esa ficha no tiene email, el mail de confirmación (y los de reprogramar o cancelar desde el link) le llegan igual al email que escribió, sin guardarlo en la ficha. <!-- verif: lib/public-booking-internal.ts:592-593,1035 ; lib/booking-guest-mail.ts:53 -->

> info: Al cancelar o reprogramar desde el link del turno, arriba aparece una tarjeta de estado: [[ui:Turno cancelado]] o [[ui:Turno reprogramado]] (con «Nuevo día y horario: …»). <!-- verif: components/booking/manage/status-card.tsx:17-21 ; components/booking/manage/guest-booking.tsx:113,235 -->

> info: Al terminar, el paciente puede [[ui:Agregar al calendario]] (Google Calendar o un archivo para Apple y Outlook), copiar el link de [[ui:Guardá este link]] (es la forma de cambiar o cancelar el turno) y tocar [[ui:Gestionar turno]]. Si no tiene cuenta, ve «Creá tu cuenta». <!-- verif: components/booking/result-extras.tsx:26,31,36,37 -->

> info: Si el paciente no declara obra social, ve el precio del profesional si lo muestra. Con obra social, no ve precio: ve «Consultá tu cobertura con el consultorio». <!-- verif: lib/public-wizard-state.ts:619,620 -->

> info: Si el consultorio no tiene turnos libres o el profesional tiene otro horario, el paso 3 dice «No hay turnos libres en las próximas 6 semanas.». <!-- verif: components/booking/wizard/slot-window-step.tsx:329 -->

captura: turnero-y-sitio-que-ve-el-paciente-al-sacar-turno-1 — El paso Profesional en el celular.
captura: turnero-y-sitio-que-ve-el-paciente-al-sacar-turno-2 — El paso «Elegí día y horario».
captura: turnero-y-sitio-que-ve-el-paciente-al-sacar-turno-3 — El paso «Tus datos».
captura: turnero-y-sitio-que-ve-el-paciente-al-sacar-turno-4 — La pantalla «¡Turno confirmado!» con las opciones de calendario.

## reglas-de-anticipacion-del-turnero · Reglas de anticipación del turnero
<!-- meta: roles=Titular,Profesional; donde=agenda,mi-agenda; requiere=-; modulo=-; vertical=-; buscar=anticipacion minima,horarios del turnero,intervalo,con cuanta anticipacion,turno para hoy,pedir turno antes,reglas de la agenda -->

Las reglas dicen cada cuánto se ofrecen horarios y con cuánta anticipación mínima se puede pedir un turno online. Las pone el consultorio y cada profesional puede tener las suyas.

1. Abrí [[lugar:agenda]] y buscá la tarjeta [[ui:Reglas de la agenda]]. <!-- verif: lib/path-hints.ts:87; components/configuracion/panels/general-panel.tsx:808 -->
2. Elegí [[ui:Horarios de la agenda cada]] (15, 30, 45 o 60 minutos) y [[ui:Horarios del turnero cada]] (o dejalo en automático). <!-- verif: components/configuracion/panels/general-panel.tsx:816,834,843 -->
3. En [[ui:Anticipación mínima del turnero]] escribí un número y elegí horas, días o semanas. Por defecto es 1 hora y el tope es 8 semanas. <!-- verif: components/configuracion/panels/general-panel.tsx:853,885 -->
4. Tocá [[ui:Guardar reglas]]. <!-- verif: components/configuracion/panels/general-panel.tsx:894 -->
5. Para una excepción de un profesional, abrí su ficha en [[lugar:profesionales]] (o [[lugar:mi-agenda]] si es el tuyo) y en [[ui:Turnero]] cambiá [[ui:Tu anticipación del turnero]]: elegí la del consultorio o una propia y tocá [[ui:Guardar anticipación]]. <!-- verif: components/configuracion/panels/practitioners/lead-editor.tsx:121,219 -->

> info: Si un servicio del profesional tiene su propia anticipación, esa manda. <!-- verif: components/configuracion/panels/general-panel.tsx:810 -->

> info: Si la anticipación no deja reservar un lugar libre de hoy, el turnero puede ofrecerle al paciente escribirte o llamarte. Se activa en [[ui:Si te piden un turno antes]] con [[ui:Tu celular con WhatsApp]] y [[ui:Mostrar mi contacto en el turnero]]. Nunca muestra tus horarios. <!-- verif: components/configuracion/panels/mi-agenda-logic.ts:141-147 -->

> pedir: Los horarios y la anticipación del consultorio los cambia el Titular. Cada Profesional cambia la suya en [[lugar:mi-agenda]]. <!-- verif: components/configuracion/controls.tsx:160 -->

captura: turnero-y-sitio-reglas-de-anticipacion-del-turnero-1 — La tarjeta «Reglas de la agenda» con los tres campos.
captura: turnero-y-sitio-reglas-de-anticipacion-del-turnero-2 — «Tu anticipación del turnero» en Mi agenda.

## pago-obligatorio-15-minutos · Pago obligatorio: los 15 minutos para pagar
<!-- meta: roles=Titular; donde=cobros-online; requiere=mercadoPago; modulo=-; vertical=-; buscar=pago obligatorio,15 minutos,pasarela,tiempo para pagar,se libera el horario,intentar de nuevo,reservar y pagar -->

Con el cobro obligatorio, el turno solo se confirma si el paciente paga. El paciente tiene 15 minutos para hacerlo; mientras tanto el horario queda retenido y, si no paga, se libera.

1. Prendé el modo obligatorio en [[lugar:politica]]: [[ui:¿Cobrás el turno online?]] prendido y [[ui:Permitir reservar sin pagar]] apagado. Mirá [[art:cobros/elegir-como-se-cobra-online]]. <!-- verif: lib/online-payments-copy.ts:236,237 -->
2. El paciente elige día y hora y, en el último paso, ve el botón [[ui:Pagar y reservar]] y el aviso «Tenés 15 minutos para completar el pago; si no, el horario se libera.». <!-- verif: lib/public-wizard-state.ts:577,581 -->
3. Si paga, ve «¡Turno confirmado!». <!-- verif: components/booking/booking-result.tsx:130 -->
4. Si el pago no se completa, ve «El pago no se completó» y «Te quedan N min para pagar». Mientras le quede tiempo, puede tocar [[ui:Intentar de nuevo]]. <!-- verif: components/booking/booking-result.tsx:150,199,200,201 -->
5. Si se terminan los 15 minutos, ve «Se terminó el tiempo para pagar» y [[ui:Elegir otro horario]]. <!-- verif: components/booking/booking-result.tsx:202,206 -->

> info: Si el pago queda «en revisión» en Mercado Pago, el paciente ve «Procesando tu pago…» y la pantalla se actualiza sola cuando se acredita. No se le ofrece pagar de nuevo. <!-- verif: components/booking/booking-result.tsx:145,104-108 -->

> info: Con el modo opcional, el paciente elige [[ui:Pagar ahora con Mercado Pago]] o [[ui:Reservar y pagar en el consultorio]], sin ninguna opción preseleccionada. Con la seña, ve cuánto paga ahora y cuánto resta en el consultorio. <!-- verif: lib/online-payments-copy.ts:212-215; components/booking/wizard/payment-choice.tsx:29,30 -->

> ojo: Si un pago llega después de los 15 minutos o con el horario ya ocupado, no se asigna turno. Te aparece una notificación y lo resolvés desde [[ui:Cobros]]: imputás el pago a otro turno del paciente o lo reintegrás. Mirá [[art:cobros/reintegros]]. <!-- verif: lib/online-payments-copy.ts:266,269 -->

> pedir: Lo configura el Titular. Si el consultorio no tiene Mercado Pago conectado, el turnero reserva sin cobro online.

captura: turnero-y-sitio-pago-obligatorio-15-minutos-1 — El último paso del turnero con «Pagar y reservar» y el aviso de los 15 minutos.
captura: turnero-y-sitio-pago-obligatorio-15-minutos-2 — «Te quedan N min para pagar» con «Intentar de nuevo».

## publicar-el-sitio-web · Publicar el sitio web del consultorio
<!-- meta: roles=Titular; donde=sitio-web; requiere=-; modulo=-; vertical=-; buscar=sitio web,publicar sitio,pagina del consultorio,direccion publica,link del sitio,ver mi sitio,slug,despublicar,nivel base -->

Cada consultorio tiene una página pública en su dirección: el nombre, el logo, la frase y los botones para sacar turno e ingresar. Nunca muestra datos de pacientes, el WhatsApp de un profesional ni emails.

1. Abrí [[lugar:sitio-web]]. Arriba ves tu nivel («Nivel Base · incluido en tu plan»). <!-- verif: lib/path-hints.ts:84; components/configuracion/panels/site-panel/site-panel-logic.ts:31 -->
2. Prendé [[ui:Publicar el sitio del consultorio]]. Ves «El sitio está publicado: cualquiera lo ve con el link y aparece en Google.». <!-- verif: components/configuracion/panels/site-panel.tsx:108,109 -->
3. Tocá [[ui:Ver mi sitio]] para abrirlo y [[ui:Copiar]] para copiar la dirección. <!-- verif: components/configuracion/panels/site-panel.tsx:600,604 -->
4. Completá [[ui:Frase]] (una línea, va debajo del nombre) y [[ui:Descripción]] (qué atienden y cómo trabajan). <!-- verif: components/configuracion/panels/site-panel.tsx:627,647 -->
5. Tocá [[ui:Guardar]]. Los cambios se ven en tu página unos minutos después. <!-- verif: components/configuracion/panels/site-panel.tsx:740,137 -->

> info: La dirección del sitio la elegiste al crear el consultorio, en «Tu dirección», y es la misma del turnero. No se cambia desde la app: si necesitás otra, escribinos desde Soporte. Si coincide con una página de la app («reservada»), el sitio no se puede publicar con ella y te la cambiamos. <!-- verif: components/onboarding/slug-field.tsx:142,177; components/configuracion/panels/site-panel.tsx:111; lib/onboarding-logic.ts:143 -->

> ojo: Para dejar de publicar, apagá el interruptor y confirmá «¿Dejar de publicar el sitio?». El link deja de mostrar el consultorio y lo que cargaste queda guardado. <!-- verif: components/configuracion/panels/site-panel.tsx:116 -->

> info: Si el consultorio no tiene logo, el sitio muestra solo el nombre. Subilo en [[lugar:general#marca]]. Mirá [[art:turnero-y-sitio/colores-logo-y-foto]]. <!-- verif: components/configuracion/panels/site-panel.tsx:113 -->

> info: Si otra persona guardó algo antes que vos, la app avisa «Otro cambio se guardó antes» y te ofrece [[ui:Traer lo último]] en vez de pisarlo. <!-- verif: components/configuracion/panels/site-panel.tsx:119 -->

> pedir: Publicar el sitio lo hace el Titular. <!-- verif: components/configuracion/controls.tsx:154 -->

captura: turnero-y-sitio-publicar-el-sitio-web-1 — La tarjeta «Sitio web» con el interruptor, la dirección y «Ver mi sitio».
captura: turnero-y-sitio-publicar-el-sitio-web-2 — Los campos Frase y Descripción con sus contadores.
captura: turnero-y-sitio-publicar-el-sitio-web-3 — La confirmación «¿Dejar de publicar el sitio?».
captura: turnero-y-sitio-publicar-el-sitio-web-4 — El sitio publicado visto desde el celular.

## niveles-del-sitio-base-sitio-y-sitio-pro · Niveles del sitio: Base, Sitio y Sitio PRO
<!-- meta: roles=Titular; donde=sitio-web; requiere=-; modulo=-; vertical=-; buscar=nivel base,sitio,sitio pro,mejora tu sitio,pedir el sitio,bonificado,pago anual,recuperar mi sitio,dominio propio -->

Tu página puede estar en tres niveles. Base viene en todos los planes. Sitio es la presentación completa del consultorio. Sitio PRO es a presupuesto. El precio del Sitio sale solo en la pantalla, no lo escribimos acá.

1. Abrí [[lugar:sitio-web]] y mirá la etiqueta de arriba. «Nivel Base» es el incluido; «Sitio · activo» es el completo. <!-- verif: components/configuracion/panels/site-panel/site-panel-logic.ts:31,34 -->
2. En Base, abajo ves [[ui:Mejorá tu sitio]] con lo que trae cada nivel y el precio vigente. Tocá [[ui:Pedir el Sitio]]. <!-- verif: components/configuracion/panels/site-panel/site-upgrade.tsx:38,56 -->
3. En el drawer elegí cómo pagarlo, escribí un mensaje si querés y tocá [[ui:Enviar pedido]]. No se cobra nada ahora: te escribimos al mail del consultorio para coordinar el pago y la puesta a punto. <!-- verif: components/configuracion/panels/site-panel/site-upgrade.tsx:64,69 -->
4. Mientras esperás, el botón dice [[ui:Pedido enviado]] y la página sigue como está. <!-- verif: components/configuracion/panels/site-panel/site-upgrade.tsx:57; components/configuracion/panels/site-panel/site-panel-logic.ts:38 -->

> plan: «Bonificado si pagás el año»: en los planes que indica la pantalla, pagando el año entero el Sitio no se cobra. <!-- verif: components/configuracion/panels/site-panel/site-upgrade.tsx:55 -->

> info: Para dominio propio, tu marca en el portal del paciente o desarrollo a medida, tocá [[ui:Consultanos]] en «Sitio PRO». <!-- verif: components/configuracion/panels/site-panel/site-upgrade.tsx:58,60 -->

> info: De dónde viene tu Sitio lo dice la línea de arriba: «Lo compraste: es tuyo y no se vuelve a cobrar.», «Bonificado con tu pago anual…», «Tu consultorio ya tenía su sitio publicado…» o «Habilitado por Consultorio Online hasta el…». <!-- verif: components/configuracion/panels/site-panel/site-panel-logic.ts:51-61 -->

> ojo: Si el Sitio vuelve a Base (pago pendiente, suscripción dada de baja, cuenta suspendida o plan Individual con bonificación), ves «Tu Sitio está guardado» y [[ui:Recuperar mi Sitio]]. Todo queda guardado y vuelve tal cual cuando se resuelve. <!-- verif: components/configuracion/panels/site-panel/site-panel-logic.ts:82-103; components/configuracion/panels/site-panel/site-upgrade.tsx:61,62 -->

captura: turnero-y-sitio-niveles-del-sitio-base-sitio-y-sitio-pro-1 — La tarjeta «Mejorá tu sitio» con Base y Sitio lado a lado.
captura: turnero-y-sitio-niveles-del-sitio-base-sitio-y-sitio-pro-2 — El drawer «Pedir el Sitio».
captura: turnero-y-sitio-niveles-del-sitio-base-sitio-y-sitio-pro-3 — «Tu Sitio está guardado» con «Recuperar mi Sitio».

## elegir-el-diseno-del-sitio · Elegir y editar el diseño del sitio
<!-- meta: roles=Titular; donde=sitio-web; requiere=-; modulo=-; vertical=-; buscar=diseño del sitio,estilo,precisa,centrada,partida,secciones,instagram,cómo llegar,mostrar valores,editar sitio -->

Qué muestra tu página y cómo se ve se arma acá. Con el nivel Base elegís el diseño de la portada. Con el Sitio, además, elegís el estilo y qué secciones se muestran.

1. Abrí [[lugar:sitio-web]]. Con el nivel Base, en [[ui:Diseño de tu página Base]] elegí [[ui:Centrada]] (el logo al centro) o [[ui:Partida]] (el nombre sobre tu color o tu imagen). <!-- verif: components/configuracion/panels/site-panel/base-layout-field.tsx:19,22,23 -->
2. Con el Sitio, en [[ui:Estilo del sitio]] pasá al estilo nuevo con [[ui:Pasar a Precisa]] y confirmá. El diseño anterior deja de estar disponible: es una decisión sin vuelta, pero tus textos y datos quedan iguales. <!-- verif: components/configuracion/panels/site-panel/site-content-fields.tsx:25,29; components/configuracion/panels/site-panel.tsx:145 -->
3. En [[ui:Secciones]], prendé o apagá lo que se muestra: [[ui:Profesionales]], los [[ui:Servicios]], [[ui:Mostrar los valores]], [[ui:Horarios]], [[ui:Cómo llegar]] y [[ui:Obras sociales]]. <!-- verif: components/configuracion/panels/site-panel/site-content-fields.tsx:30; components/configuracion/panels/site-panel/site-panel-logic.ts:182-189 -->
4. Para cada sede, podés escribir [[ui:Indicaciones para llegar a]] la sede (una línea, por ejemplo «Tocá el timbre 3 A»). <!-- verif: components/configuracion/panels/site-panel/site-content-fields.tsx:34 -->
5. Cargá el [[ui:Instagram del consultorio]] (tu usuario o el link) y tocá [[ui:Guardar]]. <!-- verif: components/configuracion/panels/site-panel/site-content-fields.tsx:36; components/configuracion/panels/site-panel.tsx:740 -->

> info: La mayoría se arma sola con lo que ya cargaste: los profesionales, los servicios, los horarios de las agendas, las sedes y las obras sociales activas, sin montos. Cada profesional escribe su presentación en [[lugar:mi-perfil]]. <!-- verif: components/configuracion/panels/site-panel/site-panel-logic.ts:182-189; components/configuracion/panels/site-panel/site-content-fields.tsx:38 -->

> ojo: Si apagás [[ui:Profesionales]], tampoco se ven los servicios ni la grilla de horarios. Los valores se muestran solo de los profesionales que prendieron su precio en el turnero. <!-- verif: components/configuracion/panels/site-panel/site-panel-logic.ts:182,186 -->

> plan: Estilo, secciones e Instagram son del nivel Sitio. Mirá [[art:turnero-y-sitio/niveles-del-sitio-base-sitio-y-sitio-pro]]. <!-- verif: components/configuracion/panels/site-panel.tsx:748 -->

> info: Hoy hay un solo estilo, «Precisa». Más estilos, más adelante. <!-- verif: components/configuracion/panels/site-panel/site-content-fields.tsx:26 -->

captura: turnero-y-sitio-elegir-el-diseno-del-sitio-1 — «Diseño de tu página Base» con Centrada y Partida.
captura: turnero-y-sitio-elegir-el-diseno-del-sitio-2 — «Estilo del sitio» con «Pasar a Precisa».
captura: turnero-y-sitio-elegir-el-diseno-del-sitio-3 — La lista de secciones con sus interruptores.

## colores-logo-y-foto · Colores, logo y foto en el sitio
<!-- meta: roles=Titular,Profesional; donde=sitio-web,general#marca,mi-perfil; requiere=-; modulo=-; vertical=-; buscar=colores,paleta,logo,foto,foto del profesional,subir logo,marca,mostrar mi foto -->

El sitio y el turnero usan los colores y el logo del consultorio, y pueden mostrar la foto de cada profesional.

1. Para los colores, abrí [[lugar:sitio-web]] y elegí en [[ui:Colores del sitio y del turnero]]. Los usan la página del consultorio y los turnos online; no cambian cómo ve la app cada persona (eso es Apariencia). <!-- verif: components/configuracion/panels/site-panel.tsx:127,128 -->
2. Para el logo, abrí [[lugar:general#marca]]. En [[ui:Logo del consultorio]] tocá [[ui:Subir imagen]] (o [[ui:Cambiar imagen]]). <!-- verif: components/configuracion/panels/fichas-settings-copy.ts:12,26,27; lib/path-hints.ts:285 -->
3. Para tu foto de profesional, abrí [[lugar:mi-perfil]], buscá [[ui:Tu foto]] y tocá [[ui:Subir foto]] (PNG, JPEG o WEBP). <!-- verif: components/configuracion/panels/mi-agenda-logic.ts:535,541,544 -->
4. Prendé [[ui:Mostrar mi foto en el turnero y en el sitio del consultorio]]. Sin foto cargada, el interruptor queda apagado: «Primero subí una foto.». <!-- verif: components/configuracion/panels/mi-agenda-logic.ts:551,554 -->

> info: En el sitio, cada profesional aparece en una tarjeta lisa con su foto en el tercio de arriba, o con sus iniciales si no cargó foto o no eligió mostrarla. Pasa en el diseño clásico y en «Precisa» (que sí muestra la foto del profesional, pero no pinta portada ni galería). <!-- verif: lib/clinic-site-logic.ts:474-481 ; components/sede/sitio/precisa/precisa-site.tsx:365-367 ; components/sede/sede-page.tsx:114-119 -->

> ojo: Si tu consultorio usa los colores de tu marca y elegís otros, la app pregunta «¿Dejar los colores de tu marca?». Para volver a los de la marca hay que escribir a Soporte. <!-- verif: components/configuracion/panels/site-panel.tsx:129,161 -->

> info: La foto es tuya: es la misma en todos tus consultorios. Si la quitás, deja de verse en la app, en el turnero y en el sitio de todos. <!-- verif: components/configuracion/panels/mi-agenda-logic.ts:536,547,548 -->

> info: El logo también sale en el membrete de las fichas en PDF y en Word. Sin logo, el sitio muestra solo el nombre. <!-- verif: components/configuracion/panels/fichas-settings-copy.ts:13; components/configuracion/panels/site-panel.tsx:113 -->

> pedir: Los colores y el logo los cambia el Titular. Cada Profesional sube su propia foto. <!-- verif: components/configuracion/controls.tsx:154 -->

captura: turnero-y-sitio-colores-logo-y-foto-1 — «Colores del sitio y del turnero» con las paletas.
captura: turnero-y-sitio-colores-logo-y-foto-2 — «Logo del consultorio» con «Subir imagen».
captura: turnero-y-sitio-colores-logo-y-foto-3 — «Tu foto» en Mi perfil con el interruptor del turnero y el sitio.

## aparecer-en-consultorios · Aparecer en la página de consultorios
<!-- meta: roles=Titular; donde=sitio-web; requiere=-; modulo=-; vertical=-; buscar=pagina de consultorios,consultorios,aparecer en la lista,que atienden,mostrar consultorio,publicar en consultorios -->

Consultorio Online tiene una página pública, [[ui:Consultorios]], con la lista de los consultorios que decidieron aparecer. Es opcional y se prende en [[lugar:sitio-web]].

1. Abrí [[lugar:sitio-web]] y bajá hasta la tarjeta [[ui:Página de consultorios]]. <!-- verif: components/configuracion/panels/site-panel/showcase-card.tsx:30; components/configuracion/panels/site-panel.tsx:762 -->
2. Prendé [[ui:Aparecer en la página de consultorios]] y confirmá con [[ui:Aparecer]]. <!-- verif: components/configuracion/panels/site-panel/showcase-card.tsx:31,36,39 -->
3. Si querés, completá [[ui:Qué atienden]] (opcional, hasta 60 caracteres) y tocá [[ui:Guardar]]. Si lo dejás vacío, se usa un texto por defecto. <!-- verif: components/configuracion/panels/site-panel/showcase-card.tsx:33,35; lib/clinic-site-types.ts:100 -->

> info: Se publican el nombre, el logo, la ciudad y los links a tu sitio y a tu turnero. No mostramos teléfonos, mails ni nombres de profesionales. Lo apagás cuando quieras. <!-- verif: components/configuracion/panels/site-panel/showcase-card.tsx:32,38 -->

> ojo: Si el equipo de Consultorio Online ocultó tu consultorio de la página, ves un aviso con el motivo. Si creés que es un error, escribinos desde Soporte. <!-- verif: components/configuracion/panels/site-panel/showcase-card.tsx:43 -->

> info: No es lo mismo que el [[ui:Directorio]] de profesionales: ese lo prende cada consultorio en su propia pestaña [[lugar:directorio]], cuando está disponible. <!-- verif: lib/path-hints.ts:85 -->

> pedir: Lo prende el Titular.

captura: turnero-y-sitio-aparecer-en-consultorios-1 — La tarjeta «Página de consultorios» con el interruptor.
captura: turnero-y-sitio-aparecer-en-consultorios-2 — La confirmación «¿Aparecer en la página de consultorios?».

## avisos-por-whatsapp · Avisos por WhatsApp a los pacientes
<!-- meta: roles=Titular; donde=whatsapp,mi-whatsapp; requiere=whatsapp; modulo=-; vertical=-; buscar=whatsapp,avisos por whatsapp,recordatorio,conectar whatsapp,plantillas,mi whatsapp,baja,consentimiento,coexistencia,numero del consultorio -->

El consultorio puede avisarles a sus pacientes por WhatsApp cuando se agenda un turno y el día anterior, desde su propio número. Solo les escribe a quienes aceptaron recibir avisos.

1. Abrí [[lugar:whatsapp]]. Si todavía no está conectado, ves [[ui:Conectá el WhatsApp del consultorio]]. <!-- verif: lib/path-hints.ts:92; components/configuracion/panels/whatsapp-panel-logic.ts:58 -->
2. Tocá [[ui:Conectar]]. Te pide el código de la verificación en dos pasos y abre la ventana de Meta, donde elegís la cuenta de WhatsApp Business y el número. <!-- verif: components/configuracion/panels/whatsapp-panel-logic.ts:61,64,71 -->
3. Si tu número ya está en la app WhatsApp Business, tildá [[ui:Usar el número que ya tengo en la app WhatsApp Business]]: el número sigue funcionando en la app y los mensajes de tus pacientes los seguís respondiendo ahí. <!-- verif: components/configuracion/panels/whatsapp-panel-logic.ts:129,130 -->
4. Al terminar ves el número, la [[ui:Calidad]], el [[ui:Límite de Meta]] y las [[ui:Plantillas de mensajes]]: Meta revisa cada una y solo salen las aprobadas. <!-- verif: components/configuracion/panels/whatsapp-panel-logic.ts:91,93,94,96,97 -->
5. En [[ui:Avisos automáticos]] elegí qué sale: [[ui:Aviso de turno agendado]], [[ui:Recordatorio del día anterior]] y [[ui:Respuesta automática]]. <!-- verif: components/configuracion/panels/whatsapp-panel-logic.ts:105,106,108,110 -->
6. Para probar, escribí un celular en [[ui:Enviar un mensaje de prueba]] y tocá [[ui:Enviar prueba]]. <!-- verif: components/configuracion/panels/whatsapp-panel-logic.ts:112,115 -->

> info: El recordatorio sale a las 18 h del día anterior, con los botones «Confirmo» y «No puedo ir». En la agenda, el turno muestra el badge «Confirmó» y en la ficha del turno podés mandar [[ui:Enviar recordatorio por WhatsApp]] a mano. <!-- verif: components/configuracion/panels/whatsapp-panel-logic.ts:108,109; lib/whatsapp/copy.ts:125,142 -->

> info: Cada paciente acepta los avisos con la casilla [[ui:El paciente acepta recibir avisos de sus turnos por WhatsApp]] al darlo de alta, en el turnero o en su portal. Si respondió BAJA, la ficha dice «Se dio de baja por WhatsApp» y no recibe más avisos. <!-- verif: lib/whatsapp/copy.ts:131; components/patients/whatsapp-consent-field.tsx:195 -->

> info: Con [[ui:Avisos por WhatsApp activados por defecto]] (Titular o co-titular), la casilla del alta de un paciente nuevo aparece tildada con el texto a la vista, y el paciente la puede destildar. Para activarlo hay que aceptar la declaración. No cambia nada de los pacientes que ya tenías. <!-- verif: lib/whatsapp/copy.ts:179,181,182 -->

> info: Cada profesional puede conectar su propio número en [[lugar:mi-whatsapp]]. Si el consultorio no tiene un número activo, los avisos de sus turnos salen desde el del profesional. Si el consultorio sí lo tiene, el del profesional queda de respaldo. <!-- verif: components/configuracion/panels/whatsapp-panel-logic.ts:158; lib/whatsapp/copy.ts:207 -->

> ojo: Conectar y desconectar el número del consultorio lo hace solo el Titular. «Desconectar» cancela los mensajes que estaban en cola. <!-- verif: components/configuracion/panels/whatsapp-panel-logic.ts:65,117 -->

> info: Esta pestaña aparece solo cuando el consultorio tiene WhatsApp habilitado. Sin eso, no ves [[lugar:whatsapp]] ni [[lugar:mi-whatsapp]] y los pacientes no ven la tarjeta de avisos en el portal. <!-- verif: components/configuracion/controls.tsx:166 -->

> pedir: Si no ves la pestaña [[lugar:whatsapp]] y la necesitás, pedile al Titular que la abra. <!-- verif: components/configuracion/controls.tsx:166 -->

captura: turnero-y-sitio-avisos-por-whatsapp-1 — La pestaña WhatsApp antes de conectar, con «Conectar».
captura: turnero-y-sitio-avisos-por-whatsapp-2 — El número conectado con calidad, límite y plantillas.
captura: turnero-y-sitio-avisos-por-whatsapp-3 — «Avisos automáticos» y «Enviar un mensaje de prueba».
