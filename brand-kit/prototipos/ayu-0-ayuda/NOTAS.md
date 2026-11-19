# AYU-0 · Prototipos de la ayuda

Sesión AYU-0 del plan «GA» (`~/.claude/plans/necesito-que-asumas-el-nifty-flask.md` §6.2), 19-nov-2026. Solo diseño:
no se tocó la app. Abrí `index.html` en esta carpeta.

## 1. Qué hay

| Archivo | Qué muestra | Variantes (barra oscura de arriba) |
|---|---|---|
| `ayuda.html` | Portada de `/ayuda`: buscador en vivo sobre 42 artículos, «Soy…», áreas, «Lo más consultado» y contacto | A · Manual · B · Guiada |
| `articulo.html` | «Dar un turno desde la agenda», completo, con 7 pasos y capturas en HTML | Ver como Secretaría / Profesional / Facturación · Plan Individual / Consultorio |
| `rol.html` | Página por rol: qué ve y qué no, «Tu primer día» con avance, tareas y artículos | Titular · Profesional · Secretaría · Facturación |
| `paciente.html` | Ayuda del paciente: página pública y «Ayuda» dentro del portal (celular, consultorio y hub) | Página pública · Dentro del portal |
| `en-la-app.html` | «¿Cómo funciona?» sobre la agenda reconstruida, en compu y celular | A · Pestaña nueva · B · Panel lateral |

Todo es autocontenido (CSS, JS y SVG inline; solo Google Fonts afuera). Datos, teléfonos y obras sociales son ficticios
(«Andes Salud 210», «Kinesio Palermo», «+54 9 11 0000-0000»). En el prototipo solo está armado el artículo de dar un
turno: los demás títulos muestran un aviso.

### Las dos portadas

- **A · Manual.** Buscador grande a la izquierda, «Soy…» a la derecha, y el manual como índice de libro: 8 capítulos
  numerados, títulos con línea de puntos y las iniciales de los roles que lo usan. Al costado, «Lo más consultado» y la
  tarjeta para pacientes. Sobria, se escanea en segundos, sirve igual para quien vuelve a buscar algo.
- **B · Guiada.** Buscador centrado y protagonista, «Soy…» como filtro que reacomoda las tarjetas «Quiero…» (13 tareas
  con verbo: «Dar un turno», «Cobrar en la caja», «Cerrar mi agenda un día»). Más cálida para quien entra por primera
  vez, pero el manual completo queda un paso más lejos.

## 2. Recomendación

1. **Portada A · Manual, con la fila «Quiero…» de B** (6 tareas, filtradas por el «Soy…» elegido) entre el buscador y el
   índice. A escala mejor a 80 artículos; B suma la entrada por tarea, que es como pregunta una secretaria apurada.
2. **Dentro de la app: A, un enlace a una pestaña nueva.** No suma JavaScript a `/agenda` (179 de 180 kB), lleva al
   artículo entero con capturas y no hay que escribir resúmenes. El panel (B) solo si la gente lo pide, y cargado al
   tocar (`import()`), nunca en el primer render.
3. **Artículo:** tal como está. Lo que más aporta y conviene fijar como contrato del modelo de AYU-1:
   - chips «Para quién es» y un «Ver como» que cambia solo las notas (no los pasos);
   - «Dónde está» con el camino de pantallas en teclas (`PathHintKey` → rótulo real);
   - cada paso con su captura, el **aro lima y el número del paso** sobre el control (el punto del logo), y el pie
     «Datos ficticios»;
   - pasos que dependen del plan o de una función: el paso se ve igual, con el número punteado, la captura atenuada y la
     nota «Disponible desde el plan Consultorio» (bandera `requiere` / `modulo`);
   - «Si no ves esta opción, pedíselo al Titular» solo en el rol que no la ve.
4. **Paciente:** el orden contacto del consultorio → preguntas → soporte, igual en la web y en el portal. Cada respuesta
   cierra con «Si no alcanza: tu consultorio» o «…: soporte de la app», así nunca nos llegan consultas de turnos.
5. **Rol:** la sección «Lo que no ves, y por qué» es lo que más ahorra tickets («no encuentro Planes»). Conviene que
   salga del mapa por rol (`tests/unit/cf6d-feature-map.test.ts`) y no de un texto a mano.

## 3. Rótulos verificados en el código (artículo de ejemplo)

