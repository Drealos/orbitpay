// OrbitPay — pay-per-call APIs for AI agents, settled on Stellar.
// Run: node server.js   (then open http://localhost:3000)
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createInvoice, checkInvoice, networkStats, accountInfo, verifyTx, redeem, SERVICES, paymentRequirements } from './lib/orbit.js';
import { loadInvoices, saveInvoices } from './lib/store.js';

const PORT = process.env.PORT || 3000;
// Invoices persist to disk (data/invoices.json, or ORBITPAY_STORE), so a
// restart does not clear unpaid or paid-but-unredeemed invoices.
const invoices = loadInvoices();
const persist = () => { try { saveInvoices(invoices); } catch (e) { console.error('invoice store save failed:', e.message); } };

const json = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body, null, 2));
};
const bodyOf = (req) => new Promise((resolve) => {
  let d = ''; req.on('data', (c) => { d += c; }); req.on('end', () => {
    try { resolve(d ? JSON.parse(d) : {}); } catch { resolve({}); }
  });
});

export const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/') {
      const html = await readFile(new URL('./public/index.html', import.meta.url));
      res.writeHead(200, { 'content-type': 'text/html' }); return res.end(html);
    }
    if (url.pathname === '/api/network') return json(res, 200, await networkStats());
    if (url.pathname === '/api/services') return json(res, 200, { services: SERVICES.map((x) => ({ ...x, paymentRequirements: paymentRequirements(x.id) })) });

    if (url.pathname === '/api/invoices' && req.method === 'POST') {
      const inv = createInvoice(await bodyOf(req));
      invoices.set(inv.id, inv); persist();
      return json(res, 201, inv);
    }
    const m = url.pathname.match(/^\/api\/invoices\/([\w-]+)\/status$/);
    if (m) {
      const inv = invoices.get(m[1]);
      if (!inv) return json(res, 404, { error: 'unknown invoice (create a new one)' });
      const checked = await checkInvoice(inv);
      invoices.set(inv.id, checked); persist();
      return json(res, 200, checked);
    }
    // Paid endpoints: 402 until an invoice for that exact service settles
    // on Stellar (XLM or USDC), then the payload unlocks with proof.
    const premium = url.pathname.match(/^\/api\/premium\/([\w-]+)$/);
    if (premium) {
      const service = premium[1];
      if (!SERVICES.some((x) => x.id === service)) return json(res, 404, { error: 'unknown paid service', services: SERVICES });
      const inv = invoices.get(url.searchParams.get('invoice') || '');
      if (!inv) return json(res, 402, { error: 'payment required', paymentRequirements: paymentRequirements(service) });
      if (inv.service !== service) return json(res, 402, { error: `invoice is for "${inv.service}", not "${service}"`, invoice: inv, paymentRequirements: paymentRequirements(service) });
      if (inv.redeemedAt) return json(res, 402, { error: 'invoice already redeemed (one payment, one call)', invoice: inv, paymentRequirements: paymentRequirements(service) });
      const checked = await checkInvoice(inv);
      invoices.set(inv.id, checked); persist();
      if (checked.status !== 'paid') return json(res, 402, { error: 'invoice not paid yet', invoice: checked, paymentRequirements: paymentRequirements(service) });
      // Build the payload first: a bad request (e.g. invalid account id)
      // must not burn the buyer's one paid call.
      let payload;
      if (service === 'account-brief') {
        const account = url.searchParams.get('account') || '';
        const info = await accountInfo(account); // throws on a bad id -> 400
        payload = {
          unlocked: true, service, paidWith: checked.payment, account: info,
          brief: `Account ${info.id} holds ${info.balances.map((b) => `${b.balance} ${b.asset}`).join(', ')} (sequence ${info.sequence}). Paid per call on Stellar, no account, no card, no API key.`,
        };
      } else {
        const stats = await networkStats();
        payload = {
          unlocked: true, service, paidWith: checked.payment,
          brief: `Stellar ${stats.network} is at ledger ${stats.latestLedger} (${stats.successfulTransactions} successful txs in it, base fee ${stats.baseFeeStroops} stroops). Payment verified on-chain, no account, no card, no API key.`,
        };
      }
      const spent = redeem(checked);
      invoices.set(inv.id, spent); persist();
      return json(res, 200, { ...payload, redeemedAt: spent.redeemedAt });
    }
    const a = url.pathname.match(/^\/api\/account\/(G[A-Z2-7]{55})$/);
    if (a) return json(res, 200, await accountInfo(a[1]));
    if (url.pathname === '/api/verify' && req.method === 'POST') {
      const { txHash } = await bodyOf(req);
      return json(res, 200, await verifyTx(txHash));
    }
    return json(res, 404, { error: 'not found' });
  } catch (e) { return json(res, 400, { error: String(e.message || e) }); }
});

if (import.meta.url === `file://${process.argv[1]}`) {
  server.listen(PORT, () => console.log(`OrbitPay on http://localhost:${PORT}`));
}
