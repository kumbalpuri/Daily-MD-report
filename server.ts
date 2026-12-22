import express from 'express';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import {
  DEFAULT_PERIOD_YM,
  STANDARD_INPUT_SPECS,
  isValidPeriodYm,
  normalizePeriodYm,
  formatPeriodLabel,
  getPeriodPaths,
  matchRequiredInputFile,
  registerPeriodInRegistry,
  listAllPeriods,
  updatePeriodStatsInRegistry,
  getPeriodDbSummary,
  ensureDefaultInputFolderFiles,
  getDeviationsFromDb,
  saveDeviationToDb,
  deleteDeviationFromDb,
  getTodayEscalationsFromDb,
  saveTodayEscalationToDb,
  deleteTodayEscalationFromDb,
  saveCalloutToDb,
  deleteCalloutFromDb,
  saveManpowerActionToDb,
  syncDeviationsFromExcelToDb,
  saveDailyPlanEntriesToDb,
  deleteDailyPlanEntryFromDb,
  exportMergedPlanRowsToWorkbook,
  saveShiftActualsToDb,
  getShiftActualsFromDb,
  applyWorkflowTransition,
  applyBulkWorkflowTransitions,
  getWorkflowAuditLogFromDb,
} from './server/db.ts';
import {
  buildStrictData,
  buildScopedDataForUser,
  computeAndStoreCrmRollover,
  loadMergedProductionPlanRows,
  syncMergedProductionPlanToExcel,
  importUploadedProductionPlanToDb,
} from './server/engine.ts';
import {
  getAuthBootstrapStatus,
  bootstrapFirstRunAdmin,
  loginWithCredentials,
  getUserBySessionToken,
  revokeSessionToken,
  listAllUsers,
  createUserAccount,
  updateUserPasswordOrStatus,
  mfMatches,
  shiftMatches,
  type SafeUser,
  type UserRole,
} from './server/auth.ts';
import {
  getDataHubCatalog,
  readDatasetForPeriod,
  writeDatasetForPeriod,
  buildTemplateWorkbookBuffer,
  canUserEditDataset,
  canUserBulkUploadFolder,
  getDatasetIdForUploadTarget,
  getDatasetSpec,
} from './server/dataHub.ts';

declare global {
  namespace Express {
    interface Request {
      authUser?: SafeUser;
      authToken?: string;
    }
  }
}

try {
  ensureDefaultInputFolderFiles();
  computeAndStoreCrmRollover(DEFAULT_PERIOD_YM);
} catch (err) {
  console.error('[Startup] Warning during Input folder initialization:', err);
}

const uploadMemory = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 30 * 1024 * 1024, // 30 MB per file
    files: 250,
  },
});

function extractBearerToken(req: express.Request): string {
  const hdr = String(req.headers.authorization || '').trim();
  if (hdr.toLowerCase().startsWith('bearer ')) {
    return hdr.slice(7).trim();
  }
  return '';
}

function requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ ok: false, error: 'Authentication required. Please sign in.' });
    return;
  }
  const user = getUserBySessionToken(token);
  if (!user) {
    res.status(401).json({ ok: false, error: 'Session expired or invalid. Please sign in again.' });
    return;
  }
  req.authUser = user;
  req.authToken = token;
  next();
}

function requireRoles(allowed: UserRole[]) {
  const set = new Set<UserRole>(allowed);
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const user = req.authUser;
    if (!user) {
      res.status(401).json({ ok: false, error: 'Authentication required.' });
      return;
    }
    if (!set.has(user.role)) {
      res.status(403).json({
        ok: false,
        error: `Access denied for role ${user.role_label}.`,
      });
      return;
    }
    next();
  };
}

