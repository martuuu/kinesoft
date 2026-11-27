# Informe para el abogado · Términos v2, Política de privacidad v2 y supresión a pedido

> **Consultorio Online** (nombre comercial del producto; en el código, `BRAND_NAME`). Informe armado el 18-nov-2026 a
> partir del código del repositorio, para revisión legal. **No contiene datos de pacientes ni de consultorios reales**:
> donde hace falta un ejemplo, es genérico.
>
> Cómo leerlo: cada afirmación sobre el producto tiene su evidencia (archivo y línea) en el **Apéndice técnico** del
> final, con el mismo número de sección. Entre corchetes van los identificadores internos del diseño (por ejemplo
> «C-SUP3») solo para poder rastrearlos; no hace falta seguirlos.
>
> Versión vigente de los textos: **Versión 1 · vigente desde el 31 de octubre de 2026**. Versión propuesta: **Versión
> 2**, con fecha tentativa 31 de diciembre de 2026 (la fecha real la fija el día que des el OK, con al menos 15 días de
> aviso: ver §0).

**Estado al cerrar el trabajo (18-nov-2026, versión final del informe para mandar).**
- **Hecho y listo para publicar con el resto de la tanda** (todavía no está en producción): el circuito de supresión de
  §4 (pedido, identidad, vista previa, ejecución, avisos y constancia), con el **borrado de fichas apagado**; el borrador
  v2 de los dos textos, visible solo en la vista previa de Plataforma; el aviso de 15 días por mail (listo, sin usar
  hasta tu OK); la nueva aceptación del paciente del portal cuando cambie la versión, con la opción de dar de baja la
  cuenta sin aceptar.
- **Sigue igual hasta tu OK**: rige la versión 1, nadie tiene que volver a aceptar nada, `/terminos/proxima` y
  `/privacidad/proxima` no existen públicamente, y la supresión borra **solo la cuenta del portal** (ninguna ficha de un
  consultorio).
- **Pendiente de vos**: aprobar o corregir los textos v2 (Anexo B), el mail (Anexo C) y las plantillas (Anexo D), y
  responder A1–A25 (las A19–A25 son de la tanda GA del 25/26-nov: §9b y «Preguntas»). **Pendiente del operador**: los datos del Anexo E.
- El Anexo B resume el borrador como quedó; el Anexo C y las plantillas 1, 2, 5 y 6 del Anexo D son el texto **literal**
  que usa el sistema (un test compara las plantillas con este informe letra por letra).

---

## 0. Qué te pedimos

1. **Aprobar (o corregir) los dos textos v2**: Términos y condiciones, y Política de privacidad. El borrador vive en el
   repositorio, sin publicar (Anexo B). La versión 1 no se toca hasta que la v2 entre en vigencia.
2. **Aprobar el mail de aviso** de 15 días a todas las personas con cuenta (Anexo C).
3. **Responder las preguntas A1–A13** (y las A14–A25 que se suman) de la sección «Preguntas».
4. **Revisar las plantillas de respuesta a pedidos de acceso, rectificación y supresión** (Anexo D).
5. Confirmarnos qué falta en los **datos del operador** que se muestran en los textos (Anexo E).

**Cómo sigue después de tu OK** (dos publicaciones chicas, nunca un cambio automático por fecha):

| Paso | Qué pasa | Cuándo |
|---|---|---|
| Publicación («push A») | El texto final se publica en `/terminos/proxima` y `/privacidad/proxima` («Entra en vigencia el <fecha>. Hasta entonces rige la versión actual»), se cargan los datos del operador y se manda el aviso por mail desde Plataforma | El día de tu OK |
| Vigencia («push B») | La v2 pasa a ser la vigente. A cada persona con cuenta (equipo de los consultorios y pacientes del portal) se le pide aceptarla con una casilla la próxima vez que ingresa. Se prende el borrado de fichas a pedido del paciente (§4) | **Al menos 15 días después** de completado el aviso |

El sistema no deja hacer el paso B antes de tiempo: la acción de aviso se niega si la vigencia queda a menos de 15 días,
un test automático impide publicar una versión con fecha futura sin aviso completo registrado, y una verificación de
solo lectura contra producción lo vuelve a chequear antes de publicar.

---

## 1. Roles

Hay **dos roles distintos** según el dato. El v1 ya los separa; el v2 los precisa.

| Datos | Quién decide (responsable) | Qué somos nosotros |
|---|---|---|
| **Datos de los pacientes que carga cada consultorio**: ficha (identificación, contacto, cobertura, domicilio), turnos, historia clínica, planes de tratamiento, archivos, ejercicios compartidos, cobros y cargos | **Cada consultorio** (su Titular). Dentro del consultorio, desde el 13-nov la historia clínica es **por profesional**: cada profesional ve la suya y la que otro le comparte (ver §3, fila 10) | **Encargados del tratamiento** (prestadores de servicios de tratamiento de datos, Ley 25.326 art. 25). Tratamos por cuenta e instrucción del consultorio |
| **Cuentas del equipo de los consultorios**: nombre, email, teléfono, contraseña (la guarda el proveedor de ingreso), verificación en dos pasos, matrícula de la persona, foto | **Nosotros** | Responsables |
| **Datos de la suscripción** (plan, cobros, facturación del consultorio) | **Nosotros** | Responsables |
| **Tickets de soporte y consultas de la web** (incluidos los pedidos de privacidad) | **Nosotros** | Responsables |
| **Cuenta del paciente en el portal**: email, nombre, DNI, fecha de nacimiento, teléfono, datos de facturación, domicilios (hasta 5), dispositivos con avisos, aceptación de los legales | **Nosotros** (el v1 no lo dice: ver §3, fila 1) | Responsables. La cuenta es de la persona y sirve para N consultorios; **no** es la ficha de ningún consultorio. El DNI y el nombre de la cuenta no se copian solos a las fichas: el consultorio aprueba cada cambio |
| **Perfil público del profesional** (nombre público, foto si la persona elige mostrarla, especialidad) en el turnero y la página pública del consultorio | El profesional (consiente al publicarlo) y el consultorio | Responsables de la publicación |
| **Registros de seguridad y de Plataforma** (ingresos, aceptaciones, acciones de soporte) | **Nosotros** | Responsables |

**Acceso del soporte.** Si el equipo de Plataforma entra a un consultorio para resolver un problema, el acceso queda
registrado, se le avisa por mail al Titular y lo ve en Configuración › Soporte. Durante ese acceso **no puede leer la
historia clínica**, no cobra, no edita datos de pacientes y no toca la cuenta; escribe solo en una lista cerrada de
acciones de configuración.

---

## 2. Inventario de tratamientos

«Retención real» = lo que hace hoy el código, **no** lo que dice el texto. Donde no encontramos ninguna purga, dice
«indefinida». Regla de producto desde el 14-nov: **en la app nada se borra en forma definitiva**; «eliminar» =
archivar (se puede restaurar). La única excepción es la supresión a pedido del titular (§4).

