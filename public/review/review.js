import {
  h, mount, icon, button, api, apiWithRetry, newRequestId, toast, openDialog, field, confirmDialog,
  formatDate, formatDateZone, plural, draftStore, formatDeadline, isPast,
} from '/shared/util.js';
import { tr } from '/shared/i18n.js';
import { initLang, viewerControls, linkError, fatal as showFatal, expiryNote } from '/review/gate.js';
import { createPlayer } from '/shared/player.js';
import { renderComments, markersFrom } from '/shared/comments.js';
import { createComposer } from '/shared/composer.js';
import { applyBrand, brandMark } from '/shared/brand.js';
import { metaLine } from '/shared/client.js';
import { createCompare } from '/shared/compare.js';

const token = location.pathname.split('/').filter(Boolean).pop();
// /voorbeeld/video/<id>: het team bekijkt deze pagina precies zoals de klant, alleen-lezen.
const preview = location.pathname.startsWith('/voorbeeld/');
const base = preview ? `/api/preview/videos/${encodeURIComponent(token)}` : `/api/review/${encodeURIComponent(token)}`;
const urls = {
  comments: (vid) => `${base}/versions/${vid}/comments`,
  media: (vid) => (preview ? `/api/versions/${vid}/media` : `${base}/versions/${vid}/media`),
  poster: (vid) => (preview ? `/api/versions/${vid}/poster` : `${base}/versions/${vid}/poster`),
  hls: (vid) => (preview ? `/api/versions/${vid}/hls` : `${base}/versions/${vid}/hls`),
};

/**
 * Hoe deze versie wordt afgespeeld: via afspeelversies (kwaliteitskeuze), of het origineel als
 * downloaden voor deze link mag en de afspeelversies er nog niet zijn. Zonder downloadrecht is er
 * nooit een terugval naar het origineel.
 */
function playbackFor(v) {
  const pb = v.playback || { levels: [], original: true };
  const h_ = urls.hls(v.id);
  const hls = pb.levels.length ? {
    master: `${h_}/master.m3u8`, levels: pb.levels,
    levelPlaylist: (l) => `${h_}/${l}/index.m3u8`, levelFile: (l) => `${h_}/${l}/seg.m4s`,
  } : null;
  const src = !hls && pb.original ? urls.media(v.id) : null;
  let unavailable = null;
  if (!hls && !src) {
    unavailable = pb.failed
      ? tr('Deze video kan op dit moment niet worden afgespeeld. Neem contact op met het productieteam.')
      : tr('Deze video wordt voorbereid om af te spelen ({p}%). Deze pagina werkt zichzelf bij.', { p: Math.round((pb.progress || 0) * 100) });
  }
  return { hls, src, unavailable, waiting: !hls && !src && !pb.failed };
}
/** Bestand voor de vergelijkweergave: origineel als dat mag, anders een afspeelversie (max. 1080p). */
function compareSrc(v) {
  const pb = v.playback || { levels: [], original: true };
  if (pb.original) return urls.media(v.id);
  const lvl = pb.levels.find((l) => l.level <= 1080) || pb.levels.at(-1);
  return lvl ? `${urls.hls(v.id)}/${lvl.level}/seg.m4s` : '';
}
const root = document.getElementById('root');

const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* privémodus */ } },
};

// Anonieme sleutel om "mijn" nog niet verstuurde reacties te groeperen.
let reviewerKey = store.get('rt-reviewer-key');
if (!reviewerKey || !/^[A-Za-z0-9_-]{16,64}$/.test(reviewerKey)) {
  reviewerKey = newRequestId();
  store.set('rt-reviewer-key', reviewerKey);
}
const keyHeader = { 'x-reviewer-key': reviewerKey };

const state = { info: null, version: null, comments: [], activeId: null, player: null, composer: null, justSent: null };

const fatal = (title, message, iconName, retry) => showFatal(root, title, message, iconName, retry);

async function load(versionId) {
  if (!state.info) mount(root, h('div', { class: 'fatal' }, h('div', { class: 'spinner', role: 'status', 'aria-label': tr('Laden') })));
  try {
    state.info = await api('GET', base);
  } catch (err) {
    if (preview && err.status === 401) return fatal('Log eerst in', 'Deze voorbeeldweergave is alleen voor teamleden. Log in en open het voorbeeld opnieuw vanuit de video.', 'lock');
    if (!preview && linkError(root, err, { kind: 'share', token, onUnlocked: () => load(versionId), retry: () => load(versionId) })) return;
    return fatal(tr('Laden lukt niet'), err.message, 'alert', () => load(versionId));
  }
  initLang(state.info.language);
  applyBrand(state.info.brand);
  document.title = `${state.info.title} · ${state.info.brand?.name || 'Review'}`;
  if (!state.info.versions.length) {
    return fatal(state.info.title, preview
      ? 'Van deze video is nog geen versie gepubliceerd. De klant ziet nu alleen een wachtmelding (en de video staat niet in het portaal).'
      : tr('Er staat nog geen versie voor je klaar. Je kunt deze link bewaren: zodra het team een versie deelt, zie je die hier.'), 'clock', () => load());
  }
  const wanted = state.info.versions.find((v) => v.id === versionId) || state.info.versions[0];
  await showVersion(wanted);
}

