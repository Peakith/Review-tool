'use strict';
/**
 * Feedback als markers voor de montage: EDL voor DaVinci Resolve (Timeline › Import › Timeline Markers
 * from EDL) en FCP 7 XML voor Premiere Pro (Bestand › Importeren: maakt een reeks met de markers).
 * Eén marker per reactie (zonder antwoorden), op de tijdcode van de reactie.
 */

/** Tijdbasis en NTSC-vlag zoals montageprogramma's die verwachten (23,976 → 24 + NTSC). */
function rateOf(fps) {
  const f = Number(fps) > 0 ? Number(fps) : 25;
  const timebase = Math.round(f);
  return { fps: f, timebase, ntsc: Math.abs(f - timebase) > 0.01 };
}

const frames = (sec, rate) => Math.max(0, Math.round(Number(sec || 0) * rate.fps));

/** Non-drop-frame tijdcode uit een aantal frames; startUur verschuift de tijdlijn (Resolve begint op 01:00:00:00). */
function timecode(f, rate, startHour = 0) {
  const tb = rate.timebase;
  const total = f + startHour * 3600 * tb;
  const p = (n) => String(n).padStart(2, '0');
  return `${p(Math.floor(total / (3600 * tb)))}:${p(Math.floor(total / (60 * tb)) % 60)}:${p(Math.floor(total / tb) % 60)}:${p(total % tb)}`;
}

/** Eén regel, zonder tekens die het formaat breken. */
const oneLine = (s, max = 240) => String(s || '').replace(/[\r\n\t|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

function markerList(version) {
  return version.comments
    .filter((c) => c.timecode !== null && c.timecode !== undefined)
    .map((c) => ({ start: c.timecode, end: c.timecodeEnd, author: c.author, body: c.body, done: c.status === 'Afgehandeld', nr: c.nr }));
}

function toEdl({ title, version, fps }) {
  const rate = rateOf(fps);
  const lines = [`TITLE: ${oneLine(title, 70)}`, 'FCM: NON-DROP FRAME', ''];
  markerList(version).forEach((m, i) => {
    const a = frames(m.start, rate);
    const dur = Math.max(1, m.end ? frames(m.end, rate) - a : 1);
    const tcIn = timecode(a, rate, 1);
    const tcOut = timecode(a + 1, rate, 1);
    lines.push(`${String(i + 1).padStart(3, '0')}  001      V     C        ${tcIn} ${tcOut} ${tcIn} ${tcOut}  `);
    lines.push(` |C:${m.done ? 'ResolveColorGreen' : 'ResolveColorBlue'} |M:${oneLine(`${m.nr}. ${m.author}: ${m.body}`)} |D:${dur}`);
    lines.push('');
  });
  return lines.join('\r\n');
}

const xml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

function toFcpXml({ title, version, fps }) {
  const rate = rateOf(fps);
  const r = `<rate><timebase>${rate.timebase}</timebase><ntsc>${rate.ntsc ? 'TRUE' : 'FALSE'}</ntsc></rate>`;
  const markers = markerList(version).map((m) => {
    const a = frames(m.start, rate);
    const out = m.end ? frames(m.end, rate) : -1;
    return `    <marker><name>${xml(`${m.nr}. ${m.author}`)}</name><comment>${xml(m.body)}</comment><in>${a}</in><out>${out}</out></marker>`;
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE xmeml>',
    '<xmeml version="5">',
    '  <sequence>',
    `    <name>${xml(`${title} - feedback`)}</name>`,
    `    <duration>${Math.max(1, frames(version.duration, rate))}</duration>`,
    `    ${r}`,
    `    <timecode>${r}<string>00:00:00:00</string><frame>0</frame><displayformat>NDF</displayformat></timecode>`,
    `    <media><video><format><samplecharacteristics>${r}<width>${version.width || 1920}</width><height>${version.height || 1080}</height></samplecharacteristics></format><track/></video><audio><track/></audio></media>`,
    ...markers,
    '  </sequence>',
    '</xmeml>',
    '',
  ].join('\n');
}

module.exports = { toEdl, toFcpXml, timecode, rateOf };
