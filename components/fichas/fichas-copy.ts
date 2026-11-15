/**
 * [FC-3k] Copy único de la UI de fichas (voseo rioplatense). Los literales de §24.7 / Anexo B del brief de T4 van
 * TAL CUAL (los busca el QA y el e2e por texto): «Guardar ficha», «Insertar estructura», «Sin formato», «Hacer
 * principal», «Compartida · desactualizada», etc. Lo que dicen las actions (rechazos) vive en `CLINICAL_NOTE_COPY`,
 * `DIAGNOSIS_COPY`, `HC_DOC_ERROR_COPY` y `HC_EXPORT_COPY`: acá no se repite.
 *
 * Por qué un solo archivo para nueve sesiones: el renombre «evolución» → «ficha» (FC-3h) dejó claro que el copy
 * repartido en cada componente diverge («Nueva ficha» en un lado, «Cargar ficha» en otro para lo mismo). Cada sesión
 * de T4d/T4e es dueña de SU bloque (indicado en el comentario); sumar una clave a otro bloque es un handoff.
 * `CLINICAL_NOTE_KIND_LABEL.EVOLUTION` sigue siendo «Evolución» (FC-UI-D1: es el tipo, no el sustantivo genérico).
 */

/** Inicio de la HC (FC-3e1). */
export const HC_HOME_COPY = {
  tabLabel: "Historia clínica",
  print: "Imprimir historia clínica",
  // ZB-11 (BC2, C-HCR8): el PDF por paciente trae solo lo que ve quien lo pide; «completa» le mentía al colega con
  // una ficha compartida. El completo de verdad es el export del consultorio (Configuración).
  downloadRecord: "Descargar historia clínica (PDF)",
  downloadRecordTitle: "Lo tuyo y lo que te compartieron",
  preparingPdf: "Preparando el PDF…",
  moreActions: "Más acciones de la historia clínica",
  importWord: "Importar fichas de Word",
  backupFolder: "Carpeta de respaldo",
  composerBar: "Nueva ficha",
  loadMore: "Cargar más",
  // ZB-4 (BC2): con fichas de otros profesionales ocultas, «Todavía no hay fichas» era falso. Esto es cierto en todos
  // los casos y no delata si hay HC ajena (mismo patrón que Archivos).
  empty: "Todavía no tenés fichas de este paciente ni te compartieron ninguna.",
  emptyHint: "Escribí la primera arriba o desde el turno en la agenda.",
  draftDot: "Hay una ficha sin guardar",
} as const;

/** Formulario único (FC-3c). */
export const FICHA_FORM_COPY = {
  newTitle: "Nueva ficha",
  editTitle: "Editar ficha",
  amendTitle: "Enmendar",
  patientPrefix: "Paciente:",
  kindLabel: "Tipo",
  titleLabel: "Título (opcional)",
  titlePlaceholder: "Ej.: Control de rodilla",
  bodyLabel: "Ficha",
  amendBodyLabel: "Enmienda",
  bodyPlaceholder: "Escribí la ficha…",
  occurredAtLabel: "Fecha y hora",
  bookingLabel: "Turno",
  noBooking: "Sin turno",
  changeBooking: "Cambiar turno",
  diagnosesLabel: "Diagnósticos",
  setActiveDiagnosis: "Usar como diagnóstico activo del paciente",
  setActiveDiagnosisHint: "Se actualiza el diagnóstico que se ve en el perfil.",
  save: "Guardar ficha",
  saveEdit: "Guardar cambios",
  saveAmend: "Guardar enmienda",
  amendHint: "La enmienda se agrega debajo de la ficha original, que queda como estaba.",
  amendCarriedHint: "Copiamos tu texto: dejá solo lo que agrega o corrige.",
  /** [CF-UI1 · M] Igual que `CLINICAL_NOTES_UI_COPY.editWindowAfterHint`: a las 24 h no se bloquea, pasa a enmienda. */
  editWindowAfterHint: "Después se puede editar, pero queda como enmienda.",
  /** T4-Z (handoff de ZF3): antes armado a mano en ficha-form. */
  amendOf: (date: string, author: string) => `Enmienda a la ficha del ${date} de ${author}.`,
  /** T4-Z A1: título y diagnósticos plegados en el composer inline hasta que se piden. */
  addExtras: "Agregar título y diagnósticos",
  occurredAtRequired: "Elegí la fecha y la hora.",
  saveShortcut: "Ctrl o ⌘ + Enter",
  saving: "Guardando…",
  cancel: "Cancelar",
  discard: "Descartar",
  discardConfirm: "¿Descartás la ficha? Lo que escribiste se pierde.",
  dirtyMessage: "Tenés una ficha sin guardar. Si cerrás, se pierde.",
  saved: "Ficha guardada",
  savedEdit: "Cambios guardados",
  savedAmend: "Enmienda guardada",
  amendInstead: "Enmendar",
  network: "No se pudo guardar. Revisá la conexión y probá de nuevo.",
} as const;