| # | Dato | Titular | Finalidad | Base (a confirmar por vos) | Rol | Dónde vive | Retención real | Proveedor |
|---|---|---|---|---|---|---|---|---|
| T1 | Cuenta del equipo: email, nombre, teléfono, foto, matrícula de la persona, 2FA (sí/no; el secreto lo guarda el proveedor de ingreso) | Profesional / Secretaría / Titular | Ingresar y operar el consultorio; seguridad | Contrato | Responsable | Base de datos (Supabase, São Paulo) + ingreso (Supabase Auth) | Indefinida. Quitar a alguien del equipo = archivar (deshabilitado, restaurable) | Supabase |
| T2 | Ficha del paciente: nombre, apellido, DNI, fecha de nacimiento, sexo, email y teléfono (y hasta 5 extra de cada uno), domicilio, cobertura (obra social, número de afiliado), contacto de emergencia, notas, y la **«Nota del consultorio»** (nota interna del equipo, no clínica, que el paciente no ve; desde el 18-nov: §9) | Paciente | Atención y gestión del consultorio | Contrato de atención / art. 5 y 8 Ley 25.326 | Encargado | Base de datos | Indefinida. «Eliminar» = archivar. Sin purga | Supabase |
| T3 | Historia clínica: evoluciones (con versiones, anulables pero no borrables), resumen clínico, diagnósticos, planes de tratamiento, escala de dolor (EVA), archivos adjuntos (estudios, imágenes), documentos compartidos al portal | Paciente | Atención; obligación legal del profesional (Ley 26.529) | Art. 8 Ley 25.326; Ley 26.529 | Encargado | Base de datos + almacenamiento de archivos (buckets privados) | **Indefinida y protegida por la base**: ni evoluciones, ni documentos, ni archivos (desde el 18-nov) aceptan un borrado directo | Supabase |
| T4 | Turnos: fecha, hora, profesional, servicio, sede, estado, llegada a recepción, notas del turno; turnos online de personas sin ficha (nombre, email, teléfono) | Paciente | Agenda | Contrato | Encargado | Base de datos | Indefinida. Archivar un turno = cancelarlo y ocultarlo | Supabase |
| T5 | Cobros y plata: copagos, cobros online con Mercado Pago, señas por turno, **seña del plan**, cargos por ausencia, **multa del plan**, montos a cargo de la obra social, reintegros | Paciente (y el consultorio) | Cobrar la atención | Contrato; obligación fiscal | Encargado | Base de datos + Mercado Pago | **Indefinida y protegida por la base** (no se borran). La plata va directo a la cuenta de Mercado Pago del consultorio o del profesional | Supabase, Mercado Pago |
| T6 | Cuenta del paciente en el portal: email, nombre, DNI, fecha de nacimiento, teléfono, razón social / CUIT / condición de IVA si pide factura, hasta 5 domicilios, aceptación de los legales (versión y fecha) | Paciente | Sacar y gestionar turnos, pagar, ver documentos y ejercicios en N consultorios | Consentimiento / contrato | **Responsable** | Base de datos (tablas sin acceso desde la app común: solo por el canal de servicio) | Indefinida. «Eliminar mi cuenta» = archivar (inmediato, restaurable por Plataforma). Supresión real: §4 | Supabase |
| T7 | Ingreso del paciente con código de 6 a 8 números por mail | Paciente | Ingresar sin contraseña | Contrato | Responsable | Base de datos: **solo un hash con clave del email y de la IP** (nunca el email, la IP ni el código en claro) | **2 días** (purga diaria) | Supabase, Resend |
| T8 | Dispositivos con avisos push (dirección técnica que da el navegador y claves de cifrado), con nombre opcional | Equipo y pacientes | Avisos de turnos | Consentimiento (lo activa la persona en su dispositivo) | Responsable | Base de datos | Hasta que la persona lo quita, cierra sesión en ese dispositivo, el navegador lo invalida, o se archiva la cuenta | Supabase; los servicios de push del navegador (Apple, Google, Mozilla) **no figuran** en la lista de proveedores del v1 |
| T9 | Ejercicios: catálogo, ejercicios propios del consultorio con fotos (privados del autor o de todo el consultorio), ejercicios compartidos al paciente con un **link público** `/e/<código>` | Profesional (autor) / paciente (lo compartido) | Indicar ejercicios | Contrato | Encargado | Base de datos + almacenamiento | Indefinida (archivar / revocar). El link público no muestra ni el paciente ni el profesional | Supabase; videos embebidos de **YouTube (modo sin cookies)**, que no figura en la lista del v1 |
| T10 | Importación de pacientes desde planillas (con una nota por fila opcional que pasa a la «Nota del consultorio») | Paciente | Migrar la base del consultorio | Instrucción del consultorio | Encargado | Base de datos (área temporal) | Borradores y descartados: **48 h**. Importaciones confirmadas: al vencer la ventana de deshacer (**7 días**) se vacían el contenido de cada fila, su nota y el nombre del archivo; quedan estados y conteos | Supabase |
| T11 | Mails enviados (recordatorios, códigos, avisos, cobros) | Destinatario | Avisos | Contrato | Responsable (cuenta) / encargado (pacientes) | Resend (envío) + registro de envíos en la base: **hash sha256 sin sal del email** + email enmascarado (`j***@dominio`) + tipo + id | Registro: indefinido. Lo que guarda Resend: según su política (**no lo sabemos**) | Resend (EE. UU.) |
| T12 | Registro de actividad del consultorio (quién hizo qué): acción, id, IP, navegador, detalle | Equipo (y pacientes cuando actúan desde el portal) | Seguridad y trazabilidad | Interés legítimo / seguridad | Encargado | Base de datos | **Indefinida** (el v1 dice 12 meses: §3, fila 7) | Supabase |
| T13 | Registro de seguridad de la cuenta: ingresos, 2FA, **aceptación de los legales** (versión y pantalla), pedidos de supresión; con IP y navegador | Cualquier persona con cuenta | Seguridad; prueba del consentimiento | Interés legítimo / obligación de demostrar el consentimiento | Responsable | Base de datos, **solo inserción** (la base rechaza modificarlo o borrarlo) | **Indefinida** | Supabase |
| T14 | Registro de Plataforma (acciones del equipo que administra el servicio), con el email del administrador que actuó | Administradores | Trazabilidad del soporte | Interés legítimo | Responsable | Base de datos, solo inserción | **Indefinida** | Supabase |
| T15 | Tickets y consultas: nombre, email, teléfono, nombre del consultorio, mensajes | Quien escribe | Soporte, ventas, pedidos de privacidad | Consentimiento / contrato | Responsable | Base de datos + aviso a la casilla de Plataforma | Indefinida (en una supresión, los del titular se reemplazan por textos neutros: §4) | Supabase, Resend |
| T16 | Avisos internos («campana») | Equipo | Avisar eventos | Contrato | Encargado | Base de datos | Indefinida (no encontramos purga) | Supabase |
| T17 | Pantalla de sala de espera (TV) | Paciente | Llamar al paciente | Instrucción del consultorio | Encargado | Navegador de la TV | Solo en pantalla: **nombre de pila e inicial del apellido** («María G.») o la hora del turno | Vercel |
| T18 | WhatsApp (solo si el consultorio conecta su número): mensajes de turnos, con el consentimiento del paciente registrado en la ficha (fecha, quién y versión) | Paciente | Avisos | Consentimiento | Encargado | Base de datos + Meta | Indefinida; los mensajes recibidos se guardan sin vínculo, solo con un hash con clave | Meta WhatsApp Business (apagado salvo que el consultorio lo conecte) |
| T19 | Errores técnicos | — | Corregir fallas | Interés legítimo | Responsable | Sentry (solo del servidor; con redacción automática de emails, DNI, tokens, cookies y encabezados de autenticación, y desde el 18-nov también de la fila que la base adjunta a un error, y sin datos personales por defecto) | Según Sentry (**no la fijamos nosotros**) | Sentry (EE. UU.) |
| T20 | Copias de seguridad | Todos | Recuperación ante fallas | Seguridad | Responsable / encargado | Backups de Supabase + copias completas de la base que el operador baja a su computadora antes de cada cambio de estructura | **A confirmar** (dato que falta: Anexo E) | Supabase; equipo del operador |
| T21 | Límites de uso (direcciones IP por un rato) | Visitantes | Frenar abusos | Interés legítimo | Responsable | Memoria del servidor; Upstash cuando se contrate | Minutos | Upstash figura en la lista, pero **su contratación está diferida**: hoy el límite es por instancia |

---

## 3. Diferencias entre el texto publicado (v1) y el producto

Cosas que el producto hace o dejó de hacer y que el v1 no refleja, o que el v1 promete y el producto no hace. Columna
«v2»: cómo lo propone el borrador.

| # | Tema | Qué dice el v1 | Qué hace el producto | En el v2 |
|---|---|---|---|---|
| 1 | **Cuenta del paciente y domicilios** | Solo dos roles: datos de pacientes (encargados) y «datos de tu cuenta… del consultorio» (responsables). No menciona la cuenta del portal | Desde el 12-nov existe la cuenta del paciente con perfil (DNI, nacimiento, datos fiscales) y hasta 5 domicilios, de la que somos responsables | «Somos responsables de la cuenta del paciente»; lista de datos (perfil, DNI, fiscales, domicilios, dispositivos) |
| 2 | **Ingreso con código** | No lo menciona | El paciente ingresa con un código por mail; se guardan hashes con clave del email y de la IP por 2 días | Se describe en «Qué datos tratamos» |
| 3 | **Avisos push** | La lista de proveedores no incluye los servicios de push | El equipo y los pacientes pueden activar avisos en su navegador. El contenido viaja **cifrado de punta a punta** (protocolo estándar de Web Push): el servicio del navegador (Apple, Google o Mozilla, según el navegador) ve la dirección técnica del dispositivo, no el texto. Los avisos no llevan el nombre del paciente | Apple, Google y Mozilla como proveedores de push |
| 4 | **Cookies `ks_bm`, `ks_claim`, `ks_ui`, `ks_push_sub`, `ks_recovery`** | **Ya están declaradas** en la lista de cookies | Entraron al texto publicado **sin subir la versión** (no se volvió a pedir la aceptación) | Siguen declaradas; el cambio de versión regulariza |
| 5 | **Import con área temporal** | No lo menciona | El consultorio sube su planilla; el contenido queda 48 h (borradores) o 7 días (confirmados, para poder deshacer) y después se vacía | Se describe en «Cuánto tiempo guardamos» |
| 6 | **Ejercicios con fotos y link público; YouTube** | No lo menciona | Fotos propias de cada consultorio; link público `/e/<código>` que no muestra al paciente; videos embebidos de YouTube en modo sin cookies (igual el navegador del paciente se conecta a YouTube) | YouTube como proveedor; link público descripto |
| 7 | **«Los registros técnicos, 12 meses»** | 12 meses | **No hay ninguna purga**: el registro de actividad, el de seguridad y el de envíos de mail son indefinidos (el de seguridad y el de Plataforma, además, no se pueden borrar por diseño) | Se corrige el texto a lo que hace el producto (decisión por defecto; ver A10) |
| 8 | **«90 días… los borramos»** (Política y Términos) | Después de la baja, 90 días para descargar el export; después se borra | **No existe ningún borrado de consultorios.** La baja de la suscripción deja el consultorio **en solo lectura**, sin plazo, y sigue pudiendo exportar. Choca con la regla «nada se purga» y con la protección de la historia clínica en la base | Se reescribe la retención (ver A8) |
| 9 | **«El export completo»** | El consultorio tiene «siempre disponible el export completo»; «los datos que cargás son tuyos: podés exportarlos» | El export (un JSON, solo Titular o Co-titular, con verificación en dos pasos) **no incluye**: los cargos por ausencia y su regla, la seña del plan y su regla; y de los archivos lleva **solo los datos** (nombre, tipo, fecha), **no los archivos en sí** (cada archivo se descarga desde la ficha). La historia clínica de cada paciente se descarga además por separado | Hay que elegir: completar el export (trabajo de código) o ajustar «completo». Lo marcamos para que lo decidas con nosotros |
| 10 | **Historia clínica por profesional** | «El responsable es cada consultorio» | Desde el 13-nov cada profesional ve solo su historia clínica y la que otro le comparte explícitamente (con registro de cada permiso); el Titular no ve la ajena. Si un profesional deja de atender, su historia pasa a un «custodio» | Se aclara quién accede dentro del consultorio (ver A2 y A8) |
| 11 | **Cargos por ausencia** (desde el 14-nov) | No los menciona | El consultorio puede cobrar un cargo por no venir o cancelar tarde, con mail al paciente y la sección «Cargos» en el portal | Términos: cláusula de cargos, seña y multa del plan |
| 12 | **Aviso de 15 días** | «Si cambiamos algo importante, te avisamos por email con 15 días de anticipación» | **No existía un mecanismo** de aviso. Se construye en esta tanda (Anexo C) y es el que se usa para la v2 | Sin cambio de texto; ahora se cumple |
| 13 | **Pacientes que no volvían a aceptar** | «Un cambio sustancial es una versión nueva: se vuelve a pedir la aceptación a todos» | Al equipo sí se le pide la versión vigente. Al **paciente del portal** se le pedía aceptar **una sola vez**, sin mirar la versión. Se corrige en esta tanda: con la v2, el paciente vuelve a aceptar con una casilla | Sin cambio de texto; ahora se cumple |
| 14 | **«Eliminar tu cuenta» del portal** | La baja archiva la cuenta y «si además querés que suprimamos esos datos, pedilo por el mismo formulario». Esta sección se reescribió el 14-nov **sin subir la versión** (no cambiaba qué datos se tratan ni para qué) | Desde esta tanda existe la supresión real (§4) | Sección de supresión con lo que se borra, lo que se conserva y lo que queda |
| 15 | **«Escribile primero a tu consultorio»** / «tratar los datos solo según las instrucciones del consultorio» | Nosotros no borramos una ficha por nuestra cuenta | Con la v2 se borra la ficha **sin historia clínica ni cobros** a pedido del titular verificado, por instrucción permanente del consultorio (§4) | Cláusula de instrucción permanente en el acuerdo de tratamiento (ver A1) |
| 16 | **Menores: «junto con los de su representante legal»** | Los datos del menor los carga el consultorio junto con los de su representante | La ficha **no tiene un campo de representante legal**: solo «contacto de emergencia» (nombre, relación, teléfono). El portal no pide edad | Ver §8 y A11 |
| 17 | **Upstash** | Figura como proveedor | Su contratación está diferida: hoy no se usa | Se puede dejar (listar de más no daña) o sacar hasta que se contrate |

