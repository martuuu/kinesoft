# Runbook de migraciones — dev (local Docker) y prod (Supabase)

> Guía operativa para el dueño. Los comandos están listos para copiar/pegar.
> El agente **solo** aplica migraciones en LOCAL; producción la ejecuta el dueño,
> en el orden que el agente deja escrito al cerrar cada bloque.
> Reescrito en A0b/A0c (2026-09-29): **ya no se comenta/descomenta el `.env`**.

---

## Estado y orden vigente (18-nov-2026) — **manda sobre todo lo de abajo**

> Prod se reseteó el 29/30-oct ([RESET-PROD.md](historico/RESET-PROD.md)): `db:prod:deploy` aplicó desde cero las 47 del repo
> (hasta **M19**) y desde ahí prod tiene **un cliente vivo**. M20 y M21 se aplicaron el 02-nov con el push de CF2
> (`c288e5d`); M22, M23 y M24, el 05-nov con el push de CF3 + CF3b; **M25 → M35 + M33b, el 16-nov con el push único del
> Bloque C** (`f843f84`; su guía quedó en el [Apéndice · Histórico](#apéndice--histórico)). Esta sección y las «Mxx en
> prod» son la referencia técnica de cada migración; [historico/PUSH-DIA.md](historico/PUSH-DIA.md) fue la guía del push
> de T3..PV (archivada).

- **29-nov (hotfix post-deploy): prod tiene las 73 del repo hasta M42d** (M36 → M42d aplicadas con la salida a prod de GA,
  `main` = `17473858`). **Una migración nueva pendiente: M42e `20261130120000_hf_pasaporte`** (pasaporte opcional del
  paciente; ver [«M42e en prod»](#m42e)). Local: 74. Los bullets de abajo son la historia de esa salida.
- **GA corrida 6 (21-nov, rama `refactor-landing-social-manual`) suma 3 pendientes al mismo push: M41, M42 y M42b** (ver «M41 en prod», «M42 en prod» y «M42b en prod»; local 71, `--post` local 188 PASS · 0 WARN · 0 FAIL · 3 SKIP). Van después de M40 y antes del deploy del código.
- **GA tanda WA2 (25-nov, misma rama) suma 2 más: M42c y M42d** (ver [«M42c en prod» y «M42d en prod»](#m42cd); local 73). Van después de M42b y antes del deploy, con `WHATSAPP_MODE=off`: el push único queda **M36 → M42d** (diez migraciones).
- **Prod: 63 migraciones** (hasta M33b `20261117120000_bc_guardas_import_autor`). **Local: 73. Pendientes en prod: 10 (M36 → M40 de CF6 y M41 → M42d de GA, bullets de arriba). De CF6: 5 (M36 y M37 de CF6a, cerrada el 17-nov; M38 de CF6b y M39 de CF6c, cerradas el 18-nov; M40 de CF6d, cerrada el 18-nov; ver «M36 en prod» … «M40 en prod»). CF6 + CF6d están completas en `develop` y, con GA, en la rama `refactor-landing-social-manual` (HEAD `59ebedac` al 26-nov; `develop` es su ancestro por ff) y el gate final ZG de CF6d (18-nov) dio verde sobre las 5: `--post` local 174 PASS · 0 WARN · 0 FAIL · 3 SKIP, `migrate diff` = las 41 aceptadas (M40 no suma).** No se aplican sueltas: salen juntas en la ventana del push único de CF6 (abajo).
  `origin/main` = `f843f84`. El push único del 16-nov (01:30-02:00): `--pre` 103 PASS, backup 1,7 MB, `db:prod:deploy`
  M25 → M33b sin errores, `--post` 147 PASS / 1 SKIP.
- **Lo que sigue: el push único de CF6** (plan `~/.claude/plans/necesito-que-asumas-el-prancy-rossum.md` §36 y §37).
  Cuatro tandas **CF6a → CF6b → CF6c → CF6d** (CF6d = QA y feedback del cliente antes del push, §37), con commit local por
  ola en `develop` (desde `main` = `f843f84`; el agente no crea ramas), **cinco migraciones nuevas M36 → M40, todas
  aditivas** (M36 y M37 de CF6a, ✅ 17-nov; M38 de CF6b, M39 de CF6c y M40 de CF6d, ✅ 18-nov; cada una con su «Mxx en
  prod»), y **un solo push al final** (decisión 9 de Martin, 17-nov). El ítem 7 de CF6 (inventario de configuraciones) queda
  para una sesión aparte. M29 sigue reservada (reintegro parcial del plan). Orden por timestamp:

  | # | Carpeta | Tanda | Qué hace | Locks |
  |---|---|---|---|---|
  | M36 | `20261118120000_cf6_guardas` | CF6a | 1 función y 2 triggers (sin borrado duro de archivos; no reabrir turnos de un «Import deshecho») | SHARE ROW EXCLUSIVE breve sobre `PatientFile` y `Booking` |
  | M37 | `20261119120000_cf6_ejercicios_autor` | CF6a | `Exercise.audience` + CHECK (sin backfill) | ACCESS EXCLUSIVE breve sobre `Exercise` |
  | M38 | `20261120120000_cf6_plan_sena_multa` | CF6b | `PlanPolicyRule`, `PlanDeposit`, `TreatmentProgram.planRuleId`, segunda fuente de asignaciones, cargo de turno de plan; 3 funciones reemplazadas | ACCESS EXCLUSIVE sobre `TreatmentProgram`, `BookingFee` y `OnlineChargeAllocation`: **fuera del horario del turnero** |
  | M39 | `20261121120000_cf6_supresion` | CF6c | `PatientErasureRequest` (constancia del pedido) | SHARE ROW EXCLUSIVE breve sobre `SupportThread` |
  | M40 | `20261122120000_cf6d_nota_consultorio` | CF6d | `Patient.officeNote*` («Nota del consultorio»), `PatientImportRow.note`, 3 CHECK y el parcial de «Ya importados» (ver «M40 en prod») | ACCESS EXCLUSIVE breve sobre `PatientImportRow` y después `Patient`: **sin importaciones abiertas** (`pre.M40.activity`) |
  | M41 | `20261123120000_ga_planes_oferta` | GA c6 | `SaasOfferConfig` (oferta vigente, 15 %) + `SaasOfferChange` (historial, solo inserción) (ver «M41 en prod») | SHARE ROW EXCLUSIVE breve sobre `SaasPlanConfig` |
  | M42 | `20261124120000_ga_sitio_niveles` | GA c6 | `TenantSite`, `TenantSiteGrant` (+ backfill LEGACY), `TenantSiteImage`, `Location.arrivalNote`, `SupportThread.topic`, `Practitioner_bio_check` (ver «M42 en prod») | SHARE ROW EXCLUSIVE sobre `Tenant`; ACCESS EXCLUSIVE breve sobre `SupportThread`, `Location`, `Practitioner` |
  | M42b | `20261125120000_ga_sesiones_revocadas` | GA c6 | `UserProfile.sessionsValidAfter` (corte de sesiones) (ver «M42b en prod») | ACCESS EXCLUSIVE breve sobre `UserProfile` |
  | M42c | `20261125130000_ga_wa2_whatsapp_v2` | GA WA2 | WhatsApp por profesional (`practitionerId`, coexistencia, respuesta propia), DROP del índice de una cuenta por consultorio (excepción aprobada), CHECK de cancelaciones, temas de ticket y consentimiento por defecto en `Tenant` (ver «M42c en prod») | SHARE ROW EXCLUSIVE sobre `Practitioner`; ACCESS EXCLUSIVE breve sobre `WhatsAppAccount`, `WhatsAppMessage`, `SupportThread` y `Tenant` |
  | M42d | `20261127120000_ga_precios_lista_anual` | GA WA2 | Solo datos: precios de lista, prueba de 30 días en Individual, oferta hasta el 31-03-2027 y etapa anual, con el rastro de Plataforma (ver «M42d en prod») | FOR UPDATE de 5 filas frías (`SaasOfferConfig`, `SaasPlanConfig`) |

  Cada una nace **sola en el W0 de su tanda**: se aplica en local (`dotenv -e .env.local -- npx prisma migrate deploy`),
  se verifica objeto por objeto y el DOC de cierre de esa tanda escribe su «M36 en prod» … «M40 en prod».
  <a id="push-cf6"></a>**Push único de CF6** (plan §36.5; mismo procedimiento que el del 16-nov: lo ejecuta **Martin, paso a
  paso por chat**, pega la salida entera de cada check y el agente la lee antes del paso siguiente; plan §37.5). Antes: el
  commit del árbol de Z de CF6d (excluir `error.jpeg`) y `git status` limpio.
  1. **Consola antes (días antes, sin tocar prod).**
     - **`PLATFORM_INBOX_EMAIL` en Vercel › Production** (ZA-3 de CF6c): desde CF6c, en Production «Suprimir» se niega con
       `no_inbox` si falta, porque sin esa casilla no sale la constancia que dice qué supresiones repetir después de un
       restore. No frena el push, pero setearla antes deja la supresión lista desde el primer día (si se setea después,
       redeploy). [EXTERNAL-CONFIG](EXTERNAL-CONFIG.md) (fila `PLATFORM_INBOX_EMAIL`) y [DEPLOYMENT «Variables de
       entorno»](DEPLOYMENT.md).
     - **Bucket `exercise-media` ampliado** en Supabase › Storage (7 tipos, 50 MB; P0-DOC2-H1, decidido el 18-nov:
       [EXTERNAL-CONFIG §0.21](EXTERNAL-CONFIG.md#f1)).
     - `pg_dump` 17 en el `PATH` (con el 14, `pre.pgdump.version` da FAIL; P0-PRE-H4) y `.env.prod.local` con
       `DATABASE_URL` y `DIRECT_URL` (`grep -c`).
     - Pendientes de P6 del 16-nov que conviene cerrar: `CRON_SECRET` + `CRON_HOURLY_URL` en GitHub Actions (abajo).
  2. **`--pre` (solo lectura, puede ser el día anterior):** `KINESOFT_CONFIRM_PROD=<ref> npm run db:prod:precheck -- --pre`.
     Todo FAIL frena. **Tienen que dar 0 o PASS:** `pre.M36.undoneOpen`, `pre.M38.depositDrift`, `pre.M38.md5` y
     `pre.LEG.portalTerms` (toda cuenta del portal con los legales aceptados tiene `LEGAL_VERSION`; si no, el gate por
     versión del portal la mandaría a re-aceptar al deployar). `pre.LEG.notice` da PASS «versión inicial: no hay aviso que
     exigir» (CF6 no sube `LEGAL_VERSION`). La cadena: `pre.M36..M40.lastMigration` = «última = M33b (M36 → M40 van
     juntas)». **`pre.M40.activity`** (WARN, nunca FAIL): con una importación confirmándose, deshaciéndose o un borrador
     tocado hace menos de 30 min, se espera o se le pide a TMP que no importe. Informativos para el mensaje a TMP:
     `pre.M37.authors`, `pre.M38.planBookingDeposits`, `pre.M39.info` y `pre.M40.info`.
  3. **Mensaje a TMP antes de la ventana** (lo arma el agente con esos números; lo manda Martin): ejercicios (desde ahora
     solo el autor edita y «Solo yo» es privado), seña y multa del plan (nacen apagadas; un turno de plan deja de ofrecer
     seña por turno; finalizar un plan perdona la seña pendiente), supresión de la cuenta del portal a pedido del paciente
     (el consultorio recibe un aviso; ninguna ficha se borra hasta los Términos v2), lo de CF6d («Mi perfil» para la foto;
     la «Nota del consultorio» en el perfil, interna; al importar: nota por fila, «No importar» y «Ya importados»; sede y
     turnero más prolijos en el celular; el alta del portal viene precargada), el horario de mantenimiento y **que no
     importen pacientes durante la ventana** (M40).
  4. **Ventana fuera del horario del turnero y sin importaciones abiertas** (M38 toma ACCESS EXCLUSIVE sobre
     `TreatmentProgram`, `BookingFee` y `OnlineChargeAllocation`; M40, sobre `PatientImportRow` y `Patient`): `--pre` otra
     vez → `npm run db:prod:backup` (verificar con `pg_restore -l` y el `ls -lh`) → `npm run db:prod:deploy` (M36 → M37 →
     M38 → M39 → M40; si una cae por 55P03 o 40P01: `migrate resolve --rolled-back <nombre>` y se reintenta **solo esa**,
     cada «Mxx en prod» dice cómo) → `npm run db:prod:status` («Database schema is up to date!») → **enseguida** `npm run
     db:prod:precheck -- --post`. Cualquier FAIL = no se pushea: pegar la salida.
     **Si una cae (vale para M36..M40, W0-REV-3 de CF6d):** después del P3009 la fila de esa migración queda en
     `_prisma_migrations` sin `finished_at` ni `rolled_back_at`, así que el `--pre` de antes del `resolve` da **FAIL
     esperado** en `pre.migrations.failed` (los `pre.Mxx.absent` / `lastMigration` de la caída sí dan PASS). Orden: `--pre`
     (leer los locks; ese FAIL es el esperado) → `migrate resolve --rolled-back <nombre>` → `--pre` limpio → `db:prod:deploy`.
  5. **Push (misma ventana):** `git checkout main && git merge --ff-only develop && git push origin main` (si `--ff-only`
     falla, frenar). En el log de Vercel, `[vercel-build]` tiene que decir «No pending migrations»; si intenta aplicar algo,
     frenar y pegarlo. `develop` se pushea **después** de `main` (los Preview usan la base de prod y no migran).
     **Superado el 26-nov:** el push de CF6 ya no sale solo; sale junto con GA, desde la rama
     `refactor-landing-social-manual` y con M41 → M42d: ver [«Push de la salida a prod del 26-nov»](#push-ga-26nov).
  6. **Humo post-push** con la lista del plan §36.8 (ítems 1-18) y la de §37.7 (ítems 1-9) en el consultorio de QA, nunca
     en TMP: [QA «CF6a», «CF6b», «CF6c» y «CF6d»](QA.md).

  **Rollback de CF6:** código con «Instant Rollback» de Vercel (seguro con las 5, sin pérdida de datos: con M37 los «Solo
  yo» vuelven a verse; con M38 y señas ya cobradas a mano, el código viejo subestima «Pagado», deja la seña fuera de Caja /
  Ingresos / Reportes —el arqueo no cierra hasta volver a deployar: avisar a TMP— y el export completo falla; detalle en
  «M38 en prod»; con M39, los pedidos de supresión ya creados quedan como constancia y nadie los ve hasta volver a
  deployar; con M40, las notas del consultorio ya cargadas quedan en la base y nadie las ve hasta volver a deployar, y las
  filas de importaciones en revisión conservan su nota). La base, solo ante pérdida real de datos; si se restaura un
  backup, ver [«Repetir supresiones después de un restore»](#repetir-supresiones).

  <a id="legales-push-ab"></a>**Después, con el abogado: dos pushes chicos, sin migración** (C-LEG6 y C-LEG7; nunca un cambio
  automático por fecha, D-CF6-C13). Cada uno con su gate local completo y su commit; el `--pre` de prod se corre igual.
  - **Push A «publicación»** (el día del OK del abogado): texto final en `components/legal/next/*` (y sacar las marcas
    `// a-confirmar-abogado` resueltas); en `lib/legal.ts`, `LEGAL_NEXT = { version: <fecha de vigencia>, label,
    status: "announced" }` (la vigencia tiene que quedar **≥ hoy(AR) + 15 días** desde el primer envío del aviso, si no
    la acción se niega) y `LEGAL_ENTITY` con los datos de Martin (C-LEG8); `tests/unit/pv-k-legal.test.ts` (el literal de
    `LEGAL_ENTITY`). Efecto: `/terminos/proxima` y `/privacidad/proxima` pasan a 200 (`noindex`), la casilla de las altas
    suma «El <fecha> entra en vigencia una versión nueva: leela acá.» y Plataforma › Legales ofrece «Enviar aviso».
    Después del deploy, el superadmin manda el aviso desde Plataforma › Legales hasta «Aviso completo» (y «Reintentar los
    fallidos» a los 10 min si hubo). Con LEG-NOTICE-D3, el aviso queda completo recién con 0 fallidos reintentables.
  - **Push B «vigencia»** (≥ 15 días después de la fecha de «Aviso completo»): en `lib/legal.ts`, `LEGAL_VERSION` y
    `LEGAL_VERSION_LABEL` de la v2, `LEGAL_NEXT = null`, la fila nueva de `LEGAL_HISTORY` con `noticeCompletedOn` = la fecha
    que muestra Plataforma › Legales, y `TENANT_RECORD_ERASURE_ENABLED = true` (prende el borrado de fichas, C-SUP12);
    `components/legal/current.ts` re-exporta el v2; `tests/unit/pv-k-legal.test.ts:16-17`; `[CF6-LEG-TXT1]` se reescribe;
    `[CF6-ZB1]` obliga a reescribir el copy de la hoja del portal (`eraseRecords`) y el `DECLINE_COPY` de la
    re-aceptación; el mail de `TERMS_PENDING` deja de salir. Docs: EXTERNAL-CONFIG y la decisión 14 de AUDIT. **Antes del
    push:** `pre.LEG.notice` en **PASS** contra prod (FAIL = sin `completed` de esa versión, con menos de 15 días o antes
    de la vigencia) y `pre.LEG.portalTerms` informativo (con la versión nueva, toda cuenta va a re-aceptar: es lo buscado).
    Con el flag prendido, el paso 8 de la supresión empieza a borrar fichas: ZA-1 (campanas por link exacto) lo aprobó
    Martin el 18-nov y SUP-ERASE-H3 (el encabezado y el nombre del archivo del lote del import) se hizo en CF6d.
- <a id="push-ga-26nov"></a>**Push de la salida a prod del 26-nov (CF6 + CF6d + GA + WA2: M36 → M42d, diez migraciones)** (plan
  `~/.claude/plans/necesito-que-asumas-el-nifty-flask.md` §14.5; lo corre Martin, paso a paso, y el agente lee cada salida).
  El código está en la rama `refactor-landing-social-manual` (HEAD `59ebedac` al armar esta guía), no en `develop`:
  `main` es ancestro de `develop` y `develop` lo es de la rama, así que los dos merges son **fast-forward**, sin tags ni PR.
  Las checklists de consola (Martin) y de QA están en [EXTERNAL-CONFIG «Salida a prod GA · 26-nov»](EXTERNAL-CONFIG.md#salida-ga-26nov)
  y [QA «Salida a prod GA · 26-nov»](QA.md#salida-ga-26nov). Orden, sin saltear:
  1. `git fetch origin && git status` (limpio) · `git rev-parse --short main origin/main` (los dos `f843f84`) ·
     `git merge-base --is-ancestor main develop && git merge-base --is-ancestor develop refactor-landing-social-manual && echo FF-OK`.
  2. `KINESOFT_CONFIRM_PROD=<ref> npm run db:prod:precheck -- --pre` (todo `pre.M36..M42d.*` y `pre.WEB.*` sin FAIL, y
     `pre.M42c.liveAccounts` en 0) → `npm run db:prod:backup` (verificar con `pg_restore -l` y `ls -lh`) →
     `npm run db:prod:deploy` (M36 → … → M42d) → `npm run db:prod:status` («Database schema is up to date!») →
     `KINESOFT_CONFIRM_PROD=<ref> npm run db:prod:precheck -- --post` (cualquier FAIL = no se pushea).
  3. **Push (misma ventana), desde ESTA rama:** `git checkout main && git merge --ff-only refactor-landing-social-manual &&
     git push origin main`. En el log de Vercel, `[vercel-build]` tiene que decir «No pending migrations»; si intenta aplicar
     algo, frenar y pegarlo.
  4. **`develop` recién después:** `git checkout develop && git merge --ff-only refactor-landing-social-manual && git push origin develop`.
  5. `--post` otra vez (`post.M42.legacyGap`) y el paso D del plan (`/precios`, `/condiciones`, Plataforma › Precios).
  > ⚠️ **No pushear la rama `refactor-landing-social-manual` ni `develop` antes de migrar.** Los deploys de Preview usan la
  > **base de prod** (no migran, `scripts/vercel-build.mjs:29-35`): un Preview con el código de M36 → M42d contra una base
  > sin esas columnas rompe en vivo y lee datos reales. **Y el build de Production auto-migra sin guarda de rama**: ese
  > mismo script corre `prisma migrate deploy` cuando `VERCEL_ENV=production`, así que el push a `main` antes de migrar a
  > mano aplica M36 → M42d sin backup ni precheck. Por eso el orden es migrar, `--post` y recién ahí `main`.
  > `KINESOFT_CONFIRM_PROD=<ref>` (el ref del proyecto Supabase de prod) va **en todo** `db:prod:precheck`: sin la variable el
  > script se niega a leer un destino remoto (`scripts/lib/assert-safe-target.ts`).
- **Pendiente de Martin del push del 16-nov (P6):** `CRON_SECRET` + `CRON_HOURLY_URL` en GitHub Actions
  ([EXTERNAL-CONFIG §0.20](EXTERNAL-CONFIG.md#pp)); el mensaje a TMP con lo que tiene que configurar (plazos del portal,
  modo de cobro de planes, y el plazo, la seña y la multa de cada profesional: la multa nació apagada); el humo de
  [QA «CZ»](QA.md) (16 ítems); el ensayo y el import real ([QA «BC1»](QA.md)); y `git push origin develop` (sigue en
  `2ac0635`). `develop` se pushea siempre **después** de `main`: los Preview de Vercel usan la base de prod y no migran
  (`scripts/vercel-build.mjs`).
- **Node 22** (Paso 0 de CZ, `e2644d2`): `package.json` tiene `"engines": { "node": "22.x" }` y Vercel › Project Settings ›
  General › Node.js Version está en **22.x** desde el P0 del 16-nov. **`22.x` y no `>=22`:** con `>=` Vercel salta solo a
  la próxima major. Por qué Node 22: `verifyOtp` de supabase-js falla en silencio en el server con Node 20 (filas
  PP-41/143/156 de `pp-hallazgos`). El local sigue en v20.19.4 (`test:e2e:otp` necesita 22).
- **Flags:** el código del 16-nov salió con los de siempre apagados: `PORTAL_AUTH_MODE` sin setear (= `link`), plazos
  del portal en NULL, `planPaymentMode = PER_BOOKING`, la multa apagada (M33) y `MP_CONNECT_MODE` como estaba. Prender el
  portal con código es aparte ([EXTERNAL-CONFIG §0.20](EXTERNAL-CONFIG.md#pp)). Las «M22 … M33b en prod» quedan como
  inventario de objetos (el `--post` los sigue verificando).
- **Sin staging y, desde el reset, sin reset** (hay datos reales): **precheck de solo lectura → backup →
  `db:prod:deploy` → postcheck → push**. Lo corre Martin; el agente verifica la salida que él pega.
- **Prechecks y postchecks automatizados:** `KINESOFT_CONFIRM_PROD=<ref> npm run db:prod:precheck -- --pre` y
  `… -- --post` (`scripts/prod-precheck.ts`, lógica en `scripts/lib/prod-precheck-core.ts`, una tx READ ONLY, tabla
  PASS/WARN/FAIL sin secretos, exit 1 si hay FAIL). Desde el Paso 0 de CF6a (C-P0-1..3) M25..M33b están en
  `APPLIED_MIGRATIONS`; `PENDING_MIGRATIONS` tiene **M36 … M42d** (cada tanda de CF6 y de GA sumó la suya con sus gates
  `pre.M3x.*` / `post.M3x.*`). El `--pre` **exige M12..M33b presentes** (aplicadas con su
  checksum y con sus objetos: `pre.state.*` + `pre.<key>.present`; una pendiente o con otro checksum es FAIL) y corre
  `pre.migrations.*`, `pre.repo.checksums`, `pre.M22.reservedSlugs`, `pre.WEB.reservedSlugs` y `pre.WEB.dormantRooms`
  (los tres siempre: dependen del código, no de una migración; ver «GA · WEB-0» abajo), `pre.activity.longTx` y
  `pre.activity.locks` (tablas `Booking`, `PatientFile`, `Patient` y `Exercise`; desde CF6b también `TreatmentProgram`,
  `BookingFee`, `OnlineChargeAllocation`, `Practitioner` y `Tenant`, P0-4; desde CF6d `PatientImportRow`, justo después
  de `Patient`), `pre.pgdump.version`, la Data API
  (`dataapi.anon`), los buckets (`storage.buckets`) y el rol. Los gates de aplicación de M25..M33b (`pre.M25.*` …
  `pre.M33b.*`, R1..R9 incluidos) se podaron con su migración aplicada, como antes los de M20..M24.
  El `--post` re-verifica M12..M35, M33b y las de CF6 aplicadas objeto por objeto, los md5 de las funciones y el checksum de cada migración
  contra el sha256 del repo. `post.M32.backfill` y `post.M33.f2Backfill` dan SKIP («verificado en el push del 16-nov;
  compara contra el instante del deploy»: eran de un solo uso) y el flag `--f2-deferred` ya no existe.
- <a id="ga-web0"></a>**GA · WEB-0 (sin migración; grupo `WEB` del `--pre`).** El `--pre` va **antes de pushear la rama que
  trae WEB-0**, no antes del push de las páginas públicas:
  - **`pre.WEB.reservedSlugs`** (FAIL frena). La reserva de `funcionalidades`, `precios`, `seguridad`, `ayuda` y `para`
    rige **desde que se deploya el código de WEB-0 A** (`RESERVED_SLUGS` de `lib/onboarding-logic.ts`), aunque las
    páginas todavía no existan: el portal, la PWA, el logo de la sede y los avisos ya descartan un slug reservado, así que
    el consultorio con uno de esos se queda sin sede, portal ni PWA. Con FAIL en una fila `Tenant`: renombrarlo antes del
    push (Plataforma → consultorio → slug). Ojo: el renombre deja el slug viejo como alias (`TenantSlugAlias`) y el
    `--pre` sigue en FAIL por esa fila; un alias así solo pierde la redirección de los links viejos, y Plataforma no tiene
    pantalla para quitarlo ni renombrarlo. Si aparece, frenar y decidir con el agente (aceptar ese FAIL sabiendo qué se
    pierde, o un arreglo puntual que decide Martin).
  - **`pre.WEB.dormantRooms`** (informativo: WARN, nunca FAIL). WEB-0E baja el módulo `salas` a Consultorio. Lista los
    consultorios en plan Consultorio con salas activas, franjas vigentes, turnos futuros o bloqueos con sala (cargados
    cuando fueron Clínica/Libre): con el deploy esas salas **despiertan** (el motor vuelve a estampar la sala de la franja
    y a chequear capacidad; las franjas guardadas mientras dormían no se chequearon contra choques de sala). WARN = alguno
    despierta: avisarle al consultorio antes del push, o ponerle «Salas» en «Deshabilitado a mano» desde Plataforma
    (consultorio → Módulos; se puede aunque hoy su plan no las traiga) para que sigan dormidas. Los que ya tenían `salas` en `moduleGrants` (andaban) o en `moduleRevokes` (siguen dormidas) salen
    aparte y no dan WARN.
- **`pg_dump` ≥ el server:** el del PATH de Martin es 14.18; antes del `--pre` y del backup,
  `export PATH="/opt/homebrew/opt/postgresql@17/bin:$PATH"` (el `--pre` marca FAIL `pre.pgdump.version` si no).
- **Histórico:** el push único del Bloque C (16-nov), el «go-live con reset» del 07-oct (nunca se hizo), las secciones de
  M3a/M4/M5 que dependían de él, el orden del go-live desde vacío y los deploys de §2.1-§2.4 están en el
  [Apéndice · Histórico](#apéndice--histórico).

**⚠️ Data API (bloque A, AUDIT `data-api-anon-sin-rls`; el `--pre` lo revisa como `dataapi.anon`):** en la consola de prod, Settings → API →
Data API: si `public` está expuesto, **desactivarla** (o sacar `public` de los schemas expuestos). Precheck de solo
lectura:

```sql
SELECT relname, relrowsecurity, has_table_privilege('anon', oid, 'UPDATE')
FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r';
```

**Las 7 de T3..PV** (M12 → M14 → M18 → M17 → M15 → M16 → M19, orden de timestamp) entraron con el reset; sus «Mxx en
prod» quedan como inventario de objetos (el `--post` los sigue verificando).

El deploy sale con `WHATSAPP_MODE`, `SAAS_BILLING_MODE`, `MP_CONNECT_MODE` y `DIRECTORY_MODE` en `off`
([PUSH-DIA.md](historico/PUSH-DIA.md) paso B).

**Estado y objetos por migración** (desde M1; la tabla numerada completa está en §2 «Tabla de migraciones»):

> Todas las filas están en prod (63 migraciones; el detalle por push, en §2 «Tabla de migraciones»). Donde una fila
> vieja dice «solo en el Docker local» o «sin push», es el estado con el que nació.

| Migración | Corrida | Estado |
|---|---|---|
| … todas las anteriores (tabla de §2, #1-#12) | A, B-pre | commiteadas |
| `20261004120000_plans_booking_link` (M1) | ES2a | commiteada (`0edb0c8`); el SQL no se toca |
| `20261007120000_tenant_verticals` (**M2**) | EV0 (ola V.0, sola) | **escrita y aplicada solo en el Docker local (07-oct), commiteada (`ddfdff3`)**. sha256 de `migration.sql` = `29649aa7fb7f4c1bc25eea9e5591a630569b632295961c315c6206c653cc8bb3`. `Tenant.vertical` (enum `TenantVertical`, default `KINESIOLOGY`), `Tenant.publicBookingEnabled` (default `false`) + bloque **guardado** `REVOKE … FROM anon, authenticated` (tablas, secuencias, rutinas y default privileges; en local no hay esos roles → NOTICE + no-op). `lock_timeout` 5 s |
| `20261008120000_billing_paid_at` (**M3a**) | ES3 (P3.0.0, sola) | **escrita y aplicada solo en el Docker local (08-oct), commiteada (`ad50059`)**. sha256 de `migration.sql` = `23a785a64586b6f8c481631620253790de7287fcf17f4ca9b7836f3bd8a75474`. Aditiva, sin backfill, `lock_timeout` 5 s: `Booking.copagoPaidAt TIMESTAMP(3) NULL` (fecha del cobro manual del copago; la escribe y limpia solo `toggleBilling`/`setBookingCopagoPaid`) + `UserPreferences.dashboardPrefs JSONB NULL` (`{revenueRange: 'month'\|'week'}`) con CHECK `UserPreferences_dashboardPrefs_object_check` (objeto o NULL). Verificada objeto por objeto; `migrate status` al día (30). Sin tabla nueva ni GRANTs. Orden para prod abajo («M3a») |
| `20261009120000_rooms` (**M4**) | SR (SR0, sola) | **escrita y aplicada solo en el Docker local (08-oct), commiteada (`5811ea2`)**. sha256 de `migration.sql` = `5ab748c120edead75ed2c8334a042404d0ced9d5776ce45d793d6e74dc7b5056`. Aditiva, sin backfill, `lock_timeout` 5 s: enum `RoomKind`; tabla `Room` (RLS ENABLE + FORCE + `Room_tenant_isolation`, sin GRANT: DEFAULT PRIVILEGES; CHECKs de nombre, `capacity` 1..50 y orden); `Location_id_tenantId_key`; `roomId` nullable en `PractitionerSchedule` (NO ACTION), `Booking` (RESTRICT, CHECK `Booking_room_location_check`) y `TimeBlock` (CASCADE, CHECK `TimeBlock_room_scope_check`), con FKs compuestas `(roomId, tenantId)` y `(roomId, locationId)`; índice parcial `Room_locationId_name_active_key` (**no se borra** si `migrate dev` lo propone: drift aceptado, «SR M4: DRIFT ACEPTADO» en el SQL y en `schema.prisma`). Verificada objeto por objeto en `tests/integration/rooms-m4.test.ts` (2 roles); `migrate status` al día (31); `guard:isolation` OK. Orden para prod abajo («M4») |
| `20261013120000_reception_call_realtime` (**M5**) | SV (ola SV0, sola) | **escrita y aplicada solo en el Docker local (13-oct), commiteada (`d70513a`)**. sha256 de `migration.sql` = `bb2aac28b8cf3ec331c93e0f9b1b8cd052dc50b521095febfaa768a40b3db2af`. Aditiva, sin backfill, `lock_timeout` 5 s: `Booking.calledAt TIMESTAMP(3) NULL` (estado «Llamado» de la Sala de Espera) con CHECK `Booking_called_requires_arrived_check` (`calledAt` exige `arrivedAt`); función pura `public.kinesoft_realtime_can_read(topic text, claims jsonb)` (IMMUTABLE, STRICT, PARALLEL SAFE, INVOKER, `search_path=''`, EXECUTE a `PUBLIC`: ningún GRANT a los roles de la Data API, guard 3c verde); bloque **guardado** (marcadores `REALTIME_POLICY`) que crea la policy `kinesoft_agenda_read` FOR SELECT a `authenticated` sobre `realtime.messages` (solo `extension='broadcast'`, sin policy INSERT: ningún cliente publica). En local no existe `realtime.messages` → NOTICE + no-op (0 policies en `realtime`). CHECK, función y policy **no** están en Prisma: drift aceptado, no se borran si `migrate dev` lo propone. Verificada objeto por objeto (psql + `tests/integration/reception-call-m5.test.ts`, 2 roles, con tabla de verdad del predicado y stubs de Supabase en ROLLBACK); `migrate status` al día (32); `guard:isolation` OK. Orden para prod abajo («M5») |
| `20261014120000_identity_access` (**M6**) | IAM-1 (sola) | **escrita y aplicada solo en el Docker local (14-oct), commiteada (`972359f`)**; el SQL no se toca. sha256 de `migration.sql` = `c217390839dbf619454cc3c3aef5d0c2e484d319ce18bd1d81cadbe3baef0773`. `lock_timeout` 5 s, con prechequeo interno (marcadores `PRECHECK`) que aborta si hay pares `(tenantId, userId)` repetidos en `Practitioner`. Objetos: único `Practitioner_tenantId_userId_key`, **DROP de `Practitioner_userId_key`** (única excepción a «aditiva», aprobada por Martin el 14-oct, IAM-D2; precedente M1) e índice `Practitioner_userId_idx`; `Membership.disabledAt/disabledById` (nullables); `Invitation.revokedAt/revokedById/acceptedByUserId/lastSentAt` (nullables), `sendCount INT NOT NULL DEFAULT 0`, `priorTokens TEXT[] NOT NULL DEFAULT '{}'`; tabla `EmailLog` (tenantId nullable, FK a Tenant CASCADE, índices `(tenantId, createdAt)` y `(entity, entityId, createdAt)`, CHECK `EmailLog_status_check` sent/skipped/failed/blocked, RLS ENABLE + FORCE + `EmailLog_tenant_isolation`, sin GRANT: DEFAULT PRIVILEGES). CHECK y policy no están en Prisma: drift aceptado. Verificada objeto por objeto (psql + `tests/integration/identity-m6.test.ts` y bloque EmailLog de `rls-isolation.test.ts`, 2 roles); `migrate status` al día (33); `guard:isolation` OK. Orden para prod abajo («M6») |
| `20261015120000_platform_backoffice` (**M7**) | BO0 (sola) | **escrita y aplicada solo en el Docker local (14-oct), commiteada (`a02137e`)**; el SQL no se toca. sha256 de `migration.sql` = `ba463441be7235e4274e0e2bf30a7dde0757470b8204b6ae763d8735c625fa9a`. Aditiva, sin backfill, `lock_timeout` 5 s. Objetos: enums `TenantStatus` (ACTIVE/SUSPENDED/CLOSED) y `SupportScope` (ADMIN_CONFIG); `Tenant.status` (NOT NULL default ACTIVE), `statusChangedAt`, `statusReason`, `subscriptionStatusChangedAt`, `seatLimitOverride` (CHECK `Tenant_seatLimitOverride_check`: NULL o ≥ 1); `UserProfile.disabledAt/disabledReason`; tabla `PlatformAuditEvent` (tenantId nullable, FK a Tenant RESTRICT, único `idempotencyKey`, índices `(createdAt DESC, id)`, `(tenantId, createdAt)`, `(actorId, createdAt)`, `(targetUserId, createdAt)`, función `platform_audit_event_append_only()` + triggers `PlatformAuditEvent_append_only` (UPDATE/DELETE) y `PlatformAuditEvent_no_truncate`, RLS ENABLE + FORCE **sin policies**); tabla `SupportSession` (**sin vencimiento**, FKs a Tenant y UserProfile RESTRICT, CHECK `SupportSession_reason_check` 10-500, índice **parcial** único `SupportSession_one_open_per_superadmin`, índices `(tenantId, startedAt)` y `(superadminId, startedAt)`, RLS ENABLE + FORCE + policy `SupportSession_tenant_read` FOR SELECT); tabla `TenantSlugAlias` (PK slug, FK RESTRICT, índice por tenant, RLS ENABLE + FORCE sin policies). Sin GRANT: DEFAULT PRIVILEGES. CHECKs, parcial, triggers y RLS no están en Prisma: drift aceptado (`migrate diff` no propone nada de M7). Verificada objeto por objeto (psql + `tests/integration/platform-backoffice-m7.test.ts` y bloque «RLS plataforma» de `rls-isolation.test.ts`, 2 roles); `migrate status` al día (34); `guard:isolation` OK (categorías nuevas SERVICE_ONLY / TENANT_READONLY). Orden para prod abajo («M7») |
| `20261015180000_pl_accounts_billing` (**M8**) | PL-0 (sola) | **escrita y aplicada solo en el Docker local (15-oct), commiteada (`6b1c50d`)**. sha256 de `migration.sql` = `b9953128eff790f5b010f51f2a578a610dd6b3e75af63c6403c0449314916658`. Aditiva (expand), una tx, `lock_timeout` 5 s, con backfill en la misma tx (sin tocar `updatedAt`). Objetos: enums `SaasPlan` (INDIVIDUAL/CONSULTORIO/CLINICA/LIBRE), `SaasChargeStatus`, `SaasPaymentSource`, `SaasPaymentStatus`, `SupportThreadKind`, `SupportThreadStatus`, `SupportAuthorKind`, `TwoFactorPurpose`; `Tenant.saasPlan` (NOT NULL default INDIVIDUAL; backfill FREE→INDIVIDUAL, STARTER→CONSULTORIO, PRO→CLINICA, ENTERPRISE→LIBRE) + `maxUsersOverride` (CHECK ≥ 1) / `maxProfessionalsOverride` (≥ 0, backfill = `seatLimitOverride`) / `maxStaffOverride` (≥ 0); `Membership.clinical` (default true; backfill ASSISTANT/BILLING false), `grantSettings` (backfill ADMIN true), `grantBilling`, `disabledReason` (CHECK MANUAL/PLAN_DOWNGRADE/PLATFORM; backfill MANUAL donde `disabledAt` no es NULL); `Practitioner.publicBookingEnabled` (default **false**, backfill **true** a todos los existentes, decisión 20); `UserProfile.twoFactorEmail/twoFactorTotp/twoFactorUpdatedAt`; `SaasPlanConfig` (PK plan, 4 filas, precios NULL; **GLOBAL_READONLY**); `SaasPlanPriceChange` (FK a SaasPlanConfig, trigger `SaasPlanPriceChange_guard` solo inserción salvo `appliedAt` NULL→valor + `_no_truncate`; **SERVICE_ONLY**); `SaasSubscription` (PK tenantId), `SaasCharge` (únicos `(tenantId, periodStart)` e `(id, tenantId)`), `SaasPayment` (FK compuesta `(chargeId, tenantId)`, únicos `mpPaymentId` y `mpAuthorizedPaymentId`, CHECKs de origen MP/MANUAL y de comprobante) — las tres **TENANT_READONLY**, FKs a Tenant RESTRICT; `SupportThread` (CHECKs de kind/lead y asunto 1..200, único `(id, tenantId)`, policies SELECT por tenant + INSERT solo `kind='TENANT'`), `SupportMessage` (cuerpo 1..5000, CHECK de autor, FK simple al hilo + compuesta `(threadId, tenantId)`, policies SELECT + INSERT solo `authorKind='TENANT'`), `SupportThreadRead` (marca de leído por usuario, `_tenant_isolation`); `TwoFactorChallenge` (índice **parcial** único `TwoFactorChallenge_one_open` `(userId, purpose, sessionId) WHERE closedAt IS NULL`), `TwoFactorRecoveryCode`, `UserSecurityEvent` (triggers `_append_only` y `_no_truncate` con `kinesoft_append_only()`) — **SERVICE_ONLY**. Sin GRANT: DEFAULT PRIVILEGES. CHECKs, parcial, funciones, triggers y RLS no están en Prisma: drift aceptado (`migrate diff` no propone nada de M8). Verificada objeto por objeto (psql + `tests/integration/pl-m8.test.ts`, 2 roles); `migrate status` al día (35); `guard:isolation` OK. Orden para prod abajo («M8») |
| `20261015200000_pl_admin_consultorio` (**M8b**) | PL-2 (inicio, sola) | **escrita y aplicada solo en el Docker local (15-oct), commiteada (`74642cf`)**. sha256 de `migration.sql` = `6c0c816f1539c5915a59df59fc1e6f5823a8b3891c37e555796b86cbba41d551`. **Solo datos** (sin DDL, el schema de Prisma no cambia), una tx, `lock_timeout` 5 s, idempotente, sin tocar `updatedAt`. Decisiones de Martin §20.17: (1) `SaasPlanConfig` CONSULTORIO → `maxProfessionals`/`maxStaff` NULL («5 usuarios de cualquier tipo»; `maxUsers` 5 no se toca); (2) ADMIN `clinical = true` con `Practitioner` en ese consultorio y agenda en uso (≥ 1 turno futuro PENDING/CONFIRMED, paciente asignado sin archivar o plan ACTIVE sin archivar a cargo: el criterio de `countPractitionerLoad` + `countActivePlansAsResponsible`) → `PRACTITIONER` + `clinical` + `grantSettings`; (3) el resto de los ADMIN → `clinical = false` («el Administrador/a nunca atiende»). No borra `Practitioner`. Verificada con psql (fila 5/–/–, `migrate status` al día: 36) y `tests/integration/pl-m8b.test.ts` (UPDATEs del SQL real en ROLLBACK, 2 roles). Orden para prod abajo («M8b») |
| `20261016120000_saas_payment_method` (**M8c**) | PL-F0 (sola) | **commiteada en `cb99c06`, aplicada solo en el Docker local (16-oct)**. sha256 de `migration.sql` = `273abbe33484e5be2fec08523ff3124899b076967031de268ac6b9323d640e0f`. Decisión de Martin (16-oct): el medio de pago de la suscripción va en columna propia, no en la nota. Aditiva, una tx, `lock_timeout` 5 s: enum nuevo `SaasPaymentMethod` (TRANSFER/CASH/CARD/WALLET/MERCADO_PAGO/OTHER) + `SaasPayment.method` NULL sin default (NULL = sin informar; sin backfill desde `note`; sin CHECK contra `source` para no romper el código viejo en la ventana de deploy). RLS, CHECKs, FKs e índices de `SaasPayment` sin cambios. Verificada con psql (columna `SaasPaymentMethod` nullable sin default, 6 valores en orden, RLS/FORCE + 1 policy SELECT, 4 CHECKs, `migrate status` al día: 37) y `tests/integration/pl-m8c.test.ts` (2 roles). Orden para prod abajo («M8c») |
| `20261017120000_clinical_notes` (**M9**) | EV2-0 (sola) | **commiteada (`8e3e9f6`), aplicada solo en el Docker local; re-verificada objeto por objeto en EV2-Z (5 triggers, 9 FKs, parcial, RLS ENABLE+FORCE, 2 policies)**. sha256 de `migration.sql` = `755ae1891bc3a989685bc37e4c4ba6903b23076889ac2d67f013d3730284fa3b`. Decisión 13 de Martin (evoluciones por consulta para todas las verticales; Ley 26.529: la inalterabilidad va en la base porque prod conecta con BYPASSRLS). Aditiva (expand), una tx, `lock_timeout` 5 s, sin backfill, sin ALTER de columnas existentes. Objetos: enum `ClinicalNoteKind` (EVOLUTION/FIRST_VISIT/DISCHARGE); únicos nuevos sobre tablas existentes `Booking_id_tenantId_patientId_key` y `Practitioner_id_tenantId_key` (destinos de FK compuesta; sobre `id`, no fallan por datos); tabla `ClinicalNote` (turno opcional, enmienda `amendsNoteId`, autor congelado, `revision`, anulación con motivo 3..500 todo-o-nada, `idempotencyKey` 8..100 única por consultorio; 9 FKs RESTRICT: 4 simples + 5 compuestas `(patientId, tenantId)`, `(bookingId, tenantId, patientId)`, `(authorPractitionerId, tenantId)`, `(amendsNoteId, tenantId, patientId)` y la de la revisión; índice **parcial** único `ClinicalNote_bookingId_live_key` = una raíz viva por turno; keyset `(tenantId, patientId, occurredAt DESC, id DESC)`); tabla `ClinicalNoteRevision` (versión anterior de cada edición, única `(noteId, revision)`); funciones `clinical_note_guard()` y `clinical_note_revision_insert_guard()` (`search_path` fijo, INVOKER) + 5 triggers: DELETE/TRUNCATE de la nota rechazados **también para el owner**, identidad inmutable, anulada = congelada, editar contenido solo dentro de 24 h 10 min y copia la versión anterior, la revisión solo nace del trigger y es solo inserción (`kinesoft_append_only()` de M8). RLS ENABLE + FORCE + `<T>_tenant_isolation` en las 2 tablas; sin GRANT (DEFAULT PRIVILEGES). Consecuencia buscada: un turno con evolución no se borra ni cambia de paciente (23503; la app lo traduce en EV2-2c). Parcial, FKs compuestas, CHECKs, funciones, triggers y policies no están en Prisma: drift aceptado («EV2 M9: DRIFT ACEPTADO» en el SQL y en `schema.prisma`; `migrate diff` solo propone borrar las 5 FKs compuestas, como las de M1/M4). Verificada objeto por objeto (psql + `tests/integration/clinical-notes-m9.test.ts`, 2 roles); `migrate status` al día (38); `guard:isolation` OK. Orden para prod abajo («M9») |
| `20261018120000_perf_fk_indexes` (**M10**) | PF-M (sola) | **escrita y aplicada solo en el Docker local (16-oct), commiteada (`633cdee`)**. sha256 de `migration.sql` = `807a05097f9f021e0d6122b11f53a43fe0ac5fcbedb97e22383ca249cfda26c3`. Aditiva: solo 13 `CREATE INDEX IF NOT EXISTS` btree de una columna, sin `WHERE`, sin `UNIQUE`, sin backfill, una tx, `lock_timeout` 5 s, sin `CONCURRENTLY` (Prisma corre la migración en una tx; tablas chicas). Objetos: `Coverage_patientId_idx`, `EmergencyContact_patientId_idx`, `Patient_userId_idx`, `PatientTenantLink_tenantId_idx`, `Service_tenantId_idx`, `Service_practitionerId_idx`, `Session_practitionerId_idx`, `SessionExercise_exerciseId_idx`, `Booking_serviceId_idx`, `Favorite_exerciseId_idx`, `ExerciseTag_tagId_idx`, `ConditionTag_tagId_idx`, `Condition_createdById_idx`. Todos declarados en `schema.prisma` con `@@index` (mismo nombre): **sin drift nuevo** (`migrate diff` solo sigue proponiendo borrar las FKs compuestas aceptadas de M1/M4/M9). Verificada objeto por objeto (13 filas `USING btree (<col>)` en `pg_indexes`, `indisvalid`/`indisready`, sin predicado; la query de FKs sin índice pasó de 47 a 34 filas); `migrate status` al día (39); integración completa en los 2 roles. Orden para prod abajo («M10») |
| `20261019120000_public_directory` (**M11**) | DIR-1 (sola) | **commiteada (`b45be05`), aplicada solo en el Docker local (16-oct); re-verificada en DIR-Z/MB-Z (hash igual, `migrate status` al día: 40)**. sha256 `a35fdd6b3f5fe8a9b4b9bbf8fcebb0cff8a82031a9721ddfca171c6af067177d`. Aditiva: 6 columnas en `Tenant` (`directoryListed` default false, `directoryListedAt`, `directoryHiddenAt/Reason/ById`, `publicDescription`), `Location.provinceCode` y la tabla `ProfessionalPublicProfile` (por persona, `userId` único, FK CASCADE). 11 CHECK (los de matrícula/ocultamiento con `COALESCE`), trigger que des-verifica la matrícula, RLS **SERVICE_ONLY** (ENABLE + FORCE, 0 policies). Drift aceptado: CHECK, función, trigger, ENABLE/FORCE. Verificada objeto por objeto; `migrate status` al día (40); integración completa en los 2 roles. Orden: «M11 en prod» |
| `20261020120000_agenda_secretaria_config` (**M12**) | T3b-1m (sola) | **commiteada (`12bb08b`, sin push), aplicada solo en el Docker local (18-oct); hash re-verificado en T3-Z (igual)**. sha256 de `migration.sql` = `a0849c4d28c7154acb3b9a0cf47075bbbde608161d32d126d7ae9d85f9fd7485`. Aditiva, una tx, `lock_timeout` 5 s, sin tablas nuevas (`guard:isolation` sin cambios), con backfill de datos en la misma tx. Objetos: `Tenant.moduleGrants`/`moduleRevokes` (`TEXT[] NOT NULL DEFAULT '{}'`, CHECK `Tenant_moduleOverrides_check`: sin intersección, ≤ 32 cada uno) y `bookingCapCount`/`bookingCapIntervalMin` (INT NULL, CHECK `Tenant_bookingCap_check`: los dos o ninguno, 1..60, 15/30/60); enum `BookingCapMode` (INHERIT/NONE/CUSTOM) + `Practitioner.bookingCapMode` (NOT NULL default INHERIT), `bookingCapCount`, `bookingCapIntervalMin` (CHECK `Practitioner_bookingCap_check`: CUSTOM ⇔ los dos presentes); enum `BookingPaymentMethod` (CASH/TRANSFER/CARD/WALLET/MERCADO_PAGO/OTHER) + `Booking.copagoPaymentMethod` y `Booking.copagoCollectedById TEXT` (**sin FK ni índice**: tabla caliente), CHECKs `Booking_copago_method_check` (medio ⇒ PAID/REFUNDED) y `Booking_copago_collector_check` (quién cobró ⇒ medio y PAID/REFUNDED). Los dos CHECK de tope van con `COALESCE(…, false)` (desvío del SQL del brief, precedente M11: sin eso entraba un tope sin intervalo). Datos: ADMIN con `grantBilling = false` → true, salvo los que tienen un audit `membership.grants.change` / `platform.membership.grants.change` con `from.grantBilling = true` y `to.grantBilling = false` (verificado contra `setMemberGrantsInTx`; desvío del brief: el brief no exigía `from = true`). Sin policy nueva en `SupportSession` (§23.10). Drift aceptado: los 5 CHECK (`migrate diff` no propone nada de M12). Verificada objeto por objeto (psql + `tests/integration/as-m12.test.ts`, 2 roles); `migrate status` al día (41). Orden: «M12 en prod» |
| `20261021120000_fichas_clinicas` (**M14**) | FC-0 (T4b, sola) | **commiteada (`fc97be9`, sin push), aplicada solo en el Docker local (19-oct)**. sha256 de `migration.sql` = `f7b12bab45002308751095ee12deb717c4f375ad39e9a3e8470f16afbe4967c9`. Aditiva, una tx, `lock_timeout` 5 s, sin backfill (FC-D24), requiere PostgreSQL ≥ 13. Objetos: enums `DiagnosisSystem` (ICD11_MMS), `PatientDocumentKind` (FICHA), `PatientDocumentRevokeReason` (REPLACED/NOTE_VOIDED/MANUAL); `ClinicalNote.bodyDoc/diagnoses/authorLicense/importSource` + `ClinicalNoteRevision.bodyDoc/diagnoses`; tablas `DiagnosisCode` (**GLOBAL_READONLY**, policy `DiagnosisCode_read` FOR SELECT, único `(system, code)`, URI obligatoria con CHECK), `TenantDiagnosis` (parcial `TenantDiagnosis_tenantId_title_active_key`), `DiagnosisFavorite` (un destino exacto, 3 únicos + 4 índices) y `PatientDocument` (parcial `PatientDocument_noteId_live_key`, FKs compuestas RESTRICT a paciente, ficha y profesional); `Practitioner.honorific/signatureStorageKey/signatureUpdatedAt` y `Tenant.logoStorageKey/logoUpdatedAt` (al final); 26 CHECK; funciones `patient_document_guard()` (nueva) y `clinical_note_guard()` (**reemplazada línea por línea** sobre M9: suma las columnas nuevas y al anular una raíz revoca sus documentos) con triggers `PatientDocument_guard`/`_no_truncate`; RLS ENABLE + FORCE + `<T>_tenant_isolation` en las 3 tablas por tenant; sin GRANT (DEFAULT PRIVILEGES). md5 local: `clinical_note_guard` M9 `0a87f3688a5002c59a7b5238e2ae8a44` → M14 `d0164760670b55036a575042e945adcf`; `patient_document_guard` `677758023a72e44e21c8af18aa2c952b`. Drift aceptado («FC M14: DRIFT ACEPTADO» en el SQL y en `schema.prisma`: parciales, CHECKs, funciones, triggers, policies). Verificada objeto por objeto (`tests/integration/fichas-m14.test.ts` + `clinical-notes-m9.test.ts`, 2 roles); `guard:isolation` OK (`DiagnosisCode` en GLOBAL_READONLY). Orden: «M14 en prod» |
| `20261022120000_turnero_cobros_mp` (**M18**) | TP-M (T5b, sola) | **commiteada (`0a8e551`, sin push), aplicada solo en el Docker local (22-oct)**. sha256 de `migration.sql` = `0ffc0c9157d5d9df71770f6d62019a6c916f673db7529eceaa00768d5c88006e`. Aditiva, una tx, `lock_timeout` 5 s, sin backfill, requiere PostgreSQL ≥ 13. Objetos: 7 enums (`BookingPaymentMode`, `BookingChargeKind`, `MpAccountKind`, `MpAccountStatus`, `OnlineChargeOrigin`, `OnlineChargeKind`, `OnlineChargeStatus`); tablas `BookingPaymentPolicy` (RLS normal), `MpAccount` (TENANT_READONLY: policy `MpAccount_tenant_read` FOR SELECT), `MpCredential` (SERVICE_ONLY: RLS ENABLE + FORCE **sin policy**) y `OnlineCharge` (RLS normal); 6 parciales, 6 FKs compuestas, 25 CHECKs (24 en las tablas nuevas + `Booking_onlineDepositCents_check`); funciones `online_charge_guard()` y `online_charge_sync_booking()` con 3 triggers; `Booking.onlineDepositCents INT NOT NULL DEFAULT 0` al final (sin reescritura: `atthasmissing = t`, `relfilenode` igual). Parciales, CHECKs, triggers y RLS no están en Prisma: drift aceptado. Verificada objeto por objeto (`tests/integration/tpm-m18.test.ts` y bloque `[TP-M]` de `rls-isolation.test.ts`, 2 roles); `guard:isolation` OK. Orden para prod abajo («M18 en prod») |
| `20261023120000_reception_displays` (**M17**) | MIG (X0, las tres en un commit) | **commiteada (`b019d7c`, sin push), aplicada solo en el Docker local (22-oct)**. sha256 de `migration.sql` = `af7426dc3334f6aaa2fb1a9529d4acefc2e27b57f586212f2fffadd52748f430`. Aditiva, una tx, `lock_timeout` 5 s, sin backfill, no toca tablas existentes. Objetos: 5 enums `Display*`; tabla `ReceptionDisplay` (RLS normal + `_tenant_isolation`), 5 CHECK, FK compuesta a `Location(id, tenantId)`, 2 parciales (`_pairingCodeHash_key`, `_tenant_name_live_key`). Drift aceptado: parciales, FK compuesta, CHECKs, policy. ADR-028. Orden: «M17 en prod» |
| `20261024120000_whatsapp_messaging` (**M15**) | MIG (X0, las tres en un commit) | **commiteada (`b019d7c`, sin push), aplicada solo en el Docker local (22-oct)**. sha256 de `migration.sql` = `e8637727af84b64b38c303be5dc0d762006baa402fdcd989bace81674471cf0d`. Aditiva, sin backfill (WA-D17), `lock_timeout` 5 s; los 2 `ADD VALUE` de `NotificationKind` van **fuera** de la tx. Objetos: 10 enums `WhatsApp*`; `WhatsAppAccount`/`Template`/`Message`/`Inbound` (TENANT_READONLY) y `WhatsAppCredential` (SERVICE_ONLY); 5 parciales; FKs compuestas; 6 columnas `wa*` en `Patient` y 3 de respuesta en `Booking` (NULL sin DEFAULT) con sus CHECK. Hallazgo A de MIG: `seriesCount IS NOT NULL` explícito. En Prisma `WhatsAppAccount.credentials` es 1:n; la base garantiza 1:1 (`WhatsAppCredential_accountId_key`). Drift aceptado. ADR-029. Orden: «M15 en prod» |
| `20261025120000_saas_mp_subscriptions` (**M16**) | MIG (X0, las tres en un commit) | **commiteada (`b019d7c`, sin push), aplicada solo en el Docker local (22-oct)**. sha256 de `migration.sql` = `b235454f0ceceef95394d752f1fe879ec2ec0baf6b7f052ae3e253e47f207798`. Aditiva, una tx, `lock_timeout` 5 s, sin backfill (lo hace `scripts/saas-reanchor.ts` después del deploy). Objetos: 2 enums; 19 columnas + 3 CHECK + 2 parciales en `SaasSubscription` (`anchorDay` default 4, `autoDebitAllowed` default true), 4 columnas + 2 CHECK en `SaasCharge`, 3 columnas + CHECK + FK compuesta en `SaasPayment`, `SaasPayment_source_mp_check` recreado más laxo; tabla `SaasAdjustment` (TENANT_READONLY, solo inserción) con `saas_adjustment_guard()` (md5 `fd8790f4959e9f56ea743dead6bb6d2b`) y 2 triggers. Hallazgo A de MIG: `IS NOT NULL` explícito en breakdown/proration. Drift aceptado. ADR-027. Orden: «M16 en prod» |
| `20261027120000_support_tickets` (**M19**) | TK-M (PV, ola Q0, sola) | **commiteada en `f9099b1` (PV Q0) y aplicada solo en el Docker local (27-oct), sin push**. sha256 de `migration.sql` = `7ac440677f5f80098b6245f1de70b556cc7ea9d4aeeb923b2c6eb9825803f7a2`. Aditiva, una tx, `lock_timeout` 5 s, con backfill de `source` en la misma tx (sin tocar `updatedAt`: no hay trigger). Objetos: enum `SupportTicketSource` (10 valores); `SupportThread.source` / `platformTakenAt` / `platformTakenById` (NULL sin DEFAULT) + CHECKs `SupportThread_source_check` (origen atado al kind; NULL tolerado) y `SupportThread_taken_check` (tomado ⇔ con superadmin); tabla `SupportTicketNote` (notas internas de Plataforma, **SERVICE_ONLY**: ENABLE + FORCE, 0 policies; FK RESTRICT al hilo, CHECK de body 1..2000, índice `(threadId, createdAt)`). «En curso» = OPEN + `platformTakenAt`, sin `ALTER TYPE`. Drift aceptado: CHECKs, ENABLE/FORCE. Verificada objeto por objeto (consulta al catálogo + `tests/integration/m19-support-tickets.test.ts`, 2 roles); `migrate status` al día (47); `guard:isolation` OK (SERVICE_ONLY 10). Orden: «M19 en prod» |
| `20261030120000_cf_agenda_rules` (**M20**) | CF-M (CF, ola CF-0, sola) | **commiteada (`476bdf5`), ✅ en prod (02-nov, push de CF2)**. sha256 de `migration.sql` = `e5d84eec9eba6f11ed6181fc0e18e34b5d220a637808906d445381207ea5b032`. Aditiva, una tx, `lock_timeout` 5 s, sin backfill. Objetos: `Tenant.agendaSlotStepMin` / `publicSlotStepMin` / `publicMinLeadMinutes` y `Practitioner.agendaSlotStepMin` / `publicSlotStepMin` (INTEGER NULL sin DEFAULT = hereda), `Practitioner.allowParallelServices` (BOOLEAN NOT NULL DEFAULT false, solo catálogo: `atthasmissing` t, sin reescritura) + 5 CHECK con `IS NULL OR …` (`{Tenant,Practitioner}_agendaSlotStepMin_check`, `{Tenant,Practitioner}_publicSlotStepMin_check` 15/30/45/60, `Tenant_publicMinLeadMinutes_check` 0..80 640). Drift aceptado: los CHECK. Verificada objeto por objeto (catálogo + `tests/integration/m20-cf-agenda-rules.test.ts`, 2 roles); `migrate status` al día (48); `guard:isolation` OK (sin tablas nuevas). Orden: «M20 en prod» |
| `20261102120000_cf2_profesional_caja` (**M21**) | MIG (CF2, ola W0, sola) | **commiteada (`c288e5d`), ✅ en prod (02-nov)**. sha256 de `migration.sql` = `48aee329bf97404613044f0ce239e1186ca88f21eae16943448091c8130e588b` (SQL literal del Anexo D del plan §29). Aditiva, una tx, `lock_timeout` 5 s, sin backfill. Objetos: 7 columnas en `Practitioner` (`publicMinLeadMinutes` INTEGER, `contactWhatsapp` TEXT, `contactConsentAt` TIMESTAMP(3), `contactConsentVersion` TEXT: NULL sin DEFAULT; `showContactInLeadWindow`, `notifyBookingEmail`, `notifyBookingPush` BOOLEAN NOT NULL DEFAULT false) + 4 CHECK; tabla `PushSubscription` (SERVICE_ONLY: ENABLE + FORCE, 0 policies; FK a `UserProfile` CASCADE; `endpoint` único; 4 CHECK); tabla `PractitionerRevenueShare` (RLS de tenant, policy `PractitionerRevenueShare_tenant_isolation`; FKs compuestas `giver/receiver_tenant_fkey` a `Practitioner(id, tenantId)` RESTRICT; 4 CHECK; único parcial `PractitionerRevenueShare_giver_open_key`; trigger `PractitionerRevenueShare_guard` → `practitioner_revenue_share_guard()` md5 `dceb9da5179967d39f6b6b0132e96f7a`); 2 índices parciales en `Booking` (`Booking_tenantId_copagoPaidAt_idx`, `Booking_tenantId_insurerPaidAt_idx`). Drift aceptado: CHECKs, parciales, trigger y RLS. Verificada objeto por objeto (catálogo + `tests/integration/m21-cf2.test.ts` `[CF2-MIG1..9]`, 2 roles; bloque «CF2 M21» de `rls-isolation.test.ts`; `--post` del precheck en verde); `migrate status` al día (49); `guard:isolation` OK (`PushSubscription` en SERVICE_ONLY). Orden: «M21 en prod» |
| `20261104120000_cf3_precios_sede` (**M22**) | MIG (CF3, ola W0, sola) | **commiteada por el agente a pedido de Martin (05-nov, CF3 + CF3b juntas), ✅ en prod (05-nov, push de CF3)**. sha256 de `migration.sql` = `82ac0f6fdc7d8998264720f1b0347b4a69c77a5dcb4c995032f2bd557fb2c238` (SQL literal del plan §30.3). Aditiva, una tx, `lock_timeout` 5 s, sin backfill, no toca Booking. Objetos: `PractitionerService.priceCents` INTEGER NULL (precio por profesional; NULL = hereda), `Practitioner.showPublicPrice` BOOLEAN NOT NULL DEFAULT true, `Practitioner.showContactForInsured` BOOLEAN NOT NULL DEFAULT false, `Tenant.siteEnabled` BOOLEAN NOT NULL DEFAULT false, `Tenant.siteEnabledAt` TIMESTAMP(3) NULL, `Tenant.siteTagline` TEXT NULL + 3 CHECK (`PractitionerService_priceCents_check` 0..100 000 000, `Practitioner_insuredContact_check` flag ⇒ número + consentimiento + versión, `Tenant_siteTagline_check` 1..120). Drift aceptado: los CHECK. Verificada objeto por objeto (catálogo + `tests/integration/m22-cf3.test.ts` `[CF3-MIG1..5]`, 2 roles; `--post` del precheck en verde); `migrate status` al día (50); sin tablas nuevas (`guard:isolation` no cambia). Orden: «M22 en prod» |
| `20261105120000_cf3_co_titular` (**M23**) | MIG2 (CF3b, sola) | **commiteada por el agente a pedido de Martin (05-nov, CF3 + CF3b juntas), ✅ en prod (05-nov, push de CF3)**. sha256 de `migration.sql` = `35ddd0dc4e658a72bdf1a4f617f93f367e492edde6ce6067e9e765eb2c41efa6`. Aditiva, una tx, `lock_timeout` 5 s, sin backfill, no toca Booking; va con M22 en el mismo deploy. Objetos: `Membership.grantCoOwner` BOOLEAN NOT NULL DEFAULT false + CHECK `Membership_coOwner_role_check` (solo PRACTITIONER); `UserProfile.licenseKind` / `licenseNumber` / `licenseJurisdiction` TEXT NULL y `licenseUpdatedAt` TIMESTAMP(3) NULL + 3 CHECK (`UserProfile_licenseNumber_check`, `UserProfile_licenseJurisdiction_check`, `UserProfile_license_check`) + función `user_profile_license_stamp()` (md5 `112d2ddbe23470c7762896c6987f721f`) y trigger `UserProfile_license_stamp`. Drift aceptado: CHECKs, función y trigger. Verificada objeto por objeto (catálogo + `tests/integration/m23-cf3.test.ts` `[CF3-MIG2-1..5]`, 2 roles; `--post` del precheck en verde); `migrate status` al día (51); sin tablas nuevas (`guard:isolation` no cambia). Orden: «M23 en prod» |
| `20261105130000_cf3_practitioner_photo` (**M24**) | MIG3 (CF3b, sola) | **commiteada por el agente a pedido de Martin (05-nov, CF3 + CF3b juntas), ✅ en prod (05-nov, push de CF3)**. sha256 de `migration.sql` = `cbb3d8383ff96e0d1afdf8c957aa3bded28fc8ba2cfb0d11f73b7fbb6ffd0e30`. Aditiva, una tx, `lock_timeout` 5 s, sin backfill, sin trigger, no toca Booking; va con M22 y M23 en el mismo deploy. Objetos: `UserProfile.photoStorageKey` TEXT NULL y `UserProfile.photoUpdatedAt` TIMESTAMP(3) NULL (foto de la PERSONA en el bucket privado `practice-assets`, canal service) + 2 CHECK (`UserProfile_photoStorageKey_check`: clave bajo `users/<id de la fila>/`, ≤ 200, segmentos `[A-Za-z0-9._-]` sin «.» inicial; `UserProfile_photo_check`: las dos o ninguna); `Practitioner.showPhotoPublic` BOOLEAN NOT NULL DEFAULT false (opt-in por consultorio: turnero y sede). Drift aceptado: los 2 CHECK. Verificada objeto por objeto (catálogo con psql + `tests/integration/m24-cf3.test.ts` `[CF3-MIG3-1..5]`, 2 roles; `--post` del precheck en verde, con la definición exacta de los CHECK); `migrate status` al día (52); sin tablas nuevas (`guard:isolation` no cambia). Orden: «M24 en prod» |
| `20261109120000_cf4_version_servicios_avisos` (**M25**) | MIG (CF4, ola W0, sola) | **commiteada (`d95c15a`), aplicada en local el 09-nov; ✅ en prod desde el 16-nov (push único M25…M33b)**. sha256 de `migration.sql` = `b1e8d1d3059ec89e75cc4cfe8a766bbea9d552b244aad3dfec01f924ef620fb2` (SQL literal del plan §31.7 / `cf4-design` B.1). Aditiva, una tx, `lock_timeout` 5 s, sin backfill, sin trigger, no toca Booking. Objetos: `Service.updatedAt` TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP (versión del lock optimista de servicios; solo catálogo, `atthasmissing = t`, sin reescribir la tabla) y `UserPreferences.notificationPrefs` JSONB NULL + CHECK `UserPreferences_notificationPrefs_object_check` (NULL u objeto). Drift aceptado: el CHECK. Verificada objeto por objeto (catálogo con psql + `tests/integration/cf4-mig.test.ts` `[CF4-MIG1..3]`, 2 roles; `--post` del precheck en verde, `[CF4-MIG4]`); `migrate status` al día (53); sin tablas nuevas (`guard:isolation` no cambia). Orden: «M25 en prod» |
| `20261110120000_cf5_cobros_imputacion` (**M26**) | MIG (CF5, ola MON-W0, sola) | **commiteada (`fb6876b`), aplicada en local el 10-nov; ✅ en prod desde el 16-nov (push único M25…M33b)**. sha256 de `migration.sql` = `2a797e448d1fb555cf0a6c7f8b9580c57d4a7574e5debfcd8f78c8a0016383fa` (SQL literal de `cf5-design-mon.md` §2, con los 3 comentarios de M18 que el diseño había omitido en el guard). Aditiva, una tx, `lock_timeout` 5 s, sin backfill, no reescribe ninguna tabla. Objetos: `OnlineCharge.imputedBookingId` / `imputedKind` / `imputedAt` (TIMESTAMP(3)) / `imputedByUserId`, CHECK `OnlineCharge_imputation_check`, `OnlineCharge_cancel_check` reemplazado (+ `slot_blocked`), FK `OnlineCharge_imputedBookingId_fkey` + compuesta `OnlineCharge_imputed_booking_tenant_patient_fkey` → Booking (RESTRICT), parcial `OnlineCharge_imputedBookingId_idx`, `online_charge_guard()` (md5 `75f2a64ac6a42cda92de5c9ddd71af9f`) y `online_charge_sync_booking()` (md5 `e9ef8ace78937504923b8414b19ee0cc`) con CREATE OR REPLACE y el trigger `AFTER UPDATE OF status, "imputedBookingId"`. Drift aceptado: el parcial, el CHECK nuevo, la FK compuesta y el CHECK de anulación. Verificada objeto por objeto (catálogo con psql + `tests/integration/cf5-mig.test.ts` `[CF5-MIG1..5]`, owner y `kinesoft_app`; `--post` del precheck en verde, `[CF5-MIG6]`); `migrate status` al día (54); sin tablas nuevas (`guard:isolation` no cambia). Orden: «M26 en prod» |
| `20261111120000_pp_portal_paciente` (**M27**) | MIG (PP, ola PP-W0a, sola) | **commiteada (`9128c60`), aplicada en local el 11-nov; ✅ en prod desde el 16-nov (push único M25…M33b)**. sha256 de `migration.sql` = `a2955502a41326a60c4becf2c15d5a51ff8a940657adde8d013ff7111ca27316`. Aditiva, una tx, `lock_timeout` 5 s, sin backfill, sin enums, no reescribe ninguna tabla (relfilenode de Booking, Patient y Tenant igual antes y después). Objetos: 5 tablas — `PatientUserProfile`, `PatientUserAddress` (`archivedAt`, baja lógica) y `PortalOtpChallenge` SERVICE_ONLY (ENABLE + FORCE, 0 policies); `PatientExerciseShare` y `PortalLinkRequest` con policy de tenant —, `Tenant.portalCancelMinMinutes` / `portalRescheduleMinMinutes` INTEGER y `patientDayReminderHour` SMALLINT (NULL = apagado), `Patient.selfCreatedAt` + 6 `address*`, `Booking.patientDayReminderSentAt` / `patientReminder24hSentAt` (TIMESTAMP(3) NULL sin DEFAULT); 29 CHECK, 8 FK (2 compuestas a Patient(id, tenantId)), 3 únicos parciales + 1 índice parcial, `patient_exercise_share_guard()` (md5 `3ad298a29db9125dbc126a950df19d1e`) y su trigger, y `pp_no_hard_delete()` (md5 `cb3b6ac325a83c73be10b128643e9389`) con BEFORE DELETE en 4 tablas (D-PP-20: DELETE directo → P0001, pasan las cascadas; `PortalOtpChallenge` no, se purga). Corregida tras la revisión (11-nov) y re-aplicada en local (revertida a mano solo en el Docker). Drift aceptado: parciales, CHECKs, funciones/triggers, ENABLE/FORCE y las 2 policies (`migrate diff` no propone nada nuevo por M27). Verificada objeto por objeto (catálogo con psql + `tests/integration/pp-mig.test.ts` `[PP-MIG1..10, 12]`, 3 roles; `--post` del precheck en verde, `[PP-MIG11]`); `migrate status` al día (55); `guard:isolation` con las 3 SERVICE_ONLY registradas. Orden: «M27 en prod» |
| `20261111130000_pp_cobro_plan` (**M28**) | MIG2 (PP, ola PP-W0b, sola) | **commiteada (`87ac7f6`), aplicada en local el 11-nov; ✅ en prod desde el 16-nov (push único M25…M33b)**. sha256 de `migration.sql` = `fc1c278d7b00bb62404abb0451be813573be1c3beaf00ecea0c307100f080f60`. Aditiva, una tx, `lock_timeout` 5 s, sin backfill, sin enums, **no reescribe ninguna tabla** (relfilenode de Booking, OnlineCharge, TreatmentProgram y BookingPaymentPolicy igual antes y después; `planPaymentMode` con `atthasmissing = t`). Objetos: `BookingPaymentPolicy.planPaymentMode` TEXT NOT NULL DEFAULT 'PER_BOOKING' + CHECK, `TreatmentProgram.paymentMode` TEXT NULL + CHECK, `OnlineCharge.programId` + CHECK de forma + FK simple + 2 compuestas + parcial de la FK + único parcial de un link vivo por plan, tabla `OnlineChargeAllocation` (12 columnas, 2 CHECK, 7 FK —3 compuestas—, 4 índices, RLS ENABLE + FORCE + policy de tenant, guard con turno y cobro FOR UPDATE antes de sumar los topes, sin DELETE/TRUNCATE, y trigger de sincronía), `booking_online_deposit_total()` (md5 `40aac19d9ccfab7cd393c97b71bd7a4c`), `booking_resync_online_deposit()` (`ce09ea3b6d9dede7cbd65be4cf2b5551`), `online_charge_allocation_guard()` (`920b47025ffda766d43a00e954cc4588`), `online_charge_allocation_sync_booking()` (`1e85d39d65ea4c14a4bde6feaa93e82e`) y las 2 de OnlineCharge reemplazadas: `online_charge_guard()` (`ddcd83cd52ae33d928347750557def83`) y `online_charge_sync_booking()` (`e5e6d1b006f420cbf53121e995bc0806`). Drift aceptado: las 5 FK compuestas (lo único que `migrate diff` propone por M28), los 2 parciales, los CHECK, funciones y triggers, ENABLE/FORCE y la policy. Verificada objeto por objeto (catálogo con psql + `tests/integration/pp-mig2.test.ts` `[PP-MIG2-1..9]`, 3 roles; `--post` del precheck en verde, `[PP-MIG2-10]`); `migrate status` al día (56); `guard:isolation` con la tabla en la categoría por defecto. Orden: «M28 en prod» |
| `20261112120000_bc_import_pacientes` (**M30**) | IMP-MIG (BC1, ola W0, sola) | **commiteada en `20938e4` (rama `dev-bloque-c`), re-verificada objeto por objeto en el gate ZG de BC1 (13-nov); ✅ en prod desde el 16-nov (push único M25…M33b)**. sha256 de `migration.sql` = `6f7b849b1bac16eaadc7943490298149f815e30950dae85bf95113f76a533210` (SQL literal de `wip-20/bc-design-imp.md` §A con nombres explícitos de PK/FK y el `createdAt` del audit en UTC). Una tx, `lock_timeout` 5 s, sin backfill, sin enums, no reescribe ninguna tabla (los 3 DEFAULT constantes de `Patient` con `atthasmissing = t`). Objetos: tablas `PatientImportBatch` (único PARCIAL `_open_key`: un lote DRAFT/COMMITTING/UNDOING por consultorio) y `PatientImportRow` (staging con PHI en reposo), las dos con RLS ENABLE + FORCE + policy de tenant; en `Patient` `sex`, `otherPhones` / `otherEmails` (TEXT[] ≤ 5), `importBatchId` (FK compuesta RESTRICT), `externalSource` / `externalId`, `autoAssignOnFirstBooking`, `archivedReason`; 12 CHECK, 4 FK (3 compuestas), el único de EXPRESIÓN + parcial `Patient_tenantId_documentIdNorm_key` (`patient_dni_norm`, solo vivos), parciales `Patient_tenantId_external_key` (único, con archivados), `_importBatchId_idx`, `_missingDni_idx`, índices comunes `_email_idx` / `_phone_idx`; **DROP de `Patient_tenantId_email_key` y `_phone_key`** (decisión 3 de Martin, excepción aprobada); `patient_dni_norm()` (IMMUTABLE, md5 `9fbb7726e3a6f9a86d859db9d3aaeea6`), `patient_import_guard()` (`e6d7046cff01d93755eca003b95a46c6`) y `booking_import_autoassign()` (`bd59bfc8a42c1d0fbb6dc305f36e048f`), INVOKER con `search_path` fijo, con los triggers `Patient_import_guard` y `Booking_import_autoassign`. Drift aceptado: el de expresión, los parciales, CHECKs, funciones y triggers, ENABLE/FORCE y las 2 policies (`migrate diff` no propone nada por M30). Verificada objeto por objeto (catálogo con psql + `tests/integration/imp-mig.test.ts` `[IMP-MIG1..12]`, 3 roles; `--post` del precheck en verde, `[IMP-MIG12]`); `migrate status` al día (57); `guard:isolation` con las 2 tablas en la categoría por defecto. Orden: «M30 en prod» |
| `20261113120000_bc_ejercicios` (**M31**) | EJ-MIG (F1, ola W0, sola) | **aplicada en local el 13-nov, commiteada en `6378c44` (rama `dev-bloque-c`); ✅ en prod desde el 16-nov (push único M25…M33b)**. sha256 de `migration.sql` = `36b002291205aaeed98adc36729acd88446576cdde8511ff760a84e32a5fe8c0` (SQL literal de `wip-20/bc-design-f1.md` §B con cabecera). Una tx, `lock_timeout` 5 s, sin backfill, sin enums, no reescribe ninguna tabla (`Exercise.updatedAt` DEFAULT CURRENT_TIMESTAMP con `atthasmissing = t`). Objetos: tabla `ExerciseImage` (imágenes 4:5 de ejercicios PROPIOS; RLS ENABLE + FORCE + `ExerciseImage_tenant_isolation`; FK compuesta `ExerciseImage_exercise_tenant_fkey` → `Exercise(id, tenantId)` CASCADE; 6 CHECK: posición 0..9, JPEG/PNG, 320..4096 px, ≤ 2 MiB, epígrafe, prefijo de la clave de Storage; único **DIFERIBLE** `ExerciseImage_exercise_position_key`); en `Exercise` `updatedAt`, `defaultWeightGrams`, `defaultRestSeconds` (CHECK `Exercise_f1_defaults_check`) y el único `Exercise_id_tenantId_key`; en `PatientExerciseShare` `weightGrams`, `restSeconds`, `publicCode` (base58 de 12, único `PatientExerciseShare_publicCode_key`) y `publicCodeIssuedAt` (CHECK `_f1_prescription_check` y `_public_code_check`). El guard de M27 no se toca (no lista columnas). Drift aceptado: el único diferible (lo único que `migrate diff` propone borrar por M31), los CHECK, ENABLE/FORCE y la policy. Verificada objeto por objeto (catálogo con psql + `tests/integration/ej-m31.test.ts` `[EJ-MIG1..10]`, 3 roles; `--post` del precheck en verde); `migrate status` al día (58); `guard:isolation` con `ExerciseImage` en la categoría por defecto. Orden: «M31 en prod» |
| `20261114120000_bc_hc_por_registro` (**M32**) | HCR-MIG (BC2, ola W0, sola) | **aplicada en local el 13-nov, commiteada en `192146c`; ✅ en prod desde el 16-nov (push único M25…M33b)**; re-verificada objeto por objeto en el gate ZG (14-nov: `migrate deploy` sin pendientes, 59). sha256 de `migration.sql` = `5614da9c2afdf70b28a94d9a5c4c47c885e558120dccc5228134b822819f3cc3` (SQL literal de `wip-20/bc-design-hcr.md` §B, con cabecera). Una tx, `lock_timeout` 5 s, sin enums, sin GRANT, sin DROP, sin SET NOT NULL; no reescribe ninguna tabla (columnas nuevas NULL sin DEFAULT). Objetos: tablas `ClinicalAccessGrant` (4 CHECK, 8 FK RESTRICT compuestas por consultorio y paciente, 5 únicos parciales de vivos + el parcial del resolver, trigger `ClinicalAccessGrant_guard` + `_no_truncate`) y `PatientClinicalSummary` (2 CHECK, 3 FK, único por autor), ambas con RLS ENABLE + FORCE + policy de tenant; `PatientFile.authorPractitionerId` (FK compuesta) + único `(id, tenantId, patientId)`; 6 columnas de `Session` (2 CHECK, 2 FK, trigger `Session_clinical_guard`, índice + parcial `Session_hcr_pending_idx`); `Booking_hcr_mine_idx` (parcial); `PatientExerciseShare_revoked_no_code_check` (F1). Backfills sobre los datos del Docker = lo que dijo el `--pre`: 0 grants (R1), 1 resumen (R5), 0 archivos con autor (R4), 17 sesiones con autor y 0 confirmadas por el backfill (R7). Drift aceptado: lo único que `migrate diff` propone por M32 es borrar la FK `ClinicalAccessGrant_program_patient_fkey`. Verificada objeto por objeto (catálogo con psql + `tests/integration/hcr-mig.test.ts` `[HCR-MIG1..15]`, 3 roles; `--post` del precheck en verde con `post.M32.backfill` fila por fila); `migrate status` al día (59); `guard:isolation` con las 2 tablas en la categoría por defecto (sin cambios en el guard). Orden: «M32 en prod» |
| `20261115120000_bc_cargos_ausencia` (**M33**) | AUS-MIG (BC3, ola W0, sola) | **aplicada en local el 14-nov, commiteada en `31e1275`; ✅ en prod desde el 16-nov (push único M25…M33b)** (BC3 cerrado, gate ZG ✅; re-verificada en ZG con `--post` 136 PASS · 0 FAIL). sha256 de `migration.sql` = `34f364650b8b0d7c37b7247968ad11a104e4429317e003d7cd04e557b6890eb1` (SQL literal de `wip-20/bc-design-aus.md` §B, con una línea de verificación en la cabecera). Una tx, `lock_timeout` 5 s, sin enums, sin GRANT, sin DROP, sin SET NOT NULL; no reescribe ninguna tabla (columnas nuevas NULL sin DEFAULT). md5 de `online_charge_guard` medido en el Docker ANTES de aplicar = `ddcd83cd…` (M28); después `f2e37369…`. Objetos: 9 columnas de `Booking` (rastro de cierre + 4B) con 3 CHECK, 2 parciales y el trigger `Booking_close_stamp` (BEFORE, con WHEN; `Booking` queda con exactamente 2 triggers); `PractitionerBookingPolicy`, `AbsenceFeeRule` y `BookingFee` (RLS ENABLE + FORCE + policy de tenant, FKs compuestas, únicos parciales, guards que no dejan borrar); `OnlineCharge."feeId"` (CHECK de forma, FK simple + compuesta, 2 parciales) y `online_charge_guard` = cuerpo de M28 + feeId. Backfill 4B sobre los datos del Docker = lo que dijo el `--pre`: 0 (no hay audit de 3A en el Docker; [AUS-MIG10] lo prueba con una fila por rama). Drift aceptado: lo único que `migrate diff` propone por M33 es borrar las 2 FKs compuestas. Verificada objeto por objeto (catálogo con psql + `tests/integration/aus-mig.test.ts` `[AUS-MIG1..14]`, 3 roles; `--post` del precheck en verde); `migrate status` al día (60); `guard:isolation` con las 3 tablas en la categoría por defecto. Orden: «M33 en prod» |
| `20261116120000_bc_archivados` (**M34**) + `20261116130000_bc_archivados_unicos` (**M35**) | ARC-MIG (BC4, ola W0, sola) | **aplicadas en local el 14-nov, commiteadas en `b1ca7f9`; ✅ en prod desde el 16-nov (push único M25…M33b)**; re-verificadas en el gate ZG (`migrate deploy` sin pendientes, 62; `--post` 144 PASS · 0 FAIL). sha256 de `migration.sql`: M34 = `bdb0a534664a830825659d88cbce67f7ac4aec5b8f85fd68a27e7e7db52312fe`, M35 = `dc31f08401b5808006b6645fe485a15a8ff77d4d21623cdc35e0b0d48e3701f7` (= `_prisma_migrations.checksum` = `APPLIED_MIGRATIONS`). SQL de `wip-20/bc-design-arc.md` §B literal salvo **un desvío** (ARC-MIG-H1): `UserProfile_archived_check` con `COALESCE(…, false)` (sin eso una cuenta archivada sin motivo pasaba). M34: una tx, `lock_timeout` 5 s, sin enums, tablas, triggers, funciones, GRANT, DROP ni SET NOT NULL; 25 columnas TEXT / TIMESTAMP(3) NULL sin DEFAULT en 15 tablas y 7 CHECK (`Booking_archived_check` NOT VALID). M35: una tx, `lock_timeout` 5 s: VALIDATE de `Booking_archived_check` primero, después cada parcial `…_live_key` (WHERE `archivedAt` IS NULL) ANTES del DROP de su total, en el orden Patient → Insurer → ScheduleException. `migrate diff` no propone nada por M34/M35. Verificada objeto por objeto (psql + `tests/integration/arc-mig.test.ts` `[ARC-MIG1..14]`, `imp-mig.test.ts` y `inf-prod-precheck.test.ts` `[ARC-PRE1..4]`, 3 roles; `--post` con `post.M34.*` / `post.M35.*` en PASS); `migrate status` al día (62). Orden: «M34+M35 en prod» |
| `20261117120000_bc_guardas_import_autor` (**M33b**) | CZ-MIG (CZ, ola W0, sola) | **aplicada en local el 15-nov, commiteada en `19e8f37`; ✅ en prod desde el 16-nov (push único M25…M33b)**; re-verificada en el gate ZG de CZ (`migrate deploy` sin pendientes, 63; `--post` 147 PASS · 0 FAIL). sha256 de `migration.sql` = `f11bfff999613d0f51311325991784adb214a51aade5790ec0b7e65abd874546` (= checksum = `APPLIED_MIGRATIONS`). SQL literal de `wip-20/bc-design-aus.md` §H-1 y §H-2, envuelto en `BEGIN` / `SET LOCAL lock_timeout = '5s'` / `COMMIT`. Aditiva: 1 índice, 2 funciones INVOKER con `search_path` fijo (md5 `booking_reject_import_undone` = `61007a04d6cfecd287805b6d0b634bbd`, `clinical_author_immutable_guard` = `b465564faf5935214f4ec743de90b2d0`) y 3 triggers. Drift aceptado: funciones y triggers (el índice está en `schema.prisma`). Verificada objeto por objeto (psql + `tests/integration/cz-mig.test.ts` `[CZ-MIG1..9]`, 3 roles); `migrate status` al día (63). Orden: «M33b en prod» |
| `20261118120000_cf6_guardas` (**M36**) | GD-MIG (CF6a, ola W0a, sola) | **aplicada en local el 18-nov; ⏳ pendiente en prod (push de CF6)**. sha256 = `0f419e881da2882ac674096e4ee0e9cbe1f6a820d62a0eac8dc8fbb0b87df61d`. SQL literal de `wip-20/cf6-design-a.md` §A.2. Aditiva: 1 función INVOKER (md5 `booking_reject_import_undone_reopen` = `a0c88e30c9fb9955cdcac540d6ca47f9`) y 2 triggers. Drift aceptado: función y triggers. Verificada objeto por objeto (psql + `[CF6-GD-MIG1..7]`, 3 roles). Orden: «M36 en prod» |
| `20261119120000_cf6_ejercicios_autor` (**M37**) | EJP-MIG (CF6a, ola W0b, sola) | **aplicada en local el 19-nov; ⏳ pendiente en prod (push de CF6)**. sha256 = `0ca37a6c0abbdbe94f115b13859b2d69d2a06d8135a9b51c472051129449edb0`. SQL literal de `wip-20/cf6-design-a.md` §A.4 (ADR-053). Aditiva: 1 columna (`Exercise.audience` text NOT NULL DEFAULT 'TENANT', solo catálogo: `atthasmissing = t`, sin reescritura ni UPDATE; las 74 filas del Docker quedaron TENANT con su `updatedAt`) y 1 CHECK (`Exercise_audience_check`: 'AUTHOR' | 'TENANT', y 'AUTHOR' exige `tenantId` y `createdById`). RLS sin cambios (exercise_read / exercise_write), Exercise sin triggers, sin FK ni índice nuevos (D-CF6-A9). Drift aceptado: el CHECK. Verificada objeto por objeto (psql + `[CF6-EJP-MIG1..7]`, 3 roles; `--post` 152 PASS). Orden: «M37 en prod» |
| `20261120120000_cf6_plan_sena_multa` (**M38**) | PSM-MIG (CF6b, ola W0, sola) | **aplicada en local con W0 (`44e5d84`), re-verificada en el gate ZG de CF6b (18-nov); ⏳ pendiente en prod (push de CF6)**. sha256 = `ceb07de479b33ea896dee125938201dc42c45cae5008fad1ddc80e0fbeb3aa95`. SQL literal de `wip-20/cf6-design-psm.md` §B.2 (ADR-052). Aditiva (expand): tablas `PlanPolicyRule` (regla del plan versionada, 2 únicos parciales de vigentes, `plan_policy_rule_guard`) y `PlanDeposit` (seña del plan, una viva por plan, `plan_deposit_guard`), las 2 con RLS ENABLE + FORCE + policy de tenant; `TreatmentProgram.planRuleId` (la foto); `OnlineChargeAllocation.depositId` + `chargeId` DROP NOT NULL + CHECK de fuente; `BookingFee.planRuleId` + `ruleId` DROP NOT NULL + CHECK de regla; 9 CHECK, 12 FK (8 compuestas), 8 parciales, 4 triggers; `booking_fee_guard` (`f38062009eaf6729dc0684decee14797`), `booking_online_deposit_total` (`8b9297672e94bed0481d9f1f6b78f223`) y `online_charge_allocation_guard` (`ae228c88c85287b377099c5bdb7623e1`) reemplazadas (M28/M33 LITERAL + ramas nuevas); `plan_policy_rule_guard` `6387cd30090fe7242bd4eead1da5e529`, `plan_deposit_guard` `03f7c1e27fbd864583909526e97a2188`. ACCESS EXCLUSIVE sobre `TreatmentProgram`, `BookingFee` y `OnlineChargeAllocation`: fuera del horario del turnero. Drift aceptado: CHECKs, parciales, las 3 FK compuestas, funciones, triggers y policies. Verificada objeto por objeto (psql + `[CF6-MIG38-1..9]`, 3 roles; `--post` 164 PASS). Orden: «M38 en prod» |
| `20261121120000_cf6_supresion` (**M39**) | SUP-MIG (CF6c, ola W0, sola) | **aplicada en local el 18-nov (el timestamp dice 21-nov, W0-REV-4); ⏳ pendiente en prod (push de CF6)**. sha256 = `dbc3e3c74c1339251137960ddaea8001c939ad290463aa4532f1d57a3180fa86`. SQL literal de `wip-20/cf6-design-sup-leg.md` §C.2 (ADR-054). Aditiva: tabla `PatientErasureRequest` (constancia y estado del pedido de supresión, sin PHI; SERVICE_ONLY: RLS ENABLE + FORCE sin policies), 22 columnas, 6 CHECK (forma de cada estado), FK RESTRICT a `SupportThread`, la PK y 5 índices (3 únicos parciales: un pedido vivo por cuenta y por ticket, una supresión por cuenta), `patient_erasure_request_guard` `6371257304f762b236cf2d8d34e464b4` y 2 triggers (nunca se borra; CLOSED congelado; EXECUTED solo los 2 sellos). No toca `pp_no_hard_delete` (`cb3b6ac3…`). SHARE ROW EXCLUSIVE breve sobre `SupportThread`. Drift aceptado: CHECKs, parciales, función, triggers y ENABLE/FORCE (`migrate diff` no suma nada: 41). Verificada objeto por objeto (psql + `[CF6-MIG39-1..6]`, 3 roles; `--post` 170 PASS). Orden: «M39 en prod» |
| `20261122120000_cf6d_nota_consultorio` (**M40**) | QF-MIG (CF6d, ola W0, sola) | **aplicada en local el 18-nov (el timestamp dice 22-nov); ⏳ pendiente en prod (push único de CF6, última: M36 → M40)**. sha256 = `c476db7b0143c43e14088995c21d91bd376f0d6894b484653f88643fbeb5a9ca`. SQL literal del §37.9 D.1 del plan (ADR-055; enmienda ADR-047, C-IMP5). Aditiva: `Patient.officeNote` / `officeNoteUpdatedAt` (`timestamp(3)`) / `officeNoteUpdatedByUserId` (sin FK) y `PatientImportRow.note`, 4 columnas NULL sin DEFAULT (solo catálogo, sin reescritura), 3 CHECK (`Patient_officeNote_check`, `Patient_officeNote_stamp_check`, `PatientImportRow_note_check`) y el índice PARCIAL `PatientImportRow_tenantId_resultPatientId_applied_idx`. ACCESS EXCLUSIVE breve sobre `PatientImportRow` y después `Patient`; **sin importaciones abiertas** (`pre.M40.activity`). Drift aceptado: los 3 CHECK y el parcial (`migrate diff` sigue en 41). Verificada objeto por objeto (catálogo + `[CF6D-MIG1..6]`, 3 roles; `--post` 174 PASS). Orden: «M40 en prod» |

**M6 en prod (IAM-1).** Prod conserva sus datos (decisiones del 14-oct: sin reset y sin staging), así que M6 se aplica
sobre la base viva:
1. Precheck de solo lectura:
   ```sql
   -- tiene que dar 0 filas (si no, la migración aborta con «identity_access: hay N par(es)…»)
   SELECT "tenantId", "userId", count(*) FROM "Practitioner" GROUP BY 1, 2 HAVING count(*) > 1;
   -- todavía no aplicada: el único global existe (1 fila) y EmailLog no (NULL)
   SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'Practitioner_userId_key';
   SELECT to_regclass('public."EmailLog"');
   ```
2. Backup (`npm run db:prod:backup`).
3. `npm run db:prod:deploy` y `npm run db:prod:status` → "Database schema is up to date!" (sin staging).
4. Verificación objeto por objeto (solo lectura):
   ```sql
   SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'Practitioner' ORDER BY 1;
   --   Practitioner_tenantId_userId_key (UNIQUE tenantId,userId) y Practitioner_userId_idx; NO Practitioner_userId_key
   SELECT table_name, column_name, is_nullable, column_default FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name IN ('Membership','Invitation')
      AND column_name IN ('disabledAt','disabledById','revokedAt','revokedById','acceptedByUserId','lastSentAt','sendCount','priorTokens');
   --   8 filas; sendCount NOT NULL default 0, priorTokens NOT NULL default ARRAY[]::text[]
   SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'public."EmailLog"'::regclass;   -- t | t
   SELECT policyname, cmd FROM pg_policies WHERE schemaname = 'public' AND tablename = 'EmailLog';    -- EmailLog_tenant_isolation | ALL
   SELECT conname FROM pg_constraint WHERE conrelid = 'public."EmailLog"'::regclass ORDER BY 1;
   --   EmailLog_pkey, EmailLog_status_check, EmailLog_tenantId_fkey
   SELECT has_table_privilege('kinesoft_app', '"EmailLog"', 'SELECT,INSERT');                         -- t (DEFAULT PRIVILEGES)
   SELECT grantee FROM information_schema.role_table_grants
    WHERE table_name = 'EmailLog' AND grantee IN ('anon', 'authenticated');                             -- 0 filas
   ```
   Repetir `has_table_privilege` con `kinesoft_service` si existe.
4b. **Prechecks del código de IAM (antes del deploy, solo lectura).** No bloquean la migración; deciden qué avisarle a
   cada consultorio:
   ```sql
   -- (a) Turnos FUTUROS activos de Secretaria/Facturación. Desde IAM-2e/4b no son reservables: esos turnos siguen en la
   --     agenda (columna «Otros (sin agenda)» en «Día por profesional») y se pueden cancelar, pero no reprogramar.
   --     Reasignarlos a un profesional antes o después del deploy.
   SELECT m."tenantId", m.role, p.id AS "practitionerId", count(*) AS turnos_futuros
     FROM "Booking" b
     JOIN "Practitioner" p ON p.id = b."practitionerId"
     JOIN "Membership" m ON m."tenantId" = b."tenantId" AND m."userId" = p."userId"
    WHERE m.role IN ('ASSISTANT', 'BILLING')
      AND b."scheduledFor" > now()
      AND b.status IN ('PENDING', 'CONFIRMED')
    GROUP BY 1, 2, 3 ORDER BY 4 DESC;
   -- (b) Pacientes asignados a la fila Practitioner vieja de una Secretaria/Facturación: desde IAM-4a ella tiene
   --     `practitionerId` null y no los «posee»; quedan en acceso admin salvo para OWNER/ADMIN. Reasignarlos.
   SELECT m."tenantId", m.role, count(*) AS pacientes
     FROM "Patient" pa
     JOIN "Practitioner" p ON p.id = pa."assignedPractitionerId"
     JOIN "Membership" m ON m."tenantId" = pa."tenantId" AND m."userId" = p."userId"
    WHERE m.role IN ('ASSISTANT', 'BILLING')
    GROUP BY 1, 2;
   -- (c) Slugs reservados desde IAM-3a (rutas nuevas /sin-acceso y /elegir-consultorio). Tiene que dar 0 filas;
   --     si no, cambiar ese slug antes del deploy (quedaron reservados en `lib/onboarding-logic.ts:26-28`).
   SELECT id, slug FROM "Tenant" WHERE slug IN ('sin-acceso', 'elegir-consultorio');
   ```
   Después del deploy: los usuarios con 2+ consultorios ven «¿A qué consultorio querés entrar?» una vez al volver a
   entrar. Configuración de consola (Resend, Site URL, Redirect URLs) en [EXTERNAL-CONFIG.md §0.4](EXTERNAL-CONFIG.md).
5. **Antes o después del código:** puede ir **antes**. Es compatible hacia atrás: las columnas y la tabla nuevas el
   código viejo no las lee, y el DROP solo relaja la unicidad. El código viejo busca el Practitioner del usuario con
   `findUnique({ userId })` (en SQL `WHERE "userId" = $1 LIMIT 1`, no depende del índice) y nunca crea un segundo
   Practitioner para el mismo usuario (lo chequea antes: `bootstrapTenant` y `acceptInvite` viejos), así que no
   aparecen duplicados hasta que llega el código nuevo. Lo único que se pierde en la ventana entre migración y deploy:
   la red de la base contra dos altas simultáneas del paso 2 del onboarding del mismo usuario (el código nuevo la
   reemplaza con un advisory lock por usuario). Recomendado: migrar y deployar el mismo día; si se mergea a `main`
   sin aplicarla a mano, el build de Production la aplica antes de servir. `DROP INDEX` toma lock exclusivo sobre
   `Practitioner` hasta el COMMIT (milisegundos; `lock_timeout` 5 s → P3009 liviano si estuviera tomada).

**M7 en prod (BO0).** Igual que M6: prod conserva sus datos, sin reset y **sin staging**.
1. Precheck de solo lectura:
   ```sql
   -- todavía no aplicada: la primera da NULL | NULL | NULL y la segunda 0 filas
   SELECT to_regclass('public."PlatformAuditEvent"'), to_regclass('public."SupportSession"'), to_regclass('public."TenantSlugAlias"');
   SELECT typname FROM pg_type WHERE typname IN ('TenantStatus', 'SupportScope');
   -- M6 ya aplicada (M7 va después): 1 fila
   SELECT migration_name FROM _prisma_migrations WHERE migration_name = '20261014120000_identity_access' AND finished_at IS NOT NULL;
   ```
2. Backup (`npm run db:prod:backup`).
3. `npm run db:prod:deploy` y `npm run db:prod:status` → "Database schema is up to date!".
4. Verificación objeto por objeto (solo lectura):
   ```sql
   SELECT table_name, column_name, is_nullable, column_default FROM information_schema.columns
    WHERE table_schema = 'public' AND ((table_name = 'Tenant' AND column_name IN ('status','statusChangedAt','statusReason','subscriptionStatusChangedAt','seatLimitOverride'))
      OR (table_name = 'UserProfile' AND column_name IN ('disabledAt','disabledReason')));
   --   7 filas; status NOT NULL default 'ACTIVE'::"TenantStatus", el resto nullable sin default
   SELECT count(*) FROM "Tenant" WHERE status <> 'ACTIVE';                                              -- 0
   SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
    WHERE relname IN ('PlatformAuditEvent','SupportSession','TenantSlugAlias');                         -- 3 filas t | t
   SELECT tablename, policyname, cmd FROM pg_policies
    WHERE tablename IN ('PlatformAuditEvent','SupportSession','TenantSlugAlias');                       -- 1 fila: SupportSession_tenant_read | SELECT
   SELECT tgname, tgenabled FROM pg_trigger
    WHERE tgrelid = 'public."PlatformAuditEvent"'::regclass AND NOT tgisinternal;                       -- _append_only y _no_truncate, O
   SELECT indexname FROM pg_indexes WHERE indexname = 'SupportSession_one_open_per_superadmin';         -- 1 fila
   SELECT conname FROM pg_constraint WHERE conname IN ('Tenant_seatLimitOverride_check','SupportSession_reason_check'); -- 2 filas
   SELECT grantee FROM information_schema.role_table_grants
    WHERE table_name IN ('PlatformAuditEvent','SupportSession','TenantSlugAlias') AND grantee IN ('anon','authenticated'); -- 0 filas
   ```
   Repetir `has_table_privilege('kinesoft_app'|'kinesoft_service', …, 'SELECT,INSERT')` si esos roles existen (t).
5. **Antes o después del código:** puede ir **antes** (y es lo recomendado: el código de BO1+ lee las columnas nuevas).
   Compatible hacia atrás: el código viejo no lee ni escribe nada nuevo (Prisma solo selecciona las columnas que
   conoce; `status` nace ACTIVE en todos). Los `ALTER TABLE` toman lock exclusivo sobre `Tenant` y `UserProfile` hasta
   el COMMIT (milisegundos, sin rewrite; `lock_timeout` 5 s → P3009 liviano si estuvieran tomadas).
6. **No se puede limpiar a mano** `PlatformAuditEvent`: el trigger rechaza UPDATE/DELETE/TRUNCATE también al owner, y
   las FKs RESTRICT impiden borrar un consultorio con registro de plataforma, alias o sesiones de soporte (la baja es
   `status = CLOSED`). Es a propósito.

**M8 en prod (PL-0).** Igual que M6/M7: prod conserva sus datos, sin reset y **sin staging**. Va **el mismo día que el
deploy de PL-1** (no antes con días de margen): entre M8 y ese deploy, un cambio de plan hecho por el código viejo no se
refleja en `saasPlan`, y un profesional creado por el código viejo nace con `publicBookingEnabled = false` (fuera del
turnero). El postcheck (paso 4) lo detecta.
1. Precheck de solo lectura (anotar los resultados):
   ```sql
   -- (a) todavía no aplicada: NULL | NULL | NULL y 0 filas; M7 ya aplicada: 1 fila
   SELECT to_regclass('public."SaasPlanConfig"'), to_regclass('public."SaasPayment"'), to_regclass('public."TwoFactorChallenge"');
   SELECT typname FROM pg_type WHERE typname IN ('SaasPlan','TwoFactorPurpose');
   SELECT migration_name FROM _prisma_migrations WHERE migration_name = '20261015120000_platform_backoffice' AND finished_at IS NOT NULL;
   -- (b) distribución de planes y estados (lo que va a quedar en saasPlan: FREE→INDIVIDUAL, STARTER→CONSULTORIO,
   --     PRO→CLINICA, ENTERPRISE→LIBRE)
   SELECT plan, "subscriptionStatus", count(*) FROM "Tenant" GROUP BY 1, 2 ORDER BY 1, 2;
   -- (c) consultorios que USAN salas o la sala de espera («Llamar») y que con el plan mapeado quedarían SIN Clínica
   --     (PL-D6/PL-D7: las salas «duermen», la sala de espera se oculta). Martin los sube a Clínica/Libre desde
   --     /plataforma después del deploy de PL-1 (o decide dejarlos).
   SELECT t.id, t.name, t.plan,
          (SELECT count(*) FROM "Room" r WHERE r."tenantId" = t.id AND r.active) AS salas_activas,
          (SELECT count(*) FROM "Booking" b WHERE b."tenantId" = t.id AND b."roomId" IS NOT NULL) AS turnos_con_sala,
          (SELECT count(*) FROM "Booking" b WHERE b."tenantId" = t.id AND b."calledAt" IS NOT NULL) AS turnos_llamados
     FROM "Tenant" t
    WHERE t.plan IN ('FREE', 'STARTER')
      AND (EXISTS (SELECT 1 FROM "Room" r WHERE r."tenantId" = t.id AND r.active)
        OR EXISTS (SELECT 1 FROM "Booking" b WHERE b."tenantId" = t.id AND (b."roomId" IS NOT NULL OR b."calledAt" IS NOT NULL)));
   -- (d) membresías activas por rol vs los límites nuevos (Individual 1 · Consultorio 5 = ≤4 clínicos + ≤1 no clínico ·
   --     Clínica 10). Excederse NO saca a nadie (M8 no deshabilita); solo frena invitar/subir. Revisar el cliente vivo.
   SELECT t.id, t.name, t.plan,
          count(*) FILTER (WHERE m.role IN ('OWNER','ADMIN','PRACTITIONER')) AS clinicos,
          count(*) FILTER (WHERE m.role IN ('ASSISTANT','BILLING')) AS no_clinicos,
          count(*) AS total
     FROM "Tenant" t JOIN "Membership" m ON m."tenantId" = t.id AND m."disabledAt" IS NULL
    GROUP BY t.id, t.name, t.plan ORDER BY total DESC;
   -- (e) overrides a medida que pasan a maxProfessionalsOverride
   SELECT id, name, plan, "seatLimitOverride" FROM "Tenant" WHERE "seatLimitOverride" IS NOT NULL;
   -- (f) membresías deshabilitadas (quedan con disabledReason = 'MANUAL') y profesionales (quedan en el turnero)
   SELECT count(*) FROM "Membership" WHERE "disabledAt" IS NOT NULL;
   SELECT count(*) FROM "Practitioner";
   ```
2. Backup (`npm run db:prod:backup`).
3. `npm run db:prod:deploy` y `npm run db:prod:status` → "Database schema is up to date!". Inmediatamente después,
   **M8b** (abajo) y recién ahí el deploy de PL (merge a `main`; si se mergea sin aplicarlas a mano, el build de
   Production aplica M8 y M8b, en ese orden, antes de servir).
4. Postcheck (solo lectura):
   ```sql
   -- backfill: 0 filas incoherentes en las tres
   SELECT count(*) FROM "Tenant" WHERE "saasPlan"::text <> CASE plan WHEN 'FREE' THEN 'INDIVIDUAL' WHEN 'STARTER' THEN 'CONSULTORIO'
     WHEN 'PRO' THEN 'CLINICA' WHEN 'ENTERPRISE' THEN 'LIBRE' END;                                          -- 0 (antes del deploy de PL-1)
   SELECT count(*) FROM "Tenant" WHERE "seatLimitOverride" IS DISTINCT FROM "maxProfessionalsOverride";     -- 0
   SELECT role, clinical, "grantSettings", count(*) FROM "Membership" GROUP BY 1, 2, 3 ORDER BY 1;
   --   ASSISTANT/BILLING → clinical f; ADMIN → grantSettings t; el resto clinical t, grantSettings f
   SELECT count(*) FROM "Membership" WHERE "disabledAt" IS NOT NULL AND "disabledReason" IS DISTINCT FROM 'MANUAL'; -- 0
   SELECT count(*) FROM "Practitioner" WHERE NOT "publicBookingEnabled";                                    -- 0 justo después;
   --   si da > 0 después del deploy: profesionales creados por el código viejo en la ventana → revisar y prender a mano
   --   desde Configuración (o UPDATE puntual por id, con backup)
   SELECT plan, label, "priceCents", "maxUsers", "maxProfessionals", "maxStaff", "trialDays" FROM "SaasPlanConfig" ORDER BY "sortOrder";
   --   4 filas, precios NULL; INDIVIDUAL 1/1/1/14 · CONSULTORIO 5/4/1/0 · CLINICA 10/–/–/0 · LIBRE –/–/–/0 (M8b después: CONSULTORIO 5/–/–/0)
   SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname IN ('SaasPlanConfig','SaasPlanPriceChange',
     'SaasSubscription','SaasCharge','SaasPayment','SupportThread','SupportMessage','SupportThreadRead','TwoFactorChallenge',
     'TwoFactorRecoveryCode','UserSecurityEvent');                                                          -- 11 filas t | t
   SELECT tablename, policyname, cmd FROM pg_policies WHERE tablename IN ('SaasPlanConfig','SaasPlanPriceChange','SaasSubscription',
     'SaasCharge','SaasPayment','SupportThread','SupportMessage','SupportThreadRead','TwoFactorChallenge','TwoFactorRecoveryCode',
     'UserSecurityEvent') ORDER BY 1, 2;
   --   9 filas: SaasCharge/SaasPayment/SaasSubscription _tenant_read SELECT; SaasPlanConfig_read SELECT; SupportMessage y
   --   SupportThread _tenant_insert INSERT + _tenant_read SELECT; SupportThreadRead_tenant_isolation ALL. Las 4 SERVICE_ONLY sin policies.
   SELECT tgname, tgenabled FROM pg_trigger WHERE NOT tgisinternal
     AND tgrelid IN ('public."SaasPlanPriceChange"'::regclass, 'public."UserSecurityEvent"'::regclass);       -- 4 filas, O
   SELECT indexdef FROM pg_indexes WHERE indexname = 'TwoFactorChallenge_one_open';                         -- 1 fila, WHERE ("closedAt" IS NULL)
   SELECT grantee FROM information_schema.role_table_grants WHERE grantee IN ('anon','authenticated')
     AND table_name IN ('SaasPlanConfig','SaasPayment','SupportThread','TwoFactorChallenge','UserSecurityEvent'); -- 0 filas
   ```
   Repetir `has_table_privilege('kinesoft_app'|'kinesoft_service', …, 'SELECT,INSERT')` si esos roles existen (t).
5. **Antes o después del código:** **antes** de M8b y del deploy de PL (el código nuevo lee las columnas y tablas
   nuevas). Compatible hacia atrás: el código viejo no lee ni escribe nada nuevo. Los `ALTER TABLE` + backfill toman lock
   sobre `Tenant`, `Membership`, `Practitioner` y `UserProfile` hasta el COMMIT (tablas chicas, milisegundos; `lock_timeout`
   5 s → P3009 liviano si estuvieran tomadas: reintentar).
6. **No se puede limpiar a mano** `SaasPlanPriceChange` ni `UserSecurityEvent` (triggers de solo inserción, también para el
   owner), y las FKs RESTRICT impiden borrar un consultorio con cobros o mensajes. Es a propósito. M8 no se revierte
   (aditiva); el DROP de `Tenant.plan`/`TenantPlan`/`seatLimitOverride` va en una migración posterior (contract).

**Orden de prod de PL (PL-A..PL-Z, una sola ventana):** precheck de M8 → precheck de M8b (anotar la lista (b) de
ADMIN que se convierten) → backup → **M8** → postcheck M8 → **M8b** (sha256
`6c0c816f1539c5915a59df59fc1e6f5823a8b3891c37e555796b86cbba41d551`) → postcheck M8b → **M8c** (sha256
`273abbe33484e5be2fec08523ff3124899b076967031de268ac6b9323d640e0f`) → postcheck M8c → **deploy**. Antes del deploy, en
Vercel (EXTERNAL-CONFIG §0.5/§0.6): la 2FA por usuario del superadmin **activa** (las acciones de riesgo alto de
Plataforma la piden aunque `PLATFORM_MFA_ENFORCEMENT` no sea `enforce`) y, si se va a cobrar, `SAAS_BILLING_TRANSFER_INFO`
antes de pasar `SAAS_BILLING_MODE` a `manual`. Después del deploy: decidir los ADMIN convertidos de (b) (a3#12).

**M8b en prod (inicio de PL-2).** Solo datos, sin reset y sin staging. Va **después de M8** y **antes del deploy de
PL-1/PL-2** (puede ir en la misma ventana que M8, una detrás de la otra; el build de Vercel la aplica igual antes de
publicar el deploy). Compatibilidad hacia atrás (PL-Z, a3#13): el código de antes de PL no lee `clinical` ni
`SaasPlanConfig`; para ese código un ADMIN convertido a PRACTITIONER conserva agenda y HC pero **pierde lo que el rol
ADMIN le daba** (ver el aviso del precheck (b)). Desde PL-Z, `isClinicalMember` lee **ADMIN = no atiende siempre**: si el
código de PL llegara a deployarse sin M8b, los ADMIN legados con agenda **dejan de verla** (y la HC) hasta correr M8b, y
Consultorio frena al 5.º usuario por tipo (la fila dice 4 + 1). Por eso M8b va sí o sí antes del deploy.
1. Precheck de solo lectura (anotar los resultados):
   ```sql
   -- (a) M8 aplicada y M8b no: 1 fila | 0 filas; la fila de Consultorio todavía 5 | 4 | 1
   SELECT migration_name FROM _prisma_migrations WHERE migration_name = '20261015180000_pl_accounts_billing' AND finished_at IS NOT NULL;
   SELECT migration_name FROM _prisma_migrations WHERE migration_name = '20261015200000_pl_admin_consultorio';
   SELECT "maxUsers", "maxProfessionals", "maxStaff" FROM "SaasPlanConfig" WHERE plan = 'CONSULTORIO';
   -- (b) qué ADMIN se convierten (convierte = t) y cuáles quedan sin atender, por consultorio, con su carga
   SELECT t.name AS consultorio, t."saasPlan", m.id AS membership, m."userId", m."disabledAt" IS NOT NULL AS suspendida,
          p.id AS practitioner,
          (SELECT count(*) FROM "Booking" b WHERE b."tenantId" = m."tenantId" AND b."practitionerId" = p.id
             AND b."scheduledFor" >= (now() AT TIME ZONE 'UTC') AND b.status IN ('PENDING','CONFIRMED')) AS turnos_futuros,
          (SELECT count(*) FROM "Patient" pa WHERE pa."tenantId" = m."tenantId" AND pa."assignedPractitionerId" = p.id
             AND pa."archivedAt" IS NULL) AS pacientes_asignados,
          (SELECT count(*) FROM "TreatmentProgram" tp WHERE tp."tenantId" = m."tenantId" AND tp."practitionerId" = p.id
             AND tp.status = 'ACTIVE' AND tp."archivedAt" IS NULL) AS planes_activos
     FROM "Membership" m JOIN "Tenant" t ON t.id = m."tenantId"
     LEFT JOIN "Practitioner" p ON p."tenantId" = m."tenantId" AND p."userId" = m."userId"
    WHERE m.role = 'ADMIN' AND m.clinical
    ORDER BY t.name, m."userId";
   --   convierte = turnos_futuros + pacientes_asignados + planes_activos > 0 (y practitioner no NULL). El resto pasa a
   --   «no atiende» y deja de aparecer en la agenda; sus turnos PASADOS quedan como historia.
   --   ⚠ PL-Z (a3#12) — los que se CONVIERTEN (ADMIN → PRACTITIONER + «Configuración») PIERDEN lo que era del rol ADMIN:
   --   cobros (`billing.manage`), operar turnos de otros profesionales, bloqueos de agenda y ver todos los pacientes
   --   (pasan a ver los suyos). DECIDE MARTIN, caso por caso, con la lista de (b):
   --     · dejarlo así (atiende, configura, sin cobros ni agenda ajena);
   --     · darle «Planes y pagos» (`grantBilling`): ve plan y facturación de la cuenta, pero NO devuelve
   --       `billing.manage` (copagos y cobros de turnos);
   --     · volverlo a ADMIN desde Usuarios: recupera todo eso pero DEJA DE ATENDER (ADMIN nunca atiende, §20.17).
   -- (c) totales esperados para el postcheck
   SELECT count(*) AS admin_clinicos FROM "Membership" WHERE role = 'ADMIN' AND clinical;
   SELECT role, clinical, "grantSettings", count(*) FROM "Membership" GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;
   -- (d) cupo a medida de no clínicos que quedaría excedido al pasar ADMIN a «no atiende» (no deshabilita a nadie;
   --     solo frena invitar). Ajustarlo desde /plataforma si aparece alguno.
   SELECT t.id, t.name, t."maxStaffOverride",
          count(*) FILTER (WHERE m.role IN ('ASSISTANT','BILLING') OR (m.role = 'ADMIN') OR (m.role = 'OWNER' AND NOT m.clinical)) AS no_clinicos_despues
     FROM "Tenant" t JOIN "Membership" m ON m."tenantId" = t.id AND m."disabledAt" IS NULL
    WHERE t."maxStaffOverride" IS NOT NULL
    GROUP BY t.id, t.name, t."maxStaffOverride";
   --   (cuenta como no clínicos a TODOS los ADMIN: los que se convierten bajan ese número; es una cota superior)
   --   Desde PL-Z (a3#1) los overrides solo rigen en LIBRE: en otro plan son inertes y esta fila no frena nada.
   ```
2. Backup (`npm run db:prod:backup`) si no se acaba de hacer el de M8 en la misma ventana.
3. `npm run db:prod:deploy` y `npm run db:prod:status` → "Database schema is up to date!". Después, el deploy de PL-1/PL-2.
4. Postcheck (solo lectura):
   ```sql
   SELECT "maxUsers", "maxProfessionals", "maxStaff" FROM "SaasPlanConfig" WHERE plan = 'CONSULTORIO';   -- 5 | NULL | NULL
   SELECT count(*) FROM "Membership" WHERE role = 'ADMIN' AND clinical;                                    -- 0
   SELECT role, clinical, "grantSettings", count(*) FROM "Membership" GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;
   --   PRACTITIONER/t/t = los convertidos de (b); ADMIN/f/t = el resto; los demás roles igual que en (c)
   SELECT count(*) FROM "Booking" b JOIN "Practitioner" p ON p.id = b."practitionerId"
     JOIN "Membership" m ON m."tenantId" = b."tenantId" AND m."userId" = p."userId"
    WHERE b."scheduledFor" >= (now() AT TIME ZONE 'UTC') AND b.status IN ('PENDING','CONFIRMED') AND m.role = 'ADMIN'; -- 0
   ```
5. **Antes o después del código:** después de M8 y **antes** del deploy de PL-1/PL-2. Locks: solo filas de `Membership`
   y `SaasPlanConfig` que cambian (milisegundos); `lock_timeout` 5 s → P3009 liviano si estuvieran tomadas: reintentar.
6. Rollback: no hay (datos). Es idempotente; un ADMIN convertido por error se corrige desde Configuración → Equipo
   (cambiar el rol) con los bloqueos normales de la app.

**M8c en prod (PL-F0).** Aditiva, sin reset y sin staging. Va **después de M8 y M8b** y **antes del deploy** que
escriba o lea `SaasPayment.method` (puede ir en la misma ventana, una detrás de la otra; si se mergea sin aplicarla a mano,
el build de Production aplica M8 → M8b → M8c en ese orden). Es **compatible con el código anterior**: la columna es NULL
sin default y el código viejo no la nombra, así que sus INSERT/SELECT de `SaasPayment` siguen andando; aplicarla antes no
cambia nada visible.
1. Precheck de solo lectura (anotar los resultados):
   ```sql
   -- (a) M8b aplicada y M8c no: 1 fila | 0 filas
   SELECT migration_name FROM _prisma_migrations WHERE migration_name = '20261015200000_pl_admin_consultorio' AND finished_at IS NOT NULL;
   SELECT migration_name FROM _prisma_migrations WHERE migration_name = '20261016120000_saas_payment_method';
   -- (b) el tipo y la columna todavía no existen: 0 | 0
   SELECT count(*) FROM pg_type WHERE typname = 'SaasPaymentMethod' AND typnamespace = 'public'::regnamespace;
   SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'SaasPayment' AND column_name = 'method';
   -- (c) pagos existentes (todos quedan con method NULL = «sin informar»; anotar para el postcheck)
   SELECT count(*) FROM "SaasPayment";
   ```
2. Backup (`npm run db:prod:backup`) si no se acaba de hacer el de M8/M8b en la misma ventana.
3. `npm run db:prod:deploy` y `npm run db:prod:status` → "Database schema is up to date!".
4. Postcheck (solo lectura):
   ```sql
   SELECT udt_name, is_nullable, column_default FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'SaasPayment' AND column_name = 'method';  -- SaasPaymentMethod | YES | NULL
   SELECT enum_range(NULL::"SaasPaymentMethod");  -- {TRANSFER,CASH,CARD,WALLET,MERCADO_PAGO,OTHER}
   SELECT count(*), count(method) FROM "SaasPayment";  -- el total de (c) | 0
   SELECT policyname, cmd FROM pg_policies WHERE tablename = 'SaasPayment';  -- SaasPayment_tenant_read | SELECT (igual que antes)
   ```
5. **Antes o después del código:** antes del deploy que use `method` (o en la misma ventana). Locks: `ADD COLUMN` NULL
   sin default es solo catálogo, pero toma ACCESS EXCLUSIVE un instante sobre `SaasPayment`; `lock_timeout` 5 s → P3009
   liviano si estuviera tomada: reintentar.
6. Rollback: no hace falta (aditiva, el código viejo la ignora). Si hubiera que sacarla, es una migración nueva
   (`DROP COLUMN` + `DROP TYPE`) después de revertir el código que la usa.

**M9 en prod (EV2-0).** Aditiva, sin reset y sin staging (AGENTS). Orden: **M8 → M8b → M8c → M9 → deploy** (si
M8..M8c ya están aplicadas, M9 sola). Es **compatible con el código anterior**: no lee ni escribe nada nuevo y, mientras
no haya evoluciones, ningún RESTRICT nuevo puede dispararse → se aplica **antes** del deploy de EV2. sha256 de
`migration.sql` = `755ae1891bc3a989685bc37e4c4ba6903b23076889ac2d67f013d3730284fa3b`.
1. Precheck de solo lectura (anotar los resultados):
   ```sql
   SELECT version();                                                        -- PostgreSQL ≥ 13 (gen_random_uuid nativo)
   SELECT migration_name FROM _prisma_migrations
    WHERE migration_name IN ('20261016120000_saas_payment_method', '20261017120000_clinical_notes')
      AND finished_at IS NOT NULL;                                           -- M8c sí, M9 no
   SELECT to_regclass('public."ClinicalNote"'), to_regclass('public."ClinicalNoteRevision"');   -- NULL, NULL
   SELECT count(*) FROM pg_type WHERE typname = 'ClinicalNoteKind';         -- 0
   SELECT indexname FROM pg_indexes
    WHERE indexname IN ('Booking_id_tenantId_patientId_key', 'Practitioner_id_tenantId_key'); -- 0 filas
   SELECT count(*) FROM pg_proc WHERE proname IN ('kinesoft_append_only', 'app_current_tenant_id'); -- 2
   SELECT count(*) FROM "Booking"; SELECT count(*) FROM "Practitioner";     -- tamaño del build de índices
   SELECT pid, state, now() - xact_start AS age, left(query, 80) FROM pg_stat_activity
    WHERE xact_start < now() - interval '1 minute';                         -- sin tx largas
   ```
2. Backup: `npm run db:prod:backup` (si no se acaba de hacer el de M8..M8c en la misma ventana).
3. `npm run db:prod:deploy` (aplica solo M9) y `npm run db:prod:status` → "Database schema is up to date!". Si sale
   P3009 por `lock_timeout`: §2.4 «Si falla: P3009» (resolver como rolled back y reintentar fuera de horario).
4. Postcheck (solo lectura):
   ```sql
   SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
    WHERE relname IN ('ClinicalNote', 'ClinicalNoteRevision');               -- t, t (las 2)
   SELECT polname FROM pg_policy WHERE polrelid IN ('"ClinicalNote"'::regclass, '"ClinicalNoteRevision"'::regclass);
     -- ClinicalNote_tenant_isolation, ClinicalNoteRevision_tenant_isolation
   SELECT tgname FROM pg_trigger WHERE tgrelid IN ('"ClinicalNote"'::regclass, '"ClinicalNoteRevision"'::regclass)
     AND NOT tgisinternal;                                                   -- 5
   SELECT conname FROM pg_constraint WHERE conrelid = '"ClinicalNote"'::regclass AND contype = 'f'; -- 9
   SELECT indexdef FROM pg_indexes WHERE indexname = 'ClinicalNote_bookingId_live_key';
     -- … ("bookingId") WHERE (("bookingId" IS NOT NULL) AND ("amendsNoteId" IS NULL) AND ("voidedAt" IS NULL))
   ```
   Y el chequeo de grants de M2 (0 filas para `anon`/`authenticated`, «Orden del go-live» punto 11).
5. **Antes o después del código:** **antes** del deploy de EV2 (cuando Martin pushee, Vercel migra en el build y M9 ya
   estará aplicada). Locks: los `CREATE UNIQUE INDEX` sobre `Booking` y `Practitioner` toman SHARE (frenan escrituras
   de turnos mientras se construyen; con el volumen de prod, < 1 s) y los `ADD CONSTRAINT` de las FKs, SHARE ROW
   EXCLUSIVE hasta el COMMIT; `lock_timeout` 5 s → P3009 liviano: reintentar fuera de horario.
6. Rollback: el código se revierte sin tocar M9. **No hay rollback de datos**: las evoluciones no se borran (ningún
   trigger frena un `DROP TABLE`: no se hace nunca; el backup del paso 2 es la red). Para limpiar en local/test hay que
   usar `deleteTenantDeep` (modo réplica, solo superusuario): en prod no existe esa salida, a propósito.

**M10 en prod (PF-M).** Aditiva, sin reset y sin staging separado (AGENTS). Orden: **M9 → M10 → deploy** (si M9 ya
está aplicada, M10 sola). **Compatible con cualquier código**: solo crea índices, ninguna query depende de ellos para
ser correcta → se aplica **antes** del deploy de PF. sha256 de `migration.sql` =
`807a05097f9f021e0d6122b11f53a43fe0ac5fcbedb97e22383ca249cfda26c3`.
1. Precheck de solo lectura (anotar los resultados):
   ```sql
   SELECT migration_name FROM _prisma_migrations
    WHERE migration_name IN ('20261017120000_clinical_notes', '20261018120000_perf_fk_indexes')
      AND finished_at IS NOT NULL;                                           -- M9 sí, M10 no
   SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname IN (
     'Coverage_patientId_idx','EmergencyContact_patientId_idx','Patient_userId_idx','PatientTenantLink_tenantId_idx',
     'Service_tenantId_idx','Service_practitionerId_idx','Session_practitionerId_idx','SessionExercise_exerciseId_idx',
     'Booking_serviceId_idx','Favorite_exerciseId_idx','ExerciseTag_tagId_idx','ConditionTag_tagId_idx',
     'Condition_createdById_idx');                                           -- 0 filas
   SELECT (SELECT count(*) FROM "Coverage") cov, (SELECT count(*) FROM "EmergencyContact") ec,
          (SELECT count(*) FROM "Patient") pat, (SELECT count(*) FROM "PatientTenantLink") ptl,
          (SELECT count(*) FROM "Service") svc, (SELECT count(*) FROM "Session") ses,
          (SELECT count(*) FROM "SessionExercise") sx, (SELECT count(*) FROM "Booking") bk,
          (SELECT count(*) FROM "Favorite") fav, (SELECT count(*) FROM "ExerciseTag") et,
          (SELECT count(*) FROM "ConditionTag") ct, (SELECT count(*) FROM "Condition") cond;  -- tamaño del build
   SELECT pid, state, now() - xact_start AS age, left(query, 80) FROM pg_stat_activity
    WHERE xact_start < now() - interval '1 minute';                         -- sin tx largas
   ```
2. Backup: `npm run db:prod:backup` (si no se acaba de hacer el de M9 en la misma ventana).
3. `npm run db:prod:deploy` (aplica solo M10) y `npm run db:prod:status` → "Database schema is up to date!". Si sale
   P3009 por `lock_timeout` (alguien escribía en `Booking`/`Patient` con un lock largo): §2.4 «Si falla: P3009»
   (resolver como rolled back y reintentar en un momento sin uso; `IF NOT EXISTS` la hace re-ejecutable).
4. Postcheck (solo lectura):
   ```sql
   SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname IN (…los 13 de arriba…);
     -- 13 filas, todas «USING btree ("<col>")» sin WHERE
   SELECT count(*) FILTER (WHERE i.indisvalid AND i.indisready AND i.indpred IS NULL) FROM pg_index i
     JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname IN (…los 13…);  -- 13
   ```
5. **Antes o después del código:** **antes** del deploy de PF (cuando Martin pushee, Vercel migra en el build y M10 ya
   estará aplicada: no-op). Locks: cada `CREATE INDEX` toma SHARE sobre su tabla (frena escrituras, no lecturas) hasta
   el COMMIT de la migración; con datos demo son milisegundos. Aplicar en un momento sin uso.
6. Rollback: no hace falta (los índices no cambian resultados). Si un índice molestara, una migración nueva
   `DROP INDEX IF EXISTS "<nombre>"` + sacar el `@@index` del schema en la misma tanda.

**M11 en prod (DIR-1).** Aditiva, sin reset y sin staging separado (AGENTS). Orden: **M10 → M11 → deploy** (si M10 ya
está aplicada, M11 sola). Compatible con el código anterior: nadie lee las columnas nuevas y todo nace en false/NULL, así
que los CHECK validan sin backfill; va **antes** del deploy de DIR. sha256 de `migration.sql` =
`a35fdd6b3f5fe8a9b4b9bbf8fcebb0cff8a82031a9721ddfca171c6af067177d`. Los CHECK de matrícula y ocultamiento van con
`COALESCE(…, false)` (un CHECK acepta NULL: sin eso entraban MP sin jurisdicción, matrícula sin tipo y «oculto» sin motivo).
1. Precheck de solo lectura:
   ```sql
   SELECT version();
   SELECT migration_name FROM _prisma_migrations
    WHERE migration_name IN ('20261018120000_perf_fk_indexes', '20261019120000_public_directory')
      AND finished_at IS NOT NULL;                                           -- M10 sí, M11 no
   SELECT count(*) FROM "Tenant";
   SELECT column_name FROM information_schema.columns WHERE table_name IN ('Tenant','Location')
     AND column_name IN ('directoryListed','provinceCode');                  -- 0 filas
   SELECT to_regclass('"ProfessionalPublicProfile"');                       -- NULL
   SELECT count(*) FILTER (WHERE province IS NOT NULL) FROM "Location";      -- sedes a cargar a mano (provincia)
   SELECT pid, state, now() - xact_start AS age, left(query, 80) FROM pg_stat_activity
    WHERE xact_start < now() - interval '1 minute';                         -- sin tx largas
   ```
2. Backup: `npm run db:prod:backup`.
3. `npm run db:prod:deploy` y `npm run db:prod:status` («Database schema is up to date!»). P3009 por `lock_timeout` →
   §2.4 y reintentar sin uso.
4. Postcheck de solo lectura:
   ```sql
   SELECT conname FROM pg_constraint WHERE contype = 'c' AND conrelid IN
     ('"Tenant"'::regclass, '"Location"'::regclass, '"ProfessionalPublicProfile"'::regclass)
     AND (conname LIKE 'ProfessionalPublicProfile_%' OR conname IN ('Tenant_directoryListed_check',
          'Tenant_directoryHidden_check','Tenant_publicDescription_check','Location_provinceCode_check'));  -- 11 filas
   SELECT relrowsecurity, relforcerowsecurity,
          (SELECT count(*) FROM pg_policies WHERE tablename = 'ProfessionalPublicProfile') AS policies
     FROM pg_class WHERE oid = '"ProfessionalPublicProfile"'::regclass;      -- t, t, 0
   SELECT tgname, tgenabled FROM pg_trigger
    WHERE tgrelid = '"ProfessionalPublicProfile"'::regclass AND NOT tgisinternal;  -- license_guard, O
   SELECT grantee FROM information_schema.role_table_grants WHERE table_name = 'ProfessionalPublicProfile'
     AND grantee IN ('anon','authenticated');                               -- 0 filas
   SELECT count(*) FILTER (WHERE "directoryListed") FROM "Tenant";           -- 0
   ```
5. Deploy con `DIRECTORY_MODE` sin setear (= `off`) → `preview` para revisar → `public` cuando Martin decida, con
   revisión legal del texto de consentimiento antes (DIR-D20).
6. Rollback: revertir el código sin tocar M11 (columnas sin lector son inocuas). Sacarla = migración nueva con DROP y
   se pierden perfiles y consentimientos (backup del paso 2).

**M12 en prod (T3b-1m).** Aditiva, sin reset y sin staging separado (AGENTS). Va **al final de todo el planning**
(§22.14 del plan: consolas, push y migraciones juntos al final), **antes** del deploy de T3 y **antes que M14**
(`fichas_clinicas`, T4; orden real M12 → M14 → M18 → M17 → M15 → M16). Compatible con el código anterior: nadie lee las
columnas nuevas y nacen vacías/NULL/INHERIT;
el único cambio visible con el código viejo es el backfill: los ADMIN pasan a ver «Planes y pagos» (decisión 2 del 19-oct).
sha256 de `migration.sql` = `a0849c4d28c7154acb3b9a0cf47075bbbde608161d32d126d7ae9d85f9fd7485` (re-verificado en T3-Z:
T3-Z no la tocó). **Ojo con el push:** el build de Production migra (`scripts/vercel-build.mjs`), así que M12 llega a prod con el push de
T3 si no se aplicó antes. Por eso el orden es: precheck → backup → `db:prod:deploy` → **recién después** push/deploy.
1. Precheck de solo lectura (guardar la salida de (d): es la lista exacta para un rollback del backfill):
   ```sql
   SELECT version();
   SELECT migration_name FROM _prisma_migrations
    WHERE migration_name IN ('20261019120000_public_directory', '20261020120000_agenda_secretaria_config')
      AND finished_at IS NOT NULL;                                           -- (a) M11 sí, M12 no
   SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'
     AND ((table_name = 'Tenant' AND column_name IN ('moduleGrants','moduleRevokes','bookingCapCount','bookingCapIntervalMin'))
       OR (table_name = 'Practitioner' AND column_name LIKE 'bookingCap%')
       OR (table_name = 'Booking' AND column_name IN ('copagoPaymentMethod','copagoCollectedById')));  -- (b) 0 filas
   SELECT to_regtype('"BookingCapMode"'), to_regtype('"BookingPaymentMethod"');  -- (c) NULL, NULL
   SELECT m.id, m."tenantId", m."userId", m."disabledAt" IS NOT NULL AS disabled,
          EXISTS (SELECT 1 FROM "AuditEvent" a WHERE a."tenantId" = m."tenantId" AND a."entityId" = m.id
                    AND a.entity = 'Membership'
                    AND a.action IN ('membership.grants.change','platform.membership.grants.change')
                    AND a.payload->'from'->>'grantBilling' = 'true'
                    AND a.payload->'to'->>'grantBilling' = 'false') AS titular_se_lo_saco
     FROM "Membership" m WHERE m.role = 'ADMIN' AND NOT m."grantBilling"
    ORDER BY m."tenantId";                                                   -- (d) false = se backfillea a true
   SELECT m.role, count(*) FILTER (WHERE m."grantSettings") AS con_configuracion,
          count(*) FILTER (WHERE m."grantBilling") AS con_planes_y_pagos
     FROM "Membership" m WHERE m.role IN ('ASSISTANT','BILLING') GROUP BY m.role;
     -- (e) staff que pierde lo delicado con el código de T3 (no la migración): `tenant.sensitive` y «Planes y pagos»
     --     nunca para Secretaría/Facturación (C-AS1). Si hay filas con grantBilling, avisarle al Titular.
   SELECT count(*) FROM "Booking" WHERE "paymentStatus" IN ('PAID','REFUNDED');  -- (f) informativo: quedan «Sin informar»
   SELECT pid, state, now() - xact_start AS age, left(query, 80) FROM pg_stat_activity
    WHERE xact_start < now() - interval '1 minute';                         -- (g) sin tx largas (Tenant/Booking calientes)
   ```
2. Backup: `npm run db:prod:backup`.
3. `npm run db:prod:deploy` y `npm run db:prod:status` («Database schema is up to date!»). P3009 por `lock_timeout` (una
   tx larga sobre Tenant/Booking) → §2.4 y reintentar sin uso.
4. Postcheck de solo lectura:
   ```sql
   SELECT conname, convalidated FROM pg_constraint WHERE contype = 'c' AND conname IN
     ('Tenant_moduleOverrides_check','Tenant_bookingCap_check','Practitioner_bookingCap_check',
      'Booking_copago_method_check','Booking_copago_collector_check');      -- 5 filas, todas t
   SELECT t.typname, array_agg(e.enumlabel ORDER BY e.enumsortorder) FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
    WHERE t.typname IN ('BookingCapMode','BookingPaymentMethod') GROUP BY 1; -- {INHERIT,NONE,CUSTOM} / {CASH,…,OTHER}
   SELECT count(*) FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
    WHERE c.conrelid = '"Booking"'::regclass AND c.contype = 'f' AND a.attname = 'copagoCollectedById';  -- 0 (sin FK)
   SELECT count(*) FROM "Membership" WHERE role = 'ADMIN' AND NOT "grantBilling";  -- = filas con titular_se_lo_saco de (d)
   SELECT checksum FROM _prisma_migrations WHERE migration_name = '20261020120000_agenda_secretaria_config';  -- el sha256 de arriba
   ```
5. Deploy de T3 (después de M12; el código nuevo lee las columnas). Con M12 aplicada y el código viejo, nada cambia salvo
   el backfill.
6. Rollback: revertir el código sin tocar M12 (columnas sin lector son inocuas; los CHECK solo restringen a los escritores
   nuevos). Deshacer el backfill = `UPDATE "Membership" SET "grantBilling" = false WHERE id IN (…)` con los ids de (d)
   que tenían `titular_se_lo_saco = false`. Sacar M12 = migración nueva con DROP (se pierden medios de pago y topes
   cargados; backup del paso 2).

**M14 en prod (FC-0, T4).** ⚠️ **Migración nueva** (`20261021120000_fichas_clinicas`, commit `fc97be9`, sin push).
Aditiva, una tx, `lock_timeout` 5 s, sin backfill (FC-D24), sin staging separado (AGENTS). Va **al final de todo el
planning** (§22.14), **después de M12 y antes que M18**, y **antes** del push de T4: el build de Production migra
(`scripts/vercel-build.mjs`). Compatible con el código anterior: el código viejo no lee las columnas nuevas (nacen NULL).
La única diferencia con el código viejo es que `clinical_note_guard()` ya revoca documentos al anular, y sin código nuevo
no hay documentos. sha256 de `migration.sql` = `f7b12bab45002308751095ee12deb717c4f375ad39e9a3e8470f16afbe4967c9`.
**Locks:** el `ADD COLUMN` toma ACCESS EXCLUSIVE en `ClinicalNote`, `ClinicalNoteRevision`, `Practitioner` y `Tenant`
hasta el COMMIT. El de `Tenant` (lo lee cada request) va al final, para que dure lo menos posible. Se aplica en una ventana
tranquila.
1. **Buckets antes** ([EXTERNAL-CONFIG §0.11](EXTERNAL-CONFIG.md)): `patient-documents` (10 MB, `application/pdf`),
   `practice-assets` (1 MB, png/jpeg), `patient-files` con límite de 25 MB, los tres privados y sin policies.
2. Precheck de solo lectura (Anexo A del brief de T4, con los valores medidos en local):
   ```sql
   SELECT version();                                                           -- ≥ 13
   SELECT migration_name FROM _prisma_migrations ORDER BY started_at DESC LIMIT 3;  -- M12 aplicada (o en esta tanda, antes)
   SELECT to_regclass('public."PatientDocument"'), to_regclass('public."DiagnosisCode"'),
          to_regclass('public."TenantDiagnosis"'), to_regclass('public."DiagnosisFavorite"');      -- todos NULL
   SELECT column_name FROM information_schema.columns WHERE table_name IN ('ClinicalNote','Tenant','Practitioner')
     AND column_name IN ('bodyDoc','diagnoses','authorLicense','importSource','logoStorageKey','honorific','signatureStorageKey'); -- 0
   SELECT typname FROM pg_type WHERE typname IN ('DiagnosisSystem','PatientDocumentKind','PatientDocumentRevokeReason'); -- 0
   SELECT count(*) FROM "ClinicalNote"; SELECT count(*) FROM "Tenant";
   SELECT md5(prosrc) FROM pg_proc WHERE proname = 'clinical_note_guard';      -- = 0a87f3688a5002c59a7b5238e2ae8a44 (M9 local)
   SELECT pid, now()-xact_start AS age, left(query,80) FROM pg_stat_activity
    WHERE xact_start IS NOT NULL AND now()-xact_start > interval '30 seconds'; -- ninguna
   SELECT id, public, file_size_limit, allowed_mime_types FROM storage.buckets
    WHERE id IN ('patient-documents','practice-assets','patient-files');        -- los 3, privados, con sus límites
   ```
   Si el md5 de `clinical_note_guard` **no** es el de M9, **frenar**: la función de prod no es la que M14 reemplaza línea
   por línea (alguien la tocó a mano). Hay que comparar antes de seguir.
3. Backup: `npm run db:prod:backup`.
4. `npm run db:prod:status` → `npm run db:prod:deploy` (M12 → M14 si M12 no se aplicó antes) → `npm run db:prod:status`
   («Database schema is up to date!»). Si da P3009 por `lock_timeout` (una tx larga sobre `Tenant`), ver §2.4 y reintentar
   sin uso.
5. Postcheck de solo lectura, objeto por objeto:
   ```sql
   SELECT md5(prosrc) FROM pg_proc WHERE proname = 'clinical_note_guard';      -- d0164760670b55036a575042e945adcf
   SELECT md5(prosrc) FROM pg_proc WHERE proname = 'patient_document_guard';   -- 677758023a72e44e21c8af18aa2c952b
   SELECT proname, prosecdef, proconfig FROM pg_proc
    WHERE proname IN ('clinical_note_guard','patient_document_guard');         -- prosecdef f, {search_path=pg_catalog, public}
   SELECT tgname FROM pg_trigger WHERE tgrelid = '"PatientDocument"'::regclass AND NOT tgisinternal;
                                                                              -- PatientDocument_guard, PatientDocument_no_truncate
   SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
    WHERE relname IN ('DiagnosisCode','TenantDiagnosis','DiagnosisFavorite','PatientDocument');  -- 4 filas t, t
   SELECT tablename, policyname, cmd FROM pg_policies
    WHERE tablename IN ('DiagnosisCode','TenantDiagnosis','DiagnosisFavorite','PatientDocument') ORDER BY 1;
     -- DiagnosisCode_read SELECT; <T>_tenant_isolation ALL en las otras 3 (4 filas)
   SELECT indexname, indexdef FROM pg_indexes
    WHERE indexname IN ('PatientDocument_noteId_live_key','TenantDiagnosis_tenantId_title_active_key','DiagnosisCode_system_code_key');
     -- 3 filas; las 2 primeras con WHERE (parciales: drift aceptado, no se borran)
   SELECT count(*) FROM pg_constraint WHERE contype = 'c' AND convalidated AND conname IN (
     'ClinicalNote_authorLicense_check','ClinicalNote_bodyDoc_check','ClinicalNote_diagnoses_check','ClinicalNote_importSource_check',
     'DiagnosisCode_code_check','DiagnosisCode_language_check','DiagnosisCode_release_check','DiagnosisCode_retired_check',
     'DiagnosisCode_searchText_check','DiagnosisCode_title_check','DiagnosisCode_uri_check','DiagnosisFavorite_target_check',
     'PatientDocument_digests_check','PatientDocument_idempotencyKey_check','PatientDocument_noteRevision_check',
     'PatientDocument_pdf_check','PatientDocument_revoke_check','PatientDocument_snapshotVersion_check',
     'PatientDocument_snapshot_check','PatientDocument_title_check','Practitioner_honorific_check',
     'Practitioner_signature_check','TenantDiagnosis_code_check','TenantDiagnosis_searchText_check',
     'TenantDiagnosis_title_check','Tenant_logo_check');                       -- 26
   SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND (
     (table_name = 'ClinicalNote' AND column_name IN ('bodyDoc','diagnoses','authorLicense','importSource'))
     OR (table_name = 'ClinicalNoteRevision' AND column_name IN ('bodyDoc','diagnoses'))
     OR (table_name = 'Practitioner' AND column_name IN ('honorific','signatureStorageKey','signatureUpdatedAt'))
     OR (table_name = 'Tenant' AND column_name IN ('logoStorageKey','logoUpdatedAt')));               -- 11 filas
   SELECT has_table_privilege('kinesoft_app', '"PatientDocument"', 'SELECT,INSERT,UPDATE');   -- t (DEFAULT PRIVILEGES; ídem kinesoft_service si existe)
   SELECT count(*) FROM "ClinicalNote";                                        -- = el del precheck
   SELECT checksum FROM _prisma_migrations WHERE migration_name = '20261021120000_fichas_clinicas';  -- el sha256 de arriba
   ```
6. Push/deploy de T4 (después de M14).
7. Smoke: ficha con formato y diagnóstico → PDF/Word → compartir con un paciente de prueba → portal «Documentos» →
   anular → desaparece. Después, las verificaciones de Vercel/Supabase y el import de la CIE-11 de
   [EXTERNAL-CONFIG §0.11](EXTERNAL-CONFIG.md) (backup antes del `--apply`).
8. **Rollback.** Del código: revertir el deploy sin tocar M14 (columnas y tablas sin lector son inocuas). **De la función**
   (solo si `clinical_note_guard()` de M14 rompiera algo): volver a crearla con el **cuerpo de M9**, literal de
   `prisma/migrations/20261017120000_clinical_notes/migration.sql:157-222` cambiando `CREATE FUNCTION` por
   `CREATE OR REPLACE FUNCTION`. Después, `md5(prosrc)` vuelve a dar `0a87f3688a5002c59a7b5238e2ae8a44`. Con eso las
   columnas nuevas dejan de estar protegidas por el trigger (no generan revisión ni son inmutables) y anular deja de
   revocar documentos: es solo un puente hasta corregir con una migración nueva. Sacar M14 = migración nueva con DROP, y
   se pierden documentos, diagnósticos y logos/firmas cargados (backup del paso 3). `PatientDocument` no se puede vaciar
   con DELETE ni TRUNCATE ni como owner (trigger), por diseño.

**M18 en prod (TP-M, T5).** ⚠️ **Migración nueva** (`20261022120000_turnero_cobros_mp`, commit `0a8e551`, sin push).
Aditiva, una tx, `lock_timeout` 5 s, sin backfill, sin staging separado (AGENTS). Va **al final de todo el planning**
(§22.14), **después de M14** (orden por timestamp **M12 → M14 → M18**, después M17 → M15 → M16) y **antes** del push de T5:
el build de Production migra (`scripts/vercel-build.mjs`). Compatible con el código anterior: el código viejo no conoce
las tablas nuevas y `Booking.onlineDepositCents` nace en 0 sin reescribir la tabla. sha256 de `migration.sql` =
`0ffc0c9157d5d9df71770f6d62019a6c916f673db7529eceaa00768d5c88006e`. **Locks:** el `ADD COLUMN` + CHECK de `Booking`
toman ACCESS EXCLUSIVE hasta el COMMIT (van al final para que dure lo menos posible: frena la agenda mientras dure la tx).
Ventana tranquila.
1. Precheck de solo lectura (Anexo A del brief de T5):
   ```sql
   SELECT version();                                                                   -- ≥ 13
   SELECT migration_name, finished_at FROM _prisma_migrations ORDER BY started_at DESC LIMIT 4;  -- M12 y M14 aplicadas (o en esta tanda, antes)
   SELECT to_regclass('public."OnlineCharge"'), to_regclass('public."MpAccount"'),
          to_regclass('public."MpCredential"'), to_regclass('public."BookingPaymentPolicy"');   -- todos NULL
   SELECT typname FROM pg_type WHERE typname IN ('BookingPaymentMode','BookingChargeKind','MpAccountKind','MpAccountStatus',
     'OnlineChargeOrigin','OnlineChargeKind','OnlineChargeStatus');                    -- 0 filas
   SELECT column_name FROM information_schema.columns WHERE table_name = 'Booking' AND column_name = 'onlineDepositCents'; -- 0
   SELECT proname FROM pg_proc WHERE proname IN ('online_charge_guard','online_charge_sync_booking');   -- 0
   SELECT count(*) FROM "Booking";
   SELECT status, count(*) FROM "Payment" GROUP BY status;                             -- checkout legado (~0 en prod demo)
   SELECT count(*) FROM "Booking" WHERE status = 'PENDING' AND "idempotencyKey" LIKE 'pub:%';   -- holds en vuelo
   SELECT relfilenode FROM pg_class WHERE relname = 'Booking';                         -- ANOTARLO: tiene que ser igual después
   SELECT pid, now()-xact_start AS age, left(query,80) FROM pg_stat_activity
    WHERE xact_start IS NOT NULL AND now()-xact_start > interval '30 seconds';         -- ninguna
   ```
2. Backup: `npm run db:prod:backup`.
3. **Variables en Vercel → Production antes del deploy** ([EXTERNAL-CONFIG §0.12](EXTERNAL-CONFIG.md)):
   `SECRET_BOX_KEYS` (generada en tu terminal, guardada en el gestor de contraseñas; distinta en Preview),
   `MP_CONNECT_MODE=off`, `MP_CONNECT_WEBHOOK_SIGNATURE=required`; `TURNERO_CHECKOUT` sin setear. Con `off` nada cambia
   para el usuario: las pantallas de cobros online quedan escondidas hasta pasar a `sandbox`/`live`.
4. `npm run db:prod:status` → `npm run db:prod:deploy` (**M12 → M14 → M18**, las que falten) → `npm run db:prod:status`
   («Database schema is up to date!»). Si da P3009 por `lock_timeout` (una tx larga sobre `Booking`), ver §2.4 y
   reintentar sin uso.
5. Postcheck de solo lectura, objeto por objeto:
   ```sql
   SELECT md5(prosrc) FROM pg_proc WHERE proname = 'online_charge_guard';         -- 202110977dac927eb5957aa67f3de345
   SELECT md5(prosrc) FROM pg_proc WHERE proname = 'online_charge_sync_booking';  -- f98cc831211d6d5aa559900d3b82bccc
   SELECT proname, prosecdef, proconfig FROM pg_proc
    WHERE proname IN ('online_charge_guard','online_charge_sync_booking');        -- prosecdef f, {search_path=pg_catalog, public}
   SELECT tgname FROM pg_trigger WHERE tgrelid = '"OnlineCharge"'::regclass AND NOT tgisinternal;
     -- OnlineCharge_guard, OnlineCharge_no_truncate, OnlineCharge_sync_booking
   SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
    WHERE relname IN ('BookingPaymentPolicy','MpAccount','MpCredential','OnlineCharge');   -- 4 filas t, t
   SELECT tablename, policyname, cmd FROM pg_policies
    WHERE tablename IN ('BookingPaymentPolicy','MpAccount','MpCredential','OnlineCharge') ORDER BY 1;
     -- BookingPaymentPolicy_tenant_isolation ALL, MpAccount_tenant_read SELECT, OnlineCharge_tenant_isolation ALL;
     -- NINGUNA en MpCredential (3 filas)
   SELECT indexname FROM pg_indexes WHERE indexname IN ('MpAccount_tenant_practitioner_live_key','MpAccount_tenant_clinic_live_key',
     'MpCredential_purgeAfter_idx','OnlineCharge_bookingId_turnero_key','OnlineCharge_bookingId_live_link_key',
     'OnlineCharge_tenantId_approvedAt_paid_idx') AND indexdef LIKE '%WHERE%';      -- 6 (parciales: drift aceptado, no se borran)
   SELECT count(*) FROM pg_constraint WHERE contype = 'f' AND conname IN ('MpAccount_practitioner_tenant_fkey',
     'MpCredential_account_tenant_fkey','OnlineCharge_account_tenant_fkey','OnlineCharge_practitioner_tenant_fkey',
     'OnlineCharge_patient_tenant_fkey','OnlineCharge_booking_tenant_patient_fkey');   -- 6 (FKs compuestas)
   SELECT count(*) FROM pg_constraint WHERE contype = 'c' AND convalidated AND conrelid IN
     ('"BookingPaymentPolicy"'::regclass,'"MpAccount"'::regclass,'"MpCredential"'::regclass,'"OnlineCharge"'::regclass);  -- 24
   SELECT conname FROM pg_constraint WHERE conname = 'Booking_onlineDepositCents_check';   -- 1 fila
   SELECT column_default, is_nullable FROM information_schema.columns
    WHERE table_name = 'Booking' AND column_name = 'onlineDepositCents';           -- 0, NO
   SELECT atthasmissing FROM pg_attribute WHERE attrelid = '"Booking"'::regclass AND attname = 'onlineDepositCents';  -- t
   SELECT relfilenode FROM pg_class WHERE relname = 'Booking';                     -- = el del precheck (sin reescritura)
   SELECT count(*) FROM "Booking";                                                 -- = el del precheck
   SELECT has_table_privilege('kinesoft_app', '"OnlineCharge"', 'SELECT,INSERT,UPDATE');   -- t (DEFAULT PRIVILEGES)
   SELECT checksum FROM _prisma_migrations WHERE migration_name = '20261022120000_turnero_cobros_mp';  -- el sha256 de arriba
   ```
6. Push/deploy de T5 (después de M18), con `MP_CONNECT_MODE=off`.
7. Después, la consola de MP, el sandbox S1-S11 por túnel (`scripts/diagnose-mp-connect.ts`, lo corrés vos) y el paso a
   `live` con un pago real de $ 1 y su reintegro: [EXTERNAL-CONFIG §0.12](EXTERNAL-CONFIG.md).
8. **Rollback.** Del código: revertir el deploy sin tocar M18 (tablas sin lector y columna en 0 son inocuas). Con cobros
   ya registrados, **no** se borra nada: `OnlineCharge` no se puede vaciar ni como owner (trigger, AUDIT §5.62). Si el
   trigger de la seña rompiera la agenda, la palanca de emergencia es `DROP TRIGGER "OnlineCharge_sync_booking" ON
   "OnlineCharge"` (decide Martin; la seña deja de reflejarse hasta recrearlo con el cuerpo literal de M18). Sacar M18 =
   migración nueva con DROP, y se pierden cuentas, credenciales y cobros (backup del paso 2).

**M17 en prod (MIG, T7 · TV de la sala).** ⚠️ **Migración nueva** (`20261023120000_reception_displays`, commit
`b019d7c`, sin push). sha256 de `migration.sql` = `af7426dc3334f6aaa2fb1a9529d4acefc2e27b57f586212f2fffadd52748f430`.
Aditiva, una tx, `lock_timeout` 5 s, sin backfill, **no toca tablas existentes** (solo crea; las FKs toman un lock corto
SHARE ROW EXCLUSIVE en `Tenant` y `Location`). Va **después de M18** y **antes** del push. ADR-028.
Objetos: 5 enums (`DisplayNameMode`, `DisplayTheme`, `DisplayMediaKind`, `DisplayMediaLayout`, `DisplayMediaDuringCall`);
tabla `ReceptionDisplay` (RLS normal: ENABLE + FORCE + `ReceptionDisplay_tenant_isolation`; el dispositivo escribe por
`prismaService` con `id` + `tenantId` a mano), 5 CHECK (`_name`, `_media`, `_pairing`, `_device`, `_revoked`), 3 FKs
(`_tenantId_fkey`, `_locationId_fkey` y la compuesta `_location_tenant_fkey` → `Location(id, tenantId)`), 2 índices y 2
**parciales** (`ReceptionDisplay_pairingCodeHash_key`, `ReceptionDisplay_tenant_name_live_key`). Sin GRANT (DEFAULT
PRIVILEGES). Drift aceptado: parciales, FK compuesta, CHECKs y policy (no se borran si `migrate diff` lo propone).
1. Precheck de solo lectura (lo corre el `--pre`: `pre.M17.absent`):
   ```sql
   SELECT to_regclass('public."ReceptionDisplay"');                                    -- NULL
   SELECT typname FROM pg_type WHERE typname IN ('DisplayNameMode','DisplayTheme','DisplayMediaKind',
     'DisplayMediaLayout','DisplayMediaDuringCall');                                   -- 0 filas
   SELECT count(*) FROM pg_indexes WHERE indexname = 'Location_id_tenantId_key';        -- 1 (destino de la FK compuesta, M4)
   ```
2. Backup (`npm run db:prod:backup`) y `npm run db:prod:deploy` (va en la misma corrida que las otras 5).
3. Postcheck (`--post`: `post.M17.*`):
   ```sql
   SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'ReceptionDisplay';     -- t, t
   SELECT policyname, cmd FROM pg_policies WHERE tablename = 'ReceptionDisplay';  -- ReceptionDisplay_tenant_isolation ALL
   SELECT indexname FROM pg_indexes WHERE tablename = 'ReceptionDisplay' AND indexdef LIKE '%WHERE%';  -- 2
   SELECT contype, count(*) FROM pg_constraint WHERE conrelid = '"ReceptionDisplay"'::regclass
     AND contype IN ('c','f') GROUP BY 1;                                              -- c 5, f 3
   SELECT checksum FROM _prisma_migrations WHERE migration_name = '20261023120000_reception_displays';  -- el sha256 de arriba
   ```
4. Rollback: revertir el código sin tocar M17 (tabla sin lector, inocua). Sacarla = migración nueva con DROP (se pierden
   las pantallas vinculadas: se re-vinculan con un código nuevo).

**M15 en prod (MIG, T6 · WhatsApp).** ⚠️ **Migración nueva** (`20261024120000_whatsapp_messaging`, commit `b019d7c`, sin
push). sha256 de `migration.sql` = `e8637727af84b64b38c303be5dc0d762006baa402fdcd989bace81674471cf0d`. Aditiva, sin
backfill (WA-D17), `lock_timeout` 5 s. Va **después de M17** y **antes** del push. ADR-029.
**Dos sentencias fuera de la tx:** `ALTER TYPE "NotificationKind" ADD VALUE IF NOT EXISTS 'BOOKING_PATIENT_REPLY'` y
`… 'WHATSAPP_ACCOUNT'` van antes del `BEGIN` (un valor de enum nuevo no se puede usar en la misma tx). Si la tx de abajo
falla, esos dos valores **quedan** (inocuos: nadie los escribe con `WHATSAPP_MODE=off`) y el reintento los saltea por el
`IF NOT EXISTS`. **Locks:** `Patient` y `Booking` van **al final** (columnas NULL sin DEFAULT = solo metadatos, pero
`ADD CONSTRAINT … CHECK` valida la tabla con ACCESS EXCLUSIVE hasta el COMMIT, y el índice parcial de `Patient` la
recorre): ventana tranquila.
Objetos: 10 enums `WhatsApp*` (`AccountStatus`, `SetupStep`, `TemplateKey`, `TemplateStatus`, `MessageKind`,
`MessageTrigger`, `MessageStatus`, `InboundKind`, `ConsentStatus`, `ConsentSource`); tablas `WhatsAppAccount`,
`WhatsAppTemplate`, `WhatsAppMessage`, `WhatsAppInbound` (**TENANT_READONLY**: `<T>_tenant_read` FOR SELECT, escritor
único por canal service) y `WhatsAppCredential` (**SERVICE_ONLY**: ENABLE + FORCE sin policy; token y PIN sellados con
`secret-box`, 1:1 con la cuenta por `WhatsAppCredential_accountId_key`); 5 **parciales** (`WhatsAppAccount_tenant_live_key`,
`_phone_live_key`, `_waba_live_key`, `WhatsAppMessage_due_idx`, `Patient_tenantId_waPhoneE164_idx`); FKs compuestas a
`WhatsAppAccount(id, tenantId)` y `Patient(id, tenantId)`; `Patient.waConsent/waConsentAt/waConsentSource/
waConsentByUserId/waConsentVersion/waPhoneE164` + CHECK `Patient_wa_consent_check`; `Booking.patientConfirmedAt/
patientCancelRequestedAt/patientReplyFor` + CHECK `Booking_patient_reply_check`. El `seriesCount` del CHECK de refs va con
`IS NOT NULL` explícito (hallazgo A de MIG: un CHECK NULL pasa). Drift aceptado: parciales, FKs compuestas, CHECKs,
policies.
1. Precheck de solo lectura (`--pre`: `pre.M15.absent`):
   ```sql
   SELECT to_regclass('public."WhatsAppAccount"'), to_regclass('public."WhatsAppCredential"'),
          to_regclass('public."WhatsAppTemplate"'), to_regclass('public."WhatsAppMessage"'),
          to_regclass('public."WhatsAppInbound"');                                     -- todos NULL
   SELECT typname FROM pg_type WHERE typname LIKE 'WhatsApp%';                          -- 0 filas
   SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'
     AND ((table_name = 'Patient' AND column_name IN ('waConsent','waConsentAt','waConsentSource','waConsentByUserId',
           'waConsentVersion','waPhoneE164'))
       OR (table_name = 'Booking' AND column_name IN ('patientConfirmedAt','patientCancelRequestedAt','patientReplyFor')));  -- 0
   SELECT count(*) FROM pg_indexes WHERE indexname = 'Patient_id_tenantId_key';         -- 1 (destino de la FK compuesta)
   SELECT count(*) FROM "Patient";                                                      -- anotarlo (el CHECK lo recorre)
   ```
   Y `pre.activity.locks` / `pre.activity.longTx` sin locks fuertes ni tx largas sobre `Patient`/`Booking`.
2. Backup y `npm run db:prod:deploy` (misma corrida).
3. Postcheck (`--post`: `post.M15.*`):
   ```sql
   SELECT enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
    WHERE t.typname = 'NotificationKind' AND enumlabel IN ('BOOKING_PATIENT_REPLY','WHATSAPP_ACCOUNT');   -- 2 filas
   SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname LIKE 'WhatsApp%' AND relkind = 'r';  -- 5 × t, t
   SELECT tablename, policyname, cmd FROM pg_policies WHERE tablename LIKE 'WhatsApp%' ORDER BY 1;
     -- 4 × <T>_tenant_read SELECT; NINGUNA en WhatsAppCredential
   SELECT indexname FROM pg_indexes WHERE indexname IN ('WhatsAppAccount_tenant_live_key','WhatsAppAccount_phone_live_key',
     'WhatsAppAccount_waba_live_key','WhatsAppMessage_due_idx','Patient_tenantId_waPhoneE164_idx')
     AND indexdef LIKE '%WHERE%';                                                      -- 5
   SELECT conname FROM pg_constraint WHERE conname IN ('Patient_wa_consent_check','Booking_patient_reply_check');  -- 2
   SELECT count(*) FROM "Patient";                                                      -- = el del precheck
   SELECT checksum FROM _prisma_migrations WHERE migration_name = '20261024120000_whatsapp_messaging';  -- el sha256 de arriba
   ```
4. El deploy sale con `WHATSAPP_MODE=off`: nadie escribe nada de WhatsApp ni se agrega ninguna query en los write paths
   de turnos. Activación: [EXTERNAL-CONFIG §0.13](EXTERNAL-CONFIG.md).
5. Rollback: revertir el código sin tocar M15 (tablas y columnas sin lector; los valores de enum nuevos no los escribe
   nadie con `off`). Un valor de enum **no se puede sacar** sin recrear el tipo: sacar M15 = migración nueva con DROP de
   tablas y columnas, los valores de `NotificationKind` quedan.

**M16 en prod (MIG, T6 · suscripción con Mercado Pago).** ⚠️ **Migración nueva** (`20261025120000_saas_mp_subscriptions`,
commit `b019d7c`, sin push). sha256 de `migration.sql` = `b235454f0ceceef95394d752f1fe879ec2ec0baf6b7f052ae3e253e47f207798`.
Aditiva, una tx, `lock_timeout` 5 s, **sin backfill**: el re-anclaje al día 4 lo hace `scripts/saas-reanchor.ts`
**después** del deploy ([PUSH-DIA.md](historico/PUSH-DIA.md) paso F1). Va **última** y **antes** del push. ADR-027.
Objetos: enums `SaasCollectionMethod` (AUTO_DEBIT/MP_CHECKOUT/TRANSFER) y `SaasAdjustmentKind`
(PRORATION/CREDIT/DEBIT/CARRYOVER); `SaasSubscription`: `anchorDay` **SET DEFAULT 4** y `autoDebitAllowed` **SET DEFAULT
true** (solo para filas nuevas), 19 columnas (`collectionMethod`, `billableFrom`, `cancel*`, `pendingPlan*`,
`customPricePlan`, `mpPending*`, `mpRetiredPreapprovalId`, `mpPreapprovalNextAt/SyncedAt`), 3 CHECK, único
`SaasSubscription_mpPendingPreapprovalId_key` y 2 parciales (`_pendingPlan_idx`, `_cancel_idx`); `SaasCharge`:
`baseAmountCents`, `adjustmentsCents` (NOT NULL DEFAULT 0), `mpCheckoutExpectedCents`, `mpCheckoutCreatedAt` + CHECKs
`_breakdown_check` y `_checkout_check`; `SaasPayment`: `mpPreapprovalId`, `splitFromId`, `mpPayload` + CHECK
`_mpPayload_check`, único `SaasPayment_id_tenantId_key`, FK compuesta `_splitFrom_tenant_fkey`; tabla `SaasAdjustment`
(**TENANT_READONLY**: `SaasAdjustment_tenant_read` FOR SELECT; 4 CHECK, parcial `SaasAdjustment_pending_idx`, FKs
compuestas a `SaasCharge(id, tenantId)` y a sí misma) con función `saas_adjustment_guard()` y triggers
`SaasAdjustment_guard` (UPDATE/DELETE) / `SaasAdjustment_no_truncate`: solo inserción salvo la imputación
`appliedChargeId` NULL → valor (BYPASSRLS no saltea triggers). md5 local de `saas_adjustment_guard` =
`fd8790f4959e9f56ea743dead6bb6d2b` (recalculado del cuerpo literal del SQL el 23-oct: coincide). **Única excepción a
«solo agrega»:** `SaasPayment_source_mp_check` se dropea y se recrea **estrictamente más laxo** (admite el hermano
partido de un pago de MP con `splitFromId`); el código viejo no escribe nada que el nuevo rechace. Los CHECK de
`breakdown`, `proration` y refs van con `IS NOT NULL` explícito (hallazgo A de MIG). Drift aceptado: parciales, FKs
compuestas, CHECKs, la función y los triggers.
**Locks:** `ALTER TABLE` sobre `SaasSubscription`, `SaasCharge` y `SaasPayment` (ACCESS EXCLUSIVE, tablas chicas; los
CHECK nuevos las recorren). No toca Booking/Patient/Tenant salvo la FK a Tenant de `SaasAdjustment` (lock corto).
1. Precheck de solo lectura (`--pre`: `pre.M16.*`; Anexo C del brief + handoff de MIG):
   ```sql
   SELECT to_regclass('public."SaasAdjustment"');                                      -- NULL
   SELECT typname FROM pg_type WHERE typname IN ('SaasCollectionMethod','SaasAdjustmentKind');   -- 0 filas
   SELECT proname FROM pg_proc WHERE proname = 'saas_adjustment_guard';                 -- 0 filas
   SELECT count(*) FROM pg_indexes WHERE indexname = 'SaasCharge_id_tenantId_key';      -- 1 (M8: destino de la FK compuesta)
   SELECT count(*) FROM "SaasCharge" WHERE "mpCheckoutPreferenceId" IS NOT NULL;        -- 0 (si no, SaasCharge_checkout_check falla)
   SELECT count(*) FROM "SaasPayment" WHERE source <> 'MANUAL';                         -- 0 esperado (WARN si no)
   SELECT "anchorDay", count(*) FROM "SaasSubscription" GROUP BY 1 ORDER BY 1;          -- informativo: lo re-ancla saas-reanchor
   SELECT count(*) FROM "SaasSubscription" WHERE "customPriceCents" IS NOT NULL;        -- WARN si > 0: quedan con customPricePlan
                                                                                        -- NULL = vale para cualquier plan (MPS-D14)
   ```
2. Backup y `npm run db:prod:deploy` (misma corrida; es la última de las 6).
3. Postcheck (`--post`: `post.M16.*` y `post.md5.saas_adjustment_guard`):
   ```sql
   SELECT md5(prosrc) FROM pg_proc WHERE proname = 'saas_adjustment_guard';             -- fd8790f4959e9f56ea743dead6bb6d2b
   SELECT tgname FROM pg_trigger WHERE tgrelid = '"SaasAdjustment"'::regclass AND NOT tgisinternal ORDER BY 1;
     -- SaasAdjustment_guard, SaasAdjustment_no_truncate
   SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'SaasAdjustment';       -- t, t
   SELECT policyname, cmd FROM pg_policies WHERE tablename = 'SaasAdjustment';          -- SaasAdjustment_tenant_read SELECT
   SELECT column_name, column_default FROM information_schema.columns
    WHERE table_name = 'SaasSubscription' AND column_name IN ('anchorDay','autoDebitAllowed');  -- 4, true
   SELECT indexname FROM pg_indexes WHERE indexname IN ('SaasSubscription_pendingPlan_idx','SaasSubscription_cancel_idx',
     'SaasAdjustment_pending_idx') AND indexdef LIKE '%WHERE%';                         -- 3
   SELECT conname FROM pg_constraint WHERE conname IN ('SaasSubscription_cancel_check','SaasSubscription_pendingPlan_check',
     'SaasSubscription_mpPending_check','SaasCharge_breakdown_check','SaasCharge_checkout_check',
     'SaasPayment_mpPayload_check','SaasPayment_source_mp_check');                     -- 7
   SELECT checksum FROM _prisma_migrations WHERE migration_name = '20261025120000_saas_mp_subscriptions';  -- el sha256 de arriba
   ```
4. Después del deploy del código: `saas-reanchor` dry-run → `--apply` → dry-run = todo «skip» ([historico/PUSH-DIA](historico/PUSH-DIA.md) F1), con
   `SAAS_BILLING_MODE` en `off` y fuera de las 08:00 AR (cron diario).
5. Rollback: revertir el código sin tocar M16 (columnas con default y tabla sin lector son inocuas; el CHECK de
   `source` nuevo es más laxo). `SaasAdjustment` no se puede vaciar ni como owner (trigger). Si el guard rompiera algo,
   la palanca es `DROP TRIGGER "SaasAdjustment_guard" ON "SaasAdjustment"` (decide Martin; se recrea con el cuerpo
   literal de M16 y el md5 vuelve a dar `fd8790f4…`). Sacar M16 = migración nueva con DROP (backup del paso 2).

**M19 en prod (TK-M, PV · tickets en /plataforma).** ⚠️ **Migración nueva** (`20261027120000_support_tickets`, tanda
PV, sin push). sha256 de `migration.sql` = `7ac440677f5f80098b6245f1de70b556cc7ea9d4aeeb923b2c6eb9825803f7a2`.
Aditiva, una tx, `lock_timeout` 5 s. Va **última** (después de M16, por timestamp) y **antes** del deploy: el código
viejo no lee nada nuevo, y si inserta un hilo sin `source` entre M19 y el deploy, el CHECK lo tolera (NULL se lee como
TENANT_SUPPORT / LANDING en `ticketSourceOf`). Decisión de Martin: todos los contactos de formularios y consultas a
soporte entran como tickets en /plataforma.
Objetos: enum `SupportTicketSource` (LANDING, PRICING, PLAN_LIBRE, SIGNUP_ASSISTED, ONBOARDING, TENANT_SUPPORT,
PLAN_CHANGE, TENANT_SUSPENDED, ACCOUNT_DISABLED, PRIVACY); `SupportThread`: `source`, `platformTakenAt`,
`platformTakenById` (NULL, sin DEFAULT, `platformTakenById` sin FK) + backfill `source` (TENANT → TENANT_SUPPORT, LEAD →
LANDING) + CHECKs `SupportThread_source_check` y `SupportThread_taken_check`; tabla `SupportTicketNote` (FK
`SupportTicketNote_threadId_fkey` RESTRICT, CHECK `SupportTicketNote_body_check` 1..2000, índice
`SupportTicketNote_threadId_createdAt_idx`, RLS ENABLE + FORCE **sin policies** = SERVICE_ONLY). Sin `ALTER TYPE`: «En
curso» = OPEN + `platformTakenAt`. Sin GRANT: DEFAULT PRIVILEGES. Drift aceptado: CHECKs y ENABLE/FORCE.
**Locks:** `ALTER TABLE "SupportThread"` (ACCESS EXCLUSIVE; tabla chica, los 2 CHECK la recorren y el UPDATE la reescribe
una vez). No toca Booking/Patient/Tenant. Aplicada en prod con el reset (29/30-oct): `prod-precheck` la exige
presente en el `--pre` (`pre.state.M19` / `pre.M19.present`) y la re-verifica en el `--post` (`post.M19.*`).
1. Precheck de solo lectura:
   ```sql
   SELECT kind, count(*) FROM "SupportThread" GROUP BY 1;                               -- informativo: filas a backfillear
   SELECT 1 FROM pg_type WHERE typname = 'SupportTicketSource';                         -- 0 filas
   SELECT to_regclass('public."SupportTicketNote"');                                    -- NULL
   ```
2. Backup y `npm run db:prod:deploy` (misma corrida que M12-M16; es la última de las 7).
3. Postcheck de solo lectura:
   ```sql
   SELECT count(*) FROM "SupportThread" WHERE source IS NULL;                           -- 0
   SELECT kind, source, count(*) FROM "SupportThread" GROUP BY 1, 2 ORDER BY 1, 2;      -- TENANT/TENANT_SUPPORT y LEAD/LANDING
   SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'SupportTicketNote';    -- t, t
   SELECT count(*) FROM pg_policies WHERE tablename = 'SupportTicketNote';             -- 0
   SELECT conname FROM pg_constraint WHERE conname IN ('SupportThread_source_check','SupportThread_taken_check',
     'SupportTicketNote_body_check','SupportTicketNote_threadId_fkey');                -- 4
   SELECT indexname FROM pg_indexes WHERE indexname = 'SupportTicketNote_threadId_createdAt_idx';  -- 1
   SELECT checksum FROM _prisma_migrations WHERE migration_name = '20261027120000_support_tickets';  -- el sha256 de arriba
   ```
4. Rollback: revertir el código sin tocar M19 (columnas NULL y tabla sin lector son inocuas; `SupportThreadStatus` no
   cambió, así que el código viejo lee todos los hilos). Sacar M19 = migración nueva con DROP de la tabla, los CHECKs, las
   columnas y el tipo (backup del paso 2).

**M20 en prod (CF-M, CF · reglas de agenda del feedback del cliente, §28).** ⚠️ **Migración nueva**
(`20261030120000_cf_agenda_rules`, tanda CF, ola CF-0, sola). sha256 de `migration.sql` =
`e5d84eec9eba6f11ed6181fc0e18e34b5d220a637808906d445381207ea5b032`. Aditiva, una tx, `lock_timeout` 5 s, **sin
backfill**. Va **antes** del push: el código viejo no lee ninguna columna nueva y su INSERT de `Practitioner` toma el
DEFAULT (probado en `[CF-M1]`). Es la primera migración con **un cliente vivo**: no hay reset posible, el backup del
paso 2 es la única vuelta atrás de datos.
Objetos: `Tenant` + `agendaSlotStepMin`, `publicSlotStepMin`, `publicMinLeadMinutes`; `Practitioner` +
`allowParallelServices` (BOOLEAN NOT NULL DEFAULT false), `agendaSlotStepMin`, `publicSlotStepMin` (los INTEGER, NULL
sin DEFAULT = hereda: profesional → consultorio → 15 en el staff / automático en el turnero; anticipación NULL = 60).
5 CHECK: `Tenant_agendaSlotStepMin_check`, `Tenant_publicSlotStepMin_check`, `Practitioner_agendaSlotStepMin_check`,
`Practitioner_publicSlotStepMin_check` (NULL o 15/30/45/60) y `Tenant_publicMinLeadMinutes_check` (NULL o 0..80 640 =
8 semanas). Sin tablas, sin índices, sin GRANT, sin tocar Booking. Drift aceptado: los CHECK (si `migrate dev` los
propone borrar, no se acepta). `agendaSlotStepMin` **no** es `agendaSlotMinutes` (alto de fila de la grilla).
**Locks:** ACCESS EXCLUSIVE breve sobre `Tenant` y `Practitioner` (el DEFAULT constante es solo catálogo en PG ≥ 11;
los CHECK recorren dos tablas chicas). Las dos se leen en cada request de agenda: con una tx larga encima, el
`lock_timeout` corta en 5 s con P3009 → `migrate resolve --rolled-back 20261030120000_cf_agenda_rules` y reintentar
(§2.4). Mejor fuera del horario de atención del cliente.
**Qué cambia para el cliente (CF-D1, decisión 1 de Martin):** el interruptor «Atiende servicios distintos a la vez»
nace **apagado para todos**. Con el código de CF, un turno de OTRO servicio del mismo profesional que se pisa con uno
existente avisa en la agenda (se puede forzar como sobreturno) y en el turnero no se ofrece. Los turnos ya cargados no
se tocan. El mismo servicio sigue hasta su cupo.
**Orden, sin saltear:** aviso al cliente → `db:prod:precheck -- --pre` (guardar el WARN `pre.M20.crossService`) →
`db:prod:backup` → `db:prod:deploy` → `db:prod:precheck -- --post` → push → prender el interruptor a quien listó el
WARN. Con `KINESOFT_CONFIRM_PROD=<ref>` delante de los dos precheck y el `pg_dump` ≥ server en el PATH.
0. **Aviso al cliente** (antes del push), por ejemplo: «Desde hoy la agenda no deja dar, sin avisarte, dos turnos de
   servicios distintos del mismo profesional a la misma hora (en el turnero online directamente no aparecen). Si
   atendés así a propósito, avisanos y te prendemos “Atiende servicios distintos a la vez”.»
1. **Precheck** (`--pre`, solo lectura). Esperado: `pre.migrations.pending` PASS «1 pendientes: M20»; `pre.state.M12`
   … `pre.state.M19` y `pre.Mxx.present` PASS (si alguna da FAIL, frená: prod no es lo que creemos);
   `pre.state.M20` PASS «pendiente»; `pre.M20.absent` PASS; `pre.activity.*` PASS; `pre.M20.crossService` PASS
   («nadie») o **WARN con la lista `slug:practitionerId pares desde`: guardala**, es a quién prenderle el interruptor
   en el paso 5. A mano, lo mismo:
   ```sql
   SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'
     AND table_name IN ('Tenant','Practitioner')
     AND column_name IN ('agendaSlotStepMin','publicSlotStepMin','publicMinLeadMinutes','allowParallelServices');  -- 0 filas
   -- pre.M20.crossService: profesionales con turnos vivos de servicios distintos que se pisan (informativo)
   WITH b AS (SELECT "id","tenantId","practitionerId","serviceId","patientId","scheduledFor",
     "scheduledFor" + make_interval(mins => "durationMin") AS "endsAt" FROM "Booking"
     WHERE "status" <> 'CANCELLED' AND "scheduledFor" >= now() - interval '7 days')
   SELECT t."slug", b1."practitionerId", count(*) AS pares, min(b1."scheduledFor") AS primero
   FROM b b1 JOIN b b2 ON b2."tenantId"=b1."tenantId" AND b2."practitionerId"=b1."practitionerId"
    AND b2."serviceId"<>b1."serviceId" AND b2."id">b1."id" AND b2."scheduledFor"<b1."endsAt" AND b1."scheduledFor"<b2."endsAt"
    AND (b1."patientId" IS NULL OR b2."patientId" IS NULL OR b1."patientId"<>b2."patientId")
   JOIN "Tenant" t ON t."id"=b1."tenantId" GROUP BY 1,2 ORDER BY pares DESC;
   ```
2. **Backup:** `npm run db:prod:backup` (con el `pg_dump` ≥ server en el PATH).
3. **Deploy de la migración:** `npm run db:prod:deploy` → `npm run db:prod:status` = «Database schema is up to date!»
   (48).
4. **Postcheck** (`--post`): PASS en `post.migrate.status`, `post.migrate.checksums` (M12..M20), `post.M20.objects`,
   `post.M20.columns`, `post.M20.checks` y `post.M20.parallel` («0 de N profesionales»). A mano:
   ```sql
   SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name IN ('Tenant','Practitioner')
      AND column_name IN ('agendaSlotStepMin','publicSlotStepMin','publicMinLeadMinutes','allowParallelServices');
   -- 6 filas: allowParallelServices boolean NO false; las otras 5 integer YES (sin default)
   SELECT conname, convalidated FROM pg_constraint WHERE conname IN ('Tenant_agendaSlotStepMin_check',
     'Tenant_publicSlotStepMin_check','Tenant_publicMinLeadMinutes_check','Practitioner_agendaSlotStepMin_check',
     'Practitioner_publicSlotStepMin_check');                                           -- 5 filas, todas t
   SELECT checksum FROM _prisma_migrations WHERE migration_name = '20261030120000_cf_agenda_rules';  -- el sha256 de arriba
   ```
5. **Push** (Martin). Después del deploy del código, a cada profesional que listó el WARN del paso 1 (y que trabaje
   así), prenderle el interruptor desde la app (o que lo haga el Titular; pide `schedule.configure` y el setter audita
   `practitioner.agenda_rules`). **No por SQL.** Ruta exacta: **Configuración → Profesionales → (tarjeta del
   profesional) → pestaña Horarios → recuadro «Reglas de la agenda de <nombre>» → «Atiende servicios distintos a la vez»
   → Guardar reglas** (`components/configuracion/panels/practitioners/agenda-rules-editor.tsx:127,209`). Los pasos y la
   anticipación del consultorio: **Configuración → General → Reglas de la agenda** (`general-panel.tsx:687`; solo
   Titular/Admin). Después, el QA «CF» de [QA.md](QA.md).
6. Rollback: revertir el código sin tocar M20 (columnas NULL / DEFAULT false sin lector son inocuas: el código viejo
   ignora la regla). Sacar M20 = migración nueva con DROP de los CHECK y las columnas (backup del paso 2).

**M21 en prod (MIG, CF2 · profesional y caja, §29.4).** ⚠️ **Migración nueva**
(`20261102120000_cf2_profesional_caja`, tanda CF2, ola W0, sola). sha256 de `migration.sql` =
`48aee329bf97404613044f0ce239e1186ca88f21eae16943448091c8130e588b`. Aditiva, una tx, `lock_timeout` 5 s, sin backfill.
Va **antes** del push: el código viejo no lee nada nuevo y su INSERT de `Practitioner` toma los DEFAULT (probado en
`[CF2-MIG2]`). **Si M20 todavía no está en prod, va antes** con su propio paso 0 (aviso al cliente) y su WARN
`pre.M20.crossService`: el mismo `db:prod:deploy` aplica M20 → M21 en orden; el precheck de abajo cubre las dos.
Objetos:
- `Practitioner` + 7 columnas: `publicMinLeadMinutes` (anticipación del turnero del profesional, NULL = hereda:
  servicio > profesional > consultorio > 60), `contactWhatsapp`, `showContactInLeadWindow`, `contactConsentAt`,
  `contactConsentVersion` (contacto dentro de la anticipación, opt-in con consentimiento, Ley 25.326),
  `notifyBookingEmail`, `notifyBookingPush` (avisos de turno online, nacen apagados). 4 CHECK:
  `Practitioner_{publicMinLeadMinutes,contactWhatsapp,contactConsentVersion,leadContact}_check`.
- `PushSubscription` (dispositivos de push web por USUARIO, sin `tenantId`): SERVICE_ONLY (ENABLE + FORCE, cero
  policies: `kinesoft_app` no ve nada), FK a `UserProfile` ON DELETE CASCADE, `endpoint` único, 4 CHECK
  (`PushSubscription_{endpoint,keys,label,failureCount}_check`).
- `PractitionerRevenueShare` (reparto de % con vigencia por instante): RLS de tenant
  (`PractitionerRevenueShare_tenant_isolation`), FKs compuestas `PractitionerRevenueShare_{giver,receiver}_tenant_fkey`
  → `Practitioner(id, tenantId)` RESTRICT y `PractitionerRevenueShare_tenantId_fkey` RESTRICT, 4 CHECK
  (`_{bps,sources,not_self,period}_check`), único parcial `PractitionerRevenueShare_giver_open_key` (una vigente por
  profesional que destina), índices `_tenantId_giver_from_idx` y `_tenantId_receiver_idx`, y el trigger
  `PractitionerRevenueShare_guard` (función `practitioner_revenue_share_guard()`, md5
  `dceb9da5179967d39f6b6b0132e96f7a`): solo deja cerrar una vigente; cambiar otra cosa o reabrir rebota con 23514.
- `Booking` + 2 índices **parciales**: `Booking_tenantId_copagoPaidAt_idx` y `Booking_tenantId_insurerPaidAt_idx` (la
  caja barre por fecha de cobro).
Drift aceptado: CHECKs, los 3 parciales, el trigger y ENABLE/FORCE (si `migrate dev` los propone borrar, no se acepta).
**Locks:** ACCESS EXCLUSIVE breve sobre `Practitioner` (ALTER TABLE, DEFAULT constante = solo catálogo) y **SHARE sobre
`Booking`** mientras se construyen los 2 índices (sin CONCURRENTLY: van en la tx de la migración). SHARE espera a toda
tx abierta que haya escrito en Booking y frena las escrituras de turnos mientras dura (con miles de filas, ms). Con una
tx de más de 5 s encima, el `lock_timeout` corta con P3009 → `migrate resolve --rolled-back
20261102120000_cf2_profesional_caja` y reintentar (§2.4). **En horario tranquilo** (sin atención del cliente).
**Orden, sin saltear:** `db:prod:precheck -- --pre` → `db:prod:backup` → `db:prod:deploy` → `db:prod:precheck --
--post` → push. Con `KINESOFT_CONFIRM_PROD=<ref>` delante de los dos precheck y el `pg_dump` ≥ 17 en el PATH
(`export PATH="/opt/homebrew/opt/postgresql@17/bin:$PATH"`).
1. **Precheck** (`--pre`, solo lectura). Esperado: `pre.migrations.pending` PASS «2 pendientes: M20 → M21» (o «1
   pendientes: M21» si M20 ya está); `pre.state.M12` … `pre.state.M19` y `pre.Mxx.present` PASS; `pre.state.M21` PASS
   «pendiente»; `pre.M21.absent` PASS; `pre.M21.bookingTx` PASS «ninguna» (si da **WARN**, esperá a que esas tx
   terminen y repetí: el deploy caería por `lock_timeout`); `pre.M21.bookingCount` PASS con el conteo (WARN si pasa
   de 200 000 turnos: el índice tarda segundos); `pre.activity.*` PASS; `pre.repo.checksums` PASS. A mano, lo mismo:
   ```sql
   SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'
     AND ((table_name = 'Practitioner' AND column_name IN ('publicMinLeadMinutes','contactWhatsapp',
          'showContactInLeadWindow','contactConsentAt','contactConsentVersion','notifyBookingEmail','notifyBookingPush'))
       OR table_name IN ('PushSubscription','PractitionerRevenueShare'));                         -- 0 filas
   SELECT indexname FROM pg_indexes WHERE indexname IN ('Booking_tenantId_copagoPaidAt_idx',
     'Booking_tenantId_insurerPaidAt_idx');                                                       -- 0 filas
   -- tx de más de 5 s con lock sobre Booking (tienen que ser 0 al deployar)
   SELECT l.pid, l.mode, l.granted, a.state, extract(epoch FROM now() - a.xact_start)::int AS seg
     FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
    WHERE l.relation = to_regclass('public."Booking"') AND a.xact_start IS NOT NULL
      AND now() - a.xact_start > interval '5 seconds';
   SELECT count(*) FROM "Booking";                                                               -- informativo
   ```
2. **Backup:** `npm run db:prod:backup` (con el `pg_dump` ≥ 17 en el PATH).
3. **Deploy de la migración:** `npm run db:prod:deploy` → `npm run db:prod:status` = «Database schema is up to date!»
   (49).
4. **Postcheck** (`--post`): PASS en `post.migrate.status`, `post.migrate.checksums` (M12..M21), `post.grants.app`
   (17 tablas), `post.M21.objects`, `post.M21.columns`, `post.M21.checks` (12), `post.M21.fks` (4),
   `post.M21.indexes` (3 parciales + `indisvalid` de los 7, incluidos los 2 de Booking), `post.M21.trigger` (+ md5),
   `post.M21.rls` y `post.M21.optIn` («mail 0, push 0, contacto 0»). A mano:
   ```sql
   SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'Practitioner' AND column_name IN ('publicMinLeadMinutes',
      'contactWhatsapp','showContactInLeadWindow','contactConsentAt','contactConsentVersion','notifyBookingEmail',
      'notifyBookingPush');
   -- 7 filas: los 3 boolean NO false; publicMinLeadMinutes integer, contactConsentAt timestamp, los 2 text: YES sin default
   SELECT conname, convalidated FROM pg_constraint WHERE conname LIKE 'PushSubscription\_%\_check'
      OR conname LIKE 'PractitionerRevenueShare\_%\_check' OR conname IN ('Practitioner_publicMinLeadMinutes_check',
      'Practitioner_contactWhatsapp_check','Practitioner_contactConsentVersion_check','Practitioner_leadContact_check');
   -- 12 filas, todas t
   SELECT c.relname, i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE c.relname IN ('Booking_tenantId_copagoPaidAt_idx','Booking_tenantId_insurerPaidAt_idx',
      'PractitionerRevenueShare_giver_open_key');                                                -- 3 filas, todas t
   SELECT relname, relrowsecurity, relforcerowsecurity,
          (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
     FROM pg_class c WHERE relname IN ('PushSubscription','PractitionerRevenueShare');
   -- PushSubscription t t 0 · PractitionerRevenueShare t t 1
   SELECT tgname FROM pg_trigger WHERE tgrelid = '"PractitionerRevenueShare"'::regclass AND NOT tgisinternal;
   -- PractitionerRevenueShare_guard
   SELECT checksum FROM _prisma_migrations WHERE migration_name = '20261102120000_cf2_profesional_caja';  -- el sha256 de arriba
   ```
5. **Push** (Martin). Las claves VAPID del push web van en Vercel antes ([EXTERNAL-CONFIG §0.17](EXTERNAL-CONFIG.md#push-cf2); sin ellas el push queda apagado y
   el resto anda). Después, QA «CF2» de [QA.md](QA.md).
6. Rollback: revertir el código sin tocar M21 (columnas con DEFAULT false / NULL, tablas sin lector e índices son
   inocuos para el código viejo). Sacar M21 = migración nueva con DROP del trigger y su función, las 2 tablas, los
   índices de Booking, los CHECK y las columnas (backup del paso 2).

**M22 en prod (MIG, CF3 · precio por profesional y sede digital, §30.3).** ⚠️ **Migración nueva**
(`20261104120000_cf3_precios_sede`, tanda CF3, ola W0, sola). sha256 de `migration.sql` =
`82ac0f6fdc7d8998264720f1b0347b4a69c77a5dcb4c995032f2bd557fb2c238`. Aditiva, una tx, `lock_timeout` 5 s, sin backfill,
**no toca Booking**. Va **antes** del push. **Si se aplica antes del código (o el push se demora días): no pasa nada.**
El código de prod no lee ni escribe ninguna columna nueva; sus INSERT de `Practitioner`, `PractitionerService` y
`Tenant` toman los DEFAULT (probado en `[CF3-MIG5]`, owner y `kinesoft_app`), y los defaults son la conducta de hoy:
precio heredado (NULL), precio visible (true), sin contacto para obra social (false), sede apagada (false).
Objetos:
- `PractitionerService.priceCents` INTEGER NULL (precio de ese profesional para ese servicio, en centavos; NULL =
  hereda, escalón nuevo de `lib/copago.ts`). CHECK `PractitionerService_priceCents_check` (NULL o 0..100 000 000).
- `Practitioner.showPublicPrice` BOOLEAN NOT NULL DEFAULT **true** y `Practitioner.showContactForInsured` BOOLEAN NOT
  NULL DEFAULT false. CHECK `Practitioner_insuredContact_check`: con el flag prendido exige `contactWhatsapp`,
  `contactConsentAt` y `contactConsentVersion` (los de M21; molde de `Practitioner_leadContact_check`).
- `Tenant.siteEnabled` BOOLEAN NOT NULL DEFAULT false, `Tenant.siteEnabledAt` TIMESTAMP(3) NULL y `Tenant.siteTagline`
  TEXT NULL. CHECK `Tenant_siteTagline_check` (NULL o `char_length` 1..120). La descripción larga reusa
  `publicDescription` (≤ 800, M11).
Drift aceptado: los 3 CHECK (si `migrate dev` los propone borrar, no se acepta).
**Locks:** ACCESS EXCLUSIVE breve sobre `PractitionerService`, `Practitioner` y `Tenant` (ADD COLUMN NULL o con DEFAULT
constante = solo catálogo, sin reescritura; los ADD CONSTRAINT CHECK validan con un barrido, con pocas filas ms). Las
tres se leen en cada request de agenda y turnero: una tx de más de 5 s encima hace caer el deploy por `lock_timeout`
(P3009 → `migrate resolve --rolled-back 20261104120000_cf3_precios_sede` y reintentar, §2.4).
**Orden, sin saltear:** `db:prod:precheck -- --pre` → `db:prod:backup` → `db:prod:deploy` → `db:prod:precheck --
--post` → push. Con `KINESOFT_CONFIRM_PROD=<ref>` delante de los dos precheck y el `pg_dump` ≥ 17 en el PATH
(`export PATH="/opt/homebrew/opt/postgresql@17/bin:$PATH"`).
1. **Precheck** (`--pre`, solo lectura). Esperado: `pre.migrations.pending` PASS «3 pendientes: M22 → M23 → M24» (M23
   y M24 van en el mismo deploy, ver «M23 en prod» y «M24 en prod»);
   `pre.state.M12` … `pre.state.M21` y `pre.Mxx.present` PASS (M20 y M21 ahora se exigen aplicadas); `pre.state.M22`,
   `pre.state.M23` y `pre.state.M24` PASS «pendiente»; `pre.M22.absent`, `pre.M23.absent` y `pre.M24.absent` PASS; **`pre.M22.reservedSlugs` PASS** (si da **FAIL**, ese consultorio o alias
   tiene un slug que el código de CF3 reserva —`caja`, `cobros`, `planes`, `sala`, `pagar`, `profesionales`,
   `consultorios`, `privacidad`, `terminos`, `contacto`, `mantenimiento`, `plataforma-mfa`, `icons`, `apple-icon`,
   `opengraph-image`, `icon`, `favicon`, `manifest`, `robots`, `sitemap`, `offline` y, desde CF3b, `sede`— y dejaría de
   andar: renombralo antes del push); `pre.activity.*` PASS; `pre.repo.checksums` PASS. A mano, lo mismo:
   ```sql
   SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'
     AND ((table_name = 'PractitionerService' AND column_name = 'priceCents')
       OR (table_name = 'Practitioner' AND column_name IN ('showPublicPrice','showContactForInsured'))
       OR (table_name = 'Tenant' AND column_name IN ('siteEnabled','siteEnabledAt','siteTagline')));   -- 0 filas
   SELECT 'Tenant' AS src, slug FROM "Tenant" WHERE lower(slug) = ANY(ARRAY['caja','cobros','planes','sala','pagar',
     'profesionales','consultorios','privacidad','terminos','contacto','mantenimiento','plataforma-mfa','icons',
     'apple-icon','opengraph-image','icon','favicon','manifest','robots','sitemap','offline','sede'])
   UNION ALL
   SELECT 'TenantSlugAlias', slug FROM "TenantSlugAlias" WHERE lower(slug) = ANY(ARRAY['caja','cobros','planes','sala',
     'pagar','profesionales','consultorios','privacidad','terminos','contacto','mantenimiento','plataforma-mfa','icons',
     'apple-icon','opengraph-image','icon','favicon','manifest','robots','sitemap','offline','sede']);   -- 0 filas
   ```
2. **Backup:** `npm run db:prod:backup` (con el `pg_dump` ≥ 17 en el PATH).
3. **Deploy de las migraciones:** `npm run db:prod:deploy` (aplica M22, M23 y M24, en ese orden) →
   `npm run db:prod:status` = «Database schema is up to date!» (52).
4. **Postcheck** (`--post`): PASS en `post.migrate.status`, `post.migrate.checksums` (M12..M24), los `post.M23.*` de
   «M23 en prod», los `post.M24.*` de «M24 en prod», `post.M22.objects`,
   `post.M22.columns`, `post.M22.checks` (3) y `post.M22.optIn` («0 precios propios, 0 con precio oculto, 0 con
   contacto OS; 0 sedes encendidas»), más el resto de M12..M21 en verde. A mano:
   ```sql
   SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name IN ('priceCents','showPublicPrice','showContactForInsured',
      'siteEnabled','siteEnabledAt','siteTagline') AND table_name IN ('PractitionerService','Practitioner','Tenant');
   -- 6 filas: priceCents integer YES sin default; showPublicPrice boolean NO true; showContactForInsured y
   -- siteEnabled boolean NO false; siteEnabledAt timestamp YES; siteTagline text YES
   SELECT conname, convalidated FROM pg_constraint WHERE conname IN ('PractitionerService_priceCents_check',
     'Practitioner_insuredContact_check','Tenant_siteTagline_check');                              -- 3 filas, todas t
   SELECT checksum FROM _prisma_migrations WHERE migration_name = '20261104120000_cf3_precios_sede';  -- el sha256 de arriba
   ```
5. **Push** (Martin). Después: cada profesional de TMP carga su precio y sus servicios en «Mi agenda» (hasta entonces
   todo cobra igual que hoy), el Titular prende Configuración → «Sitio web» (y sube el isotipo como logo en General);
   Martin asigna la marca en Plataforma → TMP → Ciclo de vida → «TMP (de marca)» (CF3b; sin eso la sede y el turnero
   siguen en celeste). Después, QA «CF3» y «CF3b» de [QA.md](QA.md).
6. Rollback: revertir el código sin tocar M22 (columnas NULL o con DEFAULT = conducta de hoy; nadie las lee en el
   código viejo). Sacar M22 = migración nueva con DROP de los 3 CHECK y las 6 columnas (backup del paso 2; se pierden los
   precios por profesional y la configuración de la sede cargados desde el push).

**M23 en prod (MIG2, CF3b · co-titular y matrícula de la persona, decisión de Martin del 05-nov).** ⚠️ **Migración
nueva** (`20261105120000_cf3_co_titular`, sola). sha256 de `migration.sql` =
`35ddd0dc4e658a72bdf1a4f617f93f367e492edde6ce6067e9e765eb2c41efa6`. Aditiva, una tx, `lock_timeout` 5 s, sin backfill,
**no toca Booking**. **Va con M22 y M24 en el mismo `db:prod:deploy`** (los pasos 1-6 de «M22 en prod» son los de las
tres; acá, lo propio de M23). **Si se aplica antes del código: no pasa nada.** El código de prod no lee ni escribe ninguna columna
nueva; sus INSERT de `Membership` y `UserProfile` toman los defaults y sus UPDATE de `UserProfile` (login, nombre, 2FA)
no nombran las de matrícula, así que el trigger no se dispara (probado en `[CF3-MIG2-5]`, owner y `kinesoft_app`).
Objetos:
- `Membership.grantCoOwner` BOOLEAN NOT NULL DEFAULT false («Co-titular»: lo del Titular salvo el rol/permisos/cuenta del
  principal, transferir, dar o quitar co-titular y la suscripción al SaaS). CHECK `Membership_coOwner_role_check`: solo
  con `role = 'PRACTITIONER'`. Cambiarle el rol a un co-titular (incluida la transferencia: pasa a OWNER) exige
  `grantCoOwner = false` en la misma escritura; si no, 23514.
- `UserProfile.licenseKind` (MN | MP), `licenseNumber`, `licenseJurisdiction` (las 24 provincias, solo MP) TEXT NULL y
  `licenseUpdatedAt` TIMESTAMP(3) NULL: matrícula de la PERSONA como dato de seguridad (no se publica). CHECKs
  `UserProfile_licenseNumber_check` (1..30, letra o dígito al principio y al final; en el medio también espacio `.` `/`
  `-`), `UserProfile_licenseJurisdiction_check` (las 24) y `UserProfile_license_check` (los tres NULL, o MN + número sin
  provincia, o MP + número + provincia; con número exige fecha). La fecha la pone la base: función
  `user_profile_license_stamp()` (INVOKER, `search_path` fijo; md5 `112d2ddbe23470c7762896c6987f721f`) y trigger
  `UserProfile_license_stamp` BEFORE INSERT OR UPDATE OF las 4 columnas.
Drift aceptado: los 4 CHECK, la función y el trigger (si `migrate dev` los propone borrar, no se acepta).
**Locks:** ACCESS EXCLUSIVE breve sobre `Membership` y `UserProfile` (ADD COLUMN solo catálogo; los CHECK validan con un
barrido de pocas filas). Las dos se leen en **cada request** (la foto de acceso): una tx de más de 5 s encima hace caer el
deploy por `lock_timeout` (P3009 → `migrate resolve --rolled-back 20261105120000_cf3_co_titular` y reintentar, §2.4; M22
ya queda aplicada, el reintento aplica M23 y M24). `pre.activity.locks` ya mira las cinco tablas de M22, M23 y M24.
1. **Precheck** (el `--pre` de «M22 en prod»): además, `pre.state.M23` PASS «pendiente» y `pre.M23.absent` PASS. Sin
   precheck de datos: los CHECK son sobre columnas nuevas. A mano:
   ```sql
   SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'
     AND ((table_name = 'Membership' AND column_name = 'grantCoOwner')
       OR (table_name = 'UserProfile' AND column_name IN ('licenseKind','licenseNumber','licenseJurisdiction','licenseUpdatedAt')));
   -- 0 filas
   SELECT proname FROM pg_proc WHERE proname = 'user_profile_license_stamp';                          -- 0 filas
   ```
2. **Backup y deploy:** los de «M22 en prod» (un solo `db:prod:backup` y un solo `db:prod:deploy`).
3. **Postcheck** (`--post`): PASS en `post.M23.objects`, `post.M23.columns`, `post.M23.checks` (4), `post.M23.trigger`
   (trigger + md5 + INVOKER) y `post.M23.optIn` («0 co-titulares; … 0 con matrícula»). A mano:
   ```sql
   SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns
    WHERE table_schema = 'public' AND ((table_name = 'Membership' AND column_name = 'grantCoOwner')
      OR (table_name = 'UserProfile' AND column_name IN ('licenseKind','licenseNumber','licenseJurisdiction','licenseUpdatedAt')));
   -- 5 filas: grantCoOwner boolean NO false; las 3 de texto text YES; licenseUpdatedAt timestamp YES (sin default)
   SELECT conname, convalidated FROM pg_constraint WHERE conname IN ('Membership_coOwner_role_check',
     'UserProfile_licenseNumber_check','UserProfile_licenseJurisdiction_check','UserProfile_license_check');  -- 4 filas, t
   SELECT md5(prosrc) FROM pg_proc WHERE proname = 'user_profile_license_stamp';      -- 112d2ddbe23470c7762896c6987f721f
   SELECT tgname FROM pg_trigger WHERE tgrelid = '"UserProfile"'::regclass AND NOT tgisinternal;  -- UserProfile_license_stamp
   SELECT checksum FROM _prisma_migrations WHERE migration_name = '20261105120000_cf3_co_titular';  -- el sha256 de arriba
   ```
4. **Push** (Martin). Después: el Titular principal nombra co-titular desde Configuración → Usuarios (switch
   «Co-titular», pide 2FA) y cada persona carga su matrícula, si quiere, en «Mi agenda» → «Matrícula».
5. Rollback: revertir el código sin tocar M23 (columnas con DEFAULT false / NULL; nadie las lee en el código viejo y el
   trigger no se dispara). Sacar M23 = migración nueva con DROP del trigger, la función, los 4 CHECK y las 5 columnas
   (backup del paso 2; se pierden los co-titulares y las matrículas cargados desde el push).

**M24 en prod (MIG3, CF3b · foto de la persona, pedido de Martin del 05-nov).** ⚠️ **Migración nueva**
(`20261105130000_cf3_practitioner_photo`, sola). sha256 de `migration.sql` =
`cbb3d8383ff96e0d1afdf8c957aa3bded28fc8ba2cfb0d11f73b7fbb6ffd0e30`. Aditiva, una tx, `lock_timeout` 5 s, sin backfill, sin trigger,
**no toca Booking**. **Va con M22 y M23 en el mismo `db:prod:deploy`** (los pasos 1-6 de «M22 en prod» son los de las
tres; acá, lo propio de M24). **Si se aplica antes del código: no pasa nada.** El código de prod no lee ni escribe
ninguna columna nueva; sus INSERT de `UserProfile` y `Practitioner` toman los defaults y sus UPDATE (login con OAuth que
refresca `avatarUrl`, nombre, 2FA, Configuración) no las nombran (probado en `[CF3-MIG3-5]`, owner y `kinesoft_app`).
Objetos:
- `UserProfile.photoStorageKey` TEXT NULL y `UserProfile.photoUpdatedAt` TIMESTAMP(3) NULL: foto que sube la PERSONA
  (una para todos sus consultorios; no es `avatarUrl`, que viene de Google/Facebook y el login pisa). Objeto del bucket
  privado `practice-assets` (1 MB, png/jpeg; ya existe), por el canal service. CHECK `UserProfile_photoStorageKey_check`:
  la clave empieza con `users/<id de esa fila>/` (`starts_with`, no LIKE), mide ≤ 200 y sus segmentos son
  `[A-Za-z0-9._-]` sin «.» inicial (ni vacíos, ni `.`/`..`, ni barra final). Es lo que impide que una fila (UserProfile
  no tiene RLS) apunte a la firma o al logo de un consultorio, o a la foto de otro, y el turnero o la sede lo publiquen.
  CHECK `UserProfile_photo_check`: clave y fecha, las dos o ninguna.
- `Practitioner.showPhotoPublic` BOOLEAN NOT NULL DEFAULT false: por consultorio, si la foto sale en el turnero y la sede
  de ese consultorio (opt-in: imagen de una persona en una página pública). Sin CHECK contra la foto (otra tabla).
Drift aceptado: los 2 CHECK (si `migrate dev` los propone borrar, no se acepta).
**Locks:** ACCESS EXCLUSIVE breve sobre `UserProfile` y `Practitioner` (ADD COLUMN solo catálogo; los CHECK validan con un
barrido de pocas filas). Las dos se leen en **cada request**: una tx de más de 5 s encima hace caer el deploy por
`lock_timeout` (P3009 → `migrate resolve --rolled-back 20261105130000_cf3_practitioner_photo` y reintentar, §2.4; M22 y
M23 ya quedan aplicadas, el reintento aplica solo M24). `pre.activity.locks` ya mira las dos tablas.
1. **Precheck** (el `--pre` de «M22 en prod»): además, `pre.state.M24` PASS «pendiente» y `pre.M24.absent` PASS. Sin
   precheck de datos: los CHECK son sobre columnas nuevas. A mano:
   ```sql
   SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'
     AND ((table_name = 'UserProfile' AND column_name IN ('photoStorageKey','photoUpdatedAt'))
       OR (table_name = 'Practitioner' AND column_name = 'showPhotoPublic'));                       -- 0 filas
   SELECT conname FROM pg_constraint WHERE conname IN ('UserProfile_photoStorageKey_check','UserProfile_photo_check');
   -- 0 filas
   ```
2. **Backup y deploy:** los de «M22 en prod» (un solo `db:prod:backup` y un solo `db:prod:deploy`).
3. **Postcheck** (`--post`): PASS en `post.M24.objects`, `post.M24.columns`, `post.M24.checks` (los 2, por nombre **y**
   con la definición exacta del SQL) y `post.M24.optIn` («… 0 con foto; … 0 la publican»). ⚠️ `post.M24.checks` compara
   el texto de `pg_get_constraintdef` contra el que dio el Postgres 16 del Docker; prod es 17 y puede reescribir la
   expresión distinto. Un FAIL **solo** por «definición distinta» con los 2 CHECK presentes y `convalidated = t` es
   probablemente falso: pegá la salida de la query de abajo y se compara a ojo antes de seguir. A mano:
   ```sql
   SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns
    WHERE table_schema = 'public' AND ((table_name = 'UserProfile' AND column_name IN ('photoStorageKey','photoUpdatedAt'))
      OR (table_name = 'Practitioner' AND column_name = 'showPhotoPublic'));
   -- 3 filas: photoStorageKey text YES; photoUpdatedAt timestamp without time zone YES; showPhotoPublic boolean NO false
   SELECT conname, convalidated, pg_get_constraintdef(oid) FROM pg_constraint
    WHERE conname IN ('UserProfile_photoStorageKey_check','UserProfile_photo_check');                -- 2 filas, t
   SELECT checksum FROM _prisma_migrations WHERE migration_name = '20261105130000_cf3_practitioner_photo';  -- el sha256 de arriba
   ```
4. **Push** (Martin). Después: cada persona sube su foto en «Mi agenda» → «Tu foto» y, si quiere, prende «Mostrar mi
   foto en el turnero y en el sitio del consultorio» (por consultorio).
   Nada en Supabase: el bucket `practice-assets` ya existe y los objetos van bajo `users/<id>/`, fuera de las carpetas de
   los consultorios (`<tenantId>/…`).
5. Rollback: revertir el código sin tocar M24 (columnas NULL / DEFAULT false; nadie las lee en el código viejo). Sacar
   M24 = migración nueva con DROP de los 2 CHECK y las 3 columnas (backup del paso 2; se pierden las fotos cargadas y los
   opt-in desde el push; los objetos de `users/` en el bucket quedan huérfanos y se borran a mano).

**M25 en prod (MIG, CF4 · versión de servicios y avisos por persona, 09-nov).**

> En prod desde el 16-nov (push único M25…M33b).

⚠️ **Migración nueva**
(`20261109120000_cf4_version_servicios_avisos`, sola). sha256 de `migration.sql` =
`b1e8d1d3059ec89e75cc4cfe8a766bbea9d552b244aad3dfec01f924ef620fb2`. Aditiva, una tx, `lock_timeout` 5 s, sin backfill,
sin trigger, **no toca Booking**. **Va antes del push. Si se aplica antes del código: no pasa nada.** El código de prod no
lee ni escribe ninguna columna nueva; sus INSERT de `Service` toman el DEFAULT (probado en `[CF4-MIG1]` como
`kinesoft_app`) y nadie toca `notificationPrefs`. Objetos:
- `Service.updatedAt` TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP: versión para el lock optimista de
  `updateService` / `deleteService` y de los precios por profesional (hallazgos M2/M3 de CF4: dos personas editando el
  mismo servicio se pisaban). `now()` es STABLE, así que PG ≥ 11 lo guarda como «missing value» del catálogo: **no
  reescribe la tabla**; las filas existentes quedan con la hora del ALTER. En Prisma: `@default(now()) @updatedAt`.
- `UserPreferences.notificationPrefs` JSONB NULL: qué avisos al celular quiere cada persona (NULL = todos prendidos).
  CHECK `UserPreferences_notificationPrefs_object_check` (NULL u objeto JSON; mismo molde que `dashboardPrefs`). Desde
  Prisma se limpia con `Prisma.DbNull`: el `null` JSON lo rechaza el CHECK a propósito.
Drift aceptado: el CHECK (si `migrate dev` lo propone borrar, no se acepta).
**Locks:** ACCESS EXCLUSIVE breve sobre `Service` (cada carga de agenda y del turnero) y `UserPreferences` (cada carga del
layout). Una tx de más de 5 s encima (aunque sea un SELECT largo) hace caer el deploy por `lock_timeout` (P3009 →
`migrate resolve --rolled-back 20261109120000_cf4_version_servicios_avisos` y reintentar, §2.4). `pre.activity.locks`
mira las dos tablas.
**Orden, sin saltear:** `db:prod:precheck -- --pre` → `db:prod:backup` → `db:prod:deploy` → `db:prod:precheck --
--post` → push. Con `KINESOFT_CONFIRM_PROD=<ref>` delante de los dos precheck y el `pg_dump` ≥ 17 en el PATH
(`export PATH="/opt/homebrew/opt/postgresql@17/bin:$PATH"`).
1. **Precheck** (`--pre`, solo lectura). Esperado: `pre.migrations.pending` PASS «1 pendientes: M25» (o «2 pendientes:
   M25 → M26» si va en el mismo deploy que M26: ver «M26 en prod»);
   `pre.state.M12`..`pre.state.M24` y `pre.M12.present`..`pre.M24.present` PASS; `pre.state.M25` PASS «pendiente»;
   `pre.M25.absent` PASS; `pre.M25.lastMigration` PASS «última = 20261105130000_cf3_practitioner_photo»;
   `pre.activity.locks` PASS (si da FAIL, esperá a que termine esa tx y repetí); `pre.pgdump.version` PASS. Sin precheck
   de datos: el CHECK es sobre una columna nueva y el DEFAULT no toca filas. A mano (las mismas preguntas):
   ```sql
   SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'
     AND ((table_name = 'Service' AND column_name = 'updatedAt')
       OR (table_name = 'UserPreferences' AND column_name = 'notificationPrefs'));                 -- 0 filas
   SELECT conname FROM pg_constraint WHERE conname = 'UserPreferences_notificationPrefs_object_check'; -- 0 filas
   SELECT count(*) FROM "Service"; SELECT count(*) FROM "UserPreferences"; SHOW server_version;      -- PG 17
   SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
    ORDER BY finished_at DESC LIMIT 1;                         -- 20261105130000_cf3_practitioner_photo
   SELECT a.pid, l.mode, now() - a.query_start AS edad FROM pg_locks l JOIN pg_stat_activity a USING (pid)
    WHERE l.relation = to_regclass('public."Service"');        -- 0 filas (o solo AccessShareLock de segundos)
   ```
2. **Backup:** `npm run db:prod:backup`.
3. **Deploy de la migración:** `npm run db:prod:deploy` (aplica solo M25) → `npm run db:prod:status` → «Database schema
   is up to date!».
4. **Postcheck** (`--post`): PASS en `post.migrate.status`, `post.migrate.checksums` (M12..M25), `post.M25.objects`,
   `post.M25.columns` («… N servicios, 0 con updatedAt NULL») y `post.M25.checks` (por nombre **y** con la definición
   exacta). ⚠️ Como en M24: `post.M25.checks` compara el texto de `pg_get_constraintdef` contra el del Postgres 16 del
   Docker; un FAIL **solo** por «definición distinta» con el CHECK presente y `convalidated = t` es probablemente falso:
   pegá la salida de abajo y se compara a ojo. A mano:
   ```sql
   SELECT table_name, column_name, data_type, datetime_precision, is_nullable, column_default
     FROM information_schema.columns WHERE table_schema = 'public'
      AND ((table_name = 'Service' AND column_name = 'updatedAt')
        OR (table_name = 'UserPreferences' AND column_name = 'notificationPrefs'));
   -- 2 filas: updatedAt timestamp without time zone 3 NO CURRENT_TIMESTAMP; notificationPrefs jsonb YES (sin default)
   SELECT count(*) FROM "Service" WHERE "updatedAt" IS NULL;                                         -- 0
   SELECT conname, convalidated, pg_get_constraintdef(oid) FROM pg_constraint
    WHERE conname = 'UserPreferences_notificationPrefs_object_check';
   -- 1 fila, t, CHECK ((("notificationPrefs" IS NULL) OR (jsonb_typeof("notificationPrefs") = 'object'::text)))
   SELECT checksum FROM _prisma_migrations WHERE migration_name = '20261109120000_cf4_version_servicios_avisos'; -- el sha256 de arriba
   ```
5. **Push** (Martin). Nada en Supabase ni en Vercel por M25.
6. Rollback: revertir el código sin tocar M25 (el código viejo no lee ninguna de las dos columnas; los INSERT toman el
   DEFAULT). Sacar M25 = migración nueva con DROP del CHECK y de las 2 columnas (se pierden las preferencias de avisos
   cargadas desde el push; la versión de los servicios no tiene valor fuera del lock optimista).

**M26 en prod (MIG, CF5 · imputación de cobros online y `slot_blocked`, 10-nov).**

> En prod desde el 16-nov (push único M25…M33b).

⚠️ **Migración nueva**
(`20261110120000_cf5_cobros_imputacion`, sola en su ola). sha256 de `migration.sql` =
`2a797e448d1fb555cf0a6c7f8b9580c57d4a7574e5debfcd8f78c8a0016383fa`. Aditiva, una tx, `lock_timeout` 5 s, sin backfill, no
reescribe ninguna tabla. **Va antes del push. Si se aplica antes del código: no pasa nada.** El código de prod no lee ni
escribe las columnas nuevas; el guard nuevo es el de M18 literal + dos bloques que solo miran `imputedBookingId` (NULL en
todo lo que escribe el código viejo), y con `imputedBookingId` NULL el trigger de la seña da exactamente lo mismo que el de
M18 (probado en `[CF5-MIG3]`, owner y `kinesoft_app`). ⚠️ **Si M25 sigue pendiente** (CF4 sin push), va **antes** en el
mismo `db:prod:deploy`: el `--pre` lo acepta (`pre.migrations.pending` «2 pendientes: M25 → M26») y entonces hay que
seguir también los chequeos de «M25 en prod». Objetos:
- `OnlineCharge.imputedBookingId` TEXT, `imputedKind` "OnlineChargeKind", `imputedAt` TIMESTAMP(3), `imputedByUserId`
  TEXT (sin FK): turno al que se imputó un cobro PAID sin turno vivo, con qué efecto (FULL = cubre lo que faltaba,
  DEPOSIT = parcial, suma como seña), cuándo y quién. Se escriben **una vez** (como el comprobante).
- CHECK `OnlineCharge_imputation_check` (las 4 juntas o ninguna; solo PAID/REFUNDED; distinto de `bookingId`).
- `OnlineCharge_cancel_check` reemplazado: los 5 motivos de M18 + `slot_blocked` (superconjunto: ninguna fila lo viola).
- FK `OnlineCharge_imputedBookingId_fkey` (la modela Prisma) y compuesta `OnlineCharge_imputed_booking_tenant_patient_fkey`
  (imputedBookingId, tenantId, patientId) → Booking, RESTRICT: mismo consultorio y paciente garantizados por la base.
- Índice PARCIAL `OnlineCharge_imputedBookingId_idx` (WHERE NOT NULL).
- `online_charge_guard()` y `online_charge_sync_booking()` con CREATE OR REPLACE (md5 nuevos
  `75f2a64ac6a42cda92de5c9ddd71af9f` y `e9ef8ace78937504923b8414b19ee0cc`; los de M18 eran `202110977dac927eb5957aa67f3de345` y
  `f98cc831211d6d5aa559900d3b82bccc`) y el trigger `OnlineCharge_sync_booking` pasa a `AFTER UPDATE OF status, "imputedBookingId"`.
Drift aceptado: el parcial, el CHECK de imputación, la FK compuesta y el CHECK de anulación reemplazado (si `migrate dev`
los propone borrar, no se acepta).
**Locks:** ACCESS EXCLUSIVE breve sobre `OnlineCharge` (ALTER TABLE) y **SHARE ROW EXCLUSIVE sobre `Booking`** por las dos
FK hasta el COMMIT (validarlas sobre columnas recién creadas es instantáneo, pero frena las escrituras de turnos mientras
dura la tx). **Correrla sin turnero activo**, en un horario sin uso: una reserva online pagándose (pasarela de 15 min +
10 de margen) o cualquier tx de más de 5 s sobre esas dos tablas hace caer el deploy por `lock_timeout` (P3009 →
`migrate resolve --rolled-back 20261110120000_cf5_cobros_imputacion` y reintentar, §2.4). `pre.activity.locks` mira
`OnlineCharge` y `Booking`, y `pre.M26.liveHolds` avisa si hay reservas del turnero en la pasarela.
**Orden, sin saltear:** `db:prod:precheck -- --pre` → `db:prod:backup` → `db:prod:deploy` → `db:prod:precheck --
--post` → push. Con `KINESOFT_CONFIRM_PROD=<ref>` delante de los dos precheck y el `pg_dump` ≥ 17 en el PATH
(`export PATH="/opt/homebrew/opt/postgresql@17/bin:$PATH"`).
1. **Precheck** (`--pre`, solo lectura). Esperado: `pre.migrations.pending` PASS («1 pendientes: M26» o «2 pendientes:
   M25 → M26»); `pre.state.M12`..`pre.state.M24` y `pre.Mxx.present` PASS; `pre.state.M26` PASS «pendiente»;
   `pre.M26.absent` PASS; `pre.M26.lastMigration` PASS («última = 20261109120000_cf4_version_servicios_avisos», o la de
   M24 «(M25 y M26 van juntas, en ese orden)»); `pre.M26.md5` PASS (las 2 funciones son las de M18: nadie las parchó a
   mano); `pre.M26.cancelReasons` PASS (solo los 5 motivos de M18); `pre.M26.liveHolds` PASS (si da WARN, esperá a que
   esas reservas se paguen o venzan y repetí); `pre.activity.locks` PASS; `pre.pgdump.version` PASS. A mano (las mismas
   preguntas):
   ```sql
   SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'OnlineCharge' AND column_name LIKE 'imputed%';      -- 0 filas
   SELECT conname FROM pg_constraint WHERE conname IN ('OnlineCharge_imputation_check',
     'OnlineCharge_imputedBookingId_fkey', 'OnlineCharge_imputed_booking_tenant_patient_fkey');         -- 0 filas
   SELECT to_regclass('public."OnlineCharge_imputedBookingId_idx"');                                     -- NULL
   SELECT proname, md5(prosrc) FROM pg_proc WHERE proname IN ('online_charge_guard', 'online_charge_sync_booking');
   -- online_charge_guard 202110977dac927eb5957aa67f3de345 · online_charge_sync_booking f98cc831211d6d5aa559900d3b82bccc
   SELECT "cancelReason", count(*) FROM "OnlineCharge" WHERE "cancelReason" IS NOT NULL GROUP BY 1;
   -- solo manual / collected / preference_failed / account_disconnected / booking_cancelled
   SELECT count(*) FROM "Booking" WHERE status = 'PENDING' AND "idempotencyKey" LIKE 'pub:%'
      AND "createdAt" > (now() AT TIME ZONE 'UTC') - interval '25 minutes';                             -- 0
   SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
    ORDER BY finished_at DESC LIMIT 1;  -- 20261109120000_cf4_version_servicios_avisos (o …cf3_practitioner_photo si M25 va junto)
   ```
2. **Backup:** `npm run db:prod:backup`.
3. **Deploy de la migración:** `npm run db:prod:deploy` (aplica M26, o M25 + M26) → `npm run db:prod:status` →
   «Database schema is up to date!».
4. **Postcheck** (`--post`): PASS en `post.migrate.status`, `post.migrate.checksums` (M12..M26), `post.md5.online_charge_guard`
   y `post.md5.online_charge_sync_booking` (los md5 nuevos), `post.M18.checks` («25 CHECK validados»: los 24 de M18 + el de
   imputación), `post.M26.objects`, `post.M26.columns`, `post.M26.checks` y `post.M26.fks` (por nombre **y** con la
   definición exacta), `post.M26.index` (parcial y `indisvalid`), `post.M26.trigger` (definición + md5 + INVOKER) y
   `post.M26.imputed` («0 imputados · 0 anulados por horario bloqueado»). ⚠️ Como en M24/M25: las definiciones se
   comparan contra el texto del Postgres 16 del Docker; un FAIL **solo** por «definición distinta» con el objeto presente y
   validado es probablemente falso: pegá la salida de abajo y se compara a ojo. A mano:
   ```sql
   SELECT column_name, udt_name, is_nullable, column_default, datetime_precision FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'OnlineCharge' AND column_name LIKE 'imputed%' ORDER BY ordinal_position;
   -- 4 filas: imputedBookingId text YES · imputedKind OnlineChargeKind YES · imputedAt timestamp YES (3) · imputedByUserId text YES
   SELECT conname, convalidated, pg_get_constraintdef(oid) FROM pg_constraint
    WHERE conname IN ('OnlineCharge_imputation_check', 'OnlineCharge_cancel_check',
                      'OnlineCharge_imputedBookingId_fkey', 'OnlineCharge_imputed_booking_tenant_patient_fkey');
   -- 4 filas, t; el de anulación termina en …'booking_cancelled'::text, 'slot_blocked'::text])))), false))
   SELECT indexdef FROM pg_indexes WHERE indexname = 'OnlineCharge_imputedBookingId_idx';
   -- … USING btree ("imputedBookingId") WHERE ("imputedBookingId" IS NOT NULL)
   SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgname = 'OnlineCharge_sync_booking';
   -- … AFTER UPDATE OF status, "imputedBookingId" ON public."OnlineCharge" FOR EACH ROW EXECUTE FUNCTION online_charge_sync_booking()
   SELECT proname, md5(prosrc) FROM pg_proc WHERE proname IN ('online_charge_guard', 'online_charge_sync_booking');
   -- online_charge_guard 75f2a64ac6a42cda92de5c9ddd71af9f · online_charge_sync_booking e9ef8ace78937504923b8414b19ee0cc
   SELECT checksum FROM _prisma_migrations WHERE migration_name = '20261110120000_cf5_cobros_imputacion'; -- el sha256 de arriba
   ```
5. **Push** (Martin). Nada en Supabase ni en Vercel por M26 (el scope `write` de la app de MP para los reintegros es
   tarea aparte de CF5, EXTERNAL-CONFIG).
6. Rollback: revertir el código sin tocar M26 (el código viejo no lee las columnas nuevas, no escribe `slot_blocked` y el
   guard/trigger nuevos con `imputedBookingId` NULL se comportan como los de M18). Sacar M26 = migración nueva que
   re-crea las 2 funciones y el trigger de M18, el CHECK de anulación de M18 (antes: ningún cobro con `slot_blocked`) y
   DROP del parcial, las 2 FK, el CHECK de imputación y las 4 columnas. ⚠️ Con imputaciones hechas desde el push eso
   pierde a qué turno se imputó cada pago (y la seña volvería al turno de origen): backup del paso 2 y decidirlo con
   Martin; no se hace sin exportar antes `SELECT id, "imputedBookingId", "imputedKind" FROM "OnlineCharge" WHERE
   "imputedBookingId" IS NOT NULL`.

**M27 en prod (MIG, PP-W0a · portal del paciente, 11-nov).**

> En prod desde el 16-nov (push único M25…M33b).

⚠️ **Migración nueva**
(`20261111120000_pp_portal_paciente`, sola en su ola). sha256 de `migration.sql` =
`a2955502a41326a60c4becf2c15d5a51ff8a940657adde8d013ff7111ca27316`. Aditiva, una tx, `lock_timeout` 5 s, sin backfill, sin
enums, **no reescribe ninguna tabla** (verificado: relfilenode de `Booking`, `Patient` y `Tenant` igual antes y después
del `migrate deploy` local). **Va ANTES del push del código de PP. Si se aplica antes del código: no pasa nada.** El
código de prod no lee ni escribe nada de esto; sus INSERT/UPDATE de `Tenant`, `Patient` y `Booking` dejan las columnas
nuevas en NULL (probado en `[PP-MIG10]` como owner y como `kinesoft_app`). ⚠️ **Si M25 y/o M26 siguen pendientes**
(CF4 / CF5 sin push), van **antes** en el mismo `db:prod:deploy`: el `--pre` lo acepta (`pre.migrations.pending`
«3 pendientes: M25 → M26 → M27») y hay que seguir también los chequeos de «M25 en prod» y «M26 en prod». **M28**
(`pp_cobro_plan`, PP-W0b) va después, en el mismo push de PP y en el mismo `db:prod:deploy`: ver «M28 en prod». Objetos:
- **`PatientUserProfile`** (PK `userId` → UserProfile CASCADE): nombre, apellido, DNI, nacimiento (DATE), teléfono,
  datos de facturación (razón social, DNI de 7-8 o CUIT de 11, condición IVA) y versión + fecha de Términos.
  **SERVICE_ONLY**.
- **`PatientUserAddress`** (`userId` → UserProfile CASCADE): etiqueta, línea, unidad, ciudad, `provinceCode` (las 24),
  CP, notas, `isPrimary`, **`archivedAt`** (baja lógica, D-PP-20). Único PARCIAL `PatientUserAddress_primary_key`
  (`userId`) WHERE `isPrimary AND archivedAt IS NULL`. **SERVICE_ONLY**.
- **`PortalOtpChallenge`**: `emailKey` / `ipKey` (HMAC hex de 64), `issued`, `attempts` (0..10), `expiresAt` (≤ 15 min),
  `consumedAt`, `supersededAt`. **Nunca el código.** Índices `(emailKey, createdAt)`, `(ipKey, createdAt)` y el PARCIAL
  `PortalOtpChallenge_emailKey_live_idx` (`emailKey`, `createdAt` DESC) WHERE no consumido ni reemplazado (no único a
  propósito). **SERVICE_ONLY**.
- **`PatientExerciseShare`** (por tenant, policy `_tenant_isolation`): ficha, ejercicio, prescripción, `sharedBy*`,
  `revoked*`; FK compuesta `(patientId, tenantId)` → Patient CASCADE, `exerciseId` → Exercise **RESTRICT**; único
  PARCIAL `PatientExerciseShare_live_key` WHERE `revokedAt IS NULL`; trigger `PatientExerciseShare_guard` con
  `patient_exercise_share_guard()` (md5 `3ad298a29db9125dbc126a950df19d1e`, INVOKER, `search_path` fijo): ejercicio
  global o del consultorio, `kind = 'EXERCISE'`, no archivado; identidad inmutable; se revoca una vez (P0001).
  `revokedAt ≥ sharedAt` (CHECK).
- **`PortalLinkRequest`** (por tenant, policy `_tenant_isolation`; R1): ficha (FK compuesta CASCADE), cuenta (`userId` →
  UserProfile CASCADE), `bookingId` (rastro sin FK), `status` TEXT + CHECK `PENDING | LINKED | DISMISSED`, decisión;
  único PARCIAL `PortalLinkRequest_pending_key` (`tenantId`, `patientId`, `userId`) WHERE `status = 'PENDING'`;
  `decidedAt ≥ createdAt`.
- **D-PP-20 en la base:** `pp_no_hard_delete()` (md5 `cb3b6ac325a83c73be10b128643e9389`, INVOKER, `search_path` fijo) con
  trigger `BEFORE DELETE` `<Tabla>_no_hard_delete` en `PatientUserProfile`, `PatientUserAddress`, `PatientExerciseShare`
  y `PortalLinkRequest`: el DELETE directo da P0001 (mensaje sin PHI, solo la tabla); las cascadas de RI desde Patient,
  Tenant y UserProfile pasan (`pg_trigger_depth() > 1`). `PortalOtpChallenge` no lo lleva: se purga en el cron.
- `Tenant.portalCancelMinMinutes` / `portalRescheduleMinMinutes` INTEGER NULL (0..20160) y `patientDayReminderHour`
  SMALLINT NULL (6..11). **NULL = apagado** al deploy (E9/R10, G2).
- `Patient.selfCreatedAt` TIMESTAMP(3) NULL (sin backfill) + `addressLine` / `addressUnit` / `addressCity` /
  `addressProvinceCode` / `addressPostalCode` / `addressUpdatedAt` con CHECK `Patient_address_check` (todo NULL o
  completo, mismos rangos que el de la cuenta).
- `Booking.patientDayReminderSentAt` / `patientReminder24hSentAt` TIMESTAMP(3) NULL **sin DEFAULT ni CHECK** (solo
  catálogo en la tabla caliente).
Drift aceptado (si `migrate dev` / `migrate diff` los propone borrar, no se acepta): los 4 parciales, los 29 CHECK, las
2 funciones y sus 5 triggers, ENABLE/FORCE de las 5 tablas y las 2 policies. Las 2 FK compuestas están modeladas en Prisma
(`map:`). Verificado con `migrate diff --from-schema-datasource --to-schema-datamodel` en local: M27 no suma ninguna línea
al drift preexistente.
**Locks (todos hasta el COMMIT):** primero, en este orden, **ACCESS EXCLUSIVE** sobre `Tenant` → `Patient` → `Booking`
(ADD COLUMN, solo catálogo; los CHECK de Tenant/Patient validan columnas recién creadas, todas NULL): tomarlos al
principio evita el deadlock con una tx de la app que lea Tenant y escriba Patient/Booking, y bloquean también las
lecturas de esas 3 tablas mientras dura la tx (son milisegundos). Después, las FK de las tablas nuevas toman **SHARE ROW
EXCLUSIVE** sobre `UserProfile` y `Exercise` (además de Tenant y Patient, que ya están en ACCESS EXCLUSIVE): ese modo
choca con escrituras, no con lecturas, así que el login y el layout siguen leyendo `UserProfile`. Cualquier tx de más de
5 s sobre `Tenant`, `Patient` o `Booking` (aunque sea un SELECT) o que escriba `UserProfile`/`Exercise` hace caer el
deploy por `lock_timeout` (P3009 → `migrate resolve --rolled-back
20261111120000_pp_portal_paciente` y reintentar, §2.4). **Correrla en un horario sin uso.** `pre.activity.locks` mira
las 8 tablas.
**Orden, sin saltear:** `db:prod:precheck -- --pre` → `db:prod:backup` → `db:prod:deploy` → `db:prod:precheck --
--post` → push del código de PP (con `PORTAL_AUTH_MODE=link`, ventanas NULL y `planPaymentMode=PER_BOOKING`; plan §7).
Con `KINESOFT_CONFIRM_PROD=<ref>` delante de los dos precheck y el `pg_dump` ≥ 17 en el PATH
(`export PATH="/opt/homebrew/opt/postgresql@17/bin:$PATH"`).
1. **Precheck** (`--pre`, solo lectura). Esperado: `pre.migrations.pending` PASS («1 pendientes: M27», o «2: M26 → M27»,
   o «3: M25 → M26 → M27»); `pre.state.M12`..`pre.state.M24` y `pre.Mxx.present` PASS; `pre.state.M27` PASS
   «pendiente»; `pre.M27.absent` PASS; `pre.M27.lastMigration` PASS («última = 20261110120000_cf5_cobros_imputacion», o
   la anterior a la primera pendiente «(M25 → M26 → M27 van juntas, en ese orden)»); `pre.M27.targets` PASS (destino de
   las FK compuestas `Patient_id_tenantId_key`, `app_current_tenant_id()` y `ExerciseKind.EXERCISE`);
   `pre.activity.locks` PASS; `pre.pgdump.version` PASS. **Sin precheck de datos de los CHECK nuevos:** todos van sobre
   columnas nuevas (NULL al crearse) o tablas nuevas, así que ninguna fila existente puede violarlos. A mano (las mismas
   preguntas):
   ```sql
   SELECT to_regclass('public."PatientUserProfile"'), to_regclass('public."PatientUserAddress"'),
          to_regclass('public."PortalOtpChallenge"'), to_regclass('public."PatientExerciseShare"'),
          to_regclass('public."PortalLinkRequest"');                                                   -- 5 NULL
   SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'
      AND ((table_name = 'Tenant' AND column_name IN ('portalCancelMinMinutes','portalRescheduleMinMinutes','patientDayReminderHour'))
        OR (table_name = 'Patient' AND (column_name = 'selfCreatedAt' OR column_name LIKE 'address%'))
        OR (table_name = 'Booking' AND column_name IN ('patientDayReminderSentAt','patientReminder24hSentAt'))); -- 0 filas
   SELECT proname FROM pg_proc WHERE proname IN ('patient_exercise_share_guard', 'pp_no_hard_delete');  -- 0 filas
   SELECT i.indisunique FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE c.relname = 'Patient_id_tenantId_key';                                                        -- t
   SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
    ORDER BY finished_at DESC LIMIT 1;   -- 20261110120000_cf5_cobros_imputacion (o la anterior a la primera pendiente)
   SELECT a.pid, c.relname, l.mode, now() - a.xact_start AS edad FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
     JOIN pg_stat_activity a USING (pid)
    WHERE c.relname IN ('Tenant','Patient','Booking','UserProfile','Exercise') AND a.pid <> pg_backend_pid()
      AND now() - a.xact_start > interval '5 seconds';                                                  -- 0 filas
   ```
2. **Backup:** `npm run db:prod:backup`.
3. **Deploy de la migración:** `npm run db:prod:deploy` (aplica M27, o las pendientes en orden) → `npm run
   db:prod:status` → «Database schema is up to date!» (con M28 ya en el repo, M28 entra en el mismo deploy: ver su
   sección).
4. **Postcheck** (`--post`): PASS en `post.migrate.status`, `post.migrate.checksums` (M12..M27), `post.grants.app` (las
   5 tablas nuevas con SELECT para `kinesoft_app` / `kinesoft_service`), `post.M27.objects`, `post.M27.columns` («con
   valor: 0 consultorios, 0 fichas, 0 turnos»), `post.M27.checks` («29 CHECK validados · definiciones = las del SQL de
   M27»), `post.M27.fks` (8, exactas), `post.M27.indexes` («16 índices válidos; 4 parciales exactos, 3 únicos»),
   `post.M27.trigger` (definición + md5 + INVOKER), `post.M27.noHardDelete` («4 triggers BEFORE DELETE: … · md5 =
   cb3b6ac325a83c73be10b128643e9389»), `post.M27.rls` («5 tablas con ENABLE + FORCE; 2 policies exactas») y
   `post.M27.rows` (las 5 en 0). ⚠️ Como en M24..M26: las definiciones se comparan contra el texto del Postgres 16 del
   Docker; un FAIL **solo** por «definición distinta» con el objeto presente y validado es probablemente falso: pegá la
   salida de abajo y se compara a ojo. A mano:
   ```sql
   SELECT relname, relrowsecurity, relforcerowsecurity,
          (SELECT count(*) FROM pg_policies p WHERE p.tablename = c.relname) AS policies
     FROM pg_class c WHERE relname IN ('PatientUserProfile','PatientUserAddress','PortalOtpChallenge',
                                       'PatientExerciseShare','PortalLinkRequest') ORDER BY 1;
   -- 5 filas t/t; policies: PatientExerciseShare 1, PortalLinkRequest 1, las otras 3 en 0
   SELECT indexname, indexdef FROM pg_indexes WHERE indexname IN ('PatientUserAddress_primary_key',
     'PatientExerciseShare_live_key', 'PortalLinkRequest_pending_key', 'PortalOtpChallenge_emailKey_live_idx');
   -- 4 filas con su WHERE: ("isPrimary" AND ("archivedAt" IS NULL)) · ("revokedAt" IS NULL) · (status = 'PENDING'::text)
   --   · (("consumedAt" IS NULL) AND ("supersededAt" IS NULL))
   SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint
    WHERE conname IN ('PatientExerciseShare_patient_tenant_fkey', 'PortalLinkRequest_patient_tenant_fkey',
                      'PatientExerciseShare_exerciseId_fkey');
   -- FOREIGN KEY ("patientId", "tenantId") REFERENCES "Patient"(id, "tenantId") ON DELETE CASCADE (×2)
   -- FOREIGN KEY ("exerciseId") REFERENCES "Exercise"(id) ON UPDATE CASCADE ON DELETE RESTRICT
   SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgname = 'PatientExerciseShare_guard';
   -- … BEFORE INSERT OR UPDATE ON public."PatientExerciseShare" FOR EACH ROW EXECUTE FUNCTION patient_exercise_share_guard()
   SELECT proname, md5(prosrc), prosecdef, proconfig FROM pg_proc
    WHERE proname IN ('patient_exercise_share_guard', 'pp_no_hard_delete') ORDER BY 1;
   -- patient_exercise_share_guard 3ad298a29db9125dbc126a950df19d1e · f · {"search_path=pg_catalog, public"}
   -- pp_no_hard_delete            cb3b6ac325a83c73be10b128643e9389 · f · {"search_path=pg_catalog, public"}
   SELECT tgrelid::regclass FROM pg_trigger WHERE tgfoid = 'public.pp_no_hard_delete()'::regprocedure ORDER BY 1;
   -- 4 filas: PatientUserProfile, PatientUserAddress, PatientExerciseShare, PortalLinkRequest (NO PortalOtpChallenge)
   SELECT count(*) FROM pg_constraint WHERE contype = 'c' AND conrelid::regclass::text IN ('"PatientUserProfile"',
     '"PatientUserAddress"', '"PortalOtpChallenge"', '"PatientExerciseShare"', '"PortalLinkRequest"');    -- 25 (+4 en Tenant/Patient)
   SELECT checksum FROM _prisma_migrations WHERE migration_name = '20261111120000_pp_portal_paciente'; -- el sha256 de arriba
   ```
5. **Push** (Martin) del código de PP con los flags apagados (plan §7: `PORTAL_AUTH_MODE=link`, ventanas NULL,
   `planPaymentMode=PER_BOOKING`). Nada en Supabase ni en Vercel **por M27** (las tareas de Supabase, Google, Meta y
   `CRON_SECRET` de GitHub son del código de PP, no de la migración).
6. **Rollback:** revertir el código sin tocar M27 (el código viejo no lee ni escribe ninguna tabla ni columna nueva; las
   columnas nuevas son NULL sin DEFAULT y los CHECK solo miran esas columnas). Sacar M27 = migración nueva con DROP de
   las 5 tablas (con sus índices, policies y triggers), las 2 funciones, los 4 CHECK de Tenant/Patient y las 12
   columnas.
   ⚠️ Con el portal ya usado eso **borra datos de pacientes** (perfiles, domicilios, ejercicios compartidos, pedidos de
   vínculo, domicilios y `selfCreatedAt` de las fichas): va contra D-PP-20 («nada se borra») y no se hace sin backup y
   sin decisión de Martin. Lo normal es dejar M27 puesta y revertir solo el código.

**M28 en prod (MIG2, PP-W0b · cobro por plan, 11-nov).**

> En prod desde el 16-nov (push único M25…M33b).

⚠️ **Migración nueva** (`20261111130000_pp_cobro_plan`, sola
en su ola). sha256 de `migration.sql` = `fc1c278d7b00bb62404abb0451be813573be1c3beaf00ecea0c307100f080f60`. Aditiva, una
tx, `lock_timeout` 5 s, sin backfill, sin enums, **no reescribe ninguna tabla** (verificado en local: relfilenode de
`Booking`, `OnlineCharge`, `TreatmentProgram` y `BookingPaymentPolicy` igual antes y después; el DEFAULT de
`planPaymentMode` queda solo en el catálogo, `atthasmissing = t`). **Va ANTES del push del código de PP, después de M27.
Si se aplica antes del código: no pasa nada.** El código de prod no lee ni escribe nada de esto: inserta cobros sin
`programId` (NULL), políticas sin `planPaymentMode` (queda `PER_BOOKING`, lo de hoy) y planes sin `paymentMode` (NULL); el
guard nuevo de `OnlineCharge` es el de M26 literal + dos bloques que solo miran `programId`; y con 0 asignaciones
`booking_online_deposit_total()` da **exactamente** la suma de señas de M26 (probado en `[PP-MIG2-6]` y `[PP-MIG2-8]`, 3
roles; `pre.M28.depositDrift` / `post.M28.depositDrift` lo verifican sobre todos los turnos de prod). Cadena: **M25 →
M26 → M27 → M28**; las que sigan pendientes van en el mismo `db:prod:deploy`, en ese orden (`pre.migrations.pending`
«4 pendientes: M25 → M26 → M27 → M28» si ninguna se pusheó antes) y hay que seguir también las secciones de las
anteriores. **M29** queda reservada para el reintegro parcial del plan (P1); el Bloque C arranca en M30. Diseño:
`wip-20/pp-design-planpay.md` §7 + §10 (enmiendas del gate P1-P7). Objetos:
- `BookingPaymentPolicy.planPaymentMode` TEXT NOT NULL DEFAULT `'PER_BOOKING'` + CHECK
  `BookingPaymentPolicy_planPaymentMode_check` (`PER_BOOKING | TOTAL | BOTH`). Sin fila de política = `PER_BOOKING`.
- `TreatmentProgram.paymentMode` TEXT NULL + CHECK `TreatmentProgram_paymentMode_check` (NULL = hereda). Solo deciden
  los botones del **portal**; el staff genera el link del plan siempre (P6).
- `OnlineCharge.programId` TEXT NULL: el pago del plan es un link FREE sin turno. CHECK `OnlineCharge_program_shape_check`
  (con plan: LINK + FREE + sin turno + **sin imputación**: un pago del plan se asigna, no se imputa), FK simple
  `OnlineCharge_programId_fkey` y compuestas `OnlineCharge_program_{tenant,patient}_fkey` → `TreatmentProgram` (RESTRICT;
  mismo consultorio y paciente garantizados por la base), parcial `OnlineCharge_programId_idx` (WHERE NOT NULL) y único
  PARCIAL `OnlineCharge_programId_live_link_key` (un link ACTIVE/AUTHORIZED por plan). El guard exige además que el
  profesional del cobro sea el **responsable** del plan y que el plan no esté archivado; `programId` es identidad
  inmutable.
- **`OnlineChargeAllocation`** (por tenant, policy `_tenant_isolation`, ENABLE + FORCE): qué parte de un pago del plan
  cubre qué turno del plan (de **cualquier** profesional del plan, P5). `bookingId` NOT NULL: el **crédito del plan no
  tiene filas** (= Σ pagos del plan PAID − Σ asignaciones vivas, E-2). CHECKs `_cents_check` (1..100.000.000) y
  `_reverse_check` (viva, o revertida con fecha y motivo `refunded | released`). FKs: Tenant, OnlineCharge (simple +
  guard), TreatmentProgram (simple + compuestas con tenant y paciente) y Booking (simple + compuesta con tenant y
  paciente), todas RESTRICT. Índices `(tenantId, createdAt)` (FK + reparto por fecha), `chargeId`, `programId`,
  `bookingId`. Trigger `OnlineChargeAllocation_guard` (`online_charge_allocation_guard()`): nace viva; toma el turno y
  el cobro `FOR UPDATE` (en ese orden, el del webhook) antes de sumar, así dos asignaciones simultáneas se serializan; el
  cobro es un pago PAID de ese plan y paciente; el turno es del plan, vivo e impago; **nunca más de lo que le falta al turno** (copago −
  señas − otras asignaciones) **ni de lo que se cobró**; identidad inmutable; se revierte una vez; **DELETE y TRUNCATE →
  P0001** (D-PP-20: nada se borra). `OnlineChargeAllocation_sync_booking` (AFTER INSERT OR UPDATE OF `reversedAt`)
  recalcula el turno.
- `booking_online_deposit_total(tenant, turno)` (STABLE) = señas efectivas PAID (la suma de M26, literal) + asignaciones
  vivas de pagos del plan PAID; `booking_resync_online_deposit()` toma el turno `FOR UPDATE` y la escribe en `Booking.onlineDepositCents` (y mueve
  `updatedAt`, molde de M26). `online_charge_sync_booking()` y `online_charge_guard()` reemplazadas con CREATE OR REPLACE
  (sus triggers de M18/M26 no cambian): la seña ya no puede borrar lo asignado al recalcularse y un pago del plan que
  sale de PAID recalcula sus turnos.
Drift aceptado (si `migrate dev` / `migrate diff` los propone borrar, no se acepta): las 5 FK compuestas (es lo único que
`migrate diff --from-schema-datasource --to-schema-datamodel` agrega por M28), los 2 parciales, los 5 CHECK, las 4
funciones nuevas y las 2 reemplazadas con sus triggers, ENABLE/FORCE y la policy.
**Locks (todos hasta el COMMIT):** primero **ACCESS EXCLUSIVE** sobre `TreatmentProgram` y `BookingPaymentPolicy` (ADD
COLUMN + CHECK sobre una columna recién creada: solo catálogo), después **EXCLUSIVE** sobre `Booking` (`LOCK TABLE`
explícito: frena toda escritura y todo `FOR UPDATE` de turnos, no las lecturas simples; con SHARE ROW EXCLUSIVE la revisión
reprodujo un deadlock con el webhook, que toma Booking FOR UPDATE → UPDATE OnlineCharge) y recién ahí **ACCESS EXCLUSIVE**
sobre `OnlineCharge`, más SHARE ROW EXCLUSIVE sobre `Tenant` por la FK. **No existe un orden sin ciclos** con todos los
caminos de la app (p. ej. `removeBookingFromPlanInTx` escribe Booking → TreatmentProgram, al revés que la migración): por
eso se corre sin uso, y **un deadlock (`40P01`) se trata igual que un `lock_timeout` (`55P03`)**: la tx de la migración
vuelve atrás entera (nada queda a medias), P3009 → `migrate resolve --rolled-back 20261111130000_pp_cobro_plan` y
reintentar en un horario sin uso (§2.4). Cualquier tx de más de 5 s sobre esas tablas, o una reserva del turnero
pagándose, hace caer el deploy igual. **Correrla en un horario sin uso y sin turnero activo**
(`pre.M26.liveHolds` si M26 va junto; si no, mirar a mano la consulta de abajo). `pre.activity.locks` mira las 10 tablas.
**Orden, sin saltear:** `db:prod:precheck -- --pre` → `db:prod:backup` → `db:prod:deploy` → `db:prod:precheck --
--post` → push del código de PP (con `planPaymentMode = PER_BOOKING`, el default: sin «Pagar el plan» en el portal hasta
que el consultorio lo elija; plan §7). Con `KINESOFT_CONFIRM_PROD=<ref>` delante de los dos precheck y el `pg_dump` ≥ 17
en el PATH (`export PATH="/opt/homebrew/opt/postgresql@17/bin:$PATH"`).
1. **Precheck** (`--pre`, solo lectura). Esperado: `pre.migrations.pending` PASS («1 pendientes: M28», o «2: M27 → M28»,
   … «4: M25 → M26 → M27 → M28»); `pre.state.M12`..`pre.state.M24` y `pre.Mxx.present` PASS; `pre.state.M28` PASS
   «pendiente»; `pre.M28.absent` PASS; `pre.M28.lastMigration` PASS («última = 20261111120000_pp_portal_paciente», o la
   anterior a la primera pendiente «(… → M28 van juntas, en ese orden)»); `pre.M28.md5` PASS (las 2 funciones de
   OnlineCharge son las de M26, o las de M18 si M26 va en el mismo deploy: nadie las parchó a mano); `pre.M28.fkTargets`
   PASS (`TreatmentProgram_id_tenantId_key`, `TreatmentProgram_id_patientId_key`, `Booking_id_tenantId_patientId_key` y
   `app_current_tenant_id()`); **`pre.M28.depositDrift` PASS** («0 turnos con drift»: si da FAIL, NO deployar — el primer
   recálculo cambiaría en silencio esos turnos; pegar la salida y se entiende antes); `pre.activity.locks` PASS;
   `pre.pgdump.version` PASS. A mano (las mismas preguntas):
   ```sql
   SELECT to_regclass('public."OnlineChargeAllocation"');                                              -- NULL
   SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'
      AND (table_name, column_name) IN (('OnlineCharge','programId'), ('TreatmentProgram','paymentMode'),
                                        ('BookingPaymentPolicy','planPaymentMode'));                       -- 0 filas
   SELECT proname FROM pg_proc WHERE proname IN ('booking_online_deposit_total', 'booking_resync_online_deposit',
     'online_charge_allocation_guard', 'online_charge_allocation_sync_booking');                          -- 0 filas
   SELECT proname, md5(prosrc) FROM pg_proc WHERE proname IN ('online_charge_guard', 'online_charge_sync_booking');
   -- online_charge_guard 75f2a64ac6a42cda92de5c9ddd71af9f · online_charge_sync_booking e9ef8ace78937504923b8414b19ee0cc (M26)
   SELECT c.relname, i.indisunique FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE c.relname IN ('TreatmentProgram_id_tenantId_key', 'TreatmentProgram_id_patientId_key',
                        'Booking_id_tenantId_patientId_key');                                              -- 3 filas, t
   -- depositDrift (con M26 aplicada): tiene que dar 0 filas
   SELECT b.id FROM "Booking" b WHERE b."onlineDepositCents" IS DISTINCT FROM COALESCE((SELECT sum(c."amountCents")
     FROM "OnlineCharge" c WHERE c."tenantId" = b."tenantId"
      AND ((c."bookingId" = b.id AND c."imputedBookingId" IS NULL) OR c."imputedBookingId" = b.id)
      AND COALESCE(c."imputedKind", c.kind) = 'DEPOSIT' AND c.status = 'PAID'), 0) LIMIT 20;
   SELECT count(*) FROM "Booking" WHERE status = 'PENDING' AND "idempotencyKey" LIKE 'pub:%'
      AND "createdAt" > (now() AT TIME ZONE 'UTC') - interval '25 minutes';                             -- 0
   SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
    ORDER BY finished_at DESC LIMIT 1;   -- 20261111120000_pp_portal_paciente (o la anterior a la primera pendiente)
   ```
2. **Backup:** `npm run db:prod:backup`.
3. **Deploy de la migración:** `npm run db:prod:deploy` (aplica M28, o las pendientes en orden) → `npm run
   db:prod:status` → «Database schema is up to date!».
4. **Postcheck** (`--post`): PASS en `post.migrate.status`, `post.migrate.checksums` (M12..M28), `post.grants.app` (la
   tabla nueva con SELECT para `kinesoft_app` / `kinesoft_service`), `post.md5.online_charge_guard` y
   `post.md5.online_charge_sync_booking` (los md5 de M28; ahora agrupados en M28), `post.M18.checks` («27 CHECK
   validados»: 24 de M18 + 1 de M26 + 2 de M28), `post.M28.objects`, `post.M28.columns` («DEFAULT solo de catálogo: sí;
   0 consultorios con otro modo»), `post.M28.checks` («5 CHECK validados · definiciones = las del SQL de M28»),
   `post.M28.fks` (10, exactas), `post.M28.indexes` («7 índices válidos; 2 parciales exactos, el del link vivo único»),
   `post.M28.triggers` (los 3 de la asignación + los 3 de OnlineCharge), `post.M28.functions` (md5 de las 6 + INVOKER),
   `post.M28.rls` («1 tablas con ENABLE + FORCE; 1 policies exactas»), **`post.M28.depositDrift` («0 turnos con
   drift»)** y `post.M28.rows` («0 asignaciones · 0 pagos del plan · 0 planes con modo propio»). ⚠️ Como en M24..M27:
   las definiciones se comparan contra el texto del Postgres 16 del Docker; un FAIL **solo** por «definición distinta»
   con el objeto presente y validado es probablemente falso: pegá la salida de abajo y se compara a ojo. A mano:
   ```sql
   SELECT table_name, column_name, udt_name, is_nullable, column_default FROM information_schema.columns
    WHERE table_schema = 'public' AND ((table_name, column_name) IN (('OnlineCharge','programId'),
      ('TreatmentProgram','paymentMode'), ('BookingPaymentPolicy','planPaymentMode')) OR table_name = 'OnlineChargeAllocation');
   -- planPaymentMode text NO 'PER_BOOKING'::text · paymentMode text YES · programId text YES · + las 12 de la tabla
   SELECT atthasmissing FROM pg_attribute WHERE attrelid = '"BookingPaymentPolicy"'::regclass AND attname = 'planPaymentMode'; -- t
   SELECT conname, convalidated, pg_get_constraintdef(oid) FROM pg_constraint
    WHERE conname IN ('BookingPaymentPolicy_planPaymentMode_check', 'TreatmentProgram_paymentMode_check',
                      'OnlineCharge_program_shape_check', 'OnlineCharge_programId_fkey', 'OnlineCharge_program_tenant_fkey',
                      'OnlineCharge_program_patient_fkey')
       OR conrelid = '"OnlineChargeAllocation"'::regclass ORDER BY 1;                                    -- 16 filas, t
   SELECT indexname, indexdef FROM pg_indexes WHERE indexname LIKE 'OnlineCharge_programId%';
   -- … ("programId") WHERE ("programId" IS NOT NULL)
   -- UNIQUE … ("programId") WHERE (("programId" IS NOT NULL) AND (status = ANY (ARRAY['ACTIVE'…, 'AUTHORIZED'…])))
   SELECT tgname, pg_get_triggerdef(oid) FROM pg_trigger WHERE tgrelid = '"OnlineChargeAllocation"'::regclass AND NOT tgisinternal;
   -- _guard BEFORE INSERT OR DELETE OR UPDATE · _no_truncate BEFORE TRUNCATE · _sync_booking AFTER INSERT OR UPDATE OF "reversedAt"
   SELECT proname, md5(prosrc), prosecdef, proconfig FROM pg_proc WHERE proname IN ('booking_online_deposit_total',
     'booking_resync_online_deposit', 'online_charge_allocation_guard', 'online_charge_allocation_sync_booking',
     'online_charge_guard', 'online_charge_sync_booking') ORDER BY 1;
   -- 40aac19d9ccfab7cd393c97b71bd7a4c · ce09ea3b6d9dede7cbd65be4cf2b5551 · 920b47025ffda766d43a00e954cc4588 ·
   -- 1e85d39d65ea4c14a4bde6feaa93e82e · ddcd83cd52ae33d928347750557def83 · e5e6d1b006f420cbf53121e995bc0806; f; search_path fijo
   SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'OnlineChargeAllocation';    -- t, t
   SELECT policyname, cmd FROM pg_policies WHERE tablename = 'OnlineChargeAllocation';  -- _tenant_isolation, ALL
   SELECT count(*) FROM "Booking" b
    WHERE b."onlineDepositCents" IS DISTINCT FROM booking_online_deposit_total(b."tenantId", b.id);       -- 0
   SELECT checksum FROM _prisma_migrations WHERE migration_name = '20261111130000_pp_cobro_plan';       -- el sha256 de arriba
   ```
5. **Push** (Martin) del código de PP con `planPaymentMode = PER_BOOKING` (default; nada que cargar). Nada en Supabase
   ni en Vercel **por M28**.
6. **Rollback:** revertir el código sin tocar M28 (el código viejo no lee ni escribe nada nuevo; sin asignaciones, el
   trigger de la seña da lo mismo que M26). ⚠️ **Con asignaciones hechas el código viejo NO es inocuo:**
   - un turno cubierto en parte por el plan se ve como una seña (bien), pero el crédito sin aplicar no se ve en ningún
     lado y nada lo consume;
   - **Caja e Ingresos cuentan dos veces** lo asignado más lo cobrado a mano en los turnos cubiertos en parte: la rama
     manual vieja resta solo las señas, no las asignaciones (que ya entraron con el pago del plan en la rama online);
   - **`deleteBooking` tira 23503 → 500** en un turno con una asignación (viva o revertida): el EXISTS viejo de
     `has-online-charge` no mira la tabla nueva.
   Antes de revertir, exportar `SELECT * FROM "OnlineChargeAllocation"` y los cobros con `programId`, y avisar a los
   consultorios que la caja de esos días puede venir duplicada. Sacar M28 = migración nueva que re-crea las 2 funciones de
   M26 y DROP de la tabla, las 4 funciones nuevas, los 2 parciales, las 3 FK, los 3 CHECK y las 3 columnas: con
   asignaciones hechas eso **pierde qué turno cubrió cada pago** (y baja el `onlineDepositCents` de esos turnos al
   recalcularse); va contra D-PP-20 y no se hace sin backup y sin decisión de Martin.

**M30 en prod (IMP-MIG, BC1 · importar pacientes, 12-nov).**

> En prod desde el 16-nov (push único M25…M33b).

⚠️ **Migración nueva** (`20261112120000_bc_import_pacientes`,
sola en su ola W0; rama `dev-bloque-c`). **Aditiva salvo 2 DROP aprobados** (decisión 3 de Martin, 10-nov: email y
teléfono dejan de ser únicos por consultorio). Compatible con el código de prod previo: nadie lee ni escribe lo nuevo, los
triggers no hacen nada sin la marca y el único normalizado rechaza solo lo que ya era un duplicado. **Va antes del push**
de BC1. Si develop (M25..M28) se pushea antes, M30 va sola en su `db:prod:deploy`; si no, va después de M28 en el mismo
(«5 pendientes: M25 → M26 → M27 → M28 → M30»: seguir también las secciones de esas). Diseño: `wip-20/bc-design-imp.md`
§A + contratos C-IMP1/6/7/8 (ADR-047). Objetos:
- **`PatientImportBatch`** (por tenant, policy `_tenant_isolation`, ENABLE + FORCE): el lote (un archivo). Estado
  `DRAFT | COMMITTING | COMMITTED | UNDOING | UNDONE | DISCARDED`, fuente `drapp | generic`, `csv | xlsx`, filas 1..10.000,
  mapeo / obras sociales / conteos (JSONB), profesional asignado (NULL = «Consultorio común»; FK compuesta
  `PatientImportBatch_assign_fkey` → `Practitioner(id, tenantId)` RESTRICT), versión, confirmado / deshecho / purga. Único
  PARCIAL `PatientImportBatch_open_key`: **un lote abierto por consultorio**.
- **`PatientImportRow`** (por tenant, idem): cada fila o unidad unificada, con `source` / `data` (PHI en reposo: la purga
  los pone en NULL), clase, conflicto, decisión, campos a completar, avisos, estado y ficha resultante. FK compuesta
  `PatientImportRow_batch_fkey` → lote CASCADE; único `(batchId, rowNumber)`.
- **`Patient`**: `sex` (CHECK `FEMALE | MALE | X | UNDISCLOSED`), `otherPhones` / `otherEmails` (TEXT[] NOT NULL DEFAULT
  `'{}'`, ≤ 5 cada uno), `importBatchId` (FK compuesta `Patient_importBatch_fkey` RESTRICT: el lote con pacientes no se
  borra), `externalSource` (`drapp | csv`) + `externalId` (juntos o ninguno), `autoAssignOnFirstBooking` (DEFAULT false;
  exige lote y sin asignado) y `archivedReason` (solo `import_undo`, exige `archivedAt`). Los 3 DEFAULT son constantes:
  solo catálogo, **no reescribe Patient**.
- **DNI normalizado (C-IMP1):** `patient_dni_norm()` (SQL IMMUTABLE: borra todo lo que no sea `[0-9A-Za-z]` y pasa a
  mayúsculas) y el único de **expresión + parcial** `Patient_tenantId_documentIdNorm_key` = `(tenantId,
  patient_dni_norm(documentId)) WHERE archivedAt IS NULL`: «30.123.456» y «30123456» chocan; un archivado libera. El único
  crudo `Patient_tenantId_documentId_key` **queda** (D-IMP-5; parcial en BC4).
- **Otros índices:** `Patient_tenantId_external_key` (único parcial, **incluye archivados**: reimportar reactiva),
  `Patient_tenantId_importBatchId_idx` y `Patient_tenantId_missingDni_idx` (parciales), `Patient_tenantId_email_idx` y
  `_phone_idx` (comunes).
- **DROP de `Patient_tenantId_email_key` y `Patient_tenantId_phone_key`** (decisión 3, C-IMP8): sin `IF EXISTS` a
  propósito. **De una vía** en cuanto dos fichas compartan contacto.
- **Triggers:** `Patient_import_guard` (BEFORE UPDATE OF `assignedPractitionerId`, `archivedAt` → `patient_import_guard()`:
  cualquier reasignación apaga la marca; restaurar limpia el motivo) y `Booking_import_autoassign` (AFTER INSERT OR UPDATE
  OF `patientId` → `booking_import_autoassign()`: el primer turno de un importado común con la marca lo asigna a ese
  profesional, apaga la marca y escribe `patient.import.autoAssign` en `AuditEvent`). INVOKER con `search_path` fijo
  (precedente `online_charge_sync_booking`): bajo `kinesoft_app` el GUC es el del turno.
Drift aceptado (si `migrate dev` / `migrate diff` los propone borrar, no se acepta): el índice de expresión, los
parciales, los 12 CHECK, las 3 funciones y sus 2 triggers, ENABLE/FORCE y las 2 policies (`migrate diff
--from-schema-datasource --to-schema-datamodel` no propone nada por M30).
**Locks (todos hasta el COMMIT):** primero **ACCESS EXCLUSIVE** sobre `Patient` (ADD COLUMN, después los CHECK/FK, los 6
índices y los 2 DROP: recorren la tabla con el lock tomado; segundos con el tamaño de hoy), después **SHARE ROW
EXCLUSIVE** sobre `Booking` (CREATE TRIGGER, solo catálogo) y sobre `Tenant` y `Practitioner` (FK de las tablas nuevas).
Mientras corre, **nadie puede leer ni escribir fichas** ni dar turnos. Un deadlock (`40P01`) se trata igual que un
`lock_timeout` (`55P03`): la tx vuelve atrás entera, P3009 → `migrate resolve --rolled-back
20261112120000_bc_import_pacientes` y reintentar en un horario sin uso (§2.4). **Correrla en un horario sin uso y sin
turnero activo.** `pre.activity.locks` mira también `Practitioner`.
**Orden, sin saltear:** `db:prod:precheck -- --pre` → `db:prod:backup` → `db:prod:deploy` → `db:prod:precheck --
--post` → push del código de BC1. Con `KINESOFT_CONFIRM_PROD=<ref>` delante de los dos precheck y el `pg_dump` ≥ 17 en
el PATH (`export PATH="/opt/homebrew/opt/postgresql@17/bin:$PATH"`).
1. **Precheck** (`--pre`, solo lectura). Esperado: `pre.migrations.pending` PASS («1 pendientes: M30», o «5: M25 → M26
   → M27 → M28 → M30»); `pre.state.M12`..`pre.state.M24` y `pre.Mxx.present` PASS; `pre.state.M30` PASS «pendiente»;
   `pre.M30.absent` PASS; `pre.M30.lastMigration` PASS («última = 20261111130000_pp_cobro_plan», o la anterior a la
   primera pendiente «(… → M30 van juntas, en ese orden)»); `pre.M30.targets` PASS (`Practitioner_id_tenantId_key`,
   `app_current_tenant_id()`, `gen_random_uuid()` y la policy de `AuditEvent`); `pre.M30.contactKeys` PASS (los 2 únicos
   que se borran existen); **`pre.M30.dniDuplicates` PASS** («0 grupos»: si da FAIL, **NO deployar** — el CREATE UNIQUE
   INDEX fallaría; lista consultorio: grupos/fichas, sin DNI; el consultorio archiva el duplicado o corrige el DNI y se
   repite el precheck); `pre.activity.locks` PASS; `pre.pgdump.version` PASS. A mano (las mismas preguntas):
   ```sql
   SELECT to_regclass('public."PatientImportBatch"'), to_regclass('public."PatientImportRow"');            -- NULL, NULL
   SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'Patient'
      AND column_name IN ('sex','otherPhones','otherEmails','importBatchId','externalSource','externalId',
                          'autoAssignOnFirstBooking','archivedReason');                                        -- 0 filas
   SELECT proname FROM pg_proc WHERE proname IN ('patient_dni_norm','patient_import_guard','booking_import_autoassign'); -- 0
   SELECT indexname FROM pg_indexes WHERE indexname IN ('Patient_tenantId_email_key','Patient_tenantId_phone_key'); -- 2 filas
   -- DNI repetido normalizado entre vivos (tiene que dar 0 filas; solo ids y conteos, nunca el DNI):
   SELECT "tenantId", count(*) AS grupos FROM (
     SELECT "tenantId" FROM "Patient" WHERE "archivedAt" IS NULL
        AND NULLIF(upper(regexp_replace(COALESCE("documentId",''),'[^0-9A-Za-z]','','g')),'') IS NOT NULL
      GROUP BY "tenantId", NULLIF(upper(regexp_replace(COALESCE("documentId",''),'[^0-9A-Za-z]','','g')),'')
     HAVING count(*) > 1) d GROUP BY 1;
   SELECT count(*) FROM "Booking" WHERE status = 'PENDING' AND "idempotencyKey" LIKE 'pub:%'
      AND "createdAt" > (now() AT TIME ZONE 'UTC') - interval '25 minutes';                             -- 0
   SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
    ORDER BY finished_at DESC LIMIT 1;   -- 20261111130000_pp_cobro_plan (o la anterior a la primera pendiente)
   ```
2. **Backup:** `npm run db:prod:backup`. Este backup es el único camino de vuelta de los 2 DROP.
3. **Deploy de la migración:** `npm run db:prod:deploy` (aplica M30, o las pendientes en orden) → `npm run
   db:prod:status` → «Database schema is up to date!».
4. **Postcheck** (`--post`): PASS en `post.migrate.status`, `post.migrate.checksums` (M12..M30), `post.grants.app` (las
   2 tablas con SELECT para `kinesoft_app` / `kinesoft_service`), `post.M30.objects`, `post.M30.columns` («DEFAULT solo de
   catálogo: sí»), `post.M30.checks` («12 CHECK validados · definiciones = las del SQL de M30 · las 2 tablas con sus 7
   CHECK y ninguno de más»), `post.M30.fks` (4, exactas), `post.M30.indexes` («12 índices válidos; 5 de
   expresión/parciales exactos, 3 únicos»), `post.M30.droppedKeys`, `post.M30.triggers` (los 2, exactos y habilitados),
   `post.M30.functions` (md5 de las 3 + IMMUTABLE + INVOKER/search_path), `post.M30.rls` («2 tablas con ENABLE + FORCE;
   2 policies exactas») y `post.M30.rows` («0 lotes · 0 filas · 0 fichas importadas · 0 con la marca · 0 con motivo de
   archivo»). ⚠️ Como en M24..M28: las definiciones se comparan contra el texto del Postgres 16 del Docker; un FAIL
   **solo** por «definición distinta» con el objeto presente y validado es probablemente falso: pegá la salida de abajo y
   se compara a ojo. A mano:
   ```sql
   SELECT conname, convalidated, pg_get_constraintdef(oid) FROM pg_constraint
    WHERE conname IN ('Patient_sex_check','Patient_other_contacts_check','Patient_external_check','Patient_autoassign_check',
                      'Patient_archivedReason_check','Patient_importBatch_fkey')
       OR conrelid IN ('"PatientImportBatch"'::regclass, '"PatientImportRow"'::regclass) ORDER BY 1;    -- 16 filas, t
   SELECT indexname, indexdef FROM pg_indexes WHERE tablename IN ('Patient','PatientImportBatch','PatientImportRow')
      AND indexname ~ '(documentIdNorm|external|importBatchId|missingDni|email|phone|open)';
   -- … ("tenantId", patient_dni_norm("documentId")) WHERE ("archivedAt" IS NULL) · _email_idx y _phone_idx NO únicos ·
   -- ni _email_key ni _phone_key
   SELECT tgname, tgenabled, pg_get_triggerdef(oid) FROM pg_trigger
    WHERE tgname IN ('Patient_import_guard','Booking_import_autoassign');                                 -- 2 filas, O
   SELECT proname, md5(prosrc), provolatile, prosecdef, proconfig FROM pg_proc
    WHERE proname IN ('patient_dni_norm','patient_import_guard','booking_import_autoassign') ORDER BY 1;
   -- bd59bfc8a42c1d0fbb6dc305f36e048f v f search_path · 9fbb7726e3a6f9a86d859db9d3aaeea6 i f · e6d7046cff01d93755eca003b95a46c6 v f search_path
   SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname IN ('PatientImportBatch','PatientImportRow'); -- t, t
   SELECT tablename, policyname, cmd FROM pg_policies WHERE tablename IN ('PatientImportBatch','PatientImportRow'); -- _tenant_isolation, ALL
   SELECT checksum FROM _prisma_migrations WHERE migration_name = '20261112120000_bc_import_pacientes';   -- el sha256 de arriba
   ```
5. **Push** (Martin) del código de BC1. Nada en Supabase ni en Vercel **por M30** (el cron de la purga es del código).
   Después: [QA «BC1»](QA.md) en un consultorio de QA → **ensayo** en TMP (subir el CSV real y mirar la vista previa: solo
   escribe staging) → «Descartar» → **import real** con Martin y el Titular (plan §34.7). Si Martin aprobó la migración
   nueva de ZA-2 + REP-PERF-1, tiene que estar aplicada **antes** del import real.
6. **Rollback:** revertir el código sin tocar M30 (el código viejo no lee las columnas ni las tablas nuevas; los triggers
   no hacen nada sin la marca). ⚠️ Lo que el código viejo **no** sabe:
   - **Email y teléfono ya no son únicos:** el código viejo deja de recibir P2002 por contacto. El turnero viejo igual
     deja afuera el contacto repetido (busca al dueño del email/teléfono antes de insertar); el que lo guarda es el código
     de BC1 (IMP-UNQ). No rompe nada: acepta más.
   - Un DNI «con puntos» igual a otro «sin puntos» ahora da P2002 del único normalizado: el código viejo lo muestra con su
     mensaje genérico de DNI (el de `Patient_tenantId_documentId_key`), no con el de C-IMP1.
   - Con importaciones hechas: los importados comunes siguen asignándose al primer turno (trigger de la base) y los
     «Import deshecho» siguen archivados; el código viejo no muestra lotes ni motivo.
   Sacar M30 = migración nueva con DROP de las 2 tablas, las 8 columnas, las 3 funciones y sus triggers, y **re-crear los 2
   únicos** — que **falla** (23505) en cuanto dos fichas compartan email o teléfono: antes hay que decidir qué ficha se
   queda con el contacto. Pierde lotes, id externo y motivo de archivo; va contra la decisión 3 y no se hace sin backup y
   sin decisión de Martin.

**M31 en prod (EJ-MIG, F1 · ejercicios con imágenes 4:5, galería y compartir, 13-nov).**

> En prod desde el 16-nov (push único M25…M33b).

⚠️ **Migración nueva**
(`20261113120000_bc_ejercicios`, sola en su ola W0; rama `dev-bloque-c`). **Aditiva.** Compatible con el código de prod
previo: nadie lee ni escribe lo nuevo, `Exercise.updatedAt` tiene DEFAULT (los INSERT viejos de Plataforma y de
`createExercise` siguen andando) y las columnas del compartido nacen NULL. **Va antes del push de F1, después de M30**: si
M25..M30 ya están en prod, va sola en su `db:prod:deploy`; si no, al final del mismo («… → M30 → M31»: seguir también
las secciones de esas). Diseño: `wip-20/bc-design-f1.md` §B + contratos C-EJ1/2/5/6. Objetos:
- **`Exercise`**: `updatedAt` TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP (versión del lock optimista de «Editar» un
  propio; DEFAULT estable = solo catálogo, **no reescribe la tabla**; las filas viejas quedan con la hora del ALTER),
  `defaultWeightGrams` (1..300000 g) y `defaultRestSeconds` (1..900 s), CHECK `Exercise_f1_defaults_check`, y el único
  `Exercise_id_tenantId_key` (`id`, `tenantId`): destino de la FK compuesta; único por construcción (`id` es PK).
- **`ExerciseImage`** (por tenant, policy `ExerciseImage_tenant_isolation`, ENABLE + FORCE): hasta 10 imágenes de un
  ejercicio **propio**. FK compuesta `ExerciseImage_exercise_tenant_fkey` → `Exercise(id, tenantId)` ON DELETE CASCADE (un
  ejercicio global o de otro consultorio da 23503 aunque prod sea BYPASSRLS) y `ExerciseImage_tenantId_fkey` → `Tenant`
  CASCADE. 6 CHECK: posición 0..9, `image/jpeg | image/png`, lados 320..4096, 1..2097152 bytes, epígrafe ≤ 140 y no vacío,
  y la clave de Storage con el prefijo de ESA fila (`tenants/<tenantId>/exercises/<exerciseId>/…`, ≤ 200, sin `..`).
  Único **DIFERIBLE** `ExerciseImage_exercise_position_key` UNIQUE (`exerciseId`, `position`) DEFERRABLE INITIALLY DEFERRED
  (el reorden permuta posiciones en una tx; una posición repetida falla recién al COMMIT) e índice
  `ExerciseImage_exerciseId_tenantId_idx`.
- **`PatientExerciseShare`**: `weightGrams` / `restSeconds` (mismos rangos, CHECK `PatientExerciseShare_f1_prescription_check`)
  y el link corto público `publicCode` + `publicCodeIssuedAt` (los dos o ninguno; 12 caracteres base58 sin 0/O/I/l; CHECK
  `PatientExerciseShare_public_code_check`; único `PatientExerciseShare_publicCode_key` en toda la tabla). El guard
  `patient_exercise_share_guard()` de M27 **no cambia** (no lista columnas): las nuevas se corrigen en un vivo y quedan
  congeladas en uno revocado; por eso el código de F1 limpia el link **en el mismo UPDATE** que revoca.
Drift aceptado (si `migrate dev` / `migrate diff` los propone borrar, no se acepta): el único diferible (es lo único que
`migrate diff --from-schema-datasource --to-schema-datamodel` propone por M31: un `DROP INDEX` que además fallaría, porque
es una constraint), los 9 CHECK, ENABLE/FORCE y la policy.
**Locks (todos hasta el COMMIT):** **ACCESS EXCLUSIVE** sobre `Exercise` (ADD COLUMN, CHECK sobre columnas nuevas y el
único `(id, tenantId)`, que recorre el catálogo: cientos de filas), **SHARE ROW EXCLUSIVE** sobre `Tenant` (FK de la tabla
nueva; no choca con las lecturas) y **ACCESS EXCLUSIVE** sobre `PatientExerciseShare` (ADD COLUMN + CHECK + único, todo
NULL). Mientras corre (segundos), nadie abre la biblioteca, el portal de ejercicios ni comparte. Un deadlock (`40P01`) se
trata igual que un `lock_timeout` (`55P03`): P3009 → `migrate resolve --rolled-back 20261113120000_bc_ejercicios` y
reintentar en un horario sin uso (§2.4). `pre.activity.locks` mira también `PatientExerciseShare`.
**Antes, en la consola de Supabase (tarea de Martin, [EXTERNAL-CONFIG](EXTERNAL-CONFIG.md)):** el bucket `exercise-media`
tiene que existir **PRIVADO**; si tiene allow-list de MIME, con `image/jpeg` (y `image/png`), y si tiene límite, ≥ 1,5 MB
(el tope del server). Las imágenes de F1 van ahí con el prefijo `tenants/`. Lo verifica `pre.M31.storage`.
**Orden, sin saltear:** `db:prod:precheck -- --pre` → `db:prod:backup` → `db:prod:deploy` → `db:prod:precheck --
--post` → push del código de F1. Con `KINESOFT_CONFIRM_PROD=<ref>` delante de los dos precheck y el `pg_dump` ≥ 17 en
el PATH (`export PATH="/opt/homebrew/opt/postgresql@17/bin:$PATH"`).
1. **Precheck** (`--pre`, solo lectura). Esperado: `pre.migrations.pending` PASS («1 pendientes: M31», o las que falten
   hasta «… → M30 → M31»); `pre.state.M31` PASS «pendiente»; `pre.M31.absent` PASS; `pre.M31.lastMigration` PASS («última =
   20261112120000_bc_import_pacientes», o la anterior a la primera pendiente «(… → M31 van juntas, en ese orden)»);
   `pre.M31.targets` PASS (`app_current_tenant_id()`, `starts_with()` y el md5 del guard de M27 =
   `3ad298a29db9125dbc126a950df19d1e`, o «lo crea M27 en este mismo deploy»); **`pre.M31.storage` PASS** (bucket privado,
   acepta JPEG, límite ≥ 1,5 MB, 0 objetos con prefijo `tenants/`: si da FAIL por el bucket, crearlo/ajustarlo antes del
   push del código; la migración en sí no lo necesita); `pre.M31.counts` PASS informativo («N ejercicios (M propios) · K
   compartidos»: anotarlo, el `--post` tiene que dar los mismos totales); `pre.activity.locks` PASS; `pre.pgdump.version` PASS. A mano:
   ```sql
   SELECT to_regclass('public."ExerciseImage"');                                                        -- NULL
   SELECT table_name || '.' || column_name FROM information_schema.columns WHERE table_schema = 'public'
      AND ((table_name = 'Exercise' AND column_name IN ('updatedAt','defaultWeightGrams','defaultRestSeconds'))
        OR (table_name = 'PatientExerciseShare' AND column_name IN ('weightGrams','restSeconds','publicCode','publicCodeIssuedAt'))); -- 0 filas
   SELECT relname FROM pg_class WHERE relname IN ('Exercise_id_tenantId_key','PatientExerciseShare_publicCode_key'); -- 0 filas
   SELECT md5(prosrc) FROM pg_proc WHERE proname = 'patient_exercise_share_guard';  -- 3ad298a2… (o 0 filas si M27 va junto)
   SELECT count(*) FROM "Exercise"; SELECT count(*) FROM "PatientExerciseShare";    -- informativos (antes/después iguales)
   SELECT id, public, file_size_limit, allowed_mime_types FROM storage.buckets WHERE id = 'exercise-media'; -- 1 fila, f
   SELECT count(*) FROM storage.objects WHERE bucket_id = 'exercise-media' AND name LIKE 'tenants/%';      -- 0
   SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
    ORDER BY finished_at DESC LIMIT 1;   -- 20261112120000_bc_import_pacientes (o la anterior a la primera pendiente)
   ```
2. **Backup:** `npm run db:prod:backup`.
3. **Deploy de la migración:** `npm run db:prod:deploy` (aplica M31, o las pendientes en orden) → `npm run
   db:prod:status` → «Database schema is up to date!».
4. **Postcheck** (`--post`): PASS en `post.migrate.status`, `post.migrate.checksums` (M12..M31), `post.grants.app`
   (`ExerciseImage` con SELECT para `kinesoft_app` / `kinesoft_service`), `post.M31.objects`, `post.M31.columns` («DEFAULT
   solo de catálogo: sí»), `post.M31.checks` («9 CHECK validados · definiciones = las del SQL de M31 · ExerciseImage con sus
   6 CHECK y ninguno de más»), `post.M31.fks` (2, exactas), `post.M31.indexes` («5 índices válidos y exactos, 4 únicos;
   ExerciseImage_exercise_position_key DEFERRABLE INITIALLY DEFERRED»), `post.M31.rls` («1 tablas con ENABLE + FORCE; 1
   policies exactas») y `post.M31.rows` («N ejercicios · K compartidos —los mismos de `pre.M31.counts`— · 0 imágenes · 0 ejercicios con
   peso/descanso por defecto · 0 compartidos con peso/descanso · 0 links públicos»). ⚠️ Como en M24..M30: las definiciones se comparan contra el texto del Postgres 16
   del Docker; un FAIL **solo** por «definición distinta» con el objeto presente y validado es probablemente falso: pegá
   la salida de abajo y se compara a ojo. A mano:
   ```sql
   SELECT conname, convalidated, condeferrable, condeferred, pg_get_constraintdef(oid) FROM pg_constraint
    WHERE conrelid = '"ExerciseImage"'::regclass
       OR conname IN ('Exercise_f1_defaults_check','PatientExerciseShare_f1_prescription_check',
                      'PatientExerciseShare_public_code_check') ORDER BY 1;  -- 12 filas, t; el _position_key t t
   SELECT indexname, indexdef FROM pg_indexes
    WHERE tablename = 'ExerciseImage' OR indexname IN ('Exercise_id_tenantId_key','PatientExerciseShare_publicCode_key'); -- 5
   SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'ExerciseImage';          -- t, t
   SELECT policyname, cmd FROM pg_policies WHERE tablename = 'ExerciseImage';            -- _tenant_isolation, ALL
   SELECT atthasmissing FROM pg_attribute WHERE attrelid = '"Exercise"'::regclass AND attname = 'updatedAt';   -- t
   SELECT checksum FROM _prisma_migrations WHERE migration_name = '20261113120000_bc_ejercicios';
   -- 36b002291205aaeed98adc36729acd88446576cdde8511ff760a84e32a5fe8c0
   ```
5. **Push** (Martin) del código de F1, con el bucket ya verificado. Nada más en Supabase ni en Vercel **por M31**.
6. **Rollback:** revertir el código sin tocar M31 (el código viejo no lee la tabla ni las columnas nuevas; `updatedAt`
   se sigue llenando por el DEFAULT y Prisma no lo exige). ⚠️ Lo que el código viejo **no** sabe: los links públicos
   emitidos dejan de resolverse (la ruta `/e/` desaparece con el código) y las imágenes quedan en Storage sin mostrarse;
   peso y descanso de los compartidos no se ven. Sacar M31 = migración nueva con DROP de `ExerciseImage`, las 7 columnas,
   los 3 CHECK y los 2 únicos: **pierde las imágenes cargadas** (y los objetos de Storage quedan huérfanos), los links y
   las indicaciones de peso/descanso; no se hace sin backup y sin decisión de Martin.

**M32 en prod (HCR-MIG, BC2 · HC por registro, 14-nov; ADR-046).**

> En prod desde el 16-nov (push único M25…M33b).

⚠️ **Migración nueva**
(`20261114120000_bc_hc_por_registro`, sola en su ola W0; rama `dev-bloque-c`). **Aditiva, con backfills.** Compatible con
el código de prod previo: nadie lee ni escribe lo nuevo, las columnas nuevas nacen NULL y `PatientShare` y
`Patient.notes/diagnosis*` quedan intactas (desde M32 se las considera **congeladas**: las lee solo el export completo y el
código de BC2 ya no las escribe). **Va después de M31** (lo frena `pre.M32.lastMigration` si no), **fuera del horario del turnero** (SHARE sobre
`Booking` y ACCESS EXCLUSIVE sobre `Session` y `PatientFile` hasta el COMMIT) y con el **mensaje a TMP mandado ANTES**
(paso 2). Si M25..M31 ya están en prod, va sola en su `db:prod:deploy`; si no, al final del mismo («… → M31 → M32»).
**Deploy → `--post` → push del código de BC2 en la MISMA ventana** (HCR-MIG-H5): entre el deploy y el push el código
viejo sigue escribiendo `PatientShare`, `Patient.notes/diagnosis*` y archivos y sesiones sin autor, y eso no tiene
backfill (no hay script de re-backfill). El código de BC2 está cerrado (Z, 14-nov) y sale con el push del final del
Bloque C: M32 se aplica esa noche, no antes. Diseño: `wip-20/bc-design-hcr.md` §B + contratos C-HCR1..10. Objetos:
- **`ClinicalAccessGrant`** (por tenant, ENABLE + FORCE + `ClinicalAccessGrant_tenant_isolation`): UN permiso clínico por
  fila. `scope` AUTHOR (atajo «Compartir mi HC con…») | NOTE | FILE («Compartida con…» de una raíz / un archivo) | PLAN
  (seguir el plan) | CUSTODY (transferencia de quien se fue); `source` MANUAL | PATIENT_SHARE | PLAN_HANDOFF |
  CUSTODY_TRANSFER. 4 CHECK de forma, origen, partes y revocación; 8 FK (todas RESTRICT; compuestas al paciente, al autor,
  al destinatario, a la ficha y al archivo **del mismo paciente**, y al plan por consultorio y por paciente); 5 únicos
  **parciales** de vivos + el parcial del resolver; trigger `ClinicalAccessGrant_guard` + `_no_truncate`
  (`clinical_access_grant_guard()`, INVOKER, `search_path` fijo): **no se borra nunca** (también al owner), nace vivo, se
  revoca una sola vez, la identidad es inmutable, NOTE solo sobre una raíz viva del mismo autor, FILE solo de un archivo
  del mismo autor y el destinatario **atiende** en el consultorio (C-HCR10).
- **`PatientClinicalSummary`** (por tenant, ENABLE + FORCE + policy): notas y diagnóstico activo POR AUTOR; único
  `(tenantId, patientId, authorPractitionerId)`; CHECK de los topes del zod (4000 / 80 / 2000, sin blancos solos).
- **`PatientFile.authorPractitionerId`** (FK compuesta al profesional del consultorio, RESTRICT) + único
  `(id, tenantId, patientId)` (destino del grant FILE) + índice.
- **`Session`**: 6 columnas de autor clínico y confirmación del suplente, 2 CHECK, 2 FK simples (Session no tiene
  tenantId) y el trigger `Session_clinical_guard` (`session_clinical_guard()`: autor y confirmante del consultorio DEL
  PLAN), creado DESPUÉS de su backfill; índice + parcial `Session_hcr_pending_idx`.
- **`Booking_hcr_mine_idx`** (parcial, «tiene un turno no cancelado conmigo», C-HCR1).
- **`PatientExerciseShare_revoked_no_code_check`** (F1, EJ-MIG-H1, decisión de Martin del 13-nov): revocado ⇒ sin link.
  VALIDADO en el acto (no NOT VALID + VALIDATE: dentro de la tx el lock dura igual hasta el COMMIT).
- **Backfills** (con los MISMOS filtros que el trigger: una fila que el trigger rechace abortaría todo): G1 autor de cada
  archivo (quien subió, si atiende o se fue; si no, el a cargo; si no, NULL = solo el export completo); G2 un resumen
  por paciente con texto, del a cargo; G3 cada `PatientShare` → grant AUTHOR «HC del a cargo, compartida con X»
  (decisión 9); G4 autor de cada sesión con contenido clínico (notas, dolor, esfuerzo, notas de ejercicios) y, la de un
  suplente de un plan no legacy, **confirmada por el backfill** (fecha, sin quién; PA-2).
Drift aceptado (si `migrate dev` / `migrate diff` los propone borrar, no se acepta): los 6 parciales de
`ClinicalAccessGrant`, `Session_hcr_pending_idx`, `Booking_hcr_mine_idx`, la FK `ClinicalAccessGrant_program_patient_fkey`
(es lo único que `migrate diff --from-url … --to-schema-datamodel` propone por M32), los 9 CHECK, las 2 funciones y los 3
triggers, ENABLE/FORCE y las 2 policies. sha256 de `migration.sql` =
`5614da9c2afdf70b28a94d9a5c4c47c885e558120dccc5228134b822819f3cc3`.
**Locks (todos hasta el COMMIT):** **ACCESS EXCLUSIVE** sobre `PatientFile` (ADD COLUMN, único, FK y el UPDATE de G1),
**SHARE ROW EXCLUSIVE** sobre `Tenant`, `Patient`, `Practitioner`, `ClinicalNote` y `TreatmentProgram` (FKs de las
tablas nuevas), **ACCESS EXCLUSIVE** sobre `Session` (ADD COLUMN + CHECK + FK, el UPDATE de G4 y el trigger), **SHARE**
sobre `Booking` (el índice, sin CONCURRENTLY: Prisma corre la migración en una tx, PA-7) y **ACCESS EXCLUSIVE** sobre
`PatientExerciseShare` (el CHECK, que recorre la tabla). Mientras corre (segundos con el volumen de TMP) no se pueden
crear ni mover turnos, ni cargar sesiones, archivos o fichas: **fuera del horario del turnero** (el turnero público
también escribe `Booking`). `pre.activity.locks` mira además `PatientFile`, `Session` y `ClinicalNote`.
**Si cae por `lock_timeout` (`55P03`) o por deadlock (`40P01`):** la tx vuelve atrás ENTERA (no queda nada a medias:
ni columnas, ni tablas, ni backfills) y Prisma la deja como fallida (P3009). Entonces: `npm run db:prod:precheck --
--pre` otra vez (mirá `pre.activity.locks` / `pre.activity.longTx`: quién tenía el lock) → `migrate resolve
--rolled-back 20261114120000_bc_hc_por_registro` (§2.4) → reintentar `db:prod:deploy` en un horario sin uso. Sin backup
nuevo (no cambió nada).
**Orden, sin saltear:** `db:prod:precheck -- --pre` → **mensaje a TMP** → `db:prod:backup` → `db:prod:deploy` →
`db:prod:precheck -- --post` (inmediatamente) → push del código de BC2 (misma ventana) → QA «HCR» con usuarios de TMP. Con
`KINESOFT_CONFIRM_PROD=<ref>` delante de los dos precheck y el `pg_dump` ≥ 17 en el PATH.
1. **Precheck** (`--pre`, solo lectura). Gates (FAIL frena): `pre.state.M32` PASS «pendiente»; `pre.M32.absent` PASS;
   `pre.M32.lastMigration` PASS («última = 20261113120000_bc_ejercicios», o la anterior a la primera pendiente);
   `pre.M32.targets` PASS (los 5 destinos de FK compuesta, `app_current_tenant_id()`, `gen_random_uuid()` y el md5 del
   guard de M27 = `3ad298a29db9125dbc126a950df19d1e`); **`pre.M32.revokedWithCode` = 0** y **`pre.M32.summaryLengths` = 0**.
   Informativos (PASS con los números: **copialos**, el `--post` los vuelve a contar): `pre.M32.sessionTenant` (se espera 0;
   WARN si no), **R1** `pre.M32.R1.shares` (PatientShare → grants AUTHOR esperados y por qué no los demás), **R2**
   `pre.M32.R2.lostRoots` (los números del mensaje a TMP), **R3** `sharedView`, **R4** `files`, **R5** `summaries`, **R6**
   `legacyPlans`, **R7** `substitutes`, **R8** `foreignDiagnosis`, **R9** `departed` (candidatos a custodia).
   - **`pre.M32.revokedWithCode` > 0:** NO se arregla desde la app (el guard de M27 congela todo lo revocado). Decide
     Martin: **(a)** limpiar esos links con el trigger apagado un instante, en UNA tx con el owner (los ids los da el
     precheck; es un dato que ya no se ve: el resolver público pide `revokedAt IS NULL`):
     ```sql
     BEGIN;
     ALTER TABLE "PatientExerciseShare" DISABLE TRIGGER "PatientExerciseShare_guard";
     UPDATE "PatientExerciseShare" SET "publicCode" = NULL, "publicCodeIssuedAt" = NULL
      WHERE "revokedAt" IS NOT NULL AND "publicCode" IS NOT NULL;      -- = el número del precheck
     ALTER TABLE "PatientExerciseShare" ENABLE TRIGGER "PatientExerciseShare_guard";
     COMMIT;
     ```
     o **(b)** sacar el CHECK de M32 (cambia el checksum: va con un commit nuevo y su `post.M32.checks` ajustado).
   - **`pre.M32.summaryLengths` > 0:** acortar el texto de esas fichas (ids en el precheck) antes del deploy.
   A mano (solo lectura):
   ```sql
   SELECT to_regclass('public."ClinicalAccessGrant"'), to_regclass('public."PatientClinicalSummary"');   -- NULL, NULL
   SELECT count(*) FROM "PatientExerciseShare" WHERE "revokedAt" IS NOT NULL AND "publicCode" IS NOT NULL;   -- 0
   SELECT count(*) FROM "Patient" WHERE char_length(notes) > 4000 OR char_length("diagnosisTitle") > 80
       OR char_length("diagnosisNote") > 2000;                                                               -- 0
   SELECT count(*) FROM "PatientShare";                                       -- = R1 total (el --post da el mismo)
   SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
    ORDER BY finished_at DESC LIMIT 1;   -- 20261113120000_bc_ejercicios (o la anterior a la primera pendiente)
   ```
2. **Mensaje a TMP, ANTES del deploy** (lo manda Martin; completar con R2 por profesional —id → nombre lo pone Martin,
   el precheck nunca imprime nombres— y con R3 si tienen «Consultorio común»):
   > Hola. Esta noche, fuera del horario de turnos, actualizamos Consultorio Online. Cambia quién ve la historia clínica:
   > - **La historia clínica es de quien la escribe.** Cada profesional ve sus fichas, archivos y notas; las de otro
   >   profesional, solo si se las comparte.
   > - **El Titular deja de ver la historia clínica de los demás** (sigue viendo los datos de todos los pacientes:
   >   contacto, cobertura y turnos). Hoy, por ejemplo: [R2 por profesional: «Fulano deja de ver N fichas de M pacientes»].
   > - **Lo que ya compartieron sigue compartido:** si alguien tenía compartido un paciente, sigue viendo la historia
   >   clínica del profesional a cargo de ese paciente (la de otros profesionales, solo si se la comparten).
   > - **Cada profesional a cargo deja de ver lo que otros escribieron de sus pacientes**, salvo que se lo compartan.
   > - **«Todo el consultorio» ahora comparte solo los datos de los pacientes**, no la historia clínica.
   > - Para que otro profesional vea tu historia clínica de un paciente: en el paciente, «Compartir mi historia clínica
   >   con…»; o una ficha o un archivo solo, con «Quién la ve» → «Compartida con…».
   > - En los planes, quien reemplaza al profesional del plan carga su sesión y queda «Pendiente de confirmar» hasta que la
   >   confirma el responsable del plan.
   > - Si un profesional deja de atender, el Titular puede pasar su historia clínica a otro profesional (sin verla).
   > - No se borra nada: el export completo del consultorio sigue teniendo toda la historia clínica.
   > Cualquier duda, escribime.
3. **Backup:** `npm run db:prod:backup`.
4. **Deploy de la migración** (fuera del horario del turnero; turnero y agenda sin uso): `npm run db:prod:deploy`
   (aplica M32, o las pendientes en orden: M32 queda última) → `npm run db:prod:status` → «Database schema is up to
   date!». Entre el deploy y el push nadie comparte ni deja de compartir pacientes ni carga fichas (el código viejo
   escribe `PatientShare` y `Patient.notes/diagnosis*`, no los grants ni los resúmenes: lo detecta el `--post`).
5. **Postcheck** (`--post`, inmediatamente): PASS en `post.migrate.status`, `post.migrate.checksums` (M12..M32),
   `post.grants.app` (las 2 tablas nuevas para `kinesoft_app` / `kinesoft_service`), `post.M32.objects`,
   `post.M32.columns`, `post.M32.checks` («9 CHECK validados · definiciones = las del SQL de M32 · las 2 tablas con sus 6
   CHECK y ninguno de más»), `post.M32.fks` (14, exactas), `post.M32.indexes` («20 índices válidos y exactos; 9 únicos; 8
   parciales»), `post.M32.triggers`, `post.M32.functions` (md5 `19ae10fce7c359096467f7d53d2f868f` y
   `31240be8e592f0c730a6cee1c32976d8`, INVOKER), `post.M32.rls` y `post.M32.revokedWithCode` («0 · CHECK validado»), y
   **`post.M32.backfill`**: fila por fila sobre lo que existía al aplicar M32 (cada PatientShare con su grant, cada ficha
   con texto con su resumen y el mismo texto, cada archivo y cada sesión con el autor de la regla); los totales tienen que
   ser los de R1 / R5 / R4 (ramas 1-3) / R7 del `--pre`. **FAIL** = el backfill no es el del repo o algo cambió después del
   deploy: no pushees, pegá la salida. **WARN** «grants vivos sin su PatientShare» = alguien dejó de compartir con el código
   viejo: revocalos (`revokedAt`, `revokedByUserId`, `revokeReason = 'MANUAL'`; nunca DELETE). Como en M24..M31, las
   definiciones se comparan contra el texto del Postgres 16 del Docker. A mano:
   ```sql
   SELECT conname, convalidated FROM pg_constraint
    WHERE conrelid IN ('"ClinicalAccessGrant"'::regclass, '"PatientClinicalSummary"'::regclass)
       OR conname IN ('Session_clinical_author_check','Session_clinical_confirm_check',
                      'PatientExerciseShare_revoked_no_code_check','PatientFile_author_tenant_fkey',
                      'Session_clinicalAuthor_fkey','Session_clinicalConfirmedBy_fkey') ORDER BY 1;  -- 25 filas (con las 2 PK), todas t
   SELECT tgname, tgenabled FROM pg_trigger WHERE NOT tgisinternal
      AND tgrelid IN ('"ClinicalAccessGrant"'::regclass, '"Session"'::regclass);                     -- 3 filas, O
   SELECT source, scope, count(*) FROM "ClinicalAccessGrant" GROUP BY 1, 2;   -- PATIENT_SHARE/AUTHOR = R1
   SELECT source, count(*) FROM "PatientClinicalSummary" GROUP BY 1;          -- M32_BACKFILL = R5
   SELECT count(*) FROM "PatientFile" WHERE "authorPractitionerId" IS NOT NULL;                        -- R4 ramas 1-3
   SELECT count(*), count("clinicalConfirmedAt") FROM "Session" WHERE "clinicalAuthorPractitionerId" IS NOT NULL; -- R7
   SELECT checksum FROM _prisma_migrations WHERE migration_name = '20261114120000_bc_hc_por_registro';
   -- 5614da9c2afdf70b28a94d9a5c4c47c885e558120dccc5228134b822819f3cc3
   ```
6. **Push** (Martin) del código de BC2 **en la misma ventana**, apenas el `--post` da PASS (HCR-MIG-H5). Antes del push:
   decidir la 2FA obligatoria del export completo (AUDIT «Ronda BC2», ZA-8; si se acepta, sumarla al mensaje del paso 2)
   y excluir del commit el `Screenshot …png` suelto de la raíz (ZG-4). Nada en Supabase ni en Vercel **por M32**.
7. **QA «HCR»** con usuarios de TMP (QA.md, lo escribe DOC).
8. **Rollback:** revertir el código sin tocar M32 (el código viejo ignora las tablas y columnas nuevas y sigue leyendo
   `PatientShare` y `Patient.notes/diagnosis*`, que M32 no tocó). ⚠️ Lo que el código viejo **no** ve: los grants creados
   después del push (vuelve el modelo de antes: Titular y «Consultorio común» ven todo), los resúmenes escritos por autor
   después del push (el viejo lee los congelados de `Patient`) y las confirmaciones de suplente. Sacar M32 = migración nueva
   con DROP de las 2 tablas (el trigger rechaza TRUNCATE y DELETE: hay que dropear el trigger antes), las 7 columnas, los
   CHECK, los índices y las 2 funciones: **pierde los permisos y los resúmenes por autor**; no se hace sin backup y sin
   decisión de Martin.

**M33 en prod (AUS-MIG, BC3 · cargos por ausencia + 4B de F2, 14-nov; ADR-048).**

> En prod desde el 16-nov (push único M25…M33b).

⚠️ **Migración nueva**
(`20261115120000_bc_cargos_ausencia`, sola en su ola W0; rama `dev-bloque-c`). **Aditiva, con un backfill chico (4B).**
Compatible con el código de prod previo: nadie lee lo nuevo, las columnas nacen NULL y el trigger del rastro le estampa
`cancelSource = 'UNKNOWN'` a lo que cancele el código viejo (el CHECK queda satisfecho): **el rollback de código es seguro**.
**Va después de M32** (lo frena `pre.M33.lastMigration` si no), **fuera del horario del turnero** (ACCESS EXCLUSIVE sobre
`Booking` y después sobre `OnlineCharge` hasta el COMMIT) y con **`pre.M33.liveHolds` = 0**. Si M25..M32 ya están en prod,
va sola en su `db:prod:deploy`; si no, al final del mismo («… → M32 → M33»). Diseño: `wip-20/bc-design-aus.md` §B + contratos
C-AUS1..10 y C-4B. Objetos:
- **Rastro de cierre en `Booking`** (`cancelledAt`, `cancelledByUserId`, `cancelSource`, `noShowAt`, `noShowByUserId`): la
  HORA la pone la base (trigger **`Booking_close_stamp`**, BEFORE UPDATE OF `status` + las 5 columnas, **con WHEN**;
  `booking_close_stamp()` con `clock_timestamp()`), la fuente y quién los pone cada camino en el MISMO UPDATE (sin fuente →
  `UNKNOWN`). Sin transición de estado el rastro no se mueve (el trigger restaura lo de antes, también a mano); reactivar lo
  limpia. CHECK `Booking_close_trail_check` (fuentes STAFF | PATIENT_PORTAL | PATIENT_LINK | BLOCK | PLAN | ARCHIVE |
  HOLD_LAPSED | UNKNOWN). Es el **SEGUNDO trigger de `Booking`** (el otro es `Booking_import_autoassign` de M30, AFTER … OF
  `"patientId"`: no comparten columnas; el resync de la seña del webhook no toca `status`, así que no dispara el nuevo).
  **Sin backfill:** los cerrados de antes quedan con el rastro NULL (Reportes: «Se registran desde <fecha>»).
- **4B de F2 en `Booking`** (`copagoInsurerAt`, `copagoInsurerById`, `copagoInsurerCents`, `insurerPaidCents`): marca «A cargo
  de la OS», el copago que tomó la OS y lo que pagó de verdad al confirmar (NULL = el arancel, como hoy). 2 CHECK. **Backfill**
  desde el audit de 3A (el último `booking.copago.insurer_defer` sin un `insurer_undefer` posterior, con `copagoCents = 0`,
  paciente y sin `insurerPaidAt`), calculado en una tabla temporal ANTES de tomar `Booking`, sin mover `updatedAt`. Con
  `SET LOCAL row_security = off` (molde M5/plans_booking_link): un rol sin BYPASSRLS falla fuerte en vez de marcar 0 en silencio.
- **`PractitionerBookingPolicy`** (por tenant, ENABLE + FORCE + policy): plazos para cancelar / reprogramar y seña POR
  PROFESIONAL; NULL = hereda (los plazos de `Tenant`; la seña de `BookingPaymentPolicy` EN BLOQUE). 2 CHECK (topes de M27 y
  seña «todo o nada»), FK compuesta al profesional del consultorio.
- **`AbsenceFeeRule`** (por tenant, ENABLE + FORCE + policy): la multa versionada, una vigente por consultorio y una por
  profesional (únicos PARCIALES). Trigger `AbsenceFeeRule_guard` + `_no_truncate` (`absence_fee_rule_guard()`): **solo se
  cierra, nunca se borra** (también al owner). **Nace apagada: sin fila no hay multa.**
- **`BookingFee`** (por tenant, ENABLE + FORCE + policy): el cargo. Un vivo por turno (único PARCIAL), FK compuesta al
  `Booking` del MISMO paciente, monto/regla/seña aplicada inmutables, transiciones válidas en la base y **nunca se borra**
  (`booking_fee_guard()` + `BookingFee_guard` / `_no_truncate`); el turno tiene que estar cerrado con el motivo del cargo, no
  ser de plan y ser del profesional del cargo; perdonar conserva el rastro del cobro y perdonar un pendiente no inventa uno.
- **`OnlineCharge."feeId"`**: el link de pago de un cargo (LINK + FREE + sin turno, sin plan, **nunca imputable**: CHECK
  `OnlineCharge_fee_shape_check`), FK simple + compuesta al cargo del mismo paciente, un link vivo por cargo (único PARCIAL).
  **`online_charge_guard()` reemplazada** con el cuerpo de M28 LITERAL + `"feeId"` (identidad, validación del cargo al INSERT y
  «fee-applied»: lo pagado de antemano que consume un cargo vivo no se imputa a otro turno).
Drift aceptado (si `migrate dev` / `migrate diff` los propone borrar, no se acepta): las FKs compuestas
`BookingFee_booking_tenant_patient_fkey` y `OnlineCharge_fee_tenant_patient_fkey` (es lo único que `migrate diff
--from-schema-datasource … --to-schema-datamodel` propone por M33), los 9 parciales, los 15 CHECK, las 4 funciones, los 5
triggers, ENABLE/FORCE y las 3 policies. sha256 de `migration.sql` =
`34f364650b8b0d7c37b7247968ad11a104e4429317e003d7cd04e557b6890eb1`. md5 (Docker, 14-nov): `online_charge_guard`
`f2e373694617d993bb31824a7f1f3b72` (antes: M28 `ddcd83cd52ae33d928347750557def83`), `booking_close_stamp`
`d34729a1caa0a9724db55301506bf964`, `absence_fee_rule_guard` `1637e057e0470a9fb264f0f61b78a325`, `booking_fee_guard`
`4ef2180ff59f57986472f690dd2090a9`.
**Locks (todos hasta el COMMIT, en este orden):** (0) ACCESS SHARE sobre `AuditEvent` (la tabla temporal del backfill, ANTES
de Booking: no se lee el audit con Booking bloqueado) → (1) **ACCESS EXCLUSIVE sobre `Booking`** (ADD COLUMN solo catálogo,
UN recorrido para los 3 CHECK, 2 índices parciales, el trigger y el backfill de pocas filas) → (2) SHARE ROW EXCLUSIVE sobre
`Tenant` y `Practitioner` (FKs de las 3 tablas nuevas) → (3) **ACCESS EXCLUSIVE sobre `OnlineCharge`** (DESPUÉS de Booking: el
orden del webhook, Booking FOR UPDATE → OnlineCharge). Mientras corre (segundos con el volumen de TMP) no se pueden crear,
mover ni cerrar turnos, ni procesar un webhook de MP: **fuera del horario del turnero**, sin reservas pagándose
(`pre.M33.liveHolds` = 0) y con `pre.activity.locks` / `pre.activity.longTx` limpios (miran además `AuditEvent`).
**Si cae por `lock_timeout` (`55P03`) o por deadlock (`40P01`):** no existe un orden sin ciclos con todos los caminos (el cron
que anula cobros dispara el resync de `Booking` al revés), así que un 40P01 se trata igual que un 55P03: la tx vuelve atrás
ENTERA (no queda nada a medias: ni columnas, ni tablas, ni el trigger, ni el backfill) y Prisma la deja como fallida (P3009).
Entonces: `npm run db:prod:precheck -- --pre` otra vez (mirá `pre.activity.locks` / `pre.activity.longTx` / `pre.M33.liveHolds`:
quién tenía el lock) → `migrate resolve --rolled-back 20261115120000_bc_cargos_ausencia` (§2.4) → reintentar
`db:prod:deploy` en un horario sin uso y sin reservas pagándose. Sin backup nuevo (no cambió nada).
**Verificada en el gate de BC3 (ZG, 14-nov), contra el Docker local:**
- `migrate deploy`: 60, nada pendiente.
- `prod-precheck --post` (tx READ ONLY): 136 PASS · 0 WARN · 0 FAIL · 1 SKIP (Data API, local), con todos los
  `post.M33.*` en PASS.
- Los 4 md5 de arriba = `EXPECTED_MD5`.
- sha256 del archivo = checksum de `_prisma_migrations` = `PENDING_MIGRATIONS` de `prod-precheck-core` (`34f36465…eb1`).

**Fuera de M33, a decidir por Martin (AUDIT «Ronda BC3» §H):** `Booking_reject_import_undone` + el índice de
REP-PERF-1 (H-1: es la migración de BC1 diferida al cierre del Bloque C) y el guard del autor clínico (H-2). Los bloques
SQL están listos en `wip-20/bc-design-aus.md` §H. Si se aprueban, van en una **M33b** nueva, después de M33 en el mismo
`db:prod:deploy`, con su precheck: H-1 suma un tercer trigger en `Booking`, y `pre/post.M33.bookingTriggers` tiene que
aceptarlo. **Nunca** se edita M33.
**Orden, sin saltear:** `db:prod:precheck -- --pre` → `db:prod:backup` → `db:prod:deploy` (fuera del horario del turnero) →
`db:prod:precheck -- --post --f2-deferred=<n>` (inmediatamente) → push del código de BC3 → **mensaje a TMP** → cada
profesional configura plazo, seña y multa (o hereda). Con `KINESOFT_CONFIRM_PROD=<ref>` delante de los dos precheck y el
`pg_dump` ≥ 17 en el PATH.
1. **Precheck** (`--pre`, solo lectura). Gates (FAIL frena): `pre.state.M33` PASS «pendiente»; `pre.M33.absent` PASS;
   `pre.M33.lastMigration` PASS («última = 20261114120000_bc_hc_por_registro», o la anterior a la primera pendiente);
   **`pre.M33.md5`** PASS (`online_charge_guard` = `ddcd83cd52ae33d928347750557def83` de M28 —o el de M26 / M18 si van en el
   mismo deploy— y `booking_import_autoassign` = `bd59bfc8a42c1d0fbb6dc305f36e048f` de M30: M33 copia el cuerpo de M28 literal
   y un parche a mano se perdería); **`pre.M33.bookingTriggers`** PASS (`Booking` tiene SOLO `Booking_import_autoassign`);
   `pre.M33.targets` PASS (`Booking_id_tenantId_patientId_key`, `Practitioner_id_tenantId_key`, `app_current_tenant_id()` y el
   enum `BookingPaymentMethod`); **`pre.M33.liveHolds`** PASS («ninguna»; WARN = esperá y repetí). Informativos (PASS con el
   número: **anotalos**): **`pre.M33.f2Deferred`** (turnos que el backfill marca «A cargo de la OS»; va al `--post` como
   `--f2-deferred=<n>`) y `pre.M33.closedRows` (cancelados y ausentes de antes, sin rastro).
   A mano (solo lectura):
   ```sql
   SELECT md5(p.prosrc) FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace
    WHERE s.nspname = 'public' AND p.proname = 'online_charge_guard';          -- ddcd83cd52ae33d928347750557def83 (M28)
   SELECT t.tgname FROM pg_trigger t WHERE t.tgrelid = '"Booking"'::regclass AND NOT t.tgisinternal ORDER BY 1;
                                                                               -- solo Booking_import_autoassign
   SELECT to_regclass('public."BookingFee"'), to_regclass('public."AbsenceFeeRule"'),
          to_regclass('public."PractitionerBookingPolicy"');                  -- NULL, NULL, NULL
   SELECT count(*) FROM "Booking" WHERE status = 'PENDING' AND "idempotencyKey" LIKE 'pub:%'
      AND "createdAt" > (now() AT TIME ZONE 'UTC') - interval '25 minutes';  -- 0
   SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
    ORDER BY finished_at DESC LIMIT 1;   -- 20261114120000_bc_hc_por_registro (o la anterior a la primera pendiente)
   ```
2. **Backup:** `npm run db:prod:backup`.
3. **Deploy de la migración** (fuera del horario del turnero; turnero, agenda y Sala sin uso): `npm run db:prod:deploy`
   (aplica M33, o las pendientes en orden: M33 queda última) → `npm run db:prod:status` → «Database schema is up to date!».
4. **Postcheck** (`--post --f2-deferred=<el del paso 1>`, inmediatamente): PASS en `post.migrate.status`,
   `post.migrate.checksums` (M12..M33), `post.grants.app` (las 3 tablas nuevas para `kinesoft_app` / `kinesoft_service`),
   `post.md5.online_charge_guard` (`f2e37369…`, agrupado en M33), `post.M18.checks` («28 CHECK validados»: +1 por el de
   `feeId`), `post.M28.depositDrift`, y los de M33: `objects`, `columns`, `checks` («15 CHECK validados · definiciones = las
   del SQL de M33 · las 3 tablas con sus 11 CHECK y ninguno de más»), `fks` (11, exactas), `indexes` («23 índices válidos y
   exactos; 11 únicos; 9 parciales»), `triggers`, **`bookingTriggers`** (exactamente `Booking_close_stamp` y
   `Booking_import_autoassign`, el de M33 con WHEN), `functions` (los 4 md5 de arriba, INVOKER), `rls`, **`closeTrail`** (0),
   **`f2Backfill`** (cada marca sale del audit de 3A y el total = `--f2-deferred`) y **`depositDrift`** («0 turnos con
   drift»: reemplazar el guard no tocó la seña). **FAIL** = no pushees, pegá la salida. A mano:
   ```sql
   SELECT t.tgname FROM pg_trigger t WHERE t.tgrelid = '"Booking"'::regclass AND NOT t.tgisinternal ORDER BY 1;
                                                    -- Booking_close_stamp, Booking_import_autoassign
   SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
    WHERE relname IN ('PractitionerBookingPolicy','AbsenceFeeRule','BookingFee');          -- 3 filas t, t
   SELECT count(*) FROM "Booking" WHERE "copagoInsurerAt" IS NOT NULL;                     -- = pre.M33.f2Deferred
   SELECT count(*) FROM "Booking"
    WHERE ("status" <> 'CANCELLED' AND ("cancelledAt" IS NOT NULL OR "cancelSource" IS NOT NULL))
       OR ("status" <> 'NO_SHOW' AND "noShowAt" IS NOT NULL);                              -- 0
   SELECT checksum FROM _prisma_migrations WHERE migration_name = '20261115120000_bc_cargos_ausencia';
   -- 34f364650b8b0d7c37b7247968ad11a104e4429317e003d7cd04e557b6890eb1
   ```
   Entre el deploy y el push el código viejo cancela con `cancelSource = 'UNKNOWN'` (Reportes lo cuenta como cancelación del
   consultorio, D-AUS-21) y no escribe nada de lo demás: no hace falta la misma ventana que M32, pero conviene.
5. **Push** (Martin) del código de BC3. Nada en Supabase ni en Vercel **por M33**.
6. **Mensaje a TMP** (lo manda Martin, después del push; §34.7 BC3):
   > Hola. Actualizamos Consultorio Online con cargos por ausencia y plazos por profesional:
   > - **La multa por ausencia o cancelación tarde arranca apagada.** Cada profesional (o el Titular para el consultorio) la
   >   prende en Configuración / Mi agenda: monto fijo o un % del precio, por ausente y/o por cancelación tarde. Vale solo para
   >   los turnos que se den desde que se prende.
   > - **El diálogo lo contesta quien marca:** al marcar «Ausente» o cancelar tarde, la app pregunta «¿Cobrar cargo por
   >   ausencia de $X?». Si se cierra sin contestar, no se cobra.
   > - **Perdonar o generar el cargo** queda para el profesional del turno o el Titular, hasta 30 días después.
   > - **Con Mercado Pago:** al paciente le llega un link por mail y puede pagarlo desde el portal; si no paga, queda «por
   >   cobrar» y Recepción lo ve.
   > - **El portal ya no deja cancelar tarde sin penalidad:** fuera de plazo, si no hay seña ni multa, le ofrece escribirles por
   >   WhatsApp; si hay seña o multa, le dice cuánto pierde antes de «Cancelar igual».
   > - **Plazos y seña ahora pueden ser por profesional** (si no se cambian, siguen los del consultorio).
   > - **Las cancelaciones tardías se cuentan desde hoy** en Reportes.
   > Cualquier duda, escribime.
7. **Cada profesional configura** plazo, seña y multa (o hereda del consultorio). Después, [QA «BC3»](QA.md) con los
   usuarios de TMP (en TMP solo mirar; lo que escribe, en el consultorio de QA).
8. **Rollback:** revertir el código sin tocar M33 (el código viejo ignora las tablas y columnas nuevas; el trigger le estampa
   `UNKNOWN` a lo que cancele y el guard nuevo acepta todo lo que aceptaba el de M28: `feeId` NULL). ⚠️ Lo que el código viejo
   **no** ve: los cargos (siguen en `BookingFee`, sin cobrar ni perdonar desde la app), los plazos y la seña por profesional
   (vuelve la del consultorio) y la marca 4B (vuelve el «arancel resuelto al leer»). Sacar M33 = migración nueva con DROP del
   trigger de Booking, las 3 tablas (los guards rechazan TRUNCATE y DELETE: hay que dropear sus triggers antes), las 10
   columnas, los CHECK, los índices y las funciones, y volver a crear el guard de M28: **pierde los cargos y el rastro**; no
   se hace sin backup y sin decisión de Martin.

**M34+M35 en prod (ARC-MIG, BC4 · Archivados, 14-nov; ADR-050).**

> En prod desde el 16-nov (push único M25…M33b).

⚠️ **Dos migraciones nuevas**
(`20261116120000_bc_archivados` = M34 y `20261116130000_bc_archivados_unicos` = M35, solas en su ola W0; rama
`dev-bloque-c`, commit `b1ca7f9`; en prod desde el 16-nov). **M34 es aditiva; M35 NO** (4 `DROP INDEX`, la excepción a «todo aditivo» aprobada en el plan §34.8, como el
DROP de M30). Diseño: `wip-20/bc-design-arc.md` §B + C-ARC1..12. **Van después de M33** (las frenan `pre.M34.lastMigration`
/ `pre.M35.lastMigration` si no), **juntas en el mismo `db:prod:deploy`** (… → M33 → M34 → M35), **fuera del horario del
turnero**, y con **`pre.M35.collisions` = 0**.
Compatible con el código de prod previo: el código viejo no lee ni escribe nada nuevo (columnas NULL), sigue borrando en duro
(no hay triggers de DELETE: D-ARC-20) y los únicos nuevos son MÁS permisivos (solo vivos) que los que reemplazan: **el
rollback de código es seguro**. Los únicos CHECK que el código viejo podría violar exigen un archivado, que solo crea el
código nuevo (§G-6). Objetos:
- **M34 · 25 columnas** (todas NULL, sin DEFAULT: ADD COLUMN solo de catálogo): `archivedAt` + `archivedByUserId` en
  `Booking`, `PatientFile`, `Service`, `Insurer`, `Condition`, `ScheduleException` y `Membership`; `archivedByUserId` en
  `Patient`, `PlanTemplate`, `Exercise` y `TenantDiagnosis` (ya tenían `archivedAt`); `Patient.portalUnlinkedUserId/At` (el
  desvínculo del portal CON rastro); `TimeBlock.deletedByUserId`; `UserProfile.archivedAt/archivedReason`;
  `PatientUserProfile.archivedAt`; `PatientUserAddress.archivedReason`.
- **M34 · 7 CHECK «archivado ⇒ apagado»** (C-ARC4; los lectores que ya miran `status` / `active` / `disabledAt` no cambian):
  `Booking_archived_check` (archivado ⇒ CANCELLED; **NOT VALID** en M34, solo catálogo sobre la tabla caliente),
  `Insurer_archived_check` (⇒ inactiva y no «Particular»), `Membership_archived_check` (⇒ `disabledAt`),
  `Condition_archived_check` (solo la propia), `UserProfile_archived_check` (⇒ deshabilitada y con motivo `portal_self` |
  `platform`; **con COALESCE**, ARC-MIG-H1), `PatientUserAddress_archivedReason_check` (motivo ⇒ archivado, `user` |
  `account`) y `Patient_portal_unlinked_check` (el par juntos o ninguno).
- **M35 · VALIDATE** de `Booking_archived_check` (SHARE UPDATE EXCLUSIVE: recorre `Booking` sin frenar lecturas ni
  escrituras) y **los 4 únicos parciales** (un vivo por clave; el archivado no ocupa): `Patient_tenantId_documentId_live_key`
  (DNI crudo, D-IMP-5), `Insurer_tenantId_name_live_key`, `ScheduleException_practitionerId_date_live_key` y
  `ScheduleException_tenantId_date_tenantwide_live_key`, **cada uno creado ANTES del DROP de su total** en la misma tx. Sin
  `IF EXISTS` a propósito: si un total no existe, prod no es lo que el runbook supone y la tx cae entera.
- **Quedan TOTALES a propósito:** `Membership_userId_tenantId_key` (reinvitar reusa la fila) y `UserProfile_email_key`
  (D-ARC-16). Sin índice nuevo en `Booking` (D-ARC-21), sin triggers, funciones, tablas, policies ni GRANT nuevos.
Drift aceptado (si `migrate dev` / `migrate diff` los propone borrar, no se acepta): los 7 CHECK y los 4 parciales (en
`schema.prisma` ya no hay `@@unique([tenantId, documentId])` en `Patient` ni `@@unique([tenantId, name])` en `Insurer`;
bloque «BC4 M34/M35: DRIFT ACEPTADO» al final). Hoy `migrate diff --from-schema-datasource … --to-schema-datamodel` no
propone nada por M34/M35.
**Es de UNA vía:** apenas exista un archivado con el mismo DNI, nombre o día que un vivo, volver a los totales da 23505. Es
lo pedido (§34.8).
**Locks (hasta el COMMIT de cada una):** M34: ACCESS EXCLUSIVE sobre `Patient` → `Booking` (el orden de la app al dar un
turno) → las 13 frías (`PatientFile`, `Service`, `Insurer`, `Condition`, `PlanTemplate`, `Exercise`, `TenantDiagnosis`,
`ScheduleException`, `TimeBlock`, `Membership`, `UserProfile`, `PatientUserProfile`, `PatientUserAddress`); todo catálogo
salvo los CHECK validados sobre columnas recién creadas (todo NULL, recorren tablas chicas). `UserProfile` se lee en cada
request: son milisegundos. M35: SHARE UPDATE EXCLUSIVE sobre `Booking` (el VALIDATE, primero) → SHARE + ACCESS EXCLUSIVE sobre
`Patient` → `Insurer` → `ScheduleException` (CREATE UNIQUE INDEX + DROP INDEX; el recorrido de `Booking` no corre con
`Patient` tomado). `lock_timeout` 5 s en las dos.
**Si M35 cae por `lock_timeout` (`55P03`) o por deadlock (`40P01`)** (lo más probable de las dos: es la que recorre `Booking`
y toma `Patient`): **M34 queda aplicada** (es su propia tx) y M35 vuelve atrás ENTERA (los 4 totales siguen, ningún parcial
existe, el CHECK de Booking sigue NOT VALID: todo coherente). Prisma deja M35 como fallida (P3009). Entonces:
`npm run db:prod:precheck -- --pre` otra vez (ahora `pre.state.M34` = «ya aplicada», `pre.M35.lastMigration` = «última =
20261116120000_bc_archivados», `pre.M35.oldUniques` PASS con «Booking_archived_check presente», `pre.M35.collisions` = 0
contando solo vivos; mirá `pre.activity.locks` / `pre.activity.longTx`: quién tenía el lock) → `npx prisma migrate resolve
--rolled-back 20261116130000_bc_archivados_unicos` (con el `.env.prod.local`, §2.4) → reintentar `npm run db:prod:deploy` (aplica
SOLO M35) en un horario sin uso. Sin backup nuevo (M35 no cambió nada). Si la que cae es **M34**, lo mismo con su nombre: la
tx vuelve atrás entera y M35 no llegó a correr.
**Si M35 cae por `23505`** (P3018 al crear un parcial): hay dos VIVOS repetidos en esa clave (no debería: el total lo
impedía; `pre.M35.collisions` lo cuenta). Nada quedó a medias: resolvé el choque desde la app (unificar fichas / renombrar la
obra social / editar la excepción), `migrate resolve --rolled-back`, `--pre` y reintentar.
**Verificada en ARC-MIG (14-nov), contra el Docker local:**
- `migrate deploy`: 62, nada pendiente.
- Objeto por objeto con psql: las 25 columnas (TEXT / TIMESTAMP(3), NULL, sin DEFAULT), los 7 CHECK (`convalidated` = true
  después de M35), los 4 parciales (`indisunique`, `indisvalid`, def exacta) y los 4 totales ausentes, `Booking` con
  exactamente `Booking_close_stamp` y `Booking_import_autoassign`, RLS / policies / GRANT de las 15 tablas sin cambios.
- `[ARC-MIG1..14]` en los 3 roles: un archivado libera el único y un vivo sigue chocando (DNI, nombre y día), restaurar con un
  vivo → 23505, archivar un turno vivo / reactivar un archivado → 23514, el código viejo inserta, cancela, reactiva,
  deshabilita y borra como antes.
- `prod-precheck --post`: `post.M34.objects`, `columns`, `checks` («7 CHECK validados · definiciones = las del SQL de M34»),
  `bookingTriggers`; `post.M35.uniques`, `validated`, `invariants` (0) y `collisions` (0), todos PASS.
- sha256 = checksum de `_prisma_migrations` = `PENDING_MIGRATIONS`: M34 `bdb0a534…312fe`, M35 `dc31f084…701f7`.
- Re-verificada en el gate ZG de BC4 (14-nov): `migrate deploy` sin pendientes (62) y `--post` contra el Docker 144 PASS ·
  0 FAIL · 1 SKIP (Data API: no es Supabase), con todos los `post.M34.*` / `post.M35.*` en PASS.
**Orden, sin saltear:** `db:prod:precheck -- --pre` → `db:prod:backup` → `db:prod:deploy` (M34 y M35, fuera del horario del
turnero) → `db:prod:precheck -- --post` (inmediatamente) → push del código de BC4 → mensaje a TMP. Con
`KINESOFT_CONFIRM_PROD=<ref>` delante de los dos precheck y el `pg_dump` ≥ 17 en el PATH.
1. **Precheck** (`--pre`, solo lectura). Gates (FAIL frena): `pre.state.M34` y `pre.state.M35` PASS «pendiente»;
   `pre.M34.absent` PASS (ninguna de las 25 columnas ni de los 7 CHECK); `pre.M34.lastMigration` PASS («última =
   20261115120000_bc_cargos_ausencia», o la anterior a la primera pendiente); `pre.M35.lastMigration` PASS (ídem; «M34 → M35
   van juntas»); **`pre.M35.oldUniques`** PASS (los 4 totales existen con EXACTAMENTE su definición y ningún parcial existe);
   **`pre.M35.collisions`** PASS («0 choques en los 4 únicos nuevos»; un FAIL nombra la clave y cuántos grupos: resolvelo
   desde la app ANTES). Informativo (anotalo): `pre.M34.info` (obras sociales inactivas —quedan «Inactivas», no pasan a
   Archivados, D-ARC-8—, pacientes archivados, y el total de turnos que recorre el VALIDATE). Y `pre.activity.locks` /
   `pre.activity.longTx` limpios (miran las 15 tablas).
   A mano (solo lectura):
   ```sql
   SELECT c.relname, pg_get_indexdef(i.indexrelid) FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE c.relname IN ('Patient_tenantId_documentId_key','Insurer_tenantId_name_key',
                        'ScheduleException_practitionerId_date_key','ScheduleException_tenantId_date_tenantwide_key');
   -- 4 filas: ("tenantId", "documentId") · ("tenantId", name) · ("practitionerId", date) WHERE ("practitionerId" IS NOT NULL)
   --          · ("tenantId", date) WHERE ("practitionerId" IS NULL)
   SELECT count(*) FROM (SELECT 1 FROM "Patient" WHERE "documentId" IS NOT NULL GROUP BY "tenantId","documentId" HAVING count(*) > 1) x;   -- 0
   SELECT count(*) FROM (SELECT 1 FROM "Insurer" GROUP BY "tenantId","name" HAVING count(*) > 1) x;                                       -- 0
   SELECT count(*) FROM (SELECT 1 FROM "ScheduleException" WHERE "practitionerId" IS NOT NULL GROUP BY "practitionerId","date" HAVING count(*) > 1) x; -- 0
   SELECT count(*) FROM (SELECT 1 FROM "ScheduleException" WHERE "practitionerId" IS NULL GROUP BY "tenantId","date" HAVING count(*) > 1) x;          -- 0
   SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
    ORDER BY finished_at DESC LIMIT 1;   -- 20261115120000_bc_cargos_ausencia (o la anterior a la primera pendiente)
   ```
2. **Backup:** `npm run db:prod:backup`.
3. **Deploy de las migraciones** (fuera del horario del turnero; turnero, agenda y Sala sin uso): `npm run db:prod:deploy`
   (aplica M34 y M35, en ese orden, cada una en su tx) → `npm run db:prod:status` → «Database schema is up to date!». Si cae
   M35: el procedimiento de arriba (M34 queda; se reintenta solo M35).
4. **Postcheck** (`--post`, inmediatamente): PASS en `post.migrate.status`, `post.migrate.checksums` (M12..M35) y los de
   M34/M35: `post.M34.objects` («los 25 objetos existen»), `post.M34.columns`, `post.M34.checks` («7 CHECK validados ·
   definiciones = las del SQL de M34»), `post.M34.bookingTriggers` (exactamente `Booking_close_stamp` y
   `Booking_import_autoassign`), `post.M35.uniques` («4 parciales únicos exactos (drift aceptado); los 4 totales borrados»),
   `post.M35.validated` («convalidated = true»), `post.M35.invariants` («0») y `post.M35.collisions` («0 choques…»). **FAIL** =
   no pushees, pegá la salida. A mano:
   ```sql
   SELECT conname, convalidated FROM pg_constraint
    WHERE conname IN ('Patient_portal_unlinked_check','Booking_archived_check','Insurer_archived_check','Condition_archived_check',
                      'Membership_archived_check','UserProfile_archived_check','PatientUserAddress_archivedReason_check');  -- 7 filas, t
   SELECT relname FROM pg_class WHERE relname IN ('Patient_tenantId_documentId_key','Insurer_tenantId_name_key',
          'ScheduleException_practitionerId_date_key','ScheduleException_tenantId_date_tenantwide_key');               -- 0 filas
   SELECT relname FROM pg_class WHERE relname LIKE '%\_live\_key' AND relname IN ('Patient_tenantId_documentId_live_key',
          'Insurer_tenantId_name_live_key','ScheduleException_practitionerId_date_live_key',
          'ScheduleException_tenantId_date_tenantwide_live_key');                                                       -- 4 filas
   SELECT checksum FROM _prisma_migrations WHERE migration_name IN ('20261116120000_bc_archivados','20261116130000_bc_archivados_unicos');
   -- bdb0a534664a830825659d88cbce67f7ac4aec5b8f85fd68a27e7e7db52312fe · dc31f08401b5808006b6645fe485a15a8ff77d4d21623cdc35e0b0d48e3701f7
   ```
   Entre el deploy y el push el código viejo sigue borrando en duro (sin trigger, D-ARC-20) y no archiva nada: conviene la
   misma ventana.
5. **Push** (Martin) del código de BC4. Nada en Supabase ni en Vercel **por M34/M35**.
6. **Mensaje a TMP** (lo manda Martin, después del push): «Eliminar» ahora es «Archivar»; está la pestaña Archivados
   (Configuración → Archivados) con «Restaurar»; archivar un turno vivo lo cancela con los avisos de siempre; la cuenta
   del portal se da de baja sola y la recupera Plataforma a pedido (formulario de privacidad; «Restaurar cuenta» pide la
   2FA del superadmin). Después, [QA «BC4»](QA.md) con los usuarios de TMP.
7. **Rollback:** revertir el código sin tocar M34/M35 (el código viejo ignora las columnas nuevas y ve los archivados como
   «cancelado», «inactiva» o «suspendido»). ⚠️ El código viejo que reactive un turno, active una obra social o reinvite a un
   miembro **archivados** da 23514 (500): solo existen si el código nuevo ya archivó (§G-6, aceptado). Sacar M35 = migración
   nueva que recrea los 4 totales: **da 23505 apenas haya un archivado repetido con un vivo** (de una vía, §G-2). Sacar M34 =
   DROP de los 7 CHECK y las 25 columnas: **pierde quién archivó, los motivos y el rastro del desvínculo**; no se hace sin
   backup y sin decisión de Martin.

**M33b en prod (CZ-MIG, cierre del Bloque C · tanda CZ, 15-nov; §H-1 y §H-2 de BC3, ADR-048 / ADR-046).**

> En prod desde el 16-nov (push único M25…M33b).

⚠️ **Una
migración nueva** (`20261117120000_bc_guardas_import_autor` = M33b, sola en su ola W0; rama `dev-bloque-c`; en prod desde el 16-nov).
Decisión 1 de Martin del 15-nov: «M33b: sí, las dos partes». **Aditiva** (1 índice, 2 funciones, 3 triggers; ningún DROP,
ninguna columna, sin backfill). SQL LITERAL de `wip-20/bc-design-aus.md` §H-1 y §H-2 (envuelto en `BEGIN` / `SET LOCAL
lock_timeout = '5s'` / `COMMIT`, como M34/M35). **Timestamp posterior a M35** a propósito (M33 no se edita): va **ÚLTIMA en
el mismo `db:prod:deploy`** del push único (M25 → … → M33 → M34 → M35 → **M33b**). La frena `pre.M33b.lastMigration` si la
cadena no es la esperada.
Compatible con el código de prod previo: ese código no da turnos a un «Import deshecho» (BC1 no está en prod: no existe
ninguno) ni reescribe un autor clínico (la columna es de M32, que va en el mismo deploy). **El rollback de código es seguro.**
Objetos:
- **(H-1)** `PatientImportRow_batchId_resultPatientId_idx` (REP-PERF-1: los EXISTS por lote + paciente del deshacer y del
  reporte), la función `booking_reject_import_undone()` (INVOKER, `search_path` fijo) y el trigger
  **`Booking_reject_import_undone`**: `BEFORE INSERT OR UPDATE OF "patientId"`, `WHEN (NEW."patientId" IS NOT NULL)`; lee
  `Patient.archivedReason` `FOR KEY SHARE` (serializa con «Deshacer importación», que toma la ficha `FOR UPDATE`) y si es
  `import_undo` tira **P0001 `import-undone`** con HINT `kinesoft:import-undone`. Un UPDATE que no cambia el paciente sale en
  la primera línea. Es el **TERCER trigger de `Booking`** (con `Booking_import_autoassign` de M30 y `Booking_close_stamp` de
  M33): no comparten columnas con efectos (este solo lee y corre BEFORE). La app lo mapea con `importUndoneDbRejection`
  (`lib/bookings-core.ts`): en la agenda y en Planes → «Ese paciente está en Archivados (importación deshecha). Restauralo
  antes de darle un turno.»; en el turnero → el genérico «No pudimos registrar la reserva…» (sin oráculo de DNI; reintentar
  reactiva la ficha). Costo: +1 lectura por PK en cada alta de turno.
- **(H-2)** la función `clinical_author_immutable_guard()` y los triggers **`PatientFile_author_guard`** y
  **`PatientClinicalSummary_author_guard`**: `BEFORE UPDATE OF "authorPractitionerId"`, `WHEN (OLD IS DISTINCT FROM NEW)`; el
  autor clínico solo pasa de NULL a un valor (la custodia va por grant, C-HCR7). Cierra W0-REV-1 de BC2 en la base (hasta
  ahora lo cuidaba solo el test estático `[HCR-AUT2]`). `Session.clinicalAuthorPractitionerId` queda afuera.
Drift aceptado (si `migrate dev` / `migrate diff` los propone borrar, no se acepta): las 2 funciones y los 3 triggers (bloque
«CZ M33b: DRIFT ACEPTADO» al final de `schema.prisma`). El índice está en `schema.prisma` (`@@index` de `PatientImportRow`):
`migrate diff` no lo propone.
**Locks (hasta el COMMIT):** SHARE sobre `PatientImportRow` (CREATE INDEX; staging chica) → SHARE ROW EXCLUSIVE sobre
`Booking` (CREATE TRIGGER: frena escrituras de turnos un instante, no lecturas) → `PatientFile` → `PatientClinicalSummary`.
`lock_timeout` 5 s.
**Si M33b cae por `lock_timeout` (`55P03`) o deadlock (`40P01`):** todo lo anterior (M25..M35) queda aplicado (cada una es su
tx) y M33b vuelve atrás ENTERA (P3009). `npm run db:prod:precheck -- --pre` otra vez (`pre.state.M33b` «pendiente»,
`pre.M33b.lastMigration` «última = 20261116130000_bc_archivados_unicos», `pre.M33b.absent` y `pre.M33b.bookingTriggers` PASS;
mirá `pre.activity.locks` / `longTx`) → `npx prisma migrate resolve --rolled-back 20261117120000_bc_guardas_import_autor` (con
el `.env.prod.local`, §2.4) → reintentar `npm run db:prod:deploy` (aplica SOLO M33b) sin uso. Sin backup nuevo.
**Verificada en CZ-MIG (15-nov), contra el Docker local:**
- `migrate deploy`: 63 (aplicó M33b); el segundo `migrate deploy` = «No pending migrations to apply» (no-op).
- Objeto por objeto con psql: el índice (`indisvalid`, def exacta), las 2 funciones (`prosecdef` = false, `search_path=pg_catalog,
  public`, md5 `booking_reject_import_undone` = `61007a04d6cfecd287805b6d0b634bbd`, `clinical_author_immutable_guard` =
  `b465564faf5935214f4ec743de90b2d0`), los 3 triggers habilitados con su WHEN y `Booking` con exactamente
  `Booking_close_stamp`, `Booking_import_autoassign` y `Booking_reject_import_undone`.
- `[CZ-MIG1..9]` en los 3 roles (`tests/integration/cz-mig.test.ts`), más `aus-mig`, `arc-mig` e `inf-prod-precheck`.
- sha256 = checksum de `_prisma_migrations` = `PENDING_MIGRATIONS`: `f11bfff999613d0f51311325991784adb214a51aade5790ec0b7e65abd874546`.
**Orden, sin saltear (es parte del push único, «Fase P» del plan §35.6):** `db:prod:precheck -- --pre` → `db:prod:backup` →
`db:prod:deploy` (… → M35 → M33b, fuera del horario del turnero) → `db:prod:precheck -- --post` (inmediatamente) → push.
1. **Precheck** (`--pre`, solo lectura). Gates de M33b (FAIL frena): `pre.state.M33b` PASS «pendiente»; `pre.M33b.absent` PASS
   («ninguno de los 6 objetos existe todavía»); `pre.M33b.lastMigration` PASS (en el push único: «última =
   20261105130000_cf3_practitioner_photo», M25 → … → M33b van juntas); **`pre.M33b.bookingTriggers`** PASS (Booking con
   exactamente los triggers de M30 + M33, o «ninguno» si M30 y M33 van en este mismo deploy, que es el caso del push único;
   un trigger a mano frena). `pre.activity.locks` mira también `PatientImportRow` y `PatientClinicalSummary`. A mano:
   ```sql
   SELECT tgname FROM pg_trigger WHERE tgrelid = '"Booking"'::regclass AND NOT tgisinternal;  -- 0 filas en el push único
   SELECT proname FROM pg_proc WHERE proname IN ('booking_reject_import_undone','clinical_author_immutable_guard');  -- 0 filas
   ```
2. **Backup:** `npm run db:prod:backup` (el mismo de la ventana).
3. **Deploy:** `npm run db:prod:deploy` (M33b es la última) → `npm run db:prod:status` → «Database schema is up to date!».
4. **Postcheck** (`--post`, inmediatamente): PASS en `post.migrate.checksums` (M12..M35 y M33b), `post.M33b.objects` («los 2
   objetos existen · índice válido y con la definición del SQL de M33b»), `post.M33b.triggers` (los 3, «cada uno con su
   WHEN»), `post.M33b.functions` (los 2 md5 de arriba · INVOKER) y **`post.M33.bookingTriggers` / `post.M34.bookingTriggers`
   con la lista ACUMULADA** («Booking: Booking_close_stamp, Booking_import_autoassign, Booking_reject_import_undone»). **FAIL** =
   no pushees, pegá la salida. A mano:
   ```sql
   SELECT tgname, tgenabled FROM pg_trigger
    WHERE tgname IN ('Booking_reject_import_undone','PatientFile_author_guard','PatientClinicalSummary_author_guard');  -- 3 filas, O
   SELECT proname, md5(prosrc) FROM pg_proc WHERE proname IN ('booking_reject_import_undone','clinical_author_immutable_guard');
   -- 61007a04d6cfecd287805b6d0b634bbd · b465564faf5935214f4ec743de90b2d0
   SELECT checksum FROM _prisma_migrations WHERE migration_name = '20261117120000_bc_guardas_import_autor';
   -- f11bfff999613d0f51311325991784adb214a51aade5790ec0b7e65abd874546
   ```
5. **Push** (Martin) del código. Nada en Supabase ni en Vercel **por M33b**.
6. **Después:** el ensayo e import real de TMP (ítem 11 de la lista de lo delicado, plan §35.7): deshacer un ensayo y tratar de
   darle un turno a un paciente de esa importación desde la agenda y desde Planes → rechazo con el copy de arriba. El turnero
   NO rechaza: reactiva la ficha y reserva (D-IMP-2, `resolvePublicPatient`); el genérico solo aparece en la carrera con un
   deshacer simultáneo.
7. **Rollback:** revertir el código sin tocar M33b (el código viejo nunca dispara ninguno de los tres). Sacarla = migración
   nueva con `DROP TRIGGER` × 3 + `DROP FUNCTION` × 2 (+ el índice si se quiere): sin pérdida de datos, pero vuelve a abrir
   ZA-2 de BC1 y W0-REV-1 de BC2; no se hace sin decisión de Martin.

**M36 en prod (GD-MIG, tanda CF6a · ola W0a, 18-nov; `wip-20/cf6-design-a.md` §A.2, D-ARC-20 de BC4 y ZA-1 de CZ).**

⚠️ **Una migración nueva** (`20261118120000_cf6_guardas` = M36, sola en su ola W0a; en `develop`, **pendiente en prod**).
**Estado (cierre de CF6a, 17-nov):** aplicada solo en el Docker local; re-verificada en el gate ZG (`migrate status` al día,
65; `--post` local 152 PASS · 0 FAIL). **No se aplica sola:** sale en la ventana del push único de CF6, al final de CF6c,
primera de M36 → M37 → M38 → M39, con el `--pre` → backup → deploy → `--post` de abajo y **antes** del push del código.
Las dos guardas que el Bloque C dejó para «la primera migración después del push». **Aditiva** (1 función y 2 triggers;
ningún DROP, ninguna columna, sin backfill, sin `CREATE OR REPLACE`). SQL LITERAL de §A.2, envuelto en `BEGIN` / `SET LOCAL
lock_timeout = '5s'` / `COMMIT`. Va **PRIMERA en el `db:prod:deploy` del push de CF6** (M36 → M37 → M38 → M39), justo después
de M33b; la frena `pre.M36.lastMigration` si la cadena no es la esperada. **Va antes del push** del código.
Compatible con el código de prod previo al push: ese código no borra `PatientFile` en duro (BC4, `arc-no-hard-delete`) y,
si reabre un turno de un «Import deshecho», recibe el P0001 de siempre (`updateBooking` / `createBooking` ya lo mapean con
`importUndoneDbRejection`). **El rollback de código es seguro.**
Objetos:
- **(1) D-ARC-20** — trigger **`PatientFile_no_hard_delete`**: `BEFORE DELETE ON "PatientFile"`, reusa `pp_no_hard_delete()`
  de M27 **sin tocarla** (md5 `cb3b6ac325a83c73be10b128643e9389`). Un `DELETE` directo da **P0001** «PatientFile: no se borra
  en forma definitiva (baja lógica: archivar, revocar o decidir); DELETE rechazado» (también al owner); la cascada desde
  `Patient` pasa (`pg_trigger_depth() > 1`). Convive con `PatientFile_author_guard` (M33b, `BEFORE UPDATE OF` autor).
- **(2) ZA-1 de CZ** — la función **`booking_reject_import_undone_reopen()`** (INVOKER, `search_path` fijo, md5
  `a0c88e30c9fb9955cdcac540d6ca47f9`) y el trigger **`Booking_reject_import_undone_reopen`**: `BEFORE UPDATE OF "status"`, con
  `WHEN (OLD.status IN ('CANCELLED','NO_SHOW') AND NEW.status <> 'CANCELLED' AND NEW.status IS DISTINCT FROM OLD.status AND
  NEW."patientId" IS NOT NULL)`. Reabrir un turno cerrado (CANCELLED → cualquier otro; NO_SHOW → PENDING / CONFIRMED /
  COMPLETED, incluido el «Deshacer Ausente» de Recepción) de una ficha `import_undo` da **P0001 `import-undone`** con HINT
  `kinesoft:import-undone`, el mismo RAISE que M33b; la app lo mapea al copy «Ese paciente está en Archivados (importación
  deshecha). Restauralo antes de darle un turno.». Cerrar, NO_SHOW → CANCELLED, un UPDATE que no nombra `status`, un turno sin
  paciente, un paciente vivo o archivado a mano: pasan. Es el **CUARTO trigger de `Booking`**; solo LEE la ficha `FOR KEY
  SHARE` (sin ciclo de locks nuevo). Costo: +1 lectura por PK solo al reabrir. M33b **no se edita** (su sha256 y el md5 de
  `booking_reject_import_undone()`, `61007a04d6cfecd287805b6d0b634bbd`, siguen siendo contrato).
Drift aceptado (si `migrate dev` / `migrate diff` los propone borrar, no se acepta): la función y los 2 triggers (Prisma no
expresa triggers).
**Locks (hasta el COMMIT):** SHARE ROW EXCLUSIVE sobre `PatientFile` y después sobre `Booking` (CREATE TRIGGER: frena
escrituras un instante, no lecturas). `lock_timeout` 5 s.
**Verificada en GD-MIG (18-nov), contra el Docker local:**
- `migrate deploy`: 64 (aplicó M36); el segundo `migrate deploy` = «No pending migrations to apply» (no-op).
- Objeto por objeto con psql: la función (`prosecdef` = false, `search_path=pg_catalog, public`, md5 de arriba), los 2
  triggers habilitados (`O`) con la definición de `M36_TRIGGER_DEFS` (WHEN incluido, `pg_get_triggerdef`), `Booking` con
  exactamente `Booking_close_stamp`, `Booking_import_autoassign`, `Booking_reject_import_undone` y
  `Booking_reject_import_undone_reopen`, y `PatientFile` con `PatientFile_author_guard` y `PatientFile_no_hard_delete`.
- `[CF6-GD-MIG1..7]` (`tests/integration/cf6-gd-mig.test.ts`) en los 3 roles, más `cz-mig`, `arc-mig`, `inf-prod-precheck` y
  `hcr-r-file`.
- sha256 de `migration.sql` = checksum de `_prisma_migrations` = `PENDING_MIGRATIONS`:
  `0f419e881da2882ac674096e4ee0e9cbe1f6a820d62a0eac8dc8fbb0b87df61d`.
- `--pre` local ANTES de aplicar: los 6 `pre.M36.*` en PASS (62 PASS · 0 FAIL); DESPUÉS: `pre.state.M36` WARN «ya aplicada» y
  sus gates en SKIP (55 PASS · 1 WARN · 0 FAIL). `--post` local: 148 PASS · 0 FAIL · 3 SKIP (Data API y los 2 backfills
  sellados).
**Orden, sin saltear (parte del push de CF6, «Estado y orden vigente»):** `db:prod:precheck -- --pre` → `db:prod:backup` →
`db:prod:deploy` (M36 primera, fuera del horario del turnero) → `db:prod:status` → `db:prod:precheck -- --post`
(inmediatamente) → push.
1. **Precheck** (`--pre`, solo lectura). Gates de M36 (FAIL frena): `pre.state.M36` PASS «pendiente: la aplica este deploy»;
   `pre.M36.absent` PASS («ninguno de los 3 objetos existe todavía»); `pre.M36.lastMigration` PASS («última =
   20261117120000_bc_guardas_import_autor»); `pre.M36.targets` PASS (`md5 = cb3b6ac3… · md5 = 61007a04… · los 1 objetos
   existen`); `pre.M36.bookingTriggers` PASS (Booking con exactamente los 3 de M33b) y `pre.M36.patientFileTriggers` PASS
   (PatientFile con exactamente `PatientFile_author_guard`). Un trigger a mano frena. **`pre.M36.undoneOpen`** es informativo:
   se espera «0»; un WARN lista turnos PENDING / CONFIRMED de fichas «Import deshecho» (no frena; M36 no los toca, pero hay que
   revisarlos a mano: colgarían de una ficha que Pacientes no muestra). `pre.activity.locks` mira `Booking`, `PatientFile`,
   `Patient` y `Exercise`: con un FAIL ahí, esperá. A mano:
   ```sql
   SELECT tgname FROM pg_trigger WHERE tgrelid = '"Booking"'::regclass AND NOT tgisinternal ORDER BY 1;      -- 3 filas
   SELECT tgname FROM pg_trigger WHERE tgrelid = '"PatientFile"'::regclass AND NOT tgisinternal ORDER BY 1;  -- PatientFile_author_guard
   SELECT proname FROM pg_proc WHERE proname = 'booking_reject_import_undone_reopen';                         -- 0 filas
   ```
2. **Backup:** `npm run db:prod:backup` (el mismo de la ventana; verificar con `pg_restore -l`).
3. **Deploy:** `npm run db:prod:deploy` (M36 es la primera de CF6) → `npm run db:prod:status` → «Database schema is up to date!».
4. **Postcheck** (`--post`, inmediatamente): PASS en `post.migrate.checksums` (… M33b, M36), `post.M36.functions` («md5 =
   a0c88e30c9fb9955cdcac540d6ca47f9 · INVOKER…»), `post.M36.triggers` («PatientFile_no_hard_delete,
   Booking_reject_import_undone_reopen (el de Booking con el WHEN de la reapertura)»), `post.M36.patientFileTriggers`
   («PatientFile: PatientFile_author_guard, PatientFile_no_hard_delete») y las **listas ACUMULADAS**:
   `post.M27.noHardDelete` («5 triggers BEFORE DELETE: PatientUserProfile, PatientUserAddress, PatientExerciseShare,
   PortalLinkRequest, PatientFile · md5 = cb3b6ac3…») y `post.M33.bookingTriggers` / `post.M34.bookingTriggers` («Booking:
   Booking_close_stamp, Booking_import_autoassign, Booking_reject_import_undone, Booking_reject_import_undone_reopen»).
   `post.M33b.*` sin cambios. **FAIL** = no pushees, pegá la salida. A mano:
   ```sql
   SELECT tgname, tgenabled FROM pg_trigger
    WHERE tgname IN ('PatientFile_no_hard_delete','Booking_reject_import_undone_reopen');  -- 2 filas, O
   SELECT md5(prosrc) FROM pg_proc WHERE proname = 'booking_reject_import_undone_reopen';  -- a0c88e30c9fb9955cdcac540d6ca47f9
   SELECT checksum FROM _prisma_migrations WHERE migration_name = '20261118120000_cf6_guardas';
   -- 0f419e881da2882ac674096e4ee0e9cbe1f6a820d62a0eac8dc8fbb0b87df61d
   ```
5. **Push** (Martin) del código. Nada en Supabase ni en Vercel **por M36**.
**Si M36 cae por `lock_timeout` (`55P03`) o deadlock (`40P01`):** M36 vuelve atrás ENTERA (P3009) y nada de lo que sigue
(M37..M39) se aplicó: `migrate deploy` frena en la fallida. `npm run db:prod:precheck -- --pre` otra vez (`pre.state.M36`
«pendiente», `pre.M36.absent` y `pre.M36.lastMigration` PASS; mirá `pre.activity.locks` / `longTx`: una tx larga sobre
`Booking` o `PatientFile` es la causa típica) → `npx prisma migrate resolve --rolled-back 20261118120000_cf6_guardas` (con el
`.env.prod.local`, §2.4) → reintentar `npm run db:prod:deploy` sin uso (aplica M36 y sigue con las demás). Se reintenta sola,
sin backup nuevo.
**Rollback:** revertir el código sin tocar M36 (el código viejo no borra archivos en duro y ya mapea el P0001). Sacarla =
migración nueva con `DROP TRIGGER` × 2 + `DROP FUNCTION` × 1: sin pérdida de datos, pero vuelve a abrir D-ARC-20 y ZA-1; no se
hace sin decisión de Martin.

**M37 en prod (EJP-MIG, tanda CF6a · ola W0b, 19-nov; `wip-20/cf6-design-a.md` §A.4, ADR-053, D-CF6-A8..A10).**

⚠️ **Una migración nueva** (`20261119120000_cf6_ejercicios_autor` = M37, sola en su ola W0b; en `develop`, **pendiente en
prod**). **Estado (cierre de CF6a, 17-nov):** aplicada solo en el Docker local; re-verificada en el gate ZG (`--post` local
152 PASS, «74 TENANT (74 globales) · 0 AUTHOR»). **No se aplica sola:** sale en la ventana del push único de CF6, al final
de CF6c, segunda (después de M36), con el `--pre` → backup → deploy → `--post` de abajo y **antes** del push del código.
El código de CF6a (ADR-053) es el que la usa: con M37 aplicada y el código de prod de hoy, todo sigue «para todo el
consultorio». Decisión de Martin del 15-nov: al crear un ejercicio propio se elige «Solo yo» o «Todo el consultorio»; editar,
archivar y restaurar, solo el autor. **Aditiva** (1 columna con DEFAULT y 1 CHECK; ningún DROP, sin UPDATE, sin índice, sin
trigger). SQL LITERAL de §A.4, envuelto en `BEGIN` / `SET LOCAL lock_timeout = '5s'` / `COMMIT`. Va **SEGUNDA en el
`db:prod:deploy` del push de CF6** (M36 → M37 → M38 → M39), justo después de M36; la frena `pre.M37.lastMigration` si la cadena
no es la esperada. **Va antes del push** del código.
Compatible con el código de prod previo al push: ese código no nombra la columna (sus altas reciben `'TENANT'`) y lee igual que
antes. El día del deploy nadie pierde nada: todo lo que existe queda «para todo el consultorio».
Objetos:
- Columna **`Exercise.audience`** `TEXT NOT NULL DEFAULT 'TENANT'`: `'TENANT'` = «Todo el consultorio», `'AUTHOR'` = «Solo yo».
  DEFAULT constante = solo catálogo (`atthasmissing = t`): no reescribe la tabla ni hace UPDATE, así que el `updatedAt` de las
  filas (el CAS de «Editar») no se mueve.
- CHECK **`Exercise_audience_check`**: valores `'AUTHOR'` | `'TENANT'`, y un `'AUTHOR'` exige `tenantId` y `createdById` (un global
  de Plataforma nunca es privado; un privado sin autor no lo vería nadie). Se valida al agregarlo (todas las filas son TENANT).
- **Sin backfill de autor** (D-CF6-A10): `createdById` ya lo escribe `createExercise` desde mayo; los NULL quedan «del
  consultorio» y los administran el Titular y el Co-titular. **Sin FK ni índice** sobre `createdById` (D-CF6-A9).
- **RLS sin cambios**: `exercise_read` / `exercise_write` siguen siendo por consultorio (la base no conoce al usuario y prod
  conecta con BYPASSRLS). La visibilidad por usuario vive en la app (`lib/plan-gating.ts`, EJP-K en W1).
Drift aceptado (si `migrate dev` / `migrate diff` lo propone borrar, no se acepta): el CHECK (Prisma no expresa CHECK). La
columna está en `schema.prisma` (`audience String @default("TENANT")`): `migrate diff` no propone nada por M37.
**Locks (hasta el COMMIT):** ACCESS EXCLUSIVE sobre `Exercise` (ALTER + validación del CHECK sobre una tabla chica: frena
lecturas y escrituras de la biblioteca y del portal un instante). `lock_timeout` 5 s.
**Verificada en EJP-MIG (19-nov), contra el Docker local:**
- `migrate deploy`: 65 (aplicó M37); el segundo `migrate deploy` = «No pending migrations to apply» (no-op). `npx prisma
  generate` con el campo.
- Objeto por objeto con psql: `audience` text NOT NULL DEFAULT `'TENANT'::text` con `atthasmissing = t`; `Exercise_audience_check`
  convalidado con la definición de `M37_CHECK_DEFS`; Exercise con exactamente `Exercise_audience_check` y
  `Exercise_f1_defaults_check`; `exercise_read` / `exercise_write` idénticas a las de antes, ENABLE + FORCE; 0 triggers. Las 74
  filas del Docker quedaron `TENANT` y el `max("updatedAt")` antes y después es el mismo.
- `[CF6-EJP-MIG1..7]` (`tests/integration/cf6-ejp-mig.test.ts`) en los 3 roles, más `inf-prod-precheck` (3 roles) y `ej-ex`,
  `exercise-entitlements`, `arc-cat`.
- sha256 de `migration.sql` = checksum de `_prisma_migrations` = `PENDING_MIGRATIONS`:
  `0ca37a6c0abbdbe94f115b13859b2d69d2a06d8135a9b51c472051129449edb0`.
- `--pre` local ANTES de aplicar: los 4 `pre.M37.*` en PASS (60 PASS · 1 WARN —`pre.state.M36`— · 0 FAIL); DESPUÉS:
  `pre.state.M37` WARN «ya aplicada» y sus gates en SKIP (55 PASS · 2 WARN · 0 FAIL). `--post` local: 152 PASS · 0 FAIL ·
  3 SKIP (Data API y los 2 backfills sellados).
**Orden, sin saltear (parte del push de CF6, «Estado y orden vigente»):** `db:prod:precheck -- --pre` → `db:prod:backup` →
`db:prod:deploy` (M36 → M37, fuera del horario del turnero) → `db:prod:status` → `db:prod:precheck -- --post`
(inmediatamente) → push.
1. **Precheck** (`--pre`, solo lectura). Gates de M37 (FAIL frena): `pre.state.M37` PASS «pendiente: la aplica este deploy»;
   `pre.M37.absent` PASS («ninguno de los 2 objetos existe todavía»); `pre.M37.lastMigration` PASS («última =
   20261117120000_bc_guardas_import_autor (M36 → M37 van juntas, en ese orden)»; si M36 ya estuviera aplicada, «última =
   20261118120000_cf6_guardas»); `pre.M37.targets` PASS («Exercise.tenantId y Exercise.createdById son text · Exercise: ENABLE +
   FORCE; exercise_read, exercise_write exactas; sin triggers»): una policy cambiada a mano, una de más, sin FORCE o un trigger
   en Exercise frenan. **`pre.M37.authors`** es informativo (solo conteos, sin PHI, nunca FAIL) y va al mensaje a TMP: «N
   propios en N consultorios · N sin autor · N con autor sin membresía viva · N con autor de un rol que no crea»; esos quedan
   «del consultorio» (los administran el Titular y el Co-titular) y, como nacen `TENANT`, nadie deja de verlos. Si la consulta
   tira, sale WARN y no frena. `pre.activity.locks` mira `Exercise`: con un FAIL ahí, esperá. A mano:
   ```sql
   SELECT count(*) FROM information_schema.columns WHERE table_name = 'Exercise' AND column_name = 'audience';  -- 0
   SELECT policyname, cmd, qual, with_check FROM pg_policies WHERE tablename = 'Exercise' ORDER BY 1;          -- exercise_read, exercise_write
   SELECT count(*) FROM pg_trigger WHERE tgrelid = '"Exercise"'::regclass AND NOT tgisinternal;                -- 0
   ```
2. **Backup:** el mismo de la ventana (`npm run db:prod:backup`, verificar con `pg_restore -l`).
3. **Deploy:** `npm run db:prod:deploy` (aplica M36 y después M37) → `npm run db:prod:status` → «Database schema is up to date!».
4. **Postcheck** (`--post`, inmediatamente): PASS en `post.migrate.checksums` (… M33b, M36, M37), `post.M37.columns`
   («Exercise.audience text NO 'TENANT'::text; DEFAULT solo de catálogo: sí»), `post.M37.checks` («1 CHECK validados ·
   definición = la del SQL de M37; Exercise con Exercise_audience_check, Exercise_f1_defaults_check»), `post.M37.rls`
   («Exercise: ENABLE + FORCE; exercise_read, exercise_write exactas; sin triggers») y `post.M37.audience` (informativo: «N
   TENANT (N globales) · 0 AUTHOR» recién migrado). `post.M31.*` sin cambios. **FAIL** = no pushees, pegá la salida. A mano:
   ```sql
   SELECT column_default, is_nullable FROM information_schema.columns
    WHERE table_name = 'Exercise' AND column_name = 'audience';                          -- 'TENANT'::text, NO
   SELECT audience, count(*) FROM "Exercise" GROUP BY 1;                                  -- solo TENANT
   SELECT checksum FROM _prisma_migrations WHERE migration_name = '20261119120000_cf6_ejercicios_autor';
   -- 0ca37a6c0abbdbe94f115b13859b2d69d2a06d8135a9b51c472051129449edb0
   ```
5. **Push** (Martin) del código. Nada en Supabase ni en Vercel **por M37**. Antes de la ventana, el mensaje a TMP (desde el push
   solo el autor edita, archiva o restaura un ejercicio propio; «Solo yo» es opt-in al crearlo o editarlo).
**Si M37 cae por `lock_timeout` (`55P03`) o deadlock (`40P01`):** M37 vuelve atrás ENTERA (P3009); M36 ya quedó aplicada y nada
de lo que sigue (M38, M39) se aplicó: `migrate deploy` frena en la fallida. `npm run db:prod:precheck -- --pre` otra vez
(`pre.state.M37` «pendiente», `pre.M37.absent` PASS y `pre.M37.lastMigration` PASS con «última = 20261118120000_cf6_guardas»;
mirá `pre.activity.locks` / `longTx`: una tx larga sobre `Exercise` —la biblioteca, el portal— es la causa típica) → `npx
prisma migrate resolve --rolled-back 20261119120000_cf6_ejercicios_autor` (con el `.env.prod.local`, §2.4) → reintentar `npm
run db:prod:deploy` sin uso (aplica M37 y sigue con las demás). Se reintenta sola, sin backup nuevo.
**Rollback:** revertir el código sin tocar M37. **Con M37 aplicada y el código viejo, los «Solo yo» vuelven a verse en todo el
consultorio** (el código viejo no nombra la columna: aceptado, §A.4 y riesgos del Anexo A) y cualquier Profesional vuelve a
editar los propios de todos (la regla «solo el autor» es del código); nadie pierde datos y, al volver a deployar el código
nuevo, se vuelven a ocultar. Sacarla = migración nueva con `DROP CONSTRAINT` + `DROP COLUMN`: pierde la
elección de cada autor; no se hace sin decisión de Martin.

**M38 en prod (PSM-MIG, tanda CF6b · ola W0, 20-nov; `wip-20/cf6-design-psm.md` §B.0 + §B.2, ADR-052; enmienda ADR-044 y
ADR-048).**

⚠️ **Una migración nueva** (`20261120120000_cf6_plan_sena_multa` = M38, sola en su ola W0; en `develop`, **pendiente en
prod**). **Estado (cierre de CF6b, 18-nov):** aplicada solo en el Docker local; re-verificada en el gate ZG (`migrate status`
al día, 66; `--post` local 164 PASS · 0 WARN · 0 FAIL · 3 SKIP; `migrate diff` = solo las 3 FK compuestas de M38 además del
drift de siempre). **No se aplica sola:** sale en la ventana del push
único de CF6, al final de CF6c, **tercera** (M36 → M37 → M38 → M39), con el `--pre` → mensaje a TMP → backup → deploy →
`--post` de abajo y **antes** del push del código. Decisiones de Martin del 15-nov («el plan tiene su propia seña y multa,
unificadas y configurables; los turnos del plan no llevan seña ni multa por turno») y del 17-nov (seña = pago único al
empezar, fija o % del total; multa = cargo fijo o % del precio de la sesión, con la misma pregunta). **Aditiva** (expand):
2 tablas, 3 columnas, 2 NOT NULL relajados (la única «baja» y es una relajación), 9 CHECK, 12 FK, 8 parciales, 2 funciones
nuevas + 3 reemplazadas (M28/M33 LITERAL + ramas nuevas), 4 triggers y 2 policies; sin UPDATE ni DELETE de datos, sin
enums, sin GRANT (DEFAULT PRIVILEGES). SQL LITERAL de §B.2, con `BEGIN` / `SET LOCAL lock_timeout = '5s'` / `LOCK TABLE` de
las 3 tablas / `COMMIT`.
Compatible con el código de prod previo al push: nadie escribe lo nuevo (`chargeId` y `ruleId` siguen llegando siempre), el
guard nuevo de `BookingFee` acepta lo que aceptaba el viejo para turnos sueltos (el turno de plan seguía rechazado; ahora sin
foto también: «usa la regla del plan») y la fórmula de «lo cobrado de antemano» con 0 señas del plan da EXACTAMENTE lo de M28
(`pre.M38.depositDrift` / `post.M38.depositDrift` = 0). Todos los planes existentes quedan con `planRuleId` NULL = sin seña ni
multa del plan: el día del deploy nada cambia para nadie.
Objetos:
- **`PlanPolicyRule`** (la regla del plan: seña `NONE | FIXED | PERCENT` del total pactado + multa `NONE | FIXED | PERCENT` del
  precio de la sesión por ausente y/o tarde, con `chargeViaMp`): versionada y append-only (molde `AbsenceFeeRule`); únicos
  PARCIALES `PlanPolicyRule_clinic_open_key` / `_practitioner_open_key` (una vigente por consultorio y una por profesional);
  `plan_policy_rule_guard()` (solo se cierra; DELETE / TRUNCATE → P0001). RLS ENABLE + FORCE + `PlanPolicyRule_tenant_isolation`.
- **`TreatmentProgram.planRuleId`** (la FOTO, FK compuesta por consultorio RESTRICT; parcial `TreatmentProgram_planRuleId_idx`).
- **`PlanDeposit`** (la seña del plan): una VIVA por plan (`PlanDeposit_programId_live_key` WHERE status IN PENDING/PAID),
  `plan_deposit_guard()` (nace PENDING solo para un plan con ESA foto con seña, con precio, sin archivar, de ese paciente y
  responsable; transiciones; no sale de PAID(MANUAL) con asignaciones vivas; el reintegro conserva el rastro; nunca se borra),
  FKs compuestas al plan (por consultorio y por paciente), 2 parciales (manual de Caja, pendientes del portal). RLS + policy.
- **`OnlineChargeAllocation`**: `chargeId` DROP NOT NULL + `depositId` (FK simple y compuesta a la seña) + CHECK
  `OnlineChargeAllocation_source_check` («exactamente una fuente») + parcial `_depositId_idx`. `online_charge_allocation_guard()`
  = M28 LITERAL + la rama de la seña a mano + `depositId` en la identidad.
- **`booking_online_deposit_total()`** = M28 LITERAL + el tercer término (asignaciones vivas de una seña PAID a mano).
- **`BookingFee`**: `ruleId` DROP NOT NULL + `planRuleId` (FK compuesta a la regla del plan) + CHECK `BookingFee_rule_source_check`
  («exactamente una regla») + parcial `_planRuleId_idx`. `booking_fee_guard()` = M33 LITERAL, pero un turno de plan ya no se
  rechaza de entrada: exige la foto del plan con la multa prendida para ese motivo, `depositAppliedCents = 0` y PENDING. El
  primer RAISE pierde «, es de un plan» y conserva «no está cerrado con ese motivo» (lo mapea `bookingFeeDbError`).
- NO se tocan `online_charge_guard`, `OnlineCharge_fee_shape_check`, `online_charge_sync_booking`,
  `booking_resync_online_deposit`, `online_charge_allocation_sync_booking`, `Booking` ni `OnlineCharge`.
Drift aceptado (bloque «CF6 M38: DRIFT ACEPTADO» de `schema.prisma`; si `migrate dev` / `migrate diff` lo propone borrar, no se
acepta): los 9 CHECK, los 8 parciales, las 3 FK compuestas que Prisma no modela (`PlanDeposit_program_{tenant,patient}_fkey`,
`OnlineChargeAllocation_deposit_tenant_patient_fkey`: es lo ÚNICO que `migrate diff` propone por M38), las funciones, los
triggers, ENABLE/FORCE y las 2 policies.
**Locks (hasta el COMMIT):** ACCESS EXCLUSIVE sobre `TreatmentProgram`, `BookingFee` y `OnlineChargeAllocation`, tomados JUNTOS en
la primera sentencia (o los tres o ninguno, sin trabajo hecho); después SHARE ROW EXCLUSIVE breve sobre `Tenant` y
`Practitioner` (FK de las tablas nuevas). No toma `Booking` ni `OnlineCharge`. Frena el panel de planes, el cierre de turnos con
cargo y el webhook de un pago del plan un instante: **fuera del horario del turnero**. No existe un orden sin ciclos con todos
los caminos (el webhook de un pago del plan inserta una asignación y valida su FK a TreatmentProgram): un `40P01` se trata como
un `55P03`. `lock_timeout` 5 s.
**Verificada en PSM-MIG (20-nov), contra el Docker local:**
- `migrate deploy`: 66 (aplicó M38). `npx prisma generate` con los 2 modelos y los campos de §B.2; `migrate diff` (base →
  schema) propone solo las 3 FK compuestas de arriba.
- Objeto por objeto con psql: las 42 columnas (2 tablas + 3 nuevas + `ruleId` / `chargeId` en `YES`); los 9 CHECK y las 12 FK
  convalidados con la definición de `M38_CHECK_DEFS` / `M38_FK_DEFS`; los 19 índices válidos con la definición de
  `M38_INDEX_DEFS` (8 únicos, 8 parciales con su WHERE); los 4 triggers habilitados con `M38_TRIGGER_DEFS`; ENABLE + FORCE y la
  policy de tenant en las 2 tablas; `kinesoft_app` / `kinesoft_service` con SELECT/INSERT/UPDATE/DELETE (sin TRUNCATE) por
  DEFAULT PRIVILEGES; 0 GRANT a anon/authenticated. Funciones INVOKER con `search_path` fijo, md5(prosrc) del Docker (= los
  previstos en B.0.2 = md5 del cuerpo entre los `$$` del migration.sql): `booking_fee_guard` `f38062009eaf6729dc0684decee14797`,
  `booking_online_deposit_total` `8b9297672e94bed0481d9f1f6b78f223`, `online_charge_allocation_guard`
  `ae228c88c85287b377099c5bdb7623e1`, `plan_policy_rule_guard` `6387cd30090fe7242bd4eead1da5e529`, `plan_deposit_guard`
  `03f7c1e27fbd864583909526e97a2188` (en `EXPECTED_MD5`; los de antes, en `M38_REPLACED_MD5`). Sin cambios:
  `online_charge_guard` `f2e37369…`, `online_charge_sync_booking` `e5e6d1b0…`, `booking_resync_online_deposit` `ce09ea3b…`,
  `online_charge_allocation_sync_booking` `1e85d39d…`.
- `[CF6-MIG38-1..9]` (`tests/integration/cf6-psm-mig.test.ts`) en los 3 roles, más `aus-mig`, `pp-mig2`, `inf-prod-precheck`,
  `cf6-ejp-mig` y `cf6-gd-mig` con la expectativa acumulada «lo de M28/M33 + lo de M38 si está aplicada» (P0-5), y `aus-*`,
  `pp-planpay-*` sin cambios.
- sha256 de `migration.sql` = checksum de `_prisma_migrations` = `PENDING_MIGRATIONS`:
  `ceb07de479b33ea896dee125938201dc42c45cae5008fad1ddc80e0fbeb3aa95`.
- `--post` local: 164 PASS · 0 WARN · 0 FAIL · 3 SKIP (Data API y los 2 backfills sellados). `--pre` local con M38 aplicada:
  `pre.state.M38` WARN «ya aplicada» y sus 8 gates en SKIP; con M38 DESHECHA en una tx con ROLLBACK, los `pre.M38.*` en PASS
  (`[CF6-MIG38-9]`).
**Orden, sin saltear (parte del push de CF6, «Estado y orden vigente»):** `db:prod:precheck -- --pre` → mensaje a TMP (con
`pre.M38.planBookingDeposits`) → `db:prod:backup` → `db:prod:deploy` (M36 → M37 → M38 → M39, **fuera del horario del turnero**)
→ `db:prod:status` → `db:prod:precheck -- --post` (inmediatamente) → push.
1. **Precheck** (`--pre`, solo lectura). Gates de M38 (FAIL frena): `pre.state.M38` PASS «pendiente: la aplica este deploy»;
   `pre.M38.absent` PASS («ninguno de los 12 objetos existe todavía»: 2 tablas, 3 columnas, 2 funciones, 2 CHECK de fuente y 3
   parciales sobre tablas viejas, por nombre); `pre.M38.lastMigration` PASS («última = 20261117120000_bc_guardas_import_autor
   (M36 → M37 → M38 van juntas, en ese orden)» en el push único; si M36 y M37 ya estuvieran aplicadas, «última =
   20261119120000_cf6_ejercicios_autor»); `pre.M38.md5` PASS (las 3 que se reemplazan con el md5 de M28/M33: `4ef2180f…`,
   `40aac19d…`, `920b4702…`; otro = alguien las tocó a mano: frená); `pre.M38.notNull` PASS (`BookingFee.ruleId` y
   `OnlineChargeAllocation.chargeId` NOT NULL); `pre.M38.depositDrift` PASS («0 turnos con drift»); `pre.M38.fkTargets` PASS
   (`TreatmentProgram_id_tenantId_key`, `TreatmentProgram_id_patientId_key`, `Practitioner_id_tenantId_key`). **`pre.M38.activity`**
   es WARN si hay pagos del plan ACTIVE / AUTHORIZED (un webhook en vuelo es el candidato a `40P01`: no frena, pero confirma que
   la ventana es fuera de horario). `pre.activity.locks` mira además `TreatmentProgram`, `BookingFee`, `OnlineChargeAllocation`,
   `Practitioner` y `Tenant`: con un FAIL ahí, esperá. **`pre.M38.planBookingDeposits`** (informativo, sin PHI, nunca FAIL):
   «N turnos de plan con seña por turno pagada (N consultorios) · N links de seña vivos de turnos de plan (N consultorios)».
   Lo existente NO se migra (la seña ya pagada sigue contando; el link vivo se puede pagar hasta vencer): va en el mensaje a TMP.
   A mano:
   ```sql
   SELECT to_regclass('public."PlanPolicyRule"'), to_regclass('public."PlanDeposit"');              -- NULL, NULL
   SELECT table_name, column_name, is_nullable FROM information_schema.columns
    WHERE (table_name, column_name) IN (('BookingFee','ruleId'), ('OnlineChargeAllocation','chargeId'));  -- NO, NO
   SELECT proname, md5(prosrc) FROM pg_proc WHERE proname IN
     ('booking_fee_guard', 'booking_online_deposit_total', 'online_charge_allocation_guard') ORDER BY 1;
   -- 4ef2180ff59f57986472f690dd2090a9 · 40aac19d9ccfab7cd393c97b71bd7a4c · 920b47025ffda766d43a00e954cc4588
   SELECT count(*) FROM "Booking" WHERE "onlineDepositCents" IS DISTINCT FROM booking_online_deposit_total("tenantId", id);  -- 0
   SELECT status, count(*) FROM "OnlineCharge" WHERE "programId" IS NOT NULL AND status IN ('ACTIVE','AUTHORIZED') GROUP BY 1;
   ```
2. **Mensaje a TMP** antes de la ventana (con el conteo de `pre.M38.planBookingDeposits`): la seña y la multa del plan nacen
   apagadas (se configuran en Configuración › General y en Mi agenda); los planes de hoy no cambian; desde el push un turno de
   plan no ofrece seña por turno (lo ya pagado sigue contando).
3. **Backup:** el mismo de la ventana (`npm run db:prod:backup`, verificar con `pg_restore -l`).
4. **Deploy:** `npm run db:prod:deploy` (… M37 → M38 …) **fuera del horario del turnero** → `npm run db:prod:status` →
   «Database schema is up to date!».
5. **Postcheck** (`--post`, inmediatamente): PASS en `post.migrate.checksums` (… M36, M37, M38), `post.M38.objects` («los 10
   objetos existen»), `post.M38.columns`, `post.M38.checks` («9 CHECK validados · definiciones = las del SQL de M38 · las 2 tablas
   con sus 7 CHECK y ninguno de más»), `post.M38.fks` («12 FK validados…»; el título dice «6 compuestas» y son 8: cosmético, W0-REV-2 de CF6b), `post.M38.indexes` («19 índices válidos y exactos; 8
   únicos; 8 parciales»), `post.M38.triggers`, `post.M38.rls`, `post.M38.md5` (las 5 de M38 + las 4 que no toca),
   `post.M38.depositDrift` («0 turnos con drift»), `post.M38.sources` («0 filas fuera de «exactamente una» · 0 cargos con la regla
   del plan · 0 asignaciones de una seña · 0 planes con foto · 0 reglas del plan · 0 señas» recién migrado; los conteos son
   informativos), `post.md5.plan_policy_rule_guard` / `plan_deposit_guard`, y los de M28/M33 que M38 cambia (P0-3):
   `post.M28.columns` («… y las 13 de la tabla (con M38)»), `post.M28.functions`, `post.M33.columns`, `post.M33.checks` («las 3
   tablas con sus 12 CHECK y ninguno de más (+1 de M38 en BookingFee)»), `post.M33.indexes`, `post.M33.functions`. **FAIL** = no
   pushees, pegá la salida. A mano:
   ```sql
   SELECT checksum FROM _prisma_migrations WHERE migration_name = '20261120120000_cf6_plan_sena_multa';
   -- ceb07de479b33ea896dee125938201dc42c45cae5008fad1ddc80e0fbeb3aa95
   SELECT proname, md5(prosrc) FROM pg_proc WHERE proname IN ('booking_fee_guard', 'booking_online_deposit_total',
     'online_charge_allocation_guard', 'plan_policy_rule_guard', 'plan_deposit_guard') ORDER BY 1;
   -- f38062009eaf6729dc0684decee14797 · 8b9297672e94bed0481d9f1f6b78f223 · ae228c88c85287b377099c5bdb7623e1 ·
   -- 03f7c1e27fbd864583909526e97a2188 · 6387cd30090fe7242bd4eead1da5e529
   SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname IN ('PlanPolicyRule','PlanDeposit');  -- t, t
   SELECT count(*) FROM "Booking" WHERE "onlineDepositCents" IS DISTINCT FROM booking_online_deposit_total("tenantId", id);  -- 0
   ```
6. **Push** (Martin) del código. Nada en Supabase ni en Vercel **por M38**.
**Si M38 cae por `lock_timeout` (`55P03`) o deadlock (`40P01`):** M38 vuelve atrás ENTERA (P3009, el LOCK de las 3 tablas es la
primera sentencia: sin trabajo hecho); M36 y M37 ya quedaron aplicadas y M39 no se aplicó (`migrate deploy` frena en la
fallida). `npm run db:prod:precheck -- --pre` otra vez (`pre.state.M38` «pendiente», `pre.M38.absent` PASS y
`pre.M38.lastMigration` PASS con «última = 20261119120000_cf6_ejercicios_autor»; mirá `pre.activity.locks` / `longTx` y
`pre.M38.activity`: el panel de planes, un cierre de turno o un webhook de un pago del plan son la causa típica) → `npx prisma
migrate resolve --rolled-back 20261120120000_cf6_plan_sena_multa` (con el `.env.prod.local`, §2.4) → reintentar `npm run
db:prod:deploy` sin uso (aplica M38 **sola** y sigue con M39). Se reintenta sin backup nuevo.
**Rollback:** revertir el código sin tocar M38. El código viejo no escribe nada de lo nuevo (ni reglas, ni fotos, ni señas, ni
asignaciones de seña, ni cargos de plan) y sigue andando igual. **Si con el código nuevo ya hubo señas cobradas a mano o cargos
de turnos de plan:** el código viejo subestima «Pagado» del plan (su lectura une la asignación con `OnlineCharge` por JOIN interno
y no ve la seña; lo cobrado de antemano del turno SÍ la cuenta, por la función de la base) y el portal no lista los cargos de
turnos de plan (su JOIN interno a `AbsenceFeeRule` los deja afuera). Además, el export completo del consultorio del código
viejo falla si existe una asignación de una seña (`chargeId` NULL contra un cliente Prisma que lo tipa no nulo,
`lib/tenant-export-internal.ts`; W0-REV-1 de CF6b). **Caja, Ingresos y Reportes no muestran la seña cobrada a mano** (el
código viejo no tiene su rama, `manualPlanDepositCollectedItemsSql`, y los turnos que cubrió quedan MERCADO_PAGO sin
cobrador, fuera de la rama a mano): **el arqueo del día de un cobro de seña no cierra hasta volver a deployar; avisá a
TMP**. El motor viejo puede liberar asignaciones de la seña en turnos cancelados o ausentes (`reverseReason 'released'`, una
escritura que el guard acepta): vuelven como crédito de la seña al redeployar. Un reintegro de un pago FULL duplicado sobre
un turno cubierto por la seña lo deja «Reintegrado» (el `planCovered` viejo del webhook no ve la seña; CF6b lo arregla)
(ZA-2 de CF6b). Nadie pierde datos y, al volver a deployar el código nuevo, se ve todo de nuevo. Sacarla = migración nueva con DROP de las 2 tablas, las 3 columnas y las 2 funciones, y las 3 funciones de
vuelta a su cuerpo de M28/M33 (`SET NOT NULL` solo si no quedó ninguna fila con la otra fuente / regla): pierde las reglas y las
señas; no se hace sin decisión de Martin.

**M39 en prod (SUP-MIG, tanda CF6c · ola W0, 18-nov —el timestamp dice 21-nov—; `wip-20/cf6-design-sup-leg.md` §C.00 + §C.2, ADR-054).**

⚠️ **Una migración nueva** (`20261121120000_cf6_supresion` = M39, sola en su ola W0; en `develop`, **pendiente en prod**).
**Estado (cierre de CF6c, 18-nov):** aplicada solo en el Docker local (`migrate status` al día, 67; `--post` local 170 PASS · 0 WARN
· 0 FAIL · 3 SKIP; `migrate diff` = las 41 sentencias de siempre, M39 no suma nada). **No se aplica sola:** sale en la ventana
del push único de CF6, al final de CF6c, **cuarta y última** (M36 → M37 → M38 → M39), con el `--pre` → mensaje a TMP →
backup → deploy → `--post` de abajo y **antes** del push del código. **Aditiva**: 1 tabla, 5 índices (3 únicos parciales),
1 función y 2 triggers; ningún DROP ni ALTER de tablas existentes, sin backfill, sin GRANT (DEFAULT PRIVILEGES). SQL LITERAL
de §C.2 (P0C-1), con `BEGIN` / `SET LOCAL lock_timeout = '5s'` / `COMMIT`.
Compatible con el código de prod previo al push: ese código no la lee ni la escribe (la tabla nace vacía). **El rollback de
código es seguro.**
Objetos:
- **`PatientErasureRequest`** (constancia y estado del pedido de supresión a pedido del titular, Ley 25.326 art. 16): `threadId`
  (el ticket LEAD de privacidad, FK `PatientErasureRequest_threadId_fkey` RESTRICT / NO ACTION), `userId` (la CUENTA, **sin FK**:
  la fila sobrevive a la supresión), `status` OPEN → AWAITING → CONFIRMED → EXECUTED o CLOSED, el hash del token de
  confirmación con su envío / vencimiento / contadores, quién y cuándo ejecutó, `result` (JSONB, solo conteos e ids, ≤ 16 KiB),
  los sellos `authDeletedAt` / `noticeSentAt` y el cierre con motivo. 22 columnas, sin PHI.
- **6 CHECK** (`PatientErasureRequest_{status,identity,token,counters,executed,closed}_check`; P0C-2: no son 7): la forma de cada
  estado (sin identidad no hay CONFIRMED; el hash solo en AWAITING y con vencimiento ≤ 7 días; hasta 3 envíos y 10 intentos;
  EXECUTED con resultado objeto; CLOSED con motivo de la lista).
- **Índices:** `_threadId_idx`, `_status_createdAt_idx` y los únicos **PARCIALES** `_userId_live_key` / `_threadId_live_key`
  (WHERE status IN ('OPEN','AWAITING','CONFIRMED'): un pedido vivo por cuenta y por ticket) y `_userId_executed_key` (WHERE
  status = 'EXECUTED': una cuenta se suprime UNA vez).
- **`patient_erasure_request_guard()`** (INVOKER, `search_path` fijo, md5 `6371257304f762b236cf2d8d34e464b4`) con los triggers
  `PatientErasureRequest_guard` (BEFORE UPDATE OR DELETE) y `PatientErasureRequest_no_truncate`: DELETE / TRUNCATE → P0001
  también al owner; identidad inmutable (`id`, `threadId`, `userId`, `createdAt`, `openedByUserId`); CLOSED congelado;
  EXECUTED admite solo `authDeletedAt` / `noticeSentAt`, una vez. La base **no** restringe las transiciones: las hace el CAS
  de la app (P0C-H21).
- **RLS ENABLE + FORCE sin policies** (SERVICE_ONLY en `scripts/guard-tenant-isolation.mjs`, 15): `kinesoft_app` ve 0 filas y
  no inserta; la escribe solo el canal service.
- NO toca `pp_no_hard_delete()` (`cb3b6ac325a83c73be10b128643e9389`) ni ninguna tabla existente.
Drift aceptado (bloque «CF6 M39: DRIFT ACEPTADO» de `schema.prisma`; si `migrate dev` / `migrate diff` lo propone borrar, no se
acepta): los 6 CHECK, los 3 parciales, la función, los 2 triggers y ENABLE/FORCE. La FK simple sí está en el schema (sin drift).
**Locks (hasta el COMMIT):** SHARE ROW EXCLUSIVE breve sobre `SupportThread` (la FK de la tabla nueva). Frena un instante la
escritura de tickets (un lead de `/contacto`, una respuesta en `/plataforma/mensajes`, el cierre de un ticket). `lock_timeout`
5 s. `pre.activity.locks` mira `SupportThread` (P0C-3).
**Verificada en SUP-MIG (18-nov), contra el Docker local; re-verificada en el ZG de CF6c (18-nov: `migrate status` 67, `--post` 170 PASS):**
- `migrate deploy`: 67 (aplicó M39). `npx prisma generate` con el modelo `PatientErasureRequest` y la back-relation
  `SupportThread.erasureRequests`.
- Objeto por objeto con psql: las 22 columnas (9 `timestamp(3)`, `result` jsonb, `status` DEFAULT 'OPEN', contadores DEFAULT 0);
  los 6 CHECK convalidados con la definición de `M39_CHECK_DEFS`; la FK `FOREIGN KEY ("threadId") REFERENCES "SupportThread"(id)
  ON DELETE RESTRICT`; la PK y los 5 índices con la definición de `M39_INDEX_DEFS` (los 3 parciales con su WHERE); los 2
  triggers habilitados con `M39_TRIGGER_DEFS`; la función INVOKER con `search_path=pg_catalog, public` y md5(prosrc) =
  `6371257304f762b236cf2d8d34e464b4` (= el previsto en C.00.2 = md5 del cuerpo entre los `$$` del migration.sql, en
  `EXPECTED_MD5`); ENABLE + FORCE con 0 policies; `kinesoft_app` / `kinesoft_service` con SELECT/INSERT/UPDATE/DELETE (sin
  TRUNCATE) por DEFAULT PRIVILEGES; 0 GRANT a anon/authenticated; `pp_no_hard_delete` sin cambios.
- `[CF6-MIG39-1..6]` (`tests/integration/cf6-sup-mig.test.ts`) en los 3 roles, más `inf-prod-precheck`, `cf6-psm-mig`,
  `cf6-ejp-mig` y `cf6-gd-mig` con la expectativa acumulada (P0C-4); `guard-tenant-isolation` SERVICE_ONLY (15).
- sha256 de `migration.sql` = checksum de `_prisma_migrations` = `PENDING_MIGRATIONS`:
  `dbc3e3c74c1339251137960ddaea8001c939ad290463aa4532f1d57a3180fa86`.
- `--post` local: 170 PASS · 0 WARN · 0 FAIL · 3 SKIP. `--pre` local con M39 aplicada: `pre.state.M39` WARN «ya aplicada» y sus
  4 gates en SKIP; con M39 DESHECHA en una tx con ROLLBACK, `pre.M39.absent` y `pre.M39.supportThread` en PASS (`[CF6-MIG39-6]`).
  `pre.LEG.portalTerms` PASS («0 cuentas del portal con los legales aceptados, todas con la versión vigente (2026-10-31)»).
**Orden, sin saltear (parte del push de CF6, «Estado y orden vigente»):** `db:prod:precheck -- --pre` → mensaje a TMP (con
`pre.M39.info`) → `db:prod:backup` → `db:prod:deploy` (M36 → M37 → M38 → M39, fuera del horario del turnero por M38) →
`db:prod:status` → `db:prod:precheck -- --post` (inmediatamente) → push.
1. **Precheck** (`--pre`, solo lectura). Gates de M39 (FAIL frena): `pre.state.M39` PASS «pendiente: la aplica este deploy»;
   `pre.M39.absent` PASS («ninguno de los 7 objetos existe todavía»: la tabla, la función, los 2 triggers y los 3 parciales,
   por nombre); `pre.M39.lastMigration` PASS («última = 20261117120000_bc_guardas_import_autor (M36 → M37 → M38 → M39 van
   juntas, en ese orden)» en el push único; si M36..M38 ya estuvieran aplicadas, «última = 20261120120000_cf6_plan_sena_multa»);
   `pre.M39.supportThread` PASS («SupportThread_pkey válida · 11 columnas de C-SUP4 presentes»). **`pre.M39.info`**
   (informativo, sin PHI, nunca FAIL): «N tickets de privacidad abiertos de la web (LEAD) · N de un consultorio (TENANT, no se
   vinculan) · N cuentas del portal dadas de baja por la persona · N archivadas por Plataforma»: son las candidatas a un pedido
   después del deploy. `pre.activity.locks` mira además `SupportThread`. **`pre.LEG.portalTerms`** (corre siempre, grupo LEG):
   PASS = toda cuenta del portal que aceptó los legales lo hizo con `LEGAL_VERSION`; FAIL = hay cuentas con otra versión (con el
   gate por versión del portal de LEG-GATE volverían a la pantalla de aceptación al deployar): frená y revisá. A mano:
   ```sql
   SELECT to_regclass('public."PatientErasureRequest"'),
          (SELECT count(*) FROM pg_proc WHERE proname = 'patient_erasure_request_guard');           -- NULL, 0
   SELECT count(*) FROM pg_class WHERE relname IN ('PatientErasureRequest_userId_live_key',
     'PatientErasureRequest_threadId_live_key', 'PatientErasureRequest_userId_executed_key');         -- 0
   SELECT kind, count(*) FROM "SupportThread" WHERE source = 'PRIVACY' AND status = 'OPEN' GROUP BY 1;
   SELECT "termsVersion", count(*) FROM "PatientUserProfile" WHERE "termsAcceptedAt" IS NOT NULL GROUP BY 1;  -- solo 2026-10-31
   ```
2. **Mensaje a TMP** antes de la ventana: desde el push, un paciente puede pedir la supresión de su cuenta del portal (desde
   «Eliminar mi cuenta» o por `/contacto`); el consultorio recibe un aviso cuando se ejecuta. El borrado de fichas queda
   apagado hasta los Términos v2 (D-CF6-C1).
3. **Backup:** el mismo de la ventana (`npm run db:prod:backup`, verificar con `pg_restore -l`).
4. **Deploy:** `npm run db:prod:deploy` (… M38 → M39) → `npm run db:prod:status` → «Database schema is up to date!».
5. **Postcheck** (`--post`, inmediatamente): PASS en `post.migrate.checksums` (… M38, M39), `post.grants.app`,
   `post.M39.objects` («PatientErasureRequest: 22 columnas exactas · FK a SupportThread RESTRICT …»), `post.M39.checks` («6 CHECK
   validados · definiciones = las del SQL de M39 · la tabla con sus 6 CHECK y ninguno de más»), `post.M39.indexes` («la PK y 5
   índices válidos y exactos; 4 únicos; 3 parciales (drift aceptado)»), `post.M39.guard` («md5 = 6371257304f762b236cf2d8d34e464b4 ·
   INVOKER con search_path fijo … · PatientErasureRequest_guard, PatientErasureRequest_no_truncate»), `post.M39.rls` («1 tablas con
   ENABLE + FORCE; 0 policies exactas») y `post.M39.ppNoHardDelete` («md5 = cb3b6ac325a83c73be10b128643e9389»). **FAIL** = no
   pushees, pegá la salida. A mano:
   ```sql
   SELECT checksum FROM _prisma_migrations WHERE migration_name = '20261121120000_cf6_supresion';
   -- dbc3e3c74c1339251137960ddaea8001c939ad290463aa4532f1d57a3180fa86
   SELECT md5(prosrc) FROM pg_proc WHERE proname IN ('patient_erasure_request_guard', 'pp_no_hard_delete') ORDER BY proname;
   -- 6371257304f762b236cf2d8d34e464b4 · cb3b6ac325a83c73be10b128643e9389
   SELECT relrowsecurity, relforcerowsecurity, (SELECT count(*) FROM pg_policies WHERE tablename = 'PatientErasureRequest')
     FROM pg_class WHERE relname = 'PatientErasureRequest';                                           -- t, t, 0
   SELECT count(*) FROM pg_constraint WHERE conrelid = '"PatientErasureRequest"'::regclass AND contype = 'c';  -- 6
   ```
6. **Push** (Martin) del código. Nada en Supabase **por M39**. En Vercel, `PLATFORM_INBOX_EMAIL` en Production antes de la
   primera supresión real (no por la migración: por ZA-3 de CF6c, ver «Push único de CF6», paso 1).
**Si M39 cae por `lock_timeout` (`55P03`) o deadlock (`40P01`):** M39 vuelve atrás ENTERA (P3009; nada quedó creado); M36, M37 y
M38 ya quedaron aplicadas. `npm run db:prod:precheck -- --pre` otra vez (`pre.state.M39` «pendiente», `pre.M39.absent` PASS y
`pre.M39.lastMigration` PASS con «última = 20261120120000_cf6_plan_sena_multa»; mirá `pre.activity.locks` / `longTx`: un ticket
abierto en `/plataforma/mensajes` o un lead de `/contacto` en vuelo son la causa típica) → `npx prisma migrate resolve
--rolled-back 20261121120000_cf6_supresion` (con el `.env.prod.local`, §2.4) → reintentar `npm run db:prod:deploy` (aplica M39
**sola**). Se reintenta sin backup nuevo.
**Rollback:** revertir el código sin tocar M39. El código viejo no la lee ni la escribe; los pedidos ya creados quedan como
constancia (nadie los ve hasta volver a deployar). Si con el código nuevo ya se ejecutó una supresión, lo borrado no vuelve con
el rollback (ni debe: es a pedido del titular); la constancia queda en la tabla. Restaurar un backup anterior a una supresión
la revive: seguir [«Repetir supresiones después de un restore»](#repetir-supresiones), abajo. Sacarla = migración nueva con
DROP de la tabla y la función: pierde las constancias; no se hace sin decisión de Martin.

**M40 en prod (QF-MIG, tanda CF6d · ola W0, 18-nov —el timestamp dice 22-nov—; plan §37.9 «Anexo D» D.1/D.2 y `wip-20/cf6d-design.md` §1-§2, ADR-055).**

⚠️ **Una migración nueva** (`20261122120000_cf6d_nota_consultorio` = M40, sola en su ola W0; en `develop`, **pendiente en prod**).
**Estado (W0 de CF6d, 18-nov):** aplicada solo en el Docker local (`migrate status` al día, 68; `--post` local 174 PASS · 0 WARN
· 0 FAIL · 3 SKIP; `migrate diff` = las 41 sentencias de siempre, M40 no suma nada). **No se aplica sola:** sale en la ventana
del push único de CF6, **quinta y última** (M36 → M37 → M38 → M39 → M40), con el `--pre` → mensaje a TMP → backup → deploy →
`--post` de abajo y **antes** del push del código. **Aditiva**: 4 columnas NULL sin DEFAULT, 3 CHECK y 1 índice parcial; ningún
DROP, sin backfill, sin trigger, sin FK, sin tabla nueva (`guard:isolation` sin impacto). SQL LITERAL de D.1, con `BEGIN` /
`SET LOCAL lock_timeout = '5s'` / `COMMIT`.
Compatible con el código de prod previo al push: el cliente de Prisma viejo lista SUS columnas y las nuevas nacen NULL; nada
viejo las lee ni las escribe. **El rollback de código es seguro.**
Objetos:
- **`Patient.officeNote`** (TEXT): la «Nota del consultorio», interna y NO clínica (no es `notes`, la HC congelada de M32). La ve y
  la edita todo el que abre el perfil; nunca el paciente. **`officeNoteUpdatedAt`** (`timestamp(3)`) y
  **`officeNoteUpdatedByUserId`** (TEXT, id de UserProfile **sin FK**, rastro): la última edición («Editada por <nombre> · dd/mm»).
- **`PatientImportRow.note`** (TEXT): la nota de la fila mientras se revisa una importación (la purga y la supresión la ponen en NULL).
- **3 CHECK:** `Patient_officeNote_check` y `PatientImportRow_note_check` (NULL, o ≤ 2000 caracteres con al menos uno visible:
  rechazan '', blancos y saltos solos) y `Patient_officeNote_stamp_check` (fecha y autor juntos; una nota no nula exige el
  sello; nota NULL con sello = «la borró X»).
- **Índice PARCIAL** `PatientImportRow_tenantId_resultPatientId_applied_idx` (`tenantId`, `resultPatientId`) WHERE
  `resultPatientId IS NOT NULL AND status = 'APPLIED'`: la pestaña «Ya importados» («¿a este paciente ya lo importó un lote
  confirmado?»). No es único.
Drift aceptado (bloque «CF6d M40: DRIFT ACEPTADO» de `schema.prisma`; si `migrate dev` / `migrate diff` lo propone borrar, no se
acepta): los 3 CHECK y el parcial. Las 4 columnas sí están en el schema (sin drift).
**Locks (hasta el COMMIT):** primero ACCESS EXCLUSIVE sobre `PatientImportRow` (staging, fría: ALTER + validación del CHECK + el
CREATE INDEX, sin CONCURRENTLY porque Prisma corre la migración en una tx) y **al final** sobre `Patient` (ALTER + 2 CHECK sobre
columnas recién creadas, todas NULL: la tabla caliente queda tomada lo mínimo, molde M36). Una subida, una confirmación o un
deshacer de una importación en curso toman las dos tablas en el otro orden: **candidato a 40P01** → la ventana va **sin
importaciones abiertas** (`pre.M40.activity`). `lock_timeout` 5 s. `pre.activity.locks` mira `PatientImportRow` (justo después de
`Patient`).
**Verificada en QF-MIG (18-nov), contra el Docker local:**
- `migrate deploy`: 68 (aplicó M40). `npx prisma generate` con los 4 campos.
- Objeto por objeto (catálogo): `officeNote` / `officeNoteUpdatedByUserId` / `note` = `text YES` sin DEFAULT, `officeNoteUpdatedAt`
  = `timestamp YES` precisión 3, sin DEFAULT (`atthasmissing` false: solo catálogo); los 3 CHECK convalidados con la definición de
  `M40_CHECK_DEFS` (`CHECK (((note IS NULL) OR ((char_length(note) <= 2000) AND (note ~ '\S'::text))))`, ídem `"officeNote"`, y
  `CHECK (((("officeNoteUpdatedAt" IS NULL) = ("officeNoteUpdatedByUserId" IS NULL)) AND (("officeNote" IS NULL) OR
  ("officeNoteUpdatedAt" IS NOT NULL))))`); el índice válido, no único, con la definición de `M40_INDEX_DEFS` (`… USING btree
  ("tenantId", "resultPatientId") WHERE (("resultPatientId" IS NOT NULL) AND (status = 'APPLIED'::text))`); 0 FK nuevas.
- Sin reescritura: `[CF6D-MIG2]` deshace M40 en una tx con ROLLBACK, re-corre el DDL literal y ni `Patient` ni `PatientImportRow`
  cambian de `relfilenode` ni sus filas de `xmin`.
- `[CF6D-MIG1..6]` (`tests/integration/cf6d-mig.test.ts`) en los 3 roles (app, owner, service), más `inf-prod-precheck`,
  `imp-mig`, `cf6-sup-mig`, `cf6-psm-mig`, `cf6-gd-mig` y `cf6-ejp-mig` con la expectativa acumulada; `[CF6D-MIG4]`: el índice
  nuevo es **elegible** para la consulta de «Ya importados» (prueba del índice; la consulta real de la subida pasó a un CTE con
  mapa `jsonb`, QF-STG2, y la custodia `[CF6D-STG3]`). `post.M40.columns` cae también con un índice hecho a mano sobre las
  columnas nuevas (W0-REV-1, `[CF6D-MIG5]`).
- **Gate final ZG de CF6d (18-nov):** `migrate deploy` / `status` 68 al día, `--post` local 174 PASS · 0 WARN · 0 FAIL · 3
  SKIP, `migrate diff` 41 (M40 no suma), integración completa en los 3 roles.
- sha256 de `migration.sql` = checksum de `_prisma_migrations` = `PENDING_MIGRATIONS`:
  `c476db7b0143c43e14088995c21d91bd376f0d6894b484653f88643fbeb5a9ca`.
- `--post` local: 174 PASS · 0 WARN · 0 FAIL · 3 SKIP (`post.M40.*` y `post.M30.columns` / `post.M30.checks` acumulados:
  PatientImportRow con 22 columnas y 8 CHECK). `--pre` local con M40 aplicada: `pre.state.M40` WARN «ya aplicada» y sus 5 gates
  en SKIP (el único FAIL local es `pre.pgdump.version`: el `pg_dump` del PATH de la máquina es más viejo que el server, P0-PRE-H4);
  con M40 DESHECHA en una tx con ROLLBACK, `pre.M40.absent` y `pre.M40.targets` en PASS (`[CF6D-MIG6]`).
**Orden, sin saltear (parte del push de CF6, «Estado y orden vigente»):** `db:prod:precheck -- --pre` → mensaje a TMP (con
`pre.M40.info`; pedir que **no importen pacientes** durante la ventana) → `db:prod:backup` → `db:prod:deploy` (M36 → M37 → M38 →
M39 → M40, fuera del horario del turnero por M38) → `db:prod:status` → `db:prod:precheck -- --post` (inmediatamente) → push.
1. **Precheck** (`--pre`, solo lectura). Gates de M40 (FAIL frena): `pre.state.M40` PASS «pendiente: la aplica este deploy»;
   `pre.M40.absent` PASS («ninguno de los 8 objetos existe todavía»: las 4 columnas, los 3 CHECK y el índice, por nombre);
   `pre.M40.lastMigration` PASS («última = 20261117120000_bc_guardas_import_autor (M36 → M37 → M38 → M39 → M40 van juntas, en ese
   orden)» en el push único; si M36..M39 ya estuvieran aplicadas, «última = 20261121120000_cf6_supresion»); `pre.M40.targets` PASS
   («PatientImportRow.tenantId, PatientImportRow.resultPatientId, PatientImportRow.status son text · PatientImportRow_status_check =
   el de M30 · PatientImportRow con las 21 columnas de M30»). **`pre.M40.activity`** (WARN, nunca FAIL, solo números): «N
   confirmándose · N deshaciéndose · N en revisión (tocados hace menos de 30 min) · N borradores viejos»; con un lote COMMITTING /
   UNDOING o un borrador tocado hace menos de 30 minutos, **esperá a que termine o pedile a TMP que no importe**: no se deploya con
   una importación en curso. **`pre.M40.info`** (informativo, sin PHI): «N importaciones confirmadas en N consultorios · N fichas
   vivas que la próxima importación marcaría «Ya importados»». `pre.activity.locks` mira además `PatientImportRow`. A mano:
   ```sql
   SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public'
      AND ((table_name = 'Patient' AND column_name LIKE 'officeNote%') OR (table_name = 'PatientImportRow' AND column_name = 'note'));  -- 0
   SELECT count(*) FROM pg_constraint WHERE conname IN ('Patient_officeNote_check', 'Patient_officeNote_stamp_check',
     'PatientImportRow_note_check');                                                                  -- 0
   SELECT to_regclass('public."PatientImportRow_tenantId_resultPatientId_applied_idx"');              -- NULL
   SELECT status, count(*) FROM "PatientImportBatch" WHERE status IN ('DRAFT', 'COMMITTING', 'UNDOING') GROUP BY 1;  -- ninguno en curso
   ```
2. **Mensaje a TMP** antes de la ventana: la «Nota del consultorio» en el perfil del paciente (interna, el paciente no la ve) y,
   al importar, la nota por fila, «No importar» y la pestaña «Ya importados»; **que no importen pacientes durante la ventana**.
3. **Backup:** el mismo de la ventana (`npm run db:prod:backup`, verificar con `pg_restore -l`).
4. **Deploy:** `npm run db:prod:deploy` (… M39 → M40) → `npm run db:prod:status` → «Database schema is up to date!».
5. **Postcheck** (`--post`, inmediatamente): PASS en `post.migrate.checksums` (… M39, M40), `post.M40.columns` («4 columnas exactas
   (NULL, sin DEFAULT; solo catálogo) · sin FK (el autor es un rastro)»), `post.M40.checks` («3 CHECK validados · definiciones = las
   del SQL de M40»), `post.M40.index` («PatientImportRow_tenantId_resultPatientId_applied_idx válido y exacto (parcial: drift
   aceptado)»), `post.M40.rows` (informativo: «0 fichas con nota del consultorio · 0 con la nota borrada · 0 filas del import con
   nota» recién migrado) y los ACUMULADOS `post.M30.columns` (título «… (PatientImportRow con la nota de M40)») y `post.M30.checks`
   («… las 2 tablas con sus 8 CHECK y ninguno de más (+1 de M40)»). **FAIL** = no pushees, pegá la salida. A mano:
   ```sql
   SELECT checksum FROM _prisma_migrations WHERE migration_name = '20261122120000_cf6d_nota_consultorio';
   -- c476db7b0143c43e14088995c21d91bd376f0d6894b484653f88643fbeb5a9ca
   SELECT conname, convalidated FROM pg_constraint WHERE conname IN ('Patient_officeNote_check', 'Patient_officeNote_stamp_check',
     'PatientImportRow_note_check') ORDER BY 1;                                                       -- 3 filas, t
   SELECT indisvalid, indisunique, pg_get_indexdef(indexrelid) FROM pg_index
    WHERE indexrelid = to_regclass('public."PatientImportRow_tenantId_resultPatientId_applied_idx"');  -- t, f, … WHERE …
   ```
6. **Push** (Martin) del código. Nada en Supabase ni en Vercel **por M40**.
**Si M40 cae por `lock_timeout` (`55P03`) o deadlock (`40P01`):** M40 vuelve atrás ENTERA (P3009; nada quedó creado); M36..M39
ya quedaron aplicadas. `npm run db:prod:precheck -- --pre` otra vez (`pre.state.M40` «pendiente», `pre.M40.absent` PASS y
`pre.M40.lastMigration` PASS con «última = 20261121120000_cf6_supresion»; mirá `pre.M40.activity` y `pre.activity.locks` /
`longTx`: una importación en curso es la causa típica) → `npx prisma migrate resolve --rolled-back
20261122120000_cf6d_nota_consultorio` (con el `.env.prod.local`, §2.4) → reintentar `npm run db:prod:deploy` (aplica M40
**sola**). Se reintenta sin backup nuevo.
**Rollback:** revertir el código sin tocar M40. El código viejo no la lee ni la escribe: las notas ya cargadas quedan en la base
(nadie las ve hasta volver a deployar) y las filas de importaciones en revisión conservan su nota. Sacarla = migración nueva con
DROP de las 4 columnas y el índice: pierde las notas; no se hace sin decisión de Martin.

**M41 en prod (C6-MIG, GA corrida 6 · ola W0, 21-nov —el timestamp dice 23-nov—; `wip-20/ga-c6-design.md` §2.1/§2.2/§2.6/§2.7, plan «GA» §5.9 OFE).**

⚠️ **Tres migraciones nuevas en la corrida 6 de GA: M41 `ga_planes_oferta`, M42 `ga_sitio_niveles` y M42b
`ga_sesiones_revocadas`.** En la rama `refactor-landing-social-manual`, aplicadas solo en el Docker local; **pendientes en
prod**. No se aplican sueltas: van en el **mismo `db:prod:deploy` que CF6**, después de M40 y **antes del deploy del código**:
M36 → M37 → M38 → M39 → M40 → **M41 → M42 → M42b** (timestamp).
**Qué hace (aditiva):** 2 tablas nuevas, 1 fila sembrada, 4 índices (contando las PK), 1 función, 2 triggers y RLS. Ningún
ALTER sobre tablas existentes, ningún DROP, ningún UPDATE de datos.
- **`SaasOfferConfig`** (GLOBAL_READONLY: ENABLE + FORCE + `SaasOfferConfig_read` FOR SELECT USING (true), sin policy de
  escritura): UNA fila `'default'` con la oferta VIGENTE. Siembra: **15 %** de descuento anual (decisión de Martin del 21-nov:
  cubre la inflación de pagar el año; antes 10 %), Sitio $ 149.000 (`14900000` centavos), **`annualPublic` = false** (etapa
  «lista»: la cara pública queda como hoy; la prende M42d, decisión 3 de Martin del 24-nov), oferta
  lanzamiento prendida en Consultorio y Clínica, sin fechas (las pone M42d). 5 CHECK (singleton, 0..50 %, precio ≥ 0, fechas en orden, planes ⊆
  los tres que se contratan sin NULL y prendida ⇒ al menos uno).
- **`SaasOfferChange`** (SERVICE_ONLY: ENABLE + FORCE, cero policies): historial con vigencia por TIPO (`ANNUAL_DISCOUNT`,
  `SITE_PRICE`, `ANNUAL_PUBLIC`, `LAUNCH_OFFER`, `TRIAL_DAYS`), con CHECK de forma por tipo (cada tipo lleva SUS columnas y
  ninguna otra), FK a `SaasPlanConfig(plan)` RESTRICT y solo inserción por trigger (`saas_offer_change_guard`, INVOKER y
  `search_path` fijo, md5 `d3a6bb3293f25b35d3446e7ec84708f5`; única excepción `appliedAt` NULL → valor; el TRUNCATE también
  rebota, también para el owner).
- **Los días de prueba NO se tocan:** siguen en `SaasPlanConfig.trialDays`. El 30 de Individual lo escribe M42d (WA2).
Drift aceptado (NO borrar si `migrate diff` / `migrate dev` lo propone): todos los CHECK, ENABLE/FORCE, la policy, la función y
los triggers; además el NOT NULL de `SaasOfferConfig.launchPlans` (Prisma no lo expresa en una lista).
**Locks:** SHARE ROW EXCLUSIVE sobre `SaasPlanConfig` por la FK (4 filas, fría). `pre.activity.locks` la mira.
**Compatibilidad:** el código de prod previo al push no conoce estas tablas (sigue leyendo sus constantes). Rollback de código
seguro.
**Verificada en C6-MIG (21-nov), contra el Docker local:** `migrate deploy` 71 (M41, M42, M42b), `prisma generate`; objeto por
objeto con `pg_get_*def` (columnas, 5 + 4 CHECK, 4 índices, FK, función INVOKER + `search_path`, 2 triggers, RLS y la fila
sembrada `15 · 14900000 · f · t · {CONSULTORIO,CLINICA}`); `[GA-OFE-MIG1..5]` (`tests/integration/ga-c6-mig.test.ts`) y
`[GA-OFE-PRE1..2]` (`tests/integration/ga-c6-precheck.test.ts`) con los 2 roles; `guard:isolation` OK (GLOBAL_READONLY 8,
SERVICE_ONLY 16). sha256 = checksum = `PENDING_MIGRATIONS`: `7e508559320f12581121b3f6c06338addf1be350dee8390cf45e90edbb40838e`.
**Precheck** (`--pre`; FAIL frena): `pre.M41.absent` (no existen las 2 tablas, la función ni los 2 triggers);
`pre.M41.lastMigration` («última = 20261117120000_bc_guardas_import_autor (M36 → … → M41 van juntas)» en el push único; si CF6
ya estuviera aplicada, «última = 20261122120000_cf6d_nota_consultorio»); `pre.M41.planConfig` (las 4 filas y la PK sobre
`plan`); **`pre.M41.trialDays`** (informativo: los días de prueba de cada plan, lo que después se confirma en Plataforma).
**Postcheck** (`--post`, inmediatamente): `post.M41.objects` («2 tablas con sus 27 columnas exactas · 1 FK exactas · 4 índices
válidos y exactos»), `post.M41.checks` (9 CHECK exactos), `post.M41.guard` (md5, INVOKER + `search_path`, los 2 triggers),
`post.M41.rls`, `post.M41.seed` (FAIL si no hay exactamente una fila `'default'`; los valores son informativos: «15 % · Sitio
14900000 centavos · pago anual apagado (etapa «lista») · …»).
**Después del deploy:** nada a mano. Los 30 días de Individual, los precios de lista, la vigencia de la oferta y la etapa
«anual» los carga **M42d** (decisiones 3 y 6 de Martin del 24-nov; reemplaza el «a mano desde Plataforma» de la corrida 6).
**Si cae por `lock_timeout` (`55P03`):** vuelve atrás entera (P3009); `--pre` otra vez → `npx prisma migrate resolve
--rolled-back 20261123120000_ga_planes_oferta` (con el `.env.prod.local`, §2.4) → reintentar `npm run db:prod:deploy`.
**Rollback:** revertir el código; las tablas quedan (el código viejo no las lee). Sacarlas = migración nueva con DROP: no sin
decisión de Martin.

**M42 en prod (C6-MIG, GA corrida 6 · ola W0, 21-nov —el timestamp dice 24-nov—; `wip-20/ga-c6-design.md` §2.3/§2.4/§2.6/§2.7, ADR-056).**

**Qué hace (aditiva):** el sitio del consultorio en `/<slug>` pasa a tener niveles («Base» / «Sitio»), más el permiso propio de
`/consultorios`. 3 tablas nuevas, 2 columnas NULL sin DEFAULT sobre tablas existentes (solo catálogo), CHECKs, 7 índices (2
PARCIALES ÚNICOS), 3 policies y 1 INSERT de backfill. Ningún DROP, ningún SET NOT NULL, ningún ALTER sobre `Tenant`, ningún
valor de enum.
- **`TenantSite`** (1:1 perezosa con `Tenant`, CASCADE; RLS de tenant ALL): variante de Base, estilo (`CALIDA | PRECISA |
  EDITORIAL`: el CHECK admite los tres aunque hoy se construya solo «Precisa»), interruptores de sección, Instagram, «Antes de
  venir», el pedido del Sitio, `previewNonce` (sin uso hasta que se sume la vista previa con link privado, diferida) y
  `showcase*` (permiso de `/consultorios`, apagado por defecto, con moderación de Plataforma).
- **`TenantSiteGrant`** (TENANT_READONLY: ENABLE + FORCE, solo `TenantSiteGrant_tenant_select` FOR SELECT; FK RESTRICT): quién
  le dio el Sitio y hasta cuándo (`LEGACY | PLATFORM | PURCHASE | ANNUAL_BONUS`). El nivel NO se guarda: se calcula. Único
  PARCIAL `TenantSiteGrant_live_key` (`tenantId`, `source`) WHERE `revokedAt IS NULL`.
- **`TenantSiteImage`** (CASCADE; RLS de tenant ALL): lateral de Base, portada y galería (hasta 6), con las claves de Storage
  atadas por CHECK al consultorio y al id. Único PARCIAL `TenantSiteImage_single_key` (`tenantId`, `kind`) WHERE `kind IN
  ('BASE_SIDE','COVER')`.
- **`Location.arrivalNote`** (≤ 200, una línea), **`SupportThread.topic`** (`SITE_PRO | SITE_REQUEST`, TEXT + CHECK y NO un
  valor del enum de origen, C6-H1) y el CHECK **`Practitioner_bio_check`** (≤ 400, no vacía; la columna existe desde el init y
  hoy nadie la escribe).
- **Backfill D-GA-5:** todo consultorio que publicó alguna vez (`siteEnabledAt IS NOT NULL OR siteEnabled`) recibe la fila
  `sitegrant_legacy_<tenantId>` LEGACY, sin costo ni vencimiento. Idempotente (id determinista + `ON CONFLICT DO NOTHING`).
Drift aceptado (NO borrar): todos los CHECK, los 2 parciales únicos, ENABLE/FORCE y las policies.
**Locks (hasta el COMMIT):** SHARE ROW EXCLUSIVE sobre `Tenant` por las 3 FK (frena escrituras, no lecturas; C6-H3) y, al
final, ACCESS EXCLUSIVE breve sobre `SupportThread`, `Location` y `Practitioner` (última: se lee en cada carga de agenda).
`lock_timeout` 5 s. `pre.M42.activity` y `pre.activity.locks` las miran.
**Compatibilidad:** el cliente de Prisma viejo no conoce nada de esto y sigue sirviendo la sede de hoy a quien tenga
`siteEnabled`. Nadie escribe `Practitioner.bio` hoy (el CHECK no puede rebotar al código viejo). Rollback de código seguro.
**Verificada en C6-MIG (21-nov):** objeto por objeto con `pg_get_*def` (61 columnas, 24 CHECK —21 en las tablas nuevas + 3 sobre
existentes—, 7 índices con el WHERE exacto de los 2 parciales, 3 FK con su ON DELETE: CASCADE, RESTRICT, CASCADE; 3 policies con
su USING / WITH CHECK); `[GA-SIT-MIG1..10]` y `[GA-SIT-PRE1..6]` con los 2 roles; en local el backfill no creó filas (ningún
consultorio publicado en el Docker). sha256 = checksum = `PENDING_MIGRATIONS`:
`fbe75c1bdd4a763673b10b38a7b0524c19b0aa655084f755fc000b17bee50fb9`.
**Precheck** (`--pre`; FAIL frena): `pre.M42.absent`; `pre.M42.lastMigration` (espera M41, o M33b en el push único);
`pre.M42.targets` (`Tenant_pkey`, `Tenant.siteEnabled` / `siteEnabledAt` timestamp(3), `Practitioner.bio` text, `Location`,
`SupportThread`, `app_current_tenant_id()`); **`pre.M42.bioShape`** (tiene que dar 0; si no, lista `tenantId:id` —nunca el
texto— y se corrigen ANTES: M42 no hace UPDATE); **`pre.M42.legacySites`** (informativo: los slugs que reciben «Sitio» sin
costo, los apagados hoy y los publicados sin fecha: **leelo antes de aplicar**); `pre.M42.storage` (WARN: `practice-assets`
privado, con `image/jpeg`, límite ≥ 1 MB); `pre.M42.activity` (WARN: transacciones de más de 30 s sobre `Tenant`,
`Practitioner`, `Location` o `SupportThread`). Además, **`pre.SIT.reservedSlugs`** (FAIL, corre siempre, grupo `SIT`): ningún
consultorio ni alias con el slug `v` (la ruta de la vista previa del Sitio, ya reservada en `RESERVED_SLUGS`).
**Postcheck:** `post.M42.objects`, `post.M42.checks`, `post.M42.indexes` («7 índices válidos y exactos (2 parciales con su
WHERE: drift aceptado)»), `post.M42.rls`, **`post.M42.legacy`** (todo publicado antes del fin de M42 con su LEGACY vivo y
ninguna fila del backfill de más), `post.M42.legacyGap` (informativo, ver abajo) y `post.M42.rows` (informativo).
**Después del deploy del código:** `--post` **otra vez, enseguida**, y mirar `post.M42.legacyGap`: lo que liste publicó con el
código viejo en la ventana migración → deploy → Plataforma › consultorio › «Sitio web» → Otorgar «Ya lo tenía». Más adelante
esa fila es ruido (un consultorio nuevo con Base también aparece). `post.M42.legacy` es del día del push: una revocación
posterior desde Plataforma la hace caer (como los backfills de M32/M33).
**Si cae por `lock_timeout` (`55P03`) o deadlock (`40P01`):** vuelve atrás entera; M36..M41 quedan aplicadas. `--pre` otra vez
→ `npx prisma migrate resolve --rolled-back 20261124120000_ga_sitio_niveles` → reintentar `npm run db:prod:deploy`.
**Rollback:** revertir el código sin tocar M42 (la sede vieja sigue igual). Sacarla = migración nueva con DROP: pierde los
otorgamientos; no sin decisión de Martin.

**M42b en prod (C6-MIG, GA corrida 6 · ola W0, 21-nov —el timestamp dice 25-nov—; recorte de Martin del 21-nov, no está en el diseño).**

**Qué hace:** `ALTER TABLE "UserProfile" ADD COLUMN "sessionsValidAfter" TIMESTAMPTZ;` (NULL, sin DEFAULT ni backfill; solo
catálogo). Es el corte de sesiones: Martin pidió que cambiar la contraseña o el email cierre las OTRAS sesiones **en el acto**
(antes la ventana era de hasta 1 h, porque el servidor verifica el JWT localmente, PF-0b / SECURITY §11.1). El servidor
rechazará todo token cuyo `iat` sea anterior a la marca; NULL = sin revocación. TIMESTAMPTZ (y no `timestamp(3)` como el resto
de la tabla) porque se compara con el `iat` (instante absoluto). `UserProfile` no tiene RLS y la columna no pide policy (el
userId sale siempre de la sesión).
**Locks:** ACCESS EXCLUSIVE breve sobre `UserProfile` (se lee en cada request con sesión). `pre.activity.locks` la mira.
**Compatibilidad:** el código viejo no la conoce. Rollback de código seguro (la marca queda y nadie la lee).
**Verificada en C6-MIG (21-nov):** `timestamptz` precisión 6, NULL, sin DEFAULT, sin CHECK / índice / FK; ida y vuelta como
instante en cualquier zona de sesión y con los 3 roles (`[GA-SET-MIG1..2]`, `[GA-SET-PRE1]`). sha256 = checksum =
`PENDING_MIGRATIONS`: `cf2f9ba842e4d692075938efb0cbe8ce5d80096db95015f28075aac2935b5eef`.
**Precheck:** `pre.M42b.absent`, `pre.M42b.lastMigration` (espera M42, o M33b en el push único), `pre.M42b.target` (PK sobre
`id`; WARN si `UserProfile` tuviera RLS). **Postcheck:** `post.M42b.column` («timestamptz(6), NULL, sin DEFAULT; sin CHECK,
índice ni FK») y `post.M42b.rows` (informativo, 0 recién migrado).
**Si cae por `lock_timeout`:** `--pre` → `npx prisma migrate resolve --rolled-back 20261125120000_ga_sesiones_revocadas` →
reintentar el deploy.

<a id="m42cd"></a>**M42c en prod (WA2-MIG, GA tanda WA2 · ola W0a, 25-nov; `wip-20/ga-wa2-design.md` §B «M42c», plan «GA» §13.3, ADR-062).**

⚠️ **Dos migraciones nuevas en la tanda WA2 de GA: M42c `ga_wa2_whatsapp_v2` y M42d `ga_precios_lista_anual`.** En la rama
`refactor-landing-social-manual`, aplicadas solo en el Docker local (73 en total); **pendientes en prod**. Van en el **mismo
`db:prod:deploy` del push único**, después de M42b y **antes del deploy del código**: M36 → M37 → M38 → M39 → M40 → M41 →
M42 → M42b → **M42c → M42d** (timestamp). El código sale con `WHATSAPP_MODE=off`.
**Qué hace:** WhatsApp por profesional con coexistencia, aviso de cancelación, consentimiento por defecto y los temas de
ticket de `/condiciones`. Sin RLS nueva, sin tabla nueva.
- **Enums** (fuera de la tx, como M15): `BOOKING_CANCELLED` y `BOOKINGS_CANCELLED` en `WhatsAppTemplateKey` y
  `WhatsAppMessageKind`, al final.
- **`WhatsAppAccount`:** `practitionerId` (TEXT NULL, FK compuesta `WhatsAppAccount_practitioner_tenant_fkey` →
  `Practitioner(id, tenantId)` ON DELETE RESTRICT, con índice), `coexistence` (BOOLEAN NOT NULL DEFAULT false: solo
  catálogo) y `autoReplyMessage` (CHECK 1..600, no en blanco con `~ '\S'`). Dos únicos parciales nuevos,
  `WhatsAppAccount_tenant_clinic_live_key` (`practitionerId IS NULL AND status <> 'DISCONNECTED'`) y
  `…_tenant_practitioner_live_key`, y **`DROP INDEX "WhatsAppAccount_tenant_live_key"`**: la única excepción a «solo aditiva»,
  aprobada por Martin el 24-nov (decisión 5, precedente M6). `phone_live_key` y `waba_live_key` siguen globales.
- **`WhatsAppMessage`:** CHECK `WhatsAppMessage_cancel_refs_check` (NOT VALID + VALIDATE): una cancelación lleva paciente y
  horario, y el lote `seriesCount` 2..500. Compara `"kind"::text` (un valor de enum recién agregado no se usa en la misma tx).
- **`SupportThread_topic_check`:** DROP + ADD en la misma tx como **superset** del de M42 (suma `WITHDRAWAL` y
  `CANCELLATION`, los temas del arrepentimiento y la baja de LEGC). No es excepción: no invalida ninguna fila.
- **`Tenant`:** `waConsentDefault` (NOT NULL DEFAULT false), `waConsentDefaultAt`, `waConsentDefaultByUserId` y
  `waConsentDefaultVersion`, con `Tenant_waConsentDefault_check` (prendido ⇒ fecha, autor y versión no NULL).
Drift aceptado (NO borrar si `migrate diff` / `migrate dev` lo propone): los 2 parciales `*_live_key`, la FK compuesta y los
CHECK.
**Locks:** SHARE ROW EXCLUSIVE sobre `Practitioner` por la FK; ACCESS EXCLUSIVE breve sobre `WhatsAppAccount`,
`WhatsAppMessage`, `SupportThread` y, al final, `Tenant` (se lee
en cada request: por eso va última). La validación del CHECK de la cola recorre `WhatsAppMessage` (en prod, pocas filas: el
modo está en `off` desde T6). `lock_timeout` 5 s. `pre.activity.locks` lo mira.
**Compatibilidad:** el código viejo no lee las columnas nuevas y escribe cuentas con `practitionerId` NULL, que siguen siendo
únicas por el parcial del consultorio. Rollback de código seguro.
**Verificada en WA2-MIG (25-nov), contra el Docker local:** objeto por objeto con `pg_get_*def`; `[GA-WA2-MIG1..12]`
(`tests/integration/ga-wa2-m42c.test.ts`) y `[GA-WA2-PRE1..8]` (`ga-wa2-precheck.test.ts`) con los 2 roles. Corrige dos
trampas del SQL del diseño: el CHECK del `Tenant` exige la versión `IS NOT NULL` explícito (`NULL ~ '…'` es NULL y un CHECK
NULL pasa) y el «no en blanco» usa `~ '\S'` (un `btrim` dejaba entrar puros saltos de línea). sha256 = checksum =
`PENDING_MIGRATIONS`: `699ced5ae0600ce177624d91ca0516ceb9de93d796ac33c9427a2b1fb3ddf78c`.
**Precheck** (`--pre`; FAIL frena):
- `pre.M42c.absent`: no existen las 7 columnas, los 3 CHECK nuevos, la FK ni los 3 índices nuevos.
- `pre.M42c.lastMigration`: «última = M42b», o M33b si M36 → M42d van juntas (el caso del push único).
- `pre.M42c.oldIndex`: lo que borra o reemplaza está como lo dejó el repo (`WhatsAppAccount_tenant_live_key` de M15 y
  `SupportThread_topic_check` de M42, con su definición exacta). Si falta o difiere, frenar: alguien tocó la base a mano.
- `pre.M42c.fkTarget`: `Practitioner_id_tenantId_key` único y válido (el destino de la FK).
- **`pre.M42c.liveAccounts`** (gate, tiene que dar 0): ningún consultorio con más de una cuenta viva.
- `pre.M42c.consents` (informativo, sin PHI): pacientes por estado del consentimiento y consultorios con cuenta viva.
- **`pre.M42c.phoneShapes`** (informativo, sin PHI): por columna de teléfono, cuántos son celular E.164, otro E.164, vacío y
  crudo. No hay backfill (D-TEL-2): el código nuevo lee tolerante y escribe E.164; el número sirve para dimensionar el dry-run
  de después.
**Postcheck:** `post.M42c.columns` (las 7 con su forma exacta), `post.M42c.indexes` (todos los de `WhatsAppAccount` exactos:
el viejo ausente, phone/waba intactos, los 3 nuevos), `post.M42c.checks` (4 CHECK convalidados; `SupportThread_topic_check`
con WITHDRAWAL y CANCELLATION), `post.M42c.fk` (RESTRICT, convalidada), `post.M42c.enums` (los valores nuevos al final, los
viejos sin moverse), `post.M42c.rls` (sin RLS nueva; las dos tablas siguen ENABLE + FORCE con su policy de solo lectura) y
`post.M42c.rows` (informativo). Además `post.M15.indexes`, `post.M15.checks` y `post.M42.checks` pasan a esperar lo de M42c
cuando está aplicada.
**Si cae por `lock_timeout` (`55P03`):** los `ADD VALUE` de los enums quedan (están fuera de la tx y son `IF NOT EXISTS`); la
tx vuelve atrás entera. `--pre` otra vez (el FAIL de `pre.migrations.failed` es el esperado) → `npx prisma migrate resolve
--rolled-back 20261125130000_ga_wa2_whatsapp_v2` → reintentar `npm run db:prod:deploy` (aplica M42c y M42d).
**Rollback:** revertir el código sin tocar M42c. Volver al índice viejo = migración nueva y solo con una cuenta viva por
consultorio; no sin decisión de Martin.

**M42d en prod (PRC-MIG, GA tanda WA2 · ola W0b, 25-nov; `wip-20/ga-wa2-design.md` §D, decisiones 3 y 6 de Martin del 24-nov).**

**Qué hace (solo datos, sin DDL):** publica los precios. Con **el mismo rastro que Plataforma** (historial + auditoría
`platform.billing.plan_price` / `platform.offer.change` con `source: 'M42d'`, actor «Script o cron»), en este orden:
1. Precios de lista: Individual **$ 23.400**, Consultorio **$ 78.900** y Clínica **$ 136.900** por mes (montos ajustados por
   Martin el 29-nov, editados en el mismo archivo porque M42d todavía no corrió en prod; con el 15 %: $ 19.890 / $ 67.065 /
   $ 116.365 por mes y $ 238.680 / $ 804.780 / $ 1.396.380 por año), solo donde
   `priceCents` es NULL **y** el plan no tiene ninguna fila en su historial (un «Consultá» puesto a mano es una decisión).
   Libre no se toca.
2. Prueba de Individual **14 → 30 días**, solo si hoy es 14 y sin historial `TRIAL_DAYS`. Consultorio y Clínica quedan en 0
   hasta BIL.
3. Oferta lanzamiento con fechas: **desde el día (AR) en que corre hasta el 31-03-2027**, solo si hoy no tiene fechas, sin
   historial y si no pasó el 31-03-2027. Conserva los planes y el interruptor vigentes.
4. Último: **etapa «anual» prendida** (`ANNUAL_PUBLIC = true`; 15 % y Sitio bonificado ya los sembró M41), solo con los tres
   precios cargados.
Idempotente: ids deterministas (`m42d_…`), auditoría con `idempotencyKey` y `ON CONFLICT DO NOTHING`; corrida dos veces no
suma filas. Fechas en UTC explícito con el offset −03:00 (no depende del timezone de la sesión).
**Por qué en la migración:** cargarlo a mano después del deploy dejaba la cara pública en «Consultá» entre el deploy y la carga.
Y con `SAAS_BILLING_MODE=off` (prod hoy) **los cambios programados nunca se aplican** (el cron sale antes): por eso escribe
directo, con `appliedAt` = ahora.
**Plata:** con `SAAS_BILLING_MODE=off` no hay cargos ni mails. El mail «Nuevo precio del plan» mira los cambios de los últimos
40 días: si BIL prende el cobro dentro de esa ventana, sale (paridad con la carga manual; D-PRC-3, lo decide BIL).
**Locks:** primero la fila `'default'` de `SaasOfferConfig` y después las de `SaasPlanConfig`, FOR UPDATE (5 filas frías).
`lock_timeout` 5 s.
**Cache:** si corre antes del build (lo previsto), el catálogo y la oferta se regeneran; si corre después, hasta 1-2 h de
«Consultá» o revalidar desde Plataforma.
**Efecto colateral conocido:** con los precios cargados, `/configuracion` suma una sentencia (pf2 45 → 46): `readLedger` de
`lib/saas-billing-internal.ts:1339` cuenta `saasAdjustment` del stub. Es esperado, también en prod.
**Verificada en PRC-MIG (25-nov):** `[GA-PRC-MIG*]` (`tests/integration/ga-prc-mig.test.ts`, dos corridas seguidas sin filas
de más) y `tests/unit/ga-prc-precheck.test.ts` (los valores del SQL = los `M42D_*` del precheck). Los tests que fijaban precios
NULL (`pl-m8`, `saas-billing-cron`, `saas-plan-change`, `ga-c6-mig`, `ga-c6-precheck`, `inf-prod-precheck`) se ajustaron.
sha256 = checksum = `PENDING_MIGRATIONS`: `c2bb53aa2f897d1473ab6d2be811dd3e3fb89caeca8e6ad3b7ae75c41dd09bc2` (29-nov, montos nuevos;
en el Docker local se deshizo lo de M42d, se corrió el SQL nuevo y se actualizó el checksum de su fila: `--post` local 200 PASS ·
0 WARN · 0 FAIL · 3 SKIP).
**Precheck:** `pre.M42d.lastMigration` («última = M42c», o M33b en el push único), `pre.M42d.targets` (gate: los 3 planes,
historial, auditoría con su único de idempotencia y la oferta de M41), y los informativos **`pre.M42d.prices`** (precio de hoy y
cuáles carga), **`pre.M42d.pending`** (aviso: cambios programados sin aplicar; M42d no los pisa), `pre.M42d.trial` y
**`pre.M42d.audience`** (consultorios activos por plan, sin nombres, que verían el precio de lista: los que recibirían el mail
si se prende el cobro). **Leer `prices` y `audience` antes de aplicar.**
**Postcheck:** `post.M42d.prices` (los 3 con su historial; otro precio con historial ajeno = WARN, es Plataforma),
`post.M42d.offer` (etapa «anual» y oferta hasta el 31-03-2027), `post.M42d.trial` (Individual 30), `post.M42d.audit` (cada
cambio con su auditoría `m42d:<id>` y ninguna suelta) y `post.M42d.noPending` (aviso).
**Si cae por `lock_timeout`:** `--pre` → `npx prisma migrate resolve --rolled-back 20261127120000_ga_precios_lista_anual` →
reintentar el deploy (aplica solo M42d).
**Rollback:** revertir el código no saca los precios: siguen en la base y el código viejo los muestra igual (es el catálogo de
PL). Volver atrás un precio o la etapa = Plataforma › Precios, que deja su propio rastro.

**Orden para prod de M41 → M42d (dentro del push único de CF6; lo corre Martin, paso a paso, el agente no toca prod):**

| Paso | Qué | Cuándo |
|---|---|---|
| 0 | Antes de la ventana: `diagnose-auth` S20..S28 y «Secure password change» apagado ([EXTERNAL-CONFIG §0.23](EXTERNAL-CONFIG.md#ga-c7)); confirmar `SAAS_BILLING_MODE=off` y que **`WHATSAPP_MODE` no esté seteada o diga `off`** en Vercel › Production; el abogado vio `/condiciones`, la casilla pretildada y las plantillas ([LEGALES-ABOGADO](LEGALES-ABOGADO.md) A19-A25) | Días antes |
| 1 | `KINESOFT_CONFIRM_PROD=<ref> npm run db:prod:precheck -- --pre`: todos los `pre.M36..M42d.*`, `pre.WEB.*` y `pre.SIT.reservedSlugs` sin FAIL; **`pre.M42c.liveAccounts` en 0**. Leer `pre.M42.legacySites` (a quién le queda el Sitio), `pre.M42c.phoneShapes`, `pre.M42d.prices`, `pre.M42d.pending` y `pre.M42d.audience` | Antes de todo |
| 2 | `npm run db:prod:backup` | Antes de migrar |
| 3 | `npm run db:prod:deploy` → M36 → M37 → M38 → M39 → M40 → **M41 → M42 → M42b → M42c → M42d** | Con poca actividad, fuera del horario del turnero (M38), sin importaciones abiertas (M40) |
| 4 | `npm run db:prod:status` + `KINESOFT_CONFIRM_PROD=<ref> npm run db:prod:precheck -- --post`: `post.M36..M42d.*` sin FAIL | Antes del push |
| 5 | Push del código (lo hace Martin) con `WHATSAPP_MODE=off`: `git checkout main && git merge --ff-only refactor-landing-social-manual && git push origin main` (después, `develop` con ff de la rama; nunca antes de migrar: los Preview usan la base de prod). **Mirar el log de Vercel:** `[vercel-build]` tiene que decir «No pending migrations»; si intenta aplicar algo, frenar. El build de Production auto-migra sin guarda de rama (`scripts/vercel-build.mjs:29-35`) | Después del `--post` |
| 6 | `KINESOFT_CONFIRM_PROD=<ref>` + `--post` otra vez: mirar `post.M42.legacyGap`; si lista algo, Plataforma › consultorio › «Sitio web» → Otorgar «Ya lo tenía» | Apenas termina el deploy |
| 7 | Mirar `/precios` y la home (precio equivalente grande, 15 %, Sitio bonificado, «hasta el 31 de marzo de 2027»), `/condiciones` y los botones del pie («Botón de arrepentimiento», «Darme de baja»: el pedido llega a Plataforma › Tickets con su tema) y el historial de Plataforma › Precios (las filas de M42d como «Script o cron») | Después del deploy |
| 8 | Meta, con el código ya en prod: el checklist de [EXTERNAL-CONFIG §0.13](EXTERNAL-CONFIG.md#whatsapp). `live` sin redeploy de código | Cuando Meta apruebe |

Ninguna tarea de consola en Supabase por estas cinco (el bucket `practice-assets` ya existe, EXTERNAL-CONFIG §0.11).
`WHATSAPP_SIGNUP_FEATURE` **no es nueva** (ya existía en `main`, T6): lo nuevo de WA2 es que la coexistencia la usa, y se
setea recién con el sandbox de Meta en verde (§0.13), no en el push. La única variable nueva de GA es `NEXT_PUBLIC_GA_ID`
(vacía en el push; EXTERNAL-CONFIG §0.25).
**Superado el 26-nov:** el paso 5 de esta tabla (push) se corre con la guía de [«Push de la salida a prod del 26-nov»](#push-ga-26nov)
(rama → `main` por ff, `develop` después, y sin pushear la rama antes de migrar).

<a id="m42e"></a>**M42e en prod (HF-MIG + HF-HIDE, hotfix post-deploy del 29-nov; pedidos de Martin: pasaporte opcional del paciente y «No mostrar» un turno cancelado en la agenda).** Suma también `Booking.agendaHiddenAt` + `agendaHiddenByUserId` (TEXT/TIMESTAMP NULL, sin FK) con `Booking_agenda_hidden_check` (las dos juntas o ninguna): 4 columnas y 3 CHECK; locks en orden PatientUserProfile → Patient → Booking (solo catálogo; el CHECK barre Booking sin reescribirla). El código del hotfix **no puede ir antes** que M42e: el cliente de Prisma nuevo lee las columnas de Booking.

⚠️ **Una migración nueva en el hotfix: M42e `20261130120000_hf_pasaporte`.** Aplicada solo en el Docker local (74); pendiente
en prod, que tiene hasta M42d. Va **sola**, antes del deploy del código del hotfix.
**Qué hace:** `Patient.passport` (el de la ficha de cada consultorio) y `PatientUserProfile.passport` (el de la cuenta del
portal), TEXT NULL sin DEFAULT (solo catálogo, ninguna tabla se reescribe), cada una con su CHECK por nombre
(`Patient_passport_check`, `PatientUserProfile_passport_check`): NULL o 3..30 caracteres, letra o dígito ASCII en las puntas
y en el medio también «.», «-» y espacio (`'^[0-9A-Za-z][0-9A-Za-z. -]{1,28}[0-9A-Za-z]$'`, el estilo del CHECK del DNI de
M27). **Sin índice ni único, a propósito**: un pasaporte repetido no frena un alta. Sin backfill, FK, trigger ni policy (las
dos tablas ya tienen su RLS). El código viejo no las conoce (nacen NULL): el deploy puede ir después sin apuro.
**Locks:** ACCESS EXCLUSIVE breve primero sobre `PatientUserProfile` y al final sobre `Patient` (la caliente), hasta el COMMIT;
la validación de los CHECK barre ~5.600 fichas sin reescribir (milisegundos). `lock_timeout` 5 s. Correr fuera del horario
del turnero y sin importaciones abiertas.
**Verificada en HF-MIG (29-nov):** objeto por objeto en el Docker y `[HF-MIG1..5]` (`tests/integration/hf-mig-pasaporte.test.ts`,
en `test:integration` y `:owner`). `--post` local: 202 PASS · 0 WARN · 0 FAIL · 3 SKIP. sha256 = checksum = `PENDING_MIGRATIONS`:
`dcb6d0794e5ed8dc0a6ade66d4f3139d1be1c166a3dd6ebdde020367e936af33`.
**Precheck:** `pre.M42e.absent` (ni las columnas ni los CHECK) y `pre.M42e.lastMigration` («última = M42d»). Las de M36 → M42d
salen «ya aplicada» (WARN de `pre.state.*`, gates en SKIP): es lo esperado. **Postcheck:** `post.M42e.columns` (text, NULL,
sin DEFAULT; sin FK, único ni índice) y `post.M42e.checks` (los 3 convalidados, con su definición exacta y en su tabla).
**Orden (lo corre Martin, paso a paso; el agente no toca prod):**
1. `KINESOFT_CONFIRM_PROD=<ref> npm run db:prod:precheck -- --pre`: `pre.M42e.*` en PASS y `pre.migrations.pending` = M42e.
2. `npm run db:prod:backup`.
3. `npm run db:prod:deploy` (aplica solo M42e).
4. `npm run db:prod:status` + `KINESOFT_CONFIRM_PROD=<ref> npm run db:prod:precheck -- --post`: `post.M42e.*` sin FAIL.
5. Push del código del hotfix (Martin). El log de Vercel tiene que decir «No pending migrations».
**Si cae por `lock_timeout`:** `--pre` → `npx prisma migrate resolve --rolled-back 20261130120000_hf_pasaporte` → reintentar.
**Rollback:** revertir el código sin tocar M42e (las columnas quedan y nadie las lee). Sacarlas = migración nueva con DROP:
pierde los pasaportes cargados; no sin decisión de Martin.

### <a id="repetir-supresiones"></a>Repetir supresiones después de un restore

> El título es **exacto**: lo nombra el mail de constancia de cada supresión (`lib/email/templates-privacy.ts`,
> `privacyErasurePlatformEmail`). Si se cambia, cambiar las dos cosas juntas (ZF1 de CF6c, ZA-3).

**Cuándo.** Después de restaurar en prod un backup tomado **antes** de una o más supresiones ejecutadas (una supresión
borra en duro: el backup la «revive», con la cuenta, las fichas borradas y sus turnos). No aplica a un rollback de
código: ese no toca la base.

**De dónde sale la lista.** De la bandeja de Plataforma (`PLATFORM_INBOX_EMAIL`): cada supresión ejecutada manda la
constancia «Supresión ejecutada · pedido <id>» con el `requestId`, el `userId` de la cuenta, «Identidad» (link al email de
la cuenta / sesión del portal), «Confirmado: <fecha AR>», «Ejecutado: <fecha AR>» y los conteos, **sin datos personales**.
La tabla `PatientErasureRequest` del backup restaurado no sirve para esto: es la foto de antes. Si la constancia de alguna
supresión no salió (bandeja caída), la tarjeta del ticket la marca «Falta mandar la constancia…» con «Reintentar
limpieza», que la manda una vez desde lo guardado en el pedido (ZA-3 (3)); si el pedido tampoco está en la base
restaurada, solo queda lo que haya en la bandeja.

**Pasos** (Martin, con el agente leyendo cada salida; nada de esto se automatiza):
1. Anotar la fecha y hora del backup restaurado. En la bandeja, buscar «Supresión ejecutada · pedido» con «Ejecutado»
   **posterior** a esa fecha. Una fila por `userId`.
2. Por cada `userId`, en prod (solo lectura): `SELECT id FROM "UserProfile" WHERE id = '<userId>';`. **0 filas** = esa
   supresión no se revivió (el backup ya era posterior o la cuenta no existía): nada que hacer.
3. Si la cuenta volvió, mirar el pedido: `SELECT id, status, "identityVia", "confirmedAt" FROM "PatientErasureRequest"
   WHERE "userId" = '<userId>' ORDER BY "createdAt" DESC;`.
   - **El pedido existe y está CONFIRMED** (el backup se tomó entre la confirmación y la ejecución): abrir el ticket en
     Plataforma › Mensajes → «Ver alcance» → «Suprimir» con el email de la cuenta. Es la misma ejecución de siempre (con
     la vista previa y el `scopeHash`).
   - **El pedido no está** (el backup es anterior al pedido) **o quedó en OPEN / AWAITING**: la app no deja recrear un
     pedido CONFIRMED sin identidad (el CHECK `identity` de M39 exige `identityVia` y `confirmedAt`). Lo único que permite
     hoy es volver a vincular el ticket («Buscar la cuenta») y **pedirle la confirmación al titular** de nuevo, con un
     mensaje que le explique por qué. Un script que reconstruya el pedido desde la constancia es una decisión de Martin
     (no existe).
4. Anotar cada caso en el ticket (nota interna) y avisarle al Titular de cada consultorio afectado si una ficha borrada
   volvió a aparecer mientras tanto (la vería en su lista de pacientes).

**Qué no se repite.** Los mails ya enviados, el `UserSecurityEvent` y el `PlatformAuditEvent` (solo inserción) y lo
que la supresión no tocaba (fichas conservadas). Con el borrado de fichas apagado (hasta el push B de legales, C-SUP12),
una supresión borra solo la cuenta: lo que se revive es la cuenta, sus domicilios y sus dispositivos.

**Deploy de BO** (código de `0d058bb`..`c60014f`, después de M7). Las variables nuevas nacen en su default seguro, así
que el deploy no cambia el comportamiento de nadie salvo lo que se describe abajo.
1. **Antes del deploy (solo lectura):**
   ```sql
   -- (a) Cupos: desde BO2-B rigen también en Configuración y onboarding (Free = 1 profesional; Secretaria y
   --     Facturación no ocupan). Un consultorio por encima de su cupo sigue andando (bajar de plan no saca a nadie),
   --     pero no puede invitar ni subir de rol. Revisar el plan del cliente vivo: darle PRO o seatLimitOverride desde
   --     /plataforma después del deploy.
   SELECT t.id, t.name, t.plan, t."seatLimitOverride",
          (SELECT count(*) FROM "Membership" m WHERE m."tenantId" = t.id AND m."disabledAt" IS NULL
              AND m.role IN ('OWNER','ADMIN','PRACTITIONER')) AS clinicos
     FROM "Tenant" t ORDER BY clinicos DESC;
   -- (b) Consultorios en prueba vencida o impagos: con TENANT_ACCESS_ENFORCEMENT=banner solo ven la banda; con
   --     enforce quedarían en solo lectura. Mirarlos antes de pasar a enforce.
   SELECT id, name, "subscriptionStatus", "trialEndsAt" FROM "Tenant"
    WHERE ("subscriptionStatus" = 'TRIALING' AND "trialEndsAt" < now() + interval '7 days')
       OR "subscriptionStatus" IN ('PAST_DUE','CANCELLED');
   ```
   El primer día del cron, los OWNER de consultorios en prueba con ≤ 7 días o recién vencida reciben el mail de
   recordatorio (prod hoy es demo).
2. **Variables en Vercel (Production)** — todas con su default, ver [EXTERNAL-CONFIG §0.5](EXTERNAL-CONFIG.md):
   `TENANT_ACCESS_ENFORCEMENT` vacía (= `banner`), `PLATFORM_MFA_ENFORCEMENT` vacía (= `off`), `MAINTENANCE_MODE` vacía
   (= `off`), `CRON_SECRET` = `openssl rand -hex 32` (sin él los crons responden 503 y no corren).
3. **M7** (arriba) y **deploy** del código (merge a `main`; el build de Production aplica M7 si no se aplicó a mano).
   `vercel.json` suma `functions` (`app/api/consultorio/export/route.ts` 60 s antes de `app/**/*` 30 s: el orden de las
   claves importa) y `crons` (06:00, 11:00 y 12:00 UTC). En Hobby los crons corren una vez por día a una hora inexacta
   dentro de esa hora; con Pro, exacta (y se puede subir el export a 300 s).
4. **Después del deploy:**
   - superadmin: entrar a `/plataforma-mfa/configurar`, enrolar el TOTP, probar `/plataforma-mfa/verificar`;
   - `PLATFORM_MFA_ENFORCEMENT=enforce` + **redeploy**; recién ahí usar «Entrar como soporte» (el soporte no se usa sin
     MFA en enforce);
   - revisar en `/plataforma/sistema` que `CRON_SECRET` figure presente y en `/plataforma/salud` los detectores;
   - plan / `seatLimitOverride` del cliente vivo (precheck a);
   - `TENANT_ACCESS_ENFORCEMENT=enforce` solo cuando Martin lo decida (antes, cerrar `readonly-residual-actions` de AUDIT).
5. **Vuelta atrás sin código:** `TENANT_ACCESS_ENFORCEMENT=off` (ni la suspensión corta), `PLATFORM_MFA_ENFORCEMENT=off`
   (recuperación si se pierde el TOTP), `MAINTENANCE_MODE=off`; cada cambio pide redeploy. M7 no se revierte (aditiva).

**Deploy de SV en escalones** (después de que M5 esté aplicada, con la cadena o sola). Hecho: prod ya corre con
`REALTIME_DRIVER=supabase` (Tanda A). Sin staging, el paso 3 se corre con `.env.prod.local` y el `--confirm` de prod
(V1-V7 son de solo lectura sobre datos):
1. Vercel env `REALTIME_DRIVER=off` (variable nueva) y deploy del código: nada se conecta y la app es idéntica a SR.
2. Env `SUPABASE_JWT_SECRET` (+ `SUPABASE_JWT_KID` si la clave HS256 es del sistema nuevo de JWT Signing Keys, R4);
   confirmar `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SUPABASE_URL` y `NEXT_PUBLIC_SUPABASE_ANON_KEY` (con
   `REALTIME_DRIVER=supabase` en Production, `lib/env.ts` hace fallar el build si falta cualquiera). El secreto y el
   `kid` son server-only, nunca `NEXT_PUBLIC_` (guard (d)).
3. Staging con `REALTIME_DRIVER=supabase` → verificaciones **V1-V7** (solo lectura sobre datos; `--confirm` = project
   ref de la URL, rechaza localhost; detalle en [EXTERNAL-CONFIG.md §3.1](EXTERNAL-CONFIG.md)):
   ```bash
   npx dotenv -e .env.staging.local -- npx tsx --conditions=react-server scripts/realtime-verify.ts \
     --tenant <tenantId> --confirm=<project-ref>
   ```
   Sale con código 1 si algún chequeo da FAIL. A mano: `/sala` en dos navegadores de staging; «Llegó» en uno aparece
   en el otro.
4. Prod con `REALTIME_DRIVER=supabase` + **redeploy** (la env se lee al cargar el módulo). Rollback sin código:
   `REALTIME_DRIVER=off` + redeploy (la app queda igual que SR, con polling de 60 s en `/sala`).


## 0. Cómo está armado (leer una vez)

| Archivo | Apunta a | Lo usan |
|---|---|---|
| `.env` | El objetivo es **solo DEV**, pero **puede apuntar a PRODUCCIÓN** (AGENTS §4): tratalo como prod. Nunca un `prisma …` pelado ni un `next build` pelado en el repo | Prisma CLI y `@prisma/client` (lo cargan solos), `next dev`/`next build` (debajo de `.env.local`) |
| `.env.local` | Docker :5433, rol app `kinesoft_app` (RLS activa) | `npm run dev:local` (diario), scripts `prisma:*`, tests |
| `.env.prod.local` | **Supabase PROD** (owner): `DIRECT_URL` + `DATABASE_URL` (+ las de Auth para `qa-tenants`, historico/PUSH-DIA F2) | los scripts `db:prod:*` y los de historico/PUSH-DIA F (con `npx dotenv -e .env.prod.local --`) |

`.env.prod.local` lo creás vos (está en `.gitignore` por `.env*.local`) con dos líneas:

```
DIRECT_URL="postgresql://…@aws-1-sa-east-1.pooler.supabase.com:5432/postgres"
DATABASE_URL="postgresql://…@aws-1-sa-east-1.pooler.supabase.com:5432/postgres"
```

> ⚠️ Por qué cambió: con el switch manual, olvidarse de volver el `.env` a DEV
> hacía que el próximo `migrate reset` o seed del §1 pegara en producción.
> Además todos los seeds/scripts ahora imprimen su destino y se niegan a ir a
> una base remota sin confirmación (`assertSafeTarget`).

| Variable | Para qué |
|---|---|
| `DATABASE_URL` | Runtime de la app (rol **sin** BYPASSRLS). En el CLI: la base a migrar. |
| `DIRECT_URL` | Conexión **directa** (5432, sin pooler) — la que usa `prisma migrate`. |
| `DATABASE_URL_SERVICE` | `kinesoft_service` (BYPASSRLS) en prod. Sin esto el panel Plataforma no escribe. |

---

## 1. Local (Docker) — desarrollo

```bash
cd ~/Documents/kinesoft

# 0) La DB tiene que estar arriba (solo el servicio db: adminer usa el 8080 y suele chocar)
docker compose up -d db
docker compose ps                 # kinesoft-db … Up (healthy)

# 1) Aplicar migraciones pendientes (NO usa migrate dev: detecta drift y propone
#    resetear, y puede proponer borrar los índices parciales hechos a mano)
npx dotenv -e .env.local -- npx prisma migrate deploy
npx prisma generate

# 2) Verificar
npx dotenv -e .env.local -- npx prisma migrate status   # → "Database schema is up to date!"
```

**Crear una migración nueva:** a mano, en `prisma/migrations/<YYYYMMDDHHMMSS>_<nombre>/migration.sql`
(aditiva, con el porqué en la cabecera), editar `schema.prisma` en paralelo, y aplicarla con el paso 1.
Verificar objeto por objeto (columnas, índices, policies) y correr `npm run guard:isolation`.

**No correr `npx prisma format` en una sesión:** reformatea **todo** `schema.prisma` (alineación de columnas de
cada modelo) y el diff tapa el cambio real; se vio en ES2a. Se edita a mano solo el bloque que toca la sesión.

**Resetear la base local** (destructivo, solo el dueño; el agente no lo corre):

```bash
npm run prisma:reset     # re-migra y re-siembra el Docker (el seed se niega a ir a una base remota)
# Después del reset: re-crear el rol de app y re-marcar el superadmin
psql "postgresql://kinesoft:kinesoft@localhost:5433/kinesoft?schema=public" -f prisma/roles.local.sql
DATABASE_URL="postgresql://kinesoft:kinesoft@localhost:5433/kinesoft?schema=public" \
  npx tsx scripts/set-platform-admin.ts tu-email@dominio.com
```

---

## 2. Producción (Supabase + Vercel)

> Desde A0b **solo el deploy de Production migra** (`scripts/vercel-build.mjs`); los Preview no.
> Las migraciones son aditivas, así que el código viejo sigue andando si se aplican antes del deploy. Única
> excepción aprobada: M1 `plans_booking_link` dropea `Patient_userId_key` (relaja la unicidad, el código viejo lo
> tolera; §2.4).

### Paso a paso (para cada bloque con migraciones)

**1) Estado** (lee, no escribe; tiene que decir `…supabase.com`):

```bash
npm run db:prod:status
```

**2) Prechecks de solo lectura** que deja el agente para ese bloque (en el SQL Editor o con psql).
Los fijos, antes de cualquier migración:

```sql
-- Migraciones registradas, fallidas o de ramas descartadas
SELECT migration_name, finished_at, rolled_back_at, logs IS NOT NULL AS con_error
FROM _prisma_migrations ORDER BY started_at;
-- Roles (si existen y se crearon con el placeholder viejo, rotalos con roles.supabase.sql)
SELECT rolname, rolbypassrls, rolcanlogin FROM pg_roles WHERE rolname LIKE 'kinesoft%';
```

**3) Backup:**

```bash
npm run db:prod:backup      # pg_dump -Fc → ~/kinesoft-backups/prod-<fecha>.dump
```

**4) Sin staging** (no hay proyecto de staging, decisión del 14-oct; OPS-0 queda opcional): precheck → backup →
deploy, con las migraciones aditivas y compatibles con el código viejo.

**5) Aplicar en prod antes del push** (así el build de Production migra en vacío):

```bash
npm run db:prod:deploy
npm run db:prod:status      # → "Database schema is up to date!"
```

**6) Postcheck** objeto por objeto (`KINESOFT_CONFIRM_PROD=<ref> npm run db:prod:precheck -- --post`, o las queries de cada «Mxx en prod») y
recién ahí el push. Para T3-T7 el paso a paso completo es [PUSH-DIA.md](historico/PUSH-DIA.md); para el Bloque C, «Push
único del Bloque C» en el Apéndice · Histórico (CF6 lo repite, «Estado y orden vigente»).

### Tabla de migraciones (después de las 15 de base)

En orden de timestamp. Todas aplicadas y verificadas en local; el estado en prod va en la última columna y en la nota
de abajo (el `--pre` del precheck lo confirma contra `_prisma_migrations`):

| # | Migración | Qué hace | Ronda |
|---|---|---|---|
| 1 | `20260802220514_wave_service_color_booking_title_patient_diagnosis` | `Service.color`, `Booking.title/description`, diagnóstico del paciente | 4 |
| 2 | `20260802232454_notification_kind_patient_shared` | enum `NotificationKind += PATIENT_SHARED` | 5 |
| 3 | `20260803002623_booking_patient_slot_active_unique` | **Índice único parcial** (paciente+instante, no cancelados) | 6 |
| 4 | `20260803022526_platform_admin_flag` | `UserProfile.isPlatformAdmin` | 7 |
| 5 | `20260803022544_tagkind_add_muscle_discipline` | enum `TagKind += MUSCLE_GROUP, DISCIPLINE` | 7 |
| 6 | `20260803022626_exercise_optional_reps_and_archive` | reps/series opcionales, `durationSeconds`, `archivedAt` | 7 |
| 7 | `20260803022653_exercise_media_and_article` | tablas `ExerciseMedia`/`ExerciseArticle` **+ políticas RLS** | 7 |
| 8 | `20260803183019_user_prefs_catalog` | `UserPreferences.catalogPrefs` (JSON) | 8 |
| 9 | `20260816014954_tenant_agenda_slot_minutes` | `Tenant.agendaSlotMinutes` (vista 30/60 min) | 10 |
| 10 | `20260930120000_tenant_onboarding` | `Tenant.onboardingCompletedAt/phone/whatsapp/publicEmail` + backfill | A3c — **ver §2.1** |
| 11 | `20260930200000_catalog_global` | catálogo global + punteros nullable + RLS de solo lectura | B-pre — **ver §2.2** |
| 12 | `20261001090000_agenda_foundations` | sedes, franjas, excepciones, bloqueos, PS/PP, Booking expand + **backfill** | B-pre — **ver §2.2** |
| 13 | `20261004120000_plans_booking_link` | M1 de Planes: FK turno↔plan/sesión, 2 tablas con RLS, `Patient_userId_key` por consultorio + **backfill** | ES2a — **ver §2.3 y §2.4** |
| 14 | `20261007120000_tenant_verticals` | M2: `Tenant.vertical` + `Tenant.publicBookingEnabled` + REVOKE guardado de `anon`/`authenticated` | EV0 — aplicada en prod (14-oct) — **ver Apéndice** |
| 15 | `20261008120000_billing_paid_at` | M3a: `Booking.copagoPaidAt` + `UserPreferences.dashboardPrefs` (+ CHECK de objeto) | ES3 — aplicada en prod (14-oct) — **ver Apéndice** |
| 16 | `20261009120000_rooms` | M4: `Room` con RLS + `roomId` en franja, turno y bloqueo (FKs compuestas, CHECKs) | SR — aplicada en prod (14-oct) — **ver Apéndice** |
| 17 | `20261013120000_reception_call_realtime` | M5: `Booking.calledAt` (+ CHECK) + `kinesoft_realtime_can_read` + policy guardada de `realtime.messages` | SV — aplicada en prod (14-oct) — **ver Apéndice** |
| 18 | `20261014120000_identity_access` | M6: `Practitioner` único por consultorio (DROP del único global, aprobado), `Membership.disabledAt`, campos de `Invitation`, tabla `EmailLog` con RLS | IAM-1 — **ver «M6 en prod»** |
| 19 | `20261015120000_platform_backoffice` | M7: `Tenant.status` + fechas + `seatLimitOverride`, `UserProfile.disabledAt`, `PlatformAuditEvent` (solo inserción), `SupportSession` (sin vencimiento, parcial una abierta por superadmin), `TenantSlugAlias`; RLS service-only / tenant-readonly | BO0 — **ver «M7 en prod»** |
| 20 | `20261015180000_pl_accounts_billing` | M8: `SaasPlan` + `Tenant.saasPlan` (backfill) y overrides de cupos, `Membership.clinical/grantSettings/grantBilling/disabledReason` (backfill), `Practitioner.publicBookingEnabled` (backfill true), `SaasPlanConfig` (4 filas), historial de precios, cobros (suscripción/cargos/pagos), mensajes, 2FA; RLS global-readonly / service-only / tenant-readonly | PL-0 — **ver «M8 en prod»** |
| 21 | `20261015200000_pl_admin_consultorio` | M8b (solo datos): Consultorio sin tope por tipo; ADMIN con agenda en uso → PRACTITIONER + «Configuración», el resto `clinical=false` | PL-2 — **ver «M8b en prod»** |
| 22 | `20261016120000_saas_payment_method` | M8c: enum `SaasPaymentMethod` + `SaasPayment.method` (NULL = sin informar, sin backfill) | PL-F0 — **ver «M8c en prod»** |
| 23 | `20261017120000_clinical_notes` | M9: `ClinicalNote` (evoluciones de HC, nunca se borran) + `ClinicalNoteRevision` (solo inserción), triggers de inalterabilidad, FKs compuestas, una raíz viva por turno (parcial), RLS; únicos destino en `Booking`/`Practitioner` | EV2-0 — **ver «M9 en prod»** |
| 24 | `20261018120000_perf_fk_indexes` | M10: 13 índices btree de una columna sobre FKs sin índice (`Coverage.patientId`, `Patient.userId`, `Service.tenantId`, `Booking.serviceId`, tags/favoritos…), sin parciales | PF-M — **ver «M10 en prod»** |
| 25 | `20261019120000_public_directory` | M11: opt-in y moderación del directorio en `Tenant`, `Location.provinceCode` (24 jurisdicciones) y `ProfessionalPublicProfile` (perfil por persona con consentimiento, SERVICE_ONLY, CHECK listed ⇒ consentimiento, nombre sin «@», trigger que des-verifica la matrícula) | DIR-1 — **ver «M11 en prod»** |
| 26 | `20261020120000_agenda_secretaria_config` | M12: módulos a medida (`Tenant.moduleGrants/moduleRevokes`), tope de turnos por intervalo (`Tenant` y `Practitioner.bookingCap*`, enum `BookingCapMode`), medio de pago y quién cobró el copago (`Booking.copagoPaymentMethod/copagoCollectedById`, enum `BookingPaymentMethod`), 5 CHECK; backfill: ADMIN con «Planes y pagos» salvo a quien el Titular se lo sacó | T3b-1m — **ver «M12 en prod»** · ✅ en prod (reset 29/30-oct) |
| 27 | `20261021120000_fichas_clinicas` | M14: fichas clínicas (`ClinicalNote.bodyDoc/diagnoses/…`), CIE-11 (`DiagnosisCode` global), diagnósticos del consultorio y favoritos, `PatientDocument` (documentos compartidos al portal) con guard; `clinical_note_guard()` reemplazada sobre M9; firma y logo | FC-0 — **ver «M14 en prod»** · ✅ en prod (reset 29/30-oct) |
| 28 | `20261022120000_turnero_cobros_mp` | M18: cobros online con la cuenta de MP del profesional (`MpAccount`, `MpCredential` sellada, `OnlineCharge` con guard y sync a la seña, `BookingPaymentPolicy`), `Booking.onlineDepositCents` | TP-M — **ver «M18 en prod»** · ✅ en prod (reset 29/30-oct) |
| 29 | `20261023120000_reception_displays` | M17: pantallas de TV de la sala (`ReceptionDisplay`: vínculo por código hasheado, secreto del dispositivo, medio de YouTube por id canónico), 5 enums | MIG (T7) — **ver «M17 en prod»** · ✅ en prod (reset 29/30-oct) |
| 30 | `20261024120000_whatsapp_messaging` | M15: WhatsApp por consultorio (cuenta, credencial sellada, plantillas, cola de mensajes sin cuerpo, entrantes sin texto), consentimiento en `Patient`, respuesta del paciente en `Booking`, `NotificationKind` += 2 | MIG (T6) — **ver «M15 en prod»** · ✅ en prod (reset 29/30-oct) |
| 31 | `20261025120000_saas_mp_subscriptions` | M16: suscripción con débito / MP / transferencia (`anchorDay` default 4, bajada y baja programadas, preapproval pendiente), desglose del cargo, `SaasAdjustment` solo inserción con guard, `SaasPayment_source_mp_check` más laxo | MIG (T6) — **ver «M16 en prod»** · ✅ en prod (reset 29/30-oct) |
| 32 | `20261027120000_support_tickets` | M19: tickets de soporte en /plataforma: origen del ticket (`SupportThread.source`, enum `SupportTicketSource`, backfill TENANT → TENANT_SUPPORT / LEAD → LANDING), «Tomar» (`platformTakenAt/ById`), notas internas `SupportTicketNote` (SERVICE_ONLY) | TK-M (PV) — **ver «M19 en prod»** · ✅ en prod (reset 29/30-oct) |
| 33 | `20261030120000_cf_agenda_rules` | M20: reglas de agenda del feedback del cliente: `Practitioner.allowParallelServices` (default false, sin backfill: otro servicio pisado bloquea), paso del selector del staff y del turnero por consultorio y por profesional (`agendaSlotStepMin` / `publicSlotStepMin`), anticipación del turnero por consultorio (`Tenant.publicMinLeadMinutes`); 5 CHECK | CF-M (CF) — **ver «M20 en prod»** · ✅ en prod (02-nov) |
| 34 | `20261102120000_cf2_profesional_caja` | M21: CF2 profesional y caja: anticipación y contacto del profesional en el turnero (`Practitioner.publicMinLeadMinutes`, `contactWhatsapp` + consentimiento + `showContactInLeadWindow`), avisos de turno online (`notifyBookingEmail/Push`), dispositivos de push web (`PushSubscription`, SERVICE_ONLY), reparto de % entre profesionales (`PractitionerRevenueShare` con trigger de solo cierre), 2 índices parciales de caja en `Booking` | MIG (CF2) — **ver «M21 en prod»** · ✅ en prod (02-nov) |
| 35 | `20261104120000_cf3_precios_sede` | M22: CF3 precio por profesional y sede digital: `PractitionerService.priceCents` (NULL = hereda), `Practitioner.showPublicPrice` (default true) y `showContactForInsured` (WhatsApp para pacientes con obra social, exige el consentimiento de M21), sede en `/<slug>` (`Tenant.siteEnabled` apagada, `siteEnabledAt`, `siteTagline` ≤ 120); 3 CHECK | MIG (CF3) — **ver «M22 en prod»** · ✅ en prod (05-nov) |
| 36 | `20261105120000_cf3_co_titular` | M23: CF3b co-titular (`Membership.grantCoOwner`, solo PRACTITIONER) y matrícula de la persona como dato de seguridad (`UserProfile.licenseKind/Number/Jurisdiction`, `licenseUpdatedAt` puesta por trigger); 4 CHECK, 1 función, 1 trigger | MIG2 (CF3b) — **ver «M23 en prod»** · ✅ en prod (05-nov) |
| 37 | `20261105130000_cf3_practitioner_photo` | M24: CF3b foto de la persona (`UserProfile.photoStorageKey` + `photoUpdatedAt`, bucket `practice-assets` bajo `users/<id>/`) y publicarla en el turnero y la sede por consultorio (`Practitioner.showPhotoPublic`, default false); 2 CHECK | MIG3 (CF3b) — **ver «M24 en prod»** · ✅ en prod (05-nov) |
| 38 | `20261109120000_cf4_version_servicios_avisos` | M25: CF4 versión de `Service` para el lock optimista de servicios (`updatedAt` NOT NULL DEFAULT CURRENT_TIMESTAMP, sin reescribir la tabla) y avisos al celular por persona (`UserPreferences.notificationPrefs` JSONB, NULL = todos prendidos); 1 CHECK | MIG (CF4) — **ver «M25 en prod»** · ✅ en prod (push único 16-nov) |
| 39 | `20261110120000_cf5_cobros_imputacion` | M26: CF5 imputación de un cobro online PAID a otro turno impago del mismo paciente y profesional (`OnlineCharge.imputed*`, una vez, con guard y FK compuesta), la seña va al turno EFECTIVO (trigger con `UPDATE OF status, "imputedBookingId"`) y motivo de anulación `slot_blocked`; 1 CHECK nuevo + 1 reemplazado, 2 FK, 1 parcial, 2 funciones reemplazadas | MIG (CF5) — **ver «M26 en prod»** · ✅ en prod (push único 16-nov) |
| 40 | `20261111120000_pp_portal_paciente` | M27: PP portal del paciente — cuenta del paciente por usuario (`PatientUserProfile`, `PatientUserAddress` con baja lógica) y desafíos del código (`PortalOtpChallenge`), las 3 SERVICE_ONLY; ejercicios compartidos fuera del plan (`PatientExerciseShare`, guard) y pedidos de vínculo (`PortalLinkRequest`), por tenant; plazos del portal y hora del aviso en `Tenant`, ficha creada online y domicilio en `Patient`, marcas de los recordatorios en `Booking`; 29 CHECK, 8 FK, 4 parciales, 2 funciones + 5 triggers (guard de compartidos y sin borrado duro, D-PP-20) | MIG (PP-W0a) — **ver «M27 en prod»** · ✅ en prod (push único 16-nov) |
| 41 | `20261111130000_pp_cobro_plan` | M28: PP cobro por plan — modo de cobro del plan en el portal (`BookingPaymentPolicy.planPaymentMode` DEFAULT `PER_BOOKING`, solo catálogo; `TreatmentProgram.paymentMode`), pago del plan como link FREE con `OnlineCharge.programId` (CHECK de forma, FK simple + 2 compuestas, un link vivo por plan), `OnlineChargeAllocation` (asignación de ese pago a turnos del plan de cualquier profesional, write-once, RLS por tenant; el crédito del plan es derivado) y `onlineDepositCents` = señas + asignaciones con una sola función; 5 CHECK, 10 FK, 2 parciales, 4 funciones nuevas + 2 reemplazadas, 3 triggers | MIG2 (PP-W0b) — **ver «M28 en prod»** · ✅ en prod (push único 16-nov) |
| 42 | `20261112120000_bc_import_pacientes` | M30: BC1 importar pacientes — staging `PatientImportBatch` / `PatientImportRow` (RLS de tenant), DNI único normalizado (`patient_dni_norm`, índice de expresión + parcial, solo vivos), en `Patient` sexo, contactos extra, lote, id externo, marca de auto-asignación y motivo de archivo; trigger que asigna el primer turno de un importado común; **email y teléfono dejan de ser únicos** (DROP de los 2 únicos) | IMP-MIG (BC1) — **ver «M30 en prod»** · ✅ en prod (push único 16-nov) |
| 43 | `20261113120000_bc_ejercicios` | M31: F1 ejercicios — imágenes 4:5 de ejercicios propios (`ExerciseImage`, RLS de tenant, FK compuesta a `Exercise(id, tenantId)`, único de posición DIFERIBLE), `Exercise.updatedAt` (lock optimista) y peso/descanso por defecto, peso/descanso y link público (`publicCode`) en `PatientExerciseShare` | EJ-MIG (F1) — **ver «M31 en prod»** · ✅ en prod (push único 16-nov) |
| 44 | `20261114120000_bc_hc_por_registro` | M32: BC2 HC por registro — `ClinicalAccessGrant` (permisos clínicos AUTHOR/NOTE/FILE/PLAN/CUSTODY, nunca se borran, se revocan una vez; FKs compuestas, únicos parciales de vivos, trigger), `PatientClinicalSummary` (notas y diagnóstico por autor), autor de `PatientFile`, autor y confirmación del suplente en `Session` (trigger), `Booking_hcr_mine_idx` y el CHECK de F1 «revocado ⇒ sin link»; backfills PatientShare → AUTHOR, resúmenes, archivos y sesiones | HCR-MIG (BC2) — **ver «M32 en prod»** · ✅ en prod (push único 16-nov) |
| 45 | `20261115120000_bc_cargos_ausencia` | M33: BC3 cargos por ausencia + 4B de F2 — rastro de cierre en `Booking` (hora de la base por el trigger `Booking_close_stamp`, fuente por camino, `UNKNOWN` para el código viejo), marca 4B «A cargo de la OS» (backfill desde el audit de 3A), `PractitionerBookingPolicy` (plazos y seña por profesional), `AbsenceFeeRule` (multa versionada, solo se cierra), `BookingFee` (cargo, nunca se borra), `OnlineCharge."feeId"` y `online_charge_guard` = M28 + feeId + «fee-applied» | AUS-MIG (BC3) — **ver «M33 en prod»** · ✅ en prod (push único 16-nov) |
| 46 | `20261116120000_bc_archivados` | M34: BC4 Archivados — 25 columnas NULL (`archivedAt` / `archivedByUserId` en 11 tablas, rastro del desvínculo del portal en `Patient`, `TimeBlock.deletedByUserId`, cuenta y domicilios del paciente) y 7 CHECK «archivado ⇒ apagado» (`Booking_archived_check` NOT VALID; `UserProfile_archived_check` con COALESCE). Aditiva | ARC-MIG (BC4) — **ver «M34+M35 en prod»** · ✅ en prod (push único 16-nov) |
| 47 | `20261116130000_bc_archivados_unicos` | M35: BC4 únicos parciales de vivos — VALIDATE de `Booking_archived_check` y los 4 totales (DNI crudo, nombre de la obra social, las 2 claves de `ScheduleException`) pasan a `…_live_key` con `WHERE "archivedAt" IS NULL` (4 `DROP INDEX` aprobados, §34.8; de una vía). Va con M34; si cae por lock, se reintenta sola | ARC-MIG (BC4) — **ver «M34+M35 en prod»** · ✅ en prod (push único 16-nov) |
| 48 | `20261117120000_bc_guardas_import_autor` | M33b: CZ guardas — trigger `Booking_reject_import_undone` (un turno nuevo o un cambio de paciente hacia un «Import deshecho» → P0001, el tercer trigger de `Booking`) + índice `PatientImportRow_batchId_resultPatientId_idx`, y autor clínico inmutable en `PatientFile` / `PatientClinicalSummary` (solo NULL → valor). Aditiva; timestamp posterior a M35, va última | CZ-MIG (CZ) — **ver «M33b en prod»** · ✅ en prod (push único 16-nov) |
| 49 | `20261118120000_cf6_guardas` | M36: CF6a guardas — trigger `PatientFile_no_hard_delete` (DELETE directo de un adjunto → P0001; reusa `pp_no_hard_delete()` de M27, la cascada desde `Patient` pasa) y función + trigger `Booking_reject_import_undone_reopen` (reabrir un turno CANCELLED / NO_SHOW de un «Import deshecho» → P0001 `import-undone`, el cuarto trigger de `Booking`). Aditiva; primera del push de CF6 | GD-MIG (CF6a) — **ver «M36 en prod»** · ✅ en prod (salida de GA, `17473858`) |
| 50 | `20261119120000_cf6_ejercicios_autor` | M37: CF6a ejercicios por autor — `Exercise.audience` ('TENANT' = «Todo el consultorio», default; 'AUTHOR' = «Solo yo») + CHECK `Exercise_audience_check` ('AUTHOR' exige consultorio y autor). Sin backfill (el autor ya es `createdById`), sin índice, sin trigger, RLS sin cambios (la visibilidad por usuario vive en la app). Aditiva; segunda del push de CF6 | EJP-MIG (CF6a) — **ver «M37 en prod»** · ✅ en prod (salida de GA, `17473858`) |
| 51 | `20261120120000_cf6_plan_sena_multa` | M38: CF6b seña y multa del plan — `PlanPolicyRule` (regla versionada), `PlanDeposit` (seña), `TreatmentProgram.planRuleId` (foto), segunda fuente de `OnlineChargeAllocation` (`depositId`) y cargo de turno de plan (`BookingFee.planRuleId`); 3 funciones reemplazadas. Aditiva (2 DROP NOT NULL); tercera del push de CF6, fuera del horario del turnero | PSM-MIG (CF6b) — **ver «M38 en prod»** · ✅ en prod (salida de GA, `17473858`) |
| 52 | `20261121120000_cf6_supresion` | M39: CF6c supresión a pedido — `PatientErasureRequest` (constancia del pedido: estados, hash del token, resultado; SERVICE_ONLY, nunca se borra), 6 CHECK, 3 únicos parciales, guard + 2 triggers, FK RESTRICT a `SupportThread`. Aditiva; cuarta del push de CF6 | SUP-MIG (CF6c) — **ver «M39 en prod»** · ✅ en prod (salida de GA, `17473858`) |
| 53 | `20261122120000_cf6d_nota_consultorio` | M40: CF6d «Nota del consultorio» — `Patient.officeNote` + sello (`officeNoteUpdatedAt`, `officeNoteUpdatedByUserId` sin FK), `PatientImportRow.note`, 3 CHECK y el índice parcial `PatientImportRow_tenantId_resultPatientId_applied_idx` («Ya importados»). Aditiva (4 columnas NULL, solo catálogo); quinta y última del push de CF6, **sin importaciones abiertas** | QF-MIG (CF6d) — **ver «M40 en prod»** · ✅ en prod (salida de GA, `17473858`) |
| 54 | `20261123120000_ga_planes_oferta` | M41: GA oferta configurable — `SaasOfferConfig` (una fila: 15 %, Sitio $ 149.000, etapa «lista», oferta lanzamiento; GLOBAL_READONLY) y `SaasOfferChange` (historial por tipo, solo inserción por trigger; SERVICE_ONLY). Aditiva; sexta del push único | C6-MIG (GA c6) — **ver «M41 en prod»** · ✅ en prod (salida de GA, `17473858`) |
| 55 | `20261124120000_ga_sitio_niveles` | M42: GA sitio en niveles — `TenantSite`, `TenantSiteGrant` (TENANT_READONLY, backfill LEGACY de D-GA-5), `TenantSiteImage`, `Location.arrivalNote`, `SupportThread.topic`, `Practitioner_bio_check`; 2 únicos parciales. Aditiva | C6-MIG (GA c6) — **ver «M42 en prod»** · ✅ en prod (salida de GA, `17473858`) |
| 56 | `20261125120000_ga_sesiones_revocadas` | M42b: GA corte de sesiones — `UserProfile.sessionsValidAfter TIMESTAMPTZ NULL`. Aditiva | C6-MIG (GA c6) — **ver «M42b en prod»** · ✅ en prod (salida de GA, `17473858`) |
| 57 | `20261125130000_ga_wa2_whatsapp_v2` | M42c: GA WA2 WhatsApp v2 — `WhatsAppAccount.practitionerId` (FK compuesta RESTRICT) / `coexistence` / `autoReplyMessage`, 2 únicos parciales de cuenta viva y DROP de `WhatsAppAccount_tenant_live_key` (excepción aprobada, decisión 5), CHECK `cancel_refs`, `SupportThread_topic_check` ensanchado y `Tenant.waConsentDefault*` | WA2-MIG (GA WA2) — **ver «M42c en prod»** · ✅ en prod (salida de GA, `17473858`) |
| 58 | `20261127120000_ga_precios_lista_anual` | M42d: GA precios — solo datos e idempotente: precios de lista, prueba de 30 días, vigencia de la oferta y etapa anual, con historial y auditoría de Plataforma. Última del push único | PRC-MIG (GA WA2) — **ver «M42d en prod»** · ✅ en prod (salida de GA, `17473858`) |
| 59 | `20261130120000_hf_pasaporte` | M42e: hotfix pasaporte + «No mostrar» — `Patient.passport` y `PatientUserProfile.passport` (TEXT NULL) con su CHECK por nombre, y `Booking.agendaHiddenAt` / `agendaHiddenByUserId` con `Booking_agenda_hidden_check` (NULL o 3..30 `[0-9A-Za-z. -]` con letra o dígito en las puntas). Sin índice ni único, a propósito. Aditiva (solo catálogo) | HF-MIG (hotfix 29-nov) — **ver «M42e en prod»** · ⏳ pendiente en prod |

**#1-#32 están aplicadas en prod** desde el reset del 29/30-oct (más las 15 de base de [DEPLOYMENT.md](DEPLOYMENT.md):
47 en total), **#33 (M20) y #34 (M21)** desde el push de CF2 del 02-nov (49), **#35 (M22), #36 (M23) y #37 (M24)**
desde el push de CF3 del 05-nov (52) y **#38 (M25) a #48 (M33b)** desde el push único del Bloque C del 16-nov (**63**).
**#49 (M36) a #53 (M40)**, de CF6 (CF6a..CF6d), y **#54 (M41) a #58 (M42d)**, de GA (corrida 6 y tanda WA2), salieron
juntas con la salida a prod de GA (**73**). Pendiente: **#59 (M42e)**, del hotfix del 29-nov, aplicada solo en local. Local: 74.

⚠️ La #7 además crea políticas RLS (`ENABLE`/`FORCE` + `SELECT` en las dos tablas nuevas).
⚠️ La #3 falla si ya existieran dos turnos activos del **mismo paciente en el mismo instante**
exacto. En local verifiqué 0 casos; si prod tuviera alguno, `migrate deploy` aborta sin
dejar la base a medias y hay que limpiar esos duplicados primero:

```sql
-- Diagnóstico previo (solo lectura) — debería devolver 0 filas:
SELECT "tenantId", "patientId", "scheduledFor", count(*)
FROM "Booking"
WHERE "patientId" IS NOT NULL AND status <> 'CANCELLED'
GROUP BY 1,2,3 HAVING count(*) > 1;
```

### Tareas de prod que van una sola vez (además de migrar)

```bash
# a) Roles: app sin BYPASSRLS + service con BYPASSRLS. Passwords por variable
#    (nunca en el archivo); re-correrlo ROTA los passwords.
set -a; . ./.env.prod.local; set +a
# -hex y no base64: `/`, `+` y `=` rompen las URLs de conexión (hay que guardarlas para Vercel).
APP_PW="$(openssl rand -hex 24)"; SVC_PW="$(openssl rand -hex 24)"
psql "$DIRECT_URL" -v app_password="$APP_PW" -v service_password="$SVC_PW" -f prisma/roles.supabase.sql
echo "app: $APP_PW"; echo "service: $SVC_PW"    # copiarlas a un gestor de contraseñas ahora
#    → después, en Vercel: DATABASE_URL apunta al rol app (pooler 6543)
#      y DATABASE_URL_SERVICE al rol kinesoft_service (cargala ANTES del flip).

# b) Superadmin de plataforma (vos + tu cliente). Pide confirmar el project ref.
DATABASE_URL="$DIRECT_URL" KINESOFT_CONFIRM_PROD=<project-ref> \
  npx tsx scripts/set-platform-admin.ts tu-email@dominio.com
DATABASE_URL="$DIRECT_URL" KINESOFT_CONFIRM_PROD=<project-ref> \
  npx tsx scripts/set-platform-admin.ts --list

# c) Backfill de tags estructurados (Ronda 7; sin esto los filtros de
#    músculo/equipamiento de /biblioteca quedan vacíos en prod). Idempotente.
DATABASE_URL="$DIRECT_URL" KINESOFT_CONFIRM_PROD=<project-ref> \
  npx tsx prisma/backfill-exercise-tags.ts

# d) Bucket de Supabase Storage para la media de ejercicios
#    Crear "exercise-media" PRIVADO en el proyecto de prod (la app usa signed URLs).
```

> Nunca corras `prisma/seed.ts` contra prod: es demo (borra los turnos del tenant `movare`) y
> se niega a ejecutarse contra una base remota.

### Variables de entorno en Vercel (chequeo)

- `DATABASE_URL` → rol de app (**sin** BYPASSRLS)
- `DIRECT_URL` → owner (migraciones)
- `DATABASE_URL_SERVICE` → `kinesoft_service` (BYPASSRLS) — **sin esto el panel Plataforma no escribe**
- `KINESOFT_ALLOW_DEMO_ACTOR` → **NO debe existir en prod** (es el bypass de login local)
- La tabla completa (T3-T7 incluidas, con defaults seguros) está en [DEPLOYMENT.md «Variables de entorno»](DEPLOYMENT.md);
  la lista del día del push, en [PUSH-DIA.md](historico/PUSH-DIA.md) paso B.

---

## 3. Rollback

Prisma no revierte automáticamente. El rollback real es **volver el deploy de Vercel** al commit anterior: las
migraciones son aditivas y el código viejo sigue andando sobre el schema nuevo (columnas nuevas con default, tablas
nuevas sin uso). Si hiciera falta revertir el DDL, se escribe una migración inversa nueva; nunca se edita una ya
aplicada. Sin reset: un `migrate deploy` fallido (P3009) se resuelve como en §2.4 «Si falla: P3009» (Apéndice), con el
backup del día a mano; el down-script de M1 quedó sin uso. Palancas por migración: el paso «Rollback» de cada «Mxx en
prod».

---

## Apéndice · Histórico

> Lo que sigue **ya no se ejecuta**: queda como historia de cómo se llegó al estado actual. El «go-live con reset» del
> 07-oct **no se hizo** (decisiones del 14-oct: sin reset y sin staging); §2.1-§2.4 ya están aplicadas en prod y el push
> único del Bloque C se ejecutó el 16-nov (primera sección, abajo). Donde
> dice «staging primero», hoy vale **«sin staging: precheck → backup → deploy»** (sección «Estado y orden vigente»).

### Push único del Bloque C (decisión 15 del 15-nov): M25 → M35 + M33b — ✅ ejecutado el 16-nov

> ✅ ejecutado el 16-nov (01:30-02:00): `--pre` 103 PASS, backup 1,7 MB, deploy sin errores, `--post` 147 PASS / 1 SKIP.
> En prod desde el 16-nov (push único M25…M33b). Lo que quedó pendiente de P6 está en «Estado y orden vigente».

Lo ejecuta **Martin, paso a paso por chat**: pega la salida entera de cada check y el agente la lee antes del paso
siguiente. Va todo lo que está en `dev-bloque-c` (CF4, CF5, MB2, PP, F2, BC1, F1, BC2, BC3, BC4 y CZ). Plan:
`~/.claude/plans/necesito-que-asumas-el-prancy-rossum.md` §35.6; lo delicado, con cómo probarlo y cómo romperlo, en
[QA «CZ»](QA.md).

**P0 · Consola (días antes, sin tocar prod).**

| Tarea | Por qué | Cómo se verifica |
|---|---|---|
| Node **22.x** en Vercel | `engines` lo pide; el portal con código lo necesita | El log del build dice Node 22 |
| Bucket `exercise-media` (privado, JPEG/PNG, ≥ 1,5 MB) | Si falta, `pre.M31.storage` frena todo el `--pre` | El `--pre` |
| **VAPID (3 variables) + redeploy** ([EXTERNAL-CONFIG §0.17](EXTERNAL-CONFIG.md#push-cf2)) | Sin ellas no sale ningún push: ni el aviso al paciente cuando se archiva su turno ni los 4 eventos de CF4 | QA: push de prueba |
| `NEXT_PUBLIC_APP_URL` = `https://www.consultorio-online.com` y `kinesoft.vercel.app` → 308 | Links de mails y del portal | `curl -sI` |
| `pg_dump` 17 en el PATH | El backup | `pg_dump --version` |
| `.env.prod.local` con `DATABASE_URL` y `DIRECT_URL` | El precheck y el deploy | `grep -c '^DIRECT_URL=' .env.prod.local` = 1 |
| Scope `write` de MP + S12-S16 en sandbox | Solo si TMP cobra por MP (CF5a) | La salida del diagnóstico |

**P1 · `--pre`** (solo lectura, puede ser el día anterior):
```
export PATH="/opt/homebrew/opt/postgresql@17/bin:$PATH"
KINESOFT_CONFIRM_PROD=<ref> npm run db:prod:precheck -- --pre
```
Todo FAIL frena. Tienen que dar 0: `pre.M30.dniDuplicates`, `pre.M35.collisions`, `pre.M32.revokedWithCode` y
`pre.M32.summaryLengths`. Se anotan R1..R9 (R2 = los números del mensaje de la HC), `pre.M33.f2Deferred` (para el
`--post`) y `pre.M34.info`.

**P2 · Mensaje a TMP, antes de la ventana** (lo arma el agente con los números de R2; lo manda Martin):
- la HC por registro, con R2 por profesional (texto base en «M32 en prod», paso 2);
- los avisos de CF4: quien ya activó avisos en el celular empieza a recibir los 4 eventos (se apagan en Configuración →
  Avisos);
- **el export completo pide 2FA y el código** (abajo);
- el horario de mantenimiento.

**P3 · La ventana** (fuera del horario del turnero, sin reservas pagándose):
1. `--pre` otra vez: `pre.M33.liveHolds` = 0.
2. `npm run db:prod:backup` → pegar el `ls -lh` y verificar que pese lo esperable.
3. `npm run db:prod:deploy`: aplica M25 → M26 → M27 → M28 → M30 → M31 → M32 → M33 → M34 → M35 → M33b. Si una cae por
   lock o deadlock: `migrate resolve --rolled-back <nombre>` y se reintenta solo esa (las anteriores quedan; cada
   «Mxx en prod» dice cómo).
4. `npm run db:prod:status` → «Database schema is up to date!».
5. **Enseguida:** `KINESOFT_CONFIRM_PROD=<ref> npm run db:prod:precheck -- --post --f2-deferred=<n>`. Cualquier FAIL = no se pushea; pegar la salida.

**P4 · Push (misma ventana):**
```
git checkout main && git merge --ff-only dev-bloque-c && git push origin main
```
- `main` es ancestro de `develop` y `develop` de `dev-bloque-c` (historia lineal, verificado el 16-nov): el merge es
  fast-forward (si `--ff-only` falla, frenar).
- **`develop` se pone al día DESPUÉS de `main`**, con
  `git checkout develop && git merge --ff-only dev-bloque-c && git push origin develop`. Los Preview de Vercel usan la
  base de prod y NO migran (`scripts/vercel-build.mjs`): un push de `develop` antes de P3 dejaría un Preview con el
  código nuevo contra la base vieja. Después de P3 es el mismo commit que prod y no hace nada.
- En el log de Vercel, `[vercel-build]` tiene que mostrar `migrate deploy` → «No pending migrations». **Si intenta aplicar
  algo, frenar y pegarlo.**
- Si el build falla, prod sigue sirviendo el deploy anterior y la base nueva es compatible con el código viejo.

**P5 · Humo post-push:** la lista de [QA «CZ»](QA.md) (16 ítems), ≈ 30-40 min con un usuario de cada rol.

**Rollback.**
- **Código:** «Instant Rollback» de Vercel al deploy anterior. Es seguro con las 11 migraciones aplicadas (cada «Mxx en
  prod» dice qué deja de ver el código viejo).
- **Base:** restaurar el backup solo ante una pérdida de datos real. Pierde todo lo cargado después del backup; se decide
  juntos.

**P6 · Después:**
- mensaje a TMP de después del push (abajo);
- `CRON_SECRET` + `CRON_HOURLY_URL` en GitHub Actions ([EXTERNAL-CONFIG §0.20](EXTERNAL-CONFIG.md#pp));
- TMP elige los plazos del portal y el modo de cobro de planes, y cada profesional su plazo, seña y multa (la multa nace
  apagada);
- QA con TMP ([QA «CZ»](QA.md) y las de cada tanda);
- **ensayo e import real** ([QA «BC1»](QA.md); M33b ya aplicada).

**Mensajes a TMP** (los manda Martin; se ajustan con las salidas del `--pre`).
- **Antes de la ventana (P2):** además del de la HC (R2), los avisos de CF4 y el horario:
  > - **Exportar todo el consultorio ahora pide la verificación en dos pasos y el código, por seguridad clínica:** el
  >   export incluye la historia clínica de todo el consultorio. Si el Titular todavía no la activó, que la active en
  >   Mi cuenta → Seguridad: sin eso no va a poder exportar (CZ-EXP-H4).
- **Después del push (P6):** los textos de «M33 en prod» (paso 6, multa apagada al nacer, la pregunta, el portal tarde)
  y de «M34+M35 en prod» (paso 6, Archivados), más:
  > - **Archivar un turno avisa al paciente como cancelarlo:** le llega un aviso al celular si tiene la app con los
  >   avisos prendidos y, si no, un mail.
  > - **Reportes no cuenta a los pacientes archivados; Caja e Inicio sí** (DEC-REP-1): con un paciente archivado que
  >   pagó en el mes, Reportes muestra menos que Caja. La página lo avisa.
  > - **La Secretaria puede archivar turnos; un profesional no archiva los turnos de sus colegas** (ARC-BK-H3).
  > - **La seña de un turno de un plan cuenta en el saldo del plan hasta que se reintegra o se imputa a otro turno**
  >   (CF5-13). La seña y la multa propias del plan vienen más adelante.
  > - De CF5a: se puede imputar un pago a otro turno impago del mismo profesional y reintegrar desde la app; bloquear un
  >   horario, el candado o un día cerrado anula las reservas que se están pagando (con aviso antes); el Inicio tiene
  >   números nuevos; todo botón dice «Guardando…» al instante.

### Go-live con reset (07-oct-2026) — no se hizo


> **Paso a paso con comandos, consolas y variables: [GO-LIVE-PASO-A-PASO.md](historico/GO-LIVE-PASO-A-PASO.md)** (14-oct). Esta
> sección es la referencia técnica; si hay diferencias, manda la guía.
>
> ⚠️ **Antes del reset:** `DROP SCHEMA public` borra también la biblioteca global (ejercicios, condiciones de
> Diagnóstico, tags, regiones, media) y **no hay carga versionada** para recuperarla en prod (el seed es solo local).
> Contar qué hay y resolverlo es el paso 1 de la guía.
>
> **Decisión de Martin del 07-oct:** prod se **resetea** antes del go-live (reset total; el cliente vuelve a cargar).
> No hay datos de prod que preservar: el deploy de todo el bloque B (A + B-pre + Planes + verticales + Sala de Espera)
> es **una sola vez**, con la cadena completa de migraciones aplicada **desde vacío**. Contexto y contratos:
> [VERTICALES.md](VERTICALES.md); prechecks marcados en [PLANES.md §16](PLANES.md).
>
> **Obsoleto por el reset** (queda escrito abajo como historia, con nota en cada sección; se borra cuando el go-live
> quede hecho): el deploy incremental de §2.1-§2.4, los prechecks de datos, el dedupe de `(programId, index)`, el ensayo
> de datos en staging, el backfill de `agenda_foundations`, `normalize-patient-emails`, la ventana sin uso y el
> down-script de M1. Siguen valiendo: el precheck (0) (rol con BYPASSRLS), (17) Storage privado y el P3009 liviano.

### M3a, M4 y M5 «antes del reset» (ya aplicadas en el go-live incremental del 14-oct)

**M3a en prod (ES3).** Prod se resetea antes del go-live (plan §15.6), así que M3a **no se aplica sola**: va dentro de la
cadena completa del deploy único de B (`migrate deploy` desde vacío, paso 4 de abajo). Solo si Martin decidiera
aplicarla **antes** del reset, el orden es:
1. Precheck de solo lectura (las 2 columnas no existen todavía; tiene que dar 0 filas):
   ```sql
   SELECT to_regclass('"Booking"') IS NOT NULL AS booking_ok;
   SELECT table_name, column_name FROM information_schema.columns
   WHERE table_schema = 'public'
     AND ((table_name = 'Booking' AND column_name = 'copagoPaidAt')
       OR (table_name = 'UserPreferences' AND column_name = 'dashboardPrefs'));
   ```
2. Backup (`npm run db:prod:backup`).
3. Staging primero.
4. Prod con el merge. Es aditiva, así que puede ir **antes** que el código (el código viejo no lee las columnas). Sin
   backfill: los copagos ya cobrados quedan con `copagoPaidAt` NULL y el widget no los cuenta.

**M4 en prod (SR).** Igual que M3a: **no se aplica sola**, va en la cadena del deploy único después de M3a y antes de
M5. Solo si Martin decidiera aplicarla **antes** del reset:
1. Precheck de solo lectura (la tabla no existe todavía; tiene que dar NULL):
   ```sql
   SELECT to_regclass('public."Room"');
   ```
2. Backup (`npm run db:prod:backup`).
3. Staging primero. Después de migrar, confirmar que los roles reciben los privilegios por DEFAULT PRIVILEGES (M4 no
   tiene GRANT): `SELECT has_table_privilege('kinesoft_app','"Room"','SELECT,INSERT,UPDATE');` → `t`, y lo mismo con
   `kinesoft_service` si existe.
4. Prod en horario de poco uso: `CREATE INDEX "Booking_tenantId_roomId_scheduledFor_idx"` **no es CONCURRENTLY** (frena
   escrituras en `Booking` mientras se construye) y los `ALTER`/`ADD CONSTRAINT` sobre Booking, PractitionerSchedule y
   TimeBlock toman lock exclusivo hasta el COMMIT; con `lock_timeout` 5 s falla rápido (P3009 liviano) en vez de
   colgar la agenda. Es aditiva: puede ir **antes** que el código (el código viejo no lee `roomId`).

**M5 en prod (SV).** Igual que M3a y M4: **no se aplica sola**, va en la cadena única del deploy desde vacío
(`… → M3a → M4 → M5`). Solo si Martin decidiera aplicarla **antes** del reset:
1. Precheck de solo lectura:
   ```sql
   -- la columna no existe todavía: 0 filas
   SELECT column_name FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'Booking' AND column_name = 'calledAt';
   -- R1: existe realtime.messages (esperado: true; relkind 'p', relrowsecurity true)
   SELECT to_regclass('realtime.messages') IS NOT NULL AS realtime_messages;
   SELECT c.relkind, c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'realtime' AND c.relname = 'messages';
   -- R2: ninguna policy abierta en realtime (antes de M5: 0 filas)
   SELECT policyname, cmd, roles, qual, with_check FROM pg_policies WHERE schemaname = 'realtime';
   ```
2. Backup (`npm run db:prod:backup`).
3. Staging primero. Después de migrar: R2 da **1 fila** `kinesoft_agenda_read | SELECT | {authenticated}` sin
   `with_check`; en el log del deploy **no** tiene que aparecer el NOTICE `reception_call_realtime: no existe
   realtime.messages` (en Supabase la tabla existe: si aparece, la policy no se creó y el canal privado no entrega nada).
4. Prod: es aditiva, puede ir **antes** que el código (el código viejo no lee `calledAt`). `ALTER TABLE "Booking"` toma
   lock exclusivo hasta el COMMIT; con `lock_timeout` 5 s falla rápido (P3009 liviano).

### Orden del go-live desde vacío (no se hizo)

**Orden del go-live (histórico)** (staging primero, desde vacío, con QA completo; después prod):

1. Gate final del bloque B en local (después de EV1), commit de Martin, `develop` listo para `main`.
2. **Backup** de prod (`npm run db:prod:backup`): aunque se descarte, es la única copia de lo que cargó el cliente.
3. **Reset** de prod (acción de Martin en la consola de Supabase). Precheck (1) → **base vacía**:
   `SELECT count(*) FROM pg_tables WHERE schemaname='public';` = 0. Precheck (0): el rol de `DIRECT_URL` tiene
   `rolbypassrls = t`.
4. `migrate deploy` desde vacío (cadena completa hasta M5): `npm run db:prod:deploy` y `npm run db:prod:status` →
   "Database schema is up to date!". O merge a `main` y el build de Production aplica la cadena antes de servir.
5. **Roles SQL** (`prisma/roles.supabase.sql`, ver §2 "Tareas de prod que van una sola vez", punto a) → en Vercel
   `DATABASE_URL` al rol app y `DATABASE_URL_SERVICE` a `kinesoft_service`.
6. **Import del catálogo global** (`scripts/catalog-import.ts`, dry-run → `--apply` → dry-run = 0; comandos en §2.2).
7. **`create-tenant --vertical kinesiologia`** (casa de la plataforma):
   `KINESOFT_CONFIRM_PROD=<project-ref> npx dotenv -e .env.prod.local -- npx tsx scripts/create-tenant.ts --vertical kinesiologia …`
   (`--vertical general|kinesiologia`, default `kinesiologia`).
8. **`set-platform-admin`** (§2, punto b).
9. Desde **/plataforma** → Consultorios: vertical y plan del cliente kine (PRO u otro) y **prender los turnos online**
   por consultorio (nacen apagados, EV-D2; también los prende el Titular desde Configuración → General).
10. **Data API desactivada** (arriba) y **Storage privado** (precheck (17): buckets `public = false`, ninguna policy de
    `storage.objects` para `anon`/`authenticated`; `SUPABASE_SERVICE_ROLE_KEY` en Vercel).
11. **Post-checks:** los de M1 (§2.4 "Post-checks", objeto por objeto), (11) tags DISCIPLINE = 2 y (12) vertical/plan del
    tenant ([PLANES.md §16](PLANES.md)), RLS de las tablas nuevas (incluida `Room` de M4) y **grants de M2** (tiene que dar 0 filas):

    ```sql
    SELECT c.relname
    FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p','v','m','f')
      AND (has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE')
           OR has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE'));
    ```

    Y en el log del deploy, ningún `WARNING tenant_verticals: … siguen accesibles` (autochequeo de M2). Columnas:
    `SELECT vertical, "publicBookingEnabled" FROM "Tenant";` → el tenant casa con la vertical elegida.
12. Con SV: `REALTIME_DRIVER=off` en el deploy → prechecks R1-R4 y V1-V7 en staging ([EXTERNAL-CONFIG.md §3.1](EXTERNAL-CONFIG.md))
    → env → `supabase` (escalones de arriba, «Deploy de SV»).

**Si falla un `migrate deploy` (P3009):** con la base vacía no hay nada que salvar: corregir la causa, re-reset y
`migrate deploy` de nuevo (antes de abrir al cliente). Después de abrir, el rollback es revertir el deploy de Vercel.


### 2.1 Deploy del Bloque A (A2 + A3) — orden exacto (30-sep-2026)

> ⚠️ **Obsoleta por el reset de prod (07-oct):** el deploy incremental de A y `normalize-patient-emails` (no hay emails viejos que normalizar). `tenant_onboarding` se aplica desde vacío con la cadena; las tareas de consola de EXTERNAL-CONFIG §0.1 siguen valiendo. El orden vigente está en «Go-live con reset» (tope de este archivo). Se deja como historia hasta el go-live.

> ⚠️ **Hay UNA migración nueva en este bloque: `20260930120000_tenant_onboarding`** (A3c). A2, A3a y A3b no
> tienen migraciones. Reglas de corte:
> - ~~A3 no se despliega sin el SMTP propio configurado~~ (histórico: desde IAM, 14-oct, los mails los manda la app
>   por Resend y no hace falta SMTP en Supabase; ver EXTERNAL-CONFIG §0.4).
> - **A3b no se despliega sin A3c**: la página de invitación de A3b ofrece "Crear mi cuenta para unirme", que
>   con el signup viejo crearía un consultorio nuevo en vez de sumarse al equipo.
> - **El QA del signup (QA.md §A3c) se corre en staging con un email real ANTES del merge a `main`.** Si falla,
>   no se mergea.
> - El bug `signup-confirm-doble-salto` (hallado al cerrar A3c) **ya está corregido en código** (30-sep): el
>   `emailRedirectTo` es el destino final y `/auth/confirm` desenvuelve un `next` que apunta a sí mismo. Igual
>   se verifica con el QA de email real.
> - A2 (+ A3a) sí puede ir solo, antes, si conviene separar.

**1) Prechecks de solo lectura** (SQL Editor de prod, o `psql "$DIRECT_URL"` con `.env.prod.local`). Anotá los
tres resultados antes de seguir:

```sql
-- (a) Reservas públicas pre-A2 que el discriminante nuevo reconoce (por la key
--     vieja `<tenant>:<prof>:<ISO>:<patientId>`). Informativo.
SELECT status, "paymentStatus", count(*) FROM "Booking"
WHERE "patientId" IS NOT NULL
  AND "idempotencyKey" ~ '^[^:]+:[^:]+:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z:[^:]+$'
  AND "idempotencyKey" LIKE '%:' || "patientId"
GROUP BY 1,2;

-- (b) Reservas públicas impagas FUTURAS de más de 30 min: al deployar pasan a
--     "vencidas" y liberan el cupo (otro paciente puede tomar ese horario).
SELECT count(*) FROM "Booking"
WHERE status='PENDING' AND "paymentStatus" IN ('UNPAID','FAILED') AND "patientId" IS NOT NULL
  AND "scheduledFor" > now() AND "createdAt" < now() - interval '30 min';

-- (c) Turnos de AGENDA (no públicos) en PENDING con paciente.
SELECT count(*) FROM "Booking"
WHERE status='PENDING' AND "patientId" IS NOT NULL
  AND "idempotencyKey" NOT LIKE 'pub:%'
  AND "idempotencyKey" !~ '^[^:]+:[^:]+:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z:[^:]+$';

-- (d) Precheck de la migración: el Tenant todavía no tiene las columnas nuevas
--     (si ya existen, la migración falla: revisá _prisma_migrations primero).
SELECT column_name FROM information_schema.columns
WHERE table_name = 'Tenant'
  AND column_name IN ('onboardingCompletedAt','phone','whatsapp','publicEmail');   -- esperado: 0 filas
```

Qué hacer si dan > 0:
- **(a) > 0:** nada; es para saber cuántas reservas viejas entran en la regla de los 30 min.
- **(b) > 0:** **antes del deploy**, confirmar esas reservas a mano (o cobrarlas) desde la agenda. Si no, al
  deployar dejan de retener el cupo y se ven "Pendiente de pago · vencida".
- **(c) > 0:** recomendable pasarlos a CONFIRMED a mano desde la agenda. Desde A2 la agenda ya no deja un turno
  con paciente en PENDING, así que esos quedan en un estado que la app no produce más.
- **(d) > 0:** frenar; la migración ya corrió (o a medias). Revisar `_prisma_migrations` (§2 paso 2).

**2) Backup:** `npm run db:prod:backup`.

**3) Staging primero (antes del merge a `main`):** con los prerrequisitos de EXTERNAL-CONFIG §0.1 cargados en
staging (histórico; desde IAM sin SMTP ni plantillas de Supabase, ver EXTERNAL-CONFIG §0.4: Redirect URLs, "Confirm email" ON, "Secure
password change" OFF, Upstash, DSN), deployar el bloque al Preview de staging. La migración se aplica en staging
con `migrate deploy` contra la DB de staging (el Preview no migra solo). Correr el QA de
[QA.md §Bloque A — A2/A3](QA.md) **incluida la subsección A3c con un email real** (mail abierto en otro
dispositivo, invitación, forgot → reset). Recién con eso verde se mergea.

**4) Migración `20260930120000_tenant_onboarding`** — aditiva: 4 columnas nullable en `Tenant`
(`onboardingCompletedAt`, `phone`, `whatsapp`, `publicEmail`), sin DROP ni NOT NULL, y backfill
`onboardingCompletedAt = createdAt` para los tenants existentes (idempotente). `Tenant` no lleva policy nueva.
La aplica el build de Production al mergear a `main`, o antes, a mano:

```bash
npm run db:prod:deploy
npm run db:prod:status      # → "Database schema is up to date!"
```

Verificar **inmediatamente después** (el cliente vivo no debe ver el stepper de alta):

```sql
SELECT count(*) FROM "Tenant" WHERE "onboardingCompletedAt" IS NULL;   -- tiene que dar 0
```

Si da > 0 (un tenant creado entre la migración y el deploy): `UPDATE "Tenant" SET "onboardingCompletedAt" =
"createdAt" WHERE "onboardingCompletedAt" IS NULL AND "createdAt" < '<momento del deploy>';` solo para tenants
que ya operaban, no para altas nuevas del signup.

**5) Después del deploy — normalizar emails de pacientes** (no es migración; el código nuevo ya guarda los
emails normalizados):

```bash
set -a; . ./.env.prod.local; set +a
# dry-run (default): lista qué cambiaría y las COLISIONES (ids, no emails)
DATABASE_URL="$DIRECT_URL" KINESOFT_CONFIRM_PROD=<project-ref> \
  npx tsx scripts/normalize-patient-emails.ts
# revisar colisiones: dos fichas del mismo consultorio con el "mismo" email.
# Esas NO se tocan; el consultorio decide cuál es la buena (archivar la otra o corregir el email).
DATABASE_URL="$DIRECT_URL" KINESOFT_CONFIRM_PROD=<project-ref> \
  npx tsx scripts/normalize-patient-emails.ts --apply
```

La URL tiene que ser la **owner** (BYPASSRLS): con el rol de la app RLS devuelve 0 fichas y el script aborta.

**6) Verificación final en prod:** login del cliente vivo sin stepper; `curl -I` con HSTS; en Sentry (si hay
DSN) llega un evento de prueba; en Upstash aparecen claves `rl:production:`.

### 2.2 Deploy de B-pre (agenda y catálogo) — orden exacto (01-oct-2026)

> ⚠️ **Obsoleta por el reset de prod (07-oct):** los prechecks de datos y el backfill de `agenda_foundations` (con base vacía no hace nada). El import del catálogo (abajo) **sigue** y es el paso 6 del go-live. El orden vigente está en «Go-live con reset» (tope de este archivo). Se deja como historia hasta el go-live.

> ⚠️ **Hay DOS migraciones nuevas en esta tanda**, en este orden:
> 1. `20260930200000_catalog_global` — catálogo global (Specialty, Practice, PracticeSpecialty, Payer, PayerPlan,
>    CatalogImportRun + enums `CatalogSource`/`PayerKind`), punteros nullable `Insurer.payerId`,
>    `Coverage.payerPlanId`, `Service.practiceId` (FK SET NULL), RLS global de solo lectura y PayerPlan split,
>    índices parciales de PayerPlan. Sin backfill.
> 2. `20261001090000_agenda_foundations` — Location, PractitionerSchedule, ScheduleException, TimeBlock,
>    PractitionerService, PractitionerPayer, PractitionerSpecialty; Booking + `locationId` (RESTRICT),
>    `isOverbooked`, `arrivedAt`, `attendingAt`, `isTelemedicine`, `telemedicineUrl`; `UserPreferences.agendaPrefs`;
>    RLS + CHECKs + índices parciales; **backfill idempotente** con `SET LOCAL row_security = off`.
>
> Las dos son aditivas (expand): ningún DROP ni SET NOT NULL; el código viejo convive con el schema nuevo. Por eso
> van **antes o junto con** el código, nunca después. Lo normal es que las aplique el build de Production al
> mergear a `main`.
>
> **Relación con el Bloque A:** el Bloque A ya está commiteado (`ef3281f`). B-pre puede desplegarse **solo** (si A
> ya está en prod) o **en el mismo deploy** que A. Las reglas de A no cambian (el SMTP propio quedó
> superado por IAM, EXTERNAL-CONFIG §0.4) y A3b no va sin A3c. Si A no está en prod, este deploy lleva también
> `20260930120000_tenant_onboarding` (§2.1): aplicar los prechecks de las dos secciones y el orden de migraciones
> es por timestamp (onboarding → catalog_global → agenda_foundations), que es lo que hace `migrate deploy`.

**1) Prechecks de solo lectura** (SQL Editor de prod o `psql "$DIRECT_URL"` con `.env.prod.local`). Además de los
fijos de §2 paso 2. Anotá cada resultado: los conteos esperados del paso 5 salen de acá.

```sql
-- (a) Rol con el que migra el build (DIRECT_URL). TIENE que ser rolsuper o rolbypassrls:
--     el backfill corre con row_security = off y, sin BYPASSRLS, la migración FALLA a propósito.
SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user;

-- (b) Las tablas nuevas no existen todavía (todas null). Si alguna existe, frenar y revisar _prisma_migrations.
SELECT to_regclass('"Specialty"'), to_regclass('"Practice"'), to_regclass('"Payer"'), to_regclass('"PayerPlan"'),
       to_regclass('"CatalogImportRun"'), to_regclass('"Location"'), to_regclass('"PractitionerSchedule"'),
       to_regclass('"PractitionerService"'), to_regclass('"TimeBlock"');

-- (c) catalog_global: lo que hoy se tipea a mano (informativo; la migración no lo toca).
SELECT COUNT(*) FROM "Insurer";
SELECT "tenantId", COUNT(*) FROM "Insurer" GROUP BY 1;
SELECT COUNT(*) FILTER (WHERE "planName" IS NOT NULL) FROM "Coverage";
SELECT COUNT(*) FROM "Service";

-- (d) agenda_foundations: base de los conteos esperados.
SELECT COUNT(*) AS tenants FROM "Tenant";
SELECT id, "businessHoursStart", "businessHoursEnd" FROM "Tenant";
--     tenants con horario inválido: quedan SIN franjas (el motor usa el horario del tenant como fallback)
SELECT id FROM "Tenant"
WHERE NOT ("businessHoursStart" >= 0 AND "businessHoursStart" < "businessHoursEnd" AND "businessHoursEnd" <= 24);
--     profesionales con membresía aceptada, por tenant
SELECT p."tenantId", COUNT(*) FROM "Practitioner" p
JOIN "Membership" m ON m."userId"=p."userId" AND m."tenantId"=p."tenantId" AND m."acceptedAt" IS NOT NULL
GROUP BY 1;
--     turnos futuros de profesionales SIN membresía aceptada (no reciben franjas: revisar a mano)
SELECT b."practitionerId", COUNT(*) FROM "Booking" b
WHERE b."scheduledFor" > (now() AT TIME ZONE 'UTC') AND b.status <> 'CANCELLED' AND NOT EXISTS (
  SELECT 1 FROM "Practitioner" p
  JOIN "Membership" m ON m."userId"=p."userId" AND m."tenantId"=p."tenantId" AND m."acceptedAt" IS NOT NULL
  WHERE p.id=b."practitionerId")
GROUP BY 1;
SELECT "practitionerId" IS NULL AS compartido, COUNT(*) FROM "Service" GROUP BY 1;
SELECT COUNT(*) FROM "Insurer" WHERE active;
--     turnos de un servicio "propio" de OTRO profesional: el paso 3b del backfill los habilita como PRIVATE
SELECT COUNT(*) FROM "Booking" b JOIN "Service" s ON s.id=b."serviceId"
WHERE s."practitionerId" IS NOT NULL AND s."practitionerId"<>b."practitionerId" AND b.status<>'CANCELLED';
--     sobreturnos marcados por prefijo (= isOverbooked esperado)
SELECT COUNT(*) FROM "Booking" WHERE notes LIKE '[SOBRETURNO]%';
--     turnos futuros fuera del horario del tenant o en domingo: siguen en la agenda; desde B-pre reprogramarlos
--     o reactivarlos da el aviso blando "fuera de horario" (se fuerza, no se rechaza). Informativo.
SELECT COUNT(*) FROM "Booking" b JOIN "Tenant" t ON t.id=b."tenantId"
--     OJO (corregido en el Paso 0 de Planes, 03-oct): las columnas son TIMESTAMP(3) SIN zona y guardan UTC.
--     `col AT TIME ZONE 'America/...'` sobre un timestamp sin zona lo interpreta COMO hora AR y devuelve UTC:
--     corría la hora 3 h al revés. La hora AR es ((col AT TIME ZONE 'UTC') AT TIME ZONE 'America/...'),
--     y "ahora" comparable es (now() AT TIME ZONE 'UTC').
WHERE b."scheduledFor" > (now() AT TIME ZONE 'UTC') AND b.status <> 'CANCELLED' AND (
  EXTRACT(DOW FROM ((b."scheduledFor" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Argentina/Buenos_Aires'))=0
  OR EXTRACT(HOUR FROM ((b."scheduledFor" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Argentina/Buenos_Aires')) < t."businessHoursStart"
  OR EXTRACT(HOUR FROM ((b."scheduledFor" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Argentina/Buenos_Aires')) >= t."businessHoursEnd");
SELECT COUNT(*) FROM "Booking";
```

Qué hacer si:
- **(a)** no tiene `rolsuper` ni `rolbypassrls` → **frenar**: corregir `DIRECT_URL` en Vercel al owner antes del
  merge (si no, el deploy falla en la migración 2 y no queda nada a medias, pero no sale).
- **(b)** alguna no es null → frenar, revisar `_prisma_migrations` (§2 paso 2).
- **turnos de profesionales sin membresía aceptada > 0** → no rompen nada (el motor les aplica el horario del
  tenant), pero conviene reasignarlos o re-aceptar la membresía.

**2) Backup:** `npm run db:prod:backup`.

**3) Staging primero (antes del merge a `main`):** `migrate deploy` contra la DB de staging (el Preview no migra
solo) → correr los mismos prechecks y los conteos del paso 5 → QA de [QA.md §B-pre](QA.md) con `TZ=UTC` → import
del catálogo en staging (paso 6). Recién con eso verde se mergea.

**4) Aplicar en prod:** merge a `main` (el build de Production aplica las dos), o antes a mano:

```bash
npm run db:prod:deploy
npm run db:prod:status      # → "Database schema is up to date!"
```

Si se aplican a mano **antes** del deploy del código, en el hueco el código viejo sigue andando (todo es nullable
o con default). Lo único que queda desfasado se corrige en el paso 5.

**5) Post-deploy (inmediatamente después de que el código nuevo esté vivo):**

```sql
-- (a) Sobreturnos que el código VIEJO cargó entre la migración y el deploy (solo escribía el prefijo):
UPDATE "Booking" SET "isOverbooked" = true WHERE notes LIKE '[SOBRETURNO]%' AND NOT "isOverbooked";

-- (b) Conteos esperados
SELECT COUNT(*) FROM "Location";                       -- = #tenants (una "Principal" por tenant)
SELECT COUNT(*) FROM "Location" WHERE "isPrimary";     -- = #tenants
SELECT COUNT(*) FROM "PractitionerSchedule";           -- = 6 × profesionales aceptados (de tenants con horario válido)
SELECT COUNT(*) FROM "Booking" WHERE "locationId" IS NULL;                  -- = 0
SELECT COUNT(*) FROM "Booking" WHERE "isOverbooked";   -- = conteo de '[SOBRETURNO]%' del precheck (+ los nuevos)
SELECT visibility, COUNT(*) FROM "PractitionerService" GROUP BY 1;          -- PRIVATE = pares del paso 3b
SELECT COUNT(*) FROM "PractitionerPayer";              -- = aceptados × insurers activos, por tenant
-- (c) RLS del catálogo: solo SELECT
SELECT tablename, policyname, cmd FROM pg_policies
WHERE tablename IN ('Specialty','Practice','PracticeSpecialty','Payer','CatalogImportRun','PayerPlan')
ORDER BY 1, 2;
```

- **(d) Re-correr el backfill** si entre la migración y el deploy del código se creó un tenant, se aceptó una
  invitación o se cargó un servicio/obra social (esas altas nacen sin sede/franjas/PS/PP con el código viejo; el
  código nuevo ya las crea con `lib/agenda-defaults.ts`). Es idempotente: re-correrlo no cambia lo ya hecho.
  Owner connection:

  ```bash
  set -a; . ./.env.prod.local; set +a
  M=prisma/migrations/20261001090000_agenda_foundations/migration.sql
  { echo 'BEGIN;'
    sed -n '/>>> BACKFILL agenda_foundations BEGIN/,/<<< BACKFILL agenda_foundations END/p' "$M"
    echo 'COMMIT;'; } | psql "$DIRECT_URL" -v ON_ERROR_STOP=1
  # Para acotarlo a ciertos tenants: agregar, después de BEGIN,
  #   SET LOCAL kinesoft.backfill_tenants = '<id1>,<id2>';
  ```

  Después, repetir los conteos de (b). Con el deploy por merge (migración y código juntos) el hueco es de
  segundos y normalmente no hace falta.

**6) Import del catálogo** (lo corre Martin; no es migración; **staging primero**, después prod):

```bash
npm run db:prod:backup                     # backup antes (en staging, el suyo)
# dry-run (default): imprime el diff y los conflictos, no escribe. Lee prod → pide el project ref.
KINESOFT_CONFIRM_PROD=<project-ref> npx dotenv -e .env.prod.local -- npx tsx scripts/catalog-import.ts
# revisar conflictos (siglas ambiguas, referencias desconocidas): esas filas no se escriben, el resto sí
KINESOFT_CONFIRM_PROD=<project-ref> npx dotenv -e .env.prod.local -- npx tsx scripts/catalog-import.ts --apply
# verificación: otro dry-run tiene que dar 0 cambios
KINESOFT_CONFIRM_PROD=<project-ref> npx dotenv -e .env.prod.local -- npx tsx scripts/catalog-import.ts
```

- Usa `DIRECT_URL` (owner) y aborta si la conexión no tiene BYPASSRLS: el catálogo es de solo lectura para el rol
  de la app. Escribe todo en **una** tx (o entra completo o nada) y deja un `CatalogImportRun` por archivo.
- Nunca pisa una fila curada en Plataforma (`curatedAt`), no desarchiva y los `*.seed-*.csv` solo crean.
- El script corre fuera de Next y no puede invalidar el cache: **Plataforma → Catálogo → Importaciones →
  "Refrescar catálogo"**. Sin eso, los consultorios ven el catálogo viejo hasta que expire el cache (1 h).
- Después de un import grande, `ANALYZE` (lección de PERF.md: sin estadísticas el planner elige mal).
- Local: `npm run catalog:import` (dry-run) y `npm run catalog:import -- --apply`.

**7) Verificación final en prod:** el cliente vivo entra a `/agenda` y ve lo mismo que antes (sus turnos, su
horario); en Configuración → Profesionales tiene franjas lun-sáb con el horario del consultorio; el turnero
público ofrece los mismos horarios que antes; un sobreturno viejo muestra el badge.

**Rollback:** volver el deploy de Vercel al commit anterior. El schema nuevo es compatible con el código viejo
(columnas nullable o con default, tablas nuevas sin uso). Las filas que cargue el código nuevo (sedes, franjas,
bloqueos) quedan y se reusan al volver a desplegar.

### 2.3 Planes: preparación del deploy de M1 (`plans_booking_link`) — desde ES1 (04-oct-2026)

> ⚠️ **Obsoleta por el reset de prod (07-oct):** el dedupe de `(programId, index)` y los prechecks (2) y (15). El (17) Storage privado **sigue** (paso 10 del go-live). El orden vigente está en «Go-live con reset» (tope de este archivo). Se deja como historia hasta el go-live.

> **ES1 (Planes P0) no tiene migraciones.** La única migración de Planes es M1 `plans_booking_link`, escrita y
> aplicada en local en ES2a (04-oct). Por la decisión del 04-oct va en **un solo deploy al cierre del bloque B**,
> después de `catalog_global` y `agenda_foundations`. Esta sección deja lo que ES1 preparó (el dedupe y dos prechecks
> que vencen antes del deploy); el deploy en sí está en **§2.4**.

**Prechecks de solo lectura** (los SQL completos están en PLANES.md §16; acá los que trajo ES1):

```sql
-- (2) BLOQUEANTE para M1: sesiones repetidas (programId, index). Si > 0 → dedupe (abajo).
SELECT count(*) FROM (SELECT "programId","index" FROM "Session" GROUP BY 1,2 HAVING count(*)>1) x;

-- (15) Pacientes asignados a ASSISTANT/BILLING (S07sp). Si > 0: REASIGNARLOS con "Asignar profesional"
--      (assignPatientToPractitioner) ANTES del deploy. Con el nivel `admin` esa Secretaria deja de tener full
--      sobre "sus" pacientes y el kine tiene que quedar a cargo.
SELECT count(*) FROM "Patient" p
JOIN "Practitioner" pr ON pr.id = p."assignedPractitionerId"
JOIN "Membership" m ON m."userId" = pr."userId" AND m."tenantId" = p."tenantId"
WHERE m.role IN ('ASSISTANT','BILLING');

-- (17) Storage (S02m): buckets privados y ninguna policy de storage.objects para anon/authenticated.
SELECT id, public FROM storage.buckets;
SELECT policyname, roles, cmd FROM pg_policies WHERE schemaname='storage' AND tablename='objects';
```

- **(17):** desde ES1 la app usa Storage **solo con service role** (`lib/storage-internal.ts`), así que
  `SUPABASE_SERVICE_ROLE_KEY` **tiene que estar en Vercel** (Production y staging) antes del deploy; sin ella, subir,
  firmar y borrar archivos fallan cerrado. Si (17) muestra un bucket `public = true` o una policy para `anon` /
  `authenticated` sobre `patient-files` o `exercise-media`, es una **fuga de bloque A**: hacer privado el bucket y
  dropear esas policies **en el mismo deploy** en que el código pasa a service role (ni antes, porque el código viejo
  las usa, ni después, porque quedarían abiertas). En el SQL Editor: `DROP POLICY "<nombre>" ON storage.objects;`
  por cada una, con backup previo.

**Dedupe de `(programId, index)`** (S02x; lo corre Martin; no es migración). Es una herramienta **pre-M1**: M1 crea el
único parcial `Session_programId_index_live_key` y aborta si hay repetidos. El script renumera: en cada grupo conserva el
id menor y manda el resto, en id asc, a `max+1`, `+2`… del programa. No borra nada ni toca `SessionExercise`,
`EvaScore`, `totalSessions` ni `Booking`. Idempotente. Dry-run por defecto (tx READ ONLY); aborta sin BYPASSRLS (bajo
RLS vería 0 sesiones = falso verde). Imprime el mapeo viejo → nuevo con ids, sin PHI. Requiere
`--conditions=react-server` (importa un módulo `server-only`).

```bash
# Local (Docker :5433)
npm run plans:dedupe-session-index                 # dry-run (local, con M1 aplicada: 0 movimientos)
npm run plans:dedupe-session-index -- --apply

# Prod (y staging, con su .env): NUNCA el script npm (lee .env.local). Pide el project ref.
KINESOFT_CONFIRM_PROD=<project-ref> npx dotenv -e .env.prod.local -- npx tsx --conditions=react-server scripts/plans-dedupe-session-index.ts
# opcional: --tenant=<id>[,<id>…] limita el alcance
```

**Orden** (staging primero, después prod), **inmediatamente antes del deploy de M1 y en la misma ventana sin uso**
(entre el dedupe y M1 no puede entrar una sesión a medida nueva que vuelva a duplicar):
1. precheck (2);
2. backup (`npm run db:prod:backup`);
3. dry-run;
4. revisar el mapeo (qué sesiones cambian de número);
5. `--apply`;
6. dry-run otra vez → **tiene que dar 0**;
7. recién ahí, el deploy con M1 (§2.4).

Aviso al usuario: las sesiones movidas cambian su "Sesión n" (pasan al final del plan).

**Después de M1** el script sigue andando pero no tiene nada que hacer: si existe `Session.archivedAt`, agrupa solo las
sesiones **vivas** (`"archivedAt" IS NULL`, F2 de P1.Z), igual que el único parcial. Una archivada que repite el index de
una viva no es duplicado, y el dry-run da 0. `tests/integration/plans-dedupe.test.ts` lo prueba post-M1 (dry-run = 0,
archivada + viva = 0, se niega sin BYPASSRLS); el apply con duplicados quedó probado en ES1 y en el unit del
planificador.

### 2.4 Deploy de M1 (`plans_booking_link`) — escrita en ES2a (04-oct-2026)

> ⚠️ **Obsoleta por el reset de prod (07-oct):** los prechecks de datos, la ventana sin uso, el orden incremental y el down-script. **Siguen:** el precheck (0), el P3009 (liviano: re-reset) y los post-checks objeto por objeto. El orden vigente está en «Go-live con reset» (tope de este archivo). Se deja como historia hasta el go-live.

> **Hay 1 migración nueva:** `20261004120000_plans_booking_link` (sha256 de `migration.sql` =
> `7a0e279799547192c135e70f5e87dbe28db873406de67efee7ec9872300445cd`). Aplicada y verificada en el Docker local; en
> staging y prod **no**. Va en el deploy único del cierre de B. Qué crea: PLANES.md §3 (el bloque SQL es idéntico al
> archivo). Incluye la **única excepción** a "todo aditivo", aprobada por Martin el 03-oct: `DROP INDEX
> "Patient_userId_key"`, reemplazado por `Patient_tenantId_userId_key`.

#### Prechecks (solo lectura; SQL completo en PLANES.md §16)

| # | Qué | Esperado | Si no |
|---|---|---|---|
| (0) | rol de `DIRECT_URL` y migraciones previas | `rolbypassrls = t`; B-pre aplicado, nada fallido | sin BYPASSRLS, el backfill **aborta** M1 (guarda a propósito): usar el owner |
| (1) | M1 no corrió | 0 columnas/tipos; `to_regclass` null en las 2 tablas y los 2 índices nuevos; `Patient_userId_key` presente | frenar |
| (2) | duplicados `(programId, index)` | 0 | dedupe (§2.3) en la misma ventana |
| (3) | integridad cross-tenant | 0 en las 4 | frenar |
| (4) | `idempotencyKey LIKE 'plan:%'` y `copagoCents < 0` | 0 | frenar |
| (5) | volumen (Booking, Session, Patient) | dimensiona el lock | — |
| (11) | slugs `kinesiologia` / `osteopatia` | libres o ya `kind = 'DISCIPLINE'` | renombrar el tag ajeno antes: el `ON CONFLICT` es por slug, pero un id `tag_discipline_*` usado con otro slug choca por PK |
| (15) / (17) | Secretaria asignada / Storage | §2.3 | §2.3 |

```sql
-- (2) y (11), los bloqueantes que más se mueven entre staging y prod
SELECT count(*) FROM (SELECT "programId","index" FROM "Session" GROUP BY 1,2 HAVING count(*)>1) x;   -- 0
SELECT id, slug, kind FROM "Tag" WHERE slug IN ('kinesiologia','osteopatia') OR id LIKE 'tag_discipline_%' OR kind='DISCIPLINE';
```

#### Ventana sin uso (no solo por el dedupe)

M1 es **una** transacción. Cada `ALTER TABLE` toma ACCESS EXCLUSIVE y lo retiene hasta el `COMMIT`: sobre
`TreatmentProgram`, `Session`, `Booking`, `PlanTemplate`, `EvaScore` y `Service`, y el `DROP INDEX` toma ACCESS
EXCLUSIVE sobre `Patient` (bloquea **también lecturas**: la ficha y la agenda esperan). Como toma TreatmentProgram y
Session antes que Booking, un turno en vuelo que tenga Booking y vaya a leer el plan puede cruzarse en un deadlock; el
`lock_timeout = '5s'` hace que falle rápido en vez de colgar la agenda. Con el volumen actual son milisegundos, pero se
hace en horario sin uso (el mismo de §2.3) y con el cliente avisado.

#### Orden en prod (deploy único al cierre de B)

1. Prechecks (0)-(4), (11), (13), (15) y (17), primero en staging y después en prod.
2. Si (2) > 0: dedupe según §2.3 (dry-run → revisar → `--apply` → dry-run = 0).
3. `npm run db:prod:backup` (en staging, el suyo).
4. **Staging:** `migrate deploy` de todas las pendientes **en orden**: `catalog_global` → `agenda_foundations` →
   `plans_booking_link`; post-checks de abajo; QA de B-pre y de Planes con `TZ=UTC`.
5. **Prod:** merge de develop a `main` en la ventana sin uso. El build de Production aplica las migraciones **antes**
   de servir el código nuevo (`scripts/vercel-build.mjs`); si M1 falla, el build falla y sigue sirviendo el deploy
   anterior.
6. Post-checks en prod. Después, los pasos post-deploy de PLANES.md §16 (paso 4).

**GUC del backfill:** `kinesoft.backfill_tenants` acota el backfill del responsable a ciertos tenants (lo usan los
tests). En prod **no se setea** (= todos). Si alguna vez se acota, va **sin espacios**: `'id1,id2'`
(`string_to_array` no recorta y `' id2'` no matchea nada, en silencio).

#### Si falla: P3009

Cualquier error dentro de la tx (`lock_timeout`, duplicado `(programId, index)`, rol sin BYPASSRLS por la guarda del
backfill, un id `tag_discipline_*` ya usado con otro slug) hace **ROLLBACK completo**: la base queda como antes, pero
`_prisma_migrations` registra M1 como fallida y el próximo `migrate deploy` corta con **P3009**. Corregir la causa y:

```bash
npx dotenv -e .env.prod.local -- npx prisma migrate resolve --rolled-back 20261004120000_plans_booking_link
npm run db:prod:status        # M1 vuelve a figurar como pendiente
# reintentar: redeploy en Vercel (o npm run db:prod:deploy)
```

#### Post-checks (objeto por objeto)

```sql
-- Registro: M1 aplicada una vez, sin error
SELECT migration_name, checksum, finished_at, rolled_back_at FROM _prisma_migrations WHERE migration_name LIKE '%plans_booking_link';
-- checksum = 7a0e279799547192c135e70f5e87dbe28db873406de67efee7ec9872300445cd

-- Tablas nuevas con RLS: t,t en las dos; una policy <tabla>_tenant_isolation por tabla; vacías
SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname IN ('ProgramAuthorization','PatientChangeRequest');
SELECT tablename, policyname FROM pg_policies WHERE tablename IN ('ProgramAuthorization','PatientChangeRequest');
SELECT (SELECT count(*) FROM "ProgramAuthorization") pa, (SELECT count(*) FROM "PatientChangeRequest") pcr;

-- Identidad del portal: el viejo no está, los 2 nuevos sí
SELECT to_regclass('"Patient_userId_key"') viejo, to_regclass('"Patient_tenantId_userId_key"') por_tenant,
       to_regclass('"Patient_id_tenantId_key"') destino_fk;

-- Los 4 únicos parciales, con su predicado
SELECT indexname, indexdef FROM pg_indexes WHERE indexname IN ('Session_programId_index_live_key','Booking_session_active_key',
  'ProgramAuthorization_programId_current_key','PatientChangeRequest_patient_pending_key');

-- FKs compuestas y CHECKs (nombres de PLANES §3)
SELECT conrelid::regclass, conname, contype FROM pg_constraint
WHERE conname LIKE 'Booking_plan_%' OR conname LIKE 'Booking_session_%' OR conname LIKE 'Booking_priced_%'
   OR conname LIKE 'TreatmentProgram_%_check' OR conname LIKE 'PlanTemplate_%_check' OR conname LIKE 'Session_%_check'
   OR conname LIKE 'ProgramAuthorization_%' OR conname LIKE 'PatientChangeRequest_%' ORDER BY 1,2;

-- Pricing con IS NOT DISTINCT FROM (F1): Postgres lo guarda como NOT (… IS DISTINCT FROM …); ok = t en las 2
SELECT conname, pg_get_constraintdef(oid) LIKE '%NOT ("pricingMode" IS DISTINCT FROM%' ok FROM pg_constraint
WHERE conname IN ('TreatmentProgram_pricing_check','PlanTemplate_pricing_check');

-- Datos: M1 no vinculó turnos; tags DISCIPLINE = 2; backfill del responsable
SELECT count(*) FROM "Booking" WHERE "programId" IS NOT NULL OR "pricedByPlan";                -- 0
SELECT count(*) FROM "Tag" WHERE kind='DISCIPLINE' AND slug IN ('kinesiologia','osteopatia');  -- 2
SELECT count(*) FILTER (WHERE "practitionerId" IS NOT NULL) con_responsable,
       count(*) FILTER (WHERE "practitionerId" IS NULL AND EXISTS (SELECT 1 FROM "Session" s WHERE s."programId"=p.id)) sin_responsable_con_sesiones
FROM "TreatmentProgram" p;   -- sin_responsable_con_sesiones = 0, salvo profesionales de otro tenant (los descarta el EXISTS)
```

**Drift esperado.** `npx dotenv -e .env.prod.local -- npx prisma migrate diff --from-schema-datasource
prisma/schema.prisma --to-schema-datamodel prisma/schema.prisma --script` (solo lee). Con M1 sola mostraba 3 líneas (las
FKs compuestas de Booking: `Booking_plan_patient_fkey`, `Booking_plan_tenant_fkey`, `Booking_session_program_fkey`). **Hoy
(gate de CF6b, 18-nov, con M36, M37 y M38; re-medido en SUP-MIG y en el ZG de CF6c, 18-nov, con M39) son 41 sentencias, todas drift aceptado:** 40 `DROP CONSTRAINT …_fkey` de FKs
compuestas que el schema no declara (M1 3, M4 6, M9 5, M14 4, M18 6, M17 1, M16 3, M26 1, M28 5, M32 1, M33 2, **M38 3**:
`PlanDeposit_program_tenant_fkey`, `PlanDeposit_program_patient_fkey` y `OnlineChargeAllocation_deposit_tenant_patient_fkey`)
y el `DROP INDEX "ExerciseImage_exercise_position_key"` (el único DEFERRABLE, M31); M36, M37 y M39 no suman nada. Prisma 5 no ve los CHECK, los predicados de los únicos parciales, los triggers ni las
policies, así que no aparecen. Cualquier otra línea → frenar y avisar. **Nunca** se corre
`migrate dev` para "arreglarlo": borraría esos objetos.

#### Rollback

1. **Lo normal:** volver el deploy de Vercel al commit anterior. El código viejo tolera M1 (columnas nuevas null o con
   default, tablas nuevas vacías, CHECKs que se cumplen sin vínculo, búsquedas por `Patient.userId` con `findFirst`).
   La migración **no** se baja.
2. **Down-script** (PLANES.md §3 «Rollback»): solo con backup previo y decisión de Martin. Una tx; si el chequeo del
   paso 3 encuentra un `userId` repetido, aborta todo (hay pacientes del portal vinculados en más de un consultorio:
   frenar y decidir antes).

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';
-- 1. Tablas nuevas (arrastran sus policies, índices y FKs)
DROP TABLE "PatientChangeRequest";
DROP TABLE "ProgramAuthorization";
-- 2.
DROP TYPE "PatientChangeRequestStatus";
-- 3. Patient_userId_key vuelve SOLO si no hay userId repetidos
DO $$ BEGIN
  IF (SELECT count(*) FROM (SELECT "userId" FROM "Patient" WHERE "userId" IS NOT NULL GROUP BY 1 HAVING count(*)>1) x) > 0 THEN
    RAISE EXCEPTION 'Patient.userId repetido en más de un consultorio: no se recrea Patient_userId_key. Frenar.';
  END IF;
END $$;
CREATE UNIQUE INDEX "Patient_userId_key" ON "Patient"("userId");
DROP INDEX "Patient_tenantId_userId_key";
DROP INDEX "Patient_id_tenantId_key";
-- 4. El resto, en orden inverso al SQL de M1
DROP INDEX "EvaScore_sessionId_idx";
ALTER TABLE "EvaScore" DROP CONSTRAINT "EvaScore_sessionId_fkey", DROP COLUMN "sessionId", DROP COLUMN "note";

DROP INDEX "PlanTemplate_tenantId_discipline_idx";
DROP INDEX "PlanTemplate_serviceId_idx";
ALTER TABLE "PlanTemplate"
  DROP CONSTRAINT "PlanTemplate_schedule_check", DROP CONSTRAINT "PlanTemplate_duration_check",
  DROP CONSTRAINT "PlanTemplate_price_nonneg_check", DROP CONSTRAINT "PlanTemplate_pricing_check",
  DROP CONSTRAINT "PlanTemplate_serviceId_fkey",
  DROP COLUMN "archivedAt", DROP COLUMN "notes", DROP COLUMN "totalPriceCents", DROP COLUMN "pricePerSessionCents",
  DROP COLUMN "pricingMode", DROP COLUMN "schedule", DROP COLUMN "durationMin", DROP COLUMN "serviceId", DROP COLUMN "discipline";

DROP INDEX "Booking_session_active_key";
DROP INDEX "Booking_sessionId_idx";
DROP INDEX "Booking_tenantId_programId_idx";
ALTER TABLE "Booking"
  DROP CONSTRAINT "Booking_priced_by_plan_check", DROP CONSTRAINT "Booking_plan_patient_check",
  DROP CONSTRAINT "Booking_plan_link_check", DROP CONSTRAINT "Booking_session_program_fkey",
  DROP CONSTRAINT "Booking_plan_patient_fkey", DROP CONSTRAINT "Booking_plan_tenant_fkey",
  DROP CONSTRAINT "Booking_sessionId_fkey", DROP CONSTRAINT "Booking_programId_fkey",
  DROP COLUMN "pricedByPlan", DROP COLUMN "sessionId", DROP COLUMN "programId";

DROP INDEX "Session_programId_index_live_key";
DROP INDEX "Session_id_programId_key";
ALTER TABLE "Session" DROP CONSTRAINT "Session_priceCents_check",
  DROP COLUMN "updatedAt", DROP COLUMN "archivedAt", DROP COLUMN "priceCents", DROP COLUMN "title";

DROP INDEX "TreatmentProgram_templateId_idx";
DROP INDEX "TreatmentProgram_locationId_idx";
DROP INDEX "TreatmentProgram_serviceId_idx";
DROP INDEX "TreatmentProgram_practitionerId_idx";
DROP INDEX "TreatmentProgram_tenantId_discipline_status_idx";
DROP INDEX "TreatmentProgram_id_patientId_key";
DROP INDEX "TreatmentProgram_id_tenantId_key";
DROP INDEX "TreatmentProgram_tenantId_idempotencyKey_key";
ALTER TABLE "TreatmentProgram"
  DROP CONSTRAINT "TreatmentProgram_schedule_check", DROP CONSTRAINT "TreatmentProgram_duration_check",
  DROP CONSTRAINT "TreatmentProgram_price_nonneg_check", DROP CONSTRAINT "TreatmentProgram_pricing_check",
  DROP CONSTRAINT "TreatmentProgram_templateId_fkey", DROP CONSTRAINT "TreatmentProgram_locationId_fkey",
  DROP CONSTRAINT "TreatmentProgram_serviceId_fkey", DROP CONSTRAINT "TreatmentProgram_practitionerId_fkey",
  DROP COLUMN "archivedAt", DROP COLUMN "updatedAt", DROP COLUMN "idempotencyKey", DROP COLUMN "notes",
  DROP COLUMN "totalPriceCents", DROP COLUMN "pricePerSessionCents", DROP COLUMN "pricingMode", DROP COLUMN "schedule",
  DROP COLUMN "durationMin", DROP COLUMN "templateId", DROP COLUMN "locationId", DROP COLUMN "serviceId",
  DROP COLUMN "practitionerId", DROP COLUMN "discipline";

ALTER TABLE "Service" DROP COLUMN "discipline";
DROP TYPE "ProgramPricingMode";
DROP TYPE "Discipline";
-- Los 2 tags DISCIPLINE se dejan (el enum TagKind ya tenía DISCIPLINE desde la Ronda 7).
COMMIT;
```

3. **Marcar M1 como revertida** en `_prisma_migrations`; sin esto Prisma la sigue dando por aplicada y nunca la
   re-aplica:

```bash
npx dotenv -e .env.prod.local -- npx prisma migrate resolve --rolled-back 20261004120000_plans_booking_link
```

   ⚠️ Prisma documenta `--rolled-back` para migraciones **fallidas**; sobre una que terminó bien puede negarse (P3012,
   "not in a failed state"). En ese caso, con el backup ya hecho y en el SQL Editor:
   `UPDATE _prisma_migrations SET rolled_back_at = now() WHERE migration_name = '20261004120000_plans_booking_link';`
   (Prisma ignora las filas con `rolled_back_at` y la vuelve a aplicar en el próximo deploy). Probarlo primero en
   staging.

#### Nota: bases que aplicaron la versión vieja de M1 (antes de F1)

En P1.Z se enmendó C1 (F1): `TreatmentProgram_pricing_check` y `PlanTemplate_pricing_check` pasaron de `=` a `IS NOT
DISTINCT FROM`, porque con `pricingMode` NULL el `=` da NULL (lógica de 3 valores) y el CHECK dejaba pasar un precio sin
modo. Prod y staging nunca la aplicaron. Si alguna base (otro Docker, un staging de prueba) ya tiene la versión
vieja, `migrate deploy` corta por checksum distinto. Arreglo, con backup, sin re-correr M1:

```sql
BEGIN;
ALTER TABLE "TreatmentProgram" DROP CONSTRAINT "TreatmentProgram_pricing_check",
  ADD CONSTRAINT "TreatmentProgram_pricing_check" CHECK (
       ("pricingMode" IS NULL AND "pricePerSessionCents" IS NULL AND "totalPriceCents" IS NULL)
    OR ("pricingMode" IS NOT DISTINCT FROM 'PER_SESSION' AND "pricePerSessionCents" IS NOT NULL AND "totalPriceCents" IS NULL)
    OR ("pricingMode" IS NOT DISTINCT FROM 'PACKAGE' AND "totalPriceCents" IS NOT NULL AND "pricePerSessionCents" IS NULL));
ALTER TABLE "PlanTemplate" DROP CONSTRAINT "PlanTemplate_pricing_check",
  ADD CONSTRAINT "PlanTemplate_pricing_check" CHECK (
       ("pricingMode" IS NULL AND "pricePerSessionCents" IS NULL AND "totalPriceCents" IS NULL)
    OR ("pricingMode" IS NOT DISTINCT FROM 'PER_SESSION' AND "pricePerSessionCents" IS NOT NULL AND "totalPriceCents" IS NULL)
    OR ("pricingMode" IS NOT DISTINCT FROM 'PACKAGE' AND "totalPriceCents" IS NOT NULL AND "pricePerSessionCents" IS NULL));
UPDATE _prisma_migrations SET checksum = '7a0e279799547192c135e70f5e87dbe28db873406de67efee7ec9872300445cd'
WHERE migration_name = '20261004120000_plans_booking_link';
COMMIT;
```

Si el `ADD CONSTRAINT` falla, hay filas con precio y sin modo: corregirlas antes (son justo las que el CHECK viejo dejaba
pasar).

