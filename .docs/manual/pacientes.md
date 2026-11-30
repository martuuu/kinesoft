---
area: pacientes
titulo: Pacientes e historia clínica
estado: relevado
---
# Pacientes e historia clínica

## alta-de-paciente · Dar de alta un paciente
<!-- meta: roles=Titular,Profesional,Secretaría; donde=app:pacientes; requiere=-; modulo=-; vertical=-; buscar=nuevo paciente,cargar paciente,teléfono,celular,fijo,+54,whatsapp,otros teléfonos,obra social,dni,pasaporte,extranjero -->

Cargás un paciente nuevo con sus datos de contacto y su cobertura. El teléfono se guarda siempre en un formato único, así los avisos y los links llegan al número correcto.

1. En [[lugar:app:pacientes]] tocá [[ui:Nuevo paciente]]. Se abre el cajón [[ui:Cargar paciente]]. <!-- verif: components/patients/new-patient-button.tsx:49 ; components/patients/new-patient-drawer.tsx:194 -->
2. Completá [[ui:Nombre]], [[ui:Apellido]] y [[ui:DNI]], que son obligatorios. Si el paciente es extranjero, cargá también su [[ui:Pasaporte (opcional)]]: es un dato aparte del DNI. Si querés, sumá [[ui:Nacimiento]] y [[ui:Email]]. <!-- verif: components/patients/new-patient-drawer.tsx:203-210 ; lib/passport.ts:28 -->
3. Escribí el [[ui:Teléfono]] como lo tengas: sin el +54 adelante (ya está puesto). Mirá la nota «Cómo se guarda el teléfono», más abajo. <!-- verif: components/patients/new-patient-drawer.tsx:212-221 ; components/ui/phone-input-logic.ts:33-41 -->
4. Si tiene otro número, tocá [[ui:Agregar teléfono]] en [[ui:Otros teléfonos]] (por ejemplo, el de un familiar). Se pueden cargar varios; no acepta uno repetido ni el principal. <!-- verif: components/patients/profile/contact-list-logic.ts:31-40,52 -->
5. Elegí la [[ui:Obra social]]: queda en «Particular (sin cobertura)» salvo que elijas una de la lista o «Otra (escribir manualmente)». <!-- verif: components/patients/new-patient-drawer.tsx:226-243 -->
6. Si hay varios profesionales, elegí el [[ui:Profesional a cargo]]: es quien atiende al paciente y carga su historia clínica. <!-- verif: components/patients/new-patient-drawer.tsx:260-268 -->
7. Tocá [[ui:Crear paciente]]. <!-- verif: components/patients/new-patient-drawer.tsx:329 -->

> info: El pasaporte es opcional y no reemplaza al DNI, que sigue siendo obligatorio. Tiene de 3 a 30 letras o números (en el medio admite punto, guion y espacio) y se guarda en mayúsculas: «ab 123456» queda «AB 123456». Si no sirve, el campo dice «Revisá el pasaporte: de 3 a 30 letras o números.» y el paciente no se crea. Se ve en el encabezado del perfil y también se pide en el turnero, el modal de turno y el portal. <!-- verif: lib/passport.ts:25,28 ; lib/validation.ts:99-105 ; components/patients/profile/hero.tsx:1122-1128 -->

> info: Cómo se guarda el teléfono. Debajo del campo siempre dice «Se guarda como …» con el número ya ordenado. Un celular argentino se guarda como +54 9 y el código de área, y muestra «WhatsApp ✓». Un fijo se guarda como +54 y el código de área, y avisa «Es un fijo: no sirve para WhatsApp». Un número del exterior se escribe con su código de país (por ejemplo, +598 …) y dice «Número del exterior: se guarda como …». Si tu texto puede ser celular o fijo, aparece el selector [[ui:Celular]] / [[ui:Fijo]] para que elijas. Si falta el código de área, dice «Falta el código de área (por ejemplo, 11 o 351).». <!-- verif: components/ui/phone-input-logic.ts:33-42 ; lib/phone-copy.ts:7-9 -->

> info: Con WhatsApp activo en el consultorio, antes del botón aparece la casilla [[ui:El paciente acepta recibir avisos de sus turnos por WhatsApp]]. Viene destildada. Si el Titular prendió «Avisos por WhatsApp activados por defecto», viene tildada y con el texto del consentimiento a la vista: leéselo al paciente y destildala si no acepta. Un teléfono fijo la deshabilita. Sin celular cargado, no se registra el consentimiento y el paciente se crea igual. Mirá [[art:agenda/whatsapp-en-el-turno]]. <!-- verif: components/patients/new-patient-drawer.tsx:255-265 ; components/patients/whatsapp-consent-field.tsx:229-285 ; lib/whatsapp/copy.ts:162,179-190 -->

