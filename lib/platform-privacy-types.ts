/**
 * CF6c · SUP-PLAT (W2b) · tipos y copy de las actions de Plataforma de la supresión a pedido (`lib/platform-privacy.ts`,
 * C-SUP8; ADR-054). Un `"use server"` exporta solo funciones async: lo que no es función vive acá.
 *
 * PURO (solo tipos y constantes; importa únicamente `patient-erasure-types`, que también es puro): lo puede importar la UI
 * de Plataforma (SUP-UI, W3). NO importa `lib/patient-erasure-internal.ts` ni siquiera por tipos (`[ARC-G8]`: su único
 * importador es `lib/platform-privacy.ts`), así que los códigos de la ejecución se re-declaran acá y `platform-privacy.ts`
 * los mapea con un `switch` exhaustivo (si el núcleo suma un código, `tsc` lo marca).
 *
 * PHI (C-SUP8, P0C-17): ningún tipo de acá lleva nombre, DNI, teléfono ni domicilio del paciente, ni ids de sus fichas. Lo
 * único de la cuenta es su `userId` y su email (la casilla a la que va el link de confirmación y que el superadmin tipea
 * para ejecutar, molde `setPlatformSuperadmin`); del alcance, solo consultorio, veredicto, códigos y conteos
 * (`PublicErasureScope`).
 */
import type {
  ErasureCloseReason,
  ErasureIdentityVia,
  ErasureRefusal,
  ErasureResult,
  ErasureStatus,
  PublicErasureScope,
} from "@/lib/patient-erasure-types";

/** Falla con el copy listo para la tarjeta y un código estable para que la UI elija qué ofrecer. */
export type PrivacyFailure<C extends string, X = unknown> = { ok: false; error: string; code: C } & X;
export type PrivacyResult<T, C extends string, X = unknown> = { ok: true; data: T } | PrivacyFailure<C, X>;

// ─── getPrivacyErasure (la tarjeta «Supresión de datos» del ticket, C-SUP11) ────────────────────────────────────────

export type PrivacyErasureRequestView = {
  id: string;
  status: ErasureStatus;
  identityVia: ErasureIdentityVia | null;
  /** `true` = nació de «Eliminar mi cuenta» del portal (`openedByUserId` NULL, `PORTAL_SESSION`). */
  fromPortal: boolean;
  createdAt: Date;
  confirmSentAt: Date | null;
  confirmExpiresAt: Date | null;
  confirmSends: number;
  confirmAttempts: number;
  confirmedAt: Date | null;
  executedAt: Date | null;
  /** `result` del pedido EXECUTED (§C.2: ids de consultorio, enums y conteos). */
  result: ErasureResult | null;
  /** C-SUP6.1: `false` en un pedido EXECUTED = «Falta borrar el acceso» (botón «Reintentar limpieza»). */
  authDeleted: boolean;
  noticeSent: boolean;
  /**
   * CF6c ZF1 (ZA-3): en un pedido EXECUTED, si ya salió la constancia a Plataforma (`EmailLog` `privacy_erasure_platform`
   * en `sent`). `false` = la tarjeta ofrece «Reintentar limpieza» también por esto (ZF2). Fuera de EXECUTED no viene.
   * Opcional para no romper los fixtures de la UI que arman la vista a mano.
   */
  constancySent?: boolean;
  closedAt: Date | null;
  closeReason: ErasureCloseReason | null;
};

export type PrivacyErasureAccountView = {
  userId: string;
  /** La casilla de la cuenta (a la que va el link; la que se tipea en «Suprimir»). */
  email: string;
  archived: boolean;
  archivedReason: "portal_self" | "platform" | null;
  /** C-SUP1 (b)-(c): `staff` / `staff_history` → la tarjeta ofrece cerrar con `staff_account`. */
  refusal: ErasureRefusal | null;
};

export type PrivacyErasureView = {
  threadId: string;
  /** Desde cuándo corre el plazo legal (C-SUP11: 5 días hábiles; lo calcula la UI). */
  threadCreatedAt: Date;
  /** El pedido más reciente del ticket (el vivo, si hay; si no, el último cerrado o ejecutado). */
  request: PrivacyErasureRequestView | null;
  /** Pedidos anteriores del mismo ticket (cerrados). */
  previousRequests: number;
  /** La cuenta del pedido; `null` sin pedido o si ya no existe (suprimida). */
  account: PrivacyErasureAccountView | null;
  /**
   * W1-REV-9: el pedido está CONFIRMED y la cuenta ya quedó archivada por Plataforma (un intento de «Suprimir» que cortó
   * después del archivado de S3, o un «Archivar cuenta» previo). La tarjeta dice «La cuenta ya quedó archivada; probá de
   * nuevo».
   */
  archivedAwaitingErasure: boolean;
  /** C-SUP12: `TENANT_RECORD_ERASURE_ENABLED` (con `false`, las fichas borrables salen «Se conserva hasta que rijan…»). */
  eraseRecords: boolean;
};

export type PrivacyReadCode = "invalid" | "not_found" | "bad_thread";

// ─── getErasureScope (C-SUP11 «Ver alcance») ────────────────────────────────────────────────────────────────────────

/** `not_live` = el pedido ya se ejecutó o se cerró: no hay alcance que mirar. */
export type PrivacyScopeCode = "invalid" | "not_found" | "not_live";

// ─── linkPrivacyTicketAccount (C-SUP11 «Buscar la cuenta») ──────────────────────────────────────────────────────────

