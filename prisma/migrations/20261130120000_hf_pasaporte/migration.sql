-- M42e · hf_pasaporte (hotfix post-deploy del 29-nov · sesiones HF-MIG y HF-HIDE; SOLA). Va DESPUÉS de M42d (la última
--   aplicada en prod con el push del 27/29-nov) y en el push chico del hotfix, ANTES del deploy del código.
-- Por qué (pedido de Martin del 29-nov): pasaporte como campo OPCIONAL en todo lo del paciente —ficha del consultorio,
--   turnero, alta de la cuenta del portal y «Mis datos»—. Hasta hoy `documentId` es el DNI (acepta letras para no frenar a
--   un extranjero) y no había dónde poner un pasaporte aparte: un paciente extranjero con DNI argentino y pasaporte, o un
--   turista sin DNI, quedaba con el pasaporte metido en el campo del DNI (y el único normalizado de M30 lo trataba como DNI).
--   `"Patient"."passport"` = el de la ficha de CADA consultorio; `"PatientUserProfile"."passport"` = el de la cuenta del
--   portal (la persona). Mismo par que `documentId`: la propagación cuenta → ficha la decide la app, no la base.
-- Regla (CHECK por nombre, mismo estilo que `PatientUserProfile_documentId_check` de M27): NULL o 3..30 caracteres; empieza
--   y termina con letra o dígito ASCII y en el medio admite también «.», «-» y espacio. Sin espacios en los extremos (la app
--   guarda el valor recortado); mayúsculas y minúsculas valen (la app normaliza a mayúsculas). '' NO pasa: vacío = NULL.
-- SIN ÍNDICE ÚNICO, a propósito: dos personas no comparten pasaporte, pero un duplicado (el mismo paciente cargado dos veces,
--   un error de tipeo, una ficha vieja de otro consultorio) no puede frenar un alta del turnero ni del portal. Si hace falta
--   avisar de un duplicado, lo hace la app. Sin índice de búsqueda tampoco (nadie busca por pasaporte hoy).
-- AGENDA (sesión HF-HIDE, mismo hotfix, editada EN EL LUGAR porque M42e todavía no corrió en prod; pedido de Martin del
--   29-nov): un turno CANCELADO sigue en la agenda como «Cancelado» y se suma una X «No mostrar» que lo esconde de la agenda
--   (Día, Semana, Por profesional, Por sala, Recepción y Lista). No es borrar ni archivar: la ficha del paciente, Archivados,
--   Reportes, Caja y los exports lo siguen mostrando, y si se reactiva desde la ficha vuelve solo.
--   `"Booking"."agendaHiddenAt"` = cuándo se escondió (hora de la BASE, como el rastro de cierre de M33) y
--   `"agendaHiddenByUserId"` = quién (UserProfile.id, rastro SIN FK, índice ni back-relation, molde `copagoCollectedById`).
--   Regla de lectura (la aplica la app, `lib/agenda-hidden.ts`): oculto = `status = 'CANCELLED'` Y `agendaHiddenAt` NO NULL
--   Y (`cancelledAt` NULL o `agendaHiddenAt >= cancelledAt`). Reactivar no limpia las columnas (no se toca el núcleo de
--   turnos): el estado deja de ser CANCELLED y el turno vuelve; si después se cancela OTRA VEZ, el trigger de M33 pone un
--   `cancelledAt` posterior al escondido y el turno se ve de nuevo (cancelación nueva = decisión nueva).
--   `Booking_agenda_hidden_check`: las dos columnas juntas o ninguna. NO se ata al estado a propósito: un CHECK
--   «escondido ⇒ CANCELLED» rompería el reactivar (que no limpia las columnas) con un 23514.
--   Sin índice: el filtro va sobre las filas que la agenda ya trae por rango (Booking_tenantId_scheduledFor_idx).
-- ADITIVA: 4 ADD COLUMN NULL sin DEFAULT (solo catálogo: ninguna tabla se reescribe) y 3 CHECK. Ningún DROP, UPDATE,
--   backfill, FK, trigger, índice ni policy: las tres tablas ya tienen su RLS (Patient y Booking por tenant,
--   PatientUserProfile SERVICE_ONLY de M27) y una columna nueva no pide policy. Compatible con el código de prod previo al
--   deploy (el cliente de Prisma viejo lista SUS columnas; las nuevas nacen NULL).
-- Sin NOT VALID + VALIDATE: con todo en una tx, el ACCESS EXCLUSIVE del ADD COLUMN dura hasta el COMMIT igual, así que
--   partir la validación no acorta el lock; y la validación sobre una columna recién creada (todas NULL) es un barrido sin
--   reescritura de ~5.600 fichas en prod (milisegundos). Molde M40.
-- Locks (hasta el COMMIT): primero PatientUserProfile (la lee el portal), ACCESS EXCLUSIVE breve; después Patient y AL
--   FINAL Booking (la tabla MÁS caliente: agenda, turnero, Recepción, realtime), cada una ACCESS EXCLUSIVE lo mínimo (molde
--   M36/M40). El CHECK de Booking convalida con un barrido SIN reescritura (las 2 columnas recién creadas, todas NULL) de
--   los turnos de prod (decenas de miles como mucho: milisegundos), con el lock ya tomado. Un request que ya tocó una de
--   estas tablas y después lee otra (la agenda lee turnos y después fichas; el portal, ficha y cuenta) puede cruzarse →
--   40P01; lock_timeout 5 s: 55P03 / 40P01 →
--   `migrate resolve --rolled-back 20261130120000_hf_pasaporte` y reintentar (correr fuera del horario del turnero).
-- DRIFT ACEPTADO (NO borrar si `migrate diff` / `migrate dev` lo propone): los 2 CHECK de pasaporte y
--   `Booking_agenda_hidden_check` (las columnas sí están en schema.prisma).
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "PatientUserProfile"
  ADD COLUMN "passport" TEXT,
  ADD CONSTRAINT "PatientUserProfile_passport_check"
    CHECK ("passport" IS NULL OR "passport" ~ '^[0-9A-Za-z][0-9A-Za-z. -]{1,28}[0-9A-Za-z]$');

-- Patient y después Booking: el ACCESS EXCLUSIVE de las calientes dura lo mínimo.
ALTER TABLE "Patient"
  ADD COLUMN "passport" TEXT,
  ADD CONSTRAINT "Patient_passport_check"
    CHECK ("passport" IS NULL OR "passport" ~ '^[0-9A-Za-z][0-9A-Za-z. -]{1,28}[0-9A-Za-z]$');

-- HF-HIDE: Booking al final (la más caliente). Las dos columnas juntas o ninguna; sin atarlo al estado (ver cabecera).
ALTER TABLE "Booking"
  ADD COLUMN "agendaHiddenAt" TIMESTAMP(3),
  ADD COLUMN "agendaHiddenByUserId" TEXT,
  ADD CONSTRAINT "Booking_agenda_hidden_check"
    CHECK (("agendaHiddenAt" IS NULL) = ("agendaHiddenByUserId" IS NULL));

COMMIT;
