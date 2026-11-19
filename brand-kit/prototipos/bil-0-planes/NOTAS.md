# BIL-0 · Prototipos de planes y pago

Prototipos navegables de la suscripción para el plan «GA» (§7.2 BIL y §7.3 TRF). No tocan la app. Todas las pantallas
cuentan desde una fecha fija, el **19/11/2026**, sobre un consultorio de ejemplo («Kinesio Sur», plan Consultorio).
Los montos se calculan en vivo con las mismas reglas de `lib/saas-billing-logic.ts`: centavos enteros, proporcional
`floor((2·c·d + p) / (2·p))` con el fin del período exclusivo (el 4 siguiente) y formato `formatARS`.

| Archivo | Qué es |
|---|---|
| `index.html` | Portada con los links |
| `plan-y-uso.html` | «Plan y uso» del Titular. Dos variantes (A · Tablero, B · Ficha) y seis estados |
| `elegir-plan.html` | Elegir o cambiar de plan: precio por mes pagando el año, interruptor «Pagar mensual», oferta, Sitio, resumen de «hoy pagás» y bajada |
| `pagar.html` | Débito automático, pagar el cargo con Mercado Pago, transferencia al alias propio y sus casos |
| `facturacion.html` | Saldo, cargos, pagos con comprobante, saldo a favor y forma de pago activa |
| `avisos.html` | Bandas por estado, Titular contra Secretaria, en compu y en celular, más el calendario de mails |
| `_fuente/` | Fuentes: `base.css` y `base.js` comunes y las páginas. `node _fuente/build.mjs` regenera los HTML |

Cada HTML es autocontenido (solo carga Onest y JetBrains Mono de Google Fonts). Se abren con doble clic.
Parámetros útiles: `plan-y-uso.html?estado=lectura&v=B`, `elegir-plan.html?desde=cons&plan=INDIVIDUAL`,
`pagar.html?metodo=trf&trf=menos`, `facturacion.html?estado=favor`, `avisos.html?estado=lectura&rol=secretaria`.
Del Sitio bonificado (v2, 20-nov): `plan-y-uso.html?estado=cancelada`, `plan-y-uso.html?estado=impaga`,
`plan-y-uso.html?estado=anual&baja=1` (confirmación de la baja), `facturacion.html?estado=cancelada`,
`avisos.html?estado=impaga`. `elegir-plan.html?periodo=mes` abre con «Pagar mensual» prendido.

## Cómo se muestran los precios (contrato para la landing y la app)

Decisión de Martin del 20-nov (plan §2b). Rige **en todos lados**: landing, página de precios, alta, elegir plan,
Plan y uso, mails. La sesión que lo construya copia esto tal cual.

1. **Cuentas.** Todo en centavos enteros con redondeo half-up (`floor((2·c·d + p) / (2·p))`, el mismo del
   proporcional). Año = `halfUp(lista × 12, 9, 10)` (10 % menos). Equivalente mensual = `halfUp(año, 1, 12)`.
   Ahorro = `lista × 12 − año`. Con los precios de hoy cierran exacto (equivalente × 12 = año):

   | Plan | Lista por mes | Año (se cobra) | Equivale por mes | Ahorro por año |
   |---|---|---|---|---|
   | Individual | $ 29.900 | $ 322.920 | **$ 26.910** | $ 35.880 |
   | Consultorio | $ 79.900 | $ 862.920 | **$ 71.910** | $ 95.880 |
   | Clínica | $ 139.900 | $ 1.510.920 | **$ 125.910** | $ 167.880 |
   | Sitio | $ 149.000 por única vez | bonificado con el anual de Consultorio o Clínica | | |

2. **Vista por defecto = pagando el año.** En grande, el equivalente: «$ 71.910 por mes». Debajo, en chico: «Se cobra
   $ 862.920 por año» y «Precio regular ~~$ 79.900~~ por mes · ahorrás $ 95.880». En Consultorio y Clínica, el chip
   «Sitio bonificado»; en Individual, «Sitio: $ 149.000 aparte».