---

## 4. Supresión a pedido del titular

### 4.1 Qué cambia

Hasta ahora el paciente podía **dar de baja** su cuenta del portal (se archiva y se puede recuperar), pero la supresión
definitiva era un pedido por formulario sin un circuito en la app. Desde esta tanda hay un circuito completo. La
**unidad de supresión es la cuenta del portal**, nunca un email o un DNI suelto: así no se toca la ficha de un homónimo
ni la de un familiar que comparte la casilla, y no se revela en qué consultorios se atiende alguien.

### 4.2 Flujo

1. **Pedido.** Dos caminos:
   - por el formulario público de privacidad (`/contacto?motivo=privacidad`): se abre un ticket;
   - desde el portal, con sesión: en «Eliminar mi cuenta», la casilla «Además quiero que supriman mis datos».
2. **Identidad.**
   - Pedido por formulario: un administrador de Plataforma busca la cuenta y pide la confirmación. El sistema manda un
     **link de un solo uso a la casilla de la cuenta**, nunca a la que se tipeó en el formulario. Vence a las **72 horas**,
     se reenvía hasta **3 veces**, y con **10 intentos fallidos** el pedido se cierra. Abrir el link no confirma nada
     (un previsualizador de mails no puede confirmar): hay que tocar «Confirmo que quiero suprimir mi cuenta y mis datos».
     La respuesta es la misma para un link inválido, vencido o ya usado.
   - Pedido desde el portal: la sesión vale como identidad. Si ya había un pedido abierto por el formulario para esa
     cuenta, la sesión lo confirma (no se abre otro).
   - **Sin vía manual**: quien perdió el acceso a su casilla no se puede verificar desde la app (ver A5).
3. **Vista previa.** El administrador ve, por consultorio, «Se borra» o «Se conserva» y el motivo, **sin nombre ni DNI
   del paciente**. El alcance queda firmado: si cambió entre la vista previa y la ejecución (por ejemplo, alguien cargó
   una evolución), no se ejecuta.
4. **Ejecución**, por una persona de Plataforma, con verificación en dos pasos reciente y tipeando el email de la
   cuenta. Primero se da de baja la cuenta (si el titular no lo había hecho) y se bloquea el ingreso; después todo va en
   **una sola transacción** (o se hace todo o no se hace nada). Si la ejecución se corta, la cuenta queda dada de baja
   (sin acceso, recuperable) y se reintenta. En producción no se puede ejecutar si falta la casilla de Plataforma que
   recibe la constancia (paso 5).
5. **Después**: se borra el acceso en el proveedor de ingreso (si falla, queda «Falta borrar el acceso» con reintento),
   sale el **mail de resultado** al titular, se avisa al Titular de cada consultorio y se manda una constancia sin datos
   personales a la casilla de Plataforma (sirve para repetir la supresión si alguna vez hay que restaurar un backup
   anterior).

**Cuentas que no se suprimen por esta vía**: la de alguien que además es del equipo de un consultorio, profesional o
administrador de Plataforma («Esta cuenta también es del equipo de un consultorio: no se suprime por esta vía»).

### 4.3 Criterio: qué ficha se borra y cuál se conserva

Entran solo las fichas **vinculadas a esa cuenta** en cada consultorio (incluida la que se desvinculó de esa cuenta y no
pasó a otra). Una ficha **se borra entera solo si la persona nunca fue atendida, nunca pagó y no debe nada**. Lista
cerrada de lo que obliga a conservar (cualquiera alcanza):

| Tipo | Obliga a conservar |
|---|---|
| Historia clínica | Cualquier evolución (también anulada); documento compartido; resumen clínico; permiso de acceso a la historia (vigente o revocado); **cualquier plan de tratamiento** (también sin sesiones o archivado); escala de dolor; **cualquier archivo** (vivo o archivado, de cualquier categoría, incluida «Otro»); caso del asistente de diagnóstico; texto clínico en la ficha; **ejercicio compartido** (vigente o revocado) |
| Atención | Turno atendido, con llegada a recepción, o **un turno pasado que nadie cerró** (se presume atención) |
| Plata | Cualquier cobro online o asignación de un pago; cualquier cargo por ausencia; pago no abandonado; turno pagado o con seña; turno con monto a cargo de la obra social |
| Términos | Si la ficha sería borrable pero **todavía rige el v1**: se conserva («la borra el consultorio») |

**No** obligan a conservar: turnos futuros, cancelados o ausentes sin cargo; cobertura; contacto de emergencia; pedidos
de cambio de datos; pedidos de vínculo; mensajes de WhatsApp; un pago abandonado en cero.

**Ficha que se borra**: se borran la ficha, sus turnos (los futuros liberan el horario), sus mensajes de WhatsApp, el
registro de los mails de esa ficha y de sus turnos, y los avisos internos que la nombran; se vacía el detalle del registro
de actividad que la cita (quedan las filas, sin contenido), y la IP y el navegador solo donde el actor fue el propio
paciente. Para no tocar datos de otra persona del mismo consultorio: un aviso interno con link se borra solo si el link
es a **esa** ficha, y uno que no lleva a ninguna ficha solo si nombra al paciente como palabra entera (no «Ana» dentro de «Mariana»); el
registro de mails de otra ficha que comparte la casilla (un familiar, un menor) no se toca.

**Ficha que se conserva**: queda desvinculada de la cuenta y **no se toca nada más** (el consultorio decide sobre sus
datos; ver A12).

### 4.4 Qué se borra de la cuenta

Perfil (nombre, DNI, nacimiento, teléfono, datos fiscales), domicilios, dispositivos con avisos, pedidos de vínculo,
preferencias, favoritos, avisos, la foto si había, el registro de envíos de mails a esa casilla, y la cuenta de ingreso.
Los tickets del titular se reemplazan por textos neutros («Titular suprimido», «[Mensaje suprimido a pedido del
titular]»). Si después vuelve a ingresar con el mismo email, se crea una cuenta nueva y vacía.

### 4.5 Qué queda

Los registros de la base que quedan no tienen nombre, DNI, teléfono ni domicilio; el email, donde aparece, va como hash y,
en el registro de envíos de mails, también **enmascarado** (primera letra y dominio, `j***@dominio`). Los backups y los
mails ya enviados son otra cosa: conservan los datos tal como estaban (ver el último punto).

- **Registro de seguridad** de la cuenta: queda con el id huérfano, **con IP y navegador** (la base no deja modificarlo).
- **Registro de Plataforma**: queda con el id huérfano. El paciente **nunca figura como actor** ahí (si figurara,
  quedaría su email, porque ese registro guarda el email de quien actúa): el código lo prohíbe y un test lo verifica.
- **Constancia del pedido** (ids, fechas, estado y conteos).
- Ids huérfanos en columnas de rastro de las fichas conservadas.
- Hashes con clave del email y la IP del ingreso con código, **hasta 2 días**.
- Mensajes de WhatsApp recibidos sin vínculo (solo un hash con clave).
- **Los backups** (hasta que se renuevan) y **los mails que ya se mandaron**: no se editan, así que conservan **todo**
  (nombre, email y lo que dijera el mail) tal como estaba cuando se hicieron.
- **En los consultorios que conservan la ficha** (precisión de esta tanda):
  - el **registro de actividad** de ese consultorio con las acciones que hizo el propio paciente (desde el portal), con
    su **IP y navegador**;
  - el **registro de envíos de mails** de ese consultorio con el **hash sha256 sin sal del email** (con el email a mano,
    alguien con acceso a la base podría comprobar que es el mismo) y el **email enmascarado** (primera letra y dominio,
    `j***@dominio`: con un dominio propio, eso solo ya puede identificar a la persona).

  Las dos cosas quedan porque la ficha se conserva y el consultorio decide sobre ella (ver A4 ampliada).
- **Residuos que encontramos al revisar** (van también a A4):
  - el **aviso a la casilla de Plataforma** de un pedido nuevo hecho desde el portal lleva el nombre y el email del titular
    (es un mail: no se edita);
  - con el borrado de fichas prendido: un **aviso interno sin link** que nombra a otra persona con el mismo nombre y
    apellido exactos se borra igual (residuo hacia el lado de borrar de más, nunca de dejar datos), y si la ficha borrada
    vino de una **planilla importada** que todavía no se vació sola (7 días), desde el 18-nov la supresión vacía en el
    momento la primera fila guardada de la planilla y el nombre del archivo cuando nombran a esa persona (por su DNI,
    email, teléfono o nombre completo). Queda un residuo menor: una fila guardada que la nombre solo de otra forma (por
    ejemplo, solo con su nombre de pila);
  - si la cuenta cambió de email después del aviso de 15 días, el registro de ese mail queda con el hash y el email
    enmascarado de la casilla vieja.

