import { inflateSync } from 'node:zlib';

const HELVETICA = { '0': 556, '1': 556, '2': 556, '3': 556, '4': 556, '5': 556, '6': 556, '7': 556, '8': 556, '9': 556, '.': 278, '-': 333 };
/** Text items of every PDF content stream: position, font size, text, and the width of a numeric text. */
function pdfItems(buf) {
  const s = buf.toString('latin1');
  const pages = [];
  for (const m of s.matchAll(/stream\r?\n/g)) {
    const start = m.index + m[0].length;
    let data;
    try { data = inflateSync(Buffer.from(s.slice(start, s.indexOf('endstream', start)), 'latin1')).toString('latin1'); } catch { continue; }
    const items = [];
    for (const bt of data.matchAll(/BT\s([\s\S]*?)\sET/g)) {
      const tm = bt[1].match(/([-\d.]+)\s+([-\d.]+)\s+Tm/);
      const tf = bt[1].match(/\/F\d+\s+([\d.]+)\s+Tf/);
      const tj = bt[1].match(/\[([^\]]*)\]\s*TJ/);
      if (!tm || !tf || !tj) continue;
      const parts = [...tj[1].matchAll(/<([0-9a-fA-F]*)>|(-?[\d.]+)/g)];
      const text = parts.filter((p) => p[1] !== undefined).map((p) => Buffer.from(p[1], 'hex').toString('latin1')).join('');
      const kern = parts.filter((p) => p[2] !== undefined).reduce((t, p) => t + Number(p[2]), 0);
      const size = Number(tf[1]);
      const numeric = /^[-0-9.]+$/.test(text);
      const width = numeric ? ([...text].reduce((t, c) => t + HELVETICA[c], 0) - kern) * size / 1000 : null;
      items.push({ x: Number(tm[1]), y: Number(tm[2]), size, text, width });
    }
    if (items.length) pages.push(items);
  }
  return pages;
}

/**
 * The table of a PDF export: the header label positions, then one row per
 * serial number with the text of each column (several pieces joined, in
 * reading order). A piece belongs to a column when it starts inside it; its
 * right edge must stay inside it too (`overflow` lists the ones that do not).
 */
export function pdfTable(buf, labels) {
  const rows = [];
  const overflow = [];
  for (const items of pdfItems(buf)) {
    const hx = labels.map((l) => items.find((it) => it.text === l)?.x);
    const sn = items.find((it) => it.text === '#');
    if (!sn || hx.some((x) => x === undefined)) continue;
    const colW = hx[1] - hx[0];
    const cell = (i) => ({ left: hx[i] - 0.05, right: hx[i] + colW - 6 + 0.05 });
    const anchors = items.filter((it) => Math.abs(it.x - sn.x) < 0.01 && /^\d+$/.test(it.text) && it.y < sn.y - 1);
    for (const a of anchors) {
      const row = { sn: Number(a.text), cells: labels.map(() => ''), pieces: labels.map(() => []) };
      for (const it of items) {
        if (it === a || Math.abs(it.y - a.y) > 7.5) continue;
        const i = labels.findIndex((_, k) => it.x >= cell(k).left && it.x < cell(k).right);
        if (i < 0) continue;
        row.pieces[i].push(it);
        if (it.width !== null && it.x + it.width > cell(i).right) overflow.push(`${it.text} (${labels[i]}): right edge ${(it.x + it.width).toFixed(2)} > ${cell(i).right.toFixed(2)}`);
      }
      row.pieces.forEach((p, i) => { row.cells[i] = p.sort((u, v) => v.y - u.y || u.x - v.x).map((it) => it.text).join(''); });
      row.rightEdge = row.pieces.map((p, i) => (p.length === 1 && p[0].width !== null ? { edge: p[0].x + p[0].width, want: cell(i).right - 0.05, size: p[0].size } : null));
      rows.push(row);
    }
  }
  rows.sort((u, v) => u.sn - v.sn);
  return { rows, overflow };
}
