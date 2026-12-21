# OrbitPay: agents pay for API calls on Stellar, no account needed


AI agents can call APIs, but they cannot open accounts, pass card checks, or hold API keys issued to a human. OrbitPay lets any agent pay per call in XLM or USDC: the server issues an invoice, the agent pays it on Stellar, and the endpoint unlocks only after the payment is verified on-chain. No account, no card, no API key.

Built for **Stellar Hacks: Full Orbit**. Agent payments were one of Stellar's 2026 tracks. This is a working version of that idea.

## Screenshots

Real run on Stellar testnet, 21 Dec 2026. Home with live ledger and catalog price, invoice created with SEP-7 pay link, and the paid endpoint refusing an unpaid invoice with 402.

![OrbitPay home, live testnet ledger and catalog price](screenshots/01-home.png)

![Invoice created, unpaid, with SEP-7 pay link](screenshots/02-invoice-created.png)

![Paid endpoint returns 402 until the invoice is paid](screenshots/03-unpaid-402.png)

## How to run (one command, zero dependencies)

```bash
node server.js
# open http://localhost:3000
```

Requires Node >= 18. Nothing to install for the app itself.

## Agent client example

One script does the whole flow. It reads the catalog, checks the 402 payment terms, creates an invoice, then retries after the payment clears on-chain:

```bash
node server.js                     # terminal 1
node examples/agent-client.mjs     # terminal 2 (or: npm run agent)
```

The client never holds a secret key: it prints the exact payment and SEP-7 wallet link for the agent's own wallet, polls invoice status, and unlocks the paid endpoint with the on-chain proof attached. `WAIT_SECONDS=0` prints the invoice and exits; `SERVICE`, `ASSET` and `ORBITPAY_URL` select the call.

## How it works

1. `POST /api/invoices` `{ "service": "ledger-brief", "asset": "XLM" }` (or `"asset": "USDC"`) → invoice at the fixed catalog price (ledger-brief: 1 XLM / 0.1 USDC; account-brief: 2 XLM / 0.2 USDC, the buyer cannot name their own amount for a paid service) with a unique memo (`ORBIT-…`), a SEP-7 `web+stellar:pay` link any Stellar wallet can open (with `asset_code`/`asset_issuer` for non-native assets), and a 30-minute expiry. Invoices persist to `data/invoices.json` (override with `ORBITPAY_STORE`), so a restart does not clear them.
2. The agent (or human) pays the destination on Stellar with that exact memo.
3. `GET /api/invoices/:id/status` checks Horizon: a payment counts only if a **successful** transaction carries the exact memo and an operation paying at least the invoice amount in the exact invoice asset (native XLM, or the exact USDC code + issuer, a USDC payment never settles an XLM invoice and vice versa) to the destination.
4. Paid endpoints return **402 Payment Required** until an invoice for that exact service is paid, then unlock once with the on-chain payment proof attached, one payment buys one call, a redeemed invoice is refused on reuse:
   - `GET /api/premium/ledger-brief?invoice=<id>`: live ledger brief.
   - `GET /api/premium/account-brief?invoice=<id>&account=G...`: balances + sequence brief for any Stellar account.
   - `GET /api/services`: the paid-service catalog an agent can discover before buying, each service with its payment requirements. Every 402 response carries the same `paymentRequirements`, so an agent learns the price, assets and pay-to address from the refusal alone.

Extra endpoints: `GET /api/network` (live ledger stats from Horizon), `GET /api/account/:id` (balances), `POST /api/verify` `{ "txHash": "…" }` (verify any Stellar transaction, with explorer link).

## Proof it runs on Stellar (testnet)

A real end-to-end run on 2026-12-15: ephemeral Friendbot-funded accounts, 1 XLM invoice paid on testnet, OrbitPay verified it as `paid`.

- Tx: `c27c1a1510f75a76d7f5c2dab9bb90afb7f0b6dea8b0bc32321d317dd18509bc` (ledger 6256312)
- Explorer: https://stellar.expert/explorer/testnet/tx/c27c1a1510f75a76d7f5c2dab9bb90afb7f0b6dea8b0bc32321d317dd18509bc
- Details in [`proof.json`](./proof.json). Reproduce with `npm i @stellar/stellar-sdk && node scripts/testnet-proof.mjs` (testnet only, throwaway keys, never a real wallet).
- Third end-to-end run on 2026-12-17 (v3: catalog pricing + persistence + single-use redemption): underpay attempt refused (400), 402 before payment, 1 XLM paid at catalog price, 200 unlocked, second use of the same invoice refused (402 already redeemed). Tx `6f051e09b1d17c79fe1cfb4fcf8ec61d6167b8bde1f4c2d8d8ded28d73a86e16`: https://stellar.expert/explorer/testnet/tx/6f051e09b1d17c79fe1cfb4fcf8ec61d6167b8bde1f4c2d8d8ded28d73a86e16, details in [`proof-v3.json`](./proof-v3.json).
- Second end-to-end run on 2026-12-16 through the live HTTP API and the new `account-brief` endpoint: 402 before payment, 1 XLM paid on testnet, 200 unlocked with proof. Tx `600e49389d05c237ba34b4e6b0d5cb37aee9b376014d76552af92a4fece327b0` (ledger 6273565), https://stellar.expert/explorer/testnet/tx/600e49389d05c237ba34b4e6b0d5cb37aee9b376014d76552af92a4fece327b0, details in [`proof-account-brief.json`](./proof-account-brief.json).

## Tests

```bash
npm test   # 14 tests: invoice/SEP-7 shape, validation, XLM + USDC payment-matching, catalog pricing, single-use redemption, store persistence, 402 payment requirements
```

## Config (environment, no secrets)

| Var | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `HORIZON_URL` | `https://horizon-testnet.stellar.org` | Horizon endpoint (point at mainnet Horizon to go live) |
| `STELLAR_NETWORK` | `testnet` | Label + explorer network |
| `ORBITPAY_DESTINATION` | demo testnet account | Receiving account for invoices |
| `USDC_ISSUER` | Circle issuer for the network | Issuer used for USDC invoices |
| `ORBITPAY_STORE` | `data/invoices.json` | Where invoices persist across restarts |

## Honest status / what's mocked

- Working: XLM + USDC invoices at fixed catalog prices (buyer cannot underpay by naming an amount), SEP-7 links, on-chain payment verification against live Horizon, two paid endpoints with per-service 402 unlock and single-use redemption, invoices persisted to disk across restarts, service catalog, machine-readable x402-style 402 payment requirements (`accepts`: scheme, network, asset + issuer, amount, payTo, memo required, settlement is a plain Stellar payment verified via Horizon, not an x402 facilitator), tx verifier, web UI, agent client example, 14 tests, three testnet proofs.
- Demo-grade: invoice persistence is a JSON file, not a database; paid payloads are live-ledger and account briefs. Production would add a database and webhook delivery. USDC settlement is implemented and unit-tested (exact code + issuer matching); the live testnet proofs so far are XLM.
- No secret keys anywhere in this repo; the app only reads the chain and issues invoices.

## Who it's for

API providers who want to sell to agents without building billing first. Agent builders who need a cheap way to pay per call, about 100 stroops base fee, with proof anyone can check.
