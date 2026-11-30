# CLAUDE.md

@AGENTS.md

## Específico de Claude Code

- **Workflows** para olas con varias sesiones: sub-sesiones en paralelo con dueño único por archivo → un revisor
  que mira el diff real → corrección → integrador que aplica los handoffs y deja `tsc` en 0.
  - Una tarea con más de ~3 sub-tareas o ~6 archivos se parte. Techo orientativo: ~50 tool calls por agente.
  - Los contratos del plan (un cambio de schema, un "preservar" de AUDIT §5, un `it.fails` a dar vuelta) se
    **copian literal** en el prompt del agente, sin parafrasear.
  - En auditorías, los agentes son **de solo lectura** y se les dice explícitamente.
  - La corrida completa (build + integración con los dos roles) va como fase de gate al cerrar cada ola.
- **Resume de workflows, lección del 23-sep:** reanudar con `resumeFromRunId` **re-ejecutó en vivo** los agentes
  concurrentes, porque sus claves de cache cambian con el orden. Después de una interrupción:
  1. Revisar el `journal.jsonl` y el output: qué terminó y qué no.
  2. Si lo que falta es poco, lanzar un workflow **nuevo y chico** con solo lo que falta, que lea los resultados
     previos del output.
  3. No relanzar ni reanudar a ciegas.
- Esfuerzo: medio para tareas definidas y simples; **alto** en seguridad/RLS, plata (copago, cobros, MP),
  concurrencia de turnos, timezone y migraciones.
- Antes de lanzar una ola: `git log -1` = commit de la ola anterior y `git status` limpio. Si no, frenar y pedir
  el commit.
- **Cierre de cada tanda:**
  - verificar vos mismo: `npx tsc --noEmit`, tests del área con `TZ=UTC`, `npm run guard:isolation` y
    `git status`;
  - migraciones aplicadas en local y verificadas, más el **orden para prod explicitado** (precheck → backup →
    staging → prod; qué va antes y después del deploy);
  - `.docs/` actualizado y podado;
  - memoria actualizada;
  - el comando de commit para Martin (lo ejecuta él): `git add -A` con las excepciones como `':!archivo'`, mensaje
    corto de una línea, sin co-autor (AGENTS.md §4).
