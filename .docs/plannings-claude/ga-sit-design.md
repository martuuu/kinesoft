# GA · SIT-D — Diseño técnico del sitio del consultorio en niveles

> Sesión **SIT-D** del plan «GA» (§38; `~/.claude/plans/necesito-que-asumas-el-nifty-flask.md` §2, §2b, §5.3, §7.2, §9,
> §11). 20-nov-2026. **Solo lectura del código**: este documento es la única escritura. No se tocó la app, no se corrió
> nada, no se leyó ningún `.env*`.
>
> Entradas: los prototipos elegidos en `brand-kit/prototipos/sit-0-sitio/` (`base.html`, `sitio-a/b/c.html`,
> `configuracion.html` —el editor aprobado— y `NOTAS.md`), los de BIL-0 (`brand-kit/prototipos/bil-0-planes/`, de donde
> sale el copy aprobado del ciclo del Sitio bonificado), ADR-036 y ADR-038, y el código actual de la sede.
>
> **Precondición dura (plan §1):** el push único de CF6 (M36 → M40) va primero. **M41 no se escribe antes.**

**IDs de este diseño.** Olas «SIT-W0..W4» y «SIT-Z» (no se usa «SIT-0»: así se llamaron los prototipos del 19-nov).
Contratos «C-SIT1..12». Decisiones con default «D-SIT-1..27» (§9; no son las D-GA-n). Tests `[GA-SIT-<sesión>-<n>]`.
Migración **M41** = `20261123120000_ga_sitio_niveles`. ADR reservado: **ADR-056** (sitio en niveles).

---

## 0. Resumen ejecutivo

1. **El nivel no es una columna: se calcula.** Una tabla nueva de **otorgamientos** (`TenantSiteGrant`) dice quién le
   dio el Sitio a un consultorio (compra única, bonificación, Plataforma a mano, o «ya lo tenía») y hasta cuándo. El
   nivel efectivo (`BASE` | `SITIO`) lo calcula una función pura con la hora actual, igual que hoy se calcula el acceso
   del consultorio (`tenantAccessFor`). Nada se «degrada» escribiendo: un otorgamiento vence o se recupera cambiando una
   fecha, y el contenido nunca se toca.
2. **Todo lo nuevo va en tres tablas nuevas** (`TenantSite`, `TenantSiteGrant`, `TenantSiteImage`), más una columna en
   `Location` y un CHECK en `Practitioner`. **`Tenant` no se altera** (es la tabla más caliente: viaja en cada request).
   El código viejo desplegado no ve nada nuevo y sigue andando.
3. **Las fotos van al bucket privado que ya existe** (`practice-assets`, 1 MB, JPEG) y se sirven por una ruta propia
   cacheable, como el logo. Sin tareas nuevas de consola.
4. **La página sigue siendo ISR sin JS propio.** Cinco diseños nuevos (Base ×2, Sitio ×3) más el actual, que queda
   como «diseño clásico» para los sitios ya publicados hasta que elijan estilo. El contenido pesado del Sitio va en una
   segunda entrada de cache por consultorio, para no pasar el tope silencioso de 2 MB del data cache.
5. **La demo es una ruta `/v/<token>`** con un token firmado (sin tabla), sin indexar y con vencimiento. La misma ruta
   alimenta la vista previa del editor (un `<iframe>`: cero JS nuevo en `/configuracion`).
6. **Antes de BIL** todo se habilita a mano desde Plataforma y «Pedir el Sitio» abre un ticket. **BIL no escribe la
   tabla de otorgamientos**: llama a un escritor único (contrato C-SIT10).

Hallazgos del relevamiento que cambian supuestos del prototipo:

| # | Hallazgo | Evidencia | Consecuencia |
|---|---|---|---|
| H1 | `Practitioner.bio` **no tiene editor** en la app: la columna existe desde el init pero nadie la escribe ni la lee (solo el export). El prototipo la marca «Ya existe». | `prisma/schema.prisma` (modelo `Practitioner`), `lib/tenant-export-logic.ts:92`; ningún componente la usa | Hay que construir su editor (en «Mi perfil») y ponerle CHECK. No es «prender un dato». |
| H2 | `Service.description` **ya es pública** en el turnero. | `lib/public-booking-read-internal.ts:152, 330`; `lib/public-booking-types.ts:63` | Publicarla en el sitio no abre nada nuevo: la revisión de privacidad es trivial. |
| H3 | Toda la app responde `X-Frame-Options: DENY`. | `next.config.mjs:295` (+ `frame-ancestors 'none'` en la CSP Report-Only, `:149`) | La vista previa en `<iframe>` del editor **no anda** sin una excepción de headers para su ruta. |
| H4 | Con `TENANT_ACCESS_ENFORCEMENT=enforce`, un consultorio en solo lectura **no publica nada** (la sede da 404). El copy aprobado de BIL-0 dice «tu página vuelve al Base». | `lib/clinic-site-internal.ts` (`publicSurfacesOpenFor` en el filtro del snapshot); `bil-0-planes/avisos.html` | Hay que decidir (D-SIT-15) y, si vale el copy, cambiar el gate de la sede. |
| H5 | El snapshot global ya está cerca del tope: 200 sedes × 5 profesionales × 10 servicios se testean contra 1 MB. | `tests/unit/clinic-site-logic.test.ts:265` (`[CF3-SDK10]`) | Presentaciones, descripciones y galería no caben ahí: van en una entrada aparte por consultorio. |
| H6 | Hoy la sede **sí** arma precios en el DTO (`priceCents`) pero la página no los pinta. | `lib/clinic-site-types.ts` (`service.priceCents`); `components/sede/sede-page.tsx` sin `formatARS` | «Mostrar valores» es una decisión de render más un interruptor, no un dato nuevo. |
| H7 | El enum `SupportTicketSource` revienta al código viejo si aparece un valor nuevo. | Comentario del modelo `SupportThread` en `schema.prisma` | «Pedir el Sitio» **reusa** el origen `PLAN_CHANGE`; M41 no toca ese enum. |
| H8 | La obra social no invalida el snapshot de la sede (solo su propio tag). | `lib/insurers.ts` (solo `tags.insurers`) vs. `lib/services.ts:75-77` | Preexistente (hasta 10 min de demora). Se anota para SIT-W1, no bloquea. |

---

## 1. Modelo de datos y M41 (`ga_sitio_niveles`)

### 1.1 Decisiones de forma (y por qué)

**(a) Otorgamientos en tabla, nivel calculado.** Se descartó `Tenant.siteTier` como columna:
- La bonificación se cae y vuelve por **fecha** (fin del período pago, fin de la gracia). Una columna obligaría a un
  cron que «degrade» y otro que «restaure»; una fecha se evalúa al armar el snapshot (cada 10 min) y listo.
- Un consultorio puede tener **más de un motivo** a la vez (bonificado y después lo compra; «ya lo tenía» y además
  Plataforma). Con una columna hay que decidir cuál pisa a cuál. Con filas, el nivel es «¿hay alguno vivo?».
- Queda el historial (quién, cuándo, por qué, cuánto), que BIL necesita para no bonificar dos veces.
- El nivel no viaja en cada request (solo lo leen el snapshot, «Sitio web», Plataforma y las subidas de fotos): no
  necesita estar en `Tenant`.

**(b) `TenantSite` 1:1 y no más columnas en `Tenant`.** `Tenant` ya tiene ~70 columnas y un `updatedAt` que hace de CAS
para Plataforma, los entitlements y «Sitio web» a la vez. La configuración nueva del sitio (estilo, interruptores,
Instagram, «Antes de venir») va en una tabla propia con su propio `updatedAt`. Ventajas: M41 **no toma ningún lock
sobre `Tenant`**, subir una foto no vuelve «viejo» el formulario abierto, y el Titular no choca con un cambio de plan.
Lo que ya existe (`siteEnabled`, `siteEnabledAt`, `siteTagline`, `publicDescription`, `palette`, contacto) **se queda
donde está**: no se mueve nada (expand/contract).

**(c) TEXT + CHECK, sin enums de Postgres** (convención de M38: «Sin enums (TEXT + CHECK)»). Un valor nuevo de enum
rompe al cliente de Prisma viejo si hay que volver atrás el código (H7).

**(d) La fila de `TenantSite` es perezosa.** No hay backfill: sin fila = valores por defecto (`siteConfigOf(row | null)`,
función pura). El primer guardado hace upsert.

### 1.2 Objetos, uno por uno

#### Tabla `TenantSite` (configuración del sitio; RLS de tenant, categoría por defecto)

| Columna | Tipo | Default | CHECK / nota |
|---|---|---|---|
| `tenantId` | TEXT PK | — | FK → `Tenant(id)` `ON DELETE CASCADE` (configuración, como `BookingPaymentPolicy`) |
| `baseLayout` | TEXT NOT NULL | `'SPLIT'` | `TenantSite_baseLayout_check`: `IN ('CENTERED','SPLIT')`. Default = «Partida» (D-SIT-3) |
| `template` | TEXT NULL | — | `TenantSite_template_check`: `IS NULL OR IN ('CALIDA','PRECISA','EDITORIAL')`. **NULL = diseño clásico** (el de hoy; solo lo conservan los sitios ya publicados, §2) |
| `instagram` | TEXT NULL | — | `TenantSite_instagram_check`: `IS NULL OR "instagram" ~ '^[a-z0-9_]([a-z0-9._]{0,28}[a-z0-9_])?$'`. Usuario sin `@`, en minúsculas |
| `visitNote` | TEXT NULL | — | «Antes de venir». `TenantSite_visitNote_check`: `IS NULL OR (char_length BETWEEN 1 AND 240 AND ~ '\S' AND !~ '[[:cntrl:]]')` (una línea) |
| `showPractitioners` `showBios` `showServices` `showServiceDescriptions` `showHours` `showLocations` `showCoverages` `showVisitNote` `showGallery` | BOOLEAN NOT NULL | `true` | Interruptores de sección del editor. Una sección prendida sin contenido no se pinta |
| `showPrices` | BOOLEAN NOT NULL | **`false`** | «Mostrar los valores», por encima de `Practitioner.showPublicPrice` (D-SIT-6) |
| `requestedAt` | TIMESTAMP(3) NULL | — | «Pedido enviado» (§7.2) |
| `requestedPayment` | TEXT NULL | — | `IN ('ONE_TIME','ANNUAL')` |
| `requestedTemplate` | TEXT NULL | — | mismo dominio que `template` |
| `requestedByUserId` | TEXT NULL | — | sin FK (rastro, molde `archivedByUserId`) |
| `requestThreadId` | TEXT NULL | — | sin FK: el ticket que abrió el pedido |
| `previewNonce` | INTEGER NOT NULL | `0` | Sube para anular los links de vista previa emitidos (§5). `CHECK >= 0` |
| `createdAt` / `updatedAt` | TIMESTAMP(3) NOT NULL | `CURRENT_TIMESTAMP` | `updatedAt` = CAS propio del editor |

CHECK compuesto `TenantSite_request_check`: `("requestedAt" IS NULL) = ("requestedPayment" IS NULL)` y, sin pedido,
`requestedTemplate`/`requestedByUserId`/`requestThreadId` en NULL.

#### Tabla `TenantSiteGrant` (otorgamientos; **TENANT_READONLY**: el consultorio la lee, solo el canal service la escribe)

Por qué solo lectura para el consultorio: es plata. La app del consultorio no se puede otorgar el Sitio sola (mismo
criterio que `SaasAdjustment`, `scripts/guard-tenant-isolation.mjs`).

