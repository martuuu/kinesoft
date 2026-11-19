# GA · SET-0 — Ordenar Configuración y el perfil: inventario, propuesta y prototipo

> Sesión **SET-0** del plan «GA» (`~/.claude/plans/necesito-que-asumas-el-nifty-flask.md` §6.1), 19-nov-2026.
> Solo diseño: **no se tocó la app**. Entregables: este documento y el prototipo navegable
> `brand-kit/prototipos/set-0-configuracion/index.html` (dos variantes de barra, selector de rol, celular, buscador y
> portal del paciente). Nada de esto se ejecuta hasta que Martin elija (§8).
> Cierra además el «inventario de configuraciones» pendiente desde CF6 (ROADMAP fila 23 e ítem 7 de §35.8; AUDIT
> `AUS-CFG-H6`, líneas 4265 y 4835).

## 0. Resumen

- Configuración tiene **21 pestañas planas** y **más de cien opciones**. «General» sola tiene 13 tarjetas de cinco temas
  distintos (datos, turnero, portal, plata, privacidad, agenda y dos personales).
- Hay **9 opciones duplicadas** (§3.1), **2 huecos** (contraseña y email) y **3 ajustes personales que viven en
  pestañas del consultorio**, una de las cuales su dueña no puede abrir (§3.3).
- Propuesta: **7 secciones + Ayuda** → Mi cuenta · Consultorio · Agenda y turnos · Cobros · Equipo · Suscripción ·
  Datos · Ayuda. 26 pestañas, cada una de un solo tema. «General» se reparte en cinco y «Mis fichas» se disuelve.
- **20 de las 21 claves `?tab=` se conservan**: ningún link de mail, campana ni callback de Mercado Pago se rompe. Se
  retira `mis-fichas` (con redirección) y se suman 6 claves.
- Un Profesional pasa de 7 pestañas mezcladas a 3 secciones; la Secretaría gana sus avisos de la sala; Facturación
  queda con Mi cuenta y Ayuda.
- En el portal: «Perfil» + «Ajustes» del hub se juntan en **«Mi cuenta»**, el «Perfil» de cada consultorio pasa a
  **«Mis datos»** y aparece **«Ayuda»**.

## 1. Alcance y método

- **Qué se relevó:** `app/(app)/configuracion/page.tsx`, `lib/path-hints.ts`, `components/configuracion/controls.tsx`,
  `configuracion-client.tsx`, los 21 paneles de `components/configuracion/panels/`, los ajustes fuera de Configuración
  (menú «Vista», Apariencia, modal «Ajustes», menús de cuenta, `/cuenta/*`, «Pantallas», onboarding) y el portal del
  paciente (`lib/portal-nav.ts`, `app/(portal)/portal`).
- **Cómo:** leyendo el código. No se levantó la app ni se corrieron tests (regla de la sesión). Cada fila lleva su
  `archivo:línea`; las líneas son las del commit `5f8f5db`.
- **«Perfil del paciente»** se tomó como el del **portal** (hub y consultorio). El perfil del paciente del lado del
  equipo (`/pacientes/[id]`) **no** entró: ver la decisión 16.
- **Abreviaturas.** Alcance: **C** del consultorio · **P** por profesional (su fila en este consultorio) · **U** por
  usuario (la cuenta, en todos sus consultorios) · **D** por dispositivo. Permisos: **Config.** = `tenant.admin`
  («Puede cambiar la Configuración») · **Delicado** = `tenant.sensitive` (Titular, Co-titular y Admin o Profesional con
  «Configuración»; **nunca** Secretaría ni Facturación, `lib/capabilities.ts:200`) · **Plan** = `account.billing` ·
  **Atiende** = miembro clínico con ficha de profesional.

## 2. Inventario

Quién ve cada pestaña sale de `TAB_DEFS` (`components/configuracion/controls.tsx:117-164`) y de `gatesFor`
(`lib/configuracion-page-loader.ts:529-556`). Rótulos: `lib/path-hints.ts:55-77`.

### 2.1 Las 21 pestañas

#### 1 · General (`general`) — la ve quien tiene Config. (`controls.tsx:118`)

Todo en `components/configuracion/panels/general-panel.tsx` salvo indicación.

| Opción (rótulo) | Qué hace | Alc. | Ve / edita | Código |
|---|---|---|---|---|
| **Datos del consultorio:** Nombre del consultorio · Razón social · CUIT / Identificador fiscal | Identidad y datos fiscales | C | Delicado | `:207-217` |
| **Funciones del consultorio:** Turnos online (+ «Copiar link») | Prende el turnero público del consultorio | C | Delicado | `:925-973` |
| Tipo de consultorio | Solo lectura (General / Kinesiología) | C | Delicado (lee) | `:975` |
| Plan | Solo lectura; repite «Plan y uso» | C | Delicado (lee) | `:983` |
| **Portal del paciente:** Cancelar un turno · Cambiar día y horario · Aviso el día del turno | Plazos del portal y recordatorio del mismo día | C | Delicado | `portal-settings-card.tsx:147-203`; copy `lib/portal-settings-logic.ts:131-158` |
| **Cargo por ausencia:** Cobrar un cargo por ausencia · Si no viene (Ausente) · Si cancela tarde · Monto fijo / Porcentaje · Mandar un link de pago de Mercado Pago · historial | La multa del consultorio | C | Config. + Delicado | `absence-fee-card.tsx:183-323, 375`; `absence-fee-history.tsx` |
| **Planes: seña y multa:** Seña del plan · Cargo por ausencia en los planes · Cuándo se cobra · Cobrar por Mercado Pago | Regla del plan del consultorio | C | Config. + Delicado | `plan-policy-card.tsx:230-300`; copy `plan-policy-logic.ts:39-78` |
| **Por profesional:** «Personalizar» → Cancelar desde la app · Cambiar día y horario desde la app · Seña online · Cargo por ausencia · seña y multa del plan | Las reglas propias de cada profesional | P | Config. + Delicado | `practitioner-policy-editor.tsx:169-300, 452` |
| **¿Quién ve los datos de cada paciente?** | Solo su profesional, o todo el equipo clínico | C | Delicado | `:1063-1160` |
| **Logo del consultorio** | Membrete de fichas, app y sitio | C | Delicado | `:293-296`; `fichas-panel.tsx:55` |
| **Horario del consultorio:** Apertura · Cierre · Vista de agenda | Franja visible y filas de la agenda | C | Config. | `:299-362` |
| **Turnos por profesional:** Máximo de turnos por profesional · intervalo | Tope que heredan los profesionales | C | Config. | `:485-590` |
| **Reglas de la agenda:** Horarios de la agenda cada · Horarios del turnero cada · Anticipación mínima del turnero | Intervalos y anticipación del consultorio | C | Config. | `:658-813` |
| **Mi vista de agenda:** Tira de días · Mostrar sábado · Mostrar domingo | Preferencia **personal** de la vista semanal | U | cada uno | `:372-398` |
| **Avisos de la sala de espera:** Cuando llega un paciente mío · Cuando un profesional llama a un paciente | Aviso **personal** en pantalla | U | cada uno | `:436-477` |

#### 2 · Sedes (`sedes`) — Config. (`controls.tsx:119`)

| Opción | Qué hace | Alc. | Ve / edita | Código |
|---|---|---|---|---|
| Sedes del consultorio · «Nueva sede»: Nombre · Dirección · Piso / depto · Código postal · Ciudad · Provincia · Teléfono | Alta, edición y archivo de sedes | C | Config. | `locations-panel.tsx:192-200, 477-523` |
| **Salas** (dentro de cada sede): Nombre · Tipo | Consultorios físicos; solo si el plan las incluye | C | `schedule.configure` | `rooms-section.tsx:245, 535-543` |

#### 3 · Profesionales (`profesionales`) — Config. (`controls.tsx:120`)

Todo en `components/configuracion/panels/practitioners/`. Sub-pestañas en `practitioner-panel.tsx:87-92`.