async function showVersion(version) {
  if (state.version && version.id !== state.version.id) state.justSent = null;
  state.version = version;
  state.activeId = null;
  state.player?.destroy();
  state.composer?.destroy();
  try {
    state.comments = await api('GET', urls.comments(version.id), undefined, keyHeader);
  } catch (err) {
    if (err.status === 410) return load();
    state.comments = [];
    toast(`${err.message}`, 'error');
  }
  render();
}

async function refreshComments() {
  state.comments = await api('GET', urls.comments(state.version.id), undefined, keyHeader);
  drawComments();
}

const isApprover = () => state.info.role === 'approver';
const canAct = () => !preview && !state.info.archived && state.version.isLatest && ['in_review', 'changes_requested'].includes(state.version.status);
const myPending = () => {
  let n = 0;
  const walk = (list) => list.forEach((c) => { if (c.mine && c.pending) n++; walk(c.replies || []); });
  walk(state.comments);
  return n;
};

/** In gewone taal: wat betekent de status van deze versie voor de klant? */
function clientStatus(v) {
  if (state.info.archived) return { cls: 'is-closed', icon: 'history', title: tr('Afgerond en gearchiveerd'), text: tr('Je kunt de video nog bekijken, maar reageren en goedkeuren is niet meer mogelijk.') };
  if (!v.isLatest) return { cls: 'is-old', icon: 'history', title: tr('Oudere versie'), text: tr('Alleen om terug te kijken. Reageren en goedkeuren kan op de nieuwste versie.') };
  if (v.status === 'approved' && v.approval && !v.approval.revoked) return { cls: 'is-approved', icon: 'checkCircle', title: tr('Goedgekeurd'), text: tr('Goedgekeurd door {name} op {date}.', { name: v.approval.name, date: formatDateZone(v.approval.at) }) };
  if (v.status === 'approved') return { cls: 'is-approved', icon: 'checkCircle', title: tr('Goedgekeurd'), text: tr('Deze versie is goedgekeurd.') };
  if (v.status === 'changes_requested') return { cls: 'is-changes', icon: 'send', title: tr('Feedback ingeleverd'), text: isApprover() ? tr('Het team past de video aan. Je kunt nog aanvullen of deze versie alsnog goedkeuren.') : tr('Het team past de video aan. Je kunt nog aanvullen.') };
  if (v.status === 'in_review') return { cls: 'is-review', icon: 'eye', title: tr('Klaar voor jouw review'), text: isApprover() ? tr('Plaats reacties en verstuur je feedback, of keur deze versie goed.') : tr('Plaats reacties en verstuur daarna je feedback.') };
  return { cls: 'is-closed', icon: 'lock', title: tr('Tijdelijk gesloten'), text: tr('Deze versie staat op dit moment niet open voor review.') };
}

/**
 * Het team heeft een eerdere goedkeuring van deze versie ingetrokken (statuscorrectie). Leg uit wat
 * dat betekent en wat er nu nodig is, zonder technische termen.
 */
function revokedApprovalNote(v) {
  const a = v.approval;
  if (!a?.revoked || !v.isLatest) return null;
  const who = state.info.approver?.name;
  const next = isApprover()
    ? tr('Bekijk de versie opnieuw. Klopt alles, keur hem dan opnieuw goed; zo niet, verstuur je feedback.')
    : who ? tr('Er is een nieuwe goedkeuring van {name} nodig.', { name: who }) : tr('Er is een nieuwe goedkeuring van de akkoordgever nodig.');
  return h('div', { class: 'notice notice-warn r-revoked', role: 'note' }, icon('alert'),
    h('div', {}, h('strong', {}, tr('Eerdere goedkeuring ingetrokken')),
      h('p', { class: 'small' }, tr('{name} keurde deze versie goed op {date}. Het productieteam heeft die goedkeuring daarna ingetrokken op {revoked}, bijvoorbeeld omdat er nog iets moest worden aangepast.', { name: a.name, date: formatDateZone(a.at), revoked: formatDateZone(a.revokedAt) })),
      h('p', { class: 'small' }, next)));
}

/** Nog niet geplaatste tekst of nog niet verstuurde reacties (om per ongeluk weggaan te voorkomen). */
function unsentInput() {
  const text = !!state.composer?.hasUnsent?.() || [...document.querySelectorAll('.reply-box:not([hidden]) textarea')].some((t) => t.value.trim());
  return { text, pending: state.info && state.version ? myPending() : 0 };
}

