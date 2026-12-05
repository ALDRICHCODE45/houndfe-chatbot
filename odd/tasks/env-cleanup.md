# Environment cleanup: remove finished feature flags, warn on dead vars, one env doc
Owner wants production env free of unknown variables before the manual audit. Inventory (explorer 2026-12-05): 46 runtime vars, 12 required, 7 toggles, 27 tuning, ~20 dead/ignored (Joi allowUnknown).

## Specs
- S1. Remove these flags; the behavior is always on: `CONVERSATION_MIRROR_DELIVERY_ENABLED` (mirror delivery always runs), `RECEIPT_DESTINATION_FIELDS_ENABLED` (destination fields always sent), `BACKORDER_TEMPLATES_ENABLED` and `PAY_IN_STORE_TEMPLATES_ENABLED` (templates always attempted outside the 24 h window; a Meta rejection keeps today's fallback: PROVIDER_REJECTED / STALE). Owner: «Sí, quitarlos todos (recomendado)».
- S2. Remove `PAY_IN_STORE_ENABLED`: «Pagar en tienda» always offered on pickup orders and sale.pickup_* always handled (owner chose «Prenderlo siempre ya», accepting the fixed 24 h hold that ignores business hours).
- S3. `META_SANDBOX_RECIPIENT_NORMALIZATION` stays until the real-number move. Fix the preflight contradiction (preflight demands `false`, the test number needs `true`).
- S4. At boot the bot logs one warning listing every known dead/ignored env var present in the environment (names only, never values): «Estas variables de entorno ya no se usan y se pueden borrar: …». The removed flags of S1 join that list.
- S5. `docs/environment.md`: the definitive list — required (12), optional overrides (with default and purpose, one line each), the sandbox var, and the dead list; plus a Dokploy cleanup checklist (delete / keep / value). Update `docs/chatbot-production-deploy.md` and any doc that tells the owner to set a removed flag.
- S6. Tests: each removed flag no longer changes behavior (setting it to false keeps the feature on); the dead-var warning lists present dead vars and nothing else; existing behavior otherwise unchanged.

## Tasks
- T1 [S1,S2,S3,S4,S5,S6] Remove flags, dead-var warning, env doc + checklist. Route: gentle-ai-worker. Commit: 67ba0f8

## Log
- L1 (2026-12-05, user): «Platicar sobre las cosas que "Vienen apagadas" por defecto y se prenden usando una variable de entorno, eso no me gusta, el environment de produccion lo tengo lleno de variables de entorno que no se para que son, asi que idealmente eso se tiene que ir, pero primero hay que platicarlo.»
- L2 (2026-12-05, user answers): flags «Sí, quitarlos todos (recomendado)»; pay in store: ask backend first; dead-var warning + doc + checklist «Sí, las dos cosas (recomendado)»; order «Limpieza primero, después pruebas (recomendado)».
- L3 (2026-12-05, backend): pay in store fully in backend main 0301103a (prod per owner); no backend flag; hold = now + 24 h fixed (not business hours), reminder 3 h before, events sale.pickup_reminder / _expired (auto-cancel, stock released) / _expired_review (partial payment or pending receipt → staff review) / _extended; no paid event. Owner decision: «Prenderlo siempre ya» (option "Quito el interruptor. Acepto la limitación de las 24 h fijas por ahora.").
- L4 (2026-12-05): T1 done in 67ba0f8: full suite 13174 passed, e2e 125/125; independent verify PASS S1-S6. Notes: pickup «sí» now asks [Transferencia]/[Pagar en tienda]; pay-in-store/backorder templates attempted even if not approved (Meta refusal fallback); preflight no longer blocks a leftover sandbox=true on the real number (info only); AI_GATEWAY_API_KEY and MINIMAL_CATALOG_ATOMIC_CHECKOUT_ENABLED added to the dead list (verified unused).