| Opción | Qué hace | Alc. | Ve / edita | Código |
|---|---|---|---|---|
| Aparece en el turnero online | Interruptor del profesional elegido | P | Delicado | `practitioner-panel.tsx:319`; `public-booking-switch.tsx:103` |
| Link directo a su turnero · Copiar · Compartir por WhatsApp | Link del turnero filtrado | P | Config. | `practitioner-panel.tsx:329, 658-667` |
| Tope de turnos de … | Hereda, sin tope o propio | P | Config. | `:379, 569-649` |
| Reglas (intervalos) · Atiende servicios distintos a la vez | Reglas propias de la agenda | P | Config. | `:389`; `agenda-rules-editor.tsx:204`; `lib/agenda-rules-config.ts:27` |
| Anticipación del turnero de … | Anticipación propia | P | Config. | `:399`; `lead-editor.tsx:121-219` |
| **Horarios** | Semana por sede | P | Config. | `:418`; `schedule-editor.tsx`, `week-drawer.tsx` |
| **Excepciones** · «Nueva excepción» | Vacaciones y días especiales | P | Config. | `:427`; `exceptions-editor.tsx:202, 563-647` |
| **Servicios** que atiende (precio, duración, anticipación mínima, visibilidad) | Catálogo por profesional | P | Config. | `:436`; `services-editor.tsx:387, 645-706` |
| **Coberturas** | Obras sociales con las que trabaja | P | Config. | `:452`; `payers-editor.tsx:191-289` |
| **Especialidades** | Para el directorio (si está prendido) | P | Config. | `:460`; `specialties-editor.tsx:179-233` |
| **Reparto** | % que destina a otro profesional | P | Delicado | `:471`; `revenue-share-editor.tsx:341-536` |

#### 4 · Servicios (`servicios`) — Config. (`controls.tsx:121`)

| Opción | Qué hace | Alc. | Ve / edita | Código |
|---|---|---|---|---|
| Servicios del consultorio · «Nuevo servicio»: Nombre · Descripción · Duración · Precio (ARS) · Disciplina · Cupos simultáneos por horario · Profesional asignado | Catálogo del consultorio | C | Config. | `services-panel.tsx:93-99, 210-256, 403-509` |

#### 5 · Obras sociales (`obras-sociales`) — Config. (`controls.tsx:123`)

| Opción | Qué hace | Alc. | Ve / edita | Código |
|---|---|---|---|---|
| Obras sociales y prepagas · «Nueva obra social» · «Agregar del catálogo»: Nombre · Copago (paciente, ARS) · Monto fijo (prestadora, ARS) · Notas internas | Coberturas y aranceles | C | Config. | `insurers-panel.tsx:162-172, 260, 387-411` |

#### 6 · Cobros online (`cobros-online`) — Config. + Delicado, con `MP_CONNECT_MODE` ≠ off (`controls.tsx:125`)

| Opción | Qué hace | Alc. | Ve / edita | Código |
|---|---|---|---|---|
| ¿Cobrás el turno online? · Permitir reservar sin pagar · ¿Cuánto se cobra online? (valor del turno / seña fija / porcentaje) · Nota de cancelación (opcional) · Usar la cuenta del consultorio para los profesionales sin Mercado Pago | Seña del turnero del consultorio | C | Delicado | `online-payments-panel.tsx:439-560`; copy `:65-98`, `lib/online-payments-copy.ts:233-247` |
| **Cobro de planes:** Por turno · Total del plan · Las dos | Cómo se pagan los planes en el portal | C | Delicado | `plan-payment-mode-card.tsx:64`; `lib/portal-settings-logic.ts:177-198` |
| **Cuenta del consultorio:** Conectar · Reconectar · Desconectar | Mercado Pago del consultorio | C | solo Titular (`account.owner`) | `clinic-mp-account-card.tsx`; `lib/configuracion-page-loader.ts:999` |
| **Profesionales** | Estado de la cuenta de cada uno (lectura) | P | Delicado (lee) | `online-payments-panel.tsx:632` |

#### 7 · WhatsApp (`whatsapp`) — Delicado, con `WHATSAPP_MODE` ≠ off (`controls.tsx:127`)

| Opción | Qué hace | Alc. | Ve / edita | Código |
|---|---|---|---|---|
| Conectá el WhatsApp del consultorio · Continuar configuración · Desconectar | Alta embebida con Meta | C | solo Titular | `whatsapp-panel.tsx:549-600`; copy `:81-110` |
| Plantillas de mensajes · Medio de pago en Meta | Estado (lectura) | C | Delicado | `:689, 714` |
| **Avisos automáticos:** Aviso de turno agendado · Recordatorio del día anterior · Respuesta automática | Qué se manda solo | C | Delicado | `:756`; copy `:128-134` |
| Enviar un mensaje de prueba | Prueba al celular que se tipee | C | Delicado | `:802-820` |

#### 8 · Diagnósticos (`diagnosticos`) — Config., módulo Diagnóstico (`controls.tsx:128`)

| Opción | Qué hace | Alc. | Ve / edita | Código |
|---|---|---|---|---|
| Diagnósticos personalizados: Nombre · CIE-10 · Severidad · Mecanismo · Resumen clínico · Red flags | Condiciones propias del catálogo de diagnóstico | C | Config. | `diagnosticos-panel.tsx:40, 245-286` |

#### 9 · Directorio (`directorio`) — Config. + Delicado, con `DIRECTORY_MODE` ≠ off (`controls.tsx:132`)

| Opción | Qué hace | Alc. | Ve / edita | Código |
|---|---|---|---|---|
| Mostrar el consultorio en el directorio · lista de requisitos | Publica el consultorio | C | Delicado | `directory-panel.tsx:59-78, 198-211` |
| Descripción pública | **La misma** que «Sitio web» | C | Delicado | `:378` |
| Profesionales | Quién tiene perfil publicado (lectura) | P | Delicado (lee) | `:439-470` |

#### 10 · Sitio web (`sitio-web`) — Delicado (`controls.tsx:135`)

| Opción | Qué hace | Alc. | Ve / edita | Código |
|---|---|---|---|---|
| Publicar el sitio del consultorio · copiar dirección | Prende `/<slug>` | C | Delicado | `site-panel.tsx:83, 458` |
| Frase · Descripción | Texto del sitio; la descripción es la del directorio | C | Delicado | `:508, 526-530` |
| Teléfono · WhatsApp · Email del consultorio | **Contacto del consultorio** (lo usan sitio, turnero y portal) | C | Delicado | `:541-562`; `lib/clinic-site-settings-schemas.ts:13-20` |
| Colores del sitio y del turnero | Paleta pública (`Tenant.palette`) | C | Delicado | `:102-103, 655` |

#### 11 · Usuarios (`usuarios`) — equipo legible + Delicado (`controls.tsx:136`)

| Opción | Qué hace | Alc. | Ve / edita | Código |
|---|---|---|---|---|
| Equipo · menú por persona: Mandar link para nueva contraseña · Suspender acceso / Reactivar · Transferir titularidad | Cuentas del consultorio | C | Delicado | `users-panel.tsx:181, 487-494` |
| Atiendo pacientes | El Titular o Admin se da de alta como profesional | P | Delicado | `:597` |
| Co-titular (muestra la matrícula) | `Membership.grantCoOwner` | C | Titular | `:608-622` |
| Permisos: Puede cambiar la Configuración · Puede ver y cambiar el plan y los pagos | Delegaciones | C | Delicado | `:633-655` |
| Aparece en el turnero online | Otra vez el interruptor del profesional | P | Delicado | `:660` |
| «Invitar usuario»: Email · Nombre · Apellido · Rol · Especialidad | Invitación | C | Delicado | `:205, 1023-1047` |
| Invitaciones pendientes: Reenviar invitación · Generar link nuevo · Anular invitación | | C | Delicado | `:231, 919-921` |
| **Historia clínica de quien ya no atiende** · Transferir historia clínica | Custodia de la HC | C | Delicado | `:225`; `custody-transfer-logic.ts:14-25` |

#### 12 · Plan y uso (`plan`) y 13 · Facturación (`facturacion`) — Plan, nunca el Co-titular (`controls.tsx:139-140`)

| Opción | Qué hace | Alc. | Ve / edita | Código |
|---|---|---|---|---|
| Plan · Estado · Usuarios del plan · Incluye · Turnos online · «Cambiar de plan» | Plan SaaS y cupos | C | Plan | `plan-usage-panel.tsx:151-241`; `plan-change-drawer.tsx` |
| Saldo · Próximo cargo · Comprobantes en revisión · «Informar pago» | Estado de la suscripción | C | Plan | `billing-panel.tsx:160-215` |
| **Suscripción:** cómo pagás (débito automático / Mercado Pago cada mes / transferencia) · baja | Forma de pago | C | Plan (con 2FA) | `billing-subscription-section.tsx:265-387` |
| Cargos («Pagar con Mercado Pago») · Pagos («Ver comprobante») | Historial | C | Plan | `billing-panel.tsx:234-304` |

