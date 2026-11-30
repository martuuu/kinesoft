/**
 * [PP-UI-PERFIL] Copy del Perfil (hub y consultorio) y de los Ajustes del portal, del prototipo aprobado
 * (`design_source/pp0/hub.html` «Perfil», «Ajustes»; `consultorio.html` «Perfil en el consultorio»), con las enmiendas
 * del plan §33: «Quitar» y no «Borrar» (D-PP-20), sin «Anular pedido» (hallazgo 63) y sin el tag «Ingresás con Google»
 * (hallazgo 67). Voseo. BC4 (ARC-U-PORT, C-ARC8): «Eliminar mi cuenta» ARCHIVA la cuenta en el acto (ya no es el pedido
 * al soporte de G3) y los domicilios quitados se restauran desde Ajustes («Domicilios quitados»).
 *
 * GA SET-3P (corrida 7, C-SET23/C-SET24, Anexo C del diseño `wip-20/ga-set-design.md`): el hub junta Perfil y Ajustes en
 * **«Mi cuenta»** (`/portal/perfil`, secciones Mis datos · Avisos · App · Legales · Cuenta; `/portal/ajustes` redirige a
 * `#cuenta`) y, dentro de un consultorio, la pestaña pasa a **«Mis datos»** con el título «Mis datos en <consultorio>».
 * La sección con cerrar sesión y eliminar la cuenta sigue llamándose «Cuenta» (D-SET-23: el paso 2 de Privacidad la
 * cita). El email del paciente se muestra («Email de ingreso») y no se cambia (D-SET-22, ADR-043).
 *
 * Sin imports a propósito: lo leen las islas de cliente (ver `profile-format.ts`). Los textos que ya fija el contrato de
 * la cuenta (`BILLING_DATA_LEGEND`, `NO_CARDS_NOTE`, `ADDRESSES_FOOT`, `PROPAGATION_FOOT`…) NO se copian acá: las pages
 * server los importan de `lib/patient-user-profile-types.ts` y los pasan.
 */

export const PROFILE_COPY = {
  title: "Mi cuenta",
  back: "Mi cuenta",
  personal: "Datos personales",
  addresses: "Domicilios",
  billing: "Datos de facturación",
  name: "Nombre y apellido",
  firstName: "Nombre",
  lastName: "Apellido",
  documentId: "DNI",
  // HF-PASS (M42e): con el «(opcional)» de `optional` al lado, como la fecha.
  passport: "Pasaporte",
  dateOfBirth: "Fecha de nacimiento",
  phone: "Celular",
  optional: "(opcional)",
  empty: "Sin cargar",
  primary: "Principal",
  addAddress: "Agregar domicilio",
  newAddress: "Nuevo domicilio",
  address: "Domicilio",
  propagateTitle: "Mandar el cambio a tus consultorios",
  propagateSub: "Lo revisan antes de cambiarlo",
  propagateAria: (name: string) => `Mandar a ${name}`,
  save: "Guardar",
  saving: "Guardando…",
  saved: "Guardamos tus datos",
  savedAddress: "Guardamos el domicilio",
  saveAddress: "Guardar domicilio",
  line: "Calle y número",
  unit: "Piso y depto",
  postalCode: "Código postal",
  city: "Localidad",
  province: "Provincia",
  provincePlaceholder: "Elegí la provincia",
  choose: "Elegí una opción",
  label: "Etiqueta",
  labelPlaceholder: "Casa, Trabajo…",
  notes: "Indicaciones",
  notesPlaceholder: "Timbre, entre calles, referencias",
  primarySwitch: "Domicilio principal",
  remove: "Quitar domicilio",
  removing: "Quitando…",
  removeTitle: "¿Quitar este domicilio?",
  // BC4 (C-ARC8): «Quitar» archiva con motivo `user`; vuelve con [Restaurar] en «Domicilios quitados». SET-3P: esa lista
  // ahora está en Mi cuenta, debajo de Domicilios (antes en Ajustes).
  removeText:
    "Deja de aparecer en tu cuenta. Si era el principal, pasa a serlo el que cargaste primero. Podés restaurarlo desde «Domicilios quitados», en Mi cuenta.",
  removeConfirm: "Sí, quitarlo",
  cancel: "Volver",
  billingName: "Nombre o razón social",
  billingKind: "Tipo de documento",
  billingNumber: "Número",
  billingCondition: "Condición frente al IVA",
} as const;