### 4.6 Plazos

El ticket muestra el **vencimiento legal: 5 días hábiles** desde el pedido (entendemos que es el plazo del art. 16 de la
Ley 25.326; confirmalo). Cuenta de lunes a viernes y **no descuenta feriados** (el sistema no tiene calendario): el plazo
que muestra es igual o más corto que el real, nunca más largo. El reloj corre aunque el titular tarde en confirmar el
link: si no confirma, el pedido se cierra «sin confirmar». La ejecución la hace una persona: no es automática. Ver A18
(desde cuándo corren los plazos).

### 4.7 Avisos

- **Mail al titular** con el resultado: qué se suprimió de la cuenta; en cuántos consultorios se borró la ficha (sin
  nombrarlos) y **cuáles conservan la ficha, por nombre**, con el motivo genérico («conserva tu historia clínica, como
  lo exige la ley 26.529» o «los registros de cobro») y que la copia se la pide a ese consultorio; dice además que los
  turnos de las fichas borradas también se borraron (ver A6). Un consultorio donde se borró una ficha y se conservó otra
  de la misma cuenta figura solo entre los que conservan. **Mientras el borrado de fichas esté apagado**, las fichas que
  se borrarían salen en un párrafo aparte: «En estos consultorios tu ficha no tiene historia clínica ni registros de
  cobro, pero todavía no la podemos borrar: se conserva hasta que habilitemos el borrado y le avisamos a tu consultorio.»
  (Cambiado el 18-nov: el texto anterior le decía al titular «pedíselo a él», pero en la app el consultorio no puede
  borrar una ficha, solo archivarla. Ver A6.)
- **Al Titular del consultorio**, en la campana:
  - ficha borrada, **sin nombre ni link**: «Se suprimió la ficha de un paciente a su pedido» / «Ejerció su derecho de
    supresión (Ley 25.326). No tenía historia clínica ni cobros. Se liberaron N turnos»;
  - ficha conservada, con link a la ficha: «Un paciente pidió la supresión de sus datos» / «Su ficha se conserva porque
    tiene historia clínica o cobros (Ley 26.529). Ya no está vinculada al portal»;
  - ficha conservada **solo porque el borrado está apagado**, con link: «Ejerció su derecho de supresión (Ley 25.326).
    Su ficha no tiene historia clínica ni cobros, pero el borrado todavía no está habilitado: se conserva y ya no está
    vinculada al portal. Si te pide que la borres, por ahora solo podés archivarla.»

### 4.8 La cláusula de instrucción permanente (y por qué el borrado de fichas sale apagado)

El v1 nos compromete a «tratar los datos solo según las instrucciones del consultorio», así que **no podemos borrar una
ficha por nuestra cuenta**. Por eso:

- la **supresión de la cuenta** funciona desde el deploy de esta tanda (somos responsables de la cuenta, y el v1 ya
  dice «pedilo por el mismo formulario»);
- el **borrado de fichas** sale **apagado**: hasta la vigencia de la v2, toda ficha borrable se conserva con el motivo
  «Términos» y el mail le dice al titular que la ficha «se conserva hasta que habilitemos el borrado y le avisamos a tu
  consultorio».

La v2 de los Términos suma, en el acuerdo de tratamiento, esta cláusula (texto base del diseño, para que la ajustes):

> «El consultorio nos instruye a suprimir, a pedido del titular verificado, las fichas sin historia clínica ni registros
> de cobro, y le avisamos.»

No hay aprobación caso por caso del consultorio en la app (la alternativa era una aprobación del Titular con 5 días
hábiles; se descartó). Ver A1.

**Sin lista de exclusión**: si el consultorio vuelve a importar una planilla vieja, la ficha borrada vuelve. Lo dejamos
anotado por si te parece que hay que impedirlo.

---

## 5. Seguridad e incidentes

**Lo que hay** (todo verificado en el código):

- HTTPS en todo el sitio y cifrado en reposo provisto por el proveedor de base de datos.
- **Aislamiento por consultorio** en la base (políticas por fila) y además un filtro por consultorio escrito en cada
  consulta; un test automático lo controla en cada cambio.
- Verificación en dos pasos para las cuentas de los consultorios (por mail o app), y verificación reciente para las
  acciones sensibles (exportar todo, dar de baja la suscripción, suprimir).
- Credenciales de terceros (Mercado Pago, WhatsApp) guardadas selladas.
- Historia clínica, plata y registros de seguridad **protegidos por la propia base** contra el borrado.
- Registro de actividad del consultorio, de seguridad de las cuentas y de Plataforma.
- Soporte sin acceso a la historia clínica (§1).
- Mails sin contenido clínico: los mails a pacientes llevan fecha, hora, consultorio y profesional; nunca servicio,
  diagnóstico, notas ni documentos. Los avisos push y la pantalla de sala no llevan el nombre completo.
- Errores técnicos con redacción automática de datos personales.
- Copias de seguridad del proveedor y una copia completa de la base antes de cada cambio de estructura.

**Lo que falta**:

- **No hay un procedimiento escrito de respuesta a incidentes** (quién decide, en cuánto tiempo se avisa al consultorio,
  qué se le avisa a la AAIP y a los titulares). Los Términos prometen «avisarle sin demora si ocurre un incidente de
  seguridad». Te pedimos el contenido mínimo y lo escribimos.
- Las **copias completas que el operador baja a su computadora** contienen todos los datos, incluida la historia
  clínica. Falta definir cuánto se guardan y cómo se protegen (disco cifrado, borrado). Va al Anexo E.
- **El límite de uso por IP es por instancia** hasta que se contrate Upstash: frena poco frente a un ataque distribuido.

---

## 6. Transferencias internacionales y proveedores

| Proveedor | Región | Qué trata | En el v1 |
|---|---|---|---|
| Supabase | São Paulo (Brasil) | Base de datos, archivos, ingreso | Sí |
| Vercel | São Paulo (Brasil) | Servidores de la aplicación | Sí |
| Upstash | São Paulo (Brasil) | Límites de uso (contratación diferida) | Sí |
| Resend | EE. UU. | Envío de mails (destinatario y contenido del mail) | Sí |
| Mercado Pago | Argentina | Suscripción y cobros online de los consultorios | Sí |
| Meta WhatsApp Business | EE. UU. | Mensajes, solo si el consultorio conecta su número | Sí |
| Sentry | EE. UU. | Errores técnicos, con redacción | Sí |
| **Google Analytics 4** | EE. UU. | Medición del sitio público y del alta (páginas vistas y botones), solo con consentimiento; **apagado hasta la versión 2** (A25) | **No** |
| Google y Facebook | EE. UU. | Ingreso con esas cuentas (opcional) | Sí (aparte de la lista) |
| **Servicios de push** de Apple, Google y Mozilla | EE. UU. (según el navegador) | Dirección técnica del dispositivo; el contenido va cifrado | **No** |
| **YouTube** (modo sin cookies) | EE. UU. | Videos de ejercicios embebidos: el navegador del paciente se conecta a YouTube (IP) | **No** |

El v1 dice que las transferencias se hacen «con cláusulas contractuales que protegen los datos según la Disposición
AAIP 60-E/2016». **No tenemos constancia de que esas cláusulas estén firmadas** con cada proveedor (en general se
aceptan los términos estándar de cada uno). Ver A9.

---

## 7. AAIP y defensa del consumidor

- **Registro de la base en la AAIP**: no sabemos si está inscripta. Si lo está, el número se muestra en los textos
  (Anexo E). Ver A9.
- Los dos textos obligatorios de la AAIP (derecho de acceso gratuito cada seis meses y atribución del órgano de control)
  están **literales** en el v1 y siguen literales en el v2; un test compara letra por letra.
- **Baja de la suscripción** (el consultorio): botón «Dar de baja la suscripción» en Configuración, con confirmación y
  **verificación en dos pasos**. La baja rige al fin del período pagado; hasta entonces hay acceso completo y se puede
  deshacer; después el consultorio queda en solo lectura y puede reactivar. Con el cobro de la suscripción apagado
  (modo «sin cobro»), la sección no se muestra y la baja se pide por ticket.
- **Baja de la cuenta del paciente**: «Eliminar mi cuenta» en los Ajustes del portal, inmediata, sin verificación extra.
  Cuando cambie la versión, la pantalla que le pide aceptar la v2 ofrece también «¿No estás de acuerdo con la versión
  nueva?» con la misma baja (y la casilla de supresión), sin tener que aceptar: así el «podés dar de baja tu cuenta» del
  mail de aviso sigue siendo cierto después de la vigencia.
- **Baja de una cuenta del equipo**: no hay botón en la app; se pide al Titular o a soporte. El mail de aviso se lo dice
  al equipo (Anexo C).
- Ver A13 (si nos alcanza la obligación de un botón de baja o de arrepentimiento, y si la verificación en dos pasos
  para la baja es un obstáculo).

---

## 8. Menores y datos sensibles

- La historia clínica, el diagnóstico, la escala de dolor, los archivos clínicos y los ejercicios indicados son **datos
  de salud (sensibles)**. Los carga el consultorio. El v1 ya lo dice.
- La ficha registra **sexo** y, si el consultorio usa WhatsApp, el **consentimiento del paciente para WhatsApp** (fecha,
  quién lo registró y versión).
- **Menores**: el v1 dice que los carga el consultorio «junto con los de su representante legal», pero no hay un campo
  de representante (solo «contacto de emergencia»). El **portal del paciente no pide edad**: un menor puede crearse una
  cuenta con su email. Ver A11.

---

## 9. Lo nuevo de CF6 (tandas del 17 y 18-nov)

