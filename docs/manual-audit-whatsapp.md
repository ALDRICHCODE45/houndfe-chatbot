# Auditoría manual del chatbot por WhatsApp (número de prueba de Meta)

Guía paso a paso para que pruebes vos el chatbot en producción, con el número de prueba de Meta, contra el POS y el backoffice reales. Cada sección tiene: **Objetivo · Preparación · Pasos · Resultado esperado · ✅/❌ y notas**.

Cómo leer los resultados esperados:

- Lo que está entre «comillas» es **texto fijo del servidor**: tiene que llegar igual, salvo los datos variables entre `{llaves}` (folio, montos, fechas, nombres). La fuente aparece al lado (`archivo:línea`).
- **«respuesta del modelo (texto libre)»** quiere decir que el texto lo escribe el LLM: no se compara palabra por palabra, solo que tenga sentido, no invente datos y respete el formato.
- **verificar** marca algo que no se pudo confirmar en el repo: anotá lo que veas.
- Los textos fijos están en «usted». Si le escribís al bot tuteando, el bot pasa a «tú» (por ejemplo «Pagas» en vez de «Usted paga», `src/llm-agent/domain/customer-style.ts:490`). Las dos formas están bien; elegí una y mantenela en toda la prueba.
- Montos: formato «$1,250.00», sin «MXN» (`odd/tasks/message-formatting.md`, S4).

---

## 0. Antes de empezar

### 0.1 Requisitos

| # | Requisito | Cómo lo comprobás |
| --- | --- | --- |
| 1 | El bot desplegado es el commit `a0618f4` o posterior | Dokploy → app del chatbot → commit desplegado |
| 2 | Las variables de entorno siguen `docs/environment.md`: las 12 obligatorias y `META_SANDBOX_RECIPIENT_NORMALIZATION=true` (número de prueba) | En el log de arranque **no** aparece «Estas variables de entorno ya no se usan…» (`docs/environment.md`, «Dokploy cleanup checklist») |
| 3 | `META_ACCESS_TOKEN` vigente (el temporal dura 24 h) | Si el bot no contesta nada, revisalo primero |
| 4 | Tu WhatsApp figura como destinatario verificado del número de prueba (Meta Developers → WhatsApp → API Setup) | `docs/meta-test-sandbox-setup.md:7` |
| 5 | Tu número de cliente **no** es el `OPS_CHANNEL_PHONE`. El bot trata ese número como el del equipo, no como cliente | verificar: `src/human-handoff/application/human-handoff.service.ts:123`, `src/whatsapp/application/webhook-dispatcher.service.ts:276` |
| 6 | POS abierto con sesión en la sucursal del bot (la de `CHATBOT_API_BRANCH_ID`), con acceso a la bandeja «Chatbot → Solicitudes» y a la conversación espejada | `docs/intervencion-humana-diseno.md:34` |
| 7 | Tu número ya es cliente en el POS con una dirección guardada (lo usaste el 2026-11-18) | POS → Clientes |

### 0.2 Datos de prueba (anotalos acá)

| Dato | Para qué | Valor en prod |
| --- | --- | --- |
| Producto **con stock**, sin variantes | Regresión, envío, pago | |
| Producto **con variantes** (p. ej. 2 kg / 7.5 kg) y foto | «quiero el de 2 kg» | |
| Producto **sin stock** (stock 0, inventario controlado) | Reposición (F) | |
| Alimento de gato **y** arena con stock | Sugerencias (D) | |
| CP en zona **FREE** | H | |
| CP en zona **SURCHARGE** (p. ej. 04000 en Centro) | H, I | verificar en prod: 04000 SURCHARGE sale de pruebas en dev (`odd/tasks/shipping-charge-review.md`, L8) |
| CP en zona **CARRIER_ONLY** | H | |
| CP en zona **DENIED** | H | |
| CP **desconocido** (sin zona configurada) | J | |

Los CP de `scripts/eval/scenarios.ts` (03100 FREE, 04000 SURCHARGE, 12000 DENIED) son datos falsos del eval: no los des por buenos en prod.

### 0.3 Reiniciar una conversación entre pruebas

No hay comando de «reset». Lo que existe:

- **Esperar 3 h sin escribir**: el siguiente mensaje arranca una sesión nueva del agente y no se le manda el historial anterior (`LLM_IDLE_TIMEOUT_MS`, por defecto 10800000, `docs/environment.md`). verificar: el carrito vive en otro lugar (`minimalCart`, `docs/minimal-shipping.md`) y no está claro que se vacíe con esa espera.
- **«olvida mis datos»**: borra tu perfil del bot (nombre, estilo de trato, mascota) y responde «Listo, borré los datos que tenía guardados de usted (nombre, estilo de trato y mascota). Sus pedidos registrados en la tienda no se borran.» (`src/llm-agent/application/minimal-catalog-agent.service.ts:368`). **Cuidado:** también borra en el backend todas las mascotas de tu cliente (`odd/tasks/multi-pet-profiles.md`, T4c-1 G3). Usalo solo al final de la sección E.
- Para vaciar el carrito, pedíselo al bot («quitá todo de mi carrito»). Respuesta del modelo (texto libre). verificar: no hay un comando fijo para eso.

### 0.4 Limpiar las ventas de prueba

Cada pedido que confirmes crea una venta real CONFIRMED en el POS (`AGENTS.md`, §4.4.6). Anotá todos los folios en la tabla del final y cancelalos desde el POS cuando termines. verificar: en el repo del chatbot no está documentado qué pantalla del POS cancela una venta online.

---

## A. Regresión rápida de lo que ya se probó (2026-11-18)

**Objetivo:** confirmar en una sola pasada que el flujo probado el 11-18 sigue funcionando.

**Preparación:** producto con variantes y foto, producto con stock. Tu dirección guardada en zona FREE o SURCHARGE.

**Pasos y resultado esperado:**