/**
 * GA SET-3P (C-SET23): las secciones de «Mi cuenta» con sus anclas. El orden es el de la página; las anclas las usan los
 * links de afuera (`hubSettings()` = `#cuenta`, el que citan los textos legales) y no se renombran.
 */
export const MY_ACCOUNT_SECTIONS = [
  { id: "datos", label: "Mis datos" },
  { id: "avisos", label: "Avisos" },
  { id: "app", label: "App" },
  { id: "legales", label: "Legales" },
  { id: "cuenta", label: "Cuenta" },
] as const;
export type MyAccountSectionId = (typeof MY_ACCOUNT_SECTIONS)[number]["id"];

export const MY_ACCOUNT_COPY = {
  title: "Mi cuenta",
  /** D-SET-22: se muestra y no se cambia (la identidad del paciente es el email, ADR-043). */
  loginEmail: "Email de ingreso",
  loginEmailFoot: "Con este email entrás al portal. Para cambiarlo, escribinos.",
} as const;

/** Rótulo de una sección de «Mi cuenta» por su ancla (los títulos visibles salen de acá y del copy de cada isla). */
export function myAccountSectionLabel(id: MyAccountSectionId): string {
  return MY_ACCOUNT_SECTIONS.find((x) => x.id === id)!.label;
}

/** Copy de las secciones Avisos · App · Legales · Cuenta (eran la página «Ajustes»; ahora viven en «Mi cuenta»). */
export const SETTINGS_COPY = {
  title: "Mi cuenta",
  notices: "Avisos",
  app: "App",
  installTitle: (name: string) => `Instalar ${name}`,
  installSub: "Un ícono en tu pantalla de inicio",
  bar: "Barra de pestañas",
  barStyle: "Estilo de la barra",
  barFloating: "Flotante",
  barFixed: "Fija",
  barHide: "Ocultar al bajar",
  barHideSub: "Vuelve a aparecer cuando subís",
  barFoot: "Vale para este dispositivo.",
  legal: "Legales",
  rights: "Tus derechos sobre tus datos",
  rightsSub: "Ley 25.326 de protección de datos personales",
  account: "Cuenta",
  signOut: "Cerrar sesión",
  signOutAll: "Cerrar sesión en todos lados",
  signOutAllSub: "En todos tus dispositivos, por ejemplo si perdiste el celular",
  signingOut: "Cerrando…",
} as const;

/**
 * BC4 (ARC-U-PORT, C-ARC8, D-ARC-14): «Eliminar mi cuenta» archiva la cuenta EN EL ACTO (`requestAccountDeletion` →
 * `archivePatientAccount`) y cierra la sesión. No se borra nada: perfil, domicilios y facturación quedan archivados y
 * la cuenta la restaura solo Plataforma, a pedido por el formulario de privacidad (§H-4: no se auto-restaura al volver
 * a entrar; §H-13: sin plazo). Reemplaza el copy del ticket de G3 («Recibimos tu pedido…»), que ya no es cierto.
 *
 * Sin el campo «¿Querés contarnos algo?»: desde BC4 la action lo valida y lo DESCARTA (no hay ticket ni log adonde
 * mandarlo); pedirlo sería prometer que alguien lo lee. La fila sigue diciendo «Eliminar mi cuenta» porque así la
 * nombran las instrucciones públicas (`/privacidad#eliminar-cuenta`, las que pide Meta para el login con Facebook); el
 * botón final dice lo que hace («Dar de baja mi cuenta»).
 */
