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
  saveCalloutToDb,
  deleteCalloutFromDb,
  saveManpowerActionToDb,
  syncDeviationsFromExcelToDb,
} from './server/db.ts';
import { buildStrictData, computeAndStoreCrmRollover } from './server/engine.ts';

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
    files: 250, // Allow scanning full folders containing many files before strict filtering
  },
});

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

  // Build standard input cards status (like Screenshot 1)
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

  // Check Manpower unit subfolders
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

  // 0. Multi-Year / Monthly Database Period Management
  app.get('/api/periods', (_req, res) => {
    try {
      const periods = listAllPeriods();
      res.json({ ok: true, default_period: DEFAULT_PERIOD_YM, periods });
    } catch (e: any) {
      res.status(500).json({ ok: false, error: e?.message || 'Failed to list monthly databases' });
    }
  });

  app.post('/api/periods/create', (req, res) => {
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
  });

  // 1. Unified Dashboard Payload for selected Monthly Database (?period=YYYY-MM)
  app.get('/api/data', (req, res) => {
    try {
      const periodYm = normalizePeriodYm(req.query.period);
      const payload = buildStrictData(periodYm);
      res.json(payload);
    } catch (e: any) {
      console.error('[API /api/data] Error:', e);
      res.status(500).json({ error: e?.message || 'Failed to build strict data payload' });
    }
  });

  // 2. 4M Deviation & Escalation Register CRUD (Per-Month SQLite DB)
  app.post('/api/save_4m', (req, res) => {
    try {
      const periodYm = normalizePeriodYm(req.body?.period || req.query.period);
      const result = saveDeviationToDb(req.body || {}, periodYm);
      if (!result.ok) {
        res.status(400).json(result);
        return;
      }
      res.json({ ...result, deviations: getDeviationsFromDb(periodYm) });
    } catch (e: any) {
      res.status(500).json({ ok: false, error: e?.message || 'Error saving 4M entry' });
    }
  });

  app.post('/api/delete_4m', (req, res) => {
    try {
      const periodYm = normalizePeriodYm(req.body?.period || req.query.period);
      const entryId = String(req.body?.Entry_ID || '').trim();
      const result = deleteDeviationFromDb(entryId, periodYm);
      res.json({ ...result, deviations: getDeviationsFromDb(periodYm) });
    } catch (e: any) {
      res.status(500).json({ ok: false, error: e?.message || 'Error deleting 4M entry' });
    }
  });

  // 3. Dashboard Callout Notes CRUD (Per-Month SQLite DB)
  app.post('/api/save_callout', (req, res) => {
    try {
      const periodYm = normalizePeriodYm(req.body?.period || req.query.period);
      const result = saveCalloutToDb(req.body || {}, periodYm);
      res.json(result);
    } catch (e: any) {
      res.status(500).json({ ok: false, error: e?.message || 'Error saving callout' });
    }
  });

  app.post('/api/delete_callout', (req, res) => {
    try {
      const periodYm = normalizePeriodYm(req.body?.period || req.query.period);
      const id = String(req.body?.id || '').trim();
      const result = deleteCalloutFromDb(id, periodYm);
      res.json(result);
    } catch (e: any) {
      res.status(500).json({ ok: false, error: e?.message || 'Error deleting callout' });
    }
  });

  // 4. Manpower Chronic Absenteeism HR / Supervisor Action CRUD (Per-Month SQLite DB)
  app.post('/api/save_manpower_action', (req, res) => {
    try {
      const periodYm = normalizePeriodYm(req.body?.period || req.query.period);
      const result = saveManpowerActionToDb(req.body || {}, periodYm);
      res.json(result);
    } catch (e: any) {
      res.status(500).json({ ok: false, error: e?.message || 'Error saving manpower action' });
    }
  });

  // 5. Compute & Store CRM Weekly Rollover Output directly in SQLite DB (NO XLSX download)
  app.post('/api/crm/run_rollover', (req, res) => {
    try {
      const periodYm = normalizePeriodYm(req.body?.period || req.query.period);
      const refDate = req.body?.ref_date ? String(req.body.ref_date).trim() : undefined;
      const resRollover = computeAndStoreCrmRollover(periodYm, refDate);
      const payload = buildStrictData(periodYm);
      res.json({ ok: true, stored_in_db: true, rollover: resRollover, payload });
    } catch (e: any) {
      res.status(500).json({ ok: false, error: e?.message || 'Failed to store CRM rollover in database' });
    }
  });

  // 6. Per-Month Input Folder Management & Strict Filename-Filtered Upload API
  app.get('/api/input_files', (req, res) => {
    try {
      const periodYm = normalizePeriodYm(req.query.period);
      const status = buildInputFilesStatus(periodYm);
      res.json(status);
    } catch (e: any) {
      res.status(500).json({ error: e?.message || 'Failed to list Input folder' });
    }
  });

  app.post('/api/upload_input_files', (req, res) => {
    uploadMemory.array('files', 250)(req, res, (mulErr: any) => {
      if (mulErr) {
        res.status(400).json({
          ok: false,
          error: mulErr?.message || 'File upload limit or format error',
        });
        return;
      }
      try {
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

          const resolvedDest = path.resolve(periodDir, match.relDest);
          // Strict path confinement check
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

        // If Executive_4M_Deviation_Log.xlsx was uploaded, sync into DB
        if (matchedSaved.some((m) => m.savedAs.toLowerCase().includes('executive_4m_deviation_log'))) {
          syncDeviationsFromExcelToDb(periodYm);
        }

        // Recompute & store CRM Rollover in SQLite DB and rebuild payload
        computeAndStoreCrmRollover(periodYm);
        const payload = buildStrictData(periodYm);
        const folderStatus = buildInputFilesStatus(periodYm);

        res.json({
          ok: true,
          period_ym: periodYm,
          uploaded_count: matchedSaved.length,
          skipped_count: skippedFiles.length,
          uploaded: matchedSaved,
          skipped: skippedFiles,
          folder_status: folderStatus,
          payload,
        });
      } catch (e: any) {
        console.error('[API /api/upload_input_files] Error:', e);
        res.status(500).json({ ok: false, error: e?.message || 'Failed to process uploaded input files' });
      }
    });
  });

  app.get('/api/download_input_file', (req, res) => {
    try {
      const periodYm = normalizePeriodYm(req.query.period);
      const { periodDir } = getPeriodPaths(periodYm);
      const rel = String(req.query.path || req.query.name || '').trim();
      if (!rel) {
        res.status(400).send('Missing path query');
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
    console.log(`[DATABASE] Multi-month SQLite Period Store active (default: ${DEFAULT_PERIOD_YM})`);
  });
}

startServer();