| Columna | Tipo | CHECK / nota |
|---|---|---|
| `id` | TEXT PK | cuid; el backfill usa `'sitegrant_legacy_' \|\| "Tenant"."id"` (determinista: se puede re-correr) |
| `tenantId` | TEXT NOT NULL | FK → `Tenant(id)` **`ON DELETE RESTRICT`** (explica plata) |
| `source` | TEXT NOT NULL | `TenantSiteGrant_source_check`: `IN ('LEGACY','PLATFORM','PURCHASE','ANNUAL_BONUS')` |
| `startsAt` | TIMESTAMP(3) NOT NULL | default `CURRENT_TIMESTAMP` |
| `endsAt` | TIMESTAMP(3) NULL | NULL = sin fecha de fin. Es el «hasta cuándo sigue» |
| `endsReason` | TEXT NULL | `IN ('SUBSCRIPTION_CANCELLED','SUBSCRIPTION_UNPAID','PLAN_NOT_ELIGIBLE','MANUAL')` |
| `revokedAt` / `revokedReason` / `revokedByUserId` | TIMESTAMP(3) / TEXT / TEXT NULL | Los tres o ninguno; motivo de 3..500. Revocar es decisión de Plataforma (reintegro, error); vencer es `endsAt` |
| `amountCents` | INTEGER NULL | Lo cobrado en una compra registrada a mano. `>= 0` y solo con `source = 'PURCHASE'` |
| `note` | TEXT NULL | ≤ 500 |
| `grantedByUserId` | TEXT NULL | sin FK; NULL = sistema (backfill, y BIL más adelante) |
| `createdAt` / `updatedAt` | TIMESTAMP(3) NOT NULL | |

CHECKs de fila:
- `TenantSiteGrant_ends_check`: `("endsAt" IS NULL) = ("endsReason" IS NULL)` y `"endsAt" IS NULL OR "endsAt" > "startsAt"`.
- `TenantSiteGrant_permanent_check`: `"source" NOT IN ('LEGACY','PURCHASE') OR "endsAt" IS NULL` (lo comprado y lo que
  ya se tenía no vencen: solo se revocan).
- `TenantSiteGrant_revoked_check` (trío) y `TenantSiteGrant_amount_check`.

Índices:
- `TenantSiteGrant_tenantId_idx` (`tenantId`).
- **PARCIAL ÚNICO** `TenantSiteGrant_live_key` (`tenantId`, `source`) `WHERE "revokedAt" IS NULL`: un otorgamiento vivo
  por origen. Renovar la bonificación **extiende** la fila, no crea otra. Hace idempotente al escritor de BIL (un
  webhook repetido da 23505, no dos Sitios). *No se expresa en Prisma: comentario «no borrar si `migrate dev` lo propone».*

**Nivel efectivo** (función pura, `lib/site-tier.ts`): `SITIO` si existe un otorgamiento con `revokedAt IS NULL`,
`startsAt <= now` y (`endsAt IS NULL` o `now < endsAt`). Si no, `BASE`.

#### Tabla `TenantSiteImage` (fotos del sitio; RLS de tenant, categoría por defecto)

| Columna | Tipo | CHECK / nota |
|---|---|---|
| `id` | TEXT PK | cuid generado por el server (es parte de la clave de Storage) |
| `tenantId` | TEXT NOT NULL | FK → `Tenant(id)` `ON DELETE CASCADE` (como `ExerciseImage`) |
| `kind` | TEXT NOT NULL | `IN ('BASE_SIDE','COVER','GALLERY')` |
| `position` | INTEGER NOT NULL | `0` salvo galería (`0..5`): `("kind" = 'GALLERY' AND "position" BETWEEN 0 AND 5) OR ("kind" <> 'GALLERY' AND "position" = 0)` |
| `storageKey` | TEXT NOT NULL | variante grande. `= "tenantId" \|\| '/site/' \|\| "id" \|\| '/l.jpg'` (igualdad exacta: ninguna fila apunta a un logo, una firma o al objeto de otro consultorio) |
| `thumbKey` | TEXT NOT NULL | variante chica. `= "tenantId" \|\| '/site/' \|\| "id" \|\| '/s.jpg'` |
| `width` / `height` | INTEGER NOT NULL | de la grande. Red de seguridad: ancho `600..2400`, alto `450..2400` (la regla de producto es más estricta, §1.3) |
| `thumbWidth` / `thumbHeight` | INTEGER NOT NULL | `300..1200` |
| `sizeBytes` | INTEGER NOT NULL | suma de las dos; `1..2097152` |
| `focusX` / `focusY` | SMALLINT NOT NULL default `50` | `0..100`: el punto que no se recorta cuando cada diseño encuadra distinto |
| `caption` | TEXT NULL | solo galería; `char_length 1..80`, una línea |
| `createdByUserId` | TEXT NOT NULL | sin FK |
| `createdAt` / `updatedAt` | TIMESTAMP(3) NOT NULL | |

Índices:
- `TenantSiteImage_tenantId_kind_idx` (`tenantId`, `kind`, `position`).
- **PARCIAL ÚNICO** `TenantSiteImage_single_key` (`tenantId`, `kind`) `WHERE "kind" IN ('BASE_SIDE','COVER')`: una sola
  imagen lateral y una sola portada. *No borrar si `migrate dev` lo propone.*
- La galería **no** lleva único por posición (reordenar es renumerar todas): el tope de 6 lo custodia la action con
  `pg_advisory_xact_lock(hashtextextended('kinesoft:siteimg:' || tenantId, 0))` (molde `kinesoft:eximg:` de F1).

Sin columnas de archivado: quitar una foto es un **reemplazo de asset** (borrado real del objeto y de la fila, con
auditoría), como el logo, la firma, la foto del profesional y las fotos de ejercicios
(`tests/unit/arc-no-hard-delete.test.ts:202`). Es D-SIT-11; la alternativa (archivar) está descripta ahí.

#### `Location` — una columna

- `"arrivalNote" TEXT NULL` + `Location_arrivalNote_check`: `IS NULL OR (char_length BETWEEN 1 AND 200 AND ~ '\S' AND !~ '[[:cntrl:]]')`.
  «Tocá el timbre 3 A. Hay ascensor.» Va en `Location` porque es de la sede física y la borra con ella.

#### `Practitioner` — un CHECK sobre una columna que ya existe

- `Practitioner_bio_check`: `"bio" IS NULL OR (char_length("bio") BETWEEN 1 AND 400 AND "bio" ~ '\S')`.
  Hoy nadie escribe `bio` (H1), así que no debería haber filas; lo confirma `pre.M41.bioShape` (FAIL si hay alguna que
  no cumple: se resuelve antes, M41 no hace UPDATE de datos).
- **Sin flag nuevo de consentimiento.** La presentación la escribe **cada profesional, la suya**, en «Mi perfil», con
  el aviso «Se publica en el sitio de <consultorio>». Escribirla es el consentimiento; borrarla la retira. El
  consultorio decide si la sección se muestra (`showBios`). Es D-SIT-8.

#### `Service.description` — sin cambios en la base

Ya es pública (H2). El DTO lleva un **extracto de hasta 200 caracteres** (corte en palabra, función pura); no se agrega
CHECK a la columna (hoy admite textos largos y M41 no reescribe datos).

#### RLS

```sql
ALTER TABLE "TenantSite" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TenantSite" FORCE ROW LEVEL SECURITY;
CREATE POLICY "TenantSite_tenant_isolation" ON "TenantSite"
  USING ("tenantId" = app_current_tenant_id()) WITH CHECK ("tenantId" = app_current_tenant_id());
-- ídem "TenantSiteImage_tenant_isolation"
ALTER TABLE "TenantSiteGrant" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TenantSiteGrant" FORCE ROW LEVEL SECURITY;
CREATE POLICY "TenantSiteGrant_tenant_select" ON "TenantSiteGrant"
  FOR SELECT USING ("tenantId" = app_current_tenant_id());
```

`scripts/guard-tenant-isolation.mjs`: `TenantSiteGrant` entra a `TENANT_READONLY`; las otras dos caen en la categoría
por defecto. `npm run guard:isolation` tiene que pasar en SIT-W0.

#### Backfill (una sola sentencia, idempotente)

```sql
INSERT INTO "TenantSiteGrant" ("id","tenantId","source","startsAt","note","createdAt","updatedAt")
SELECT 'sitegrant_legacy_' || t."id", t."id", 'LEGACY', COALESCE(t."siteEnabledAt", CURRENT_TIMESTAMP),
       'Sitio publicado antes de los niveles (D-GA-5)', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "Tenant" t
WHERE t."siteEnabledAt" IS NOT NULL
ON CONFLICT DO NOTHING;
```

Alcance: **todo consultorio que alguna vez publicó** (`siteEnabledAt IS NOT NULL`), aunque hoy lo tenga apagado
(D-SIT-1). `pre.M41.legacySites` lista los slugs antes de aplicar para que Martin vea exactamente a quién le toca.

#### Cabecera obligatoria del SQL (AGENTS §4)

Aditiva: 3 `CREATE TABLE`, 1 `ADD COLUMN` nullable, CHECKs, 4 índices (2 parciales únicos), 3 policies, 1 `INSERT` de
backfill. Ningún DROP, ningún `SET NOT NULL`, ningún enum, **ningún ALTER sobre `Tenant`**. Locks: `Location` y
`Practitioner` (ACCESS EXCLUSIVE corto por el `ADD COLUMN` de catálogo y la validación del CHECK sobre una tabla chica),
al final de la transacción; `lock_timeout 5s`. Drift aceptado: todos los CHECK y los dos parciales. Va **antes** del
deploy.

### 1.3 Imágenes: dónde, cuánto y cómo

**Bucket:** `practice-assets` (privado, 1 MB, `image/png` e `image/jpeg`; ya existe en prod, `.docs/EXTERNAL-CONFIG.md`
§0.11). Claves `<tenantId>/site/<imageId>/l.jpg` y `/s.jpg`, armadas **siempre por el server**. Sin tareas de consola
(D-SIT-10 discute el bucket propio).

| Tipo | Dónde se ve | Recorte | Grande (`l`) | Chica (`s`) | Original mínimo | Tope |
|---|---|---|---|---|---|---|
| `BASE_SIDE` | Lateral izquierdo de Base «Partida» (arriba en el celular) | **1:1** | 1600 × 1600 | 800 × 800 | 1200 × 1200 | 1 |
| `COVER` | Portada de «Cálida» y «Editorial»; imagen para compartir | **4:3** | 1600 × 1200 | 800 × 600 | 1200 × 900 | 1 |
| `GALLERY` | Galería de «Cálida» y «Editorial» | **4:3** | 1200 × 900 | 600 × 450 | 800 × 600 | 6 |

Por qué esos recortes: el lateral de «Partida» mide entre 0,88:1 y 1,3:1 según la pantalla (`base.html`: columna
`1.1fr` a alto completo en escritorio, franja del 42 % en el celular); el cuadrado es el centro de ese rango. La
portada se encuadra distinto en cada estilo (arco 1:1,08 en A, lámina 4:3,4 o 3:4 en C, 1200 × 630 en la OG): por eso
se guarda **un 4:3 más el punto de foco** (`focusX/focusY` → `object-position`), y no un recorte por estilo. Cambiar de
estilo no obliga a subir la foto de nuevo.

**Formato.** Entra JPG, PNG o WebP de hasta 20 MB (lo que ya acepta `PHOTO_INPUT_TYPES`, `lib/photo-resize.ts`). El
navegador recorta y genera **las dos variantes en JPEG** con canvas (calidad 0,82, bajando hasta 0,60 para entrar en
~700 kB la grande y ~200 kB la chica). JPEG y no WebP: Safari no exporta WebP desde canvas, y `readImageInfo` /
`stripImageMetadata` solo entienden PNG y JPEG. Si el original mide menos que el objetivo pero más que el mínimo, no se
agranda.

**Lo que hace el server, en este orden** (molde C-EJ2 de F1 y `lib/practice-assets.ts`):
1. Rate limit: 20 subidas cada 10 min por usuario.
2. `requireTenantSensitive` → consultorio escribible → nivel (`COVER` y `GALLERY` piden Sitio vigente; `BASE_SIDE` no).
3. Cada archivo ≤ 1 MiB **antes** de leerlo a memoria.
4. `readImageInfo` + MIME declarado: **solo JPEG**; un PNG/SVG/HEIC disfrazado es «El archivo no es lo que dice ser.».
5. Dimensiones: proporción del tipo (`|w·3 − h·4| ≤ 4` o `|w − h| ≤ 2`), ancho de la grande entre el mínimo y el
   objetivo, la chica exactamente la mitad (± 1). El tope de ancho corta la bomba de descompresión.