3. **Interruptor «Pagar mensual»**, apagado por defecto. Prendido: en grande el precio de lista («$ 79.900 por mes»),
   debajo «Se cobra cada mes, el día 4» y, como pista, «Pagando el año: $ 71.910 por mes». **Saca el Sitio
   bonificado** (todas las tarjetas dicen «Sitio: $ 149.000 aparte») y la banda de la oferta pasa a «Pagando mensual,
   el Sitio no va bonificado» con «Ver precios pagando el año» (apaga el interruptor).
4. **Lo que se cobra nunca es el equivalente.** El resumen, «Hoy pagás», el checkout, el cargo y el comprobante muestran
   el monto real del año ($ 862.920); el equivalente aparece solo como dato («Equivale a $ 71.910 por mes»).
5. **Libre** no tiene precio ni interruptor: «A medida». Si algún día un precio de lista no da un año entero en
   centavos o un equivalente exacto, manda el redondeo de (1) y lo que se cobra es el año.
6. **Excepción en la app:** quien ya paga mensual entra a «Cambiar de plan» con el interruptor **prendido**, para que el
   resumen no le proponga un cambio de ciclo que no pidió (duda 11). En la landing, el alta y la prueba, siempre
   apagado.

## El ciclo del Sitio bonificado

Decisión de Martin del 20-nov: el Sitio bonificado es por única vez y **se tiene mientras la suscripción esté paga**;
si no, se cae. Los avisos dicen siempre hasta cuándo sigue y qué se conserva.

1. **Se activa** cuando se acredita el pago del año de Consultorio o Clínica con la oferta vigente. No se cobra, ni
   ahora ni después (en el cargo: «Sitio $ 149.000» y «Oferta lanzamiento: Sitio bonificado − $ 149.000»).
2. **Sigue** mientras la suscripción esté paga: al renovar el año y también si después pasa a mensual sin cortes.
3. **Se cae el mismo día que el acceso:**
   - **Baja:** sigue hasta el último día pagado (ej.: 3/8/2027) y el día siguiente vuelve al Base.
   - **Impaga:** sigue durante los días para pagar (cargo del 4, vence el 9, 10 días más) y vuelve al Base el día que
     el consultorio pasa a solo lectura (ej.: renovación del 4/11 sin pagar → Base desde el 21/11).
4. **Qué se conserva:** todo, no se borra nada (BC4): textos, fotos, servicios, profesionales, el estilo elegido y la
   configuración. La dirección `/<slug>` sigue andando con la página Base (logo y acceso al turnero; en solo lectura,
   con el turnero pausado).
5. **Cómo se recupera:** volviendo a pagar el año en Consultorio o Clínica (vuelve tal como estaba) o comprando el Sitio
   aparte por $ 149.000 (queda también pagando mensual). Vuelve publicado al acreditarse el pago.
6. **Dónde se avisa:** la confirmación de la baja (antes de confirmar), la banda de Plan y uso, la tarjeta y el bloque
   «Qué pasa con tu Sitio» (hasta cuándo · qué se conserva · cómo recuperarlo), Facturación y los mails (columna
   «Sitio bonificado» del calendario en `avisos.html`). La Secretaria solo ve que la página vuelve a la versión
   básica y desde cuándo, sin montos.

## Las dos variantes de «Plan y uso»

- **A · Tablero.** Arriba, el plan en grande con una **línea de tiempo del acceso** (prueba → días para pagar → solo
  lectura, con la marca de «Hoy») y, al lado, un **recibo** con lo próximo a pagar. Abajo, tres tarjetas: usuarios,
  forma de pago y Sitio; la oferta lanzamiento y la baja. En el celular suma una barra fija con «Pagar» si hay deuda.
- **B · Ficha.** Una sola tarjeta con filas (Plan, Lo próximo, Forma de pago, Usuarios, Sitio, Incluye, Baja), cada una
  con su acción a la derecha, y las etapas del acceso como chips. Es la evolución directa del `plan-usage-panel.tsx`
  actual.

