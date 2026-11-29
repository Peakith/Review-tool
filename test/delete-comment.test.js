'use strict';
// 0.16.0: een klant kan zijn eigen reactie ook na “Alle feedback ingeleverd” verwijderen (zoals bij Vimeo),
// maar niet meer na een antwoord van het team, een taak of een goedkeuring.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { makeVideo, startServer, client, rid, setupAdmin, sharedVideo } = require('./helpers');

let srv;
let admin;
let A;
const key = { 'x-reviewer-key': 'verwijder-key-000001' };
const other = { 'x-reviewer-key': 'iemand-anders-000001' };

before(async () => {
  srv = await startServer();
  admin = await setupAdmin(srv);
  A = await sharedVideo(admin, makeVideo(srv.dataDir, 'v.mp4', 2), { name: 'Verwijderen', title: 'Film' });
});
after(() => srv.close());

const post = (body) => client(srv.base).post(`/api/review/${A.token}/versions/${A.versionId}/comments`, { body, timecode: 1, authorName: 'Eva', requestId: rid() }, key).then((r) => r.data.id);
const del = (id, h = key) => client(srv.base).del(`/api/review/${A.token}/comments/${id}`, h);

test('eigen reactie: ook na inleveren te verwijderen; van een ander niet', async () => {
  const id = await post('Weg ermee');
  await client(srv.base).post(`/api/review/${A.token}/versions/${A.versionId}/feedback`, { authorName: 'Eva', requestId: rid() }, key);
  assert.equal((await del(id, other)).status, 404);
  assert.equal((await del(id)).status, 200);
  const left = (await admin.get(`/api/versions/${A.versionId}/comments`)).data;
  assert.ok(!JSON.stringify(left).includes('Weg ermee'));
});

test('na een antwoord van het team of een taak: niet meer te verwijderen', async () => {
  await admin.post(`/api/versions/${A.versionId}/status`, { status: 'in_review', note: 'Weer open' });
  const replied = await post('Met antwoord');
  await admin.post(`/api/versions/${A.versionId}/comments`, { body: 'Komt goed', parentId: replied, internal: false });
  const r = await del(replied);
  assert.equal(r.status, 409);
  assert.match(r.data.error, /antwoord/);
  const tasked = await post('Met taak');
  await admin.post(`/api/comments/${tasked}/task`, {});
  const t = await del(tasked);
  assert.equal(t.status, 409, JSON.stringify(t.data));
});

test('na goedkeuring: niet meer te verwijderen', async () => {
  const id = await post('Vlak voor akkoord');
  await admin.patch(`/api/videos/${A.videoId}`, { approverName: 'Joris', approverEmail: 'joris@klant.nl' });
  const ap = (await admin.post(`/api/videos/${A.videoId}/links`, { role: 'approver' })).data.url.split('/').pop();
  await client(srv.base).post(`/api/review/${ap}/versions/${A.versionId}/approve`, { confirm: true, versionNumber: 1, requestId: rid() }, other);
  const r = await del(id);
  assert.equal(r.status, 409);
  assert.match(r.data.error, /goedgekeurd/);
});
