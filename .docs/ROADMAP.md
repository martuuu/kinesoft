# KineSoft — Roadmap

> **Qué es este documento.** El camino completo de KineSoft dividido en **sesiones** ejecutables.
> Cada sesión es un tema acotado con ownership de archivos disjunto, pensada para dejar 2-3 agentes
> trabajando en paralelo mientras el dueño hace QA. Se apoya en la auditoría ([AUDIT.md](AUDIT.md)),
> la configuración externa ([EXTERNAL-CONFIG.md](EXTERNAL-CONFIG.md)) y el estándar de testing
> ([TESTING.md](TESTING.md)), siguiendo el proceso E3-E5 del
> [ENGINEERING-MANUAL.md](ENGINEERING-MANUAL.md).
>
> **Las 3 etapas de producto:**
> 1. **Etapa 1 — MVP pre-producción.** Cerrar bugs QA de agenda + hardening crítico. Cliente único.
> 2. **Etapa 2 — Producción SaaS.** Multi-profesional completo, billing SaaS, RLS real, tests,
>    portal v2, adjuntos + timeline de HC, soporte/owner panel. Vendible a consultorios.
> 3. **Etapa 3 — Productiva final.** Guía de diagnóstico completa, planes, IA local, módulo
>    contable, features Pro.

## ⭐ Plan vigente (19-nov): **§38 «GA» en la rama `refactor-landing-social-manual`** (cara pública, marca, ayuda, cobros y nivel enterprise; corridas 1-7 ✅ sin push, la 6 con M41/M42/M42b solo en local y la 7 (SET) sin migración nueva; **tanda pre-push WA2 ✅ el 25-nov** con M42c/M42d solo en local; el push único M36 → M42d salió el 29-nov; sigue M42e del hotfix post-deploy, Meta, los diferidos de SIT y la corrida 8, fila 25) · **CF6 + CF6d ✅ en prod desde el 29-nov** (§36 y §37: CF6a → CF6b → CF6c → CF6d, M36 → M40, dentro del push único M36 → M42d; legales con el abogado: push A y B) · ✅ en prod todo hasta CZ (push único del 16-nov) · historia: §22.13 (T3 en §23, T4 en §24, T5 en §25, T6/T7 en §26) + PV (§27) + CF (§28) + CF2 (§29) + CF3 (§30, con CF3b) + CF4 (§31) + CF5 (§32) + MB2+PP (§33) + F2 (12-nov) + Bloque C (§34) + CZ (§35)

> **Manda sobre §20 y §21 donde choque.** Feedback del 17-oct del cliente principal (turnero que no dejaba terminar,
> agenda que nunca entraba en vivo, «Llegó», 2FA, ventana de 5 días, cobro de turnos por profesional, video en la TV).
> Detalle en §21-§31 del plan (`~/.claude/plans/necesito-que-asumas-el-piped-engelbart.md`), §34-§37 en
> `…-prancy-rossum.md` y §38 («GA») en `…-nifty-flask.md`; hallazgos en [AUDIT.md](AUDIT.md), una «Ronda» por tanda.
> Metodología: tandas de 4-8 sesiones, commit por sesión, suite + revisores + relevamiento de hallazgos y decisiones al
> cerrar cada tanda. Nunca push ni nada contra prod.

