import { AsyncLocalStorage } from 'node:async_hooks';
const current = new AsyncLocalStorage();
// Test process only. HTTP requests and the application outside the local
// rollback callback always receive the original read-only client.
export const inside = (tx, work) => current.run(tx, work);
export const fixtureReader = (reader) =>
  new Proxy(
    {},
    {
      get(_, k) {
        const source = current.getStore() ?? reader;
        const v = source[k];
        return typeof v === 'function' ? v.bind(source) : v;
      },
    },
  );
