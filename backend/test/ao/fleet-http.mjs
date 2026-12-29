import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export async function fleetWrites(c, http, ids, live, tokens) {
  const root = '/vehicles';
  const call = (verb, path, status, data, who = 'admin') => http(who, verb, root + path, status, data);
  const storage = live.app.get(require('../../dist/src/common/storage/storage.service').StorageService);
  const original = storage.uploadFile,
    uploads = [];
  storage.uploadFile = async (buffer, options) => {
    uploads.push(options.keyPrefix);
    return { url: options.keyPrefix + '/private.pdf' };
  };
  const file = async (path, status, who = 'admin', metadata = { documentType: 'PDF' }) => {
    const body = new FormData();
    for (const [k, v] of Object.entries(metadata)) body.append(k, v);
    body.append('file', new Blob(['%PDF-1.4\n%%EOF'], { type: 'application/pdf' }), 'test.pdf');
    const response = await fetch(live.origin + '/api/v1/vehicles' + path, {
      method: 'POST',
      body,
      headers: { Authorization: 'Bearer ' + tokens[who] },
    });
    const item = await response.json();
    assert.equal(response.status, status, path + ' ' + JSON.stringify(item).slice(0, 170));
    assert.ok(!JSON.stringify(item).includes('/private.pdf'));
    return item;
  };
  const type = '/maintenance/types',
    garage = '/workshops',
    records = '/maintenance/records';
  try {
    const draft = {
      type: 'Truck',
      registrationNumber: 'AO-01',
      make: 'Demo',
      model: 'Truck',
      agencyId: 'agA',
    };
    await call('POST', '', 403, draft, 'reader');
    await call('POST', '', 403, { ...draft, tenantId: 'B' });
    await call('POST', '', 404, { ...draft, agencyId: 'agB' });
    const car = await call('POST', '', 201, draft);
    assert.equal(car.tenantId, 'A');
    const route = '/' + car.id;
    await call('PATCH', route, 404, { model: 'X' }, 'other');
    await call('DELETE', route, 404, undefined, 'other');
    await call('PATCH', route, 400, { motExpiryDate: '2025-02-31' });
    assert.equal(
      (await call('PATCH', route, 200, { model: 'Demo 2', currentMileage: 99 })).currentMileage,
      99,
    );
    const employee = { employeeId: ids.A, startDate: '2026-01-03' };
    await call('POST', route + '/drivers', 404, { ...employee, employeeId: ids.B });
    const assigned = await call('POST', route + '/drivers', 201, employee);
    const driverPath = route + '/drivers/' + assigned.id;
    await call('DELETE', '/car/drivers/' + assigned.id, 404);
    await call('DELETE', driverPath, 404, undefined, 'other');
    await call('DELETE', driverPath, 200);
    await call('DELETE', driverPath, 404);
    const docs = route + '/documents';
    await file(docs, 404, 'other', { name: 'Test', documentType: 'Insurance' });
    assert.equal(uploads.length, 0);
    const doc = await file(docs, 201, 'admin', { name: 'Test', documentType: 'Insurance' });
    const docPath = docs + '/' + doc.id;
    await call('PATCH', docPath, 404, { name: 'Foreign' }, 'other');
    await call('PATCH', '/car/documents/' + doc.id, 404, { name: 'Wrong vehicle' });
    await call('PATCH', docPath, 200, { issuer: 'Office' });
    await call('DELETE', docPath, 200);
    await call('PATCH', docPath, 404, { name: 'Deleted' });
    await call('POST', type, 403, { name: 'Fleet' });
    await c.query(`INSERT INTO platform_admins(id,"userId",level) VALUES('fleet-admin','admin','OPERATOR')`);
    const mt = await call('POST', type, 201, { name: 'Fleet', intervalMode: 'km' });
    assert.equal(mt.intervalMode, 'KM');
    await call('PATCH', type + '/' + mt.id, 200, { name: 'Oil' });
    await c.query("DELETE FROM platform_admins WHERE id='fleet-admin'");
    const shop = await call('POST', garage, 201, { name: 'Shop', city: 'Berlin' });
    await call('PATCH', garage + '/' + shop.id, 404, { city: 'Wrong' }, 'other');
    await call('PATCH', garage + '/' + shop.id, 200, { city: 'Bonn' });
    const item = {
      vehicleId: car.id,
      maintenanceTypeId: mt.id,
      workshopId: shop.id,
      description: 'Service',
      mileageAtService: 123,
      spareParts: [{ partName: 'Oil', quantity: 2, unitCost: 3.5 }],
    };
    await call('POST', records, 404, item, 'other');
    await call('POST', records, 404, { ...item, driverId: ids.B });
    const driverId = '86c2f16c-87fc-4fba-b70c-e1461a03f138';
    await c.query(
      `INSERT INTO users(id,email,"passwordHash","firstName","lastName","roleId","agencyId","updatedAt")
       VALUES ($1,'mt-driver@example.invalid','locked','Test','Driver','HR Manager','agA',now())`, [driverId],
    );
    await c.query(`INSERT INTO tenant_memberships(id,"userId","tenantId") VALUES ('mt-user',$1,'A')`, [driverId]);
    await call('POST', records, 404, { ...item, driverId: ids.A });
    const record = await call('POST', records, 201, {
      ...item, driverId, dropOffDriverId: driverId, pickUpDriverId: driverId,
    });
    assert.equal(record.driverId, driverId);
    assert.equal(record.partsCost, 7);
    const path = records + '/' + record.id;
    await call('PATCH', path, 404, { notes: 'Foreign' }, 'other');
    await call('PATCH', path, 400, { spareParts: [{ partName: 'Item', quantity: -1 }] });
    const fixed = await call('PATCH', path, 200, {
      description: 'Repaired',
      spareParts: [{ partName: 'Filter', unitCost: 8 }],
    });
    assert.equal(fixed.spareParts[0].partName, 'Filter');
    const end = path + '/attachments';
    await file(end, 404, 'other');
    assert.equal(uploads.length, 1);
    const attached = await file(end, 201);
    assert.equal(uploads.length, 2);
    await call('GET', end, 404, undefined, 'other');
    assert.equal((await call('GET', end, 200))[0].id, attached.id);
    const attachment = '/maintenance/attachments/' + attached.id;
    await call('DELETE', attachment, 404, undefined, 'other');
    await call('DELETE', attachment, 200);
    assert.deepEqual(await call('GET', end, 200), []);
    await c.query("UPDATE users SET \"deletedAt\"=now() WHERE id=$1", [driverId]);
    await call('DELETE', garage + '/' + shop.id, 200);
    await call('PATCH', path, 200, { description: 'Historical service' });
    await call('POST', records, 404, { ...item, workshopId: null, driverId });
    await call('DELETE', path, 404, undefined, 'other');
    await call('DELETE', path, 200);
    await call('DELETE', type + '/' + mt.id, 403);
    await c.query(`INSERT INTO platform_admins(id,"userId",level) VALUES('fleet-admin','admin','OPERATOR')`);
    await call('DELETE', type + '/' + mt.id, 200);
    await call('DELETE', route, 200);
    assert.equal(
      (
        await c.query('SELECT "currentMileage" FROM vehicles WHERE id=$1 AND "deletedAt" IS NOT NULL', [
          car.id,
        ])
      ).rows[0].currentMileage,
      123,
    );
  } finally {
    storage.uploadFile = original;
    await c.query("DELETE FROM platform_admins WHERE id='fleet-admin'");
  }
  return { fleetEndpoints: 19 };
}
