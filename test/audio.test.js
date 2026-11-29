'use strict';
// 0.14.0: audio-review. MP3, WAV en M4A uploaden, golfvorm als thumbnail, afspeelversie "Audio" (AAC via
// HLS) voor klanten, reacties op tijdcode; het origineel blijft voor klanten zonder downloadrecht dicht.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { startServer, client, rid, setupAdmin, sharedVideo, upload } = require('./helpers');

let srv;
let admin;
const tone = (name, extra = []) => {
  const file = path.join(srv.dataDir, name);
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', ...extra, file]);
  return file;
};

before(async () => {
  srv = await startServer({ variants: true });
  admin = await setupAdmin(srv);
});
after(() => srv.close());

test('WAV: geaccepteerd als audio, golfvorm-thumbnail, afspeelversie “Audio” zonder beeld', async () => {
  const A = await sharedVideo(admin, tone('Muziek_v1.wav'), { name: 'Audio', title: 'Muziek' });
  const v = (await admin.get(`/api/videos/${A.videoId}`)).data;
  assert.equal(v.meta.audio, true);
  assert.equal(v.versions[0].mimeType, 'audio/wav');
  assert.equal(v.versions[0].width, null);
  assert.ok(Math.abs(v.versions[0].duration - 3) < 0.2);
  assert.equal(v.versions[0].hasPoster, true, 'golfvorm als thumbnail');
  await srv.created.variants.whenIdle();
  const guest = client(srv.base);
  const info = (await guest.get(`/api/review/${A.token}`)).data;
  assert.deepEqual(info.versions[0].playback.levels.map((l) => [l.level, l.label]), [[0, 'Audio']]);
  assert.equal(info.meta.audio, true);
  const master = (await guest.get(`/api/review/${A.token}/versions/${A.versionId}/hls/master.m3u8`)).data.toString();
  assert.match(master, /CODECS="mp4a\.40\.2"/);
  assert.doesNotMatch(master, /RESOLUTION/);
  assert.equal((await guest.get(`/api/review/${A.token}/versions/${A.versionId}/hls/0/seg.m4s`)).status, 200);
  assert.equal((await guest.get(`/api/review/${A.token}/versions/${A.versionId}/media`)).status, 403, 'origineel blijft dicht');
  // Reageren op tijdcode en markers exporteren werken zoals bij video.
  await guest.post(`/api/review/${A.token}/versions/${A.versionId}/comments`, { body: 'Bas iets zachter', timecode: 1.2, authorName: 'Eva', requestId: rid() }, { 'x-reviewer-key': 'audio-key-00000001' });
  const edl = (await admin.get(`/api/projects/${A.projectId}/export.edl?videos=${A.videoId}`)).data.toString();
  assert.match(edl, /\|M:1\. Eva: Bas iets zachter/);
});

test('MP3 en M4A worden geaccepteerd; nep-audio niet', async () => {
  const projectId = (await admin.post('/api/projects', { name: 'Audio 2' })).data.id;
  const add = (file) => upload(admin, file, { projectId }).then((uploadId) => admin.post(`/api/projects/${projectId}/videos`, { uploadId, title: path.basename(file) }));
  assert.equal((await add(tone('vo.mp3'))).status, 201);
  assert.equal((await add(tone('jingle.m4a', ['-c:a', 'aac']))).status, 201);
  const fake = path.join(srv.dataDir, 'nep.wav');
  fs.writeFileSync(fake, 'geen audio');
  const r = await add(fake).catch((e) => ({ status: 0, err: e }));
  assert.notEqual(r.status, 201, 'nep-WAV wordt geweigerd');
});
