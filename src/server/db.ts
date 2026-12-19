import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  cloudPersistenceEnabled,
  cloudPersistenceStatus,
  restoreCloudState,
  scheduleCloudSnapshot,
  flushCloudSnapshot,
} from './cloud-persistence.js';

// URL.pathname keeps a leading slash before the drive letter on Windows ("/C:/...").
// fileURLToPath normalizes it so the SQLite file remains in the project data directory across restarts.
export const ROOT = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');
export const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
export const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(DATA_DIR, 'uploads');
export const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'app.db');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

if (process.env.PERSISTENCE_REQUIRED === 'true' && !process.env.DATA_DIR) {
  console.warn('[db] PERSISTENCE_REQUIRED is enabled but DATA_DIR is not configured; using the ephemeral default data directory.');
}

export const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
console.log(`[db] persistent database: ${DB_PATH}`);

export const nowIso = () => new Date().toISOString();
export const newId = (prefix: string) =>
  `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS admin_users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'admin' CHECK (role IN ('owner','admin','reviewer')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  admin_id TEXT NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT
);
CREATE TABLE IF NOT EXISTS media (
  id TEXT PRIMARY KEY,
  filename TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  alt TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS students (
  id TEXT PRIMARY KEY,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  email TEXT,
  school_level TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS access_codes (
  code TEXT PRIMARY KEY,
  student_id TEXT NOT NULL UNIQUE REFERENCES students(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  starts_at TEXT,
  ends_at TEXT,
  location TEXT,
  online_details TEXT,
  registration_url TEXT,
  category TEXT NOT NULL DEFAULT 'General',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','canceled','completed','archived')),
  image_id TEXT REFERENCES media(id) ON DELETE SET NULL,
  attendance INTEGER,
  achievements TEXT,
  featured_on_home INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS event_images (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  media_id TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  featured INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS activities (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'General',
  mode TEXT NOT NULL DEFAULT 'in_person' CHECK (mode IN ('remote','in_person','both')),
  instructions TEXT NOT NULL DEFAULT '',
  hour_eligibility TEXT NOT NULL DEFAULT '',
  hour_limit REAL,
  start_date TEXT,
  end_date TEXT,
  submission_requirements TEXT NOT NULL DEFAULT '',
  image_id TEXT REFERENCES media(id) ON DELETE SET NULL,
  active INTEGER NOT NULL DEFAULT 1,
  featured_on_home INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  event_id TEXT REFERENCES events(id) ON DELETE SET NULL,
  event_name TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('synchronous','asynchronous')),
  event_date TEXT NOT NULL,
  start_time TEXT,
  end_time TEXT,
  total_hours REAL NOT NULL CHECK (total_hours > 0 AND total_hours <= 24),
  computed_hours REAL,
  approver_primary TEXT NOT NULL,
  approver_secondary TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','declined','correction_requested')),
  decline_reason TEXT,
  admin_note TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
  approval_first_name TEXT,
  approval_last_name TEXT
);
CREATE INDEX IF NOT EXISTS idx_submissions_status ON submissions(status);
CREATE INDEX IF NOT EXISTS idx_submissions_student ON submissions(student_id);
CREATE TABLE IF NOT EXISTS decisions (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  admin_id TEXT NOT NULL REFERENCES admin_users(id),
  action TEXT NOT NULL CHECK (action IN ('approve','decline','request_correction','reverse','restore','correct','note')),
  reason TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_decisions_single_approval
  ON decisions(submission_id) WHERE action = 'approve';
CREATE TABLE IF NOT EXISTS service_records (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  submission_id TEXT UNIQUE REFERENCES submissions(id) ON DELETE SET NULL,
  event_name TEXT NOT NULL,
  event_date TEXT NOT NULL,
  event_type TEXT NOT NULL,
  hours REAL NOT NULL CHECK (hours > 0 AND hours <= 24),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','reversed')),
  source TEXT NOT NULL CHECK (source IN ('submission','manual')),
  reason TEXT,
  created_by TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_records_student ON service_records(student_id, status);
CREATE TABLE IF NOT EXISTS team_members (
  id TEXT PRIMARY KEY,
  position_title TEXT NOT NULL,
  position_order INTEGER NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  email TEXT,
  contact_label TEXT,
  contact_url TEXT,
  photo_id TEXT REFERENCES media(id) ON DELETE SET NULL,
  vacant INTEGER NOT NULL DEFAULT 0,
  is_public INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS goals (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  icon TEXT NOT NULL DEFAULT 'heart',
  image_id TEXT REFERENCES media(id) ON DELETE SET NULL,
  position INTEGER NOT NULL DEFAULT 0,
  visible INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS gallery_items (
  id TEXT PRIMARY KEY,
  media_id TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
  caption TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0,
  visible INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS custom_stats (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'manual' CHECK (kind IN ('computed','manual')),
  computed_key TEXT,
  manual_value REAL,
  suffix TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0,
  visible INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS site_content (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  hero_eyebrow TEXT,
  hero_title TEXT,
  hero_subtitle TEXT,
  hero_image_id TEXT REFERENCES media(id) ON DELETE SET NULL,
  featured_event_id TEXT REFERENCES events(id) ON DELETE SET NULL,
  featured_event_enabled INTEGER NOT NULL DEFAULT 0,
  mission_title TEXT,
  mission_body TEXT,
  goals_title TEXT,
  stats_title TEXT,
  programs_title TEXT,
  gallery_title TEXT,
  join_title TEXT,
  join_body TEXT,
  cta_primary_label TEXT,
  cta_primary_href TEXT,
  cta_secondary_label TEXT,
  cta_secondary_href TEXT,
  sections_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);
CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  actor_id TEXT,
  actor_label TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);
CREATE TABLE IF NOT EXISTS content_versions (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  actor_id TEXT,
  actor_label TEXT NOT NULL,
  label TEXT NOT NULL,
  hash TEXT NOT NULL,
  hashes_json TEXT NOT NULL,
  changed_json TEXT NOT NULL,
  counts_json TEXT NOT NULL,
  snapshot_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_versions_created ON content_versions(created_at DESC);
`;

