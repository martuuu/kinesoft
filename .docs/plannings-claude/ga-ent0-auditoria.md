# GA · ENT-0 — Auditoría enterprise (solo lectura)

> Sesión **ENT-0** del plan «GA» (§38, `~/.claude/plans/necesito-que-asumas-el-nifty-flask.md` §7.1 y §8). 19-nov-2026.
> Rama auditada: `refactor-landing-social-manual` (`5f8f5db`, 27 commits adelante de `origin/main`).
> **No se modificó código.** La única escritura de la sesión es este archivo.

**Cómo leer la evidencia.** Cada afirmación lleva su origen:

- **[V]** verificado en el código o en un archivo del repo (`archivo:línea`).
- **[D]** lo dice un documento de `.docs/` (no se pudo comprobar en una consola).
- **[I]** inferido (razonamiento sobre lo anterior; hay que confirmarlo).
- **[W]** fuente web pública, consultada el 19-nov-2026 con búsquedas genéricas (lista en el §8).

**Severidades.** **BLOQUEA** = bloquea vender con alta abierta · **ALTA** · **MEDIA** · **BAJA**.
**Esfuerzo.** S = horas · M = una sesión o dos · L = una tanda propia.
**Quién.** Consola (Martin) · Código · Asesor (abogado, contador).

**Qué no se hizo, a propósito.** No se leyó ningún `.env*`, no se corrió la app, ni builds, ni tests, ni scripts del
repo, ni nada contra producción, Supabase, Vercel, GitHub o Mercado Pago. No se corrió `npm audit`: las versiones salen
de `package.json` y `package-lock.json` leídos en local.

---

## 1. Resumen ejecutivo

**En una frase:** el código está a nivel enterprise en casi todo lo que depende de programar; lo que falta es lo que
depende de **contratar, configurar y decidir**, más **una deuda técnica grande** (la versión de Next.js).

**Qué tan lejos está.** Si «enterprise» fueran 100 puntos, el **código** está cerca de 80: aislamiento entre
consultorios escrito y testeado, auditoría de acciones, 2FA, tokens sellados, alta con verificación de email y sin
filtrar qué cuentas existen, webhooks firmados e idempotentes, límites por plan aplicados en el servidor, «nada se borra
en duro», export y supresión a pedido. La **operación** está cerca de 30: un solo entorno, sin monitoreo, sin alertas,
copias de seguridad a mano, límites de uso que hoy casi no frenan, y una sola persona con todas las llaves.

Eso es lo esperable para «un cliente» y es justo lo que cambia con alta abierta: hoy los riesgos están contenidos
porque casi nadie conoce la app. Con el alta abierta y cobros reales, cada uno de estos puntos pasa a estar expuesto a
internet.

### Los 5 riesgos que más pesan

1. **La barrera de aislamiento de la base está apagada en producción.** La protección está escrita (RLS) pero prod se
   conecta con un usuario que la saltea. Hoy la única barrera es que cada consulta filtre por consultorio a mano. Con un
   cliente, un olvido no se nota; con cien, un olvido muestra la historia clínica de un consultorio a otro. El cambio ya
   está programado y documentado: falta ejecutarlo en la consola.
2. **Next.js 14 está fuera de soporte desde octubre de 2025.** Ya no recibe arreglos de seguridad, y durante 2026
   salieron avisos que afectan a la familia 14 y no tienen parche para ella. Es el motor de toda la app, incluidas las
   páginas públicas (alta, turnero, portal). El plan lo tenía como «confirmar y planificar aparte»: está confirmado, y
   la recomendación es subir de versión **antes de abrir el alta**, no después.
3. **Las copias de seguridad no son confiables.** Son un comando manual que guarda la base en la laptop. De las 8 copias
   que hay, **4 pesan 0 bytes** (fallaron sin avisar), y la del 2 de noviembre no tiene reintento ese día. Nunca se
   ensayó una restauración. Los archivos de pacientes (Storage) no tienen ninguna copia.
4. **Se opera a ciegas.** Sin Sentry, sin monitor externo y sin alertas, un cobro que falla, un cron que no corre o la
   app caída se descubren cuando llama un cliente.
5. **Los límites de uso casi no frenan y no hay tope de altas.** El contador vive en la memoria de cada servidor, y en
   Vercel hay muchos y se reinician: un robot puede probar contraseñas, pedir mails en masa o llenar una agenda de
   turnos falsos. Es la puerta que se abre con `SIGNUP_MODE=open`.

Dos más que no son técnicos pero frenan igual: **los datos legales** (razón social, CUIT, inscripción en la AAIP, y
textos publicados que prometen cosas que el producto no hace) y **cómo se factura la suscripción**.

### Qué se resuelve solo contratando y configurando (sin programar)

| Se contrata o configura | Qué riesgo cierra |
|---|---|
| Supabase Pro + copias diarias + recuperación a un punto en el tiempo | La mitad del riesgo 3 |
| Cambio de roles de la base (runbook ya escrito) | Riesgo 1 completo |
| Sentry (cargar el DSN) + monitor externo sobre `/api/health` | Casi todo el riesgo 4 |
| Upstash (cargar dos variables) | Casi todo el riesgo 5 |
| Vercel Pro | Uso comercial permitido, crons a toda hora, funciones más largas, dominio comodín |
| `PLATFORM_MFA_ENFORCEMENT=enforce` | El panel de Plataforma deja de depender de una sola contraseña |
| Protección de `main` y redirección de `kinesoft.vercel.app` | Que nada llegue a prod sin pasar el CI; un solo dominio |
| Segundo dueño en cada consola + gestor de contraseñas con acceso de emergencia | Dependencia de una sola persona |

**Lo que sí pide programar** (tandas ENT-1 y ENT-2, §3): staging, copias automáticas fuera de Supabase con ensayo de
restauración, alertas de crons, tope global de altas, la subida de Next.js, política de baja de consultorios, CSP
aplicada y 2FA obligatoria para titulares.

**Costo mensual estimado de la infra recomendada:** unos **USD 85-90** sin recuperación a un punto en el tiempo y unos
**USD 185-190** con ella (§5).

---

## 2. Matriz por área

### 2.1 Aislamiento y seguridad

**Fortalezas confirmadas**

- RLS escrita, con guard estático en CI: `scripts/guard-tenant-isolation.mjs:1-36` [V]; corre en
  `.github/workflows/ci.yml:44-45` [V]. La integración corre con los dos roles (`ci.yml:108-118`) [V].
