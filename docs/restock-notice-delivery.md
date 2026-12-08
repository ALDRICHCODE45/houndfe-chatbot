# Restock notice delivery (S28, S29, S29a)

How the bot delivers the team's restock estimate («Dio un estimado de
reposición») to the customer and why a notice may not go out.

## Claim collision check

`PostgresRestockClaimCollisionsStore` runs inside the claim transaction. It was
added (T4d10a) to keep the notice off a conversation with a genuinely active
conflicting flow. Its allowlist also held every ordinary stored key, so a
customer with a cart, a checkout draft, an order, an appointment or an ended
handoff never got the notice (live F3, S-000013).

It now holds only for:

- an open legacy human request (`pendingHumanRequest`, durable legacy markers);
- a live human session (`handoff.mode === 'HUMAN'`) or an unreadable handoff;
- a present shipping/receipt collision marker (`receiptAmountPointer`,
  `shippingApproval`, when not null);
- the RESTOCK reservation for the topic missing, or a malformed bag.

The cart, checkout draft, placed sale, scheduling, ended handoff, agent history
and any other key are ignored. Separately, the coordinator keeps a HUMAN
conversation pending before the claim (S7).

## Logs

The poller writes one sanitized line per outcome (`RestockApplicationPoller`).
It shows the masked sender `wa:…1234` and a fingerprinted request
`req#xxxxxxxx`, never customer text:

- `restock notice sent: …`: Meta accepted the notice.
- `restock notice held: reason=<r> … retry=yes`: a transient hold that will
  be retried. Logged once per reason while it repeats.
- `restock notice not sent: reason=<r> … retry=no`: a final no-send outcome,
  e.g. `stale` (expired decision ACKed), `send_failed`, `context_missing`,
  `policy_hold`.
- `restock notice dropped: reason=<r>`: the poller stopped watching, e.g.
  `send_window_closed`, `watch_expired`, `max_polls`, `coordinator_error`.
- `restock notice enqueue refused: reason=<r>`: `not_started`, `stopped`,
  `invalid_identity`, `duplicate`, `capacity`, `clock_invalid`.
- `restock notice sent but not finished: reason=…`: sent, but the local
  acceptance/ACK step held.

## Retries

The poller retries only holds that happen before the claim and change nothing
durable: a context/decision read failure, an unparsable decision, a preparation
or claim hold (collision, lock, or provider window not yet provable). Retries
are spaced 30 s apart and stop at the decision's `applyBefore`. After
`SEND_STARTED`, nothing is retried: the ledger forbids a second send, and a
rejected Meta send stays `send_failed`. Poller capacity (100) counts only
active jobs.

## Boot recovery

5 s after bootstrap, the runtime re-enqueues ACTIVE RESTOCK reservations that
were recorded in the last 24 h and have no application ledger row or only a
`PENDING_DELIVERY` one (at most 100). Started or finished applications are
never listed. Each enqueued job is revalidated by the coordinator, and the
claim/ledger keep a single send.

## Requested quantity (S28)

When the customer stated a count («quisiera 2»: `statedQuantity` 2–999 on the
consent path or on `registerAccepted`), the intake sends it as
`requestedQuantity`. Otherwise it sends null. The model's digest quantity is
ignored. The backend echoes it in the frozen snapshot, and `bindsIntake` still
compares it exactly.