6. `stripImageMetadata` (EXIF con GPS, XMP, comentarios, bytes después del EOI) y se **vuelve a leer**: lo que se
   guarda es lo que se validó.
7. Sube los dos objetos → transacción (lock asesor, tope de galería, reemplazo de la fila única, audit) → **después del
   commit** borra los objetos viejos y revalida. Si la transacción falla, borra los nuevos.

**Metadatos que se guardan:** medidas reales (para `width`/`height` del `<img>`: CLS 0), bytes, foco, epígrafe y quién la
subió. `alt`: el epígrafe en la galería; «Consultorio <nombre>» en la portada; vacío en el lateral (decorativa: el
nombre va escrito encima).

**Logo sobre la imagen de «Partida» (decisión literal de Martin).** El logo se dibuja directo sobre la foto, sin
recuadro, cuando el archivo es PNG (`logoStorageKey` termina en `.png`). Si es JPG no puede tener transparencia: se
muestra dentro de un recuadro blanco redondeado para que no quede un rectángulo cortado, y el editor lo avisa (copy en
§6.5). El texto va sobre un velo del color profundo de la paleta con opacidad ≥ 0,80 debajo del nombre (AA medido en
test, como `br-h-sede-hero`).

### 1.4 El DTO público (`clinicSiteSchema`, sigue `.strict()`)

Campos nuevos, cada uno con su revisión de privacidad:

| Campo | De dónde | Revisión |
|---|---|---|
| `tier: "base" \| "sitio"` | otorgamientos | No es dato personal |
| `baseLayout`, `template: "clasica" \| "calida" \| "precisa" \| "editorial"` | `TenantSite` | Presentación |
| `instagram: string \| null` | `TenantSite.instagram` | Del **consultorio**; nunca el de un profesional |
| `visitNote: string \| null` | `TenantSite.visitNote` | Texto del consultorio |
| `locations[].arrivalNote` | `Location.arrivalNote` | Texto del consultorio sobre el lugar |
| `practitioners[].bio` | `Practitioner.bio` | La escribió esa persona sabiendo que se publica; se omite con `showBios` apagado |
| `services[].description` (extracto ≤ 200) | `Service.description` | Ya pública en el turnero (H2) |
| `images.{baseSide, cover, gallery[]}` = `{ url, thumbUrl, width, height, focusX, focusY, caption }` | `TenantSiteImage` | El editor pide «sin pacientes»; sin metadatos; se retiran en un día (§4.4) |

**C-SIT3 — lo que el nivel no muestra no viaja.** `assembleClinicSite` recorta por nivel y por interruptor **antes** de
cachear: en `BASE` el DTO no trae profesionales, coberturas, descripción, galería, portada, Instagram ni «Antes de
venir» (sí `online.bookingOpen`, calculado antes del recorte, y en «Centrada» la dirección de la sede principal y el
WhatsApp, D-SIT-4). Con `showPrices` apagado, todo `priceCents` es `null`. Un Sitio caído no deja su contenido en el
HTML ni en el cache de Google. Sigue valiendo D-CF3-9: nunca el WhatsApp de un profesional ni el email de nadie.

### 1.5 Precheck y postcheck (`scripts/prod-precheck.ts`)

| Chequeo | Tipo | Qué mira |
|---|---|---|
| `pre.M41.present` | FAIL | M36 → M40 aplicadas; M41 ausente |
| `pre.M41.tablesAbsent` | FAIL | No existen `TenantSite`, `TenantSiteGrant`, `TenantSiteImage` ni `Location.arrivalNote` |
| `pre.M41.bioShape` | FAIL | `SELECT count(*) FROM "Practitioner" WHERE "bio" IS NOT NULL AND (char_length("bio") > 400 OR "bio" !~ '\S')` = 0 |
| `pre.M41.legacySites` | INFO | Slugs con `siteEnabledAt IS NOT NULL` (quién recibe `LEGACY`) y cuáles están apagados hoy |
| `pre.M41.storage` | PASS/WARN | `storage.buckets`: `practice-assets` existe, privado, admite `image/jpeg`, límite ≥ 1 MB |
| `pre.SIT.reservedSlugs` | FAIL | Ningún consultorio ni alias con slug `v` (la ruta de vista previa, §5). Corre siempre, como `pre.WEB.reservedSlugs` |
| `post.M41.objects` | FAIL | 3 tablas, `Location.arrivalNote`, los CHECK por nombre, 4 índices (los 2 parciales con su `WHERE`) |
| `post.M41.rls` | FAIL | `relrowsecurity` y `relforcerowsecurity` en las 3; 1 policy `ALL` en `TenantSite` y `TenantSiteImage`; 1 policy `SELECT` y ninguna de escritura en `TenantSiteGrant` |
| `post.M41.legacy` | FAIL | `count(TenantSiteGrant LEGACY)` = `count(Tenant con siteEnabledAt)` medido en el `--pre` |
| `post.M41.legacyGap` | WARN | **Después del deploy:** consultorios con `siteEnabledAt` posterior a M41 y sin otorgamiento (publicaron con el código viejo entre la migración y el deploy). Se les otorga `LEGACY` desde Plataforma |

**Orden para prod:** `--pre` → backup → `db:prod:deploy` (M41 sola) → `--post` → push → `--post` otra vez para
`legacyGap`. Sin staging hasta ENT-1.

### 1.6 Convivencia con el código viejo (expand/contract)

- El cliente de Prisma desplegado no conoce las tablas ni `arrivalNote`: no las lee ni las escribe.
- Nadie escribe `Practitioner.bio` hoy: el CHECK nuevo no puede rebotar un guardado del código viejo.
- La sede vieja sigue sirviendo el diseño actual a quien tenga `siteEnabled`: M41 no cambia qué se publica.
- Volver atrás el código con M41 aplicada no rompe nada (sin enums nuevos, sin NOT NULL sobre tablas existentes).
- La clave del cache sube a `clinic-site:snapshot:v4`: el código viejo sigue leyendo su `v3` y no mezcla formas.

---

## 2. Qué pasa con lo que existe

| Situación hoy | Después del deploy de SIT |
|---|---|
| **Sitio publicado** (`siteEnabled`) | Recibe `LEGACY` en M41 → nivel **Sitio**, sin costo y sin vencimiento (D-GA-5). `template = NULL` → se sigue viendo **exactamente igual** (diseño clásico, `components/sede/sede-page.tsx`). En «Sitio web» aparece el editor con una invitación: «Tu sitio tiene estilos nuevos». Al elegir uno y guardar, el clásico deja de ofrecerse (confirmación previa, D-SIT-2). |
| **Publicó alguna vez y lo apagó** | También `LEGACY`: si lo vuelve a prender, es Sitio (D-SIT-1). |
| **Nunca publicó** | Nada cambia: `/<slug>` sigue dando 404 (el opt-in de D-CF3-10 se mantiene, D-SIT-19). En «Sitio web» ve el estado **Base** del prototipo: el interruptor apagado, la frase, los colores, la variante de Base y «Mejorá tu sitio». Al prender, se publica la página Base. |
| **Publica entre M41 y el deploy** | Con el código viejo sale el diseño actual y no tiene otorgamiento. `post.M41.legacyGap` lo lista y Plataforma le da `LEGACY` a mano. Con un solo push la ventana es de minutos. |
| **Consultorio nuevo, después del deploy** | Nace en Base, apagado. |

**Ojo comercial (ya está en `NOTAS.md`):** para un consultorio nuevo, Base es *menos* de lo que el producto da gratis
hoy. Los ya publicados no pierden nada. Conviene que el copy de precios y soporte lo tengan presente.

**El diseño clásico no es un sexto estilo elegible.** Queda congelado (sin features nuevas) y se retira en una tanda
posterior cuando ningún consultorio tenga `template IS NULL` con `LEGACY` vivo (lo dirá un chequeo informativo del
precheck). Mientras exista, `tier = sitio` + `template = NULL` = clásico. Un Sitio **nuevo** nunca queda en NULL: el
escritor de otorgamientos fija `template = COALESCE(template, requestedTemplate, 'PRECISA')` («Precisa» no pide ni
una foto: se ve terminada el día que se habilita).

---

## 3. Ciclo de vida del Sitio

### 3.1 Estados

```
                 Plataforma otorga / BIL acredita
   BASE ────────────────────────────────────────────▶ ACTIVO
    ▲  ◀── «Pedir el Sitio» deja PEDIDO (sigue Base)     │
    │                                                    │ baja pedida · renovación impaga ·
    │                                                    │ baja a Individual · fecha manual
    │                                                    ▼
    │        pasa la fecha (nadie escribe nada)     CON FECHA DE FIN
  CAÍDO ◀──────────────────────────────────────────  (endsAt futuro)
    │                                                    │
    └── paga / deshace la baja / Plataforma extiende ────┘──▶ ACTIVO («vuelve tal como estaba»)
```

- **Otorgado → activo:** `grantSiteInTx` inserta la fila; el snapshot se invalida después del commit.
- **Con fecha de fin:** el escritor pone `endsAt` + `endsReason`. El sitio no cambia; cambian los avisos.
- **Caído:** llega `endsAt`. No corre ningún proceso: el próximo armado del snapshot (≤ 10 min) calcula `BASE` y la
  página pasa a la variante de Base del consultorio. `TenantSite` y `TenantSiteImage` **no se tocan**.
- **Vuelve:** `endsAt = NULL` (pago, baja deshecha) o una fecha nueva. El snapshot se invalida y la página vuelve con
  el mismo estilo, fotos y textos.
- **Revocado** (`revokedAt`): solo Plataforma, con motivo. Tampoco borra contenido.

Precisión sobre ISR: después de `endsAt`, la primera visita puede recibir todavía el HTML anterior (Next sirve lo
cacheado y regenera en segundo plano); la siguiente ya ve Base. Es aceptable; BIL puede sumar un `revalidateTag` en su
cron diario para los que vencieron ese día.

### 3.2 Qué hace caer cada origen

| Origen | ¿Vence? | Cuándo |
|---|---|---|
| `LEGACY` | No | Solo si Plataforma lo revoca |
| `PURCHASE` ($ 149.000) | No | Solo si Plataforma lo revoca (reintegro) |
| `PLATFORM` | Opcional | Si Plataforma le pone fecha (cortesía, prueba) |
| `ANNUAL_BONUS` | Sí | **Se tiene mientras la suscripción esté paga** (decisión de Martin). Sigue si después pasa a mensual, «mientras la suscripción esté paga y sin cortes» (copy aprobado en `bil-0-planes/elegir-plan.html`). Cae: con la **baja** (el día `cancelEffectiveOn`), con la **renovación o el cargo impago** (al terminar los 10 días de gracia, el mismo instante en que el consultorio pasa a solo lectura) y al **bajar a Individual** (D-SIT-14) |

### 3.3 Qué se conserva

Todo, siempre: el estilo elegido, los interruptores, Instagram, «Antes de venir», las indicaciones de cada sede, la
portada, la galería con sus epígrafes y las presentaciones. Lo único que cambia es qué página se sirve. Nada de esto se
borra por vencimiento ni se purga con el tiempo. (Lo único que se borra es una foto que el propio Titular quita.)

### 3.4 Avisos y copy

El calendario de mails, campana y bandas ya está aprobado en BIL-0 (`avisos.html`, tabla «Sitio bonificado (baja o
renovación impaga)»): lo implementa BIL leyendo `siteTierStatus()` de SIT. Lo que sigue es el texto de cada paso; lo
marcado **(BIL-0)** es literal del prototipo aprobado y lo demás es nuevo de este diseño.

