import fs from 'fs';
import path from 'path';
import * as XLSXNamespace from 'xlsx';
const XLSX: typeof XLSXNamespace = (XLSXNamespace as any).default || XLSXNamespace;
import {
  DEFAULT_PERIOD_YM,
  getPeriodPaths,
  formatPeriodLabel,
  getDeviationsFromDb,
  getTodayEscalationsFromDb,
  getCalloutsFromDb,
  getManpowerActionsMap,
  getDailyPlanEntriesFromDb,
  saveDailyPlanEntriesToDb,
  clearDailyPlanEntriesInDb,
  exportMergedPlanRowsToWorkbook,
  getShiftActualsFromDb,
  getWorkflowAuditLogFromDb,
  saveCrmRolloverToDb,
  getCrmRolloverFromDb,
  saveDashboardSnapshotToDb,
  getPeriodDbSummary,
  listAllPeriods,
  registerPeriodInRegistry,
  getPlantTodayIso,
} from './db.ts';
import type { SafeUser } from './auth.ts';
import { mfMatches, shiftMatches } from './auth.ts';

export const EXACT_FILES: Record<string, string[]> = {
  crm: ['CRM.xlsx', 'CRM.xls', 'CRM.xlsm'],
  prod_plan: ['Production Plan.xlsx'],
  demand: ['Demand.xlsx'],
  calendar: ['Calendar.xlsx'],
  exchange: ['Exchange Rate.xlsx'],
  master: ['Master.xlsx'],
  mb51: ['Mb51.xlsx', 'MB51.xlsx'],
  mb52: ['MB52.xlsx', 'Mb52.xlsx', 'mb52.xls', 'MB52.xls'],
  price: ['Price.xlsx'],
  rmpm: ['Critical_RMPM_Input.xlsx'],
  manpower_req: ['Manpower Requirement.xlsx', 'Manpower_Requirement.xlsx'],
};

const INVALID_MF_NAMES = new Set([
  '', 'NAN', 'NONE', 'NULL', 'UNMAPPED', 'UNMAPPED MF', 'UNASSIGNED',
  'YES', 'NO', 'TRUE', 'FALSE', '0', '1', '-', 'TOTAL', 'SUBTOTAL',
]);

export function isValidMf(mfVal: any): boolean {
  if (mfVal === null || mfVal === undefined) return false;
  const s = String(mfVal).trim();
  if (!s || INVALID_MF_NAMES.has(s.toUpperCase())) return false;
  return true;
}

export function normalizeMfShort(mfName: any): string {
  const s = String(mfName || '').trim();
  const up = s.toUpperCase();
  if (up === 'MF1' || up === 'M1' || up === 'MINI FACTORY 1') return 'M1';
  if (up === 'MF2' || up === 'M2' || up === 'MINI FACTORY 2') return 'M2';
  if (up === 'MF3' || up === 'M3' || up === 'MINI FACTORY 3') return 'M3';
  if (up.includes('MACHINING') || up === 'M/C') return 'M/C';
  return s;
}

export function resolveExactFile(directory: string, candidates: string | string[], required = true): string | null {
  const list = Array.isArray(candidates) ? candidates : [candidates];
  if (!fs.existsSync(directory)) {
    if (required) throw new Error(`Input directory not found: ${directory}`);
    return null;
  }
  const normTargets = list.map((c) => path.parse(c).name.trim().toLowerCase());
  const files = fs.readdirSync(directory);
  for (const fname of files) {
    if (fname.startsWith('~$')) continue;
    const parsed = path.parse(fname);
    const ext = parsed.ext.toLowerCase();
    if (['.xlsx', '.xls', '.xlsm'].includes(ext) && normTargets.includes(parsed.name.trim().toLowerCase())) {
      return path.join(directory, fname);
    }
  }
  if (required) {
    throw new Error(`Required input file ${JSON.stringify(list)} not found in ${directory}`);
  }
  return null;
}

export function findCol(headers: string[], candidates: string[], required = false, fileLabel = ''): string | null {
  const normMap: Record<string, string> = {};
  for (const h of headers) {
    const key = String(h).replace(/\s+/g, ' ').trim().toLowerCase();
    normMap[key] = h;
  }
  for (const cand of candidates) {
    const key = cand.replace(/\s+/g, ' ').trim().toLowerCase();
    if (key in normMap) return normMap[key];
  }
  for (const cand of candidates) {
    const key = cand.replace(/\s+/g, ' ').trim().toLowerCase();
    for (const [normCol, origCol] of Object.entries(normMap)) {
      if (normCol.includes(key)) return origCol;
    }
  }
  if (required) {
    throw new Error(`Missing column ${JSON.stringify(candidates)} in ${fileLabel}. Actual columns: ${JSON.stringify(headers)}`);
  }
  return null;
}

export function cleanPartNo(val: any): string {
  if (val === null || val === undefined) return '';
  let s = String(val).trim().replace(/\n/g, ' ');
  if (s.endsWith('.0') && s.indexOf('.') === s.length - 2) {
    s = s.slice(0, -2);
  }
  s = s.replace(/^0+(?=[1-9])/, '');
  if (['nan', 'none', 'nat', '', 'part no.', 'part no', 'total', 'sub total', 'subtotal', 'product number', 'yes', 'no'].includes(s.toLowerCase())) {
    return '';
  }
  return s;
}

export function toFloat(val: any): number {
  if (val === null || val === undefined || val === '') return 0.0;
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0.0;
  const s = String(val).replace(/,/g, '').replace(/%/g, '').trim();
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : 0.0;
}

export function cleanStr(val: any): string {
  if (val === null || val === undefined) return '';
  const s = String(val).trim();
  if (['nan', 'none', 'nat'].includes(s.toLowerCase())) return '';
  return s;
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function parseExcelDateToIso(val: any): string {
  if (val === null || val === undefined || val === '') return '';
  if (val instanceof Date && !isNaN(val.getTime())) {
    return val.toISOString().slice(0, 10);
  }
  if (typeof val === 'number' && val > 20000 && val < 90000) {
    const parsed = XLSX.SSF.parse_date_code(val);
    if (parsed && parsed.y >= 2000) {
      return `${parsed.y}-${String(parsed.m).padStart(2, '0')}-${String(parsed.d).padStart(2, '0')}`;
    }
  }
  const s = String(val).trim();
  if (!s) return '';
  // ISO YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
  }
  // DD-MM-YYYY or DD/MM/YYYY
  const dmyMatch = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (dmyMatch) {
    return `${dmyMatch[3]}-${dmyMatch[2].padStart(2, '0')}-${dmyMatch[1].padStart(2, '0')}`;
  }
  // DD-MMM-YYYY or DD-MMM-YY
  const dMonMatch = s.match(/^(\d{1,2})[-/\s]([A-Za-z]{3})[-/\s](\d{2,4})/);
  if (dMonMatch) {
    const mIdx = MONTHS_SHORT.findIndex((m) => m.toLowerCase() === dMonMatch[2].toLowerCase());
    if (mIdx >= 0) {
      const yr = dMonMatch[3].length === 2 ? `20${dMonMatch[3]}` : dMonMatch[3];
      return `${yr}-${String(mIdx + 1).padStart(2, '0')}-${dMonMatch[1].padStart(2, '0')}`;
    }
  }
  const d = new Date(s);
  if (!isNaN(d.getTime()) && d.getFullYear() >= 2000) {
    return d.toISOString().slice(0, 10);
  }
  return '';
}

export function formatIsoToDisplay(iso: string): string {
  if (!iso || iso.length < 10) return iso;
  const [y, m, d] = iso.split('-').map((n) => parseInt(n, 10));
  return `${String(d).padStart(2, '0')}-${MONTHS_SHORT[m - 1] || 'Dec'}-${y}`;
}

export function formatIsoToShort(iso: string, padDay = true): string {
  if (!iso || iso.length < 10) return iso;
  const [, m, d] = iso.split('-').map((n) => parseInt(n, 10));
  const dStr = padDay ? String(d).padStart(2, '0') : String(d);
  return `${dStr}-${MONTHS_SHORT[m - 1] || 'Dec'}`;
}

export function getIsoWeekday(iso: string): string {
  if (!iso || iso.length < 10) return 'Mon';
  const [y, m, d] = iso.split('-').map((n) => parseInt(n, 10));
  const dt = new Date(Date.UTC(y, m - 1, d));
  return WEEKDAYS_SHORT[dt.getUTCDay()] || 'Mon';
}

function sheetToAoa(ws: XLSXNamespace.WorkSheet): any[][] {
  return XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, defval: null, raw: true });
}

function aoaToObjects(aoa: any[][], headerRowIdx: number): { headers: string[]; rows: Record<string, any>[] } {
  if (!aoa || headerRowIdx >= aoa.length) return { headers: [], rows: [] };
  const rawHeaders = aoa[headerRowIdx] || [];
  const headers: string[] = rawHeaders.map((h, i) => {
    if (h === null || h === undefined || String(h).trim() === '') return `Unnamed_${i}`;
    if (typeof h === 'number' && h > 20000 && h < 90000) {
      const iso = parseExcelDateToIso(h);
      if (iso) return iso;
    }
    return String(h).trim();
  });

  const rows: Record<string, any>[] = [];
  for (let r = headerRowIdx + 1; r < aoa.length; r++) {
    const rowArr = aoa[r] || [];
    if (rowArr.every((v) => v === null || v === undefined || String(v).trim() === '')) continue;
    const obj: Record<string, any> = {};
    headers.forEach((h, cIdx) => {
      obj[h] = rowArr[cIdx];
    });
    rows.push(obj);
  }
  return { headers, rows };
}

function readExcelSmartHeader(filepath: string, expectedKeywords: string[], maxScanRows = 30) {
  const wb = XLSX.readFile(filepath);
  const expectedNorm = expectedKeywords.map((k) => k.replace(/\s+/g, ' ').trim().toLowerCase());
  for (const sheet of wb.SheetNames) {
    const aoa = sheetToAoa(wb.Sheets[sheet]);
    const limit = Math.min(maxScanRows, aoa.length);
    for (let r = 0; r < limit; r++) {
      const rowVals = (aoa[r] || [])
        .filter((v) => v !== null && v !== undefined)
        .map((v) => String(v).replace(/\s+/g, ' ').trim().toLowerCase());
      const matches = expectedNorm.filter((kw) => rowVals.some((rv) => rv === kw || rv.includes(kw))).length;
      if (matches >= 2) {
        return aoaToObjects(aoa, r);
      }
    }
  }
  const firstSheet = wb.Sheets[wb.SheetNames[0]];
  return aoaToObjects(sheetToAoa(firstSheet), 0);
}

// ============================================================================
// CRM.txt STANDALONE ROLLOVER ENGINE + CRM_Weekly_Rollover_Plan.xlsx GENERATOR
// ============================================================================
function findCrmHeaderAndCols(aoa: any[][]) {
  const limit = Math.min(20, aoa.length);
  for (let rIdx = 0; rIdx < limit; rIdx++) {
    const rowStrs = (aoa[rIdx] || []).map((v) =>
      v !== null && v !== undefined ? String(v).replace(/\s+/g, ' ').trim().toLowerCase() : ''
    );
    if (rowStrs.some((c) => c.includes('part no')) && rowStrs.some((c) => c.includes('description'))) {
      const partCol = rowStrs.findIndex((c) => c.includes('part no'));
      const descCol = rowStrs.findIndex((c) => c.includes('description'));

      let rowTypeCol: number | null = null;
      for (const checkR of [rIdx, rIdx + 1]) {
        if (checkR < aoa.length) {
          const chkStrs = (aoa[checkR] || []).map((v) =>
            v !== null && v !== undefined ? String(v).replace(/\s+/g, ' ').trim().toLowerCase() : ''
          );
          const idx = chkStrs.findIndex(
            (c) => c.includes('prodn/ shift') || c.includes('prodn/shift') || (c.includes('prodn') && c.includes('shift'))
          );
          if (idx >= 0) {
            rowTypeCol = idx;
            break;
          }
        }
      }

      const wkCols: Record<number, number> = {};
      for (const checkR of [rIdx, rIdx + 1]) {
        if (checkR < aoa.length) {
          const chkStrs = (aoa[checkR] || []).map((v) =>
            v !== null && v !== undefined ? String(v).replace(/\s+/g, ' ').trim().toLowerCase() : ''
          );
          for (let wNum = 1; wNum <= 6; wNum++) {
            const wkPrefix = `wk0${wNum}`;
            for (let cI = 0; cI < chkStrs.length; cI++) {
              if (chkStrs[cI].startsWith(wkPrefix) && !(wNum in wkCols)) {
                wkCols[wNum] = cI;
                break;
              }
            }
          }
        }
        if (Object.keys(wkCols).length > 0) break;
      }

      if (rowTypeCol === null && 1 in wkCols && wkCols[1] > 0) {
        rowTypeCol = wkCols[1] - 1;
      }

      return { hdrIdx: rIdx, partCol, descCol, rowTypeCol, wkCols };
    }
  }
  return { hdrIdx: null, partCol: null, descCol: null, rowTypeCol: null, wkCols: {} as Record<number, number> };
}

