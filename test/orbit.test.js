import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInvoice, sep7Uri, validAmount, isAccountId, matchPayment, resolveAsset, redeem, SERVICES, paymentRequirements, USDC_ISSUER, DEFAULT_DESTINATION } from '../lib/orbit.js';
import { loadInvoices, saveInvoices } from '../lib/store.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('invoice has memo, expiry and SEP-7 pay link', () => {
  const inv = createInvoice({ service: 'ledger-brief' });
  assert.match(inv.memo, /^ORBIT-[0-9A-F]{12}$/);
  assert.ok(inv.memo.length <= 28);
  assert.equal(inv.amount, '1.0'); // catalog price, not buyer-named
  assert.ok(inv.payUri.startsWith('web+stellar:pay?'));
  assert.ok(decodeURIComponent(inv.payUri).includes(inv.memo));
  assert.equal(inv.status, 'unpaid');
});
test('rejects bad destination and bad amounts', () => {
  assert.throws(() => createInvoice({ destination: 'nope' }));
  assert.throws(() => createInvoice({ amount: 0 }));
  assert.throws(() => createInvoice({ amount: 1.12345678 }));
  assert.equal(validAmount(0.0000001), true);
  assert.equal(isAccountId(DEFAULT_DESTINATION), true);
});
test('sep7 uri carries destination, amount, memo', () => {
  const u = decodeURIComponent(sep7Uri({ destination: DEFAULT_DESTINATION, amount: 1, memo: 'ORBIT-X' }));
  assert.ok(u.includes(DEFAULT_DESTINATION) && u.includes('amount=1.0') && u.includes('ORBIT-X'));
});
test('payment matching requires memo, destination, amount, success', () => {
  const inv = createInvoice({ amount: 1 });
  const tx = { successful: true, memo: inv.memo, hash: 'abc', ledger: 1 };
  const ops = [{ type: 'payment', to: inv.destination, amount: '1.0000000', asset_type: 'native', from: 'GXXX' }];
  assert.equal(matchPayment(inv, tx, ops).txHash, 'abc');
  assert.equal(matchPayment(inv, { ...tx, memo: 'OTHER' }, ops), null);
  assert.equal(matchPayment(inv, tx, [{ ...ops[0], amount: '0.5' }]), null);
  assert.equal(matchPayment(inv, { ...tx, successful: false }, ops), null);
});

test('usdc invoice carries issuer and sep-7 asset params', () => {
  const inv = createInvoice({ service: 'account-brief', asset: 'USDC' });
  assert.equal(inv.amount, '0.2'); // catalog USDC price
  assert.equal(inv.asset, 'USDC');
  assert.equal(inv.assetIssuer, USDC_ISSUER);
  const uri = decodeURIComponent(inv.payUri);
  assert.ok(uri.includes('asset_code=USDC') && uri.includes(USDC_ISSUER));
  assert.equal(createInvoice({ amount: 1 }).assetIssuer, null);
  assert.throws(() => createInvoice({ asset: 'DOGE' }));
  assert.throws(() => resolveAsset({ code: 'USDC', issuer: 'nope' }));
});
test('usdc payment matching requires exact code and issuer', () => {
  const inv = createInvoice({ service: 'account-brief', asset: 'USDC' });
  const tx = { successful: true, memo: inv.memo, hash: 'def', ledger: 2 };
  const op = { type: 'payment', to: inv.destination, amount: '0.5000000', asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: USDC_ISSUER, from: 'GXXX' };
  assert.equal(matchPayment(inv, tx, [op]).txHash, 'def');
  assert.equal(matchPayment(inv, tx, [{ ...op, asset_issuer: DEFAULT_DESTINATION }]), null);
  assert.equal(matchPayment(inv, tx, [{ ...op, asset_type: 'native', asset_code: undefined, asset_issuer: undefined }]), null);
  // and an XLM invoice is not settled by a USDC payment
  const xlm = createInvoice({ amount: 0.5 });
  assert.equal(matchPayment(xlm, { ...tx, memo: xlm.memo }, [{ ...op, to: xlm.destination }]), null);
});
test('service catalog lists both paid endpoints', () => {
  assert.deepEqual(SERVICES.map((x) => x.id), ['ledger-brief', 'account-brief']);
  assert.ok(SERVICES.every((x) => x.assets.includes('USDC') && x.path.startsWith('/api/premium/')));
});

test('catalog pricing: buyer cannot name their own price for a paid service', () => {
  assert.equal(createInvoice({ service: 'ledger-brief', asset: 'USDC' }).amount, '0.1');
  assert.equal(createInvoice({ service: 'account-brief' }).amount, '2.0');
  assert.equal(createInvoice({ service: 'ledger-brief', amount: 1 }).amount, '1.0');
  assert.throws(() => createInvoice({ service: 'ledger-brief', amount: 0.0000001 }), /catalog/);
  assert.throws(() => createInvoice({ service: 'account-brief', amount: 0.5, asset: 'USDC' }), /catalog/);
  assert.ok(SERVICES.every((x) => x.prices.XLM && x.prices.USDC));
});
test('redemption is single-use: one payment, one call', () => {
  const inv = { ...createInvoice({ service: 'ledger-brief' }), status: 'paid' };
  const spent = redeem(inv);
  assert.ok(spent.redeemedAt);
  assert.throws(() => redeem(spent), /already redeemed/);
  assert.throws(() => redeem(createInvoice({ service: 'ledger-brief' })), /only a paid/);
});
test('invoice store survives a restart (save then load)', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'orbitpay-')), 'invoices.json');
  const inv = createInvoice({ service: 'ledger-brief' });
  saveInvoices(new Map([[inv.id, inv]]), path);
  const loaded = loadInvoices(path);
  assert.equal(loaded.get(inv.id).memo, inv.memo);
  assert.equal(loaded.get(inv.id).amount, '1.0');
  assert.equal(loadInvoices(join(tmpdir(), 'orbitpay-missing-xyz.json')).size, 0);
});

test('402 payment requirements are machine-readable for agents', () => {
  const r = paymentRequirements('ledger-brief');
  assert.equal(r.resource, '/api/premium/ledger-brief');
  assert.deepEqual(r.accepts.map((a) => [a.asset, a.amount]), [['XLM', '1.0'], ['USDC', '0.1']]);
  assert.ok(r.accepts.every((a) => a.scheme === 'exact' && a.network.startsWith('stellar:') && a.payTo === DEFAULT_DESTINATION && a.memoRequired));
  assert.equal(r.accepts[1].assetIssuer, USDC_ISSUER);
  assert.equal(r.accepts[0].assetIssuer, null);
  assert.match(r.howToPay.step1, /POST \/api\/invoices/);
  assert.throws(() => paymentRequirements('nope'), /unknown paid service/);
});
test('payment requirements match catalog prices for every service', () => {
  for (const svc of SERVICES) {
    const r = paymentRequirements(svc.id);
    for (const a of r.accepts) assert.equal(Number(a.amount), Number(svc.prices[a.asset]));
  }
});
