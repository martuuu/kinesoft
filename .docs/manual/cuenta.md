---
area: cuenta
titulo: Cuenta y seguridad
estado: relevado
---
# Cuenta y seguridad

## mi-perfil · Mi perfil: foto, matrícula y firma
<!-- meta: roles=Titular,Profesional,Secretaría,Facturación; donde=mi-perfil; requiere=-; modulo=-; vertical=-; buscar=foto,avatar,matricula,firma,titulo,mn,mp,presentacion,mi perfil -->

Lo tuyo, para todos tus consultorios: tu foto, tu matrícula y cómo firmás. «Mi perfil» no es «Mi perfil público», que es tu página en el directorio. Mirá [[art:cuenta/mi-perfil-publico]].

1. Abrí [[lugar:mi-perfil]] desde el menú de tu cuenta (arriba a la derecha) o desde [[ui:Más]] en el celular. <!-- verif: lib/path-hints.ts:76; components/layout/topbar-account-menu-panel.tsx:124; components/layout/mobile-nav-drawer.tsx:143,236 -->
2. En [[ui:Tu foto]] tocá [[ui:Subir foto]] (o [[ui:Cambiar foto]]). Aceptamos PNG o JPG de hasta 1 MB y la achicamos a 512 × 512 antes de subirla. <!-- verif: components/configuracion/panels/mi-agenda-logic.ts:535,541,542,540; lib/user-photo-logic.ts:52 -->
3. Para sacarla, tocá [[ui:Quitar foto]]. Deja de verse en la app y en todos tus consultorios. <!-- verif: components/configuracion/panels/mi-agenda-logic.ts:545,548 -->
4. Si atendés, en [[ui:Matrícula]] elegí el [[ui:Tipo de matrícula]] (nacional o provincial), escribí el [[ui:Número de matrícula]] y, si es provincial, la [[ui:Provincia]]. Tocá [[ui:Guardar]]. <!-- verif: lib/user-license-logic.ts:42,47,49,50,51,53,56 -->
5. En [[ui:Cómo sale en tus fichas y en el turnero]] cargá la [[ui:Matrícula impresa]] tal como la querés ver, por ejemplo «MN 12345». Con [[ui:Usar]] y tu matrícula la copiás del campo de arriba. <!-- verif: lib/user-license-logic.ts:75,78,79,81 -->
6. En [[ui:Cómo firmás]] elegí tu [[ui:Título]] y subí la imagen de tu [[ui:Firma]] con [[ui:Subir imagen]]: sale al pie de cada ficha tuya en el PDF. <!-- verif: components/configuracion/panels/fichas-settings-copy.ts:14,17,24,26,25 -->

> info: La foto y la matrícula son tuyas y valen en todos tus consultorios. La matrícula la ve el Titular, y no se publica. <!-- verif: lib/user-license-logic.ts:44,46 -->

> info: El switch [[ui:Mostrar mi foto en el turnero y en el sitio del consultorio]] solo aparece si atendés. <!-- verif: components/configuracion/panels/mi-agenda-logic.ts:551; components/configuracion/panels/mi-perfil-panel.tsx:12-14 -->

> plan: «Cómo firmás» aparece solo si tu plan incluye las fichas clínicas. <!-- verif: components/configuracion/panels/mi-perfil-panel.tsx:27-28 -->

> info: Si atendés, también ves [[ui:Presentación para el sitio]]: unas líneas tuyas para el sitio web del consultorio, de este consultorio solamente. <!-- verif: lib/practitioner-self-settings-schemas.ts:23,25 -->

captura: cuenta-mi-perfil-1 — Mi perfil con la tarjeta Tu foto y el botón Subir foto.
captura: cuenta-mi-perfil-2 — La tarjeta Matrícula con el tipo y el número cargados.
captura: cuenta-mi-perfil-3 — La tarjeta Cómo firmás con el título y la firma.

## verificacion-en-dos-pasos · Activar la verificación en dos pasos
<!-- meta: roles=Titular,Profesional,Secretaría,Facturación; donde=seguridad; requiere=-; modulo=-; vertical=-; buscar=2fa,dos pasos,verificacion,codigo,authenticator,codigos de recuperacion,seguridad,google authenticator -->

Con la verificación en dos pasos, además de la contraseña, la app te pide un código de 6 números cuando hacés algo delicado, como cambiar de plan, dar permisos o exportar los datos. Podés usar una app de autenticación, un código por email o los dos.

