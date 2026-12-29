import assert from 'node:assert/strict';
export async function requirementWrites(c, http) {
  const ads = '/job-ads';
  const draft = {
    title: 'Warehouse Driver',
    category: 'Logistics',
    city: 'Berlin',
    country: 'Germany',
    description: 'Synthetic job',
    currency: 'EUR',
    status: 'PUBLISHED',
    requiredDocumentTypeIds: ['term'],
  };
  await http('reader', 'POST', ads, 403, draft);
  await http('admin', 'POST', ads, 403, { ...draft, tenantId: 'B' });
  await http('admin', 'POST', ads, 400, { ...draft, requiredDocumentTypeIds: ['missing'] });
  const created = await http('admin', 'POST', ads, 201, draft);
  assert.equal(created.tenantId, 'A');
  assert.equal(created.createdById, 'admin');
  assert.equal(created.slug, 'warehouse-driver');
  const item = ads + '/' + created.id;
  const types = async (id) =>
    (
      await c.query('SELECT "documentTypeId" FROM document_requirement_refs WHERE "sourceId"=$1', [id])
    ).rows.map((r) => r.documentTypeId);
  assert.deepEqual(await types(created.id), ['term']);
  await http('other', 'PATCH', item, 404, { city: 'elsewhere' });
  await http('other', 'DELETE', item, 404);
  await http('alice', 'PATCH', item, 403, { tenantId: 'B' });
  await http('admin', 'PATCH', item, 400, { requiredDocumentTypeIds: ['missing'] });
  assert.deepEqual(await types(created.id), ['term']);
  const edited = await http('admin', 'PATCH', item, 200, { city: 'Bonn' });
  assert.equal(edited.city, 'Bonn');
  assert.equal(edited.status, 'PUBLISHED');
  assert.equal(edited.currency, 'EUR');
  assert.deepEqual(await types(created.id), ['term']);
  await http('admin', 'PATCH', item, 200, { requiredDocumentTypeIds: [] });
  assert.deepEqual(await types(created.id), []);
  await http('admin', 'DELETE', item, 200);
  await http('admin', 'PATCH', item, 404, { city: 'Gone' });
  const job = '/settings/job-types',
    stage = '/settings/workflow-stages';
  const type = { name: 'AO Job', requiredDocuments: ['Termination test'] };
  const template = { name: 'AO Stage', requirementDocumentTypeIds: ['term'] };
  await http('admin', 'POST', job, 403, type);
  await http('admin', 'POST', stage, 403, template);
  await c.query(
    `INSERT INTO platform_admins(id,"userId",level) VALUES('template-operator','admin','OPERATOR')`,
  );
  try {
    for (const [path, body] of [
      [job, type],
      [stage, template],
    ]) {
      const added = await http('admin', 'POST', path, 201, body);
      const resource = path + '/' + added.id;
      assert.deepEqual(await types(added.id), ['term']);
      if (path === job) assert.deepEqual(added.requiredDocumentTypeIds, ['term']);
      await http('other', 'PATCH', resource, 403, { name: 'forbidden' });
      const changed = await http('admin', 'PATCH', resource, 200, { name: body.name + ' 2' });
      assert.equal(changed.name, body.name + ' 2');
      assert.deepEqual(await types(added.id), ['term']);
      await http(
        'admin',
        'PATCH',
        resource,
        200,
        path === job ? { requiredDocumentTypeIds: [] } : { requirementDocumentTypeIds: [] },
      );
      assert.deepEqual(await types(added.id), []);
      if (path === stage) {
        await http('admin', 'DELETE', resource, 403);
        await c.query(`UPDATE platform_admins SET level='SUPER' WHERE id='template-operator'`);
      }
      await http('admin', 'DELETE', resource, 200);
      if (path === job)
        assert.ok(
          (await c.query('SELECT "deletedAt" FROM job_types WHERE id=$1', [added.id])).rows[0].deletedAt,
        );
      else
        assert.equal(
          (await c.query('SELECT "isActive" FROM stage_templates WHERE id=$1', [added.id])).rows[0].isActive,
          false,
        );
    }
  } finally {
    await c.query("DELETE FROM platform_admins WHERE id='template-operator'");
  }
  return { jobAds: 3, jobTypes: 3, stageTemplates: 3 };
}