| En el artículo | Fuente |
|---|---|
| «Nuevo turno» (botón y FAB) | `components/agenda/agenda-toolbar.tsx:256-262` |
| Título «Nuevo turno», modos «Turno · Varias sesiones · Bloquear horario» (celular: «Turno · Sesiones · Bloqueo») | `components/agenda/booking-modal/index.tsx:948`, `:1322-1346` |
| «Profesional», «Servicio», «Elegí el servicio para ver los horarios libres.» | `booking-modal/service-section.tsx:97-151` |
| «… no tiene servicios habilitados. Habilitalos en …» | `booking-modal/service-section.tsx:46`, `services-hint.ts` |
| «Paciente», «Nuevo paciente», Nombre / Apellido / DNI obligatorios, Teléfono, Obra social | `booking-modal/patient-section.tsx:60-155` |
| «Copago», «¿Actualizar el copago a … de … para este paciente?», «Sí, actualizar», «Sólo este turno» | `components/agenda/controls.tsx:91-146` |
| «Monto sugerido según …» y sus cuatro orígenes | `booking-modal/billing-section.tsx:13-19, 59` |
| «Primer turno libre», «Usar», «No quedan horarios libres este día.», «Sin horario de atención este día…», «Este profesional no atiende la cobertura del paciente.» | `booking-modal/slot-picker.tsx:17, 428-454, 534` |
| «Sede» / «Según el horario del profesional», «Sala», «Telemedicina» | `booking-modal/telemedicine-section.tsx:78-141` |
| «Las salas vienen con los planes Consultorio, Clínica y Libre.» | `lib/tenant-modules.ts:313` (cambio de WEB-0E, decisión 8 del 19-nov, todavía sin commit: antes era Clínica) |
| «Crear turno», resumen «Falta elegir paciente y horario» | `lib/booking-modal-state.ts:583-586`, `booking-modal/create-summary.ts:38-56` |
| «Usar próximo libre», «Cargar como sobreturno», «Volver» | `booking-modal/conflict-prompts.tsx:14-27` |
| «El turno todavía no se creó. Si cerrás, se pierde lo que cargaste.» | `booking-modal/index.tsx:958` |
| Quién da turnos (Facturación no) | `lib/capabilities.ts:236-261, 439` |
| Paciente: «Reenviar código», «Prefiero un link por email», «¿No te llega? Revisá Spam o Promociones.» | `components/portal/auth/auth-copy.ts:17-44` |
| Paciente: «Eliminar mi cuenta», «Además quiero que supriman mis datos», Ley 26.529 | `components/portal/profile/profile-copy.ts:99-157` |

## 4. Estructura propuesta del manual (79 títulos)

Roles: **T** Titular y co-titular · **P** Profesional · **S** Secretaría · **F** Facturación · **Pa** Paciente.
Banderas: [Clínica] / [Consultorio] plan · [MP] cobros online · [WA] WhatsApp · [TV] pantallas · [Kine] vertical Kinesiología.
Con ★ los 15 de la primera tanda de AYU-2 (los que más preguntan y los que enlaza AYU-3).

**01 · Primeros pasos y equipo** (9)
- ★ Tu primer día en Consultorio Online — T P S F
- Entrar por primera vez desde la invitación — T P S F
- ★ Qué puede hacer cada rol — T
- ★ Invitar a alguien del equipo — T
- Cambiar el rol o los permisos de alguien — T
- Dar de baja y restaurar a alguien del equipo — T
- Nombrar un co-titular — T
- Datos y logo del consultorio — T
- Sedes y salas — T [Consultorio para salas]

**02 · Agenda y recepción** (12)
- ★ Dar un turno desde la agenda — T P S *(prototipado)*
- ★ Cambiar un turno de día u horario — T P S
- Cancelar un turno — T P S
- Cargar varias sesiones de una vez — T P S
- Cargar un sobreturno — T P S
- ★ Bloquear un horario o tomarte el día — T P S
- Ver la agenda por día, por profesional o por sala, y filtrar — T P S F
- ★ Marcar que el paciente llegó y llamarlo — T P S [Clínica]
- Marcar un turno como ausente — T P S
- Días y horarios, vacaciones y días especiales — T P
- Tope de turnos y reglas de la agenda — T
- La pantalla de la sala de espera — T S [Clínica] [TV]

**03 · Pacientes e historia clínica** (11)
- ★ Dar de alta un paciente — T P S
- Editar los datos y la cobertura de un paciente — T P S
- ★ Importar pacientes desde una planilla (y deshacerlo) — T
- ★ Escribir en la historia clínica — T P
- Fichas clínicas: armar, firmar y anular — T P
- Compartir una ficha con el paciente — P
- Compartir la historia clínica con un colega — T P
- Adjuntar archivos al paciente — T P
- Nota del consultorio: qué es y quién la ve — T P S
- Archivar y restaurar — T P S
- Quién ve los datos de cada paciente — T

**04 · Planes y ejercicios** [Kine] (8)
- ★ Armar un plan de tratamiento — T P
- Agendar las sesiones de un plan — T P S
- Seguimiento: sesiones hechas y por hacer — T P
- Seña y cargo por ausencia de un plan — T P
- Cobrar un plan — T P S F
- La biblioteca de ejercicios y de terapia manual — T P
- Crear un ejercicio con fotos — T P
- Compartir ejercicios con un paciente — P