/** Naar een andere video of het overzicht: eerst vragen als er iets niet is verstuurd. */
async function leaveTo(href) {
  const u = unsentInput();
  if (!u.text && !u.pending) { location.href = href; return; }
  const ok = await openDialog({
    title: tr('Pagina verlaten?'),
    body: h('ul', { class: 'facts' },
      u.text ? h('li', {}, icon('chat'), h('span', {}, tr('Je hebt een reactie getypt die nog niet is geplaatst.'))) : null,
      u.pending ? h('li', {}, icon('clock'), h('span', {}, tr('Je reacties zijn bewaard en al zichtbaar voor het team. Klaar? Klik dan nog op “Alle feedback ingeleverd”, zodat het team een melding krijgt.'))) : null),
    actions: [h('button', { class: 'btn btn-primary', value: 'cancel', formnovalidate: true }, tr('Blijven')),
      h('button', { class: 'btn btn-ghost', value: 'ok' }, tr('Toch verlaten'))],
  });
  if (ok === 'ok') { leaving = true; location.href = href; }
}
let leaving = false;
window.addEventListener('beforeunload', (e) => {
  if (leaving || preview || !state.info) return;
  if (unsentInput().text) { e.preventDefault(); e.returnValue = ''; }
});

/** Vorige/volgende video binnen het portaal waaruit deze link komt. */
function navBar(nav) {
  if (!nav || preview) return null;
  const link = (item, dir) => (item
    ? h('a', { class: `r-nav-link is-${dir}`, href: item.href, onClick: (e) => { e.preventDefault(); leaveTo(item.href); } },
      dir === 'prev' ? icon('arrowLeft') : null,
      h('span', { class: 'r-nav-text' }, h('span', { class: 'small muted' }, dir === 'prev' ? tr('Vorige video') : tr('Volgende video')), h('span', { class: 'truncate' }, item.title)),
      dir === 'next' ? icon('arrowRight') : null)
    : h('span', { class: `r-nav-link is-${dir} is-empty`, 'aria-hidden': 'true' }));
  return h('nav', { class: 'r-nav', 'aria-label': tr('Andere video’s') },
    link(nav.prev, 'prev'),
    h('span', { class: 'r-nav-pos small muted' }, tr('Video {i} van {n}', { i: nav.index, n: nav.total })),
    link(nav.next, 'next'));
}

let commentsEl;
let composerRequest = null;
let actionsEl;
let nameInput;
let emailInput;
/** Optioneel e-mailadres van de reviewer (de persoonlijke link levert het zelf aan). */
const authorEmail = () => emailInput?.value.trim() || undefined;
let statusHost;
let composeArea;

