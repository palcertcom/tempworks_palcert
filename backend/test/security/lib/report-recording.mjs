// In-process report tests (doc 104): a Prisma client wrapper that records every
// raw statement a service runs, on the client itself or on the client of an
// interactive transaction, with the transaction it ran in.
//
// Since RP-D8 the report engines run their statements on the client of one
// `$transaction` (`inReportSnapshot`), so a wrapper that only sees the
// top-level client would see none of them.
//
//   calls[]  { kind: 'begin', tx, opts }                  a $transaction(fn, opts) started
//            { kind: 'tagged'|'unsafe'|'executeRaw'|'executeRawUnsafe', sql, tx }
//                                                         tx = null outside a transaction
//   onStatement(rec, db)  awaited after each statement returns; `db` is the raw
//                         client the statement ran on (the transaction's client
//                         inside one), for probes that are not recorded.
const KINDS = { $queryRaw: 'tagged', $queryRawUnsafe: 'unsafe', $executeRaw: 'executeRaw', $executeRawUnsafe: 'executeRawUnsafe' };

const textOf = (a0) => (typeof a0 === 'string' ? a0 : typeof a0?.sql === 'string' ? a0.sql : Array.isArray(a0) ? a0.join('?') : String(a0));

export function recordingPrisma(prisma, { onStatement } = {}) {
  const calls = [];
  let txSeq = 0;
  const wrap = (target, tx) => new Proxy(target, {
    get(t, prop) {
      if (Object.prototype.hasOwnProperty.call(KINDS, prop)) {
        return async (...a) => {
          const rec = { kind: KINDS[prop], sql: textOf(a[0]), tx };
          calls.push(rec);
          const out = await t[prop](...a);
          if (onStatement) await onStatement(rec, t);
          return out;
        };
      }
      if (prop === '$transaction' && tx === null) {
        return (fn, opts) => {
          if (typeof fn !== 'function') return t.$transaction(fn, opts);
          const id = ++txSeq;
          calls.push({ kind: 'begin', tx: id, opts });
          return t.$transaction((inner) => fn(wrap(inner, id)), opts);
        };
      }
      const v = Reflect.get(t, prop);
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
  return { client: wrap(prisma, null), calls };
}

/** The report statements (queries) among the recorded calls. */
export const queriesOf = (calls) => calls.filter((c) => c.kind === 'tagged' || c.kind === 'unsafe');