#### 14 · Mi perfil (`mi-perfil`) — todo miembro (`controls.tsx:143`)

| Opción | Qué hace | Alc. | Ve / edita | Código |
|---|---|---|---|---|
| Tu foto: Subir foto · Cambiar foto · Quitar foto | Avatar en todos sus consultorios | U | cada uno | `mi-perfil-panel.tsx:75`; copy `mi-agenda-logic.ts:508-527` |
| Mostrar mi foto en el turnero y en el sitio del consultorio | Foto pública | P | Atiende | `mi-agenda-logic.ts:524` |
| Matrícula: Tipo de matrícula · Número de matrícula · Provincia | Matrícula **de la persona**; no se publica | U | Atiende | `mi-perfil-panel.tsx:84`; `lib/user-license-logic.ts:41-53` |

#### 15 · Mi agenda (`mi-agenda`) — Atiende (`controls.tsx:147`)

Todo en `mi-agenda-panel.tsx`; copy en `mi-agenda-logic.ts:90-160`.

| Opción | Qué hace | Alc. | Ve / edita | Código |
|---|---|---|---|---|
| Servicios y precios | Sus servicios (mismo editor que Profesionales) | P | Atiende | `:186` |
| Días y horarios · Vacaciones y días especiales | Su semana y excepciones (mismos editores) | P | Atiende | `:195, 209` |
| **Turnero online:** Aparece en el turnero online · Tu link para sacar turno · Mostrar mi precio en el turnero · Tu anticipación del turnero · Si te piden un turno antes (Tu celular con WhatsApp, Mostrar mi contacto en el turnero) · Mostrar mi WhatsApp a pacientes con obra social… | Su turnero | P | Atiende | `:223-246` |
| **Cancelaciones, seña y cargo por ausencia** | Sus plazos, seña y cargo (mismo editor que General › Por profesional) | P | Atiende | `:250`; copy `mi-agenda-logic.ts:560-616` |
| Enlaces a «Avisos» y a «Mi perfil» | Rastro de dos mudanzas anteriores | — | — | `:261-264` |

#### 16 · Avisos (`avisos`) — Atiende, o Titular / Co-titular con push configurado (`controls.tsx:149`)

| Opción | Qué hace | Alc. | Ve / edita | Código |
|---|---|---|---|---|
| Dispositivos: Activar en este dispositivo · Probar notificación · Dispositivos con avisos · Instalar la app | Push por dispositivo | D / U | cada uno | `avisos-panel.tsx:96-108`; `push-device-card.tsx` |
| Avisos en tus dispositivos: Turno nuevo para vos · Turno cancelado o movido · Llegó tu paciente · Paciente nuevo | Qué eventos avisan | U | cada uno | `avisos-panel.tsx:111`; `avisos-logic.ts:31-48` |
| Turnos online: Avisarme por mail · Avisarme con una notificación | Aviso de reserva online | P | Atiende | `avisos-panel.tsx:117` |

#### 17 · Mis fichas (`mis-fichas`) — Atiende, módulo Evoluciones (`controls.tsx:151`)

| Opción | Qué hace | Alc. | Ve / edita | Código |
|---|---|---|---|---|
| Cómo firmás: Título · Matrícula | Título y matrícula **impresos** (`Practitioner.honorific`, `licenseNumber`) | P | Atiende | `fichas-panel.tsx:84, 157-175`; `prisma/schema.prisma:563, 580` |
| Firma | Firma escaneada al pie de la ficha | P | Atiende | `fichas-panel.tsx:95` |
| Carpeta de respaldo | Copia local de las fichas (IndexedDB + carpeta) | D | Atiende | `:103` |
| Diagnósticos propios: Renombrar · Archivar | Catálogo **del consultorio** creado desde fichas | C | Atiende | `:242`; copy `fichas-settings-copy.ts:44-48` |

#### 18 · Mi Mercado Pago (`mercado-pago`) — con ficha de profesional y `MP_CONNECT_MODE` ≠ off (`controls.tsx:153`)

| Opción | Qué hace | Alc. | Ve / edita | Código |
|---|---|---|---|---|
| Conectar Mercado Pago · Reconectar · Desconectar | Cuenta propia | P | Atiende | `my-mp-panel.tsx:262-324` |
| Permitir que la Secretaría y los administradores generen links de pago a mi cuenta | Delegación | P | Atiende | `:340`; `lib/online-payments-copy.ts:242` |

#### 19 · Archivados (`archivados`) — quien ve al menos un tipo; no Facturación (`controls.tsx:156`)

| Opción | Qué hace | Alc. | Ve / edita | Código |
|---|---|---|---|---|
| 11 tipos con [Restaurar]: Turnos · Archivos · Servicios · Obras sociales · Diagnósticos personalizados · Diagnósticos propios · Plantillas · Ejercicios y maniobras · Excepciones de horario · Bloqueos · Equipo | Restaurar lo archivado | C | según el tipo | `archivados-panel.tsx`; `lib/archive-types.ts:67-80` |

#### 20 · Soporte (`soporte`) — todo miembro (`controls.tsx:159`) y 21 · Exportar datos (`exportar`) — Titular y Co-titular (`controls.tsx:163`)

| Opción | Qué hace | Alc. | Ve / edita | Código |
|---|---|---|---|---|
| Mensajes con soporte · «Nuevo mensaje a soporte»: Asunto · Mensaje · Tu respuesta | Tickets con la plataforma | C | todo miembro | `support-messages-panel.tsx:114, 280-291, 408` |
| Qué puede hacer soporte · Accesos · «Terminar» | Registro de cuándo entró soporte | C | lee todo miembro; termina Delicado | `support-access-panel.tsx:74, 107, 179`; `configuracion-client.tsx:548` |
| Qué incluye · Qué no incluye · «Descargar export» | Export completo | C | `account.export` | `export-panel.tsx:77-139` |

### 2.2 Ajustes fuera de Configuración

| Dónde | Opción | Alc. | Quién | Código |
|---|---|---|---|---|
| Agenda › menú **«Vista»** | Densidad (Cómoda / Compacta) · Franja · Duración de cada fila · Turnos (resaltar plan o sueltos) · Mostrar cancelados · Mostrar ausentes | U | quien usa la agenda | `components/agenda/view-options-panel.tsx:108, 151, 195-200, 255-290` |
| Agenda › «Vista» | Cuando llega un paciente mío · Cuando un profesional llama a un paciente (solo con la sala en vivo) | U | cada uno | `view-options-panel.tsx:359-381` |
| Panel **«Apariencia»** | Paleta | U | cada uno | `components/layout/tweaks-panel.tsx:250` |
| Apariencia | Navegación (Barra lateral / Barra superior) · Barra lateral contraída · Barra inferior (Fija / Flotante, ocultar al scrollear) · Diseño de pantalla (Automático / Tablet) | D | cada uno | `tweaks-panel.tsx:285-313, 434` |
| Apariencia | Vista semanal de la agenda: Tira de días · Mostrar sábado · Mostrar domingo | U | cada uno | `tweaks-panel.tsx:321-343` |
| Apariencia | Agenda › Aviso de espera (Punto / Borde que late) | D | cada uno | `tweaks-panel.tsx:350` |
| Apariencia | Recepción › Escritorio de recepción (Tablero / Lista y panel / Flujo) | U | quien opera recepción | `tweaks-panel.tsx:49-51, 459` |
| Modal **«Ajustes»** (menú del Inicio) | Paleta · Indicadores fijados en Inicio | U | cada uno | `components/global/settings-modal.tsx:82, 84, 131` |
| **Menú de cuenta** | Ajustes · Instalar la app · Cambiar de consultorio · Mi perfil · Seguridad de la cuenta · Mi agenda · Ayuda y soporte · Mi Mercado Pago · interruptor «Aparece en el turnero online» · Cerrar sesión | — | cada uno | `components/global/profile-menu.tsx:285-353`; `components/layout/topbar-account-menu-panel.tsx:113` |
| `/cuenta/seguridad` (fuera de la app) | App de autenticación · Código por email · Códigos de recuperación · historial de cambios | U | cada uno | `components/account/security-settings.tsx:164-207` |
| `/cuenta/perfil-publico` (fuera de la app) | Nombre público · Título · Matrícula · Número de matrícula · Provincia que la otorgó · Presentación · consentimiento | U | Atiende, con el directorio prendido | `components/account/public-profile-form.tsx:289-355`; `app/cuenta/perfil-publico/page.tsx:36` |
| Sala de espera › **«Pantallas»** | Vincular y quitar pantallas de TV | C | `agenda.operateAll` | `components/sala/sala-header.tsx:10`; `lib/path-hints.ts:143` |
| **Onboarding** | Datos del consultorio (nombre, Teléfono, WhatsApp, Email público) · horario · sede · semana propia · servicios · obras sociales · equipo | C / P | Titular al alta | `components/onboarding/steps-basic.tsx:137-175, 325`; `steps-agenda.tsx:98, 270`; `steps-catalog.tsx:143, 364`; `step-team.tsx:121` |
| Login | Contraseña: solo «Olvidé mi contraseña» | U | — | `lib/auth.ts:403` (único `updateUser` de toda la app) |

