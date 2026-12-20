# Dispute workflow

Disputes protect a bounty when the work, payout, or release decision is contested. The chain remains the source of truth; the AI review is advisory only.

## 1. Request

The GitHub issue participant comments `/bounty dispute <reason>` on the bounty issue. The API records a `REQUESTED` dispute with the reason and reporter, and the normal bounty card is refreshed. A request does not move funds and does not open an on-chain dispute yet.

## 2. Administrative review

An administrator reviews the request from `/admin`, including the bounty, related pull requests, review information, and the dispute age. The administrator may reject an invalid request with a note. Rejected disputes are terminal and the reporter is notified on GitHub.

For a valid request, the administrator connects the configured arbiter wallet and selects **Open on chain**. The API builds the transaction, but the arbiter signs it in the wallet. Once the indexer observes the event, the dispute becomes `OPENED_ONCHAIN`. Release and refund remain frozen while it is open.

## 3. Resolution

For an on-chain dispute, the administrator enters the winner address (when the winner share is greater than zero), the winner share in basis points, and a resolution note. The API validates the inputs and builds the resolution transaction. The arbiter signs it in the wallet; the API relays it. A zero winner share resolves in favour of the maintainer/refund side, while a positive share pays the selected winner according to the contract rules.

## 4. Confirmation

The indexer observes the resolution event and updates the dispute and bounty state. The bounty card and payout records are then refreshed. If relaying fails, the admin page reports the error and the transaction can be retried without treating an unconfirmed transaction as final.

## Safety rules

- Never treat an API response or AI recommendation as proof of a payout.
- Never store the arbiter secret key on the server; signing stays in the wallet.
- A requested or pending dispute must not release or refund the bounty.
- Only the indexed chain event is final.
