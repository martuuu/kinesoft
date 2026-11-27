---
area: cobros
titulo: Cobros y caja
estado: relevado
---
# Cobros y caja

## cobrar-un-turno · Cobrar un turno en la caja
<!-- meta: roles=Titular,Profesional,Secretaría,Facturación; donde=app:agenda,app:caja; requiere=-; modulo=facturacion; vertical=-; buscar=cobrar,cobro,copago,efectivo,transferencia,tarjeta,registrar cobro,marcar pagado,deshacer cobro,por cobrar -->

Cuando el paciente paga en el consultorio, lo registrás en el turno con el medio de pago. Ese cobro entra a la Caja del día y queda en la facturación del paciente. Es lo mismo en la agenda, en Recepción y en la Sala de espera.

1. Abrí el turno desde [[ui:Agenda]]. En la fila [[ui:Copago]] ves «Por cobrar» y el monto. <!-- verif: components/agenda/booking-drawer/billing-rows.tsx:140,247 -->
2. Tocá [[ui:Cobrar]]. Se abre [[ui:Registrar cobro]] con el [[ui:Importe]]. Si el paciente pagó una seña por Mercado Pago, el importe es lo que falta. <!-- verif: components/agenda/booking-drawer/billing-rows.tsx:290; components/agenda/booking-drawer/collect-modal.tsx:169; components/agenda/booking-drawer/collect-form.tsx:264,273 -->
3. En [[ui:¿Cómo pagó?]] elegí el medio: Efectivo, Transferencia, Tarjeta, Billetera virtual, Mercado Pago u Otro. No viene ninguno elegido de antemano. <!-- verif: components/billing/payment-method-picker.tsx:48; lib/payment-method.ts:21-26 -->
4. Mirá la línea «Se imputa a…»: dice a qué profesional va la plata. <!-- verif: lib/booking-collect.ts:227 -->
5. Tocá [[ui:Marcar pagado]]. El turno pasa a «Pagado · Efectivo» (o el medio que elegiste). <!-- verif: components/agenda/booking-drawer/collect-form.tsx:204; lib/booking-collect.ts:155 -->

> info: Para corregir un cobro mal cargado, tocá [[ui:Deshacer cobro]] en la misma fila y confirmá «¿Deshacer el cobro?». El turno vuelve a quedar por cobrar y se borra el medio de pago. <!-- verif: components/agenda/booking-drawer/billing-rows.tsx:150; lib/booking-collect.ts:77 -->

> info: En Recepción y en la Sala de espera, el botón [[ui:Cobrar]] está en la misma fila del paciente. Abre el mismo [[ui:Registrar cobro]]. <!-- verif: components/agenda/reception/reception-row.tsx:239; components/sala/desk/desk-actions.tsx:281 -->

> ojo: Un turno pagado por Mercado Pago no se cambia a mano: dice «Este turno se pagó por Mercado Pago: el cobro no se cambia a mano». Si hace falta devolver la plata, mirá [[art:cobros/reintegros]]. <!-- verif: lib/booking-collect.ts:59 --> <!-- requiere: mercadoPago -->

> pedir: Un Profesional cobra solo sus propios turnos («Solo podés registrar el cobro de tus propios turnos»). Facturación, la Secretaría y el Titular cobran los de todos. <!-- verif: lib/booking-collect.ts:52; lib/capabilities.ts:246,258,261 -->

captura: cobros-cobrar-un-turno-1 — El drawer del turno con la fila Copago «Por cobrar» y el botón «Cobrar».
captura: cobros-cobrar-un-turno-2 — El modal «Registrar cobro» con el importe y los medios de pago.
captura: cobros-cobrar-un-turno-3 — La fila Copago con «Pagado · Efectivo» y «Deshacer cobro».
captura: cobros-cobrar-un-turno-4 — El botón «Cobrar» en la fila de Recepción.

## como-se-calcula-el-copago · Cómo se calcula el copago de un turno
<!-- meta: roles=Titular,Secretaría,Facturación; donde=obras-sociales; requiere=-; modulo=obrasSociales; vertical=-; buscar=copago,cuanto paga el paciente,obra social,particular,monto sugerido,precio del servicio,arancel,monto fijo -->

El copago es lo que paga el paciente por un turno. La app lo calcula sola con una escalera y siempre te muestra de dónde salió el monto, para que puedas cambiarlo en ese turno.

1. Cargá las obras sociales en [[lugar:obras-sociales]]. En cada una, [[ui:Copago (paciente, ARS)]] es lo que paga el paciente y [[ui:Monto fijo (prestadora, ARS)]] es lo que le reintegra la obra social al consultorio. <!-- verif: components/configuracion/panels/insurers-panel.tsx:400,411,163 -->
2. La fila [[ui:Particular]] (marcada «Por defecto») es la tarifa de quien no tiene cobertura. Cargale el copago: si queda en $ 0, el turnero no les cobra online a los particulares. <!-- verif: components/configuracion/panels/insurers-panel.tsx:210; components/configuracion/panels/online-payments-panel.tsx:133 -->
3. Cada servicio tiene su precio, y cada profesional puede tener el suyo: mirá [[art:cobros/precio-por-profesional]]. <!-- verif: components/configuracion/panels/practitioners/own-service-form.tsx:122 -->
4. Al dar un turno, mirá la línea «Monto sugerido según…»: dice si salió del copago de la obra social, del copago propio del paciente, de la tarifa particular, del precio del profesional o del precio del servicio. <!-- verif: components/agenda/booking-modal/billing-section.tsx:13-19,59 -->

> info: El orden, de lo que manda a lo último. Si el turno tiene un monto puesto a mano, manda ese. Con obra social: el copago propio del paciente, después el de la obra social, después el precio del profesional y al final el del servicio. Particular: el copago propio, después el precio del profesional, después la tarifa «Particular» y al final el precio del servicio. Un $ 0 es un valor válido en cualquier nivel: significa «no cobrar». <!-- verif: lib/copago.ts:11-19 -->

> ojo: Con obra social, el convenio manda sobre el precio del profesional: lo fija la obra social, no el kinesiólogo. El precio del profesional solo reemplaza al del servicio cuando la obra social no tiene copago cargado. <!-- verif: lib/copago.ts:73-76 -->

captura: cobros-como-se-calcula-el-copago-1 — La lista «Obras sociales y prepagas» con Copago y Monto fijo.
captura: cobros-como-se-calcula-el-copago-2 — El modal de turno con «Monto sugerido según copago de la obra social».