function render() {
  const { info, version } = state;
  const latest = info.versions[0];

  const pb = playbackFor(version);
  const player = createPlayer({
    src: pb.src,
    hls: pb.hls,
    unavailable: pb.unavailable,
    poster: version.hasPoster ? urls.poster(version.id) : undefined,
    duration: version.duration,
    watermark: info.watermark,
    audio: String(version.mimeType || '').startsWith('audio/'),
  });
  // Nog in voorbereiding: af en toe opnieuw kijken, zonder dat getypte tekst verloren gaat.
  if (pb.waiting) schedulePlaybackCheck(version.id);
  state.player = player;
  // Klantactiviteit: alleen de eerste keer afspelen per versie op deze pagina (niet in het teamvoorbeeld).
  if (!preview) {
    player.video.addEventListener('play', () => reportPlayback(version.id), { once: true });
    trackProgress(player.video, version);
  }
  player.onMarkerClick((id) => { selectComment(id, true); showDrawing(state.comments.find((c) => c.id === id)); });

  // ---- Kop: welke video en versie bekijk ik? ----
  const versionPicker = info.versions.length > 1
    ? h('label', { class: 'version-pick' }, h('span', { class: 'visually-hidden' }, tr('Kies versie')),
      h('select', { onChange: (e) => showVersion(info.versions.find((v) => v.id === Number(e.target.value))) },
        info.versions.map((v) => h('option', { value: v.id }, `${tr('Versie {n}', { n: v.number })}${v.isLatest ? ` · ${tr('nieuwste')}` : ''}`))))
    : null;
  if (versionPicker) versionPicker.querySelector('select').value = String(version.id);

  // Compacte kop: merk en terug naar het overzicht, dan titel met versie; taal rechts.
  const meta = metaLine(info.meta);
  const header = h('header', { class: 'r-header' },
    h('div', { class: 'r-header-inner' },
      h('div', { class: 'r-titles' },
        h('div', { class: 'r-brand' }, brandMark(info.brand, { size: 'sm' }),
          info.portal ? h('a', { class: 'r-back', href: info.portal.url, onClick: (e) => { e.preventDefault(); leaveTo(info.portal.url); } }, icon('arrowLeft'), info.portal.url.startsWith('/k/') ? tr('Naar het overzicht') : tr('Alle video’s van dit project')) : null),
        h('div', { class: 'r-title-row' },
          h('h1', { title: info.title }, info.title),
          h('span', { class: 'version-chip' }, h('strong', {}, tr('Versie {n}', { n: version.number })), version.isLatest ? h('span', { class: 'version-latest' }, tr('nieuwste')) : h('span', { class: 'version-old' }, tr('van {n}', { n: latest.number }))),
          versionPicker),
        h('div', { class: 'r-project truncate', title: [info.project.clientName, info.project.name, meta].filter(Boolean).join(' · ') }, [info.project.name, meta].filter(Boolean).join(' · '))),
      h('div', { class: 'r-version' },
        preview ? null : viewerControls(() => { const t = state.player?.video.currentTime || 0; render(); if (t) state.player.seek(t); }))),
    navBar(info.nav));

  statusHost = h('div', { class: 'r-status-host' });

  // ---- Identiteit ----
  let identity;
  if (isApprover()) {
    identity = h('div', { class: 'identity is-verified', title: tr('Aangewezen akkoordgever · bevestigd via je persoonlijke link') }, icon('shield'),
      h('div', {}, tr('Je reviewt als '), h('strong', {}, info.identity.name), h('span', { class: 'muted' }, ` · ${tr('akkoordgever')}`)));
  } else {
    nameInput = h('input', {
      type: 'text', id: 'reviewer-name', autocomplete: 'name', maxlength: '80', placeholder: tr('Bijv. Eva Jansen'),
      value: store.get('rt-reviewer-name') || '',
      onInput: (e) => { store.set('rt-reviewer-name', e.target.value.trim()); e.target.classList.remove('input-error'); },
    });
    emailInput = h('input', {
      type: 'email', id: 'reviewer-email', autocomplete: 'email', maxlength: '200', placeholder: tr('Bijv. eva@bedrijf.nl'),
      value: store.get('rt-reviewer-email') || '',
      onInput: (e) => store.set('rt-reviewer-email', e.target.value.trim()),
    });
    // Compact naast elkaar boven het invoerveld (zoals bij Vimeo); uitleg klein eronder.
    // Compact zoals bij Vimeo: twee velden op één regel; labels voor schermlezers, uitleg als tooltip.
    nameInput.placeholder = tr('Je naam');
    nameInput.title = tr('Zichtbaar bij je reacties, als “opgegeven naam” (niet geverifieerd).');
    emailInput.placeholder = tr('Je e-mailadres (optioneel)');
    emailInput.title = tr('Dan mailen we je als het team op je reactie antwoordt. We gebruiken je adres alleen daarvoor.');
    identity = h('div', { class: 'identity' },
      h('div', { class: 'identity-fields' },
        h('div', { class: 'identity-field' }, h('label', { for: 'reviewer-name', class: 'visually-hidden' }, tr('Je naam')), nameInput),
        h('div', { class: 'identity-field' }, h('label', { for: 'reviewer-email', class: 'visually-hidden' }, tr('Je e-mailadres (optioneel)')), emailInput)));
  }

  // ---- Reacties ----
  const composer = createComposer({
    player,
    drawing: !String(version.mimeType || '').startsWith('audio/'),
    draftKey: `review-draft-${token}-${version.id}`,
    placeholder: tr('Pauzeer op het juiste moment en typ hier je opmerking…'),
    onSubmit: async (body, timecode, { timecodeEnd, annotation } = {}) => {
      const authorName = reviewerName();
      if (authorName === null) return false;
      try {
        // Dezelfde request-id tot het lukt: opnieuw klikken na een fout plaatst de reactie niet dubbel.
        composerRequest ||= newRequestId();
        await apiWithRetry('POST', `${base}/versions/${version.id}/comments`, { body, timecode, timecodeEnd, annotation, authorName, authorEmail: authorEmail(), requestId: composerRequest }, keyHeader);
        composerRequest = null;
        await refreshComments();
        toast(tr('Reactie geplaatst en bewaard; het team kan hem zien. Klaar? Klik op “Alle feedback ingeleverd”.'), 'success');
        return true;
      } catch (err) {
        toast(`${err.message} ${tr('Je tekst is bewaard.')}`, 'error');
        return false;
      }
    },
  });
  state.composer = composer;

  commentsEl = h('div', { class: 'r-comments' });
  actionsEl = h('div', { class: 'r-actions', role: 'region', 'aria-label': tr('Alle feedback ingeleverd of goedkeuren') });
  // Mobiel: tijdens typen (toetsenbord open) wijkt de vaste actiebalk, zodat hij nooit invoer afdekt.
  const typing = (e) => e.target?.matches?.('textarea, input:not([type=checkbox]):not([type=radio]):not([type=range])');
  document.addEventListener('focusin', (e) => { if (typing(e)) document.body.classList.add('is-typing'); });
  document.addEventListener('focusout', (e) => { if (typing(e)) document.body.classList.remove('is-typing'); });

  const howTo = howToCard();
  // Minder gebruikte mogelijkheden onder "Meer": versies vergelijken en feedback downloaden.
  const compareBtn = info.versions.length > 1
    ? button(tr('Versies vergelijken'), { icon: 'compare', size: 'sm', variant: 'ghost', onClick: () => showCompare(version) })
    : null;
  const exportLinks = !preview ? h('span', { class: 'r-export small' }, icon('fileDown'), tr('Feedback downloaden:'),
    h('a', { href: `${base}/export.pdf` }, 'PDF'), h('a', { href: `${base}/export.csv` }, 'CSV')) : null;
  const more = compareBtn || exportLinks ? h('details', { class: 'r-more' },
    h('summary', { class: 'btn btn-sm btn-ghost' }, icon('more'), h('span', { class: 'btn-label' }, tr('Meer'))),
    h('div', { class: 'r-more-menu' }, compareBtn, exportLinks)) : null;
  const download = info.allowDownload
    ? h('a', { class: 'btn btn-sm btn-ghost', href: `${base}/versions/${version.id}/download` }, icon('download'), h('span', { class: 'btn-label' }, tr('Download')))
    : null;
  composeArea = h('div', { class: 'r-compose-area', hidden: !canAct() }, identity, composer.el);

  mount(root,
    preview ? h('div', { class: 'preview-bar', role: 'note' }, icon('eye'),
      h('span', {}, h('strong', {}, 'Voorbeeld: '), 'zo ziet de klant deze video via een reviewlink of het portaal. Interne notities en niet-gepubliceerde versies zijn verborgen; reageren is hier uitgeschakeld.'),
      h('a', { href: `/video/${info.preview.videoId}`, class: 'btn btn-sm btn-secondary' }, icon('arrowLeft'), h('span', { class: 'btn-label' }, 'Terug naar de werkplek'))) : null,
    header,
    h('main', { class: 'r-main' },
      h('section', { class: 'r-stage', 'aria-label': 'Video' }, player.el,
        h('div', { class: 'r-stage-foot small muted' },
          h('span', {}, tr('Je bekijkt Versie {n} van {total}', { n: version.number, total: latest.number }), version.sharedAt ? ` · ${tr('gedeeld {date}', { date: formatDate(version.sharedAt) })}` : ''),
          h('span', { class: 'r-stage-actions' }, download, more)),
        canAct() ? howTo : null,
        preview ? null : expiryNote(info.linkExpiresAt)),
      // Eén paneel zoals bij Vimeo: status bovenaan, reacties in het midden (scrollen), invoer altijd onderaan.
      h('aside', { class: 'r-panel', 'aria-label': tr('Reacties') },
        statusHost,
        h('div', { class: 'r-comments-head' }, h('h2', {}, tr('Reacties')), h('span', { class: 'small muted', id: 'comment-count' })),
        commentsEl,
        composeArea)),
    actionsEl);
  drawStatus();
  drawComments();
}