export function computeAndStoreCrmRollover(
  periodYm = DEFAULT_PERIOD_YM,
  refDateIso?: string,
  triggerSource: 'AUTO_MB51_UPLOAD' | 'AUTO_MB51_SAVE' | 'AUTO_CALENDAR_UPDATE' | 'AUTO_CRM_UPLOAD' | 'AUTO_PLAN_UPDATE' | 'MANUAL' | 'SYSTEM' = 'SYSTEM'
) {
  const { periodYm: safeYm, periodDir } = getPeriodPaths(periodYm);
  const fCrm = resolveExactFile(periodDir, EXACT_FILES.crm, false);
  const fCal = resolveExactFile(periodDir, EXACT_FILES.calendar, false);
  const fMb51 = resolveExactFile(periodDir, EXACT_FILES.mb51, false);
  if (!fCrm || !fCal || !fMb51) return null;

  const calRecords = loadCalendarRecords(fCal).records;
  if (!calRecords.length) return null;

  const tzCfg = loadTzConfigFromCalendar(fCal);
  const { records: mb51RowsAll } = loadMb51Records(fMb51, tzCfg);
  const validDates = Array.from(new Set(mb51RowsAll.map((m) => m.date).filter(Boolean))).sort();
  const todayIso = refDateIso || (validDates.length ? validDates[validDates.length - 1] : calRecords[0].date);
  const dateToWeek: Record<string, number> = {};
  calRecords.forEach((c) => {
    dateToWeek[c.date] = c.week_no;
  });
  const calSorted = [...calRecords].filter((c) => c.week_no > 0).sort((a, b) => a.date.localeCompare(b.date));
  const minCalDate = calSorted[0].date;
  const maxCalDate = calSorted[calSorted.length - 1].date;
  let currentWeek = dateToWeek[todayIso] || 0;
  if (!currentWeek) {
    if (todayIso < minCalDate) {
      currentWeek = Math.min(...calSorted.map((c) => c.week_no));
    } else if (todayIso > maxCalDate) {
      currentWeek = Math.max(...calSorted.map((c) => c.week_no)) + 1;
    } else {
      const prior = calSorted.filter((c) => c.date <= todayIso);
      currentWeek = prior.length ? prior[prior.length - 1].week_no : Math.min(...calSorted.map((c) => c.week_no));
    }
  }

  const mb51Rows = mb51RowsAll;
  const actualWkMap: Record<string, number> = {};
  const actualDayMap: Record<string, number> = {};

  mb51Rows.forEach((m) => {
    if (!m.date || m.date > todayIso) return;
    const wNo = dateToWeek[m.date] || 0;
    if (wNo > 0) {
      const k = `${m.part}::${wNo}`;
      actualWkMap[k] = (actualWkMap[k] || 0) + m.qty;
    }
    const dk = `${m.part}::${m.date}`;
    actualDayMap[dk] = (actualDayMap[dk] || 0) + m.qty;
  });

  // Extract 'Plan' (or 'CB') rows from CRM.xlsx
  const wbCrm = XLSX.readFile(fCrm);
  const crmRecords: Array<{ line: string; part: string; desc: string; base_wk_plans: Record<number, number> }> = [];
  for (const sheetName of wbCrm.SheetNames) {
    const aoa = sheetToAoa(wbCrm.Sheets[sheetName]);
    if (!aoa.length) continue;
    const { hdrIdx, partCol, descCol, rowTypeCol, wkCols } = findCrmHeaderAndCols(aoa);
    if (hdrIdx === null || Object.keys(wkCols).length === 0) continue;

    const lineName = sheetName.trim();
    let currentPart = '';
    let currentDesc = '';
    for (let rIdx = hdrIdx + 1; rIdx < aoa.length; rIdx++) {
      const row = aoa[rIdx] || [];
      const rawPart = partCol !== null ? cleanPartNo(row[partCol]) : '';
      const rawDesc = descCol !== null && row[descCol] !== null ? String(row[descCol]).replace(/\s+/g, ' ').trim() : '';
      const rowType = rowTypeCol !== null && row[rowTypeCol] !== null ? String(row[rowTypeCol]).trim().toLowerCase() : '';

      if (rawPart) {
        currentPart = rawPart;
        currentDesc = rawDesc;
      }
      if (!currentPart) continue;
      if (rowType !== 'plan') continue;

      const baseWkPlans: Record<number, number> = {};
      for (const [wStr, cIdx] of Object.entries(wkCols)) {
        baseWkPlans[Number(wStr)] = toFloat(row[cIdx]);
      }
      crmRecords.push({
        line: lineName,
        part: currentPart,
        desc: currentDesc,
        base_wk_plans: baseWkPlans,
      });
    }
  }

  const allWeeks = Array.from(new Set(calRecords.map((c) => c.week_no))).sort((a, b) => a - b);
  const wkWorkingDays: Record<number, number> = {};
  const wkDateRanges: Record<number, string> = {};
  allWeeks.forEach((w) => {
    const daysInW = calRecords.filter((c) => c.week_no === w);
    wkWorkingDays[w] = daysInW.reduce((s, d) => s + d.is_working, 0);
    if (daysInW.length) {
      wkDateRanges[w] = `${formatIsoToShort(daysInW[0].date)} to ${formatIsoToShort(daysInW[daysInW.length - 1].date)}`;
    }
  });

  const summaryRows: Record<string, any>[] = [];
  const dailyPlanRows: Record<string, any>[] = [];

  for (const rec of crmRecords) {
    const rowSummary: Record<string, any> = {
      'Line': rec.line,
      'Part no.': rec.part,
      'Description': rec.desc,
    };

    let prevDelta = 0.0;
    let totBasePlan = 0.0;
    let totAdjPlan = 0.0;
    let totActual = 0.0;

    for (const wNo of allWeeks) {
      const baseP = Number(rec.base_wk_plans[wNo] || 0.0);
      let carryover = 0.0;
      let adjP = baseP;
      let actQ = 0.0;
      let rawDelta: number | null = null;

      if (wNo < currentWeek) {
        carryover = wNo === 1 ? 0.0 : prevDelta;
        adjP = baseP + carryover;
        actQ = Number(actualWkMap[`${rec.part}::${wNo}`] || 0.0);
        rawDelta = adjP - actQ;
        prevDelta = rawDelta;
      } else if (wNo === currentWeek) {
        carryover = wNo === 1 ? 0.0 : prevDelta;
        adjP = baseP + carryover;
        actQ = Number(actualWkMap[`${rec.part}::${wNo}`] || 0.0);
        rawDelta = adjP - actQ;
        prevDelta = 0.0;
      } else {
        carryover = 0.0;
        adjP = baseP;
        actQ = 0.0;
        rawDelta = null;
        prevDelta = 0.0;
      }

      totBasePlan += baseP;
      totAdjPlan += adjP;
      totActual += actQ;

      rowSummary[`W${wNo}_Base_Plan`] = Number(baseP.toFixed(2));
      rowSummary[`W${wNo}_Carryover`] = Number(carryover.toFixed(2));
      rowSummary[`W${wNo}_Adj_Plan`] = Number(adjP.toFixed(2));
      rowSummary[`W${wNo}_Actual`] = wNo <= currentWeek ? Number(actQ.toFixed(2)) : null;
      rowSummary[`W${wNo}_Delta`] = rawDelta !== null ? Number(rawDelta.toFixed(2)) : null;

      const wkDays = calRecords.filter((c) => c.week_no === wNo);
      const nWork = wkWorkingDays[wNo] || 0;
      const dailyTarget = nWork > 0 ? adjP / nWork : 0.0;

      for (const dRow of wkDays) {
        const dPlan = dRow.is_working === 1 ? dailyTarget : 0.0;
        const dAct = dRow.date <= todayIso ? Number(actualDayMap[`${rec.part}::${dRow.date}`] || 0.0) : null;
        dailyPlanRows.push({
          'Line': rec.line,
          'Part no.': rec.part,
          'Description': rec.desc,
          'Date': dRow.date,
          'Display_Date': dRow.display,
          'Week no': wNo,
          'Is_Working': dRow.is_working,
          'Daily_Adj_Plan': Number(dPlan.toFixed(2)),
          'Daily_Actual': dAct !== null ? Number(dAct.toFixed(2)) : null,
        });
      }
    }

    rowSummary['Total_Base_Plan'] = Number(totBasePlan.toFixed(2));
    rowSummary['Total_Adj_Plan'] = Number(totAdjPlan.toFixed(2));
    rowSummary['Total_Actual_TD'] = Number(totActual.toFixed(2));
    summaryRows.push(rowSummary);
  }

  const rolloverWeeks = allWeeks.filter((w) => w < currentWeek);
  const rolledOver = rolloverWeeks.length > 0;
  const activeWkStr = `WK0${currentWeek}`;
  const decisionNote = rolledOver
    ? `Calendar week ${activeWkStr} (${formatIsoToShort(todayIso)}) — Auto-rolled over delta from ${rolloverWeeks.map((w) => `WK0${w}`).join(', ')} into ${activeWkStr}.`
    : `Calendar week ${activeWkStr} (${formatIsoToShort(todayIso)}) — Week 1 active; no prior week rollover required yet.`;

  // Store CRM Weekly Rollover output directly in the month's SQLite database (no XLSX file generated)
  const rolloverMeta = {
    period_ym: safeYm,
    today_date: todayIso,
    active_week: currentWeek,
    rolled_over: rolledOver,
    rollover_weeks: rolloverWeeks,
    trigger_source: triggerSource,
    auto_decision: rolledOver ? 'ROLLOVER_APPLIED' : 'WEEK_1_BASE',
    decision_note: decisionNote,
    weeks: allWeeks.map((w) => ({
      week_no: w,
      range: wkDateRanges[w] || '',
      working_days: wkWorkingDays[w] || 0,
    })),
    lines: Array.from(new Set(summaryRows.map((r) => r['Line']))).sort(),
  };

  const saved = saveCrmRolloverToDb(safeYm, todayIso, currentWeek, rolloverMeta, summaryRows, dailyPlanRows);

  return {
    meta: rolloverMeta,
    rows: summaryRows,
    stored_in_db: true,
    updated_at: saved.updated_at,
  };
}

// ============================================================================
// CORE DATA LOADERS FOR MAIN.TXT ENGINE (v40 SAP DE->IST & 07:30 SHIFT ENGINE)
// ============================================================================
const DEFAULT_SHIFT_DAY_START_MIN = 7 * 60 + 30; // 07:30 IST = 450 minutes
const DEFAULT_CET_TO_IST_MIN = 4 * 60 + 30;      // Winter CET (UTC+1) -> IST (UTC+5:30) = +4:30
const DEFAULT_CEST_TO_IST_MIN = 3 * 60 + 30;     // Summer CEST (UTC+2) -> IST (UTC+5:30) = +3:30

interface TzRule {
  start: string; // YYYY-MM-DD
  end: string;   // YYYY-MM-DD
  offset_min: number;
  label: string;
}

interface TzConfig {
  rules: TzRule[];
  source: string;
  shift_day_start_min: number;
}

export interface TzInfoMeta {
  used_time_shift: boolean;
  tz_source: string;
  shift_day_start: string;
  total_rows: number;
  shifted_rows: number;
  shift_qty: { A: number; B: number; C: number };
  cols: {
    part: string;
    mvt: string;
    qty: string;
    pstng_date: string;
    entry_date: string;
    time: string;
  };
}

function isTzSheetName(sheetName: string): boolean {
  const low = String(sheetName || '').replace(/\s+/g, ' ').trim().toLowerCase();
  return ['tz_config', 'tz config', 'timezone', 'time_zone', 'time zone', 'dst', 'offset', 'germany'].some((k) =>
    low.includes(k)
  );
}

function parseSapDateValue(val: any): { y: number; m: number; d: number; iso: string } | null {
  if (val === null || val === undefined || val === '') return null;
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const y = val.getUTCFullYear();
    const m = val.getUTCMonth() + 1;
    const d = val.getUTCDate();
    return { y, m, d, iso: `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` };
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    if (val >= 20000 && val <= 80000) {
      const ms = Math.round((Math.floor(val) - 25569) * 86400 * 1000);
      const dt = new Date(ms);
      if (!Number.isNaN(dt.getTime())) {
        const y = dt.getUTCFullYear();
        const m = dt.getUTCMonth() + 1;
        const d = dt.getUTCDate();
        return { y, m, d, iso: `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` };
      }
    }
    return null;
  }
  const s = String(val).trim();
  if (!s || ['nan', 'none', 'nat', '-'].includes(s.toLowerCase())) return null;
  const isoMatch = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    const y = parseInt(isoMatch[1], 10);
    const m = parseInt(isoMatch[2], 10);
    const d = parseInt(isoMatch[3], 10);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return { y, m, d, iso: `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` };
    }
  }
  const dmyMatch = s.match(/^(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{2,4})/);
  if (dmyMatch) {
    const d = parseInt(dmyMatch[1], 10);
    const m = parseInt(dmyMatch[2], 10);
    let y = parseInt(dmyMatch[3], 10);
    if (y < 100) y += 2000;
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return { y, m, d, iso: `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` };
    }
  }
  const fallbackIso = parseExcelDateToIso(s);
  if (fallbackIso) {
    const [y, m, d] = fallbackIso.split('-').map((n) => parseInt(n, 10));
    if (y && m && d) return { y, m, d, iso: fallbackIso };
  }
  return null;
}

function parseSapTimeToSeconds(val: any): number | null {
  if (val === null || val === undefined || val === '') return null;
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return val.getUTCHours() * 3600 + val.getUTCMinutes() * 60 + val.getUTCSeconds();
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    if (val >= 0 && val < 1) {
      return Math.round(val * 86400) % 86400;
    }
    if (val >= 1) {
      const frac = val - Math.floor(val);
      return Math.round(frac * 86400) % 86400;
    }
    return null;
  }
  const s = String(val).trim();
  if (!s || ['nan', 'none', 'nat', '-'].includes(s.toLowerCase())) return null;
  const hmMatch = s.match(/^(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?\s*(AM|PM)?$/i);
  if (hmMatch) {
    let hh = parseInt(hmMatch[1], 10);
    const mi = parseInt(hmMatch[2], 10);
    const ss = hmMatch[3] ? parseInt(hmMatch[3], 10) : 0;
    const ampm = (hmMatch[4] || '').toUpperCase();
    if (ampm === 'PM' && hh < 12) hh += 12;
    else if (ampm === 'AM' && hh === 12) hh = 0;
    if (hh >= 0 && hh <= 23 && mi >= 0 && mi <= 59 && ss >= 0 && ss <= 59) {
      return hh * 3600 + mi * 60 + ss;
    }
  }
  const dtMatch = s.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?/i);
  if (dtMatch) {
    let hh = parseInt(dtMatch[1], 10);
    const mi = parseInt(dtMatch[2], 10);
    const ss = dtMatch[3] ? parseInt(dtMatch[3], 10) : 0;
    const ampm = (dtMatch[4] || '').toUpperCase();
    if (ampm === 'PM' && hh < 12) hh += 12;
    else if (ampm === 'AM' && hh === 12) hh = 0;
    if (hh >= 0 && hh <= 23 && mi >= 0 && mi <= 59 && ss >= 0 && ss <= 59) {
      return hh * 3600 + mi * 60 + ss;
    }
  }
  return null;
}

