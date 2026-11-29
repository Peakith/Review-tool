'use strict';
// Bouwronde 12: feedback als markers (Resolve/Premiere), watermerk per video en kijkstatistiek.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { makeVideo, startServer, client, rid, setupAdmin, sharedVideo, addMember, upload } = require('./helpers');
const { timecode, rateOf } = require('../server/markers');

let srv;
let admin;
let A;
const key = { 'x-reviewer-key': 'ronde11-key-0000001' };

before(async () => {
  srv = await startServer();
  admin = await setupAdmin(srv);
  A = await sharedVideo(admin, makeVideo(srv.dataDir, 'clip.mp4', 2), { name: 'Project Ronde 11', title: 'Hoofdfilm' });
});
after(() => srv.close());

test('tijdcode en framerate voor montageprogramma\'s', () => {
  assert.equal(timecode(0, rateOf(25), 1), '01:00:00:00');
  assert.equal(timecode(25 * 61 + 3, rateOf(25)), '00:01:01:03');
  assert.deepEqual(rateOf(23.976), { fps: 23.976, timebase: 24, ntsc: true });
  assert.deepEqual(rateOf(null), { fps: 25, timebase: 25, ntsc: false });
});

test('markers: EDL voor Resolve en XML voor Premiere, één video, alleen voor het team', async () => {
  const guest = client(srv.base);
  await guest.post(`/api/review/${A.token}/versions/${A.versionId}/comments`, { body: 'Logo groter\nen “scherper” <nu>', timecode: 1.5, authorName: 'Eva', requestId: rid() }, key);
  const edl = await admin.get(`/api/projects/${A.projectId}/export.edl?videos=${A.videoId}`);
  assert.equal(edl.status, 200);
  assert.match(decodeURIComponent(edl.headers.get('content-disposition')), /Markers.*Resolve.*\.edl/);
  const text = edl.data.toString();
  assert.match(text, /^TITLE: Hoofdfilm v1\r\nFCM: NON-DROP FRAME/);
  assert.match(text, /001 {2}001 {6}V {5}C {8}01:00:01:\d\d 01:00:01:\d\d/);
  assert.match(text, / \|C:ResolveColorBlue \|M:1\. Eva: Logo groter en “scherper” <nu> \|D:1/);
  const xml = (await admin.get(`/api/projects/${A.projectId}/export.xml?videos=${A.videoId}`)).data.toString();
  assert.match(xml, /<xmeml version="5">/);
  assert.match(xml, /<marker><name>1\. Eva<\/name><comment>Logo groter\nen “scherper” &lt;nu&gt;<\/comment><in>\d+<\/in><out>-1<\/out><\/marker>/);
  const B = await sharedVideo(admin, makeVideo(srv.dataDir, 'b.mp4', 2), { name: 'Tweede', title: 'Tweede' });
  const two = await admin.get(`/api/projects/${B.projectId}/export.edl`);
  assert.equal(two.status, 200, 'één video in het project: dan gaat het goed');
  const v2 = (await admin.post(`/api/projects/${B.projectId}/videos`, { uploadId: await upload(admin, makeVideo(srv.dataDir, 'c.mp4', 2), { projectId: B.projectId }), title: 'Derde' })).data;
  assert.ok(v2.videoId);
  assert.equal((await admin.get(`/api/projects/${B.projectId}/export.edl?intern=1`)).status, 400, 'twee video\'s: kies er één');
  assert.equal((await fetch(`${srv.base}/api/review/${A.token}/export.edl`)).status, 404, 'klanten krijgen geen markers');
});

test('watermerk: per video aan te zetten (met publicatierecht), zichtbaar in de klantweergave', async () => {
  const guest = client(srv.base);
  assert.equal((await guest.get(`/api/review/${A.token}`)).data.watermark, null);
  const { client: kees } = await addMember(srv, admin, { email: 'kees@ronde11.nl', name: 'Kees', projects: [{ projectId: A.projectId, role: 'meekijker' }] });
  assert.equal((await kees.patch(`/api/videos/${A.videoId}`, { watermark: true })).status, 403);
  assert.equal((await admin.patch(`/api/videos/${A.videoId}`, { watermark: true })).status, 200);
  assert.equal((await admin.get(`/api/videos/${A.videoId}`)).data.watermark, true);
  const clientId = (await admin.post('/api/clients', { name: 'Bakkerij Ronde' })).data.id;
  await admin.put(`/api/projects/${A.projectId}/client`, { clientId });
  assert.equal((await guest.get(`/api/review/${A.token}`)).data.watermark, 'Concept · Bakkerij Ronde');
  await admin.patch(`/api/videos/${A.videoId}`, { watermark: false });
  assert.equal((await guest.get(`/api/review/${A.token}`)).data.watermark, null);
});

test('kijkstatistiek: geopend, afgespeeld en maximaal bekeken; alleen hoger, teambezoek telt niet', async () => {
  const C = await sharedVideo(admin, makeVideo(srv.dataDir, 'd.mp4', 2), { name: 'Statistiek', title: 'Kijkfilm' });
  const views = async () => (await admin.get(`/api/videos/${C.videoId}`)).data.views;
  assert.deepEqual(await views(), { opened: 0, lastOpenedAt: null, played: 0, progress: 0, viewers: [] });
  const card = async () => (await admin.get(`/api/projects/${C.projectId}`)).data.videos[0].views;
  assert.equal((await card()).opened, 0);
  const guest = client(srv.base);
  await guest.get(`/api/review/${C.token}`);
  const act = (body) => guest.post(`/api/review/${C.token}/activity`, { versionId: C.versionId, requestId: rid(), ...body });
  assert.equal((await act({ type: 'progress', progress: 10 })).data.recorded, false, 'zonder afspelen geen voortgang');
  await act({ type: 'playback_started', visitorName: 'Eva' });
  await act({ type: 'progress', progress: 40 });
  await act({ type: 'progress', progress: 30 });
  assert.equal((await act({ type: 'progress', progress: 140 })).data.recorded, false);
  const v = await views();
  assert.equal(v.opened, 1);
  assert.equal(v.played, 1);
  assert.equal(v.progress, 40, 'alleen hoger, nooit lager');
  assert.equal(v.viewers[0].name, 'Eva');
  assert.equal((await card()).progress, 40);
  // Een ingelogd teamlid via de klantlink telt niet mee.
  await admin.get(`/api/review/${C.token}`);
  await admin.post(`/api/review/${C.token}/activity`, { type: 'playback_started', versionId: C.versionId, requestId: rid() });
  await admin.post(`/api/review/${C.token}/activity`, { type: 'progress', versionId: C.versionId, progress: 100 });
  assert.equal((await views()).progress, 40);
  assert.equal((await views()).opened, 1);
  const activity = (await admin.get(`/api/projects/${C.projectId}/activity`)).data.items.find((i) => i.type === 'playback_started');
  assert.equal(activity.detail, '40% bekeken');
});