/**
 * Status, ronde en bevestiging bovenaan het paneel. Wordt na versturen of goedkeuren opnieuw
 * getekend zonder de speler of het invoerveld te vervangen.
 */
function drawStatus() {
  const { info, version } = state;
  const latest = info.versions[0];
  const status = clientStatus(version);
  const statusCard = h('section', { class: `r-status ${status.cls}`, 'aria-live': 'polite' },
    icon(status.icon),
    h('div', {}, h('strong', {}, status.title), h('p', {}, status.text)),
    !version.isLatest ? button(tr('Naar Versie {n}', { n: latest.number }), { size: 'sm', onClick: () => showVersion(latest) }) : null);
  // Ronde, deadline (alleen als die echt is ingesteld) en wat er is aangepast, bij precies deze versie.
  const open = version.isLatest && ['in_review', 'changes_requested'].includes(version.status) && !info.archived;
  const r = version.round;
  const deadline = r?.deadline && open ? r.deadline : null;
  const roundCard = deadline || r?.note || version.changeNote ? h('section', { class: 'r-round', 'aria-label': tr('Reviewronde') },
    r ? h('div', { class: 'r-round-head' }, icon('history'), h('strong', {}, tr('Reviewronde {n}', { n: r.number }))) : null,
    deadline ? h('p', { class: isPast(deadline) ? 'r-deadline is-past' : 'r-deadline' }, icon('clock'), tr('Graag je reactie vóór {date}', { date: formatDeadline(deadline) })) : null,
    deadline && isPast(deadline) ? h('p', { class: 'small' }, tr('Deze datum is verstreken. Je kunt nog steeds reageren en feedback versturen.')) : null,
    r?.note ? h('p', { class: 'r-round-note' }, r.note) : null,
    version.changeNote ? h('div', { class: 'r-change' }, h('strong', {}, tr('Aangepast in versie {n}', { n: version.number })), h('p', {}, version.changeNote)) : null) : null;
  mount(statusHost, state.justSent ? sentConfirmation() : null, statusCard, revokedApprovalNote(version), roundCard);
  if (composeArea) composeArea.hidden = !canAct();
  if (actionsEl) actionsEl.hidden = !canAct();
}

