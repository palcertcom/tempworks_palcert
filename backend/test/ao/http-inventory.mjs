// Static review aid. A path match does not prove correctness or activation.
// Include every conventional controller declaration, even if unmounted.
// Keep the recovery build and company-tools command multiplexer separate.
import ts from 'typescript';
import { readdirSync, readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
const conventional = [],
  qualified = [];
const methods = new Set(['Post', 'Patch', 'Put', 'Delete']);
function decorators(node) {
  return (ts.getDecorators(node) ?? []).map((d) => d.expression).filter(ts.isCallExpression);
}
function paths(d) {
  const a = d.arguments[0];
  if (!a) return [''];
  const values = ts.isArrayLiteralExpression(a) ? a.elements : [a];
  return values.map((v) => {
    assert(ts.isStringLiteralLike(v), 'dynamic Nest path requires review');
    return v.text;
  });
}
function scan(path, out) {
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
  for (const cls of source.statements.filter(ts.isClassDeclaration)) {
    const prefix = decorators(cls).find((d) => d.expression.getText(source) === 'Controller');
    if (!prefix) continue;
    for (const method of cls.members.filter(ts.isMethodDeclaration)) {
      for (const d of decorators(method)) {
        const verb = d.expression.getText(source);
        if (!methods.has(verb)) continue;
        for (const group of paths(prefix))
          for (const route of paths(d)) {
            const full =
              '/' +
              [group, route]
                .filter(Boolean)
                .join('/')
                .replace(/^\/+|\/+$/g, '');
            const key = verb.toUpperCase() + ' ' + full.replace(/:[\w-]+/g, ':id');
            out.push({
              group,
              verb: verb.toUpperCase(),
              path: full,
              key,
              file: path,
              line: source.getLineAndCharacterOfPosition(method.getStart(source)).line + 1,
              handler: cls.name.text + '.' + method.name.getText(source),
            });
          }
      }
    }
  }
}
for (const f of readdirSync('src', { recursive: true }).sort())
  if (f.endsWith('.controller.ts') && !f.startsWith('ao/')) scan('src/' + f, conventional);
for (const f of ['application', 'attendance', 'workflow', 'write-routes', 'inbox-routes', 'calendar-routes', 'operations-routes', 'settings-routes', 'requirement-routes', 'fleet-routes', 'report-routes', 'history-routes', 'contract-routes', 'document-routes', 'money-routes', 'staff-routes', 'permit-routes', 'agency-routes', 'pipeline-routes', 'move-routes', 'applicant-routes', 'conversion-routes', 'draft-routes', 'account-routes', 'tenant-routes', 'role-routes', 'directory-routes', 'broadcast-routes', 'locks-routes', 'backup-routes', 'recycle-routes', 'company-routes'])
  scan('src/ao/' + f + '.ts', qualified);
const map = new Map(qualified.map((item) => [item.key, item]));
assert.equal(map.size, qualified.length);
const restricted = new Map([
  ['POST /agencies/bulk-assign-unassigned-tenant','إسناد جماعي يغيّر ملكية السجلات التاريخية، محظور بموجب [تعليمات المشروع](../../../AGENTS.md)'],
  ['POST /backup/:id/restore','استعادة قاعدة البيانات تتطلب قاعدة جديدة معزولة وفق AO‑1 `9.8'],
  ['POST /recycle-bin/cleanup/execute','التنظيف الشامل لقاعدة البيانات محظور في AO‑1 `9.8'],
  ['POST /workflows/assign-employee','مسار التوظيف مخصص للمرشحين وفق [سياسة الخدمة](../../src/pipeline/pipeline.service.ts#L1494)'],
  ['PATCH /workflows/employee/:id/current-stage','مسار التوظيف مخصص للمرشحين وفق [سياسة الخدمة](../../src/pipeline/pipeline.service.ts#L1610)'],
]);
const routes = conventional.map((route) => ({ ...route, ao: map.get(route.key)?.handler ?? null, reason: restricted.get(route.key) ?? null }));
assert.deepEqual(routes.filter(r=>!r.ao).map(r=>r.key).sort(),[...restricted.keys()].sort(),'Review every change to the write boundary');

const summary = {};
for (const r of routes) {
  const group = (summary[r.group] ??= { total: 0, matched: 0, unmatched: 0 });
  group.total++;
  group[r.ao ? 'matched' : 'unmatched']++;
}
const unmatched = routes.filter((r) => !r.ao).length;
if (process.argv.includes('--markdown')) {
  const rows = [
    '# مسارات الطلبات في وضع AO‑1',
    '',
    'لإعادة إنتاج هذا الجدول من مجلد backend شغّل `node test/ao/http-inventory.mjs --markdown`.',
    '',
    'يقارن الفحص نوع الطلب ومساره بين تعريفات POST وPATCH وPUT وDELETE في ملفات المتحكمات المعتادة ومعالجات AO‑1 المباشرة. يتجاهل أسماء معاملات المسار.',
    '',
    'يقيس الجدول وجود معالج مباشر في الكود فقط. تشمل المسارات التصدير وطلبات الإدارة، ويبقى التنفيذ مشروطًا بصلاحيات المستخدم والمؤسسة وحالة السجل. لا يثبت العدّ النشر أو نجاح الاختبارات. لا يشمل مهام الخلفية أو إصدار التراجع.',
    '',
    'يتحقق [اختبار الحدود](./recycle-http.mjs) من رفض العمليات الخمس أدناه برمز 503. تظل الاستعادة الفردية مقيدة بصلاحية السجل الأصلي، ويُرفض الحذف الذي يتسبب في فقد سجلات مرتبطة. يستخدم [اختبار النسخ](./backup-http.mjs) بدائل محلية لعمليات التخزين والنسخ الخارجية.',
    '',
    '| المجموعة | الإجمالي | معالج مباشر | محظور |',
    '| --- | ---: | ---: | ---: |',
    ...Object.entries(summary).map(
      ([key, v]) => `| \`${key}\` | ${v.total} | ${v.matched} | ${v.unmatched} |`,
    ),
    `| **المجموع** | **${routes.length}** | **${routes.length - unmatched}** | **${unmatched}** |`,
    '',
    '## التفاصيل',
    '',
    '| الطلب | التعريف الأصلي | معالج AO‑1 المباشر |',
    '| --- | --- | --- |',
  ];
  const link = (r) => `[\`${r.handler}\`](../../${r.file}#L${r.line})`;
  for (const r of routes) {
    rows.push(`| \`${r.verb} ${r.path}\` | ${link(r)} | ${r.ao ? link(map.get(r.key)) : r.reason} |`);
  }
  console.log(rows.join('\n'));
} else
  console.log(
    JSON.stringify(
      {
        scope: 'Declared non-GET endpoints. Presence alone is not release approval.',
        total: routes.length,
        matched: routes.length - unmatched,
        unmatched,
        summary,
        additional: qualified.filter((q) => !routes.some((r) => r.key === q.key)),
        routes,
      },
      null,
      2,
    ),
  );
