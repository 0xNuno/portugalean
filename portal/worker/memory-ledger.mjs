// The Ledger Durable Object over an in-memory storage, for tests and the local dev server.
import { Ledger } from './worker.js';

export function memoryLedger() {
  const store = new Map();
  const tick = () => new Promise((r) => setTimeout(r, 0)); // storage is asynchronous; so is this
  const storage = {
    get: async (k) => (await tick(), store.get(k)),
    put: async (k, v) => { await tick(); if (typeof k === 'object') for (const [a, b] of Object.entries(k)) store.set(a, b); else store.set(k, v); },
    delete: async (keys) => { await tick(); for (const k of [].concat(keys)) store.delete(k); },
    list: async ({ limit }) => (await tick(), new Map([...store].slice(0, limit))),
  };
  const book = new Ledger({ storage });
  return { store, binding: { idFromName: () => 'ledger', get: () => book } };
}
