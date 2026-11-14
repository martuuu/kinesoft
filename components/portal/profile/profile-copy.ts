/**
 * [PP-UI-PERFIL] Copy del Perfil (hub y consultorio) y de los Ajustes del portal, del prototipo aprobado
 * (`design_source/pp0/hub.html` «Perfil», «Ajustes»; `consultorio.html` «Perfil en el consultorio»), con las enmiendas
 * del plan §33: «Quitar» y no «Borrar» (D-PP-20), sin «Anular pedido» (hallazgo 63) y sin el tag «Ingresás con Google»
 * (hallazgo 67). Voseo. BC4 (ARC-U-PORT, C-ARC8): «Eliminar mi cuenta» ARCHIVA la cuenta en el acto (ya no es el pedido
 * al soporte de G3) y los domicilios quitados se restauran desde Ajustes («Domicilios quitados»).
 *
 * Sin imports a propósito: lo leen las islas de cliente (ver `profile-format.ts`). Los textos que ya fija el contrato de
 * la cuenta (`BILLING_DATA_LEGEND`, `NO_CARDS_NOTE`, `ADDRESSES_FOOT`, `PROPAGATION_FOOT`…) NO se copian acá: las pages
 * server los importan de `lib/patient-user-profile-types.ts` y los pasan.
 */

export const PROFILE_COPY = {
  title: "Perfil",
  back: "Perfil",
  personal: "Datos personales",
  addresses: "Domicilios",
  billing: "Datos de facturación",
  name: "Nombre y apellido",
  firstName: "Nombre",
  lastName: "Apellido",
  documentId: "DNI",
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
  // BC4 (C-ARC8): «Quitar» archiva con motivo `user`; vuelve con [Restaurar] en Ajustes › «Domicilios quitados».
  removeText:
    "Deja de aparecer en tu perfil. Si era el principal, pasa a serlo el que cargaste primero. Podés restaurarlo desde Ajustes.",
  removeConfirm: "Sí, quitarlo",
  cancel: "Volver",
  billingName: "Nombre o razón social",
  billingKind: "Tipo de documento",
  billingNumber: "Número",
  billingCondition: "Condición frente al IVA",
} as const;

export const SETTINGS_COPY = {
  title: "Ajustes",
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
} as const;

/**
 * BC4 (C-ARC8): «Domicilios quitados» en Ajustes. Solo los que quitó el paciente (`archivedReason` user o NULL, máx. 20,
 * `getMyArchivedAddresses`); los que se fueron con la cuenta no aparecen (vuelven solo si Plataforma restaura la cuenta).
 */
export const ARCHIVED_ADDRESSES_COPY = {
  title: "Domicilios quitados",
  /**
   * ZB-15: pie de la lista de Domicilios del Perfil, link a Ajustes (antes solo lo decía una vez el aviso de quitar).
   * Siempre, sin saber si hay alguno quitado: leerlo sumaría sentencias a `/portal/perfil` (la cuenta sale en 3).
   */
  hint: "Los que quites quedan en Ajustes.",
  foot: "Los que quitaste de tu perfil. Al restaurar uno, vuelve a tus domicilios.",
  removedOn: (date: string) => `Quitado el ${date}`,
  restore: "Restaurar",
  restoring: "Restaurando…",
  restoreAria: (address: string) => `Restaurar ${address}`,
  restored: "Listo: volvió a tus domicilios.",
} as const;

export const CLINIC_PROFILE_COPY = {
  title: "Perfil",
  lead: (clinic: string) => `Tus datos en ${clinic}`,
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
  yourAccount: "Tu cuenta",
  yourAccountSub: "Datos personales, domicilios, facturación y avisos",
  noContact: "El consultorio no cargó un teléfono para mostrar acá.",
} as const;
