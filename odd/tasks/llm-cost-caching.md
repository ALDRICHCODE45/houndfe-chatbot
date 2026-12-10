# LLM cost: prompt caching
Owner asked (2026-12-10) to improve prompt caching / cost after seeing a 58.4% average (≈45% on specific days) cache hit rate and the OpenAI balance at $9.30. Investigation in the Log; decisions recorded below.

## Specs
- S1. Owner (verbatim): «estoy viendo […] que el prompt caching es del 58 por ciento en promedio, pero es mas bajo si nos vamos a los dias especificos, regularmente entre 45. Podemos platicar como mejorar el prompt caching o tectnicas para merjorar el costo?»
- S2. Stable prompt prefix (owner decision «1+2+3+7»): (1) all static instruction text first, identical wording and fixed order on every turn; every per-customer / per-turn datum (cart selection, pending context, pick, memory lines, chosen pet, restock offer, appointment, customer state, action section, style directive, current time) in one final block after the static text (or as the last message before the user message); (2) a stable tool list: every tool always declared in a fixed order with stable descriptions; tools that do not apply in the current state are refused server-side (existing guards) or restricted per step without changing the declared list; (3) providerOptions.openai.promptCacheKey stable per prompt version (e.g. «houndfe-agent-v<N>») on every model call that shares the prefix; (7) the cost guard counts cached input tokens at the cached price so the budget matches the bill.
- S3. Behaviour must not regress: run the NL eval corpus (dry-run oracle + live eval) and the simulator scenarios; report the cache hit rate before/after measured from the usage cached tokens.
- S4. Owner decision: separate OpenAI project/key for development traffic (simulator + eval), created by the owner; the code reads it from the sim/eval env file, never from the production env file.

## Tasks
- T1 [S2, S3] Stable prompt prefix + cache key + cost guard with cached tokens. Route: gentle-ai-worker. Commit: —
- T2 [S4] Dev key for sim/eval (owner creates the key; agent wires env and docs). Route: parent inline after the owner provides it. Commit: beaa57b6

## Log
- L1 (2026-12-10): explorer: tools come first in the prefix and change with state (buildTools/actionTools conditional); dynamic data embedded mid system prompt (selectionContext, pendingContext, memory lines); no promptCacheKey; history last 12 turns, post-processed; up to 6 requests per customer turn (4 steps + retry + render); eval/sim share the production key; cost guard ignores cached tokens. OpenAI docs: prefix must match exactly incl. tools and their order; prompt_cache_key helps routing (~15 req/min per key); in-memory retention 5-10 min (24h only gpt-4.1 / gpt-5.x); cached input discount gpt-4o-mini 50%, gpt-4.1-mini 75%, gpt-5-mini 90%. December spend so far $3.69.
- L2 (2026-12-10): owner decisions: do 1+2+3+7 now; separate OpenAI project/key for dev («Creo un proyecto/clave aparte en OpenAI»). Model switch (5) and fewer calls per turn (6) not chosen now.
- L3 (2026-12-10): owner created OpenAI project «HoundFe Dev» with a $5/month hard limit (credit balance is org-wide; project limits only cap). Dev key in scripts/sim/out/sim.env (gitignored). Incident: a parent check printed the first dev key in the session output (bare key line, cut -d= printed it whole); owner rotated the key; checks now count/format only. Live evals documented to export the dev key (beaa57b6).
