import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickAccept, retryUrl } from '../examples/agent-client.mjs';
import { paymentRequirements } from '../lib/orbit.js';

test('agent client picks its asset from the 402 requirements', () => {
  const req = paymentRequirements('ledger-brief');
  assert.equal(pickAccept(req, 'XLM').amount, '1.0');
  assert.equal(pickAccept(req, 'usdc').amount, '0.1');
  assert.throws(() => pickAccept(req, 'BTC'), /no BTC option/);
  assert.throws(() => pickAccept(null, 'XLM'), /no XLM option/);
});

test('agent client builds the one-call retry url', () => {
  assert.equal(
    retryUrl('http://localhost:3000', '/api/premium/ledger-brief', 'ORBIT-ABC'),
    'http://localhost:3000/api/premium/ledger-brief?invoice=ORBIT-ABC',
  );
  assert.equal(
    retryUrl('http://localhost:3000', '/api/premium/account-brief', 'ORBIT-ABC', { account: 'GABC' }),
    'http://localhost:3000/api/premium/account-brief?invoice=ORBIT-ABC&account=GABC',
  );
});
