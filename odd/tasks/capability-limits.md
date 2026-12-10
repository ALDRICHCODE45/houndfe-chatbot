# Capability limits investigation (natural-language.md S9 / T8)
Read-only investigation 2026-12-10 (gentle-ai-explore). Impact = agent judgment (frequency × pain), not measured. Evidence paths are from the investigation report.

| # | Customer says | Today | Needs | Size |
|---|---|---|---|---|
| 1 | Voice note | «Por ahora no puedo escuchar audios…» (inbound-reply-copy.ts:9) | Bot: download + speech-to-text, same turn as text; STT cost vs $200 cap | M |
| 2 | «Quiero 5 bultos» with 3 in stock | «No hay existencias suficientes…» without the available quantity | Bot: say how many and offer them; backend: backorder the missing quantity | M+M |
| 3 | Restock of one out-of-stock presentation while others have stock | parent_not_depleted / variant_not_depleted | Backend contract, then bot (= T7/S8) | M–L |
| 4 | «¿Ya me lo mandaron? ¿Qué paquetería? ¿La guía?» | No ETA/carrier/tracking in order history; no sale.shipped feed item | Backend fields + feed item; Meta template for closed window | M |
| 5 | «Cancela mi pedido A-…» (placed sale) | Only cancelMyBackorder; cancelSale legacy, session-only | Owner policy (which states, refunds) + bot tool | M |
| 6 | «¿Le agrego unas croquetas a mi pedido?» | No way to modify a placed order | Backend contract or cancel+recreate; owner decision | L |
| 7 | «¿Puedo pagar con tarjeta / contra entrega / OXXO?» | Transfer + pay in store (pickup) only | Owner decision (EVO / Mercado Pago / COD), backend links | L |
| 8 | Customer sends a 📍 location pin | Mirrored only, NO reply (silence) | Bot: reply, use as reference, ask written address | S |
| 9 | Pay in store for an older pickup order | Hold only for this chat's order | Bot (fulfillmentMode now available) + backend check setPayInStoreIntent | S–M |
| 10 | «Necesito factura, RFC…» | No flow (askTeam/talkToHuman) | Owner CFDI policy; backend tax data; bot collects data | M–L |
| 11 | «Me llegó roto, ¿lo cambio?» | Prompt forbids promising returns → team | Owner written policy; bot structured COMPLAINT with photo + folio | S |
| 12 | «Lo de siempre» / «¿qué compré en marzo?» | Only the last 5 confirmed sales | Backend paginated history / frequent products | S–M |
| 13 | «Avísame cuando le toque su bulto» | No reorder reminders | Meta template + opt-in + backend scheduling + owner | M |
| 14 | Several requests in one message | «Una acción por turno» | Bot: several reads + one effect, or say what is left | M |
| 15 | «2.5 kg a granel» | Bulk not deployed | Backend deploy + bot kg quantities | M |
| 16 | «¿Si llevo 2 me regalan 1?» / «tengo cupón» | BXGY not suggested; no coupons | Bot suggest reward line; backend coupons | S/M |
| 17 | «Vacíame el carrito» / «guárdamelo para mañana» | Not supported («Esa función aún no está disponible…») | Bot: clearCart with confirmation + clear copy | S |
| 18 | «¿Lo tienen en la sucursal X?» | Single branch | Owner: more branches? backend stock per branch | L |

Recommended top 5: (1) #2+#3 with T7; (2) #1 voice notes; (3) #8 location pin reply; (4) #5 cancel placed order (then #6); (5) #4 shipping status/tracking. Close behind: #9, #11.
Open: cart persistence time (#17), address coordinates in backend (#8), coupons/manual discounts status, setPayInStoreIntent for earlier sales (#9).
