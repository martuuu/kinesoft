---
area: portal
titulo: Portal del paciente
estado: relevado
---
# Portal del paciente

## invitar-a-un-paciente · Invitar a un paciente al portal
<!-- meta: roles=Titular,Profesional; donde=paciente:resumen; requiere=-; modulo=-; vertical=-; buscar=invitar,portal,enviar al portal,vincular,paciente nuevo,reenviar invitacion,mail del paciente -->

La invitación le manda al paciente un mail con un link para vincular su cuenta del portal con su ficha en tu consultorio. Sin invitación (o sin el turnero), el paciente no ve sus turnos en el portal.

1. Abrí el perfil del paciente desde [[lugar:app:pacientes]]. <!-- verif: lib/nav.ts:98 -->
2. Revisá que tenga email cargado. Sin email, el botón está apagado y dice «Cargá un email primero»: tocá [[ui:Editar]] y completalo. <!-- verif: components/patients/profile/hero.tsx:619,636 -->
3. Tocá [[ui:Enviar al portal]]. Si el paciente ya vinculó su cuenta, el botón dice [[ui:Reenviar portal]]. <!-- verif: components/patients/profile/hero.tsx:622 -->
4. Mirá el aviso que aparece debajo: «✓ Email enviado al paciente.» quiere decir que el mail salió. <!-- verif: components/patients/profile/hero.tsx:803 -->
5. Si el mail no salió, el aviso te muestra el link del portal con el botón [[ui:Copiar]]: pasáselo vos por WhatsApp. <!-- verif: components/patients/profile/hero.tsx:863,804-808 -->

> info: El link de la invitación vale 7 días y pide que el paciente entre con el mismo email al que se mandó. Si venció, mandás otra con el mismo botón. <!-- verif: lib/portal-vincular-copy.ts:9; app/(portal)/portal/vincular/page.tsx:247 -->

> ojo: No se puede invitar un email que es de alguien del equipo del consultorio: el portal de pacientes es para otro email. <!-- verif: lib/patients.ts:1622 -->

> pedir: Invitar al portal pide acceso completo al paciente. Si ves «No tenés acceso completo a este paciente: solo podés verlo», pedile al Titular o al profesional del paciente que lo invite. La Secretaría no ve el botón en su vista de datos del paciente. <!-- verif: lib/patients.ts:1608; components/patients/contact-actions.tsx:195 -->

captura: portal-invitar-a-un-paciente-1 — El perfil de un paciente con el botón «Enviar al portal».
captura: portal-invitar-a-un-paciente-2 — El aviso «Email enviado al paciente» debajo de los botones.
captura: portal-invitar-a-un-paciente-3 — El aviso con el link del portal y el botón «Copiar» cuando el mail no salió.

## que-ve-el-paciente-en-el-portal · Qué ve el paciente en el portal
<!-- meta: roles=Titular,Profesional,Secretaría; donde=portal:inicio; requiere=-; modulo=-; vertical=-; buscar=portal,que ve el paciente,pestañas,tratamiento,documentos,pagos,mis datos,hub -->

El portal tiene dos niveles. Primero entra a un inicio general con todos sus consultorios; después entra a un consultorio y ve solo lo de ese consultorio, con su marca. Sirve para contestarle a un paciente «dónde lo veo».

1. Al entrar, el paciente ve el inicio general, con las pestañas [[ui:Inicio]], [[ui:Consultorios]] y [[ui:Mi cuenta]]. En [[ui:Inicio]] están sus próximos turnos de todos los consultorios y la tarjeta [[ui:Instalá la app]]. <!-- verif: lib/portal-nav.ts:171-173; app/(portal)/portal/(hub)/page.tsx:71,89 -->
2. Al entrar a un consultorio ve cinco pestañas: [[ui:Inicio]], [[ui:Turnos]], [[ui:Tratamiento]] (o [[ui:Documentos]]), [[ui:Pagos]] y [[ui:Mis datos]]. <!-- verif: lib/portal-nav.ts:151-160 -->
3. En [[ui:Turnos]] ve [[ui:Próximos]] y [[ui:Historial]] (los últimos 12 meses), y desde ahí saca, cambia o cancela turnos. <!-- verif: components/portal/clinic/clinic-copy.ts:28,29,35 -->
4. En [[ui:Pagos]] ve lo que le falta pagar, lo que puede pagar online y sus comprobantes. <!-- verif: components/portal/payments/payments-logic.ts:131,153,156 -->
5. En [[ui:Mis datos]] ve lo que el consultorio tiene cargado de él y puede pedir un cambio. <!-- verif: components/portal/profile/profile-copy.ts:226-232 -->

> info: La pestaña se llama [[ui:Tratamiento]] solo cuando el paciente tiene un plan de tratamiento o ejercicios compartidos; si no, se llama [[ui:Documentos]]. No hay una pestaña con la historia clínica: el portal solo muestra lo que el profesional compartió. <!-- verif: lib/portal-nav.ts:149; lib/portal-nav.ts:11-14 -->

> info: [[ui:Sacar turno]] aparece solo si el consultorio tiene el turnero online prendido. <!-- verif: lib/portal-nav.ts:166 -->

captura: portal-que-ve-el-paciente-en-el-portal-1 — El inicio general del portal en el celular, con el próximo turno.
captura: portal-que-ve-el-paciente-en-el-portal-2 — La barra de pestañas de un consultorio.
captura: portal-que-ve-el-paciente-en-el-portal-3 — Inicio del consultorio con «Tu próximo turno».
captura: portal-que-ve-el-paciente-en-el-portal-4 — La pestaña Documentos de un paciente sin plan.

