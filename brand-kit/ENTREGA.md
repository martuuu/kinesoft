# Entrega · cómo se publica el kit de redes

25-nov-2026 · MKT-4 (copy final). Para Martin, o para quien publique. Las reglas de contenido están en
[`guidelines/SOCIAL.md`](guidelines/SOCIAL.md) y [`guidelines/BRAND.md`](guidelines/BRAND.md); acá está **qué archivos
son los finales y qué hacer con ellos**.

## 1. Qué está listo y qué lo frena

| Pieza | Archivo final | Estado | La frena |
|---|---|---|---|
| Grilla de 9 (variante B, «Ondas sobre Navy») | `out/redes/grilla-b/G1.png … G9.png` | Lista | G9 nombra la prueba: `/condiciones` publicada |
| P1 · Planes (6) | `out/redes/p1-planes/` | Lista | La línea de WhatsApp: `WHATSAPP_MODE=live` en prod. `/condiciones` |
| P2 · Oferta lanzamiento (3) | `out/redes/p2-oferta-lanzamiento/` | Falta un dato | **Fecha de inicio** (el día del push, M42d). `/condiciones` |
| P3 · Sitio web (5) | `out/redes/p3-sitio-web/` | Lista | «y mapa» de la pieza 3: el mapa en la app (ver `prototipos/sit-0-sitio/NOTAS.md`) |
| P4 · Turnero online (5) | `out/redes/p4-turnero-online/` | Lista | — |
| P5 · Portal del paciente (5) | `out/redes/p5-portal-del-paciente/` | Lista | — (la pieza 4 sigue con la escena de cobros del consultorio) |
| P6 · Cobros (6) | `out/redes/p6-cobros/` | Lista | — |
| R1, R2, R3 (reels 9:16) | `out/video/r*.mp4` | Listos, sin música | R1 nombra la prueba: `/condiciones` |
| 4 promos 9:16 + 3 versiones 4:5 | `out/video/promo-*.mp4` | Listos, sin música | La oferta: fecha de inicio |

Para todo: el **dominio final** (las piezas dicen `consultorio-online.com`) y el **usuario de Instagram** (sin verificar).
Se cargan en `prototipos/mkt-1-redes/_fuente/build.mjs` (`WEB`, `USER`) y en `video/_fuente/videos.mjs` (`DATOS`).

## 2. Regenerar (desde `brand-kit/`)

```
npm run redes          # arma el prototipo de la grilla y los posteos
npm run redes:png      # los 39 PNG de 1080 × 1350 a out/redes/ (grilla B; --var=a para la A)
npm run video          # arma las composiciones de los diez videos
npm run video:render   # los diez MP4 a out/video/ (unos 35 min; ver video/README.md §3)
```

Cambiar un texto = editar `build.mjs` o `videos.mjs` y volver a correr. **No se retocan textos en Canva**: la fuente de
verdad es el código, y el test `tests/unit/ga-mkt-brand-kit-no-prices.test.ts` (raíz) frena montos y % en las fuentes.

## 3. Canva: para qué sí y para qué no

**Sí:**
1. **Kit de marca** (una vez): logos de `logo/svg/`, colores de `tokens/paleta-canva.md`, Onest y JetBrains Mono.
2. **Portadas de destacadas** (1080 × 1920, círculo de 600 px, Sky/Navy alternados, ícono blanco y un punto lima):
   Empezá · Turnero · Portal · Cobros · Planes · Oferta · Seguridad · Novedades (`SOCIAL.md` §7).
3. **Historias y piezas recurrentes** (`SOCIAL.md` §5) sobre los fondos de `backgrounds/` bloqueados.
4. **Música de los videos**, si se usa la biblioteca de Canva Pro (§4, opción A).

**No:** redibujar el logo, cambiar colores a ojo, reescribir el copy de una pieza ya exportada ni usar plantillas de
Canva sin transformar.

## 4. Música (el toque profesional)

Los videos están cortados sobre una grilla de **120 BPM**: con una pista de 120 (o 60) BPM, todos los cortes caen
solos. Los golpes de cada video están en `video/cortes/<video>.json` y en la tabla de `video/README.md` §4.

**Cómo:** se edita **afuera** de Instagram y se sube el MP4 ya con audio, **sin elegir música en Instagram** (así sale
«Audio original» y no el cartel de la canción).

| Opción | Cómo | Para quién |
|---|---|---|
| **A · Canva Pro** (recomendada si ya pagás Canva) | Subís el MP4 a un diseño de 1080 × 1920 (o 1080 × 1350), sumás una pista de «Audio» marcada para uso comercial, la alineás al cuadro 0 y exportás MP4. | La más simple: una sola herramienta para el kit y el audio. |
| **B · Biblioteca paga + CapCut de escritorio** | Una suscripción con licencia comercial para redes de empresa (Epidemic Sound, Artlist, Musicbed o similar), bajás la pista y la montás en CapCut. | Si querés una pista propia de marca, igual en todos los videos, y el comprobante de la licencia. |

- **Recomendación:** una sola pista instrumental de 120 BPM, sin voz, tono «tecnológico tranquilo» (piano o sintes
  suaves y percusión liviana), usada en los diez videos. Fundido en los últimos 2 s (R1 24→26, R2/R3 26→28, promos
  13,5→16).
- **Antes de pagar:** confirmá que la licencia cubre **uso comercial en redes de una empresa** (no solo «creadores») y
  guardá el comprobante. La biblioteca de CapCut **no** sirve salvo que la pista diga uso comercial.
- La oferta y la prueba gratis pueden salir **sin música** si la licencia no está clara: se entienden sin sonido.

## 5. Publicación

- **Orden:** la grilla de abajo hacia arriba, de a tres por día (G9, G8, G7 → G6, G5, G4 → G3, G2, G1), después el
  calendario de 30 días de `SOCIAL.md` §6.
- **Carruseles:** se suben los PNG de cada carpeta **en el orden del nombre** (01, 02…). Sin contador en la pieza:
  Instagram pone los puntos.
- **Programar:** Meta Business Suite (gratis). El texto de cada publicación y el texto alternativo están en
  `SOCIAL.md` §3.
- **Antes de cada una:** la lista de `SOCIAL.md` §9.