| Paso | Dónde | Texto |
|---|---|---|
| Base, nunca tuvo Sitio | Etiqueta y bajada de «Sitio web» | «Nivel Base · incluido en tu plan» — «Tu consultorio ya tiene su página: el logo, el nombre, la frase y los accesos para sacar turno e ingresar. Nunca muestra datos de pacientes.» *(prototipo)* |
| Pedido enviado | Aviso en «Sitio web» | «**Recibimos tu pedido del Sitio.** Te escribimos al mail del consultorio para coordinar el pago y la puesta a punto. Mientras tanto, tu página sigue como está.» *(prototipo)* |
| Otorgado | Mail y campana al Titular | Asunto: «Tu Sitio ya está habilitado». Cuerpo: «Ya podés elegir el estilo y cargar tus fotos y textos en Configuración › Sitio web. Si querés, lo dejamos listo nosotros: respondé este mail.» |
| Activo · comprado | Línea bajo la etiqueta «Sitio · activo» | «Lo compraste el 12/12/2026. Es tuyo: no se vuelve a cobrar.» |
| Activo · bonificado | Ídem | «Bonificado con tu pago anual. Lo tenés mientras tu suscripción esté paga.» |
| Activo · ya lo tenía | Ídem | «Tu consultorio ya tenía su sitio publicado: quedó como Sitio, sin costo.» |
| Activo · Plataforma | Ídem | «Habilitado por Consultorio Online.» (con fecha: «Habilitado por Consultorio Online hasta el 30/6/2027.») |
| Antes de confirmar la baja | Diálogo de baja (BIL) | «Podés darte de baja cuando quieras: seguís usando todo, Sitio incluido, hasta el 3/8/2027 y no se renueva. Después tu página vuelve al Base y su contenido queda guardado.» **(BIL-0)** |
| Baja pedida | Banda en «Sitio web» y «Plan y uso»; mail «Cancelaste tu suscripción» | «Cancelaste: todo sigue, Sitio incluido, hasta el 3/8/2027. Después tu página vuelve al Base y no se borra nada.» **(BIL-0)** — acción: «Seguir con la suscripción» |
| Renovación vencida | Banda; mail del día 0 | «Venció tu renovación: tenés 10 días. Tu Sitio sigue publicado mientras tanto.» **(BIL-0)** |
| Renovación vencida, detalle | Tarjeta «Sitio» | «Tu Sitio sigue publicado hasta el 20/11 si no pagás la renovación. El contenido queda guardado y vuelve cuando pagás.» **(BIL-0)** |
| Último día | Mail y campana | «Mañana tu Sitio vuelve al Base. No se borra nada.» **(BIL-0)** |
| Baja a Individual programada | Banda en «Sitio web» | «El 4/12 pasás al plan Individual y tu Sitio bonificado vuelve al Base. Para conservarlo, seguí en Consultorio o Clínica, o comprá el Sitio por $ 149.000 por única vez.» |
| Fecha puesta por Plataforma | Banda | «Tu Sitio sigue publicado hasta el 30/6/2027. Después tu página vuelve al Base y su contenido queda guardado.» |
| Caído | Etiqueta, banda y mail (una vez) | Etiqueta: «Nivel Base · tu Sitio está guardado». Banda: «Tu Sitio volvió al Base. Está todo guardado: si pagás el año o el Sitio, vuelve tal como estaba.» **(BIL-0)** |
| Caído, qué se guardó | Tarjeta en «Sitio web» (en lugar del editor) | «Guardamos tu estilo (Cálida), tu foto de portada, 4 fotos de la galería y tus textos.» — acción «Recuperar mi Sitio» (antes de BIL abre «Pedir el Sitio»; con BIL lleva a «Plan y uso») |
| Vuelve | Mail, campana y toast | «Tu Sitio está publicado de nuevo.» **(BIL-0)** |
| Revocado por Plataforma | Banda | «Dimos de baja el Sitio de tu consultorio: <motivo>. Tu página se ve en el nivel Base y el contenido quedó guardado. Si es un error, escribinos desde Soporte.» |

Reglas de quién ve qué: las bandas y los mails de plata son del Titular (y de quien tenga `tenant.sensitive`).
Secretaría y profesionales no ven montos (regla 12 de BIL-0). **La página pública nunca avisa nada:** simplemente pasa a
Base.

**Antes de BIL** no hay mails automáticos: quedan las bandas de «Sitio web» (salen de `endsAt`, que carga Plataforma) y
una lista «vencen en 30 días» en Plataforma para que Martin avise a mano (D-SIT-22).

---

## 4. Render

### 4.1 Una ruta, un componente de entrada

`app/(sede)/[slug]/page.tsx` **no cambia de contrato**: `revalidate = 600`, `dynamic = "force-static"`,
`generateStaticParams` vacío, sin `dynamicParams = false`, 404 estático propio, slug validado antes del cache, alias y
mayúsculas con 308. Lo único nuevo es que delega en un componente que elige el diseño **en el server**:

```
components/sede/site-view.tsx          <SiteView site rich? preview? />   ← lo usan la página y la vista previa
  tier base  ─▶ components/sede/base/base-centered.tsx | base-split.tsx   (+ base.module.css)
  tier sitio ─▶ template clasica   ─▶ components/sede/sede-page.tsx       (el de hoy, sin tocar)
               template calida    ─▶ components/sede/sitio/calida/*
               template precisa   ─▶ components/sede/sitio/precisa/*
               template editorial ─▶ components/sede/sitio/editorial/*
  compartido ─▶ components/sede/parts/*  (links de turno, tabla de horarios, contacto, crédito de plataforma)
```

Los tres estilos consumen **el mismo** `ClinicSite` + `ClinicSiteRich` («mismos datos en los tres, cada uno con sus
particularidades»): «Precisa» ignora portada y galería; «Antes de venir» solo lo pinta «Cálida» (así está en el
prototipo; el editor lo dice al lado del campo). La lógica común (`siteWeekTable`, `siteWhoByDay`, lista de servicios
con «desde $») sigue en `lib/clinic-site-logic.ts`, pura y testeada una vez.

Que la página y la vista previa usen el mismo `SiteView` es contrato (**C-SIT5**): lo que el cliente ve en la demo es lo
que se publica.

### 4.2 Cache en dos niveles (C-SIT4)

| Entrada | Clave | Contenido | Quién la crea |
|---|---|---|---|
| **Índice** (la de hoy) | `clinic-site:snapshot:v4` | Todas las sedes publicables en forma compacta + alias. Suma por sede: `tier`, `baseLayout`, `template`, `instagram`, `visitNote`, `arrivalNote` por sede e imágenes únicas (lateral y portada). Sin presentaciones, sin descripciones, sin galería | Una sola, global |
| **Detalle** (nueva) | `clinic-site:rich:v1` + slug | Presentaciones (≤ 400 c/u), extractos de servicios (≤ 200), galería (≤ 6). Solo para nivel Sitio | Una por consultorio **con Sitio** |

Mismos tags (`global:directory` + `global:sites`) y mismos 10 minutos: los escritores actuales siguen invalidando todo
sin tocarlos. El detalle se pide **solo después** de encontrar el slug en el índice con `tier = sitio`: una URL basura
(`/wp-admin`) no crea entradas (mismo razonamiento que el `logo-ref` de ADR-036). Si el detalle da `null` (el nivel cayó
entre un armado y el otro), la página se pinta como Base.

Por qué dos: el data cache de Next 14 no guarda entradas de más de 2 MB **y no avisa**. Con 200 Sitios, presentaciones,
descripciones y galería suman ~1 MB al índice, que ya se testea contra 1 MB. Ratchets: índice < 1 MB con 200 sedes
(el de hoy, ampliado con los campos nuevos) y detalle < 32 kB en el peor caso (5 presentaciones, 30 servicios, 6 fotos).

Costo del índice: **+3 sentencias** para todas las sedes (`TenantSite`, `TenantSiteGrant`, `TenantSiteImage` de tipo
único, las tres con `tenantId IN (…)` a mano: canal service sin RLS) y `arrivalNote` en el `select` de sedes que ya
existe. Costo del detalle: 3 sentencias por consultorio, cada 10 min y solo si lo visitan.

**Invalidación** (siempre después del commit): otorgar, extender, vencer a mano o revocar; guardar «Sitio web»; subir,
quitar, reordenar o editar una foto; guardar la presentación propia; cambiar una indicación de sede. Servicios ya
invalida (`lib/services.ts:75-77`) y sedes también (`lib/locations.ts:63`). Obras sociales no (H8).

### 4.3 JavaScript: el presupuesto

Hoy `/[slug]` pesa **100,9 kB** (`scripts/bundle-baseline.json`), que es el runtime compartido: la sede no tiene JS
propio. Tope del grupo público: 120 kB y no más de +10 % sobre el baseline.

- **Base ×2 y clásico: 0 JS nuevo.** Las entradas del hero y los anillos son keyframes CSS.
- **Sitio ×3:** todo el movimiento del prototipo que no pedía JS sigue sin JS (hero, subrayado SVG, hover, regla de
  avance con `animation-timeline: scroll()` dentro de `@supports`, carruseles con `scroll-snap`).
- **Entradas al hacer scroll:** con `animation-timeline: view()` dentro de `@supports`, sin JS. Donde el navegador no
  lo soporta, el bloque se ve en su estado final. Así SIT **no depende** de la isla `reveal` de WEB-0D (que espera a
  LAB-4); si esa isla existe cuando se integre, el integrador decide si la adopta.
- **Única isla** (`components/sede/sitio/sitio-live.tsx`, `"use client"`, sin dependencias, **≤ 1 kB gz**): marca «Hoy»
  en los horarios (día de Argentina con `Intl` y `timeZone` explícito; no puede venir del server porque la página se
  sirve cacheada) y esconde el «Sacar turno» fijo mientras el del hero está en pantalla. Sin JS el botón fijo queda
  siempre visible y «Hoy» no aparece. Es D-SIT-20.
- **Ratchet:** `/[slug]` ≤ 103 kB y la vista previa `/v/[token]` en el mismo grupo. El guard
  `public-surface-imports` sigue valiendo: ni framer, ni toast, ni modal, ni drawer.
- Con «reducir movimiento» nada se mueve y todo se ve completo.

### 4.4 Imágenes

**Sin `next/image`**, como el resto de la sede: el optimizador volvería a procesar por request una ruta propia y gasta
cuota de Vercel (comentarios en `sede-page.tsx` y `sede-hero.tsx`). `<img>` con las dos variantes ya generadas:

```html
<img src="/<slug>/foto/<id>-l.jpg"
     srcset="/<slug>/foto/<id>-s.jpg 800w, /<slug>/foto/<id>-l.jpg 1600w"
     sizes="(max-width: 760px) 100vw, 50vw" width="1600" height="1200"
     style="object-position: 40% 55%" alt="…" fetchpriority="high" decoding="async">
```

Portada y lateral: `fetchpriority="high"`, sin lazy (son el LCP). Galería: `loading="lazy"`. El foco va como
`object-position` en `style` (dos números del DTO; la CSP de la sede no bloquea estilos en línea).

**Ruta nueva** `app/(sede)/[slug]/foto/[file]/route.ts` (hermana de `logo/route.ts`, mismas defensas):
- Slug con forma inválida → 404 sin tocar nada. Archivo que no sea `<cuid>-<l|s>.jpg` → 404.
- Solo con la sede **publicada**; alias o mayúsculas → 404 (la página ya usa el slug vigente).
- La clave **no** está en el DTO público: sale de un lookup propio cacheado por slug (mismos tags), que lista solo lo
  que el nivel vigente puede mostrar (Base: el lateral; Sitio: portada y galería). Una foto del Sitio caído da 404.
- Cualquier query → 308 a la URL pelada (la canónica no lleva query: cada subida estrena id).
- Bytes revalidados al servir (`readImageInfo`: JPEG real, tope de medidas), `nosniff`, `Content-Type` real.
- **`public, max-age=86400, s-maxage=86400`, sin `immutable`**: quitar una foto tiene que surtir efecto en un día, no en
  un año (mismo criterio que la foto pública del profesional, ADR-038). 404 con 60 s; Storage caído, `no-store`.
- Rate limit por IP solo en el camino que baja bytes (`PUBLIC_PHOTO_BYTES_RATE_LIMIT`, clave `site-photo:ip:`).

Descartado: bucket público de Supabase (rompe la convención «todo privado», obliga a tareas de consola en prod y en el
staging que viene, y saca del server la regla «solo con la sede publicada»); URL firmada (vence: no sirve en una
página ISR ni en el cache de Google, ya descartada en ADR-036).

