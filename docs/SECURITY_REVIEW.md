# Security review (self-review, incomplete)
Done: webhook HMAC on raw body, constant-time; delivery dedupe; session ids hashed; CSRF on mutations; SEP-53 single-use challenges with atomic burn; chain re-read before payouts; AI isolated from payout code; untrusted text escaped in comments; prompt data tagged and defanged; no secrets in repo.
Added: GitHub login uses PKCE and an HMAC-signed, short-lived, browser-bound state cookie, refuses redirects off-site, and sets the admin flag from config on every login; the GitHub client validates every path segment before building a URL and refreshes installation tokens on 401; AI review output cannot stand as "likely meets" when it reports an injection attempt (enforced in code, not only in the prompt); review calls are capped per PR and per repository per day; secrets scan (gitleaks) and `pnpm audit` run in CI; actions are pinned by SHA.
Open: contract has had no external audit; admin can upgrade code (needs multisig before mainnet); relayer key custody; rate limits only on a few routes; no secret scanning or dependency audit in CI yet; per-user rate limits missing.

## Web response headers

Set for every route by `apps/web/security-headers.mjs` (via `next.config.mjs`):

| Header | Value | Why |
|---|---|---|
| `Content-Security-Policy-Report-Only` (or `Content-Security-Policy` when `CSP_MODE=enforce`) | `default-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`, `connect-src 'self'`, no `unsafe-eval`, `report-uri` when `CSP_REPORT_URI` is set | Limits script injection and framing of the funding page |
| `X-Frame-Options` | `DENY` | Clickjacking for older browsers |
| `X-Content-Type-Options` | `nosniff` | MIME sniffing |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | Limits leaks to other sites |
| `Permissions-Policy` | camera, microphone, geolocation, payment, usb denied | No device access is needed |
| `Cross-Origin-Opener-Policy` | `same-origin` | Isolates the window from cross-origin openers |
| `Strict-Transport-Security` | one year, production only | HTTPS once a browser has seen the site |

`/fund/*` and `/admin/*` also send `Cache-Control: no-store` and `Referrer-Policy: no-referrer`, because their URLs carry one-time identifiers.

**Observation period.** The policy ships report-only. Before setting `CSP_MODE=enforce`, collect violation reports from `CSP_REPORT_URI` for at least one release cycle, including the fake-wallet flows, and fix or allow every legitimate report. Scripts are allowed only with a per-request nonce, set by `apps/web/src/middleware.ts`. The nonce is fresh on every response, and Next.js applies it to its own inline scripts. Styles keep `'unsafe-inline'`, because Next.js emits inline style attributes that cannot carry a nonce.

**Not yet covered.** A `report-uri` endpoint is not implemented in this repository, so reports go wherever `CSP_REPORT_URI` points. The Playwright tests in `e2e/tests/security-headers.spec.ts` check headers per route class. They do not yet drive the fake-wallet flows with the policy enforced, so that check is still a manual step before enforcing.
