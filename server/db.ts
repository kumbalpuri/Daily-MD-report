import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import * as XLSXNamespace from 'xlsx';
const XLSX: typeof XLSXNamespace = (XLSXNamespace as any).default || XLSXNamespace;

export const INPUT_DIR = path.resolve(process.cwd(), 'Input');
export const PERIODS_ROOT_DIR = path.join(INPUT_DIR, 'Periods');
export const REGISTRY_DB_PATH = path.join(INPUT_DIR, 'periods_registry.db');
export const DEFAULT_PERIOD_YM = '2026-12';

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

if (!fs.existsSync(INPUT_DIR)) {
  fs.mkdirSync(INPUT_DIR, { recursive: true });
}
if (!fs.existsSync(PERIODS_ROOT_DIR)) {
  fs.mkdirSync(PERIODS_ROOT_DIR, { recursive: true });
}

export function isValidPeriodYm(val: unknown): val is string {
  return typeof val === 'string' && PERIOD_RE.test(val.trim());
}

export function normalizePeriodYm(raw?: unknown): string {
  const s = String(raw || '').trim();
  if (PERIOD_RE.test(s)) return s;
  return DEFAULT_PERIOD_YM;
}

export function formatPeriodLabel(ym: string): string {
  const [y, m] = ym.split('-');
  const mi = parseInt(m, 10) - 1;
  return `${MONTH_NAMES[mi] || m} ${y}`;
}

export function getPeriodPaths(periodYm: string) {
  const safeYm = normalizePeriodYm(periodYm);
  const periodDir = path.resolve(PERIODS_ROOT_DIR, safeYm);
  if (!periodDir.startsWith(PERIODS_ROOT_DIR + path.sep)) {
    throw new Error('Invalid period path');
  }
  const manpowerDir = path.join(periodDir, 'Manpower Data');
  const dbPath = path.join(periodDir, 'executive_mis.db');
  const deviationXlsx = path.join(periodDir, 'Executive_4M_Deviation_Log.xlsx');
  return {
    periodYm: safeYm,
    periodDir,
    manpowerDir,
    dbPath,
    deviationXlsx,
  };
}

// ============================================================================
// STRICT REQUIRED FILE ALLOWLIST & ROUTING MATCHER
// ============================================================================
export interface StandardInputSpec {
  id: string;
  canonicalName: string;
  stems: string[];
  required: boolean;
  description: string;
  targetSubdir: string; // '' for period root, 'Manpower Data' for manpower req
}

export const STANDARD_INPUT_SPECS: StandardInputSpec[] = [
  { id: 'calendar', canonicalName: 'Calendar.xlsx', stems: ['calendar'], required: true, description: 'Working days & week numbers', targetSubdir: '' },
  { id: 'crm', canonicalName: 'CRM.xlsx', stems: ['crm'], required: true, description: 'Weekly CRM plan by line', targetSubdir: '' },
  { id: 'demand', canonicalName: 'Demand.xlsx', stems: ['demand'], required: true, description: 'Monthly demand & target', targetSubdir: '' },
  { id: 'exchange', canonicalName: 'Exchange Rate.xlsx', stems: ['exchange rate', 'exchange_rate', 'exchangerate'], required: false, description: 'Currency rates', targetSubdir: '' },
  { id: 'master', canonicalName: 'Master.xlsx', stems: ['master'], required: true, description: 'Part master, line & MF map', targetSubdir: '' },
  { id: 'mb51', canonicalName: 'Mb51.xlsx', stems: ['mb51'], required: true, description: 'SAP MB51 actual production', targetSubdir: '' },
  { id: 'mb52', canonicalName: 'MB52.xlsx', stems: ['mb52'], required: false, description: 'SAP MB52 plant stock', targetSubdir: '' },
  { id: 'price', canonicalName: 'Price.xlsx', stems: ['price'], required: true, description: 'Unit sales price list', targetSubdir: '' },
  { id: 'prod_plan', canonicalName: 'Production Plan.xlsx', stems: ['production plan', 'production_plan', 'productionplan'], required: true, description: 'Daily MF production plan', targetSubdir: '' },
  { id: 'rmpm', canonicalName: 'Critical_RMPM_Input.xlsx', stems: ['critical_rmpm_input', 'critical rmpm input', 'critical_rmpm'], required: false, description: 'Critical RMPM & customer stock', targetSubdir: '' },
  { id: 'manpower_req', canonicalName: 'Manpower Requirement.xlsx', stems: ['manpower requirement', 'manpower_requirement', 'manpowerrequirement'], required: false, description: 'Daily manpower requirement', targetSubdir: 'Manpower Data' },
  { id: 'dev_log', canonicalName: 'Executive_4M_Deviation_Log.xlsx', stems: ['executive_4m_deviation_log', 'executive 4m deviation log'], required: false, description: '4M deviation log workbook', targetSubdir: '' },
];

const ALLOWED_EXCEL_EXTS = new Set(['.xlsx', '.xls', '.xlsm', '.csv']);

export interface MatchedUploadTarget {
  matched: boolean;
  canonicalName: string;
  relDest: string; // Relative to periodDir (e.g., "Calendar.xlsx" or "Manpower Data/MF1/file.xlsx")
  category: string;
  reason?: string;
}

function detectManpowerUnitFromPathOrName(relPath: string, baseName: string): 'MF1' | 'MF2' | 'MF3' | 'Machining' | null {
  const segs = relPath.replace(/\\/g, '/').split('/').map((s) => s.trim().toLowerCase()).filter(Boolean);
  // Inspect folder segments (excluding filename)
  const dirSegs = segs.slice(0, Math.max(0, segs.length - 1));
  for (let i = dirSegs.length - 1; i >= 0; i--) {
    const seg = dirSegs[i];
    if (seg === 'mf1' || seg === 'mf-1' || seg === 'mf 1' || seg === 'm1' || seg === 'mini factory 1') return 'MF1';
    if (seg === 'mf2' || seg === 'mf-2' || seg === 'mf 2' || seg === 'm2' || seg === 'mini factory 2') return 'MF2';
    if (seg === 'mf3' || seg === 'mf-3' || seg === 'mf 3' || seg === 'm3' || seg === 'mini factory 3') return 'MF3';
    if (seg === 'machining' || seg === 'm/c' || seg === 'mc' || seg.includes('machining')) return 'Machining';
  }
  // Fallback: inspect filename stem for explicit attendance naming
  const stem = path.parse(baseName).name.trim().toLowerCase();
  if (/^mf[\s_-]?1\b/.test(stem) || (stem.includes('mf1') && stem.includes('att'))) return 'MF1';
  if (/^mf[\s_-]?2\b/.test(stem) || (stem.includes('mf2') && stem.includes('att'))) return 'MF2';
  if (/^mf[\s_-]?3\b/.test(stem) || (stem.includes('mf3') && stem.includes('att'))) return 'MF3';
  if (/^machining\b/.test(stem) || (stem.includes('machining') && stem.includes('att'))) return 'Machining';
  return null;
}

export function matchRequiredInputFile(originalName: string, relPath = ''): MatchedUploadTarget {
  const baseName = path.basename(originalName || '').trim();
  if (!baseName || baseName.startsWith('~$') || baseName.startsWith('.')) {
    return { matched: false, canonicalName: '', relDest: '', category: '', reason: 'Temporary or hidden file' };
  }
  const parsed = path.parse(baseName);
  const ext = parsed.ext.toLowerCase();
  if (!ALLOWED_EXCEL_EXTS.has(ext)) {
    return { matched: false, canonicalName: '', relDest: '', category: '', reason: 'Unsupported file type' };
  }
  const normStem = parsed.name.replace(/\s+/g, ' ').trim().toLowerCase();

  // Never accept legacy generated CRM_Weekly_Rollover_Plan.xlsx as an uploaded input
  if (normStem.includes('crm_weekly_rollover') || normStem.includes('crm weekly rollover')) {
    return { matched: false, canonicalName: '', relDest: '', category: '', reason: 'Generated rollover output is now stored in SQLite DB' };
  }

  // 1. Check exact standard input specs
  for (const spec of STANDARD_INPUT_SPECS) {
    if (spec.stems.includes(normStem)) {
      const targetName = spec.canonicalName;
      const relDest = spec.targetSubdir ? `${spec.targetSubdir}/${targetName}` : targetName;
      return {
        matched: true,
        canonicalName: targetName,
        relDest,
        category: spec.targetSubdir || 'Standard Input',
      };
    }
  }

  // 2. Check Manpower unit attendance files (inside MF1/MF2/MF3/Machining subfolder or named accordingly)
  const mpUnit = detectManpowerUnitFromPathOrName(relPath || baseName, baseName);
  if (mpUnit) {
    const safeFile = baseName.replace(/[^a-zA-Z0-9._\-\s]/g, '');
    if (safeFile) {
      return {
        matched: true,
        canonicalName: safeFile,
        relDest: `Manpower Data/${mpUnit}/${safeFile}`,
        category: `Manpower Data/${mpUnit}`,
      };
    }
  }

  return { matched: false, canonicalName: '', relDest: '', category: '', reason: 'Filename does not match required input list' };
}

// ============================================================================
// MASTER REGISTRY DB (TRACKS ALL MONTHLY / YEARLY DATABASES)
// ============================================================================
const registryDb = new Database(REGISTRY_DB_PATH);
registryDb.pragma('journal_mode = WAL');
registryDb.exec(`
  CREATE TABLE IF NOT EXISTS periods (
    period_ym TEXT PRIMARY KEY,
    year INTEGER NOT NULL,
    month INTEGER NOT NULL,
    label TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    file_count INTEGER DEFAULT 0,
    has_crm_rollover INTEGER DEFAULT 0,
    has_data INTEGER DEFAULT 0
  );
`);

export interface PeriodRecord {
  period_ym: string;
  year: number;
  month: number;
  label: string;
  created_at: string;
  updated_at: string;
  file_count: number;
  has_crm_rollover: number;
  has_data: number;
}

const periodDbCache = new Map<string, Database.Database>();

