# Índice de contexto · redes, marca y precios (plantilla para otros productos)

25-nov-2026. Este archivo existe para que **otro producto** (hoy Traze, track «SC · Salida comercial», plan
`~/.claude/plans/necesito-que-asumas-el-serene-blossom.md` §5.4 MKT) use lo de Consultorio Online como **plantilla**:
dónde está cada lineamiento, qué se reusa tal cual y qué es propio de Kinesoft. Se lee primero; los documentos de abajo,
solo lo que haga falta. Rutas relativas a `kinesoft/`.

## 1. Mapa de documentos (en orden de lectura)

| # | Documento | Qué tiene | Para Traze |
|---|---|---|---|
| 1 | `brand-kit/ENTREGA.md` | Qué archivos son finales, cómo se regeneran, Canva, música, orden de publicación | **Reusar el formato tal cual** |
| 2 | `brand-kit/guidelines/SOCIAL.md` | Plan de Instagram: anatomía de una pieza (§1), grilla de 9 que arma el logo (§2), 6 carruseles (§3), 3 reels (§4), promos (§4b), recurrentes (§5), calendario de 30 días (§6), bio y destacadas (§7), Canva/CapCut (§8), checklist (§9) | **Estructura y §1, §2.4, §8, §9 se reusan**; los textos de §2.3-§4b son de Kinesoft |
| 3 | `brand-kit/guidelines/BRAND.md` | Logo, color, tipografía, patrones, movimiento, voz y tono (§7), **precios y ofertas** (§8) | §7.2 reglas de tono y §8.0/§8.2 se reusan; paleta y vocabulario son propios |
| 4 | `brand-kit/guidelines/investigacion-redes.md` | MKT-0: referentes, **normas argentinas** de publicidad de precios y ofertas (§1.4), zonas seguras (§1.2), formatos | **Normas y zonas seguras se reusan**; precios y textos de P1-P4 están viejos (aviso arriba del archivo) |
| 5 | `brand-kit/video/README.md` | Pipeline de video sin Remotion: composición HTML con `seek(ms)`, grilla de 120 BPM, cortes para la música, render a MP4 con el codificador de macOS | **Reusar entero** (es técnica, no marca) |
| 6 | `brand-kit/README.md` | Estructura de carpetas, scripts y **cómo está aislado de la app** (tsconfig, `.vercelignore`, eslint, `.gitignore`, test) | Reusar entero |
| 7 | `~/.claude/plans/necesito-que-asumas-el-nifty-flask.md` | Plan «GA»: §2/§2b/§2c decisiones del 19/20-nov, §5.4 MKT, **§13 tanda WA2** (24-nov: precios, redes sin montos, legales) | Contexto de por qué se decidió cada cosa |

## 2. Lineamientos generales (vigentes al 25-nov) que sirven de plantilla

**Precios y ofertas en redes**
- **Redes sin montos ni porcentajes.** Se dice el beneficio y se manda a la web («Pagando el año tenés descuento y tu
  sitio web bonificado. Mirá los precios en la web.»). Los precios son datos de Plataforma y viven solo en `/precios`.
  Excepción: montos ficticios dentro de pantallas rotuladas «Datos ficticios».
- La **leyenda legal** («Para más información o limitaciones aplicables consulte en www.[web]/condiciones») va solo en
  piezas con **prueba gratis u oferta**, en banda fina (5 % del alto: 68 px en 1350) y letra chica; en video, 5 s o más.
- Toda **oferta** con fecha de inicio y de fin a la vista (Ley 24.240 art. 7). Sin las dos, no sale.
- Antes de publicar prueba u oferta: página `/condiciones`, «Botón de arrepentimiento» y «Darme de baja» en el sitio
  (Disp. 954/2025). Lo revisa el abogado.
- En la web: en grande el **mensual equivalente pagando el año** («por mes, pagando el año»), el regular más chico y
  **sin tachar**. «Bonificado», nunca «gratis» ni «para siempre».
- Un test en la app frena montos y % en las fuentes de las piezas (`tests/unit/ga-mkt-brand-kit-no-prices.test.ts`).

**Textos**
- Voseo rioplatense, claro y profesional; titulares que dicen qué es, sin guiños ni promesas de resultados ni cifras
  (BRAND §7.1 tiene la tabla antes/después).
- Usar los términos del **cliente**, no los internos de la app (ej.: «secretario/a» en redes aunque el rol de la app sea
  «Secretaría»).
- No prometer lo que no está prendido en prod (ej.: WhatsApp hasta `WHATSAPP_MODE=live`); no prometer buscadores.
- Nada con datos reales: elenco ficticio rotulado.

**Visual**
- Piezas 4:5 de 1080 × 1350 (zona segura x 94-986, y 60-1290; el perfil recorta 34 px por lado) y 9:16 de 1080 × 1920.
- Diagonal fija: logo arriba a la izquierda, titular abajo a la izquierda, foco del patrón arriba a la derecha.
- Portadas en los dos fondos de marca con un patrón; pantallas de producto sobre fondo claro con grano; un solo acento.
- **Sin contador de pasos** en los carruseles (Instagram pone los puntos). **Sin la dirección web debajo del logo**.
- Grilla de lanzamiento de 9 que, vista en el perfil, arma el logo; cada pieza se entiende sola en el feed.

**Producción**
- Todo es **HTML generado por código** (prototipo para aprobar → export a PNG/MP4 con el Playwright de la raíz), en una
  carpeta aislada de la app. Los textos se cambian en la fuente, no en Canva.
- Música: pista instrumental de 120 BPM con licencia comercial, montada afuera de Instagram («Audio original»).

## 3. Lo que es propio de Kinesoft (no copiar)

Paleta Sky/Navy/Lima, el Sello C y sus animaciones (A1-A6, C1-C2), los patrones (Ondas, Trama, Cadena, Bruma), el elenco
ficticio (Consultorio Almagro), los textos de cada pieza, los planes (Individual, Consultorio, Clínica, Libre) y sus
precios ($ 23.400 / 78.900 / 136.900 desde el 29-nov, −15 % anual, Sitio $ 149.000, prueba de 30 días, oferta hasta el 31-03-2027), y el
vocabulario de salud.

## 4. Si cambia algo acá

Este índice se actualiza en el mismo cambio que toque `SOCIAL.md`, `BRAND.md` §8 o las decisiones de precios. La fecha
de arriba dice hasta cuándo está al día.