### 4.5 Fuentes y CSS

- **Fuentes** en `lib/fonts-sitio.ts` con `next/font/google` (se bajan en el build y se sirven del propio dominio, como
  `lib/fonts.ts`): Bricolage Grotesque («Cálida») e Instrument Serif («Editorial»), con **`preload: false`** y expuestas
  como variable CSS que solo aplica el contenedor de su estilo. «Precisa» usa JetBrains Mono, que ya está. Como el
  navegador solo baja una fuente cuando hay texto que la usa, cada sitio descarga **solo la suya**. Sin precarga hay un
  cambio de fuente al llegar; `next/font` ajusta la métrica del reemplazo para que no mueva el layout.
- **CSS:** un módulo por diseño. En el App Router de Next 14 el CSS se agrupa por ruta: es probable que los seis
  diseños viajen en la hoja de `/[slug]` aunque se pinte uno. Estimado: ~90 kB crudos, ~17 kB gz. SIT-W2 lo **mide**
  primero (¿`next/dynamic` de un componente de servidor parte el CSS en 14.2?). Si no se parte, se acepta con un
  ratchet de **25 kB gz** para la hoja de la ruta y con lo común en `parts/`. No se agregan tokens a `app/globals.css`
  (archivo serial): cada estilo define sus variables en su contenedor y toma el color de `data-palette`.

### 4.6 SEO e imagen para compartir

- **Indexación:** publicada = indexable y en el sitemap, sea Base o Sitio (D-CF3-10 sin cambios). Canonical `/<slug>`.
- **Título y descripción** (`sedeMetadata`): Base usa nombre y frase; Sitio suma la descripción. Sin cambios de forma.
- **JSON-LD** (`clinicSiteJsonLd`): tiene que describir **lo que se ve**. Base: `MedicalClinic` con nombre, URL y
  logo, más la dirección solo en «Centrada» y la acción de reserva si el turnero está abierto. Sitio: lo de hoy más
  `image` (portada), `sameAs` (Instagram) y `openingHoursSpecification` de la tabla semanal. Sin precios, sin email y
  sin `Person` por profesional (igual que hoy).
- **OG** (`opengraph-image.tsx`): **un solo layout** para todos, que cambia de fondo: con portada, la foto del
  consultorio (variante grande, bajada por el canal service como hace la OG de ejercicios, con el foco) y el velo de la
  paleta; sin portada, el color de la paleta. El clásico conserva la foto genérica de hoy. No se hace una tipografía
  por estilo: `next/og` necesita cada fuente empaquetada en la función y la imagen se ve fuera de contexto (WhatsApp).
  Si la foto falla, sale sobre el color: nunca 500.

---

## 5. Demo con links privados compartibles

### 5.1 Qué es

Una sola ruta, **`/v/<token>`**, que muestra el sitio con una barra arriba para saltar entre **Base**, **Cálida**,
**Precisa** y **Editorial**. Dos orígenes de datos:

| Modo | Datos | Para qué | Quién lo genera | Vence |
|---|---|---|---|---|
| `demo` | Consultorios ficticios del prototipo (Alameda y Salvatierra) | Mostrarle los tres estilos a alguien que **todavía no es cliente** | Plataforma («Demos del Sitio») | 30 días |
| `tenant` | Los datos **guardados** de un consultorio, esté o no publicado y tenga o no el Sitio | Que un cliente en prueba o en Base vea **su** consultorio en los tres estilos | El Titular («Compartir vista previa») y Plataforma (desde el detalle del consultorio) | 14 días |
| `tenant`, corto | Ídem | El `<iframe>` del editor y «Ver ejemplos de cómo queda» | El server, al cargar «Sitio web» | 2 horas |

`/v` y no `/vista-previa`: un segmento de un carácter no puede ser un slug (`SLUG_RE` pide ≥ 3), así que no le saca la
página a ningún consultorio, y deja un link corto para mandar por WhatsApp. Igual entra a `RESERVED_SLUGS` (lo exige
`cf3-reserved-slugs.test.ts`) y lleva su precheck (`pre.SIT.reservedSlugs`).

### 5.2 El token (sin tabla)

`lib/site-preview-token.ts`, molde de `lib/portal-invite-token.ts`:
`base64url(JSON{k,t?,n?,x})` + `.` + HMAC-SHA256, con clave derivada de `SUPABASE_SERVICE_ROLE_KEY` y etiqueta propia
`kinesoft:site-preview:v1` (un token de otra cosa no valida acá). Comparación en tiempo constante, tope de largo antes
de decodificar, y un `exp` más lejano que el TTL de su modo se rechaza.

- `k` = `demo` | `tenant`; `t` = `tenantId`; `x` = vencimiento; `n` = `TenantSite.previewNonce` al emitir.
- **Anular:** «Anular los links compartidos» sube `previewNonce` y todos los `tenant` anteriores dejan de valer. Los
  `demo` no se anulan uno por uno (muestran datos ficticios): vencen.
- Cualquier rechazo (firma, vencido, nonce, consultorio suspendido o de baja) da **el mismo 404** que una sede
  inexistente. El log lleva el motivo, nunca el token.

### 5.3 La ruta

`app/(sede)/v/[token]/[[...vista]]/page.tsx` + layout y 404 estático propios:
- `force-dynamic`, `Cache-Control: private, no-store`. No lee cookies: el token es la credencial.
- `robots: noindex, nofollow` en la metadata **y** `X-Robots-Tag` en `next.config.mjs` (como `/e/:code*`). Sin
  `Disallow` en robots.txt, para que WhatsApp arme la tarjeta del link. No entra al sitemap.
- `Referrer-Policy: no-referrer` (el token va en la URL y la página tiene links a Maps, Instagram y `wa.me`).
- `X-Frame-Options: SAMEORIGIN` **solo en `/v/:path*`** y `frame-ancestors 'self'` en su CSP Report-Only: sin esto el
  editor no puede embeberla (H3). `next.config.mjs` es archivo serial: lo aplica el integrador.
- Datos de un consultorio: `buildClinicSitePreview(tenantId)` arma **un** `ClinicSite` con las mismas funciones del
  snapshot, sin cache, saltando `siteEnabled` y forzando el nivel que se mira. Mismos recortes de privacidad. Las fotos
  van con URL firmada de Storage de 10 minutos (`storageSign`; la CSP ya admite Supabase en `img-src`), porque la ruta
  pública de fotos solo sirve sedes publicadas.
- Datos de demo: `lib/clinic-site-demo.ts`, dos objetos `ClinicSite` ficticios validados contra `clinicSiteSchema` en un
  test, con fotos estáticas en `public/sede/demo/` (D-SIT-17). Si para entonces existe `lib/demo-data.ts` de WEB, los
  nombres salen de ahí.
- Barra superior (server, sin JS; son links): «Vista previa · no está publicada · vence el 4/12» y los cuatro diseños.
  En demo suma el cambio de consultorio de ejemplo. «Sacar turno» lleva al turnero real si está abierto; en demo, no
  lleva a ningún lado.
- Renderiza con `SiteView` (C-SIT5). Grupo `public` del bundle.

### 5.4 Dónde aparece en el producto

- **Configuración › Sitio web, en Base:** «Ver ejemplos de cómo queda» (demo) y «Verlo con los datos de mi consultorio».
- **Configuración › Sitio web, con Sitio:** la vista previa del editor y «Compartir vista previa» (copia el link de 14
  días) + «Anular los links compartidos».
- **Plataforma:** «Demos del Sitio» (genera links de demo) y, en el detalle de un consultorio, «Link de vista previa».
- Cada emisión deja auditoría (`tenant.site.preview_link` / `platform.site.preview_link`), sin el token.

---

## 6. Editor en Configuración

### 6.1 Estados del panel (los del prototipo aprobado)

| Estado | Condición | Qué se ve |
|---|---|---|
| **Base** | nivel `BASE`, sin pedido, nunca tuvo Sitio | Publicación · «Lo que muestra tu página» (frase, colores, **variante de Base** y, en «Partida», la imagen lateral) · «Mejorá tu sitio» (Base / Sitio / Sitio PRO) |
| **Pedido enviado** | `requestedAt` y nivel `BASE` | Lo mismo, con el aviso y el botón «Pedido enviado» deshabilitado |
| **Ya lo tenés** | nivel `SITIO` | El editor: Diseño · Portada · Secciones · Contacto · Sitio PRO · barra de guardado · vista previa |
| **Caído** | nivel `BASE` con un otorgamiento vencido o revocado | Lo de Base + la tarjeta «tu Sitio está guardado» (§3.4) en lugar de «Mejorá tu sitio» |

La variante de Base y su imagen no estaban en el editor del prototipo (la decisión de las dos variantes es posterior):
se agregan a «Lo que muestra tu página» con el mismo selector de miniaturas que usa «Estilo del sitio».

### 6.2 Acciones del servidor

Todas: `"use server"` solo con funciones async; tipos, zod y copy en `*-schemas.ts`; helpers con
`import "server-only"`. Cada una: gate → zod → `where: { tenantId }` a mano → `runWithRls` → audit **en la misma
transacción** con las claves que cambiaron (nunca los valores) → `withReadOnlyResult` → revalidación **después** del
commit.

| Acción | Archivo | Gate | Notas |
|---|---|---|---|
| `getSiteSettings()` (ampliada) | `lib/clinic-site-settings.ts` | `tenant.sensitive` | Suma: estado del nivel (`siteTierStatus`), `TenantSite`, fotos (URL firmada de 60 s para el editor), sedes con su indicación, quién cargó presentación, `siteUpdatedAt`, y los dos caminos de vista previa (token de 2 h) |
| `updateSiteSettings(input, expectedUpdatedAt, expectedSiteUpdatedAt)` (ampliada) | ídem | `tenant.sensitive` | Una transacción: `updateTenantProfileInTx` (lo de hoy, CAS de `Tenant`) + upsert de `TenantSite` con **su** CAS + `arrivalNote` de cada sede (cada `locationId` validado contra el consultorio antes de escribir) |
| `requestSiteUpgrade({ payment, template, message })` | `lib/clinic-site-request.ts` | `tenant.sensitive` | §7.2. Idempotente |
| `uploadSiteImage(form)` · `removeSiteImage` · `reorderSiteGallery` · `setSiteImageMeta` | `lib/clinic-site-images.ts` | `tenant.sensitive` | §1.3. `imageId` siempre buscado con `tenantId` |
| `createSitePreviewLink()` · `revokeSitePreviewLinks()` | `lib/clinic-site-preview.ts` | `tenant.sensitive` | §5 |
| `setOwnSiteBio({ bio })` | `lib/practitioner-self-settings.ts` | **solo la propia** (`actor.practitionerId`) | Nadie escribe la presentación de otro, ni el Titular ni soporte (D-SIT-8) |

Validaciones (zod, espejo de los CHECK; se cuenta por code points como en `siteTagline`): Instagram acepta
`@usuario`, `usuario` o la URL de `instagram.com` y guarda solo el usuario en minúsculas; «Antes de venir» ≤ 240 e
indicaciones ≤ 200, en una línea y sin caracteres de control; epígrafe ≤ 80; presentación ≤ 400. `template` solo se
puede guardar con nivel Sitio; pasar de `NULL` (clásico) a un estilo no tiene vuelta (D-SIT-2).

**Permisos.** `tenant.sensitive` en todo (como hoy): el Titular siempre; un Administrador o un profesional solo con
«Configuración»; Secretaría y Facturación nunca. La excepción es la presentación propia. **Soporte:** hoy «Sitio web»
no está en `SUPPORT_WRITABLE_ACTIONS` a propósito (publicar una página que el consultorio no pidió no es ayudar a
configurar). Pero D-GA-3 promete que la puesta a punto la hacemos nosotros: se propone habilitar a soporte el
**contenido** (textos, interruptores, estilo, fotos) y **nunca** el interruptor de publicar (D-SIT-18).