/** Editor (FC-3a). */
export const HC_EDITOR_COPY = {
  toolbarLabel: "Formato de la ficha",
  bold: "Negrita",
  italic: "Cursiva",
  underline: "Subrayado",
  // T4-Z: «Título» a secas se confundía con el título de la ficha (campo aparte del formulario).
  heading: "Título de sección",
  subheading: "Subtítulo de sección",
  bulletList: "Lista con viñetas",
  orderedList: "Lista numerada",
  undo: "Deshacer",
  redo: "Rehacer",
  insertStructure: "Insertar estructura",
  insertStructureDone: "La ficha ya tiene todos los títulos.",
  plainMode: "Sin formato",
  plainModeHint: "Escribís en texto simple (útil con algunos teclados de Android).",
  loading: "Cargando el editor…",
  /** `{n}` / `{max}` con separador de miles es-AR. */
  counter: (n: number, max: number) => `${n.toLocaleString("es-AR")} / ${max.toLocaleString("es-AR")}`,
  charsLeft: (n: number) => `Te quedan ${n.toLocaleString("es-AR")} ${n === 1 ? "carácter" : "caracteres"}`,
  /** handoff ZF4 (lo aplica MB2-HC): el fallback de `hc-editor-field.tsx` decía lo mismo. */
  overBy: (n: number) => `Te pasaste por ${n.toLocaleString("es-AR")} ${n === 1 ? "carácter" : "caracteres"}`,
} as const;

/**
 * [MB2-HC · C-MB2-HC] Ficha rápida del celular (`FichaDrawer variant="quick"`). Copy del prototipo aprobado
 * (`design_source/mb2/ficha-390.html`). El rótulo del texto sigue siendo «Ficha» (`FICHA_FORM_COPY.bodyLabel`): es el
 * nombre accesible que buscan el QA y el e2e, igual que en el Drawer de siempre.
 */
export const QUICK_FICHA_COPY = {
  placeholder:
    "Cómo llegó, qué trabajaron y cómo se fue. Escribí como en una libreta: si querés, después le das formato.",
  hint: "Se guarda como texto. Sin formato, la ficha abre al instante.",
  words: (n: number) => `${n.toLocaleString("es-AR")} ${n === 1 ? "palabra" : "palabras"}`,
  format: "Dar formato",
  more: "Más datos",
  // El prototipo decía «tipo, título, diagnósticos»; la fecha también va acá (sin turno es la única forma de fecharla).
  // BC2 (U-FICHA): y «Quién la ve» (decisión 8: «Solo yo» por default).
  moreHint: "tipo, título, fecha, diagnósticos y quién la ve",
} as const;