export const DELETE_COPY = {
  row: "Eliminar mi cuenta",
  // BC4 ZB-8: el título dice lo que pasa (debajo dice «No se borra»); la FILA sigue «Eliminar mi cuenta» (Meta).
  title: "¿Dar de baja tu cuenta?",
  lead: "Tu cuenta del portal se da de baja en el acto: cerramos tu sesión, ya no vas a poder ingresar y se desvincula de tus consultorios.",
  archived:
    "No se borra: queda archivada, con tu perfil, tus domicilios y tus datos de facturación. Si cambiás de idea, escribinos desde el formulario de privacidad y la recuperamos.",
  records: "Tus fichas y tu historia clínica quedan en cada consultorio: la ley les pide guardarlas (Ley 26.529).",
  bookings: "Tus turnos no se cancelan. Si no vas a ir, cancelalos antes desde cada consultorio.",
  check: "Entiendo que mi cuenta se da de baja ahora y que solo se recupera a pedido.",
  info: "Cómo se elimina y se recupera una cuenta",
  send: "Dar de baja mi cuenta",
  sending: "Dando de baja…",
  back: "Volver",
  done: "Diste de baja tu cuenta y cerramos tu sesión. Si fue un error, escribinos desde el formulario de privacidad.",
  home: "Ir al inicio",
  // ── CF6c SUP-UI-PORT (C-SUP11 + C-SUP2 `PORTAL_SESSION`): la casilla de supresión. Con ella la hoja llama a
  // `requestAccountErasure` (baja de BC4 + pedido de supresión CONFIRMED que ejecuta Plataforma). Veraz con el borrado de
  // fichas APAGADO (`TENANT_RECORD_ERASURE_ENABLED = false`, C-SUP12): se promete suprimir la CUENTA, nunca las fichas;
  // sobre ellas, el mail de resultado (`privacy_erasure_done`), que hoy dice «pedíselo a tu consultorio». Sin plazo
  // (los 5 días hábiles de la ley los vigila Plataforma: prometerlos acá es decisión de ZB). Defaults de SUP-UI-PORT.
  /** Etiqueta literal de C-SUP11. */
  eraseCheck: "Además quiero que supriman mis datos",
  // CF6c ZB-3: «se borra del todo» prometía de más (primero se archiva y Plataforma suprime después; quedan registros de
  // seguridad, C-SUP5).
  eraseHint: "Además de darse de baja, tu cuenta se borra y ya no se puede recuperar.",
  /** Reemplaza a `archived` con la casilla tildada («queda archivada… la recuperamos» deja de ser cierto). */
  eraseAccount:
    "Tu cuenta se da de baja ahora y después la suprimimos: borramos tu perfil, tus domicilios y tus datos de facturación. Una vez suprimida, ya no se puede recuperar.",
  /**
   * Reemplaza a `records`: no promete borrar fichas (hoy no se borran); lo de cada consultorio va por mail.
   * CF6c ZB-1: el texto anterior («Las que tienen historia clínica o cobros las conserva el consultorio») sugería que las
   * otras se borran, y con `TENANT_RECORD_ERASURE_ENABLED = false` se conservan TODAS. Lo ata `[CF6-ZB1]`: al prender el
   * flag (push B, C-SUP12) se reescriben `eraseRecords` y `bookings` con la casilla.
   */
  eraseRecords:
    "Hoy tus fichas no se borran: las conserva cada consultorio (las que tienen historia clínica o cobros, además, por ley: Ley 26.529). Te escribimos por mail con el detalle.",
  checkErase: "Entiendo que mi cuenta se da de baja ahora y que después se suprime.",
  sendErase: "Dar de baja y suprimir",
  /**
   * Rechazo con la casilla tildada: una cuenta con historial de profesional o de soporte (sin membresía) entra al portal
   * y se puede dar de baja, pero no suprimir (C-SUP1 c, SUP-PORT-D4). La action devuelve `PORTAL_ACCOUNT_COPY.staff`;
   * la hoja lo reconoce por `staffRefusalLead` (sin importar el módulo de tipos, que trae zod a la isla). Quien tiene
   * membresía ni llega a la hoja (`PortalDenied`).
   */
  staffRefusalLead: "Esta cuenta también es del equipo de un consultorio",
  // ZB-4: misma frase que dentro de `eraseRefusedStaff` (la marca `[CF6-SUP-UIP3]` la busca ahí adentro).
  eraseRefusedHint: "Si querés solo darla de baja, destildá «Además quiero que supriman mis datos».",
  /**
   * CF6c INT-W3 (W3-REV-1): va EN LUGAR del rechazo de la action con la casilla tildada. El copy de la action
   * («…no se puede dar de baja desde el portal…») es el de BC4 para la cuenta con membresía y acá era falso: la baja de
   * BC4 SÍ acepta la cuenta con historial de profesional o de soporte; lo que no se puede es suprimirla desde el portal.
   */
  // CF6c ZB-4 (INT-W3-D1): sin jerga («historial en el equipo») y sin prometer una supresión que Plataforma igual
  // rechaza (C-SUP1 c): «que veamos tu caso». Conserva `PRIVACY_FORM_PHRASE` al final para el link.
  eraseRefusedStaff:
    "Esta cuenta también se usó en el equipo de un consultorio, así que no se puede suprimir desde el portal. Si querés solo darla de baja, destildá «Además quiero que supriman mis datos». Si querés que veamos tu caso, escribinos desde el formulario de privacidad.",
  doneErase: "También registramos tu pedido de supresión. Te escribimos por mail cuando esté hecho.",
  doneEraseAlready: "Ya teníamos tu pedido de supresión: sigue en curso. Te escribimos por mail cuando esté hecho.",
} as const;

