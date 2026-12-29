// Only a caller in this process can provide generated clients. Ordinary
// execution (including preloaders and instrumented imports) always boots.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { RehearsalClients } from './startup';

const context = new AsyncLocalStorage<RehearsalClients>();
export function rehearsalClients() {
  return context.getStore();
}
export function withRehearsal<T>(clients: RehearsalClients, load: () => T): T {
  if (!process.send || !process.connected) throw Error('AO_REHEARSAL_IPC');
  return context.run(clients, load);
}