**Recomendación: A.** La línea de tiempo explica el estado sin leer un párrafo (cuánto queda, qué pasa después y desde
cuándo), y el recibo responde siempre las tres preguntas de plata: cuánto, cuándo y por qué. B es más barata de construir
porque reusa el `Row` actual; si el costo pesa, B con el recibo de A es un buen punto medio. Para el resto de las pantallas
hay una sola propuesta.

## Decisiones que tomé (defaults para confirmar)

1. **Subir de plan, mensual:** rige al instante y el proporcional **se suma al próximo cargo** (como ya hace
   `prorate` + `SaasAdjustment`). «Hoy pagás $ 0» y el recibo muestra el cargo del 4 con la diferencia. Así no pedimos
   un segundo pago y funciona igual con el débito automático, que no puede cobrar montos sueltos. Si alguien sube y da
   de baja antes del 4, el proporcional queda como último cargo (la baja no lo anula).
2. **Subir de plan con el anual:** se paga **hoy** la diferencia de los precios anuales por los días que quedan del año
   (ej.: Consultorio → Clínica el 19/11 con el año 4/8/2026–3/8/2027 = $ 648.000 × 258/365 = **$ 458.038,36**).
3. **Pasar de mensual a anual:** el año arranca **el 4 siguiente**, cuando termina lo ya pagado: no hay superposición ni
   proporcional. Si además sube de plan, el proporcional del mes en curso va en el mismo pago (Individual mensual →
   Consultorio anual = $ 25.000 + $ 862.920 = **$ 887.920**).
4. **Anual desde la prueba:** elegirlo no cobra nada hoy. El cargo del año se genera al terminar la prueba y el año va
   del día siguiente (24/11/2026 al 23/11/2027); se puede pagar antes, sin perder días de prueba. Ese año no queda
   anclado al día 4 (si después pasa a mensual, el primer cargo es proporcional hasta el 4).
5. **Bajar de plan:** mensual, programado para el próximo 4; con el año pagado, **al terminar el año** y sin reintegro
   (bajar el 4/12 haría perder lo pagado). Pasar de anual a mensual, también al renovar. La bajada pide elegir
   exactamente quiénes dejan de entrar (el Titular no se puede elegir) y explica que quedan deshabilitados, no borrados.
6. **Cargo después de la prueba:** si no se paga en los 7 días, **se anula y no queda deuda**; el consultorio queda en
   solo lectura con los datos guardados. Es distinto del consultorio que ya pagaba y se atrasa: ahí la deuda sigue.
7. **Débito automático y un cargo ya vencido:** el débito arranca con el próximo cargo; el vencido se paga ahora con
   Mercado Pago o transferencia (lo dice la pantalla de pago).
8. **Pago parcial no reactiva:** el acceso vuelve cuando no queda nada vencido. Lo parcial queda a cuenta.
9. **Transferencia:** alias y CVU fijos por consultorio; lo de menos deja el cargo abierto con lo que falta, lo de más
   queda a favor y se descuenta solo del próximo cargo (ej.: llegan $ 100.000 por $ 79.900 → $ 20.100 a favor → el 4/12
   se cobran $ 59.800). Desde la cuenta de un tercero se acepta igual y se muestra quién transfirió (señal, sin bloquear).
   Una transferencia sin cargo abierto queda a favor.
10. **«Ya transferí»** solo cambia la pantalla a «Buscando…». A los 30 minutos sin acreditar ofrece mandar el comprobante
    (el camino manual de hoy queda de respaldo) y pide no repetir la transferencia.
11. **Solo lectura:** se ve todo (agenda, pacientes, HC), los botones de cargar quedan con candado y una explicación, y el
    turnero online se pausa. El paciente ve «En este momento no estamos tomando turnos online», sin decir por qué.
12. **Secretaria y profesionales:** nunca ven montos ni deudas. Ven qué pasa y desde cuándo, y un botón «Avisarle» que
    manda un aviso a la campana del Titular (uno por día). No reciben mails de plata.