**05 · Cobros y caja** (11)
- ★ Cobrar un turno en la caja — T P S F
- Cómo se calcula el copago — T S F
- Precio por profesional — T
- La caja del día y del mes — T S F
- Reparto entre profesionales — T F
- Conectar Mercado Pago (del consultorio o propio) — T P [MP]
- ★ Cobrar una seña con Mercado Pago — T P S [MP]
- Reintegros — T F [MP]
- Configurar el cargo por ausencia — T
- Por cobrar: lo que debe la obra social — T F
- Reportes: qué muestra cada uno — T P S F

**06 · Turnero y sitio** (7)
- ★ Prender el turnero online y compartir el link — T
- Que un profesional aparezca en el turnero — T P
- Qué ve el paciente al sacar turno — T S
- Pago obligatorio: los 15 minutos para pagar — T [MP]
- Publicar el sitio web del consultorio — T
- Colores, logo y foto en el sitio — T P
- Avisos por WhatsApp a los pacientes — T [WA]

**07 · Portal del paciente** (13)
- Invitar a un paciente al portal — T P S
- Qué ve el paciente en el portal — T P S
- Plazos para cancelar y cambiar turnos desde el portal — T
- Entrar al portal sin contraseña — Pa
- ★ No me llega el código para entrar — Pa
- Sacar un turno — Pa
- Cancelar o cambiar un turno — Pa
- Pagar un turno, una seña o un cargo — Pa
- Ver mis documentos y mis ejercicios — Pa
- Corregir mis datos — Pa
- Instalar la app en el celular — Pa
- Me atiendo en más de un consultorio — Pa
- Eliminar mi cuenta y pedir la supresión — Pa

**08 · Cuenta y seguridad** (8)
- Mi perfil: foto, matrícula y firma — T P S F
- Activar la verificación en dos pasos — T P S F
- Cambiar tu contraseña o tu email — T P S F *(cuando salga SET-3)*
- Avisos en el celular y en la compu — T P S
- Apariencia: colores, vista y barra — T P S F
- Plan, uso y cómo pagar la suscripción — T
- Exportar los datos del consultorio — T
- Escribirle a soporte y darle acceso — T P S F

## 5. Dudas para Martin

1. **Contacto de soporte.** Faltan el teléfono y el WhatsApp reales (`NEXT_PUBLIC_SUPPORT_PHONE` / `_WHATSAPP`) y el
   horario. El prototipo dice «lunes a viernes de 9 a 18»: es inventado. ¿Hay horario? ¿El WhatsApp de soporte se le da
   también al paciente? (Riesgo: que manden datos de salud; el prototipo avisa «No mandes datos de salud por acá».)
2. **¿Portada A, B o A con la fila de B?** Recomiendo la mezcla.
3. **«Secretaría» o «Secretario/a».** El brief pide «Secretaría», pero `roleLabel` dice «Secretario/a»
   (`lib/role-label.ts:29`) y así se ve en Usuarios. Si la ayuda dice «Secretaría» y la app «Secretario/a», parecen dos
   cosas. ¿Cuál queda? (Recomiendo «Secretaría» en la ayuda como nombre del rol y cambiar el rótulo de la app.)
4. **«Cómo llegar» dentro del portal.** El contexto del consultorio no trae la dirección de una sede
   (`components/portal/profile/clinic-contact.tsx:7`). ¿Mostramos la sede del próximo turno y, si no hay, la principal?
   Eso es un dato nuevo en ese contexto.
5. **Orden con SET.** El prototipo del portal usa «Mis datos» y «Mi cuenta» de la propuesta SET-0. Los artículos de
   Configuración y del portal (AYU-2) tienen que escribirse **después** de SET-1 y SET-3, o con los tokens
   `[[lugar:…]]` que ya prevé el plan, para no documentar pestañas que se mudan.
6. **¿Personalizar por sesión?** El «Ver como» del artículo podría tomar el rol de quien está logueado. Eso hace que
   `/ayuda` deje de ser estática. Recomiendo que no: el «Soy…» elegido se recuerda en el navegador.
7. **«¿Te sirvió?».** ¿Lo guardamos? Sin migración, puede ir como evento a los logs; con tabla, es una migración más.
   Recomiendo el evento, o sacarlo de la primera versión.
8. **Capturas de celular.** Duplicarlas pesa (presupuesto de 20 MB). Recomiendo compu por defecto y celular solo en los
   pasos que cambian (botón +, pie con el resumen), como el conmutador del paso 1.
9. **Indexar en Google.** ¿`/ayuda` pública e indexable? Recomiendo que sí (trae consultas tipo «cómo cobrar seña
   kinesiología»), salvo las páginas de rol.
10. **Copy suelto.** La app dice «Sólo este turno» con tilde (`components/agenda/controls.tsx:146`) y el resto dice
    «solo». Hallazgo menor para el bloque C.
11. **Panel lateral (B).** ¿Lo descartamos o queda como diferido en C?
