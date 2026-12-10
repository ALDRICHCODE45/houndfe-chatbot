-- One-off cleanup (owner runs it manually; NOT executed by the agent).
-- Masks valid CLABEs already stored raw in the chatbot DB before e4e239ae.
-- Mirror rows already DONE were delivered: the backend POS copies need a backend-side cleanup.
BEGIN;
CREATE FUNCTION pg_temp.is_clabe(d text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN d ~ '^[0-9]{18}$' THEN
    (10 - (SELECT sum((substr(d,i,1)::int * (ARRAY[3,7,1])[((i-1)%3)+1]) % 10)
           FROM generate_series(1,17) i) % 10) % 10 = substr(d,18,1)::int
  ELSE false END $$;
CREATE FUNCTION pg_temp.mask_clabes(t text) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE m text; d text;
BEGIN
  IF t IS NULL THEN RETURN t; END IF;
  FOR m IN SELECT (regexp_matches(t, '[0-9](?:[[:space:]./_–—-]{0,3}[0-9])+', 'g'))[1] LOOP
    d := regexp_replace(m, '[^0-9]', '', 'g');
    IF pg_temp.is_clabe(d) THEN t := replace(t, m, 'CLABE •••• ' || right(d, 4)); END IF;
  END LOOP;
  RETURN t;
END $$;
-- preview (counts)
SELECT count(*) FROM conversation_messages WHERE direction='IN' AND text IS DISTINCT FROM pg_temp.mask_clabes(text);
SELECT status, count(*) FROM backend_outbox WHERE kind='MESSAGE_MIRROR'
  AND payload->>'text' IS DISTINCT FROM pg_temp.mask_clabes(payload->>'text') GROUP BY status;
UPDATE conversation_messages SET text = pg_temp.mask_clabes(text)
 WHERE direction='IN' AND text IS DISTINCT FROM pg_temp.mask_clabes(text);
UPDATE backend_outbox SET payload = jsonb_set(payload,'{text}',to_jsonb(pg_temp.mask_clabes(payload->>'text')))
 WHERE kind='MESSAGE_MIRROR' AND status <> 'DONE' AND payload ? 'text'
   AND payload->>'text' IS DISTINCT FROM pg_temp.mask_clabes(payload->>'text');
COMMIT;
