'use strict';
// Bouwronde 9: klantreacties direct zichtbaar in het feedbackoverzicht (ook vóór "Alle feedback
// ingeleverd"), e-mail aan de klant bij een zichtbaar antwoord van het team, een eigen thumbnail
// uploaden en het meegeleverde logo van Studio Brutaal.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { makeVideo, startServer, client, rid, setupAdmin, addMember, sharedVideo } = require('./helpers');

let srv;
let admin;
let A;
const mails = [];
let failMail = false;
const key = { 'x-reviewer-key': 'ronde9-key-00000001' };
const tick = () => new Promise((r) => setTimeout(r, 30));

before(async () => {
  srv = await startServer({
    mailer: { send: async (m) => { if (failMail) throw new Error('SMTP onbereikbaar'); mails.push(m); } },
  });
  admin = await setupAdmin(srv);
  A = await sharedVideo(admin, makeVideo(srv.dataDir, 'clip.mp4', 2), { name: 'Project Ronde 9', title: 'Hoofdfilm' });
});
after(() => srv.close());

test('klantreactie staat direct in het feedbackoverzicht, gemarkeerd tot “Alle feedback ingeleverd”', async () => {
  const guest = client(srv.base);
  await guest.post(`/api/review/${A.token}/versions/${A.versionId}/comments`, { body: 'Logo groter', timecode: 1, authorName: 'Eva', requestId: rid() }, key);
  let fb = (await admin.get(`/api/projects/${A.projectId}/feedback`)).data.items;
  assert.equal(fb.length, 1, 'zichtbaar vóór inleveren');
  assert.equal(fb[0].pending, true);
  assert.equal((await admin.get(`/api/projects/${A.projectId}`)).data.openFeedback, 1, 'teller telt mee');
  assert.equal((await admin.get('/api/inbox')).data.items.filter((n) => n.type === 'feedback').length, 0, 'nog geen melding');
  await guest.post(`/api/review/${A.token}/versions/${A.versionId}/feedback`, { authorName: 'Eva', requestId: rid() }, key);
  fb = (await admin.get(`/api/projects/${A.projectId}/feedback`)).data.items;
  assert.equal(fb[0].pending, false);
  const note = (await admin.get('/api/inbox')).data.items.find((n) => n.type === 'feedback');
  assert.match(note.title, /Eva leverde alle feedback in op Hoofdfilm/);
});

test('e-mail aan de klant: alleen bij een zichtbaar antwoord op een reactie met e-mailadres', async () => {
  const guest = client(srv.base);
  await admin.post(`/api/versions/${A.versionId}/status`, { status: 'in_review', note: 'Weer open' });
  const withMail = (await guest.post(`/api/review/${A.token}/versions/${A.versionId}/comments`, { body: 'Muziek zachter', timecode: 1, authorName: 'Eva', authorEmail: 'Eva@Klant.nl', requestId: rid() }, key)).data.id;
  const badMail = (await guest.post(`/api/review/${A.token}/versions/${A.versionId}/comments`, { body: 'Kleur warmer', timecode: 1, authorName: 'Piet', authorEmail: 'geen-adres', requestId: rid() }, key)).data.id;
  assert.equal(srv.db.prepare('SELECT author_email FROM comments WHERE id = ?').get(withMail).author_email, 'eva@klant.nl');
  assert.equal(srv.db.prepare('SELECT author_email FROM comments WHERE id = ?').get(badMail).author_email, null, 'ongeldig adres niet bewaard');
  // Het adres lekt niet naar andere klanten of het team-overzicht.
  assert.ok(!JSON.stringify((await client(srv.base).get(`/api/review/${A.token}/versions/${A.versionId}/comments`, { 'x-reviewer-key': 'ander-0000000001' })).data).includes('klant.nl'));
  assert.ok(!JSON.stringify((await admin.get(`/api/versions/${A.versionId}/comments`)).data).includes('klant.nl'));

  await admin.post(`/api/versions/${A.versionId}/comments`, { body: 'Intern: eerst budget checken', parentId: withMail, internal: true });
  await admin.post(`/api/versions/${A.versionId}/comments`, { body: 'Komt goed', parentId: badMail, internal: false });
  await tick();
  assert.equal(mails.length, 0, 'geen mail bij intern antwoord of zonder adres');
  await admin.post(`/api/versions/${A.versionId}/comments`, { body: 'Is aangepast in versie 2', parentId: withMail, internal: false });
  await tick();
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, 'eva@klant.nl');
  assert.match(mails[0].subject, /gereageerd op je feedback bij Hoofdfilm/);
  assert.match(mails[0].text, /> Muziek zachter/);
  assert.match(mails[0].text, /> Is aangepast in versie 2/);
  assert.ok(!mails[0].text.includes('budget'), 'interne notitie niet in de mail');
  // Mailserver weg: het antwoord van het team lukt gewoon.
  failMail = true;
  assert.equal((await admin.post(`/api/versions/${A.versionId}/comments`, { body: 'Nog een antwoord', parentId: withMail, internal: false })).status, 201);
  failMail = false;
});