> info: En [[ui:Editar paciente]] la casilla nunca viene tildada, aunque el consultorio tenga los avisos por defecto: ahí solo dice «El consultorio tiene los avisos activados por defecto: tildala si el paciente acepta». <!-- verif: lib/whatsapp/copy.ts:187 ; components/patients/profile/edit-patient-drawer.tsx:58 -->

> info: Si cargás un paciente desde el modal de turno, el alta es la misma pero más corta. Mirá [[art:agenda/dar-un-turno]].

> info: En un consultorio no puede haber dos pacientes activos con el mismo DNI. Para traer muchos de una planilla, mirá [[art:pacientes/importar-pacientes]]. <!-- verif: lib/patient-import-commit-internal.ts:34 -->

captura: pacientes-alta-de-paciente-1 — El cajón Cargar paciente con los datos personales y el teléfono.
captura: pacientes-alta-de-paciente-2 — El teléfono con «Se guarda como …» y el chip «WhatsApp ✓».
captura: pacientes-alta-de-paciente-3 — La casilla de WhatsApp con el texto del consentimiento.
captura: pacientes-alta-de-paciente-4 — El alta en el celular.

## editar-datos-y-cobertura · Editar los datos y la cobertura de un paciente
<!-- meta: roles=Titular,Profesional,Secretaría; donde=paciente:resumen; requiere=-; modulo=-; vertical=-; buscar=editar paciente,editar datos,cobertura,obra social,afiliado,copago,teléfono,profesional asignado -->

Corregís el contacto y la cobertura de un paciente desde su perfil. Los datos personales y de cobertura los puede editar el equipo administrativo; lo clínico es de quien atiende.

1. Abrí el perfil del paciente desde [[lugar:app:pacientes]]. <!-- verif: components/patients/patients-list.tsx -->
2. Tocá [[ui:Editar]] si atendés al paciente (se abre «Editar paciente»), o [[ui:Editar datos]] si sos Secretaría o Facturación (se abre «Editar datos»). <!-- verif: components/patients/profile/hero.tsx:632 ; components/patients/profile/hero.tsx:453 ; components/patients/profile/edit-patient-drawer.tsx:615 -->
3. En [[ui:Datos personales]] corregí nombre, DNI, [[ui:Pasaporte (opcional)]], [[ui:Fecha de nacimiento]], email y teléfono. Si no tocás el pasaporte no se cambia; si lo vaciás, se borra. El teléfono se escribe como en el alta: mirá [[art:pacientes/alta-de-paciente]]. En [[ui:Otros teléfonos]] y «Otros emails» agregás contactos extra. <!-- verif: components/patients/profile/edit-patient-drawer.tsx:636-652,673-679 ; components/patients/profile/contact-list-logic.ts:31,41 -->
4. En [[ui:Cobertura - Obra social]] elegí la obra social, el plan, el [[ui:N° de afiliado]] y, si hace falta, un [[ui:Copago propio (opcional)]], que reemplaza al de la cobertura en los turnos próximos. Si cambiás la obra social, el sistema avisa que se borra el copago propio. <!-- verif: components/patients/profile/edit-patient-drawer.tsx:687,731,748 ; components/patients/profile/edit-patient-drawer.tsx:105-107 -->
5. Si el consultorio tiene WhatsApp, en [[ui:Avisos por WhatsApp]] ves si el paciente aceptó (y desde cuándo): podés [[ui:Revocar]] o registrar el consentimiento con la casilla. El consentimiento se guarda después de los datos y queda atado al teléfono que quede cargado. <!-- verif: components/patients/profile/edit-patient-drawer.tsx:667 ; components/patients/whatsapp-consent-field.tsx:40-42 ; components/patients/whatsapp-consent-field.tsx:177-197 -->
6. Tocá el botón de guardar. El aviso dice «Datos guardados». <!-- verif: components/patients/profile/edit-patient-drawer.tsx:145,834 -->

> info: Si cambiás el celular de un paciente que ya había aceptado los avisos, el consentimiento queda atado al número viejo: el sistema avisa «El celular cambió desde que el paciente aceptó: hay que volver a pedirle el consentimiento.». <!-- verif: lib/whatsapp/copy.ts:84 -->

> info: En el perfil, [[ui:Enviar al portal]] invita al paciente a su portal (necesita un email cargado). Mirá [[art:portal/invitar-a-un-paciente]]. <!-- verif: components/patients/profile/hero.tsx:168,622 -->

> ojo: Los datos del paciente son contacto y cobertura. «Ficha» es la ficha clínica: no las confundas. <!-- verif: components/fichas/fichas-copy.ts:1-14 -->