/** Na versturen of goedkeuren: gegevens opnieuw ophalen en alleen het paneel bijwerken. */
async function refreshAfterAction(versionId) {
  try {
    state.info = await api('GET', base);
    const v = state.info.versions.find((x) => x.id === versionId);
    if (!v || v.id !== state.version.id) return load(versionId);
    state.version = v;
    state.comments = await api('GET', urls.comments(v.id), undefined, keyHeader);
  } catch {
    return load(versionId);
  }
  drawStatus();
  drawComments();
  statusHost.scrollIntoView({ block: 'nearest' });
}

const reportedPlayback = new Set();
function reportPlayback(versionId) {
  if (reportedPlayback.has(versionId)) return;
  reportedPlayback.add(versionId);
  const visitorName = isApprover() ? undefined : (store.get('rt-reviewer-name') || undefined);
  // Eén request-id: een herhaalpoging na een verbindingsfout telt niet dubbel. Mislukt het, dan niets doen.
  apiWithRetry('POST', `${base}/activity`, { type: 'playback_started', versionId, requestId: newRequestId(), visitorName }).catch(() => {});
}

/**
 * Hoeveel procent van de versie echt is afgespeeld (unieke seconden, dus terugspoelen telt niet dubbel
 * en vooruitspringen telt niet mee). Melden bij pauze, einde, elke 15 seconden en bij het sluiten.
 */