### 2.3 Portal del paciente

Navegación en `lib/portal-nav.ts:79-102`.

| Dónde | Opción | Alc. | Código |
|---|---|---|---|
| Hub › **Perfil** | Cabecera con nombre y email (solo lectura) · Datos personales (Nombre y apellido, DNI, Fecha de nacimiento, Celular) · Domicilios · Datos de facturación | cuenta | `app/(portal)/portal/(hub)/perfil/page.tsx:48-94`; copy `components/portal/profile/profile-copy.ts:13-62` |
| Hub › **Ajustes** | Avisos en este dispositivo · Aviso el día del turno | dispositivo / cuenta | `(hub)/ajustes/page.tsx:99-103`; `components/portal/profile/push-settings.tsx:25-43` |
| Hub › Ajustes | App: Instalar · Barra de pestañas (Estilo de la barra, Ocultar al bajar) | dispositivo | `(hub)/ajustes/page.tsx:104-107` |
| Hub › Ajustes | Legales · Tus derechos sobre tus datos · Domicilios quitados | cuenta | `(hub)/ajustes/page.tsx:110-116` |
| Hub › Ajustes | Cuenta: Cerrar sesión · Cerrar sesión en todos lados · Eliminar mi cuenta | cuenta | `(hub)/ajustes/page.tsx:118-122` |
| Consultorio › **Perfil** | «Tus datos en <consultorio>»: nombre, DNI, nacimiento, celular, email, obra social, domicilio · Pedir un cambio | ese consultorio | `c/[slug]/perfil/page.tsx:79-92`; copy `profile-copy.ts:190-221` |
| Consultorio › Perfil | Consentimiento de avisos por WhatsApp · Contacto del consultorio (WhatsApp, Llamar, Cómo llegar) | ese consultorio | `c/[slug]/perfil/page.tsx:112-115` |
| Consultorio › Perfil | Cuenta: cambiar de consultorio · Tu cuenta · Cerrar sesión | cuenta | `c/[slug]/perfil/page.tsx:117-123` |

## 3. Diagnóstico

### 3.1 Duplicados (la misma opción en más de un lugar)

| # | Opción | Dónde está hoy | Evidencia |
|---|---|---|---|
| 1 | **Aparece en el turnero online** | Menú de cuenta (dos menús) · Mi agenda · Profesionales · Usuarios | `profile-menu.tsx:353`, `topbar-account-menu-panel.tsx:113`, `mi-agenda-panel.tsx:224`, `practitioner-panel.tsx:319`, `users-panel.tsx:660` |
| 2 | **Matrícula** | Mi perfil (de la persona) · Mis fichas (impresa) · Mi perfil público (directorio). Tres columnas distintas | `prisma/schema.prisma:303, 563, 487` |
| 3 | **Título** («Lic.», «Dr.») | Mis fichas › Cómo firmás · Mi perfil público. Dos columnas | `prisma/schema.prisma:580, 485` |
| 4 | **Mi vista de agenda** | General · Apariencia (el propio texto lo admite) | `general-panel.tsx:376-377`, `tweaks-panel.tsx:321` |
| 5 | **Avisos de la sala de espera** | General · menú «Vista» de la agenda | `general-panel.tsx:436`, `view-options-panel.tsx:359` |
| 6 | **Paleta personal** | Apariencia · modal «Ajustes» | `tweaks-panel.tsx:250`, `settings-modal.tsx:84` |
| 7 | **Descripción del consultorio** | Sitio web · Directorio | `site-panel.tsx:530`, `directory-panel.tsx:378` |
| 8 | **Plan** (solo lectura) y **Turnos online** (solo lectura) | General ↔ Plan y uso, cruzados | `general-panel.tsx:983`, `plan-usage-panel.tsx:241` |
| 9 | **La ficha del profesional** (servicios, horarios, excepciones, anticipación, plazos, seña, cargo) | Mi agenda (propia) · Profesionales (de cualquiera) · General › Por profesional (plazos, seña, cargo) | mismos componentes con `self`: `mi-agenda-panel.tsx:187-251`, `practitioner-panel.tsx:399-436`, `practitioner-policy-editor.tsx:452` |

El 9 no es un error de datos (es la misma fila vista por su dueño y por quien administra), pero hoy son **tres pantallas
con orden y contenido distintos**, y la tercera está en «General».

### 3.2 Un mismo tema repartido

- **Seña, cancelaciones y cargo por ausencia** en tres pestañas: plazos en General › Portal del paciente, seña en Cobros
  online, cargo y regla del plan en General, cobro de planes en Cobros online, y lo de cada profesional en General ›
  Por profesional y en Mi agenda.
- **Contacto del consultorio** (teléfono, WhatsApp, email) solo se edita en «Sitio web», aunque lo usan el portal y el
  turnero con el sitio sin publicar. En el onboarding se carga como «Datos del consultorio».
- **Logo** en General y **colores** en Sitio web; Sitio web avisa «Subilo en General» (`site-panel.tsx:89-90`).
- **Dos catálogos de diagnósticos** con nombres casi iguales: «Diagnósticos personalizados» (pestaña Diagnósticos) y
  «Diagnósticos propios» (Mis fichas).

### 3.3 Lo personal en lugares del consultorio, y al revés

- **«Avisos de la sala de espera» está en General**, que exige «Configuración». La Secretaría sin esa delegación —la
  que más lo usa— **no puede abrir la pestaña**: solo le queda el menú «Vista», y ese control se esconde cuando la sala
  en vivo está apagada (`view-options-panel.tsx:360`). Su mapa por rol es `mi-perfil · archivados · soporte`
  (`tests/unit/cf6d-feature-map.test.ts:358-365`).
- **«Mi vista de agenda» está en General**: mismo problema para quien no tiene «Configuración».
- **«Diagnósticos propios» es del consultorio** y vive en «Mis fichas», una pestaña personal.
- **«Carpeta de respaldo» es del dispositivo** y vive entre datos de la firma.
- **«Historia clínica de quien ya no atiende»** está al pie de Usuarios y **«¿Quién ve los datos de cada paciente?»**
  en el medio de General: las dos opciones de privacidad más delicadas, en dos pestañas y sin título propio.

### 3.4 Nombres que confunden

| Nombre | Choca con |
|---|---|
| **Ajustes** | el modal del Inicio (paleta + indicadores) · el grupo del «Más» del celular (`cf6d-feature-map.test.ts:313`) · la pestaña del portal. Y ninguno es «Configuración» ni «Apariencia» |
| **Soporte** (pestaña) | «Ayuda y soporte» (menú): mismo destino, dos nombres |
| **Mi perfil** · **Mi perfil público** · **Perfil** ×2 (portal) | cuatro «perfiles» |
| **Usuarios** · **Profesionales** | dos listas de las mismas personas, sin decir que una son cuentas y la otra agendas |
| **Facturación** | la pestaña (suscripción SaaS) · el rol «Facturación» · «Datos de facturación» del paciente |
| **Plan** | plan SaaS · plan de tratamiento · plan de la obra social |
| **General** | no dice qué hay adentro; es la pestaña inicial del Titular |
| **Cobros online** | la pestaña de Configuración · la pantalla «Cobros» (`/cobros`) |

### 3.5 Caminos largos para tareas frecuentes