1. Abrí [[lugar:seguridad]] y buscá el bloque [[ui:Verificación en dos pasos]]. <!-- verif: lib/path-hints.ts:77; components/account/security-settings.tsx:74 -->
2. Para usar una app, tocá [[ui:Activar con una app]] en [[ui:App de autenticación]]. Escaneá el código QR con tu app (Google Authenticator, 1Password, Authy…). Si no podés escanearlo, cargá a mano el código que aparece debajo. <!-- verif: components/account/security-settings.tsx:207,209,336,351,366 -->
3. Escribí el código de 6 números que te muestra la app y tocá [[ui:Activar]]. <!-- verif: components/account/security-settings.tsx:387 -->
4. Para recibir el código por email, tocá [[ui:Activar por email]] en [[ui:Código por email]], escribí el código que te llega a tu casilla (vence en 10 minutos) y tocá [[ui:Activar]]. Si no te llegó, [[ui:Mandame otro código]]. <!-- verif: components/account/security-settings.tsx:221,447,455,460,463 -->
5. Guardá los [[ui:Guardá tus códigos de recuperación]]: sirven si perdés el teléfono o no te llega el mail, y cada uno se usa una sola vez. Copialos con [[ui:Copiar]] y tocá [[ui:Listo, los guardé]]. <!-- verif: components/account/security-settings.tsx:477,480,515,518 -->

> ojo: Los códigos de recuperación no se vuelven a mostrar. Guardalos en tu gestor de contraseñas o imprimilos. Si perdés los códigos, tocá [[ui:Generar códigos nuevos]]: los anteriores dejan de servir. <!-- verif: components/account/security-settings.tsx:481,244,160 -->

> info: Cuando hacés algo delicado, la app te pide el código una vez y lo recuerda 10 minutos. Si todavía no activaste la verificación, dice «Activá la verificación en dos pasos para hacer este cambio.» <!-- verif: lib/two-factor-step-up.ts:36; components/account/step-up-modal.tsx:41 -->

> info: Para desactivar un método tocá [[ui:Desactivar]] en su fila. Mientras te quede otro método activo, seguís protegido. <!-- verif: components/account/security-settings.tsx:213,126-129 -->

captura: cuenta-verificacion-en-dos-pasos-1 — El bloque Verificación en dos pasos con los dos métodos disponibles.
captura: cuenta-verificacion-en-dos-pasos-2 — El código QR y el campo del código de 6 números.
captura: cuenta-verificacion-en-dos-pasos-3 — Los códigos de recuperación con el botón Copiar.

## cambiar-contrasena-o-email · Cambiar tu contraseña o tu email
<!-- meta: roles=Titular,Profesional,Secretaría,Facturación; donde=seguridad; requiere=-; modulo=-; vertical=-; buscar=cambiar contraseña,olvide mi contraseña,cambiar email,email de acceso,mail de acceso,contraseña nueva,entro con google -->

La contraseña y el email con el que entrás se cambian en [[lugar:seguridad]], dentro del bloque [[ui:Acceso]]. <!-- verif: lib/path-hints.ts:77; components/account/security-settings.tsx:73 -->

1. En [[ui:Contraseña]] tocá [[ui:Cambiar contraseña]]. <!-- verif: components/account/password-card.tsx:31,33 -->
2. Escribí tu [[ui:Contraseña actual]] y la [[ui:Contraseña nueva]]: al menos 8 caracteres, con una letra y un número. <!-- verif: components/account/password-card.tsx:35,36,37 -->
3. Tocá [[ui:Guardar contraseña]]. Cerramos tu sesión en los otros dispositivos y seguís con esta. <!-- verif: components/account/password-card.tsx:38; lib/account-security-types.ts:93 -->
4. Para cambiar el email, en [[ui:Email de acceso]] tocá [[ui:Cambiar email]]. <!-- verif: components/account/email-card.tsx:26,28 -->
5. Escribí el [[ui:Email nuevo]] y [[ui:Tu contraseña actual]], y tocá [[ui:Mandar link]]. <!-- verif: components/account/email-card.tsx:30,31,33 -->
6. Abrí el link que te llega al email nuevo para confirmarlo. Vence en una hora. Hasta que lo confirmes, seguís entrando con el email de siempre. <!-- verif: components/account/email-card.tsx:32,38 -->