- **IDs que chocan:**
  - «H1-H6» son hallazgos altos de la auditoría, no olas.
  - «A0-A3 / B-pre / B0-B4 / C0-C2» son olas de bloque. «P0-P4» = olas de Planes (= B0-B4), y se ejecutan en las
    corridas «ES1..ES4» (ES1 = P0, ES2a = P1, ES2b = P2, ES3 = P3, ES4 = P4). Las olas internas de B-pre se llamaron
    B1-B5 y no son las de Planes. «S01…S32» (y P0-Cs, P2-C1, etc.) son sesiones de Planes ([.docs/PLANES.md](.docs/PLANES.md)).
    «Ronda N» es el historial de entregas en AUDIT/QA.
  - «EV0 / EV1» son corridas de verticales, «SR» la de Salas/Consultorios y «SV» la de Sala de Espera realtime
    (13/14-oct, [.docs/VERTICALES.md](.docs/VERTICALES.md) §7); no son olas de Planes. «M1» = `plans_booking_link`,
    «M2» = `tenant_verticals` (EV0), «M3a» = `billing_paid_at` (ES3), «M4» = `rooms` (SR), «M5» =
    `reception_call_realtime` (SV; se llamó «M3» antes del 08-oct). «EV-D1..D6», «SR-D1..D9» y «SV-D1..D16» (SV-D5..D16
    en el plan §18.14) son decisiones con default (no las PD/PQ de Planes); «C-EV1..9» y «C-SV1..10» son contratos de
    EV0 y de SV (no los C1-C14 de Planes). «V1-V7» y «R1-R4» son las verificaciones y prechecks de SV en Supabase
    ([.docs/EXTERNAL-CONFIG.md](.docs/EXTERNAL-CONFIG.md) §3.1).
  - «IAM-0..4» son las olas del bloque **Identidad y acceso** (14-oct, plan §19.4; sesiones IAM-0a..4c, cierre
    IAM-Z): no tienen nada que ver con la «IA» de diagnóstico del bloque E. «C-IAM1..7» son sus contratos,
    «IAM-D1..D12» sus decisiones con default y «S1..S11» los supuestos del fake de GoTrue
    (`tests/helpers/gotrue-fake.ts`, los verifica `scripts/diagnose-auth.ts`). «M6» = `identity_access` (IAM-1).
    «BO» = back-office de Plataforma (bloque siguiente; «BO0..BO5» sus olas, «M7» = `platform_backoffice`, «BO-D*»
    sus decisiones). «VX» = cara pública y pulido visual; «DIR» = directorio público de consultorios (diferido).
  - **§20 del plan (15-oct; orden 0 → PL → EV2 → VX → ES4 → PF → DIR):**
    - «PL» = planes SaaS, cobros y cuenta: olas PL-A (recorte de auditoría), PL-0 (M8), PL-1..PL-3, cierre PL-Z;
      «PL-D*» decisiones con default, «C-PL*» contratos. «H-PL1..4» son hallazgos (no olas).
    - «EV2» = Evoluciones (HC base; olas EV2-0..3, EV2-Z; «EV2-D*» decisiones). No es la pestaña «Evolución» (curva EVA).
    - «VX0» = prototipo. «Ola F» = cimientos: F-a (tokens/fuentes), F-b1 (`AuthShell` v2), F-b2 (primitivas), F-d
      (motion fuera del root), F-e (bundle/CSP), cierre F-Z; «F-c» no se usa (cerrada en PL-F). «F2» = codemod de
      colores. «VX2» = superficies públicas en dos tandas: VX2.1 (VX2-a auth, b1 estado/invite/404, b2 muro de
      módulo, c1 landing, c2 precios/contacto) y VX2.2 (d1 turnero, d2 resultados, e onboarding, f portal); cierre
      «VX-Z». «C-F1..C-F7» = contratos de la Ola F (tokens, clases, motion, AuthShell, primitivas, bundle, superficies
      públicas) y «C-VX-L» el de landing ↔ precios/contacto. «D-VX1..12» son de Martin y «D-VX13..31» defaults del
      brief (ROADMAP «VX ✅»). No confundir F-a..F-e con los fixers «F1/F2/F3a» de P3.Z ni con «F2» de AUDIT/Planes.
    - «PF» = performance + pulido: «PF-0a..d» (diagnóstico temprano), «PF1», «PF-M» (M10), «PF2»; «D-PF*» decisiones.
      «PF0» (sin guion) es la parte de bundle de la Ola F.
    - «ES4-D*» = decisiones del portal en §20.8. Sesiones de ES4: «S24a/S24t/S24v» (identidad, token, invitación),
      «P4-C» (contratos de datos del portal), «S24/S24p/S24d/S24r/S24e/S24i/S32/S32a» (P4.1) y «S26b/S26p/S26s»
      (matriz staff, matriz portal, perf/soak). «DIR-0» = hotfix del email como nombre; «DIR-1..3» olas del directorio
      (DIR-1 = M11), «DIR-D*» decisiones.
    - «M8» = `pl_accounts_billing`, «M9» = `clinical_notes`, «M10» = `perf_fk_indexes`, «M11» = `public_directory`.
    - «H-SLOW» (lentitud general), «H-TURN» (turnero por profesional), «H-EV2», «H-LAND», «H-LOGIN», «H-BUNDLE», «H-DOC»:
      hallazgos de §20.2 ([AUDIT §Ronda 24](.docs/AUDIT.md)).
  - **§22 del plan (18-oct; orden de §22.13):**
    - «HF» = hotfixes de la Tanda A (HF-1a/1b realtime, HF-2a/2c «Llegó» y latido, HF-3 2FA del superadmin): **no**
      son los hallazgos H1-H6. «D-HF1..7» sus decisiones con default y «D-LL1» el estilo del latido (punto lima, borde
      en Apariencia).
    - «TP» = turnero público y cobro de turnos: TP-0 (sin cobro), TP-1 (ventana de 5 días; sesiones TP-1s/TP-1u), TP-M
      (= **M18** `turnero_cobros_mp`), TP-2 (server), TP-3 (UI). «TP-D*» sus decisiones. No confundir con la
      «Tanda»: TP es un bloque.
    - «MPS-D7» = cobro de la suscripción el día 4 (enmienda de MPS, §22.6).
    - «H-TP0..3», «H-RT1..3», «H-LL1..2», «H-2FA», «H-YT» son hallazgos de §22.2 (AUDIT «Ronda 30»), no olas.
    - «Tanda A» / «Tanda B» = las dos primeras tandas sin migración de §22.13; «T3..T7» las siguientes (T3 = AS M12,
      T4 = FC M14, T5 = TP M18, T6 = WA M15 + MPS M16, T7 = TV M17). Se ejecutan T3 → T4 → T5 → T7 → T6 + infra:
      el número no es el orden. «T*» no son los «S01…S32» de Planes.
  - **§23 del plan (19-oct; T3 = AS):** «T3a..T3e» son sus tandas y «T3-Z» el cierre (revisores → fixers Z-* → gate →
    docs); las sesiones se nombran «T3c-1c», «T3d-2w», etc. (IDs de test `[AS-1c]`, `[AS-2w]`…). «M12» =
    `agenda_secretaria_config`. «C-AS1» = modelo de permisos (`billing.collect`/`collectOwn`, `patients.editAdmin`,
    `tenant.sensitive`), «C-AS2» = cobros con medio de pago, «C-AS3» = tope de turnos por intervalo (clave
    `kinesoft:phour:`); no son los C1-C14 de Planes. «AS-D*» son sus decisiones con default; «Hallazgo B» (lookback 240'
    del cupo) es un hallazgo de §23.2, no el revisor B de T3-Z.
  - **§24 del plan (19-oct; T4 = FC, fichas clínicas):**
    - «T4a..T4e» (más T4c-2 y T4d0) son sus tandas y «T4-Z» el cierre. Sesiones: «FC-0» (= **M14** `fichas_clinicas`),
      «FC-1a..1e», «FC-2a..2i», «FC-3a..3k» (más 3h1/3h2, 3e1/3e2, 3i1), «FC-4a/4b», integradores «FC-2i/3i1/4i»,
      «FC-E» (E2E) y en el cierre «FC-ZA/ZB» (revisores), «FC-ZG» (gate) y «FC-ZD» (docs). «ZF1..ZF5» son los fixers de
      T4-Z: no son F1/F2 de P3.Z ni F-a..F-e de la Ola F. «T3-Y» fue la sesión suelta previa a T4.
    - «FC-D1..D32» son sus decisiones con default (§24.14: FC-D22..D32 son las nuevas de T4) y «FC-UI-D1..D11» las de UI.
      «C-FC1..C-FC11» son sus contratos (no los C1-C14 de Planes). «M-1/M-3 ★» y «B-1..B-6» son hallazgos del revisor (a)
      de T4-Z; «A1-A4» los del revisor (b), que no son las olas A0-A3. «H-FC1..15» son los hallazgos de §24.2.
    - En el portal, **«Documentos»** (lo que el profesional compartió, `PatientDocument`) no es la pestaña
      **«Archivos»** del perfil (`PatientFile`, adjuntos del equipo). **«Compartir con el paciente»** (una ficha al portal)
      no es **«Compartir con un profesional»** (dar acceso al paciente a otro kine). «Ficha» es la ficha clínica: los
      datos del paciente son «datos del paciente», no «ficha».
    - ADR-025 = fichas. ADR-026 = T5 (cobros online); ADR-027..029 en §26, abajo.
    - «T4-Y» (22-oct) = el aviso por mail al paciente cuando se anula una ficha compartida; no es una tanda de T4.
  - **§25 del plan (19/22-oct; T5 = TP, cobros online con Mercado Pago):** «T5a..T5f» sus tandas y «T5-Z» el cierre.
    Sesiones «TP-P1..P5» (piezas puras), «TP-M» (= **M18** `turnero_cobros_mp`), «TP-K1..K4» (contratos y stubs),
    «TP-2a..2i» (server), «TP-3a..3k» + «TP-3z» (UI e integrador), «TP-E» (E2E); en el cierre «TP-ZA/ZB» (revisores),
    «TP-ZF1..3» (fixers: no son F1/F2 de P3.Z ni los ZF1..ZF5 de T4), «TP-ZG» (gate) y «TP-ZD» (docs). Los `[TP-0]`/`[TP-1]`
    de los tests son de la Tanda A, no de T5. «C-TP1..C-TP14» son sus contratos (no los C1-C14 de Planes); «TP-D22..D30» y
    «TP-UI-D1..D12» sus defaults. «M1..M3», «B1..B6» y «A1» de T5-Z son hallazgos de los revisores (AUDIT «Ronda T5»), no
    migraciones ni olas. «S1..S11» de T5 son los supuestos de `scripts/diagnose-mp-connect.ts`, no los del fake de GoTrue.
    Vocabulario: «seña», «link de pago» (nunca «preferencia» ni «cupón»), «reintegro» (nunca «reembolso»), «Mercado Pago»
    completo, «Secretaría» con tilde en la UI.
  - **§26 del plan (22-oct; T7 = TV, T6 = WA + MPS):** olas «X0..X9» (X0 = migraciones solas, X9 = cierre). Sesiones
    «MIG», «ENV», «TV-1a/1k/1c», «TV-2s/2d/2u1/2u2/2p/2w1/2w2», «TV-I» (integrador de TV), «WA-P1/P3», «WA-S1..S8»,
    «WA-U1..U4/U6», «MPS-1a/1b/K», «MPS-2a/2b1/2b2/2c», «MPS-3a/3b/3c», «MPS-4a/4b», «INF-S/INF-DEV», «QA-M/QA-E»,
    «PEND-a/b», «INT» (integrador global) y los E2E «TV-E/MPS-E/WA-E». Cierre: «ZA/ZB» (revisores), «ZF1..ZF3» (fixers:
    no son los ZF1..ZF5 de T4, ni los TP-ZF de T5, ni F1/F2 de P3.Z), «ZG» (gate) y «DOC-1..3» (docs). «C-TV», «C-WA1..9»
    y «C-MPS2..12» son sus contratos (no los C1-C14 de Planes); «TV-D5..D14», «WA-D17..D30» y «MPS-D8..D24» sus defaults.
    «M17» = `reception_displays`, «M15» = `whatsapp_messaging`, «M16» = `saas_mp_subscriptions`: el número no es el
    orden, que es **M12 → M14 → M18 → M17 → M15 → M16** (timestamp). ADR-027 = MPS, ADR-028 = TV, ADR-029 = WA. «S1..S13»
    de `scripts/diagnose-whatsapp.ts` y «S1..S10» de `scripts/diagnose-mp-subscriptions.ts` no son los del fake de GoTrue
    ni los S1..S11 de T5. «Pantalla» / «TV» es `ReceptionDisplay` (`/tv`), no la vista Recepción de la agenda.
  - **§27 del plan (27-oct; «PV» = tanda antes de vender):** olas «Q0..Q5» y «Z». Bloques «TK» (tickets), «LG»
    (legales), «IN» (inactividad) y «BR» (renombre a «Consultorio Online»). Sesiones «PV-K», «W1a..W1j», «W2a», «W3a»,
    «TK-M/S1/S2/U1/U2/U3», «LG-S/P/U», «IN-S», «BR-a/b/c1/c2/d1/d2/Z», «INT-c»; cierre «ZA/ZB» (revisores) y
    «ZF1a/ZF1b/ZF2» (fixers: no son los ZF1..ZF5 de T4, ni los ZF1..ZF3 de T6/T7, ni TP-ZF). «HD-1..18» son ítems de
    endurecimiento de PV (no los H1-H6). «M19» = `support_tickets`; ADR-030 = tickets, ADR-031 = inactividad.
    Decisiones con default «D-TK*», «D-LG*», «D-IN*», «D-BR*», «D-HD*» (§27.7). «M1..M7» y «B1..B18» de ZA/ZB son
    hallazgos de los revisores (AUDIT «Ronda PV»), no migraciones. «Tickets» es la etiqueta de `/plataforma/mensajes`.
  - **§28 del plan (30-oct; «CF» = feedback del primer cliente):** olas «CF-0..CF-5» y «Z». Sesiones «CF-M» (= **M20**),
    «CF-K», «CF-L», «CF-C», «CF-X», «CF-RT», «CF-NOT», «CF-UI1», «CF-NAV», «CF-E», «CF-W1/W2», «CF-FORM», «CF-EVA1..3»,
    «CF-MAIL», «CF-LOCK», «CF-P», «CF-A», «CF-PL», «CF-U1/U1b/U2..U5», «CF-E2E» (e «INT» de integrador). Cierre: «ZA/ZB»
    (revisores) y «ZF1..ZF4» (fixers: no son los ZF1..ZF5 de T4, ni los ZF1..ZF3 de T6/T7, ni los ZF1a/ZF1b/ZF2 de PV,
    ni TP-ZF). «A1/A2», «M3..M10» y «B11..B22» de ZB son hallazgos (AUDIT «Ronda CF»), no migraciones ni olas A.
    «CF-D1..12» son decisiones con default (§28.2); **los IDs de test `[CF-D1]`/`[CF-D2]` son del formulario del
    turnero y chocan con ellos** (no son CF-D1/CF-D2). «M20» = `cf_agenda_rules`; ADR-032 = «no atiende servicios
    distintos a la vez»; lock nuevo `kinesoft:pday:` (día del profesional, enmienda C2 (1d)). `[CF-L*]` de los tests
    de EVA no son los `[CF-L1..4]` de locks.
  - **§29 del plan (02-nov; «CF2» = feedback de los clientes, 2.ª ronda):** olas «W0..W6», «INT» y «Z». Sesiones «MIG»
    (W0, = **M21**), agenda y sala «A-K/A-P/A-$/A-WS/A-MS/A-SL/A-LD/A-HD/A-MV/A-MU/A-RC/A-SB/A-SD/A-AG1/A-AG2», turnero y
    avisos «T-K/T-P/T-SE/T-S1/T-S3/T-S4/T-L/T-S2X/T-U1/T-U2/T-U3», pacientes y caja «P-K/P-PL/P-NAV/P-X/P-S1/P-S2/P-S3/
    P-U1/P-U2/P-U4/P-D», e «INT-P». Cierre: «ZA/ZB» (revisores) y «ZF1..ZF4» (fixers: **no** son los ZF1..ZF5 de T4, ni
    los ZF1..ZF3 de T6/T7, ni los ZF1a/ZF1b/ZF2 de PV, ni los ZF1..ZF4 de CF, ni TP-ZF). «ZA-1..8» y «ZB-1..13» son
    hallazgos de los revisores (AUDIT «Ronda CF2»). «D-CF2-1..20» son decisiones con default (§29.2; no son las CF-D* de
    CF). «M21» = `cf2_profesional_caja`; ADR-033 = caja y reparto, ADR-034 = avisos mail + Web Push; lock nuevo
    `kinesoft:rshare:` (reparto por tenant). IDs de test `[CF2-<sesión><n>]` (ej. `[CF2-TS1-3]`, `[CF2-ZF3-1a]`); no
    existe `[CF2-D*]`. «Caja» (`/caja`) no es «Cobros» (`/cobros`, los online de T5); «Reparto» es el % entre
    profesionales, no el arancel de la OS.
  - **§30 del plan (04-nov; «CF3» = feedback de los clientes, 3.ª ronda):** olas «W0..W5» y «Z». Bloques «PR» (precio por
    profesional), «AU» (autoconfiguración), «SH» (compartir desde el perfil) y «SD» (sede digital). Sesiones «MIG» (W0, =
    **M22**), «PR-K/PR-T/PR-C1/PR-C2/PR-P/PR-U/PR-W», «AU-S/AU-C/AU-U1/AU-U2», «SH-L/SH-S/SH-U»,
    «SD-P/SD-R/SD-K/SD-S/SD-C/SD-U/SD-M» e «INT». Cierre: «ZA/ZB» (revisores) y «ZF1..ZF3» (fixers: **no** son los ZF de T4,
    T6/T7, PV, CF ni CF2, ni TP-ZF). «M1..M3» y «B1..B6» de ZA/ZB son hallazgos (AUDIT «Ronda CF3»), no migraciones.
    «D-CF3-1..13» son decisiones con default (§30.2; no son las CF-D* ni las D-CF2-*). IDs de test `[CF3-<sesión><n>]`
    (ej. `[CF3-ZF1-3]`, `[CF3-MIG5]`, `[CF3-SDR]`). «M22» = `cf3_precios_sede`; ADR-035 = precio por profesional, ADR-036 =
    sede digital. **«Sede» / «sitio web»** en CF3 es la página pública `/<slug>` (`app/(sede)/`, `Tenant.siteEnabled`,
    Configuración → «Sitio web»): **no** es la `Location` («sede» física, Configuración → Sedes, filtro «Sede» de `/sala`).
  - **CF3b (05-nov; decisiones de Martin sobre CF3, misma §30):** sesiones «BR-L» (logo en la app), «BR-P» (paletas),
    «BR-H» (encabezado de la sede), «SV» (servicios con «Para todo el consultorio»), «MIG2» (= **M23**) y «MIG3»
    (= **M24**), «CT-K1/CT-K2/CT-U/CT-L/CT-I» (co-titular y matrícula; CT-I = integrador) y «PH-S/PH-U1/PH-U2» (foto).
    Cierre: «ZA2» (revisor) y «ZF4a/ZF4b/ZF5» (fixers: **no** son los ZF4/ZF5 de T4 ni de CF/CF2, ni los ZF1..ZF3 de
    CF3). «BR-*» de CF3b no son las «BR-a..d/Z» del renombre de PV; «SV» no es la corrida de Sala de Espera realtime;
    «CT-*» no son los C-* de ningún bloque; «D1..D3» de CT-K2 son defaults de sesión, no decisiones de Martin. IDs de
    test `[CF3-<sesión><n>]` (ej. `[CF3-ZF4a1]`, `[CF3-ZF5-7]`, `[CF3-MIG2-5]`, `[CF3-BRL…]`) o `[<sesión>-<n>]`
    (`[PH-S-11]`, `[BR-P-1]`, `[CT-K1…]`). «M23» = `cf3_co_titular`, «M24» = `cf3_practitioner_photo`; ADR-037 =
    co-titular y matrícula, ADR-038 = foto de la persona y marca del consultorio. **«Co-titular»** (`Membership.grantCoOwner`) es un PROFESIONAL
    con lo del Titular salvo la suscripción, la titularidad y el principal: «Titular principal» = la membresía OWNER.
    «Matrícula» de CF3b es la de la PERSONA (`UserProfile.license*`, dato de seguridad, no se publica): no es
    `Practitioner.licenseNumber` (por consultorio, pública) ni la del directorio. «TMP» como paleta (`Tenant.palette =
    "tmp"`, «de marca») no es el consultorio TMP en sí.
  - **§31 del plan (09-nov; «CF4» = bug del guardado, riesgos medios, MP listo, avisos push y roles de base):** olas
    «Paso 0», «W0..W4», «INT» y «Z». Sesiones «MIG» (W0, = **M25**), «BTN», «OPS», «PUB», «MPR», «MPW», «LU», «PRO», «PNK»
    (W1), «PNB», «PNW», «PNP», «PNU», «NAV», «R-DR» (W2, benchmark de drapp), «TPX» (W3, pasarela de 15 min) y «E2E»
    (W4). Cierre: «ZA/ZB» (revisores), «ZF1/ZF2» (fixers: **no** son los ZF de T4, T6/T7, PV, CF, CF2 ni CF3, ni TP-ZF),
    «ZG» (gate), «DOC» y «R-MB» (relevamiento mobile para MB2). «M1..M6» de §31.3 son los **riesgos medios** de la
    auditoría del 09-nov (no migraciones); «ZA-1..6» y «ZB-1..13» son hallazgos de los revisores y las filas «1..34» de
    AUDIT «Ronda CF4» la numeración de `wip-20/cf4-hallazgos.md`. «E1..E4» son las enmiendas del brief. «D-CF4-1..11»
    son decisiones con default (D-CF4-11 = pasarela de 15 min, reemplaza TP-D24; D-CF4-4 enmienda D-CF2-20). «M25» =
    `cf4_version_servicios_avisos`; ADR-039 = avisos push por evento. IDs de test `[CF4-<sesión><n>]` (ej. `[CF4-MPW3]`,
    `[CF4-TPX2]`); no existe `[CF4-D*]`. **«Avisos»** es la pestaña personal de Configuración (`?tab=avisos`, push por
    evento y dispositivos): no es la campana (`Notification`). «Pasarela» es el plazo de 15 min para pagar en el modo
    Obligatorio; el cupo se retiene 25 (15 + 10 de margen). «MB2» = mobile completo, «C-IMP» / «C-REP» = Importar
    pacientes y Reportes (Bloque C), «PP» = portal del paciente completo: plannings futuros, no olas de CF4.
  - **§33 del plan (10-nov; «MB2 + PP» = mobile completo + portal del paciente):** «Ola 0» (prototipos y spikes, común)
    → tanda **33a = MB2** (olas «MB2-W1..W3», cierre «MB2-Z») → tanda **33b = PP** (olas «PP-W0a» = **M27**
    `pp_portal_paciente`, «PP-W0b» = **M28** `pp_cobro_plan`, «PP-W1..W5», cierre «PP-Z»). Sesiones «MB2-<X>» (PROTO,
    BASE, SPIKE, TIER, PRIM, BRAND, NAV, CHROME, TWK, PWA, AG, REC, PAC, BOOK, HC, CFG, PLAT, DASH, E2E) y «PP-<X>»
    (PROTO, PLANPAY-D, MIG, MIG2, K-NAV, K-SELF, K-TOK, K-PAY, K-ACC, OTP-PORT, K-MAIL, UI-K, ID, OTP, CLAIM-TRN, ACC,
    CXL, RSC, PAY, PLANPAY, XS, MGA, PWA, PUSH, STAFF1..3, UI-TRN, BR, UI-*, E2E-a/b, MTX, PERF); ZA/ZB/ZF*/ZG/DOC de
    cada cierre **no** son los de tandas anteriores. **«PP»** acá es el portal del paciente: no es el «PS/PP» de B2 del
    ROADMAP. «MB2-*» no son las sesiones «MB-0a…» de MB (16-oct). «R-MB-01..33» = hallazgos del relevamiento mobile.
    «C-MB2-*» y «C-PP1..6», «C-PP-M1..M5» son sus contratos (no los C1-C14 de Planes); «D-MB2-n» y «D-PP-n» sus
    decisiones con default; decisiones de Martin 1-9 en AUDIT «Ronda MB2+PP». IDs de test `[MB2-<X><n>]` / `[PP-<X><n>]`.
    «S13..S17» (y S16n) de `scripts/diagnose-auth.ts` son supuestos del OTP; «S18» = el código de un link de recovery
    del staff y «S19» = el largo configurado del código (PP-ZF1). ADR-042 = UI tier, ADR-043 = identidad del paciente,
    ADR-044 = autogestión, reintegro automático y cobro por plan, ADR-045 = PWA y marca del consultorio. «Hub» = `/portal`
    (marca de la plataforma); «contexto de consultorio» = `/portal/c/<slug>` (solo su marca). «Modo tablet» / «UI tier»
    = cookie `ks_ui` por dispositivo. «Atención a domicilio» = planning aparte (no confundir con el domicilio como dato).
    - Cierre de PP: «W4R-1..7» son hallazgos del revisor del diff de PP-W4; «W5-EA-n», «W5-EB-n», «W5-MTX-n» y
      «W5-PERF-n» son hallazgos de las sesiones E2E-a, E2E-b, MTX y PERF de W5 (filas 162-172 de `pp-hallazgos.md`).
      «ZA-1..6» y «ZB-1..17» de PP-Z son de sus revisores. «PP-ZF1..ZF4» son los fixers de PP-Z: **no** son los ZF de
      T4, T6/T7, PV, CF, CF2, CF3, CF4 ni MB2, ni TP-ZF. IDs de test `[PP-ZG-*]` = gate de PP-Z (`tests/e2e/pp-zg.spec.ts`).
      «H-OTPP-n», «H-PPA-n», «H-PPB-n», «H-PWA-n», etc. son handoffs de `pp-handoffs.md`, no hallazgos H1-H6.
      «ppc …» = filas del Bloque C que dejó PP (como «mb2c …» las de MB2).
  - **Feedback del 12-nov (socio y cliente):** «F1» = ejercicios con fotos para compartir (→ Bloque C, **M31**
    `bc_ejercicios`, ADR-051: es la misma F1 que se ejecutó el 13-nov, ver §34) y «F2» = «Por cobrar → Obra social» (3A sin migración, ✅; la 4B entró con **BC3** dentro de
    **M33**). **No** son los fixers F1/F2/F3a de P3.Z,
    ni el codemod «F2» de VX, ni F-a..F-e de la Ola F. «F2R-1..9» son hallazgos del revisor del diff de F2 (AUDIT
    «Ronda F2»); «3A» / «4B» son las opciones de `wip-20/f2-obra-social-investigacion.md` y «P1..P4» sus preguntas
    (no las P1-P7 del cobro por plan de PP). IDs de test `[F2-n]` (server) y `[F2-U<n>]` (render).
  - **§34 · Bloque C** (plan `~/.claude/plans/necesito-que-asumas-el-prancy-rossum.md`, resumen en el §34 del plan maestro):
    - Tandas «BC1..BC4»: BC1 = Importar pacientes ∥ Reportes base, BC2 = HC por registro, BC3 = cargos por ausencia +
      Reportes+ (con la 4B de F2), BC4 = Archivados. «F1» (ejercicios) va entre BC1 y BC2. No son las olas B0-B4 de
      Planes ni el Bloque B.
    - Sesiones «IMP-*» (Importar: MIG, NORM, MAP, CLS, RPT, UP, COMMIT, UNDO, PAT, UNQ, UI1..UI4, E2E), «REP-*» (Reportes:
      K, M, X, Q1..Q3, U, R, T, PERF), «HCR-*» (BC2), «AUS-*» (BC3), «ARC-*» (BC4) y «EJ-*» (F1). Contratos «C-IMP1..9»,
      «C-REP1..7», «C-HCR*», «C-AUS*» y «C-EJ1..12» (no son los C1-C14 de Planes ni los C-* de otras tandas); defaults
      «D-IMP-n», «D-REP-n» (y los de sesión, «D-REP-K1», «D-REP-U1»…), «D-EJ-n». IDs de test `[IMP-…]`, `[REP-…]`,
      `[HCR-…]`, `[AUS-…]`, `[EJ-…]`.
    - Cierre de BC1: «ZA/ZB» (revisores), «ZF1/ZF2» (fixers), «ZG» (gate) y «DOC»: **no** son los de T4, T6/T7, PV, CF,
      CF2, CF3, CF4, MB2 ni PP, ni TP-ZF. Hallazgos de BC1: «IMP-<sesión>-n» (IMP-UP-1, IMP-UNDO-2, IMP-COMMIT-2…),
      «REP-<sesión>-n» (REP-R-1, REP-PERF-3…), «R-W0-n» y «REV-W2-n» (revisores del diff de W0 y W2), «INT-W2-n» /
      «INT-W3-n» (integradores), «ZA-n», «ZB-n» y «ZG-n» de BC1 (AUDIT «Ronda BC1»). No son H1-H6 ni los ZA/ZB de PP.
    - **F1 (13-nov, ejercicios con imágenes 4:5, galería y compartir; M31, ADR-051):** sesiones «EJ-MIG» (W0), «EJ-K»,
      «EJ-IMG», «EJ-EX», «EJ-XS», «EJ-PUB», «EJ-PORT», «EJ-GAL» (W1), «EJ-UE», «EJ-UI», «EJ-US», «EJ-UP», «EJ-UL» (W2) y
      «EJ-E2E» (W3). «C-EJ1..12» son sus contratos (**no** los C-F1..C-F7 de la Ola F) y «D-EJ-1..11» sus defaults.
      Hallazgos: «EJ-<sesión>-Hn» / «EJ-<sesión>-Dn» (EJ-MIG-H1, EJ-K-D1…), «W0-REV-n», «W1-REV-n», «W2-REV-n» (revisores
      del diff), «INT-W2-Hn», «EJ-E2E-n», «ZA-n», «ZB-n», «ZF2-Hn» y «ZG-n» **de F1** (AUDIT «Ronda F1»): no son los de BC1
      ni los de PP. Su cierre «ZA/ZB/ZF1/ZF2/ZG/DOC» tampoco es el de BC1. IDs de test `[EJ-<sesión><n>]` (`[EJ-MIG3]`,
      `[EJ-PUB4]`, `[EJ-E2E3]`), `[F1-INT*]`, `[F1-ZA4]`. «Link» / «`/e/<code>`» = el link corto público de un compartido
      (`PatientExerciseShare.publicCode`): no es el link de gestión del turno ni `/pagar`. «Fotos» de un ejercicio =
      `ExerciseImage` (propios), no `ExerciseMedia` (catálogo global de Plataforma). «F1b» = lo diferido de F1.
    - **Numeración (13-nov, manda sobre §34.3 del plan):** **M30** = `bc_import_pacientes` (BC1), **M31** =
      `bc_ejercicios` (F1), **M32** = HC por registro (BC2), **M33** = cargos por ausencia (BC3), **M34** =
      `bc_archivados` + **M35** = `bc_archivados_unicos` (BC4); la 4B de F2 va dentro de M33. **M33b** = `bc_guardas_import_autor` (§H-1/§H-2 de BC3, aprobada el 15-nov, tanda CZ; timestamp posterior a M35, va última). M29 sigue reservada (reintegro parcial del plan). ADR-046 = HC por
      registro (✅ BC2), **ADR-047 = Importar**, ADR-048 = Ausencias, **ADR-049 = Reportes**, **ADR-050 = Archivados** (✅ BC4), ADR-051 = F1.
    - **BC2 (13/14-nov, HC por registro; M32 = `bc_hc_por_registro`, ADR-046):** olas «W0» (sesión «HCR-MIG», sola),
      «W1» (K-SCOPE, K-VIS, K-CAP, K-GRANT), «W2» (R-HC, R-EXP, R-FILE, R-PLAN, R-SES, R-PAT, R-AG, R-DASH) y «W3» (U-VIS,
      U-FICHA, U-FILE, U-PAT, U-PLAN, U-CFG, U-AG, E2E), cada una con su revisor «W<n>-REV» e integrador «INT-W<n>»;
      cierre «ZA/ZB» (revisores), «ZF1/ZF2» (fixers), «ZG» (gate) y «DOC». Las sesiones son «HCR-*» (se nombran sin el
      prefijo: «K-VIS», «R-AG»); **no** son las «R1..R9» del precheck de M32 (`pre.M32.R1..R9`), ni las lecturas «R1..R44»,
      «I1..I10» y «P1..P5» del relevamiento del diseño (`wip-20/bc-design-hcr.md` §0.1). «C-HCR1..10» son sus contratos
      (no los C1-C14 de Planes), «D-HCR-1..8» sus defaults y «PA-1..14» las preguntas abiertas del diseño (no las «P1..P7»
      del cobro por plan de PP ni las «P1..P4» de F2). Hallazgos: «HCR-<sesión>-Hn» (HCR-MIG-H5, HCR-K-VIS-H4,
      HCR-R-PAT-H3, HCR-U-FICHA-H7, HCR-ZF1-H1…), «W0-REV-n»..«W3-REV-n», «INT-W1-Hn»..«INT-W3-Hn», «ZA-n», «ZB-n» y «ZG-n»
      **de BC2** (AUDIT «Ronda BC2»): **no** son los W*-REV ni los ZA/ZB/ZF/ZG de BC1, F1, PP ni de ninguna tanda anterior.
      IDs de test `[HCR-…]` (`[HCR-MIG*]`, `[HCR-V*]`, `[HCR-G*]`, `[HCR-X*]`, `[HCR-S*]`, `[HCR-R-<ÁREA>n]`, `[HCR-ZA*]`,
      `[HCR-ZB*]`, `[HCR-E2E*]`). «P1/P2» en la E2E y el QA «HCR» son los dos profesionales del fixture, no prioridades.
      Vocabulario: «grant» = fila de `ClinicalAccessGrant` (AUTHOR = el atajo «Compartir mi historia clínica con…»,
      NOTE/FILE = «Compartida con…», PLAN = «Seguir el plan con…», CUSTODY = transferencia); «custodio» = quien recibió
      la HC de un profesional que ya no atiende; «suplente» = quien atiende una sesión de un plan ajeno; «equipo del plan»
      = responsable ∪ PLAN ∪ custodio. «`full`» desde BC2 es acceso a **datos**, no a la HC. «Compartir con un
      profesional» de CF3 (`PatientShare`) quedó **congelado**: hoy es el atajo AUTHOR.
    - **BC3 (14-nov, cargos por ausencia + Reportes+ + 4B de F2; M33 = `bc_cargos_ausencia`, ADR-048):**
      - **Olas.** «W0» (sesión «AUS-MIG», sola). «W1»: AUS-K, AUS-POL, AUS-CFG, AUS-MAIL, AUS-4BK, REP+K y AUS-T. «W2»:
        AUS-$, AUS-TRN, AUS-MP, AUS-P, AUS-FEE, AUS-CXL, AUS-PORT y AUS-BK. «W3»: AUS-U1..U4, AUS-UP, AUS-4BU, REP+S y
        REP+U. «W4»: AUS-E2E y AUS-PERF. Cada ola tiene su revisor «W<n>-REV» y su integrador «INT-W<n>».
      - **Cierre.** «ZA» (plata y seguridad), «ZB» (UX y copy), «ZF1» (server), «ZF2» (UI), «ZG» (gate) y «DOC». **No**
        son los ZA/ZB/ZF/ZG de BC1, F1, BC2, PP ni de ninguna tanda anterior.
      - **Prefijos.** «AUS-*» = BC3. «REP+» y «REP+S/REP+U/REP+K» son Reportes+ de BC3, no las «REP-*» de BC1. «AUS-4B*»
        es la 4B de F2 hecha en BC3 (no las «3A/4B» de la investigación de F2 como opciones).
      - **Contratos y defaults.** «C-AUS1..10», «C-4B» y «C-REP+» son sus contratos (no los C1-C14 de Planes ni los C-REP
        de BC1). «D-AUS-1..22» y «D-4B-1..9» son sus defaults. «E1..E15» son las enmiendas del diseño
        (`wip-20/bc-design-aus.md` §A): **no** son las E1..E4 de CF4. «§H-1..10» son sus preguntas abiertas. «P1..P4»
        de C-4B son las de F2.
      - **Hallazgos.** «AUS-<SESIÓN>-Hn» (AUS-MIG-H10, AUS-PORT-H4…), «REP+K-Hn», «REP+S-Hn», «REP+U-Hn», «W0-REV-n»..«W3-REV-n»,
        «INT-W1-Hn»..«INT-W3-Hn», «AUS-PERF-n», «AUS-E2E-Hn», «ZA-n», «ZB-n», «ZF1-n», «AUS-ZF2-Hn» y «ZG-n» **de BC3**
        (AUDIT «Ronda BC3»).
      - **IDs de test.** `[AUS-MIG*]`, `[AUS-K*]`, `[AUS-POL*]`, `[AUS-CFG*]` / `[AUS-CFG-S*]`, `[AUS-MAIL*]`,
        `[AUS-4BK*]`, `[AUS-4B*]`, `[AUS-BK*]`, `[AUS-PT*]`, `[AUS-PTK*]`, `[AUS-PORT*]`, `[AUS-MP*]`, `[AUS-$*]`, `[AUS-R*]`,
        `[AUS-CXL*]`, `[AUS-FEE*]`, `[AUS-P*]`, `[AUS-TRN*]`, `[AUS-U1-*]`..`[AUS-U4-*]` (`[AUS-U3-L*]`, `[AUS-U3-R*]`),
        `[AUS-UP*]`, `[AUS-4BU*]`, `[AUS-INT3-*]`, `[AUS-E2E1..6]`, `[AUS-ZA*]`, `[AUS-ZF2-*]`, `[REP+n]`, `[REP+nk]`,
        `[REP+S-X*]` y `[REP+U*]`. Con `-t`, el `+` se escapa (`-t "REP\\+"`). `[AUS-$*]` no es una variable.
      - **Precheck.** `pre.M33.*` / `post.M33.*` son gates de M33, no hallazgos.
      - **Vocabulario.**
        - «Cargo» / «cargo por ausencia» es una fila de `BookingFee` (NO_SHOW o LATE_CANCEL). No es el copago ni el
          «cobro» online (`OnlineCharge`).
        - «Multa» es la regla (`AbsenceFeeRule`); «seña» es lo pagado online de antemano (DEPOSIT o FULL).
        - «Rastro de cierre» = `cancelledAt/cancelSource/…` que estampa `Booking_close_stamp`.
        - «Tarde» = dentro del plazo efectivo **del profesional**.
        - «`feePrompt`» es la pregunta «¿Cobrar cargo por ausencia de $X?».
        - «Cancelar igual» es el modo `forfeit` del portal; «Debe $X» es el chip de Recepción y /sala.
        - «4B» = la marca «A cargo de la OS» (`copagoInsurer*`) e `insurerPaidCents`.
    - **BC4 (14-nov, Archivados; M34 = `bc_archivados`, M35 = `bc_archivados_unicos`, ADR-050):**
      - **Olas.** «W0» (sesión «ARC-MIG», sola, las dos migraciones). «W1»: ARC-K (núcleo), ARC-G (guard), ARC-VIS
        (lectores de turnos) y ARC-T (suites `it.fails`). «W2»: ARC-BK, ARC-FILE, ARC-SVC, ARC-CAT, ARC-AG, ARC-TEAM,
        ARC-PORT y ARC-SES. «W3»: ARC-U-CFG, ARC-U-AG, ARC-U-PAT, ARC-U-CONF, ARC-U-PORT y ARC-U-PLAT. «W4»: ARC-E2E y
        ARC-PERF. Cada ola con su revisor «W<n>-REV» y su integrador «INT-W<n>».
      - **Cierre.** «ZA» (datos y seguridad), «ZB» (visual, UX y copy), «ZF1» (server), «ZF2» (UI), «ZG» (gate) y «DOC».
        **No** son los ZA/ZB/ZF/ZG de BC1, F1, BC2, BC3, PP ni de ninguna tanda anterior.
      - **Contratos y defaults.** «C-ARC1..12» son sus contratos (no los C1-C14 de Planes ni los C-* de otras tandas);
        «D-ARC-1..25» sus defaults; «§A-1..17» las decisiones del diseño y «§H-1..15» sus preguntas abiertas
        (`wip-20/bc-design-arc.md`). No son las §H de BC3.
      - **Hallazgos.** «ARC-<SESIÓN>-Hn» (ARC-MIG-H1, ARC-U-PORT-H3…), «ARC-U-PAT-D1» / «ARC-U-CONF-D1» (decisiones de
        sesión), «ARC-PERF-n», «ARC-E2E-Hn», «W0-REV-n»..«W3-REV-n», «INT-W1-Hn»..«INT-W3-Hn», «ZA-n», «ZB-n», «ZF1-H1»,
        «ZF2-Dn» / «ZF2-Hn» y «ZG-n» **de BC4** (AUDIT «Ronda BC4»): no son los de BC1-BC3, F1 ni PP.
      - **IDs de test.** `[ARC-MIG*]`, `[ARC-PRE*]`, `[ARC-K*]`, `[ARC-G*]` (guard), `[ARC-VIS*]`, `[ARC-BK*]` (+ `-VIS`,
        `-W`, `-ICS`), `[ARC-FILE*]`, `[ARC-SVC*]`, `[ARC-CAT*]`, `[ARC-AG*]`, `[ARC-TEAM*]`, `[ARC-PORT*]`, `[ARC-SES*]`,
        `[ARC-E2E1..7]` + `[ARC-E2E6b]`, `[ARC-PERF1..3]`, `[ARC-ZA*]`, `[ARC-ZF1-*]`, `[ARC-ZF2-*]`, `[ARC-INT3-*]`.
        **`[ARC-U<n>]` = la pestaña Archivados** (ARC-U-CFG); las otras sesiones de W3 usan su prefijo
        (`[ARC-U-AG*]`, `[ARC-U-PAT*]`, `[ARC-U-CONF*]`, `[ARC-U-PORT*]`, `[ARC-U-PLAT*]`, `[ARC-U-CFG-L*]`).
      - **Vocabulario.** «Archivar» = `archivedAt` + `archivedByUserId` (restaurable desde Configuración › «Archivados»);
        «archivado ⇒ apagado» (turno CANCELLED con `cancelSource = 'ARCHIVE'`, obra social inactiva, miembro y cuenta
        deshabilitados). «Restaurar» limpia los dos campos (y `archivedReason`) en el mismo UPDATE; un turno restaurado
        queda cancelado. «Cuenta archivada» = `UserProfile.archivedReason` (`portal_self` | `platform`); «Domicilios
        quitados» = `PatientUserAddress.archivedReason` (`user` | `account`). «`_live_key`» = los 4 únicos parciales de
        vivos de M35. «Archivados» (pestaña, BC4) no es «Import deshecho» ni el filtro `?filter=archived` de Pacientes
        (que existía antes y es el link de la pestaña).
    - **CZ (15-nov, cierre del Bloque C; plan `necesito-que-asumas-el-prancy-rossum.md` §35, resumen en el §35 del
      plan maestro):**
      - **Olas.** «Paso 0» (engines `22.x`), «W0» = CZ-MIG (M33b, sola), «W1» = CZ-EXP, CZ-SEC, CZ-HC, CZ-HCU, CZ-$, CZ-BK,
        CZ-$U y CZ-T, con su revisor «W1-REV» e integrador «INT-W1» (W0 tuvo «W0-REV»). Cierre: «ZA» (plata y seguridad),
        «ZG» (gate) y «DOC». **No** son los de BC1-BC4, F1, PP ni de ninguna tanda anterior.
      - **Hallazgos.** «CZ-<SESIÓN>-Hn» (CZ-MIG-H1, CZ-SEC-H1, CZ-$U-H2…), «W0-REV-n», «W1-REV-n», «INT-W1-Hn», «ZA-n» y
        «ZG-n» **de CZ** (AUDIT «Ronda CZ»). «CZ-$» es una sesión, no una variable.
      - **IDs de test.** `[CZ-MIG*]`, `[CZ-EXP*]` / `[CZ-EXP-U*]`, `[CZ-SEC*]`, `[CZ-HC*]`, `[CZ-HCU*]`, `[CZ-$*]`,
        `[CZ-$U*]`, `[CZ-BK*]`, `[CZ-T*]`, `[CZ-ZA*]`, `[CZ-ZG1]` y `[CZ-SA1..3]` (superadmin → `/plataforma` desde la PWA,
        después de Z). Con `-t`, el `$` se escapa.
      - **«CF6»** = la tanda siguiente al push del 16-nov; **planificada el 17-nov en el §36 del plan** (IDs en el bullet
        «§36», abajo): seña y multa propias del plan, historial de la multa y cargos por profesional en Reportes,
        supresión real a pedido del paciente, ejercicios por profesional, «Restaurar miembro» en Plataforma,
        `PatientFile_no_hard_delete`, legales con el abogado y Reportes en la lista de funciones de los planes, más los
        pendientes de CZ. El ítem 7 (inventario de configuraciones) va en una sesión aparte al cerrar CF6. No es CF..CF5
        ni las CF-D* / D-CF2-* / D-CF3-*.
    - «Import deshecho» = `Patient.archivedReason = 'import_undo'` (archivado por el deshacer, restaurable): no es un
      paciente borrado ni la pestaña «Archivados» de BC4. «Consultorio común» = paciente sin profesional asignado.
      «Falta DNI» = DNI NULL o vacío (filtro `?dni=falta`).
  - **§36 del plan (17-nov; «CF6»; plan `necesito-que-asumas-el-prancy-rossum.md` §36, resumen en el §36 del plan
    maestro)**: seña y multa del plan, ejercicios por profesional, supresión y legales, más los pendientes de CZ (brief `wip-20/brief-cf6.md`; anexos `wip-20/cf6-design-a.md`, `cf6-design-psm.md` y
    `cf6-design-sup-leg.md`):
    - **Tandas.** «CF6a» (guardas, pendientes de CZ, ejercicios, Plataforma, historial de la multa y Reportes; M36 y
      M37), «CF6b» (seña y multa del plan; M38) y «CF6c» (supresión y legales; M39). Commit local por ola y **un solo
      push** al final (M36 → M39); legales suma después dos pushes chicos con el OK del abogado (push A «publicación» y
      push B «vigencia»). Olas «Paso 0», «W0» (en CF6a, «W0a» = M36 y «W0b» = M37), «W1..W4» y «Z», cada una con su
      «W<n>-REV» e «INT-W<n>». El cierre «ZA/ZB/ZF1/ZF2/ZG/DOC» de cada tanda **no** es el de BC1-BC4, F1, PP, CZ ni el de
      las otras tandas de CF6.
    - **Sesiones.** «P0-*» (Paso 0 de CF6a: P0-PRE, P0-DOC1..3, P0-MIGT), «GD-*» (guardas, M36), «CZP-*» (pendientes de
      CZ), «EJP-*» (ejercicios por profesional, M37), «RM-*» («Restaurar miembro»), «MH-*» (historial de la multa),
      «RC-*» (cargos por profesional en Reportes), «REPM» (Reportes en la lista de funciones de los planes), «PSM-*»
      (seña y multa del plan, M38), «SUP-*» (supresión, M39) y «LEG-*» (legales). **No** son las «EJ-*» de F1, las
      «LG-*» de PV, las olas P0-P4 de Planes ni los pasos P0..P6 del push.
    - **Contratos y defaults.** «C-P0-1..5», «C-GD», «C-CZP», «C-EJP», «C-RM», «C-MH», «C-RC», «C-REPM1», «C-PSM1..16»,
      «C-SUP1..12» y «C-LEG1..8» (no son los C1-C14 de Planes ni los C-* de otras tandas). Defaults «D-CF6-A<n>»,
      «D-CF6-B<n>» y «D-CF6-C<n>» (anexos A, B y C): no son las CF-D* ni las D-CF2-* / D-CF3-* / D-CF4-*. Hallazgos del
      Paso 0: «P0-<X>-Hn» (`wip-20/cf6a-hallazgos.md`), no los H1-H6.
    - **IDs de test.** `[CF6-<SESIÓN><n>]` (ej. `[CF6-RM-S9]`, `[CF6-MH-S1]`); los de migración, `[CF6-GD-MIG*]` (M36),
      `[CF6-EJP-MIG*]` (M37), `[CF6-MIG38-*]` y `[CF6-MIG39-*]`.
    - **Cierre de CF6a (17-nov; AUDIT «Ronda CF6a»).** Hallazgos «<SESIÓN>-Hn» / «-Dn» (GD-MIG-H1, EJP-K-D1, EJP-TPL-D2,
      MH-U-D1…), «W0a-REV-n», «W0b-REV-n», «W1-REV-n»..«W3-REV-n», «INT-W1-Hn»..«INT-W3-Dn», «EJP-PERF-n», «EJP-E2E-Hn»,
      «ZA-1..4», «ZB-1..17» y «ZG-1..7» **de CF6a**: no son los de BC1-BC4, F1, PP ni CZ (el «ZA-1 de CZ» es el que CF6a
      cerró con M36). IDs de test del cierre: `[CF6-INT3-*]` (integrador de W3), `[CF6-ZF1-*]` / `[CF6-ZF2-*]` (fixers),
      `[CF6-EJP-E2E*]` y `[CF6-MHRC-E2E*]` (E2E), `[CF6-EJP-PERF*]` (perf), `[CF6-P0-PRE*]` (Paso 0). Vocabulario:
      `viewer` / `viewerKey` (`"all"` | `"u:<id>"` | `"anon"`) = quién mira los ejercicios; «abrir» = «Solo yo» → «Todo el
      consultorio» y «cerrar» = al revés (`openOnly`: el Titular abre un huérfano, no lo cierra); «Mis ejercicios» =
      `?mine=1` y «Del consultorio» = `?priv=1`.
    - **Cierre de CF6b (18-nov; AUDIT «Ronda CF6b»; seña y multa del plan, M38, ADR-052).** Hallazgos «P0B-H1..H20» (Paso 0
      de CF6b, enmiendas «P0-1..P0-19» del anexo B; no son los «P0-<X>-Hn» de CF6a), «PSM-<SESIÓN>-Hn» / «-Dn»
      (PSM-MIG-H1, PSM-K1-H3, PSM-DEP-D3, PSM-PAYR-D6, PSM-U-AG-H2, PSM-E2E-H1…), «PSM-PERF-n», «W0-REV-n»..«W3-REV-n»,
      «INT-W1-Hn»..«INT-W3-Dn», «ZA-1..5», «ZB-1..21», «ZG-1..4» y «DOC-H1» **de CF6b**: no son los de CF6a, BC1-BC4, F1, PP
      ni CZ. Decisiones de plata con default, de Martin: «D-INT-W1-1» (cobrar la seña a mano con falta < seña: bloqueado,
      `covered`) y «D-INT-W2-1» (la multa del plan rige solo con el plan vivo); «D-K1-1..3» son defaults de sesión de
      PSM-K1, no decisiones de Martin. IDs de test: `[CF6-MIG38-*]` (M38), `[CF6-PSM-<SESIÓN><n>]` (`[CF6-PSM-DEP12]`,
      `[CF6-PSM-$3]` —con `-t`, el `$` se escapa—, `[CF6-PSM-U-PLAN7]`, `[CF6-PSM-E2E5]`, `[CF6-PSM-PERF4]`),
      `[CF6-PSM-ZF1-*]` (fixer de server) y `[CF6-PSM-ZF2-1..13]` (fixer de UI; renombrados así para no chocar con los
      `[CF6-ZF2-1..4]` de CF6a, DOC-H1). Vocabulario: **«seña del plan»** (`PlanDeposit`, pago único al empezar, crédito del plan)
      ≠ seña por turno (T5 / BC3, que un turno de plan ya no ofrece); **«regla del plan»** = `PlanPolicyRule` (seña + multa
      juntas); **«foto»** = `TreatmentProgram.planRuleId` (NULL = sin seña ni multa del plan, todos los planes viejos);
      **«cargo de turno de plan»** = `BookingFee` con `planRuleId` y `ruleId` NULL; **«Debe del plan»** = Falta pagar + cargos
      pendientes (`owedCents`; los cargos no tocan «Falta pagar»); **`covered`** = el bloqueo de cobrar la seña a mano cuando
      al plan le falta menos que ella; **«plan vivo»** = ACTIVE o PAUSED sin archivar; **«Pagado con el plan»** = turno
      cubierto entero por el crédito del plan; **«Aplicar la regla vigente»** = C-PSM16 (solo la multa, solo con la foto
      NULL).
    - **Cierre de CF6c (18-nov; AUDIT «Ronda CF6c»; supresión a pedido, M39, ADR-054, y legales por versión).** Enmiendas
      del Paso 0 «P0C-1..18» (§C.00 del anexo C) y sus hallazgos «P0C-H1..H22» (no son los «P0-<X>-Hn» de CF6a ni los
      «P0B-Hn» de CF6b). Hallazgos «SUP-<SESIÓN>-Hn» / «-Dn» (SUP-MIG-H1, SUP-SCOPE-H1, SUP-ERASE-H3, SUP-PORT-D1,
      SUP-UI-PORT-D3…) y «LEG-<SESIÓN>-Hn» / «-Dn» (LEG-K-H2, LEG-GATE-D1, LEG-NOTICE-H2, LEG-NOTICE-D3, LEG-UI-D2…; no son las
      «LG-*» de PV), «W0-REV-n»..«W3-REV-n», «INT-W1-Hn»..«INT-W3-Dn» (con «INT-W2-D1» / «INT-W2-D2», defaults que decide
      Martin), «INT3-ORQ-H1» (orquestador de W3: doble envío del portal), «ZA-1..10», «ZB-1..21», «ZF1» / «ZF2» y «ZG-1..5»
      **de CF6c**: no son los de CF6a, CF6b, BC1-BC4, F1, PP ni CZ. «A1..A18» son las preguntas al abogado de
      `.docs/LEGALES-ABOGADO.md` (no las olas A0-A3 ni los A1/A2 de CF); «Anexo B..E» son los de ese informe. IDs de test:
      `[CF6-MIG39-*]` (M39), `[CF6-SCOPE*]` (alcance), `[CF6-ERASE*]` (ejecución), `[CF6-TOK*]` / `[CF6-TOK-P*]` /
      `[CF6-TOK-M*]` (link, ruta pública y mails), `[CF6-ARCH*]`, `[CF6-PLAT*]`, `[CF6-PORT*]`, `[CF6-SUPG*]` (guard),
      `[CF6-SUP-L*]`, `[CF6-SUP-UI*]` / `[CF6-SUP-UIL*]` / `[CF6-SUP-UIP*]` / `[CF6-SUP-USR*]`, `[CF6-SUP-E2E*]`,
      `[CF6-LEG-K*]` / `[CF6-LEG-TXT*]` / `[CF6-LEG-G*]` / `[CF6-LEG-N*]` / `[CF6-LEG-P*]` / `[CF6-LEG-U*]` / `[CF6-LEG-UR*]` /
      `[CF6-LEG-PRE1]` / `[CF6-LEG-E*]`, `[CF6-INT-W2-1]`, `[CF6-INT3-*]` (NAV, PORT, ARC1), `[CF6-SUP-ZF1-*]` /
      `[CF6-LEG-ZF1-*]` (fixer de server), `[CF6-ZB1]` / `[CF6-ZB14]` (fixer de UI) y `[ARC-G10]`. Vocabulario:
      **«supresión»** = borrado real a pedido del titular (`lib/patient-erasure-internal.ts`, el único módulo que borra):
      **no** es «archivar» (BC4) ni «Eliminar mi cuenta» sin la casilla (que archiva); **«pedido»** = fila de
      `PatientErasureRequest` (OPEN → AWAITING → CONFIRMED → EXECUTED o CLOSED), no el ticket; **«alcance»** = la vista
      previa por consultorio («Se borra» / «Se conserva» y motivo) firmada con `scopeHash`; **«constancia»** = el mail
      «Supresión ejecutada · pedido <id>» a `PLATFORM_INBOX_EMAIL`; **«flag»** = `TENANT_RECORD_ERASURE_ENABLED` (apagado:
      solo se suprime la cuenta); **«aviso de 15 días»** = el mail de los legales nuevos desde Plataforma › Legales (no la
      campana ni «Avisos» push); **«re-aceptación»** = la pantalla de `/portal/incorporacion` con la versión vieja;
      **«push A» / «push B»** = los dos pushes de legales con el abogado (A «publicación», `LEGAL_NEXT` `announced` y
      `LEGAL_ENTITY`; B «vigencia», `LEGAL_VERSION` y el flag): no son el push único de CF6.
    - **Migraciones y ADR.** «M36» = `cf6_guardas`, «M37» = `cf6_ejercicios_autor`, «M38» = `cf6_plan_sena_multa`,
      «M39» = `cf6_supresion`; M29 sigue reservada. ADR-052 = seña y multa del plan, ADR-053 = ejercicios por
      profesional, ADR-054 = supresión a pedido.
    - **Vocabulario.** «Solo yo» / «Todo el consultorio» = `Exercise.audience` (`AUTHOR` / `TENANT`, M37). La regla del
      plan es `PlanPolicyRule` (seña y multa juntas, versionada como `AbsenceFeeRule`); la «seña del plan» (pago único al
      empezar el plan) no es la seña por turno de T5 / BC3. «Supresión» es borrado real a pedido del paciente
      (`PatientErasureRequest`): no es «archivar» de BC4. El «push único» de CF6 no es el del 16-nov.
  - **§37 del plan (18-nov; «CF6d» = QA y feedback del cliente antes del push único; plan
    `necesito-que-asumas-el-prancy-rossum.md` §37, brief `wip-20/brief-cf6d.md`, diseño `wip-20/cf6d-design.md`):**
    - **Olas.** «W0» (sesión «QF-MIG», sola, = **M40** `cf6d_nota_consultorio`), «W1..W4» y «Z», cada una con su «W<n>-REV»
      e «INT-W<n>». Sesiones **«QF-*»**: QF-MIG, QF-K, QF-LK, QF-PSM, QF-PORT, QF-PUB, QF-HCR, QF-PRF, QF-UIX (W1), QF-STG,
      QF-ACT, QF-COMMIT, QF-PAT, QF-SUP, QF-LEAK (W2), QF-UR, QF-UC, QF-UP, QF-GRD, QF-STG2 (W3), QF-E2E-A, QF-E2E-B (W4).
      **No** son las «QA-M/QA-E» de T6/T7 ni el QA manual. Cierre «ZA/ZB/ZF1/ZF2/ZG/DOC» **de CF6d**: no son los de CF6a/b/c,
      BC1-BC4, F1, PP ni CZ. El push único pasa a ser **M36 → M40**.
    - **Contratos y decisiones.** «C-QF-PRF», «C-QF-PUB», «C-QF-PORT», «C-QF-GRD», «C-QF-IMP1..10» y «C-QF-NOTE1..8» (no son
      los C1-C14 de Planes ni los C-* de otras tandas). Las decisiones de Martin del 18-nov son las de §37.2 sobre CF6a/b/c
      (asentadas en sus Rondas); las «decisiones técnicas del orquestador» de Z van en AUDIT «Ronda CF6d».
    - **Hallazgos.** «QF-<SESIÓN>-Hn» / «-Dn» (QF-MIG-H1, QF-PSM-H2, QF-PRF-D3, QF-STG2-D1, QF-E2E-B-H2…), «W0-REV-n»..«W3-REV-n»,
      «INT-W1-Hn»..«INT-W3-Hn», «ZA-1..9», «ZB-1..11», «ZF1-H1..H3» y «ZG-1..5» **de CF6d** (AUDIT «Ronda CF6d»): no son H1-H6
      ni los de otras tandas. El «Recap de pendientes (CF6a..CF6d)» de AUDIT junta los defaults sin confirmar de CF6.
    - **IDs de test** `[CF6D-<SESIÓN><n>]`: `[CF6D-MIG1..6]`, `[CF6D-LK1..4]`, `[CF6D-PSM1..2]`, `[CF6D-PORT1..6]` /
      `[CF6D-PORT-R1/R2]`, `[CF6D-PUB1..7]`, `[CF6D-HCR1..2]`, `[CF6D-PRF1..6]`, `[CF6D-UIX1..4]`, `[CF6D-K1..4]`,
      `[CF6D-STG1..3]`, `[CF6D-ACT1..4]`, `[CF6D-C1..5]` (commit), `[CF6D-PAT1..2]`, `[CF6D-SUP2..5]`, `[CF6D-LEAK0..6]` /
      `[CF6D-LEAK-B0..B7]`, `[CF6D-UR1..4]`, `[CF6D-UC1..3]`, `[CF6D-UP1..2]`, `[CF6D-GRD1..3]`, `[CF6D-INT3-1]`,
      `[CF6D-ZF1-1..11]`, `[CF6D-E2E1..5]`, `[CF6D-E2E5a..i]`, `[CF6D-E2E6a..b]`, `[CF6D-E2E7a..b]`. `[CF6D-*]` (con D) no
      son los `[CF6-*]` de CF6a/b/c.
    - **Migración y ADR.** «M40» = `cf6d_nota_consultorio` (`Patient.officeNote*`, `PatientImportRow.note`, 3 CHECK y el
      parcial de «Ya importados»); **ADR-055** = «Nota del consultorio».
    - **Vocabulario.** **«Nota del consultorio»** = `Patient.officeNote` (+ sello `officeNoteUpdatedAt` /
      `officeNoteUpdatedByUserId`): nota interna del equipo, **no** es HC, ni `Patient.notes` (HC congelada), ni
      `PatientClinicalSummary`, ni la «nota de la fila» del import (`PatientImportRow.note`, que la llena al confirmar).
      **«Ya importados»** = pestaña del import con las unidades FILL/SAME cuyo paciente ya entró con un lote confirmado
      (aviso `PREV_IMPORTED`, «No importar» precargado); no es «Import deshecho» ni «Archivados». **«No importar»** =
      decisión `DISCARD` (antes «Descartar»); «Ignorar columna» es la opción del mapeo. **«Mi perfil»** = la pestaña
      personal de Configuración `?tab=mi-perfil` (foto y matrícula de la persona): **no** es «Mi perfil público» (la
      página pública del profesional) ni «Mi agenda».
  - **§38 del plan (19-nov; «GA» = cara pública, marca, ayuda, cobros y nivel enterprise; plan
    `~/.claude/plans/necesito-que-asumas-el-nifty-flask.md`, que sigue la numeración de `…-prancy-rossum.md`; rama
    `refactor-landing-social-manual`, creada desde `5f8f5db`):**
    - **Etapas y bloques.** 1 · Visual: «LAB» (dirección de arte; «LAB-1» logo, «LAB-2» patrones, «LAB-3» landing y
      «LAB-4» sistema son **rondas de prototipos**, no olas), «WEB» (landing y páginas públicas: olas WEB-0..WEB-3 y
      WEB-Z), «LOAD» (estado de carga en toda la app: olas W0..W3 y Z; sesiones LOAD-K, -RT, -BX, -MNT, -NAV, -SUB, -SKL,
      -AG, -PAC1/2, -CFG, -SHL, -PLT1/2, -PUB, -MISC y -E2E), «TRX» (transiciones entre páginas: TRX-0 prototipo, TRX-A app
      y Plataforma, TRX-W landing), «SEO» (SEO-0 slugs, SEO-K `lib/seo/*`, SEO-1 sitemap y robots), «GA4» (medición del
      sitio público y del alta: GA4-0, -K, -MNT, -LEG, -SRV), «OFE» (oferta, descuento anual, precio del Sitio y días de
      prueba configurables desde Plataforma › Precios), «SIT» (sitio del consultorio en tres niveles + `/consultorios`) y
      «MKT» (kit de marca e Instagram en `brand-kit/`, MKT-0..3). 2 · Orden y ayuda: «SET» (Configuración y perfil,
      SET-0..3) y «AYU» (ayuda, FAQ y manual por rol, AYU-0..3). 3 · Cobros: «ENT-1» (cimientos y staging), «BIL» (Mercado
      Pago real, alta autogestionada, anual y Sitio, BIL-0..4) y «TRF» (transferencias: TRF-0 spike, olas TRF-S y TRF-P).
      4 · Salida: «ENT-2» y el gate «GA-Z». «ENT-0» = la auditoría enterprise de solo lectura. El «-Z» de cada bloque no
      es el ZA/ZB/ZF/ZG de otras tandas. Orden desde la corrida 3: plan §9b.
    - **No confundir.** «WEB-0 A..E» son **sesiones** de la ola WEB-0 (0-A reservas y guards, 0-B rutas, 0-C config,
      0-D movimiento y primera escena, 0-E matriz de planes; «WEB-0 ZF» = su fixer), no las olas A0-A3. «SIT» toca la
      misma sede `/<slug>` que «SD» de CF3 (ADR-036) pero no es SD; el «SIT-0» del 19-nov fueron los prototipos y las
      olas del diseño son «SIT-W0..W4» y «SIT-Z» (`ga-sit-design.md`, con «C-SIT1..12» y defaults «D-SIT-1..27», que no
      son las D-GA). «LOAD» (UI que muestra que carga, IDs `[GA-LOAD-*]`) **no** es «ENT-LOAD», la prueba de carga en
      staging de ENT-0 (P-4). **«GA4» es Google Analytics 4**, no el plan «GA». «SET» no es «Ajustes» del portal ni una
      sesión de ajustes de otra tanda. «BIL» no es el rol Facturación (`BILLING`) ni las sesiones `PP-PAY`. «ENT-0/1/2»
      no son las «INF-*» de T6/T7. «NX» (Next 16 + React 19) y «PLAT» (Prisma 7, ESLint 9, Node 24) son tandas que
      **propone** ENT-0, sin planning; «PLAT» no son los `[CF6-PLAT*]`.
    - **Ejecutado (commits locales, sin push):** `4c88899` LAB-1, LAB-2, LAB-3, SET-0, ENT-0 y MKT-0 (investigación de
      redes) · `1ff0d31` WEB-0 A, C y E (+ revisor y ZF), AYU-0, BIL-0 y TRF-0 · `0f567ec` SIT-0 · `2292b8c` ronda 2
      (LAB-4 sistema y landing v2, patrones, planes v2, diseño SIT-D y relevamiento LOAD-0) · corridas 3-5 · corrida 6
      `b2fe601..ac2ae32` (OFE + SIT) · corrida 7 `14727f1..5828c672` (SET + MKT-3). Lo que sigue (AYU lo hace Martin;
      diferidos de SIT, después corrida 8 = ENT-1 → BIL → TRF): plan §9b y ROADMAP fila 25.
    - **Migraciones y ADR (renumeradas el 20-nov).** Escritas en la corrida 6, solo en local: «M41» = `ga_planes_oferta`
      (OFE), «M42» = `ga_sitio_niveles` (SIT; con el permiso propio de `/consultorios`) y **«M42b» =
      `ga_sesiones_revocadas`** (solo `UserProfile.sessionsValidAfter`; la usa SET). Reservadas: «M43» =
      `ga_billing_anual_sitio` (BIL; lleva la columna del identificador de cliente de GA4), «M44» = `ga_transfer_saas`
      (TRF-S), «M45» = `ga_transfer_pacientes` (TRF-P). Todas después del push único de CF6 (M36 → M40 → M41 → M42 →
      M42b). `ga-sit-design.md` todavía dice «M41» por el sitio: manda la del plan. ADR-056 = sitio en niveles (con OFE),
      ADR-057 = ayuda y contenido, ADR-058 = pago anual y alta autogestionada, ADR-059 = transferencias, ADR-060 =
      entornos y staging.
    - **Decisiones y contratos.** «Decisiones 1-9 de GA» = las de Martin del 19-nov (§38.2: precios, anual −10 % y prueba
      de 14 días —el 21-nov, 15 % y 30 días—, sitio en tres niveles, oferta lanzamiento, orden, Salas desde Consultorio, prototipos primero); la 10
      (LAB-1 elegido) y la 11 (LOAD) son del 20-nov, y las elecciones sobre prototipos y ronda 2 van en §38.2b y §38.2c
      (AUDIT «Ronda GA» › «Decisiones del 20-nov»). «D-GA-1..18» son las decisiones con default (§38.11; D-GA-14 = solo
      Salas pasa a Consultorio, D-GA-16 = kinesiología y osteopatía en el SEO, D-GA-17 = `/consultorios`, D-GA-18 =
      intensidad de TRX); **D-GA-6 (GA4 con consentimiento) y D-GA-15 (se mantiene el «Sello C») están cerradas**. No son
      las CF-D* ni las D-CF*-n. Contratos «C-WEB*», «C-SIT*», «C-AYU*», «C-BIL*» y «C-TRF*» (los fija el diseño de cada
      tanda; no son los C1-C14 de Planes) y «C-F7.1», enmienda posible de C-F7 (Ola F) si LAB elige movimiento con
      librería.
    - **Hallazgos.** «M1/M2» (medios) y «B1..B8» (bajos) del revisor de WEB-0 son **de GA WEB-0** (AUDIT «Ronda GA»): no
      son los M1-M6 de CF4 ni los M*/B* de otras rondas. Las brechas de ENT-0 llevan guion: «S-1..12», «D-1..8»,
      «O-1..9», «P-1..6», «L-1..7», «B-1..8» y «X-1..7» (`.docs/plannings-claude/ga-ent0-auditoria.md`): «B-n» no son los
      B1..B8 de WEB-0, «D-n» no son las D-GA, «L-n» no son las «LG-*» de PV ni las «LEG-*» de CF6c y «P-n» no son las
      olas P0-P4. En TRF-0, «(S)» = consultorio → plataforma y «(P)» = paciente → consultorio (olas TRF-S y TRF-P).
    - **Corrida 6 (21-nov; OFE + SIT, AUDIT «Ronda GA · corrida 6», diseño `wip-20/ga-c6-design.md`).** Sesiones
      «C6-MIG» (W0), «OFE-S», «SIT-K», «SIT-G», «SIT-SNAP», «SIT-S», «SIT-R0», «OFE-UP/WEB», «SIT-RB», «SIT-RP»,
      «SIT-WEB», «SIT-UE», «SIT-UP» y «SIT-BIO/UT»; cierre con un revisor y un fixer. Hallazgos «C6-ZA-1..11» (revisor) y
      «C6-QA-1..3» (QA), de esta corrida: no son los ZA de otras tandas ni los H1-H6; «C6-H1..» son los del relevamiento del
      diseño. Contratos «C-OFE*» / «C-SIT*», defaults «D-OFE-n» / «D-SIT-n». IDs de test `[GA-OFE-*]`, `[GA-SIT-*]`,
      `[GA-C6-ZF-*]` (fixer), `[GA-C6-PRE*]` (precheck) y `[GA-SET-MIG*]` (M42b). Vocabulario: **«etapa»** = «lista» o
      «anual» de la cara pública (interruptor de Plataforma › Precios, nace en «lista»; reemplaza `PRICING_STAGE`);
      **«nivel»** = Base o Sitio, calculado (Sitio PRO es a presupuesto, sin nivel propio); **«otorgamiento»** =
      `TenantSiteGrant` (`LEGACY` / `PLATFORM` / `PURCHASE` / `ANNUAL_BONUS`); **«clásico»** = el diseño de la sede de CF3
      (`template` NULL, congelado, lo de los ya publicados); **«Precisa»** = el único estilo del Sitio construido.
    - **Corrida 7 (21-nov; SET + MKT-3, AUDIT «Ronda GA · corrida 7», diseño `wip-20/ga-set-design.md`, ADR-061).**
      Sesiones «SET-1AC», «SET-1B», «SET-1D», «SET-2GE», «SET-2C», «SET-2F», «SET-2S», «SET-2PA», «SET-2MLX», «SET-2B»,
      «SET-3K», «SET-3P», «SET-3A», «SET-3U» y «MKT-3». Hallazgos «C7-ZA-1..11» (revisor) y «C7-QA-1..6» (QA), de esta
      corrida. Contratos «C-SET1..24», defaults «D-SET-1..27»; «S20..S28» son los supuestos de seguridad de la cuenta de
      `scripts/diagnose-auth.ts` (no los del OTP ni los de T5). IDs de test `[GA-SET-<sesión>-<n>]`, `[GA-SET-3K-REV*]`
      (corte), `[GA-C7-ZF-*]` (fixer), `[GA-SET-E2E-*]` y `[GA-SET-SEG-*]`. Vocabulario: **«hogar único»** = la única
      pestaña donde se edita una opción (`data-set-home`; las demás puertas son enlaces o solo lectura); **«alias»** = URL
      vieja → pestaña nueva (`CONFIG_TAB_ALIASES`); **«corte»** = `UserProfile.sessionsValidAfter` (M42b): todo token con
      `iat` anterior no entra; **«Mi cuenta»** del portal = `/portal/perfil` (hub), no la sección «Mi cuenta» de
      Configuración.
    - **Tanda pre-push WA2 (24/25-nov; plan `…-nifty-flask.md` §13, AUDIT «Ronda GA · WA2», diseño
      `wip-20/ga-wa2-design.md`, ADR-062).** Bloques «BK» (modal «Nuevo turno»), «TEL» (teléfonos), «WA2» (WhatsApp v2),
      «PRC» (precios), «LEGC» (`/condiciones` y botones del pie) y «MKT» (redes sin montos; no son las MKT-0..3 de la
      etapa visual). Olas «W0a/W0b», «W1a», «W1b», «W1c», «W2a», «W2b», «W3a», «W3b», «W4» y «Z». Sesiones «WA2-MIG»,
      «PRC-MIG», «TEL-K», «WA2-K1», «WA2-K2», «WA2-ACC», «WA2-OUT», «WA2-FAKE», «WA2-T», «BK-K», «BK-S», «MKT-P», «MKT-G»,
      «LEGC-K», «WA2-HOOK», «WA2-REM», «WA2-WH», «WA2-ACT», «WA2-CONS», «TEL-UI», «TEL-S1», «TEL-S2», «WA2-U-CLINIC»,
      «WA2-U-MINE», «WA2-U-PLAT», «BK-U1», «BK-U2», «TEL-U-PAT1», «TEL-U-PAT2», «TEL-U-PUB», «TEL-U-CFG», «TEL-U-SHOW»,
      «WA2-E2E», «BK-E2E» y «WA2-DIAG»; cierre «ZA/ZB» (revisores), «ZF1/ZF2» (fixers: **no** son los ZF de ninguna tanda
      anterior), «ZG» (gate) y «DOC». Hallazgos «ZA-1..4» y «ZB-1..9» **de WA2** (no los de otras tandas). Contratos
      «C-TEL-1..3» y «C-WA2-1»; defaults «D-WA2-2..15», «D-TEL-1..4», «D-BK-1..2», «D-PRC-3» y «D-MKT-1» (no son las D-GA ni
      las D-SIT/D-SET). «M42c» = `ga_wa2_whatsapp_v2`, «M42d» = `ga_precios_lista_anual` (M43 sigue reservada para BIL);
      ADR-062 = «WhatsApp v2 y teléfonos E.164». `diagnose-whatsapp` S14..S19 = coexistencia (no son los S14..S19 de
      `diagnose-auth`). IDs de test `[GA-WA2-*]`, `[GA-TEL-*]`, `[GA-BK-*]`, `[GA-PRC-*]`, `[GA-LEGC-*]` y `[GA-MKT-*]`.
      Vocabulario: **«remitente»** = la cuenta de WhatsApp elegida para un turno (consultorio o profesional); **«número
      propio»** / **«Mi WhatsApp»** = la cuenta del profesional (`?tab=mi-whatsapp`); **«coexistencia»** = el número sigue
      en la app WhatsApp Business; **«avisos activados por defecto»** = `Tenant.waConsentDefault` (casilla pretildada);
      **«preset»** = el consentimiento se dio con la casilla pretildada sin destildar; **«E.164»** = la forma guardada de
      todo teléfono (`+549…` celular, `+54…` fijo, `+cc…` extranjero).
    - **Salida a prod (29-nov) y hotfix HF (29/30-nov).** IDs de test `[HF-<sesión><n>]` con sesiones MIG, MAIL, AG, WEB, NOTE, ARC, TRN, PASS y HIDE (`[HF-PASS1]`, `[HF-ARC-U3]`, `[HF-HIDE-B1]`): **no** son los HF-1a/1b/2a/2c/3 de la Tanda A ni los H1-H6. «M42e» = `hf_pasaporte` (pasaporte opcional + «No mostrar» un cancelado; pendiente en prod). «GO-A1..A5» y «GO-PRC» = sesiones del paso A de la salida a prod; «D-GO-1..3» = defaults de la salida (Mercado Pago sandbox global en ventana, WhatsApp sandbox en modo desarrollo, Upstash antes de abrir el alta). «D-HF-1..7» = defaults del hotfix (AUDIT «Ronda GA · hotfix post-deploy»).
    - **IDs de test** `[GA-<BLOQUE>-<sesión>-<n>]`: `[GA-WEB-0A-1..7]`, `[GA-WEB-0C-1..6]`, `[GA-WEB-0E-1..9]` y
      `[GA-WEB-ZF-1..2]` (fixer), más `[GA-LOAD-<sesión><n>]`, `[GA-TRX-A1..3]` / `[GA-TRX-W1..2]`, `[GA-SEO-…]`,
      `[GA-GA4-…]` y los de la corrida 6 (arriba). Chequeos
      del `--pre` sin migración: `pre.WEB.reservedSlugs` (FAIL frena; se vuelve a correr con los slugs de SEO-0) y
      `pre.WEB.dormantRooms` (informativo).
    - **Vocabulario.** **«Base» / «Sitio» / «Sitio PRO»** = los niveles del sitio del consultorio en `/<slug>` (incluido
      · $149.000 por única vez · a presupuesto): no son el «sitio de la marca» (la landing y las páginas de WEB) ni la
      `Location`. **«Oferta lanzamiento»** = el Sitio bonificado pagando el año al empezar en Consultorio o Clínica.
      **«Salas dormidas»** = salas (`Room`) de un consultorio sin el módulo `salas` (PL-D7); desde WEB-0E las de un
      Consultorio despiertan con el deploy. No es la «Sala de espera» (`salaEspera`, sigue en Clínica). **«Escenas de
      producto»** = `components/scenes/`: pantallas del producto con datos ficticios animadas por
      CSS, sin montar los componentes reales. **«Prototipo»** = HTML suelto de `brand-kit/prototipos/` para elegir: no
      es código de producción ni rigen ahí el bundle ni los contratos; lo elegido se reconstruye en la app.
      **`brand-kit/`** = paquete aparte, versionado y fuera del build (`tsconfig`, `.vercelignore`, eslint;
      `brand-kit/out/` ignorado): no es `design_source/` (ignorado, prototipos de VX0). **«Sello C»** = el logo, que se
      mantiene (D-GA-15 cerrada); **«monograma CO»** = la evolución descartada; **«sigla CO»** vive en el movimiento y en
      los patrones. **«A1..A6» / «C1»** = animaciones oficiales del logo de LAB-1 (no las olas A0-A3 ni los A1/A2 de CF):
      **«A4»** = el indicador de carga (spinner en todo botón con `aria-busy`), A2 = latido. **«Barra de navegación»** =
      la barra fina que se va llenando arriba al navegar o enviar un form (`html[data-nav]`): no hay sello que orbita ni
      pastilla. **«Precio equivalente»** = el mensual equivalente pagando el año (con el descuento anual), el que se
      muestra en grande; el regular va más chico y sin tachar, y el interruptor «Pagar mensual» muestra los de lista.
  - «Plan» choca en tres sentidos: plan de tratamiento, plan SaaS del tenant y plan de la obra social.
  - «Vertical» (`Tenant.vertical`: General / Kinesiología) es el tipo de consultorio: no es la «disciplina» de un
    servicio o plan (Kine / Osteo) ni el plan SaaS (`Tenant.plan`). «Kine PRO» = vertical Kinesiología + plan PRO.
- **Nada se borra en duro desde la app (BC4, ADR-050).** Lo que el usuario «elimina» se archiva (`archiveStamp` /
  `restoreStamp`, CAS y `auditArchiveInTx` en la misma tx) y se restaura desde Configuración › «Archivados». La regla la
  custodia `tests/unit/arc-no-hard-delete.test.ts`: allowlist exacta con motivo y cantidad; agregar un `.delete` /
  `.deleteMany` / `DELETE FROM` / `storageRemove` = cambiar el test con su motivo, nunca para pasar el gate. Lo archivado
  no se purga: se borra solo a pedido expreso del paciente (regla del 15-nov; la función va en CF6).
- Las skills genéricas de `.claude/skills/` no mandan sobre `.docs/`, sobre AGENTS.md ni sobre este archivo.