> pedir: Si no ves «Editar» ni «Editar datos», tu rol no edita datos de pacientes (por ejemplo, Facturación solo mira la parte administrativa): pedíselo al Titular. <!-- verif: components/patients/profile/hero.tsx:335-340 -->

captura: pacientes-editar-datos-y-cobertura-1 — El perfil con los botones Editar y Editar datos.
captura: pacientes-editar-datos-y-cobertura-2 — El cajón Editar paciente con los datos personales.
captura: pacientes-editar-datos-y-cobertura-3 — La cobertura con la obra social y el copago propio.

## importar-pacientes · Importar pacientes desde una planilla
<!-- meta: roles=Titular; donde=app:importar; requiere=-; modulo=-; vertical=-; buscar=importar,excel,csv,planilla,migrar,deshacer importación,completar vacíos,ya importados -->

Traés muchos pacientes de golpe desde un Excel o un CSV. Primero ves todo para revisar, y si algo sale mal, durante 7 días deshacés la importación.

> info: Importar pacientes es del Titular y del co-titular. Soporte no importa. <!-- verif: lib/patient-import/access.ts:15-19 ; components/patients/import/setup/import-no-access.tsx:3-6 -->

1. En [[lugar:app:pacientes]] tocá [[ui:Importar pacientes]]. <!-- verif: app/(app)/pacientes/page.tsx:233 -->
2. Leé «Cómo funciona»: se importan nombre, DNI, nacimiento, sexo, teléfonos, emails y obra social; turnos, historia clínica y cobros no. Un paciente por DNI: si el archivo repite uno, lo unificamos o te preguntamos. <!-- verif: components/patients/import/setup/setup-copy.ts:19-36 -->
3. Arrastrá el archivo a [[ui:Arrastrá el archivo acá]] o elegilo (CSV o Excel). Todavía no se guarda ningún paciente. <!-- verif: components/patients/import/setup/setup-copy.ts:40-45 -->
4. Si no reconocimos todas las columnas, en «Falta indicar las columnas» elegí qué dato tiene cada una (Nombre y Apellido son obligatorios) y lo que no sirva dejalo en [[ui:Ignorar columna]]. Después tocá [[ui:Guardar columnas y revisar]]. <!-- verif: components/patients/import/setup/setup-copy.ts:70-77 ; lib/patient-import/copy.ts:38 -->
5. En [[ui:Revisá cada caso]] mirá los pacientes nuevos, los que solo [[ui:Completar vacíos]] (a los que ya tenías solo se les completan datos vacíos), los [[ui:Ya importados]] y los conflictos. Con [[ui:No importar]] dejás una fila afuera; queda listada en el reporte. <!-- verif: components/patients/import/commit/commit-copy.ts:40 ; lib/patient-import/copy.ts:63-65,213 -->
6. Elegí a cargo de quién quedan los pacientes y cómo se vinculan las obras sociales del archivo con las de tu consultorio. Sin profesional, quedan en «Consultorio común». <!-- verif: components/patients/import/commit/commit-copy.ts:45-66 -->
7. Tocá [[ui:Importar]] y confirmá «¿Importar los pacientes?». <!-- verif: components/patients/import/commit/commit-copy.ts:109-113 -->

> info: Para deshacer, abrí la importación y tocá [[ui:Deshacer importación]]. Se puede durante 7 días. Los pacientes que creó y que nadie modificó después se archivan como «Import deshecho» y se pueden reactivar; los que ya se modificaron se mantienen. Los «Completar vacíos» no se revierten: quedan listados en el reporte. <!-- verif: lib/patient-import/copy.ts:333,356 ; components/patients/import/setup/setup-copy.ts:31-33 ; components/patients/import/commit/commit-copy.ts:160-168 -->

> info: Solo hay una importación abierta por vez. Si tenés una en curso, el botón de Importar pacientes te la ofrece para retomar o descartar. <!-- verif: components/patients/import/setup/setup-copy.ts:50-66 -->

> info: Los pacientes con «Falta DNI» (sin DNI cargado) quedan marcados en el perfil para que lo completes y no se dupliquen. <!-- verif: components/patients/profile/hero.tsx:918-919 -->

captura: pacientes-importar-pacientes-1 — El botón Importar pacientes en la lista de pacientes.
captura: pacientes-importar-pacientes-2 — La pantalla «Cómo funciona» con la zona para arrastrar el archivo.
captura: pacientes-importar-pacientes-3 — El paso de columnas con Ignorar columna.
captura: pacientes-importar-pacientes-4 — La revisión caso por caso.
captura: pacientes-importar-pacientes-5 — La importación completa con el botón Deshacer importación.