/**
 * Qué dice la hoja según la casilla de supresión (pura). Sin tildar = el copy de BC4 literal; tildada = el de la
 * supresión. Los avisos de los turnos y el resto no cambian.
 */
export function deleteSheetCopy(erase: boolean): { archived: string; records: string; check: string; send: string } {
  const c = DELETE_COPY;
  return erase
    ? { archived: c.eraseAccount, records: c.eraseRecords, check: c.checkErase, send: c.sendErase }
    : { archived: c.archived, records: c.records, check: c.check, send: c.send };
}

/**
 * BC4 (C-ARC8): «Domicilios quitados» en Ajustes. Solo los que quitó el paciente (`archivedReason` user o NULL, máx. 20,
 * `getMyArchivedAddresses`); los que se fueron con la cuenta no aparecen (vuelven solo si Plataforma restaura la cuenta).
 */
export const ARCHIVED_ADDRESSES_COPY = {
  title: "Domicilios quitados",
  /**
   * ZB-15: pie de la lista de Domicilios (antes solo lo decía una vez el aviso de quitar). SET-3P: la lista de quitados
   * está ahora en la MISMA página, justo debajo, y no se pinta si no hay ninguno: la pista ya no es un link (a Ajustes
   * llevaba a otra página; a un ancla que puede no existir no lleva a nada).
   */
  hint: "Si quitás uno, queda en «Domicilios quitados» y lo podés restaurar.",
  foot: "Los que quitaste de tu perfil. Al restaurar uno, vuelve a tus domicilios.",
  removedOn: (date: string) => `Quitado el ${date}`,
  restore: "Restaurar",
  restoring: "Restaurando…",
  restoreAria: (address: string) => `Restaurar ${address}`,
  restored: "Listo: volvió a tus domicilios.",
} as const;

export const CLINIC_PROFILE_COPY = {
  /** Rótulo de la pestaña y `<title>` (C-SET24). */
  tab: "Mis datos",
  /** Título de la página: el consultorio va en el título (C-SET24). */
  title: (clinic: string) => `Mis datos en ${clinic}`,
  lead: "Lo que el consultorio tiene cargado de vos. Si algo cambió, pedí el cambio acá.",
  pending: (clinic: string) => `${clinic} lo tiene que aprobar.`,
  pendingTag: "Cambio pedido",
  request: "Pedir un cambio",
  requestLead: (clinic: string) => `${clinic} revisa el pedido antes de cambiar tus datos.`,
  requestNote: "El nombre y el DNI los cambia el consultorio: avisales en tu próximo turno.",
  requestClosed: "Este consultorio no está recibiendo pedidos por acá por ahora. Escribiles directamente.",
  send: "Mandar pedido",
  sending: "Mandando…",
  sent: "Mandamos tu pedido. El consultorio lo revisa antes de cambiar tus datos.",
  email: "Email",
  coverage: "Obra social",
  insurer: "Obra social o prepaga",
  plan: "Plan",
  memberId: "N.º de afiliado",
  address: "Domicilio",
  addressKeep: "No cambiar",
  addressHint: "Se cargan desde tu cuenta, en",
  addressNone: "Para mandar uno, cargalo en tu cuenta, en",
  addressLink: "Domicilios",
  phone: "Celular",
  noCoverage: "Particular",
  contact: "Contacto del consultorio",
  whatsapp: "WhatsApp",
  call: "Llamar",
  directions: "Cómo llegar",
  account: "Cuenta",
  yourAccount: "Mi cuenta",
  yourAccountSub: "Tus datos personales, domicilios, avisos y cerrar sesión.",
  noContact: "El consultorio no cargó un teléfono para mostrar acá.",
} as const;