13. **Oferta lanzamiento:** a la vista en elegir plan, con las condiciones en cuatro líneas (v2: el Sitio se tiene mientras la
    suscripción esté paga, también pasando a mensual; si se cancela o queda impaga vuelve al Base con todo guardado;
    Individual anual tiene el 10 % y el Sitio aparte; no se renueva sin avisar 15 días antes) y la fecha de fin
    como dato a completar. Sin cuenta regresiva ni urgencia falsa. En el resumen, el Sitio aparece con su precio y una
    línea de bonificación por el mismo monto, para que se vea qué se regala.
14. **La baja siempre está a la vista** en Plan y uso, con lo que pasa al darse de baja (hasta cuándo se usa y que no se
    cobra más), también en prueba («no hace falta hacer nada»).
15. **Renovación anual:** aviso 15 días antes con el precio del año siguiente; sin aviso, no se renueva.
16. **(v2) Equivalente también en Plan y uso:** quien paga el año ve «$ 71.910 por mes · se cobra $ 862.920 por año».
    La oferta de Plan y uso para quien paga mensual usa la misma regla.
17. **(v2) Baja con el Sitio bonificado:** «Dar de baja» abre una confirmación con el bloque del Sitio (hasta cuándo,
    qué se conserva, cómo recuperarlo) antes del botón. Cancelada, la baja se puede deshacer hasta el último día
    («Seguir con la suscripción»).
18. **(v2) Si la baja rige, el consultorio queda en solo lectura** con los datos guardados (como al terminar la prueba sin
    pagar). Es lo que muestra la línea de tiempo del estado «cancelada».

## Casos borde que encontré y cómo quedaron

| Caso | Cómo lo resolví |
|---|---|
| Proporcional con centavos (24/11–3/12 = 10/30 de $ 79.900 = **$ 26.633,33**) | Se muestra tal cual: es lo que da la cuenta. Duda abajo |
| Subir y dar de baja antes del 4 | El proporcional queda como último cargo |
| Bajar con usuarios de más | Hay que elegir quiénes; el botón no se habilita hasta que la cantidad es exacta |
| Bajar durante la prueba | Rige hoy (no hay nada cobrado); igual hay que elegir quiénes dejan de entrar |
| Anual → mensual + subir | Pasar a mensual se programa al renovar; para subir ya, se sugiere elegir anual |
| Ya tiene el Sitio y elige el anual | «Ya tenés el Sitio»: no se cobra ni se bonifica dos veces |
| Individual anual + Sitio | 10 % en el plan y el Sitio a $ 149.000, cobrado hoy |
| Débito rechazado dos meses | Banda de solo lectura con los 2 cargos, «Cambiar tarjeta» y «Otro medio» |
| Pago parcial y después Mercado Pago | El link de Mercado Pago cobra solo lo que falta |
| Transferencia de más | Saldo a favor y el próximo cargo ya descontado; reintegro a pedido |
| Transferencia de un tercero | Se acepta; se muestra nombre, CUIT y cuenta; «¿No la reconocés? Avisanos» |
| Transferencia que no llega | A los 30 min, «no la repitas» + comprobante manual |
| Mercado Pago pendiente (efectivo) | Se acredita sola cuando paga; si cae después del plazo, igual se imputa y reactiva |
| Mercado Pago rechazado | «No se te cobró nada» + reintentar o transferir |
| Cuotas con interés en Mercado Pago | Se aclara que Mercado Pago puede sumar el costo; el cargo es el mismo |
| Solo lectura y pacientes | Turnero pausado con mensaje neutro; la HC se sigue leyendo (Ley 26.529) |

## Textos a revisar con el abogado o el contador

En las pantallas están marcados con la etiqueta «revisar».

- **Factura (contador, bloqueante para cobrar).** Las pantallas muestran un «Comprobante de pago» que dice «no es una
  factura». Cobrar un servicio exige emitir el comprobante fiscal que corresponda a la condición de la plataforma ante
  ARCA. Hay que definir cómo se emite y cómo se pide (`[Cómo pedir la factura: a definir]`) antes de pasar a `mp`.
