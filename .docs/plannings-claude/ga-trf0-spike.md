# GA · TRF-0 — Spike de cobro por transferencia con imputación automática

> Sesión **TRF-0** del plan «GA» (`~/.claude/plans/necesito-que-asumas-el-nifty-flask.md` §7.3), 19-nov-2026.
> Solo investigación: **no se tocó la app**, no se abrió ninguna cuenta y no se llamó a ninguna API real. Fuentes:
> documentación pública de Talo (sitio, docs, código fuente de las docs y del SDK en GitHub, términos y condiciones),
> de Mercado Pago y del BCRA, más lectura del repo. Cada dato lleva su fuente y una marca:
> **[doc]** = verificado en la documentación · **[inf]** = inferido · **[no dice]** = la documentación no lo dice.
> No es asesoramiento legal.

## 1. Conclusión (media página)

- **(S) consultorio → plataforma: Talo sirve.** La plataforma abre su **propia cuenta de comercio** en Talo (no la de
  partner: esa «no recibe pagos») y le da a cada consultorio un **alias fijo** con la Customers API. Cada transferencia
  dispara un aviso; la app consulta la transacción y la imputa con `imputeApprovedPaymentInTx`, que ya resuelve lo de
  menos (el cargo queda abierto) y lo de más (queda a cuenta). En (S) **nunca hace falta reintegrar**: eso elimina la
  parte más incierta de Talo. Lo que falta confirmar es menor: si la transacción de un cliente fijo trae el CUIT del
  emisor y cuánto cuesta en total (comisión + IVA + impuesto a los créditos).
- **(P) paciente → consultorio: Talo sirve con condiciones.** El modelo partner existe y está bien documentado en lo
  básico: cada consultorio conecta su cuenta Talo, la plata va **a su cuenta** y solo se retira a cuentas **de su misma
  titularidad**; Talo es PSP inscripto en el BCRA. Pero hay cinco cosas que obligan a ajustar el diseño (§5): el alta
  de partner productivo pide una **reunión de homologación**; el vencimiento del cobro es **por cuenta**, no por cobro;
  la vida del token `PAR-` **no está documentada**; los reintegros que pide una plataforma integrada necesitan que el
  consultorio **habilite ese canal con doble factor**, dentro de **topes diarios**; y los avisos llegan **sin firma**.
  Cada consultorio, además, tiene que abrir su cuenta Talo con validación biométrica (hasta 36 h, o hasta 5 días hábiles
  si es una sociedad).
- **Plan B.** No encontré otro proveedor con documentación pública, sandbox y un modelo de plataforma que opere cuentas
  de terceros **sin custodiar la plata**. Para (S) hay reemplazos razonables: **LocalPayment** (CVU por cobro, sandbox
  y webhook con el CUIT del pagador) o la transferencia con comprobante revisada a mano, que ya existe. Para (P) el
  plan B realista es **quedarse con Mercado Pago** (ya conectado) más el cobro a mano, y volver a mirar el mercado
  cuando el BCRA habilite el «Cobro con Transferencia» para cobros que no sean préstamos.
- **Mercado Pago no cambia el diseño.** En Argentina no ofrece «transferencia» dentro de Checkout Pro y no tiene un
  aviso por transferencia entrante al CVU de la cuenta (§4).
- **Turnero con cobro obligatorio (15 min): no en la primera versión.** Es técnicamente posible (Talo deja vencer un
  cobro desde 5 minutos), pero el paciente tiene que salir a su home banking, copiar el alias y transferir el monto
  exacto, y lo tardío termina en un reintegro que puede no salir solo. Primero links y portal, midiendo la demora real
  de acreditación (§5.4).
- **Lo que solo se sabe con una cuenta de prueba:** cuánto dura el token `PAR-` y si se renueva; si el partner puede
  reintegrar con su token; qué pasa con una transferencia a un CVU vencido; si un cobro UNDERPAID acepta una segunda
  transferencia que lo complete; si Talo avisa al vencer; cuántas veces reintenta un aviso; si la transacción de un
  cliente fijo trae el CUIT del emisor; y si el reintegro devuelve la comisión.

## 2. Ficha de Talo

### 2.1 Quién es

| Pregunta | Respuesta | Marca | Fuente |
|---|---|---|---|
| Razón social | **Talo Pay S.A.S.**, CUIT 30-71863548-5, Concepción Arenal 4501, CABA | [doc] | Términos §23.1 |
| ¿Es PSP inscripto? | **Sí.** «Proveedor de Servicios de Pago que Ofrece Cuentas de Pago (PSPCP) inscripto en el BCRA bajo el N° 34.765» | [doc] | Términos, definiciones y §23.1 |
| ¿Se apoya en otro? | Sí, **también**: algunas cuentas las provee **Cresium S.A.** (PSPCP N° 34600, CUIT 30-71845660-2). Cada cuenta tiene un único proveedor, que se informa antes de abrirla y figura en el extracto | [doc] | Términos §23.1 y definición «Proveedor de la Cuenta» |
| ¿De quién es la cuenta y la plata? | Del usuario: «cuentas virtuales a nombre del usuario»; los fondos están «segregados del patrimonio de Talo Pay» en cuentas a la vista en pesos de entidades financieras del país | [doc] | Términos §23; FAQ de la home |
| Antigüedad y madurez | No encontré fecha de fundación. Señales: ejemplos de la API con fechas de 2024; empezó con cripto y **apagó cripto y PIX por API desde el 1-oct-2026** (devuelven 503); la app de Shopify salió en julio de 2026; SDK `talo-pay` v1.3.1 (licencia MIT, 19 commits, 13 estrellas); términos actualizados el 16-nov-2026; el changelog público tiene dos entradas sin fecha | [inf] | Payments API; Shopify App Store; repo del SDK; changelog |
| Integraciones conocidas | Tiendanube, Shopify, WooCommerce, VTEX, Magento, PrestaShop, Odoo, e3stores, Tiendastic, Empretienda; servidor MCP oficial | [doc] | `talo.com.ar/llms.txt`, home |
| Página de estado | `status.talo.com.ar`: 12 componentes (API, plataforma, checkout, **webhooks a comercios**, red bancaria, notificaciones de crédito, etc.); suscripción por mail, Slack, RSS o webhook | [doc] | docs `/status-page` |
| Soporte | Docs remiten a `devrel@talo.com.ar` para lo que no está escrito; reuniones técnicas desde la home; reclamos por devoluciones a `admin@talo.com.ar` | [doc] | docs `/transfers/webhooks`; Términos §25 |