- `runWithRls` fija el consultorio por transacción y aplica solo lectura a nivel de base (`lib/rls.ts:66-96`) [V].
- Canal de servicio separado y con resolución que ignora vacíos (`lib/db.ts:39-53`) [V].
- Cabeceras: `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, HSTS con `preload` en
  Production (`next.config.mjs:295-305`) [V]. Origen de server actions restringido al host propio en Production
  (`next.config.mjs:36-38`) [V].
- El middleware borra las cabeceras `x-tenant-*` que mande el cliente y **no decide accesos** (`middleware.ts:173-176`,
  `:91-96`) [V]. Importa: los avisos de 2026 sobre saltos de middleware en Next no rompen la autorización de esta app.
- Redacción de datos personales en logs y Sentry, incluida la fila que copia Postgres en un error
  (`lib/redact.ts:37-72`) [V]. Sentry con `sendDefaultPii: false` (`lib/observability-config.ts:42`) [V].
- Alta sin oráculo de cuentas, con verificación de email y sin pisar contraseñas de cuentas pendientes
  (`lib/auth.ts:102-116`, `:163-188`) [V]. Una cuenta que ya es miembro no crea otro consultorio
  (`lib/onboarding.ts:199-201`) [V].
- Archivos: lista de tipos, bytes mágicos, subida firmada con token de 15 min, auditoría antes de firmar la descarga
  (`.docs/SECURITY.md:290-314`) [D], guard contra zip-bomb en el import (`lib/patient-import/xlsx-read-internal.ts:27`) [V].
- Auditoría en tres tablas (`AuditEvent`, `PlatformAuditEvent`, `UserSecurityEvent`) y soporte con sesión registrada
  (`SupportSession`) en `prisma/schema.prisma` [V].

**Brechas**

| ID | Brecha | Sev. | Evidencia | Qué podría pasar | Solución recomendada | Esf. | Quién |
|---|---|---|---|---|---|---|---|
| S-1 | **Prod conecta con BYPASSRLS** por las dos conexiones | **BLOQUEA** | `.docs/DEPLOYMENT.md:274-277` [D]; `DATABASE_URL_SERVICE` solo «recomendada» (`lib/env.ts:562-563`) [V] | Un `where: { tenantId }` olvidado en una consulta nueva muestra datos de salud de un consultorio a otro, sin que nada lo frene ni lo avise | Ejecutar el runbook «Setup de prod §1» (`DEPLOYMENT.md:280-311`): primero en staging, después en prod. Al terminar, `DATABASE_URL_SERVICE` pasa a obligatoria en `lib/env.ts` | S | Consola, con acompañamiento |
| S-2 | **Next.js 14.2.35 fuera de soporte** | **BLOQUEA** | `package.json:78` [V]; política oficial: 14.x «unsupported», 15.x con parches hasta el 31-ene-2027, 16.x activa [W1]; avisos de 2026 con rango desde 13.0.0 sin parche para 14 [W2][W3][W4] | Una falla pública sin parche (las de 2026 son sobre todo de denegación de servicio en App Router y server actions) tira la app para **todos** los consultorios a la vez, y no hay versión a la que actualizar en el día | Tanda propia «NX»: subir a **Next 16 + React 19** directo (15 se queda sin parches en dos meses). Antes de abrir el alta | L | Código |
| S-3 | **2FA del superadmin sin exigir** y con variable de pausa | **BLOQUEA** | Default `off` (`lib/env.ts:122-127`) [V]; pausa `SUPERADMIN_2FA_BYPASS` y «con la contraseña sola se opera Plataforma entera» (`.docs/SECURITY.md:1080-1099`) [D] | El superadmin entra como soporte a cualquier consultorio, suprime cuentas y exporta. Una contraseña filtrada compromete a todos los clientes | `PLATFORM_MFA_ENFORCEMENT=enforce` y borrar `SUPERADMIN_2FA_BYPASS`. El orden ya está en el comentario de `lib/env.ts:119-121` | S | Consola |
| S-4 | **2FA opcional para Titular y Co-titular** | ALTA | «opcional, en `/cuenta/seguridad`» (`.docs/SECURITY.md:1049`) [D]; la sesión solo la pide si el usuario la prendió (`lib/session.ts:484-511`) [V] | El Titular ve caja, reparto, export completo y permisos. Su cuenta hoy se toma con una contraseña de 8 caracteres | 2FA obligatoria para Titular y Co-titular, con 14 días de gracia y aviso; el resto de los roles, opcional | M | Código |
| S-5 | **CSP sin aplicar fuera de Plataforma y TV**, y la que se aplica permite scripts en línea | ALTA | Report-Only global con `'unsafe-inline' 'unsafe-eval'` (`next.config.mjs:118-122`, `:299`) [V]; Plataforma aplicada pero con `'unsafe-inline'` (`:179`) y «sin nonces» (`:167`) [V]; sin `SENTRY_DSN` los reportes no van a ningún lado (`:115-116`, `:151-152`) [V] | Si entra un XSS (un campo de texto que se muestra sin escapar), la CSP no lo frena en la agenda ni en la HC. Y hoy ni siquiera se está midiendo qué rompería al aplicarla | Después de NX: nonce por request en el middleware y CSP aplicada en toda la app. Antes: cargar Sentry para que la Report-Only junte datos | M | Código |
| S-6 | **Sin escaneo de dependencias ni de secretos** | ALTA | `.github/` tiene solo `workflows/ci.yml` y `cron-hourly.yml`; no hay `dependabot.yml` ni paso de escaneo [V] | Una dependencia con falla conocida queda meses sin enterarse; un secreto pegado en un commit llega a GitHub | Dependabot (alertas + PR semanales agrupados), escaneo de secretos con bloqueo de push de GitHub y un job de `gitleaks` en CI | S | Código + Consola |
| S-7 | **Contraseñas: política mínima y sin cambio estando logueado** | MEDIA | 8 caracteres, una letra y un número (`lib/validation.ts:569-574`) [V]; el único `updateUser({ password })` es el del flujo de recuperación (`lib/auth.ts:403`) [V]; no hay cambio de email (`lib/auth-confirm-internal.ts:25`) [V] | Contraseñas débiles o ya filtradas; quien sospecha de su clave tiene que «olvidarla» para cambiarla; un email mal cargado no se corrige sin soporte | «Cambiar contraseña» y «Cambiar email» (con confirmación en los dos buzones) en `/cuenta/seguridad`, y prender la protección de contraseñas filtradas de Supabase Auth | M | Código + Consola |
| S-8 | **La redacción de logs no cubre nombres ni domicilios por clave** | MEDIA | Lista de claves sensibles: `lib/redact.ts:30-31` (no incluye `name`, `fullName`, `address`, `notes`) [V] | Un `logger.info({ fullName })` futuro manda el nombre de un paciente a los logs y a Sentry (EE. UU.) | Sumar esas claves a `SENSITIVE_KEY` y un test que falle si un log nuevo las usa | S | Código |
| S-9 | **Datos reales de pacientes en la carpeta del repo** | MEDIA | `.docs/consumers-…csv` (1,2 MB) y `.docs/pacientes_TMP_…xlsx`, ignorados por git (`.gitignore:34-35`) y nunca commiteados [V] | Cualquier herramienta o agente con acceso al repo los lee; un backup o una copia de la carpeta los arrastra. Ver la nota al pie de esta tabla | Sacarlos del repo a una carpeta cifrada aparte y borrarlos cuando el import esté cerrado | S | Consola (Martin) |
| S-10 | `SIGNUP_MODE` **abre por defecto** | BAJA | `.default("open")` (`lib/env.ts:136-139`) y `signupMode()` devuelve `open` salvo `assisted` exacto (`lib/env.ts:766`) [V] | Si la variable se borra o se tipea mal en Vercel, el alta se abre sola | Default `assisted` y exigir el valor explícito en Production | S | Código (sesión ENT-ENV) |
| S-11 | Sin `security.txt` | BAJA | No existe `public/.well-known/` [V] | Quien encuentra una falla no sabe a quién avisar | Publicar `/.well-known/security.txt` con el mail de seguridad | S | Código |
| S-12 | Reuso del código TOTP sin verificar | BAJA | `.docs/SECURITY.md:1058` [D] | Un código visto sirve ~30 s más | Verificarlo con `scripts/diagnose-auth.ts` en staging | S | Código |

> **Nota sobre S-9 (transparencia).** Para clasificar esos dos archivos listé `.docs/` y leí la cabecera y la primera
> fila del CSV, enmascarando emails y números. El nombre y la fecha de nacimiento de **una** persona quedaron en la
> salida de mi terminal de esta sesión. No los copié a este informe, a ningún otro archivo ni a ninguna búsqueda web.
> El `.xlsx` no se abrió.

### 2.2 Datos y continuidad

**Fortalezas confirmadas**

- Migraciones aditivas con precheck, backup y postcheck como rutina (`.docs/DEPLOYMENT.md:87-92`) [D]; el precheck ya
  detecta un `pg_dump` más viejo que el servidor (`pre.pgdump.version`, `.docs/MIGRACIONES-RUNBOOK.md:50`) [D].
- Solo los builds de Production migran (`scripts/vercel-build.mjs:29-33`) [V].
- «Nada se borra en duro» con test guardián, export del consultorio y supresión a pedido con constancia
  (`CLAUDE.md`, ADR-050 y ADR-054) [D].
- La laptop tiene el disco cifrado: `fdesetup status` → «FileVault is On» [V].

**Brechas**

| ID | Brecha | Sev. | Evidencia | Qué podría pasar | Solución recomendada | Esf. | Quién |
|---|---|---|---|---|---|---|---|
| D-1 | **Copias manuales, a la laptop, y la mitad vacías** | **BLOQUEA** | `db:prod:backup` = `pg_dump` a `~/kinesoft-backups` (`package.json:36`) [V]. En esa carpeta hay 8 archivos y **4 pesan 0 bytes** (14-oct, 16-oct, 02-nov, 05-nov); el del 02-nov no tiene otro intento ese día, y ese día se aplicaron M20 y M21 (`DEPLOYMENT.md:119`) [V][D]. El script no falla si el archivo queda vacío [V]. Última copia buena: 16-nov. Permisos `644` [V] | Se rompe o se borra algo en prod y la copia más nueva tiene días, o no existe. Con historia clínica adentro, es pérdida irreversible y un problema legal | (1) Copias diarias de Supabase Pro. (2) Un job programado que haga un volcado **cifrado** cada noche a un almacenamiento **fuera de Supabase**, que falle y avise si el archivo pesa menos de lo esperado. (3) `db:prod:backup` deja de ser la copia principal y pasa a ser el «por las dudas» de cada migración, con chequeo de tamaño y `chmod 600` | M | Consola + Código |
| D-2 | **Sin recuperación a un punto en el tiempo** (o sin confirmar) | **BLOQUEA** | No hay ninguna mención de PITR en `.docs/` [V]; `LEGALES-ABOGADO.md:101` marca las copias como «a confirmar» [D] | Con copias diarias se puede perder hasta un día entero de turnos, cobros e historia clínica de todos los consultorios | Prender PITR de 7 días **antes de abrir el alta**. Mientras haya un solo cliente alcanza con D-1 | S | Consola |
| D-3 | **Nunca se ensayó restaurar; sin RPO ni RTO** | **BLOQUEA** | No hay `pg_restore` ni simulacro en ningún doc operativo [V] | Una copia que nunca se restauró no es una copia: el día que haga falta puede no servir, o tardar horas que nadie previó | Simulacro documentado en staging: restaurar la copia de anoche, correr el postcheck y medir el tiempo. Objetivos propuestos: perder como mucho 24 h sin PITR y 5 min con PITR; volver a estar arriba en 4 h. Repetirlo cada trimestre | M | Código + Consola |
| D-4 | **Archivos de pacientes sin ninguna copia** | ALTA | Cinco buckets privados (`DEPLOYMENT.md:320-322`) [D]; el `pg_dump` solo lleva la base [V]; las copias de Supabase no incluyen los objetos de Storage [I] | Se borra un bucket (error humano en la consola) y se pierden estudios, documentos y comprobantes; la base queda con filas que apuntan a nada | El mismo job nocturno de D-1 sincroniza los buckets al almacenamiento externo (solo lo nuevo) | M | Código |
| D-5 | **Baja de un consultorio sin política, y los Términos prometen otra cosa** | ALTA | «No existe ningún borrado de consultorios»; el texto publicado dice 90 días y borrado (`LEGALES-ABOGADO.md:120`) [D]; estado `CLOSED` existe pero no dispara nada (`prisma/schema.prisma:263-267`) [V] | Con alta abierta habrá bajas todas las semanas. Hoy quedan en solo lectura para siempre, y el texto legal vigente promete lo contrario | Definir con el abogado (pregunta A8) y programar: baja → solo lectura con export → a los N días, purga programada de lo que la ley deja borrar y conservación de la HC por el plazo legal | L | Asesor + Código |
| D-6 | **El «export completo» no es completo** | MEDIA | No lleva cargos por ausencia, seña del plan ni los archivos en sí (`LEGALES-ABOGADO.md:121`) [D] | Un consultorio que se va no se puede llevar todo: conflicto comercial y de portabilidad | Completar el export: lo que falta de plata y un ZIP con los archivos, generado en segundo plano | M | Código |
| D-7 | **Retención de logs y auditoría sin definir** | MEDIA | «No hay ninguna purga»; el texto dice 12 meses (`LEGALES-ABOGADO.md:119`) [D] | Texto legal y producto no coinciden | Lo resuelve el texto v2 (decisión por defecto ya tomada); sin código | S | Asesor |
| D-8 | Postgres 16 en CI y local, 17 en prod | BAJA | `ci.yml:75` y `docker-compose.yml:14` usan `postgres:16-alpine` [V]; prod pide `pg_dump` 17 (`MIGRACIONES-RUNBOOK.md:50`) [D] → prod es 17 [I] | Una diferencia de versión que solo aparece en prod | Subir CI y Docker local a 17 | S | Código |

### 2.3 Observabilidad y operación

**Fortalezas confirmadas**

- `/api/health` mínimo, sin cache, con límite por IP y con el estado de mantenimiento (`app/api/health/route.ts:27-49`) [V].
- Crons con secreto obligatorio en Production, comparación en tiempo constante, etapas independientes, idempotentes y
  con presupuesto (`lib/cron-jobs-internal.ts:86-118`, `:130-139`, `:161`) [V].
- Modo mantenimiento probado y sin atajos (`middleware.ts:160-161`, `:212-227`) [V].
- Errores del navegador sin SDK de cliente: los recibe `/api/client-errors`, los redacta y los manda a Sentry
  (`app/api/client-errors/route.ts:18-31`) [V]. Es una decisión de presupuesto de bundle, no un faltante.
- ID de request en todo (`middleware.ts:180-185`) [V].

**Brechas**

| ID | Brecha | Sev. | Evidencia | Qué podría pasar | Solución recomendada | Esf. | Quién |
|---|---|---|---|---|---|---|---|
| O-1 | **Sentry apagado** | **BLOQUEA** | Sin `SENTRY_DSN` no se carga nada (`instrumentation.ts:10`) [V]; estado 🔴 (`EXTERNAL-CONFIG.md:878`) [D] | Errores del servidor, del webhook de pagos y de los crons quedan solo en los logs de Vercel, que se pierden rápido y nadie mira | Cargar `SENTRY_DSN`, el token de sourcemaps y tres alertas: error nuevo, pico de errores, y cualquier `cron.failed` o `cron.daily.stage_failed`. Pasar `SENTRY_DSN` a obligatoria en Production | S | Consola + Código (ENT-ENV) |
| O-2 | **Sin monitor externo ni página de estado** | **BLOQUEA** | Recomendado y nunca hecho (`EXTERNAL-CONFIG.md:232`) [D] | La app se cae un sábado y nadie se entera hasta el lunes | Monitor cada 3 min sobre `/api/health`, con aviso al celular, y página de estado pública | S | Consola |
| O-3 | **Sin alertas de crons que no corren** | ALTA | El resultado de cada corrida solo se loguea (`cron-jobs-internal.ts:112-116`); no hay tabla ni latido [V] | El cron del día 4 no corre: no se generan los cargos de la suscripción, no salen recordatorios, no se renuevan tokens de Mercado Pago. Silencio total | Al terminar bien, cada cron le pega a un «latido» del monitor externo; si el latido no llega en su ventana, alerta | S | Código |
| O-4 | **Crons limitados y repartidos en dos sistemas** | ALTA | Dos crons diarios en `vercel.json:24-33` [V]; el horario lo dispara GitHub Actions (`cron-hourly.yml:19-21`) [V], con atrasos conocidos (`:8-13`) y con sus secretos todavía pendientes de cargar (`EXTERNAL-CONFIG.md:22-23`) [D] | El aviso del mismo día al paciente hoy puede no estar saliendo; con Hobby el cron diario corre «dentro de la hora» | Con Vercel Pro: los crons pasan a `vercel.json`, el horario incluido, y se retira el workflow de GitHub | S | Código (ENT-BUILD) |
| O-5 | **El cron diario único no escala** | ALTA | 9 etapas en 45 s (`cron-jobs-internal.ts:126-127`, `:161-181`); cobros 30 s; conciliación de suscripciones 50 por corrida (`saas-mp-sync-internal.ts:87`); renovación de tokens 8 s y 50 cuentas (`mp-connect/cron-internal.ts:65`, `:125-127`) [V] | Con cientos de consultorios, el día 4 no entran todos los cargos y «siguen mañana»; una cuenta de MP sin renovar deja de cobrar | Con Pro: `maxDuration` 300 s, un cron por etapa pesada y el de cobros varias veces por día (ya son idempotentes). Sin cambiar la lógica | M | Código |
| O-6 | **Sin runbook de incidentes** | ALTA | «No hay un procedimiento escrito de respuesta a incidentes» y los Términos prometen avisar (`LEGALES-ABOGADO.md:312-314`) [D] | Ante una fuga se improvisa, y hay obligación de avisar al consultorio y a la autoridad | Runbook de una página: quién decide, a quién se avisa y en cuánto tiempo, cómo se prende el mantenimiento, cómo se rotan las claves | S | Asesor + Código (docs) |
| O-7 | **Una sola persona con todas las llaves** | ALTA | Todas las tareas de consola, los scripts de prod y las copias dependen de Martin (`EXTERNAL-CONFIG.md:14-46`, `DEPLOYMENT.md:307-308`) [D] | Si Martin no está disponible una semana, nadie puede restaurar, rotar una clave ni atender un incidente | Segundo dueño en Vercel, Supabase, GitHub, Resend, Mercado Pago y el registrador del dominio; gestor de contraseñas con acceso de emergencia; 2FA en todas las consolas | S | Consola |
| O-8 | Retención de logs corta | MEDIA | Vercel guarda los logs de ejecución por un período corto, también en Pro [I] | No se puede investigar algo de la semana pasada | No sumar otro servicio: Sentry para errores y las tablas de auditoría para acciones. Revisar al cerrar ENT-2 | — | — |
| O-9 | Qué pasa si se cae un proveedor | MEDIA | Rate limit: cae a memoria con log (`lib/rate-limit.ts:140-152`) [V]. Supabase Auth caído: la sesión sigue sin refrescar (`middleware.ts:123-128`) [V]. Mails: `sendEmail` no tira y deja registro (`cron-jobs-internal.ts:319`) [V], pero no hay cola de reintento [I] | Con Resend caído no salen códigos del portal ni verificaciones de alta, y no se reintentan solos | Documentar la tabla de degradación en el runbook de O-6 y sumar reintento para los mails de acceso | M | Código |

### 2.4 Rendimiento, escala y costos

**Fortalezas confirmadas**

- Presupuesto de bundle bloqueante en CI (`ci.yml:57-63`) [V]; región `gru1` (`vercel.json:3-5`) [V].
- Pooler en modo transacción probado con los dos roles (`DEPLOYMENT.md:365-372`) [D].
- Caches por consultorio con etiquetas (`lib/dashboard.ts:698-699`, `lib/bookings.ts:747`) [V].
- Límites de tamaño de cuerpo en actions y webhooks (`next.config.mjs:438`; `SECURITY.md:245-247`) [V][D].

**Brechas**

| ID | Brecha | Sev. | Evidencia | Qué podría pasar | Solución recomendada | Esf. | Quién |
|---|---|---|---|---|---|---|---|
| P-1 | **El canal de servicio puede estar usando la conexión directa del dueño** | ALTA | Sin `DATABASE_URL_SERVICE`, `prismaService` cae a `DIRECT_URL` (`lib/db.ts:39-46`), que es sesión por el 5432 (`DEPLOYMENT.md:141`) [V][D] | Turnero, webhooks, crons y Plataforma abren conexiones directas, sin `connection_limit`. Supabase da 60 directas en el tamaño Micro [W5]: unas pocas funciones en paralelo las agotan y la app entera deja de conectar | Se resuelve en el paso 5 del runbook de roles (S-1): `DATABASE_URL_SERVICE` por el pooler con `connection_limit=1` | S | Consola |
| P-2 | **Conexiones y Realtime sin dimensionar** | MEDIA | `connection_limit=3` por función (`DEPLOYMENT.md:140`) [D]; pooler: 200 clientes en Micro, 400 en Small; Realtime: 500 conexiones simultáneas incluidas en Pro [W5] | Con ~60 funciones calientes a la vez se llena el pooler de Micro; con ~100 consultorios y 5 personas con la agenda abierta se llega al tope de Realtime | Prod en tamaño **Small**, alerta de uso al 70 % en Supabase y medirlo en la prueba de carga (P-4) | S | Consola |
| P-3 | **Dos caches globales con todos los consultorios adentro** | MEDIA | `clinic-site:snapshot:v3` arma **todas** las sedes en una sola entrada y se invalida con el cambio de cualquiera (`lib/clinic-site-internal.ts:152-215`); igual `directory:snapshot:v1` (`lib/directory-internal.ts:180-181`) [V] | Con cientos de consultorios cada cambio de uno reconstruye el de todos; la entrada puede superar el tope por ítem del cache de Vercel y dejar de cachearse [I] | Una entrada por consultorio (clave y etiqueta con el `tenantId`) | M | Código |
| P-4 | **Sin prueba de carga** | MEDIA | No hay scripts de carga en el repo; `PERF.md:358` deja los arranques en frío «no medidos» [V][D] | El primer pico real (una campaña en redes) es la prueba | Prueba en staging de alta, login, turnero y agenda, con el objetivo de 50 consultorios activos a la vez | M | Código |
| P-5 | Sin métricas de velocidad real | BAJA | APM «diferido» (`EXTERNAL-CONFIG.md:934-939`) [D]; el muestreo de Sentry ya está en 5 % (`lib/observability-config.ts:41`) [V] | No se sabe si la app anda lenta para los usuarios | Con Sentry prendido ya hay trazas al 5 %. Sumar Speed Insights de Vercel cuando el texto legal v2 lo contemple (D-GA-6) | S | Consola |
| P-6 | Tiempos máximos pensados para Hobby | BAJA | 30 s general, 60 s para export, HC y crons (`vercel.json:7-22`) [V] | El export de un consultorio grande no entra en 60 s | Con Pro, 300 s para export e HC | S | Código (ENT-BUILD) |

### 2.5 Legal y negocio

**Fortalezas confirmadas**

- Legales por versión, con aviso de 15 días y re-aceptación (`lib/legal.ts:32`) [V].
- **El acuerdo de tratamiento de datos existe**: es una sección de los Términos que acepta cada consultorio
  (`components/legal/terminos-content.tsx:76-92`) [V].
- Límites por plan aplicados en el servidor: cupo de usuarios (`lib/plan-catalog.ts:150-151`, `lib/team-internal.ts:620`),
  solo lectura por morosidad a nivel de base (`lib/rls.ts:74-96`) [V].
- Cambio de titularidad con confirmación tipeada y código (`lib/invitations.ts:283-284`) [V]. Baja de la suscripción
  programada a fin de período (`lib/saas-billing-logic.ts:283`) [V].
- Informe para el abogado completo, con 18 preguntas (`.docs/LEGALES-ABOGADO.md`) [D].

**Brechas**

| ID | Brecha | Sev. | Evidencia | Qué podría pasar | Solución recomendada | Esf. | Quién |
|---|---|---|---|---|---|---|---|
| L-1 | **Quién opera el servicio, sin completar** | **BLOQUEA** | `LEGAL_ENTITY` con nombre, CUIT, domicilio e inscripción AAIP en `null` (`lib/legal.ts:49-61`) [V] | No se puede cobrar una suscripción ni firmar un acuerdo de tratamiento sin decir quién es la otra parte. Riesgo de defensa del consumidor | Completar los cinco datos y mandar el informe al abogado. Destraba el push A | S | Martin + Asesor |
| L-2 | **Textos publicados que prometen lo que el producto no hace** | **BLOQUEA** | 90 días y borrado, 12 meses de logs, «export completo», cláusulas con proveedores del exterior sin constancia (`LEGALES-ABOGADO.md:119-121`, `:335-338`) [D] | Con un cliente es un detalle; con alta abierta es publicidad engañosa y un incumplimiento de la ley de datos personales | Push A y push B de los legales v2, ya diseñados | M | Asesor + Código |
| L-3 | **Inscripción de la base en la AAIP** | **BLOQUEA** | «No sabemos si está inscripta» (`LEGALES-ABOGADO.md:344`) [D] | Tratar datos de salud sin la base inscripta expone a sanción | Confirmar con el abogado (A9) e inscribir | S | Asesor |
| L-4 | **No se emiten comprobantes de la suscripción** | **BLOQUEA** | D-GA-1 del plan [D]; no hay nada de facturación fiscal en `lib/saas-billing-*.ts` [V] | Cobrar sin facturar es una infracción fiscal desde el primer cobro | Lo decidido en D-GA-1: comprobantes a mano desde el export de pagos, con el circuito validado por el contador **antes** del primer cobro real | S | Asesor + Martin |
| L-5 | SLA y canales de soporte sin definir | MEDIA | Solo `NEXT_PUBLIC_SUPPORT_EMAIL` opcional (`DEPLOYMENT.md:170`) [D] | Un consultorio que paga no sabe cuándo ni cómo lo atienden | Una página «Soporte»: horario, tiempos de respuesta por severidad y canal. Sin prometer disponibilidad en números todavía | S | Martin |
| L-6 | Proveedor de base sin certificaciones en el plan Pro | BAJA | SOC 2 y HIPAA solo desde el plan Team de Supabase [W5] | Una clínica grande puede pedir esos papeles | No hacer nada ahora; pasar a Team si un cliente lo exige por contrato | — | — |
| L-7 | Medición de uso por consultorio | BAJA | No hay contadores de almacenamiento, mails ni mensajes por consultorio [I] | No se puede saber qué cliente cuesta más de lo que paga | Tablero en Plataforma › Salud con almacenamiento y mails por consultorio | M | Código |

### 2.6 Plataforma base y entrega

**Fortalezas confirmadas**

- CI de rápido a lento: typecheck, unit en UTC y AR, guard, build, bundle, integración con dos roles
  (`ci.yml:32-63`, `:108-118`) [V].
- Guard de Preview contra la base de producción (`lib/env.ts:509-530`) [V].
- Arranque que falla con el nombre de la variable que falta, nunca el valor (`lib/env.ts:544-560`, `:646-650`) [V].
- Tokens de Mercado Pago y WhatsApp sellados con claves rotables (`DEPLOYMENT.md:235`) [D].

**Brechas**

| ID | Brecha | Sev. | Evidencia | Qué podría pasar | Solución recomendada | Esf. | Quién |
|---|---|---|---|---|---|---|---|
| B-1 | **Sin staging** | **BLOQUEA** (probar cobros) | «Sin staging» (`DEPLOYMENT.md:350`) [D]; solo Production migra (`scripts/vercel-build.mjs:29-33`) [V] | Mercado Pago real, el cambio de roles y la subida de Next se probarían por primera vez en producción, con datos de salud | Lo del plan (§7.1 W0): segundo proyecto de Supabase, rama `staging` con dominio fijo, app de MP de prueba | M | Consola + Código |
| B-2 | **`main` sin protección** | **BLOQUEA** | Pendiente desde la primera auditoría (`EXTERNAL-CONFIG.md:706-711`) [D] | Un push directo a `main` salta el CI y Vercel lo publica y migra prod | Regla de rama: PR obligatorio y los checks `verify`, `integration` y `e2e` requeridos | S | Consola |
| B-3 | **CI en Node 20, prod en Node 22** | ALTA | `ci.yml:24`, `:94`, `:148` vs `package.json:6` [V] | Se testea en un runtime distinto al que corre | `node-version-file` apuntando a `package.json` en los tres jobs | S | Código |
| B-4 | **E2E no bloqueante y sin lint en CI** | ALTA | `continue-on-error: true` (`ci.yml:127`), puesto «las primeras 2 semanas» el 18-oct (`:122-123`); no hay paso de `npm run lint` [V] | Un E2E roto llega a prod con el check en verde | Sacar `continue-on-error` y sumar el paso de lint | S | Código |
| B-5 | Acciones de CI sin fijar y sin permisos mínimos | MEDIA | `uses: actions/checkout@v4` por etiqueta; `ci.yml` sin bloque `permissions` [V] | Una acción de terceros comprometida corre con el token del repo | `permissions: contents: read` y acciones fijadas por hash | S | Código |
| B-6 | **Otras versiones base que vencen** | MEDIA | Prisma 5.22 (`package.json:54`, `:99`): Prisma 6 dejó de recibir parches este mes y 7 es la vigente [W6]. ESLint 8 marcado «no longer supported» en el lockfile [V]. Node 22 termina el 30-abr-2027 [W7]. `exceljs` 4.4.0 arrastra dependencias obsoletas (`glob@7`, `inflight`, `fstream`, `rimraf@2`) [V]. `@supabase/ssr` 0.5.2 [V] | Lo mismo que S-2 a menor escala: fallas sin parche. Prisma 7 cambia el motor y los adaptadores: no es un cambio de número | Tanda «PLAT» después de NX: Prisma 7, ESLint 9, `@supabase/ssr` al día y Node 24. Antes de abril de 2027 | L | Código |
| B-7 | `kinesoft.vercel.app` sirve producción | MEDIA | Pendiente 🟡 (`EXTERNAL-CONFIG.md:721-724`) [D]; no hay redirección en el código (`middleware.ts`, `next.config.mjs`) [V] | Dos orígenes con sesiones, PWA y avisos push separados; contenido duplicado para Google | Redirección 308 a `www` en Vercel › Domains | S | Consola |
| B-8 | Plan Hobby con un cliente | MEDIA | Crons «en Hobby» (`DEPLOYMENT.md:208`) [D]; Hobby es para uso no comercial [W8] | Vercel puede pausar la cuenta | Vercel Pro (ya decidido) | S | Consola |

### 2.7 Lo que no estaba en la tabla de hipótesis

| ID | Brecha | Sev. | Evidencia | Qué podría pasar | Solución recomendada | Esf. | Quién |
|---|---|---|---|---|---|---|---|
| X-1 | **Rate limit en memoria, y con Upstash cae a memoria si falla** | **BLOQUEA** | Sin las dos variables usa un `Map` por proceso (`lib/rate-limit.ts:76-82`); cualquier error de Upstash vuelve a memoria (`:140-152`, `:179-196`); Upstash solo «recomendado» (`lib/env.ts:564-566`) [V]. «No protege nada en Vercel» (`SECURITY.md:326-328`) [D] | Fuerza bruta de contraseñas (10 por minuto se vuelve ilimitado), bombardeo de mails de alta a un tercero, turnos falsos que llenan la agenda de un consultorio | Upstash en São Paulo, obligatorio en Production, y alerta en Sentry por cada `rate_limit.upstash_fallback` | S | Consola + Código (ENT-ENV) |
| X-2 | **Sin tope global de altas** | **BLOQUEA** (alta abierta) | El alta limita por IP y por email (`lib/auth.ts:155-158`); no hay tope diario. Los leads sí lo tienen, contra la base (`lib/leads.ts:156-163`, 200 por día en `lib/support-threads-types.ts:43`) [V] | Un robot con muchas IP y casillas crea cientos de cuentas y consultorios de prueba: gasta mails, base y la reputación del dominio | Tope diario de altas contra la base, copiando el de leads, con aviso a Plataforma al 80 % (lo que pide D-GA-9) | S | Código |
| X-3 | **El límite del webhook de Mercado Pago va a frenar a Mercado Pago** | ALTA | 60 por minuto por IP, **antes** de validar la firma (`app/api/webhooks/mercadopago/route.ts:35`) [V] | Hoy no frena porque el contador es por proceso. Con Upstash pasa a ser real: MP manda desde pocas IP, y con muchos consultorios cobrando a la vez empiezan los 429 y los pagos tardan en acreditarse | Validar primero la firma y limitar solo lo que no la trae o no la pasa. **Va en la misma sesión que prende Upstash** | S | Código |
| X-4 | Cobros de pacientes sin conciliación programada | MEDIA | El cron vence los cobros `ACTIVE` sin consultar a MP (`lib/mp-connect/cron-internal.ts:175-190`); la búsqueda por referencia existe pero solo la usa el reintento del paciente (`lib/mp-connect/account-client.ts:645-673`) [V]. La suscripción sí concilia (`lib/saas-mp-sync-internal.ts:769-809`) [V] | Si un aviso de pago se pierde y MP agota sus reintentos, el paciente pagó y el turno figura sin pagar | Antes de vencer un cobro, el cron consulta a MP por su referencia | M | Código |
| X-5 | Sin cuota de almacenamiento por consultorio ni antivirus | MEDIA | No hay cuota ni escaneo en `lib/files.ts` ni en `lib/storage-internal.ts`; sí hay tope por archivo de 25 MB y 60 subidas cada 10 min por usuario (`SECURITY.md:306-308`) [V][D] | Un consultorio en prueba gratis sube gigas. Un archivo infectado se guarda y otro profesional lo baja | Cuota por plan aplicada al confirmar la subida. Antivirus: no por ahora (lista de tipos y bytes mágicos ya cubren lo ejecutable); revisar si un cliente lo pide | M | Código |
| X-6 | Sin manejo de rebotes ni quejas de mail | MEDIA | No hay webhook de Resend en `app/api/webhooks/` [V] | Con alta abierta entran casillas falsas; los rebotes bajan la reputación del dominio y los mails de turnos empiezan a caer en spam | Webhook de Resend que marque la casilla como rebotada y deje de mandarle | M | Código |
| X-7 | Sin protección contra bots en el borde | MEDIA | No hay captcha ni reglas de firewall (D-GA-9 lo difiere) [D] | Todo el tráfico abusivo llega a las funciones y se paga | Reglas de límite del firewall de Vercel sobre `/signup`, `/api/auth/*` y el turnero. Captcha solo si hay abuso | S | Consola |

---

## 3. Backlog priorizado

Regla de costo: **cada workflow ≤ 10 agentes**, con aviso de cantidad y costo antes de lanzar. Las sesiones de una misma
ola no comparten archivos. Las severidades «BLOQUEA» van todas en ENT-1 salvo las legales (carril del abogado) y S-2
(tanda propia).

### ENT-1 «cimientos» — antes de probar cobros reales y de abrir el alta

**W0 · Consola (Martin, puede empezar ya).** El detalle está en el §4.

**W1 · Código, en paralelo (7 sesiones, archivos disjuntos)**

| Sesión | Archivos (dueño único) | Cierra |
|---|---|---|
| **ENT-ENV** | `lib/env.ts` y sus tests | Staging exige lo de Production + `PROD_SUPABASE_REF`; `live` se lee `off` en staging; `SENTRY_DSN`, Upstash y `DATABASE_URL_SERVICE` obligatorias; `SIGNUP_MODE` con default `assisted` (O-1, X-1, S-10) |
| **ENT-BUILD** | `scripts/vercel-build.mjs`, `vercel.json`, `.github/workflows/cron-hourly.yml` (se retira) | Migrar en `staging` con chequeo del ref; crons nativos, el horario incluido; `maxDuration` de Pro (O-4, P-6) |
| **ENT-CI** | `.github/workflows/ci.yml`, `.github/dependabot.yml` (nuevo), `docker-compose.yml` | Node 22, E2E bloqueante, lint, permisos mínimos, acciones por hash, gitleaks, Postgres 17 (B-3, B-4, B-5, S-6, D-8) |
| **ENT-MAIL** | `lib/email/transport.ts` | Mails reales en staging solo a destinatarios permitidos (plan §7.1) |
| **ENT-RL** | `lib/rate-limit.ts`, `app/api/webhooks/mercadopago/route.ts` | Alerta del fallback; firma antes del límite en el webhook (X-1, X-3) |
| **ENT-SIGNUP** | `lib/auth.ts`, `lib/onboarding.ts` | Tope global diario de altas contra la base (X-2) |
| **ENT-BKP** | `scripts/backup-nightly.ts` (nuevo), `.github/workflows/backup.yml` (nuevo), `package.json` (solo `db:prod:backup`), `.docs/DR-RUNBOOK.md` (nuevo) | Volcado nocturno cifrado fuera de Supabase con chequeo de tamaño, sincronización de buckets, runbook de restauración (D-1, D-3, D-4) |
| **ENT-OBS** | `lib/cron-jobs-internal.ts`, `lib/observability-config.ts` | Latido por cron; un cron por etapa pesada (O-3, O-5) |

Son 8 sesiones + 1 revisor del diff + 1 integrador = **10 agentes**, justo en el tope. Si se prefiere holgura, ENT-OBS
pasa a W2.

**W2 · Serial**

1. **Simulacro de restauración en staging** con la copia de la noche anterior: se mide el tiempo y se anota (D-3).
2. **Cambio de roles de la base** en staging y después en prod, con el runbook existente (S-1, P-1).
3. Docs: ADR-060 (entornos y staging), `DEPLOYMENT.md`, `EXTERNAL-CONFIG.md`, AUDIT «Ronda ENT».

**Tanda aparte, entre ENT-1 y abrir el alta · «NX»: Next 16 + React 19 (S-2).** Planning propio. Orden sugerido:
inventario de APIs que cambian (`cookies()` y `headers()` pasan a ser asíncronas, `instrumentationHook`,
`serverComponentsExternalPackages`, cambios de cache) → actualización con los codemods oficiales en una rama → gate
completo → una semana en staging → prod. BIL puede desarrollarse en paralelo sobre Next 14 en staging; **lo que no
conviene es poner `SIGNUP_MODE=open` en prod antes de NX**.

**Carril legal (en paralelo, no es código):** L-1, L-3 y L-4 con el abogado y el contador; después push A y push B.

### ENT-2 «endurecimiento» — antes del gate GA-Z

| Sesión | Archivos principales | Cierra |
|---|---|---|
| **ENT-CSP** (después de NX) | `middleware.ts`, `next.config.mjs`, `app/layout.tsx` | Nonce por request y CSP aplicada en toda la app (S-5) |
| **ENT-2FA** | `lib/session.ts`, `lib/two-factor-logic.ts`, `app/cuenta/seguridad/` | 2FA obligatoria para Titular y Co-titular con gracia (S-4) |
| **ENT-ACC** | `lib/auth.ts`, `components/auth/`, `lib/validation.ts` | Cambio de contraseña y de email logueado; política de contraseñas (S-7) |
| **ENT-OFFB** | `lib/platform-tenants*.ts`, `lib/tenant-offboarding-internal.ts` (nuevo), `app/api/consultorio/export/route.ts` | Baja con retención y export completo con archivos (D-5, D-6). Puede pedir una migración: encabeza su ola sola |
| **ENT-QUOTA** | `lib/files.ts`, `lib/files-upload-logic.ts`, `lib/plan-catalog.ts` | Cuota por plan y tablero de uso (X-5, L-7) |
| **ENT-RECON** | `lib/mp-connect/cron-internal.ts` | Conciliación de cobros de pacientes (X-4) |
| **ENT-BOUNCE** | `app/api/webhooks/resend/route.ts` (nuevo), `lib/email/log.ts` | Rebotes y quejas (X-6) |
| **ENT-CACHE** | `lib/clinic-site-internal.ts`, `lib/directory-internal.ts` | Cache por consultorio (P-3) |
| **ENT-REDACT** | `lib/redact.ts`, `public/.well-known/security.txt` (nuevo) | S-8, S-11 |
| **ENT-LOAD** | `tests/load/` (nuevo) | Prueba de carga en staging (P-4, P-2) |
| **ENT-IR** (docs) | `.docs/INCIDENTES-RUNBOOK.md` (nuevo) | O-6, O-9 |

Son 11: se parte en dos olas (6 + 5) para respetar el tope de agentes. Después, la tanda **«PLAT»** (B-6: Prisma 7,
ESLint 9, Node 24), con fecha límite en abril de 2027.

---

## 4. Tareas de consola para Martin, en orden

Cada paso dice qué destraba. Los pasos 1 a 6 no dependen de ningún código nuevo.

1. **Gestor de contraseñas y 2FA en todas las consolas** (Vercel, Supabase, GitHub, Resend, Mercado Pago, registrador
   del dominio), y un **segundo dueño de confianza** en cada una. *Destraba:* O-7. Va primero porque todo lo que sigue
   crea secretos nuevos.
2. **`PLATFORM_MFA_ENFORCEMENT=enforce`** en Vercel › Production y borrar `SUPERADMIN_2FA_BYPASS` si está cargada →
   redeploy. Antes, confirmar que el TOTP del superadmin está enrolado. *Destraba:* S-3.
3. **Vercel Pro.** Después: Domains › `kinesoft.vercel.app` › Redirect a `www.consultorio-online.com` (308).
   *Destraba:* B-8, B-7, crons a toda hora (O-4), funciones de hasta 300 s (O-5, P-6), dominio comodín para las sedes.
4. **Supabase Pro** en el proyecto de producción. Verificar en Database › Backups que aparecen las copias diarias.
   Subir el tamaño a **Small**. En Auth: prender la protección de contraseñas filtradas y revisar el largo mínimo.
   *Destraba:* D-1 (parte), P-2, S-7 (parte).
5. **Sentry:** crear el proyecto, cargar `SENTRY_DSN`, `SENTRY_AUTH_TOKEN`, `SENTRY_ORG` y `SENTRY_PROJECT` en Vercel
   (Production y Preview), redeploy. Crear las tres alertas de O-1. *Destraba:* O-1 y que la CSP Report-Only empiece a
   juntar datos (S-5).
6. **Monitor externo:** un monitor cada 3 min sobre `https://www.consultorio-online.com/api/health` con aviso al
   celular, y la página de estado. *Destraba:* O-2. Cuando esté ENT-OBS, se suman los latidos de los crons.
7. **GitHub:** protección de `main` (PR obligatorio + checks requeridos), alertas de Dependabot y escaneo de secretos
   con bloqueo de push. Si el repo es privado en una cuenta gratuita, esto pide un plan pago. *Destraba:* B-2, S-6.
8. **Segundo proyecto de Supabase para staging** (misma región): los cinco buckets privados con sus límites, la
   configuración de Auth copiada de prod, `prisma/roles.supabase.sql` corrido con psql. *Destraba:* B-1.
9. **Rama `staging` en Vercel** con dominio fijo y su propio juego de variables: base y Supabase de staging,
   `PROD_SUPABASE_REF` (el mismo valor en los tres ámbitos), `SECRET_BOX_KEYS` **distintas** de las de prod,
   `CRON_SECRET` propio. *Destraba:* B-1 y el guard de Preview.
10. **Upstash:** dos bases en São Paulo (prod y staging); cargar `UPSTASH_REDIS_REST_URL` y `_TOKEN` en cada ámbito.
    **Recién después de que esté mergeada ENT-RL** (si no, X-3 empieza a frenar a Mercado Pago). *Destraba:* X-1.
11. **App de Mercado Pago de staging** con usuarios de prueba, y la cuenta sandbox de Talo (plan §7.1). *Destraba:* BIL
    y TRF.
12. **Almacenamiento externo para las copias** (un bucket en otro proveedor) y su clave de cifrado en el gestor de
    contraseñas; los secretos del job en GitHub. *Destraba:* ENT-BKP (D-1, D-4).
13. **Simulacro de restauración** en staging siguiendo el runbook de ENT-BKP. *Destraba:* D-3.
14. **Cambio de roles de la base** (`DEPLOYMENT.md` «Setup de prod §1», pasos 1 a 7): staging primero, prod después, en
    horario tranquilo. *Destraba:* S-1 y P-1.
15. **PITR de 7 días** en producción, antes de `SIGNUP_MODE=open`. *Destraba:* D-2.
16. **Sacar del repo los dos archivos de pacientes** de `.docs/` y dejar los `.dump` de `~/kinesoft-backups` con
    `chmod 600`, borrando los de 0 bytes. *Destraba:* S-9.
17. **Reglas de firewall de Vercel** sobre `/signup`, `/api/auth/*` y el turnero. *Destraba:* X-7.
18. **Legales:** los cinco datos de `LEGAL_ENTITY`, el informe al abogado y el circuito de comprobantes con el contador.
    *Destraba:* L-1 a L-4.

---

## 5. Costos mensuales estimados

En dólares, sin impuestos. **Dato** = leído hoy en la página del proveedor o en una fuente que la cita. **Estimación**
= cálculo propio o precio de memoria: confirmarlo al contratar.

| Servicio | Plan recomendado | USD/mes | Dato o estimación |
|---|---|---|---|
| Vercel | Pro, 1 asiento, con USD 20 de crédito de uso incluido | 20 | Dato [W8] |
| Supabase (organización) | Pro | 25 | Dato [W5] |
| Supabase · prod | Tamaño Small (USD 15, menos los USD 10 de crédito incluidos) | 5 | Dato [W5] |
| Supabase · staging | Tamaño Micro, segundo proyecto | 10 | Dato del precio [W5]; estimación de que el crédito cubre un solo proyecto |
| Supabase · PITR 7 días (solo prod) | Add-on | 100 | Dato [W5]. A confirmar si exige un tamaño mínimo |
| Upstash Redis | Pago por uso, dos bases | 0-5 | Dato del precio (USD 0,20 cada 100.000 comandos; 500.000 gratis por mes) [W9]; estimación del uso |
| Sentry | Developer (gratis, 1 usuario, 5.000 errores) hasta sumar una segunda persona; después Team | 0 → 26-29 | Dato [W9] |
| Monitor y página de estado | Plan gratuito (10 monitores y latidos, 1 página de estado) | 0 | Dato [W9] |
| Resend | Pro (50.000 mails) | 20 | Dato [W9]. El gratuito tiene tope de 100 mails por día |
| GitHub | Plan pago si el repo es privado en cuenta personal | ~4 | Estimación |
| Almacenamiento externo de copias | Unos pocos GB | ~1 | Estimación |
| **Total sin PITR** | | **≈ 85-90** | |
| **Total con PITR** | | **≈ 185-190** | |

Notas:

- El uso de Vercel por encima del crédito (funciones, transferencia) se factura aparte. Con el volumen actual no
  debería superarlo [I].
- Supabase Pro trae tope de gasto prendido por defecto; PITR y el tamaño de cómputo se facturan igual [W5].
- Con el plan Individual a ARS 29.900, la infra sin PITR se paga con 4 o 5 consultorios y con PITR con 8 o 9, según el
  tipo de cambio [I].

---

## 6. Lo que no se pudo verificar (preguntas de sí o no)

**Base y copias**

1. ¿`DATABASE_URL_SERVICE` está cargada hoy en Vercel › Production? (Plataforma › Sistema › «Base de datos» lo dice.)
2. ¿El proyecto de Supabase de prod ya está en plan Pro?
3. ¿En Supabase › Database › Backups aparecen copias diarias?
4. ¿PITR está prendido?
5. El 2 de noviembre, antes de aplicar M20 y M21, ¿quedó una copia válida en otro lado? (La de esa fecha en
   `~/kinesoft-backups` pesa 0 bytes.)
6. ¿Prod corre Postgres 17?
7. ¿Los cinco buckets figuran como privados en la consola?

**Vercel y GitHub**

8. ¿El proyecto de Vercel sigue en Hobby?
9. ¿`PROD_SUPABASE_REF` está cargada en el ámbito Preview? (Sin ella, el guard contra la base de prod está apagado.)
10. ¿Las variables de base del ámbito Preview apuntan a producción?
11. ¿`kinesoft.vercel.app` ya redirige a `www`?
12. ¿`main` tiene alguna regla de protección?
13. ¿El repo es privado y la cuenta de GitHub es gratuita?
14. ¿Están cargados `CRON_SECRET` y `CRON_HOURLY_URL` en GitHub Actions? (Si no, el aviso del mismo día al paciente no
    está saliendo.)

**Acceso y sesión**

15. ¿`SUPERADMIN_2FA_BYPASS` está cargada hoy en Production?
16. ¿El superadmin tiene el TOTP enrolado?
17. ¿Hay más de un superadmin?
18. ¿Supabase Auth tiene «Confirm email» prendido y la protección de contraseñas filtradas?
19. ¿Tenés 2FA en Vercel, Supabase, GitHub, Resend, Mercado Pago y el registrador del dominio?
20. ¿Alguien más tiene acceso de dueño a alguna de esas consolas?

**Mails y pagos**

21. ¿Resend está en el plan gratuito (tope de 100 mails por día)?
22. ¿El dominio de envío tiene SPF, DKIM y DMARC verificados?
23. ¿El webhook de Mercado Pago se probó alguna vez contra Mercado Pago real (no el simulador)?

**Legal**

24. ¿La base está inscripta en la AAIP?
25. ¿Ya está definido con qué CUIT y qué tipo de comprobante se factura la suscripción?
26. ¿TMP firmó o aceptó algo además de los Términos de la app?

**Lo que quedó sin auditar a fondo** (no entró en el tiempo de la sesión; conviene un lote aparte dentro de ENT-2):
consultas sin índice por consultorio y N+1 fuera de lo que ya midió `PERF.md`; los avisos abiertos de `AUDIT.md`
(882 KB) uno por uno; la configuración de Realtime en Supabase; y el contenido exacto de los avisos de seguridad de
Next de 2026 contra el código (qué rutas quedan expuestas hasta NX).

---

## 7. Qué cambia respecto de las hipótesis

| Hipótesis | Resultado |
|---|---|
| Prod con BYPASSRLS | **Confirmada.** Se suma que el canal de servicio, sin su variable, usa la conexión directa del dueño (P-1) |
| CSP solo Report-Only en el resto | **Confirmada y ampliada:** sin `SENTRY_DSN` los reportes no van a ningún lado, y la CSP «aplicada» de Plataforma y TV todavía permite scripts en línea (S-5) |
| Sin escaneo de dependencias ni secretos | **Confirmada** (S-6) |
| Rate limit en memoria | **Confirmada y ampliada:** con Upstash, cualquier falla vuelve a memoria (X-1), y el límite del webhook de MP se vuelve un problema el día que Upstash se prenda (X-3) |
| Backup a la laptop | **Peor de lo previsto:** 4 de 8 copias pesan 0 bytes (D-1). A favor: el disco está cifrado y el precheck ya detecta el `pg_dump` viejo |
| PITR, simulacro, buckets, baja | **Confirmadas.** La baja además contradice un texto legal publicado (D-5) |
| Sentry sin DSN y sin SDK de cliente | DSN: **confirmada**. SDK de cliente: **no es una brecha**, es una decisión con reemplazo (`/api/client-errors`) |
| Crons en Hobby + workflow horario | **Confirmada.** Los secretos del workflow figuran pendientes (O-4) y el cron único no escala (O-5) |
| Sin APM, sin prueba de carga, conexiones sin dimensionar | **Confirmadas.** Nuevo: dos caches globales con todos los consultorios (P-3) |
| `LEGAL_ENTITY`, AAIP, comprobantes, SLA | **Confirmadas** |
| Sin acuerdo de tratamiento de datos | **Corregida:** existe como sección de los Términos. Lo que falta son las cláusulas con proveedores del exterior y el procedimiento de incidentes |
| CI en Node 20, E2E no bloqueante, `main` sin protección, sin staging, `kinesoft.vercel.app` | **Confirmadas.** Se suman: sin lint en CI, acciones sin fijar, Postgres 16 contra 17 |
| Next 14: «confirmar soporte» | **Sube a bloqueante:** está fuera de soporte desde oct-2025 según la política oficial, con avisos de 2026 sin parche (S-2). También vencen Prisma 5, ESLint 8 y, en abril, Node 22 (B-6) |
| Alta abierta y abuso | **Mejor de lo previsto en el diseño** (verificación, sin oráculo, un consultorio por cuenta). Falta el tope global (X-2) y `SIGNUP_MODE` abre por defecto (S-10) |
| Sesión y autenticación | Cookies y cierre global, bien. **Nuevo:** 2FA opcional para todos, superadmin sin `enforce` (S-3, S-4), sin cambio de contraseña ni de email logueado (S-7) |
| Límites por plan, titularidad, baja de la suscripción | **Fortaleza confirmada.** Falta medición de uso (L-7) |
| No estaba | Datos reales de pacientes en la carpeta del repo (S-9); dependencia de una sola persona (O-7); sin manejo de rebotes (X-6); sin cuota de almacenamiento (X-5) |

---

## 8. Fuentes web (consultadas el 19-nov-2026)

- **[W1]** Política de soporte de Next.js — <https://nextjs.org/support-policy> (16.x activa; 15.x en mantenimiento con
  parches hasta el 31-ene-2027; 14.x sin soporte).
- **[W2]** Resumen de CVE-2026-23864 (Vercel) — <https://vercel.com/changelog/summary-of-cve-2026-23864>; tabla de
  versiones de Netlify, que lista 14.x como fin de vida y sin parche —
  <https://www.netlify.com/changelog/2026-01-26-react-nextjs-dos-vulnerability/>.
- **[W3]** Hilo de la comunidad de Vercel sobre ese aviso en Next 14 —
  <https://community.vercel.com/t/is-there-a-fix-available-for-cve-2026-23864-in-nextjs-v14/32932>.
- **[W4]** Avisos de seguridad de Next de mayo y julio de 2026 —
  <https://vercel.com/changelog/next-js-may-2026-security-release>,
  <https://nextjs.org/blog/july-2026-security-release>,
  <https://www.netlify.com/changelog/2026-07-21-nextjs-security-vulnerabilities/>.
- **[W5]** Precios y límites de Supabase — <https://supabase.com/pricing.md>.
- **[W6]** Estado de versiones de Prisma — <https://www.prisma.io/docs/orm/release-status>.
- **[W7]** Fin de vida de Node.js 22 (30-abr-2027) — <https://endoflife.ai/nodejs/22>.
- **[W8]** Plan Pro y crons de Vercel — <https://vercel.com/docs/plans/pro-plan>,
  <https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing>, <https://vercel.com/docs/plans/hobby>.
- **[W9]** Precios de Upstash, Sentry, Better Stack y Resend — <https://upstash.com/pricing/redis>,
  <https://sentry.io/pricing/>, <https://betterstack.com/pricing>, <https://resend.com/pricing>.

**Cautela sobre [W2] a [W4] y [W6]:** el estado «sin soporte» de Next 14 sale de la página oficial. Qué avisos puntuales
afectan a 14.2.35 sale de tablas de terceros y de rangos de versiones, no de un análisis contra este código: hay que
confirmarlo en el planning de NX. La fecha de fin de parches de Prisma 6 sale de un resumen de búsqueda de la
documentación oficial, no de la página leída entera; para Prisma 5 no hay una fecha publicada.