| Novedad | Qué trata | Para el texto |
|---|---|---|
| **Seña del plan** | Un pago único al empezar un plan de tratamiento. Se cobra en el consultorio, por link de pago o con «Pagar la seña» en el portal (Mercado Pago). Al cerrar el plan puede quedar a favor del paciente o reintegrarse. No se borra nunca | Términos v2 (cobros) |
| **Multa del plan** | El cargo por ausencia en un turno de un plan, con su propia regla. Sale el mail del cargo al paciente y aparece en «Cargos» del portal | Términos v2 (cobros) |
| **Ejercicios «Solo yo» / «Todo el consultorio»** | El ejercicio privado lo ven su autor, el Titular y el Co-titular. **El soporte de Plataforma no** | Política v2 (accesos) |
| **«Restaurar miembro» desde Plataforma** | Plataforma puede devolver al equipo a alguien que el consultorio había quitado (vuelve sin permisos extra); queda registrado | Política v2 (acceso del soporte) |
| **Archivos de la historia clínica que no se borran nunca** | Desde el 18-nov la base rechaza el borrado directo de un archivo adjunto | Refuerza «nada se purga» frente a «90 días… los borramos» (§3, fila 8) |
| **Supresión a pedido** | §4 | Política v2 (derechos) y Términos v2 (instrucción permanente) |
| **«Nota del consultorio»** (tanda del 18-nov, antes de publicar) | Una nota interna por paciente que escribe el equipo del consultorio (por ejemplo «prefiere turnos a la mañana»). **No es historia clínica.** La ve y la edita el equipo que abre el perfil del paciente, con quién la editó por última vez y cuándo. **El paciente no la ve nunca** (ni en el portal ni en mails) y no aparece en la agenda, la recepción ni los reportes. Se puede cargar al importar una planilla. Sale en el export completo del consultorio. En una supresión se borra con la ficha y no obliga a conservarla (no es historia clínica ni cobro) | Política v2: es un dato más de la ficha (T2), del consultorio, que el titular no ve. ¿Hace falta mencionarlo aparte o alcanza con «notas» de T2? |
| **Alta del portal precargada** | Cuando el paciente crea su cuenta del portal desde la invitación de su consultorio, el formulario viene con su nombre, apellido, DNI y celular **tal como los cargó ese consultorio**, solo si su ficha ya está vinculada a esa cuenta (nunca por coincidencia de email). Los puede corregir; lo que cambie no se le pasa al consultorio | Política v2 (cuenta del paciente, T6) |

---

## 9b. /condiciones y botones de arrepentimiento y baja (25-nov, tanda WA2)

Decisión 7 de Martin (24-nov): para publicar el pago anual, una página `/condiciones` y, en el pie de toda página del
sitio, «Botón de arrepentimiento» y «Darme de baja».

- **`/condiciones`** («Condiciones de contratación»): precios finales de cada plan **leídos del catálogo** (lo que se
  carga en Plataforma › Precios; ningún número está escrito en el código), sin IVA discriminado; en la etapa anual, el
  total del año y su equivalente por mes; los días de prueba del catálogo; la oferta lanzamiento con su vigencia (hoy
  hasta el 31-03-2027, también del catálogo); cómo se cancela; el derecho de arrepentimiento (10 días corridos, Ley 24.240
  art. 34, Res. 424/2020) con reintegro por el mismo medio; y quién presta el servicio (los datos del Anexo E apenas se
  carguen; mientras tanto remite a los Términos). Los párrafos a revisar están marcados en
  `components/marketing/conditions/content.ts` con `// LEG-ABOGADO:`.
- **Los dos botones** llevan a un formulario público (`/contacto?motivo=arrepentimiento|baja`) que **no pide iniciar
  sesión** (tampoco a quien tiene una abierta) ni registrarse: nombre, email, consultorio y un mensaje ya escrito. El
  pedido entra como ticket a Plataforma con el tema «Arrepentimiento» o «Baja» y en pantalla se muestra el **número de
  pedido**. Hoy no se le manda un mail de constancia a quien lo pidió (ver A21).
- **Baja desde la app**: sigue el botón «Dar de baja la suscripción» de Configuración (§7), que solo aparece con el cobro
  por Mercado Pago prendido; el botón del pie es la vía para todos los demás casos.
- **Casilla de WhatsApp pretildada** (decisión 2 de Martin, misma tanda): el consultorio puede elegir que la casilla de
  avisos por WhatsApp aparezca tildada al cargar un paciente, con el texto legal a la vista y destildable; prenderla le
  pide al consultorio aceptar la declaración «Confirmo que el consultorio le informa a cada paciente, al cargarlo, que va
  a recibir avisos de sus turnos por WhatsApp y que puede darse de baja respondiendo BAJA». Ver A22.
- **Avisos por WhatsApp nuevos** (misma tanda): cuando el equipo del consultorio cancela un turno que el paciente ya
  conocía, le llega un aviso; y los avisos pueden salir desde el número del consultorio **o del profesional que lo
  atiende** (si el consultorio no tiene número propio). Por eso cambió el texto del consentimiento (versión
  `wa-2026-11-v2`; quienes aceptaron la v1 siguen valiendo) y hay dos plantillas nuevas. Los textos, en A23.

Preguntas: A19-A24. La analítica del sitio (GA4, apagado hasta la versión 2) va aparte, en A25.

## 10. Anexos

### Anexo A · Texto v1 (vigente)

Publicado en `/terminos` y `/privacidad` (Versión 1 · vigente desde el 31 de octubre de 2026). Fuente:
`components/legal/terminos-content.tsx` y `components/legal/privacidad-content.tsx`. Lo podés leer directo en la web;
si lo preferís en PDF o Word, te lo mandamos.

### Anexo B · Borrador v2 con sus diferencias

> **Cambio de rótulo del 21-nov (GA corrida 7, SET-3P):** en el portal, «Ajustes» pasó a llamarse **«Mi cuenta»**. El borrador
> v2 ya dice «Mi cuenta» (`next/privacidad-content.tsx` y `next/terminos-content.tsx`); si el PDF que tiene el abogado dice
> «Ajustes», es solo el nombre de la pantalla. El texto vigente (v1) no cambió: su link sigue en `/portal/ajustes`, que
> redirige a Mi cuenta.

El borrador vive en `components/legal/next/*` y se ve **solo** en la vista previa de Plataforma (Plataforma › Legales),
con el cartel «Borrador · no vigente». Te lo mandamos en PDF o Word junto con este informe. Cada punto que depende de una
respuesta tuya está marcado en el código con la pregunta (A1…A13). Resumen de lo que cambia respecto del v1, **como quedó
el texto al cerrar esta tanda**:

**Política de privacidad v2** (secciones: Quiénes somos · Roles · Qué datos tratamos · Para qué · Proveedores · Acceso del
soporte · Seguridad · Cuánto tiempo guardamos los datos · Tus derechos · Cómo eliminar tu cuenta del portal y suprimir tus
datos · Cookies · Menores · Cambios · Contacto)
- **Roles**: somos responsables de la cuenta del paciente del portal.
- **Datos**: perfil, DNI, datos fiscales, domicilios y dispositivos de la cuenta del paciente; ingreso con código.
- **Proveedores**: suma los servicios de push (Apple, Google, Mozilla y Microsoft, que el código también acepta) y
  YouTube. Los lista dentro de los proveedores del acuerdo de tratamiento aunque, más que subencargados, son terceros que
  usa el navegador de la persona (ver A9).
- **Retención reescrita**: sin «90 días… los borramos» ni «registros técnicos, 12 meses»; dice lo que hace el producto
  (§2 y §3): import a las 48 h / al vencer el deshacer, códigos a los 2 días, registros de seguridad «mientras exista el
  servicio», Sentry «el tiempo que fija su servicio» y los backups «por un tiempo limitado», sin número hasta que el
  operador dé la retención (Anexo E). **Pendiente de ajustar con tu OK:** la frase «No borramos datos por el paso del
  tiempo» es un universal que la misma lista desmiente (import, códigos) y que tampoco vale para algunas ediciones que
  borran en duro (por ejemplo, la cobertura o el contacto de emergencia al reemplazarlos); proponemos «Salvo lo que se
  detalla abajo, no borramos datos por el paso del tiempo…».
- **Tus derechos**: acceso en 10 días corridos y rectificación o supresión en 5 hábiles (ver A18), y la identidad por
  un link al email de la cuenta, nunca a otra dirección.
- **«Cómo eliminar tu cuenta del portal y suprimir tus datos»**: los pasos con los rótulos reales de la app («Eliminar
  mi cuenta», «Además quiero que supriman mis datos», «Dar de baja mi cuenta» / «Dar de baja y suprimir»); qué se
  suprime, qué se conserva (Ley 26.529) y **lo que queda** en dos grupos: los registros de la base (sin nombre, DNI,
  teléfono ni domicilio; el email como hash y abreviado, `j***@dominio.com`) y, aparte, los backups y los mails ya
  enviados, que conservan los datos tal como estaban. Sin lista de exclusión: si un consultorio vuelve a cargar a la
  persona, la ficha vuelve.
- **Cambios**: aviso con 15 días y nueva aceptación.
- Los textos de la AAIP siguen literales y toda cookie del código está declarada.

**Términos v2**
- **Acuerdo de tratamiento**: la cláusula de instrucción permanente (§4.8), con la lista completa de lo que obliga a
  conservar (historia clínica, documentos, resumen, notas o diagnóstico, **registros de dolor, un caso clínico**, planes,
  archivos, ejercicios compartidos, un turno atendido o pasado sin cerrar, **un turno facturado a la obra social**, un
  pago, una seña o un cargo).
- **Baja y conservación**: lo que pasa con el consultorio al darse de baja (§3, fila 8).
- **Cobros**: seña y multa del plan; cargos por ausencia.

### Anexo C · Mail de aviso (texto final)

Es el texto **literal** de la plantilla que usa el sistema (`lib/email/templates-legal.ts`). Reglas: sin datos de
pacientes ni nombres de consultorios (el mismo texto para todos: nombrar un consultorio diría de quién es paciente esa
casilla); un mail por persona; sale al equipo de los consultorios activos (incluidos los suspendidos; no a los dados de
baja) y a los pacientes con cuenta que aceptaron los legales y no son del equipo de ningún consultorio; quien es equipo y
paciente a la vez recibe uno solo, el del equipo. Se manda por tandas de 40 desde Plataforma › Legales y queda
registrado a quién salió y si se entregó. El aviso se da por **completo** recién cuando salió a todos y no quedan mails
fallidos que se puedan reintentar; desde esa fecha se cuentan los 15 días.