function buildInputFilesStatus(periodYm: string) {
  const safeYm = normalizePeriodYm(periodYm);
  registerPeriodInRegistry(safeYm);
  const { periodDir, manpowerDir } = getPeriodPaths(safeYm);

  const filesList: Array<{ name: string; relPath: string; size: number; updatedAt: string; modified: string; category: string }> = [];
  function scanDir(dir: string, prefix = '') {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        scanDir(full, rel);
      } else if (
        !entry.name.startsWith('~$') &&
        !entry.name.endsWith('.db-shm') &&
        !entry.name.endsWith('.db-wal') &&
        !entry.name.toLowerCase().includes('crm_weekly_rollover')
      ) {
        const stat = fs.statSync(full);
        const iso = stat.mtime.toISOString();
        filesList.push({
          name: entry.name,
          relPath: rel,
          size: stat.size,
          updatedAt: iso,
          modified: iso,
          category: prefix || 'Root Input Folder',
        });
      }
    }
  }
  scanDir(periodDir);

  const standardInputs = STANDARD_INPUT_SPECS.filter((s) => s.id !== 'dev_log').map((spec) => {
    const searchDir = spec.targetSubdir ? path.join(periodDir, spec.targetSubdir) : periodDir;
    let matchedFile: { name: string; relPath: string; size: number; modified: string } | null = null;
    if (fs.existsSync(searchDir)) {
      for (const fname of fs.readdirSync(searchDir)) {
        if (fname.startsWith('~$')) continue;
        const parsed = path.parse(fname);
        const ext = parsed.ext.toLowerCase();
        if (!['.xlsx', '.xls', '.xlsm', '.csv'].includes(ext)) continue;
        const normStem = parsed.name.replace(/\s+/g, ' ').trim().toLowerCase();
        if (spec.stems.includes(normStem)) {
          const full = path.join(searchDir, fname);
          const stat = fs.statSync(full);
          matchedFile = {
            name: fname,
            relPath: spec.targetSubdir ? `${spec.targetSubdir}/${fname}` : fname,
            size: stat.size,
            modified: stat.mtime.toISOString(),
          };
          break;
        }
      }
    }
    return {
      id: spec.id,
      name: spec.canonicalName,
      description: spec.description,
      required: spec.required,
      present: Boolean(matchedFile),
      fileName: matchedFile?.name || spec.canonicalName,
      relPath: matchedFile?.relPath || '',
      size: matchedFile?.size || 0,
      modified: matchedFile?.modified || '',
    };
  });

  const manpowerUnits = ['MF1', 'MF2', 'MF3', 'Machining'].map((unit) => {
    const uDir = path.join(manpowerDir, unit);
    let count = 0;
    if (fs.existsSync(uDir)) {
      for (const fn of fs.readdirSync(uDir)) {
        if (fn.startsWith('~$')) continue;
        const ext = path.extname(fn).toLowerCase();
        if (['.xlsx', '.xls', '.xlsm', '.csv'].includes(ext)) count++;
      }
    }
    return { unit, count, present: count > 0 };
  });

  updatePeriodStatsInRegistry(safeYm);

  return {
    period_ym: safeYm,
    period_label: formatPeriodLabel(safeYm),
    folder: periodDir,
    standard_inputs: standardInputs,
    manpower_units: manpowerUnits,
    db_summary: getPeriodDbSummary(safeYm),
    periods: listAllPeriods(),
    files: filesList,
  };
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: '5mb' }));

  // ==========================================================================
  // AUTHENTICATION & ROLE-BASED ACCESS MANAGEMENT APIs
  // ==========================================================================
  app.get('/api/auth/status', (_req, res) => {
    res.json({ ok: true, ...getAuthBootstrapStatus() });
  });

  app.post('/api/auth/bootstrap', (req, res) => {
    try {
      const result = bootstrapFirstRunAdmin({
        username: String(req.body?.username || ''),
        full_name: String(req.body?.full_name || ''),
        password: String(req.body?.password || ''),
        seed_plant_roles: Boolean(req.body?.seed_plant_roles),
        directory_password: req.body?.directory_password ? String(req.body.directory_password) : undefined,
      });
      if (!result.ok) {
        const statusCode = result.error?.includes('already initialized') ? 409 : 400;
        res.status(statusCode).json(result);
        return;
      }
      res.json(result);
    } catch (e: any) {
      res.status(500).json({ ok: false, error: e?.message || 'Bootstrap failed' });
    }
  });

  app.post('/api/auth/login', (req, res) => {
    try {
      const result = loginWithCredentials(
        String(req.body?.username || ''),
        String(req.body?.password || ''),
        req.body?.shift ? String(req.body.shift) : undefined
      );
      if (!result.ok) {
        res.status(401).json(result);
        return;
      }
      res.json(result);
    } catch (e: any) {
      res.status(500).json({ ok: false, error: e?.message || 'Login failed' });
    }
  });

  app.get('/api/auth/me', requireAuth, (req, res) => {
    res.json({ ok: true, user: req.authUser });
  });

  app.post('/api/auth/logout', requireAuth, (req, res) => {
    if (req.authToken) revokeSessionToken(req.authToken);
    res.json({ ok: true });
  });

  // User Directory & Credential Administration (V12: Data Admin only)
  app.get('/api/users', requireAuth, requireRoles(['DATA_ADMIN']), (_req, res) => {
    res.json({ ok: true, users: listAllUsers() });
  });

  app.post('/api/users/create', requireAuth, requireRoles(['DATA_ADMIN']), (req, res) => {
    try {
      const result = createUserAccount({
        username: String(req.body?.username || ''),
        full_name: String(req.body?.full_name || ''),
        role: String(req.body?.role || ''),
        assigned_mf: String(req.body?.assigned_mf || 'ALL'),
        assigned_shift: String(req.body?.assigned_shift || 'ALL'),
        password: String(req.body?.password || ''),
      });
      if (!result.ok) {
        res.status(400).json(result);
        return;
      }
      res.json({ ...result, users: listAllUsers() });
    } catch (e: any) {
      res.status(500).json({ ok: false, error: e?.message || 'Failed to create user' });
    }
  });

  app.post('/api/users/update', requireAuth, requireRoles(['DATA_ADMIN']), (req, res) => {
    try {
      const result = updateUserPasswordOrStatus({
        user_id: String(req.body?.user_id || ''),
        new_password: req.body?.new_password !== undefined ? String(req.body.new_password) : undefined,
        is_active: typeof req.body?.is_active === 'boolean' ? req.body.is_active : undefined,
        full_name: req.body?.full_name !== undefined ? String(req.body.full_name) : undefined,
        assigned_mf: req.body?.assigned_mf !== undefined ? String(req.body.assigned_mf) : undefined,
        assigned_shift: req.body?.assigned_shift !== undefined ? String(req.body.assigned_shift) : undefined,
        actor_user_id: req.authUser!.user_id,
      });
      if (!result.ok) {
        res.status(400).json(result);
        return;
      }
      res.json({ ...result, users: listAllUsers() });
    } catch (e: any) {
      res.status(500).json({ ok: false, error: e?.message || 'Failed to update user' });
    }
  });

  // ==========================================================================
  // 0. Multi-Year / Monthly Database Period Management
  // ==========================================================================
  app.get('/api/periods', requireAuth, (_req, res) => {
    try {
      const periods = listAllPeriods();
      res.json({ ok: true, default_period: DEFAULT_PERIOD_YM, periods });
    } catch (e: any) {
      res.status(500).json({ ok: false, error: e?.message || 'Failed to list monthly databases' });
    }
  });

  app.post(
    '/api/periods/create',
    requireAuth,
    requireRoles(['DATA_ADMIN', 'PRODUCTION_PLANNER', 'PLANT_HEAD']),
    (req, res) => {
      try {
        const rawPeriod = String(req.body?.period || '').trim();
        if (!isValidPeriodYm(rawPeriod)) {
          res.status(400).json({ ok: false, error: 'Invalid period format. Expected YYYY-MM.' });
          return;
        }
        const record = registerPeriodInRegistry(rawPeriod);
        const periods = listAllPeriods();
        res.json({ ok: true, period: record, periods });
      } catch (e: any) {
        res.status(500).json({ ok: false, error: e?.message || 'Failed to create monthly database' });
      }
    }
  );

  // ==========================================================================
  // 1. Unified Role-Scoped Dashboard Payload (?period=YYYY-MM)
  // ==========================================================================
  app.get('/api/data', requireAuth, (req, res) => {
    try {
      const periodYm = normalizePeriodYm(req.query.period);
      const payload = buildScopedDataForUser(periodYm, req.authUser!);
      res.json(payload);
    } catch (e: any) {
      console.error('[API /api/data] Error:', e);
      res.status(500).json({ error: e?.message || 'Failed to build strict data payload' });
    }
  });

  // ==========================================================================
  // 2. 4M Deviation & Escalation Register CRUD (Role & MF Scope Enforced)
  // ==========================================================================
  app.post(
    '/api/save_4m',
    requireAuth,
    requireRoles(['DATA_ADMIN', 'PLANT_HEAD', 'PRODUCTION_COORDINATOR', 'MF_MANAGER', 'SHIFT_SUPERVISOR', 'TEAM_LEADER']),
    (req, res) => {
      try {
        const user = req.authUser!;
        const periodYm = normalizePeriodYm(req.body?.period || req.query.period);
        const entry = { ...(req.body || {}) };
        const targetMf = String(entry['Mini Factory'] || '').trim();

        // Enforce MF ownership for MF-scoped roles
        if (['TEAM_LEADER', 'PRODUCTION_COORDINATOR', 'MF_MANAGER'].includes(user.role)) {
          if (!mfMatches(user.assigned_mf, targetMf)) {
            res.status(403).json({ ok: false, error: `You can only log/edit 4M issues for ${user.assigned_mf}.` });
            return;
          }
          entry['Mini Factory'] = user.assigned_mf;
        }
        // Enforce Shift attribution for shift-scoped roles
        if (user.role === 'TEAM_LEADER' || user.role === 'SHIFT_SUPERVISOR') {
          entry['Shift'] = user.assigned_shift;
        }

        const result = saveDeviationToDb(entry, periodYm, {
          username: user.username,
          full_name: user.full_name,
          role: user.role,
        });
        if (!result.ok) {
          res.status(400).json(result);
          return;
        }
        const payload = buildScopedDataForUser(periodYm, user);
        res.json({ ...result, deviations: payload.deviations, payload });
      } catch (e: any) {
        res.status(500).json({ ok: false, error: e?.message || 'Error saving 4M entry' });
      }
    }
  );

  app.post(
    '/api/delete_4m',
    requireAuth,
    requireRoles(['DATA_ADMIN', 'PLANT_HEAD', 'PRODUCTION_COORDINATOR', 'MF_MANAGER']),
    (req, res) => {
      try {
        const user = req.authUser!;
        const periodYm = normalizePeriodYm(req.body?.period || req.query.period);
        const entryId = String(req.body?.Entry_ID || '').trim();
        if (['PRODUCTION_COORDINATOR', 'MF_MANAGER'].includes(user.role)) {
          const allDevs = getDeviationsFromDb(periodYm);
          const found = allDevs.find((d) => d['Entry_ID'] === entryId);
          if (found && !mfMatches(user.assigned_mf, found['Mini Factory'])) {
            res.status(403).json({ ok: false, error: `You can only delete 4M entries for ${user.assigned_mf}.` });
            return;
          }
        }
        const result = deleteDeviationFromDb(entryId, periodYm);
        const payload = buildScopedDataForUser(periodYm, user);
        res.json({ ...result, deviations: payload.deviations, payload });
      } catch (e: any) {
        res.status(500).json({ ok: false, error: e?.message || 'Error deleting 4M entry' });
      }
    }
  );

  // ==========================================================================
  // 2A. Today's Production Plan Escalations CRUD (v40 Morning Meeting Queue)
  // ==========================================================================
  app.post(
    '/api/save_today_esc',
    requireAuth,
    requireRoles(['DATA_ADMIN', 'PLANT_HEAD', 'PRODUCTION_COORDINATOR', 'MF_MANAGER', 'SHIFT_SUPERVISOR']),
    (req, res) => {
      try {
        const user = req.authUser!;
        const periodYm = normalizePeriodYm(req.body?.period || req.query.period);
        const entry = { ...(req.body || {}) };
        const targetMf = String(entry['Mini Factory'] || '').trim();

        if (['PRODUCTION_COORDINATOR', 'MF_MANAGER'].includes(user.role)) {
          if (!mfMatches(user.assigned_mf, targetMf)) {
            res.status(403).json({ ok: false, error: `You can only log/edit morning escalations for ${user.assigned_mf}.` });
            return;
          }
          entry['Mini Factory'] = user.assigned_mf;
        }

        const result = saveTodayEscalationToDb(entry, periodYm, {
          username: user.username,
          full_name: user.full_name,
          role: user.role,
        });
        if (!result.ok) {
          res.status(400).json(result);
          return;
        }
        const payload = buildScopedDataForUser(periodYm, user);
        res.json({ ...result, today_escalations: payload.today_escalations, payload });
      } catch (e: any) {
        res.status(500).json({ ok: false, error: e?.message || 'Error saving morning escalation' });
      }
    }
  );

  app.post(
    '/api/delete_today_esc',
    requireAuth,
    requireRoles(['DATA_ADMIN', 'PLANT_HEAD', 'PRODUCTION_COORDINATOR', 'MF_MANAGER']),
    (req, res) => {
      try {
        const user = req.authUser!;
        const periodYm = normalizePeriodYm(req.body?.period || req.query.period);
        const escId = String(req.body?.Esc_ID || '').trim();
        if (!escId) {
          res.status(400).json({ ok: false, error: 'Missing Esc_ID' });
          return;
        }
        if (['PRODUCTION_COORDINATOR', 'MF_MANAGER'].includes(user.role)) {
          const allEscs = getTodayEscalationsFromDb(periodYm);
          const found = allEscs.find((e) => e.Esc_ID === escId);
          if (found && !mfMatches(user.assigned_mf, found['Mini Factory'])) {
            res.status(403).json({ ok: false, error: `You can only delete morning escalations for ${user.assigned_mf}.` });
            return;
          }
        }
        const result = deleteTodayEscalationFromDb(escId, periodYm);
        const payload = buildScopedDataForUser(periodYm, user);
        res.json({ ...result, today_escalations: payload.today_escalations, payload });
      } catch (e: any) {
        res.status(500).json({ ok: false, error: e?.message || 'Error deleting morning escalation' });
      }
    }
  );

  // ==========================================================================
  // 2B. 6-Stage Escalation & Approval Workflow Action API
  //     TL -> Shift Supervisor -> Production Coordinator -> MF Manager -> Plant Head -> Operation Head
  // ==========================================================================
  app.post(
    '/api/workflow/action',
    requireAuth,
    requireRoles(['DATA_ADMIN', 'PLANT_HEAD']),
    (req, res) => {
      try {
        const user = req.authUser!;
        const periodYm = normalizePeriodYm(req.body?.period || req.query.period);
        const itemType = String(req.body?.item_type || '').trim().toUpperCase();
        if (itemType !== 'SHIFT_ACTUAL' && itemType !== 'DEVIATION_4M') {
          res.status(400).json({ ok: false, error: 'item_type must be SHIFT_ACTUAL or DEVIATION_4M.' });
          return;
        }
        const result = applyWorkflowTransition(
          {
            item_type: itemType,
            item_key: String(req.body?.item_key || ''),
            action: String(req.body?.action || ''),
            remark: req.body?.remark ? String(req.body.remark) : '',
            mf_4m_update: req.body?.mf_4m_update && typeof req.body.mf_4m_update === 'object' ? req.body.mf_4m_update : undefined,
          },
          {
            username: user.username,
            full_name: user.full_name,
            role: user.role,
            assigned_mf: user.assigned_mf,
            assigned_shift: user.assigned_shift,
          },
          periodYm
        );
        if (!result.ok) {
          res.status(400).json(result);
          return;
        }
        // Return lightweight scoped workflow slices immediately so actions stay fast and reliable
        const allActuals = getShiftActualsFromDb(periodYm);
        const allDevs = getDeviationsFromDb(periodYm);
        const allAudit = getWorkflowAuditLogFromDb(periodYm);
        const scopedActuals = allActuals.filter((a: any) => mfMatches(user.assigned_mf, a.mf) && shiftMatches(user.assigned_shift, a.shift));
        const scopedDevs = allDevs.filter(
          (d: any) => mfMatches(user.assigned_mf, d['Mini Factory']) && (!d.Shift || d.Shift === 'ALL' || shiftMatches(user.assigned_shift, d.Shift))
        );
        const scopedAudit = allAudit.filter(
          (l: any) => mfMatches(user.assigned_mf, l.mf) && (!l.shift || l.shift === 'ALL' || shiftMatches(user.assigned_shift, l.shift))
        );
        res.json({
          ...result,
          team_leader_actuals: scopedActuals,
          deviations: scopedDevs,
          workflow_audit_log: scopedAudit,
        });
      } catch (e: any) {
        console.error('[API /api/workflow/action] Error:', e);
        res.status(500).json({ ok: false, error: e?.message || 'Failed to apply workflow action' });
      }
    }
  );

  app.post(
    '/api/workflow/bulk-action',
    requireAuth,
    requireRoles(['DATA_ADMIN', 'PLANT_HEAD']),
    (req, res) => {
      try {
        const user = req.authUser!;
        const periodYm = normalizePeriodYm(req.body?.period || req.query.period);
        const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
        const action = String(req.body?.action || '').trim().toUpperCase();
        const remark = req.body?.remark ? String(req.body.remark) : '';
        if (!rawItems.length || rawItems.length > 500) {
          res.status(400).json({ ok: false, error: 'Select between 1 and 500 items for bulk verification.' });
          return;
        }
        const items: Array<{ item_type: 'SHIFT_ACTUAL' | 'DEVIATION_4M'; item_key: string }> = [];
        for (const it of rawItems) {
          const t = String(it?.item_type || '').trim().toUpperCase();
          const k = String(it?.item_key || '').trim();
          if ((t === 'SHIFT_ACTUAL' || t === 'DEVIATION_4M') && k) {
            items.push({ item_type: t, item_key: k });
          }
        }
        if (!items.length) {
          res.status(400).json({ ok: false, error: 'No valid items provided.' });
          return;
        }

        const result = applyBulkWorkflowTransitions(
          items,
          action,
          remark,
          {
            username: user.username,
            full_name: user.full_name,
            role: user.role,
            assigned_mf: user.assigned_mf,
            assigned_shift: user.assigned_shift,
          },
          periodYm
        );
        if (!result.ok) {
          res.status(400).json({ ...result, ok: false, error: result.errors[0] || 'Bulk action failed.' });
          return;
        }

        const allActuals = getShiftActualsFromDb(periodYm);
        const allDevs = getDeviationsFromDb(periodYm);
        const allAudit = getWorkflowAuditLogFromDb(periodYm);
        const scopedActuals = allActuals.filter((a: any) => mfMatches(user.assigned_mf, a.mf) && shiftMatches(user.assigned_shift, a.shift));
        const scopedDevs = allDevs.filter(
          (d: any) => mfMatches(user.assigned_mf, d['Mini Factory']) && (!d.Shift || d.Shift === 'ALL' || shiftMatches(user.assigned_shift, d.Shift))
        );
        const scopedAudit = allAudit.filter(
          (l: any) => mfMatches(user.assigned_mf, l.mf) && (!l.shift || l.shift === 'ALL' || shiftMatches(user.assigned_shift, l.shift))
        );
        res.json({
          ...result,
          team_leader_actuals: scopedActuals,
          deviations: scopedDevs,
          workflow_audit_log: scopedAudit,
        });
      } catch (e: any) {
        console.error('[API /api/workflow/bulk-action] Error:', e);
        res.status(500).json({ ok: false, error: e?.message || 'Failed to apply bulk workflow action' });
      }
    }
  );

  // ==========================================================================
  // 3. Dashboard Callout Notes CRUD
  // ==========================================================================
  app.post(
    '/api/save_callout',
    requireAuth,
    requireRoles(['DATA_ADMIN', 'PLANT_HEAD']),
    (req, res) => {
      try {
        const periodYm = normalizePeriodYm(req.body?.period || req.query.period);
        const result = saveCalloutToDb(req.body || {}, periodYm);
        res.json(result);
      } catch (e: any) {
        res.status(500).json({ ok: false, error: e?.message || 'Error saving callout' });
      }
    }
  );

  app.post(
    '/api/delete_callout',
    requireAuth,
    requireRoles(['DATA_ADMIN', 'PLANT_HEAD']),
    (req, res) => {
      try {
        const periodYm = normalizePeriodYm(req.body?.period || req.query.period);
        const id = String(req.body?.id || '').trim();
        const result = deleteCalloutFromDb(id, periodYm);
        res.json(result);
      } catch (e: any) {
        res.status(500).json({ ok: false, error: e?.message || 'Error deleting callout' });
      }
    }
  );

  // ==========================================================================
  // 4. Manpower Chronic Absenteeism HR / Supervisor Action CRUD (V7 = W)
  // ==========================================================================
  app.post(
    '/api/save_manpower_action',
    requireAuth,
    requireRoles(['DATA_ADMIN', 'PRODUCTION_COORDINATOR', 'MF_MANAGER', 'PLANT_HEAD']),
    (req, res) => {
      try {
        const periodYm = normalizePeriodYm(req.body?.period || req.query.period);
        const result = saveManpowerActionToDb(req.body || {}, periodYm);
        res.json(result);
      } catch (e: any) {
        res.status(500).json({ ok: false, error: e?.message || 'Error saving manpower action' });
      }
    }
  );

  // ==========================================================================
  // 5. Compute & Store CRM Weekly Rollover Output directly in SQLite DB (A2)
  // ==========================================================================
  app.post(
    '/api/crm/run_rollover',
    requireAuth,
    requireRoles(['DATA_ADMIN', 'PRODUCTION_PLANNER', 'PLANT_HEAD']),
    (req, res) => {
      try {
        const periodYm = normalizePeriodYm(req.body?.period || req.query.period);
        const refDate = req.body?.ref_date ? String(req.body.ref_date).trim() : undefined;
        const resRollover = computeAndStoreCrmRollover(periodYm, refDate, 'MANUAL');
        const payload = buildScopedDataForUser(periodYm, req.authUser!);
        res.json({ ok: true, stored_in_db: true, rollover: resRollover, payload });
      } catch (e: any) {
        res.status(500).json({ ok: false, error: e?.message || 'Failed to store CRM rollover in database' });
      }
    }
  );

  // ==========================================================================
  // 5B. Production Planner APIs (Production Plan now managed in Data Hub)
  // ==========================================================================
  app.post(
    '/api/planner/save',
    requireAuth,
    requireRoles(['DATA_ADMIN', 'PRODUCTION_PLANNER', 'PLANT_HEAD']),
    (req, res) => {
      try {
        const user = req.authUser!;
        const periodYm = normalizePeriodYm(req.body?.period || req.query.period);
        const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
        if (!rows.length || rows.length > 2000) {
          res.status(400).json({ ok: false, error: 'Provide between 1 and 2000 valid plan rows.' });
          return;
        }
        if (['PRODUCTION_COORDINATOR', 'MF_MANAGER'].includes(user.role)) {
          const unauthorized = rows.find((r: any) => !mfMatches(user.assigned_mf, String(r.mf || '')));
          if (unauthorized) {
            res.status(403).json({ ok: false, error: `You can only update production plan rows for ${user.assigned_mf}.` });
            return;
          }
        }
        const saveRes = saveDailyPlanEntriesToDb(rows, periodYm, 'MANUAL');
        syncMergedProductionPlanToExcel(periodYm);
        computeAndStoreCrmRollover(periodYm, undefined, 'AUTO_PLAN_UPDATE');
        const payload = buildScopedDataForUser(periodYm, user);
        res.json({ ok: true, saved_count: saveRes.saved_count, payload });
      } catch (e: any) {
        console.error('[API /api/planner/save] Error:', e);
        res.status(500).json({ ok: false, error: e?.message || 'Failed to save production plan entries' });
      }
    }
  );

  app.post(
    '/api/planner/delete',
    requireAuth,
    requireRoles(['DATA_ADMIN', 'PRODUCTION_PLANNER', 'PLANT_HEAD']),
    (req, res) => {
      try {
        const user = req.authUser!;
        const periodYm = normalizePeriodYm(req.body?.period || req.query.period);
        const date = String(req.body?.date || '').trim();
        const mf = String(req.body?.mf || '').trim();
        const part = String(req.body?.part || '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !mf || !part) {
          res.status(400).json({ ok: false, error: 'Valid date (YYYY-MM-DD), mf, and part are required.' });
          return;
        }
        if (['PRODUCTION_COORDINATOR', 'MF_MANAGER'].includes(user.role) && !mfMatches(user.assigned_mf, mf)) {
          res.status(403).json({ ok: false, error: `You can only delete plan rows for ${user.assigned_mf}.` });
          return;
        }
        const existingMerged = loadMergedProductionPlanRows(periodYm);
        deleteDailyPlanEntryFromDb(date, mf, part, periodYm);
        const remaining = existingMerged.filter(
          (r) => !(r.date === date && r.mf.toLowerCase() === mf.toLowerCase() && r.part.toLowerCase() === part.toLowerCase())
        );
        exportMergedPlanRowsToWorkbook(remaining, periodYm);
        computeAndStoreCrmRollover(periodYm);
        const payload = buildScopedDataForUser(periodYm, user);
        res.json({ ok: true, payload });
      } catch (e: any) {
        console.error('[API /api/planner/delete] Error:', e);
        res.status(500).json({ ok: false, error: e?.message || 'Failed to delete production plan row' });
      }
    }
  );

  app.post(
    '/api/planner/upload',
    requireAuth,
    requireRoles(['DATA_ADMIN', 'PRODUCTION_PLANNER', 'PLANT_HEAD']),
    (req, res) => {
      uploadMemory.single('file')(req, res, (mulErr: any) => {
        if (mulErr) {
          res.status(400).json({ ok: false, error: mulErr?.message || 'File upload error' });
          return;
        }
        try {
          const periodYm = normalizePeriodYm(req.body?.period || req.query.period);
          registerPeriodInRegistry(periodYm);
          const file = req.file as Express.Multer.File | undefined;
          if (!file || !file.buffer || file.buffer.length === 0) {
            res.status(400).json({ ok: false, error: 'Please select a valid Production Plan Excel file (.xlsx).' });
            return;
          }
          const ext = path.extname(file.originalname || '').toLowerCase();
          if (!['.xlsx', '.xls', '.xlsm'].includes(ext)) {
            res.status(400).json({ ok: false, error: 'Only Excel workbooks (.xlsx, .xls, .xlsm) are supported for Production Plan upload.' });
            return;
          }
          const { periodDir } = getPeriodPaths(periodYm);
          const resolvedDest = path.resolve(periodDir, 'Production Plan.xlsx');
          if (!resolvedDest.startsWith(periodDir + path.sep)) {
            res.status(403).json({ ok: false, error: 'Invalid destination path.' });
            return;
          }
          if (!fs.existsSync(periodDir)) fs.mkdirSync(periodDir, { recursive: true });
          fs.writeFileSync(resolvedDest, file.buffer);

          const imported = importUploadedProductionPlanToDb(periodYm);
          computeAndStoreCrmRollover(periodYm);
          const payload = buildScopedDataForUser(periodYm, req.authUser!);
          res.json({
            ok: true,
            file_name: file.originalname,
            imported_count: imported.imported_count,
            payload,
          });
        } catch (e: any) {
          console.error('[API /api/planner/upload] Error:', e);
          res.status(500).json({ ok: false, error: e?.message || 'Failed to import uploaded Production Plan workbook' });
        }
      });
    }
  );

  // ==========================================================================
  // 5C. Team Leader Shift Production Entry API (V10: W for Data Admin, Plant Head, Coordinator, MF Mgr, Shift Sup, TL)
  // ==========================================================================
  app.post(
    '/api/team_leader/save',
    requireAuth,
    requireRoles(['DATA_ADMIN', 'PLANT_HEAD', 'PRODUCTION_COORDINATOR', 'MF_MANAGER', 'SHIFT_SUPERVISOR', 'TEAM_LEADER']),
    (req, res) => {
    try {
      const user = req.authUser!;

      const periodYm = normalizePeriodYm(req.body?.period || req.query.period);
      const entries = Array.isArray(req.body?.entries) ? req.body.entries : [];
      if (!entries.length || entries.length > 2000) {
        res.status(400).json({ ok: false, error: 'Provide between 1 and 2000 shift production entries.' });
        return;
      }

      // Enforce dedicated MF + session Shift ownership
      for (const e of entries) {
        if (user.role === 'TEAM_LEADER') {
          if (!mfMatches(user.assigned_mf, String(e.mf || '')) || !shiftMatches(user.assigned_shift, String(e.shift || ''))) {
            res.status(403).json({
              ok: false,
              error: `Team Leader can only submit entries for ${user.assigned_mf} — Shift ${user.assigned_shift}.`,
            });
            return;
          }
          e.mf = user.assigned_mf;
          e.shift = user.assigned_shift;
          e.team_leader = user.full_name;
        } else if (user.role === 'PRODUCTION_COORDINATOR' || user.role === 'MF_MANAGER') {
          if (!mfMatches(user.assigned_mf, String(e.mf || ''))) {
            res.status(403).json({
              ok: false,
              error: `You can only update entries for ${user.assigned_mf}.`,
            });
            return;
          }
        }
      }

      const saveRes = saveShiftActualsToDb(entries, periodYm, {
        username: user.username,
        full_name: user.full_name,
        role: user.role,
      });

      if (saveRes.saved_count === 0 && saveRes.skipped_past_day > 0) {
        res.status(400).json({
          ok: false,
          error: `Entries can only be added or edited for today (${saveRes.server_today}). Past or future day entries are locked.`,
          skipped_past_day: saveRes.skipped_past_day,
          server_today: saveRes.server_today,
        });
        return;
      }

      const payload = buildScopedDataForUser(periodYm, user);
      res.json({
        ok: true,
        saved_count: saveRes.saved_count,
        skipped_locked: saveRes.skipped_locked,
        skipped_past_day: saveRes.skipped_past_day,
        server_today: saveRes.server_today,
        team_leader_actuals: user.role === 'TEAM_LEADER' ? payload.team_leader_actuals : getShiftActualsFromDb(periodYm),
        payload,
      });
    } catch (e: any) {
      console.error('[API /api/team_leader/save] Error:', e);
      res.status(500).json({ ok: false, error: e?.message || 'Failed to save Team Leader shift production entries' });
    }
  });

  // ==========================================================================
  // 6. Per-Month Input Folder Management & Strict Filename-Filtered Upload API
  // ==========================================================================
  app.get(
    '/api/input_files',
    requireAuth,
    requireRoles(['DATA_ADMIN', 'PRODUCTION_PLANNER', 'PRODUCTION_COORDINATOR', 'PLANT_HEAD']),
    (req, res) => {
      try {
        const user = req.authUser!;
        const periodYm = normalizePeriodYm(req.query.period);
        const status = buildInputFilesStatus(periodYm);
        const catalog = getDataHubCatalog(periodYm, user);
        const allowedStd = (status.standard_inputs || []).filter((s: any) => Boolean(catalog.file_permissions[s.id]));
        const allowedMp = (status.manpower_units || []).filter((u: any) => {
          const id = u.unit === 'Machining' ? 'mp_mc' : `mp_${String(u.unit || '').toLowerCase()}`;
          return Boolean(catalog.file_permissions[id]);
        });
        const allowedFiles = (status.files || []).filter((f: any) => {
          const dsId = getDatasetIdForUploadTarget(f.relPath || f.name);
          return Boolean(dsId && canUserEditDataset(user, dsId));
        });
        res.json({
          ...status,
          standard_inputs: allowedStd,
          manpower_units: allowedMp,
          files: allowedFiles,
          can_bulk_upload: catalog.can_bulk_upload,
          file_permissions: catalog.file_permissions,
        });
      } catch (e: any) {
        res.status(500).json({ error: e?.message || 'Failed to list Input folder' });
      }
    }
  );

  app.post(
    '/api/upload_input_files',
    requireAuth,
    requireRoles(['DATA_ADMIN', 'PRODUCTION_PLANNER', 'PRODUCTION_COORDINATOR', 'PLANT_HEAD']),
    (req, res) => {
      uploadMemory.array('files', 250)(req, res, (mulErr: any) => {
        if (mulErr) {
          res.status(400).json({
            ok: false,
            error: mulErr?.message || 'File upload limit or format error',
          });
          return;
        }
        try {
          const user = req.authUser!;
          const isBulk = String(req.body?.isBulk || '').toLowerCase() === 'true';
          if (isBulk && !canUserBulkUploadFolder(user)) {
            res.status(403).json({
              ok: false,
              error: 'Bulk Input Folder upload is restricted to Data Admin and Plant Head.',
            });
            return;
          }

          const periodYm = normalizePeriodYm(req.body?.period || req.query.period);
          registerPeriodInRegistry(periodYm);
          const { periodDir } = getPeriodPaths(periodYm);

          let relPaths: string[] = [];
          try {
            if (req.body?.relPaths) {
              const parsed = JSON.parse(String(req.body.relPaths));
              if (Array.isArray(parsed)) relPaths = parsed.map((p) => String(p || ''));
            }
          } catch {
            relPaths = [];
          }

          const uploadedFiles = (req.files as Express.Multer.File[]) || [];
          const matchedSaved: Array<{ original: string; savedAs: string; category: string }> = [];
          const skippedFiles: Array<{ original: string; reason: string }> = [];
          let deniedCount = 0;

          uploadedFiles.forEach((file, idx) => {
            const relPath = relPaths[idx] || file.originalname || '';
            const match = matchRequiredInputFile(file.originalname, relPath);
            if (!match.matched) {
              skippedFiles.push({
                original: path.basename(file.originalname || relPath),
                reason: match.reason || 'Filename does not match requirement',
              });
              return;
            }

            const datasetId = getDatasetIdForUploadTarget(match.relDest);
            if (!datasetId || !canUserEditDataset(user, datasetId)) {
              deniedCount++;
              skippedFiles.push({
                original: path.basename(file.originalname || relPath),
                reason: `Not authorized for role ${user.role_label}${user.assigned_mf !== 'ALL' ? ` (${user.assigned_mf})` : ''}`,
              });
              return;
            }

            const resolvedDest = path.resolve(periodDir, match.relDest);
            if (!resolvedDest.startsWith(periodDir + path.sep)) {
              skippedFiles.push({ original: file.originalname, reason: 'Invalid destination path' });
              return;
            }

            const destDir = path.dirname(resolvedDest);
            if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
            fs.writeFileSync(resolvedDest, file.buffer);

            matchedSaved.push({
              original: file.originalname,
              savedAs: match.relDest,
              category: match.category,
            });
          });

          if (matchedSaved.length === 0 && deniedCount > 0) {
            res.status(403).json({
              ok: false,
              error: `Access denied: ${user.role_label} is not authorized to upload the selected file(s).`,
              skipped: skippedFiles,
            });
            return;
          }

          if (matchedSaved.some((m) => m.savedAs.toLowerCase().includes('executive_4m_deviation_log'))) {
            syncDeviationsFromExcelToDb(periodYm);
          }

          if (matchedSaved.some((m) => m.savedAs.toLowerCase().includes('production plan'))) {
            importUploadedProductionPlanToDb(periodYm);
          }

          const hasMb51Upload = matchedSaved.some((m) => m.savedAs.toLowerCase().includes('mb51'));
          const hasCalUpload = matchedSaved.some((m) => m.savedAs.toLowerCase().includes('calendar'));
          const hasCrmUpload = matchedSaved.some((m) => m.savedAs.toLowerCase().includes('crm'));
          const rolloverTrigger = hasMb51Upload
            ? 'AUTO_MB51_UPLOAD'
            : hasCalUpload
              ? 'AUTO_CALENDAR_UPDATE'
              : hasCrmUpload
                ? 'AUTO_CRM_UPLOAD'
                : 'SYSTEM';
          const crmRes = computeAndStoreCrmRollover(periodYm, undefined, rolloverTrigger);
          const payload = buildScopedDataForUser(periodYm, user);
          const folderStatus = buildInputFilesStatus(periodYm);

          res.json({
            ok: true,
            period_ym: periodYm,
            uploaded_count: matchedSaved.length,
            skipped_count: skippedFiles.length,
            uploaded: matchedSaved,
            skipped: skippedFiles,
            crm_rollover: crmRes?.meta || null,
            folder_status: folderStatus,
            payload,
          });
        } catch (e: any) {
          console.error('[API /api/upload_input_files] Error:', e);
          res.status(500).json({ ok: false, error: e?.message || 'Failed to process uploaded input files' });
        }
      });
    }
  );

  // ==========================================================================
  // 6B. Role-Based Data Entry Hub APIs (Direct Form Entry + Single Upload + Templates)
  // ==========================================================================
  app.get('/api/data-hub/catalog', requireAuth, (req, res) => {
    try {
      const periodYm = normalizePeriodYm(req.query.period);
      res.json({ ok: true, ...getDataHubCatalog(periodYm, req.authUser!) });
    } catch (e: any) {
      res.status(500).json({ ok: false, error: e?.message || 'Failed to load data hub catalog' });
    }
  });

  app.get('/api/data-hub/dataset', requireAuth, (req, res) => {
    try {
      const user = req.authUser!;
      const periodYm = normalizePeriodYm(req.query.period);
      const id = String(req.query.id || '').trim();
      const sheet = req.query.sheet ? String(req.query.sheet).trim() : undefined;
      const spec = getDatasetSpec(id);
      if (!spec) {
        res.status(404).json({ ok: false, error: 'Dataset not found.' });
        return;
      }
      if (!canUserEditDataset(user, id)) {
        res.status(403).json({
          ok: false,
          error: `Access denied: ${user.role_label} is not authorized to view or edit ${spec.title}.`,
        });
        return;
      }
      const dataset = readDatasetForPeriod(periodYm, id, sheet);
      res.json({
        ok: true,
        canEdit: true,
        canUpload: true,
        dataset,
      });
    } catch (e: any) {
      console.error('[API /api/data-hub/dataset] Error:', e);
      res.status(500).json({ ok: false, error: e?.message || 'Failed to read dataset' });
    }
  });

  app.post('/api/data-hub/dataset/save', requireAuth, (req, res) => {
    try {
      const user = req.authUser!;
      const periodYm = normalizePeriodYm(req.body?.period || req.query.period);
      const id = String(req.body?.id || '').trim();
      const spec = getDatasetSpec(id);
      if (!spec) {
        res.status(404).json({ ok: false, error: 'Dataset not found.' });
        return;
      }
      if (!canUserEditDataset(user, id)) {
        res.status(403).json({
          ok: false,
          error: `Access denied: ${user.role_label} cannot modify ${spec.title}.`,
        });
        return;
      }
      const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
      if (rows.length > 5000) {
        res.status(400).json({ ok: false, error: 'Too many rows in one save request (max 5000).' });
        return;
      }
      registerPeriodInRegistry(periodYm);
      const sheet = req.body?.sheet ? String(req.body.sheet).trim() : undefined;
      const dateCols = Array.isArray(req.body?.dateCols) ? req.body.dateCols.map((d: any) => String(d)) : undefined;
      const mode = req.body?.mode === 'replace' ? 'replace' : 'upsert';
      const result = writeDatasetForPeriod(periodYm, id, rows, { sheet, dateCols, mode });
      updatePeriodStatsInRegistry(periodYm);
      const dataset = readDatasetForPeriod(periodYm, id, sheet);
      const payload = buildScopedDataForUser(periodYm, user);
      res.json({
        ok: true,
        saved_count: result.savedCount,
        crm_rollover: (result as any).crmRollover || null,
        dataset,
        catalog: getDataHubCatalog(periodYm, user),
        payload,
      });
    } catch (e: any) {
      console.error('[API /api/data-hub/dataset/save] Error:', e);
      res.status(500).json({ ok: false, error: e?.message || 'Failed to save dataset' });
    }
  });

  app.get('/api/data-hub/template', requireAuth, (req, res) => {
    try {
      const user = req.authUser!;
      const periodYm = normalizePeriodYm(req.query.period);
      const id = String(req.query.id || '').trim();
      const spec = getDatasetSpec(id);
      if (!spec) {
        res.status(404).json({ ok: false, error: 'Dataset not found.' });
        return;
      }
      if (!canUserEditDataset(user, id)) {
        res.status(403).json({
          ok: false,
          error: `Access denied: ${user.role_label} is not authorized to access ${spec.fileName}.`,
        });
        return;
      }
      const { fileName, buffer } = buildTemplateWorkbookBuffer(periodYm, id);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName.replace(/["\r\n]/g, '')}"`);
      res.send(buffer);
    } catch (e: any) {
      console.error('[API /api/data-hub/template] Error:', e);
      res.status(500).json({ ok: false, error: e?.message || 'Failed to generate Excel template' });
    }
  });

  app.post('/api/data-hub/upload', requireAuth, (req, res) => {
    uploadMemory.single('file')(req, res, (mulErr: any) => {
      if (mulErr) {
        res.status(400).json({ ok: false, error: mulErr?.message || 'File upload error' });
        return;
      }
      try {
        const user = req.authUser!;
        const periodYm = normalizePeriodYm(req.body?.period || req.query.period);
        const id = String(req.body?.id || req.query.id || '').trim();
        const spec = getDatasetSpec(id);
        if (!spec) {
          res.status(404).json({ ok: false, error: 'Dataset not found.' });
          return;
        }
        if (!canUserEditDataset(user, id)) {
          res.status(403).json({
            ok: false,
            error: `Access denied: ${user.role_label} cannot upload ${spec.fileName}.`,
          });
          return;
        }
        const file = req.file as Express.Multer.File | undefined;
        if (!file || !file.buffer || file.buffer.length === 0) {
          res.status(400).json({ ok: false, error: 'Please select a valid Excel or CSV file.' });
          return;
        }
        const ext = path.extname(file.originalname || '').toLowerCase();
        if (!['.xlsx', '.xls', '.xlsm', '.csv'].includes(ext)) {
          res.status(400).json({ ok: false, error: 'Only .xlsx, .xls, .xlsm, or .csv files are accepted.' });
          return;
        }
        registerPeriodInRegistry(periodYm);
        const { periodDir } = getPeriodPaths(periodYm);
        let relDest = spec.relDest;
        if (spec.isFolder && spec.mfScope) {
          const safeName = path.basename(file.originalname || `${spec.mfScope}_Attendance.xlsx`).replace(/[^a-zA-Z0-9._\-\s]/g, '');
          if (!safeName) {
            res.status(400).json({ ok: false, error: 'Invalid filename.' });
            return;
          }
          relDest = `${spec.relDest}/${safeName}`;
        }
        const resolvedDest = path.resolve(periodDir, relDest);
        if (!resolvedDest.startsWith(periodDir + path.sep)) {
          res.status(403).json({ ok: false, error: 'Invalid destination path.' });
          return;
        }
        if (!fs.existsSync(path.dirname(resolvedDest))) {
          fs.mkdirSync(path.dirname(resolvedDest), { recursive: true });
        }
        fs.writeFileSync(resolvedDest, file.buffer);

        if (spec.id === 'prod_plan') {
          importUploadedProductionPlanToDb(periodYm);
        }
        const triggerSrc =
          spec.id === 'mb51'
            ? 'AUTO_MB51_UPLOAD'
            : spec.id === 'calendar'
              ? 'AUTO_CALENDAR_UPDATE'
              : spec.id === 'crm'
                ? 'AUTO_CRM_UPLOAD'
                : 'SYSTEM';
        const crmRes = computeAndStoreCrmRollover(periodYm, undefined, triggerSrc);
        updatePeriodStatsInRegistry(periodYm);

        const dataset = readDatasetForPeriod(periodYm, id);
        const payload = buildScopedDataForUser(periodYm, user);
        res.json({
          ok: true,
          file_name: path.basename(resolvedDest),
          crm_rollover: crmRes?.meta || null,
          dataset,
          catalog: getDataHubCatalog(periodYm, user),
          payload,
        });
      } catch (e: any) {
        console.error('[API /api/data-hub/upload] Error:', e);
        res.status(500).json({ ok: false, error: e?.message || 'Failed to upload Excel file' });
      }
    });
  });

  app.get(
    '/api/download_input_file',
    requireAuth,
    requireRoles(['DATA_ADMIN', 'PRODUCTION_PLANNER', 'PRODUCTION_COORDINATOR', 'PLANT_HEAD']),
    (req, res) => {
      try {
        const user = req.authUser!;
        const periodYm = normalizePeriodYm(req.query.period);
        const { periodDir } = getPeriodPaths(periodYm);
        const rel = String(req.query.path || req.query.name || '').trim();
        if (!rel) {
          res.status(400).send('Missing path query');
          return;
        }
        const dsId = getDatasetIdForUploadTarget(rel);
        if (!dsId || !canUserEditDataset(user, dsId)) {
          res.status(403).send(`Access denied for role ${user.role_label}.`);
          return;
        }
        const resolvedPath = path.resolve(periodDir, rel);
        if (!resolvedPath.startsWith(periodDir + path.sep)) {
          res.status(403).send('Access denied');
          return;
        }
        if (!fs.existsSync(resolvedPath)) {
          res.status(404).send('File not found');
          return;
        }
        res.download(resolvedPath, path.basename(resolvedPath));
      } catch (e: any) {
        res.status(500).send(e?.message || 'Error downloading file');
      }
    }
  );

  // Guard: never let unmatched /api/* routes fall through to Vite SPA HTML 200
  app.use('/api', (_req, res) => {
    res.status(404).json({ ok: false, error: 'API route not found' });
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*all', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[SERVER] Executive Production Summary II & RMPM running on http://localhost:${PORT}`);
    console.log(`[DATABASE] Multi-month SQLite Period Store + Role-Based Workflow active (default: ${DEFAULT_PERIOD_YM})`);
  });
}

startServer();