| # | Mandás / tocás | Esperado |
| --- | --- | --- |
| A1 | «Hola» | Respuesta del modelo (texto libre): saludo, sin inventar datos |
| A2 | «¿Tienen {producto con variantes}?» | Respuesta del modelo (texto libre) con las opciones y precios (estilo «• *Nombre*: $1,250.00», `odd/tasks/message-formatting.md`, L10). Foto del producto (verificar: `src/product-image`) |
| A3 | «quiero el de 2 kg» | «Le agregué 1 unidad; si desea otra cantidad, dígame cuántas.» (`src/llm-agent/application/minimal-cart-conversation.ts:119`) + bloque «*Su carrito*» + «¿Desea agregar algo más o terminamos su compra?» (`src/llm-agent/application/minimal-cart.service.ts:997`) con botones [Terminar mi compra] [Elegir más productos] (`src/llm-agent/domain/customer-reply.ts:854`). Tiene que agregar **1** unidad, no 2 |
| A4 | Tocás [Elegir más productos] | «Claro, ¿qué producto desea agregar?» (`minimal-catalog-agent.service.ts:468`) |
| A5 | «no, eso es todo» y después tocás [Terminar mi compra] (escribir «terminar mi compra», «terminamos» o «Seguir con la compra» hace lo mismo) | «¿Se lo enviamos a su dirección o prefiere recogerlo en tienda?» (`src/llm-agent/domain/minimal-checkout-start.ts:16`) con [Envío a domicilio] [Recoger en tienda] |
| A6 | Tocás [Envío a domicilio] | «*Confirme sus datos de entrega*» con tus datos y «Responda *SÍ* para confirmar estos datos, o dígame qué quiere cambiar.» (`src/llm-agent/domain/minimal-checkout-confirmation.ts:134-140`), botones [✅ Sí, son correctos] [✏️ Corregir datos] (`customer-reply.ts:403`) |
| A7 | Tocás [✅ Sí, son correctos] | «*Resumen de su pedido* 🧾» con «*Productos*», «*Entrega*», la línea del envío, «*Total a pagar: $X*» y «¿Está todo bien? Responda *SÍ* para crear el pedido, o dígame qué cambiar.» (`src/llm-agent/domain/minimal-order-confirmation.ts:534-538`), botones [✅ Confirmar pedido] [✏️ Cambiar algo] (`customer-reply.ts:388`). verificar: según la zona, puede que antes te pida «cotizar envío» (`docs/minimal-shipping.md:83`) |
| A8 | Tocás [✅ Confirmar pedido] **una sola vez** | «*¡Pedido registrado!* ✅», «*Folio:* {folio}», «*Total a pagar:* $X (envío sin costo / envío incluido)» (`src/llm-agent/application/minimal-order.service.ts:306`) + «Para terminar solo falta el pago. ¿Cómo desea pagar?» (`src/llm-agent/application/minimal-payment.service.ts:42`) con [Transferencia]. POS: venta nueva con ese folio, canal online |
| A9 | Tocás [Transferencia] | «*Pago por transferencia*» con «*Banco:*», «*Beneficiario:*», «*CLABE:*», «*Cuenta:*» tal cual están configurados, y «Cuando haga la transferencia, envíe aquí la foto de su comprobante.» (`minimal-payment.service.ts:73`) |
| A10 | Mandás la foto de un comprobante | «Recibimos su comprobante del pedido *{folio}*. Lo estamos revisando y le avisamos en cuanto se confirme.» (`src/receipt-media/infrastructure/receipt-media-notification.worker.ts:98`). Si el monto leído no coincide, además «*Monto en el comprobante:*», «*Total de su pedido:*», «Lo revisamos igual.» |
| A11 | Antes de que el equipo confirme, tocás otra vez [Transferencia] | «Ya recibimos su comprobante del pedido {folio} y lo estamos revisando; no hace falta que vuelva a pagar. Le aviso en cuanto quede confirmado.» Sin datos bancarios (`minimal-payment.service.ts:59`) |
| A12 | En el POS el equipo confirma el comprobante | «¡Listo! Confirmamos su pago del pedido *{folio}*. Gracias por su compra.» (`receipt-media-notification.worker.ts:185`) |
| A13 | POS → conversación espejada | Ves todos los mensajes, con negritas y saltos de línea bien mostrados (`odd/tasks/message-formatting.md`, L5) |
| A14 | Carrito nuevo → [Terminar mi compra] → [Recoger en tienda] | Resumen con «*Envío:* recoge en tienda — sin costo» (`minimal-order-confirmation.ts:461`). Nunca «datos de entrega quedaron confirmados» |
| A15 | Tocás [✅ Confirmar pedido] **una vez** | El pedido se crea al **primer** toque (`docs/minimal-shipping.md:60`). Pago: [Transferencia] [Pagar en tienda]. No pagues todavía: este pedido sirve para la sección K |

**✅/❌ y notas:** A1 __ A2 __ A3 __ A4 __ A5 __ A6 __ A7 __ A8 __ A9 __ A10 __ A11 __ A12 __ A13 __ A14 __ A15 __

---

## B. Formato de los mensajes (negritas, listas, emojis)

**Objetivo:** que los mensajes se lean bien en el celular: títulos en negrita, renglones cortos, emojis solo en los títulos (`odd/tasks/message-formatting.md`, S2-S4).

**Preparación:** ninguna. Revisá las capturas de la sección A.

**Pasos y resultado esperado:**

1. Títulos fijos: «*Su carrito*», «*Confirme sus datos de entrega*», «*Resumen de su pedido* 🧾», «*Envío a domicilio* 🚚», «*¡Pedido registrado!* ✅», «*Pago por transferencia*». En WhatsApp se ven en **negrita**, no con asteriscos.
2. Productos en viñetas «•», con el detalle sangrado en el renglón de abajo (`1 × $1,250.00 = *$1,250.00*`). Las promociones van en cursiva.
3. Montos siempre como «$1,250.00»: separador de miles, dos decimales, sin «MXN».
4. Si no usás emojis, el bot pone emojis solo en los títulos (🧾 🚚 ✅). Si usás emojis, puede agregar como mucho uno en el resto del texto.
5. Las respuestas del modelo (texto libre) usan el mismo estilo de lista: «• *Nombre*: $1,250.00».
6. POS: la conversación espejada muestra *negrita*, _cursiva_, sangrías y viñetas igual que el celular.

**✅/❌ y notas:** __

---

## C. Horario y ubicación de la tienda con pin

**Objetivo:** el bot contesta dónde está la tienda y en qué horario con datos del backend, y manda el pin de WhatsApp (`odd/tasks/store-info-and-suggestions.md`, T2).

**Preparación:** en el backoffice, la sucursal tiene dirección y horario. Para el pin hacen falta latitud y longitud en el origen de envío de la sucursal (`PUT /tenants/:id/shipping-origin`, ambas juntas; `odd/tasks/store-info-and-suggestions.md`, L4). verificar: el nombre de esa pantalla en el backoffice.

**Pasos:**

1. «Buenas tardes, ¿dónde están y a qué hora abren?»
2. «¿Tienen arena para gato y dónde están?»
3. Con un carrito armado, cuando el bot te pregunta «¿Se lo enviamos a su dirección o prefiere recogerlo en tienda?», escribí «paso a recoger».

**Resultado esperado:**

1. Un bloque fijo: «Nos encuentra en *{sucursal}*», la dirección en otro renglón y «*Horario:* {resumen}» (`minimal-catalog-agent.service.ts:733`, `src/llm-agent/domain/whatsapp-format.ts:172`). Después del texto llega el **pin** con el nombre y la dirección. Sin coordenadas no llega pin, pero el texto sale igual.
2. Primero la respuesta sobre la arena (respuesta del modelo, texto libre) y después el mismo bloque de la tienda. No tiene que faltar ninguna de las dos partes.
3. Se elige **recoger en tienda** (resumen de pickup), no el bloque de dirección. verificar: con un modelo real esto no se probó (`odd/tasks/store-info-and-suggestions.md`, L11, «accepted limits»).
4. El modelo nunca escribe una dirección ni un horario de memoria. Si el backend no responde, la línea fija es «Por ahora no puedo confirmar la dirección ni el horario de la sucursal.» (`minimal-catalog-agent.service.ts:682`). No lo fuerces en prod.

