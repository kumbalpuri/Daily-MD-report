import crypto from 'crypto';
import Database from 'better-sqlite3';
import { REGISTRY_DB_PATH } from './db.ts';

export type UserRole =
  | 'DATA_ADMIN'
  | 'TEAM_LEADER'
  | 'SHIFT_SUPERVISOR'
  | 'PRODUCTION_PLANNER'
  | 'PRODUCTION_COORDINATOR'
  | 'MF_MANAGER'
  | 'PLANT_HEAD'
  | 'OPERATION_HEAD';

export const ALLOWED_ROLES = new Set<UserRole>([
  'DATA_ADMIN',
  'TEAM_LEADER',
  'SHIFT_SUPERVISOR',
  'PRODUCTION_PLANNER',
  'PRODUCTION_COORDINATOR',
  'MF_MANAGER',
  'PLANT_HEAD',
  'OPERATION_HEAD',
]);

export const ROLE_LABELS: Record<UserRole, string> = {
  DATA_ADMIN: 'Data Admin',
  TEAM_LEADER: 'Team Leader',
  SHIFT_SUPERVISOR: 'Shift Supervisor',
  PRODUCTION_PLANNER: 'Production Planner',
  PRODUCTION_COORDINATOR: 'Production Coordinator',
  MF_MANAGER: 'Mini Factory Manager',
  PLANT_HEAD: 'Plant Head',
  OPERATION_HEAD: 'Operation Head',
};

export const ALLOWED_MFS = new Set(['ALL', 'MF1', 'MF2', 'MF3', 'Machining']);
export const ALLOWED_SHIFTS = new Set(['ALL', 'A', 'B', 'C']);

export interface SafeUser {
  user_id: string;
  username: string;
  full_name: string;
  role: UserRole;
  role_label: string;
  assigned_mf: string;
  assigned_shift: string;
  is_active: number;
  created_at: string;
  updated_at: string;
}

interface UserDbRow {
  user_id: string;
  username: string;
  full_name: string;
  role: UserRole;
  assigned_mf: string;
  assigned_shift: string;
  password_hash: string;
  password_salt: string;
  is_active: number;
  created_at: string;
  updated_at: string;
}

const authDb = new Database(REGISTRY_DB_PATH);
authDb.pragma('journal_mode = WAL');
authDb.exec(`
  CREATE TABLE IF NOT EXISTS users (
    user_id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    full_name TEXT NOT NULL,
    role TEXT NOT NULL,
    assigned_mf TEXT NOT NULL DEFAULT 'ALL',
    assigned_shift TEXT NOT NULL DEFAULT 'ALL',
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    session_shift TEXT NOT NULL DEFAULT 'ALL',
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
`);

// Safe migration: ensure session_shift column exists on existing sessions table
{
  const sessionCols = new Set(
    (authDb.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>).map((c) => c.name)
  );
  if (!sessionCols.has('session_shift')) {
    authDb.exec("ALTER TABLE sessions ADD COLUMN session_shift TEXT NOT NULL DEFAULT 'ALL'");
  }
}

export function roleRequiresLoginShift(role: UserRole | string): boolean {
  return role === 'TEAM_LEADER' || role === 'SHIFT_SUPERVISOR';
}

function hashPassword(password: string, salt?: string): { hash: string; salt: string } {
  const useSalt = salt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, useSalt, 64).toString('hex');
  return { hash: derived, salt: useSalt };
}