### 2.2 Modelo partner y token `PAR-`

| Pregunta | Respuesta | Marca | Fuente |
|---|---|---|---|
| Flujo | Redirigir a `app.talo.com.ar/authorize/{partner_id}?referred_user_id=<id nuestro>` (sandbox: `sandbox.talo.com.ar/authorize/...`) → el comercio se registra o inicia sesión y acepta → vuelve con `code` (vale **5 minutos**) → `POST /auth/tokens` con `code`, `client_id` (= partner_id) y `client_secret` → `token` `PAR-…`, `user_id` de Talo y nuestro `referred_user_id` | [doc] | `/partners/authentication`; SDK `docs/partners.md` |
| ¿Vence el `PAR-`? | **No lo dice.** El SDK, cuando recibe un `accessToken` de partner, no lo renueva (solo renueva los tokens propios `TL-`, que son JWT con `exp`; si no lo trae, asume 1 hora) | [no dice] / [inf] | `/partners/authentication`; SDK `src/core/auth.ts` |
| ¿Se renueva? | No hay refresh token documentado. Si el `code` vence, «redirigir al usuario a la URL de autorización nuevamente» | [no dice] | `/partners/authentication` |
| ¿Se revoca? | Los términos dicen que la autorización «podrá ser revocada para las operaciones futuras» y que el canal de devoluciones se revoca «con efecto inmediato» desde la plataforma de Talo. No hay aviso al partner documentado (el único aviso es «cuenta activada» o rechazada) | [doc] / [no dice] | Términos §24-25; `/partners/account` |
| ¿Qué puede hacer el partner? | **Documentado:** leer el estado de la cuenta (`GET /users/{id}/account`, solo con `PAR-`), configurarla (`PATCH /users/{id}`: prefijo de alias, vencimiento, cancelación automática, tolerancia), programar **retiros automáticos** a una cuenta del mismo titular y crear cobros (Payments o Customers API) enviando su `partner_id`. **No documentado:** reintegrar, listar transacciones y consultar saldos con el `PAR-` (esos endpoints existen pero se documentan con el token del comercio) | [doc] / [no dice] | `/partners/introduction`, `/partners/account`, SDK `docs/partners.md` |
| Credenciales | Sandbox: se crean solas desde la doc de partners. Producción: integrar el flujo completo en sandbox → **reunión de homologación** («nos mostrás el flujo funcionando de punta a punta») → credenciales. Piden nombre, URL de retorno, **comisión del partner (0 % a 5 %)**, y opcionalmente URL de aviso y logo | [doc] | `talo.com.ar/partner` |
| Comisión del partner | Opcional, de 0 a 5 %, fija por juego de credenciales; se suma a la de Talo y el IVA va sobre el total. Talo la descuenta en cada cobro y la paga **a fin de mes contra factura** del partner | [doc] | `talo.com.ar/partner` |
| ¿El consultorio ya tiene Talo? | Solo acepta la conexión. Puede conectarse antes de que le aprueben la cuenta | [doc] | `talo.com.ar/partner` |

### 2.3 Cobros, vencimiento y CVU

| Pregunta | Respuesta | Marca | Fuente |
|---|---|---|---|
| CVU por cobro | `POST /payments/` → `quotes[]` con `cvu` y `alias`, `payment_url` alojada y `expiration_timestamp`. Campos: `price.amount` (**pesos enteros**: «100 = 100 ARS, not cents»), `external_id`, `webhook_url` **por cobro**, `client_data` (incluye `cuit`), `partner_id` (obligatorio para partners) | [doc] | `/transfers/payments-api`; SDK `src/schemas.ts` |
| CVU fijo por cliente | `POST /customers/` → `bank_info.cvu` y `alias` (prefijo de cuenta + sufijo, ≤ 20 caracteres); `webhook_url` **por cliente**. Ojo: cambiar el alias con `create_new_cvu: true` **asigna otro CVU y libera el anterior**, y aun con `false` Talo puede cambiarlo «si el proveedor no lo permite» | [doc] | `/transfers/customers-api` |
| Estados del cobro | `PENDING`, `SUCCESS` (monto exacto), `OVERPAID`, `UNDERPAID`, `EXPIRED`. En reportes aparece también `REFUND` | [doc] | Payments API; `/transfers/reporting` |
| ¿Se fija el vencimiento por cobro? | **No.** Al crear el cobro no hay campo de vencimiento. Se fija **por cuenta**: `cancellation_period_minutes` de **5 a 20.160** (14 días) o `cancellation_period` en horas (1-200), más `automatic_cancellation`. Aplica solo a la Payments API | [doc] | `/partners/account` |
| ¿Se puede extender? | Sí: `PUT /payments/{id}/expiration` sobre un cobro `PENDING`. No dice si sirve para **acortar** | [doc] / [no dice] | Payments API |
| ¿Cancelar un cobro o invalidar su CVU? | No hay endpoint documentado. Existe `PUT /payments/{id}/price` (cambia el monto y recalcula el estado; no sobre `EXPIRED`) | [no dice] / [doc] | Payments API |
| Transferencia a un CVU vencido | **No lo dice.** Solo que el estado pasa a `EXPIRED` «(~5 días)» por defecto | [no dice] | Payments API |
| Tolerancia | `transfer_tolerance` entero de 0 a 10.000 en la cuenta (sin unidad documentada) | [doc] / [no dice] | SDK `src/schemas.ts`; `/partners/introduction` |
| Montos mínimos y máximos | No documentados. Los términos permiten a Talo fijar límites por prevención de fraude y lavado | [no dice] | Términos §8 |
| Cantidad de CVU | No documentada | [no dice] | — |
| Rate limits | No documentados; los términos remiten a un «anexo técnico» | [no dice] | Términos (API) |
| Datos del emisor | En el cobro: `transactions[].transaction_data.PROCESSED` trae `senderCuit`, `senderTitular`, `sender` (CBU/CVU), `trxId`. La doc avisa que la ubicación del arreglo en el ejemplo no coincide con la tabla de campos: hay que verificarlo con una respuesta real | [doc] | Payments API |
| Inconsistencia | El «Flujo completo» crea el cobro **sin** autorización; el SDK siempre manda el token. Usar siempre el token | [doc] | `/transfers/flujo-completo`; SDK README |

### 2.4 Conciliación