db.exec(SCHEMA);
const teamColumns = db.prepare('PRAGMA table_info(team_members)').all() as { name: string }[];
if (!teamColumns.some((column) => column.name === 'photo_position')) {
  db.exec("ALTER TABLE team_members ADD COLUMN photo_position TEXT NOT NULL DEFAULT '50% 50%'");
}
const eventColumns = db.prepare('PRAGMA table_info(events)').all() as { name: string }[];
if (!eventColumns.some((column) => column.name === 'banner_size')) {
  db.exec("ALTER TABLE events ADD COLUMN banner_size TEXT NOT NULL DEFAULT 'standard'");
}
const submissionColumns = db.prepare('PRAGMA table_info(submissions)').all() as { name: string }[];
if (!submissionColumns.some((column) => column.name === 'approval_first_name')) {
  db.exec('ALTER TABLE submissions ADD COLUMN approval_first_name TEXT');
}
if (!submissionColumns.some((column) => column.name === 'approval_last_name')) {
  db.exec('ALTER TABLE submissions ADD COLUMN approval_last_name TEXT');
}

// A cloud persistence failure must never stop the API from booting: the site keeps serving
// from the local SQLite database and /api/health reports the degraded backend.
try {
  await restoreCloudState(db, UPLOAD_DIR);
} catch (error) {
  console.error('[db] Supabase restore could not complete; continuing with the local database', error);
}

