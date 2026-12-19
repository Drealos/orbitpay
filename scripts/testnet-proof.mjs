// End-to-end testnet proof: ephemeral accounts only, no real funds, no user wallet.
// Funds a throwaway payer via Friendbot, pays an OrbitPay invoice on Stellar
// testnet, then verifies the unlock through OrbitPay's own matching logic.
// Writes proof.json (public keys + tx hash only, never secret keys).
// Needs: npm i @stellar/stellar-sdk   Run: node scripts/testnet-proof.mjs
import { writeFile } from 'node:fs/promises';
import * as Stellar from '@stellar/stellar-sdk';
import { createInvoice, checkInvoice } from '../lib/orbit.js';

const server = new Stellar.Horizon.Server('https://horizon-testnet.stellar.org');
const payer = Stellar.Keypair.random();
const receiver = Stellar.Keypair.random();
for (const kp of [payer, receiver]) {
  const r = await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
  if (!r.ok) throw new Error(`friendbot failed ${r.status}`);
}
console.log('funded payer', payer.publicKey(), '\nfunded receiver', receiver.publicKey());

const invoice = createInvoice({ service: 'ledger-brief', amount: 1, destination: receiver.publicKey() });
console.log('invoice', invoice.id, invoice.amount, 'XLM ->', invoice.destination);

const account = await server.loadAccount(payer.publicKey());
const tx = new Stellar.TransactionBuilder(account, {
  fee: Stellar.BASE_FEE, networkPassphrase: Stellar.Networks.TESTNET,
}).addOperation(Stellar.Operation.payment({
  destination: receiver.publicKey(), asset: Stellar.Asset.native(), amount: invoice.amount,
})).addMemo(Stellar.Memo.text(invoice.memo)).setTimeout(120).build();
tx.sign(payer);
let sent;
for (let i = 1; i <= 3; i++) {
  try { sent = await server.submitTransaction(tx); break; }
  catch (e) { console.log(`submit attempt ${i} failed: ${e.message}`); if (i === 3) throw e; }
}
console.log('paid, tx', sent.hash);

const checked = await checkInvoice(invoice);
console.log('orbitpay status:', checked.status, JSON.stringify(checked.payment));
if (checked.status !== 'paid') throw new Error('invoice did not verify as paid');

await writeFile(new URL('../proof.json', import.meta.url), JSON.stringify({
  network: 'testnet', invoiceId: invoice.id, amountXlm: invoice.amount,
  payer: payer.publicKey(), receiver: receiver.publicKey(),
  txHash: sent.hash, ledger: checked.payment.ledger,
  explorer: `https://stellar.expert/explorer/testnet/tx/${sent.hash}`,
  verifiedAt: new Date().toISOString(),
}, null, 2));
console.log('proof.json written');