## precio-por-profesional · Ponerle un precio distinto a cada profesional
<!-- meta: roles=Titular; donde=profesionales,mi-agenda#servicios; requiere=-; modulo=-; vertical=-; buscar=precio por profesional,precio distinto,tarifa,precio del servicio,precio propio,tu precio,servicios y precios -->

Dos profesionales pueden atender el mismo servicio y cobrar distinto. El precio del consultorio es el de siempre; cada profesional puede poner el suyo, solo para sus pacientes particulares.

1. Abrí [[lugar:profesionales]], elegí al profesional y entrá en la pestaña [[ui:Servicios]]. Si sos profesional, está en [[lugar:mi-agenda#servicios]]. <!-- verif: components/configuracion/panels/practitioners/practitioner-panel-logic.ts:15; lib/path-hints.ts:267 -->
2. En la fila del servicio, escribí el monto en [[ui:Precio]] (o [[ui:Tu precio]] si es tu agenda). <!-- verif: components/configuracion/panels/practitioners/services-editor.tsx:608 -->
3. Tocá [[ui:Guardar]] en esa fila. <!-- verif: components/configuracion/panels/practitioners/services-editor.tsx:783 -->
4. Para volver al precio del consultorio, dejá el campo vacío y guardá. <!-- verif: components/configuracion/panels/practitioners/services-editor.tsx:614 -->

> info: El precio propio lo pagan los pacientes particulares. Con obra social se cobra el copago de la obra social. Si un servicio es solo de un profesional, su precio es el precio del servicio. <!-- verif: components/configuracion/panels/practitioners/services-editor.tsx:624; lib/copago.ts:73-76 -->

> info: Cada profesional decide si su precio se ve en el turnero: es el interruptor [[ui:Mostrar mi precio en el turnero]] de su agenda. <!-- verif: components/configuracion/panels/mi-agenda-logic.ts:128 -->

> pedir: Cada profesional puede cambiar sus propios servicios y precios. Si no ves la pestaña de otro profesional, pedile al Titular. <!-- verif: lib/nav.ts:175 -->

captura: cobros-precio-por-profesional-1 — La fila de un servicio con «Precio» y «Guardar».
captura: cobros-precio-por-profesional-2 — El mismo servicio con otro precio para otro profesional.

## la-caja-del-dia-y-del-mes · La caja del día y del mes
<!-- meta: roles=Titular,Profesional,Secretaría,Facturación; donde=app:caja; requiere=-; modulo=facturacion; vertical=-; buscar=caja,caja del dia,caja del mes,cobrado hoy,cuanto cobre,medios de pago,destina,recibe,neto -->

[[ui:Caja]] muestra lo cobrado por cada profesional en el día o en el mes, con lo que cada uno destina y recibe por el reparto. No es [[ui:Cobros]]: «Cobros» son los pagos online por Mercado Pago.

1. Abrí [[ui:Caja]] desde la barra de navegación. <!-- verif: lib/nav.ts:148 -->
2. Elegí [[ui:Día]] o [[ui:Mes]]. Con las flechas pasás al período anterior o al siguiente; [[ui:Hoy]] o [[ui:Este mes]] vuelven al actual. <!-- verif: components/caja/caja-view.tsx:119,122,151 -->
3. Para ir a un día o mes puntual, elegilo en el selector y tocá [[ui:Ver]]. <!-- verif: components/caja/caja-view.tsx:176 -->
4. Mirá la tabla: por profesional, lo cobrado en [[ui:Copagos]], [[ui:Online]] y [[ui:Obra social]], el [[ui:Total]], lo que [[ui:Destina]], lo que [[ui:Recibe]] y el [[ui:Neto]]. <!-- verif: components/caja/caja-view.tsx:305-307; lib/revenue-share-types.ts:36-40 -->
5. En la vista de un día, abajo ves [[ui:Por medio de pago]] y [[ui:Reparto vigente]]. <!-- verif: components/caja/caja-view.tsx:45,48 -->

> info: Cada cobro suma una sola vez: un cobro online entra a la Caja y también se ve en [[ui:Cobros]], pero no se cuenta doble. La obra social no tiene medio de pago, por eso no suma en «Por medio de pago». <!-- verif: components/caja/caja-view.tsx:46 --> <!-- requiere: mercadoPago -->

> pedir: La Secretaría ve solo «Cobrado hoy» (sin Mes ni obra social). El Profesional ve lo suyo y lo que recibe de otros. El Titular, el administrador y Facturación ven todo. <!-- verif: components/caja/caja-view.tsx:24,34-39 -->

captura: cobros-la-caja-del-dia-y-del-mes-1 — La Caja del día con la tabla por profesional.
captura: cobros-la-caja-del-dia-y-del-mes-2 — La Caja del mes con las flechas de período.
captura: cobros-la-caja-del-dia-y-del-mes-3 — Los paneles «Por medio de pago» y «Reparto vigente».

## reparto-entre-profesionales · Reparto entre profesionales
<!-- meta: roles=Titular,Facturación; donde=profesionales,app:caja; requiere=-; modulo=-; buscar=reparto,porcentaje,destinar,recibir,comision,repartir entre profesionales,destina,recibe -->

El reparto es el porcentaje de lo que cobra un profesional y destina a otro profesional del consultorio. Sirve para que la Caja muestre cuánto le queda a cada uno. No es el arancel de la obra social.

1. Abrí [[lugar:profesionales]], elegí al profesional que destina y entrá en [[ui:Reparto]]. <!-- verif: components/configuracion/panels/practitioners/practitioner-panel-logic.ts:26 -->
2. En [[ui:Porcentaje que destina]] escribí el porcentaje (de 0,01 a 100). <!-- verif: components/configuracion/panels/practitioners/revenue-share-editor.tsx:426; lib/revenue-share-types.ts:71 -->
3. En [[ui:Quién recibe]] elegí al profesional. <!-- verif: components/configuracion/panels/practitioners/revenue-share-editor.tsx:452 -->
4. En [[ui:Sobre qué cobros]] tildá Copagos cobrados en el consultorio, Cobros online u Obra social. Hace falta al menos uno. <!-- verif: components/configuracion/panels/practitioners/revenue-share-editor.tsx:483; lib/revenue-share-types.ts:29-33 -->
5. Tocá [[ui:Guardar desde ahora]] y confirmá. Lo ya cobrado no cambia. <!-- verif: components/configuracion/panels/practitioners/revenue-share-editor.tsx:536,341 -->

> info: Para terminarlo, tocá [[ui:Dejar de destinar]]. Abajo, en [[ui:Recibe de]], ves quién le destina un porcentaje a ese profesional. <!-- verif: components/configuracion/panels/practitioners/revenue-share-editor.tsx:530,543 -->

> ojo: El reparto no puede hacer un circuito: quien recibe no puede destinar a quien le destina. Si pasa, la app lo avisa y no guarda. <!-- verif: components/configuracion/panels/practitioners/revenue-share-editor.tsx:119-124 -->

> pedir: Lo configura el Titular (o quien tenga acceso a «Configuración»). Facturación ve el resultado en [[ui:Caja]]. <!-- verif: components/configuracion/panels/practitioners/practitioner-panel.tsx:197 -->

captura: cobros-reparto-entre-profesionales-1 — La pestaña Reparto de un profesional con el porcentaje.
captura: cobros-reparto-entre-profesionales-2 — La Caja con las columnas Destina y Recibe.
captura: cobros-reparto-entre-profesionales-3 — La confirmación «¿Guardar el reparto nuevo?».

## conectar-mercado-pago · Conectar Mercado Pago
<!-- meta: roles=Titular,Profesional; donde=cobros-online,mercado-pago; requiere=mercadoPago; modulo=-; vertical=-; buscar=conectar mercado pago,cuenta de mercado pago,mi mercado pago,mercado pago del consultorio,reconectar,desconectar,cobros online,vincular cuenta -->

Para cobrar online, la plata tiene que entrar a una cuenta de Mercado Pago. Hay dos: la de cada profesional ([[lugar:mercado-pago]]) y la del consultorio ([[lugar:cobros-online]]).

1. Si sos profesional, abrí [[lugar:mercado-pago]] y tocá [[ui:Conectar Mercado Pago]]. <!-- verif: components/configuracion/panels/my-mp-panel.tsx:279,309; lib/online-payments-copy.ts:235 -->
2. Si sos Titular y el consultorio cobra con una cuenta común, abrí [[lugar:cobros-online]] y en [[ui:Cuenta del consultorio]] tocá [[ui:Conectar Mercado Pago]]. Te va a pedir el código de la verificación en dos pasos. <!-- verif: lib/online-payments-copy.ts:240; components/configuracion/panels/clinic-mp-account-card.tsx:39,44 -->
3. En la ventana de Mercado Pago, iniciá sesión con la cuenta donde querés recibir la plata y autorizá el acceso. <!-- verif: components/configuracion/panels/clinic-mp-account-card.tsx:39 -->
4. Al volver, ves «Listo: tu Mercado Pago quedó conectado.» (o «Listo: conectamos el Mercado Pago del consultorio.») y el estado pasa a [[ui:Conectada]]. <!-- verif: components/configuracion/panels/my-mp-panel.tsx:50; components/configuracion/panels/clinic-mp-account-card.tsx:75; lib/online-payments-copy.ts:227 -->

> ojo: Si el estado dice «Necesita reconectarse», el acceso venció: tocá [[ui:Reconectar Mercado Pago]]. Hasta entonces el turnero reserva sin cobro online. <!-- verif: lib/online-payments-copy.ts:228,243-244; components/configuracion/panels/my-mp-panel.tsx:311 -->

> info: Para que la Secretaría y los administradores puedan mandar links de pago a tu cuenta, prendé [[ui:Permitir que la Secretaría y los administradores generen links de pago a mi cuenta]]. Con la cuenta del consultorio es el mismo interruptor, con otro texto. <!-- verif: lib/online-payments-copy.ts:242; components/configuracion/panels/clinic-mp-account-card.tsx:54 -->

> info: Para desconectar, tocá [[ui:Desconectar]]. Se anulan los links de pago activos y el turnero deja de cobrar online hasta que conectes otra. Lo ya pagado no cambia. <!-- verif: components/configuracion/panels/my-mp-panel.tsx:65-67; components/configuracion/panels/clinic-mp-account-card.tsx:46-49 -->

> pedir: La cuenta del consultorio la conecta solo el Titular. «Mi Mercado Pago» es de cada profesional: la Secretaría no tiene cuenta propia. <!-- verif: components/configuracion/panels/clinic-mp-account-card.tsx:38; components/configuracion/controls.tsx:147,169 -->

> info: Los cobros con Mercado Pago aparecen solo cuando el consultorio los tiene habilitados. Sin eso, no ves [[ui:Cobros]] en el menú ni las pestañas [[lugar:mercado-pago]] y [[lugar:cobros-online]]. <!-- verif: lib/nav.ts:156; components/configuracion/controls.tsx:147,169 -->

captura: cobros-conectar-mercado-pago-1 — La pestaña «Mi Mercado Pago» sin conectar.
captura: cobros-conectar-mercado-pago-2 — La tarjeta «Cuenta del consultorio» con «Conectar Mercado Pago».
captura: cobros-conectar-mercado-pago-3 — El estado «Conectada» con el interruptor de links de pago.
captura: cobros-conectar-mercado-pago-4 — El aviso «Necesita reconectarse».

## elegir-como-se-cobra-online · Elegir cómo se cobra online: apagado, opcional u obligatorio
<!-- meta: roles=Titular; donde=politica; requiere=mercadoPago; modulo=-; vertical=-; buscar=cobro online,seña online,obligatorio,opcional,apagado,pagar para reservar,cuanto se cobra,nota de cancelacion,pasarela -->

La seña online decide si el paciente paga al sacar turno en el turnero. Hay tres modos que se arman con dos interruptores. Se elige en [[lugar:politica]], tarjeta [[ui:Seña online]].

1. Abrí [[lugar:politica]] y buscá la tarjeta [[ui:Seña online]]. <!-- verif: components/configuracion/panels/online-payments-panel.tsx:139 -->
2. Para el modo apagado, dejá apagado [[ui:¿Cobrás el turno online?]]. El turnero reserva sin pago. <!-- verif: lib/online-payments-copy.ts:236 -->
3. Para el modo opcional, prendé [[ui:¿Cobrás el turno online?]] y dejá prendido [[ui:Permitir reservar sin pagar]]. El paciente elige pagar ahora o en el consultorio. <!-- verif: lib/online-payments-copy.ts:237; components/configuracion/panels/online-payments-panel.tsx:96 -->
4. Para el modo obligatorio, prendé [[ui:¿Cobrás el turno online?]] y apagá [[ui:Permitir reservar sin pagar]]. Confirmá «¿Cobrar el turno antes de reservarlo?» con [[ui:Sí, cobrar antes]]. El turno se confirma solo si el paciente paga. <!-- verif: components/configuracion/panels/online-payments-panel.tsx:117,120 -->
5. En [[ui:¿Cuánto se cobra online?]] elegí [[ui:El valor del turno]], [[ui:Una seña fija]] o [[ui:Un porcentaje del valor del turno]]. <!-- verif: lib/online-payments-copy.ts:238; components/configuracion/panels/online-payments-panel.tsx:97-100 -->
6. Si querés, escribí una [[ui:Nota de cancelación (opcional)]]: la ve el paciente antes de pagar. Tocá [[ui:Guardar cambios]]. <!-- verif: components/configuracion/panels/online-payments-panel.tsx:107,121 -->

> info: En el modo obligatorio, el paciente tiene 15 minutos para pagar; si no, el horario se libera. Mirá [[art:turnero-y-sitio/pago-obligatorio-15-minutos]]. <!-- verif: lib/public-wizard-state.ts:577 -->

> ojo: Un profesional sin Mercado Pago conectado reserva sin cobro online, salvo que prendas [[ui:Usar la cuenta del consultorio para los profesionales sin Mercado Pago]]. Con el turnero apagado no se cobra nada online. <!-- verif: components/configuracion/panels/online-payments-panel.tsx:111-113; lib/online-payments-copy.ts:239 -->

> info: Cada profesional puede tener su propia seña: está en su ficha, en [[ui:Cancelaciones y cobros]]. Lo que no personaliza sale del consultorio. <!-- verif: components/configuracion/panels/practitioners/practitioner-panel-logic.ts:19; components/configuracion/panels/online-payments-panel.tsx:131 -->

> pedir: Lo cambia el Titular. La Secretaría y Facturación no ven esta tarjeta. <!-- verif: components/configuracion/controls.tsx:168,56 -->

captura: cobros-elegir-como-se-cobra-online-1 — La tarjeta «Seña online» con los dos interruptores.
captura: cobros-elegir-como-se-cobra-online-2 — La confirmación «¿Cobrar el turno antes de reservarlo?».
captura: cobros-elegir-como-se-cobra-online-3 — «¿Cuánto se cobra online?» con la vista previa.

## cobrar-una-sena-con-mercado-pago · Mandar un link de pago de Mercado Pago
<!-- meta: roles=Titular,Profesional,Secretaría; donde=app:agenda,app:cobros; requiere=mercadoPago; modulo=-; vertical=-; buscar=link de pago,seña,mandar link,cobrar seña,mercado pago,generar link,copiar link,whatsapp,vence -->

Además de la seña automática del turnero, podés generar un link de pago desde un turno y mandárselo al paciente por WhatsApp o por mail. El paciente paga con Mercado Pago y el cobro queda en el turno.

1. Abrí el turno en [[ui:Agenda]]. En la fila [[ui:Online]] tocá [[ui:Generar link de pago]]. <!-- verif: components/payments/booking-money-section.tsx:187,253; lib/online-payments-copy.ts:146 -->
2. En [[ui:¿Cuánto?]] elegí [[ui:El total]], [[ui:Lo que falta]] u [[ui:Otro monto]] (queda como seña y tiene que ser menor que lo que falta). <!-- verif: lib/payment-link-form.ts:34-37 -->
3. Revisá [[ui:Concepto]] (sin datos clínicos: lo ven el paciente y Mercado Pago) y [[ui:Vence en]] (por defecto, 7 días). <!-- verif: lib/payment-link-form.ts:45,47; lib/online-payments-copy.ts:175 -->
4. Mirá [[ui:Se acredita en]]: la cuenta de Mercado Pago del profesional o la del consultorio. <!-- verif: lib/payment-link-form.ts:43 -->
5. Tocá [[ui:Generar link de pago]]. En «Link listo» podés [[ui:Copiar]], mandarlo por [[ui:WhatsApp]] o por email. <!-- verif: lib/payment-link-form.ts:50; lib/online-payments-copy.ts:149,150,152 -->
6. Cuando el paciente paga, el turno dice «Pagado por Mercado Pago» y el pago aparece en [[ui:Cobros]]. <!-- verif: lib/online-payments-copy.ts:143; lib/cobros-view.ts:361 -->

> info: El paciente abre el link, ve «<consultorio> te mandó un link para pagar con Mercado Pago» y toca [[ui:Pagar con Mercado Pago]]. Al terminar ve «¡Pago recibido!» y puede guardar el comprobante. <!-- verif: components/payments/pay-link-view.tsx:47,53,78 -->

> info: Para anular un link, tocá [[ui:Anular]] y confirmá. Si el paciente tiene el link, ya no va a poder pagar. Hay un solo link de pago vivo por turno: para generar otro, anulá el anterior. <!-- verif: lib/online-payments-copy.ts:151,165; components/payments/booking-money-section.tsx:119-121 -->

> ojo: Si ves «<profesional> no autorizó links de pago a su Mercado Pago», esa persona tiene que prender el permiso en [[lugar:mercado-pago]]. Si ves «no tiene Mercado Pago conectado», mirá [[art:cobros/conectar-mercado-pago]]. <!-- verif: lib/online-payments-copy.ts:165,166 -->

> pedir: Generan links el Titular, la Secretaría y Facturación, y cada Profesional para lo suyo. La Secretaría y los administradores solo pueden mandar links a la cuenta de un profesional si esa persona prendió el permiso en su Mercado Pago. <!-- verif: lib/capabilities.ts:246,258,261; lib/online-payments-copy.ts:242 -->

captura: cobros-cobrar-una-sena-con-mercado-pago-1 — La fila «Online» del turno con «Generar link de pago».
captura: cobros-cobrar-una-sena-con-mercado-pago-2 — El drawer «Generar link de pago» con «¿Cuánto?» y «Vence en».
captura: cobros-cobrar-una-sena-con-mercado-pago-3 — El paso «Link listo» con Copiar, WhatsApp y mail.
captura: cobros-cobrar-una-sena-con-mercado-pago-4 — La página del link con «Pagar con Mercado Pago».

## ver-los-cobros-online · Ver los cobros online
<!-- meta: roles=Titular,Profesional,Secretaría,Facturación; donde=app:cobros; requiere=mercadoPago; modulo=-; vertical=-; buscar=cobros,cobros online,comprobante,filtrar cobros,pagos de mercado pago,estado del pago,anular link,reenviar link,imputar -->

[[ui:Cobros]] lista los pagos por Mercado Pago del turnero y de los links de pago. Sirve para saber quién pagó, ver el comprobante y resolver un pago raro.

1. Abrí [[ui:Cobros]] desde la barra de navegación. <!-- verif: lib/nav.ts:156 -->
2. Arriba ves [[ui:Cobrado]] y [[ui:Por cobrar]] del período. Filtrá por [[ui:Tipo]] (Turnero o Link de pago), [[ui:Estado]], [[ui:Período]] y [[ui:Profesional]]. <!-- verif: lib/cobros-view.ts:363,364,367-370; lib/online-payments-copy.ts:61,62 -->
3. Cada pago tiene su estado: Pendiente de pago, En proceso, Pagado, Reintegrado, Vencido o Anulado. <!-- verif: lib/online-payments-copy.ts:46-51 -->
4. Tocá [[ui:Comprobante]] para ver el pago con el medio, las cuotas y en qué cuenta se acreditó. <!-- verif: lib/cobros-view.ts:388; lib/online-payments-copy.ts:116-126 -->
5. En un link todavía vivo podés [[ui:Copiar]], [[ui:Reenviar]] o [[ui:Anular]]. <!-- verif: lib/cobros-view.ts:389-391 -->
6. Si pasa algo raro con un pago, usá [[ui:Imputar a un turno]] o [[ui:Reintegrar]] (mirá [[art:cobros/reintegros]]). <!-- verif: lib/online-payments-copy.ts:298,336 -->

> info: [[ui:Cobros]] no es [[ui:Caja]]. «Caja» es todo lo cobrado en el día o el mes, por profesional. «Cobros» son solo los pagos por Mercado Pago. Un pago online aparece en las dos, y en la caja se cuenta una sola vez. <!-- verif: lib/cobros-view.ts:362 -->

> info: [[ui:Imputar a un turno]] sirve cuando el paciente pagó pero el turno no quedó (llegó fuera de término, el horario se bloqueó o el turno está cancelado). Pasa el pago a otro turno impago del mismo paciente y el mismo profesional. No se puede deshacer. <!-- verif: lib/online-payments-copy.ts:298-318 -->

> pedir: [[ui:Cobros]] está en el menú de quien cobra todo (Titular, Secretaría, Facturación). Un Profesional entra por el link o desde el turno y ve solo lo suyo. <!-- verif: lib/nav.ts:138-141 -->

captura: cobros-ver-los-cobros-online-1 — La pantalla Cobros con el resumen y los filtros.
captura: cobros-ver-los-cobros-online-2 — El comprobante de un pago.
captura: cobros-ver-los-cobros-online-3 — La fila de un link con Copiar, Reenviar y Anular.

## reintegros · Reintegrar un pago de Mercado Pago
<!-- meta: roles=Titular,Profesional; donde=app:cobros; requiere=mercadoPago; modulo=-; vertical=-; buscar=reintegro,devolver plata,devolver pago,devolver seña,reintegrar,pago duplicado,mercado pago devuelve -->

Un reintegro le devuelve al paciente el pago entero, por el mismo medio con el que pagó. Se hace desde [[ui:Cobros]] y siempre es total.

1. Abrí [[ui:Cobros]] y buscá el pago. <!-- verif: lib/nav.ts:156 -->
2. Tocá [[ui:Reintegrar]]. <!-- verif: lib/online-payments-copy.ts:336 -->
3. Leé la confirmación: «Mercado Pago le devuelve el pago entero al paciente. No se puede deshacer.» Si el pago cubría un turno, te avisa que ese turno vuelve a quedar por cobrar. <!-- verif: lib/online-payments-copy.ts:337-340 -->
4. Confirmá con [[ui:Reintegrar]]. Ves «Reintegro hecho» o «Pedimos el reintegro: Mercado Pago lo confirma en unos minutos.». El pago pasa a «Reintegrado». <!-- verif: lib/online-payments-copy.ts:341,342,49 -->

> ojo: Un pago de un plan que ya cubrió sesiones realizadas o cobradas no se reintegra entero. El reintegro parcial todavía no está disponible. <!-- verif: lib/online-payments-copy.ts:352 -->

> ojo: El reintegro lo hace el dueño de la cuenta de Mercado Pago donde entró la plata: el profesional, desde [[ui:Cobros]] o desde su Mercado Pago, o el Titular con la verificación en dos pasos si es la cuenta del consultorio. Si la cuenta está desconectada, se reintegra desde Mercado Pago. <!-- verif: lib/online-payments-copy.ts:344-348 -->

> info: Cuando un paciente cancela a tiempo un turno con seña, el reintegro sale solo. Si el automático falla, el portal le dice «El consultorio te va a devolver la seña» y lo hacés vos desde acá. Mercado Pago puede tardar unos días hábiles en mostrarlo. <!-- verif: lib/portal-self-service-copy.ts:63,192 -->

> info: Vocabulario: usamos «reintegro» y «seña». «Link de pago» es el link que genera la app. Mirá [[art:cobros/cobrar-una-sena-con-mercado-pago]].

captura: cobros-reintegros-1 — La fila de un pago con el botón «Reintegrar».
captura: cobros-reintegros-2 — La confirmación «¿Reintegrar $...?».

## configurar-el-cargo-por-ausencia · Configurar el cargo por ausencia
<!-- meta: roles=Titular; donde=politica; requiere=-; modulo=-; vertical=-; buscar=cargo por ausencia,multa,ausente,cancelacion tardia,no vino,cobrar ausencia,perdonar cargo,cargo por cancelar tarde -->

Un cargo que se le cobra al paciente si no viene o si cancela tarde. Quien marca el turno decide en el momento si se cobra. Se configura en [[lugar:politica]].

1. Abrí [[lugar:politica]] y buscá la tarjeta [[ui:Cargo por ausencia]]. <!-- verif: components/configuracion/panels/mi-agenda-logic.ts:614 -->
2. Prendé [[ui:Cobrar un cargo por ausencia]]. <!-- verif: components/configuracion/panels/mi-agenda-logic.ts:621 -->
3. Elegí cuándo: [[ui:Si no viene (Ausente)]], [[ui:Si cancela tarde]] o las dos. Para cobrar por cancelación tardía tiene que haber un plazo para cancelar desde la app (mirá [[art:portal/plazos-para-cancelar-y-cambiar]]). <!-- verif: components/configuracion/panels/mi-agenda-logic.ts:622-624 -->
4. Elegí el monto: [[ui:Monto fijo]] o [[ui:Porcentaje del precio de la sesión]]. <!-- verif: components/configuracion/panels/mi-agenda-logic.ts:626,627 -->
5. Si querés que el paciente pueda pagarlo online, dejá prendido [[ui:Mandar un link de pago de Mercado Pago]]. Si no paga, queda por cobrar en Recepción. <!-- verif: components/configuracion/panels/mi-agenda-logic.ts:628,629 --> <!-- requiere: mercadoPago -->
6. Tocá [[ui:Guardar cargo]]. <!-- verif: components/configuracion/panels/mi-agenda-logic.ts:634 -->

> info: Cuando alguien marca [[ui:Ausente]] o cancela tarde, la app pregunta «¿Cobrar cargo por ausencia de $...?». Con [[ui:Cobrar]] se crea el cargo (queda como deuda del paciente: «Debe $...» en Recepción y en la Sala); con [[ui:No cobrar]] no se cobra nada. <!-- verif: components/agenda/booking-drawer/status-actions.tsx:342; lib/booking-fees-types.ts:250,279,280,288 -->

> info: En el turno ausente o cancelado podés [[ui:Cobrar]] (con medio de pago), [[ui:Perdonar]], [[ui:Anular cobro]], [[ui:Reenviar link]] o [[ui:Generar cargo]] (hasta 30 días después). Si el paciente había pagado una seña, se descuenta y se cobra solo la diferencia. <!-- verif: components/agenda/booking-drawer/fee-section.tsx:8-14; lib/booking-fees-types.ts:299-302; components/configuracion/panels/mi-agenda-logic.ts:630 -->

> info: Los cambios valen para los turnos que se den desde ahora. Cada profesional puede tener su propio cargo en su ficha, en [[ui:Cancelaciones y cobros]]. Un cargo pagado por Mercado Pago se reintegra desde [[ui:Cobros]]. <!-- verif: components/configuracion/panels/mi-agenda-logic.ts:617; lib/booking-fees-types.ts:319 --> <!-- requiere: mercadoPago -->

> pedir: Perdonar o generar un cargo lo hace el profesional del turno o el Titular. La Secretaría y Facturación cobran el cargo pero no lo perdonan. <!-- verif: lib/booking-fees-types.ts:309 -->

captura: cobros-configurar-el-cargo-por-ausencia-1 — La tarjeta «Cargo por ausencia» con los dos disparadores.
captura: cobros-configurar-el-cargo-por-ausencia-2 — La pregunta «¿Cobrar cargo por ausencia de $…?».
captura: cobros-configurar-el-cargo-por-ausencia-3 — La sección «Cargo por ausencia» del turno con Cobrar y Perdonar.

## configurar-sena-y-multa-del-plan · Configurar la seña y la multa de los planes
<!-- meta: roles=Titular,Profesional; donde=politica,mi-agenda; requiere=-; modulo=planes; vertical=kine; buscar=seña del plan,multa del plan,regla del plan,cargo por ausencia plan,seña al empezar,pagar plan -->

La regla del plan es una seña que se pide una sola vez, al empezar el plan, y un cargo si falta o cancela tarde una sesión del plan. Es distinta de la seña por turno. Cada plan se queda con la regla vigente el día que se crea.

1. Abrí [[lugar:politica]] y buscá [[ui:Planes: seña y multa]]. Si sos profesional, está en tu [[lugar:mi-agenda]]. <!-- verif: components/configuracion/panels/plan-policy-logic.ts:40; components/configuracion/panels/online-payments-panel.tsx:140 -->
2. En [[ui:Seña del plan]] elegí [[ui:Sin seña]], [[ui:Monto fijo]] o [[ui:Porcentaje del total del plan]]. <!-- verif: components/configuracion/panels/plan-policy-logic.ts:49-52 -->
3. En [[ui:Cargo por ausencia en los planes]] elegí [[ui:Sin cargo]], [[ui:Monto fijo]] o [[ui:Porcentaje del precio de la sesión]], y [[ui:Cuándo se cobra]]. <!-- verif: components/configuracion/panels/plan-policy-logic.ts:55-59 -->
4. Dejá prendido [[ui:Cobrar por Mercado Pago]] si querés que el paciente pague la seña y los cargos desde el portal o con un link. <!-- verif: components/configuracion/panels/plan-policy-logic.ts:65 --> <!-- requiere: mercadoPago -->
5. Tocá [[ui:Guardar seña y multa]]. <!-- verif: components/configuracion/panels/plan-policy-logic.ts:75 -->

> info: Los cambios valen para los planes nuevos; los planes que ya existen siguen con la regla que tenían. Con Mercado Pago, un profesional sin cuenta conectada que no use la del consultorio hace que sus pacientes vean «Se paga en el consultorio». <!-- verif: components/configuracion/panels/plan-policy-logic.ts:43,67-70 -->

> info: Para cobrar la seña de un plan a mano, abrí el plan y tocá [[ui:Cobrar]] en «Cobrar la seña del plan». También podés [[ui:Anular cobro]] o [[ui:Perdonar seña]]. Lo pagado cubre las sesiones del plan en orden de fecha, de cualquier profesional. Mirá [[art:planes-y-ejercicios/sena-y-cargo-de-un-plan]]. <!-- verif: components/planes/plan-payments-panel.tsx:118-136 -->

> ojo: Un plan sin precio no lleva seña. La seña no frena agendar ni atender. <!-- verif: components/configuracion/panels/plan-policy-logic.ts:53 -->

captura: cobros-configurar-sena-y-multa-del-plan-1 — La tarjeta «Planes: seña y multa».
captura: cobros-configurar-sena-y-multa-del-plan-2 — El panel de pagos de un plan con «Cobrar la seña del plan».

## por-cobrar-obra-social · Por cobrar: lo que debe la obra social
<!-- meta: roles=Titular,Facturación; donde=paciente:facturacion,app:reportes; requiere=-; modulo=obrasSociales; vertical=-; buscar=obra social,por cobrar,a cargo de la os,confirmar pago de la obra social,liquidar,pendiente de cobro,cobrar al paciente,reintegro de la os -->

Con una obra social, el turno tiene dos partes: el copago que paga el paciente y el monto fijo que le reintegra la obra social al consultorio. La app te ayuda a no perder de vista lo que la obra social todavía no pagó.

1. Para pasar un turno a la obra social, abrí el turno, tocá [[ui:Cobrar]] y elegí [[ui:Obra social]] en «¿No lo paga el paciente?». Confirmá con [[ui:Pasar a la obra social]]. <!-- verif: components/agenda/booking-drawer/collect-form.tsx:282; lib/booking-insurer-defer-logic.ts:257,259 -->
2. El turno queda en «Lo cubre la obra social» y la parte de la obra social queda pendiente en [[lugar:paciente:facturacion]]. <!-- verif: lib/booking-insurer-defer-logic.ts:261,265; components/patients/profile/tabs-bar.tsx:87 -->
3. Cuando la obra social pague, tocá [[ui:Confirmar pago de la obra social]] y escribí [[ui:¿Cuánto pagó la obra social?]]. Confirmá con [[ui:Confirmar]]. <!-- verif: components/agenda/booking-drawer/billing-rows.tsx:59; lib/booking-insurer-paid-logic.ts:230,231,248 -->
4. Si la obra social pagó menos, tildá [[ui:Cobrar la diferencia al paciente]] o cobrala por fuera. Si el paciente en realidad debía pagar, tocá [[ui:Cobrar al paciente]]. <!-- verif: lib/booking-insurer-paid-logic.ts:246,247; lib/booking-insurer-defer-logic.ts:264 -->
5. Para ver lo que falta de todas, abrí [[ui:Reportes]] y mirá el bloque [[ui:Por cobrar y obras sociales]]: «Copagos pendientes» y «Obras sociales sin liquidar». <!-- verif: lib/reports/report-types.ts:142; components/reportes/report-blocks.tsx:862,876 -->

> info: En [[lugar:paciente:facturacion]], la columna [[ui:OS (prestadora)]] muestra el monto de la obra social y la columna [[ui:Copago (paciente)]] lo del paciente. Tocá [[ui:Cobrar]] cuando paga el paciente y [[ui:Confirmar]] cuando paga la obra social. El resumen dice «Pendiente de cobro» y «OS percibido». <!-- verif: components/patients/profile/views/facturacion-view.tsx:874,875,963,973,987 -->

> pedir: Confirmar un pago de la obra social lo hace Facturación o el Titular. La Secretaría y el Profesional ven el estado, pero no confirman. <!-- verif: lib/booking-collect.ts:57; lib/capabilities.ts:478-482 -->

captura: cobros-por-cobrar-obra-social-1 — El modal de cobro con la opción «Obra social».
captura: cobros-por-cobrar-obra-social-2 — La Facturación del paciente con las columnas OS y Copago.
captura: cobros-por-cobrar-obra-social-3 — El modal «Confirmar pago de la obra social».

## reportes · Reportes: qué muestra cada uno
<!-- meta: roles=Titular,Profesional,Secretaría,Facturación; donde=app:reportes; requiere=-; modulo=reportes; vertical=-; buscar=reportes,informe,excel,descargar,ingresos,ausentismo,pacientes nuevos,por cobrar,periodo,mes,trimestre,año -->

[[ui:Reportes]] resume el consultorio en cuatro bloques y se puede bajar a Excel. Lo que ves depende de tu rol.

1. Abrí [[ui:Reportes]] desde la barra de navegación. <!-- verif: lib/nav.ts:164 -->
2. Elegí el período: [[ui:Mes]], [[ui:Trimestre]], [[ui:Año]] o [[ui:Rango]]. Con [[ui:Profesional]] y [[ui:Ver]] filtrás por uno. <!-- verif: components/reportes/report-view-logic.ts:58-61,44 -->
3. Mirá los bloques: [[ui:Ingresos y caja]], [[ui:Turnos y ausentismo]], [[ui:Pacientes]] y [[ui:Por cobrar y obras sociales]]. <!-- verif: lib/reports/report-types.ts:139-143 -->
4. Cada número se compara con el período anterior. Para llevarte todo, tocá [[ui:Descargar Excel]]: un archivo con una hoja por bloque y con el período y los filtros que estás viendo. <!-- verif: components/reportes/report-view-logic.ts:37,38 -->

> info: «Por cobrar» es al día de hoy: no depende del período elegido. «Ingresos y caja» incluye cobrado por mes o día, por medio de pago y reparto, y los cargos por ausencia pendientes. <!-- verif: components/reportes/report-view-logic.ts:53; components/reportes/report-blocks.tsx:335,343,366,393 -->

> pedir: La Secretaría ve cantidades, no montos («Tu rol ve cantidades, no montos»). El Profesional ve [[ui:Tus números]] (lo que cobró y lo que le deben) y, abajo, el consultorio sin montos ni datos de colegas. El Titular y Facturación ven todo. <!-- verif: components/reportes/report-view-logic.ts:34,35,39,41,54 -->

captura: cobros-reportes-1 — La pantalla Reportes con el período y los cuatro bloques.
captura: cobros-reportes-2 — El bloque «Ingresos y caja» con los medios de pago.
captura: cobros-reportes-3 — El botón «Descargar Excel».
captura: cobros-reportes-4 — Reportes de un Profesional con «Tus números».

## pagar-la-suscripcion · Pagar la suscripción de Consultorio Online
<!-- meta: roles=Titular; donde=facturacion; requiere=suscripcion,suscripcionMp; modulo=-; vertical=-; buscar=suscripcion,pagar el plan,debito automatico,transferencia,informar pago,mercado pago cada mes,facturacion,cargo,comprobante,pagar consultorio online -->

La suscripción es lo que el consultorio le paga a Consultorio Online por su plan. Se ve y se paga en [[lugar:facturacion]]. No es [[ui:Caja]] ni [[ui:Cobros]]: eso es lo que le cobrás a tus pacientes.

1. Abrí [[lugar:facturacion]]. Ves el saldo, el [[ui:Próximo cargo]] y los [[ui:Cargos]] con su estado. <!-- verif: components/configuracion/panels/billing-panel.tsx:160,196,234 -->
2. En [[ui:Cómo pagás]] elegí una forma: [[ui:Débito automático con Mercado Pago]] (se debita el 4 de cada mes), [[ui:Mercado Pago cada mes]] (te avisamos el 4 y pagás hasta el 9) o [[ui:Transferencia]]. <!-- verif: lib/saas-billing-view.ts:361-365 -->
3. Para el débito, escribí [[ui:Email de tu cuenta de Mercado Pago]] y tocá [[ui:Continuar en Mercado Pago]]. Cargás la tarjeta en Mercado Pago, no en la app. Al volver, ves «Listo: el débito automático quedó activo.». <!-- verif: lib/saas-billing-view.ts:368,377,379,381; components/configuracion/panels/billing-subscription-section.tsx:542,548 --> <!-- requiere: suscripcionMp -->
4. Para pagar un cargo con Mercado Pago, tocá [[ui:Pagar con Mercado Pago]] en ese cargo. <!-- verif: lib/saas-billing-view.ts:374 --> <!-- requiere: suscripcionMp -->
5. Para pagar por transferencia, mirá «Transferí a:» y después tocá [[ui:Informar pago]]. Elegí el [[ui:Cargo que pagás]], el [[ui:Monto]], la [[ui:Fecha del pago]] y el [[ui:Medio de pago]], adjuntá el comprobante (PDF, JPG, PNG o WEBP) y tocá [[ui:Enviar]]. <!-- verif: components/configuracion/panels/billing-panel.tsx:178,215; components/configuracion/panels/receipt-upload-drawer.tsx:201,220,232,243,257,295,315 -->
6. Revisamos el comprobante y te avisamos por mail. Hasta entonces figura en «Comprobantes en revisión». <!-- verif: components/configuracion/panels/receipt-upload-drawer.tsx:185; components/configuracion/panels/billing-panel.tsx:202 -->

> info: Hoy no se cobra la suscripción desde la app: la pantalla dice «Todavía no estamos cobrando desde la app.» y podés usar Consultorio Online como siempre. Estas opciones aparecen cuando el cobro se prenda. <!-- verif: components/configuracion/panels/billing-panel.tsx:54 -->

> info: [[ui:Cómo pagás]] y el débito automático aparecen solo cuando el cobro con Mercado Pago está prendido. Con el cobro por transferencia, la única forma de pagar es [[ui:Informar pago]]. <!-- verif: lib/saas-billing-view.ts:391-402 -->

> ojo: Si el débito falla, ves «No pudimos debitar $…» con la fecha límite: pagá el cargo con [[ui:Pagar con Mercado Pago]] antes para no perder el acceso. Para cambiar la tarjeta, [[ui:Cambiar tarjeta]]; para dejar el débito, [[ui:Dejar de usar el débito]]. <!-- verif: lib/saas-billing-view.ts:437,370,371 --> <!-- requiere: suscripcionMp -->

> pedir: Lo ve el Titular principal o quien tenga «Planes y pagos». El co-titular no ve esta pantalla: pedile al Titular. <!-- verif: components/configuracion/controls.tsx:175,176 -->

captura: cobros-pagar-la-suscripcion-1 — La pestaña Facturación con el próximo cargo y los cargos.
captura: cobros-pagar-la-suscripcion-2 — «Cómo pagás» con las tres formas.
captura: cobros-pagar-la-suscripcion-3 — El drawer «Débito automático con Mercado Pago».
captura: cobros-pagar-la-suscripcion-4 — El drawer «Informar pago» con el comprobante.

## cambiar-de-plan-y-dar-de-baja · Cambiar de plan o dar de baja la suscripción
<!-- meta: roles=Titular; donde=plan,facturacion; requiere=-; modulo=-; vertical=-; buscar=cambiar de plan,subir de plan,bajar de plan,dar de baja,baja de la suscripcion,reactivar,deshacer baja,plan y uso,cupos,usuarios del plan -->

El plan de Consultorio Online define cuántos usuarios y qué funciones tiene el consultorio. Cambiarlo se hace en [[lugar:plan]]; la baja, en [[lugar:facturacion]]. «Plan» acá es el de la suscripción, no un plan de tratamiento ni el de una obra social.

1. Abrí [[lugar:plan]]. Ves el plan, el estado, los [[ui:Usuarios del plan]] y lo que incluye. <!-- verif: components/configuracion/panels/plan-usage-panel.tsx:151,199 -->
2. Tocá [[ui:Cambiar de plan]] y elegí el plan nuevo. <!-- verif: components/configuracion/panels/plan-usage-panel.tsx:162; components/configuracion/panels/plan-change-drawer.tsx:272 -->
3. Si el plan nuevo tiene menos cupos, elegí exactamente quiénes pierden el acceso: el Titular no puede perderlo y vos tampoco te lo podés sacar. <!-- verif: lib/saas-billing-view.ts:160; components/configuracion/panels/plan-change-drawer.tsx:541-544 -->
4. Tocá [[ui:Pasar a]] y el plan, o [[ui:Programar el cambio a]] si rige desde el próximo cargo. Confirmá con [[ui:Cambiar de plan]]. <!-- verif: components/configuracion/panels/plan-change-drawer.tsx:347,224 -->
5. Para dar de baja, abrí [[lugar:facturacion]], tocá [[ui:Dar de baja la suscripción]] y confirmá «¿Dar de baja la suscripción?». Tenés acceso completo hasta la fecha que te muestra; después el consultorio queda en solo lectura. <!-- verif: lib/saas-billing-view.ts:382,383; lib/saas-billing-view.ts:531-534 --> <!-- requiere: suscripcion -->

> info: Si te arrepentís antes de esa fecha, tocá [[ui:Deshacer baja]]. Ya dada de baja, [[ui:Reactivar suscripción]]. Una bajada de plan programada se puede [[ui:Anular el cambio de plan]]. <!-- verif: lib/saas-billing-view.ts:384,385,387 --> <!-- requiere: suscripcion -->

> ojo: En modo solo lectura se puede ver todo, pero no cargar ni modificar turnos ni pacientes. Igual podés cambiar de plan e informar pagos. <!-- verif: lib/saas-billing-view.ts:95 -->

> info: [[ui:Cambiar de plan]] está siempre. La baja y la reactivación aparecen cuando el cobro de la suscripción está prendido; hasta entonces, «Todavía no estamos cobrando desde la app.». No escribimos precios acá: el valor del plan está en [[lugar:plan]]. <!-- verif: components/configuracion/panels/billing-panel.tsx:54; components/configuracion/panels/billing-subscription-section.tsx:69 -->

> pedir: El co-titular no ve [[lugar:plan]] ni [[lugar:facturacion]]. Lo hace el Titular principal o quien tenga «Planes y pagos». Mirá también [[art:cuenta/plan-uso-y-suscripcion]]. <!-- verif: components/configuracion/controls.tsx:175,176 -->

captura: cobros-cambiar-de-plan-y-dar-de-baja-1 — «Plan y uso» con el botón «Cambiar de plan».
captura: cobros-cambiar-de-plan-y-dar-de-baja-2 — El drawer «Cambiar de plan» con la selección de quiénes pierden el acceso.
captura: cobros-cambiar-de-plan-y-dar-de-baja-3 — «Dar de baja la suscripción» con su confirmación.
