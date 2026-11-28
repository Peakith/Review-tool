'use strict';
// Bouwronde 10: standaardmerk Studio Brutaal, Moviemates Studio's met beeldmerk, herinnering na 24 uur
// voor niet-ingeleverde klantfeedback en het interne overzicht van goedkeuringen.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { makeVideo, startServer, client, rid, setupAdmin, sharedVideo } = require('./helpers');

let srv;
let admin;
let A;
const mails = [];
const key = { 'x-reviewer-key': 'ronde10-key-0000001' };
const tick = () => new Promise((r) => setTimeout(r, 50));

before(async () => {
  srv = await startServer({ mailer: { send: async (m) => { mails.push(m); } } });
  admin = await setupAdmin(srv);
  A = await sharedVideo(admin, makeVideo(srv.dataDir, 'clip.mp4', 2), { name: 'Project Ronde 10', title: 'Hoofdfilm' });
});
after(() => srv.close());

test('merken: zonder keuze Studio Brutaal; Moviemates Studio\'s met logo en beeldmerk', async () => {
  const token = new URL((await admin.post(`/api/projects/${A.projectId}/portal-link`)).data.link.url).pathname.split('/').pop();
  assert.equal((await client(srv.base).get(`/api/portal/${token}`)).data.brand.slug, 'studio-brutaal');
  const mm = (await admin.get('/api/brands')).data.find((b) => b.slug === 'moviemates');
  assert.equal(mm.name, 'Moviemates Studio\'s');
  assert.equal(mm.iconUrl, '/shared/brand/moviemates-icon.png');
  assert.equal((await fetch(`${srv.base}${mm.iconUrl}`)).status, 200);
  await admin.patch(`/api/projects/${A.projectId}`, { brandId: mm.id });
  assert.equal((await client(srv.base).get(`/api/portal/${token}`)).data.brand.name, 'Moviemates Studio\'s');
  await admin.patch(`/api/projects/${A.projectId}`, { brandId: null });
});

test('herinnering na 24 uur: eenmalig een melding voor het team en een mail aan de klant', async () => {
  const guest = client(srv.base);
  await guest.post(`/api/review/${A.token}/versions/${A.versionId}/comments`, { body: 'Logo groter', timecode: 1, authorName: 'Eva', authorEmail: 'eva@klant.nl', requestId: rid() }, key);
  await guest.post(`/api/review/${A.token}/versions/${A.versionId}/comments`, { body: 'Muziek zachter', timecode: 2, authorName: 'Eva', authorEmail: 'eva@klant.nl', requestId: rid() }, key);
  const reminders = async () => (await admin.get('/api/inbox')).data.items.filter((n) => /nog niet ingeleverd/.test(n.title));
  srv.created.runCleanup();
  await tick();
  assert.equal((await reminders()).length, 0, 'binnen 24 uur geen herinnering');
  srv.db.prepare('UPDATE comments SET created_at = ?').run(new Date(Date.now() - 25 * 3600_000).toISOString());
  srv.created.runCleanup();
  await tick();
  const r = await reminders();
  assert.equal(r.length, 1, 'één melding voor de hele groep');
  assert.match(r[0].title, /Eva heeft 2 reactie\(s\) bij Hoofdfilm \(versie 1\) nog niet ingeleverd/);
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, 'eva@klant.nl');
  assert.match(mails[0].subject, /Herinnering: lever je feedback in bij Hoofdfilm/);
  srv.created.runCleanup();
  await tick();
  assert.equal((await reminders()).length, 1, 'niet nog een keer');
  assert.equal(mails.length, 1);
  // Ingeleverde feedback krijgt nooit een herinnering.
  await guest.post(`/api/review/${A.token}/versions/${A.versionId}/feedback`, { authorName: 'Eva', requestId: rid() }, key);
  await admin.post(`/api/versions/${A.versionId}/status`, { status: 'in_review', note: 'Weer open' });
  const sent = (await guest.post(`/api/review/${A.token}/versions/${A.versionId}/comments`, { body: 'Nog één', timecode: 1, authorName: 'Eva', requestId: rid() }, key)).data.id;
  await guest.post(`/api/review/${A.token}/versions/${A.versionId}/feedback`, { authorName: 'Eva', requestId: rid() }, key);
  srv.db.prepare('UPDATE comments SET created_at = ? WHERE id = ?').run(new Date(Date.now() - 25 * 3600_000).toISOString(), sent);
  srv.created.runCleanup();
  await tick();
  assert.equal((await reminders()).length, 1, 'ingeleverd: geen herinnering');
});