| Pregunta | Respuesta | Marca | Fuente |
|---|---|---|---|
| Un cobro | `GET /payments/{id}` (la fuente de verdad después de cada aviso) | [doc] | Webhooks |
| Cobros por fecha | `GET /payments/?user_id&start_date&end_date`: **ignora `limit` y no pagina**, trae todo el rango; recomiendan rangos de un día o una semana | [doc] | `/transfers/reporting` |
| Movimientos por fecha | `GET /transactions/?user_id&start_date&end_date&limit` con **paginación por cursor** (`lastEvaluatedKey`); tipos `INBOUND`, `OUTBOUND`, `REFUND`; trae `payment_id`, `gross_amount`, `commission_amount`, `taxes[]`. **No filtra por cliente** | [doc] | `/transfers/transactions-api` |
| Una transacción | `GET /transactions/{id}` documenta el CUIT del emisor, pero en sandbox devolvió **403** («no reproducible hoy») | [doc] | Transactions API |
| Transacciones de un cliente fijo | Solo `GET /customers/{cid}/transactions/{tid}` (una por vez). El esquema del SDK para esa respuesta **no incluye CUIT ni titular** | [doc] / [no dice] | Customers API; SDK `src/schemas.ts` |
| Costos visibles | El ejemplo real muestra comisión, IVA de la comisión y **impuesto a los créditos del 0,6 %** (`tax_type: CREDIT`) por transacción | [doc] (ejemplo) | Payments API |

### 2.5 Avisos (webhooks)

| Pregunta | Respuesta | Marca | Fuente |
|---|---|---|---|
| Contenido | Cobro: `{message: "Pago Actualizado", paymentId, externalId}`. Cliente fijo: `{message: "Pago recibido", transactionId, customerId}`. «Minimalista por seguridad»: siempre hay que consultar | [doc] | `/transfers/webhooks` |
| Cuándo | Al quedar `SUCCESS`, `OVERPAID` o `UNDERPAID`. **No dice** si avisa al vencer | [doc] / [no dice] | `/ecommerce/API/webhook` |
| Reintentos | Reintenta si no recibe 200/201 o hay timeout; pide responder en menos de 3 s. **Sin cantidad, intervalo ni duración** | [doc] / [no dice] | Flujo completo; Webhooks |
| Duplicados y orden | Pide procesar de forma idempotente («podés recibir más de una notificación para el mismo pago»). Orden: no dice | [doc] / [no dice] | Flujo completo |
| Firma | **No hay.** «Pronto: firma HMAC en cabecera `X-Talo-Signature`» validable con el `client_secret`. El manejador del SDK solo valida la forma del cuerpo y consulta el pago | [doc] | Webhooks; SDK `src/webhooks.ts` |
| IPs | No documentadas | [no dice] | — |

### 2.6 Reintegros

| Pregunta | Respuesta | Marca | Fuente |
|---|---|---|---|
| Cómo | `POST /payments/{id}/refunds` con `FULL` o `PARTIAL` (`amount` en string, solo ARS). El SDK además exige `user_id` y `blame` (`team_id`, `mail`) | [doc] | `/transfers/refunds`; SDK |
| Plazo | Asíncrono: queda `PENDING` y se consulta. En sandbox los parciales quedan `SUCCESS` en la misma respuesta. Sin plazo publicado | [doc] / [no dice] | Refunds |
| ¿A dónde vuelve? | **Solo al mismo CBU o CVU de origen**; nunca más que el monto original. Talo genera un comprobante con id de COELSA | [doc] | Términos §25 |
| Reglas | Un solo reintegro `PENDING` por cobro a la vez (`409 refund.already.pending`); `FAILED` = no se movió plata, se puede reintentar; sin fondos acreditados no hay reintegro | [doc] | Refunds |
| Desde una plataforma integrada | El comercio debe **habilitar el canal con doble factor**; Talo los ejecuta en forma automática **dentro de los límites diarios y por operación** de la cuenta; el comercio lo revoca cuando quiera | [doc] | Términos §25 (iii) |
| ¿Devuelve la comisión? | No lo dice | [no dice] | — |
| Ventana máxima | No la dice | [no dice] | — |
| Saldo negativo | Si un reintegro deja la cuenta en negativo, el usuario tiene 5 días hábiles para cubrirlo | [doc] | Términos (cuentas de pago) |

### 2.7 Acreditación, retiro y alta

| Pregunta | Respuesta | Marca | Fuente |
|---|---|---|---|
| Acreditación | «Inmediata»; en el ejemplo, segundos después de la transferencia | [doc] | `talo.com.ar/pricing.md`; Flujo completo |
| Retiro | Sin costo, manual o automático cada 12/24 h; **solo a cuentas de la misma titularidad**. El partner puede programar retiros `bi_daily`, `daily`, `weekly` o `monthly` | [doc] | Pricing; `talo.com.ar/partner`; `/partners/account` |
| Comisión | **0,8 % a 1 % + IVA** según volumen; sin abono, sin costo de alta, sin contracargos. A eso se suma, si se elige, la del partner | [doc] | `talo.com.ar/pricing.md` |
| Alta persona física (monotributista) | DNI, teléfono, email, domicilio fiscal y validación biométrica | [doc] | FAQ de la home |
| Alta sociedad | Documentos de la sociedad y de los beneficiarios finales; verificación de hasta 5 días hábiles | [doc] | FAQ de la home |
| Activación | «Puede demorar hasta 36 h»; estados `ACTIVE`, `PENDING`, `REJECTED` (KYC), `SUSPENDED`; aviso al partner con `account_activated` | [doc] | `/partners/account` |
| Una cuenta por razón social | Sí; se pueden tener las dos: comercio (cobrar lo propio) y partner, con credenciales separadas | [doc] | `talo.com.ar/partner` |

### 2.8 Sandbox

- Cuenta independiente en `sandbox.talo.com.ar` (puede usar el mismo mail) y API en `sandbox-api.talo.com.ar` [doc] (`/sandbox`).
- Simulador: `POST /cvu/{cvu}/faucet` con `amount` y **`cuit` del emisor simulado** (opcional) [doc] (Payments API; la página
  `/sandbox/simulator` no lo menciona). Sirve para simular un pago exacto, de menos, de más, doble y desde otro CUIT.
- **Split payments** (beta) queda descartado: «hoy Talo no divide cada pago entre varias cuentas» y la alternativa que
  proponen para marketplaces es cobrar todo en la cuenta de la plataforma, que es custodiar [doc] (`talo.com.ar/partner`).

## 3. Alternativas (plan B)