const teamProfilesSeeded = db.prepare(
  'SELECT key FROM settings WHERE key = ?'
).get('__team_profiles_seeded_v1');
if (!teamProfilesSeeded) {
  const teamProfiles = [
    ['President', 'Manasvi Nalasani', "Hi! I'm Manasvi, a sophomore at CHS. I just moved here from Austin, but I started the Endless Smiles Foundation a couple of years ago to help children in my community who were facing medical difficulties. I'm really excited to work with y'all to help these kids!!"],
    ['Vice President', 'Koshika Praveen', "Hi! I'm Koshika, and I'm also a sophomore at CHS. I'm really excited to be part of ESF and work with all of you guys to make a positive impact on our community. Some of my interests are photography and drawing. I'm looking forward to meet all of you and make a difference to our community."],
    ['Co-Vice President', 'Sarish Dinesh Kumar', "Hi! I'm Sarish, and I'm a junior at CHS. I'm really excited to be part of ESF and make a big impact on the society around us. I believe that we should be able to make a positive impact on our society. My hobbies include soccer, reading, and researching. I am currently training for Ironman 70.3. I am excited to meet all of you."],
    ['Director of Marketing', 'Nithiksha Saravanakumar', "Hi, I'm Nithiksha Saravanakumar, and I'm a sophomore at CHS! I enjoy playing pickleball and taking pictures! I joined Endless Smiles to help raise awareness and make a positive impact on children's lives!! I'm so excited to be a part of the Endless Smiles community!!"],
    ['Director of Events', 'Adweik Nake', "Hi Everyone, I'm Adweik and I'm a sophomore here at CHS! I'm excited to get events rolling, and start helping children one step at a time through endless smiles! I hope to work with all of you to make this a memorable and impactful year, worth remembering!"],
    ['Director of Membership', 'Anwita Pillai', "Hello, I'm Anwita and I'm a sophomore at CHS! My hobbies include reading and playing the piano. I'm glad to be involved with Endless Smiles and I'm looking forward to connecting with others, and being a part of something that brings joy to kids."],
    ['Director of Fundraising', 'Siyona Sahu', "Hi, my name is Siyona. I am a sophomore at CHS. I joined Endless Smiles to be a part of a mission that makes children in need have a reason to smile. My hobbies are dancing, indulging in cinema, and trying new cuisines. Excited to raise money with y'all!"],
    ['Director of Operations', 'Kavya Passi', "Hi, My name is Kavya, and I'm a sophomore at CHS! I enjoy playing golf and hiking! I joined Endless Smiles to help raise awareness and help make a positive impact on children's lives!! I am so excited to be a part of the Endless Smiles community!!"],
  ] as const;
  const existing = db.prepare(
    'SELECT id, position_order FROM team_members ORDER BY position_order'
  ).all() as { id: string; position_order: number }[];
  const timestamp = nowIso();
  db.transaction(() => {
    teamProfiles.forEach(([position, name, bio], index) => {
      const row = existing[index];
      if (row) {
        db.prepare(`
          UPDATE team_members
          SET position_title=?, position_order=?, name=?, bio=?, email=NULL,
              contact_label=NULL, contact_url=NULL, vacant=0, is_public=1,
              photo_position='50% 50%', updated_at=?
          WHERE id=?
        `).run(position, index, name, bio, timestamp, row.id);
      } else {
        db.prepare(`
          INSERT INTO team_members
          (id, position_title, position_order, name, bio, email, contact_label, contact_url,
           photo_id, photo_position, vacant, is_public, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, '50% 50%', 0, 1, ?, ?)
        `).run(`team_leadership_${index + 1}`, position, index, name, bio, timestamp, timestamp);
      }
    });
    db.prepare('DELETE FROM team_members WHERE position_order >= ?').run(teamProfiles.length);
    db.prepare(
      'INSERT INTO settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, NULL)'
    ).run('__team_profiles_seeded_v1', 'true', timestamp);
  })();
  console.log('[db] Seeded the 2026-2027 leadership team profiles.');
}

