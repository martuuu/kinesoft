---
area: primeros-pasos
titulo: Primeros pasos y equipo
estado: relevado
---
# Primeros pasos y equipo

## tu-primer-dia · Empezar a usar Consultorio Online
<!-- meta: roles=Titular,Profesional,Secretaría,Facturación; donde=app:inicio,app:agenda,app:configuracion; requiere=-; modulo=-; vertical=-; buscar=primer dia,empezar,primeros pasos,por donde empiezo,inicio,tutorial -->

Qué mirar al entrar por primera vez y qué conviene dejar listo ese mismo día. La barra de navegación muestra solo lo que tu rol puede usar: si no ves una pantalla, no es un error.

1. Entrá en [[lugar:publico:ingreso]] con tu email y tu contraseña y tocá [[ui:Ingresar]]. <!-- verif: components/screens/login-screen.tsx:72,172 -->
2. Vas a ver [[ui:Inicio]], con el resumen del día. Desde la barra de navegación llegás a [[ui:Agenda]], [[ui:Pacientes]], [[ui:Caja]] y el resto de lo que tu rol usa. <!-- verif: lib/nav.ts:84,85,98,147 -->
3. Si sos Titular, abrí [[ui:Configuración]] y revisá [[lugar:general|corto]], [[lugar:sedes|corto]], [[lugar:servicios|corto]] y [[lugar:obras-sociales|corto]]. Si hiciste el alta completa, ya están cargados: te falta confirmar que estén bien. <!-- verif: lib/nav.ts:175; lib/path-hints.ts:82,83,88,89 -->
4. Sumá a tu equipo en [[lugar:usuarios]]. Mirá [[art:primeros-pasos/invitar-al-equipo]]. <!-- verif: lib/path-hints.ts:95 -->
5. Prendé el turnero online para que los pacientes saquen turno solos. Mirá [[art:turnero-y-sitio/prender-el-turnero]].
6. Cargá tu primer turno desde [[ui:Agenda]]. Mirá [[art:agenda/dar-un-turno]]. <!-- verif: lib/nav.ts:85 -->