- *Cambiarle la seña a un profesional:* Configuración → General → bajar seis tarjetas → Por profesional → Personalizar.
- *Subir el logo:* General, octava tarjeta.
- *Prender el turnero completo:* General (consultorio) + Profesionales (cada uno) + Servicios (públicos) + Cobros online.
- *Activar la verificación en dos pasos* o *editar el perfil público:* se sale de la app a una pantalla centrada.
- *En el celular:* un `select` con hasta 21 ítems sin agrupar (`controls.tsx:241-261`).

### 3.6 Huecos

- **No se puede cambiar la contraseña estando logueado.** Único camino: cerrar sesión y «Olvidé mi contraseña»
  (`lib/auth.ts:403`). El Titular sí puede mandarle el link a otro (`users-panel.tsx:487`).
- **No se puede cambiar el email.** El flujo `email_change` está rechazado a propósito (`lib/auth-confirm-internal.ts:25`).
- **Staff sin «cerrar sesión en todos los dispositivos»** (el paciente sí lo tiene).
- **Portal sin entrada de ayuda**; el contacto del consultorio está dentro de «Perfil».
- Dato ya conocido, sin cambio acá: «Planes y pagos» delegado a Facturación no le abre nada (QF-GRD-H7,
  `cf6d-feature-map.test.ts:398-405`).

## 4. Propuesta de arquitectura de información

### 4.1 Reglas

1. **Dos mundos visibles:** «Mi cuenta» (lo mío) y el consultorio. Mi cuenta va **primera**: es la única sección que ven
   los siete roles, así que queda en el mismo lugar para todos.
2. **Cada opción tiene un hogar.** En los otros lugares queda un enlace o un resumen de solo lectura.
3. **La ficha del profesional es una sola pantalla con dos puertas:** «Mi agenda» (la mía) y «Profesionales» (la de
   cualquiera). Mismas secciones, mismo orden.
4. **Cada tarjeta dice su alcance** con una etiqueta: *Del consultorio · Por profesional · Tuyo, en todos tus
   consultorios · Tuyo, en este consultorio · En este dispositivo*.
5. **Las claves de URL no se tocan** salvo necesidad (§7.1).

### 4.2 Secciones y pestañas

Entre paréntesis, la clave `?tab=`. **★** = clave nueva.

**MI CUENTA** — «Lo tuyo. Lo cambiás vos y nadie más.»

| Pestaña | Contenido exacto |
|---|---|
| **Mi perfil** (`mi-perfil`) | *Tu foto:* subir, cambiar, quitar · Mostrar mi foto en el turnero y en el sitio del consultorio. *Matrícula:* tipo, número y provincia · cómo sale impresa en tus fichas (se completa sola) · enlace a Mi perfil público. *Cómo firmás:* Título · Firma |
| **Seguridad** ★ (`seguridad`) | *Acceso:* Email de acceso (**nuevo**) · Cambiar contraseña (**nuevo**). *Verificación en dos pasos:* App de autenticación · Código por email · Códigos de recuperación. *Sesiones y actividad:* cambios de seguridad · Cerrar sesión en todos los dispositivos (**nuevo**) |
| **Avisos** (`avisos`) | *Dispositivos* · *Avisos en tus dispositivos* (4 eventos) · *Turnos online* (mail, notificación) · *Avisos de la sala de espera* (llegó mi paciente, llaman a un paciente) |
| **Mi agenda** (`mi-agenda`) | Con índice arriba. *Servicios y precios* · *Días y horarios* (+ vacaciones y días especiales) · *Turnero online* (Aparece en el turnero online, link, precio, anticipación, contacto, WhatsApp a pacientes con obra social) · *Cancelaciones, seña y cargo por ausencia* (+ seña y multa de mis planes) |
| **Mi Mercado Pago** (`mercado-pago`) | Conectar / Reconectar / Desconectar · delegación de links de pago |
| *Apariencia* (entrada, no pestaña) | Abre el panel de siempre, que queda como único hogar de: Paleta · Vista semanal de la agenda · Escritorio de recepción · Navegación · Barra inferior · Aviso de espera · Diseño de pantalla |

**CONSULTORIO** — «Quiénes son, dónde atienden y cómo se ven por fuera.»

| Pestaña | Contenido exacto |
|---|---|
| **Datos del consultorio** (`general`) | *Datos:* Nombre · Razón social · CUIT. *Contacto:* Teléfono · WhatsApp · Email del consultorio. *Marca:* Logo · Tipo de consultorio (solo lectura) |
| **Sedes y salas** (`sedes`) | Sedes · Salas de cada sede |
| **Sitio web** (`sitio-web`) | Publicar · dirección · Frase · Descripción (único hogar) · Colores del sitio y del turnero · resumen del contacto con enlace |
| **Directorio** (`directorio`, si está prendido) | Mostrar el consultorio · requisitos · descripción de solo lectura con enlace · Profesionales |
| **Diagnósticos** (`diagnosticos`) | Diagnósticos personalizados (módulo Diagnóstico) · Diagnósticos propios (de fichas) |

**AGENDA Y TURNOS** — «Cuándo se atiende, qué se ofrece y cómo se piden los turnos.»

| Pestaña | Contenido exacto |
|---|---|
| **Horarios y reglas** ★ (`agenda`) | Horario del consultorio (Apertura, Cierre, Vista de agenda) · Turnos por profesional · Reglas de la agenda (3) |
| **Servicios** (`servicios`) | Igual |
| **Obras sociales** (`obras-sociales`) | Igual |
| **Profesionales** (`profesionales`) | La ficha de cada uno: *Agenda* (Horarios, Excepciones, Servicios, Coberturas, Tope, Especialidades) · *Turnero* (Aparece, link, anticipación, intervalos, servicios a la vez) · *Cancelaciones, seña y cargo por ausencia* (lo que estaba en General › Por profesional) · *Reparto* |
| **Turnero y portal** ★ (`turnero`) | Turnos online + Copiar link · «3 de 4 profesionales aparecen» (enlace) · Aviso el día del turno · enlace a los plazos |
| **WhatsApp** (`whatsapp`, si está habilitado) | Igual |

**COBROS** — «Qué se le cobra al paciente, cuándo, y por dónde entra la plata.»

| Pestaña | Contenido exacto |
|---|---|
| **Cancelaciones, seña y ausencias** ★ (`politica`) | En el orden en que pasan: *Cancelar y cambiar turnos* (2 plazos) · *Seña online* (¿Cobrás el turno online?, Permitir reservar sin pagar, ¿Cuánto se cobra online?, Nota de cancelación) · *Cargo por ausencia* (+ historial) · *Planes* (Cobro de planes; Planes: seña y multa) · *Por profesional* (resumen con enlace a la ficha) |
| **Mercado Pago del consultorio** (`cobros-online`) | Cuenta del consultorio · Usar la cuenta del consultorio para los profesionales sin Mercado Pago · estado de cada profesional |

**EQUIPO** — «Quién entra al consultorio y qué puede ver y hacer.»

| Pestaña | Contenido exacto |
|---|---|
| **Usuarios y permisos** (`usuarios`) | Equipo y acciones · Atiendo pacientes · Co-titular · Permisos · Invitar usuario · Invitaciones pendientes · «En el turnero» como estado con enlace |
| **Acceso a la historia clínica** ★ (`acceso-hc`) | ¿Quién ve los datos de cada paciente? · Historia clínica de quien ya no atiende |

**SUSCRIPCIÓN** — «Tu plan de Consultorio Online y cómo lo pagás.» → **Plan y uso** (`plan`) · **Facturación**
(`facturacion`), sin cambios de contenido (sale la fila «Turnos online»).

**DATOS** — «Lo archivado, los respaldos y la salida de tus datos.»

| Pestaña | Contenido exacto |
|---|---|
| **Archivados** (`archivados`) | Igual |
| **Respaldo y exportación** (`exportar`) | Respaldo de tus fichas (carpeta, este dispositivo) · Exportar el consultorio · enlace a Importar pacientes |

**AYUDA** (fija al pie) → **Mensajes con soporte** (`soporte`) · **Accesos de soporte** ★ (`accesos-soporte`) · y el
enlace al centro de ayuda cuando exista (bloque AYU).

Desaparecen: la pestaña **«Mis fichas»** (se reparte en tres), la tarjeta **«Funciones del consultorio»** (se reparte en
tres), y de **«General»** queda solo la identidad.