| Proveedor | API pública y sandbox | CVU | Aviso con CUIT del emisor | Cuentas de terceros sin custodia | Comisión | Para quién | Veredicto |
|---|---|---|---|---|---|---|---|
| **Talo** | Sí, docs abiertas, sandbox con simulador, SDK TS | Por cobro y por cliente | Sí (en el cobro); sin firma | **Sí** (partner) | 0,8-1 % + IVA | Comercios de cualquier tamaño | Elegido para S y P, con las condiciones de §5 |
| **LocalPayment** | Sí, docs abiertas; entorno *stage* con simulador de pago | Por cobro, **atado a un monto** y con vencimiento (ejemplo de 7 días) | Sí: el webhook de completado trae tipo y número de documento del pagador | **No documentado**: modelo de comercio único (sería custodia para P) | No publicada | Comercios y plataformas con volumen, foco cross-border [inf] | Plan B para **S**; un monto distinto **no** confirma el cobro y queda como ingreso suelto |
| **Cucuru** | La ayuda menciona «Documentación de APIs» y API keys, pero el documento está en un visor de HubSpot que **no pude leer** | «Alias flexibles para clientes, cajas o facturas» | No lo pude confirmar | No documentado | «Hasta 10 veces más barata que tarjetas y QR», sin tarifa | B2B: distribuidoras, estaciones de servicio; opera en México y Argentina | Pedir demo solo si Talo falla; no apto para P sin modelo de terceros |
| **bindX «CVU Collect»** (Banco Industrial) | No encontré docs públicas | Identifica transferencias por CVU (caso Mercantil Andina) | No confirmado | No documentado | No publicada | Empresas grandes, contratos de Banking as a Service | Descartado por escala |
| **Pomelo** | Docs públicas de tarjetas, cuentas digitales y KYC | No aparece CVU ni transferencias en la referencia | — | — | — | Fintechs que emiten tarjetas | No aplica |
| **Ualá Bis** | API Cobros Online v2 (link de pago, órdenes, reintegros, webhook) | La doc solo muestra tarjetas | No | No | — | Emprendedores | No aplica |
| **Mobbex** | Docs públicas; «Entidades» autorizan apps por CUIT | No encontré transferencia por CVU | No | Autoriza apps de terceros (acceso a credenciales) | — | Comercios | No aplica a transferencias |
| **Pagos360** | El portal de desarrolladores no cargó contenido sin JavaScript | No encontré CVU por cobro | No confirmado | No confirmado | — | Cobranzas de empresas | No pude evaluarlo |

Lectura: el único con las cuatro piezas a la vista (docs abiertas, sandbox, CVU con aviso y cuentas de terceros sin
custodia) es Talo. Para (S), donde la plata es de la plataforma y la custodia no importa, LocalPayment es un plan B
documentado. Para (P) no hay plan B de transferencia comparable hoy.

## 4. Mercado Pago y transferencias

| Pregunta | Respuesta | Fuente |
|---|---|---|
| ¿«Transferencia» como medio en Checkout Pro Argentina? | **No.** En la tabla de medios por país, Argentina tiene `bank_transfer` en «-». Las transferencias existen solo en otros países: Pix (Brasil), PSE (Colombia), CLABE (México), Yape (Perú). En Argentina están `account_money` (dinero en cuenta de MP), tarjetas, Rapipago, Pago Fácil y Cuotas sin Tarjeta | MP Developers, «Medios de pago disponibles» (AR) |
| ¿Aviso cuando entra una transferencia al CVU de la cuenta? | **No.** Los temas de webhook de Argentina son `orders`, `payment`, suscripciones, `mp-connect`, `wallet_connect`, fraude, reclamos, Card Updater, órdenes comerciales, contracargos y Point. Ninguno cubre transferencias entrantes | MP Developers, «Webhooks» (AR) |
| ¿Alguna consulta posible? | El reporte «Todas las transacciones» incluye «ingresos de dinero», pero es un archivo que se genera por pedido o por agenda, sin un CVU por cobro: imputar exigiría adivinar por monto y fecha. No sirve para imputación automática | MP Developers, reportes «Account money» |
| ¿Novedades 2026? | No encontré ninguna en las novedades de MP Developers para Argentina | MP Developers, novedades |

**Conclusión:** nada de Mercado Pago reemplaza a Talo. Lo único útil: el paciente ya puede pagar un link de MP con
**dinero en su cuenta de MP**, que para muchos equivale a «transferir».

## 5. Impacto en el diseño del §7.3

### 5.1 Supuestos

| Supuesto del §7.3 | Estado | Detalle |
|---|---|---|
| Talo da CVU/alias por cobro y alias fijo por cliente | ✅ Confirmado | §2.3 |
| Avisa cada transferencia con el CUIT del emisor | 🟡 A medias | En el cobro, sí (`senderCuit`). En el cliente fijo, el aviso trae solo ids y el esquema de la transacción no muestra el CUIT. Abierto para (S) |
| Reintegros por API, totales o parciales | 🟡 A medias | Existen, pero desde una plataforma integrada piden canal habilitado con doble factor y topes diarios; no está documentado que el `PAR-` alcance |
| Sandbox con simulador | ✅ Confirmado | Y admite el CUIT del emisor |
| Modelo partner con la plata en la cuenta del consultorio | ✅ Confirmado | Retiro solo a la misma titularidad |
| Comisión 0,8-1 % + IVA | ✅ Confirmado, con agregado | Más el impuesto a los créditos del 0,6 % que se ve en el ejemplo, y la comisión del partner si se elige |
| Webhooks sin firma | ✅ Confirmado | Sigue «pronto» |
| Las credenciales de partner de producción se piden a soporte | ✅ Confirmado, y más | Piden **homologación**: una demo de punta a punta en sandbox. Planificarla como hito |
| La cuenta de partner sirve también para (S) | ❌ **Se cae** | «La cuenta de partner no recibe pagos». (S) va con la cuenta de **comercio** de la plataforma, con otras credenciales |
| El cobro vence cuando decide la app | ❌ **Se cae** | El vencimiento es **de la cuenta** del consultorio (5 min a 14 días); por cobro solo se extiende |
| Un CVU sigue igual mientras exista el cliente | ❌ **Se cae** en parte | El CVU de un cliente fijo puede cambiar si se cambia el alias |
| «Lo de menos al vencer se reintegra solo» | 🟡 Abierto | Depende del canal de reintegro y de si el UNDERPAID acepta un segundo envío |
| «Tarde: se registra» | 🟡 Abierto | No se sabe qué pasa con una transferencia a un CVU vencido |
| Token del consultorio con renovación (como MP) | 🟡 Abierto | No hay refresh token documentado |

### 5.2 Cambios recomendados a las tablas