/** Diagnósticos (FC-3b). */
export const DIAGNOSIS_FIELD_COPY = {
  label: "Diagnósticos",
  principal: "Principal",
  makePrincipal: "Hacer principal",
  remove: "Quitar",
  favoriteOn: "Agregar a favoritos",
  favoriteOff: "Sacar de favoritos",
  add: "Agregar diagnóstico",
  searchPlaceholder: "Buscá por código o nombre",
  favorites: "Favoritos",
  recents: "Recientes",
  /** «Crear "{texto}" como diagnóstico propio» (literal de §24.7). */
  createOwn: (text: string) => `Crear "${text}" como diagnóstico propio`,
  asFreeText: (text: string) => `Usar "${text}" como texto libre`,
  noResults: "No encontramos diagnósticos con ese texto.",
  retiredChip: "Código no vigente",
  max: "Podés cargar hasta 5 diagnósticos.",
  searching: "Buscando…",
  hint: "Escribí al menos 2 letras o un código.",
  creating: "Creando…",
  favoriteFailed: "No pudimos guardar el favorito. Probá de nuevo.",
} as const;

/** Tarjeta y menú (FC-3e2). */
export const FICHA_CARD_COPY = {
  imported: "Importada",
  lateEntry: "Carga tardía",
  // CZ-HCU (HCR-U-FICHA-H1): «Compartida» (con el paciente) quedaba al lado de «Compartida con Ana» (con un colega, BC2)
  // y se leían como lo mismo. El chip dice ahora A QUIÉN. `sharedStale` y `sharedOn` ya nombran al paciente o el estado.
  shared: "Con el paciente",
  sharedStale: "Compartida · desactualizada",
  showMore: "Ver todo",
  showLess: "Ver menos",
  menuLabel: "Acciones de la ficha",
  /** Nombre del botón «⋯» (T4-Z): con la fecha, para distinguir una tarjeta de otra en la lista de botones. */
  menuTrigger: (date: string) => `Más acciones de la ficha del ${date}`,
  pdf: "PDF",
  word: "Word",
  saveToFolder: "Guardar en la carpeta",
  share: "Compartir con el paciente",
  shareCurrent: "Compartir la versión actual",
  unshare: "Dejar de compartir",
  amend: "Enmendar",
  versions: "Versiones",
  void: "Anular",
  downloading: "Preparando el archivo…",
  // 503 vacío = el audit de la descarga falló y la ruta no mandó nada a propósito (C-FC7: sin audit no hay bytes).
  downloadUnavailable: "No pudimos registrar la descarga, así que no se hizo. Probá de nuevo en un rato.",
  downloadSession: "Tu sesión se cerró. Volvé a entrar para descargar.",
  downloadNetwork: "No pudimos descargar el archivo. Revisá la conexión y probá de nuevo.",
  importedFrom: (fileName: string) => `Importada de «${fileName}»`,
  sharedOn: (when: string) => `Compartida con el paciente el ${when}`,
  sharedStaleHint: "La ficha cambió después de compartirla: el paciente ve la versión anterior.",
  lateEntryHint: "Cargada más de 24 h después de la atención.",
  /** CF5-H: título del toast de error (la descripción es el motivo del server o el de la red). */
  unshareFailedTitle: "No pudimos dejar de compartir la ficha",
  /** CF5-H: mientras corre (el «⋯» queda ocupado; antes no había ninguna señal hasta el toast). */
  unsharing: "Dejando de compartir…",
} as const;