test('eigen thumbnail uploaden: PNG/JPG/WebP, alleen met uploadrecht, video blijft gelijk', async () => {
  const png = path.join(srv.dataDir, 'thumb.png');
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=320x180', '-frames:v', '1', png]);
  const put = (c, body, type) => fetch(`${srv.base}/api/versions/${A.versionId}/poster-image`, { method: 'PUT', headers: { cookie: c.cookie(), 'x-requested-with': 'review-tool', 'content-type': type }, body });
  const before = Buffer.from(await (await fetch(`${srv.base}/api/versions/${A.versionId}/poster`, { headers: { cookie: admin.cookie() } })).arrayBuffer());
  const sizeBefore = srv.db.prepare('SELECT size_bytes FROM versions WHERE id = ?').get(A.versionId).size_bytes;
  assert.equal((await put(admin, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/svg+xml')).status, 422, 'geen SVG');
  const { client: kees } = await addMember(srv, admin, { email: 'kees@ronde9.nl', name: 'Kees', projects: [{ projectId: A.projectId, role: 'meekijker' }] });
  assert.equal((await put(kees, fs.readFileSync(png), 'image/png')).status, 403, 'meekijker mag niet');
  assert.equal((await put(admin, fs.readFileSync(png), 'image/png')).status, 200);
  const after = await fetch(`${srv.base}/api/versions/${A.versionId}/poster`, { headers: { cookie: admin.cookie() } });
  assert.equal(after.headers.get('content-type'), 'image/jpeg');
  assert.notDeepEqual(Buffer.from(await after.arrayBuffer()), before);
  const f = (await admin.get(`/api/videos/${A.videoId}`)).data.versions[0].file;
  assert.equal(f.customPoster, true);
  assert.equal(f.customPosterTime, null, 'eigen afbeelding, geen frame');
  assert.equal(srv.db.prepare('SELECT size_bytes FROM versions WHERE id = ?').get(A.versionId).size_bytes, sizeBefore);
  // Ook de klant ziet de eigen thumbnail (gedeelde versie).
  const clientPoster = await fetch(`${srv.base}/api/review/${A.token}/versions/${A.versionId}/poster`);
  assert.equal(clientPoster.status, 200);
  // Terug naar automatisch.
  assert.equal((await admin.del(`/api/versions/${A.versionId}/poster`)).status, 200);
  assert.equal((await admin.get(`/api/videos/${A.videoId}`)).data.versions[0].file.customPoster, false);
});

test('één thumbnail voor alle versies: bestaande en nieuwe versies; automatisch zet alles terug', async () => {
  const { upload } = require('./helpers');
  const file = makeVideo(srv.dataDir, 'clip2.mp4', 2);
  const v2 = (await admin.post(`/api/videos/${A.videoId}/versions`, { uploadId: await upload(admin, file, { videoId: A.videoId }) })).data;
  const png = path.join(srv.dataDir, 'alle.png');
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180', '-frames:v', '1', png]);
  const r = await fetch(`${srv.base}/api/versions/${v2.versionId}/poster-image?all=1`, { method: 'PUT', headers: { cookie: admin.cookie(), 'x-requested-with': 'review-tool', 'content-type': 'image/png' }, body: fs.readFileSync(png) });
  assert.equal(r.status, 200);
  const custom = () => srv.db.prepare('SELECT number, custom_poster FROM versions WHERE video_id = ? ORDER BY number').all(A.videoId).map((v) => v.custom_poster);
  assert.deepEqual(custom(), [1, 1], 'ook de oudere versie');
  const bytes = async (id) => Buffer.from(await (await fetch(`${srv.base}/api/versions/${id}/poster`, { headers: { cookie: admin.cookie() } })).arrayBuffer());
  assert.deepEqual(await bytes(A.versionId), await bytes(v2.versionId), 'zelfde beeld');
  assert.equal((await admin.get(`/api/videos/${A.videoId}`)).data.posterForAll, true);
  // Nieuwe versie krijgt dezelfde thumbnail.
  const v3 = (await admin.post(`/api/videos/${A.videoId}/versions`, { uploadId: await upload(admin, file, { videoId: A.videoId }) })).data;
  assert.deepEqual(custom(), [1, 1, 1]);
  assert.deepEqual(await bytes(v3.versionId), await bytes(v2.versionId));
  // Frame kiezen voor alle versies kan ook.
  assert.equal((await admin.post(`/api/versions/${A.versionId}/poster`, { time: 0.5, all: true })).status, 200);
  assert.deepEqual(await bytes(v3.versionId), await bytes(A.versionId));
  // Automatisch voor alle versies.
  assert.equal((await admin.del(`/api/versions/${v3.versionId}/poster?all=1`)).status, 200);
  assert.deepEqual(custom(), [0, 0, 0]);
  assert.equal((await admin.get(`/api/videos/${A.videoId}`)).data.posterForAll, false);
  const v4 = (await admin.post(`/api/videos/${A.videoId}/versions`, { uploadId: await upload(admin, file, { videoId: A.videoId }) })).data;
  assert.equal(srv.db.prepare('SELECT custom_poster FROM versions WHERE id = ?').get(v4.versionId).custom_poster, 0, 'niet meer doorgegeven');
});

test('meegeleverd logo van Studio Brutaal: klantweergave en bovenbalk; een geüpload logo gaat voor', async () => {
  const brand = (await admin.get('/api/brands')).data.find((b) => b.slug === 'studio-brutaal');
  assert.equal(brand.logoUrl, '/shared/brand/studio-brutaal.webp');
  assert.equal(brand.defaultLogo, true);
  const file = await fetch(`${srv.base}${brand.logoUrl}`);
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('content-type'), 'image/webp');
  assert.equal((await admin.get('/api/session')).data.studioLogo, '/shared/brand/studio-brutaal.webp');
  const mm = (await admin.get('/api/brands')).data.find((b) => b.slug === 'moviemates');
  assert.equal(mm.logoUrl, '/shared/brand/moviemates.png');
  assert.equal((await fetch(`${srv.base}${mm.logoUrl}`)).headers.get('content-type'), 'image/png');
  assert.ok(rid());
});