- **Credenciales en dos juegos de variables:** comercio de la plataforma para (S) (`client_id`, `client_secret`,
  `user_id`) y partner para (P) (`partner_id`, `client_secret`). `TRANSFER_MODE` puede ser uno solo, pero el adaptador
  `talo` tiene dos clientes.
- **`TransferAccount`** (por consultorio o profesional, como `MpAccount`): `provider`, `kind`, `practitionerId?`,
  `providerUserId` (el `user_id` de Talo, único por proveedor y modo), `accountStatus` que copia el de Talo (`PENDING`,
  `ACTIVE`, `REJECTED`, `SUSPENDED`) más los nuestros (`REAUTH_REQUIRED`, `DISCONNECTED`), `liveMode`, `webhookRef`
  opaco y único (va en el `webhook_url` de cada cobro, como `?acct=` en MP), `cancellationMinutes` y `tolerance` que
  **configuramos nosotros** al conectar, y `lastAccountCheckAt`. Sin columna de «puede reintegrar» hasta saber si Talo
  lo informa.
- **`TransferCredential`:** `tokenBox` sellado con `keyId` y `version`, como `MpCredential`, pero **sin**
  `refreshTokenBox` y con `accessExpiresAt` **nullable** (no se sabe si vence). Un 401 → `REAUTH_REQUIRED`, como
  `invalid_grant` en MP.
- **`OnlineCharge`:** `mpAccountId` nullable (ya previsto en M44) **más** `transferAccountId` nullable, con un CHECK de
  «al menos uno». El cobro puede ofrecer los dos medios si el consultorio tiene las dos cuentas.
- **Tabla nueva `OnlineChargeTransferIntent`** (no estaba en el §7.3): un registro por cada cobro creado en Talo, con
  `provider`, `providerPaymentId` (único por proveedor), `cvu`, `alias`, `amountCents`, `expiresAt` y el último estado
  leído. Un mismo `OnlineCharge` puede tener varios: el CVU se crea **cuando el paciente elige «Transferencia»**, no al
  generar el link (ver 5.3), y se regenera si venció.
- **`OnlineChargeTransfer`** (una fila por transferencia entrante): `UNIQUE(provider, externalTxId)`, `intentId`,
  `trxId` (COELSA), `grossCents`, `commissionCents`, `taxCents`, `senderCuit`, `senderName`, `senderAccount`,
  `receivedAt` (la fecha de Talo, no la del aviso) y `disposition` (`APPLIED`, `EXCESS`, `UNDERPAID`, `LATE`,
  `DUPLICATE`).
- **Tabla nueva `TransferRefund`:** `providerRefundId`, `intentId`, `transferId?`, `amountCents`, `status`
  (`PENDING`/`SUCCESS`/`FAILED`), `reason` y `attempts`. Talo admite un solo reintegro pendiente por cobro, así que los
  reintegros de un mismo cobro van en fila, y un `FAILED` se reintenta.
- **`SaasTransferAccount`:** el alias y el CVU del consultorio **versionados** (uno vivo por consultorio con índice único
  parcial; los anteriores quedan con `retiredAt`), porque el CVU puede cambiar. `providerCustomerId` = un uuid nuestro,
  nunca el CUIT, que es dato personal.
- **`SaasTransferReceipt`:** `UNIQUE(provider, externalTxId)`, `amountCents`, `senderCuit?`, `senderName?`,
  `receivedAt`, `cuitMatches` (null si no vino el CUIT) y `saasPaymentId`. Sin cambios en `SaasPayment`: entra como
  `MANUAL` + `TRANSFER` + `APPROVED`, como dice el plan.
- **Plata:** Talo trabaja en **pesos** (número o string). La conversión a centavos va por un helper con test (nunca
  `Number()*100`, AGENTS §4), y conviene que los cobros por transferencia sean **en pesos enteros** hasta probar que
  Talo acepta decimales.

### 5.3 Cambios recomendados a las reglas

| Caso | Regla del §7.3 | Ajuste |
|---|---|---|
| Vencimiento | La app decide | La cuenta del consultorio se configura al conectar con `automatic_cancellation` y un plazo corto (por ejemplo, **60 min**). El CVU se crea al elegir «Transferencia» y nunca vive más que el link. Si Talo permitiera acortar con el `PUT`, mejor; si no, ese plazo de cuenta es el techo |
| De menos | Nunca «pagado»; al vencer, reintegro | Igual. Antes de reintegrar, confirmar con un `GET` que no llegó un segundo envío. Si el reintegro no sale (canal sin habilitar, tope), queda **«Reintegro pendiente»** en Cobros con aviso al Titular, y no se reintenta a ciegas |
| De más o dos veces | Pagado al alcanzar el monto; el excedente se reintegra | Igual, como reintegro `PARTIAL`, **en fila** (uno por vez). La `tolerance` de la cuenta en **0**: la regla la aplica la app (hoy ±5 centavos en MP; con pesos enteros, cero) |
| Tarde | Se registra; la Secretaría imputa o reintegra | Igual, pero depende de qué haga Talo con un CVU vencido (prueba 6 del guion). Si la plata entra a la cuenta sin `payment_id`, solo la ve la conciliación por `/transactions/`: queda `LATE` sin cobro y se avisa |
| Desde un tercero | Señal visible; reintegro al origen | ✅ Confirmado: Talo solo reintegra al CBU/CVU de origen |
| Aviso perdido o falso | Secreto en la URL, GET siempre, cron | ✅ Confirmado y obligatorio. El cron hace: (a) antes de vencer un intento, `GET /payments/{id}`; (b) una vez por día y por cuenta, `GET /transactions/` del día anterior paginado, buscando `INBOUND` sin fila nuestra. No usar `GET /payments/` sin rango: no pagina |
| Token caído | — (nuevo) | Un 401 con el `PAR-` → cuenta `REAUTH_REQUIRED`, se deja de ofrecer transferencia y se avisa al Titular para reconectar; los intentos vivos se siguen conciliando cuando vuelva |
| Comisión del reintegro | — (nuevo) | La paga el consultorio (es su cuenta). En la UI: «Los reintegros pueden tener costo según Talo» hasta confirmarlo |
| (S) el CVU del consultorio cambió | — (nuevo) | Mostrar siempre el alias vivo y avisar por mail cuando cambia: una transferencia programada al alias viejo podría perderse |

