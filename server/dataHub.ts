import fs from 'fs';
import path from 'path';
import * as XLSXNamespace from 'xlsx';
const XLSX: typeof XLSXNamespace = (XLSXNamespace as any).default || XLSXNamespace;

import {
  normalizePeriodYm,
  getPeriodPaths,
  STANDARD_INPUT_SPECS,
  saveDailyPlanEntriesToDb,
  deleteDailyPlanEntryFromDb,
  exportMergedPlanRowsToWorkbook,
} from './db.ts';
import {
  loadMergedProductionPlanRows,
  syncMergedProductionPlanToExcel,
  computeAndStoreCrmRollover,
} from './engine.ts';
import { mfMatches, type SafeUser, type UserRole } from './auth.ts';

export type DatasetCategory = 'MASTER' | 'MONTHLY' | 'DAILY';

export type DatasetId =
  | 'master'
  | 'calendar'
  | 'crm'
  | 'demand'
  | 'price'
  | 'exchange'
  | 'rmpm'
  | 'manpower_req'
  | 'mb51'
  | 'prod_plan'
  | 'mb52'
  | 'mp_mf1'
  | 'mp_mf2'
  | 'mp_mf3'
  | 'mp_mc';

export interface DatasetColumnSpec {
  key: string;
  label: string;
  type: 'text' | 'number' | 'date' | 'select' | 'part_lookup' | 'readonly';
  required?: boolean;
  options?: string[];
  width?: number;
}

export interface DatasetSpec {
  id: DatasetId;
  code: string; // U1..U16
  title: string;
  fileName: string;
  category: DatasetCategory;
  frequencyLabel: string;
  editableMonthlyNote?: boolean;
  description: string;
  allowedRoles: UserRole[];
  mfScope?: 'MF1' | 'MF2' | 'MF3' | 'Machining';
  relDest: string; // Relative inside periodDir (or folder prefix for manpower unit)
  isFolder?: boolean;
  isMultiSheet?: boolean;
  sheets?: string[];
}

export const DATASET_SPECS: DatasetSpec[] = [
  // MASTER DATA (1)
  {
    id: 'master',
    code: 'U4',
    title: 'Part Master',
    fileName: 'Master.xlsx',
    category: 'MASTER',
    frequencyLabel: 'Master Data',
    description: 'Part numbers, descriptions, production lines & Mini Factory mapping used across all forms.',
    allowedRoles: ['DATA_ADMIN', 'PRODUCTION_PLANNER', 'PLANT_HEAD'],
    relDest: 'Master.xlsx',
  },
  // MONTHLY DATA (7 — editable anytime when figures change)
  {
    id: 'calendar',
    code: 'U1',
    title: 'Working Calendar',
    fileName: 'Calendar.xlsx',
    category: 'MONTHLY',
    frequencyLabel: 'Monthly once (Editable)',
    editableMonthlyNote: true,
    description: 'Daily working-day flags (1 = Working, 0 = Holiday) and week numbers (WK01–WK05).',
    allowedRoles: ['DATA_ADMIN', 'PRODUCTION_PLANNER', 'PLANT_HEAD'],
    relDest: 'Calendar.xlsx',
  },
  {
    id: 'crm',
    code: 'U2',
    title: 'CRM Weekly Plan',
    fileName: 'CRM.xlsx',
    category: 'MONTHLY',
    frequencyLabel: 'Monthly once (Editable)',
    editableMonthlyNote: true,
    description: 'Line-wise weekly Plan & Act quantities (WK01–WK05) feeding CRM rollover.',
    allowedRoles: ['DATA_ADMIN', 'PRODUCTION_PLANNER', 'PLANT_HEAD'],
    relDest: 'CRM.xlsx',
    isMultiSheet: true,
  },
  {
    id: 'demand',
    code: 'U3',
    title: 'Monthly Demand & Target',
    fileName: 'Demand.xlsx',
    category: 'MONTHLY',
    frequencyLabel: 'Monthly once (Editable)',
    editableMonthlyNote: true,
    description: 'Monthly production plan & 100% target quantities per part and Mini Factory.',
    allowedRoles: ['DATA_ADMIN', 'PRODUCTION_PLANNER', 'PLANT_HEAD'],
    relDest: 'Demand.xlsx',
  },
  {
    id: 'price',
    code: 'U6',
    title: 'Sales Price List',
    fileName: 'Price.xlsx',
    category: 'MONTHLY',
    frequencyLabel: 'Monthly once (Editable)',
    editableMonthlyNote: true,
    description: 'Unit sales price (INR) per product used for executive value calculations.',
    allowedRoles: ['DATA_ADMIN', 'PRODUCTION_PLANNER', 'PLANT_HEAD'],
    relDest: 'Price.xlsx',
  },
  {
    id: 'exchange',
    code: 'U8',
    title: 'Exchange Rates',
    fileName: 'Exchange Rate.xlsx',
    category: 'MONTHLY',
    frequencyLabel: 'Monthly once (Editable)',
    editableMonthlyNote: true,
    description: 'Currency exchange rates to INR (e.g. EUR, USD).',
    allowedRoles: ['DATA_ADMIN', 'PRODUCTION_PLANNER', 'PLANT_HEAD'],
    relDest: 'Exchange Rate.xlsx',
  },
  {
    id: 'rmpm',
    code: 'U10',
    title: 'Critical RMPM Input',
    fileName: 'Critical_RMPM_Input.xlsx',
    category: 'MONTHLY',
    frequencyLabel: 'Monthly once (Editable)',
    editableMonthlyNote: true,
    description: 'Critical parts, supplier schedules, Hyundai stock & Solean stock monitoring sheets.',
    allowedRoles: ['DATA_ADMIN', 'PRODUCTION_PLANNER', 'PLANT_HEAD'],
    relDest: 'Critical_RMPM_Input.xlsx',
    isMultiSheet: true,
    sheets: ['Daily_Plan', 'Additional_Critical_Parts', 'Hyundai_Stock', 'Solean_Stock'],
  },
  {
    id: 'manpower_req',
    code: 'U11',
    title: 'Manpower Requirement',
    fileName: 'Manpower Requirement.xlsx',
    category: 'MONTHLY',
    frequencyLabel: 'Monthly once (Editable)',
    editableMonthlyNote: true,
    description: 'Monthly required headcount per Mini Factory.',
    allowedRoles: ['DATA_ADMIN', 'PLANT_HEAD'],
    relDest: 'Manpower Data/Manpower Requirement.xlsx',
  },
  // DAILY DATA (7)
  {
    id: 'prod_plan',
    code: 'U7',
    title: 'Daily Production Plan',
    fileName: 'Production Plan.xlsx',
    category: 'DAILY',
    frequencyLabel: 'Daily',
    description: 'Daily shift-wise production plan (Shift A, B, C) linked to Part Master.',
    allowedRoles: ['DATA_ADMIN', 'PRODUCTION_PLANNER', 'PLANT_HEAD'],
    relDest: 'Production Plan.xlsx',
  },
  {
    id: 'mb51',
    code: 'U5',
    title: 'MB51 Actual Production',
    fileName: 'Mb51.xlsx',
    category: 'DAILY',
    frequencyLabel: 'Daily',
    description: 'SAP MB51 daily production bookings (Movement 101 Receipt / 102 Reversal).',
    allowedRoles: ['DATA_ADMIN', 'PLANT_HEAD'],
    relDest: 'Mb51.xlsx',
  },
  {
    id: 'mb52',
    code: 'U9',
    title: 'MB52 Plant Stock',
    fileName: 'MB52.xlsx',
    category: 'DAILY',
    frequencyLabel: 'Daily',
    description: 'SAP MB52 material stock snapshot (Unrestricted, Quality Insp., Blocked).',
    allowedRoles: ['DATA_ADMIN', 'PLANT_HEAD'],
    relDest: 'MB52.xlsx',
  },
  {
    id: 'mp_mf1',
    code: 'U13',
    title: 'MF1 Attendance',
    fileName: 'Manpower Data/MF1/*',
    category: 'DAILY',
    frequencyLabel: 'Daily',
    description: 'Daily attendance register for Mini Factory 1 (Shift 1/2/3, A = Absent, WO = Weekly Off, L = Leave).',
    allowedRoles: ['DATA_ADMIN', 'PLANT_HEAD', 'PRODUCTION_COORDINATOR'],
    mfScope: 'MF1',
    relDest: 'Manpower Data/MF1',
    isFolder: true,
  },
  {
    id: 'mp_mf2',
    code: 'U14',
    title: 'MF2 Attendance',
    fileName: 'Manpower Data/MF2/*',
    category: 'DAILY',
    frequencyLabel: 'Daily',
    description: 'Daily attendance register for Mini Factory 2 (Shift 1/2/3, A = Absent, WO = Weekly Off, L = Leave).',
    allowedRoles: ['DATA_ADMIN', 'PLANT_HEAD', 'PRODUCTION_COORDINATOR'],
    mfScope: 'MF2',
    relDest: 'Manpower Data/MF2',
    isFolder: true,
  },
  {
    id: 'mp_mf3',
    code: 'U15',
    title: 'MF3 Attendance',
    fileName: 'Manpower Data/MF3/*',
    category: 'DAILY',
    frequencyLabel: 'Daily',
    description: 'Daily attendance register for Mini Factory 3 (Shift 1/2/3, A = Absent, WO = Weekly Off, L = Leave).',
    allowedRoles: ['DATA_ADMIN', 'PLANT_HEAD', 'PRODUCTION_COORDINATOR'],
    mfScope: 'MF3',
    relDest: 'Manpower Data/MF3',
    isFolder: true,
  },
  {
    id: 'mp_mc',
    code: 'U16',
    title: 'Machining Attendance',
    fileName: 'Manpower Data/Machining/*',
    category: 'DAILY',
    frequencyLabel: 'Daily',
    description: 'Daily attendance register for Machining unit (Shift 1/2/3, A = Absent, WO = Weekly Off, L = Leave).',
    allowedRoles: ['DATA_ADMIN', 'PLANT_HEAD', 'PRODUCTION_COORDINATOR'],
    mfScope: 'Machining',
    relDest: 'Manpower Data/Machining',
    isFolder: true,
  },
];