> info: Si cambiaste de idea, mientras el link esté pendiente tocá [[ui:Cancelar el cambio]]. <!-- verif: components/account/email-card.tsx:40 -->

> info: Si te olvidaste la contraseña y no podés entrar, usá «Pedir un link para crear una contraseña nueva» desde la pantalla de ingreso. <!-- verif: components/screens/login-screen.tsx:111 -->

> info: Si entrás con Google y nunca creaste una contraseña, en [[ui:Contraseña]] tocá [[ui:Mandame el link]] y te llega un mail para crearla. <!-- verif: components/account/password-card.tsx:44,46,48 -->

> ojo: Si entrás con Google, tu email de acceso es el de esa cuenta y no se cambia desde acá. Si entrás al portal como paciente con el mismo email, escribí a soporte para cambiarlo. <!-- verif: lib/account-security-types.ts:95,97 -->

> ojo: Si la contraseña actual no es correcta, no se cambia nada. Si tenés la verificación en dos pasos activa, la app te pide el código antes. Mirá [[art:cuenta/verificacion-en-dos-pasos]]. <!-- verif: lib/account-security-types.ts:88; components/account/sessions-card.tsx:69 -->

captura: cuenta-cambiar-contrasena-o-email-1 — El bloque Acceso con el email y la contraseña.
captura: cuenta-cambiar-contrasena-o-email-2 — El formulario Cambiar contraseña.
captura: cuenta-cambiar-contrasena-o-email-3 — El aviso del link pendiente para confirmar el email nuevo.

## avisos-en-el-celular-y-la-compu · Recibir avisos en el celular y en la compu
<!-- meta: roles=Titular,Profesional,Secretaría; donde=avisos; requiere=avisosPush; modulo=-; vertical=-; buscar=notificaciones,avisos,push,celular,compu,notificacion de prueba,llego mi paciente,turno nuevo,dispositivos -->

Los avisos te llegan al dispositivo donde los activás, aunque no tengas la app abierta: un turno nuevo, un turno cancelado o movido, o que llegó tu paciente. No muestran el nombre del paciente, porque se ven en la pantalla bloqueada.

1. Abrí [[lugar:avisos]]. <!-- verif: lib/path-hints.ts:78 -->
2. En [[ui:Este dispositivo]] tocá [[ui:Activar en este dispositivo]] y aceptá el permiso que te pide el navegador. <!-- verif: components/configuracion/panels/mi-agenda-logic.ts:161,162 -->
3. Tocá [[ui:Probar notificación]] para confirmar que llega. <!-- verif: components/configuracion/panels/mi-agenda-logic.ts:165,166 -->
4. En [[ui:Avisos en tus dispositivos]] prendé o apagá cada aviso: [[ui:Turno nuevo para vos]], [[ui:Turno cancelado o movido]], [[ui:Llegó tu paciente]] y [[ui:Paciente nuevo]]. <!-- verif: components/configuracion/panels/avisos-logic.ts:19,33,37,41,45 -->
5. Para ver y sacar los dispositivos, mirá [[ui:Dispositivos con avisos]] y tocá [[ui:Quitar]] en el que ya no usás. <!-- verif: components/configuracion/panels/mi-agenda-logic.ts:167,172 -->

> info: Los avisos de cada dispositivo se activan por separado. Activá los avisos en el celular y también en la compu si querés recibirlos en los dos. <!-- verif: components/configuracion/panels/avisos-logic.ts:16,20 -->

> ojo: En iPhone y iPad las notificaciones funcionan con la app instalada: tocá Compartir y después Agregar a inicio, y activá los avisos desde la app. Mirá [[art:cuenta/instalar-la-app-en-el-celular]]. <!-- verif: components/configuracion/panels/mi-agenda-logic.ts:184-186 -->

> ojo: Si el navegador bloqueó las notificaciones de este sitio, permitilas desde el candado junto a la dirección y volvé a tocar [[ui:Activar en este dispositivo]]. <!-- verif: components/configuracion/panels/mi-agenda-logic.ts:162,190-192 -->

> info: Si sos profesional, en [[ui:Turnos online]] también elegís si te avisamos cuando un paciente reserva con vos desde el turnero. <!-- verif: components/configuracion/panels/avisos-logic.ts:21,22 -->

> info: Los avisos por WhatsApp a los pacientes son otra cosa y los configura el Titular. Mirá [[art:turnero-y-sitio/avisos-por-whatsapp]].

