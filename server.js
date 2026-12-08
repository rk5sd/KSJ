'use strict';

// Environment variables are read directly from host/Render Environment settings:
// SUPABASE_URL, SUPABASE_SERVICE_KEY, ADMIN_PASS, PORT (no .env file needed)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { createClient } = require('@supabase/supabase-js');

const PORT = Number(process.env.PORT) || 3000;
const RAW_SUPA_URL = (process.env.SUPABASE_URL || '').trim();
const RAW_SUPA_KEY = (process.env.SUPABASE_SERVICE_KEY || '').trim();
const RAW_ADMIN_PASS = (process.env.ADMIN_PASS || '').trim();

const HAS_SUPABASE =
  Boolean(RAW_SUPA_URL && RAW_SUPA_KEY) &&
  !RAW_SUPA_URL.includes('YOUR-PROJECT') &&
  !RAW_SUPA_KEY.includes('your-service-role-key');

const HAS_ADMIN_PASS =
  Boolean(RAW_ADMIN_PASS) && RAW_ADMIN_PASS !== 'change-me-to-a-long-random-password';
const EFFECTIVE_ADMIN_PASS = HAS_ADMIN_PASS ? RAW_ADMIN_PASS : 'ksj1234';

const db = HAS_SUPABASE
  ? createClient(RAW_SUPA_URL, RAW_SUPA_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
  : null;

const PLANS = {
  silver: { key: 'silver', label: 'Silver Plan', price: 499, days: 15, locations: 2 },
  vip: { key: 'vip', label: 'VIP Plan', price: 999, days: 30, locations: 4 },
};
const DAY_MS = 24 * 60 * 60 * 1000;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_RE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;
const DEVICE_RE = /^[A-Za-z0-9_-]{16,80}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ENTRY_COLS = 'id, location_name, main_number, single_number, spot_numbers, entry_date';
const ENTRY_ADMIN_COLS = `${ENTRY_COLS}, status, is_featured, published_at, created_at, updated_at`;
const CODE_ADMIN_COLS =
  'code, plan, days, location_count, device_id, activated_at, expires_at, last_seen_at, note, created_at';

// Local JSON fallback store when Supabase env vars are not yet configured
const DATA_DIR = path.join(__dirname, '.data');
const DATA_FILE = path.join(DATA_DIR, 'ksj-db.json');

function isoDateDaysAgo(daysAgo) {
  return new Date(Date.now() - daysAgo * DAY_MS).toISOString().slice(0, 10);
}

function createInitialLocalDb() {
  const now = new Date().toISOString();
  return {
    settings: {
      id: 1,
      ad_enabled: false,
      ad_text: 'Welcome to KSJ VIP — Join Official Channel',
      ad_button_label: 'Open',
      ad_link: 'https://t.me/',
      telegram_link: 'https://t.me/',
      action_buttons: [
        { label: 'Join Telegram', url: 'https://t.me/' },
        { label: 'WhatsApp Channel', url: 'https://wa.me/' },
      ],
      updated_at: now,
    },
    entries: [
      {
        id: crypto.randomUUID(),
        location_name: 'Royal Gold Bazar',
        main_number: '47',
        single_number: '74',
        spot_numbers: '12, 34, 56, 78, 90',
        entry_date: isoDateDaysAgo(0),
        status: 'published',
        is_featured: true,
        published_at: now,
        created_at: now,
        updated_at: now,
      },
      {
        id: crypto.randomUUID(),
        location_name: 'Crown Royal',
        main_number: '28',
        single_number: '82',
        spot_numbers: '15, 29, 44, 63',
        entry_date: isoDateDaysAgo(1),
        status: 'published',
        is_featured: false,
        published_at: now,
        created_at: now,
        updated_at: now,
      },
    ],
    vip_locations: [
      { slot: 1, location_name: 'Royal Purple VIP', main_number: '52', single_number: '25', spot_numbers: '14, 27, 49, 68, 81', updated_at: now },
      { slot: 2, location_name: 'Sapphire Blue VIP', main_number: '86', single_number: '68', spot_numbers: '11, 35, 59, 72, 94', updated_at: now },
      { slot: 3, location_name: 'Crimson Red VIP', main_number: '31', single_number: '13', spot_numbers: '07, 24, 46, 69, 88', updated_at: now },
      { slot: 4, location_name: 'Emerald Teal VIP', main_number: '74', single_number: '47', spot_numbers: '19, 38, 52, 77, 96', updated_at: now },
    ],
    access_codes: [],
  };
}

function readLocalDb() {
  try {
    if (!fs.existsSync(DATA_FILE)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const initial = createInitialLocalDb();
      fs.writeFileSync(DATA_FILE, JSON.stringify(initial, null, 2), 'utf8');
      return initial;
    }
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch {
    return createInitialLocalDb();
  }
}

function writeLocalDb(data) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2), 'utf8');
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function must(result) {
  if (result.error) {
    console.error('[db]', result.error.message || result.error);
    throw new HttpError(500, 'Database error');
  }
  return result.data;
}