La extracción del núcleo de `lib/mp-connect/consume.ts` sigue siendo correcta: el consumidor ya trabaja con un aviso que
no se confía (el cuerpo no se usa, solo el id, y se re-consulta con el token de la cuenta: pasos 1 a 3 de su cabecera).
Lo que **no** se puede reusar tal cual es `nextChargeStatus` (está pensado para `approved` / `pending` / `refunded`
de MP): Talo necesita su propio mapeo `SUCCESS` / `OVERPAID` / `UNDERPAID` / `EXPIRED`, más el cálculo de excedente
por transferencia. `imputeApprovedPaymentInTx` (`lib/saas-billing-internal.ts:574`) encaja sin cambios para (S).

### 5.4 ¿Transferencia en el turnero con cobro obligatorio (pasarela de 15 min)?

**Respuesta corta: técnicamente sí; en la primera versión, no.**

Lo que hoy hace la pasarela (D-CF4-11, `lib/booking-capacity.ts:72-84`, `paidWithinHold` en
`lib/online-charge-logic.ts:360`): 15 min para pagar, el cupo retenido 25 min, y «pagó a tiempo» = aprobado dentro de
15 min + 2 min de tolerancia; si no, `cancel-lapsed`, el cobro queda PAID y se avisa «Pago recibido fuera de término».

- **A favor:** Talo deja vencer un cobro desde 5 min (configuración de la cuenta); la acreditación es de segundos; la
  fecha de la transacción de Talo puede reemplazar a `date_approved` en `paidWithinHold`.
- **En contra:**
  1. El paciente tiene que salir de la página, abrir el banco, pegar el alias y transferir **el monto exacto**. Con
     tarjeta o MP se paga sin salir del flujo.
  2. El vencimiento es de la cuenta: 15 min para el turnero obliga a usar 15 min para todo, o a extender cada cobro de
     link con un `PUT` (sin probar).
  3. Un pago a los 14 minutos que acredita a los 16 termina en `cancel-lapsed` + **reintegro**, que puede no salir solo
     (canal y topes, §2.6) y tiene costo. Con MP el tardío es raro; con transferencia sería frecuente.
  4. No se conoce la demora real (de la orden del banco a la acreditación) en producción.
- **Condiciones para habilitarlo después:** medir con links y portal al menos un mes (percentil 95 de la demora entre
  la creación del CVU y la acreditación); reintegro automático probado en producción; y una decisión de Martin sobre si
  la pasarela de transferencia puede ser más larga que la de MP (por ejemplo 30 + 10), lo que cambia la regla de cupo
  de D-CF4-11 solo para ese medio.

## 6. Guion de prueba en sandbox

Preparación: dos cuentas sandbox (una «plataforma» con credenciales de partner y de comercio, y otra «consultorio de
prueba»), una URL pública de staging o un túnel para recibir avisos, y una planilla donde anotar cada respuesta cruda.
Los montos van en pesos enteros.

1. **Conexión partner.** Abrir `sandbox.talo.com.ar/authorize/{partner_id}?referred_user_id=prueba-1` con el
   «consultorio», aceptar, canjear el `code`. *Observar:* la pantalla de consentimiento (qué permisos lista), el
   `PAR-` (¿tiene forma de JWT con `exp`?), el `user_id`, y qué pasa si se canjea el `code` a los 6 minutos.
2. **Estado y configuración.** `GET /users/{id}/account` y `PATCH` con `alias_prefix`, `cancellation_period_minutes:
   15`, `automatic_cancellation: true`, `transfer_tolerance: 0`. *Observar:* si el `PATCH` funciona con la cuenta
   `PENDING` y qué devuelve el `GET` después.
3. **Pago exacto.** Crear un cobro de $10.000 con `external_id` y `webhook_url` con secreto; faucet de 10.000 con un
   `cuit`. *Observar:* tiempo hasta el aviso, cuerpo del aviso, `payment_status: SUCCESS`, dónde viene
   `senderCuit`/`senderTitular`/`trxId`, comisión e impuestos.
4. **De menos y después completar.** Cobro de $10.000; faucet de 6.000 y, un minuto después, de 4.000. *Observar:*
   ¿pasa a `UNDERPAID` y después a `SUCCESS`? ¿Un aviso por transferencia? ¿Cuántas filas en `transactions[]`?
5. **De más y doble.** Cobro de $10.000; faucet de 12.000. Otro cobro: faucet de 10.000 dos veces. *Observar:*
   `OVERPAID`, avisos, y si el segundo envío sobre un `SUCCESS` vuelve a avisar.
6. **Tardío.** Cobro con vencimiento de 15 min (o el mínimo de 5); esperar `EXPIRED`; faucet al CVU vencido.
   *Observar:* ¿lo rechaza el faucet? ¿Entra al cobro (`EXPIRED` → ?), a la cuenta sin cobro o se rebota? ¿Hay aviso al
   vencer?
7. **Desde otro CUIT.** Faucet con un `cuit` distinto del `client_data.cuit`. *Observar:* que el CUIT del emisor quede
   el del faucet y que nada lo bloquee.
8. **Reintegros.** Sobre el 5: `PARTIAL` del excedente; sobre el 4 (antes de completar): `FULL`. Pedir dos seguidos.
   *Observar:* si el `PAR-` alcanza o da 403; si pide habilitar un canal; `409 refund.already.pending`; si se devuelve
   la comisión; el movimiento `REFUND`/`OUTBOUND` en `/transactions/`.
9. **Extender y acortar.** `PUT /payments/{id}/expiration` con una fecha más lejana y después con una más cercana.
   *Observar:* si acepta acortar.
10. **Aviso duplicado.** Responder 500 a propósito al primer aviso del paso 3 (repetido). *Observar:* cuántos
    reintentos, cada cuánto y durante cuánto tiempo; que la app no duplique nada (la fila única por transacción).
11. **Aviso perdido.** Apagar el receptor, hacer un faucet, volver a prender. *Observar:* si Talo reintenta solo; que
    `GET /transactions/` del rango lo muestre con su `payment_id`; que el cron lo imputaría.
12. **Cliente fijo (S).** Con la cuenta de comercio de la plataforma: `POST /customers/`, faucet al CVU del cliente con
    `cuit`. *Observar:* el aviso con `transactionId` y `customerId`; si `GET /customers/{cid}/transactions/{tid}` trae
    CUIT y titular; qué pasa con `PATCH .../alias` con `create_new_cvu: false`.
13. **Token.** Repetir un `GET` con el `PAR-` al día siguiente y a la semana. Revocar la conexión desde el panel del
    «consultorio». *Observar:* si vence, qué error da y si llega algún aviso.
14. **Precio.** `PUT /payments/{id}/price` sobre un `UNDERPAID`. *Observar:* si pasa a `SUCCESS` y avisa (podría servir
    para aceptar un pago parcial en una versión futura).