export type PrivacyLinkData = {
  requestId: string;
  /**
   * `OPEN` al crearlo; `CLOSED` si la cuenta es del equipo (C-SUP1 b-c: queda la constancia cerrada `staff_account`); con
   * `already`, el estado del pedido vivo que ya tenía el ticket (OPEN, AWAITING o CONFIRMED).
   */
  status: ErasureStatus;
  /** `true` = el ticket ya tenía un pedido vivo para esa misma cuenta (doble clic): no se creó otro. */
  already: boolean;
  closeReason: "staff_account" | null;
  refusal: ErasureRefusal | null;
};

/**
 * - `no_account`: no hay cuenta con ese email (la tarjeta ofrece la plantilla «Sin cuenta: escribile a tu consultorio»);
 * - `thread_busy`: el ticket ya tiene un pedido vivo de OTRA cuenta (cerralo antes);
 * - `account_busy`: la cuenta ya tiene un pedido vivo en OTRO ticket (`otherThreadId`).
 */
export type PrivacyLinkCode = "invalid" | "not_found" | "bad_thread" | "no_account" | "thread_busy" | "account_busy" | "busy";

// ─── requestErasureConfirmation (C-SUP11 «Pedir confirmación al titular») ───────────────────────────────────────────

export type PrivacyConfirmData = { sentAt: Date; expiresAt: Date; sends: number; mail: "sent" | "not_sent" };
/** Los de `issueErasureConfirmation` (SUP-TOK) + `invalid`. */
export type PrivacyConfirmCode =
  | "invalid"
  | "not_found"
  | "bad_thread"
  | "bad_status"
  | "account_not_found"
  | "staff"
  | "max_sends"
  | "too_soon";

// ─── closeErasureRequest ────────────────────────────────────────────────────────────────────────────────────────────

/** `changed: false` = ya estaba cerrado (doble clic): no se tocó nada. */
export type PrivacyCloseData = { changed: boolean; status: "CLOSED" };
export type PrivacyCloseCode = "invalid" | "not_found" | "executed" | "busy";

// ─── executeErasure (C-SUP11 «Suprimir») ────────────────────────────────────────────────────────────────────────────

export type PrivacyExecuteData = {
  requestId: string;
  result: ErasureResult;
  /** `true` = ya estaba EXECUTED (doble clic / otro superadmin): el `result` guardado, sin tocar nada. */
  already: boolean;
  authDeleted: boolean;
  noticeSent: boolean;
  /** CF6c ZF1 (ZA-3): salió la constancia a `PLATFORM_INBOX_EMAIL`; `false` = «Reintentar limpieza» la vuelve a intentar. */
  constancySent: boolean;
};

/** Los del núcleo (`ErasureExecuteRefusal` de SUP-ERASE, re-declarados: ver la cabecera) + `invalid` y `email_mismatch`. */
export type PrivacyExecuteCode =
  | "invalid"
  | "email_mismatch"
  | "not_found"
  | "not_confirmed"
  | "refused"
  | "not_archived"
  | "archive_refused"
  | "scope_changed"
  | "ban_failed"
  | "no_inbox"
  | "busy";

/**
 * W1-REV-9: estado de la cuenta después del intento. `accountArchived` = está archivada ahora; `archivedNow` = la archivó
 * ESTE intento (S3) antes de cortar. `refusal` con `refused` (staff / staff_history → cerrar con `staff_account`).
 */
export type PrivacyExecuteFailureExtra = { refusal?: ErasureRefusal; accountArchived: boolean; archivedNow: boolean };

// ─── retryErasureCleanup (C-SUP11 «Reintentar limpieza») ────────────────────────────────────────────────────────────

/** `constancySent` (CF6c ZF1, ZA-3): la constancia a Plataforma ya salió (si no, el reintento la vuelve a intentar). */
export type PrivacyRetryData = { authDeleted: boolean; noticeSent: boolean; constancySent: boolean };
export type PrivacyRetryCode = "invalid" | "not_found" | "not_executed";

export type { PublicErasureScope };

// ─── Copy de esta sesión (defaults; ZB) ─────────────────────────────────────────────────────────────────────────────

export const PRIVACY_COPY = {
  invalid: "Datos inválidos",
  threadNotFound: "No encontramos ese ticket.",
  /** P0C-7: la tarjeta solo existe en un ticket LEAD con origen PRIVACY. */
  badThread: "Este ticket no es un pedido de privacidad de la web: la supresión no se gestiona desde acá.",
  requestNotFound: "No encontramos ese pedido.",
  // CF6c ZF1 (ZB-20): con el rótulo completo del botón de la plantilla.
  noAccount:
    "No hay ninguna cuenta del portal con ese email. Si la persona no tiene cuenta, sus datos los tiene su consultorio: respondele con la plantilla «Sin cuenta: escribile a tu consultorio».",
  threadBusy: "Este ticket ya tiene un pedido en curso para otra cuenta: cerralo antes de vincular otra.",
  accountBusy: "Esa cuenta ya tiene un pedido de supresión en curso en otro ticket: seguilo desde ahí y marcá este ticket como resuelto.",
  busy: "Hay actividad sobre ese pedido en este momento. Probá de nuevo en un minuto.",
  emailMismatch: "Para confirmar, escribí exactamente el email de la cuenta.",
  notLive: "Este pedido ya se ejecutó o se cerró: no hay alcance para revisar.",
  executedNoClose: "Este pedido ya se ejecutó: no se puede cerrar.",
  notExecuted: "Este pedido todavía no se ejecutó: no hay limpieza para reintentar.",
} as const;