> info: Esta función aparece cuando la plataforma tiene activados los avisos del navegador. Si no está activa, la pestaña dice «Los avisos en el celular y la compu todavía no están disponibles.» <!-- verif: components/configuracion/panels/mi-agenda-logic.ts:180 -->

captura: cuenta-avisos-en-el-celular-y-la-compu-1 — La pestaña Avisos con el botón Activar en este dispositivo.
captura: cuenta-avisos-en-el-celular-y-la-compu-2 — La lista de avisos con sus switches.
captura: cuenta-avisos-en-el-celular-y-la-compu-3 — Dispositivos con avisos y el botón Quitar.

## apariencia · Cambiar los colores, la vista y la barra
<!-- meta: roles=Titular,Profesional,Secretaría,Facturación; donde=app:apariencia; requiere=-; modulo=-; vertical=-; buscar=apariencia,paleta,colores,modo tablet,barra lateral,barra superior,vista semanal,sabado,domingo,barra inferior,diseño de pantalla -->

La Apariencia es solo tuya: cambia cómo ves la app en este dispositivo, no lo que ven los demás.

1. Abrí [[ui:Apariencia]] desde el menú de tu cuenta, arriba a la derecha. En el celular está en [[ui:Más]]. <!-- verif: components/layout/topbar-account-menu-panel.tsx:95; components/layout/mobile-nav-drawer.tsx:143,204 -->
2. En [[ui:Paleta]] elegí los colores. <!-- verif: components/layout/tweaks-panel.tsx:250 -->
3. En la compu, en [[ui:Navegación]] elegí [[ui:Barra lateral]] o [[ui:Barra superior]], y con [[ui:Barra lateral contraída]] la dejás angosta. <!-- verif: components/layout/tweaks-panel.tsx:299,304,305,313 -->
4. En el celular, en [[ui:Barra inferior]] elegís el estilo ([[ui:Fija]] o [[ui:Flotante]]) y si se oculta al scrollear. <!-- verif: components/layout/tweaks-panel.tsx:285,387,388,392 -->
5. En [[ui:Vista semanal de la agenda]] activá [[ui:Mostrar sábado]] y [[ui:Mostrar domingo]]. <!-- verif: components/layout/tweaks-panel.tsx:321,337,343 -->
6. En [[ui:Diseño de pantalla]] elegí [[ui:Automático]] o [[ui:Tablet]]. Se guarda solo en este dispositivo. <!-- verif: components/layout/tweaks-panel.tsx:434,417,418,440 -->
7. Si trabajás en recepción, en [[ui:Recepción]] elegís cómo ves la agenda del día. <!-- verif: components/layout/tweaks-panel.tsx:459,49-51 -->

> info: En la agenda de recepción las opciones son [[ui:Tablero]], [[ui:Lista y panel]] y [[ui:Flujo]]. <!-- verif: components/layout/tweaks-panel.tsx:49,50,51 -->

> info: Las opciones cambian según el dispositivo: el celular no tiene [[ui:Navegación]] ni [[ui:Diseño de pantalla]], y la compu no tiene [[ui:Barra inferior]]. <!-- verif: components/layout/tweaks-panel.tsx:229-234 -->

> info: [[ui:Recepción]] aparece solo si tu consultorio tiene la Sala de espera y vos podés operar la recepción. <!-- verif: components/layout/tweaks-panel.tsx:243,459 -->

captura: cuenta-apariencia-1 — El panel Apariencia en la compu con la paleta y la navegación.
captura: cuenta-apariencia-2 — La hoja Apariencia en el celular con la barra inferior.

## instalar-la-app-en-el-celular · Instalar la app en el celular
<!-- meta: roles=Titular,Profesional,Secretaría,Facturación; donde=app:configuracion; requiere=-; modulo=-; vertical=-; buscar=instalar,app,pwa,icono,agregar a inicio,pantalla de inicio,celular,iphone,android,sin barra del navegador -->

Instalada, Consultorio Online se abre como una app, con ícono propio y sin la barra del navegador. No necesitás una tienda de aplicaciones.