### 4.3 Portal del paciente

| Contexto | Hoy | Propuesta |
|---|---|---|
| Hub (`/portal`) | Inicio · Consultorios · **Perfil** · **Ajustes** | Inicio · Consultorios · **Mi cuenta** · **Ayuda** |
| Consultorio (`/portal/c/<slug>`) | Inicio · Turnos · Tratamiento · Pagos · **Perfil** | Inicio · Turnos · Tratamiento · Pagos · **Mis datos** + botón **Ayuda** arriba |

- **Mi cuenta** (hub) = lo de la persona: *Mis datos* (personales, domicilios con los quitados, facturación) · *Acceso*
  (email de ingreso, cerrar sesión, cerrar sesión en todos lados, eliminar mi cuenta) · *Avisos* · *App* · *Legales*.
- **Mis datos** (consultorio) = «Mis datos en <consultorio>»: lo que ese consultorio tiene, «Pedir un cambio», el
  consentimiento de WhatsApp, cambiar de consultorio y un enlace a Mi cuenta. Cerrar sesión queda solo en Mi cuenta.
- **Ayuda**, en este orden (plan §6.2 y D-GA-12): contacto del consultorio (WhatsApp, Llamar, Cómo llegar) → preguntas
  frecuentes del paciente → soporte de la plataforma. En el hub es la cuarta pestaña; dentro de un consultorio, un botón
  en la cabecera, porque la barra ya tiene cinco.

## 5. Tabla de mudanzas

Tipo: **M** = solo mover · **U** = unificar duplicados · **N** = función nueva · **R** = renombrar.

| # | Opción | De | A | Tipo |
|---|---|---|---|---|
| 1 | Horario del consultorio (Apertura, Cierre, Vista de agenda) | General | Agenda y turnos › Horarios y reglas | M |
| 2 | Turnos por profesional (tope) | General | Horarios y reglas | M |
| 3 | Reglas de la agenda | General | Horarios y reglas | M |
| 4 | Turnos online + Copiar link | General › Funciones del consultorio | Agenda y turnos › Turnero y portal | M |
| 5 | Tipo de consultorio | General › Funciones | Consultorio › Datos del consultorio › Marca | M |
| 6 | Plan (solo lectura) | General › Funciones | se quita; el hogar es Suscripción › Plan y uso | U |
| 7 | Turnos online (solo lectura) | Plan y uso | se quita; el hogar es Turnero y portal | U |
| 8 | Cancelar un turno · Cambiar día y horario | General › Portal del paciente | Cobros › Cancelaciones, seña y ausencias | M |
| 9 | Aviso el día del turno | General › Portal del paciente | Turnero y portal | M |
| 10 | Cargo por ausencia + historial | General | Cancelaciones, seña y ausencias | M |
| 11 | Planes: seña y multa | General | Cancelaciones, seña y ausencias › Planes | M |
| 12 | Seña online (4 opciones) | Cobros online | Cancelaciones, seña y ausencias | M |
| 13 | Cobro de planes | Cobros online | Cancelaciones, seña y ausencias › Planes | M |
| 14 | Por profesional (plazos, seña, cargo, plan) | General | Profesionales › ficha; en Cobros queda el resumen | M + U |
| 15 | ¿Quién ve los datos de cada paciente? | General | Equipo › Acceso a la historia clínica | M |
| 16 | Historia clínica de quien ya no atiende | Usuarios | Acceso a la historia clínica | M |
| 17 | Logo del consultorio | General (8.ª tarjeta) | Datos del consultorio › Marca | M |
| 18 | Teléfono · WhatsApp · Email del consultorio | Sitio web | Datos del consultorio › Contacto; en Sitio web queda el resumen | M |
| 19 | Descripción | Sitio web y Directorio | hogar: Sitio web; en Directorio, solo lectura | U |
| 20 | Mi vista de agenda | General y Apariencia | hogar: Apariencia | U |
| 21 | Avisos de la sala de espera | General y Agenda › Vista | hogar: Mi cuenta › Avisos; en «Vista» queda el estado con enlace | U |
| 22 | Paleta personal | Apariencia y modal «Ajustes» | hogar: Apariencia; el modal queda como «Indicadores de Inicio» | U + R |
| 23 | Aparece en el turnero online (el propio) | menú de cuenta · Mi agenda | hogar: Mi agenda › Turnero; en el menú, estado con enlace | U |
| 24 | Aparece en el turnero online (de otro) | Profesionales · Usuarios | hogar: la ficha en Profesionales; en Usuarios, etiqueta con enlace | U |
| 25 | Matrícula impresa | Mis fichas › Cómo firmás | Mi perfil › Matrícula (se completa con la de la persona) | U |
| 26 | Matrícula del perfil público | Mi perfil público | toma la de Mi perfil; queda el enlace | U |
| 27 | Título · Firma | Mis fichas | Mi perfil › Cómo firmás | M |
| 28 | Carpeta de respaldo | Mis fichas | Datos › Respaldo y exportación | M |
| 29 | Diagnósticos propios | Mis fichas | Consultorio › Diagnósticos | M |
| 30 | Verificación en dos pasos e historial | `/cuenta/seguridad` | Mi cuenta › Seguridad (misma pieza; la ruta sigue para quien no tiene consultorio) | M |
| 31 | **Cambiar contraseña** | — | Mi cuenta › Seguridad | **N** |
| 32 | **Email de acceso** (ver y cambiar) | — | Mi cuenta › Seguridad | **N** |
| 33 | **Cerrar sesión en todos los dispositivos** (equipo) | — | Mi cuenta › Seguridad | **N** |
| 34 | Accesos de soporte | Soporte | Ayuda › Accesos de soporte | M |
| 35 | Enlaces «Avisos» y «Mi perfil» al pie de Mi agenda | Mi agenda | se quitan (ya son vecinas) | U |
| 36 | General → **Datos del consultorio** · Sedes → **Sedes y salas** · Usuarios → **Usuarios y permisos** · Cobros online → **Mercado Pago del consultorio** · Soporte → **Mensajes con soporte** · Exportar datos → **Respaldo y exportación** | — | — | R |
| 37 | Portal: Perfil + Ajustes (hub) | dos pestañas | Mi cuenta | U + R |
| 38 | Portal: Perfil (consultorio) | Perfil | Mis datos | R |
| 39 | Portal: Contacto del consultorio | Perfil del consultorio | Ayuda | M |
| 40 | Portal: **Ayuda** (preguntas frecuentes, soporte de la plataforma) | — | pestaña del hub y botón en cada consultorio | **N** (con AYU) |

## 6. Cómo se ve por rol

| Rol | Secciones | Pestañas | Entra por |
|---|---|---|---|
| **Titular que atiende** | las 7 + Ayuda | 26 | Datos del consultorio (igual que hoy: `general`) |
| **Titular que no atiende** | las 7 + Ayuda; Mi cuenta sin Mi agenda ni Mi Mercado Pago | 24 | Datos del consultorio |
| **Co-titular** | todas menos Suscripción | 24 | Datos del consultorio |
| **Profesional** | Mi cuenta (5) · Consultorio (solo Diagnósticos) · Datos · Ayuda | 10 | Mi agenda (igual que hoy) |
| **Secretaría** | Mi cuenta (Mi perfil, Seguridad, Avisos) · Datos (Archivados) · Ayuda | 6 | Mi perfil (igual que hoy) |
| **Secretaría con «Configuración»** | + Consultorio (Sedes y salas, Diagnósticos) · Agenda y turnos (Horarios y reglas, Servicios, Obras sociales, Profesionales) | 12 | **Horarios y reglas** (hoy: General) |
| **Facturación** | Mi cuenta (Mi perfil, Seguridad) · Ayuda | 4 | Mi perfil (igual que hoy) |

Tres cambios de «quién llega a qué» (cada uno pide editar `MAP` con su `why`):

1. **Todos ganan «Seguridad».**
2. **La Secretaría gana «Avisos»**, solo con la tarjeta de la sala de espera. Hoy esa opción está en una pestaña que
   no puede abrir.
3. **La Secretaría con «Configuración» deja de ver «General»**: lo operativo que tenía ahí se fue a «Horarios y
   reglas» y lo que queda es todo delicado. Deja de leer «Algunas opciones las maneja el titular»
   (`general-panel.tsx:200-203`).