const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest();
const sha256hex = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

function text(value, max, field, required = false) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string' && typeof value !== 'number') throw new HttpError(400, `${field} must be text`);
  const s = String(value).trim();
  if (required && !s) throw new HttpError(400, `${field} is required`);
  if (s.length > max) throw new HttpError(400, `${field} is too long (max ${max} characters)`);
  return s;
}

function link(value, field, required = false) {
  const s = text(value, 500, field, required);
  if (!s) return '';
  let url;
  try {
    url = new URL(s);
  } catch {
    throw new HttpError(400, `${field} must be a full URL (https://...)`);
  }
  if (!['https:', 'http:', 'tg:'].includes(url.protocol)) {
    throw new HttpError(400, `${field} must start with https://, http:// or tg://`);
  }
  return url.toString();
}

function normalizeCode(value) {
  const raw = String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (raw.length !== 8) return null;
  const code = `${raw.slice(0, 4)}-${raw.slice(4)}`;
  return CODE_RE.test(code) ? code : null;
}

function generateCode() {
  let out = '';
  for (let i = 0; i < 8; i++) {
    if (i === 4) out += '-';
    out += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  }
  return out;
}

function codeStatus(row, now = Date.now()) {
  if (!row.activated_at) return 'unused';
  if (row.expires_at && new Date(row.expires_at).getTime() <= now) return 'expired';
  return row.device_id ? 'active' : 'logged_out';
}

function daysLeft(expiresAt, now = Date.now()) {
  if (!expiresAt) return null;
  return Math.max(0, Math.ceil((new Date(expiresAt).getTime() - now) / DAY_MS));
}

function adminCode(row) {
  return { ...row, status: codeStatus(row), days_left: daysLeft(row.expires_at) };
}

function pickEntry(body, partial) {
  const out = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
  if (!partial || has('location_name')) out.location_name = text(body.location_name, 80, 'Location name', true);
  if (!partial || has('main_number')) out.main_number = text(body.main_number, 20, 'Main number');
  if (!partial || has('single_number')) out.single_number = text(body.single_number, 20, 'Single number');
  if (!partial || has('spot_numbers')) out.spot_numbers = text(body.spot_numbers, 200, 'Spot numbers');
  if (!partial || has('entry_date')) {
    const d = text(body.entry_date, 10, 'Date') || new Date().toISOString().slice(0, 10);
    if (!DATE_RE.test(d) || Number.isNaN(Date.parse(d))) throw new HttpError(400, 'Date must be YYYY-MM-DD');
    out.entry_date = d;
  }
  return out;
}

function uuidParam(req) {
  if (!UUID_RE.test(req.params.id)) throw new HttpError(400, 'Invalid id');
  return req.params.id;
}

function codeParam(req) {
  const code = normalizeCode(req.params.code);
  if (!code) throw new HttpError(400, 'Invalid code');
  return code;
}

function groupHistory(rows) {
  const groups = new Map();
  for (const r of rows) {
    if (!groups.has(r.entry_date)) groups.set(r.entry_date, []);
    groups.get(r.entry_date).push(r);
  }
  return [...groups].map(([date, entries]) => ({ date, entries }));
}

function createLimiter(windowMs, max) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
  }, windowMs).unref();
  return {
    blocked(key) {
      const e = hits.get(key);
      return Boolean(e && e.reset > Date.now() && e.count >= max);
    },
    fail(key) {
      const now = Date.now();
      let e = hits.get(key);
      if (!e || e.reset <= now) {
        e = { count: 0, reset: now + windowMs };
        hits.set(key, e);
      }
      e.count += 1;
    },
    clear(key) {
      hits.delete(key);
    },
  };
}