/** Compartir (FC-3e2, `ShareFichaDialog`). */
export const SHARE_FICHA_COPY = {
  title: "Compartir con el paciente",
  // T4-Z (A2): el copy anterior prometía portal y mail aunque el paciente no tuviera ninguno de los dos.
  body: "Va a quedar en el portal del paciente, en «Documentos», como PDF. Si todavía no tiene portal, te ofrecemos invitarlo.",
  notify: "Avisarle por mail (el mail no incluye datos de la ficha)",
  /** M-3: a qué cuenta del portal va (email enmascarado que arma el server, nunca el completo). */
  portalAccount: (maskedEmail: string) => `Lo va a ver la cuenta del portal ${maskedEmail}.`,
  confirm: "Compartir",
  reshareBody: "La ficha cambió desde que la compartiste. Se reemplaza el documento del portal por la versión actual.",
  reshareConfirm: "Compartir la versión actual",
  /** Sin portal y sin email para invitarlo (con email se usa `PATIENT_DOCUMENT_COPY.sharedNoPortal`). */
  sharedNoPortalNoEmail: "Listo: la ficha quedó compartida. El paciente todavía no tiene portal.",
  invite: "Invitar al portal",
  noEmail: "El paciente no tiene email cargado: agregalo en sus datos para invitarlo al portal.",
  shared: "Ficha compartida",
  emailSkipped: "Se compartió, pero no le mandamos el mail: ya le avisamos varias veces en la última hora.",
  unshareConfirm: "¿Dejás de compartir la ficha? El paciente deja de verla en el portal.",
  unshared: "La ficha ya no se comparte",
  sharing: "Compartiendo…",
  shareNetwork: "No pudimos compartir la ficha. Revisá la conexión y probá de nuevo.",
  inviting: "Invitando…",
  invited: "Le mandamos la invitación al portal. Cuando entre, va a ver la ficha en «Documentos».",
  inviteFailed: "No pudimos mandar la invitación. Probá de nuevo en un rato.",
  close: "Cerrar",
  cancel: "Cancelar",
} as const;

/**
 * Importar Word (FC-3f): `WORD_IMPORT_COPY` vive en `fichas-copy-deferred.ts` (FC-3i1). Solo lo lee el drawer diferido
 * y webpack reparte por módulo: acá viajaba en el first load de /pacientes/[id] (§24.9).
 */

/** Carpeta de respaldo (FC-3g). */
export const BACKUP_COPY = {
  title: "Carpeta de respaldo",
  intro:
    "Cada ficha que guardes se copia como PDF en una carpeta de esta computadora. Si la editás, enmendás o anulás desde acá, el archivo se reemplaza.",
  soloUser: "Esta computadora la uso solo yo",
  soloUserHint: "Los PDF tienen datos de salud: no elijas una carpeta compartida.",
  choose: "Elegir carpeta",
  change: "Cambiar carpeta",
  forget: "Dejar de usar la carpeta",
  ready: (folder: string) => `Guardando en «${folder}»`,
  needsPermission: "El navegador pide permiso de nuevo: se te va a preguntar al guardar.",
  unsupported:
    "Este navegador no permite elegir una carpeta. Usá Chrome o Edge en una computadora; mientras tanto, el PDF se descarga.",
  savedToFolder: (path: string) => `Guardada en ${path}`,
  downloaded: "Se descargó el PDF",
  saving: "Guardando en la carpeta…",
  failed: "No pudimos guardar el PDF. Probá de nuevo.",
  checking: "Revisando la carpeta…",
  grant: "Dar permiso ahora",
  permissionDenied:
    "El navegador no dio permiso para escribir en la carpeta: el PDF no se guardó. Probá de nuevo y elegí «Permitir».",
  folderMissing: "No encontramos la carpeta de respaldo (¿la moviste o la borraste?). Elegila de nuevo.",
  chooseFailed: "No pudimos usar esa carpeta. Probá con otra.",
  soloUserRequired: "Tildá la casilla para elegir la carpeta.",
  close: "Cerrar",
} as const;

/**
 * Configuración (FC-3i): `FICHAS_SETTINGS_COPY` vive en `components/configuracion/panels/fichas-settings-copy.ts`.
 * Mismo motivo que `WORD_IMPORT_COPY` (FC-3i1, §24.9): este archivo viaja en el first load de /pacientes/[id] y
 * webpack no saca el bloque que esa ruta no usa (medido: +~1,3 kB gz en /pacientes/[id] con el copy acá).
 */