function verifyPassword(password: string, storedHash: string, storedSalt: string): boolean {
  try {
    const derived = crypto.scryptSync(password, storedSalt, 64);
    const expected = Buffer.from(storedHash, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function sha256Hex(val: string): string {
  return crypto.createHash('sha256').update(val).digest('hex');
}

function timingSafeStringEq(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function normalizeMfScope(raw: unknown): string {
  const s = String(raw || 'ALL').trim();
  const up = s.toUpperCase();
  if (up === 'ALL' || !up) return 'ALL';
  if (up === 'MF1' || up === 'M1' || up === 'MINI FACTORY 1') return 'MF1';
  if (up === 'MF2' || up === 'M2' || up === 'MINI FACTORY 2') return 'MF2';
  if (up === 'MF3' || up === 'M3' || up === 'MINI FACTORY 3') return 'MF3';
  if (up === 'MACHINING' || up === 'M/C' || up === 'MC') return 'Machining';
  return 'ALL';
}

export function normalizeShiftScope(raw: unknown): string {
  const up = String(raw || 'ALL').trim().toUpperCase().replace(/^SHIFT\s+/, '');
  if (up === 'A' || up === 'B' || up === 'C') return up;
  return 'ALL';
}

export function mfMatches(scopeMf: string, targetMf: string): boolean {
  const nScope = normalizeMfScope(scopeMf);
  if (nScope === 'ALL') return true;
  return nScope === normalizeMfScope(targetMf);
}

export function shiftMatches(scopeShift: string, targetShift: string): boolean {
  const nScope = normalizeShiftScope(scopeShift);
  if (nScope === 'ALL') return true;
  return nScope === normalizeShiftScope(targetShift);
}

function toSafeUser(row: UserDbRow): SafeUser {
  return {
    user_id: row.user_id,
    username: row.username,
    full_name: row.full_name,
    role: row.role,
    role_label: ROLE_LABELS[row.role] || row.role,
    assigned_mf: row.assigned_mf,
    assigned_shift: row.assigned_shift,
    is_active: row.is_active,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function isPasswordRequiredMode(): boolean {
  const reqFlag = String(process.env.REQUIRE_PASSWORD_AUTH || '').trim().toLowerCase();
  if (reqFlag === 'true' || reqFlag === '1') return true;
  if (Boolean((process.env.ADMIN_PASSCODE || '').trim())) return true;
  return false;
}

export function ensureDefaultTestAccounts() {
  if (isPasswordRequiredMode()) return;

  const now = new Date().toISOString();
  const insertStmt = authDb.prepare(`
    INSERT OR IGNORE INTO users (
      user_id, username, full_name, role, assigned_mf, assigned_shift,
      password_hash, password_salt, is_active, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `);

  const mfs: Array<{ code: string; name: string }> = [
    { code: 'mf1', name: 'MF1' },
    { code: 'mf2', name: 'MF2' },
    { code: 'mf3', name: 'MF3' },
    { code: 'mc', name: 'Machining' },
  ];

  const tx = authDb.transaction(() => {
    // Migrate any legacy shift-specific seeded usernames (tl_mf1_a..c, sup_shift_a..c) to deactivated
    // and clear assigned_shift on all users so shift is chosen at login rather than fixed on the user.
    authDb.prepare(`
      UPDATE users
      SET is_active = 0, updated_at = ?
      WHERE username GLOB 'tl_*_[abc]' OR username GLOB 'sup_shift_[abc]'
    `).run(now);
    authDb.prepare(`
      UPDATE users
      SET assigned_shift = 'ALL', updated_at = ?
      WHERE assigned_shift != 'ALL'
    `).run(now);

    const addAccount = (uname: string, fname: string, role: UserRole, mf: string) => {
      const exists = authDb.prepare('SELECT user_id FROM users WHERE username = ?').get(uname);
      if (exists) return;
      const randomSecret = crypto.randomBytes(24).toString('hex');
      const cred = hashPassword(randomSecret);
      insertStmt.run(
        `USR_${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
        uname,
        fname,
        role,
        mf,
        'ALL',
        cred.hash,
        cred.salt,
        now,
        now
      );
    };

    addAccount('data_admin', 'Data Admin', 'DATA_ADMIN', 'ALL');
    addAccount('op_head', 'Operation Head', 'OPERATION_HEAD', 'ALL');
    addAccount('plant_head', 'Plant Head', 'PLANT_HEAD', 'ALL');
    addAccount('planner', 'Production Planner', 'PRODUCTION_PLANNER', 'ALL');
    for (const m of mfs) {
      addAccount(`mfm_${m.code}`, `${m.name} Mini Factory Manager`, 'MF_MANAGER', m.name);
    }
    for (const m of mfs) {
      addAccount(`pc_${m.code}`, `${m.name} Production Coordinator`, 'PRODUCTION_COORDINATOR', m.name);
    }
    addAccount('shift_supervisor', 'Plant Shift Supervisor', 'SHIFT_SUPERVISOR', 'ALL');
    for (const m of mfs) {
      addAccount(`tl_${m.code}`, `${m.name} Team Leader`, 'TEAM_LEADER', m.name);
    }
  });

  tx();
}

export function listLoginDropdownUsers() {
  const roleOrder: Record<UserRole, number> = {
    DATA_ADMIN: 1,
    OPERATION_HEAD: 2,
    PLANT_HEAD: 3,
    PRODUCTION_PLANNER: 4,
    MF_MANAGER: 5,
    PRODUCTION_COORDINATOR: 6,
    SHIFT_SUPERVISOR: 7,
    TEAM_LEADER: 8,
  };
  const rows = authDb
    .prepare('SELECT username, full_name, role, assigned_mf, assigned_shift FROM users WHERE is_active = 1')
    .all() as Array<{ username: string; full_name: string; role: UserRole; assigned_mf: string; assigned_shift: string }>;

  return rows
    .sort((a, b) => {
      const ra = roleOrder[a.role] || 99;
      const rb = roleOrder[b.role] || 99;
      if (ra !== rb) return ra - rb;
      if (a.assigned_mf !== b.assigned_mf) return a.assigned_mf.localeCompare(b.assigned_mf);
      return a.username.localeCompare(b.username);
    })
    .map(r => ({
      username: r.username,
      full_name: r.full_name,
      role: r.role,
      role_label: ROLE_LABELS[r.role] || r.role,
      assigned_mf: r.assigned_mf,
      assigned_shift: 'ALL',
      requires_shift: roleRequiresLoginShift(r.role),
    }));
}

export function getAuthBootstrapStatus() {
  const passwordRequired = isPasswordRequiredMode();
  if (!passwordRequired) {
    ensureDefaultTestAccounts();
  }
  const row = authDb.prepare('SELECT COUNT(*) AS cnt FROM users WHERE is_active = 1').get() as { cnt: number };
  const hasUsers = Number(row?.cnt || 0) > 0;
  const hasEnvAdmin = Boolean((process.env.ADMIN_PASSCODE || '').trim());
  return {
    initialized: hasUsers,
    needs_setup: passwordRequired && !hasUsers && !hasEnvAdmin,
    has_env_admin: hasEnvAdmin,
    password_required: passwordRequired,
    user_count: Number(row?.cnt || 0),
    login_users: passwordRequired ? [] : listLoginDropdownUsers(),
  };
}

function validateRoleScope(role: UserRole, assignedMf: string, _assignedShift: string): { mf: string; shift: string; error?: string } {
  const mf = normalizeMfScope(assignedMf);
  // Shift is selected dynamically at login for shift-based roles (TEAM_LEADER / SHIFT_SUPERVISOR), never hard-bound to the user
  if (role === 'TEAM_LEADER') {
    if (mf === 'ALL') return { mf, shift: 'ALL', error: 'Team Leader must be assigned to a specific Mini Factory (MF1, MF2, MF3, or Machining).' };
    return { mf, shift: 'ALL' };
  }
  if (role === 'SHIFT_SUPERVISOR') {
    return { mf: 'ALL', shift: 'ALL' };
  }
  if (role === 'PRODUCTION_COORDINATOR' || role === 'MF_MANAGER') {
    if (mf === 'ALL') return { mf, shift: 'ALL', error: `${ROLE_LABELS[role]} must be assigned to a specific Mini Factory (MF1, MF2, MF3, or Machining).` };
    return { mf, shift: 'ALL' };
  }
  return { mf: 'ALL', shift: 'ALL' };
}

export function bootstrapFirstRunAdmin(input: {
  username: string;
  full_name: string;
  password: string;
  seed_plant_roles?: boolean;
  directory_password?: string;
}): { ok: boolean; error?: string; user?: SafeUser; token?: string; seeded_accounts?: Array<{ username: string; role: string; mf: string; shift: string }> } {
  const status = getAuthBootstrapStatus();
  if (status.initialized) {
    return { ok: false, error: 'System is already initialized. Please sign in with your credentials.' };
  }

  const username = String(input.username || '').trim().toLowerCase();
  const fullName = String(input.full_name || '').trim() || 'Operation Head';
  const password = String(input.password || '');

  if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
    return { ok: false, error: 'Username must be 3-32 characters (letters, numbers, dot, underscore, hyphen).' };
  }
  if (password.length < 6) {
    return { ok: false, error: 'Password must be at least 6 characters.' };
  }

  const seedRoles = Boolean(input.seed_plant_roles);
  const dirPassword = String(input.directory_password || password);
  if (seedRoles && dirPassword.length < 6) {
    return { ok: false, error: 'Role directory password must be at least 6 characters.' };
  }

  const now = new Date().toISOString();
  const adminId = `USR_${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const adminCred = hashPassword(password);

  const insertStmt = authDb.prepare(`
    INSERT INTO users (
      user_id, username, full_name, role, assigned_mf, assigned_shift,
      password_hash, password_salt, is_active, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `);

  const seededAccounts: Array<{ username: string; role: string; mf: string; shift: string }> = [];

  const tx = authDb.transaction(() => {
    const checkAgain = authDb.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
    if (Number(checkAgain?.cnt || 0) > 0) {
      throw new Error('ALREADY_INITIALIZED');
    }

    insertStmt.run(
      adminId,
      username,
      fullName,
      'OPERATION_HEAD',
      'ALL',
      'ALL',
      adminCred.hash,
      adminCred.salt,
      now,
      now
    );

    if (seedRoles) {
      const mfs: Array<{ code: string; name: string }> = [
        { code: 'mf1', name: 'MF1' },
        { code: 'mf2', name: 'MF2' },
        { code: 'mf3', name: 'MF3' },
        { code: 'mc', name: 'Machining' },
      ];
      const shifts: Array<'A' | 'B' | 'C'> = ['A', 'B', 'C'];

      const addSeed = (uname: string, fname: string, role: UserRole, mf: string, shift: string) => {
        if (uname === username) return;
        const c = hashPassword(dirPassword);
        insertStmt.run(
          `USR_${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
          uname,
          fname,
          role,
          mf,
          shift,
          c.hash,
          c.salt,
          now,
          now
        );
        seededAccounts.push({ username: uname, role: ROLE_LABELS[role], mf, shift });
      };

      // Individual Team Leaders per Mini Factory (shift chosen at login)
      for (const m of mfs) {
        addSeed(`tl_${m.code}`, `${m.name} Team Leader`, 'TEAM_LEADER', m.name, 'ALL');
      }
      // Plant-wide Shift Supervisor (shift chosen at login)
      addSeed('shift_supervisor', 'Plant Shift Supervisor', 'SHIFT_SUPERVISOR', 'ALL', 'ALL');
      // Dedicated Production Planner (All Mini Factories)
      addSeed('planner', 'Production Planner', 'PRODUCTION_PLANNER', 'ALL', 'ALL');
      // Production Coordinators per Mini Factory
      for (const m of mfs) {
        addSeed(`pc_${m.code}`, `${m.name} Production Coordinator`, 'PRODUCTION_COORDINATOR', m.name, 'ALL');
      }
      // Mini Factory Managers per Mini Factory
      for (const m of mfs) {
        addSeed(`mfm_${m.code}`, `${m.name} Mini Factory Manager`, 'MF_MANAGER', m.name, 'ALL');
      }
      // Plant Head
      addSeed('plant_head', 'Plant Head', 'PLANT_HEAD', 'ALL', 'ALL');
      // Data Admin
      addSeed('data_admin', 'Data Admin', 'DATA_ADMIN', 'ALL', 'ALL');
    }
  });

  try {
    tx();
  } catch (e: any) {
    if (e?.message === 'ALREADY_INITIALIZED') {
      return { ok: false, error: 'System is already initialized. Please sign in.' };
    }
    throw e;
  }

  const createdRow = authDb.prepare('SELECT * FROM users WHERE user_id = ?').get(adminId) as UserDbRow;
  const token = createSessionForUser(adminId);
  return { ok: true, user: toSafeUser(createdRow), token, seeded_accounts: seededAccounts };
}

export function createSessionForUser(userId: string, sessionShift = 'ALL'): string {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = sha256Hex(rawToken);
  const now = new Date();
  const expires = new Date(now.getTime() + 12 * 60 * 60 * 1000); // 12 hours
  const safeShift = normalizeShiftScope(sessionShift);
  // Prune expired sessions occasionally
  authDb.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now.toISOString());
  authDb.prepare(
    'INSERT INTO sessions (token_hash, user_id, session_shift, created_at, expires_at) VALUES (?, ?, ?, ?, ?)'
  ).run(tokenHash, userId, safeShift, now.toISOString(), expires.toISOString());
  return rawToken;
}

export function loginWithCredentials(
  usernameRaw: string,
  passwordRaw: string,
  loginShiftRaw?: string
): { ok: boolean; error?: string; user?: SafeUser; token?: string } {
  const username = String(usernameRaw || '').trim().toLowerCase();
  const password = String(passwordRaw || '');
  const passwordRequired = isPasswordRequiredMode();

  if (!username) {
    return { ok: false, error: 'Please select a user.' };
  }
  if (passwordRequired && !password) {
    return { ok: false, error: 'Username and password are required.' };
  }

  if (!passwordRequired) {
    ensureDefaultTestAccounts();
  }

  // Optional env-configured Operation Head override (ADMIN_PASSCODE)
  const envPass = (process.env.ADMIN_PASSCODE || '').trim();
  if (envPass && (username === 'admin' || username === 'ophead') && timingSafeStringEq(password, envPass)) {
    const existing = authDb.prepare('SELECT * FROM users WHERE username = ?').get(username) as UserDbRow | undefined;
    let uid = existing?.user_id;
    const now = new Date().toISOString();
    if (!uid) {
      uid = `USR_ENV_ADMIN`;
      const c = hashPassword(envPass);
      authDb.prepare(`
        INSERT OR REPLACE INTO users (
          user_id, username, full_name, role, assigned_mf, assigned_shift,
          password_hash, password_salt, is_active, created_at, updated_at
        ) VALUES (?, ?, 'Operation Head (Admin)', 'OPERATION_HEAD', 'ALL', 'ALL', ?, ?, 1, ?, ?)
      `).run(uid, username, c.hash, c.salt, now, now);
    }
    const row = authDb.prepare('SELECT * FROM users WHERE user_id = ?').get(uid) as UserDbRow;
    const token = createSessionForUser(uid, 'ALL');
    return { ok: true, user: toSafeUser(row), token };
  }

  const row = authDb.prepare('SELECT * FROM users WHERE username = ?').get(username) as UserDbRow | undefined;
  if (!row) {
    return { ok: false, error: passwordRequired ? 'Invalid username or password.' : 'Selected user was not found.' };
  }
  if (passwordRequired && !verifyPassword(password, row.password_hash, row.password_salt)) {
    return { ok: false, error: 'Invalid username or password.' };
  }
  if (!row.is_active) {
    return { ok: false, error: 'This account has been deactivated. Contact Operation Head or Plant Head.' };
  }

  let effectiveShift = 'ALL';
  if (roleRequiresLoginShift(row.role)) {
    const chosen = normalizeShiftScope(loginShiftRaw);
    if (chosen !== 'A' && chosen !== 'B' && chosen !== 'C') {
      return { ok: false, error: 'Please select your Shift (A, B, or C) to sign in.' };
    }
    effectiveShift = chosen;
  }

  const token = createSessionForUser(row.user_id, effectiveShift);
  const safeUser = toSafeUser(row);
  safeUser.assigned_shift = effectiveShift;
  return { ok: true, user: safeUser, token };
}

export function getUserBySessionToken(rawToken: string): SafeUser | null {
  const clean = String(rawToken || '').trim();
  if (!clean) return null;
  const tokenHash = sha256Hex(clean);
  const nowIso = new Date().toISOString();
  const row = authDb.prepare(`
    SELECT u.*, s.session_shift
    FROM sessions s
    JOIN users u ON u.user_id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ? AND u.is_active = 1
  `).get(tokenHash, nowIso) as (UserDbRow & { session_shift?: string }) | undefined;
  if (!row) return null;
  const safe = toSafeUser(row);
  if (roleRequiresLoginShift(safe.role)) {
    const sh = normalizeShiftScope(row.session_shift);
    safe.assigned_shift = sh === 'A' || sh === 'B' || sh === 'C' ? sh : 'A';
  } else {
    safe.assigned_shift = 'ALL';
  }
  return safe;
}

export function revokeSessionToken(rawToken: string) {
  const clean = String(rawToken || '').trim();
  if (!clean) return;
  authDb.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256Hex(clean));
}

export function listAllUsers(): SafeUser[] {
  const rows = authDb
    .prepare('SELECT * FROM users ORDER BY role ASC, assigned_mf ASC, assigned_shift ASC, username ASC')
    .all() as UserDbRow[];
  return rows.map(toSafeUser);
}

export function createUserAccount(input: {
  username: string;
  full_name: string;
  role: string;
  assigned_mf?: string;
  assigned_shift?: string;
  password: string;
}): { ok: boolean; error?: string; user?: SafeUser } {
  const username = String(input.username || '').trim().toLowerCase();
  const fullName = String(input.full_name || '').trim();
  const role = String(input.role || '').trim().toUpperCase() as UserRole;
  const password = String(input.password || '');

  if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
    return { ok: false, error: 'Username must be 3-32 lowercase characters (a-z, 0-9, ., _, -).' };
  }
  if (!fullName || fullName.length > 80) {
    return { ok: false, error: 'Full name is required (max 80 characters).' };
  }
  if (!ALLOWED_ROLES.has(role)) {
    return { ok: false, error: 'Invalid role selected.' };
  }
  const passwordRequired = isPasswordRequiredMode();
  if (passwordRequired && password.length < 6) {
    return { ok: false, error: 'Password must be at least 6 characters.' };
  }
  if (!passwordRequired && password && password.length < 6) {
    return { ok: false, error: 'Password must be at least 6 characters if provided.' };
  }

  const scope = validateRoleScope(role, input.assigned_mf || 'ALL', input.assigned_shift || 'ALL');
  if (scope.error) return { ok: false, error: scope.error };

  const exists = authDb.prepare('SELECT user_id FROM users WHERE username = ?').get(username);
  if (exists) {
    return { ok: false, error: `Username "${username}" already exists.` };
  }

  const now = new Date().toISOString();
  const uid = `USR_${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const effectivePassword = password || crypto.randomBytes(24).toString('hex');
  const cred = hashPassword(effectivePassword);
  authDb.prepare(`
    INSERT INTO users (
      user_id, username, full_name, role, assigned_mf, assigned_shift,
      password_hash, password_salt, is_active, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `).run(uid, username, fullName, role, scope.mf, scope.shift, cred.hash, cred.salt, now, now);

  const created = authDb.prepare('SELECT * FROM users WHERE user_id = ?').get(uid) as UserDbRow;
  return { ok: true, user: toSafeUser(created) };
}

export function updateUserPasswordOrStatus(input: {
  user_id: string;
  new_password?: string;
  is_active?: boolean;
  full_name?: string;
  assigned_mf?: string;
  assigned_shift?: string;
  actor_user_id: string;
}): { ok: boolean; error?: string; user?: SafeUser } {
  const uid = String(input.user_id || '').trim();
  const existing = authDb.prepare('SELECT * FROM users WHERE user_id = ?').get(uid) as UserDbRow | undefined;
  if (!existing) return { ok: false, error: 'User not found.' };

  if (input.is_active === false && uid === input.actor_user_id) {
    return { ok: false, error: 'You cannot deactivate your own active account.' };
  }

  const now = new Date().toISOString();
  const nextActive = typeof input.is_active === 'boolean' ? (input.is_active ? 1 : 0) : existing.is_active;
  const nextName = input.full_name !== undefined && String(input.full_name).trim()
    ? String(input.full_name).trim().slice(0, 80)
    : existing.full_name;
  const scope = validateRoleScope(
    existing.role,
    input.assigned_mf !== undefined ? input.assigned_mf : existing.assigned_mf,
    input.assigned_shift !== undefined ? input.assigned_shift : existing.assigned_shift
  );
  if (scope.error) return { ok: false, error: scope.error };

  let nextHash = existing.password_hash;
  let nextSalt = existing.password_salt;
  if (input.new_password !== undefined && input.new_password !== '') {
    if (String(input.new_password).length < 6) {
      return { ok: false, error: 'New password must be at least 6 characters.' };
    }
    const c = hashPassword(String(input.new_password));
    nextHash = c.hash;
    nextSalt = c.salt;
    // Invalidate existing sessions on password reset
    authDb.prepare('DELETE FROM sessions WHERE user_id = ?').run(uid);
  }
  if (!nextActive) {
    authDb.prepare('DELETE FROM sessions WHERE user_id = ?').run(uid);
  }

  authDb.prepare(`
    UPDATE users
    SET full_name = ?, assigned_mf = ?, assigned_shift = ?, password_hash = ?, password_salt = ?, is_active = ?, updated_at = ?
    WHERE user_id = ?
  `).run(nextName, scope.mf, scope.shift, nextHash, nextSalt, nextActive, now, uid);

  const updated = authDb.prepare('SELECT * FROM users WHERE user_id = ?').get(uid) as UserDbRow;
  return { ok: true, user: toSafeUser(updated) };
}
