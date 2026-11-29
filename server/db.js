'use strict';
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  client_name TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL
);

-- De zichtbare titel hoort bij de video, niet bij een bestand.
CREATE TABLE IF NOT EXISTS videos (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  approver_name TEXT NOT NULL DEFAULT '',
  approver_email TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Technische bestandsgegevens per versie. stored_name verandert nooit.
CREATE TABLE IF NOT EXISTS versions (
  id INTEGER PRIMARY KEY,
  video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  original_filename TEXT NOT NULL,
  stored_name TEXT NOT NULL UNIQUE,
  extension TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  duration_seconds REAL,
  width INTEGER,
  height INTEGER,
  has_poster INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  shared_at TEXT,
  uploaded_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE (video_id, number)
);

CREATE TABLE IF NOT EXISTS status_events (
  id INTEGER PRIMARY KEY,
  version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status TEXT NOT NULL,
  event TEXT NOT NULL,
  actor_type TEXT NOT NULL,
  actor_label TEXT NOT NULL,
  actor_user_id INTEGER REFERENCES users(id),
  share_link_id INTEGER REFERENCES share_links(id),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

-- Eén link per video blijft gelijk over versies heen. role: reviewer | approver.
CREATE TABLE IF NOT EXISTS share_links (
  id INTEGER PRIMARY KEY,
  video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  approver_name TEXT NOT NULL DEFAULT '',
  approver_email TEXT NOT NULL DEFAULT '',
  allow_download INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  revoked_by INTEGER REFERENCES users(id),
  last_used_at TEXT
);

CREATE TABLE IF NOT EXISTS feedback_rounds (
  id INTEGER PRIMARY KEY,
  version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  share_link_id INTEGER REFERENCES share_links(id),
  reviewer_name TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0,
  message TEXT NOT NULL DEFAULT '',
  comment_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY,
  version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  parent_id INTEGER REFERENCES comments(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  timecode REAL,
  author_name TEXT NOT NULL,
  author_type TEXT NOT NULL, -- team | guest | approver
  user_id INTEGER REFERENCES users(id),
  share_link_id INTEGER REFERENCES share_links(id),
  reviewer_key TEXT,
  round_id INTEGER REFERENCES feedback_rounds(id),
  resolved_at TEXT,
  resolved_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS approvals (
  id INTEGER PRIMARY KEY,
  version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  share_link_id INTEGER NOT NULL REFERENCES share_links(id),
  approver_name TEXT NOT NULL,
  approver_email TEXT NOT NULL,
  ip TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS uploads (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  original_filename TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  received_bytes INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- Toegang per project voor teamleden zonder beheerdersrol.
-- level: view (bekijken/reageren) < upload < publish (publiceren/delen) < manage (beheren)
CREATE TABLE IF NOT EXISTS project_members (
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  level TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, user_id)
);

-- Merken voor de klantweergave (logo, naam, accentkleur). Een project kiest er één.
CREATE TABLE IF NOT EXISTS brands (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  accent_color TEXT NOT NULL,
  logo_key TEXT,
  logo_mime TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Eén stabiele link per project naar het klantportaal. Vervangen = oude intrekken + nieuwe maken.
CREATE TABLE IF NOT EXISTS project_links (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  revoked_by INTEGER REFERENCES users(id),
  last_used_at TEXT
);

-- Briefing en referenties per project: tekst, link of bestand; standaard intern.
CREATE TABLE IF NOT EXISTS briefing_items (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, -- text | link | file
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'internal', -- internal | client
  file_key TEXT,
  file_name TEXT,
  file_mime TEXT,
  file_size INTEGER,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  trashed_at TEXT,
  trashed_by INTEGER
);

-- Reviewrondes per video. Een ronde ontstaat alleen bij publiceren, met een expliciete keuze van het team.
CREATE TABLE IF NOT EXISTS review_rounds (
  id INTEGER PRIMARY KEY,
  video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  deadline_at TEXT,            -- ISO 8601 (UTC); alleen informatief, verandert nooit een status
  client_note TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE (video_id, number)
);

-- Feedbacktaak: hooguit één per reactie (dus nooit dubbel bij opnieuw klikken of opnieuw proberen).
CREATE TABLE IF NOT EXISTS comment_tasks (
  id INTEGER PRIMARY KEY,
  comment_id INTEGER NOT NULL UNIQUE REFERENCES comments(id) ON DELETE CASCADE,
  assignee_id INTEGER REFERENCES users(id),
  priority TEXT NOT NULL DEFAULT 'normal',   -- low | normal | high
  due_date TEXT,                             -- JJJJ-MM-DD (een dag, geen tijdstip)
  status TEXT NOT NULL DEFAULT 'open',       -- open | in_progress | done
  note TEXT NOT NULL DEFAULT '',             -- interne toelichting
  unassigned_note TEXT,                      -- bijv. "Freek heeft geen toegang meer"
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by INTEGER REFERENCES users(id)
);

-- Definitieve oplevering: verwijst blijvend naar één exacte versie en de klantgoedkeuring die
-- bij het vrijgeven gold. Geen kopie van het bestand. Per video hooguit één actieve oplevering;
-- terugnemen en vervangen sluiten de rij af (withdrawn_*), zodat de geschiedenis blijft staan.
CREATE TABLE IF NOT EXISTS deliveries (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  approval_id INTEGER NOT NULL REFERENCES approvals(id) ON DELETE CASCADE,
  released_by INTEGER REFERENCES users(id),
  released_at TEXT NOT NULL,
  request_id TEXT,
  withdrawn_at TEXT,
  withdrawn_by INTEGER REFERENCES users(id),
  withdrawn_reason TEXT,
  replaced_by INTEGER REFERENCES deliveries(id)
);

-- Afzonderlijke, intrekbare link die alleen de vrijgegeven opleveringen van één project toont.
CREATE TABLE IF NOT EXISTS delivery_links (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  revoked_by INTEGER REFERENCES users(id),
  last_used_at TEXT
);

-- Passieve klantactiviteit (geopend, afspelen gestart, download aangevraagd). Alleen wat de
-- server waarnam; geen tokens, IP-adressen of apparaatkenmerken. Wordt na de bewaartermijn
-- opgeruimd en verandert nooit een status, taak of goedkeuring.
CREATE TABLE IF NOT EXISTS client_activity (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  video_id INTEGER REFERENCES videos(id) ON DELETE CASCADE,
  version_id INTEGER REFERENCES versions(id) ON DELETE CASCADE,
  delivery_id INTEGER REFERENCES deliveries(id) ON DELETE CASCADE,
  type TEXT NOT NULL,          -- portal_opened | review_opened | playback_started | delivery_opened | download_requested
  source TEXT NOT NULL,        -- review_link | approver_link | portal | delivery_link
  link_key TEXT NOT NULL,      -- bijv. "share:12" (intern id, nooit het token)
  source_label TEXT NOT NULL,  -- "Via akkoordlink van Joris"
  visitor_name TEXT,           -- alleen door de bezoeker zelf opgegeven (niet geverifieerd)
  request_id TEXT,
  created_at TEXT NOT NULL
);

-- Klanten (bouwronde 5): een klant heeft projecten en één vast klantportaal. Projecten worden
-- alleen expliciet aan een klant gekoppeld (nooit op basis van een overeenkomende naam).
CREATE TABLE IF NOT EXISTS clients (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  brand_id INTEGER REFERENCES brands(id),
  language TEXT NOT NULL DEFAULT 'nl',   -- standaardtaal van de klantweergave: nl | en
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL
);

-- Link naar het klantportaal (alle zichtbare projecten van één klant). Met approver_email is het een
-- persoonlijke link van een akkoordgever: alleen dan mag er (per video, als aangewezen akkoordgever)
-- worden goedgekeurd.
CREATE TABLE IF NOT EXISTS client_links (
  id INTEGER PRIMARY KEY,
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL DEFAULT '',
  approver_name TEXT NOT NULL DEFAULT '',
  approver_email TEXT NOT NULL DEFAULT '',
  password_hash TEXT,
  password_set_at TEXT,
  expires_at TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  revoked_by INTEGER REFERENCES users(id),
  last_used_at TEXT
);

-- Persoonlijke inbox (bouwronde 5, fase C). Eén rij per ontvanger; dedupe_key voorkomt dubbele meldingen
-- bij herhaalpogingen. Titel en tekst zijn een momentopname; bij tonen en openen wordt opnieuw
-- gecontroleerd of de ontvanger nog toegang heeft (zo niet: de melding wordt niet getoond).
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  project_id INTEGER,
  video_id INTEGER,
  version_id INTEGER,
  comment_id INTEGER,
  task_id INTEGER,
  delivery_id INTEGER,
  actor_label TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  dedupe_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  read_at TEXT,
  UNIQUE (user_id, dedupe_key)
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, id);

-- Volgen: projecten (feedback, goedkeuringen, opleveringen) en gesprekken (antwoorden op een reactie).
-- state 'on' = volgen, 'off' = bewust niet (wordt dan ook niet automatisch weer aangezet).
CREATE TABLE IF NOT EXISTS follows (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  target_id INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'on',
  auto INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, kind, target_id)
);

-- Afspeelversies (bouwronde 5, fase D): per versie een of meer kwaliteiten (HLS, fMP4 in één bestand
-- per kwaliteit). Het origineel blijft onaangeroerd. level = korte zijde in pixels (720, 1080, 1440, 2160).
CREATE TABLE IF NOT EXISTS version_variants (
  version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  level INTEGER NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  bandwidth INTEGER NOT NULL,
  codecs TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (version_id, level)
);

-- Verwerking van afspeelversies op de achtergrond (één taak per versie).
CREATE TABLE IF NOT EXISTS media_jobs (
  id INTEGER PRIMARY KEY,
  version_id INTEGER NOT NULL UNIQUE REFERENCES versions(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'queued',   -- queued | running | done | failed
  progress REAL NOT NULL DEFAULT 0,        -- 0..1
  levels TEXT NOT NULL DEFAULT '[]',       -- geplande kwaliteiten (JSON)
  current_level INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  source_info TEXT,                        -- JSON: afmetingen, rotatie, HDR, audio
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT
);

-- Opgeslagen zoekopdrachten per gebruiker (alleen de zoekvraag; resultaten worden altijd opnieuw
-- en met de actuele rechten berekend).
CREATE TABLE IF NOT EXISTS saved_searches (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  query TEXT NOT NULL,
  filters TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

-- Bouwronde 6: vragen van het team aan de klant (los van interne feedbacktaken).
CREATE TABLE IF NOT EXISTS client_questions (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  video_id INTEGER REFERENCES videos(id) ON DELETE CASCADE,
  version_id INTEGER REFERENCES versions(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  request_id TEXT,
  withdrawn_at TEXT,
  withdrawn_by INTEGER,
  answer TEXT,
  answered_at TEXT,
  answer_name TEXT,
  answer_verified INTEGER NOT NULL DEFAULT 0,
  answer_source TEXT,
  answer_link_key TEXT,
  answer_request_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_questions_project ON client_questions(project_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_questions_request ON client_questions(project_id, created_by, request_id) WHERE request_id IS NOT NULL;

-- Bouwronde 7: persoonlijk vastgezette projecten (per gebruiker; verleent geen toegang).
CREATE TABLE IF NOT EXISTS project_pins (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, project_id)
);

-- Instellingen die een beheerder kan wijzigen (bijv. bewaartermijn klantactiviteit).
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Eenmalige gegevensmigraties (zie migrate()).
CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_videos_project ON videos(project_id);
CREATE INDEX IF NOT EXISTS idx_briefing_project ON briefing_items(project_id);
CREATE INDEX IF NOT EXISTS idx_project_links_project ON project_links(project_id);
CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON comment_tasks(assignee_id);
CREATE INDEX IF NOT EXISTS idx_rounds_video ON review_rounds(video_id);
CREATE INDEX IF NOT EXISTS idx_versions_video ON versions(video_id);
CREATE INDEX IF NOT EXISTS idx_deliveries_project ON deliveries(project_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_deliveries_active ON deliveries(video_id) WHERE withdrawn_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_delivery_links_project ON delivery_links(project_id);
CREATE INDEX IF NOT EXISTS idx_activity_project ON client_activity(project_id, created_at);
CREATE INDEX IF NOT EXISTS idx_activity_dedupe ON client_activity(link_key, type, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS uq_activity_request ON client_activity(link_key, request_id) WHERE request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_comments_version ON comments(version_id);
CREATE INDEX IF NOT EXISTS idx_events_version ON status_events(version_id);
`;

// Kolommen die later zijn toegevoegd; bestaande databases krijgen ze hier alsnog.
const COLUMNS = [
  ['feedback_rounds', 'request_id', 'TEXT'],
  ['approvals', 'request_id', 'TEXT'],
  ['comments', 'request_id', 'TEXT'],
  ['uploads', 'updated_at', 'TEXT'],
  // Rollen: bestaande accounts worden beheerder, zodat ze na de update alles blijven kunnen.
  ['users', 'role', "TEXT NOT NULL DEFAULT 'admin'"],
  ['users', 'disabled_at', 'TEXT'],
  // Archief en prullenbak (zacht verwijderen; bestanden blijven tot definitief verwijderen).
  ['projects', 'archived_at', 'TEXT'],
  ['projects', 'archived_by', 'INTEGER'],
  ['projects', 'trashed_at', 'TEXT'],
  ['projects', 'trashed_by', 'INTEGER'],
  ['videos', 'archived_at', 'TEXT'],
  ['videos', 'archived_by', 'INTEGER'],
  ['videos', 'trashed_at', 'TEXT'],
  ['videos', 'trashed_by', 'INTEGER'],
  ['versions', 'trashed_at', 'TEXT'],
  ['versions', 'trashed_by', 'INTEGER'],
  // Waarvoor een upload bedoeld is, zodat rechten al bij het begin gecontroleerd worden.
  ['uploads', 'project_id', 'INTEGER'],
  ['uploads', 'video_id', 'INTEGER'],
  // Bouwronde 2: klantportaal, merken, opleveringen, briefing en interne reacties.
  ['uploads', 'purpose', "TEXT NOT NULL DEFAULT 'video'"],
  ['projects', 'brand_id', 'INTEGER'],
  ['projects', 'portal_intro', "TEXT NOT NULL DEFAULT ''"],
  ['videos', 'kind', 'TEXT'],
  ['videos', 'aspect_ratio', 'TEXT'],
  ['videos', 'channel', "TEXT NOT NULL DEFAULT ''"],
  // Reviewlinks die automatisch bij een projectlink horen (één per video).
  ['share_links', 'project_link_id', 'INTEGER'],
  // Teamreacties: intern (alleen team) of zichtbaar voor de klant.
  ['comments', 'internal', 'INTEGER NOT NULL DEFAULT 0'],
  // Bouwronde 3: reviewrondes, tijdsbereiken en annotaties.
  ['projects', 'rounds_included', 'INTEGER'],
  ['videos', 'rounds_included', 'INTEGER'],
  // Thumbnail voor alle versies: de versie waarvan de eigen thumbnail naar elke (nieuwe) versie gaat (0.10.0).
  ['videos', 'poster_version_id', 'INTEGER'],
  ['videos', 'watermark', 'INTEGER NOT NULL DEFAULT 0'],
  ['client_activity', 'progress', 'INTEGER'],
  ['versions', 'round_id', 'INTEGER'],
  ['versions', 'change_note', "TEXT NOT NULL DEFAULT ''"],
  ['versions', 'share_request_id', 'TEXT'],
  ['comments', 'timecode_end', 'REAL'],
  // Optioneel e-mailadres van een klant, voor een mail als het team zichtbaar antwoordt (0.10.0).
  ['comments', 'author_email', 'TEXT'],
  // Herinnering verstuurd voor niet-ingeleverde klantreacties (na 24 uur, eenmalig) (0.11.0).
  ['comments', 'reminded_at', 'TEXT'],
  ['comments', 'annotation', 'TEXT'],
  // Bouwronde 4: definitieve opleveringen.
  ['projects', 'delivery_note', "TEXT NOT NULL DEFAULT ''"],
  // Bouwronde 5: persoonlijke voorkeuren (thema, dashboard) en handmatige thumbnail per versie.
  ['users', 'preferences', "TEXT NOT NULL DEFAULT '{}'"],
  ['versions', 'custom_poster', 'INTEGER NOT NULL DEFAULT 0'],
  ['versions', 'custom_poster_time', 'REAL'],
  // Klanten, klanttoegang per project en linkbeveiliging (wachtwoord, vervaldatum).
  ['projects', 'client_id', 'INTEGER'],
  ['projects', 'client_visibility', "TEXT NOT NULL DEFAULT 'active'"],
  ['share_links', 'client_link_id', 'INTEGER'],
  ['share_links', 'password_hash', 'TEXT'],
  ['share_links', 'password_set_at', 'TEXT'],
  ['share_links', 'expires_at', 'TEXT'],
  ['project_links', 'password_hash', 'TEXT'],
  ['project_links', 'password_set_at', 'TEXT'],
  ['project_links', 'expires_at', 'TEXT'],
  ['delivery_links', 'password_hash', 'TEXT'],
  ['delivery_links', 'password_set_at', 'TEXT'],
  ['delivery_links', 'expires_at', 'TEXT'],
  // Bezoek van een ingelogd teamlid via een klantlink (eigen testbezoek): apart gemarkeerd.
  ['client_activity', 'team', 'INTEGER NOT NULL DEFAULT 0'],
  // Bouwronde 6: tijdelijke projecttoegang (einddatum per projectkoppeling) en wie koppelde.
  ['project_members', 'expires_at', 'TEXT'],
  ['project_members', 'added_by', 'INTEGER'],
  ['project_members', 'updated_at', 'TEXT'],
  // Identieke uploads herkennen op inhoud (SHA-256), en welke upload een versie opleverde.
  ['versions', 'sha256', 'TEXT'],
  ['versions', 'sha256_error', 'TEXT'],
  ['versions', 'source_upload_id', 'TEXT'],
  ['uploads', 'sha256', 'TEXT'],
  // Bouwronde 7: projectcover (auto, thumbnail van een versie of een eigen frame).
  ['projects', 'cover_mode', "TEXT NOT NULL DEFAULT 'auto'"],
  ['projects', 'cover_version_id', 'INTEGER'],
  ['projects', 'cover_time', 'REAL'],
  ['projects', 'cover_key', 'TEXT'],
  ['projects', 'cover_updated_at', 'TEXT'],
];

const DEFAULT_BRANDS = [
  ['studio-brutaal', 'Studio Brutaal', '#ff6a3d'],
  ['moviemates', 'Moviemates Studio\'s', '#38c6b8'],
];

/** Eenmalige stappen; elke stap draait precies één keer per database. */
const ONCE = {
  // Vóór deze versie zag de klant álle teamreacties op een gedeelde versie. Losse teamnotities
  // worden nu intern; antwoorden van het team op een klantreactie blijven zichtbaar voor de klant.
  'comments-internal-v1': (db) => db.exec("UPDATE comments SET internal = 1 WHERE author_type = 'team' AND parent_id IS NULL"),
  // 0.11.0: officiële naam. Alleen als de naam nog de oude standaard is (een eigen naam blijft staan).
  'brands-moviemates-name-v1': (db) => db.prepare("UPDATE brands SET name = 'Moviemates Studio''s' WHERE slug = 'moviemates' AND name = 'Moviemates'").run(),
  'brands-v1': (db) => {
    const at = new Date().toISOString();
    for (const [slug, name, color] of DEFAULT_BRANDS) {
      db.prepare('INSERT OR IGNORE INTO brands (slug, name, accent_color, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(slug, name, color, at, at);
    }
  },
};

/**
 * Bouwronde 6: projectrollen. Oude niveaus worden omgezet naar de nieuwe rollen zonder dat iemand
 * er rechten bij krijgt:
 *   manage  → Projectleider (manage, ongewijzigd)
 *   upload  → Editor (upload, ongewijzigd)
 *   publish → Editor (upload): publiceren en delen vervalt; een beheerder kan iemand bewust Projectleider maken
 *   view    → Meekijker (read): reageren en afhandelen vervalt; een beheerder kan iemand bewust Editor maken
 * Beheerders houden alles. Wat er is veranderd, wordt bewaard voor een melding in Team.
 */
function migrateRolesV6(db) {
  const rows = db.prepare(`SELECT pm.project_id, pm.user_id, pm.level, u.name, u.email, u.role, p.name AS project
    FROM project_members pm JOIN users u ON u.id = pm.user_id JOIN projects p ON p.id = pm.project_id WHERE pm.level IN ('publish', 'view')`).all();
  const to = { publish: 'upload', view: 'read' };
  const changes = [];
  for (const r of rows) {
    db.prepare('UPDATE project_members SET level = ?, updated_at = ? WHERE project_id = ? AND user_id = ?').run(to[r.level], new Date().toISOString(), r.project_id, r.user_id);
    // Voor beheerders verandert er feitelijk niets (die hebben overal alle rechten).
    if (r.role !== 'admin') changes.push({ userId: r.user_id, name: r.name, email: r.email, projectId: r.project_id, project: r.project, from: r.level, to: to[r.level] });
  }
  if (changes.length) {
    db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('roles-v6-notice', ?)").run(JSON.stringify({ at: new Date().toISOString(), changes }));
  }
}
ONCE['roles-v6'] = migrateRolesV6;

function migrate(db) {
  for (const [table, column, type] of COLUMNS) {
    const exists = db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
    if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
  db.exec(`UPDATE uploads SET updated_at = created_at WHERE updated_at IS NULL;
    -- Een herhaald verzoek (zelfde request_id via dezelfde link) wordt maar één keer verwerkt.
    CREATE UNIQUE INDEX IF NOT EXISTS uq_rounds_request ON feedback_rounds(share_link_id, request_id) WHERE request_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_approvals_request ON approvals(share_link_id, request_id) WHERE request_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_comments_request ON comments(share_link_id, request_id) WHERE request_id IS NOT NULL;
    -- Per projectlink hooguit één afgeleide reviewlink per video.
    CREATE UNIQUE INDEX IF NOT EXISTS uq_share_links_portal ON share_links(project_link_id, video_id) WHERE project_link_id IS NOT NULL;
    -- Per klantlink hooguit één geldige afgeleide reviewlink per video.
    CREATE UNIQUE INDEX IF NOT EXISTS uq_share_links_client ON share_links(client_link_id, video_id) WHERE client_link_id IS NOT NULL AND revoked_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_projects_client ON projects(client_id);
    CREATE INDEX IF NOT EXISTS idx_versions_sha256 ON versions(sha256);
    CREATE INDEX IF NOT EXISTS idx_client_links_client ON client_links(client_id);`);
  for (const [key, step] of Object.entries(ONCE)) {
    if (db.prepare('SELECT 1 FROM app_meta WHERE key = ?').get(key)) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      step(db);
      db.prepare('INSERT INTO app_meta (key, value) VALUES (?, ?)').run(key, new Date().toISOString());
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

function openDb(config) {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const db = new DatabaseSync(config.dbFile);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  migrate(db);

  db.tx = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  };
  return db;
}

const now = () => new Date().toISOString();

module.exports = { openDb, now };