**Auditoría.** `tenant.site.update` (claves cambiadas + interruptor final, como hoy), `tenant.site.image.add` /
`.remove` / `.reorder` (tipo e id), `tenant.site.request`, `tenant.site.preview_link`. Lo de Plataforma va con
`auditPlatformInTx` en el consultorio afectado.

### 6.3 Vista previa en vivo y el bundle de `/configuracion`

- La vista previa es un **`<iframe>`** a `/v/<token>/<estilo>` dentro del marco de celular del prototipo. El sitio se
  renderiza en su propio documento: **no entra ni una línea de la sede al bundle de `/configuracion`**.
- Se comporta como el prototipo aprobado: **cambiar de estilo cambia la vista al instante** (cambia el `src`); los
  textos e interruptores se ven **al guardar** (el `<iframe>` se recarga). No se manda el borrador al `<iframe>`: eso
  pediría montar los componentes de la sede en el cliente. Nota fija bajo el marco: «La vista previa muestra lo
  guardado.»
- `loading="lazy"`, `tabIndex={-1}`, título accesible, y «Abrir en una pestaña». En el celular no se muestra el marco:
  queda el link.
- **Bundle.** Cada pestaña de Configuración ya es un `next/dynamic` (`configuracion-client.tsx:108`): el editor no toca
  los 145,4 kB iniciales. El recortador de imágenes y el gestor de galería se cargan con otro `next/dynamic` al abrir
  «Subir foto». Ratchets: `/configuracion` no sube sobre su baseline; el trozo diferido de «Sitio web» ≤ 30 kB gz (se
  mide el actual antes de empezar).
- El recorte reusa la matemática pura de `lib/exercise-image-crop.ts`, generalizada a la proporción del tipo en
  `lib/site-image-crop.ts`. No se toca el recortador de F1 (otro dueño); si conviene unificarlos, es un handoff.

### 6.4 Reglas de UX que ya manda AGENTS §5

`useSaveAction` en toda escritura; dirty-guard y «Descartar» con `useConfirm`; «Pedir el Sitio» en `Drawer`;
confirmación al apagar la publicación (ya existe), al dejar el diseño clásico y al quitar una foto; nada de
`window.confirm`. Las fotos se guardan al subirlas, fuera de la barra de «Guardar», y no ensucian el formulario.

### 6.5 Copy nuevo del editor

| Dónde | Texto |
|---|---|
| Variante de Base | «Centrada» — «El logo al centro, con el nombre, la frase y la dirección.» · «Partida» — «El nombre en grande sobre tu color o tu imagen, y los botones aparte.» |
| Imagen lateral, vacía | «Todavía no subiste una imagen. Mientras tanto se ve el color de tu consultorio.» |
| Imagen lateral, requisitos | «JPG, PNG o WebP. Tiene que medir al menos 1200 × 1200 px; la recortás cuadrada acá mismo. El nombre y el logo van encima: elegí una foto tranquila, sin texto y sin pacientes.» |
| Aviso del logo (siempre, en «Partida» con imagen) | «Sobre la imagen, el logo tiene que tener fondo transparente (PNG). Con fondo blanco se ve como un recuadro.» |
| Aviso si el logo es JPG | «Tu logo es un JPG: no tiene transparencia, así que lo mostramos dentro de un recuadro blanco. Subí un PNG con fondo transparente en General.» |
| Imagen muy chica | «La imagen es muy chica: tiene que medir al menos 1200 × 1200 px.» (portada: «1200 × 900 px»; galería: «800 × 600 px») |
| Portada, requisitos | «Una foto horizontal del consultorio, sin pacientes. Al menos 1200 × 900 px.» |
| Punto de foco | «Tocá la parte de la foto que no se puede cortar.» |
| Diseño clásico (sitio ya publicado) | «Tu sitio usa el diseño anterior. Elegí un estilo nuevo cuando quieras: el contenido es el mismo.» |
| Confirmar dejar el clásico | «¿Cambiar al estilo Cálida? El diseño anterior deja de estar disponible. Podés ver cómo queda en la vista previa antes de guardar.» |
| «Antes de venir» | «Un texto corto: qué traer, cómo venir vestido. Se muestra en el estilo Cálida.» |
| Presentaciones | «Cada profesional escribe la suya en Mi perfil. La cargaron 3 de 4.» |
| Presentación, en «Mi perfil» | «Presentación en el sitio del consultorio» — «Unas líneas sobre vos y cómo trabajás. Se publica en el sitio de Alameda Kinesiología.» |
| Valores | «Se muestran solo los de los profesionales que lo permiten.» |
| Vista previa | «La vista previa muestra lo guardado.» |
| Compartir | «Copiamos el link. Sirve por 14 días y no aparece en Google.» |

---

## 7. Cobro y habilitación

### 7.1 Escritor único (C-SIT10)

`lib/site-grants-internal.ts` (`import "server-only"`) es **el único módulo que escribe `TenantSiteGrant`**, y lo
custodia un test de grafo de imports:

| Función | Qué hace |
|---|---|
| `grantSiteInTx(tx, { tenantId, source, endsAt?, amountCents?, note?, actor? })` | Inserta. Si ya hay uno vivo de ese origen, lo devuelve (idempotente por el índice parcial). Fija `TenantSite.template` si estaba en NULL y no hay `LEGACY` vivo. Limpia el pedido (`requested*`) |
| `endSiteGrantInTx(tx, { grantId, endsAt, reason })` | Pone la fecha de fin |
| `restoreSiteGrantInTx(tx, { grantId })` | `endsAt = NULL` |
| `revokeSiteGrantInTx(tx, { grantId, reason, actor })` | Revoca con motivo |

Todas auditan en la misma transacción y devuelven `{ changed, slug }` para que el caller revalide después del commit.
`lib/site-tier.ts` (puro) trae `siteTierFor`, `siteTierStatus` (nivel, origen vigente, `endsAt`, `endsReason`, días
que faltan, si está caído y por qué) y `SITE_PRICE_CENTS = 14_900_000` (se muestra con `formatARS`; D-SIT-23).

### 7.2 Antes de BIL: a mano

- **Plataforma** (`lib/platform-site-grants.ts`, `requirePlatformAdmin`, canal service con `FOR UPDATE` sobre el
  consultorio y doble auditoría): tarjeta «Sitio web» en el detalle del consultorio con el nivel, el origen, la fecha,
  el historial y tres acciones: **Otorgar** (cortesía `PLATFORM` con o sin fecha; `PURCHASE` «pagó $ 149.000», con
  monto y nota; `ANNUAL_BONUS`), **Poner o quitar la fecha de fin** y **Revocar** (motivo obligatorio). Más una lista
  «vencen en 30 días».
- **«Pedir el Sitio»** (el Drawer del prototipo: pago único o pasar a anual, estilo para empezar, mensaje opcional):
  en una transacción guarda el pedido en `TenantSite` y abre un **ticket** en Plataforma › Tickets con origen
  `PLAN_CHANGE` («Elegir plan», que la app ya puede abrir: `lib/support-threads.ts:73`) y asunto «Pedido del Sitio».
  **No cobra nada.** Un segundo clic no abre otro ticket. Otorgar limpia el pedido.
- **El pago:** como hoy se registra cualquier cobro manual (transferencia + pago manual en Plataforma › Facturación).
  El otorgamiento `PURCHASE` anota el monto para que BIL lo reconozca después.
- **El anual a mano** (plan §4: precio a medida + pago manual + saldo a cuenta): Martin otorga `ANNUAL_BONUS` sin fecha
  y, si el consultorio cancela o no renueva, le pone la fecha de fin a mano.

### 7.3 Con BIL (M42): qué engancha y dónde

BIL **no** escribe la tabla. Contrato para copiar literal en su brief:

| Evento de BIL | Llamada | Detalle |
|---|---|---|
| Se acredita el cargo único del Sitio | `grantSiteInTx(source: 'PURCHASE', amountCents)` | En la **misma transacción** que imputa el pago. Un webhook repetido no otorga dos veces |
| Se acredita un pago **anual** en Consultorio o Clínica, con la oferta vigente (D-GA-4) y sin otorgamiento permanente vivo | `grantSiteInTx(source: 'ANNUAL_BONUS')` | «Ya tenés el Sitio»: no se cobra ni se bonifica dos veces (caso de BIL-0) |
| Baja pedida | `endSiteGrantInTx(endsAt = fin del día de cancelEffectiveOn, hora AR; 'SUBSCRIPTION_CANCELLED')` | Deshacer la baja → `restoreSiteGrantInTx` |
| Cargo o renovación vencidos | `endSiteGrantInTx(endsAt = fin de la gracia; 'SUBSCRIPTION_UNPAID')` | El mismo instante en que el acceso pasa a `read_only`. Pago → `restoreSiteGrantInTx` |
| Bajada programada a Individual | `endSiteGrantInTx(endsAt = pendingPlanEffectiveOn; 'PLAN_NOT_ELIGIBLE')` | D-SIT-14. Cancelar la bajada → restaurar |
| Arrepentimiento o reintegro del anual | `endSiteGrantInTx(ahora; 'SUBSCRIPTION_CANCELLED')` | |
| Reintegro de la compra del Sitio | `revokeSiteGrantInTx` | |

Toda fecha se calcula con `lib/datetime-ar.ts`. M42 suma lo suyo (**no va en M41**): el cargo de tipo único en
`SaasCharge`, `TenantSiteGrant.saasChargeId` (nullable, con FK) y el precio del Sitio con vigencia en la configuración
de precios. Los mails, la campana y las bandas de «Plan y uso» son de BIL y leen `siteTierStatus`.

### 7.4 Sitio PRO

No se construye producto. «Consultanos» lleva a `/contacto?motivo=sitio-pro`. Queda documentado para ADR-056: dominio
propio (subdominio dormido de ADR-036, `SITE_ROOT_DOMAIN`, con Vercel Pro), tema dedicado como `palette = "tmp"` y las
direcciones A y C de la landing de la plataforma como bases de diseño.

---

## 8. Olas y sesiones

Reglas del repo que mandan: una migración encabeza su ola, sola; un dueño por archivo; tests primero; revisor del diff
real e integrador por ola; `lib/bookings.ts` no se toca en ningún momento. **Cada ola es un workflow de ≤ 10 agentes**
(sesiones + revisor + integrador); antes de lanzar se avisa la cantidad y el costo estimado. La verificación va en
lotes: un revisor por ola, nunca uno por hallazgo.

**Dependencias externas.** (1) Push único de CF6 hecho. (2) SET (etapa 2) va a mover el contacto del consultorio a
«Datos del consultorio»: SIT lo deja donde está y SET lo mueve; Instagram se queda en «Sitio web». (3) BIL consume
C-SIT10. (4) LAB-4/WEB-0D no bloquean (§4.3).

### SIT-W0 — M41, sola

| Sesión | Archivos (dueño único) | Tests iniciales (`it.fails`) |
|---|---|---|
| **SIT-MIG** | `prisma/migrations/20261123120000_ga_sitio_niveles/migration.sql` · `prisma/schema.prisma` · `scripts/guard-tenant-isolation.mjs` · `scripts/prod-precheck.ts` · `tests/integration/ga-sit-mig.test.ts` · `.docs/MIGRACIONES-RUNBOOK.md` | `[GA-SIT-MIG-1]` las 3 tablas con RLS ENABLE + FORCE · `[-2]` con `kinesoft_app`, otro consultorio no lee ni escribe `TenantSite` ni `TenantSiteImage` · `[-3]` `TenantSiteGrant`: el consultorio lee y **no** puede insertar, actualizar ni borrar · `[-4]` cada CHECK rebota su caso (Instagram con espacios, `LEGACY` con `endsAt`, clave de Storage de otro consultorio, galería en posición 6, presentación de 401) · `[-5]` segundo otorgamiento vivo del mismo origen → 23505; revocado el primero, entra · `[-6]` backfill: publicado y «publicó y apagó» reciben `LEGACY`; el que nunca publicó, no; re-correrlo no duplica · `[-7]` segunda portada → 23505 |

Cierre: aplicada en local con `dotenv -e .env.local -- npx prisma migrate deploy`, verificada objeto por objeto,
`guard:isolation` verde, integración con los dos roles. Revisor W0-REV sobre el SQL.

