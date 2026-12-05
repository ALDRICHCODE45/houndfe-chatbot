# Manual WhatsApp audit fixes (2026-12)
Owner runs the manual audit on the Meta test number in production (chatbot eece72d) guided step by step in chat; each problem found becomes a spec and a task here.

## Specs
- S1. Owner rule (verbatim): «no deberian existir este tipo de respuestas por parte del bot, aunque no haya sido un error y si lo hubiera agregado, esa respuesta deja al cliente como en blanco.. me explico? siempre tiene que tomar la iniciativa, como un vendedor, lo agrega, le muestra el carrito (justo como tu mencionaste), le dice los pasos siguientes (o lo que sea) pero que no se quede callado asi nada mas.. pero si, es un bug.»
- S2. Bug A3 (verbatim transcript): after «Encontré estas opciones: • *Inaba Churu Atún Premio Cremoso para Gato*: … 4 tubos $79.00, 20 tubos $349.00 ¿Cuál te gustaría llevar?», the customer wrote «quiero el de 4 tubos» and the bot replied «Sí, el premio de 4 tubos de Inaba Churu Atún Premio Cremoso para Gato está disponible.\n\nVoy a agregarlo a tu carrito.»; the cart stayed empty («Tu carrito está vacío.»). Expected: 1 unit of «4 tubos» added, «Te agregué 1 unidad; si quieres otra cantidad, dime cuántas.», the cart block, «¿Deseas agregar algo más o seguimos con tu compra?» + [Seguir con la compra] [Agregar algo más].
- S3. A reply never announces a cart action («voy a agregar», «lo agrego», «agregué», «añadí», «ya está en tu carrito»…) unless a cart write succeeded in that turn; questions («¿Te lo agrego?») are fine. When it would, the server either performs the deterministic pick (S2 path) and sends the real result, or sends the server presentation/clarification question.
- S4. Improvement (owner: «eso de las presentaciones esta bien que lo anotes»): catalog options show each presentation on its own line instead of «4 tubos $79.00, 20 tubos $349.00» inline.

## Tasks
- T1 [S1-S3] Deterministic pick when the model does not call a cart tool + guard against action promises without a write. Route: gentle-ai-worker. Commit: 534caeb
- T2 [S4] Presentations one per line. Route: —. Commit: —

## Log
- L1 (2026-12-05, user): «Mira, regularmente no me gusta hacer eso, no me gusta leer y seguir las instrucciones de un papel, me gusta platicarlo contigo, tu me vas diciendo que hacer en la prueba, que esperar, etc.. la hago, te digo "siguiente" o te digo el problema que surgio y como lo arreglamos»
- L2 (2026-12-05): explorer root cause for S2 — the «4 tubos» matcher works (presentationMentions/presentationPickForm/rescue), but every deterministic pick runs only inside a cart tool; the model called checkStock (prompt :316-323) and wrote text, no cart tool ran, and no server guard catches an announced action without a write (final send minimal-catalog-agent.service.ts:4252-4301). No test covers a model that skips the cart tool.
- L3 (2026-12-05): T1 in 534caeb: SDK RED 13/19 → GREEN 39/39; full suite 13229 passed. Tú next-step copy stays «¿Quieres agregar algo más o seguimos con tu compra?» (S2 quoted «¿Deseas…» by mistake). Independent verify pending at batch end.
