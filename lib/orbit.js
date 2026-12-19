// OrbitPay core logic — zero dependencies, Node >= 18 (global fetch).
import { randomBytes } from 'node:crypto';

export const HORIZON = process.env.HORIZON_URL || 'https://horizon-testnet.stellar.org';
export const NETWORK = process.env.STELLAR_NETWORK || 'testnet';

// Demo receiving account (testnet). Override with ORBITPAY_DESTINATION.
// This is a public testnet address only — never put a secret key in this app.
export const DEFAULT_DESTINATION =
  process.env.ORBITPAY_DESTINATION || 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';

const ACCOUNT_RE = /^G[A-Z2-7]{55}$/;
export const isAccountId = (s) => typeof s === 'string' && ACCOUNT_RE.test(s.trim());

export function validAmount(x) {
  const n = Number(x);
  return Number.isFinite(n) && n > 0 && n <= 100000 && Math.round(n * 1e7) / 1e7 === n;
}
export const fmtXlm = (x) => Number(x).toFixed(7).replace(/0+$/, '').replace(/\.$/, '.0');

// Supported invoice assets. XLM is native; USDC uses Circle's issuer for the
// configured network (override with USDC_ISSUER). Any other issued asset can
// be passed as { code, issuer } and is validated the same way.
export const USDC_ISSUER = process.env.USDC_ISSUER || (NETWORK === 'public'
  ? 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'
  : 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5');
const ASSET_CODE_RE = /^[A-Za-z0-9]{1,12}$/;
export function resolveAsset(asset = 'XLM') {
  if (typeof asset === 'string') {
    const code = asset.trim().toUpperCase();
    if (code === 'XLM') return { code: 'XLM', issuer: null, native: true };
    if (code === 'USDC') return { code: 'USDC', issuer: USDC_ISSUER, native: false };
    throw new Error(`unsupported asset "${asset}" (use XLM, USDC, or {code, issuer})`);
  }
  if (asset && asset.native === true && (asset.code || '').toUpperCase() === 'XLM') return { code: 'XLM', issuer: null, native: true };
  if (asset && ASSET_CODE_RE.test(asset.code || '') && isAccountId(asset.issuer || '')) {
    return { code: asset.code.toUpperCase(), issuer: asset.issuer, native: false };
  }
  throw new Error('asset must be XLM, USDC, or {code, issuer} with a valid issuer account');
}

export function makeMemo() {
  // Stellar text memos cap at 28 bytes.
  return 'ORBIT-' + randomBytes(6).toString('hex').toUpperCase();
}

// SEP-7 payment URI: any Stellar wallet can open this to pre-fill the payment.
export function sep7Uri({ destination, amount, memo, asset, msg = 'OrbitPay invoice' }) {
  const a = resolveAsset(asset || 'XLM');
  const q = new URLSearchParams({
    destination, amount: fmtXlm(amount), memo, memo_type: 'MEMO_TEXT', msg,
  });
  if (!a.native) { q.set('asset_code', a.code); q.set('asset_issuer', a.issuer); }
  return `web+stellar:pay?${q.toString()}`;
}

// Paid services an agent can buy, with fixed catalog prices. The server sets
// the price: an agent cannot unlock a paid endpoint by naming its own amount.
// The endpoint unlocks only for a paid invoice naming that exact service,
// and each paid invoice redeems exactly once (one payment, one call).
export const SERVICES = [
  { id: 'ledger-brief', path: '/api/premium/ledger-brief', assets: ['XLM', 'USDC'],
    prices: { XLM: '1', USDC: '0.1' },
    description: 'Live Stellar ledger brief (latest ledger, tx count, base fee)' },
  { id: 'account-brief', path: '/api/premium/account-brief', assets: ['XLM', 'USDC'],
    prices: { XLM: '2', USDC: '0.2' },
    description: 'Balances + sequence brief for any Stellar account (?account=G...)' },
];
export const serviceById = (id) => SERVICES.find((x) => x.id === id) || null;

// Machine-readable payment requirements for a 402 response, x402-style:
// an agent that hits a paid endpoint with no invoice learns, from the
// response alone, exactly what to pay, in which assets, to whom, and how
// to get an invoice (the memo is per-invoice, so payment starts there).
// Honest scope: this mirrors the x402 `accepts` shape; settlement is a
// plain Stellar payment verified via Horizon, not an x402 facilitator.
export function paymentRequirements(serviceId, destination = DEFAULT_DESTINATION) {
  const svc = serviceById(serviceId);
  if (!svc) throw new Error(`unknown paid service "${serviceId}"`);
  return {
    x402Style: true,
    resource: svc.path,
    description: svc.description,
    accepts: Object.entries(svc.prices).map(([code, price]) => {
      const a = resolveAsset(code);
      return {
        scheme: 'exact',
        network: `stellar:${NETWORK}`,
        asset: a.code,
        assetIssuer: a.issuer,
        amount: fmtXlm(price),
        payTo: destination,
        memoRequired: true,
        maxTimeoutSeconds: 30 * 60,
      };
    }),
    howToPay: {
      step1: `POST /api/invoices {"service":"${svc.id}","asset":"XLM"} (or "USDC")`,
      step2: 'pay the invoice amount to payTo on Stellar with the exact invoice memo (or open its SEP-7 payUri)',
      step3: `retry ${svc.path}?invoice=<invoice id> — one payment buys one call`,
    },
  };
}

export function createInvoice({ service = 'api-call', amount, asset = 'XLM', destination = DEFAULT_DESTINATION } = {}) {
  if (!isAccountId(destination)) throw new Error('invalid Stellar destination account');
  const a = resolveAsset(asset);
  const svc = serviceById(service);
  if (svc) {
    const price = svc.prices[a.code];
    if (!price) throw new Error(`service "${svc.id}" is not priced in ${a.code} (use ${Object.keys(svc.prices).join(' or ')})`);
    if (amount !== undefined && Number(amount) !== Number(price)) {
      throw new Error(`service "${svc.id}" costs ${price} ${a.code} per call; amount is set by the catalog, not the buyer`);
    }
    amount = price;
  } else if (amount === undefined) {
    amount = 1;
  }
  if (!validAmount(amount)) throw new Error('amount must be a positive amount (max 7 decimals)');
  const memo = makeMemo();
  const now = Date.now();
  return {
    id: memo, service: String(service).slice(0, 60), amount: fmtXlm(amount),
    asset: a.code, assetIssuer: a.issuer, destination, memo, network: NETWORK,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 30 * 60 * 1000).toISOString(),
    payUri: sep7Uri({ destination, amount, memo, asset: a }),
    status: 'unpaid', redeemedAt: null,
  };
}