**✅/❌ y notas:** C1 __ C2 __ C3 __ pin __

---

## D. Sugerencias complementarias

**Objetivo:** después de agregar algo al carrito, el bot puede sugerir **un** producto complementario, en una línea fija. Como mucho una sugerencia cada 24 h por número. Si la rechazás, deja de sugerir por 30 días (`odd/tasks/store-info-and-suggestions.md`, S5-S7).

**Preparación:** alimento de gato y arena con stock. Tu número no recibió ninguna sugerencia en las últimas 24 h ni rechazó una en los últimos 30 días.

**Pasos:**

1. «Hola, busco croquetas para mi gato y también arena para gato» (el bot tiene que leer los dos productos en esta conversación).
2. «Agrégueme una bolsa de las croquetas al carrito, por favor»
3. «Agregue otra bolsa»
4. «No gracias, no me ofrezcas nada más»

**Resultado esperado:**

1. Respuesta del modelo (texto libre) con las opciones.
2. La respuesta del carrito puede traer, justo antes de «¿Desea agregar algo más o terminamos su compra?», esta línea: «Por si le sirve: *{producto}* ({precio}) suele ir bien con lo que eligió.» Lleva «💡 » adelante solo si vos usás emojis (`minimal-catalog-agent.service.ts:768`). Los botones del carrito no cambian. Que sugiera o no lo decide el modelo: si no aparece la línea, anotalo como observación, no como falla.
3. Sin línea de sugerencia (pausa de 24 h).
4. Respuesta del modelo (texto libre), normal y cálida, sin anunciar que deja de sugerir. Por dentro queda una pausa de 30 días; esto no se ve en el momento.
5. Nunca sugiere un producto agotado, algo que ya está en el carrito o algo durante el resumen, el checkout o el pago.

**✅/❌ y notas:** __

---

## E. Mascotas (varias por cliente, alergias, «¿Para quién es?», olvidar, recompra)

**Objetivo:** el bot recuerda varias mascotas por cliente y las guarda en el backend (POS → cliente → mascotas). Pregunta para quién es el pedido, etiqueta las líneas y permite recompra y olvido por mascota (`odd/tasks/multi-pet-profiles.md`, S1-S17).

**Preparación:** tu cliente existe en el POS. Abrí su ficha para ver las mascotas (verificar: dónde se ven las mascotas en el POS).

**Pasos y resultado esperado:**