## 7. Lo que tiene que hacer el dueño

### 7.1 Abrir el sandbox

1. Entrar a `sandbox.talo.com.ar` y crear la cuenta con un mail del equipo (el sandbox es independiente de producción).
2. En el panel, sección **Conexiones**, generar `client_id` y `client_secret` y anotar el `user_id`. Esto es la cuenta
   de **comercio** (para la suscripción, S).
3. Desde la documentación de partners (`docs.talo.com.ar/partners/authentication`, «crear credenciales de sandbox»),
   crear las credenciales de **partner** con la URL de retorno de staging (`/api/transfer/callback` o la que fije el
   diseño de TRF-P) y, si lo pide, la URL de aviso de activación.
4. Crear una **segunda** cuenta sandbox que haga de consultorio de prueba (otro mail).
5. Guardar las credenciales en el gestor de secretos y cargarlas solo en las variables de **staging** (nunca en `.env`
   de producción ni en el chat).
6. Escribir al equipo comercial con el mail de abajo **antes** de empezar TRF-P: la homologación tiene agenda.

### 7.2 Borrador de mail a Talo

> **Asunto:** Integración como partner: plataforma de gestión para consultorios de salud
>
> Hola, equipo de Talo:
>
> Soy [nombre], de [empresa]. Tenemos un software de gestión para consultorios de salud (turnos, pacientes, cobros) que
> ya usa Mercado Pago con OAuth por consultorio. Queremos sumar Talo de dos formas: como **comercio**, para cobrar
> nuestra suscripción con un alias fijo por cliente (Customers API), y como **partner**, para que cada consultorio
> cobre a sus pacientes en su propia cuenta Talo (Payments API). Leímos la documentación y el SDK; nos quedan estas
> preguntas:
>
> 1. **Token `PAR-`:** ¿vence? Si vence, ¿cómo se renueva sin volver a pedirle al consultorio que autorice? ¿Nos avisan
>    si el consultorio revoca la conexión o si su cuenta pasa a `SUSPENDED`?
> 2. **Alcance del token:** con el `PAR-`, ¿podemos crear reintegros, listar `/transactions/` y consultar saldos de la
>    cuenta del consultorio? Los términos (§25) piden habilitar el canal de devoluciones con doble factor: ¿cómo lo
>    hace el consultorio, y cómo sabemos si está habilitado?
> 3. **Vencimiento:** ¿se puede fijar el vencimiento de un cobro puntual (por ejemplo 15 o 60 minutos) en vez de la
>    configuración de la cuenta? ¿El `PUT /payments/{id}/expiration` permite acortarlo? ¿Se puede cancelar un cobro?
> 4. **CVU vencido:** ¿qué pasa con una transferencia que llega a un CVU vencido: se rechaza, se acredita en la cuenta o
>    se asocia al cobro?
> 5. **Pagos de menos:** ¿un cobro `UNDERPAID` acepta una segunda transferencia que lo complete?
> 6. **Webhooks:** ¿cuántos reintentos hacen, cada cuánto y durante cuánto tiempo? ¿Avisan cuando un cobro vence? ¿Hay
>    fecha para la firma HMAC (`X-Talo-Signature`)? ¿Publican las IPs de salida?
> 7. **Clientes fijos:** ¿la transacción de un cliente fijo trae el CUIT y el titular del emisor?
> 8. **Reintegros:** ¿cuánto tardan en producción? ¿Se devuelve la comisión? ¿Hay un plazo máximo para reintegrar?
>    ¿Cuáles son los topes diarios y por operación por defecto?
> 9. **Límites:** montos mínimos y máximos por cobro, cantidad de CVU y rate limits de la API.
> 10. **Comisiones:** ¿qué comisión tendrían los consultorios conectados desde nuestra plataforma, y la nuestra como
>     comercio? Si elegimos 0 % como partner, ¿hace falta facturarles algo?
> 11. **Homologación:** ¿qué tiene que mostrar la reunión y cuánto demora la entrega de credenciales de producción?
> 12. **Soporte:** ¿qué canal y qué tiempos de respuesta tienen para un partner, y cómo se escala un incidente con un
>     pago?
>
> Gracias. Quedo atento para coordinar una reunión.
>
> [nombre] · [empresa]

## 8. Marco regulatorio (orientativo, no es asesoramiento legal)

- **Operar en cuentas de terceros sin custodiar (modelo partner):** la plataforma solo da la orden técnica; la cuenta,
  la plata y la relación regulada son del consultorio con Talo (PSPCP inscripto). No encontré una categoría del BCRA
  que alcance a un software que solo inicia cobros en cuentas ajenas sin tocar fondos [inf]. Si se cobra comisión de
  partner, la plataforma le factura a Talo un servicio: es un ingreso más, no un manejo de fondos.
- **Si la plataforma custodiara** (cobrar todo en su cuenta y repartir): pasaría a manejar fondos de terceros. La
  Com. «A» 7769 (18-may-2023) sumó al registro de PSP a adquirentes, agregadores, **aceptadores de pagos con
  transferencia** y empresas de cobranza extrabancaria, con inscripción **antes de operar**; a eso se sumarían las
  obligaciones de prevención de lavado. Es justo lo que el diseño evita: queda descartado.
- **(S):** la plataforma cobra lo suyo en su propia cuenta de comercio: es un comercio común.
- **Cobro con Transferencia (Com. «A» 8406, 2-mar-2026):** es un débito iniciado por quien cobra, con consentimiento
  único y revocable del pagador. Rige **desde el 31-ago-2026 solo para cuotas de préstamos** fijas de entidades
  financieras y proveedores no financieros de crédito; para otros cobros recurrentes «el BCRA comunicará oportunamente
  la fecha». Solo lo ofrece un «aceptador de CCT». **Cuando se amplíe**, podría reemplazar al débito automático de MP
  para la suscripción (S): conviene seguirlo.
- **Transferencias 3.0:** las transferencias son inmediatas 24/7 (alrededor de 15 segundos según el glosario del
  BCRA); los pagos con transferencia por QR son interoperables. La Com. «A» 8399 (12-feb-2026) reordenó la normativa
  de transferencias inmediatas (pago con transferencia, extracción y transferencias *pull*). A agosto de 2026 había
  233 PSPCP inscriptos.

## 9. Fuentes consultadas

