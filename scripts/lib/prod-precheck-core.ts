/**
 * INF-S · núcleo de `scripts/prod-precheck.ts` (plan §26.7, decisión 1 de Martin del 22-oct): prechecks y postchecks
 * de SOLO LECTURA del día del push. Nació para las 7 de T3..PV (M12 → M14 → M18 → M17 → M15 → M16 → M19).
 *
 * Estado (CF6a Paso 0, 17-nov): prod tiene las 63 migraciones del repo. M12..M19 desde el reset del 29/30-oct, M20 y M21
 * con el push de CF2 (02-nov), M22..M24 con el de CF3 + CF3b (05-nov) y M25 → M26 → M27 → M28 → M30 → M31 → M32 → M33 →
 * M34 → M35 → M33b con el push único del Bloque C del 16-nov (`f843f84`, `--post` 147 PASS). Las 23 que el precheck
 * conoce están en `APPLIED_MIGRATIONS`. `PENDING_MIGRATIONS` tiene las de CF6 a medida que cada tanda las escribe (M36
 * `cf6_guardas`, CF6a W0a, sesión GD-MIG: sus `pre.M36.*` usan `gate()` / `lastMigrationGate()` y sus `post.M36.*`, más las
 * listas ACUMULADAS de `post.M27.noHardDelete` y `post.M33/M34.bookingTriggers`, verifican la base después del deploy; M37
 * `cf6_ejercicios_autor`, CF6a W0b, sesión EJP-MIG: `pre.M37.*` y `post.M37.*`, con `pre.M37.authors` informativo; M38
 * `cf6_plan_sena_multa`, CF6b W0, sesión PSM-MIG: `pre.M38.*` y `post.M38.*`, más los gates de M28/M33 que pasan a depender
 * de si M38 está aplicada —`chargeId` / `ruleId` nullable, una columna, un CHECK y un índice de más—, enmienda P0-3; M39
 * `cf6_supresion`, CF6c W0, sesión SUP-MIG: `pre.M39.*` (con `pre.M39.info` informativo) y `post.M39.*`, más
 * `pre.LEG.portalTerms`, que no depende de ninguna migración y corre siempre; M40 `cf6d_nota_consultorio`, CF6d W0, sesión
 * QF-MIG: `pre.M40.*` (con `pre.M40.activity` WARN y `pre.M40.info` informativo) y `post.M40.*`, más `post.M30.columns` y
 * `post.M30.checks` acumulados —PatientImportRow con `note` y su CHECK—):
 * GA corrida 6 W0 (C6-MIG, 21-nov) suma M41 `ga_planes_oferta`, M42 `ga_sitio_niveles` y M42b `ga_sesiones_revocadas` a las
 * pendientes del mismo push: `pre.M41/M42/M42b.*` y `post.M41/M42/M42b.*`, más `pre.SIT.reservedSlugs` (corre siempre).
 * GA WA2 W0a (WA2-MIG, 25-nov) suma M42c `ga_wa2_whatsapp_v2`: `pre.M42c.*` y `post.M42c.*`, más los `post.M15.indexes`,
 * `post.M15.checks` y `post.M42.checks` que pasan a depender de si M42c está aplicada (el índice que borra, los 2 CHECK que suma
 * a las tablas de M15 y el CHECK de temas que ensancha).
 * GA WA2 W0b (PRC-MIG, 25-nov) suma M42d `ga_precios_lista_anual` (SOLO DATOS: precios de lista, prueba de 30 días, vigencia
 * de la oferta y etapa anual, con el rastro de Plataforma): `pre.M42d.*` y `post.M42d.*`.
 * Hotfix del 29-nov (HF-MIG + HF-HIDE), con M36 → M42d YA aplicadas en prod: suma M42e `hf_pasaporte` (pasaporte opcional del
 * paciente y, en la misma migración, `Booking.agendaHidden*`: la X «No mostrar» de un turno cancelado en la agenda):
 * `pre.M42e.{absent,lastMigration}` y `post.M42e.{columns,checks}`.
 *  - el `--pre` exige las 23 PRESENTES (aplicadas con su checksum y con sus objetos: `pre.state.*` y `pre.<key>.present`)
 *    y corre lo que no depende de una migración (`pre.M22.reservedSlugs`, `pre.WEB.reservedSlugs` —los slugs de las
 *    páginas públicas de GA, WEB-0 A—, `pre.WEB.dormantRooms` —informativo: las salas que despiertan en un Consultorio
 *    con WEB-0E—, actividad, `pg_dump`, Storage). Los gates de
 *    aplicación de M25..M33b (`pre.M25.absent` … `pre.M33b.bookingTriggers`, los R1..R9 de M32, liveHolds, depositDrift,
 *    dniDuplicates, collisions, oldUniques, f2Deferred, closedRows) se PODARON, como los de M20..M24 en CF3/CF4: con la
 *    migración aplicada no queda nada que aplicar. `gate()` / `run()` / `lastMigrationGate()` los usan las pendientes;
 *  - el `--post` verifica las 23 objeto por objeto. Los backfills de M32 y M33 (`post.M32.backfill`,
 *    `post.M33.f2Backfill`) eran de UN solo uso (comparan contra lo que existía en el instante del deploy): con prod viva
 *    derivan y darían FAIL falso, así que quedan en SKIP con el sello del 16-nov (sus funciones siguen exportadas para los
 *    tests con ROLLBACK).
 *
 * Por qué existe: hasta T5 cada migración tenía su bloque de SQL suelto en el RUNBOOK y Martin lo copiaba a mano en el
 * SQL editor de Supabase, uno por uno, comparando a ojo contra el comentario («-- 0 filas», «-- = el md5 de M9»). Con
 * seis migraciones juntas eso son ~60 queries y un error de lectura deja pasar justo lo que el precheck tenía que frenar
 * (el md5 de `clinical_note_guard` que M14 reemplaza línea por línea, un `mpCheckoutPreferenceId` que rompería el CHECK
 * nuevo de M16, una tx larga sobre `Booking` que hace caer el deploy por `lock_timeout`). Acá cada query trae su
 * veredicto (PASS / WARN / FAIL / SKIP) y el script sale con código ≠ 0 si hay un FAIL.
 *
 * Reglas:
 *  - UNA transacción `READ ONLY` (`withReadOnlyTx`): Postgres rechaza cualquier write, aunque una query de acá
 *    estuviera mal escrita. Cada chequeo va en su SAVEPOINT: un error de una consulta (permiso de `pg_stat_activity`,
 *    un objeto que no existe) marca ESA fila en FAIL y el resto sigue, en vez de abortar la tx entera.
 *  - Nunca `'"X"'::regclass` (tira si no existe y aborta): siempre `to_regclass`.
 *  - No imprime valores secretos: conteos, nombres de objetos, ids, versiones y el NOMBRE del rol. Ni la URL, ni
 *    passwords, ni texto de queries ajenas (`pg_stat_activity.query` puede traer PHI de un INSERT de paciente).
 *  - Los valores esperados salen del RUNBOOK (M12, M14, M18) y de la verificación local de MIG (M17, M15, M16, ver
 *    `wip-20/t6t7-handoffs.md`). Si el código real cambia un objeto, cambia acá también: el test de integración
 *    (`tests/integration/inf-prod-precheck.test.ts`) corre `--post` contra el Docker y exige PASS en todo.
 *
 * Sin `server-only` y con imports relativos: lo corre `tsx` fuera de Next (mismo criterio que `lib/tenant-bootstrap.ts`).
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Prisma, PrismaClient } from "@prisma/client";
// P0C-6 de CF6c (`pre.LEG.portalTerms` y `pre.LEG.notice`): `lib/legal.ts` es PURO y sin imports (lo exige `[CF6-LEG-K5]`), así
// que traerlo por ruta relativa no arrastra nada de Next ni de `server-only` al `tsx` del precheck.
import { LEGAL_HISTORY, LEGAL_NEXT, LEGAL_NOTICE_MIN_DAYS, LEGAL_VERSION } from "../../lib/legal";

export type CheckStatus = "PASS" | "WARN" | "FAIL" | "SKIP";
export type CheckRow = { id: string; group: string; title: string; status: CheckStatus; detail: string };
/**
 * `roles` (CF4 OPS, plan §31.6): solo los chequeos de roles de base (`rolesChecks`), sin migraciones: es el paso 1 y
 * el 4 del cambio a `kinesoft_app` / `kinesoft_service` (DEPLOYMENT §1), antes y después de `roles.supabase.sql`.
 */
export type PrecheckMode = "pre" | "post" | "roles";

/**
 * Las 7 de T3..PV, en el orden en que `migrate deploy` las aplicó (timestamp). `sha256` = el checksum que Prisma
 * guarda en `_prisma_migrations` (sha256 del `migration.sql`): RUNBOOK para M12/M14/M18, handoff de MIG para el resto.
 * CF (30-oct): YA APLICADAS en prod (reset del 29/30-oct, las 47 del repo). Siguen acá porque su checksum y sus objetos
 * son contrato: el `--pre` las exige presentes y el `--post` las re-verifica.
 * CF3 (04-nov): M20 y M21 también (push de CF2 del 02-nov, `c288e5d`); sus prechecks de «no existe» y de Booking se
 * borraron (ya no hay nada que aplicar: con M20/M21 exigidas, un «pendiente» es FAIL de `pre.state.*`).
 * CF4 (09-nov): M22, M23 y M24 también (push de CF3 + CF3b del 05-nov); sus `pre.M2x.absent` se borraron por lo mismo.
 * `pre.M22.reservedSlugs` queda: no mira la migración sino si algún consultorio quedó con un slug que la app ya
 * reserva (su sede y su turnero no se verían), y eso sigue siendo cierto después del push.
 * CF6a Paso 0 (17-nov): M25..M35 y M33b también (push único del Bloque C del 16-nov, `f843f84`), en el orden en que las
 * aplicó ese `db:prod:deploy` (timestamp: M33b, con fecha 17-nov, va última) y con el mismo sha256 que tenían en
 * `PENDING_MIGRATIONS`. Sus gates de aplicación se podaron (C-P0-2 de `wip-20/cf6-design-a.md`).
 */
export const APPLIED_MIGRATIONS = [
  { key: "M12", name: "20261020120000_agenda_secretaria_config", sha256: "a0849c4d28c7154acb3b9a0cf47075bbbde608161d32d126d7ae9d85f9fd7485" },
  { key: "M14", name: "20261021120000_fichas_clinicas", sha256: "f7b12bab45002308751095ee12deb717c4f375ad39e9a3e8470f16afbe4967c9" },
  { key: "M18", name: "20261022120000_turnero_cobros_mp", sha256: "0ffc0c9157d5d9df71770f6d62019a6c916f673db7529eceaa00768d5c88006e" },
  { key: "M17", name: "20261023120000_reception_displays", sha256: "af7426dc3334f6aaa2fb1a9529d4acefc2e27b57f586212f2fffadd52748f430" },
  { key: "M15", name: "20261024120000_whatsapp_messaging", sha256: "e8637727af84b64b38c303be5dc0d762006baa402fdcd989bace81674471cf0d" },
  { key: "M16", name: "20261025120000_saas_mp_subscriptions", sha256: "b235454f0ceceef95394d752f1fe879ec2ec0baf6b7f052ae3e253e47f207798" },
  // PV (27-oct): tickets de Plataforma. Sumada a la misma tanda porque va en el mismo push (decisión de Martin).
  { key: "M19", name: "20261027120000_support_tickets", sha256: "7ac440677f5f80098b6245f1de70b556cc7ea9d4aeeb923b2c6eb9825803f7a2" },
  { key: "M20", name: "20261030120000_cf_agenda_rules", sha256: "e5d84eec9eba6f11ed6181fc0e18e34b5d220a637808906d445381207ea5b032" },
  { key: "M21", name: "20261102120000_cf2_profesional_caja", sha256: "48aee329bf97404613044f0ce239e1186ca88f21eae16943448091c8130e588b" },
  // CF3 + CF3b (push del 05-nov): las tres en el mismo `db:prod:deploy`.
  { key: "M22", name: "20261104120000_cf3_precios_sede", sha256: "82ac0f6fdc7d8998264720f1b0347b4a69c77a5dcb4c995032f2bd557fb2c238" },
  { key: "M23", name: "20261105120000_cf3_co_titular", sha256: "35ddd0dc4e658a72bdf1a4f617f93f367e492edde6ce6067e9e765eb2c41efa6" },
  { key: "M24", name: "20261105130000_cf3_practitioner_photo", sha256: "cbb3d8383ff96e0d1afdf8c957aa3bded28fc8ba2cfb0d11f73b7fbb6ffd0e30" },
  // Bloque C (push único del 16-nov): las 11 en el mismo `db:prod:deploy` (CF4, CF5, PP, BC1, F1, BC2, BC3, BC4 y CZ).
  { key: "M25", name: "20261109120000_cf4_version_servicios_avisos", sha256: "b1e8d1d3059ec89e75cc4cfe8a766bbea9d552b244aad3dfec01f924ef620fb2" },
  { key: "M26", name: "20261110120000_cf5_cobros_imputacion", sha256: "2a797e448d1fb555cf0a6c7f8b9580c57d4a7574e5debfcd8f78c8a0016383fa" },
  { key: "M27", name: "20261111120000_pp_portal_paciente", sha256: "a2955502a41326a60c4becf2c15d5a51ff8a940657adde8d013ff7111ca27316" },
  { key: "M28", name: "20261111130000_pp_cobro_plan", sha256: "fc1c278d7b00bb62404abb0451be813573be1c3beaf00ecea0c307100f080f60" },
  { key: "M30", name: "20261112120000_bc_import_pacientes", sha256: "6f7b849b1bac16eaadc7943490298149f815e30950dae85bf95113f76a533210" },
  { key: "M31", name: "20261113120000_bc_ejercicios", sha256: "36b002291205aaeed98adc36729acd88446576cdde8511ff760a84e32a5fe8c0" },
  { key: "M32", name: "20261114120000_bc_hc_por_registro", sha256: "5614da9c2afdf70b28a94d9a5c4c47c885e558120dccc5228134b822819f3cc3" },
  { key: "M33", name: "20261115120000_bc_cargos_ausencia", sha256: "34f364650b8b0d7c37b7247968ad11a104e4429317e003d7cd04e557b6890eb1" },
  { key: "M34", name: "20261116120000_bc_archivados", sha256: "bdb0a534664a830825659d88cbce67f7ac4aec5b8f85fd68a27e7e7db52312fe" },
  { key: "M35", name: "20261116130000_bc_archivados_unicos", sha256: "dc31f08401b5808006b6645fe485a15a8ff77d4d21623cdc35e0b0d48e3701f7" },
  { key: "M33b", name: "20261117120000_bc_guardas_import_autor", sha256: "f11bfff999613d0f51311325991784adb214a51aade5790ec0b7e65abd874546" },
] as const;
/** La última que el `--pre` de la próxima salida espera aplicada en prod (`lastMigrationGate` de la primera pendiente). */
export const LAST_APPLIED_BEFORE_PENDING = "20261117120000_bc_guardas_import_autor";
/**
 * Las pendientes en prod de la próxima salida, en orden de aplicación (sha256 verificado en local: `migrate deploy` sobre
 * el Docker = `_prisma_migrations.checksum`). Vacía entre el push del 16-nov y CF6a W0a; cada sesión de MIG de CF6 suma la
 * suya (M36 GD-MIG, M37 EJP-MIG, …) y el push único de CF6 las aplica juntas (RUNBOOK «M36 en prod», «M37 en prod»).
 * `as const satisfies` (no el tipo explícito del Paso 0): con una pendiente, `PendingKey` es la unión literal ("M36") y
 * `gate(id, "M36", …)` se chequea en `tsc`. Si vuelve a quedar vacía, hay que volver al tipo explícito: con la tupla vacía
 * `key` sería `never` y todo `.find` / `gate()` se rompe.
 */
export const PENDING_MIGRATIONS = [
  // CF6a W0a (GD-MIG, 18-nov): las dos guardas que el Bloque C dejó para después del push (D-ARC-20 y ZA-1 de CZ).
  { key: "M36", name: "20261118120000_cf6_guardas", sha256: "0f419e881da2882ac674096e4ee0e9cbe1f6a820d62a0eac8dc8fbb0b87df61d" },
  // CF6a W0b (EJP-MIG, 19-nov): `Exercise.audience` + su CHECK («Solo yo» / «Todo el consultorio», ADR-053). En el mismo
  // literal que M36 (GD-MIG-H4): `PendingKey` pasa a ser "M36" | "M37" y `gate(id, "M37", …)` se chequea en `tsc`.
  { key: "M37", name: "20261119120000_cf6_ejercicios_autor", sha256: "0ca37a6c0abbdbe94f115b13859b2d69d2a06d8135a9b51c472051129449edb0" },
  // CF6b W0 (PSM-MIG, 20-nov): seña y multa propias del plan (ADR-052; SQL LITERAL de wip-20/cf6-design-psm.md §B.2). Mismo
  // literal: `PendingKey` pasa a "M36" | "M37" | "M38". En el push único de CF6 van M36 → M37 → M38 → M39 juntas.
  { key: "M38", name: "20261120120000_cf6_plan_sena_multa", sha256: "ceb07de479b33ea896dee125938201dc42c45cae5008fad1ddc80e0fbeb3aa95" },
  // CF6c W0 (SUP-MIG, 21-nov): constancia del pedido de supresión (ADR-054; SQL LITERAL de wip-20/cf6-design-sup-leg.md §C.2,
  // P0C-1). Mismo literal: `PendingKey` pasa a "M36" | "M37" | "M38" | "M39". Última del push único de CF6.
  { key: "M39", name: "20261121120000_cf6_supresion", sha256: "dbc3e3c74c1339251137960ddaea8001c939ad290463aa4532f1d57a3180fa86" },
  // CF6d W0 (QF-MIG, 22-nov): «Nota del consultorio» + la nota de la fila del import + el índice parcial de «Ya importados»
  // (ADR-055; SQL LITERAL del §37.9 D.1 del plan). Mismo literal: `PendingKey` pasa a "M36" | … | "M40". Va ÚLTIMA del push
  // único (M36 → M40), antes del deploy del código y sin importaciones abiertas (`pre.M40.activity`).
  { key: "M40", name: "20261122120000_cf6d_nota_consultorio", sha256: "c476db7b0143c43e14088995c21d91bd376f0d6894b484653f88643fbeb5a9ca" },
  // GA corrida 6 W0 (C6-MIG, 21-nov): oferta configurable (M41), sitio del consultorio en niveles + `/consultorios` (M42) y el
  // corte de sesiones al cambiar contraseña o email (M42b, recorte de Martin del 21-nov). SQL de wip-20/ga-c6-design.md §2.1 y
  // §2.3 (M42b no está en el diseño). Mismo literal: `PendingKey` pasa a "M36" | … | "M42b". Van en el push único con CF6
  // (M36 → M40 → M41 → M42 → M42b), antes del deploy del código.
  { key: "M41", name: "20261123120000_ga_planes_oferta", sha256: "7e508559320f12581121b3f6c06338addf1be350dee8390cf45e90edbb40838e" },
  { key: "M42", name: "20261124120000_ga_sitio_niveles", sha256: "fbe75c1bdd4a763673b10b38a7b0524c19b0aa655084f755fc000b17bee50fb9" },
  { key: "M42b", name: "20261125120000_ga_sesiones_revocadas", sha256: "cf2f9ba842e4d692075938efb0cbe8ce5d80096db95015f28075aac2935b5eef" },
  // GA WA2 W0a (WA2-MIG, 25-nov): WhatsApp v2 —cuenta por profesional, coexistencia, avisos de cancelación—, consentimiento por
  // defecto del consultorio y los temas de ticket de LEGC (ADR-062; SQL de wip-20/ga-wa2-design.md §B «M42c»). Mismo literal:
  // `PendingKey` pasa a "M36" | … | "M42c". Va DESPUÉS de M42b en el push único, antes del deploy del código.
  { key: "M42c", name: "20261125130000_ga_wa2_whatsapp_v2", sha256: "699ced5ae0600ce177624d91ca0516ceb9de93d796ac33c9427a2b1fb3ddf78c" },
  // GA WA2 W0b (PRC-MIG, 25-nov): SOLO DATOS. Precios de lista, prueba de Individual de 30 días, vigencia de la oferta
  // lanzamiento y etapa anual (decisiones 3 y 6 de Martin del 24-nov, montos del 29-nov; SQL de ga-wa2-design.md §D). Mismo literal:
  // `PendingKey` pasa a "M36" | … | "M42d". Va DESPUÉS de M42c en el push único, antes del deploy del código.
  { key: "M42d", name: "20261127120000_ga_precios_lista_anual", sha256: "c2bb53aa2f897d1473ab6d2be811dd3e3fb89caeca8e6ad3b7ae75c41dd09bc2" },
  // Hotfix post-deploy del 29-nov (HF-MIG): pasaporte opcional del paciente (`Patient.passport` y `PatientUserProfile.passport`
  // con su CHECK). Prod ya tiene M36 → M42d (push del 27/29-nov): esas siguen acá con `pre.state` WARN «ya aplicada» y sus gates
  // en SKIP, y `pre.M42e.lastMigration` espera M42d. Mismo literal: `PendingKey` pasa a "M36" | … | "M42e". Sola, ANTES del deploy.
  { key: "M42e", name: "20261130120000_hf_pasaporte", sha256: "dcb6d0794e5ed8dc0a6ade66d4f3139d1be1c166a3dd6ebdde020367e936af33" },
] as const satisfies readonly { key: string; name: string; sha256: string }[];
/** Todas las que el precheck conoce, en orden de aplicación (checksums del --pre/--post y orden de la tabla impresa). */
export const TRACKED_MIGRATIONS = [...APPLIED_MIGRATIONS, ...PENDING_MIGRATIONS] as const;
type MigKey = (typeof TRACKED_MIGRATIONS)[number]["key"];
type AppliedKey = (typeof APPLIED_MIGRATIONS)[number]["key"];
type PendingKey = (typeof PENDING_MIGRATIONS)[number]["key"];

/**
 * El nombre de carpeta de una migración conocida, por su clave. Reemplaza a los `PENDING_MIGRATIONS.find(k)!.name` (A.0
 * hallazgo 2 de CF6: al pasar M25..M33b a `APPLIED`, ese `!` reventaba en RUNTIME —`tsc` no lo ve— en `m32BackfillCheck`,
 * `m33F2BackfillCheck` y `bookingTriggersExpected`). Una clave desconocida tira con su nombre, no con un `undefined.name`.
 */
export function migrationName(key: MigKey): string {
  const m = TRACKED_MIGRATIONS.find((x) => x.key === key);
  if (!m) throw new Error(`migración desconocida para el precheck: ${key}`);
  return m.name;
}

/** md5(prosrc) esperados después del deploy. `clinical_note_guard` = el de M14 (RUNBOOK «M14 en prod»). */
export const EXPECTED_MD5 = {
  clinical_note_guard: "d0164760670b55036a575042e945adcf",
  patient_document_guard: "677758023a72e44e21c8af18aa2c952b",
  // BC3 M33: online_charge_guard reemplazada OTRA vez (cuerpo de M28 LITERAL + "feeId" en la identidad, la validación del
  // cargo al INSERT y «fee-applied» en la imputación). md5 del Docker local tras `migrate deploy` (14-nov). Los md5 de
  // ANTES (M18_MD5, M26_MD5, M28_MD5, que exigían los `pre.M26/M28/M33.md5`) se podaron en CF6a Paso 0: ya no hay nada
  // que reemplazar.
  online_charge_guard: "f2e373694617d993bb31824a7f1f3b72",
  // PP M28: online_charge_sync_booking reemplazada con CREATE OR REPLACE (la seña sale de booking_online_deposit_total, que
  // suma las asignaciones del plan). md5 del Docker local tras `migrate deploy` (11-nov). M33 no la toca.
  online_charge_sync_booking: "e5e6d1b006f420cbf53121e995bc0806",
  // PP M28: «lo cobrado de antemano» del turno (una sola fórmula), su escritura, y el guard + la sincronía de la asignación.
  // CF6 M38 (PSM-MIG) reemplaza booking_online_deposit_total (M28 LITERAL + la seña del plan a mano) y
  // online_charge_allocation_guard (M28 LITERAL + la fuente "depositId"): md5 del Docker local tras `migrate deploy` (20-nov;
  // = md5 del cuerpo entre los `$$` del migration.sql, = los previstos en B.0.2). Los de ANTES quedan en M38_REPLACED_MD5
  // (los exige `pre.M38.md5`). booking_resync_online_deposit y online_charge_allocation_sync_booking no cambian.
  booking_online_deposit_total: "8b9297672e94bed0481d9f1f6b78f223",
  booking_resync_online_deposit: "ce09ea3b6d9dede7cbd65be4cf2b5551",
  online_charge_allocation_guard: "ae228c88c85287b377099c5bdb7623e1",
  online_charge_allocation_sync_booking: "1e85d39d65ea4c14a4bde6feaa93e82e",
  saas_adjustment_guard: "fd8790f4959e9f56ea743dead6bb6d2b",
  // GA M41: guard de solo inserción del historial de la oferta (molde M8 + search_path fijo). md5 del Docker local tras
  // `migrate deploy` (21-nov).
  saas_offer_change_guard: "d3a6bb3293f25b35d3446e7ec84708f5",
  // CF2 M21: trigger de solo cierre del reparto (md5 del Docker local tras `migrate deploy`).
  practitioner_revenue_share_guard: "dceb9da5179967d39f6b6b0132e96f7a",
  // CF3b M23: la base estampa UserProfile.licenseUpdatedAt (md5 del Docker local tras `migrate deploy`).
  user_profile_license_stamp: "112d2ddbe23470c7762896c6987f721f",
  // PP M27: guard de los ejercicios compartidos con el paciente (md5 del Docker local tras `migrate deploy`, 11-nov).
  patient_exercise_share_guard: "3ad298a29db9125dbc126a950df19d1e",
  // PP M27 (D-PP-20 en la base): DELETE directo rechazado en perfil, domicilios, compartidos y pedidos; pasan las cascadas.
  pp_no_hard_delete: "cb3b6ac325a83c73be10b128643e9389",
  // BC1 M30: DNI normalizado (IMMUTABLE, índice de expresión), guard de la marca/motivo y auto-asignación al primer turno
  // (md5 del Docker local tras `migrate deploy`, 12-nov).
  patient_dni_norm: "9fbb7726e3a6f9a86d859db9d3aaeea6",
  patient_import_guard: "e6d7046cff01d93755eca003b95a46c6",
  booking_import_autoassign: "bd59bfc8a42c1d0fbb6dc305f36e048f",
  // BC2 M32: guard de los permisos clínicos (no se borran nunca, se revocan una vez, NOTE/FILE del mismo autor, el
  // destinatario atiende) y el de Session (autor/confirmante del consultorio del plan). md5 del Docker local tras
  // `migrate deploy` (13-nov).
  clinical_access_grant_guard: "19ae10fce7c359096467f7d53d2f868f",
  session_clinical_guard: "31240be8e592f0c730a6cee1c32976d8",
  // BC3 M33: rastro de cierre de Booking (hora de la base, congela sin transición, limpia al reactivar), guard de la multa
  // versionada (solo se cierra) y guard del cargo (validación al INSERT, transiciones, inmutables, nunca se borra). md5 del
  // Docker local tras `migrate deploy` (14-nov; booking_fee_guard re-aplicado por W0-REV-1, mismo día).
  booking_close_stamp: "d34729a1caa0a9724db55301506bf964",
  absence_fee_rule_guard: "1637e057e0470a9fb264f0f61b78a325",
  // CF6 M38 (PSM-MIG): booking_fee_guard reemplazada (M33 LITERAL + la rama del turno de plan con la regla del plan; el
  // primer RAISE pierde «, es de un plan»). md5 del Docker local tras `migrate deploy` (20-nov). El de M33 queda en
  // M38_REPLACED_MD5.
  booking_fee_guard: "f38062009eaf6729dc0684decee14797",
  // CZ M33b (§H-1 / §H-2 de BC3, cuerpos LITERALES de wip-20/bc-design-aus.md): el rechazo de turnos para un «Import
  // deshecho» y el guard del autor clínico. md5 del Docker local tras `migrate deploy` (15-nov).
  booking_reject_import_undone: "61007a04d6cfecd287805b6d0b634bbd",
  clinical_author_immutable_guard: "b465564faf5935214f4ec743de90b2d0",
  // CF6a M36 (GD-MIG, SQL LITERAL de wip-20/cf6-design-a.md §A.2): reabrir un turno cerrado de un «Import deshecho» (ZA-1
  // de CZ). Función NUEVA a propósito: la de M33b no se reemplaza (su md5, arriba, sigue siendo contrato). md5 del Docker
  // local tras `migrate deploy` (18-nov; = md5 del cuerpo entre los `$$` del migration.sql).
  booking_reject_import_undone_reopen: "a0c88e30c9fb9955cdcac540d6ca47f9",
  // CF6b M38 (PSM-MIG, SQL LITERAL de wip-20/cf6-design-psm.md §B.2): los guards de la regla del plan (solo se cierra) y de
  // la seña del plan (validación al INSERT, transiciones, inmutables, nunca se borra). md5 del Docker local tras `migrate
  // deploy` (20-nov).
  plan_policy_rule_guard: "6387cd30090fe7242bd4eead1da5e529",
  plan_deposit_guard: "03f7c1e27fbd864583909526e97a2188",
  // CF6c M39 (SUP-MIG, SQL LITERAL de wip-20/cf6-design-sup-leg.md §C.2): el guard del pedido de supresión (nunca se borra,
  // identidad inmutable, CLOSED congelado, EXECUTED solo los 2 sellos una vez). md5 del Docker local tras `migrate deploy`
  // (21-nov; = el previsto en C.00.2, md5 del cuerpo entre los `$$` del migration.sql).
  patient_erasure_request_guard: "6371257304f762b236cf2d8d34e464b4",
} as const;

/**
 * md5 de las 3 funciones que M38 REEMPLAZA, tal como están en prod antes del deploy (los de M28 y M33, = `EXPECTED_MD5`
 * hasta CF6a). Los exige `pre.M38.md5` (enmienda P0-2): si alguien las cambió a mano, el CREATE OR REPLACE pisaría algo
 * que no es lo que el SQL de M38 supone como base. Molde de los `M28_MD5` podados en CF6a Paso 0; se poda con M38 en prod.
 */
export const M38_REPLACED_MD5 = {
  booking_fee_guard: "4ef2180ff59f57986472f690dd2090a9",
  booking_online_deposit_total: "40aac19d9ccfab7cd393c97b71bd7a4c",
  online_charge_allocation_guard: "920b47025ffda766d43a00e954cc4588",
} as const;

export type PrecheckOptions = {
  /** Conexión owner (DIRECT_URL): con BYPASSRLS, si no los conteos de tablas con RLS darían 0 falsos. */
  db: PrismaClient;
  mode: PrecheckMode;
  /** `prisma/migrations` del repo (lo que el deploy va a aplicar). */
  migrationsDir: string;
  /** Salida de `pg_dump --version` local (la de `db:prod:backup`); null = no está en el PATH. */
  pgDumpVersion: string | null;
  /** `--post`: el relfilenode de `Booking` que anotó el `--pre` (ninguna migración aplicada reescribe la tabla). */
  bookingRelfilenode?: number | null;
  /**
   * Solo tests: corre los prechecks de `--pre` de las PENDIENTES aunque ya estén aplicadas. En el Docker están aplicadas
   * y sin esto su SQL no se ejecutaría nunca antes del día del push (el «no existe» da FAIL, que es lo esperado; lo que se
   * valida es que ninguna consulta tire). Sin pendientes (desde el 16-nov) no cambia nada; queda para la próxima.
   * (`f2Deferred` / `--f2-deferred` se borraron en CF6a Paso 0: `post.M33.f2Backfill` quedó en SKIP con su sello.)
   */
  evaluateApplied?: boolean;
};
export type PrecheckResult = { mode: PrecheckMode; rows: CheckRow[]; failed: boolean };

type Tx = Prisma.TransactionClient;
type Verdict = { status: CheckStatus; detail: string };

/**
 * Corre `fn` en una tx READ ONLY con timeouts cortos. `SET TRANSACTION READ ONLY` es la primera sentencia de la tx
 * (Postgres lo exige antes de cualquier query). El `lock_timeout` evita que el precheck MISMO se quede esperando un
 * lock de un deploy en curso: un precheck colgado es peor que uno que falla.
 */
export async function withReadOnlyTx<T>(db: PrismaClient, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(`SET TRANSACTION READ ONLY`);
      await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '20s'`);
      await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '3s'`);
      return fn(tx);
    },
    { maxWait: 15_000, timeout: 180_000 }
  );
}

// ─── helpers de consulta ────────────────────────────────────────────────────

function num(v: unknown): number {
  return typeof v === "bigint" ? Number(v) : Number(v ?? 0);
}

async function rows<T = Record<string, unknown>>(tx: Tx, sql: string, ...params: unknown[]): Promise<T[]> {
  return tx.$queryRawUnsafe<T[]>(sql, ...params);
}

async function scalar(tx: Tx, sql: string, ...params: unknown[]): Promise<number> {
  const r = await rows<{ n: unknown }>(tx, sql, ...params);
  return num(r[0]?.n);
}

const pass = (detail: string): Verdict => ({ status: "PASS", detail });
const warn = (detail: string): Verdict => ({ status: "WARN", detail });
const fail = (detail: string): Verdict => ({ status: "FAIL", detail });
const skip = (detail: string): Verdict => ({ status: "SKIP", detail });
/**
 * Sello de `post.M32.backfill` y `post.M33.f2Backfill` (C-P0-3 de CF6a): verificados en el `--post` del push único del
 * 16-nov (147 PASS); comparan contra el instante del deploy y con prod viva darían FAIL falso.
 */
export const BACKFILL_SEAL = "verificado en el push del 16-nov; compara contra el instante del deploy";

/** Varios sub-chequeos en una fila: el primero que no da PASS manda; si todos pasan, se suman los detalles. */
async function allOf(...steps: (() => Promise<Verdict>)[]): Promise<Verdict> {
  const details: string[] = [];
  for (const step of steps) {
    const v = await step();
    if (v.status !== "PASS") return v;
    details.push(v.detail);
  }
  return pass(details.join(" · "));
}

function list(xs: readonly string[], max = 12): string {
  if (xs.length === 0) return "—";
  return xs.length <= max ? xs.join(", ") : `${xs.slice(0, max).join(", ")} … (+${xs.length - max})`;
}

/** Primera línea del error de Postgres, sin la query (Prisma la repite con parámetros). */
function errLine(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  const db = /(?:Code: `\w+`\. )?Message: `([^`]+)`/.exec(m);
  return (db?.[1] ?? m).split("\n").map((s) => s.trim()).filter(Boolean).slice(-1)[0]?.slice(0, 200) ?? "error";
}

class Collector {
  readonly rows: CheckRow[] = [];
  constructor(private tx: Tx) {}
  /** Un chequeo = un SAVEPOINT: si la consulta tira, la fila queda en FAIL y la tx sigue viva. */
  async check(id: string, group: string, title: string, fn: () => Promise<Verdict>): Promise<void> {
    await this.tx.$executeRawUnsafe(`SAVEPOINT inf_s_check`);
    try {
      const v = await fn();
      await this.tx.$executeRawUnsafe(`RELEASE SAVEPOINT inf_s_check`);
      this.rows.push({ id, group, title, ...v });
    } catch (e) {
      await this.tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT inf_s_check`);
      this.rows.push({ id, group, title, status: "FAIL", detail: `la consulta falló: ${errLine(e)}` });
    }
  }
  add(id: string, group: string, title: string, v: Verdict): void {
    this.rows.push({ id, group, title, ...v });
  }
}

/** Tablas de `public` que existen, de la lista. */
async function existingTables(tx: Tx, names: readonly string[]): Promise<string[]> {
  const r = await rows<{ n: string }>(
    tx,
    `SELECT n FROM unnest($1::text[]) AS n WHERE to_regclass('public.' || quote_ident(n)) IS NOT NULL ORDER BY n`,
    names
  );
  return r.map((x) => x.n);
}
async function existingTypes(tx: Tx, names: readonly string[]): Promise<string[]> {
  const r = await rows<{ n: string }>(
    tx,
    `SELECT t.typname AS n FROM pg_type t JOIN pg_namespace s ON s.oid = t.typnamespace
      WHERE s.nspname = 'public' AND t.typname = ANY($1::text[]) ORDER BY 1`,
    names
  );
  return r.map((x) => x.n);
}
/** «Tabla.columna» existentes de la lista. */
async function existingColumns(tx: Tx, pairs: readonly string[]): Promise<string[]> {
  const r = await rows<{ n: string }>(
    tx,
    `SELECT table_name || '.' || column_name AS n FROM information_schema.columns
      WHERE table_schema = 'public' AND (table_name || '.' || column_name) = ANY($1::text[]) ORDER BY 1`,
    pairs
  );
  return r.map((x) => x.n);
}
async function existingProcs(tx: Tx, names: readonly string[]): Promise<string[]> {
  const r = await rows<{ n: string }>(
    tx,
    `SELECT DISTINCT p.proname AS n FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace
      WHERE s.nspname = 'public' AND p.proname = ANY($1::text[]) ORDER BY 1`,
    names
  );
  return r.map((x) => x.n);
}
async function md5Of(tx: Tx, proname: string): Promise<string[]> {
  const r = await rows<{ m: string }>(
    tx,
    `SELECT md5(p.prosrc) AS m FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace
      WHERE s.nspname = 'public' AND p.proname = $1`,
    proname
  );
  return r.map((x) => x.m);
}

/** Nada de esto existe todavía (precheck de «objetos inexistentes»). */
async function absent(
  tx: Tx,
  o: { tables?: readonly string[]; types?: readonly string[]; columns?: readonly string[]; procs?: readonly string[] }
): Promise<Verdict> {
  const found = [
    ...(o.tables ? await existingTables(tx, o.tables) : []).map((t) => `tabla ${t}`),
    ...(o.types ? await existingTypes(tx, o.types) : []).map((t) => `enum ${t}`),
    ...(o.columns ? await existingColumns(tx, o.columns) : []).map((c) => `columna ${c}`),
    ...(o.procs ? await existingProcs(tx, o.procs) : []).map((p) => `función ${p}`),
  ];
  const total = (o.tables?.length ?? 0) + (o.types?.length ?? 0) + (o.columns?.length ?? 0) + (o.procs?.length ?? 0);
  return found.length === 0
    ? pass(`ninguno de los ${total} objetos existe todavía`)
    : fail(`ya existen (alguien los creó a mano o la migración quedó a medias): ${list(found)}`);
}

type PresentObjects = {
  tables?: readonly string[];
  types?: readonly string[];
  columns?: readonly string[];
  procs?: readonly string[];
  /** Índices de `public` por nombre (CF6a Paso 0: M35 y M33b no crean tablas, columnas ni funciones que mirar). */
  indexes?: readonly string[];
};

/** Todo esto existe (postcheck, y el `pre.<key>.present` de las ya aplicadas). */
async function present(tx: Tx, o: PresentObjects): Promise<Verdict> {
  const missing: string[] = [];
  if (o.tables) {
    const f = new Set(await existingTables(tx, o.tables));
    missing.push(...o.tables.filter((t) => !f.has(t)).map((t) => `tabla ${t}`));
  }
  if (o.types) {
    const f = new Set(await existingTypes(tx, o.types));
    missing.push(...o.types.filter((t) => !f.has(t)).map((t) => `enum ${t}`));
  }
  if (o.columns) {
    const f = new Set(await existingColumns(tx, o.columns));
    missing.push(...o.columns.filter((c) => !f.has(c)).map((c) => `columna ${c}`));
  }
  if (o.procs) {
    const f = new Set(await existingProcs(tx, o.procs));
    missing.push(...o.procs.filter((p) => !f.has(p)).map((p) => `función ${p}`));
  }
  if (o.indexes) {
    const r = await rows<{ n: string }>(
      tx,
      `SELECT relname AS n FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'i' AND relname = ANY($1::text[])`,
      [...o.indexes]
    );
    const f = new Set(r.map((x) => x.n));
    missing.push(...o.indexes.filter((i) => !f.has(i)).map((i) => `índice ${i}`));
  }
  const total =
    (o.tables?.length ?? 0) + (o.types?.length ?? 0) + (o.columns?.length ?? 0) + (o.procs?.length ?? 0) + (o.indexes?.length ?? 0);
  return missing.length === 0 ? pass(`los ${total} objetos existen`) : fail(`faltan: ${list(missing)}`);
}

/** RLS ENABLE + FORCE y el set EXACTO de policies (nombre:cmd) de cada tabla. */
async function rlsAndPolicies(tx: Tx, expected: Record<string, readonly string[]>): Promise<Verdict> {
  const tables = Object.keys(expected);
  const rls = await rows<{ relname: string; e: boolean; f: boolean }>(
    tx,
    `SELECT c.relname, c.relrowsecurity AS e, c.relforcerowsecurity AS f FROM pg_class c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname = ANY($1::text[])`,
    tables
  );
  const pol = await rows<{ tablename: string; p: string }>(
    tx,
    `SELECT tablename, policyname || ':' || cmd AS p FROM pg_policies WHERE schemaname = 'public' AND tablename = ANY($1::text[])`,
    tables
  );
  const problems: string[] = [];
  for (const t of tables) {
    const r = rls.find((x) => x.relname === t);
    if (!r) {
      problems.push(`${t}: no existe`);
      continue;
    }
    if (!r.e || !r.f) problems.push(`${t}: RLS ${r.e ? "" : "sin ENABLE "}${r.f ? "" : "sin FORCE"}`.trim());
    const got = pol.filter((x) => x.tablename === t).map((x) => x.p).sort();
    const want = [...expected[t]].sort();
    if (got.join("|") !== want.join("|")) problems.push(`${t}: policies [${got.join(", ") || "ninguna"}] ≠ [${want.join(", ") || "ninguna"}]`);
  }
  const nPol = tables.reduce((a, t) => a + expected[t].length, 0);
  return problems.length === 0
    ? pass(`${tables.length} tablas con ENABLE + FORCE; ${nPol} policies exactas`)
    : fail(list(problems, 8));
}

/** Índices que existen Y son parciales (llevan WHERE): drift aceptado, `migrate dev` los propondría borrar. */
async function partialIndexes(tx: Tx, names: readonly string[]): Promise<Verdict> {
  const r = await rows<{ indexname: string; partial: boolean }>(
    tx,
    `SELECT indexname, indexdef ILIKE '% WHERE %' AS partial FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY($1::text[])`,
    names
  );
  const bad = names.filter((n) => !r.find((x) => x.indexname === n && x.partial));
  return bad.length === 0 ? pass(`${names.length} índices parciales presentes`) : fail(`faltan o no son parciales: ${list(bad)}`);
}

async function constraintsByName(tx: Tx, names: readonly string[], contype: "c" | "f"): Promise<Verdict> {
  const r = await rows<{ conname: string; v: boolean }>(
    tx,
    `SELECT conname, convalidated AS v FROM pg_constraint WHERE contype = $2 AND conname = ANY($1::text[])`,
    names,
    contype
  );
  const bad = names.filter((n) => !r.find((x) => x.conname === n && x.v));
  const what = contype === "c" ? "CHECK" : "FK";
  return bad.length === 0 ? pass(`${names.length} ${what} validados`) : fail(`${what} faltantes o sin validar: ${list(bad)}`);
}

/** Cantidad de CHECK validados sobre un set de tablas nuevas (los nombres los generó la migración). */
async function checkCount(tx: Tx, tables: readonly string[], expected: number): Promise<Verdict> {
  const n = await scalar(
    tx,
    `SELECT count(*) AS n FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
      WHERE c.contype = 'c' AND c.convalidated AND t.relnamespace = 'public'::regnamespace AND t.relname = ANY($1::text[])`,
    tables
  );
  return n === expected ? pass(`${n} CHECK validados`) : fail(`${n} CHECK validados (se esperaban ${expected})`);
}

async function triggers(tx: Tx, table: string, expected: readonly string[]): Promise<Verdict> {
  const r = await rows<{ tgname: string }>(
    tx,
    `SELECT tgname FROM pg_trigger WHERE tgrelid = to_regclass('public.' || quote_ident($1)) AND NOT tgisinternal AND tgenabled <> 'D' ORDER BY 1`,
    table
  );
  const got = r.map((x) => x.tgname).sort();
  const want = [...expected].sort();
  return got.join("|") === want.join("|")
    ? pass(`${table}: ${want.join(", ")}`)
    : fail(`${table}: triggers [${got.join(", ") || "ninguno"}] ≠ [${want.join(", ")}]`);
}

async function md5Check(tx: Tx, proname: keyof typeof EXPECTED_MD5): Promise<Verdict> {
  const got = await md5Of(tx, proname);
  if (got.length === 0) return fail(`${proname}() no existe`);
  if (got.length > 1) return fail(`${proname}() tiene ${got.length} sobrecargas`);
  return got[0] === EXPECTED_MD5[proname]
    ? pass(`md5 = ${got[0]}`)
    : fail(`md5 = ${got[0]} (se esperaba ${EXPECTED_MD5[proname]}): la función de prod no es la del repo`);
}

async function invokerWithSearchPath(tx: Tx, names: readonly string[]): Promise<Verdict> {
  const r = await rows<{ proname: string; prosecdef: boolean; cfg: string | null }>(
    tx,
    `SELECT p.proname, p.prosecdef, array_to_string(p.proconfig, ';') AS cfg FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY($1::text[])`,
    names
  );
  const bad = names.filter((n) => {
    const x = r.find((y) => y.proname === n);
    return !x || x.prosecdef || !(x.cfg ?? "").includes("search_path=pg_catalog, public");
  });
  return bad.length === 0 ? pass(`INVOKER con search_path fijo: ${names.join(", ")}`) : fail(`sin INVOKER o sin search_path fijo: ${list(bad)}`);
}

async function enumLabels(tx: Tx, typname: string): Promise<string[]> {
  const r = await rows<{ l: string }>(
    tx,
    `SELECT e.enumlabel AS l FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
      WHERE t.typnamespace = 'public'::regnamespace AND t.typname = $1 ORDER BY e.enumsortorder`,
    typname
  );
  return r.map((x) => x.l);
}

async function roleExists(tx: Tx, name: string): Promise<boolean> {
  return (await scalar(tx, `SELECT count(*) AS n FROM pg_roles WHERE rolname = $1`, name)) > 0;
}

// ─── objetos por migración ──────────────────────────────────────────────────

const M12_COLUMNS = [
  "Tenant.moduleGrants",
  "Tenant.moduleRevokes",
  "Tenant.bookingCapCount",
  "Tenant.bookingCapIntervalMin",
  "Booking.copagoPaymentMethod",
  "Booking.copagoCollectedById",
] as const;
const M12_CHECKS = [
  "Tenant_moduleOverrides_check",
  "Tenant_bookingCap_check",
  "Practitioner_bookingCap_check",
  "Booking_copago_method_check",
  "Booking_copago_collector_check",
] as const;

const M14_TABLES = ["PatientDocument", "DiagnosisCode", "TenantDiagnosis", "DiagnosisFavorite"] as const;
const M14_TYPES = ["DiagnosisSystem", "PatientDocumentKind", "PatientDocumentRevokeReason"] as const;
const M14_COLUMNS = [
  "ClinicalNote.bodyDoc",
  "ClinicalNote.diagnoses",
  "ClinicalNote.authorLicense",
  "ClinicalNote.importSource",
  "ClinicalNoteRevision.bodyDoc",
  "ClinicalNoteRevision.diagnoses",
  "Practitioner.honorific",
  "Practitioner.signatureStorageKey",
  "Practitioner.signatureUpdatedAt",
  "Tenant.logoStorageKey",
  "Tenant.logoUpdatedAt",
] as const;
const M14_CHECKS = [
  "ClinicalNote_authorLicense_check", "ClinicalNote_bodyDoc_check", "ClinicalNote_diagnoses_check", "ClinicalNote_importSource_check",
  "DiagnosisCode_code_check", "DiagnosisCode_language_check", "DiagnosisCode_release_check", "DiagnosisCode_retired_check",
  "DiagnosisCode_searchText_check", "DiagnosisCode_title_check", "DiagnosisCode_uri_check", "DiagnosisFavorite_target_check",
  "PatientDocument_digests_check", "PatientDocument_idempotencyKey_check", "PatientDocument_noteRevision_check",
  "PatientDocument_pdf_check", "PatientDocument_revoke_check", "PatientDocument_snapshotVersion_check",
  "PatientDocument_snapshot_check", "PatientDocument_title_check", "Practitioner_honorific_check",
  "Practitioner_signature_check", "TenantDiagnosis_code_check", "TenantDiagnosis_searchText_check",
  "TenantDiagnosis_title_check", "Tenant_logo_check",
] as const;

const M18_TABLES = ["OnlineCharge", "MpAccount", "MpCredential", "BookingPaymentPolicy"] as const;
const M18_TYPES = [
  "BookingPaymentMode", "BookingChargeKind", "MpAccountKind", "MpAccountStatus", "OnlineChargeOrigin", "OnlineChargeKind", "OnlineChargeStatus",
] as const;
const M18_PARTIAL = [
  "MpAccount_tenant_practitioner_live_key", "MpAccount_tenant_clinic_live_key", "MpCredential_purgeAfter_idx",
  "OnlineCharge_bookingId_turnero_key", "OnlineCharge_bookingId_live_link_key", "OnlineCharge_tenantId_approvedAt_paid_idx",
] as const;
const M18_FKS = [
  "MpAccount_practitioner_tenant_fkey", "MpCredential_account_tenant_fkey", "OnlineCharge_account_tenant_fkey",
  "OnlineCharge_practitioner_tenant_fkey", "OnlineCharge_patient_tenant_fkey", "OnlineCharge_booking_tenant_patient_fkey",
] as const;

const M17_TYPES = ["DisplayNameMode", "DisplayTheme", "DisplayMediaKind", "DisplayMediaLayout", "DisplayMediaDuringCall"] as const;
const M17_PARTIAL = ["ReceptionDisplay_pairingCodeHash_key", "ReceptionDisplay_tenant_name_live_key"] as const;

const M15_TABLES = ["WhatsAppAccount", "WhatsAppCredential", "WhatsAppTemplate", "WhatsAppMessage", "WhatsAppInbound"] as const;
const M15_TYPES = [
  "WhatsAppAccountStatus", "WhatsAppSetupStep", "WhatsAppTemplateKey", "WhatsAppTemplateStatus", "WhatsAppMessageKind",
  "WhatsAppMessageTrigger", "WhatsAppMessageStatus", "WhatsAppInboundKind", "WhatsAppConsentStatus", "WhatsAppConsentSource",
] as const;
const M15_COLUMNS = [
  "Patient.waConsent", "Patient.waConsentAt", "Patient.waConsentSource", "Patient.waConsentByUserId", "Patient.waConsentVersion",
  "Patient.waPhoneE164", "Booking.patientConfirmedAt", "Booking.patientCancelRequestedAt", "Booking.patientReplyFor",
] as const;
const M15_PARTIAL = [
  "WhatsAppAccount_tenant_live_key", "WhatsAppAccount_phone_live_key", "WhatsAppAccount_waba_live_key",
  "WhatsAppMessage_due_idx", "Patient_tenantId_waPhoneE164_idx",
] as const;

const M16_TYPES = ["SaasCollectionMethod", "SaasAdjustmentKind"] as const;
// M19 (PV · tickets): RUNBOOK «M19 en prod».
const M19_TYPES = ["SupportTicketSource"] as const;
const M19_COLUMNS = ["SupportThread.source", "SupportThread.platformTakenAt", "SupportThread.platformTakenById"] as const;
const M16_COLUMNS = [
  ...[
    "collectionMethod", "billableFrom", "cancelAtPeriodEnd", "cancelEffectiveOn", "cancelRequestedAt", "cancelRequestedById",
    "pendingPlan", "pendingPlanEffectiveOn", "pendingPlanDisableIds", "pendingPlanRequestedById", "pendingPlanRequestedAt",
    "customPricePlan", "mpPendingPreapprovalId", "mpPendingInitPoint", "mpPendingPayerEmail", "mpPendingCreatedAt",
    "mpRetiredPreapprovalId", "mpPreapprovalNextAt", "mpPreapprovalSyncedAt",
  ].map((c) => `SaasSubscription.${c}`),
  ...["baseAmountCents", "adjustmentsCents", "mpCheckoutExpectedCents", "mpCheckoutCreatedAt"].map((c) => `SaasCharge.${c}`),
  ...["mpPreapprovalId", "splitFromId", "mpPayload"].map((c) => `SaasPayment.${c}`),
];
// M20 (CF · reglas de agenda): RUNBOOK «M20 en prod». Sin tablas, sin índices, sin tocar Booking.
const M20_COLUMNS = [
  "Tenant.agendaSlotStepMin",
  "Tenant.publicSlotStepMin",
  "Tenant.publicMinLeadMinutes",
  "Practitioner.allowParallelServices",
  "Practitioner.agendaSlotStepMin",
  "Practitioner.publicSlotStepMin",
] as const;
const M20_CHECKS = [
  "Tenant_agendaSlotStepMin_check",
  "Tenant_publicSlotStepMin_check",
  "Tenant_publicMinLeadMinutes_check",
  "Practitioner_agendaSlotStepMin_check",
  "Practitioner_publicSlotStepMin_check",
] as const;
// M21 (CF2 · profesional y caja, §29.4): RUNBOOK «M21 en prod». 7 columnas en Practitioner, 2 tablas, 12 CHECK, 1 único
// parcial + 2 parciales en Booking (tabla caliente: CREATE INDEX en la tx toma SHARE, frena las escrituras mientras
// dura), 1 trigger y RLS (PushSubscription SERVICE_ONLY).
const M21_TABLES = ["PushSubscription", "PractitionerRevenueShare"] as const;
const M21_COLUMNS = [
  "Practitioner.publicMinLeadMinutes",
  "Practitioner.contactWhatsapp",
  "Practitioner.showContactInLeadWindow",
  "Practitioner.contactConsentAt",
  "Practitioner.contactConsentVersion",
  "Practitioner.notifyBookingEmail",
  "Practitioner.notifyBookingPush",
] as const;
/** «tipo NULLABLE default» esperado de cada columna (information_schema), como el SQL del Anexo D. */
const M21_COLUMN_SHAPE: Record<(typeof M21_COLUMNS)[number], string> = {
  "Practitioner.publicMinLeadMinutes": "integer YES -",
  "Practitioner.contactWhatsapp": "text YES -",
  "Practitioner.showContactInLeadWindow": "boolean NO false",
  "Practitioner.contactConsentAt": "timestamp without time zone YES -",
  "Practitioner.contactConsentVersion": "text YES -",
  "Practitioner.notifyBookingEmail": "boolean NO false",
  "Practitioner.notifyBookingPush": "boolean NO false",
};
const M21_CHECKS = [
  "Practitioner_publicMinLeadMinutes_check",
  "Practitioner_contactWhatsapp_check",
  "Practitioner_contactConsentVersion_check",
  "Practitioner_leadContact_check",
  "PushSubscription_endpoint_check",
  "PushSubscription_keys_check",
  "PushSubscription_label_check",
  "PushSubscription_failureCount_check",
  "PractitionerRevenueShare_bps_check",
  "PractitionerRevenueShare_sources_check",
  "PractitionerRevenueShare_not_self_check",
  "PractitionerRevenueShare_period_check",
] as const;
const M21_FKS = [
  "PushSubscription_userId_fkey",
  "PractitionerRevenueShare_tenantId_fkey",
  "PractitionerRevenueShare_giver_tenant_fkey",
  "PractitionerRevenueShare_receiver_tenant_fkey",
] as const;
const M21_BOOKING_INDEXES = ["Booking_tenantId_copagoPaidAt_idx", "Booking_tenantId_insurerPaidAt_idx"] as const;
const M21_PARTIAL = ["PractitionerRevenueShare_giver_open_key", ...M21_BOOKING_INDEXES] as const;
const M21_INDEXES = [
  ...M21_PARTIAL,
  "PractitionerRevenueShare_tenantId_giver_from_idx",
  "PractitionerRevenueShare_tenantId_receiver_idx",
  "PushSubscription_endpoint_key",
  "PushSubscription_userId_idx",
] as const;

// M22 (CF3 · precio por profesional y sede digital, §30.3): RUNBOOK «M22 en prod». 6 columnas, 3 CHECK; sin tablas,
// sin índices, sin tocar Booking (solo catálogo: ADD COLUMN NULL o con DEFAULT constante).
const M22_COLUMNS = [
  "PractitionerService.priceCents",
  "Practitioner.showPublicPrice",
  "Practitioner.showContactForInsured",
  "Tenant.siteEnabled",
  "Tenant.siteEnabledAt",
  "Tenant.siteTagline",
] as const;
const M22_COLUMN_SHAPE: Record<(typeof M22_COLUMNS)[number], string> = {
  "PractitionerService.priceCents": "integer YES -",
  "Practitioner.showPublicPrice": "boolean NO true",
  "Practitioner.showContactForInsured": "boolean NO false",
  "Tenant.siteEnabled": "boolean NO false",
  "Tenant.siteEnabledAt": "timestamp without time zone YES -",
  "Tenant.siteTagline": "text YES -",
};
const M22_CHECKS = ["PractitionerService_priceCents_check", "Practitioner_insuredContact_check", "Tenant_siteTagline_check"] as const;
/**
 * Slugs que CF3 (SD-R, `lib/onboarding-logic.ts`) pasa a reservar: rutas de primer nivel de `app/` y archivos de
 * metadata de Next. La sede digital vive en `/<slug>`, así que un consultorio (o un alias viejo de TenantSlugAlias) con
 * uno de estos dejaría de andar: la ruta fija de Next gana y su sede/turnero nunca se ve. FAIL, no WARN: hay que
 * renombrarlo (Plataforma → consultorio → slug, que deja el viejo como alias… que también cae acá) ANTES del deploy.
 * Literal y no importado de onboarding-logic: este script corre con tsx sin alias, y la lista es la de ESTA salida.
 */
export const M22_NEW_RESERVED_SLUGS = [
  "caja", "cobros", "planes", "sala", "pagar", "profesionales", "consultorios", "privacidad", "terminos", "contacto",
  "mantenimiento", "plataforma-mfa", "icons", "apple-icon", "opengraph-image", "icon", "favicon", "manifest", "robots",
  "sitemap", "offline",
  // CF3b (BR-H): `public/sede/` (fotos del encabezado de la sede) crea el segmento `/sede`.
  "sede",
] as const;
/**
 * GA (WEB-0 A, plan «GA» §5.2; SEO-0, §5.7): slugs que se reservan para las páginas públicas del sitio de la marca
 * (`/funcionalidades`, `/precios`, `/seguridad`, `/para/<tipo>`, `/ayuda`) y para las del SEO (`/blog`, `/comparar`,
 * `/kinesiologia`, `/turnos`…). Mismo riesgo que M22, pero ANTES: el portal (`/portal/c/<slug>`),
 * la PWA, el logo de la sede y los avisos push ya descartan un slug de `RESERVED_SLUGS`, así que un consultorio (o un
 * alias viejo de TenantSlugAlias) con uno de estos se queda sin sede, portal y PWA desde el deploy del código de WEB-0 A,
 * no desde el de las páginas. FAIL: hay que renombrarlo (Plataforma → consultorio → slug) antes de ese push. No depende de
 * ninguna migración: corre siempre en el `--pre`. Literal, como la de M22 (tsx sin alias, y es la lista de ESTA salida);
 * `tests/unit/ga-web0a-precheck.test.ts` exige que siga dentro de `RESERVED_SLUGS` y fuera de la de M22.
 */
export const WEB_NEW_RESERVED_SLUGS = [
  "funcionalidades", "precios", "seguridad", "ayuda", "para", "condiciones",
  // SEO-0 (plan «GA» §5.7): los slugs de primer nivel del SEO, reservados antes de que existan sus páginas. Mismo riesgo
  // y mismo FAIL: «kinesiologia», «turnos» u «osteopatia» son nombres plausibles de un consultorio dado de alta antes.
  "alternativas", "comparar", "blog", "guias", "recursos", "novedades", "demo",
  "clientes", "casos", "kinesiologia", "osteopatia", "turnos", "turnero", "soporte",
] as const;

/**
 * Consultorios y alias cuyo slug está en `slugs` (comparación sin mayúsculas: el router normaliza a minúsculas). Lo
 * comparten `pre.M22.reservedSlugs` y `pre.WEB.reservedSlugs`: misma consulta, cada uno con su lista literal.
 */
async function tenantSlugsInUse(tx: Tx, slugs: readonly string[]): Promise<{ src: string; slug: string; tenantId: string }[]> {
  return rows<{ src: string; slug: string; tenantId: string }>(
    tx,
    `SELECT 'Tenant' AS src, slug, id AS "tenantId" FROM "Tenant" WHERE lower(slug) = ANY($1::text[])
     UNION ALL
     SELECT 'TenantSlugAlias' AS src, slug, "tenantId" FROM "TenantSlugAlias" WHERE lower(slug) = ANY($1::text[])
     ORDER BY 1, 2`,
    [...slugs]
  );
}

/**
 * Un consultorio en plan Consultorio con datos de salas (`pre.WEB.dormantRooms`, GA WEB-0 ZF, hallazgo M1). Solo ids,
 * slug y números: sin PHI.
 */
export type WebDormantRoomsRow = {
  tenantId: string;
  slug: string;
  /** Salas activas (`Room.active`; las archivadas no vuelven a usarse solas). */
  rooms: number;
  /** Franjas con sala que siguen vigentes (`validUntil` NULL o ≥ hoy AR). */
  schedules: number;
  /** Turnos futuros con sala que no están cancelados (los archivados son CANCELLED por CHECK de M34). */
  bookings: number;
  /** Bloqueos de sala vivos (`deletedAt` NULL) que todavía no terminaron. */
  blocks: number;
  /** `salas` en `Tenant.moduleGrants`: Plataforma ya se lo había dado, sus salas ya andaban antes del deploy. */
  granted: boolean;
  /** `salas` en `Tenant.moduleRevokes`: Plataforma se lo sacó, sus salas siguen dormidas después del deploy. */
  revoked: boolean;
};

/**
 * GA WEB-0E baja el módulo `salas` de Clínica a Consultorio (`CONSULTORIO_UP` de `lib/tenant-modules.ts`). Un consultorio
 * que HOY está en Consultorio y tiene salas cargadas de cuando fue Clínica/Libre las tiene «dormidas» (PL-D7: el motor no
 * las ve). Con el deploy se despiertan: el motor vuelve a estampar la sala de la franja en los turnos nuevos y a validar
 * la capacidad y los bloqueos de sala, y las franjas que se guardaron mientras dormían NO se chequearon contra choques de
 * sala (`savePractitionerWeek` conserva la sala dormida sin validarla). Lo que se cuenta es lo que hace ruido el día
 * después: salas activas, franjas vigentes, turnos futuros y bloqueos que no terminaron. Las excepciones de un día llevan
 * la sala adentro del JSON `ranges` y no se cuentan (si hay una, también hay franjas o salas, que sí se cuentan).
 * Los timestamps de Prisma son UTC sin zona: se comparan contra `now()` en UTC; las fechas de franja, contra hoy AR.
 */
export async function webDormantRooms(tx: Tx): Promise<WebDormantRoomsRow[]> {
  const r = await rows<Record<string, unknown>>(
    tx,
    `SELECT * FROM (
       SELECT t.id AS "tenantId", t.slug,
              'salas' = ANY(t."moduleGrants") AS granted,
              'salas' = ANY(t."moduleRevokes") AS revoked,
              (SELECT count(*) FROM "Room" r WHERE r."tenantId" = t.id AND r.active) AS rooms,
              (SELECT count(*) FROM "PractitionerSchedule" s
                WHERE s."tenantId" = t.id AND s."roomId" IS NOT NULL
                  AND (s."validUntil" IS NULL OR s."validUntil" >= (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date)) AS schedules,
              (SELECT count(*) FROM "Booking" b
                WHERE b."tenantId" = t.id AND b."roomId" IS NOT NULL AND b.status <> 'CANCELLED'
                  AND b."scheduledFor" > (now() AT TIME ZONE 'UTC')) AS bookings,
              (SELECT count(*) FROM "TimeBlock" k
                WHERE k."tenantId" = t.id AND k."roomId" IS NOT NULL AND k."deletedAt" IS NULL
                  AND k."endsAt" > (now() AT TIME ZONE 'UTC')) AS blocks
         FROM "Tenant" t
        WHERE t."saasPlan" = 'CONSULTORIO'
     ) x
     WHERE rooms + schedules + bookings + blocks > 0
     ORDER BY slug`
  );
  return r.map((x) => ({
    tenantId: String(x.tenantId),
    slug: String(x.slug),
    rooms: num(x.rooms),
    schedules: num(x.schedules),
    bookings: num(x.bookings),
    blocks: num(x.blocks),
    granted: x.granted === true,
    revoked: x.revoked === true,
  }));
}

/**
 * Veredicto de `pre.WEB.dormantRooms` (puro: lo fija `tests/unit/ga-web0a-precheck.test.ts`). Informativo, NUNCA FAIL: no
 * frena el push, es para que Martin decida antes si le avisa al consultorio o le saca el módulo `salas` desde Plataforma
 * (un revoke de `salas` las deja dormidas también después del deploy). WARN solo si alguno DESPIERTA (ni grant ni revoke
 * de `salas`); los que ya tenían el grant (andaban) o el revoke (siguen dormidas) se listan aparte y dan PASS.
 */
export function webDormantRoomsVerdict(r: readonly WebDormantRoomsRow[]): Pick<CheckRow, "status" | "detail"> {
  const counts = (x: WebDormantRoomsRow) =>
    `salas activas ${x.rooms}, franjas con sala ${x.schedules}, turnos futuros con sala ${x.bookings}, bloqueos de sala ${x.blocks}`;
  const wake = r.filter((x) => !x.granted && !x.revoked);
  const rest = r.filter((x) => x.granted || x.revoked);
  const restDetail = rest.length
    ? `no cambian con el deploy: ${list(
        rest.map((x) => `«${x.slug}» → ${x.tenantId} (${counts(x)}; \`salas\` en ${x.granted ? "moduleGrants: ya andaban" : "moduleRevokes: siguen dormidas"})`),
        20
      )}`
    : "";
  if (wake.length === 0) {
    return pass(rest.length ? `ninguno despierta · ${restDetail}` : "ningún consultorio en plan Consultorio tiene salas activas ni franjas, turnos futuros o bloqueos con sala");
  }
  return warn(
    `${wake.length} en plan Consultorio con salas dormidas que despiertan con el deploy (vuelven a estamparse en los turnos ` +
      `nuevos y a chequear capacidad; las franjas guardadas mientras dormían no se chequearon contra choques de sala): ` +
      `${list(wake.map((x) => `«${x.slug}» → ${x.tenantId} (${counts(x)})`), 20)} → avisale al consultorio o deshabilitale «Salas» a ` +
      `mano desde Plataforma antes del push` +
      (restDetail ? ` · ${restDetail}` : "")
  );
}

/** `pre.WEB.dormantRooms` (informativo; si la consulta tira, WARN con el motivo: no frena el push). */
export async function webDormantRoomsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  await tx.$executeRawUnsafe(`SAVEPOINT web_dormant_rooms`);
  try {
    const r = await webDormantRooms(tx);
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT web_dormant_rooms`);
    return webDormantRoomsVerdict(r);
  } catch (e) {
    await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT web_dormant_rooms`);
    return warn(`no se pudo contar (informativo, no frena): ${errLine(e)}`);
  }
}

// M23 (CF3b · co-titular y matrícula de la persona, 05-nov): RUNBOOK «M23 en prod». 5 columnas, 4 CHECK, 1 función con
// su trigger; sin tablas, sin índices, sin tocar Booking (ADD COLUMN NULL o con DEFAULT constante: solo catálogo).
const M23_COLUMNS = [
  "Membership.grantCoOwner",
  "UserProfile.licenseKind",
  "UserProfile.licenseNumber",
  "UserProfile.licenseJurisdiction",
  "UserProfile.licenseUpdatedAt",
] as const;
const M23_COLUMN_SHAPE: Record<(typeof M23_COLUMNS)[number], string> = {
  "Membership.grantCoOwner": "boolean NO false",
  "UserProfile.licenseKind": "text YES -",
  "UserProfile.licenseNumber": "text YES -",
  "UserProfile.licenseJurisdiction": "text YES -",
  "UserProfile.licenseUpdatedAt": "timestamp without time zone YES -",
};
const M23_CHECKS = [
  "Membership_coOwner_role_check",
  "UserProfile_licenseNumber_check",
  "UserProfile_licenseJurisdiction_check",
  "UserProfile_license_check",
] as const;
const M23_PROCS = ["user_profile_license_stamp"] as const;
const M23_TRIGGER = "UserProfile_license_stamp";

// M24 (CF3b · foto de la persona, 05-nov): RUNBOOK «M24 en prod». 3 columnas, 2 CHECK; sin tablas, sin índices, sin
// trigger, sin tocar Booking (ADD COLUMN NULL o con DEFAULT constante: solo catálogo).
const M24_COLUMNS = ["UserProfile.photoStorageKey", "UserProfile.photoUpdatedAt", "Practitioner.showPhotoPublic"] as const;
const M24_COLUMN_SHAPE: Record<(typeof M24_COLUMNS)[number], string> = {
  "UserProfile.photoStorageKey": "text YES -",
  "UserProfile.photoUpdatedAt": "timestamp without time zone YES -",
  "Practitioner.showPhotoPublic": "boolean NO false",
};
/**
 * Definición EXACTA (`pg_get_constraintdef`, Docker local tras `migrate deploy`). No alcanza con el nombre: la forma de
 * la clave es lo que impide que una fila de UserProfile (sin RLS) apunte a la firma o al logo de un consultorio en el
 * mismo bucket y el turnero o la sede la publiquen como foto. Un CHECK homónimo más laxo (creado a mano) pasaría
 * `constraintsByName`.
 */
const M24_CHECK_DEFS = {
  UserProfile_photoStorageKey_check:
    `CHECK ((("photoStorageKey" IS NULL) OR ((char_length("photoStorageKey") <= 200) AND ` +
    `starts_with("photoStorageKey", (('users/'::text || id) || '/'::text)) AND ` +
    `("photoStorageKey" ~ '^users(/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$'::text))))`,
  UserProfile_photo_check: `CHECK ((("photoStorageKey" IS NULL) = ("photoUpdatedAt" IS NULL)))`,
} as const;
const M24_CHECKS = Object.keys(M24_CHECK_DEFS) as (keyof typeof M24_CHECK_DEFS)[];

// M25 (CF4 · versión de Service y avisos por persona, 09-nov): RUNBOOK «M25 en prod». 2 columnas, 1 CHECK; sin tablas,
// sin índices, sin trigger, sin tocar Booking. Service."updatedAt" NOT NULL DEFAULT CURRENT_TIMESTAMP es solo catálogo en
// PG ≥ 11 (now() es STABLE: «missing value», sin reescribir la tabla).
const M25_COLUMNS = ["Service.updatedAt", "UserPreferences.notificationPrefs"] as const;
const M25_COLUMN_SHAPE: Record<(typeof M25_COLUMNS)[number], string> = {
  "Service.updatedAt": "timestamp without time zone NO CURRENT_TIMESTAMP",
  "UserPreferences.notificationPrefs": "jsonb YES -",
};
/** Definición EXACTA (`pg_get_constraintdef`, Docker local tras `migrate deploy`): la misma forma que dashboardPrefs. */
const M25_CHECK_DEFS = {
  UserPreferences_notificationPrefs_object_check:
    `CHECK ((("notificationPrefs" IS NULL) OR (jsonb_typeof("notificationPrefs") = 'object'::text)))`,
} as const;
const M25_CHECKS = Object.keys(M25_CHECK_DEFS) as (keyof typeof M25_CHECK_DEFS)[];

// M26 (CF5 · imputación de cobros online, 10-nov): RUNBOOK «M26 en prod». 4 columnas en OnlineCharge, 1 CHECK nuevo + el
// de anulación reemplazado (+ 'slot_blocked'), 2 FK hacia Booking, 1 índice parcial, las 2 funciones de M18 con CREATE
// OR REPLACE y el trigger de la seña con `UPDATE OF status, "imputedBookingId"`. Sin tablas, sin reescribir nada.
const M26_COLUMNS = [
  "OnlineCharge.imputedBookingId",
  "OnlineCharge.imputedKind",
  "OnlineCharge.imputedAt",
  "OnlineCharge.imputedByUserId",
] as const;
/** «udt NULLABLE default» (information_schema; `udt_name` porque el enum sale USER-DEFINED en `data_type`). */
const M26_COLUMN_SHAPE: Record<(typeof M26_COLUMNS)[number], string> = {
  "OnlineCharge.imputedBookingId": "text YES -",
  "OnlineCharge.imputedKind": "OnlineChargeKind YES -",
  "OnlineCharge.imputedAt": "timestamp YES -",
  "OnlineCharge.imputedByUserId": "text YES -",
};
/** Definiciones EXACTAS (`pg_get_constraintdef`, Docker local tras `migrate deploy`). */
const M26_CHECK_DEFS = {
  OnlineCharge_imputation_check:
    `CHECK (COALESCE(((("imputedBookingId" IS NULL) AND ("imputedKind" IS NULL) AND ("imputedAt" IS NULL) AND ("imputedByUserId" IS NULL)) OR ` +
    `(("imputedBookingId" IS NOT NULL) AND ("imputedKind" = ANY (ARRAY['FULL'::"OnlineChargeKind", 'DEPOSIT'::"OnlineChargeKind"])) AND ` +
    `("imputedAt" IS NOT NULL) AND ("imputedByUserId" IS NOT NULL) AND (status = ANY (ARRAY['PAID'::"OnlineChargeStatus", 'REFUNDED'::"OnlineChargeStatus"])) AND ` +
    `("imputedBookingId" IS DISTINCT FROM "bookingId"))), false))`,
  OnlineCharge_cancel_check:
    `CHECK (COALESCE(((("cancelledAt" IS NULL) AND ("cancelledByUserId" IS NULL) AND ("cancelReason" IS NULL) AND (status <> 'CANCELLED'::"OnlineChargeStatus")) OR ` +
    `(("cancelledAt" IS NOT NULL) AND ("cancelReason" = ANY (ARRAY['manual'::text, 'collected'::text, 'preference_failed'::text, ` +
    `'account_disconnected'::text, 'booking_cancelled'::text, 'slot_blocked'::text])))), false))`,
} as const;
const M26_CHECKS = Object.keys(M26_CHECK_DEFS) as (keyof typeof M26_CHECK_DEFS)[];
const M26_FK_DEFS = {
  OnlineCharge_imputedBookingId_fkey: `FOREIGN KEY ("imputedBookingId") REFERENCES "Booking"(id) ON DELETE RESTRICT`,
  OnlineCharge_imputed_booking_tenant_patient_fkey:
    `FOREIGN KEY ("imputedBookingId", "tenantId", "patientId") REFERENCES "Booking"(id, "tenantId", "patientId") ON DELETE RESTRICT`,
} as const;
const M26_FKS = Object.keys(M26_FK_DEFS) as (keyof typeof M26_FK_DEFS)[];
const M26_INDEX = "OnlineCharge_imputedBookingId_idx";
const M26_INDEX_DEF = `CREATE INDEX "OnlineCharge_imputedBookingId_idx" ON public."OnlineCharge" USING btree ("imputedBookingId") WHERE ("imputedBookingId" IS NOT NULL)`;
const M26_TRIGGER_DEF =
  `CREATE TRIGGER "OnlineCharge_sync_booking" AFTER UPDATE OF status, "imputedBookingId" ON public."OnlineCharge" ` +
  `FOR EACH ROW EXECUTE FUNCTION online_charge_sync_booking()`;

// M27 (PP · portal del paciente, 11-nov): RUNBOOK «M27 en prod». 5 tablas (3 SERVICE_ONLY: PatientUserProfile,
// PatientUserAddress, PortalOtpChallenge; 2 por tenant: PatientExerciseShare, PortalLinkRequest), 3 columnas en Tenant,
// 7 en Patient y 2 en Booking (TIMESTAMP NULL sin DEFAULT: solo catálogo, la tabla caliente no se reescribe), 29 CHECK,
// 8 FK (2 compuestas a Patient(id, tenantId)), 3 únicos parciales + 1 índice parcial, 2 funciones con 5 triggers (el
// guard de los compartidos y pp_no_hard_delete() en 4 tablas: D-PP-20, sin borrado duro salvo cascadas).
// Definiciones EXACTAS (`pg_get_constraintdef` / `pg_get_indexdef`, Docker local tras `migrate deploy`, como M24..M26):
// son la barrera de PHI (perfil y domicilios SERVICE_ONLY) y de «nada se borra» (únicos de lo vivo); un objeto
// homónimo más laxo creado a mano pasaría un chequeo por nombre.
const M27_TABLES = ["PatientUserProfile", "PatientUserAddress", "PortalOtpChallenge", "PatientExerciseShare", "PortalLinkRequest"] as const;
const M27_SERVICE_ONLY = ["PatientUserProfile", "PatientUserAddress", "PortalOtpChallenge"] as const;
const M27_COLUMNS = [
  "Tenant.portalCancelMinMinutes",
  "Tenant.portalRescheduleMinMinutes",
  "Tenant.patientDayReminderHour",
  "Patient.selfCreatedAt",
  "Patient.addressLine",
  "Patient.addressUnit",
  "Patient.addressCity",
  "Patient.addressProvinceCode",
  "Patient.addressPostalCode",
  "Patient.addressUpdatedAt",
  "Booking.patientDayReminderSentAt",
  "Booking.patientReminder24hSentAt",
] as const;
/** «udt NULLABLE default» (todas NULL y sin DEFAULT: ninguna fila existente cambia ni se reescribe). */
const M27_COLUMN_SHAPE: Record<(typeof M27_COLUMNS)[number], string> = {
  "Tenant.portalCancelMinMinutes": "int4 YES -",
  "Tenant.portalRescheduleMinMinutes": "int4 YES -",
  "Tenant.patientDayReminderHour": "int2 YES -",
  "Patient.selfCreatedAt": "timestamp YES -",
  "Patient.addressLine": "text YES -",
  "Patient.addressUnit": "text YES -",
  "Patient.addressCity": "text YES -",
  "Patient.addressProvinceCode": "text YES -",
  "Patient.addressPostalCode": "text YES -",
  "Patient.addressUpdatedAt": "timestamp YES -",
  "Booking.patientDayReminderSentAt": "timestamp YES -",
  "Booking.patientReminder24hSentAt": "timestamp YES -",
};
/** Las 24 de Location_provinceCode_check (M11), como las imprime `pg_get_constraintdef`. */
const M27_PROVINCES = `ARRAY[${"CBKHUXWEPYLFMNQRAJDZSGVT".split("").map((p) => `'${p}'::text`).join(", ")}]`;
const M27_CHECK_DEFS = {
  PatientUserProfile_names_check:
    `CHECK (((("firstName" IS NULL) OR ((char_length("firstName") <= 80) AND (btrim("firstName") <> ''::text))) AND ` +
    `(("lastName" IS NULL) OR ((char_length("lastName") <= 80) AND (btrim("lastName") <> ''::text)))))`,
  PatientUserProfile_documentId_check:
    `CHECK ((("documentId" IS NULL) OR ("documentId" ~ '^[0-9A-Za-z][0-9A-Za-z. -]{2,18}[0-9A-Za-z]$'::text)))`,
  PatientUserProfile_dateOfBirth_check: `CHECK ((("dateOfBirth" IS NULL) OR ("dateOfBirth" >= '1900-01-01'::date)))`,
  PatientUserProfile_phone_check: `CHECK (((phone IS NULL) OR ((char_length(phone) >= 6) AND (char_length(phone) <= 30))))`,
  PatientUserProfile_billingName_check:
    `CHECK ((("billingName" IS NULL) OR ((char_length("billingName") <= 120) AND (btrim("billingName") <> ''::text))))`,
  PatientUserProfile_billingTaxId_check: `CHECK ((("billingTaxId" IS NULL) OR ("billingTaxId" ~ '^([0-9]{7,8}|[0-9]{11})$'::text)))`,
  PatientUserProfile_billingTaxCondition_check:
    `CHECK ((("billingTaxCondition" IS NULL) OR ("billingTaxCondition" = ANY (ARRAY['CONSUMIDOR_FINAL'::text, ` +
    `'MONOTRIBUTO'::text, 'RESPONSABLE_INSCRIPTO'::text, 'EXENTO'::text]))))`,
  PatientUserProfile_terms_check:
    `CHECK (COALESCE(((("termsVersion" IS NULL) AND ("termsAcceptedAt" IS NULL)) OR ` +
    `(("termsVersion" ~ '^[0-9A-Za-z._-]{1,32}$'::text) AND ("termsAcceptedAt" IS NOT NULL))), false))`,
  PatientUserAddress_label_check: `CHECK (((label IS NULL) OR ((char_length(label) <= 40) AND (btrim(label) <> ''::text))))`,
  PatientUserAddress_line_check: `CHECK (((char_length(line) <= 120) AND (char_length(btrim(line)) >= 3)))`,
  PatientUserAddress_unit_check: `CHECK (((unit IS NULL) OR ((char_length(unit) <= 40) AND (btrim(unit) <> ''::text))))`,
  PatientUserAddress_city_check: `CHECK (((char_length(city) <= 80) AND (char_length(btrim(city)) >= 2)))`,
  PatientUserAddress_provinceCode_check: `CHECK (("provinceCode" = ANY (${M27_PROVINCES})))`,
  PatientUserAddress_postalCode_check: `CHECK ((("postalCode" IS NULL) OR ("postalCode" ~ '^[A-Za-z0-9]{4,8}$'::text)))`,
  PatientUserAddress_notes_check: `CHECK (((notes IS NULL) OR ((char_length(notes) <= 200) AND (btrim(notes) <> ''::text))))`,
  PortalOtpChallenge_keys_check: `CHECK ((("emailKey" ~ '^[0-9a-f]{64}$'::text) AND ("ipKey" ~ '^[0-9a-f]{64}$'::text)))`,
  PortalOtpChallenge_attempts_check: `CHECK (((attempts >= 0) AND (attempts <= 10)))`,
  PortalOtpChallenge_expires_check: `CHECK ((("expiresAt" > "createdAt") AND ("expiresAt" <= ("createdAt" + '00:15:00'::interval))))`,
  PortalOtpChallenge_consumed_check: `CHECK ((("consumedAt" IS NULL) OR (issued AND ("consumedAt" >= "createdAt"))))`,
  PortalOtpChallenge_superseded_check: `CHECK ((("supersededAt" IS NULL) OR ("supersededAt" >= "createdAt")))`,
  PatientExerciseShare_prescription_check:
    `CHECK ((((sets IS NULL) OR ((sets >= 1) AND (sets <= 20))) AND ((reps IS NULL) OR ((reps >= 1) AND (reps <= 200))) AND ` +
    `(("durationSeconds" IS NULL) OR (("durationSeconds" >= 1) AND ("durationSeconds" <= 3600)))))`,
  PatientExerciseShare_text_check:
    `CHECK ((((frequency IS NULL) OR ((char_length(frequency) <= 80) AND (btrim(frequency) <> ''::text))) AND ` +
    `((instructions IS NULL) OR ((char_length(instructions) <= 1000) AND (btrim(instructions) <> ''::text)))))`,
  PatientExerciseShare_revoke_check:
    `CHECK (((("revokedAt" IS NULL) = ("revokedByUserId" IS NULL)) AND (("revokedAt" IS NULL) OR ("revokedAt" >= "sharedAt"))))`,
  PortalLinkRequest_status_check: `CHECK ((status = ANY (ARRAY['PENDING'::text, 'LINKED'::text, 'DISMISSED'::text])))`,
  PortalLinkRequest_decided_check:
    `CHECK (COALESCE((((status = 'PENDING'::text) AND ("decidedAt" IS NULL) AND ("decidedByUserId" IS NULL)) OR ` +
    `((status <> 'PENDING'::text) AND ("decidedAt" IS NOT NULL) AND ("decidedAt" >= "createdAt"))), false))`,
  Tenant_portalCancelMinMinutes_check:
    `CHECK ((("portalCancelMinMinutes" IS NULL) OR (("portalCancelMinMinutes" >= 0) AND ("portalCancelMinMinutes" <= 20160))))`,
  Tenant_portalRescheduleMinMinutes_check:
    `CHECK ((("portalRescheduleMinMinutes" IS NULL) OR (("portalRescheduleMinMinutes" >= 0) AND ("portalRescheduleMinMinutes" <= 20160))))`,
  Tenant_patientDayReminderHour_check:
    `CHECK ((("patientDayReminderHour" IS NULL) OR (("patientDayReminderHour" >= 6) AND ("patientDayReminderHour" <= 11))))`,
  Patient_address_check:
    `CHECK (COALESCE(((("addressLine" IS NULL) AND ("addressUnit" IS NULL) AND ("addressCity" IS NULL) AND ` +
    `("addressProvinceCode" IS NULL) AND ("addressPostalCode" IS NULL) AND ("addressUpdatedAt" IS NULL)) OR ` +
    `((char_length("addressLine") <= 120) AND (char_length(btrim("addressLine")) >= 3) AND (("addressUnit" IS NULL) OR ` +
    `((char_length("addressUnit") <= 40) AND (btrim("addressUnit") <> ''::text))) AND (char_length("addressCity") <= 80) AND ` +
    `(char_length(btrim("addressCity")) >= 2) AND ("addressProvinceCode" = ANY (${M27_PROVINCES})) AND ` +
    `(("addressPostalCode" IS NULL) OR ("addressPostalCode" ~ '^[A-Za-z0-9]{4,8}$'::text)) AND ("addressUpdatedAt" IS NOT NULL))), false))`,
} as const;
const M27_CHECKS = Object.keys(M27_CHECK_DEFS) as (keyof typeof M27_CHECK_DEFS)[];
const M27_FK_DEFS = {
  PatientUserProfile_userId_fkey: `FOREIGN KEY ("userId") REFERENCES "UserProfile"(id) ON UPDATE CASCADE ON DELETE CASCADE`,
  PatientUserAddress_userId_fkey: `FOREIGN KEY ("userId") REFERENCES "UserProfile"(id) ON UPDATE CASCADE ON DELETE CASCADE`,
  PatientExerciseShare_tenantId_fkey: `FOREIGN KEY ("tenantId") REFERENCES "Tenant"(id) ON UPDATE CASCADE ON DELETE CASCADE`,
  PatientExerciseShare_patient_tenant_fkey: `FOREIGN KEY ("patientId", "tenantId") REFERENCES "Patient"(id, "tenantId") ON DELETE CASCADE`,
  PatientExerciseShare_exerciseId_fkey: `FOREIGN KEY ("exerciseId") REFERENCES "Exercise"(id) ON UPDATE CASCADE ON DELETE RESTRICT`,
  PortalLinkRequest_tenantId_fkey: `FOREIGN KEY ("tenantId") REFERENCES "Tenant"(id) ON UPDATE CASCADE ON DELETE CASCADE`,
  PortalLinkRequest_patient_tenant_fkey: `FOREIGN KEY ("patientId", "tenantId") REFERENCES "Patient"(id, "tenantId") ON DELETE CASCADE`,
  PortalLinkRequest_userId_fkey: `FOREIGN KEY ("userId") REFERENCES "UserProfile"(id) ON UPDATE CASCADE ON DELETE CASCADE`,
} as const;
const M27_FKS = Object.keys(M27_FK_DEFS) as (keyof typeof M27_FK_DEFS)[];
/** Los 4 parciales (drift aceptado) con su definición exacta; los 3 primeros son ÚNICOS. */
const M27_PARTIAL_DEFS = {
  PatientUserAddress_primary_key:
    `CREATE UNIQUE INDEX "PatientUserAddress_primary_key" ON public."PatientUserAddress" USING btree ("userId") WHERE ("isPrimary" AND ("archivedAt" IS NULL))`,
  PatientExerciseShare_live_key:
    `CREATE UNIQUE INDEX "PatientExerciseShare_live_key" ON public."PatientExerciseShare" USING btree ("tenantId", "patientId", "exerciseId") WHERE ("revokedAt" IS NULL)`,
  PortalLinkRequest_pending_key:
    `CREATE UNIQUE INDEX "PortalLinkRequest_pending_key" ON public."PortalLinkRequest" USING btree ("tenantId", "patientId", "userId") WHERE (status = 'PENDING'::text)`,
  PortalOtpChallenge_emailKey_live_idx:
    `CREATE INDEX "PortalOtpChallenge_emailKey_live_idx" ON public."PortalOtpChallenge" USING btree ("emailKey", "createdAt" DESC) WHERE (("consumedAt" IS NULL) AND ("supersededAt" IS NULL))`,
} as const;
const M27_PARTIALS = Object.keys(M27_PARTIAL_DEFS) as (keyof typeof M27_PARTIAL_DEFS)[];
const M27_UNIQUE_PARTIALS = ["PatientUserAddress_primary_key", "PatientExerciseShare_live_key", "PortalLinkRequest_pending_key"] as const;
/** Todos los índices de las 5 tablas (PK + los de Prisma + los parciales), con `indisvalid`. */
const M27_INDEXES = [
  "PatientUserProfile_pkey",
  "PatientUserAddress_pkey",
  "PatientUserAddress_userId_idx",
  "PortalOtpChallenge_pkey",
  "PortalOtpChallenge_emailKey_createdAt_idx",
  "PortalOtpChallenge_ipKey_createdAt_idx",
  "PatientExerciseShare_pkey",
  "PatientExerciseShare_tenantId_patientId_idx",
  "PatientExerciseShare_exerciseId_idx",
  "PortalLinkRequest_pkey",
  "PortalLinkRequest_tenantId_status_idx",
  "PortalLinkRequest_userId_idx",
  ...M27_PARTIALS,
] as const;
const M27_PROCS = ["patient_exercise_share_guard", "pp_no_hard_delete"] as const;
/** D-PP-20: tablas con el trigger BEFORE DELETE de pp_no_hard_delete() (PortalOtpChallenge NO: es operativa y se purga). */
const M27_NO_DELETE_TABLES = ["PatientUserProfile", "PatientUserAddress", "PatientExerciseShare", "PortalLinkRequest"] as const;
const m27NoDeleteTriggerDef = (t: string) =>
  `CREATE TRIGGER "${t}_no_hard_delete" BEFORE DELETE ON public."${t}" FOR EACH ROW EXECUTE FUNCTION pp_no_hard_delete()`;
const M27_TRIGGER = "PatientExerciseShare_guard";
const M27_TRIGGER_DEF =
  `CREATE TRIGGER "PatientExerciseShare_guard" BEFORE INSERT OR UPDATE ON public."PatientExerciseShare" ` +
  `FOR EACH ROW EXECUTE FUNCTION patient_exercise_share_guard()`;

// M28 (PP · cobro por plan, 11-nov): RUNBOOK «M28 en prod». 3 columnas (BookingPaymentPolicy.planPaymentMode con DEFAULT
// constante —solo catálogo—, TreatmentProgram.paymentMode, OnlineCharge.programId), la tabla OnlineChargeAllocation (RLS
// por tenant), 5 CHECK, 10 FK (6 compuestas), 2 parciales en OnlineCharge, 4 funciones nuevas + las 2 de OnlineCharge
// reemplazadas, 3 triggers en la asignación. Definiciones EXACTAS (`pg_get_*def`, Docker local tras `migrate deploy`,
// como M24..M27): son las que impiden asignar plata de un plan a un turno de otro consultorio o paciente, cobrar dos
// veces un plan y contar dos veces lo cobrado de un turno.
const M28_TABLE = "OnlineChargeAllocation";
const M28_COLUMNS = ["BookingPaymentPolicy.planPaymentMode", "TreatmentProgram.paymentMode", "OnlineCharge.programId"] as const;
/** «udt NULLABLE default» (information_schema). */
const M28_COLUMN_SHAPE: Record<(typeof M28_COLUMNS)[number], string> = {
  "BookingPaymentPolicy.planPaymentMode": "text NO 'PER_BOOKING'::text",
  "TreatmentProgram.paymentMode": "text YES -",
  "OnlineCharge.programId": "text YES -",
};
/** Las 12 columnas de la tabla nueva, en orden. */
const M28_ALLOC_COLUMN_SHAPE: Record<string, string> = {
  id: "text NO -",
  tenantId: "text NO -",
  chargeId: "text NO -",
  programId: "text NO -",
  patientId: "text NO -",
  bookingId: "text NO -",
  cents: "int4 NO -",
  createdByUserId: "text YES -",
  createdAt: "timestamp NO CURRENT_TIMESTAMP",
  reversedAt: "timestamp YES -",
  reversedByUserId: "text YES -",
  reverseReason: "text YES -",
};
/**
 * La forma de la asignación que exige `post.M28.columns`: la de M28 y, con M38 aplicada (enmienda P0-3), `chargeId` nullable
 * y `depositId` (segunda fuente): 13 columnas. Lista acumulada como `bookingTriggersExpected`: la constante de M28 no se edita.
 */
export function m28AllocColumnShape(m38Applied: boolean): Record<string, string> {
  return m38Applied ? { ...M28_ALLOC_COLUMN_SHAPE, chargeId: "text YES -", depositId: "text YES -" } : M28_ALLOC_COLUMN_SHAPE;
}
const M28_MODES = `ARRAY['PER_BOOKING'::text, 'TOTAL'::text, 'BOTH'::text]`;
const M28_CHECK_DEFS = {
  BookingPaymentPolicy_planPaymentMode_check: `CHECK (("planPaymentMode" = ANY (${M28_MODES})))`,
  TreatmentProgram_paymentMode_check: `CHECK ((("paymentMode" IS NULL) OR ("paymentMode" = ANY (${M28_MODES}))))`,
  OnlineCharge_program_shape_check:
    `CHECK ((("programId" IS NULL) OR ((origin = 'LINK'::"OnlineChargeOrigin") AND (kind = 'FREE'::"OnlineChargeKind") AND ` +
    `("bookingId" IS NULL) AND ("imputedBookingId" IS NULL))))`,
  OnlineChargeAllocation_cents_check: `CHECK (((cents >= 1) AND (cents <= 100000000)))`,
  OnlineChargeAllocation_reverse_check:
    `CHECK (COALESCE(((("reversedAt" IS NULL) AND ("reversedByUserId" IS NULL) AND ("reverseReason" IS NULL)) OR ` +
    `(("reversedAt" IS NOT NULL) AND ("reverseReason" = ANY (ARRAY['refunded'::text, 'released'::text])))), false))`,
} as const;
const M28_CHECKS = Object.keys(M28_CHECK_DEFS) as (keyof typeof M28_CHECK_DEFS)[];
const M28_FK_DEFS = {
  OnlineCharge_programId_fkey: `FOREIGN KEY ("programId") REFERENCES "TreatmentProgram"(id) ON DELETE RESTRICT`,
  OnlineCharge_program_tenant_fkey: `FOREIGN KEY ("programId", "tenantId") REFERENCES "TreatmentProgram"(id, "tenantId") ON DELETE RESTRICT`,
  OnlineCharge_program_patient_fkey: `FOREIGN KEY ("programId", "patientId") REFERENCES "TreatmentProgram"(id, "patientId") ON DELETE RESTRICT`,
  OnlineChargeAllocation_tenantId_fkey: `FOREIGN KEY ("tenantId") REFERENCES "Tenant"(id) ON DELETE RESTRICT`,
  OnlineChargeAllocation_chargeId_fkey: `FOREIGN KEY ("chargeId") REFERENCES "OnlineCharge"(id) ON DELETE RESTRICT`,
  OnlineChargeAllocation_programId_fkey: `FOREIGN KEY ("programId") REFERENCES "TreatmentProgram"(id) ON DELETE RESTRICT`,
  OnlineChargeAllocation_program_tenant_fkey:
    `FOREIGN KEY ("programId", "tenantId") REFERENCES "TreatmentProgram"(id, "tenantId") ON DELETE RESTRICT`,
  OnlineChargeAllocation_program_patient_fkey:
    `FOREIGN KEY ("programId", "patientId") REFERENCES "TreatmentProgram"(id, "patientId") ON DELETE RESTRICT`,
  OnlineChargeAllocation_bookingId_fkey: `FOREIGN KEY ("bookingId") REFERENCES "Booking"(id) ON DELETE RESTRICT`,
  OnlineChargeAllocation_booking_tenant_patient_fkey:
    `FOREIGN KEY ("bookingId", "tenantId", "patientId") REFERENCES "Booking"(id, "tenantId", "patientId") ON DELETE RESTRICT`,
} as const;
const M28_FKS = Object.keys(M28_FK_DEFS) as (keyof typeof M28_FK_DEFS)[];
/** Los 2 parciales (drift aceptado) con su definición exacta; el segundo es ÚNICO (un link vivo por plan). */
const M28_PARTIAL_DEFS = {
  OnlineCharge_programId_idx:
    `CREATE INDEX "OnlineCharge_programId_idx" ON public."OnlineCharge" USING btree ("programId") WHERE ("programId" IS NOT NULL)`,
  OnlineCharge_programId_live_link_key:
    `CREATE UNIQUE INDEX "OnlineCharge_programId_live_link_key" ON public."OnlineCharge" USING btree ("programId") ` +
    `WHERE (("programId" IS NOT NULL) AND (status = ANY (ARRAY['ACTIVE'::"OnlineChargeStatus", 'AUTHORIZED'::"OnlineChargeStatus"])))`,
} as const;
const M28_PARTIALS = Object.keys(M28_PARTIAL_DEFS) as (keyof typeof M28_PARTIAL_DEFS)[];
/** Todos los índices de M28 (PK + los de Prisma de la tabla nueva + los 2 parciales), con `indisvalid`. */
const M28_INDEXES = [
  "OnlineChargeAllocation_pkey",
  "OnlineChargeAllocation_tenantId_createdAt_idx",
  "OnlineChargeAllocation_chargeId_idx",
  "OnlineChargeAllocation_programId_idx",
  "OnlineChargeAllocation_bookingId_idx",
  ...M28_PARTIALS,
] as const;
/** Las 4 funciones que M28 CREA (las 2 de OnlineCharge ya existen y se reemplazan). */
const M28_NEW_PROCS = [
  "booking_online_deposit_total",
  "booking_resync_online_deposit",
  "online_charge_allocation_guard",
  "online_charge_allocation_sync_booking",
] as const;
const M28_PROCS = [...M28_NEW_PROCS, "online_charge_guard", "online_charge_sync_booking"] as const;
const M28_TRIGGER_DEFS = {
  OnlineChargeAllocation_guard:
    `CREATE TRIGGER "OnlineChargeAllocation_guard" BEFORE INSERT OR DELETE OR UPDATE ON public."OnlineChargeAllocation" ` +
    `FOR EACH ROW EXECUTE FUNCTION online_charge_allocation_guard()`,
  OnlineChargeAllocation_no_truncate:
    `CREATE TRIGGER "OnlineChargeAllocation_no_truncate" BEFORE TRUNCATE ON public."OnlineChargeAllocation" ` +
    `FOR EACH STATEMENT EXECUTE FUNCTION online_charge_allocation_guard()`,
  OnlineChargeAllocation_sync_booking:
    `CREATE TRIGGER "OnlineChargeAllocation_sync_booking" AFTER INSERT OR UPDATE OF "reversedAt" ON public."OnlineChargeAllocation" ` +
    `FOR EACH ROW EXECUTE FUNCTION online_charge_allocation_sync_booking()`,
} as const;
const M28_TRIGGERS = Object.keys(M28_TRIGGER_DEFS) as (keyof typeof M28_TRIGGER_DEFS)[];
/**
 * «Lo cobrado de antemano» que CADA turno tiene que tener: booking_online_deposit_total() (M28). Un turno distinto = drift:
 * el primer recálculo lo «arreglaría» en silencio moviendo updatedAt. Devuelve ids opacos (sin PHI), a lo sumo 20. Las
 * fórmulas de antes de M28 (la de M18 y la de M26, que usaba el `pre.M28.depositDrift`) se podaron en CF6a Paso 0.
 */
const DEPOSIT_DRIFT_M28 =
  `SELECT b."id" FROM "Booking" b WHERE b."onlineDepositCents" IS DISTINCT FROM booking_online_deposit_total(b."tenantId", b."id") ` +
  `ORDER BY 1 LIMIT 20`;

/**
 * Veredicto del drift de `Booking.onlineDepositCents` (`post.M28.depositDrift` y `post.M33.depositDrift`). Exportado para
 * que el test lo corra en una tx con un drift forzado y ROLLBACK (B-4).
 */
export async function depositDriftCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const r = await rows<{ id: string }>(tx, DEPOSIT_DRIFT_M28);
  if (r.length > 0) {
    return fail(`${r.length}${r.length === 20 ? "+" : ""} turnos con onlineDepositCents ≠ booking_online_deposit_total: ${list(r.map((x) => x.id), 10)}`);
  }
  return pass("0 turnos con drift");
}

// M30 (BC1 · importar pacientes, 12-nov): RUNBOOK «M30 en prod». 2 tablas de staging con RLS de tenant
// (PatientImportBatch, PatientImportRow), 8 columnas en Patient (DEFAULT constante → solo catálogo), 12 CHECK, 4 FK (3
// compuestas por consultorio), el único NORMALIZADO del DNI (índice de expresión + parcial) y 4 parciales más, los 2
// únicos de email/teléfono BORRADOS (decisión 3 de Martin, la única parte no aditiva), 3 funciones y 2 triggers (el de
// Booking escribe Patient y AuditEvent). Definiciones EXACTAS (`pg_get_*def`, Docker local tras `migrate deploy`, como
// M24..M28): el único normalizado es la barrera contra el duplicado de C-IMP1 y el trigger toca la tabla caliente.
const M30_TABLES = ["PatientImportBatch", "PatientImportRow"] as const;
const M30_COLUMNS = [
  "Patient.sex",
  "Patient.otherPhones",
  "Patient.otherEmails",
  "Patient.importBatchId",
  "Patient.externalSource",
  "Patient.externalId",
  "Patient.autoAssignOnFirstBooking",
  "Patient.archivedReason",
] as const;
/** «udt NULLABLE default» (information_schema). Los 3 con DEFAULT constante: solo catálogo (atthasmissing). */
const M30_COLUMN_SHAPE: Record<(typeof M30_COLUMNS)[number], string> = {
  "Patient.sex": "text YES -",
  "Patient.otherPhones": "_text NO '{}'::text[]",
  "Patient.otherEmails": "_text NO '{}'::text[]",
  "Patient.importBatchId": "text YES -",
  "Patient.externalSource": "text YES -",
  "Patient.externalId": "text YES -",
  "Patient.autoAssignOnFirstBooking": "bool NO false",
  "Patient.archivedReason": "text YES -",
};
/** Las columnas de las 2 tablas nuevas, en orden (timestamp siempre con precisión 3). */
const M30_TABLE_COLUMN_SHAPE: Record<(typeof M30_TABLES)[number], Record<string, string>> = {
  PatientImportBatch: {
    id: "text NO -",
    tenantId: "text NO -",
    status: "text NO 'DRAFT'::text",
    source: "text NO -",
    fileKind: "text NO -",
    fileName: "text YES -",
    fileSha256: "text NO -",
    rowCount: "int4 NO -",
    mapping: "jsonb NO '{}'::jsonb",
    insurerMap: "jsonb NO '{}'::jsonb",
    counts: "jsonb NO '{}'::jsonb",
    assignPractitionerId: "text YES -",
    version: "int4 NO 0",
    createdById: "text NO -",
    createdAt: "timestamp NO CURRENT_TIMESTAMP",
    updatedAt: "timestamp NO -",
    committedAt: "timestamp YES -",
    committedById: "text YES -",
    undoUntil: "timestamp YES -",
    undoneAt: "timestamp YES -",
    undoneById: "text YES -",
    purgeAfter: "timestamp NO -",
    purgedAt: "timestamp YES -",
  },
  PatientImportRow: {
    id: "text NO -",
    tenantId: "text NO -",
    batchId: "text NO -",
    rowNumber: "int4 NO -",
    unitKey: "text NO -",
    externalId: "text YES -",
    source: "jsonb YES -",
    data: "jsonb YES -",
    kind: "text NO -",
    conflict: "text YES -",
    matchPatientId: "text YES -",
    plannedPatientId: "text NO -",
    decision: "text YES -",
    decidedById: "text YES -",
    decidedAt: "timestamp YES -",
    fillFields: "_text NO '{}'::text[]",
    warnings: "_text NO '{}'::text[]",
    keptReasons: "_text NO '{}'::text[]",
    status: "text NO 'PENDING'::text",
    resultPatientId: "text YES -",
    appliedAt: "timestamp YES -",
  },
};
/**
 * La forma de las 2 tablas de M30 que exige `post.M30.columns`: la de M30 y, con M40 aplicada (CF6d), `PatientImportRow.note`
 * (22 columnas). Lista acumulada, molde `m28AllocColumnShape`: la constante de M30 no se edita (`pre.M40.targets` exige las 21
 * de M30 ANTES del deploy).
 */
export function m30TableColumnShape(m40Applied: boolean): Record<(typeof M30_TABLES)[number], Record<string, string>> {
  if (!m40Applied) return M30_TABLE_COLUMN_SHAPE;
  return { ...M30_TABLE_COLUMN_SHAPE, PatientImportRow: { ...M30_TABLE_COLUMN_SHAPE.PatientImportRow, note: "text YES -" } };
}
const M30_CHECK_DEFS = {
  Patient_sex_check: `CHECK ((sex = ANY (ARRAY['FEMALE'::text, 'MALE'::text, 'X'::text, 'UNDISCLOSED'::text])))`,
  Patient_other_contacts_check: `CHECK (((cardinality("otherPhones") <= 5) AND (cardinality("otherEmails") <= 5)))`,
  Patient_external_check:
    `CHECK (((("externalSource" IS NULL) = ("externalId" IS NULL)) AND (("externalSource" IS NULL) OR ` +
    `("externalSource" = ANY (ARRAY['drapp'::text, 'csv'::text])))))`,
  Patient_autoassign_check:
    `CHECK (((NOT "autoAssignOnFirstBooking") OR (("importBatchId" IS NOT NULL) AND ("assignedPractitionerId" IS NULL))))`,
  Patient_archivedReason_check:
    `CHECK ((("archivedReason" IS NULL) OR (("archivedAt" IS NOT NULL) AND ("archivedReason" = 'import_undo'::text))))`,
  PatientImportBatch_status_check:
    `CHECK ((status = ANY (ARRAY['DRAFT'::text, 'COMMITTING'::text, 'COMMITTED'::text, 'UNDOING'::text, 'UNDONE'::text, 'DISCARDED'::text])))`,
  PatientImportBatch_source_check: `CHECK ((source = ANY (ARRAY['drapp'::text, 'generic'::text])))`,
  PatientImportBatch_fileKind_check: `CHECK (("fileKind" = ANY (ARRAY['csv'::text, 'xlsx'::text])))`,
  PatientImportBatch_rowCount_check: `CHECK ((("rowCount" >= 1) AND ("rowCount" <= 10000)))`,
  PatientImportRow_kind_check:
    `CHECK ((kind = ANY (ARRAY['NEW'::text, 'MERGED'::text, 'FILL'::text, 'SAME'::text, 'REACTIVATE'::text, 'CONFLICT'::text, 'ERROR'::text])))`,
  PatientImportRow_decision_check:
    `CHECK ((decision = ANY (ARRAY['KEEP'::text, 'NO_DNI'::text, 'DISCARD'::text, 'SAME_PERSON'::text, 'REACTIVATE'::text, ` +
    `'CREATE'::text, 'SPLIT'::text])))`,
  PatientImportRow_status_check:
    `CHECK ((status = ANY (ARRAY['PENDING'::text, 'NEEDS_REVIEW'::text, 'APPLIED'::text, 'SKIPPED'::text, 'UNDONE'::text, 'KEPT'::text])))`,
} as const;
const M30_CHECKS = Object.keys(M30_CHECK_DEFS) as (keyof typeof M30_CHECK_DEFS)[];
const M30_FK_DEFS = {
  Patient_importBatch_fkey:
    `FOREIGN KEY ("importBatchId", "tenantId") REFERENCES "PatientImportBatch"(id, "tenantId") ON DELETE RESTRICT`,
  PatientImportBatch_tenantId_fkey: `FOREIGN KEY ("tenantId") REFERENCES "Tenant"(id) ON UPDATE CASCADE ON DELETE CASCADE`,
  PatientImportBatch_assign_fkey:
    `FOREIGN KEY ("assignPractitionerId", "tenantId") REFERENCES "Practitioner"(id, "tenantId") ON DELETE RESTRICT`,
  PatientImportRow_batch_fkey: `FOREIGN KEY ("batchId", "tenantId") REFERENCES "PatientImportBatch"(id, "tenantId") ON DELETE CASCADE`,
} as const;
const M30_FKS = Object.keys(M30_FK_DEFS) as (keyof typeof M30_FK_DEFS)[];
/** El de expresión + los 4 parciales (drift aceptado) con su definición exacta; 3 son ÚNICOS. */
const M30_PARTIAL_DEFS = {
  Patient_tenantId_documentIdNorm_key:
    `CREATE UNIQUE INDEX "Patient_tenantId_documentIdNorm_key" ON public."Patient" USING btree ("tenantId", patient_dni_norm("documentId")) ` +
    `WHERE ("archivedAt" IS NULL)`,
  Patient_tenantId_external_key:
    `CREATE UNIQUE INDEX "Patient_tenantId_external_key" ON public."Patient" USING btree ("tenantId", "externalSource", "externalId") ` +
    `WHERE ("externalId" IS NOT NULL)`,
  Patient_tenantId_importBatchId_idx:
    `CREATE INDEX "Patient_tenantId_importBatchId_idx" ON public."Patient" USING btree ("tenantId", "importBatchId") WHERE ("importBatchId" IS NOT NULL)`,
  Patient_tenantId_missingDni_idx:
    `CREATE INDEX "Patient_tenantId_missingDni_idx" ON public."Patient" USING btree ("tenantId") WHERE (("documentId" IS NULL) AND ("archivedAt" IS NULL))`,
  PatientImportBatch_open_key:
    `CREATE UNIQUE INDEX "PatientImportBatch_open_key" ON public."PatientImportBatch" USING btree ("tenantId") ` +
    `WHERE (status = ANY (ARRAY['DRAFT'::text, 'COMMITTING'::text, 'UNDOING'::text]))`,
} as const;
const M30_PARTIALS = Object.keys(M30_PARTIAL_DEFS) as (keyof typeof M30_PARTIAL_DEFS)[];
const M30_UNIQUE_PARTIALS = ["Patient_tenantId_documentIdNorm_key", "Patient_tenantId_external_key", "PatientImportBatch_open_key"] as const;
/** Los índices nuevos sobre Patient: los parciales + los 2 comunes de email/teléfono. */
const M30_PATIENT_INDEXES = [
  "Patient_tenantId_documentIdNorm_key",
  "Patient_tenantId_external_key",
  "Patient_tenantId_importBatchId_idx",
  "Patient_tenantId_missingDni_idx",
  "Patient_tenantId_email_idx",
  "Patient_tenantId_phone_idx",
] as const;
/** Todos los índices de M30 (PK + los de las 2 tablas + los de Patient), con `indisvalid`. */
const M30_INDEXES = [
  "PatientImportBatch_pkey",
  "PatientImportBatch_id_tenantId_key",
  "PatientImportBatch_open_key",
  "PatientImportRow_pkey",
  "PatientImportRow_batch_row_key",
  "PatientImportRow_batch_status_idx",
  ...M30_PATIENT_INDEXES,
] as const;
/** Decisión 3 de Martin (10-nov): los 2 únicos que M30 BORRA (el DROP va sin IF EXISTS: tienen que estar antes). */
const M30_DROPPED_KEYS = ["Patient_tenantId_email_key", "Patient_tenantId_phone_key"] as const;
const M30_PROCS = ["patient_dni_norm", "patient_import_guard", "booking_import_autoassign"] as const;
const M30_TRIGGER_DEFS = {
  Patient_import_guard:
    `CREATE TRIGGER "Patient_import_guard" BEFORE UPDATE OF "assignedPractitionerId", "archivedAt" ON public."Patient" ` +
    `FOR EACH ROW EXECUTE FUNCTION patient_import_guard()`,
  Booking_import_autoassign:
    `CREATE TRIGGER "Booking_import_autoassign" AFTER INSERT OR UPDATE OF "patientId" ON public."Booking" FOR EACH ROW ` +
    `WHEN ((new."patientId" IS NOT NULL)) EXECUTE FUNCTION booking_import_autoassign()`,
} as const;
const M30_TRIGGERS = Object.keys(M30_TRIGGER_DEFS) as (keyof typeof M30_TRIGGER_DEFS)[];
// M31 (F1 · ejercicios con imágenes 4:5 y link público, 13-nov): RUNBOOK «M31 en prod». 1 tabla con RLS de tenant
// (ExerciseImage), 3 columnas en Exercise ("updatedAt" con DEFAULT CURRENT_TIMESTAMP → solo catálogo) y 4 en
// PatientExerciseShare, 9 CHECK, 2 FK (1 compuesta por consultorio), el único DIFERIBLE de posición (drift aceptado) y
// los únicos Exercise(id, tenantId) —destino de la FK compuesta— y PatientExerciseShare(publicCode). Definiciones EXACTAS
// (`pg_get_*def`, Docker local tras `migrate deploy`, como M24..M30): la FK compuesta y el CHECK de la clave de Storage
// son la barrera entre consultorios con BYPASSRLS, y el código del link es lo único que separa un compartido de internet.
const M31_TABLE = "ExerciseImage";
const M31_COLUMNS = [
  "Exercise.updatedAt",
  "Exercise.defaultWeightGrams",
  "Exercise.defaultRestSeconds",
  "PatientExerciseShare.weightGrams",
  "PatientExerciseShare.restSeconds",
  "PatientExerciseShare.publicCode",
  "PatientExerciseShare.publicCodeIssuedAt",
] as const;
/** «udt NULLABLE default» (information_schema). "updatedAt" con DEFAULT estable: solo catálogo (atthasmissing). */
const M31_COLUMN_SHAPE: Record<(typeof M31_COLUMNS)[number], string> = {
  "Exercise.updatedAt": "timestamp NO CURRENT_TIMESTAMP",
  "Exercise.defaultWeightGrams": "int4 YES -",
  "Exercise.defaultRestSeconds": "int4 YES -",
  "PatientExerciseShare.weightGrams": "int4 YES -",
  "PatientExerciseShare.restSeconds": "int4 YES -",
  "PatientExerciseShare.publicCode": "text YES -",
  "PatientExerciseShare.publicCodeIssuedAt": "timestamp YES -",
};
/** Las columnas de ExerciseImage (timestamp siempre con precisión 3). */
const M31_TABLE_COLUMN_SHAPE: Record<string, string> = {
  id: "text NO -",
  tenantId: "text NO -",
  exerciseId: "text NO -",
  position: "int4 NO -",
  storageKey: "text NO -",
  mime: "text NO -",
  width: "int4 NO -",
  height: "int4 NO -",
  sizeBytes: "int4 NO -",
  caption: "text YES -",
  createdByUserId: "text NO -",
  createdAt: "timestamp NO CURRENT_TIMESTAMP",
  updatedAt: "timestamp NO -",
};
const M31_CHECK_DEFS = {
  Exercise_f1_defaults_check:
    `CHECK (((("defaultWeightGrams" IS NULL) OR (("defaultWeightGrams" >= 1) AND ("defaultWeightGrams" <= 300000))) AND ` +
    `(("defaultRestSeconds" IS NULL) OR (("defaultRestSeconds" >= 1) AND ("defaultRestSeconds" <= 900)))))`,
  ExerciseImage_position_check: `CHECK ((("position" >= 0) AND ("position" <= 9)))`,
  ExerciseImage_mime_check: `CHECK ((mime = ANY (ARRAY['image/jpeg'::text, 'image/png'::text])))`,
  ExerciseImage_dims_check: `CHECK ((((width >= 320) AND (width <= 4096)) AND ((height >= 320) AND (height <= 4096))))`,
  ExerciseImage_size_check: `CHECK ((("sizeBytes" >= 1) AND ("sizeBytes" <= 2097152)))`,
  ExerciseImage_caption_check: `CHECK (((caption IS NULL) OR ((char_length(caption) <= 140) AND (btrim(caption) <> ''::text))))`,
  ExerciseImage_storageKey_check:
    `CHECK ((starts_with("storageKey", (((('tenants/'::text || "tenantId") || '/exercises/'::text) || "exerciseId") || '/'::text)) ` +
    `AND (char_length("storageKey") <= 200) AND (POSITION(('..'::text) IN ("storageKey")) = 0)))`,
  PatientExerciseShare_f1_prescription_check:
    `CHECK (((("weightGrams" IS NULL) OR (("weightGrams" >= 1) AND ("weightGrams" <= 300000))) AND ` +
    `(("restSeconds" IS NULL) OR (("restSeconds" >= 1) AND ("restSeconds" <= 900)))))`,
  PatientExerciseShare_public_code_check:
    `CHECK (((("publicCode" IS NULL) = ("publicCodeIssuedAt" IS NULL)) AND (("publicCode" IS NULL) OR ` +
    `("publicCode" ~ '^[1-9A-HJ-NP-Za-km-z]{12}$'::text))))`,
} as const;
const M31_CHECKS = Object.keys(M31_CHECK_DEFS) as (keyof typeof M31_CHECK_DEFS)[];
const M31_FK_DEFS = {
  ExerciseImage_tenantId_fkey: `FOREIGN KEY ("tenantId") REFERENCES "Tenant"(id) ON UPDATE CASCADE ON DELETE CASCADE`,
  ExerciseImage_exercise_tenant_fkey: `FOREIGN KEY ("exerciseId", "tenantId") REFERENCES "Exercise"(id, "tenantId") ON DELETE CASCADE`,
} as const;
const M31_FKS = Object.keys(M31_FK_DEFS) as (keyof typeof M31_FK_DEFS)[];
/** Los índices de M31 con su definición exacta; todos menos el de búsqueda son ÚNICOS. */
const M31_INDEX_DEFS = {
  ExerciseImage_pkey: `CREATE UNIQUE INDEX "ExerciseImage_pkey" ON public."ExerciseImage" USING btree (id)`,
  ExerciseImage_exercise_position_key:
    `CREATE UNIQUE INDEX "ExerciseImage_exercise_position_key" ON public."ExerciseImage" USING btree ("exerciseId", "position")`,
  ExerciseImage_exerciseId_tenantId_idx:
    `CREATE INDEX "ExerciseImage_exerciseId_tenantId_idx" ON public."ExerciseImage" USING btree ("exerciseId", "tenantId")`,
  Exercise_id_tenantId_key: `CREATE UNIQUE INDEX "Exercise_id_tenantId_key" ON public."Exercise" USING btree (id, "tenantId")`,
  PatientExerciseShare_publicCode_key:
    `CREATE UNIQUE INDEX "PatientExerciseShare_publicCode_key" ON public."PatientExerciseShare" USING btree ("publicCode")`,
} as const;
const M31_INDEXES = Object.keys(M31_INDEX_DEFS) as (keyof typeof M31_INDEX_DEFS)[];
const M31_UNIQUE_INDEXES = [
  "ExerciseImage_pkey",
  "ExerciseImage_exercise_position_key",
  "Exercise_id_tenantId_key",
  "PatientExerciseShare_publicCode_key",
] as const;
/** El único de posición es una CONSTRAINT diferible (drift aceptado): el reorden permuta posiciones en una tx. */
const M31_DEFERRABLE = "ExerciseImage_exercise_position_key";
const M31_DEFERRABLE_DEF = `UNIQUE ("exerciseId", "position") DEFERRABLE INITIALLY DEFERRED`;

// M32 (BC2 · HC por registro, 14-nov; ADR-046): RUNBOOK «M32 en prod». 2 tablas con RLS de tenant (ClinicalAccessGrant,
// PatientClinicalSummary), 7 columnas (PatientFile.authorPractitionerId + 6 de Session), 9 CHECK (3 sobre tablas que ya
// existen, entre ellos el de F1 EJ-MIG-H1), 14 FK (las compuestas por consultorio son la barrera con BYPASSRLS), 6 únicos
// PARCIALES / parciales comunes (drift aceptado), 2 funciones INVOKER con search_path fijo y 3 triggers. Definiciones
// EXACTAS (`pg_get_*def`, Docker local tras `migrate deploy` del 13-nov, como M24..M31). Los backfills (G1..G4) se
// verificaron fila por fila en `post.M32.backfill` (SKIP con sello desde CF6a) con los MISMOS filtros que el SQL (`M32_SQL`).
const M32_TABLES = ["ClinicalAccessGrant", "PatientClinicalSummary"] as const;
const M32_COLUMNS = [
  "PatientFile.authorPractitionerId",
  "Session.clinicalAuthorPractitionerId",
  "Session.clinicalAuthorUserId",
  "Session.clinicalAuthoredAt",
  "Session.clinicalConfirmedAt",
  "Session.clinicalConfirmedByUserId",
  "Session.clinicalConfirmedByPractitionerId",
] as const;
/** «udt NULLABLE default» (information_schema): las 7 nacen NULL, sin DEFAULT (ni reescritura ni valor de catálogo). */
const M32_COLUMN_SHAPE: Record<(typeof M32_COLUMNS)[number], string> = {
  "PatientFile.authorPractitionerId": "text YES -",
  "Session.clinicalAuthorPractitionerId": "text YES -",
  "Session.clinicalAuthorUserId": "text YES -",
  "Session.clinicalAuthoredAt": "timestamp YES -",
  "Session.clinicalConfirmedAt": "timestamp YES -",
  "Session.clinicalConfirmedByUserId": "text YES -",
  "Session.clinicalConfirmedByPractitionerId": "text YES -",
};
/** Las columnas de las 2 tablas nuevas (timestamp siempre con precisión 3). */
const M32_TABLE_COLUMN_SHAPE: Record<(typeof M32_TABLES)[number], Record<string, string>> = {
  ClinicalAccessGrant: {
    id: "text NO -",
    tenantId: "text NO -",
    patientId: "text NO -",
    scope: "text NO -",
    authorPractitionerId: "text NO -",
    granteePractitionerId: "text NO -",
    noteId: "text YES -",
    fileId: "text YES -",
    programId: "text YES -",
    source: "text NO -",
    createdByUserId: "text YES -",
    createdAt: "timestamp NO CURRENT_TIMESTAMP",
    revokedAt: "timestamp YES -",
    revokedByUserId: "text YES -",
    revokeReason: "text YES -",
  },
  PatientClinicalSummary: {
    id: "text NO -",
    tenantId: "text NO -",
    patientId: "text NO -",
    authorPractitionerId: "text NO -",
    notes: "text YES -",
    diagnosisTitle: "text YES -",
    diagnosisNote: "text YES -",
    source: "text NO 'APP'::text",
    createdAt: "timestamp NO CURRENT_TIMESTAMP",
    updatedAt: "timestamp NO -",
  },
};
export const M32_CHECK_DEFS = {
  ClinicalAccessGrant_scope_check:
    "CHECK (\nCASE scope\n" +
    `    WHEN 'AUTHOR'::text THEN (("noteId" IS NULL) AND ("fileId" IS NULL) AND ("programId" IS NULL))\n` +
    `    WHEN 'CUSTODY'::text THEN (("noteId" IS NULL) AND ("fileId" IS NULL) AND ("programId" IS NULL))\n` +
    `    WHEN 'NOTE'::text THEN (("noteId" IS NOT NULL) AND ("fileId" IS NULL) AND ("programId" IS NULL))\n` +
    `    WHEN 'FILE'::text THEN (("fileId" IS NOT NULL) AND ("noteId" IS NULL) AND ("programId" IS NULL))\n` +
    `    WHEN 'PLAN'::text THEN (("programId" IS NOT NULL) AND ("noteId" IS NULL) AND ("fileId" IS NULL))\n` +
    "    ELSE false\nEND)",
  ClinicalAccessGrant_source_check:
    "CHECK (\nCASE source\n" +
    `    WHEN 'MANUAL'::text THEN ((scope = ANY (ARRAY['AUTHOR'::text, 'NOTE'::text, 'FILE'::text, 'PLAN'::text])) AND ("createdByUserId" IS NOT NULL))\n` +
    `    WHEN 'PATIENT_SHARE'::text THEN (scope = 'AUTHOR'::text)\n` +
    `    WHEN 'PLAN_HANDOFF'::text THEN ((scope = 'PLAN'::text) AND ("createdByUserId" IS NOT NULL))\n` +
    `    WHEN 'CUSTODY_TRANSFER'::text THEN ((scope = 'CUSTODY'::text) AND ("createdByUserId" IS NOT NULL))\n` +
    "    ELSE false\nEND)",
  ClinicalAccessGrant_parties_check: `CHECK (("authorPractitionerId" <> "granteePractitionerId"))`,
  ClinicalAccessGrant_revoke_check:
    `CHECK (COALESCE(((("revokedAt" IS NULL) AND ("revokedByUserId" IS NULL) AND ("revokeReason" IS NULL)) OR ` +
    `(("revokedAt" IS NOT NULL) AND ("revokedByUserId" IS NOT NULL) AND ("revokedAt" >= "createdAt") AND ` +
    `("revokeReason" = ANY (ARRAY['MANUAL'::text, 'REVOKE_ALL'::text, 'SUPERSEDED'::text, 'CUSTODY_ENDED'::text])))), false))`,
  PatientClinicalSummary_source_check: `CHECK ((source = ANY (ARRAY['APP'::text, 'M32_BACKFILL'::text])))`,
  PatientClinicalSummary_text_check:
    `CHECK ((((notes IS NULL) OR ((char_length(notes) <= 4000) AND (btrim(notes) <> ''::text))) AND ` +
    `(("diagnosisTitle" IS NULL) OR ((char_length("diagnosisTitle") <= 80) AND (btrim("diagnosisTitle") <> ''::text))) AND ` +
    `(("diagnosisNote" IS NULL) OR ((char_length("diagnosisNote") <= 2000) AND (btrim("diagnosisNote") <> ''::text)))))`,
  Session_clinical_author_check:
    `CHECK (((("clinicalAuthorPractitionerId" IS NULL) = ("clinicalAuthorUserId" IS NULL)) AND ` +
    `(("clinicalAuthorPractitionerId" IS NULL) = ("clinicalAuthoredAt" IS NULL))))`,
  Session_clinical_confirm_check:
    `CHECK (((("clinicalConfirmedByUserId" IS NULL) = ("clinicalConfirmedByPractitionerId" IS NULL)) AND ` +
    `(("clinicalConfirmedByUserId" IS NULL) OR ("clinicalConfirmedAt" IS NOT NULL)) AND ` +
    `(("clinicalConfirmedAt" IS NULL) OR ("clinicalAuthorPractitionerId" IS NOT NULL)) AND ` +
    `(("clinicalConfirmedByPractitionerId" IS NULL) OR ("clinicalConfirmedByPractitionerId" <> "clinicalAuthorPractitionerId"))))`,
  PatientExerciseShare_revoked_no_code_check: `CHECK ((("revokedAt" IS NULL) OR ("publicCode" IS NULL)))`,
} as const;
const M32_CHECKS = Object.keys(M32_CHECK_DEFS) as (keyof typeof M32_CHECK_DEFS)[];
export const M32_FK_DEFS = {
  ClinicalAccessGrant_tenantId_fkey: `FOREIGN KEY ("tenantId") REFERENCES "Tenant"(id) ON DELETE RESTRICT`,
  ClinicalAccessGrant_patient_tenant_fkey: `FOREIGN KEY ("patientId", "tenantId") REFERENCES "Patient"(id, "tenantId") ON DELETE RESTRICT`,
  ClinicalAccessGrant_author_tenant_fkey:
    `FOREIGN KEY ("authorPractitionerId", "tenantId") REFERENCES "Practitioner"(id, "tenantId") ON DELETE RESTRICT`,
  ClinicalAccessGrant_grantee_tenant_fkey:
    `FOREIGN KEY ("granteePractitionerId", "tenantId") REFERENCES "Practitioner"(id, "tenantId") ON DELETE RESTRICT`,
  ClinicalAccessGrant_note_fkey:
    `FOREIGN KEY ("noteId", "tenantId", "patientId") REFERENCES "ClinicalNote"(id, "tenantId", "patientId") ON DELETE RESTRICT`,
  ClinicalAccessGrant_file_fkey:
    `FOREIGN KEY ("fileId", "tenantId", "patientId") REFERENCES "PatientFile"(id, "tenantId", "patientId") ON DELETE RESTRICT`,
  ClinicalAccessGrant_program_tenant_fkey:
    `FOREIGN KEY ("programId", "tenantId") REFERENCES "TreatmentProgram"(id, "tenantId") ON DELETE RESTRICT`,
  ClinicalAccessGrant_program_patient_fkey:
    `FOREIGN KEY ("programId", "patientId") REFERENCES "TreatmentProgram"(id, "patientId") ON DELETE RESTRICT`,
  PatientClinicalSummary_tenantId_fkey: `FOREIGN KEY ("tenantId") REFERENCES "Tenant"(id) ON DELETE RESTRICT`,
  PatientClinicalSummary_patient_tenant_fkey: `FOREIGN KEY ("patientId", "tenantId") REFERENCES "Patient"(id, "tenantId") ON DELETE RESTRICT`,
  PatientClinicalSummary_author_tenant_fkey:
    `FOREIGN KEY ("authorPractitionerId", "tenantId") REFERENCES "Practitioner"(id, "tenantId") ON DELETE RESTRICT`,
  PatientFile_author_tenant_fkey:
    `FOREIGN KEY ("authorPractitionerId", "tenantId") REFERENCES "Practitioner"(id, "tenantId") ON DELETE RESTRICT`,
  Session_clinicalAuthor_fkey: `FOREIGN KEY ("clinicalAuthorPractitionerId") REFERENCES "Practitioner"(id) ON DELETE RESTRICT`,
  Session_clinicalConfirmedBy_fkey: `FOREIGN KEY ("clinicalConfirmedByPractitionerId") REFERENCES "Practitioner"(id) ON DELETE RESTRICT`,
} as const;
const M32_FKS = Object.keys(M32_FK_DEFS) as (keyof typeof M32_FK_DEFS)[];
const m32Idx = (table: string, name: string, cols: string, opts: { unique?: boolean; where?: string } = {}) =>
  `CREATE ${opts.unique ? "UNIQUE " : ""}INDEX "${name}" ON public."${table}" USING btree (${cols})${opts.where ? ` WHERE ${opts.where}` : ""}`;
/** Todos los índices de M32 con su definición exacta (los parciales son drift aceptado: NO se borran si migrate dev lo propone). */
export const M32_INDEX_DEFS = {
  PatientFile_id_tenantId_patientId_key: m32Idx("PatientFile", "PatientFile_id_tenantId_patientId_key", `id, "tenantId", "patientId"`, { unique: true }),
  PatientFile_authorPractitionerId_idx: m32Idx("PatientFile", "PatientFile_authorPractitionerId_idx", `"authorPractitionerId"`),
  PatientClinicalSummary_pkey: m32Idx("PatientClinicalSummary", "PatientClinicalSummary_pkey", "id", { unique: true }),
  PatientClinicalSummary_patient_author_key: m32Idx(
    "PatientClinicalSummary",
    "PatientClinicalSummary_patient_author_key",
    `"tenantId", "patientId", "authorPractitionerId"`,
    { unique: true }
  ),
  PatientClinicalSummary_authorPractitionerId_idx: m32Idx("PatientClinicalSummary", "PatientClinicalSummary_authorPractitionerId_idx", `"authorPractitionerId"`),
  ClinicalAccessGrant_pkey: m32Idx("ClinicalAccessGrant", "ClinicalAccessGrant_pkey", "id", { unique: true }),
  ClinicalAccessGrant_author_live_key: m32Idx(
    "ClinicalAccessGrant",
    "ClinicalAccessGrant_author_live_key",
    `"tenantId", "patientId", "authorPractitionerId", "granteePractitionerId"`,
    { unique: true, where: `((scope = 'AUTHOR'::text) AND ("revokedAt" IS NULL))` }
  ),
  ClinicalAccessGrant_note_live_key: m32Idx("ClinicalAccessGrant", "ClinicalAccessGrant_note_live_key", `"noteId", "granteePractitionerId"`, {
    unique: true,
    where: `((scope = 'NOTE'::text) AND ("revokedAt" IS NULL))`,
  }),
  ClinicalAccessGrant_file_live_key: m32Idx("ClinicalAccessGrant", "ClinicalAccessGrant_file_live_key", `"fileId", "granteePractitionerId"`, {
    unique: true,
    where: `((scope = 'FILE'::text) AND ("revokedAt" IS NULL))`,
  }),
  ClinicalAccessGrant_plan_live_key: m32Idx("ClinicalAccessGrant", "ClinicalAccessGrant_plan_live_key", `"programId", "granteePractitionerId"`, {
    unique: true,
    where: `((scope = 'PLAN'::text) AND ("revokedAt" IS NULL))`,
  }),
  ClinicalAccessGrant_custody_live_key: m32Idx(
    "ClinicalAccessGrant",
    "ClinicalAccessGrant_custody_live_key",
    `"tenantId", "patientId", "authorPractitionerId"`,
    { unique: true, where: `((scope = 'CUSTODY'::text) AND ("revokedAt" IS NULL))` }
  ),
  ClinicalAccessGrant_grantee_live_idx: m32Idx(
    "ClinicalAccessGrant",
    "ClinicalAccessGrant_grantee_live_idx",
    `"tenantId", "granteePractitionerId", "patientId"`,
    { where: `("revokedAt" IS NULL)` }
  ),
  ClinicalAccessGrant_tenantId_patientId_idx: m32Idx("ClinicalAccessGrant", "ClinicalAccessGrant_tenantId_patientId_idx", `"tenantId", "patientId"`),
  ClinicalAccessGrant_authorPractitionerId_idx: m32Idx("ClinicalAccessGrant", "ClinicalAccessGrant_authorPractitionerId_idx", `"authorPractitionerId"`),
  ClinicalAccessGrant_noteId_idx: m32Idx("ClinicalAccessGrant", "ClinicalAccessGrant_noteId_idx", `"noteId"`),
  ClinicalAccessGrant_fileId_idx: m32Idx("ClinicalAccessGrant", "ClinicalAccessGrant_fileId_idx", `"fileId"`),
  ClinicalAccessGrant_programId_idx: m32Idx("ClinicalAccessGrant", "ClinicalAccessGrant_programId_idx", `"programId"`),
  Session_clinicalAuthorPractitionerId_idx: m32Idx("Session", "Session_clinicalAuthorPractitionerId_idx", `"clinicalAuthorPractitionerId"`),
  Session_hcr_pending_idx: m32Idx("Session", "Session_hcr_pending_idx", `"programId"`, {
    where: `(("clinicalAuthorPractitionerId" IS NOT NULL) AND ("clinicalConfirmedAt" IS NULL))`,
  }),
  Booking_hcr_mine_idx: m32Idx("Booking", "Booking_hcr_mine_idx", `"tenantId", "practitionerId", "patientId"`, {
    where: `(("patientId" IS NOT NULL) AND (status <> 'CANCELLED'::"BookingStatus"))`,
  }),
} as const;
const M32_INDEXES = Object.keys(M32_INDEX_DEFS) as (keyof typeof M32_INDEX_DEFS)[];
const M32_UNIQUE_INDEXES = M32_INDEXES.filter((n) => M32_INDEX_DEFS[n].startsWith("CREATE UNIQUE"));
const M32_PROCS = ["clinical_access_grant_guard", "session_clinical_guard"] as const;
export const M32_TRIGGER_DEFS = {
  ClinicalAccessGrant_guard:
    `CREATE TRIGGER "ClinicalAccessGrant_guard" BEFORE INSERT OR DELETE OR UPDATE ON public."ClinicalAccessGrant" ` +
    `FOR EACH ROW EXECUTE FUNCTION clinical_access_grant_guard()`,
  ClinicalAccessGrant_no_truncate:
    `CREATE TRIGGER "ClinicalAccessGrant_no_truncate" BEFORE TRUNCATE ON public."ClinicalAccessGrant" ` +
    `FOR EACH STATEMENT EXECUTE FUNCTION clinical_access_grant_guard()`,
  Session_clinical_guard:
    `CREATE TRIGGER "Session_clinical_guard" BEFORE INSERT OR UPDATE OF "clinicalAuthorPractitionerId", ` +
    `"clinicalConfirmedByPractitionerId", "programId" ON public."Session" FOR EACH ROW EXECUTE FUNCTION session_clinical_guard()`,
} as const;
const M32_TRIGGERS = Object.keys(M32_TRIGGER_DEFS) as (keyof typeof M32_TRIGGER_DEFS)[];

/**
 * Los filtros de los backfills de M32, escritos UNA vez (como `M30_DNI_NORM_SQL`): tienen que ser EXACTAMENTE los del
 * migration.sql. `hcr-mig.test.ts` [HCR-MIG9]/[HCR-MIG10] re-ejecuta el SQL REAL de G1..G4 sobre fixtures de cada rama y
 * exige que dé lo mismo que estos conteos: si alguien cambia uno y no el otro, el test lo marca.
 *  - «atiende o se fue» (`attendsOrLeft`, autor del backfill): membresía ausente, sin aceptar o suspendida, o PRACTITIONER,
 *    u OWNER clinical (= no es un miembro ACTIVO que no atiende: Secretaria, Facturación, Administrador/a, Titular sin agenda);
 *  - «atiende» (`attends`, destinatario: lo que exige el trigger, espejo de `clinicalMembershipWhere`): aceptada y
 *    PRACTITIONER u OWNER clinical (suspendido incluido: que esté activo lo exige la app).
 */
const m32AttendsOrLeft = (m: string) =>
  `(${m}."id" IS NULL OR ${m}."acceptedAt" IS NULL OR ${m}."disabledAt" IS NOT NULL OR ${m}."role" = 'PRACTITIONER' OR (${m}."role" = 'OWNER' AND ${m}."clinical"))`;
const m32Attends = (m: string) => `(${m}."acceptedAt" IS NOT NULL AND (${m}."role" = 'PRACTITIONER' OR (${m}."role" = 'OWNER' AND ${m}."clinical")))`;
/** Miembro ACTIVO que atiende (aceptado, sin suspender, PRACTITIONER u OWNER clinical): el que entra hoy a la app. */
const m32ActiveClinical = (m: string) => `(${m}."id" IS NOT NULL AND ${m}."disabledAt" IS NULL AND ${m32Attends(m)})`;
const M32_SQL = {
  attendsOrLeft: m32AttendsOrLeft,
  attends: m32Attends,
  /** G3: PatientShare → grant AUTHOR (FROM + WHERE literales del INSERT). */
  g3From: () => `"PatientShare" ps
    JOIN "Patient" p       ON p."id" = ps."patientId" AND p."tenantId" = ps."tenantId"
    JOIN "Practitioner" pa ON pa."id" = p."assignedPractitionerId" AND pa."tenantId" = p."tenantId"
    JOIN "Practitioner" pg ON pg."id" = ps."practitionerId" AND pg."tenantId" = ps."tenantId"
    JOIN "Membership" mg   ON mg."tenantId" = pg."tenantId" AND mg."userId" = pg."userId"
    LEFT JOIN "Membership" ma ON ma."tenantId" = pa."tenantId" AND ma."userId" = pa."userId"
   WHERE pa."id" <> pg."id"
     AND mg."acceptedAt" IS NOT NULL AND (mg."role" = 'PRACTITIONER' OR (mg."role" = 'OWNER' AND mg."clinical"))
     AND (ma."id" IS NULL OR ma."acceptedAt" IS NULL OR ma."disabledAt" IS NOT NULL
          OR ma."role" = 'PRACTITIONER' OR (ma."role" = 'OWNER' AND ma."clinical"))`,
  /** G2: pacientes con texto → resumen del a cargo (FROM + WHERE literales del INSERT). */
  g2From: () => `"Patient" p
    JOIN "Practitioner" pa ON pa."id" = p."assignedPractitionerId" AND pa."tenantId" = p."tenantId"
    LEFT JOIN "Membership" ma ON ma."tenantId" = pa."tenantId" AND ma."userId" = pa."userId"
   WHERE (btrim(coalesce(p."notes", '')) <> '' OR btrim(coalesce(p."diagnosisTitle", '')) <> ''
          OR btrim(coalesce(p."diagnosisNote", '')) <> '')
     AND (ma."id" IS NULL OR ma."acceptedAt" IS NULL OR ma."disabledAt" IS NOT NULL
          OR ma."role" = 'PRACTITIONER' OR (ma."role" = 'OWNER' AND ma."clinical"))`,
  /**
   * G1: el autor que el backfill le pone a cada archivo (`author` NULL = solo el export completo) y su rama. `withGot`: el
   * autor que tiene hoy (solo en el `--post`: antes de M32 la columna no existe).
   */
  g1Rows: (withGot = false) => `SELECT f."id", f."tenantId", f."createdAt",${withGot ? ` f."authorPractitionerId" AS got,` : ""} pt."id" IS NOT NULL AS same_tenant,
         pt."updatedAt" AS patient_updated,
         CASE WHEN pt."id" IS NULL THEN NULL
              WHEN pu."id" IS NOT NULL AND ${m32AttendsOrLeft("mu")} THEN pu."id"
              WHEN pa."id" IS NOT NULL AND ${m32AttendsOrLeft("ma")} THEN pa."id"
              ELSE NULL END AS author,
         CASE WHEN pt."id" IS NULL THEN 'tenantMismatch'
              WHEN pu."id" IS NOT NULL AND ${m32ActiveClinical("mu")} THEN 'uploaderAttends'
              WHEN pu."id" IS NOT NULL AND (mu."id" IS NULL OR mu."acceptedAt" IS NULL OR mu."disabledAt" IS NOT NULL) THEN 'uploaderLeft'
              WHEN pa."id" IS NOT NULL AND ${m32AttendsOrLeft("ma")} THEN 'assigned'
              ELSE 'none' END AS branch
    FROM "PatientFile" f
    LEFT JOIN "Patient" pt ON pt."id" = f."patientId" AND pt."tenantId" = f."tenantId"
    LEFT JOIN "Practitioner" pu ON pu."tenantId" = f."tenantId" AND pu."userId" = f."uploaderId"
    LEFT JOIN "Membership" mu ON mu."tenantId" = f."tenantId" AND mu."userId" = f."uploaderId"
    LEFT JOIN "Practitioner" pa ON pa."id" = pt."assignedPractitionerId" AND pa."tenantId" = pt."tenantId"
    LEFT JOIN "Membership" ma ON ma."tenantId" = pa."tenantId" AND ma."userId" = pa."userId"`,
  /** G4: «la sesión tiene contenido clínico» (D-HCR-4: SessionExercise.notes también). */
  g4Content: (s: string) =>
    `(${s}."notes" IS NOT NULL OR ${s}."rpe" IS NOT NULL OR ${s}."paInPre" IS NOT NULL OR ${s}."paInPost" IS NOT NULL
      OR EXISTS (SELECT 1 FROM "SessionExercise" x WHERE x."sessionId" = ${s}."id" AND x."notes" IS NOT NULL))`,
};

/**
 * Lo que los backfills de M32 VAN a escribir sobre los datos de hoy. Era el R1/R4/R5/R7 del `--pre` (podados en CF6a Paso 0,
 * M32 ya aplicada); el precheck ya no lo usa y queda exportado para [HCR-MIG9/10], que comparan el SQL REAL de G1..G4 contra
 * estos conteos.
 */
export type M32BackfillExpected = {
  /** = filas que inserta G3. */
  grants: number;
  /** PatientShare por rama (la suma = total; `grant` = `grants`). */
  shares: {
    total: number;
    grant: number;
    crossTenant: number;
    noAssigned: number;
    sameAsGrantee: number;
    granteeNotAttending: number;
    assignedNotAttending: number;
  };
  /** = filas que inserta G2. */
  summaries: number;
  /** Pacientes con texto que quedan SOLO en el export completo (sin a cargo / a cargo activo que no atiende). */
  summariesExportOnly: { noAssigned: number; assignedNotAttending: number };
  files: { total: number; uploaderAttends: number; uploaderLeft: number; assigned: number; none: number; tenantMismatch: number };
  /** = filas que actualiza G4 (autor) y, de ellas, las de un suplente (quedan confirmadas por el backfill, PA-2). */
  sessions: number;
  substitutes: number;
  /** Sesiones con contenido cuyo profesional es de OTRO consultorio que el plan: G4 las deja sin autor (se espera 0). */
  sessionTenant: number;
};

export async function m32BackfillExpected(tx: Tx): Promise<M32BackfillExpected> {
  const [g] = await rows<Record<string, unknown>>(
    tx,
    `SELECT (SELECT count(*) FROM ${M32_SQL.g3From()}) AS grants,
            (SELECT count(*) FROM ${M32_SQL.g2From()}) AS summaries`
  );
  const sh = await rows<{ k: string; n: unknown }>(
    tx,
    `SELECT CASE
              WHEN p."id" IS NULL OR pg."id" IS NULL THEN 'crossTenant'
              WHEN pa."id" IS NULL THEN 'noAssigned'
              WHEN pa."id" = pg."id" THEN 'sameAsGrantee'
              WHEN mg."id" IS NULL OR NOT ${M32_SQL.attends("mg")} THEN 'granteeNotAttending'
              WHEN NOT ${M32_SQL.attendsOrLeft("ma")} THEN 'assignedNotAttending'
              ELSE 'grant' END AS k, count(*) AS n
       FROM "PatientShare" ps
       LEFT JOIN "Patient" p ON p."id" = ps."patientId" AND p."tenantId" = ps."tenantId"
       LEFT JOIN "Practitioner" pa ON pa."id" = p."assignedPractitionerId" AND pa."tenantId" = p."tenantId"
       LEFT JOIN "Practitioner" pg ON pg."id" = ps."practitionerId" AND pg."tenantId" = ps."tenantId"
       LEFT JOIN "Membership" mg ON mg."tenantId" = pg."tenantId" AND mg."userId" = pg."userId"
       LEFT JOIN "Membership" ma ON ma."tenantId" = pa."tenantId" AND ma."userId" = pa."userId"
      GROUP BY 1`
  );
  const shareN = (k: string) => num(sh.find((x) => x.k === k)?.n);
  const [sx] = await rows<Record<string, unknown>>(
    tx,
    `SELECT count(*) FILTER (WHERE pa."id" IS NULL) AS no_assigned,
            count(*) FILTER (WHERE pa."id" IS NOT NULL AND NOT ${M32_SQL.attendsOrLeft("ma")}) AS not_attending
       FROM "Patient" p
       LEFT JOIN "Practitioner" pa ON pa."id" = p."assignedPractitionerId" AND pa."tenantId" = p."tenantId"
       LEFT JOIN "Membership" ma ON ma."tenantId" = pa."tenantId" AND ma."userId" = pa."userId"
      WHERE btrim(coalesce(p."notes", '')) <> '' OR btrim(coalesce(p."diagnosisTitle", '')) <> ''
         OR btrim(coalesce(p."diagnosisNote", '')) <> ''`
  );
  const fb = await rows<{ k: string; n: unknown }>(tx, `SELECT branch AS k, count(*) AS n FROM (${M32_SQL.g1Rows()}) g GROUP BY 1`);
  const fileN = (k: string) => num(fb.find((x) => x.k === k)?.n);
  const [ss] = await rows<Record<string, unknown>>(
    tx,
    `SELECT count(*) FILTER (WHERE pr."tenantId" = tp."tenantId") AS sessions,
            count(*) FILTER (WHERE pr."tenantId" = tp."tenantId" AND tp."practitionerId" IS NOT NULL
                               AND tp."practitionerId" <> s."practitionerId") AS substitutes,
            count(*) FILTER (WHERE pr."tenantId" <> tp."tenantId") AS foreign_tenant
       FROM "Session" s
       JOIN "TreatmentProgram" tp ON tp."id" = s."programId"
       JOIN "Practitioner" pr ON pr."id" = s."practitionerId"
      WHERE ${M32_SQL.g4Content("s")}`
  );
  return {
    grants: num(g?.grants),
    shares: {
      total: sh.reduce((a, x) => a + num(x.n), 0),
      grant: shareN("grant"),
      crossTenant: shareN("crossTenant"),
      noAssigned: shareN("noAssigned"),
      sameAsGrantee: shareN("sameAsGrantee"),
      granteeNotAttending: shareN("granteeNotAttending"),
      assignedNotAttending: shareN("assignedNotAttending"),
    },
    summaries: num(g?.summaries),
    summariesExportOnly: { noAssigned: num(sx?.no_assigned), assignedNotAttending: num(sx?.not_attending) },
    files: {
      total: fb.reduce((a, x) => a + num(x.n), 0),
      uploaderAttends: fileN("uploaderAttends"),
      uploaderLeft: fileN("uploaderLeft"),
      assigned: fileN("assigned"),
      none: fileN("none"),
      tenantMismatch: fileN("tenantMismatch"),
    },
    sessions: num(ss?.sessions),
    substitutes: num(ss?.substitutes),
    sessionTenant: num(ss?.foreign_tenant),
  };
}

/** Lo que los backfills de M32 ESCRIBIERON (para comparar con `m32BackfillExpected`; [HCR-MIG9/10]). */
export async function m32BackfillActual(
  tx: Tx
): Promise<{ grants: number; summaries: number; filesAuthored: number; sessions: number; substitutes: number }> {
  const [r] = await rows<Record<string, unknown>>(
    tx,
    `SELECT (SELECT count(*) FROM "ClinicalAccessGrant" WHERE source = 'PATIENT_SHARE' AND "revokedAt" IS NULL) AS grants,
            (SELECT count(*) FROM "PatientClinicalSummary" WHERE source = 'M32_BACKFILL') AS summaries,
            (SELECT count(*) FROM "PatientFile" WHERE "authorPractitionerId" IS NOT NULL) AS files,
            (SELECT count(*) FROM "Session" WHERE "clinicalAuthorPractitionerId" IS NOT NULL) AS sessions,
            (SELECT count(*) FROM "Session" WHERE "clinicalConfirmedAt" IS NOT NULL AND "clinicalConfirmedByUserId" IS NULL) AS subs`
  );
  return {
    grants: num(r?.grants),
    summaries: num(r?.summaries),
    filesAuthored: num(r?.files),
    sessions: num(r?.sessions),
    substitutes: num(r?.subs),
  };
}

// M33 (BC3 · cargos por ausencia + 4B de F2, 15-nov; ADR-048): RUNBOOK «M33 en prod». 3 tablas con RLS de tenant
// (PractitionerBookingPolicy, AbsenceFeeRule, BookingFee), 10 columnas (9 de Booking: rastro de cierre + 4B; OnlineCharge.feeId),
// 15 CHECK (4 sobre tablas que ya existen), 11 FK (las compuestas por consultorio y paciente son la barrera con BYPASSRLS), 23
// índices (9 PARCIALES: drift aceptado), 3 funciones nuevas INVOKER con search_path fijo + online_charge_guard reemplazada
// (cuerpo de M28 LITERAL + feeId) y 5 triggers; el de Booking (Booking_close_stamp) es el SEGUNDO de esa tabla. Definiciones
// EXACTAS (`pg_get_*def`, Docker local tras `migrate deploy` del 14-nov, como M24..M32). El backfill 4B se verifica fila por
// fila contra el audit de 3A (`m33F2BackfillCheck`) con los MISMOS filtros que el SQL (`m33DeferSql`).
const M33_TABLES = ["PractitionerBookingPolicy", "AbsenceFeeRule", "BookingFee"] as const;
const M33_COLUMNS = [
  "Booking.cancelledAt",
  "Booking.cancelledByUserId",
  "Booking.cancelSource",
  "Booking.noShowAt",
  "Booking.noShowByUserId",
  "Booking.copagoInsurerAt",
  "Booking.copagoInsurerById",
  "Booking.copagoInsurerCents",
  "Booking.insurerPaidCents",
  "OnlineCharge.feeId",
] as const;
/** «udt NULLABLE default» (information_schema): las 10 nacen NULL y sin DEFAULT (ADD COLUMN solo catálogo sobre Booking). */
const M33_COLUMN_SHAPE: Record<(typeof M33_COLUMNS)[number], string> = {
  "Booking.cancelledAt": "timestamp YES -",
  "Booking.cancelledByUserId": "text YES -",
  "Booking.cancelSource": "text YES -",
  "Booking.noShowAt": "timestamp YES -",
  "Booking.noShowByUserId": "text YES -",
  "Booking.copagoInsurerAt": "timestamp YES -",
  "Booking.copagoInsurerById": "text YES -",
  "Booking.copagoInsurerCents": "int4 YES -",
  "Booking.insurerPaidCents": "int4 YES -",
  "OnlineCharge.feeId": "text YES -",
};
/** Las columnas de las 3 tablas nuevas (timestamp siempre con precisión 3). */
const M33_TABLE_COLUMN_SHAPE: Record<(typeof M33_TABLES)[number], Record<string, string>> = {
  PractitionerBookingPolicy: {
    practitionerId: "text NO -",
    tenantId: "text NO -",
    cancelMinMinutes: "int4 YES -",
    rescheduleMinMinutes: "int4 YES -",
    depositMode: "text YES -",
    depositKind: "text YES -",
    depositFixedCents: "int4 YES -",
    depositPercentBps: "int4 YES -",
    updatedByUserId: "text YES -",
    createdAt: "timestamp NO CURRENT_TIMESTAMP",
    updatedAt: "timestamp NO -",
  },
  AbsenceFeeRule: {
    id: "text NO -",
    tenantId: "text NO -",
    practitionerId: "text YES -",
    active: "bool NO -",
    amountKind: "text NO -",
    fixedCents: "int4 YES -",
    percentBps: "int4 YES -",
    onNoShow: "bool NO -",
    onLateCancel: "bool NO -",
    chargeViaMp: "bool NO -",
    effectiveFrom: "timestamp NO -",
    effectiveTo: "timestamp YES -",
    createdByUserId: "text YES -",
    closedByUserId: "text YES -",
    createdAt: "timestamp NO CURRENT_TIMESTAMP",
  },
  BookingFee: {
    id: "text NO -",
    tenantId: "text NO -",
    bookingId: "text NO -",
    patientId: "text NO -",
    practitionerId: "text NO -",
    kind: "text NO -",
    ruleId: "text NO -",
    amountCents: "int4 NO -",
    depositAppliedCents: "int4 NO 0",
    status: "text NO 'PENDING'::text",
    origin: "text NO -",
    idempotencyKey: "text NO -",
    createdByUserId: "text YES -",
    createdAt: "timestamp NO CURRENT_TIMESTAMP",
    paidAt: "timestamp YES -",
    paidVia: "text YES -",
    paymentMethod: "BookingPaymentMethod YES -",
    collectedById: "text YES -",
    paidChargeId: "text YES -",
    waivedAt: "timestamp YES -",
    waivedByUserId: "text YES -",
    waiveReason: "text YES -",
    updatedAt: "timestamp NO -",
  },
};
/**
 * La forma de las 3 tablas de M33 que exige `post.M33.columns`: la de M33 y, con M38 aplicada (enmienda P0-3), BookingFee con
 * `ruleId` nullable y `planRuleId` (la regla del plan): 24 columnas. Lista acumulada: la constante de M33 no se edita.
 */
export function m33TableColumnShape(m38Applied: boolean): Record<(typeof M33_TABLES)[number], Record<string, string>> {
  if (!m38Applied) return M33_TABLE_COLUMN_SHAPE;
  return { ...M33_TABLE_COLUMN_SHAPE, BookingFee: { ...M33_TABLE_COLUMN_SHAPE.BookingFee, ruleId: "text YES -", planRuleId: "text YES -" } };
}
export const M33_CHECK_DEFS = {
  Booking_close_trail_check:
    `CHECK (((("cancelSource" IS NULL) OR ("cancelSource" = ANY (ARRAY['STAFF'::text, 'PATIENT_PORTAL'::text, 'PATIENT_LINK'::text, ` +
    `'BLOCK'::text, 'PLAN'::text, 'ARCHIVE'::text, 'HOLD_LAPSED'::text, 'UNKNOWN'::text]))) AND ((status = 'CANCELLED'::"BookingStatus") OR ` +
    `(("cancelledAt" IS NULL) AND ("cancelledByUserId" IS NULL) AND ("cancelSource" IS NULL))) AND (("cancelledAt" IS NOT NULL) OR ` +
    `(("cancelledByUserId" IS NULL) AND ("cancelSource" IS NULL))) AND (("cancelledAt" IS NULL) OR ("cancelSource" IS NOT NULL)) AND ` +
    `((status = 'NO_SHOW'::"BookingStatus") OR (("noShowAt" IS NULL) AND ("noShowByUserId" IS NULL))) AND (("noShowByUserId" IS NULL) OR ` +
    `("noShowAt" IS NOT NULL))))`,
  Booking_copago_insurer_check:
    `CHECK (((("copagoInsurerAt" IS NULL) = ("copagoInsurerCents" IS NULL)) AND (("copagoInsurerById" IS NULL) OR ("copagoInsurerAt" IS NOT NULL)) ` +
    `AND (("copagoInsurerCents" IS NULL) OR (("copagoInsurerCents" >= 0) AND ("copagoInsurerCents" <= 100000000))) AND ` +
    `(("copagoInsurerAt" IS NULL) OR ("patientId" IS NOT NULL))))`,
  Booking_insurer_paid_cents_check:
    `CHECK ((("insurerPaidCents" IS NULL) OR ((("insurerPaidCents" >= 0) AND ("insurerPaidCents" <= 100000000)) AND ("insurerPaidAt" IS NOT NULL))))`,
  OnlineCharge_fee_shape_check:
    `CHECK ((("feeId" IS NULL) OR ((origin = 'LINK'::"OnlineChargeOrigin") AND (kind = 'FREE'::"OnlineChargeKind") AND ("bookingId" IS NULL) ` +
    `AND ("imputedBookingId" IS NULL) AND ("programId" IS NULL))))`,
  PractitionerBookingPolicy_windows_check:
    `CHECK (((("cancelMinMinutes" IS NULL) OR (("cancelMinMinutes" >= 0) AND ("cancelMinMinutes" <= 20160))) AND ` +
    `(("rescheduleMinMinutes" IS NULL) OR (("rescheduleMinMinutes" >= 0) AND ("rescheduleMinMinutes" <= 20160)))))`,
  PractitionerBookingPolicy_deposit_check:
    `CHECK (COALESCE(((("depositMode" IS NULL) AND ("depositKind" IS NULL) AND ("depositFixedCents" IS NULL) AND ("depositPercentBps" IS NULL)) ` +
    `OR (("depositMode" = ANY (ARRAY['OFF'::text, 'OPTIONAL'::text, 'REQUIRED'::text])) AND ((("depositKind" = 'COPAGO'::text) AND ` +
    `("depositFixedCents" IS NULL) AND ("depositPercentBps" IS NULL)) OR (("depositKind" = 'FIXED'::text) AND (("depositFixedCents" >= 100) ` +
    `AND ("depositFixedCents" <= 100000000)) AND ("depositPercentBps" IS NULL)) OR (("depositKind" = 'PERCENT'::text) AND ` +
    `(("depositPercentBps" >= 1) AND ("depositPercentBps" <= 10000)) AND ("depositFixedCents" IS NULL))))), false))`,
  AbsenceFeeRule_amount_check:
    `CHECK (COALESCE(((("amountKind" = 'FIXED'::text) AND (("fixedCents" >= 100) AND ("fixedCents" <= 100000000)) AND ("percentBps" IS NULL)) ` +
    `OR (("amountKind" = 'PERCENT'::text) AND (("percentBps" >= 1) AND ("percentBps" <= 10000)) AND ("fixedCents" IS NULL))), false))`,
  AbsenceFeeRule_triggers_check: `CHECK (((NOT active) OR "onNoShow" OR "onLateCancel"))`,
  AbsenceFeeRule_period_check: `CHECK ((("effectiveTo" IS NULL) OR ("effectiveTo" >= "effectiveFrom")))`,
  BookingFee_kind_check: `CHECK ((kind = ANY (ARRAY['NO_SHOW'::text, 'LATE_CANCEL'::text])))`,
  BookingFee_origin_check: `CHECK ((origin = ANY (ARRAY['STAFF'::text, 'STAFF_LATER'::text, 'PATIENT_PORTAL'::text, 'PATIENT_LINK'::text])))`,
  BookingFee_amount_check:
    `CHECK (((("amountCents" >= 100) AND ("amountCents" <= 100000000)) AND (("depositAppliedCents" >= 0) AND ("depositAppliedCents" <= "amountCents"))))`,
  BookingFee_idempotencyKey_check: `CHECK (((char_length("idempotencyKey") >= 8) AND (char_length("idempotencyKey") <= 120)))`,
  BookingFee_state_check:
    `CHECK (COALESCE((((status = 'PENDING'::text) AND ("depositAppliedCents" < "amountCents") AND ("paidAt" IS NULL) AND ("paidVia" IS NULL) ` +
    `AND ("paymentMethod" IS NULL) AND ("collectedById" IS NULL) AND ("paidChargeId" IS NULL) AND ("waivedAt" IS NULL) AND ` +
    `("waivedByUserId" IS NULL) AND ("waiveReason" IS NULL)) OR ((status = 'PAID'::text) AND ("paidAt" IS NOT NULL) AND ("paidVia" IS NOT NULL) ` +
    `AND ("waivedAt" IS NULL) AND ("waivedByUserId" IS NULL) AND ("waiveReason" IS NULL)) OR ((status = 'WAIVED'::text) AND ` +
    `("waivedAt" IS NOT NULL) AND (("waiveReason" = ANY (ARRAY['manual'::text, 'reactivated'::text])) OR (("waiveReason" = 'refunded'::text) ` +
    `AND ("paidVia" = 'ONLINE'::text))))), false))`,
  BookingFee_paid_via_check:
    `CHECK (COALESCE(((("paidVia" IS NULL) AND ("paidAt" IS NULL) AND ("paymentMethod" IS NULL) AND ("collectedById" IS NULL) AND ` +
    `("paidChargeId" IS NULL)) OR (("paidVia" = 'MANUAL'::text) AND ("paidAt" IS NOT NULL) AND ("paymentMethod" IS NOT NULL) AND ` +
    `("collectedById" IS NOT NULL) AND ("paidChargeId" IS NULL)) OR (("paidVia" = 'ONLINE'::text) AND ("paidAt" IS NOT NULL) AND ` +
    `("paidChargeId" IS NOT NULL) AND ("paymentMethod" IS NULL) AND ("collectedById" IS NULL)) OR (("paidVia" = 'DEPOSIT'::text) AND ` +
    `("paidAt" IS NOT NULL) AND ("depositAppliedCents" = "amountCents") AND ("paymentMethod" IS NULL) AND ("collectedById" IS NULL) AND ` +
    `("paidChargeId" IS NULL))), false))`,
} as const;
const M33_CHECKS = Object.keys(M33_CHECK_DEFS) as (keyof typeof M33_CHECK_DEFS)[];
export const M33_FK_DEFS = {
  PractitionerBookingPolicy_tenantId_fkey: `FOREIGN KEY ("tenantId") REFERENCES "Tenant"(id) ON DELETE RESTRICT`,
  PractitionerBookingPolicy_practitioner_tenant_fkey:
    `FOREIGN KEY ("practitionerId", "tenantId") REFERENCES "Practitioner"(id, "tenantId") ON DELETE RESTRICT`,
  AbsenceFeeRule_tenantId_fkey: `FOREIGN KEY ("tenantId") REFERENCES "Tenant"(id) ON DELETE RESTRICT`,
  AbsenceFeeRule_practitioner_tenant_fkey: `FOREIGN KEY ("practitionerId", "tenantId") REFERENCES "Practitioner"(id, "tenantId") ON DELETE RESTRICT`,
  BookingFee_tenantId_fkey: `FOREIGN KEY ("tenantId") REFERENCES "Tenant"(id) ON DELETE RESTRICT`,
  BookingFee_bookingId_fkey: `FOREIGN KEY ("bookingId") REFERENCES "Booking"(id) ON DELETE RESTRICT`,
  BookingFee_booking_tenant_patient_fkey:
    `FOREIGN KEY ("bookingId", "tenantId", "patientId") REFERENCES "Booking"(id, "tenantId", "patientId") ON DELETE RESTRICT`,
  BookingFee_practitioner_tenant_fkey: `FOREIGN KEY ("practitionerId", "tenantId") REFERENCES "Practitioner"(id, "tenantId") ON DELETE RESTRICT`,
  BookingFee_rule_tenant_fkey: `FOREIGN KEY ("ruleId", "tenantId") REFERENCES "AbsenceFeeRule"(id, "tenantId") ON DELETE RESTRICT`,
  OnlineCharge_feeId_fkey: `FOREIGN KEY ("feeId") REFERENCES "BookingFee"(id) ON DELETE RESTRICT`,
  OnlineCharge_fee_tenant_patient_fkey:
    `FOREIGN KEY ("feeId", "tenantId", "patientId") REFERENCES "BookingFee"(id, "tenantId", "patientId") ON DELETE RESTRICT`,
} as const;
const M33_FKS = Object.keys(M33_FK_DEFS) as (keyof typeof M33_FK_DEFS)[];
const m33Idx = m32Idx;
/** Todos los índices de M33 con su definición exacta (los 9 parciales son drift aceptado: NO se borran si migrate dev lo propone). */
export const M33_INDEX_DEFS = {
  PractitionerBookingPolicy_pkey: m33Idx("PractitionerBookingPolicy", "PractitionerBookingPolicy_pkey", `"practitionerId"`, { unique: true }),
  PractitionerBookingPolicy_practitionerId_tenantId_key: m33Idx(
    "PractitionerBookingPolicy",
    "PractitionerBookingPolicy_practitionerId_tenantId_key",
    `"practitionerId", "tenantId"`,
    { unique: true }
  ),
  PractitionerBookingPolicy_tenantId_idx: m33Idx("PractitionerBookingPolicy", "PractitionerBookingPolicy_tenantId_idx", `"tenantId"`),
  AbsenceFeeRule_pkey: m33Idx("AbsenceFeeRule", "AbsenceFeeRule_pkey", "id", { unique: true }),
  AbsenceFeeRule_id_tenantId_key: m33Idx("AbsenceFeeRule", "AbsenceFeeRule_id_tenantId_key", `id, "tenantId"`, { unique: true }),
  AbsenceFeeRule_clinic_open_key: m33Idx("AbsenceFeeRule", "AbsenceFeeRule_clinic_open_key", `"tenantId"`, {
    unique: true,
    where: `(("practitionerId" IS NULL) AND ("effectiveTo" IS NULL))`,
  }),
  AbsenceFeeRule_practitioner_open_key: m33Idx("AbsenceFeeRule", "AbsenceFeeRule_practitioner_open_key", `"tenantId", "practitionerId"`, {
    unique: true,
    where: `(("practitionerId" IS NOT NULL) AND ("effectiveTo" IS NULL))`,
  }),
  AbsenceFeeRule_tenantId_practitionerId_effectiveFrom_idx: m33Idx(
    "AbsenceFeeRule",
    "AbsenceFeeRule_tenantId_practitionerId_effectiveFrom_idx",
    `"tenantId", "practitionerId", "effectiveFrom"`
  ),
  AbsenceFeeRule_practitionerId_idx: m33Idx("AbsenceFeeRule", "AbsenceFeeRule_practitionerId_idx", `"practitionerId"`),
  BookingFee_pkey: m33Idx("BookingFee", "BookingFee_pkey", "id", { unique: true }),
  BookingFee_id_tenantId_patientId_key: m33Idx("BookingFee", "BookingFee_id_tenantId_patientId_key", `id, "tenantId", "patientId"`, { unique: true }),
  BookingFee_tenantId_idempotencyKey_key: m33Idx("BookingFee", "BookingFee_tenantId_idempotencyKey_key", `"tenantId", "idempotencyKey"`, {
    unique: true,
  }),
  BookingFee_bookingId_live_key: m33Idx("BookingFee", "BookingFee_bookingId_live_key", `"bookingId"`, {
    unique: true,
    where: `(status = ANY (ARRAY['PENDING'::text, 'PAID'::text]))`,
  }),
  BookingFee_bookingId_idx: m33Idx("BookingFee", "BookingFee_bookingId_idx", `"bookingId"`),
  BookingFee_tenantId_createdAt_idx: m33Idx("BookingFee", "BookingFee_tenantId_createdAt_idx", `"tenantId", "createdAt"`),
  BookingFee_ruleId_idx: m33Idx("BookingFee", "BookingFee_ruleId_idx", `"ruleId"`),
  BookingFee_practitionerId_idx: m33Idx("BookingFee", "BookingFee_practitionerId_idx", `"practitionerId"`),
  BookingFee_tenantId_patientId_pending_idx: m33Idx("BookingFee", "BookingFee_tenantId_patientId_pending_idx", `"tenantId", "patientId"`, {
    where: `(status = 'PENDING'::text)`,
  }),
  BookingFee_tenantId_paidAt_manual_idx: m33Idx("BookingFee", "BookingFee_tenantId_paidAt_manual_idx", `"tenantId", "paidAt"`, {
    where: `((status = 'PAID'::text) AND ("paidVia" = 'MANUAL'::text))`,
  }),
  Booking_tenantId_cancelledAt_idx: m33Idx("Booking", "Booking_tenantId_cancelledAt_idx", `"tenantId", "cancelledAt"`, {
    where: `("cancelledAt" IS NOT NULL)`,
  }),
  Booking_tenantId_copagoInsurerAt_idx: m33Idx("Booking", "Booking_tenantId_copagoInsurerAt_idx", `"tenantId", "copagoInsurerAt"`, {
    where: `(("copagoInsurerAt" IS NOT NULL) AND ("insurerPaidAt" IS NULL))`,
  }),
  OnlineCharge_feeId_idx: m33Idx("OnlineCharge", "OnlineCharge_feeId_idx", `"feeId"`, { where: `("feeId" IS NOT NULL)` }),
  OnlineCharge_feeId_live_link_key: m33Idx("OnlineCharge", "OnlineCharge_feeId_live_link_key", `"feeId"`, {
    unique: true,
    where: `(("feeId" IS NOT NULL) AND (status = ANY (ARRAY['ACTIVE'::"OnlineChargeStatus", 'AUTHORIZED'::"OnlineChargeStatus"])))`,
  }),
} as const;
const M33_INDEXES = Object.keys(M33_INDEX_DEFS) as (keyof typeof M33_INDEX_DEFS)[];
const M33_UNIQUE_INDEXES = M33_INDEXES.filter((n) => M33_INDEX_DEFS[n].startsWith("CREATE UNIQUE"));
const M33_PROCS = ["booking_close_stamp", "absence_fee_rule_guard", "booking_fee_guard"] as const;
export const M33_TRIGGER_DEFS = {
  Booking_close_stamp:
    `CREATE TRIGGER "Booking_close_stamp" BEFORE UPDATE OF status, "cancelledAt", "cancelledByUserId", "cancelSource", "noShowAt", ` +
    `"noShowByUserId" ON public."Booking" FOR EACH ROW WHEN (((old.status IS DISTINCT FROM new.status) OR ` +
    `(((((old."cancelledAt" IS DISTINCT FROM new."cancelledAt") OR (old."cancelledByUserId" IS DISTINCT FROM new."cancelledByUserId")) OR ` +
    `(old."cancelSource" IS DISTINCT FROM new."cancelSource")) OR (old."noShowAt" IS DISTINCT FROM new."noShowAt")) OR ` +
    `(old."noShowByUserId" IS DISTINCT FROM new."noShowByUserId")))) EXECUTE FUNCTION booking_close_stamp()`,
  AbsenceFeeRule_guard:
    `CREATE TRIGGER "AbsenceFeeRule_guard" BEFORE DELETE OR UPDATE ON public."AbsenceFeeRule" FOR EACH ROW EXECUTE FUNCTION absence_fee_rule_guard()`,
  AbsenceFeeRule_no_truncate:
    `CREATE TRIGGER "AbsenceFeeRule_no_truncate" BEFORE TRUNCATE ON public."AbsenceFeeRule" FOR EACH STATEMENT EXECUTE FUNCTION absence_fee_rule_guard()`,
  BookingFee_guard:
    `CREATE TRIGGER "BookingFee_guard" BEFORE INSERT OR DELETE OR UPDATE ON public."BookingFee" FOR EACH ROW EXECUTE FUNCTION booking_fee_guard()`,
  BookingFee_no_truncate:
    `CREATE TRIGGER "BookingFee_no_truncate" BEFORE TRUNCATE ON public."BookingFee" FOR EACH STATEMENT EXECUTE FUNCTION booking_fee_guard()`,
} as const;
const M33_TRIGGERS = Object.keys(M33_TRIGGER_DEFS) as (keyof typeof M33_TRIGGER_DEFS)[];
// (Las listas de triggers de Booking antes / después de M33 se podaron en CF6a Paso 0 con `pre.M33.bookingTriggers`: el
// `--post` exige la lista acumulada de `bookingTriggersExpected`, con base en `M33B_BOOKING_TRIGGERS_AFTER`.)

/**
 * Candidatos del backfill 4B (B0 de M33), escritos UNA vez con los MISMOS filtros que el migration.sql: el último evento de
 * 3A por turno, y vale solo si es un «pasar a la OS» con `fromCents` entero de hasta 9 dígitos y ≤ $1.000.000. `cutoff` = el
 * parámetro posicional del corte (`post`: el started_at de M33; lo escrito después por el código viejo no cuenta).
 * [AUS-MIG10] re-ejecuta el SQL REAL del archivo y compara su total con `m33F2DeferredExpected`.
 */
const m33DeferSql = (cutoff?: string) => `
  SELECT a."tenantId", a."entityId" AS "bookingId", a."createdAt", a."actorId", a."cents"
    FROM (
      SELECT DISTINCT ON (e."tenantId", e."entityId")
             e."tenantId", e."entityId", e."action", e."createdAt", e."actorId",
             CASE WHEN jsonb_typeof(e."payload"->'fromCents') = 'number'
                       AND (e."payload"->>'fromCents') ~ '^[0-9]{1,9}$'
                  THEN (e."payload"->>'fromCents')::integer END AS "cents"
        FROM "AuditEvent" e
       WHERE e."entity" = 'Booking' AND e."entityId" IS NOT NULL
         AND e."action" IN ('booking.copago.insurer_defer', 'booking.copago.insurer_undefer')${cutoff ? `
         AND e."createdAt" < ${cutoff}` : ""}
       ORDER BY e."tenantId", e."entityId", e."createdAt" DESC, e."id" DESC
    ) a
   WHERE a."action" = 'booking.copago.insurer_defer' AND a."cents" IS NOT NULL AND a."cents" <= 100000000`;

/**
 * Lo que el backfill 4B VA a marcar sobre los datos de hoy. Era el `pre.M33.f2Deferred` (podado en CF6a Paso 0 con el flag
 * `--f2-deferred`, M33 ya aplicada); el precheck ya no lo usa y queda exportado para [AUS-MIG10]. Sin la condición
 * `"copagoInsurerAt" IS NULL` del UPDATE: antes de M33 la columna no existe (y todas serían NULL).
 */
export async function m33F2DeferredExpected(tx: Tx): Promise<number> {
  return scalar(
    tx,
    `SELECT count(*) AS n FROM (${m33DeferSql()}) d JOIN "Booking" b ON b."id" = d."bookingId" AND b."tenantId" = d."tenantId"
      WHERE b."copagoCents" = 0 AND b."patientId" IS NOT NULL AND b."insurerPaidAt" IS NULL`
  );
}

/**
 * El que era `post.M33.f2Backfill`: cada turno marcado «A cargo de la OS» sale del audit de 3A (mismo instante, quién y
 * monto que el último «pasar a la OS» anterior al corte) y, si se pasa el número de antes del deploy (`f2Deferred`), el
 * total coincide. Corte = el started_at de M33 en _prisma_migrations. Era de UN solo uso (A.0 hallazgo 3 de CF6): con prod
 * viva, la 4B nueva marca turnos con la app (sin evento de 3A) y daría FAIL falso, así que desde CF6a Paso 0 el `--post`
 * lo deja en SKIP con el sello del 16-nov. Exportado para que [AUS-MIG10]/[AUS-MIG13] lo corran en ROLLBACK (que pueda dar
 * FAIL, no solo PASS).
 */
export async function m33F2BackfillCheck(
  tx: Tx,
  o: { f2Deferred: number | null; cutoff?: Date }
): Promise<Pick<CheckRow, "status" | "detail">> {
  let cutoff = o.cutoff ?? null;
  if (!cutoff) {
    const r = await rows<{ at: Date | null }>(
      tx,
      `SELECT started_at AS at FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL AND rolled_back_at IS NULL`,
      migrationName("M33")
    );
    cutoff = r[0]?.at ?? null;
    if (!cutoff) return fail("M33 no está aplicada (o quedó rolled back)");
  }
  const bad = await rows<{ id: string }>(
    tx,
    `SELECT b."id" FROM "Booking" b
       LEFT JOIN (${m33DeferSql("$1::timestamp")}) d ON d."bookingId" = b."id" AND d."tenantId" = b."tenantId"
      WHERE b."copagoInsurerAt" IS NOT NULL
        AND (d."bookingId" IS NULL OR d."createdAt" <> b."copagoInsurerAt" OR d."cents" <> b."copagoInsurerCents"
             OR d."actorId" IS DISTINCT FROM b."copagoInsurerById")
      ORDER BY 1 LIMIT 11`,
    // timestamp sin zona (UTC) como la columna: el Date de JS se pasa como texto ISO sin la Z.
    cutoff.toISOString().replace("T", " ").replace("Z", "")
  );
  const n = await scalar(tx, `SELECT count(*) AS n FROM "Booking" WHERE "copagoInsurerAt" IS NOT NULL`);
  if (bad.length) {
    return fail(
      `${bad.length > 10 ? "más de 10" : bad.length} turnos marcados que no salen del audit de 3A (ids: ${list(bad.slice(0, 10).map((x) => x.id), 10)})`
    );
  }
  if (o.f2Deferred != null && n !== o.f2Deferred) return fail(`${n} turnos «A cargo de la OS» ≠ ${o.f2Deferred} del --pre`);
  return pass(
    `${n} turnos «A cargo de la OS», todos con su «pasar a la OS» del audit` +
      (o.f2Deferred != null ? ` (= ${o.f2Deferred} del --pre)` : "")
  );
}

// ─── M34 + M35 (BC4 · Archivados, ADR-050) ──────────────────────────────────

/** Las 25 columnas de M34 (todas NULL, sin DEFAULT: ADD COLUMN solo de catálogo). */
const M34_COLUMNS = [
  "Patient.archivedByUserId",
  "Patient.portalUnlinkedUserId",
  "Patient.portalUnlinkedAt",
  "Booking.archivedAt",
  "Booking.archivedByUserId",
  "PatientFile.archivedAt",
  "PatientFile.archivedByUserId",
  "Service.archivedAt",
  "Service.archivedByUserId",
  "Insurer.archivedAt",
  "Insurer.archivedByUserId",
  "Condition.archivedAt",
  "Condition.archivedByUserId",
  "PlanTemplate.archivedByUserId",
  "Exercise.archivedByUserId",
  "TenantDiagnosis.archivedByUserId",
  "ScheduleException.archivedAt",
  "ScheduleException.archivedByUserId",
  "TimeBlock.deletedByUserId",
  "Membership.archivedAt",
  "Membership.archivedByUserId",
  "UserProfile.archivedAt",
  "UserProfile.archivedReason",
  "PatientUserProfile.archivedAt",
  "PatientUserAddress.archivedReason",
] as const;
/** «udt NULLABLE default» (information_schema). Los timestamp, con precisión 3 (lo chequea aparte). */
const M34_COLUMN_SHAPE: Record<(typeof M34_COLUMNS)[number], string> = Object.fromEntries(
  M34_COLUMNS.map((c) => [c, /\.(archivedAt|portalUnlinkedAt)$/.test(c) ? "timestamp YES -" : "text YES -"])
) as Record<(typeof M34_COLUMNS)[number], string>;
/** `pg_get_constraintdef` de los 7 CHECK, grabados del Docker después de `migrate deploy` (14-nov). */
export const M34_CHECK_DEFS = {
  Patient_portal_unlinked_check: `CHECK ((("portalUnlinkedUserId" IS NULL) = ("portalUnlinkedAt" IS NULL)))`,
  Booking_archived_check: `CHECK ((("archivedAt" IS NULL) OR (status = 'CANCELLED'::"BookingStatus")))`,
  Insurer_archived_check: `CHECK ((("archivedAt" IS NULL) OR ((NOT active) AND (NOT "isParticular"))))`,
  Condition_archived_check: `CHECK ((("archivedAt" IS NULL) OR ("tenantId" IS NOT NULL)))`,
  Membership_archived_check: `CHECK ((("archivedAt" IS NULL) OR ("disabledAt" IS NOT NULL)))`,
  // ARC-MIG-H1: con COALESCE (desvío del SQL de §B): sin él una cuenta archivada SIN motivo pasaba (NULL del IN).
  UserProfile_archived_check:
    `CHECK (COALESCE(((("archivedAt" IS NULL) AND ("archivedReason" IS NULL)) OR (("archivedAt" IS NOT NULL) AND ` +
    `("disabledAt" IS NOT NULL) AND ("archivedReason" = ANY (ARRAY['portal_self'::text, 'platform'::text])))), false))`,
  PatientUserAddress_archivedReason_check:
    `CHECK ((("archivedReason" IS NULL) OR (("archivedAt" IS NOT NULL) AND ("archivedReason" = ANY (ARRAY['user'::text, 'account'::text])))))`,
} as const;
const M34_CHECKS = Object.keys(M34_CHECK_DEFS) as (keyof typeof M34_CHECK_DEFS)[];
/** Los 4 parciales de M35 (`pg_get_indexdef` del Docker): un vivo por clave; el archivado no ocupa. */
export const M35_NEW_UNIQUES = {
  Patient_tenantId_documentId_live_key:
    `CREATE UNIQUE INDEX "Patient_tenantId_documentId_live_key" ON public."Patient" USING btree ("tenantId", "documentId") WHERE ("archivedAt" IS NULL)`,
  Insurer_tenantId_name_live_key:
    `CREATE UNIQUE INDEX "Insurer_tenantId_name_live_key" ON public."Insurer" USING btree ("tenantId", name) WHERE ("archivedAt" IS NULL)`,
  ScheduleException_practitionerId_date_live_key:
    `CREATE UNIQUE INDEX "ScheduleException_practitionerId_date_live_key" ON public."ScheduleException" USING btree ("practitionerId", date) ` +
    `WHERE (("practitionerId" IS NOT NULL) AND ("archivedAt" IS NULL))`,
  ScheduleException_tenantId_date_tenantwide_live_key:
    `CREATE UNIQUE INDEX "ScheduleException_tenantId_date_tenantwide_live_key" ON public."ScheduleException" USING btree ("tenantId", date) ` +
    `WHERE (("practitionerId" IS NULL) AND ("archivedAt" IS NULL))`,
} as const;
const M35_UNIQUES = Object.keys(M35_NEW_UNIQUES) as (keyof typeof M35_NEW_UNIQUES)[];
/**
 * Los 4 que M35 borró, con su definición EXACTA de antes (`pg_get_indexdef` del Docker con M33, 14-nov). El `--pre` los
 * exigía así hasta el push del 16-nov (`pre.M35.oldUniques`, podado en CF6a Paso 0); hoy el `post.M35.uniques` exige que no
 * existan.
 */
export const M35_DROPPED = {
  Patient_tenantId_documentId_key:
    `CREATE UNIQUE INDEX "Patient_tenantId_documentId_key" ON public."Patient" USING btree ("tenantId", "documentId")`,
  Insurer_tenantId_name_key: `CREATE UNIQUE INDEX "Insurer_tenantId_name_key" ON public."Insurer" USING btree ("tenantId", name)`,
  ScheduleException_practitionerId_date_key:
    `CREATE UNIQUE INDEX "ScheduleException_practitionerId_date_key" ON public."ScheduleException" USING btree ("practitionerId", date) ` +
    `WHERE ("practitionerId" IS NOT NULL)`,
  ScheduleException_tenantId_date_tenantwide_key:
    `CREATE UNIQUE INDEX "ScheduleException_tenantId_date_tenantwide_key" ON public."ScheduleException" USING btree ("tenantId", date) ` +
    `WHERE ("practitionerId" IS NULL)`,
} as const;
const M35_DROPPED_NAMES = Object.keys(M35_DROPPED) as (keyof typeof M35_DROPPED)[];
// BC4 no suma triggers: Booking sigue con exactamente los dos de M30 y M33 (y el tercero de M33b si ya está aplicada; ver
// `bookingTriggersExpected`, que reemplaza al `M34_BOOKING_TRIGGERS` de BC4).

// ─── M33b (CZ · guardas del «Import deshecho» y del autor clínico; §H-1 y §H-2 de BC3) ─────────────────────────

/** El índice de REP-PERF-1, con su definición EXACTA (`pg_get_indexdef` del Docker tras `migrate deploy`, 15-nov). */
export const M33B_INDEX_DEFS = {
  PatientImportRow_batchId_resultPatientId_idx:
    `CREATE INDEX "PatientImportRow_batchId_resultPatientId_idx" ON public."PatientImportRow" USING btree ("batchId", "resultPatientId")`,
} as const;
const M33B_INDEXES = Object.keys(M33B_INDEX_DEFS) as (keyof typeof M33B_INDEX_DEFS)[];
export const M33B_PROCS = ["booking_reject_import_undone", "clinical_author_immutable_guard"] as const;
/**
 * Los 3 triggers con su definición EXACTA, cláusula WHEN incluida (`pg_get_triggerdef` del Docker tras `migrate deploy`,
 * 15-nov): sin el WHEN, el de Booking leería la ficha en cada UPDATE de `patientId` aunque no cambie (el primer IF de la
 * función lo corta igual) y los del autor dispararían en cada UPDATE que nombre la columna.
 */
export const M33B_TRIGGER_DEFS = {
  Booking_reject_import_undone:
    `CREATE TRIGGER "Booking_reject_import_undone" BEFORE INSERT OR UPDATE OF "patientId" ON public."Booking" FOR EACH ROW ` +
    `WHEN ((new."patientId" IS NOT NULL)) EXECUTE FUNCTION booking_reject_import_undone()`,
  PatientFile_author_guard:
    `CREATE TRIGGER "PatientFile_author_guard" BEFORE UPDATE OF "authorPractitionerId" ON public."PatientFile" FOR EACH ROW ` +
    `WHEN ((old."authorPractitionerId" IS DISTINCT FROM new."authorPractitionerId")) EXECUTE FUNCTION clinical_author_immutable_guard()`,
  PatientClinicalSummary_author_guard:
    `CREATE TRIGGER "PatientClinicalSummary_author_guard" BEFORE UPDATE OF "authorPractitionerId" ON public."PatientClinicalSummary" ` +
    `FOR EACH ROW WHEN ((old."authorPractitionerId" IS DISTINCT FROM new."authorPractitionerId")) ` +
    `EXECUTE FUNCTION clinical_author_immutable_guard()`,
} as const;
const M33B_TRIGGERS = Object.keys(M33B_TRIGGER_DEFS) as (keyof typeof M33B_TRIGGER_DEFS)[];
/** Booking con M33b: el TERCER trigger (§G-2 de BC3: ZA los revisa juntos; no comparten columnas con efectos). */
export const M33B_BOOKING_TRIGGERS_AFTER = ["Booking_close_stamp", "Booking_import_autoassign", "Booking_reject_import_undone"] as const;

// ─── M36 (CF6a · GD-MIG: sin borrado duro de adjuntos y no reabrir turnos de un «Import deshecho») ──────────────────

/** La función nueva (M36 NO reemplaza la de M33b: su md5 sigue siendo contrato, D-CF6-A3). */
export const M36_PROCS = ["booking_reject_import_undone_reopen"] as const;
/**
 * Los 2 triggers con su definición EXACTA, WHEN incluido (`pg_get_triggerdef` del Docker tras `migrate deploy`, 18-nov). El
 * de PatientFile es el molde de M27 (`m27NoDeleteTriggerDef`) sobre la tabla nueva. El de Booking sin su WHEN leería la
 * ficha en cada UPDATE que nombre `status` (cerrar, «Llegó», el resync): el WHEN deja solo la REAPERTURA de un cerrado
 * (CANCELLED o NO_SHOW → otro que no sea CANCELLED; D-CF6-A4) con paciente.
 */
export const M36_TRIGGER_DEFS = {
  PatientFile_no_hard_delete:
    `CREATE TRIGGER "PatientFile_no_hard_delete" BEFORE DELETE ON public."PatientFile" FOR EACH ROW EXECUTE FUNCTION pp_no_hard_delete()`,
  Booking_reject_import_undone_reopen:
    `CREATE TRIGGER "Booking_reject_import_undone_reopen" BEFORE UPDATE OF status ON public."Booking" FOR EACH ROW ` +
    `WHEN (((old.status = ANY (ARRAY['CANCELLED'::"BookingStatus", 'NO_SHOW'::"BookingStatus"])) AND ` +
    `(new.status <> 'CANCELLED'::"BookingStatus") AND (new.status IS DISTINCT FROM old.status) AND (new."patientId" IS NOT NULL))) ` +
    `EXECUTE FUNCTION booking_reject_import_undone_reopen()`,
} as const;
export const M36_TRIGGERS = Object.keys(M36_TRIGGER_DEFS) as (keyof typeof M36_TRIGGER_DEFS)[];
/** Booking con M36: el CUARTO trigger (los BEFORE corren por nombre; ninguno cambia `status` ni `patientId`). */
export const M36_BOOKING_TRIGGERS_AFTER = [...M33B_BOOKING_TRIGGERS_AFTER, "Booking_reject_import_undone_reopen"] as const;
/** PatientFile con M36: el guard del autor de M33b (BEFORE UPDATE OF autor) y el de borrado (BEFORE DELETE). */
export const M36_PATIENT_FILE_TRIGGERS_AFTER = ["PatientFile_author_guard", "PatientFile_no_hard_delete"] as const;

/**
 * Los triggers que Booking tiene que tener en el `--post`: la lista ACUMULADA (`post.M33.bookingTriggers` y
 * `post.M34.bookingTriggers`). Base 3 desde el push del 16-nov (M30 + M33 + M33b, todas aplicadas); 4 con M36. La
 * migración que sume un trigger a Booking agrega su rama acá según `ms.applied`.
 */
function bookingTriggersExpected(ms: MigState): readonly string[] {
  return ms.applied.has(migrationName("M36")) ? M36_BOOKING_TRIGGERS_AFTER : M33B_BOOKING_TRIGGERS_AFTER;
}
/**
 * Las tablas con `pp_no_hard_delete()` en el `--post` (`post.M27.noHardDelete`): las 4 de M27 y, con M36, PatientFile
 * (D-ARC-20). Lista ACUMULADA como la de Booking: `M27_NO_DELETE_TABLES` no se edita (C-GD4).
 */
function noHardDeleteTablesExpected(ms: MigState): readonly string[] {
  return ms.applied.has(migrationName("M36")) ? [...M27_NO_DELETE_TABLES, "PatientFile"] : M27_NO_DELETE_TABLES;
}

/**
 * `pre.M36.absent`: ni la función ni los 2 triggers existen (un trigger por nombre, en cualquier tabla: el nombre es el
 * contrato). Exportado (como los `pre.M36.*` de abajo) para que [CF6-GD-MIG6] lo corra con M36 deshecha en ROLLBACK.
 */
export async function m36AbsentCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const procs = await existingProcs(tx, M36_PROCS);
  const trg = await rows<{ n: string }>(
    tx,
    `SELECT tgname AS n FROM pg_trigger WHERE NOT tgisinternal AND tgname = ANY($1::text[]) ORDER BY 1`,
    [...M36_TRIGGERS]
  );
  const found = [...procs.map((p) => `función ${p}`), ...trg.map((t) => `trigger ${t.n}`)];
  const total = M36_PROCS.length + M36_TRIGGERS.length;
  return found.length === 0
    ? pass(`ninguno de los ${total} objetos existe todavía`)
    : fail(`ya existen (alguien los creó a mano o la migración quedó a medias): ${list(found)}`);
}
/**
 * `pre.M36.targets`: lo que M36 reusa o lee sin tocar. `pp_no_hard_delete()` (M27) y `booking_reject_import_undone()`
 * (M33b) con su md5 (si alguien los cambió, el `--post` de M27 / M33b ya no sería el del repo) y la columna que lee la
 * función nueva (`Patient.archivedReason`, M30).
 */
export async function m36TargetsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return allOf(
    () => md5Check(tx, "pp_no_hard_delete"),
    () => md5Check(tx, "booking_reject_import_undone"),
    () => present(tx, { columns: ["Patient.archivedReason"] })
  );
}
/** `pre.M36.bookingTriggers`: Booking con EXACTAMENTE los 3 de M33b (un trigger a mano frena: el post exige 4 exactos). */
export async function m36BookingTriggersBeforeCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return triggers(tx, "Booking", M33B_BOOKING_TRIGGERS_AFTER);
}
/** `pre.M36.patientFileTriggers`: PatientFile con EXACTAMENTE el guard del autor de M33b. */
export async function m36PatientFileTriggersBeforeCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return triggers(tx, "PatientFile", ["PatientFile_author_guard"]);
}
/**
 * `pre.M36.undoneOpen` (informativo, nunca FAIL): turnos ABIERTOS (PENDING / CONFIRMED) de fichas «Import deshecho». El
 * deshacer los cierra o deja la ficha viva (KEPT), así que se espera 0. M36 no los toca (solo mira la reapertura), pero
 * uno así es un turno colgando de una ficha que Pacientes no muestra: WARN con los ids para revisarlo a mano.
 */
export async function m36UndoneOpenCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const r = await rows<{ id: string }>(
    tx,
    `SELECT b.id FROM "Booking" b JOIN "Patient" p ON p.id = b."patientId" AND p."tenantId" = b."tenantId"
      WHERE p."archivedReason" = 'import_undo' AND b.status IN ('PENDING', 'CONFIRMED')
      ORDER BY b.id LIMIT 11`
  );
  return r.length === 0
    ? pass("0")
    : warn(`${r.length > 10 ? "más de 10" : r.length} turnos abiertos de fichas «Import deshecho» (ids: ${list(r.slice(0, 10).map((x) => x.id), 10)}): revisalos a mano`);
}

// ─── M37 (CF6a · EJP-MIG: «Solo yo» / «Todo el consultorio» en los ejercicios propios, ADR-053) ──────────────────────

/** La columna nueva y su forma «udt NULLABLE default» (information_schema del Docker tras `migrate deploy`, 19-nov). */
export const M37_COLUMN = "Exercise.audience";
export const M37_COLUMN_SHAPE = "text NO 'TENANT'::text";
/**
 * El CHECK con su definición EXACTA (`pg_get_constraintdef` del Docker tras `migrate deploy`, 19-nov). Valores, y un
 * 'AUTHOR' exige consultorio y autor: un global de Plataforma nunca es privado y un privado sin autor no lo vería nadie.
 */
export const M37_CHECK_DEFS = {
  Exercise_audience_check:
    `CHECK (((audience = ANY (ARRAY['AUTHOR'::text, 'TENANT'::text])) AND ((audience = 'TENANT'::text) OR ` +
    `(("tenantId" IS NOT NULL) AND ("createdById" IS NOT NULL)))))`,
} as const;
export const M37_CHECKS = Object.keys(M37_CHECK_DEFS) as (keyof typeof M37_CHECK_DEFS)[];
/** Exercise con M37: exactamente estos CHECK (el de F1 de M31 y el nuevo). Uno de más, creado a mano, frena. */
export const M37_EXERCISE_CHECKS_AFTER = ["Exercise_audience_check", "Exercise_f1_defaults_check"] as const;
/** Lo que el CHECK lee y M37 no toca: tienen que ser `text` (el autor es un id de UserProfile, sin FK; D-CF6-A9). */
export const M37_TARGET_COLUMNS = ["Exercise.tenantId", "Exercise.createdById"] as const;
/**
 * Las 2 policies de Exercise (M2 `rls_policies`), EXACTAS (`pg_policies` del Docker, 19-nov). M37 no las toca: la
 * visibilidad por usuario vive en la app (`lib/plan-gating.ts`), la base no conoce al usuario y prod conecta con BYPASSRLS.
 * El `--pre` y el `--post` exigen las mismas (C-EJP2: si alguien las cambia a mano, el «Solo yo» no lo cuida la base).
 */
export const M37_EXERCISE_POLICIES = {
  exercise_read: { cmd: "SELECT", permissive: "PERMISSIVE", roles: "{public}", qual: `(("tenantId" IS NULL) OR ("tenantId" = app_current_tenant_id()))`, withCheck: null },
  exercise_write: { cmd: "ALL", permissive: "PERMISSIVE", roles: "{public}", qual: `("tenantId" = app_current_tenant_id())`, withCheck: `("tenantId" = app_current_tenant_id())` },
} as const;

/** `pre.M37.absent`: ni la columna ni el CHECK existen (el CHECK por nombre, en cualquier tabla: el nombre es el contrato). */
export async function m37AbsentCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const cols = await existingColumns(tx, [M37_COLUMN]);
  const cons = await rows<{ n: string }>(
    tx,
    `SELECT conname AS n FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conname = ANY($1::text[]) ORDER BY 1`,
    [...M37_CHECKS]
  );
  const found = [...cols.map((c) => `columna ${c}`), ...cons.map((c) => `CHECK ${c.n}`)];
  const total = 1 + M37_CHECKS.length;
  return found.length === 0
    ? pass(`ninguno de los ${total} objetos existe todavía`)
    : fail(`ya existen (alguien los creó a mano o la migración quedó a medias): ${list(found)}`);
}

/**
 * RLS de Exercise igual antes y después (`pre.M37.targets` y `post.M37.rls`): ENABLE + FORCE, EXACTAMENTE las 2 policies
 * con su definición, y ningún trigger (ni deshabilitado: M37 no suma ninguno y la cabecera lo promete; D-CF6-A20 dejó el
 * autor inmutable al guard estático). Exportado para que [CF6-EJP-MIG6] lo haga caer en ROLLBACK.
 */
export async function m37ExerciseRlsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const rel = await rows<{ e: boolean; f: boolean }>(
    tx,
    `SELECT relrowsecurity AS e, relforcerowsecurity AS f FROM pg_class WHERE oid = to_regclass('public."Exercise"')`
  );
  if (!rel[0]) return fail("Exercise no existe");
  const problems: string[] = [];
  if (!rel[0].e || !rel[0].f) problems.push(`RLS ${rel[0].e ? "" : "sin ENABLE "}${rel[0].f ? "" : "sin FORCE"}`.trim());
  const pol = await rows<{ n: string; cmd: string; permissive: string; roles: string; qual: string | null; wc: string | null }>(
    tx,
    `SELECT policyname AS n, cmd, permissive, roles::text AS roles, qual, with_check AS wc FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'Exercise' ORDER BY 1`
  );
  const want = Object.keys(M37_EXERCISE_POLICIES) as (keyof typeof M37_EXERCISE_POLICIES)[];
  const extra = pol.filter((p) => !(want as string[]).includes(p.n)).map((p) => p.n);
  if (extra.length) problems.push(`policies de más: ${extra.join(", ")}`);
  for (const n of want) {
    const p = pol.find((x) => x.n === n);
    const w = M37_EXERCISE_POLICIES[n];
    if (!p) problems.push(`falta la policy ${n}`);
    else if (p.cmd !== w.cmd || p.permissive !== w.permissive || p.roles !== w.roles || p.qual !== w.qual || p.wc !== w.withCheck) {
      problems.push(`${n} distinta a la del repo (${p.cmd} ${p.permissive} ${p.roles}: USING ${p.qual ?? "-"} CHECK ${p.wc ?? "-"})`);
    }
  }
  const trg = await rows<{ n: string }>(
    tx,
    `SELECT tgname AS n FROM pg_trigger WHERE tgrelid = to_regclass('public."Exercise"') AND NOT tgisinternal ORDER BY 1`
  );
  if (trg.length) problems.push(`Exercise tiene triggers (no debería): ${trg.map((t) => t.n).join(", ")}`);
  return problems.length === 0
    ? pass(`Exercise: ENABLE + FORCE; ${want.join(", ")} exactas; sin triggers`)
    : fail(list(problems, 8));
}

/**
 * `pre.M37.targets`: lo que el CHECK de M37 lee sin tocar (`tenantId` y `createdById` son `text`) y la RLS de Exercise tal
 * cual (la que el `--post` vuelve a exigir con `post.M37.rls`).
 */
export async function m37TargetsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return allOf(async () => {
    const r = await rows<{ n: string; t: string }>(
      tx,
      `SELECT table_name || '.' || column_name AS n, udt_name AS t FROM information_schema.columns
        WHERE table_schema = 'public' AND (table_name || '.' || column_name) = ANY($1::text[])`,
      [...M37_TARGET_COLUMNS]
    );
    const bad = M37_TARGET_COLUMNS.filter((c) => r.find((x) => x.n === c)?.t !== "text");
    return bad.length === 0
      ? pass(`${M37_TARGET_COLUMNS.join(" y ")} son text`)
      : fail(`no existen o no son text: ${list(bad.map((c) => `${c} (${r.find((x) => x.n === c)?.t ?? "no existe"})`))}`);
  }, () => m37ExerciseRlsCheck(tx));
}

export type M37AuthorCounts = { own: number; tenants: number; nullAuthor: number; noLiveMember: number; notCreatorRole: number };
/**
 * Los conteos de `pre.M37.authors` (solo números, sin ids ni nombres: SIN PHI). Sobre los ejercicios PROPIOS
 * (`tenantId` NOT NULL, archivados incluidos: se restauran). «Del consultorio» después de M37 (D-CF6-A12): autor NULL, autor
 * sin membresía viva (`archivedAt` NULL) en ese consultorio, o con un rol que ya no crea (ni OWNER ni PRACTITIONER). El
 * suspendido (`disabledAt`) sigue siendo autor (C-EJP4), así que no cuenta.
 */
export async function m37AuthorCounts(tx: Tx): Promise<M37AuthorCounts> {
  const [x] = await rows<Record<string, unknown>>(
    tx,
    `SELECT count(*) AS own,
            count(DISTINCT e."tenantId") AS tenants,
            count(*) FILTER (WHERE e."createdById" IS NULL) AS null_author,
            count(*) FILTER (WHERE e."createdById" IS NOT NULL AND m.id IS NULL) AS no_live,
            count(*) FILTER (WHERE m.id IS NOT NULL AND m.role NOT IN ('OWNER', 'PRACTITIONER')) AS not_creator
       FROM "Exercise" e
       LEFT JOIN "Membership" m ON m."tenantId" = e."tenantId" AND m."userId" = e."createdById" AND m."archivedAt" IS NULL
      WHERE e."tenantId" IS NOT NULL`
  );
  return {
    own: num(x?.own),
    tenants: num(x?.tenants),
    nullAuthor: num(x?.null_author),
    noLiveMember: num(x?.no_live),
    notCreatorRole: num(x?.not_creator),
  };
}
/**
 * `pre.M37.authors` (informativo para el mensaje a TMP, NUNCA FAIL): cuántos propios quedan «del consultorio» el día del
 * deploy (los administran el Titular y el Co-titular). Si la consulta tira, WARN con el motivo (no frena el deploy: M37 no
 * depende de estos números).
 */
export async function m37AuthorsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  await tx.$executeRawUnsafe(`SAVEPOINT m37_authors`);
  try {
    const c = await m37AuthorCounts(tx);
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT m37_authors`);
    return pass(
      `${c.own} propios en ${c.tenants} consultorios · ${c.nullAuthor} sin autor · ${c.noLiveMember} con autor sin membresía viva · ` +
        `${c.notCreatorRole} con autor de un rol que no crea (ni OWNER ni PRACTITIONER)`
    );
  } catch (e) {
    await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT m37_authors`);
    return warn(`no se pudo contar (informativo, no frena): ${errLine(e)}`);
  }
}

/** `post.M37.columns`: `audience` text NOT NULL DEFAULT 'TENANT' (solo catálogo: `atthasmissing`, informativo). */
export async function m37ColumnsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const r = await rows<{ t: string; nullable: string; d: string | null; missing: boolean | null }>(
    tx,
    `SELECT c.udt_name AS t, c.is_nullable AS nullable, c.column_default AS d,
            (SELECT a.atthasmissing FROM pg_attribute a WHERE a.attrelid = to_regclass('public."Exercise"') AND a.attname = 'audience') AS missing
       FROM information_schema.columns c
      WHERE c.table_schema = 'public' AND c.table_name = 'Exercise' AND c.column_name = 'audience'`
  );
  const x = r[0];
  const shape = x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe";
  if (shape !== M37_COLUMN_SHAPE) return fail(`${M37_COLUMN}: ${shape} (≠ ${M37_COLUMN_SHAPE})`);
  // Informativo (molde post.M31.columns): el DEFAULT constante quedó en el catálogo y Exercise no se reescribió; una
  // reescritura posterior (VACUUM FULL, otro ALTER) lo pone en false sin que sea un error.
  return pass(`${M37_COLUMN} ${M37_COLUMN_SHAPE}; DEFAULT solo de catálogo: ${x?.missing ? "sí" : "no (Exercise se reescribió después)"}`);
}
/** `post.M37.checks`: el CHECK convalidado con su definición exacta y Exercise con exactamente sus 2 CHECK. */
export async function m37ChecksCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return allOf(
    () => constraintsByName(tx, M37_CHECKS, "c"),
    async () => {
      const r = await rows<{ n: string; def: string }>(
        tx,
        `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
          WHERE contype = 'c' AND conrelid = to_regclass('public."Exercise"') ORDER BY 1`
      );
      const bad = M37_CHECKS.filter((n) => r.find((x) => x.n === n)?.def !== M37_CHECK_DEFS[n]);
      if (bad.length) return fail(`definición distinta a la del repo (¿creado a mano?): ${list(bad)}`);
      const got = r.map((x) => x.n);
      return got.join("|") === [...M37_EXERCISE_CHECKS_AFTER].join("|")
        ? pass(`definición = la del SQL de M37; Exercise con ${got.join(", ")}`)
        : fail(`Exercise: CHECK [${got.join(", ")}] ≠ [${M37_EXERCISE_CHECKS_AFTER.join(", ")}]`);
    }
  );
}
/** `post.M37.audience` (informativo): ejercicios por valor. Recién migrado, 0 'AUTHOR' (nadie eligió «Solo yo» todavía). */
export async function m37AudienceCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const [x] = await rows<{ t: unknown; a: unknown; g: unknown }>(
    tx,
    `SELECT count(*) FILTER (WHERE audience = 'TENANT') AS t, count(*) FILTER (WHERE audience = 'AUTHOR') AS a,
            count(*) FILTER (WHERE "tenantId" IS NULL) AS g
       FROM "Exercise"`
  );
  return pass(`${num(x?.t)} TENANT (${num(x?.g)} globales) · ${num(x?.a)} AUTHOR`);
}

// ─── M38 (CF6b · PSM-MIG: seña y multa propias del plan, ADR-052) ─────────────────────────────────────────────────────
// RUNBOOK «M38 en prod». 2 tablas nuevas (PlanPolicyRule, PlanDeposit, RLS por tenant), 3 columnas nuevas
// (TreatmentProgram.planRuleId, BookingFee.planRuleId, OnlineChargeAllocation.depositId), 2 NOT NULL relajados
// (BookingFee.ruleId, OnlineChargeAllocation.chargeId), 9 CHECK, 12 FK (8 compuestas), 8 parciales (5 en las tablas nuevas,
// 3 en tablas viejas), 2 funciones nuevas + 3 reemplazadas y 4 triggers. Definiciones EXACTAS (`pg_get_*def` del Docker
// local tras `migrate deploy`, 20-nov), como M33: son las que impiden que la seña cuente dos veces, que un cargo de plan use
// otra regla o aplique lo pagado de antemano, y que la plata del plan cruce de consultorio o de paciente.

export const M38_TABLES = ["PlanPolicyRule", "PlanDeposit"] as const;
/** Las 3 columnas NUEVAS en tablas existentes (las 2 relajadas existen desde M28/M33: `pre.M38.notNull` / `post.M38.columns`). */
export const M38_COLUMNS = ["TreatmentProgram.planRuleId", "BookingFee.planRuleId", "OnlineChargeAllocation.depositId"] as const;
/** Las 2 que pasan de NOT NULL a NULL (la relajación expand): `pre.M38.notNull` exige el estado previo. */
export const M38_RELAXED_COLUMNS = ["BookingFee.ruleId", "OnlineChargeAllocation.chargeId"] as const;
/** Las 2 funciones que M38 CREA; las 3 de M38_REPLACED_MD5 ya existen y se reemplazan. */
export const M38_NEW_PROCS = ["plan_policy_rule_guard", "plan_deposit_guard"] as const;
export const M38_REPLACED_PROCS = Object.keys(M38_REPLACED_MD5) as (keyof typeof M38_REPLACED_MD5)[];
export const M38_PROCS = [...M38_NEW_PROCS, ...M38_REPLACED_PROCS] as const;
/** Las que M38 dice NO tocar (cabecera del SQL): su md5 sigue siendo el de M28/M33 (`post.M38.md5` lo re-exige). */
export const M38_UNTOUCHED_PROCS = [
  "online_charge_guard",
  "online_charge_sync_booking",
  "booking_resync_online_deposit",
  "online_charge_allocation_sync_booking",
] as const;
/** «udt NULLABLE default» de las columnas que M38 crea o relaja (information_schema). */
export const M38_COLUMN_SHAPE: Record<(typeof M38_COLUMNS)[number] | (typeof M38_RELAXED_COLUMNS)[number], string> = {
  "TreatmentProgram.planRuleId": "text YES -",
  "BookingFee.planRuleId": "text YES -",
  "OnlineChargeAllocation.depositId": "text YES -",
  "BookingFee.ruleId": "text YES -",
  "OnlineChargeAllocation.chargeId": "text YES -",
};
/** Las columnas de las 2 tablas nuevas, en orden (timestamps con precisión 3). */
export const M38_TABLE_COLUMN_SHAPE: Record<(typeof M38_TABLES)[number], Record<string, string>> = {
  PlanPolicyRule: {
    id: "text NO -",
    tenantId: "text NO -",
    practitionerId: "text YES -",
    depositKind: "text NO -",
    depositFixedCents: "int4 YES -",
    depositPercentBps: "int4 YES -",
    feeKind: "text NO -",
    feeFixedCents: "int4 YES -",
    feePercentBps: "int4 YES -",
    feeOnNoShow: "bool NO -",
    feeOnLateCancel: "bool NO -",
    chargeViaMp: "bool NO -",
    effectiveFrom: "timestamp NO -",
    effectiveTo: "timestamp YES -",
    createdByUserId: "text YES -",
    closedByUserId: "text YES -",
    createdAt: "timestamp NO CURRENT_TIMESTAMP",
  },
  PlanDeposit: {
    id: "text NO -",
    tenantId: "text NO -",
    programId: "text NO -",
    patientId: "text NO -",
    practitionerId: "text NO -",
    planRuleId: "text NO -",
    amountCents: "int4 NO -",
    status: "text NO 'PENDING'::text",
    idempotencyKey: "text NO -",
    createdByUserId: "text YES -",
    createdAt: "timestamp NO CURRENT_TIMESTAMP",
    paidAt: "timestamp YES -",
    paidVia: "text YES -",
    paymentMethod: "BookingPaymentMethod YES -",
    collectedById: "text YES -",
    paidChargeId: "text YES -",
    waivedAt: "timestamp YES -",
    waivedByUserId: "text YES -",
    waiveReason: "text YES -",
    updatedAt: "timestamp NO -",
  },
};
export const M38_CHECK_DEFS = {
  PlanPolicyRule_deposit_check:
    `CHECK (COALESCE(((("depositKind" = 'NONE'::text) AND ("depositFixedCents" IS NULL) AND ("depositPercentBps" IS NULL)) OR ` +
    `(("depositKind" = 'FIXED'::text) AND (("depositFixedCents" >= 100) AND ("depositFixedCents" <= 100000000)) AND ("depositPercentBps" IS NULL)) OR ` +
    `(("depositKind" = 'PERCENT'::text) AND (("depositPercentBps" >= 1) AND ("depositPercentBps" <= 10000)) AND ("depositFixedCents" IS NULL))), false))`,
  PlanPolicyRule_fee_check:
    `CHECK (COALESCE(((("feeKind" = 'NONE'::text) AND ("feeFixedCents" IS NULL) AND ("feePercentBps" IS NULL) AND (NOT "feeOnNoShow") AND ` +
    `(NOT "feeOnLateCancel")) OR (("feeKind" = 'FIXED'::text) AND (("feeFixedCents" >= 100) AND ("feeFixedCents" <= 100000000)) AND ` +
    `("feePercentBps" IS NULL) AND ("feeOnNoShow" OR "feeOnLateCancel")) OR (("feeKind" = 'PERCENT'::text) AND (("feePercentBps" >= 1) AND ` +
    `("feePercentBps" <= 10000)) AND ("feeFixedCents" IS NULL) AND ("feeOnNoShow" OR "feeOnLateCancel"))), false))`,
  PlanPolicyRule_period_check: `CHECK ((("effectiveTo" IS NULL) OR ("effectiveTo" >= "effectiveFrom")))`,
  PlanDeposit_amount_check: `CHECK ((("amountCents" >= 100) AND ("amountCents" <= 100000000)))`,
  PlanDeposit_idempotencyKey_check: `CHECK (((char_length("idempotencyKey") >= 8) AND (char_length("idempotencyKey") <= 120)))`,
  PlanDeposit_state_check:
    `CHECK (COALESCE((((status = 'PENDING'::text) AND ("paidAt" IS NULL) AND ("paidVia" IS NULL) AND ("paymentMethod" IS NULL) AND ` +
    `("collectedById" IS NULL) AND ("paidChargeId" IS NULL) AND ("waivedAt" IS NULL) AND ("waivedByUserId" IS NULL) AND ("waiveReason" IS NULL)) ` +
    `OR ((status = 'PAID'::text) AND ("paidAt" IS NOT NULL) AND ("paidVia" IS NOT NULL) AND ("waivedAt" IS NULL) AND ("waivedByUserId" IS NULL) ` +
    `AND ("waiveReason" IS NULL)) OR ((status = 'WAIVED'::text) AND ("waivedAt" IS NOT NULL) AND ((("waiveReason" = ANY ` +
    `(ARRAY['manual'::text, 'plan_closed'::text])) AND ("paidVia" IS NULL)) OR (("waiveReason" = 'refunded'::text) AND ("paidVia" = 'ONLINE'::text))))), false))`,
  PlanDeposit_paid_via_check:
    `CHECK (COALESCE(((("paidVia" IS NULL) AND ("paidAt" IS NULL) AND ("paymentMethod" IS NULL) AND ("collectedById" IS NULL) AND ` +
    `("paidChargeId" IS NULL)) OR (("paidVia" = 'MANUAL'::text) AND ("paidAt" IS NOT NULL) AND ("paymentMethod" IS NOT NULL) AND ` +
    `("collectedById" IS NOT NULL) AND ("paidChargeId" IS NULL)) OR (("paidVia" = 'ONLINE'::text) AND ("paidAt" IS NOT NULL) AND ` +
    `("paidChargeId" IS NOT NULL) AND ("paymentMethod" IS NULL) AND ("collectedById" IS NULL))), false))`,
  BookingFee_rule_source_check: `CHECK ((num_nonnulls("ruleId", "planRuleId") = 1))`,
  OnlineChargeAllocation_source_check: `CHECK ((num_nonnulls("chargeId", "depositId") = 1))`,
} as const;
export const M38_CHECKS = Object.keys(M38_CHECK_DEFS) as (keyof typeof M38_CHECK_DEFS)[];
/** Los 2 CHECK «exactamente una» sobre tablas viejas (`pre.M38.absent` los busca por nombre en cualquier tabla). */
export const M38_SOURCE_CHECKS = ["BookingFee_rule_source_check", "OnlineChargeAllocation_source_check"] as const;
export const M38_FK_DEFS = {
  PlanPolicyRule_tenantId_fkey: `FOREIGN KEY ("tenantId") REFERENCES "Tenant"(id) ON DELETE RESTRICT`,
  PlanPolicyRule_practitioner_tenant_fkey: `FOREIGN KEY ("practitionerId", "tenantId") REFERENCES "Practitioner"(id, "tenantId") ON DELETE RESTRICT`,
  TreatmentProgram_planRule_tenant_fkey: `FOREIGN KEY ("planRuleId", "tenantId") REFERENCES "PlanPolicyRule"(id, "tenantId") ON DELETE RESTRICT`,
  PlanDeposit_tenantId_fkey: `FOREIGN KEY ("tenantId") REFERENCES "Tenant"(id) ON DELETE RESTRICT`,
  PlanDeposit_programId_fkey: `FOREIGN KEY ("programId") REFERENCES "TreatmentProgram"(id) ON DELETE RESTRICT`,
  PlanDeposit_program_tenant_fkey: `FOREIGN KEY ("programId", "tenantId") REFERENCES "TreatmentProgram"(id, "tenantId") ON DELETE RESTRICT`,
  PlanDeposit_program_patient_fkey: `FOREIGN KEY ("programId", "patientId") REFERENCES "TreatmentProgram"(id, "patientId") ON DELETE RESTRICT`,
  PlanDeposit_practitioner_tenant_fkey: `FOREIGN KEY ("practitionerId", "tenantId") REFERENCES "Practitioner"(id, "tenantId") ON DELETE RESTRICT`,
  PlanDeposit_planRule_tenant_fkey: `FOREIGN KEY ("planRuleId", "tenantId") REFERENCES "PlanPolicyRule"(id, "tenantId") ON DELETE RESTRICT`,
  OnlineChargeAllocation_depositId_fkey: `FOREIGN KEY ("depositId") REFERENCES "PlanDeposit"(id) ON DELETE RESTRICT`,
  OnlineChargeAllocation_deposit_tenant_patient_fkey:
    `FOREIGN KEY ("depositId", "tenantId", "patientId") REFERENCES "PlanDeposit"(id, "tenantId", "patientId") ON DELETE RESTRICT`,
  BookingFee_planRule_tenant_fkey: `FOREIGN KEY ("planRuleId", "tenantId") REFERENCES "PlanPolicyRule"(id, "tenantId") ON DELETE RESTRICT`,
} as const;
export const M38_FKS = Object.keys(M38_FK_DEFS) as (keyof typeof M38_FK_DEFS)[];
/** Todos los índices de M38 con su definición exacta (los 8 parciales son drift aceptado: NO se borran si migrate dev lo propone). */
export const M38_INDEX_DEFS = {
  PlanPolicyRule_pkey: m32Idx("PlanPolicyRule", "PlanPolicyRule_pkey", "id", { unique: true }),
  PlanPolicyRule_id_tenantId_key: m32Idx("PlanPolicyRule", "PlanPolicyRule_id_tenantId_key", `id, "tenantId"`, { unique: true }),
  PlanPolicyRule_clinic_open_key: m32Idx("PlanPolicyRule", "PlanPolicyRule_clinic_open_key", `"tenantId"`, {
    unique: true,
    where: `(("practitionerId" IS NULL) AND ("effectiveTo" IS NULL))`,
  }),
  PlanPolicyRule_practitioner_open_key: m32Idx("PlanPolicyRule", "PlanPolicyRule_practitioner_open_key", `"tenantId", "practitionerId"`, {
    unique: true,
    where: `(("practitionerId" IS NOT NULL) AND ("effectiveTo" IS NULL))`,
  }),
  PlanPolicyRule_tenantId_practitionerId_effectiveFrom_idx: m32Idx(
    "PlanPolicyRule",
    "PlanPolicyRule_tenantId_practitionerId_effectiveFrom_idx",
    `"tenantId", "practitionerId", "effectiveFrom"`
  ),
  PlanPolicyRule_practitionerId_idx: m32Idx("PlanPolicyRule", "PlanPolicyRule_practitionerId_idx", `"practitionerId"`),
  TreatmentProgram_planRuleId_idx: m32Idx("TreatmentProgram", "TreatmentProgram_planRuleId_idx", `"planRuleId"`, {
    where: `("planRuleId" IS NOT NULL)`,
  }),
  PlanDeposit_pkey: m32Idx("PlanDeposit", "PlanDeposit_pkey", "id", { unique: true }),
  PlanDeposit_id_tenantId_patientId_key: m32Idx("PlanDeposit", "PlanDeposit_id_tenantId_patientId_key", `id, "tenantId", "patientId"`, { unique: true }),
  PlanDeposit_tenantId_idempotencyKey_key: m32Idx("PlanDeposit", "PlanDeposit_tenantId_idempotencyKey_key", `"tenantId", "idempotencyKey"`, {
    unique: true,
  }),
  PlanDeposit_programId_live_key: m32Idx("PlanDeposit", "PlanDeposit_programId_live_key", `"programId"`, {
    unique: true,
    where: `(status = ANY (ARRAY['PENDING'::text, 'PAID'::text]))`,
  }),
  PlanDeposit_programId_idx: m32Idx("PlanDeposit", "PlanDeposit_programId_idx", `"programId"`),
  PlanDeposit_tenantId_createdAt_idx: m32Idx("PlanDeposit", "PlanDeposit_tenantId_createdAt_idx", `"tenantId", "createdAt"`),
  PlanDeposit_practitionerId_idx: m32Idx("PlanDeposit", "PlanDeposit_practitionerId_idx", `"practitionerId"`),
  PlanDeposit_planRuleId_idx: m32Idx("PlanDeposit", "PlanDeposit_planRuleId_idx", `"planRuleId"`),
  PlanDeposit_tenantId_paidAt_manual_idx: m32Idx("PlanDeposit", "PlanDeposit_tenantId_paidAt_manual_idx", `"tenantId", "paidAt"`, {
    where: `((status = 'PAID'::text) AND ("paidVia" = 'MANUAL'::text))`,
  }),
  PlanDeposit_tenantId_patientId_pending_idx: m32Idx("PlanDeposit", "PlanDeposit_tenantId_patientId_pending_idx", `"tenantId", "patientId"`, {
    where: `(status = 'PENDING'::text)`,
  }),
  OnlineChargeAllocation_depositId_idx: m32Idx("OnlineChargeAllocation", "OnlineChargeAllocation_depositId_idx", `"depositId"`, {
    where: `("depositId" IS NOT NULL)`,
  }),
  BookingFee_planRuleId_idx: m32Idx("BookingFee", "BookingFee_planRuleId_idx", `"planRuleId"`, { where: `("planRuleId" IS NOT NULL)` }),
} as const;
export const M38_INDEXES = Object.keys(M38_INDEX_DEFS) as (keyof typeof M38_INDEX_DEFS)[];
const M38_UNIQUE_INDEXES = M38_INDEXES.filter((n) => M38_INDEX_DEFS[n].startsWith("CREATE UNIQUE"));
/** Los 3 parciales de M38 sobre tablas que ya existían (`pre.M38.absent` los busca por nombre). */
export const M38_OLD_TABLE_INDEXES = ["TreatmentProgram_planRuleId_idx", "BookingFee_planRuleId_idx", "OnlineChargeAllocation_depositId_idx"] as const;
export const M38_TRIGGER_DEFS = {
  PlanPolicyRule_guard:
    `CREATE TRIGGER "PlanPolicyRule_guard" BEFORE DELETE OR UPDATE ON public."PlanPolicyRule" FOR EACH ROW EXECUTE FUNCTION plan_policy_rule_guard()`,
  PlanPolicyRule_no_truncate:
    `CREATE TRIGGER "PlanPolicyRule_no_truncate" BEFORE TRUNCATE ON public."PlanPolicyRule" FOR EACH STATEMENT EXECUTE FUNCTION plan_policy_rule_guard()`,
  PlanDeposit_guard:
    `CREATE TRIGGER "PlanDeposit_guard" BEFORE INSERT OR DELETE OR UPDATE ON public."PlanDeposit" FOR EACH ROW EXECUTE FUNCTION plan_deposit_guard()`,
  PlanDeposit_no_truncate:
    `CREATE TRIGGER "PlanDeposit_no_truncate" BEFORE TRUNCATE ON public."PlanDeposit" FOR EACH STATEMENT EXECUTE FUNCTION plan_deposit_guard()`,
} as const;
export const M38_TRIGGERS = Object.keys(M38_TRIGGER_DEFS) as (keyof typeof M38_TRIGGER_DEFS)[];
/** Los destinos de las FK compuestas de M38 sobre tablas viejas (`pre.M38.fkTargets`): únicos y válidos. */
export const M38_FK_TARGETS = ["TreatmentProgram_id_tenantId_key", "TreatmentProgram_id_patientId_key", "Practitioner_id_tenantId_key"] as const;
/** Las tablas que M38 toma con ACCESS EXCLUSIVE (primera sentencia, juntas) y las 2 que lee para las FK nuevas. */
export const M38_LOCK_TABLES = ["TreatmentProgram", "BookingFee", "OnlineChargeAllocation", "Practitioner", "Tenant"] as const;

/**
 * `pre.M38.absent`: no existen las 2 tablas, las 3 columnas, las 2 funciones nuevas, los 2 CHECK de fuente (por nombre, en
 * cualquier tabla) ni los 3 parciales sobre tablas existentes. Exportado (como los `pre.M38.*` de abajo) para que
 * [CF6-MIG38-9] lo corra con M38 deshecha en ROLLBACK.
 */
export async function m38AbsentCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const base = await absent(tx, { tables: M38_TABLES, columns: M38_COLUMNS, procs: M38_NEW_PROCS });
  const con = await rows<{ n: string }>(
    tx,
    `SELECT conname AS n FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conname = ANY($1::text[]) ORDER BY 1`,
    [...M38_SOURCE_CHECKS]
  );
  const idx = await rows<{ n: string }>(
    tx,
    `SELECT relname AS n FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'i' AND relname = ANY($1::text[]) ORDER BY 1`,
    [...M38_OLD_TABLE_INDEXES]
  );
  const more = [...con.map((x) => `CHECK ${x.n}`), ...idx.map((x) => `índice ${x.n}`)];
  const total = M38_TABLES.length + M38_COLUMNS.length + M38_NEW_PROCS.length + M38_SOURCE_CHECKS.length + M38_OLD_TABLE_INDEXES.length;
  if (base.status !== "PASS") return more.length ? fail(`${base.detail}; además: ${list(more)}`) : base;
  return more.length === 0
    ? pass(`ninguno de los ${total} objetos existe todavía`)
    : fail(`ya existen (alguien los creó a mano o la migración quedó a medias): ${list(more)}`);
}
/** `pre.M38.md5`: las 3 funciones que M38 reemplaza tienen el md5 de M28/M33 (enmienda P0-2). */
export async function m38ReplacedMd5Check(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const bad: string[] = [];
  for (const p of M38_REPLACED_PROCS) {
    const got = await md5Of(tx, p);
    if (got.length !== 1) bad.push(`${p}(): ${got.length === 0 ? "no existe" : `${got.length} sobrecargas`}`);
    else if (got[0] !== M38_REPLACED_MD5[p]) bad.push(`${p}(): md5 ${got[0]} (≠ ${M38_REPLACED_MD5[p]})`);
  }
  return bad.length === 0
    ? pass(`${M38_REPLACED_PROCS.join(", ")} con el md5 de M28/M33 (lo que el CREATE OR REPLACE de M38 supone como base)`)
    : fail(`${list(bad)}: la función de prod no es la de M28/M33; frená y compará con el migration.sql antes de reemplazarla`);
}
/** `pre.M38.notNull`: `BookingFee.ruleId` y `OnlineChargeAllocation.chargeId` son NOT NULL (el estado que M38 relaja). */
export async function m38NotNullCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const r = await rows<{ n: string; nullable: string }>(
    tx,
    `SELECT table_name || '.' || column_name AS n, is_nullable AS nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND (table_name || '.' || column_name) = ANY($1::text[])`,
    [...M38_RELAXED_COLUMNS]
  );
  const bad = M38_RELAXED_COLUMNS.filter((c) => r.find((x) => x.n === c)?.nullable !== "NO");
  return bad.length === 0 ? pass(`${M38_RELAXED_COLUMNS.join(" y ")} son NOT NULL`) : fail(`no son NOT NULL (¿alguien las relajó a mano?): ${list(bad)}`);
}
/** `pre.M38.fkTargets`: los únicos que las FK compuestas de M38 referencian existen, son únicos y válidos. */
export async function m38FkTargetsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const r = await rows<{ n: string; u: boolean; v: boolean }>(
    tx,
    `SELECT c.relname AS n, i.indisunique AS u, i.indisvalid AS v FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[])`,
    [...M38_FK_TARGETS]
  );
  const bad = M38_FK_TARGETS.filter((n) => !r.find((x) => x.n === n && x.u && x.v));
  return bad.length === 0 ? pass(`${M38_FK_TARGETS.join(", ")} únicos y válidos`) : fail(`faltan, no son únicos o quedaron inválidos: ${list(bad)}`);
}
/**
 * `pre.M38.activity` (WARN, nunca FAIL): pagos del plan ACTIVE / AUTHORIZED. Un webhook de un pago del plan inserta una
 * asignación y valida su FK a TreatmentProgram: con M38 esperando el ACCESS EXCLUSIVE es el candidato a 40P01 (RUNBOOK
 * «M38 en prod»). Los locks en vuelo los mira `pre.activity.locks` (enmienda P0-4). Solo conteos.
 */
export async function m38ActivityCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const [x] = await rows<{ a: unknown; z: unknown }>(
    tx,
    `SELECT count(*) FILTER (WHERE status = 'ACTIVE') AS a, count(*) FILTER (WHERE status = 'AUTHORIZED') AS z
       FROM "OnlineCharge" WHERE "programId" IS NOT NULL AND status IN ('ACTIVE', 'AUTHORIZED')`
  );
  const a = num(x?.a);
  const z = num(x?.z);
  return a + z === 0
    ? pass("0 pagos del plan en vuelo")
    : warn(`${a} links del plan ACTIVE · ${z} AUTHORIZED: un webhook durante el deploy puede dar 40P01 (deployá fuera del horario del turnero; si cae, resolve --rolled-back y reintentar)`);
}
export type M38PlanBookingDeposits = { paidBookings: number; paidTenants: number; liveLinks: number; liveTenants: number };
/**
 * Lo que `pre.M38.planBookingDeposits` cuenta (solo números, SIN PHI): turnos de plan con una seña POR TURNO pagada (directa
 * o imputada, la fórmula de M28) y links DEPOSIT vivos de turnos de plan. Con M38 + CF6b un turno de plan deja de ofrecer
 * seña por turno (C-PSM7), pero lo existente NO se migra: la seña pagada sigue contando y el link vivo se puede pagar hasta
 * vencer. Va en el mensaje a TMP.
 */
export async function m38PlanBookingDeposits(tx: Tx): Promise<M38PlanBookingDeposits> {
  const [x] = await rows<Record<string, unknown>>(
    tx,
    `WITH paid AS (
       SELECT DISTINCT b."tenantId", b."id" FROM "Booking" b
         JOIN "OnlineCharge" c ON c."tenantId" = b."tenantId"
          AND ((c."bookingId" = b."id" AND c."imputedBookingId" IS NULL) OR c."imputedBookingId" = b."id")
        WHERE b."programId" IS NOT NULL AND COALESCE(c."imputedKind", c."kind") = 'DEPOSIT' AND c."status" = 'PAID'
     ), live AS (
       SELECT c."tenantId", c."id" FROM "OnlineCharge" c JOIN "Booking" b ON b."id" = c."bookingId" AND b."tenantId" = c."tenantId"
        WHERE b."programId" IS NOT NULL AND c."kind" = 'DEPOSIT' AND c."status" IN ('ACTIVE', 'AUTHORIZED')
     )
     SELECT (SELECT count(*) FROM paid) AS pb, (SELECT count(DISTINCT "tenantId") FROM paid) AS pt,
            (SELECT count(*) FROM live) AS ll, (SELECT count(DISTINCT "tenantId") FROM live) AS lt`
  );
  return { paidBookings: num(x?.pb), paidTenants: num(x?.pt), liveLinks: num(x?.ll), liveTenants: num(x?.lt) };
}
/** `pre.M38.planBookingDeposits` (informativo, nunca FAIL; si la consulta tira, WARN con el motivo). */
export async function m38PlanBookingDepositsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  // SAVEPOINT propio (molde m37AuthorsCheck): sin él, una consulta que tira deja la tx abortada y el WARN no se podría dar.
  await tx.$executeRawUnsafe(`SAVEPOINT m38_plan_deposits`);
  try {
    const d = await m38PlanBookingDeposits(tx);
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT m38_plan_deposits`);
    return pass(
      `${d.paidBookings} turnos de plan con seña por turno pagada (${d.paidTenants} consultorios) · ${d.liveLinks} links de seña vivos ` +
        `de turnos de plan (${d.liveTenants} consultorios): no se migran (siguen contando / se pueden pagar hasta vencer); van en el mensaje a TMP`
    );
  } catch (e) {
    await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT m38_plan_deposits`);
    return warn(`no se pudo contar (informativo, no frena): ${errLine(e)}`);
  }
}

/** `post.M38.columns`: las 3 nuevas, las 2 relajadas y las de las 2 tablas, exactas (timestamps con precisión 3). */
export async function m38ColumnsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const cols = [...M38_COLUMNS, ...M38_RELAXED_COLUMNS];
  const r = await rows<{ n: string; t: string; nullable: string; d: string | null; prec: number | null }>(
    tx,
    `SELECT table_name || '.' || column_name AS n, udt_name AS t, is_nullable AS nullable, column_default AS d,
            datetime_precision::int AS prec
       FROM information_schema.columns
      WHERE table_schema = 'public' AND ((table_name || '.' || column_name) = ANY($1::text[]) OR table_name = ANY($2::text[]))`,
    cols,
    [...M38_TABLES]
  );
  const shape = (x: (typeof r)[number] | undefined) => (x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe");
  const bad: string[] = [];
  for (const c of cols) {
    const x = r.find((y) => y.n === c);
    if (shape(x) !== M38_COLUMN_SHAPE[c]) bad.push(`${c}: ${shape(x)} (≠ ${M38_COLUMN_SHAPE[c]})`);
  }
  for (const t of M38_TABLES) {
    const want = M38_TABLE_COLUMN_SHAPE[t];
    const got = r.filter((y) => y.n.startsWith(`${t}.`));
    for (const [col, w] of Object.entries(want)) {
      const x = got.find((y) => y.n === `${t}.${col}`);
      if (shape(x) !== w) bad.push(`${t}.${col}: ${shape(x)} (≠ ${w})`);
      if (x?.t === "timestamp" && x.prec !== 3) bad.push(`${t}.${col}: precisión ${x.prec} (≠ 3)`);
    }
    if (got.length !== Object.keys(want).length) bad.push(`${t}: ${got.length} columnas (≠ ${Object.keys(want).length})`);
  }
  return bad.length === 0
    ? pass(`tipos, nulabilidad y DEFAULT como el SQL de M38 (${M38_RELAXED_COLUMNS.join(" y ")} relajadas a NULL)`)
    : fail(list(bad));
}
/** `post.M38.checks`: los 9 CHECK validados con su definición exacta; las 2 tablas nuevas sin CHECK de más. */
export async function m38ChecksCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return allOf(
    () => constraintsByName(tx, M38_CHECKS, "c"),
    async () => {
      const r = await rows<{ n: string; def: string }>(
        tx,
        `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
          WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`,
        [...M38_CHECKS]
      );
      const bad = M38_CHECKS.filter((n) => r.find((x) => x.n === n)?.def !== M38_CHECK_DEFS[n]);
      return bad.length === 0 ? pass("definiciones = las del SQL de M38") : fail(`definición distinta a la del repo (¿creado a mano?): ${list(bad)}`);
    },
    async () => {
      const want = M38_CHECKS.filter((n) => M38_TABLES.some((t) => n.startsWith(`${t}_`))).length;
      const v = await checkCount(tx, M38_TABLES, want);
      return v.status === "PASS" ? pass(`las 2 tablas con sus ${want} CHECK y ninguno de más`) : v;
    }
  );
}
/** `post.M38.fks`: las 12 FK (8 compuestas) validadas con su definición exacta. */
export async function m38FksCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return allOf(
    () => constraintsByName(tx, M38_FKS, "f"),
    async () => {
      const r = await rows<{ n: string; def: string }>(
        tx,
        `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
          WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`,
        [...M38_FKS]
      );
      const bad = M38_FKS.filter((n) => r.find((x) => x.n === n)?.def !== M38_FK_DEFS[n]);
      return bad.length === 0 ? pass("definiciones = las del SQL de M38") : fail(`definición distinta a la del repo: ${list(bad)}`);
    }
  );
}
/** `post.M38.indexes`: los 19 índices válidos y exactos (8 parciales con su WHERE); las 2 tablas nuevas sin índices de más. */
export async function m38IndexesCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const r = await rows<{ n: string; def: string; v: boolean; u: boolean }>(
    tx,
    `SELECT c.relname AS n, pg_get_indexdef(i.indexrelid) AS def, i.indisvalid AS v, i.indisunique AS u
       FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[])`,
    [...M38_INDEXES]
  );
  const missing = M38_INDEXES.filter((n) => !r.find((x) => x.n === n && x.v));
  if (missing.length) return fail(`faltan o quedaron inválidos (indisvalid = false): ${list(missing)}`);
  const badDef = M38_INDEXES.filter((n) => r.find((x) => x.n === n)?.def !== M38_INDEX_DEFS[n]);
  if (badDef.length) return fail(`con otra definición: ${list(badDef)}`);
  const notUnique = M38_UNIQUE_INDEXES.filter((n) => !r.find((x) => x.n === n)?.u);
  if (notUnique.length) return fail(`no son únicos: ${list(notUnique)}`);
  const extra = await rows<{ n: string }>(
    tx,
    `SELECT indexname AS n FROM pg_indexes WHERE schemaname = 'public' AND tablename = ANY($1::text[]) AND indexname <> ALL($2::text[])`,
    [...M38_TABLES],
    [...M38_INDEXES]
  );
  if (extra.length) return fail(`índices de más en las tablas nuevas: ${list(extra.map((x) => x.n))}`);
  const partial = M38_INDEXES.filter((n) => M38_INDEX_DEFS[n].includes(" WHERE ")).length;
  return pass(`${M38_INDEXES.length} índices válidos y exactos; ${M38_UNIQUE_INDEXES.length} únicos; ${partial} parciales (drift aceptado)`);
}
/** `post.M38.triggers`: los 4 triggers exactos y habilitados; las 2 tablas nuevas con exactamente esos. */
export async function m38TriggersCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const r = await rows<{ n: string; def: string }>(
    tx,
    `SELECT tgname AS n, pg_get_triggerdef(oid) AS def FROM pg_trigger
      WHERE tgrelid IN (to_regclass('public."PlanPolicyRule"'), to_regclass('public."PlanDeposit"')) AND NOT tgisinternal AND tgenabled <> 'D'`
  );
  const bad = M38_TRIGGERS.filter((n) => r.find((x) => x.n === n)?.def !== M38_TRIGGER_DEFS[n]);
  if (bad.length) return fail(`faltan, deshabilitados o distintos: ${list(bad)}`);
  return r.length === M38_TRIGGERS.length ? pass(M38_TRIGGERS.join(", ")) : fail(`${r.length} triggers en las 2 tablas (≠ ${M38_TRIGGERS.length})`);
}
/** `post.M38.rls`: las 2 tablas con ENABLE + FORCE y exactamente la policy de tenant. */
export async function m38RlsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return rlsAndPolicies(tx, {
    PlanPolicyRule: ["PlanPolicyRule_tenant_isolation:ALL"],
    PlanDeposit: ["PlanDeposit_tenant_isolation:ALL"],
  });
}
/** `post.M38.md5`: las 5 funciones de M38 con el md5 del repo (INVOKER, search_path fijo) y las 4 que no toca, intactas. */
export async function m38Md5Check(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return allOf(
    ...[...M38_PROCS, ...M38_UNTOUCHED_PROCS].map((p) => () => md5Check(tx, p)),
    () => invokerWithSearchPath(tx, M38_PROCS)
  );
}
/**
 * `post.M38.sources`: ninguna fila de BookingFee / OnlineChargeAllocation viola «exactamente una» regla / fuente (el CHECK
 * lo garantiza; esto confirma que nadie lo creó NOT VALID). Cuántas usan la regla del plan o la seña es INFORMATIVO (recién
 * migrado da 0; con prod viva crece y no es un error: mismo criterio que los backfills sellados, PSM-MIG-H1).
 */
export async function m38SourcesCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const [x] = await rows<Record<string, unknown>>(
    tx,
    `SELECT (SELECT count(*) FROM "BookingFee" WHERE num_nonnulls("ruleId", "planRuleId") <> 1) AS fee_bad,
            (SELECT count(*) FROM "OnlineChargeAllocation" WHERE num_nonnulls("chargeId", "depositId") <> 1) AS alloc_bad,
            (SELECT count(*) FROM "BookingFee" WHERE "planRuleId" IS NOT NULL) AS fee_plan,
            (SELECT count(*) FROM "OnlineChargeAllocation" WHERE "depositId" IS NOT NULL) AS alloc_dep,
            (SELECT count(*) FROM "TreatmentProgram" WHERE "planRuleId" IS NOT NULL) AS programs,
            (SELECT count(*) FROM "PlanPolicyRule") AS rules,
            (SELECT count(*) FROM "PlanDeposit") AS deposits`
  );
  const bad: string[] = [];
  if (num(x?.fee_bad)) bad.push(`${num(x?.fee_bad)} cargos sin exactamente una regla`);
  if (num(x?.alloc_bad)) bad.push(`${num(x?.alloc_bad)} asignaciones sin exactamente una fuente`);
  if (bad.length) return fail(`${list(bad)} (¿el CHECK quedó NOT VALID o deshabilitado?)`);
  return pass(
    `0 filas fuera de «exactamente una» · ${num(x?.fee_plan)} cargos con la regla del plan · ${num(x?.alloc_dep)} asignaciones de una seña · ` +
      `${num(x?.programs)} planes con foto · ${num(x?.rules)} reglas del plan · ${num(x?.deposits)} señas (recién migrado: todo 0)`
  );
}

// ─── M39 (CF6c · SUP-MIG: constancia del pedido de supresión, ADR-054) ────────────────────────────────────────────────
// RUNBOOK «M39 en prod». 1 tabla SERVICE_ONLY (`PatientErasureRequest`: ENABLE + FORCE, CERO policies), 22 columnas, 6 CHECK
// (la forma de cada estado; P0C-2: el «7» de §C.2 era un error de conteo), 1 FK a SupportThread (RESTRICT, la única razón del
// SHARE ROW EXCLUSIVE breve sobre esa tabla), 5 índices + la PK (3 únicos PARCIALES: un pedido vivo por cuenta y por ticket,
// una cuenta se suprime una vez), 1 función y 2 triggers (nunca se borra; CLOSED congelado; EXECUTED solo los 2 sellos).
// Definiciones EXACTAS (`pg_get_*def` del Docker local tras `migrate deploy`, 21-nov), como M38: los CHECK y los parciales son
// lo que impide confirmar sin identidad, ejecutar dos veces o reabrir un pedido cerrado. NO toca pp_no_hard_delete().

export const M39_TABLE = "PatientErasureRequest";
export const M39_PROCS = ["patient_erasure_request_guard"] as const;
/** «udt NULLABLE default» de las 22 columnas, en el orden del SQL (timestamps con precisión 3). */
export const M39_COLUMN_SHAPE: Record<string, string> = {
  id: "text NO -",
  threadId: "text NO -",
  userId: "text NO -",
  status: "text NO 'OPEN'::text",
  identityVia: "text YES -",
  confirmTokenHash: "text YES -",
  confirmSentAt: "timestamp YES -",
  confirmExpiresAt: "timestamp YES -",
  confirmSends: "int4 NO 0",
  confirmAttempts: "int4 NO 0",
  confirmedAt: "timestamp YES -",
  openedByUserId: "text YES -",
  executedAt: "timestamp YES -",
  executedByUserId: "text YES -",
  result: "jsonb YES -",
  authDeletedAt: "timestamp YES -",
  noticeSentAt: "timestamp YES -",
  closedAt: "timestamp YES -",
  closedByUserId: "text YES -",
  closeReason: "text YES -",
  createdAt: "timestamp NO CURRENT_TIMESTAMP",
  updatedAt: "timestamp NO -",
};
export const M39_CHECK_DEFS = {
  PatientErasureRequest_status_check: `CHECK ((status = ANY (ARRAY['OPEN'::text, 'AWAITING'::text, 'CONFIRMED'::text, 'EXECUTED'::text, 'CLOSED'::text])))`,
  PatientErasureRequest_identity_check:
    `CHECK (COALESCE((((status = ANY (ARRAY['OPEN'::text, 'AWAITING'::text])) AND ("identityVia" IS NULL) AND ` +
    `("confirmedAt" IS NULL)) OR ((status = ANY (ARRAY['CONFIRMED'::text, 'EXECUTED'::text])) AND ("identityVia" = ANY ` +
    `(ARRAY['EMAIL_LINK'::text, 'PORTAL_SESSION'::text])) AND ("confirmedAt" IS NOT NULL)) OR ((status = 'CLOSED'::text) ` +
    `AND (("identityVia" IS NULL) = ("confirmedAt" IS NULL)) AND (("identityVia" IS NULL) OR ("identityVia" = ANY ` +
    `(ARRAY['EMAIL_LINK'::text, 'PORTAL_SESSION'::text]))))), false))`,
  PatientErasureRequest_token_check:
    `CHECK (COALESCE((((status = 'AWAITING'::text) AND ("confirmTokenHash" ~ '^[0-9a-f]{64}$'::text) AND ("confirmSentAt" ` +
    `IS NOT NULL) AND ("confirmExpiresAt" IS NOT NULL) AND ("confirmExpiresAt" > "confirmSentAt") AND ("confirmExpiresAt" ` +
    `<= ("confirmSentAt" + '7 days'::interval))) OR ((status <> 'AWAITING'::text) AND ("confirmTokenHash" IS NULL))), ` +
    `false))`,
  PatientErasureRequest_counters_check:
    `CHECK (((("confirmSends" >= 0) AND ("confirmSends" <= 3)) AND (("confirmAttempts" >= 0) AND ("confirmAttempts" <= ` +
    `10))))`,
  PatientErasureRequest_executed_check:
    `CHECK (COALESCE((((status = 'EXECUTED'::text) AND ("executedAt" IS NOT NULL) AND ("executedByUserId" IS NOT NULL) AND ` +
    `(result IS NOT NULL) AND (jsonb_typeof(result) = 'object'::text) AND (octet_length((result)::text) <= 16384)) OR ` +
    `((status <> 'EXECUTED'::text) AND ("executedAt" IS NULL) AND ("executedByUserId" IS NULL) AND (result IS NULL) AND ` +
    `("authDeletedAt" IS NULL) AND ("noticeSentAt" IS NULL))), false))`,
  PatientErasureRequest_closed_check:
    `CHECK (COALESCE((((status = 'CLOSED'::text) AND ("closedAt" IS NOT NULL) AND ("closeReason" = ANY ` +
    `(ARRAY['not_confirmed'::text, 'expired'::text, 'staff_account'::text, 'withdrawn'::text, 'duplicate'::text, ` +
    `'account_restored'::text]))) OR ((status <> 'CLOSED'::text) AND ("closedAt" IS NULL) AND ("closedByUserId" IS NULL) ` +
    `AND ("closeReason" IS NULL))), false))`,
} as const;
export const M39_CHECKS = Object.keys(M39_CHECK_DEFS) as (keyof typeof M39_CHECK_DEFS)[];
export const M39_FK_DEFS = {
  PatientErasureRequest_threadId_fkey: `FOREIGN KEY ("threadId") REFERENCES "SupportThread"(id) ON DELETE RESTRICT`,
} as const;
const M39_LIVE = `(status = ANY (ARRAY['OPEN'::text, 'AWAITING'::text, 'CONFIRMED'::text]))`;
/** La PK y los 5 índices de M39 con su definición exacta (los 3 parciales son drift aceptado: NO se borran). */
export const M39_INDEX_DEFS = {
  PatientErasureRequest_pkey: m32Idx(M39_TABLE, "PatientErasureRequest_pkey", "id", { unique: true }),
  PatientErasureRequest_threadId_idx: m32Idx(M39_TABLE, "PatientErasureRequest_threadId_idx", `"threadId"`),
  PatientErasureRequest_status_createdAt_idx: m32Idx(M39_TABLE, "PatientErasureRequest_status_createdAt_idx", `status, "createdAt"`),
  PatientErasureRequest_userId_live_key: m32Idx(M39_TABLE, "PatientErasureRequest_userId_live_key", `"userId"`, { unique: true, where: M39_LIVE }),
  PatientErasureRequest_threadId_live_key: m32Idx(M39_TABLE, "PatientErasureRequest_threadId_live_key", `"threadId"`, { unique: true, where: M39_LIVE }),
  PatientErasureRequest_userId_executed_key: m32Idx(M39_TABLE, "PatientErasureRequest_userId_executed_key", `"userId"`, {
    unique: true,
    where: `(status = 'EXECUTED'::text)`,
  }),
} as const;
export const M39_INDEXES = Object.keys(M39_INDEX_DEFS) as (keyof typeof M39_INDEX_DEFS)[];
/** Los 3 únicos PARCIALES (`pre.M39.absent` los busca por nombre en cualquier tabla). */
export const M39_PARTIAL_INDEXES = M39_INDEXES.filter((n) => M39_INDEX_DEFS[n].includes(" WHERE "));
export const M39_TRIGGER_DEFS = {
  PatientErasureRequest_guard:
    `CREATE TRIGGER "PatientErasureRequest_guard" BEFORE DELETE OR UPDATE ON public."PatientErasureRequest" FOR EACH ROW EXECUTE FUNCTION patient_erasure_request_guard()`,
  PatientErasureRequest_no_truncate:
    `CREATE TRIGGER "PatientErasureRequest_no_truncate" BEFORE TRUNCATE ON public."PatientErasureRequest" FOR EACH STATEMENT EXECUTE FUNCTION patient_erasure_request_guard()`,
} as const;
export const M39_TRIGGERS = Object.keys(M39_TRIGGER_DEFS) as (keyof typeof M39_TRIGGER_DEFS)[];
/**
 * Lo que M39 y C-SUP4 (paso 10: el ticket se limpia con centinelas) / C-SUP11 leen de SupportThread: la PK (destino de la FK)
 * y estas columnas (`pre.M39.supportThread`). `createdById` no tiene FK (historia).
 */
export const M39_SUPPORT_THREAD_COLUMNS = [
  "id", "kind", "subject", "status", "createdById", "leadName", "leadEmail", "leadPhone", "leadClinicName", "source", "closedAt",
].map((c) => `SupportThread.${c}`);

/**
 * `pre.M39.absent`: no existen la tabla, la función, los 2 triggers (por nombre, en cualquier tabla) ni los 3 parciales (por
 * nombre). Exportado (como los `pre.M39.*` de abajo) para que [CF6-MIG39-6] lo corra con M39 deshecha en ROLLBACK.
 */
export async function m39AbsentCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const base = await absent(tx, { tables: [M39_TABLE], procs: M39_PROCS });
  const trg = await rows<{ n: string }>(
    tx,
    `SELECT tgname AS n FROM pg_trigger WHERE NOT tgisinternal AND tgname = ANY($1::text[]) ORDER BY 1`,
    [...M39_TRIGGERS]
  );
  const idx = await rows<{ n: string }>(
    tx,
    `SELECT relname AS n FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'i' AND relname = ANY($1::text[]) ORDER BY 1`,
    [...M39_PARTIAL_INDEXES]
  );
  const more = [...trg.map((x) => `trigger ${x.n}`), ...idx.map((x) => `índice ${x.n}`)];
  const total = 1 + M39_PROCS.length + M39_TRIGGERS.length + M39_PARTIAL_INDEXES.length;
  if (base.status !== "PASS") return more.length ? fail(`${base.detail}; además: ${list(more)}`) : base;
  return more.length === 0
    ? pass(`ninguno de los ${total} objetos existe todavía`)
    : fail(`ya existen (alguien los creó a mano o la migración quedó a medias): ${list(more)}`);
}
/** `pre.M39.supportThread`: el destino de la FK (`SupportThread_pkey`, único y válido) y las columnas que lee C-SUP4 paso 10. */
export async function m39SupportThreadCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const [pk] = await rows<{ u: boolean; v: boolean; p: boolean }>(
    tx,
    `SELECT i.indisunique AS u, i.indisvalid AS v, i.indisprimary AS p FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      WHERE c.relnamespace = 'public'::regnamespace AND c.relname = 'SupportThread_pkey'`
  );
  if (!pk || !pk.u || !pk.v || !pk.p) return fail("SupportThread_pkey falta, no es la PK o quedó inválida: la FK de M39 no se puede crear");
  const cols = await present(tx, { columns: M39_SUPPORT_THREAD_COLUMNS });
  return cols.status === "PASS" ? pass(`SupportThread_pkey válida · ${M39_SUPPORT_THREAD_COLUMNS.length} columnas de C-SUP4 presentes`) : cols;
}
export type M39Info = { privacyLeadOpen: number; privacyTenantOpen: number; portalSelf: number; platform: number };
/**
 * Lo que `pre.M39.info` cuenta (solo números, SIN PHI): tickets de privacidad abiertos (LEAD, los que la supresión puede
 * vincular, y TENANT, que la base acepta pero el código no vincula: P0C-7) y cuentas del portal archivadas por la persona
 * («Eliminar mi cuenta», `portal_self`) o por Plataforma (`platform`): son las candidatas a un pedido después del deploy.
 */
export async function m39Info(tx: Tx): Promise<M39Info> {
  const [x] = await rows<Record<string, unknown>>(
    tx,
    `SELECT (SELECT count(*) FROM "SupportThread" WHERE kind = 'LEAD' AND source = 'PRIVACY' AND status = 'OPEN') AS lead_open,
            (SELECT count(*) FROM "SupportThread" WHERE kind = 'TENANT' AND source = 'PRIVACY' AND status = 'OPEN') AS tenant_open,
            (SELECT count(*) FROM "UserProfile" WHERE "archivedReason" = 'portal_self') AS portal_self,
            (SELECT count(*) FROM "UserProfile" WHERE "archivedReason" = 'platform') AS platform`
  );
  return {
    privacyLeadOpen: num(x?.lead_open),
    privacyTenantOpen: num(x?.tenant_open),
    portalSelf: num(x?.portal_self),
    platform: num(x?.platform),
  };
}
/** `pre.M39.info` (informativo, nunca FAIL; si la consulta tira, WARN con el motivo). */
export async function m39InfoCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  // SAVEPOINT propio (molde m38PlanBookingDepositsCheck): sin él, una consulta que tira deja la tx abortada.
  await tx.$executeRawUnsafe(`SAVEPOINT m39_info`);
  try {
    const d = await m39Info(tx);
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT m39_info`);
    return pass(
      `${d.privacyLeadOpen} tickets de privacidad abiertos de la web (LEAD) · ${d.privacyTenantOpen} de un consultorio (TENANT, no se ` +
        `vinculan) · ${d.portalSelf} cuentas del portal dadas de baja por la persona · ${d.platform} archivadas por Plataforma`
    );
  } catch (e) {
    await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT m39_info`);
    return warn(`no se pudo contar (informativo, no frena): ${errLine(e)}`);
  }
}

/** `post.M39.objects`: la tabla con sus 22 columnas exactas (timestamps con precisión 3) y la FK a SupportThread exacta. */
export async function m39ObjectsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const r = await rows<{ c: string; t: string; nullable: string; d: string | null; prec: number | null }>(
    tx,
    `SELECT column_name AS c, udt_name AS t, is_nullable AS nullable, column_default AS d, datetime_precision::int AS prec
       FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`,
    M39_TABLE
  );
  if (r.length === 0) return fail(`${M39_TABLE} no existe`);
  const shape = (x: (typeof r)[number] | undefined) => (x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe");
  const bad: string[] = [];
  for (const [col, w] of Object.entries(M39_COLUMN_SHAPE)) {
    const x = r.find((y) => y.c === col);
    if (shape(x) !== w) bad.push(`${col}: ${shape(x)} (≠ ${w})`);
    if (x?.t === "timestamp" && x.prec !== 3) bad.push(`${col}: precisión ${x.prec} (≠ 3)`);
  }
  const want = Object.keys(M39_COLUMN_SHAPE).length;
  if (r.length !== want) bad.push(`${r.length} columnas (≠ ${want})`);
  if (bad.length) return fail(list(bad));
  const fk = await rows<{ n: string; def: string; v: boolean }>(
    tx,
    `SELECT conname AS n, pg_get_constraintdef(oid) AS def, convalidated AS v FROM pg_constraint
      WHERE contype = 'f' AND conrelid = to_regclass('public."PatientErasureRequest"')`
  );
  const fks = Object.keys(M39_FK_DEFS) as (keyof typeof M39_FK_DEFS)[];
  const badFk = fks.filter((n) => !fk.find((x) => x.n === n && x.v && x.def === M39_FK_DEFS[n]));
  if (badFk.length || fk.length !== fks.length) return fail(`FK distinta, sin validar o de más: ${list(fk.map((x) => x.n))} (≠ ${fks.join(", ")})`);
  return pass(`${M39_TABLE}: ${want} columnas exactas · FK a SupportThread RESTRICT (sin FK a UserProfile: el pedido sobrevive a la supresión)`);
}
/** `post.M39.checks`: los 6 CHECK validados con su definición exacta y ninguno de más (P0C-2). */
export async function m39ChecksCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return allOf(
    () => constraintsByName(tx, M39_CHECKS, "c"),
    async () => {
      const r = await rows<{ n: string; def: string }>(
        tx,
        `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
          WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`,
        [...M39_CHECKS]
      );
      const bad = M39_CHECKS.filter((n) => r.find((x) => x.n === n)?.def !== M39_CHECK_DEFS[n]);
      return bad.length === 0 ? pass("definiciones = las del SQL de M39") : fail(`definición distinta a la del repo (¿creado a mano?): ${list(bad)}`);
    },
    async () => {
      const v = await checkCount(tx, [M39_TABLE], M39_CHECKS.length);
      return v.status === "PASS" ? pass(`la tabla con sus ${M39_CHECKS.length} CHECK y ninguno de más`) : v;
    }
  );
}
/** `post.M39.indexes`: la PK y los 5 índices válidos y exactos (los 3 parciales con su WHERE); ninguno de más. */
export async function m39IndexesCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const r = await rows<{ n: string; def: string; v: boolean; u: boolean }>(
    tx,
    `SELECT c.relname AS n, pg_get_indexdef(i.indexrelid) AS def, i.indisvalid AS v, i.indisunique AS u
       FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      WHERE i.indrelid = to_regclass('public."PatientErasureRequest"')`
  );
  const missing = M39_INDEXES.filter((n) => !r.find((x) => x.n === n && x.v));
  if (missing.length) return fail(`faltan o quedaron inválidos (indisvalid = false): ${list(missing)}`);
  const badDef = M39_INDEXES.filter((n) => r.find((x) => x.n === n)?.def !== M39_INDEX_DEFS[n]);
  if (badDef.length) return fail(`con otra definición (¿sin el WHERE?): ${list(badDef)}`);
  const extra = r.filter((x) => !(M39_INDEXES as string[]).includes(x.n));
  if (extra.length) return fail(`índices de más: ${list(extra.map((x) => x.n))}`);
  const unique = M39_INDEXES.filter((n) => M39_INDEX_DEFS[n].startsWith("CREATE UNIQUE"));
  return pass(`la PK y ${M39_INDEXES.length - 1} índices válidos y exactos; ${unique.length} únicos; ${M39_PARTIAL_INDEXES.length} parciales (drift aceptado)`);
}
/** `post.M39.guard`: md5 de patient_erasure_request_guard() (INVOKER, search_path fijo) y los 2 triggers exactos, los únicos. */
export async function m39GuardCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return allOf(
    () => md5Check(tx, "patient_erasure_request_guard"),
    () => invokerWithSearchPath(tx, M39_PROCS),
    async () => {
      const r = await rows<{ n: string; def: string }>(
        tx,
        `SELECT tgname AS n, pg_get_triggerdef(oid) AS def FROM pg_trigger
          WHERE tgrelid = to_regclass('public."PatientErasureRequest"') AND NOT tgisinternal AND tgenabled <> 'D'`
      );
      const bad = M39_TRIGGERS.filter((n) => r.find((x) => x.n === n)?.def !== M39_TRIGGER_DEFS[n]);
      if (bad.length) return fail(`faltan, deshabilitados o distintos: ${list(bad)}`);
      return r.length === M39_TRIGGERS.length ? pass(M39_TRIGGERS.join(", ")) : fail(`${r.length} triggers en la tabla (≠ ${M39_TRIGGERS.length})`);
    }
  );
}
/** `post.M39.rls`: ENABLE + FORCE y CERO policies (SERVICE_ONLY: ningún GUC la abre). */
export async function m39RlsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return rlsAndPolicies(tx, { [M39_TABLE]: [] });
}

// ─── M40 (CF6d · QF-MIG: «Nota del consultorio», la nota de la fila del import y «Ya importados», ADR-055) ─────────────
// RUNBOOK «M40 en prod». Aditiva: 4 columnas NULL sin DEFAULT (solo catálogo), 3 CHECK y 1 índice PARCIAL; sin tabla, sin
// FK, sin trigger. Definiciones EXACTAS (`pg_get_*def` del Docker tras `migrate deploy`, 22-nov), como M37..M39. Locks:
// ACCESS EXCLUSIVE breve primero sobre PatientImportRow y al final sobre Patient (por eso `ACTIVITY_LOCK_TABLES` suma
// PatientImportRow y `pre.M40.activity` avisa de una importación en vuelo: toma las dos en el otro orden → 40P01).

export const M40_TABLES = ["Patient", "PatientImportRow"] as const;
export const M40_COLUMNS = [
  "Patient.officeNote",
  "Patient.officeNoteUpdatedAt",
  "Patient.officeNoteUpdatedByUserId",
  "PatientImportRow.note",
] as const;
/** «udt NULLABLE default» (information_schema del Docker tras `migrate deploy`); el timestamp con precisión 3. */
export const M40_COLUMN_SHAPE: Record<(typeof M40_COLUMNS)[number], string> = {
  "Patient.officeNote": "text YES -",
  "Patient.officeNoteUpdatedAt": "timestamp YES -",
  "Patient.officeNoteUpdatedByUserId": "text YES -",
  "PatientImportRow.note": "text YES -",
};
/**
 * Los 3 CHECK con su definición EXACTA (`pg_get_constraintdef` del Docker, 22-nov). `'\S'` = al menos un carácter visible
 * (rechaza '', espacios y saltos solos); `char_length` cuenta code points (la app cuenta con `[...s].length`). El sello: fecha
 * y autor juntos, y una nota no nula exige sello (nota NULL con sello = «la borró X»).
 */
export const M40_CHECK_DEFS = {
  PatientImportRow_note_check: `CHECK (((note IS NULL) OR ((char_length(note) <= 2000) AND (note ~ '\\S'::text))))`,
  Patient_officeNote_check:
    `CHECK ((("officeNote" IS NULL) OR ((char_length("officeNote") <= 2000) AND ("officeNote" ~ '\\S'::text))))`,
  Patient_officeNote_stamp_check:
    `CHECK (((("officeNoteUpdatedAt" IS NULL) = ("officeNoteUpdatedByUserId" IS NULL)) AND (("officeNote" IS NULL) OR ` +
    `("officeNoteUpdatedAt" IS NOT NULL))))`,
} as const;
export const M40_CHECKS = Object.keys(M40_CHECK_DEFS) as (keyof typeof M40_CHECK_DEFS)[];
/** El índice PARCIAL (drift aceptado: NO se borra) con su definición exacta. No es único. */
export const M40_INDEX_DEFS = {
  PatientImportRow_tenantId_resultPatientId_applied_idx:
    `CREATE INDEX "PatientImportRow_tenantId_resultPatientId_applied_idx" ON public."PatientImportRow" USING btree ` +
    `("tenantId", "resultPatientId") WHERE (("resultPatientId" IS NOT NULL) AND (status = 'APPLIED'::text))`,
} as const;
export const M40_INDEXES = Object.keys(M40_INDEX_DEFS) as (keyof typeof M40_INDEX_DEFS)[];
/** Lo que el índice parcial lee y M40 no toca: tiene que ser `text` (`pre.M40.targets`). */
export const M40_TARGET_COLUMNS = ["PatientImportRow.tenantId", "PatientImportRow.resultPatientId", "PatientImportRow.status"] as const;

/**
 * `pre.M40.absent`: ni las 4 columnas, ni los 3 CHECK (por nombre, en cualquier tabla: el nombre es el contrato), ni el
 * índice (por nombre). Exportado (como los `pre.M40.*` de abajo) para que [CF6D-MIG6] lo corra con M40 deshecha en ROLLBACK.
 */
export async function m40AbsentCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const cols = await existingColumns(tx, M40_COLUMNS);
  const cons = await rows<{ n: string }>(
    tx,
    `SELECT conname AS n FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conname = ANY($1::text[]) ORDER BY 1`,
    [...M40_CHECKS]
  );
  const idx = await rows<{ n: string }>(
    tx,
    `SELECT relname AS n FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = ANY($1::text[]) ORDER BY 1`,
    [...M40_INDEXES]
  );
  const found = [...cols.map((c) => `columna ${c}`), ...cons.map((c) => `CHECK ${c.n}`), ...idx.map((i) => `índice ${i.n}`)];
  const total = M40_COLUMNS.length + M40_CHECKS.length + M40_INDEXES.length;
  return found.length === 0
    ? pass(`ninguno de los ${total} objetos existe todavía`)
    : fail(`ya existen (alguien los creó a mano o la migración quedó a medias): ${list(found)}`);
}

/**
 * `pre.M40.targets`: lo que el índice parcial lee es `text` (tenantId, resultPatientId, status), el CHECK de estados de la
 * fila es el de M30 (el WHERE del índice depende de 'APPLIED') y PatientImportRow tiene EXACTAMENTE las 21 columnas de M30
 * (una de más, creada a mano, haría fallar el ADD COLUMN o dejaría una forma que el `--post` no espera).
 */
export async function m40TargetsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return allOf(
    async () => {
      const r = await rows<{ n: string; t: string }>(
        tx,
        `SELECT table_name || '.' || column_name AS n, udt_name AS t FROM information_schema.columns
          WHERE table_schema = 'public' AND (table_name || '.' || column_name) = ANY($1::text[])`,
        [...M40_TARGET_COLUMNS]
      );
      const bad = M40_TARGET_COLUMNS.filter((c) => r.find((x) => x.n === c)?.t !== "text");
      return bad.length === 0
        ? pass(`${M40_TARGET_COLUMNS.join(", ")} son text`)
        : fail(`no existen o no son text: ${list(bad.map((c) => `${c} (${r.find((x) => x.n === c)?.t ?? "no existe"})`))}`);
    },
    async () => {
      const r = await rows<{ def: string; v: boolean }>(
        tx,
        `SELECT pg_get_constraintdef(oid) AS def, convalidated AS v FROM pg_constraint
          WHERE contype = 'c' AND conrelid = to_regclass('public."PatientImportRow"') AND conname = 'PatientImportRow_status_check'`
      );
      return r[0]?.v && r[0].def === M30_CHECK_DEFS.PatientImportRow_status_check
        ? pass("PatientImportRow_status_check = el de M30")
        : fail(`PatientImportRow_status_check ${r[0] ? "distinto al de M30 o sin validar" : "no existe"}: el WHERE del índice parcial supone 'APPLIED'`);
    },
    async () => {
      const r = await rows<{ c: string }>(
        tx,
        `SELECT column_name AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'PatientImportRow'`
      );
      const want = Object.keys(M30_TABLE_COLUMN_SHAPE.PatientImportRow);
      const extra = r.map((x) => x.c).filter((c) => !want.includes(c)).sort();
      const missing = want.filter((c) => !r.find((x) => x.c === c));
      return extra.length === 0 && missing.length === 0
        ? pass(`PatientImportRow con las ${want.length} columnas de M30`)
        : fail(`PatientImportRow: ${extra.length ? `de más ${list(extra)}` : ""}${extra.length && missing.length ? " · " : ""}${missing.length ? `faltan ${list(missing)}` : ""}`);
    }
  );
}

export type M40Activity = { draft: number; draftRecent: number; committing: number; undoing: number };
/**
 * Lo que `pre.M40.activity` cuenta (solo números, SIN PHI): lotes abiertos por estado y los DRAFT tocados en los últimos 30
 * minutos (alguien revisando un archivo). Los timestamps son UTC sin zona (Prisma): se comparan contra `now()` en UTC.
 */
export async function m40ActivityCounts(tx: Tx): Promise<M40Activity> {
  const [x] = await rows<Record<string, unknown>>(
    tx,
    `SELECT count(*) FILTER (WHERE status = 'DRAFT') AS draft,
            count(*) FILTER (WHERE status = 'DRAFT'
                               AND greatest("createdAt", "updatedAt") > (now() AT TIME ZONE 'UTC') - interval '30 minutes') AS draft_recent,
            count(*) FILTER (WHERE status = 'COMMITTING') AS committing,
            count(*) FILTER (WHERE status = 'UNDOING') AS undoing
       FROM "PatientImportBatch" WHERE status IN ('DRAFT', 'COMMITTING', 'UNDOING')`
  );
  return { draft: num(x?.draft), draftRecent: num(x?.draft_recent), committing: num(x?.committing), undoing: num(x?.undoing) };
}
/**
 * `pre.M40.activity` (WARN, NUNCA FAIL; molde `pre.M38.activity`): una subida, una confirmación o un deshacer en curso toman
 * Patient y PatientImportRow en el orden inverso al de M40 → candidato a 40P01 (o a 55P03 por el lock_timeout). Con un lote
 * COMMITTING / UNDOING o un DRAFT de menos de 30 minutos, WARN: esperar o pedirle a TMP que no importe durante la ventana.
 * Un DRAFT viejo (abandonado) no toma locks: solo se informa. Si la consulta tira, WARN con el motivo.
 */
export async function m40ActivityCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  await tx.$executeRawUnsafe(`SAVEPOINT m40_activity`);
  try {
    const a = await m40ActivityCounts(tx);
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT m40_activity`);
    const detail =
      `${a.committing} confirmándose · ${a.undoing} deshaciéndose · ${a.draftRecent} en revisión (tocados hace menos de 30 min) · ` +
      `${a.draft - a.draftRecent} borradores viejos`;
    return a.committing + a.undoing + a.draftRecent > 0
      ? warn(`${detail}: hay una importación en curso (candidata a 40P01 / 55P03); esperá a que termine o pedí que no importen durante la ventana`)
      : pass(detail);
  } catch (e) {
    await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT m40_activity`);
    return warn(`no se pudo contar (no frena): ${errLine(e)}`);
  }
}

export type M40Info = { committedBatches: number; tenants: number; prevImportedPatients: number };
/**
 * Lo que `pre.M40.info` cuenta (solo números, SIN PHI): lotes COMMITTED y las fichas vivas con una fila APPLIED en uno de ellos
 * (las que la próxima importación marcaría «Ya importados», C-QF-IMP1).
 */
export async function m40Info(tx: Tx): Promise<M40Info> {
  const [x] = await rows<Record<string, unknown>>(
    tx,
    `SELECT (SELECT count(*) FROM "PatientImportBatch" WHERE status = 'COMMITTED') AS batches,
            (SELECT count(DISTINCT "tenantId") FROM "PatientImportBatch" WHERE status = 'COMMITTED') AS tenants,
            (SELECT count(DISTINCT p.id) FROM "PatientImportRow" r
               JOIN "PatientImportBatch" b ON b.id = r."batchId" AND b."tenantId" = r."tenantId" AND b.status = 'COMMITTED'
               JOIN "Patient" p ON p.id = r."resultPatientId" AND p."tenantId" = r."tenantId" AND p."archivedAt" IS NULL
              WHERE r.status = 'APPLIED' AND r."resultPatientId" IS NOT NULL) AS prev`
  );
  return { committedBatches: num(x?.batches), tenants: num(x?.tenants), prevImportedPatients: num(x?.prev) };
}
/** `pre.M40.info` (informativo para el mensaje a TMP, nunca FAIL; si la consulta tira, WARN con el motivo). */
export async function m40InfoCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  await tx.$executeRawUnsafe(`SAVEPOINT m40_info`);
  try {
    const d = await m40Info(tx);
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT m40_info`);
    return pass(
      `${d.committedBatches} importaciones confirmadas en ${d.tenants} consultorios · ${d.prevImportedPatients} fichas vivas que la ` +
        `próxima importación marcaría «Ya importados»`
    );
  } catch (e) {
    await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT m40_info`);
    return warn(`no se pudo contar (informativo, no frena): ${errLine(e)}`);
  }
}

/**
 * `post.M40.columns`: las 4 columnas con su forma exacta (el timestamp con precisión 3), sin DEFAULT, y ninguna FK, único
 * ni índice sobre ellas (el autor es un rastro sin FK, molde `archivedByUserId`; el parcial de M40 no las toca).
 * W0-REV-1 (CF6d): antes solo se miraba `pg_constraint` (f/u/p), así que un índice NO único creado a mano sobre la nota
 * pasaba. La rama de índices mira `indkey` (columna simple) y `pg_depend` (expresión o WHERE que nombra la columna: ahí
 * `indkey` tiene 0 y la dependencia del índice con la columna es la única huella en el catálogo).
 */
export async function m40ColumnsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const r = await rows<{ n: string; t: string; nullable: string; d: string | null; prec: number | null }>(
    tx,
    `SELECT table_name || '.' || column_name AS n, udt_name AS t, is_nullable AS nullable, column_default AS d,
            datetime_precision::int AS prec
       FROM information_schema.columns WHERE table_schema = 'public' AND (table_name || '.' || column_name) = ANY($1::text[])`,
    [...M40_COLUMNS]
  );
  const shape = (x: (typeof r)[number] | undefined) => (x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe");
  const bad: string[] = [];
  for (const col of M40_COLUMNS) {
    const x = r.find((y) => y.n === col);
    if (shape(x) !== M40_COLUMN_SHAPE[col]) bad.push(`${col}: ${shape(x)} (≠ ${M40_COLUMN_SHAPE[col]})`);
    if (x?.t === "timestamp" && x.prec !== 3) bad.push(`${col}: precisión ${x.prec} (≠ 3)`);
  }
  if (bad.length) return fail(list(bad));
  const fk = await rows<{ n: string }>(
    tx,
    `SELECT c.conname AS n FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
      WHERE c.contype IN ('f', 'u', 'p') AND c.conrelid IN (to_regclass('public."Patient"'), to_regclass('public."PatientImportRow"'))
        AND a.attname IN ('officeNote', 'officeNoteUpdatedAt', 'officeNoteUpdatedByUserId', 'note')
      ORDER BY 1`
  );
  if (fk.length) return fail(`FK / únicos sobre las columnas nuevas (M40 no crea ninguno): ${list(fk.map((x) => x.n))}`);
  const idx = await rows<{ n: string }>(
    tx,
    `SELECT DISTINCT i.relname AS n FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid
       JOIN pg_attribute a ON a.attrelid = x.indrelid
      WHERE x.indrelid IN (to_regclass('public."Patient"'), to_regclass('public."PatientImportRow"'))
        AND a.attname IN ('officeNote', 'officeNoteUpdatedAt', 'officeNoteUpdatedByUserId', 'note')
        AND (a.attnum = ANY(x.indkey)
             OR EXISTS (SELECT 1 FROM pg_depend d
                         WHERE d.classid = 'pg_class'::regclass AND d.objid = x.indexrelid
                           AND d.refclassid = 'pg_class'::regclass AND d.refobjid = x.indrelid AND d.refobjsubid = a.attnum))
      ORDER BY 1`
  );
  if (idx.length) return fail(`índices sobre las columnas nuevas (M40 no crea ninguno): ${list(idx.map((x) => x.n))}`);
  return pass(`${M40_COLUMNS.length} columnas exactas (NULL, sin DEFAULT; solo catálogo) · sin FK (el autor es un rastro)`);
}
/** `post.M40.checks`: los 3 CHECK convalidados con su definición exacta (que PatientImportRow no tenga de más lo exige `post.M30.checks`). */
export async function m40ChecksCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return allOf(
    () => constraintsByName(tx, M40_CHECKS, "c"),
    async () => {
      const r = await rows<{ n: string; def: string; t: string }>(
        tx,
        `SELECT conname AS n, pg_get_constraintdef(oid) AS def, conrelid::regclass::text AS t FROM pg_constraint
          WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`,
        [...M40_CHECKS]
      );
      const bad = M40_CHECKS.filter((n) => {
        const x = r.find((y) => y.n === n);
        return !x || x.def !== M40_CHECK_DEFS[n] || x.t !== `"${n.startsWith("PatientImportRow_") ? "PatientImportRow" : "Patient"}"`;
      });
      return bad.length === 0 ? pass("definiciones = las del SQL de M40") : fail(`definición o tabla distinta a la del repo (¿creado a mano?): ${list(bad)}`);
    }
  );
}
/** `post.M40.index`: el parcial válido, no único y con su definición exacta (con el WHERE). */
export async function m40IndexCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const r = await rows<{ n: string; def: string; v: boolean; u: boolean }>(
    tx,
    `SELECT c.relname AS n, pg_get_indexdef(i.indexrelid) AS def, i.indisvalid AS v, i.indisunique AS u
       FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[])`,
    [...M40_INDEXES]
  );
  const missing = M40_INDEXES.filter((n) => !r.find((x) => x.n === n && x.v));
  if (missing.length) return fail(`falta o quedó inválido (indisvalid = false): ${list(missing)}`);
  const badDef = M40_INDEXES.filter((n) => r.find((x) => x.n === n)?.def !== M40_INDEX_DEFS[n]);
  if (badDef.length) return fail(`con otra definición (¿sin el WHERE?): ${list(badDef)}`);
  const unique = r.filter((x) => x.u).map((x) => x.n);
  if (unique.length) return fail(`es ÚNICO (no debe): ${list(unique)}`);
  return pass(`${M40_INDEXES.join(", ")} válido y exacto (parcial: drift aceptado)`);
}
/** `post.M40.rows` (informativo): fichas con nota del consultorio y filas del import con nota (recién migrado, 0 y 0). */
export async function m40RowsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const [x] = await rows<{ p: unknown; s: unknown; r: unknown }>(
    tx,
    `SELECT (SELECT count(*) FROM "Patient" WHERE "officeNote" IS NOT NULL) AS p,
            (SELECT count(*) FROM "Patient" WHERE "officeNote" IS NULL AND "officeNoteUpdatedAt" IS NOT NULL) AS s,
            (SELECT count(*) FROM "PatientImportRow" WHERE note IS NOT NULL) AS r`
  );
  return pass(`${num(x?.p)} fichas con nota del consultorio · ${num(x?.s)} con la nota borrada · ${num(x?.r)} filas del import con nota`);
}

// ─── M41 · M42 · M42b (GA corrida 6 · W0 · sesión C6-MIG: oferta, sitio en niveles y corte de sesiones) ─────────────────
// RUNBOOK «M41 en prod», «M42 en prod» y «M42b en prod»; diseño `wip-20/ga-c6-design.md` §2.6. Van en el push único con CF6
// (M36 → M40 → M41 → M42 → M42b), ANTES del deploy. Las definiciones EXACTAS (columnas, CHECK, índices con su WHERE, FK y
// triggers) son las de `pg_get_*def` del Docker local tras `migrate deploy` (21-nov), como las de M38/M39. Ningún detalle
// trae nombres de personas, mails ni texto libre: slugs, ids de consultorio, conteos y nombres de objetos ([GA-SIT-PRE5]).

/**
 * GA SIT (C-SIT19, C6-H2): `/v/<token>` = la vista previa del Sitio. `v` entra a `RESERVED_SLUGS` (los links se difieren,
 * la reserva no). Un alta nueva no lo puede tomar (SLUG_RE pide 3..40), pero un alias o un slug viejo sí (la sede acepta 1
 * carácter). Literal, como `WEB_NEW_RESERVED_SLUGS`; `pre.SIT.reservedSlugs` corre SIEMPRE (no depende de M42).
 */
export const SIT_NEW_RESERVED_SLUGS = ["v"] as const;

export const M41_TABLES = ["SaasOfferConfig", "SaasOfferChange"] as const;
export const M41_PROCS = ["saas_offer_change_guard"] as const;
export const M41_COLUMN_SHAPE = {
  SaasOfferConfig: {
    id: "text NO 'default'::text",
    annualDiscountPct: "int4 NO 15",
    sitePriceCents: "int4 NO 14900000",
    annualPublic: "bool NO false",
    launchEnabled: "bool NO true",
    launchStartsOn: "date YES -",
    launchEndsOn: "date YES -",
    launchPlans: "_text NO ARRAY['CONSULTORIO'::text, 'CLINICA'::text]",
    updatedAt: "timestamp NO CURRENT_TIMESTAMP",
    updatedById: "text YES -",
  },
  SaasOfferChange: {
    id: "text NO -",
    kind: "text NO -",
    plan: "SaasPlan YES -",
    annualDiscountPct: "int4 YES -",
    sitePriceCents: "int4 YES -",
    annualPublic: "bool YES -",
    launchEnabled: "bool YES -",
    launchStartsOn: "date YES -",
    launchEndsOn: "date YES -",
    launchPlans: "_text YES -",
    trialDays: "int4 YES -",
    previous: "jsonb YES -",
    effectiveFrom: "timestamp NO -",
    appliedAt: "timestamp YES -",
    note: "text YES -",
    createdById: "text YES -",
    createdAt: "timestamp NO CURRENT_TIMESTAMP",
  },
} as const;
export const M41_CHECK_DEFS = {
  SaasOfferChange_kind_check:
    "CHECK ((kind = ANY (ARRAY['ANNUAL_DISCOUNT'::text, 'SITE_PRICE'::text, 'ANNUAL_PUBLIC'::text, 'LAUNCH_OFFER'::text, 'TRIAL_DAYS'::text])))",
  SaasOfferChange_note_check:
    "CHECK (((note IS NULL) OR (length(note) <= 500)))",
  SaasOfferChange_previous_check:
    "CHECK (((previous IS NULL) OR (jsonb_typeof(previous) = 'object'::text)))",
  SaasOfferChange_shape_check:
    "CHECK (COALESCE((((kind = 'ANNUAL_DISCOUNT'::text) AND ((\"annualDiscountPct\" >= 0) AND (\"annualDiscountPct\" <= 50)) AND (num_nonnulls(plan, \"sitePriceCents\", \"annualPublic\", \"launchEnabled\", \"launchStartsOn\", \"launchEndsOn\", \"launchPlans\", \"trialDays\") = 0)) OR ((kind = 'SITE_PRICE'::text) AND ((\"sitePriceCents\" >= 0) AND (\"sitePriceCents\" <= 2000000000)) AND (num_nonnulls(plan, \"annualDiscountPct\", \"annualPublic\", \"launchEnabled\", \"launchStartsOn\", \"launchEndsOn\", \"launchPlans\", \"trialDays\") = 0)) OR ((kind = 'ANNUAL_PUBLIC'::text) AND (\"annualPublic\" IS NOT NULL) AND (num_nonnulls(plan, \"annualDiscountPct\", \"sitePriceCents\", \"launchEnabled\", \"launchStartsOn\", \"launchEndsOn\", \"launchPlans\", \"trialDays\") = 0)) OR ((kind = 'LAUNCH_OFFER'::text) AND (\"launchEnabled\" IS NOT NULL) AND (\"launchPlans\" IS NOT NULL) AND (\"launchPlans\" <@ ARRAY['INDIVIDUAL'::text, 'CONSULTORIO'::text, 'CLINICA'::text]) AND (cardinality(\"launchPlans\") <= 3) AND (array_position(\"launchPlans\", NULL::text) IS NULL) AND ((NOT \"launchEnabled\") OR (cardinality(\"launchPlans\") >= 1)) AND ((\"launchStartsOn\" IS NULL) OR (\"launchEndsOn\" IS NULL) OR (\"launchEndsOn\" >= \"launchStartsOn\")) AND (num_nonnulls(plan, \"annualDiscountPct\", \"sitePriceCents\", \"annualPublic\", \"trialDays\") = 0)) OR ((kind = 'TRIAL_DAYS'::text) AND (plan IS NOT NULL) AND ((\"trialDays\" >= 0) AND (\"trialDays\" <= 90)) AND (num_nonnulls(\"annualDiscountPct\", \"sitePriceCents\", \"annualPublic\", \"launchEnabled\", \"launchStartsOn\", \"launchEndsOn\", \"launchPlans\") = 0))), false))",
  SaasOfferConfig_annualDiscountPct_check:
    "CHECK (((\"annualDiscountPct\" >= 0) AND (\"annualDiscountPct\" <= 50)))",
  SaasOfferConfig_launchDates_check:
    "CHECK (((\"launchStartsOn\" IS NULL) OR (\"launchEndsOn\" IS NULL) OR (\"launchEndsOn\" >= \"launchStartsOn\")))",
  SaasOfferConfig_launchPlans_check:
    "CHECK (((\"launchPlans\" <@ ARRAY['INDIVIDUAL'::text, 'CONSULTORIO'::text, 'CLINICA'::text]) AND (cardinality(\"launchPlans\") <= 3) AND (array_position(\"launchPlans\", NULL::text) IS NULL) AND ((NOT \"launchEnabled\") OR (cardinality(\"launchPlans\") >= 1))))",
  SaasOfferConfig_singleton_check:
    "CHECK ((id = 'default'::text))",
  SaasOfferConfig_sitePriceCents_check:
    "CHECK (((\"sitePriceCents\" >= 0) AND (\"sitePriceCents\" <= 2000000000)))",
} as const;
export const M41_FK_DEFS = {
  SaasOfferChange_plan_fkey: "FOREIGN KEY (plan) REFERENCES \"SaasPlanConfig\"(plan) ON UPDATE CASCADE ON DELETE RESTRICT",
} as const;
export const M41_INDEX_DEFS = {
  SaasOfferChange_appliedAt_effectiveFrom_idx:
    "CREATE INDEX \"SaasOfferChange_appliedAt_effectiveFrom_idx\" ON public.\"SaasOfferChange\" USING btree (\"appliedAt\", \"effectiveFrom\")",
  SaasOfferChange_kind_plan_effectiveFrom_idx:
    "CREATE INDEX \"SaasOfferChange_kind_plan_effectiveFrom_idx\" ON public.\"SaasOfferChange\" USING btree (kind, plan, \"effectiveFrom\")",
  SaasOfferChange_pkey:
    "CREATE UNIQUE INDEX \"SaasOfferChange_pkey\" ON public.\"SaasOfferChange\" USING btree (id)",
  SaasOfferConfig_pkey:
    "CREATE UNIQUE INDEX \"SaasOfferConfig_pkey\" ON public.\"SaasOfferConfig\" USING btree (id)",
} as const;
export const M41_TRIGGER_DEFS = {
  SaasOfferChange_guard:
    "CREATE TRIGGER \"SaasOfferChange_guard\" BEFORE DELETE OR UPDATE ON public.\"SaasOfferChange\" FOR EACH ROW EXECUTE FUNCTION saas_offer_change_guard()",
  SaasOfferChange_no_truncate:
    "CREATE TRIGGER \"SaasOfferChange_no_truncate\" BEFORE TRUNCATE ON public.\"SaasOfferChange\" FOR EACH STATEMENT EXECUTE FUNCTION saas_offer_change_guard()",
} as const;
export const M41_CHECKS = Object.keys(M41_CHECK_DEFS) as (keyof typeof M41_CHECK_DEFS)[];
export const M41_INDEXES = Object.keys(M41_INDEX_DEFS) as (keyof typeof M41_INDEX_DEFS)[];
export const M41_TRIGGERS = Object.keys(M41_TRIGGER_DEFS) as (keyof typeof M41_TRIGGER_DEFS)[];
/** Lo que siembra M41 (la oferta de hoy con el 15 % del 21-nov + etapa «lista»): `post.M41.seed` lo informa. */
export const M41_SEED = { annualDiscountPct: 15, sitePriceCents: 14900000, annualPublic: false, launchEnabled: true, launchPlans: ["CONSULTORIO", "CLINICA"] } as const;

export const M42_COLUMN_SHAPE = {
  TenantSite: {
    tenantId: "text NO -",
    baseLayout: "text NO 'SPLIT'::text",
    template: "text YES -",
    instagram: "text YES -",
    visitNote: "text YES -",
    showPractitioners: "bool NO true",
    showBios: "bool NO true",
    showServices: "bool NO true",
    showServiceDescriptions: "bool NO true",
    showHours: "bool NO true",
    showLocations: "bool NO true",
    showCoverages: "bool NO true",
    showVisitNote: "bool NO true",
    showGallery: "bool NO true",
    showPrices: "bool NO false",
    requestedAt: "timestamp YES -",
    requestedPayment: "text YES -",
    requestedTemplate: "text YES -",
    requestedByUserId: "text YES -",
    requestThreadId: "text YES -",
    previewNonce: "int4 NO 0",
    showcaseListed: "bool NO false",
    showcaseListedAt: "timestamp YES -",
    showcaseListedByUserId: "text YES -",
    showcaseLabel: "text YES -",
    showcaseHiddenAt: "timestamp YES -",
    showcaseHiddenReason: "text YES -",
    showcaseHiddenById: "text YES -",
    createdAt: "timestamp NO CURRENT_TIMESTAMP",
    updatedAt: "timestamp NO CURRENT_TIMESTAMP",
  },
  TenantSiteGrant: {
    id: "text NO -",
    tenantId: "text NO -",
    source: "text NO -",
    startsAt: "timestamp NO CURRENT_TIMESTAMP",
    endsAt: "timestamp YES -",
    endsReason: "text YES -",
    revokedAt: "timestamp YES -",
    revokedReason: "text YES -",
    revokedByUserId: "text YES -",
    amountCents: "int4 YES -",
    note: "text YES -",
    grantedByUserId: "text YES -",
    createdAt: "timestamp NO CURRENT_TIMESTAMP",
    updatedAt: "timestamp NO CURRENT_TIMESTAMP",
  },
  TenantSiteImage: {
    id: "text NO -",
    tenantId: "text NO -",
    kind: "text NO -",
    position: "int4 NO 0",
    storageKey: "text NO -",
    thumbKey: "text NO -",
    width: "int4 NO -",
    height: "int4 NO -",
    thumbWidth: "int4 NO -",
    thumbHeight: "int4 NO -",
    sizeBytes: "int4 NO -",
    focusX: "int2 NO 50",
    focusY: "int2 NO 50",
    caption: "text YES -",
    createdByUserId: "text NO -",
    createdAt: "timestamp NO CURRENT_TIMESTAMP",
    updatedAt: "timestamp NO CURRENT_TIMESTAMP",
  },
} as const;
export const M42_CHECK_DEFS = {
  Location_arrivalNote_check:
    "CHECK (((\"arrivalNote\" IS NULL) OR (((char_length(\"arrivalNote\") >= 1) AND (char_length(\"arrivalNote\") <= 200)) AND (\"arrivalNote\" ~ '\\S'::text) AND (\"arrivalNote\" !~ '[[:cntrl:]]'::text))))",
  Practitioner_bio_check:
    "CHECK (((bio IS NULL) OR (((char_length(bio) >= 1) AND (char_length(bio) <= 400)) AND (bio ~ '\\S'::text))))",
  SupportThread_topic_check:
    "CHECK (((topic IS NULL) OR (topic = ANY (ARRAY['SITE_PRO'::text, 'SITE_REQUEST'::text]))))",
  TenantSiteGrant_amount_check:
    "CHECK (((\"amountCents\" IS NULL) OR ((\"amountCents\" >= 0) AND (source = 'PURCHASE'::text))))",
  TenantSiteGrant_ends_check:
    "CHECK ((((\"endsAt\" IS NULL) = (\"endsReason\" IS NULL)) AND ((\"endsAt\" IS NULL) OR (\"endsAt\" > \"startsAt\")) AND ((\"endsReason\" IS NULL) OR (\"endsReason\" = ANY (ARRAY['SUBSCRIPTION_CANCELLED'::text, 'SUBSCRIPTION_UNPAID'::text, 'PLAN_NOT_ELIGIBLE'::text, 'MANUAL'::text])))))",
  TenantSiteGrant_note_check:
    "CHECK (((note IS NULL) OR (length(note) <= 500)))",
  TenantSiteGrant_permanent_check:
    "CHECK (((source <> ALL (ARRAY['LEGACY'::text, 'PURCHASE'::text])) OR (\"endsAt\" IS NULL)))",
  TenantSiteGrant_revoked_check:
    "CHECK ((((\"revokedAt\" IS NULL) AND (\"revokedReason\" IS NULL) AND (\"revokedByUserId\" IS NULL)) OR ((\"revokedAt\" IS NOT NULL) AND (\"revokedByUserId\" IS NOT NULL) AND (\"revokedReason\" IS NOT NULL) AND ((char_length(btrim(\"revokedReason\")) >= 3) AND (char_length(btrim(\"revokedReason\")) <= 500)))))",
  TenantSiteGrant_source_check:
    "CHECK ((source = ANY (ARRAY['LEGACY'::text, 'PLATFORM'::text, 'PURCHASE'::text, 'ANNUAL_BONUS'::text])))",
  TenantSiteImage_caption_check:
    "CHECK (((caption IS NULL) OR ((kind = 'GALLERY'::text) AND ((char_length(caption) >= 1) AND (char_length(caption) <= 80)) AND (caption ~ '\\S'::text) AND (caption !~ '[[:cntrl:]]'::text))))",
  TenantSiteImage_focus_check:
    "CHECK ((((\"focusX\" >= 0) AND (\"focusX\" <= 100)) AND ((\"focusY\" >= 0) AND (\"focusY\" <= 100))))",
  TenantSiteImage_keys_check:
    "CHECK (((\"storageKey\" = (((\"tenantId\" || '/site/'::text) || id) || '/l.jpg'::text)) AND (\"thumbKey\" = (((\"tenantId\" || '/site/'::text) || id) || '/s.jpg'::text))))",
  TenantSiteImage_kind_check:
    "CHECK ((kind = ANY (ARRAY['BASE_SIDE'::text, 'COVER'::text, 'GALLERY'::text])))",
  TenantSiteImage_position_check:
    "CHECK ((((kind = 'GALLERY'::text) AND ((\"position\" >= 0) AND (\"position\" <= 5))) OR ((kind <> 'GALLERY'::text) AND (\"position\" = 0))))",
  TenantSiteImage_size_check:
    "CHECK ((((width >= 600) AND (width <= 2400)) AND ((height >= 450) AND (height <= 2400)) AND ((\"thumbWidth\" >= 300) AND (\"thumbWidth\" <= 1200)) AND ((\"thumbHeight\" >= 225) AND (\"thumbHeight\" <= 1200)) AND ((\"sizeBytes\" >= 1) AND (\"sizeBytes\" <= 2097152))))",
  TenantSite_baseLayout_check:
    "CHECK ((\"baseLayout\" = ANY (ARRAY['CENTERED'::text, 'SPLIT'::text])))",
  TenantSite_instagram_check:
    "CHECK (((instagram IS NULL) OR (instagram ~ '^[a-z0-9_]([a-z0-9._]{0,28}[a-z0-9_])?$'::text)))",
  TenantSite_previewNonce_check:
    "CHECK ((\"previewNonce\" >= 0))",
  TenantSite_request_check:
    "CHECK ((((\"requestedAt\" IS NULL) = (\"requestedPayment\" IS NULL)) AND ((\"requestedPayment\" IS NULL) OR (\"requestedPayment\" = ANY (ARRAY['ONE_TIME'::text, 'ANNUAL'::text]))) AND ((\"requestedTemplate\" IS NULL) OR (\"requestedTemplate\" = ANY (ARRAY['CALIDA'::text, 'PRECISA'::text, 'EDITORIAL'::text]))) AND ((\"requestedAt\" IS NOT NULL) OR ((\"requestedTemplate\" IS NULL) AND (\"requestedByUserId\" IS NULL) AND (\"requestThreadId\" IS NULL)))))",
  TenantSite_showcaseHidden_check:
    "CHECK ((((\"showcaseHiddenAt\" IS NULL) AND (\"showcaseHiddenReason\" IS NULL) AND (\"showcaseHiddenById\" IS NULL)) OR ((\"showcaseHiddenAt\" IS NOT NULL) AND (\"showcaseHiddenById\" IS NOT NULL) AND (\"showcaseHiddenReason\" IS NOT NULL) AND ((char_length(btrim(\"showcaseHiddenReason\")) >= 3) AND (char_length(btrim(\"showcaseHiddenReason\")) <= 500)))))",
  TenantSite_showcaseLabel_check:
    "CHECK (((\"showcaseLabel\" IS NULL) OR (((char_length(\"showcaseLabel\") >= 2) AND (char_length(\"showcaseLabel\") <= 60)) AND (\"showcaseLabel\" ~ '\\S'::text) AND (\"showcaseLabel\" !~ '[[:cntrl:]]'::text))))",
  TenantSite_showcaseListed_check:
    "CHECK (((NOT \"showcaseListed\") OR (\"showcaseListedAt\" IS NOT NULL)))",
  TenantSite_template_check:
    "CHECK (((template IS NULL) OR (template = ANY (ARRAY['CALIDA'::text, 'PRECISA'::text, 'EDITORIAL'::text]))))",
  TenantSite_visitNote_check:
    "CHECK (((\"visitNote\" IS NULL) OR (((char_length(\"visitNote\") >= 1) AND (char_length(\"visitNote\") <= 240)) AND (\"visitNote\" ~ '\\S'::text) AND (\"visitNote\" !~ '[[:cntrl:]]'::text))))",
} as const;
export const M42_FK_DEFS = {
  TenantSiteGrant_tenantId_fkey: "FOREIGN KEY (\"tenantId\") REFERENCES \"Tenant\"(id) ON UPDATE CASCADE ON DELETE RESTRICT",
  TenantSiteImage_tenantId_fkey: "FOREIGN KEY (\"tenantId\") REFERENCES \"Tenant\"(id) ON UPDATE CASCADE ON DELETE CASCADE",
  TenantSite_tenantId_fkey: "FOREIGN KEY (\"tenantId\") REFERENCES \"Tenant\"(id) ON UPDATE CASCADE ON DELETE CASCADE",
} as const;
export const M42_INDEX_DEFS = {
  TenantSiteGrant_live_key:
    "CREATE UNIQUE INDEX \"TenantSiteGrant_live_key\" ON public.\"TenantSiteGrant\" USING btree (\"tenantId\", source) WHERE (\"revokedAt\" IS NULL)",
  TenantSiteGrant_pkey:
    "CREATE UNIQUE INDEX \"TenantSiteGrant_pkey\" ON public.\"TenantSiteGrant\" USING btree (id)",
  TenantSiteGrant_tenantId_idx:
    "CREATE INDEX \"TenantSiteGrant_tenantId_idx\" ON public.\"TenantSiteGrant\" USING btree (\"tenantId\")",
  TenantSiteImage_pkey:
    "CREATE UNIQUE INDEX \"TenantSiteImage_pkey\" ON public.\"TenantSiteImage\" USING btree (id)",
  TenantSiteImage_single_key:
    "CREATE UNIQUE INDEX \"TenantSiteImage_single_key\" ON public.\"TenantSiteImage\" USING btree (\"tenantId\", kind) WHERE (kind = ANY (ARRAY['BASE_SIDE'::text, 'COVER'::text]))",
  TenantSiteImage_tenantId_kind_position_idx:
    "CREATE INDEX \"TenantSiteImage_tenantId_kind_position_idx\" ON public.\"TenantSiteImage\" USING btree (\"tenantId\", kind, \"position\")",
  TenantSite_pkey:
    "CREATE UNIQUE INDEX \"TenantSite_pkey\" ON public.\"TenantSite\" USING btree (\"tenantId\")",
} as const;
export const M42_TABLES = ["TenantSite", "TenantSiteGrant", "TenantSiteImage"] as const;
/** Las 2 columnas nuevas sobre tablas existentes: text, NULL, sin DEFAULT (solo catálogo). */
export const M42_NEW_COLUMNS = ["Location.arrivalNote", "SupportThread.topic"] as const;
/** Los 3 CHECK de M42 sobre tablas existentes (`pre.M42.absent` los busca por nombre en cualquier tabla). */
export const M42_EXISTING_CHECKS = ["Location_arrivalNote_check", "Practitioner_bio_check", "SupportThread_topic_check"] as const;
export const M42_CHECKS = Object.keys(M42_CHECK_DEFS) as (keyof typeof M42_CHECK_DEFS)[];
export const M42_INDEXES = Object.keys(M42_INDEX_DEFS) as (keyof typeof M42_INDEX_DEFS)[];
/** Los 2 únicos PARCIALES (drift aceptado: NO se borran si `migrate dev` lo propone). */
export const M42_PARTIAL_INDEXES = M42_INDEXES.filter((n) => M42_INDEX_DEFS[n].includes(" WHERE "));
/** Lo que M42 lockea (C6-H3): SHARE ROW EXCLUSIVE sobre Tenant por las 3 FK; ACCESS EXCLUSIVE breve sobre las otras 3. */
export const M42_LOCK_TABLES = ["Tenant", "Practitioner", "Location", "SupportThread"] as const;
/** Prefijo del id determinista del backfill D-GA-5 (`'sitegrant_legacy_' || Tenant.id`). */
export const M42_LEGACY_PREFIX = "sitegrant_legacy_";

export const M42B_COLUMN = "UserProfile.sessionsValidAfter";

// ─── helpers comunes de M41 / M42 (definición exacta por catálogo) ─────────────────────────────────────────────────────
type ColumnShapes = Readonly<Record<string, Readonly<Record<string, string>>>>;

/** Cada tabla con sus columnas EXACTAS (`udt NULLABLE default`; los timestamp con precisión 3) y ninguna de más. */
async function tablesShapeCheck(tx: Tx, shapes: ColumnShapes): Promise<Verdict> {
  const tables = Object.keys(shapes);
  const r = await rows<{ tb: string; c: string; t: string; nullable: string; d: string | null; prec: number | null }>(
    tx,
    `SELECT table_name AS tb, column_name AS c, udt_name AS t, is_nullable AS nullable, column_default AS d, datetime_precision::int AS prec
       FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ANY($1::text[])`,
    tables
  );
  const bad: string[] = [];
  let total = 0;
  for (const tb of tables) {
    const got = r.filter((x) => x.tb === tb);
    if (got.length === 0) {
      bad.push(`${tb} no existe`);
      continue;
    }
    const want = shapes[tb];
    total += Object.keys(want).length;
    for (const [col, w] of Object.entries(want)) {
      const x = got.find((y) => y.c === col);
      const s = x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe";
      if (s !== w) bad.push(`${tb}.${col}: ${s} (≠ ${w})`);
      if (x?.t === "timestamp" && x.prec !== 3) bad.push(`${tb}.${col}: precisión ${x.prec} (≠ 3)`);
    }
    const extra = got.filter((x) => !(x.c in want)).map((x) => `${tb}.${x.c}`);
    if (extra.length) bad.push(`columnas de más: ${extra.join(", ")}`);
  }
  return bad.length ? fail(list(bad, 8)) : pass(`${tables.length} tablas con sus ${total} columnas exactas`);
}
/** Los CHECK por nombre, convalidados y con su definición EXACTA (`pg_get_constraintdef`); `tables`: sin ninguno de más. */
async function checksExact(tx: Tx, defs: Readonly<Record<string, string>>, tables: readonly string[], expectedOnTables: number): Promise<Verdict> {
  const names = Object.keys(defs);
  return allOf(
    () => constraintsByName(tx, names, "c"),
    async () => {
      const r = await rows<{ n: string; def: string }>(
        tx,
        `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
          WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`,
        names
      );
      const bad = names.filter((n) => r.find((x) => x.n === n)?.def !== defs[n]);
      return bad.length === 0 ? pass("definiciones = las del SQL del repo") : fail(`definición distinta a la del repo (¿creado a mano?): ${list(bad)}`);
    },
    async () => {
      const v = await checkCount(tx, tables, expectedOnTables);
      return v.status === "PASS" ? pass(`las tablas nuevas con sus ${expectedOnTables} CHECK y ninguno de más`) : v;
    }
  );
}
/** Los índices de `tables` válidos, con su definición EXACTA (los parciales con su WHERE) y ninguno de más. */
async function indexesExact(tx: Tx, defs: Readonly<Record<string, string>>, tables: readonly string[]): Promise<Verdict> {
  const names = Object.keys(defs);
  const r = await rows<{ n: string; def: string; v: boolean }>(
    tx,
    `SELECT c.relname AS n, pg_get_indexdef(i.indexrelid) AS def, i.indisvalid AS v
       FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_class t ON t.oid = i.indrelid
      WHERE t.relnamespace = 'public'::regnamespace AND t.relname = ANY($1::text[])`,
    [...tables]
  );
  const missing = names.filter((n) => !r.find((x) => x.n === n && x.v));
  if (missing.length) return fail(`faltan o quedaron inválidos (indisvalid = false): ${list(missing)}`);
  const badDef = names.filter((n) => r.find((x) => x.n === n)?.def !== defs[n]);
  if (badDef.length) return fail(`con otra definición (¿sin el WHERE?): ${list(badDef)}`);
  const extra = r.filter((x) => !names.includes(x.n));
  if (extra.length) return fail(`índices de más: ${list(extra.map((x) => x.n))}`);
  const partial = names.filter((n) => defs[n].includes(" WHERE "));
  return pass(`${names.length} índices válidos y exactos${partial.length ? ` (${partial.length} parciales con su WHERE: drift aceptado)` : ""}`);
}
/** Las FK de `tables` con su definición EXACTA (ON DELETE incluido), convalidadas, y ninguna de más. */
async function fksExact(tx: Tx, defs: Readonly<Record<string, string>>, tables: readonly string[]): Promise<Verdict> {
  const names = Object.keys(defs);
  const r = await rows<{ n: string; def: string; v: boolean }>(
    tx,
    `SELECT c.conname AS n, pg_get_constraintdef(c.oid) AS def, c.convalidated AS v FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
      WHERE c.contype = 'f' AND t.relnamespace = 'public'::regnamespace AND t.relname = ANY($1::text[])`,
    [...tables]
  );
  const bad = names.filter((n) => !r.find((x) => x.n === n && x.v && x.def === defs[n]));
  if (bad.length || r.length !== names.length) return fail(`FK distinta, sin validar o de más: [${list(r.map((x) => x.n))}] (≠ ${names.join(", ")})`);
  return pass(`${names.length} FK exactas`);
}
/** Los triggers de `table` habilitados, con su definición EXACTA, y ninguno de más. */
async function triggersExact(tx: Tx, table: string, defs: Readonly<Record<string, string>>): Promise<Verdict> {
  const names = Object.keys(defs);
  const r = await rows<{ n: string; def: string }>(
    tx,
    `SELECT tgname AS n, pg_get_triggerdef(oid) AS def FROM pg_trigger
      WHERE tgrelid = to_regclass('public.' || quote_ident($1)) AND NOT tgisinternal AND tgenabled <> 'D'`,
    table
  );
  const bad = names.filter((n) => r.find((x) => x.n === n)?.def !== defs[n]);
  if (bad.length) return fail(`faltan, deshabilitados o distintos: ${list(bad)}`);
  return r.length === names.length ? pass(names.join(", ")) : fail(`${r.length} triggers en ${table} (≠ ${names.length})`);
}
/** Las policies de `table` con su USING / WITH CHECK EXACTOS (`pg_policies`). */
async function policiesExact(tx: Tx, table: string, want: readonly { name: string; cmd: string; qual: string | null; check: string | null }[]): Promise<Verdict> {
  const r = await rows<{ n: string; cmd: string; qual: string | null; wc: string | null }>(
    tx,
    `SELECT policyname AS n, cmd, qual, with_check AS wc FROM pg_policies WHERE schemaname = 'public' AND tablename = $1`,
    table
  );
  const bad = want.filter((w) => !r.find((x) => x.n === w.name && x.cmd === w.cmd && x.qual === w.qual && x.wc === w.check)).map((w) => w.name);
  if (bad.length || r.length !== want.length) return fail(`${table}: policies distintas a las del repo: ${list(bad.length ? bad : r.map((x) => x.n))}`);
  return pass(`${table}: ${want.map((w) => `${w.name} (${w.cmd})`).join(", ") || "sin policies"}`);
}
/** CHECK por nombre en CUALQUIER tabla (el nombre es el contrato). */
async function checksNamed(tx: Tx, names: readonly string[]): Promise<string[]> {
  const r = await rows<{ n: string }>(tx, `SELECT conname AS n FROM pg_constraint WHERE contype = 'c' AND conname = ANY($1::text[]) ORDER BY 1`, [...names]);
  return r.map((x) => x.n);
}
/** Índices de `public` por nombre. */
async function indexesNamed(tx: Tx, names: readonly string[]): Promise<string[]> {
  const r = await rows<{ n: string }>(
    tx,
    `SELECT relname AS n FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'i' AND relname = ANY($1::text[]) ORDER BY 1`,
    [...names]
  );
  return r.map((x) => x.n);
}
/** Triggers por nombre (en cualquier tabla). */
async function triggersNamed(tx: Tx, names: readonly string[]): Promise<string[]> {
  const r = await rows<{ n: string }>(tx, `SELECT tgname AS n FROM pg_trigger WHERE NOT tgisinternal AND tgname = ANY($1::text[]) ORDER BY 1`, [...names]);
  return r.map((x) => x.n);
}
/** Informativo con SAVEPOINT propio (molde `m39InfoCheck`): si la consulta tira, WARN con el motivo y la tx sigue viva. */
async function infoCheck(tx: Tx, sp: string, fn: () => Promise<Verdict>): Promise<Verdict> {
  await tx.$executeRawUnsafe(`SAVEPOINT ${sp}`);
  try {
    const v = await fn();
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${sp}`);
    return v;
  } catch (e) {
    await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${sp}`);
    return warn(`no se pudo leer (informativo, no frena): ${errLine(e)}`);
  }
}

// ─── M41 ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** `pre.M41.absent`: no existen las 2 tablas, la función ni sus 2 triggers (por nombre, en cualquier tabla). */
export async function m41AbsentCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const base = await absent(tx, { tables: M41_TABLES, procs: M41_PROCS });
  const trg = (await triggersNamed(tx, M41_TRIGGERS)).map((n) => `trigger ${n}`);
  const total = M41_TABLES.length + M41_PROCS.length + M41_TRIGGERS.length;
  if (base.status !== "PASS") return trg.length ? fail(`${base.detail}; además: ${list(trg)}`) : base;
  return trg.length === 0 ? pass(`ninguno de los ${total} objetos existe todavía`) : fail(`ya existen (alguien los creó a mano o la migración quedó a medias): ${list(trg)}`);
}
/** `pre.M41.planConfig`: SaasPlanConfig con sus 4 filas (los 4 valores del enum) y la PK sobre `plan` (destino de la FK). */
export async function m41PlanConfigCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const [pk] = await rows<{ def: string; v: boolean; p: boolean }>(
    tx,
    `SELECT pg_get_indexdef(i.indexrelid) AS def, i.indisvalid AS v, i.indisprimary AS p FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      WHERE c.relnamespace = 'public'::regnamespace AND c.relname = 'SaasPlanConfig_pkey'`
  );
  const wantPk = `CREATE UNIQUE INDEX "SaasPlanConfig_pkey" ON public."SaasPlanConfig" USING btree (plan)`;
  if (!pk || !pk.v || !pk.p || pk.def !== wantPk) return fail("SaasPlanConfig_pkey falta, no es la PK sobre plan o quedó inválida: la FK de M41 no se puede crear");
  const plans = (await rows<{ p: string }>(tx, `SELECT plan::text AS p FROM "SaasPlanConfig" ORDER BY 1`)).map((x) => x.p);
  const want = ["CLINICA", "CONSULTORIO", "INDIVIDUAL", "LIBRE"];
  return plans.join(",") === want.join(",")
    ? pass(`SaasPlanConfig_pkey (plan) válida · 4 filas: ${plans.join(", ")}`)
    : fail(`SaasPlanConfig tiene [${plans.join(", ") || "ninguna"}] (≠ ${want.join(", ")})`);
}
export type M41TrialDaysRow = { plan: string; trialDays: number; isPublic: boolean };
/** Lo que `pre.M41.trialDays` lista: los días de prueba por plan que Martin va a ver y confirmar en Plataforma › Precios. */
export async function m41TrialDays(tx: Tx): Promise<M41TrialDaysRow[]> {
  const r = await rows<{ plan: string; d: unknown; pub: boolean }>(
    tx,
    `SELECT plan::text AS plan, "trialDays" AS d, "isPublic" AS pub FROM "SaasPlanConfig" ORDER BY "sortOrder", plan`
  );
  return r.map((x) => ({ plan: x.plan, trialDays: num(x.d), isPublic: x.pub }));
}
/** `pre.M41.trialDays` (informativo, nunca FAIL). */
export async function m41TrialDaysCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return infoCheck(tx, "m41_trial", async () => {
    const r = await m41TrialDays(tx);
    return pass(
      `${r.map((x) => `${x.plan} ${x.trialDays} días${x.isPublic ? "" : " (no público)"}`).join(" · ") || "sin planes"} ` +
        `(después del deploy se confirman desde Plataforma › Precios; el default del código es 30)`
    );
  });
}
/** `post.M41.objects`: las 2 tablas con sus columnas exactas, la FK a SaasPlanConfig (RESTRICT) y los 4 índices exactos. */
export async function m41ObjectsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return allOf(
    () => tablesShapeCheck(tx, M41_COLUMN_SHAPE),
    () => fksExact(tx, M41_FK_DEFS, M41_TABLES),
    () => indexesExact(tx, M41_INDEX_DEFS, M41_TABLES)
  );
}
/** `post.M41.checks`: los CHECK de las 2 tablas con su definición exacta y ninguno de más. */
export async function m41ChecksCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return checksExact(tx, M41_CHECK_DEFS, M41_TABLES, M41_CHECKS.length);
}
/** `post.M41.guard`: md5 de saas_offer_change_guard() (INVOKER, search_path fijo) y sus 2 triggers exactos, los únicos. */
export async function m41GuardCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return allOf(
    () => md5Check(tx, "saas_offer_change_guard"),
    () => invokerWithSearchPath(tx, M41_PROCS),
    () => triggersExact(tx, "SaasOfferChange", M41_TRIGGER_DEFS),
    async () => {
      const v = await triggersExact(tx, "SaasOfferConfig", {});
      return v.status === "PASS" ? pass("SaasOfferConfig sin triggers") : v;
    }
  );
}
/** `post.M41.rls`: ENABLE + FORCE en las 2; SaasOfferConfig con 1 policy SELECT USING (true); SaasOfferChange con 0. */
export async function m41RlsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return allOf(
    () => rlsAndPolicies(tx, { SaasOfferConfig: ["SaasOfferConfig_read:SELECT"], SaasOfferChange: [] }),
    () => policiesExact(tx, "SaasOfferConfig", [{ name: "SaasOfferConfig_read", cmd: "SELECT", qual: "true", check: null }])
  );
}
/** `post.M41.seed`: FAIL si no hay exactamente UNA fila `'default'`; los valores son informativos (Plataforma los cambia). */
export async function m41SeedCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const r = await rows<{ id: string; pct: unknown; site: unknown; pub: boolean; on: boolean; s: unknown; e: unknown; plans: string[] }>(
    tx,
    `SELECT id, "annualDiscountPct" AS pct, "sitePriceCents" AS site, "annualPublic" AS pub, "launchEnabled" AS on,
            "launchStartsOn"::text AS s, "launchEndsOn"::text AS e, "launchPlans" AS plans FROM "SaasOfferConfig"`
  );
  if (r.length !== 1 || r[0].id !== "default") return fail(`${r.length} filas en SaasOfferConfig (${list(r.map((x) => x.id))}); se espera UNA, 'default'`);
  const x = r[0];
  const seeded =
    num(x.pct) === M41_SEED.annualDiscountPct && num(x.site) === M41_SEED.sitePriceCents && x.pub === M41_SEED.annualPublic &&
    x.on === M41_SEED.launchEnabled && x.s === null && x.e === null && (x.plans ?? []).join(",") === M41_SEED.launchPlans.join(",");
  return pass(
    `una fila 'default': ${num(x.pct)} % · Sitio ${num(x.site)} centavos · pago anual ${x.pub ? "PRENDIDO" : "apagado (etapa «lista»)"} · ` +
      `oferta ${x.on ? "prendida" : "apagada"} {${(x.plans ?? []).join(",")}} · fechas ${x.s ?? "—"} → ${x.e ?? "—"}` +
      (seeded ? " (= la siembra de M41)" : " (distinta de la siembra: cambiada desde Plataforma, no es FAIL)")
  );
}

// ─── M42 ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * `pre.M42.absent`: no existen las 3 tablas, las 2 columnas nuevas, los 3 CHECK sobre tablas existentes (por nombre, en
 * cualquier tabla) ni los 2 únicos parciales (por nombre).
 */
export async function m42AbsentCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const base = await absent(tx, { tables: M42_TABLES, columns: M42_NEW_COLUMNS });
  const more = [
    ...(await checksNamed(tx, M42_EXISTING_CHECKS)).map((n) => `CHECK ${n}`),
    ...(await indexesNamed(tx, M42_PARTIAL_INDEXES)).map((n) => `índice ${n}`),
  ];
  const total = M42_TABLES.length + M42_NEW_COLUMNS.length + M42_EXISTING_CHECKS.length + M42_PARTIAL_INDEXES.length;
  if (base.status !== "PASS") return more.length ? fail(`${base.detail}; además: ${list(more)}`) : base;
  return more.length === 0 ? pass(`ninguno de los ${total} objetos existe todavía`) : fail(`ya existen (alguien los creó a mano o la migración quedó a medias): ${list(more)}`);
}
/**
 * `pre.M42.targets`: lo que M42 referencia y lee: `Tenant_pkey` (destino de las 3 FK), `Tenant.siteEnabled` boolean y
 * `siteEnabledAt` timestamp(3) (el backfill), `Practitioner.bio` text (el CHECK), `Location` y `SupportThread` existen y
 * `app_current_tenant_id()` (las policies).
 */
export async function m42TargetsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const [pk] = await rows<{ v: boolean; p: boolean }>(
    tx,
    `SELECT i.indisvalid AS v, i.indisprimary AS p FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      WHERE c.relnamespace = 'public'::regnamespace AND c.relname = 'Tenant_pkey'`
  );
  if (!pk || !pk.v || !pk.p) return fail("Tenant_pkey falta, no es la PK o quedó inválida: las FK de M42 no se pueden crear");
  const want: Record<string, string> = {
    "Tenant.siteEnabled": "bool NO",
    "Tenant.siteEnabledAt": "timestamp YES 3",
    "Practitioner.bio": "text YES",
  };
  const r = await rows<{ n: string; t: string; nullable: string; prec: number | null }>(
    tx,
    `SELECT table_name || '.' || column_name AS n, udt_name AS t, is_nullable AS nullable, datetime_precision::int AS prec
       FROM information_schema.columns WHERE table_schema = 'public' AND (table_name || '.' || column_name) = ANY($1::text[])`,
    Object.keys(want)
  );
  const bad = Object.entries(want)
    .filter(([n, w]) => {
      const x = r.find((y) => y.n === n);
      return !x || `${x.t} ${x.nullable}${x.t === "timestamp" ? ` ${x.prec}` : ""}` !== w;
    })
    .map(([n, w]) => `${n} (≠ ${w})`);
  if (bad.length) return fail(`columnas con otra forma o faltantes: ${list(bad)}`);
  const tables = await existingTables(tx, ["Location", "SupportThread"]);
  if (tables.length !== 2) return fail(`faltan tablas: ${list(["Location", "SupportThread"].filter((t) => !tables.includes(t)))}`);
  const procs = await existingProcs(tx, ["app_current_tenant_id"]);
  if (procs.length !== 1) return fail("app_current_tenant_id() no existe: las policies de M42 no se pueden crear");
  return pass("Tenant_pkey válida · Tenant.siteEnabled / siteEnabledAt, Practitioner.bio con su forma · Location, SupportThread y app_current_tenant_id() existen");
}
/**
 * `pre.M42.bioShape`: ninguna presentación que rompa el CHECK nuevo (≤ 400, no vacía). M42 NO hace UPDATE: si da > 0 se
 * corrige antes. Lista `tenantId:id` (NUNCA el texto: es contenido libre que escribió una persona).
 */
export async function m42BioShapeCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const r = await rows<{ t: string; id: string }>(
    tx,
    `SELECT "tenantId" AS t, id FROM "Practitioner"
      WHERE bio IS NOT NULL AND (char_length(bio) NOT BETWEEN 1 AND 400 OR bio !~ '\\S') ORDER BY 1, 2`
  );
  return r.length === 0
    ? pass("ninguna presentación (Practitioner.bio) rompe Practitioner_bio_check (≤ 400, no vacía)")
    : fail(`${r.length} profesionales con una presentación vacía o de más de 400 (M42 no hace UPDATE; corregilas antes): ${list(r.map((x) => `${x.t}:${x.id}`), 20)}`);
}
export type M42LegacySite = { slug: string; tenantId: string; enabled: boolean; dated: boolean };
/** A quién le queda el Sitio sin costo (backfill D-GA-5): el que publicó alguna vez, o tiene `siteEnabled` sin fecha. */
export async function m42LegacySites(tx: Tx): Promise<M42LegacySite[]> {
  return (
    await rows<{ slug: string; id: string; on: boolean; dated: boolean }>(
      tx,
      `SELECT slug, id, "siteEnabled" AS on, "siteEnabledAt" IS NOT NULL AS dated FROM "Tenant"
        WHERE "siteEnabledAt" IS NOT NULL OR "siteEnabled" ORDER BY slug`
    )
  ).map((x) => ({ slug: x.slug, tenantId: x.id, enabled: x.on, dated: x.dated }));
}
/** `pre.M42.legacySites` (informativo, nunca FAIL): slugs que reciben LEGACY, los apagados hoy y los publicados sin fecha. */
export async function m42LegacySitesCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return infoCheck(tx, "m42_legacy_sites", async () => {
    const r = await m42LegacySites(tx);
    if (r.length === 0) return pass("ningún consultorio publicó su sitio: nadie recibe «Sitio» sin costo");
    const off = r.filter((x) => !x.enabled).map((x) => x.slug);
    const undated = r.filter((x) => !x.dated).map((x) => x.slug);
    return pass(
      `${r.length} reciben «Sitio» sin costo y sin vencimiento (LEGACY): ${list(r.map((x) => `«${x.slug}» → ${x.tenantId}`), 30)}` +
        (off.length ? ` · apagados hoy: ${list(off)}` : "") +
        (undated.length ? ` · publicados sin fecha: ${list(undated)}` : "")
    );
  });
}
/**
 * `pre.M42.storage` (PASS / WARN, nunca FAIL): el bucket `practice-assets` (fotos del Sitio) existe, es privado, admite
 * `image/jpeg` y su límite es ≥ 1 MB (o sin límite). Sin esquema `storage` (no es Supabase) → SKIP; si no se puede leer → WARN.
 */
export async function m42StorageCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const has = (await scalar(tx, `SELECT count(*) AS n FROM pg_class WHERE oid = to_regclass('storage.buckets')`)) > 0;
  if (!has) return skip("sin schema storage (no es Supabase)");
  return infoCheck(tx, "m42_storage", async () => {
    const [b] = await rows<{ public: boolean; lim: unknown; mimes: string[] | null }>(
      tx,
      `SELECT public, file_size_limit AS lim, allowed_mime_types AS mimes FROM storage.buckets WHERE id = 'practice-assets'`
    );
    if (!b) return warn("practice-assets no existe (las fotos del Sitio no se van a poder subir; EXTERNAL-CONFIG §0.11)");
    const problems: string[] = [];
    if (b.public) problems.push("es PÚBLICO");
    if (b.mimes && b.mimes.length && !b.mimes.includes("image/jpeg")) problems.push(`no admite image/jpeg [${b.mimes.join(", ")}]`);
    if (b.lim !== null && b.lim !== undefined && num(b.lim) < 1024 * 1024) problems.push(`límite ${num(b.lim)} < 1 MB`);
    return problems.length
      ? warn(`practice-assets: ${problems.join(" · ")}`)
      : pass(`practice-assets privado, admite image/jpeg, límite ${b.lim === null || b.lim === undefined ? "sin límite" : `${num(b.lim)} bytes`}`);
  });
}
/**
 * `pre.M42.activity` (WARN, nunca FAIL): transacciones abiertas hace más de 30 s con un lock sobre las tablas que M42 toma
 * (Tenant por las FK, Practitioner, Location y SupportThread por los ALTER): candidatas a 55P03 / 40P01. Solo pid, tabla,
 * modo y edad (nunca el texto de la query).
 */
export async function m42ActivityCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return infoCheck(tx, "m42_activity", async () => {
    const r = await rows<{ pid: number; rel: string; mode: string; age: unknown }>(
      tx,
      `SELECT l.pid, c.relname AS rel, l.mode, extract(epoch FROM now() - a.xact_start)::int AS age
         FROM pg_locks l JOIN pg_class c ON c.oid = l.relation JOIN pg_stat_activity a ON a.pid = l.pid
        WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[]) AND l.pid <> pg_backend_pid()
          AND a.xact_start IS NOT NULL AND now() - a.xact_start > interval '30 seconds'
        ORDER BY a.xact_start`,
      [...M42_LOCK_TABLES]
    );
    return r.length === 0
      ? pass(`sin transacciones de más de 30 s sobre ${M42_LOCK_TABLES.join(", ")}`)
      : warn(`${r.length}: ${list(r.map((x) => `pid ${x.pid} ${x.rel} ${x.mode} ${num(x.age)} s`), 6)} (esperá a que terminen: M42 caería por lock_timeout)`);
  });
}
/** `pre.SIT.reservedSlugs` (FAIL; corre siempre): ningún consultorio ni alias con un slug de `SIT_NEW_RESERVED_SLUGS`. */
export async function sitReservedSlugsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const r = await tenantSlugsInUse(tx, SIT_NEW_RESERVED_SLUGS);
  return r.length === 0
    ? pass(`ninguno de los ${SIT_NEW_RESERVED_SLUGS.length} slugs del Sitio (${SIT_NEW_RESERVED_SLUGS.join(", ")}) está en uso`)
    : fail(
        `${r.length} en uso (la vista previa del Sitio les taparía la sede, y el portal y la PWA los descartan): ` +
          `${list(r.map((x) => `${x.src} «${x.slug}» → ${x.tenantId}`), 20)} → renombralos antes del deploy`
      );
}
/** `post.M42.objects`: las 3 tablas con sus columnas exactas, las 2 columnas nuevas (text, NULL, sin DEFAULT) y las 3 FK. */
export async function m42ObjectsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return allOf(
    () => tablesShapeCheck(tx, M42_COLUMN_SHAPE),
    async () => {
      const r = await rows<{ n: string; s: string }>(
        tx,
        `SELECT table_name || '.' || column_name AS n, udt_name || ' ' || is_nullable || ' ' || coalesce(column_default, '-') AS s
           FROM information_schema.columns WHERE table_schema = 'public' AND (table_name || '.' || column_name) = ANY($1::text[])`,
        [...M42_NEW_COLUMNS]
      );
      const bad = M42_NEW_COLUMNS.filter((n) => r.find((x) => x.n === n)?.s !== "text YES -");
      return bad.length === 0 ? pass(`${M42_NEW_COLUMNS.join(", ")}: text NULL sin DEFAULT`) : fail(`con otra forma o faltantes: ${list(bad)}`);
    },
    () => fksExact(tx, M42_FK_DEFS, M42_TABLES)
  );
}
/** `post.M42.checks`: los CHECK de las 3 tablas y los 3 sobre tablas existentes, con su definición exacta; ninguno de más en las nuevas. */
export async function m42ChecksCheck(tx: Tx, m42cApplied = false): Promise<Pick<CheckRow, "status" | "detail">> {
  // GA WA2: con M42c aplicada, `SupportThread_topic_check` es el ensanchado (superset con WITHDRAWAL y CANCELLATION; lo fija
  // `post.M42c.checks`). El resto de las definiciones de M42 no cambia.
  const defs = m42cApplied ? { ...M42_CHECK_DEFS, SupportThread_topic_check: M42C_CHECK_DEFS.SupportThread_topic_check } : M42_CHECK_DEFS;
  return checksExact(tx, defs, M42_TABLES, M42_CHECKS.length - M42_EXISTING_CHECKS.length);
}
/** `post.M42.indexes`: los índices de las 3 tablas válidos y exactos; los 2 únicos parciales con su WHERE exacto. */
export async function m42IndexesCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return indexesExact(tx, M42_INDEX_DEFS, M42_TABLES);
}
const TENANT_PREDICATE = `("tenantId" = app_current_tenant_id())`;
/** `post.M42.rls`: ENABLE + FORCE en las 3; TenantSite / TenantSiteImage con la policy ALL de tenant; TenantSiteGrant solo SELECT. */
export async function m42RlsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return allOf(
    () =>
      rlsAndPolicies(tx, {
        TenantSite: ["TenantSite_tenant_isolation:ALL"],
        TenantSiteGrant: ["TenantSiteGrant_tenant_select:SELECT"],
        TenantSiteImage: ["TenantSiteImage_tenant_isolation:ALL"],
      }),
    () => policiesExact(tx, "TenantSite", [{ name: "TenantSite_tenant_isolation", cmd: "ALL", qual: TENANT_PREDICATE, check: TENANT_PREDICATE }]),
    () => policiesExact(tx, "TenantSiteImage", [{ name: "TenantSiteImage_tenant_isolation", cmd: "ALL", qual: TENANT_PREDICATE, check: TENANT_PREDICATE }]),
    () => policiesExact(tx, "TenantSiteGrant", [{ name: "TenantSiteGrant_tenant_select", cmd: "SELECT", qual: TENANT_PREDICATE, check: null }])
  );
}
/**
 * El instante en que terminó M42 en `_prisma_migrations`, como timestamp SIN zona en UTC (= los timestamps de Prisma), para
 * usar adentro del SQL (`cut`). Se calcula en la base y no se pasa un Date por parámetro: así no depende de cómo el driver
 * tipa el parámetro ni de la zona de la sesión.
 */
const M42_CUT_SQL = `(SELECT finished_at AT TIME ZONE 'UTC' FROM _prisma_migrations
   WHERE migration_name = $1 AND finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY finished_at DESC LIMIT 1)`;
async function m42Applied(tx: Tx): Promise<boolean> {
  return (await scalar(tx, `SELECT count(*) AS n FROM (SELECT ${M42_CUT_SQL} AS c) x WHERE c IS NOT NULL`, migrationName("M42"))) > 0;
}
/**
 * `post.M42.legacy`: todo consultorio que publicó ANTES de que terminara M42 (o tiene `siteEnabled` sin fecha) tiene su fila
 * `sitegrant_legacy_<id>` LEGACY, sin fin ni revocación; y ninguna fila del backfill de más. Compara contra el instante de
 * M42: lo publicado después lo mira `post.M42.legacyGap`. Una revocación posterior desde Plataforma la hace caer (como los
 * backfills de M32/M33: es para el `--post` del día del push).
 */
export async function m42LegacyCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  if (!(await m42Applied(tx))) return fail("M42 no está aplicada (o quedó rolled back)");
  const expected = `SELECT t.id, t.slug FROM "Tenant" t, (SELECT ${M42_CUT_SQL} AS c) cut
     WHERE t."siteEnabledAt" <= cut.c OR (t."siteEnabled" AND t."siteEnabledAt" IS NULL)`;
  const r = await rows<{ id: string; slug: string; ok: boolean }>(
    tx,
    `SELECT e.id, e.slug, EXISTS (SELECT 1 FROM "TenantSiteGrant" g WHERE g.id = $2 || e.id AND g."tenantId" = e.id
              AND g.source = 'LEGACY' AND g."endsAt" IS NULL AND g."revokedAt" IS NULL) AS ok
       FROM (${expected}) e ORDER BY e.slug`,
    migrationName("M42"),
    M42_LEGACY_PREFIX
  );
  const missing = r.filter((x) => !x.ok);
  if (missing.length) return fail(`${missing.length} publicados sin su otorgamiento LEGACY vivo: ${list(missing.map((x) => `«${x.slug}» → ${x.id}`), 20)}`);
  const extra = await rows<{ id: string }>(
    tx,
    `SELECT g.id FROM "TenantSiteGrant" g
      WHERE left(g.id, length($2)) = $2 AND NOT EXISTS (SELECT 1 FROM (${expected}) e WHERE g.id = $2 || e.id)
      ORDER BY 1`,
    migrationName("M42"),
    M42_LEGACY_PREFIX
  );
  if (extra.length) return fail(`${extra.length} filas del backfill de más (consultorio que no había publicado): ${list(extra.map((x) => x.id))}`);
  return pass(`${r.length} consultorios publicados con su otorgamiento LEGACY (sin fin ni revocación) · ninguno de más`);
}
/**
 * `post.M42.legacyGap` (informativo, nunca FAIL): consultorios que publicaron DESPUÉS de M42 y no tienen ningún
 * otorgamiento. Solo sirve en el `--post` que se corre JUSTO después del deploy del código: lo que aparece publicó con el
 * código viejo en la ventana migración → deploy y se le otorga «Ya lo tenía» desde Plataforma. Más adelante es ruido (un
 * consultorio nuevo que publica su Base también aparece).
 */
export async function m42LegacyGapCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return infoCheck(tx, "m42_gap", async () => {
    if (!(await m42Applied(tx))) return warn("M42 no está aplicada (o quedó rolled back)");
    const r = await rows<{ slug: string; at: string }>(
      tx,
      `SELECT t.slug, to_char(t."siteEnabledAt", 'YYYY-MM-DD"T"HH24:MI"Z"') AS at FROM "Tenant" t, (SELECT ${M42_CUT_SQL} AS c) cut
        WHERE t."siteEnabledAt" > cut.c AND NOT EXISTS (SELECT 1 FROM "TenantSiteGrant" g WHERE g."tenantId" = t.id)
        ORDER BY t."siteEnabledAt"`,
      migrationName("M42")
    );
    return r.length === 0
      ? pass("ningún consultorio publicó después de M42 sin otorgamiento")
      : warn(
          `${r.length} publicaron después de M42 sin otorgamiento: ${list(r.map((x) => `«${x.slug}» ${x.at}`), 20)} ` +
            `(justo después del deploy: publicaron con el código viejo → Plataforma › consultorio › «Sitio web» → Otorgar «Ya lo tenía»; más adelante es ruido: un consultorio nuevo con Base también aparece)`
        );
  });
}
/** `post.M42.rows` (informativo): filas en TenantSite y TenantSiteImage y tickets con tema (recién migrado: 0, 0 y 0). */
export async function m42RowsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return infoCheck(tx, "m42_rows", async () => {
    const [x] = await rows<Record<string, unknown>>(
      tx,
      `SELECT (SELECT count(*) FROM "TenantSite") AS s, (SELECT count(*) FROM "TenantSiteImage") AS i,
              (SELECT count(*) FROM "SupportThread" WHERE topic IS NOT NULL) AS t,
              (SELECT count(*) FROM "TenantSiteGrant") AS g`
    );
    return pass(`TenantSite ${num(x?.s)} · TenantSiteImage ${num(x?.i)} · tickets con tema ${num(x?.t)} · otorgamientos ${num(x?.g)} (recién migrado: 0 · 0 · 0 · los LEGACY)`);
  });
}

// ─── M42b ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** `pre.M42b.absent`: la columna `UserProfile.sessionsValidAfter` no existe todavía. */
export async function m42bAbsentCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return absent(tx, { columns: [M42B_COLUMN] });
}
/** `pre.M42b.target`: UserProfile existe con su PK sobre `id` y SIN RLS (una columna nueva no pide policy; si alguien le prendió RLS, se avisa). */
export async function m42bTargetCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const [x] = await rows<{ e: boolean; pk: string | null }>(
    tx,
    `SELECT c.relrowsecurity AS e,
            (SELECT pg_get_indexdef(i.indexrelid) FROM pg_index i WHERE i.indrelid = c.oid AND i.indisprimary AND i.indisvalid) AS pk
       FROM pg_class c WHERE c.oid = to_regclass('public."UserProfile"')`
  );
  if (!x) return fail("UserProfile no existe");
  if (x.pk !== `CREATE UNIQUE INDEX "UserProfile_pkey" ON public."UserProfile" USING btree (id)`) return fail("UserProfile sin su PK (id) válida");
  return x.e ? warn("UserProfile tiene RLS prendida (no debería: el userId sale de la sesión); M42b igual es aditiva") : pass("UserProfile con su PK (id) y sin RLS");
}
/** `post.M42b.column`: `sessionsValidAfter` timestamptz(6), NULL, sin DEFAULT; sin CHECK, índice ni FK sobre ella. */
export async function m42bColumnCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const [x] = await rows<{ t: string; nullable: string; d: string | null; prec: number | null }>(
    tx,
    `SELECT udt_name AS t, is_nullable AS nullable, column_default AS d, datetime_precision::int AS prec FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'UserProfile' AND column_name = 'sessionsValidAfter'`
  );
  if (!x) return fail(`${M42B_COLUMN} no existe`);
  const s = `${x.t} ${x.nullable} ${x.d ?? "-"} ${x.prec}`;
  if (s !== "timestamptz YES - 6") return fail(`${M42B_COLUMN}: ${s} (≠ timestamptz YES - 6)`);
  const deps = await rows<{ n: string }>(
    tx,
    `SELECT c.conname AS n FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
      WHERE c.conrelid = to_regclass('public."UserProfile"') AND a.attname = 'sessionsValidAfter'
     UNION ALL
     SELECT ic.relname FROM pg_index i JOIN pg_class ic ON ic.oid = i.indexrelid JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
      WHERE i.indrelid = to_regclass('public."UserProfile"') AND a.attname = 'sessionsValidAfter'`
  );
  return deps.length ? fail(`restricciones o índices sobre la columna (M42b no crea ninguno): ${list(deps.map((d) => d.n))}`) : pass(`${M42B_COLUMN}: timestamptz(6), NULL, sin DEFAULT; sin CHECK, índice ni FK`);
}
/** `post.M42b.rows` (informativo): cuentas con un corte de sesiones estampado (recién migrado: 0). */
export async function m42bRowsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return infoCheck(tx, "m42b_rows", async () => {
    const n = await scalar(tx, `SELECT count(*) AS n FROM "UserProfile" WHERE "sessionsValidAfter" IS NOT NULL`);
    return pass(`${n} cuentas con corte de sesiones (recién migrado: 0)`);
  });
}

// ─── M42c (GA · WA2 · W0a · sesión WA2-MIG: WhatsApp v2 —cuenta por profesional, coexistencia, cancelación—, consentimiento
// por defecto y temas de ticket de LEGC) ───────────────────────────────────────────────────────────────────────────────
// RUNBOOK «M42c en prod»; diseño `wip-20/ga-wa2-design.md` §B «M42c». Va en el push único DESPUÉS de M42b, ANTES del deploy.
// Las definiciones EXACTAS son las de `pg_get_*def` del Docker local tras `migrate deploy` (25-nov). Ningún detalle trae
// teléfonos, nombres ni mails: conteos, ids de consultorio y nombres de objetos ([GA-WA2-PRE8]).

/** Las 3 columnas nuevas de WhatsAppAccount y las 4 de Tenant (`udt NULLABLE default`; timestamp con precisión 3). */
export const M42C_COLUMN_SHAPE = {
  "WhatsAppAccount.practitionerId": "text YES -",
  "WhatsAppAccount.coexistence": "bool NO false",
  "WhatsAppAccount.autoReplyMessage": "text YES -",
  "Tenant.waConsentDefault": "bool NO false",
  "Tenant.waConsentDefaultAt": "timestamp YES -",
  "Tenant.waConsentDefaultByUserId": "text YES -",
  "Tenant.waConsentDefaultVersion": "text YES -",
} as const;
export const M42C_COLUMNS = Object.keys(M42C_COLUMN_SHAPE) as (keyof typeof M42C_COLUMN_SHAPE)[];
export const M42C_CHECK_DEFS = {
  SupportThread_topic_check:
    "CHECK (((topic IS NULL) OR (topic = ANY (ARRAY['SITE_PRO'::text, 'SITE_REQUEST'::text, 'WITHDRAWAL'::text, 'CANCELLATION'::text]))))",
  Tenant_waConsentDefault_check:
    "CHECK (((NOT \"waConsentDefault\") OR ((\"waConsentDefaultAt\" IS NOT NULL) AND (\"waConsentDefaultByUserId\" IS NOT NULL) AND (\"waConsentDefaultVersion\" IS NOT NULL) AND (\"waConsentDefaultVersion\" ~ '^[a-z0-9.-]{1,32}$'::text))))",
  WhatsAppAccount_autoReply_check:
    "CHECK (((\"autoReplyMessage\" IS NULL) OR (((char_length(\"autoReplyMessage\") >= 1) AND (char_length(\"autoReplyMessage\") <= 600)) AND (\"autoReplyMessage\" ~ '\\S'::text))))",
  WhatsAppMessage_cancel_refs_check:
    "CHECK (((((kind)::text <> ALL (ARRAY['BOOKING_CANCELLED'::text, 'BOOKINGS_CANCELLED'::text])) OR ((\"patientId\" IS NOT NULL) AND (\"bookingScheduledFor\" IS NOT NULL))) AND (((kind)::text <> 'BOOKINGS_CANCELLED'::text) OR ((\"seriesCount\" IS NOT NULL) AND ((\"seriesCount\" >= 2) AND (\"seriesCount\" <= 500))))))",
} as const;
export const M42C_CHECKS = Object.keys(M42C_CHECK_DEFS) as (keyof typeof M42C_CHECK_DEFS)[];
/** Los CHECK que M42c CREA (el de `SupportThread` lo REEMPLAZA: `pre.M42c.absent` no lo busca, `pre.M42c.oldIndex` sí). */
export const M42C_NEW_CHECKS = M42C_CHECKS.filter((n) => n !== "SupportThread_topic_check");
/** El CHECK de temas que deja M42 (= `M42_CHECK_DEFS.SupportThread_topic_check`): el que M42c ensancha. */
export const M42C_REPLACED_TOPIC_DEF = "CHECK (((topic IS NULL) OR (topic = ANY (ARRAY['SITE_PRO'::text, 'SITE_REQUEST'::text]))))";
/** Cantidad de CHECK por tabla después de M42c (M15 dejó 4 en la cuenta y 4 en la cola; M42c suma uno a cada una). */
export const M42C_CHECK_COUNT = { WhatsAppAccount: 5, WhatsAppMessage: 5 } as const;
export const M42C_FK_DEFS = {
  WhatsAppAccount_practitioner_tenant_fkey:
    "FOREIGN KEY (\"practitionerId\", \"tenantId\") REFERENCES \"Practitioner\"(id, \"tenantId\") ON DELETE RESTRICT",
  WhatsAppAccount_tenantId_fkey: "FOREIGN KEY (\"tenantId\") REFERENCES \"Tenant\"(id) ON DELETE RESTRICT",
} as const;
/** TODOS los índices de WhatsAppAccount después de M42c: el viejo `…_tenant_live_key` ausente y phone/waba intactos (D-WA2-2). */
export const M42C_INDEX_DEFS = {
  WhatsAppAccount_id_tenantId_key:
    "CREATE UNIQUE INDEX \"WhatsAppAccount_id_tenantId_key\" ON public.\"WhatsAppAccount\" USING btree (id, \"tenantId\")",
  WhatsAppAccount_phone_live_key:
    "CREATE UNIQUE INDEX \"WhatsAppAccount_phone_live_key\" ON public.\"WhatsAppAccount\" USING btree (\"phoneNumberId\") WHERE (status <> 'DISCONNECTED'::\"WhatsAppAccountStatus\")",
  WhatsAppAccount_pkey: "CREATE UNIQUE INDEX \"WhatsAppAccount_pkey\" ON public.\"WhatsAppAccount\" USING btree (id)",
  WhatsAppAccount_practitionerId_idx:
    "CREATE INDEX \"WhatsAppAccount_practitionerId_idx\" ON public.\"WhatsAppAccount\" USING btree (\"practitionerId\")",
  WhatsAppAccount_tenantId_status_idx:
    "CREATE INDEX \"WhatsAppAccount_tenantId_status_idx\" ON public.\"WhatsAppAccount\" USING btree (\"tenantId\", status)",
  WhatsAppAccount_tenant_clinic_live_key:
    "CREATE UNIQUE INDEX \"WhatsAppAccount_tenant_clinic_live_key\" ON public.\"WhatsAppAccount\" USING btree (\"tenantId\") WHERE ((\"practitionerId\" IS NULL) AND (status <> 'DISCONNECTED'::\"WhatsAppAccountStatus\"))",
  WhatsAppAccount_tenant_practitioner_live_key:
    "CREATE UNIQUE INDEX \"WhatsAppAccount_tenant_practitioner_live_key\" ON public.\"WhatsAppAccount\" USING btree (\"tenantId\", \"practitionerId\") WHERE ((\"practitionerId\" IS NOT NULL) AND (status <> 'DISCONNECTED'::\"WhatsAppAccountStatus\"))",
  WhatsAppAccount_waba_live_key:
    "CREATE UNIQUE INDEX \"WhatsAppAccount_waba_live_key\" ON public.\"WhatsAppAccount\" USING btree (\"wabaId\") WHERE (status <> 'DISCONNECTED'::\"WhatsAppAccountStatus\")",
} as const;
/** Los 3 índices que M42c crea (`pre.M42c.absent` los busca por nombre). */
export const M42C_NEW_INDEXES = [
  "WhatsAppAccount_practitionerId_idx", "WhatsAppAccount_tenant_clinic_live_key", "WhatsAppAccount_tenant_practitioner_live_key",
] as const;
/** El índice que M42c BORRA (D-WA2-M1, excepción aprobada): `pre.M42c.oldIndex` lo exige con esta definición EXACTA. */
export const M42C_OLD_INDEX = "WhatsAppAccount_tenant_live_key";
export const M42C_OLD_INDEX_DEF =
  "CREATE UNIQUE INDEX \"WhatsAppAccount_tenant_live_key\" ON public.\"WhatsAppAccount\" USING btree (\"tenantId\") WHERE (status <> 'DISCONNECTED'::\"WhatsAppAccountStatus\")";
/** Destino de la FK compuesta nueva (EV2 M9). */
export const M42C_FK_TARGET_DEF = "CREATE UNIQUE INDEX \"Practitioner_id_tenantId_key\" ON public.\"Practitioner\" USING btree (id, \"tenantId\")";
/** Los 2 enums con su orden EXACTO después de M42c (ADD VALUE suma al final; el orden de los previos no cambia). */
export const M42C_ENUMS = {
  WhatsAppTemplateKey: ["BOOKING_CREATED", "BOOKING_MOVED", "BOOKINGS_UPDATED", "BOOKING_REMINDER", "DOCUMENT_SHARED", "BOOKING_CANCELLED", "BOOKINGS_CANCELLED"],
  WhatsAppMessageKind: [
    "BOOKING_CREATED", "BOOKING_MOVED", "BOOKINGS_UPDATED", "BOOKING_REMINDER", "DOCUMENT_SHARED", "TEST", "REPLY", "BOOKING_CANCELLED", "BOOKINGS_CANCELLED",
  ],
} as const;
export const M42C_NEW_ENUM_VALUES = ["BOOKING_CANCELLED", "BOOKINGS_CANCELLED"] as const;
/** Lo que M42c lockea (ACCESS EXCLUSIVE breve): WhatsAppAccount (columnas, FK, índices), WhatsAppMessage (CHECK), SupportThread
 * (CHECK) y Tenant (columnas); SHARE ROW EXCLUSIVE sobre Practitioner por la FK. Con WhatsApp apagado, las dos de WA están quietas. */
export const M42C_LOCK_TABLES = ["WhatsAppAccount", "WhatsAppMessage", "SupportThread", "Tenant", "Practitioner"] as const;
/**
 * `pre.M42c.phoneShapes` (D-TEL-2, informativo y SIN PHI): las columnas de teléfono que el código nuevo lee tolerante y escribe en
 * E.164. Solo las que existen en la base (`to_regclass` + `information_schema`); `otherPhones` (array) y los de WhatsApp quedan afuera.
 */
export const M42C_PHONE_COLUMNS = [
  "Patient.phone", "Tenant.phone", "Tenant.whatsapp", "Location.phone", "Practitioner.contactWhatsapp",
  "PatientUserProfile.phone", "Booking.guestPhone", "EmergencyContact.phone", "SupportThread.leadPhone",
] as const;
/** Clasificación de `phoneShapes` (la misma que usa `lib/phone.ts`): celular AR, otro E.164 (fijo AR o extranjero), vacío y crudo. */
export const M42C_PHONE_SQL = {
  mobile: `^\\+549[0-9]{10}$`,
  e164: `^\\+[1-9][0-9]{7,14}$`,
} as const;

/** El SQL de `oldIndex` / `post.M42c.*` de una consulta de índice por nombre. */
async function indexDef(tx: Tx, name: string): Promise<{ def: string; v: boolean } | null> {
  const [x] = await rows<{ def: string; v: boolean }>(
    tx,
    `SELECT pg_get_indexdef(i.indexrelid) AS def, i.indisvalid AS v FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      WHERE c.relnamespace = 'public'::regnamespace AND c.relname = $1`,
    name
  );
  return x ?? null;
}

/**
 * `pre.M42c.absent`: no existen las 7 columnas, los 3 CHECK y la FK nuevos (por nombre, en cualquier tabla) ni los 3 índices
 * nuevos. Los 2 valores de enum van APARTE: `ADD VALUE IF NOT EXISTS` corre FUERA de la tx, así que un deploy que cayó por
 * `lock_timeout` deja los valores y nada más; volver a aplicar funciona (es idempotente). Por eso dan WARN, no FAIL.
 */
export async function m42cAbsentCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const base = await absent(tx, { columns: M42C_COLUMNS });
  const cons = await rows<{ n: string }>(
    tx,
    `SELECT conname AS n FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conname = ANY($1::text[]) ORDER BY 1`,
    [...M42C_NEW_CHECKS, "WhatsAppAccount_practitioner_tenant_fkey"]
  );
  const more = [
    ...cons.map((x) => `restricción ${x.n}`),
    ...(await indexesNamed(tx, M42C_NEW_INDEXES)).map((n) => `índice ${n}`),
  ];
  const total = M42C_COLUMNS.length + M42C_NEW_CHECKS.length + 1 + M42C_NEW_INDEXES.length;
  if (base.status !== "PASS") return more.length ? fail(`${base.detail}; además: ${list(more)}`) : base;
  if (more.length) return fail(`ya existen (alguien los creó a mano o la migración quedó a medias): ${list(more)}`);
  const labels = await rows<{ t: string; l: string }>(
    tx,
    `SELECT t.typname AS t, e.enumlabel AS l FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
      WHERE t.typname = ANY($1::text[]) AND e.enumlabel = ANY($2::text[]) ORDER BY 1, 2`,
    Object.keys(M42C_ENUMS),
    [...M42C_NEW_ENUM_VALUES]
  );
  return labels.length
    ? warn(
        `ninguno de los ${total} objetos existe, pero ya están los valores de enum ${list(labels.map((x) => `${x.t}.${x.l}`))} ` +
          "(un deploy anterior de M42c cayó después del ADD VALUE, que corre fuera de la tx): re-aplicar es seguro, son IF NOT EXISTS"
      )
    : pass(`ninguno de los ${total} objetos ni los ${M42C_NEW_ENUM_VALUES.length * 2} valores de enum existe todavía`);
}
/**
 * `pre.M42c.oldIndex`: lo que M42c BORRA o REEMPLAZA está como lo dejó el repo: `WhatsAppAccount_tenant_live_key` válido y con
 * su definición EXACTA (D-WA2-M1: si falta o difiere, el DROP INDEX tira o borra otra cosa que la que se aprobó) y
 * `SupportThread_topic_check` con la de M42 (el DROP CONSTRAINT lo exige; otra definición = alguien lo cambió a mano).
 */
export async function m42cOldIndexCheck(tx: Tx, m42Pending = false): Promise<Pick<CheckRow, "status" | "detail">> {
  const idx = await indexDef(tx, M42C_OLD_INDEX);
  if (!idx) return fail(`${M42C_OLD_INDEX} no existe: el DROP INDEX de M42c tiraría (y nada garantiza una cuenta viva por consultorio)`);
  if (!idx.v) return fail(`${M42C_OLD_INDEX} quedó inválido (indisvalid = false)`);
  if (idx.def !== M42C_OLD_INDEX_DEF) return fail(`${M42C_OLD_INDEX} con otra definición (≠ la de M15): ${idx.def}`);
  const [t] = await rows<{ def: string }>(
    tx,
    `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = to_regclass('public."SupportThread"') AND conname = 'SupportThread_topic_check'`
  );
  // PRC-MIG (25-nov): en el push único M42 va en el MISMO deploy que M42c (M36 → … → M42 → M42b → M42c), así que en el `--pre`
  // de prod el CHECK de temas todavía no existe y lo crea M42 antes que M42c: no es FAIL (antes frenaba el push entero).
  if (!t && m42Pending) {
    return pass(`${M42C_OLD_INDEX} = el de M15 (único parcial por consultorio); SupportThread_topic_check lo crea M42 en este mismo deploy, antes que M42c`);
  }
  if (!t) return fail("SupportThread_topic_check no existe (M42 no está aplicada o lo borraron): el DROP CONSTRAINT de M42c tiraría");
  if (t.def !== M42C_REPLACED_TOPIC_DEF) return fail(`SupportThread_topic_check con otra definición (≠ la de M42): ${t.def}`);
  return pass(`${M42C_OLD_INDEX} = el de M15 (único parcial por consultorio) y SupportThread_topic_check = el de M42 (SITE_PRO, SITE_REQUEST)`);
}
/** `pre.M42c.fkTarget`: `Practitioner_id_tenantId_key` (destino de la FK compuesta nueva) existe, válido, único y exacto. */
export async function m42cFkTargetCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const x = await indexDef(tx, "Practitioner_id_tenantId_key");
  if (!x) return fail("Practitioner_id_tenantId_key no existe: la FK compuesta de M42c no tiene destino (42830)");
  if (!x.v) return fail("Practitioner_id_tenantId_key quedó inválido (indisvalid = false)");
  return x.def === M42C_FK_TARGET_DEF ? pass("Practitioner_id_tenantId_key (id, tenantId) único y válido") : fail(`otra definición: ${x.def}`);
}
/**
 * `pre.M42c.liveAccounts` (gate): ningún consultorio con más de una cuenta viva. Hoy lo garantiza el índice que M42c borra; si
 * hubiera dos, el CREATE UNIQUE INDEX del consultorio (todas las cuentas existentes quedan con `practitionerId` NULL) daría 23505.
 */
export async function m42cLiveAccountsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const dup = await rows<{ t: string; n: unknown }>(
    tx,
    `SELECT "tenantId" AS t, count(*) AS n FROM "WhatsAppAccount" WHERE status <> 'DISCONNECTED' GROUP BY 1 HAVING count(*) > 1 ORDER BY 1`
  );
  if (dup.length) return fail(`consultorios con más de una cuenta viva (el único nuevo daría 23505): ${list(dup.map((d) => `${d.t} (${num(d.n)})`))}`);
  const [x] = await rows<{ live: unknown; all: unknown }>(
    tx,
    `SELECT count(*) FILTER (WHERE status <> 'DISCONNECTED') AS live, count(*) AS all FROM "WhatsAppAccount"`
  );
  return pass(`${num(x?.live)} cuentas vivas (todas quedan como cuenta del consultorio), ${num(x?.all)} en total; ninguna repetida`);
}
/** `pre.M42c.consents` (informativo, sin PHI): pacientes por estado de consentimiento y consultorios con cuenta viva. */
export async function m42cConsentsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return infoCheck(tx, "m42c_consents", async () => {
    const [x] = await rows<{ g: unknown; r: unknown; n: unknown; t: unknown }>(
      tx,
      `SELECT count(*) FILTER (WHERE "waConsent" = 'GRANTED') AS g, count(*) FILTER (WHERE "waConsent" = 'REVOKED') AS r,
              count(*) FILTER (WHERE "waConsent" IS NULL) AS n,
              (SELECT count(DISTINCT "tenantId") FROM "WhatsAppAccount" WHERE status <> 'DISCONNECTED') AS t
         FROM "Patient"`
    );
    return pass(
      `pacientes con avisos aceptados ${num(x?.g)} · dados de baja ${num(x?.r)} · sin respuesta ${num(x?.n)} ` +
        `(el consentimiento por defecto solo pretilda a los «sin respuesta»); consultorios con cuenta viva ${num(x?.t)}`
    );
  });
}
/**
 * `pre.M42c.phoneShapes` (informativo, SIN PHI, D-TEL-2): por columna de teléfono, cuántos valores son celular AR en E.164,
 * otro E.164, vacíos o crudos. Sin backfill: el código nuevo los lee tolerante y los guarda en E.164 al editarlos.
 */
export async function m42cPhoneShapesCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return infoCheck(tx, "m42c_phone_shapes", async () => {
    const have = await existingColumns(tx, M42C_PHONE_COLUMNS);
    const parts: string[] = [];
    for (const col of M42C_PHONE_COLUMNS) {
      if (!have.includes(col)) continue;
      const [t, c] = col.split(".");
      const v = `"${c}"`;
      const [x] = await rows<{ m: unknown; e: unknown; z: unknown; r: unknown }>(
        tx,
        `SELECT count(*) FILTER (WHERE ${v} ~ $1) AS m,
                count(*) FILTER (WHERE ${v} ~ $2 AND ${v} !~ $1) AS e,
                count(*) FILTER (WHERE ${v} IS NULL OR btrim(${v}) = '') AS z,
                count(*) FILTER (WHERE btrim(${v}) <> '' AND ${v} !~ $2) AS r
           FROM "${t}"`,
        M42C_PHONE_SQL.mobile,
        M42C_PHONE_SQL.e164
      );
      parts.push(`${col}: ${num(x?.m)} cel · ${num(x?.e)} otro E.164 · ${num(x?.z)} vacío · ${num(x?.r)} crudo`);
    }
    return pass(parts.length ? parts.join("; ") : "ninguna columna de teléfono encontrada");
  });
}
/** `post.M42c.columns`: las 7 columnas con su forma exacta (DEFAULT constante: solo catálogo, sin reescribir la tabla). */
export async function m42cColumnsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const r = await rows<{ n: string; t: string; nullable: string; d: string | null; prec: number | null }>(
    tx,
    `SELECT table_name || '.' || column_name AS n, udt_name AS t, is_nullable AS nullable, column_default AS d, datetime_precision::int AS prec
       FROM information_schema.columns WHERE table_schema = 'public' AND (table_name || '.' || column_name) = ANY($1::text[])`,
    [...M42C_COLUMNS]
  );
  const bad: string[] = [];
  for (const n of M42C_COLUMNS) {
    const x = r.find((y) => y.n === n);
    const s = x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe";
    if (s !== M42C_COLUMN_SHAPE[n]) bad.push(`${n}: ${s} (≠ ${M42C_COLUMN_SHAPE[n]})`);
    if (x?.t === "timestamp" && x.prec !== 3) bad.push(`${n}: precisión ${x.prec} (≠ 3)`);
  }
  return bad.length ? fail(list(bad, 8)) : pass(`${M42C_COLUMNS.length} columnas exactas (WhatsAppAccount 3, Tenant 4)`);
}
/** `post.M42c.indexes`: TODOS los índices de WhatsAppAccount exactos: el viejo ausente, phone/waba intactos y los 3 nuevos. */
export async function m42cIndexesCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const v = await indexesExact(tx, M42C_INDEX_DEFS, ["WhatsAppAccount"]);
  if (v.status !== "PASS") return v;
  return (await indexDef(tx, M42C_OLD_INDEX)) ? fail(`${M42C_OLD_INDEX} sigue existiendo`) : pass(`${v.detail}; ${M42C_OLD_INDEX} ausente`);
}
/** `post.M42c.checks`: los 4 CHECK exactos y convalidados; WhatsAppAccount y WhatsAppMessage con 5 cada una, ninguno de más. */
export async function m42cChecksCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return allOf(
    () => checksExact(tx, M42C_CHECK_DEFS, [], 0),
    () => checkCount(tx, ["WhatsAppAccount"], M42C_CHECK_COUNT.WhatsAppAccount),
    () => checkCount(tx, ["WhatsAppMessage"], M42C_CHECK_COUNT.WhatsAppMessage)
  );
}
/** `post.M42c.fk`: las 2 FK de WhatsAppAccount exactas (la compuesta nueva, RESTRICT) y ninguna de más. */
export async function m42cFkCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return fksExact(tx, M42C_FK_DEFS, ["WhatsAppAccount"]);
}
/** `post.M42c.enums`: los 2 enums con su orden EXACTO (los valores previos no se movieron; los nuevos, al final). */
export async function m42cEnumsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const bad: string[] = [];
  for (const [t, want] of Object.entries(M42C_ENUMS)) {
    const got = await enumLabels(tx, t);
    if (got.join(",") !== want.join(",")) bad.push(`${t}: ${got.join(",")}`);
  }
  return bad.length ? fail(`orden distinto al del repo: ${list(bad)}`) : pass("WhatsAppTemplateKey (7) y WhatsAppMessageKind (9) con BOOKING_CANCELLED y BOOKINGS_CANCELLED al final");
}
/** `post.M42c.rls`: sin RLS nueva; WhatsAppAccount / WhatsAppMessage siguen ENABLE + FORCE con su policy de solo lectura exacta. */
export async function m42cRlsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const read = (name: string) => [{ name, cmd: "SELECT", qual: TENANT_PREDICATE, check: null }];
  return allOf(
    () => rlsAndPolicies(tx, { WhatsAppAccount: ["WhatsAppAccount_tenant_read:SELECT"], WhatsAppMessage: ["WhatsAppMessage_tenant_read:SELECT"] }),
    () => policiesExact(tx, "WhatsAppAccount", read("WhatsAppAccount_tenant_read")),
    () => policiesExact(tx, "WhatsAppMessage", read("WhatsAppMessage_tenant_read"))
  );
}
/** `post.M42c.rows` (informativo): cuentas por alcance, coexistencia, respuestas propias, consentimiento por defecto, avisos de cancelación y tickets de LEGC. */
export async function m42cRowsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return infoCheck(tx, "m42c_rows", async () => {
    const [x] = await rows<{ c: unknown; p: unknown; x: unknown; a: unknown; d: unknown; m: unknown; t: unknown }>(
      tx,
      `SELECT (SELECT count(*) FROM "WhatsAppAccount" WHERE "practitionerId" IS NULL AND status <> 'DISCONNECTED') AS c,
              (SELECT count(*) FROM "WhatsAppAccount" WHERE "practitionerId" IS NOT NULL AND status <> 'DISCONNECTED') AS p,
              (SELECT count(*) FROM "WhatsAppAccount" WHERE coexistence) AS x,
              (SELECT count(*) FROM "WhatsAppAccount" WHERE "autoReplyMessage" IS NOT NULL) AS a,
              (SELECT count(*) FROM "Tenant" WHERE "waConsentDefault") AS d,
              (SELECT count(*) FROM "WhatsAppMessage" WHERE kind::text IN ('BOOKING_CANCELLED','BOOKINGS_CANCELLED')) AS m,
              (SELECT count(*) FROM "SupportThread" WHERE topic IN ('WITHDRAWAL','CANCELLATION')) AS t`
    );
    return pass(
      `cuentas vivas: consultorio ${num(x?.c)} · profesional ${num(x?.p)}; coexistencia ${num(x?.x)} · respuesta propia ${num(x?.a)}; ` +
        `consultorios con consentimiento por defecto ${num(x?.d)}; avisos de cancelación ${num(x?.m)}; tickets de arrepentimiento o baja ${num(x?.t)} ` +
        "(recién migrado: profesional 0 y el resto 0)"
    );
  });
}

// ─── M42d (GA · WA2 · W0b · sesión PRC-MIG: precios de lista, prueba de 30 días, vigencia de la oferta y etapa anual) ────
// RUNBOOK «M42d en prod»; diseño `wip-20/ga-wa2-design.md` §D. SOLO DATOS, idempotente, con el rastro de Plataforma. Va en el
// push único DESPUÉS de M42c, ANTES del deploy. Los valores de acá son los del SQL: `tests/unit/ga-prc-precheck.test.ts` los
// compara contra el archivo ([GA-PRC-PRE2]). Ningún detalle trae nombres ni mails: planes, conteos e ids de fila.

/** Precios de lista por mes, en centavos (decisión 3 de Martin del 24-nov; montos ajustados el 29-nov). Libre no: es a medida. */
export const M42D_PRICES = { INDIVIDUAL: 2340000, CONSULTORIO: 7890000, CLINICA: 13690000 } as const;
export type M42dPlan = keyof typeof M42D_PRICES;
export const M42D_PLANS = Object.keys(M42D_PRICES) as M42dPlan[];
/** Prueba de Individual: de los 14 de M8 a 30 (Consultorio y Clínica siguen en 0 hasta BIL). */
export const M42D_TRIAL = { plan: "INDIVIDUAL", from: 14, to: 30 } as const;
/** Fin de la oferta lanzamiento (decisión 6 de Martin): desde el día AR en que corre M42d hasta este, inclusive. */
export const M42D_LAUNCH_ENDS_ON = "2027-03-31";
export const M42D_NOTE_PRICE = "Precio de lista inicial (M42d, decisión de Martin del 29-nov)";
/** Ids deterministas de las filas de historial que escribe (y su auditoría: `'m42d:' || id`). */
export const M42D_PRICE_IDS = {
  INDIVIDUAL: "m42d_price_INDIVIDUAL",
  CONSULTORIO: "m42d_price_CONSULTORIO",
  CLINICA: "m42d_price_CLINICA",
} as const satisfies Record<M42dPlan, string>;
export const M42D_OFFER_IDS = { trial: "m42d_trial_INDIVIDUAL", launch: "m42d_launch", annual: "m42d_annual_public" } as const;
export const M42D_CHANGE_IDS = [...Object.values(M42D_PRICE_IDS), ...Object.values(M42D_OFFER_IDS)] as const;
export const m42dAuditKey = (id: string): string => `m42d:${id}`;

type M42dPlanRow = { plan: M42dPlan; priceCents: number | null; history: number; pending: number };
/** Precio vigente e historial de los 3 planes (`history` = filas de `SaasPlanPriceChange` que NO son de M42d). */
async function m42dPlanRows(tx: Tx): Promise<M42dPlanRow[]> {
  const r = await rows<{ plan: M42dPlan; p: unknown; h: unknown; q: unknown }>(
    tx,
    `SELECT c.plan::text AS plan, c."priceCents" AS p,
            (SELECT count(*) FROM "SaasPlanPriceChange" h WHERE h.plan = c.plan AND h.id NOT LIKE 'm42d\\_%') AS h,
            (SELECT count(*) FROM "SaasPlanPriceChange" h WHERE h.plan = c.plan AND h."appliedAt" IS NULL) AS q
       FROM "SaasPlanConfig" c WHERE c.plan::text = ANY($1::text[]) ORDER BY c."sortOrder", c.plan`,
    [...M42D_PLANS]
  );
  return r.map((x) => ({ plan: x.plan, priceCents: x.p === null ? null : num(x.p), history: num(x.h), pending: num(x.q) }));
}
const ars = (cents: number | null) => (cents === null ? "NULL («Consultá»)" : `${cents} centavos`);

/**
 * `pre.M42d.targets` (gate): lo que M42d lee y escribe está. `SaasPlanConfig` con las filas de los 3 planes, el historial de
 * precios, `PlatformAuditEvent` con su único de `idempotencyKey` (el blanco del ON CONFLICT: sin él, 42P10) y la fila 'default'
 * de `SaasOfferConfig` con `SaasOfferChange`. Esas dos son de M41: si M41 va en este mismo deploy (`m41Pending`) las crea con la
 * siembra antes que M42d, y no faltar acá no es FAIL.
 */
export async function m42dTargetsCheck(tx: Tx, m41Pending: boolean): Promise<Pick<CheckRow, "status" | "detail">> {
  const have = await existingTables(tx, ["SaasPlanConfig", "SaasPlanPriceChange", "PlatformAuditEvent", "SaasOfferConfig", "SaasOfferChange"]);
  const missing = ["SaasPlanConfig", "SaasPlanPriceChange", "PlatformAuditEvent"].filter((t) => !have.includes(t));
  if (missing.length) return fail(`faltan las tablas ${list(missing)}`);
  const plans = (await rows<{ p: string }>(tx, `SELECT plan::text AS p FROM "SaasPlanConfig" WHERE plan::text = ANY($1::text[])`, [...M42D_PLANS])).map((x) => x.p);
  const noPlan = M42D_PLANS.filter((p) => !plans.includes(p));
  if (noPlan.length) return fail(`SaasPlanConfig sin la fila de ${list(noPlan)}: M42d no le cargaría el precio`);
  const [uq] = await rows<{ v: boolean; u: boolean }>(
    tx,
    `SELECT i.indisvalid AS v, i.indisunique AS u FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      WHERE c.relnamespace = 'public'::regnamespace AND c.relname = 'PlatformAuditEvent_idempotencyKey_key'`
  );
  if (!uq?.v || !uq.u) return fail("PlatformAuditEvent_idempotencyKey_key falta, no es único o quedó inválido: el ON CONFLICT de M42d tiraría (42P10)");
  const offerTables = ["SaasOfferConfig", "SaasOfferChange"].filter((t) => have.includes(t));
  if (offerTables.length < 2) {
    return m41Pending
      ? pass(`SaasPlanConfig con los 3 planes, historial y auditoría listos; SaasOfferConfig / SaasOfferChange las crea M41 en este mismo deploy, antes que M42d`)
      : fail(`faltan ${list(["SaasOfferConfig", "SaasOfferChange"].filter((t) => !have.includes(t)))} y M41 no está pendiente`);
  }
  const def = await scalar(tx, `SELECT count(*) AS n FROM "SaasOfferConfig" WHERE id = 'default'`);
  return def === 1
    ? pass("SaasPlanConfig con los 3 planes, historial de precios, auditoría con su único de idempotencia y la fila 'default' de la oferta")
    : fail("SaasOfferConfig sin la fila 'default' (M41): M42d tiraría «falta la fila default»");
}

/** `pre.M42d.prices` (informativo): por plan, el precio de hoy y qué hace M42d (lo carga solo si es NULL y sin historial). */
export async function m42dPricesCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return infoCheck(tx, "m42d_prices", async () => {
    const r = await m42dPlanRows(tx);
    const parts = r.map((x) =>
      x.priceCents === null && x.history === 0 && x.pending === 0
        ? `${x.plan}: ${ars(null)} → ${ars(M42D_PRICES[x.plan])}`
        : `${x.plan}: ${ars(x.priceCents)}, NO lo toca (${x.priceCents !== null ? "precio ya cargado" : "tiene historial"}${x.history ? `, ${x.history} cambios previos` : ""})`
    );
    return pass(`${parts.join(" · ")}; Libre no se toca`);
  });
}

/**
 * `pre.M42d.pending` (aviso): cambios programados sin aplicar de los 3 planes o de los tipos de la oferta que toca M42d. Con
 * uno, M42d no carga ese valor (el pendiente es una decisión de Plataforma) y el cron lo aplica cuando rija; un precio pendiente,
 * además, solo lo aplica la etapa 1 de `runSaasBilling`, que con `SAAS_BILLING_MODE=off` no corre. WARN, no frena.
 */
export async function m42dPendingCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const prices = await rows<{ id: string; plan: string; d: string }>(
    tx,
    `SELECT id, plan::text AS plan, to_char("effectiveFrom", 'YYYY-MM-DD HH24:MI') AS d FROM "SaasPlanPriceChange"
      WHERE "appliedAt" IS NULL AND plan::text = ANY($1::text[]) ORDER BY "effectiveFrom", id`,
    [...M42D_PLANS]
  );
  const offer = (await existingTables(tx, ["SaasOfferChange"])).length
    ? await rows<{ id: string; k: string; d: string }>(
        tx,
        `SELECT id, kind AS k, to_char("effectiveFrom", 'YYYY-MM-DD HH24:MI') AS d FROM "SaasOfferChange"
          WHERE "appliedAt" IS NULL AND (kind IN ('LAUNCH_OFFER','ANNUAL_PUBLIC') OR (kind = 'TRIAL_DAYS' AND plan = 'INDIVIDUAL'))
          ORDER BY "effectiveFrom", id`
      )
    : [];
  const all = [...prices.map((x) => `precio ${x.plan} ${x.id} (${x.d} UTC)`), ...offer.map((x) => `${x.k} ${x.id} (${x.d} UTC)`)];
  return all.length
    ? warn(`cambios programados sin aplicar: ${list(all)}. M42d no pisa esos valores; los precios pendientes los aplica el cron solo con SAAS_BILLING_MODE ≠ off`)
    : pass("ningún cambio programado sin aplicar de los 3 planes ni de la prueba de Individual, la oferta o la etapa");
}

/** `pre.M42d.trial` (informativo): la prueba de hoy por plan; Individual pasa a 30 solo si es 14 y sin historial. */
export async function m42dTrialCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return infoCheck(tx, "m42d_trial", async () => {
    const r = await m41TrialDays(tx);
    const ind = r.find((x) => x.plan === M42D_TRIAL.plan);
    const hist = (await existingTables(tx, ["SaasOfferChange"])).length
      ? await scalar(tx, `SELECT count(*) AS n FROM "SaasOfferChange" WHERE kind = 'TRIAL_DAYS' AND plan = 'INDIVIDUAL' AND id NOT LIKE 'm42d\\_%'`)
      : 0;
    const what =
      ind?.trialDays === M42D_TRIAL.from && hist === 0
        ? `Individual ${M42D_TRIAL.from} → ${M42D_TRIAL.to}`
        : `Individual queda en ${ind?.trialDays ?? "?"} (no es ${M42D_TRIAL.from} o tiene historial)`;
    return pass(`${r.map((x) => `${x.plan} ${x.trialDays} días`).join(" · ")}; ${what}. No cambia el fin de prueba de ningún consultorio (C-OFE11)`);
  });
}

/**
 * `pre.M42d.audience` (informativo): consultorios ACTIVOS por plan, sin cancelar y SIN precio a medida: los que verían el precio
 * de lista y a los que el cron les mandaría «Nuevo precio del plan» si el cobro se prende dentro de 40 días (mismo filtro que
 * `runSaasBilling`). Los de precio a medida, aparte. Solo conteos.
 */
export async function m42dAudienceCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return infoCheck(tx, "m42d_audience", async () => {
    const r = await rows<{ plan: string; list: unknown; custom: unknown }>(
      tx,
      `SELECT t."saasPlan"::text AS plan,
              count(*) FILTER (WHERE s."tenantId" IS NULL OR s."customPriceCents" IS NULL) AS list,
              count(*) FILTER (WHERE s."customPriceCents" IS NOT NULL) AS custom
         FROM "Tenant" t LEFT JOIN "SaasSubscription" s ON s."tenantId" = t.id
        WHERE t.status = 'ACTIVE' AND t."subscriptionStatus" <> 'CANCELLED' AND t."saasPlan"::text = ANY($1::text[])
        GROUP BY 1`,
      [...M42D_PLANS]
    );
    const by = (p: string) => r.find((x) => x.plan === p);
    return pass(
      `con precio de lista: ${M42D_PLANS.map((p) => `${p} ${num(by(p)?.list)}`).join(" · ")}; con precio a medida (no cambia): ` +
        `${M42D_PLANS.map((p) => `${p} ${num(by(p)?.custom)}`).join(" · ")}. Con SAAS_BILLING_MODE=off no sale ningún mail ni cargo`
    );
  });
}

/** `post.M42d.prices`: los 3 planes con el precio de M42d y su fila de historial. Otro precio con historial ajeno = WARN (Plataforma). */
export async function m42dPricesPostCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const r = await m42dPlanRows(tx);
  const mine = await rows<{ id: string; p: unknown }>(tx, `SELECT id, "priceCents" AS p FROM "SaasPlanPriceChange" WHERE id = ANY($1::text[])`, [
    ...Object.values(M42D_PRICE_IDS),
  ]);
  const bad: string[] = [];
  const other: string[] = [];
  for (const x of r) {
    const row = mine.find((m) => m.id === M42D_PRICE_IDS[x.plan]);
    if (x.priceCents === M42D_PRICES[x.plan] && row && num(row.p) === M42D_PRICES[x.plan]) continue;
    if (x.history > 0) other.push(`${x.plan} ${ars(x.priceCents)} (${x.history} cambios de Plataforma)`);
    else bad.push(`${x.plan}: ${ars(x.priceCents)}${row ? "" : ", sin la fila m42d"} (≠ ${ars(M42D_PRICES[x.plan])})`);
  }
  if (bad.length) return fail(list(bad));
  if (other.length) return warn(`no los cargó M42d: ${list(other)}`);
  return pass(`${M42D_PLANS.map((p) => `${p} ${ars(M42D_PRICES[p])}`).join(" · ")}, cada uno con su fila de historial`);
}

/** `post.M42d.offer`: etapa «anual» prendida y la oferta con fechas hasta el 31-03-2027. Otro valor con historial ajeno = WARN. */
export async function m42dOfferPostCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const [c] = await rows<{ pub: boolean; on: boolean; s: string | null; e: string | null; plans: string[] }>(
    tx,
    `SELECT "annualPublic" AS pub, "launchEnabled" AS on, "launchStartsOn"::text AS s, "launchEndsOn"::text AS e, "launchPlans" AS plans
       FROM "SaasOfferConfig" WHERE id = 'default'`
  );
  if (!c) return fail("SaasOfferConfig sin la fila 'default'");
  const ext = await rows<{ k: string; n: unknown }>(
    tx,
    `SELECT kind AS k, count(*) AS n FROM "SaasOfferChange" WHERE kind IN ('LAUNCH_OFFER','ANNUAL_PUBLIC') AND id NOT LIKE 'm42d\\_%' GROUP BY 1`
  );
  const extOf = (k: string) => num(ext.find((x) => x.k === k)?.n);
  const [l] = await rows<{ s: string }>(tx, `SELECT "launchStartsOn"::text AS s FROM "SaasOfferChange" WHERE id = $1`, M42D_OFFER_IDS.launch);
  const bad: string[] = [];
  const other: string[] = [];
  if (!c.pub) (extOf("ANNUAL_PUBLIC") ? other : bad).push("etapa «lista» (pago anual apagado)");
  const launchOk = c.e === M42D_LAUNCH_ENDS_ON && c.s !== null && (!l || c.s === l.s);
  if (!launchOk) (extOf("LAUNCH_OFFER") ? other : bad).push(`oferta ${c.s ?? "—"} → ${c.e ?? "—"} (≠ día de M42d → ${M42D_LAUNCH_ENDS_ON})`);
  const desc = `etapa ${c.pub ? "«anual»" : "«lista»"} · oferta ${c.on ? "prendida" : "apagada"} {${(c.plans ?? []).join(",")}} ${c.s ?? "—"} → ${c.e ?? "—"}`;
  if (bad.length) return fail(`${list(bad)} (${desc})`);
  if (other.length) return warn(`no lo dejó M42d (cambiado desde Plataforma): ${list(other)} (${desc})`);
  return pass(desc);
}

/** `post.M42d.trial`: Individual con 30 días; Consultorio y Clínica, informativos. Otro valor con historial ajeno = WARN. */
export async function m42dTrialPostCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const r = await m41TrialDays(tx);
  const ind = r.find((x) => x.plan === M42D_TRIAL.plan);
  const desc = r.filter((x) => x.plan !== "LIBRE").map((x) => `${x.plan} ${x.trialDays} días`).join(" · ");
  if (ind?.trialDays === M42D_TRIAL.to) return pass(desc);
  const ext = await scalar(tx, `SELECT count(*) AS n FROM "SaasOfferChange" WHERE kind = 'TRIAL_DAYS' AND plan = 'INDIVIDUAL' AND id NOT LIKE 'm42d\\_%'`);
  return ext ? warn(`Individual en ${ind?.trialDays} (cambiado desde Plataforma): ${desc}`) : fail(`Individual en ${ind?.trialDays ?? "?"} (≠ ${M42D_TRIAL.to}): ${desc}`);
}

/**
 * `post.M42d.audit`: cada fila de historial de M42d con UNA auditoría `'m42d:' || id` de la acción y entidad de Plataforma y
 * `source: 'M42d'`, y ninguna auditoría m42d sin su fila. Sin filas de M42d (todo lo había decidido Plataforma) = PASS con 0.
 */
export async function m42dAuditPostCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const changes = await rows<{ id: string; t: string }>(
    tx,
    `SELECT id, 'SaasPlanPriceChange' AS t FROM "SaasPlanPriceChange" WHERE id = ANY($1::text[])
     UNION ALL SELECT id, 'SaasOfferChange' FROM "SaasOfferChange" WHERE id = ANY($1::text[]) ORDER BY 1`,
    [...M42D_CHANGE_IDS]
  );
  const audits = await rows<{ k: string; a: string; e: string; eid: string | null; src: string | null }>(
    tx,
    `SELECT "idempotencyKey" AS k, action AS a, entity AS e, "entityId" AS eid, payload->>'source' AS src
       FROM "PlatformAuditEvent" WHERE "idempotencyKey" LIKE 'm42d:%' ORDER BY 1`
  );
  const bad: string[] = [];
  for (const ch of changes) {
    const a = audits.filter((x) => x.k === m42dAuditKey(ch.id));
    const action = ch.t === "SaasPlanPriceChange" ? "platform.billing.plan_price" : "platform.offer.change";
    if (a.length !== 1) bad.push(`${ch.id}: ${a.length} auditorías`);
    else if (a[0].a !== action || a[0].e !== ch.t || a[0].eid !== ch.id || a[0].src !== "M42d") bad.push(`${ch.id}: auditoría con otra forma`);
  }
  for (const a of audits) if (!changes.some((ch) => m42dAuditKey(ch.id) === a.k)) bad.push(`${a.k}: auditoría sin su fila`);
  return bad.length ? fail(list(bad)) : pass(`${changes.length} cambios de M42d, cada uno con su auditoría de Plataforma (source M42d)`);
}

/**
 * `post.M42d.noPending` (aviso): ningún cambio programado sin aplicar de los 3 planes ni de los tipos de la oferta que tocó M42d
 * (uno pendiente pisaría lo publicado cuando rija). Hallazgo aparte (AUDIT): con `SAAS_BILLING_MODE=off` la etapa 1 de
 * `runSaasBilling` (aplicar precios programados) no corre, así que un precio pendiente quedaría sin aplicar.
 */
export async function m42dNoPendingPostCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return m42dPendingCheck(tx);
}

// ─── M42e (hotfix post-deploy del 29-nov · sesiones HF-MIG y HF-HIDE) ──────────────────────────────────────────────────
// RUNBOOK «M42e en prod». Aditiva: 4 columnas NULL sin DEFAULT (solo catálogo) y 3 CHECK; sin índice (ni único, a
// propósito: un pasaporte repetido no frena un alta; el filtro de la agenda va sobre las filas que ya trae por rango), FK,
// trigger ni policy. HF-MIG: `Patient.passport` y `PatientUserProfile.passport` (pasaporte opcional). HF-HIDE:
// `Booking.agendaHiddenAt` + `agendaHiddenByUserId` (la X «No mostrar» de un turno cancelado; juntas o ninguna, CHECK
// `Booking_agenda_hidden_check`, sin atarlo al estado). Definiciones EXACTAS = `pg_get_constraintdef` del Docker (29-nov),
// molde M40. Locks: ACCESS EXCLUSIVE breve sobre PatientUserProfile, Patient y al final Booking. `ACTIVITY_LOCK_TABLES` NO
// suma PatientUserProfile: Patient ya está y la cuenta del portal solo tiene escrituras cortas (el alta y «Mis datos»);
// sumarla movería la cola que fijan 6 suites sin ganar nada.

export const M42E_COLUMNS = [
  "PatientUserProfile.passport",
  "Patient.passport",
  "Booking.agendaHiddenAt",
  "Booking.agendaHiddenByUserId",
] as const;
/** «udt NULLABLE default» (information_schema del Docker tras `migrate deploy`). */
export const M42E_COLUMN_SHAPE: Record<(typeof M42E_COLUMNS)[number], string> = {
  "PatientUserProfile.passport": "text YES -",
  "Patient.passport": "text YES -",
  "Booking.agendaHiddenAt": "timestamp YES -",
  "Booking.agendaHiddenByUserId": "text YES -",
};
/**
 * Los 3 CHECK con su definición EXACTA. Pasaporte (los 2 primeros), regla del contrato (la usan las sesiones de UI): NULL, o 3..30 caracteres que
 * empiezan y terminan con letra o dígito ASCII y en el medio admiten también «.», «-» y espacio (mismo estilo que
 * `PatientUserProfile_documentId_check` de M27, que es 4..20).
 */
export const M42E_PASSPORT_RE = "^[0-9A-Za-z][0-9A-Za-z. -]{1,28}[0-9A-Za-z]$";
export const M42E_CHECK_DEFS = {
  PatientUserProfile_passport_check: `CHECK (((passport IS NULL) OR (passport ~ '${M42E_PASSPORT_RE}'::text)))`,
  Patient_passport_check: `CHECK (((passport IS NULL) OR (passport ~ '${M42E_PASSPORT_RE}'::text)))`,
  // HF-HIDE: cuándo y quién, juntas o ninguna. NO dice nada del estado (reactivar no limpia las columnas).
  Booking_agenda_hidden_check: `CHECK ((("agendaHiddenAt" IS NULL) = ("agendaHiddenByUserId" IS NULL)))`,
} as const;
/** Tabla de cada CHECK de M42e: el prefijo del nombre (`Patient_…`, `PatientUserProfile_…`, `Booking_…`). */
const m42eCheckTable = (n: string) => `"${n.slice(0, n.indexOf("_"))}"`;
export const M42E_CHECKS = Object.keys(M42E_CHECK_DEFS) as (keyof typeof M42E_CHECK_DEFS)[];

/**
 * `pre.M42e.absent`: ni las 4 columnas ni los 3 CHECK (por nombre, en cualquier tabla: el nombre es el contrato). Exportado
 * para que [HF-MIG6] lo corra con M42e deshecha en ROLLBACK.
 */
export async function m42eAbsentCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const cols = await existingColumns(tx, M42E_COLUMNS);
  const cons = await rows<{ n: string }>(
    tx,
    `SELECT conname AS n FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conname = ANY($1::text[]) ORDER BY 1`,
    [...M42E_CHECKS]
  );
  const found = [...cols.map((c) => `columna ${c}`), ...cons.map((c) => `CHECK ${c.n}`)];
  const total = M42E_COLUMNS.length + M42E_CHECKS.length;
  return found.length === 0
    ? pass(`ninguno de los ${total} objetos existe todavía`)
    : fail(`ya existen (alguien los creó a mano o la migración quedó a medias): ${list(found)}`);
}
/**
 * `post.M42e.columns`: las 4 columnas NULL y sin DEFAULT con su tipo (molde `post.M42b.column`), y ninguna FK, único ni
 * índice sobre ellas (columna simple por `indkey`; expresión o WHERE por `pg_depend`, como `post.M40.columns` tras
 * W0-REV-1). HF-HIDE: el recorrido es por par tabla.columna (antes, `passport` en las dos tablas de pasaporte).
 */
export async function m42eColumnsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const r = await rows<{ n: string; t: string; nullable: string; d: string | null }>(
    tx,
    `SELECT table_name || '.' || column_name AS n, udt_name AS t, is_nullable AS nullable, column_default AS d
       FROM information_schema.columns WHERE table_schema = 'public' AND (table_name || '.' || column_name) = ANY($1::text[])`,
    [...M42E_COLUMNS]
  );
  const shape = (x: (typeof r)[number] | undefined) => (x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe");
  const bad = M42E_COLUMNS.map((col) => [col, shape(r.find((y) => y.n === col))] as const)
    .filter(([col, got]) => got !== M42E_COLUMN_SHAPE[col])
    .map(([col, got]) => `${col}: ${got} (≠ ${M42E_COLUMN_SHAPE[col]})`);
  if (bad.length) return fail(list(bad));
  const deps = await rows<{ n: string }>(
    tx,
    `WITH atts AS (
       SELECT a.attrelid, a.attnum FROM unnest($1::text[]) AS x
         JOIN pg_attribute a ON a.attrelid = to_regclass('public.' || quote_ident(split_part(x, '.', 1)))
                            AND a.attname = split_part(x, '.', 2) AND NOT a.attisdropped
     )
     SELECT c.conname AS n FROM pg_constraint c JOIN atts ON atts.attrelid = c.conrelid AND atts.attnum = ANY(c.conkey)
      WHERE c.contype IN ('f', 'u', 'p')
     UNION
     SELECT i.relname FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN atts ON atts.attrelid = x.indrelid
      WHERE atts.attnum = ANY(x.indkey)
         OR EXISTS (SELECT 1 FROM pg_depend d
                     WHERE d.classid = 'pg_class'::regclass AND d.objid = x.indexrelid
                       AND d.refclassid = 'pg_class'::regclass AND d.refobjid = x.indrelid AND d.refobjsubid = atts.attnum)
      ORDER BY 1`,
    [...M42E_COLUMNS]
  );
  if (deps.length) return fail(`FK, únicos o índices sobre las columnas de M42e (no crea ninguno): ${list(deps.map((x) => x.n))}`);
  return pass(`${M42E_COLUMNS.length} columnas NULL, sin DEFAULT (solo catálogo) · sin FK, único ni índice`);
}
/** `post.M42e.checks`: los 2 CHECK convalidados, en su tabla y con su definición exacta (molde `post.M40.checks`). */
export async function m42eChecksCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  return allOf(
    () => constraintsByName(tx, M42E_CHECKS, "c"),
    async () => {
      const r = await rows<{ n: string; def: string; t: string }>(
        tx,
        `SELECT conname AS n, pg_get_constraintdef(oid) AS def, conrelid::regclass::text AS t FROM pg_constraint
          WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`,
        [...M42E_CHECKS]
      );
      const bad = M42E_CHECKS.filter((n) => {
        const x = r.find((y) => y.n === n);
        return !x || x.def !== M42E_CHECK_DEFS[n] || x.t !== m42eCheckTable(n);
      });
      return bad.length === 0 ? pass("definiciones = las del SQL de M42e") : fail(`definición o tabla distinta a la del repo (¿creado a mano?): ${list(bad)}`);
    }
  );
}

/**
 * `post.M30.columns` (lista ACUMULADA): las 8 columnas de Patient y las de las 2 tablas de M30; con M40 aplicada,
 * `PatientImportRow` con 22 (`m30TableColumnShape`). Exportado para que [CF6D-MIG5] lo haga caer en ROLLBACK y muestre que
 * sin la acumulación el `--post` daría FAIL después de M40.
 */
export async function m30ColumnsCheck(tx: Tx, m40Applied: boolean): Promise<Pick<CheckRow, "status" | "detail">> {
  const r = await rows<{ n: string; t: string; nullable: string; d: string | null; prec: number | null }>(
    tx,
    `SELECT table_name || '.' || column_name AS n, udt_name AS t, is_nullable AS nullable, column_default AS d,
            datetime_precision::int AS prec
       FROM information_schema.columns
      WHERE table_schema = 'public' AND ((table_name || '.' || column_name) = ANY($1::text[]) OR table_name = ANY($2::text[]))`,
    [...M30_COLUMNS],
    [...M30_TABLES]
  );
  const bad: string[] = [];
  const shape = (x: (typeof r)[number] | undefined) => (x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe");
  for (const col of M30_COLUMNS) {
    const got = shape(r.find((y) => y.n === col));
    if (got !== M30_COLUMN_SHAPE[col]) bad.push(`${col}: ${got} (≠ ${M30_COLUMN_SHAPE[col]})`);
  }
  const tables = m30TableColumnShape(m40Applied);
  for (const t of M30_TABLES) {
    const want = tables[t];
    const got = r.filter((y) => y.n.startsWith(`${t}.`));
    for (const [col, w] of Object.entries(want)) {
      const x = got.find((y) => y.n === `${t}.${col}`);
      if (shape(x) !== w) bad.push(`${t}.${col}: ${shape(x)} (≠ ${w})`);
      if (x?.t === "timestamp" && x.prec !== 3) bad.push(`${t}.${col}: precisión ${x.prec} (≠ 3)`);
    }
    if (got.length !== Object.keys(want).length) bad.push(`${t}: ${got.length} columnas (≠ ${Object.keys(want).length})`);
  }
  if (bad.length > 0) return fail(list(bad));
  // Informativo: los 3 DEFAULT constantes quedaron en el catálogo (atthasmissing) y Patient no se reescribió; una
  // reescritura posterior (VACUUM FULL, otro ALTER) lo pone en false sin que sea un error.
  const m = await rows<{ n: unknown }>(
    tx,
    `SELECT count(*) AS n FROM pg_attribute WHERE attrelid = to_regclass('public."Patient"') AND atthasmissing
        AND attname IN ('otherPhones', 'otherEmails', 'autoAssignOnFirstBooking')`
  );
  return pass(`tipos, nulabilidad y DEFAULT como el SQL de M30; DEFAULT solo de catálogo: ${num(m[0]?.n) === 3 ? "sí" : "no (Patient se reescribió después)"}`);
}
/**
 * `post.M30.checks` (lista ACUMULADA): los 12 CHECK de M30 por nombre y definición, y las 2 tablas sin CHECK de más; con M40
 * aplicada, PatientImportRow suma `PatientImportRow_note_check` (+1). Exportado para [CF6D-MIG5].
 */
export async function m30ChecksCheck(tx: Tx, m40Applied: boolean): Promise<Pick<CheckRow, "status" | "detail">> {
  return allOf(
    () => constraintsByName(tx, M30_CHECKS, "c"),
    async () => {
      const r = await rows<{ n: string; def: string }>(
        tx,
        `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
          WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`,
        [...M30_CHECKS]
      );
      const bad = M30_CHECKS.filter((n) => r.find((x) => x.n === n)?.def !== M30_CHECK_DEFS[n]);
      return bad.length === 0 ? pass("definiciones = las del SQL de M30") : fail(`definición distinta a la del repo (¿creado a mano?): ${list(bad)}`);
    },
    async () => {
      // Ninguno de más en las 2 tablas nuevas (uno creado a mano con otro nombre no lo vería el chequeo por nombre).
      const want = M30_CHECKS.filter((n) => n.startsWith("PatientImport")).length + (m40Applied ? 1 : 0);
      const v = await checkCount(tx, M30_TABLES, want);
      return v.status === "PASS" ? pass(`las 2 tablas con sus ${want} CHECK y ninguno de más${m40Applied ? " (+1 de M40)" : ""}`) : v;
    }
  );
}

/**
 * `pre.LEG.portalTerms` (P0C-6, LEG; corre siempre, no depende de M39): toda cuenta del portal que aceptó los legales lo hizo
 * con la versión vigente del repo (`LEGAL_VERSION`). Es lo que hace INERTE al gate por versión del portal de LEG-GATE el día
 * del deploy: una cuenta con otra versión (o sin versión) caería en la pantalla de «volver a aceptar» apenas se deploye.
 * Solo conteos y las versiones distintas (no son PHI). Exportado para [CF6-MIG39-6].
 */
export async function legPortalTermsCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const r = await rows<{ v: string | null; n: unknown }>(
    tx,
    `SELECT "termsVersion" AS v, count(*) AS n FROM "PatientUserProfile"
      WHERE "termsAcceptedAt" IS NOT NULL AND "termsVersion" IS DISTINCT FROM $1 GROUP BY 1 ORDER BY 1 NULLS FIRST`,
    LEGAL_VERSION
  );
  const total = await scalar(tx, `SELECT count(*) AS n FROM "PatientUserProfile" WHERE "termsAcceptedAt" IS NOT NULL`);
  if (r.length === 0) return pass(`${total} cuentas del portal con los legales aceptados, todas con la versión vigente (${LEGAL_VERSION})`);
  const off = r.reduce((a, x) => a + num(x.n), 0);
  return fail(
    `${off} de ${total} cuentas del portal aceptaron otra versión (${list(r.map((x) => `${x.v ?? "sin versión"}: ${num(x.n)}`))}; vigente ` +
      `${LEGAL_VERSION}): con el gate por versión del portal volverían a la pantalla de aceptación al deployar. Frená y revisá`
  );
}

/** Versiones de los legales que mira `pre.LEG.notice` (por defecto, las del repo; el test las cambia para simular el bump). */
export type LegNoticeOpts = {
  version: string;
  history: readonly { version: string; noticeCompletedOn: string | null }[];
  next: { version: string; status: "draft" | "announced" } | null;
};

/**
 * `pre.LEG.notice` (P0C-6, LEG; handoff LEG-K → INT-W1; corre siempre): la tercera capa de L5 contra el bump prematuro de
 * los legales (las otras dos: la acción del aviso no arranca con menos de 15 días, LEG-NOTICE, y `[CF6-LEG-K1..3]`).
 *  - Con la versión INICIAL del repo (`LEGAL_HISTORY[0]`) no hay aviso que exigir: PASS (si `LEGAL_NEXT` está
 *    `announced`, el detalle informa cómo va su aviso).
 *  - Con otra (push B, C-LEG7): en prod tiene que existir `platform.legal.notice.completed` con `payload.version` = esa
 *    versión, completado al menos `LEGAL_NOTICE_MIN_DAYS` días antes de la vigencia, y hoy (AR) ≥ la fecha de la versión.
 *    Si no, el deploy le pediría la aceptación a todos sin el aviso de 15 días: FAIL. Si la fecha de `LEGAL_HISTORY` no
 *    coincide con la de prod: WARN (corregir la fila; `[CF6-LEG-K3]` la usa).
 * Solo fechas y conteos (sin PHI). Las fechas en AR las calcula la base (`createdAt` es UTC sin zona): nada de reloj del
 * host. Exportado con `opts` para simular el bump en el test.
 */
export async function legNoticeCheck(
  tx: Tx,
  opts: LegNoticeOpts = { version: LEGAL_VERSION, history: LEGAL_HISTORY, next: LEGAL_NEXT }
): Promise<Pick<CheckRow, "status" | "detail">> {
  const notice = async (v: string) => {
    const [r] = await rows<{ on: string | null; ready: string | null; today: string; n: unknown }>(
      tx,
      `SELECT to_char(min(("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Argentina/Buenos_Aires')::date, 'YYYY-MM-DD') AS "on",
              to_char(min(("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Argentina/Buenos_Aires')::date + $2::int, 'YYYY-MM-DD') AS ready,
              to_char((now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date, 'YYYY-MM-DD') AS today,
              count(*) AS n
         FROM "PlatformAuditEvent"
        WHERE action = 'platform.legal.notice.completed' AND payload->>'version' = $1`,
      v,
      LEGAL_NOTICE_MIN_DAYS
    );
    return { on: r?.on ?? null, ready: r?.ready ?? null, today: r?.today ?? "", n: num(r?.n) };
  };
  const { version, history, next } = opts;
  if (version === history[0]?.version) {
    const base = `versión inicial: no hay aviso que exigir (${version})`;
    if (next?.status !== "announced") return pass(base);
    const nx = await notice(next.version);
    return pass(`${base} · ${next.version} anunciada: aviso ${nx.n > 0 ? `completo el ${nx.on}, vigencia posible desde el ${nx.ready}` : "sin completar"}`);
  }
  const row = history.find((h) => h.version === version);
  if (!row) return fail(`la versión del repo (${version}) no está en LEGAL_HISTORY: no se sube la versión sin su fila`);
  const nt = await notice(version);
  if (nt.n === 0 || nt.on === null || nt.ready === null) {
    return fail(
      `no hay platform.legal.notice.completed de ${version} en prod: mandá el aviso desde Plataforma › Legales y hacé el push ` +
        `de vigencia ${LEGAL_NOTICE_MIN_DAYS} días después de completarlo. Frená`
    );
  }
  if (nt.ready > version) {
    return fail(`el aviso de ${version} se completó el ${nt.on}: la vigencia tiene que ser el ${nt.ready} o después. Frená`);
  }
  if (nt.today < version) return fail(`hoy (AR) es ${nt.today} y ${version} todavía no está vigente: el push B va desde esa fecha. Frená`);
  if (row.noticeCompletedOn !== nt.on) {
    return warn(`${version}: aviso completo el ${nt.on} en prod, pero LEGAL_HISTORY dice ${row.noticeCompletedOn ?? "null"}: corregí la fila`);
  }
  return pass(`${version}: aviso completo el ${nt.on} (≥ ${LEGAL_NOTICE_MIN_DAYS} días antes de la vigencia) y hoy (AR) ${nt.today} ≥ ${version}`);
}

/**
 * Los choques de cada único nuevo de M35 sobre los datos (§B.2): grupos con más de una fila VIVA por clave. Antes de M34
 * no existe `archivedAt` en Insurer / ScheduleException (en Patient sí, de siempre): `archivedColumn` = false cuenta todas
 * las filas (lo que miraba el total; tiene que dar 0 porque el total lo impedía). Un choque > 0 hace caer el CREATE UNIQUE
 * INDEX de M35 (23505, P3018): se resuelve ANTES del deploy (unificar / renombrar). Exportado para [ARC-MIG14].
 */
const m35CollisionSql = (archivedColumn: boolean) => {
  const live = archivedColumn ? ` AND "archivedAt" IS NULL` : "";
  return [
    {
      key: "Patient (tenantId, documentId)",
      sql: `SELECT count(*) AS n FROM (SELECT 1 FROM "Patient" WHERE "documentId" IS NOT NULL${live} GROUP BY "tenantId", "documentId" HAVING count(*) > 1) x`,
    },
    {
      key: "Insurer (tenantId, name)",
      sql: `SELECT count(*) AS n FROM (SELECT 1 FROM "Insurer" WHERE true${live} GROUP BY "tenantId", "name" HAVING count(*) > 1) x`,
    },
    {
      key: "ScheduleException (practitionerId, date)",
      sql: `SELECT count(*) AS n FROM (SELECT 1 FROM "ScheduleException" WHERE "practitionerId" IS NOT NULL${live} GROUP BY "practitionerId", "date" HAVING count(*) > 1) x`,
    },
    {
      key: "ScheduleException (tenantId, date) de consultorio",
      sql: `SELECT count(*) AS n FROM (SELECT 1 FROM "ScheduleException" WHERE "practitionerId" IS NULL${live} GROUP BY "tenantId", "date" HAVING count(*) > 1) x`,
    },
  ];
};
export async function m35CollisionsCheck(tx: Tx, o: { archivedColumn: boolean }): Promise<Pick<CheckRow, "status" | "detail">> {
  const bad: string[] = [];
  for (const q of m35CollisionSql(o.archivedColumn)) {
    const n = await scalar(tx, q.sql);
    if (n > 0) bad.push(`${q.key}: ${n}`);
  }
  return bad.length === 0
    ? pass("0 choques en los 4 únicos nuevos")
    : fail(`grupos repetidos entre los vivos (el CREATE UNIQUE INDEX de M35 daría 23505): ${list(bad)} → unificalos / renombralos antes`);
}

/** Objetos de cada migración ya aplicada: el `--pre` los exige presentes (mismo inventario que el `--post`). */
const APPLIED_OBJECTS: Record<AppliedKey, PresentObjects> = {
  M12: { columns: M12_COLUMNS, types: ["BookingCapMode", "BookingPaymentMethod"] },
  M14: { tables: M14_TABLES, types: M14_TYPES, columns: M14_COLUMNS, procs: ["patient_document_guard"] },
  M18: { tables: M18_TABLES, types: M18_TYPES, columns: ["Booking.onlineDepositCents"], procs: ["online_charge_guard", "online_charge_sync_booking"] },
  M17: { tables: ["ReceptionDisplay"], types: M17_TYPES },
  M15: { tables: M15_TABLES, types: M15_TYPES, columns: M15_COLUMNS },
  M16: { tables: ["SaasAdjustment"], types: M16_TYPES, columns: M16_COLUMNS, procs: ["saas_adjustment_guard"] },
  M19: { tables: ["SupportTicketNote"], types: M19_TYPES, columns: M19_COLUMNS },
  M20: { columns: M20_COLUMNS },
  M21: { tables: M21_TABLES, columns: M21_COLUMNS, procs: ["practitioner_revenue_share_guard"] },
  M22: { columns: M22_COLUMNS },
  M23: { columns: M23_COLUMNS, procs: M23_PROCS },
  M24: { columns: M24_COLUMNS },
  // Bloque C (push del 16-nov): el mismo inventario que su `post.<key>.objects` (M35 y M33b suman índices, que el post
  // mira con su definición exacta en `post.M35.uniques` / `post.M33b.objects`).
  M25: { columns: M25_COLUMNS },
  M26: { columns: M26_COLUMNS },
  M27: { tables: M27_TABLES, columns: M27_COLUMNS, procs: M27_PROCS },
  M28: { tables: [M28_TABLE], columns: M28_COLUMNS, procs: M28_PROCS },
  M30: { tables: M30_TABLES, columns: M30_COLUMNS, procs: M30_PROCS },
  M31: { tables: [M31_TABLE], columns: M31_COLUMNS },
  M32: { tables: M32_TABLES, columns: M32_COLUMNS, procs: M32_PROCS },
  M33: { tables: M33_TABLES, columns: M33_COLUMNS, procs: M33_PROCS },
  M34: { columns: M34_COLUMNS },
  M35: { indexes: M35_UNIQUES },
  M33b: { procs: M33B_PROCS, indexes: M33B_INDEXES },
};

/**
 * `pre.<key>.present`: los objetos de una migración ya aplicada existen. Exportado para que [CF6-P0-PRE2] lo corra con un
 * objeto borrado en ROLLBACK (que pueda dar FAIL, no solo PASS).
 */
export async function appliedObjectsCheck(tx: Tx, key: AppliedKey): Promise<Pick<CheckRow, "status" | "detail">> {
  return present(tx, APPLIED_OBJECTS[key]);
}

const M16_CHECKS_EXISTING = [
  "SaasSubscription_cancel_check", "SaasSubscription_pendingPlan_check", "SaasSubscription_mpPending_check",
  "SaasCharge_breakdown_check", "SaasCharge_checkout_check", "SaasPayment_mpPayload_check", "SaasPayment_source_mp_check",
] as const;
const M16_PARTIAL = ["SaasSubscription_pendingPlan_idx", "SaasSubscription_cancel_idx", "SaasAdjustment_pending_idx"] as const;

/** Tablas nuevas de la tanda: las que el rol de la app tiene que poder leer (DEFAULT PRIVILEGES) y anon nunca. */
const NEW_TABLES = [
  ...M14_TABLES, ...M18_TABLES, "ReceptionDisplay", ...M15_TABLES, "SaasAdjustment", ...M21_TABLES, ...M27_TABLES, M28_TABLE,
  ...M30_TABLES, M31_TABLE, ...M32_TABLES, ...M33_TABLES, ...M38_TABLES, M39_TABLE, ...M41_TABLES, ...M42_TABLES,
] as const;

/** Buckets privados que el código usa (EXTERNAL-CONFIG §0.11 y PL-2b). Límites solo donde el RUNBOOK los fija. */
const BUCKETS: readonly { id: string; limit?: number; mimes?: readonly string[] }[] = [
  { id: "patient-documents", limit: 10 * 1024 * 1024, mimes: ["application/pdf"] },
  { id: "practice-assets", limit: 1024 * 1024, mimes: ["image/jpeg", "image/png"] },
  { id: "patient-files", limit: 25 * 1024 * 1024 },
  { id: "billing-receipts" },
  // F1 (M31): fotos propias y media del catálogo. Hasta el push del 16-nov lo miraba `pre.M31.storage` (podado en CF6a Paso
  // 0); sin `limit` ni `mimes` a propósito (P0-DOC2-H1: Martin decide si se amplía), solo que exista y sea privado.
  { id: "exercise-media" },
];

// ─── estado de migraciones ──────────────────────────────────────────────────

type MigRow = { migration_name: string; finished_at: Date | null; rolled_back_at: Date | null; checksum: string };

/** Carpetas de `prisma/migrations` con `migration.sql` (lo que `migrate deploy` conoce), en orden. */
export function repoMigrations(dir: string): string[] {
  if (!existsSync(dir)) throw new Error(`no existe ${dir}`);
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(path.join(dir, d.name, "migration.sql")))
    .map((d) => d.name)
    .sort();
}

export function fileSha256(dir: string, name: string): string {
  return createHash("sha256").update(readFileSync(path.join(dir, name, "migration.sql"))).digest("hex");
}

/** Mayor de `pg_dump --version` («pg_dump (PostgreSQL) 17.2 (Homebrew)» → 17). */
export function parsePgDumpMajor(v: string | null): number | null {
  const m = v ? /pg_dump \(PostgreSQL\) (\d+)/.exec(v) : null;
  return m ? Number(m[1]) : null;
}

type MigState = {
  repo: string[];
  db: MigRow[];
  applied: Set<string>;
  failed: MigRow[];
  rolledBack: MigRow[];
  pending: string[];
  unknownInDb: string[];
};

async function loadMigState(tx: Tx, dir: string): Promise<MigState> {
  const repo = repoMigrations(dir);
  const exists = (await scalar(tx, `SELECT count(*) AS n FROM pg_class WHERE oid = to_regclass('public._prisma_migrations')`)) > 0;
  const db = exists
    ? await rows<MigRow>(tx, `SELECT migration_name, finished_at, rolled_back_at, checksum FROM _prisma_migrations ORDER BY started_at`)
    : [];
  const applied = new Set(db.filter((r) => r.finished_at && !r.rolled_back_at).map((r) => r.migration_name));
  const failed = db.filter((r) => !r.finished_at && !r.rolled_back_at);
  const rolledBack = db.filter((r) => r.rolled_back_at && !applied.has(r.migration_name));
  const pending = repo.filter((n) => !applied.has(n));
  const repoSet = new Set(repo);
  const unknownInDb = [...applied].filter((n) => !repoSet.has(n)).sort();
  return { repo, db, applied, failed, rolledBack, pending, unknownInDb };
}

// ─── chequeos comunes ───────────────────────────────────────────────────────

async function commonChecks(c: Collector, tx: Tx, o: PrecheckOptions, phase: string): Promise<void> {
  await c.check(`${phase}.role.bypassrls`, "base", "Rol de la conexión y BYPASSRLS", async () => {
    const r = await rows<{ u: string; b: boolean; s: boolean }>(
      tx,
      `SELECT current_user AS u, r.rolbypassrls AS b, r.rolsuper AS s FROM pg_roles r WHERE r.rolname = current_user`
    );
    const x = r[0];
    if (!x) return fail("no se pudo leer el rol actual");
    // Sin BYPASSRLS las tablas con FORCE RLS se ven vacías: los conteos de abajo darían 0 «buenos» que no son ciertos.
    return x.b || x.s
      ? pass(`rol ${x.u}: ${x.s ? "superusuario" : "BYPASSRLS"} (conteos reales)`)
      : fail(`rol ${x.u} sin BYPASSRLS: usá la conexión owner (DIRECT_URL); con RLS los conteos dan 0 falsos`);
  });
  await c.check(`${phase}.server.version`, "base", "Versión del server (≥ 13)", async () => {
    const n = await scalar(tx, `SELECT current_setting('server_version_num')::int AS n`);
    const major = Math.floor(n / 10000);
    return n >= 130000 ? pass(`PostgreSQL ${major} (${n})`) : fail(`PostgreSQL ${major}: M14 exige ≥ 13`);
  });
  await c.check("dataapi.anon", "base", "Data API: anon/authenticated sin privilegios sobre public", async () => {
    const roles = (await rows<{ r: string }>(tx, `SELECT rolname AS r FROM pg_roles WHERE rolname IN ('anon','authenticated') ORDER BY 1`)).map(
      (x) => x.r
    );
    if (roles.length === 0) return skip("no existen los roles anon/authenticated (no es Supabase)");
    // AUDIT `data-api-anon-sin-rls`: con la Data API exponiendo `public`, la anon key leía y escribía las tablas
    // sin RLS. M2 revocó los grants; esto confirma que ninguno volvió (un GRANT a mano, un DEFAULT PRIVILEGES).
    const r = await rows<{ x: string }>(
      tx,
      `SELECT r.rolname || ':' || c.relname AS x FROM pg_roles r CROSS JOIN pg_class c
        WHERE r.rolname = ANY($1::text[]) AND c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p','v','m','f')
          AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        ORDER BY 1`,
      roles
    );
    return r.length === 0
      ? pass(`${roles.join(" y ")} sin privilegios sobre ninguna tabla de public`)
      : fail(`${r.length} privilegios de la Data API sobre public (revocalos / sacá public de la Data API): ${list(r.map((x) => x.x), 10)}`);
  });
}

// ─── --pre ──────────────────────────────────────────────────────────────────

/**
 * Tablas de `pre.activity.locks` (C-P0-2 de CF6a): las que tocan M36 (Booking, PatientFile, Patient), M37 (Exercise) y M38
 * (enmienda P0-4: ACCESS EXCLUSIVE sobre TreatmentProgram, BookingFee y OnlineChargeAllocation; SHARE ROW EXCLUSIVE breve
 * sobre Practitioner y Tenant por las FK de las tablas nuevas) y M39 (P0C-3: SHARE ROW EXCLUSIVE breve sobre SupportThread por la
 * FK de PatientErasureRequest; un ticket abierto en /plataforma/mensajes o un lead de /contacto en vuelo es la causa típica) y
 * M40 (ACCESS EXCLUSIVE breve sobre PatientImportRow y Patient; una importación en curso es la causa típica, `pre.M40.activity`).
 * PatientImportRow va JUSTO DESPUÉS de Patient (las dos de M40 juntas), no al final: las regex de `cf6-sup-mig` y `cf6-psm-mig`
 * fijan la cola «…, Tenant, SupportThread)».
 */
// GA corrida 6 (C6-MIG): M41 toma SHARE ROW EXCLUSIVE sobre SaasPlanConfig (FK de SaasOfferChange); M42, SHARE ROW EXCLUSIVE
// sobre Tenant (ya está) y ACCESS EXCLUSIVE breve sobre Location, SupportThread (ya está) y Practitioner (ya está); M42b,
// ACCESS EXCLUSIVE breve sobre UserProfile (se lee en cada request con sesión). Van AL FINAL: la cola de CF6 no cambia.
// GA WA2 (WA2-MIG): M42c, ACCESS EXCLUSIVE breve sobre WhatsAppAccount y WhatsAppMessage (el cron de la cola y el webhook las
// tocan si WhatsApp está prendido); SupportThread, Tenant y Practitioner ya están. Al final, detrás de UserProfile.
const ACTIVITY_LOCK_TABLES = [
  "Booking", "PatientFile", "Patient", "PatientImportRow", "Exercise", ...M38_LOCK_TABLES, "SupportThread",
  "Location", "SaasPlanConfig", "UserProfile", "WhatsAppAccount", "WhatsAppMessage",
] as const;

async function preChecks(c: Collector, tx: Tx, o: PrecheckOptions, ms: MigState): Promise<void> {
  await c.check("pre.migrations.failed", "base", "_prisma_migrations: ninguna fallida", async () => {
    if (ms.failed.length > 0) {
      return fail(`fallidas sin resolver (P3009, el deploy no avanza): ${list(ms.failed.map((r) => r.migration_name))}`);
    }
    // Una rolled back que después se re-aplicó es historia (RUNBOOK §2.4, P3009 por lock_timeout): solo se avisa.
    return ms.rolledBack.length > 0
      ? warn(`rolled back sin re-aplicar: ${list(ms.rolledBack.map((r) => r.migration_name))}`)
      : pass(`${ms.applied.size} aplicadas, ninguna fallida ni rolled back`);
  });

  const expected = new Set<string>(PENDING_MIGRATIONS.map((m) => m.name));
  // Sin pendientes desde el push del 16-nov: cualquier pendiente que no esté en PENDING_MIGRATIONS (hoy, cualquiera) frena.
  const pendingTitle = PENDING_MIGRATIONS.length
    ? `Pendientes ⊆ ${PENDING_MIGRATIONS.map((m) => m.key).join(", ")} (M12..M33b ya aplicadas)`
    : "Pendientes: ninguna (M12..M33b ya aplicadas; la base tiene que estar al día)";
  await c.check("pre.migrations.pending", "base", pendingTitle, async () => {
    const unexpected = ms.pending.filter((n) => !expected.has(n));
    if (unexpected.length > 0) {
      return fail(`pendientes que NO son de esta salida (revisar antes de deployar): ${list(unexpected)}`);
    }
    if (ms.unknownInDb.length > 0) {
      return warn(`${ms.pending.length} pendientes; la base tiene aplicadas migraciones que el repo no conoce: ${list(ms.unknownInDb)}`);
    }
    const keys = PENDING_MIGRATIONS.filter((m) => ms.pending.includes(m.name)).map((m) => m.key);
    return pass(`${ms.pending.length} pendientes${keys.length ? `: ${keys.join(" → ")}` : " (la base ya está al día)"}`);
  });

  await c.check("pre.repo.checksums", "base", `Repo: migration.sql de M12..${TRACKED_MIGRATIONS[TRACKED_MIGRATIONS.length - 1].key} = el sha256 verificado en local`, async () => {
    const bad = TRACKED_MIGRATIONS.filter((m) => fileSha256(o.migrationsDir, m.name) !== m.sha256).map((m) => m.key);
    return bad.length === 0
      ? pass(`los ${TRACKED_MIGRATIONS.length} sha256 coinciden con el RUNBOOK y los handoffs`)
      : fail(`migration.sql cambiado: ${bad.join(", ")}`);
  });

  // Ya aplicadas (M12..M33b): el reset de prod (M12..M19), el push de CF2 (M20, M21), el de CF3 (M22..M24) y el push único
  // del Bloque C (M25..M35 y M33b, 16-nov). Pendiente o con otro checksum = prod no es lo que creemos.
  for (const m of APPLIED_MIGRATIONS) {
    const row = ms.db.find((r) => r.migration_name === m.name && r.finished_at && !r.rolled_back_at);
    c.add(
      `pre.state.${m.key}`,
      m.key,
      `${m.key} ${m.name}`,
      !row
        ? fail("pendiente: tenía que estar aplicada (reset del 29/30-oct o push del 02-nov, del 05-nov o del 16-nov); frená y revisá _prisma_migrations")
        : row.checksum !== m.sha256
          ? fail(`ya aplicada pero con otro checksum (${row.checksum.slice(0, 12)}… ≠ ${m.sha256.slice(0, 12)}…): el SQL de prod no es el del repo`)
          : pass(`ya aplicada (${row.finished_at ? new Date(row.finished_at).toISOString().slice(0, 16) + "Z" : "?"}) con el checksum verificado`)
    );
    await c.check(`pre.${m.key}.present`, m.key, `${m.key}: sus objetos existen`, () => appliedObjectsCheck(tx, m.key));
  }

  // Pendientes (CF6: M36, M37, M38 y M39; CF6d: M40): la que ya está aplicada no tiene nada que aplicar y sus prechecks se saltean.
  for (const m of PENDING_MIGRATIONS) {
    const row = ms.db.find((r) => r.migration_name === m.name && r.finished_at && !r.rolled_back_at);
    c.add(
      `pre.state.${m.key}`,
      m.key,
      `${m.key} ${m.name}`,
      ms.pending.includes(m.name)
        ? pass("pendiente: la aplica este deploy")
        : warn(`ya aplicada (${row?.finished_at ? new Date(row.finished_at).toISOString().slice(0, 16) + "Z" : "?"}): no hay nada que aplicar; sus prechecks se saltean`)
    );
  }
  const run = (key: PendingKey) => o.evaluateApplied === true || ms.pending.includes(migrationName(key));
  const gate = async (id: string, key: PendingKey, title: string, fn: () => Promise<Verdict>) => {
    if (!run(key)) c.add(id, key, title, skip(`${key} ya aplicada`));
    else await c.check(id, key, title, fn);
  };
  /**
   * La última aplicada tiene que ser la anterior a la primera pendiente que va en este deploy (`LAST_APPLIED_BEFORE_PENDING`
   * si es la primera de `PENDING_MIGRATIONS`). Era el `pre.M2x/M3x.lastMigration` de cada pendiente.
   */
  const lastMigrationGate = (key: PendingKey) => async (): Promise<Verdict> => {
    const own = PENDING_MIGRATIONS.findIndex((m) => m.key === key);
    const first = PENDING_MIGRATIONS.findIndex((m) => ms.pending.includes(m.name));
    const at = first === -1 || first > own ? own : first;
    const want = at === 0 ? LAST_APPLIED_BEFORE_PENDING : PENDING_MIGRATIONS[at - 1].name;
    const last = await rows<{ n: string }>(
      tx,
      `SELECT migration_name AS n FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
        ORDER BY finished_at DESC LIMIT 1`
    );
    const got = last[0]?.n ?? "ninguna";
    const together = PENDING_MIGRATIONS.slice(at, own + 1).map((m) => m.key);
    return got === want
      ? pass(`última = ${got}${together.length > 1 ? ` (${together.join(" → ")} van juntas, en ese orden)` : ""}`)
      : fail(`última = ${got} (≠ ${want}): prod no está donde el runbook supone`);
  };
  // M36 (CF6a W0a, GD-MIG; RUNBOOK «M36 en prod»): 1 función y 2 triggers nuevos. FAIL frena el deploy; `undoneOpen` es
  // informativo (WARN). Con M36 ya aplicada (el Docker, o prod después del push) se saltean con «M36 ya aplicada».
  await gate("pre.M36.absent", "M36", "M36: booking_reject_import_undone_reopen() y los triggers PatientFile_no_hard_delete / Booking_reject_import_undone_reopen no existen", () =>
    m36AbsentCheck(tx)
  );
  await gate("pre.M36.lastMigration", "M36", "M36: la última aplicada es M33b (o la anterior de las que van juntas)", lastMigrationGate("M36"));
  await gate("pre.M36.targets", "M36", "M36: pp_no_hard_delete() (M27) y booking_reject_import_undone() (M33b) con su md5; existe Patient.archivedReason", () =>
    m36TargetsCheck(tx)
  );
  await gate("pre.M36.bookingTriggers", "M36", "M36: Booking tiene exactamente los 3 triggers de M33b (M36 suma el cuarto)", () =>
    m36BookingTriggersBeforeCheck(tx)
  );
  await gate("pre.M36.patientFileTriggers", "M36", "M36: PatientFile tiene exactamente PatientFile_author_guard (M36 suma el de borrado)", () =>
    m36PatientFileTriggersBeforeCheck(tx)
  );
  await gate("pre.M36.undoneOpen", "M36", "M36 (informativo): turnos abiertos de fichas «Import deshecho» (se espera 0)", () =>
    m36UndoneOpenCheck(tx)
  );
  // M37 (CF6a W0b, EJP-MIG; RUNBOOK «M37 en prod»): `Exercise.audience` + CHECK. FAIL frena el deploy; `authors` es
  // informativo para el mensaje a TMP (solo conteos, nunca FAIL). `lastMigration` espera M36, o M33b si van juntas.
  await gate("pre.M37.absent", "M37", "M37: la columna Exercise.audience y el CHECK Exercise_audience_check no existen", () => m37AbsentCheck(tx));
  await gate("pre.M37.lastMigration", "M37", "M37: la última aplicada es M36 (o M33b si M36 → M37 van juntas)", lastMigrationGate("M37"));
  await gate("pre.M37.targets", "M37", "M37: Exercise.tenantId y createdById son text; exercise_read / exercise_write exactas, ENABLE + FORCE; Exercise sin triggers", () =>
    m37TargetsCheck(tx)
  );
  await gate("pre.M37.authors", "M37", "M37 (informativo, sin PHI): ejercicios propios, sin autor, con autor sin membresía viva o de un rol que no crea", () =>
    m37AuthorsCheck(tx)
  );
  // M38 (CF6b W0, PSM-MIG; RUNBOOK «M38 en prod»): seña y multa del plan. FAIL frena el deploy; `activity` es WARN (pagos
  // del plan en vuelo: candidato a 40P01) y `planBookingDeposits` es informativo para el mensaje a TMP (solo conteos).
  // `lastMigration` espera M37, o M33b en el push único (M36 → M38 juntas; enmienda P0-1). `md5` mira los md5 de ANTES
  // (M38_REPLACED_MD5, enmienda P0-2): EXPECTED_MD5 ya tiene los de después.
  await gate("pre.M38.absent", "M38", "M38: no existen PlanPolicyRule, PlanDeposit, las 3 columnas, las 2 funciones nuevas, los 2 CHECK de fuente ni los 3 parciales sobre tablas existentes", () =>
    m38AbsentCheck(tx)
  );
  await gate("pre.M38.lastMigration", "M38", "M38: la última aplicada es M37 (o M33b si M36 → M38 van juntas)", lastMigrationGate("M38"));
  await gate("pre.M38.md5", "M38", "M38: booking_fee_guard, booking_online_deposit_total y online_charge_allocation_guard con el md5 de M28/M33 (las que se reemplazan)", () =>
    m38ReplacedMd5Check(tx)
  );
  await gate("pre.M38.notNull", "M38", "M38: BookingFee.ruleId y OnlineChargeAllocation.chargeId son NOT NULL (el estado que M38 relaja)", () => m38NotNullCheck(tx));
  await gate("pre.M38.depositDrift", "M38", "M38: onlineDepositCents = booking_online_deposit_total() en todos los turnos (tiene que dar 0)", () =>
    depositDriftCheck(tx)
  );
  await gate("pre.M38.fkTargets", "M38", "M38: existen TreatmentProgram_id_tenantId_key, TreatmentProgram_id_patientId_key y Practitioner_id_tenantId_key", () =>
    m38FkTargetsCheck(tx)
  );
  await gate("pre.M38.activity", "M38", "M38 (WARN): pagos del plan ACTIVE / AUTHORIZED (un webhook en vuelo es el candidato a 40P01)", () => m38ActivityCheck(tx));
  await gate("pre.M38.planBookingDeposits", "M38", "M38 (informativo, sin PHI): turnos de plan con seña por turno pagada y links de seña vivos de turnos de plan", () =>
    m38PlanBookingDepositsCheck(tx)
  );
  // M39 (CF6c W0, SUP-MIG; RUNBOOK «M39 en prod»): constancia del pedido de supresión. FAIL frena el deploy; `info` es
  // informativo para el mensaje a TMP (solo conteos). `lastMigration` espera M38, o M33b en el push único (M36 → M39 juntas).
  await gate("pre.M39.absent", "M39", "M39: no existen PatientErasureRequest, patient_erasure_request_guard(), sus 2 triggers ni sus 3 únicos parciales", () =>
    m39AbsentCheck(tx)
  );
  await gate("pre.M39.lastMigration", "M39", "M39: la última aplicada es M38 (o M33b si M36 → M39 van juntas)", lastMigrationGate("M39"));
  await gate("pre.M39.supportThread", "M39", "M39: SupportThread_pkey (destino de la FK) y las columnas del ticket que limpia la supresión", () =>
    m39SupportThreadCheck(tx)
  );
  await gate("pre.M39.info", "M39", "M39 (informativo, sin PHI): tickets de privacidad abiertos y cuentas del portal archivadas", () => m39InfoCheck(tx));
  // M40 (CF6d W0, QF-MIG; RUNBOOK «M40 en prod»): «Nota del consultorio», la nota de la fila del import y el parcial de «Ya
  // importados». FAIL frena el deploy; `activity` es WARN (una importación en curso toma Patient y PatientImportRow en el otro
  // orden: candidato a 40P01) e `info` es informativo para el mensaje a TMP (solo conteos). `lastMigration` espera M39, o M33b
  // en el push único (M36 → M40 juntas).
  await gate("pre.M40.absent", "M40", "M40: no existen las 4 columnas (Patient.officeNote*, PatientImportRow.note), sus 3 CHECK ni el índice parcial de «Ya importados»", () =>
    m40AbsentCheck(tx)
  );
  await gate("pre.M40.lastMigration", "M40", "M40: la última aplicada es M39 (o M33b si M36 → M40 van juntas)", lastMigrationGate("M40"));
  await gate("pre.M40.targets", "M40", "M40: PatientImportRow.tenantId / resultPatientId / status son text, su CHECK de estados es el de M30 y tiene las 21 columnas de M30", () =>
    m40TargetsCheck(tx)
  );
  await gate("pre.M40.activity", "M40", "M40 (WARN, sin PHI): importaciones en curso (COMMITTING / UNDOING o un borrador tocado hace menos de 30 min)", () =>
    m40ActivityCheck(tx)
  );
  await gate("pre.M40.info", "M40", "M40 (informativo, sin PHI): importaciones confirmadas y fichas que la próxima marcaría «Ya importados»", () =>
    m40InfoCheck(tx)
  );

  // M41 · M42 · M42b (GA corrida 6 W0, C6-MIG; RUNBOOK «M41 en prod», «M42 en prod» y «M42b en prod»). FAIL frena el deploy;
  // `trialDays` y `legacySites` son informativos (para Martin), `storage` y `activity` son WARN. `lastMigration` espera la
  // anterior (M40, M41, M42), o M33b si van todas juntas en el push único con CF6.
  await gate("pre.M41.absent", "M41", "M41: no existen SaasOfferConfig, SaasOfferChange, saas_offer_change_guard() ni sus 2 triggers", () => m41AbsentCheck(tx));
  await gate("pre.M41.lastMigration", "M41", "M41: la última aplicada es M40 (o M33b si M36 → M41 van juntas)", lastMigrationGate("M41"));
  await gate("pre.M41.planConfig", "M41", "M41: SaasPlanConfig con sus 4 filas y la PK sobre plan (destino de la FK)", () => m41PlanConfigCheck(tx));
  await gate("pre.M41.trialDays", "M41", "M41 (informativo): días de prueba y visibilidad de cada plan (lo que se confirma en Plataforma › Precios)", () =>
    m41TrialDaysCheck(tx)
  );
  await gate("pre.M42.absent", "M42", "M42: no existen TenantSite, TenantSiteGrant, TenantSiteImage, Location.arrivalNote, SupportThread.topic, sus 3 CHECK ni los 2 únicos parciales", () =>
    m42AbsentCheck(tx)
  );
  await gate("pre.M42.lastMigration", "M42", "M42: la última aplicada es M41 (o M33b si M36 → M42 van juntas)", lastMigrationGate("M42"));
  await gate("pre.M42.targets", "M42", "M42: Tenant_pkey, Tenant.siteEnabled / siteEnabledAt, Practitioner.bio, Location, SupportThread y app_current_tenant_id()", () =>
    m42TargetsCheck(tx)
  );
  await gate("pre.M42.bioShape", "M42", "M42: ninguna presentación (Practitioner.bio) rompe el CHECK nuevo (≤ 400, no vacía; tiene que dar 0)", () => m42BioShapeCheck(tx));
  await gate("pre.M42.legacySites", "M42", "M42 (informativo): consultorios que reciben «Sitio» sin costo (publicaron alguna vez; D-GA-5)", () => m42LegacySitesCheck(tx));
  await gate("pre.M42.storage", "M42", "M42 (WARN): bucket practice-assets privado, con image/jpeg y límite ≥ 1 MB (fotos del Sitio)", () => m42StorageCheck(tx));
  await gate("pre.M42.activity", "M42", `M42 (WARN): transacciones de más de 30 s sobre ${M42_LOCK_TABLES.join(", ")}`, () => m42ActivityCheck(tx));
  await gate("pre.M42b.absent", "M42b", "M42b: no existe UserProfile.sessionsValidAfter", () => m42bAbsentCheck(tx));
  await gate("pre.M42b.lastMigration", "M42b", "M42b: la última aplicada es M42 (o M33b si M36 → M42b van juntas)", lastMigrationGate("M42b"));
  await gate("pre.M42b.target", "M42b", "M42b: UserProfile con su PK (id) y sin RLS", () => m42bTargetCheck(tx));
  // M42c (GA WA2 W0a, WA2-MIG; RUNBOOK «M42c en prod»). FAIL frena el deploy; `absent` da WARN si solo quedaron los valores de
  // enum de un intento anterior (ADD VALUE fuera de la tx); `consents` y `phoneShapes` son informativos (sin PHI).
  await gate("pre.M42c.absent", "M42c", "M42c: no existen las 7 columnas (WhatsAppAccount 3, Tenant 4), sus 3 CHECK, la FK compuesta ni los 3 índices nuevos", () =>
    m42cAbsentCheck(tx)
  );
  await gate("pre.M42c.lastMigration", "M42c", "M42c: la última aplicada es M42b (o M33b si M36 → M42c van juntas)", lastMigrationGate("M42c"));
  await gate("pre.M42c.oldIndex", "M42c", "M42c: lo que borra o reemplaza está como lo dejó el repo (WhatsAppAccount_tenant_live_key de M15 y SupportThread_topic_check de M42, exactos)", () =>
    m42cOldIndexCheck(tx, ms.pending.includes(migrationName("M42")))
  );
  await gate("pre.M42c.fkTarget", "M42c", "M42c: Practitioner_id_tenantId_key (destino de la FK compuesta) único y válido", () => m42cFkTargetCheck(tx));
  await gate("pre.M42c.liveAccounts", "M42c", "M42c: ningún consultorio con más de una cuenta de WhatsApp viva (tiene que dar 0)", () => m42cLiveAccountsCheck(tx));
  await gate("pre.M42c.consents", "M42c", "M42c (informativo, sin PHI): pacientes por estado del consentimiento de WhatsApp y consultorios con cuenta viva", () =>
    m42cConsentsCheck(tx)
  );
  await gate("pre.M42c.phoneShapes", "M42c", "M42c (informativo, sin PHI): teléfonos por columna —celular E.164, otro E.164, vacío y crudo— (D-TEL-2: sin backfill)", () =>
    m42cPhoneShapesCheck(tx)
  );
  // M42d (GA WA2 W0b, PRC-MIG; RUNBOOK «M42d en prod»). SOLO DATOS: `targets` y `lastMigration` frenan; `pending` avisa (WARN) y
  // `prices`, `trial` y `audience` son informativos (sin nombres ni mails). Con M41 en el mismo deploy, la oferta la crea M41.
  await gate("pre.M42d.lastMigration", "M42d", "M42d: la última aplicada es M42c (o M33b si M36 → M42d van juntas)", lastMigrationGate("M42d"));
  await gate("pre.M42d.targets", "M42d", "M42d: SaasPlanConfig con los 3 planes, historial de precios, auditoría con su único de idempotencia y la oferta de M41", () =>
    m42dTargetsCheck(tx, ms.pending.includes(migrationName("M41")))
  );
  await gate("pre.M42d.prices", "M42d", "M42d (informativo): precio de hoy por plan y cuáles carga (solo NULL y sin historial)", () => m42dPricesCheck(tx));
  await gate("pre.M42d.pending", "M42d", "M42d (aviso): cambios de precio, prueba, oferta o etapa programados sin aplicar (M42d no los pisa)", () => m42dPendingCheck(tx));
  await gate("pre.M42d.trial", "M42d", "M42d (informativo): días de prueba por plan; Individual 14 → 30", () => m42dTrialCheck(tx));
  await gate("pre.M42d.audience", "M42d", "M42d (informativo, sin nombres): consultorios activos por plan que verían el precio de lista (y su mail si se prende el cobro)", () =>
    m42dAudienceCheck(tx)
  );
  // M42e (hotfix del 29-nov, HF-MIG + HF-HIDE; RUNBOOK «M42e en prod»): pasaporte opcional y la X «No mostrar» de la
  // agenda. FAIL frena el deploy. `lastMigration` espera M42d (prod quedó con M36 → M42d aplicadas el 27/29-nov).
  await gate("pre.M42e.absent", "M42e", "M42e: no existen Patient.passport, PatientUserProfile.passport, Booking.agendaHidden* ni sus 3 CHECK", () =>
    m42eAbsentCheck(tx)
  );
  await gate("pre.M42e.lastMigration", "M42e", "M42e: la última aplicada es M42d", lastMigrationGate("M42e"));

  // LEG (P0C-6 de CF6c): no depende de una migración, corre siempre (como `pre.M22.reservedSlugs`). `pre.LEG.notice` lo sumó
  // INT-W1 (handoff de LEG-K).
  await c.check("pre.LEG.portalTerms", "LEG", "LEG: las cuentas del portal con los legales aceptados tienen la versión vigente (lo que hace inerte al gate por versión)", () =>
    legPortalTermsCheck(tx)
  );
  await c.check("pre.LEG.notice", "LEG", "LEG: si el repo sube la versión de los legales, el aviso de esa versión se completó en prod ≥ 15 días antes de la vigencia y hoy (AR) ya es la fecha de la versión", () =>
    legNoticeCheck(tx)
  );

  // No depende de M22 (la lista la reserva el CÓDIGO de CF3) pero la consecuencia es de M22 (la sede en /<slug>): corre
  // siempre. Con CF3 en prod sigue valiendo: un consultorio con uno de estos slugs tiene la sede y el turnero rotos.
  await c.check("pre.M22.reservedSlugs", "M22", "CF3: consultorios o alias cuyo slug pasa a estar reservado (tiene que dar 0)", async () => {
    const r = await tenantSlugsInUse(tx, M22_NEW_RESERVED_SLUGS);
    return r.length === 0
      ? pass(`ninguno de los ${M22_NEW_RESERVED_SLUGS.length} slugs nuevos reservados está en uso`)
      : fail(
          `${r.length} en uso (dejarían de andar con el código de CF3): ${list(r.map((x) => `${x.src} «${x.slug}» → ${x.tenantId}`), 20)} → renombralos antes del deploy`
        );
  });
  // GA (WEB-0 A): los slugs de las páginas públicas del sitio de la marca. Tampoco depende de una migración (los reserva
  // el CÓDIGO) y corre siempre; va en su grupo `WEB` para que no se confunda con la lista de M22.
  await c.check(
    "pre.WEB.reservedSlugs",
    "WEB",
    `GA: consultorios o alias con un slug de las páginas públicas nuevas o del SEO (${WEB_NEW_RESERVED_SLUGS.join(", ")}; tiene que dar 0)`,
    async () => {
      const r = await tenantSlugsInUse(tx, WEB_NEW_RESERVED_SLUGS);
      return r.length === 0
        ? pass(`ninguno de los ${WEB_NEW_RESERVED_SLUGS.length} slugs de GA está en uso`)
        : fail(
            `${r.length} en uso (se quedarían sin sede, portal ni PWA con el código de WEB-0): ${list(r.map((x) => `${x.src} «${x.slug}» → ${x.tenantId}`), 20)} → renombralos antes del deploy`
          );
    }
  );
  // GA (SIT, C-SIT19): `v` (vista previa del Sitio). No depende de M42 (lo reserva el CÓDIGO): corre siempre, en su grupo.
  await c.check("pre.SIT.reservedSlugs", "SIT", `GA SIT: consultorios o alias con un slug del Sitio (${SIT_NEW_RESERVED_SLUGS.join(", ")}; tiene que dar 0)`, () =>
    sitReservedSlugsCheck(tx)
  );
  // GA (WEB-0 ZF, hallazgo M1): con WEB-0E las salas bajan a Consultorio y las que dormían en un Consultorio despiertan con
  // el deploy del código. Informativo (WARN si alguno despierta, nunca FAIL): no depende de una migración y corre siempre.
  await c.check(
    "pre.WEB.dormantRooms",
    "WEB",
    "GA (informativo): consultorios en plan Consultorio con salas, franjas, turnos futuros o bloqueos con sala (despiertan con WEB-0E)",
    () => webDormantRoomsCheck(tx)
  );

  // Sesiones y locks: un deploy toma locks fuertes (ACCESS EXCLUSIVE / SHARE ROW EXCLUSIVE) con lock_timeout 5 s y una tx
  // larga sobre la tabla lo hace caer con P3009. Desde CF6a Paso 0 (M25..M33b ya aplicadas; su lista de tablas se podó con
  // sus gates) la lista es la de lo que viene en CF6a: M36 SHARE ROW EXCLUSIVE en PatientFile y Booking (CREATE TRIGGER; lee
  // Patient FOR KEY SHARE) y M37 ACCESS EXCLUSIVE en Exercise (ADD COLUMN + CHECK). Booking se lee en cada carga de agenda y
  // del turnero, Patient en cada ficha, Exercise en cada carga de la biblioteca y del portal: una tx larga sobre ellas
  // (aunque sea un AccessShareLock de un SELECT) hace caer el deploy. La migración que toque otra tabla la suma acá.
  await c.check("pre.activity.longTx", "base", "Transacciones de más de 30 s (pg_stat_activity)", async () => {
    const r = await rows<{ pid: number; u: string | null; app: string | null; state: string | null; age: unknown }>(
      tx,
      `SELECT pid, usename AS u, application_name AS app, state, extract(epoch FROM now() - xact_start)::int AS age
         FROM pg_stat_activity WHERE xact_start IS NOT NULL AND now() - xact_start > interval '30 seconds' AND pid <> pg_backend_pid()
        ORDER BY xact_start`
    );
    return r.length === 0
      ? pass("ninguna")
      : warn(`${r.length}: ${list(r.map((x) => `pid ${x.pid} ${x.u ?? "?"}/${x.app || "-"} ${x.state ?? "?"} ${num(x.age)} s`), 6)} (esperá a que terminen)`);
  });
  await c.check("pre.activity.locks", "base", `Locks sobre las tablas que alteran o referencian las migraciones de CF6 (${ACTIVITY_LOCK_TABLES.join(", ")})`, async () => {
    const r = await rows<{ pid: number; rel: string; mode: string; granted: boolean; age: unknown }>(
      tx,
      `SELECT l.pid, c.relname AS rel, l.mode, l.granted, coalesce(extract(epoch FROM now() - a.xact_start)::int, 0) AS age
         FROM pg_locks l JOIN pg_class c ON c.oid = l.relation LEFT JOIN pg_stat_activity a ON a.pid = l.pid
        WHERE c.relnamespace = 'public'::regnamespace
          AND c.relname = ANY($1::text[])
          AND l.pid <> pg_backend_pid()
          AND (NOT l.granted OR l.mode IN ('ShareLock','ShareRowExclusiveLock','ExclusiveLock','AccessExclusiveLock')
               OR now() - a.xact_start > interval '30 seconds')
        ORDER BY 1`,
      [...ACTIVITY_LOCK_TABLES]
    );
    return r.length === 0
      ? pass("sin locks fuertes, en espera ni de tx largas")
      : fail(`${r.length}: ${list(r.map((x) => `pid ${x.pid} ${x.rel} ${x.mode}${x.granted ? "" : " (esperando)"} ${num(x.age)} s`), 6)}: el deploy caería por lock_timeout`);
  });

  await c.check("pre.pgdump.version", "base", "pg_dump local ≥ versión del server (db:prod:backup)", async () => {
    const major = parsePgDumpMajor(o.pgDumpVersion);
    const n = await scalar(tx, `SELECT current_setting('server_version_num')::int AS n`);
    const serverMajor = Math.floor(n / 10000);
    if (major === null) return fail("no se encontró pg_dump en el PATH: db:prod:backup no va a andar");
    return major >= serverMajor
      ? pass(`pg_dump ${major} ≥ server ${serverMajor}`)
      : fail(
          `pg_dump ${major} < server ${serverMajor}: el backup aborta («server version mismatch»). ` +
            `Poné primero en el PATH el de la versión del server (p. ej. export PATH="/opt/homebrew/opt/postgresql@${Math.max(serverMajor, 17)}/bin:$PATH")`
        );
  });

  await c.check("storage.buckets", "base", "Storage: buckets privados que usa el código", async () => {
    const has = (await scalar(tx, `SELECT count(*) AS n FROM pg_class WHERE oid = to_regclass('storage.buckets')`)) > 0;
    if (!has) return skip("sin schema storage (no es Supabase)");
    const r = await rows<{ id: string; public: boolean; lim: unknown; mimes: string[] | null }>(
      tx,
      `SELECT id, public, file_size_limit AS lim, allowed_mime_types AS mimes FROM storage.buckets WHERE id = ANY($1::text[])`,
      BUCKETS.map((b) => b.id)
    );
    const failures: string[] = [];
    const warnings: string[] = [];
    for (const b of BUCKETS) {
      const x = r.find((y) => y.id === b.id);
      if (!x) {
        failures.push(`${b.id} no existe`);
        continue;
      }
      if (x.public) failures.push(`${b.id} es PÚBLICO`);
      if (b.limit !== undefined && num(x.lim) !== b.limit) warnings.push(`${b.id} límite ${x.lim ?? "sin límite"} (≠ ${b.limit})`);
      if (b.mimes && [...(x.mimes ?? [])].sort().join(",") !== [...b.mimes].sort().join(",")) {
        warnings.push(`${b.id} tipos [${(x.mimes ?? []).join(", ")}] (≠ ${b.mimes.join(", ")})`);
      }
    }
    if (failures.length) return fail(list([...failures, ...warnings]));
    if (warnings.length) return warn(list(warnings));
    return pass(`${BUCKETS.map((b) => b.id).join(", ")}: privados y con sus límites`);
  });
}

// ─── --post ─────────────────────────────────────────────────────────────────

async function postChecks(c: Collector, tx: Tx, o: PrecheckOptions, ms: MigState): Promise<void> {
  await c.check("post.migrate.status", "base", "migrate status al día", async () => {
    if (ms.failed.length) return fail(`fallidas: ${list(ms.failed.map((r) => r.migration_name))}`);
    if (ms.pending.length) return fail(`pendientes: ${list(ms.pending)}`);
    return ms.unknownInDb.length
      ? warn(`${ms.applied.size} aplicadas; la base tiene migraciones que el repo no conoce: ${list(ms.unknownInDb)}`)
      : pass(`${ms.applied.size} aplicadas = ${ms.repo.length} del repo («Database schema is up to date!»)`);
  });
  await c.check("post.migrate.checksums", "base", `Checksum de M12..M35, M33b${PENDING_MIGRATIONS.length ? ` y ${PENDING_MIGRATIONS.map((m) => m.key).join(", ")}` : ""} en _prisma_migrations = sha256 del repo`, async () => {
    const bad: string[] = [];
    for (const m of TRACKED_MIGRATIONS) {
      const r = ms.db.find((x) => x.migration_name === m.name && x.finished_at && !x.rolled_back_at);
      if (!r) bad.push(`${m.key} sin aplicar`);
      else if (r.checksum !== m.sha256 || fileSha256(o.migrationsDir, m.name) !== m.sha256) bad.push(`${m.key} checksum distinto`);
    }
    return bad.length === 0 ? pass(`${TRACKED_MIGRATIONS.map((m) => m.key).join(", ")} con el checksum verificado`) : fail(list(bad));
  });

  await c.check("post.grants.app", "base", `Rol de la app: SELECT sobre las ${NEW_TABLES.length} tablas nuevas (DEFAULT PRIVILEGES)`, async () => {
    const roles: string[] = [];
    for (const r of ["kinesoft_app", "kinesoft_service"]) if (await roleExists(tx, r)) roles.push(r);
    if (roles.length === 0) return skip("sin roles kinesoft_app/kinesoft_service (la app conecta como owner)");
    const r = await rows<{ x: string }>(
      tx,
      `SELECT r.rolname || ':' || t AS x FROM unnest($1::text[]) AS t CROSS JOIN pg_roles r
        WHERE r.rolname = ANY($2::text[]) AND to_regclass('public.' || quote_ident(t)) IS NOT NULL
          AND NOT has_table_privilege(r.oid, to_regclass('public.' || quote_ident(t)), 'SELECT')`,
      [...NEW_TABLES],
      roles
    );
    return r.length === 0 ? pass(`${roles.join(" y ")} leen las ${NEW_TABLES.length} tablas`) : fail(`sin SELECT: ${list(r.map((x) => x.x))}`);
  });

  // md5 de las funciones de inalterabilidad (el valor de prod tiene que ser el del repo). Las de OnlineCharge nacieron en
  // M18, CF5 las reemplazó (M26) y PP otra vez (M28, CREATE OR REPLACE): la sincronía se agrupa en M28 y el guard en M33
  // (BC3 lo reemplazó una vez más), que es de donde sale cada md5 esperado.
  // CF6 M38 (enmienda P0-2): los 2 guards nuevos de la seña y la multa del plan también (grupo M38).
  for (const p of [
    "clinical_note_guard",
    "online_charge_guard",
    "online_charge_sync_booking",
    "saas_adjustment_guard",
    "plan_policy_rule_guard",
    "plan_deposit_guard",
  ] as const) {
    const group: MigKey =
      p === "clinical_note_guard"
        ? "M14"
        : p === "saas_adjustment_guard"
          ? "M16"
          : p === "online_charge_guard"
            ? "M33"
            : p === "plan_policy_rule_guard" || p === "plan_deposit_guard"
              ? "M38"
              : "M28";
    await c.check(`post.md5.${p}`, group, `md5 de ${p}()`, () => md5Check(tx, p));
  }

  // M12
  await c.check("post.M12.objects", "M12", "M12: columnas, enums y 5 CHECK", () =>
    allOf(
      () => present(tx, { columns: M12_COLUMNS, types: ["BookingCapMode", "BookingPaymentMethod"] }),
      () => constraintsByName(tx, M12_CHECKS, "c"),
      async () => {
        const cap = await enumLabels(tx, "BookingCapMode");
        return cap.join(",") === "INHERIT,NONE,CUSTOM"
          ? pass("BookingCapMode {INHERIT,NONE,CUSTOM}")
          : fail(`BookingCapMode = {${cap.join(",")}} (≠ {INHERIT,NONE,CUSTOM})`);
      },
      async () => {
        const fk = await scalar(
          tx,
          `SELECT count(*) AS n FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
            WHERE c.conrelid = to_regclass('public."Booking"') AND c.contype = 'f' AND a.attname = 'copagoCollectedById'`
        );
        return fk === 0 ? pass("copagoCollectedById sin FK") : fail("copagoCollectedById tiene una FK (no debería)");
      }
    )
  );

  // M14
  await c.check("post.M14.objects", "M14", "M14: tablas, enums, 11 columnas, función nueva", () =>
    present(tx, { tables: M14_TABLES, types: M14_TYPES, columns: M14_COLUMNS, procs: ["patient_document_guard"] })
  );
  await c.check("post.M14.patientDocumentGuard", "M14", "md5 de patient_document_guard() + INVOKER/search_path", () =>
    allOf(
      () => md5Check(tx, "patient_document_guard"),
      () => invokerWithSearchPath(tx, ["clinical_note_guard", "patient_document_guard"])
    )
  );
  await c.check("post.M14.triggers", "M14", "M14: triggers de PatientDocument", () =>
    triggers(tx, "PatientDocument", ["PatientDocument_guard", "PatientDocument_no_truncate"])
  );
  await c.check("post.M14.rls", "M14", "M14: RLS ENABLE + FORCE y policies", () =>
    rlsAndPolicies(tx, {
      DiagnosisCode: ["DiagnosisCode_read:SELECT"],
      TenantDiagnosis: ["TenantDiagnosis_tenant_isolation:ALL"],
      DiagnosisFavorite: ["DiagnosisFavorite_tenant_isolation:ALL"],
      PatientDocument: ["PatientDocument_tenant_isolation:ALL"],
    })
  );
  await c.check("post.M14.indexes", "M14", "M14: índices parciales + único de DiagnosisCode", async () => {
    const p = await partialIndexes(tx, ["PatientDocument_noteId_live_key", "TenantDiagnosis_tenantId_title_active_key"]);
    if (p.status !== "PASS") return p;
    const u = await scalar(tx, `SELECT count(*) AS n FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'DiagnosisCode_system_code_key'`);
    return u === 1 ? pass("2 parciales + DiagnosisCode_system_code_key") : fail("falta DiagnosisCode_system_code_key");
  });
  await c.check("post.M14.checks", "M14", "M14: 26 CHECK", () => constraintsByName(tx, M14_CHECKS, "c"));

  // M18
  await c.check("post.M18.objects", "M18", "M18: tablas, enums, columna y funciones", () =>
    present(tx, {
      tables: M18_TABLES,
      types: M18_TYPES,
      columns: ["Booking.onlineDepositCents"],
      procs: ["online_charge_guard", "online_charge_sync_booking"],
    })
  );
  await c.check("post.M18.functions", "M18", "M18: funciones INVOKER con search_path fijo", () =>
    invokerWithSearchPath(tx, ["online_charge_guard", "online_charge_sync_booking"])
  );
  await c.check("post.M18.triggers", "M18", "M18: triggers de OnlineCharge", () =>
    triggers(tx, "OnlineCharge", ["OnlineCharge_guard", "OnlineCharge_no_truncate", "OnlineCharge_sync_booking"])
  );
  await c.check("post.M18.rls", "M18", "M18: RLS ENABLE + FORCE y policies (ninguna en MpCredential)", () =>
    rlsAndPolicies(tx, {
      BookingPaymentPolicy: ["BookingPaymentPolicy_tenant_isolation:ALL"],
      MpAccount: ["MpAccount_tenant_read:SELECT"],
      MpCredential: [],
      OnlineCharge: ["OnlineCharge_tenant_isolation:ALL"],
    })
  );
  await c.check("post.M18.indexes", "M18", "M18: 6 índices parciales", () => partialIndexes(tx, M18_PARTIAL));
  await c.check("post.M18.fks", "M18", "M18: 6 FKs compuestas", () => constraintsByName(tx, M18_FKS, "f"));
  // 24 de M18 + OnlineCharge_imputation_check de M26 (que corre en el mismo deploy o antes del --post; el de anulación
  // lo reemplaza con el mismo nombre, no suma) + los 2 de M28 sobre estas tablas (OnlineCharge_program_shape_check y
  // BookingPaymentPolicy_planPaymentMode_check).
  await c.check("post.M18.checks", "M18", "M18: 24 CHECK en las tablas nuevas (+1 de M26, +2 de M28, +1 de M33) + Booking_onlineDepositCents_check", () =>
    allOf(
      () => checkCount(tx, M18_TABLES, 28),
      () => constraintsByName(tx, ["Booking_onlineDepositCents_check"], "c")
    )
  );
  await c.check("post.M18.depositColumn", "M18", "M18: Booking.onlineDepositCents DEFAULT 0 NOT NULL, sin reescribir la tabla", async () => {
    const r = await rows<{ d: string | null; nullable: string; missing: boolean | null; rfn: unknown }>(
      tx,
      `SELECT col.column_default AS d, col.is_nullable AS nullable,
              (SELECT a.atthasmissing FROM pg_attribute a WHERE a.attrelid = to_regclass('public."Booking"') AND a.attname = 'onlineDepositCents') AS missing,
              (SELECT relfilenode FROM pg_class WHERE oid = to_regclass('public."Booking"')) AS rfn
         FROM information_schema.columns col
        WHERE col.table_schema = 'public' AND col.table_name = 'Booking' AND col.column_name = 'onlineDepositCents'`
    );
    const x = r[0];
    if (!x) return fail("no existe Booking.onlineDepositCents");
    if (x.d !== "0" || x.nullable !== "NO") return fail(`default ${x.d ?? "null"}, nullable ${x.nullable} (≠ 0, NO)`);
    const rfn = num(x.rfn);
    if (o.bookingRelfilenode != null && o.bookingRelfilenode !== rfn) {
      return fail(`relfilenode de Booking ${rfn} ≠ ${o.bookingRelfilenode} del --pre: la tabla se reescribió`);
    }
    // `atthasmissing` solo vale en la base donde se agregó la columna con filas: en una base vacía (o tras un
    // VACUUM FULL) puede dar f sin que haya pasado nada malo. Por eso es dato, no veredicto.
    return pass(
      `default 0, NOT NULL; atthasmissing ${x.missing ? "t" : "f"}; relfilenode ${rfn}${o.bookingRelfilenode != null ? " = el del --pre" : " (pasá --booking-relfilenode=<el del --pre> para compararlo)"}`
    );
  });

  // M17
  await c.check("post.M17.objects", "M17", "M17: ReceptionDisplay y 5 enums", () => present(tx, { tables: ["ReceptionDisplay"], types: M17_TYPES }));
  await c.check("post.M17.rls", "M17", "M17: RLS ENABLE + FORCE y policy por tenant", () =>
    rlsAndPolicies(tx, { ReceptionDisplay: ["ReceptionDisplay_tenant_isolation:ALL"] })
  );
  await c.check("post.M17.indexes", "M17", "M17: 2 índices parciales", () => partialIndexes(tx, M17_PARTIAL));
  await c.check("post.M17.constraints", "M17", "M17: 5 CHECK + FK compuesta a la sede", () =>
    allOf(
      () => checkCount(tx, ["ReceptionDisplay"], 5),
      () => constraintsByName(tx, ["ReceptionDisplay_location_tenant_fkey"], "f")
    )
  );

  // M15
  await c.check("post.M15.objects", "M15", "M15: 5 tablas, 10 enums, 9 columnas", () =>
    present(tx, { tables: M15_TABLES, types: M15_TYPES, columns: M15_COLUMNS })
  );
  await c.check("post.M15.notificationKind", "M15", "M15: NotificationKind += BOOKING_PATIENT_REPLY, WHATSAPP_ACCOUNT", async () => {
    const l = await enumLabels(tx, "NotificationKind");
    const miss = ["BOOKING_PATIENT_REPLY", "WHATSAPP_ACCOUNT"].filter((x) => !l.includes(x));
    return miss.length === 0 ? pass("2 valores nuevos") : fail(`faltan: ${miss.join(", ")}`);
  });
  await c.check("post.M15.rls", "M15", "M15: RLS ENABLE + FORCE; 4 de solo lectura por tenant, ninguna en WhatsAppCredential", () =>
    rlsAndPolicies(tx, {
      WhatsAppAccount: ["WhatsAppAccount_tenant_read:SELECT"],
      WhatsAppCredential: [],
      WhatsAppTemplate: ["WhatsAppTemplate_tenant_read:SELECT"],
      WhatsAppMessage: ["WhatsAppMessage_tenant_read:SELECT"],
      WhatsAppInbound: ["WhatsAppInbound_tenant_read:SELECT"],
    })
  );
  // GA WA2 (M42c): borra `WhatsAppAccount_tenant_live_key` (lo reemplazan los 2 parciales nuevos, que mira `post.M42c.indexes`)
  // y suma un CHECK a WhatsAppAccount y otro a WhatsAppMessage. Listas ACUMULADAS, como `post.M30.columns` con M40.
  const m42cApplied = ms.applied.has(migrationName("M42c"));
  const m15Partial = m42cApplied
    ? [...M15_PARTIAL.filter((n) => n !== M42C_OLD_INDEX), "WhatsAppAccount_tenant_clinic_live_key", "WhatsAppAccount_tenant_practitioner_live_key"]
    : M15_PARTIAL;
  await c.check("post.M15.indexes", "M15", `M15: ${m15Partial.length} índices parciales${m42cApplied ? " (con los 2 de M42c en lugar del de consultorio)" : ""}`, () =>
    partialIndexes(tx, m15Partial)
  );
  const m15Checks = 11 + (m42cApplied ? 2 : 0);
  await c.check("post.M15.checks", "M15", `M15: ${m15Checks} CHECK en las tablas nuevas + Patient/Booking${m42cApplied ? " (+2 de M42c)" : ""}`, () =>
    allOf(
      () => checkCount(tx, M15_TABLES, m15Checks),
      () => constraintsByName(tx, ["Patient_wa_consent_check", "Booking_patient_reply_check"], "c")
    )
  );

  // M16
  await c.check("post.M16.objects", "M16", "M16: SaasAdjustment, 2 enums, 26 columnas, guard", () =>
    present(tx, { tables: ["SaasAdjustment"], types: M16_TYPES, columns: M16_COLUMNS, procs: ["saas_adjustment_guard"] })
  );
  await c.check("post.M16.rls", "M16", "M16: RLS ENABLE + FORCE y policy de solo lectura", () =>
    rlsAndPolicies(tx, { SaasAdjustment: ["SaasAdjustment_tenant_read:SELECT"] })
  );
  await c.check("post.M16.triggers", "M16", "M16: triggers de SaasAdjustment", () =>
    triggers(tx, "SaasAdjustment", ["SaasAdjustment_guard", "SaasAdjustment_no_truncate"])
  );
  await c.check("post.M16.indexes", "M16", "M16: 3 índices parciales", () => partialIndexes(tx, M16_PARTIAL));
  await c.check("post.M16.checks", "M16", "M16: 4 CHECK en SaasAdjustment + 7 en tablas existentes + 3 FKs compuestas", () =>
    allOf(
      () => checkCount(tx, ["SaasAdjustment"], 4),
      () => constraintsByName(tx, M16_CHECKS_EXISTING, "c"),
      () =>
        constraintsByName(
          tx,
          ["SaasAdjustment_charge_tenant_fkey", "SaasAdjustment_splitFrom_tenant_fkey", "SaasPayment_splitFrom_tenant_fkey"],
          "f"
        )
    )
  );
  await c.check("post.M16.defaults", "M16", "M16: anchorDay DEFAULT 4 y autoDebitAllowed DEFAULT true", async () => {
    const r = await rows<{ c: string; d: string | null }>(
      tx,
      `SELECT column_name AS c, column_default AS d FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'SaasSubscription' AND column_name IN ('anchorDay','autoDebitAllowed')`
    );
    const a = r.find((x) => x.c === "anchorDay")?.d;
    const b = r.find((x) => x.c === "autoDebitAllowed")?.d;
    return a === "4" && b === "true" ? pass("anchorDay 4, autoDebitAllowed true") : fail(`anchorDay ${a ?? "null"}, autoDebitAllowed ${b ?? "null"}`);
  });

  // M19 (PV · tickets): las notas internas son SERVICE_ONLY (ENABLE + FORCE, cero policies): el consultorio no las ve.
  await c.check("post.M19.objects", "M19", "M19: SupportTicketNote, SupportTicketSource y 3 columnas en SupportThread", () =>
    present(tx, { tables: ["SupportTicketNote"], types: M19_TYPES, columns: M19_COLUMNS })
  );
  await c.check("post.M19.rls", "M19", "M19: SupportTicketNote con RLS ENABLE + FORCE y ninguna policy", () =>
    rlsAndPolicies(tx, { SupportTicketNote: [] })
  );
  await c.check("post.M19.checks", "M19", "M19: CHECKs de origen y de «tomado» + cuerpo de la nota", () =>
    constraintsByName(tx, ["SupportThread_source_check", "SupportThread_taken_check", "SupportTicketNote_body_check"], "c")
  );
  await c.check("post.M19.backfill", "M19", "M19: ningún hilo sin origen", async () => {
    const n = await scalar(tx, `SELECT count(*) AS n FROM "SupportThread" WHERE "source" IS NULL`);
    return n === 0 ? pass("0 hilos con source NULL") : warn(`${n} hilos con source NULL (los escribió el código viejo entre M19 y el deploy; se leen con COALESCE)`);
  });

  // M20 (CF · reglas de agenda): 6 columnas y 5 CHECK; el interruptor nace apagado para todos (sin backfill, CF-D1).
  await c.check("post.M20.objects", "M20", "M20: 6 columnas en Tenant/Practitioner", () => present(tx, { columns: M20_COLUMNS }));
  await c.check("post.M20.columns", "M20", "M20: allowParallelServices boolean NOT NULL DEFAULT false; las otras 5 integer NULL sin DEFAULT", async () => {
    const r = await rows<{ n: string; t: string; nullable: string; d: string | null }>(
      tx,
      `SELECT table_name || '.' || column_name AS n, data_type AS t, is_nullable AS nullable, column_default AS d
         FROM information_schema.columns WHERE table_schema = 'public' AND (table_name || '.' || column_name) = ANY($1::text[])`,
      [...M20_COLUMNS]
    );
    const bad: string[] = [];
    for (const col of M20_COLUMNS) {
      const x = r.find((y) => y.n === col);
      const want = col === "Practitioner.allowParallelServices" ? "boolean NO false" : "integer YES -";
      const got = x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe";
      if (got !== want) bad.push(`${col}: ${got} (≠ ${want})`);
    }
    return bad.length === 0 ? pass("tipos, nulabilidad y DEFAULT como el SQL de M20") : fail(list(bad));
  });
  await c.check("post.M20.checks", "M20", "M20: 5 CHECK (paso 15/30/45/60, anticipación 0..80 640)", () => constraintsByName(tx, M20_CHECKS, "c"));
  await c.check("post.M20.parallel", "M20", "M20: profesionales con «Atiende servicios distintos a la vez» prendido (informativo)", async () => {
    const on = await scalar(tx, `SELECT count(*) AS n FROM "Practitioner" WHERE "allowParallelServices"`);
    const total = await scalar(tx, `SELECT count(*) AS n FROM "Practitioner"`);
    // Recién migrado da 0 de N (nadie lo tiene): prenderlo a los que listó pre.M20.crossService es tarea del día.
    return pass(`${on} de ${total} profesionales`);
  });

  // M21 (CF2 · profesional y caja): RUNBOOK «M21 en prod».
  await c.check("post.M21.objects", "M21", "M21: 7 columnas en Practitioner, PushSubscription, PractitionerRevenueShare y el guard", () =>
    present(tx, { tables: M21_TABLES, columns: M21_COLUMNS, procs: ["practitioner_revenue_share_guard"] })
  );
  await c.check("post.M21.columns", "M21", "M21: 3 boolean NOT NULL DEFAULT false; las otras 4 NULL sin DEFAULT", async () => {
    const r = await rows<{ n: string; t: string; nullable: string; d: string | null }>(
      tx,
      `SELECT table_name || '.' || column_name AS n, data_type AS t, is_nullable AS nullable, column_default AS d
         FROM information_schema.columns WHERE table_schema = 'public' AND (table_name || '.' || column_name) = ANY($1::text[])`,
      [...M21_COLUMNS]
    );
    const bad: string[] = [];
    for (const col of M21_COLUMNS) {
      const x = r.find((y) => y.n === col);
      const got = x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe";
      if (got !== M21_COLUMN_SHAPE[col]) bad.push(`${col}: ${got} (≠ ${M21_COLUMN_SHAPE[col]})`);
    }
    return bad.length === 0 ? pass("tipos, nulabilidad y DEFAULT como el SQL de M21") : fail(list(bad));
  });
  await c.check("post.M21.checks", "M21", "M21: 12 CHECK por nombre (4 Practitioner, 4 PushSubscription, 4 reparto)", () =>
    constraintsByName(tx, M21_CHECKS, "c")
  );
  await c.check("post.M21.fks", "M21", "M21: FK del dispositivo al usuario + 3 del reparto (2 compuestas a Practitioner(id, tenantId))", () =>
    constraintsByName(tx, M21_FKS, "f")
  );
  await c.check("post.M21.indexes", "M21", "M21: 3 parciales (vigente única + 2 de Booking) y los 7 índices válidos (indisvalid)", () =>
    allOf(
      () => partialIndexes(tx, M21_PARTIAL),
      async () => {
        const r = await rows<{ n: string; v: boolean; u: boolean }>(
          tx,
          `SELECT c.relname AS n, i.indisvalid AS v, i.indisunique AS u FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
            WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[])`,
          [...M21_INDEXES]
        );
        const bad = M21_INDEXES.filter((n) => !r.find((x) => x.n === n && x.v));
        const uniq = ["PractitionerRevenueShare_giver_open_key", "PushSubscription_endpoint_key"];
        const notUnique = uniq.filter((n) => !r.find((x) => x.n === n && x.u));
        if (bad.length) return fail(`faltan o quedaron inválidos (indisvalid = false): ${list(bad)}`);
        return notUnique.length ? fail(`no son únicos: ${list(notUnique)}`) : pass(`${M21_INDEXES.length} índices válidos; 2 únicos`);
      }
    )
  );
  await c.check("post.M21.trigger", "M21", "M21: trigger de solo cierre del reparto + md5 de practitioner_revenue_share_guard()", () =>
    allOf(
      () => triggers(tx, "PractitionerRevenueShare", ["PractitionerRevenueShare_guard"]),
      () => md5Check(tx, "practitioner_revenue_share_guard")
    )
  );
  await c.check("post.M21.rls", "M21", "M21: RLS ENABLE + FORCE; PushSubscription sin policies (SERVICE_ONLY), reparto con la de tenant", () =>
    rlsAndPolicies(tx, {
      PushSubscription: [],
      PractitionerRevenueShare: ["PractitionerRevenueShare_tenant_isolation:ALL"],
    })
  );
  await c.check("post.M21.optIn", "M21", "M21: profesionales con avisos o contacto prendidos (informativo: nacen apagados)", async () => {
    const r = await rows<{ mail: unknown; push: unknown; contact: unknown; total: unknown }>(
      tx,
      `SELECT count(*) FILTER (WHERE "notifyBookingEmail") AS mail, count(*) FILTER (WHERE "notifyBookingPush") AS push,
              count(*) FILTER (WHERE "showContactInLeadWindow") AS contact, count(*) AS total FROM "Practitioner"`
    );
    const x = r[0];
    // Recién migrado da 0: cada profesional los prende en Configuración → «Mi agenda» (tarea de Martin: avisarles).
    return pass(`de ${num(x?.total)} profesionales: mail ${num(x?.mail)}, push ${num(x?.push)}, contacto ${num(x?.contact)}`);
  });

  // M22 (CF3 · precio por profesional y sede digital): RUNBOOK «M22 en prod».
  await c.check("post.M22.objects", "M22", "M22: 6 columnas en PractitionerService/Practitioner/Tenant", () => present(tx, { columns: M22_COLUMNS }));
  await c.check("post.M22.columns", "M22", "M22: priceCents integer NULL; showPublicPrice DEFAULT true; showContactForInsured y siteEnabled DEFAULT false; siteEnabledAt y siteTagline NULL", async () => {
    const r = await rows<{ n: string; t: string; nullable: string; d: string | null }>(
      tx,
      `SELECT table_name || '.' || column_name AS n, data_type AS t, is_nullable AS nullable, column_default AS d
         FROM information_schema.columns WHERE table_schema = 'public' AND (table_name || '.' || column_name) = ANY($1::text[])`,
      [...M22_COLUMNS]
    );
    const bad: string[] = [];
    for (const col of M22_COLUMNS) {
      const x = r.find((y) => y.n === col);
      const got = x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe";
      if (got !== M22_COLUMN_SHAPE[col]) bad.push(`${col}: ${got} (≠ ${M22_COLUMN_SHAPE[col]})`);
    }
    return bad.length === 0 ? pass("tipos, nulabilidad y DEFAULT como el SQL de M22") : fail(list(bad));
  });
  await c.check("post.M22.checks", "M22", "M22: 3 CHECK por nombre (precio 0..100 000 000, contacto OS con consentimiento, frase 1..120)", () =>
    constraintsByName(tx, M22_CHECKS, "c")
  );
  await c.check("post.M22.optIn", "M22", "M22: precios propios, precio oculto, contacto OS y sedes encendidas (informativo)", async () => {
    const r = await rows<{ prices: unknown; hidden: unknown; insured: unknown; total: unknown; sites: unknown }>(
      tx,
      `SELECT (SELECT count(*) FROM "PractitionerService" WHERE "priceCents" IS NOT NULL) AS prices,
              count(*) FILTER (WHERE NOT "showPublicPrice") AS hidden, count(*) FILTER (WHERE "showContactForInsured") AS insured,
              count(*) AS total, (SELECT count(*) FROM "Tenant" WHERE "siteEnabled") AS sites FROM "Practitioner"`
    );
    const x = r[0];
    // Recién migrado: 0 precios propios, 0 ocultos, 0 contacto OS, 0 sedes (todo nace con la conducta de hoy).
    return pass(
      `de ${num(x?.total)} profesionales: ${num(x?.prices)} precios propios, ${num(x?.hidden)} con precio oculto, ${num(x?.insured)} con contacto OS; ${num(x?.sites)} sedes encendidas`
    );
  });

  // M23 (CF3b · co-titular y matrícula de la persona): RUNBOOK «M23 en prod».
  await c.check("post.M23.objects", "M23", "M23: 5 columnas en Membership/UserProfile y la función user_profile_license_stamp()", () =>
    present(tx, { columns: M23_COLUMNS, procs: M23_PROCS })
  );
  await c.check("post.M23.columns", "M23", "M23: grantCoOwner boolean NOT NULL DEFAULT false; las 4 de matrícula NULL sin DEFAULT", async () => {
    const r = await rows<{ n: string; t: string; nullable: string; d: string | null }>(
      tx,
      `SELECT table_name || '.' || column_name AS n, data_type AS t, is_nullable AS nullable, column_default AS d
         FROM information_schema.columns WHERE table_schema = 'public' AND (table_name || '.' || column_name) = ANY($1::text[])`,
      [...M23_COLUMNS]
    );
    const bad: string[] = [];
    for (const col of M23_COLUMNS) {
      const x = r.find((y) => y.n === col);
      const got = x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe";
      if (got !== M23_COLUMN_SHAPE[col]) bad.push(`${col}: ${got} (≠ ${M23_COLUMN_SHAPE[col]})`);
    }
    return bad.length === 0 ? pass("tipos, nulabilidad y DEFAULT como el SQL de M23") : fail(list(bad));
  });
  await c.check("post.M23.checks", "M23", "M23: 4 CHECK por nombre (co-titular solo PRACTITIONER; número, provincia y coherencia de la matrícula)", () =>
    constraintsByName(tx, M23_CHECKS, "c")
  );
  await c.check("post.M23.trigger", "M23", "M23: trigger de UserProfile + md5 de user_profile_license_stamp() + INVOKER/search_path", () =>
    allOf(
      () => triggers(tx, "UserProfile", [M23_TRIGGER]),
      () => md5Check(tx, "user_profile_license_stamp"),
      () => invokerWithSearchPath(tx, M23_PROCS)
    )
  );
  await c.check("post.M23.optIn", "M23", "M23: co-titulares y matrículas cargadas (informativo)", async () => {
    const r = await rows<{ co: unknown; lic: unknown; users: unknown }>(
      tx,
      `SELECT (SELECT count(*) FROM "Membership" WHERE "grantCoOwner") AS co,
              count(*) FILTER (WHERE "licenseNumber" IS NOT NULL) AS lic, count(*) AS users FROM "UserProfile"`
    );
    const x = r[0];
    // Recién migrado da 0 y 0: el Titular nombra co-titulares desde Usuarios y cada persona carga su matrícula.
    return pass(`${num(x?.co)} co-titulares; de ${num(x?.users)} usuarios, ${num(x?.lic)} con matrícula`);
  });

  // M24 (CF3b · foto de la persona): RUNBOOK «M24 en prod».
  await c.check("post.M24.objects", "M24", "M24: 3 columnas en UserProfile/Practitioner", () => present(tx, { columns: M24_COLUMNS }));
  await c.check("post.M24.columns", "M24", "M24: photoStorageKey text NULL; photoUpdatedAt timestamp NULL; showPhotoPublic boolean NOT NULL DEFAULT false", async () => {
    const r = await rows<{ n: string; t: string; nullable: string; d: string | null }>(
      tx,
      `SELECT table_name || '.' || column_name AS n, data_type AS t, is_nullable AS nullable, column_default AS d
         FROM information_schema.columns WHERE table_schema = 'public' AND (table_name || '.' || column_name) = ANY($1::text[])`,
      [...M24_COLUMNS]
    );
    const bad: string[] = [];
    for (const col of M24_COLUMNS) {
      const x = r.find((y) => y.n === col);
      const got = x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe";
      if (got !== M24_COLUMN_SHAPE[col]) bad.push(`${col}: ${got} (≠ ${M24_COLUMN_SHAPE[col]})`);
    }
    return bad.length === 0 ? pass("tipos, nulabilidad y DEFAULT como el SQL de M24") : fail(list(bad));
  });
  await c.check("post.M24.checks", "M24", "M24: 2 CHECK por nombre y con su definición exacta (clave bajo users/<id>/; clave y fecha juntas)", () =>
    allOf(
      () => constraintsByName(tx, M24_CHECKS, "c"),
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE contype = 'c' AND conrelid = to_regclass('public."UserProfile"') AND conname = ANY($1::text[])`,
          [...M24_CHECKS]
        );
        const bad = M24_CHECKS.filter((n) => r.find((x) => x.n === n)?.def !== M24_CHECK_DEFS[n]);
        return bad.length === 0
          ? pass("definiciones = las del SQL de M24")
          : fail(`definición distinta a la del repo (¿creado a mano?): ${list(bad)}`);
      }
    )
  );
  await c.check("post.M24.optIn", "M24", "M24: fotos subidas y profesionales que la publican (informativo)", async () => {
    const r = await rows<{ photos: unknown; users: unknown; pub: unknown; pracs: unknown }>(
      tx,
      `SELECT count(*) FILTER (WHERE "photoStorageKey" IS NOT NULL) AS photos, count(*) AS users,
              (SELECT count(*) FROM "Practitioner" WHERE "showPhotoPublic") AS pub, (SELECT count(*) FROM "Practitioner") AS pracs
         FROM "UserProfile"`
    );
    const x = r[0];
    // Recién migrado da 0 y 0: cada persona sube su foto y la publica por consultorio desde «Mi agenda».
    return pass(`de ${num(x?.users)} usuarios, ${num(x?.photos)} con foto; de ${num(x?.pracs)} profesionales, ${num(x?.pub)} la publican`);
  });

  // M25 (CF4 · versión de Service y avisos por persona): RUNBOOK «M25 en prod».
  await c.check("post.M25.objects", "M25", "M25: Service.updatedAt y UserPreferences.notificationPrefs", () => present(tx, { columns: M25_COLUMNS }));
  await c.check("post.M25.columns", "M25", "M25: updatedAt timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP y sin NULLs; notificationPrefs jsonb NULL", async () => {
    const r = await rows<{ n: string; t: string; nullable: string; d: string | null; prec: number | null }>(
      tx,
      `SELECT table_name || '.' || column_name AS n, data_type AS t, is_nullable AS nullable, column_default AS d,
              datetime_precision::int AS prec
         FROM information_schema.columns WHERE table_schema = 'public' AND (table_name || '.' || column_name) = ANY($1::text[])`,
      [...M25_COLUMNS]
    );
    const bad: string[] = [];
    for (const col of M25_COLUMNS) {
      const x = r.find((y) => y.n === col);
      const got = x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe";
      if (got !== M25_COLUMN_SHAPE[col]) bad.push(`${col}: ${got} (≠ ${M25_COLUMN_SHAPE[col]})`);
    }
    // Milisegundos como el resto de los DateTime de Prisma: el lock optimista de LU compara versiones al ms.
    const prec = r.find((y) => y.n === "Service.updatedAt")?.prec;
    if (prec != null && prec !== 3) bad.push(`Service.updatedAt: precisión ${prec} (≠ 3)`);
    if (bad.length > 0) return fail(list(bad));
    // NOT NULL ya lo garantiza, pero es lo que pide el runbook y cubre un ALTER hecho a mano sin el DEFAULT.
    const nulls = await scalar(tx, `SELECT count(*) AS n FROM "Service" WHERE "updatedAt" IS NULL`);
    const total = await scalar(tx, `SELECT count(*) AS n FROM "Service"`);
    return nulls === 0
      ? pass(`tipos, nulabilidad y DEFAULT como el SQL de M25; ${total} servicios, 0 con updatedAt NULL`)
      : fail(`${nulls} servicios con updatedAt NULL`);
  });
  await c.check("post.M25.checks", "M25", "M25: CHECK de notificationPrefs (NULL u objeto JSON) por nombre y con su definición exacta", () =>
    allOf(
      () => constraintsByName(tx, M25_CHECKS, "c"),
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE contype = 'c' AND conrelid = to_regclass('public."UserPreferences"') AND conname = ANY($1::text[])`,
          [...M25_CHECKS]
        );
        const bad = M25_CHECKS.filter((n) => r.find((x) => x.n === n)?.def !== M25_CHECK_DEFS[n]);
        return bad.length === 0
          ? pass("definición = la del SQL de M25")
          : fail(`definición distinta a la del repo (¿creado a mano?): ${list(bad)}`);
      }
    )
  );

  // M26 (CF5 · imputación de cobros online): RUNBOOK «M26 en prod». Definiciones EXACTAS (como M24/M25): un objeto
  // homónimo más laxo creado a mano pasaría un chequeo por nombre, y estos son los que impiden imputar a otro paciente.
  await c.check("post.M26.objects", "M26", "M26: 4 columnas imputed* en OnlineCharge", () => present(tx, { columns: M26_COLUMNS }));
  await c.check("post.M26.columns", "M26", "M26: imputedBookingId/imputedByUserId text NULL; imputedKind OnlineChargeKind NULL; imputedAt timestamp(3) NULL", async () => {
    const r = await rows<{ n: string; t: string; nullable: string; d: string | null; prec: number | null }>(
      tx,
      `SELECT table_name || '.' || column_name AS n, udt_name AS t, is_nullable AS nullable, column_default AS d,
              datetime_precision::int AS prec
         FROM information_schema.columns WHERE table_schema = 'public' AND (table_name || '.' || column_name) = ANY($1::text[])`,
      [...M26_COLUMNS]
    );
    const bad: string[] = [];
    for (const col of M26_COLUMNS) {
      const x = r.find((y) => y.n === col);
      const got = x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe";
      if (got !== M26_COLUMN_SHAPE[col]) bad.push(`${col}: ${got} (≠ ${M26_COLUMN_SHAPE[col]})`);
    }
    const prec = r.find((y) => y.n === "OnlineCharge.imputedAt")?.prec;
    if (prec != null && prec !== 3) bad.push(`OnlineCharge.imputedAt: precisión ${prec} (≠ 3)`);
    return bad.length === 0 ? pass("tipos, nulabilidad y sin DEFAULT, como el SQL de M26") : fail(list(bad));
  });
  await c.check("post.M26.checks", "M26", "M26: CHECK de imputación y de anulación (+ slot_blocked) por nombre y con su definición exacta", () =>
    allOf(
      () => constraintsByName(tx, M26_CHECKS, "c"),
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE contype = 'c' AND conrelid = to_regclass('public."OnlineCharge"') AND conname = ANY($1::text[])`,
          [...M26_CHECKS]
        );
        const bad = M26_CHECKS.filter((n) => r.find((x) => x.n === n)?.def !== M26_CHECK_DEFS[n]);
        return bad.length === 0 ? pass("definiciones = las del SQL de M26") : fail(`definición distinta a la del repo (¿creado a mano?): ${list(bad)}`);
      }
    )
  );
  await c.check("post.M26.fks", "M26", "M26: FK simple y compuesta (imputedBookingId, tenantId, patientId) → Booking, RESTRICT", () =>
    allOf(
      () => constraintsByName(tx, M26_FKS, "f"),
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE contype = 'f' AND conrelid = to_regclass('public."OnlineCharge"') AND conname = ANY($1::text[])`,
          [...M26_FKS]
        );
        const bad = M26_FKS.filter((n) => r.find((x) => x.n === n)?.def !== M26_FK_DEFS[n]);
        return bad.length === 0 ? pass("definiciones = las del SQL de M26") : fail(`definición distinta a la del repo: ${list(bad)}`);
      }
    )
  );
  await c.check("post.M26.index", "M26", "M26: OnlineCharge_imputedBookingId_idx parcial (WHERE NOT NULL) y válido", async () => {
    const r = await rows<{ def: string; v: boolean }>(
      tx,
      `SELECT pg_get_indexdef(i.indexrelid) AS def, i.indisvalid AS v FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
        WHERE c.relnamespace = 'public'::regnamespace AND c.relname = $1`,
      M26_INDEX
    );
    const x = r[0];
    if (!x) return fail(`no existe ${M26_INDEX}`);
    if (!x.v) return fail(`${M26_INDEX} quedó inválido (indisvalid = false)`);
    return x.def === M26_INDEX_DEF ? pass("parcial, válido y con la definición del SQL de M26") : fail(`definición distinta: ${x.def}`);
  });
  // El md5 de las 2 funciones ya no es el de M26: M28 las reemplazó (lo verifican post.md5.* y post.M28.functions).
  await c.check("post.M26.trigger", "M26", "M26: trigger de la seña AFTER UPDATE OF status, \"imputedBookingId\" + INVOKER/search_path", () =>
    allOf(
      async () => {
        const r = await rows<{ def: string }>(
          tx,
          `SELECT pg_get_triggerdef(oid) AS def FROM pg_trigger
            WHERE tgrelid = to_regclass('public."OnlineCharge"') AND tgname = 'OnlineCharge_sync_booking' AND NOT tgisinternal AND tgenabled <> 'D'`
        );
        return r[0]?.def === M26_TRIGGER_DEF
          ? pass(`OnlineCharge_sync_booking AFTER UPDATE OF status, "imputedBookingId"`)
          : fail(r[0] ? `definición distinta: ${r[0].def}` : "OnlineCharge_sync_booking no existe o está deshabilitado");
      },
      () => invokerWithSearchPath(tx, ["online_charge_guard", "online_charge_sync_booking"])
    )
  );
  await c.check("post.M26.imputed", "M26", "M26: cobros imputados y anulados por horario bloqueado (informativo)", async () => {
    const r = await rows<{ imp: unknown; blocked: unknown }>(
      tx,
      `SELECT count(*) FILTER (WHERE "imputedBookingId" IS NOT NULL) AS imp, count(*) FILTER (WHERE "cancelReason" = 'slot_blocked') AS blocked
         FROM "OnlineCharge"`
    );
    // Recién migrado da 0 y 0: imputar y anular por bloqueo los escribe el código de CF5 después del push.
    return pass(`${num(r[0]?.imp)} imputados · ${num(r[0]?.blocked)} anulados por horario bloqueado`);
  });

  // M27 (PP · portal del paciente): RUNBOOK «M27 en prod». Definiciones EXACTAS (como M24..M26).
  await c.check("post.M27.objects", "M27", "M27: 5 tablas, 12 columnas en Tenant/Patient/Booking y las funciones patient_exercise_share_guard() y pp_no_hard_delete()", () =>
    present(tx, { tables: M27_TABLES, columns: M27_COLUMNS, procs: M27_PROCS })
  );
  await c.check("post.M27.columns", "M27", "M27: las 12 columnas nuevas NULL y sin DEFAULT (int4/int2/text/timestamp(3)); Booking no se reescribió", async () => {
    const r = await rows<{ n: string; t: string; nullable: string; d: string | null; prec: number | null }>(
      tx,
      `SELECT table_name || '.' || column_name AS n, udt_name AS t, is_nullable AS nullable, column_default AS d,
              datetime_precision::int AS prec
         FROM information_schema.columns WHERE table_schema = 'public' AND (table_name || '.' || column_name) = ANY($1::text[])`,
      [...M27_COLUMNS]
    );
    const bad: string[] = [];
    for (const col of M27_COLUMNS) {
      const x = r.find((y) => y.n === col);
      const got = x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe";
      if (got !== M27_COLUMN_SHAPE[col]) bad.push(`${col}: ${got} (≠ ${M27_COLUMN_SHAPE[col]})`);
      if (x?.t === "timestamp" && x.prec !== 3) bad.push(`${col}: precisión ${x.prec} (≠ 3)`);
    }
    if (bad.length > 0) return fail(list(bad));
    // Informativo: recién migrado nadie las escribió (el código de PP las escribe después del push).
    const n = await rows<{ t: unknown; p: unknown; b: unknown }>(
      tx,
      `SELECT (SELECT count(*) FROM "Tenant" WHERE "portalCancelMinMinutes" IS NOT NULL OR "portalRescheduleMinMinutes" IS NOT NULL
                 OR "patientDayReminderHour" IS NOT NULL) AS t,
              (SELECT count(*) FROM "Patient" WHERE "selfCreatedAt" IS NOT NULL OR "addressLine" IS NOT NULL) AS p,
              (SELECT count(*) FROM "Booking" WHERE "patientDayReminderSentAt" IS NOT NULL OR "patientReminder24hSentAt" IS NOT NULL) AS b`
    );
    return pass(
      `tipos, nulabilidad y sin DEFAULT como el SQL de M27; con valor: ${num(n[0]?.t)} consultorios, ${num(n[0]?.p)} fichas, ${num(n[0]?.b)} turnos`
    );
  });
  await c.check("post.M27.checks", "M27", `M27: ${M27_CHECKS.length} CHECK por nombre y con su definición exacta`, () =>
    allOf(
      () => constraintsByName(tx, M27_CHECKS, "c"),
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`,
          [...M27_CHECKS]
        );
        const bad = M27_CHECKS.filter((n) => r.find((x) => x.n === n)?.def !== M27_CHECK_DEFS[n]);
        return bad.length === 0 ? pass("definiciones = las del SQL de M27") : fail(`definición distinta a la del repo (¿creado a mano?): ${list(bad)}`);
      }
    )
  );
  await c.check("post.M27.fks", "M27", "M27: 8 FK (2 compuestas a Patient(id, tenantId); Exercise RESTRICT) con su definición exacta", () =>
    allOf(
      () => constraintsByName(tx, M27_FKS, "f"),
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`,
          [...M27_FKS]
        );
        const bad = M27_FKS.filter((n) => r.find((x) => x.n === n)?.def !== M27_FK_DEFS[n]);
        return bad.length === 0 ? pass("definiciones = las del SQL de M27") : fail(`definición distinta a la del repo: ${list(bad)}`);
      }
    )
  );
  await c.check("post.M27.indexes", "M27", `M27: 4 parciales con su WHERE exacto (3 únicos) y los ${M27_INDEXES.length} índices válidos`, async () => {
    const r = await rows<{ n: string; def: string; v: boolean; u: boolean }>(
      tx,
      `SELECT c.relname AS n, pg_get_indexdef(i.indexrelid) AS def, i.indisvalid AS v, i.indisunique AS u
         FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
        WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[])`,
      [...M27_INDEXES]
    );
    const missing = M27_INDEXES.filter((n) => !r.find((x) => x.n === n && x.v));
    if (missing.length) return fail(`faltan o quedaron inválidos (indisvalid = false): ${list(missing)}`);
    const badDef = M27_PARTIALS.filter((n) => r.find((x) => x.n === n)?.def !== M27_PARTIAL_DEFS[n]);
    if (badDef.length) return fail(`parciales con otra definición: ${list(badDef)}`);
    const notUnique = M27_UNIQUE_PARTIALS.filter((n) => !r.find((x) => x.n === n)?.u);
    return notUnique.length ? fail(`no son únicos: ${list(notUnique)}`) : pass(`${M27_INDEXES.length} índices válidos; 4 parciales exactos, 3 únicos`);
  });
  await c.check("post.M27.trigger", "M27", "M27: trigger BEFORE INSERT OR UPDATE + md5 de patient_exercise_share_guard() + INVOKER/search_path", () =>
    allOf(
      async () => {
        const r = await rows<{ def: string }>(
          tx,
          `SELECT pg_get_triggerdef(oid) AS def FROM pg_trigger
            WHERE tgrelid = to_regclass('public."PatientExerciseShare"') AND tgname = $1 AND NOT tgisinternal AND tgenabled <> 'D'`,
          M27_TRIGGER
        );
        return r[0]?.def === M27_TRIGGER_DEF
          ? pass(`${M27_TRIGGER} BEFORE INSERT OR UPDATE`)
          : fail(r[0] ? `definición distinta: ${r[0].def}` : `${M27_TRIGGER} no existe o está deshabilitado`);
      },
      () => md5Check(tx, "patient_exercise_share_guard"),
      () => invokerWithSearchPath(tx, M27_PROCS)
    )
  );
  // D-PP-20 en la base: el DELETE directo de perfil, domicilios, compartidos y pedidos se rechaza (P0001); las cascadas
  // de RI pasan. Un trigger faltante o deshabilitado deja borrar datos del paciente sin rastro. Lista ACUMULADA
  // (`noHardDeleteTablesExpected`): con M36, PatientFile también (D-ARC-20; A.0 hallazgo 1 de CF6a: sin esto, M36 lo
  // hacía caer con «en tablas de más: PatientFile»).
  const noDeleteTables = noHardDeleteTablesExpected(ms);
  await c.check("post.M27.noHardDelete", "M27", `M27: BEFORE DELETE con pp_no_hard_delete() en las ${noDeleteTables.length} tablas (no en PortalOtpChallenge${noDeleteTables.includes("PatientFile") ? "; PatientFile por M36" : ""}) + md5`, () =>
    allOf(
      async () => {
        const r = await rows<{ t: string; def: string }>(
          tx,
          `SELECT c.relname AS t, pg_get_triggerdef(g.oid) AS def FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid
            WHERE c.relnamespace = 'public'::regnamespace AND NOT g.tgisinternal AND g.tgenabled <> 'D'
              AND g.tgfoid = to_regprocedure('public.pp_no_hard_delete()')`
        );
        const bad = noDeleteTables.filter((t) => !r.some((x) => x.t === t && x.def === m27NoDeleteTriggerDef(t)));
        const extra = r.filter((x) => !noDeleteTables.includes(x.t)).map((x) => x.t);
        if (bad.length) return fail(`falta o distinto (o deshabilitado): ${list(bad.map((t) => `${t}_no_hard_delete`))}`);
        return extra.length
          ? fail(`en tablas de más: ${list(extra)}`)
          : pass(`${noDeleteTables.length} triggers BEFORE DELETE: ${noDeleteTables.join(", ")}`);
      },
      () => md5Check(tx, "pp_no_hard_delete")
    )
  );
  await c.check("post.M27.rls", "M27", "M27: RLS ENABLE + FORCE; 3 SERVICE_ONLY sin policies, 2 con la de tenant", () =>
    rlsAndPolicies(tx, {
      ...Object.fromEntries(M27_SERVICE_ONLY.map((t) => [t, [] as string[]])),
      PatientExerciseShare: ["PatientExerciseShare_tenant_isolation:ALL"],
      PortalLinkRequest: ["PortalLinkRequest_tenant_isolation:ALL"],
    })
  );
  await c.check("post.M27.rows", "M27", "M27: filas en las tablas nuevas (informativo: nacen vacías)", async () => {
    const r = await rows<{ t: string; n: unknown }>(
      tx,
      M27_TABLES.map((t) => `SELECT '${t}' AS t, count(*) AS n FROM "${t}"`).join(" UNION ALL ")
    );
    return pass(list(M27_TABLES.map((t) => `${t}: ${num(r.find((x) => x.t === t)?.n)}`), 5));
  });

  // M28 (PP · cobro por plan): RUNBOOK «M28 en prod». Definiciones EXACTAS (como M24..M27).
  await c.check("post.M28.objects", "M28", "M28: OnlineChargeAllocation, 3 columnas y las 6 funciones", () =>
    present(tx, { tables: [M28_TABLE], columns: M28_COLUMNS, procs: M28_PROCS })
  );
  // Enmienda P0-3 de CF6b: con M38 aplicada la asignación tiene 13 columnas (`chargeId` nullable + `depositId`).
  const m38Applied = ms.applied.has(migrationName("M38"));
  const allocShape = m28AllocColumnShape(m38Applied);
  await c.check("post.M28.columns", "M28", `M28: planPaymentMode text NOT NULL DEFAULT 'PER_BOOKING' (solo catálogo), paymentMode/programId text NULL y las ${Object.keys(allocShape).length} de la tabla${m38Applied ? " (con M38)" : ""}`, async () => {
    const r = await rows<{ n: string; t: string; nullable: string; d: string | null; prec: number | null }>(
      tx,
      `SELECT table_name || '.' || column_name AS n, udt_name AS t, is_nullable AS nullable, column_default AS d,
              datetime_precision::int AS prec
         FROM information_schema.columns
        WHERE table_schema = 'public' AND ((table_name || '.' || column_name) = ANY($1::text[]) OR table_name = $2)`,
      [...M28_COLUMNS],
      M28_TABLE
    );
    const bad: string[] = [];
    for (const col of M28_COLUMNS) {
      const x = r.find((y) => y.n === col);
      const got = x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe";
      if (got !== M28_COLUMN_SHAPE[col]) bad.push(`${col}: ${got} (≠ ${M28_COLUMN_SHAPE[col]})`);
    }
    const alloc = r.filter((y) => y.n.startsWith(`${M28_TABLE}.`));
    for (const [col, want] of Object.entries(allocShape)) {
      const x = alloc.find((y) => y.n === `${M28_TABLE}.${col}`);
      const got = x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe";
      if (got !== want) bad.push(`${M28_TABLE}.${col}: ${got} (≠ ${want})`);
      if (x?.t === "timestamp" && x.prec !== 3) bad.push(`${M28_TABLE}.${col}: precisión ${x.prec} (≠ 3)`);
    }
    if (alloc.length !== Object.keys(allocShape).length) {
      bad.push(`${M28_TABLE}: ${alloc.length} columnas (≠ ${Object.keys(allocShape).length})`);
    }
    if (bad.length > 0) return fail(list(bad));
    // Informativo: el DEFAULT constante quedó en el catálogo (atthasmissing) y la tabla no se reescribió; una reescritura
    // posterior (VACUUM FULL, otro ALTER) lo pone en false sin que sea un error.
    const m = await rows<{ missing: boolean | null; n: unknown }>(
      tx,
      `SELECT (SELECT a.atthasmissing FROM pg_attribute a WHERE a.attrelid = to_regclass('public."BookingPaymentPolicy"')
                AND a.attname = 'planPaymentMode') AS missing,
              (SELECT count(*) FROM "BookingPaymentPolicy" WHERE "planPaymentMode" <> 'PER_BOOKING') AS n`
    );
    return pass(
      `tipos, nulabilidad y DEFAULT como el SQL de M28; DEFAULT solo de catálogo: ${m[0]?.missing ? "sí" : "no (la tabla se reescribió después)"}; ` +
        `${num(m[0]?.n)} consultorios con otro modo`
    );
  });
  await c.check("post.M28.checks", "M28", `M28: ${M28_CHECKS.length} CHECK por nombre y con su definición exacta`, () =>
    allOf(
      () => constraintsByName(tx, M28_CHECKS, "c"),
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`,
          [...M28_CHECKS]
        );
        const bad = M28_CHECKS.filter((n) => r.find((x) => x.n === n)?.def !== M28_CHECK_DEFS[n]);
        return bad.length === 0 ? pass("definiciones = las del SQL de M28") : fail(`definición distinta a la del repo (¿creado a mano?): ${list(bad)}`);
      }
    )
  );
  await c.check("post.M28.fks", "M28", `M28: ${M28_FKS.length} FK (6 compuestas por consultorio y paciente) con su definición exacta`, () =>
    allOf(
      () => constraintsByName(tx, M28_FKS, "f"),
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`,
          [...M28_FKS]
        );
        const bad = M28_FKS.filter((n) => r.find((x) => x.n === n)?.def !== M28_FK_DEFS[n]);
        return bad.length === 0 ? pass("definiciones = las del SQL de M28") : fail(`definición distinta a la del repo: ${list(bad)}`);
      }
    )
  );
  await c.check("post.M28.indexes", "M28", `M28: 2 parciales con su WHERE exacto (1 único) y los ${M28_INDEXES.length} índices válidos`, async () => {
    const r = await rows<{ n: string; def: string; v: boolean; u: boolean }>(
      tx,
      `SELECT c.relname AS n, pg_get_indexdef(i.indexrelid) AS def, i.indisvalid AS v, i.indisunique AS u
         FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
        WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[])`,
      [...M28_INDEXES]
    );
    const missing = M28_INDEXES.filter((n) => !r.find((x) => x.n === n && x.v));
    if (missing.length) return fail(`faltan o quedaron inválidos (indisvalid = false): ${list(missing)}`);
    const badDef = M28_PARTIALS.filter((n) => r.find((x) => x.n === n)?.def !== M28_PARTIAL_DEFS[n]);
    if (badDef.length) return fail(`parciales con otra definición: ${list(badDef)}`);
    return r.find((x) => x.n === "OnlineCharge_programId_live_link_key")?.u
      ? pass(`${M28_INDEXES.length} índices válidos; 2 parciales exactos, el del link vivo único`)
      : fail("OnlineCharge_programId_live_link_key no es único: dos links vivos del mismo plan cobrarían dos veces");
  });
  await c.check("post.M28.triggers", "M28", "M28: 3 triggers de la asignación con su definición exacta; los de OnlineCharge siguen siendo 3", () =>
    allOf(
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT tgname AS n, pg_get_triggerdef(oid) AS def FROM pg_trigger
            WHERE tgrelid = to_regclass('public."OnlineChargeAllocation"') AND NOT tgisinternal AND tgenabled <> 'D'`
        );
        const bad = M28_TRIGGERS.filter((n) => r.find((x) => x.n === n)?.def !== M28_TRIGGER_DEFS[n]);
        if (bad.length) return fail(`faltan, deshabilitados o distintos: ${list(bad)}`);
        return r.length === M28_TRIGGERS.length ? pass(`${M28_TRIGGERS.join(", ")}`) : fail(`${r.length} triggers (≠ ${M28_TRIGGERS.length})`);
      },
      () => triggers(tx, "OnlineCharge", ["OnlineCharge_guard", "OnlineCharge_no_truncate", "OnlineCharge_sync_booking"])
    )
  );
  await c.check("post.M28.functions", "M28", "M28: md5 de las 6 funciones (4 nuevas + las 2 de OnlineCharge reemplazadas) + INVOKER/search_path", () =>
    allOf(
      ...M28_PROCS.map((p) => () => md5Check(tx, p)),
      () => invokerWithSearchPath(tx, M28_PROCS)
    )
  );
  await c.check("post.M28.rls", "M28", "M28: OnlineChargeAllocation con RLS ENABLE + FORCE y la policy de tenant", () =>
    rlsAndPolicies(tx, { [M28_TABLE]: ["OnlineChargeAllocation_tenant_isolation:ALL"] })
  );
  // Ningún turno quedó con «lo cobrado de antemano» distinto de la fórmula única (con 0 asignaciones = la de M26).
  await c.check("post.M28.depositDrift", "M28", "M28: onlineDepositCents = booking_online_deposit_total() en todos los turnos (tiene que dar 0)", async () => {
    return depositDriftCheck(tx);
  });
  await c.check("post.M28.rows", "M28", "M28: asignaciones, pagos del plan y planes con modo propio (informativo: recién migrado da 0)", async () => {
    const r = await rows<{ a: unknown; c: unknown; p: unknown }>(
      tx,
      `SELECT (SELECT count(*) FROM "OnlineChargeAllocation") AS a,
              (SELECT count(*) FROM "OnlineCharge" WHERE "programId" IS NOT NULL) AS c,
              (SELECT count(*) FROM "TreatmentProgram" WHERE "paymentMode" IS NOT NULL) AS p`
    );
    return pass(`${num(r[0]?.a)} asignaciones · ${num(r[0]?.c)} pagos del plan · ${num(r[0]?.p)} planes con modo propio`);
  });
  // M30 (BC1 · importar pacientes): RUNBOOK «M30 en prod». Definiciones EXACTAS (como M24..M28).
  await c.check("post.M30.objects", "M30", "M30: PatientImportBatch, PatientImportRow, 8 columnas en Patient y las 3 funciones", () =>
    present(tx, { tables: M30_TABLES, columns: M30_COLUMNS, procs: M30_PROCS })
  );
  // CF6d M40: `PatientImportRow` suma `note` y `PatientImportRow_note_check` → las dos filas acumulan (molde M28/M38, P0-3).
  const m40Applied = ms.applied.has(migrationName("M40"));
  await c.check("post.M30.columns", "M30", `M30: las 8 columnas de Patient (DEFAULT constante, solo catálogo) y las de las 2 tablas${m40Applied ? " (PatientImportRow con la nota de M40)" : ""}`, () =>
    m30ColumnsCheck(tx, m40Applied)
  );
  await c.check("post.M30.checks", "M30", `M30: ${M30_CHECKS.length} CHECK por nombre y con su definición exacta${m40Applied ? " (+1 de M40 en PatientImportRow)" : ""}`, () =>
    m30ChecksCheck(tx, m40Applied)
  );
  await c.check("post.M30.fks", "M30", `M30: ${M30_FKS.length} FK (3 compuestas por consultorio) con su definición exacta`, () =>
    allOf(
      () => constraintsByName(tx, M30_FKS, "f"),
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`,
          [...M30_FKS]
        );
        const bad = M30_FKS.filter((n) => r.find((x) => x.n === n)?.def !== M30_FK_DEFS[n]);
        return bad.length === 0 ? pass("definiciones = las del SQL de M30") : fail(`definición distinta a la del repo: ${list(bad)}`);
      }
    )
  );
  await c.check("post.M30.indexes", "M30", `M30: el de expresión y 4 parciales con su definición exacta (3 únicos) y los ${M30_INDEXES.length} índices válidos`, async () => {
    const r = await rows<{ n: string; def: string; v: boolean; u: boolean }>(
      tx,
      `SELECT c.relname AS n, pg_get_indexdef(i.indexrelid) AS def, i.indisvalid AS v, i.indisunique AS u
         FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
        WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[])`,
      [...M30_INDEXES]
    );
    const missing = M30_INDEXES.filter((n) => !r.find((x) => x.n === n && x.v));
    if (missing.length) return fail(`faltan o quedaron inválidos (indisvalid = false): ${list(missing)}`);
    const badDef = M30_PARTIALS.filter((n) => r.find((x) => x.n === n)?.def !== M30_PARTIAL_DEFS[n]);
    if (badDef.length) return fail(`con otra definición: ${list(badDef)}`);
    const notUnique = M30_UNIQUE_PARTIALS.filter((n) => !r.find((x) => x.n === n)?.u);
    if (notUnique.length) return fail(`no son únicos: ${list(notUnique)}`);
    const contactUnique = r.filter((x) => (x.n === "Patient_tenantId_email_idx" || x.n === "Patient_tenantId_phone_idx") && x.u);
    return contactUnique.length
      ? fail(`${list(contactUnique.map((x) => x.n))} es ÚNICO: email y teléfono no deben serlo (C-IMP8)`)
      : pass(`${M30_INDEXES.length} índices válidos; 5 de expresión/parciales exactos, 3 únicos`);
  });
  await c.check("post.M30.droppedKeys", "M30", "M30: Patient_tenantId_email_key y _phone_key ya no existen (decisión 3 de Martin)", async () => {
    const r = await rows<{ n: string }>(
      tx,
      `SELECT relname AS n FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = ANY($1::text[]) ORDER BY 1`,
      [...M30_DROPPED_KEYS]
    );
    return r.length === 0
      ? pass("los 2 únicos se borraron: email y teléfono repetidos entre fichas se aceptan")
      : fail(`siguen existiendo: ${list(r.map((x) => x.n))} (¿re-creados a mano?)`);
  });
  await c.check("post.M30.triggers", "M30", "M30: Patient_import_guard (BEFORE UPDATE OF …) y Booking_import_autoassign (AFTER INSERT OR UPDATE OF \"patientId\") exactos y habilitados", async () => {
    const r = await rows<{ n: string; def: string }>(
      tx,
      `SELECT tgname AS n, pg_get_triggerdef(oid) AS def FROM pg_trigger
        WHERE tgrelid IN (to_regclass('public."Patient"'), to_regclass('public."Booking"')) AND NOT tgisinternal
          AND tgenabled <> 'D' AND tgname = ANY($1::text[])`,
      [...M30_TRIGGERS]
    );
    const bad = M30_TRIGGERS.filter((n) => r.find((x) => x.n === n)?.def !== M30_TRIGGER_DEFS[n]);
    return bad.length === 0 ? pass(M30_TRIGGERS.join(", ")) : fail(`faltan, deshabilitados o distintos: ${list(bad)}`);
  });
  await c.check("post.M30.functions", "M30", "M30: md5 de las 3 funciones; patient_dni_norm IMMUTABLE; las 2 del trigger INVOKER con search_path fijo", () =>
    allOf(
      ...M30_PROCS.map((p) => () => md5Check(tx, p)),
      () => invokerWithSearchPath(tx, ["patient_import_guard", "booking_import_autoassign"]),
      async () => {
        const r = await rows<{ vol: string; secdef: boolean }>(
          tx,
          `SELECT provolatile::text AS vol, prosecdef AS secdef FROM pg_proc
            WHERE pronamespace = 'public'::regnamespace AND proname = 'patient_dni_norm'`
        );
        // Un índice de expresión exige IMMUTABLE; SECURITY DEFINER no tiene sentido para una función pura.
        return r.length === 1 && r[0].vol === "i" && !r[0].secdef
          ? pass("patient_dni_norm IMMUTABLE, INVOKER")
          : fail(`patient_dni_norm: ${r.length} definiciones, volatilidad ${r[0]?.vol ?? "?"}, secdef ${r[0]?.secdef ?? "?"}`);
      }
    )
  );
  await c.check("post.M30.rls", "M30", "M30: PatientImportBatch y PatientImportRow con RLS ENABLE + FORCE y la policy de tenant", () =>
    rlsAndPolicies(tx, {
      PatientImportBatch: ["PatientImportBatch_tenant_isolation:ALL"],
      PatientImportRow: ["PatientImportRow_tenant_isolation:ALL"],
    })
  );
  await c.check("post.M30.rows", "M30", "M30: lotes, filas y fichas importadas / con la marca / con motivo (informativo: recién migrado da 0)", async () => {
    const r = await rows<{ b: unknown; r: unknown; i: unknown; f: unknown; a: unknown }>(
      tx,
      `SELECT (SELECT count(*) FROM "PatientImportBatch") AS b, (SELECT count(*) FROM "PatientImportRow") AS r,
              (SELECT count(*) FROM "Patient" WHERE "importBatchId" IS NOT NULL) AS i,
              (SELECT count(*) FROM "Patient" WHERE "autoAssignOnFirstBooking") AS f,
              (SELECT count(*) FROM "Patient" WHERE "archivedReason" IS NOT NULL) AS a`
    );
    const x = r[0];
    return pass(
      `${num(x?.b)} lotes · ${num(x?.r)} filas · ${num(x?.i)} fichas importadas · ${num(x?.f)} con la marca · ${num(x?.a)} con motivo de archivo`
    );
  });

  // M31 (F1 · ejercicios con imágenes y link público): RUNBOOK «M31 en prod». Definiciones EXACTAS (como M24..M30).
  await c.check("post.M31.objects", "M31", "M31: ExerciseImage y las 7 columnas de Exercise / PatientExerciseShare", () =>
    present(tx, { tables: [M31_TABLE], columns: M31_COLUMNS })
  );
  await c.check("post.M31.columns", "M31", "M31: las 7 columnas (Exercise.updatedAt NOT NULL DEFAULT, solo catálogo) y las 13 de ExerciseImage", async () => {
    const r = await rows<{ n: string; t: string; nullable: string; d: string | null; prec: number | null }>(
      tx,
      `SELECT table_name || '.' || column_name AS n, udt_name AS t, is_nullable AS nullable, column_default AS d,
              datetime_precision::int AS prec
         FROM information_schema.columns
        WHERE table_schema = 'public' AND ((table_name || '.' || column_name) = ANY($1::text[]) OR table_name = $2)`,
      [...M31_COLUMNS],
      M31_TABLE
    );
    const bad: string[] = [];
    const shape = (x: (typeof r)[number] | undefined) => (x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe");
    for (const col of M31_COLUMNS) {
      const x = r.find((y) => y.n === col);
      if (shape(x) !== M31_COLUMN_SHAPE[col]) bad.push(`${col}: ${shape(x)} (≠ ${M31_COLUMN_SHAPE[col]})`);
      if (x?.t === "timestamp" && x.prec !== 3) bad.push(`${col}: precisión ${x.prec} (≠ 3)`);
    }
    const got = r.filter((y) => y.n.startsWith(`${M31_TABLE}.`));
    for (const [col, w] of Object.entries(M31_TABLE_COLUMN_SHAPE)) {
      const x = got.find((y) => y.n === `${M31_TABLE}.${col}`);
      if (shape(x) !== w) bad.push(`${M31_TABLE}.${col}: ${shape(x)} (≠ ${w})`);
      if (x?.t === "timestamp" && x.prec !== 3) bad.push(`${M31_TABLE}.${col}: precisión ${x.prec} (≠ 3)`);
    }
    if (got.length !== Object.keys(M31_TABLE_COLUMN_SHAPE).length) {
      bad.push(`${M31_TABLE}: ${got.length} columnas (≠ ${Object.keys(M31_TABLE_COLUMN_SHAPE).length})`);
    }
    if (bad.length > 0) return fail(list(bad));
    // Informativo: el DEFAULT estable quedó en el catálogo (atthasmissing) y Exercise no se reescribió; una reescritura
    // posterior (VACUUM FULL, otro ALTER) lo pone en false sin que sea un error. Ninguna fila sin versión.
    const m = await rows<{ missing: boolean | null; n: unknown }>(
      tx,
      `SELECT (SELECT a.atthasmissing FROM pg_attribute a WHERE a.attrelid = to_regclass('public."Exercise"')
                AND a.attname = 'updatedAt') AS missing,
              (SELECT count(*) FROM "Exercise" WHERE "updatedAt" IS NULL) AS n`
    );
    if (num(m[0]?.n) > 0) return fail(`${num(m[0]?.n)} ejercicios con updatedAt NULL (la columna es NOT NULL: ¿se cambió a mano?)`);
    return pass(`tipos, nulabilidad y DEFAULT como el SQL de M31; DEFAULT solo de catálogo: ${m[0]?.missing ? "sí" : "no (Exercise se reescribió después)"}`);
  });
  await c.check("post.M31.checks", "M31", `M31: ${M31_CHECKS.length} CHECK por nombre y con su definición exacta`, () =>
    allOf(
      () => constraintsByName(tx, M31_CHECKS, "c"),
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`,
          [...M31_CHECKS]
        );
        const bad = M31_CHECKS.filter((n) => r.find((x) => x.n === n)?.def !== M31_CHECK_DEFS[n]);
        return bad.length === 0 ? pass("definiciones = las del SQL de M31") : fail(`definición distinta a la del repo (¿creado a mano?): ${list(bad)}`);
      },
      async () => {
        // Ninguno de más en la tabla nueva (uno creado a mano con otro nombre no lo vería el chequeo por nombre).
        const want = M31_CHECKS.filter((n) => n.startsWith(`${M31_TABLE}_`)).length;
        const v = await checkCount(tx, [M31_TABLE], want);
        return v.status === "PASS" ? pass(`${M31_TABLE} con sus ${want} CHECK y ninguno de más`) : v;
      }
    )
  );
  await c.check("post.M31.fks", "M31", `M31: ${M31_FKS.length} FK (la compuesta a Exercise(id, tenantId)) con su definición exacta`, () =>
    allOf(
      () => constraintsByName(tx, M31_FKS, "f"),
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`,
          [...M31_FKS]
        );
        const bad = M31_FKS.filter((n) => r.find((x) => x.n === n)?.def !== M31_FK_DEFS[n]);
        return bad.length === 0 ? pass("definiciones = las del SQL de M31") : fail(`definición distinta a la del repo: ${list(bad)}`);
      }
    )
  );
  await c.check("post.M31.indexes", "M31", `M31: los ${M31_INDEXES.length} índices válidos y exactos (4 únicos) y el de posición DEFERRABLE INITIALLY DEFERRED`, async () => {
    const r = await rows<{ n: string; def: string; v: boolean; u: boolean }>(
      tx,
      `SELECT c.relname AS n, pg_get_indexdef(i.indexrelid) AS def, i.indisvalid AS v, i.indisunique AS u
         FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
        WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[])`,
      [...M31_INDEXES]
    );
    const missing = M31_INDEXES.filter((n) => !r.find((x) => x.n === n && x.v));
    if (missing.length) return fail(`faltan o quedaron inválidos (indisvalid = false): ${list(missing)}`);
    const badDef = M31_INDEXES.filter((n) => r.find((x) => x.n === n)?.def !== M31_INDEX_DEFS[n]);
    if (badDef.length) return fail(`con otra definición: ${list(badDef)}`);
    const notUnique = M31_UNIQUE_INDEXES.filter((n) => !r.find((x) => x.n === n)?.u);
    if (notUnique.length) return fail(`no son únicos: ${list(notUnique)}`);
    // Sin DEFERRABLE, el reorden de C-EJ2 (permutar posiciones en una tx) falla con 23505 en la primera sentencia.
    const d = await rows<{ t: string; def: string; d: boolean; dd: boolean }>(
      tx,
      `SELECT contype::text AS t, pg_get_constraintdef(oid) AS def, condeferrable AS d, condeferred AS dd FROM pg_constraint
        WHERE connamespace = 'public'::regnamespace AND conname = $1`,
      M31_DEFERRABLE
    );
    const x = d[0];
    if (!x || x.t !== "u" || !x.d || !x.dd || x.def !== M31_DEFERRABLE_DEF) {
      return fail(`${M31_DEFERRABLE} no es la constraint UNIQUE DEFERRABLE INITIALLY DEFERRED (${x ? x.def : "no existe"})`);
    }
    return pass(`${M31_INDEXES.length} índices válidos y exactos, 4 únicos; ${M31_DEFERRABLE} ${M31_DEFERRABLE_DEF.replace(/^UNIQUE \([^)]*\) /, "")}`);
  });
  await c.check("post.M31.rls", "M31", "M31: ExerciseImage con RLS ENABLE + FORCE y la policy de tenant", () =>
    rlsAndPolicies(tx, { [M31_TABLE]: ["ExerciseImage_tenant_isolation:ALL"] })
  );
  await c.check("post.M31.rows", "M31", "M31: totales (= pre.M31.counts) e imágenes, defaults, peso/descanso y links (informativo: recién migrado, 0)", async () => {
    // Informativo. Los totales se comparaban con los del `pre.M31.counts` (podado en CF6a Paso 0: M31 ya aplicada).
    const r = await rows<{ te: unknown; ts: unknown; i: unknown; e: unknown; p: unknown; l: unknown }>(
      tx,
      `SELECT (SELECT count(*) FROM "Exercise") AS te, (SELECT count(*) FROM "PatientExerciseShare") AS ts,
              (SELECT count(*) FROM "ExerciseImage") AS i,
              (SELECT count(*) FROM "Exercise" WHERE "defaultWeightGrams" IS NOT NULL OR "defaultRestSeconds" IS NOT NULL) AS e,
              (SELECT count(*) FROM "PatientExerciseShare" WHERE "weightGrams" IS NOT NULL OR "restSeconds" IS NOT NULL) AS p,
              (SELECT count(*) FROM "PatientExerciseShare" WHERE "publicCode" IS NOT NULL) AS l`
    );
    const x = r[0];
    return pass(
      `${num(x?.te)} ejercicios · ${num(x?.ts)} compartidos · ${num(x?.i)} imágenes · ${num(x?.e)} ejercicios con peso/descanso por defecto · ${num(x?.p)} compartidos con peso/descanso · ${num(x?.l)} links públicos`
    );
  });
  // M32 (BC2 · HC por registro): RUNBOOK «M32 en prod». Definiciones EXACTAS (como M24..M31) y los backfills fila por fila.
  await c.check("post.M32.objects", "M32", "M32: ClinicalAccessGrant, PatientClinicalSummary, las 7 columnas y las 2 funciones", () =>
    present(tx, { tables: M32_TABLES, columns: M32_COLUMNS, procs: M32_PROCS })
  );
  await c.check("post.M32.columns", "M32", "M32: las 7 columnas de PatientFile / Session (NULL, sin DEFAULT) y las de las 2 tablas", async () => {
    const r = await rows<{ n: string; t: string; nullable: string; d: string | null; prec: number | null }>(
      tx,
      `SELECT table_name || '.' || column_name AS n, udt_name AS t, is_nullable AS nullable, column_default AS d,
              datetime_precision::int AS prec
         FROM information_schema.columns
        WHERE table_schema = 'public' AND ((table_name || '.' || column_name) = ANY($1::text[]) OR table_name = ANY($2::text[]))`,
      [...M32_COLUMNS],
      [...M32_TABLES]
    );
    const bad: string[] = [];
    const shape = (x: (typeof r)[number] | undefined) => (x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe");
    for (const col of M32_COLUMNS) {
      const x = r.find((y) => y.n === col);
      if (shape(x) !== M32_COLUMN_SHAPE[col]) bad.push(`${col}: ${shape(x)} (≠ ${M32_COLUMN_SHAPE[col]})`);
      if (x?.t === "timestamp" && x.prec !== 3) bad.push(`${col}: precisión ${x.prec} (≠ 3)`);
    }
    for (const t of M32_TABLES) {
      const want = M32_TABLE_COLUMN_SHAPE[t];
      const got = r.filter((y) => y.n.startsWith(`${t}.`));
      for (const [col, w] of Object.entries(want)) {
        const x = got.find((y) => y.n === `${t}.${col}`);
        if (shape(x) !== w) bad.push(`${t}.${col}: ${shape(x)} (≠ ${w})`);
        if (x?.t === "timestamp" && x.prec !== 3) bad.push(`${t}.${col}: precisión ${x.prec} (≠ 3)`);
      }
      if (got.length !== Object.keys(want).length) bad.push(`${t}: ${got.length} columnas (≠ ${Object.keys(want).length})`);
    }
    return bad.length === 0 ? pass("tipos, nulabilidad y DEFAULT como el SQL de M32") : fail(list(bad));
  });
  await c.check("post.M32.checks", "M32", `M32: ${M32_CHECKS.length} CHECK por nombre y con su definición exacta (incluido el de F1)`, () =>
    allOf(
      () => constraintsByName(tx, M32_CHECKS, "c"),
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`,
          [...M32_CHECKS]
        );
        const bad = M32_CHECKS.filter((n) => r.find((x) => x.n === n)?.def !== M32_CHECK_DEFS[n]);
        return bad.length === 0 ? pass("definiciones = las del SQL de M32") : fail(`definición distinta a la del repo (¿creado a mano?): ${list(bad)}`);
      },
      async () => {
        // Ninguno de más en las 2 tablas nuevas (uno creado a mano con otro nombre no lo vería el chequeo por nombre).
        const want = M32_CHECKS.filter((n) => M32_TABLES.some((t) => n.startsWith(`${t}_`))).length;
        const v = await checkCount(tx, M32_TABLES, want);
        return v.status === "PASS" ? pass(`las 2 tablas con sus ${want} CHECK y ninguno de más`) : v;
      }
    )
  );
  await c.check("post.M32.fks", "M32", `M32: ${M32_FKS.length} FK (las compuestas por consultorio y paciente) con su definición exacta`, () =>
    allOf(
      () => constraintsByName(tx, M32_FKS, "f"),
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`,
          [...M32_FKS]
        );
        const bad = M32_FKS.filter((n) => r.find((x) => x.n === n)?.def !== M32_FK_DEFS[n]);
        return bad.length === 0 ? pass("definiciones = las del SQL de M32") : fail(`definición distinta a la del repo: ${list(bad)}`);
      }
    )
  );
  await c.check("post.M32.indexes", "M32", `M32: los ${M32_INDEXES.length} índices válidos y exactos (${M32_UNIQUE_INDEXES.length} únicos, 8 parciales)`, async () => {
    const r = await rows<{ n: string; def: string; v: boolean; u: boolean }>(
      tx,
      `SELECT c.relname AS n, pg_get_indexdef(i.indexrelid) AS def, i.indisvalid AS v, i.indisunique AS u
         FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
        WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[])`,
      [...M32_INDEXES]
    );
    const missing = M32_INDEXES.filter((n) => !r.find((x) => x.n === n && x.v));
    if (missing.length) return fail(`faltan o quedaron inválidos (indisvalid = false): ${list(missing)}`);
    const badDef = M32_INDEXES.filter((n) => r.find((x) => x.n === n)?.def !== M32_INDEX_DEFS[n]);
    if (badDef.length) return fail(`con otra definición: ${list(badDef)}`);
    const notUnique = M32_UNIQUE_INDEXES.filter((n) => !r.find((x) => x.n === n)?.u);
    if (notUnique.length) return fail(`no son únicos: ${list(notUnique)}`);
    // Ninguno de más en las tablas nuevas (un índice a mano no lo vería el chequeo por nombre).
    const extra = await rows<{ n: string }>(
      tx,
      `SELECT indexname AS n FROM pg_indexes WHERE schemaname = 'public' AND tablename = ANY($1::text[]) AND indexname <> ALL($2::text[])`,
      [...M32_TABLES],
      [...M32_INDEXES]
    );
    if (extra.length) return fail(`índices de más en las tablas nuevas: ${list(extra.map((x) => x.n))}`);
    const partial = M32_INDEXES.filter((n) => M32_INDEX_DEFS[n].includes(" WHERE ")).length;
    return pass(`${M32_INDEXES.length} índices válidos y exactos; ${M32_UNIQUE_INDEXES.length} únicos; ${partial} parciales (drift aceptado)`);
  });
  await c.check("post.M32.triggers", "M32", "M32: ClinicalAccessGrant_guard / _no_truncate y Session_clinical_guard exactos y habilitados", async () => {
    const r = await rows<{ n: string; def: string }>(
      tx,
      `SELECT tgname AS n, pg_get_triggerdef(oid) AS def FROM pg_trigger
        WHERE tgrelid IN (to_regclass('public."ClinicalAccessGrant"'), to_regclass('public."Session"')) AND NOT tgisinternal
          AND tgenabled <> 'D' AND tgname = ANY($1::text[])`,
      [...M32_TRIGGERS]
    );
    const bad = M32_TRIGGERS.filter((n) => r.find((x) => x.n === n)?.def !== M32_TRIGGER_DEFS[n]);
    return bad.length === 0 ? pass(M32_TRIGGERS.join(", ")) : fail(`faltan, deshabilitados o distintos: ${list(bad)}`);
  });
  await c.check("post.M32.functions", "M32", "M32: md5 de las 2 funciones; INVOKER con search_path fijo", () =>
    allOf(...M32_PROCS.map((p) => () => md5Check(tx, p)), () => invokerWithSearchPath(tx, M32_PROCS))
  );
  await c.check("post.M32.rls", "M32", "M32: ClinicalAccessGrant y PatientClinicalSummary con RLS ENABLE + FORCE y la policy de tenant", () =>
    rlsAndPolicies(tx, {
      ClinicalAccessGrant: ["ClinicalAccessGrant_tenant_isolation:ALL"],
      PatientClinicalSummary: ["PatientClinicalSummary_tenant_isolation:ALL"],
    })
  );
  await c.check("post.M32.revokedWithCode", "M32", "M32 (F1): 0 compartidos revocados con link y el CHECK validado", async () => {
    const [r] = await rows<{ n: unknown; v: boolean | null }>(
      tx,
      `SELECT (SELECT count(*) FROM "PatientExerciseShare" WHERE "revokedAt" IS NOT NULL AND "publicCode" IS NOT NULL) AS n,
              (SELECT convalidated FROM pg_constraint WHERE connamespace = 'public'::regnamespace
                  AND conname = 'PatientExerciseShare_revoked_no_code_check') AS v`
    );
    if (r?.v !== true) return fail("PatientExerciseShare_revoked_no_code_check no existe o no está validado");
    return num(r?.n) === 0 ? pass("0 · CHECK validado") : fail(`${num(r?.n)} revocados con link (¿el CHECK se creó NOT VALID a mano?)`);
  });
  // Backfills G1..G4: de UN solo uso (comparan contra lo que existía en el instante del deploy; A.0 hallazgo 3 de CF6). Con
  // prod viva derivan (fichas editadas, sesiones nuevas) y darían FAIL falso: SKIP con el sello del push. `m32BackfillCheck`
  // sigue exportada para [HCR-MIG14] (ROLLBACK).
  c.add("post.M32.backfill", "M32", "M32: backfills G1..G4 fila por fila y PatientShare intacta", skip(BACKFILL_SEAL));
  // M33 (BC3 · cargos por ausencia + 4B): RUNBOOK «M33 en prod». Definiciones EXACTAS (como M24..M32), los dos triggers de
  // Booking, el rastro de cierre coherente, el backfill 4B (SKIP con sello desde CF6a) y la seña sin tocar.
  await c.check("post.M33.objects", "M33", "M33: PractitionerBookingPolicy, AbsenceFeeRule, BookingFee, las 10 columnas y las 3 funciones", () =>
    present(tx, { tables: M33_TABLES, columns: M33_COLUMNS, procs: M33_PROCS })
  );
  await c.check("post.M33.columns", "M33", "M33: las 10 columnas de Booking / OnlineCharge (NULL, sin DEFAULT) y las de las 3 tablas", async () => {
    const r = await rows<{ n: string; t: string; nullable: string; d: string | null; prec: number | null }>(
      tx,
      `SELECT table_name || '.' || column_name AS n, udt_name AS t, is_nullable AS nullable, column_default AS d,
              datetime_precision::int AS prec
         FROM information_schema.columns
        WHERE table_schema = 'public' AND ((table_name || '.' || column_name) = ANY($1::text[]) OR table_name = ANY($2::text[]))`,
      [...M33_COLUMNS],
      [...M33_TABLES]
    );
    const bad: string[] = [];
    const shape = (x: (typeof r)[number] | undefined) => (x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe");
    for (const col of M33_COLUMNS) {
      const x = r.find((y) => y.n === col);
      if (shape(x) !== M33_COLUMN_SHAPE[col]) bad.push(`${col}: ${shape(x)} (≠ ${M33_COLUMN_SHAPE[col]})`);
      if (x?.t === "timestamp" && x.prec !== 3) bad.push(`${col}: precisión ${x.prec} (≠ 3)`);
    }
    // Enmienda P0-3 de CF6b: con M38 aplicada BookingFee tiene `ruleId` nullable y `planRuleId` (24 columnas).
    const tableShape = m33TableColumnShape(m38Applied);
    for (const t of M33_TABLES) {
      const want = tableShape[t];
      const got = r.filter((y) => y.n.startsWith(`${t}.`));
      for (const [col, w] of Object.entries(want)) {
        const x = got.find((y) => y.n === `${t}.${col}`);
        if (shape(x) !== w) bad.push(`${t}.${col}: ${shape(x)} (≠ ${w})`);
        if (x?.t === "timestamp" && x.prec !== 3) bad.push(`${t}.${col}: precisión ${x.prec} (≠ 3)`);
      }
      if (got.length !== Object.keys(want).length) bad.push(`${t}: ${got.length} columnas (≠ ${Object.keys(want).length})`);
    }
    return bad.length === 0 ? pass("tipos, nulabilidad y DEFAULT como el SQL de M33") : fail(list(bad));
  });
  await c.check("post.M33.checks", "M33", `M33: ${M33_CHECKS.length} CHECK por nombre y con su definición exacta`, () =>
    allOf(
      () => constraintsByName(tx, M33_CHECKS, "c"),
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`,
          [...M33_CHECKS]
        );
        const bad = M33_CHECKS.filter((n) => r.find((x) => x.n === n)?.def !== M33_CHECK_DEFS[n]);
        return bad.length === 0 ? pass("definiciones = las del SQL de M33") : fail(`definición distinta a la del repo (¿creado a mano?): ${list(bad)}`);
      },
      async () => {
        // Ninguno de más en las 3 tablas nuevas (uno creado a mano con otro nombre no lo vería el chequeo por nombre). Con
        // M38 aplicada, BookingFee suma BookingFee_rule_source_check (enmienda P0-3; su definición la exige post.M38.checks).
        const want = M33_CHECKS.filter((n) => M33_TABLES.some((t) => n.startsWith(`${t}_`))).length + (m38Applied ? 1 : 0);
        const v = await checkCount(tx, M33_TABLES, want);
        return v.status === "PASS" ? pass(`las 3 tablas con sus ${want} CHECK y ninguno de más${m38Applied ? " (+1 de M38 en BookingFee)" : ""}`) : v;
      }
    )
  );
  await c.check("post.M33.fks", "M33", `M33: ${M33_FKS.length} FK (las compuestas por consultorio y paciente) con su definición exacta`, () =>
    allOf(
      () => constraintsByName(tx, M33_FKS, "f"),
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`,
          [...M33_FKS]
        );
        const bad = M33_FKS.filter((n) => r.find((x) => x.n === n)?.def !== M33_FK_DEFS[n]);
        return bad.length === 0 ? pass("definiciones = las del SQL de M33") : fail(`definición distinta a la del repo: ${list(bad)}`);
      }
    )
  );
  await c.check("post.M33.indexes", "M33", `M33: los ${M33_INDEXES.length} índices válidos y exactos (${M33_UNIQUE_INDEXES.length} únicos, 9 parciales)`, async () => {
    const r = await rows<{ n: string; def: string; v: boolean; u: boolean }>(
      tx,
      `SELECT c.relname AS n, pg_get_indexdef(i.indexrelid) AS def, i.indisvalid AS v, i.indisunique AS u
         FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
        WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[])`,
      [...M33_INDEXES]
    );
    const missing = M33_INDEXES.filter((n) => !r.find((x) => x.n === n && x.v));
    if (missing.length) return fail(`faltan o quedaron inválidos (indisvalid = false): ${list(missing)}`);
    const badDef = M33_INDEXES.filter((n) => r.find((x) => x.n === n)?.def !== M33_INDEX_DEFS[n]);
    if (badDef.length) return fail(`con otra definición: ${list(badDef)}`);
    const notUnique = M33_UNIQUE_INDEXES.filter((n) => !r.find((x) => x.n === n)?.u);
    if (notUnique.length) return fail(`no son únicos: ${list(notUnique)}`);
    const extra = await rows<{ n: string }>(
      tx,
      `SELECT indexname AS n FROM pg_indexes WHERE schemaname = 'public' AND tablename = ANY($1::text[]) AND indexname <> ALL($2::text[])`,
      [...M33_TABLES],
      // Enmienda P0-3 de CF6b: con M38 aplicada, BookingFee suma su parcial de la FK a la regla del plan (exacto en post.M38.indexes).
      [...M33_INDEXES, ...(m38Applied ? ["BookingFee_planRuleId_idx"] : [])]
    );
    if (extra.length) return fail(`índices de más en las tablas nuevas: ${list(extra.map((x) => x.n))}`);
    const partial = M33_INDEXES.filter((n) => M33_INDEX_DEFS[n].includes(" WHERE ")).length;
    return pass(`${M33_INDEXES.length} índices válidos y exactos; ${M33_UNIQUE_INDEXES.length} únicos; ${partial} parciales (drift aceptado)`);
  });
  await c.check("post.M33.triggers", "M33", "M33: Booking_close_stamp (con WHEN), AbsenceFeeRule_guard / _no_truncate y BookingFee_guard / _no_truncate exactos y habilitados", async () => {
    const r = await rows<{ n: string; def: string }>(
      tx,
      `SELECT tgname AS n, pg_get_triggerdef(oid) AS def FROM pg_trigger
        WHERE tgrelid IN (to_regclass('public."Booking"'), to_regclass('public."AbsenceFeeRule"'), to_regclass('public."BookingFee"'))
          AND NOT tgisinternal AND tgenabled <> 'D' AND tgname = ANY($1::text[])`,
      [...M33_TRIGGERS]
    );
    const bad = M33_TRIGGERS.filter((n) => r.find((x) => x.n === n)?.def !== M33_TRIGGER_DEFS[n]);
    return bad.length === 0 ? pass(M33_TRIGGERS.join(", ")) : fail(`faltan, deshabilitados o distintos: ${list(bad)}`);
  });
  // §G-2: los triggers de Booking (BEFORE del rastro, AFTER de la auto-asignación y, con M33b, el BEFORE que rechaza un
  // «Import deshecho») no comparten columnas con efectos; ZA los revisa juntos y el post exige EXACTAMENTE la lista acumulada
  // (`bookingTriggersExpected`: tres desde el push del 16-nov, cuatro con M36) y el WHEN del de M33.
  await c.check("post.M33.bookingTriggers", "M33", "M33: Booking tiene exactamente Booking_close_stamp y Booking_import_autoassign (+ Booking_reject_import_undone con M33b y Booking_reject_import_undone_reopen con M36); el de M33 con WHEN", () =>
    allOf(
      () => triggers(tx, "Booking", bookingTriggersExpected(ms)),
      async () => {
        const r = await rows<{ def: string }>(
          tx,
          `SELECT pg_get_triggerdef(oid) AS def FROM pg_trigger WHERE tgrelid = to_regclass('public."Booking"') AND tgname = 'Booking_close_stamp'`
        );
        return / FOR EACH ROW WHEN \(/.test(r[0]?.def ?? "")
          ? pass("Booking_close_stamp BEFORE UPDATE OF status + rastro, con WHEN (el resync del webhook no lo dispara)")
          : fail("Booking_close_stamp sin WHEN: dispararía en cada UPDATE de esas columnas");
      }
    )
  );
  await c.check("post.M33.functions", "M33", "M33: md5 de las 3 funciones nuevas y de online_charge_guard reemplazada; INVOKER con search_path fijo", () =>
    allOf(
      ...[...M33_PROCS, "online_charge_guard" as const].map((p) => () => md5Check(tx, p)),
      () => invokerWithSearchPath(tx, [...M33_PROCS, "online_charge_guard"])
    )
  );
  await c.check("post.M33.rls", "M33", "M33: las 3 tablas nuevas con RLS ENABLE + FORCE y la policy de tenant", () =>
    rlsAndPolicies(tx, {
      PractitionerBookingPolicy: ["PractitionerBookingPolicy_tenant_isolation:ALL"],
      AbsenceFeeRule: ["AbsenceFeeRule_tenant_isolation:ALL"],
      BookingFee: ["BookingFee_tenant_isolation:ALL"],
    })
  );
  // El trigger y el CHECK lo garantizan; esto confirma que nadie lo creó NOT VALID ni lo deshabilitó antes de escribir.
  await c.check("post.M33.closeTrail", "M33", "M33: turnos con rastro de cierre que no corresponde a su estado (tiene que dar 0)", async () => {
    const r = await rows<{ id: string }>(
      tx,
      `SELECT id FROM "Booking"
        WHERE ("status" <> 'CANCELLED' AND ("cancelledAt" IS NOT NULL OR "cancelSource" IS NOT NULL))
           OR ("status" <> 'NO_SHOW' AND "noShowAt" IS NOT NULL)
        ORDER BY id LIMIT 11`
    );
    return r.length === 0
      ? pass("0")
      : fail(`${r.length > 10 ? "más de 10" : r.length} turnos (ids: ${list(r.slice(0, 10).map((x) => x.id), 10)})`);
  });
  // Backfill 4B: de UN solo uso, como el de M32 (la 4B de la app marca turnos sin evento de 3A). SKIP con el sello;
  // `m33F2BackfillCheck` sigue exportada para [AUS-MIG10]/[AUS-MIG13] (ROLLBACK).
  c.add("post.M33.f2Backfill", "M33", "M33 · 4B: cada turno «A cargo de la OS» sale del audit de 3A", skip(BACKFILL_SEAL));
  // Reemplazar el guard no tocó la seña: la fórmula de M28 sigue dando onlineDepositCents en todos los turnos.
  await c.check("post.M33.depositDrift", "M33", "M33: onlineDepositCents = booking_online_deposit_total() en todos los turnos (tiene que dar 0)", () =>
    depositDriftCheck(tx)
  );

  // M34 + M35 (BC4 · Archivados): RUNBOOK «M34+M35 en prod». Definiciones EXACTAS (como M24..M33): las 25 columnas, los 7
  // CHECK, los 4 parciales nuevos y los 4 viejos ausentes, el VALIDATE de Booking, los invariantes «archivado ⇒ apagado»,
  // 0 choques entre vivos y Booking sin triggers nuevos.
  await c.check("post.M34.objects", "M34", "M34: las 25 columnas existen", () => present(tx, { columns: M34_COLUMNS }));
  await c.check("post.M34.columns", "M34", "M34: las 25 columnas TEXT / TIMESTAMP(3), NULL, sin DEFAULT", async () => {
    const r = await rows<{ n: string; t: string; nullable: string; d: string | null; prec: number | null }>(
      tx,
      `SELECT table_name || '.' || column_name AS n, udt_name AS t, is_nullable AS nullable, column_default AS d,
              datetime_precision::int AS prec
         FROM information_schema.columns
        WHERE table_schema = 'public' AND (table_name || '.' || column_name) = ANY($1::text[])`,
      [...M34_COLUMNS]
    );
    const bad: string[] = [];
    const shape = (x: (typeof r)[number] | undefined) => (x ? `${x.t} ${x.nullable} ${x.d ?? "-"}` : "no existe");
    for (const col of M34_COLUMNS) {
      const x = r.find((y) => y.n === col);
      if (shape(x) !== M34_COLUMN_SHAPE[col]) bad.push(`${col}: ${shape(x)} (≠ ${M34_COLUMN_SHAPE[col]})`);
      if (x?.t === "timestamp" && x.prec !== 3) bad.push(`${col}: precisión ${x.prec} (≠ 3)`);
    }
    return bad.length === 0 ? pass("tipos, nulabilidad y DEFAULT como el SQL de M34") : fail(list(bad));
  });
  await c.check("post.M34.checks", "M34", `M34: ${M34_CHECKS.length} CHECK por nombre, validados y con su definición exacta`, () =>
    allOf(
      () => constraintsByName(tx, M34_CHECKS, "c"),
      async () => {
        const r = await rows<{ n: string; def: string }>(
          tx,
          `SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`,
          [...M34_CHECKS]
        );
        const bad = M34_CHECKS.filter((n) => r.find((x) => x.n === n)?.def !== M34_CHECK_DEFS[n]);
        return bad.length === 0 ? pass("definiciones = las del SQL de M34") : fail(`definición distinta a la del repo (¿creado a mano?): ${list(bad)}`);
      }
    )
  );
  // BC4 no suma triggers: la lista es la de M33 (acumulada con el tercero de M33b y el cuarto de M36 si está aplicada).
  await c.check("post.M34.bookingTriggers", "M34", "M34/M35: Booking sigue con exactamente Booking_close_stamp y Booking_import_autoassign (+ Booking_reject_import_undone con M33b y Booking_reject_import_undone_reopen con M36)", () =>
    triggers(tx, "Booking", bookingTriggersExpected(ms))
  );
  await c.check("post.M35.uniques", "M35", "M35: los 4 únicos parciales válidos y exactos; los 4 totales de antes no existen", async () => {
    const r = await rows<{ n: string; def: string; v: boolean; u: boolean }>(
      tx,
      `SELECT c.relname AS n, pg_get_indexdef(i.indexrelid) AS def, i.indisvalid AS v, i.indisunique AS u
         FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
        WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[])`,
      [...M35_UNIQUES, ...M35_DROPPED_NAMES]
    );
    const bad: string[] = [];
    for (const n of M35_UNIQUES) {
      const x = r.find((y) => y.n === n);
      if (!x || !x.v) bad.push(`${n} falta o quedó inválido`);
      else if (x.def !== M35_NEW_UNIQUES[n]) bad.push(`${n} con otra definición`);
      else if (!x.u) bad.push(`${n} no es único`);
    }
    const still = M35_DROPPED_NAMES.filter((n) => r.some((y) => y.n === n));
    if (still.length) bad.push(`siguen existiendo: ${still.join(", ")}`);
    return bad.length === 0 ? pass("4 parciales únicos exactos (drift aceptado); los 4 totales borrados") : fail(list(bad));
  });
  await c.check("post.M35.validated", "M35", "M35: Booking_archived_check convalidado", async () => {
    const r = await rows<{ v: boolean }>(
      tx,
      `SELECT convalidated AS v FROM pg_constraint WHERE conname = 'Booking_archived_check' AND conrelid = to_regclass('public."Booking"')`
    );
    if (r.length !== 1) return fail("Booking_archived_check no existe");
    return r[0].v ? pass("convalidated = true") : fail("sigue NOT VALID: el VALIDATE de M35 no corrió");
  });
  await c.check("post.M35.invariants", "M35", "M35: archivados que no están apagados (Booking ≠ CANCELLED, OS activa o Particular, miembro o cuenta habilitados; tiene que dar 0)", async () => {
    const [r] = await rows<{ b: unknown; i: unknown; m: unknown; u: unknown }>(
      tx,
      `SELECT (SELECT count(*) FROM "Booking" WHERE "archivedAt" IS NOT NULL AND "status" <> 'CANCELLED') AS b,
              (SELECT count(*) FROM "Insurer" WHERE "archivedAt" IS NOT NULL AND ("active" OR "isParticular")) AS i,
              (SELECT count(*) FROM "Membership" WHERE "archivedAt" IS NOT NULL AND "disabledAt" IS NULL) AS m,
              (SELECT count(*) FROM "UserProfile" WHERE "archivedAt" IS NOT NULL AND "disabledAt" IS NULL) AS u`
    );
    const parts = { turnos: num(r?.b), "obras sociales": num(r?.i), miembros: num(r?.m), cuentas: num(r?.u) };
    const total = Object.values(parts).reduce((a, n) => a + n, 0);
    return total === 0
      ? pass("0")
      : fail(Object.entries(parts).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${k}`).join(" · ") + " (¿un CHECK deshabilitado o NOT VALID?)");
  });
  await c.check("post.M35.collisions", "M35", "M35: choques entre vivos en los 4 únicos nuevos (tiene que dar 0)", () =>
    m35CollisionsCheck(tx, { archivedColumn: true })
  );

  // M33b (CZ · RUNBOOK «M33b en prod»): definiciones EXACTAS, como M30..M35. El índice válido y con su definición, los 3
  // triggers habilitados con su WHEN y el md5 de las 2 funciones (INVOKER con search_path fijo). Que Booking tenga
  // exactamente los tres lo exigen `post.M33.bookingTriggers` y `post.M34.bookingTriggers` (lista acumulada).
  await c.check("post.M33b.objects", "M33b", "M33b: PatientImportRow_batchId_resultPatientId_idx válido y exacto; las 2 funciones existen", () =>
    allOf(
      () => present(tx, { procs: M33B_PROCS }),
      async () => {
        const r = await rows<{ n: string; def: string; v: boolean }>(
          tx,
          `SELECT c.relname AS n, pg_get_indexdef(i.indexrelid) AS def, i.indisvalid AS v
             FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
            WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[])`,
          [...M33B_INDEXES]
        );
        const bad = M33B_INDEXES.filter((n) => {
          const x = r.find((y) => y.n === n);
          return !x || !x.v || x.def !== M33B_INDEX_DEFS[n];
        });
        return bad.length === 0 ? pass("índice válido y con la definición del SQL de M33b") : fail(`falta, quedó inválido o con otra definición: ${list(bad)}`);
      }
    )
  );
  await c.check("post.M33b.triggers", "M33b", "M33b: Booking_reject_import_undone, PatientFile_author_guard y PatientClinicalSummary_author_guard exactos (con WHEN) y habilitados", async () => {
    const r = await rows<{ n: string; def: string }>(
      tx,
      `SELECT tgname AS n, pg_get_triggerdef(oid) AS def FROM pg_trigger
        WHERE tgrelid IN (to_regclass('public."Booking"'), to_regclass('public."PatientFile"'), to_regclass('public."PatientClinicalSummary"'))
          AND NOT tgisinternal AND tgenabled <> 'D' AND tgname = ANY($1::text[])`,
      [...M33B_TRIGGERS]
    );
    const bad = M33B_TRIGGERS.filter((n) => r.find((x) => x.n === n)?.def !== M33B_TRIGGER_DEFS[n]);
    return bad.length === 0
      ? pass(`${M33B_TRIGGERS.join(", ")} (cada uno con su WHEN)`)
      : fail(`faltan, deshabilitados o distintos (¿sin WHEN?): ${list(bad)}`);
  });
  await c.check("post.M33b.functions", "M33b", "M33b: md5 de booking_reject_import_undone() y clinical_author_immutable_guard(); INVOKER con search_path fijo", () =>
    allOf(...M33B_PROCS.map((p) => () => md5Check(tx, p)), () => invokerWithSearchPath(tx, M33B_PROCS))
  );

  // M36 (CF6a · GD-MIG; RUNBOOK «M36 en prod»): definiciones EXACTAS, como M33b. La función nueva con su md5 (INVOKER con
  // search_path fijo), los 2 triggers habilitados con su definición (el WHEN de la reapertura incluido) y PatientFile con
  // exactamente los 2. Que Booking tenga los 4 lo exigen `post.M33.bookingTriggers` / `post.M34.bookingTriggers`, y que
  // pp_no_hard_delete() esté en las 5 tablas, `post.M27.noHardDelete` (listas acumuladas). M27 y M33b no cambian: sus md5
  // los siguen exigiendo `post.M27.noHardDelete` y `post.M33b.functions`.
  await c.check("post.M36.functions", "M36", "M36: md5 de booking_reject_import_undone_reopen(); INVOKER con search_path fijo", () =>
    allOf(...M36_PROCS.map((p) => () => md5Check(tx, p)), () => invokerWithSearchPath(tx, M36_PROCS))
  );
  await c.check("post.M36.triggers", "M36", "M36: PatientFile_no_hard_delete y Booking_reject_import_undone_reopen exactos (con WHEN) y habilitados", async () => {
    const r = await rows<{ n: string; def: string }>(
      tx,
      `SELECT tgname AS n, pg_get_triggerdef(oid) AS def FROM pg_trigger
        WHERE tgrelid IN (to_regclass('public."Booking"'), to_regclass('public."PatientFile"'))
          AND NOT tgisinternal AND tgenabled <> 'D' AND tgname = ANY($1::text[])`,
      [...M36_TRIGGERS]
    );
    const bad = M36_TRIGGERS.filter((n) => r.find((x) => x.n === n)?.def !== M36_TRIGGER_DEFS[n]);
    return bad.length === 0
      ? pass(`${M36_TRIGGERS.join(", ")} (el de Booking con el WHEN de la reapertura)`)
      : fail(`faltan, deshabilitados o distintos (¿sin WHEN?): ${list(bad)}`);
  });
  await c.check("post.M36.patientFileTriggers", "M36", "M36: PatientFile tiene exactamente PatientFile_author_guard (M33b) y PatientFile_no_hard_delete", () =>
    triggers(tx, "PatientFile", M36_PATIENT_FILE_TRIGGERS_AFTER)
  );

  // M37 (CF6a · EJP-MIG; RUNBOOK «M37 en prod»): definiciones EXACTAS. La columna con su DEFAULT, el CHECK convalidado con
  // su definición (y Exercise sin CHECK de más), la RLS igual que en el `--pre` (M37 no la toca: la visibilidad por usuario
  // vive en la app) y, informativo, cuántos hay de cada valor (recién migrado: 0 AUTHOR).
  await c.check("post.M37.columns", "M37", "M37: Exercise.audience text NOT NULL DEFAULT 'TENANT'", () => m37ColumnsCheck(tx));
  await c.check("post.M37.checks", "M37", "M37: Exercise_audience_check validado y con su definición exacta; Exercise sin CHECK de más", () =>
    m37ChecksCheck(tx)
  );
  await c.check("post.M37.rls", "M37", "M37: Exercise con ENABLE + FORCE, exercise_read / exercise_write como en el --pre y sin triggers", () =>
    m37ExerciseRlsCheck(tx)
  );
  await c.check("post.M37.audience", "M37", "M37 (informativo): ejercicios por audiencia (recién migrado, 0 AUTHOR)", () => m37AudienceCheck(tx));

  // M38 (CF6b · PSM-MIG; RUNBOOK «M38 en prod»): definiciones EXACTAS, como M33. Las 3 funciones reemplazadas también las
  // exigen `post.M28.functions` y `post.M33.functions` (con EXPECTED_MD5 ya en los md5 nuevos); las formas de M28/M33 que M38
  // cambia las acumulan `post.M28.columns`, `post.M33.columns/checks/indexes` (enmienda P0-3).
  await c.check("post.M38.objects", "M38", "M38: PlanPolicyRule, PlanDeposit, las 3 columnas nuevas y las 5 funciones", () =>
    present(tx, { tables: M38_TABLES, columns: M38_COLUMNS, procs: M38_PROCS })
  );
  await c.check("post.M38.columns", "M38", "M38: las 3 columnas nuevas, ruleId / chargeId relajadas a NULL y las columnas de las 2 tablas", () => m38ColumnsCheck(tx));
  await c.check("post.M38.checks", "M38", `M38: ${M38_CHECKS.length} CHECK validados con su definición exacta; las 2 tablas sin CHECK de más`, () => m38ChecksCheck(tx));
  await c.check("post.M38.fks", "M38", `M38: ${M38_FKS.length} FK (8 compuestas) con su definición exacta`, () => m38FksCheck(tx));
  await c.check("post.M38.indexes", "M38", `M38: los ${M38_INDEXES.length} índices válidos y exactos (8 parciales con su WHERE)`, () => m38IndexesCheck(tx));
  await c.check("post.M38.triggers", "M38", "M38: PlanPolicyRule_guard / _no_truncate y PlanDeposit_guard / _no_truncate exactos y habilitados", () => m38TriggersCheck(tx));
  await c.check("post.M38.rls", "M38", "M38: PlanPolicyRule y PlanDeposit con RLS ENABLE + FORCE y la policy de tenant", () => m38RlsCheck(tx));
  await c.check("post.M38.md5", "M38", "M38: md5 de las 2 funciones nuevas y las 3 reemplazadas (INVOKER, search_path fijo); las 4 que no toca, intactas", () =>
    m38Md5Check(tx)
  );
  await c.check("post.M38.depositDrift", "M38", "M38: onlineDepositCents = booking_online_deposit_total() en todos los turnos (tiene que dar 0)", () =>
    depositDriftCheck(tx)
  );
  await c.check("post.M38.sources", "M38", "M38: cargos y asignaciones con exactamente una regla / fuente (y cuántas usan las del plan, informativo)", () =>
    m38SourcesCheck(tx)
  );

  // M39 (CF6c · SUP-MIG; RUNBOOK «M39 en prod»): definiciones EXACTAS, como M38. 6 CHECK (P0C-2), la PK y 5 índices con el
  // WHERE de los 3 parciales, el guard con su md5 y sus 2 triggers, SERVICE_ONLY (ENABLE + FORCE, cero policies) y
  // pp_no_hard_delete() intacta (M39 dice no tocarla; su md5 lo exigen también `post.M27.noHardDelete` y `pre.M36.targets`).
  await c.check("post.M39.objects", "M39", "M39: PatientErasureRequest con sus 22 columnas exactas y la FK a SupportThread (RESTRICT)", () => m39ObjectsCheck(tx));
  await c.check("post.M39.checks", "M39", `M39: ${M39_CHECKS.length} CHECK validados con su definición exacta y ninguno de más`, () => m39ChecksCheck(tx));
  await c.check("post.M39.indexes", "M39", `M39: la PK y ${M39_INDEXES.length - 1} índices válidos y exactos (3 únicos parciales con su WHERE)`, () =>
    m39IndexesCheck(tx)
  );
  await c.check("post.M39.guard", "M39", "M39: md5 de patient_erasure_request_guard() (INVOKER, search_path fijo) y sus 2 triggers exactos", () =>
    m39GuardCheck(tx)
  );
  await c.check("post.M39.rls", "M39", "M39: PatientErasureRequest con RLS ENABLE + FORCE y CERO policies (SERVICE_ONLY)", () => m39RlsCheck(tx));
  await c.check("post.M39.ppNoHardDelete", "M39", "M39: pp_no_hard_delete() sin cambios (md5 de M27)", () => md5Check(tx, "pp_no_hard_delete"));

  // M40 (CF6d · QF-MIG; RUNBOOK «M40 en prod»): definiciones EXACTAS, como M37. Las 4 columnas (sin FK), los 3 CHECK y el
  // parcial; que PatientImportRow tenga 22 columnas y 8 CHECK lo acumulan `post.M30.columns` / `post.M30.checks`.
  await c.check("post.M40.columns", "M40", "M40: Patient.officeNote / officeNoteUpdatedAt / officeNoteUpdatedByUserId y PatientImportRow.note, NULL sin DEFAULT; sin FK", () =>
    m40ColumnsCheck(tx)
  );
  await c.check("post.M40.checks", "M40", `M40: ${M40_CHECKS.length} CHECK validados con su definición exacta`, () => m40ChecksCheck(tx));
  await c.check("post.M40.index", "M40", "M40: PatientImportRow_tenantId_resultPatientId_applied_idx válido, no único y exacto (con su WHERE)", () =>
    m40IndexCheck(tx)
  );
  await c.check("post.M40.rows", "M40", "M40 (informativo): fichas con nota del consultorio y filas del import con nota (recién migrado, 0)", () =>
    m40RowsCheck(tx)
  );

  // M41 · M42 · M42b (GA corrida 6 · C6-MIG; RUNBOOK «M41 en prod», «M42 en prod» y «M42b en prod»): definiciones EXACTAS,
  // como M38/M39. `legacyGap` y los `rows` / `seed` (valores) son informativos.
  await c.check("post.M41.objects", "M41", "M41: SaasOfferConfig y SaasOfferChange con sus columnas exactas, la FK a SaasPlanConfig (RESTRICT) y sus 4 índices", () =>
    m41ObjectsCheck(tx)
  );
  await c.check("post.M41.checks", "M41", `M41: ${M41_CHECKS.length} CHECK validados con su definición exacta y ninguno de más`, () => m41ChecksCheck(tx));
  await c.check("post.M41.guard", "M41", "M41: md5 de saas_offer_change_guard() (INVOKER, search_path fijo) y sus 2 triggers exactos", () => m41GuardCheck(tx));
  await c.check("post.M41.rls", "M41", "M41: ENABLE + FORCE; SaasOfferConfig solo SELECT USING (true) (GLOBAL_READONLY), SaasOfferChange sin policies (SERVICE_ONLY)", () =>
    m41RlsCheck(tx)
  );
  await c.check("post.M41.seed", "M41", "M41: una sola fila 'default' en SaasOfferConfig (los valores, informativos)", () => m41SeedCheck(tx));
  await c.check("post.M42.objects", "M42", "M42: TenantSite, TenantSiteGrant, TenantSiteImage con sus columnas exactas, Location.arrivalNote / SupportThread.topic y las 3 FK", () =>
    m42ObjectsCheck(tx)
  );
  await c.check("post.M42.checks", "M42", `M42: ${M42_CHECKS.length} CHECK validados con su definición exacta; las tablas nuevas sin CHECK de más${m42cApplied ? " (el de temas, ensanchado por M42c)" : ""}`, () =>
    m42ChecksCheck(tx, m42cApplied)
  );
  await c.check("post.M42.indexes", "M42", `M42: ${M42_INDEXES.length} índices válidos y exactos (2 únicos parciales con su WHERE)`, () => m42IndexesCheck(tx));
  await c.check("post.M42.rls", "M42", "M42: ENABLE + FORCE; TenantSite / TenantSiteImage con la policy de tenant, TenantSiteGrant solo SELECT", () => m42RlsCheck(tx));
  await c.check("post.M42.legacy", "M42", "M42: todo consultorio publicado antes de M42 con su otorgamiento LEGACY (D-GA-5) y ninguno de más", () => m42LegacyCheck(tx));
  await c.check("post.M42.legacyGap", "M42", "M42 (informativo, solo justo después del deploy): consultorios que publicaron después de M42 sin otorgamiento", () =>
    m42LegacyGapCheck(tx)
  );
  await c.check("post.M42.rows", "M42", "M42 (informativo): filas en TenantSite, TenantSiteImage, tickets con tema y otorgamientos", () => m42RowsCheck(tx));
  await c.check("post.M42b.column", "M42b", "M42b: UserProfile.sessionsValidAfter timestamptz NULL sin DEFAULT; sin CHECK, índice ni FK", () => m42bColumnCheck(tx));
  await c.check("post.M42b.rows", "M42b", "M42b (informativo): cuentas con corte de sesiones (recién migrado, 0)", () => m42bRowsCheck(tx));
  // M42c (GA WA2 · WA2-MIG; RUNBOOK «M42c en prod»): definiciones EXACTAS, como M41/M42. `rows` es informativo.
  await c.check("post.M42c.columns", "M42c", "M42c: WhatsAppAccount.practitionerId / coexistence / autoReplyMessage y Tenant.waConsentDefault* con su forma exacta", () =>
    m42cColumnsCheck(tx)
  );
  await c.check("post.M42c.indexes", "M42c", `M42c: los ${Object.keys(M42C_INDEX_DEFS).length} índices de WhatsAppAccount exactos (2 parciales nuevos, phone/waba intactos) y ${M42C_OLD_INDEX} ausente`, () =>
    m42cIndexesCheck(tx)
  );
  await c.check("post.M42c.checks", "M42c", `M42c: ${M42C_CHECKS.length} CHECK validados con su definición exacta (SupportThread_topic_check con WITHDRAWAL y CANCELLATION)`, () =>
    m42cChecksCheck(tx)
  );
  await c.check("post.M42c.fk", "M42c", "M42c: WhatsAppAccount_practitioner_tenant_fkey (practitionerId, tenantId) → Practitioner ON DELETE RESTRICT, convalidada", () =>
    m42cFkCheck(tx)
  );
  await c.check("post.M42c.enums", "M42c", "M42c: WhatsAppTemplateKey y WhatsAppMessageKind con BOOKING_CANCELLED y BOOKINGS_CANCELLED al final", () => m42cEnumsCheck(tx));
  await c.check("post.M42c.rls", "M42c", "M42c: sin RLS nueva; WhatsAppAccount y WhatsAppMessage ENABLE + FORCE con su policy de solo lectura", () => m42cRlsCheck(tx));
  await c.check("post.M42c.rows", "M42c", "M42c (informativo): cuentas por alcance, coexistencia, consentimiento por defecto, avisos de cancelación y tickets de LEGC", () =>
    m42cRowsCheck(tx)
  );
  // M42d (GA WA2 · PRC-MIG; RUNBOOK «M42d en prod»): lo publicado = lo decidido (24 y 29-nov), con el rastro de Plataforma. Un valor
  // distinto con historial ajeno (Plataforma lo cambió) es WARN, no FAIL.
  await c.check("post.M42d.prices", "M42d", `M42d: precios de lista ${M42D_PLANS.map((p) => `${p} ${M42D_PRICES[p]}`).join(" · ")} centavos, con su historial`, () =>
    m42dPricesPostCheck(tx)
  );
  await c.check("post.M42d.offer", "M42d", `M42d: etapa «anual» prendida y oferta lanzamiento hasta el ${M42D_LAUNCH_ENDS_ON}`, () => m42dOfferPostCheck(tx));
  await c.check("post.M42d.trial", "M42d", `M42d: prueba de Individual de ${M42D_TRIAL.to} días`, () => m42dTrialPostCheck(tx));
  await c.check("post.M42d.audit", "M42d", "M42d: cada cambio con su auditoría de Plataforma (m42d:<id>, source M42d) y ninguna suelta", () => m42dAuditPostCheck(tx));
  await c.check("post.M42d.noPending", "M42d", "M42d (aviso): ningún cambio programado sin aplicar que pise lo publicado", () => m42dNoPendingPostCheck(tx));
  // M42e (hotfix del 29-nov, HF-MIG; RUNBOOK «M42e en prod»): definiciones EXACTAS, molde M42b (columna) y M40 (CHECK).
  await c.check("post.M42e.columns", "M42e", "M42e: Patient.passport, PatientUserProfile.passport y Booking.agendaHidden* NULL sin DEFAULT; sin FK, único ni índice", () =>
    m42eColumnsCheck(tx)
  );
  await c.check("post.M42e.checks", "M42e", `M42e: ${M42E_CHECKS.length} CHECK validados con su definición exacta`, () => m42eChecksCheck(tx));
}

/**
 * `post.M32.backfill`: lo que G1..G4 tenían que escribir, fila por fila, sobre lo que existía al aplicar M32 (corte =
 * started_at de M32 en _prisma_migrations). Lo creado o cambiado DESPUÉS (por el código viejo, entre el deploy y el push) no
 * entra: por eso el `--post` va inmediatamente después del deploy, fuera del horario del turnero. Exportado para que
 * [HCR-MIG14] lo corra con una fila rota a propósito en una tx con ROLLBACK (que pueda dar FAIL, no solo PASS).
 */
export async function m32BackfillCheck(tx: Tx): Promise<Pick<CheckRow, "status" | "detail">> {
  const cut = await rows<{ c: Date | null }>(
    tx,
    `SELECT started_at AT TIME ZONE 'UTC' AS c FROM _prisma_migrations
      WHERE migration_name = $1 AND finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY started_at DESC LIMIT 1`,
    migrationName("M32")
  );
  const at = cut[0]?.c;
  if (!at) return fail("M32 no está aplicada (o quedó rolled back)");
  const nz = (col: string) => `(CASE WHEN btrim(coalesce(p."${col}", '')) = '' THEN NULL ELSE p."${col}" END)`;
  const [x] = await rows<Record<string, unknown>>(
    tx,
    `SELECT
       -- G3: cada PatientShare que pasaba el filtro tiene su grant AUTHOR (vivo o ya revocado).
       (SELECT count(*) FROM ${M32_SQL.g3From()} AND ps."sharedAt" < $1 AND p."updatedAt" < $1 AND NOT EXISTS (
          SELECT 1 FROM "ClinicalAccessGrant" k WHERE k.source = 'PATIENT_SHARE' AND k.scope = 'AUTHOR' AND k."tenantId" = ps."tenantId"
             AND k."patientId" = ps."patientId" AND k."authorPractitionerId" = pa."id" AND k."granteePractitionerId" = pg."id")) AS grants_missing,
       -- …y ningún grant PATIENT_SHARE sin su PatientShare (lo dejaría el código viejo si alguien deja de compartir entre el
       -- deploy y el push: WARN, se revoca a mano).
       (SELECT count(*) FROM "ClinicalAccessGrant" k WHERE k.source = 'PATIENT_SHARE' AND k."revokedAt" IS NULL AND NOT EXISTS (
          SELECT 1 FROM ${M32_SQL.g3From()} AND ps."tenantId" = k."tenantId" AND ps."patientId" = k."patientId"
             AND pa."id" = k."authorPractitionerId" AND pg."id" = k."granteePractitionerId")) AS grants_orphan,
       -- G2: cada ficha con texto (sin cambios desde el deploy) tiene el resumen de su a cargo, con el texto tal cual.
       (SELECT count(*) FROM ${M32_SQL.g2From()} AND p."updatedAt" < $1 AND NOT EXISTS (
          SELECT 1 FROM "PatientClinicalSummary" s WHERE s.source = 'M32_BACKFILL' AND s."tenantId" = p."tenantId"
             AND s."patientId" = p."id" AND s."authorPractitionerId" = pa."id")) AS summaries_missing,
       (SELECT count(*) FROM "PatientClinicalSummary" s JOIN "Patient" p ON p."id" = s."patientId" AND p."tenantId" = s."tenantId"
         WHERE s.source = 'M32_BACKFILL' AND p."updatedAt" < $1 AND (
               s."authorPractitionerId" IS DISTINCT FROM p."assignedPractitionerId" OR s."notes" IS DISTINCT FROM ${nz("notes")}
            OR s."diagnosisTitle" IS DISTINCT FROM ${nz("diagnosisTitle")} OR s."diagnosisNote" IS DISTINCT FROM ${nz("diagnosisNote")})) AS summaries_wrong,
       -- G1: el autor de cada archivo = el que da la regla (incluido NULL).
       (SELECT count(*) FROM (${M32_SQL.g1Rows(true)}) g
         WHERE g."createdAt" < $1 AND (g.patient_updated IS NULL OR g.patient_updated < $1) AND g.got IS DISTINCT FROM g.author) AS files_wrong,
       -- G4: autor, cuándo y «confirmada por el backfill» (suplente) en las sesiones con contenido; nada en las demás.
       (SELECT count(*) FROM "Session" s
          JOIN "TreatmentProgram" tp ON tp."id" = s."programId"
          JOIN "Practitioner" pr ON pr."id" = s."practitionerId"
         WHERE s."updatedAt" < $1 AND (
           CASE WHEN pr."tenantId" = tp."tenantId" AND ${M32_SQL.g4Content("s")}
                THEN s."clinicalAuthorPractitionerId" IS DISTINCT FROM s."practitionerId"
                  OR s."clinicalAuthorUserId" IS DISTINCT FROM pr."userId"
                  OR s."clinicalAuthoredAt" IS DISTINCT FROM COALESCE(s."completedAt", s."updatedAt")
                  OR s."clinicalConfirmedByUserId" IS NOT NULL
                  OR (s."clinicalConfirmedAt" IS NOT NULL) <> (tp."practitionerId" IS NOT NULL AND tp."practitionerId" <> s."practitionerId")
                ELSE s."clinicalAuthorPractitionerId" IS NOT NULL OR s."clinicalConfirmedAt" IS NOT NULL END)) AS sessions_wrong,
       (SELECT count(*) FROM "PatientShare") AS shares`,
    at
  );
  const a = await m32BackfillActual(tx);
  const totals =
    `${a.grants} grants AUTHOR de PatientShare (R1) · ${a.summaries} resúmenes (R5) · ${a.filesAuthored} archivos con autor (R4: ramas 1-3) · ` +
    `${a.sessions} sesiones con autor (R7), ${a.substitutes} confirmadas por el backfill · PatientShare ${num(x?.shares)} filas (intacta: = R1 total)`;
  const bad: string[] = [];
  if (num(x?.grants_missing)) bad.push(`${num(x?.grants_missing)} PatientShare sin su grant AUTHOR`);
  if (num(x?.summaries_missing)) bad.push(`${num(x?.summaries_missing)} fichas con texto sin el resumen de su a cargo`);
  if (num(x?.summaries_wrong)) bad.push(`${num(x?.summaries_wrong)} resúmenes con otro autor o texto que la ficha`);
  if (num(x?.files_wrong)) bad.push(`${num(x?.files_wrong)} archivos con otro autor que el de la regla`);
  if (num(x?.sessions_wrong)) bad.push(`${num(x?.sessions_wrong)} sesiones con autor/confirmación distintos a los de la regla`);
  if (bad.length) return fail(`${list(bad)} (¿algo cambió entre el deploy y este --post? si no, el backfill no es el del repo) · ${totals}`);
  return num(x?.grants_orphan)
    ? warn(`${num(x?.grants_orphan)} grants vivos sin su PatientShare (se dejó de compartir con el código viejo después del deploy: revocalos) · ${totals}`)
    : pass(totals);
}

// ─── roles de base (CF4 OPS, plan §31.6) ─────────────────────────────────────

/** Los dos roles de `prisma/roles.supabase.sql` (y de `roles.local.sql` para el ensayo local). */
export const DB_ROLES = {
  kinesoft_app: { bypassRls: false },
  kinesoft_service: { bypassRls: true },
} as const;
type DbRoleName = keyof typeof DB_ROLES;
const DB_ROLE_NAMES = Object.keys(DB_ROLES) as DbRoleName[];

const TABLE_PRIVS = ["SELECT", "INSERT", "UPDATE", "DELETE"] as const;
const SEQ_PRIVS = ["USAGE", "SELECT"] as const;

/**
 * Tablas con `tenantId` SIN RLS a propósito: el ALLOWLIST de `scripts/guard-tenant-isolation.mjs` (son del usuario, el
 * `tenantId` es un puntero, no la pertenencia). Si el guard suma una, va acá también.
 */
export const RLS_TENANT_EXEMPT = ["UserPreferences", "Favorite"] as const;

async function existingRoles(tx: Tx): Promise<Set<string>> {
  const r = await rows<{ rolname: string }>(tx, `SELECT rolname FROM pg_roles WHERE rolname = ANY($1::text[])`, DB_ROLE_NAMES);
  return new Set(r.map((x) => x.rolname));
}

/**
 * Chequeos de `--roles` (CF4 OPS, plan §31.6). Por qué: el cambio de roles de prod es un GRANT faltante de distancia de
 * dejar el turnero o el webhook sin poder escribir una tabla (la app como `postgres` lo tapaba todo). Antes del cambio
 * lo esperado es FAIL en «existen» (y SKIP en lo que depende de los roles); después de `roles.supabase.sql`, todo PASS.
 *
 * - Atributos: los dos LOGIN y NOSUPERUSER; la app NOBYPASSRLS (si no, la RLS no aplica) y el service BYPASSRLS (si
 *   no, las superficies sin Actor no ven ningún consultorio).
 * - GRANTs: `has_table_privilege` / `has_sequence_privilege` (cuentan herencia y PUBLIC) sobre TODAS las tablas y
 *   secuencias de `public`, listando las que faltan. `_prisma_migrations` incluida: Sistema la lee por el service.
 * - Default privileges: por cada dueño de tablas de `public` (el que corre las migraciones: `postgres` en Supabase,
 *   `kinesoft` en el Docker), `pg_default_acl` del schema `public` (o global) tiene que dar a cada rol
 *   SELECT/INSERT/UPDATE/DELETE en tablas y USAGE/SELECT en secuencias. Sin eso, la próxima migración que cree una
 *   tabla la deja sin permisos para la app (el `GRANT … ON ALL TABLES` es una foto).
 * - RLS: toda tabla de `public` con columna `tenantId` (salvo `RLS_TENANT_EXEMPT`) con ENABLE + FORCE. El guard
 *   (`npm run guard:isolation`) mira las migraciones del repo; esto mira la base viva.
 * - `max_connections` y las conexiones abiertas ahora: informativo (WARN arriba del 80 %), para dimensionar el
 *   `connection_limit` de cada URL del pooler.
 */
export async function collectRolesChecks(tx: Tx): Promise<CheckRow[]> {
  const c = new Collector(tx);
  await rolesChecks(c, tx);
  return c.rows;
}

async function rolesChecks(c: Collector, tx: Tx): Promise<void> {
  const G = "roles";
  let have = new Set<string>();
  await c.check("roles.exist", G, "Roles kinesoft_app y kinesoft_service existen", async () => {
    have = await existingRoles(tx);
    const missing = DB_ROLE_NAMES.filter((r) => !have.has(r));
    return missing.length === 0
      ? pass("los dos existen")
      : fail(`faltan: ${list(missing)} (antes del cambio es lo esperado: corré roles.supabase.sql, DEPLOYMENT §1)`);
  });

  for (const role of DB_ROLE_NAMES) {
    const wantBypass = DB_ROLES[role].bypassRls;
    if (!have.has(role)) {
      for (const [id, title] of [
        ["attrs", "atributos"],
        ["schema", "USAGE en el schema public"],
        ["tables", "GRANT sobre todas las tablas"],
        ["sequences", "GRANT sobre todas las secuencias"],
        ["defaults", "default privileges (tablas y secuencias futuras)"],
      ] as const) {
        c.add(`roles.${role}.${id}`, G, `${role}: ${title}`, skip("el rol no existe"));
      }
      continue;
    }
    await c.check(`roles.${role}.attrs`, G, `${role}: atributos`, async () => {
      const [r] = await rows<{ login: boolean; sup: boolean; bypass: boolean }>(
        tx,
        `SELECT rolcanlogin AS login, rolsuper AS sup, rolbypassrls AS bypass FROM pg_roles WHERE rolname = $1`,
        role
      );
      const problems: string[] = [];
      if (!r.login) problems.push("sin LOGIN");
      if (r.sup) problems.push("es SUPERUSER (ignora la RLS)");
      if (r.bypass !== wantBypass) problems.push(wantBypass ? "sin BYPASSRLS (las superficies sin Actor no verían nada)" : "con BYPASSRLS (la RLS no aplica)");
      const label = `LOGIN · ${wantBypass ? "BYPASSRLS" : "NOBYPASSRLS"} · NOSUPERUSER`;
      return problems.length === 0 ? pass(label) : fail(`esperado ${label}: ${problems.join(", ")}`);
    });
    await c.check(`roles.${role}.schema`, G, `${role}: USAGE en el schema public`, async () =>
      (await scalar(tx, `SELECT count(*) AS n WHERE has_schema_privilege($1, 'public', 'USAGE')`, role)) === 1
        ? pass("USAGE")
        : fail("sin USAGE en public: no ve ninguna tabla")
    );
    await c.check(`roles.${role}.tables`, G, `${role}: GRANT sobre todas las tablas`, async () => {
      const r = await rows<{ t: string; missing: string[] }>(
        tx,
        `SELECT c.relname AS t,
                array_remove(ARRAY[
                  CASE WHEN has_table_privilege($1, c.oid, 'SELECT') THEN NULL ELSE 'SELECT' END,
                  CASE WHEN has_table_privilege($1, c.oid, 'INSERT') THEN NULL ELSE 'INSERT' END,
                  CASE WHEN has_table_privilege($1, c.oid, 'UPDATE') THEN NULL ELSE 'UPDATE' END,
                  CASE WHEN has_table_privilege($1, c.oid, 'DELETE') THEN NULL ELSE 'DELETE' END
                ], NULL) AS missing
           FROM pg_class c
          WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
          ORDER BY c.relname`,
        role
      );
      const bad = r.filter((x) => x.missing.length > 0).map((x) => `${x.t} (${x.missing.join("/")})`);
      return bad.length === 0
        ? pass(`${r.length} tablas con ${TABLE_PRIVS.join("/")}`)
        : fail(`faltan GRANTs en ${bad.length} de ${r.length}: ${list(bad, 10)}`);
    });
    await c.check(`roles.${role}.sequences`, G, `${role}: GRANT sobre todas las secuencias`, async () => {
      const r = await rows<{ s: string; usage: boolean; sel: boolean }>(
        tx,
        `SELECT c.relname AS s, has_sequence_privilege($1, c.oid, 'USAGE') AS usage, has_sequence_privilege($1, c.oid, 'SELECT') AS sel
           FROM pg_class c
          WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'S'
          ORDER BY c.relname`,
        role
      );
      const bad = r.filter((x) => !x.usage || !x.sel).map((x) => `${x.s} (${[x.usage ? "" : "USAGE", x.sel ? "" : "SELECT"].filter(Boolean).join("/")})`);
      return bad.length === 0
        ? pass(r.length === 0 ? "no hay secuencias en public" : `${r.length} secuencias con ${SEQ_PRIVS.join("/")}`)
        : fail(`faltan GRANTs en ${bad.length} de ${r.length}: ${list(bad, 10)}`);
    });
    await c.check(`roles.${role}.defaults`, G, `${role}: default privileges (tablas y secuencias futuras)`, async () => {
      // Por dueño de tablas de public (quien corre las migraciones). `defaclnamespace = 0` = global para ese dueño.
      const r = await rows<{ owner: string; objtype: string; privs: string[] | null }>(
        tx,
        `WITH owners AS (
           SELECT DISTINCT c.relowner AS oid FROM pg_class c
            WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
         ), kinds AS (SELECT unnest(ARRAY['r', 'S']) AS objtype)
         SELECT pg_get_userbyid(o.oid) AS owner, k.objtype,
                (SELECT array_agg(DISTINCT e.privilege_type)
                   FROM pg_default_acl d, aclexplode(d.defaclacl) e
                  WHERE d.defaclrole = o.oid
                    AND d.defaclobjtype::text = k.objtype
                    AND d.defaclnamespace IN (0, 'public'::regnamespace)
                    AND e.grantee = (SELECT oid FROM pg_roles WHERE rolname = $1)) AS privs
           FROM owners o CROSS JOIN kinds k
          ORDER BY 1, 2`,
        role
      );
      const problems: string[] = [];
      for (const x of r) {
        const want: readonly string[] = x.objtype === "r" ? TABLE_PRIVS : SEQ_PRIVS;
        const lack = want.filter((p) => !(x.privs ?? []).includes(p));
        if (lack.length) problems.push(`${x.owner} · ${x.objtype === "r" ? "tablas" : "secuencias"} sin ${lack.join("/")}`);
      }
      const owners = [...new Set(r.map((x) => x.owner))];
      return problems.length === 0
        ? pass(`para tablas y secuencias nuevas de ${list(owners)}`)
        : fail(`${list(problems, 6)} (ALTER DEFAULT PRIVILEGES FOR ROLE <dueño> de roles.supabase.sql)`);
    });
  }

  await c.check("roles.rls", G, "RLS ENABLE + FORCE en las tablas con tenantId", async () => {
    const r = await rows<{ t: string; e: boolean; f: boolean }>(
      tx,
      `SELECT c.relname AS t, c.relrowsecurity AS e, c.relforcerowsecurity AS f
         FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
          AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenantId' AND NOT a.attisdropped)
          AND c.relname <> ALL($1::text[])
        ORDER BY c.relname`,
      [...RLS_TENANT_EXEMPT]
    );
    const bad = r.filter((x) => !x.e || !x.f).map((x) => `${x.t}${x.e ? "" : " sin ENABLE"}${x.f ? "" : " sin FORCE"}`);
    return bad.length === 0
      ? pass(`${r.length} tablas con ENABLE + FORCE (exentas a propósito: ${list(RLS_TENANT_EXEMPT)})`)
      : fail(`sin RLS completa: ${list(bad, 10)}`);
  });

  await c.check("roles.maxConnections", G, "max_connections y conexiones abiertas", async () => {
    const [r] = await rows<{ max: number; open: unknown }>(
      tx,
      `SELECT current_setting('max_connections')::int AS max, (SELECT count(*) FROM pg_stat_activity) AS open`
    );
    const open = num(r.open);
    const detail = `max_connections = ${r.max} · abiertas ahora: ${open} (app connection_limit=3 + service 1 por instancia, por el pooler)`;
    return open > r.max * 0.8 ? warn(`${detail}: más del 80 % en uso`) : pass(detail);
  });
}

// ─── entrada ────────────────────────────────────────────────────────────────

export async function runProdPrecheck(o: PrecheckOptions): Promise<PrecheckResult> {
  const out = await withReadOnlyTx(o.db, async (tx) => {
    const c = new Collector(tx);
    if (o.mode === "roles") {
      await rolesChecks(c, tx);
      return c.rows;
    }
    const ms = await loadMigState(tx, o.migrationsDir);
    await commonChecks(c, tx, o, o.mode);
    if (o.mode === "pre") await preChecks(c, tx, o, ms);
    else await postChecks(c, tx, o, ms);
    return c.rows;
  });
  return { mode: o.mode, rows: out, failed: out.some((r) => r.status === "FAIL") };
}

/** Tabla de texto para pegar en el chat (sin colores: se copia tal cual). */
export function formatPrecheckTable(r: PrecheckResult): string {
  const lines: string[] = [];
  // Agrupado por bloque (Base y después M12 → M27 en orden de aplicación), estable dentro de cada uno: los chequeos
  // se ejecutan en el orden que conviene a la tx, pero se leen por migración.
  // «LEG» (P0C-6 de CF6c) no es una migración: va al final, después de las de CF6. «WEB» (GA, WEB-0 A) tampoco, y va
  // después de LEG: sin su rango propio `findIndex` daba -1 → rango 0, y su fila partía el bloque de Base en dos.
  const rank = (g: string) =>
    g === "base" || g === "roles"
      ? 0
      : g === "LEG"
        ? 1 + TRACKED_MIGRATIONS.length
        : g === "WEB"
          ? 2 + TRACKED_MIGRATIONS.length
          : g === "SIT" // GA SIT (C6-MIG): `pre.SIT.reservedSlugs`, mismo motivo que WEB; va después de WEB.
            ? 3 + TRACKED_MIGRATIONS.length
            : 1 + TRACKED_MIGRATIONS.findIndex((m) => m.key === g);
  const sorted = r.rows.map((row, i) => ({ row, i })).sort((a, b) => rank(a.row.group) - rank(b.row.group) || a.i - b.i);
  const counts = { PASS: 0, WARN: 0, FAIL: 0, SKIP: 0 } as Record<CheckStatus, number>;
  let group = "";
  for (const { row } of sorted) {
    counts[row.status] += 1;
    if (row.group !== group) {
      group = row.group;
      lines.push("", `── ${group === "base" ? "Base" : group === "roles" ? "Roles de base" : group} ──`);
    }
    lines.push(`[${row.status}] ${row.title}`, `       ${row.detail}`);
  }
  lines.push(
    "",
    `Resultado --${r.mode}: ${counts.PASS} PASS · ${counts.WARN} WARN · ${counts.FAIL} FAIL · ${counts.SKIP} SKIP → ${
      r.failed ? "HAY FAIL: no sigas con el paso siguiente" : counts.WARN ? "sin FAIL (revisá los WARN)" : "todo en verde"
    }`
  );
  return lines.join("\n");
}