| # | Tanda | Qué incluye | Migración | Estado |
|---|---|---|---|---|
| 1 | **A** | HF-1a/1b realtime (secreto recortado, huella y prueba en Sistema, agenda en vivo en **todos los planes**, diagnóstico y polling con driver off) · HF-2a/2c «Llegó» en el drawer + latido · HF-3 2FA del superadmin en pausa · TP-0 turnero sin cobro · TP-1 ventana de 5 días hábiles | — | ✅ en prod (`59ca0a7`..`4e504ee`, desde el reset del 29/30-oct). QA en [QA «Tanda A»](QA.md) |
| 2 | **B** | OPS-1 (Resend, pooler, guard de Preview, guard de marca) · AS-0 (bug del modal, campana, Recepción) · WA-0 (`wa.me` al celular) · «Mantenerme conectado» · pulido mobile (AS-3a..d) · E2E Playwright (OPS-6) | — | ✅ en prod (`7e71aa7`..`b1272b8`, [AUDIT Ronda 31](AUDIT.md)); el logo y el renombre (OPS-4) entraron en PV (BR) |
| 3 | **T3** | AS (§23): cobros con medio de pago, `tenant.sensitive`, Secretaria edita contacto y cobertura y da de alta pacientes, tope «N turnos cada X min», filas de 15', Ocupación, módulos y precio por consultorio desde Plataforma, bundle de `/agenda` | **M12** `agenda_secretaria_config` | ✅ en prod desde el reset del 29/30-oct. Hallazgos en [AUDIT «Ronda T3»](AUDIT.md), QA en [QA «T3»](QA.md) |
| 4 | **T4** | FC fichas clínicas (§24): texto con formato, CIE-11 + propios, PDF/Word con membrete, compartir con el paciente, importar Word, archivos de 25 MB. Antes, T3-Y | **M14** `fichas_clinicas` | ✅ en prod desde el reset (la CIE-11 es el paso D2 de [historico/RESET-PROD](historico/RESET-PROD.md)). [AUDIT «Ronda T4»](AUDIT.md), [QA «T4»](QA.md), ADR-025 |
| 5 | **T5** | TP (§25): el turnero cobra online con la cuenta de Mercado Pago **de cada profesional**, política OFF/OPTIONAL/REQUIRED, seña, links de pago, `/cobros`, reintegros, MP falso local (`npm run dev:mpfake`). Antes, T4-Y | **M18** `turnero_cobros_mp` | ✅ en prod desde el reset, **apagado** (`MP_CONNECT_MODE=off`); consola, sandbox S1-S11 y `live` en [EXTERNAL-CONFIG §0.12](EXTERNAL-CONFIG.md). [AUDIT «Ronda T5»](AUDIT.md), [QA «T5»](QA.md), ADR-026 |
| 6 | **T7** | TV (§26.4): `/tv` con código de vínculo, feed sin PHI, llamado en vivo, video de YouTube nocookie, kiosco; «Pantallas» en `/sala` | **M17** `reception_displays` | ✅ en prod desde el reset. ADR-028; falta probarla en una TV real (plan §31.9) |
| 7 | **T6** | WA (§26.5): WhatsApp Cloud API con simulador de Meta · MPS (§26.6): suscripción con Mercado Pago · INF (precheck de prod, `dev` seguro) · QA-P · PEND de T5 | **M15** `whatsapp_messaging`, **M16** `saas_mp_subscriptions` | ✅ en prod desde el reset, todo **apagado por flag** (`WHATSAPP_MODE`, `SAAS_BILLING_MODE` off). ADR-027 (MPS) y ADR-029 (WA); [AUDIT «Ronda T6/T7»](AUDIT.md) |
| 8 | **PV** | Antes de vender (§27, 27-oct): **TK** tickets (ADR-030) · **LG** `/terminos` y `/privacidad` · **IN** cierre por inactividad (ADR-031) · **BR** renombre a «Consultorio Online» · **HD-1..18** endurecimiento | **M19** `support_tickets` | ✅ commits `f9099b1`..`dcec562`; **en prod con el reset del 29/30-oct** ([historico/RESET-PROD](historico/RESET-PROD.md)) |
| 9 | **CF** | Feedback del primer cliente en prod (§28, 30-oct): un profesional **no atiende servicios distintos a la vez** salvo con su interruptor (ADR-032, lock `pday`) · pasos de la agenda y del turnero · anticipación del turnero · formulario del turnero · **realtime que nunca anduvo** (guard `check:actions`) · notificaciones · Secretaría sin módulos clínicos · EVA fuera · HC 24 h | **M20** `cf_agenda_rules` | ✅ **en prod desde el 02-nov** (`476bdf5` + push de `c288e5d`). Gate ZG (30-oct): unit 8197 · integración 3927 / 3876 · E2E 86. [AUDIT «Ronda CF»](AUDIT.md#ronda-cf), [QA «CF»](QA.md), ADR-032 |
| 10 | **CF2** | 2.ª ronda (§29, 02-nov): agenda «de quién es» · cobro visible en agenda, Recepción y `/sala` · **vista Mes** · anticipación del turnero **por profesional** · **avisos de turno online por mail y Web Push** (ADR-034) · «Mi agenda» · Pacientes para la Secretaria · **`/caja`** · **reparto de %** (ADR-033) | **M21** `cf2_profesional_caja` | ✅ **en prod desde el 02-nov** (`c288e5d`; `--post` 55 PASS). Gate ZG: unit 8780 · integración 4079 / 4024 · E2E 88. [AUDIT «Ronda CF2»](AUDIT.md#ronda-cf2), [QA «CF2»](QA.md), Web Push en [EXTERNAL-CONFIG §0.17](EXTERNAL-CONFIG.md#push-cf2) |
| 11 | **CF3** | 3.ª ronda (§30, 04-nov): **precio por profesional** (ADR-035) · el profesional **se configura solo** en «Mi agenda» · **link propio** del turnero · **compartir desde el perfil** · **sede digital** `/<slug>` (ADR-036) · **CF3b** (05-nov): marca TMP, servicios «Para todo el consultorio», **co-titular** y matrícula (ADR-037), **foto de la persona** (ADR-038) | **M22** `cf3_precios_sede`, **M23** `cf3_co_titular`, **M24** `cf3_practitioner_photo` | ✅ **en prod desde el 05-nov** (push de CF3 + CF3b; M22-M24 aplicadas). Gate CF3b: unit 9199 · integración 4343 / 4287 · E2E 93 · bundle `/agenda` 179/180 y `/pacientes/[id]` 178,4/180. [AUDIT «Ronda CF3»](AUDIT.md#ronda-cf3) y [«Ronda CF3b»](AUDIT.md#ronda-cf3b), [QA «CF3» y «CF3b»](QA.md), [EXTERNAL-CONFIG §0.18](EXTERNAL-CONFIG.md#sede-cf3) |
| 12 | **CF4** | Decisiones del 09-nov (plan §31): bug del guardado (cursor de «cargando» en todo botón deshabilitado) · riesgos medios M1-M4 y M6 (estado público solo de reservas online, `getPublicClinic` fuera de `"use server"`, servicios sin pisarse, `CRON_SECRET` obligatorio; **Upstash diferido por Martin**) · Mercado Pago listo: renovación del token serializada, **cobro obligatorio = pasarela de 15 min, sin pago no hay turno**, pago de turno cancelado · **avisos push por evento** configurables por persona (ADR-039) · «Profesional» en toda la app · Diagnóstico afuera · «Configuración» para todo miembro · herramientas para pasar prod a los roles con RLS · poda de docs y memoria | **M25** `cf4_version_servicios_avisos` | ✅ **en prod desde el 16-nov** (push único; commits `e91db22`..`d92736b`, M25). Gate ZG (10-nov) ✅: tsc app+scripts 0 · unit 9314/9314 en UTC y AR · guard:isolation · migrate status 53 al día · integración app 4434 ✓ / owner 4378 ✓ / **service (`kinesoft_service` no-superusuario) 4434 ✓, sin GRANTs faltantes** · perf sin regresiones (62 escenarios) · build seguro + `perf:bundle` ok (/agenda 179,1/180 · /pacientes/[id] 178,5/180 · turnero ≤107,2/135) · `check:actions` 445/445 · 0 `supabase.co` en `.next/static` · E2E 100/100. [AUDIT «Ronda CF4»](AUDIT.md#ronda-cf4), [QA «CF4»](QA.md), ADR-039 y nota de la pasarela en ARCHITECTURE |
| 13 | **CF5** | Decisiones del 10-nov (plan §32), en 3 tandas con su cierre cada una: **CF5a** = núcleo del guardado (`useSaveAction`: carga al instante, aviso al terminar, nunca «Algo salió mal»; separadores → links; Inicio con números reales para cada rol) + **Mercado Pago sin huecos** (pago tardío visible, **imputar un cobro a otro turno impago** del mismo paciente y profesional, exacto o parcial; **reintegrar** desde la app por el dueño de la cuenta; bloquear un horario **avisa y anula** las reservas que se están pagando; reintento sin cobro duplicado con **reintegro automático** del duplicado; aviso «Reconectá») · **CF5b** = el resto del guardado, área por área · **CF5c** = **vista Mes con «Turnos» y «Carga»** | **M26** `cf5_cobros_imputacion` (CF5a) | **CF5a ✅ en prod desde el 16-nov** (push único; commits `458c87c`..`bec01de` + fixers ZF1-ZF3 del cierre, M26). Gate ZG de CF5a ✅ (10-nov): unit 9583 · integración 4564/4508/4564 · E2E 107/107 · /agenda 179,4/180. **CF5b ✅** (`9f1d819`, `b2dd0cc`, `a607566`: guardado en todas las áreas con `useSaveAction` / `useLightSave` / `usePlatformSave`, ratchets y separadores en 0, la ficha recarga planes y saldos) y **CF5c ✅** (`d62fed2`, `ac336c3`, `8e4b497`, `57907c6`: Mes con «Turnos» y «Carga», ADR-041, enmienda D-CF2-7), sin migración, en prod desde el 16-nov; **gate ZG de CF5b/CF5c ✅ (10-nov): unit 9941 · integración 4582/4526/4582 · E2E 120/120 · /agenda 175,0/180**. [AUDIT «Ronda CF5»](AUDIT.md#ronda-cf5), [QA «CF5a», «CF5b» y «CF5c»](QA.md), ADR-040, ADR-041, enmienda C2 (1e) y «Núcleo del guardado» en ARCHITECTURE. Diseños en `wip-20/cf5-design-{ux,mon,mes}.md` |
| 14 | **MB2** | Mobile completo (plan §33a, 10/11-nov): **modo tablet por dispositivo** (cookie `ks_ui`, plugin de tier, ADR-042) para las PCs de recepción con monitor chico, con sugerencia y riel de 64 con «Más» · **barra inferior flotante** que se oculta al scrollear (fija/flotante en Apariencia) · agenda del celular en **una fila** de controles, Recepción en cards, Pacientes, perfil, «Nuevo turno» a pantalla completa · **ficha rápida** · **guía de instalación** de la PWA (API para PP) y logo del consultorio en el shell (ADR-045) · **«Agregar a mi calendario»** (Google y `.ics`, C-CAL) · R-MB-01..33 · targets < 44 de 767 a 329 | — | ✅ **en prod desde el 16-nov** (push único; `58ad790`/`00ae0d5` Ola 0 · `7fd8342` W1 · `737d9b9` W2 · `bb07cf6` W3 · `572d0dd` Z). Gate ZG ✅ (11-nov): unit 10 348 en UTC y AR · integración ~4 590 por rol en los 3 roles · /agenda 178,6/180 · E2E completo 230 en verde (114 `mb2-*`). [AUDIT «Ronda MB2+PP»](AUDIT.md#ronda-mb2-pp), [QA «MB2»](QA.md), ADR-042, ADR-045 y C-CAL en ARCHITECTURE |
| 15 | **PP** | Portal del paciente (plan §33b, 11/12-nov): **hub** `/portal` + **consultorio** `/portal/c/<slug>` con su marca · ingreso con **código por email** (6 a 8 dígitos), Google y Facebook, incorporación y **reclamo** de la ficha del turnero (ADR-043) · **cancelar** con reintegro automático, «Avisar que no puedo ir», **reprogramar** (también de plan), **pagar** turno y **plan** con asignación a los turnos y plata del plan en Caja y Reparto (ADR-044) · gestión del **invitado** por link · **PWA por consultorio**, push al paciente y aviso del mismo día (ADR-045) · ejercicios compartidos, domicilios y datos de facturación | **M27** `pp_portal_paciente`, **M28** `pp_cobro_plan` | ✅ **en prod desde el 16-nov** (push único; `9128c60` W0a · `87ac7f6` W0b · `9a9b4f4` W1 · `f3999be` W2 · `c418ff5` W3 · `7263315` W4 · `1072e46` W5 · `96ea521` Z + ZF4/DOC; M27 y M28). Gate ZG ✅ (12-nov): unit en UTC y AR · E2E del portal con código de 6 y de 8 · matriz C-PP5 en los 3 roles sin agujeros · portal ≤ 114,7/125. Sale con todo apagado (`PORTAL_AUTH_MODE=link`). [AUDIT «PP ✅»](AUDIT.md#pp-cierre), [QA «PP»](QA.md), [EXTERNAL-CONFIG §0.20](EXTERNAL-CONFIG.md#pp), ADR-043/044/045 |
| 16 | **F2** | Feedback del 12-nov: «Por cobrar» → **«Obra social»** (el copago del turno pasa a $ 0 y queda pendiente de la OS) y **«Cobrar al paciente $ X»** con lo que no cubra; en la agenda, Recepción, `/sala` y Facturación | — (la versión completa 4B entró con **BC3** en **M33**, fila 20) | ✅ **en prod desde el 16-nov** (`36aa612`, push único). [AUDIT «Ronda F2»](AUDIT.md#ronda-f2) (F2R-1/2 = borde conocido), [QA «F2»](QA.md), nota «F2» en ARCHITECTURE. **F1** (ejercicios con fotos, peso, descanso y link por WhatsApp) → Bloque C con **M31** (✅, fila 18) |
| 17 | **BC1** | Bloque C, tanda 1 (plan §34.4, 12/13-nov): **Importar pacientes** de drapp o cualquier planilla (CSV/XLSX, mapeo, vista previa con conflictos, obras sociales, «Consultorio común» o un profesional, confirmar por tramos, **deshacer 7 días** que archiva como «Import deshecho», reimportar reactiva, reporte sin PHI; ADR-047) · un paciente por **DNI normalizado** y **email/teléfono repetidos permitidos** · «Falta DNI», filtros e **«Asignar a…» en lote** · «Sexo» y otros contactos en la ficha · **Reportes** con 4 bloques, plata por rol, paridad con Caja y **Excel** armado en el server (ADR-049), en todas las verticales y planes | **M30** `bc_import_pacientes` | ✅ **en prod desde el 16-nov** (push único; `20938e4` W0 · `9b7125a` W1 · `38e7ff6` W2 · `05bd2d7` W3 · `13ab07b` W4 + Z; M30). Gate ZG ✅ (13-nov): unit 11.558 en UTC y AR · integración 416 archivos en los 3 roles · E2E 263/263 + 9 skip (OTP) · `/reportes` 140,4 · `/pacientes` 155 · `exceljs` fuera del navegador. [AUDIT «Ronda BC1»](AUDIT.md#ronda-bc1) (defaults decididos el 13-nov: 4 confirmados y la plata de archivados fuera de Reportes; meta de `/reportes` ≤ 141; «modificado» en el import; la migración de ZA-2 + REP-PERF-1 diferida al cierre del Bloque C), [QA «BC1»](QA.md), ADR-047 y ADR-049, [RUNBOOK «M30 en prod»](MIGRACIONES-RUNBOOK.md) |
| 18 | **F1** | Bloque C, feedback del 12-nov (`wip-20/bc-design-f1.md`, 13-nov): **fotos 4:5** de los ejercicios propios (hasta 10, recorte guiado en el celular y en la compu, epígrafe, reorden) · **galería** con buen movimiento, solo CSS, en la biblioteca, el portal y el link · **peso y descanso** en el compartido (con defaults del ejercicio) · **compartir de varias maneras**: portal, link corto público `/e/<code>` sin login ni PHI (copiar, WhatsApp, «Compartir…», imprimir, regenerar, desactivar) con vista previa en WhatsApp · **editar y archivar** ejercicios propios (REQ3 mínimo); ADR-051 | **M31** `bc_ejercicios` | ✅ **en prod desde el 16-nov** (push único; `6378c44` W0 · `e1be006` W1 · `829fbda` W2 · `1594162` W3/Z + ola DEC; M31, con el bucket `exercise-media`, [EXTERNAL-CONFIG §0.21](EXTERNAL-CONFIG.md#f1)). Gate ZG ✅ (13-nov): unit 11.724 en UTC y AR · integración 5.177 / 5.122 / 5.178 · E2E 276 + 9 skip (`ej-ejercicios` 14/14) · `/e/[code]` 103/120 · isla de la galería 2.038/2.048 B (2.060/2.112 desde DEC). [AUDIT «Ronda F1»](AUDIT.md#ronda-f1) (defaults D-EJ y decisiones del 13-nov: ZA-5 aplicado, EJ-MIG-H1 → M32), [QA «F1»](QA.md) y «DEC», ADR-051, [RUNBOOK «M31 en prod»](MIGRACIONES-RUNBOOK.md). **F1b parcial ✅ en DEC** (OG con foto, paleta en `/e/`, flechas); el resto de F1b, diferido |
| 19 | **BC2** | Bloque C, HC por registro (plan §34.5, decisiones 1 y 7-10 de Martin; `wip-20/bc-design-hcr.md`, 13/14-nov): **un paciente por consultorio**, `full` = **datos** (contacto, cobertura, turnos; también por un turno conmigo) y **la HC es de quien la escribe**: «Solo yo» por default, «Compartida con…» por ficha o archivo y **«Compartir mi historia clínica con…»** (lo cargado y lo que venga) · el **Titular no ve HC ajena** (solo el export completo) · «Mi diagnóstico» por autor · autor de cada archivo · **planes compartidos** («Seguir el plan con…») y **suplente que carga y responsable que confirma** · **custodia**: el Titular transfiere la HC de quien se fue (con 2FA, solo conteos; termina si vuelve a atender) · el turno autocompleta solo con el diagnóstico de su profesional; ADR-046 | **M32** `bc_hc_por_registro` | ✅ **en prod desde el 16-nov** (push único; `192146c` W0 · `55efc3a` W1 · `c6045c4` W2 · `1b701de` W3 + Z; M32). Gate ZG ✅ (14-nov): unit 11.961 en UTC y AR · integración 5.717 / 5.661 / 5.717 · `tests/perf` 65/65 · E2E 282 + 9 skip (`hcr-registro` 7/7 ×3) · `/agenda` 179,4/180 (ZG-5) · `check:actions` 518/532. [AUDIT «Ronda BC2»](AUDIT.md#ronda-bc2) (PA-1..14, D-HCR-1..8 y [decisiones pendientes](AUDIT.md#bc2-decisiones): 2FA del export completo, reserva pública por DNI, aviso de HC oculta, borrar `setPatientShares`…), [QA «HCR»](QA.md) con usuarios de TMP, ADR-046, [SECURITY §1.1](SECURITY.md), [RUNBOOK «M32 en prod»](MIGRACIONES-RUNBOOK.md) |
| 20 | **BC3** | Bloque C, cargos por ausencia (plan §34.2, decisiones 15-18, 29 y 31-34; `wip-20/bc-design-aus.md`, 14-nov): **rastro de cierre** que estampa la base (cuándo, quién y por qué camino se canceló o faltó) · **plazos y seña por profesional** con herencia del consultorio y un solo resolver · **multa** fija o en %, por ausente y/o tardía, versionada y apagada al nacer · **«¿Cobrar cargo por ausencia de $X?»** después de marcar, lo contesta quien marca (Secretaria incluida); perdonar y generar (30 días) solo el profesional o el Titular · **la mayor entre la seña y la multa** · link de **Mercado Pago** por mail y «Pagar» en el portal · chip **«Debe $X»** en Recepción y /sala · **portal tarde**: sin penalidad → WhatsApp, con penalidad → «Cancelar igual» con la pérdida armada; «Avisar que no puedo ir» solo en planes · aviso de la política del profesional en turnero, `/ok`, mail, portal y link · **Reportes+** (tardías, cargos, pendientes) · **4B de F2** (la OS paga distinto, diferencia tildada); ADR-048 | **M33** `bc_cargos_ausencia` | ✅ **en prod desde el 16-nov** (push único; `31e1275` W0 · `a4c109c` W1 · `61cd1c6` W2 · `1df2f1d` W3 · `73b8e7f` W4 + Z; M33). Gate ZG ✅ (14-nov): unit 12.231 en UTC y AR · integración 5.882 / 5.826 / 5.882 · `tests/perf` 65/65 · E2E 288 + 9 skip (`aus-*` 6/6) · `/agenda` 179,7/180 · `/reportes` 140,9/141 · `check:actions` 531/545 · `--post` local 136 PASS. [AUDIT «Ronda BC3»](AUDIT.md#ronda-bc3) (§H, D-AUS/D-4B y [decisiones pendientes](AUDIT.md#bc3-decisiones): excepción del creador al reactivar, Inicio del portal con el cargo, copago a mano previo…), [QA «BC3»](QA.md) con usuarios de TMP, ADR-048 (+ enmiendas de ADR-040/044 y nota en ADR-033), [RUNBOOK «M33 en prod»](MIGRACIONES-RUNBOOK.md) |
| 21 | **BC4** | Bloque C, Archivados (plan §34.8 y §34.9; `wip-20/bc-design-arc.md`, 14-nov): **en la app nada se borra en duro** · «Eliminar» → **«Archivar»** en turnos (cancela con `ARCHIVE` y avisa; restaurar lo deja cancelado), archivos (sin tocar el bucket; el compartido también), servicios en uso (con aviso de turnos futuros), obras sociales, diagnósticos propios, plantillas, ejercicios propios, excepciones, bloqueos y equipo · pestaña **«Archivados»** en Configuración con **«Restaurar»** por rol y por tipo (el Titular no ve archivos ajenos; soporte solo mira) y choques con copy · **únicos parciales de vivos** (DNI crudo, nombre de la OS, excepciones) · **«Eliminar mi cuenta»** del portal = baja inmediata, la restaura Plataforma · guard estático C-ARC6 · nada archivado se purga; ADR-050 | **M34** `bc_archivados`, **M35** `bc_archivados_unicos` | ✅ **en prod desde el 16-nov** (push único; `b1ca7f9` W0 · `3e7429e` W1 · `b0daf16` W2 · `211dc02` W3 · `85c1088` W4 + Z; M34 + M35). Gate ZG ✅ (14-nov): unit 12.402 en UTC y AR · integración 6.018 / 5.962 / 6.018 · `tests/perf` 70/70 · E2E 297 + 9 skip (`arc-archivados` 8/8) · `/agenda` 179,8/180 · `/reportes` 141,0/141 · `check:actions` 540 · `--post` local 144 PASS. [AUDIT «Ronda BC4»](AUDIT.md#ronda-bc4) (§A, §H, D-ARC y [decisiones](AUDIT.md#bc4-decisiones), resueltas el 15-nov en CZ), [QA «BC4»](QA.md) con usuarios de TMP, ADR-050 (+ enmiendas de C-IMP1, D-IMP-5, D-REP-3, D-HCR-7, G3 / D-PP-20), [RUNBOOK «M34+M35 en prod»](MIGRACIONES-RUNBOOK.md) |
| 22 | **CZ** | Cierre del Bloque C (plan §35, decisiones de Martin del 15-nov): **export completo con 2FA y código** («por seguridad clínica») · **soporte sin archivar miembros** · borradas `setPatientShares` / `getPatientShareList` · audit de descarga sin nombre y Actividad de la HC solo propia · **aviso de HC ajena** con acción · **«Pendiente de confirmar»** en la tarjeta del plan y en Seguimiento · «Con el paciente», «Compartida con…» que frena vacío, Archivos con `clinical.read` · **cargo pendiente en el Inicio del portal** · «El copago ya está cobrado.» en la pregunta de la multa · la pérdida del turno cancelado tras recargar · seña reintegrada por MP en la sección del cargo · WhatsApp con formato · «Por cobrar» de /sala con cargos · **servicio archivado solo para reprogramar** · `engines` `22.x` | **M33b** `bc_guardas_import_autor` (trigger del «Import deshecho» + índice; autor clínico inmutable) | ✅ **en prod desde el 16-nov** (push único; `e2644d2` Paso 0 · `19e8f37` W0 · `2a91254` W1 · `dc18dd3` Z · `f843f84` decisiones y [CZ-SA]; M33b, la última). Gate ZG ✅ (15-nov): unit 12.465 en UTC y AR · integración 6.071 / 6.017 / 6.073 · E2E 297 + 9 skip · `tests/perf` 70/70 · `--post` local 147 PASS · `check:actions` 539 · `/agenda` 179,8/180 · `/reportes` 141,1/141 (ZG-1, aceptado por Martin). [AUDIT «Ronda CZ»](AUDIT.md#ronda-cz) (decisiones del 15-nov, cierres y [lo que decide Martin](AUDIT.md#cz-decisiones)), [QA «CZ»](QA.md) (lo delicado del push), enmiendas de ADR-046/048/050, SECURITY §32, [RUNBOOK «Push único del Bloque C»](MIGRACIONES-RUNBOOK.md) |
| 23 | **CF6** | Plan §36 (17-nov), tres tandas: **CF6a** = guardas (M36), pendientes de CZ (ZA-1, CZ-MIG-H5, ZG-3/4), **ejercicios por profesional** (M37, ADR-053), «Restaurar miembro» en Plataforma, historial de la multa, cargos por profesional y Reportes en los planes · **CF6b** = **seña y multa propias del plan** (M38, ADR-052) · **CF6c** = **supresión a pedido del paciente** (M39, ADR-054) y legales listos para el abogado. El ítem 7 (inventario de configuraciones) fue aparte: lo hizo GA SET-0 (fila 25) | **M36** `cf6_guardas`, **M37** `cf6_ejercicios_autor`, **M38** `cf6_plan_sena_multa`, **M39** `cf6_supresion` | **CF6a ✅ en `develop`, sin push** (`24167af` Paso 0 · `45e9353` W0a · `13276e4` W0b · `4aaee8b` W1 · `dc6f07a` W2 · `d0317bd` W3 · `05884eb` W4 + Z; M36 y M37 solo en local). Gate ZG ✅ (17-nov): unit 12.599 en UTC y AR · integración 6.158 / 6.102 / 6.156 · E2E 303 + 9 skip (`[HCR-E2E5]` intermitente, ZG-4/ZG-5) · `tests/perf` 76 · `--post` local 152 PASS · `/agenda` 179,9/180 · `/biblioteca` 154,2. [AUDIT «Ronda CF6a»](AUDIT.md#ronda-cf6a), [QA «CF6a»](QA.md), ADR-053 y enmiendas de ADR-048/049/050. **CF6b ✅ en `develop`, sin push** (`44e5d84` W0 · `4431a10` W1 · `c306890` W2 · `0008c8e` W3 · `ea2264f` W4 + Z; M38 solo en local). Gate ZG ✅ (18-nov), a la primera: unit 12.738 en UTC y AR · integración 6.246 / 6.190 / 6.246 · E2E 310 + 9 skip, 0 ✗ · `tests/perf` 84 · `--post` local 164 PASS · `/agenda` 179,9/180. [AUDIT «Ronda CF6b»](AUDIT.md#ronda-cf6b) (con [lo que decide Martin](AUDIT.md#cf6b-decisiones)), [QA «CF6b»](QA.md), ADR-052 y enmiendas de ADR-044/048/049. **CF6c ✅ en `develop`, sin push** (`72a5095` W0 · `50f0261` W1 · `24550b2` W2 · `ccff31a` W3 · `c08682b` W4 + Z; M39 solo en local). Gate ZG ✅ (18-nov), **gate final de CF6 entero**: unit 12.908 en UTC y AR · integración 6.356 / 6.300 / service con 1 intermitente ajeno (`[PP-OTP6]`) · E2E 327 + 9 skip (`cf6-sup` 19/19 tras corregir un assert del gate) · `tests/perf` 84 · `--post` local 170 PASS · `/agenda` 179,9/180 · `/portal/incorporacion` 111,5/125. [AUDIT «Ronda CF6c»](AUDIT.md#ronda-cf6c) (con [lo que decide Martin](AUDIT.md#cf6c-decisiones)), [QA «CF6c»](QA.md), ADR-054, SECURITY §35, [LEGALES-ABOGADO.md](LEGALES-ABOGADO.md). Sigue con **CF6d** (fila 24) y el push único |
| 24 | **CF6d** | QA y feedback del cliente antes del push único (plan §37, 18-nov): **«Nota del consultorio»** (`Patient.officeNote`, ADR-055: interna, no clínica, la ve y edita el equipo que abre el perfil, el paciente nunca) · **import**: nota por fila, «No importar» visible por fila, pestaña **«Ya importados»** (no se importan de nuevo salvo «Completar vacíos»), barra que cuenta bien, «Aplicar a todas» en obras sociales · **«Mi perfil»** (la foto y la matrícula para todo el equipo, en los tres menús de cuenta) · **sede y turnero en el celular** (2 por fila, header compacto, stepper que no corta) · **alta del portal precargada** y sin el error de 1 segundo · las decisiones de Martin del 18-nov sobre CF6a/b/c (ZA-2 locks con repro, finalizar perdona la seña, ZA-3, ZB-2/4/12/18, SUP-ERASE-H3, LEG-UI-D2, harness de HCR) · guardas por rol y de huérfanos | **M40** `cf6d_nota_consultorio` | **✅ en `develop`, sin push** (`2cb370b` W0 · `ad054c4` W1 · `e40feae` W2 · `a53ef31` W3 · `2ef86cd` W4 · `6ec1d45` Z · `5f8f5db` recap; M40 solo en local, 68). Gate ZG ✅ (18-nov), **gate final de CF6 + CF6d**: unit 13.110 en UTC y AR · integración 6.431 / 6.374 / 6.431 (un falso rojo del matcher de `[CF6D-STG3]` en owner, arreglado en el test) · E2E 349 + 9 skip, 0 ✗, 0 flaky · `tests/perf` 84 · `--post` local 174 PASS · `/agenda` 179,9/180 · `/pacientes/[id]` 178,1/180. [AUDIT «Ronda CF6d»](AUDIT.md#ronda-cf6d) (con [lo que decide Martin](AUDIT.md#cf6d-decisiones) y el [recap de pendientes de CF6](AUDIT.md#cf6-recap)), [QA «CF6d»](QA.md), ADR-055, SECURITY §36. **Falta el push único (M36 → M40)** |
| 25 | **GA** | Plan §38 (19-nov, `~/.claude/plans/necesito-que-asumas-el-nifty-flask.md`), rama `refactor-landing-social-manual` creada desde `5f8f5db`: lo que rodea al producto para venderlo **autogestionado**. Etapas: **visual** (LAB dirección de arte y prototipos · WEB landing y páginas públicas · **LOAD** estado de carga con A4 y la barra de navegación · **TRX** transiciones · **SEO** a fondo · **GA4** medición del sitio público y del alta, con consentimiento · **OFE** oferta y descuento configurables · SIT sitio del consultorio en tres niveles y `/consultorios` · MKT kit de marca e Instagram en `brand-kit/`) → **orden y ayuda** (SET Configuración · AYU ayuda, FAQ y manual por rol) → **cobros** (ENT-1 cimientos y staging · BIL Mercado Pago real, alta autogestionada, anual y Sitio · TRF transferencias) → **salida** (ENT-2 · GA-Z). Decisiones de Martin del 19-nov: Individual $29.900 · Consultorio $79.900 · Clínica $139.900 (**el 29-nov: $23.400 · $78.900 · $136.900**, en M42d), anual −10 % y prueba de 14 días sin tarjeta (**el 21-nov: 15 % y 30 días**), sitio Base / Sitio $149.000 / Sitio PRO con la oferta lanzamiento, **Salas desde Consultorio**, todo diseño primero en prototipos. **Del 20-nov:** Sello C (D-GA-15 cerrada), patrones, landing B «Audaz», Sitio con dos Base y tres estilos, ayuda, planes con el precio equivalente en grande, LOAD aprobado, GA4 con consentimiento (D-GA-6 cerrada) | **M41** `ga_planes_oferta` (OFE), **M42** `ga_sitio_niveles` (SIT, con el permiso de `/consultorios`) y **M42b** `ga_sesiones_revocadas` (columna para SET): escritas y aplicadas **solo en local** (corrida 6). **M42c** `ga_wa2_whatsapp_v2` y **M42d** `ga_precios_lista_anual` (tanda WA2), en prod desde el 29-nov (M36 → M42d). **M42e** `hf_pasaporte` (hotfix post-deploy), solo en local. Reservadas: **M43** `ga_billing_anual_sitio` (BIL, con la columna de GA4), **M44** `ga_transfer_saas` y **M45** `ga_transfer_pacientes`; van después de M36 → M40 | **Corrida 1 (19-nov): prototipos + WEB-0, sin push** (`4c88899` tanda 1: LAB-1/2/3, SET-0, ENT-0, MKT-0 · `1ff0d31` WEB-0 A/C/E + ZF, AYU-0, BIL-0, TRF-0 · `0f567ec` SIT-0). WEB-0: cinco slugs reservados con `pre.WEB.reservedSlugs`, `brand-kit/` fuera del build, Salas desde Consultorio (D-GA-14) con `pre.WEB.dormantRooms`, `MATRIX_KEY` en el cache de precios. Gate: tsc 0 · unit 13.136 en UTC y 13.135 + 1 skip en AR · `guard:isolation` · integración del área en los dos roles · build aislado · `/agenda` 179,9/180. **Corrida 2 (`2292b8c`):** LAB-4 y landing v2, patrones, planes v2, diseño SIT-D y relevamiento LOAD-0. Elecciones y lo abierto en [AUDIT «Ronda GA»](AUDIT.md#ronda-ga) ([20-nov](AUDIT.md#ga-20nov), [decisiones](AUDIT.md#ga-decisiones)). **Corridas 3-5** (`208a4c8` · `663ca60` 4a · `db940a4` 4b · `1eafdf8` 5, más `dd532f3`..`4498305` WEB-HOME-R, WEB-PUL y SLUG-UX). **Corrida 6 ✅ (21-nov), OFE + SIT** (`b2fe601` W0 · `4f230bb` W1a · `af55aa1` W1b · `3d1b76f` W2a · `cc6045b` W2b · `ac2ae32` Z): oferta desde la base con historial y cron, editada en Plataforma › Precios (etapa «lista» al nacer M41; **M42d (WA2) la prende en «anual»**: 15 %, Sitio $ 149.000, prueba de 30 días en Individual y oferta hasta el 31-03-2027); sitio en niveles Base / «Precisa» / clásico, editor, pedido del Sitio, Plataforma › Sitios y `/consultorios`. ADR-056; [AUDIT «Ronda GA · corrida 6»](AUDIT.md#ronda-ga-c6), [QA «GA C6»](QA.md), tarea post-deploy en [EXTERNAL-CONFIG §0.22](EXTERNAL-CONFIG.md#ga-c6). **Corrida 7 ✅ (21-nov), SET + MKT-3, sin migración nueva** (`14727f1` SET-1 + MKT-3 · `b760182` SET-2 · `fff3a04` SET-3a · `43efb03` SET-3b · `5828c67` Z): Configuración en 8 secciones y 26 pestañas con barra nueva, alias de URLs viejas, hogar único, buscador «¿Dónde cambio…?», portal «Mi cuenta» / «Mis datos», cambio de contraseña y de email con sesión y corte de sesiones en el acto (M42b); 10 videos de MKT-3. ADR-061; [AUDIT «Ronda GA · corrida 7»](AUDIT.md#ronda-ga-c7) (con el [recap de decisiones de las corridas 6 y 7](AUDIT.md#ga-c67-recap)), [QA «GA C7»](QA.md), tareas antes del push en [EXTERNAL-CONFIG §0.23](EXTERNAL-CONFIG.md#ga-c7). **AYU diferido: lo hace Martin.** **Tanda WA2 ✅ (24/25-nov, plan §13), M42c + M42d** (`446ae0cb` W0 · `6c3177cc` W1a · `b97fd0e2` W1b · `379cc440` W2a · `d9b2a592` W2b · `a2ca1246` W3a · `ed6fc083` W3b · `37ee57fb` W4 · `b821e5ec` Z; más `7acbd6ce` MKT-4 de Martin): WhatsApp v2 (remitente por turno, «Mi WhatsApp» con coexistencia, cancelación, recordatorio único, respuesta propia, consentimiento por defecto, Plataforma por cuenta), teléfonos E.164 con `PhoneInput` en todas las superficies, modal «Nuevo turno» servicio → días → horas, precios de lista con etapa anual y prueba de 30 días (M42d), `/condiciones` con «Botón de arrepentimiento» y «Darme de baja», redes sin montos. ADR-062; [AUDIT «Ronda GA · WA2»](AUDIT.md#ronda-ga-wa2) (defaults y preguntas), [QA «GA WA2»](QA.md), [RUNBOOK «M42c/M42d en prod»](MIGRACIONES-RUNBOOK.md#m42cd), checklist de Meta en [EXTERNAL-CONFIG §0.13](EXTERNAL-CONFIG.md#whatsapp) y tareas en [§0.24](EXTERNAL-CONFIG.md#ga-wa2). **Salida a prod hecha el 29-nov (M36 → M42d)** (push único desde esta rama, con el alta abierta `SIGNUP_MODE=open`, `WHATSAPP_MODE=off` y `SAAS_BILLING_MODE=off`; guía en [RUNBOOK](MIGRACIONES-RUNBOOK.md#push-ga-26nov), tareas de Martin en [EXTERNAL-CONFIG «Salida a prod GA · 26-nov»](EXTERNAL-CONFIG.md#salida-ga-26nov) y QA en [QA «Salida a prod GA · 26-nov»](QA.md#salida-ga-26nov)). **Hotfix post-deploy 29/30-nov (sesiones `HF-*`, sin commit), con M42e `hf_pasaporte` pendiente en prod** (pasaporte opcional del paciente, turnero, mails al email tipeado, agenda, precios y sitio, nota recortada, «Eliminar» turno y paciente también para la Secretaría, X «No mostrar» un cancelado): [AUDIT «Ronda GA · hotfix post-deploy»](AUDIT.md#ronda-ga-hf), [QA «Hotfix post-deploy»](QA.md#hotfix-29nov), [RUNBOOK «M42e en prod»](MIGRACIONES-RUNBOOK.md#m42e). **Sigue:** M42e en prod y el deploy del hotfix, Meta, los diferidos de SIT (demos y estilos «Cálida» / «Editorial») y la corrida 8 (ENT-1 → BIL → TRF). Antes de pushear la rama: `--pre` con el bloque `WEB` ([RUNBOOK «GA · WEB-0»](MIGRACIONES-RUNBOOK.md#ga-web0)). [QA «Bloqueos por plan y ciclo de vida»](QA.md) |

- **Prod:** reseteada el 29/30-oct ([historico/RESET-PROD](historico/RESET-PROD.md), 47 migraciones hasta M19) y **viva
  con un cliente** desde ahí: no hay más reset. CF + CF2 entraron el 02-nov (M20 + M21), CF3 + CF3b el 05-nov (M22-M24)
  y CF4 → CZ el **16-nov**, en el push único (decisión 15 de Martin): M25 → M26 → M27 + M28 → M30 → M31 → M32 → M33 →
  M34 + M35 → M33b, con `--post` 147 PASS ([RUNBOOK «Push único del Bloque C»](MIGRACIONES-RUNBOOK.md), ✅ ejecutado).
  **63 migraciones en prod; en el repo, 73** (M36 y M37 de CF6a, M38 de CF6b, M39 de CF6c, M40 de CF6d, M41/M42/M42b de GA
  corrida 6 y M42c/M42d de GA WA2, aplicadas solo en el Docker local); `origin/main` = `f843f84`. M29 reservada. Lo próximo que migra es CF6 + CF6d: **M36 → M40**, en su push
  único (§36.5 y §37.5 del plan; [RUNBOOK «Push único de CF6»](MIGRACIONES-RUNBOOK.md#push-cf6)). En la rama de GA se suman
  **M41 → M42 → M42b** (corrida 6) y **M42c → M42d** (WA2), en el mismo push, antes del deploy; M43 → M45 siguen reservadas (fila 25).
- **Decisiones de Martin del 09-nov** (plan §31.1, filas 1-19, resumidas):
  - **Mercado Pago se prende pronto** (5): las 3 carreras que lo bloqueaban entraron en CF4. **Cobro obligatorio = sin
    pago no hay turno** (16): pasarela de 15 min, reintento mientras quede tiempo; la ficha del paciente se crea igual
    (17); quedan los 3 modos (18). Hasta prender MP, el turnero reserva sin cobrar (3).
  - **Upstash diferido** (2, enmienda E1): lo contrata Martin al final; `CRON_SECRET` sí es obligatorio. Suscripción a la
    plataforma 1-2 semanas más gratis (6). WhatsApp sigue diferido (4). Bloque D espera (11).
  - **Push** (7): VAPID de Martin + 4 eventos por persona (turno nuevo para vos, cancelado o movido, llegó tu paciente,
    paciente nuevo). Diagnóstico afuera para todos, el código queda (9). «Kinesiólogo» → «Profesional» en toda la app
    (14). Servicios por profesional ya existían: se mejoró cómo se llega (1).
  - **Mobile completo es urgente** (10) y **Bloque C es clave** (12): Importar pacientes y Reportes; también HC por
    registro, cargos por ausencia (pasa de D a C) y chat interno. Se compara contra drapp con los exports del cliente (13).
    MB2 y Bloque C, cada uno con su planning (15). **Portal del paciente completo y pulido: «no olvidemos»** (19).
  - Pantalla TV con Chromecast: respuesta en plan §31.9 (8).
- **Lo que sigue, en orden:**
  0. **CZ ✅ y push único ✅** (15/16-nov, fila 22): el Bloque C está en prod.
  1. **Lo que quedó del push** (lo hace Martin; [RUNBOOK «Push único del Bloque C»](MIGRACIONES-RUNBOOK.md) P5-P6): el
     humo de [QA «CZ»](QA.md) en prod · `CRON_SECRET` + `CRON_HOURLY_URL` en GitHub Actions · mensajes a TMP de después
     (lo que tienen que configurar), plazos y multa de TMP, QA con TMP y el **ensayo e import real** ([QA «BC1»](QA.md)) ·
     QA «MB2», «PP», «F2», «F1», «BC2», «BC3» y «BC4» en prod · `git push origin develop` (sigue en `2ac0635`).
  1b. **CF6 + CF6d ✅ en `develop`** (§36 y §37 del plan maestro; abajo): **CF6a ✅** (17-nov) · **CF6b ✅** · **CF6c ✅** ·
     **CF6d ✅** (18-nov; QA y feedback del cliente, M40). Las decisiones de CF6a/b/c las contestó Martin el 18-nov (se
     hicieron en CF6d); lo que queda abierto está en [«Lo que decide Martin» de CF6d](AUDIT.md#cf6d-decisiones) y en el
     [«Recap de pendientes (CF6a..CF6d)»](AUDIT.md#cf6-recap), insumo del recap final con Martin. Sigue, en orden:
     1. El **push único M36 → M40** (Z de CF6d y el recap ya commiteados: `6ec1d45` · `5f8f5db`), guiado por chat
        ([RUNBOOK «Push único de CF6»](MIGRACIONES-RUNBOOK.md#push-cf6)): antes, en consola, `PLATFORM_INBOX_EMAIL` en
        Production, el bucket `exercise-media` ampliado y `pg_dump` 17 en el `PATH`; `--pre`, mensaje a TMP (que no importen pacientes durante la
        ventana), ventana fuera del horario del turnero, backup, deploy, `--post`, push y el humo del §36.8 (1-18) y §37.7 (1-9).
     2. **Legales con el abogado:** Martin le manda [LEGALES-ABOGADO.md](LEGALES-ABOGADO.md) y da los datos de
        `LEGAL_ENTITY` (Anexo E); con el OK, **push A «publicación»** y el aviso de 15 días desde Plataforma › Legales;
        ≥ 15 días después del aviso completo, **push B «vigencia»** (sube `LEGAL_VERSION` y prende el borrado de fichas;
        ZA-1 aprobado el 18-nov y SUP-ERASE-H3 hecho en CF6d). Pasos en el [RUNBOOK](MIGRACIONES-RUNBOOK.md#legales-push-ab).
     3. ~~Ítem 7 de §35.8 (inventario de configuraciones)~~ ✅ hecho en GA SET-0
        (`plannings-claude/ga-set0-configuracion.md`; la reorganización es SET-1..3, fila 25).
     `/agenda` sigue en 179,9/180 y `/pacientes/[id]` en 178,1/180: lo que entre a su first load resta antes de sumar.
  1c. **GA (§38, fila 25), en la rama `refactor-landing-social-manual`:** corridas 1-7 y tanda WA2 ✅ (sin push; la 6 trae
     M41, M42 y M42b, WA2 trae M42c y M42d, solo en local; la 7 no suma migraciones). Martin eligió el 20-nov ([AUDIT](AUDIT.md#ga-20nov)). Orden del plan §38.9b (cada corrida
     ≤ 10 agentes):
     - **Corridas 3-6 ✅** (detalle y commits en la fila 25). La 6 hizo OFE (M41) y SIT (M42) con los recortes del 21-nov:
       un solo estilo «Precisa», sin demos ni vista previa con link; M42b va con ella.
     - **Corrida 7 ✅** (21-nov, `14727f1..5828c672`): SET (Configuración, corte de sesiones con M42b) · MKT-3 (videos).
       AYU diferido: lo hace Martin aparte. Antes del push, Martin corre `diagnose-auth` S20..S28 (EXTERNAL-CONFIG §0.23)
       y resuelve el [recap de decisiones de las corridas 6 y 7](AUDIT.md#ga-c67-recap).
     - **Tanda WA2 ✅** (24/25-nov, plan §13, `446ae0cb..b821e5ec`): WhatsApp v2, teléfonos E.164, modal «Nuevo turno»,
       precios (M42d), `/condiciones` y redes sin montos; M42c + M42d solo en local. Antes del push: el abogado (A19-A25),
       `WHATSAPP_MODE=off` y `SAAS_BILLING_MODE=off`; Martin resuelve los [defaults y preguntas de WA2](AUDIT.md#ga-wa2-defaults).
     - **Push único guiado** (M36 → M42d, [RUNBOOK](MIGRACIONES-RUNBOOK.md#m42cd)) y, **después del push, Meta** con el
       checklist de [EXTERNAL-CONFIG §0.13](EXTERNAL-CONFIG.md#whatsapp) hasta `WHATSAPP_MODE=live`.
     - **Después:** los diferidos de SIT (demos con link y estilos «Cálida» / «Editorial»).
     - **Corrida 8 en adelante:** ENT-1 → BIL (M43) → TRF (M44, M45) → ENT-2 → GA-Z; dependen de las consolas de Martin
       (staging, Mercado Pago, Talo). ENT-1 W0 (consolas) puede empezar ya: orden en
       [ENT-0 §4](plannings-claude/ga-ent0-auditoria.md).
     - En paralelo, de Martin: push de CF6, texto de analítica al abogado (versión 2), contador (D-GA-1), propiedad de
       GA4 y Search Console. Antes de pushear la rama, el `--pre` con el bloque `WEB`
       ([RUNBOOK «GA · WEB-0»](MIGRACIONES-RUNBOOK.md#ga-web0)).
  2. **Roles de base en prod** ([DEPLOYMENT «Setup de prod» §1](DEPLOYMENT.md)), en un horario tranquilo: `--roles` →
     `roles.supabase.sql` → `--roles` PASS → primero `DATABASE_URL_SERVICE`, después `DATABASE_URL`, verificando en
     Plataforma → Sistema → «Base de datos». La herramienta ya existe (OPS); falta el cambio en la consola. **Con GA va en
     ENT-1 W2: primero en staging, después en prod** (plan §38.7.1; paso 14 de ENT-0 §4).
  3. **Mercado Pago sandbox → live** ([EXTERNAL-CONFIG §0.12](EXTERNAL-CONFIG.md)): scope **`write`** en la app OAuth
     (un token emitido antes pide reconectar), `MP_CONNECT_MODE=sandbox` → `scripts/diagnose-mp-connect.ts` S1-S16 →
     `live` → cada profesional conecta «Mi Mercado Pago» → el Titular arma «Cobros online». Avisarle a TMP: con
     Obligatorio el paciente tiene 15 min para pagar. **Con GA, el sandbox real se prueba en staging (BIL-2) y el paso
     a `live` es BIL-4**, guiado.
  4. **Prender el portal con código** ([EXTERNAL-CONFIG §0.20](EXTERNAL-CONFIG.md#pp)): «Email OTP Length» = 8 y rate
     limit de «token verifications» (ZA-1 de PP) → Google y Meta → `diagnose-auth` S13-S19 → [QA «PP»](QA.md) en un
     iPhone real → `PORTAL_AUTH_MODE=otp` → TMP elige sus plazos y su modo de cobro de planes.
  4b. A pedido, el planning de **Atención a domicilio** (decisión 3 de MB2+PP).
  5. **Activaciones que quedan**, de a una: Sentry (2 semanas → CSP enforce) → Google OAuth → `SAAS_BILLING_MODE=manual`
     (cuando Martin quiera cobrar) → Meta / WhatsApp (diferido) → TV real (§31.9). **Upstash al final** (diferido por
     Martin): con las claves cargadas pasan a obligatorias. Antes de vender: `LEGAL_ENTITY` (`lib/legal.ts`, Anexo E de LEGALES-ABOGADO) y las
     consolas de marca ([EXTERNAL-CONFIG §0.16](EXTERNAL-CONFIG.md#marca-pv)). **Con GA:** Sentry, el monitor externo y
     Upstash entran en ENT-1 (Upstash recién después de ENT-RL, paso 10 de ENT-0 §4) y `SAAS_BILLING_MODE` `off → manual →
     mp` es BIL-4; el orden de consola lo da [ENT-0 §4](plannings-claude/ga-ent0-auditoria.md).
- **CF5 · decisiones de Martin (10-nov)** ([AUDIT «Ronda CF5»](AUDIT.md#ronda-cf5)): (37) un pago imputado en parte a un
  turno que después se cancela **se reintegra** («no va a venir»; sin M27) · (44) «Hoy hay N…» y KPIs sin planes **se
  mantienen** · (54) editores en línea con «Guardado ✓» donde corresponda, **se mantienen** · (59) sin subir
  `LEGAL_VERSION`, **se mantiene** · (76) invitado de una palabra tal cual en el Mes, **se deja** · **AFIP se difiere: no
  entra en el Bloque C** (sigue en D) · **chat interno, diferido** (es muy grande). Quedan con su default, sin respuesta
  explícita: (11) CF4 con M25 sola primero · (13) saldo de planes con la seña, avisar a TMP · (33) la imputación se ve en
  el comprobante, no en la fila del turno · (77) ratchet del Mes con 40 B de aire, sin subirlo · (D-CF5-MES11) Carga visible para todo el que ve el Mes. (78) Nombre de pila compuesto: **arreglado** el 10-nov
  («María José G.» en Sala, TV, avisos, Mes y mail; en la TV, la hora del turno si dos nombres cortos chocan).
- **PP · backlog** ([AUDIT «Bloque C (de PP)»](AUDIT.md#pp-bloque-c), filas `ppc`). Lo principal: todo a Node 22 (y
  que `test:e2e:otp` desaparezca); tests intermitentes bajo carga; Pagos del portal con lo cobrado a mano; `WITHDRAWN`
  en los pedidos de cambio (migración); M29 (reintegro parcial del plan); staff con 2FA en toda sesión
  (ZA-6); código muerto del portal.
- **F2 · backlog** ([AUDIT «Ronda F2»](AUDIT.md#ronda-f2)): F2R-5..9 (la 4B quedó hecha en BC3, M33).
- **DEC · decisiones de Martin del 13-nov** ([AUDIT «Ronda F1»](AUDIT.md#f1-dec) y [«Ronda BC1»](AUDIT.md#bc1-dec)), sin
  migración, en prod desde el 16-nov: ✅ la Secretaria no crea ejercicios (ZA-5) · ✅ meta de `/reportes` ≤ 141 ·
  ✅ «modificado» en todo lo visible del import · ✅ la plata de pacientes archivados fuera de Reportes (enmienda de C-REP2)
  · ✅ **F1b parcial**: vista previa de WhatsApp con foto siempre (miniatura JPEG al subir) o «mockup» con la paleta,
  colores del consultorio en `/e/` y en su OG, flechas del lightbox en los extremos · ✅ selects y búsquedas con aire a la
  derecha (regla compartida + guard). EJ-MIG-H1 → **M32** (W0 de BC2); la migración de BC1 (ZA-2 + REP-PERF-1) es
  **M33b** (CZ).
- **F1b · lo que queda diferido de F1** (`wip-20/bc-design-f1.md` §A, [AUDIT «Ronda F1»](AUDIT.md#ronda-f1)), a pedido:
  «Duplicar como propio» desde un global · peso y descanso en las sesiones del plan y su selector · subir video, GIF o 1:1
  · fotos por paciente · QR · WhatsApp Cloud API con media · portadas en la grilla de la biblioteca · mail con el link ·
  logo del consultorio en `/e/` · fotos (y miniaturas OG) en el export del consultorio (EJ-EX-H2, decisión 7). La isla de
  la galería está en 2.060 / 2.112 B (ZF2-H1): lo que se sume ahí saca algo antes.
- **Bloque C · cerrado** (plan §34 y §35): ~~BC1~~ ✅ · ~~F1~~ ✅ · ~~BC2~~ ✅ · ~~BC3~~ ✅ · ~~BC4~~ ✅ · ~~CZ~~ ✅ (filas
  17-22), todo **en prod desde el 16-nov** (push único M25…M33b). Las decisiones de todas sus rondas se resolvieron el
  15-nov ([AUDIT «Ronda CZ»](AUDIT.md#cz-decisiones-15nov)), y las 7 menores de CZ también, con la recomendación
  ([tabla](AUDIT.md#cz-decisiones)). Después de Z entró [CZ-SA]: el superadmin sin consultorio va a `/plataforma` y el
  alta le muestra «Ir a Plataforma» (la PWA no tiene barra de direcciones).
- **CF6 · ✅ en `develop`, sin push (§36 del plan maestro, 17/18-nov): CF6a ✅, CF6b ✅ y CF6c ✅.** Tres tandas CF6a → CF6b → CF6c, commit local por ola, cuatro
  migraciones (M36 → M39) y **un solo push al final** (decisión 9 de Martin, 17-nov). Los 9 temas que Martin anotó el
  15-nov (§35.8) menos el 7, más los pendientes de CZ. Diseño de detalle en los anexos del §36 (`wip-20/cf6-design-a.md`,
  `cf6-design-psm.md`, `cf6-design-sup-leg.md`) y brief en `wip-20/brief-cf6.md`.

  | # de §35.8 | Tema | Tanda | Migración |
  |---|---|---|---|
  | — | Paso 0: precheck (M25…M33b pasan a «aplicadas») y docs que decían «sin push» | CF6a | — |
  | 6 + ZA-1 | Guardas: `PatientFile_no_hard_delete` y reabrir un turno de un «Import deshecho» | CF6a | **M36** `cf6_guardas` |
  | CZ | ZA-1 en la app, CZ-MIG-H5 (plan para un paciente archivado), ZG-3 y ZG-4 (E2E intermitentes) | CF6a | — |
  | 4 | Ejercicios por profesional («Solo yo» / «Todo el consultorio»; ADR-053) | CF6a | **M37** `cf6_ejercicios_autor` |
  | 5 | «Restaurar miembro» en Plataforma | CF6a | — |
  | 2 | Historial de la multa («Ver cambios») y cargos por profesional en Reportes | CF6a | — |
  | 9 | Reportes en la lista de funciones de los planes (landing) | CF6a | — |
  | 1 | Seña y multa propias del plan (ADR-052) ✅ | CF6b | **M38** `cf6_plan_sena_multa` |
  | 3 | Supresión a pedido del paciente + archivar una cuenta desde Plataforma (ADR-054) ✅ | CF6c | **M39** `cf6_supresion` |
  | 8 | Legales: informe para el abogado, texto v2, aviso de 15 días, re-aceptación en el portal ✅ (falta el OK del abogado: push A y B) | CF6c | — |

  - **Fuera de alcance:** el ítem 7 (inventario de configuraciones), que hizo GA SET-0 el 19-nov (fila 25);
    subir `LEGAL_VERSION`, que depende del abogado (dos pushes chicos posteriores: «publicación» y, 15 días o más después
    del aviso, «vigencia»); M29 (reintegro parcial del plan) sigue reservada; «Sesión perdida» como modo de la multa;
    CZ-SEC-H1, ZG-1, CZ-$U-H2 y W1-REV-3 (aceptados el 15/16-nov, vuelven solo si Martin lo pide); F1b y los backlogs
    chicos de BC1-BC4 (abajo).
  - **Decisiones de Martin del 17-nov** (§36.2): seña del plan = pago único al empezar (fijo o % del total, se descuenta
    del saldo; los turnos del plan dejan de ofrecer seña por turno) · multa del plan = cargo fijo o % del precio de la
    sesión con la misma pregunta «¿Cobrar cargo de $X?» · supresión = se borra la cuenta del portal y, en cada
    consultorio, la ficha sin HC ni cobros (la que tenga se conserva y se le informa al paciente) · el borrado de fichas
    queda apagado hasta los Términos nuevos; la cuenta se suprime desde el deploy · ejercicios «Todo el consultorio»: los
    edita, archiva y restaura solo quien los creó; Titular y Co-titular ven todo en solo lectura · «Aplicar la regla
    vigente» por plan para los planes sin regla.
  - **El backfill del autor de los ejercicios no hace falta** (`createdById` se escribe desde el 19-may): M37 solo suma
    `Exercise.audience` + CHECK. Hasta el push de CF6, en TMP todos ven y editan los ejercicios del consultorio.
  - **Migraciones a prod**, en el push único de CF6 y fuera del horario del turnero (M38 toma ACCESS EXCLUSIVE sobre
    `TreatmentProgram`, `BookingFee` y `OnlineChargeAllocation`): `20261118120000_cf6_guardas` →
    `20261119120000_cf6_ejercicios_autor` → `20261120120000_cf6_plan_sena_multa` → `20261121120000_cf6_supresion` →
    `20261122120000_cf6d_nota_consultorio` (M40 de CF6d, sin importaciones abiertas). Procedimiento en el §36.5 / §37.5 del
    plan (el mismo del 16-nov: `--pre`, mensaje a TMP, backup, deploy, `--post`, push).
  - **Tareas de Martin** (§36.6): los datos de `LEGAL_ENTITY` (razón social o nombre, CUIT, domicilio legal, jurisdicción,
    inscripción en la AAIP si existe, retención y protección de los backups) y mandarle al abogado
    `.docs/LEGALES-ABOGADO.md` (versión final del 18-nov, preguntas A1-A25); `PLATFORM_INBOX_EMAIL` en Production antes del
    push; las decisiones con default de las tres tandas.
- **CF6d · ✅ en `develop`, sin push (§37 del plan maestro, 18-nov).** QA y feedback del cliente **antes** del push único,
  que pasa a ser **M36 → M40**. Hace las decisiones de Martin del 18-nov sobre CF6a/b/c y los 6 ítems del cliente (§37.1):
  «Nota del consultorio» (M40, ADR-055) y el import (nota por fila, «No importar», «Ya importados», «Aplicar a todas»),
  «Mi perfil», sede y turnero en el celular (contra `error.jpeg`), alta del portal precargada y sin error intermedio.
  Olas W0 (M40) → W1..W4 → Z, ~34 agentes en 6 workflows; brief `wip-20/brief-cf6d.md`, diseño `wip-20/cf6d-design.md`,
  hallazgos y handoffs en `wip-20/cf6d-{hallazgos,handoffs}.md`. **Migración a prod:** `20261122120000_cf6d_nota_consultorio`,
  última del push, antes del deploy y sin importaciones abiertas (`pre.M40.activity`).
- **CF6d · backlog** ([AUDIT «Ronda CF6d»](AUDIT.md#ronda-cf6d); lo que decide Martin, en [su tabla](AUDIT.md#cf6d-decisiones)):
  `EXPIRED → PAID` y la seña del plan (ZA-4 ✅ hecho antes del push, `lib/plan-deposit-settle-internal.ts:102`) · repreciar a «sin precio» y el link de la seña
  (ZF1-H1 ✅ hecho, `lib/plans-edit-internal.ts:279`) · `listBookingsInRange` con `select` en la próxima sesión serial de `lib/bookings.ts` (QF-LEAK-H1) · allowlist de
  quién importa `patient-office-note-internal` (W2-REV-2) · `configAccessFor` puro compartido y `gatesFor` exportado
  (W3-REV-5) y cortar la búsqueda del `.then` en `cf6d-orphans` (W3-REV-6) · tope 2.000 del mapa de obras sociales en un
  `*-constants.ts` (QF-UC-H2) y `readySummary` privada (QF-UC-D3) · comentario viejo de `controls.tsx:30` (QF-GRD-H7) ·
  `MI_AGENDA_COPY.sectionProfile` / `photo` / `license` sin uso (QF-PRF-H2) · `navigating` en `useLightSave` (QF-PORT-H1) ·
  ratchet de redirect con alias o helper (W1-REV-7) · `RowNoteDrawer` por `next/dynamic` si el import crece (W3-REV-10) ·
  limpieza de código muerto y endpoints sin UI (QF-GRD-H2..H6, decide Martin) · caso de perf del commit con nota en todas las
  filas (QF-COMMIT-H2) · `data-row` en la tabla de errores del import (QF-E2E-A-H2) · recorte «Ver toda» de la nota larga
  (ZB-2, decide Martin).
- **CF6a · backlog** ([AUDIT «Ronda CF6a»](AUDIT.md#ronda-cf6a); ZG-5 y ZA-2 se hicieron en CF6d): los caminos sobre un plan existente no miran el archivo
  (CZP-PLAN-H3) · 404 dentro del stream en `seguimiento/[sessionId]` y `planes/[discipline]` (sin probar) · caso jsdom de
  «Ver cambios» (W3-REV-5) · P2002 con target ajeno en «Restaurar» (RM-U-H2) · `?? []` de Reportes · `tsc` de
  `scripts/diagnose-email.ts` (P0-REV-6) · «Ver ficha completa» en la vista rápida de la biblioteca (ZB-16, PF/MB).
- **CF6b · backlog** ([AUDIT «Ronda CF6b»](AUDIT.md#ronda-cf6b); sus decisiones las contestó Martin el 18-nov y W2-REV-7,
  ZA-3 y ZB-18 se hicieron en CF6d): el export no trae `PlanPolicyRule`,
  `PlanDeposit` ni `BookingFee` (P0B-H13, portabilidad) · título «6 compuestas» de `post.M38.fks` (son 8, W0-REV-2) ·
  comentario «base ≤ 1e8» de `percentOfCentsHalfUpPesos` (W1-REV-5) · `programId` sin uso en el tipo de `feeSectionWanted`
  (INT-W3-H1). Sacar `error.jpeg` de la raíz o excluirlo del commit (ZG-3).
- **CF6c · backlog** ([AUDIT «Ronda CF6c»](AUDIT.md#ronda-cf6c); sus decisiones las contestó Martin el 18-nov y ZB-2,
  SUP-ERASE-H3 y LEG-UI-D2 se hicieron en CF6d): antes del push B, la frase «No
  borramos datos por el paso del tiempo» del v2 (W1-REV-3) · limpiar el rastro `portalUnlinkedUserId` al revincular
  (SUP-SCOPE-H1) · índice de `Patient.portalUnlinkedUserId` si crece (P0C-H20) · vincular una cuenta del equipo no es
  idempotente (W2-REV-3) · `executeErasure` sin perfil saltea el email tipeado (W2-REV-4) · paso 11 con el `entityId` del
  aviso (W2-REV-8) · rechazo de cuenta duplicado en SUP-TOK (SUP-TOK-H4) · «Sin entrega» de quien dejó de ser destinatario
  y «Faltan N» en Legales (ZA-4 residual, LEG-UI-H2) · conteos de `PlatformAuditEvent` por acción en dos tests (W2-REV-7) ·
  regex de `bundle-groups` (W1-REV-7) · ruido de `ForbiddenError` en `/plataforma/*` (ZA-8) · export sin cargos, reglas, seña
  ni binarios (A14) · procedimiento de incidentes y retención de los backups locales (A15, Anexo E). QA manual: login real
  tras la supresión (SUP-E2E-H3) y la constancia con Resend (ZG-2).
- **BC2 · backlog** ([AUDIT «Ronda BC2»](AUDIT.md#ronda-bc2); sus decisiones se resolvieron el 15-nov): comentarios de
  F1 que dicen «la base no lo exige» (HCR-MIG-H4) · `isClinicalOwner` deprecado y renombrar `hcAccessError` · tercera
  copia del hash de recuperación en la E2E · `NoteCard` con la línea «Compartida con…» · tanda *contract*: borrar
  `Patient.notes/diagnosis*`, la tabla `PatientShare` y `PatientRow.notes`. **`/agenda` queda a 0,2 kB del techo.**
- **BC3 · backlog** ([AUDIT «Ronda BC3»](AUDIT.md#ronda-bc3); decisiones resueltas el 15-nov y ZG-2 hecho en CZ): acotar
  `notify` a `plan-booking` (AUS-PORT-H7) · tipar `patient-profile` con el cargo (AUS-U4-H8) · «Ver el cargo» en el
  toast · `eslint .` del repo (ZG-3). QA manual: el realtime de la sección del cargo con Supabase real (AUS-E2E-H2).
- **BC4 · backlog** ([AUDIT «Ronda BC4»](AUDIT.md#ronda-bc4); decisiones resueltas el 15-nov): 2 comentarios
  «`removeMember` borra» (ARC-TEAM-H10) · sellos en un módulo sin sesión (INT-W2-H6) · índice de
  `Patient.portalUnlinkedUserId` si `Patient` crece (ARC-PERF-5) · los objetos de archivos archivados se acumulan en el
  bucket (sin purga, D-ARC-13). QA manual: ban y revocación de sesiones con Supabase real.
- **BC1 · backlog** ([AUDIT «Ronda BC1»](AUDIT.md#ronda-bc1)): `auditEvent.createMany` en «Asignar a…» si se ve lento
  (REV-W2-4) · renombrar `[REP-P*]` de `rep-money` (REP-T-3) · «No importar» por fila (ZB-23 e) · pestaña de NEEDS_REVIEW
  si cuesta encontrarlas · `[CF5-MIG3]` intermitente (`[BO-Z B1]` quedó arreglado en CF6a, ZG-2).
- **MB2 · backlog** ([AUDIT «Bloque C (de MB2)»](AUDIT.md#mb2-bloque-c), 30 filas `mb2c`). Lo principal:
  - migrar el CSS en strings de `/sala` y de Recepción a módulos con reglas de tier (C1);
  - el CLS de Recepción y Lista al hidratar `/agenda` (fila 47);
  - el composer inline de fichas sin E2E a 1366 (fila 49);
  - el `loading.tsx` de `/diagnostico` (React #310, fila 25);
  - los 171 targets < 44 del tablet forzado;
  - el logo cuadrado opcional (con migración);
  - el pulido visual de ZB.
- **CF5 · backlog** (C pulido): `actions.duplicateRefundFailed` en la vista (34) · copy de «reintegrar la seña» del
  duplicado de un link anulado (48) · E2E del reintegro con 2FA (50) · el cron no barre un reintegro pedido viejo (49) ·
  `runCoalesced` en el hook (53) · hint de «Servicios y precios de Mi agenda» más corto (58) · baseline de perf (3) ·
  medir en ZG el hook estático en `/seguimiento/[sessionId]`, `/pacientes`, `/biblioteca` y Plataforma (ZB2-4).
- **CF4 · backlog** ([AUDIT «Ronda CF4»](AUDIT.md#ronda-cf4)): la doble preferencia del reintento sin Upstash (31) ·
  `suggestNextFreeSlot` con una reserva vencida (34) · defaults D-CF4-1..11 (plan §31.12).
- **CF3 · backlog y decisiones** ([AUDIT «Ronda CF3»](AUDIT.md#ronda-cf3) y [«CF3b»](AUDIT.md#ronda-cf3b)): `own-service-form`
  estático en `/configuracion` (vigilar el tope) · comentario viejo de `RESERVED_SLUGS` · el slug reservado avisa y no
  bloquea (default) · bundle de `/agenda` y `/pacientes/[id]` al tope. Martin decide: monto del precio oculto recién
  antes de Mercado Pago (rec.: dejarlo) · el status sin cobro cotiza particular también con OS (rec.: dejarlo) · reglas
  de reparto del principal y confirmación al dejar la paleta de marca (ZF5) · defaults D-CF3-1..13 (§30.2). Subdominio
  dormido hasta Vercel Pro.
- **CF2 · backlog y decisiones** ([AUDIT «Ronda CF2»](AUDIT.md#ronda-cf2)): aviso de receptor inactivo en el editor y la
  caja (C) · el reintegro reescribe días cerrados de la caja (aceptado por paridad con Ingresos) · dropear
  `PractitionerService.notifyOnBooking` en una tanda de *contract*. Martin decide: un Profesional con «Configuración»
  puede crear una regla que le destine a él (rec.: dejarlo) · texto del consentimiento del teléfono · defaults
  D-CF2-1..20 (§29.2; D-CF2-20 enmendada por D-CF4-4).
- **CF · backlog** ([AUDIT «Ronda CF»](AUDIT.md#ronda-cf)): advisory locks del candado de 31 días contra
  `max_locks_per_transaction` (C1) · `plans.perf` sin JSON de referencia (C1) · `describeSessionDate` con otro servicio ·
  TV recargando ante respuesta no-ok · columnas de M20 en el export · restos de EVA. Martin decide: `firstFree` en 15 con
  paso 30 (rec.: aceptar).
- **PV · backlog** ([AUDIT «Ronda PV»](AUDIT.md#ronda-pv)): tag-combobox sin catch ·
  `/opengraph-image` por el middleware · índice `SupportThread(createdById, createdAt)` · `seatLimitFor`/`PLAN_CATALOG`
  solo en tests · fake de MP sin notificar en el PUT.
- **Para Martin (decide, de T6/T7):** el trade-off de `not_saved` en el turnero; los textos de las plantillas de
  WhatsApp, del consentimiento y de las respuestas automáticas; desbloquear el débito de las suscripciones de antes de
  M16; confirmar los defaults TV-D*, WA-D17..D30 y MPS-D8..D24 ([AUDIT «Ronda T6/T7»](AUDIT.md),
  [documento de decisiones](plannings-claude/decisiones-pendientes-18-oct.md)).
- **QA manual pendiente:** [QA «T4»](QA.md) y [QA «T5»](QA.md) (`npm run dev:local`), [QA «CF»](QA.md), [«CF2»](QA.md),
  [«CF3»/«CF3b»](QA.md), [«CF4»](QA.md), [«CF5a»](QA.md), [«CF5b»](QA.md), [«CF5c»](QA.md), [«MB2»](QA.md) y [«PP»](QA.md)
  (dispositivos reales, con el push), [«F2»](QA.md), [«BC1»](QA.md) (con el push de BC1, más el ensayo y el import real de TMP) y [«HCR»](QA.md) (con los
  usuarios de TMP, el día siguiente al deploy de M32) y [«BC3»](QA.md) (con los usuarios de TMP después del push de M33:
  en TMP solo mirar; lo que escribe, en el consultorio de QA).
- **Decisiones con default** de la Tanda A (D-HF1..7, D-LL1, TP-D1..3) en §22.10; las de T5 en §25.16 (TP-D24 reemplazada
  por D-CF4-11) y las de T6/T7 en §26.4-§26.6 del plan, más el documento de decisiones pendientes, para que Martin las firme.

## Plan del 15-oct: §20 ✅ (historia; el orden vigente es §22.13, arriba)

> **Manda sobre todo lo de abajo** (incluido el orden «VX → ES4 → DIR» del 14-oct, que queda como historia). El
> detalle (contratos, olas, tests primero, decisiones con default §20.11) vive en el §20 del plan
> (`~/.claude/plans/necesito-que-asumas-el-piped-engelbart.md`); los hallazgos que lo motivaron, en
> [AUDIT.md §Ronda 24](AUDIT.md). Prod tiene **datos demo** y no hay staging ni reset: cada migración va incremental con
> precheck → backup → `db:prod:deploy` ([MIGRACIONES-RUNBOOK.md](MIGRACIONES-RUNBOOK.md)).

**Orden (decisión 17 de Martin):** 0 → PL → EV2 → VX → ES4 → PF → DIR (+ MB, sumado al final). **Todo ✅ al 16-oct.**

| # | Bloque | Qué incluye | Migración |
|---|---|---|---|
| 0 | **Paso 0 + DIR-0 + VX0 + PF-0** | Docs al día; hotfix A del email como nombre (DIR-0); prototipo visual de login y landing en `design_source/vx0/` (no toca la app); diagnóstico de lentitud (H-SLOW) + arreglos rápidos (sesión sin ida y vuelta a Auth, `loading.tsx`, sin doble render) | — |
| 1 | **PL** Planes, cobros y cuenta | Recorte de auditoría (PL-A), planes Individual/Consultorio/Clínica/Libre en ARS, cupos (Consultorio 5 y Clínica 10 de cualquier tipo) y bajar de plan, Titular y permisos delegables, 2FA opcional por usuario, pagos manuales (sin Mercado Pago, ADR-016) + estado contable, mensajes y leads, alta con Google/Facebook, salas y sala de espera solo en Clínica/Libre (las salas bajaron a Consultorio en GA WEB-0E, 19-nov), turnero por profesional | **M8** `pl_accounts_billing` |
| 2 | **EV2** Evoluciones | HC base para todas las verticales: evolución por consulta, 24 h para editar, después enmienda o anulación; nunca se borra ni va al portal | **M9** `clinical_notes` |
| 3 | **VX** Cara pública ✅ | Cimientos (Ola F: tokens, fuentes, `AuthShell` v2, framer fuera del root; F2 codemod de colores) y superficies públicas (VX2: auth, status, landing, turnero, onboarding, portal) | — |
| 4 | **ES4** Portal (P4) ✅ | Identidad del portal por `(tenantId, userId)`, turnos y progreso del plan, estado de cuenta, «Mis datos», ejercicios, matriz authz. Sin legacy S25*, sin reset (el E2E llegó con OPS-6, Tanda B) | — |
| 5 | **PF** Performance + pulido ✅ | PF1 bundle + pulido por área (mismo dueño), «sesión→turno»; PF-M índices FK; PF2 una tx por loader y actor memoizado | **M10** `perf_fk_indexes` |
| 6 | **DIR** Directorio ✅ | Consultorios y profesionales públicos con opt-in y consentimiento por persona, SEO con `DIRECTORY_MODE`, deep link al turnero | **M11** `public_directory` |
| 7 | **MB** Mobile 100 % + PWA ✅ | Barra inferior, layouts mobile-first por área, escritorio chico (1366/1024 × 625/695), PWA instalable sin caché de datos | — |
| — | Roadmap después | Facturación AFIP (D, diferida por Martin el 10-nov); chat interno (C2, diferido el 10-nov); contract de `TenantPlan` (C); recordatorios a pacientes (C1) | — |

**Estado de PL (16-oct): PL ✅ completo (PL-A..PL-Z) y PL-F ✅.** Commiteados: PL-A (`68b26f0`) · PL-0 M8 (`6b1c50d`) ·
PL-1 (`14eb013` + `7bcfc1b`) · PL-2/M8b/PL-3/PL-Z (`74642cf`) · PL-F0 M8c `saas_payment_method` (`cb99c06`); PL-F1 (`7e97ba5`). **Prod:** M8 → M8b → M8c → deploy, en ese orden (RUNBOOK «Orden de prod de PL»).
Qué trae PL: 2FA por usuario (TOTP + email + recuperación, step-up), cobros manuales sin Mercado Pago (cron diario
único, comprobantes, `SAAS_BILLING_MODE=off`), mensajes y leads, Google + Facebook, salas/sala de espera por plan,
turnero por profesional, Configuración → Plan y uso / Facturación / Soporte, equipo con «Atiendo pacientes» y permisos,
Plataforma → Facturación, ledger, Precios y «Cambiar de plan» (ADR-018); PL-Z: pago a cuenta y excedente bien
imputados, datos para transferir, 2FA endurecida y switch propio del turnero.
**PL-F (§20.19, regla de Martin: «todo lo que quede sin funcionalidad, se quita»):** medio de pago en columna (M8c,
ADR-016) y cargo sugerido = último impago; Soporte (Mensajes + Accesos, solo lectura) para cualquier miembro desde el
menú de perfil; Reportes fuera del nav (`/reportes` → `/dashboard`); barra superior con usuario real, búsqueda, campana
y menú de cuenta (Ayuda y soporte, turnero propio); Apariencia (ex Tweaks) minimizada y solo con opciones que
funcionan; textos que prometían cosas inexistentes quitados ([QA «PL-F»](QA.md), [AUDIT «PL-F»](AUDIT.md)).
Quedan para Martin: **a3#12** (ADMIN que M8b convierte), **a2#7** (anti-replay del TOTP, a verificar),
**plf-toggle-billing-sin-cap** (C0: `toggleBilling` sin `billing.manage`) y **plf-terminar-acceso-soporte**. a1#3 quedó
decidido (ADR-016: bajada desde el próximo período, subida con proporcional, fecha fija) y se implementa antes de
prender el cobro.

**RX ✅ (15/16-oct) — Escritorio de Recepción** (§20.19): `/sala` con tres caras elegibles en Apariencia → Recepción
(Tablero, Lista y panel, Flujo; ADR-019), sin migración (`agendaPrefs.receptionLayout`), `useSalaLive` compartido,
token `--now-line`, Recepción de la agenda sin demora fuera de hoy (G1) y con link al escritorio. RX-0 (`a762130`) y
RX-1 (`ee97af3`) y RX-2 + RX-Z (`a5ca20a`) commiteados ([QA «RX»](QA.md), [AUDIT «RX»](AUDIT.md)). Los dos abiertos
de entonces (nombres de «Por cobrar» a 1024 y sidebar sin modo móvil) se cerraron en PF1.1 y MB.
Decisiones RX con default (para Martin):
- **RX-D1** dónde vive: `/sala` con tres caras; `/agenda?view=reception` queda.
- **RX-D2** cara por defecto: Tablero para todos. *Recomendado:* después del QA, «Lista y panel» para quien tiene
  `agenda.operateAll` (una línea).
- **RX-D3** «Nuevo turno» (`N`) navega a `/agenda?new=1`; el drawer «primer hueco libre» va a backlog (C/MB).
- **RX-D4** «Cobrar» solo con `billing.manage` y sin medio de pago (sería migración en `Booking`); que cobre la
  Secretaria y el medio de pago del copago → C0, junto con `plf-toggle-billing-sin-cap`.
- **RX-D5** `sala-tv.html` (pantalla pública) fuera de RX → bloque D.
- **RX-D6** Apariencia arranca minimizada; en `/sala` se abre con «Vista». **RX-D7** sin riel navy (se usa el
  sidebar). **RX-D8** el nav sigue diciendo «Sala de espera». **RX-D9** la franja muestra solo profesionales con
  turnos hoy; clic = filtrar por uno. **RX-D10** sin flag «1.ª vez» (no hay dato).

**EV2 ✅ (15/16-oct) — Evoluciones de HC** (§20.6, decisión 13): evolución por consulta para todas las verticales, con
o sin turno; 24 h para que el autor la edite, después enmienda o anulación con motivo; nunca se borra ni va al portal,
⌘K, sala, mails ni CSV. **M9** `clinical_notes` (inalterabilidad por trigger, una viva por turno, FKs compuestas;
ADR-020). Pestaña «Evoluciones» en el perfil (la curva pasa a «EVA»), fila en el drawer del turno, toast «Cargar
evolución» al marcar «Atendido» (agenda, Recepción), Seguimiento con «Registrar sesión» + «Cargar evolución»,
impresión auditada y export del consultorio con HC. Commiteados EV2-0 (`8e3e9f6`), EV2-1 (`5e11c95`), EV2-2
(`1597903`), EV2-3 (`55042c5`), EV2-Z (`9827545`) ([QA «EV2»](QA.md), [AUDIT «EV2»](AUDIT.md)). **Prod:** M9
antes del deploy (RUNBOOK «M9 en prod»). a6 cerrado en BC2; el detalle de Seguimiento
(PF1.2 + MB-1d), Drawer/Modal sin portal y `updateBooking` en perf se cerraron en PF/MB. El borde de `KindTag` lo cerró VX F-b2.
Decisiones EV2 con default (para Martin; las EV2-D1..D12 son suyas, §20.11):
- **EV2-D13** un turno ausente tampoco admite evolución (igual que cancelado).
- **EV2-D14** enmienda: ~~cualquier profesional con escritura sobre el paciente~~ **desde BC2, el autor o su custodio**
  (PA-4, ADR-046), sin límite de tiempo, solo sobre una raíz viva; hereda paciente, turno y tipo; fecha = ahora.
- **EV2-D15** anular: el autor o ~~el Titular clínico~~ **su custodio** (enmendada en BC2; nunca el ADMIN), motivo
  3..500, sin límite de tiempo, idempotente.
- **EV2-D16** audit en la tx (`clinicalNote.create|edit|amend|void`, `clinicalRecord.print`) sin texto clínico ni motivo.
- **EV2-D17** la base frena la edición a las 24 h + 10 min (red para prod BYPASSRLS).
- **EV2-D18** «Sin evolución» y «reabrir la sesión» cuentan una raíz viva del turno activo; «Deshacer Atendido» no
  reabre esa sesión.
- **EV2-D19** Seguimiento: «Cargar evolución» (meta de sesión) → **«Registrar sesión»**; «Cargar evolución» = HC.
  *Martin puede revertirlo.*
- **EV2-D20** la pestaña `evol` queda como «EVA»; la nueva es `evoluciones`.
- **EV2-D21** no se cambia el paciente de un turno con evolución (viva o anulada).
- **EV2-D22** el export del consultorio incluye evoluciones y revisiones (portabilidad, AUDIT §5.50).
- **EV2-D23** una anulada sigue bloqueando el borrado del turno y se muestra colapsada con su motivo.
- **EV2-D24** fecha por defecto = hora del turno (o ahora sin turno), editable dentro de las 24 h.
- **EV2-Z A2** una evolución de HC **no** bloquea «Registrar sesión»: EV2-D18 decide solo el bucket y el tag.
- **EV2-Z toast** «Cargar evolución» al marcar «Atendido» solo en turnos **propios** (el Titular no lo ve en turnos
  de otro kine).
- **EV2-Z labels** `session.evolution` → «Sesión registrada» (historial del plan y actividad).
- **EV2-Z impresión** corte a 2000 notas = las **más recientes**, con aviso de pedir el export al Titular.
- **a6** ✅ cerrado en BC2 (ADR-046): un turno da datos `full` al que atiende y la ficha que carga es suya (EV2-D7 =
  visibilidad por registro, hecha).

**VX ✅ (15/16-oct) — Cara pública + cimientos visuales** (§20.7, brief `wip-20/brief-vx.md`), **sin migración**.
Commiteados Ola F (`f80a6f3`: tokens C-F1, `next/font`, `AuthShell` v2, primitivas, framer fuera del root, presupuestos
de bundle y CSP sin Google Fonts), F2 (`31fcc91`: codemod de colores de estado, 237 literales exactos a tokens), VX2.1
(`4203e93`: login C, signup, forgot/reset, páginas de estado, muro de módulo, landing B con precios y contacto) y VX2.2 +
VX-Z (1) (`30ed858`: turnero, resultados, onboarding con «¿Atendés pacientes?», portal); VX-Z (2) (revisores, 3 fixers,
integrador) en el working tree. ADR-021 en [ARCHITECTURE.md](ARCHITECTURE.md); QA en [QA «VX»](QA.md); hallazgos en
[AUDIT «Hallazgos de VX»](AUDIT.md). Bundle bloqueante por grupo: públicas ≤ 120, turnero ≤ 135, portal ≤ 125,
onboarding ≤ 160 kB gz.
**Para Martin (decide; default entre paréntesis):**
- **El cobro del turnero entra a la cuenta MP de la plataforma** (`MP_ACCESS_TOKEN`), no a la del consultorio: viene de
  antes (bloque D). La landing ya no promete «pagan con Mercado Pago» hasta resolverlo.
- **Cargar los precios** de los planes en Plataforma → Precios: con `null` la landing muestra «Pedinos el precio».
- **Alta sin atender** (decisión 24): el Titular que contesta «No atiendo» arranca en prueba **Consultorio** (Individual
  tiene un solo lugar y no podría sumar a quien atiende). B3: quien diga «No» y después se marque como que atiende
  conserva esa prueba (rodeo aceptado; se ve en Plataforma).
- **404 dinámico**: `/_not-found` lee la cookie para el CTA (una verificación JWT local por request) (aceptar).
- **Facebook**: antes de pasar la CSP a enforce, sumar `web.facebook.com` a `form-action` (B8).
- **Incidente VX2-c1**: un agente corrió `git rm --cached components/screens/landing-screen.tsx` (prohibido). El efecto
  fue el mismo que el `git add -A` del commit; queda asentado.
- Defaults del brief (§1.2), ya aplicados: **D-VX13** `.k-input` 44 px en toda la app y 48 px en auth/landing ·
  **D-VX14** sin radio de vertical en el signup (lo pide el onboarding) · **D-VX15** sin switch Kine/General en la
  landing · **D-VX16** el proveedor OAuth apagado no se muestra (login, signup, portal, turnero) · **D-VX17** FAQ «¿Cómo
  pago?» solo con `SAAS_BILLING_MODE=manual` · **D-VX18** todo CTA de precios va a `/signup` (toda alta nace Individual
  con prueba) y Libre a `#contacto` · **D-VX19** contacto con consultorio y plan opcionales · **D-VX20** muro con upsell
  solo para un módulo de plan mayor; módulo de otra vertical → `/dashboard` · **D-VX21** shim de `AuthShell` borrado ·
  **D-VX22** presupuestos de arriba · **D-VX23** F2 solo igualdades exactas (`#4F8A10`, `#9A5B00` → PF1) · **D-VX24**
  `next/font/google` self-hosteado · **D-VX25** `lib/brand.ts` (`BRAND_NAME`), sin rename · **D-VX26** sala de espera
  sin «en vivo» · **D-VX27** ejercicios propios se comparten con el equipo, no con el paciente · **D-VX28** portal solo
  copy y contenedor (`lib/portal-copy.ts` para ES4) · **D-VX29** landing estática (ISR 1 h) · **D-VX30/31** partición
  de olas y sesiones.
- Copy a mirar en el QA: h1 del turnero «Reservá tu turno», «El pago se hace en Mercado Pago», «Consultorio» en vez de
  «Centro», portal «Recorrido del plan», bullets de cobros unidos en precios, CTA «Crear cuenta» (no «Elegir X»).

**Estado de ES4 (16-oct): ES4 ✅ (P4 completo, sin migración).** Commiteados: P4.0a (`890f902`) · P4.0b (`3b61579`) ·
P4.1 A (`5e045bd`) · P4.1 B (`e28d2c4`) · P4.2 (`bd1faad`) · P4.Z (1) (`48eefb9`); P4.Z (2) sin commitear. Qué trae: el
portal autoriza por el vínculo `(tenantId, userId)` (nunca por email), auto-vínculo solo con UNA ficha libre del email
exacto, invitación con token HMAC de 7 días y `/portal/vincular` (sin JS), «Buscar mis fichas», plan y turnos con
«Sesión n de N», estado de cuenta por allowlist, «Mis datos» como pedido que aprueba el consultorio, ejercicios del plan,
ICS «Sesión n/N», listado con chips por disciplina, archivar desde el listado con L9, matrices de permisos del staff y
del portal, soak y perf de planes. Hallazgos en [AUDIT «Hallazgos de ES4»](AUDIT.md); QA en [QA §ES4](QA.md).

**ES4-D* para Martin** (todas aplicadas con el default; cambiar cualquiera es una línea):
- **ES4-D1..D12** del brief: D2 «Buscar mis fichas» (5/h) · D3 `resolvePortalLinkTarget` se conserva (no autoriza) ·
  D4 ficha archivada no ve el portal · D5 plan = el vinculado ACTIVE más reciente · D6 media propia solo YouTube ·
  D7 cuenta = 12 meses + futuros, máx. 50 · D8 forms inline (sin Drawer/Toast) · D9 aviso sin valores · D11 cuenta en
  General sin planes.
- **Archivar desvincula** la cuenta del portal (audit `patient.portal.unlink`; reactivar no re-vincula). Recomendado: así.
- **REFUNDED no reabre deuda** en el estado de cuenta; AUTHORIZED = «Pago en proceso». Recomendado: así.
- **Vincular con el consultorio suspendido vincula** (solo habilita lecturas). Recomendado: así.
- **Aviso de pedidos de «Mis datos» también a la Secretaria** (`agenda.operateAll`). Recomendado: así.
- **Abierto:** BILLING aprueba pedidos de cobertura del portal pero no edita cobertura → recomendado restringir a
  ASSISTANT/OWNER/ADMIN. `secretaria-edita-contacto-cobertura` sigue en C0. ICS «n/N» vs «Sesión n de N» en el resto
  (una línea). «Mis datos» no muestra los valores actuales (contrato; recomendado: así).
- **Riesgo aceptado:** token de invitación en la URL (mitigado); quien entraba solo por email deja de ver sus fichas
  hasta volver a entrar o tocar «Buscar mis fichas».

**PF1 ✅** (16-oct, PF1.0 → PF1.2 commiteados, PF1-Z sin commitear, sin migración): workspace ≤ 180 kB y bloqueante
(máx. `/agenda` 175,7; `/configuracion` 260,6 → 140,7), Plataforma y onboarding bloqueantes, `motion.` = 0 con
`LazyMotion strict`, colores no exactos `#9A5B00`/`#4F8A10` en 0. Números en [PERF.md §Bundle](PERF.md); abiertos en
[AUDIT «PF1-Z»](AUDIT.md); checklist en [QA §PF1](QA.md).

**PF-M ✅** (16-oct, sin commitear): **migración nueva M10** `20261018120000_perf_fk_indexes` (13 índices FK, aditiva),
aplicada solo en el Docker local; orden para prod en [RUNBOOK «M10 en prod»](MIGRACIONES-RUNBOOK.md) (antes del
deploy de PF). Perf sin regresiones, `tests/perf/pf.json` como referencia nueva ([PERF.md §PF-M](PERF.md)).

**PF2 + PF-Z ✅ — PF cerrado** (16-oct, sin commitear, sin migración nueva): una tx por loader (dashboard 15 → 2,
perfil 14 → 3, agenda 8 → 3, configuración 13 → 3), actor memoizado por request (N `getActor()` = 1 resolución),
payload de la semana 802 kB → 317 kB con regla estricta ≤ 400 kB, `previewRecurrence` mensual 106 → 18 sentencias.
Gate completo verde (dos roles). Números y TTFB en [PERF.md §PF2](PERF.md); abiertos en [AUDIT «PF2 y PF-Z»](AUDIT.md)
(el título del perfil bloquea su esqueleto: decide Martin; tx en serie del layout); checklist en [QA §PF2](QA.md).
M10 sigue siendo la única migración de PF (orden en el RUNBOOK, antes del deploy).

**DIR ✅ + MB ✅** (16-oct; DIR-1 M11 `b45be05`, DIR-2 + MB-0 `86337d9`, DIR-3 + MB-1 `943ea90`, DIR-Z/MB-Z parte 1
`74ff0f9`; fixers e integrador sin commitear). **Única migración: M11**, aplicada solo en local. Directorio con
consentimiento por persona (SERVICE_ONLY), snapshot global con tag `global:directory`, fichas `force-static` + ISR,
moderación en Plataforma → Directorio, `/cuenta/perfil-publico`; apagado por default (`DIRECTORY_MODE`). Mobile:
barra inferior fija, Semana como lista por día, swipe de Día, FAB, 44 px en la toolbar, Recepción y `/sala` sin scroll
en monitores bajos, CLS 0 en la agenda a 360/390; PWA instalable (`ks-sw-v2`, solo «Sin conexión», interruptor
`NEXT_PUBLIC_PWA`). Gate completo verde ([AUDIT §Ronda 29](AUDIT.md)); ADR-022/023; [QA «DIR» y «MB»](QA.md);
abiertos en [AUDIT «DIR y MB»](AUDIT.md) (alias/ficha sin verificar con datos, backlog < 44 px, tablas de Plataforma,
rate limits B1/B2, usuario deshabilitado reservable en el turnero).

**Orden de prod de todo lo pendiente:** M8 → M8b → M8c → M9 → M10 → M11 → deploy con `DIRECTORY_MODE` sin setear
([RUNBOOK](MIGRACIONES-RUNBOOK.md)).

**Siguiente:** QA manual de Martin ([QA «DIR» y «MB»](QA.md), más las secciones pendientes de PL/EV2/VX/ES4/PF) y
**push cuando Martin decida** (Vercel deploya `main` y auto-migra: precheck → backup antes). Después: `DIRECTORY_MODE=
preview` → revisión legal del consentimiento → `public`. De ES4 siguen: EXPLAIN de `listOpenSessions` (18 sentencias),
check-in del portal sin JS y el editor de sesiones (`limites-sesiones-divergentes`); `vx-formfield-densidad` sigue
abierta.

**Modo de ejecución (decisión 22):** se ejecuta completo, ola por ola, sin frenar: brief con contratos literales →
sesiones en paralelo con dueño único por archivo → integrador → gate → **commit local** (`git add -A -- . ':!Screenshot*'`,
una línea, sin co-autor) → siguiente. Al cierre de cada bloque, 2 revisores de solo lectura + fixers + docs + memoria.
**Nunca** push, `migrate reset`/`db reset`, seeds, checkout de otra rama ni nada contra prod; las migraciones se
aplican solo en local. Las decisiones que surjan se resuelven con el default recomendado y se anotan para el resumen
final.

## Plan del 29-sep: bloques por urgencia (historia; el orden vigente es el de §20, arriba)

> **Esta sección mandaba sobre las olas de abajo hasta el 15-oct.** La auditoría pre-producción del 23-sep
> ([AUDIT.md §Ronda 11](AUDIT.md)) y el benchmark de drapp.com.ar (29-sep) reordenaron todo el trabajo
> pendiente en **bloques**. Las olas/etapas de más abajo quedan como historial y como catálogo de sesiones;
> su orden de ejecución ya no es el vigente. El detalle completo (file:line de cada hallazgo, diseño de
> Planes, benchmark, planning de A0/A1) vive en el plan de la auditoría
> (`~/.claude/plans/necesito-que-asumas-el-piped-engelbart.md`) hasta que cada bloque se planifique acá.
> Reglas de ejecución: [AGENTS.md](../AGENTS.md).

| Bloque | Qué | Estado |
|---|---|---|
| **A · Urgente** | **A0** operación segura + docs al día · **A1** red de tests + baseline de performance · **A2** cero pérdida de datos (H1-H4, turnos, pacientes/cobertura, Seguimiento, reserva pública, paridad de modales, visibilidad, montos de config) · **A3** auth/sesión/cookies/rate-limit (H5) + Sentry | ✅ **código completo** (30-sep, Ronda 12): A0 · A1 · A2 · A3a · A3b · A3c (H1-H6 cerrados). Pendiente del dueño: commit/deploy, A0a/A0d y las tareas de consola de EXTERNAL-CONFIG §0.1 — ver "Bloque A — estado" abajo |
| **B · Agenda profesional + Planes** | **B-pre** (antes de Planes, completo): catálogo global de especialidades/prácticas/prestadoras (fuentes oficiales + seed inicial), agenda por profesional × sede (horarios con franjas, días excepcionales, bloqueos, candado por día), configuración por práctica, motor de disponibilidad único, **agenda multi-profesional de Secretaria** (crítica en UX) y modal de turno nuevo. **Planes completo** (sin "v1"): `TreatmentProgram` extendido + FK `Booking.programId/sessionId` (ADR-001), generación de turnos con preview, precios, Kinesio/Osteo, 4 puertas de creación | 🟡 **B-pre ✅** (`3ff2e50`, Ronda 13; QA de staging e import del catálogo en el go-live) · **Planes: planning firmado (03-oct)** (**ES1 ✅** `d7ac75f` · **ES2a ✅** `0edb0c8` · **ES2b ✅** `58ec36f` · **ES3 ✅** `ad50059`, M3a solo en local). **Verticales y Sala de Espera (07-oct):** corridas nuevas EV0 (**✅** `ddfdff3`), SV y EV1 ([VERTICALES.md](VERTICALES.md)); **Salas/Consultorios (08-oct):** corrida SR **✅** (`5811ea2`); SV **✅** (`d70513a`). **B y SV en prod desde el 14-oct** (migraciones incrementales, sin reset). Falta ES4 (orden vigente: §20, arriba) — ver [PLANES.md](PLANES.md) y "Bloque B — estado" abajo |
| **IAM · Identidad y acceso** (14-oct, plan §19.4) | Hotfix ILIKE [A], mails propios por Resend, invitación y activación propias, roles (Secretario/a), un usuario en varios consultorios, acceso sin bucles, selector, portal con magic link, Secretaria/Facturación sin profesional, administración del equipo. **Migración M6 `identity_access`** | ✅ **en develop** (IAM-0 `f53de55` · IAM-1 `972359f` · IAM-2 `67521e7` · IAM-3 `b8762a8` · IAM-4 `d83efa8`); M6 solo en local. Ver «Bloque IAM — estado» abajo |
| **BO · Back-office y producción** (plan §19.5) | `/plataforma` completa (alta de consultorios y titulares, equipo, usuarios y reparación, ciclo de vida, soporte), auditoría de plataforma, health/errores/cron, superadmin con MFA. **Migración M7 `platform_backoffice`** | ✅ **en develop** (BO0 `a02137e` · BO1 `0d058bb` · BO2 `39299b1` · BO3-A `b97da5b` · BO3 `280c96f` · BO4-BO5 `c60014f`); M7 solo en local. Ver «Bloque BO — estado» abajo |
| **EV1 → VX → ES4 → DIR** (plan §19.6-§19.8, §19.7b; historia, reemplazado por §20) | Clínica general · cara pública y pulido visual · cierre de Planes · directorio público (diferido, planning propio) | **EV1 ✅** en develop (14-oct, sin migración; [AUDIT §Ronda 23](AUDIT.md), [QA §EV1](QA.md)) · resto reordenado el 15-oct: ver «Plan vigente (15-oct): §20» arriba |
| **C · Diferido** | **C0** roles (la matriz de capabilities ya existe desde B-pre), ~~rol Secretaria completo (login sin Practitioner), multi-profesional + selector de consultorio~~ (hechos en IAM), ~~stepper de alta~~ (v1 hecho en A3c; B-pre le suma pasos), membresía aceptada en los write-paths, visibilidad de HC por registro + timeline, documentación del profesional, importar pacientes, reportes, link de pago · **C1** ejercicios editables y compartibles, ~~email transaccional + invitación de pacientes~~ (IAM) + identidad del paciente (portal por consultorio → ES4), fixes de perf, estrategia de cache, CSP enforce, toggle barra superior/lateral · **C2** diferidos de abajo (billing SaaS, soporte, adjuntos, portal v2, etc.; el realtime de la agenda pasó a la corrida SV de B el 07-oct) | ⏳ |
| **D · Marketplace** | Directorio público de profesionales tipo Crontu: perfil público, búsqueda por especialidad/cobertura/zona, reserva y cobro con reglas, avisos, recordatorios por WhatsApp | ⏳ |
| **E · IA de diagnóstico** | Guía de diagnóstico completa + IA local (ex Etapa 3) | ⏳ |

### Bloque A — estado (30-sep-2026)

| Ola | Qué | Estado |
|---|---|---|
| **A0** | operación segura (Preview no migra prod, guards en seeds/scripts, roles sin passwords, env fail-fast) + docs | ✅ código · A0a (chequeos) y A0d (staging aislado) del dueño |
| **A1** | red de tests de integración + baseline de performance | ✅ |
| **A2a** | S06 turnos (H1, IDOR, P2002 bajo RLS, acceso básico = solo ver, ICS) ∥ S08 paciente/cobertura (H2) ∥ S03 Seguimiento (H3, sin heurística ±2 h) | ✅ |
| **A2b** | S-pub reserva pública + webhook (H4, no-downgrade/no-revive, 30 min) ∥ S-ui paridad de modales y agenda ∥ S-vis visibilidad + export ∥ S-cfg `MoneyInput` + equipo | ✅ |
| **A3a** | S-rl rate-limit endurecido | ✅ (falta la env de Upstash, dueño) |
| **A3b** | S-auth sesión/cookies/redirects/staff ≠ paciente/check-in ∥ S-obs Sentry, CSP, HSTS, Next 14.2.35 | ✅ (falta `SENTRY_DSN`, dueño) |
| **A3c** | M-onb migración `20260930120000_tenant_onboarding` → S-signup signup verificado + stepper de alta v1 (pasos 2-7) | ✅ cierra H5 (el SMTP propio y las plantillas quedaron superados por IAM: Resend, EXTERNAL-CONFIG §0.4) |

Detalle y evidencia en [AUDIT.md §Ronda 12](AUDIT.md); QA en [QA.md §Bloque A — A2/A3](QA.md); orden de prod en
[MIGRACIONES-RUNBOOK.md §2.1](MIGRACIONES-RUNBOOK.md). **A3b no se despliega sin A3c** (la regla del SMTP
propio quedó superada por IAM).

Gate final del Bloque A (30-sep): `tsc` 0 · unit 252/252 (UTC y AR) · guard ✓ · integración 175/175
(`kinesoft_app`) y 171 + 4 skip (owner) · `next build` ✓ · perf sin regresiones graves ([PERF.md](PERF.md)).

**Próximos pasos del Bloque A** (commiteado en `ef3281f`):
1. Dueño: prerrequisitos de EXTERNAL-CONFIG §0.1 (SMTP, plantillas, Redirect URLs, "Confirm email", Upstash,
   `SENTRY_DSN`, System Env Vars). A salió con B en el go-live del 14-oct (incremental, sin reset; el SMTP
   propio quedó superado por IAM, EXTERNAL-CONFIG §0.4). Los roles de la app (flip de RLS): [DEPLOYMENT «Setup de prod» §1](DEPLOYMENT.md) (desde CF4).

**Hallazgos nuevos de A2/A3, ya clasificados** (filas en [AUDIT.md §2](AUDIT.md)):
- **C0:** los write-paths (turnos, reasignar paciente, servicios, sesión a medida) validan practitioner ∈ tenant
  pero no membresía aceptada.
- **C:** el batch no rechaza una `idempotencyKey` de otro tenant (no escribe nada ajeno); el pago tardío sobre una
  reserva vencida confirma sin revalidar el cupo. (El TOCTOU de cupo 1 en agenda y turnero se cerró en B-pre.)
- **C0 (A3c):** `phone`/`whatsapp`/`publicEmail` del consultorio solo se editan en el stepper (falta en
  Configuración).
- **C (A3c):** OWNER con alta sin terminar que acepta la invitación de otro tenant: en los pasos 3-6 `getActor`
  puede elegir el otro tenant (raro).
- **A (A3c):** `signup-confirm-doble-salto` ✅ cerrado el 30-sep.
- **C1:** `formatARS` sin centavos en listados; /seguimiento de 8 a 28 statements (1 tx, 15→47 ms); destildar el copago
  de una reserva pública la puede dejar vencida (aceptado). (`getPortalPlan` con `Session.notes`: cerrado en Planes ES1.)
- **ops:** `.env.local` con `NODE_ENV` rompe el `next build` local (comando en TESTING.md).

### Bloque B — estado (01-oct-2026)

| Ola | Qué | Estado |
|---|---|---|
| **B1** | M-cat `20260930200000_catalog_global` → import + datos oficiales + Plataforma → Catálogo + adopción en el consultorio ∥ capabilities/authz ∥ S07 `lib/booking-schedule.ts` ∥ split de modal y drawer | ✅ |
| **B2** | M-agenda `20261001090000_agenda_foundations` (con backfill) → motor `lib/availability/*` + loader ∥ altas con sede/franjas/PS/PP ∥ APIs de sedes, horarios, servicios y coberturas por profesional, bloqueos | ✅ |
| **B3** | `lib/bookings.ts` sobre el motor (avisos blandos, batch mensual, lock de cupo) ∥ turnero sobre el motor ∥ actions de disponibilidad ∥ Configuración Sedes/Profesionales ∥ layout y recepción puros | ✅ |
| **B4** | proyección liviana + recepción ∥ vista Por profesional ∥ integración de la agenda ∥ candado por día ∥ Recepción ∥ perf multi-profesional | ✅ |
| **B5** | modal (Turno / Varias sesiones / Bloquear horario, slot picker, telemedicina) ∥ onboarding (Sede, Tu horario) ∥ turnero (sede, cobertura, primer turno) | ✅ |
| **Cierre** | integrador → revisor → fixer → docs → gate | ✅ código (fixes de la revisión en AUDIT §Ronda 13) |
| **P0-P4 (Planes, = B0-B4)** | `TreatmentProgram` extendido + FK `Booking.programId/sessionId` (ADR-001) sobre el motor, autorización de la OS, Secretaria sobre todos los turnos, portal ampliado. Detalle ejecutable en [PLANES.md](PLANES.md) | 🟡 **planning firmado (03-oct)**: **ES1 ✅ (`d7ac75f`, sin migración)** → **ES2a ✅ (`0edb0c8`, M1 `plans_booking_link`, solo en local)** → **ES2b ✅ (`58ec36f`, sin migración; [AUDIT §Ronda 17](AUDIT.md), ADR-004)** → **ES3 ✅ (`ad50059`; M3a `billing_paid_at` solo en local + S14r; [AUDIT §Ronda 18](AUDIT.md))** → SR ✅ → SV ✅ → ES4, con las enmiendas EV0/SV del 07-oct al tope de PLANES §10-§12. Sin sesiones de legacy (S25L/S25n/S25b eliminadas por el reset) |
| **EV0** (07-oct) | Tipo de consultorio (General / Kinesiología), matriz de módulos, guards de segmento, nav único, turnero con switch, onboarding con vertical, /plataforma de consultorios, REVOKE de la Data API. **Migración M2 `20261007120000_tenant_verticals`** (sola) | ✅ **ejecutada (07-oct), commit `ddfdff3`**; M2 solo en el Docker local. Cierres en [AUDIT.md §Ronda 16](AUDIT.md), QA en [QA.md §EV0](QA.md), ADR-005 |
| **SR** (08-oct) | Salas/Consultorios: `Room` por sede, sala por franja y por turno, conflicto de sala, bloqueo de sala, filtro y vista "Por sala"; Facturación con cancelados cobrados e ingresos por rol. **Migración M4 `20261009120000_rooms`** (sola) | ✅ **ejecutada (08-oct), commit `5811ea2`**; M4 solo en el Docker local. Cierres en [AUDIT.md §Ronda 19](AUDIT.md), QA en [QA.md §Salas (SR)](QA.md), resumen abajo («SR · Salas/Consultorios») |
| **SV** (13/14-oct) | Sala de Espera realtime para las dos verticales: Broadcast privado por tenant, estado «Llamado», `/sala`, avisos «Llegó» / «Pase …», agenda y Recepción en vivo; evento y "Llamar" con `roomId`. **Migración M5 `20261013120000_reception_call_realtime`** (sola) | ✅ **ejecutada (14-oct), commit `d70513a`**; M5 aplicada en prod el 14-oct. Cierres en [AUDIT.md §Ronda 20](AUDIT.md), QA en [QA.md §Sala de Espera realtime (SV)](QA.md), ADR-006, resumen abajo («SV») |
| **ES4** (P4) | Cierre de Planes ([PLANES.md](PLANES.md)) | ✅ 16-oct (P4.0a..P4.Z, sin migración), sin E2E ni legacy |
| **EV1** (14-oct) | Barrido de la vertical General (dashboard, perfil, copy neutral, lista de pacientes, Plataforma "Común/Pro" muerto), ILIKE escapado en todas las búsquedas, solo lectura en las actions que faltaban. R-LEGACY se dejó (decisión del 08-oct) | ✅ **en develop, sin migración**. Cierres en [AUDIT.md §Ronda 23](AUDIT.md), QA en [QA.md §EV1](QA.md) |
| **Go-live de B** | Migraciones incrementales sobre la base viva, **sin reset ni staging** (decisiones del 14-oct) | ✅ 14-oct ([GO-LIVE-PASO-A-PASO.md](historico/GO-LIVE-PASO-A-PASO.md)) |

> ⚠️ **IDs que chocan:** las olas internas de B-pre se llamaron B1-B5 (y así las citan los comentarios del código:
> "B1.7", "B3.1", "B4.6"…); no son las olas de Planes. Para no chocar, **las olas de Planes se llaman P0-P4** (= B0-B4
> del plan vigente) y se ejecutan en corridas **ES1..ES4** (ES1 = P0, ES2a = P1, ES2b = P2, ES3 = P3, ES4 = P4).
> Tampoco son las "Ola B2 (RLS)" de la Fase B vieja.
> **EV0 / EV1** (verticales), **SV** (Sala de Espera realtime, 13/14-oct) y **SR** (Salas/Consultorios, 08-oct) son corridas, no
> olas de Planes. Migraciones del bloque B: M1 = `plans_booking_link`, M2 = `tenant_verticals` (EV0), **M3a** =
> `billing_paid_at` (ES3), **M4** = `rooms` (SR), **M5** = `reception_call_realtime` (SV).

#### SR · Salas/Consultorios ✅ (08-oct, commit `5811ea2`; M4 `rooms`, solo en local)

Planning: plan vigente §17 + §17.5 (decisión 7 de Martin; spec original §16.3). Antes solo había sedes y nada impedía
que dos profesionales usaran el mismo lugar a la misma hora (AUDIT `salas-inexistentes`, cerrado).

- **Modelo (M4 `20261009120000_rooms`, sola):** `Room` por sede (`capacity` = profesionales a la vez), `roomId` en
  franja, turno y bloqueo, con FKs compuestas y CHECKs. Detalle en [ARCHITECTURE.md §Salas (SR)](ARCHITECTURE.md).
- **Qué quedó:** Configuración › Sedes › Salas; sala y vigencia por franja con choque duro entre profesionales; sala
  por defecto desde la franja, conflicto de sala con aviso y forzado (no es sobreturno); bloqueo de sala; agenda con
  filtro de sala, vista "Por sala" y la sala en tarjetas, lista, semana, Recepción, drawer y modal. Planes, serie y
  turnero estampan la sala sin chequear (SR-D3). Sin salas, todo igual que antes.
- **Entraron también** las decisiones 4 y 5 del cierre de ES3: Facturación con cancelados cobrados siempre visible
  (SR-D4F) e ingresos del dashboard por rol (SR-D5I, [SECURITY.md §16](SECURITY.md)).
- Evidencia en [AUDIT.md §Ronda 19](AUDIT.md); QA en [QA.md §Salas (SR)](QA.md); perf y bundle en
  [PERF.md §SR](PERF.md); deploy en [MIGRACIONES-RUNBOOK «Go-live con reset»](MIGRACIONES-RUNBOOK.md).
- SV usó la sala: el evento realtime lleva `roomId`, «Pase María G. · Consultorio 2» y `/sala` «Por sala». La pantalla TV
  (fase D) también la va a usar.
- **Diferido a C2:** recursos agendables y equipos (camilla, magnetoterapia).

#### SV · Sala de Espera realtime ✅ (13/14-oct, commit `d70513a`; M5 `reception_call_realtime`)

Planning: plan vigente §18 (decisiones SV-D1..D16, contratos C-SV1..10). Antes Recepción no se actualizaba entre
usuarios (AUDIT `no-realtime-agenda-compartida`, cerrado).

- **Qué quedó:** Broadcast privado por consultorio publicado después del commit desde el hook único (todos los
  write-paths de turnos, incluidos turnero, webhook de MP y candado); token corto del canal; drivers `off`/`local`/
  `supabase`; estado «Llamado»; `/sala` (tablero de hoy por profesional o por sala); agenda y Recepción en vivo; avisos
  «Llegó» / «Pase …» con toast, sonido opcional y título de pestaña; Card «Avisos de la sala de espera» en
  Configuración → General. Detalle en [ARCHITECTURE.md §Sala de Espera realtime + ADR-006](ARCHITECTURE.md),
  [SECURITY.md §17](SECURITY.md) y [VERTICALES.md §7](VERTICALES.md).
- **Con `REALTIME_DRIVER=off`** (default y lo que va a prod primero) la app es idéntica a SR; `/sala` pollea cada 60 s.
- **Pendiente de Martin:** R1-R4 y V1-V7 en staging ([EXTERNAL-CONFIG.md §3.1](EXTERNAL-CONFIG.md)); deploy en
  escalones ([MIGRACIONES-RUNBOOK «Deploy de SV»](MIGRACIONES-RUNBOOK.md)).
- Evidencia en [AUDIT.md §Ronda 20](AUDIT.md); QA en [QA.md §Sala de Espera realtime (SV)](QA.md); perf y bundle en
  [PERF.md §SV](PERF.md).


Detalle y evidencia en [AUDIT.md §Ronda 13](AUDIT.md); arquitectura en [ARCHITECTURE.md §Agenda profesional y
catálogo](ARCHITECTURE.md); QA en [QA.md §B-pre](QA.md); deploy en [MIGRACIONES-RUNBOOK.md §2.2](MIGRACIONES-RUNBOOK.md).
⚠️ **Dos migraciones nuevas** (`catalog_global`, `agenda_foundations`).

Gate de cierre (01-oct): `tsc` 0 · unit 1156/1156 en 51 archivos (UTC y AR) · guard ✓ · integración 395/395
(`kinesoft_app`) y 379 + 16 skip (owner) · `next build` ✓ · perf B4.6 ([PERF.md](PERF.md)).

**Próximos pasos** (actualizado 14-oct):
1. **Martin, ya (bloque A, independiente de todo):** revisar la Data API de Supabase en prod
   (`data-api-anon-sin-rls`, [VERTICALES.md §1](VERTICALES.md)).
2. **Orden de corridas (14-oct, decisión 4 de Martin):** EV0 (✅ `ddfdff3`) → ES2b (✅ `58ec36f`) → ES3 (✅ `ad50059`;
   M3a) → SR (✅ `5811ea2`; M4) → SV (✅ `d70513a`; M5) → **IAM** (✅ en develop; M6) → **BO** (✅ en develop; M7) → **EV1** (✅ en develop, sin migración) →
   **VX** → **ES4** → DIR (historia: desde el 15-oct manda §20, arriba), todo en develop con commit de Martin entre corridas. B y SV ya están en prod (migraciones
   incrementales del 14-oct, **sin reset ni staging**). Planes sigue [PLANES.md](PLANES.md) tal cual, más las enmiendas de una
   línea de [VERTICALES.md §5](VERTICALES.md) (copiadas al tope de PLANES §10-§12).
   - **ES1 ✅** (`d7ac75f`): fugas E0 cerradas en código, Secretaria, fixes de planes y cimientos. Evidencia en
     [AUDIT.md §Ronda 14](AUDIT.md).
   - **ES2a ✅** (`0edb0c8`): M1 `plans_booking_link` (solo local). Evidencia en [AUDIT.md §Ronda 15](AUDIT.md).
   - **EV0 ✅** (`ddfdff3`): M2 `tenant_verticals` (solo local), módulos y guards, nav único, turnos online con
     switch, /plataforma de consultorios, REVOKE de la Data API. Evidencia en [AUDIT.md §Ronda 16](AUDIT.md). La revisión
     sumó enmiendas para ES2b/ES3 (S14, S15/S27a, S17d, S22b) y SV01 ([VERTICALES.md §5](VERTICALES.md)).
   - **ES2b ✅** (`58ec36f`, **sin migraciones**): core de turnos server-only, motor de planes, sincronía
     turno↔sesión, lecturas y saldo, ciclo de vida, mover/re-planificar, cantidad y precio, autorización de la OS,
     Diagnóstico por el motor, adopción y el buscador de pacientes de la agenda (P2-FX1). Todo server: la UI llega con
     ES3 (handoffs en [PLANES.md §10](PLANES.md)). Evidencia en [AUDIT.md §Ronda 17](AUDIT.md); QA en
     [QA.md §Planes P2](QA.md); orden de locks en ADR-004.
     Hallazgos nuevos ya clasificados (AUDIT §2 «Hallazgos de ES2b»): reintento P2034 en candado/bloqueos/alta de
     turno (C0/C1), `afterBookingsCommitted` en turnero/MP/bloqueos (SV06), gates legacy y payload C9 (cerrados en ES3).
   - **ES3 ✅** (`ad50059`; **M3a `20261008120000_billing_paid_at`**, solo en local): UI completa de
     Planes (editor único y 4 puertas, agenda con chip/Fuera de plan/leyenda, drawer con fila Plan y mover en serie,
     Seguimiento, perfil con Tab Planes y Turnos/Facturación por plan, `/planes/[disciplina]`, plantillas), ingresos
     reales del dashboard con Mes/Semana (S14r) y retiro de las altas que salteaban el motor. Evidencia en
     [AUDIT.md §Ronda 18](AUDIT.md); QA en [QA.md §Planes P3](QA.md); perf y bundle en [PERF.md §ES3](PERF.md).
     Decisiones de Martin del 08-oct en [PLANES.md §11](PLANES.md): bundle aceptado, sobrevivientes de `programs.ts`
     se quedan, R-LEGACY se deja; Facturación e ingresos por rol entraron en SR.
   - **SR ✅** (`5811ea2`; **M4 `20261009120000_rooms`**, solo en local): salas y consultorios (arriba,
     §SR). Evidencia en [AUDIT.md §Ronda 19](AUDIT.md). **Decisión para Martin:** bundle de `/agenda` y
     `/configuracion` sobre el criterio de +1 kB (recomendado aceptar; mejora en C1).
   - **SV ✅** (`d70513a`; **M5 `20261013120000_reception_call_realtime`**): Sala de Espera en
     vivo (arriba, §SV). Evidencia en [AUDIT.md §Ronda 20](AUDIT.md). Pendiente de Martin: R1-R4 / V1-V7
     ([EXTERNAL-CONFIG.md §3.1](EXTERNAL-CONFIG.md)).
   - **IAM ✅** (14-oct; **M6 `20261014120000_identity_access`**, solo en local): arriba, «Bloque IAM — estado».
   - **BO ✅** (14-oct; **M7 `20261015120000_platform_backoffice`**, solo en local): abajo, «Bloque BO — estado».
   - **EV1 ✅** (14-oct, **sin migración**): Clínica general sin copy de kinesiología, gráfico del dashboard, ILIKE
     escapado, `readonly-residual-actions` cerrado. Evidencia en [AUDIT.md §Ronda 23](AUDIT.md); QA en [QA.md §EV1](QA.md).
   - **Siguiente:** el orden de §20 (arriba: 0 → PL → EV2 → VX → ES4 → PF → DIR). ES4 comparte con SV solo `authz-matrix.test.ts` y `package.json` (por handoff).
   - **No se usa `classifyBatchInstant`** (colapsa "bloqueado" y "superposición" en "sobreturno"): va `classifyPlanRows`
     (`lib/availability/plan.ts`, ADR-003).
3. **Go-live:** hecho el 14-oct con migraciones incrementales sobre la base viva (prod = datos demo; **sin reset ni
   staging**, decisiones del 14-oct, [GO-LIVE-PASO-A-PASO.md](historico/GO-LIVE-PASO-A-PASO.md)). Desde ahí cada migración nueva
   (M6, M7…) va con precheck → backup → `db:prod:deploy` ([MIGRACIONES-RUNBOOK](MIGRACIONES-RUNBOOK.md)).
4. **C1 perf** (en paralelo cuando haya lugar): payload de /agenda (~1 MB/semana), batch y `createBooking` en una
   tx, `weekOccupancy`, bundles sobre presupuesto, harness de EXPLAIN con literales (PERF.md §B4.6).
5. Contract posterior a B-pre (migración propia, después del go-live; con el reset se puede adelantar si Martin lo
   decide): `Service.practitionerId`,
   prefijo `[SOBRETURNO]`, `Tenant.businessHours*`, `lib/booking-schedule.ts`.

**Decisiones para Martin** (con recomendación):
- `patientCondition` ya no se ve en el drawer ni en Lista con la proyección liviana → **aceptar** (es clínico y
  pesaba en la carga de la semana).
- ~~(C0) El profesional de un usuario BILLING aparece en "cualquier profesional" y en la agenda~~ → hecho en IAM-2e/4b.
- `billing.manage` no está en PRACTITIONER → decidir antes de exigirlo en cobros si el profesional cobra en el
  consultorio (ninguna action de cobro lo exige; desde SR decide quién ve los ingresos de todo el consultorio,
  SR-D5I).
- Zoom por usuario (`agendaPrefs.zoom`) vs `Tenant.agendaSlotMinutes` para Día/Semana → C1; recomendado: el del
  usuario manda, el del tenant es el default.
- Las 14 decisiones tomadas por el dev senior en B-pre (bloqueo blando para el staff y duro en turnero/Planes;
  fuera de horario solo avisa; recepción con timestamps; mensual = mismo día ajustado; cupo profesional +
  servicio; PS sobre Service; insurer/servicio nuevo habilitado para todos; candado "todos" = una fila null;
  telemedicina por turno; sin feriados automáticos; precio por plan → D; seed del benchmark solo nombres; vista
  Por profesional para todos; prototipo no bloqueante) quedan revisables. Lo que Martin apruebe o cambie se asienta en
  el §9 del plan vigente.

**Hallazgos nuevos de B-pre** (filas en [AUDIT.md §2 "Hallazgos de B-pre"](AUDIT.md)): C1 perf (payload, batch,
`createBooking`, `previewRecurrence` mensual, `weekOccupancy`, bundles, harness EXPLAIN, `Coverage.patientId`),
C1 (zoom en Día/Semana, `StatusTag`/`fmtMoney` duplicados), C (`.booking-body`, texto fijo del turnero,
`PUBLIC_OVERLAP_LOOKBACK_MS`), C0 (login de Secretaria sin Practitioner), curado del catálogo (37 siglas ambiguas,
Sancor 1000/1500, especialidades de Mendoza). `cupo-1-toctou` quedó cerrado en agenda y turnero.

### Bloque IAM — estado (14-oct-2026)

Planning: plan vigente §19.4 (contratos C-IAM1..7, decisiones IAM-D1..D12 y 2/6 de Martin). Lo motivó el QA de Martin
en prod (§19.1): invitaciones con la plantilla de Supabase y link a localhost, `/signup?invite=` que no mandaba nada,
sin «Secretario/a» y un bucle de redirecciones.

| Ola | Qué | Estado |
|---|---|---|
| **IAM-0** | 0a hotfix ILIKE [A] ∥ 0b mails (`lib/email/*`, Resend, mailpit) ∥ 0c roles y acceso puro ∥ 0d puerto de Auth admin + fake de GoTrue | ✅ `f53de55` |
| **IAM-1** | **M6** `identity_access` (sola): `Practitioner` por consultorio, suspensión, campos de invitación, `EmailLog` | ✅ `972359f` (solo local) |
| **IAM-2** | 2a invitaciones ∥ 2b `/invite` + activación ∥ 2c auth server (`/auth/confirm` anti-escáner) ∥ 2d pantallas ∥ 2e Secretaria fuera de agenda | ✅ `67521e7` |
| **IAM-3** | 3a acceso sin bucles (`/sin-acceso`, `/elegir-consultorio`) ∥ 3b selector ∥ 3c portal con magic link | ✅ `b8762a8` |
| **IAM-4** | 4a actor sin profesional ∥ 4b superficies de agenda ∥ 4c administración del equipo | ✅ `d83efa8` |
| IAM-5 (opcional) | webhook de Resend (entregado/rebote) | ⏳ no entró en BO; sigue abierto (`email-log-sin-webhook-entrega`) |

Evidencia en [AUDIT.md §Ronda 21](AUDIT.md); arquitectura en [ARCHITECTURE.md §Identidad y acceso + ADR-007/008](ARCHITECTURE.md);
seguridad en [SECURITY.md §18](SECURITY.md); QA en [QA.md §Identidad y acceso](QA.md); prod en
[MIGRACIONES-RUNBOOK «M6 en prod»](MIGRACIONES-RUNBOOK.md). **Pendiente de Martin:** dominio + Resend + variables + URL
Configuration de Supabase y los dos scripts de diagnóstico ([EXTERNAL-CONFIG.md §0.4](EXTERNAL-CONFIG.md)); M6 y los
prechecks en prod.

### Bloque BO — estado (14-oct-2026)

Planning: plan vigente §19.5 (contratos C-BO1..9, defaults BO-D1..D11 de §19.10, decisión 3 de Martin para el soporte).

| Ola | Qué | Estado |
|---|---|---|
| **BO0** | **M7** `platform_backoffice` (sola): estado del consultorio, registro de plataforma, soporte, alias de slug | ✅ `a02137e` (solo local) |
| **BO1** | A acceso calculado y solo lectura ∥ B doble auditoría y entitlements ∥ C catálogo de planes y cupos ∥ D health, beacon de errores, robots/sitemap | ✅ `0d058bb` |
| **BO2** | A alta de consultorio ∥ B equipo y cupos ∥ C usuarios y salud ∥ D ciclo de vida y superficies públicas ∥ E soporte ∥ F catálogo al registro | ✅ `39299b1` |
| **BO3** | A grupo `(platform)` y shell ∥ B consultorios ∥ C equipo ∥ D usuarios y salud ∥ E auditoría y sistema ∥ F lado del consultorio | ✅ `b97da5b` + `280c96f` |
| **BO4** | MFA TOTP de superadmin, re-verificación, rate limit por acción, CSP enforced en Plataforma | ✅ `c60014f` |
| **BO5** | A cron ∥ B mantenimiento ∥ C export del consultorio | ✅ `c60014f` |

Evidencia en [AUDIT.md §Ronda 22](AUDIT.md); arquitectura en [ARCHITECTURE.md §Back-office + ADR-009..015](ARCHITECTURE.md);
seguridad en [SECURITY.md §19](SECURITY.md); QA en [QA.md §BO](QA.md); prod en
[MIGRACIONES-RUNBOOK «M7 en prod» y «Deploy de BO»](MIGRACIONES-RUNBOOK.md). **Pendiente de Martin:** M7 en prod,
variables nuevas y `CRON_SECRET` ([EXTERNAL-CONFIG.md §0.5](EXTERNAL-CONFIG.md)), enrolar MFA y pasar a `enforce` antes de
usar soporte, plan o cupo del cliente vivo, y cuándo pasar `TENANT_ACCESS_ENFORCEMENT` a `enforce`.

## Estado de ejecución — cómo leer las marcas

Cada ola/sesión lleva una marca, verificada contra
[AUDIT.md §Estado de ejecución](AUDIT.md) (rondas 1-9) **y contra el código real**.

| Marca | Significa |
|---|---|
| ✅ **hecho** | entregado y verificado en código, con gate automático verde (`tsc` + `next build` + `vitest`) |
| 🟡 **parcial** | entregado a medias, **o** completo en código pero pendiente de un paso del dueño (flip de prod, migración, cuenta externa) |
| ⏳ **pendiente** | no empezado |

> ⚠️ **✅ no significa "QA firmado".** El gate automático lo corre el agente; el **QA manual es del
> dueño** y vive en [QA.md](QA.md) (una sección por ronda). Una sesión puede estar ✅ en código y
> todavía tener su checklist de QA sin tildar.

*Última pasada de marcado: **2026-10-01**, sobre las rondas 1-13 (Bloque A2/A3 y B-pre).*

## Cómo se pilotea una sesión

- **Un tema por sesión.** Objetivo único, verificable.
- **Ownership disjunto.** Dentro de una **ola**, cada sesión es dueña de un set de archivos que no
  se superpone con las demás → se corren en paralelo. Sesiones que tocan el mismo archivo van
  **seriadas** (misma ola, orden explícito).
- **Gate implícito de toda sesión:** `npx tsc --noEmit` + `npx next build` verdes. QA de timezone
  **siempre con `TZ=UTC`** (Docker o preview de Vercel) para reproducir prod — en dev AR-local los
  bugs de fecha se esconden.
- **Preserve = contrato.** El prompt de cada sesión debe incluir los patrones a preservar de su área
  ([AUDIT.md §5](AUDIT.md)). No "arreglar" lo que es intencional.
- **Migraciones serializan.** El `buildCommand` de Vercel auto-migra (`prisma migrate deploy`): dos
  ramas paralelas con migraciones = conflicto de deploy. Toda sesión con migración encabeza su ola,
  sola.
- **Referencias:** cada sesión lista los **slugs** de [AUDIT.md](AUDIT.md) que cierra.

---

## ETAPA 1 — MVP pre-producción · ✅ hecho (rondas 1-2)

Objetivo de corte: cerrar los bugs QA de agenda, anclar el dinero, y dejar la red mínima
(CI + boundaries + rate-limit real) para no meter regresiones. Ver **Checklist de corte** al final
de la etapa.

> **Estado:** las 5 olas están entregadas en código (Rondas 1 y 2 del AUDIT). Lo que queda abierto
> de la etapa es **de bucket C / del dueño** (Upstash, credenciales MP de prod, branch protection,
> DSN de Sentry) y el **QA manual** de [QA.md](QA.md) Rondas 1-2.

### Ola 1.0 — Fundaciones (3 sesiones en paralelo) · ✅ hecho (Ronda 1)

**`ci-gate-minimo`** ✅ — CI (typecheck + build) como required check + vitest capa-1 sobre helpers YA
correctos, para congelar la fundación antes de tocar fechas.
- Cierra: `no-ci-triple-gate` (creación), `c2-no-tests-ci` (paso 1), `no-test-suite` (capa 1).
- Own: `.github/workflows/**`, `vitest.config.ts`, `tests/unit/**`, `package.json`.
- Tests capa-1: `lib/datetime-ar.ts`, `lib/format.ts`, `resolveBookingCopagoCents`.
- Gate: CI verde en PR de prueba; branch protection en `main`; `npm test` local pasa.
- Dep: —
- **Verificado:** `.github/workflows/ci.yml` (typecheck → `npm test` → build, fast-fail) +
  `tests/unit/{datetime-ar,format,copago}.test.ts`. La **branch protection en `main` la activa el
  dueño** en GitHub (no es código).

**`error-loading-boundaries`** ✅ — Boundaries por route-group + 404/403 en español con retry.
- Cierra: `sin-error-loading-boundaries`, `sin-not-found-403-custom`.
- Own: `app/global-error.tsx`, `app/(app|booking|portal)/error.tsx`, `app/not-found.tsx`,
  `app/(app)/{agenda,pacientes,dashboard}/loading.tsx`.
- Gate: QA con throw simulado → pantalla en español + `reset()` funciona.
- Dep: —
- **Verificado:** `app/global-error.tsx`, `app/not-found.tsx`, `error.tsx` en los 3 route-groups
  (`(app)`, `(portal)`, `(booking)`), `loading.tsx` en agenda/pacientes/dashboard. **403 custom
  quedó diferido** (solo se entregó el 404).

**`login-error-feedback`** ✅ — Threadear `searchParams.error` a `LoginScreen` + banner.
- Cierra: `login-sin-feedback-error`.
- Own: `app/(auth)/login/page.tsx`, `components/screens/login-screen.tsx`.
- Gate: QA credenciales inválidas → banner; login válido sin banner.
- Dep: —

### Ola 1.1 — Bugs QA de agenda (3 tracks paralelos; serial dentro de cada track) · ✅ hecho (Ronda 1)

> ⚠️ **Ojo con `booking-concurrencia`:** la idempotencia determinística que se entregó acá **se
> revirtió en la Ronda 6** — sobrescribía turnos (pérdida de datos). Hoy la defensa es *key del
> cliente* + índice único parcial en DB. Ver "Entregado fuera de plan" más abajo.

> Resuelve la colisión de ownership: **un solo track por archivo grande**.

**Track A — dueño de `agenda-client.tsx`:**

**`fix-timeline-oncreate`** ✅ — Matar `bookings[0]?.scheduledFor ?? new Date()` + `setHours` +
`toISOString`; threadear `todayKey` a TimelineView; construir `baseIso` con `localToARIso`. Verificar
que WeekGridView no repita el patrón.
- Cierra: `timeline-oncreate-wrong-day-hour`, `agenda-client-emptyslot-sethours`.
- Own: `components/agenda/agenda-client.tsx`.
- Gate: QA `TZ=UTC` — click en slot de un día sin turnos precarga **ese** día y **esa** hora.
- Dep: `ci-gate-minimo`.

**`agenda-visibilidad-statustag`** ✅ — Turnos fuera de business-hours / a la media hora visibles
(overflow o expansión de ventana); StatusTag exhaustivo por estado (patrón de `booking-drawer:676`)
+ labels unificados; usar `formatARS` en el archivo.
- Cierra: `turnos-fuera-de-horario-o-media-hora-no-visibles`, `statustag-no-exhaustivo`,
  `statustag-label-drift`, `formateadores-moneda-duplicados` (parte agenda).
- Own: `components/agenda/agenda-client.tsx`.
- Gate: QA — turno 21:30 y turno :30 visibles; estados con label correcto.
- Dep: `fix-timeline-oncreate` (mismo archivo, serial).

**Track B:**

**`fix-public-booking-tz`** ✅ — Slots públicos como instantes AR (`localToARIso` para slot/dayStart/
dayEnd, `toARDow`, label con tz AR); "hoy"/navegación del wizard en AR; diferenciar "esperá"
(rate-limit) de "sin horarios" **sin** filtrar densidad de agenda.
- Cierra: `public-booking-slots-host-tz`, `public-booking-wizard-today-utc`, `public-slots-ratelimit-vacio`.
- Own: `lib/public-booking.ts`, `components/booking/public-booking-wizard.tsx`.
- Gate: QA preview UTC — slot "08:00" aparece 08:00 en la agenda del kine; choques en ventana AR.
- Dep: `ci-gate-minimo`.

**Track C — dueño de `lib/bookings.ts`:**

**`fix-bookings-tz`** ✅ — `suggestNextFreeSlot` con `toARDow`/`toARHour` (dejar redondeo 15 min);
`getDayCounts` agrupando por `toARDateKey`.
- Cierra: `suggest-next-free-slot-host-tz`, `getdaycounts-utc-slice`.
- Own: `lib/bookings.ts`.
- Gate: QA `TZ=UTC` — sugerencia dentro de horario AR, respeta sáb/dom.
- Dep: `ci-gate-minimo`.

**`booking-concurrencia`** ✅ *(reemplazado en Ronda 6 — ver nota de la ola)* — `idempotencyKey` determinística + `upsert` (replicar
`public-booking:314-328`) en `createBooking` y `createBookingsBatch`; `orderBy` en el clash-check;
optimistic lock en `setBooking*Paid`. **No** agregar unique/exclusion (rompe sobreturno).
- Cierra: `booking-overlap-race-no-cas-no-unique`, `conflict-findfirst-sin-orderby`,
  `booking-paid-toggles-no-optimistic-lock`, `batch-create-overlap-race-and-no-rls` (parte idempotencia).
- Own: `lib/bookings.ts`.
- Gate: QA — doble-click en "Crear turno" produce UN turno; sobreturno forzado sigue funcionando.
- Dep: `fix-bookings-tz` (mismo archivo, serial).

### Ola 1.2 — Sweep de timezone restante (3 en paralelo, archivos disjuntos) · ✅ hecho (Ronda 1)

**`tz-dashboard`** ✅ — KPIs hoy/semana/mes al día AR; mini-calendario y campana en AR.
- Cierra: `dashboard-buckets-utc`, `mini-calendar-days-getdate-utc`, `dashboard-page-getmonth-utc`,
  `mini-calendar-today-browser-tz`, `notifications-bell-no-tz`.
- Own: `lib/dashboard.ts`, `app/(app)/dashboard/page.tsx`, `components/dashboard/**`.

**`tz-vistas`** ✅ — Bucket "Hoy" de Seguimiento anclado en AR + displays con tz AR en seguimiento,
búsqueda global (+ date-link con `toARDateKey`), portal, listado pacientes, session-detail.
- Cierra: `seguimiento-today-bucket-and-display`, `search-booking-toLocale-no-tz`,
  `portal-session-date-no-tz`, `pacientes-lastvisit-no-tz`, `session-detail-no-tz`.
- Own: `app/(app)/seguimiento/page.tsx`, `lib/search.ts`, `app/(portal)/portal/c/[slug]/page.tsx`,
  `app/(app)/pacientes/page.tsx`, `components/seguimiento/session-detail.tsx`.

**`tz-server-exports`** ✅ — Ventana semanal del export ICS en AR; `startDate` de planes anclado a
medianoche **AR**.
- Cierra: `ics-export-week-window-host-tz`, `plan-startdate-utc-midnight`.
- Own: `app/api/agenda/export/route.ts`, `lib/diagnosis.ts`.

Gate de las tres: QA `TZ=UTC` por vista (checklist de [TESTING.md](TESTING.md)). Dep: ninguna dura.

### Ola 1.3 — Dinero (serial por schema) + pacientes (paralelo) · ✅ hecho (Ronda 2)

**`payment-amount-anclado`** ✅ *(migración — encabeza la ola)* — `Payment.expectedAmountCents`; crear
la fila `Payment` en **ambos** checkouts al generar la preferencia; webhook compara contra el monto
anclado y persiste `Payment FAILED` en mismatch (no perder traza); mover el chequeo de idempotencia
dentro de la tx; validar `practitionerId ∈ tenant` en checkout.
- Cierra: `c3-payment-amount`, `mp-webhook-idempotency-check-outside-tx`, `checkout-practitionerid-sin-validar`.
- Own: `prisma/schema.prisma`, `prisma/migrations/**`, `lib/mercadopago.ts`,
  `app/api/booking/checkout/route.ts` (eliminada en A0b), `lib/public-booking.ts` (solo bloque payment).
- Gate: QA sandbox MP — pago OK → PAID; edición de precio en vuelo → `Payment FAILED` registrado.
  **Preservar** firma HMAC/replay/redact.
- Dep: `fix-public-booking-tz` (public-booking.ts, ola previa), Upstash/MP sandbox (EXTERNAL-CONFIG).

**`delete-guard-booking`** ✅ *(migración — serial tras la anterior)* — `Payment.onDelete → Restrict` +
`deleteBooking` rechaza si existe `Payment` o `paymentStatus ∈ {AUTHORIZED,PAID,REFUNDED}`.
- Cierra: `booking-hard-delete-payment-cascade` (**crítica**).
- Own: `prisma/schema.prisma`, nueva migración, `lib/bookings.ts`.
- Gate: QA — borrar turno pagado da error claro; sin pago se borra normal.
- Dep: `payment-amount-anclado` (schema serial), `booking-concurrencia` (bookings.ts).

**`patients-integridad`** ✅ *(paralelo, archivos disjuntos)* — Gate de rol OWNER/ADMIN en
`deletePatient` y `deleteProgram`/`deleteSession`; decrement atómico de `totalSessions`; schema zod
compartido para `setPatientCoverage`. **No** tocar el type-to-confirm existente.
- Cierra: `patient-hard-delete-cascades-hc` (gate), `program-session-hard-delete` (gate),
  `session-totalsessions-read-modify-write`, `coverage-sin-schema-zod`.
- Own: `lib/patients.ts`, `lib/validation.ts`.
- Gate: QA — PRACTITIONER no puede hard-delete; cobertura inválida rechazada con error de campo.

**`money-input-parser`** ✅ *(paralelo)* — `parseARS` en `lib/format.ts` (formato AR: miles ".",
decimal ",") + componente `MoneyInput` compartido; reemplazar los `Number()*100`. Fundación del
módulo contable de Etapa 3.
- Cierra: `money-input-sin-parser-ar`.
- Own: `lib/format.ts`, `components/ui/money-input.tsx` (nuevo), y los call-sites
  `configuracion-client.tsx:565,778,779` + `agenda-client.tsx:218` — **coordinar** con el track A de
  Ola 1.1 si sigue abierto (mismo `agenda-client.tsx`): serial, no paralelo.
- Gate: unit de `parseARS` ("1.500,50" → 150050 cents); QA de inputs de precio/copago.

### Ola 1.4 — Hardening de runtime/config · ✅ hecho (Ronda 2, salvo Sentry 🟡)

**`headers-seguridad`** ✅ — CSP (arrancar `Report-Only`) + headers estándar; `allowedOrigins` de
server actions por env para prod.
- Cierra: `sin-headers-seguridad-csp`, `serveractions-allowedorigins-localhost`.
- Own: `next.config.mjs`.
- Gate: `curl` de headers en preview; app funciona con CSP report-only sin violaciones propias.

**`sentry-observabilidad`** 🟡 *(SDK real instalado en A3b-S-obs, 30-sep; falta el DSN del dueño)* *(serial tras headers — mismo next.config.mjs)* — `@sentry/nextjs` en
modo no-op (gate de activación = `SENTRY_DSN`, patrón listo-para-activar); `logger.warn` en los
catches de `notifications-internal` y `audit-extension`; audit de lectura PHI con `waitUntil`/await
para que no se pierda en freeze serverless.
- Cierra: `m1-sentry-no-wired`, `sentry-no-cableado`, `m2-silent-catches`, `audit-fire-and-forget`.
- Own: `lib/logger.ts`, `lib/notifications-internal.ts`, `lib/audit-extension.ts`,
  `instrumentation.ts`, `sentry.*.config.*`, `package.json`, `next.config.mjs`.
- Gate: build sin DSN = no-op limpio; con DSN de prueba un error llega a Sentry.
- Dep: `headers-seguridad`, cuenta Sentry (EXTERNAL-CONFIG).

**`configuracion-ux`** ✅ *(paralelo)* — Reemplazar `window.confirm/alert` por `useConfirm`/
`ConfirmDialog` in-house; toast de éxito al guardar datos del consultorio.
- Cierra: `native-confirm-alert`, `basics-sin-feedback-exito`.
- Own: `components/configuracion/configuracion-client.tsx`.

**`password-policy`** ✅ *(paralelo)* — Mínimos de complejidad en el zod de auth + config Supabase.
- Cierra: `password-sin-complejidad`.
- Own: `lib/auth.ts` (+ setting Supabase, EXTERNAL-CONFIG).

**`invitation-token-hash`** ✅ *(paralelo)* — Hashear el token de `Invitation` (guardar digest, comparar
por hash) en vez de guardarlo en claro.
- Cierra: `invitation-token-en-claro`.
- Own: `lib/invitations.ts`, `app/invite/[token]/**`, migración (columna del digest — **serial** si
  cae en la misma ronda que otra migración).

### Checklist de corte a producción — Etapa 1 (cliente único)

**Bloqueantes** (no hay corte sin esto):

| # | Ítem | Depende de | Estado |
|---|---|---|---|
| 1 | Rate-limiting distribuido en superficies públicas (Upstash env en Vercel) | **Upstash (C)** | 🟡 código endurecido en A3a (30-sep); env de Upstash ⏳ dueño |
| 2 | `MP_WEBHOOK_SECRET` + credenciales MP prod seteadas | **MP (C)** | ⏳ dueño |
| 3 | Monto de pago anclado + `Payment FAILED` en mismatch | `payment-amount-anclado` | ✅ |
| 4 | `deleteBooking` no destruye `Payment` (Restrict + guard) | `delete-guard-booking` | ✅ |
| 5 | Doble-submit de turno neutralizado (idempotency determinística) | `booking-concurrencia` | ✅ *(re-implementado en Ronda 6: key del cliente + índice único parcial; la key determinística pisaba turnos)* |
| 6 | Bugs QA de agenda cerrados y verificados con `TZ=UTC` | Olas 1.1-1.2 | 🟡 código ✅ · QA `TZ=UTC` del dueño pendiente |
| 7 | Headers de seguridad + `allowedOrigins` prod (CSP al menos report-only) | `headers-seguridad` | ✅ (CSP en Report-Only) |
| 8 | Sentry cableado (no-op sin DSN acepta corte; DSN real dentro de la semana) | `sentry-observabilidad` + Sentry (C) | 🟡 `@sentry/nextjs` instalado en A3b (30-sep, no-op sin DSN); falta `SENTRY_DSN` del dueño |
| 9 | Error/loading/404 en español con retry | `error-loading-boundaries` | ✅ (403 custom diferido) |
| 10 | Login con feedback de error | `login-error-feedback` | ✅ |
| 11 | CI typecheck+build como required check + branch protection | `ci-gate-minimo` + Vercel (C) | 🟡 workflow ✅; **branch protection la activa el dueño** |
| 12 | Checklist de QA manual versionado, corrido completo en preview UTC | [TESTING.md](TESTING.md) | 🟡 versionado ✅ ([QA.md](QA.md)); la corrida completa es del dueño |
| 13 | Gate de rol en hard-deletes (paciente/programa/sesión) | `patients-integridad` | ✅ (desde A2 el borrado definitivo de paciente no existe: solo Archivar) |
| 14 | Verificado: bucket Supabase `patient-files` **privado**; `.env` prod fuera de git (rotar si estuvo expuesta) | **Supabase (C)** | ⏳ verificación del dueño |
| 15 | Sin datos fabricados en prod (`KINESOFT_ALLOW_DEMO_ACTOR` unset en Vercel) | verificación | ⏳ verificación del dueño |
| 16 | Logging sin PII/secretos (`redactPayload` ya existe) | verificación | ✅ código (`lib/mercadopago.ts#redactPayload`) |
| 17 | Inputs de dinero con parser AR estandarizado | `money-input-parser` | ✅ `parseARS` en `lib/format.ts` + call-sites; desde A2b (30-sep) además el componente `MoneyInput` (el `type=number` con step 100 bloqueaba copagos de $50) |

**Diferido-con-gate** (registrado en el tracker de abajo): RLS real, suite de integración/E2E,
guard estático, password policy reforzada, email transaccional propio, APM, legal (Ley 26.529),
env fail-fast total.

---

## ETAPA 2 — Producción SaaS · 🟡 en curso (rondas 3-9)

Objetivo de corte: un consultorio distinto al demo puede **onboardearse, pagar su plan, operar con
varios profesionales y pacientes con cuenta**, con aislamiento real (RLS) y una suite de tests que
protege las costuras de dinero y PHI.

### Ola 2.0 — Split de archivos gigantes (foundation-first, 4 en paralelo) · ✅ hecho (Ronda 3)

Va **primero**: multi-profesional, realtime, soft-delete y el timeline de HC necesitan tocar estos
archivos; trocearlos antes evita que 3 agentes choquen en un archivo de 2000+ líneas. Regla: **cero
cambio de comportamiento** (QA visual + tsc).

- ✅ **`split-agenda-client`** — `components/agenda/**` (2180→338; `agenda-utils.ts`, `booking-modal.tsx`,
  `booking-drawer.tsx`, `controls.tsx`, `views/{timeline,week-grid,week-strip,list}-view.tsx`).
- ✅ **`split-patient-profile`** — `components/patients/**` (2341→181; `profile/**`) + `formatARS`
  consolidado + `provider-value-inline-bulk-select` no reapareció.
- ✅ **`split-diagnostico-screen`** — `components/diagnostico/**` (1627→231; `labels.ts`,
  `assign-plan-modal.tsx`, `body-map-panel.tsx`, `refinement-panel.tsx`, `right-stack.tsx`).
- ✅ **`split-configuracion-y-wizard`** — `components/configuracion/{controls.tsx,panels/**}` (1636→52).
- Cierra: `h2-oversized-components`, `deuda-archivos-grandes`. Dep: Etapa 1 completa.
- **Verificado en el árbol**: los 4 directorios por feature existen y los archivos raíz son shells.

### Ola 2.1 — Testing completo + extracción + guards · 🟡 parcial (Ronda 3)

- 🟡 **`extraccion-logica-pura`** — Se extrajo lo que habilitaba tests concretos: `lib/copago.ts`
  (`resolveBookingCopagoCents`), `components/agenda/agenda-utils.ts`, `lib/booking-capacity.ts`
  (`patientDayStatus`, Ronda 6). **Falta** el barrido completo de los módulos `"use server"`
  (`sessions.ts`, `dashboard.ts`, `visibility.ts`). Cierra parcialmente `logica-en-use-server-y-cliente`,
  `export-type-en-use-server`. Dep: Ola 2.0.
- 🟡 **`suite-integracion`** — ✅ fábrica de tenant efímero (`tests/helpers/tenant-factory.ts`) +
  tripwire de aislamiento cross-tenant (`tests/integration/rls-isolation.test.ts`, verde con el rol
  `kinesoft_app`). **Falta:** impersonación, test automatizado de concurrencia de booking (hoy se
  verificó con repro manual contra la DB), migrar los scripts ad-hoc. El **E2E Playwright** entró
  con OPS-6 (Tanda B, 18-oct; job de CI no bloqueante). Cierra parcialmente `no-test-suite`, `c2-no-tests-ci`,
  `sin-test-tripwire-aislamiento`; sigue abierto `scripts-adhoc-como-tests`.
- 🟡 **`ci-pipeline-completo-y-guard`** — ✅ existe `scripts/guard-tenant-isolation.mjs` + el script
  `npm run guard:isolation`, y corre verde (Rondas 7-8). ⚠️ **NO está cableado en
  `.github/workflows/ci.yml`**: el workflow corre typecheck → unit → build, sin el guard ni
  `test:integration`, y sin coverage ratchet. Cierra parcialmente `no-static-security-guard`.
  Dep: `suite-integracion`.

### Ola 2.2 — RLS wholesale (SERIAL — no dejar estado intermedio) · 🟡 código completo + verde en LOCAL · **flip de PROD pendiente del dueño** (Ronda 4)

> Workstream acoplado (§0 de AUDIT). Requiere el tripwire de `suite-integracion` **antes**, para
> detectar qué módulo rompe al forzar RLS.

> 🟡 **Leer antes de dar esto por cerrado.** RLS está **completa en código y verificada en LOCAL**
> (Docker, rol `kinesoft_app` sin BYPASSRLS, tripwire de aislamiento en verde). **PROD sigue
> corriendo con BYPASSRLS**: el flip (correr `prisma/roles.supabase.sql` en Supabase + cambiar
> `DATABASE_URL` al rol app, dejando `DIRECT_URL`/canal service como owner) **es del dueño y no está
> hecho**. Hasta ese flip, el `where tenantId` de la app sigue siendo la única autoridad en prod.

- 🟡 **`rol-db-sin-bypassrls`** — ✅ local: `prisma/roles.local.sql` crea `kinesoft_app`
  (`NOSUPERUSER NOBYPASSRLS`) + GRANTs + default privileges, y `.env.local` apunta la app ahí.
  ⏳ prod: `prisma/roles.supabase.sql` escrito pero **sin correr** (bucket C).
  Cierra `rls-bypassed-by-superuser-role` **en código**.
- ✅ **`cliente-tenant-unico-guc`** — `lib/rls.ts#runWithRls` es el **único** setter del GUC y
  `lib/db.ts` expone el canal dual (`prisma` con RLS / `prismaService` BYPASSRLS para las superficies
  sin Actor: webhook MP, booking público, auditoría). Cierra `runwithrls-solo-en-2-modulos`,
  `gettenantprisma-dead-code`, `batch-fuera-de-runwithrls`, `batch-create-overlap-race-and-no-rls`
  (parte RLS) y el residual de `h1-rls-optin`.
- ✅ **`policies-tablas-faltantes`** — migración `20260725120000_rls_policies` con
  `ENABLE`+`FORCE ROW LEVEL SECURITY` y policy `tenantId = app_current_tenant_id()` aplicada en loop,
  cubriendo PatientShare / PatientFile / Insurer / Invitation / PlanTemplate / Notification /
  DismissedReminder + las clínicas. **Decisión registrada:** `UserPreferences` y `Favorite` quedan
  **user-scoped** (el `where userId` es la frontera real), no con policy por tenant — así se esquiva
  el problema del `tenantId` nullable. `ExerciseMedia`/`ExerciseArticle` (Ronda 7) nacieron con
  `FORCE` + `SELECT USING(true)` **sin write** (solo escribe el canal service).
  Cierra `tenant-tables-sin-rls-ni-filtro`, `rls-coverage-gaps`.
- **Gate cumplido en local:** tripwire `rls-isolation` verde (INSERT cross-tenant rechazado por
  WITH CHECK) + guard sin drift. **Gate pendiente:** lo mismo contra prod, post-flip.

> ⚠️ `batch-fuera-de-runwithrls` es **latente**: hoy anda porque el rol bypassea RLS. Si se hace
> `rol-db-sin-bypassrls` sin `cliente-tenant-unico-guc`, "Múltiples turnos" pasa a fallar en
> silencio. Serializar estricto.

### Ola 2.3 — Multi-profesional completo · ✅ casi todo hecho (B-pre: matriz y agenda multi-profesional; IAM, 14-oct: multi-consultorio, roles, selector)

> **Actualizado 14-oct (IAM):** `Practitioner` es único por consultorio (M6), la cookie `kine_tenant` la escriben
> `/elegir-consultorio` y el selector, y Secretaria/Facturación entran sin profesional. Queda que `Actor` lleve el rol.

- ✅ **`practitioner-multi-tenant`** — IAM-1 (M6 `identity_access`, ADR-008). Cerró
  `practitioner-userid-unique-blocks-multitenant`.
- 🟡 **`capabilities-matrix`** — ✅ hecha en B-pre B1.7 (`lib/capabilities.ts` + `lib/authz.ts`, adoptada en
  settings/servicios/OS/pacientes/configuración y en la agenda). Falta en C0: que `Actor` lleve el rol (hoy se
  resuelve con `getMembershipRole`) y los gates de cobros (`billing.manage`). Cierra en parte
  `role-gating-disperso-sin-matriz-central`.
- ✅ **`roles-assistant-billing`** — IAM-0c/2e/4a: etiquetas, no reservables, entran sin `Practitioner`. Cerró
  `roles-assistant-billing-cosmeticos` y `secretaria-sin-practitioner`.
- ✅ **`tenant-switcher`** — IAM-3a/3b: `/elegir-consultorio` en cada login con 2+ consultorios + selector del sidebar.
- ✅ **`realtime-agenda`** — hecho en la corrida SV de B (14-oct): Broadcast privado por tenant y re-pedido con las
  actions de la página (no por cache-tags). Cerró `no-realtime-agenda-compartida` ([AUDIT §Ronda 20](AUDIT.md)).

### Ola 2.4 — Billing SaaS completo · 🔀 superada por PL (§20)

> **Superada por el bloque PL (15-oct).** El plan SaaS (`Tenant.saasPlan` + `SaasPlanConfig`, M8), los cupos, el cambio
> de plan con preview y el cobro **manual** (cargos, comprobantes, Plataforma → Facturación; ADR-016) los hizo PL. Mercado
> Pago (preapproval / débito automático) queda **diferido** por decisión de Martin. Lo de abajo es historia.

Regla de dominio: *cada consultorio paga su plan con límite de asientos; el tenant puede deslinkear
al kine; los profesionales no pagan.*

- ⏳ **`subscription-entitlements`** *(migración)* — **Verificado:** no existe `model Subscription` en el schema. Model `Subscription(tenantId, plan, mpPreapprovalId,
  status, currentPeriodEnd, seats)` + `tenantEntitlements()` leyendo `subscriptionStatus`/`trialEndsAt`.
  Cierra `plan-fields-inert-no-upgrade-no-enforcement`. Dep: `capabilities-matrix`.
- ⏳ **`mp-preapproval-webhook`** — Integración MP Preapproval separada del checkout de turnos; el
  webhook como **único** write-path de `Tenant.plan`/`subscriptionStatus`. Cierra
  `no-saas-billing-charge-clinic`. Dep: `subscription-entitlements`.
- ⏳ **`paywall-trial-ui`** — Upgrade/downgrade + gate en layout para `PAST_DUE`/`CANCELLED`/trial
  vencido. Dep: los dos anteriores.
- ⏳ **`seats-limits`** — Límites de asientos/uso por plan (cuenta `Practitioner` por tenant); deslinkeo
  de kine por el tenant. Cierra `no-seat-usage-limits`. Dep: `practitioner-multi-tenant` + `subscription-entitlements`.

### Ola 2.5 — Integridad restante + portal base · ⏳ pendiente

- 🔀 **`soft-delete-wholesale`** *(migración)* — **Lo cubre Planes M1** (`plans_booking_link`, P1-S10, escrita en ES2a):
  `archivedAt` en TreatmentProgram y Session, único parcial `(programId,index)` sobre las sesiones vivas (cerró
  `session-index-no-unique-constraint`) y RESTRICT en todo lo vinculado. Falta que las actions archiven en vez de borrar
  (I7, P2-S15: `hard-delete-plan-session`).
  `archivedAt` en Booking **no** entra (los turnos se cancelan, no se borran). Ver [PLANES.md](PLANES.md) §3.
- ⏳ **`copago-snapshot`** — *(decisión de producto)* persistir `copagoCents` al crear/completar el
  turno para que reemplazar cobertura no mute importes históricos. Cierra
  `retroactive-copago-on-coverage-replace`. Dep: `suite-integracion` (test de regresión de la
  escalera de precedencia — preservar `resolveBookingCopagoCents`).
- ⏳ **`files-magic-bytes`** — **Verificado:** `lib/files.ts` sigue sin sniffing de magic bytes. Validar magic bytes además del MIME declarado. Cierra `upload-sin-magic-bytes`.
  Own: `lib/files.ts`.

### Ola 2.6 — Cuentas de paciente + Portal v2 (feature A, mobile-first) · ✅ casi todo en PP (12-nov)

> Base existente: portal mobile-first (≤ 125 kB gz, bloqueante), invitación por email (el check-in EVA salió en CF, 30-oct). Regla de dominio:
> **una cuenta Paciente nunca puede ser Usuario de una clínica** (emails distintos, enforced).

> **12-nov:** PP ✅ en develop ([AUDIT «PP ✅»](AUDIT.md#pp-cierre)) cerró `patient-signup`, `patient-invite-poderoso`,
> `portal-turnos`, `portal-cuenta` y `oauth-extra` (Meta; Apple no hace falta para una PWA), y buena parte de
> `portal-hc-visible` (tratamiento, ejercicios compartidos y documentos). Queda `crud-usuarios-admin`.

- ✅ **`portal-userid-link`** *(migración/refactor)* — Migrar la auth del portal de match-por-email a
  `Patient.userId`. Cierra `portal-auth-por-email-no-userid`. Dep: Ola 2.2. *(Primera del bloque.)*
- ✅ **`patient-signup`**, **`patient-invite-poderoso`** (gestión del invitado + reclamo, matriz C-PP5),
  **`portal-turnos`** y **`portal-cuenta`** (sin contraseña: código) — PP, ADR-043/044.
- 🟡 **`portal-hc-visible`** — PP trae tratamiento, ejercicios compartidos y documentos; la HC no va al portal (EV2).
- ⏳ **`crud-usuarios-admin`** — Reset de password admin→miembro; CRUD de paciente/usuario desde el panel
  del tenant (y futuro owner panel). *(Se distingue de la config de portal del owner-organización,
  que es aparte.)*
- ✅ **`oauth-extra`** — Facebook en el portal (PP; consola en EXTERNAL-CONFIG §0.20). Apple no hace falta.
- Dep del bloque: Ola 2.2 (RLS/PHI), Ola 2.3 (roles).

### Ola 2.7 — Adjuntos en booking + Timeline de HC (features B y C) · ⏳ pendiente

- ⏳ **`booking-adjuntos`** — Upload en el wizard público **y** en el flujo autenticado (placas,
  recetas, informes, estudios previos, DICOM); sumar `application/dicom` + `.dcm` al allow-list; el
  mensaje descriptivo ya existe (`Booking.notes`). Cierra `dicom-fuera-de-allowlist`. **Gate:** magic
  bytes (`files-magic-bytes`) + decisión de virus-scan (`l2-no-virus-scan`) **antes** de habilitar
  upload de pacientes.
- ⏳ **`hc-timeline-profesional`** — Rediseño de `patient-profile` como **timeline clínico unificado**
  (hoy 9 tabs desorganizadas). Sesión dedicada. Dep: `split-patient-profile` → **✅ dependencia
  cumplida en la Ronda 3** (`components/patients/profile/**`); esta sesión está desbloqueada.
- ⏳ **`hc-portal-basico`** — Vista básica mobile del timeline para el paciente (lado paciente = lo
  esencial por ahora).

### Ola 2.8 — Plataforma de soporte + owner panel (feature D) · 🟡 parcial (Rondas 7-8)

> **Se adelantó fuera de plan.** `owner-panel` ya **no** es "concepto nuevo sin empezar": la
> identidad superadmin y el panel de Plataforma se entregaron en la Ronda 7 y se profundizaron en la
> Ronda 8. Lo que falta es la mitad de **soporte** (tickets, contacto, impersonación).

- ⏳ **`ticket-model`** *(migración)* — Modelos `Ticket`/`Report` + reporte de error in-app por
  usuarios. Captura errores internos y de página que hoy se pierden. **Verificado:** no existe
  ningún `model Ticket`/`Report` en `prisma/schema.prisma`.
- 🟡 **`owner-panel`** — Panel superadmin de **plataforma cross-tenant** con **authz propia**, aparte
  del `Role` tenant-scoped.
  - ✅ **Entregado (Ronda 7):** flag `UserProfile.isPlatformAdmin` (migración `platform_admin_flag`)
    → `Actor.isPlatformAdmin` + `requireSuperAdmin()`/`ForbiddenError` (`lib/session.ts:196`);
    guard de route-group `app/(app)/plataforma/layout.tsx` (no-admin → `redirect("/dashboard")`);
    entrada **"Plataforma"** en `components/layout/sidebar.tsx` (solo superadmin); rutas
    `/plataforma/ejercicios` y `/plataforma/tags`; script `scripts/set-platform-admin.ts`; escrituras
    del catálogo por el canal `prismaService` + `requireSuperAdmin`. Review adversarial de
    seguridad/authz **limpia**.
  - ✅ **BO (14-oct, «Bloque BO — estado»):** `requirePlatformAdmin` + grupo `app/(platform)` (reemplazan al
    `requireSuperAdmin` y al layout de arriba), vista cross-tenant completa (consultorios, equipo, usuarios, salud,
    auditoría, sistema) y **soporte** en lugar de impersonación (ADR-012).
  - ⏳ **Falta:** bandeja de **tickets** y de **mensajes de contacto** (C2).
  - ⏳ **Del dueño (prod):** correr las migraciones + `set-platform-admin` (dueño + cliente) y
    confirmar que `prismaService` apunta a `kinesoft_service` (BYPASSRLS).
- ⏳ **`landing-contacto`** — Form de contacto en la landing → bandeja del owner.
- 🟡 **`seo-analytics`** — `sitemap.ts`/`robots.ts` ✅ (BO1-D, cierra `sin-sitemap-robots`); falta metadata +
  GA/Google Business/Vercel Analytics (VX/C, mitad bucket C: cuentas/tags).

### Ola 2.9 — Onboarding + cierre de etapa · ⏳ pendiente

- ⏳ **`onboarding-pulido`** — Polish del self-serve (el stepper v1 ya existe desde A3c; el SMTP propio pasó a
  prerrequisito del deploy de A3). Dep: `paywall-trial-ui`.

**Checklist de corte E2 (adicional al de E1):**

| Ítem | Estado |
|---|---|
| RLS real forzado + tripwire verde | 🟡 verde en **local**; prod sigue en BYPASSRLS (flip del dueño) |
| Suite integración + E2E + concurrencia en verde | 🟡 tripwire de aislamiento + E2E Playwright (OPS-6, no bloqueante); falta el test de concurrencia |
| Guard estático en CI | 🟡 el guard existe y corre verde, pero **no está en el workflow** |
| Billing SaaS operativo con un tenant de prueba | ⏳ |
| Multi-profesional verificado (kine en 2 tenants) | ✅ en código (IAM, M6); QA en [QA.md §Identidad y acceso](QA.md) |
| Email transaccional propio con dominio verificado | ⏳ (bucket C) |
| Env fail-fast total | ⏳ |

### Entregado fuera de plan — waves de cliente (Rondas 5-9)

Estas rondas **no tienen ola en el roadmap**: salieron de QA del dueño y de pedidos del cliente, en
paralelo a Etapa 2. Se registran acá para que el roadmap no mienta por omisión. Detalle completo en
[AUDIT.md §Estado de ejecución](AUDIT.md) y checklists en [QA.md](QA.md).

| Ronda | Qué entregó |
|---|---|
| **Ronda 4** (2026-08-02) | ✅ Color por servicio (`Service.color`, 16 pastel) · mini-diagnóstico por turno (`Booking.title/description` con default desde `Patient.diagnosisTitle/Note`) · modales de carga → **drawers** · agenda día full-width · animaciones framer-motion + pulido del dashboard. *(Además de B2b/RLS en local, que sí es Ola 2.2.)* |
| **Ronda 5** (2026-08-02) | ✅ Leyenda de colores de servicio en la agenda usada como **filtro de resaltado** · diagnóstico + descripción visibles en el **portal público** de turnos · notificación al profesional cuando le **comparten un paciente** (`PATIENT_SHARED`) · **"Compartir turno"** por link `wa.me` + recordatorio imprimible (`components/agenda/recordatorio-turno.tsx`) · fixes de QA (autocomplete del patient-picker, card con `title \|\| description`). |
| **Ronda 6** (2026-08-02/03) | ✅ **Pérdida de datos cerrada (crítico funcional):** la `idempotencyKey` determinística pisaba turnos → reemplazada por key del cliente · **guard de paciente** (bloqueo de solape propio + confirmación suave para un 2º turno el mismo día, helper puro `patientDayStatus` testeado) · **backstop en DB**: índice único parcial `(tenantId,patientId,scheduledFor) WHERE patientId IS NOT NULL AND status <> 'CANCELLED'`, con `P2002` manejado en los 4 paths de escritura · fix del autofill de Chrome en 5 typeaheads. |
| **Ronda 7** (2026-08-02) | ✅ **Plataforma superadmin** (ver Ola 2.8) + **catálogo global de ejercicios**: CRUD con soft-delete, reps/sets opcionales + `durationSeconds`, `ExerciseMedia` (upload Supabase + YouTube nocookie) y `ExerciseArticle`, tags estructurados `MUSCLE_GROUP`/`DISCIPLINE` (backfill de 73 ejercicios en MUSCLE_GROUP/EQUIPMENT; **DISCIPLINE existe como kind pero no está sembrado**), lector `/biblioteca/[slug]` con markdown seguro. |
| **Ronda 8** (2026-08-03) | ✅ **Tabla admin del catálogo**: `listGlobalExercisesForAdmin` → `{rows,total}` con search debounced, filtros por tipo/plan/dificultad/archivados + tags, sort por columna y paginado offset · **preferencias por usuario** (`UserPreferences.catalogPrefs` + `sanitizeCatalogPrefs`) · **edit-in-place** del catálogo desde `/biblioteca` y `/terapia-manual` (`ExerciseDrawer` con `next/dynamic`) · **fix de hidratación** en `/seguimiento/[id]` (fecha formateada en server + `hour12:false`). |
| **Ronda 9** (2026-08-15) | ✅ **Refactor del timeline de agenda**: se eliminó el layout absoluto por columnas (`layoutBookings` y sus tests **borrados**) y se pasó a **layout en flujo** — cards bucketeadas por hora en un flex-wrap, hasta 5 por fila con ancho acotado (`CARD_MIN 186` / `CARD_MAX 280`), truncado con ellipsis + `title` como tooltip, y "+N" para expandir. Motivo: el posicionamiento absoluto hacía que cards de franjas contiguas se cruzaran. · **Anchos de drawers** subidos para que los formularios no scrolleen de costado (base 420→**480**; nuevo turno 460→**580**, nuevo paciente 480→**560**, editar paciente 520→**560**, ejercicio 480→**600**). |

| **Ronda 10** (2026-08-16) | ✅ Agenda con granularidad 30/60 min (`Tenant.agendaSlotMinutes`) y grilla compartida Día/Semana con filas Antes/Después · batch multi-turno con preflight (`dryRun`, «Crear todos / solo los libres», `BatchOutcome`) · solape del paciente confirmable · guard de aislamiento en CI · docs unificados en `.docs/`. |
| **Ronda 11** (2026-09-23/29) | ✅ Auditoría pre-producción completa → plan por bloques (arriba) · **A0b** operación segura (Preview no migra prod, guards en seeds/scripts, roles sin passwords, env fail-fast, ruta huérfana eliminada) · **A0c** docs al día. Ver [AUDIT.md §Ronda 11](AUDIT.md). |

---

## ETAPA 3 — Productiva final (épicas)

Grueso, no sesiones. Se detallan cuando el dueño baje la visión de cada una.

- **`definicion-ejercicios-maniobras`** — 🟡 **la mitad de EJERCICIOS ya se entregó (Rondas 7-8) —
  el gate quedó LEVANTADO para ejercicios.** Entregado y verificado en código: CRUD global del
  catálogo con soft-delete (`lib/exercises-admin.ts`), tags estructurados
  `MUSCLE_GROUP`/`DISCIPLINE` (backfill de 73 ejercicios en músculo/equipamiento; DISCIPLINE sin sembrar → Planes M1 siembra los 2 tags y S13x filtra por disciplina), `ExerciseMedia` (upload Supabase +
  YouTube nocookie + signed URLs) y `ExerciseArticle`, lector `/biblioteca/[slug]` con markdown
  seguro, tabla admin con búsqueda/filtros/orden/paginado y edit-in-place desde `/biblioteca` y
  `/terapia-manual`, gating de plan (FREE/STARTER = solo `isBasic`; PRO/ENTERPRISE = catálogo
  completo, `lib/plan-gating.ts`).
  ⏸ **Sigue con GATE la parte de MANIOBRAS + la visión clínica** (cómo se usan ejercicios y maniobras
  dentro de la guía de diagnóstico y de los planes): eso todavía necesita la sesión de visión con el
  dueño. Diferidos de la wave: dropear las columnas free-text, ejercicios-en-turno, planes.
- ⏳ **`guia-diagnostico-completa`** — Residual real de `h3-etapa2-stub`: UI de autoría
  `ConditionExerciseLink`, matching para custom conditions, templates condicionados, biblioteca de
  maniobras ampliada. Dep: la mitad **no** entregada de la épica anterior (maniobras + visión).
- ➡️ **`planes-v2`** — **Movido al Bloque B (2026-09-23)**, construido completo sobre B-pre: FK
  `Booking.programId/sessionId` (ADR-001 en ARCHITECTURE.md), `seriesId` pasa a ser id de tanda. Ya no es
  Etapa 3.
- ⏳ **`ia-local-clinica`** — IA local privada como asistente clínico sobre HC/EVA. Dep: Etapa 2
  completa (RLS real + tests, porque toca PHI). El schema se construyó como ground-truth para esto.
- ⏳ **`modulo-contable`** — Gastos/ingresos/métricas/beneficios sobre la base de `money-input-parser` +
  la facturación existente (copago/OS). Inputs validados y estandarizados para fórmulas precisas.
- ⏳ **`features-pro`** — Features gateadas por los entitlements de la Ola 2.4.
- ⏳ **`portal-self-service-avanzado`** — Cierre de `l1-portal-minimo` (autogestión completa del paciente).
  Prerrequisito: `l2-no-virus-scan` si habilita uploads de pacientes.
- ⏳ **`paciente-multi-consultorio`** — Rediseño de `Patient`/`PatientTenantLink`
  (`patient-tenancy-single-home-row`).

---

## Tracker de diferido-con-gates

Nada se difiere por omisión. Cada ítem se revisa al cierre de cada ola.

| Ítem | Gate de desbloqueo | Estado |
|---|---|---|
| RLS real (rol sin BYPASSRLS + GUC universal + policies) | Antes de onboardear el 2º tenant (Ola 2.2). Mientras: el `where tenantId` es la autoridad, documentado en AUDIT.md §0 | 🟡 **casi cerrado** — Ronda 4: rol `kinesoft_app` sin BYPASSRLS + `runWithRls` como único setter del GUC + canal dual `prismaService` + policies de la migración `20260725120000_rls_policies`, con tripwire de aislamiento **verde en local**. Único gate vivo: **el flip de PROD** (`prisma/roles.supabase.sql` + `DATABASE_URL` → rol app), que es del dueño |
| Suite integración/E2E + concurrencia + tripwire | Antes de abrir signup self-serve / 2º tenant (Ola 2.1) | 🟡 tripwire de aislamiento ✅ + fábrica de tenant efímero ✅ + E2E Playwright ✅ (OPS-6, 18-oct); falta el test automatizado de concurrencia |
| Guard estático de seguridad en CI | Junto con Ola 2.1-2.2 | 🟡 `scripts/guard-tenant-isolation.mjs` existe, tiene script npm (`guard:isolation`) y viene verde desde la Ronda 7. **Falta el paso en `.github/workflows/ci.yml`** — hoy se corre a mano |
| Password policy reforzada | Antes de signup público abierto (o `password-policy` en E1 si entra) | ✅ entró en E1 (Ronda 2) |
| Email transaccional propio (SPF/DKIM) | Antes de signup self-serve. **Desde A3c el signup exige email verificado: es prerrequisito del deploy de A3** (EXTERNAL-CONFIG §0.1) | ⏳ dueño |
| APM / query-perf (`m3-no-apm`) | ≥5 tenants activos O primer incidente de latencia p95 | ⏳ |
| Virus-scan de uploads (`l2-no-virus-scan`) | Antes de habilitar upload de archivos desde el portal (Ola 2.7) | ⏳ |
| Paciente multi-consultorio (`patient-tenancy-single-home-row`) | Primer caso real de paciente atendido en 2 consultorios del sistema | ⏳ |
| CSP de report-only a enforce | 2 semanas de report-only sin violaciones propias | ⏳ dueño (Report-Only activo desde Ronda 2) |
| Diagnosis / ejercicios / maniobras | Sesión de QA + visión con el dueño (Etapa 3) | 🟡 **gate levantado para EJERCICIOS** (Rondas 7-8: catálogo global + tags + media/artículo + lector + tabla admin, ya en uso). **Sigue en pie** para *maniobras* y para la guía de diagnóstico |
| Apple/Meta OAuth | Cuenta dev Apple / app review Meta (EXTERNAL-CONFIG) | ⏳ |
| Env fail-fast total (hoy zod optional) | Corte E2 (con Upstash/Sentry ya obligatorios) | ⏳ |
| Catálogo de clases de bug propio del producto | Post-Etapa 1, cuando haya ≥2 rondas de fixes que catalogar | ⏳ (ya hay 9 rondas — desbloqueado, sin arrancar) |
| Legal AR (Ley 26.529 HC, términos, privacidad) | Asesor legal (bucket D); mitigado por gate de rol + type-to-confirm en hard-deletes | ⏳ |
| **Recordatorios por WhatsApp** *(reabierto — ya no es "descartado")* | Ronda 5 entregó el **link `wa.me`** (compartir turno). La **API de WhatsApp** (envío automático) es **bucket C ACTIVO**: el dueño **todavía no hizo la config**, y falta sumar la entrada a EXTERNAL-CONFIG. Nota: la landing ya publicita WhatsApp | 🟡 |

---

## Herencia del roadmap anterior (nada se pierde)

El `roadmap.md` viejo (87 KB, recuperado del commit `49e528c`) era el log histórico de sprints 1-18.
Su contenido de proceso quedó consolidado en ARCHITECTURE/SECURITY/AUDIT/DEPLOYMENT. Su **backlog
pendiente** se preserva acá:

**Backlog menor (anexar a olas futuras):**
- Videos de ejercicios inline en el timeline del portal (Supabase Storage / referenciar YouTube-Vimeo
  por egress) → `hc-portal-basico` / `portal-self-service-avanzado`.
- Recibos descargables (PDF) → diferido (MP ya emite comprobantes).
- Push notifications (`web-push`) → Etapa 2/3.
- Link manual guest→Patient cuando los emails difieren → `patient-invite-poderoso`.
- Bulk-assign de ejercicios a un programa existente (`bulkAddSessionExercises`) → `guia-diagnostico-completa`.
- Filtros avanzados en Pacientes (edad, último diagnóstico, rango de alta) → Etapa 2.
- `getDashboardData` split por widget con TTLs independientes si el dashboard sigue lento.
- Threading del precio Particular en las billing cards del perfil.

**Descartados-con-gate** (baja prioridad / mejor alternativa; reabrir si aparece demanda real):
PDF HC export, drag-to-reschedule en agenda, comparador de Dx side-by-side, videos inline por egress,
receipt PDF.

> 🔁 **`WhatsApp reminder` salió de esta lista.** Se **reabrió en la Ronda 5**: el botón "Compartir
> turno" del booking-drawer ya genera un **link `wa.me`** (share manual, sin proveedor ni costo) y el
> recordatorio imprimible/PDF client-side. Lo que queda es la **API de WhatsApp** (Twilio/360dialog o
> WhatsApp Cloud API) para envío automático → **bucket C ACTIVO**, no descartado.
> ⚠️ **Pendiente del dueño:** la configuración de WhatsApp **todavía no está hecha**, y falta agregar
> la entrada correspondiente a [EXTERNAL-CONFIG.md](EXTERNAL-CONFIG.md). Mientras tanto, la landing
> publicita WhatsApp sin implementación automática — alinear el copy o cerrar la config.

**Out-of-scope v1:** app nativa, HL7/FHIR export, multi-currency (solo ARS).