> **Asunto:** Cambios en los Términos y la Política de privacidad desde el <fecha>
>
> *(texto previo, el que se ve en la bandeja)* El <fecha> cambian los Términos y la Política de privacidad.
>
> **Actualizamos los Términos y la Política de privacidad**
>
> El <fecha> entran en vigencia versiones nuevas de los Términos y condiciones y de la Política de privacidad de
> Consultorio Online. Hasta esa fecha rigen las actuales.
>
> **Qué cambia:**
>
> *Para el equipo de los consultorios:*
> - A pedido del paciente, con su identidad verificada, podemos borrar sus datos en un consultorio donde no tiene
>   historia clínica ni registros de cobro; le avisamos al consultorio.
> - Qué pasa con los datos cuando un consultorio se da de baja y qué conservamos.
> - La seña y la multa de los planes de tratamiento.
> - Los proveedores nuevos (avisos push y videos de YouTube) y cuánto tiempo conservamos cada dato.
>
> *Para los pacientes con cuenta:*
> - Somos responsables de tu cuenta del portal de pacientes: contamos qué datos guarda (perfil, DNI, datos fiscales,
>   domicilios y dispositivos).
> - Cómo eliminar tu cuenta: qué se borra, qué conserva cada consultorio por ley y qué queda en nuestros registros.
> - Los proveedores nuevos (avisos push y videos de YouTube) y cuánto tiempo conservamos cada dato.
>
> La próxima vez que ingreses después de esa fecha te vamos a pedir que los aceptes; si no estás de acuerdo podés dar de
> baja tu cuenta antes.
>
> *Solo en el mail del equipo:* Si sos del equipo de un consultorio, para dar de baja tu cuenta pedíselo al Titular o
> escribinos desde Soporte, en Configuración.
>
> El detalle está en los dos textos nuevos, que ya podés leer:
>
> [Leer los Términos nuevos] (`/terminos/proxima`) · [Leer la Política de privacidad nueva] (`/privacidad/proxima`)
>
> *Pie:* Te llegó este mail porque tenés una cuenta en Consultorio Online. Es un aviso sobre tu cuenta, no publicidad: lo
> mandamos una sola vez.

El asunto y la oración «La próxima vez que ingreses…» son literales del diseño. El párrafo para el equipo se sumó porque
el equipo no tiene «Eliminar mi cuenta» en la app. Del lado del paciente, después de la vigencia la pantalla de nueva
aceptación ofrece dar de baja la cuenta sin aceptar (§7), así que la oración sigue siendo cierta. Ver A7 y A13.

### Anexo D · Plantillas de respuesta a pedidos ARCO

Se copian al cuadro de respuesta del ticket con «Usar plantilla». Las de supresión con cuenta las manda el sistema (§4.2
y §4.7); estas son las que escribe una persona. Las **1, 2, 5 y 6** están cargadas tal cual en la tarjeta «Supresión de
datos» del ticket (si cambiás una, cambia el código: un test las compara con este anexo); la 3, la 4 y la 7 se escriben
a mano a partir de este texto. Plazo que las guía: 10 días corridos para acceso y 5 hábiles para rectificación y
supresión (Ley 25.326 arts. 14 y 16, según entendemos: confirmalo).

1. **Acuse de recibo.** «Recibimos tu pedido sobre tus datos personales. Te respondemos por este medio antes del
   <fecha>. Para protegerte, cualquier cambio o borrado lo confirmamos con un link que mandamos a la dirección de tu
   cuenta.»
2. **Sin cuenta del portal.** «No encontramos una cuenta del portal con ese email. Los datos que tiene un consultorio
   sobre vos (tu ficha, tus turnos y tu historia clínica) son de ese consultorio: escribile directamente a él. Si
   querés, contanos en qué consultorio te atendés y le avisamos que nos escribiste.»
3. **Acceso (cuenta del portal).** «Estos son los datos de tu cuenta: <lista de §2, T6>. Los datos de tu ficha en cada
   consultorio los tiene ese consultorio: pedíselos a él.»
4. **Rectificación (cuenta del portal).** «Podés corregir tu nombre, DNI, teléfono, datos de facturación y domicilios
   desde Ajustes en el portal. Si no podés entrar, decinos qué dato corregir y lo confirmamos con un link a tu casilla.
   Los datos de tu ficha los corrige cada consultorio.»
5. **Supresión: cuenta que también es (o fue) del equipo.** «Esta cuenta también es (o fue) del equipo de un
   consultorio, así que no la podemos suprimir por esta vía. Escribinos desde la pestaña Soporte de la Configuración
   o, si ya no tenés acceso a ningún consultorio, desde el formulario de privacidad, y vemos cómo seguir.»
6. **Supresión: sin confirmación.** «Cerramos tu pedido porque no recibimos la confirmación desde el link que mandamos a
   la dirección de tu cuenta. Si querés suprimir tu cuenta, escribinos de nuevo.»
7. **Pedido de un profesional o consultorio sobre sus propios datos de cuenta.** «Los datos de tu cuenta son: <lista
   de §2, T1>. Si te diste de baja del equipo, tu cuenta queda archivada; para suprimirla, primero tiene que quedar sin
   consultorios activos.» *(este caso no tiene circuito en la app: lo resolvemos a mano; ver A8)*

### Anexo E · Datos del operador que faltan

Hoy los textos **no muestran** quién opera el servicio, porque estos datos están vacíos (nunca mostramos un dato
inventado):

| Dato | Estado |
|---|---|
| Razón social exacta (o nombre y apellido, si se factura como persona) | **Falta** |
| CUIT | **Falta** |
| Domicilio legal completo | **Falta** |
| Jurisdicción | Cargada: «Tribunales ordinarios de la Ciudad Autónoma de Buenos Aires». **Confirmar** |
| Número de inscripción de la base en la AAIP | **Falta** (si existe) |
| Retención de los backups del proveedor y de las copias locales del operador | **Falta** |
| Cómo se protegen las copias locales del operador (disco cifrado, dónde, cuándo se borran) | **Falta** (§5) |

Los da el operador (no el abogado); van en la publicación («push A») y se muestran también en el v1, sin esperar a la
v2. La retención y la protección de las copias se escriben en el texto v2 («Cuánto tiempo guardamos los datos») y en la
documentación interna. *(Para el equipo: `LEGAL_ENTITY` en `lib/legal.ts`, contrato C-LEG8.)*

---

## Preguntas

Las trece del diseño (A1–A13), literales, con el contexto que las motiva; después las que surgieron (A14–A18) y las de GA (A19–A25).

- **A1** ¿podemos suprimir como encargados una ficha sin HC ni cobros a pedido directo del titular, con instrucción
  permanente y aviso? *(§4.8)*
- **A2** ¿son HC un turno pasado sin cerrar, un ejercicio compartido, un plan sin sesiones y un archivo «Otro»? *(Hoy los
  tratamos como historia clínica y conservamos la ficha: §4.3)*
- **A3** plazo de los registros de cobro y si la HC se purga pasado el plazo. *(Hoy no se purga nada: §2, T3 y T5)*
- **A4** ¿es aceptable lo que queda (registro de seguridad con IP, registro de Plataforma, backups, mails enviados)?
  **Ampliada:** ¿y lo que queda en los consultorios que **conservan** la ficha: el registro de actividad con la IP y el
  navegador del paciente cuando él actuó desde el portal, y en el registro de envíos el hash sin sal de su email y el email
  enmascarado (primera letra y dominio)? ¿Y los hashes con clave del ingreso con código (2 días) y de los mensajes de
  WhatsApp recibidos? ¿Alcanza con avisar que los backups y los mails enviados conservan los datos tal como estaban?
  ¿Y los residuos que listamos al final de §4.5 (el aviso a la casilla de Plataforma con nombre y email, el aviso interno
  sin link de un homónimo exacto, el nombre en una planilla importada hace menos de 7 días)? *(§4.5)*
- **A5** ¿alcanza el control de la casilla como identidad? *(Sin vía manual para quien perdió la casilla: §4.2)*
- **A6** ¿el mail puede nombrar los consultorios que conservan? *(Hoy los nombra y dice que los turnos de las fichas
  borradas se borraron; los que borraron no se nombran: §4.7. Si preferís solo conteos, se cambia en un lugar.)*
  **Ampliada:** mientras el borrado de fichas está apagado, el mail decía «…le avisamos a tu consultorio; pedíselo a él»,
  pero en la app el consultorio no puede borrar una ficha (solo archivarla). **Ya lo cambiamos (18-nov)** a: «En estos
  consultorios tu ficha no tiene historia clínica ni registros de cobro, pero todavía no la podemos borrar: se conserva
  hasta que habilitemos el borrado y le avisamos a tu consultorio.» ¿Te parece bien? Si preferís otro texto, se cambia en
  un lugar.
- **A7** ¿el paciente vuelve a aceptar o basta informarle? *(Hoy el diseño le pide aceptar con casilla: §0 y Anexo C. Si
  no acepta, puede dar de baja su cuenta desde esa misma pantalla, §7; si no hace ninguna de las dos cosas, no entra al
  portal)*
- **A8** fin del servicio de un consultorio (art. 25 inc. 2, **sin verificar contra el texto**). *(Entendemos que el
  inciso pide destruir los datos al terminar la prestación, salvo autorización para guardarlos hasta dos años; no lo
  verificamos contra el texto. El producto hoy deja al consultorio en solo lectura sin plazo y no borra nada: §3,
  fila 8. ¿Qué tenemos que hacer, y en qué plazo, con un consultorio que se fue?)*
- **A9** registro AAIP y contratos con proveedores del exterior. *(§6 y §7. Además: ¿los servicios de push del navegador
  y YouTube van en la lista de proveedores del acuerdo de tratamiento o aparte, como terceros que usa el navegador de la
  persona? Anexo B)*
- **A10** «registros técnicos, 12 meses»: ¿corregir el texto o purgar? *(Por defecto, corregir el texto: §3, fila 7)*
- **A11** edad mínima para la cuenta del portal. *(Hoy no se pide edad: §8)*
- **A12** ¿el consultorio puede oponerse por prescripción de reclamos? *(Hoy la ficha con cobros o historia se conserva
  y la sin nada se borra sin consultarle)*