function initPeriodSchema(periodDb: Database.Database) {
  periodDb.pragma('journal_mode = WAL');
  periodDb.exec(`
    CREATE TABLE IF NOT EXISTS deviations (
      Entry_ID TEXT PRIMARY KEY,
      Key TEXT NOT NULL,
      Level TEXT NOT NULL,
      Mini_Factory TEXT NOT NULL,
      Product_Number TEXT NOT NULL,
      Product_Name TEXT NOT NULL,
      Category_4M TEXT NOT NULL,
      Issues TEXT NOT NULL,
      Action_Taken TEXT NOT NULL,
      Responsible TEXT NOT NULL,
      Target_Date TEXT NOT NULL,
      Recoverable TEXT NOT NULL,
      Escalation TEXT NOT NULL,
      Status TEXT NOT NULL,
      Updated_At TEXT NOT NULL,
      Report_Date TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS callouts (
      id TEXT PRIMARY KEY,
      section TEXT NOT NULL,
      mf TEXT NOT NULL,
      line TEXT NOT NULL,
      date TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS manpower_actions (
      emp_uid TEXT PRIMARY KEY,
      unit TEXT NOT NULL,
      emp_no TEXT NOT NULL,
      hr_status TEXT NOT NULL,
      supervisor_action TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS crm_rollover_outputs (
      id TEXT PRIMARY KEY,
      period_ym TEXT NOT NULL,
      ref_date TEXT NOT NULL,
      active_week INTEGER NOT NULL,
      row_count INTEGER NOT NULL,
      meta_json TEXT NOT NULL,
      summary_rows_json TEXT NOT NULL,
      daily_plan_rows_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS dashboard_snapshots (
      id TEXT PRIMARY KEY,
      period_ym TEXT NOT NULL,
      default_ref_date TEXT NOT NULL,
      products_count INTEGER NOT NULL,
      deviations_count INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS daily_plan_entries (
      plan_key TEXT PRIMARY KEY,
      date TEXT NOT NULL,
      mf TEXT NOT NULL,
      line TEXT NOT NULL,
      part TEXT NOT NULL,
      name TEXT NOT NULL,
      shift_a REAL NOT NULL DEFAULT 0,
      shift_b REAL NOT NULL DEFAULT 0,
      shift_c REAL NOT NULL DEFAULT 0,
      total_qty REAL NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'MANUAL',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS shift_actual_entries (
      entry_key TEXT PRIMARY KEY,
      date TEXT NOT NULL,
      mf TEXT NOT NULL,
      line TEXT NOT NULL,
      part TEXT NOT NULL,
      name TEXT NOT NULL,
      shift TEXT NOT NULL,
      plan_qty REAL NOT NULL DEFAULT 0,
      actual_qty REAL NOT NULL DEFAULT 0,
      scrap_qty REAL NOT NULL DEFAULT 0,
      downtime_mins REAL NOT NULL DEFAULT 0,
      team_leader TEXT NOT NULL DEFAULT '',
      remarks TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workflow_audit_log (
      id TEXT PRIMARY KEY,
      item_type TEXT NOT NULL,
      item_key TEXT NOT NULL,
      entry_date TEXT NOT NULL DEFAULT '',
      mf TEXT NOT NULL DEFAULT '',
      shift TEXT NOT NULL DEFAULT '',
      part TEXT NOT NULL DEFAULT '',
      from_status TEXT NOT NULL DEFAULT '',
      to_status TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL,
      actor_username TEXT NOT NULL DEFAULT '',
      actor_name TEXT NOT NULL DEFAULT '',
      actor_role TEXT NOT NULL DEFAULT '',
      remark TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS today_escalations (
      esc_id TEXT PRIMARY KEY,
      plan_date TEXT NOT NULL,
      level TEXT NOT NULL,
      mini_factory TEXT NOT NULL,
      product_number TEXT NOT NULL,
      product_name TEXT NOT NULL,
      risk_category TEXT NOT NULL,
      priority TEXT NOT NULL,
      issue_bottleneck TEXT NOT NULL,
      management_intervention TEXT NOT NULL,
      escalated_to TEXT NOT NULL,
      action_owner TEXT NOT NULL,
      target_time TEXT NOT NULL,
      status TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  // Safe schema migrations for existing per-month SQLite databases
  const ensureColumns = (table: string, cols: Array<[string, string]>) => {
    const existing = new Set(
      (periodDb.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name)
    );
    for (const [colName, colDef] of cols) {
      if (!existing.has(colName)) {
        periodDb.exec(`ALTER TABLE ${table} ADD COLUMN ${colName} ${colDef}`);
      }
    }
  };

  ensureColumns('shift_actual_entries', [
    ['workflow_status', "TEXT NOT NULL DEFAULT 'PENDING_SUPERVISOR'"],
    ['submitted_by', "TEXT NOT NULL DEFAULT ''"],
    ['supervisor_by', "TEXT NOT NULL DEFAULT ''"],
    ['supervisor_at', "TEXT NOT NULL DEFAULT ''"],
    ['supervisor_remark', "TEXT NOT NULL DEFAULT ''"],
    ['coordinator_by', "TEXT NOT NULL DEFAULT ''"],
    ['coordinator_at', "TEXT NOT NULL DEFAULT ''"],
    ['coordinator_decision', "TEXT NOT NULL DEFAULT ''"],
    ['coordinator_remark', "TEXT NOT NULL DEFAULT ''"],
    ['mf_manager_by', "TEXT NOT NULL DEFAULT ''"],
    ['mf_manager_at', "TEXT NOT NULL DEFAULT ''"],
    ['mf_manager_remark', "TEXT NOT NULL DEFAULT ''"],
    ['plant_head_by', "TEXT NOT NULL DEFAULT ''"],
    ['plant_head_at', "TEXT NOT NULL DEFAULT ''"],
    ['plant_head_remark', "TEXT NOT NULL DEFAULT ''"],
    ['op_head_by', "TEXT NOT NULL DEFAULT ''"],
    ['op_head_at', "TEXT NOT NULL DEFAULT ''"],
    ['op_head_remark', "TEXT NOT NULL DEFAULT ''"],
  ]);

  ensureColumns('deviations', [
    ['Report_Date', "TEXT NOT NULL DEFAULT ''"],
    ['Shift', "TEXT NOT NULL DEFAULT 'ALL'"],
    ['Entry_Date', "TEXT NOT NULL DEFAULT ''"],
    ['Workflow_Status', "TEXT NOT NULL DEFAULT 'PENDING_MF_MANAGER'"],
    ['Created_By', "TEXT NOT NULL DEFAULT ''"],
    ['Created_By_Role', "TEXT NOT NULL DEFAULT ''"],
    ['Supervisor_By', "TEXT NOT NULL DEFAULT ''"],
    ['Supervisor_Remark', "TEXT NOT NULL DEFAULT ''"],
    ['Coordinator_Decision', "TEXT NOT NULL DEFAULT ''"],
    ['Coordinator_By', "TEXT NOT NULL DEFAULT ''"],
    ['Coordinator_Remark', "TEXT NOT NULL DEFAULT ''"],
    ['MF_Manager_By', "TEXT NOT NULL DEFAULT ''"],
    ['MF_Manager_Remark', "TEXT NOT NULL DEFAULT ''"],
    ['Plant_Head_By', "TEXT NOT NULL DEFAULT ''"],
    ['Plant_Head_Remark', "TEXT NOT NULL DEFAULT ''"],
    ['Op_Head_By', "TEXT NOT NULL DEFAULT ''"],
    ['Op_Head_Remark', "TEXT NOT NULL DEFAULT ''"],
  ]);
}

export function registerPeriodInRegistry(periodYm: string): PeriodRecord {
  const safeYm = normalizePeriodYm(periodYm);
  const { periodDir, manpowerDir } = getPeriodPaths(safeYm);
  if (!fs.existsSync(periodDir)) fs.mkdirSync(periodDir, { recursive: true });
  if (!fs.existsSync(manpowerDir)) fs.mkdirSync(manpowerDir, { recursive: true });

  const [yStr, mStr] = safeYm.split('-');
  const year = parseInt(yStr, 10);
  const month = parseInt(mStr, 10);
  const label = formatPeriodLabel(safeYm);
  const now = new Date().toISOString();

  const existing = registryDb.prepare('SELECT * FROM periods WHERE period_ym = ?').get(safeYm) as PeriodRecord | undefined;
  if (!existing) {
    registryDb.prepare(`
      INSERT INTO periods (period_ym, year, month, label, created_at, updated_at, file_count, has_crm_rollover, has_data)
      VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0)
    `).run(safeYm, year, month, label, now, now);
  }
  // Ensure DB file is initialized
  getPeriodDb(safeYm);
  return updatePeriodStatsInRegistry(safeYm);
}

export function getPeriodDb(periodYm: string): Database.Database {
  const safeYm = normalizePeriodYm(periodYm);
  const cached = periodDbCache.get(safeYm);
  if (cached) return cached;

  const { periodDir, manpowerDir, dbPath } = getPeriodPaths(safeYm);
  if (!fs.existsSync(periodDir)) fs.mkdirSync(periodDir, { recursive: true });
  if (!fs.existsSync(manpowerDir)) fs.mkdirSync(manpowerDir, { recursive: true });

  const pdb = new Database(dbPath);
  initPeriodSchema(pdb);
  periodDbCache.set(safeYm, pdb);
  return pdb;
}

export function countExcelFilesInPeriod(periodYm: string): number {
  const { periodDir } = getPeriodPaths(periodYm);
  if (!fs.existsSync(periodDir)) return 0;
  let cnt = 0;
  function walk(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (!entry.name.startsWith('~$')) {
        const ext = path.extname(entry.name).toLowerCase();
        if (ALLOWED_EXCEL_EXTS.has(ext) && !entry.name.toLowerCase().includes('crm_weekly_rollover')) {
          cnt++;
        }
      }
    }
  }
  walk(periodDir);
  return cnt;
}

export function updatePeriodStatsInRegistry(periodYm: string): PeriodRecord {
  const safeYm = normalizePeriodYm(periodYm);
  const pdb = getPeriodDb(safeYm);
  const fileCount = countExcelFilesInPeriod(safeYm);
  const crmRow = pdb.prepare('SELECT row_count FROM crm_rollover_outputs WHERE id = ?').get('latest') as { row_count: number } | undefined;
  const snapRow = pdb.prepare('SELECT products_count FROM dashboard_snapshots WHERE id = ?').get('latest') as { products_count: number } | undefined;

  const hasCrm = crmRow && crmRow.row_count > 0 ? 1 : 0;
  const hasData = (snapRow && snapRow.products_count > 0) || fileCount >= 4 ? 1 : 0;
  const now = new Date().toISOString();

  const [yStr, mStr] = safeYm.split('-');
  registryDb.prepare(`
    INSERT INTO periods (period_ym, year, month, label, created_at, updated_at, file_count, has_crm_rollover, has_data)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(period_ym) DO UPDATE SET
      updated_at = excluded.updated_at,
      file_count = excluded.file_count,
      has_crm_rollover = excluded.has_crm_rollover,
      has_data = excluded.has_data
  `).run(safeYm, parseInt(yStr, 10), parseInt(mStr, 10), formatPeriodLabel(safeYm), now, now, fileCount, hasCrm, hasData);

  return registryDb.prepare('SELECT * FROM periods WHERE period_ym = ?').get(safeYm) as PeriodRecord;
}

export function listAllPeriods(): PeriodRecord[] {
  // Also discover any period folder on disk not yet in registry
  if (fs.existsSync(PERIODS_ROOT_DIR)) {
    for (const entry of fs.readdirSync(PERIODS_ROOT_DIR, { withFileTypes: true })) {
      if (entry.isDirectory() && isValidPeriodYm(entry.name)) {
        const exists = registryDb.prepare('SELECT 1 FROM periods WHERE period_ym = ?').get(entry.name);
        if (!exists) {
          registerPeriodInRegistry(entry.name);
        }
      }
    }
  }
  const rows = registryDb.prepare('SELECT * FROM periods ORDER BY year DESC, month DESC').all() as PeriodRecord[];
  return rows;
}

// ============================================================================
// PER-PERIOD CRUD: 4M DEVIATIONS, CALLOUTS, MANPOWER ACTIONS, CRM ROLLOVER DB
// ============================================================================
export const DEVIATION_COLS = [
  'Entry_ID',
  'Key',
  'Level',
  'Mini Factory',
  'Product Number',
  'Product Name',
  '4M Category',
  'Issues',
  'Action Taken',
  'Responsible',
  'Target Date',
  'Recoverable',
  'Escalation',
  'Status',
  'Updated At',
  'Report_Date',
];

function normDevIsoDate(rawVal: any): string {
  if (rawVal === null || rawVal === undefined) return '';
  if (typeof rawVal === 'number' && Number.isFinite(rawVal) && rawVal > 20000 && rawVal < 80000) {
    const dt = new Date(Date.UTC(1899, 11, 30) + Math.round(rawVal) * 86400000);
    if (!Number.isNaN(dt.getTime())) return dt.toISOString().slice(0, 10);
  }
  const s = String(rawVal).trim();
  if (!s || ['nan', 'none', 'nat', '-', '--'].includes(s.toLowerCase())) return '';
  const mIso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (mIso) {
    return `${mIso[1]}-${mIso[2].padStart(2, '0')}-${mIso[3].padStart(2, '0')}`;
  }
  const mDmy = s.match(/^(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{2,4})/);
  if (mDmy) {
    const yr = mDmy[3].length === 2 ? `20${mDmy[3]}` : mDmy[3];
    return `${yr}-${mDmy[2].padStart(2, '0')}-${mDmy[1].padStart(2, '0')}`;
  }
  const mIsoAny = s.match(/(\d{4}-\d{2}-\d{2})/);
  return mIsoAny ? mIsoAny[1] : s;
}

export function syncDeviationsFromExcelToDb(periodYm = DEFAULT_PERIOD_YM) {
  const safeYm = normalizePeriodYm(periodYm);
  const pdb = getPeriodDb(safeYm);
  const { deviationXlsx } = getPeriodPaths(safeYm);
  const countRow = pdb.prepare('SELECT COUNT(*) as cnt FROM deviations').get() as { cnt: number };
  if (countRow.cnt === 0 && fs.existsSync(deviationXlsx)) {
    try {
      const wb = XLSX.readFile(deviationXlsx);
      const sheetName = wb.SheetNames[0];
      if (sheetName) {
        const rows = XLSX.utils.sheet_to_json<Record<string, any>>(wb.Sheets[sheetName], { defval: '' });
        const insertStmt = pdb.prepare(`
          INSERT OR REPLACE INTO deviations (
            Entry_ID, Key, Level, Mini_Factory, Product_Number, Product_Name,
            Category_4M, Issues, Action_Taken, Responsible, Target_Date,
            Recoverable, Escalation, Status, Updated_At, Report_Date
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        rows.forEach((r, idx) => {
          const entryId = String(r['Entry_ID'] || r['Key'] || `LEGACY_${idx}`).trim();
          const mf = String(r['Mini Factory'] || '').trim();
          const key = String(r['Key'] || (mf ? `MF::${mf}::ALL` : '')).trim();
          if (!key && !mf) return;
          insertStmt.run(
            entryId,
            key,
            String(r['Level'] || 'PART').trim(),
            mf,
            String(r['Product Number'] || 'ALL').trim(),
            String(r['Product Name'] || '').trim(),
            String(r['4M Category'] || 'Machine').trim(),
            String(r['Issues'] || '').trim(),
            String(r['Action Taken'] || '').trim(),
            String(r['Responsible'] || '').trim(),
            normDevIsoDate(r['Target Date']),
            String(r['Recoverable'] || 'Yes').trim(),
            String(r['Escalation'] || 'None').trim(),
            String(r['Status'] || 'Open').trim(),
            String(r['Updated At'] || new Date().toISOString().slice(0, 16).replace('T', ' ')).trim(),
            normDevIsoDate(r['Report_Date'])
          );
        });
      }
    } catch (e) {
      console.warn('[DB] Could not import Executive_4M_Deviation_Log.xlsx:', e);
    }
  }
}

export function exportDeviationsDbToExcel(periodYm = DEFAULT_PERIOD_YM) {
  try {
    const safeYm = normalizePeriodYm(periodYm);
    const { deviationXlsx } = getPeriodPaths(safeYm);
    const rows = getDeviationsFromDb(safeYm);
    const ws = XLSX.utils.json_to_sheet(rows, { header: DEVIATION_COLS });
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '4M_Deviations');
    XLSX.writeFile(wb, deviationXlsx);
  } catch (e) {
    console.warn('[DB] Could not write Executive_4M_Deviation_Log.xlsx:', e);
  }
}