test('goedkeuringen (intern) in de oplevering: wie, e-mail, tijd, exacte versie, link en intrekken', async () => {
  await admin.post(`/api/versions/${A.versionId}/status`, { status: 'in_review', note: 'Open voor goedkeuring' });
  await admin.patch(`/api/videos/${A.videoId}`, { approverName: 'Joris', approverEmail: 'joris@klant.nl' });
  const ap = (await admin.post(`/api/videos/${A.videoId}/links`, { role: 'approver' })).data.url.split('/').pop();
  assert.equal((await client(srv.base).post(`/api/review/${ap}/versions/${A.versionId}/approve`, { confirm: true, versionNumber: 1, requestId: rid() }, key)).status, 200);
  let list = (await admin.get(`/api/projects/${A.projectId}/deliveries`)).data.approvals;
  assert.equal(list.length, 1);
  assert.deepEqual({ ...list[0], at: undefined }, { videoId: A.videoId, videoTitle: 'Hoofdfilm', versionId: A.versionId, versionNumber: 1, name: 'Joris', email: 'joris@klant.nl', at: undefined, via: 'akkoordlink', revoked: null });
  await admin.post(`/api/versions/${A.versionId}/status`, { status: 'in_review', note: 'Muziek moet nog anders' });
  list = (await admin.get(`/api/projects/${A.projectId}/deliveries`)).data.approvals;
  assert.equal(list[0].revoked.note, 'Muziek moet nog anders');
  assert.ok(list[0].revoked.by);
});

test('statusoverzicht per klant: wacht op klant, feedback binnen, goedgekeurd, opgeleverd', async () => {
  const clientId = (await admin.post('/api/clients', { name: 'Klant Status' })).data.id;
  const B = await sharedVideo(admin, makeVideo(srv.dataDir, 'b.mp4', 2), { name: 'Project Status', title: 'Statusfilm' });
  await admin.put(`/api/projects/${B.projectId}/client`, { clientId });
  const overview = async () => (await admin.get(`/api/clients/${clientId}`)).data.overview;
  let o = await overview();
  assert.deepEqual(o.map((i) => [i.title, i.group, i.versionNumber]), [['Statusfilm', 'client', 1]]);
  const guest = client(srv.base);
  await guest.post(`/api/review/${B.token}/versions/${B.versionId}/comments`, { body: 'Kan dit korter?', timecode: 1, authorName: 'Eva', requestId: rid() }, key);
  assert.equal((await overview())[0].pending, 1, 'geplaatst, nog niet ingeleverd');
  await guest.post(`/api/review/${B.token}/versions/${B.versionId}/feedback`, { authorName: 'Eva', requestId: rid() }, key);
  assert.equal((await overview())[0].group, 'team');
  await admin.patch(`/api/videos/${B.videoId}`, { approverName: 'Joris', approverEmail: 'joris@klant.nl' });
  const ap = (await admin.post(`/api/videos/${B.videoId}/links`, { role: 'approver' })).data.url.split('/').pop();
  await guest.post(`/api/review/${ap}/versions/${B.versionId}/approve`, { confirm: true, versionNumber: 1, requestId: rid() }, key);
  o = await overview();
  assert.equal(o[0].group, 'approved');
  assert.equal(o[0].approval.name, 'Joris');
  await admin.post(`/api/projects/${B.projectId}/deliveries`, { items: [{ versionId: B.versionId }], confirm: true, requestId: rid() });
  o = await overview();
  assert.equal(o[0].group, 'delivered');
  assert.equal(o[0].released, 1);
});