const adminLimiter = createLimiter(15 * 60 * 1000, 10);
const codeLimiter = createLimiter(15 * 60 * 1000, 12);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '50kb' }));

app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'SAMEORIGIN',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  });
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=63072000');
  next();
});

app.use('/api', (req, res, next) => {
  res.set({
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Device-Id, X-Admin-Pass',
  });
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.get('/api/public/home', wrap(async (_req, res) => {
  if (db) {
    const [settingsRes, featuredRes, historyRes] = await Promise.all([
      db.from('settings').select('ad_enabled, ad_text, ad_button_label, ad_link, telegram_link, action_buttons').eq('id', 1).maybeSingle(),
      db.from('entries').select(ENTRY_COLS).eq('status', 'published').eq('is_featured', true).maybeSingle(),
      db.from('entries').select(ENTRY_COLS).eq('status', 'published').eq('is_featured', false).order('entry_date', { ascending: false }).order('published_at', { ascending: false }).limit(150),
    ]);
    const s = must(settingsRes) || {};
    return res.json({
      ad: s.ad_enabled && s.ad_text ? { text: s.ad_text, buttonLabel: s.ad_button_label, link: s.ad_link } : null,
      telegramLink: s.telegram_link || '',
      actionButtons: Array.isArray(s.action_buttons) ? s.action_buttons : [],
      plans: [PLANS.silver, PLANS.vip],
      freeCard: must(featuredRes),
      history: groupHistory(must(historyRes) || []),
    });
  }
  const store = readLocalDb();
  const s = store.settings;
  return res.json({
    ad: s.ad_enabled && s.ad_text ? { text: s.ad_text, buttonLabel: s.ad_button_label, link: s.ad_link } : null,
    telegramLink: s.telegram_link || '',
    actionButtons: Array.isArray(s.action_buttons) ? s.action_buttons : [],
    plans: [PLANS.silver, PLANS.vip],
    freeCard: store.entries.find((e) => e.status === 'published' && e.is_featured) || null,
    history: groupHistory(store.entries.filter((e) => e.status === 'published' && !e.is_featured).sort((a, b) => b.entry_date.localeCompare(a.entry_date)).slice(0, 150)),
  });
}));

async function vipPayload(row) {
  let locations = [];
  if (db) {
    locations = must(await db.from('vip_locations').select('slot, location_name, main_number, single_number, spot_numbers, updated_at').lte('slot', row.location_count).order('slot')) || [];
  } else {
    locations = readLocalDb().vip_locations.filter((l) => l.slot <= row.location_count).sort((a, b) => a.slot - b.slot);
  }
  const plan = PLANS[row.plan];
  return {
    plan: { ...plan, locations: row.location_count, days: row.days },
    code: `${row.code.slice(0, 2)}••-••${row.code.slice(-2)}`,
    activatedAt: row.activated_at,
    expiresAt: row.expires_at,
    daysLeft: daysLeft(row.expires_at),
    locations,
  };
}

app.post('/api/vip/activate', wrap(async (req, res) => {
  const ipKey = `ip:${req.ip}`;
  if (codeLimiter.blocked(ipKey)) throw new HttpError(429, 'Too many attempts. Please wait 15 minutes and try again.');
  const code = normalizeCode(req.body?.code);
  const deviceId = String(req.body?.deviceId || '');
  if (!DEVICE_RE.test(deviceId)) throw new HttpError(400, 'Invalid device. Please reload the app.');
  if (!code) { codeLimiter.fail(ipKey); throw new HttpError(400, 'Enter a valid code in XXXX-XXXX format.'); }

  const now = new Date();
  const token = crypto.randomBytes(32).toString('base64url');

  if (db) {
    const row = must(await db.from('access_codes').select('*').eq('code', code).maybeSingle());
    if (!row) { codeLimiter.fail(ipKey); throw new HttpError(404, 'Invalid code.'); }
    if (row.expires_at && new Date(row.expires_at) <= now) throw new HttpError(410, 'This code has expired.');
    if (row.device_id && row.device_id !== deviceId) { codeLimiter.fail(ipKey); throw new HttpError(409, 'This code is already active on another device.'); }
    const update = { device_id: deviceId, session_token_hash: sha256hex(token), last_seen_at: now.toISOString() };
    if (!row.activated_at) { update.activated_at = now.toISOString(); update.expires_at = new Date(now.getTime() + row.days * DAY_MS).toISOString(); }
    let query = db.from('access_codes').update(update).eq('code', code);
    query = row.device_id ? query.eq('device_id', deviceId) : query.is('device_id', null);
    const updated = must(await query.select('*').maybeSingle());
    if (!updated) throw new HttpError(409, 'This code is already active on another device.');
    codeLimiter.clear(ipKey);
    return res.json({ token, ...(await vipPayload(updated)) });
  }

  const store = readLocalDb();
  const row = store.access_codes.find((c) => c.code === code);
  if (!row) { codeLimiter.fail(ipKey); throw new HttpError(404, 'Invalid code.'); }
  if (row.expires_at && new Date(row.expires_at) <= now) throw new HttpError(410, 'This code has expired.');
  if (row.device_id && row.device_id !== deviceId) { codeLimiter.fail(ipKey); throw new HttpError(409, 'This code is already active on another device.'); }
  row.device_id = deviceId; row.session_token_hash = sha256hex(token); row.last_seen_at = now.toISOString();
  if (!row.activated_at) { row.activated_at = now.toISOString(); row.expires_at = new Date(now.getTime() + row.days * DAY_MS).toISOString(); }
  writeLocalDb(store);
  codeLimiter.clear(ipKey);
  res.json({ token, ...(await vipPayload(row)) });
}));

app.get('/api/vip/me', wrap(async (req, res) => {
  const auth = req.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const deviceId = req.get('x-device-id') || '';
  if (!token || token.length > 100 || !DEVICE_RE.test(deviceId)) throw new HttpError(401, 'Please unlock with your access code.');

  if (db) {
    const row = must(await db.from('access_codes').select('*').eq('session_token_hash', sha256hex(token)).maybeSingle());
    if (!row || row.device_id !== deviceId) throw new HttpError(401, 'You were signed out.');
    if (row.expires_at && new Date(row.expires_at) <= new Date()) {
      await db.from('access_codes').update({ session_token_hash: null }).eq('code', row.code);
      throw new HttpError(410, 'Your plan has expired.');
    }
    await db.from('access_codes').update({ last_seen_at: new Date().toISOString() }).eq('code', row.code);
    return res.json(await vipPayload(row));
  }

  const store = readLocalDb();
  const row = store.access_codes.find((c) => c.session_token_hash === sha256hex(token));
  if (!row || row.device_id !== deviceId) throw new HttpError(401, 'You were signed out.');
  if (row.expires_at && new Date(row.expires_at) <= new Date()) {
    row.session_token_hash = null; writeLocalDb(store);
    throw new HttpError(410, 'Your plan has expired.');
  }
  row.last_seen_at = new Date().toISOString();
  writeLocalDb(store);
  res.json(await vipPayload(row));
}));

app.get('/api/admin/auth-status', (_req, res) => {
  res.json({
    passwordRequired: true,
    tempPasswordActive: !HAS_ADMIN_PASS,
    tempHint: !HAS_ADMIN_PASS ? 'ksj1234' : null,
    storageMode: HAS_SUPABASE ? 'supabase' : 'local',
  });
});

const ADMIN_DIGEST = sha256(EFFECTIVE_ADMIN_PASS);

app.use('/api/admin', (req, res, next) => {
  const key = `admin:${req.ip}`;
  if (adminLimiter.blocked(key)) return res.status(429).json({ error: 'Too many failed attempts. Try again in 15 minutes.' });
  const given = req.get('x-admin-pass') || '';
  if (!crypto.timingSafeEqual(sha256(given), ADMIN_DIGEST)) {
    adminLimiter.fail(key);
    return res.status(401).json({ error: 'Invalid admin password' });
  }
  adminLimiter.clear(key);
  next();
});

app.post('/api/admin/login', (_req, res) => res.json({ ok: true }));

app.get('/api/admin/settings', wrap(async (_req, res) => {
  if (db) return res.json({ settings: must(await db.from('settings').select('*').eq('id', 1).maybeSingle()) });
  res.json({ settings: readLocalDb().settings });
}));

app.put('/api/admin/settings', wrap(async (req, res) => {
  const b = req.body || {};
  const buttons = Array.isArray(b.action_buttons) ? b.action_buttons : [];
  if (buttons.length > 6) throw new HttpError(400, 'Maximum 6 action buttons');
  const update = {
    ad_enabled: Boolean(b.ad_enabled),
    ad_text: text(b.ad_text, 160, 'Ad text'),
    ad_button_label: text(b.ad_button_label, 30, 'Ad button label'),
    ad_link: link(b.ad_link, 'Ad link'),
    telegram_link: link(b.telegram_link, 'Telegram link'),
    action_buttons: buttons.map((btn, i) => ({
      label: text(btn?.label, 40, `Button ${i + 1} label`, true),
      url: link(btn?.url, `Button ${i + 1} link`, true),
    })),
  };
  if (update.ad_enabled && !update.ad_text) throw new HttpError(400, 'Ad text is required when the ad is ON');
  if (db) return res.json({ settings: must(await db.from('settings').upsert({ id: 1, ...update }).select('*').single()) });
  const store = readLocalDb();
  store.settings = { id: 1, ...update, updated_at: new Date().toISOString() };
  writeLocalDb(store);
  res.json({ settings: store.settings });
}));

app.get('/api/admin/entries', wrap(async (_req, res) => {
  if (db) return res.json({ entries: must(await db.from('entries').select(ENTRY_ADMIN_COLS).order('entry_date', { ascending: false }).order('created_at', { ascending: false }).limit(1000)) });
  res.json({ entries: [...readLocalDb().entries].sort((a, b) => b.entry_date.localeCompare(a.entry_date) || b.created_at.localeCompare(a.created_at)) });
}));

app.post('/api/admin/entries', wrap(async (req, res) => {
  const b = req.body || {};
  const status = b.status === 'published' ? 'published' : 'draft';
  const picked = pickEntry(b, false);
  const now = new Date().toISOString();
  if (db) {
    const row = { ...picked, status };
    if (status === 'published') row.published_at = now;
    return res.status(201).json({ entry: must(await db.from('entries').insert(row).select(ENTRY_ADMIN_COLS).single()) });
  }
  const store = readLocalDb();
  const entry = { id: crypto.randomUUID(), ...picked, status, is_featured: false, published_at: status === 'published' ? now : null, created_at: now, updated_at: now };
  store.entries.unshift(entry);
  writeLocalDb(store);
  res.status(201).json({ entry });
}));

app.put('/api/admin/entries/:id', wrap(async (req, res) => {
  const id = uuidParam(req);
  const update = pickEntry(req.body || {}, true);
  if (!Object.keys(update).length) throw new HttpError(400, 'Nothing to update');
  if (db) {
    const entry = must(await db.from('entries').update(update).eq('id', id).select(ENTRY_ADMIN_COLS).maybeSingle());
    if (!entry) throw new HttpError(404, 'Entry not found');
    return res.json({ entry });
  }
  const store = readLocalDb();
  const entry = store.entries.find((e) => e.id === id);
  if (!entry) throw new HttpError(404, 'Entry not found');
  Object.assign(entry, update, { updated_at: new Date().toISOString() });
  writeLocalDb(store);
  res.json({ entry });
}));

app.post('/api/admin/entries/:id/status', wrap(async (req, res) => {
  const id = uuidParam(req);
  const status = req.body?.status;
  if (!['draft', 'published', 'archived'].includes(status)) throw new HttpError(400, 'Invalid status');
  const now = new Date().toISOString();
  if (db) {
    const update = { status };
    if (status === 'published') update.published_at = now;
    if (status === 'archived') update.is_featured = false;
    const entry = must(await db.from('entries').update(update).eq('id', id).select(ENTRY_ADMIN_COLS).maybeSingle());
    if (!entry) throw new HttpError(404, 'Entry not found');
    return res.json({ entry });
  }
  const store = readLocalDb();
  const entry = store.entries.find((e) => e.id === id);
  if (!entry) throw new HttpError(404, 'Entry not found');
  entry.status = status;
  if (status === 'published') entry.published_at = now;
  if (status === 'archived') entry.is_featured = false;
  entry.updated_at = now;
  writeLocalDb(store);
  res.json({ entry });
}));

app.post('/api/admin/entries/:id/feature', wrap(async (req, res) => {
  const id = uuidParam(req);
  const featured = Boolean(req.body?.featured);
  if (db) {
    if (featured) {
      const target = must(await db.from('entries').select('id, status').eq('id', id).maybeSingle());
      if (!target) throw new HttpError(404, 'Entry not found');
      if (target.status === 'archived') throw new HttpError(400, 'Archived entries cannot be the Free Card');
      must(await db.from('entries').update({ is_featured: false }).eq('is_featured', true));
    }
    must(await db.from('entries').update({ is_featured: featured }).eq('id', id));
    return res.json({ ok: true });
  }
  const store = readLocalDb();
  const target = store.entries.find((e) => e.id === id);
  if (!target) throw new HttpError(404, 'Entry not found');
  if (featured) {
    if (target.status === 'archived') throw new HttpError(400, 'Archived entries cannot be the Free Card');
    for (const e of store.entries) e.is_featured = false;
  }
  target.is_featured = featured;
  target.updated_at = new Date().toISOString();
  writeLocalDb(store);
  res.json({ ok: true });
}));

app.delete('/api/admin/entries/:id', wrap(async (req, res) => {
  const id = uuidParam(req);
  if (db) { must(await db.from('entries').delete().eq('id', id)); return res.json({ ok: true }); }
  const store = readLocalDb();
  store.entries = store.entries.filter((e) => e.id !== id);
  writeLocalDb(store);
  res.json({ ok: true });
}));

app.post('/api/admin/publish', wrap(async (req, res) => {
  const mode = req.body?.mode;
  const now = new Date().toISOString();
  if (db) {
    let query = db.from('entries').update({ status: 'published', published_at: now }).eq('status', 'draft');
    if (mode === 'selected') {
      const ids = Array.isArray(req.body.ids) ? req.body.ids.filter((x) => UUID_RE.test(String(x))) : [];
      if (!ids.length) throw new HttpError(400, 'Select at least one draft to publish');
      query = query.in('id', ids);
    } else if (mode !== 'all') throw new HttpError(400, 'Mode must be "selected" or "all"');
    const rows = must(await query.select('id')) || [];
    return res.json({ published: rows.length });
  }
  const store = readLocalDb();
  let count = 0;
  if (mode === 'selected') {
    const idSet = new Set(Array.isArray(req.body.ids) ? req.body.ids.filter((x) => UUID_RE.test(String(x))).map(String) : []);
    if (!idSet.size) throw new HttpError(400, 'Select at least one draft to publish');
    for (const e of store.entries) if (e.status === 'draft' && idSet.has(e.id)) { e.status = 'published'; e.published_at = now; count++; }
  } else if (mode === 'all') {
    for (const e of store.entries) if (e.status === 'draft') { e.status = 'published'; e.published_at = now; count++; }
  } else throw new HttpError(400, 'Mode must be "selected" or "all"');
  writeLocalDb(store);
  res.json({ published: count });
}));

app.get('/api/admin/vip-locations', wrap(async (_req, res) => {
  if (db) return res.json({ locations: must(await db.from('vip_locations').select('*').order('slot')) });
  res.json({ locations: [...readLocalDb().vip_locations].sort((a, b) => a.slot - b.slot) });
}));

app.put('/api/admin/vip-locations/:slot', wrap(async (req, res) => {
  const slot = Number(req.params.slot);
  if (!Number.isInteger(slot) || slot < 1 || slot > 4) throw new HttpError(400, 'Slot must be 1-4');
  const b = req.body || {};
  const row = { slot, location_name: text(b.location_name, 80, 'Location name'), main_number: text(b.main_number, 20, 'Main number'), single_number: text(b.single_number, 20, 'Single number'), spot_numbers: text(b.spot_numbers, 200, 'Spot numbers') };
  if (db) return res.json({ location: must(await db.from('vip_locations').upsert(row).select('*').single()) });
  const store = readLocalDb();
  const now = new Date().toISOString();
  const existing = store.vip_locations.find((l) => l.slot === slot);
  if (existing) { Object.assign(existing, row, { updated_at: now }); writeLocalDb(store); return res.json({ location: existing }); }
  const created = { ...row, updated_at: now };
  store.vip_locations.push(created); writeLocalDb(store);
  res.json({ location: created });
}));

app.get('/api/admin/codes', wrap(async (_req, res) => {
  if (db) return res.json({ codes: must(await db.from('access_codes').select(CODE_ADMIN_COLS).order('created_at', { ascending: false }).limit(2000)).map(adminCode) });
  res.json({ codes: [...readLocalDb().access_codes].sort((a, b) => b.created_at.localeCompare(a.created_at)).map(adminCode) });
}));

app.post('/api/admin/codes', wrap(async (req, res) => {
  const plan = PLANS[req.body?.plan];
  if (!plan) throw new HttpError(400, 'Plan must be "silver" or "vip"');
  const count = Number(req.body?.count ?? 1);
  if (!Number.isInteger(count) || count < 1 || count > 100) throw new HttpError(400, 'Quantity must be 1-100');
  const note = text(req.body?.note, 120, 'Note');
  if (db) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const codes = new Set();
      while (codes.size < count) codes.add(generateCode());
      const rows = [...codes].map((code) => ({ code, plan: plan.key, days: plan.days, location_count: plan.locations, note }));
      const result = await db.from('access_codes').insert(rows).select(CODE_ADMIN_COLS);
      if (!result.error) return res.status(201).json({ codes: result.data.map(adminCode) });
      if (result.error.code !== '23505') must(result);
    }
    throw new HttpError(500, 'Could not generate unique codes');
  }
  const store = readLocalDb();
  const existing = new Set(store.access_codes.map((c) => c.code));
  const created = []; const now = new Date().toISOString();
  while (created.length < count) {
    const code = generateCode(); if (existing.has(code)) continue;
    existing.add(code);
    const row = { code, plan: plan.key, days: plan.days, location_count: plan.locations, device_id: null, session_token_hash: null, activated_at: null, expires_at: null, last_seen_at: null, note, created_at: now };
    created.push(row); store.access_codes.unshift(row);
  }
  writeLocalDb(store);
  res.status(201).json({ codes: created.map(adminCode) });
}));