function parseOffsetToMinutes(val: any): number | null {
  if (val === null || val === undefined || val === '') return null;
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return val.getUTCHours() * 60 + val.getUTCMinutes();
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    if (val > 0 && val < 1) return Math.round(val * 1440);
    if (Math.abs(val) <= 14) return Math.round(val * 60);
    return Math.round(val);
  }
  const s = String(val).trim().toUpperCase().replace(/HRS?|H/g, '').trim();
  if (!s || ['NAN', 'NONE', '-'].includes(s)) return null;
  const colMatch = s.match(/^([+-]?)(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (colMatch) {
    const sign = colMatch[1] === '-' ? -1 : 1;
    return sign * (parseInt(colMatch[2], 10) * 60 + parseInt(colMatch[3], 10));
  }
  const fv = parseFloat(s.replace('+', ''));
  if (Number.isFinite(fv)) {
    return Math.abs(fv) <= 14 ? Math.round(fv * 60) : Math.round(fv);
  }
  return null;
}

function lastSundayOfMonth(year: number, month1Based: number): number {
  const lastDayDate = new Date(Date.UTC(year, month1Based, 0));
  const lastDay = lastDayDate.getUTCDate();
  const dow = lastDayDate.getUTCDay(); // Sunday = 0
  return lastDay - dow;
}

function euGermanyIsCest(y: number, m: number, d: number, secsOfDay: number): boolean {
  const dstStartMs = Date.UTC(y, 2, lastSundayOfMonth(y, 3), 2, 0, 0);
  const dstEndMs = Date.UTC(y, 9, lastSundayOfMonth(y, 10), 3, 0, 0);
  const curMs = Date.UTC(y, m - 1, d, 0, 0, 0) + secsOfDay * 1000;
  return curMs >= dstStartMs && curMs < dstEndMs;
}

function loadTzConfigFromCalendar(fCal: string | null): TzConfig {
  const cfg: TzConfig = {
    rules: [],
    source: 'Auto Germany CET/CEST DST',
    shift_day_start_min: DEFAULT_SHIFT_DAY_START_MIN,
  };
  if (!fCal || !fs.existsSync(fCal)) return cfg;
  try {
    const wb = XLSX.readFile(fCal);
    const tzSheet = wb.SheetNames.find((s) => isTzSheetName(s));
    if (!tzSheet) return cfg;

    const aoa = sheetToAoa(wb.Sheets[tzSheet]);
    if (!aoa.length) return cfg;

    let headerIdx = 0;
    let parsed = aoaToObjects(aoa, 0);
    let cStart = findCol(parsed.headers, ['Start_Date', 'Start Date', 'From Date', 'From', 'Effective From']);
    let cEnd = findCol(parsed.headers, ['End_Date', 'End Date', 'To Date', 'To', 'Effective To']);
    if (!(cStart && cEnd)) {
      for (let ri = 0; ri < Math.min(15, aoa.length); ri++) {
        const vals = (aoa[ri] || []).map((v) => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase());
        if (vals.some((x) => x.includes('start') || x.includes('from')) && vals.some((x) => x.includes('end') || x.includes('to'))) {
          headerIdx = ri;
          parsed = aoaToObjects(aoa, headerIdx);
          break;
        }
      }
      cStart = findCol(parsed.headers, ['Start_Date', 'Start Date', 'From Date', 'From', 'Effective From']);
      cEnd = findCol(parsed.headers, ['End_Date', 'End Date', 'To Date', 'To', 'Effective To']);
    }
    if (!(cStart && cEnd)) return cfg;

    const cOffHr = findCol(parsed.headers, ['Offset_Hours', 'Offset Hours', 'Diff_Hours', 'Diff Hours', 'Add_Hours', 'IST_Offset_Hours']);
    const cOffHm = findCol(parsed.headers, ['Offset_HHMM', 'Offset HH:MM', 'Time_Diff', 'Time Diff', 'Offset', 'Difference']);
    const cOffMin = findCol(parsed.headers, ['Offset_Minutes', 'Offset Minutes', 'Diff_Minutes']);
    const cUtc = findCol(parsed.headers, ['SAP_UTC_Offset', 'Germany_UTC', 'UTC_Offset', 'Timezone']);
    const cShStart = findCol(parsed.headers, ['Shift_A_Start', 'Shift A Start', 'Day_Start', 'Prod_Day_Start']);
    const cSeason = findCol(parsed.headers, ['Season', 'Timezone', 'Label', 'Period']);

    const rules: TzRule[] = [];
    for (const r of parsed.rows) {
      const sd = parseSapDateValue(r[cStart]);
      const ed = parseSapDateValue(r[cEnd]);
      if (!sd || !ed) continue;

      let offMin: number | null = null;
      if (cOffHr && r[cOffHr] !== undefined && r[cOffHr] !== '') offMin = parseOffsetToMinutes(r[cOffHr]);
      if (offMin === null && cOffHm && r[cOffHm] !== undefined && r[cOffHm] !== '') offMin = parseOffsetToMinutes(r[cOffHm]);
      if (offMin === null && cOffMin && r[cOffMin] !== undefined && r[cOffMin] !== '') offMin = parseOffsetToMinutes(r[cOffMin]);
      if (offMin === null && cUtc && r[cUtc] !== undefined && r[cUtc] !== '') {
        const sUtc = String(r[cUtc]).trim();
        const mUtc = sUtc.match(/UTC\s*([+-]?\d+(?:\.\d+)?)/i);
        const utcHrs = mUtc ? parseFloat(mUtc[1]) : parseFloat(sUtc);
        if (Number.isFinite(utcHrs)) offMin = Math.round((5.5 - utcHrs) * 60);
      }
      if (offMin === null) continue;

      if (cShStart && r[cShStart] !== undefined && r[cShStart] !== '') {
        const shSecs = parseSapTimeToSeconds(r[cShStart]);
        if (shSecs !== null) cfg.shift_day_start_min = Math.floor(shSecs / 60);
      }

      const absMin = Math.abs(offMin);
      const sign = offMin < 0 ? '-' : '+';
      rules.push({
        start: sd.iso,
        end: ed.iso,
        offset_min: offMin,
        label: cSeason ? cleanStr(r[cSeason]) : `${sign}${Math.floor(absMin / 60)}:${String(absMin % 60).padStart(2, '0')}`,
      });
    }

    if (rules.length) {
      cfg.rules = rules;
      cfg.source = `Calendar (${tzSheet}: ${rules.length} rules)`;
    }
  } catch (e) {
    console.warn('[TZ_CONFIG] Could not read TZ_Config from calendar:', e);
  }
  return cfg;
}

function getGermanyToIstOffsetMinutes(
  y: number,
  m: number,
  d: number,
  iso: string,
  secsOfDay: number,
  tzCfg?: TzConfig
): number {
  for (const rule of tzCfg?.rules || []) {
    if (iso >= rule.start && iso <= rule.end) {
      return rule.offset_min;
    }
  }
  return euGermanyIsCest(y, m, d, secsOfDay) ? DEFAULT_CEST_TO_IST_MIN : DEFAULT_CET_TO_IST_MIN;
}

function classifyIstShift(istHour: number, istMin: number): 'A' | 'B' | 'C' {
  const tMin = istHour * 60 + istMin;
  if (tMin >= 450 && tMin < 960) return 'A'; // 07:30 - 15:59:59
  if (tMin >= 960 || tMin < 30) return 'B';  // 16:00 - 00:29:59
  return 'C';                                // 00:30 - 07:29:59
}

function loadCalendarRecords(fCal: string | null) {
  if (!fCal || !fs.existsSync(fCal)) {
    return { records: [] as Array<{ date: string; display: string; short_date: string; is_working: number; week_no: number; cum_work_days: number }>, totalWorkingDays: 25 };
  }
  const wb = XLSX.readFile(fCal);
  const nonTzSheets = wb.SheetNames.filter((s) => !isTzSheetName(s));
  const orderedSheets = [...nonTzSheets, ...wb.SheetNames.filter((s) => !nonTzSheets.includes(s))];
  let chosenSheet = wb.SheetNames[0];
  let chosenHeaders: string[] = [];
  let chosenRows: Record<string, any>[] = [];

  for (const sh of orderedSheets) {
    const aoa = sheetToAoa(wb.Sheets[sh]);
    if (!aoa.length) continue;
    const obj = aoaToObjects(aoa, 0);
    if (obj.rows.length && findCol(obj.headers, ['Date', 'Calendar Date', 'Day'])) {
      chosenSheet = sh;
      chosenHeaders = obj.headers;
      chosenRows = obj.rows;
      break;
    }
  }
  if (!chosenRows.length && chosenSheet) {
    const obj = aoaToObjects(sheetToAoa(wb.Sheets[chosenSheet]), 0);
    chosenHeaders = obj.headers;
    chosenRows = obj.rows;
  }

  const cDate = findCol(chosenHeaders, ['Date', 'Calendar Date', 'Day']);
  const cWork = findCol(chosenHeaders, ['Is_Working', 'Working Day', 'Working', 'Status', 'Work']);
  const cWeek = findCol(chosenHeaders, ['Week no', 'Week No', 'Week', 'Week_No']);

  if (!cDate) return { records: [], totalWorkingDays: 25 };

  const parsed: Array<{ date: string; is_working: number; week_no: number }> = [];
  for (const r of chosenRows) {
    const dParsed = parseSapDateValue(r[cDate]);
    const dIso = dParsed ? dParsed.iso : parseExcelDateToIso(r[cDate]);
    if (!dIso) continue;
    let isW = 1;
    if (cWork) {
      const rawW = r[cWork];
      if (typeof rawW === 'number') {
        isW = rawW > 0 ? 1 : 0;
      } else {
        const sW = String(rawW || '').trim().toLowerCase();
        isW = ['1', 'yes', 'true', 'w', 'working'].includes(sW) ? 1 : 0;
      }
    }
    let wkNo = 0;
    if (cWeek && r[cWeek] !== null && r[cWeek] !== undefined) {
      const m = String(r[cWeek]).match(/(\d+)/);
      if (m) wkNo = parseInt(m[1], 10);
    }
    if (wkNo <= 0) {
      const dayOfMonth = parseInt(dIso.split('-')[2], 10);
      wkNo = Math.floor((dayOfMonth - 1) / 7) + 1;
    }
    parsed.push({ date: dIso, is_working: isW, week_no: wkNo });
  }

  parsed.sort((a, b) => a.date.localeCompare(b.date));
  let cumWork = 0;
  const records = parsed.map((p) => {
    cumWork += p.is_working;
    return {
      date: p.date,
      display: formatIsoToDisplay(p.date),
      short_date: formatIsoToShort(p.date, false),
      is_working: p.is_working,
      week_no: p.week_no,
      cum_work_days: cumWork,
    };
  });
  return { records, totalWorkingDays: cumWork > 0 ? cumWork : 25 };
}

function loadMb51Records(fMb51: string, tzCfg?: TzConfig) {
  const wb = XLSX.readFile(fMb51, { cellDates: true });
  const aoa = sheetToAoa(wb.Sheets[wb.SheetNames[0]]);
  let { headers, rows } = aoaToObjects(aoa, 0);
  let cPart = findCol(headers, ['Material', 'Material Number', 'Part Number', 'Part #', 'Product Number']);
  let cMvt = findCol(headers, ['MvT', 'Movement type', 'Movement Type', 'BWART']);
  if (!(cPart && cMvt)) {
    const smart = readExcelSmartHeader(fMb51, ['Material', 'MvT', 'Posting Date', 'Entered on', 'Qty']);
    headers = smart.headers;
    rows = smart.rows;
  }

  cPart = findCol(headers, ['Material', 'Material Number', 'Part Number', 'Part #', 'Product Number'], true, 'Mb51.xlsx')!;
  const cDesc = findCol(headers, ['Material Description', 'Description', 'Product Name']);
  cMvt = findCol(headers, ['MvT', 'Movement type', 'Movement Type', 'BWART'], true, 'Mb51.xlsx')!;
  const cQty = findCol(headers, ['Qty in unit of entry', 'Quantity in UnE', 'Qty in Un. of Entry', 'Quantity', 'Qty'], true, 'Mb51.xlsx')!;
  const cPdate = findCol(headers, ['Posting Date', 'Pstng Date', 'Pstng Dat', 'Doc. Date', 'Date']);
  const cEntOn = findCol(headers, ['Entered on', 'Entered On', 'Entry Date', 'Entry Dat', 'Created on', 'CPUDT']);
  let cEntAt = findCol(headers, ['Entered at', 'Entered At', 'Time of Entry', 'Time of entry', 'Entry Time', 'Time', 'Created at', 'Posting Time', 'CPUTM', 'Uhrzeit']);

  // Content-sniff fallback if SAP exported a custom header for time column
  if (!cEntAt) {
    const usedCols = new Set([cPart, cDesc, cMvt, cQty, cPdate, cEntOn].filter(Boolean));
    for (const candCol of headers) {
      if (usedCols.has(candCol)) continue;
      const sampleVals = rows
        .map((r) => r[candCol])
        .filter((v) => v !== null && v !== undefined && v !== '')
        .slice(0, 15);
      if (!sampleVals.length) continue;
      const timeHits = sampleVals.filter((sv) => {
        if (sv instanceof Date && !Number.isNaN(sv.getTime())) {
          return sv.getUTCFullYear() < 1910 || (sv.getUTCHours() !== 0 || sv.getUTCMinutes() !== 0 || sv.getUTCSeconds() !== 0);
        }
        return typeof sv === 'string' && /^\s*\d{1,2}:\d{2}(:\d{2})?(\s*(AM|PM))?\s*$/i.test(sv);
      }).length;
      if (timeHits >= Math.max(1, Math.floor(sampleVals.length / 2))) {
        cEntAt = candCol;
        break;
      }
    }
  }

  const dayStartMin = tzCfg?.shift_day_start_min ?? DEFAULT_SHIFT_DAY_START_MIN;
  const tzMeta: TzInfoMeta = {
    used_time_shift: false,
    tz_source: tzCfg?.source || 'Auto Germany CET/CEST DST',
    shift_day_start: `${String(Math.floor(dayStartMin / 60)).padStart(2, '0')}:${String(dayStartMin % 60).padStart(2, '0')}`,
    total_rows: 0,
    shifted_rows: 0,
    shift_qty: { A: 0, B: 0, C: 0 },
    cols: {
      part: String(cPart || ''),
      mvt: String(cMvt || ''),
      qty: String(cQty || ''),
      pstng_date: String(cPdate || ''),
      entry_date: String(cEntOn || ''),
      time: String(cEntAt || 'NOT FOUND'),
    },
  };

  if (!cPdate && !cEntOn) {
    throw new Error(`Missing Posting Date / Entered on column in Mb51.xlsx. Columns: ${headers.join(', ')}`);
  }

  const records: Array<{
    part: string;
    desc: string;
    mvt: number;
    qty: number;
    date: string;
    shift: '' | 'A' | 'B' | 'C';
    ist_dt: string;
    shifted: boolean;
  }> = [];

  let usedTimeCount = 0;
  let shiftedCount = 0;

  for (const r of rows) {
    const part = cleanPartNo(r[cPart]);
    const mvt = Math.round(toFloat(r[cMvt]));
    if (!part || (mvt !== 101 && mvt !== 102)) continue;
    const rawQ = Math.abs(toFloat(r[cQty]));
    const qty = mvt === 102 ? -rawQ : rawQ;
    const desc = cDesc ? cleanStr(r[cDesc]) : '';

    const pDt = cPdate ? parseSapDateValue(r[cPdate]) : null;
    const eDt = cEntOn ? parseSapDateValue(r[cEntOn]) : null;
    const eSecs = cEntAt ? parseSapTimeToSeconds(r[cEntAt]) : null;

    const baseSapDate = eDt || pDt;
    if (!baseSapDate) {
      records.push({ part, desc, mvt, qty, date: '', shift: '', ist_dt: '', shifted: false });
      continue;
    }

    if (eSecs !== null) {
      usedTimeCount++;
      const offMin = getGermanyToIstOffsetMinutes(baseSapDate.y, baseSapDate.m, baseSapDate.d, baseSapDate.iso, eSecs, tzCfg);
      const sapUtcMs = Date.UTC(baseSapDate.y, baseSapDate.m - 1, baseSapDate.d, 0, 0, 0) + eSecs * 1000;
      const istMs = sapUtcMs + offMin * 60 * 1000;
      const istDt = new Date(istMs);
      const prodDt = new Date(istMs - dayStartMin * 60 * 1000);
      const prodIso = `${prodDt.getUTCFullYear()}-${String(prodDt.getUTCMonth() + 1).padStart(2, '0')}-${String(prodDt.getUTCDate()).padStart(2, '0')}`;
      const istStr = `${istDt.getUTCFullYear()}-${String(istDt.getUTCMonth() + 1).padStart(2, '0')}-${String(istDt.getUTCDate()).padStart(2, '0')} ${String(istDt.getUTCHours()).padStart(2, '0')}:${String(istDt.getUTCMinutes()).padStart(2, '0')}:${String(istDt.getUTCSeconds()).padStart(2, '0')}`;
      const shLbl = classifyIstShift(istDt.getUTCHours(), istDt.getUTCMinutes());
      const rawRefIso = (pDt || baseSapDate).iso;
      const isShifted = prodIso !== rawRefIso;
      if (isShifted) shiftedCount++;
      tzMeta.shift_qty[shLbl] = Number((tzMeta.shift_qty[shLbl] + qty).toFixed(2));
      records.push({ part, desc, mvt, qty, date: prodIso, shift: shLbl, ist_dt: istStr, shifted: isShifted });
    } else {
      const refIso = (pDt || baseSapDate).iso;
      records.push({ part, desc, mvt, qty, date: refIso, shift: '', ist_dt: '', shifted: false });
    }
  }

  tzMeta.used_time_shift = usedTimeCount > 0;
  tzMeta.total_rows = records.length;
  tzMeta.shifted_rows = shiftedCount;
  return { records, tzMeta };
}

function loadMb52PlantStock(periodDir: string): Record<string, number> {
  const fMb52 = resolveExactFile(periodDir, EXACT_FILES.mb52, false);
  if (!fMb52) return {};
  try {
    const wb = XLSX.readFile(fMb52);
    const { headers, rows } = aoaToObjects(sheetToAoa(wb.Sheets[wb.SheetNames[0]]), 0);
    const cPart = findCol(headers, ['Material', 'Material Number', 'Part Number', 'Part #', 'Product Number']);
    const cUnr = findCol(headers, ['Unrestricted', 'Unrestricted Use', 'Valuated Unrestricted-Use Stock']);
    const cQi = findCol(headers, ['In Quality Insp.', 'Quality Inspection', 'Qual. Inspection']);
    const cBlk = findCol(headers, ['Blocked', 'Blocked Stock']);
    if (!cPart) return {};

    const stockMap: Record<string, number> = {};
    for (const r of rows) {
      const part = cleanPartNo(r[cPart]);
      if (!part) continue;
      const unr = cUnr ? toFloat(r[cUnr]) : 0;
      const qi = cQi ? toFloat(r[cQi]) : 0;
      const blk = cBlk ? toFloat(r[cBlk]) : 0;
      stockMap[part] = (stockMap[part] || 0) + unr + qi + blk;
    }
    return stockMap;
  } catch (e) {
    console.warn('[MB52] Could not read MB52 plant stock:', e);
    return {};
  }
}

export interface ShiftPlanRow {
  part: string;
  mf: string;
  line: string;
  name: string;
  shift_a: number;
  shift_b: number;
  shift_c: number;
  plan_qty: number;
  date: string;
  source?: string;
}

export function readAllProductionPlanSheets(filepath: string): ShiftPlanRow[] {
  const wb = XLSX.readFile(filepath);
  const expectedNorm = ['date', 'mini factory', 'product number', 'product name', 'total'];
  const consolidated: ShiftPlanRow[] = [];

  for (const sheet of wb.SheetNames) {
    const aoa = sheetToAoa(wb.Sheets[sheet]);
    if (!aoa.length) continue;
    let headerIdx: number | null = null;
    for (let r = 0; r < Math.min(25, aoa.length); r++) {
      const rowVals = (aoa[r] || [])
        .filter((v) => v !== null && v !== undefined)
        .map((v) => String(v).replace(/\s+/g, ' ').trim().toLowerCase());
      const matches = expectedNorm.filter((kw) => rowVals.some((rv) => rv === kw || rv.includes(kw))).length;
      if (matches >= 2) {
        headerIdx = r;
        break;
      }
    }
    if (headerIdx === null) continue;

    const { headers, rows } = aoaToObjects(aoa, headerIdx);
    const cDate = findCol(headers, ['Date', 'Plan Date', 'Posting Date']);
    const cMf = findCol(headers, ['Mini Factory', 'Minifactory', 'Mini-Factory', 'MF', 'Plant']);
    const cLine = findCol(headers, ['Line', 'Production Line']);
    const cPart = findCol(headers, ['Product Number', 'Part Number', 'Part #', 'Material Number', 'Material']);
    const cName = findCol(headers, ['Product Name / Shifts', 'Product Name', 'Description', 'Products']);
    const cTot = findCol(headers, ['Total', 'Production Plan', 'Plan', 'Plan Qty']);
    if (!cPart) continue;

    const normHdr = (col: string) => col.replace(/[-_\s]+/g, ' ').trim().toUpperCase();
    const cShiftA = headers.find((col) => ['A', 'SHIFT A', 'A SHIFT', 'SHIFT 1', '1ST SHIFT', 'S1', 'SHIFT A PLAN', 'PLAN A', 'SHIFT A QTY'].includes(normHdr(col))) || null;
    const cShiftB = headers.find((col) => ['B', 'SHIFT B', 'B SHIFT', 'SHIFT 2', '2ND SHIFT', 'S2', 'SHIFT B PLAN', 'PLAN B', 'SHIFT B QTY'].includes(normHdr(col))) || null;
    const cShiftC = headers.find((col) => ['C', 'SHIFT C', 'C SHIFT', 'SHIFT 3', '3RD SHIFT', 'S3', 'SHIFT C PLAN', 'PLAN C', 'SHIFT C QTY'].includes(normHdr(col))) || null;

    let lastDateIso = '';
    let lastMf = sheet.trim();

    for (const r of rows) {
      const part = cleanPartNo(r[cPart]);
      if (!part) continue;

      if (cMf) {
        const rawMf = cleanStr(r[cMf]);
        if (isValidMf(rawMf)) lastMf = rawMf;
      }
      const mf = isValidMf(lastMf) ? lastMf : sheet.trim();

      if (cDate) {
        const dIso = parseExcelDateToIso(r[cDate]);
        if (dIso) lastDateIso = dIso;
      }

      let sA = cShiftA ? Math.max(0, toFloat(r[cShiftA])) : 0;
      let sB = cShiftB ? Math.max(0, toFloat(r[cShiftB])) : 0;
      let sC = cShiftC ? Math.max(0, toFloat(r[cShiftC])) : 0;
      const shSum = sA + sB + sC;
      const totVal = cTot ? Math.max(0, toFloat(r[cTot])) : 0;
      const planQty = totVal === 0 && shSum > 0 ? shSum : (shSum > 0 ? shSum : totVal);
      if (shSum === 0 && totVal > 0) {
        sA = Number((totVal * 0.38).toFixed(0));
        sB = Number((totVal * 0.35).toFixed(0));
        sC = Math.max(0, Number((totVal - sA - sB).toFixed(2)));
      }

      consolidated.push({
        part,
        mf,
        line: cLine ? cleanStr(r[cLine]) : '',
        name: cName ? cleanStr(r[cName]) : '',
        shift_a: Number(sA.toFixed(2)),
        shift_b: Number(sB.toFixed(2)),
        shift_c: Number(sC.toFixed(2)),
        plan_qty: Number(planQty.toFixed(2)),
        date: lastDateIso,
        source: 'EXCEL',
      });
    }
  }
  return consolidated;
}

export function loadMergedProductionPlanRows(periodYm = DEFAULT_PERIOD_YM): ShiftPlanRow[] {
  const { periodYm: safeYm, periodDir } = getPeriodPaths(periodYm);
  const fPlan = resolveExactFile(periodDir, EXACT_FILES.prod_plan, false);
  const mergedMap = new Map<string, ShiftPlanRow>();

  if (fPlan) {
    try {
      const excelRows = readAllProductionPlanSheets(fPlan);
      for (const r of excelRows) {
        if (!r.date || !r.part) continue;
        const k = `${r.date}::${r.mf}::${r.part}`;
        const prev = mergedMap.get(k);
        if (prev) {
          prev.shift_a = Number((prev.shift_a + r.shift_a).toFixed(2));
          prev.shift_b = Number((prev.shift_b + r.shift_b).toFixed(2));
          prev.shift_c = Number((prev.shift_c + r.shift_c).toFixed(2));
          prev.plan_qty = Number((prev.plan_qty + r.plan_qty).toFixed(2));
        } else {
          mergedMap.set(k, { ...r });
        }
      }
    } catch (e) {
      console.warn('[Planner] Error reading Production Plan.xlsx:', e);
    }
  }

  // Overlay manual / DB-saved planner entries (authoritative over Excel for same date::mf::part)
  const dbRows = getDailyPlanEntriesFromDb(safeYm);
  for (const dr of dbRows) {
    const k = `${dr.date}::${dr.mf}::${dr.part}`;
    mergedMap.set(k, {
      date: dr.date,
      mf: dr.mf,
      line: dr.line,
      part: dr.part,
      name: dr.name,
      shift_a: Number(dr.shift_a || 0),
      shift_b: Number(dr.shift_b || 0),
      shift_c: Number(dr.shift_c || 0),
      plan_qty: Number(dr.total_qty || (dr.shift_a + dr.shift_b + dr.shift_c)),
      source: dr.source || 'MANUAL',
    });
  }

  return Array.from(mergedMap.values()).sort(
    (a, b) => a.date.localeCompare(b.date) || a.mf.localeCompare(b.mf) || a.part.localeCompare(b.part)
  );
}

export function syncMergedProductionPlanToExcel(periodYm = DEFAULT_PERIOD_YM) {
  const merged = loadMergedProductionPlanRows(periodYm);
  if (merged.length > 0) {
    exportMergedPlanRowsToWorkbook(merged, periodYm);
  }
  return merged;
}

export function importUploadedProductionPlanToDb(periodYm = DEFAULT_PERIOD_YM) {
  const { periodYm: safeYm, periodDir } = getPeriodPaths(periodYm);
  const fPlan = resolveExactFile(periodDir, EXACT_FILES.prod_plan, false);
  if (!fPlan) return { ok: false, imported_count: 0 };
  const excelRows = readAllProductionPlanSheets(fPlan);
  clearDailyPlanEntriesInDb(safeYm);
  const res = saveDailyPlanEntriesToDb(
    excelRows.map((r) => ({
      date: r.date,
      mf: r.mf,
      line: r.line,
      part: r.part,
      name: r.name,
      shift_a: r.shift_a,
      shift_b: r.shift_b,
      shift_c: r.shift_c,
      total_qty: r.plan_qty,
    })),
    safeYm,
    'EXCEL'
  );
  return { ok: true, imported_count: res.saved_count };
}

function buildCriticalRmpmPayload(periodDir: string, mb51Rows: Array<{ part: string; date: string; qty: number }>, defaultCutoffIso: string) {
  const fRmpm = resolveExactFile(periodDir, EXACT_FILES.rmpm, false);
  if (!fRmpm) {
    return {
      available: false,
      cutoff_date: defaultCutoffIso,
      dates: [],
      weeks: [],
      suppliers: [],
      part1: [],
      part2: [],
      hyundai: [],
      solean: [],
    };
  }

  const mb52StockMap = loadMb52PlantStock(periodDir);
  const actualDayMap: Record<string, number> = {};
  mb51Rows.forEach((m) => {
    if (!m.date) return;
    const k = `${m.part}::${m.date}`;
    actualDayMap[k] = (actualDayMap[k] || 0) + m.qty;
  });

  const wb = XLSX.readFile(fRmpm);
  const { headers: s1Headers, rows: s1Rows } = readExcelSmartHeader(fRmpm, ['Part Number', 'Supplier', 'Plant Stock']);

  const dateCols: Array<{ origCol: string; dIso: string; dShort: string; dWd: string; wId: string }> = [];
  const weekMetaMap: Record<string, { id: string; label: string; start_short: string; end_short: string; range_label?: string; dates: string[] }> = {};

  for (const col of s1Headers) {
    const dIso = parseExcelDateToIso(col);
    if (dIso && parseInt(dIso.slice(0, 4), 10) >= 2020) {
      const dShort = formatIsoToShort(dIso, true);
      const dWd = getIsoWeekday(dIso);
      const dayNum = parseInt(dIso.split('-')[2], 10);
      const wNum = Math.floor((dayNum - 1) / 7) + 1;
      const wId = `W${wNum}`;
      dateCols.push({ origCol: col, dIso, dShort, dWd, wId });
      if (!(wId in weekMetaMap)) {
        weekMetaMap[wId] = {
          id: wId,
          label: `Week ${wNum}`,
          start_short: dShort,
          end_short: dShort,
          dates: [],
        };
      }
      weekMetaMap[wId].end_short = dShort;
      weekMetaMap[wId].dates.push(dIso);
    }
  }

  const weeksList = Object.keys(weekMetaMap)
    .sort((a, b) => parseInt(a.slice(1), 10) - parseInt(b.slice(1), 10))
    .map((wId) => {
      const wm = weekMetaMap[wId];
      wm.range_label = `${wm.label} (${wm.start_short} – ${wm.end_short})`;
      return wm;
    });

  const cutoffIso = defaultCutoffIso || (dateCols.length ? dateCols[dateCols.length - 1].dIso : '');

  const cSr = findCol(s1Headers, ['Sr. No', 'Sr', 'S.No']);
  const cPno = findCol(s1Headers, ['Part Number', 'Part #', 'Material'], true, 'Critical_RMPM_Input.xlsx')!;
  const cDesc = findCol(s1Headers, ['Part Description', 'Description', 'Part Name']);
  const cSupp = findCol(s1Headers, ['Supplier']);
  const cProj = findCol(s1Headers, ['Project']);
  const cComm = findCol(s1Headers, ['Month Commitment', 'Commitment']);
  const cStk = findCol(s1Headers, ['Plant Stock', 'Stock']);
  const cSub = findCol(s1Headers, ['Stock / Sub-Note', 'Sub-Note', 'Sub Note']);
  const cRem = findCol(s1Headers, ['Remark', 'Status']);
  const cReas = findCol(s1Headers, ['Reason']);
  const cAct = findCol(s1Headers, ['Action Plan', 'Action']);
  const cResp = findCol(s1Headers, ['Responsible / Support', 'Responsible']);

  const part1Items: any[] = [];
  s1Rows.forEach((r, idx) => {
    const pno = cleanPartNo(r[cPno]);
    if (!pno) return;
    if (pno.toLowerCase().includes('critical') || pno.toLowerCase().includes('solean') || pno.toLowerCase().includes('hyundai')) {
      return;
    }

    const srNo = cSr && r[cSr] !== null ? Math.round(toFloat(r[cSr])) : idx + 1;
    const desc = cDesc ? cleanStr(r[cDesc]) : '';
    const supp = cSupp ? cleanStr(r[cSupp]) : '';
    const proj = cProj ? cleanStr(r[cProj]) : '';

    const sheetStock = cStk ? toFloat(r[cStk]) : 0.0;
    const hasMb52 = pno in mb52StockMap;
    const stock = hasMb52 ? mb52StockMap[pno] : sheetStock;
    const stockSrc = hasMb52 ? 'MB52' : 'Input';

    const subnote = cSub ? cleanStr(r[cSub]) : '';
    const remark = cRem ? cleanStr(r[cRem]) : 'Monitor';
    const reason = cReas ? cleanStr(r[cReas]) : '';
    const action = cAct ? cleanStr(r[cAct]) : '';
    const resp = cResp ? cleanStr(r[cResp]) : '';

    const dailySeries: any[] = [];
    const weekAgg: Record<string, { week_id: string; plan: number; actual: number; has_elapsed: boolean; cum_var: number }> = {};
    weeksList.forEach((w) => {
      weekAgg[w.id] = { week_id: w.id, plan: 0.0, actual: 0.0, has_elapsed: false, cum_var: 0.0 };
    });

    let cumShortExcess = 0.0;
    let totPlanMonth = 0.0;
    let planTillDate = 0.0;
    let actualTillDate = 0.0;
    let totActualMonth = 0.0;

    for (const { origCol, dIso, dShort, dWd, wId } of dateCols) {
      const pQ = toFloat(r[origCol]);
      const aQ = Number(actualDayMap[`${pno}::${dIso}`] || 0.0);
      const isElapsed = !cutoffIso || dIso <= cutoffIso;

      totPlanMonth += pQ;
      totActualMonth += aQ;
      if (isElapsed) {
        planTillDate += pQ;
        actualTillDate += aQ;
        cumShortExcess += aQ - pQ;
      } else {
        cumShortExcess += 0.0 - pQ;
      }

      dailySeries.push({
        date: dIso,
        short_date: dShort,
        weekday: dWd,
        week_id: wId,
        is_sunday: dWd.toLowerCase().startsWith('sun'),
        is_elapsed: isElapsed,
        plan: Number(pQ.toFixed(2)),
        actual: isElapsed ? Number(aQ.toFixed(2)) : null,
        cum_var: Number(cumShortExcess.toFixed(2)),
      });

      weekAgg[wId].plan += pQ;
      if (isElapsed) {
        weekAgg[wId].actual += aQ;
        weekAgg[wId].has_elapsed = true;
      }
      weekAgg[wId].cum_var = Number(cumShortExcess.toFixed(2));
    }

    const weeklySeries = weeksList.map((w) => {
      const wa = weekAgg[w.id];
      return {
        week_id: w.id,
        plan: Number(wa.plan.toFixed(2)),
        actual: wa.has_elapsed ? Number(wa.actual.toFixed(2)) : null,
        cum_var: wa.cum_var,
      };
    });

    let commVal = cComm ? toFloat(r[cComm]) : totPlanMonth;
    if (commVal <= 0) commVal = totPlanMonth;

    const adherencePct = planTillDate > 0 ? (actualTillDate / planTillDate) * 100.0 : actualTillDate > 0 ? 100.0 : 0.0;
    const avgDailyReq = totPlanMonth > 0 ? totPlanMonth / 25.0 : 0.0;
    const coverageDays = avgDailyReq > 0 ? stock / avgDailyReq : 99.0;

    part1Items.push({
      sr: srNo,
      part: pno,
      desc,
      supplier: supp,
      project: proj,
      commitment: Number(commVal.toFixed(2)),
      stock: Number(stock.toFixed(2)),
      stock_src: stockSrc,
      subnote,
      remark: remark || (coverageDays < 3 ? 'Critical' : 'Monitor'),
      reason,
      action,
      responsible: resp,
      tot_plan: Number(totPlanMonth.toFixed(2)),
      plan_td: Number(planTillDate.toFixed(2)),
      actual_td: Number(actualTillDate.toFixed(2)),
      tot_actual: Number(totActualMonth.toFixed(2)),
      var_td: Number((actualTillDate - planTillDate).toFixed(2)),
      adherence_pct: Number(adherencePct.toFixed(1)),
      coverage_days: Number(coverageDays.toFixed(1)),
      weekly: weeklySeries,
      daily: dailySeries,
    });
  });

  // Sheet 2: Additional_Critical_Parts
  const s2Name = wb.SheetNames.find((s) => s.toLowerCase().includes('additional')) || wb.SheetNames[1];
  const part2Items: any[] = [];
  if (s2Name && wb.Sheets[s2Name]) {
    const aoa2 = sheetToAoa(wb.Sheets[s2Name]);
    const hdr2 = aoa2.length > 2 ? 2 : 0;
    const { headers: h2, rows: r2 } = aoaToObjects(aoa2, hdr2);
    const c2Pno = findCol(h2, ['Part Number', 'Part #']);
    const c2Desc = findCol(h2, ['Part Description', 'Description']);
    const c2Supp = findCol(h2, ['Supplier']);
    const c2Stk = findCol(h2, ['Current Stock', 'Stock']);
    const c2Eta = findCol(h2, ['ETA / Supply Status & Remarks', 'ETA', 'Remarks']);
    const c2St = findCol(h2, ['Status']);
    if (c2Pno) {
      r2.forEach((row, idx) => {
        const pno = cleanPartNo(row[c2Pno]);
        if (!pno) return;
        const sheetStk = c2Stk ? toFloat(row[c2Stk]) : 0.0;
        const hasMb52 = pno in mb52StockMap;
        const finalStk = hasMb52 ? mb52StockMap[pno] : sheetStk;
        part2Items.push({
          sr: idx + 1,
          part: pno,
          desc: c2Desc ? cleanStr(row[c2Desc]) : '',
          supplier: c2Supp ? cleanStr(row[c2Supp]) : '',
          stock: Number(finalStk.toFixed(2)),
          stock_src: hasMb52 ? 'MB52' : 'Input',
          eta: c2Eta ? cleanStr(row[c2Eta]) : '',
          status: c2St ? cleanStr(row[c2St]) : 'Critical',
        });
      });
    }
  }

  // Sheet 3: Hyundai_Stock
  const s3Name = wb.SheetNames.find((s) => s.toLowerCase().includes('hyundai')) || wb.SheetNames[2];
  const hyundaiItems: any[] = [];
  if (s3Name && wb.Sheets[s3Name]) {
    const aoa3 = sheetToAoa(wb.Sheets[s3Name]);
    const hdr3 = aoa3.length > 2 ? 2 : 0;
    const { headers: h3, rows: r3 } = aoaToObjects(aoa3, hdr3);
    const c3Proj = findCol(h3, ['Project / Customer', 'Project', 'Customer']);
    const c3Hmi = findCol(h3, ['HMI / Hitro Stock', 'HMI/Hitro Stock', 'HMI']);
    const c3Trn = findCol(h3, ['Transit Stock', 'Transit']);
    const c3Req = findCol(h3, ['Daily Requirement', 'Requirement']);
    if (c3Hmi) {
      r3.forEach((row) => {
        const proj = c3Proj ? cleanStr(row[c3Proj]) : 'Hyundai';
        if (!proj || proj.toLowerCase().includes('threshold')) return;
        const hmi = toFloat(row[c3Hmi]);
        const trn = c3Trn ? toFloat(row[c3Trn]) : 0.0;
        const req = c3Req ? toFloat(row[c3Req]) : 720.0;
        if (hmi === 0 && trn === 0) return;
        const tot = hmi + trn;
        const hmiDays = req > 0 ? Number((hmi / req).toFixed(2)) : 0.0;
        const trnDays = req > 0 ? Number((trn / req).toFixed(2)) : 0.0;
        const totDays = req > 0 ? Number((tot / req).toFixed(2)) : 0.0;
        const alert = totDays < 6.5 ? 'Red' : totDays <= 8.0 ? 'Yellow' : 'Green';
        hyundaiItems.push({
          project: proj,
          hmi_stock: Number(hmi.toFixed(2)),
          transit_stock: Number(trn.toFixed(2)),
          total_stock: Number(tot.toFixed(2)),
          daily_req: Number(req.toFixed(2)),
          hmi_days: hmiDays,
          transit_days: trnDays,
          total_days: totDays,
          alert,
        });
      });
    }
  }

  // Sheet 4: Solean_Stock
  const s4Name = wb.SheetNames.find((s) => s.toLowerCase().includes('solean')) || wb.SheetNames[3];
  const soleanItems: any[] = [];
  if (s4Name && wb.Sheets[s4Name]) {
    const aoa4 = sheetToAoa(wb.Sheets[s4Name]);
    const hdr4 = aoa4.length > 2 ? 2 : 0;
    const { headers: h4, rows: r4 } = aoaToObjects(aoa4, hdr4);
    const c4Supp = findCol(h4, ['Supplier']);
    const c4Part = findCol(h4, ['Part / Item', 'Part', 'Item']);
    const c4Stk = findCol(h4, ['Stock at Solean', 'Stock']);
    const c4Rec = findCol(h4, ['Monthly Receipt', 'Receipt']);
    const c4Rem = findCol(h4, ['Remarks', 'Remark']);
    if (c4Part) {
      r4.forEach((row) => {
        const itemName = cleanStr(row[c4Part]);
        if (!itemName) return;
        const stk = c4Stk ? toFloat(row[c4Stk]) : 0.0;
        const rec = c4Rec ? toFloat(row[c4Rec]) : 0.0;
        soleanItems.push({
          supplier: c4Supp ? cleanStr(row[c4Supp]) : 'SOLEAN',
          item: itemName,
          stock_at_solean: Number(stk.toFixed(2)),
          monthly_receipt: Number(rec.toFixed(2)),
          total_available: Number((stk + rec).toFixed(2)),
          remarks: c4Rem ? cleanStr(row[c4Rem]) : '',
        });
      });
    }
  }

  return {
    available: true,
    cutoff_date: cutoffIso,
    dates: dateCols.map((d) => ({
      iso: d.dIso,
      short: d.dShort,
      weekday: d.dWd,
      week_id: d.wId,
      is_sun: d.dWd.toLowerCase().startsWith('sun'),
    })),
    weeks: weeksList,
    suppliers: Array.from(new Set(part1Items.map((x) => x.supplier).filter(Boolean))).sort(),
    part1: part1Items,
    part2: part2Items,
    hyundai: hyundaiItems,
    solean: soleanItems,
  };
}

function buildCrmRolloverPayload(
  periodDir: string,
  calRecords: Array<{ date: string; is_working: number; week_no: number }>,
  mb51Rows: Array<{ part: string; date: string; qty: number }>,
  masterMap: Record<string, { Description: string; Line: string; Minifactory: string }>,
  priceMap: Record<string, number>,
  defaultCutoffIso: string
) {
  const fCrm = resolveExactFile(periodDir, EXACT_FILES.crm, false);
  if (!fCrm || !calRecords.length) {
    return {
      available: false,
      cutoff_date: defaultCutoffIso,
      cutoff_week: 1,
      weeks: [],
      lines: [],
      rows: [],
      daily_plan_map: {} as Record<string, number>,
      part_meta_map: {} as Record<string, any>,
    };
  }

  const dateToWeek: Record<string, number> = {};
  calRecords.forEach((c) => {
    dateToWeek[c.date] = c.week_no;
  });
  const allWeeks = Array.from(new Set(calRecords.map((c) => c.week_no).filter((w) => w > 0))).sort((a, b) => a - b);
  const wkWorkingDays: Record<number, number> = {};
  const wkDateRanges: Record<number, string> = {};
  allWeeks.forEach((w) => {
    const grp = calRecords.filter((c) => c.week_no === w);
    wkWorkingDays[w] = grp.reduce((s, d) => s + d.is_working, 0);
    if (grp.length) {
      wkDateRanges[w] = `${formatIsoToShort(grp[0].date)} – ${formatIsoToShort(grp[grp.length - 1].date)}`;
    }
  });

  const actualPartWkMap: Record<string, number> = {};
  mb51Rows.forEach((m) => {
    if (defaultCutoffIso && m.date && m.date > defaultCutoffIso) return;
    const wNo = dateToWeek[m.date] || 0;
    if (wNo > 0) {
      const k = `${m.part}::${wNo}`;
      actualPartWkMap[k] = (actualPartWkMap[k] || 0) + m.qty;
    }
  });

  const calSorted = [...calRecords].filter((c) => c.week_no > 0).sort((a, b) => a.date.localeCompare(b.date));
  const minCalDate = calSorted.length ? calSorted[0].date : defaultCutoffIso;
  const maxCalDate = calSorted.length ? calSorted[calSorted.length - 1].date : defaultCutoffIso;
  let cutoffWeek = (defaultCutoffIso && dateToWeek[defaultCutoffIso]) ? dateToWeek[defaultCutoffIso] : 0;
  if (!cutoffWeek && calSorted.length) {
    if (defaultCutoffIso < minCalDate) {
      cutoffWeek = Math.min(...calSorted.map((c) => c.week_no));
    } else if (defaultCutoffIso > maxCalDate) {
      cutoffWeek = Math.max(...calSorted.map((c) => c.week_no)) + 1;
    } else {
      const prior = calSorted.filter((c) => c.date <= defaultCutoffIso);
      cutoffWeek = prior.length ? prior[prior.length - 1].week_no : Math.min(...calSorted.map((c) => c.week_no));
    }
  }
  if (!cutoffWeek) cutoffWeek = 1;

  const wb = XLSX.readFile(fCrm);
  const rawCrmItems: Array<{ line: string; part: string; desc: string; base_wk_plans: Record<number, number> }> = [];
  for (const sheetName of wb.SheetNames) {
    const aoa = sheetToAoa(wb.Sheets[sheetName]);
    if (!aoa.length) continue;
    const { hdrIdx, partCol, descCol, rowTypeCol, wkCols } = findCrmHeaderAndCols(aoa);
    if (hdrIdx === null || Object.keys(wkCols).length === 0) continue;

    const lineName = sheetName.trim();
    let currentPart = '';
    let currentDesc = '';
    for (let rIdx = hdrIdx + 1; rIdx < aoa.length; rIdx++) {
      const row = aoa[rIdx] || [];
      const pClean = partCol !== null ? cleanPartNo(row[partCol]) : '';
      const dClean = descCol !== null && row[descCol] !== null ? String(row[descCol]).replace(/\s+/g, ' ').trim() : '';
      const rowType = rowTypeCol !== null && row[rowTypeCol] !== null ? String(row[rowTypeCol]).trim().toLowerCase() : '';

      if (pClean) {
        currentPart = pClean;
        currentDesc = dClean;
      }
      if (!currentPart) continue;

      // Strictly read ONLY the 'Plan' row (skip 'Act' and 'CB') — matching crm1.py
      if (rowTypeCol !== null) {
        if (rowType !== 'plan') continue;
      } else {
        if (!row.some((v) => v !== null && String(v).trim().toLowerCase() === 'plan')) continue;
      }

      const baseWkPlans: Record<number, number> = {};
      for (const [wStr, cIdx] of Object.entries(wkCols)) {
        baseWkPlans[Number(wStr)] = toFloat(row[cIdx]);
      }
      rawCrmItems.push({
        line: lineName,
        part: currentPart,
        desc: currentDesc,
        base_wk_plans: baseWkPlans,
      });
    }
  }

  const partGrouped: Record<string, { line: string; part: string; desc: string; base_wk_plans: Record<number, number> }> = {};
  for (const item of rawCrmItems) {
    const p = item.part;
    if (!(p in partGrouped)) {
      const initW: Record<number, number> = {};
      allWeeks.forEach((w) => { initW[w] = 0.0; });
      partGrouped[p] = {
        line: item.line,
        part: p,
        desc: item.desc,
        base_wk_plans: initW,
      };
    }
    for (const [wStr, val] of Object.entries(item.base_wk_plans)) {
      const w = Number(wStr);
      partGrouped[p].base_wk_plans[w] = (partGrouped[p].base_wk_plans[w] || 0.0) + val;
    }
  }

  const summaryRows: any[] = [];
  const dailyCrmPlanMap: Record<string, number> = {};
  const crmPartMetaMap: Record<string, any> = {};

  for (const p of Object.keys(partGrouped).sort()) {
    const rec = partGrouped[p];
    const line = rec.line;
    const desc = rec.desc;
    const mInfo = masterMap[p] || { Description: '', Line: '', Minifactory: '' };
    let mf = mInfo.Minifactory || '';
    if (!isValidMf(mf)) {
      mf = line.toLowerCase().includes('machining') ? 'Machining' : (mInfo.Minifactory || line);
    }

    const uPrice = Number(priceMap[p] || 0.0);
    let prevDelta = 0.0;
    let totBase = 0.0;
    let totAdj = 0.0;
    let totAct = 0.0;
    const weeksDetail: Record<string, any> = {};

    for (const wNo of allWeeks) {
      const baseP = Number(rec.base_wk_plans[wNo] || 0.0);
      const carryover = (wNo === 1 || wNo > cutoffWeek) ? 0.0 : prevDelta;
      const adjP = baseP + carryover;
      const actQ = Number(actualPartWkMap[`${p}::${wNo}`] || 0.0);

      let rawDelta: number | null = null;
      if (wNo < cutoffWeek) {
        rawDelta = adjP - actQ;
        prevDelta = rawDelta;
      } else if (wNo === cutoffWeek) {
        rawDelta = adjP - actQ;
        prevDelta = 0.0;
      } else {
        rawDelta = null;
        prevDelta = 0.0;
      }

      totBase += baseP;
      totAdj += adjP;
      if (wNo <= cutoffWeek) totAct += actQ;

      weeksDetail[String(wNo)] = {
        base: Number(baseP.toFixed(2)),
        carryover: Number(carryover.toFixed(2)),
        adj: Number(adjP.toFixed(2)),
        act: wNo <= cutoffWeek ? Number(actQ.toFixed(2)) : null,
        delta: rawDelta !== null ? Number(rawDelta.toFixed(2)) : null,
      };

      const wkDays = calRecords.filter((c) => c.week_no === wNo);
      const nWork = wkWorkingDays[wNo] || 0;
      const dailyTarget = nWork > 0 ? adjP / nWork : 0.0;
      for (const dRow of wkDays) {
        const dPlan = dRow.is_working === 1 ? dailyTarget : 0.0;
        const dk = `${dRow.date}::${p}`;
        dailyCrmPlanMap[dk] = (dailyCrmPlanMap[dk] || 0.0) + dPlan;
      }
    }

    crmPartMetaMap[p] = {
      line,
      mf,
      desc,
      tot_base_plan: Number(totBase.toFixed(2)),
      tot_adj_plan: Number(totAdj.toFixed(2)),
    };

    summaryRows.push({
      line,
      mf,
      part: p,
      desc,
      unit_price: Number(uPrice.toFixed(4)),
      weeks: weeksDetail,
      tot_base: Number(totBase.toFixed(2)),
      tot_adj: Number(totAdj.toFixed(2)),
      tot_adj_val: Number((totAdj * uPrice).toFixed(2)),
      tot_act: Number(totAct.toFixed(2)),
      tot_act_val: Number((totAct * uPrice).toFixed(2)),
      tot_delta: Number((totAdj - totAct).toFixed(2)),
    });
  }

  return {
    available: summaryRows.length > 0,
    cutoff_date: defaultCutoffIso,
    cutoff_week: cutoffWeek,
    weeks: allWeeks.map((w) => ({
      week_no: w,
      label: `WK${String(w).padStart(2, '0')}`,
      range: wkDateRanges[w] || '',
      working_days: wkWorkingDays[w] || 0,
    })),
    lines: Array.from(new Set(summaryRows.map((r) => r.line))).sort(),
    rows: summaryRows,
    daily_plan_map: dailyCrmPlanMap,
    part_meta_map: crmPartMetaMap,
  };
}

// ============================================================================
// MANPOWER PLANNING, ATTENDANCE & ABSENTEEISM ENGINE
// ============================================================================
function mpStrictFolderUnit(folderName: string, fileName = ''): string {
  const comb = `${folderName} ${fileName}`.toUpperCase();
  if (comb.includes('MACHINING') || comb.includes('M/C') || /\bMC\b/.test(comb)) return 'Machining';
  if (comb.includes('MF1') || /\bM1\b/.test(comb) || comb.includes('MINI FACTORY 1') || comb.includes('MINIFACTORY 1')) return 'MF1';
  if (comb.includes('MF2') || /\bM2\b/.test(comb) || comb.includes('MINI FACTORY 2') || comb.includes('MINIFACTORY 2')) return 'MF2';
  if (comb.includes('MF3') || /\bM3\b/.test(comb) || comb.includes('MINI FACTORY 3') || comb.includes('MINIFACTORY 3')) return 'MF3';
  const fClean = folderName.trim();
  return fClean && fClean.toLowerCase() !== 'manpower data' ? fClean : 'MF1';
}

function mpParseCode(rawVal: any): { status: string; shift: string; raw: string } | null {
  if (rawVal === null || rawVal === undefined) return null;
  let s = String(rawVal).trim().toUpperCase();
  if (!s || ['NAN', 'NONE', 'NAT', '-', ''].includes(s)) return null;
  if (s.endsWith('.0')) s = s.slice(0, -2);

  if (['OFF', 'WO', 'WEEK OFF', 'WEEKLY OFF', 'HOLIDAY', 'H'].includes(s)) {
    return { status: 'OFF', shift: 'OFF', raw: s };
  }
  if (['1', 'S1', 'SHIFT 1', 'SHIFT A'].includes(s)) return { status: 'PRESENT', shift: 'Shift A (1st)', raw: s };
  if (['2', 'S2', 'SHIFT 2', 'SHIFT B'].includes(s)) return { status: 'PRESENT', shift: 'Shift B (2nd)', raw: s };
  if (['3', 'S3', 'SHIFT 3', 'SHIFT C'].includes(s)) return { status: 'PRESENT', shift: 'Shift C (3rd)', raw: s };
  if (['P', 'PRESENT', 'G', 'GEN', 'GENERAL'].includes(s)) return { status: 'PRESENT', shift: 'General', raw: s };

  if (['A1', 'AB1'].includes(s)) return { status: 'ABSENT', shift: 'Shift A (1st)', raw: s };
  if (['A2', 'AB2'].includes(s)) return { status: 'ABSENT', shift: 'Shift B (2nd)', raw: s };
  if (['A3', 'AB3'].includes(s)) return { status: 'ABSENT', shift: 'Shift C (3rd)', raw: s };
  if (['A', 'AB', 'ABS', 'ABSENT', 'UA'].includes(s)) return { status: 'ABSENT', shift: 'General', raw: s };

  if (['L1', 'PL1', 'CL1', 'SL1'].includes(s)) return { status: 'LEAVE', shift: 'Shift A (1st)', raw: s };
  if (['L2', 'PL2', 'CL2', 'SL2'].includes(s)) return { status: 'LEAVE', shift: 'Shift B (2nd)', raw: s };
  if (['L3', 'PL3', 'CL3', 'SL3'].includes(s)) return { status: 'LEAVE', shift: 'Shift C (3rd)', raw: s };
  if (['L', 'PL', 'CL', 'SL', 'CO', 'COMP-OFF', 'COMPOFF', 'LEAVE', 'EL', 'ML'].includes(s)) {
    return { status: 'LEAVE', shift: 'General', raw: s };
  }
  return null;
}

function loadManpowerRequirementDaily(periodDir: string, manpowerDir: string): Record<string, Record<string, number>> {
  const mpDirs = [manpowerDir, periodDir];
  let fReq: string | null = null;
  for (const d of mpDirs) {
    fReq = resolveExactFile(d, EXACT_FILES.manpower_req, false);
    if (fReq) break;
  }
  const result: Record<string, Record<string, number>> = {};
  if (!fReq) return result;

  try {
    const wb = XLSX.readFile(fReq);
    const monthNamesMap: Record<string, string> = {
      jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
      jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
    };
    for (const sh of wb.SheetNames) {
      const aoa = sheetToAoa(wb.Sheets[sh]);
      if (!aoa.length) continue;
      let hdrRow: number | null = null;
      let colToMonths: Record<number, { mNum: string; ymExact: string }> = {};

      for (let ri = 0; ri < Math.min(12, aoa.length); ri++) {
        const foundCols: Record<number, { mNum: string; ymExact: string }> = {};
        const rowArr = aoa[ri] || [];
        for (let ci = 0; ci < rowArr.length; ci++) {
          const val = rowArr[ci];
          if (val === null || val === undefined) continue;
          const s = String(val).trim();
          const low = s.toLowerCase();
          const mAbbr = low.slice(0, 3);
          if (mAbbr in monthNamesMap && !low.startsWith('mon')) {
            const yrMatch = low.match(/(20\d{2})/);
            const ymExact = yrMatch ? `${yrMatch[1]}-${monthNamesMap[mAbbr]}` : '';
            foundCols[ci] = { mNum: monthNamesMap[mAbbr], ymExact };
          }
        }
        if (Object.keys(foundCols).length > 0) {
          hdrRow = ri;
          colToMonths = foundCols;
          break;
        }
      }
      if (hdrRow === null) continue;

      for (let ri = hdrRow + 1; ri < aoa.length; ri++) {
        const rowArr = aoa[ri] || [];
        let lbl = '';
        for (let ci = 0; ci < Math.min(3, rowArr.length); ci++) {
          if (rowArr[ci] !== null && rowArr[ci] !== undefined && String(rowArr[ci]).trim()) {
            lbl = String(rowArr[ci]).trim();
            break;
          }
        }
        if (!lbl || ['no of days', 'no. of days', 'shared', 'dps', 'total', 'requirement', 'month', 'mini factory'].includes(lbl.toLowerCase())) {
          continue;
        }
        const uName = mpStrictFolderUnit('', lbl);
        for (const [ciStr, { mNum, ymExact }] of Object.entries(colToMonths)) {
          const ci = Number(ciStr);
          const vNum = toFloat(rowArr[ci]);
          if (vNum > 0) {
            if (!result[`M_${mNum}`]) result[`M_${mNum}`] = {};
            result[`M_${mNum}`][uName] = vNum;
            if (ymExact) {
              if (!result[ymExact]) result[ymExact] = {};
              result[ymExact][uName] = vNum;
            }
          }
        }
      }
    }
  } catch (e) {
    console.warn('[Manpower] Could not read Manpower Requirement.xlsx:', e);
  }
  return result;
}

function buildManpowerPayload(periodYm: string, defaultCutoffIso = '') {
  const { periodDir, manpowerDir } = getPeriodPaths(periodYm);
  const curYear = periodYm.slice(0, 4) || '2026';
  const curMonthYm = periodYm || DEFAULT_PERIOD_YM;
  if (!fs.existsSync(manpowerDir)) {
    return {
      available: false,
      folder_path: manpowerDir,
      cutoff_date: defaultCutoffIso,
      default_year: curYear,
      default_month: curMonthYm,
      years: [curYear],
      months: [curMonthYm],
      units: [],
      shifts: [],
      categories: [],
      dates: [],
      records: [],
      employees: [],
      requirements_by_month: {},
      working_days_by_month: { [curMonthYm]: 27 },
    };
  }

  const excelFiles: Array<{ folderLbl: string; fn: string; fpath: string }> = [];
  function walkMp(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walkMp(full);
      } else if (!entry.name.startsWith('~$')) {
        const ext = path.extname(entry.name).toLowerCase();
        if (['.xlsx', '.xls', '.xlsm'].includes(ext) && !entry.name.toLowerCase().includes('requirement')) {
          excelFiles.push({ folderLbl: path.basename(dir), fn: entry.name, fpath: full });
        }
      }
    }
  }
  walkMp(manpowerDir);

  const dailyEvents: any[] = [];
  const empProfiles: Record<string, any> = {};
  const mpActionsMap = getManpowerActionsMap(periodYm);

  for (const { folderLbl, fn, fpath } of excelFiles) {
    const unitName = mpStrictFolderUnit(folderLbl, fn);
    let wb: XLSXNamespace.WorkBook;
    try {
      wb = XLSX.readFile(fpath);
    } catch {
      continue;
    }

    for (const sh of wb.SheetNames) {
      const aoa = sheetToAoa(wb.Sheets[sh]);
      if (!aoa.length) continue;

      let hdrIdx: number | null = null;
      for (let ri = 0; ri < Math.min(15, aoa.length); ri++) {
        const vals = (aoa[ri] || [])
          .filter((v) => v !== null && v !== undefined)
          .map((v) => String(v).replace(/\s+/g, ' ').trim().toLowerCase());
        const hasEmp = vals.some((x) => x.includes('emp') || x.includes('s.no') || x.includes('sr') || x.includes('manpower') || x.includes('name'));
        const hasDt = vals.some((x) => x.includes('202') || x.includes('dec') || x.includes('nov') || x.includes('-26'));
        if (hasEmp && hasDt) {
          hdrIdx = ri;
          break;
        }
      }
      if (hdrIdx === null) continue;

      const { headers, rows } = aoaToObjects(aoa, hdrIdx);
      const cEmp = findCol(headers, ['Emp. No.', 'Emp No', 'Emp. No', 'Employee No', 'Emp Code', 'ID']);
      const cCat = findCol(headers, ['Category', 'Emp Category', 'Type', 'Designation', 'Grade', 'Roll']);
      const cName = findCol(headers, ['Employee Name', 'Manpower List', 'Name']) || headers[2];

      const dateCols: Array<{ origCol: string; dIso: string; dShort: string; dWd: string; dYr: string; dYm: string }> = [];
      for (const col of headers) {
        const dIso = parseExcelDateToIso(col);
        if (dIso && parseInt(dIso.slice(0, 4), 10) >= 2020) {
          dateCols.push({
            origCol: col,
            dIso,
            dShort: formatIsoToShort(dIso, true),
            dWd: getIsoWeekday(dIso),
            dYr: dIso.slice(0, 4),
            dYm: dIso.slice(0, 7),
          });
        }
      }
      if (!dateCols.length) continue;

      rows.forEach((r, idxR) => {
        const empNo = cEmp && r[cEmp] !== null ? String(r[cEmp]).trim().replace(/\.0$/, '') : `${unitName}_${idxR + 1}`;
        const empName = cName && r[cName] !== null ? String(r[cName]).trim() : '';
        if (!empName || ['nan', 'none', 'total', 'sub total', 'subtotal', 'grand total'].includes(empName.toLowerCase())) return;
        if (['total', 's.no', 'emp. no.'].includes(empNo.toLowerCase())) return;

        const empCat = cCat && r[cCat] !== null && cleanStr(r[cCat]) ? cleanStr(r[cCat]) : 'On-Roll';
        const empUid = `${unitName}::${empNo}`;
        if (!(empUid in empProfiles)) {
          empProfiles[empUid] = {
            uid: empUid,
            unit: unitName,
            emp_no: empNo,
            name: empName,
            category: empCat,
            timeline: {} as Record<string, any>,
          };
        }

        for (const { origCol, dIso, dShort, dWd, dYr, dYm } of dateCols) {
          const parsedCell = mpParseCode(r[origCol]);
          if (!parsedCell) continue;
          empProfiles[empUid].timeline[dIso] = {
            date: dIso,
            short: dShort,
            weekday: dWd,
            year: dYr,
            month: dYm,
            status: parsedCell.status,
            shift: parsedCell.shift,
            raw: parsedCell.raw,
          };
          dailyEvents.push({
            date: dIso,
            short: dShort,
            weekday: dWd,
            year: dYr,
            month: dYm,
            unit: unitName,
            emp_no: empNo,
            name: empName,
            category: empCat,
            shift: parsedCell.shift,
            status: parsedCell.status,
            raw: parsedCell.raw,
          });
        }
      });
    }
  }

  const allDatesMeta: Record<string, any> = {};
  dailyEvents.forEach((ev) => {
    if (!(ev.date in allDatesMeta)) {
      allDatesMeta[ev.date] = {
        date: ev.date,
        short: ev.short,
        weekday: ev.weekday,
        year: ev.year,
        month: ev.month,
      };
    }
  });
  const sortedDates = Object.keys(allDatesMeta).sort().map((d) => allDatesMeta[d]);
  const yearsAvail = Array.from(new Set(sortedDates.map((d) => d.year))).sort();
  const monthsAvail = Array.from(new Set(sortedDates.map((d) => d.month))).sort();

  const employeeList = Object.values(empProfiles)
    .sort((a: any, b: any) => a.unit.localeCompare(b.unit) || a.emp_no.localeCompare(b.emp_no))
    .map((prof: any) => {
      const tl = prof.timeline;
      const orderedDays = sortedDates.filter((d) => d.date in tl).map((d) => tl[d.date]);
      const presentD = orderedDays.filter((x) => x.status === 'PRESENT').length;
      const leaveD = orderedDays.filter((x) => x.status === 'LEAVE').length;
      const absentD = orderedDays.filter((x) => x.status === 'ABSENT').length;
      const offD = orderedDays.filter((x) => x.status === 'OFF').length;

      let maxConsecAbs = 0;
      let curStreak = 0;
      const absentDatesList: string[] = [];
      const shiftCounts: Record<string, number> = {};

      orderedDays.forEach((x) => {
        if (x.shift !== 'OFF') {
          shiftCounts[x.shift] = (shiftCounts[x.shift] || 0) + 1;
        }
        if (x.status === 'ABSENT') {
          curStreak += 1;
          maxConsecAbs = Math.max(maxConsecAbs, curStreak);
          absentDatesList.push(`${x.short} (${x.raw})`);
        } else if (x.status !== 'OFF') {
          curStreak = 0;
        }
      });

      const primaryShift = Object.keys(shiftCounts).sort((a, b) => shiftCounts[b] - shiftCounts[a])[0] || 'General';
      const isChronic = maxConsecAbs >= 3 || absentD >= 3;
      const savedAct = mpActionsMap[prof.uid] || { hr_status: '', supervisor_action: '' };

      return {
        uid: prof.uid,
        unit: prof.unit,
        emp_no: prof.emp_no,
        name: prof.name,
        category: prof.category,
        primary_shift: primaryShift,
        present_days: presentD,
        leave_days: leaveD,
        absent_days: absentD,
        off_days: offD,
        max_consec_absent: maxConsecAbs,
        is_chronic: isChronic,
        absent_dates: absentDatesList.length ? absentDatesList.join(', ') : '--',
        hr_status: savedAct.hr_status,
        supervisor_action: savedAct.supervisor_action,
      };
    });

  const reqByMonth = loadManpowerRequirementDaily(periodDir, manpowerDir);
  const units = Array.from(new Set(dailyEvents.map((r) => r.unit))).sort();
  const shifts = ['Shift A (1st)', 'Shift B (2nd)', 'Shift C (3rd)', 'General'].filter((s) =>
    dailyEvents.some((r) => r.shift === s)
  );
  const categories = Array.from(new Set(dailyEvents.map((r) => r.category))).sort();

  const calWorkDaysByYm: Record<string, number> = {};
  const fCalMp = resolveExactFile(periodDir, EXACT_FILES.calendar, false);
  if (fCalMp) {
    try {
      const { records: calRecs } = loadCalendarRecords(fCalMp);
      for (const c of calRecs) {
        if (!c.date || c.date.length < 7) continue;
        const ym = c.date.slice(0, 7);
        calWorkDaysByYm[ym] = (calWorkDaysByYm[ym] || 0) + (c.is_working ? 1 : 0);
      }
    } catch (e) {
      console.warn('[WARNING] Could not compute calendar working days in manpower payload:', e);
    }
  }

  return {
    available: dailyEvents.length > 0,
    folder_path: manpowerDir,
    cutoff_date: sortedDates.length ? sortedDates[sortedDates.length - 1].date : defaultCutoffIso,
    default_year: yearsAvail[yearsAvail.length - 1] || curYear,
    default_month: monthsAvail[monthsAvail.length - 1] || curMonthYm,
    years: yearsAvail.length ? yearsAvail : [curYear],
    months: monthsAvail.length ? monthsAvail : [curMonthYm],
    units,
    shifts,
    categories,
    dates: sortedDates,
    records: dailyEvents,
    employees: employeeList,
    requirements_by_month: reqByMonth,
    working_days_by_month: Object.keys(calWorkDaysByYm).length ? calWorkDaysByYm : { [curMonthYm]: 27 },
  };
}