test('dashboard “Aandacht nodig”: één overzicht over alle klanten, alleen wat nog aandacht vraagt', async () => {
  const { upload, addMember } = require('./helpers');
  const f = makeVideo(srv.dataDir, 'c.mp4', 2);
  const clientId = (await admin.post('/api/clients', { name: 'Klant Aandacht' })).data.id;
  const projectId = (await admin.post('/api/projects', { name: 'Project Aandacht' })).data.id;
  await admin.put(`/api/projects/${projectId}/client`, { clientId });
  const add = async (title) => (await admin.post(`/api/projects/${projectId}/videos`, { uploadId: await upload(admin, f, { projectId }), title })).data;
  const share = async (v) => { await admin.post(`/api/versions/${v.versionId}/ready`); await admin.post(`/api/versions/${v.versionId}/share`, { requestId: rid() }); };
  const tokenOf = async (v) => (await admin.get(`/api/videos/${v.videoId}`)).data.links.find((l) => l.role === 'reviewer').url.split('/').pop();
  const wait = await add('A-wacht'); await share(wait);
  const fb = await add('A-feedback'); await share(fb);
  const ready = await add('A-klaar'); await admin.post(`/api/versions/${ready.versionId}/ready`);
  await add('A-concept');
  const appr = await add('A-goedgekeurd'); await share(appr);
  const done = await add('A-opgeleverd'); await share(done);
  const g = client(srv.base);
  await g.post(`/api/review/${await tokenOf(wait)}/versions/${wait.versionId}/comments`, { body: 'x', timecode: 1, authorName: 'Eva', requestId: rid() }, key);
  const tfb = await tokenOf(fb);
  await g.post(`/api/review/${tfb}/versions/${fb.versionId}/comments`, { body: 'y', timecode: 1, authorName: 'Eva', requestId: rid() }, key);
  await g.post(`/api/review/${tfb}/versions/${fb.versionId}/feedback`, { authorName: 'Eva', requestId: rid() }, key);
  for (const v of [appr, done]) {
    await admin.patch(`/api/videos/${v.videoId}`, { approverName: 'Joris', approverEmail: 'joris@klant.nl' });
    const ap = (await admin.post(`/api/videos/${v.videoId}/links`, { role: 'approver' })).data.url.split('/').pop();
    await g.post(`/api/review/${ap}/versions/${v.versionId}/approve`, { confirm: true, versionNumber: 1, requestId: rid() }, key);
  }
  await admin.post(`/api/projects/${projectId}/deliveries`, { items: [{ versionId: done.versionId }], confirm: true, requestId: rid() });
  const items = (await admin.get('/api/dashboard')).data.data.attention.items.filter((i) => i.projectId === projectId);
  const byTitle = Object.fromEntries(items.map((i) => [i.videoTitle, i]));
  assert.deepEqual(Object.keys(byTitle).sort(), ['A-feedback', 'A-goedgekeurd', 'A-klaar', 'A-wacht'], 'geen concept, niets dat al is opgeleverd');
  assert.equal(byTitle['A-wacht'].group, 'client');
  assert.equal(byTitle['A-wacht'].pending, 1);
  assert.equal(byTitle['A-feedback'].group, 'feedback');
  assert.equal(byTitle['A-klaar'].group, 'ready');
  assert.equal(byTitle['A-goedgekeurd'].group, 'approved');
  assert.equal(byTitle['A-wacht'].clientName, 'Klant Aandacht');
  // Meekijker: geen "klaar om te delen" of "nog vrijgeven" (geen publicatierecht); ander project: niets.
  const { client: kees } = await addMember(srv, admin, { email: 'kees@ronde10.nl', name: 'Kees', projects: [{ projectId, role: 'meekijker' }] });
  const kItems = (await kees.get('/api/dashboard')).data.data.attention.items;
  assert.deepEqual(kItems.map((i) => i.group).sort(), ['client', 'feedback']);
  assert.ok(kItems.every((i) => i.projectId === projectId));
});