app.post('/api/admin/codes/:code/logout', wrap(async (req, res) => {
  const code = codeParam(req);
  if (db) {
    const row = must(await db.from('access_codes').update({ device_id: null, session_token_hash: null }).eq('code', code).select(CODE_ADMIN_COLS).maybeSingle());
    if (!row) throw new HttpError(404, 'Code not found');
    return res.json({ code: adminCode(row) });
  }
  const store = readLocalDb();
  const row = store.access_codes.find((c) => c.code === code);
  if (!row) throw new HttpError(404, 'Code not found');
  row.device_id = null; row.session_token_hash = null; writeLocalDb(store);
  res.json({ code: adminCode(row) });
}));

app.delete('/api/admin/codes/:code', wrap(async (req, res) => {
  const code = codeParam(req);
  if (db) { must(await db.from('access_codes').delete().eq('code', code)); return res.json({ ok: true }); }
  const store = readLocalDb();
  store.access_codes = store.access_codes.filter((c) => c.code !== code);
  writeLocalDb(store);
  res.json({ ok: true });
}));

app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

const PUBLIC_DIR = path.join(__dirname, 'public');
const HAS_PUBLIC_INDEX = fs.existsSync(path.join(PUBLIC_DIR, 'index.html'));

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'KSJ VIP API', storage: HAS_SUPABASE ? 'supabase' : 'local-json' });
});

