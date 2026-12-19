// Invoice persistence: a JSON file on disk, so a server restart does not
// clear unpaid or paid-but-unredeemed invoices. Zero dependencies.
// Override the location with ORBITPAY_STORE. Production would swap this
// for a real database; the load/save shape stays the same.
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';

export const DEFAULT_STORE = process.env.ORBITPAY_STORE || new URL('../data/invoices.json', import.meta.url).pathname;

export function loadInvoices(path = DEFAULT_STORE) {
  try {
    const rows = JSON.parse(readFileSync(path, 'utf8'));
    if (!Array.isArray(rows)) return new Map();
    return new Map(rows.filter((r) => r && r.id).map((r) => [r.id, r]));
  } catch {
    return new Map(); // first run, or unreadable file: start empty, never crash
  }
}

export function saveInvoices(invoices, path = DEFAULT_STORE) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify([...invoices.values()], null, 2));
  renameSync(tmp, path); // atomic on the same filesystem: no half-written store
}
