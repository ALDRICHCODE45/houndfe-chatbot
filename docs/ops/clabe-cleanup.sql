-- One-off cleanup (owner runs it manually; NOT executed by the agent).
-- Masks CLABEs stored raw in the chatbot DB before e4e239ae / T19h, with the
-- same rules as src/conversation-transcript/domain/clabe-mask.ts:
--   * a valid CLABE (18 digits, check digit 3-7-1), any separator: spaces,
--     NBSP U+00A0, thin space U+2009, narrow NBSP U+202F, tabs, newlines,
--     dots, commas, dashes (incl. en/em dash), slashes, underscores;
--   * a valid CLABE joined to another number by separators (T19h W1): only
--     the 18-digit group is masked, the other number stays;
--   * account-word branch: in a row whose text matches clabe | cuenta |
--     interbancaria | reembols (case-insensitive), every 15+ digit run
--     (two or more phones / bare folios typed in a row stay as they are).
-- Result: «CLABE •••• 1234» (last 4 only). Customer messages only (IN):
-- bot messages (OUT) carry the store's own transfer account, never the
-- customer's (read-backs were already masked), and stay as they are.
--
-- BEFORE RUNNING: pause the chatbot's backend outbox drain worker (stop the
-- chatbot service, or scale it to 0) so no MESSAGE_MIRROR row is leased
-- while it is rewritten. If it keeps running, accept the IN_FLIGHT risk: a
-- row already leased can still be delivered with its raw text.
-- MESSAGE_MIRROR rows already DONE were delivered: they are masked here
-- (local copy), but the backend POS copies need a backend-side cleanup.
--
-- Run the preview first (the SELECTs print counts only, never a CLABE).
BEGIN;
CREATE FUNCTION pg_temp.is_clabe(d text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN d ~ '^[0-9]{18}$' THEN
    (10 - (SELECT sum((substr(d,i,1)::int * (ARRAY[3,7,1])[((i-1)%3)+1]) % 10)
           FROM generate_series(1,17) i) % 10) % 10 = substr(d,18,1)::int
  ELSE false END $$;

-- Separator class: NBSP U+00A0, thin space U+2009 and narrow NBSP U+202F
-- named explicitly ([[:space:]] depends on the locale); the \uXXXX escapes
-- need standard_conforming_strings = on (the default).
CREATE FUNCTION pg_temp.sep() RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT '[[:space:]\u00A0\u2009\u202F.,/_–—-]' $$;

-- Two or more phones (10) / bare folios (12) typed in a row.
CREATE FUNCTION pg_temp.is_list(m text) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE splitter text; parts text[]; p text; n int;
BEGIN
  FOREACH splitter IN ARRAY ARRAY[
    '\n|/|_|[[:space:]\u00A0\u2009\u202F]{2,}|[[:space:]\u00A0\u2009\u202F][–—-][[:space:]\u00A0\u2009\u202F]',
    pg_temp.sep() || '+'] LOOP
    parts := regexp_split_to_array(m, splitter);
    n := 0;
    FOREACH p IN ARRAY parts LOOP
      p := regexp_replace(p, '[^0-9]', '', 'g');
      CONTINUE WHEN p = '';
      IF length(p) NOT IN (10, 12) THEN n := -1; EXIT; END IF;
      n := n + 1;
    END LOOP;
    IF n >= 2 THEN RETURN true; END IF;
  END LOOP;
  RETURN false;
END $$;

CREATE FUNCTION pg_temp.mask_clabes(t text) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  m text; d text; cue boolean; pieces text[]; seps text[];
  i int; j int; acc text; grp text; found int;
BEGIN
  IF t IS NULL THEN RETURN t; END IF;
  cue := t ~* '(clabe|cuenta|interbancaria|reembols)';
  FOR m IN SELECT (regexp_matches(t, '[0-9](?:' || pg_temp.sep() || '{0,3}[0-9])+', 'g'))[1] LOOP
    d := regexp_replace(m, '[^0-9]', '', 'g');
    IF pg_temp.is_clabe(d) THEN
      t := replace(t, m, 'CLABE •••• ' || right(d, 4));
    ELSIF cue AND length(d) >= 15 AND NOT pg_temp.is_list(m) THEN
      t := replace(t, m, 'CLABE •••• ' || right(d, 4));
    ELSIF length(d) > 18 THEN
      -- W1: a valid CLABE made of contiguous digit groups inside a longer run.
      pieces := regexp_split_to_array(m, pg_temp.sep() || '+');
      seps := ARRAY(SELECT (regexp_matches(m, pg_temp.sep() || '+', 'g'))[1]);
      i := 1;
      WHILE i <= array_length(pieces, 1) LOOP
        acc := ''; grp := ''; found := 0; j := i;
        WHILE j <= array_length(pieces, 1) AND length(acc) < 18 LOOP
          acc := acc || pieces[j];
          grp := grp || CASE WHEN j > i THEN seps[j-1] ELSE '' END || pieces[j];
          IF length(acc) = 18 AND pg_temp.is_clabe(acc) THEN found := j; END IF;
          j := j + 1;
        END LOOP;
        IF found > 0 THEN
          t := replace(t, grp, 'CLABE •••• ' || right(acc, 4));
          i := found + 1;
        ELSE
          i := i + 1;
        END IF;
      END LOOP;
    END IF;
  END LOOP;
  RETURN t;
END $$;

-- preview (counts only)
SELECT 'conversation_messages IN' AS target, count(*) FROM conversation_messages
 WHERE direction='IN' AND text IS DISTINCT FROM pg_temp.mask_clabes(text);
SELECT 'MESSAGE_MIRROR ' || status AS target, count(*) FROM backend_outbox
 WHERE kind='MESSAGE_MIRROR' AND payload->>'direction' = 'IN' AND payload ? 'text'
   AND payload->>'text' IS DISTINCT FROM pg_temp.mask_clabes(payload->>'text')
 GROUP BY status;

UPDATE conversation_messages SET text = pg_temp.mask_clabes(text)
 WHERE direction='IN' AND text IS DISTINCT FROM pg_temp.mask_clabes(text);
-- Every status, DONE included (local copy; see the header for the backend).
UPDATE backend_outbox SET payload = jsonb_set(payload,'{text}',to_jsonb(pg_temp.mask_clabes(payload->>'text')))
 WHERE kind='MESSAGE_MIRROR' AND payload->>'direction' = 'IN' AND payload ? 'text'
   AND payload->>'text' IS DISTINCT FROM pg_temp.mask_clabes(payload->>'text');
COMMIT;