const foundationProjects = [
  ['Wishes for Warriors', 'Surprise children with gifts they have wished for, creating unforgettable moments of joy and support.', 'Outreach'],
  ['Smile Sessions', 'Bring joy and creativity to children through arts and crafts, interactive playtime, and storytime.', 'Outreach'],
  ['STEAM Camps', 'Support hands-on science, technology, engineering, arts, and math activities for children.', 'Community Service'],
  ['Cards & Bracelets', 'Create heartfelt cards and colorful bracelets that spread hope, kindness, and connection.', 'Outreach'],
  ['Portraits of Hope', 'Partner with local artists to create personalized artwork and meaningful keepsakes for families.', 'Outreach'],
  ['Storytime Magic', 'Record and donate audiobooks to hospitals to bring comfort and joy to children during hospital stays.', 'Community Service'],
] as const;
const insertProject = db.prepare(
  `INSERT INTO activities
   (id, title, description, category, mode, instructions, hour_eligibility, hour_limit, start_date, end_date, submission_requirements, active, featured_on_home, position, created_at, updated_at)
   VALUES (?, ?, ?, ?, 'both', '', 'Submit the hours you actually served and include an approver who can verify your work.', 8, NULL, NULL, 'Keep a supervisor note, photo, or other documentation if requested.', 1, 0, ?, ?, ?)`
);
const projectCount = (db.prepare(`SELECT COUNT(*) AS n FROM activities WHERE title = ?`).get(foundationProjects[0][0]) as { n: number }).n;
if (!projectCount) {
  const timestamp = nowIso();
  db.transaction(() => {
    foundationProjects.forEach(([title, description, category], position) => {
      insertProject.run(newId('act'), title, description, category, position, timestamp, timestamp);
    });
  })();
}

const persistence = cloudPersistenceStatus();
if (persistence.configured) {
  console.log(`[db] Supabase persistence is enabled (state: ${persistence.state})`);
  if (persistence.state === 'degraded') {
    console.error(
      `[db] Supabase persistence is degraded (${persistence.last_error_kind ?? 'unknown'}); ` +
        'data written now is only in local SQLite and will not survive a restart. Fix SUPABASE_DB_URL (host + username must be copied from the Supabase Connect dialog).'
    );
  }
} else {
  console.warn('[db] Supabase persistence is not configured; local data will be ephemeral on Render.');
}

/** Closes the SQLite handle so the data directory can be removed (tests) or unmounted (shutdown). */
export function closeDatabase() {
  try {
    db.close();
  } catch (error) {
    console.error('[db] failed to close the database cleanly', error);
  }
}

export { cloudPersistenceEnabled, cloudPersistenceStatus, scheduleCloudSnapshot, flushCloudSnapshot };

/* ------------------------- settings helpers ------------------------- */

export const DEFAULT_SETTINGS: Record<string, unknown> = {
  medal_requirements: {
    elementary: { silver: 25, gold: 50 },
    middle: { silver: 50, gold: 100 },
    high: { silver: 50, gold: 100 },
  },
  school_levels: [
    { key: 'elementary', label: 'Elementary School' },
    { key: 'middle', label: 'Middle School' },
    { key: 'high', label: 'High School' },
  ],
  event_categories: ['Fundraiser', 'Outreach', 'Seminar', 'Volunteer Session', 'Community Service', 'General'],
  hour_rules: {
    max_hours_per_submission: 12,
    max_hours_per_day: 24,
    sync_tolerance_hours: 0.25,
    async_max_hours: 8,
    async_rule_text:
      'Asynchronous (remote / self-paced) activities are credited at the hours you report, verified by your approvers, up to 8 hours per submission. Keep documentation (photos, files, or a supervisor note) ready if requested.',
    duplicate_window_days: 365,
  },
  directory_visibility: 'public', // public | members | private
  branding: {
    org_name: 'Endless Smiles Foundation',
    chapter_name: 'Coppell Chapter',
    primary: '#C8102E',
    ink: '#15161A',
    blue: '#4BA3E3',
    pink: '#EF0A71',
    gold: '#F0822F',
    logo_url: '/assets/logo.svg',
  },
  socials: {
    enabled: false,
    instagram: '',
    tiktok: '',
    facebook: '',
    youtube: '',
    x: '',
  },
  retention: { allow_hard_delete: false },
};

