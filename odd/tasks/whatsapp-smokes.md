# Pending smokes on real WhatsApp (owner)
Things the local simulator cannot prove (Meta delivery, templates, real media, production backend data). Each item says what to send and what to expect. The agent adds items as work lands; the owner marks them done.

## Pending
- [ ] D2. CLABE cleanup (optional, after deploying the bot): review and run docs/ops/clabe-cleanup.sql on the chatbot production DB (pause the outbox drain or accept the IN_FLIGHT risk); ask the backend to clean the POS copies of already delivered mirror messages.
- [ ] D1. DEPLOY TOGETHER (cancel v2 + store credit — chatbot ready since a40decf9; backend branches feat/bot-sale-cancel (T1-T4) and feat/store-credit-reads must be merged to backend main): when the backend cancel v2 (feat/bot-sale-cancel) is deployed, deploy the bot in the same window and set CHATBOT_API_CANCEL_V2=true in Dokploy. Until then leave it false (the current backend rejects the new fields).
- [ ] W1. Deploy check after `git push` + Dokploy: send «Hola» → greeting reply arrives (Meta delivery with the current build).
- [ ] W2. Owed list (T13/T14, prod data): «¿tengo algo pendiente de pagar?» → «Tienes 2 pedidos pendientes de pago:» + only unpaid orders + «¿Quieres pagar alguno? Te paso los datos para transferencia.»
- [ ] W3. Pay a listed order (T17): right after W2, «¿cómo le pago el primero?» → that order's folio and amount + transfer data.
- [ ] W4. Pay in store for the other order (T14/T16/T17): «y el otro, ¿lo puedo pagar en la tienda?» → before the backend deploy with fulfillmentMode: «No alcanzo a ver si su pedido … ¿Cuál es su caso?»; after it: the pickup/delivery answer for that order.
- [ ] W5. Order detail follow-up (T13): «¿cómo va lo de los peces?» then «¿qué productos son de ese pedido?» → full detail first, then «Son 3 × [PRUEBA] Alimento para Peces Tropicales 100 g, $267.00 en total.»
- [ ] W6. Overdue notice for «hablar con una persona» (T12): ask for a person, do not take the request in the POS before its deadline → «Sigo buscando a alguien del equipo para que te atienda; en cuanto se desocupe, te escribe por aquí.»
- [ ] W7. Backend deploy with fulfillmentMode (backend main 23b633d2): after deploying, repeat W4.
- [ ] W8. Store hours (T18): «¿a qué hora me atienden?» → hours first («Hoy abrimos de …») + «¿Te comparto la ubicación?»; reply «sí» → address + a pin that renders on the phone; «¿dónde están?» → address + pin.
- [ ] W9. Pay offer «sí» (T18): after W2, «sí» → «¿Cuál quieres pagar?» with one button per folio (check they render); tap one → its transfer details.
- [ ] W10. Arrived backorder (T18): when a backorder arrives, «¿ya llegó lo que aparté?» → status with [Confirmar pedido] [Ya no lo quiero]; tapping Confirmar → existing confirm incl. «¿Te lo enviamos a tu dirección o prefieres recogerlo en tienda?».
- [ ] W11. Per-presentation restock (T7): on a real product with presentations where one is sold out and others have stock, ask for the sold-out one → «Por ahora no tenemos «… (X)»; sí tengo … ¿Quieres que consulte…?» → «sí» → registered; when the team answers in the POS → notice naming the presentation with [Sí, apártamelo] → tap → BO with the presentation name.
- [ ] W12. New number restock notice (T7 side fix): a number that never chatted before asks only for a restock of a sold-out product → after the team answers, the estimate notice arrives.
- [ ] W13. Location pin (T21): send a real 📍 with nothing open → «Gracias por tu ubicación. ¿Es para un envío?…»; send one while giving a new address → «…la agregué como referencia…»; POS inbox still shows the location.
- [ ] W14. Clear cart (T21): «vacíame el carrito» → [Sí, vaciar] [No] render; Sí empties, No keeps; «guárdamelo para mañana» → explanation that the cart stays.
- [ ] W15. Partial stock (T21): ask more units than in stock → «Solo tengo N de «X». ¿Te agrego las N?» + [Sí, agregar N] adds them.
- [ ] W16. After hours: «quiero hablar con una persona» (slot offer) then «borra mis datos» → the forget confirmation, not «no entendí qué horario».
- [ ] W17. Arrived backorder paraphrase (T22): «¿y la arena ya llegó?» with a RESERVED backorder → reply carries [Confirmar pedido] [Ya no lo quiero].
- [ ] W18. Cancel unpaid order (T19b, only after D1 with the flag on): «cancela mi pedido» → «¿Cancelo tu pedido *A-…* ($X)?» → [No] keeps it; again → [Sí, cancelar] → «Listo, cancelé tu pedido…»; POS shows it cancelled.
- [ ] W19. Cancel paid order (T19b, after D1): the question and the confirmation show «Te reembolsamos $Y» / «El equipo te reembolsa $Y…»; POS shows the pending refund.
- [ ] W20. Staff cancel from the POS of a bot order (after D1) → customer gets «El equipo canceló tu pedido *A-…*.»; an auto-rejected pending receipt sends nothing.
- [ ] W21. Cancel with approval (T19e, after D1, branch in approval mode): «cancela mi pedido» on a paid order → «Tu solicitud de cancelación… quedó en revisión (folio S-…)…»; approve in the POS → «El equipo aprobó la cancelación…»; reject with a reason → the reason exactly as staff wrote it + «Tu pedido sigue en curso.»; leave it pending past the reminder hours → «…sigue en revisión…».
- [ ] W22. Withdraw (T19e, after D1): while a cancellation is in review, «ya no quiero cancelarlo» → «Listo, retiré tu solicitud; tu pedido *A-…* sigue en curso.»
- [ ] W23. Paid cancel with refund account (T19f, after D1): «cancela mi pedido» on a paid order → [Sí, cancelar] → «…mándame la CLABE (18 dígitos) y el nombre del titular» → send CLABE and holder in two messages → «…terminación 1234, a nombre de X. ¿Es correcta?» → [Sí, es correcta] → «Listo, cancelé…a la cuenta terminación 1234…»; a wrong CLABE → «Esa CLABE no es válida…».
- [ ] W24. Refund settled (T19f, after D1): staff settles the refund in the POS → «Listo, el equipo ya te reembolsó $X … a la cuenta terminación 1234.»
- [ ] W25. Spontaneous CLABE (T19f): send an 18-digit account with no question open → «Por seguridad no guardé ese número de cuenta…».
- [ ] W26. Store credit refund (T19i, after D1): cancel a paid order → [Transferencia] [Saldo a favor] → Saldo a favor → «…Te abonamos $X como saldo a favor…»; «¿tengo saldo a favor?» → «Tienes $X de saldo a favor.»
- [ ] W27. Use store credit (T19i, after D1): with balance, place an order → «Tienes $X de saldo a favor. ¿Lo usamos en este pedido?» → [Sí, usar saldo] → summary shows «Saldo a favor: -$X» and «Resta por pagar»; fully covered → «Tu pedido quedó pagado con tu saldo a favor.» (no payment step); partly covered → transfer details for the rest.

## Done
- [x] Steps 1-6, 8-10 of the 2026-12-08/09 live audit (see natural-language.md L13-L23).