1. En el celular, abrí [[ui:Más]] y tocá [[ui:Instalar la app]]. En la compu, la entrada está en el menú de tu cuenta. <!-- verif: lib/pwa-install-core.ts:32-35; components/layout/topbar-account-menu-panel.tsx:100; components/layout/mobile-nav-drawer.tsx:143,207 -->
2. La guía abre en la pestaña de tu dispositivo: [[ui:Android]], [[ui:iPhone y iPad]], [[ui:Windows]], [[ui:Mac (Chrome o Edge)]], [[ui:Mac (Safari)]], [[ui:Firefox]] o [[ui:Desde otra app]]. Seguí los pasos de la lista. <!-- verif: lib/pwa-install.ts:86-92,300 -->
3. Si tu navegador puede instalarla directo, tocá [[ui:Instalar]]. <!-- verif: lib/pwa-install.ts:294,299 -->
4. Si desde ese navegador no se puede instalar, tocá [[ui:Copiar el link]] y pegalo en Chrome, Edge o Safari. <!-- verif: lib/pwa-install.ts:296,301 -->
5. Cuando termines, tocá [[ui:Ya la instalé]] y abrí la app desde su ícono. Si querés dejarlo para después, tocá [[ui:Ahora no]]. <!-- verif: lib/pwa-install.ts:297,298,305 -->

> info: En iPhone y iPad hay que abrir el link desde Safari. Los avisos del celular recién funcionan con la app instalada. Mirá [[art:cuenta/avisos-en-el-celular-y-la-compu]]. <!-- verif: components/configuracion/panels/mi-agenda-logic.ts:184-186 -->

> info: Si ya instalaste la app, la entrada [[ui:Instalar la app]] no aparece. <!-- verif: components/layout/install-entry.tsx:4-16 -->

captura: cuenta-instalar-la-app-en-el-celular-1 — La entrada Instalar la app en Más, en el celular.
captura: cuenta-instalar-la-app-en-el-celular-2 — La guía con la pestaña iPhone y iPad.

## plan-uso-y-suscripcion · Ver tu plan, tu uso y cómo pagar la suscripción
<!-- meta: roles=Titular; donde=plan,facturacion; requiere=-; modulo=-; vertical=-; buscar=plan,suscripcion,facturacion,cuanto uso,cupos,cambiar de plan,prueba gratis,saldo,informar pago,comprobante,debito automatico,mercado pago,baja,solo lectura -->

«Plan» acá es el plan de Consultorio Online, no un plan de tratamiento ni el de la obra social. [[lugar:plan]] te muestra qué plan tenés y cuánto usás. [[lugar:facturacion]] muestra lo que pagás. <!-- verif: lib/path-hints.ts:97,98 -->

1. Abrí [[lugar:plan]]. Ves [[ui:Plan]], [[ui:Estado]], [[ui:Usuarios del plan]] e [[ui:Incluye]]. <!-- verif: components/configuracion/panels/plan-usage-panel.tsx:167,176,199,227 -->
2. En [[ui:Estado]] mirás si estás [[ui:En prueba]], [[ui:Activa]], con [[ui:Pago pendiente]] o [[ui:Cancelada]]. En la prueba, la pantalla dice hasta cuándo no se cobra nada. <!-- verif: components/configuracion/panels/plan-usage-panel.tsx:98,99,100,101,176; components/configuracion/panels/billing-panel.tsx:164 -->
3. Para cambiar de plan, tocá [[ui:Cambiar de plan]]. Te pide el código de la verificación en dos pasos. Mirá [[art:cuenta/verificacion-en-dos-pasos]]. <!-- verif: components/configuracion/panels/plan-usage-panel.tsx:162; components/account/step-up-modal.tsx:41 -->
4. Para ver tus cargos y pagos, abrí [[lugar:facturacion]]: [[ui:Saldo]], [[ui:Próximo cargo]], [[ui:Cargos]] y [[ui:Pagos]]. <!-- verif: components/configuracion/panels/billing-panel.tsx:191,196,234,270 -->
5. Si pagás por transferencia, mirá [[ui:Transferí a:]] para los datos, pagá y tocá [[ui:Informar pago]] con el comprobante. Después podés abrir [[ui:Ver comprobante]]. Lo revisamos y te avisamos por mail. <!-- verif: components/configuracion/panels/billing-panel.tsx:178,215,311,204 -->
6. Con débito automático, en [[ui:Cómo pagás]] elegís [[ui:Débito automático con Mercado Pago]], [[ui:Mercado Pago cada mes]] o [[ui:Transferencia]]. Cada cargo impago tiene [[ui:Pagar con Mercado Pago]]. <!-- requiere: suscripcionMp --> <!-- verif: lib/saas-billing-view.ts:361,363,364,365,374 -->
7. Para dejar la suscripción, tocá [[ui:Dar de baja la suscripción]]; con [[ui:Deshacer baja]] o [[ui:Reactivar suscripción]] la retomás. Con la baja, el consultorio queda en solo lectura. <!-- requiere: suscripcion --> <!-- verif: lib/saas-billing-view.ts:382,384,385,386 -->