## escribir-en-la-historia-clinica · Escribir en la historia clínica
<!-- meta: roles=Titular,Profesional; donde=paciente:historia; requiere=-; modulo=-; vertical=-; buscar=ficha,historia clínica,evolución,nota,primera consulta,alta,diagnóstico,guardar ficha -->

La historia clínica se arma con fichas: una por atención. Cada ficha tiene su fecha, su tipo y, si querés, el turno y los diagnósticos.

> info: La historia clínica es de quien la escribe. Escriben quienes atienden (Profesional y Titular que atiende). La Secretaría y Facturación nunca la ven. <!-- verif: components/configuracion/panels/fichas-settings-logic.ts:38-40 ; components/patients/patient-basic-view.tsx:100 -->

1. Abrí el perfil del paciente en [[lugar:app:pacientes]] y entrá a la pestaña [[ui:Historia clínica]]. <!-- verif: components/patients/profile/tabs-bar.tsx:80 -->
2. En la barra [[ui:Nueva ficha]] empezá a escribir («Escribí la ficha…»). También podés cargarla desde el turno en la agenda. <!-- verif: components/fichas/fichas-copy.ts:25,30,45 -->
3. Elegí el [[ui:Tipo]]: «Evolución», «Primera consulta» o «Alta». <!-- verif: components/fichas/fichas-copy.ts:40 ; lib/clinical-notes-types.ts:31-33 -->
4. Si querés, tocá [[ui:Agregar título y diagnósticos]] para sumar el [[ui:Título (opcional)]] y hasta 5 [[ui:Diagnósticos]]. La [[ui:Fecha y hora]] y el [[ui:Turno]] se completan solos cuando la cargás desde un turno. <!-- verif: components/fichas/fichas-copy.ts:41,46-47,50,63 ; components/fichas/fichas-copy.ts:129 -->
5. Elegí quién la ve: arranca en «Solo yo». Mirá [[art:pacientes/compartir-la-historia-clinica-con-un-colega]]. <!-- verif: components/clinical-share/logic.ts:31-34 -->
6. Tocá [[ui:Guardar ficha]] (o Ctrl o ⌘ + Enter). <!-- verif: components/fichas/fichas-copy.ts:53,65 -->

> info: Para dar formato usás la barra de la ficha: «Negrita», «Cursiva», «Subrayado», listas y [[ui:Insertar estructura]], que agrega los títulos de sección que falten. Con [[ui:Sin formato]] escribís texto simple. <!-- verif: components/fichas/fichas-copy.ts:80-93 -->

> info: Dentro de las 24 horas podés editar la ficha. Después se puede editar, pero queda como enmienda: [[ui:Enmendar]] agrega el texto debajo de la original, que queda como estaba. Una ficha cargada más de 24 h después de la atención se marca «Carga tardía». <!-- verif: components/fichas/fichas-copy.ts:56,147,163 ; components/clinical-notes/clinical-notes-ui.ts:56 -->

> info: En el menú «⋯» de la historia clínica están [[ui:Importar fichas de Word]], [[ui:Carpeta de respaldo]], [[ui:Imprimir historia clínica]] y [[ui:Descargar historia clínica (PDF)]]. El PDF trae lo tuyo y lo que te compartieron. <!-- verif: components/fichas/fichas-copy.ts:16-24 ; components/fichas/hc-header-actions.tsx:130 -->

captura: pacientes-escribir-en-la-historia-clinica-1 — La pestaña Historia clínica con la barra Nueva ficha.
captura: pacientes-escribir-en-la-historia-clinica-2 — La ficha con el tipo, el título y los diagnósticos.
captura: pacientes-escribir-en-la-historia-clinica-3 — La barra de formato y Insertar estructura.
captura: pacientes-escribir-en-la-historia-clinica-4 — La línea de tiempo con las fichas del paciente.
captura: pacientes-escribir-en-la-historia-clinica-5 — La ficha rápida en el celular.

## fichas-clinicas · Fichas clínicas: armar, firmar y anular
<!-- meta: roles=Titular,Profesional; donde=paciente:historia; requiere=-; modulo=-; vertical=-; buscar=ficha,anular ficha,enmendar,firma,matrícula,título,versiones,pdf,word -->

Una ficha clínica no se borra: se edita, se enmienda o se anula, y siempre queda el rastro. En el PDF y en el Word sale tu título y tu firma.