const getSettingsStmt = db.prepare('SELECT value_json FROM settings WHERE key = ?');
const setSettingsStmt = db.prepare(
  `INSERT INTO settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?)
   ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
);

export function getSetting<T>(key: string): T {
  const row = getSettingsStmt.get(key) as { value_json: string } | undefined;
  if (!row) return DEFAULT_SETTINGS[key] as T;
  return JSON.parse(row.value_json) as T;
}
export function setSetting(key: string, value: unknown, actorId: string | null, actorLabel: string) {
  setSettingsStmt.run(key, JSON.stringify(value), nowIso(), actorId);
  audit(actorId, actorLabel, `settings.update:${key}`, 'settings', key, { value });
}
export function allSettings() {
  const out: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const row of db.prepare('SELECT key, value_json FROM settings').all() as { key: string; value_json: string }[]) {
    if (row.key.startsWith('__')) continue;
    out[row.key] = JSON.parse(row.value_json);
  }
  return out;
}

/* ------------------------- audit ------------------------- */

const auditStmt = db.prepare(
  'INSERT INTO audit_logs (id, actor_id, actor_label, action, entity_type, entity_id, details_json, created_at) VALUES (?,?,?,?,?,?,?,?)'
);
/** Per-request collector so the version history can label each snapshot with the actions that caused it. */
export const auditContext = new AsyncLocalStorage<{ actions: string[] }>();

export function audit(
  actorId: string | null,
  actorLabel: string,
  action: string,
  entityType: string,
  entityId: string | null,
  details: unknown = {}
) {
  auditContext.getStore()?.actions.push(action);
  auditStmt.run(newId('aud'), actorId, actorLabel, action, entityType, entityId, JSON.stringify(details ?? {}), nowIso());
}

/* ------------------------- derived stats ------------------------- */

export interface ChapterStats {
  active_volunteers: number;
  approved_hours: number;
  completed_events: number;
  upcoming_events: number;
}

export function computeChapterStats(): ChapterStats {
  const volunteers = db
    .prepare(`SELECT COUNT(DISTINCT student_id) AS n FROM service_records WHERE status = 'active'`)
    .get() as { n: number };
  const hours = db
    .prepare(`SELECT COALESCE(SUM(hours), 0) AS n FROM service_records WHERE status = 'active'`)
    .get() as { n: number };
  const completed = db
    .prepare(`SELECT COUNT(*) AS n FROM events WHERE status IN ('completed','archived')`)
    .get() as { n: number };
  const upcoming = db
    .prepare(`SELECT COUNT(*) AS n FROM events WHERE status = 'published' AND starts_at IS NOT NULL AND starts_at >= ?`)
    .get(nowIso()) as { n: number };
  return {
    active_volunteers: volunteers.n,
    approved_hours: Math.round(hours.n * 100) / 100,
    completed_events: completed.n,
    upcoming_events: upcoming.n,
  };
}

/** Approved-hour totals per student, derived only from active service records. */
export function approvedTotalsByStudent(): Map<string, number> {
  const rows = db
    .prepare(
      `SELECT student_id, SUM(hours) AS total FROM service_records WHERE status = 'active' GROUP BY student_id`
    )
    .all() as { student_id: string; total: number }[];
  return new Map(rows.map((r) => [r.student_id, Math.round(r.total * 100) / 100]));
}

export function approvedTotalFor(studentId: string): number {
  const row = db
    .prepare(`SELECT COALESCE(SUM(hours), 0) AS total FROM service_records WHERE student_id = ? AND status = 'active'`)
    .get(studentId) as { total: number };
  return Math.round(row.total * 100) / 100;
}