## plazos-para-cancelar-y-cambiar · Elegir hasta cuándo el paciente cancela o cambia sus turnos
<!-- meta: roles=Titular; donde=politica#plazos; requiere=-; modulo=-; vertical=-; buscar=plazos,cancelar,cambiar turno,reprogramar,autogestion,portal,anticipacion,escribile al consultorio -->

Los plazos deciden hasta cuándo el paciente puede cancelar o cambiar el día y horario de un turno desde el portal. Si están apagados, el portal le pide que te escriba.

1. Abrí [[lugar:politica#plazos]]. <!-- verif: lib/path-hints.ts:288 -->
2. En la tarjeta [[ui:Cancelar y cambiar turnos]], elegí en [[ui:Cancelar un turno]] hasta cuándo puede cancelar solo. Las opciones van de «2 horas antes» a «72 horas antes», o [[ui:Apagado]]. <!-- verif: components/configuracion/panels/portal-settings-card.tsx:85; lib/portal-settings-logic.ts:21,83,138 -->
3. En [[ui:Cambiar día y horario]] elegí lo mismo para los cambios. El paciente puede cambiar un turno hasta 2 veces. <!-- verif: lib/portal-settings-logic.ts:139,152 -->
4. Tocá [[ui:Guardar plazos]]. <!-- verif: components/configuracion/panels/portal-settings-card.tsx:86 -->

> info: Con los dos plazos apagados, el paciente ve «Escribile al consultorio» con tu WhatsApp y tu teléfono, y en Inicio te aparece el aviso «Configurá los plazos del portal». <!-- verif: lib/portal-settings-logic.ts:144,150; lib/portal-windows-notice.ts:31 -->

> info: Un profesional puede tener sus propios plazos en su ficha ([[lugar:profesionales]]); donde no los cambie, rigen los del consultorio. Los turnos de un plan no se cancelan desde el portal: el paciente avisa que no puede ir. <!-- verif: lib/portal-settings-logic.ts:136,147 -->

captura: portal-plazos-para-cancelar-y-cambiar-1 — La tarjeta «Cancelar y cambiar turnos» con los dos selectores.
captura: portal-plazos-para-cancelar-y-cambiar-2 — El aviso «Configurá los plazos del portal» en Inicio.

## entrar-sin-contrasena · Entrar al portal sin contraseña
<!-- meta: roles=Paciente; donde=publico:ingreso; requiere=portalCodigo; modulo=-; vertical=-; buscar=entrar,ingresar,sin contraseña,codigo,link por email,google,facebook,login portal -->

El paciente no tiene contraseña. Entra con Google, con Facebook o con un código (o un link) que le llega por email.

1. Entrá a la página del portal de tu consultorio. Si tenés varios consultorios, es la misma para todos. <!-- verif: components/portal/auth/auth-copy.ts:16 -->
2. Si ves [[ui:Continuar con Google]] o [[ui:Continuar con Facebook]], podés entrar con una de las dos. <!-- verif: components/auth/social-buttons.tsx:44 -->
3. Si no, escribí tu email en [[ui:Tu email]] y tocá [[ui:Ingresar con código]]. <!-- verif: components/portal/auth/auth-copy.ts:23,25 -->
4. Mirá tu casilla de email y escribí el [[ui:Código]] que te llegó. Si lo pegás completo, entra solo. Si no, tocá [[ui:Ingresar]]. <!-- verif: components/portal/auth/auth-copy.ts:35,36 -->

> info: Cuando el consultorio no tiene el ingreso con código prendido, en vez del código el botón dice [[ui:Mandame un link para entrar]] y te llega un link por email. Tocás el link y entrás, sin escribir nada. <!-- verif: components/portal/auth/auth-copy.ts:29,30 -->

> ojo: Si trabajás en un consultorio, usá otro email para el portal de pacientes. Con el email del equipo, el portal te dice «Esta cuenta es del equipo». <!-- verif: components/portal/auth/auth-copy.ts:45; components/portal/hub/hub-states.tsx:122 -->

> info: Si algo no sale, mirá [[art:portal/no-me-llega-el-codigo]]. Si no sabés con qué email te atendés, preguntale a tu consultorio. <!-- verif: components/portal/auth/auth-copy.ts:43 -->

captura: portal-entrar-sin-contrasena-1 — La pantalla de ingreso con el botón «Ingresar con código» y el campo del email.
captura: portal-entrar-sin-contrasena-2 — La pantalla «Revisá tu email» con el campo del código.
captura: portal-entrar-sin-contrasena-3 — La variante con «Mandame un link para entrar».

## no-me-llega-el-codigo · No me llega el código para entrar
<!-- meta: roles=Paciente; donde=publico:ingreso; requiere=portalCodigo; modulo=-; vertical=-; buscar=no llega el codigo,codigo vencido,reenviar codigo,spam,promociones,link por email,codigo incorrecto -->

Si pediste el código y no lo ves, casi siempre está en otra carpeta o tardó un poco. Acá van las cosas para probar, en orden.

1. Mirá en la carpeta de Spam o en la de Promociones de tu email. <!-- verif: components/portal/auth/auth-copy.ts:43 -->
2. Revisá que el email esté bien escrito. Si te equivocaste, tocá [[ui:Cambiar]] y escribilo de nuevo. <!-- verif: components/portal/auth/auth-copy.ts:34 -->
3. Esperá a que se habilite el botón y tocá [[ui:Reenviar código]]. Se puede pedir uno nuevo cada 60 segundos. El código anterior deja de servir. <!-- verif: components/portal/auth/auth-copy.ts:38,40,51 -->
4. Si el código no entra, tocá [[ui:Prefiero un link por email]] y entrá con el link. <!-- verif: components/portal/auth/auth-copy.ts:31 -->
5. Si ves «Código incorrecto o vencido», pedí un código nuevo y usá ese. <!-- verif: components/portal/auth/auth-copy.ts:42 -->

> info: Por seguridad, la app responde igual aunque tu email no tenga cuenta en el portal. Si el código no llega nunca, puede ser que el consultorio todavía no te vinculó: pedile que te invite al portal. Después, mirá [[art:portal/aceptar-la-invitacion-del-consultorio]]. <!-- verif: components/portal/auth/auth-copy.ts:40 -->

> info: Si lo que te pasa es con tu cuenta o con el ingreso, escribile al soporte de la app. Si es por un turno, un pago o tu salud, hablá con tu consultorio.

captura: portal-no-me-llega-el-codigo-1 — La espera del código con «Reenviar código» y la pista de Spam o Promociones.
captura: portal-no-me-llega-el-codigo-2 — El error «Código incorrecto o vencido».

## aceptar-la-invitacion-del-consultorio · Aceptar la invitación del consultorio
<!-- meta: roles=Paciente; donde=publico:ingreso; requiere=-; modulo=-; vertical=-; buscar=invitacion,vincular,aceptar invitacion,primera vez,completa tus datos,bienvenida,terminos -->

Cuando tu consultorio te invita, te llega un mail con un link. Con ese link vinculás tu cuenta con tu ficha y ves tus turnos.

1. Abrí el link del mail. La pantalla dice «<nombre del consultorio> te invita a su portal de pacientes». <!-- verif: app/(portal)/portal/vincular/page.tsx:192 -->
2. Entrá con el email al que te llegó la invitación, con Google, Facebook o el código. <!-- verif: app/(portal)/portal/vincular/page.tsx:80 --> <!-- requiere: portalCodigo -->
3. Tocá [[ui:Aceptar invitación]]. Si ya habías vinculado la cuenta, ves «Tu cuenta ya está vinculada» y el botón [[ui:Ir a mi portal]]. <!-- verif: app/(portal)/portal/vincular/page.tsx:176,147 -->
4. La primera vez que entrás al portal, completá [[ui:Nombre]], [[ui:Apellido]], [[ui:DNI]] y [[ui:Celular]] en [[ui:Completá tus datos]]. Si sos extranjero, podés sumar tu [[ui:Pasaporte (opcional)]], que está junto al DNI. Es una sola vez. <!-- verif: components/portal/auth/onboarding-form.tsx:103,109,114,119,124-127 ; lib/passport.ts:28 ; app/(portal)/portal/incorporacion/page.tsx:110 -->
5. Tildá que aceptás los Términos y condiciones y la Política de privacidad, y tocá [[ui:Crear mi cuenta]]. <!-- verif: components/portal/auth/onboarding-form.tsx:135,153 -->
6. En la bienvenida ves «¡Listo!» y los consultorios donde ya te encontramos. Tocá [[ui:Ir a mis turnos]]. <!-- verif: app/(portal)/portal/bienvenida/page.tsx:67,115 -->

> ojo: Las invitaciones duran 7 días. Si ves «Esta invitación ya venció», pedile a tu consultorio que te mande una nueva (la pantalla trae su WhatsApp si lo cargó). <!-- verif: app/(portal)/portal/vincular/page.tsx:242,247 -->

> ojo: Si dice «Esta invitación es para otro email», cerrá sesión y entrá con el email al que te llegó. Si tu cuenta ya tiene otro paciente vinculado en el consultorio, escribile al consultorio para que lo revise. <!-- verif: lib/portal-vincular-copy.ts:13,17 -->

> info: Cuando los Términos o la Política de privacidad cambian, la próxima vez que entres te pide aceptar la versión nueva en «Actualizamos los Términos y la Política de privacidad». <!-- verif: app/(portal)/portal/incorporacion/page.tsx:87 -->

captura: portal-aceptar-la-invitacion-del-consultorio-1 — La invitación con el logo del consultorio y «Aceptar invitación».
captura: portal-aceptar-la-invitacion-del-consultorio-2 — La pantalla «Completá tus datos».
captura: portal-aceptar-la-invitacion-del-consultorio-3 — La bienvenida con la lista de consultorios.

## crear-mi-cuenta-despues-de-sacar-turno · Crear mi cuenta después de sacar un turno
<!-- meta: roles=Paciente; donde=publico:turnero,portal:inicio; requiere=-; modulo=turneroPublico; vertical=-; buscar=crear cuenta,reclamar,reclamar turno,mail del turno,buscalo con tu email,no ves tu consultorio,vincular -->

Si sacaste un turno desde el link del consultorio sin tener cuenta, podés crearla después y tu turno aparece vinculado, sin que te inviten.

1. Al terminar de sacar el turno, tocá [[ui:Crear mi cuenta]] en la tarjeta «Creá tu cuenta». También lo tenés en el mail de confirmación. <!-- verif: components/booking/result-extras.tsx:37,39; lib/email/templates-bookings.ts:335 -->
2. Entrás al ingreso del portal. Usá el mismo email con el que sacaste el turno. <!-- verif: app/(portal)/portal/reclamar/route.ts:44 -->
3. Completá tus datos y aceptá los Términos, como en [[art:portal/aceptar-la-invitacion-del-consultorio]]. Al terminar, el turno ya figura en tu cuenta.
4. Si no ves tu consultorio, andá a [[ui:Consultorios]] y tocá [[ui:¿No ves tu consultorio? Buscalo con tu email]]. <!-- verif: lib/portal-copy.ts:35 -->
5. Si lo encuentra, ves «Listo: encontramos y vinculamos tus consultorios nuevos.». <!-- verif: lib/portal-copy.ts:36 -->

> info: Si el DNI que escribiste en el turnero ya estaba cargado en el consultorio sin email, el mail del turno te llega igual al email que escribiste, pero sin el botón «Crear mi cuenta»: pedile al consultorio que te invite. <!-- verif: lib/booking-guest-mail.ts:1-20,53 -->

> ojo: El link «Crear mi cuenta» del mail sirve por unas horas y como máximo hasta el horario del turno. Pasado el turno, hay que pedirle al consultorio que te invite. <!-- verif: app/(portal)/portal/reclamar/route.ts:74 -->

> info: Si no encuentra ningún consultorio, ves «No encontramos consultorios nuevos con tu email. Pedile a tu consultorio que te invite al portal.». <!-- verif: lib/portal-copy.ts:37 -->

captura: portal-crear-mi-cuenta-despues-de-sacar-turno-1 — La tarjeta «Creá tu cuenta» al final del turno confirmado.
captura: portal-crear-mi-cuenta-despues-de-sacar-turno-2 — El botón «¿No ves tu consultorio? Buscalo con tu email».

## sacar-un-turno · Sacar un turno
<!-- meta: roles=Paciente; donde=portal:turnos,publico:turnero; requiere=-; modulo=turneroPublico; vertical=-; buscar=sacar turno,reservar,pedir turno,nuevo turno,turnero,portal -->

El paciente saca un turno desde su portal con los horarios libres del profesional. Entra al mismo turnero que usa cualquier persona, pero con sus datos ya cargados.

1. Entrá al consultorio y tocá [[ui:Sacar turno]]. Con dos o más consultorios, elegí en cuál desde «¿En qué consultorio?». <!-- verif: components/portal/clinic/clinic-copy.ts:14; components/portal/hub/hub-cards.tsx:155 -->
2. Elegí el profesional, o [[ui:Primer turno disponible]] si te da igual. <!-- verif: components/booking/wizard/practitioner-step.tsx:58,136 -->
3. Elegí el servicio. <!-- verif: components/booking/public-booking-wizard.tsx:139 -->
4. En [[ui:Fecha y hora]] elegí el día y el horario. Si no hay lugar, ves «No hay turnos libres en las próximas 6 semanas.». <!-- verif: components/booking/wizard/slot-window-step.tsx:210,329 -->
5. En [[ui:Tus datos]] elegí si el turno es [[ui:Para mí]] o [[ui:Para otra persona]]. Si es para vos, tus datos ya están cargados y no se cambian. <!-- verif: components/booking/wizard/data-step.tsx:57-62,230 -->
6. Tocá [[ui:Confirmar turno]]. Si el consultorio cobra una seña online, el botón dice [[ui:Pagar y reservar]]: mirá [[art:portal/pagar-un-turno-una-sena-o-un-cargo]]. <!-- verif: lib/public-wizard-state.ts:598,581 --> <!-- requiere: mercadoPago -->

> info: Un turno «Para otra persona» queda a nombre de esa persona y no se suma a tu cuenta. <!-- verif: components/booking/wizard/data-step.tsx:62 -->

> info: Si no ves [[ui:Sacar turno]], el consultorio tiene el turnero online apagado. Escribile al consultorio para pedir turno. <!-- verif: lib/portal-nav.ts:166 -->

captura: portal-sacar-un-turno-1 — El botón «Sacar turno» en el inicio del consultorio.
captura: portal-sacar-un-turno-2 — El paso «Elegí día y horario».
captura: portal-sacar-un-turno-3 — El paso «Tus datos» con el turno «Para mí».
captura: portal-sacar-un-turno-4 — La confirmación «¡Turno confirmado!».

## cancelar-o-cambiar-un-turno · Cancelar o cambiar un turno
<!-- meta: roles=Paciente; donde=portal:turnos; requiere=-; modulo=-; vertical=-; buscar=cancelar turno,cambiar turno,reprogramar,cambiar dia y horario,avisar que no puedo ir,plazo,cancelar igual -->

Desde el detalle de un turno, el paciente lo cambia de día u horario, lo cancela o avisa que no puede ir. Lo que ve depende de los plazos que puso su consultorio y de si ya pagó una seña.

1. Entrá a [[ui:Turnos]] y tocá el turno. <!-- verif: lib/portal-nav.ts:152 -->
2. Para moverlo, tocá [[ui:Cambiar día y horario]], elegí otro día y otro horario, tocá [[ui:Continuar]] y confirmá con [[ui:Confirmar cambio]]. Es el mismo profesional y el mismo servicio. <!-- verif: lib/portal-self-service-copy.ts:39,116-119,129 -->
3. Para cancelarlo, tocá [[ui:Cancelar turno]] y confirmá con [[ui:Sí, cancelar turno]]. Para no cancelar, [[ui:No, mantener el turno]]. <!-- verif: lib/portal-self-service-copy.ts:40,53-55 -->
4. Si ya pasó el plazo y el consultorio permite cobrar un cargo, ves [[ui:Cancelar igual]] con lo que perdés antes de confirmar. <!-- verif: lib/portal-self-service-copy.ts:92; lib/booking-fees-types.ts:286 -->
5. Si es un turno de un plan, o ya pasó el plazo, ves [[ui:Avisar que no puedo ir]]. Eso no cancela el turno: le avisa al consultorio y te escriben para reorganizarlo. <!-- verif: lib/portal-self-service-copy.ts:41,83,252 -->

> info: Si cambiás o cancelás con el link del turno (sin cuenta), arriba aparece una tarjeta de estado: «Turno reprogramado» con «Nuevo día y horario: …» o «Turno cancelado». Los mails de reprogramación y de cancelación te llegan al email que tipeaste al sacar el turno si la ficha del consultorio no tiene email. <!-- verif: components/booking/manage/status-card.tsx:17-21 ; lib/portal-booking-reschedule-internal.ts:663 ; lib/portal-booking-cancel-internal.ts:878 -->

> info: Se puede cambiar un turno hasta 2 veces desde el portal. En la pantalla de elegir horario ves «Te quedan N cambios para este turno». <!-- verif: lib/portal-self-service-copy.ts:294,305 -->

> info: Si pagaste una seña por Mercado Pago y cancelás a tiempo, te la devolvemos al mismo medio de pago con el que pagaste («reintegro»). Según tu banco, puede tardar unos días hábiles en verse. Si cambiás el turno de día, la seña sigue con el turno: no pagás de nuevo. <!-- verif: lib/portal-self-service-copy.ts:192,322 --> <!-- requiere: mercadoPago -->

> ojo: Si ves «Escribile al consultorio», ese turno no se puede cambiar ni cancelar desde el portal (plazo vencido, plazos apagados o un pago en proceso). Con el botón de WhatsApp o de llamar hablás con el consultorio. <!-- verif: lib/portal-self-service-copy.ts:283-290 -->

captura: portal-cancelar-o-cambiar-un-turno-1 — El detalle de un turno con «Cambiar día y horario» y «Cancelar turno».
captura: portal-cancelar-o-cambiar-un-turno-2 — La hoja «¿Cancelar tu turno?» con el monto del reintegro.
captura: portal-cancelar-o-cambiar-un-turno-3 — La nota de plazo vencido con «Escribile al consultorio».

## pagar-un-turno-una-sena-o-un-cargo · Pagar un turno, una seña o un cargo
<!-- meta: roles=Paciente; donde=portal:pagos; requiere=mercadoPago; modulo=-; vertical=-; buscar=pagar,seña,pagar turno,pagar cargo,pagar plan,mercado pago,estado de cuenta,comprobante,te falta pagar -->

En [[ui:Pagos]] el paciente ve lo que debe y lo paga con Mercado Pago, si su consultorio cobra online. Si no, lo paga en el consultorio.

1. Entrá a [[ui:Pagos]]. Arriba ves [[ui:Te falta pagar]] con el total, o [[ui:Estás al día]]. <!-- verif: components/portal/payments/payments-logic.ts:131,137 -->
2. En [[ui:Para pagar]] elegí el turno y tocá [[ui:Pagar la seña]], [[ui:Pagar el turno]] o [[ui:Pagar lo que falta]], según el caso. <!-- verif: components/portal/payments/payments-logic.ts:153; lib/portal-payments-logic.ts:351-353 -->
3. Si debés un cargo por ausencia, aparece en [[ui:Cargos]] con [[ui:Pagar el cargo]]. <!-- verif: components/portal/payments/payments-logic.ts:181; lib/portal-payments-logic.ts:473 -->
4. En la hoja de pago, tocá [[ui:Ir a Mercado Pago]]. Pagás con tarjeta, dinero en cuenta o efectivo. Para dejarlo para después, [[ui:Ahora no]]. <!-- verif: components/portal/payments/pay-sheet-copy.ts:7,8,10 -->
5. Al volver, el pago aparece en [[ui:Pagos y reintegros]] con su [[ui:Comprobante]]. <!-- verif: components/portal/payments/payments-logic.ts:156,173 -->

> info: Con un plan de tratamiento, en [[ui:Pagos]] ves «Pactado», «Pagado» y «Falta pagar» del plan, y según cómo lo cobre el consultorio, [[ui:Pagar el plan]] o [[ui:Pagar la seña]] (la «Seña del plan», que se paga una sola vez al empezar). <!-- verif: lib/plan-payment-logic.ts:819; lib/plan-deposit-types.ts:78,80 -->

> info: El link de pago sigue activo 24 horas. Si no terminás de pagar, lo retomás desde acá. Mercado Pago también te manda el comprobante por mail. <!-- verif: components/portal/payments/pay-sheet-copy.ts:10; components/portal/payments/payments-logic.ts:178 -->

> info: Si el consultorio no cobra online, [[ui:Pagos]] dice «Los pagos se hacen en el consultorio. Acá ves lo que pagaste.». Los pagos que hiciste en el consultorio los tiene el consultorio, no aparecen en este historial. <!-- verif: components/portal/payments/payments-logic.ts:140,158 -->

captura: portal-pagar-un-turno-una-sena-o-un-cargo-1 — La pestaña Pagos con «Te falta pagar» y «Para pagar».
captura: portal-pagar-un-turno-una-sena-o-un-cargo-2 — La hoja «Pagar la seña» con «Ir a Mercado Pago».
captura: portal-pagar-un-turno-una-sena-o-un-cargo-3 — El historial «Pagos y reintegros» con un comprobante.

## ver-mis-documentos-y-mis-ejercicios · Ver mis documentos y mis ejercicios
<!-- meta: roles=Paciente; donde=portal:tratamiento; requiere=-; modulo=ejercicios; vertical=-; buscar=documentos,ejercicios,pdf,ficha compartida,tratamiento,plan,link del ejercicio,descargar -->

En la pestaña [[ui:Tratamiento]] (o [[ui:Documentos]]) el paciente ve lo que su profesional compartió: documentos en PDF, su plan y los ejercicios para hacer en casa.

1. Entrá a [[ui:Tratamiento]]. Si no tenés plan ni ejercicios, la pestaña se llama [[ui:Documentos]]. <!-- verif: lib/portal-nav.ts:149 -->
2. En [[ui:Documentos]] tocá [[ui:Ver]] para leer un documento en pantalla o [[ui:Descargar PDF]] para bajarlo. Los nuevos tienen la marca «Nuevo». <!-- verif: lib/portal-copy.ts:170,171; components/portal/treatment/treatment-copy.ts:16 -->
3. En [[ui:Ejercicios]] ves los de tu plan («De tu plan») y los que tu profesional te compartió («Compartidos por tu profesional»). Tocá uno para ver «Cómo se hace». <!-- verif: components/portal/treatment/treatment-copy.ts:9-12,28 -->

> info: Si tu profesional te mandó un ejercicio por WhatsApp, el link corto abre una página con el ejercicio, cuánto hacer y las indicaciones. No hace falta iniciar sesión, y quien tenga el link puede verlo. Si el consultorio lo desactiva, el link deja de funcionar. <!-- verif: components/exercise-link/view-logic.ts:16-22; app/(booking)/e/[code]/page.tsx:25 -->

> ojo: En el portal no aparece la historia clínica ni las notas del profesional. Solo lo que el profesional elige compartir. «Documentos» del portal no es lo mismo que los «Archivos» que el equipo adjunta a tu ficha. <!-- verif: lib/portal-nav.ts:11-14 -->

> info: Los ejercicios se muestran solo si el consultorio los usa. Si algo te duele, frená y consultale a tu profesional. <!-- verif: components/portal/treatment/treatment-copy.ts:30; lib/portal-nav.ts:42 -->

captura: portal-ver-mis-documentos-y-mis-ejercicios-1 — La pestaña Tratamiento con el plan y los ejercicios.
captura: portal-ver-mis-documentos-y-mis-ejercicios-2 — La lista de documentos con «Ver» y «Descargar PDF».
captura: portal-ver-mis-documentos-y-mis-ejercicios-3 — Un ejercicio con «Cómo se hace».

## corregir-mis-datos · Corregir mis datos
<!-- meta: roles=Paciente; donde=portal:mis-datos,portal:mi-cuenta; requiere=-; modulo=-; vertical=-; buscar=corregir datos,cambiar telefono,cambiar celular,domicilio,datos de facturacion,pedir un cambio,mis datos,nombre,dni -->

Hay dos lugares. En [[ui:Mi cuenta]] cambiás tus datos personales, que valen en todos tus consultorios. En [[ui:Mis datos]] de un consultorio pedís el cambio de lo que ese consultorio tiene cargado.

1. Para tus datos personales, entrá a [[ui:Mi cuenta]] y tocá [[ui:Datos personales]]: nombre, DNI, [[ui:Pasaporte]] (opcional), fecha de nacimiento y celular. Tocá [[ui:Guardar]]. Si vaciás el pasaporte, se borra de tu cuenta. <!-- verif: components/portal/profile/profile-copy.ts:22,25-30,33,40 ; components/portal/profile/details-form.tsx:123-129 -->
2. Para sumar un domicilio, tocá [[ui:Agregar domicilio]]. Podés tener hasta 5. Con [[ui:Quitar domicilio]] lo sacás: queda en «Domicilios quitados» y lo podés [[ui:Restaurar]]. <!-- verif: components/portal/profile/profile-copy.ts:34,57,209,218 -->
3. Para facturación, tocá [[ui:Datos de facturación]] y cargá nombre o razón social, tipo y número de documento y condición frente al IVA. <!-- verif: components/portal/profile/profile-copy.ts:24,66-69 -->
4. Para lo que tiene tu consultorio, entrá a ese consultorio, abrí [[ui:Mis datos]] y tocá [[ui:Pedir un cambio]]. Después [[ui:Mandar pedido]]. <!-- verif: lib/portal-nav.ts:160; components/portal/profile/profile-copy.ts:232,236 -->
5. En «Mis datos» ves la etiqueta «Cambio pedido» hasta que el consultorio lo revisa. <!-- verif: components/portal/profile/profile-copy.ts:231 -->

> info: Para que el cambio llegue a todos tus consultorios, usá [[ui:Mandar el cambio a tus consultorios]]: cada consultorio lo revisa antes de cambiarlo. El pasaporte viaja así, como pedido; el DNI no. En «Pedir un cambio» de un consultorio todavía no hay campo de pasaporte. <!-- verif: components/portal/profile/profile-copy.ts:37,38 -->

> ojo: El nombre y el DNI los cambia el consultorio: avisales en tu próximo turno. Tu email de ingreso se muestra pero no se cambia desde acá: para cambiarlo, escribinos. <!-- verif: components/portal/profile/profile-copy.ts:234; components/portal/profile/profile-copy.ts:89 -->

> info: Si el consultorio no recibe pedidos por el portal, ves «Este consultorio no está recibiendo pedidos por acá por ahora. Escribiles directamente.». El celular de los avisos por WhatsApp también se cambia con un pedido. <!-- verif: components/portal/profile/profile-copy.ts:235; components/portal/whatsapp-consent-card.tsx:46 --> <!-- requiere: whatsapp -->

captura: portal-corregir-mis-datos-1 — Mi cuenta con Datos personales, Domicilios y Datos de facturación.
captura: portal-corregir-mis-datos-2 — Mis datos de un consultorio con «Pedir un cambio».
captura: portal-corregir-mis-datos-3 — El formulario del pedido con el aviso «El consultorio revisa el pedido».

## avisos-en-el-celular · Recibir avisos en el celular
<!-- meta: roles=Paciente; donde=portal:mi-cuenta; requiere=avisosPush; modulo=-; vertical=-; buscar=avisos,notificaciones,push,recordatorio,celular,activar avisos,aviso el dia del turno -->

Los avisos llegan como notificación al celular: recordatorio del turno, cambios, documentos nuevos y pagos acreditados. Solo dicen el consultorio, el día y la hora: nunca el motivo, el profesional ni los montos.

1. Entrá a [[ui:Mi cuenta]] y andá a [[ui:Avisos]]. <!-- verif: components/portal/profile/profile-copy.ts:78,100 -->
2. En [[ui:Avisos en este dispositivo]] tocá [[ui:Activar]] y aceptá el permiso que te pide el navegador. <!-- verif: components/portal/profile/push-settings.tsx:25,35 -->
3. Si querés dejar de recibirlos en ese dispositivo, tocá [[ui:Desactivar]]. <!-- verif: components/portal/profile/push-settings.tsx:37 -->
4. Si tu consultorio lo manda, activá [[ui:Aviso el día del turno]] para que te recuerden también a primera hora. <!-- verif: components/portal/profile/push-settings.tsx:42,43 -->

> ojo: En iPhone, los avisos llegan solo a la app instalada: instalala desde «App» (mirá [[art:portal/instalar-la-app]]) y activalos ahí. <!-- verif: components/portal/profile/push-settings.tsx:30 -->

> info: Si bloqueaste los avisos para el sitio, tenés que permitirlos en la configuración del navegador y volver a tocar [[ui:Activar]]. Mientras tanto, te avisamos por email. <!-- verif: components/portal/profile/push-settings.tsx:32,28 -->

captura: portal-avisos-en-el-celular-1 — La sección Avisos de Mi cuenta con el botón «Activar».
captura: portal-avisos-en-el-celular-2 — El aviso para iPhone: instalar la app primero.

## avisos-por-whatsapp-del-paciente · Recibir avisos de mis turnos por WhatsApp
<!-- meta: roles=Paciente; donde=portal:mis-datos; requiere=whatsapp; modulo=-; vertical=-; buscar=whatsapp,avisos por whatsapp,baja,responder baja,recordatorio,confirmo,no puedo ir,dejar de recibir avisos -->

Si tu consultorio manda avisos por WhatsApp, te escribe cuando se agenda, se cambia o se cancela un turno y el día anterior. Podés activarlos o darte de baja cuando quieras.

1. Entrá al consultorio y abrí [[ui:Mis datos]]. Bajá hasta la tarjeta [[ui:Avisos por WhatsApp]]. <!-- verif: components/portal/whatsapp-consent-card.tsx:39; app/(portal)/portal/c/[slug]/perfil/page.tsx:124 -->
2. Leé el texto de los avisos y tildá [[ui:Quiero recibir avisos de mis turnos por WhatsApp]]. <!-- verif: components/portal/whatsapp-consent-card.tsx:48; lib/whatsapp/copy.ts:162 -->
3. Tocá [[ui:Activar avisos]]. Ves «Listo: te vamos a avisar por WhatsApp.». <!-- verif: components/portal/whatsapp-consent-card.tsx:52 -->
4. Para darte de baja, tocá [[ui:Dejar de recibir avisos]] y confirmá con [[ui:Sí, dejar de recibir avisos]]. <!-- verif: components/portal/whatsapp-consent-card.tsx:49,51 -->

> info: También te podés dar de baja respondiendo BAJA al WhatsApp que te llega. Nunca incluyen datos de salud. <!-- verif: lib/whatsapp/copy.ts:162 -->

> ojo: Los avisos van al celular que tiene cargado el consultorio. Si ese número cambió, los avisos quedan en pausa hasta que los vuelvas a activar. Si el número no es un celular, pedí el cambio desde [[ui:Mis datos]]. <!-- verif: components/portal/whatsapp-consent-card.tsx:43,46 -->

> info: Esta tarjeta aparece solo cuando el consultorio tiene WhatsApp activo. <!-- requiere: whatsapp -->

captura: portal-avisos-por-whatsapp-del-paciente-1 — La tarjeta «Avisos por WhatsApp» con la casilla y «Activar avisos».
captura: portal-avisos-por-whatsapp-del-paciente-2 — La tarjeta con los avisos activos y «Dejar de recibir avisos».

## instalar-la-app · Instalar la app en el celular
<!-- meta: roles=Paciente; donde=portal:mi-cuenta; requiere=-; modulo=-; vertical=-; buscar=instalar app,pwa,pantalla de inicio,agregar a inicio,icono,iphone,android,descargar app -->

El portal se instala como una app con ícono propio, sin pasar por ninguna tienda. Si tenés un solo consultorio, la app se llama como él.

1. Entrá a [[ui:Mi cuenta]], sección [[ui:App]], y tocá [[ui:Instalar]]. También lo ves en la tarjeta [[ui:Instalá la app]] del inicio. <!-- verif: components/portal/hub/install-button.tsx:39; app/(portal)/portal/(hub)/page.tsx:89 -->
2. En Chrome o Edge de Android o de computadora, tocá [[ui:Instalar]] en la guía y confirmá en el aviso del navegador. <!-- verif: lib/pwa-install.ts:158 -->
3. En iPhone, abrí la página en Safari, tocá Compartir (el cuadrado con la flecha), elegí [[ui:Agregar a inicio]] y tocá [[ui:Agregar]]. <!-- verif: lib/pwa-install.ts:182-186 -->
4. Cuando termines, tocá [[ui:Ya la instalé]]. Para verlo después, [[ui:Ahora no]]. <!-- verif: lib/pwa-install.ts:297,298 -->

> info: Si la guía detecta que no hay forma de instalar desde ese navegador (Firefox de computadora, o dentro de otra app como Instagram), te explica cómo abrirlo en otro. <!-- verif: lib/pwa-install.ts:253-286 -->

> ojo: Con la app instalada, la fila «Instalar» desaparece de Mi cuenta. En iPhone, la app tiene su propia sesión: puede pedirte entrar de nuevo. <!-- verif: components/portal/profile/install-row.tsx:5; components/portal/auth/auth-copy.ts:21 -->

captura: portal-instalar-la-app-1 — La sección App de Mi cuenta con el botón «Instalar».
captura: portal-instalar-la-app-2 — La guía para iPhone con el paso «Agregar a inicio».

## mas-de-un-consultorio · Me atiendo en más de un consultorio
<!-- meta: roles=Paciente; donde=portal:consultorios; requiere=-; modulo=-; vertical=-; buscar=varios consultorios,cambiar de consultorio,mis consultorios,otro consultorio,segundo consultorio,vincular otro -->

Una sola cuenta del portal sirve para todos los consultorios donde te atendés. Cada uno tiene sus turnos, su tratamiento y sus pagos, con su propia marca.

1. Entrá a [[ui:Consultorios]]. Ves cada consultorio con su próximo turno. <!-- verif: app/(portal)/portal/(hub)/consultorios/page.tsx:29,30 -->
2. Tocá [[ui:Entrar]] para ver los turnos, el tratamiento y los pagos de ese consultorio. <!-- verif: components/portal/hub/hub-cards.tsx:81 -->
3. Para sacar un turno en otro, tocá [[ui:Sacar turno]] en su tarjeta. <!-- verif: components/portal/hub/hub-cards.tsx:85 -->
4. Dentro de un consultorio, tocá el nombre arriba para [[ui:Cambiar de consultorio]]. Ves la hoja «Tus consultorios» con el actual marcado («Estás acá»). Al pie, [[ui:Ver todos mis turnos]]. <!-- verif: components/portal/clinic/clinic-switcher.tsx:32-35 -->

> info: Para sumar un consultorio nuevo, pedile que te invite al portal desde tu perfil de paciente, con el mismo email. Si ya te invitó, aceptá la invitación (mirá [[art:portal/aceptar-la-invitacion-del-consultorio]]). <!-- verif: app/(portal)/portal/(hub)/consultorios/page.tsx:42 -->

> info: Si el consultorio ya te vinculó y no lo ves, tocá [[ui:¿No ves tu consultorio? Buscalo con tu email]] en [[ui:Consultorios]]. <!-- verif: lib/portal-copy.ts:35; app/(portal)/portal/(hub)/consultorios/page.tsx:50 -->

captura: portal-mas-de-un-consultorio-1 — La pestaña Consultorios con dos consultorios.
captura: portal-mas-de-un-consultorio-2 — La hoja «Tus consultorios» para cambiar de consultorio.

## eliminar-mi-cuenta-y-supresion · Dar de baja mi cuenta y pedir que supriman mis datos
<!-- meta: roles=Paciente; donde=portal:mi-cuenta; requiere=supresionRegistros; modulo=-; vertical=-; buscar=eliminar cuenta,dar de baja,baja,suprimir datos,supresion,borrar mis datos,cerrar sesion,cerrar sesion en todos lados,derechos -->

Hay tres cosas distintas: cerrar sesión, dar de baja la cuenta del portal y pedir que supriman tus datos. Dar de baja la cuenta no borra nada. Pedir la supresión sí es un pedido para borrar.

1. Para salir de esta sesión, entrá a [[ui:Mi cuenta]], sección [[ui:Cuenta]], y tocá [[ui:Cerrar sesión]]. Si perdiste el celular, tocá [[ui:Cerrar sesión en todos lados]]. <!-- verif: components/portal/profile/profile-copy.ts:114-117 -->
2. Para dar de baja la cuenta, tocá [[ui:Eliminar mi cuenta]]. <!-- verif: components/portal/profile/profile-copy.ts:133 -->
3. Leé «¿Dar de baja tu cuenta?». Tildá que entendés que la cuenta se da de baja ahora y que solo se recupera a pedido. <!-- verif: components/portal/profile/profile-copy.ts:135,141 -->
4. Tocá [[ui:Dar de baja mi cuenta]]. Se cierra tu sesión y la cuenta queda archivada. <!-- verif: components/portal/profile/profile-copy.ts:143 -->
5. Si además querés que borremos tus datos, tildá [[ui:Además quiero que supriman mis datos]] antes de confirmar. El botón pasa a decir [[ui:Dar de baja y suprimir]]. <!-- verif: components/portal/profile/profile-copy.ts:154,170 -->

> ojo: Dar de baja la cuenta no cancela tus turnos: si no vas a ir, cancelalos antes desde cada consultorio. Tus fichas y tu historia clínica quedan en cada consultorio, que por ley tiene que guardarlas (Ley 26.529). <!-- verif: components/portal/profile/profile-copy.ts:139,140 -->

> info: Hoy, con la supresión se suprime tu cuenta del portal (perfil, domicilios y datos de facturación). Las fichas de cada consultorio no se borran todavía: te escribimos por mail con el detalle. Eso cambia cuando entre en vigencia la nueva Política de privacidad. <!-- verif: components/portal/profile/profile-copy.ts:160,167; lib/legal.ts:33 -->

> info: Si la cuenta también se usó en el equipo de un consultorio, se puede dar de baja pero no suprimir desde el portal: escribinos desde el formulario de privacidad. <!-- verif: components/portal/profile/profile-copy.ts:187 -->

> pedir: Una cuenta dada de baja solo la recupera la plataforma, a pedido del paciente desde el formulario de privacidad. <!-- verif: components/portal/profile/profile-copy.ts:138 -->

captura: portal-eliminar-mi-cuenta-y-supresion-1 — La sección Cuenta de Mi cuenta con «Cerrar sesión» y «Eliminar mi cuenta».
captura: portal-eliminar-mi-cuenta-y-supresion-2 — La hoja «¿Dar de baja tu cuenta?» con la casilla de supresión.
