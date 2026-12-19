// OrbitPay agent client example — the full pay-per-call flow in one script.
//
//   node server.js                          # terminal 1: the API provider
//   node examples/agent-client.mjs          # terminal 2: the buying agent
//
// The agent needs no account, card, or API key. It discovers the catalog,
// hits a paid endpoint, reads the machine-readable 402 payment
// requirements, creates an invoice, and — once the invoice is paid on
// Stellar — retries and gets the payload with on-chain proof attached.
//
// Paying is deliberately left to the agent's own wallet: this script never
// holds a secret key. It prints the exact payment to make (and the SEP-7
// link any Stellar wallet can open), then polls until the payment lands.
// Set WAIT_SECONDS=0 to print the invoice and exit instead of polling.
//
// Env: ORBITPAY_URL (default http://localhost:3000), SERVICE
// (default ledger-brief), ASSET (default XLM), WAIT_SECONDS (default 120).

const BASE = (process.env.ORBITPAY_URL || 'http://localhost:3000').replace(/\/$/, '');
const SERVICE = process.env.SERVICE || 'ledger-brief';
const ASSET = (process.env.ASSET || 'XLM').toUpperCase();
const WAIT_SECONDS = Number(process.env.WAIT_SECONDS ?? 120);

// Pick the payment option this agent can settle from a 402 response.
export function pickAccept(paymentRequirements, asset = 'XLM') {
  const accepts = paymentRequirements?.accepts || [];
  const hit = accepts.find((a) => a.asset === String(asset).toUpperCase());
  if (!hit) {
    throw new Error(`no ${asset} option offered (offered: ${accepts.map((a) => a.asset).join(', ') || 'none'})`);
  }
  return hit;
}

// The retry URL that redeems a paid invoice exactly once.
export function retryUrl(base, resource, invoiceId, extra = {}) {
  const url = new URL(resource, base);
  url.searchParams.set('invoice', invoiceId);
  for (const [k, v] of Object.entries(extra)) if (v) url.searchParams.set(k, v);
  return url.toString();
}

async function call(path, options) {
  const res = await fetch(BASE + path, options);
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

const sleep = (ms) => new Promise((s) => setTimeout(s, ms));

export async function run() {
  // 1. Discover what is for sale and what each call costs.
  const catalog = await call('/api/services');
  const service = (catalog.body.services || []).find((s) => s.id === SERVICE);
  if (!service) throw new Error(`unknown service "${SERVICE}" — see GET /api/services`);
  console.log(`service: ${service.id} — ${service.description}`);

  // 2. Call the paid endpoint with no invoice. The 402 refusal itself
  //    carries the full payment requirements, so no docs are needed.
  const refused = await call(service.path);
  if (refused.status !== 402) throw new Error(`expected 402, got ${refused.status}`);
  const accept = pickAccept(refused.body.paymentRequirements, ASSET);
  console.log(`402 payment required: ${accept.amount} ${accept.asset} on ${accept.network} to ${accept.payTo}`);

  // 3. Create an invoice at the catalog price. The memo is what ties the
  //    on-chain payment to this one call.
  const created = await call('/api/invoices', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ service: SERVICE, asset: ASSET }),
  });
  if (created.status !== 201) throw new Error(`invoice failed: ${JSON.stringify(created.body)}`);
  const invoice = created.body;
  if (invoice.amount !== accept.amount || invoice.destination !== accept.payTo) {
    throw new Error('invoice does not match the 402 requirements — refusing to pay');
  }
  console.log(`invoice ${invoice.id}: pay ${invoice.amount} ${invoice.asset} to ${invoice.destination}`);
  console.log(`memo (exact): ${invoice.memo}`);
  console.log(`wallet link: ${invoice.payUri}`);

  // 4. The agent pays from its own wallet (not shown — no keys here),
  //    then this client polls until OrbitPay verifies it on-chain.
  const deadline = Date.now() + WAIT_SECONDS * 1000;
  let status = invoice;
  while (status.status !== 'paid' && Date.now() < deadline) {
    await sleep(5000);
    status = (await call(`/api/invoices/${invoice.id}/status`)).body;
    console.log(`status: ${status.status}`);
  }
  if (status.status !== 'paid') {
    console.log('not paid yet. pay the invoice above, then retry:');
    console.log(`  GET ${retryUrl(BASE, service.path, invoice.id)}`);
    return { paid: false, invoice };
  }

  // 5. Retry the paid endpoint. One payment buys one call; the payload
  //    arrives with the on-chain payment proof attached.
  const retry = new URL(retryUrl(BASE, service.path, invoice.id));
  const unlocked = await call(retry.pathname + retry.search);
  if (unlocked.status !== 200) throw new Error(`unlock failed: ${JSON.stringify(unlocked.body)}`);
  console.log(`unlocked: ${unlocked.body.brief}`);
  console.log(`proof: tx ${unlocked.body.paidWith.txHash} (ledger ${unlocked.body.paidWith.ledger})`);
  return { paid: true, invoice, result: unlocked.body };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  run().catch((e) => { console.error(`agent-client: ${e.message}`); process.exit(1); });
}