**Talo**
- [Talo docs (inicio)](https://docs.talo.com.ar/)
- [Introducción para integradores](https://docs.talo.com.ar/partners/introduction)
- [Autenticación (partners)](https://docs.talo.com.ar/partners/authentication)
- [Activación y configuración de cuentas](https://docs.talo.com.ar/partners/account)
- [Transferencias bancarias: visión general](https://docs.talo.com.ar/transfers)
- [Payments API](https://docs.talo.com.ar/transfers/payments-api) y su [fuente en GitHub](https://github.com/talo-pay/docs/blob/HEAD/content/transfers/payments-api.mdx)
- [Customers API](https://docs.talo.com.ar/transfers/customers-api)
- [Flujo completo: pago, webhook y reembolso](https://docs.talo.com.ar/transfers/flujo-completo)
- [Transactions API](https://docs.talo.com.ar/transfers/transactions-api)
- [Reportería y conciliación](https://docs.talo.com.ar/transfers/reporting)
- [Webhooks & Notificaciones](https://docs.talo.com.ar/transfers/webhooks)
- [Crear reembolso para un pago](https://docs.talo.com.ar/transfers/refunds)
- [SDK TypeScript](https://docs.talo.com.ar/transfers/sdk)
- [Cómo retirar dinero de tu cuenta de Talo](https://docs.talo.com.ar/withdrawals/introduction) (describe solo retiros cripto: desactualizada)
- [Modo Sandbox](https://docs.talo.com.ar/sandbox) y [Simulador de transacciones](https://docs.talo.com.ar/sandbox/simulator)
- [Guía para recibir webhooks (ecommerce)](https://docs.talo.com.ar/ecommerce/API/webhook)
- [Autenticación con la API (ecommerce)](https://docs.talo.com.ar/ecommerce/API/API_Reference/authentication) y [Errores](https://docs.talo.com.ar/ecommerce/API/API_Reference/errors)
- [Estado del servicio](https://docs.talo.com.ar/status-page) y [Historial de cambios](https://docs.talo.com.ar/changelog)
- [SDK `talo-pay` en GitHub](https://github.com/talo-pay/talo-sdk) (`src/schemas.ts`, `src/webhooks.ts`, `src/core/auth.ts`, `docs/partners.md`, `docs/refunds.md`, `docs/webhooks.md`)
- [Guía para partners (FAQ)](https://talo.com.ar/partner) · [Precios](https://talo.com.ar/pricing.md) · [Resumen de la home](https://talo.com.ar/index.md) · [llms.txt](https://talo.com.ar/llms.txt)
- [Términos y Condiciones de Talo Pay S.A.S.](https://talopay.com/ar/terms-of-service) (actualizados el 16-nov-2026)
- [Talo Pay en Shopify App Store](https://apps.shopify.com/talo-pay) · [e.tres integra Talo](https://en.e3stores.com/blog/e-tres-integra-talo-pagos-por-transferencia-automatizados-en-el-ecosistema)

**Alternativas**
- [LocalPayment: Virtual Account with Payment Intent (Argentina)](https://docs.localpayment.com/docs/virtual-account-payment-intent-argentina)
- [Cucuru](https://www.cucuru.com) y su [centro de ayuda](https://www.cucuru.com/centro-de-ayuda)
- [bindX y Mercantil Andina (CVU Collect)](https://mercado.com.ar/ruta-digital/mercantil-andina-automatiza-conciliacion-de-pagos-y-acorta-plazos-con-tecnologia-de-bindx)
- [Pomelo Developers](https://developers.pomelo.la/) · [Ualá Bis Developers](https://developers.ualabis.com.ar) · [Mobbex Dev](https://mobbex.dev) · [Pagos360 Developers](https://developers.pagos360.com)

**Mercado Pago**
- [Medios de pago disponibles (Argentina)](https://www.mercadopago.com.ar/developers/es/docs/sales-processing/payment-methods)
- [Checkout Pro: medios de pago](https://www.mercadopago.com.ar/developers/es/docs/checkout-pro/payment-methods)
- [Webhooks (Argentina)](https://www.mercadopago.com.ar/developers/es/docs/your-integrations/notifications/webhooks)
- [Reportes: Todas las transacciones](https://mercadopago.com.ar/developers/en/docs/reports/account-money/introduction)

**BCRA y regulación**
- [Com. «A» 8406](https://www.bcra.gob.ar/Pdfs/comytexord/A8406.pdf) · [Marval: «El Banco Central aprueba el cobro con transferencia»](https://www.marval.com/Publicacion/el-banco-central-aprueba-el-cobro-con-transferencia-17544?lang=es) · [Allende & Brea: BCRA crea el Cobro con Transferencia](https://allende.com/fintech/bcra-crea-el-cobro-con-transferencia-para-el-pago-en-cuotas-de-prestamos-03-13-2026/) · [Blog del Contador: entra en vigencia](https://siap.blogdelcontador.com.ar/novedades/prestamos-desde-hoy-rige-el-nuevo-cobro-de-cuotas-con-transferencias-inmediatas/)
- [Marval: se amplía el universo de PSP regulados (Com. «A» 7769)](https://www.marval.com/publicacion/se-amplia-el-universo-de-proveedores-de-servicios-de-pagos-regulados-y-se-establecen-nuevas-medidas-de-interoperabilidad-para-pagos-con-qr-15503&lang=es)
- [Com. «A» 8399](https://www.bcra.gob.ar/Pdfs/comytexord/A8399.pdf) · [Transferencias 3.0](https://www.bcra.gob.ar/transferencias-3-0/) · [Informe de pagos minoristas, agosto de 2026](https://www.bcra.gob.ar/publicaciones/informe-de-pagos-minoristas-agosto-de-2026/) · [Glosario de pagos minoristas](https://www.bcra.gob.ar/archivos/pdfs/PublicacionesEstadisticas/Glosario-Pagos-Minoristas.pdf)

**Repo (solo lectura)**
- `lib/mp-connect/consume.ts` (cabecera, pasos 1-5; `AMOUNT_TOLERANCE_CENTS = 5`, línea 156)
- `lib/online-charge-logic.ts` (`nextChargeStatus` :187, `bookingEffectFor` :292, `paidWithinHold` :360)
- `lib/saas-billing-internal.ts` (`imputeApprovedPaymentInTx` :574, `refundPaymentTreeInTx` :612, `recordPaymentInTx` :658)
- `lib/booking-capacity.ts:72-84` y `.docs/ARCHITECTURE.md` «Pasarela de pago de 15 min» (D-CF4-11)
- `prisma/schema.prisma`: `OnlineCharge`, `MpAccount`, `MpCredential`, `SaasPayment`, `SaasPaymentMethod`
- `lib/payment-links-types.ts:23` (links de 1 a 30 días)