> info: Todavía no estamos cobrando la suscripción desde la app. [[lugar:facturacion]] lo dice así: «Todavía no estamos cobrando desde la app.» Mientras tanto usás todo como siempre y te avisamos por mail cuando se genere el primer cargo. <!-- verif: components/configuracion/panels/billing-panel.tsx:54,185-186 -->

> info: Los pasos de cargos, de informar pagos, de Mercado Pago y de la baja aparecen recién cuando la plataforma empieza a cobrar la suscripción. El débito automático y [[ui:Pagar con Mercado Pago]] aparecen cuando el cobro es por Mercado Pago. <!-- verif: components/configuracion/panels/billing-panel.tsx:183,230; components/configuracion/panels/billing-subscription-section.tsx:69; lib/saas-billing-view.ts:374 -->

> info: La prueba gratis de un consultorio nuevo arranca al crearlo y dura lo que dice el catálogo de planes, hoy 30 días. No se pide medio de pago. Mirá [[art:primeros-pasos/crear-tu-consultorio]]. <!-- verif: lib/saas-plans-logic.ts:28; lib/onboarding.ts:313-345 -->

> info: Si el cupo de usuarios está lleno, el estado de [[ui:Usuarios del plan]] lo marca y no se pueden invitar más personas hasta liberar un lugar o cambiar de plan. <!-- verif: components/configuracion/panels/plan-usage-panel.tsx:199,217-218 -->

> pedir: [[lugar:plan]] y [[lugar:facturacion]] son del Titular, o de quien él delegue «Planes y pagos». El co-titular, la Secretaría y Facturación no las ven: pedíselo al Titular. <!-- verif: components/configuracion/controls.tsx:175,176; components/configuracion/panels/users-co-owner-logic.ts:20-22 -->

captura: cuenta-plan-uso-y-suscripcion-1 — Plan y uso con el plan, el estado y los usuarios del plan.
captura: cuenta-plan-uso-y-suscripcion-2 — Facturación con el aviso de que todavía no se cobra desde la app.
captura: cuenta-plan-uso-y-suscripcion-3 — Facturación con un cargo, un pago informado y el botón Informar pago.
captura: cuenta-plan-uso-y-suscripcion-4 — La tarjeta Cómo pagás con las tres formas de pago.

## exportar-los-datos · Exportar los datos del consultorio
<!-- meta: roles=Titular; donde=exportar; requiere=-; modulo=-; vertical=-; buscar=exportar,respaldo,backup,descargar datos,json,copia de seguridad,llevarme mis datos,historia clinica,traer datos -->

Te bajás una copia completa de lo que cargaste en el consultorio, en un archivo que cualquier sistema puede leer.

1. Abrí [[lugar:exportar]]. Antes de descargar, leé [[ui:Qué incluye]] y [[ui:Qué no incluye]]. <!-- verif: lib/path-hints.ts:100; components/configuracion/panels/export-panel.tsx:94,122 -->
2. En [[ui:Descargar]] tocá [[ui:Descargar el export de este consultorio]]. <!-- verif: components/configuracion/panels/export-panel.tsx:134,158 -->
3. Ingresá el código de la verificación en dos pasos: el export incluye la historia clínica de todo el consultorio. Mirá [[art:cuenta/verificacion-en-dos-pasos]]. <!-- verif: components/configuracion/panels/export-download.tsx:42 -->
4. Se descarga un archivo JSON con los datos del consultorio, los pacientes con sus coberturas, los turnos y pagos, los planes de tratamiento y las historias clínicas. <!-- verif: components/configuracion/panels/export-panel.tsx:101-117,136 -->

> ojo: El export no incluye los archivos adjuntos, solo su nombre, tipo, tamaño y fecha. Tampoco incluye las contraseñas ni los links de invitación. <!-- verif: components/configuracion/panels/export-panel.tsx:125,128 -->

> ojo: El archivo trae las historias clínicas de todos los profesionales. Guardalo en un lugar seguro y no lo mandes por mail. <!-- verif: components/configuracion/panels/export-panel.tsx:113 -->

