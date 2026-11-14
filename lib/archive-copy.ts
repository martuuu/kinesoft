/**
 * BC4 · copy de Archivados (`ARCHIVE_COPY`), SIN zod ni Prisma. W3-REV: vivía en `lib/archive-types.ts`, que a nivel
 * módulo arma los schemas de zod; el alta (`components/onboarding/steps-catalog.tsx`, vía `catalog-save-copy.ts`) lo
 * importaba en runtime y metía zod entero en el chunk de `/onboarding` (148,1/160 kB, presupuesto bloqueante; el build
 * del 11-nov no traía zod). `lib/archive-types.ts` lo re-exporta: los imports de siempre siguen funcionando.
 * Voseo; sin «→» (el ratchet `cf5-path-separators` está en 0).
 */
export const ARCHIVE_COPY = {
  /** Confirm de «Archivar» (brief BC4). El literal del brief traía «(Configuración → Archivados)»: va con la forma de `pathHintText`. */
  confirmArchive: "Se mueve a Archivados, en Configuración. Lo podés restaurar.",
  archiveAction: "Archivar",
  restoreAction: "Restaurar",
  /** D-ARC-22: toast con [Deshacer] fuera de `/agenda`. */
  archivedToast: "Movido a Archivados.",
  undo: "Deshacer",
  restored: "Restaurado.",
  tabLabel: "Archivados",
  patientsLink: "Pacientes archivados",
  loadMore: "Cargar más",
  empty: "No hay nada archivado.",
  /** C-ARC3 / §G-10: el Titular no ve archivos ajenos. */
  filesNote: "Los archivos de pacientes los ve y restaura solo quien los cargó (o quien quedó a cargo de su historia clínica).",

  invalid: "Datos inválidos.",
  forbidden: "No tenés permiso para ver o restaurar esto.",
  notFound: "No lo encontramos en Archivados. Puede que ya lo hayan restaurado.",
  stale: "Alguien lo cambió mientras mirabas. Volvé a abrir Archivados.",
  /** Esqueleto de W1: el área todavía no tiene su restaurar (lo implementa su dueño en W2). */
  pending: "Todavía no se puede restaurar esto desde Archivados.",
  generic: "No pudimos restaurarlo. Probá de nuevo en un rato.",
  /** ZB-2: restaurar un turno lo deja CANCELLED (C-ARC4 (a)); quien restaura lo buscaba en la agenda como estaba. */
  bookingRestoredCancelled: "Quedó cancelado: si hace falta, reactivalo desde la agenda.",
  alreadyArchived: "Ya estaba en Archivados.",

  // C-ARC4
  /** (c) Toda alta que use un servicio archivado. */
  serviceArchived: "Ese servicio está en Archivados: restauralo para volver a usarlo.",
  /** (d) Abrir por id un turno archivado (drawer, ICS, link). */
  bookingArchived: "Este turno está en Archivados.",
  /** (d) 23514 de `Booking_archived_check`: reactivar o marcar un turno archivado. */
  bookingRestoreFirst: "Restaurá el turno desde Archivados antes de reactivarlo.",
  /** 23514 de `Insurer_archived_check` (activar una archivada). */
  insurerRestoreFirst: "Restaurá la obra social desde Archivados antes de activarla.",
  /** 23514 de `Membership_archived_check` (habilitar sin desarchivar). */
  membershipRestoreFirst: "Restaurá a la persona desde Archivados antes de habilitarla.",
  /** C-ARC11: `setPlatformUserDisabled(false)` sobre una cuenta archivada. */
  // ZB-10 (e): «Cuentas archivadas» no existe como sección: el botón está en el detalle de la cuenta.
  accountRestoreFirst: "Es una cuenta archivada: usá «Restaurar cuenta» en su detalle.",
  /** «Particular» no se archiva (D-ARC-8, `Insurer_archived_check`). */
  insurerParticular: "«Particular» no se puede archivar.",

  // C-ARC5 (literal)
  conflictPatientDni: "Hay otro paciente activo con ese DNI. Unificalos o cambiá el DNI antes de restaurar.",
  conflictInsurerName: "Ya hay una obra social activa con ese nombre. Renombrá una de las dos antes de restaurar.",
  conflictTenantDiagnosis: "Ya hay un diagnóstico propio activo con ese nombre.",
  conflictScheduleException: "Ya hay otra excepción ese día: editala.",
  expired: "Ya pasó: no hace falta restaurarlo.",
  /** Alta de una obra social cuyo nombre coincide con una archivada (C-ARC5), con [Restaurar]. */
  insurerExistsArchived: "Ya existe en Archivados: restaurala",
  /** Choque de un único en un tipo sin copy propio en C-ARC5 (no debería pasar: los otros tipos no tienen únicos parciales). */
  conflictGeneric: "Ya hay otro igual activo. Revisalo antes de restaurar.",
} as const;