// ============================================================================
// DAILY EXECUTIVE UPDATE ENGINE + UNIFIED BUILD_STRICT_DATA(periodYm)
// ============================================================================
export function buildStrictData(periodYm = DEFAULT_PERIOD_YM) {
  const { periodYm: safeYm, periodDir } = getPeriodPaths(periodYm);
  registerPeriodInRegistry(safeYm);

  // Compute & store CRM Rollover output in this month's SQLite DB (no XLSX generated)
  computeAndStoreCrmRollover(safeYm);

  const fPlan = resolveExactFile(periodDir, EXACT_FILES.prod_plan, false);
  const fDemand = resolveExactFile(periodDir, EXACT_FILES.demand, false);
  const fMb51 = resolveExactFile(periodDir, EXACT_FILES.mb51, false);
  const fPrice = resolveExactFile(periodDir, EXACT_FILES.price, false);
  const fCal = resolveExactFile(periodDir, EXACT_FILES.calendar, false);
  const fMaster = resolveExactFile(periodDir, EXACT_FILES.master, false);

  const mergedPlanRowsEarly = loadMergedProductionPlanRows(safeYm);
  const teamLeaderActualsEarly = getShiftActualsFromDb(safeYm);

  const missingCoreFiles: string[] = [];
  if (!fPlan && mergedPlanRowsEarly.length === 0) missingCoreFiles.push('Production Plan.xlsx');
  if (!fDemand) missingCoreFiles.push('Demand.xlsx');
  if (!fMb51) missingCoreFiles.push('Mb51.xlsx');
  if (!fPrice) missingCoreFiles.push('Price.xlsx');

  if (missingCoreFiles.length > 0) {
    const { records: calRecords, totalWorkingDays } = loadCalendarRecords(fCal);
    const fallbackDate = calRecords.length ? calRecords[0].date : `${safeYm}-01`;
    const deviations = getDeviationsFromDb(safeYm).filter((d) => isValidMf(d['Mini Factory']));
    const todayEscalations = getTodayEscalationsFromDb(safeYm);
    const callouts = getCalloutsFromDb(safeYm);
    const manpowerPayload = buildManpowerPayload(safeYm, fallbackDate);
    const rmpmPayload = buildCriticalRmpmPayload(periodDir, [], fallbackDate);
    return {
      meta: {
        period_ym: safeYm,
        period_label: formatPeriodLabel(safeYm),
        input_dir: periodDir,
        default_ref_date: fallbackDate,
        default_today_date: fallbackDate,
        plan_dates: calRecords.map((c) => c.date),
        tz_info: {
          used_time_shift: false,
          tz_source: loadTzConfigFromCalendar(fCal).source,
          shift_day_start: '07:30',
          total_rows: 0,
          shifted_rows: 0,
          shift_qty: { A: 0, B: 0, C: 0 },
          cols: { part: '', mvt: '', qty: '', pstng_date: '', entry_date: '', time: 'NOT FOUND' },
        },
        server_today: getPlantTodayIso(),
        total_working_days: totalWorkingDays,
        minifactories: Array.from(new Set(mergedPlanRowsEarly.map((r) => r.mf).filter(isValidMf))).sort(),
        calendar: calRecords,
        has_crm_rollover: false,
        missing_files: missingCoreFiles,
        db_summary: getPeriodDbSummary(safeYm),
        periods: listAllPeriods(),
      },
      products: [],
      daily_events: [],
      daily_reconciliation: [],
      deviations,
      today_escalations: todayEscalations,
      callouts,
      manpower_actions: getManpowerActionsMap(safeYm),
      planner_rows: mergedPlanRowsEarly,
      team_leader_actuals: teamLeaderActualsEarly,
      workflow_audit_log: getWorkflowAuditLogFromDb(safeYm),
      rmpm: rmpmPayload,
      crm: { available: false, cutoff_date: fallbackDate, cutoff_week: 1, weeks: [], lines: [], rows: [] },
      daily_exec: { cutoff_date: fallbackDate, lines: [], part_daily: [], weekly: [], week_parts: [], crm_daily_act: [], calendar_weeks: [] },
      manpower: manpowerPayload,
      missing_price_exceptions: [],
    };
  }

  // A. Price.xlsx & Master.xlsx
  const wbPrice = XLSX.readFile(fPrice!);
  const { headers: pHeaders, rows: pRows } = aoaToObjects(sheetToAoa(wbPrice.Sheets[wbPrice.SheetNames[0]]), 0);
  const cPPart = findCol(pHeaders, ['Part #', 'Part Number', 'Material Number', 'Material', 'Product Number'], true, 'Price.xlsx')!;
  const cPVal = findCol(pHeaders, ['Sales price / Unit', 'Sales price', 'Unit Price', 'Price', 'Rate'], true, 'Price.xlsx')!;
  const cPName = findCol(pHeaders, ['Product name', 'Description', 'Products']);

  const priceMap: Record<string, number> = {};
  const priceDescMap: Record<string, string> = {};
  for (const r of pRows) {
    const p = cleanPartNo(r[cPPart]);
    const v = toFloat(r[cPVal]);
    if (p) {
      if (v > 0) priceMap[p] = v;
      if (cPName && !(p in priceDescMap)) {
        const nm = cleanStr(r[cPName]);
        if (nm) priceDescMap[p] = nm;
      }
    }
  }

  const masterMap: Record<string, { Description: string; Line: string; Minifactory: string }> = {};
  if (fMaster) {
    const wbMaster = XLSX.readFile(fMaster);
    const { headers: mHeaders, rows: mRows } = aoaToObjects(sheetToAoa(wbMaster.Sheets[wbMaster.SheetNames[0]]), 0);
    const cMPart = findCol(mHeaders, ['Part #', 'Part Number', 'Material Number', 'Material', 'Product Number']);
    const cMDesc = findCol(mHeaders, ['Description', 'Material Description', 'Product Name']);
    const cMLine = findCol(mHeaders, ['Line', 'Production Line']);
    const cMMf = findCol(mHeaders, ['Minifactory', 'Mini Factory', 'MF']);
    if (cMPart) {
      for (const r of mRows) {
        const p = cleanPartNo(r[cMPart]);
        if (p) {
          const rawMf = cMMf ? cleanStr(r[cMMf]) : '';
          masterMap[p] = {
            Description: cMDesc ? cleanStr(r[cMDesc]) : '',
            Line: cMLine ? cleanStr(r[cMLine]) : '',
            Minifactory: isValidMf(rawMf) ? rawMf : '',
          };
        }
      }
    }
  }

  // B. Calendar.xlsx + optional TZ_Config sheet
  const { records: calRecords, totalWorkingDays } = loadCalendarRecords(fCal);
  const tzCfg = loadTzConfigFromCalendar(fCal);

  // C. MB51.xlsx (with CET/CEST -> IST & 07:30 shift-day conversion)
  const { records: mb51Rows, tzMeta } = loadMb51Records(fMb51!, tzCfg);
  const mb51DescMap: Record<string, string> = {};
  mb51Rows.forEach((m) => {
    if (m.desc && !(m.part in mb51DescMap)) {
      mb51DescMap[m.part] = m.desc;
    }
  });

  // D. Demand.xlsx
  const { headers: dHeaders, rows: dRows } = readExcelSmartHeader(fDemand!, ['Part', 'Product', 'Plan', 'Target']);
  const cDPart = findCol(dHeaders, ['Part #', 'Part Number', 'Material', 'Product Number'], true, 'Demand.xlsx')!;
  const cDProd = findCol(dHeaders, ['Products', 'Product', 'Description', 'Product Name']);
  const cDMf = findCol(dHeaders, ['Mini Factory', 'Minifactory', 'MF']);
  const cDPlan = findCol(dHeaders, ['Dec Production plan', 'Nov Production plan', 'Production plan', 'Production Plan', 'Monthly Plan', 'Plan']);
  const cDTgt = findCol(dHeaders, ['Target 100%', 'Target', '100% Target']);

  const demandMonthMap: Record<string, number> = {};
  const demandDescMap: Record<string, string> = {};
  const demandMfMap: Record<string, string> = {};

  for (const r of dRows) {
    const p = cleanPartNo(r[cDPart]);
    if (!p) continue;
    const plV = cDPlan ? toFloat(r[cDPlan]) : 0.0;
    const tgV = cDTgt ? toFloat(r[cDTgt]) : 0.0;
    const effDemand = plV > 0 ? plV : tgV;
    if (effDemand > 0) {
      demandMonthMap[p] = (demandMonthMap[p] || 0.0) + effDemand;
    }
    if (cDProd && !(p in demandDescMap)) {
      const ds = cleanStr(r[cDProd]);
      if (ds) demandDescMap[p] = ds;
    }
    if (cDMf && !(p in demandMfMap)) {
      const dmf = cleanStr(r[cDMf]);
      if (isValidMf(dmf)) demandMfMap[p] = dmf;
    }
  }

  // E. Production Plan (Merged Production Plan.xlsx + Manual SQLite Planner Entries)
  const planRows = mergedPlanRowsEarly;
  const planPartMap: Record<string, { Mini_Factory: string; Product_Name: string; Line: string; Total_Plan_Sheet_Qty: number }> = {};
  const explicitDayPartMap: Record<string, number> = {};
  const planShiftPartMap: Record<string, { a: number; b: number; c: number }> = {};

  for (const pr of planRows) {
    if (!(pr.part in planPartMap)) {
      planPartMap[pr.part] = {
        Mini_Factory: isValidMf(pr.mf) ? pr.mf : '',
        Product_Name: pr.name || '',
        Line: pr.line || '',
        Total_Plan_Sheet_Qty: 0.0,
      };
    } else {
      if (!planPartMap[pr.part].Mini_Factory && isValidMf(pr.mf)) planPartMap[pr.part].Mini_Factory = pr.mf;
      if (!planPartMap[pr.part].Product_Name && pr.name) planPartMap[pr.part].Product_Name = pr.name;
      if (!planPartMap[pr.part].Line && pr.line) planPartMap[pr.part].Line = pr.line;
    }
    planPartMap[pr.part].Total_Plan_Sheet_Qty += pr.plan_qty;
    if (pr.date) {
      const dk = `${pr.date}::${pr.part}`;
      explicitDayPartMap[dk] = (explicitDayPartMap[dk] || 0.0) + pr.plan_qty;
      if (!planShiftPartMap[dk]) planShiftPartMap[dk] = { a: 0, b: 0, c: 0 };
      planShiftPartMap[dk].a += Number(pr.shift_a || 0);
      planShiftPartMap[dk].b += Number(pr.shift_b || 0);
      planShiftPartMap[dk].c += Number(pr.shift_c || 0);
    }
  }

  const validMb51Dates = Array.from(new Set(mb51Rows.map((m) => m.date).filter(Boolean))).sort();
  const defaultRefDate = validMb51Dates.length ? validMb51Dates[validMb51Dates.length - 1] : (calRecords[0]?.date || `${safeYm}-01`);

  // Compute v40 Today's Plan default date and combined plan_dates list
  const validPlanDates = Array.from(new Set(planRows.map((pr) => pr.date).filter(Boolean))).sort();
  const allPlanDatesList = Array.from(new Set([...calRecords.map((c) => c.date), ...validPlanDates])).sort();
  const plantTodayIso = getPlantTodayIso();
  let defaultTodayDate = defaultRefDate;
  if (allPlanDatesList.includes(plantTodayIso)) {
    defaultTodayDate = plantTodayIso;
  } else if (validPlanDates.length > 0) {
    const nextPlanAfterRef = validPlanDates.find((d) => d > defaultRefDate);
    defaultTodayDate = nextPlanAfterRef || validPlanDates[validPlanDates.length - 1];
  } else {
    const nextCalAfterRef = allPlanDatesList.find((d) => d > defaultRefDate);
    defaultTodayDate = nextCalAfterRef || allPlanDatesList[allPlanDatesList.length - 1] || defaultRefDate;
  }

  // E2. CRM Weekly Rollover Payload (persisted in SQLite DB)
  const crmFull = buildCrmRolloverPayload(periodDir, calRecords, mb51Rows, masterMap, priceMap, defaultRefDate);
  const crmDailyPlanMap = crmFull.daily_plan_map;
  const crmPartMetaMap = crmFull.part_meta_map;

  // F. Product Catalog (Reference Sheet = Production Plan.xlsx + Machining parts)
  const mb51TotalByPart: Record<string, number> = {};
  mb51Rows.forEach((m) => {
    mb51TotalByPart[m.part] = (mb51TotalByPart[m.part] || 0.0) + m.qty;
  });

  const machMasterParts = Object.keys(masterMap).filter((p) =>
    String(masterMap[p]?.Minifactory || '').toLowerCase().includes('machining')
  );
  const machCrmParts = Object.keys(crmPartMetaMap).filter((p) =>
    String(crmPartMetaMap[p]?.mf || '').toLowerCase().includes('machining')
  );

  const candidateParts = Array.from(
    new Set([
      ...Object.keys(planPartMap),
      ...machMasterParts,
      ...machCrmParts,
    ])
  ).sort();

  const productCatalog: any[] = [];
  const validPartLookup: Record<string, any> = {};
  const missingPriceExceptions: any[] = [];

  for (const partNo of candidateParts) {
    const pInfo = planPartMap[partNo] || { Mini_Factory: '', Product_Name: '', Line: '', Total_Plan_Sheet_Qty: 0 };
    const cInfo = crmPartMetaMap[partNo] || {};
    const mInfo = masterMap[partNo] || { Description: '', Line: '', Minifactory: '' };

    const mfCandidate = pInfo.Mini_Factory || mInfo.Minifactory || demandMfMap[partNo] || cInfo.mf || '';
    if (!isValidMf(mfCandidate)) continue;
    const mf = mfCandidate.trim();

    const prodName =
      pInfo.Product_Name ||
      mInfo.Description ||
      priceDescMap[partNo] ||
      demandDescMap[partNo] ||
      cInfo.desc ||
      mb51DescMap[partNo] ||
      partNo;

    const sheetPlanQ = Number(pInfo.Total_Plan_Sheet_Qty || 0.0);
    const demandQ = Number(demandMonthMap[partNo] || 0.0);
    const totMonthPlanQ = demandQ > 0 ? demandQ : sheetPlanQ;
    const totActualQ = Number(mb51TotalByPart[partNo] || 0.0);

    const unitPrice = Number(priceMap[partNo] || 0.0);
    const lineName = mInfo.Line || cInfo.line || pInfo.Line || mf;

    // Exception Report: Part present in Production Plan / Machining without rate in Price.xlsx
    if (!(partNo in priceMap) || unitPrice <= 0) {
      missingPriceExceptions.push({
        mf,
        line: lineName,
        part: partNo,
        name: prodName,
        prod_plan_qty: Number(sheetPlanQ.toFixed(2)),
        demand_qty: Number(demandQ.toFixed(2)),
        actual_qty: Number(totActualQ.toFixed(2)),
        price_status: !(partNo in priceMap) ? 'Missing in Price.xlsx' : 'Zero / Invalid Rate (0.00)',
      });
    }

    const pObj: any = {
      key: `PART::${mf}::${partNo}`,
      mf,
      line: lineName,
      part: partNo,
      name: prodName,
      unit_price: Number(unitPrice.toFixed(4)),
      tot_month_plan_q: Number(totMonthPlanQ.toFixed(2)),
      tot_month_plan_v: Number((totMonthPlanQ * unitPrice).toFixed(2)),
      sheet_total_plan_q: Number(sheetPlanQ.toFixed(2)),
      daily_act: {} as Record<string, number>,
    };
    productCatalog.push(pObj);
    validPartLookup[partNo] = pObj;
  }

  // SAP MB51 day-level and shift-level posted quantities (strictly separate from Team Leader shift entries)
  const actualDayPartMap: Record<string, number> = {};
  const actualShiftPartMap: Record<string, number> = {};
  mb51Rows.forEach((m) => {
    if (!m.date || !m.part) return;
    const dk = `${m.date}::${m.part}`;
    actualDayPartMap[dk] = (actualDayPartMap[dk] || 0.0) + m.qty;
    if (m.shift === 'A' || m.shift === 'B' || m.shift === 'C') {
      const sk = `${m.date}::${m.part}::${m.shift}`;
      actualShiftPartMap[sk] = (actualShiftPartMap[sk] || 0.0) + m.qty;
    }
    if (m.part in validPartLookup) {
      validPartLookup[m.part].daily_act[m.date] = Number(
        ((validPartLookup[m.part].daily_act[m.date] || 0) + m.qty).toFixed(2)
      );
    }
  });

  // Cumulate Team Leader shift entries (A + B + C) to Day level separately from SAP MB51
  const tlDayPartMap: Record<string, number> = {};
  const reconMap: Record<string, any> = {};
  const getReconRow = (date: string, mf: string, line: string, part: string, name: string) => {
    const rk = `${date}::${normalizeMfShort(mf)}::${part}`;
    if (!reconMap[rk]) {
      reconMap[rk] = {
        date,
        mf,
        line: line || mf,
        part,
        name: name || part,
        plan_a: 0,
        plan_b: 0,
        plan_c: 0,
        day_plan_q: 0,
        tl_a: 0,
        tl_b: 0,
        tl_c: 0,
        tl_day_q: 0,
        sap_mb51_q: 0,
        sap_vs_tl_delta: 0,
        effective_act_q: 0,
        actual_source: 'NONE',
        is_unplanned: false,
      };
    }
    return reconMap[rk];
  };

  (planRows || []).forEach((pr: any) => {
    if (!pr.date || !pr.part || !pr.mf) return;
    const rr = getReconRow(pr.date, pr.mf, pr.line || pr.mf, pr.part, pr.name || pr.part);
    rr.plan_a += Number(pr.shift_a || 0);
    rr.plan_b += Number(pr.shift_b || 0);
    rr.plan_c += Number(pr.shift_c || 0);
    rr.day_plan_q = rr.plan_a + rr.plan_b + rr.plan_c;
  });

  (teamLeaderActualsEarly || []).forEach((tl: any) => {
    if (!tl.date || !tl.part || !tl.mf) return;
    const dk = `${tl.date}::${tl.part}`;
    const q = Number(tl.actual_qty || 0);
    tlDayPartMap[dk] = (tlDayPartMap[dk] || 0) + q;
    const rr = getReconRow(tl.date, tl.mf, tl.line || tl.mf, tl.part, tl.name || tl.part);
    const sh = String(tl.shift || '').toUpperCase();
    if (sh === 'A') rr.tl_a += q;
    else if (sh === 'B') rr.tl_b += q;
    else if (sh === 'C') rr.tl_c += q;
    rr.tl_day_q = rr.tl_a + rr.tl_b + rr.tl_c;
    if (tl.is_unplanned || rr.day_plan_q <= 0) rr.is_unplanned = true;
  });

  // Attach day-level SAP MB51 posted qty and compute Delta + Effective Actual (SAP replaces TL when posted)
  Object.entries(actualDayPartMap).forEach(([dk, mbQty]) => {
    const [dStr, pStr] = dk.split('::');
    const prod = validPartLookup[pStr];
    if (!prod) return;
    const rr = getReconRow(dStr, prod.mf, prod.line || prod.mf, pStr, prod.name || pStr);
    rr.sap_mb51_q = Number(mbQty.toFixed(2));
  });

  const dailyReconciliation = Object.values(reconMap)
    .map((rr: any) => {
      const dk = `${rr.date}::${rr.part}`;
      const mbQty = Number((actualDayPartMap[dk] || rr.sap_mb51_q || 0).toFixed(2));
      rr.sap_mb51_q = mbQty;
      rr.tl_day_q = Number(rr.tl_day_q.toFixed(2));
      rr.sap_vs_tl_delta = Number((mbQty - rr.tl_day_q).toFixed(2));
      // SAP Posted quantity replaces TL produced quantity once posted in MB51
      if (mbQty > 0) {
        rr.effective_act_q = mbQty;
        rr.actual_source = 'SAP_MB51';
      } else if (rr.tl_day_q > 0) {
        rr.effective_act_q = rr.tl_day_q;
        rr.actual_source = 'TL_PENDING_SAP';
      } else {
        rr.effective_act_q = 0;
        rr.actual_source = 'NONE';
      }
      return rr;
    })
    .sort((a: any, b: any) => {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      if (a.mf !== b.mf) return a.mf.localeCompare(b.mf);
      return a.part.localeCompare(b.part);
    });

  const activeDpKeys = Array.from(
    new Set([
      ...Object.keys(explicitDayPartMap).filter((k) => k.split('::')[1] in validPartLookup),
      ...Object.keys(crmDailyPlanMap).filter((k) => k.split('::')[1] in validPartLookup),
      ...Object.keys(actualDayPartMap).filter((k) => k.split('::')[1] in validPartLookup),
      ...Object.keys(tlDayPartMap).filter((k) => k.split('::')[1] in validPartLookup),
    ])
  ).sort();

  const dailyPartEvents = activeDpKeys.map((dk) => {
    const [dStr, pStr] = dk.split('::');
    const shQ = Number(explicitDayPartMap[dk] || 0.0);
    const crmQ = Number(crmDailyPlanMap[dk] || 0.0);
    const sapQ = Number((actualDayPartMap[dk] || 0.0).toFixed(2));
    const tlQ = Number((tlDayPartMap[dk] || 0.0).toFixed(2));
    const spShift = planShiftPartMap[dk] || { a: 0, b: 0, c: 0 };
    const actA = Number((actualShiftPartMap[`${dk}::A`] || 0.0).toFixed(2));
    const actB = Number((actualShiftPartMap[`${dk}::B`] || 0.0).toFixed(2));
    const actC = Number((actualShiftPartMap[`${dk}::C`] || 0.0).toFixed(2));
    // Official actual: SAP MB51 posted quantity replaces TL actual produced quantity when posted
    const effectiveActQ = sapQ > 0 ? sapQ : tlQ;
    return {
      date: dStr,
      part: pStr,
      plan_q: Number(shQ.toFixed(2)),
      sheet_plan_q: Number(shQ.toFixed(2)),
      crm_plan_q: Number(crmQ.toFixed(2)),
      shift_a: Number(spShift.a.toFixed(2)),
      shift_b: Number(spShift.b.toFixed(2)),
      shift_c: Number(spShift.c.toFixed(2)),
      act_shift_a: actA,
      act_shift_b: actB,
      act_shift_c: actC,
      act_q: effectiveActQ,
      sap_mb51_q: sapQ,
      tl_day_q: tlQ,
      sap_vs_tl_delta: Number((sapQ - tlQ).toFixed(2)),
      actual_source: sapQ > 0 ? 'SAP_MB51' : (tlQ > 0 ? 'TL_PENDING_SAP' : 'NONE'),
    };
  });

  // Week parts for DEU Gantt
  const weekPartRows: any[] = [];
  const weeklySummary: any[] = [];
  crmFull.weeks.forEach((wMeta) => {
    const wNo = wMeta.week_no;
    let wBaseQ = 0, wRollQ = 0, wAdjQ = 0, wActQ = 0;
    let wBaseV = 0, wRollV = 0, wAdjV = 0, wActV = 0;

    crmFull.rows.forEach((r: any) => {
      const wd = r.weeks[String(wNo)] || { base: 0, carryover: 0, adj: 0, act: 0 };
      const mfShort = normalizeMfShort(r.mf);
      const pr = mfShort === 'M/C' ? 0.0 : Number(r.unit_price || 0);
      const bq = Number(wd.base || 0);
      const rq = Number(wd.carryover || 0);
      const pq = Number(wd.adj || 0);
      const aq = Number(wd.act || 0);

      wBaseQ += bq; wRollQ += rq; wAdjQ += pq; wActQ += aq;
      wBaseV += bq * pr; wRollV += rq * pr; wAdjV += pq * pr; wActV += aq * pr;

      weekPartRows.push({
        week_no: wNo,
        label: `WK${wNo}`,
        range: wMeta.range,
        mf: mfShort,
        line: r.line,
        part: r.part,
        base_q: Number(bq.toFixed(2)),
        rollover_q: Number(rq.toFixed(2)),
        plan_q: Number(pq.toFixed(2)),
        act_q: Number(aq.toFixed(2)),
        base_v: Number((bq * pr).toFixed(2)),
        rollover_v: Number((rq * pr).toFixed(2)),
        plan_v: Number((pq * pr).toFixed(2)),
        act_v: Number((aq * pr).toFixed(2)),
      });
    });

    weeklySummary.push({
      week_no: wNo,
      label: `WK${wNo}`,
      range: wMeta.range,
      base_q: Number(wBaseQ.toFixed(2)),
      rollover_q: Number(wRollQ.toFixed(2)),
      plan_q: Number(wAdjQ.toFixed(2)),
      act_q: Number(wActQ.toFixed(2)),
      base_v: Number(wBaseV.toFixed(2)),
      rollover_v: Number(wRollV.toFixed(2)),
      plan_v: Number(wAdjV.toFixed(2)),
      act_v: Number(wActV.toFixed(2)),
      pva_q_pct: wAdjQ > 0 ? Number(((wActQ / wAdjQ) * 100).toFixed(1)) : 0.0,
      pva_v_pct: wAdjV > 0 ? Number(((wActV / wAdjV) * 100).toFixed(1)) : 0.0,
    });
  });

  // Daily Executive Update Payload
  // Compute Machining (M/C) daily Prorata CRM Plan across working days in Calendar.xlsx
  const mcProrataDayPartMap: Record<string, number> = {};
  const workingCalDates = calRecords.filter((c) => Number(c.is_working) === 1).map((c) => c.date);
  const totCalWorkDays = Math.max(1, workingCalDates.length);
  if (weekPartRows.length && workingCalDates.length) {
    const mcPartCrmTot: Record<string, number> = {};
    for (const wp of weekPartRows) {
      if (wp.mf === 'M/C') {
        const ptId = String(wp.part);
        mcPartCrmTot[ptId] = (mcPartCrmTot[ptId] || 0.0) + Number(wp.base_q || 0.0);
      }
    }
    for (const [ptId, totCrmQ] of Object.entries(mcPartCrmTot)) {
      if (totCrmQ <= 0) continue;
      const dailyProrataQ = totCrmQ / totCalWorkDays;
      for (const dIso of workingCalDates) {
        const dk = `${dIso}::${ptId}`;
        mcProrataDayPartMap[dk] = (mcProrataDayPartMap[dk] || 0.0) + dailyProrataQ;
      }
    }
  }

  const partDailyRecords: any[] = [];
  const allDailyDates = Array.from(
    new Set([
      ...planRows.map((p) => p.date).filter(Boolean),
      ...mb51Rows.map((m) => m.date).filter(Boolean),
      ...workingCalDates,
    ])
  ).sort();

  for (const dIso of allDailyDates) {
    const dShort = formatIsoToShort(dIso, true);
    for (const pObj of productCatalog) {
      const dk = `${dIso}::${pObj.part}`;
      const mfShort = normalizeMfShort(pObj.mf);
      const isMach = mfShort === 'M/C';
      const pQ = Number(explicitDayPartMap[dk] || 0.0) + (isMach ? Number(mcProrataDayPartMap[dk] || 0.0) : 0.0);
      const aQ = Number(actualDayPartMap[dk] || 0.0);
      if (pQ === 0 && aQ === 0) continue;
      const pr = isMach ? 0.0 : pObj.unit_price;
      partDailyRecords.push({
        date: dIso,
        short: dShort,
        mf: mfShort,
        line: pObj.line,
        part: pObj.part,
        name: pObj.name,
        price: pObj.unit_price,
        plan_q: Number(pQ.toFixed(2)),
        act_q: Number(aQ.toFixed(2)),
        plan_v: Number((pQ * pr).toFixed(2)),
        act_v: Number((aQ * pr).toFixed(2)),
      });
    }
  }

  // Part-date MB51 actuals for CRM Weekly Gantt dynamic cutoff till selectedDate
  const dateToWeekMap: Record<string, number> = {};
  const calendarWeeksRows = calRecords.map((c) => {
    const dayNum = parseInt((c.date || '').split('-')[2] || '1', 10) || 1;
    const wNo = Number(c.week_no) > 0 ? Number(c.week_no) : Math.floor((dayNum - 1) / 7) + 1;
    dateToWeekMap[c.date] = wNo;
    return {
      date: c.date,
      short: c.short_date || formatIsoToShort(c.date, true),
      day_num: dayNum,
      week_no: wNo,
      is_working: Number(c.is_working),
    };
  });

  const crmDailyActAgg: Record<string, { date: string; week_no: number; part: string; act_q: number }> = {};
  mb51Rows.forEach((m) => {
    if (!m.date || !m.part) return;
    const dayNum = parseInt(m.date.split('-')[2] || '1', 10) || 1;
    const wNo = dateToWeekMap[m.date] || Math.floor((dayNum - 1) / 7) + 1;
    const k = `${m.date}::${wNo}::${m.part}`;
    if (!crmDailyActAgg[k]) {
      crmDailyActAgg[k] = { date: m.date, week_no: wNo, part: m.part, act_q: 0.0 };
    }
    crmDailyActAgg[k].act_q += m.qty;
  });
  const crmDailyActRecords = Object.values(crmDailyActAgg).map((r) => ({
    ...r,
    act_q: Number(r.act_q.toFixed(2)),
  }));

  const minifactories = Array.from(new Set(productCatalog.map((p) => p.mf).filter(isValidMf))).sort();
  const deviations = getDeviationsFromDb(safeYm).filter((d) => isValidMf(d['Mini Factory']));
  const todayEscalations = getTodayEscalationsFromDb(safeYm);
  const callouts = getCalloutsFromDb(safeYm);
  const manpowerActions = getManpowerActionsMap(safeYm);
  const rmpmPayload = buildCriticalRmpmPayload(periodDir, mb51Rows, defaultRefDate);
  const manpowerPayload = buildManpowerPayload(safeYm, defaultRefDate);

  const allLines = Array.from(
    new Set([
      ...productCatalog.map((p) => p.line),
      ...weekPartRows.map((w) => w.line),
    ].filter(Boolean))
  ).sort();

  const finalPayload = {
    meta: {
      period_ym: safeYm,
      period_label: formatPeriodLabel(safeYm),
      input_dir: periodDir,
      default_ref_date: defaultRefDate,
      default_today_date: defaultTodayDate,
      plan_dates: allPlanDatesList,
      tz_info: tzMeta,
      server_today: plantTodayIso,
      total_working_days: totalWorkingDays,
      minifactories,
      calendar: calRecords,
      has_crm_rollover: Boolean(crmFull.available),
      missing_files: [] as string[],
      db_summary: getPeriodDbSummary(safeYm),
      periods: listAllPeriods(),
    },
    products: productCatalog,
    daily_events: dailyPartEvents,
    daily_reconciliation: dailyReconciliation,
    deviations,
    today_escalations: todayEscalations,
    callouts,
    manpower_actions: manpowerActions,
    planner_rows: planRows,
    team_leader_actuals: teamLeaderActualsEarly,
    workflow_audit_log: getWorkflowAuditLogFromDb(safeYm),
    rmpm: rmpmPayload,
    crm: {
      available: crmFull.available,
      cutoff_date: crmFull.cutoff_date,
      cutoff_week: crmFull.cutoff_week,
      weeks: crmFull.weeks,
      lines: crmFull.lines,
      rows: crmFull.rows,
      rollover_meta: (() => {
        try {
          const saved = getCrmRolloverFromDb(safeYm);
          return saved ? { ...saved.meta, updated_at: saved.updated_at } : null;
        } catch {
          return null;
        }
      })(),
    },
    daily_exec: {
      cutoff_date: defaultRefDate,
      lines: allLines,
      part_daily: partDailyRecords,
      weekly: weeklySummary,
      week_parts: weekPartRows,
      crm_daily_act: crmDailyActRecords,
      calendar_weeks: calendarWeeksRows,
    },
    manpower: manpowerPayload,
    missing_price_exceptions: missingPriceExceptions,
  };

  // Persist snapshot metadata into this month's SQLite database
  saveDashboardSnapshotToDb(safeYm, defaultRefDate, productCatalog.length, deviations.length, {
    period_ym: safeYm,
    default_ref_date: defaultRefDate,
    products_count: productCatalog.length,
    deviations_count: deviations.length,
    crm_rows: crmFull.rows.length,
  });
  finalPayload.meta.db_summary = getPeriodDbSummary(safeYm);
  finalPayload.meta.periods = listAllPeriods();

  return finalPayload;
}