export function getDeviationsFromDb(periodYm = DEFAULT_PERIOD_YM): Record<string, string>[] {
  const pdb = getPeriodDb(periodYm);
  const rows = pdb.prepare('SELECT * FROM deviations ORDER BY Updated_At DESC').all() as any[];
  return rows.map((r) => ({
    'Entry_ID': r.Entry_ID,
    'Key': r.Key,
    'Level': r.Level,
    'Mini Factory': r.Mini_Factory,
    'Product Number': r.Product_Number,
    'Product Name': r.Product_Name,
    '4M Category': r.Category_4M,
    'Issues': r.Issues,
    'Action Taken': r.Action_Taken,
    'Responsible': r.Responsible,
    'Target Date': normDevIsoDate(r.Target_Date),
    'Recoverable': r.Recoverable,
    'Escalation': r.Escalation,
    'Status': r.Status,
    'Updated At': r.Updated_At,
    'Report_Date': normDevIsoDate(r.Report_Date || r.Entry_Date || ''),
    'Shift': r.Shift || 'ALL',
    'Entry_Date': normDevIsoDate(r.Entry_Date || '') || (r.Entry_Date || ''),
    'Workflow_Status': r.Workflow_Status || 'PENDING_MF_MANAGER',
    'Created_By': r.Created_By || '',
    'Created_By_Role': r.Created_By_Role || '',
    'Supervisor_By': r.Supervisor_By || '',
    'Supervisor_Remark': r.Supervisor_Remark || '',
    'Coordinator_Decision': r.Coordinator_Decision || '',
    'Coordinator_By': r.Coordinator_By || '',
    'Coordinator_Remark': r.Coordinator_Remark || '',
    'MF_Manager_By': r.MF_Manager_By || '',
    'MF_Manager_Remark': r.MF_Manager_Remark || '',
    'Plant_Head_By': r.Plant_Head_By || '',
    'Plant_Head_Remark': r.Plant_Head_Remark || '',
    'Op_Head_By': r.Op_Head_By || '',
    'Op_Head_Remark': r.Op_Head_Remark || '',
  }));
}

function defaultWorkflowStatusForRole(role: string): string {
  switch (role) {
    case 'TEAM_LEADER':
      return 'PENDING_SUPERVISOR';
    case 'SHIFT_SUPERVISOR':
      return 'PENDING_COORDINATOR';
    case 'PRODUCTION_COORDINATOR':
      return 'PENDING_MF_MANAGER';
    case 'MF_MANAGER':
      return 'PENDING_PLANT_HEAD';
    case 'PLANT_HEAD':
      return 'PENDING_OPERATION_HEAD';
    case 'OPERATION_HEAD':
      return 'APPROVED_OPERATION_HEAD';
    default:
      return 'PENDING_MF_MANAGER';
  }
}