> info: Si sos Profesional, lo primero es cargar tus días y horarios en [[lugar:mi-agenda#horarios]]. Mirá [[art:agenda/dias-y-horarios]]. Tu foto y tu matrícula están en [[lugar:mi-perfil]]. <!-- verif: lib/path-hints.ts:272,76 -->

> info: Si sos Secretaría, tu trabajo diario está en [[ui:Agenda]], [[ui:Sala de espera]] (si tu plan la incluye), [[ui:Pacientes]] y [[ui:Caja]]. No ves la historia clínica ni los planes de tratamiento. <!-- verif: lib/nav.ts:85,93,98,147,106 -->

> info: Si sos Facturación, entrás a [[ui:Caja]] y a [[ui:Reportes]], y mirás la agenda sin poder dar ni mover turnos. <!-- verif: lib/nav.ts:147,163; lib/capabilities.ts:261 -->

> info: Si organizás el consultorio pero no atendés, al terminar el alta caés en [[ui:Inicio]] y no en la agenda, porque no tenés agenda propia. <!-- verif: components/onboarding/steps-basic.tsx:567; lib/nav.ts:84 -->

captura: primeros-pasos-tu-primer-dia-1 — La pantalla Inicio con la barra de navegación y el saludo.
captura: primeros-pasos-tu-primer-dia-2 — La barra de navegación de una Secretaría, sin Planes ni Ejercicios.
captura: primeros-pasos-tu-primer-dia-3 — Configuración con la lista de secciones del Titular.

## entrar-desde-la-invitacion · Entrar por primera vez desde la invitación
<!-- meta: roles=Titular,Profesional,Secretaría,Facturación; donde=publico:ingreso; requiere=-; modulo=-; vertical=-; buscar=invitacion,invitaron,link del mail,activar cuenta,me sume al equipo,primera vez -->

Cuando un Titular te suma al equipo, te llega un mail con un link. Ese link te deja crear tu contraseña y entrar al consultorio con el rol que te asignaron.

1. Abrí el link del mail de invitación. La pantalla dice «Hola» con tu nombre, el consultorio y hasta qué día vale el link. <!-- verif: app/invite/[token]/page.tsx:105-110 -->
2. Revisá [[ui:Nombre]] y [[ui:Apellido]]. El email no se edita: es el de la invitación y con ese vas a entrar. <!-- verif: app/invite/[token]/activate-form.tsx:89,94,103 -->
3. Elegí una [[ui:Contraseña]] de al menos 8 caracteres, con una letra y un número, y repetila en [[ui:Repetí la contraseña]]. <!-- verif: app/invite/[token]/activate-form.tsx:116,118,122 -->
4. Tildá la casilla de los Términos y condiciones y la Política de privacidad. <!-- verif: components/legal/legal-accept.tsx:59-68 -->
5. Tocá [[ui:Activar mi cuenta y unirme a]] y el nombre del consultorio. Entrás directo, sin confirmar el email aparte. <!-- verif: app/invite/[token]/activate-form.tsx:146 -->

> info: Si ya tenés cuenta con ese email, la pantalla dice «Ingresá para unirte»: tocá [[ui:Ingresar]], entrá con tu contraseña y, al volver, tocá [[ui:Unirme a]] y el nombre del consultorio. <!-- verif: app/invite/[token]/page.tsx:123,131; app/invite/[token]/accept-button.tsx:81 -->

> ojo: La invitación vale 7 días. Si venció, si el consultorio la anuló o si generó un link nuevo, la pantalla te lo dice y tenés que pedirle al Titular que te la reenvíe. <!-- verif: lib/invitations-constants.ts:8; app/invite/[token]/page.tsx:181,193 -->

> ojo: Si abrís el link con otra cuenta, la pantalla dice «Esta invitación es para otro email». Cerrá sesión y volvé a abrir el link. <!-- verif: app/invite/[token]/page.tsx:154 -->

captura: primeros-pasos-entrar-desde-la-invitacion-1 — La pantalla Activar tu cuenta con el nombre del consultorio y el rol.
captura: primeros-pasos-entrar-desde-la-invitacion-2 — El formulario con la contraseña y la casilla de Términos.
captura: primeros-pasos-entrar-desde-la-invitacion-3 — La pantalla de una invitación vencida.

## que-puede-hacer-cada-rol · Saber qué puede hacer cada rol
<!-- meta: roles=Titular; donde=usuarios; requiere=-; modulo=-; vertical=-; buscar=roles,permisos,que ve la secretaria,que puede hacer,administrador,facturacion,profesional -->

Cada persona del equipo tiene un rol. El rol decide qué pantallas ve y qué puede tocar. Esta es la lista corta; la tabla completa de la app la ves al elegir el rol de alguien en [[lugar:usuarios]]. <!-- verif: lib/path-hints.ts:95 -->

1. Abrí [[lugar:usuarios]] y buscá a la persona en la lista [[ui:Equipo]]. <!-- verif: components/configuracion/panels/users-panel.tsx:188 -->
2. Mirá su rol en el selector de la fila. Cada rol se describe así en la app: <!-- verif: components/configuracion/panels/users-panel.tsx:563 -->
   - **Titular:** «Maneja todo el consultorio, incluido el equipo y quién puede hacer qué.» <!-- verif: lib/roles.ts:44 -->
   - **Administrador/a:** «Organiza las agendas, la Sala de espera y los cobros; configura el consultorio y maneja el plan. No atiende ni ve historias clínicas.» <!-- verif: lib/roles.ts:48 -->
   - **Profesional:** «Atiende a sus pacientes: historias clínicas, fichas y planes. Ve la agenda de todos.» <!-- verif: lib/roles.ts:53 -->
   - **Secretario/a:** «Maneja la agenda y la recepción de todos, registra cobros y edita el contacto y la cobertura de los pacientes. No ve historias clínicas.» <!-- verif: lib/roles.ts:56 -->
   - **Facturación:** «Registra los cobros de los pacientes y confirma los pagos de obra social. No ve historias clínicas.» <!-- verif: lib/roles.ts:60 -->
3. Para cambiar lo que puede hacer, cambiá su rol o sus permisos. Mirá [[art:primeros-pasos/cambiar-rol-o-permisos]].

> info: Lo que ve cada rol en la barra de navegación sale de lo que puede hacer: la Secretaría y Facturación no ven Planes, Seguimiento ni Ejercicios; solo el Profesional y el Titular que atiende ven la parte clínica. <!-- verif: lib/nav.ts:106,118,126,136 -->

> info: «Co-titular» no es un rol aparte: es un Profesional con las funciones del Titular, menos la suscripción y la titularidad. Mirá [[art:primeros-pasos/nombrar-un-co-titular]].

> pedir: Solo el Titular y quien tenga el permiso de Configuración ve [[lugar:usuarios]]. Si no la ves, pedile al Titular que te cambie el rol. <!-- verif: components/configuracion/controls.tsx:171 -->

captura: primeros-pasos-que-puede-hacer-cada-rol-1 — La lista del equipo con el selector de rol de cada persona.

## invitar-al-equipo · Invitar a alguien del equipo
<!-- meta: roles=Titular; donde=usuarios; requiere=-; modulo=-; vertical=-; buscar=invitar,sumar profesional,agregar secretaria,nuevo usuario,mandar invitacion,reenviar invitacion,cupo,lugares -->

Sumás a un profesional o a quien te ayuda con la agenda. Les llega un mail con un link para crear su contraseña y entrar.

1. Abrí [[lugar:usuarios]] y tocá [[ui:Invitar usuario]]. <!-- verif: components/configuracion/panels/users-panel.tsx:212; lib/path-hints.ts:95 -->
2. Completá [[ui:Email]], [[ui:Nombre]] y [[ui:Apellido]] de la persona. <!-- verif: components/configuracion/panels/users-panel.tsx:1034,1036,1037 -->
3. Elegí el [[ui:Rol]]. Debajo del selector aparece lo que ese rol puede hacer. Mirá [[art:primeros-pasos/que-puede-hacer-cada-rol]]. <!-- verif: components/configuracion/panels/users-panel.tsx:1041,1045 -->
4. Si es Profesional, podés cargar su [[ui:Especialidad (opcional)]]. <!-- verif: components/configuracion/panels/users-panel.tsx:1058 -->
5. Tocá [[ui:Crear invitación]]. La invitación queda en [[ui:Invitaciones pendientes]] y le llega el mail. <!-- verif: components/configuracion/panels/users-panel.tsx:1069,232 -->
6. Si el mail no llegó, abrí el menú de la invitación y tocá [[ui:Reenviar invitación]]. <!-- verif: components/configuracion/panels/users-panel.tsx:930 -->

> info: Con [[ui:Generar link nuevo]] los links anteriores dejan de funcionar y la persona recibe un mail nuevo. Con [[ui:Anular invitación]] el link deja de valer. <!-- verif: components/configuracion/panels/users-panel.tsx:931,932,908,916 -->

> info: Si te comparten el link de una invitación, el Titular lo ve y lo copia con [[ui:Copiar link]]. El Administrador/a no ve el link, porque es una credencial. <!-- verif: components/configuracion/panels/users-panel.tsx:1099,1141 -->

> ojo: Cada plan tiene un cupo de lugares. Si aparece [[ui:Cupo lleno]], no se puede crear la invitación hasta liberar un lugar o cambiar de plan. <!-- verif: components/configuracion/panels/users-panel.tsx:201,1068 -->

> pedir: Invitar es del Titular y de quien tenga el permiso de Configuración. Si no ves [[ui:Invitar usuario]], pedile al Titular que lo haga. <!-- verif: components/configuracion/controls.tsx:171; components/configuracion/panels/users-panel.tsx:212 -->

captura: primeros-pasos-invitar-al-equipo-1 — La lista del equipo con el botón Invitar usuario y el cupo de lugares.
captura: primeros-pasos-invitar-al-equipo-2 — El formulario Invitar usuario con el rol elegido.
captura: primeros-pasos-invitar-al-equipo-3 — Invitaciones pendientes con el menú de acciones abierto.

## cambiar-rol-o-permisos · Cambiar el rol o los permisos de alguien
<!-- meta: roles=Titular; donde=usuarios; requiere=-; modulo=-; vertical=-; buscar=cambiar rol,permisos,hacer administrador,dar configuracion,planes y pagos,atiende pacientes,quitar agenda -->

Cambiás lo que una persona del equipo puede hacer sin borrarla ni invitarla de nuevo.

1. Abrí [[lugar:usuarios]] y buscá a la persona. <!-- verif: lib/path-hints.ts:95 -->
2. Elegí el nuevo rol en el selector de su fila y confirmá con [[ui:Cambiar rol]]. El mensaje te cuenta qué cambia. <!-- verif: components/configuracion/panels/users-panel.tsx:563,363 -->
3. En [[ui:Permisos]] tildás [[ui:Puede cambiar la Configuración]] para que alguien entre a las pestañas de Configuración. <!-- verif: components/configuracion/panels/users-panel.tsx:638,641 -->
4. Con [[ui:Puede ver y cambiar el plan y los pagos]] le das la parte de la suscripción. Solo la ofrece el Titular. <!-- verif: components/configuracion/panels/users-panel.tsx:655 -->
5. Para un Titular o un Profesional, el switch [[ui:Atiendo pacientes]] decide si tiene agenda propia, ve historias clínicas y aparece en el turnero. <!-- verif: components/configuracion/panels/users-panel.tsx:123,135,601 -->

> ojo: Pasar a alguien a un rol que no atiende, o apagarle [[ui:Atiendo pacientes]], pide antes reasignar sus turnos futuros, pacientes asignados y planes activos. El mensaje de confirmación te lo avisa. <!-- verif: components/configuracion/panels/users-panel.tsx:354,378,601 -->

> ojo: La Secretaría y Facturación nunca ven el turnero, el equipo ni el plan, aunque les des el permiso de Configuración. <!-- verif: lib/capabilities.ts:199,200 -->

> info: Cambiar a alguien a Administrador/a pide el código de la verificación en dos pasos. Si no la tenés activa, la app te manda a activarla. Mirá [[art:cuenta/verificacion-en-dos-pasos]]. <!-- verif: components/configuracion/panels/users-panel.tsx:366-368; components/account/step-up-modal.tsx:41 -->

> pedir: Tu propio rol y el del Titular no se cambian desde esta fila. Para pasar la titularidad, el Titular usa [[ui:Transferir titularidad]] en el menú de la otra persona. <!-- verif: components/configuracion/panels/users-panel.tsx:493,553 -->

captura: primeros-pasos-cambiar-rol-o-permisos-1 — El selector de rol de una fila del equipo.
captura: primeros-pasos-cambiar-rol-o-permisos-2 — La confirmación Cambiar rol con la descripción del rol nuevo.

## dar-de-baja-y-restaurar-del-equipo · Dar de baja y restaurar a alguien del equipo
<!-- meta: roles=Titular; donde=usuarios,archivados; requiere=-; modulo=-; vertical=-; buscar=dar de baja,sacar del equipo,suspender,archivar usuario,restaurar,se fue del consultorio,reactivar -->

Hay dos formas de cortar el acceso de alguien. **Suspender** es temporal: vuelve cuando lo reactivás. **Archivar** libera su lugar del plan y se puede deshacer desde Archivados. Nada se borra: los turnos, los pacientes y la historia quedan como estaban.

1. Abrí [[lugar:usuarios]], buscá a la persona y abrí el menú de acciones de su fila. <!-- verif: components/configuracion/panels/users-panel.tsx:829; lib/path-hints.ts:95 -->
2. Para un corte temporal, tocá [[ui:Suspender acceso]] y confirmá con [[ui:Suspender]]. Para reactivarlo, [[ui:Reactivar]]. <!-- verif: components/configuracion/panels/users-panel.tsx:496,435,495 -->
3. Para que se vaya del equipo, tocá [[ui:Archivar]] y confirmá. Libera su lugar del plan. <!-- verif: components/configuracion/panels/users-panel.tsx:500,477; lib/archive-copy.ts:11 -->
4. Para traerla de vuelta, abrí [[lugar:archivados]], elegí [[ui:Equipo]] y tocá [[ui:Restaurar]] en su fila. <!-- verif: lib/archive-types.ts:79; lib/archive-copy.ts:12; lib/path-hints.ts:99 -->
5. Confirmá con [[ui:Restaurar]]. Vuelve con el rol que tenía, sin «Co-titular» ni permisos delegados, y ocupa un lugar del plan. <!-- verif: components/configuracion/panels/archivados-logic.ts:51-53 -->

> ojo: Para archivar a un Profesional con turnos futuros o pacientes asignados, primero reasignalos. La app te muestra qué falta debajo de la fila. <!-- verif: components/configuracion/panels/users-panel.tsx:476 -->

> info: En [[ui:Archivar]] la confirmación dice «Se mueve a Archivados, en Configuración. Lo podés restaurar.» Si volvés a invitar a la misma persona, la invitación reutiliza su fila. <!-- verif: lib/archive-copy.ts:10; components/configuracion/panels/users-panel.tsx:470-472 -->

> pedir: Solo el Titular archiva y restaura al equipo. Si no ves [[lugar:archivados]], pedíselo al Titular. <!-- verif: components/configuracion/controls.tsx:178 -->

captura: primeros-pasos-dar-de-baja-y-restaurar-del-equipo-1 — El menú de acciones de una persona con Suspender acceso y Archivar.
captura: primeros-pasos-dar-de-baja-y-restaurar-del-equipo-2 — La pestaña Archivados con el filtro Equipo y el botón Restaurar.
captura: primeros-pasos-dar-de-baja-y-restaurar-del-equipo-3 — La confirmación de restaurar a una persona.

## nombrar-un-co-titular · Nombrar un co-titular
<!-- meta: roles=Titular; donde=usuarios; requiere=-; modulo=-; vertical=-; buscar=co-titular,cotitular,socio,segundo titular,mismas funciones,transferir titularidad -->

Un co-titular es un Profesional que tiene las mismas funciones que vos, menos la suscripción a la plataforma, transferir la titularidad y tocar tu cuenta. Sirve para un socio que administra el consultorio con vos.

1. Abrí [[lugar:usuarios]] y buscá al Profesional. Tiene que haber aceptado la invitación y no estar suspendido. <!-- verif: components/configuracion/panels/users-co-owner-logic.ts:75; lib/path-hints.ts:95 -->
2. Prendé el switch [[ui:Co-titular]] de su fila. <!-- verif: lib/roles.ts:72; components/configuracion/panels/users-panel.tsx:612-616 -->
3. Leé el mensaje de confirmación: incluye su matrícula, o avisa que no la cargó. Confirmá con [[ui:Hacer co-titular]]. <!-- verif: components/configuracion/panels/users-co-owner-logic.ts:94-102 -->
4. Para sacarle la marca, apagá el switch y confirmá con [[ui:Sacar co-titular]]. Sigue atendiendo con su agenda. <!-- verif: components/configuracion/panels/users-co-owner-logic.ts:87-91 -->

> info: Un co-titular puede exportar todos los datos del consultorio, con la historia clínica de los pacientes. «El plan y los pagos de la plataforma siguen siendo solo tuyos.» <!-- verif: components/configuracion/panels/users-co-owner-logic.ts:18,22,99 -->

> ojo: Solo se nombra co-titular a un Profesional. Si le cambiás el rol, la marca se apaga sola. <!-- verif: components/configuracion/panels/users-panel.tsx:356-357 -->

> pedir: Solo el Titular principal da o saca «Co-titular». Un co-titular ve a las demás personas del equipo, pero no cambia el rol de otro co-titular ni el del Titular. <!-- verif: components/configuracion/panels/users-co-owner-logic.ts:29,32,75 -->

captura: primeros-pasos-nombrar-un-co-titular-1 — La fila de un Profesional con el switch Co-titular.
captura: primeros-pasos-nombrar-un-co-titular-2 — La confirmación Hacer co-titular con la matrícula.

## datos-y-logo-del-consultorio · Cargar los datos y el logo del consultorio
<!-- meta: roles=Titular; donde=general; requiere=-; modulo=-; vertical=-; buscar=nombre del consultorio,logo,razon social,cuit,contacto,telefono,whatsapp,email del consultorio,tipo de consultorio -->

Los datos del consultorio salen en el turnero, el sitio y los PDF de las fichas. El logo sale en el membrete de las fichas.

1. Abrí [[lugar:general]]. <!-- verif: lib/path-hints.ts:82 -->
2. En [[ui:Datos]] cargá [[ui:Nombre del consultorio]], [[ui:Razón social]] y [[ui:CUIT / Identificador fiscal]], y tocá [[ui:Guardar cambios]]. <!-- verif: components/configuracion/panels/general-panel.tsx:303,314,316,317,372 -->
3. En [[ui:Contacto]] cargá [[ui:Teléfono]], [[ui:WhatsApp]] y [[ui:Email del consultorio]], y tocá [[ui:Guardar contacto]]. El teléfono y el WhatsApp los ven los pacientes. <!-- verif: components/configuracion/panels/clinic-contact-card.tsx:51,52,64,327,339,352 -->
4. En [[ui:Marca]], buscá [[ui:Logo del consultorio]] y tocá [[ui:Subir imagen]]. Aceptamos PNG o JPG de hasta 1 MB. <!-- verif: components/configuracion/panels/general-panel.tsx:393; components/configuracion/panels/fichas-settings-copy.ts:12,26; lib/file-sniff.ts:190 -->
5. Para sacar o cambiar el logo usá [[ui:Quitar]] o [[ui:Cambiar imagen]]. <!-- verif: components/configuracion/panels/fichas-settings-copy.ts:27,28 -->

> info: El email del consultorio no se publica en el sitio. El teléfono y el WhatsApp sí. <!-- verif: components/configuracion/panels/clinic-contact-card.tsx:52,56 -->

> ojo: El [[ui:Tipo de consultorio]] se lee pero no se cambia desde acá. Para cambiarlo, escribí a soporte. Mirá [[art:cuenta/escribirle-a-soporte]]. <!-- verif: components/configuracion/panels/general-panel.tsx:401-409 -->

> pedir: Estos datos los cambia el Titular, o el co-titular. Si no ves [[lugar:general]], pedíselo al Titular. <!-- verif: components/configuracion/controls.tsx:151 -->

captura: primeros-pasos-datos-y-logo-del-consultorio-1 — La tarjeta Datos con nombre, razón social y CUIT.
captura: primeros-pasos-datos-y-logo-del-consultorio-2 — La tarjeta Contacto con teléfono, WhatsApp y email.
captura: primeros-pasos-datos-y-logo-del-consultorio-3 — La tarjeta Marca con el logo cargado.

## sedes-y-salas · Cargar sedes y salas
<!-- meta: roles=Titular; donde=sedes; requiere=-; modulo=salas; vertical=-; buscar=sede,sala,box,consultorio fisico,otra direccion,sucursal,sede principal,archivar sede -->

Una sede es un lugar donde atienden. Cada franja de horario de un profesional va en una sede. Una sala es un consultorio, un box o un gimnasio dentro de una sede.

1. Abrí [[lugar:sedes]] y tocá [[ui:Nueva sede]]. <!-- verif: lib/path-hints.ts:83; components/configuracion/panels/locations-panel.tsx:203-204 -->
2. Completá [[ui:Nombre]], [[ui:Dirección]], [[ui:Ciudad]] y [[ui:Provincia]], y tocá [[ui:Guardar]]. <!-- verif: components/configuracion/panels/locations-panel.tsx:489,498,519,522,561 -->
3. Para elegir cuál es la sede principal, abrí el menú de otra sede y tocá [[ui:Hacer principal]]. La principal es la que muestra los turnos y el horario que no tienen sede. <!-- verif: components/configuracion/panels/locations-panel.tsx:137-138,275 -->
4. Para cargar salas, abrí las salas de la sede, tocá [[ui:Nueva sala]], completá [[ui:Nombre]] y [[ui:Tipo]], y guardá. <!-- verif: components/configuracion/panels/rooms-section.tsx:77,539,547 -->
5. Después, en el horario de cada profesional elegís la sede y la sala de cada franja. Mirá [[art:agenda/dias-y-horarios]].

> plan: Las salas vienen con los planes Consultorio, Clínica y Libre. <!-- verif: lib/tenant-modules.ts:313 -->

> ojo: Para archivar una sede no puede tener turnos futuros ni horarios asignados: la app te muestra qué lo impide. [[ui:Archivar]] la saca de la agenda y del turnero, junto con sus salas, y se restaura desde [[lugar:archivados]]. <!-- verif: components/configuracion/panels/locations-panel.tsx:153,412 -->

> pedir: Las sedes las maneja el Titular o quien tenga el permiso de Configuración. <!-- verif: components/configuracion/controls.tsx:152 -->

captura: primeros-pasos-sedes-y-salas-1 — La lista de sedes con la principal marcada.
captura: primeros-pasos-sedes-y-salas-2 — El formulario Nueva sede.
captura: primeros-pasos-sedes-y-salas-3 — Las salas de una sede con el botón Nueva sala.

## crear-tu-consultorio · Crear tu cuenta y tu consultorio
<!-- extra: no está en los 84 del diseño; propuesta de slug nuevo para AYU-K -->
<!-- meta: roles=Titular; donde=publico:alta; requiere=-; modulo=-; vertical=-; buscar=registrarme,crear cuenta,alta,empezar,prueba gratis,30 dias,confirmar email,google,ya tengo cuenta,alta asistida -->

El alta tiene dos partes: primero la cuenta, que se confirma por email, y después los datos del consultorio. La prueba gratis arranca cuando creás el consultorio y no pide medio de pago.

1. Entrá en [[lugar:publico:alta]]. Podés usar [[ui:Continuar con Google]] o tu email. <!-- verif: components/screens/signup-screen.tsx:101; components/auth/social-buttons.tsx:45; components/screens/auth-feedback.ts:128 -->
2. Con email, completá [[ui:Nombre y apellido]], [[ui:Email]] y [[ui:Contraseña]] (8 caracteres como mínimo, con una letra y un número). <!-- verif: components/screens/signup-screen.tsx:130,141,157-159 -->
3. Tildá la casilla de los Términos y condiciones y la Política de privacidad, y tocá [[ui:Crear cuenta]]. <!-- verif: components/legal/legal-accept.tsx:59-68; components/screens/signup-screen.tsx:168 -->
4. La pantalla dice [[ui:Revisá tu email]]. Abrí el mail «Confirmá tu email», tocá [[ui:Confirmar mi email]] y vas a seguir con el alta. Podés abrirlo desde el celular. <!-- verif: components/screens/signup-screen.tsx:257; lib/email/templates.ts:428,431,433 -->
5. Cargá los datos del consultorio. Mirá [[art:primeros-pasos/armar-tu-consultorio-paso-a-paso]].

> info: El link del mail vale 1 hora. Si venció o no llegó, tocá [[ui:Reenviar el email]]. Si te equivocaste de email, tocá [[ui:Volver]] y escribilo de nuevo. <!-- verif: lib/email/templates.ts:73; components/screens/signup-screen.tsx:273,286-287 -->

> info: Con Google la cuenta ya viene confirmada y seguís directo al alta. En ese caso, la casilla de los Términos aparece en el paso Consultorio, porque no pasaste por el formulario. <!-- verif: components/screens/signup-screen.tsx:107; components/onboarding/steps-basic.tsx:313-318 -->

> info: Si ya tenés una cuenta con ese email, la pantalla es la misma, pero no se crea nada: te llega un mail «Ya tenés una cuenta» con [[ui:Ingresar]] y [[ui:Recuperar contraseña]]. <!-- verif: lib/email/templates.ts:481,484,490,491 -->

> info: Cuando creás el consultorio arranca la prueba gratis, hoy de 30 días: la pantalla del alta dice cuántos son. Si atendés pacientes, es del plan Individual; si solo organizás el consultorio, del plan Consultorio. Los días los carga Plataforma en el catálogo de planes. Mirá [[art:cuenta/plan-uso-y-suscripcion]]. <!-- verif: lib/onboarding.ts:313-345; lib/saas-plans-logic.ts:28 -->

> info: Si el alta está en modo asistido, la pantalla dice «Escribinos para sumar tu consultorio»: no hay formulario y el equipo te da de alta. Tocá [[ui:Escribinos]] para abrir el formulario de contacto. <!-- verif: components/screens/signup-screen.tsx:227,231; lib/onboarding-logic.ts:349-352 -->

> info: Si te invitaron a un equipo, no necesitás crear consultorio: abrí el link del mail. Mirá [[art:primeros-pasos/entrar-desde-la-invitacion]]. <!-- verif: components/screens/signup-screen.tsx:234 -->

captura: primeros-pasos-crear-tu-consultorio-1 — El formulario Creá tu consultorio con las opciones de Google y email.
captura: primeros-pasos-crear-tu-consultorio-2 — La pantalla Revisá tu email.
captura: primeros-pasos-crear-tu-consultorio-3 — El mail de confirmación abierto en el celular.

## armar-tu-consultorio-paso-a-paso · Armar tu consultorio paso a paso
<!-- extra: no está en los 84 del diseño; propuesta de slug nuevo para AYU-K -->
<!-- meta: roles=Titular; donde=app:onboarding; requiere=-; modulo=-; vertical=-; buscar=onboarding,alta del consultorio,pasos,atiendo pacientes,no atiendo,tipo de consultorio,sede,horario,servicios,obras sociales,equipo,tu consultorio esta listo -->

Después de confirmar el email, un asistente te lleva por 8 pasos. Podés volver atrás, salir y retomar: lo que ya cargaste queda guardado y el asistente continúa donde lo dejaste. En el riel de la izquierda (o arriba, en el celular) ves en qué paso estás.

1. **Consultorio.** En [[ui:Nombre del consultorio]] escribí el nombre. Elegí [[ui:Tu dirección]] (mirá [[art:primeros-pasos/elegir-la-direccion-publica]]), el [[ui:Tipo de consultorio]] y respondé [[ui:¿Atendés pacientes?]]. Tocá [[ui:Crear consultorio]]. <!-- verif: components/onboarding/steps-basic.tsx:183,236,267,322; components/onboarding/slug-field.tsx:142 -->
2. **Sede.** Cargá la [[ui:Dirección]], la [[ui:Ciudad o localidad]] y la [[ui:Provincia]] de tu sede principal. Si atendés en más de un lugar, las otras se suman después. <!-- verif: components/onboarding/steps-agenda.tsx:108,118,125,158 -->
3. **Horario.** Elegí cuándo [[ui:Abre]] y cuándo [[ui:Cierra]] el consultorio y cada cuántos minutos son los turnos ([[ui:Turnos cada]]: 15, 30 minutos o 1 hora). <!-- verif: components/onboarding/steps-basic.tsx:389,396,404,416; lib/tenant-settings-constants.ts:17 -->
4. **Tu horario** (solo si atendés). Marcá los días que atendés vos y ajustá las franjas. Con [[ui:Copiar a los demás]] repetís un día en el resto. <!-- verif: components/onboarding/steps-agenda.tsx:274,321 -->
5. **Servicios.** Elegí uno del catálogo o escribí el [[ui:Nombre del servicio]], la [[ui:Duración]] (de a 15 minutos), el [[ui:Precio particular]] y los [[ui:Pacientes a la vez]]. Tocá [[ui:Agregar servicio]]. Necesitás al menos uno para seguir. <!-- verif: components/onboarding/steps-catalog.tsx:172,176,182,190,206,214; components/onboarding/steps-catalog.tsx:53 -->
6. **Obras sociales.** [[ui:Particular]] ya está creada. Buscá las obras sociales o prepagas con las que trabajás, cargá el [[ui:Copago]] y tocá [[ui:Agregar obra social]]. Seguí con [[ui:Seguir solo con Particular]] si no trabajás con ninguna. <!-- verif: components/onboarding/steps-catalog.tsx:370,460,464,479 -->
7. **Equipo (opcional).** Invitá a otros profesionales o a quien te ayuda con la agenda con [[ui:Invitar]], o tocá [[ui:Ahora no]]. <!-- verif: components/onboarding/step-team.tsx:127,172,187 -->
8. **Listo.** Revisá el resumen y tocá [[ui:Ir a mi agenda]]. Cada fila tiene [[ui:Editar]] o [[ui:Completar]]. <!-- verif: components/onboarding/steps-basic.tsx:523,558,567 -->

> info: Si respondés «No, organizo el consultorio», no tenés agenda propia ni ves historias clínicas: el asistente saltea [[ui:Tu horario]], te pide invitar a quienes atienden y termina en [[ui:Ir al panel]]. Lo podés cambiar después. <!-- verif: components/onboarding/steps-basic.tsx:62-69,567; components/onboarding/steps-agenda.tsx:273 -->

> info: Los turnos online arrancan apagados. Prendelos cuando termines el alta. Mirá [[art:turnero-y-sitio/prender-el-turnero]]. <!-- verif: components/onboarding/steps-basic.tsx:305-309 -->

> info: Todo lo que cargás acá se ajusta después en [[lugar:general]], [[lugar:sedes|corto]], [[lugar:servicios|corto]], [[lugar:obras-sociales|corto]] y [[lugar:usuarios|corto]]. <!-- verif: components/onboarding/steps-basic.tsx:523; lib/path-hints.ts:82,83,88,89,95 -->

captura: primeros-pasos-armar-tu-consultorio-paso-a-paso-1 — El paso Consultorio con el tipo de consultorio y la pregunta ¿Atendés pacientes?
captura: primeros-pasos-armar-tu-consultorio-paso-a-paso-2 — El paso Servicios con un servicio cargado.
captura: primeros-pasos-armar-tu-consultorio-paso-a-paso-3 — El paso Listo con el resumen y el botón Ir a mi agenda.

## elegir-la-direccion-publica · Elegir la dirección pública de tu consultorio
<!-- extra: no está en los 84 del diseño; propuesta de slug nuevo para AYU-K -->
<!-- meta: roles=Titular; donde=app:onboarding; requiere=-; modulo=-; vertical=-; buscar=direccion,slug,url del consultorio,link,tu direccion,ya la usa otro consultorio,reservada,sugerencias,pagina del consultorio -->

La dirección pública es el link de la página de tu consultorio. Tu nombre queda tal cual lo escribís: no le agregamos nada.

1. En el paso Consultorio, mirá el campo [[ui:Tu dirección]]. Mientras no la toques, sale del nombre del consultorio. <!-- verif: components/onboarding/slug-field.tsx:142,170 -->
2. Esperá un momento: la app revisa si está libre. Si lo está, dice «Libre. La página de tu consultorio va a estar en» y la dirección entera. <!-- verif: components/onboarding/slug-field.tsx:177 -->
3. Si querés otra, escribila: usá de 3 a 40 letras, números o guiones. <!-- verif: lib/onboarding-logic.ts:144 -->
4. Si la dirección está tomada, la app dice «Esa dirección ya la usa otro consultorio. Elegí otra.» y ofrece 2 o 3 opciones libres. Tocá una y se completa el campo. <!-- verif: lib/onboarding-logic.ts:142; components/onboarding/slug-field.tsx:196-199 -->
5. Cuando esté libre, tocá [[ui:Crear consultorio]]. <!-- verif: components/onboarding/steps-basic.tsx:322 -->

> info: Algunas direcciones están reservadas para páginas del sitio, como «precios», «ayuda» o «kinesiologia». Si tu nombre cae en una, la app dice «Esa dirección está reservada para una página del sitio. Elegí otra.» y sugiere alternativas, por ejemplo con «-consultorio» al final. <!-- verif: lib/onboarding-logic.ts:143,54,62 -->

> ojo: La dirección se elige al crear el consultorio. Después no se cambia desde el alta. Si necesitás cambiarla, escribí a soporte. Mirá [[art:cuenta/escribirle-a-soporte]]. <!-- verif: components/onboarding/steps-basic.tsx:92 -->

> info: Tus pacientes ven esa dirección en el turnero y, si lo publicás, en el sitio web del consultorio. Mirá [[art:turnero-y-sitio/publicar-el-sitio-web]].

captura: primeros-pasos-elegir-la-direccion-publica-1 — El campo Tu dirección con el aviso Libre.
captura: primeros-pasos-elegir-la-direccion-publica-2 — El campo Tu dirección con el aviso de dirección tomada y las sugerencias.