const DATASET_BY_ID = new Map<DatasetId, DatasetSpec>(DATASET_SPECS.map((s) => [s.id, s]));

export function getDatasetSpec(id: string): DatasetSpec | undefined {
  return DATASET_BY_ID.get(id as DatasetId);
}

export function canUserBulkUploadFolder(user: SafeUser): boolean {
  return user.role === 'DATA_ADMIN' || user.role === 'PLANT_HEAD';
}

export function canUserEditDataset(user: SafeUser, datasetId: string): boolean {
  if (!user || !user.role) return false;
  if (user.role === 'DATA_ADMIN' || user.role === 'PLANT_HEAD') return true;
  if (datasetId === 'dev_log') return false;
  const spec = getDatasetSpec(datasetId);
  if (!spec) return false;
  if (!spec.allowedRoles.includes(user.role)) return false;
  if (spec.mfScope && user.role === 'PRODUCTION_COORDINATOR') {
    return mfMatches(user.assigned_mf, spec.mfScope);
  }
  return true;
}

export function getDatasetIdForUploadTarget(relDest: string): DatasetId | 'dev_log' | null {
  const norm = String(relDest || '').replace(/\\/g, '/').trim().toLowerCase();
  if (norm === 'master.xlsx') return 'master';
  if (norm === 'calendar.xlsx') return 'calendar';
  if (norm === 'crm.xlsx') return 'crm';
  if (norm === 'demand.xlsx') return 'demand';
  if (norm === 'price.xlsx') return 'price';
  if (norm === 'exchange rate.xlsx') return 'exchange';
  if (norm === 'critical_rmpm_input.xlsx') return 'rmpm';
  if (norm === 'manpower data/manpower requirement.xlsx') return 'manpower_req';
  if (norm === 'mb51.xlsx') return 'mb51';
  if (norm === 'production plan.xlsx') return 'prod_plan';
  if (norm === 'mb52.xlsx') return 'mb52';
  if (norm === 'executive_4m_deviation_log.xlsx') return 'dev_log';
  if (norm.startsWith('manpower data/mf1/')) return 'mp_mf1';
  if (norm.startsWith('manpower data/mf2/')) return 'mp_mf2';
  if (norm.startsWith('manpower data/mf3/')) return 'mp_mf3';
  if (norm.startsWith('manpower data/machining/')) return 'mp_mc';
  return null;
}

function safeResolveInPeriod(periodYm: string, relPath: string): { periodDir: string; resolved: string } {
  const { periodDir } = getPeriodPaths(normalizePeriodYm(periodYm));
  const resolved = path.resolve(periodDir, relPath);
  if (!resolved.startsWith(periodDir + path.sep)) {
    throw new Error('Invalid file path');
  }
  return { periodDir, resolved };
}

function ensureDir(dir: string) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function cleanStr(v: unknown): string {
  if (v === null || v === undefined) return '';
  return String(v).trim();
}

function toNum(v: unknown, fallback = 0): number {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(String(v).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : fallback;
}

function formatMonthColLabel(ym: string): string {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const [y, m] = ym.split('-');
  const mi = Math.max(0, Math.min(11, parseInt(m, 10) - 1));
  return `${months[mi]} ${y}`;
}

function formatMonthCompact(ym: string): string {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const [y, m] = ym.split('-');
  const mi = Math.max(0, Math.min(11, parseInt(m, 10) - 1));
  return `${months[mi]}${y}`;
}

function prevMonthYm(ym: string): string {
  const [yStr, mStr] = ym.split('-');
  let y = parseInt(yStr, 10);
  let m = parseInt(mStr, 10) - 1;
  if (m < 1) {
    m = 12;
    y -= 1;
  }
  return `${y}-${String(m).padStart(2, '0')}`;
}

function normalizeDateIso(v: unknown): string {
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    return v.toISOString().slice(0, 10);
  }
  if (typeof v === 'number' && v > 25000 && v < 80000) {
    const dt = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000);
    return dt.toISOString().slice(0, 10);
  }
  const s = cleanStr(v);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const dmy = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  return s;
}

function findUnitAttendanceFile(periodYm: string, unit: 'MF1' | 'MF2' | 'MF3' | 'Machining'): { full: string | null; fileName: string; defaultPath: string } {
  const relDir = `Manpower Data/${unit}`;
  const { resolved: unitDir } = safeResolveInPeriod(periodYm, relDir);
  const defaultName = `${unit}_Attendance_${formatMonthCompact(periodYm)}.xlsx`;
  const defaultPath = path.join(unitDir, defaultName);
  if (fs.existsSync(unitDir)) {
    const files = fs
      .readdirSync(unitDir)
      .filter((f) => !f.startsWith('~$') && /\.(xlsx|xls|xlsm|csv)$/i.test(f))
      .sort();
    if (files.length > 0) {
      return { full: path.join(unitDir, files[0]), fileName: files[0], defaultPath };
    }
  }
  return { full: null, fileName: defaultName, defaultPath };
}

