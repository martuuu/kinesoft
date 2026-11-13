/**
 * BC1 · ZF1 (ZA-5): cuánto va a inflar un .xlsx ANTES de dárselo a ExcelJS.
 *
 * Por qué: el tope de 4 MB de la subida es sobre los bytes COMPRIMIDOS, y `wb.xlsx.load` descomprime todo el zip en
 * memoria. Un .xlsx armado (o recibido de un tercero) de 4 MB con un `sharedStrings.xml` de varios GB tumba la función
 * de Vercel antes de llegar a contar filas. Acá se lee SOLO el directorio central del zip (el índice que está al final)
 * y se suman los tamaños sin comprimir que declara cada entrada; el lector rechaza si pasa de 64 MB o de 500 entradas.
 * Un export real de 10.000 pacientes infla a unos pocos MB y trae ~10 entradas.
 *
 * Límite conocido: los tamaños los declara el propio archivo. Un zip que MIENTA en el directorio central pasa este
 * chequeo; lo frena recién JSZip si valida contra lo que infla. Es una cota barata contra el caso común (un zip bomb
 * clásico declara sus tamaños reales), no una garantía.
 *
 * Puro (sin `server-only` ni dependencias): lo prueba `tests/unit/imp-zf1.test.ts` con zips sintéticos.
 * Formato: APPNOTE.TXT de PKWARE §4.3.12 (directorio central) y §4.3.16 (EOCD).
 */

/** Tope de bytes SIN comprimir que se le deja inflar a ExcelJS. */
export const XLSX_MAX_UNCOMPRESSED = 64 * 1024 * 1024;
/** Tope de entradas del zip (un .xlsx normal trae 10-20). */
export const XLSX_MAX_ENTRIES = 500;

export type ZipStats = { entries: number; uncompressed: number };

const EOCD_SIG = 0x06054b50;
const CDH_SIG = 0x02014b50;
const EOCD_MIN = 22;
const CDH_MIN = 46;

/**
 * Entradas y bytes sin comprimir según el directorio central; `null` si no es un zip legible (sin EOCD, directorio
 * fuera del archivo, firma rota). ZIP64 (marcadores 0xFFFF / 0xFFFFFFFF) da `Infinity`: un .xlsx de pacientes nunca lo
 * necesita y no vale la pena leer el registro extendido para aceptarlo.
 */
export function zipCentralDirectoryStats(bytes: Uint8Array): ZipStats | null {
  const len = bytes.byteLength;
  if (len < EOCD_MIN) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, len);
  // El EOCD está al final, seguido de un comentario de hasta 65.535 bytes: se busca la firma hacia atrás.
  let eocd = -1;
  for (let i = len - EOCD_MIN; i >= Math.max(0, len - EOCD_MIN - 0xffff); i--) {
    if (view.getUint32(i, true) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const total = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (total === 0xffff || cdOffset === 0xffffffff) return { entries: Infinity, uncompressed: Infinity };
  if (cdOffset > eocd) return null;

  let pos = cdOffset;
  let uncompressed = 0;
  for (let n = 0; n < total; n++) {
    if (pos + CDH_MIN > eocd || view.getUint32(pos, true) !== CDH_SIG) return null;
    const size = view.getUint32(pos + 24, true);
    if (size === 0xffffffff) return { entries: Infinity, uncompressed: Infinity };
    uncompressed += size;
    pos += CDH_MIN + view.getUint16(pos + 28, true) + view.getUint16(pos + 30, true) + view.getUint16(pos + 32, true);
  }
  return { entries: total, uncompressed };
}