Con el directorio y WhatsApp apagados (prod hoy), las cuentas bajan en una o dos pestañas para quien las veía.

## 7. Impacto técnico

### 7.1 Claves y redirecciones

- **Se conservan 20 claves** con su URL: `general, sedes, profesionales, servicios, obras-sociales, cobros-online,
  whatsapp, diagnosticos, directorio, sitio-web, usuarios, plan, facturacion, mi-perfil, mi-agenda, avisos,
  mercado-pago, archivados, soporte, exportar`. Siguen andando sin tocar: el callback de Mercado Pago
  (`app/api/mp/oauth/callback/route.ts:38`, `lib/mp-connect-types.ts:57-58`), las campanas de reconexión
  (`lib/mp-connect/reauth-notify-internal.ts:56, 66`), los mails de cobro (`lib/mercadopago-saas.ts`,
  `lib/saas-billing-internal.ts`, `lib/saas-mp-sync-internal.ts`), export (`lib/platform-export-request.ts`), push
  (`lib/web-push-actions.ts`), WhatsApp (`lib/whatsapp/*`) y los menús (`components/layout/shell-links.ts`,
  `my-profile-href.ts`, `topbar-account-menu.tsx:35-45`).
- **6 claves nuevas:** `seguridad, agenda, turnero, politica, acceso-hc, accesos-soporte`.
- **1 clave retirada:** `mis-fichas`.
- **Redirecciones que no pueden faltar** (hay links ya enviados por mail y filas de `Notification` guardadas):

| Link viejo | Destino | Dónde se resuelve | Quién lo usa hoy |
|---|---|---|---|
| `?tab=mis-fichas` | `mi-perfil#firma` | server (`parseConfigTab`) | sin links externos encontrados |
| `?tab=soporte#accesos` | `accesos-soporte` | **cliente** (el hash no llega al server) | `lib/email/templates.ts` (×2), `lib/support-session-internal.ts`, `support-access-panel.tsx` |
| `?tab=general#funciones` | `turnero` | cliente | `plan-usage-panel.tsx`, `general-panel.tsx` |
| `?tab=general#portal-paciente` | `politica` | cliente | `components/dashboard/portal-windows-notice.tsx`, `portal-settings-card.tsx:64` |
| `?tab=general` sin permiso | la inicial del rol | ya existe (`initialConfigTab`) | Secretaría con «Configuración» |
| `mi-agenda#servicios / #horarios / #excepciones` | sin cambio | — | `lib/path-hints.ts:123-133`, `services-hint.ts` |
| `profesionales#horarios / #excepciones` | sin cambio | — | `lib/path-hints.ts:112-121` |

- **Rótulos en textos:** todo lo que nombra una pestaña sale de `PATH_HINTS` (85 usos relevados fuera de `lib/path-hints.ts`), así que cambiar el
  rótulo en `CONFIG_TAB_LABEL` actualiza mails y avisos. Hay literales a revisar a mano: `ONLINE_PAYMENTS_COPY.turneroOff`
  («…cuando lo prendas en General»), `BOOKING_POLICY_UI_COPY.depositAccountHint` («…según «Cobros online»»),
  `SITE_PANEL_COPY.noLogoLink` («Subilo en General»), `USER_LICENSE_COPY.intro` («…se carga en «Mis fichas»»),
  `PORTAL_SETTINGS_COPY.intro`, y el dirty-guard de `configuracion-client.tsx:335-349`.

### 7.2 Archivos por mudanza

| Bloque | Archivos | Tests que cambian |
|---|---|---|
| Barra y agrupación | `lib/path-hints.ts` (claves, rótulos, secciones nuevas, alias) · `components/configuracion/controls.tsx` (`TAB_DEFS` con grupo, `ConfigTabAccess`, `initialConfigTab`, `TabsBar` y el reemplazo del `select`) · `configuracion-client.tsx` (montajes, dirty-guard, alias por hash) · `configuracion.module.css` · `lib/configuracion-page-loader.ts` (`gatesFor`: `avisos` para quien opera la sala, `seguridad`) | `tests/unit/cf6d-feature-map.test.ts` · `tests/unit/cf5-path-hints.test.ts` · `tests/unit/render/configuracion-tabs.test.tsx` · `cf2-tl-config-tabs.test.tsx` · `mb1e-config.test.tsx` · `cf5-path-hint-link.test.tsx` · `tests/e2e/mb2-smoke.spec.ts`, `mb2-tap-audit.spec.ts` |
| General se reparte | `panels/general-panel.tsx` (quedan Datos, Contacto, Marca) · paneles nuevos para Horarios y reglas y Turnero y portal | `cf5-g-config.test.tsx` · `pp-staff1-config.test.tsx` · `configuracion-support.test.tsx` · `tests/e2e/cf-config.spec.ts`, `cf5-guardado.spec.ts`, `pp-staff3.spec.ts` |
| Cobros | `panels/online-payments-panel.tsx` · `portal-settings-card.tsx` · `absence-fee-card.tsx` · `plan-policy-card.tsx` · `plan-payment-mode-card.tsx` · `clinic-mp-account-card.tsx` · panel nuevo `politica` | `tp3a-online-payments.test.tsx` · `tests/e2e/aus-staff.spec.ts`, `cf6-psm.spec.ts`, `cf6-mh-rc.spec.ts`, `cf5-cobros.spec.ts`, `mp-connect.spec.ts`, `pp-ui-pay.spec.ts` |
| Ficha del profesional | `panels/practitioners/practitioner-panel.tsx` · `panels/mi-agenda-panel.tsx` · `practitioner-policy-editor.tsx` · `mi-agenda-logic.ts` | `cf5-r-inline-editors.test.tsx` · `cf2-mi-agenda.test.tsx` · `cf3-auu2-mi-agenda.test.tsx` · `cf4-nav.test.tsx` · `tests/e2e/cf2-mi-agenda.spec.ts` |
| Mis fichas se disuelve | `panels/fichas-panel.tsx` · `mi-perfil-panel.tsx` · `license-section.tsx` · `export-panel.tsx` · `diagnosticos-panel.tsx` | `fc3i-config-fichas.test.tsx` · `cf6d-prf.test.tsx` · `ph-u1-photo-section.test.tsx` · `boz-ui.test.tsx` |
| Equipo | `panels/users-panel.tsx` · `custody-transfer-card.tsx` · panel nuevo `acceso-hc` | `ct-u-co-owner.test.tsx` · `tests/e2e/hcr-registro.spec.ts` |
| Sitio, directorio y contacto | `panels/site-panel.tsx` · `directory-panel.tsx` · `lib/clinic-site-settings*.ts` (el contacto pasa a guardarse desde Datos del consultorio) | `cf3-sdc-site-panel.test.tsx` · `dir3c-config-directory.test.tsx` |
| Avisos y lo personal | `panels/avisos-panel.tsx` · `components/agenda/view-options-panel.tsx` · `components/layout/tweaks-panel.tsx` · `components/global/settings-modal.tsx` · `profile-menu.tsx` · `topbar-account-menu-panel.tsx` · `mobile-nav-drawer.tsx` | `cf4-pnu-avisos.test.tsx` · `pl-f1c-tweaks.test.tsx` · `plz-fx4-account.test.tsx` · `mb2-bnav-render.test.tsx` |
| Ayuda | `panels/support-messages-panel.tsx` · `support-access-panel.tsx` · `support-draft-logic.ts` | `tk-u3-support-entry.test.tsx` · `tests/integration/support-session.test.ts`, `platform-inbox.test.ts` |
| Seguridad (nueva) | panel nuevo · `components/account/security-settings.tsx` · `lib/auth.ts` · `lib/auth-confirm-internal.ts` (hoy rechaza `email_change`) · mails nuevos | tests nuevos; `scripts/diagnose-auth.ts` suma supuestos |
| Portal | `lib/portal-nav.ts` · `app/(portal)/portal/(hub)/perfil`, `ajustes` · `c/[slug]/perfil` · `components/portal/profile/*` | `pp-portal-paths-ratchet.test.ts` y los E2E del portal |

En total, **82 archivos de test** nombran una pestaña o la barra (lista: `grep -rlE "configuracion\?tab=|CONFIG_TAB_KEYS|
visibleConfigTabs|initialConfigTab|TabsBar|Sección de Configuración" tests`). La mayoría no cambia porque las claves se
conservan.