### SIT-W1 — núcleo (W1a serial, después W1b en paralelo)

| Sesión | Archivos | Tests iniciales |
|---|---|---|
| **SIT-K** (W1a, sola: contratos y stubs) | `lib/site-tier.ts` · `lib/clinic-site-types.ts` · `lib/clinic-site-logic.ts` · `lib/clinic-site-demo.ts` · `lib/site-image-logic.ts` (límites, claves, proporciones) · `tests/unit/ga-sit-k.test.ts` | `[GA-SIT-K-1]` `siteTierFor`: vivo, vencido, revocado, futuro, dos orígenes · `[-2]` `siteTierStatus` en cada estado de §3 · `[-3]` en Base el DTO no trae profesionales, coberturas, galería ni Instagram, y `bookingOpen` se conserva · `[-4]` `showPrices` apagado → todo `priceCents` null · `[-5]` `showBios` apagado → ninguna presentación · `[-6]` el schema sigue `.strict()` y rechaza un campo de más · `[-7]` índice < 1 MB con 200 sedes y detalle < 32 kB · `[-8]` las demos validan contra `clinicSiteSchema` · `[-9]` JSON-LD de Base sin dirección en «Partida» y de Sitio con `sameAs` · `[-10]` extracto de 200 corta en palabra y no parte un emoji |
| **SIT-G** | `lib/site-grants-internal.ts` · `lib/platform-site-grants.ts` · `lib/platform-site-grants-schemas.ts` · `tests/integration/ga-sit-grants.test.ts` · `tests/unit/ga-sit-grants-writer.test.ts` | `[GA-SIT-G-1]` otorgar dos veces el mismo origen = una fila · `[-2]` Sitio nuevo queda con estilo; con `LEGACY`, `template` sigue NULL · `[-3]` fin y restauración auditados en el consultorio afectado · `[-4]` sin superadmin → rechazado · `[-5]` otorgar limpia el pedido · `[-6]` nadie fuera del escritor toca `tenantSiteGrant` (grafo de imports) |
| **SIT-SNAP** | `lib/clinic-site-internal.ts` · `tests/integration/clinic-site.test.ts` (ampliado) | `[GA-SIT-SNAP-1]` `LEGACY` + template NULL → `sitio` / `clasica` · `[-2]` otorgamiento vencido → `base` y el DTO sin contenido de Sitio · `[-3]` el detalle no se arma para un slug que no está en el índice · `[-4]` otro consultorio no aparece en el detalle (filtro a mano, rol owner) · `[-5]` +3 sentencias en el índice, ni una más |
| **SIT-IMG** | `lib/clinic-site-images.ts` · `lib/clinic-site-images-internal.ts` · `app/(sede)/[slug]/foto/[file]/route.ts` · `tests/integration/ga-sit-images.test.ts` · `tests/unit/ga-sit-photo-route.test.ts` | `[GA-SIT-IMG-1]` PNG declarado JPEG → «no es lo que dice ser» y nada en Storage · `[-2]` 1000 × 1000 de lateral → rechazada · `[-3]` EXIF con GPS no llega al objeto guardado · `[-4]` séptima foto de galería → rechazada, también con dos subidas a la vez · `[-5]` reemplazar la portada borra la vieja **después** del commit; si la transacción falla, borra la nueva · `[-6]` portada sin Sitio vigente → rechazada; lateral en Base → entra · `[-7]` ruta: sede apagada 404 · query de más 308 · foto de galería con el Sitio caído 404 · `Cache-Control` de un día sin `immutable` · `[-8]` `imageId` de otro consultorio → «no existe» |
| **SIT-S** | `lib/clinic-site-settings.ts` · `lib/clinic-site-settings-schemas.ts` · `lib/clinic-site-request.ts` · `tests/integration/ga-sit-settings.test.ts` | `[GA-SIT-S-1]` guardar crea `TenantSite` y el segundo guardado con el `siteUpdatedAt` viejo da «Otro cambio se guardó antes» · `[-2]` `arrivalNote` con la sede de otro consultorio → rechazado y nada escrito · `[-3]` estilo sin Sitio → rechazado · `[-4]` Secretaría con «Configuración» → prohibido (lectura y escritura) · `[-5]` «Pedir el Sitio» dos veces = un ticket · `[-6]` el audit lleva claves, nunca valores · `[-7]` `@Alameda.Kine` y la URL de Instagram se guardan como `alameda.kine` |
| **SIT-TOK** | `lib/site-preview-token.ts` · `lib/clinic-site-preview-internal.ts` · `lib/clinic-site-preview.ts` · `tests/unit/ga-sit-token.test.ts` · `tests/integration/ga-sit-preview.test.ts` | `[GA-SIT-TOK-1]` firma alterada, vencido y `exp` más lejos que el TTL → null · `[-2]` un token de invitación al portal no valida acá · `[-3]` subir `previewNonce` anula los anteriores · `[-4]` la vista previa de un consultorio no publicado arma el DTO con los mismos recortes · `[-5]` consultorio suspendido → null |
| **SIT-BIO** | `lib/practitioner-self-settings.ts` (+ schemas) · `tests/integration/ga-sit-bio.test.ts` | `[GA-SIT-BIO-1]` solo la propia · `[-2]` 401 caracteres → rechazado con el copy del CHECK · `[-3]` guardar invalida el snapshot |

W1b = 6 sesiones en paralelo + W1-REV + INT-W1 (9 agentes con SIT-K). **Handoffs al integrador:**
`lib/support-writable.ts` (D-SIT-18), `tests/unit/arc-no-hard-delete.test.ts` (entrada «reemplazo de asset: foto del
sitio», con motivo y cantidad) y la tabla de módulos de `.docs/ARCHITECTURE.md`.

### SIT-W2 — render (W2a serial, después W2b en paralelo)

| Sesión | Archivos | Tests iniciales |
|---|---|---|
| **SIT-R0** (W2a, sola) | `components/sede/site-view.tsx` · `components/sede/parts/*` · `components/sede/sede-copy.ts` · `lib/fonts-sitio.ts` · `app/(sede)/[slug]/page.tsx` · `components/sede/sitio/sitio-live.tsx` · medición del CSS (§4.5) | `[GA-SIT-R0-1]` cada nivel y estilo monta su componente · `[-2]` sin detalle se pinta Base · `[-3]` la página sigue `force-static`, sin cookies ni headers · `[-4]` la isla no importa nada prohibido y pesa ≤ 1 kB |
| **SIT-RB** | `components/sede/base/*` | `[GA-SIT-RB-1]` «Centrada» muestra dirección y WhatsApp; «Partida», no · `[-2]` sin turnero no hay «Sacar turno» · `[-3]` logo JPG sobre imagen → recuadro; PNG → sin recuadro · `[-4]` una sola `h1`, landmarks y skip link |
| **SIT-RA** · **SIT-RP** · **SIT-RE** | `components/sede/sitio/{calida,precisa,editorial}/*` (una carpeta por sesión) | Por estilo: `[GA-SIT-RA-1]` con el consultorio de pocos datos (un profesional, sin obras sociales, sin teléfono, sin galería) no queda ninguna sección vacía · `[-2]` ningún precio con `showPrices` apagado · `[-3]` «Sacar turno con Julieta» lleva `?pro=` · `[-4]` sin portada se ve la lámina (A y C) · `[-5]` sin hex literales (paleta por `data-palette`) · `[GA-SIT-RE-6]` la frase sin « en » va toda recta |
| **SIT-OG** | `app/(sede)/[slug]/opengraph-image.tsx` · `components/sede/sede-og.ts` | `[GA-SIT-OG-1]` con portada usa la foto; si Storage falla, color sólido y nunca 500 · `[-2]` sede inexistente → imagen genérica, sin nombre |
| **SIT-PV** | `app/(sede)/v/[token]/[[...vista]]/page.tsx` · layout y `not-found` del segmento · `tests/unit/render/ga-sit-preview-page.test.tsx` | `[GA-SIT-PV-1]` token inválido → el 404 de siempre · `[-2]` `noindex` en la metadata · `[-3]` la barra ofrece los cuatro diseños · `[-4]` usa `SiteView` (no hay un segundo render) |

W2b = 6 en paralelo + W2-REV + INT-W2 (9 con R0). **Seriales, por handoff al integrador:** `next.config.mjs`
(`X-Frame-Options`, `X-Robots-Tag` y `Referrer-Policy` de `/v/:path*`; `outputFileTracingIncludes` de la OG si cambia),
`lib/onboarding-logic.ts` (`"v"` en `RESERVED_SLUGS`), `scripts/bundle-groups.mjs` (`/v/` al grupo `public`),
`tests/unit/public-surface-imports.test.ts`, `tests/unit/public-claims.test.ts` (alcance) y `app/robots.ts`.

### SIT-W3 — interfaz de la app (paralelo)

| Sesión | Archivos | Tests iniciales |
|---|---|---|
| **SIT-UE** | `components/configuracion/panels/site-panel.tsx` (+ `site-panel/*` y su CSS) · `tests/unit/render/cf3-sdc-site-panel.test.tsx` (se reescribe) | `[GA-SIT-UE-1]` los cuatro estados de §6.1 · `[-2]` cambiar de estilo cambia el `src` de la vista previa sin guardar · `[-3]` guardar recarga la vista previa · `[-4]` dirty-guard con los campos nuevos · `[-5]` cada banda de §3.4 sale con su fecha (`timeZone` de Argentina) · `[-6]` dejar el clásico pide confirmación |
| **SIT-UI** | `components/configuracion/panels/site-images/*` · `lib/site-image-crop.ts` · `tests/unit/ga-sit-crop.test.ts` | `[GA-SIT-UI-1]` el recorte produce las dos variantes con las medidas de §1.3 · `[-2]` original chico → error antes de subir · `[-3]` reordenar la galería manda los ids en orden · `[-4]` el aviso del logo aparece con logo JPG |
| **SIT-UP** | `components/plataforma/tenant-site-card.tsx` · página «Demos del Sitio» · `tests/unit/render/ga-sit-platform.test.tsx` | `[GA-SIT-UP-1]` otorgar pide nota y, en compra, monto · `[-2]` revocar exige motivo · `[-3]` la lista «vencen en 30 días» |
| **SIT-UB** | sección de la presentación en `components/configuracion/panels/mi-perfil-panel.tsx` | `[GA-SIT-UB-1]` contador de 400 y aviso de dónde se publica · `[-2]` no aparece para quien no atiende |

4 + W3-REV + INT-W3. Handoff: el montaje de la tarjeta en el detalle de Plataforma y el link del menú.

### SIT-W4 — verificación (paralelo)

| Sesión | Qué |
|---|---|
| **SIT-E2E** (`tests/e2e/ga-sit.spec.ts`) | `[GA-SIT-E2E-1]` Base «Centrada» y «Partida» publicadas, a 390 y 1366 · `[-2]` Plataforma otorga → el Titular elige estilo, sube portada y guarda → la página cambia · `[-3]` Plataforma pone fecha de fin en el pasado → la página vuelve a Base y el editor muestra «tu Sitio está guardado» → restaurar → vuelve igual · `[-4]` link de vista previa: abre sin sesión, lleva `noindex` y deja de andar al anularlo · `[-5]` sitio clásico: idéntico antes y después del deploy · `[-6]` navegación completa sin JS y con movimiento reducido |
| **SIT-PERF** | `npm run perf:bundle` (claves nuevas del baseline), ratchet del CSS de la ruta, tamaño del índice y del detalle, y LCP de la portada con la variante chica en el celular |

### SIT-Z — cierre

ZA (datos, seguridad y privacidad: DTO, rutas de fotos y de vista previa, escritor de otorgamientos) · ZB (visual, UX,
copy y accesibilidad: 3 estilos × 5 paletas × datos que faltan, 2 Base y el clásico) → ZF1 (server) y ZF2 (interfaz) →
ZG (gate: `next build` aislado, unit en UTC y en hora de Argentina, integración con los dos roles, M41 re-aplicada,
`--pre`/`--post`) → DOC (ADR-056, AUDIT «Ronda GA», QA, ROADMAP, EXTERNAL-CONFIG y los IDs en CLAUDE.md).