function readSheetAoa(filePath: string, sheetName?: string): { wb: XLSXNamespace.WorkBook; sheetNames: string[]; activeSheet: string; aoa: any[][] } {
  const wb = XLSX.readFile(filePath, { cellDates: true });
  const sheetNames = wb.SheetNames || [];
  const activeSheet = sheetName && sheetNames.includes(sheetName) ? sheetName : sheetNames[0] || '';
  const ws = activeSheet ? wb.Sheets[activeSheet] : undefined;
  const aoa = ws ? (XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' }) as any[][]) : [];
  return { wb, sheetNames, activeSheet, aoa };
}

export interface MasterPartItem {
  part: string;
  description: string;
  line: string;
  mf: string;
}

export function getMasterPartsCatalog(periodYm: string): MasterPartItem[] {
  const { resolved } = safeResolveInPeriod(periodYm, 'Master.xlsx');
  if (!fs.existsSync(resolved)) return [];
  try {
    const { aoa } = readSheetAoa(resolved);
    if (aoa.length < 2) return [];
    const hdr = (aoa[0] || []).map((h) => cleanStr(h).toLowerCase());
    const iPart = hdr.findIndex((h) => h.includes('part') || h.includes('material'));
    const iDesc = hdr.findIndex((h) => h.includes('desc') || h.includes('name') || h.includes('product'));
    const iLine = hdr.findIndex((h) => h.includes('line'));
    const iMf = hdr.findIndex((h) => h.includes('mini') || h === 'mf');
    const out: MasterPartItem[] = [];
    const seen = new Set<string>();
    for (let i = 1; i < aoa.length; i++) {
      const r = aoa[i] || [];
      const part = cleanStr(r[iPart >= 0 ? iPart : 0]).replace(/\.0$/, '');
      if (!part || seen.has(part)) continue;
      seen.add(part);
      out.push({
        part,
        description: cleanStr(r[iDesc >= 0 ? iDesc : 1]),
        line: cleanStr(r[iLine >= 0 ? iLine : 2]),
        mf: cleanStr(r[iMf >= 0 ? iMf : 3]),
      });
    }
    return out;
  } catch {
    return [];
  }
}

function getFileStats(periodYm: string, spec: DatasetSpec): { present: boolean; size: number; modified: string } {
  if (spec.isFolder && spec.mfScope) {
    const f = findUnitAttendanceFile(periodYm, spec.mfScope);
    if (!f.full || !fs.existsSync(f.full)) return { present: false, size: 0, modified: '' };
    const st = fs.statSync(f.full);
    return { present: true, size: st.size, modified: st.mtime.toISOString() };
  }
  const { resolved } = safeResolveInPeriod(periodYm, spec.relDest);
  if (!fs.existsSync(resolved)) return { present: false, size: 0, modified: '' };
  const st = fs.statSync(resolved);
  return { present: true, size: st.size, modified: st.mtime.toISOString() };
}

function getDatasetRowCountFast(periodYm: string, spec: DatasetSpec): number {
  try {
    if (spec.id === 'prod_plan') {
      return loadMergedProductionPlanRows(periodYm).length;
    }
    if (spec.isFolder && spec.mfScope) {
      const f = findUnitAttendanceFile(periodYm, spec.mfScope);
      if (!f.full) return 0;
      const { aoa } = readSheetAoa(f.full);
      return Math.max(0, aoa.length - 1);
    }
    const { resolved } = safeResolveInPeriod(periodYm, spec.relDest);
    if (!fs.existsSync(resolved)) return 0;
    const wb = XLSX.readFile(resolved);
    if (spec.id === 'crm') {
      let total = 0;
      for (const sn of wb.SheetNames) {
        const aoa = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, defval: '' }) as any[][];
        total += Math.max(0, aoa.length - 1);
      }
      return total;
    }
    if (spec.id === 'rmpm') {
      const ws = wb.Sheets['Daily_Plan'] || wb.Sheets[wb.SheetNames[0]];
      const aoa = ws ? (XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' }) as any[][]) : [];
      return Math.max(0, aoa.length - 1);
    }
    const ws = wb.Sheets[wb.SheetNames[0]];
    const aoa = ws ? (XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' }) as any[][]) : [];
    if (spec.id === 'manpower_req') return Math.max(0, aoa.length - 2);
    return Math.max(0, aoa.length - 1);
  } catch {
    return 0;
  }
}

export function getDataHubCatalog(periodYm: string, user: SafeUser) {
  const safeYm = normalizePeriodYm(periodYm);
  const authorizedSpecs = DATASET_SPECS.filter((spec) => canUserEditDataset(user, spec.id));
  const needsMasterParts = authorizedSpecs.some((spec) =>
    ['master', 'crm', 'demand', 'price', 'prod_plan', 'mb51', 'mb52'].includes(spec.id)
  );
  const masterParts = needsMasterParts ? getMasterPartsCatalog(safeYm) : [];
  const datasets = authorizedSpecs.map((spec) => {
    const stats = getFileStats(safeYm, spec);
    return {
      id: spec.id,
      code: spec.code,
      title: spec.title,
      fileName: spec.fileName,
      category: spec.category,
      frequencyLabel: spec.frequencyLabel,
      editableMonthlyNote: Boolean(spec.editableMonthlyNote),
      description: spec.description,
      isMultiSheet: Boolean(spec.isMultiSheet),
      mfScope: spec.mfScope || null,
      present: stats.present,
      size: stats.size,
      modified: stats.modified,
      rowCount: stats.present || spec.id === 'prod_plan' ? getDatasetRowCountFast(safeYm, spec) : 0,
      canEdit: true,
      canUpload: true,
      canTemplate: true,
    };
  });

  // Also include permission summary for all STANDARD_INPUT_SPECS including dev_log
  const filePermissions: Record<string, boolean> = {};
  for (const s of STANDARD_INPUT_SPECS) {
    const mapped = getDatasetIdForUploadTarget(s.targetSubdir ? `${s.targetSubdir}/${s.canonicalName}` : s.canonicalName);
    if (mapped) filePermissions[s.id] = canUserEditDataset(user, mapped);
  }
  filePermissions['mp_mf1'] = canUserEditDataset(user, 'mp_mf1');
  filePermissions['mp_mf2'] = canUserEditDataset(user, 'mp_mf2');
  filePermissions['mp_mf3'] = canUserEditDataset(user, 'mp_mf3');
  filePermissions['mp_mc'] = canUserEditDataset(user, 'mp_mc');

  return {
    period_ym: safeYm,
    can_bulk_upload: canUserBulkUploadFolder(user),
    file_permissions: filePermissions,
    datasets,
    master_parts: masterParts,
  };
}

function getAllDaysInMonth(ym: string): string[] {
  const [yStr, mStr] = ym.split('-');
  const y = parseInt(yStr, 10);
  const m = parseInt(mStr, 10);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const days: string[] = [];
  for (let d = 1; d <= lastDay; d++) {
    days.push(`${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
  }
  return days;
}

export function readDatasetForPeriod(periodYm: string, datasetId: string, requestedSheet?: string) {
  const safeYm = normalizePeriodYm(periodYm);
  const spec = getDatasetSpec(datasetId);
  if (!spec) throw new Error(`Unknown dataset id: ${datasetId}`);
  const masterParts = getMasterPartsCatalog(safeYm);
  const linesFromMaster = Array.from(new Set(masterParts.map((p) => p.line).filter(Boolean)));
  const mfs = ['MF1', 'MF2', 'MF3', 'Machining'];

  let columns: DatasetColumnSpec[] = [];
  let rows: Record<string, any>[] = [];
  let sheetNames: string[] = [];
  let activeSheet = '';
  let extraMeta: Record<string, any> = {};

  if (spec.id === 'master') {
    columns = [
      { key: 'Part #', label: 'Part #', type: 'text', required: true },
      { key: 'Description', label: 'Description', type: 'text', required: true },
      { key: 'Line', label: 'Line', type: 'text', required: true },
      { key: 'Minifactory', label: 'Mini Factory', type: 'select', options: mfs, required: true },
    ];
    const { resolved } = safeResolveInPeriod(safeYm, spec.relDest);
    if (fs.existsSync(resolved)) {
      const { aoa } = readSheetAoa(resolved);
      const hdr = (aoa[0] || []).map((h) => cleanStr(h).toLowerCase());
      const iP = hdr.findIndex((h) => h.includes('part') || h.includes('material'));
      const iD = hdr.findIndex((h) => h.includes('desc') || h.includes('name'));
      const iL = hdr.findIndex((h) => h.includes('line'));
      const iM = hdr.findIndex((h) => h.includes('mini') || h === 'mf');
      for (let i = 1; i < aoa.length; i++) {
        const r = aoa[i] || [];
        const p = cleanStr(r[iP >= 0 ? iP : 0]).replace(/\.0$/, '');
        if (!p) continue;
        rows.push({
          'Part #': p,
          Description: cleanStr(r[iD >= 0 ? iD : 1]),
          Line: cleanStr(r[iL >= 0 ? iL : 2]),
          Minifactory: cleanStr(r[iM >= 0 ? iM : 3]) || 'MF1',
        });
      }
    }
  } else if (spec.id === 'calendar') {
    columns = [
      { key: 'Date', label: 'Date', type: 'date', required: true },
      { key: 'Is_Working', label: 'Working (1/0)', type: 'select', options: ['1', '0'], required: true },
      { key: 'Week no', label: 'Week No', type: 'select', options: ['WK01', 'WK02', 'WK03', 'WK04', 'WK05', 'WK06'], required: true },
    ];
    const { resolved } = safeResolveInPeriod(safeYm, spec.relDest);
    if (fs.existsSync(resolved)) {
      const { aoa } = readSheetAoa(resolved);
      for (let i = 1; i < aoa.length; i++) {
        const r = aoa[i] || [];
        const d = normalizeDateIso(r[0]);
        if (!d) continue;
        rows.push({
          Date: d,
          Is_Working: String(toNum(r[1], 1) > 0 ? 1 : 0),
          'Week no': cleanStr(r[2]) || 'WK01',
        });
      }
    }
  } else if (spec.id === 'demand') {
    const planLabel = `${formatMonthColLabel(safeYm).slice(0, 3)} Production plan`;
    columns = [
      { key: 'Part #', label: 'Part # (Master)', type: 'part_lookup', required: true },
      { key: 'Products', label: 'Product Name', type: 'text', required: true },
      { key: 'Mini Factory', label: 'Mini Factory', type: 'select', options: mfs, required: true },
      { key: planLabel, label: planLabel, type: 'number', required: true },
      { key: 'Target 100%', label: 'Target 100%', type: 'number', required: true },
    ];
    extraMeta.planCol = planLabel;
    const { resolved } = safeResolveInPeriod(safeYm, spec.relDest);
    if (fs.existsSync(resolved)) {
      const { aoa } = readSheetAoa(resolved);
      const hdr = (aoa[0] || []).map((h) => cleanStr(h).toLowerCase());
      const iP = hdr.findIndex((h) => h.includes('part'));
      const iN = hdr.findIndex((h) => h.includes('product') || h.includes('desc') || h.includes('name'));
      const iM = hdr.findIndex((h) => h.includes('mini') || h === 'mf');
      const iPlan = hdr.findIndex((h) => h.includes('plan'));
      const iTgt = hdr.findIndex((h) => h.includes('target'));
      for (let i = 1; i < aoa.length; i++) {
        const r = aoa[i] || [];
        const p = cleanStr(r[iP >= 0 ? iP : 0]).replace(/\.0$/, '');
        if (!p) continue;
        rows.push({
          'Part #': p,
          Products: cleanStr(r[iN >= 0 ? iN : 1]),
          'Mini Factory': cleanStr(r[iM >= 0 ? iM : 2]),
          [planLabel]: toNum(r[iPlan >= 0 ? iPlan : 3], 0),
          'Target 100%': toNum(r[iTgt >= 0 ? iTgt : 4], 0),
        });
      }
    }
  } else if (spec.id === 'price') {
    columns = [
      { key: 'Part #', label: 'Part # (Master)', type: 'part_lookup', required: true },
      { key: 'Product name', label: 'Product Name', type: 'text', required: true },
      { key: 'Sales price / Unit', label: 'Sales Price / Unit (INR)', type: 'number', required: true },
    ];
    const { resolved } = safeResolveInPeriod(safeYm, spec.relDest);
    if (fs.existsSync(resolved)) {
      const { aoa } = readSheetAoa(resolved);
      for (let i = 1; i < aoa.length; i++) {
        const r = aoa[i] || [];
        const p = cleanStr(r[0]).replace(/\.0$/, '');
        if (!p) continue;
        rows.push({
          'Part #': p,
          'Product name': cleanStr(r[1]),
          'Sales price / Unit': toNum(r[2], 0),
        });
      }
    }
  } else if (spec.id === 'exchange') {
    columns = [
      { key: 'Currency', label: 'Currency', type: 'text', required: true },
      { key: 'Rate_INR', label: 'Rate (INR)', type: 'number', required: true },
    ];
    const { resolved } = safeResolveInPeriod(safeYm, spec.relDest);
    if (fs.existsSync(resolved)) {
      const { aoa } = readSheetAoa(resolved);
      for (let i = 1; i < aoa.length; i++) {
        const r = aoa[i] || [];
        const cur = cleanStr(r[0]).toUpperCase();
        if (!cur) continue;
        rows.push({ Currency: cur, Rate_INR: toNum(r[1], 0) });
      }
    }
  } else if (spec.id === 'crm') {
    columns = [
      { key: 'Part no.', label: 'Part # (Master)', type: 'part_lookup', required: false },
      { key: 'Description', label: 'Description', type: 'text' },
      { key: 'Prodn/ shift', label: 'Row Type', type: 'select', options: ['Plan', 'Act'], required: true },
      { key: 'WK01', label: 'WK01', type: 'number' },
      { key: 'WK02', label: 'WK02', type: 'number' },
      { key: 'WK03', label: 'WK03', type: 'number' },
      { key: 'WK04', label: 'WK04', type: 'number' },
      { key: 'WK05', label: 'WK05', type: 'number' },
    ];
    const { resolved } = safeResolveInPeriod(safeYm, spec.relDest);
    if (fs.existsSync(resolved)) {
      const parsed = readSheetAoa(resolved, requestedSheet);
      sheetNames = parsed.sheetNames;
      activeSheet = parsed.activeSheet;
      const aoa = parsed.aoa;
      const hdr = (aoa[0] || []).map((h) => cleanStr(h));
      const wkCols = hdr.filter((h) => /^wk\s*\d+/i.test(h));
      if (wkCols.length > 0) {
        columns = [
          { key: 'Part no.', label: 'Part # (Master)', type: 'part_lookup' },
          { key: 'Description', label: 'Description', type: 'text' },
          { key: 'Prodn/ shift', label: 'Row Type', type: 'select', options: ['Plan', 'Act'], required: true },
          ...wkCols.map((wk) => ({ key: wk, label: wk, type: 'number' as const })),
        ];
      }
      for (let i = 1; i < aoa.length; i++) {
        const r = aoa[i] || [];
        if (r.every((c) => cleanStr(c) === '')) continue;
        const obj: Record<string, any> = {
          'Part no.': cleanStr(r[0]).replace(/\.0$/, ''),
          Description: cleanStr(r[1]),
          'Prodn/ shift': cleanStr(r[2]) || 'Plan',
        };
        const useWks = wkCols.length > 0 ? wkCols : ['WK01', 'WK02', 'WK03', 'WK04', 'WK05'];
        useWks.forEach((wk, idx) => {
          const ci = hdr.findIndex((h) => h.toLowerCase() === wk.toLowerCase());
          obj[wk] = toNum(r[ci >= 0 ? ci : 3 + idx], 0);
        });
        rows.push(obj);
      }
    } else {
      sheetNames = linesFromMaster.length ? linesFromMaster : ['CWA Assembly Line 1'];
      activeSheet = requestedSheet && sheetNames.includes(requestedSheet) ? requestedSheet : sheetNames[0];
    }
  } else if (spec.id === 'manpower_req') {
    const prevLbl = formatMonthColLabel(prevMonthYm(safeYm));
    const curLbl = formatMonthColLabel(safeYm);
    const { resolved } = safeResolveInPeriod(safeYm, spec.relDest);
    let colA = prevLbl;
    let colB = curLbl;
    if (fs.existsSync(resolved)) {
      const { aoa } = readSheetAoa(resolved);
      const hdrRowIdx = aoa.findIndex((r) => (r || []).some((c) => cleanStr(c).toLowerCase().includes('mini factory')));
      if (hdrRowIdx >= 0) {
        const hdr = aoa[hdrRowIdx];
        colA = cleanStr(hdr[1]) || prevLbl;
        colB = cleanStr(hdr[2]) || curLbl;
        for (let i = hdrRowIdx + 1; i < aoa.length; i++) {
          const r = aoa[i] || [];
          const unit = cleanStr(r[0]);
          if (!unit) continue;
          rows.push({
            'Mini Factory': unit,
            [colA]: toNum(r[1], 0),
            [colB]: toNum(r[2], 0),
          });
        }
      }
    }
    if (rows.length === 0) {
      rows = mfs.map((u) => ({ 'Mini Factory': u, [colA]: 0, [colB]: 0 }));
    }
    columns = [
      { key: 'Mini Factory', label: 'Mini Factory', type: 'select', options: mfs, required: true },
      { key: colA, label: colA, type: 'number', required: true },
      { key: colB, label: colB, type: 'number', required: true },
    ];
    extraMeta.titleRow = `MANPOWER REQUIREMENT PLAN — ${safeYm.slice(0, 4)}`;
  } else if (spec.id === 'rmpm') {
    sheetNames = spec.sheets || ['Daily_Plan', 'Additional_Critical_Parts', 'Hyundai_Stock', 'Solean_Stock'];
    activeSheet = requestedSheet && sheetNames.includes(requestedSheet) ? requestedSheet : 'Daily_Plan';
    const { resolved } = safeResolveInPeriod(safeYm, spec.relDest);
    const hasFile = fs.existsSync(resolved);
    const parsed = hasFile ? readSheetAoa(resolved, activeSheet) : null;
    if (parsed && parsed.sheetNames.length) {
      sheetNames = parsed.sheetNames;
      if (!sheetNames.includes(activeSheet)) activeSheet = sheetNames[0];
    }
    const aoa = parsed?.aoa || [];
    if (activeSheet === 'Daily_Plan') {
      const hdr = aoa.length ? (aoa[0] || []).map((h) => normalizeDateIso(h) || cleanStr(h)) : [];
      const fixedCols: DatasetColumnSpec[] = [
        { key: 'Sr. No', label: 'Sr.', type: 'number' },
        { key: 'Part Number', label: 'Part No.', type: 'text', required: true },
        { key: 'Part Description', label: 'Description', type: 'text', required: true },
        { key: 'Supplier', label: 'Supplier', type: 'text' },
        { key: 'Project', label: 'Project', type: 'text' },
        { key: 'Month Commitment', label: 'Commitment', type: 'number' },
        { key: 'Plant Stock', label: 'Plant Stock', type: 'number' },
        { key: 'Stock / Sub-Note', label: 'Stock Note', type: 'text' },
        { key: 'Remark', label: 'Status/Remark', type: 'text' },
        { key: 'Reason', label: 'Reason', type: 'text' },
        { key: 'Action Plan', label: 'Action Plan', type: 'text' },
        { key: 'Responsible / Support', label: 'Responsible', type: 'text' },
      ];
      const dateCols = hdr.filter((h) => /^\d{4}-\d{2}-\d{2}$/.test(h));
      const useDates = dateCols.length > 0 ? dateCols : getAllDaysInMonth(safeYm).slice(0, 10);
      columns = [...fixedCols, ...useDates.map((d) => ({ key: d, label: d.slice(5), type: 'number' as const }))];
      for (let i = 1; i < aoa.length; i++) {
        const r = aoa[i] || [];
        if (r.every((c) => cleanStr(c) === '')) continue;
        const obj: Record<string, any> = {};
        fixedCols.forEach((fc, ci) => {
          obj[fc.key] = fc.type === 'number' ? toNum(r[ci], 0) : cleanStr(r[ci]);
        });
        useDates.forEach((d) => {
          const di = hdr.indexOf(d);
          obj[d] = di >= 0 ? toNum(r[di], 0) : 0;
        });
        rows.push(obj);
      }
    } else if (activeSheet === 'Additional_Critical_Parts') {
      columns = [
        { key: 'Part Number', label: 'Part Number', type: 'text', required: true },
        { key: 'Part Description', label: 'Part Description', type: 'text', required: true },
        { key: 'Supplier', label: 'Supplier', type: 'text' },
        { key: 'Current Stock', label: 'Current Stock', type: 'number' },
        { key: 'ETA / Supply Status & Remarks', label: 'ETA / Remarks', type: 'text' },
        { key: 'Status', label: 'Status', type: 'select', options: ['Green', 'Yellow', 'Red', 'Critical', 'OK'] },
      ];
      const startIdx = aoa.findIndex((r) => (r || []).some((c) => cleanStr(c).toLowerCase().includes('part number')));
      for (let i = (startIdx >= 0 ? startIdx + 1 : 1); i < aoa.length; i++) {
        const r = aoa[i] || [];
        if (r.every((c) => cleanStr(c) === '')) continue;
        rows.push({
          'Part Number': cleanStr(r[0]),
          'Part Description': cleanStr(r[1]),
          Supplier: cleanStr(r[2]),
          'Current Stock': toNum(r[3], 0),
          'ETA / Supply Status & Remarks': cleanStr(r[4]),
          Status: cleanStr(r[5]) || 'Yellow',
        });
      }
    } else if (activeSheet === 'Hyundai_Stock') {
      columns = [
        { key: 'Project / Customer', label: 'Project / Customer', type: 'text', required: true },
        { key: 'HMI / Hitro Stock', label: 'HMI / Hitro Stock', type: 'number' },
        { key: 'Transit Stock', label: 'Transit Stock', type: 'number' },
        { key: 'Daily Requirement', label: 'Daily Requirement', type: 'number' },
      ];
      const startIdx = aoa.findIndex((r) => (r || []).some((c) => cleanStr(c).toLowerCase().includes('project')));
      for (let i = (startIdx >= 0 ? startIdx + 1 : 1); i < aoa.length; i++) {
        const r = aoa[i] || [];
        if (r.every((c) => cleanStr(c) === '')) continue;
        rows.push({
          'Project / Customer': cleanStr(r[0]),
          'HMI / Hitro Stock': toNum(r[1], 0),
          'Transit Stock': toNum(r[2], 0),
          'Daily Requirement': toNum(r[3], 0),
        });
      }
    } else if (activeSheet === 'Solean_Stock') {
      columns = [
        { key: 'Supplier', label: 'Supplier', type: 'text', required: true },
        { key: 'Part / Item', label: 'Part / Item', type: 'text', required: true },
        { key: 'Stock at Solean', label: 'Stock at Solean', type: 'number' },
        { key: 'Monthly Receipt', label: 'Monthly Receipt', type: 'number' },
        { key: 'Remarks', label: 'Remarks', type: 'text' },
      ];
      const startIdx = aoa.findIndex((r) => (r || []).some((c) => cleanStr(c).toLowerCase().includes('supplier')));
      for (let i = (startIdx >= 0 ? startIdx + 1 : 1); i < aoa.length; i++) {
        const r = aoa[i] || [];
        if (r.every((c) => cleanStr(c) === '')) continue;
        rows.push({
          Supplier: cleanStr(r[0]),
          'Part / Item': cleanStr(r[1]),
          'Stock at Solean': toNum(r[2], 0),
          'Monthly Receipt': toNum(r[3], 0),
          Remarks: cleanStr(r[4]),
        });
      }
    }
  } else if (spec.id === 'prod_plan') {
    columns = [
      { key: 'date', label: 'Date', type: 'date', required: true },
      { key: 'part', label: 'Part # (Master)', type: 'part_lookup', required: true },
      { key: 'name', label: 'Product Name', type: 'text', required: true },
      { key: 'mf', label: 'Mini Factory', type: 'select', options: mfs, required: true },
      { key: 'line', label: 'Line', type: 'text', required: true },
      { key: 'shift_a', label: 'Shift A', type: 'number' },
      { key: 'shift_b', label: 'Shift B', type: 'number' },
      { key: 'shift_c', label: 'Shift C', type: 'number' },
      { key: 'plan_qty', label: 'Total', type: 'readonly' },
    ];
    rows = loadMergedProductionPlanRows(safeYm).map((r) => ({
      date: r.date,
      part: r.part,
      name: r.name,
      mf: r.mf,
      line: r.line,
      shift_a: r.shift_a,
      shift_b: r.shift_b,
      shift_c: r.shift_c,
      plan_qty: r.shift_a + r.shift_b + r.shift_c,
    }));
  } else if (spec.id === 'mb51') {
    columns = [
      { key: 'Posting Date', label: 'Posting Date', type: 'date', required: true },
      { key: 'Material', label: 'Material (Master)', type: 'part_lookup', required: true },
      { key: 'Material Description', label: 'Material Description', type: 'text' },
      { key: 'Movement type', label: 'MvT (101/102)', type: 'select', options: ['101', '102'], required: true },
      { key: 'Quantity in UnE', label: 'Quantity', type: 'number', required: true },
    ];
    const { resolved } = safeResolveInPeriod(safeYm, spec.relDest);
    if (fs.existsSync(resolved)) {
      const { aoa } = readSheetAoa(resolved);
      const hdr = (aoa[0] || []).map((h) => cleanStr(h).toLowerCase());
      const iD = hdr.findIndex((h) => h.includes('date'));
      const iP = hdr.findIndex((h) => h.includes('material') && !h.includes('desc'));
      const iN = hdr.findIndex((h) => h.includes('desc'));
      const iM = hdr.findIndex((h) => h.includes('movement') || h === 'mvt');
      const iQ = hdr.findIndex((h) => h.includes('qty') || h.includes('quantity'));
      for (let i = 1; i < aoa.length; i++) {
        const r = aoa[i] || [];
        const mat = cleanStr(r[iP >= 0 ? iP : 1]).replace(/\.0$/, '');
        if (!mat) continue;
        rows.push({
          'Posting Date': normalizeDateIso(r[iD >= 0 ? iD : 0]),
          Material: mat,
          'Material Description': cleanStr(r[iN >= 0 ? iN : 2]),
          'Movement type': String(Math.round(toNum(r[iM >= 0 ? iM : 3], 101))),
          'Quantity in UnE': toNum(r[iQ >= 0 ? iQ : 4], 0),
        });
      }
    }
  } else if (spec.id === 'mb52') {
    columns = [
      { key: 'Material', label: 'Material', type: 'part_lookup', required: true },
      { key: 'Unrestricted', label: 'Unrestricted Stock', type: 'number', required: true },
      { key: 'In Quality Insp.', label: 'In Quality Insp.', type: 'number' },
      { key: 'Blocked', label: 'Blocked Stock', type: 'number' },
    ];
    const { resolved } = safeResolveInPeriod(safeYm, spec.relDest);
    if (fs.existsSync(resolved)) {
      const { aoa } = readSheetAoa(resolved);
      for (let i = 1; i < aoa.length; i++) {
        const r = aoa[i] || [];
        const mat = cleanStr(r[0]).replace(/\.0$/, '');
        if (!mat) continue;
        rows.push({
          Material: mat,
          Unrestricted: toNum(r[1], 0),
          'In Quality Insp.': toNum(r[2], 0),
          Blocked: toNum(r[3], 0),
        });
      }
    }
  } else if (spec.isFolder && spec.mfScope) {
    const fInfo = findUnitAttendanceFile(safeYm, spec.mfScope);
    extraMeta.fileName = fInfo.fileName;
    let dateCols: string[] = [];
    if (fInfo.full && fs.existsSync(fInfo.full)) {
      const { aoa } = readSheetAoa(fInfo.full);
      const hdr = (aoa[0] || []).map((h) => normalizeDateIso(h) || cleanStr(h));
      dateCols = hdr.filter((h) => /^\d{4}-\d{2}-\d{2}$/.test(h));
      for (let i = 1; i < aoa.length; i++) {
        const r = aoa[i] || [];
        const empNo = cleanStr(r[1]);
        const empName = cleanStr(r[2]);
        if (!empNo && !empName) continue;
        const obj: Record<string, any> = {
          'S.No': toNum(r[0], i),
          'Emp. No.': empNo,
          'Employee Name': empName,
          Category: cleanStr(r[3]) || 'On-Roll',
        };
        dateCols.forEach((d) => {
          const ci = hdr.indexOf(d);
          obj[d] = ci >= 0 ? cleanStr(r[ci]) : '';
        });
        rows.push(obj);
      }
    }
    if (dateCols.length === 0) {
      dateCols = getAllDaysInMonth(safeYm).slice(0, 7);
    }
    extraMeta.dateCols = dateCols;
    columns = [
      { key: 'S.No', label: 'S.No', type: 'number' },
      { key: 'Emp. No.', label: 'Emp. No.', type: 'text', required: true },
      { key: 'Employee Name', label: 'Employee Name', type: 'text', required: true },
      { key: 'Category', label: 'Category', type: 'select', options: ['On-Roll', 'Contract', 'Trainee', 'Apprentice'] },
      ...dateCols.map((d) => ({
        key: d,
        label: d.slice(5),
        type: 'select' as const,
        options: ['', '1', '2', '3', 'A', 'WO', 'L', 'HD', 'CO'],
      })),
    ];
  }

  return {
    period_ym: safeYm,
    id: spec.id,
    code: spec.code,
    title: spec.title,
    fileName: spec.fileName,
    category: spec.category,
    frequencyLabel: spec.frequencyLabel,
    editableMonthlyNote: Boolean(spec.editableMonthlyNote),
    columns,
    rows,
    sheetNames,
    activeSheet,
    masterParts,
    extraMeta,
  };
}

export function writeDatasetForPeriod(
  periodYm: string,
  datasetId: string,
  inputRows: Record<string, any>[],
  options: { sheet?: string; dateCols?: string[]; mode?: 'replace' | 'upsert' } = {}
): { savedCount: number; filePath: string; crmRollover?: any } {
  const safeYm = normalizePeriodYm(periodYm);
  const spec = getDatasetSpec(datasetId);
  if (!spec) throw new Error(`Unknown dataset id: ${datasetId}`);
  const rows = Array.isArray(inputRows) ? inputRows : [];

  if (spec.id === 'master') {
    const { resolved } = safeResolveInPeriod(safeYm, spec.relDest);
    ensureDir(path.dirname(resolved));
    const aoa: any[][] = [['Part #', 'Description', 'Line', 'Minifactory']];
    let saved = 0;
    for (const r of rows) {
      const part = cleanStr(r['Part #']).replace(/\.0$/, '');
      if (!part) continue;
      aoa.push([part, cleanStr(r['Description']), cleanStr(r['Line']), cleanStr(r['Minifactory']) || 'MF1']);
      saved++;
    }
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Master');
    XLSX.writeFile(wb, resolved);
    computeAndStoreCrmRollover(safeYm);
    return { savedCount: saved, filePath: resolved };
  }

  if (spec.id === 'calendar') {
    const { resolved } = safeResolveInPeriod(safeYm, spec.relDest);
    ensureDir(path.dirname(resolved));
    const aoa: any[][] = [['Date', 'Is_Working', 'Week no']];
    let saved = 0;
    for (const r of rows) {
      const d = normalizeDateIso(r['Date']);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
      aoa.push([d, toNum(r['Is_Working'], 1) > 0 ? 1 : 0, cleanStr(r['Week no']) || 'WK01']);
      saved++;
    }
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Calendar');
    XLSX.writeFile(wb, resolved);
    const rr = computeAndStoreCrmRollover(safeYm, undefined, 'AUTO_CALENDAR_UPDATE');
    return { savedCount: saved, filePath: resolved, crmRollover: rr?.meta || null };
  }

  if (spec.id === 'demand') {
    const { resolved } = safeResolveInPeriod(safeYm, spec.relDest);
    ensureDir(path.dirname(resolved));
    const planLabel = `${formatMonthColLabel(safeYm).slice(0, 3)} Production plan`;
    const aoa: any[][] = [['Part #', 'Products', 'Mini Factory', planLabel, 'Target 100%']];
    let saved = 0;
    for (const r of rows) {
      const part = cleanStr(r['Part #']).replace(/\.0$/, '');
      if (!part) continue;
      const planKey = Object.keys(r).find((k) => k.toLowerCase().includes('plan')) || planLabel;
      aoa.push([part, cleanStr(r['Products']), cleanStr(r['Mini Factory']), toNum(r[planKey], 0), toNum(r['Target 100%'], 0)]);
      saved++;
    }
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Demand');
    XLSX.writeFile(wb, resolved);
    return { savedCount: saved, filePath: resolved };
  }

  if (spec.id === 'price') {
    const { resolved } = safeResolveInPeriod(safeYm, spec.relDest);
    ensureDir(path.dirname(resolved));
    const aoa: any[][] = [['Part #', 'Product name', 'Sales price / Unit']];
    let saved = 0;
    for (const r of rows) {
      const part = cleanStr(r['Part #']).replace(/\.0$/, '');
      if (!part) continue;
      aoa.push([part, cleanStr(r['Product name']), toNum(r['Sales price / Unit'], 0)]);
      saved++;
    }
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Price');
    XLSX.writeFile(wb, resolved);
    return { savedCount: saved, filePath: resolved };
  }

  if (spec.id === 'exchange') {
    const { resolved } = safeResolveInPeriod(safeYm, spec.relDest);
    ensureDir(path.dirname(resolved));
    const aoa: any[][] = [['Currency', 'Rate_INR']];
    let saved = 0;
    for (const r of rows) {
      const cur = cleanStr(r['Currency']).toUpperCase();
      if (!cur) continue;
      aoa.push([cur, toNum(r['Rate_INR'], 0)]);
      saved++;
    }
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Exchange_Rate');
    XLSX.writeFile(wb, resolved);
    return { savedCount: saved, filePath: resolved };
  }

  if (spec.id === 'crm') {
    const { resolved } = safeResolveInPeriod(safeYm, spec.relDest);
    ensureDir(path.dirname(resolved));
    const wb = fs.existsSync(resolved) ? XLSX.readFile(resolved) : XLSX.utils.book_new();
    const targetSheet = cleanStr(options.sheet) || wb.SheetNames[0] || 'CWA Assembly Line 1';
    const wkCols = rows.length
      ? Object.keys(rows[0]).filter((k) => /^wk\s*\d+/i.test(k))
      : ['WK01', 'WK02', 'WK03', 'WK04', 'WK05'];
    const useWks = wkCols.length > 0 ? wkCols : ['WK01', 'WK02', 'WK03', 'WK04', 'WK05'];
    const aoa: any[][] = [['Part no.', 'Description', 'Prodn/ shift', ...useWks]];
    let saved = 0;
    for (const r of rows) {
      const rType = cleanStr(r['Prodn/ shift']) || 'Plan';
      aoa.push([
        cleanStr(r['Part no.']).replace(/\.0$/, ''),
        cleanStr(r['Description']),
        rType,
        ...useWks.map((wk) => toNum(r[wk], 0)),
      ]);
      saved++;
    }
    wb.Sheets[targetSheet] = XLSX.utils.aoa_to_sheet(aoa);
    if (!wb.SheetNames.includes(targetSheet)) wb.SheetNames.push(targetSheet);
    XLSX.writeFile(wb, resolved);
    const rr = computeAndStoreCrmRollover(safeYm, undefined, 'AUTO_CRM_UPLOAD');
    return { savedCount: saved, filePath: resolved, crmRollover: rr?.meta || null };
  }

  if (spec.id === 'manpower_req') {
    const { resolved } = safeResolveInPeriod(safeYm, spec.relDest);
    ensureDir(path.dirname(resolved));
    const prevLbl = formatMonthColLabel(prevMonthYm(safeYm));
    const curLbl = formatMonthColLabel(safeYm);
    const keys = rows.length ? Object.keys(rows[0]).filter((k) => k !== 'Mini Factory') : [prevLbl, curLbl];
    const colA = keys[0] || prevLbl;
    const colB = keys[1] || curLbl;
    const aoa: any[][] = [
      [`MANPOWER REQUIREMENT PLAN — ${safeYm.slice(0, 4)}`, '', ''],
      ['Mini Factory', colA, colB],
    ];
    let saved = 0;
    for (const r of rows) {
      const unit = cleanStr(r['Mini Factory']);
      if (!unit) continue;
      aoa.push([unit, toNum(r[colA], 0), toNum(r[colB], 0)]);
      saved++;
    }
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Requirement');
    XLSX.writeFile(wb, resolved);
    return { savedCount: saved, filePath: resolved };
  }

  if (spec.id === 'rmpm') {
    const { resolved } = safeResolveInPeriod(safeYm, spec.relDest);
    ensureDir(path.dirname(resolved));
    const wb = fs.existsSync(resolved) ? XLSX.readFile(resolved) : XLSX.utils.book_new();
    const targetSheet = cleanStr(options.sheet) || 'Daily_Plan';
    let aoa: any[][] = [];
    let saved = 0;
    if (targetSheet === 'Daily_Plan') {
      const fixedKeys = [
        'Sr. No', 'Part Number', 'Part Description', 'Supplier', 'Project',
        'Month Commitment', 'Plant Stock', 'Stock / Sub-Note', 'Remark', 'Reason',
        'Action Plan', 'Responsible / Support',
      ];
      const dateKeys = rows.length
        ? Object.keys(rows[0]).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k))
        : getAllDaysInMonth(safeYm).slice(0, 10);
      aoa.push([...fixedKeys, ...dateKeys]);
      rows.forEach((r, idx) => {
        if (!cleanStr(r['Part Number']) && !cleanStr(r['Part Description'])) return;
        aoa.push([
          toNum(r['Sr. No'], idx + 1),
          cleanStr(r['Part Number']),
          cleanStr(r['Part Description']),
          cleanStr(r['Supplier']),
          cleanStr(r['Project']),
          toNum(r['Month Commitment'], 0),
          toNum(r['Plant Stock'], 0),
          cleanStr(r['Stock / Sub-Note']),
          cleanStr(r['Remark']),
          cleanStr(r['Reason']),
          cleanStr(r['Action Plan']),
          cleanStr(r['Responsible / Support']),
          ...dateKeys.map((d) => toNum(r[d], 0)),
        ]);
        saved++;
      });
    } else if (targetSheet === 'Additional_Critical_Parts') {
      aoa.push(['OTHER CRITICAL RMPM PARTS MONITORING', '', '', '', '', '']);
      aoa.push([`Updated ${formatMonthColLabel(safeYm)}`, '', '', '', '', '']);
      aoa.push(['Part Number', 'Part Description', 'Supplier', 'Current Stock', 'ETA / Supply Status & Remarks', 'Status']);
      rows.forEach((r) => {
        if (!cleanStr(r['Part Number']) && !cleanStr(r['Part Description'])) return;
        aoa.push([cleanStr(r['Part Number']), cleanStr(r['Part Description']), cleanStr(r['Supplier']), toNum(r['Current Stock'], 0), cleanStr(r['ETA / Supply Status & Remarks']), cleanStr(r['Status']) || 'Yellow']);
        saved++;
      });
    } else if (targetSheet === 'Hyundai_Stock') {
      aoa.push(['HYUNDAI STOCK COVERAGE MONITORING', '', '', '']);
      aoa.push(['Threshold: <6.5d Red | 6.5-8.0d Yellow | >8.0d Green', '', '', '']);
      aoa.push(['Project / Customer', 'HMI / Hitro Stock', 'Transit Stock', 'Daily Requirement']);
      rows.forEach((r) => {
        if (!cleanStr(r['Project / Customer'])) return;
        aoa.push([cleanStr(r['Project / Customer']), toNum(r['HMI / Hitro Stock'], 0), toNum(r['Transit Stock'], 0), toNum(r['Daily Requirement'], 0)]);
        saved++;
      });
    } else if (targetSheet === 'Solean_Stock') {
      aoa.push(['SOLEAN WAREHOUSE STOCK MONITORING', '', '', '', '']);
      aoa.push([formatMonthColLabel(safeYm), '', '', '', '']);
      aoa.push(['Supplier', 'Part / Item', 'Stock at Solean', 'Monthly Receipt', 'Remarks']);
      rows.forEach((r) => {
        if (!cleanStr(r['Supplier']) && !cleanStr(r['Part / Item'])) return;
        aoa.push([cleanStr(r['Supplier']), cleanStr(r['Part / Item']), toNum(r['Stock at Solean'], 0), toNum(r['Monthly Receipt'], 0), cleanStr(r['Remarks'])]);
        saved++;
      });
    }
    wb.Sheets[targetSheet] = XLSX.utils.aoa_to_sheet(aoa);
    if (!wb.SheetNames.includes(targetSheet)) wb.SheetNames.push(targetSheet);
    XLSX.writeFile(wb, resolved);
    return { savedCount: saved, filePath: resolved };
  }

  if (spec.id === 'prod_plan') {
    const cleanRows = rows
      .filter((r) => cleanStr(r.date) && cleanStr(r.part) && cleanStr(r.mf))
      .map((r) => ({
        date: normalizeDateIso(r.date),
        mf: cleanStr(r.mf),
        line: cleanStr(r.line),
        part: cleanStr(r.part).replace(/\.0$/, ''),
        name: cleanStr(r.name),
        shift_a: Math.max(0, toNum(r.shift_a, 0)),
        shift_b: Math.max(0, toNum(r.shift_b, 0)),
        shift_c: Math.max(0, toNum(r.shift_c, 0)),
      }));

    if (options.mode === 'replace') {
      const existing = loadMergedProductionPlanRows(safeYm);
      const keepKeys = new Set(cleanRows.map((r) => `${r.date}|${r.mf.toLowerCase()}|${r.part.toLowerCase()}`));
      for (const old of existing) {
        const k = `${old.date}|${old.mf.toLowerCase()}|${old.part.toLowerCase()}`;
        if (!keepKeys.has(k)) {
          deleteDailyPlanEntryFromDb(old.date, old.mf, old.part, safeYm);
        }
      }
      saveDailyPlanEntriesToDb(cleanRows, safeYm, 'MANUAL');
      exportMergedPlanRowsToWorkbook(
        cleanRows.map((r) => ({ ...r, plan_qty: r.shift_a + r.shift_b + r.shift_c })),
        safeYm
      );
    } else {
      saveDailyPlanEntriesToDb(cleanRows, safeYm, 'MANUAL');
      syncMergedProductionPlanToExcel(safeYm);
    }
    computeAndStoreCrmRollover(safeYm);
    const { resolved } = safeResolveInPeriod(safeYm, spec.relDest);
    return { savedCount: cleanRows.length, filePath: resolved };
  }

  if (spec.id === 'mb51') {
    const { resolved } = safeResolveInPeriod(safeYm, spec.relDest);
    ensureDir(path.dirname(resolved));
    const aoa: any[][] = [['Posting Date', 'Material', 'Material Description', 'Movement type', 'Quantity in UnE']];
    let saved = 0;
    for (const r of rows) {
      const mat = cleanStr(r['Material']).replace(/\.0$/, '');
      const dt = normalizeDateIso(r['Posting Date']);
      if (!mat || !/^\d{4}-\d{2}-\d{2}$/.test(dt)) continue;
      const mvt = Math.round(toNum(r['Movement type'], 101)) === 102 ? 102 : 101;
      aoa.push([dt, mat, cleanStr(r['Material Description']), mvt, Math.abs(toNum(r['Quantity in UnE'], 0))]);
      saved++;
    }
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'MB51');
    XLSX.writeFile(wb, resolved);
    const rr = computeAndStoreCrmRollover(safeYm, undefined, 'AUTO_MB51_SAVE');
    return { savedCount: saved, filePath: resolved, crmRollover: rr?.meta || null };
  }

  if (spec.id === 'mb52') {
    const { resolved } = safeResolveInPeriod(safeYm, spec.relDest);
    ensureDir(path.dirname(resolved));
    const aoa: any[][] = [['Material', 'Unrestricted', 'In Quality Insp.', 'Blocked']];
    let saved = 0;
    for (const r of rows) {
      const mat = cleanStr(r['Material']).replace(/\.0$/, '');
      if (!mat) continue;
      aoa.push([mat, toNum(r['Unrestricted'], 0), toNum(r['In Quality Insp.'], 0), toNum(r['Blocked'], 0)]);
      saved++;
    }
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'MB52');
    XLSX.writeFile(wb, resolved);
    return { savedCount: saved, filePath: resolved };
  }

  if (spec.isFolder && spec.mfScope) {
    const fInfo = findUnitAttendanceFile(safeYm, spec.mfScope);
    const outPath = fInfo.full || fInfo.defaultPath;
    ensureDir(path.dirname(outPath));
    const detectedDates =
      Array.isArray(options.dateCols) && options.dateCols.length
        ? options.dateCols.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
        : rows.length
        ? Object.keys(rows[0]).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k))
        : getAllDaysInMonth(safeYm).slice(0, 7);
    const aoa: any[][] = [['S.No', 'Emp. No.', 'Employee Name', 'Category', ...detectedDates]];
    let saved = 0;
    rows.forEach((r, idx) => {
      const empNo = cleanStr(r['Emp. No.']);
      const empName = cleanStr(r['Employee Name']);
      if (!empNo && !empName) return;
      aoa.push([
        toNum(r['S.No'], idx + 1),
        empNo,
        empName,
        cleanStr(r['Category']) || 'On-Roll',
        ...detectedDates.map((d) => cleanStr(r[d])),
      ]);
      saved++;
    });
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Attendance');
    XLSX.writeFile(wb, outPath);
    return { savedCount: saved, filePath: outPath };
  }

  throw new Error(`Unsupported dataset: ${datasetId}`);
}

export function buildTemplateWorkbookBuffer(periodYm: string, datasetId: string): { fileName: string; buffer: Buffer } {
  const safeYm = normalizePeriodYm(periodYm);
  const spec = getDatasetSpec(datasetId);
  if (!spec) throw new Error(`Unknown dataset id: ${datasetId}`);
  const masterParts = getMasterPartsCatalog(safeYm);
  const samplePart = masterParts[0] || { part: '70010451', description: 'Sample Product', line: 'Line 1', mf: 'MF1' };
  const sampleDays = getAllDaysInMonth(safeYm).slice(0, 5);
  const wb = XLSX.utils.book_new();
  let fileName = spec.isFolder ? `${spec.mfScope}_Attendance_${formatMonthCompact(safeYm)}_Template.xlsx` : `${path.parse(spec.fileName).name}_Template.xlsx`;

  if (spec.id === 'master') {
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        ['Part #', 'Description', 'Line', 'Minifactory'],
        [samplePart.part, samplePart.description, samplePart.line, samplePart.mf],
      ]),
      'Master'
    );
  } else if (spec.id === 'calendar') {
    const aoa: any[][] = [['Date', 'Is_Working', 'Week no']];
    getAllDaysInMonth(safeYm).forEach((d, idx) => {
      const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
      aoa.push([d, dow === 0 ? 0 : 1, `WK0${Math.min(5, Math.floor(idx / 7) + 1)}`]);
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Calendar');
  } else if (spec.id === 'crm') {
    const lineName = samplePart.line || 'CWA Assembly Line 1';
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        ['Part no.', 'Description', 'Prodn/ shift', 'WK01', 'WK02', 'WK03', 'WK04', 'WK05'],
        [samplePart.part, samplePart.description, 'Plan', 2500, 3000, 3000, 2500, 1500],
        ['', '', 'Act', 0, 0, 0, 0, 0],
      ]),
      lineName.slice(0, 31)
    );
  } else if (spec.id === 'demand') {
    const planLabel = `${formatMonthColLabel(safeYm).slice(0, 3)} Production plan`;
    const rows: any[][] = [['Part #', 'Products', 'Mini Factory', planLabel, 'Target 100%']];
    (masterParts.length ? masterParts : [samplePart]).forEach((p) => {
      rows.push([p.part, p.description, p.mf, 0, 0]);
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Demand');
  } else if (spec.id === 'price') {
    const rows: any[][] = [['Part #', 'Product name', 'Sales price / Unit']];
    (masterParts.length ? masterParts : [samplePart]).forEach((p) => {
      rows.push([p.part, p.description, 0]);
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Price');
  } else if (spec.id === 'exchange') {
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        ['Currency', 'Rate_INR'],
        ['EUR', 91.5],
        ['USD', 84.2],
      ]),
      'Exchange_Rate'
    );
  } else if (spec.id === 'rmpm') {
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        ['Sr. No', 'Part Number', 'Part Description', 'Supplier', 'Project', 'Month Commitment', 'Plant Stock', 'Stock / Sub-Note', 'Remark', 'Reason', 'Action Plan', 'Responsible / Support', ...sampleDays],
        [1, '9100401', 'Sample Critical Child Part', 'Supplier Name', 'Project', 10000, 1200, 'Includes Q-Insp', 'Critical', '', '', '', ...sampleDays.map(() => 400)],
      ]),
      'Daily_Plan'
    );
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        ['OTHER CRITICAL RMPM PARTS MONITORING', '', '', '', '', ''],
        [`Updated ${formatMonthColLabel(safeYm)}`, '', '', '', '', ''],
        ['Part Number', 'Part Description', 'Supplier', 'Current Stock', 'ETA / Supply Status & Remarks', 'Status'],
      ]),
      'Additional_Critical_Parts'
    );
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        ['HYUNDAI STOCK COVERAGE MONITORING', '', '', ''],
        ['Threshold: <6.5d Red | 6.5-8.0d Yellow | >8.0d Green', '', '', ''],
        ['Project / Customer', 'HMI / Hitro Stock', 'Transit Stock', 'Daily Requirement'],
      ]),
      'Hyundai_Stock'
    );
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        ['SOLEAN WAREHOUSE STOCK MONITORING', '', '', '', ''],
        [formatMonthColLabel(safeYm), '', '', '', ''],
        ['Supplier', 'Part / Item', 'Stock at Solean', 'Monthly Receipt', 'Remarks'],
      ]),
      'Solean_Stock'
    );
  } else if (spec.id === 'manpower_req') {
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        [`MANPOWER REQUIREMENT PLAN — ${safeYm.slice(0, 4)}`, '', ''],
        ['Mini Factory', formatMonthColLabel(prevMonthYm(safeYm)), formatMonthColLabel(safeYm)],
        ['MF1', 0, 0],
        ['MF2', 0, 0],
        ['MF3', 0, 0],
        ['Machining', 0, 0],
      ]),
      'Requirement'
    );
  } else if (spec.id === 'prod_plan') {
    const groups: Record<string, MasterPartItem[]> = { MF1: [], MF2: [], MF3: [], Machining: [] };
    (masterParts.length ? masterParts : [samplePart]).forEach((p) => {
      const k = p.mf in groups ? p.mf : 'MF1';
      groups[k].push(p);
    });
    for (const mf of ['MF1', 'MF2', 'MF3', 'Machining']) {
      const aoa: any[][] = [['Date', 'Mini Factory', 'Line', 'Product Number', 'Product Name', 'A', 'B', 'C', 'Total']];
      (groups[mf].length ? groups[mf] : [{ part: '', description: '', line: '', mf }]).forEach((p) => {
        if (p.part) aoa.push([sampleDays[0], mf, p.line, p.part, p.description, 0, 0, 0, 0]);
      });
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), mf);
    }
  } else if (spec.id === 'mb51') {
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        ['Posting Date', 'Material', 'Material Description', 'Movement type', 'Quantity in UnE'],
        [sampleDays[0], samplePart.part, samplePart.description, 101, 100],
      ]),
      'MB51'
    );
  } else if (spec.id === 'mb52') {
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        ['Material', 'Unrestricted', 'In Quality Insp.', 'Blocked'],
        [samplePart.part, 500, 50, 0],
      ]),
      'MB52'
    );
  } else if (spec.isFolder && spec.mfScope) {
    const days = getAllDaysInMonth(safeYm);
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        ['S.No', 'Emp. No.', 'Employee Name', 'Category', ...days],
        [1, 'E1001', 'Sample Employee', 'On-Roll', ...days.map(() => '1')],
      ]),
      'Attendance'
    );
  }

  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  return { fileName, buffer };
}