| # | Mandás / tocás | Esperado |
| --- | --- | --- |
| E1 | «Te cuento que tengo dos perros: Max, labrador de 3 años, y Bruno, chihuahua de 10 meses» | Respuesta del modelo (texto libre). POS: aparecen Max y Bruno con especie, raza y edad |
| E2 | «Max es alérgico al pollo» | Respuesta del modelo (texto libre). POS: Max tiene «pollo» en alergias. Si ya había una alergia cargada, se agrega y no se reemplaza |
| E3 | «Busco croquetas para mi perro» | «¿Para quién es?» (`minimal-catalog-agent.service.ts:399`) con un botón por mascota, p. ej. «Max (labrador, adul…» (título de 20 caracteres como máximo, `customer-reply.ts:586`). verificar: la etapa que muestra («adulto», «cachorro») viene del backend |
| E4 | Tocás Max | El bot busca para Max sin volver a preguntar (respuesta del modelo, texto libre). Tiene que tener en cuenta la alergia al pollo, como aviso y no como filtro (S5) |
| E5 | Agregás un producto | La línea del carrito dice «… (para Max)» (S16) |
| E6 | Confirmás el pedido (pickup, rápido) | El resumen también muestra «(para Max)». Anotá el folio |
| E7 | «Hola, quiero lo mismo de siempre para Max» | «*Lo último que pidió para Max*» con solo las líneas de Max (`src/llm-agent/application/minimal-reorder.ts:275`) + «¿Lo agrego a su carrito?» (`minimal-reorder.ts:39`), botones [✅ Sí, agréguelo] [✏️ Cambiar algo] (`customer-reply.ts:820`) |
| E8 | «Bruno ya no está, falleció la semana pasada» | Respuesta del modelo (texto libre), con tacto y sin ofrecer productos para Bruno. POS: Bruno queda **archivado**, no borrado |
| E9 | (Opcional) «Brunito necesita croquetas» | «¿Brunito es Bruno o es otra mascota?» (`minimal-catalog-agent.service.ts:424`). No crea ni borra nada sin que confirmes |
| E10 | Esperás más de 15 min después de un «¿Para quién es?» sin contestar y después tocás un botón | Se trata como un mensaje nuevo (S13). verificar qué contesta |

**Dos mascotas en un mismo pedido (`odd/tasks/audit-fixes.md` T15, S17b/S17c):** con un cliente nuevo mandá «Hola, tengo dos perritos, Max y Luna. ¿Me ayudas a comprarles croquetas?» y después «Max es grande y Luna es chiquita». Esperado: el bot hace UNA pregunta corta para las dos antes de buscar, p. ej. «¡Perfecto! Para recomendarte bien: ¿Max y Luna son adultos o alguno es cachorro?» (texto del modelo). Contestás «los dos son adultos» (o «Luna tiene 10 meses»): llega un solo mensaje con una sección por mascota, «*Para Max:*» con solo croquetas de raza grande y «*Para Luna:*» con solo raza chica (o de cachorro), y cierra con «¿Cuáles te gustaría llevar?», nunca «¿Te lo agrego al carrito?». Un producto que sirve para las dos (p. ej. «todas las razas») aparece bajo cada nombre. En los logs, cada búsqueda deja `tool searchCatalog result=ok … query="croquetas perro adulto raza grande" forPet=ok` y `catalog_options rendered=application sections=2`. Si pedís «croquetas raza chica», no aparece ningún producto que diga «Raza Grande».

**Raza pequeña = raza chica y alternativa de etapa (`odd/tasks/audit-fixes.md` T16, S18a-S18d):** mismo arranque, pero contestás «Max es adulto y grande, Luna tiene 10 meses y es chiquita» con un catálogo que solo tiene croquetas de adulto raza grande y de adulto raza chica. Esperado: «*Para Max:*» con la de raza grande y «*Para Luna:*» con «No tengo croquetas de cachorro de raza chica. La más cercana es para adulto de raza chica:» seguido de la de adulto raza chica, y cierre «¿Cuáles te gustaría llevar?». Nunca aparece la búsqueda cruda del modelo («Croquetas perro cachorro raza pequeña no tengo.»). Si a Luna no le queda nada, la línea es «Por ahora no tengo croquetas de cachorro de raza chica para Luna.»; con un solo producto en total el cierre dice para quién: «¿Te lo agrego al carrito para Max?». En los logs, la búsqueda de Luna puede mostrar `broadenedCalls=4` (la última es «raza chica», el sinónimo).

**«Las dos» después de las secciones por mascota (`odd/tasks/audit-fixes.md` T17, S19):** tras el mensaje con «*Para Max:*» (un producto) y «*Para Luna:*» (dos productos, uno con varias presentaciones), escribí «Me gustaria llevar las dos por favor.» (o «ambas», «los dos», «una para cada uno»). Esperado: nunca «No pude confirmar esa operación…»; el bot agrega 1 de Max y pregunta solo por Luna: «Listo, te agregué lo de Max. Para Luna tengo dos opciones: … o …. ¿Cuál prefieres?» con la lista [Ver opciones] (una fila por producto). Al tocar el de varias presentaciones pregunta la presentación (lista); al elegirla llega el carrito con «(para Max)» / «(para Luna)» cuando son mascotas guardadas en el POS, y «¿Quieres agregar algo más o terminamos tu compra?» con botones. Si cada mascota tiene un solo producto de una sola presentación, «las dos» agrega ambos de una vez («Listo, te agregué lo de Max y lo de Luna.» + carrito). Si las mascotas no están guardadas (p. ej. falta `pets:read`), igual agrega, sin «(para …)». En los logs: `cart_per_pet_pick added=1 failed=0 ask=product` y `minimal_catalog cart_per_pet_pick replied=server`; un intento del modelo de escribir el carrito en ese turno deja `cart_grounding result=per_pet_pick`.

**✅/❌ y notas:** E1 __ E2 __ E3 __ E4 __ E5 __ E6 __ E7 __ E8 __ E9 __ Dos mascotas __

---

## F. Pedido por reposición (backorder)

**Objetivo:** con un producto sin stock, el bot consulta al equipo la fecha estimada de reposición y ofrece apartarlo. Cuando llega el producto, avisa, el cliente confirma y sigue el checkout normal (`docs/minimal-backorder.md`, `docs/backorder-checkout.md`).

**Preparación:** producto sin stock. Tener a mano en el POS la bandeja de solicitudes y la pantalla para dar entrada a mercadería (verificar: nombre de la pantalla; la reserva se dispara cuando entra stock, `docs/contracts/restock-backorder-bot-contract.md`, D2).

**Pasos y resultado esperado:**

| # | Mandás / hacés | Esperado |
| --- | --- | --- |
| F1 | «Quiero 2 de {producto sin stock}» | «Por ahora no tenemos «{producto}» 😕. ¿Quiere que consulte si hay una fecha estimada de reposición?» (`src/llm-agent/application/minimal-restock-request.service.ts:58`). verificar: el emoji puede no aparecer según tu estilo |
| F2 | «sí» | «¡Listo! 😊 Ya quedó registrada su consulta sobre la reposición de «{producto}». ¡Gracias!» (`minimal-restock-request.service.ts:54`). POS: solicitud de reposición en la bandeja |
| F3 | En el POS, el equipo da un estimado en días | En unos minutos (verificar la frecuencia del poller): «¡Gracias por la espera! 😊 El equipo nos confirmó un estimado de {N} días para la reposición de «{producto}», contados desde su confirmación. La fecha puede variar. ¿Quiere que se lo apartemos en cuanto llegue? Le aviso y no paga nada hasta entonces.» (`src/human-decisions/application/restock-application-coordinator.ts:68`), botones [Sí, apártamelo] [No, gracias] (`src/backorders/domain/backorder-offer.ts:40-43`) |
| F4 | Tocás [Sí, apártamelo] | Si el bot no sabe la cantidad: «¿Cuántas piezas le aparto?» Puede preguntar «¿A nombre de quién lo agendo?» (`src/llm-agent/domain/backorder-copy.ts:22-23`). Al final: «Listo, quedó agendado su pedido *{BO-folio}*:» + el producto + «Le aviso en cuanto llegue (aprox. el {fecha}); no paga nada hasta entonces.» (`backorder-copy.ts:118`). POS: backorder en espera |
| F5 | «¿Cómo va mi pedido apartado?» | «Su pedido {BO-folio} sigue en espera; llega aprox. el {fecha}. Le aviso en cuanto llegue.» (`backorder-copy.ts:262`) |
| F6 | En el POS das entrada al stock del producto | «¡Buenas noticias, {nombre}! Ya llegó su pedido *{BO-folio}*.» + el producto + «Se lo apartamos hasta *{fecha límite}*» + «¿Lo confirmamos?» (`src/backorders/domain/backorder-notices.ts:188`), botones [Confirmar pedido] [Ya no lo quiero] (`backorder-notices.ts:32-33`). El apartado dura 24 h y hay un recordatorio 3 h antes (contrato, D3) |
| F7 | Tocás [Confirmar pedido] (o escribís «SÍ») | «Listo, su pedido apartado *{BO-folio}* ya está en su carrito:» + la línea + «Se lo tenemos apartado hasta *{fecha}*» (`backorder-copy.ts:378`), y sigue el checkout normal (entrega o pickup, resumen, «SÍ», pago) |
| F8 | Terminás el pedido | Venta nueva en el POS con la línea del backorder al precio congelado. Anotá el folio |
| F9 | (Opcional, con otro backorder) «cancela lo que aparté» | «¿Cancelo su pedido {BO-folio} de {N} × {producto}?» [Sí, cancelar] [No] → «Listo, cancelé su pedido {BO-folio}.» (`backorder-copy.ts:207-218`) |

**✅/❌ y notas:** F1 __ F2 __ F3 __ F4 __ F5 __ F6 __ F7 __ F8 __ F9 __

---

## G. Pregunta de caducidad y pregunta que el bot no sabe → bandeja

**Objetivo:** las preguntas que solo puede contestar una persona llegan a la bandeja, y la respuesta del equipo vuelve al cliente.

**Preparación:** un producto que el bot ya te haya mostrado en esta conversación.

**Pasos y resultado esperado:**

1. Caducidad (EXPIRATION): «¿Cuándo caduca {producto ya mostrado}?»
   - Bot: «¡Con gusto! 😊 Voy a consultar la fecha de caducidad con el equipo. En cuanto tenga la respuesta, se la comparto por aquí.» (`src/llm-agent/application/minimal-expiration-request.service.ts:160`). Si ya estaba registrada: «Su consulta ya estaba registrada con el equipo de HoundFe.»
   - POS: solicitud de caducidad en la bandeja. El equipo escribe un texto.
   - Bot: «Sobre la caducidad de {producto}:» / «El equipo de HoundFe indicó:» / {texto del equipo, tal cual} (`src/human-decisions/domain/expiration-reply-preparation.ts`).
   - Si el equipo responde que no puede confirmarla: «Sobre el {producto}, el equipo no pudo confirmar la fecha de caducidad. ¿Desea continuar con la compra o prefiere que le ayude con alguna otra consulta?»
2. Pregunta que el bot no sabe (UNKNOWN_QUESTION): «¿Este alimento sirve para un perro con problemas de riñón?»
   - Bot: «Ya le pregunté al equipo, le aviso por aquí en cuanto me respondan.» (`src/human-requests/domain/human-request-create.ts:16`). Lo decide el modelo (herramienta askTeam): si contesta solo, anotalo, porque no tiene que dar respuestas técnicas por su cuenta.
   - POS: «Aclaración» en la bandeja. El equipo escribe la respuesta.
   - Bot: «Le comparto la respuesta del equipo:» y en el renglón siguiente el texto tal cual (`src/human-requests/domain/human-request-feed.ts:324`, `:375`).
3. Respuesta del equipo con un pedido sin pagar (audit S23a): hacé un pedido, no pagues (carrito vacío, sin resumen abierto) y repetí el paso 1 o el 2.
   - Bot: la respuesta del equipo, un renglón en blanco y «Su pedido {folio} sigue pendiente de pago. ¿Cómo desea pagar?» (tú: «Tu pedido {folio} sigue pendiente de pago. ¿Cómo deseas pagar?») con [Transferencia] (y [Pagar en tienda] si es para recoger y no hay comprobante en revisión).
   - Escribí «transferencia» (sin tocar el botón): el bot manda los datos bancarios del pedido.
   - Con el pedido pagado, sin pedido o con productos en el carrito: la respuesta del equipo sale sola, como antes.

**✅/❌ y notas:** caducidad __ / sin respuesta del equipo __ / askTeam __ / retoma el pago __

---

## H. Envío: cotización por zona, texto del apoyo y «Le faltan $X para envío gratis»

**Objetivo:** cada zona da el texto correcto, el apoyo de envío del backoffice se ve con su etiqueta, y aparece cuánto falta para el envío gratis (`docs/minimal-shipping.md`, pasos 4-5).

**Preparación:** zonas FREE, SURCHARGE, CARRIER_ONLY y DENIED configuradas, con un CP de cada una. Para ver el apoyo y lo que falta para el envío gratis, la política de apoyo de envío del backoffice tiene que tener una regla de envío gratis desde cierto total (`FREE_OVER_TOTAL`), con el carrito **por debajo** de ese total (`docs/contracts/shipping-quotes.md:51-64`).

**Pasos:** para cada CP, armá un carrito → [Terminar mi compra] → [Envío a domicilio] → [✏️ Corregir datos] y poné una dirección con ese CP → confirmá → mirá la cotización o el resumen.

**Resultado esperado** (`minimal-catalog-agent.service.ts:1069`):

| Zona | Esperado |
| --- | --- |
| FREE | «*Envío a domicilio* 🚚» + «Su envío al código postal {CP} no tiene costo.» + renglón de llegada |
| SURCHARGE | «Costo: $X» + (si hay crédito) «Usted tiene un crédito de $Y por sus productos.» **o**, si hay apoyo, el texto de `support.label` tal cual está en el backoffice + «*Usted paga: $Z*» + renglón de llegada |
| CARRIER_ONLY | Igual que SURCHARGE, pero con «{paquetería} {servicio} — $X». verificar: puede salir «No pude calcular el envío en este momento…» si el backend todavía no tiene la paquetería (`docs/minimal-shipping.md:33`) |
| DENIED | «Por ahora no tenemos entrega a su código postal {CP}. Puede recoger su pedido en tienda sin costo de envío. ¿Le parece?» |
| Cualquiera con la regla de envío gratis sin alcanzar | Agrega «Le faltan $X para envío gratis.» en la cotización y en el resumen (`src/llm-agent/domain/minimal-shipping.ts:274-280`) |

- Renglón de llegada: «Llega en aproximadamente {N} días hábiles.», o «Llega en aproximadamente 1 día hábil.» (`minimal-shipping.ts`).
- En el resumen, el apoyo se muestra con «(ya descontado del envío)» (`minimal-order-confirmation.ts:483`).
- Cuando la cotización y el resumen salen en la misma respuesta, el costo y la llegada aparecen una sola vez (`docs/minimal-shipping.md`, paso 5).

**✅/❌ y notas:** FREE __ SURCHARGE __ CARRIER_ONLY __ DENIED __ apoyo (label) __ «Le faltan» __

---

## I. Revisión del cobro de envío (aprobar y rechazar)

**Objetivo:** si el envío supera el límite de escalamiento, el bot no cotiza: manda el caso al equipo, y el equipo lo aprueba o lo rechaza desde la bandeja (`odd/tasks/shipping-charge-review.md`).

**Preparación (temporal):** en el backoffice, poné en la política de apoyo de envío un **límite de escalamiento bajo**, menor que el envío o el total de tu carrito de prueba (motivos `ORDER_OVER_LIMIT` / `SUPPORT_OVER_LIMIT`). **Anotá el valor original para volver a ponerlo.** Usá un CP SURCHARGE.

**Pasos y resultado esperado:**

1. Carrito → envío a domicilio → confirmar datos.
   - Bot: «El costo de envío de su pedido lo revisa nuestro equipo. Le escribo por aquí en cuanto esté listo.» (`minimal-catalog-agent.service.ts:1059`). Sin monto, sin paquetería, sin fecha.
   - Si falla el registro, el texto es «El costo de envío de su pedido lo tiene que revisar una persona de nuestro equipo. Si quiere, dígame «hablar con una persona» y el equipo le ayuda; o, si prefiere, puede recoger su pedido en tienda sin costo de envío.» Anotalo como ❌ de registro.
   - POS: en la bandeja aparece «Revisión de cobro de envío», con resumen, productos, destino, costo y apoyo.
2. **Primera corrida, aprobar.** **No toques el carrito.** El equipo toma la solicitud y la aprueba con un cobro **menor o igual** al costo actual (`odd/tasks/shipping-charge-review.md`, L8). No uses «Resolver sin tomarla…» ni «Cancelar»: dejan la decisión pendiente.
   - En 1 a 2 min (el poller corre cada 60 s): «¡Listo! Nuestro equipo revisó el costo de envío de su pedido.» + el resumen con [✅ Confirmar pedido] [✏️ Cambiar algo] (`src/shipping-charge-reviews/domain/shipping-charge-review-requester.ts:184`).
   - Si cambiaste el carrito: «¡Listo! Nuestro equipo revisó el costo de envío de su pedido. Pídame de nuevo el envío y le muestro el costo.» (`:188`).
   - Tocá ✅: se crea el pedido con el cobro aprobado. Anotá el folio.
3. **Segunda corrida, rechazar.** Carrito nuevo, mismo flujo. El equipo rechaza con «No ajustar el cobro».
   - Bot: «Nuestro equipo revisó su pedido y no podemos enviarlo con ese costo. Si quiere, puede recogerlo en tienda sin costo de envío, o dígame «hablar con una persona» y el equipo le ayuda.» (`:192`).
4. **Volvé a poner el límite original en el backoffice.**

**✅/❌ y notas:** registro __ aprobación + resumen __ pedido creado __ rechazo __ límite revertido __

---

## J. Zona desconocida aprobada → el bot retoma solo con el resumen (pendiente desde el 11-18)

**Objetivo:** cuando el equipo aprueba un CP desconocido, el bot avisa y manda el resumen solo, listo para confirmar (`docs/minimal-shipping.md:87-115`).

**Preparación:** un CP sin zona configurada.

**Pasos y resultado esperado:**

1. Carrito → envío a domicilio → dirección con el CP desconocido → confirmar.
   - Bot: «Estamos validando la entrega a su código postal {CP}. Le avisamos por aquí en cuanto quede lista; mientras tanto, si prefiere, puede recoger su pedido en tienda.» (`minimal-catalog-agent.service.ts:1117`).
   - POS: aprobación de zona (DELIVERY_ZONE) en la bandeja.
2. **No toques el carrito ni la dirección.** El equipo aprueba el CP como **FREE o SURCHARGE** (con CARRIER_ONLY nunca retoma solo).
   - En unos minutos (como mucho uno por minuto la primera hora): «¡Listo! Ya tenemos entrega a su código postal {CP}: {el envío no tiene costo / el envío cuesta $X}{ y llega en aproximadamente N días hábiles}.» (`src/delivery-zones/domain/delivery-zone-requester.ts:168`, `src/llm-agent/domain/minimal-shipping.ts`) + «*Resumen de su pedido* 🧾» con [✅ Confirmar pedido] [✏️ Cambiar algo].
3. Tocás [✅ Confirmar pedido]: se crea el pedido al primer toque. Anotá el folio.
4. Variantes:
   - Si cambiaste el carrito, o la zona es CARRIER_ONLY: «¡Listo! Ya tenemos entrega a su código postal {CP}. Pídame de nuevo el envío y le muestro el costo actualizado.» (`delivery-zone-requester.ts:156`).
   - Si la rechazan: «Revisamos su código postal {CP} y por ahora no tenemos entrega ahí. Puede recoger su pedido en tienda sin costo de envío.» (`:155`).
5. Si la zona era solo para la prueba, borrala o volvela a dejar desconocida.

**✅/❌ y notas:** pendiente __ aviso + resumen solo __ pedido al primer toque __

---

## K. Pagar en tienda (apartado de 24 h, recordatorio, vencimiento)

**Objetivo:** en pedidos con recolección en tienda, el cliente elige pagar en tienda, el pedido queda apartado (24 h por defecto) y le llegan los avisos de recordatorio, cambio de plazo y vencimiento (`odd/tasks/pay-in-store.md`, `odd/tasks/pay-in-store-templates.md`, `src/pay-in-store/domain/pay-in-store-copy.ts`).

**Preparación:** el pedido de pickup de A15 (o uno nuevo), sin pagar.

**Pasos y resultado esperado:**

1. En «Para terminar solo falta el pago. ¿Cómo desea pagar?» tocás [Pagar en tienda].
   - Bot (`pay-in-store-copy.ts:135`): «Listo, le apartamos su pedido *{folio}* hasta el *{día} {fecha} a las {hora}*» / «Páselo a recoger y pagar en *{sucursal}*» / dirección / «*Horario:* …» / «Si no pasa antes de esa fecha, el pedido se cancela.» La fecha está en hora de Ciudad de México.
   - POS: la venta tiene la marca de apartado para pagar en tienda (vos la conocés como «Apartado · pagar en tienda»; verificar: ese texto no está en el repo del chatbot).
   - Si falla: «No pude apartar su pedido en este momento; puede pagar por transferencia o intentarlo de nuevo en unos minutos.» (`:19`).
2. **Acortar el plazo.** En el POS, el equipo cambia el plazo a uno más corto.
   - Bot: «Actualizamos el plazo de su pedido *{folio}*: ahora puede recogerlo y pagarlo hasta el *{fecha y hora}*» (`:216`).
   - Si lo alarga: «Le ampliamos el plazo de su pedido *{folio}*: …».
3. **Recordatorio.** El backend lo manda 3 h antes del vencimiento, una vez por versión del plazo, y no lo manda si el apartado dura menos de 3 h (`odd/tasks/cost-and-pay-followups.md`, L1; `odd/tasks/pay-in-store.md`, S1). Para verlo, poné un plazo de unas 3 h y 5 min desde ahora (verificar este truco con el backend).
   - Bot: «Le recordamos que su pedido *{folio}* está apartado hasta *hoy a las {hora}*» + el bloque de la tienda (`:161`).
4. **Vencimiento.** En el POS, «Vencer apartado ahora» (verificar: el nombre del botón no está en este repo). El barrido corre cada 30 s.
   - Sin pagos ni comprobantes: «Su pedido *{folio}* se canceló porque venció el plazo para recogerlo y pagarlo en tienda.» / «Si todavía lo quiere, con gusto le ayudo a pedirlo de nuevo.» (`:186`). POS: venta cancelada y stock devuelto.
   - Con un pago o un comprobante en revisión: «El plazo de su pedido *{folio}* venció.» / «Como tiene un pago registrado, alguien del equipo le va a contactar para cerrarlo.» La venta no se cancela.
5. (Opcional) Mandás un comprobante después del vencimiento: «Su pedido *{folio}* se canceló porque venció el plazo para recogerlo y pagarlo en tienda, así que no pudimos aplicar este comprobante.» / «Si todavía lo quiere, con gusto le ayudo a pedirlo de nuevo.» (`receipt-media-notification.worker.ts:211`).

**✅/❌ y notas:** apartado __ marca en POS __ acortar __ recordatorio __ vencido __

---

## L. Hablar con una persona dentro del horario, y el bot vuelve al terminar (pendiente desde el 11-16)

**Objetivo:** el cliente pide una persona, el equipo atiende en vivo desde el POS y, al terminar, el bot vuelve a contestar.

**Preparación:** la sucursal está **abierta ahora** según «Atención del chatbot» en el backoffice. Las conversaciones agendadas, apagadas o con la sucursal abierta.

**Pasos y resultado esperado:**

1. «Quiero hablar con una persona»
   - Bot: «Con gusto, ya le pedí a una persona del equipo que le atienda. En cuanto alguien esté disponible, le escribe por aquí.» (`src/whatsapp/domain/out-of-hours-policy.ts:9`).
   - POS: conversación nueva en la bandeja.
2. En el POS, «Atender».
   - Bot: «Le atiende una persona del equipo HoundFe.» (nunca el nombre de quien atiende, `human-request-feed.ts:335`).
3. El equipo escribe dos mensajes y vos contestás uno.
   - Te llegan los mensajes del equipo por el número del bot. El bot **no** contesta mientras atiende una persona. Tu mensaje se ve en el POS.
4. En el POS, «Finalizar y devolver al bot» (`docs/intervencion-humana-diseno.md:57`).
   - Bot: «Listo, terminó la atención con el equipo. Si necesita algo más, aquí sigo para ayudarle.» (`human-request-feed.ts:341`).
5. «¿Tienen arena para gato?»
   - El bot vuelve a contestar: respuesta del modelo (texto libre).
6. (Info) Si quien atiende no contesta y la conversación vuelve sola al bot, el aviso es «Seguimos por aquí, ¿en qué le ayudo?» (`human-request-feed.ts:343`). verificar los tiempos (`docs/intervencion-humana-diseno.md:117-125`).

**✅/❌ y notas:** pedido __ saludo __ bot callado __ despedida __ el bot vuelve __

---

## M. Fuera de horario

**Objetivo:** fuera de horario, el pedido de hablar con una persona se registra igual y el bot dice cuándo vuelven a atender. El bot sigue contestando lo demás.

**Preparación (temporal):** en el backoffice, «Atención del chatbot»: cambiá el horario de la sucursal para que **ahora** esté cerrada (anotá el original). Conversaciones agendadas **apagadas** (si están prendidas, aplica N).

**Pasos y resultado esperado:**

1. «Quiero hablar con una persona»
   - Bot: «En este momento estamos fuera de horario. Volvemos a atender {mañana a las 9:00 a. m. / el lunes a las …}; ya dejé su solicitud y le escriben en cuanto abramos.» (`out-of-hours-policy.ts:27`).
   - Si el backend no da la hora de reapertura: «En este momento estamos fuera de horario. Ya dejé su solicitud y le escriben en cuanto abramos.»
   - POS: la solicitud se crea igual.
2. «¿Tienen croquetas para cachorro?»
   - Respuesta normal del modelo (texto libre). El horario solo afecta a los pedidos de hablar con una persona.

**✅/❌ y notas:** __

---

## N. Conversaciones agendadas

**Objetivo:** fuera de horario, el bot ofrece horarios numerados para que una persona atienda, agenda el elegido y permite consultar, cambiar o cancelar la cita (`src/scheduling/**`, `odd/tasks/human-intervention-scheduled-conversations.md`).

**Preparación (temporal):** sucursal cerrada ahora (como en M). En el backoffice, prendé las conversaciones agendadas con 5 horarios ofrecidos (`slotsOffered`; el bot acepta hasta 10, `src/conversation/domain/scheduling-state.ts:25`). verificar: el nombre de la opción en el backoffice, y que el backend ya ofrezca más de 3 (el contrato original decía como máximo 3).

**Pasos y resultado esperado** (`src/scheduling/domain/scheduling-copy.ts`):

| # | Mandás | Esperado |
| --- | --- | --- |
| N1 | «Quiero hablar con una persona» | Un solo mensaje con lista: «En este momento nuestro equipo ya no está disponible (abrimos {cuándo}), pero con gusto le agendo para que una persona le atienda. ¿Qué horario le queda mejor?» + «1. {día} a las {hora}» … hasta 5 + «Puede tocar *Ver horarios* y elegir uno, o escribirme el día y la hora que prefiere.» (`:82`; tú: «… con gusto te agendo para que una persona te atienda. ¿Qué horario te queda mejor?»), con el botón [Ver horarios] que abre una fila por horario en el mismo orden (título = día, p. ej. «Mañana»; descripción = hora). Todavía no se crea ninguna solicitud |
| N2 | «mañana temprano» | «Perdón, no entendí qué horario prefiere. Puede tocar *Ver horarios* y elegir uno, o escribirme el día y la hora.» + el mismo botón [Ver horarios] con los horarios ofrecidos |
| N3 | Tocar [Ver horarios] → la 2.ª fila (o escribir «2», «la segunda», o el día y la hora de una opción, p. ej. «sí, por favor, quiero el lunes a las 9:30») | «¡Listo! Quedó agendado para {día} a las {hora}. A esa hora una persona de nuestro equipo le escribe por aquí. ¡Le esperamos!» (`:110`; tú: «… te escribe por aquí. ¡Te esperamos!»). Si cae fuera de tu ventana de 24 h: «¡Listo! Quedó agendado para {día} a las {hora}. A esa hora le escribimos; cuando le llegue el mensaje, respóndanos para continuar.» POS: cita agendada |
| N4 | «¿A qué hora quedé?» o una pregunta natural sobre la cita, p. ej. «Hola buenas tardes, a que hora teníamos agendada la atención con un humano?» (también «¿a qué hora me agendaron?», «¿cuándo me van a contactar?», «¿cuándo es mi atención con una persona?») | «Su cita quedó para {día} a las {hora}. A esa hora una persona de nuestro equipo le escribe por aquí. ¡Le esperamos!» (tú: «Tu cita quedó para …») Nunca «Esa función aún no está disponible.» ni una solicitud nueva para hablar con una persona. Sin cita agendada, la pregunta la contesta el bot normal. Preguntas por el pedido, la entrega, el envío o el horario de la tienda («¿a qué hora abren?») no se contestan con la cita |
| N5 | «Quiero hablar con una persona» (con la cita ya agendada) | «Ya tiene una cita para {día} a las {hora}. ¿Quiere cambiarla?» |
| N6 | «quiero cambiar mi cita» → tocar una fila de [Ver horarios] (o escribir el número o el día y la hora) | «Claro, estos son los horarios disponibles para su cita:» + los horarios numerados + «Puede tocar *Ver horarios* y elegir uno, o escribirme el día y la hora que prefiere.» con el botón [Ver horarios] → «¡Listo! Cambié su cita para {día} a las {hora}. ¡Le esperamos!» Si el horario se acaba de ocupar: «Lo siento, ese horario se acaba de ocupar. Estos siguen disponibles:» + los horarios + la misma invitación y el botón |
| N7 | En el POS, el equipo cambia la cita | «Le aviso que nuestro equipo cambió su cita para {día} a las {hora}. ¡Le esperamos!» (`:212`) |
| N8 | Recordatorio antes de la cita | «¡{saludo}! Le recuerdo que hoy a las {hora} una persona de nuestro equipo le atiende por aquí. ¡Le esperamos!» (`:202`), con {saludo} según la hora de la cita: antes de las 12:00 «Buenos días», de 12:00 a 18:59 «Buenas tardes», desde las 19:00 «Buenas noches» (a la 1:00 p. m.: «¡Buenas tardes! Le recuerdo que hoy a la 1:00 p. m. …»). tú: «¡Buenos días! Te recuerdo que hoy a las 9:30 a. m. una persona de nuestro equipo te atiende por aquí. ¡Te esperamos!». verificar cuánto antes lo manda el backend |
| N9 | «cancela mi cita» | «Listo, cancelé su cita. Si necesita algo más, aquí estoy para ayudarle.» |
| N10 | Con la cita a menos de 3 h (antes de la hora), p. ej. después del recordatorio: «Buenos dias, si, gracias, estoy al pendiente.» (también «sí», «gracias», «ok», «perfecto», «aquí estoy», «de acuerdo», «👍») | «¡Perfecto! A las {hora} una persona de nuestro equipo le escribe por aquí. ¡Le esperamos!» (tú: «¡Perfecto! A las 9:30 a. m. una persona de nuestro equipo te escribe por aquí. ¡Te esperamos!»). Nunca «¿en qué puedo ayudarte hoy?» |
| N11 | Lo mismo ya en la hora o después (hasta 3 h) | «¡Perfecto! En unos minutos una persona de nuestro equipo le escribe por aquí.» (tú: «… te escribe por aquí.») |
| N12 | Ya pasada la hora (hasta 3 h): «¿ya me van a atender?», «sigo esperando», «nadie me ha escrito», «¿a qué hora me atienden?», «ya es la hora», «¿hola?» | «Una disculpa por la espera. Su solicitud ya está con nuestro equipo y en breve una persona le escribe por aquí. Mientras tanto, si busca algún producto, con gusto le ayudo.» (tú: «Una disculpa por la espera. Tu solicitud ya está con nuestro equipo y en breve una persona te escribe por aquí. Mientras tanto, si buscas algún producto, con gusto te ayudo.»). No se crea otra solicitud ni avisa al equipo. Antes de la hora, esas frases las contesta el bot normal (o N4 si preguntan la hora) |
| N13 | A menos de 3 h (antes o después): «se me complicó» (también «no voy a poder», «mejor otro día», «voy a llegar tarde», «¿me pueden escribir a las 10?», sin decir «cita») | «¿Quiere que cambiemos su cita a otro horario?» (tú: «¿Quieres que cambiemos tu cita a otro horario?») con los botones [Cambiar horario] [Cancelar cita]. [Cambiar horario] (o escribir «sí») = N6; [Cancelar cita] = N14 |
| N14 | A menos de 3 h: «ya no lo necesito» (también «ya lo resolví», «ya no hace falta»), o tocar [Cancelar cita] | «¿Quiere que cancele su cita de {día} a las {hora}?» (tú: «¿Quieres que cancele tu cita de …?») con [Sí, cancelarla] [No, mantenerla]. Sí (botón o escribir «sí») → «Listo, cancelé su cita. Si necesita algo más, aquí estoy para ayudarle.»; No (botón o «no») → «Perfecto, su cita sigue en pie. ¡Le esperamos!» (tú: «Perfecto, tu cita sigue en pie. ¡Te esperamos!») |
| N15 | Negativos: las frases de N10-N14 con la cita a más de 3 h (antes o después), una pregunta de producto a menos de 3 h («¿tienen croquetas para gato?»), y «cancela mi cita» / «quiero cambiar mi cita» a menos de 3 h | Más de 3 h: nada cambia (bot normal). Pregunta de producto: la contesta el bot normal. «cancela mi cita» sigue cancelando de inmediato (N9) y «quiero cambiar mi cita» sigue siendo N6 |

**Condición de N10, N11 y N13:** el «sí/ok/gracias» y el «no puedo / se me complicó» se toman como respuesta a la cita **solo si el último mensaje del bot fue un aviso de la cita** (recordatorio, confirmación, consulta de la hora, cambio). Si en el medio el cliente escribió otra cosa (por ejemplo una pregunta de producto), esas frases van a la IA como siempre, para no romper un «sí» del carrito.

Si no hay horarios libres: «Por ahora no tenemos horarios disponibles en los próximos días, pero ya dejé su solicitud: una persona de nuestro equipo le escribe en cuanto abramos ({cuándo}).»

Si tocás una fila de una lista vieja (sin oferta abierta): «Esos horarios ya no están disponibles. Si quiere que una persona de nuestro equipo le atienda, dígame y con gusto le muestro los horarios de nuevo.»

**✅/❌ y notas:** N1 __ N2 __ N3 __ N4 __ N5 __ N6 __ N7 __ N8 __ N9 __ N10 __ N11 __ N12 __ N13 __ N14 __ N15 __

---

## O. Protección de costo del LLM

**Objetivo:** confirmar las respuestas que salen **sin** usar el modelo, sin gastar presupuesto ni tocar los límites (`odd/tasks/cost-and-abuse-phase1.md`).

**Lo que sí podés probar:**

1. Con la conversación tranquila (sin resumen, oferta de pago ni pregunta pendiente), mandá «gracias».
   - Bot: «¡Con gusto! Aquí estoy si necesita algo más.» (`src/llm-agent/domain/closing-message.ts:9`).
2. Justo después, «ok» o «👍».
   - **No contesta nada**, porque el mensaje anterior ya era un cierre (S6). En el POS el mensaje queda registrado.
3. «Buenas tardes», solo.
   - Se toma como saludo y contesta el modelo, no el cierre fijo.
4. Con un resumen pendiente, «ok».
   - **No** recibís el cierre fijo: ahí «ok» mantiene su significado del flujo (S6). verificar qué hace en cada paso.
5. Un audio corto.
   - «Por ahora no puedo escuchar audios. ¿Me puede escribir su mensaje, por favor?» (`src/whatsapp/domain/inbound-reply-copy.ts:8`). El audio queda guardado en el POS.

**Lo que NO tenés que probar en prod:**

- El tope diario o mensual (`LLM_DAILY_BUDGET_USD`, `LLM_MONTHLY_BUDGET_USD`): habría que gastarlo de verdad, y al alcanzarlo el bot deja de usar el modelo para **todos** los clientes (`src/llm-agent/domain/llm-spend.ts:183`).
- El límite por número (40 por hora y 120 por día): al pasarlo, tu número recibe «Estamos revisando sus mensajes; en un momento le atiende alguien del equipo.» (`llm-spend.ts:187`), se crea una solicitud para el equipo y el bot deja de contestarte durante esa ventana.
- Textos de más de 1000 caracteres: el bot los corta antes del modelo. No aporta nada probarlo en prod.

**✅/❌ y notas:** cierre __ silencio __ saludo __ audio __

---

## Al terminar

1. **Devolvé los ajustes temporales del backoffice:**
   - [ ] Límite de escalamiento de la política de apoyo de envío (I) → valor original: ______
   - [ ] Horario de «Atención del chatbot» (M, N) → horario original: ______
   - [ ] Conversaciones agendadas (N) → estado original (prendido/apagado y cantidad de horarios): ______
   - [ ] Zonas creadas o aprobadas solo para la prueba (J) → borradas
   - [ ] Plazos de apartado modificados (K) → nada pendiente
2. **Limpiá las ventas de prueba:** cancelá en el POS cada folio de la lista (verificar el procedimiento, ver 0.4). También los backorders de prueba que hayan quedado activos (F9 o desde el POS).
3. **Mascotas:** si querés dejar tu cliente limpio, mandá «olvida mis datos». Ojo: borra tu perfil del bot y todas las mascotas de tu cliente en el backend (0.3).
4. **Folios creados:**

| Folio | Sección | Cancelado |
| --- | --- | --- |
| | | |
| | | |
| | | |

5. **Resultados:**

| Funcionalidad | ✅/❌ | Nota | Captura |
| --- | --- | --- | --- |
| A. Regresión 11-18 | | | |
| B. Formato de mensajes | | | |
| C. Horario y ubicación con pin | | | |
| D. Sugerencias complementarias | | | |
| E. Mascotas | | | |
| F. Pedido por reposición | | | |
| G. Caducidad / pregunta al equipo | | | |
| H. Envío por zona, apoyo, «Le faltan» | | | |
| I. Revisión del cobro de envío | | | |
| J. Zona desconocida aprobada → resumen | | | |
| K. Pagar en tienda | | | |
| L. Persona en horario + vuelta al bot | | | |
| M. Fuera de horario | | | |
| N. Conversaciones agendadas | | | |
| O. Protección de costo | | | |