### Qué va serial, siempre

`prisma/schema.prisma` y M41 (SIT-MIG) · `lib/clinic-site-types.ts` y `lib/clinic-site-logic.ts` (solo SIT-K) ·
`next.config.mjs` · `lib/onboarding-logic.ts` · `scripts/bundle-groups.mjs` y `bundle-baseline.json` ·
`scripts/prod-precheck.ts` · `scripts/guard-tenant-isolation.mjs` · `lib/support-writable.ts` ·
`tests/unit/arc-no-hard-delete.test.ts` · `tests/unit/public-surface-imports.test.ts` · `app/robots.ts` ·
`app/globals.css` (no se toca).

---

## 9. Decisiones para Martin

Cada una con el default que usa este diseño si no se cambia.

**Las diez dudas de `sit-0-sitio/NOTAS.md`, después de las elecciones del 20-nov:**

| Duda | Estado | Decisión | Recomendación |
|---|---|---|---|
| 1 | Abierta en parte | **D-SIT-4** · «Centrada suma la línea de dirección»: ¿también el WhatsApp? ¿Y «Partida» la muestra? | Dirección + WhatsApp en «Centrada» (como el botón «Con dirección» del prototipo); «Partida» sin línea, tal cual lo dijiste. |
| 2 | Abierta | **D-SIT-5** · «Ingresar», ¿a dónde lleva? | Al portal del paciente del consultorio (`/portal/c/<slug>`), con un link chico al pie «¿Sos del equipo? Entrá acá». |
| 3 | Abierta | **D-SIT-6** · Valores en el sitio | Apagados por defecto; un interruptor del consultorio por encima del de cada profesional. |
| 4 | **Cerrada** | Tres estilos, y se cambia cuando se quiera | — (§2b y el editor aprobado) |
| 5 | Abierta | **D-SIT-7** · Paletas en el Sitio | Las cuatro generales más la de marca si Plataforma se la asignó (como hoy); una paleta propia nueva es Sitio PRO. |
| 6 | Abierta | **D-SIT-8** · Presentación del profesional | La escribe cada uno, la suya, en «Mi perfil» (hasta 400); escribirla es aceptar que se publica. El Titular solo decide si la sección se muestra. Ojo: hoy no existe dónde cargarla (H1). |
| 6 | Abierta | **D-SIT-9** · Descripción del servicio | Se publica un extracto de 200 caracteres: ya es pública en el turnero. |
| 7 | **Cerrada** por tus elecciones | Las fotos entran en M41 (la imagen de «Partida» y los tres estilos las necesitan) | — Tamaños en D-SIT-12 |
| 8 | Abierta en parte | **D-SIT-13** · «Pedir el Sitio» antes de BIL | Abre un ticket («Elegir plan») y deja «Pedido enviado»; no cobra. La segunda mitad (qué pasa si deja el anual) ya la cerraste: se mantiene mientras la suscripción esté paga. |
| 9 | Abierta | **D-SIT-21** · Los tres textos contra el guard de claims | «Turnos: online, a cualquier hora» solo con el turnero abierto; «te llega el aviso con el día, la hora y la dirección» va (con su `// claim-ok:`); «Lo hacés desde el mismo aviso» **solo** si el consultorio tiene prendido cancelar o reprogramar desde el portal. |
| 10 | Abierta | **D-SIT-2** · Sitios ya publicados | Conservan el diseño de hoy hasta que elijan estilo (no «Precisa» por defecto): el día del deploy nadie ve su sitio cambiado. Elegir uno nuevo no tiene vuelta. |

**Decisiones nuevas que abre este diseño:**

| ID | Tema | Recomendación |
|---|---|---|
| D-SIT-1 | ¿Quién queda como Sitio sin costo? | Todo el que publicó alguna vez, aunque hoy lo tenga apagado. Lo lista el precheck antes de aplicar. |
| D-SIT-3 | Variante de Base por defecto | «Partida» (la recomendada en las notas del prototipo). |
| D-SIT-10 | Dónde se guardan las fotos | En el bucket privado que ya existe (`practice-assets`, 1 MB): sin tareas de consola. Uno propio de 2 MB solo si querés fotos más pesadas. |
| D-SIT-11 | Quitar una foto | Borrado real con auditoría, como el logo y las fotos de ejercicios (una foto donde salió un paciente tiene que poder irse de verdad). Alternativa: archivarla y sumarla a «Archivados». |
| D-SIT-12 | Tamaños y formato | Lateral cuadrada de 1600 (mínimo 1200 × 1200); portada 4:3 de 1600 × 1200 (mínimo 1200 × 900); galería 4:3 de 1200 × 900 (mínimo 800 × 600), hasta 6. Sale siempre JPG. Logo PNG transparente. |
| D-SIT-14 | Qué hace caer la bonificación | La baja, la falta de pago (al terminar los 10 días) y **bajar a Individual**. Pasar a mensual no la hace caer (así está en BIL-0). |
| D-SIT-15 | En solo lectura, ¿qué se ve? | La página en **Base**, sin «Sacar turno» (es lo que dice el copy aprobado de BIL-0). Hoy el código daría 404: hay que cambiar el gate de la sede. Y vale también para un Sitio comprado: el Sitio pide la suscripción al día y vuelve solo al pagar. |
| D-SIT-16 | Links de vista previa | `/v/<token>`, sin indexar; 14 días con datos propios, 30 la demo. Los generan Plataforma y el Titular; el Titular puede anularlos. |
| D-SIT-17 | Fotos de las demos | Ilustraciones o fotos con licencia producidas en MKT. Nunca las de un cliente real sin permiso escrito (D-GA-7). |
| D-SIT-18 | ¿Soporte puede editar el sitio de un consultorio? | Sí el contenido (es la puesta a punto de D-GA-3), con auditoría; nunca publicar o despublicar. |
| D-SIT-19 | Consultorio nuevo: ¿Base se publica sola? | No: sigue siendo opt-in con un clic, y se suma como paso sugerido al terminar el alta. |
| D-SIT-20 | «Hoy» en los horarios y botón fijo que aparece | Sí, con una isla de menos de 1 kB. Sin JS se ve todo igual, sin «Hoy». |
| D-SIT-22 | Avisos antes de BIL | Solo las bandas en «Sitio web» y la lista de vencimientos en Plataforma. Los mails automáticos llegan con BIL. |
| D-SIT-23 | Dónde vive el precio del Sitio | Una constante en el código hasta BIL; BIL lo pasa a Plataforma › Precios con vigencia. |
| D-SIT-24 | La imagen de «Partida» y la portada, ¿son la misma foto? | Dos fotos distintas: una lleva texto encima y la otra se ve limpia. |
| D-SIT-25 | «Antes de venir» | Solo en «Cálida», como en el prototipo; el editor lo aclara. |
| D-SIT-26 | Presentación de otro profesional | El Titular no la escribe por otro (como la firma y la foto). |
| D-SIT-27 | Retiro del diseño clásico | Cuando ningún consultorio lo use, en una tanda posterior; mientras tanto queda congelado. |

---

## 10. Riesgos

| # | Riesgo | Mitigación |
|---|---|---|
| R1 | **Fuga por el DTO.** Crece una superficie anónima e indexable: presentaciones, fotos, y sobre todo el contenido de un Sitio caído que quede en el HTML o en el cache de Google. | C-SIT3 (recorte por nivel antes de cachear), schema `.strict()`, tests `[GA-SIT-K-3..6]` y `[GA-SIT-SNAP-2]`, revisor ZA dedicado. |
| R2 | **Tope silencioso de 2 MB** del data cache. | Cache en dos niveles (C-SIT4) con ratchets de tamaño. |
| R3 | **Degradar a alguien sin querer** (ventana entre M41 y el deploy; estilo impuesto). | Backfill + `post.M41.legacyGap`; el diseño clásico se conserva; `[GA-SIT-E2E-5]`. |
| R4 | **El copy aprobado de BIL-0 contradice el gate actual** en solo lectura (H4). | D-SIT-15 antes de SIT-W1; si se aprueba, lo implementa SIT-SNAP con su test. |
| R5 | **La vista previa no carga** por `X-Frame-Options: DENY` (H3). | Excepción acotada a `/v/:path*` en `next.config.mjs` (serial, integrador) y un E2E que lo prueba con `next start`. |
| R6 | **Costo de servir fotos por función** (invocaciones y egreso de Storage). | CDN de un día, 308 para toda query, rate limit por IP solo donde se bajan bytes, dos variantes, tope de 6 en la galería. |
| R7 | **Peso del CSS** de seis diseños en una ruta. | Medición al empezar W2, lo común en `parts/`, ratchet de 25 kB gz. |
| R8 | **Matriz de QA** (3 estilos × 5 paletas × datos que faltan + 2 Base + clásico). | Las dos demos (una con pocos datos a propósito) como fixtures de render y de E2E; ZB dedicado a lo visual. |
| R9 | **Acople con BIL y SET.** BIL escribiendo otorgamientos por su cuenta; SET moviendo el contacto mientras SIT edita el panel. | C-SIT10 con test de grafo; SIT antes que SET y el contacto no se mueve en SIT. |
| R10 | **Rotar `SUPABASE_SERVICE_ROLE_KEY` anula todos los links de vista previa.** | Aceptado (como el resto de los tokens firmados); se anota en EXTERNAL-CONFIG. |
| R11 | **Recorte en el navegador** (Safari, fotos de 20 MB en un celular viejo). | El camino ya probado de F1 (`exercise-image-crop`), salida JPEG y error claro si el canvas falla. |
| R12 | **`Practitioner.bio` con datos viejos** que no cumplen el CHECK. | `pre.M41.bioShape` frena antes de aplicar. |

---

## 11. Contratos (para copiar literal en los briefs)

- **C-SIT1** — El nivel se calcula: `SITIO` si existe un otorgamiento con `revokedAt IS NULL`, `startsAt <= now` y
  (`endsAt IS NULL` o `now < endsAt`); si no, `BASE`. Ninguna columna guarda el nivel.
- **C-SIT2** — Ningún vencimiento, revocación ni cambio de nivel escribe `TenantSite` ni `TenantSiteImage`. El contenido
  del Sitio solo lo cambia quien lo edita.
- **C-SIT3** — Lo que el nivel o un interruptor no muestran no viaja en el DTO público ni se cachea.
- **C-SIT4** — Índice global + detalle por consultorio; el detalle solo se pide para un slug que ya está en el índice
  con nivel Sitio. Tags `global:directory` + `global:sites` en los dos.
- **C-SIT5** — La página y la vista previa renderizan con el mismo `SiteView`.
- **C-SIT6** — `app/(sede)/[slug]` sigue `force-static`, `revalidate = 600`, sin cookies, headers ni query; `/[slug]`
  ≤ 103 kB; la única isla de cliente es `sitio-live` (≤ 1 kB gz).
- **C-SIT7** — Las claves de Storage las arma el server (`<tenantId>/site/<imageId>/{l,s}.jpg`); ninguna función recibe
  una clave; solo JPEG, sin metadatos, revalidado al servir.
- **C-SIT8** — La ruta pública de fotos sirve solo con la sede publicada y solo lo que el nivel vigente muestra;
  `max-age` y `s-maxage` de un día, sin `immutable`.
- **C-SIT9** — El token de vista previa va firmado con etiqueta propia, vence, se anula con `previewNonce`, y todo
  rechazo es el mismo 404. La ruta lleva `noindex`, `no-referrer` y `private, no-store`.
- **C-SIT10** — `lib/site-grants-internal.ts` es el único módulo que escribe `TenantSiteGrant`. BIL y Plataforma lo
  llaman dentro de su transacción y revalidan después del commit.
- **C-SIT11** — Toda acción del editor pide `tenant.sensitive`, salvo la presentación, que es solo la propia. Soporte
  nunca publica ni despublica.
- **C-SIT12** — M41 no altera `Tenant` ni agrega valores a ningún enum.
