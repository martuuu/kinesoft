# MKT-1 · Redes: la grilla de 9 y los 6 posteos — notas

19-nov-2026 · Plan «GA» §5.4 (MKT-1), con las decisiones de §2, §2b y §2c. Prototipo para aprobar: **nada está
exportado**. El plan completo (textos, reels, calendario, bio) está en
[`guidelines/SOCIAL.md`](../../guidelines/SOCIAL.md).

## Qué hay

| Archivo | Qué es |
|---|---|
| `index.html` | Un solo HTML autocontenido (solo sale a buscar Onest y JetBrains Mono). Arriba, la grilla de 9 en sus dos variantes: como se ve en el perfil (recorte 3:4) y las nueve piezas sueltas a 4:5. Abajo, los 6 posteos completos (31 piezas). El botón «Mostrar zona segura y recorte del perfil» dibuja en cada pieza suelta la zona segura (x 94 a 986, y 60 a 1290) y los 34 px por lado que recorta el perfil. |
| `_fuente/build.mjs` | Lo arma: `node brand-kit/prototipos/mkt-1-redes/_fuente/build.mjs`. Importa el sistema de LAB-4 (`kit.css`, patrones y escenas) desde `../lab-4-sistema/_fuente/`, sin copiarlo. |

## Cómo está hecha cada pieza

Cada pieza es un lienzo de **1080 × 1350 px** (el archivo real) que se achica para entrar en su marco. Para exportarla
en MKT-2 alcanza con darle 1080 px de ancho al marco y capturarla: no hay que rediseñar nada.

## Decisiones que tomé

- **Dos variantes de grilla** (A · Baldosa y B · Ondas sobre Navy). Recomiendo A; el porqué está en `SOCIAL.md` §2.2.
- **No deformé la C.** Con la apertura de 110° del logo, los remates caen cerca de las esquinas entre G2, G3, G5 y G6. El
  brief sugería abrirla unos grados para evitarlo; preferí no tocar el logo.
- **En los 34 px laterales de cada archivo el dibujo sigue** (el brief pedía dejarlos sin trazos): si se cortan, en el
  feed cada pieza muestra una franja lisa al costado.
- **G5 lleva el titular de la landing** y G6 la palabra «Online» adentro del punto lima.
- **Regla nueva de precios en P1:** en grande el equivalente mensual pagando el año, con «por mes, pagando el año» al
  lado; debajo, «Precio regular: $ … por mes», más chico y sin tachar.
- **Fondos por tipo de pieza:** portadas en Sky o Navy con un patrón; pasos con pantalla en App con Bruma (ya sin el punto
  lima); planes en Claro, Sky y Navy lisos.
- **Tono:** rehíce los titulares del brief que eran cancheros («Dar turnos sin contestar mensajes», «Tus pacientes
  también tienen su app», «Cobros sin perseguir a nadie»). La tabla está en `BRAND.md` §7.1.
- **Escenas:** son las de LAB-4, con su elenco ficticio. Tres maquetas chicas son nuevas y solo de este prototipo: el
  link del turnero, el sitio Base y el ícono en la pantalla de inicio.

## Lo que es dato a completar (borde punteado en las piezas)

`[fecha]` de vigencia de los precios · `[fecha de inicio]` y `[fecha de fin]` de la oferta · el dominio
(`consultorio-online.com` es el de los prototipos de LAB-4) · el usuario de Instagram (`@consultorioonline`, sin
verificar). El perfil dibujado es una maqueta neutra: los seguidores van con raya porque no se inventan cifras.

## Por pulir en MKT-2

- P5, pieza 4: usa la escena de cobros del consultorio; hay que cambiarla por una pantalla del portal del paciente.
- Los puntos de cada plan en P1 están resumidos de `lib/saas-plans-public.ts`: se copian de ahí el día que se exporta.
- Las portadas de las destacadas están solo insinuadas.
- La variante A, abajo a la derecha (G9), tiene el azul más claro del degradé: el texto blanco da 3,6:1 (alcanza para
  texto grande). Si se quiere más contraste, se acorta el degradé o G9 pasa a texto navy.

## Cómo se verificó

Playwright (Chromium) sobre `file://`, a 1500 px de ancho, con capturas miradas: los dos perfiles, las 18 piezas de
grilla sueltas, las 31 piezas de los posteos y seis piezas a tamaño real (1080 × 1350). Consola sin errores, sin pedidos
fallidos y sin scroll horizontal a 1500 y a 390 px.

**No verificado:** Safari y Firefox; el recorte real del perfil en una cuenta de prueba de Instagram; la lectura en un
celular de verdad.


## 25-nov · MKT-4: copy final (manda sobre lo de arriba)

Pedidos de Martin y decisiones de la tanda WA2 (plan §13.2, decisiones 3, 4 y 6):

- **Sin contador «i/N»** en los carruseles: Instagram ya muestra los puntos.
- **Grilla:** G1 «Agenda por profesional: quién llegó y quién está en atención.» · G2 «Turnos online, desde tu sitio» y
  «Vos ajustás los parámetros.» · G3 «…con secretario/a» (no «Secretaría»: no es un término del cliente) · G9 30 días.
- **Leyenda** solo en piezas con prueba gratis u oferta, en banda de 68 px y letra de 18 px (antes 112 px y mayúsculas).
- **P1 Planes:** sin montos ni %; 30 días gratis «no te pedimos tarjeta»; WhatsApp en los puntos (no se publica hasta
  `WHATSAPP_MODE=live`). **P2:** «Pagás el año completo…», «Abonás el año entero.», «El sitio web queda bonificado.»,
  hasta el 31-03-2027. **P3:** «Nivel 2 · Pago único», sin monto ni leyenda, suma «y mapa». **P4:** «desde tu sitio
  web», paso 1 «Tu sitio ya trae el turnero» (con el sitio Base), sin «Paga la seña» (5 piezas).
- **Export:** `_fuente/export.mjs` (`npm run redes:png`) deja los PNG de 1080 × 1350 en `out/redes/` (grilla B por
  defecto, `--var=a` para la A). Verificado: 39 PNG medidos a 1080 × 1350 y mirados.
- El «Por pulir» de arriba (P5 pieza 4 con la escena de cobros del consultorio, destacadas) sigue abierto.