> info: Si atendés con fichas clínicas, en [[lugar:exportar#respaldo]] también elegís la carpeta de respaldo de tus fichas en este dispositivo. <!-- verif: lib/path-hints.ts:298; components/configuracion/panels/fichas-panel.tsx:126-127 -->

> info: En la misma pestaña, [[ui:Traer datos]] te lleva a [[ui:Importar pacientes]]: lo que sale y lo que entra. Mirá [[art:pacientes/importar-pacientes]]. <!-- verif: components/configuracion/panels/export-panel.tsx:193,196 -->

> pedir: El export lo hace el Titular o el co-titular. Si no ves [[lugar:exportar]], pedíselo al Titular. <!-- verif: components/configuracion/controls.tsx:181 -->

captura: cuenta-exportar-los-datos-1 — Respaldo y exportación con las listas Qué incluye y Qué no incluye.
captura: cuenta-exportar-los-datos-2 — El botón Descargar el export de este consultorio.

## escribirle-a-soporte · Escribirle a soporte y revisar sus accesos
<!-- meta: roles=Titular,Profesional,Secretaría,Facturación; donde=soporte,accesos-soporte; requiere=-; modulo=-; vertical=-; buscar=soporte,ayuda,contacto,ticket,mensaje,problema,acceso de soporte,quien entro a mi consultorio,terminar acceso -->

Si algo no sale, escribile al equipo. La conversación queda guardada y te avisamos por mail cuando te respondemos.

1. Abrí [[ui:Ayuda y soporte]] desde el menú de tu cuenta, o [[lugar:soporte]]. <!-- verif: components/layout/topbar-account-menu-panel.tsx:108; lib/path-hints.ts:101 -->
2. Tocá [[ui:Nuevo mensaje]]. <!-- verif: components/configuracion/panels/support-messages-panel.tsx:135 -->
3. Completá [[ui:Asunto]] y [[ui:Mensaje]] y tocá [[ui:Enviar]]. <!-- verif: components/configuracion/panels/support-messages-panel.tsx:290,293,321 -->
4. Mirá tus [[ui:Conversaciones]]: las que tienen respuesta nueva llevan la marca [[ui:Nueva]]. Abrí una para leer y contestar con [[ui:Tu respuesta]]. <!-- verif: components/configuracion/panels/support-messages-panel.tsx:128,190,410 -->
5. Para ver cuándo entró soporte a tu consultorio, abrí [[lugar:accesos-soporte]]: cada acceso queda registrado con su motivo. <!-- verif: lib/path-hints.ts:102; components/configuracion/panels/support-access-panel.tsx:106,154 -->

> info: Soporte entra a tu consultorio solo cuando se lo pedís. Ve lo mismo que una Secretaría, sin historia clínica, y todo es de solo lectura salvo Configuración. Cada vez que entra le avisamos por mail al Titular. <!-- verif: components/configuracion/panels/support-access-panel.tsx:78-85 -->

> info: El Titular puede cortar un acceso en curso con [[ui:Terminar acceso]]. <!-- verif: components/configuracion/panels/support-access-panel.tsx:195,216 -->

captura: cuenta-escribirle-a-soporte-1 — Mensajes con soporte con el botón Nuevo mensaje.
captura: cuenta-escribirle-a-soporte-2 — El formulario Nuevo mensaje a soporte.
captura: cuenta-escribirle-a-soporte-3 — Accesos de soporte con un acceso registrado.

## mi-perfil-publico · Armar tu perfil público en el directorio
<!-- meta: roles=Titular,Profesional; donde=app:perfil-publico; requiere=directorio; modulo=-; vertical=-; buscar=perfil publico,directorio,publicar,consentimiento,dejar de publicar,aparecer en el directorio,presentacion -->

El directorio es una lista pública de profesionales. Tu perfil público es tu ficha ahí: lo armás vos y solo se publica si lo aceptás.

1. Abrí [[ui:Mi perfil público]] desde el menú de tu cuenta. Solo lo ve quien atiende. <!-- verif: components/layout/topbar-account-menu-panel.tsx:128; app/cuenta/perfil-publico/page.tsx:15 -->
2. Completá [[ui:Nombre público]]: así te ven los pacientes. No uses tu email. <!-- verif: components/account/public-profile-form.tsx:312,317 -->
3. Elegí tu [[ui:Título]] y, si querés, tu [[ui:Matrícula]], con su [[ui:Número de matrícula]] y la [[ui:Provincia que la otorgó]]. Con [[ui:Usar]] y tu matrícula la copiás de [[lugar:mi-perfil]]. <!-- verif: components/account/public-profile-form.tsx:324,333,348,359,386 -->
4. Escribí tu [[ui:Presentación]]: contá en pocas líneas cómo trabajás y qué tratás. <!-- verif: components/account/public-profile-form.tsx:400,404 -->
5. En [[ui:Consentimiento]], leé el texto, tildá la casilla y tocá [[ui:Publicar]]. <!-- verif: components/account/public-profile-form.tsx:441,476 -->
6. Si preferís dejarlo guardado sin publicar, tocá [[ui:Guardar sin publicar]]. Para sacarlo del directorio, [[ui:Dejar de publicar]]. <!-- verif: components/account/public-profile-form.tsx:488,501 -->

> info: El estado de tu perfil puede ser [[ui:Publicado]], [[ui:Guardado, sin publicar]], [[ui:Sin publicar]], [[ui:No publicado]] u [[ui:Oculto por Plataforma]]. Con [[ui:Dejar de publicar]] tus datos quedan guardados por si querés volver a publicarlos. <!-- verif: components/account/public-profile-form.tsx:134,135,136,137,138,94 -->

> info: Si el texto del consentimiento cambia, para seguir publicado tenés que leerlo y aceptarlo de nuevo. <!-- verif: components/account/public-profile-form.tsx:460 -->

> info: Esta presentación es la del directorio. No es la de [[lugar:mi-perfil]] que se publica en el sitio web de tu consultorio. <!-- verif: components/configuracion/panels/mi-perfil-panel.tsx:16-20 -->

> info: Esta función aparece cuando el directorio está abierto al público. <!-- verif: lib/directory-mode.ts:14-17 -->

captura: cuenta-mi-perfil-publico-1 — El formulario con el nombre público y la presentación.
captura: cuenta-mi-perfil-publico-2 — La sección Consentimiento con el botón Publicar.

## cerrar-las-otras-sesiones · Cerrar la sesión en los otros dispositivos
<!-- extra: no está en los 84 del diseño; propuesta de slug nuevo para AYU-K -->
<!-- meta: roles=Titular,Profesional,Secretaría,Facturación; donde=seguridad; requiere=-; modulo=-; vertical=-; buscar=cerrar sesion,perdi el celular,compu ajena,otros dispositivos,sesiones,cerrar todas las sesiones,salir -->

Si perdiste el celular o entraste desde una compu ajena, cerrás las sesiones abiertas en los demás dispositivos sin salir de la que estás usando.

1. Abrí [[lugar:seguridad]] y buscá el bloque [[ui:Sesiones y actividad]]. <!-- verif: lib/path-hints.ts:77; components/account/security-settings.tsx:75 -->
2. En [[ui:Otras sesiones]] tocá [[ui:Cerrar sesión en los otros dispositivos]]. <!-- verif: components/account/sessions-card.tsx:25,27 -->
3. Confirmá con [[ui:Cerrar las otras sesiones]]. Seguís con esta sesión y en los demás dispositivos hay que volver a entrar. <!-- verif: components/account/sessions-card.tsx:29,30,31 -->
4. Si tenés la verificación en dos pasos, la app te pide un código antes. Mirá [[art:cuenta/verificacion-en-dos-pasos]]. <!-- verif: components/account/sessions-card.tsx:69 -->

> ojo: Cerrar las sesiones no saca los avisos al celular de esos dispositivos. Quitalos en [[lugar:avisos#dispositivos]]. <!-- verif: components/account/sessions-card.tsx:36; lib/path-hints.ts:283 -->

> info: Si no se pudieron cerrar todas, la app te avisa y conviene probar de nuevo. En [[ui:Actividad reciente]] ves los últimos cambios de seguridad de tu cuenta. <!-- verif: components/account/sessions-card.tsx:32-33; components/account/security-settings.tsx:254 -->

> info: Para salir vos de esta sesión, tocá [[ui:Cerrar sesión]] en el menú de tu cuenta. <!-- verif: components/layout/topbar-account-menu-panel.tsx:156 -->

captura: cuenta-cerrar-las-otras-sesiones-1 — El bloque Sesiones y actividad con el botón Cerrar sesión en los otros dispositivos.