- **A13** botón de baja o arrepentimiento. *(§7. El equipo de un consultorio no tiene botón de baja de su cuenta: la pide
  al Titular o a soporte, y el mail de aviso se lo dice)*

**Otras que surgieron al relevar el código y al revisarlo** (no estaban en el diseño; las podés responder junto con las
anteriores):

- **A14** ¿alcanza con ajustar la palabra «completo» del export, o el consultorio tiene derecho a que el export incluya
  también los cargos, la seña del plan y los archivos en sí? *(§3, fila 9)*
- **A15** ¿qué tiene que decir el procedimiento de incidentes (a quién, en qué plazo, con qué contenido)? *(§5)*
- **A16** ¿hace falta un campo de representante legal en la ficha de un menor, o alcanza con el contacto de emergencia?
  *(§8)*
- **A17** Los cambios del v1 que se publicaron sin subir la versión (cookies nuevas, la sección «Eliminar tu cuenta»):
  ¿alcanza con que la v2 los regularice? *(§3, filas 4 y 14)*
- **A18** ¿desde cuándo corren los plazos de 10 días corridos (acceso) y 5 hábiles (rectificación y supresión): desde el
  pedido o desde que el titular confirma su identidad? *(Hoy el ticket los cuenta desde el pedido, sin feriados: §4.6)*

**Nuevas del 25-nov (tanda WA2): ver la sección «/condiciones y botones de arrepentimiento y baja», abajo.**

- **A19** ¿el texto de `/condiciones` cumple con lo que pide la publicación de un pago anual? En particular: precio final
  sin IVA discriminado (Martin es monotributista, D-GA-1; ¿hace falta además el «precio sin impuestos nacionales»?), el
  pago anual que hasta tener el cobro automático se coordina por ticket, y el arrepentimiento: 10 días corridos desde la
  contratación (Ley 24.240 art. 34, Res. 424/2020). ¿Desde cuándo corre el plazo en una suscripción que arranca con
  prueba gratis (al crear la cuenta, al elegir el plan o al primer pago)? ¿El reintegro es siempre total y por el mismo
  medio de pago?
- **A20** ¿alcanza con decir «si al terminar la prueba no elegís un plan, no se te cobra nada»? *(La cuenta se crea sin
  tarjeta: al vencer la prueba no hay cobro automático; el consultorio queda como en una baja)*
- **A21** ¿los dos botones (pie de toda página del sitio y `/condiciones`) cumplen la Res. 424/2020 y la norma del
  botón de baja (el prototipo nombraba la Disp. 954/2025 y la Res. 446/2025, **sin verificar**)? ¿Alcanza con que el
  acuse muestre el número de pedido en pantalla, o hay que mandarlo también por mail en 24 h? ¿Hay que sumar la leyenda
  de la Res. 446/2025 en el pie?
- **A22** Casilla de avisos por WhatsApp **pretildada** por defecto (decisión 2 de Martin del 24-nov): ¿es válido el
  consentimiento si la casilla viene tildada, con el texto legal a la vista y la posibilidad de destildarla, más la baja
  respondiendo BAJA en cualquier momento?