if (fs.existsSync(PUBLIC_DIR)) {
  app.use(express.static(PUBLIC_DIR, {
    extensions: ['html'],
    setHeaders(res, file) {
      if (/\.(html|json)$/.test(file) || file.endsWith('sw.js')) res.set('Cache-Control', 'no-cache');
      else res.set('Cache-Control', 'public, max-age=604800');
    },
  }));
}

app.get(['/admin', '/admin.html'], (_req, res, next) => {
  const adminFile = path.join(PUBLIC_DIR, 'admin.html');
  if (fs.existsSync(adminFile)) return res.sendFile(adminFile);
  return next();
});

app.use((req, res, next) => {
  if (req.method === 'GET') {
    if (HAS_PUBLIC_INDEX && req.accepts('html')) {
      return res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
    }
    if (req.path === '/') {
      return res.json({ ok: true, service: 'KSJ VIP API', storage: HAS_SUPABASE ? 'supabase' : 'local-json' });
    }
  }
  next();
});

app.use((err, _req, res, _next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body' });
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Server error' : err.message });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`KSJ VIP running → http://localhost:${PORT}  (storage: ${HAS_SUPABASE ? 'supabase' : 'local-json'}, admin-pass: ${HAS_ADMIN_PASS ? 'env' : 'temp:ksj1234'})`);
});