- **Precio final e impuestos.** Puse «precios finales, en pesos, con impuestos incluidos». Confirmar si va con IVA
  incluido o discriminado (los consultorios responsables inscriptos lo van a pedir) y cómo se exhibe.
- **Oferta lanzamiento.** Fecha de fin, a quién aplica (¿también a quien ya paga mensual y se pasa al anual?), que el
  Sitio queda del consultorio y qué pasa con el Sitio bonificado si se arrepiente del anual.
- **Arrepentimiento y baja.** Plazo de arrepentimiento en la contratación a distancia (puse «10 días» en el anual) y si
  aplica a un profesional que contrata para su consultorio; botón de baja visible y por el mismo medio; que el año
  pagado no se reintegra después de ese plazo.
- **Renovación automática del anual** con aviso de 15 días y precio nuevo.
- **Reintegro del saldo a favor:** plazo y a qué cuenta (la de origen).
- **«No queda deuda»** si no se paga después de la prueba: es un compromiso escrito.

## Dudas para Martin

1. **Variante de Plan y uso:** ¿A (recomendada) o B?
2. **Proporcional al subir de plan mensual:** ¿en el próximo cargo (recomendado, como hoy) o se cobra en el momento?
3. **Anual elegido en la prueba:** ¿el año desde el fin de la prueba (recomendado) o anclado al 4 con un proporcional?
4. **Oferta para quien ya paga mensual:** en el prototipo, sí aplica al pasarse al anual. ¿Y si ya compró el Sitio?
   (prototipo: no recibe nada; alternativa: los $ 149.000 a favor).
5. **Cargos en solo lectura:** el estado 3 muestra 2 cargos acumulados (octubre y noviembre). ¿Se siguen generando
   cargos mientras está en solo lectura? Recomiendo generar uno más como máximo y después dejar de generar (sin borrar
   nada) hasta que vuelva.
6. **Centavos en los proporcionales:** ¿se muestran ($ 26.633,33) o se redondea a peso a favor del cliente?
7. **Orden de las formas de pago:** el prototipo pone primero transferencia (es lo nuevo y la comisión del proveedor es más baja que la de tarjeta). Para
   el mensual conviene empujar el débito automático (nadie se olvida de pagar). ¿Cuál va primera?
8. **«Ya transferí» y el plazo:** si manda el comprobante porque la transferencia no aparece, ¿pausamos el plazo de solo
   lectura (por ejemplo, 48 h) mientras se revisa?
9. **Banda de la Secretaria en prueba:** el prototipo le muestra «El consultorio está en prueba hasta el 23/11» (se
   puede ocultar). ¿O nada hasta que vence?
10. **Reintegro del saldo a favor:** ¿a pedido por Soporte (prototipo) o automático al dar de baja?

11. **(v2) Interruptor para quien ya paga mensual:** el prototipo lo abre prendido en «Cambiar de plan» (recomendado:
    no le proponemos cambiar de ciclo sin que lo pida). ¿O siempre apagado, también ahí, como venta del anual?
12. **(v2) Sitio bonificado al pasar a mensual:** el prototipo dice que sigue mientras la suscripción esté paga sin
    cortes (lo que decía la oferta aprobada). Alternativa: se cae al dejar el anual.
13. **(v2) Volver al anual después de perder el Sitio:** ¿vuelve bonificado aunque la oferta lanzamiento ya haya
    terminado? (prototipo: sí, porque ya la usó; alternativa: solo con la oferta vigente o pagándolo aparte).
14. **(v2) Sitio comprado aparte y baja total:** ¿también vuelve al Base si se da de baja la suscripción? (lo más
    simple: sí, la página pública depende de la suscripción; se conserva todo igual).

## Qué quedó afuera

El modal de verificación (2FA) al confirmar, los mails en sí (solo está el calendario), el alta desde la landing y cómo
el consultorio obtiene su alias (lo define TRF-0 con el proveedor). Titular, CUIT y entidad del CVU quedaron como datos
a completar.