function trackProgress(video, version) {
  const seen = new Set();
  let sent = 0;
  let timer = null;
  const percent = () => {
    const d = video.duration || version.duration;
    return d ? Math.min(100, Math.round((seen.size / Math.max(1, Math.ceil(d))) * 100)) : 0;
  };
  const send = (closing = false) => {
    const p = percent();
    if (p <= sent) return;
    sent = p;
    const body = { type: 'progress', versionId: version.id, progress: p };
    if (closing) {
      fetch(`${base}/activity`, { method: 'POST', keepalive: true, credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-requested-with': 'review-tool' }, body: JSON.stringify(body) }).catch(() => {});
    } else api('POST', `${base}/activity`, body).catch(() => {});
  };
  video.addEventListener('timeupdate', () => { if (!video.paused && !video.seeking) seen.add(Math.floor(video.currentTime)); });
  video.addEventListener('play', () => { clearInterval(timer); timer = setInterval(() => { if (!video.isConnected) clearInterval(timer); else send(); }, 15_000); });
  video.addEventListener('pause', () => { clearInterval(timer); send(); });
  video.addEventListener('ended', () => send());
  window.addEventListener('pagehide', () => send(true));
}

function howToCard() {
  // Altijd ingeklapt; de klant klapt hem zelf open. (Een oude bewaarde stand uit 0.8.0 telt niet meer.)
  const details = h('details', { class: 'howto' },
    h('summary', {}, icon('info'), tr('Zo werkt het')),
    h('ol', {},
      h('li', {}, h('strong', {}, tr('Reageer op het juiste moment. ')), tr('Pauzeer de video en typ je opmerking; het tijdstip wordt automatisch gekoppeld.')),
      h('li', {}, h('strong', {}, tr('Klaar? ')), tr('Je reacties worden direct bewaard en zijn zichtbaar voor het team, ook als je de pagina sluit. Klik als je klaar bent op “Alle feedback ingeleverd”: dan krijgt het team een melding.')),
      isApprover()
        ? h('li', {}, h('strong', {}, tr('Akkoord? ')), tr('Klik op “Goedkeuren”. Je goedkeuring geldt alleen voor deze versie.'))
        : h('li', {}, state.info.approver ? tr('Goedkeuren doet {name} via een persoonlijke link.', { name: state.info.approver.name }) : tr('Goedkeuren doet de aangewezen akkoordgever via een persoonlijke link.'))));
  return details;
}

function sentConfirmation() {
  const s = state.justSent;
  return h('div', { class: 'notice notice-ok', role: 'status' }, icon('checkCircle'),
    h('div', {}, h('strong', {}, s.type === 'approved' ? tr('Versie {n} is goedgekeurd.', { n: s.number }) : tr('Je feedback is ingeleverd.')),
      h('div', { class: 'small' }, s.type === 'approved' ? tr('Het team ziet je goedkeuring direct. Dank je wel!') : tr('{count} ingeleverd op {date}. Het team gaat ermee aan de slag.', { count: plural(s.count, tr('reactie'), tr('reacties')), date: formatDate(s.at) }))));
}

function reviewerName() {
  if (isApprover()) return state.info.identity.name;
  const name = nameInput.value.trim();
  if (!name) {
    nameInput.classList.add('input-error');
    nameInput.focus();
    toast(tr('Vul eerst je naam in, zodat het team weet van wie de feedback komt.'), 'error');
    return null;
  }
  return name;
}

function drawComments() {
  renderComments(commentsEl, state.comments, {
    mode: 'client',
    canWrite: canAct(),
    activeId: state.activeId,
    onSeek: (t, id, c) => { state.player.seek(t); selectComment(id, false); showDrawing(c); },
    onPlayRange: (start, end, id) => { selectComment(id, false); state.player.showAnnotation(null); state.player.playRange(start, end); },
    onReply: async (parentId, body) => {
      const authorName = reviewerName();
      if (authorName === null) return false;
      try {
        await apiWithRetry('POST', `${base}/versions/${state.version.id}/comments`, { body, parentId, authorName, authorEmail: authorEmail(), requestId: newRequestId() }, keyHeader);
        await refreshComments();
        toast(tr('Antwoord geplaatst'), 'success');
        return true;
      } catch (err) { toast(`${err.message} ${tr('Je tekst is bewaard.')}`, 'error'); return false; }
    },
    onDelete: async (id) => {
      // Al ingeleverd: het team heeft hem misschien gezien, dus eerst bevestigen.
      const c = state.comments.find((x) => x.id === id);
      if (c && !c.pending && !(await confirmDialog({ title: tr('Reactie verwijderen?'), body: tr('Het team heeft deze reactie mogelijk al gezien. Na verwijderen staat hij niet meer bij de video.'), confirmLabel: tr('Verwijderen'), danger: true }))) { drawComments(); return; }
      try {
        await api('DELETE', `${base}/comments/${id}`, undefined, keyHeader);
        await refreshComments();
        toast(tr('Reactie verwijderd'));
      } catch (err) { toast(err.message, 'error'); drawComments(); }
    },
  });
  state.player.setMarkers(markersFrom(state.comments, state.activeId));
  const countEl = document.getElementById('comment-count');
  if (countEl) countEl.textContent = state.comments.length ? plural(state.comments.length, tr('reactie'), tr('reacties')) : '';
  drawActions();
}

/** Onderbalk: feedback versturen en (alleen akkoordgever) goedkeuren. */
function drawActions() {
  if (!actionsEl) return;
  actionsEl.hidden = !canAct();
  if (!canAct()) return;
  const n = myPending();
  const feedbackBtn = button(n ? tr('Alle feedback ingeleverd ({n})', { n }) : tr('Alle feedback ingeleverd'), { icon: 'send', variant: isApprover() ? 'secondary' : 'primary', size: 'lg', onClick: submitFeedback });
  const approveBtn = isApprover() ? button(tr('Goedkeuren'), { icon: 'checkCircle', variant: 'approve', size: 'lg', onClick: approve, 'aria-label': tr('Versie {n} goedkeuren', { n: state.version.number }) }) : null;
  const hint = n
    ? h('span', { class: 'r-actions-hint is-pending' }, icon('clock'), tr('{count} bewaard, nog niet ingeleverd', { count: plural(n, tr('reactie'), tr('reacties')) }))
    : h('span', { class: 'r-actions-hint' }, isApprover() ? tr('Alles bekeken? Lever je feedback in of keur Versie {n} goed.', { n: state.version.number }) : tr('Alle reacties ingeleverd.'));
  mount(actionsEl, h('div', { class: 'r-actions-inner' }, hint, h('div', { class: 'r-actions-buttons' }, feedbackBtn, approveBtn)));
}

/** Twee gepubliceerde versies naast elkaar (alleen-lezen). */
let compareView = null;
function showCompare(current) {
  const { info } = state;
  state.player?.destroy();
  state.composer?.destroy();
  const versions = info.versions.map((v) => ({
    id: v.id, number: v.number, label: tr('Versie {n}', { n: v.number }),
    sub: `${v.isLatest ? `${tr('nieuwste')} · ` : ''}${clientStatusText(v.status)}`,
    src: compareSrc(v), poster: v.hasPoster ? urls.poster(v.id) : undefined, duration: v.duration,
  }));
  const other = info.versions.find((v) => v.id !== current.id);
  compareView = createCompare({ versions, a: other.id, b: current.id });
  mount(root,
    h('header', { class: 'r-header' }, h('div', { class: 'r-header-inner' },
      h('div', { class: 'r-titles' }, h('div', { class: 'r-brand' }, brandMark(info.brand, { size: 'sm' })), h('h1', {}, `${tr('Versies vergelijken')} · ${info.title}`)),
      button(tr('Terug naar de video'), { icon: 'arrowLeft', onClick: () => { compareView.destroy(); compareView = null; showVersion(current); } }))),
    h('main', { class: 'r-compare' }, compareView.el, h('p', { class: 'small muted' }, tr('Alleen-lezen. Reageren en feedback versturen doe je op de nieuwste versie.'))));
}
const clientStatusText = (s) => tr({ in_review: 'klaar voor review', changes_requested: 'feedback ingeleverd', approved: 'goedgekeurd' }[s] || 'gesloten');

function showDrawing(c) {
  state.player.pause();
  state.player.showAnnotation(c?.annotation || null);
}

function selectComment(id, scroll) {
  state.activeId = id;
  drawComments();
  if (scroll) document.getElementById(`comment-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function submitFeedback() {
  const authorName = reviewerName();
  if (authorName === null) return;
  const v = state.version;
  const n = myPending();
  const draftKey = `review-feedback-${token}-${v.id}`;
  const message = h('textarea', { rows: '3', placeholder: n ? tr('Optioneel: algemene toelichting voor het team') : tr('Wat moet er veranderen?'), maxlength: '5000', value: draftStore.get(draftKey) });
  message.addEventListener('input', () => draftStore.set(draftKey, message.value));
  // Eén request-id per verzendactie: ook als je opnieuw klikt na een fout, telt de server hem maar één keer.
  const requestId = newRequestId();
  let result = null;
  await openDialog({
    title: tr('Alle feedback ingeleverd voor Versie {n}?', { n: v.number }),
    body: [
      h('p', {}, n
        ? [tr('Je levert '), h('strong', {}, plural(n, tr('reactie'), tr('reacties'))), tr(' in. Het team krijgt een melding en gaat de video aanpassen.')]
        : tr('Je hebt nog geen eigen reacties geplaatst. Schrijf hieronder wat er moet veranderen, of annuleer en plaats eerst reacties op de juiste momenten.')),
      field(n ? tr('Toelichting (optioneel)') : tr('Toelichting'), message),
    ],
    actions: [h('button', { class: 'btn btn-ghost', value: 'cancel', formnovalidate: true }, tr('Annuleren')),
      h('button', { class: 'btn btn-primary', value: 'ok' }, icon('send'), h('span', { class: 'btn-label' }, tr('Ja, alles ingeleverd')))],
    onSubmit: async () => {
      if (!n && !message.value.trim()) { message.classList.add('input-error'); message.focus(); return false; }
      try {
        result = await apiWithRetry('POST', `${base}/versions/${v.id}/feedback`, { authorName, message: message.value, requestId }, keyHeader);
      } catch (err) {
        toast(`${err.message} ${tr('Je tekst is bewaard; probeer het opnieuw.')}`, 'error');
        return false;
      }
    },
  });
  if (!result) return;
  draftStore.set(draftKey, '');
  state.justSent = { type: 'feedback', count: result.commentCount, at: new Date().toISOString() };
  toast(tr('Je feedback is ingeleverd. Het team krijgt een melding.'), 'success');
  await refreshAfterAction(v.id);
}

async function approve() {
  const v = state.version;
  const requestId = newRequestId();
  let result = null;
  const pendingNote = myPending()
    ? h('div', { class: 'notice notice-warn' }, icon('clock'), h('span', {}, tr('Je hebt {count} die nog niet zijn ingeleverd. Die blijven zichtbaar voor het team, maar keuren deze versie niet af.', { count: plural(myPending(), tr('reactie'), tr('reacties')) })))
    : null;
  await openDialog({
    title: tr('Versie {n} goedkeuren?', { n: v.number }),
    body: [
      h('p', { class: 'approve-what' }, h('strong', {}, state.info.title), h('span', { class: 'approve-version' }, tr('Versie {n}', { n: v.number }))),
      h('p', { class: 'small muted' }, tr('Je goedkeuring wordt vastgelegd met je naam ({name}), datum en tijd, en geldt alleen voor deze versie.', { name: state.info.identity.name })),
      pendingNote,
    ],
    actions: [h('button', { class: 'btn btn-ghost', value: 'cancel', formnovalidate: true }, tr('Annuleren')),
      h('button', { class: 'btn btn-approve', value: 'ok' }, icon('checkCircle'), h('span', { class: 'btn-label' }, tr('Ja, keur Versie {n} goed', { n: v.number })))],
    onSubmit: async () => {
      try {
        result = await apiWithRetry('POST', `${base}/versions/${v.id}/approve`, { confirm: true, versionNumber: v.number, requestId }, keyHeader);
      } catch (err) {
        toast(err.message, 'error');
        if (err.status === 409) { load(); return true; }
        return false;
      }
    },
  });
  if (!result) return;
  state.justSent = { type: 'approved', number: v.number };
  toast(tr('Versie {n} is goedgekeurd. Dank je wel!', { n: v.number }), 'success');
  await refreshAfterAction(v.id);
}

let playbackTimer = null;
function schedulePlaybackCheck(versionId) {
  clearTimeout(playbackTimer);
  playbackTimer = setTimeout(async () => {
    try {
      const fresh = await api('GET', base);
      const v = fresh.versions.find((x) => x.id === versionId);
      if (v?.playback.levels.length && state.version?.id === versionId && !unsentInput().text) {
        state.info = fresh;
        await showVersion(v);
        return;
      }
    } catch { /* volgende poging */ }
    if (state.version?.id === versionId) schedulePlaybackCheck(versionId);
  }, 10_000);
}

// Houd reacties van andere reviewers en het team actueel.
setInterval(() => {
  if (document.visibilityState === 'visible' && state.version && !compareView && !document.querySelector('.reply-box:not([hidden]) textarea, dialog[open]')) {
    refreshComments().catch(() => {});
  }
}, 30_000);

load();