### 7.3 Riesgos

- **Presupuesto de bundle.** Cada chunk diferido nuevo suma unos 20 B al runtime de webpack de **todas** las rutas
  (`configuracion-client.tsx:126-131`) y `/agenda` está en 179,9 de 180 kB (`components/layout/my-profile-href.ts`).
  Seis pestañas nuevas como seis chunks no entran. Hay que montarlas desde chunks que ya existen (como hace
  `MercadoPagoTab`) y medir en SET-1.
- **Contraseña y email son seguridad:** esfuerzo alto, con su mini-diseño (reautenticación o 2FA, cierre de las otras
  sesiones, confirmación en la casilla nueva, aviso a la vieja, `UserProfile.email`, invitaciones pendientes).
- **El contacto del consultorio cambia de action** (hoy lo guarda la de Sitio web): es escritura de datos, va con test
  primero.
- **Sin migraciones**, como pide el plan. Las tres matrículas y los dos títulos siguen siendo columnas distintas; se
  unifican en la pantalla (decisión 4).

### 7.4 Partición sugerida en sesiones (un dueño por archivo, AGENTS §2)

| Ola | Sesión | Dueña de |
|---|---|---|
| **SET-1** (serial) | SET-1a | `lib/path-hints.ts`, `controls.tsx`, `configuracion.module.css`, tests de la barra y del mapa por rol (primero como `it.fails`) |
| | SET-1b | `configuracion-client.tsx`, `lib/configuracion-page-loader.ts` (gates), alias y montajes vacíos de las 6 pestañas |
| **SET-2a** (paralelo) | G | `general-panel.tsx` + paneles Horarios y reglas y Turnero y portal |
| | C | `online-payments-panel.tsx`, `portal-settings-card.tsx`, tarjetas de cargo y plan, panel `politica` |
| | F | `practitioner-panel.tsx`, `mi-agenda-panel.tsx`, `practitioner-policy-editor.tsx`, `mi-agenda-logic.ts` |
| | E | `users-panel.tsx`, `custody-transfer-card.tsx`, panel `acceso-hc` |
| | S | `site-panel.tsx`, `directory-panel.tsx`, `lib/clinic-site-settings*.ts` |
| **SET-2b** (paralelo) | P | `fichas-panel.tsx`, `mi-perfil-panel.tsx`, `license-section.tsx`, `export-panel.tsx`, `diagnosticos-panel.tsx` |
| | A | `avisos-panel.tsx`, `view-options-panel.tsx` |
| | M | `tweaks-panel.tsx`, `settings-modal.tsx`, `profile-menu.tsx`, `topbar-account-menu-panel.tsx`, `mobile-nav-drawer.tsx` |
| | Y | `support-*-panel.tsx`, `support-draft-logic.ts` |
| **SET-3** | SEG | panel Seguridad, `lib/auth*.ts`, mails |
| | POR | `lib/portal-nav.ts` y las pantallas del portal |
| **SET-Z** | revisores, fixers, gate y docs | — |

- Lo que una sesión necesite de un archivo ajeno (por ejemplo, G deja de montar `PortalSettingsCard` y C lo monta en su
  panel) va como *handoff* al integrador.
- Cada ola de SET-2 queda en **7 agentes** (4-5 sesiones + revisor + integrador), bajo el tope de 10.
- Ninguna toca `lib/bookings.ts` ni lleva migración.

## 8. Decisiones para Martin

| # | Decisión | Recomendación |
|---|---|---|
| 1 | Barra: **A** (lateral agrupada) o **B** (secciones arriba con sub-pestañas) | **A** en compu y lista agrupada con «entrar y volver» en el celular: se ven todas las secciones a la vez y crece sin romperse |
| 2 | «Mi cuenta» primera o al final | Primera: es la única que ven todos y queda siempre en el mismo lugar |
| 3 | Disolver «Mis fichas» | Sí: firma y título a Mi perfil, respaldo a Datos, diagnósticos a Consultorio |
| 4 | Matrícula y título: unificar solo la pantalla o también los datos | Solo la pantalla ahora; unificar columnas pide migración y no es de SET |
| 5 | «Aparece en el turnero» en el menú de cuenta: interruptor o estado con enlace | Estado con enlace: un solo lugar donde se cambia |
| 6 | Avisos de la sala en el menú «Vista»: interruptor o estado con enlace | Estado con enlace a Mi cuenta › Avisos |
| 7 | Partir Cobros en reglas («Cancelaciones, seña y ausencias») y cuentas («Mercado Pago del consultorio») | Sí; es donde más se pierde la gente hoy |
| 8 | Llamar «Suscripción» a la sección de Plan y Facturación | Sí la sección; los rótulos de las dos pestañas quedan (están en mails) |
| 9 | Seguridad: pestaña dentro de Configuración o enlace a `/cuenta/seguridad` | Pestaña, con la misma pieza; la ruta queda para quien no tiene consultorio |
| 10 | Cambio de email: solo equipo, o también pacientes | Solo equipo en SET-3; en el portal el email es la identidad (ADR-043): se muestra y no se cambia |
| 11 | «Cerrar sesión en todos los dispositivos» para el equipo | Sí, junto con el cambio de contraseña |
| 12 | Modal «Ajustes» del Inicio | Sacarle la paleta y renombrarlo «Indicadores de Inicio» |
| 13 | Cambios del mapa por rol (§6: Seguridad para todos, Avisos para Secretaría, entrada de Secretaría con «Configuración») | Sí a los tres |
| 14 | Portal: «Mi cuenta», «Mis datos» y «Ayuda» como en §4.3 | Sí; el botón de Ayuda dentro del consultorio y no una sexta pestaña |
| 15 | Presupuesto de bundle con 6 pestañas nuevas | Cero chunks nuevos netos; medir en SET-1 antes de seguir |
| 16 | ¿Entra el perfil del paciente del lado del equipo (`/pacientes/[id]`)? | No en SET; si lo sentís caótico, un SET-0b con su inventario |
| 17 | Juntar los dos catálogos de diagnósticos en una pestaña que también ve quien atiende | Sí |
| 18 | Contacto del consultorio en «Datos del consultorio» | Sí; en Sitio web queda el resumen |

## 9. Lo que no se verificó

- **Nada se vio corriendo:** el inventario es de lectura de código. Rótulos armados en tiempo de ejecución (plurales,
  variantes por estado) pueden diferir.
- **Permisos por action:** se verificó quién **ve** cada pestaña y tarjeta; no se abrió cada server action para
  confirmar quién **edita**. La columna «Ve / edita» asume que coinciden.
- **Menú «Vista» de la agenda:** que densidad, franja y «mostrar» se guardan por usuario sale de un comentario
  (`view-options-menu.tsx:37`), no de leer la escritura.
- **Formularios internos del portal** (`perfil/datos`, `domicilios`, `facturacion`): campos tomados del copy.
- **«Importar pacientes»:** no se relevó qué permiso lo abre; en el prototipo el enlace aparece con «Configuración».
- **`?tab=mis-fichas` en links externos:** no se encontró ninguno en `app`, `components` ni `lib`; no se revisaron
  plantillas fuera de esas carpetas.
- **Los 82 tests afectados** están listados por `grep`, no ejecutados.

## 10. Prototipo

`brand-kit/prototipos/set-0-configuracion/index.html` — un solo archivo, sin dependencias (solo la fuente Onest).

- **Barra oscura de arriba** (no es parte de la app): Equipo / Portal del paciente · variante A / B · rol · «Ver de
  dónde viene» (marca en cada opción dónde está hoy).
- **Cada pestaña** lista sus opciones con el rótulo real, una línea, el alcance de la tarjeta y si es función nueva,
  junta duplicados o deja solo el enlace. «La ven:» muestra los roles.
- **Buscador «¿Dónde cambio…?»**: probá «contraseña», «seña», «logo», «matrícula». Si la opción existe pero el rol no la
  ve, lo dice.
- **Celular:** variante A = lista agrupada con entrar y volver; variante B = secciones y pestañas deslizables.
- El estado va en la URL (`#view=…&v=…&rol=…&tab=…`): se puede compartir una pantalla puntual.
- Verificado con Playwright a 1366×768 y 390×844, cambiando de variante y de rol: sin scroll horizontal ni errores.
- **No se publicó** como página privada (el plan §3 lo prevé para verlo en el celular): queda para cuando lo pidas.