1. Armá la ficha como en [[art:pacientes/escribir-en-la-historia-clinica]].
2. Para que salga bien firmada, cargá una vez tu título y tu firma en [[lugar:mi-perfil#firma]]: [[ui:Cómo firmás]] tiene [[ui:Título]] y [[ui:Firma]] (con [[ui:Subir imagen]]). Es personal: nadie más del consultorio lo puede cambiar. El logo del consultorio sale en el membrete. <!-- verif: components/configuracion/panels/fichas-settings-copy.ts:12-26 ; lib/path-hints.ts:279 -->
3. Para ver cómo fue cambiando, abrí el menú de la ficha («Acciones de la ficha») y elegí [[ui:Versiones]]. <!-- verif: components/fichas/fichas-copy.ts:154,164 -->
4. Para anular una ficha, abrí el mismo menú y elegí [[ui:Anular]]. Escribí el [[ui:Motivo]] y confirmá con [[ui:Anular ficha]]. <!-- verif: components/fichas/fichas-copy.ts:165 ; components/clinical-notes/clinical-notes-ui.ts:61-66 -->

> info: Una ficha anulada no se borra: queda en la historia clínica marcada como «Anulada», con el motivo y quién la anuló. [[ui:Ver el texto anulado]] la muestra. <!-- verif: components/clinical-notes/clinical-notes-ui.ts:62,69-70 -->

> info: Desde el menú también podés descargar la ficha en [[ui:PDF]] o [[ui:Word]], o [[ui:Guardar en la carpeta]] de respaldo. <!-- verif: components/fichas/fichas-copy.ts:157-159 -->

> info: Los tipos de ficha son «Evolución», «Primera consulta» y «Alta». En el portal del paciente lo que se comparte aparece como «Documentos». <!-- verif: lib/clinical-notes-types.ts:31-33 -->

> pedir: Si no ves «Cómo firmás», es porque no escribís historia clínica. Pedile al Titular que revise tu rol. <!-- verif: components/configuracion/panels/mi-perfil-logic.ts:27-28 -->

captura: pacientes-fichas-clinicas-1 — El menú de acciones de una ficha.
captura: pacientes-fichas-clinicas-2 — El cuadro Anular ficha con el motivo.
captura: pacientes-fichas-clinicas-3 — Cómo firmás en Mi perfil, con el título y la imagen de la firma.
captura: pacientes-fichas-clinicas-4 — Una ficha anulada con su marca.

## compartir-una-ficha-con-el-paciente · Compartir una ficha con el paciente
<!-- meta: roles=Titular,Profesional; donde=paciente:historia; requiere=-; modulo=-; vertical=-; buscar=compartir ficha,documento,portal,pdf,paciente,dejar de compartir -->

Compartís una ficha en PDF con el paciente: la ve en su portal, en «Documentos». No es lo mismo que compartirla con otro profesional.

1. En [[lugar:paciente:historia]] abrí el menú «⋯» de la ficha y elegí [[ui:Compartir con el paciente]]. <!-- verif: components/fichas/fichas-copy.ts:160 -->
2. Leé el cuadro: «Va a quedar en el portal del paciente, en «Documentos», como PDF.». Si querés, dejá tildado [[ui:Avisarle por mail (el mail no incluye datos de la ficha)]]. <!-- verif: components/fichas/fichas-copy.ts:185-186 -->
3. Tocá [[ui:Compartir]]. <!-- verif: components/fichas/fichas-copy.ts:189 -->

> info: Si el paciente todavía no tiene portal, el cuadro te ofrece [[ui:Invitar al portal]]. Sin email cargado dice «El paciente no tiene email cargado: agregalo en sus datos para invitarlo al portal.». <!-- verif: components/fichas/fichas-copy.ts:194-195 -->

> info: Una ficha compartida muestra el chip «Con el paciente». Si la cambiás después, pasa a «Compartida · desactualizada»: el paciente sigue viendo la versión anterior hasta que elijas [[ui:Compartir la versión actual]]. [[ui:Dejar de compartir]] la saca del portal. <!-- verif: components/fichas/fichas-copy.ts:150-151,161-162,191 -->

> info: En el portal, «Documentos» es lo que compartió el profesional. No es la pestaña «Archivos» del perfil. Mirá [[art:pacientes/adjuntar-archivos]]. <!-- verif: components/patients/profile/tabs-bar.tsx:85 -->

captura: pacientes-compartir-una-ficha-con-el-paciente-1 — El menú de la ficha con Compartir con el paciente.
captura: pacientes-compartir-una-ficha-con-el-paciente-2 — El cuadro para compartir con la opción de avisar por mail.

## compartir-la-historia-clinica-con-un-colega · Compartir la historia clínica con un colega
<!-- meta: roles=Titular,Profesional; donde=paciente:historia; requiere=-; modulo=-; vertical=-; buscar=compartir historia clínica,colega,otro profesional,solo yo,compartida con,dejar de compartir -->

Una ficha es tuya y de nadie más hasta que la compartís. Podés compartir una ficha suelta, un archivo o todo lo tuyo de ese paciente con otro profesional del consultorio.

1. Para compartir TODO lo tuyo de un paciente, abrí su perfil y tocá [[ui:Compartir mi historia clínica con…]]. Elegí al profesional en [[ui:Compartir con]] y tocá [[ui:Compartir]]. Ve lo que cargaste y lo que cargues después: fichas, archivos, diagnóstico y notas. Lo que cargaron otros no se comparte desde acá. <!-- verif: components/patients/share-patient-logic.ts:12-25 ; components/patients/profile/hero.tsx:606-612 -->
2. Para compartir UNA ficha, elegí el selector [[ui:Quién la ve]]: está en «Solo yo» y lo pasás a compartida, eligiendo al menos un profesional. Una ficha compartida muestra «Compartida con …». <!-- verif: components/clinical-share/logic.ts:31-44,59-60 -->
3. Para dejar de compartir, tocá [[ui:Dejar de compartir]] junto a su nombre y confirmá. <!-- verif: components/clinical-share/logic.ts:49-57 ; components/patients/share-patient-logic.ts:25 -->

> info: En el perfil del que recibe, lo compartido se ve como «Compartido con vos» en los archivos y con el nombre del autor. <!-- verif: components/patients/archivos-view.tsx:105,115-118 -->

> info: El botón «Compartir mi historia clínica con…» aparece solo para quien atiende y tiene otros profesionales en el consultorio. <!-- verif: components/patients/share-patient-logic.ts:34-45 -->

> ojo: No es lo mismo que compartir una ficha con el paciente: eso va al portal. Mirá [[art:pacientes/compartir-una-ficha-con-el-paciente]]. <!-- verif: components/fichas/fichas-copy.ts:160 -->

captura: pacientes-compartir-la-historia-clinica-con-un-colega-1 — El botón Compartir mi historia clínica con… en el perfil.
captura: pacientes-compartir-la-historia-clinica-con-un-colega-2 — El selector Quién la ve en una ficha.
captura: pacientes-compartir-la-historia-clinica-con-un-colega-3 — La lista de con quién se comparte, con Dejar de compartir.

## adjuntar-archivos · Adjuntar archivos al paciente
<!-- meta: roles=Titular,Profesional; donde=paciente:archivos; requiere=-; modulo=-; vertical=-; buscar=archivo,adjuntar,subir,pdf,estudio,informe,imagen,archivar archivo -->

En la pestaña Archivos guardás estudios, informes y otros adjuntos del paciente. Es del equipo: no es lo mismo que los «Documentos» que ve el paciente en su portal.

1. En el perfil del paciente entrá a la pestaña [[ui:Archivos]]. <!-- verif: components/patients/profile/tabs-bar.tsx:85 -->
2. Tocá [[ui:Subir archivo]] y [[ui:Elegir archivo]]. Acepta hasta 25 MB: PDF, imágenes, video, Word, Excel. <!-- verif: components/patients/archivos-view.tsx:386,415-418 -->
3. Elegí la [[ui:Categoría]] y, si querés, una [[ui:Descripción (opcional)]]. <!-- verif: components/patients/archivos-view.tsx:422,444 -->
4. Elegí [[ui:Quién lo ve]] (arranca en «Solo yo») y tocá [[ui:Subir]]. <!-- verif: components/patients/archivos-view.tsx:500 ; components/clinical-share/logic.ts:31 -->

> info: Cada archivo dice quién lo cargó («Cargado por vos» o «Cargado por <nombre>»). Con «Quién lo ve» podés compartirlo con otro profesional. [[ui:Archivar]] lo saca de la lista y se restaura desde Archivados. <!-- verif: components/patients/archivos-view.tsx:109,115-118,687 -->

> ojo: «Archivos» (adjuntos del equipo) no es «Documentos» (lo que compartiste con el paciente en el portal). <!-- verif: components/fichas/fichas-copy.ts:185 -->

> pedir: Si no ves «Subir archivo», tu rol no escribe historia clínica (Secretaría, Facturación y Titular que no atiende). Pedíselo al profesional a cargo. <!-- verif: components/patients/archivos-view.tsx:13 -->

captura: pacientes-adjuntar-archivos-1 — La pestaña Archivos con el botón Subir archivo.
captura: pacientes-adjuntar-archivos-2 — El formulario de subida con la categoría y quién lo ve.

## nota-del-consultorio · Nota del consultorio: qué es y quién la ve
<!-- meta: roles=Titular,Profesional,Secretaría; donde=paciente:resumen; requiere=-; modulo=-; vertical=-; buscar=nota,nota del consultorio,nota interna,aviso,preferencias del paciente -->

La nota del consultorio es una nota interna del equipo sobre el paciente: por ejemplo, «prefiere turnos a la mañana». El paciente no la ve y no es historia clínica.

1. Abrí el perfil del paciente. Si todavía no tiene nota, tocá [[ui:Agregar nota]] en la fila de botones, al lado de [[ui:Agregar turno]]. Si ya tiene, se ve en un recuadro debajo de sus datos, en el encabezado. <!-- verif: components/patients/profile/office-note.tsx:7-9,245-250 ; components/patients/profile/hero.tsx:295,461 -->
2. Escribí la nota y tocá [[ui:Guardar]]. Admite hasta 2.000 caracteres. Para cambiarla después, tocá [[ui:Editar]] en el recuadro. <!-- verif: components/patients/profile/office-note.tsx:51-53,55 ; lib/patient-office-note-logic.ts:37 -->
3. Para sacarla, abrí la nota y tocá [[ui:Borrar nota]]; confirmá «¿Borrar la nota del consultorio?». <!-- verif: components/patients/profile/office-note.tsx:58,64-66 -->

> info: En el recuadro la nota se corta a dos renglones. Si es larga (140 caracteres o más) o tiene varios renglones, tocá [[ui:Ver todo]] para leerla entera y [[ui:Ver menos]] para plegarla. <!-- verif: components/patients/profile/office-note.tsx:56-57,191-196 -->

> info: La ve y la edita todo el equipo que abre el perfil: Titular, Profesional, Secretaría y Facturación. Soporte la ve pero no la edita. Debajo queda «Editada por <nombre>» o «Borrada por <nombre>», con la fecha. <!-- verif: components/patients/profile/office-note.tsx:7-14 ; lib/patient-office-note-logic.ts:39,42-43 -->

> ojo: No es historia clínica: lo clínico va en las fichas. <!-- verif: lib/patient-office-note-logic.ts:36 -->

> info: Si alguien más cambia la nota mientras la editás, al guardar te avisa «Alguien cambió la nota mientras la editabas. Recargá para ver la última versión.». <!-- verif: lib/patient-office-note-logic.ts:41 -->

captura: pacientes-nota-del-consultorio-1 — La nota del consultorio debajo de los datos del paciente.
captura: pacientes-nota-del-consultorio-2 — El cajón para escribir la nota.

## archivar-y-restaurar · Archivar y restaurar
<!-- meta: roles=Titular,Profesional,Secretaría; donde=archivados; requiere=-; modulo=-; vertical=-; buscar=archivar,restaurar,reactivar,borrar,eliminar,eliminar paciente,eliminar turno,papelera,archivados -->

En el consultorio nada se borra: lo que sacás de la vista se archiva y lo restaurás cuando quieras. En turnos y pacientes el botón dice «Eliminar», pero hace lo mismo que archivar: lo mueve a Archivados. Un paciente archivado conserva sus datos, sus turnos y su historia clínica.

1. Para eliminar (archivar) un paciente, abrí su perfil y tocá [[ui:Eliminar paciente]]. También podés hacerlo desde [[lugar:app:pacientes]]: en el menú «⋯» de la fila, elegí [[ui:Eliminar paciente]]. <!-- verif: components/patients/profile/hero.tsx:623 ; components/patients/patient-archive-flow.tsx:27,143 ; components/patients/patient-row-actions.tsx:94,143 -->
2. Confirmá en «¿Eliminar este paciente?» con [[ui:Eliminar]]: el paciente va a los archivados, deja de aparecer en el listado y, si usaba el portal, se desvincula su cuenta. El aviso dice «Paciente archivado». <!-- verif: components/patients/patient-archive-flow.tsx:29-33 ; components/patients/profile/hero.tsx:89 -->
3. Si el consultorio tiene el módulo de planes, antes te pregunta qué hacer con los planes activos del paciente: el cuadro se llama «Archivar paciente». <!-- verif: components/patients/archive-patient-dialog.tsx:97-100 -->
4. Para volver a mostrarlo, en el perfil del paciente archivado tocá [[ui:Reactivar]] y confirmá «Reactivar paciente». En Pacientes los ves con [[ui:Ver archivados]]. <!-- verif: components/patients/profile/hero.tsx:574-576,623 ; components/patients/patient-archive-flow.tsx:34-36 ; app/(app)/pacientes/page.tsx:311 -->
5. Para restaurar cualquier otra cosa (turnos, archivos, servicios, profesionales), abrí [[lugar:archivados]]: elegí el tipo con los botones de arriba y tocá [[ui:Restaurar]] en la fila. <!-- verif: components/configuracion/panels/archivados-logic.ts:26-28,39 ; components/configuracion/panels/archivados-panel.tsx:12-19 -->

> info: Para eliminar un turno, mirá [[art:agenda/cancelar-un-turno]]: el botón [[ui:Eliminar turno]] también lo mueve a Archivados. Los demás tipos (archivos, servicios, obras sociales, equipo, sedes) siguen diciendo [[ui:Archivar]]. <!-- verif: components/agenda/booking-drawer/status-actions.tsx:149 ; lib/archive-copy.ts:10 -->

> info: En Archivados ves solo los tipos que tu rol puede restaurar. Al restaurar un turno, vuelve cancelado. Restaurar a alguien del equipo le devuelve el acceso y ocupa un lugar del plan: pide confirmación. <!-- verif: components/configuracion/panels/archivados-logic.ts:44-55 ; app/(app)/configuracion/page.tsx:153 ; components/agenda/booking-drawer/status-actions.tsx:83-90 -->

> info: Pueden eliminar pacientes el Titular, el co-titular, el Administrador/a, la Secretaría y el profesional que atiende al paciente. Facturación no: si lo intenta, la app dice «Tu rol no archiva pacientes.». Un profesional que no atiende al paciente tampoco: «No tenés acceso completo a este paciente.». <!-- verif: lib/capabilities.ts:459-469 ; lib/patients.ts:192-204 -->

> info: Los pacientes archivados por deshacer una importación se ven como «Import deshecho» y se reactivan igual. <!-- verif: components/patients/profile/hero.tsx:945-955 -->

> ojo: Eliminar no es borrar: nada se borra desde la app. Si un paciente pide que se borren sus datos, es otro trámite (supresión) y lo gestiona el consultorio con soporte. <!-- verif: lib/legal.ts:33 -->

captura: pacientes-archivar-y-restaurar-1 — El cuadro «¿Eliminar este paciente?».
captura: pacientes-archivar-y-restaurar-2 — La pestaña Archivados con los tipos y el botón Restaurar.
captura: pacientes-archivar-y-restaurar-3 — El perfil de un paciente archivado con el botón Reactivar.
captura: pacientes-archivar-y-restaurar-4 — El menú de la fila de Pacientes con «Eliminar paciente».

## quien-ve-los-datos-de-cada-paciente · Quién ve los datos de cada paciente
<!-- meta: roles=Titular; donde=acceso-hc; requiere=-; modulo=-; vertical=-; buscar=quién ve,visibilidad,datos del paciente,todo el consultorio,cada profesional,historia clínica,custodia,transferir -->

Elegís si cada profesional ve solo los datos de sus pacientes o si todo el consultorio los ve. La historia clínica no depende de esta opción: es siempre de quien la escribe.

1. Abrí [[lugar:acceso-hc]]. <!-- verif: lib/path-hints.ts:96 -->
2. En [[ui:¿Quién ve los datos de cada paciente?]] elegí [[ui:Cada profesional, los de sus pacientes]] (recomendado) o [[ui:Todo el consultorio]]. <!-- verif: components/configuracion/panels/fichas-settings-logic.ts:32-37 -->
3. Si elegís «Todo el consultorio», confirmá con [[ui:Mostrar a todos]]: todos los profesionales van a ver contacto, cobertura, domicilio y turnos de cada paciente, también de los que no atienden ellos. Podés volver a «Cada profesional» cuando quieras. <!-- verif: components/configuracion/panels/fichas-settings-logic.ts:43-47 -->

> info: Con «Cada profesional» ve el contacto, la cobertura y los turnos de los pacientes que tiene a cargo, de los que atiende y de los que le compartieron. La Secretaría y Facturación nunca ven la historia clínica. <!-- verif: components/configuracion/panels/fichas-settings-logic.ts:33-40 -->

> info: En la misma pestaña, el Titular principal o el co-titular puede transferir la historia clínica de alguien que dejó de atender («custodia»). Pide verificación en dos pasos. <!-- verif: components/configuracion/panels/general-panel.tsx:446-459 -->

> pedir: Si no ves esta pestaña, pedíselo al Titular: es una opción delicada que solo ve quien tiene acceso a datos sensibles del consultorio. <!-- verif: components/configuracion/panels/general-panel.tsx:436 -->

captura: pacientes-quien-ve-los-datos-de-cada-paciente-1 — La pestaña Acceso a la historia clínica con las dos opciones.
captura: pacientes-quien-ve-los-datos-de-cada-paciente-2 — El cuadro para mostrar los datos a todos.