- **A23** Textos nuevos de WhatsApp (tanda WA2), que Meta también tiene que aprobar antes de usarlos. ¿Están bien así?
  - Consentimiento v2 (se muestra junto a la casilla): «Vas a recibir por WhatsApp avisos de tus turnos (cuando se
    agendan, se reprograman, se cancelan y el día anterior) desde el número del consultorio o del profesional que te
    atiende. Los mensajes no incluyen datos de salud. Podés darte de baja cuando quieras respondiendo BAJA.» Frente a la
    v1 suma «se cancelan» y «o del profesional que te atiende». ¿Hace falta pedir de nuevo el consentimiento a quienes
    aceptaron la v1, o alcanza con que la v1 siga valiendo? *(Hoy sigue valiendo.)*
  - Turno cancelado: «Hola {nombre}, se canceló tu turno en {consultorio} del {fecha} a las {hora} h. Si querés otro
    horario, comunicate con el consultorio.»
  - Varios turnos cancelados: «Hola {nombre}, en {consultorio} se cancelaron {cantidad} de tus turnos; el primero era el
    {fecha} a las {hora} h. Si querés reprogramarlos, comunicate con el consultorio.»
  - Las dos llevan el pie «Respondé BAJA para no recibir más avisos.» y ningún dato de salud (ni servicio, ni
    profesional, ni motivo).
  - Documento compartido (`cs_documento_v1`, plantilla existente desde T6, en la lista de las 7 que Meta aprueba): «Hola
    {nombre}, {profesional} te compartió un documento. Lo tenés adjunto en este mensaje.» Manda un **PDF que elige el
    profesional** y puede llevar datos de salud (una ficha, una indicación, un informe). ¿Conviene limitarlo a material no
    clínico (ejercicios, comprobantes) o dejarlo apagado al principio? *(Ver [EXTERNAL-CONFIG §0.13 «Riesgos»](EXTERNAL-CONFIG.md#whatsapp).)*
- **A24** ¿Hay que dejar constancia de cada consentimiento dado desde el **turnero online**? Desde el equipo del
  consultorio y el portal del paciente queda registrado quién, cuándo, con qué versión del texto y si la casilla venía
  tildada de entrada; desde el turnero (el paciente que saca turno sin cuenta) se guarda el «sí» con la versión del texto
  y el número, pero no un registro aparte de que la casilla venía tildada. ¿Alcanza, o hace falta el mismo registro que
  en las otras dos vías?
- **A25** Analítica del sitio público y del alta (Google Analytics 4; decisión de Martin del 26-nov: queda **apagado**
  hasta que la versión 2 esté vigente, porque la política v1 dice «sin analítica ni publicidad»). Qué mide, cuando se
  prenda: páginas vistas y botones de la landing, precios, ayuda, contacto y `/signup` (lista blanca de superficies); **no**
  la app, ni `/onboarding`, ni los datos de consultorios o pacientes. Mecánica: un banner de consentimiento con «Aceptar» y
  «Rechazar» del mismo peso y sin cruz; es el **modo básico** del consentimiento: sin «Aceptar» no se carga ningún
  script de Google ni se escribe ninguna cookie (solo la cookie propia `ks_consent`, necesaria, al elegir). Configuración prevista de la propiedad: retención de 14 meses, «Datos
  proporcionados por el usuario» y Google Signals apagados, Medición mejorada apagada. Preguntas: (a) ¿alcanza esa
  mecánica (consentimiento previo, rechazo con el mismo peso, modo básico) para la Ley 25.326 y la práctica de la AAIP, o
  hace falta otra cosa? (b) ¿Google como **encargado** del tratamiento y la **transferencia internacional** a EE. UU. (hoy
  la tabla de §6 lo marca como proveedor nuevo): qué cláusulas o términos de tratamiento de datos hay que aceptar en la
  consola de Google y cómo se citan en la política? (c) La política v2 necesita una **sección de cookies** que liste las
  de GA4 (qué son, cuánto duran, cómo se rechazan o se retiran): ¿qué redacción? (d) ¿Hace falta decirlo también en la
  casilla de `/signup`? *(Código: `components/analytics/ga-mount.tsx`, `lib/analytics/*`; queda apagado hasta la v2: se
  prende con `NEXT_PUBLIC_GA_ID` + redeploy, EXTERNAL-CONFIG §0.25)*

---

## Apéndice técnico (evidencia, archivo:línea)

Referencias al repositorio el 18-nov-2026 (rama de desarrollo: armado sobre `72a5095` y revisado en el cierre de la tanda,
sobre `c08682b` más los arreglos del cierre). Los números de línea pueden correrse; los nombres de archivo y de símbolo
mandan. Para uso del equipo: el abogado no necesita leerlo.

**§0 Publicación y vigencia**
- Versión vigente y etiqueta: `lib/legal.ts:12-13`. Versión próxima (`draft`, 2026-12-31): `lib/legal.ts:24-25`.
  Historial: `:27`. 15 días: `LEGAL_NOTICE_MIN_DAYS` `:32`. Borrado de fichas apagado: `TENANT_RECORD_ERASURE_ENABLED`
  `:33`.
- Tres capas contra la vigencia prematura: diseño §C.4 L5 / C-LEG3; test `tests/unit/cf6-leg-k.test.ts`
  (`[CF6-LEG-K1..5]`); gate `pre.LEG.notice` (`scripts/lib/prod-precheck-core.ts`, `legNoticeCheck`); pasos de los pushes A y B en
  `.docs/MIGRACIONES-RUNBOOK.md` («Después, con el abogado»).

**§1 Roles**
- Roles del v1: `components/legal/privacidad-content.tsx:93-112`; acuerdo de tratamiento:
  `components/legal/terminos-content.tsx:75-96`.
- Cuenta del paciente (SERVICE_ONLY, por usuario, DNI y nombre no se propagan solos): `prisma/schema.prisma:376-411`
  (comentario y `model PatientUserProfile` en `:388`); domicilios `:418`.
- HC por profesional: ADR-046 (`.docs/ARCHITECTURE.md`), `model ClinicalAccessGrant` `prisma/schema.prisma:905`.
- Soporte sin HC, sin plata, sin cuenta: `lib/capabilities.ts:267-291` (`SUPPORT_CAPS`, `:279`); aviso al Titular:
  `lib/support-session-internal.ts:438` (`support_access`); texto v1 `privacidad-content.tsx:186-197`.

**§2 Inventario**
- Cuenta del equipo (matrícula, foto, archivo): `prisma/schema.prisma:276-345`.
- Ficha (`sex`, `otherEmails`, `waConsentAt`): `prisma/schema.prisma:679`, `:714`, `:742-744`.
- HC protegida: triggers listados en `wip-20/cf6-design-sup-leg.md` §C.00.3 («Triggers que rechazan DELETE»);
  `PatientFile_no_hard_delete` en `prisma/migrations/20261118120000_cf6_guardas/migration.sql:4-8, 30-32`; guard de la app
  `tests/unit/arc-no-hard-delete.test.ts`; regla «nada se borra»: ADR-050 (`.docs/ARCHITECTURE.md:4216`).
- Ingreso con código, solo HMAC, nunca el código: `prisma/schema.prisma:440-451`; purga de 2 días
  `lib/portal-auth-internal.ts:596-600`, llamada en `lib/cron-jobs-internal.ts:177`.
- Push: `model PushSubscription` `prisma/schema.prisma:358`; borrado por 404/410 `lib/web-push-internal.ts:108-111`;
  al cerrar sesión `app/api/auth/sign-out/route.ts:103`; al archivar la cuenta
  `lib/patient-account-archive-internal.ts:276`; avisos sin nombre del paciente `lib/push-events-logic.ts:176`,
  `lib/patient-push-logic.ts:152`; librería `web-push` (cifrado RFC 8291) `package.json:83`.
- Ejercicios: audiencia `prisma/schema.prisma:1773-1778`; link público sin paciente ni profesional
  `lib/public-exercise-link-internal.ts:27-29`, `app/(booking)/e/[code]/page.tsx:11-31`; YouTube sin cookies
  `lib/youtube-player-protocol.ts:14`, `lib/portal-exercises-internal.ts:108`.
- Import: 48 h `lib/patient-import-purge-internal.ts:1-33`; ventana de 7 días `lib/patient-import/undo-logic.ts:155`;
  purga diaria `lib/cron-jobs-internal.ts:181`.
- Registro de mails (hash sin sal + enmascarado): `prisma/schema.prisma:1091-1110`; `lib/email/log.ts:54-57`.
- Registro de actividad, de seguridad y de Plataforma: `prisma/schema.prisma:3419` (`AuditEvent`, con `ip`/`userAgent`),
  `:1614` (`UserSecurityEvent`), `:1119` (`PlatformAuditEvent`, `actorEmail`, solo inserción).
- Sin purgas de registros ni avisos: no hay `deleteMany` de `notification`, `auditEvent`, `emailLog`,
  `userSecurityEvent` ni `supportThread` fuera del módulo de supresión (grep sobre `lib/` y `app/`); las etapas del cron
  diario son las de `lib/cron-jobs-internal.ts:141-190`.
- Aceptación de los legales como evento con IP y navegador: `lib/legal-acceptance-internal.ts:2-37`.
- TV: `lib/display-feed-state.ts:17`, `:78-87`.
- WhatsApp recibido con HMAC: diseño §C-SUP5 (`WhatsAppInbound`); apagado salvo conexión: `privacidad-content.tsx:28-34`.
- Sentry solo servidor, `sendDefaultPii: false`, redacción: `sentry.server.config.ts:1-10`,
  `lib/observability-config.ts:12-52`, `lib/redact.ts:1-15`.
- Backups locales: `.docs/DEPLOYMENT.md:44` (`npm run db:prod:backup` → `~/kinesoft-backups/`).
- Upstash diferido: `lib/env.ts:562-566`; `.docs/EXTERNAL-CONFIG.md:29`.

**§3 Diferencias**
- (1) `privacidad-content.tsx:93-112`. (2) `prisma/schema.prisma:440-451`. (3) `SUBPROCESSORS`
  `privacidad-content.tsx:22-36`. (4) cookies `privacidad-content.tsx:39-62` (vigiladas por `[LG-2]`).
  (5) ver §2. (6) ver §2.
- (7) «12 meses» `privacidad-content.tsx:227`.
- (8) «90 días» `privacidad-content.tsx:219-222`, `terminos-content.tsx:93`, `:180-184`; baja = solo lectura
  `lib/saas-billing-view.ts:382-388`, `components/configuracion/panels/billing-subscription-section.tsx:295-300`; sin
  borrado de consultorios en la app (único `deleteTenant` en `scripts/lib/qa-tenants-core.ts`, solo QA).
- (9) «export completo» `privacidad-content.tsx:220`, `:225`, `terminos-content.tsx:162`, `:182`; lo que no se exporta
  `lib/tenant-export-logic.ts:56` (archivos: solo metadatos), `:185` (`PlanDeposit`, `BookingFee`), `:196-197`
  (`PlanPolicyRule`, `AbsenceFeeRule`); export con 2FA y solo Titular/Co-titular `app/api/consultorio/export/route.ts:23`,
  `:93`.
- (10) ADR-046; `prisma/schema.prisma:905`.
- (11) `model BookingFee` `prisma/schema.prisma:4399`; `lib/email/types.ts` (`booking_fee_patient`).
- (12) «15 días» `privacidad-content.tsx:339`, `terminos-content.tsx:192`; el aviso nace en CF6c (C-LEG3,
  `lib/platform-legal.ts` y `lib/legal-notice-internal.ts`, sesión LEG-NOTICE).
- (13) gate del portal sin versión `components/portal/auth/onboarding-gate.ts:16-23`; gate del equipo con versión
  `lib/legal-acceptance-internal.ts:45-52`; corrección C-LEG4 (sesión LEG-GATE).
- (14) `privacidad-content.tsx:249-303` (comentario `:253-257`); decisión 14 de AUDIT (`.docs/AUDIT.md:4805`).
- (15) `terminos-content.tsx:84`, `:91`; `privacidad-content.tsx:241-242`, `:297-299`.
- (16) `privacidad-content.tsx:325-333`; ficha sin representante (`model Patient` `prisma/schema.prisma:679`;
  `EmergencyContact`).
- (17) `lib/env.ts:562-566`.

**§4 Supresión**
- Contratos C-SUP1..C-SUP12 y enmiendas P0C-7..P0C-11: `wip-20/cf6-design-sup-leg.md` §C.3 y §C.00.6.
- Tabla del pedido (M39): `prisma/migrations/20261121120000_cf6_supresion/migration.sql`.
- Link de confirmación (72 h, 3 envíos, 10 intentos, 60 s): `lib/patient-erasure-types.ts:41-44`; emisión y canje
  `lib/patient-erasure-confirm-internal.ts` (SUP-TOK); mail `lib/email/templates-privacy.ts:34-60`.
- Criterio: `lib/patient-erasure-types.ts:71-140` (motivos y etiquetas); alcance acotado a la cuenta
  `lib/patient-erasure-scope-internal.ts:91-97` (hallazgo SUP-SCOPE-H1).
- Textos neutros del ticket: `lib/patient-erasure-types.ts:49-62`.
- Mail de resultado (consultorios que conservan por nombre, turnos borrados, flag apagado):
  `lib/email/templates-privacy.ts` (`privacyErasureDoneEmail`, `PRIVACY_ERASURE_TERMS_PENDING_COPY`); constancia a
  Plataforma `privacyErasurePlatformEmail` (con identidad y fechas, ZA-3), que nombra la sección «Repetir supresiones
  después de un restore» de `.docs/MIGRACIONES-RUNBOOK.md`.
- Ejecución (único módulo que borra; orden vista previa → baja de la cuenta → ban → transacción; avisos internos por id
  con link exacto o nombre como palabra entera, ZA-1; mails por ficha y turnos, ZA-2; rechazo `no_inbox` en
  producción, ZA-3): `lib/patient-erasure-internal.ts`. Campana con el borrado apagado: mismo archivo (ZB-2).
- Mail de aviso: `lib/email/templates-legal.ts` (`LEGAL_NOTICE_CHANGES`, `LEGAL_NOTICE_ACCEPT_COPY`,
  `LEGAL_NOTICE_TEAM_ACCOUNT_COPY`); destinatarios y «completo» `lib/legal-notice-internal.ts`.
- Plantillas del Anexo D: `components/plataforma/inbox/privacy-erasure-logic.ts` (`REPLY_TEMPLATES`), test
  `[CF6-SUP-UIL3]` (`tests/unit/cf6-sup-ui-logic.test.ts`).
- Cuentas rechazadas: C-SUP1 (b)(c); `lib/patient-account-archive-internal.ts:108-113`.
- Baja archivada del portal (`archivePatientAccount`, con motivo `platform` desde CF6c):
  `lib/patient-account-archive-internal.ts` (sesión SUP-ARCH).
- Formulario de privacidad: `components/legal/legal-constants.ts:6`; `app/contacto/page.tsx:27-41`.
- Guard del único módulo que borra: `tests/unit/arc-no-hard-delete.test.ts` (`[ARC-G7..G9]`, SUP-G).

**§5 Seguridad**
- Texto v1 `privacidad-content.tsx:198-212`; aislamiento `npm run guard:isolation`
  (`scripts/guard-tenant-isolation.mjs`); verificación reciente para la baja `lib/saas-billing-mp.ts:379-381`; mails sin
  PHI `lib/email/types.ts:9-78` (comentarios de cada tipo); sin procedimiento de incidentes en `.docs/SECURITY.md`
  (grep de «incidente» / «incident» sin resultados).

**§6 Proveedores**
- `privacidad-content.tsx:22-36`, `:175-183`; ingreso con Google/Facebook `lib/oauth-start.ts:131`.

**§7 AAIP y consumidor**
- Textos AAIP literales `privacidad-content.tsx:64-67` (test `[LG-3]` en `tests/unit/lg-p-legal-pages.test.tsx`);
  botón de baja `lib/saas-billing-view.ts:382-383`, `lib/saas-billing-mp.ts:379-381` (2FA y modo de cobro);
  sección oculta con modo «sin cobro» `components/configuracion/panels/billing-panel.tsx:15-17`.

**§8 Menores y sensibles**
- `privacidad-content.tsx:127-129`, `:325-333`; `prisma/schema.prisma:714` (`waConsentAt`), `:742` (`sex`).

**§9 CF6**
- Seña del plan `prisma/schema.prisma:4522-4528` (`model PlanDeposit`); regla del plan `:4486-4492`
  (`model PlanPolicyRule`); ejercicios privados y soporte `lib/plan-gating.ts:77-83`; «Restaurar miembro»
  `lib/platform-team.ts:255-264`; archivos de HC `prisma/migrations/20261118120000_cf6_guardas/migration.sql:4-8, 30-32`.

**Anexo E**
- `lib/legal.ts:43-61` (`LEGAL_ENTITY`); contrato C-LEG8.