export function saveDeviationToDb(
  entry: Record<string, any>,
  periodYm = DEFAULT_PERIOD_YM,
  actor?: { username: string; full_name: string; role: string }
) {
  const safeYm = normalizePeriodYm(periodYm);
  const pdb = getPeriodDb(safeYm);
  const key = String(entry['Key'] || '').trim();
  if (!key) {
    return { ok: false, error: 'Missing record Key' };
  }
  const entryId = String(entry['Entry_ID'] || '').trim() || `DEV_${Date.now()}`;
  const existing = pdb.prepare('SELECT * FROM deviations WHERE Entry_ID = ?').get(entryId) as any;
  const nowStr = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const actorRole = actor?.role || existing?.Created_By_Role || '';
  const actorName = actor?.full_name || existing?.Created_By || '';

  const shiftVal = String(entry['Shift'] || existing?.Shift || 'ALL').trim().toUpperCase();
  const normalizedShift = ['A', 'B', 'C'].includes(shiftVal) ? shiftVal : 'ALL';
  const entryDateVal = normDevIsoDate(entry['Entry_Date'] || existing?.Entry_Date || '');
  const reportDateVal = normDevIsoDate(entry['Report_Date'] || existing?.Report_Date || entryDateVal || '');
  const effectiveEntryDate = entryDateVal || reportDateVal;

  const miniFactoryVal = String(entry['Mini Factory'] || existing?.Mini_Factory || '').trim();
  const productNoVal = String(entry['Product Number'] || existing?.Product_Number || '').trim();
  const cat4mVal = String(entry['4M Category'] || existing?.Category_4M || 'Machine').trim();
  const issuesVal = String(entry['Issues'] || '').trim();
  const actionTakenVal = String(entry['Action Taken'] || '').trim();

  // Team Leaders may submit a 4M entry only once unless it is returned or rejected for rework
  const tlEditableStatuses = new Set(['', 'RETURNED_TO_TL', 'REJECTED_BY_COORDINATOR']);
  if (existing && actorRole === 'TEAM_LEADER' && !tlEditableStatuses.has(String(existing.Workflow_Status || ''))) {
    return {
      ok: false,
      error: 'This 4M entry has already been submitted and cannot be submitted again unless returned or rejected.',
    };
  }

  let wfStatus = existing?.Workflow_Status || defaultWorkflowStatusForRole(actorRole);
  if (existing && actorRole === 'TEAM_LEADER' && (existing.Workflow_Status === 'RETURNED_TO_TL' || existing.Workflow_Status === 'REJECTED_BY_COORDINATOR')) {
    wfStatus = 'PENDING_SUPERVISOR';
  }
  if (actorRole === 'MF_MANAGER' && entry['mf_manager_submit']) {
    wfStatus = 'PENDING_PLANT_HEAD';
  }

  // Prevent accidental duplicate submissions when creating a new 4M entry
  if (!existing) {
    const dup = pdb.prepare(`
      SELECT * FROM deviations
      WHERE Mini_Factory = ?
        AND Shift = ?
        AND Product_Number = ?
        AND Category_4M = ?
        AND Issues = ?
        AND Action_Taken = ?
        AND Entry_Date = ?
        AND Created_By = ?
        AND Workflow_Status = ?
      ORDER BY rowid DESC
      LIMIT 1
    `).get(
      miniFactoryVal,
      normalizedShift,
      productNoVal,
      cat4mVal,
      issuesVal,
      actionTakenVal,
      effectiveEntryDate,
      actorName,
      wfStatus
    ) as any;
    if (dup) {
      return {
        ok: true,
        duplicate_prevented: true,
        record: {
          'Entry_ID': dup.Entry_ID || '',
          'Key': dup.Key || '',
          'Level': dup.Level || 'PART',
          'Mini Factory': dup.Mini_Factory || '',
          'Product Number': dup.Product_Number || '',
          'Product Name': dup.Product_Name || '',
          '4M Category': dup.Category_4M || '',
          'Issues': dup.Issues || '',
          'Action Taken': dup.Action_Taken || '',
          'Responsible': dup.Responsible || '',
          'Target Date': normDevIsoDate(dup.Target_Date),
          'Recoverable': dup.Recoverable || 'Yes',
          'Escalation': dup.Escalation || 'None',
          'Status': dup.Status || 'Open',
          'Updated At': dup.Updated_At || '',
          'Report_Date': normDevIsoDate(dup.Report_Date || dup.Entry_Date || ''),
          'Shift': dup.Shift || 'ALL',
          'Entry_Date': dup.Entry_Date || '',
          'Workflow_Status': dup.Workflow_Status || wfStatus,
          'Created_By': dup.Created_By || '',
          'Created_By_Role': dup.Created_By_Role || '',
          'Supervisor_By': dup.Supervisor_By || '',
          'Supervisor_Remark': dup.Supervisor_Remark || '',
          'Coordinator_Decision': dup.Coordinator_Decision || '',
          'Coordinator_By': dup.Coordinator_By || '',
          'Coordinator_Remark': dup.Coordinator_Remark || '',
          'MF_Manager_By': dup.MF_Manager_By || '',
          'MF_Manager_Remark': dup.MF_Manager_Remark || '',
          'Plant_Head_By': dup.Plant_Head_By || '',
          'Plant_Head_Remark': dup.Plant_Head_Remark || '',
          'Op_Head_By': dup.Op_Head_By || '',
          'Op_Head_Remark': dup.Op_Head_Remark || '',
        },
      };
    }
  }

  const rec = {
    'Entry_ID': entryId,
    'Key': key,
    'Level': String(entry['Level'] || existing?.Level || 'PART').trim(),
    'Mini Factory': String(entry['Mini Factory'] || existing?.Mini_Factory || '').trim(),
    'Product Number': String(entry['Product Number'] || existing?.Product_Number || '').trim(),
    'Product Name': String(entry['Product Name'] || existing?.Product_Name || '').trim(),
    '4M Category': String(entry['4M Category'] || existing?.Category_4M || 'Machine').trim(),
    'Issues': String(entry['Issues'] || '').trim(),
    'Action Taken': String(entry['Action Taken'] || '').trim(),
    'Responsible': String(entry['Responsible'] || '').trim(),
    'Target Date': normDevIsoDate(entry['Target Date']),
    'Recoverable': String(entry['Recoverable'] || 'Yes').trim(),
    'Escalation': String(entry['Escalation'] || 'None').trim(),
    'Status': String(entry['Status'] || 'Open').trim(),
    'Updated At': nowStr,
    'Report_Date': reportDateVal,
    'Shift': ['A', 'B', 'C'].includes(shiftVal) ? shiftVal : 'ALL',
    'Entry_Date': entryDateVal || reportDateVal,
    'Workflow_Status': wfStatus,
    'Created_By': existing?.Created_By || actorName,
    'Created_By_Role': existing?.Created_By_Role || actorRole,
    'Supervisor_By': existing?.Supervisor_By || '',
    'Supervisor_Remark': existing?.Supervisor_Remark || '',
    'Coordinator_Decision': existing?.Coordinator_Decision || '',
    'Coordinator_By': existing?.Coordinator_By || '',
    'Coordinator_Remark': existing?.Coordinator_Remark || '',
    'MF_Manager_By': actorRole === 'MF_MANAGER' ? actorName : (existing?.MF_Manager_By || ''),
    'MF_Manager_Remark': entry['MF_Manager_Remark'] !== undefined ? String(entry['MF_Manager_Remark']).trim() : (existing?.MF_Manager_Remark || ''),
    'Plant_Head_By': existing?.Plant_Head_By || '',
    'Plant_Head_Remark': existing?.Plant_Head_Remark || '',
    'Op_Head_By': existing?.Op_Head_By || '',
    'Op_Head_Remark': existing?.Op_Head_Remark || '',
  };

  pdb.prepare(`
    INSERT OR REPLACE INTO deviations (
      Entry_ID, Key, Level, Mini_Factory, Product_Number, Product_Name,
      Category_4M, Issues, Action_Taken, Responsible, Target_Date,
      Recoverable, Escalation, Status, Updated_At, Report_Date,
      Shift, Entry_Date, Workflow_Status, Created_By, Created_By_Role,
      Supervisor_By, Supervisor_Remark, Coordinator_Decision, Coordinator_By, Coordinator_Remark,
      MF_Manager_By, MF_Manager_Remark, Plant_Head_By, Plant_Head_Remark, Op_Head_By, Op_Head_Remark
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    rec['Entry_ID'],
    rec['Key'],
    rec['Level'],
    rec['Mini Factory'],
    rec['Product Number'],
    rec['Product Name'],
    rec['4M Category'],
    rec['Issues'],
    rec['Action Taken'],
    rec['Responsible'],
    rec['Target Date'],
    rec['Recoverable'],
    rec['Escalation'],
    rec['Status'],
    rec['Updated At'],
    rec['Report_Date'],
    rec['Shift'],
    rec['Entry_Date'],
    rec['Workflow_Status'],
    rec['Created_By'],
    rec['Created_By_Role'],
    rec['Supervisor_By'],
    rec['Supervisor_Remark'],
    rec['Coordinator_Decision'],
    rec['Coordinator_By'],
    rec['Coordinator_Remark'],
    rec['MF_Manager_By'],
    rec['MF_Manager_Remark'],
    rec['Plant_Head_By'],
    rec['Plant_Head_Remark'],
    rec['Op_Head_By'],
    rec['Op_Head_Remark']
  );

  if (actor) {
    recordWorkflowAudit(pdb, {
      item_type: 'DEVIATION_4M',
      item_key: rec['Entry_ID'],
      entry_date: rec['Entry_Date'],
      mf: rec['Mini Factory'],
      shift: rec['Shift'],
      part: rec['Product Number'],
      from_status: existing?.Workflow_Status || 'NEW',
      to_status: rec['Workflow_Status'],
      action: existing ? 'UPDATED_4M' : 'CREATED_4M',
      actor_username: actor.username,
      actor_name: actor.full_name,
      actor_role: actor.role,
      remark: `${rec['4M Category']}: ${rec['Issues'].slice(0, 140)}`,
    });
  }

  exportDeviationsDbToExcel(safeYm);
  return { ok: true, record: rec };
}

export function deleteDeviationFromDb(entryId: string, periodYm = DEFAULT_PERIOD_YM) {
  const safeYm = normalizePeriodYm(periodYm);
  const pdb = getPeriodDb(safeYm);
  pdb.prepare('DELETE FROM deviations WHERE Entry_ID = ?').run(String(entryId || '').trim());
  exportDeviationsDbToExcel(safeYm);
  return { ok: true };
}

export interface TodayEscalationRecord {
  Esc_ID: string;
  Plan_Date: string;
  Level: string;
  'Mini Factory': string;
  'Product Number': string;
  'Product Name': string;
  'Risk Category': string;
  Priority: string;
  'Issue / Bottleneck': string;
  'Management Intervention': string;
  'Escalated To': string;
  'Action Owner': string;
  'Target Time': string;
  Status: string;
  'Updated At': string;
}

export function getTodayEscalationsFromDb(periodYm = DEFAULT_PERIOD_YM): TodayEscalationRecord[] {
  const pdb = getPeriodDb(periodYm);
  const rows = pdb.prepare('SELECT * FROM today_escalations ORDER BY updated_at DESC').all() as any[];
  return rows.map((r) => ({
    Esc_ID: r.esc_id,
    Plan_Date: r.plan_date,
    Level: r.level,
    'Mini Factory': r.mini_factory,
    'Product Number': r.product_number,
    'Product Name': r.product_name,
    'Risk Category': r.risk_category,
    Priority: r.priority,
    'Issue / Bottleneck': r.issue_bottleneck,
    'Management Intervention': r.management_intervention,
    'Escalated To': r.escalated_to,
    'Action Owner': r.action_owner,
    'Target Time': r.target_time,
    Status: r.status,
    'Updated At': r.updated_at,
  }));
}

export function saveTodayEscalationToDb(
  entry: Record<string, any>,
  periodYm = DEFAULT_PERIOD_YM,
  actor?: { username: string; full_name: string; role: string }
): { ok: boolean; error?: string; record?: TodayEscalationRecord } {
  const safeYm = normalizePeriodYm(periodYm);
  const pdb = getPeriodDb(safeYm);
  const planDate = String(entry['Plan_Date'] || '').trim();
  const miniFactory = String(entry['Mini Factory'] || '').trim();
  const issueText = String(entry['Issue / Bottleneck'] || '').trim();
  if (!planDate || !miniFactory) {
    return { ok: false, error: 'Plan Date and Mini Factory are required.' };
  }
  if (!issueText) {
    return { ok: false, error: 'Issue / Bottleneck description is required.' };
  }
  const nowStr = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const escId = String(entry['Esc_ID'] || '').trim() || `TP_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
  const existing = pdb.prepare('SELECT * FROM today_escalations WHERE esc_id = ?').get(escId) as any;

  const allowedPriorities = ['Critical', 'High', 'Medium'];
  const allowedStatuses = ['Escalated', 'In Progress', 'Mitigated', 'Closed'];
  const allowedRisks = ['Material', 'Machine', 'Man', 'Method', 'Quality', 'Tooling', 'Logistics', 'Other'];
  const rawPriority = String(entry['Priority'] || 'High').trim();
  const rawStatus = String(entry['Status'] || 'Escalated').trim();
  const rawRisk = String(entry['Risk Category'] || 'Material').trim();

  const rec: TodayEscalationRecord = {
    Esc_ID: escId,
    Plan_Date: planDate,
    Level: String(entry['Level'] || 'PART').trim().toUpperCase() === 'MF' ? 'MF' : 'PART',
    'Mini Factory': miniFactory,
    'Product Number': String(entry['Product Number'] || 'ALL').trim() || 'ALL',
    'Product Name': String(entry['Product Name'] || '').trim(),
    'Risk Category': allowedRisks.includes(rawRisk) ? rawRisk : 'Other',
    Priority: allowedPriorities.includes(rawPriority) ? rawPriority : 'High',
    'Issue / Bottleneck': issueText,
    'Management Intervention': String(entry['Management Intervention'] || '').trim(),
    'Escalated To': String(entry['Escalated To'] || '').trim(),
    'Action Owner': String(entry['Action Owner'] || '').trim(),
    'Target Time': String(entry['Target Time'] || '').trim(),
    Status: allowedStatuses.includes(rawStatus) ? rawStatus : 'Escalated',
    'Updated At': nowStr,
  };

  pdb.prepare(`
    INSERT OR REPLACE INTO today_escalations (
      esc_id, plan_date, level, mini_factory, product_number, product_name,
      risk_category, priority, issue_bottleneck, management_intervention,
      escalated_to, action_owner, target_time, status, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    rec.Esc_ID,
    rec.Plan_Date,
    rec.Level,
    rec['Mini Factory'],
    rec['Product Number'],
    rec['Product Name'],
    rec['Risk Category'],
    rec.Priority,
    rec['Issue / Bottleneck'],
    rec['Management Intervention'],
    rec['Escalated To'],
    rec['Action Owner'],
    rec['Target Time'],
    rec.Status,
    rec['Updated At']
  );

  if (actor) {
    recordWorkflowAudit(pdb, {
      item_type: 'TODAY_ESCALATION',
      item_key: rec.Esc_ID,
      entry_date: rec.Plan_Date,
      mf: rec['Mini Factory'],
      shift: 'ALL',
      part: rec['Product Number'],
      from_status: existing?.status || 'NEW',
      to_status: rec.Status,
      action: existing ? 'UPDATED_TODAY_ESC' : 'CREATED_TODAY_ESC',
      actor_username: actor.username,
      actor_name: actor.full_name,
      actor_role: actor.role,
      remark: `${rec.Priority} [${rec['Risk Category']}]: ${rec['Issue / Bottleneck'].slice(0, 140)}`,
    });
  }

  return { ok: true, record: rec };
}

export function deleteTodayEscalationFromDb(escId: string, periodYm = DEFAULT_PERIOD_YM) {
  const safeYm = normalizePeriodYm(periodYm);
  const pdb = getPeriodDb(safeYm);
  pdb.prepare('DELETE FROM today_escalations WHERE esc_id = ?').run(String(escId || '').trim());
  return { ok: true };
}

export function getCalloutsFromDb(periodYm = DEFAULT_PERIOD_YM) {
  const pdb = getPeriodDb(periodYm);
  return pdb.prepare('SELECT * FROM callouts ORDER BY created_at DESC').all() as Array<{
    id: string;
    section: string;
    mf: string;
    line: string;
    date: string;
    text: string;
    created_at: string;
  }>;
}

export function saveCalloutToDb(
  payload: {
    id?: string;
    section: string;
    mf: string;
    line: string;
    date: string;
    text: string;
  },
  periodYm = DEFAULT_PERIOD_YM
) {
  const pdb = getPeriodDb(periodYm);
  const id = String(payload.id || `CO_${Date.now()}`).trim();
  const nowStr = new Date().toISOString();
  pdb.prepare(`
    INSERT OR REPLACE INTO callouts (id, section, mf, line, date, text, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    String(payload.section || 'chart-deu-plant').trim(),
    String(payload.mf || 'ALL').trim(),
    String(payload.line || 'ALL').trim(),
    String(payload.date || '').trim(),
    String(payload.text || '').trim(),
    nowStr
  );
  return { ok: true, id };
}

export function deleteCalloutFromDb(id: string, periodYm = DEFAULT_PERIOD_YM) {
  const pdb = getPeriodDb(periodYm);
  pdb.prepare('DELETE FROM callouts WHERE id = ?').run(String(id || '').trim());
  return { ok: true };
}

export function getManpowerActionsMap(periodYm = DEFAULT_PERIOD_YM): Record<string, { hr_status: string; supervisor_action: string }> {
  const pdb = getPeriodDb(periodYm);
  const rows = pdb.prepare('SELECT * FROM manpower_actions').all() as any[];
  const map: Record<string, { hr_status: string; supervisor_action: string }> = {};
  rows.forEach((r) => {
    map[r.emp_uid] = {
      hr_status: r.hr_status || '',
      supervisor_action: r.supervisor_action || '',
    };
  });
  return map;
}

export function saveManpowerActionToDb(
  payload: {
    emp_uid?: string;
    emp_key?: string;
    unit?: string;
    emp_no?: string;
    hr_status?: string;
    supervisor_action?: string;
  },
  periodYm = DEFAULT_PERIOD_YM
) {
  const pdb = getPeriodDb(periodYm);
  const uid = String(payload.emp_uid || payload.emp_key || '').trim();
  if (!uid) return { ok: false };
  const existing = pdb.prepare('SELECT * FROM manpower_actions WHERE emp_uid = ?').get(uid) as any;
  const hrStatus = payload.hr_status !== undefined ? String(payload.hr_status) : (existing?.hr_status || '');
  const supAction = payload.supervisor_action !== undefined ? String(payload.supervisor_action) : (existing?.supervisor_action || '');
  const unit = String(payload.unit || existing?.unit || uid.split('::')[0] || 'MF1');
  const empNo = String(payload.emp_no || existing?.emp_no || uid.split('::')[1] || '');
  pdb.prepare(`
    INSERT OR REPLACE INTO manpower_actions (emp_uid, unit, emp_no, hr_status, supervisor_action, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(uid, unit, empNo, hrStatus, supAction, new Date().toISOString());
  return { ok: true };
}

// ============================================================================
// PRODUCTION PLANNER (SHIFT-LEVEL DAILY PLAN) & TEAM LEADER SHIFT ACTUALS CRUD
// ============================================================================
export interface DailyPlanEntryRow {
  plan_key: string;
  date: string;
  mf: string;
  line: string;
  part: string;
  name: string;
  shift_a: number;
  shift_b: number;
  shift_c: number;
  total_qty: number;
  source: string;
  updated_at: string;
}

export interface ShiftActualEntryRow {
  entry_key: string;
  date: string;
  mf: string;
  line: string;
  part: string;
  name: string;
  shift: 'A' | 'B' | 'C';
  plan_qty: number;
  actual_qty: number;
  scrap_qty: number;
  downtime_mins: number;
  team_leader: string;
  remarks: string;
  updated_at: string;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ALLOWED_SHIFTS = new Set(['A', 'B', 'C']);

function cleanNonNegNum(val: unknown): number {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? Number(n.toFixed(2)) : 0;
}

export function getPlantTodayIso(): string {
  try {
    const tz = process.env.PLANT_TIMEZONE || 'Asia/Kolkata';
    const formatted = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    if (/^\d{4}-\d{2}-\d{2}$/.test(formatted)) return formatted;
  } catch { /* fallback below */ }
  return new Date().toISOString().slice(0, 10);
}

export function getDailyPlanEntriesFromDb(periodYm = DEFAULT_PERIOD_YM): DailyPlanEntryRow[] {
  const pdb = getPeriodDb(periodYm);
  return pdb
    .prepare('SELECT * FROM daily_plan_entries ORDER BY date ASC, mf ASC, part ASC')
    .all() as DailyPlanEntryRow[];
}

export function saveDailyPlanEntriesToDb(
  rows: Array<{
    date: string;
    mf: string;
    line?: string;
    part: string;
    name?: string;
    shift_a?: number;
    shift_b?: number;
    shift_c?: number;
    total_qty?: number;
  }>,
  periodYm = DEFAULT_PERIOD_YM,
  source: 'MANUAL' | 'EXCEL' = 'MANUAL'
) {
  const safeYm = normalizePeriodYm(periodYm);
  const pdb = getPeriodDb(safeYm);
  const now = new Date().toISOString();

  const stmt = pdb.prepare(`
    INSERT OR REPLACE INTO daily_plan_entries (
      plan_key, date, mf, line, part, name, shift_a, shift_b, shift_c, total_qty, source, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  let savedCount = 0;
  const tx = pdb.transaction((items: typeof rows) => {
    for (const r of items) {
      const date = String(r.date || '').trim();
      const mf = String(r.mf || '').trim();
      const part = String(r.part || '').trim();
      if (!ISO_DATE_RE.test(date) || !mf || !part) continue;
      const sA = cleanNonNegNum(r.shift_a);
      const sB = cleanNonNegNum(r.shift_b);
      const sC = cleanNonNegNum(r.shift_c);
      const sumShift = Number((sA + sB + sC).toFixed(2));
      const explicitTot = cleanNonNegNum(r.total_qty);
      const tot = sumShift > 0 ? sumShift : explicitTot;
      const planKey = `${date}::${mf}::${part}`;
      stmt.run(
        planKey,
        date,
        mf,
        String(r.line || mf).trim(),
        part,
        String(r.name || part).trim(),
        sA,
        sB,
        sC,
        tot,
        source,
        now
      );
      savedCount++;
    }
  });

  tx(Array.isArray(rows) ? rows : []);
  updatePeriodStatsInRegistry(safeYm);
  return { ok: true, saved_count: savedCount, updated_at: now };
}

export function deleteDailyPlanEntryFromDb(date: string, mf: string, part: string, periodYm = DEFAULT_PERIOD_YM) {
  const safeYm = normalizePeriodYm(periodYm);
  const pdb = getPeriodDb(safeYm);
  const planKey = `${String(date || '').trim()}::${String(mf || '').trim()}::${String(part || '').trim()}`;
  pdb.prepare('DELETE FROM daily_plan_entries WHERE plan_key = ?').run(planKey);
  return { ok: true };
}

export function clearDailyPlanEntriesInDb(periodYm = DEFAULT_PERIOD_YM) {
  const safeYm = normalizePeriodYm(periodYm);
  const pdb = getPeriodDb(safeYm);
  pdb.prepare('DELETE FROM daily_plan_entries').run();
}

export function exportMergedPlanRowsToWorkbook(
  allRows: Array<{
    date: string;
    mf: string;
    line: string;
    part: string;
    name: string;
    shift_a: number;
    shift_b: number;
    shift_c: number;
    plan_qty: number;
  }>,
  periodYm = DEFAULT_PERIOD_YM
) {
  try {
    const safeYm = normalizePeriodYm(periodYm);
    const { periodDir } = getPeriodPaths(safeYm);
    const prodPlanPath = path.resolve(periodDir, 'Production Plan.xlsx');
    if (!prodPlanPath.startsWith(periodDir + path.sep)) return;

    const byMf: Record<string, any[]> = {};
    for (const r of allRows) {
      const mf = String(r.mf || 'MF1').trim();
      if (!byMf[mf]) byMf[mf] = [];
      byMf[mf].push({
        'Date': r.date,
        'Mini Factory': mf,
        'Line': r.line || mf,
        'Product Number': r.part,
        'Product Name': r.name || r.part,
        'A': cleanNonNegNum(r.shift_a),
        'B': cleanNonNegNum(r.shift_b),
        'C': cleanNonNegNum(r.shift_c),
        'Total': cleanNonNegNum(r.plan_qty),
      });
    }

    const wb = XLSX.utils.book_new();
    const sheetOrder = ['MF1', 'MF2', 'MF3', 'Machining'];
    const allMfs = Array.from(new Set([...sheetOrder.filter((m) => byMf[m]?.length), ...Object.keys(byMf)]));
    for (const mfName of allMfs) {
      const rowsForSheet = (byMf[mfName] || []).sort((a, b) =>
        String(a['Date']).localeCompare(String(b['Date'])) || String(a['Product Number']).localeCompare(String(b['Product Number']))
      );
      if (rowsForSheet.length > 0) {
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rowsForSheet), mfName.slice(0, 31));
      }
    }
    if (wb.SheetNames.length > 0) {
      XLSX.writeFile(wb, prodPlanPath);
    }
  } catch (e) {
    console.warn('[DB] Could not sync Production Plan.xlsx:', e);
  }
}

export function getShiftActualsFromDb(periodYm = DEFAULT_PERIOD_YM): ShiftActualEntryRow[] {
  const pdb = getPeriodDb(periodYm);
  return pdb
    .prepare('SELECT * FROM shift_actual_entries ORDER BY date DESC, mf ASC, shift ASC, part ASC')
    .all() as ShiftActualEntryRow[];
}

function recordWorkflowAudit(
  pdb: Database.Database,
  ev: {
    item_type: 'SHIFT_ACTUAL' | 'DEVIATION_4M' | 'TODAY_ESCALATION';
    item_key: string;
    entry_date: string;
    mf: string;
    shift: string;
    part: string;
    from_status: string;
    to_status: string;
    action: string;
    actor_username: string;
    actor_name: string;
    actor_role: string;
    remark: string;
  }
) {
  const id = `AUD_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  pdb.prepare(`
    INSERT INTO workflow_audit_log (
      id, item_type, item_key, entry_date, mf, shift, part,
      from_status, to_status, action, actor_username, actor_name, actor_role, remark, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    ev.item_type,
    ev.item_key,
    ev.entry_date,
    ev.mf,
    ev.shift,
    ev.part,
    ev.from_status,
    ev.to_status,
    ev.action,
    ev.actor_username,
    ev.actor_name,
    ev.actor_role,
    String(ev.remark || '').slice(0, 500),
    new Date().toISOString()
  );
}

export function getWorkflowAuditLogFromDb(periodYm = DEFAULT_PERIOD_YM, limit = 250) {
  const pdb = getPeriodDb(periodYm);
  return pdb
    .prepare('SELECT * FROM workflow_audit_log ORDER BY created_at DESC LIMIT ?')
    .all(Math.max(1, Math.min(1000, Number(limit) || 250))) as any[];
}

export function saveShiftActualsToDb(
  entries: Array<{
    date: string;
    mf: string;
    line?: string;
    part: string;
    name?: string;
    shift: string;
    plan_qty?: number;
    actual_qty?: number;
    scrap_qty?: number;
    downtime_mins?: number;
    team_leader?: string;
    remarks?: string;
  }>,
  periodYm = DEFAULT_PERIOD_YM,
  actor?: { username: string; full_name: string; role: string }
) {
  const safeYm = normalizePeriodYm(periodYm);
  const pdb = getPeriodDb(safeYm);
  const now = new Date().toISOString();

  const existingStmt = pdb.prepare('SELECT * FROM shift_actual_entries WHERE entry_key = ?');
  const upsertStmt = pdb.prepare(`
    INSERT INTO shift_actual_entries (
      entry_key, date, mf, line, part, name, shift, plan_qty, actual_qty, scrap_qty, downtime_mins,
      team_leader, remarks, updated_at, workflow_status, submitted_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(entry_key) DO UPDATE SET
      line = excluded.line,
      name = excluded.name,
      plan_qty = excluded.plan_qty,
      actual_qty = excluded.actual_qty,
      scrap_qty = excluded.scrap_qty,
      downtime_mins = excluded.downtime_mins,
      team_leader = excluded.team_leader,
      remarks = excluded.remarks,
      updated_at = excluded.updated_at,
      workflow_status = excluded.workflow_status,
      submitted_by = excluded.submitted_by
  `);

  const serverToday = getPlantTodayIso();
  let savedCount = 0;
  let skippedLocked = 0;
  let skippedPastDay = 0;
  const tx = pdb.transaction((items: typeof entries) => {
    for (const e of items) {
      const date = String(e.date || '').trim();
      const mf = String(e.mf || '').trim();
      const part = String(e.part || '').trim();
      const shift = String(e.shift || '').trim().toUpperCase();
      if (!ISO_DATE_RE.test(date) || !mf || !part || !ALLOWED_SHIFTS.has(shift)) continue;

      // Team Leaders can only add or edit entries for today (past & future days are locked)
      if (actor?.role === 'TEAM_LEADER' && date !== serverToday) {
        skippedPastDay++;
        continue;
      }

      const entryKey = `${date}::${mf}::${part}::${shift}`;
      const prev = existingStmt.get(entryKey) as any;

      // Team Leaders cannot overwrite an entry that has already been verified/accepted downstream
      const tlEditableStatuses = new Set(['', 'PENDING_SUPERVISOR', 'RETURNED_TO_TL', 'REJECTED_BY_COORDINATOR']);
      if (actor?.role === 'TEAM_LEADER' && prev && !tlEditableStatuses.has(String(prev.workflow_status || ''))) {
        skippedLocked++;
        continue;
      }

      let nextStatus = prev?.workflow_status || 'PENDING_SUPERVISOR';
      if (!prev || actor?.role === 'TEAM_LEADER') {
        nextStatus = 'PENDING_SUPERVISOR';
      }

      const tlName = String(e.team_leader || actor?.full_name || prev?.team_leader || '').trim().slice(0, 80);
      const submitter = actor?.username || prev?.submitted_by || tlName;

      upsertStmt.run(
        entryKey,
        date,
        mf,
        String(e.line || mf).trim(),
        part,
        String(e.name || part).trim(),
        shift,
        cleanNonNegNum(e.plan_qty),
        cleanNonNegNum(e.actual_qty),
        cleanNonNegNum(e.scrap_qty),
        cleanNonNegNum(e.downtime_mins),
        tlName,
        String(e.remarks || '').trim().slice(0, 500),
        now,
        nextStatus,
        submitter
      );

      if (actor) {
        recordWorkflowAudit(pdb, {
          item_type: 'SHIFT_ACTUAL',
          item_key: entryKey,
          entry_date: date,
          mf,
          shift,
          part,
          from_status: prev?.workflow_status || 'NEW',
          to_status: nextStatus,
          action: prev ? 'UPDATED_SHIFT_ENTRY' : 'SUBMITTED_SHIFT_ENTRY',
          actor_username: actor.username,
          actor_name: actor.full_name,
          actor_role: actor.role,
          remark: `Actual=${cleanNonNegNum(e.actual_qty)} / Plan=${cleanNonNegNum(e.plan_qty)}`,
        });
      }

      savedCount++;
    }
  });

  tx(Array.isArray(entries) ? entries : []);
  updatePeriodStatsInRegistry(safeYm);
  return {
    ok: true,
    saved_count: savedCount,
    skipped_locked: skippedLocked,
    skipped_past_day: skippedPastDay,
    server_today: serverToday,
    updated_at: now,
  };
}

export function applyWorkflowTransition(
  params: {
    item_type: 'SHIFT_ACTUAL' | 'DEVIATION_4M';
    item_key: string;
    action: string;
    remark?: string;
    // Optional MF Manager 4M updates
    mf_4m_update?: {
      category_4m?: string;
      issues?: string;
      action_taken?: string;
      responsible?: string;
      target_date?: string;
      recoverable?: string;
      escalation?: string;
      status?: string;
    };
  },
  actor: { username: string; full_name: string; role: string; assigned_mf: string; assigned_shift: string },
  periodYm = DEFAULT_PERIOD_YM
): { ok: boolean; error?: string; from_status?: string; to_status?: string } {
  const safeYm = normalizePeriodYm(periodYm);
  const pdb = getPeriodDb(safeYm);
  const now = new Date().toISOString();
  const remark = String(params.remark || '').trim().slice(0, 500);
  const action = String(params.action || '').trim().toUpperCase();
  const itemKey = String(params.item_key || '').trim();

  if (!itemKey) return { ok: false, error: 'Missing item key.' };

  const normalizeMf = (v: string) => {
    const up = String(v || '').trim().toUpperCase();
    if (up === 'M1' || up === 'MF1') return 'MF1';
    if (up === 'M2' || up === 'MF2') return 'MF2';
    if (up === 'M3' || up === 'MF3') return 'MF3';
    if (up.includes('MACHINING') || up === 'M/C') return 'Machining';
    return v;
  };
  const checkMfScope = (targetMf: string) => {
    if (actor.assigned_mf === 'ALL') return true;
    return normalizeMf(actor.assigned_mf) === normalizeMf(targetMf);
  };
  const checkShiftScope = (targetShift: string) => {
    if (actor.assigned_shift === 'ALL') return true;
    return actor.assigned_shift.toUpperCase() === String(targetShift || '').toUpperCase();
  };

  if (params.item_type === 'SHIFT_ACTUAL') {
    const row = pdb.prepare('SELECT * FROM shift_actual_entries WHERE entry_key = ?').get(itemKey) as any;
    if (!row) return { ok: false, error: 'Shift entry not found.' };

    const fromStatus = String(row.workflow_status || 'PENDING_SUPERVISOR');
    let toStatus = '';
    let updateSql = '';
    let updateVals: any[] = [];

    if (actor.role === 'SHIFT_SUPERVISOR') {
      if (!checkShiftScope(row.shift)) {
        return { ok: false, error: `You can only verify Shift ${actor.assigned_shift} entries.` };
      }
      if (action === 'VERIFY') {
        toStatus = 'PENDING_COORDINATOR';
      } else if (action === 'RETURN') {
        toStatus = 'RETURNED_TO_TL';
      } else {
        return { ok: false, error: 'Shift Supervisor can only VERIFY or RETURN shift entries.' };
      }
      updateSql = 'UPDATE shift_actual_entries SET workflow_status = ?, supervisor_by = ?, supervisor_at = ?, supervisor_remark = ?, updated_at = ? WHERE entry_key = ?';
      updateVals = [toStatus, actor.full_name, now, remark, now, itemKey];
    } else if (actor.role === 'PRODUCTION_COORDINATOR') {
      if (!checkMfScope(row.mf)) {
        return { ok: false, error: `You can only accept/reject entries for ${actor.assigned_mf}.` };
      }
      if (action === 'ACCEPT') {
        toStatus = 'PENDING_MF_MANAGER';
      } else if (action === 'REJECT') {
        toStatus = 'REJECTED_BY_COORDINATOR';
      } else {
        return { ok: false, error: 'Production Coordinator can only ACCEPT or REJECT entries.' };
      }
      updateSql = 'UPDATE shift_actual_entries SET workflow_status = ?, coordinator_by = ?, coordinator_at = ?, coordinator_decision = ?, coordinator_remark = ?, updated_at = ? WHERE entry_key = ?';
      updateVals = [toStatus, actor.full_name, now, action, remark, now, itemKey];
    } else if (actor.role === 'MF_MANAGER') {
      if (!checkMfScope(row.mf)) {
        return { ok: false, error: `You can only manage entries for ${actor.assigned_mf}.` };
      }
      if (action === 'APPROVE_ESCALATE') {
        toStatus = 'PENDING_PLANT_HEAD';
      } else if (action === 'RETURN') {
        toStatus = 'PENDING_COORDINATOR';
      } else {
        return { ok: false, error: 'Mini Factory Manager can APPROVE_ESCALATE or RETURN entries.' };
      }
      updateSql = 'UPDATE shift_actual_entries SET workflow_status = ?, mf_manager_by = ?, mf_manager_at = ?, mf_manager_remark = ?, updated_at = ? WHERE entry_key = ?';
      updateVals = [toStatus, actor.full_name, now, remark, now, itemKey];
    } else if (actor.role === 'PLANT_HEAD' || actor.role === 'DATA_ADMIN') {
      if (action === 'APPROVE_TO_OP_HEAD') {
        toStatus = 'PENDING_OPERATION_HEAD';
      } else if (action === 'FINAL_APPROVE') {
        toStatus = 'APPROVED_OPERATION_HEAD';
      } else if (action === 'RETURN') {
        toStatus = 'PENDING_MF_MANAGER';
      } else {
        return { ok: false, error: 'Role can APPROVE_TO_OP_HEAD, FINAL_APPROVE, or RETURN.' };
      }
      updateSql = 'UPDATE shift_actual_entries SET workflow_status = ?, plant_head_by = ?, plant_head_at = ?, plant_head_remark = ?, updated_at = ? WHERE entry_key = ?';
      updateVals = [toStatus, actor.full_name, now, remark, now, itemKey];
    } else {
      return { ok: false, error: 'Your role cannot approve workflow items.' };
    }

    pdb.prepare(updateSql).run(...updateVals);
    recordWorkflowAudit(pdb, {
      item_type: 'SHIFT_ACTUAL',
      item_key: itemKey,
      entry_date: row.date,
      mf: row.mf,
      shift: row.shift,
      part: row.part,
      from_status: fromStatus,
      to_status: toStatus,
      action,
      actor_username: actor.username,
      actor_name: actor.full_name,
      actor_role: actor.role,
      remark,
    });
    return { ok: true, from_status: fromStatus, to_status: toStatus };
  }

  // item_type === 'DEVIATION_4M'
  const dev = pdb.prepare('SELECT * FROM deviations WHERE Entry_ID = ?').get(itemKey) as any;
  if (!dev) return { ok: false, error: '4M Deviation record not found.' };

  const fromStatus = String(dev.Workflow_Status || 'PENDING_MF_MANAGER');
  let toStatus = '';
  const nowShort = now.slice(0, 16).replace('T', ' ');

  if (actor.role === 'SHIFT_SUPERVISOR') {
    if (dev.Shift && dev.Shift !== 'ALL' && !checkShiftScope(dev.Shift)) {
      return { ok: false, error: `You can only verify Shift ${actor.assigned_shift} 4M issues.` };
    }
    if (action === 'VERIFY') toStatus = 'PENDING_COORDINATOR';
    else if (action === 'RETURN') toStatus = 'RETURNED_TO_TL';
    else return { ok: false, error: 'Shift Supervisor can only VERIFY or RETURN.' };
    pdb.prepare(
      'UPDATE deviations SET Workflow_Status = ?, Supervisor_By = ?, Supervisor_Remark = ?, Updated_At = ? WHERE Entry_ID = ?'
    ).run(toStatus, actor.full_name, remark, nowShort, itemKey);
  } else if (actor.role === 'PRODUCTION_COORDINATOR') {
    if (!checkMfScope(dev.Mini_Factory)) {
      return { ok: false, error: `You can only accept/reject deviations for ${actor.assigned_mf}.` };
    }
    if (action === 'ACCEPT') toStatus = 'PENDING_MF_MANAGER';
    else if (action === 'REJECT') toStatus = 'REJECTED_BY_COORDINATOR';
    else return { ok: false, error: 'Production Coordinator can only ACCEPT or REJECT deviations.' };
    pdb.prepare(
      'UPDATE deviations SET Workflow_Status = ?, Coordinator_Decision = ?, Coordinator_By = ?, Coordinator_Remark = ?, Updated_At = ? WHERE Entry_ID = ?'
    ).run(toStatus, action, actor.full_name, remark, nowShort, itemKey);
  } else if (actor.role === 'MF_MANAGER') {
    if (!checkMfScope(dev.Mini_Factory)) {
      return { ok: false, error: `You can only manage 4M deviations for ${actor.assigned_mf}.` };
    }
    if (action === 'APPROVE_ESCALATE') toStatus = 'PENDING_PLANT_HEAD';
    else if (action === 'RETURN') toStatus = 'PENDING_COORDINATOR';
    else return { ok: false, error: 'Mini Factory Manager can APPROVE_ESCALATE or RETURN.' };

    const u = params.mf_4m_update || {};
    pdb.prepare(`
      UPDATE deviations SET
        Workflow_Status = ?,
        Category_4M = ?,
        Issues = ?,
        Action_Taken = ?,
        Responsible = ?,
        Target_Date = ?,
        Recoverable = ?,
        Escalation = ?,
        Status = ?,
        MF_Manager_By = ?,
        MF_Manager_Remark = ?,
        Updated_At = ?
      WHERE Entry_ID = ?
    `).run(
      toStatus,
      String(u.category_4m || dev.Category_4M || 'Machine').trim(),
      String(u.issues !== undefined ? u.issues : dev.Issues).trim(),
      String(u.action_taken !== undefined ? u.action_taken : dev.Action_Taken).trim(),
      String(u.responsible !== undefined ? u.responsible : dev.Responsible).trim(),
      String(u.target_date !== undefined ? u.target_date : dev.Target_Date).trim(),
      String(u.recoverable || dev.Recoverable || 'Yes').trim(),
      String(u.escalation || dev.Escalation || 'None').trim(),
      String(u.status || dev.Status || 'Open').trim(),
      actor.full_name,
      remark,
      nowShort,
      itemKey
    );
  } else if (actor.role === 'PLANT_HEAD' || actor.role === 'DATA_ADMIN') {
    if (action === 'APPROVE_TO_OP_HEAD') toStatus = 'PENDING_OPERATION_HEAD';
    else if (action === 'FINAL_APPROVE') toStatus = 'APPROVED_OPERATION_HEAD';
    else if (action === 'RETURN') toStatus = 'PENDING_MF_MANAGER';
    else return { ok: false, error: 'Role can APPROVE_TO_OP_HEAD, FINAL_APPROVE, or RETURN.' };
    pdb.prepare(
      'UPDATE deviations SET Workflow_Status = ?, Plant_Head_By = ?, Plant_Head_Remark = ?, Updated_At = ? WHERE Entry_ID = ?'
    ).run(toStatus, actor.full_name, remark, nowShort, itemKey);
  } else {
    return { ok: false, error: 'Your role cannot perform workflow actions on 4M deviations.' };
  }

  recordWorkflowAudit(pdb, {
    item_type: 'DEVIATION_4M',
    item_key: itemKey,
    entry_date: dev.Entry_Date || '',
    mf: dev.Mini_Factory || '',
    shift: dev.Shift || 'ALL',
    part: dev.Product_Number || '',
    from_status: fromStatus,
    to_status: toStatus,
    action,
    actor_username: actor.username,
    actor_name: actor.full_name,
    actor_role: actor.role,
    remark,
  });

  exportDeviationsDbToExcel(safeYm);
  return { ok: true, from_status: fromStatus, to_status: toStatus };
}

export function applyBulkWorkflowTransitions(
  items: Array<{ item_type: 'SHIFT_ACTUAL' | 'DEVIATION_4M'; item_key: string }>,
  action: string,
  remark: string,
  actor: { username: string; full_name: string; role: string; assigned_mf: string; assigned_shift: string },
  periodYm = DEFAULT_PERIOD_YM
): { ok: boolean; succeeded: number; failed: number; errors: string[] } {
  let succeeded = 0;
  let failed = 0;
  const errors: string[] = [];
  for (const item of items) {
    const res = applyWorkflowTransition(
      {
        item_type: item.item_type,
        item_key: item.item_key,
        action,
        remark,
      },
      actor,
      periodYm
    );
    if (res.ok) {
      succeeded++;
    } else {
      failed++;
      if (res.error) errors.push(`${item.item_key}: ${res.error}`);
    }
  }
  return { ok: succeeded > 0, succeeded, failed, errors };
}

export function saveCrmRolloverToDb(
  periodYm: string,
  refDate: string,
  activeWeek: number,
  meta: Record<string, any>,
  summaryRows: Record<string, any>[],
  dailyPlanRows: Record<string, any>[]
) {
  const safeYm = normalizePeriodYm(periodYm);
  const pdb = getPeriodDb(safeYm);
  const now = new Date().toISOString();
  pdb.prepare(`
    INSERT OR REPLACE INTO crm_rollover_outputs (
      id, period_ym, ref_date, active_week, row_count, meta_json, summary_rows_json, daily_plan_rows_json, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'latest',
    safeYm,
    refDate,
    activeWeek,
    summaryRows.length,
    JSON.stringify(meta),
    JSON.stringify(summaryRows),
    JSON.stringify(dailyPlanRows),
    now
  );
  updatePeriodStatsInRegistry(safeYm);
  return { ok: true, row_count: summaryRows.length, updated_at: now };
}

export function getCrmRolloverFromDb(periodYm = DEFAULT_PERIOD_YM) {
  const safeYm = normalizePeriodYm(periodYm);
  const pdb = getPeriodDb(safeYm);
  const row = pdb.prepare('SELECT * FROM crm_rollover_outputs WHERE id = ?').get('latest') as any;
  if (!row) return null;
  try {
    return {
      period_ym: row.period_ym,
      ref_date: row.ref_date,
      active_week: row.active_week,
      row_count: row.row_count,
      meta: JSON.parse(row.meta_json || '{}'),
      rows: JSON.parse(row.summary_rows_json || '[]'),
      daily_rows: JSON.parse(row.daily_plan_rows_json || '[]'),
      updated_at: row.updated_at,
    };
  } catch {
    return null;
  }
}

export function saveDashboardSnapshotToDb(periodYm: string, defaultRefDate: string, productsCount: number, deviationsCount: number, payload: any) {
  const safeYm = normalizePeriodYm(periodYm);
  const pdb = getPeriodDb(safeYm);
  const now = new Date().toISOString();
  try {
    pdb.prepare(`
      INSERT OR REPLACE INTO dashboard_snapshots (
        id, period_ym, default_ref_date, products_count, deviations_count, payload_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run('latest', safeYm, defaultRefDate, productsCount, deviationsCount, JSON.stringify(payload), now);
    updatePeriodStatsInRegistry(safeYm);
  } catch (e) {
    console.warn('[DB] Could not save dashboard snapshot:', e);
  }
}

export function getPeriodDbSummary(periodYm = DEFAULT_PERIOD_YM) {
  const safeYm = normalizePeriodYm(periodYm);
  const pdb = getPeriodDb(safeYm);
  const devCnt = (pdb.prepare('SELECT COUNT(*) as c FROM deviations').get() as any)?.c || 0;
  const coCnt = (pdb.prepare('SELECT COUNT(*) as c FROM callouts').get() as any)?.c || 0;
  const mpCnt = (pdb.prepare('SELECT COUNT(*) as c FROM manpower_actions').get() as any)?.c || 0;
  const escCnt = (pdb.prepare('SELECT COUNT(*) as c FROM today_escalations').get() as any)?.c || 0;
  const crmRow = pdb.prepare('SELECT row_count, ref_date, active_week, updated_at FROM crm_rollover_outputs WHERE id = ?').get('latest') as any;
  const snapRow = pdb.prepare('SELECT products_count, default_ref_date, updated_at FROM dashboard_snapshots WHERE id = ?').get('latest') as any;

  return {
    period_ym: safeYm,
    label: formatPeriodLabel(safeYm),
    deviations_count: devCnt,
    callouts_count: coCnt,
    manpower_actions_count: mpCnt,
    today_escalations_count: escCnt,
    crm_rollover: crmRow
      ? { stored: true, row_count: crmRow.row_count, ref_date: crmRow.ref_date, active_week: crmRow.active_week, updated_at: crmRow.updated_at }
      : { stored: false, row_count: 0, ref_date: '', active_week: 0, updated_at: '' },
    snapshot: snapRow
      ? { stored: true, products_count: snapRow.products_count, default_ref_date: snapRow.default_ref_date, updated_at: snapRow.updated_at }
      : { stored: false, products_count: 0, default_ref_date: '', updated_at: '' },
  };
}

// ============================================================================
// MIGRATE LEGACY ROOT /Input FILES INTO /Input/Periods/2026-12 & SEED DEFAULT
// ============================================================================
function migrateLegacyRootFilesToDefaultPeriod() {
  const { periodDir, manpowerDir } = getPeriodPaths(DEFAULT_PERIOD_YM);
  if (!fs.existsSync(periodDir)) fs.mkdirSync(periodDir, { recursive: true });
  if (!fs.existsSync(manpowerDir)) fs.mkdirSync(manpowerDir, { recursive: true });

  // Remove legacy generated CRM_Weekly_Rollover_Plan.xlsx from root and period dir
  for (const legacyRollover of [
    path.join(INPUT_DIR, 'CRM_Weekly_Rollover_Plan.xlsx'),
    path.join(periodDir, 'CRM_Weekly_Rollover_Plan.xlsx'),
  ]) {
    if (fs.existsSync(legacyRollover)) {
      try { fs.unlinkSync(legacyRollover); } catch { /* ignore */ }
    }
  }

  // Copy any existing Excel files from legacy /Input root into /Input/Periods/2026-12
  for (const entry of fs.readdirSync(INPUT_DIR, { withFileTypes: true })) {
    if (entry.name === 'Periods' || entry.name === 'periods_registry.db' || entry.name.startsWith('periods_registry.db')) continue;
    const src = path.join(INPUT_DIR, entry.name);
    if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (ALLOWED_EXCEL_EXTS.has(ext) && !entry.name.startsWith('~$')) {
        const dest = path.join(periodDir, entry.name);
        if (!fs.existsSync(dest)) {
          try { fs.copyFileSync(src, dest); } catch { /* ignore */ }
        }
      }
    } else if (entry.isDirectory() && entry.name === 'Manpower Data') {
      // Copy legacy Manpower Data recursively if target is empty
      const copyRecursive = (sDir: string, dDir: string) => {
        if (!fs.existsSync(dDir)) fs.mkdirSync(dDir, { recursive: true });
        for (const sub of fs.readdirSync(sDir, { withFileTypes: true })) {
          const sp = path.join(sDir, sub.name);
          const dp = path.join(dDir, sub.name);
          if (sub.isDirectory()) {
            copyRecursive(sp, dp);
          } else if (!fs.existsSync(dp) && !sub.name.startsWith('~$')) {
            try { fs.copyFileSync(sp, dp); } catch { /* ignore */ }
          }
        }
      };
      copyRecursive(src, manpowerDir);
    }
  }

  // Migrate legacy SQLite DB tables if default period DB is fresh and legacy DB exists
  const legacyDbPath = path.join(INPUT_DIR, 'executive_mis.db');
  if (fs.existsSync(legacyDbPath)) {
    const pdb = getPeriodDb(DEFAULT_PERIOD_YM);
    const devCnt = (pdb.prepare('SELECT COUNT(*) as c FROM deviations').get() as any)?.c || 0;
    if (devCnt === 0) {
      try {
        const oldDb = new Database(legacyDbPath, { readonly: true });
        try {
          const oldDevs = oldDb.prepare('SELECT * FROM deviations').all() as any[];
          const insDev = pdb.prepare(`
            INSERT OR IGNORE INTO deviations (
              Entry_ID, Key, Level, Mini_Factory, Product_Number, Product_Name,
              Category_4M, Issues, Action_Taken, Responsible, Target_Date,
              Recoverable, Escalation, Status, Updated_At
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          oldDevs.forEach((r) => insDev.run(r.Entry_ID, r.Key, r.Level, r.Mini_Factory, r.Product_Number, r.Product_Name, r.Category_4M, r.Issues, r.Action_Taken, r.Responsible, r.Target_Date, r.Recoverable, r.Escalation, r.Status, r.Updated_At));
        } catch { /* table may not exist */ }
        try {
          const oldCos = oldDb.prepare('SELECT * FROM callouts').all() as any[];
          const insCo = pdb.prepare('INSERT OR IGNORE INTO callouts (id, section, mf, line, date, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
          oldCos.forEach((r) => insCo.run(r.id, r.section, r.mf, r.line, r.date, r.text, r.created_at));
        } catch { /* ignore */ }
        try {
          const oldMp = oldDb.prepare('SELECT * FROM manpower_actions').all() as any[];
          const insMp = pdb.prepare('INSERT OR IGNORE INTO manpower_actions (emp_uid, unit, emp_no, hr_status, supervisor_action, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
          oldMp.forEach((r) => insMp.run(r.emp_uid, r.unit, r.emp_no, r.hr_status, r.supervisor_action, r.updated_at));
        } catch { /* ignore */ }
        oldDb.close();
      } catch { /* ignore */ }
    }
  }
}

export function ensureDefaultInputFolderFiles() {
  migrateLegacyRootFilesToDefaultPeriod();

  const { periodDir, manpowerDir, deviationXlsx } = getPeriodPaths(DEFAULT_PERIOD_YM);

  // 1. Calendar.xlsx (Dec 2026: 2026-12-01 to 2026-12-31)
  const calPath = path.join(periodDir, 'Calendar.xlsx');
  if (!fs.existsSync(calPath)) {
    const calRows: any[] = [];
    for (let d = 1; d <= 31; d++) {
      const dt = new Date(Date.UTC(2026, 11, d));
      const iso = dt.toISOString().slice(0, 10);
      const isSun = dt.getUTCDay() === 0;
      const isWork = isSun ? 0 : 1;
      const wkNo = Math.floor((d - 1) / 7) + 1;
      calRows.push({
        'Date': iso,
        'Is_Working': isWork,
        'Week no': `WK0${wkNo}`,
      });
    }
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(calRows), 'Calendar');
    XLSX.writeFile(wb, calPath);
  }

  const catalog = [
    { part: '70010451', desc: 'CWA 400 Electrical Water Pump', mf: 'MF1', line: 'CWA Assembly Line 1', price: 3450, mPlan: 12500, wPlans: [2500, 3000, 3000, 2500, 1500] },
    { part: '70010452', desc: 'CWA 200 Compact Coolant Pump', mf: 'MF1', line: 'CWA Assembly Line 2', price: 2890, mPlan: 15000, wPlans: [3000, 3600, 3600, 3000, 1800] },
    { part: '70020810', desc: 'Electronic Throttle Body ETB-45', mf: 'MF1', line: 'ETB Line 1', price: 1920, mPlan: 18000, wPlans: [3600, 4200, 4200, 3600, 2400] },
    { part: '70030511', desc: 'EGR Valve Assembly Gen-3', mf: 'MF2', line: 'EGR Line 1', price: 4120, mPlan: 10000, wPlans: [2000, 2400, 2400, 2000, 1200] },
    { part: '70030519', desc: 'EGR Cooler Module Heavy Duty', mf: 'MF2', line: 'EGR Line 2', price: 5250, mPlan: 7500, wPlans: [1500, 1800, 1800, 1500, 900] },
    { part: '70040901', desc: 'Exhaust Flap Valve EFV-60', mf: 'MF2', line: 'Flap Line 1', price: 2150, mPlan: 13000, wPlans: [2600, 3100, 3100, 2600, 1600] },
    { part: '70050101', desc: 'Solenoid Diverter Valve SDV-12', mf: 'MF3', line: 'Solenoid Line 1', price: 1180, mPlan: 22500, wPlans: [4500, 5400, 5400, 4500, 2700] },
    { part: '70050108', desc: 'Proportional Oil Control Valve OCV', mf: 'MF3', line: 'Solenoid Line 2', price: 1450, mPlan: 20000, wPlans: [4000, 4800, 4800, 4000, 2400] },
    { part: '70060220', desc: 'Vacuum Pump Mechanical VP-85', mf: 'MF3', line: 'Vacuum Pump Line', price: 2740, mPlan: 11250, wPlans: [2250, 2700, 2700, 2250, 1350] },
    { part: '80090111', desc: 'Machined Aluminium Housing CWA', mf: 'Machining', line: 'CNC Machining Line 1', price: 650, mPlan: 25000, wPlans: [5000, 6000, 6000, 5000, 3000] },
    { part: '80090115', desc: 'Precision Machined Rotor Shaft', mf: 'Machining', line: 'CNC Machining Line 2', price: 420, mPlan: 27500, wPlans: [5500, 6600, 6600, 5500, 3300] },
  ];

  // 2. Price.xlsx
  const pricePath = path.join(periodDir, 'Price.xlsx');
  if (!fs.existsSync(pricePath)) {
    const priceRows = catalog.map((c) => ({ 'Part #': c.part, 'Product name': c.desc, 'Sales price / Unit': c.price }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(priceRows), 'Price');
    XLSX.writeFile(wb, pricePath);
  }

  // 3. Master.xlsx
  const masterPath = path.join(periodDir, 'Master.xlsx');
  if (!fs.existsSync(masterPath)) {
    const masterRows = catalog.map((c) => ({ 'Part #': c.part, 'Description': c.desc, 'Line': c.line, 'Minifactory': c.mf }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(masterRows), 'Master');
    XLSX.writeFile(wb, masterPath);
  }

  // 4. Exchange Rate.xlsx
  const exchPath = path.join(periodDir, 'Exchange Rate.xlsx');
  if (!fs.existsSync(exchPath)) {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet([
        { Currency: 'EUR', Rate_INR: 91.5 },
        { Currency: 'USD', Rate_INR: 84.2 },
      ]),
      'Exchange_Rate'
    );
    XLSX.writeFile(wb, exchPath);
  }

  // 5. Demand.xlsx
  const demandPath = path.join(periodDir, 'Demand.xlsx');
  if (!fs.existsSync(demandPath)) {
    const demandRows = catalog.map((c) => ({
      'Part #': c.part,
      'Products': c.desc,
      'Mini Factory': c.mf,
      'Dec Production plan': c.mPlan,
      'Target 100%': c.mPlan,
    }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(demandRows), 'Demand');
    XLSX.writeFile(wb, demandPath);
  }

  // 6. Production Plan.xlsx
  const prodPlanPath = path.join(periodDir, 'Production Plan.xlsx');
  if (!fs.existsSync(prodPlanPath)) {
    const wb = XLSX.utils.book_new();
    const mfs = ['MF1', 'MF2', 'MF3', 'Machining'];
    for (const mfName of mfs) {
      const mfItems = catalog.filter((c) => c.mf === mfName);
      const sheetRows: any[] = [];
      for (let d = 1; d <= 31; d++) {
        const dt = new Date(Date.UTC(2026, 11, d));
        const isSun = dt.getUTCDay() === 0;
        const iso = dt.toISOString().slice(0, 10);
        for (const item of mfItems) {
          const dailyTarget = isSun ? 0 : Math.round(item.mPlan / 27);
          const sA = Math.round(dailyTarget * 0.38);
          const sB = Math.round(dailyTarget * 0.35);
          const sC = Math.max(0, dailyTarget - sA - sB);
          sheetRows.push({
            'Date': iso,
            'Mini Factory': mfName,
            'Line': item.line,
            'Product Number': item.part,
            'Product Name': item.desc,
            'A': sA,
            'B': sB,
            'C': sC,
            'Total': dailyTarget,
          });
        }
      }
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheetRows), mfName);
    }
    XLSX.writeFile(wb, prodPlanPath);
  }

  // 7. CRM.xlsx
  const crmPath = path.join(periodDir, 'CRM.xlsx');
  if (!fs.existsSync(crmPath)) {
    const wb = XLSX.utils.book_new();
    const lines = Array.from(new Set(catalog.map((c) => c.line)));
    for (const ln of lines) {
      const items = catalog.filter((c) => c.line === ln);
      const aoa: any[][] = [
        ['Part no.', 'Description', 'Prodn/ shift', 'WK01', 'WK02', 'WK03', 'WK04', 'WK05'],
      ];
      for (const it of items) {
        aoa.push([it.part, it.desc, 'Plan', it.wPlans[0], it.wPlans[1], it.wPlans[2], it.wPlans[3], it.wPlans[4]]);
        aoa.push(['', '', 'Act', Math.round(it.wPlans[0] * 0.92), 0, 0, 0, 0]);
        aoa.push(['', '', 'CB', it.wPlans[0], it.wPlans[1], it.wPlans[2], it.wPlans[3], it.wPlans[4]]);
      }
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), ln.slice(0, 31));
    }
    XLSX.writeFile(wb, crmPath);
  }

  // 8. Mb51.xlsx
  const mb51Path = path.join(periodDir, 'Mb51.xlsx');
  const rmpmCatalog = [
    { part: '9100401', desc: 'Stator Coil Winding Assembly CWA400', supp: 'Valeo Stators GmbH', proj: 'CWA 400', comm: 13000, stock: 1420, dailyPlan: 500, remark: 'Critical', reason: 'Air freight customs delay at Frankfurt hub', action: 'Expedited clearance & split shipment booked on LH8410', resp: 'R. Kulkarni (SCM)' },
    { part: '9100405', desc: 'PCB Controller Module Gen-3', supp: 'KSPG Electronics', proj: 'CWA 200 / 400', comm: 25000, stock: 2150, dailyPlan: 950, remark: 'Critical', reason: 'MOSFET allocation constraint from tier-2 fab', action: 'Daily pull allocation locked with supplier plant head', resp: 'S. Deshmukh (Purchase)' },
    { part: '9100512', desc: 'Brushless Rotor Magnet Neodymium', supp: 'Hitachi Metals', proj: 'ETB & CWA', comm: 18500, stock: 4850, dailyPlan: 700, remark: 'Monitor', reason: 'Transit vessel delayed by 48 hrs at JNPT', action: 'Buffer stock released; container prioritized at port', resp: 'A. Sharma (Logistics)' },
    { part: '9100622', desc: 'Stainless Valve Seat Forging EGR', supp: 'Bharat Forge', proj: 'EGR Gen-3', comm: 11000, stock: 780, dailyPlan: 420, remark: 'Critical', reason: 'Die maintenance downtime at vendor press line', action: 'Second tool activated; night shift dispatch scheduled', resp: 'V. Patil (SQA)' },
    { part: '9100788', desc: 'High-Temp Viton O-Ring Seal Kit', supp: 'Freudenberg Sealing', proj: 'Solenoid SDV', comm: 40000, stock: 9600, dailyPlan: 1500, remark: 'Monitor', reason: 'Normal schedule tracking', action: 'Maintain 6-day safety buffer', resp: 'M. Joshi (SCM)' },
  ];

  if (!fs.existsSync(mb51Path)) {
    const mbRows: any[] = [];
    const ratiosByDay: Record<number, number[]> = {
      1: [0.96, 0.92, 0.98, 0.89, 0.94, 0.91, 1.02, 0.95, 0.88, 0.97, 0.95],
      2: [0.94, 0.95, 0.91, 0.87, 0.93, 0.96, 0.99, 0.92, 0.90, 0.94, 0.96],
      3: [0.98, 0.89, 0.95, 0.91, 0.85, 0.94, 0.97, 0.94, 0.92, 0.98, 0.93],
      4: [0.92, 0.94, 0.96, 0.86, 0.90, 0.92, 1.01, 0.96, 0.89, 0.95, 0.97],
      5: [0.95, 0.91, 0.94, 0.90, 0.88, 0.95, 0.98, 0.93, 0.91, 0.96, 0.94],
    };
    for (let d = 1; d <= 5; d++) {
      const iso = `2026-12-0${d}`;
      catalog.forEach((item, idx) => {
        const dailyTarget = Math.round(item.mPlan / 27);
        const ratio = ratiosByDay[d][idx] || 0.93;
        const gross101 = Math.round(dailyTarget * ratio) + 8;
        mbRows.push({ 'Posting Date': iso, 'Material': item.part, 'Material Description': item.desc, 'Movement type': 101, 'Quantity in UnE': gross101 });
        mbRows.push({ 'Posting Date': iso, 'Material': item.part, 'Material Description': item.desc, 'Movement type': 102, 'Quantity in UnE': 8 });
      });
      rmpmCatalog.forEach((rm, rIdx) => {
        const recQty = Math.round(rm.dailyPlan * (rIdx % 2 === 0 ? 0.92 : 1.04));
        mbRows.push({ 'Posting Date': iso, 'Material': rm.part, 'Material Description': rm.desc, 'Movement type': 101, 'Quantity in UnE': recQty });
      });
    }
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(mbRows), 'MB51');
    XLSX.writeFile(wb, mb51Path);
  }

  // 9. MB52.xlsx
  const mb52Path = path.join(periodDir, 'MB52.xlsx');
  if (!fs.existsSync(mb52Path)) {
    const mb52Rows = [
      ...rmpmCatalog.map((r) => ({ 'Material': r.part, 'Unrestricted': Math.round(r.stock * 0.85), 'In Quality Insp.': Math.round(r.stock * 0.15), 'Blocked': 0 })),
      { 'Material': '9200101', 'Unrestricted': 640, 'In Quality Insp.': 120, 'Blocked': 0 },
      { 'Material': '9200104', 'Unrestricted': 410, 'In Quality Insp.': 80, 'Blocked': 0 },
      { 'Material': '9200109', 'Unrestricted': 920, 'In Quality Insp.': 0, 'Blocked': 0 },
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(mb52Rows), 'MB52');
    XLSX.writeFile(wb, mb52Path);
  }

  // 10. Critical_RMPM_Input.xlsx
  const rmpmPath = path.join(periodDir, 'Critical_RMPM_Input.xlsx');
  if (!fs.existsSync(rmpmPath)) {
    const wb = XLSX.utils.book_new();
    const s1Rows: any[] = [];
    rmpmCatalog.forEach((rm, idx) => {
      const rowObj: Record<string, any> = {
        'Sr. No': idx + 1,
        'Part Number': rm.part,
        'Part Description': rm.desc,
        'Supplier': rm.supp,
        'Project': rm.proj,
        'Month Commitment': rm.comm,
        'Plant Stock': rm.stock,
        'Stock / Sub-Note': 'Includes Q-Insp',
        'Remark': rm.remark,
        'Reason': rm.reason,
        'Action Plan': rm.action,
        'Responsible / Support': rm.resp,
      };
      for (let d = 1; d <= 31; d++) {
        const dt = new Date(Date.UTC(2026, 11, d));
        const isSun = dt.getUTCDay() === 0;
        rowObj[dt.toISOString().slice(0, 10)] = isSun ? 0 : rm.dailyPlan;
      }
      s1Rows.push(rowObj);
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(s1Rows), 'Daily_Plan');

    const s2Aoa: any[][] = [
      ['OTHER CRITICAL RMPM PARTS MONITORING'],
      ['Updated December 2026'],
      ['Part Number', 'Part Description', 'Supplier', 'Current Stock', 'ETA / Supply Status & Remarks', 'Status'],
      ['9200101', 'Die-Cast Cover Plate ETB', 'Endurance Technologies', 760, 'Next lot 1,500 Nos in transit — ETA 06-Dec morning', 'Critical'],
      ['9200104', 'Connector Housing 4-Pin Waterproof', 'TE Connectivity', 490, 'Air shipment landed at Mumbai Airport; custom clearance today', 'Critical'],
      ['9200109', 'Return Spring Stainless SUS304', 'NHK Spring India', 920, 'Weekly milk-run vehicle scheduled on 07-Dec', 'Monitor'],
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(s2Aoa), 'Additional_Critical_Parts');

    const s3Aoa: any[][] = [
      ['HYUNDAI STOCK COVERAGE MONITORING'],
      ['Threshold: <6.5d Red | 6.5-8.0d Yellow | >8.0d Green'],
      ['Project / Customer', 'HMI / Hitro Stock', 'Transit Stock', 'Daily Requirement'],
      ['Hyundai Venue / Creta EGR Module', 3240, 1440, 720],
      ['Hyundai i20 / Alcazar ETB Assembly', 4100, 1850, 820],
      ['Kia Seltos / Carens Coolant Pump CWA', 5200, 2100, 850],
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(s3Aoa), 'Hyundai_Stock');

    const s4Aoa: any[][] = [
      ['SOLEAN WAREHOUSE STOCK MONITORING'],
      ['December 2026'],
      ['Supplier', 'Part / Item', 'Stock at Solean', 'Monthly Receipt', 'Remarks'],
      ['SOLEAN Hub Germany', '70010451 - CWA 400 Sub-Components Kit', 3400, 6200, 'Buffer sufficient for W2 & W3 assembly'],
      ['SOLEAN Hub Germany', '70030511 - EGR Actuator Motor Core', 1850, 4100, 'Container #HLXU492011 docking on 09-Dec'],
      ['SOLEAN Hub Czech', '70050101 - Precision Solenoid Armature', 5100, 8500, 'On track against monthly call-off'],
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(s4Aoa), 'Solean_Stock');
    XLSX.writeFile(wb, rmpmPath);
  }

  // 11. Seed initial 4M Deviations if DB & Excel are empty
  const existingDevs = getDeviationsFromDb(DEFAULT_PERIOD_YM);
  if (existingDevs.length === 0 && !fs.existsSync(deviationXlsx)) {
    const seedDevs = [
      {
        'Entry_ID': 'DEV_SEED_1',
        'Key': 'PART::MF1::70010451',
        'Level': 'PART',
        'Mini Factory': 'MF1',
        'Product Number': '70010451',
        'Product Name': 'CWA 400 Electrical Water Pump',
        '4M Category': 'Material',
        'Issues': 'Stator coil sub-assembly short supply due to Frankfurt air-freight backlog (-185 Nos)',
        'Action Taken': 'Split lot cleared via express courier; Sunday overtime shift scheduled on CWA Line 1',
        'Responsible': 'R. Kulkarni / P. Mane',
        'Target Date': '2026-12-08',
        'Recoverable': 'Yes',
        'Escalation': 'Supply Chain / Purchase',
        'Status': 'In Progress',
      },
      {
        'Entry_ID': 'DEV_SEED_2',
        'Key': 'PART::MF2::70030511',
        'Level': 'PART',
        'Mini Factory': 'MF2',
        'Product Number': '70030511',
        'Product Name': 'EGR Valve Assembly Gen-3',
        '4M Category': 'Machine',
        'Issues': 'Laser welding station #2 servo drive fault caused 2.5 hrs unplanned stoppage',
        'Action Taken': 'Replaced servo amplifier from critical spares & recalibrated weld penetration',
        'Responsible': 'M. Shinde (Maint)',
        'Target Date': '2026-12-06',
        'Recoverable': 'Yes',
        'Escalation': 'Maintenance Head',
        'Status': 'In Progress',
      },
      {
        'Entry_ID': 'DEV_SEED_3',
        'Key': 'MF::MF3::ALL',
        'Level': 'MF',
        'Mini Factory': 'MF3',
        'Product Number': 'ALL',
        'Product Name': 'Mini Factory Summary',
        '4M Category': 'Man',
        'Issues': 'Unplanned absenteeism in Shift B (4 operators absent on Solenoid testing stations)',
        'Action Taken': 'Cross-trained relieving operators deployed from Vacuum Pump cell; HR counseling initiated',
        'Responsible': 'K. Jadhav (Prod)',
        'Target Date': '2026-12-07',
        'Recoverable': 'Yes',
        'Escalation': 'Plant Head',
        'Status': 'Open',
      },
      {
        'Entry_ID': 'DEV_SEED_4',
        'Key': 'PART::Machining::80090111',
        'Level': 'PART',
        'Mini Factory': 'Machining',
        'Product Number': '80090111',
        'Product Name': 'Machined Aluminium Housing CWA',
        '4M Category': 'Method',
        'Issues': 'Fixture clamping cycle time drift during tool wear compensation on Makino HMC-03',
        'Action Taken': 'Updated CNC macro offset logic & optimized hydraulic clamping pressure',
        'Responsible': 'D. Sawant (PE)',
        'Target Date': '2026-12-06',
        'Recoverable': 'Yes',
        'Escalation': 'None',
        'Status': 'Open',
      },
    ];
    seedDevs.forEach((d) => saveDeviationToDb(d, DEFAULT_PERIOD_YM));
  } else {
    syncDeviationsFromExcelToDb(DEFAULT_PERIOD_YM);
  }

  // 12. Manpower Data folder
  const mpReqPath = path.join(manpowerDir, 'Manpower Requirement.xlsx');
  if (!fs.existsSync(mpReqPath)) {
    const reqAoa = [
      ['MANPOWER REQUIREMENT PLAN — 2026'],
      ['Mini Factory', 'Nov 2026', 'Dec 2026'],
      ['MF1', 14, 15],
      ['MF2', 12, 13],
      ['MF3', 11, 12],
      ['Machining', 9, 10],
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(reqAoa), 'Requirement');
    XLSX.writeFile(wb, mpReqPath);
  }

  const mpFolders: Array<{ folder: string; count: number; prefix: string; names: string[] }> = [
    {
      folder: 'MF1',
      count: 16,
      prefix: 'E10',
      names: [
        'Amit Patil', 'Sagar Kadam', 'Rohit Shinde', 'Nilesh Pawar',
        'Pravin Jadhav', 'Swapnil More', 'Ganesh Chavan', 'Vikas Bhosale',
        'Mahesh Gaikwad', 'Sachin Salunkhe', 'Rahul Thorat', 'Kiran Nikam',
        'Deepak Mane', 'Yogesh Jagtap', 'Santosh Sawant', 'Ajay Kulkarni',
      ],
    },
    {
      folder: 'MF2',
      count: 14,
      prefix: 'E20',
      names: [
        'Vijay Deshmukh', 'Sandeep Kale', 'Tushar Sonawane', 'Manoj Shinde',
        'Ramesh Wagh', 'Ashok Bhor', 'harshal Londhe', 'Prashant Raut',
        'Chetan Ghorpade', 'Dinesh Shelke', 'Umesh Phadtare', 'Nitin Bankar',
        'PankajMhatre', 'Suraj Kumbhar',
      ],
    },
    {
      folder: 'MF3',
      count: 13,
      prefix: 'E30',
      names: [
        'Omkar Nalawade', 'Akshay Zende', 'Tejas Tambe', 'Shubham Dhumal',
        'Mayur Gawade', 'kunal Pisal', 'vishal Shirke', 'Abhijit Sutar',
        'Sushant Kadam', 'Rohan Sabale', 'Navnath Hagawane', 'aniket Todkar',
        'Gaurav Tupe',
      ],
    },
    {
      folder: 'Machining',
      count: 11,
      prefix: 'E40',
      names: [
        'Dattatray Mule', 'Somnath Khaire', 'Baban Pathare', 'Sunil Dhawale',
        'Dilip Tingre', 'Rajendra Kawade', 'Kailas Galande', 'Shankar Harpale',
        'Mohan Walunj', 'Arun Choudhari', 'Satish Ghule',
      ],
    },
  ];

  for (const mfCfg of mpFolders) {
    const unitDir = path.join(manpowerDir, mfCfg.folder);
    if (!fs.existsSync(unitDir)) {
      fs.mkdirSync(unitDir, { recursive: true });
    }
    const attFile = path.join(unitDir, `${mfCfg.folder}_Attendance_Dec2026.xlsx`);
    if (!fs.existsSync(attFile)) {
      const headers = ['S.No', 'Emp. No.', 'Employee Name', 'Category', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'];
      const rows: any[][] = [headers];
      mfCfg.names.forEach((nm, idx) => {
        const empNo = `${mfCfg.prefix}${String(idx + 1).padStart(2, '0')}`;
        const cat = idx < Math.ceil(mfCfg.names.length * 0.65) ? 'On-Roll' : 'Contract / NAPS';
        const shiftNum = (idx % 3) + 1;
        let d1 = String(shiftNum);
        let d2 = String(shiftNum);
        let d3 = String(shiftNum);
        let d4 = String(shiftNum);
        let d5 = String(shiftNum);

        if (idx === mfCfg.names.length - 1) {
          d2 = `A${shiftNum}`; d3 = `A${shiftNum}`; d4 = `A${shiftNum}`; d5 = `A${shiftNum}`;
        } else if (idx === mfCfg.names.length - 2) {
          d1 = `A${shiftNum}`; d3 = `A${shiftNum}`; d5 = `A${shiftNum}`;
        } else if (idx === 2) {
          d3 = `L${shiftNum}`; d4 = `L${shiftNum}`;
        } else if (idx === 5) {
          d4 = `A${shiftNum}`;
        } else if (idx === 7) {
          d2 = 'OFF';
        }
        rows.push([idx + 1, empNo, nm, cat, d1, d2, d3, d4, d5]);
      });
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Attendance');
      XLSX.writeFile(wb, attFile);
    }
  }

  registerPeriodInRegistry(DEFAULT_PERIOD_YM);
}