// One payment buys one call. redeem() marks a paid invoice spent; a second
// unlock attempt with the same invoice must be refused by the caller.
export function redeem(invoice, now = new Date()) {
  if (invoice.status !== 'paid') throw new Error('only a paid invoice can be redeemed');
  if (invoice.redeemedAt) throw new Error('invoice already redeemed (one payment, one call)');
  return { ...invoice, redeemedAt: now.toISOString() };
}

async function horizon(path) {
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(HORIZON + path, { headers: { accept: 'application/json' } });
      if (!r.ok) throw new Error(`Horizon ${r.status} for ${path}`);
      return await r.json();
    } catch (e) { last = e; await new Promise((s) => setTimeout(s, 600 * (i + 1))); }
  }
  throw last;
}

export async function networkStats() {
  const ledgers = await horizon('/ledgers?order=desc&limit=1');
  const l = ledgers._embedded.records[0];
  return {
    network: NETWORK, horizon: HORIZON, latestLedger: l.sequence,
    closedAt: l.closed_at, successfulTransactions: l.successful_transaction_count,
    baseFeeStroops: l.base_fee_in_stroops,
  };
}

export async function accountInfo(id) {
  if (!isAccountId(id)) throw new Error('invalid Stellar account id');
  const a = await horizon(`/accounts/${id}`);
  return {
    id: a.id, sequence: a.sequence,
    balances: a.balances.map((b) => ({
      asset: b.asset_type === 'native' ? 'XLM' : `${b.asset_code}:${b.asset_issuer}`,
      balance: b.balance,
    })),
  };
}

// A payment counts only if a successful transaction to the invoice destination
// carries the exact memo and an operation paying at least the invoice amount.
export function matchPayment(invoice, tx, operations) {
  if (!tx || tx.successful !== true || tx.memo !== invoice.memo) return null;
  const wantNative = !invoice.assetIssuer; // XLM invoices carry no issuer
  const op = (operations || []).find((o) =>
    (o.type === 'payment' || o.type === 'create_account') &&
    (o.to === invoice.destination || o.account === invoice.destination) &&
    Number(o.amount || o.starting_balance || 0) >= Number(invoice.amount) &&
    (wantNative
      ? (o.asset_type === 'native' || o.type === 'create_account')
      : (o.type === 'payment' && o.asset_code === invoice.asset && o.asset_issuer === invoice.assetIssuer)));
  return op ? { txHash: tx.hash, ledger: tx.ledger, paidAmount: op.amount || op.starting_balance, from: op.from || op.funder } : null;
}

export async function checkInvoice(invoice) {
  const txs = await horizon(`/accounts/${invoice.destination}/transactions?order=desc&limit=50`);
  for (const tx of txs._embedded.records) {
    if (tx.memo !== invoice.memo || !tx.successful) continue;
    const ops = await horizon(`/transactions/${tx.hash}/operations?limit=50`);
    const hit = matchPayment(invoice, tx, ops._embedded.records);
    if (hit) return { ...invoice, status: 'paid', payment: hit };
  }
  const expired = Date.now() > Date.parse(invoice.expiresAt);
  return { ...invoice, status: expired ? 'expired' : 'unpaid' };
}

export async function verifyTx(hash) {
  if (!/^[0-9a-f]{64}$/i.test(hash || '')) throw new Error('tx hash must be 64 hex chars');
  const tx = await horizon(`/transactions/${hash}`);
  const ops = await horizon(`/transactions/${hash}/operations?limit=50`);
  return {
    hash: tx.hash, successful: tx.successful, ledger: tx.ledger,
    createdAt: tx.created_at, memo: tx.memo || null, feeChargedStroops: tx.fee_charged,
    operations: ops._embedded.records.map((o) => ({
      type: o.type, from: o.from || o.funder || null, to: o.to || o.account || null,
      amount: o.amount || o.starting_balance || null,
      asset: o.asset_type === 'native' ? 'XLM' : (o.asset_code || null),
    })),
    explorer: `https://stellar.expert/explorer/${NETWORK}/tx/${tx.hash}`,
  };
}