export function buildScopedDataForUser(periodYm: string, user: SafeUser) {
  const full = buildStrictData(periodYm);

  const emptyDailyExec = { cutoff_date: full.meta.default_ref_date, lines: [], part_daily: [], weekly: [], week_parts: [], crm_daily_act: [], calendar_weeks: [] };
  const canSeeMissingPrice = user.role === 'DATA_ADMIN' || user.role === 'PLANT_HEAD';

  // 1. TEAM LEADER: Assigned Mini Factory & Shift — V10 (Team Leader Shift Entry) ONLY
  if (user.role === 'TEAM_LEADER') {
    const scopedProducts = (full.products || []).filter((p: any) => mfMatches(user.assigned_mf, p.mf));
    return {
      meta: { ...full.meta, minifactories: [user.assigned_mf] },
      products: scopedProducts,
      daily_events: [],
      daily_reconciliation: [],
      deviations: (full.deviations || []).filter(
        (d: any) => mfMatches(user.assigned_mf, d['Mini Factory']) && (!d.Shift || d.Shift === 'ALL' || shiftMatches(user.assigned_shift, d.Shift))
      ),
      today_escalations: [],
      callouts: [],
      manpower_actions: {},
      planner_rows: (full.planner_rows || []).filter((r: any) => mfMatches(user.assigned_mf, r.mf)),
      team_leader_actuals: (full.team_leader_actuals || []).filter(
        (a: any) => mfMatches(user.assigned_mf, a.mf) && shiftMatches(user.assigned_shift, a.shift)
      ),
      workflow_audit_log: [],
      rmpm: { available: false, critical: [], other: [], summary: {} },
      crm: { available: false, cutoff_date: '', cutoff_week: 1, weeks: [], lines: [], rows: [], rollover_meta: null },
      daily_exec: emptyDailyExec,
      manpower: { available: false, units: [], records: [], employees: [] },
      missing_price_exceptions: [],
    };
  }

  // 2. SHIFT SUPERVISOR: Plant-wide — V1/V7/V11(R), V3/V4/V10(W), V2/V5/V6/V8/V12/DataHub(No)
  if (user.role === 'SHIFT_SUPERVISOR') {
    const scopedActuals = (full.team_leader_actuals || []).filter((a: any) => shiftMatches(user.assigned_shift, a.shift));
    const scopedDevs = (full.deviations || []).filter((d: any) => !d.Shift || d.Shift === 'ALL' || shiftMatches(user.assigned_shift, d.Shift));
    const scopedAudit = (full.workflow_audit_log || []).filter((l: any) => !l.shift || l.shift === 'ALL' || shiftMatches(user.assigned_shift, l.shift));
    return {
      ...full,
      deviations: scopedDevs,
      team_leader_actuals: scopedActuals,
      workflow_audit_log: scopedAudit,
      rmpm: { available: false, critical: [], other: [], summary: {} },
      crm: { available: false, cutoff_date: '', cutoff_week: 1, weeks: [], lines: [], rows: [], rollover_meta: null },
      missing_price_exceptions: [],
    };
  }

  // 3. PRODUCTION PLANNER: Plant-wide — V1–V7, V10(R), V9(W), Data Hub(W), V8/V11/V12(No)
  if (user.role === 'PRODUCTION_PLANNER') {
    return {
      ...full,
      workflow_audit_log: [],
      missing_price_exceptions: [],
    };
  }

  // 4. PRODUCTION COORDINATOR: Assigned MF — V1/V2/V5/V6/V9/V11(R), V3/V4/V7/V10(W), V8/V12(No)
  if (user.role === 'PRODUCTION_COORDINATOR') {
    const scopedProducts = (full.products || []).filter((p: any) => mfMatches(user.assigned_mf, p.mf));
    const scopedPartSet = new Set(scopedProducts.map((p: any) => p.part));
    const scopedMp = full.manpower && full.manpower.available
      ? {
          ...full.manpower,
          units: (full.manpower.units || []).filter((u: string) => mfMatches(user.assigned_mf, u)),
          records: (full.manpower.records || []).filter((r: any) => mfMatches(user.assigned_mf, r.unit)),
          employees: (full.manpower.employees || []).filter((e: any) => mfMatches(user.assigned_mf, e.unit)),
        }
      : full.manpower;
    return {
      meta: { ...full.meta, minifactories: [user.assigned_mf] },
      products: scopedProducts,
      daily_events: (full.daily_events || []).filter((e: any) => scopedPartSet.has(e.part)),
      daily_reconciliation: (full.daily_reconciliation || []).filter((r: any) => mfMatches(user.assigned_mf, r.mf)),
      deviations: (full.deviations || []).filter((d: any) => mfMatches(user.assigned_mf, d['Mini Factory'])),
      today_escalations: (full.today_escalations || []).filter((e: any) => mfMatches(user.assigned_mf, e['Mini Factory'])),
      callouts: full.callouts || [],
      manpower_actions: full.manpower_actions || {},
      planner_rows: (full.planner_rows || []).filter((r: any) => mfMatches(user.assigned_mf, r.mf)),
      team_leader_actuals: (full.team_leader_actuals || []).filter((a: any) => mfMatches(user.assigned_mf, a.mf)),
      workflow_audit_log: (full.workflow_audit_log || []).filter((l: any) => mfMatches(user.assigned_mf, l.mf)),
      rmpm: full.rmpm,
      crm: full.crm,
      daily_exec: {
        ...full.daily_exec,
        part_daily: (full.daily_exec?.part_daily || []).filter((p: any) => mfMatches(user.assigned_mf, p.mf)),
        week_parts: (full.daily_exec?.week_parts || []).filter((w: any) => mfMatches(user.assigned_mf, w.mf)),
        crm_daily_act: (full.daily_exec?.crm_daily_act || []).filter((c: any) => mfMatches(user.assigned_mf, c.mf)),
      },
      manpower: scopedMp,
      missing_price_exceptions: [],
    };
  }

  // 5. MINI FACTORY MANAGER: Assigned MF — V1/V2/V5/V6/V9/V11(R), V3/V4/V7/V10(W), V8/V12(No)
  if (user.role === 'MF_MANAGER') {
    const scopedProducts = (full.products || []).filter((p: any) => mfMatches(user.assigned_mf, p.mf));
    const scopedPartSet = new Set(scopedProducts.map((p: any) => p.part));
    const scopedMp = full.manpower && full.manpower.available
      ? {
          ...full.manpower,
          units: (full.manpower.units || []).filter((u: string) => mfMatches(user.assigned_mf, u)),
          records: (full.manpower.records || []).filter((r: any) => mfMatches(user.assigned_mf, r.unit)),
          employees: (full.manpower.employees || []).filter((e: any) => mfMatches(user.assigned_mf, e.unit)),
        }
      : full.manpower;
    return {
      meta: { ...full.meta, minifactories: [user.assigned_mf] },
      products: scopedProducts,
      daily_events: (full.daily_events || []).filter((e: any) => scopedPartSet.has(e.part)),
      daily_reconciliation: (full.daily_reconciliation || []).filter((r: any) => mfMatches(user.assigned_mf, r.mf)),
      deviations: (full.deviations || []).filter((d: any) => mfMatches(user.assigned_mf, d['Mini Factory'])),
      today_escalations: (full.today_escalations || []).filter((e: any) => mfMatches(user.assigned_mf, e['Mini Factory'])),
      callouts: full.callouts || [],
      manpower_actions: full.manpower_actions || {},
      planner_rows: (full.planner_rows || []).filter((r: any) => mfMatches(user.assigned_mf, r.mf)),
      team_leader_actuals: (full.team_leader_actuals || []).filter((a: any) => mfMatches(user.assigned_mf, a.mf)),
      workflow_audit_log: (full.workflow_audit_log || []).filter((l: any) => mfMatches(user.assigned_mf, l.mf)),
      rmpm: full.rmpm,
      crm: full.crm,
      daily_exec: {
        ...full.daily_exec,
        part_daily: (full.daily_exec?.part_daily || []).filter((p: any) => mfMatches(user.assigned_mf, p.mf)),
        week_parts: (full.daily_exec?.week_parts || []).filter((w: any) => mfMatches(user.assigned_mf, w.mf)),
        crm_daily_act: (full.daily_exec?.crm_daily_act || []).filter((c: any) => mfMatches(user.assigned_mf, c.mf)),
      },
      manpower: scopedMp,
      missing_price_exceptions: [],
    };
  }

  // 6. DATA ADMIN, PLANT HEAD & OPERATION HEAD: Plant-wide executive visibility (V8 hidden for OP Head)
  return {
    ...full,
    missing_price_exceptions: canSeeMissingPrice ? full.missing_price_exceptions : [],
  };
}
