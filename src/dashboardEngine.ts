/* eslint-disable @typescript-eslint/no-explicit-any */

declare global {
  interface Window {
    [key: string]: any;
  }
}

export async function bootDashboardEngine() {
  document.body.classList.add("light-mode");

  let DATA: any = null;
  let DEV_LIST: any[] = [];
  let TODAY_ESC_LIST: any[] = [];
  let CALLOUT_NOTES: any[] = [];
  let MANPOWER_ACTIONS: Record<string, { hr_status: string; supervisor_action: string }> = {};
  const CAL_MAP: Record<string, any> = {};

  // Strictly in-memory session state (never persisted to localStorage / sessionStorage)
  let AUTH_TOKEN = "";
  let CURRENT_USER: any = null;
  let USERS_LIST: any[] = [];
  let WF_SHIFT_ROWS: any[] = [];
  let WF_4M_ROWS: any[] = [];
  let WF_FILTER_MODE: "MINE" | "ALL" = "MINE";

  type ViewAccessLevel = "W" | "R" | "N";
  const ROLE_VIEW_ACCESS: Record<string, Record<string, ViewAccessLevel>> = {
    DATA_ADMIN: {
      "daily-exec": "W", exec2: "W", parts: "W", "4m": "W", rmpm: "W", crm: "W",
      manpower: "W", "missing-price": "W", "daily-report": "W", "shift-report": "W",
      "team-leader": "W", workflow: "W", users: "W", "data-hub": "W",
    },
    PRODUCTION_PLANNER: {
      "daily-exec": "R", exec2: "R", parts: "R", "4m": "R", rmpm: "R", crm: "R",
      manpower: "R", "missing-price": "N", "daily-report": "R", "shift-report": "R",
      "team-leader": "R", workflow: "N", users: "N", "data-hub": "W",
    },
    PRODUCTION_COORDINATOR: {
      "daily-exec": "R", exec2: "R", parts: "W", "4m": "W", rmpm: "R", crm: "R",
      manpower: "W", "missing-price": "N", "daily-report": "W", "shift-report": "W",
      "team-leader": "W", workflow: "R", users: "N", "data-hub": "R",
    },
    MF_MANAGER: {
      "daily-exec": "R", exec2: "R", parts: "W", "4m": "W", rmpm: "R", crm: "R",
      manpower: "W", "missing-price": "N", "daily-report": "W", "shift-report": "W",
      "team-leader": "W", workflow: "R", users: "N", "data-hub": "R",
    },
    PLANT_HEAD: {
      "daily-exec": "W", exec2: "W", parts: "W", "4m": "W", rmpm: "W", crm: "W",
      manpower: "W", "missing-price": "W", "daily-report": "W", "shift-report": "W",
      "team-leader": "W", workflow: "W", users: "N", "data-hub": "W",
    },
    OPERATION_HEAD: {
      "daily-exec": "R", exec2: "R", parts: "R", "4m": "R", rmpm: "R", crm: "R",
      manpower: "R", "missing-price": "N", "daily-report": "R", "shift-report": "R",
      "team-leader": "N", workflow: "R", users: "N", "data-hub": "N",
    },
    SHIFT_SUPERVISOR: {
      "daily-exec": "R", exec2: "N", parts: "W", "4m": "W", rmpm: "N", crm: "N",
      manpower: "R", "missing-price": "N", "daily-report": "W", "shift-report": "R",
      "team-leader": "W", workflow: "R", users: "N", "data-hub": "N",
    },
    TEAM_LEADER: {
      "daily-exec": "N", exec2: "N", parts: "N", "4m": "N", rmpm: "N", crm: "N",
      manpower: "N", "missing-price": "N", "daily-report": "N", "shift-report": "N",
      "team-leader": "W", workflow: "N", users: "N", "data-hub": "N",
    },
  };

  // Action permissions aligned strictly with the active View Matrix (V1-V12 & Data Hub)
  const ROLE_ACTIONS: Record<string, string[]> = {
    A1: ["DATA_ADMIN", "PRODUCTION_PLANNER", "PLANT_HEAD"], // Create New Monthly DB
    A2: ["DATA_ADMIN", "PRODUCTION_PLANNER", "PLANT_HEAD"], // Run CRM Weekly Rollover
    A3: ["DATA_ADMIN", "PRODUCTION_PLANNER", "PLANT_HEAD"], // Production Plan (now managed inside Data Hub)
    A4: ["DATA_ADMIN", "PRODUCTION_COORDINATOR", "MF_MANAGER", "PLANT_HEAD", "SHIFT_SUPERVISOR", "TEAM_LEADER"], // Submit Shift Production Entry (V10 = W)
    A5: ["DATA_ADMIN", "PRODUCTION_COORDINATOR", "MF_MANAGER", "PLANT_HEAD", "SHIFT_SUPERVISOR", "TEAM_LEADER"], // Log / Edit 4M Issues (V4 = W or V10 TL shift log)
    A6: ["DATA_ADMIN", "PRODUCTION_COORDINATOR", "MF_MANAGER", "PLANT_HEAD"], // Delete 4M Issues
    A7: ["DATA_ADMIN", "PLANT_HEAD"], // Approve / Escalate / Return in Workflow Hub (V11 = W)
    A8: ["DATA_ADMIN", "PLANT_HEAD"], // Add / Delete Callout Notes
    A9: ["DATA_ADMIN", "PRODUCTION_COORDINATOR", "MF_MANAGER", "PLANT_HEAD"], // Save Manpower HR / Supervisor Actions (V7 = W)
    A10: ["DATA_ADMIN"], // Create / Edit / Deactivate Users (V12 = W)
  };

  function canDoAction(actionId: string, user: any = CURRENT_USER): boolean {
    if (!user || !user.role) return false;
    const allowed = ROLE_ACTIONS[actionId];
    return Array.isArray(allowed) && allowed.includes(user.role);
  }

  function canExportExec(user: any = CURRENT_USER): boolean {
    return Boolean(user && (user.role === "DATA_ADMIN" || user.role === "PLANT_HEAD"));
  }

  function getYesterdayIso(): string {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function pickDefaultLandingDate(calList: any[], serverDefaultRef?: string): string {
    const yIso = getYesterdayIso();
    if (Array.isArray(calList) && calList.length > 0) {
      const exact = calList.find((c: any) => String(c.date) === yIso);
      if (exact) return String(exact.date);
      const prior = calList.filter((c: any) => String(c.date) <= yIso);
      if (prior.length > 0) return String(prior[prior.length - 1].date);
      return String(serverDefaultRef || calList[calList.length - 1].date || "");
    }
    return String(serverDefaultRef || yIso);
  }

  function getViewAccess(user: any, tabId: string): ViewAccessLevel {
    if (!user || !user.role) return "N";
    const map = ROLE_VIEW_ACCESS[user.role];
    if (!map) return tabId === "team-leader" ? "W" : "N";
    return map[tabId] || "N";
  }

  function getAllowedTabsForUser(user: any): string[] {
    if (!user || !user.role) return [];
    const map = ROLE_VIEW_ACCESS[user.role];
    if (!map) return ["team-leader"];
    return Object.keys(map).filter((tabId) => map[tabId] !== "N");
  }

  function applyViewReadOnlyState(tabId: string) {
    const pane = document.getElementById(`view-${tabId}`);
    if (!pane || !CURRENT_USER) return;
    const access = getViewAccess(CURRENT_USER, tabId);
    // Coordinator has explicit upload/write right for their own MF attendance inside data-hub
    const effectiveRO = access === "R" && !(tabId === "data-hub" && CURRENT_USER.role === "PRODUCTION_COORDINATOR");
    pane.classList.toggle("view-readonly", effectiveRO);

    const oldBanner = pane.querySelector(".ro-banner");
    if (effectiveRO) {
      if (!oldBanner) {
        const b = document.createElement("div");
        b.className = "ro-banner";
        b.innerHTML = `<span>READ-ONLY VIEW — ${escHtml(CURRENT_USER.role_label)} can view this screen, but editing, saving, and deleting are disabled.</span>`;
        pane.insertBefore(b, pane.firstChild);
      }
      // Lock editable fields & write buttons while keeping filter/search/export controls usable
      pane.querySelectorAll("input, select, textarea").forEach((el) => {
        const inp = el as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
        if (
          inp.type === "search" ||
          inp.id === "dh-search-inp" ||
          inp.id === "dh-date-filter" ||
          inp.id.startsWith("sel-") ||
          inp.id.startsWith("inp-search") ||
          inp.classList.contains("ro-keep-enabled")
        ) return;
        if (inp.closest(".panel-toolbar") || inp.closest(".toolbar")) return;
        inp.disabled = true;
        inp.setAttribute("data-ro-locked", "1");
      });
    } else {
      if (oldBanner) oldBanner.remove();
      pane.querySelectorAll("[data-ro-locked='1']").forEach((el) => {
        (el as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement).disabled = false;
        el.removeAttribute("data-ro-locked");
      });
    }
  }

  function showAuthOverlay(msg = "", isErr = false) {
    const ov = document.getElementById("auth-overlay");
    if (ov) ov.classList.remove("hidden");
    const errEl = document.getElementById("auth-err-banner");
    if (errEl) {
      if (!msg) {
        errEl.className = "role-status-banner";
        errEl.textContent = "";
      } else {
        errEl.className = `role-status-banner ${isErr ? "err" : "info"}`;
        errEl.textContent = msg;
      }
    }
  }

  function hideAuthOverlay() {
    const ov = document.getElementById("auth-overlay");
    if (ov) ov.classList.add("hidden");
  }

  async function apiFetch(url: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers || {});
    if (AUTH_TOKEN) {
      headers.set("Authorization", `Bearer ${AUTH_TOKEN}`);
    }
    const res = await fetch(url, { ...init, headers });
    if (res.status === 401 && !url.startsWith("/api/auth/")) {
      AUTH_TOKEN = "";
      CURRENT_USER = null;
      showAuthOverlay("Your session expired. Please sign in again.", true);
      await initAuthGate(false);
    }
    return res;
  }

  function wfStatusMeta(status: string): { label: string; cls: string } {
    const s = String(status || "").toUpperCase();
    switch (s) {
      case "PENDING_SUPERVISOR":
        return { label: "2. Pending Shift Supervisor", cls: "wf-pending-sup" };
      case "RETURNED_TO_TL":
        return { label: "↩ Returned to Team Leader", cls: "wf-returned" };
      case "PENDING_COORDINATOR":
        return { label: "3. Pending Prod. Coordinator", cls: "wf-pending-coord" };
      case "REJECTED_BY_COORDINATOR":
        return { label: "✕ Rejected by Coordinator", cls: "wf-rejected" };
      case "PENDING_MF_MANAGER":
        return { label: "4. Pending MF Manager", cls: "wf-pending-mfm" };
      case "PENDING_PLANT_HEAD":
        return { label: "5. Pending Plant Head", cls: "wf-pending-ph" };
      case "PENDING_OPERATION_HEAD":
        return { label: "6. Pending Operation Head", cls: "wf-pending-oh" };
      case "APPROVED_OPERATION_HEAD":
        return { label: "✔ Approved (Closed)", cls: "wf-approved" };
      default:
        return { label: "Draft / Not Submitted", cls: "wf-pending-sup" };
    }
  }

  function wfStatusBadgeHtml(status: string): string {
    const m = wfStatusMeta(status);
    return `<span class="wf-badge ${m.cls}">${escHtml(m.label)}</span>`;
  }

  const STATE: any = {
    periodYm: "2026-12",
    periods: [] as any[],
    activeTab: "daily-exec",
    rmpmSubtab: "crit",
    selectedDate: "",
    dateRangeStart: "",
    dateRangeEnd: "",
    dateRangePreset: "MTD",
    mf: "ALL",
    line: "ALL",
    targetSrc: "SHEET",
    planMode: "BOTH",
    scale: "M",
    graphUnit: "VAL",
    graphSeries: "BOTH",
    kpiHidden: true,
    partFilter: "DAY_ACT",
    partTopN: "ALL",
    m4StatusFilter: "OPEN",
    redHighlighter: false,
    rmpmWeek: "ALL",
    deuUnit: "VAL",
    deuViewMode: "BOTH",
    plantChartMode: "CUMM",
    crmSyncMode: "PROD_SYNC",
    deuPeriodMode: "MTD",
    popoutUnit: "VAL",
    popoutCtx: null,
    mpDisplay: "BOTH",
    mpWatchlist: "CHRONIC",
    mpGraphVisible: true,
    mpYear: "",
    mpMonth: "",
    plannerDate: "",
    plannerMf: "ALL",
    tlDate: "",
    tlMf: "ALL",
    tlShift: "A",
    tlName: "",
    drUnit: "VAL",
    drActiveOnly: true,
    drNegOnly: false,
    dr4MDateOnly: true,
    drExpanded: [] as string[],
    drSubView: "YESTERDAY",
    todayPlanDate: "",
    tpExpanded: [] as string[],
    shMode: "DAY",
    shUnit: "QTY",
    shFilter: "ALL",
    shActiveOnly: true,
    shNegOnly: false,
    shExpanded: [] as string[],
    partsCols: {
      add4m: true,
      mf: true,
      part: true,
      name: true,
      unit_price: true,
      tot_month_plan_q: true,
      day_plan_q: true,
      day_act_q: true,
      delta_day_q: true,
      cumm_plan_q: true,
      prorata_q: true,
      cumm_act_q: true,
      delta_cumm_q: true,
      cumm_act_v: true,
      delta_cumm_v: true,
      ach_cumm_pct: true,
      dev_notes: true,
    },
    sort: {
      qty: { col: "tot_month_plan_q", dir: "desc" },
      val: { col: "tot_month_plan_v", dir: "desc" },
      parts: { col: "delta_day_v", dir: "desc" },
      m4: { col: "delta_v", dir: "asc" },
    },
  };

  function normalizeMFShortJS(mfName: any): string {
    const up = String(mfName || "").trim().toUpperCase();
    if (up === "MF1" || up === "M1" || up === "MINI FACTORY 1") return "M1";
    if (up === "MF2" || up === "M2" || up === "MINI FACTORY 2") return "M2";
    if (up === "MF3" || up === "M3" || up === "MINI FACTORY 3") return "M3";
    if (up.includes("MACHINING") || up === "M/C") return "M/C";
    return up;
  }

  function matchesMFAndLine(mfVal: any, lineVal: any): boolean {
    if (STATE.mf !== "ALL") {
      if (String(mfVal || "").trim() !== STATE.mf && normalizeMFShortJS(mfVal) !== normalizeMFShortJS(STATE.mf)) {
        return false;
      }
    }
    if (STATE.line !== "ALL") {
      if (String(lineVal || "").trim().toLowerCase() !== STATE.line.toLowerCase()) {
        return false;
      }
    }
    return true;
  }

  function isMachiningMF(mf: any): boolean {
    return String(mf || "").trim().toLowerCase().includes("machining") || String(mf || "").trim().toUpperCase() === "M/C";
  }

  function getPlanActualColor(act: any, plan: any): string {
    const a = Number(act || 0);
    const p = Number(plan || 0);
    if (p <= 0) return a > 0 ? "var(--green)" : "var(--text-muted)";
    if (a >= p) return "var(--green)";
    if (a >= p * 0.7) return "var(--amber)";
    return "var(--red)";
  }

  function getPlanActualBadgeClass(act: any, plan: any): string {
    const a = Number(act || 0);
    const p = Number(plan || 0);
    if (p <= 0) return a > 0 ? "green" : "blue";
    if (a >= p) return "green";
    if (a >= p * 0.7) return "amber";
    return "red";
  }

  function fmtQty(n: any): string {
    const v = Number(n || 0);
    return v.toLocaleString("en-IN", { maximumFractionDigits: 0 });
  }

  function fmtDec(n: any): string {
    const v = Number(n || 0);
    return v.toLocaleString("en-IN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  }

  function fmtVal(n: any): string {
    const v = Number(n || 0);
    const sc = STATE.scale;
    if (sc === "M") return (v / 1e6).toFixed(2) + " mINR";
    if (sc === "CR") return "₹" + (v / 1e7).toFixed(2) + " Cr";
    if (sc === "L") return "₹" + (v / 1e5).toFixed(2) + " L";
    return "₹" + v.toLocaleString("en-IN", { maximumFractionDigits: 0 });
  }

  function fmtValShort(n: any): string {
    const v = Number(n || 0);
    const sc = STATE.scale;
    if (sc === "M") return (v / 1e6).toFixed(2);
    if (sc === "CR") return (v / 1e7).toFixed(2);
    if (sc === "L") return (v / 1e5).toFixed(2);
    return Math.round(v).toLocaleString("en-IN");
  }

  function scaleUnitLabel(): string {
    if (STATE.scale === "M") return "mINR";
    if (STATE.scale === "CR") return "Cr INR";
    if (STATE.scale === "L") return "Lakhs INR";
    return "INR";
  }

  function computeNiceAxis(rawMax: number, numIntervals = 4, tight = false) {
    if (!Number.isFinite(rawMax) || rawMax <= 0) {
      return { axisMax: numIntervals, step: 1, intervals: numIntervals };
    }
    const rawStep = rawMax / Math.max(1, numIntervals);
    const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));

    if (!tight) {
      const norm = rawStep / mag;
      let niceNorm: number;
      if (norm <= 1.0) niceNorm = 1.0;
      else if (norm <= 2.0) niceNorm = 2.0;
      else if (norm <= 2.5 && mag >= 10) niceNorm = 2.5;
      else if (norm <= 2.5 && rawMax < 5) niceNorm = 2.5;
      else if (norm <= 5.0) niceNorm = 5.0;
      else niceNorm = 10.0;
      let step = niceNorm * mag;
      // Avoid tiny ugly float artifacts like 0.30000000000000004
      step = Number(step.toPrecision(10));
      if (rawMax >= 5 && step < 1) step = 1;
      return { axisMax: Number((step * numIntervals).toPrecision(10)), step, intervals: numIntervals };
    }

    // Tight dynamic mode: pick the clean round step that gives the smallest axisMax
    // while keeping between 3 and 6 grid intervals (2..6 for very small numbers).
    const mults = [0.5, 1, 2, 2.5, 5, 10];
    let best: { axisMax: number; step: number; intervals: number; score: number } | null = null;
    for (const m of mults) {
      const step = Number((m * mag).toPrecision(10));
      if (step <= 0) continue;
      // Prefer whole-number ticks once data max is at least 2
      if (rawMax >= 2 && Math.abs(step - Math.round(step)) > 1e-9) continue;
      const intervals = Math.ceil(rawMax / step - 1e-9);
      if (intervals < 3 || intervals > 6) continue;
      const axisMax = Number((step * intervals).toPrecision(10));
      // Minimize wasted headroom; lightly prefer 4-5 clean intervals on ties
      const tiePenalty = Math.abs(intervals - 4.5) * 0.01 * rawMax;
      const score = (axisMax - rawMax) + tiePenalty;
      if (!best || score < best.score) {
        best = { axisMax, step, intervals, score };
      }
    }
    if (best) {
      return { axisMax: best.axisMax, step: best.step, intervals: best.intervals };
    }
    const fallbackStep = Number((Math.ceil((rawStep / mag) / 1) * mag).toPrecision(10)) || 1;
    const fallbackIntervals = Math.max(1, Math.ceil(rawMax / fallbackStep - 1e-9));
    return {
      axisMax: Number((fallbackStep * fallbackIntervals).toPrecision(10)),
      step: fallbackStep,
      intervals: fallbackIntervals,
    };
  }

  function fmtAxisTick(val: number, step?: number): string {
    const clean = Math.abs(val) < 1e-9 ? 0 : val;
    const needsDec = (step !== undefined && step < 1) || Math.abs(clean - Math.round(clean)) > 1e-6;
    if (!needsDec) return Math.round(clean).toLocaleString("en-IN");
    const decimals = step !== undefined && step < 0.1 ? 2 : 1;
    return Number(clean.toFixed(decimals)).toLocaleString("en-IN", {
      minimumFractionDigits: 0,
      maximumFractionDigits: decimals,
    });
  }

  function escHtml(str: any): string {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function toggleKPIRibbon() {
    STATE.kpiHidden = !STATE.kpiHidden;
    const box = document.getElementById("kpi-ribbon-box");
    const btn = document.getElementById("btn-kpi-toggle");
    if (box) box.classList.toggle("hidden-kpi", STATE.kpiHidden);
    const mpKpi = document.getElementById("mp-kpi-ribbon");
    if (mpKpi) mpKpi.classList.toggle("hidden-kpi", STATE.kpiHidden);
    if (btn) btn.textContent = STATE.kpiHidden ? "👁️ Show KPIs" : "👁️ Hide KPIs";
    setTimeout(() => drawProductionComboChart(), 40);
  }

  function computeMetricsForSelectedDate() {
    if (!DATA || !DATA.meta) {
      return {
        selDate: "",
        displayDate: "--",
        totWorkDays: 25,
        elapsedWorkDays: 1,
        remainingWorkDays: 0,
        prorataPct: "100.0",
        parts: [],
      };
    }
    const selDate = STATE.selectedDate;
    const totWorkDays = Math.max(1, Number(DATA.meta.total_working_days || 25));
    const calEntry = CAL_MAP[selDate];

    let elapsedWorkDays = totWorkDays;
    let isSelWorking = 1;
    let displayDate = selDate || "Current Period";
    if (calEntry) {
      elapsedWorkDays = Math.max(1, Number(calEntry.cum_work_days || 1));
      isSelWorking = Number(calEntry.is_working || 0);
      displayDate = calEntry.display || selDate;
    } else if (selDate) {
      const dt = new Date(selDate);
      if (!isNaN(dt.getTime())) {
        elapsedWorkDays = Math.max(1, Math.min(totWorkDays, dt.getDate()));
      }
    }

    const remainingWorkDays = Math.max(0, totWorkDays - elapsedWorkDays);
    const prorataFactor = elapsedWorkDays / totWorkDays;

    const daySchedPlanByPart: Record<string, number> = {};
    const dayActByPart: Record<string, number> = {};
    const cummSchedPlanByPart: Record<string, number> = {};
    const cummActByPart: Record<string, number> = {};

    const getEvPlan = (ev: any) => {
      if (STATE.targetSrc === "CRM") return Number(ev.crm_plan_q || 0);
      if (STATE.targetSrc === "SHEET") return Number(ev.sheet_plan_q || 0);
      return Number(ev.plan_q || 0);
    };

    const activeRange = getActiveDateBounds();
    const isCustomRange = STATE.dateRangePreset === "CUSTOM" || STATE.dateRangePreset === "L7D" || STATE.dateRangePreset === "L14D";
    (DATA.daily_events || []).forEach((ev: any) => {
      if (isCustomRange && activeRange.start && ev.date < activeRange.start) return;
      if (selDate && ev.date > selDate) return;
      const pVal = getEvPlan(ev);
      cummSchedPlanByPart[ev.part] = (cummSchedPlanByPart[ev.part] || 0) + pVal;
      cummActByPart[ev.part] = (cummActByPart[ev.part] || 0) + ev.act_q;

      if (ev.date === selDate) {
        daySchedPlanByPart[ev.part] = (daySchedPlanByPart[ev.part] || 0) + pVal;
        dayActByPart[ev.part] = (dayActByPart[ev.part] || 0) + ev.act_q;
      }
    });

    const parts = (DATA.products || []).map((p: any) => {
      const safeMf = String(p.mf || "");
      const safePart = String(p.part || "");
      const safeName = String(p.name || "");
      const safeKey = String(p.key || `PART::${safeMf}::${safePart}`);
      const partDevs = DEV_LIST.filter(d => d.Key === safeKey);
      const uPrice = Number(p.unit_price || 0);
      const totMonthPlanQ = Number(p.tot_month_plan_q || 0);
      const isMach = isMachiningMF(safeMf);

      const prorataQ = totMonthPlanQ * prorataFactor;
      const dailyProrataQ = isSelWorking ? (totMonthPlanQ / totWorkDays) : 0;

      const dayPlanQ = isMach ? dailyProrataQ : (daySchedPlanByPart[p.part] || 0);
      const cummPlanQ = isMach ? prorataQ : (cummSchedPlanByPart[p.part] || 0);

      const dayActQ = dayActByPart[p.part] || 0;
      const cummActQ = cummActByPart[p.part] || 0;

      const dayPlanV = dayPlanQ * uPrice;
      const dayActV = dayActQ * uPrice;
      const cummPlanV = cummPlanQ * uPrice;
      const cummActV = cummActQ * uPrice;
      const prorataV = prorataQ * uPrice;

      const useProrata = STATE.planMode === "PRORATA" || isMach;
      const refCummQ = useProrata ? prorataQ : cummPlanQ;
      const refCummV = useProrata ? prorataV : cummPlanV;

      const deltaDayQ = dayActQ - dayPlanQ;
      const deltaDayV = dayActV - dayPlanV;
      const deltaCummQ = cummActQ - refCummQ;
      const deltaCummV = cummActV - refCummV;

      const achCummPct = refCummQ > 0 ? (cummActQ / refCummQ * 100) : (cummActQ > 0 ? 100 : 0);

      const curRateQ = cummActQ / elapsedWorkDays;
      const curRateV = curRateQ * uPrice;
      const pendingQ = Math.max(0, totMonthPlanQ - cummActQ);
      const askRateQ = remainingWorkDays > 0 ? (pendingQ / remainingWorkDays) : pendingQ;
      const askRateV = askRateQ * uPrice;

      return {
        ...p,
        key: safeKey,
        mf: safeMf,
        part: safePart,
        name: safeName,
        unit_price: uPrice,
        tot_month_plan_q: totMonthPlanQ,
        is_machining: isMach,
        day_plan_q: dayPlanQ,
        day_plan_v: dayPlanV,
        day_act_q: dayActQ,
        day_act_v: dayActV,
        delta_day_q: deltaDayQ,
        delta_day_v: deltaDayV,
        cumm_plan_q: cummPlanQ,
        cumm_plan_v: cummPlanV,
        prorata_q: prorataQ,
        prorata_v: prorataV,
        cumm_act_q: cummActQ,
        cumm_act_v: cummActV,
        delta_cumm_q: deltaCummQ,
        delta_cumm_v: deltaCummV,
        ach_cumm_pct: achCummPct,
        cur_rate_q: curRateQ,
        cur_rate_v: curRateV,
        ask_rate_q: askRateQ,
        ask_rate_v: askRateV,
        devs: partDevs,
      };
    });

    return {
      selDate,
      displayDate,
      totWorkDays,
      elapsedWorkDays,
      remainingWorkDays,
      prorataPct: (prorataFactor * 100).toFixed(1),
      parts,
    };
  }

  function downloadMDSnapshotImage() {
    if (!canExportExec()) return;
    const snap = computeMetricsForSelectedDate();
    const filteredParts = snap.parts.filter((r: any) => matchesMFAndLine(r.mf, r.line));
    const svgEl = document.querySelector("#chart-prod-combo svg") as SVGElement | null;
    if (!svgEl) return;

    let dayPlanQ = 0, dayPlanV = 0, dayActQ = 0, dayActV = 0;
    let cummPlanQ = 0, cummPlanV = 0, cummActQ = 0, cummActV = 0;
    let prorataQ = 0, monthPlanQ = 0;

    const mfMap: Record<string, any> = {};
    filteredParts.forEach((r: any) => {
      dayPlanQ += r.day_plan_q; dayPlanV += r.day_plan_v;
      dayActQ += r.day_act_q;   dayActV += r.day_act_v;
      cummPlanQ += r.cumm_plan_q; cummPlanV += r.cumm_plan_v;
      cummActQ += r.cumm_act_q;   cummActV += r.cumm_act_v;
      prorataQ += r.prorata_q;
      monthPlanQ += r.tot_month_plan_q;

      if (!mfMap[r.mf]) {
        mfMap[r.mf] = {
          mf: r.mf, is_mach: r.is_machining,
          month_q: 0, day_p_q: 0, day_a_q: 0, cumm_p_q: 0, pro_q: 0, cumm_a_q: 0, delta_q: 0,
          month_v: 0, day_p_v: 0, day_a_v: 0, cumm_p_v: 0, pro_v: 0, cumm_a_v: 0, delta_v: 0,
        };
      }
      const g = mfMap[r.mf];
      g.month_q += r.tot_month_plan_q; g.day_p_q += r.day_plan_q; g.day_a_q += r.day_act_q;
      g.cumm_p_q += r.cumm_plan_q; g.pro_q += r.prorata_q; g.cumm_a_q += r.cumm_act_q; g.delta_q += r.delta_cumm_q;
      g.month_v += r.tot_month_plan_v; g.day_p_v += r.day_plan_v; g.day_a_v += r.day_act_v;
      g.cumm_p_v += r.cumm_plan_v; g.pro_v += r.prorata_v; g.cumm_a_v += r.cumm_act_v; g.delta_v += r.delta_cumm_v;
    });

    const mfRows = Object.values(mfMap);
    const valRows = mfRows.filter((g: any) => !g.is_mach);

    const active4M = (DEV_LIST || []).filter(d => {
      const mfName = String(d["Mini Factory"] || "").trim();
      if (!mfName || ["YES", "NO", "UNMAPPED", "UNMAPPED MF"].includes(mfName.toUpperCase())) return false;
      if (STATE.mf !== "ALL" && mfName !== STATE.mf) return false;
      return Boolean(d["Issues"] || d["Action Taken"] || d["4M Category"] || d["Responsible"]);
    });

    function wrapCanvasText(ctx: CanvasRenderingContext2D, text: string, maxW: number) {
      const words = String(text || "--").split(/\s+/);
      const lines: string[] = [];
      let cur = "";
      words.forEach(w => {
        const test = cur ? cur + " " + w : w;
        if (ctx.measureText(test).width > maxW && cur) {
          lines.push(cur);
          cur = w;
        } else {
          cur = test;
        }
      });
      if (cur) lines.push(cur);
      return lines.length ? lines : ["--"];
    }

    const W = 2000;
    const chartBoxW = W - 48;
    const chartBoxH = 390;
    const origW = Number(svgEl.getAttribute("width")) || svgEl.clientWidth || 1300;
    const origH = Number(svgEl.getAttribute("height")) || svgEl.clientHeight || 310;

    const cloneSvg = svgEl.cloneNode(true) as SVGElement;
    cloneSvg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    cloneSvg.setAttribute("viewBox", `0 0 ${origW} ${origH}`);
    cloneSvg.setAttribute("width", String(chartBoxW * 4));
    cloneSvg.setAttribute("height", String(chartBoxH * 4));
    cloneSvg.setAttribute("preserveAspectRatio", "xMidYMid meet");
    cloneSvg.style.fontFamily = "Arial, Helvetica, sans-serif";

    const svgMarkup = new XMLSerializer().serializeToString(cloneSvg)
      .replace(/var\(--text-main\)/g, "#0f172a")
      .replace(/var\(--text-muted\)/g, "#334155")
      .replace(/var\(--border\)/g, "#cbd5e1")
      .replace(/var\(--bg-panel\)/g, "#ffffff")
      .replace(/var\(--bg-card\)/g, "#f8fafc");

    const svgBlob = new Blob([svgMarkup], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(svgBlob);
    const img = new Image();

    img.onload = function () {
      const dpr = 4;
      const measureCanvas = document.createElement("canvas");
      const mCtx = measureCanvas.getContext("2d")!;
      mCtx.font = "12.5px Arial, sans-serif";

      const m4LayoutRows = active4M.map(d => {
        const mfTitle = d["Product Number"] && d["Product Number"] !== "ALL"
          ? `${d["Mini Factory"]} (${d["Product Number"]})`
          : d["Mini Factory"];
        const issLines = wrapCanvasText(mCtx, d["Issues"] || "--", 440);
        const actLines = wrapCanvasText(mCtx, d["Action Taken"] || "--", 520);
        const lineCount = Math.max(issLines.length, actLines.length, 1);
        const rowH = Math.max(32, lineCount * 17 + 14);
        return {
          mfTitle,
          cat: d["4M Category"] || "--",
          issLines,
          actLines,
          resp: d["Responsible"] || "--",
          target: d["Target Date"] || "--",
          rec: d["Recoverable"] || "--",
          esc: d["Escalation"] || "None",
          rowH,
        };
      });

      const tableRowsH = Math.max(mfRows.length, valRows.length) * 30 + 92;
      const m4SectionH = m4LayoutRows.length > 0
        ? (62 + m4LayoutRows.reduce((s, r) => s + r.rowH, 0))
        : 88;

      const chartY = 76;
      const tblY = chartY + chartBoxH + 14;
      const H = tblY + tableRowsH + m4SectionH + 24;

      const canvas = document.createElement("canvas");
      canvas.width = W * dpr;
      canvas.height = H * dpr;
      const ctx = canvas.getContext("2d")!;
      ctx.scale(dpr, dpr);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";

      ctx.fillStyle = "#f1f5f9";
      ctx.fillRect(0, 0, W, H);

      ctx.fillStyle = "#17365d";
      ctx.fillRect(0, 0, W, 62);
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 23px Arial, sans-serif";
      ctx.fillText("EXECUTIVE PRODUCTION SUMMARY", 24, 30);
      ctx.font = "13.5px Arial, sans-serif";
      ctx.fillStyle = "#cbd5e1";
      ctx.fillText(
        `Date: ${snap.displayDate}   |   MF: ${STATE.mf}   |   Line: ${STATE.line}   |   Working: ${snap.elapsedWorkDays}/${snap.totWorkDays} (${snap.prorataPct}% Prorata)   |   Remaining: ${snap.remainingWorkDays}`,
        24, 51
      );

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(24, chartY, chartBoxW, chartBoxH);
      ctx.strokeStyle = "#cbd5e1";
      ctx.strokeRect(24, chartY, chartBoxW, chartBoxH);
      ctx.drawImage(img, 24, chartY, chartBoxW, chartBoxH);

      const halfW = (W - 60) / 2;
      const refCummQ = STATE.planMode === "PRORATA" ? prorataQ : cummPlanQ;
      const cummAch = refCummQ > 0 ? (cummActQ / refCummQ * 100).toFixed(1) + "%" : "100%";

      function drawMiniTable(startX: number, title: string, bannerColor: string, headers: string[], rowsData: any[][], totalsData: any[]) {
        ctx.fillStyle = bannerColor;
        ctx.fillRect(startX, tblY, halfW, 28);
        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 13px Arial, sans-serif";
        ctx.fillText(title, startX + 12, tblY + 19);

        const colW = halfW / headers.length;
        const hdrY = tblY + 28;
        ctx.fillStyle = "#e2e8f0";
        ctx.fillRect(startX, hdrY, halfW, 27);
        ctx.fillStyle = "#0f172a";
        ctx.font = "bold 12px Arial, sans-serif";
        headers.forEach((h, i) => {
          ctx.textAlign = i === 0 ? "left" : "right";
          ctx.fillText(h, i === 0 ? startX + 10 : startX + (i + 1) * colW - 10, hdrY + 18);
        });

        let ry = hdrY + 27;
        rowsData.forEach((rArr, rIdx) => {
          ctx.fillStyle = rIdx % 2 === 0 ? "#ffffff" : "#f8fafc";
          ctx.fillRect(startX, ry, halfW, 28);
          ctx.strokeStyle = "#e2e8f0";
          ctx.strokeRect(startX, ry, halfW, 28);
          rArr.forEach((val, i) => {
            ctx.textAlign = i === 0 ? "left" : "right";
            ctx.font = (i === 0 || i >= headers.length - 3) ? "bold 12px Arial, sans-serif" : "12px Arial, sans-serif";
            if (String(val).startsWith("+")) ctx.fillStyle = "#059669";
            else if (String(val).startsWith("-")) ctx.fillStyle = "#dc2626";
            else ctx.fillStyle = "#0f172a";
            ctx.fillText(String(val), i === 0 ? startX + 10 : startX + (i + 1) * colW - 10, ry + 19);
          });
          ry += 28;
        });

        ctx.fillStyle = "#e2e8f0";
        ctx.fillRect(startX, ry, halfW, 29);
        ctx.fillStyle = "#0f172a";
        ctx.font = "bold 12.5px Arial, sans-serif";
        totalsData.forEach((val, i) => {
          ctx.textAlign = i === 0 ? "left" : "right";
          ctx.fillText(String(val), i === 0 ? startX + 10 : startX + (i + 1) * colW - 10, ry + 20);
        });
        ctx.textAlign = "left";
      }

      const qHeaders = ["Mini Factory", "Month Plan", "Date Plan", "Date Act", "Cumm Plan", "Cumm Act", "Delta", "Ach %"];
      const qRows = mfRows.map((g: any) => {
        const ref = (STATE.planMode === "PRORATA" || g.is_mach) ? g.pro_q : g.cumm_p_q;
        const ach = ref > 0 ? (g.cumm_a_q / ref * 100).toFixed(1) + "%" : "100%";
        return [
          g.mf, fmtQty(g.month_q), fmtQty(g.day_p_q), fmtQty(g.day_a_q),
          fmtQty(g.cumm_p_q), fmtQty(g.cumm_a_q), (g.delta_q >= 0 ? "+" : "") + fmtQty(g.delta_q), ach,
        ];
      });
      const tDQ = mfRows.reduce((a: number, b: any) => a + b.delta_q, 0);
      const qTotals = [
        "TOTAL", fmtQty(monthPlanQ), fmtQty(dayPlanQ), fmtQty(dayActQ),
        fmtQty(cummPlanQ), fmtQty(cummActQ), (tDQ >= 0 ? "+" : "") + fmtQty(tDQ), cummAch,
      ];
      drawMiniTable(24, "PART A — QUANTITY SUMMARY (Nos)", "#17365d", qHeaders, qRows, qTotals);

      const vHeaders = ["Mini Factory", "Month Val", "Date Plan", "Date Act", "Cumm Plan", "Cumm Act", "Delta Val", "Ach %"];
      const vRows = valRows.map((g: any) => {
        const ref = STATE.planMode === "PRORATA" ? g.pro_v : g.cumm_p_v;
        const ach = ref > 0 ? (g.cumm_a_v / ref * 100).toFixed(1) + "%" : "100%";
        return [
          g.mf, fmtValShort(g.month_v), fmtValShort(g.day_p_v), fmtValShort(g.day_a_v),
          fmtValShort(g.cumm_p_v), fmtValShort(g.cumm_a_v), (g.delta_v >= 0 ? "+" : "") + fmtValShort(g.delta_v), ach,
        ];
      });
      const tMV = valRows.reduce((a: number, b: any) => a + b.month_v, 0);
      const tDPV = valRows.reduce((a: number, b: any) => a + b.day_p_v, 0);
      const tDAV = valRows.reduce((a: number, b: any) => a + b.day_a_v, 0);
      const tCPV = valRows.reduce((a: number, b: any) => a + b.cumm_p_v, 0);
      const tCAV = valRows.reduce((a: number, b: any) => a + b.cumm_a_v, 0);
      const tDV = valRows.reduce((a: number, b: any) => a + b.delta_v, 0);
      const vAch = tCPV > 0 ? (tCAV / tCPV * 100).toFixed(1) + "%" : "100%";
      const vTotals = [
        `TOTAL (${scaleUnitLabel()})`, fmtValShort(tMV), fmtValShort(tDPV), fmtValShort(tDAV),
        fmtValShort(tCPV), fmtValShort(tCAV), (tDV >= 0 ? "+" : "") + fmtValShort(tDV), vAch,
      ];
      drawMiniTable(24 + halfW + 12, `PART B — VALUE SUMMARY (${scaleUnitLabel()} — Excl. Machining)`, "#065f46", vHeaders, vRows, vTotals);

      let y4 = tblY + tableRowsH + 8;
      const fullW = W - 48;
      ctx.fillStyle = "#1e293b";
      ctx.fillRect(24, y4, fullW, 28);
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 13px Arial, sans-serif";
      ctx.fillText("MINI FACTORY 4M DEVIATION, ROOT CAUSE, ACTION PLAN & ESCALATION", 36, y4 + 19);
      y4 += 28;

      const m4Cols = [
        { lbl: "Mini Factory", x: 24 },
        { lbl: "4M", x: 215 },
        { lbl: "Issues (Root Cause)", x: 325 },
        { lbl: "Action Taken / Recovery Plan", x: 785 },
        { lbl: "Responsible", x: 1325 },
        { lbl: "Target Date", x: 1525 },
        { lbl: "Rec.", x: 1665 },
        { lbl: "Escalation", x: 1765 },
      ];

      ctx.fillStyle = "#e2e8f0";
      ctx.fillRect(24, y4, fullW, 27);
      ctx.fillStyle = "#0f172a";
      ctx.font = "bold 12px Arial, sans-serif";
      m4Cols.forEach(c => {
        ctx.fillText(c.lbl, c.x + 10, y4 + 18);
      });
      y4 += 27;

      if (m4LayoutRows.length === 0) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(24, y4, fullW, 30);
        ctx.strokeStyle = "#cbd5e1";
        ctx.strokeRect(24, y4, fullW, 30);
        ctx.fillStyle = "#475569";
        ctx.font = "12.5px Arial, sans-serif";
        ctx.fillText("No 4M deviations logged for the selected date / Mini Factory scope.", 36, y4 + 20);
      } else {
        m4LayoutRows.forEach((row, idx) => {
          ctx.fillStyle = idx % 2 === 0 ? "#ffffff" : "#f8fafc";
          ctx.fillRect(24, y4, fullW, row.rowH);
          ctx.strokeStyle = "#cbd5e1";
          ctx.strokeRect(24, y4, fullW, row.rowH);

          ctx.fillStyle = "#0f172a";
          ctx.font = "bold 12.5px Arial, sans-serif";
          ctx.fillText(row.mfTitle, m4Cols[0].x + 10, y4 + 20);

          ctx.fillStyle = row.cat === "Machine" ? "#dc2626" : (row.cat === "Material" ? "#d97706" : "#2563eb");
          ctx.fillText(row.cat, m4Cols[1].x + 10, y4 + 20);

          ctx.fillStyle = "#0f172a";
          ctx.font = "12.5px Arial, sans-serif";
          row.issLines.forEach((ln, li) => {
            ctx.fillText(ln, m4Cols[2].x + 10, y4 + 19 + li * 17);
          });
          row.actLines.forEach((ln, li) => {
            ctx.fillText(ln, m4Cols[3].x + 10, y4 + 19 + li * 17);
          });

          ctx.fillText(row.resp, m4Cols[4].x + 10, y4 + 20);
          ctx.fillText(row.target, m4Cols[5].x + 10, y4 + 20);

          ctx.font = "bold 12.5px Arial, sans-serif";
          ctx.fillStyle = row.rec === "No" ? "#dc2626" : "#059669";
          ctx.fillText(row.rec, m4Cols[6].x + 10, y4 + 20);

          ctx.fillStyle = (row.esc && row.esc !== "None") ? "#dc2626" : "#475569";
          ctx.fillText(row.esc, m4Cols[7].x + 10, y4 + 20);

          y4 += row.rowH;
        });
      }

      URL.revokeObjectURL(url);
      const a = document.createElement("a");
      a.download = `Executive_Summary_MD_${snap.selDate || "Report"}.png`;
      a.href = canvas.toDataURL("image/png");
      a.click();
    };
    img.src = url;
  }

  function syncPopoutUnitButtons() {
    const bV = document.getElementById("btn-pop-val");
    const bQ = document.getElementById("btn-pop-qty");
    if (bV) bV.classList.toggle("active", STATE.popoutUnit === "VAL");
    if (bQ) bQ.classList.toggle("active", STATE.popoutUnit === "QTY");
  }

  function setPopoutUnit(u: string) {
    STATE.popoutUnit = u;
    syncPopoutUnitButtons();
    const ctx = STATE.popoutCtx;
    if (!ctx) return;

    if (ctx.type === "MF") {
      openMFProductPopout(ctx.mfCode, ctx.titleLabel);
    } else if (ctx.type === "DATE_MAT") {
      openDateMaterialPopout(ctx.dateStr);
    } else if (ctx.type === "L7D") {
      setDEUUnit(u);
      openL7DPopout();
    } else if (ctx.type === "TABLE") {
      let targetId = ctx.tableId;
      let targetTitle = ctx.title;
      if (targetId === "tbl-exec-qty" && u === "VAL") {
        targetId = "tbl-exec-val";
        targetTitle = "Mini Factory Production Matrix — Value (Price.xlsx)";
      } else if (targetId === "tbl-exec-val" && u === "QTY") {
        targetId = "tbl-exec-qty";
        targetTitle = "Mini Factory Production Matrix — Quantity (Nos)";
      } else if (["tbl-deu-plant", "tbl-deu-week", "tbl-deu-mf-M1", "tbl-deu-mf-M2", "tbl-deu-mf-M3", "tbl-deu-mf-MC"].includes(targetId)) {
        setDEUUnit(u);
      }
      openTablePopout(targetId, targetTitle);
    }
  }

  function syncPopoutScopeDropdowns() {
    const selMf = document.getElementById("sel-pop-mf") as HTMLSelectElement | null;
    const selLn = document.getElementById("sel-pop-line") as HTMLSelectElement | null;
    if (selMf && selMf.options.length <= 1 && DATA?.meta?.minifactories) {
      (DATA.meta.minifactories || []).forEach((mf: string) => {
        const opt = document.createElement("option");
        opt.value = mf;
        opt.textContent = mf;
        selMf.appendChild(opt);
      });
    }
    if (selLn && selLn.options.length <= 1 && DATA) {
      const lineSet = new Set<string>();
      (DATA.products || []).forEach((p: any) => { if (p.line) lineSet.add(p.line); });
      (DATA.daily_exec?.lines || []).forEach((ln: string) => { if (ln) lineSet.add(ln); });
      Array.from(lineSet).sort().forEach(ln => {
        const opt = document.createElement("option");
        opt.value = ln;
        opt.textContent = ln;
        selLn.appendChild(opt);
      });
    }
    if (selMf) selMf.value = STATE.mf;
    if (selLn) selLn.value = STATE.line;

    // Sync Report Date, Date Range, Plan Mode, Target Src & Scale in Popout Filter Bar
    const selPopDate = document.getElementById("sel-pop-date") as HTMLSelectElement | null;
    const cal: any[] = DATA?.meta?.calendar || [];
    if (selPopDate) {
      selPopDate.innerHTML = cal.map((c: any) => `<option value="${escHtml(c.date)}">${escHtml(c.display)} (${c.is_working ? "Working" : "Off"})</option>`).join("");
      if (STATE.selectedDate) selPopDate.value = STATE.selectedDate;
    }
    const minIso = cal.length ? String(cal[0].date) : "";
    const maxIso = cal.length ? String(cal[cal.length - 1].date) : "";
    const pStart = document.getElementById("inp-pop-start") as HTMLInputElement | null;
    const pEnd = document.getElementById("inp-pop-end") as HTMLInputElement | null;
    if (pStart) {
      if (minIso) pStart.min = minIso;
      if (maxIso) pStart.max = maxIso;
      pStart.value = STATE.dateRangeStart || minIso;
    }
    if (pEnd) {
      if (minIso) pEnd.min = minIso;
      if (maxIso) pEnd.max = maxIso;
      pEnd.value = STATE.dateRangeEnd || STATE.selectedDate || maxIso;
    }
    const pMode = document.getElementById("sel-pop-plan-mode") as HTMLSelectElement | null;
    const pSrc = document.getElementById("sel-pop-target-src") as HTMLSelectElement | null;
    const pScale = document.getElementById("sel-pop-scale") as HTMLSelectElement | null;
    if (pMode) pMode.value = STATE.planMode;
    if (pSrc) pSrc.value = STATE.targetSrc;
    if (pScale) pScale.value = STATE.scale;
    const presetMap: Record<string, string> = {
      MTD: "btn-pop-rng-mtd",
      L7D: "btn-pop-rng-l7d",
      L14D: "btn-pop-rng-l14d",
      ALL: "btn-pop-rng-all",
    };
    Object.entries(presetMap).forEach(([k, id]) => {
      document.getElementById(id)?.classList.toggle("active", STATE.dateRangePreset === k);
    });
  }

  function refreshActivePopoutView() {
    const ctx = STATE.popoutCtx;
    if (!ctx) return;
    syncPopoutScopeDropdowns();
    if (ctx.type === "DATE_MAT") openDateMaterialPopout(STATE.selectedDate || ctx.dateStr);
    else if (ctx.type === "MF") openMFProductPopout(ctx.mfCode, ctx.titleLabel);
    else if (ctx.type === "L7D") openL7DPopout();
    else if (ctx.type === "TABLE") openTablePopout(ctx.tableId, ctx.title);
    else if (ctx.type === "CHART") openChartPopout(ctx.chartId, ctx.title);
  }

  function onPopoutDateChange(newDate: string) {
    if (!newDate) return;
    STATE.selectedDate = newDate;
    STATE.dateRangeEnd = newDate;
    if (STATE.dateRangeStart && STATE.dateRangeStart > newDate) STATE.dateRangeStart = newDate;
    if (STATE.dateRangePreset !== "CUSTOM") STATE.dateRangePreset = "MTD";
    const topDt = document.getElementById("sel-top-date") as HTMLSelectElement | null;
    if (topDt) topDt.value = newDate;
    syncDateRangeControls();
    renderAll();
    refreshActivePopoutView();
  }

  function onPopoutRangeChange() {
    const pStart = document.getElementById("inp-pop-start") as HTMLInputElement | null;
    const pEnd = document.getElementById("inp-pop-end") as HTMLInputElement | null;
    const tStart = document.getElementById("inp-range-start") as HTMLInputElement | null;
    const tEnd = document.getElementById("inp-range-end") as HTMLInputElement | null;
    if (tStart && pStart) tStart.value = pStart.value;
    if (tEnd && pEnd) tEnd.value = pEnd.value;
    onDateRangeChange();
    refreshActivePopoutView();
  }

  function onPopoutPreset(preset: string) {
    setDateRangePreset(preset);
    refreshActivePopoutView();
  }

  function onPopoutGlobalFilterChange() {
    const pMode = document.getElementById("sel-pop-plan-mode") as HTMLSelectElement | null;
    const pSrc = document.getElementById("sel-pop-target-src") as HTMLSelectElement | null;
    const pScale = document.getElementById("sel-pop-scale") as HTMLSelectElement | null;
    if (pMode) {
      STATE.planMode = pMode.value;
      const topM = document.getElementById("sel-plan-mode") as HTMLSelectElement | null;
      if (topM) topM.value = pMode.value;
    }
    if (pSrc) {
      STATE.targetSrc = pSrc.value;
      const topS = document.getElementById("sel-target-src") as HTMLSelectElement | null;
      if (topS) topS.value = pSrc.value;
    }
    if (pScale) {
      STATE.scale = pScale.value;
      const topSc = document.getElementById("sel-scale") as HTMLSelectElement | null;
      if (topSc) topSc.value = pScale.value;
    }
    renderAll();
    refreshActivePopoutView();
  }

  function onPopoutScopeFilterChange() {
    const selMf = document.getElementById("sel-pop-mf") as HTMLSelectElement | null;
    const selLn = document.getElementById("sel-pop-line") as HTMLSelectElement | null;
    if (selMf) {
      STATE.mf = selMf.value;
      const topMf = document.getElementById("sel-mf") as HTMLSelectElement | null;
      if (topMf) topMf.value = STATE.mf;
    }
    if (selLn) {
      STATE.line = selLn.value;
      const topLn = document.getElementById("sel-line") as HTMLSelectElement | null;
      if (topLn) topLn.value = STATE.line;
    }
    renderAll();
    refreshActivePopoutView();
  }

  function togglePopoutModeButtons(isChart: boolean) {
    const csvBtn = document.getElementById("btn-popout-csv");
    const pngBtn = document.getElementById("btn-popout-png");
    const searchEl = document.getElementById("inp-popout-search");
    if (csvBtn) csvBtn.style.display = isChart ? "none" : "";
    if (searchEl) searchEl.style.display = isChart ? "none" : "";
    if (pngBtn) pngBtn.style.display = isChart && canExportExec() ? "" : "none";
  }

  function openTablePopout(tableId: string, title: string) {
    const srcTable = document.getElementById(tableId);
    if (!srcTable) return;
    if (tableId === "tbl-exec-qty") STATE.popoutUnit = "QTY";
    else if (tableId === "tbl-exec-val") STATE.popoutUnit = "VAL";
    else STATE.popoutUnit = STATE.deuUnit;
    syncPopoutUnitButtons();
    syncPopoutScopeDropdowns();
    togglePopoutModeButtons(false);

    STATE.popoutCtx = { type: "TABLE", tableId, title };
    const titleEl = document.getElementById("popout-win-title");
    if (titleEl) titleEl.textContent = `${title} — As of ${CAL_MAP[STATE.selectedDate]?.display || STATE.selectedDate}`;
    const searchEl = document.getElementById("inp-popout-search") as HTMLInputElement | null;
    if (searchEl) searchEl.value = "";

    const clone = srcTable.cloneNode(true) as HTMLElement;
    clone.id = "tbl-popout-active";
    const body = document.getElementById("popout-win-body");
    if (body) {
      body.innerHTML = "";
      body.appendChild(clone);
    }

    const csvBtn = document.getElementById("btn-popout-csv");
    if (csvBtn) csvBtn.onclick = () => exportTableCSV("tbl-popout-active", title.replace(/\s+/g, "_") + ".csv");
    document.getElementById("modal-popout")?.classList.add("open");
  }

  function openChartPopout(chartId: string, title: string) {
    const srcChart = document.getElementById(chartId);
    if (!srcChart) return;
    syncPopoutUnitButtons();
    syncPopoutScopeDropdowns();
    togglePopoutModeButtons(true);

    STATE.popoutCtx = { type: "CHART", chartId, title };
    const titleEl = document.getElementById("popout-win-title");
    if (titleEl) titleEl.textContent = `${title} — As of ${CAL_MAP[STATE.selectedDate]?.display || STATE.selectedDate}`;

    const body = document.getElementById("popout-win-body");
    if (body) {
      body.innerHTML = "";
      const stage = document.createElement("div");
      stage.className = "popout-chart-stage";
      const inner = document.createElement("div");
      inner.className = "popout-chart-stage-inner";
      const cloned = srcChart.cloneNode(true) as HTMLElement;
      cloned.id = `${chartId}-pop-clone`;
      cloned.style.height = "auto";
      cloned.style.minHeight = "420px";
      cloned.style.width = "100%";
      inner.appendChild(cloned);
      stage.appendChild(inner);
      body.appendChild(stage);
    }
    document.getElementById("modal-popout")?.classList.add("open");
  }

  function exportPopoutChartPng() {
    if (!canExportExec()) return;
    const svgEl = document.querySelector("#popout-win-body svg") as SVGElement | null;
    if (!svgEl) return;
    const vb = svgEl.getAttribute("viewBox");
    let w = 1600;
    let h = 760;
    if (vb) {
      const parts = vb.split(/[\s,]+/).map(Number);
      if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
        w = 1800;
        h = Math.max(480, Math.round((parts[3] / parts[2]) * w));
      }
    }
    const serialized = new XMLSerializer().serializeToString(svgEl);
    const blob = new Blob([serialized], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        const a = document.createElement("a");
        const titleTxt = (STATE.popoutCtx?.title || "Chart").replace(/[^a-zA-Z0-9_-]+/g, "_");
        a.href = canvas.toDataURL("image/png");
        a.download = `${titleTxt}_${STATE.selectedDate || "export"}.png`;
        a.click();
      }
      URL.revokeObjectURL(url);
    };
    img.src = url;
  }

  function closeTablePopout() {
    document.getElementById("modal-popout")?.classList.remove("open");
    STATE.popoutCtx = null;
  }

  function openDateMaterialPopout(dateStr?: string) {
    const targetDate = dateStr || STATE.selectedDate;
    if (!targetDate) return;

    if (!STATE.popoutCtx || STATE.popoutCtx.type !== "DATE_MAT") {
      STATE.popoutUnit = STATE.deuUnit;
    }
    STATE.popoutCtx = { type: "DATE_MAT", dateStr: targetDate };
    syncPopoutUnitButtons();
    syncPopoutScopeDropdowns();
    togglePopoutModeButtons(false);

    const isVal = STATE.popoutUnit === "VAL";
    const dispDate = CAL_MAP[targetDate]?.display || targetDate;
    const scopeTags: string[] = [];
    if (STATE.mf !== "ALL") scopeTags.push(`MF: ${STATE.mf}`);
    if (STATE.line !== "ALL") scopeTags.push(`Line: ${STATE.line}`);
    const scopeStr = scopeTags.length ? ` | ${scopeTags.join(" • ")}` : " | All MF & Lines";

    const titleEl = document.getElementById("popout-win-title");
    if (titleEl) {
      titleEl.textContent =
        `Date Drill-Down wrt Material: ${dispDate} (${isVal ? "Value: " + scaleUnitLabel() : "Quantity: Nos"})${scopeStr}`;
    }
    const searchEl = document.getElementById("inp-popout-search") as HTMLInputElement | null;
    if (searchEl) searchEl.value = "";

    const partDaily = (DATA.daily_exec?.part_daily || []).filter((r: any) =>
      r.date === targetDate && matchesMFAndLine(r.mf, r.line)
    );

    partDaily.sort((a: any, b: any) => {
      const va = isVal ? Math.max(b.plan_v, b.act_v) : Math.max(b.plan_q, b.act_q);
      const vb = isVal ? Math.max(a.plan_v, a.act_v) : Math.max(a.plan_q, a.act_q);
      return va - vb;
    });

    let totP = 0, totA = 0, totValA = 0;
    let rowsHtml = "";
    partDaily.forEach((r: any, idx: number) => {
      const isMach = r.mf === "M/C";
      const useV = isVal && !isMach;
      const pVal = useV ? r.plan_v : r.plan_q;
      const aVal = useV ? r.act_v : r.act_q;
      const diff = aVal - pVal;
      const pva = pVal > 0 ? (aVal / pVal * 100) : (aVal > 0 ? 100 : 0);
      const fmtM = (v: number) => useV ? fmtVal(v) : fmtQty(v);

      if (!isVal || !isMach) {
        totP += pVal;
        totA += aVal;
      }
      totValA += r.act_v;

      rowsHtml += `
        <tr>
          <td class="center">${idx + 1}</td>
          <td style="font-weight:800">${escHtml(r.mf)}</td>
          <td>${escHtml(r.line)}</td>
          <td style="font-weight:800;color:var(--blue)">${escHtml(r.part)}</td>
          <td>${escHtml(r.name)}</td>
          <td class="num">${isMach ? "--" : ("₹" + Number(r.price || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }))}</td>
          <td class="num" style="color:var(--blue);font-weight:700">${fmtM(pVal)}${isVal && isMach ? " Nos" : ""}</td>
          <td class="num" style="color:var(--green);font-weight:800">${fmtM(aVal)}${isVal && isMach ? " Nos" : ""}</td>
          <td class="num" style="color:${diff >= 0 ? 'var(--green)' : 'var(--red)'};font-weight:800">${diff >= 0 ? '+' : ''}${fmtM(diff)}</td>
          <td class="num"><span class="pill ${pva >= 95 ? 'green' : (pva >= 80 ? 'amber' : 'red')}">${pva.toFixed(1)}%</span></td>
          <td class="num" style="font-weight:700">${isMach ? "--" : fmtVal(r.act_v)}</td>
        </tr>
      `;
    });

    const totDiff = totA - totP;
    const totPva = totP > 0 ? (totA / totP * 100) : (totA > 0 ? 100 : 0);
    const fmtTot = (v: number) => isVal ? fmtVal(v) : fmtQty(v);

    const tblHtml = `
      <table class="data-grid" id="tbl-popout-active">
        <thead>
          <tr>
            <th class="center" style="width:45px;">#</th>
            <th>MF</th>
            <th>Line</th>
            <th>Material / Part No.</th>
            <th>Material Description</th>
            <th class="num">Unit Price</th>
            <th class="num">${dispDate} Plan</th>
            <th class="num">${dispDate} Actual</th>
            <th class="num">Variance</th>
            <th class="num">PVA %</th>
            <th class="num">Actual Value</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml || `<tr><td colspan="11" class="center" style="padding:18px;color:var(--text-muted)">No material records found for ${escHtml(dispDate)} under current filter.</td></tr>`}
        </tbody>
        <tfoot>
          <tr>
            <td colspan="6">TOTAL (${partDaily.length} Materials on ${escHtml(dispDate)})</td>
            <td class="num">${fmtTot(totP)}</td>
            <td class="num">${fmtTot(totA)}</td>
            <td class="num" style="color:${totDiff >= 0 ? 'var(--green)' : 'var(--red)'}">${totDiff >= 0 ? '+' : ''}${fmtTot(totDiff)}</td>
            <td class="num">${totPva.toFixed(1)}%</td>
            <td class="num">${fmtVal(totValA)}</td>
          </tr>
        </tfoot>
      </table>
    `;

    const body = document.getElementById("popout-win-body");
    if (body) body.innerHTML = tblHtml;
    const csvBtn = document.getElementById("btn-popout-csv");
    if (csvBtn) csvBtn.onclick = () => exportTableCSV("tbl-popout-active", `Date_${targetDate}_Material_Breakdown.csv`);
    document.getElementById("modal-popout")?.classList.add("open");
  }

  function openMFProductPopout(mfShortCode: string, titleLabel: string) {
    if (!STATE.popoutCtx || STATE.popoutCtx.type !== "MF") {
      STATE.popoutUnit = STATE.deuUnit;
    }
    STATE.popoutCtx = { type: "MF", mfCode: mfShortCode, titleLabel };
    syncPopoutUnitButtons();
    syncPopoutScopeDropdowns();
    togglePopoutModeButtons(false);

    const snap = computeMetricsForSelectedDate();
    const isMach = mfShortCode === "M/C";
    const isVal = STATE.popoutUnit === "VAL" && !isMach;

    const mfParts = (snap.parts || [])
      .filter((p: any) => normalizeMFShortJS(p.mf) === mfShortCode && (STATE.line === "ALL" || String(p.line || "").toLowerCase() === STATE.line.toLowerCase()))
      .sort((a: any, b: any) => (isVal ? (b.cumm_plan_v - a.cumm_plan_v) : (b.cumm_plan_q - a.cumm_plan_q)));

    const titleEl = document.getElementById("popout-win-title");
    if (titleEl) {
      titleEl.textContent =
        `${titleLabel} — Product-Level Plan vs Actual (${isVal ? "Value: " + scaleUnitLabel() : "Quantity: Nos"}) | As of ${snap.displayDate}`;
    }
    const searchEl = document.getElementById("inp-popout-search") as HTMLInputElement | null;
    if (searchEl) searchEl.value = "";

    let tMonthQ = 0, tDayP = 0, tDayA = 0, tCumP = 0, tCumA = 0, tCumValA = 0;
    let rowsHtml = "";

    mfParts.forEach((p: any, idx: number) => {
      const dp = isVal ? p.day_plan_v : p.day_plan_q;
      const da = isVal ? p.day_act_v : p.day_act_q;
      const cp = isVal ? p.cumm_plan_v : p.cumm_plan_q;
      const ca = isVal ? p.cumm_act_v : p.cumm_act_q;
      const diff = ca - cp;
      const pva = cp > 0 ? (ca / cp * 100) : (ca > 0 ? 100 : 0);
      const fmtM = (v: number) => isVal ? fmtVal(v) : fmtQty(v);

      tMonthQ += p.tot_month_plan_q;
      tDayP += dp;
      tDayA += da;
      tCumP += cp;
      tCumA += ca;
      tCumValA += p.cumm_act_v;

      rowsHtml += `
        <tr>
          <td class="center">${idx + 1}</td>
          <td>${escHtml(p.line || "--")}</td>
          <td style="font-weight:800;color:var(--blue)">${escHtml(p.part)}</td>
          <td>${escHtml(p.name)}</td>
          <td class="num">${isMach ? "--" : ("₹" + Number(p.unit_price || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }))}</td>
          <td class="num">${fmtQty(p.tot_month_plan_q)}</td>
          <td class="num" style="color:var(--blue);font-weight:700">${fmtM(dp)}</td>
          <td class="num" style="color:var(--green);font-weight:800">${fmtM(da)}</td>
          <td class="num">${fmtM(cp)}</td>
          <td class="num" style="font-weight:800">${fmtM(ca)}</td>
          <td class="num" style="color:${diff >= 0 ? 'var(--green)' : 'var(--red)'};font-weight:800">${diff >= 0 ? '+' : ''}${fmtM(diff)}</td>
          <td class="num"><span class="pill ${pva >= 95 ? 'green' : (pva >= 80 ? 'amber' : 'red')}">${pva.toFixed(1)}%</span></td>
          <td class="num" style="font-weight:700">${isMach ? "--" : fmtVal(p.cumm_act_v)}</td>
        </tr>
      `;
    });

    const totDiff = tCumA - tCumP;
    const totPva = tCumP > 0 ? (tCumA / tCumP * 100) : (tCumA > 0 ? 100 : 0);
    const fmtM = (v: number) => isVal ? fmtVal(v) : fmtQty(v);

    const tblHtml = `
      <table class="data-grid" id="tbl-popout-active">
        <thead>
          <tr>
            <th class="center" style="width:45px;">#</th>
            <th>Line</th>
            <th>Product Number</th>
            <th>Product Name</th>
            <th class="num">Unit Price</th>
            <th class="num">Month Plan (Nos)</th>
            <th class="num">Date Plan</th>
            <th class="num">Date Actual</th>
            <th class="num">Cumm Plan</th>
            <th class="num">Cumm Actual</th>
            <th class="num">Variance</th>
            <th class="num">PVA %</th>
            <th class="num">Cumm Act Val</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml || `<tr><td colspan="13" class="center" style="padding:18px;color:var(--text-muted)">No products mapped to ${escHtml(titleLabel)}.</td></tr>`}
        </tbody>
        <tfoot>
          <tr>
            <td colspan="5">TOTAL ${escHtml(titleLabel)} (${mfParts.length} Products)</td>
            <td class="num">${fmtQty(tMonthQ)}</td>
            <td class="num">${fmtM(tDayP)}</td>
            <td class="num">${fmtM(tDayA)}</td>
            <td class="num">${fmtM(tCumP)}</td>
            <td class="num">${fmtM(tCumA)}</td>
            <td class="num" style="color:${totDiff >= 0 ? 'var(--green)' : 'var(--red)'}">${totDiff >= 0 ? '+' : ''}${fmtM(totDiff)}</td>
            <td class="num">${totPva.toFixed(1)}%</td>
            <td class="num">${isMach ? "--" : fmtVal(tCumValA)}</td>
          </tr>
        </tfoot>
      </table>
    `;

    const body = document.getElementById("popout-win-body");
    if (body) body.innerHTML = tblHtml;
    const csvBtn = document.getElementById("btn-popout-csv");
    if (csvBtn) csvBtn.onclick = () => exportTableCSV("tbl-popout-active", `${mfShortCode.replace("/", "")}_Product_Breakdown.csv`);
    document.getElementById("modal-popout")?.classList.add("open");
  }

  function filterPopoutTable() {
    const q = ((document.getElementById("inp-popout-search") as HTMLInputElement | null)?.value || "").trim().toLowerCase();
    const tbl = document.getElementById("tbl-popout-active");
    if (!tbl) return;
    tbl.querySelectorAll("tbody tr").forEach((tr: any) => {
      const txt = (tr.innerText || "").toLowerCase();
      tr.style.display = (!q || txt.includes(q)) ? "" : "none";
    });
  }

  function drillDownAction() {
    if (STATE.activeTab === "rmpm") {
      if (STATE.rmpmSubtab !== "crit") {
        switchRMPMSubtab("crit", document.getElementById("btn-sub-crit"));
      }
      rmpmDrillDown();
      return;
    }
    if (STATE.activeTab === "exec2" || STATE.activeTab === "daily-exec") {
      const mfs = DATA.meta.minifactories || [];
      if (STATE.mf === "ALL" && mfs.length === 1) {
        STATE.mf = mfs[0];
        const selMf = document.getElementById("sel-mf") as HTMLSelectElement | null;
        if (selMf) selMf.value = mfs[0];
      }
      const partsBtn = document.querySelectorAll(".tab-btn")[2] as HTMLElement;
      switchTab("parts", partsBtn);
      renderAll();
    }
  }

  function drillUpAction() {
    if (STATE.activeTab === "rmpm") {
      rmpmDrillUp();
      return;
    }
    if (STATE.mf !== "ALL") {
      STATE.mf = "ALL";
      STATE.line = "ALL";
      const selMf = document.getElementById("sel-mf") as HTMLSelectElement | null;
      if (selMf) selMf.value = "ALL";
      const selLn = document.getElementById("sel-line") as HTMLSelectElement | null;
      if (selLn) selLn.value = "ALL";
    }
    const execBtn = document.querySelectorAll(".tab-btn")[1] as HTMLElement;
    switchTab("exec2", execBtn);
    renderAll();
  }

  function drillToMiniFactory(mf: string) {
    const selMf = document.getElementById("sel-mf") as HTMLSelectElement | null;
    if (selMf) selMf.value = mf;
    STATE.mf = mf;
    const partsBtn = document.querySelectorAll(".tab-btn")[2] as HTMLElement;
    switchTab("parts", partsBtn);
    renderAll();
  }

  function switchRMPMSubtab(subId: string, btn: HTMLElement | null) {
    STATE.rmpmSubtab = subId;
    document.querySelectorAll(".subpane").forEach(p => p.classList.remove("active"));
    document.querySelectorAll(".subtab-btn").forEach(b => b.classList.remove("active"));
    document.getElementById("subpane-rmpm-" + subId)?.classList.add("active");
    if (btn) btn.classList.add("active");
  }

  function setRMPMWeek(wId: string) {
    STATE.rmpmWeek = wId;
    renderRMPMSchedule();
  }

  function rmpmDrillDown() {
    const weeks = (DATA.rmpm && DATA.rmpm.weeks) || [];
    if (!weeks.length) return;
    if (STATE.rmpmWeek === "ALL") {
      const cut = DATA.rmpm.cutoff_date || STATE.selectedDate;
      const found = weeks.find((w: any) => (w.dates || []).includes(cut));
      STATE.rmpmWeek = found ? found.id : weeks[0].id;
    } else {
      const idx = weeks.findIndex((w: any) => w.id === STATE.rmpmWeek);
      if (idx >= 0 && idx + 1 < weeks.length) {
        STATE.rmpmWeek = weeks[idx + 1].id;
      }
    }
    renderRMPMSchedule();
  }

  function rmpmDrillUp() {
    STATE.rmpmWeek = "ALL";
    renderRMPMSchedule();
  }

  function togglePanel(panelId: string) {
    const pnl = document.getElementById(panelId);
    if (!pnl) return;
    pnl.classList.toggle("collapsed");
    setTimeout(() => drawProductionComboChart(), 50);
  }

  function collapseExpandAllPanels(collapse: boolean) {
    document.querySelectorAll(".panel").forEach(p => p.classList.toggle("collapsed", collapse));
    if (!collapse) setTimeout(() => drawProductionComboChart(), 50);
  }

  function setSort(tableKey: string, col: string) {
    const s = STATE.sort[tableKey];
    if (s.col === col) {
      s.dir = s.dir === "asc" ? "desc" : "asc";
    } else {
      s.col = col;
      s.dir = "asc";
    }
    renderAll();
  }

  function sortArray(arr: any[], tableKey: string) {
    const { col, dir } = STATE.sort[tableKey];
    const mult = dir === "asc" ? 1 : -1;
    return [...arr].sort((a, b) => {
      const va = a[col];
      const vb = b[col];
      if (typeof va === "number" && typeof vb === "number") return (va - vb) * mult;
      return String(va || "").localeCompare(String(vb || "")) * mult;
    });
  }

  function sortIcon(tableKey: string, col: string) {
    const s = STATE.sort[tableKey];
    if (s.col !== col) return `<span class="sort-ind">⇅</span>`;
    return `<span class="sort-ind" style="color:var(--blue)">${s.dir === "asc" ? "▲" : "▼"}</span>`;
  }
  function populateDropdowns() {
    if (!DATA || !DATA.meta) return;
    const m = DATA.meta;

    Object.keys(CAL_MAP).forEach(k => delete CAL_MAP[k]);
    (m.calendar || []).forEach((c: any) => {
      CAL_MAP[c.date] = c;
    });

    const selMf = document.getElementById("sel-mf") as HTMLSelectElement | null;
    if (selMf) {
      selMf.innerHTML = `<option value="ALL">All MF</option>`;
      (m.minifactories || []).forEach((mf: string) => {
        const opt = document.createElement("option");
        opt.value = mf;
        opt.textContent = mf;
        selMf.appendChild(opt);
      });
      selMf.value = STATE.mf;
    }

    const selLine = document.getElementById("sel-line") as HTMLSelectElement | null;
    if (selLine) {
      selLine.innerHTML = `<option value="ALL">All Lines</option>`;
      const lineSet = new Set<string>();
      (DATA.products || []).forEach((p: any) => { if (p.line) lineSet.add(p.line); });
      (DATA.daily_exec?.lines || []).forEach((ln: string) => { if (ln) lineSet.add(ln); });
      (DATA.crm?.lines || []).forEach((ln: string) => { if (ln) lineSet.add(ln); });
      Array.from(lineSet).sort().forEach(ln => {
        const opt = document.createElement("option");
        opt.value = ln;
        opt.textContent = ln;
        selLine.appendChild(opt);
      });
      selLine.value = STATE.line;
    }

    const selDate = document.getElementById("sel-top-date") as HTMLSelectElement | null;
    if (selDate) {
      selDate.innerHTML = "";
      const calList = m.calendar || [];
      calList.forEach((c: any) => {
        const opt = document.createElement("option");
        opt.value = c.date;
        opt.textContent = `${c.display} (${c.is_working ? "Working" : "Holiday/Off"})`;
        selDate.appendChild(opt);
      });
      if (!STATE.selectedDate || !CAL_MAP[STATE.selectedDate]) {
        STATE.selectedDate = pickDefaultLandingDate(calList, m.default_ref_date);
        STATE.dateRangeEnd = STATE.selectedDate;
        STATE.dateRangeStart = calList.length ? String(calList[0].date) : "";
        STATE.dateRangePreset = "MTD";
      }
      if (STATE.selectedDate) {
        selDate.value = STATE.selectedDate;
      }
    }

    const selTpDate = document.getElementById("sel-today-plan-date") as HTMLSelectElement | null;
    if (selTpDate) {
      const planDates: string[] = Array.isArray(m.plan_dates) && m.plan_dates.length
        ? m.plan_dates
        : (m.calendar || []).map((c: any) => c.date);
      selTpDate.innerHTML = "";
      planDates.forEach((d: string) => {
        const opt = document.createElement("option");
        opt.value = d;
        opt.textContent = CAL_MAP[d]?.display ? `${CAL_MAP[d].display} (${CAL_MAP[d].is_working ? "Working" : "Off"})` : fmtDRDateDMY(d);
        selTpDate.appendChild(opt);
      });
      if (!STATE.todayPlanDate || !planDates.includes(STATE.todayPlanDate)) {
        STATE.todayPlanDate = m.default_today_date || STATE.selectedDate || planDates[0] || "";
      }
      if (STATE.todayPlanDate) selTpDate.value = STATE.todayPlanDate;
    }

    // Build date options for Production Planner & Team Leader views (fallback to full period month if Calendar.xlsx missing)
    const roleCalList = (m.calendar && m.calendar.length)
      ? m.calendar
      : (() => {
          const [yrStr, moStr] = String(STATE.periodYm || "2026-12").split("-");
          const yr = Number(yrStr) || 2026;
          const mo = Number(moStr) || 12;
          const daysInMo = new Date(yr, mo, 0).getDate();
          const monShort = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
          const out: any[] = [];
          for (let d = 1; d <= daysInMo; d++) {
            const iso = `${yr}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
            const dt = new Date(yr, mo - 1, d);
            const isSun = dt.getDay() === 0;
            out.push({ date: iso, display: `${String(d).padStart(2, "0")}-${monShort[mo - 1] || moStr}`, is_working: !isSun });
          }
          return out;
        })();

    const defaultRoleDate = STATE.selectedDate || (roleCalList.length ? roleCalList[0].date : "");
    if (!STATE.plannerDate || !roleCalList.some((c: any) => c.date === STATE.plannerDate)) {
      STATE.plannerDate = defaultRoleDate;
    }
    if (!STATE.tlDate || !roleCalList.some((c: any) => c.date === STATE.tlDate)) {
      STATE.tlDate = defaultRoleDate;
    }

    const selPlDate = document.getElementById("sel-pl-date") as HTMLSelectElement | null;
    if (selPlDate) {
      selPlDate.innerHTML = "";
      roleCalList.forEach((c: any) => {
        const opt = document.createElement("option");
        opt.value = c.date;
        opt.textContent = `${c.display} (${c.is_working ? "Working" : "Off"})`;
        selPlDate.appendChild(opt);
      });
      if (STATE.plannerDate) selPlDate.value = STATE.plannerDate;
    }

    const selTlDate = document.getElementById("sel-tl-date") as HTMLSelectElement | null;
    if (selTlDate) {
      selTlDate.innerHTML = "";
      roleCalList.forEach((c: any) => {
        const opt = document.createElement("option");
        opt.value = c.date;
        opt.textContent = `${c.display} (${c.is_working ? "Working" : "Off"})`;
        selTlDate.appendChild(opt);
      });
      if (STATE.tlDate) selTlDate.value = STATE.tlDate;
    }

    const selPlPreset = document.getElementById("pl-add-preset") as HTMLSelectElement | null;
    if (selPlPreset) {
      selPlPreset.innerHTML = `<option value="">-- Select from Master / Demand Catalog or Enter Below --</option>`;
      const sortedProds = [...(DATA.products || [])].sort((a: any, b: any) =>
        `${a.mf}::${a.part}`.localeCompare(`${b.mf}::${b.part}`)
      );
      sortedProds.forEach((p: any) => {
        const opt = document.createElement("option");
        opt.value = JSON.stringify({ mf: p.mf || "MF1", line: p.line || p.mf || "MF1", part: p.part || "", name: p.name || p.part || "" });
        opt.textContent = `[${p.mf || "MF"}] ${p.part} — ${p.name || ""} (${p.line || ""})`;
        selPlPreset.appendChild(opt);
      });
    }

    const inpTlName = document.getElementById("inp-tl-name") as HTMLInputElement | null;
    if (inpTlName && STATE.tlName && !inpTlName.value) {
      inpTlName.value = STATE.tlName;
    }

    const selRmpSupp = document.getElementById("sel-rmpm-supp") as HTMLSelectElement | null;
    if (selRmpSupp && DATA.rmpm && DATA.rmpm.suppliers) {
      selRmpSupp.innerHTML = `<option value="ALL">All Suppliers</option>`;
      DATA.rmpm.suppliers.forEach((s: string) => {
        const opt = document.createElement("option");
        opt.value = s;
        opt.textContent = s;
        selRmpSupp.appendChild(opt);
      });
    }

    const selCrmLine = document.getElementById("sel-crm-line") as HTMLSelectElement | null;
    if (selCrmLine && DATA.crm && DATA.crm.lines) {
      selCrmLine.innerHTML = `<option value="ALL">All Lines</option>`;
      DATA.crm.lines.forEach((ln: string) => {
        const opt = document.createElement("option");
        opt.value = ln;
        opt.textContent = ln;
        selCrmLine.appendChild(opt);
      });
    }

    if (DATA.manpower && DATA.manpower.available) {
      const selMpYr = document.getElementById("sel-mp-year") as HTMLSelectElement | null;
      if (selMpYr) {
        selMpYr.innerHTML = "";
        (DATA.manpower.years || []).forEach((y: string) => {
          const opt = document.createElement("option");
          opt.value = y;
          opt.textContent = y;
          selMpYr.appendChild(opt);
        });
        if (!STATE.mpYear) STATE.mpYear = DATA.manpower.default_year || "";
        if (STATE.mpYear) selMpYr.value = STATE.mpYear;
      }
      if (!STATE.mpMonth) STATE.mpMonth = DATA.manpower.default_month || "";
      populateMPMonthDropdown(STATE.mpMonth);

      const selMpShift = document.getElementById("sel-mp-shift") as HTMLSelectElement | null;
      if (selMpShift) {
        selMpShift.innerHTML = `<option value="ALL">All Shifts</option>`;
        (DATA.manpower.shifts || []).forEach((s: string) => {
          const opt = document.createElement("option");
          opt.value = s;
          opt.textContent = s;
          selMpShift.appendChild(opt);
        });
      }

      const selMpCat = document.getElementById("sel-mp-cat") as HTMLSelectElement | null;
      if (selMpCat) {
        selMpCat.innerHTML = `<option value="ALL">All Categories</option>`;
        (DATA.manpower.categories || []).forEach((c: string) => {
          const opt = document.createElement("option");
          opt.value = c;
          opt.textContent = c;
          selMpCat.appendChild(opt);
        });
      }
    }
  }

  function getLocalTodayIso(): string {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function parseFlexibleDateIso(val: any): string {
    const s = String(val || "").trim();
    if (!s || s === "--") return "";
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    const dmy = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
    if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
    const dt = new Date(s);
    if (!isNaN(dt.getTime())) {
      return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
    }
    return "";
  }

  function get4MTargetDueInfo(dev: any): { status: "CLOSED" | "NONE" | "OVERDUE" | "DUE_TODAY" | "DUE_SOON" | "ON_TRACK"; days: number; label: string; iso: string } {
    const st = String(dev?.["Status"] || "Open").trim().toLowerCase();
    const iso = parseFlexibleDateIso(dev?.["Target Date"]);
    if (st === "closed") return { status: "CLOSED", days: 0, label: "", iso };
    if (!iso) return { status: "NONE", days: 0, label: "", iso: "" };
    const todayIso = getLocalTodayIso();
    const t0 = new Date(`${todayIso}T00:00:00`).getTime();
    const t1 = new Date(`${iso}T00:00:00`).getTime();
    const daysDiff = Math.round((t1 - t0) / 86400000);
    if (daysDiff < 0) return { status: "OVERDUE", days: Math.abs(daysDiff), label: `Overdue ${Math.abs(daysDiff)}d`, iso };
    if (daysDiff === 0) return { status: "DUE_TODAY", days: 0, label: "Due Today", iso };
    if (daysDiff <= 2) return { status: "DUE_SOON", days: daysDiff, label: `Due ${daysDiff}d`, iso };
    return { status: "ON_TRACK", days: daysDiff, label: "", iso };
  }

  function format4MTargetDateCell(dev: any): string {
    const raw = String(dev?.["Target Date"] || "").trim() || "--";
    const info = get4MTargetDueInfo(dev);
    if (info.status === "OVERDUE") {
      return `${escHtml(raw)} <span class="m4-due-badge overdue" title="Target date passed ${info.days} day(s) ago">${escHtml(info.label)}</span>`;
    }
    if (info.status === "DUE_TODAY") {
      return `${escHtml(raw)} <span class="m4-due-badge due-today" title="Target date is today">Due Today</span>`;
    }
    if (info.status === "DUE_SOON") {
      return `${escHtml(raw)} <span class="m4-due-badge due-soon" title="Target date approaching">${escHtml(info.label)}</span>`;
    }
    return escHtml(raw);
  }

  function format4MOverdueSubline(dev: any): string {
    const info = get4MTargetDueInfo(dev);
    if (info.status === "OVERDUE") {
      return `<div style="margin-top:2px;"><span class="m4-due-badge overdue" style="margin-left:0;">Target ${escHtml(info.iso)} · ${escHtml(info.label)}</span></div>`;
    }
    if (info.status === "DUE_TODAY") {
      return `<div style="margin-top:2px;"><span class="m4-due-badge due-today" style="margin-left:0;">Target ${escHtml(info.iso)} · Due Today</span></div>`;
    }
    return "";
  }

  function updateOverdue4MNavBadge() {
    let overdueCnt = 0;
    let dueTodayCnt = 0;
    (DEV_LIST || []).forEach((d: any) => {
      if (STATE.mf !== "ALL" && String(d["Mini Factory"] || "") !== STATE.mf && normalizeMFShortJS(d["Mini Factory"]) !== normalizeMFShortJS(STATE.mf)) return;
      const info = get4MTargetDueInfo(d);
      if (info.status === "OVERDUE") overdueCnt++;
      else if (info.status === "DUE_TODAY") dueTodayCnt++;
    });

    const navBtn = document.querySelector('.tab-btn[data-tab="4m"]');
    if (navBtn) {
      let existing = navBtn.querySelector(".m4-nav-overdue") as HTMLElement | null;
      if (overdueCnt > 0) {
        if (!existing) {
          existing = document.createElement("span");
          existing.className = "m4-nav-overdue";
          navBtn.appendChild(existing);
        }
        existing.textContent = String(overdueCnt);
        existing.title = `${overdueCnt} overdue open 4M target date(s)`;
      } else if (existing) {
        existing.remove();
      }
    }

    const sumEl = document.getElementById("m4-overdue-summary");
    if (sumEl) {
      const parts: string[] = [];
      if (overdueCnt > 0) parts.push(`<span class="m4-due-badge overdue" style="margin-left:0;">${overdueCnt} Overdue</span>`);
      if (dueTodayCnt > 0) parts.push(`<span class="m4-due-badge due-today" style="margin-left:0;">${dueTodayCnt} Due Today</span>`);
      sumEl.innerHTML = parts.join(" ");
    }
  }

  function getActiveDateBounds(): { start: string; end: string } {
    const cal: any[] = DATA?.meta?.calendar || [];
    const firstIso = cal.length ? String(cal[0].date) : "";
    const lastIso = cal.length ? String(cal[cal.length - 1].date) : "";
    const endIso = STATE.dateRangeEnd || STATE.selectedDate || lastIso;
    const startIso = STATE.dateRangeStart || firstIso;
    return { start: startIso, end: endIso };
  }

  function syncDateRangeControls() {
    const cal: any[] = DATA?.meta?.calendar || [];
    const minIso = cal.length ? String(cal[0].date) : "";
    const maxIso = cal.length ? String(cal[cal.length - 1].date) : "";
    const startEl = document.getElementById("inp-range-start") as HTMLInputElement | null;
    const endEl = document.getElementById("inp-range-end") as HTMLInputElement | null;
    if (startEl) {
      if (minIso) startEl.min = minIso;
      if (maxIso) startEl.max = maxIso;
      startEl.value = STATE.dateRangeStart || minIso;
    }
    if (endEl) {
      if (minIso) endEl.min = minIso;
      if (maxIso) endEl.max = maxIso;
      endEl.value = STATE.dateRangeEnd || STATE.selectedDate || maxIso;
    }
    const presetMap: Record<string, string> = {
      MTD: "btn-rng-mtd",
      L7D: "btn-rng-l7d",
      L14D: "btn-rng-l14d",
      ALL: "btn-rng-all",
    };
    Object.entries(presetMap).forEach(([key, id]) => {
      document.getElementById(id)?.classList.toggle("active", STATE.dateRangePreset === key);
    });
    const badge = document.getElementById("date-range-badge");
    if (badge) {
      const s = (STATE.dateRangeStart || minIso || "").slice(5);
      const e = (STATE.dateRangeEnd || STATE.selectedDate || maxIso || "").slice(5);
      const isCustom = STATE.dateRangePreset === "CUSTOM";
      badge.classList.toggle("custom-active", isCustom);
      if (s && e) {
        badge.textContent = isCustom ? `${s} → ${e}` : `${STATE.dateRangePreset} · ${s}→${e}`;
      } else {
        badge.textContent = STATE.dateRangePreset || "MTD";
      }
    }
  }

  function onDateRangeChange() {
    const startEl = document.getElementById("inp-range-start") as HTMLInputElement | null;
    const endEl = document.getElementById("inp-range-end") as HTMLInputElement | null;
    let s = (startEl?.value || "").trim();
    let e = (endEl?.value || "").trim();
    if (s && e && s > e) {
      const tmp = s;
      s = e;
      e = tmp;
    }
    STATE.dateRangeStart = s;
    STATE.dateRangeEnd = e;
    STATE.dateRangePreset = "CUSTOM";
    if (e) {
      STATE.selectedDate = e;
      const selDt = document.getElementById("sel-top-date") as HTMLSelectElement | null;
      if (selDt) selDt.value = e;
    }
    syncDateRangeControls();
    renderAll();
  }

  function setDateRangePreset(preset: string) {
    const cal: any[] = DATA?.meta?.calendar || [];
    if (!cal.length) return;
    const firstIso = String(cal[0].date);
    const lastIso = String(cal[cal.length - 1].date);
    const defRef = pickDefaultLandingDate(cal, DATA?.meta?.default_ref_date || STATE.selectedDate || lastIso);
    const p = String(preset || "MTD").toUpperCase();
    STATE.dateRangePreset = p;
    if (p === "MTD") {
      STATE.dateRangeStart = firstIso;
      STATE.dateRangeEnd = defRef;
      STATE.selectedDate = defRef;
      STATE.deuPeriodMode = "MTD";
    } else if (p === "L7D") {
      const eligible = cal.filter((c: any) => c.date <= (STATE.selectedDate || defRef));
      const win = eligible.slice(-7);
      STATE.dateRangeStart = win.length ? String(win[0].date) : firstIso;
      STATE.dateRangeEnd = win.length ? String(win[win.length - 1].date) : defRef;
      STATE.selectedDate = STATE.dateRangeEnd;
      STATE.deuPeriodMode = "L7D";
    } else if (p === "L14D") {
      const eligible = cal.filter((c: any) => c.date <= (STATE.selectedDate || defRef));
      const win = eligible.slice(-14);
      STATE.dateRangeStart = win.length ? String(win[0].date) : firstIso;
      STATE.dateRangeEnd = win.length ? String(win[win.length - 1].date) : defRef;
      STATE.selectedDate = STATE.dateRangeEnd;
      STATE.deuPeriodMode = "MTD";
    } else {
      STATE.dateRangeStart = firstIso;
      STATE.dateRangeEnd = lastIso;
      STATE.selectedDate = lastIso;
      STATE.deuPeriodMode = "MTD";
    }
    const selDt = document.getElementById("sel-top-date") as HTMLSelectElement | null;
    if (selDt) selDt.value = STATE.selectedDate;
    document.getElementById("btn-deu-win-mtd")?.classList.toggle("active", STATE.deuPeriodMode === "MTD");
    document.getElementById("btn-deu-win-l7d")?.classList.toggle("active", STATE.deuPeriodMode === "L7D");
    syncDateRangeControls();
    renderAll();
  }

  function onTopDateChange(newDate: string) {
    STATE.selectedDate = newDate;
    STATE.dateRangeEnd = newDate;
    if (STATE.dateRangeStart && STATE.dateRangeStart > newDate) {
      STATE.dateRangeStart = newDate;
    }
    if (STATE.dateRangePreset !== "CUSTOM") {
      STATE.dateRangePreset = "MTD";
    }
    syncDateRangeControls();
    renderAll();
  }

  function switchTab(tabId: string, btn: HTMLElement | null) {
    if (CURRENT_USER) {
      const allowed = getAllowedTabsForUser(CURRENT_USER);
      if (!allowed.includes(tabId)) {
        tabId = allowed[0] || "team-leader";
        btn = document.querySelector(`.tab-btn[data-tab="${tabId}"]`) as HTMLElement | null;
      }
    }
    STATE.activeTab = tabId;
    document.querySelectorAll(".view-pane").forEach(p => p.classList.remove("active"));
    document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
    document.getElementById("view-" + tabId)?.classList.add("active");
    const targetBtn = btn || (document.querySelector(`.tab-btn[data-tab="${tabId}"]`) as HTMLElement | null);
    if (targetBtn) targetBtn.classList.add("active");
    const subBar = document.getElementById("rmpm-inline-subtabs");
    if (subBar) subBar.classList.toggle("visible", tabId === "rmpm");
    const titleEl = document.getElementById("active-view-title");
    if (titleEl && targetBtn) {
      titleEl.textContent = (targetBtn.textContent || "").replace(/^\d+\.\s*/, "").trim() || "Executive Production MIS";
    }
    closeMobileSidebar();
    setTimeout(() => {
      if (getViewAccess(CURRENT_USER, "daily-exec") !== "N") {
        drawProductionComboChart();
        draw4MSplitChart();
        renderDailyExecutiveUpdate();
      }
      if (getViewAccess(CURRENT_USER, "manpower") !== "N") {
        renderManpowerTab();
      }
      if (tabId === "daily-report" && getViewAccess(CURRENT_USER, "daily-report") !== "N") renderDailyReportTab();
      if (tabId === "shift-report" && getViewAccess(CURRENT_USER, "shift-report") !== "N") renderShiftReportTab();
      if (tabId === "planner") renderPlannerTab();
      if (tabId === "team-leader") renderTeamLeaderTab();
      if (tabId === "workflow") renderWorkflowTab();
      if (tabId === "users") loadUsersDirectory();
      if (tabId === "data-hub") loadDataHubCatalog(true);
      setTimeout(() => applyViewReadOnlyState(tabId), 20);
    }, 30);
  }

  function toggleSidebar() {
    const shell = document.getElementById("app-shell");
    if (!shell) return;
    if (window.innerWidth <= 960) {
      shell.classList.toggle("sidebar-mobile-open");
    } else {
      shell.classList.toggle("sidebar-collapsed");
    }
    setTimeout(() => {
      if (CURRENT_USER?.role !== "TEAM_LEADER") {
        drawProductionComboChart();
        renderDailyExecutiveUpdate();
        renderManpowerTab();
      }
    }, 200);
  }

  function closeMobileSidebar() {
    document.getElementById("app-shell")?.classList.remove("sidebar-mobile-open");
  }

  function onFilterChange() {
    STATE.mf = (document.getElementById("sel-mf") as HTMLSelectElement | null)?.value || "ALL";
    STATE.line = (document.getElementById("sel-line") as HTMLSelectElement | null)?.value || "ALL";
    STATE.targetSrc = (document.getElementById("sel-target-src") as HTMLSelectElement | null)?.value || "AUTO";
    STATE.planMode = (document.getElementById("sel-plan-mode") as HTMLSelectElement | null)?.value || "BOTH";
    STATE.scale = (document.getElementById("sel-scale") as HTMLSelectElement | null)?.value || "M";
    renderAll();
  }

  function setGraphUnit(u: string) {
    STATE.graphUnit = u;
    document.getElementById("btn-g-val")?.classList.toggle("active", u === "VAL");
    document.getElementById("btn-g-qty")?.classList.toggle("active", u === "QTY");
    drawProductionComboChart();
  }

  function setGraphSeries(mode: string) {
    STATE.graphSeries = mode;
    document.getElementById("btn-ser-both")?.classList.toggle("active", mode === "BOTH");
    document.getElementById("btn-ser-cumm")?.classList.toggle("active", mode === "CUMM");
    document.getElementById("btn-ser-daily")?.classList.toggle("active", mode === "DAILY");
    drawProductionComboChart();
  }

  function setPartStatusFilter(flt: string, btn: HTMLElement | null) {
    STATE.partFilter = flt;
    document.querySelectorAll("#view-parts .panel-tools .btn-xs").forEach((b: any) => {
      if (b.id && b.id.startsWith("flt-")) b.classList.remove("active");
    });
    if (btn) btn.classList.add("active");
    renderAll();
  }

  function toggleRedHighlighter() {
    STATE.redHighlighter = !STATE.redHighlighter;
    document.getElementById("btn-hl")?.classList.toggle("active-hl", STATE.redHighlighter);
  }

  function toggleTheme() {
    document.body.classList.toggle("light-mode");
    const isLight = document.body.classList.contains("light-mode");
    const btn = document.getElementById("btn-theme");
    if (btn) btn.textContent = isLight ? "🌙" : "☀️";
    if (CURRENT_USER?.role !== "TEAM_LEADER") {
      drawProductionComboChart();
      renderDailyExecutiveUpdate();
    }
  }

  function resetFilters() {
    const selMf = document.getElementById("sel-mf") as HTMLSelectElement | null;
    if (selMf) selMf.value = "ALL";
    const selLn = document.getElementById("sel-line") as HTMLSelectElement | null;
    if (selLn) selLn.value = "ALL";
    const selPm = document.getElementById("sel-plan-mode") as HTMLSelectElement | null;
    if (selPm) selPm.value = "BOTH";
    const selSc = document.getElementById("sel-scale") as HTMLSelectElement | null;
    if (selSc) selSc.value = "M";
    const inpQ = document.getElementById("inp-qty-search") as HTMLInputElement | null;
    if (inpQ) inpQ.value = "";
    const inpP = document.getElementById("inp-part-search") as HTMLInputElement | null;
    if (inpP) inpP.value = "";
    STATE.mf = "ALL";
    STATE.line = "ALL";
    STATE.planMode = "BOTH";
    STATE.scale = "M";
    STATE.partFilter = "DAY_ACT";
    STATE.partTopN = "ALL";
    STATE.sort.parts = { col: "delta_day_v", dir: "desc" };
    const selTopN = document.getElementById("sel-part-topn") as HTMLSelectElement | null;
    if (selTopN) selTopN.value = "ALL";
    const selDSort = document.getElementById("sel-part-delta-sort") as HTMLSelectElement | null;
    if (selDSort) selDSort.value = "delta_day_v:desc";
    STATE.deuPeriodMode = "MTD";
    document.getElementById("btn-deu-win-mtd")?.classList.add("active");
    document.getElementById("btn-deu-win-l7d")?.classList.remove("active");
    document.querySelectorAll("#view-parts .panel-tools .btn-xs").forEach((b: any) => {
      if (b.id && b.id.startsWith("flt-")) b.classList.toggle("active", b.id === "flt-day-act");
    });
    STATE.graphSeries = "BOTH";
    STATE.rmpmWeek = "ALL";
    setGraphSeries("BOTH");
    const cal: any[] = DATA?.meta?.calendar || [];
    if (cal.length || DATA?.meta?.default_ref_date) {
      STATE.selectedDate = pickDefaultLandingDate(cal, DATA?.meta?.default_ref_date);
      STATE.dateRangeStart = cal.length ? String(cal[0].date) : "";
      STATE.dateRangeEnd = STATE.selectedDate;
      STATE.dateRangePreset = "MTD";
      const selDt = document.getElementById("sel-top-date") as HTMLSelectElement | null;
      if (selDt) selDt.value = STATE.selectedDate;
      syncDateRangeControls();
    }
    renderAll();
  }

  function renderAll() {
    if (!DATA) return;
    if (CURRENT_USER?.role === "TEAM_LEADER") {
      const hdrSub = document.getElementById("hdr-sub-meta");
      if (hdrSub) {
        hdrSub.textContent = `Team Leader Shift Entry Portal • ${CURRENT_USER.assigned_mf} — Shift ${CURRENT_USER.assigned_shift} • Period: ${DATA?.meta?.period_label || formatYMDisplay(STATE.periodYm)}`;
      }
      renderTeamLeaderTab();
      updateOverdue4MNavBadge();
      return;
    }

    const snap = computeMetricsForSelectedDate();
    const hdrSub = document.getElementById("hdr-sub-meta");
    if (hdrSub) {
      const tz = DATA?.meta?.tz_info;
      const tzTag = tz?.used_time_shift
        ? ` | SAP DE→IST (${tz.shift_day_start || "07:30"} Shift Day, ${tz.shifted_rows || 0} shifted)`
        : "";
      hdrSub.textContent =
        `Selected Date: ${snap.displayDate} | Working Days Elapsed: ${snap.elapsedWorkDays}/${snap.totWorkDays} (${snap.prorataPct}% Prorata) | Remaining: ${snap.remainingWorkDays}d${tzTag}`;
    }

    const filteredParts = snap.parts.filter((r: any) => matchesMFAndLine(r.mf, r.line));

    renderKPIs(snap, filteredParts);
    drawProductionComboChart(snap, filteredParts);
    renderExecIIHalves(snap, filteredParts);
    renderPartsTable(snap, filteredParts);
    render4MTab(snap);
    renderRMPMSchedule();
    renderRMPMOtherSubtab();
    renderCRMTab();
    renderDailyExecutiveUpdate();
    renderManpowerTab();
    renderMissingPriceTab();
    if (getViewAccess(CURRENT_USER, "daily-report") !== "N") renderDailyReportTab();
    if (getViewAccess(CURRENT_USER, "shift-report") !== "N") renderShiftReportTab();
    renderPlannerTab();
    renderTeamLeaderTab();
    renderWorkflowTab();
    updateOverdue4MNavBadge();
    syncDateRangeControls();
  }

  function toggleCalloutDrawer() {
    const dr = document.getElementById("callout-drawer");
    if (!dr) return;
    dr.classList.toggle("open");
    renderCalloutList();
  }

  async function addDashboardCallout() {
    if (!canDoAction("A8")) return;
    const sec = (document.getElementById("co-section") as HTMLSelectElement | null)?.value || "General";
    const txtEl = document.getElementById("co-text") as HTMLTextAreaElement | null;
    const txt = (txtEl?.value || "").trim();
    if (!txt) return;
    const newItem = {
      id: "CO_" + Date.now(),
      section: sec,
      mf: STATE.mf,
      line: STATE.line,
      date: STATE.selectedDate || "",
      text: txt,
    };
    CALLOUT_NOTES.unshift(newItem);
    if (txtEl) txtEl.value = "";
    try { localStorage.setItem("EXEC2_CALLOUT_NOTES", JSON.stringify(CALLOUT_NOTES)); } catch { /* ignore */ }
    renderCalloutList();
    try {
      await apiFetch("/api/save_callout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...newItem, period: STATE.periodYm }),
      });
    } catch { /* ignore */ }
  }

  async function removeDashboardCallout(id: string) {
    CALLOUT_NOTES = CALLOUT_NOTES.filter(x => x.id !== id);
    try { localStorage.setItem("EXEC2_CALLOUT_NOTES", JSON.stringify(CALLOUT_NOTES)); } catch { /* ignore */ }
    renderCalloutList();
    try {
      await apiFetch("/api/delete_callout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, period: STATE.periodYm }),
      });
    } catch { /* ignore */ }
  }

  const CALLOUT_LABELS: Record<string, string> = {
    "chart-deu-plant": "1A. Plant Cumulative Graph",
    "chart-deu-plant-daily": "1B. Plant Daily Graph",
    "chart-deu-week": "2. Week-Wise Rollover Gantt",
    "chart-deu-mf-M1": "3A. MF1 (M1) Graph",
    "chart-deu-mf-M2": "3B. MF2 (M2) Graph",
    "chart-deu-mf-M3": "3C. MF3 (M3) Graph",
    "chart-deu-mf-MC": "3D. Machining (M/C) Graph",
  };

  function renderCalloutList() {
    const cntEl = document.getElementById("callout-badge-cnt");
    const listEl = document.getElementById("callout-items-list");
    if (cntEl) cntEl.textContent = String(CALLOUT_NOTES.length);

    Object.keys(CALLOUT_LABELS).forEach(cid => {
      const hookEl = document.getElementById("hook-co-" + cid);
      if (!hookEl) return;
      const notesForCard = CALLOUT_NOTES.filter(n => n.section === cid);
      if (!notesForCard.length) {
        hookEl.innerHTML = "";
        return;
      }
      hookEl.innerHTML = notesForCard.map(n => `
        <div style="margin:3px 8px 4px 8px;padding:4px 8px;background:rgba(37,99,235,0.10);border-left:3px solid var(--orange);border-radius:4px;font-size:10px;display:flex;justify-content:space-between;align-items:center;gap:6px;">
          <span><strong>📌 Callout:</strong> ${escHtml(n.text)}</span>
          <button class="btn-xs" style="padding:0 4px;font-size:9px;" onclick="removeDashboardCallout('${escHtml(n.id)}')">✕</button>
        </div>
      `).join("");
    });

    if (!listEl) return;
    if (!CALLOUT_NOTES.length) {
      listEl.innerHTML = `<div style="color:var(--text-muted);font-size:10px;text-align:center;padding:8px;">No callout notes added yet.</div>`;
      return;
    }
    listEl.innerHTML = CALLOUT_NOTES.map(n => `
      <div class="callout-pin-chip">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:2px;">
          <span style="font-weight:800;color:var(--blue);">${escHtml(CALLOUT_LABELS[n.section] || n.section)} ${n.mf !== "ALL" ? "• " + escHtml(n.mf) : ""} ${n.line !== "ALL" ? "• " + escHtml(n.line) : ""}</span>
          <button class="btn-xs" style="padding:1px 5px;font-size:9px;" onclick="removeDashboardCallout('${escHtml(n.id)}')">✕</button>
        </div>
        <div style="white-space:pre-wrap;word-break:break-word;">${escHtml(n.text)}</div>
      </div>
    `).join("");
  }

  function downloadActiveSnapshot() {
    if (!canExportExec()) return;
    if (STATE.activeTab === "daily-exec") {
      downloadDailyExecSnapshotImage();
    } else {
      downloadMDSnapshotImage();
    }
  }

  function setDEUUnit(u: string) {
    STATE.deuUnit = u;
    document.getElementById("btn-deu-val")?.classList.toggle("active", u === "VAL");
    document.getElementById("btn-deu-qty")?.classList.toggle("active", u === "QTY");
    renderDailyExecutiveUpdate();
  }

  function setCRMSyncMode(mode: string) {
    STATE.crmSyncMode = mode;
    document.getElementById("btn-crm-sync-orig")?.classList.toggle("active", mode === "ORIGINAL");
    document.getElementById("btn-crm-sync-prod")?.classList.toggle("active", mode === "PROD_SYNC");
    renderDailyExecutiveUpdate();
  }

  function setDEUViewMode(mode: string) {
    STATE.deuViewMode = mode;
    document.getElementById("btn-deu-both")?.classList.toggle("active", mode === "BOTH");
    document.getElementById("btn-deu-graph")?.classList.toggle("active", mode === "GRAPH");
    document.getElementById("btn-deu-table")?.classList.toggle("active", mode === "TABLE");

    const showG = mode === "BOTH" || mode === "GRAPH";
    const showT = mode === "BOTH" || mode === "TABLE";
    document.querySelectorAll("#view-daily-exec .deu-g-sec").forEach((el: any) => {
      el.style.display = showG ? "block" : "none";
      if (el.classList.contains("deu-mf-chart-area")) {
        el.style.height = mode === "GRAPH" ? "265px" : "195px";
      } else {
        el.style.height = mode === "GRAPH" ? "310px" : "225px";
      }
    });
    document.querySelectorAll("#view-daily-exec .deu-t-sec").forEach((el: any) => {
      el.style.display = showT ? "block" : "none";
      el.style.maxHeight = mode === "TABLE" ? "340px" : "195px";
    });
    if (showG) {
      setTimeout(() => renderDailyExecutiveUpdate(), 30);
    }
  }

  function drawPlantCummDeltaSVG(boxId: string, rows: any[], fmtFn: (v: number) => string) {
    const box = document.getElementById(boxId);
    if (!box || box.clientWidth < 60) return;
    if (!rows.length) {
      box.innerHTML = `<div style="padding:18px;color:var(--text-muted)">No cumulative data for selected MF / Line filter.</div>`;
      return;
    }

    let rPlan = 0, rAct = 0;
    const series = rows.map(r => {
      rPlan += r.plan;
      rAct += r.act;
      return { short: r.short, date: r.date, cPlan: rPlan, cAct: rAct, delta: rAct - rPlan };
    });

    const w = box.clientWidth - 8;
    const h = box.clientHeight - 8;
    const fLegend = 10;
    const fAxis = 9.5;
    const fCat = 9.5;

    const padL = 62, padR = 16, padT = 26, padB = 26;
    const plotW = Math.max(80, w - padL - padR);
    const plotH = Math.max(45, h - padT - padB);

    const maxVal = Math.max(0.01, ...series.map(x => Math.max(x.cPlan, x.cAct))) * 1.12;
    const minVal = Math.min(0, ...series.map(x => x.delta)) * 1.12;
    const nice = computeNiceAxis(maxVal - minVal, 4, true);
    const yBot = minVal < 0 ? Math.floor(minVal / nice.step) * nice.step : 0;
    const yTop = Math.ceil(maxVal / nice.step) * nice.step;
    const nTicks = Math.max(1, Math.round((yTop - yBot) / nice.step));
    const span = Math.max(nice.step, yTop - yBot);
    const toY = (v: number) => padT + plotH - ((v - yBot) / span) * plotH;
    const stepX = plotW / series.length;

    let svg = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" shape-rendering="geometricPrecision" text-rendering="geometricPrecision">`;
    svg += `
      <line x1="${padL}" y1="9" x2="${padL + 16}" y2="9" stroke="#17365d" stroke-width="2.5"/>
      <text x="${padL + 20}" y="13" fill="var(--text-main)" font-size="${fLegend}" font-weight="700">Cumm. Plan</text>
      <line x1="${padL + 96}" y1="9" x2="${padL + 112}" y2="9" stroke="#0284c7" stroke-width="2.5"/>
      <text x="${padL + 116}" y="13" fill="var(--text-main)" font-size="${fLegend}" font-weight="700">Cumm. Actual</text>
      <line x1="${padL + 204}" y1="9" x2="${padL + 220}" y2="9" stroke="#ea580c" stroke-width="2.2" stroke-dasharray="4,2"/>
      <text x="${padL + 224}" y="13" fill="var(--text-main)" font-size="${fLegend}" font-weight="800">Delta (Act - Plan)</text>
    `;

    for (let i = 0; i <= nTicks; i++) {
      const tv = yBot + nice.step * i;
      const yy = toY(tv);
      svg += `<line x1="${padL}" y1="${yy}" x2="${w - padR}" y2="${yy}" stroke="var(--border)" stroke-dasharray="2,2"/>`;
      svg += `<text x="${padL - 6}" y="${yy + 3}" text-anchor="end" fill="var(--text-main)" font-size="${fAxis}" font-weight="700">${fmtAxisTick(tv, nice.step)}</text>`;
    }

    const ptsP = series.map((s, i) => `${padL + i * stepX + stepX / 2},${toY(s.cPlan)}`).join(" ");
    const ptsA = series.map((s, i) => `${padL + i * stepX + stepX / 2},${toY(s.cAct)}`).join(" ");
    const ptsD = series.map((s, i) => `${padL + i * stepX + stepX / 2},${toY(s.delta)}`).join(" ");

    svg += `<polyline fill="none" stroke="#17365d" stroke-width="2.5" points="${ptsP}"/>`;
    svg += `<polyline fill="none" stroke="#0284c7" stroke-width="2.5" points="${ptsA}"/>`;
    svg += `<polyline fill="none" stroke="#ea580c" stroke-width="2" stroke-dasharray="4,2" points="${ptsD}"/>`;

    const lblStep = Math.max(1, Math.ceil(series.length / 8));
    series.forEach((s, i) => {
      const cx = padL + i * stepX + stepX / 2;
      const yp = toY(s.cPlan);
      const ya = toY(s.cAct);
      const yd = toY(s.delta);
      const clickAttr = `style="cursor:pointer" onclick="openDateMaterialPopout('${s.date}')"`;
      svg += `<circle cx="${cx}" cy="${yp}" r="3.2" fill="#17365d" ${clickAttr}><title>${s.short} Cumm Plan: ${fmtFn(s.cPlan)}</title></circle>`;
      svg += `<circle cx="${cx}" cy="${ya}" r="3.2" fill="#0284c7" ${clickAttr}><title>${s.short} Cumm Actual: ${fmtFn(s.cAct)}</title></circle>`;
      svg += `<circle cx="${cx}" cy="${yd}" r="3" fill="#ea580c" ${clickAttr}><title>${s.short} Delta: ${s.delta >= 0 ? "+" : ""}${fmtFn(s.delta)}</title></circle>`;

      if (i % lblStep === 0 || i === series.length - 1) {
        const actAbove = ya <= yp;
        const yLblPlan = actAbove ? (yp + 12) : (yp - 6);
        let yLblAct = actAbove ? (ya - 6) : (ya + 12);
        if (Math.abs(yLblPlan - yLblAct) < 11) {
          yLblAct = yLblPlan - 11;
        }
        if (s.cPlan > 0.005) {
          svg += `<text x="${cx}" y="${Math.max(padT + 9, Math.min(padT + plotH - 3, yLblPlan))}" text-anchor="middle" fill="#17365d" font-size="9" font-weight="800">${fmtFn(s.cPlan)}</text>`;
        }
        if (s.cAct > 0.005) {
          svg += `<text x="${cx}" y="${Math.max(padT + 9, Math.min(padT + plotH - 3, yLblAct))}" text-anchor="middle" fill="#0369a1" font-size="9" font-weight="800">${fmtFn(s.cAct)}</text>`;
        }
        const deltaStr = (s.delta >= 0 ? "+" : "") + fmtFn(s.delta);
        let yLblDel = yd - 6;
        if (Math.abs(yLblDel - yLblPlan) < 11 || Math.abs(yLblDel - yLblAct) < 11) {
          yLblDel = yd + 12;
        }
        svg += `<text x="${cx}" y="${Math.max(padT + 9, Math.min(padT + plotH - 3, yLblDel))}" text-anchor="middle" fill="#c2410c" font-size="9" font-weight="900">${deltaStr}</text>`;
      }
      if (i % lblStep === 0 || i === series.length - 1) {
        svg += `<text x="${cx}" y="${padT + plotH + fCat + 3}" text-anchor="middle" ${clickAttr} fill="var(--text-main)" font-size="${fCat}" font-weight="700">${s.short}</text>`;
      }
    });

    svg += `</svg>`;
    box.innerHTML = svg;
  }

  function drawGroupedBarSVG(boxId: string, categories: string[], planArr: number[], actArr: number[], fmtFn: (v: number) => string, compact = false, rawDates: string[] = []) {
    const box = document.getElementById(boxId);
    if (!box || box.clientWidth < 60) return;
    if (!categories.length) {
      box.innerHTML = `<div style="padding:18px;color:var(--text-muted)">No date-wise data for selected MF / Line filter.</div>`;
      return;
    }

    const w = box.clientWidth - 8;
    const h = box.clientHeight - 8;

    const densityScale = Math.max(0.88, Math.min(1.18, Math.sqrt((w * h) / (compact ? 115000 : 155000)) * (9 / Math.max(6, categories.length))));
    const fLegend = Math.round(Math.max(9.5, Math.min(11.5, 10 * densityScale)));
    const fAxis = Math.round(Math.max(9, Math.min(11, 9.5 * densityScale)));
    const fCat = Math.round(Math.max(9, Math.min(11, 9.5 * densityScale)));
    const fValLbl = Math.round(Math.max(8, Math.min(10, 8.5 * densityScale)));

    const padL = compact ? 56 : 64;
    const padR = 14, padT = fLegend + 18, padB = fCat + 30;
    const plotW = Math.max(80, w - padL - padR);
    const plotH = Math.max(45, h - padT - padB);

    const dataMax = Math.max(0, ...planArr, ...actArr);
    const rawMax = dataMax > 0 ? dataMax * 1.12 : 4;
    const nice = computeNiceAxis(rawMax, 4, true);
    const maxV = nice.axisMax;
    const nTicks = nice.intervals;

    const grpW = plotW / categories.length;
    const barW = Math.min(22, Math.max(5, (grpW * 0.74) / 2));

    let svg = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" shape-rendering="geometricPrecision" text-rendering="geometricPrecision">`;
    svg += `
      <rect x="${padL}" y="4" width="${fLegend}" height="${fLegend}" fill="#17365d" rx="2"/>
      <text x="${padL + fLegend + 5}" y="${4 + fLegend - 1}" fill="var(--text-main)" font-size="${fLegend}" font-weight="700">Plan (P)</text>
      <rect x="${padL + fLegend + 76}" y="4" width="${fLegend}" height="${fLegend}" fill="#38bdf8" rx="2"/>
      <text x="${padL + fLegend + 82 + fLegend}" y="${4 + fLegend - 1}" fill="var(--text-main)" font-size="${fLegend}" font-weight="700">Actual (A)</text>
    `;

    for (let i = 0; i <= nTicks; i++) {
      const y = padT + plotH - (plotH * i / nTicks);
      const tickV = nice.step * i;
      svg += `<line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="var(--border)" stroke-dasharray="2,2"/>`;
      svg += `<text x="${padL - 6}" y="${y + fAxis * 0.35}" text-anchor="end" fill="var(--text-main)" font-size="${fAxis}" font-weight="700">${fmtAxisTick(tickV, nice.step)}</text>`;
    }

    categories.forEach((cat, i) => {
      const cx = padL + i * grpW + grpW / 2;
      const pV = Math.max(0, planArr[i] || 0);
      const aV = Math.max(0, actArr[i] || 0);
      const hP = (pV / maxV) * plotH;
      const hA = (aV / maxV) * plotH;
      const dIso = rawDates[i] || "";
      const clickAttr = dIso ? `style="cursor:pointer" onclick="openDateMaterialPopout('${dIso}')"` : "";

      svg += `<rect x="${cx - barW - 0.8}" y="${padT + plotH - hP}" width="${barW}" height="${hP}" fill="#17365d" rx="1.5" ${clickAttr}><title>${cat} Plan: ${fmtFn(pV)} (Click to drill down to Materials)</title></rect>`;
      svg += `<rect x="${cx + 0.8}" y="${padT + plotH - hA}" width="${barW}" height="${hA}" fill="#38bdf8" rx="1.5" ${clickAttr}><title>${cat} Actual: ${fmtFn(aV)} (Click to drill down to Materials)</title></rect>`;

      if (grpW >= 14) {
        const effValLbl = categories.length > 10 ? Math.max(7.5, fValLbl - 1) : fValLbl;
        if (pV > 0.005) {
          svg += `<text x="${cx - barW / 2 - 1}" y="${Math.max(padT + effValLbl, padT + plotH - hP - 3)}" text-anchor="middle" fill="var(--text-main)" font-size="${effValLbl}" font-weight="700">${fmtFn(pV)}</text>`;
        }
        if (aV > 0.005) {
          svg += `<text x="${cx + barW / 2 + 1}" y="${Math.max(padT + effValLbl, padT + plotH - hA - 3)}" text-anchor="middle" fill="#0369a1" font-size="${effValLbl}" font-weight="800">${fmtFn(aV)}</text>`;
        }
      }
      const rot = categories.length > 7 ? `transform="rotate(-32 ${cx} ${padT + plotH + fCat + 2})" text-anchor="end"` : `text-anchor="middle"`;
      svg += `<text x="${cx}" y="${padT + plotH + fCat + 3}" ${rot} ${clickAttr} fill="var(--text-main)" font-size="${fCat}" font-weight="700">${cat}</text>`;
    });

    svg += `</svg>`;
    box.innerHTML = svg;
  }

  function drawWeeklyRolloverGanttSVG(boxId: string, rows: any[], isVal: boolean, divUnit: number, fmtFn: (v: number) => string) {
    const box = document.getElementById(boxId);
    if (!box || box.clientWidth < 80) return;
    if (!rows.length) {
      box.innerHTML = `<div style="padding:20px;color:var(--text-muted)">No weekly rollover data for selected MF / Line filter.</div>`;
      return;
    }

    const w = box.clientWidth - 8;
    const h = box.clientHeight - 8;

    const gScale = Math.max(0.92, Math.min(1.18, Math.sqrt((w * h) / 145000) * (4.2 / Math.max(4, rows.length))));
    const fLeg = Math.round(Math.max(9.5, Math.min(11.5, 10 * gScale)));
    const fWk = Math.round(Math.max(10.5, Math.min(12.5, 11 * gScale)));
    const fRng = Math.round(Math.max(8.5, Math.min(10.5, 9 * gScale)));
    const fBar = Math.round(Math.max(9, Math.min(11, 9.5 * gScale)));
    const fAx = Math.round(Math.max(9, Math.min(11, 9.5 * gScale)));

    const padL = Math.max(88, Math.round(92 * gScale));
    const padR = 78;
    const padT = fLeg + 18;
    const padB = fAx + 14;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(80, h - padT - padB);

    const vals = rows.map(r => {
      const base = (isVal ? r.base_v : r.base_q) / divUnit;
      const roll = (isVal ? r.rollover_v : r.rollover_q) / divUnit;
      const plan = (isVal ? r.plan_v : r.plan_q) / divUnit;
      const act = (isVal ? r.act_v : r.act_q) / divUnit;
      const pva = plan > 0 ? (act / plan * 100) : (act > 0 ? 100 : 0);
      return { label: r.label, range: r.range || "", base, roll, plan, act, pva };
    });

    const wkDataMax = Math.max(0, ...vals.map(v => Math.max(v.plan, v.act)));
    const rawMax = wkDataMax > 0 ? wkDataMax * 1.12 : 4;
    const nice = computeNiceAxis(rawMax, 4, true);
    const maxX = nice.axisMax;
    const nTicks = nice.intervals;

    const laneH = plotH / vals.length;
    const barH = Math.min(20, Math.max(10, laneH * 0.34));

    let svg = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" shape-rendering="geometricPrecision" text-rendering="geometricPrecision">`;
    svg += `
      <rect x="${padL}" y="4" width="${fLeg}" height="${fLeg}" fill="#17365d" rx="2"/>
      <text x="${padL + fLeg + 5}" y="${4 + fLeg - 1}" fill="var(--text-main)" font-size="${fLeg}" font-weight="700">Base Plan</text>
      <rect x="${padL + fLeg + 82}" y="4" width="${fLeg}" height="${fLeg}" fill="#f59e0b" stroke="#b45309" stroke-width="0.9" rx="2"/>
      <text x="${padL + fLeg + 88 + fLeg}" y="${4 + fLeg - 1}" fill="#b45309" font-size="${fLeg}" font-weight="800">Rollover</text>
      <rect x="${padL + fLeg + 188}" y="4" width="${fLeg}" height="${fLeg}" fill="#0ea5e9" rx="2"/>
      <text x="${padL + fLeg + 194 + fLeg}" y="${4 + fLeg - 1}" fill="#0369a1" font-size="${fLeg}" font-weight="800">Actual</text>
    `;

    for (let i = 0; i <= nTicks; i++) {
      const x = padL + (plotW * i / nTicks);
      const tickV = nice.step * i;
      svg += `<line x1="${x}" y1="${padT}" x2="${x}" y2="${padT + plotH}" stroke="var(--border)" stroke-dasharray="2,2"/>`;
      svg += `<text x="${x}" y="${padT + plotH + fAx + 3}" text-anchor="middle" fill="var(--text-main)" font-size="${fAx}" font-weight="700">${fmtAxisTick(tickV, nice.step)}</text>`;
    }

    vals.forEach((v, idx) => {
      const yTop = padT + idx * laneH;
      const cyPlan = yTop + laneH * 0.30;
      const cyAct = yTop + laneH * 0.68;

      if (idx % 2 === 1) {
        svg += `<rect x="${padL}" y="${yTop}" width="${plotW}" height="${laneH}" fill="rgba(148,163,184,0.08)"/>`;
      }
      svg += `<line x1="4" y1="${yTop + laneH}" x2="${w - 4}" y2="${yTop + laneH}" stroke="var(--border)" stroke-opacity="0.6"/>`;

      svg += `<text x="${padL - 10}" y="${yTop + laneH * 0.43}" text-anchor="end" fill="var(--text-main)" font-size="${fWk}" font-weight="900">${escHtml(v.label)}</text>`;
      svg += `<text x="${padL - 10}" y="${yTop + laneH * 0.72}" text-anchor="end" fill="var(--text-muted)" font-size="${fRng}" font-weight="700">${escHtml(v.range)}</text>`;

      const wBase = Math.min(plotW * 0.72, (v.base / maxX) * plotW);
      const wRoll = Math.min(plotW * 0.72 - wBase, (v.roll / maxX) * plotW);

      if (wBase > 0) {
        svg += `<rect x="${padL}" y="${cyPlan - barH / 2}" width="${wBase}" height="${barH}" fill="#17365d" rx="2">
          <title>${v.label} Base Plan: ${fmtFn(v.base)}</title>
        </rect>`;
        if (wBase >= 42) {
          svg += `<text x="${padL + wBase / 2}" y="${cyPlan + fBar * 0.35}" text-anchor="middle" fill="#ffffff" font-size="${fBar}" font-weight="800">${fmtFn(v.base)}</text>`;
        }
      }
      if (wRoll > 0) {
        const rBarW = Math.max(8, wRoll);
        svg += `<rect x="${padL + wBase}" y="${cyPlan - barH / 2}" width="${rBarW}" height="${barH}" fill="#f59e0b" stroke="#b45309" stroke-width="1" rx="2">
          <title>${v.label} Rollover Qty: +${fmtFn(v.roll)}</title>
        </rect>`;
        if (rBarW >= 42) {
          svg += `<text x="${padL + wBase + rBarW / 2}" y="${cyPlan + fBar * 0.35}" text-anchor="middle" fill="#0f172a" font-size="${fBar}" font-weight="900">+${fmtFn(v.roll)}</text>`;
        }
      }
      svg += `<text x="${padL + wBase + (wRoll > 0 ? Math.max(8, wRoll) : 0) + 6}" y="${cyPlan + fBar * 0.35}" fill="var(--text-main)" font-size="${fBar}" font-weight="800">P: ${fmtFn(v.plan)}${v.roll > 0 ? ' (+' + fmtFn(v.roll) + ')' : ''}</text>`;

      const wAct = Math.min(plotW * 0.72, (v.act / maxX) * plotW);
      const actColor = v.pva >= 95 ? "#10b981" : (v.pva >= 80 ? "#0ea5e9" : "#38bdf8");
      if (wAct > 0) {
        svg += `<rect x="${padL}" y="${cyAct - barH / 2}" width="${wAct}" height="${barH}" fill="${actColor}" rx="2">
          <title>${v.label} Actual: ${fmtFn(v.act)} (${v.pva.toFixed(1)}% PVA)</title>
        </rect>`;
      }
      svg += `<text x="${padL + wAct + 6}" y="${cyAct + fBar * 0.35}" fill="#0369a1" font-size="${fBar}" font-weight="800">A: ${fmtFn(v.act)}</text>`;

      if (v.pva > 0) {
        const pillW = Math.max(62, Math.round(66 * gScale));
        const pillH = Math.max(20, Math.round(22 * gScale));
        const pillBg = v.pva >= 95 ? "rgba(16,185,129,0.2)" : (v.pva >= 80 ? "rgba(245,158,11,0.2)" : "rgba(239,68,68,0.18)");
        const pillFg = v.pva >= 95 ? "#059669" : (v.pva >= 80 ? "#d97706" : "#dc2626");
        svg += `<rect x="${w - padR + 8}" y="${yTop + laneH * 0.5 - pillH / 2}" width="${pillW}" height="${pillH}" fill="${pillBg}" rx="10"/>`;
        svg += `<text x="${w - padR + 8 + pillW / 2}" y="${yTop + laneH * 0.5 + fBar * 0.35}" text-anchor="middle" fill="${pillFg}" font-size="${fBar}" font-weight="900">${v.pva.toFixed(1)}%</text>`;
      }
    });

    svg += `</svg>`;
    box.innerHTML = svg;
  }

  function setDEUPeriodMode(mode: string) {
    STATE.deuPeriodMode = mode === "L7D" ? "L7D" : "MTD";
    document.getElementById("btn-deu-win-mtd")?.classList.toggle("active", STATE.deuPeriodMode === "MTD");
    document.getElementById("btn-deu-win-l7d")?.classList.toggle("active", STATE.deuPeriodMode === "L7D");
    renderDailyExecutiveUpdate();
  }

  function openL7DPopout() {
    const deu = DATA?.daily_exec;
    if (!deu) return;
    STATE.popoutUnit = STATE.deuUnit;
    STATE.popoutCtx = { type: "L7D" };
    syncPopoutUnitButtons();
    syncPopoutScopeDropdowns();
    togglePopoutModeButtons(false);

    const selDate = STATE.selectedDate || deu.cutoff_date || "";
    const allDatesSorted: string[] = Array.from(new Set<string>(
      (deu.part_daily || [])
        .filter((r: any) => (!selDate || r.date <= selDate) && matchesMFAndLine(r.mf, r.line))
        .map((r: any) => String(r.date))
    )).sort();
    const l7Dates: string[] = allDatesSorted.slice(-7);
    const l7Set = new Set<string>(l7Dates);
    const dispRange = l7Dates.length
      ? `${CAL_MAP[l7Dates[0]]?.short_date || l7Dates[0]} – ${CAL_MAP[l7Dates[l7Dates.length - 1]]?.short_date || l7Dates[l7Dates.length - 1]}`
      : "Last 7 Days";

    const isVal = STATE.deuUnit === "VAL";
    const fmtM = (v: number) => isVal ? fmtVal(v) : fmtQty(v);
    const mfOrder = ["M1", "M2", "M3", "M/C"];
    const mfLabels: Record<string, string> = { M1: "MF1 (M1)", M2: "MF2 (M2)", M3: "MF3 (M3)", "M/C": "Machining (M/C)" };

    const agg: Record<string, { mf: string; pq: number; aq: number; pv: number; av: number }> = {};
    mfOrder.forEach(m => { agg[m] = { mf: m, pq: 0, aq: 0, pv: 0, av: 0 }; });

    (deu.part_daily || []).forEach((r: any) => {
      if (!l7Set.has(r.date) || !matchesMFAndLine(r.mf, r.line)) return;
      if (!agg[r.mf]) agg[r.mf] = { mf: r.mf, pq: 0, aq: 0, pv: 0, av: 0 };
      agg[r.mf].pq += Number(r.plan_q || 0);
      agg[r.mf].aq += Number(r.act_q || 0);
      agg[r.mf].pv += Number(r.plan_v || 0);
      agg[r.mf].av += Number(r.act_v || 0);
    });

    let tP = 0, tA = 0;
    const rowsHtml = mfOrder.map(m => {
      const g = agg[m];
      const useV = isVal && m !== "M/C";
      const pVal = useV ? g.pv : g.pq;
      const aVal = useV ? g.av : g.aq;
      const diff = aVal - pVal;
      const pva = pVal > 0 ? (aVal / pVal * 100) : (aVal > 0 ? 100 : 0);
      if (!isVal || m !== "M/C") { tP += pVal; tA += aVal; }
      const fmtCell = (v: number) => useV ? fmtVal(v) : fmtQty(v);
      return `
        <tr>
          <td style="font-weight:800">${escHtml(mfLabels[m] || m)}</td>
          <td class="num" style="color:var(--blue);font-weight:700">${fmtCell(pVal)}${isVal && m === "M/C" ? " Nos" : ""}</td>
          <td class="num" style="color:var(--green);font-weight:800">${fmtCell(aVal)}${isVal && m === "M/C" ? " Nos" : ""}</td>
          <td class="num" style="color:${diff >= 0 ? 'var(--green)' : 'var(--red)'};font-weight:800">${diff >= 0 ? '+' : ''}${fmtCell(diff)}</td>
          <td class="num"><span class="pill ${pva >= 95 ? 'green' : (pva >= 80 ? 'amber' : 'red')}">${pva.toFixed(1)}%</span></td>
        </tr>
      `;
    }).join("");

    const totDiff = tA - tP;
    const totPva = tP > 0 ? (tA / tP * 100) : 0;

    const titleEl = document.getElementById("popout-win-title");
    if (titleEl) {
      titleEl.textContent = `Last 7 Days (L7D) Cumulation (${dispRange}) — ${isVal ? "Value (" + scaleUnitLabel() + ")" : "Quantity (Nos)"}`;
    }
    const searchEl = document.getElementById("inp-popout-search") as HTMLInputElement | null;
    if (searchEl) searchEl.value = "";
    const bodyEl = document.getElementById("popout-win-body");
    if (bodyEl) {
      bodyEl.innerHTML = `
        <table class="data-grid" id="tbl-popout-active">
          <thead>
            <tr>
              <th>Mini Factory</th>
              <th class="num">L7D Plan (${escHtml(dispRange)})</th>
              <th class="num">L7D Actual (${escHtml(dispRange)})</th>
              <th class="num">L7D Delta</th>
              <th class="num">L7D PVA %</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
          <tfoot>
            <tr>
              <td>TOTAL (${l7Dates.length} Days: ${escHtml(dispRange)})</td>
              <td class="num">${fmtM(tP)}</td>
              <td class="num">${fmtM(tA)}</td>
              <td class="num" style="color:${totDiff >= 0 ? 'var(--green)' : 'var(--red)'}">${totDiff >= 0 ? '+' : ''}${fmtM(totDiff)}</td>
              <td class="num">${totPva.toFixed(1)}%</td>
            </tr>
          </tfoot>
        </table>
      `;
    }
    const csvBtn = document.getElementById("btn-popout-csv");
    if (csvBtn) {
      csvBtn.onclick = () => exportTableCSV("tbl-popout-active", `Last_7_Days_L7D_${selDate || "Report"}.csv`);
    }
    document.getElementById("modal-popout")?.classList.add("open");
  }

  function renderDailyExecutiveUpdate() {
    const deu = DATA?.daily_exec;
    if (!deu) return;

    renderCalloutList();

    const isVal = STATE.deuUnit === "VAL";
    const fmtMetric = (v: number) => isVal ? fmtVal(v) : fmtQty(v);
    const divUnit = !isVal ? 1 : (STATE.scale === "M" ? 1e6 : (STATE.scale === "CR" ? 1e7 : (STATE.scale === "L" ? 1e5 : 1)));
    const fmtChartLbl = (v: number) => isVal ? Number(v).toFixed(1) : fmtQty(v);
    const selDate = STATE.selectedDate || deu.cutoff_date || "";

    const activeBounds = getActiveDateBounds();
    const useCustomRange = STATE.dateRangePreset === "CUSTOM" || STATE.dateRangePreset === "L14D";
    let filteredPartDaily = (deu.part_daily || []).filter((r: any) =>
      (!useCustomRange || !activeBounds.start || r.date >= activeBounds.start) &&
      (!selDate || r.date <= selDate) &&
      matchesMFAndLine(r.mf, r.line)
    );
    if (STATE.deuPeriodMode === "L7D") {
      const uniqD: string[] = Array.from(new Set<string>(filteredPartDaily.map((r: any) => String(r.date)))).sort();
      const l7Set = new Set<string>(uniqD.slice(-7));
      filteredPartDaily = filteredPartDaily.filter((r: any) => l7Set.has(r.date));
    }

    const plantMap: Record<string, any> = {};
    filteredPartDaily.forEach((r: any) => {
      if (!plantMap[r.date]) {
        plantMap[r.date] = { date: r.date, short: r.short, plan_q: 0, act_q: 0, plan_v: 0, act_v: 0 };
      }
      plantMap[r.date].plan_q += r.plan_q;
      plantMap[r.date].act_q += r.act_q;
      plantMap[r.date].plan_v += r.plan_v;
      plantMap[r.date].act_v += r.act_v;
    });
    const pRows = Object.values(plantMap).sort((a: any, b: any) => a.date.localeCompare(b.date));

    const tbP = document.getElementById("tb-deu-plant");
    const tfP = document.getElementById("tf-deu-plant");
    if (tbP && tfP) {
      tbP.innerHTML = "";
      let totP = 0, totA = 0;
      pRows.forEach((r: any) => {
        const pv = isVal ? r.plan_v : r.plan_q;
        const av = isVal ? r.act_v : r.act_q;
        const diff = av - pv;
        const pva = pv > 0 ? (av / pv * 100) : (av > 0 ? 100 : 0);
        totP += pv;
        totA += av;
        const stCol = getPlanActualColor(av, pv);
        const stPill = getPlanActualBadgeClass(av, pv);
        tbP.innerHTML += `
          <tr>
            <td><span class="clickable-cell" onclick="openDateMaterialPopout('${r.date}')" title="Drill down to Materials on ${escHtml(r.short)}">${escHtml(r.short)}</span></td>
            <td class="num">${fmtMetric(pv)}</td>
            <td class="num" style="font-weight:800;color:${stCol}">${fmtMetric(av)}</td>
            <td class="num" style="color:${stCol};font-weight:800">${diff >= 0 ? '+' : ''}${fmtMetric(diff)}</td>
            <td class="num"><span class="pill ${stPill}">${pva.toFixed(1)}%</span></td>
            <td class="center"><button class="btn-log" onclick="openDateMaterialPopout('${r.date}')">Materials</button></td>
          </tr>
        `;
      });
      const totDiff = totA - totP;
      const totPva = totP > 0 ? (totA / totP * 100) : 0;
      tfP.innerHTML = `
        <tr>
          <td>TOTAL</td>
          <td class="num">${fmtMetric(totP)}</td>
          <td class="num">${fmtMetric(totA)}</td>
          <td class="num" style="color:${totDiff >= 0 ? 'var(--green)' : 'var(--red)'}">${totDiff >= 0 ? '+' : ''}${fmtMetric(totDiff)}</td>
          <td class="num">${totPva.toFixed(1)}%</td>
          <td></td>
        </tr>
      `;

      drawPlantCummDeltaSVG(
        "chart-deu-plant",
        pRows.map((r: any) => ({
          date: r.date,
          short: r.short,
          plan: (isVal ? r.plan_v : r.plan_q) / divUnit,
          act: (isVal ? r.act_v : r.act_q) / divUnit,
        })),
        fmtChartLbl
      );
      drawGroupedBarSVG(
        "chart-deu-plant-daily",
        pRows.map((r: any) => r.short),
        pRows.map((r: any) => (isVal ? r.plan_v : r.plan_q) / divUnit),
        pRows.map((r: any) => (isVal ? r.act_v : r.act_q) / divUnit),
        fmtChartLbl,
        false,
        pRows.map((r: any) => r.date)
      );
    }

    const wkParts = (deu.week_parts || []).filter((r: any) => matchesMFAndLine(r.mf, r.line));
    const wkAggMap: Record<number, any> = {};
    wkParts.forEach((r: any) => {
      if (!wkAggMap[r.week_no]) {
        wkAggMap[r.week_no] = {
          week_no: r.week_no, label: r.label, range: r.range,
          base_q: 0, rollover_q: 0, plan_q: 0, act_q: 0,
          base_v: 0, rollover_v: 0, plan_v: 0, act_v: 0,
        };
      }
      const g = wkAggMap[r.week_no];
      g.base_q += r.base_q; g.rollover_q += r.rollover_q; g.plan_q += r.plan_q; g.act_q += r.act_q;
      g.base_v += r.base_v; g.rollover_v += r.rollover_v; g.plan_v += r.plan_v; g.act_v += r.act_v;
    });
    let wRows = Object.values(wkAggMap).sort((a: any, b: any) => a.week_no - b.week_no);

    if (STATE.crmSyncMode === "PROD_SYNC" && wRows.length > 0) {
      const prodWkMap: Record<number, { plan_q: number; plan_v: number; act_q: number; act_v: number }> = {};
      const lastDateOfWeek: Record<number, string> = {};
      (DATA.meta?.calendar || []).forEach((c: any) => {
        const wNo = Number(c.week_no || 1);
        if (!lastDateOfWeek[wNo] || c.date > lastDateOfWeek[wNo]) {
          lastDateOfWeek[wNo] = c.date;
        }
      });

      (deu.part_daily || []).forEach((r: any) => {
        if (!matchesMFAndLine(r.mf, r.line)) return;
        if (selDate && r.date > selDate) return;
        const wNo = (CAL_MAP[r.date] && Number(CAL_MAP[r.date].week_no)) || 1;
        if (!prodWkMap[wNo]) prodWkMap[wNo] = { plan_q: 0, plan_v: 0, act_q: 0, act_v: 0 };
        prodWkMap[wNo].plan_q += Number(r.plan_q || 0);
        prodWkMap[wNo].plan_v += Number(r.plan_v || 0);
        prodWkMap[wNo].act_q += Number(r.act_q || 0);
        prodWkMap[wNo].act_v += Number(r.act_v || 0);
      });

      const activeWkNo = (selDate && CAL_MAP[selDate]) ? Number(CAL_MAP[selDate].week_no || 1) : 1;
      const lastCompletedWkNo = (selDate && lastDateOfWeek[activeWkNo] && selDate >= lastDateOfWeek[activeWkNo])
        ? activeWkNo
        : Math.max(0, activeWkNo - 1);

      const monthCapQ = wRows.reduce((s: number, r: any) => s + r.base_q, 0);
      const monthCapV = wRows.reduce((s: number, r: any) => s + r.base_v, 0);

      wRows = wRows.map((r: any) => ({ ...r }));

      let carryQ = 0;
      let carryV = 0;
      for (let i = 0; i < wRows.length; i++) {
        const r = wRows[i];
        const wNo = Number(r.week_no);
        if (wNo <= lastCompletedWkNo) {
          const pWk = prodWkMap[wNo] || { plan_q: r.base_q, plan_v: r.base_v, act_q: r.act_q, act_v: r.act_v };
          r.base_q = pWk.plan_q;
          r.base_v = pWk.plan_v;
          r.rollover_q = carryQ;
          r.rollover_v = carryV;
          r.plan_q = r.base_q + r.rollover_q;
          r.plan_v = r.base_v + r.rollover_v;
          r.act_q = pWk.act_q;
          r.act_v = pWk.act_v;
          carryQ = Math.max(0, r.plan_q - r.act_q);
          carryV = Math.max(0, r.plan_v - r.act_v);
        } else if (wNo === lastCompletedWkNo + 1) {
          const pWkAct = prodWkMap[wNo] || { act_q: 0, act_v: 0 };
          r.rollover_q = carryQ;
          r.rollover_v = carryV;
          r.plan_q = r.base_q + r.rollover_q;
          r.plan_v = r.base_v + r.rollover_v;
          r.act_q = pWkAct.act_q;
          r.act_v = pWkAct.act_v;
          carryQ = 0;
          carryV = 0;
        } else {
          r.rollover_q = 0;
          r.rollover_v = 0;
          r.plan_q = r.base_q;
          r.plan_v = r.base_v;
          r.act_q = 0;
          r.act_v = 0;
        }
      }

      const sumAdjQ = wRows.reduce((s: number, r: any) => s + r.plan_q, 0);
      let diffQ = sumAdjQ - monthCapQ;
      if (Math.abs(diffQ) > 0.001) {
        for (let i = wRows.length - 1; i >= 0 && Math.abs(diffQ) > 0.001; i--) {
          if (Number(wRows[i].week_no) > lastCompletedWkNo + 1) {
            if (diffQ > 0) {
              const trim = Math.min(wRows[i].base_q, diffQ);
              wRows[i].base_q = Math.max(0, wRows[i].base_q - trim);
              wRows[i].plan_q = wRows[i].base_q + wRows[i].rollover_q;
              diffQ -= trim;
            } else {
              wRows[i].base_q += Math.abs(diffQ);
              wRows[i].plan_q = wRows[i].base_q + wRows[i].rollover_q;
              diffQ = 0;
            }
          }
        }
      }

      const sumAdjV = wRows.reduce((s: number, r: any) => s + r.plan_v, 0);
      let diffV = sumAdjV - monthCapV;
      if (Math.abs(diffV) > 0.001) {
        for (let i = wRows.length - 1; i >= 0 && Math.abs(diffV) > 0.001; i--) {
          if (Number(wRows[i].week_no) > lastCompletedWkNo + 1) {
            if (diffV > 0) {
              const trimV = Math.min(wRows[i].base_v, diffV);
              wRows[i].base_v = Math.max(0, wRows[i].base_v - trimV);
              wRows[i].plan_v = wRows[i].base_v + wRows[i].rollover_v;
              diffV -= trimV;
            } else {
              wRows[i].base_v += Math.abs(diffV);
              wRows[i].plan_v = wRows[i].base_v + wRows[i].rollover_v;
              diffV = 0;
            }
          }
        }
      }
    }

    const tbW = document.getElementById("tb-deu-week");
    const tfW = document.getElementById("tf-deu-week");
    if (tbW && tfW) {
      tbW.innerHTML = "";
      let wTotBase = 0, wTotRoll = 0, wTotP = 0, wTotA = 0;
      wRows.forEach((r: any) => {
        const bv = isVal ? r.base_v : r.base_q;
        const rv = isVal ? r.rollover_v : r.rollover_q;
        const pv = isVal ? r.plan_v : r.plan_q;
        const av = isVal ? r.act_v : r.act_q;
        const diff = av - pv;
        const pva = pv > 0 ? (av / pv * 100) : (av > 0 ? 100 : 0);
        wTotBase += bv;
        wTotRoll += rv;
        wTotP += pv;
        wTotA += av;
        tbW.innerHTML += `
          <tr>
            <td style="font-weight:800;color:var(--blue)">${escHtml(r.label)} <span style="font-size:9px;color:var(--text-muted);font-weight:600">${escHtml(r.range || "")}</span></td>
            <td class="num">${fmtMetric(bv)}</td>
            <td class="num" style="color:${rv > 0 ? 'var(--orange)' : 'var(--text-muted)'};font-weight:800">${rv > 0 ? '+' : ''}${fmtMetric(rv)}</td>
            <td class="num" style="font-weight:800;color:var(--blue)">${fmtMetric(pv)}</td>
            <td class="num" style="font-weight:800">${fmtMetric(av)}</td>
            <td class="num" style="color:${diff >= 0 ? 'var(--green)' : 'var(--red)'};font-weight:700">${diff >= 0 ? '+' : ''}${fmtMetric(diff)}</td>
            <td class="num"><span class="pill ${pva >= 95 ? 'green' : (pva >= 80 ? 'amber' : 'red')}">${pva.toFixed(1)}%</span></td>
          </tr>
        `;
      });
      const wDiff = wTotA - wTotP;
      const wPva = wTotP > 0 ? (wTotA / wTotP * 100) : 0;
      tfW.innerHTML = `
        <tr>
          <td>TOTAL</td>
          <td class="num">${fmtMetric(wTotBase)}</td>
          <td class="num" style="color:var(--orange)">+${fmtMetric(wTotRoll)}</td>
          <td class="num" style="color:var(--blue)">${fmtMetric(wTotP)}</td>
          <td class="num">${fmtMetric(wTotA)}</td>
          <td class="num" style="color:${wDiff >= 0 ? 'var(--green)' : 'var(--red)'}">${wDiff >= 0 ? '+' : ''}${fmtMetric(wDiff)}</td>
          <td class="num">${wPva.toFixed(1)}%</td>
        </tr>
      `;

      drawWeeklyRolloverGanttSVG("chart-deu-week", wRows, isVal, divUnit, fmtChartLbl);
    }

    const mfDefs = [
      { code: "M1", domId: "M1", forceQty: false },
      { code: "M2", domId: "M2", forceQty: false },
      { code: "M3", domId: "M3", forceQty: false },
      { code: "M/C", domId: "MC", forceQty: true },
    ];

    mfDefs.forEach(md => {
      const useVal = isVal && !md.forceQty;
      const mfDiv = !useVal ? 1 : divUnit;
      const fmtMf = (v: number) => useVal ? fmtVal(v) : fmtQty(v);
      const fmtMfBar = (v: number) => useVal ? Number(v).toFixed(1) : fmtQty(v);

      const mfDateMap: Record<string, any> = {};
      filteredPartDaily
        .filter((x: any) => x.mf === md.code)
        .forEach((x: any) => {
          if (!mfDateMap[x.date]) {
            mfDateMap[x.date] = { date: x.date, short: x.short, plan_q: 0, act_q: 0, plan_v: 0, act_v: 0 };
          }
          mfDateMap[x.date].plan_q += x.plan_q;
          mfDateMap[x.date].act_q += x.act_q;
          mfDateMap[x.date].plan_v += x.plan_v;
          mfDateMap[x.date].act_v += x.act_v;
        });
      const rows = Object.values(mfDateMap).sort((a: any, b: any) => a.date.localeCompare(b.date));

      const tb = document.getElementById("tb-deu-mf-" + md.domId);
      const tf = document.getElementById("tf-deu-mf-" + md.domId);
      const badge = document.getElementById("badge-deu-" + md.domId);

      let totP = 0, totA = 0;
      if (tb && tf) {
        tb.innerHTML = "";
        rows.forEach((r: any) => {
          const pv = useVal ? r.plan_v : r.plan_q;
          const av = useVal ? r.act_v : r.act_q;
          const diff = av - pv;
          const pva = pv > 0 ? (av / pv * 100) : (av > 0 ? 100 : 0);
          totP += pv;
          totA += av;
          const mfCol = getPlanActualColor(av, pv);
          const mfPill = getPlanActualBadgeClass(av, pv);
          tb.innerHTML += `
            <tr>
              <td><span class="clickable-cell" onclick="openDateMaterialPopout('${r.date}')" title="Drill down to Materials on ${escHtml(r.short)}">${escHtml(r.short)}</span></td>
              <td class="num">${fmtMf(pv)}</td>
              <td class="num" style="font-weight:800;color:${mfCol}">${fmtMf(av)}</td>
              <td class="num" style="color:${mfCol};font-weight:800">${diff >= 0 ? '+' : ''}${fmtMf(diff)}</td>
              <td class="num"><span class="pill ${mfPill}">${pva.toFixed(1)}%</span></td>
            </tr>
          `;
        });
        const totD = totA - totP;
        const totPva = totP > 0 ? (totA / totP * 100) : (totA > 0 ? 100 : 0);
        tf.innerHTML = `
          <tr>
            <td>TOTAL</td>
            <td class="num">${fmtMf(totP)}</td>
            <td class="num">${fmtMf(totA)}</td>
            <td class="num" style="color:${totD >= 0 ? 'var(--green)' : 'var(--red)'}">${totD >= 0 ? '+' : ''}${fmtMf(totD)}</td>
            <td class="num">${totPva.toFixed(1)}%</td>
          </tr>
        `;
        if (badge) {
          badge.textContent = `PVA: ${totPva.toFixed(1)}%`;
          badge.className = `pill ${totPva >= 95 ? 'green' : (totPva >= 80 ? 'amber' : 'red')}`;
        }
      }

      drawGroupedBarSVG(
        "chart-deu-mf-" + md.domId,
        rows.map((r: any) => r.short),
        rows.map((r: any) => (useVal ? r.plan_v : r.plan_q) / mfDiv),
        rows.map((r: any) => (useVal ? r.act_v : r.act_q) / mfDiv),
        fmtMfBar,
        true,
        rows.map((r: any) => r.date)
      );
    });

    const snap = computeMetricsForSelectedDate();
    const filteredParts = snap.parts.filter((r: any) => matchesMFAndLine(r.mf, r.line));
    const mfMap: Record<string, any> = {};
    filteredParts.forEach((r: any) => {
      if (!mfMap[r.mf]) {
        mfMap[r.mf] = { mf: r.mf, is_machining: r.is_machining, delta_day_q: 0, delta_cumm_q: 0, delta_cumm_v: 0 };
      }
      mfMap[r.mf].delta_day_q += r.delta_day_q;
      mfMap[r.mf].delta_cumm_q += r.delta_cumm_q;
      mfMap[r.mf].delta_cumm_v += r.delta_cumm_v;
    });
    const mfSummaryList = Object.values(mfMap);

    const tb4m = document.getElementById("tb-deu-4m-strip");
    if (tb4m) {
      tb4m.innerHTML = "";
      mfSummaryList.forEach((g: any) => {
        const mfDevs = DEV_LIST.filter(d =>
          d["Mini Factory"] === g.mf &&
          (!d["Product Number"] || d["Product Number"] === "ALL" || d["Level"] === "MF") &&
          matches4MStatusFilter(d)
        );
        const mfKey = `MF::${g.mf}::ALL`;

        if (mfDevs.length === 0) {
          const tr = document.createElement("tr");
          tr.innerHTML = `
            <td style="font-weight:800">${escHtml(g.mf)}</td>
            <td class="num" style="color:${g.delta_cumm_q >= 0 ? 'var(--green)' : 'var(--red)'};font-weight:800">${g.delta_cumm_q >= 0 ? '+' : ''}${fmtQty(g.delta_cumm_q)}</td>
            <td class="num" style="color:${g.delta_cumm_v >= 0 ? 'var(--green)' : 'var(--red)'};font-weight:800">${g.is_machining ? '--' : ((g.delta_cumm_v >= 0 ? '+' : '') + fmtVal(g.delta_cumm_v))}</td>
            <td class="center">--</td>
            <td class="wrap-cell" style="color:var(--text-muted)">--</td>
            <td class="wrap-cell" style="color:var(--text-muted)">--</td>
            <td>--</td>
            <td>--</td>
            <td class="center">--</td>
            <td class="center">--</td>
            <td class="center">
              <button class="btn-log" onclick="openNew4MModal('${String(mfKey ?? "").replace(/'/g, "\\'")}', 'MF', '${String(g.mf ?? "").replace(/'/g, "\\'")}', 'ALL', 'Mini Factory Summary')">+ Add 4M</button>
            </td>
          `;
          tb4m.appendChild(tr);
        } else {
          mfDevs.forEach((dev, idx) => {
            const m4Badge = dev["4M Category"]
              ? `<span class="m4-badge m4-${escHtml(dev["4M Category"])}">${escHtml(dev["4M Category"])}</span>`
              : `--`;
            const recBadge = dev["Recoverable"] === "Yes"
              ? `<span class="rec-yes">Yes</span>`
              : (dev["Recoverable"] === "No" ? `<span class="rec-no">No</span>` : `--`);
            const escVal = dev["Escalation"] && dev["Escalation"] !== "None"
              ? `<span class="esc-badge">${escHtml(dev["Escalation"])}</span>`
              : `<span class="esc-none">None</span>`;
            const partTag = dev["Product Number"] && dev["Product Number"] !== "ALL"
              ? `<div style="font-size:9.5px;color:var(--blue);font-weight:700">[Part: ${escHtml(dev["Product Number"])}]</div>`
              : "";

            const tr = document.createElement("tr");
            tr.innerHTML = `
              <td style="font-weight:800">${idx === 0 ? escHtml(g.mf) : `<span style="color:var(--text-muted)">↳ ${escHtml(g.mf)} (#${idx + 1})</span>`}</td>
              <td class="num" style="color:${g.delta_cumm_q >= 0 ? 'var(--green)' : 'var(--red)'};font-weight:800">${idx === 0 ? ((g.delta_cumm_q >= 0 ? '+' : '') + fmtQty(g.delta_cumm_q)) : ''}</td>
              <td class="num" style="color:${g.delta_cumm_v >= 0 ? 'var(--green)' : 'var(--red)'};font-weight:800">${idx === 0 ? (g.is_machining ? '--' : ((g.delta_cumm_v >= 0 ? '+' : '') + fmtVal(g.delta_cumm_v))) : ''}</td>
              <td class="center">${m4Badge}</td>
              <td class="wrap-cell">${partTag}${escHtml(dev["Issues"] || "--")}</td>
              <td class="wrap-cell">${escHtml(dev["Action Taken"] || "--")}</td>
              <td>${escHtml(dev["Responsible"] || "--")}</td>
              <td style="white-space:nowrap">${format4MTargetDateCell(dev)}</td>
              <td class="center">${recBadge}</td>
              <td class="center">${escVal}</td>
              <td class="center" style="white-space:nowrap">
                <button class="btn-edit" onclick="openEdit4MModal('${escHtml(dev.Entry_ID)}')">Edit</button>
                <button class="btn-log" onclick="openNew4MModal('${String(mfKey ?? "").replace(/'/g, "\\'")}', 'MF', '${String(g.mf ?? "").replace(/'/g, "\\'")}', 'ALL', 'Mini Factory Summary')">+4M</button>
              </td>
            `;
            tb4m.appendChild(tr);
          });
        }
      });
    }

    const tbProdD = document.getElementById("tb-deu-prod-delta");
    if (tbProdD) {
      const top8Prod = [...filteredParts]
        .sort((a: any, b: any) => a.delta_day_v - b.delta_day_v || a.delta_day_q - b.delta_day_q)
        .slice(0, 8);
      tbProdD.innerHTML = top8Prod.map((p: any) => {
        const pDev = (p.devs && p.devs[0])
          ? `<span class="m4-badge m4-${escHtml(p.devs[0]["4M Category"] || "Machine")}">${escHtml(p.devs[0]["4M Category"] || "")}</span> ${escHtml(p.devs[0]["Issues"] || p.devs[0]["Action Taken"] || "")}`
          : `<span style="color:var(--text-muted)">--</span>`;
        return `
          <tr>
            <td style="font-weight:800">${escHtml(p.mf)}</td>
            <td style="font-weight:800;color:var(--blue)">${escHtml(p.part)}</td>
            <td>${escHtml(p.name)}</td>
            <td class="num">${fmtQty(p.day_plan_q)}</td>
            <td class="num" style="color:var(--green);font-weight:700">${fmtQty(p.day_act_q)}</td>
            <td class="num" style="color:${p.delta_day_q < 0 ? 'var(--red)' : 'var(--green)'};font-weight:800">${p.delta_day_q >= 0 ? '+' : ''}${fmtQty(p.delta_day_q)}</td>
            <td class="num" style="color:${p.delta_day_v < 0 ? 'var(--red)' : 'var(--green)'};font-weight:800">${p.is_machining ? '--' : ((p.delta_day_v >= 0 ? '+' : '') + fmtVal(p.delta_day_v))}</td>
            <td class="num" style="color:${p.delta_cumm_q < 0 ? 'var(--red)' : 'var(--green)'};font-weight:800">${p.delta_cumm_q >= 0 ? '+' : ''}${fmtQty(p.delta_cumm_q)}</td>
            <td class="wrap-cell">${pDev}</td>
            <td class="center"><button class="btn-log" onclick="openNew4MModal('${String(p.key ?? "").replace(/'/g, "\\'")}', 'PART', '${String(p.mf ?? "").replace(/'/g, "\\'")}', '${String(p.part ?? "").replace(/'/g, "\\'")}', '${String(p.name ?? "").replace(/'/g, "\\'")}')">+4M</button></td>
          </tr>
        `;
      }).join("");
    }
  }

  function downloadDailyExecSnapshotImage() {
    if (!canExportExec()) return;
    const snap = computeMetricsForSelectedDate();
    const filteredParts = snap.parts.filter((r: any) => matchesMFAndLine(r.mf, r.line));

    const prevMode = STATE.deuViewMode;
    if (prevMode === "TABLE") {
      setDEUViewMode("BOTH");
    }

    const W = 2400;
    const halfW = (W - 72) / 2;

    function svgToHighResImage(selector: string, cardInnerW: number, cardInnerH: number): Promise<{ im: HTMLImageElement; aspect: number } | null> {
      return new Promise(resolve => {
        const el = document.querySelector("#" + selector + " svg") as SVGElement | null;
        if (!el) return resolve(null);
        const vbAttr = (el.getAttribute("viewBox") || "").trim().split(/[\s,]+/);
        const vbW = vbAttr.length === 4 ? Number(vbAttr[2]) : 0;
        const vbH = vbAttr.length === 4 ? Number(vbAttr[3]) : 0;
        const origW = vbW || Number(el.getAttribute("width")) || el.clientWidth || cardInnerW;
        const origH = vbH || Number(el.getAttribute("height")) || el.clientHeight || cardInnerH;

        const scaleFactor = 3.5;
        const outPxW = Math.max(800, Math.round(origW * scaleFactor));
        const outPxH = Math.max(300, Math.round(origH * scaleFactor));

        const clone = el.cloneNode(true) as SVGElement;
        clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
        clone.setAttribute("viewBox", `0 0 ${origW} ${origH}`);
        clone.setAttribute("width", String(outPxW));
        clone.setAttribute("height", String(outPxH));
        clone.setAttribute("preserveAspectRatio", "xMidYMid meet");

        const bgRect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
        bgRect.setAttribute("x", "0");
        bgRect.setAttribute("y", "0");
        bgRect.setAttribute("width", String(origW));
        bgRect.setAttribute("height", String(origH));
        bgRect.setAttribute("fill", "#ffffff");
        clone.insertBefore(bgRect, clone.firstChild);

        clone.querySelectorAll("text").forEach(t => {
          const curFill = t.getAttribute("fill") || "#0f172a";
          if (curFill.includes("var(--text-muted)")) {
            t.setAttribute("fill", "#334155");
          } else if (curFill.includes("var(--text-main)")) {
            t.setAttribute("fill", "#0f172a");
          }
          t.setAttribute("font-family", "Segoe UI, Arial, sans-serif");
          const curSz = parseFloat(t.getAttribute("font-size") || "10");
          t.setAttribute("font-size", String(Math.max(10.5, curSz * 1.12)));
        });

        const markup = new XMLSerializer().serializeToString(clone)
          .replace(/var\(--text-main\)/g, "#0f172a")
          .replace(/var\(--text-muted\)/g, "#334155")
          .replace(/var\(--border\)/g, "#cbd5e1")
          .replace(/var\(--bg-panel\)/g, "#ffffff")
          .replace(/var\(--bg-card\)/g, "#f8fafc");

        const dataUri = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(markup);
        const im = new Image();
        im.onload = () => resolve({ im, aspect: origW / Math.max(1, origH) });
        im.onerror = () => resolve(null);
        im.src = dataUri;
      });
    }

    const cardSpecs = [
      { id: "chart-deu-plant", title: "1A. PLANT LEVEL — CUMULATIVE PLAN, ACTUAL & DELTA", color: "#17365d" },
      { id: "chart-deu-plant-daily", title: "1B. PLANT LEVEL — DAILY PLAN vs ACTUAL", color: "#0284c7" },
      { id: "chart-deu-week", title: "2. WEEK-WISE CRM ROLLOVER GANTT (BASE + ROLLOVER vs ACTUAL)", color: "#0f766e" },
      { id: "chart-deu-mf-M1", title: "3A. MF1 (M1) — DATE-WISE PLAN vs ACTUAL", color: "#1d4ed8" },
      { id: "chart-deu-mf-M2", title: "3B. MF2 (M2) — DATE-WISE PLAN vs ACTUAL", color: "#059669" },
      { id: "chart-deu-mf-M3", title: "3C. MF3 (M3) — DATE-WISE PLAN vs ACTUAL", color: "#7c3aed" },
      { id: "chart-deu-mf-MC", title: "3D. MACHINING (M/C) — DATE-WISE PLAN vs ACTUAL (NOS)", color: "#d97706" },
    ];

    Promise.all(cardSpecs.map(c => svgToHighResImage(c.id, halfW - 24, 340))).then(imgEntries => {
      if (prevMode === "TABLE") setDEUViewMode("TABLE");

      const mfDeltaMap: Record<string, any> = {};
      filteredParts.forEach((r: any) => {
        if (!mfDeltaMap[r.mf]) mfDeltaMap[r.mf] = { mf: r.mf, is_mach: r.is_machining, dq: 0, cq: 0, cv: 0 };
        mfDeltaMap[r.mf].dq += r.delta_day_q;
        mfDeltaMap[r.mf].cq += r.delta_cumm_q;
        mfDeltaMap[r.mf].cv += r.delta_cumm_v;
      });

      function wrapTxt(ctx: CanvasRenderingContext2D, text: string, maxW: number) {
        const words = String(text || "--").split(/\s+/);
        const lines: string[] = [];
        let cur = "";
        words.forEach(w => {
          const test = cur ? cur + " " + w : w;
          if (ctx.measureText(test).width > maxW && cur) { lines.push(cur); cur = w; }
          else cur = test;
        });
        if (cur) lines.push(cur);
        return lines.length ? lines : ["--"];
      }

      const mCanvas = document.createElement("canvas");
      const mCtx = mCanvas.getContext("2d")!;
      mCtx.font = "15px Segoe UI, Arial, sans-serif";

      const m4Rows: any[] = [];
      Object.values(mfDeltaMap).forEach((g: any) => {
        const devs = DEV_LIST.filter(d => d["Mini Factory"] === g.mf);
        if (!devs.length) {
          m4Rows.push({
            mf: g.mf, dq: (g.dq >= 0 ? "+" : "") + fmtQty(g.dq),
            cq: (g.cq >= 0 ? "+" : "") + fmtQty(g.cq),
            cv: g.is_mach ? "--" : ((g.cv >= 0 ? "+" : "") + fmtVal(g.cv)),
            cat: "--", iss: ["--"], act: ["--"], resp: "--", tgt: "--", rec: "--", esc: "--", rowH: 38,
          });
        } else {
          devs.forEach((d, idx) => {
            const issL = wrapTxt(mCtx, d["Issues"] || "--", 500);
            const actL = wrapTxt(mCtx, d["Action Taken"] || "--", 560);
            const rH = Math.max(38, Math.max(issL.length, actL.length) * 21 + 16);
            m4Rows.push({
              mf: idx === 0 ? g.mf : `↳ ${g.mf}`,
              dq: idx === 0 ? ((g.dq >= 0 ? "+" : "") + fmtQty(g.dq)) : "",
              cq: idx === 0 ? ((g.cq >= 0 ? "+" : "") + fmtQty(g.cq)) : "",
              cv: idx === 0 ? (g.is_mach ? "--" : ((g.cv >= 0 ? "+" : "") + fmtVal(g.cv))) : "",
              cat: d["4M Category"] || "--", iss: issL, act: actL,
              resp: d["Responsible"] || "--", tgt: d["Target Date"] || "--",
              rec: d["Recoverable"] || "--", esc: d["Escalation"] || "None", rowH: rH,
            });
          });
        }
      });

      const coRows = (CALLOUT_NOTES || []).map(n => {
        const secTitle = CALLOUT_LABELS[n.section] || n.section;
        const lines = wrapTxt(mCtx, `[${secTitle}] ${n.text}`, W - 120);
        return { lines, h: Math.max(30, lines.length * 20 + 10) };
      });
      const coBlockH = coRows.length ? (38 + coRows.reduce((a, b) => a + b.h, 0)) : 0;

      const hdrH = 78;
      const r1Y = hdrH + 18;
      const plantPairH = 780;
      const ganttH = plantPairH;
      const bannerY = r1Y + plantPairH + 20;
      const mfRow1Y = bannerY + 42;
      const mfCardH = 420;
      const mfRow2Y = mfRow1Y + mfCardH + 16;
      const m4StartY = mfRow2Y + mfCardH + 20;
      const m4H = 72 + m4Rows.reduce((s, r) => s + r.rowH, 0);
      const coStartY = m4StartY + m4H + 16;
      const H = coStartY + coBlockH + 30;

      const dpr = 3;
      const canvas = document.createElement("canvas");
      canvas.width = W * dpr;
      canvas.height = H * dpr;
      const ctx = canvas.getContext("2d")!;
      ctx.scale(dpr, dpr);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";

      ctx.fillStyle = "#f1f5f9";
      ctx.fillRect(0, 0, W, H);

      ctx.fillStyle = "#17365d";
      ctx.fillRect(0, 0, W, hdrH);
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 26px Segoe UI, Arial, sans-serif";
      ctx.fillText("DAILY EXECUTIVE UPDATE — PLANT, WEEK ROLLOVER & MINI FACTORY VIEW", 28, 36);
      ctx.font = "15px Segoe UI, Arial, sans-serif";
      ctx.fillStyle = "#e2e8f0";
      const mfBannerLabel = STATE.mf === "ALL" ? "ALL MINI FACTORIES (MF1, MF2, MF3, Machining)" : `MINI FACTORY: ${STATE.mf}`;
      const lineBannerLabel = STATE.line === "ALL" ? "ALL LINES" : `LINE: ${STATE.line}`;
      ctx.fillText(
        `Selected Date: ${snap.displayDate}   |   ${mfBannerLabel}   |   ${lineBannerLabel}   |   Metric: ${STATE.deuUnit === "VAL" ? "Value (" + scaleUnitLabel() + ")" : "Quantity (Nos)"}   |   Working: ${snap.elapsedWorkDays}/${snap.totWorkDays} (${snap.prorataPct}%)`,
        28, 62
      );

      function drawChartCard(x: number, y: number, cw: number, ch: number, spec: { id: string; title: string; color: string }, entry: { im: HTMLImageElement; aspect: number } | null) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(x, y, cw, ch);
        ctx.strokeStyle = "#cbd5e1";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(x, y, cw, ch);

        const hdrBarH = 34;
        ctx.fillStyle = spec.color;
        ctx.fillRect(x, y, cw, hdrBarH);
        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 15px Segoe UI, Arial, sans-serif";
        ctx.fillText(spec.title, x + 14, y + 22);

        const hooked = (CALLOUT_NOTES || []).filter(n => n.section === spec.id);
        const coStripH = hooked.length > 0 ? 30 : 0;

        const bodyX = x + 10;
        const bodyY = y + hdrBarH + 8;
        const bodyW = cw - 20;
        const bodyH = ch - hdrBarH - 16 - coStripH;

        if (entry && entry.im) {
          let drawW = bodyW;
          let drawH = drawW / Math.max(0.2, entry.aspect);
          if (drawH > bodyH) {
            drawH = bodyH;
            drawW = drawH * entry.aspect;
          }
          const dx = bodyX + (bodyW - drawW) / 2;
          const dy = bodyY + (bodyH - drawH) / 2;
          ctx.drawImage(entry.im, dx, dy, drawW, drawH);
        }

        if (hooked.length > 0) {
          const coTxt = hooked.map(h => h.text).join(" | ");
          ctx.fillStyle = "#fff7ed";
          ctx.fillRect(x + 10, y + ch - coStripH - 4, cw - 20, coStripH - 2);
          ctx.strokeStyle = "#ea580c";
          ctx.lineWidth = 1.2;
          ctx.strokeRect(x + 10, y + ch - coStripH - 4, cw - 20, coStripH - 2);
          ctx.fillStyle = "#9a3412";
          ctx.font = "bold 13px Segoe UI, Arial, sans-serif";
          ctx.fillText("📌 Callout: " + coTxt.slice(0, 150), x + 18, y + ch - 13);
        }
      }

      const subCardH = Math.floor((plantPairH - 12) / 2);
      drawChartCard(28, r1Y, halfW, subCardH, cardSpecs[0], imgEntries[0]);
      drawChartCard(28, r1Y + subCardH + 12, halfW, subCardH, cardSpecs[1], imgEntries[1]);
      drawChartCard(28 + halfW + 16, r1Y, halfW, ganttH, cardSpecs[2], imgEntries[2]);

      ctx.fillStyle = "#17365d";
      ctx.fillRect(28, bannerY, W - 56, 34);
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 16px Segoe UI, Arial, sans-serif";
      ctx.fillText(`3. MINI FACTORY DATE-WISE PLAN vs ACTUAL  [${mfBannerLabel} • ${lineBannerLabel}]`, 42, bannerY + 23);

      drawChartCard(28, mfRow1Y, halfW, mfCardH, cardSpecs[3], imgEntries[3]);
      drawChartCard(28 + halfW + 16, mfRow1Y, halfW, mfCardH, cardSpecs[4], imgEntries[4]);
      drawChartCard(28, mfRow2Y, halfW, mfCardH, cardSpecs[5], imgEntries[5]);
      drawChartCard(28 + halfW + 16, mfRow2Y, halfW, mfCardH, cardSpecs[6], imgEntries[6]);

      let y4 = m4StartY;
      const fullW = W - 56;
      ctx.fillStyle = "#1e293b";
      ctx.fillRect(28, y4, fullW, 34);
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 15.5px Segoe UI, Arial, sans-serif";
      ctx.fillText("MINI FACTORY 4M DEVIATION, ROOT CAUSE, ESCALATION & RECOVERABILITY REMARKS", 42, y4 + 22);
      y4 += 34;

      const cols = [
        { lbl: "Mini Factory", x: 28 },
        { lbl: "Date Delta", x: 185 },
        { lbl: "Cumm Delta", x: 315 },
        { lbl: "Delta Val", x: 450 },
        { lbl: "4M", x: 585 },
        { lbl: "Issues (Root Cause)", x: 695 },
        { lbl: "Action Taken", x: 1215 },
        { lbl: "Responsible", x: 1795 },
        { lbl: "Target Date", x: 1975 },
        { lbl: "Rec.", x: 2115 },
        { lbl: "Escalation", x: 2205 },
      ];
      ctx.fillStyle = "#e2e8f0";
      ctx.fillRect(28, y4, fullW, 32);
      ctx.fillStyle = "#0f172a";
      ctx.font = "bold 14px Segoe UI, Arial, sans-serif";
      cols.forEach(c => ctx.fillText(c.lbl, c.x + 10, y4 + 21));
      y4 += 32;

      m4Rows.forEach((row, idx) => {
        ctx.fillStyle = idx % 2 === 0 ? "#ffffff" : "#f8fafc";
        ctx.fillRect(28, y4, fullW, row.rowH);
        ctx.strokeStyle = "#cbd5e1";
        ctx.lineWidth = 1;
        ctx.strokeRect(28, y4, fullW, row.rowH);

        ctx.fillStyle = "#0f172a";
        ctx.font = "bold 14.5px Segoe UI, Arial, sans-serif";
        ctx.fillText(row.mf, cols[0].x + 10, y4 + 24);
        ctx.fillStyle = row.dq.startsWith("-") ? "#dc2626" : "#059669";
        ctx.fillText(row.dq, cols[1].x + 10, y4 + 24);
        ctx.fillStyle = row.cq.startsWith("-") ? "#dc2626" : "#059669";
        ctx.fillText(row.cq, cols[2].x + 10, y4 + 24);
        ctx.fillStyle = row.cv.startsWith("-") ? "#dc2626" : "#059669";
        ctx.fillText(row.cv, cols[3].x + 10, y4 + 24);

        ctx.fillStyle = row.cat === "Machine" ? "#dc2626" : (row.cat === "Material" ? "#d97706" : "#2563eb");
        ctx.fillText(row.cat, cols[4].x + 10, y4 + 24);

        ctx.fillStyle = "#0f172a";
        ctx.font = "14.5px Segoe UI, Arial, sans-serif";
        row.iss.forEach((ln: string, li: number) => ctx.fillText(ln, cols[5].x + 10, y4 + 23 + li * 20));
        row.act.forEach((ln: string, li: number) => ctx.fillText(ln, cols[6].x + 10, y4 + 23 + li * 20));
        ctx.fillText(row.resp, cols[7].x + 10, y4 + 24);
        ctx.fillText(row.tgt, cols[8].x + 10, y4 + 24);
        ctx.font = "bold 14.5px Segoe UI, Arial, sans-serif";
        ctx.fillStyle = row.rec === "No" ? "#dc2626" : "#059669";
        ctx.fillText(row.rec, cols[9].x + 10, y4 + 24);
        ctx.fillStyle = (row.esc && row.esc !== "None" && row.esc !== "--") ? "#dc2626" : "#475569";
        ctx.fillText(row.esc, cols[10].x + 10, y4 + 24);

        y4 += row.rowH;
      });

      if (coRows.length > 0) {
        let yc = coStartY;
        ctx.fillStyle = "#17365d";
        ctx.fillRect(28, yc, fullW, 32);
        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 14.5px Segoe UI, Arial, sans-serif";
        ctx.fillText("EXECUTIVE CALLOUT NOTES", 42, yc + 21);
        yc += 32;
        coRows.forEach((cr, idx) => {
          ctx.fillStyle = idx % 2 === 0 ? "#ffffff" : "#f8fafc";
          ctx.fillRect(28, yc, fullW, cr.h);
          ctx.strokeStyle = "#cbd5e1";
          ctx.strokeRect(28, yc, fullW, cr.h);
          ctx.fillStyle = "#0f172a";
          ctx.font = "14px Segoe UI, Arial, sans-serif";
          cr.lines.forEach((ln, li) => ctx.fillText(ln, 42, yc + 21 + li * 20));
          yc += cr.h;
        });
      }

      const a = document.createElement("a");
      a.download = `Daily_Executive_Update_${snap.selDate || "Snapshot"}.png`;
      a.href = canvas.toDataURL("image/png");
      a.click();
    });
  }
  function populateMPMonthDropdown(preferredMonth: string | null) {
    const mp = DATA?.manpower;
    const selMo = document.getElementById("sel-mp-month") as HTMLSelectElement | null;
    const selYr = document.getElementById("sel-mp-year") as HTMLSelectElement | null;
    if (!selMo || !mp) return;
    const yrVal = selYr ? selYr.value : "ALL";
    const allDates = mp.dates || [];
    const moList = sortedUniqueMonths(allDates, yrVal);
    selMo.innerHTML = "";
    moList.forEach(ym => {
      const opt = document.createElement("option");
      opt.value = ym;
      opt.textContent = formatYMDisplay(ym);
      selMo.appendChild(opt);
    });
    if (preferredMonth && moList.includes(preferredMonth)) {
      selMo.value = preferredMonth;
    } else if (mp.default_month && moList.includes(mp.default_month)) {
      selMo.value = mp.default_month;
    } else if (moList.length > 0) {
      selMo.value = moList[moList.length - 1];
    }
  }

  function sortedUniqueMonths(dateList: any[], yrFilter: string) {
    const s = new Set<string>();
    (dateList || []).forEach(d => {
      if (!d.month) return;
      if (!yrFilter || yrFilter === "ALL" || d.year === yrFilter) s.add(d.month);
    });
    return Array.from(s).sort();
  }

  function formatYMDisplay(ym: string) {
    const parts = String(ym || "").split("-");
    if (parts.length !== 2) return ym;
    const mNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const mi = parseInt(parts[1], 10) - 1;
    return `${mNames[mi] || parts[1]} ${parts[0]}`;
  }

  function onMPYearChange() {
    populateMPMonthDropdown(null);
    renderManpowerTab();
  }

  function setMPGraphVisible(vis: boolean) {
    STATE.mpGraphVisible = Boolean(vis);
    document.getElementById("btn-mp-graph-show")?.classList.toggle("active", STATE.mpGraphVisible);
    document.getElementById("btn-mp-graph-hide")?.classList.toggle("active", !STATE.mpGraphVisible);
    const body = document.getElementById("mp-cumm-graph-body");
    if (body) body.style.display = STATE.mpGraphVisible ? "block" : "none";
    if (STATE.mpGraphVisible) setTimeout(() => renderManpowerTab(), 30);
  }

  function setMPDisplayMode(mode: string) {
    STATE.mpDisplay = mode;
    document.getElementById("btn-mp-both")?.classList.toggle("active", mode === "BOTH");
    document.getElementById("btn-mp-cnt")?.classList.toggle("active", mode === "CNT");
    document.getElementById("btn-mp-pct")?.classList.toggle("active", mode === "PCT");
    renderManpowerTab();
  }

  function setMPWatchlistMode(mode: string) {
    STATE.mpWatchlist = mode;
    document.getElementById("btn-mp-wl-chronic")?.classList.toggle("active", mode === "CHRONIC");
    document.getElementById("btn-mp-wl-all")?.classList.toggle("active", mode === "ALL");
    renderManpowerTab();
  }

  function fmtMPMetric(cnt: number, sched: number) {
    const pct = sched > 0 ? (cnt / sched * 100).toFixed(1) + "%" : "0.0%";
    if (STATE.mpDisplay === "CNT") return `${fmtQty(cnt)}`;
    if (STATE.mpDisplay === "PCT") return `${pct}`;
    return `${fmtQty(cnt)} (${pct})`;
  }

  async function saveManpowerEmpAction(empKey: string, field: "hr_status" | "supervisor_action", val: string) {
    const cur = MANPOWER_ACTIONS[empKey] || { hr_status: "", supervisor_action: "" };
    cur[field] = val;
    MANPOWER_ACTIONS[empKey] = cur;
    try {
      await apiFetch("/api/save_manpower_action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          period: STATE.periodYm,
          emp_key: empKey,
          hr_status: cur.hr_status,
          supervisor_action: cur.supervisor_action,
        }),
      });
    } catch { /* ignore */ }
  }

  function renderManpowerTab() {
    const mp = DATA?.manpower;
    const tbMf = document.getElementById("tb-mp-mf-summary");
    const tfMf = document.getElementById("tf-mp-mf-summary");
    const fourGrid = document.getElementById("mp-four-mf-shift-grid");
    const tbWl = document.getElementById("tb-mp-watchlist");
    if (!tbMf || !tfMf || !fourGrid || !tbWl) return;

    if (!mp || !mp.available || !mp.records || mp.records.length === 0) {
      tbMf.innerHTML = `<tr><td colspan="14" class="center" style="padding:20px;color:var(--text-muted)">
        No attendance files found in <strong>${escHtml(mp?.folder_path || "Input/Manpower Data")}</strong>. Place the 4 folders (MF1, MF2, MF3, Machining) with their files and refresh.
      </td></tr>`;
      tfMf.innerHTML = "";
      fourGrid.innerHTML = "";
      tbWl.innerHTML = "";
      return;
    }

    const yrF = (document.getElementById("sel-mp-year") as HTMLSelectElement | null)?.value || "ALL";
    const moF = (document.getElementById("sel-mp-month") as HTMLSelectElement | null)?.value || "ALL";
    const shiftF = (document.getElementById("sel-mp-shift") as HTMLSelectElement | null)?.value || "ALL";
    const catF = (document.getElementById("sel-mp-cat") as HTMLSelectElement | null)?.value || "ALL";
    const qSearch = ((document.getElementById("inp-mp-search") as HTMLInputElement | null)?.value || "").trim().toLowerCase();

    const scopedDates = (mp.dates || []).filter((d: any) => {
      if (yrF !== "ALL" && d.year !== yrF) return false;
      if (moF !== "ALL" && d.month !== moF) return false;
      if (STATE.selectedDate && d.date > STATE.selectedDate) return false;
      return true;
    });
    const validDateSet = new Set<string>(scopedDates.map((d: any) => d.date));
    const selDateInScope = validDateSet.has(STATE.selectedDate)
      ? STATE.selectedDate
      : (scopedDates.length ? scopedDates[scopedDates.length - 1].date : "");
    const dispSelDate = CAL_MAP[selDateInScope]?.display || selDateInScope || "--";

    let elapsedWorkD = 0;
    const calList = DATA.meta.calendar || [];
    calList.forEach((c: any) => {
      if (!validDateSet.has(c.date)) return;
      if (c.is_working) elapsedWorkD++;
    });
    if (elapsedWorkD <= 0) elapsedWorkD = scopedDates.length || 1;

    const moNumKey = moF && moF.includes("-") ? ("M_" + moF.split("-")[1]) : "";
    const moReqMap = (mp.requirements_by_month && (mp.requirements_by_month[moF] || mp.requirements_by_month[moNumKey])) || {};

    let totalMonthWorkD = 0;
    let remMonthWorkD = 0;
    calList.forEach((c: any) => {
      if (!c.date || !c.is_working) return;
      if (moF !== "ALL" && !c.date.startsWith(moF)) return;
      totalMonthWorkD++;
      if (selDateInScope && c.date > selDateInScope) remMonthWorkD++;
    });
    if (totalMonthWorkD <= 0) totalMonthWorkD = (mp.working_days_by_month && mp.working_days_by_month[moF]) || 27;

    const recs = mp.records.filter((r: any) => {
      if (!validDateSet.has(r.date)) return false;
      if (STATE.mf !== "ALL" && normalizeMFShortJS(r.unit) !== normalizeMFShortJS(STATE.mf) && r.unit !== STATE.mf) return false;
      if (shiftF !== "ALL" && r.shift !== shiftF) return false;
      if (catF !== "ALL" && r.category !== catF) return false;
      return true;
    });

    const allUnitsOrder = ["MF1", "MF2", "MF3", "Machining"];
    const activeUnits = allUnitsOrder.filter(u =>
      STATE.mf === "ALL" || normalizeMFShortJS(u) === normalizeMFShortJS(STATE.mf) || u === STATE.mf
    );

    const mfAgg: Record<string, any> = {};
    const unitShiftAgg: Record<string, Record<string, any>> = {};
    const dateMap: Record<string, any> = {};
    const dowMap: Record<string, any> = {};

    activeUnits.forEach(u => {
      const dailyReq = Number(moReqMap[u] || 0);
      mfAgg[u] = {
        unit: u,
        daily_req: dailyReq,
        d_roaster_plan: 0,
        d_pres: 0, d_abs: 0, d_leave: 0,
        c_crm_plan: dailyReq * elapsedWorkD,
        month_crm_plan: dailyReq * totalMonthWorkD,
        c_roaster_plan: 0,
        c_pres: 0, c_abs: 0, c_leave: 0,
      };
      unitShiftAgg[u] = {};
    });

    recs.forEach((r: any) => {
      if (r.status === "OFF") return;
      const u = r.unit;
      if (!mfAgg[u]) {
        const dailyReq = Number(moReqMap[u] || 0);
        mfAgg[u] = {
          unit: u, daily_req: dailyReq,
          d_roaster_plan: 0, d_pres: 0, d_abs: 0, d_leave: 0,
          c_crm_plan: dailyReq * elapsedWorkD,
          month_crm_plan: dailyReq * totalMonthWorkD,
          c_roaster_plan: 0, c_pres: 0, c_abs: 0, c_leave: 0,
        };
        unitShiftAgg[u] = {};
      }

      const isSelD = r.date === selDateInScope;
      const isP = r.status === "PRESENT";
      const isL = r.status === "LEAVE";
      const isA = r.status === "ABSENT";

      mfAgg[u].c_roaster_plan++;
      if (isP) mfAgg[u].c_pres++;
      if (isL) mfAgg[u].c_leave++;
      if (isA) mfAgg[u].c_abs++;

      if (isSelD) {
        mfAgg[u].d_roaster_plan++;
        if (isP) mfAgg[u].d_pres++;
        if (isL) mfAgg[u].d_leave++;
        if (isA) mfAgg[u].d_abs++;
      }

      const sh = r.shift || "General";
      if (!unitShiftAgg[u][sh]) {
        unitShiftAgg[u][sh] = { shift: sh, d_roaster: 0, d_pres: 0, d_abs: 0, d_leave: 0, c_roaster: 0, c_pres: 0, c_abs: 0, c_leave: 0 };
      }
      const sg = unitShiftAgg[u][sh];
      sg.c_roaster++;
      if (isP) sg.c_pres++;
      if (isL) sg.c_leave++;
      if (isA) sg.c_abs++;
      if (isSelD) {
        sg.d_roaster++;
        if (isP) sg.d_pres++;
        if (isL) sg.d_leave++;
        if (isA) sg.d_abs++;
      }

      if (!dateMap[r.date]) {
        dateMap[r.date] = { date: r.date, short: r.short, weekday: r.weekday, plan: 0, pres: 0, leave: 0, abs: 0 };
      }
      if (isP) dateMap[r.date].pres++;
      if (isL) dateMap[r.date].leave++;
      if (isA) dateMap[r.date].abs++;

      if (!dowMap[r.weekday]) {
        dowMap[r.weekday] = { weekday: r.weekday, plan: 0, pres: 0, leave: 0, abs: 0 };
      }
      if (isP) dowMap[r.weekday].pres++;
      if (isL) dowMap[r.weekday].leave++;
      if (isA) dowMap[r.weekday].abs++;
    });

    const totalDailyReq = Object.values(mfAgg).reduce((s: number, g: any) => s + g.daily_req, 0);
    Object.values(dateMap).forEach((d: any) => {
      const wFlag = CAL_MAP[d.date] ? Number(CAL_MAP[d.date].is_working || 0) : 1;
      d.plan = wFlag ? totalDailyReq : 0;
    });
    Object.values(dowMap).forEach((dw: any) => {
      dw.plan = totalDailyReq;
    });

    tbMf.innerHTML = "";
    let tDailyReq = 0, tDRP = 0, tDP = 0, tDA = 0, tDL = 0;
    let tCCP = 0, tCRP = 0, tCP = 0, tCA = 0, tCL = 0, tMonthCRM = 0;

    const mfList = Object.values(mfAgg);
    mfList.forEach((g: any) => {
      const cCrmRound = Math.round(g.c_crm_plan);
      const cDelta = g.c_pres - cCrmRound;
      const absPct = g.c_roaster_plan > 0 ? (g.c_abs / g.c_roaster_plan * 100) : 0;
      const lvPct = g.c_roaster_plan > 0 ? (g.c_leave / g.c_roaster_plan * 100) : 0;
      const combPct = g.c_roaster_plan > 0 ? ((g.c_abs + g.c_leave) / g.c_roaster_plan * 100) : 0;
      const pendingMonthHeadcount = Math.max(0, Math.round(g.month_crm_plan) - g.c_pres);
      const askRate = remMonthWorkD > 0 ? Math.ceil(pendingMonthHeadcount / remMonthWorkD) : pendingMonthHeadcount;

      const dCol = getPlanActualColor(g.d_pres, g.daily_req);
      const cCol = getPlanActualColor(g.c_pres, cCrmRound);
      const pillCls = combPct > 10 ? "red" : (combPct > 5 ? "amber" : "green");

      tDailyReq += g.daily_req;
      tDRP += g.d_roaster_plan; tDP += g.d_pres; tDA += g.d_abs; tDL += g.d_leave;
      tCCP += cCrmRound; tCRP += g.c_roaster_plan; tCP += g.c_pres; tCA += g.c_abs; tCL += g.c_leave;
      tMonthCRM += Math.round(g.month_crm_plan);

      tbMf.innerHTML += `
        <tr>
          <td style="font-weight:900">${escHtml(g.unit)}</td>
          <td class="num" style="color:var(--blue);font-weight:800">${fmtQty(Math.round(g.daily_req))}</td>
          <td class="num">${fmtQty(g.d_roaster_plan)}</td>
          <td class="num" style="color:${dCol};font-weight:800">${fmtQty(g.d_pres)}</td>
          <td class="num" style="color:var(--red);font-weight:700">${fmtQty(g.d_abs)}</td>
          <td class="num" style="color:var(--amber);font-weight:700">${fmtQty(g.d_leave)}</td>
          <td class="num" style="color:var(--blue);font-weight:800">${fmtQty(cCrmRound)}</td>
          <td class="num">${fmtQty(g.c_roaster_plan)}</td>
          <td class="num" style="color:${cCol};font-weight:800">${fmtQty(g.c_pres)}</td>
          <td class="num" style="color:${cCol};font-weight:900">${cDelta >= 0 ? "+" : ""}${fmtQty(cDelta)}</td>
          <td class="num" style="color:var(--red);font-weight:700">${absPct.toFixed(1)}%</td>
          <td class="num" style="color:var(--amber);font-weight:700">${lvPct.toFixed(1)}%</td>
          <td class="num"><span class="pill ${pillCls}">${combPct.toFixed(1)}%</span></td>
          <td class="num" style="color:var(--cyan);font-weight:900">${fmtQty(askRate)} /d</td>
        </tr>
      `;
    });

    const tCDelta = tCP - tCCP;
    const tAbsPct = tCRP > 0 ? (tCA / tCRP * 100) : 0;
    const tLvPct = tCRP > 0 ? (tCL / tCRP * 100) : 0;
    const tCombPct = tCRP > 0 ? ((tCA + tCL) / tCRP * 100) : 0;
    const tAttPct = tCCP > 0 ? (tCP / tCCP * 100) : 0;
    const tPendingMonth = Math.max(0, tMonthCRM - tCP);
    const tAskRate = remMonthWorkD > 0 ? Math.ceil(tPendingMonth / remMonthWorkD) : tPendingMonth;

    tfMf.innerHTML = `
      <tr>
        <td>TOTAL (${escHtml(STATE.mf === "ALL" ? "ALL MF" : STATE.mf)})</td>
        <td class="num">${fmtQty(Math.round(tDailyReq))}</td>
        <td class="num">${fmtQty(tDRP)}</td>
        <td class="num" style="color:${getPlanActualColor(tDP, tDailyReq)}">${fmtQty(tDP)}</td>
        <td class="num" style="color:var(--red)">${fmtQty(tDA)}</td>
        <td class="num" style="color:var(--amber)">${fmtQty(tDL)}</td>
        <td class="num">${fmtQty(tCCP)}</td>
        <td class="num">${fmtQty(tCRP)}</td>
        <td class="num" style="color:${getPlanActualColor(tCP, tCCP)}">${fmtQty(tCP)}</td>
        <td class="num" style="color:${getPlanActualColor(tCP, tCCP)}">${tCDelta >= 0 ? "+" : ""}${fmtQty(tCDelta)}</td>
        <td class="num" style="color:var(--red)">${tAbsPct.toFixed(1)}%</td>
        <td class="num" style="color:var(--amber)">${tLvPct.toFixed(1)}%</td>
        <td class="num">${tCombPct.toFixed(1)}%</td>
        <td class="num" style="color:var(--cyan)">${fmtQty(tAskRate)} /d</td>
      </tr>
    `;

    const setEl = (id: string, val: string) => {
      const el = document.getElementById(id);
      if (el) el.textContent = val;
    };
    setEl("mp-kpi-day-lbl", dispSelDate);
    setEl("mp-kpi-day-pres", `${fmtQty(tDP)} / ${fmtQty(Math.round(tDailyReq))} Present`);
    setEl("mp-kpi-day-loss", `Abs: ${fmtQty(tDA)} • Leave: ${fmtQty(tDL)}`);
    setEl("mp-kpi-cumm-att-pill", `${tAttPct.toFixed(1)}% Att.`);
    setEl("mp-kpi-cumm-pres", `${fmtQty(tCP)} Present`);
    setEl("mp-kpi-cumm-plan", `${fmtQty(tCCP)} CRM Plan`);
    setEl("mp-kpi-leave-pct", `${tLvPct.toFixed(1)}%`);
    setEl("mp-kpi-leave", fmtMPMetric(tCL, tCRP));
    setEl("mp-kpi-abs-pct", `${tAbsPct.toFixed(1)}%`);
    setEl("mp-kpi-abs", fmtMPMetric(tCA, tCRP));
    setEl("mp-kpi-loss-pct", `${tCombPct.toFixed(1)}% Loss`);
    setEl("mp-kpi-cumm-delta", `${tCDelta >= 0 ? "+" : ""}${fmtQty(tCDelta)}`);

    const sortedRisks = [...mfList].sort((a: any, b: any) => {
      const la = a.c_roaster_plan > 0 ? ((a.c_leave + a.c_abs) / a.c_roaster_plan) : 0;
      const lb = b.c_roaster_plan > 0 ? ((b.c_leave + b.c_abs) / b.c_roaster_plan) : 0;
      return lb - la;
    });
    if (sortedRisks.length > 0) {
      const topR: any = sortedRisks[0];
      const topLp = topR.c_roaster_plan > 0 ? ((topR.c_leave + topR.c_abs) / topR.c_roaster_plan * 100).toFixed(1) : "0.0";
      setEl("mp-kpi-top-risk", topR.unit);
      setEl("mp-kpi-top-risk-sub", `${topLp}% Loss`);
    }

    let onRollPres = 0, onRollTotal = 0, contractPres = 0, contractTotal = 0;
    (mp.employees || []).forEach((e: any) => {
      const catUp = String(e.category || "").toUpperCase();
      const isContract = catUp.includes("CONTRACT") || catUp.includes("NAPS") || catUp.includes("TRAINEE");
      if (isContract) {
        contractTotal += (e.present_days + e.leave_days + e.absent_days);
        contractPres += e.present_days;
      } else {
        onRollTotal += (e.present_days + e.leave_days + e.absent_days);
        onRollPres += e.present_days;
      }
    });
    const onRollRate = onRollTotal > 0 ? (onRollPres / onRollTotal * 100) : 0;
    const contractRate = contractTotal > 0 ? (contractPres / contractTotal * 100) : 0;

    const estLossRupees = tCA * 1500;
    const estLossLakhs = (estLossRupees / 1e5).toFixed(2);

    const impEl = document.getElementById("mp-insight-production-impact");
    if (impEl) {
      impEl.innerHTML = `
        <strong>Production Deficit Impact:</strong> Unplanned absenteeism of <strong>${fmtQty(tCA)} mandays</strong> across ${elapsedWorkD} working days has driven cumulative actual headcount to <strong>${fmtQty(tCP)}</strong> vs CRM plan of <strong>${fmtQty(tCCP)}</strong> (Delta: <span style="color:${tCDelta >= 0 ? 'var(--green)' : 'var(--red)'};font-weight:800">${tCDelta >= 0 ? "+" : ""}${fmtQty(tCDelta)}</span>).<br/>
        <strong>Asking Rate Action:</strong> To recover lost month targets, each MiniFactory is currently asked to run at an average asking rate of <strong>${fmtQty(tAskRate)} units/day</strong> for the remaining ${remMonthWorkD} working days.
      `;
    }

    const costEl = document.getElementById("mp-insight-cost-estimator");
    if (costEl) {
      costEl.innerHTML = `
        <strong>Financial Burden (₹1,500/day burden rate):</strong> Total unplanned absence count of <strong>${fmtQty(tCA)} mandays</strong> equates to an estimated labor value loss of <strong>₹${estLossLakhs} Lakhs</strong>.<br/>
        <strong>Throughput Impact:</strong> Reduced operator availability at bottleneck machines (especially in Machining and MF2) directly creates queue time delays and risks missing weekly customer dispatch commitments.
      `;
    }

    const catEl = document.getElementById("mp-insight-category-breakdown");
    if (catEl) {
      catEl.innerHTML = `
        <strong>On-Roll Reliability:</strong> Attendance rate is <strong>${onRollRate.toFixed(1)}%</strong> (${fmtQty(onRollPres)} present out of ${fmtQty(onRollTotal)} scheduled man-days).<br/>
        <strong>Contract / NAPS Reliability:</strong> Attendance rate is <strong>${contractRate.toFixed(1)}%</strong> (${fmtQty(contractPres)} present out of ${fmtQty(contractTotal)} scheduled man-days).<br/>
        <em>Recommendation:</em> Focus HR retention & casual leave counselling on contract/NAPS cohorts exhibiting higher turnover.
      `;
    }

    const badgeEl = document.getElementById("mp-cost-est-badge");
    if (badgeEl) badgeEl.textContent = `Est. Absenteeism Loss: ₹${estLossLakhs} L`;

    fourGrid.innerHTML = "";
    const mfColors: Record<string, string> = { MF1: "#1d4ed8", MF2: "#059669", MF3: "#7c3aed", Machining: "#d97706" };
    activeUnits.forEach(u => {
      const shDict = unitShiftAgg[u] || {};
      const shRows = Object.values(shDict).sort((a: any, b: any) => a.shift.localeCompare(b.shift));
      const bCol = mfColors[u] || "#17365d";

      let rowsHtml = "";
      shRows.forEach((sr: any) => {
        const sDelta = sr.c_pres - sr.c_roaster;
        const sLoss = sr.c_leave + sr.c_abs;
        const sLossPct = sr.c_roaster > 0 ? (sLoss / sr.c_roaster * 100) : 0;
        const sCol = getPlanActualColor(sr.c_pres, sr.c_roaster);
        const sPill = getPlanActualBadgeClass(sr.c_pres, sr.c_roaster);
        rowsHtml += `
          <tr>
            <td style="font-weight:800">${escHtml(sr.shift)}</td>
            <td class="num">${fmtQty(sr.d_roaster)}</td>
            <td class="num" style="color:${getPlanActualColor(sr.d_pres, sr.d_roaster)};font-weight:800">${fmtQty(sr.d_pres)}</td>
            <td class="num" style="color:var(--red)">${fmtQty(sr.d_abs)}</td>
            <td class="num" style="color:var(--amber)">${fmtQty(sr.d_leave)}</td>
            <td class="num" style="font-weight:700">${fmtQty(sr.c_roaster)}</td>
            <td class="num" style="color:${sCol};font-weight:800">${fmtQty(sr.c_pres)}</td>
            <td class="num" style="color:${sCol};font-weight:800">${sDelta >= 0 ? "+" : ""}${fmtQty(sDelta)}</td>
            <td class="num" style="color:var(--amber)">${fmtQty(sr.c_leave)}</td>
            <td class="num" style="color:var(--red)">${fmtQty(sr.c_abs)}</td>
            <td class="num"><span class="pill ${sPill}">${sLossPct.toFixed(1)}%</span></td>
          </tr>
        `;
      });

      fourGrid.innerHTML += `
        <div class="deu-card">
          <div class="deu-card-hdr">
            <div style="display:flex;align-items:center;gap:6px;">
              <span class="deu-num-badge" style="background:${bCol};">${escHtml(u.slice(0, 3))}</span>
              <span>${escHtml(u)} — Shift-Wise Manpower</span>
            </div>
            <span class="pill blue">Daily Req: ${fmtQty(Math.round(mfAgg[u]?.daily_req || 0))}</span>
          </div>
          <div class="deu-mf-tbl-area" style="max-height:210px;border-top:none;">
            <table class="data-grid">
              <thead>
                <tr>
                  <th>Shift</th>
                  <th class="num">Dt Plan</th>
                  <th class="num">Dt Pres</th>
                  <th class="num">Dt Abs</th>
                  <th class="num">Dt Lv</th>
                  <th class="num">Cumm Plan</th>
                  <th class="num">Cumm Pres</th>
                  <th class="num">Delta</th>
                  <th class="num">Leave</th>
                  <th class="num">Absent</th>
                  <th class="num">Loss %</th>
                </tr>
              </thead>
              <tbody>${rowsHtml || `<tr><td colspan="11" class="center" style="padding:12px;color:var(--text-muted)">No shift records for ${escHtml(u)}.</td></tr>`}</tbody>
            </table>
          </div>
        </div>
      `;
    });

    const trendList = Object.values(dateMap).sort((a: any, b: any) => a.date.localeCompare(b.date));
    const trBox = document.getElementById("chart-mp-trend");
    if (trBox && STATE.mpGraphVisible && trBox.clientWidth > 60) {
      if (!trendList.length) {
        trBox.innerHTML = `<div style="padding:18px;color:var(--text-muted)">No manpower trend data for selected filters.</div>`;
      } else {
        let runPlan = 0, runAct = 0;
        const cumSeries = trendList.map((d: any) => {
          runPlan += d.plan;
          runAct += d.pres;
          return { short: d.short, cumPlan: runPlan, cumAct: runAct, delta: runAct - runPlan };
        });

        const w = trBox.clientWidth - 8;
        const h = trBox.clientHeight - 8;
        const padL = 52, padR = 16, padT = 24, padB = 32;
        const plotW = Math.max(80, w - padL - padR);
        const plotH = Math.max(50, h - padT - padB);

        const maxY = Math.max(0.01, ...cumSeries.map(x => Math.max(x.cumPlan, x.cumAct))) * 1.12;
        const minY = Math.min(0, ...cumSeries.map(x => x.delta)) * 1.12;
        const nice = computeNiceAxis(maxY - minY, 4, true);
        const yBotVal = minY < 0 ? Math.floor(minY / nice.step) * nice.step : 0;
        const yTopVal = Math.ceil(maxY / nice.step) * nice.step;
        const nTicks = Math.max(1, Math.round((yTopVal - yBotVal) / nice.step));
        const spanY = Math.max(nice.step, yTopVal - yBotVal);

        const toY = (v: number) => padT + plotH - ((v - yBotVal) / spanY) * plotH;
        const stepX = plotW / cumSeries.length;

        let svg = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" shape-rendering="geometricPrecision">`;
        svg += `
          <line x1="${padL}" y1="9" x2="${padL + 18}" y2="9" stroke="#17365d" stroke-width="2.5"/><text x="${padL + 22}" y="13" fill="var(--text-main)" font-size="10" font-weight="700">Cumm. Plan</text>
          <line x1="${padL + 98}" y1="9" x2="${padL + 116}" y2="9" stroke="#059669" stroke-width="2.5"/><text x="${padL + 120}" y="13" fill="var(--text-main)" font-size="10" font-weight="700">Cumm. Actual</text>
          <line x1="${padL + 205}" y1="9" x2="${padL + 223}" y2="9" stroke="#ea580c" stroke-width="2.2" stroke-dasharray="4,2"/><text x="${padL + 227}" y="13" fill="var(--text-main)" font-size="10" font-weight="700">Delta (Act - Plan)</text>
        `;

        for (let i = 0; i <= nTicks; i++) {
          const tv = yBotVal + nice.step * i;
          const yy = toY(tv);
          svg += `<line x1="${padL}" y1="${yy}" x2="${w - padR}" y2="${yy}" stroke="var(--border)" stroke-dasharray="2,2"/>`;
          svg += `<text x="${padL - 5}" y="${yy + 3}" text-anchor="end" fill="var(--text-main)" font-size="9.5" font-weight="700">${fmtAxisTick(tv, nice.step)}</text>`;
        }

        const ptsPlan = cumSeries.map((x, i) => `${padL + i * stepX + stepX / 2},${toY(x.cumPlan)}`).join(" ");
        const ptsAct = cumSeries.map((x, i) => `${padL + i * stepX + stepX / 2},${toY(x.cumAct)}`).join(" ");
        const ptsDel = cumSeries.map((x, i) => `${padL + i * stepX + stepX / 2},${toY(x.delta)}`).join(" ");

        svg += `<polyline fill="none" stroke="#17365d" stroke-width="2.5" points="${ptsPlan}"/>`;
        svg += `<polyline fill="none" stroke="#059669" stroke-width="2.5" points="${ptsAct}"/>`;
        svg += `<polyline fill="none" stroke="#ea580c" stroke-width="2" stroke-dasharray="4,2" points="${ptsDel}"/>`;

        cumSeries.forEach((x, i) => {
          const cx = padL + i * stepX + stepX / 2;
          const yp = toY(x.cumPlan);
          const ya = toY(x.cumAct);
          const yd = toY(x.delta);
          svg += `<circle cx="${cx}" cy="${yp}" r="3" fill="#17365d"><title>${x.short} Cumm Plan: ${fmtQty(Math.round(x.cumPlan))}</title></circle>`;
          svg += `<circle cx="${cx}" cy="${ya}" r="3" fill="#059669"><title>${x.short} Cumm Actual: ${x.cumAct}</title></circle>`;
          svg += `<circle cx="${cx}" cy="${yd}" r="2.8" fill="#ea580c"><title>${x.short} Delta: ${x.delta >= 0 ? "+" : ""}${fmtQty(Math.round(x.delta))}</title></circle>`;
          svg += `<text x="${cx}" y="${padT + plotH + 14}" text-anchor="middle" fill="var(--text-main)" font-size="9.5" font-weight="700">${x.short}</text>`;
        });

        svg += `</svg>`;
        trBox.innerHTML = svg;
      }
    }

    const patBox = document.getElementById("chart-mp-pattern");
    if (patBox && STATE.mpGraphVisible) {
      const shiftAgg: Record<string, any> = {};
      activeUnits.forEach(u => {
        Object.values(unitShiftAgg[u] || {}).forEach((sr: any) => {
          if (!shiftAgg[sr.shift]) shiftAgg[sr.shift] = { shift: sr.shift, plan: 0, pres: 0, leave: 0, abs: 0 };
          shiftAgg[sr.shift].plan += sr.c_roaster;
          shiftAgg[sr.shift].pres += sr.c_pres;
          shiftAgg[sr.shift].leave += sr.c_leave;
          shiftAgg[sr.shift].abs += sr.c_abs;
        });
      });
      const shList = Object.values(shiftAgg).sort((a: any, b: any) => (b.leave + b.abs) / Math.max(1, b.plan) - (a.leave + a.abs) / Math.max(1, a.plan));
      const dowList = Object.values(dowMap).map((d: any) => ({
        ...d,
        lossPct: d.plan > 0 ? ((d.leave + d.abs) / d.plan * 100) : 0,
      })).sort((a: any, b: any) => b.lossPct - a.lossPct);

      let patHtml = `<div style="font-weight:800;font-size:10.5px;margin-bottom:6px;color:var(--blue);">Shift-Wise Plan vs Present &amp; Loss %</div>`;
      shList.forEach((s: any) => {
        const lp = s.plan > 0 ? ((s.leave + s.abs) / s.plan * 100) : 0;
        patHtml += `
          <div style="margin-bottom:7px;">
            <div style="display:flex;justify-content:space-between;font-size:10px;font-weight:700;">
              <span>${escHtml(s.shift)} (${s.pres}/${s.plan} Present)</span>
              <span style="color:${lp > 10 ? 'var(--red)' : 'var(--text-main)'}">Loss: ${lp.toFixed(1)}% (Abs: ${s.abs}, Lv: ${s.leave})</span>
            </div>
            <div style="height:8px;background:var(--bg-input);border:1px solid var(--border);border-radius:4px;overflow:hidden;margin-top:2px;">
              <div style="width:${Math.min(100, lp * 3)}%;height:100%;background:${lp > 10 ? '#dc2626' : '#f59e0b'};"></div>
            </div>
          </div>
        `;
      });

      patHtml += `<div style="font-weight:800;font-size:10.5px;margin:10px 0 5px 0;color:var(--purple);">Day-of-Week Loss Pattern</div><div style="display:flex;gap:6px;flex-wrap:wrap;">`;
      dowList.forEach((d: any) => {
        patHtml += `<span class="pill ${d.lossPct > 10 ? 'red' : 'blue'}" style="padding:3px 8px;font-size:9.5px;">${escHtml(d.weekday)}: ${d.lossPct.toFixed(1)}% Loss (${d.abs} Abs)</span>`;
      });
      patHtml += `</div>`;
      patBox.innerHTML = patHtml;
    }

    const allEmps = (mp.employees || []).filter((e: any) => {
      if (STATE.mf !== "ALL" && normalizeMFShortJS(e.unit) !== normalizeMFShortJS(STATE.mf) && e.unit !== STATE.mf) return false;
      if (shiftF !== "ALL" && e.primary_shift !== shiftF) return false;
      if (catF !== "ALL" && e.category !== catF) return false;
      if (STATE.mpWatchlist === "CHRONIC" && !e.is_chronic) return false;
      if (qSearch && !`${e.unit} ${e.emp_no} ${e.name} ${e.category} ${e.primary_shift}`.toLowerCase().includes(qSearch)) return false;
      return true;
    });

    const chronicTotalCount = (mp.employees || []).filter((e: any) => e.is_chronic && (STATE.mf === "ALL" || normalizeMFShortJS(e.unit) === normalizeMFShortJS(STATE.mf) || e.unit === STATE.mf)).length;
    setEl("mp-kpi-chronic-cnt", `${chronicTotalCount} Flagged`);

    tbWl.innerHTML = "";
    if (allEmps.length === 0) {
      tbWl.innerHTML = `<tr><td colspan="12" class="center" style="padding:18px;color:var(--text-muted)">
        ${STATE.mpWatchlist === "CHRONIC" ? "No employees with >= 3 consecutive or >= 3 total unplanned absences." : "No employees match the selected filters."}
      </td></tr>`;
    } else {
      allEmps.forEach((e: any) => {
        const empKey = `${e.unit}::${e.emp_no}`;
        const savedAct = MANPOWER_ACTIONS[empKey] || { hr_status: "", supervisor_action: "" };
        const flagBadge = e.is_chronic ? `<span class="pill red" style="margin-left:4px;">CHRONIC</span>` : "";
        tbWl.innerHTML += `
          <tr ${e.is_chronic ? 'style="background:rgba(239,68,68,0.08);"' : ""}>
            <td style="font-weight:800">${escHtml(e.unit)}</td>
            <td style="font-weight:800;color:var(--blue)">${escHtml(e.emp_no)}</td>
            <td style="font-weight:700">${escHtml(e.name)} ${flagBadge}</td>
            <td>${escHtml(e.category)}</td>
            <td>${escHtml(e.primary_shift)}</td>
            <td class="num" style="color:var(--green);font-weight:800">${e.present_days}</td>
            <td class="num" style="color:var(--amber);font-weight:700">${e.leave_days}</td>
            <td class="num" style="color:var(--red);font-weight:800">${e.absent_days}</td>
            <td class="num" style="font-weight:900;color:${e.max_consec_absent >= 3 ? 'var(--red)' : 'var(--text-main)'}">${e.max_consec_absent} d</td>
            <td class="wrap-cell" style="font-size:10px;">${escHtml(e.absent_dates)}</td>
            <td><input type="text" class="search-inp" style="width:140px;" value="${escHtml(savedAct.hr_status)}" placeholder="Enter HR Call / Reason..." onchange="saveManpowerEmpAction('${escHtml(empKey)}','hr_status',this.value)" /></td>
            <td><input type="text" class="search-inp" style="width:140px;" value="${escHtml(savedAct.supervisor_action)}" placeholder="Supervisor Action..." onchange="saveManpowerEmpAction('${escHtml(empKey)}','supervisor_action',this.value)" /></td>
          </tr>
        `;
      });
    }
  }

  function renderCRMTab() {
    const crm = DATA?.crm;
    const th = document.getElementById("th-crm-rollover");
    const tb = document.getElementById("tb-crm-rollover");
    const tf = document.getElementById("tf-crm-rollover");
    if (!th || !tb || !tf) return;

    const autoBar = document.getElementById("crm-auto-status");
    if (autoBar) {
      const rm = crm?.rollover_meta;
      if (rm && rm.decision_note) {
        const triggerLabel =
          rm.trigger_source === "AUTO_MB51_UPLOAD"
            ? "Auto-run on MB51 upload"
            : rm.trigger_source === "AUTO_MB51_SAVE"
              ? "Auto-run on MB51 save"
              : rm.trigger_source === "AUTO_CALENDAR_UPDATE"
                ? "Auto-run on Calendar update"
                : rm.trigger_source === "AUTO_CRM_UPLOAD"
                  ? "Auto-run on CRM upload"
                  : rm.trigger_source === "AUTO_PLAN_UPDATE"
                    ? "Auto-run on Plan update"
                    : rm.trigger_source === "MANUAL"
                      ? "Manual run"
                      : "System check";
        const badgeColor = rm.rolled_over ? "#0f766e" : "#475569";
        const bgColor = rm.rolled_over ? "#f0fdfa" : "#f8fafc";
        const bdrColor = rm.rolled_over ? "#99f6e4" : "#cbd5e1";
        autoBar.style.display = "block";
        autoBar.style.background = bgColor;
        autoBar.style.borderColor = bdrColor;
        autoBar.style.color = badgeColor;
        const ts = rm.updated_at ? ` • Last updated ${String(rm.updated_at).replace("T", " ").slice(0, 16)}` : "";
        autoBar.innerHTML = `<span style="font-weight:800;text-transform:uppercase;letter-spacing:.3px;margin-right:6px;">${rm.rolled_over ? "Rollover Active" : "Week 1 Active"}:</span>${escHtml(rm.decision_note)} <span style="opacity:.8;margin-left:6px;">(${escHtml(triggerLabel)}${escHtml(ts)})</span>`;
      } else {
        autoBar.style.display = "none";
      }
    }

    if (!crm || !crm.available || !crm.rows || crm.rows.length === 0) {
      th.innerHTML = "";
      tb.innerHTML = `<tr><td colspan="12" class="center" style="padding:20px;color:var(--text-muted)">CRM.xlsx not found in Input folder or no Plan rows detected.</td></tr>`;
      tf.innerHTML = "";
      return;
    }

    const weeks = crm.weeks || [];
    const lineF = (document.getElementById("sel-crm-line") as HTMLSelectElement | null)?.value || "ALL";
    const q = ((document.getElementById("inp-crm-search") as HTMLInputElement | null)?.value || "").trim().toLowerCase();

    const rows = crm.rows.filter((r: any) => {
      if (!matchesMFAndLine(r.mf, r.line)) return false;
      if (lineF !== "ALL" && r.line !== lineF) return false;
      if (q && !`${r.line} ${r.part} ${r.desc} ${r.mf}`.toLowerCase().includes(q)) return false;
      return true;
    });

    let hdrHtml = `<tr>
      <th>Line</th>
      <th>Mini Factory</th>
      <th>Part no.</th>
      <th>Description</th>`;
    weeks.forEach((w: any) => {
      const wNo = w.week_no;
      if (wNo === 1) {
        hdrHtml += `<th class="num" title="${w.range}">WK01 Plan</th><th class="num">WK01 Act</th><th class="num">WK01 Delta</th>`;
      } else {
        hdrHtml += `<th class="num" title="${w.range}">WK0${wNo} Base</th><th class="num">WK0${wNo} Carry</th><th class="num" style="color:var(--blue)">WK0${wNo} Adj Plan</th><th class="num">WK0${wNo} Act</th><th class="num">WK0${wNo} Delta</th>`;
      }
    });
    hdrHtml += `<th class="num">Total Base</th><th class="num" style="color:var(--blue)">Total Adj Plan</th><th class="num">Actual TD</th><th class="num">Adj Plan Val</th></tr>`;
    th.innerHTML = hdrHtml;

    tb.innerHTML = "";
    let tBase = 0, tAdj = 0, tAct = 0, tVal = 0;

    rows.forEach((r: any) => {
      tBase += r.tot_base;
      tAdj += r.tot_adj;
      tAct += r.tot_act;
      tVal += r.tot_adj_val;

      let trHtml = `<tr>
        <td style="font-weight:700">${escHtml(r.line)}</td>
        <td>${escHtml(r.mf)}</td>
        <td style="font-weight:800;color:var(--blue)">${escHtml(r.part)}</td>
        <td>${escHtml(r.desc)}</td>`;

      weeks.forEach((w: any) => {
        const wNo = w.week_no;
        const wd = (r.weeks && r.weeks[String(wNo)]) || { base: 0, carryover: 0, adj: 0, act: null, delta: null };
        const actStr = wd.act !== null ? fmtQty(wd.act) : "--";
        const dStr = wd.delta !== null ? ((wd.delta > 0 ? "+" : "") + fmtQty(wd.delta)) : "--";
        const dColor = wd.delta === null ? "var(--text-muted)" : (wd.delta > 0 ? "var(--red)" : "var(--green)");

        if (wNo === 1) {
          trHtml += `
            <td class="num" style="font-weight:700">${fmtQty(wd.adj)}</td>
            <td class="num" style="color:var(--green);font-weight:700">${actStr}</td>
            <td class="num" style="color:${dColor};font-weight:800">${dStr}</td>`;
        } else {
          const cColor = wd.carryover > 0 ? "var(--amber)" : (wd.carryover < 0 ? "var(--green)" : "var(--text-muted)");
          trHtml += `
            <td class="num">${fmtQty(wd.base)}</td>
            <td class="num" style="color:${cColor};font-weight:700">${wd.carryover > 0 ? "+" : ""}${fmtQty(wd.carryover)}</td>
            <td class="num" style="font-weight:800;color:var(--blue)">${fmtQty(wd.adj)}</td>
            <td class="num" style="color:var(--green);font-weight:700">${actStr}</td>
            <td class="num" style="color:${dColor};font-weight:800">${dStr}</td>`;
        }
      });

      trHtml += `
        <td class="num">${fmtQty(r.tot_base)}</td>
        <td class="num" style="font-weight:900;color:var(--blue)">${fmtQty(r.tot_adj)}</td>
        <td class="num" style="font-weight:800;color:var(--green)">${fmtQty(r.tot_act)}</td>
        <td class="num" style="font-weight:800">${fmtVal(r.tot_adj_val)}</td>
      </tr>`;
      tb.innerHTML += trHtml;
    });

    const extraCols = weeks.reduce((acc: number, w: any) => acc + (w.week_no === 1 ? 3 : 5), 0);
    tf.innerHTML = `
      <tr>
        <td colspan="4">TOTAL (${rows.length} Parts)</td>
        <td colspan="${extraCols}"></td>
        <td class="num">${fmtQty(tBase)}</td>
        <td class="num" style="color:var(--blue)">${fmtQty(tAdj)}</td>
        <td class="num" style="color:var(--green)">${fmtQty(tAct)}</td>
        <td class="num">${fmtVal(tVal)}</td>
      </tr>
    `;
  }

  function renderKPIs(snap: any, rows: any[]) {
    let dayPlanQ = 0, dayPlanV = 0, dayActQ = 0, dayActV = 0;
    let cummPlanQ = 0, cummPlanV = 0, cummActQ = 0, cummActV = 0;
    let prorataQ = 0, monthPlanQ = 0;
    let curRateQ = 0, curRateV = 0, askRateQ = 0, askRateV = 0;

    rows.forEach(r => {
      dayPlanQ += r.day_plan_q;
      dayPlanV += r.day_plan_v;
      dayActQ += r.day_act_q;
      dayActV += r.day_act_v;
      cummPlanQ += r.cumm_plan_q;
      cummPlanV += r.cumm_plan_v;
      cummActQ += r.cumm_act_q;
      cummActV += r.cumm_act_v;
      prorataQ += r.prorata_q;
      monthPlanQ += r.tot_month_plan_q;
      curRateQ += r.cur_rate_q;
      curRateV += r.cur_rate_v;
      askRateQ += r.ask_rate_q;
      askRateV += r.ask_rate_v;
    });

    const dayAch = dayPlanQ > 0 ? (dayActQ / dayPlanQ * 100) : (dayActQ > 0 ? 100 : 0);
    const refCummQ = STATE.planMode === "PRORATA" ? prorataQ : cummPlanQ;
    const cummAch = refCummQ > 0 ? (cummActQ / refCummQ * 100) : (cummActQ > 0 ? 100 : 0);

    const setEl = (id: string, val: string) => {
      const el = document.getElementById(id);
      if (el) el.textContent = val;
    };
    setEl("kpi-sel-date-pill", snap.displayDate);
    setEl("kpi-day-plan-qty", fmtQty(dayPlanQ) + " Nos");
    setEl("kpi-day-plan-val", fmtVal(dayPlanV));

    setEl("kpi-day-ach-pill", dayAch.toFixed(1) + "% Date Ach");
    setEl("kpi-day-act-qty", fmtQty(dayActQ) + " Nos");
    setEl("kpi-day-act-val", fmtVal(dayActV));

    setEl("kpi-cumm-plan-qty", fmtQty(cummPlanQ) + " Nos");
    setEl("kpi-cumm-plan-val", fmtVal(cummPlanV));

    setEl("kpi-cumm-ach-pill", cummAch.toFixed(1) + "% Cumm Ach");
    setEl("kpi-cumm-act-qty", fmtQty(cummActQ) + " Nos");
    setEl("kpi-cumm-act-val", fmtVal(cummActV));

    setEl("kpi-prorata-pill", snap.prorataPct + "% Elapsed");
    setEl("kpi-prorata-qty", fmtQty(prorataQ) + " Nos");
    setEl("kpi-month-plan-qty", fmtQty(monthPlanQ) + " Nos");

    setEl("kpi-rates-qty", `${fmtQty(curRateQ)} / ${fmtQty(askRateQ)} Nos/d`);
    setEl("kpi-rates-val", `${fmtVal(curRateV)} / ${fmtVal(askRateV)} /d`);
  }
  function drawProductionComboChart(snapOpt?: any, partsOpt?: any[]) {
    const box = document.getElementById("chart-prod-combo");
    if (!box || box.clientWidth < 80 || !DATA) return;

    const snap = snapOpt || computeMetricsForSelectedDate();
    const isVal = STATE.graphUnit === "VAL";
    const parts = (partsOpt || snap.parts.filter((r: any) => matchesMFAndLine(r.mf, r.line)))
      .filter((r: any) => !isVal || !r.is_machining);

    const seriesMode = STATE.graphSeries;
    const showCumm = seriesMode === "BOTH" || seriesMode === "CUMM";
    const showDaily = seriesMode === "BOTH" || seriesMode === "DAILY";
    const planCurveMode = (document.getElementById("sel-graph-plan") as HTMLSelectElement | null)?.value || "DEMAND_PRORATA";

    const validPartSet = new Set<string>(parts.map((p: any) => p.part));
    const machPartSet = new Set<string>(parts.filter((p: any) => p.is_machining).map((p: any) => p.part));
    const priceLookup: Record<string, number> = {};
    parts.forEach((p: any) => { priceLookup[p.part] = p.unit_price; });

    const totalMonthDemand = parts.reduce((acc: number, r: any) => acc + (isVal ? r.tot_month_plan_v : r.tot_month_plan_q), 0);
    const totWorkDays = Math.max(1, snap.totWorkDays);
    const straightDailyPlan = totalMonthDemand / totWorkDays;

    const daySchedPlanMap: Record<string, number> = {};
    const dayActMap: Record<string, number> = {};
    (DATA.daily_events || []).forEach((ev: any) => {
      if (!validPartSet.has(ev.part)) return;
      const mult = isVal ? (priceLookup[ev.part] || 0) : 1;
      const rawP = STATE.targetSrc === "CRM" ? (ev.crm_plan_q || 0) : (STATE.targetSrc === "SHEET" ? (ev.sheet_plan_q || 0) : (ev.plan_q || 0));
      if (!machPartSet.has(ev.part)) {
        daySchedPlanMap[ev.date] = (daySchedPlanMap[ev.date] || 0) + rawP * mult;
      }
      dayActMap[ev.date] = (dayActMap[ev.date] || 0) + ev.act_q * mult;
    });

    const machMonthTotal = parts
      .filter((p: any) => p.is_machining)
      .reduce((acc: number, r: any) => acc + (isVal ? r.tot_month_plan_v : r.tot_month_plan_q), 0);
    const machDailyAvg = machMonthTotal / totWorkDays;

    const calAll = DATA.meta.calendar || [];
    const activeRng = getActiveDateBounds();
    const useRngFilter = STATE.dateRangePreset === "CUSTOM" || STATE.dateRangePreset === "L7D" || STATE.dateRangePreset === "L14D";
    const cal = useRngFilter
      ? calAll.filter((c: any) => (!activeRng.start || c.date >= activeRng.start) && (!activeRng.end || c.date <= activeRng.end))
      : calAll;
    if (!cal.length) {
      box.innerHTML = `<div style="padding:20px;color:var(--text-muted)">No calendar data available for the selected date range.</div>`;
      return;
    }

    let cumPlan = 0;
    let cumAct = 0;

    const days = cal.map((c: any) => {
      const isElapsed = !snap.selDate || c.date <= snap.selDate;
      const dPlanForCum = planCurveMode === "PROD_PLAN"
        ? ((daySchedPlanMap[c.date] || 0) + (c.is_working ? machDailyAvg : 0))
        : (c.is_working ? straightDailyPlan : 0);
      const dAct = isElapsed ? (dayActMap[c.date] || 0) : 0;

      cumPlan += dPlanForCum;
      if (isElapsed) cumAct += dAct;

      return {
        date: c.date,
        short_date: c.short_date,
        display_date: c.display,
        is_elapsed: isElapsed,
        day_act: dAct,
        cum_plan: cumPlan,
        cum_act: isElapsed ? cumAct : null,
      };
    });

    const targetAsOfSel = days.find((d: any) => d.date === snap.selDate)?.cum_plan || cumPlan;
    const actualAsOfSel = cumAct;

    const w = box.clientWidth - 12;
    const h = box.clientHeight - 12;
    const padL = 62, padR = 58, padT = 38, padB = 56;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(80, h - padT - padB);

    const divUnit = !isVal ? 1 : (STATE.scale === "M" ? 1e6 : (STATE.scale === "CR" ? 1e7 : (STATE.scale === "L" ? 1e5 : 1)));

    const maxCumData = Math.max(0, ...days.map((d: any) => Math.max(d.cum_plan, d.cum_act || 0) / divUnit));
    const maxDailyData = Math.max(0, straightDailyPlan / divUnit, ...days.map((d: any) => d.day_act / divUnit));
    const rawMaxCumDisp = maxCumData > 0 ? maxCumData * 1.1 : 5;
    const rawMaxDailyDisp = maxDailyData > 0 ? maxDailyData * 1.15 : 5;

    const niceCum = computeNiceAxis(rawMaxCumDisp, 5, false);
    const niceDaily = computeNiceAxis(rawMaxDailyDisp, 5, false);

    const leftAxisDispMax = showCumm ? niceCum.axisMax : niceDaily.axisMax;
    const rightAxisDispMax = showDaily ? niceDaily.axisMax : niceCum.axisMax;
    const leftStep = showCumm ? niceCum.step : niceDaily.step;
    const rightStep = showDaily ? niceDaily.step : niceCum.step;

    const leftAxisRawMax = leftAxisDispMax * divUnit;
    const rightAxisRawMax = rightAxisDispMax * divUnit;

    const fmtLabel = (v: number) => isVal ? fmtValShort(v) : fmtQty(v);
    const stepX = plotW / days.length;
    const barW = Math.min(20, Math.max(6, stepX * 0.56));

    let svg = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`;

    for (let i = 0; i <= 5; i++) {
      const y = padT + plotH - (plotH * i / 5);
      const vL = leftStep * i;
      const vR = rightStep * i;
      svg += `<line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="var(--border)" stroke-dasharray="2,2"/>`;
      svg += `<text x="${padL - 6}" y="${y + 3}" text-anchor="end" fill="var(--text-muted)" font-size="9.5" font-weight="600">${fmtAxisTick(vL, leftStep)}</text>`;
      if (showDaily) {
        svg += `<text x="${w - padR + 6}" y="${y + 3}" text-anchor="start" fill="var(--text-muted)" font-size="9.5" font-weight="600">${fmtAxisTick(vR, rightStep)}</text>`;
      }
    }

    const miniX = padL + 12;
    const miniY = padT + 4;
    const miniMax = Math.max(1, targetAsOfSel, actualAsOfSel);
    const miniBarMaxW = 145;
    const wPlanMini = (targetAsOfSel / miniMax) * miniBarMaxW;
    const wActMini = (actualAsOfSel / miniMax) * miniBarMaxW;

    svg += `
      <rect x="${miniX}" y="${miniY}" width="198" height="54" fill="var(--bg-panel)" stroke="var(--border)" rx="3"/>
      <rect x="${miniX + 8}" y="${miniY + 10}" width="${Math.max(4, wPlanMini)}" height="12" fill="#17365d" rx="1"/>
      <text x="${miniX + 12 + Math.max(4, wPlanMini) / 2}" y="${miniY + 19}" text-anchor="middle" fill="#fff" font-size="9" font-weight="800">${fmtLabel(targetAsOfSel)}</text>
      <rect x="${miniX + 8}" y="${miniY + 25}" width="${Math.max(4, wActMini)}" height="12" fill="#2563eb" rx="1"/>
      <text x="${miniX + 12 + Math.max(4, wActMini) / 2}" y="${miniY + 34}" text-anchor="middle" fill="#fff" font-size="9" font-weight="800">${fmtLabel(actualAsOfSel)}</text>
      <text x="${miniX + 8}" y="${miniY + 48}" fill="var(--text-muted)" font-size="8.5" font-weight="700">Navy: Cumm Plan | Blue: Cumm Actual</text>
    `;

    const callW = 230;
    const callX = padL + (plotW / 2) - (callW / 2);
    const callValStr = isVal ? `${fmtValShort(straightDailyPlan)} ${scaleUnitLabel()}/day` : `${fmtQty(straightDailyPlan)} Nos/day`;
    svg += `
      <rect x="${callX}" y="4" width="${callW}" height="28" fill="var(--bg-card)" stroke="#ea580c" stroke-width="1.2" rx="3"/>
      <text x="${callX + callW / 2}" y="16" text-anchor="middle" fill="#dc2626" font-size="10" font-weight="800">Daily Plan (Straight Line)</text>
      <text x="${callX + callW / 2}" y="28" text-anchor="middle" fill="#dc2626" font-size="10.5" font-weight="900">${callValStr}</text>
    `;

    if (showDaily) {
      const dailyAxisRawMax = showCumm ? rightAxisRawMax : leftAxisRawMax;
      days.forEach((d: any, idx: number) => {
        const cx = padL + idx * stepX + stepX / 2;
        if (d.is_elapsed && d.day_act > 0) {
          const hA = Math.min(plotH, (d.day_act / dailyAxisRawMax) * plotH);
          const yA = padT + plotH - hA;
          svg += `<rect x="${cx - barW / 2}" y="${yA}" width="${barW}" height="${hA}" fill="#bae6fd" stroke="#38bdf8" stroke-width="1.1" rx="2" style="cursor:pointer" onclick="selectDateFromChart('${d.date}')">
            <title>${d.display_date} | Daily Actual: ${isVal ? fmtVal(d.day_act) : fmtQty(d.day_act)}</title>
          </rect>`;
          svg += `<text x="${cx}" y="${Math.max(padT + 10, yA - 3)}" text-anchor="middle" fill="#0369a1" font-size="8.5" font-weight="800">${fmtLabel(d.day_act)}</text>`;
        }
      });

      const yStraight = padT + plotH - Math.min(plotH, (straightDailyPlan / dailyAxisRawMax) * plotH);
      svg += `<line x1="${padL}" y1="${yStraight}" x2="${w - padR}" y2="${yStraight}" stroke="#ea580c" stroke-width="2.4"/>`;
      days.forEach((d: any, idx: number) => {
        const cx = padL + idx * stepX + stepX / 2;
        svg += `<circle cx="${cx}" cy="${yStraight}" r="2.6" fill="#ea580c">
          <title>${d.display_date} | Daily Plan: ${isVal ? fmtVal(straightDailyPlan) : fmtQty(straightDailyPlan)}</title>
        </circle>`;
      });
    }

    days.forEach((d: any, idx: number) => {
      const cx = padL + idx * stepX + stepX / 2;
      const isSel = d.date === snap.selDate;
      svg += `<text x="${cx}" y="${padT + plotH + 12}" text-anchor="end" transform="rotate(-38 ${cx} ${padT + plotH + 12})" fill="${isSel ? '#2563eb' : 'var(--text-muted)'}" font-size="9" font-weight="${isSel ? '900' : '600'}" style="cursor:pointer" onclick="selectDateFromChart('${d.date}')">${d.short_date}</text>`;
    });

    if (showCumm) {
      const planPts = days.map((d: any, idx: number) => {
        const cx = padL + idx * stepX + stepX / 2;
        const py = padT + plotH - Math.min(plotH, (d.cum_plan / leftAxisRawMax) * plotH);
        return { x: cx, y: py, val: d.cum_plan, disp: d.display_date, date: d.date };
      });

      svg += `<polyline fill="none" stroke="#17365d" stroke-width="2.5" points="${planPts.map((p: any) => `${p.x},${p.y}`).join(" ")}"/>`;
      planPts.forEach((p: any) => {
        svg += `<circle cx="${p.x}" cy="${p.y}" r="3.4" fill="#facc15" stroke="#17365d" stroke-width="1.4" style="cursor:pointer" onclick="selectDateFromChart('${p.date}')">
          <title>${p.disp} | Cumm. Plan: ${isVal ? fmtVal(p.val) : fmtQty(p.val)}</title>
        </circle>`;
        if (days.length <= 32 && p.val > 0) {
          svg += `<text x="${p.x}" y="${Math.max(padT + 9, p.y - 7)}" text-anchor="middle" fill="var(--text-main)" font-size="8.5" font-weight="700">${fmtLabel(p.val)}</text>`;
        }
      });

      const actPts = days
        .map((d: any, idx: number) => {
          if (!d.is_elapsed || d.cum_act === null) return null;
          const cx = padL + idx * stepX + stepX / 2;
          const py = padT + plotH - Math.min(plotH, (d.cum_act / leftAxisRawMax) * plotH);
          return { x: cx, y: py, val: d.cum_act, disp: d.display_date, date: d.date };
        })
        .filter(Boolean);

      if (actPts.length > 0) {
        svg += `<polyline fill="none" stroke="#2563eb" stroke-width="2.8" points="${actPts.map((p: any) => `${p.x},${p.y}`).join(" ")}"/>`;
        actPts.forEach((p: any) => {
          svg += `<circle cx="${p.x}" cy="${p.y}" r="3.6" fill="#ffffff" stroke="#2563eb" stroke-width="1.8" style="cursor:pointer" onclick="selectDateFromChart('${p.date}')">
            <title>${p.disp} | Cumm. Actual: ${isVal ? fmtVal(p.val) : fmtQty(p.val)}</title>
          </circle>`;
          if (p.val > 0) {
            svg += `<text x="${p.x}" y="${Math.min(padT + plotH - 4, p.y + 13)}" text-anchor="middle" fill="#2563eb" font-size="8.5" font-weight="900">${fmtLabel(p.val)}</text>`;
          }
        });
      }
    }

    const legY = h - 8;
    let lx = padL + plotW * 0.1;
    if (showCumm) {
      svg += `
        <line x1="${lx}" y1="${legY - 4}" x2="${lx + 22}" y2="${legY - 4}" stroke="#17365d" stroke-width="2.5"/>
        <circle cx="${lx + 11}" cy="${legY - 4}" r="3.2" fill="#facc15" stroke="#17365d" stroke-width="1.3"/>
        <text x="${lx + 27}" y="${legY - 1}" fill="var(--text-main)" font-size="10.5" font-weight="800">Cumm. Plan (Line)</text>
      `;
      lx += 145;
      svg += `
        <line x1="${lx}" y1="${legY - 4}" x2="${lx + 22}" y2="${legY - 4}" stroke="#2563eb" stroke-width="2.8"/>
        <circle cx="${lx + 11}" cy="${legY - 4}" r="3.2" fill="#ffffff" stroke="#2563eb" stroke-width="1.6"/>
        <text x="${lx + 27}" y="${legY - 1}" fill="var(--text-main)" font-size="10.5" font-weight="800">Cumm. Actual (Line)</text>
      `;
      lx += 155;
    }
    if (showDaily) {
      svg += `
        <line x1="${lx}" y1="${legY - 4}" x2="${lx + 22}" y2="${legY - 4}" stroke="#ea580c" stroke-width="2.4"/>
        <circle cx="${lx + 11}" cy="${legY - 4}" r="2.8" fill="#ea580c"/>
        <text x="${lx + 27}" y="${legY - 1}" fill="var(--text-main)" font-size="10.5" font-weight="800">Daily Plan (Straight Line)</text>
      `;
      lx += 175;
      svg += `
        <rect x="${lx}" y="${legY - 9}" width="14" height="9" fill="#bae6fd" stroke="#38bdf8" stroke-width="1" rx="1.5"/>
        <text x="${lx + 19}" y="${legY - 1}" fill="var(--text-main)" font-size="10.5" font-weight="800">Daily Actual (Bar)</text>
      `;
    }

    svg += `</svg>`;
    box.innerHTML = svg;
  }

  function selectDateFromChart(dateStr: string) {
    const sel = document.getElementById("sel-top-date") as HTMLSelectElement | null;
    if (sel) sel.value = dateStr;
    STATE.selectedDate = dateStr;
    renderAll();
  }

  function renderExecIIHalves(_snap: any, filteredParts: any[]) {
    const q = ((document.getElementById("inp-qty-search") as HTMLInputElement | null)?.value || "").trim().toLowerCase();
    const showProrata = STATE.planMode === "BOTH" || STATE.planMode === "PRORATA";
    const map: Record<string, any> = {};

    filteredParts.forEach(r => {
      if (q && !r.mf.toLowerCase().includes(q)) return;
      if (!map[r.mf]) {
        map[r.mf] = {
          mf: r.mf,
          is_machining: r.is_machining,
          tot_month_plan_q: 0, tot_month_plan_v: 0,
          day_plan_q: 0, day_plan_v: 0,
          day_act_q: 0, day_act_v: 0,
          cumm_plan_q: 0, cumm_plan_v: 0,
          prorata_q: 0, prorata_v: 0,
          cumm_act_q: 0, cumm_act_v: 0,
          delta_day_q: 0, delta_day_v: 0,
          delta_cumm_q: 0, delta_cumm_v: 0,
          cur_rate_q: 0, cur_rate_v: 0,
          ask_rate_q: 0, ask_rate_v: 0,
        };
      }
      const g = map[r.mf];
      g.tot_month_plan_q += r.tot_month_plan_q;
      g.tot_month_plan_v += r.tot_month_plan_v;
      g.day_plan_q += r.day_plan_q;
      g.day_plan_v += r.day_plan_v;
      g.day_act_q += r.day_act_q;
      g.day_act_v += r.day_act_v;
      g.cumm_plan_q += r.cumm_plan_q;
      g.cumm_plan_v += r.cumm_plan_v;
      g.prorata_q += r.prorata_q;
      g.prorata_v += r.prorata_v;
      g.cumm_act_q += r.cumm_act_q;
      g.cumm_act_v += r.cumm_act_v;
      g.delta_day_q += r.delta_day_q;
      g.delta_day_v += r.delta_day_v;
      g.delta_cumm_q += r.delta_cumm_q;
      g.delta_cumm_v += r.delta_cumm_v;
      g.cur_rate_q += r.cur_rate_q;
      g.cur_rate_v += r.cur_rate_v;
      g.ask_rate_q += r.ask_rate_q;
      g.ask_rate_v += r.ask_rate_v;
    });

    const baseList = Object.values(map).map((g: any) => {
      const refQ = (STATE.planMode === "PRORATA" || g.is_machining) ? g.prorata_q : g.cumm_plan_q;
      const refV = (STATE.planMode === "PRORATA" || g.is_machining) ? g.prorata_v : g.cumm_plan_v;
      g.ach_q_pct = refQ > 0 ? (g.cumm_act_q / refQ * 100) : (g.cumm_act_q > 0 ? 100 : 0);
      g.ach_v_pct = refV > 0 ? (g.cumm_act_v / refV * 100) : (g.cumm_act_v > 0 ? 100 : 0);
      return g;
    });

    const qtyRows = sortArray(baseList, "qty");
    const thQty = document.getElementById("th-exec-qty");
    if (thQty) {
      thQty.innerHTML = `
        <tr>
          <th onclick="setSort('qty','mf')">Mini Factory ${sortIcon('qty','mf')}</th>
          <th class="num" onclick="setSort('qty','tot_month_plan_q')">Month Plan ${sortIcon('qty','tot_month_plan_q')}</th>
          <th class="num" onclick="setSort('qty','day_plan_q')">Day Plan ${sortIcon('qty','day_plan_q')}</th>
          <th class="num" onclick="setSort('qty','day_act_q')">Day Actual ${sortIcon('qty','day_act_q')}</th>
          <th class="num" onclick="setSort('qty','cumm_plan_q')">Cumm Plan ${sortIcon('qty','cumm_plan_q')}</th>
          ${showProrata ? `<th class="num" onclick="setSort('qty','prorata_q')">Prorata Plan ${sortIcon('qty','prorata_q')}</th>` : ''}
          <th class="num" onclick="setSort('qty','cumm_act_q')">Cumm Actual ${sortIcon('qty','cumm_act_q')}</th>
          <th class="num" onclick="setSort('qty','delta_cumm_q')">Cumm Delta ${sortIcon('qty','delta_cumm_q')}</th>
          <th class="num" onclick="setSort('qty','ach_q_pct')">Ach % ${sortIcon('qty','ach_q_pct')}</th>
          <th class="num" onclick="setSort('qty','cur_rate_q')">Cur Rate/d ${sortIcon('qty','cur_rate_q')}</th>
          <th class="num" onclick="setSort('qty','ask_rate_q')">Ask Rate/d ${sortIcon('qty','ask_rate_q')}</th>
        </tr>
      `;
    }

    const tbQty = document.getElementById("tb-exec-qty");
    if (tbQty) {
      tbQty.innerHTML = "";
      let tMQ = 0, tDPQ = 0, tDAQ = 0, tCPQ = 0, tPrQ = 0, tCAQ = 0, tCDQ = 0, tCRQ = 0, tARQ = 0;

      qtyRows.forEach(g => {
        tMQ += g.tot_month_plan_q;
        tDPQ += g.day_plan_q;
        tDAQ += g.day_act_q;
        tCPQ += g.cumm_plan_q;
        tPrQ += g.prorata_q;
        tCAQ += g.cumm_act_q;
        tCDQ += g.delta_cumm_q;
        tCRQ += g.cur_rate_q;
        tARQ += g.ask_rate_q;

        const tr = document.createElement("tr");
        tr.innerHTML = `
          <td><span class="clickable-cell" onclick="drillToMiniFactory('${String(g.mf ?? "").replace(/'/g, "\\'")}')">${escHtml(g.mf)}</span></td>
          <td class="num">${fmtQty(g.tot_month_plan_q)}</td>
          <td class="num" style="color:var(--blue);font-weight:700">${fmtQty(g.day_plan_q)}</td>
          <td class="num" style="color:var(--green);font-weight:800">${fmtQty(g.day_act_q)}</td>
          <td class="num">${fmtQty(g.cumm_plan_q)}</td>
          ${showProrata ? `<td class="num">${fmtQty(g.prorata_q)}</td>` : ''}
          <td class="num" style="font-weight:800">${fmtQty(g.cumm_act_q)}</td>
          <td class="num" style="color:${g.delta_cumm_q >= 0 ? 'var(--green)' : 'var(--red)'};font-weight:800">${g.delta_cumm_q >= 0 ? '+' : ''}${fmtQty(g.delta_cumm_q)}</td>
          <td class="num"><span class="pill ${getPlanActualBadgeClass(g.cumm_act_q, (STATE.planMode === 'PRORATA' || g.is_machining) ? g.prorata_q : g.cumm_plan_q)}">${g.ach_q_pct.toFixed(1)}%</span></td>
          <td class="num" style="color:var(--cyan);font-weight:700">${fmtDec(g.cur_rate_q)}</td>
          <td class="num" style="color:var(--amber);font-weight:700">${fmtDec(g.ask_rate_q)}</td>
        `;
        tbQty.appendChild(tr);
      });

      const refTotQ = STATE.planMode === "PRORATA" ? tPrQ : tCPQ;
      const totAchQ = refTotQ > 0 ? (tCAQ / refTotQ * 100) : 0;
      const tfQty = document.getElementById("tf-exec-qty");
      if (tfQty) {
        tfQty.innerHTML = `
          <tr>
            <td>TOTAL (${qtyRows.length} MF)</td>
            <td class="num">${fmtQty(tMQ)}</td>
            <td class="num">${fmtQty(tDPQ)}</td>
            <td class="num">${fmtQty(tDAQ)}</td>
            <td class="num">${fmtQty(tCPQ)}</td>
            ${showProrata ? `<td class="num">${fmtQty(tPrQ)}</td>` : ''}
            <td class="num">${fmtQty(tCAQ)}</td>
            <td class="num" style="color:${tCDQ >= 0 ? 'var(--green)' : 'var(--red)'}">${tCDQ >= 0 ? '+' : ''}${fmtQty(tCDQ)}</td>
            <td class="num">${totAchQ.toFixed(1)}%</td>
            <td class="num">${fmtDec(tCRQ)}</td>
            <td class="num">${fmtDec(tARQ)}</td>
          </tr>
        `;
      }
    }

    const valListNoMach = baseList.filter(g => !g.is_machining);
    const valRows = sortArray(valListNoMach, "val");

    const thVal = document.getElementById("th-exec-val");
    if (thVal) {
      thVal.innerHTML = `
        <tr>
          <th onclick="setSort('val','mf')">Mini Factory ${sortIcon('val','mf')}</th>
          <th class="num" onclick="setSort('val','tot_month_plan_v')">Month Val ${sortIcon('val','tot_month_plan_v')}</th>
          <th class="num" onclick="setSort('val','day_plan_v')">Day Plan Val ${sortIcon('val','day_plan_v')}</th>
          <th class="num" onclick="setSort('val','day_act_v')">Day Act Val ${sortIcon('val','day_act_v')}</th>
          <th class="num" onclick="setSort('val','cumm_plan_v')">Cumm Plan Val ${sortIcon('val','cumm_plan_v')}</th>
          ${showProrata ? `<th class="num" onclick="setSort('val','prorata_v')">Prorata Val ${sortIcon('val','prorata_v')}</th>` : ''}
          <th class="num" onclick="setSort('val','cumm_act_v')">Cumm Act Val ${sortIcon('val','cumm_act_v')}</th>
          <th class="num" onclick="setSort('val','delta_cumm_v')">Cumm Delta Val ${sortIcon('val','delta_cumm_v')}</th>
          <th class="num" onclick="setSort('val','ach_v_pct')">Ach % ${sortIcon('val','ach_v_pct')}</th>
          <th class="num" onclick="setSort('val','cur_rate_v')">Cur Val/d ${sortIcon('val','cur_rate_v')}</th>
          <th class="num" onclick="setSort('val','ask_rate_v')">Ask Val/d ${sortIcon('val','ask_rate_v')}</th>
        </tr>
      `;
    }

    const tbVal = document.getElementById("tb-exec-val");
    if (tbVal) {
      tbVal.innerHTML = "";
      let tMV = 0, tDPV = 0, tDAV = 0, tCPV = 0, tPrV = 0, tCAV = 0, tCDV = 0, tCRV = 0, tARV = 0;

      valRows.forEach(g => {
        tMV += g.tot_month_plan_v;
        tDPV += g.day_plan_v;
        tDAV += g.day_act_v;
        tCPV += g.cumm_plan_v;
        tPrV += g.prorata_v;
        tCAV += g.cumm_act_v;
        tCDV += g.delta_cumm_v;
        tCRV += g.cur_rate_v;
        tARV += g.ask_rate_v;

        const tr = document.createElement("tr");
        tr.innerHTML = `
          <td><span class="clickable-cell" onclick="drillToMiniFactory('${String(g.mf ?? "").replace(/'/g, "\\'")}')">${escHtml(g.mf)}</span></td>
          <td class="num">${fmtVal(g.tot_month_plan_v)}</td>
          <td class="num" style="color:var(--blue);font-weight:700">${fmtVal(g.day_plan_v)}</td>
          <td class="num" style="color:var(--green);font-weight:800">${fmtVal(g.day_act_v)}</td>
          <td class="num">${fmtVal(g.cumm_plan_v)}</td>
          ${showProrata ? `<td class="num">${fmtVal(g.prorata_v)}</td>` : ''}
          <td class="num" style="font-weight:800">${fmtVal(g.cumm_act_v)}</td>
          <td class="num" style="color:${g.delta_cumm_v >= 0 ? 'var(--green)' : 'var(--red)'};font-weight:800">${g.delta_cumm_v >= 0 ? '+' : ''}${fmtVal(g.delta_cumm_v)}</td>
          <td class="num"><span class="pill ${getPlanActualBadgeClass(g.cumm_act_v, STATE.planMode === 'PRORATA' ? g.prorata_v : g.cumm_plan_v)}">${g.ach_v_pct.toFixed(1)}%</span></td>
          <td class="num" style="color:var(--cyan);font-weight:700">${fmtVal(g.cur_rate_v)}</td>
          <td class="num" style="color:var(--amber);font-weight:700">${fmtVal(g.ask_rate_v)}</td>
        `;
        tbVal.appendChild(tr);
      });

      const refTotV = STATE.planMode === "PRORATA" ? tPrV : tCPV;
      const totAchV = refTotV > 0 ? (tCAV / refTotV * 100) : 0;
      const tfVal = document.getElementById("tf-exec-val");
      if (tfVal) {
        tfVal.innerHTML = `
          <tr>
            <td>TOTAL (${valRows.length} MF)</td>
            <td class="num">${fmtVal(tMV)}</td>
            <td class="num">${fmtVal(tDPV)}</td>
            <td class="num">${fmtVal(tDAV)}</td>
            <td class="num">${fmtVal(tCPV)}</td>
            ${showProrata ? `<td class="num">${fmtVal(tPrV)}</td>` : ''}
            <td class="num">${fmtVal(tCAV)}</td>
            <td class="num" style="color:${tCDV >= 0 ? 'var(--green)' : 'var(--red)'}">${tCDV >= 0 ? '+' : ''}${fmtVal(tCDV)}</td>
            <td class="num">${totAchV.toFixed(1)}%</td>
            <td class="num">${fmtVal(tCRV)}</td>
            <td class="num">${fmtVal(tARV)}</td>
          </tr>
        `;
      }
    }

    const tb4mStrip = document.getElementById("tb-exec-4m-strip");
    if (tb4mStrip) {
      tb4mStrip.innerHTML = "";
      qtyRows.forEach(g => {
        const mfDevs = DEV_LIST.filter(d =>
          d["Mini Factory"] === g.mf &&
          (!d["Product Number"] || d["Product Number"] === "ALL" || d["Level"] === "MF") &&
          matches4MStatusFilter(d)
        );
        const mfKey = `MF::${g.mf}::ALL`;

        if (mfDevs.length === 0) {
          const tr = document.createElement("tr");
          tr.innerHTML = `
            <td style="font-weight:800">${escHtml(g.mf)}</td>
            <td class="num" style="color:${g.delta_day_q >= 0 ? 'var(--green)' : 'var(--red)'};font-weight:700">${g.delta_day_q >= 0 ? '+' : ''}${fmtQty(g.delta_day_q)}</td>
            <td class="num" style="color:${g.delta_cumm_q >= 0 ? 'var(--green)' : 'var(--red)'};font-weight:800">${g.delta_cumm_q >= 0 ? '+' : ''}${fmtQty(g.delta_cumm_q)}</td>
            <td class="num" style="color:${g.delta_cumm_v >= 0 ? 'var(--green)' : 'var(--red)'};font-weight:800">${g.is_machining ? '--' : ((g.delta_cumm_v >= 0 ? '+' : '') + fmtVal(g.delta_cumm_v))}</td>
            <td class="center">--</td>
            <td class="wrap-cell" style="color:var(--text-muted)">--</td>
            <td class="wrap-cell" style="color:var(--text-muted)">--</td>
            <td>--</td>
            <td>--</td>
            <td class="center">--</td>
            <td class="center">--</td>
            <td class="center">
              <button class="btn-log" onclick="openNew4MModal('${String(mfKey ?? "").replace(/'/g, "\\'")}', 'MF', '${String(g.mf ?? "").replace(/'/g, "\\'")}', 'ALL', 'Mini Factory Summary')">+ Add 4M</button>
            </td>
          `;
          tb4mStrip.appendChild(tr);
        } else {
          mfDevs.forEach((dev, idx) => {
            const m4Badge = dev["4M Category"]
              ? `<span class="m4-badge m4-${escHtml(dev["4M Category"])}">${escHtml(dev["4M Category"])}</span>`
              : `--`;
            const recBadge = dev["Recoverable"] === "Yes"
              ? `<span class="rec-yes">Yes</span>`
              : (dev["Recoverable"] === "No" ? `<span class="rec-no">No</span>` : `--`);
            const escVal = dev["Escalation"] && dev["Escalation"] !== "None"
              ? `<span class="esc-badge">${escHtml(dev["Escalation"])}</span>`
              : `<span class="esc-none">None</span>`;
            const partTag = dev["Product Number"] && dev["Product Number"] !== "ALL"
              ? `<div style="font-size:9.5px;color:var(--blue);font-weight:700">[Part: ${escHtml(dev["Product Number"])}]</div>`
              : "";

            const tr = document.createElement("tr");
            tr.innerHTML = `
              <td style="font-weight:800">${idx === 0 ? escHtml(g.mf) : `<span style="color:var(--text-muted)">↳ ${escHtml(g.mf)} (#${idx + 1})</span>`}</td>
              <td class="num" style="color:${g.delta_day_q >= 0 ? 'var(--green)' : 'var(--red)'};font-weight:700">${idx === 0 ? ((g.delta_day_q >= 0 ? '+' : '') + fmtQty(g.delta_day_q)) : ''}</td>
              <td class="num" style="color:${g.delta_cumm_q >= 0 ? 'var(--green)' : 'var(--red)'};font-weight:800">${idx === 0 ? ((g.delta_cumm_q >= 0 ? '+' : '') + fmtQty(g.delta_cumm_q)) : ''}</td>
              <td class="num" style="color:${g.delta_cumm_v >= 0 ? 'var(--green)' : 'var(--red)'};font-weight:800">${idx === 0 ? (g.is_machining ? '--' : ((g.delta_cumm_v >= 0 ? '+' : '') + fmtVal(g.delta_cumm_v))) : ''}</td>
              <td class="center">${m4Badge}</td>
              <td class="wrap-cell">${partTag}${escHtml(dev["Issues"] || "--")}</td>
              <td class="wrap-cell">${escHtml(dev["Action Taken"] || "--")}</td>
              <td>${escHtml(dev["Responsible"] || "--")}</td>
              <td style="white-space:nowrap">${format4MTargetDateCell(dev)}</td>
              <td class="center">${recBadge}</td>
              <td class="center">${escVal}</td>
              <td class="center" style="white-space:nowrap">
                <button class="btn-edit" onclick="openEdit4MModal('${escHtml(dev.Entry_ID)}')">Edit</button>
                <button class="btn-log" onclick="openNew4MModal('${String(mfKey ?? "").replace(/'/g, "\\'")}', 'MF', '${String(g.mf ?? "").replace(/'/g, "\\'")}', 'ALL', 'Mini Factory Summary')">+4M</button>
              </td>
            `;
            tb4mStrip.appendChild(tr);
          });
        }
      });
    }
  }

  const PARTS_COL_DEFS = [
    { id: "add4m", label: "4M Input (+Add 4M)" },
    { id: "mf", label: "Mini Factory" },
    { id: "part", label: "Product Number" },
    { id: "name", label: "Product Name" },
    { id: "unit_price", label: "Unit Price" },
    { id: "tot_month_plan_q", label: "Month Plan" },
    { id: "day_plan_q", label: "Day Plan" },
    { id: "day_act_q", label: "Day Actual" },
    { id: "delta_day_q", label: "Day Delta" },
    { id: "cumm_plan_q", label: "Cumm Plan" },
    { id: "prorata_q", label: "Prorata Plan" },
    { id: "cumm_act_q", label: "Cumm Actual" },
    { id: "delta_cumm_q", label: "Cumm Delta" },
    { id: "cumm_act_v", label: "Cumm Act Val" },
    { id: "delta_cumm_v", label: "Cumm Delta Val" },
    { id: "ach_cumm_pct", label: "Ach %" },
    { id: "dev_notes", label: "4M Issues & Action Plan" },
  ];

  function togglePartsColPicker(ev?: Event) {
    if (ev) ev.stopPropagation();
    const menu = document.getElementById("parts-col-picker-menu");
    const btn = document.getElementById("btn-parts-col-picker");
    if (!menu || !btn) return;
    const isOpen = menu.style.display === "block";
    if (isOpen) {
      menu.style.display = "none";
      return;
    }
    const rect = btn.getBoundingClientRect();
    menu.style.top = Math.min(window.innerHeight - 350, rect.bottom + 4) + "px";
    menu.style.left = Math.max(10, Math.min(window.innerWidth - 230, rect.left)) + "px";
    menu.innerHTML = `<div style="font-weight:900;font-size:10.5px;color:var(--blue);margin-bottom:6px;border-bottom:1px solid var(--border);padding-bottom:4px;">Select Visible Columns</div>` +
      PARTS_COL_DEFS.map(c => `
        <label style="display:flex;align-items:center;gap:6px;font-size:10.5px;padding:3px 0;cursor:pointer;user-select:none;">
          <input type="checkbox" ${STATE.partsCols[c.id] !== false ? "checked" : ""} onchange="togglePartColVis('${c.id}', this.checked)" />
          <span>${escHtml(c.label)}</span>
        </label>
      `).join("");
    menu.style.display = "block";
  }

  function togglePartColVis(colId: string, isChecked: boolean) {
    STATE.partsCols[colId] = Boolean(isChecked);
    renderAll();
  }

  document.addEventListener("click", (e: any) => {
    const menu = document.getElementById("parts-col-picker-menu");
    if (menu && menu.style.display === "block" && !menu.contains(e.target) && e.target?.id !== "btn-parts-col-picker") {
      menu.style.display = "none";
    }
  });

  function onPartDeltaSortChange(val: string) {
    const [col, dir] = String(val || "delta_day_v:desc").split(":");
    if (col && dir) {
      STATE.sort.parts = { col, dir };
      renderAll();
    }
  }

  function onPartTopNChange(val: string) {
    STATE.partTopN = val || "ALL";
    renderAll();
  }

  function matches4MStatusFilter(dev: any): boolean {
    const f = STATE.m4StatusFilter || "OPEN";
    if (f === "ALL") return true;
    const st = String(dev?.["Status"] || "Open").trim().toLowerCase();
    if (f === "CLOSED") return st === "closed";
    return st !== "closed";
  }

  function set4MStatusFilter(mode: string) {
    STATE.m4StatusFilter = mode || "OPEN";
    const s1 = document.getElementById("sel-deu-4m-status") as HTMLSelectElement | null;
    const s2 = document.getElementById("sel-exec2-4m-status") as HTMLSelectElement | null;
    if (s1) s1.value = STATE.m4StatusFilter;
    if (s2) s2.value = STATE.m4StatusFilter;
    renderAll();
  }

  function isOpen4MStatus(d: any): boolean {
    const st = String(d?.["Status"] || "Open").trim().toLowerCase();
    return st !== "closed";
  }

  function norm4MDateISO(rawVal: any): string {
    const s = String(rawVal || "").trim();
    if (!s || s === "--" || s.toLowerCase() === "nan" || s.toLowerCase() === "none") return "";
    const mIso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (mIso) {
      return `${mIso[1]}-${mIso[2].padStart(2, "0")}-${mIso[3].padStart(2, "0")}`;
    }
    const mDmy = s.match(/^(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{2,4})/);
    if (mDmy) {
      const yr = mDmy[3].length === 2 ? `20${mDmy[3]}` : mDmy[3];
      return `${yr}-${mDmy[2].padStart(2, "0")}-${mDmy[1].padStart(2, "0")}`;
    }
    return "";
  }

  function is4MForSelectedDate(d: any, selDate: string): boolean {
    const selIso = norm4MDateISO(selDate);
    if (!selIso) return true;
    const repIso = norm4MDateISO(d?.["Report_Date"] || d?.["Entry_Date"]);
    if (repIso) return repIso === selIso;
    const updIso = norm4MDateISO(d?.["Updated At"]);
    if (updIso) return updIso === selIso;
    const tgtIso = norm4MDateISO(d?.["Target Date"]);
    if (tgtIso) return tgtIso === selIso;
    return false;
  }

  function openProductOpen4MHistoryPopout(partKey: string, mfName: string, partNo: string, partName: string) {
    const openItems = (DEV_LIST || []).filter((d: any) => {
      if (!isOpen4MStatus(d)) return false;
      const matchKey = (partKey && d.Key === partKey) ||
        (partNo && String(d["Product Number"] || "").trim() === String(partNo).trim());
      return matchKey;
    });

    STATE.popoutCtx = null;
    const titleLabel = `Open 4M History — ${partNo} (${partName || mfName})`;
    const titleEl = document.getElementById("popout-win-title");
    if (titleEl) titleEl.textContent = titleLabel;
    const searchEl = document.getElementById("inp-popout-search") as HTMLInputElement | null;
    if (searchEl) searchEl.value = "";

    const rowsHtml = openItems.map((d: any, i: number) => {
      const dtLbl = d["Report_Date"] || d["Entry_Date"] || (d["Updated At"] ? String(d["Updated At"]).slice(0, 10) : (d["Target Date"] || "--"));
      const escBadge = d["Escalation"] && d["Escalation"] !== "None"
        ? `<span class="esc-badge">${escHtml(d["Escalation"])}</span>`
        : `<span class="esc-none">None</span>`;
      const recBadge = d["Recoverable"] === "Yes"
        ? `<span class="rec-yes">Yes</span>`
        : (d["Recoverable"] === "No" ? `<span class="rec-no">No</span>` : `--`);
      return `
        <tr>
          <td class="center">${i + 1}</td>
          <td style="font-weight:800;white-space:nowrap">${escHtml(dtLbl)}</td>
          <td>${escHtml(d["Mini Factory"] || mfName)}</td>
          <td class="center"><span class="m4-badge m4-${escHtml(d["4M Category"] || "Machine")}">${escHtml(d["4M Category"] || "--")}</span></td>
          <td class="wrap-cell">${escHtml(d["Issues"] || "--")}</td>
          <td class="wrap-cell">${escHtml(d["Action Taken"] || "--")}</td>
          <td>${escHtml(d["Responsible"] || "--")}</td>
          <td style="white-space:nowrap">${escHtml(d["Target Date"] || "--")}</td>
          <td class="center">${recBadge}</td>
          <td class="center">${escBadge}</td>
          <td class="center"><span class="pill amber">${escHtml(d["Status"] || "Open")}</span></td>
          <td class="center"><button class="btn-edit" onclick="closeTablePopout();openEdit4MModal('${escHtml(d.Entry_ID)}')">Edit</button></td>
        </tr>
      `;
    }).join("");

    const bodyEl = document.getElementById("popout-win-body");
    if (bodyEl) {
      bodyEl.innerHTML = `
        <table class="data-grid" id="tbl-popout-active">
          <thead>
            <tr>
              <th class="center" style="width:42px;">#</th>
              <th>Logged / Ref Date</th>
              <th>Mini Factory</th>
              <th class="center">4M Category</th>
              <th>Issues</th>
              <th>Action Taken</th>
              <th>Responsible</th>
              <th>Target Date</th>
              <th class="center">Recoverable?</th>
              <th class="center">Escalation</th>
              <th class="center">Status</th>
              <th class="center">Action</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml || `<tr><td colspan="12" class="center" style="padding:18px;color:var(--text-muted)">No Open 4M history items found for product ${escHtml(partNo)}.</td></tr>`}
          </tbody>
        </table>
      `;
    }
    const csvBtn = document.getElementById("btn-popout-csv");
    if (csvBtn) {
      csvBtn.onclick = () => exportTableCSV("tbl-popout-active", `Open_4M_History_${partNo || "Product"}.csv`);
    }
    document.getElementById("modal-popout")?.classList.add("open");
  }

  function renderPartsTable(snap: any, filteredParts: any[]) {
    const q = ((document.getElementById("inp-part-search") as HTMLInputElement | null)?.value || "").trim().toLowerCase();
    const showProrata = STATE.planMode === "BOTH" || STATE.planMode === "PRORATA";
    const cv = STATE.partsCols || {};
    const isVis = (id: string) => cv[id] !== false && (id !== "prorata_q" || showProrata);

    const hdrTitle = document.getElementById("parts-hdr-title");
    if (hdrTitle) {
      const modeLbl = STATE.partFilter === "DAY_ACT" ? "Selected Day Active (>1)" : (STATE.partFilter === "MTD" ? "MTD Active (>1)" : "All Products");
      hdrTitle.textContent = `Product-Wise Day & Cumulative Plan vs Actual (${snap.displayDate}) — ${STATE.mf === "ALL" ? "All Mini Factories" : STATE.mf} [${modeLbl}]`;
    }

    let rows = filteredParts.filter(r => {
      if (STATE.partFilter === "DAY_ACT" && r.day_plan_q <= 1 && r.day_act_q <= 1) return false;
      if (STATE.partFilter === "MTD" && r.cumm_plan_q <= 1 && r.cumm_act_q <= 1) return false;
      if (STATE.partFilter === "GAP" && r.delta_cumm_q >= 0) return false;
      if (STATE.partFilter === "LOGGED" && (!r.devs || r.devs.length === 0)) return false;
      if (q) {
        const devText = (r.devs || []).map((d: any) => `${d.Issues} ${d["Action Taken"]} ${d.Responsible} ${d.Escalation}`).join(" ");
        const hay = `${r.mf} ${r.part} ${r.name} ${devText}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    rows = sortArray(rows, "parts");
    if (STATE.partTopN && STATE.partTopN !== "ALL") {
      const nLim = parseInt(STATE.partTopN, 10);
      if (!isNaN(nLim) && nLim > 0) rows = rows.slice(0, nLim);
    }

    const thParts = document.getElementById("th-parts");
    if (thParts) {
      let thHtml = "<tr>";
      if (isVis("add4m")) thHtml += `<th class="center">4M Input</th>`;
      if (isVis("mf")) thHtml += `<th onclick="setSort('parts','mf')">Mini Factory ${sortIcon('parts','mf')}</th>`;
      if (isVis("part")) thHtml += `<th onclick="setSort('parts','part')">Product Number ${sortIcon('parts','part')}</th>`;
      if (isVis("name")) thHtml += `<th onclick="setSort('parts','name')">Product Name ${sortIcon('parts','name')}</th>`;
      if (isVis("unit_price")) thHtml += `<th class="num" onclick="setSort('parts','unit_price')">Unit Price ${sortIcon('parts','unit_price')}</th>`;
      if (isVis("tot_month_plan_q")) thHtml += `<th class="num" onclick="setSort('parts','tot_month_plan_q')">Month Plan ${sortIcon('parts','tot_month_plan_q')}</th>`;
      if (isVis("day_plan_q")) thHtml += `<th class="num" onclick="setSort('parts','day_plan_q')">Day Plan ${sortIcon('parts','day_plan_q')}</th>`;
      if (isVis("day_act_q")) thHtml += `<th class="num" onclick="setSort('parts','day_act_q')">Day Actual ${sortIcon('parts','day_act_q')}</th>`;
      if (isVis("delta_day_q")) thHtml += `<th class="num" onclick="setSort('parts','delta_day_q')">Day Delta ${sortIcon('parts','delta_day_q')}</th>`;
      if (isVis("cumm_plan_q")) thHtml += `<th class="num" onclick="setSort('parts','cumm_plan_q')">Cumm Plan ${sortIcon('parts','cumm_plan_q')}</th>`;
      if (isVis("prorata_q")) thHtml += `<th class="num" onclick="setSort('parts','prorata_q')">Prorata Plan ${sortIcon('parts','prorata_q')}</th>`;
      if (isVis("cumm_act_q")) thHtml += `<th class="num" onclick="setSort('parts','cumm_act_q')">Cumm Actual ${sortIcon('parts','cumm_act_q')}</th>`;
      if (isVis("delta_cumm_q")) thHtml += `<th class="num" onclick="setSort('parts','delta_cumm_q')">Cumm Delta ${sortIcon('parts','delta_cumm_q')}</th>`;
      if (isVis("cumm_act_v")) thHtml += `<th class="num" onclick="setSort('parts','cumm_act_v')">Cumm Act Val ${sortIcon('parts','cumm_act_v')}</th>`;
      if (isVis("delta_cumm_v")) thHtml += `<th class="num" onclick="setSort('parts','delta_cumm_v')">Cumm Delta Val ${sortIcon('parts','delta_cumm_v')}</th>`;
      if (isVis("ach_cumm_pct")) thHtml += `<th class="num" onclick="setSort('parts','ach_cumm_pct')">Ach % ${sortIcon('parts','ach_cumm_pct')}</th>`;
      if (isVis("dev_notes")) thHtml += `<th>4M Issues, Action Plan &amp; Escalation</th>`;
      thHtml += "</tr>";
      thParts.innerHTML = thHtml;
    }

    const tbody = document.getElementById("tb-parts");
    if (!tbody) return;
    tbody.innerHTML = "";
    let tMQ = 0, tDPQ = 0, tDAQ = 0, tDDQ = 0, tCPQ = 0, tPrQ = 0, tCAQ = 0, tCDQ = 0, tCAV = 0, tCDV = 0;

    if (rows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="17" class="center" style="padding:18px;color:var(--text-muted)">No products match the active filter (${STATE.partFilter === "DAY_ACT" ? "Selected Day Plan/Actual > 1" : "current filter"}). Switch to <strong>MTD Active (&gt;1)</strong> or <strong>All Products</strong> to view all items.</td></tr>`;
    }

    rows.forEach(r => {
      tMQ += r.tot_month_plan_q;
      tDPQ += r.day_plan_q;
      tDAQ += r.day_act_q;
      tDDQ += r.delta_day_q;
      tCPQ += r.cumm_plan_q;
      tPrQ += r.prorata_q;
      tCAQ += r.cumm_act_q;
      tCDQ += r.delta_cumm_q;
      tCAV += r.cumm_act_v;
      tCDV += r.delta_cumm_v;

      const canCoordDecide = CURRENT_USER && CURRENT_USER.role === "PRODUCTION_COORDINATOR" &&
        (CURRENT_USER.assigned_mf === "ALL" || normalizeMFShortJS(CURRENT_USER.assigned_mf) === normalizeMFShortJS(r.mf));

      const selDateDevs = (r.devs || []).filter((d: any) => is4MForSelectedDate(d, snap.selDate));
      const openHistCnt = (r.devs || []).filter((d: any) => isOpen4MStatus(d)).length;
      const histBtnHtml = `<button class="btn-xs" style="margin-left:4px;border-color:var(--amber);color:var(--amber);" onclick="openProductOpen4MHistoryPopout('${String(r.key ?? "").replace(/'/g, "\\'")}', '${String(r.mf ?? "").replace(/'/g, "\\'")}', '${String(r.part ?? "").replace(/'/g, "\\'")}', '${String(r.name ?? "").replace(/'/g, "\\'")}')" title="View Open 4M History for this Product">📜 Open History (${openHistCnt})</button>`;

      const devHtml = selDateDevs.length > 0
        ? selDateDevs.map((d: any) => {
            const wfSt = String(d.Workflow_Status || "PENDING_MF_MANAGER");
            const showCoordBtns = canCoordDecide && wfSt === "PENDING_COORDINATOR";
            return `
            <div style="margin-bottom:5px;padding-bottom:4px;border-bottom:1px dashed var(--border);">
              <span class="m4-badge m4-${escHtml(d["4M Category"])}">${escHtml(d["4M Category"])}</span>
              <span class="pill ${isOpen4MStatus(d) ? 'amber' : 'green'}">${escHtml(d["Status"] || "Open")}</span>
              ${d.Escalation && d.Escalation !== "None" ? `<span class="esc-badge">Esc: ${escHtml(d.Escalation)}</span>` : ""}
              ${wfStatusBadgeHtml(wfSt)}
              <button class="btn-edit" style="margin-left:4px;" onclick="openEdit4MModal('${escHtml(d.Entry_ID)}')">Edit</button>
              ${histBtnHtml}
              ${showCoordBtns ? `
                <button class="btn-xs" style="margin-left:3px;background:var(--green);color:#fff;border-color:var(--green);" onclick="quickCoordinator4MDecision('${escHtml(d.Entry_ID)}','ACCEPT')">✓ Accept</button>
                <button class="btn-xs" style="margin-left:2px;background:var(--red);color:#fff;border-color:var(--red);" onclick="quickCoordinator4MDecision('${escHtml(d.Entry_ID)}','REJECT')">✕ Reject</button>
              ` : ""}
              <div style="margin-top:2px;"><strong>Issue:</strong> ${escHtml(d.Issues)}</div>
              <div><strong>Action:</strong> ${escHtml(d["Action Taken"])} (${escHtml(d.Responsible)}, ${escHtml(d["Target Date"])})</div>
            </div>
          `;
          }).join("")
        : `<span style="color:var(--text-muted)">--</span>${histBtnHtml}`;

      const tr = document.createElement("tr");
      let rowHtml = "";
      if (isVis("add4m")) rowHtml += `<td class="center"><button class="btn-log" onclick="openNew4MModal('${String(r.key ?? "").replace(/'/g, "\\'")}', 'PART', '${String(r.mf ?? "").replace(/'/g, "\\'")}', '${String(r.part ?? "").replace(/'/g, "\\'")}', '${String(r.name ?? "").replace(/'/g, "\\'")}')">+ Add 4M</button></td>`;
      if (isVis("mf")) rowHtml += `<td>${escHtml(r.mf)}</td>`;
      if (isVis("part")) rowHtml += `<td style="font-weight:800">${escHtml(r.part)}</td>`;
      if (isVis("name")) rowHtml += `<td>${escHtml(r.name)}</td>`;
      if (isVis("unit_price")) rowHtml += `<td class="num">₹${r.unit_price.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>`;
      if (isVis("tot_month_plan_q")) rowHtml += `<td class="num">${fmtQty(r.tot_month_plan_q)}</td>`;
      if (isVis("day_plan_q")) rowHtml += `<td class="num" style="color:var(--blue);font-weight:700">${fmtQty(r.day_plan_q)}</td>`;
      if (isVis("day_act_q")) rowHtml += `<td class="num" style="color:var(--green);font-weight:800">${fmtQty(r.day_act_q)}</td>`;
      if (isVis("delta_day_q")) rowHtml += `<td class="num" style="color:${r.delta_day_q >= 0 ? 'var(--green)' : 'var(--red)'};font-weight:800">${r.delta_day_q >= 0 ? '+' : ''}${fmtQty(r.delta_day_q)}</td>`;
      if (isVis("cumm_plan_q")) rowHtml += `<td class="num">${fmtQty(r.cumm_plan_q)}</td>`;
      if (isVis("prorata_q")) rowHtml += `<td class="num">${fmtQty(r.prorata_q)}</td>`;
      if (isVis("cumm_act_q")) rowHtml += `<td class="num" style="font-weight:800">${fmtQty(r.cumm_act_q)}</td>`;
      if (isVis("delta_cumm_q")) rowHtml += `<td class="num" style="color:${r.delta_cumm_q >= 0 ? 'var(--green)' : 'var(--red)'};font-weight:800">${r.delta_cumm_q >= 0 ? '+' : ''}${fmtQty(r.delta_cumm_q)}</td>`;
      if (isVis("cumm_act_v")) rowHtml += `<td class="num" style="font-weight:800">${fmtVal(r.cumm_act_v)}</td>`;
      if (isVis("delta_cumm_v")) rowHtml += `<td class="num" style="color:${r.delta_cumm_v >= 0 ? 'var(--green)' : 'var(--red)'}">${r.delta_cumm_v >= 0 ? '+' : ''}${fmtVal(r.delta_cumm_v)}</td>`;
      if (isVis("ach_cumm_pct")) rowHtml += `<td class="num">${r.ach_cumm_pct.toFixed(1)}%</td>`;
      if (isVis("dev_notes")) rowHtml += `<td class="wrap-cell">${devHtml}</td>`;
      tr.innerHTML = rowHtml;
      tbody.appendChild(tr);
    });

    const refTot = STATE.planMode === "PRORATA" ? tPrQ : tCPQ;
    const totAch = refTot > 0 ? (tCAQ / refTot * 100) : 0;
    const tfParts = document.getElementById("tf-parts");
    if (tfParts) {
      const leadColsCount = ["add4m", "mf", "part", "name", "unit_price"].filter(id => isVis(id)).length;
      let tfHtml = "<tr>";
      if (leadColsCount > 0) tfHtml += `<td colspan="${leadColsCount}">TOTAL (${rows.length} Products)</td>`;
      if (isVis("tot_month_plan_q")) tfHtml += `<td class="num">${fmtQty(tMQ)}</td>`;
      if (isVis("day_plan_q")) tfHtml += `<td class="num">${fmtQty(tDPQ)}</td>`;
      if (isVis("day_act_q")) tfHtml += `<td class="num">${fmtQty(tDAQ)}</td>`;
      if (isVis("delta_day_q")) tfHtml += `<td class="num" style="color:${tDDQ >= 0 ? 'var(--green)' : 'var(--red)'}">${tDDQ >= 0 ? '+' : ''}${fmtQty(tDDQ)}</td>`;
      if (isVis("cumm_plan_q")) tfHtml += `<td class="num">${fmtQty(tCPQ)}</td>`;
      if (isVis("prorata_q")) tfHtml += `<td class="num">${fmtQty(tPrQ)}</td>`;
      if (isVis("cumm_act_q")) tfHtml += `<td class="num">${fmtQty(tCAQ)}</td>`;
      if (isVis("delta_cumm_q")) tfHtml += `<td class="num" style="color:${tCDQ >= 0 ? 'var(--green)' : 'var(--red)'}">${tCDQ >= 0 ? '+' : ''}${fmtQty(tCDQ)}</td>`;
      if (isVis("cumm_act_v")) tfHtml += `<td class="num">${fmtVal(tCAV)}</td>`;
      if (isVis("delta_cumm_v")) tfHtml += `<td class="num" style="color:${tCDV >= 0 ? 'var(--green)' : 'var(--red)'}">${tCDV >= 0 ? '+' : ''}${fmtVal(tCDV)}</td>`;
      if (isVis("ach_cumm_pct")) tfHtml += `<td class="num">${totAch.toFixed(1)}%</td>`;
      if (isVis("dev_notes")) tfHtml += `<td></td>`;
      tfHtml += "</tr>";
      tfParts.innerHTML = tfHtml;
    }
  }

  function render4MTab(snapOpt?: any) {
    const snap = snapOpt || computeMetricsForSelectedDate();
    const f4m = (document.getElementById("sel-4m-filter") as HTMLSelectElement | null)?.value || "ALL";
    const fRec = (document.getElementById("sel-rec-filter") as HTMLSelectElement | null)?.value || "ALL";

    const th4m = document.getElementById("th-4m");
    if (th4m) {
      th4m.innerHTML = `
        <tr>
          <th onclick="setSort('m4','Level')">Level ${sortIcon('m4','Level')}</th>
          <th onclick="setSort('m4','Mini Factory')">Mini Factory ${sortIcon('m4','Mini Factory')}</th>
          <th onclick="setSort('m4','Product Number')">Product Number ${sortIcon('m4','Product Number')}</th>
          <th onclick="setSort('m4','Product Name')">Product Name ${sortIcon('m4','Product Name')}</th>
          <th class="num" onclick="setSort('m4','delta_q')">Cumm Delta (Qty) ${sortIcon('m4','delta_q')}</th>
          <th class="num" onclick="setSort('m4','delta_v')">Cumm Delta Val ${sortIcon('m4','delta_v')}</th>
          <th class="center" onclick="setSort('m4','4M Category')">4M Category ${sortIcon('m4','4M Category')}</th>
          <th onclick="setSort('m4','Issues')">Issues ${sortIcon('m4','Issues')}</th>
          <th onclick="setSort('m4','Action Taken')">Action Taken ${sortIcon('m4','Action Taken')}</th>
          <th onclick="setSort('m4','Responsible')">Responsible ${sortIcon('m4','Responsible')}</th>
          <th onclick="setSort('m4','Target Date')">Target Date ${sortIcon('m4','Target Date')}</th>
          <th class="center" onclick="setSort('m4','Recoverable')">Recoverable? ${sortIcon('m4','Recoverable')}</th>
          <th class="center" onclick="setSort('m4','Escalation')">Escalation ${sortIcon('m4','Escalation')}</th>
          <th class="center">Edit</th>
        </tr>
      `;
    }

    const partLookup: Record<string, any> = {};
    snap.parts.forEach((p: any) => { partLookup[p.key] = p; });

    let allDevs = DEV_LIST.filter(d => {
      if (!d["Mini Factory"] || ["YES", "NO", "UNMAPPED", "UNMAPPED MF"].includes(d["Mini Factory"].toUpperCase())) return false;
      if (STATE.mf !== "ALL" && d["Mini Factory"] !== STATE.mf) return false;
      if (f4m !== "ALL" && d["4M Category"] !== f4m) return false;
      if (fRec !== "ALL" && d["Recoverable"] !== fRec) return false;
      return true;
    }).map(d => {
      const p = partLookup[d.Key] || { delta_cumm_q: 0, delta_cumm_v: 0 };
      return { ...d, delta_q: p.delta_cumm_q, delta_v: p.delta_cumm_v };
    });

    allDevs = sortArray(allDevs, "m4");
    const tbody = document.getElementById("tb-4m");
    if (!tbody) return;
    tbody.innerHTML = "";

    if (allDevs.length === 0) {
      tbody.innerHTML = `<tr><td colspan="14" class="center" style="padding:18px;color:var(--text-muted)">No 4M deviation entries logged yet. Click '+ Add 4M' on any row to add user inputs.</td></tr>`;
      draw4MSplitChart();
      return;
    }

    allDevs.forEach(d => {
      const m4Html = d["4M Category"] ? `<span class="m4-badge m4-${escHtml(d["4M Category"])}">${escHtml(d["4M Category"])}</span>` : "--";
      const recHtml = d["Recoverable"] === "Yes"
        ? `<span class="rec-yes">Yes</span>`
        : `<span class="rec-no">No</span>`;
      const escHtmlBadge = d["Escalation"] && d["Escalation"] !== "None"
        ? `<span class="esc-badge">${escHtml(d["Escalation"])}</span>`
        : `<span class="esc-none">None</span>`;

      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td><span class="pill blue">${escHtml(d["Level"] || "PART")}</span></td>
        <td>${escHtml(d["Mini Factory"])}</td>
        <td style="font-weight:800">${escHtml(d["Product Number"])}</td>
        <td>${escHtml(d["Product Name"])}</td>
        <td class="num" style="color:var(--red);font-weight:800">${fmtQty(d.delta_q)}</td>
        <td class="num" style="color:var(--red);font-weight:800">${fmtVal(d.delta_v)}</td>
        <td class="center">${m4Html}</td>
        <td class="wrap-cell">${escHtml(d["Issues"])}</td>
        <td class="wrap-cell">${escHtml(d["Action Taken"])}</td>
        <td>${escHtml(d["Responsible"])}</td>
        <td style="white-space:nowrap">${format4MTargetDateCell(d)}</td>
        <td class="center">${recHtml}</td>
        <td class="center">${escHtmlBadge}</td>
        <td class="center">
          <button class="btn-edit" onclick="openEdit4MModal('${escHtml(d.Entry_ID)}')">Edit</button>
        </td>
      `;
      tbody.appendChild(tr);
    });

    draw4MSplitChart();
  }

  function draw4MSplitChart() {
    const box = document.getElementById("chart-4m-split");
    if (!box) return;
    const counts: Record<string, number> = { Man: 0, Machine: 0, Material: 0, Method: 0 };
    DEV_LIST.forEach(d => {
      if (STATE.mf !== "ALL" && d["Mini Factory"] !== STATE.mf) return;
      const c = d["4M Category"];
      if (counts[c] !== undefined) counts[c]++;
    });

    const cats = [
      { k: "Man", c: "#2563eb" },
      { k: "Machine", c: "#dc2626" },
      { k: "Material", c: "#d97706" },
      { k: "Method", c: "#7c3aed" },
    ];
    const maxC = Math.max(1, ...Object.values(counts));

    let html = `<div style="padding:16px;display:flex;flex-direction:column;gap:14px;height:100%;justify-content:center">`;
    cats.forEach(item => {
      const cnt = counts[item.k];
      const pct = (cnt / maxC) * 100;
      html += `
        <div>
          <div style="display:flex;justify-content:space-between;font-weight:800;margin-bottom:4px">
            <span>${item.k}</span>
            <span>${cnt} Issues</span>
          </div>
          <div style="height:12px;background:var(--bg-input);border-radius:6px;overflow:hidden;border:1px solid var(--border)">
            <div style="width:${pct}%;height:100%;background:${item.c}"></div>
          </div>
        </div>
      `;
    });
    html += `</div>`;
    box.innerHTML = html;

    const combBox = document.getElementById("chart-combined-mf-delta");
    if (combBox) {
      const snapNow = computeMetricsForSelectedDate();
      const mfAggC: Record<string, { mf: string; dq: number; dv: number; isMach: boolean }> = {};
      (snapNow.parts || []).filter((p: any) => matchesMFAndLine(p.mf, p.line)).forEach((p: any) => {
        if (!mfAggC[p.mf]) mfAggC[p.mf] = { mf: p.mf, dq: 0, dv: 0, isMach: p.is_machining };
        mfAggC[p.mf].dq += p.delta_cumm_q;
        mfAggC[p.mf].dv += p.delta_cumm_v;
      });
      const listC = Object.values(mfAggC);
      const maxAbsQ = Math.max(1, ...listC.map(x => Math.abs(x.dq)));
      let cHtml = `<div style="display:flex;flex-direction:column;gap:8px;justify-content:center;height:100%;">`;
      listC.forEach(item => {
        const pctW = Math.min(100, (Math.abs(item.dq) / maxAbsQ) * 100);
        const col = item.dq >= 0 ? "#059669" : "#dc2626";
        const valTxt = item.isMach ? "" : `  |  ${item.dv >= 0 ? "+" : ""}${fmtVal(item.dv)}`;
        cHtml += `
          <div>
            <div style="display:flex;justify-content:space-between;font-size:10.5px;font-weight:800;margin-bottom:2px;">
              <span>${escHtml(item.mf)}</span>
              <span style="color:${col}">${item.dq >= 0 ? "+" : ""}${fmtQty(item.dq)} Nos${valTxt}</span>
            </div>
            <div style="height:8px;background:var(--bg-input);border:1px solid var(--border);border-radius:4px;overflow:hidden;">
              <div style="width:${pctW}%;height:100%;background:${col};"></div>
            </div>
          </div>
        `;
      });
      cHtml += `</div>`;
      combBox.innerHTML = cHtml;
    }
  }

  function renderRMPMSchedule() {
    const rmpm = DATA?.rmpm;
    const tb = document.getElementById("tb-rmpm-sched");
    const th = document.getElementById("th-rmpm-sched");
    const wkBar = document.getElementById("rmpm-week-bar");
    if (!rmpm || !rmpm.available || !rmpm.part1 || rmpm.part1.length === 0) {
      if (tb) tb.innerHTML = `<tr><td colspan="12" class="center" style="padding:20px;color:var(--text-muted)">Critical_RMPM_Input.xlsx not found in Input folder.</td></tr>`;
      return;
    }

    const weeks = rmpm.weeks || [];
    const isWeekSummary = STATE.rmpmWeek === "ALL";
    const activeWeekObj = weeks.find((w: any) => w.id === STATE.rmpmWeek);

    const titleEl = document.getElementById("rmpm-sched-title");
    const btnDown = document.getElementById("btn-rmpm-drill-down");
    const btnUp = document.getElementById("btn-rmpm-drill-up");
    if (titleEl) {
      titleEl.textContent = isWeekSummary
        ? "Critical RMPM Receipt Monitoring — Week-Level Summary (Click any Week to Drill Down to Days)"
        : `Critical RMPM Receipt Monitoring — ${activeWeekObj ? activeWeekObj.range_label : STATE.rmpmWeek} (Daily Drill-Down)`;
    }
    if (btnDown) btnDown.style.display = isWeekSummary ? "inline-block" : "none";
    if (btnUp) btnUp.style.display = isWeekSummary ? "none" : "inline-block";

    if (wkBar) {
      let barHtml = `<span class="ctrl-lbl">Drill Level:</span>`;
      barHtml += `<button class="wk-pill ${isWeekSummary ? 'active' : ''}" onclick="setRMPMWeek('ALL')">📊 All Weeks Summary (W1–W${weeks.length})</button>`;
      weeks.forEach((w: any) => {
        barHtml += `<button class="wk-pill ${STATE.rmpmWeek === w.id ? 'active' : ''}" onclick="setRMPMWeek('${w.id}')">📅 ${w.range_label}</button>`;
      });
      wkBar.innerHTML = barHtml;
    }

    const suppF = (document.getElementById("sel-rmpm-supp") as HTMLSelectElement | null)?.value || "ALL";
    const remF = (document.getElementById("sel-rmpm-rem") as HTMLSelectElement | null)?.value || "ALL";
    const q = ((document.getElementById("inp-rmpm-search") as HTMLInputElement | null)?.value || "").trim().toLowerCase();

    const items = rmpm.part1.filter((it: any) => {
      if (suppF !== "ALL" && it.supplier !== suppF) return false;
      if (remF !== "ALL" && it.remark.toLowerCase() !== remF.toLowerCase()) return false;
      if (q && !`${it.part} ${it.desc} ${it.supplier} ${it.project} ${it.reason}`.toLowerCase().includes(q)) return false;
      return true;
    });

    let thHtml = `<tr>
      <th>Sr</th>
      <th>Part Number / Desc</th>
      <th>Supplier / Project</th>
      <th class="num">Commitment</th>
      <th class="num">Plant Stock (MB52)</th>
      <th>Metric</th>
      <th class="num">Status TD</th>`;

    if (isWeekSummary) {
      weeks.forEach((w: any) => {
        thHtml += `<th class="center" style="cursor:pointer;color:var(--blue);" title="Click to Drill Down into ${w.range_label}" onclick="setRMPMWeek('${w.id}')">${w.id} (${w.start_short}–${w.end_short}) ⬇</th>`;
      });
    } else {
      const dayCols = (rmpm.dates || []).filter((d: any) => d.week_id === STATE.rmpmWeek);
      dayCols.forEach((d: any) => {
        thHtml += `<th class="center ${d.is_sun ? 'sun-col' : ''}">${d.weekday}<br/>${d.short}</th>`;
      });
    }

    thHtml += `<th class="num">Month Total</th><th class="center">Remark</th><th>Reason &amp; Action Plan</th><th>Responsible</th></tr>`;
    if (th) th.innerHTML = thHtml;

    if (!tb) return;
    tb.innerHTML = "";
    items.forEach((it: any) => {
      const remBadge = it.remark.toLowerCase() === "critical"
        ? `<span class="pill red">Critical</span>`
        : `<span class="pill amber">${escHtml(it.remark)}</span>`;

      const buckets = isWeekSummary
        ? (it.weekly || [])
        : (it.daily || []).filter((d: any) => d.week_id === STATE.rmpmWeek);

      let r1 = `<tr>
        <td rowspan="3" class="center" style="font-weight:800">${it.sr}</td>
        <td style="font-weight:800;color:var(--blue)">${escHtml(it.part)}</td>
        <td style="font-weight:700">${escHtml(it.supplier)}</td>
        <td class="num">${fmtQty(it.commitment)}</td>
        <td class="num" style="font-weight:800">${fmtQty(it.stock)} <span style="font-size:8.5px;color:var(--text-muted)">(${it.stock_src})</span></td>
        <td style="font-weight:700">Plan</td>
        <td class="num" style="font-weight:700">${fmtQty(it.plan_td)}</td>`;
      buckets.forEach((b: any) => {
        r1 += `<td class="num ${b.is_sunday ? 'sun-col' : ''}">${fmtQty(b.plan)}</td>`;
      });
      r1 += `<td class="num" style="font-weight:800">${fmtQty(it.tot_plan)}</td>
        <td rowspan="3" class="center">${remBadge}<div style="font-size:9px;color:var(--text-muted);margin-top:3px;">Cov: ${it.coverage_days}d</div></td>
        <td rowspan="3" class="wrap-cell">
          ${it.reason ? `<div><strong>Reason:</strong> ${escHtml(it.reason)}</div>` : ""}
          ${it.action ? `<div><strong>Action:</strong> ${escHtml(it.action)}</div>` : (!it.reason ? '<span style="color:var(--text-muted)">--</span>' : "")}
        </td>
        <td rowspan="3">${escHtml(it.responsible || "--")}</td>
      </tr>`;

      let r2 = `<tr>
        <td>${escHtml(it.desc)}</td>
        <td style="color:var(--text-muted)">${escHtml(it.project)}</td>
        <td></td>
        <td style="font-size:9.5px;color:var(--text-muted)">${escHtml(it.subnote)}</td>
        <td style="font-weight:700;color:var(--green)">Actual</td>
        <td class="num" style="font-weight:800;color:var(--green)">${fmtQty(it.actual_td)}</td>`;
      buckets.forEach((b: any) => {
        const valStr = b.actual !== null ? fmtQty(b.actual) : "--";
        r2 += `<td class="num ${b.is_sunday ? 'sun-col' : ''}" style="font-weight:800;color:${b.actual > 0 ? 'var(--green)' : 'var(--text-muted)'}">${valStr}</td>`;
      });
      r2 += `<td class="num" style="font-weight:800">${fmtQty(it.tot_actual)}</td></tr>`;

      let r3 = `<tr style="border-bottom:2px solid var(--border)">
        <td colspan="4" style="font-size:9.5px;color:var(--text-muted)">TD Variance: <strong style="color:${it.var_td >= 0 ? 'var(--green)' : 'var(--red)'}">${it.var_td >= 0 ? '+' : ''}${fmtQty(it.var_td)}</strong></td>
        <td style="font-weight:800;color:var(--red)">Short/Excess</td>
        <td class="num" style="font-weight:800;color:${it.adherence_pct >= 95 ? 'var(--green)' : 'var(--red)'}">${it.adherence_pct.toFixed(1)}%</td>`;
      buckets.forEach((b: any) => {
        r3 += `<td class="num ${b.is_sunday ? 'sun-col' : ''}" style="font-weight:800;color:${b.cum_var >= 0 ? 'var(--green)' : 'var(--red)'}">${b.cum_var >= 0 ? '+' : ''}${fmtQty(b.cum_var)}</td>`;
      });
      r3 += `<td class="num" style="font-weight:800;color:${it.var_td >= 0 ? 'var(--green)' : 'var(--red)'}">${it.var_td >= 0 ? '+' : ''}${fmtQty(it.var_td)}</td></tr>`;

      tb.innerHTML += r1 + r2 + r3;
    });
  }

  function renderRMPMOtherSubtab() {
    const rmpm = DATA?.rmpm;
    if (!rmpm || !rmpm.available) return;

    const tb2 = document.getElementById("tb-rmpm-p2");
    if (tb2) {
      if ((rmpm.part2 || []).length === 0) {
        tb2.innerHTML = `<tr><td colspan="7" class="center" style="padding:14px;color:var(--text-muted)">No items in Sheet 2 (Additional_Critical_Parts).</td></tr>`;
      } else {
        tb2.innerHTML = rmpm.part2.map((p: any) => {
          const stBadge = p.status.toLowerCase() === "critical"
            ? `<span class="pill red">Critical</span>`
            : `<span class="pill amber">${escHtml(p.status)}</span>`;
          return `
            <tr>
              <td class="center" style="font-weight:800">${p.sr}</td>
              <td style="font-weight:800;color:var(--blue)">${escHtml(p.part)}</td>
              <td style="font-weight:700">${escHtml(p.desc)}</td>
              <td>${escHtml(p.supplier)}</td>
              <td class="num" style="font-weight:800">${fmtQty(p.stock)} <span style="font-size:8.5px;color:var(--text-muted)">(${p.stock_src})</span></td>
              <td class="wrap-cell">${escHtml(p.eta)}</td>
              <td class="center">${stBadge}</td>
            </tr>
          `;
        }).join("");
      }
    }

    const tbSol = document.getElementById("tb-rmpm-sol");
    const tfSol = document.getElementById("tf-rmpm-sol");
    if (tbSol && tfSol) {
      let tStk = 0, tRec = 0, tTot = 0;
      if ((rmpm.solean || []).length === 0) {
        tbSol.innerHTML = `<tr><td colspan="6" class="center" style="padding:14px;color:var(--text-muted)">No items in Sheet 4 (Solean_Stock).</td></tr>`;
        tfSol.innerHTML = "";
      } else {
        tbSol.innerHTML = rmpm.solean.map((s: any) => {
          tStk += s.stock_at_solean;
          tRec += s.monthly_receipt;
          tTot += s.total_available;
          return `
            <tr>
              <td style="font-weight:700">${escHtml(s.supplier)}</td>
              <td style="font-weight:800">${escHtml(s.item)}</td>
              <td class="num">${fmtQty(s.stock_at_solean)}</td>
              <td class="num">${fmtQty(s.monthly_receipt)}</td>
              <td class="num" style="font-weight:900;color:var(--blue)">${fmtQty(s.total_available)}</td>
              <td>${escHtml(s.remarks || "--")}</td>
            </tr>
          `;
        }).join("");
        tfSol.innerHTML = `
          <tr>
            <td colspan="2">TOTAL SOLEAN</td>
            <td class="num">${fmtQty(tStk)}</td>
            <td class="num">${fmtQty(tRec)}</td>
            <td class="num">${fmtQty(tTot)}</td>
            <td></td>
          </tr>
        `;
      }
    }

    const tbHy = document.getElementById("tb-rmpm-hy");
    if (tbHy) {
      if ((rmpm.hyundai || []).length === 0) {
        tbHy.innerHTML = `<tr><td colspan="10" class="center" style="padding:14px;color:var(--text-muted)">No items in Sheet 3 (Hyundai_Stock).</td></tr>`;
      } else {
        tbHy.innerHTML = rmpm.hyundai.map((h: any) => {
          const pillCls = h.alert === "Red" ? "red" : (h.alert === "Yellow" ? "amber" : "green");
          const barColor = h.alert === "Red" ? "#dc2626" : (h.alert === "Yellow" ? "#d97706" : "#059669");
          const pctFill = Math.min(100, (h.total_days / 10.0) * 100);
          return `
            <tr>
              <td style="font-weight:800">${escHtml(h.project)}</td>
              <td class="num" style="font-weight:700">${fmtQty(h.hmi_stock)}</td>
              <td class="num" style="font-weight:700">${fmtQty(h.transit_stock)}</td>
              <td class="num" style="font-weight:900">${fmtQty(h.total_stock)}</td>
              <td class="num">${fmtQty(h.daily_req)}</td>
              <td class="num">${h.hmi_days.toFixed(2)} d</td>
              <td class="num">${h.transit_days.toFixed(2)} d</td>
              <td class="num" style="font-weight:900;color:${barColor}">${h.total_days.toFixed(2)} Days</td>
              <td>
                <div class="hy-bar-wrap">
                  <div class="hy-bar-bg">
                    <div style="width:${pctFill}%;height:100%;background:${barColor};"></div>
                  </div>
                </div>
              </td>
              <td class="center"><span class="pill ${pillCls}">${h.alert}</span></td>
            </tr>
          `;
        }).join("");
      }
    }
  }

  function populate4MPartDropdown(mf: string, selectedPart: string) {
    const sel = document.getElementById("m-part-sel") as HTMLSelectElement | null;
    if (!sel) return;
    sel.innerHTML = `<option value="ALL">ALL — All Products (Common)</option>`;
    const seen = new Set<string>();
    const addCandidate = (part: string, name: string, itemMf: string) => {
      if (mf && normalizeMFShortJS(itemMf) !== normalizeMFShortJS(mf)) return;
      const pKey = String(part || "").trim();
      if (!pKey || pKey === "ALL" || seen.has(pKey)) return;
      seen.add(pKey);
      const opt = document.createElement("option");
      opt.value = pKey;
      opt.textContent = `${pKey} — ${name || pKey}`;
      opt.dataset.prodName = name || pKey;
      sel.appendChild(opt);
    };
    (DATA?.products || []).forEach((p: any) => addCandidate(p.part, p.name, p.mf));
    (DATA?.planner_rows || []).forEach((r: any) => addCandidate(r.part, r.name, r.mf));
    sel.value = selectedPart && selectedPart !== "" ? selectedPart : "ALL";
    if (sel.value !== (selectedPart || "ALL") && selectedPart && selectedPart !== "ALL") {
      const opt = document.createElement("option");
      opt.value = selectedPart;
      opt.textContent = selectedPart;
      sel.appendChild(opt);
      sel.value = selectedPart;
    }
  }

  function on4MScopeChange() {
    const scope = (document.getElementById("m-scope") as HTMLSelectElement | null)?.value || "ALL";
    const mf = (document.getElementById("m-mf") as HTMLInputElement | null)?.value || "";
    const sel = document.getElementById("m-part-sel") as HTMLSelectElement | null;
    const setVal = (id: string, v: string) => {
      const el = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null;
      if (el) el.value = v;
    };
    if (!sel) return;
    if (scope === "ALL") {
      sel.value = "ALL";
      sel.disabled = true;
      setVal("m-part", "ALL");
      setVal("m-name", "All Products (Common)");
      setVal("m-level", "MF");
      setVal("m-key", `MF::${mf}::ALL`);
    } else {
      sel.disabled = false;
      if (sel.value === "ALL" && sel.options.length > 1) {
        sel.selectedIndex = 1;
      }
      on4MPartSelectChange();
    }
  }

  function on4MPartSelectChange() {
    const sel = document.getElementById("m-part-sel") as HTMLSelectElement | null;
    const mf = (document.getElementById("m-mf") as HTMLInputElement | null)?.value || "";
    const setVal = (id: string, v: string) => {
      const el = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null;
      if (el) el.value = v;
    };
    if (!sel) return;
    const val = sel.value || "ALL";
    setVal("m-part", val);
    if (val === "ALL") {
      setVal("m-scope", "ALL");
      setVal("m-name", "All Products (Common)");
      setVal("m-level", "MF");
      setVal("m-key", `MF::${mf}::ALL`);
    } else {
      setVal("m-scope", "PART");
      const opt = sel.options[sel.selectedIndex];
      setVal("m-name", (opt && opt.dataset.prodName) ? opt.dataset.prodName : val);
      setVal("m-level", "PART");
      setVal("m-key", `PART::${mf}::${val}`);
    }
  }

  let IS_SAVING_4M = false;

  function set4MModalBanner(type: "" | "info" | "ok" | "err", text: string) {
    const el = document.getElementById("m-4m-status-msg");
    if (!el) return;
    if (!type || !text) {
      el.style.display = "none";
      el.textContent = "";
      return;
    }
    el.style.display = "block";
    if (type === "err") {
      el.style.background = "rgba(220,38,38,0.08)";
      el.style.border = "1px solid rgba(220,38,38,0.35)";
      el.style.color = "var(--red)";
    } else if (type === "ok") {
      el.style.background = "rgba(5,150,105,0.08)";
      el.style.border = "1px solid rgba(5,150,105,0.35)";
      el.style.color = "var(--green)";
    } else {
      el.style.background = "rgba(37,99,235,0.08)";
      el.style.border = "1px solid rgba(37,99,235,0.35)";
      el.style.color = "var(--blue)";
    }
    el.textContent = text;
  }

  function set4MModalButtonsState(opts: { disabled: boolean; saveLabel?: string; mfmLabel?: string }) {
    const saveBtn = document.getElementById("btn-save-4m") as HTMLButtonElement | null;
    const mfmBtn = document.getElementById("btn-save-4m-mfm") as HTMLButtonElement | null;
    const delBtn = document.getElementById("btn-del-4m") as HTMLButtonElement | null;
    if (saveBtn) {
      saveBtn.disabled = opts.disabled;
      saveBtn.style.opacity = opts.disabled ? "0.55" : "1";
      saveBtn.style.cursor = opts.disabled ? "not-allowed" : "pointer";
      if (opts.saveLabel !== undefined) saveBtn.textContent = opts.saveLabel;
    }
    if (mfmBtn) {
      mfmBtn.disabled = opts.disabled;
      mfmBtn.style.opacity = opts.disabled ? "0.55" : "1";
      mfmBtn.style.cursor = opts.disabled ? "not-allowed" : "pointer";
      if (opts.mfmLabel !== undefined) mfmBtn.textContent = opts.mfmLabel;
    }
    if (delBtn) {
      delBtn.disabled = opts.disabled;
      delBtn.style.opacity = opts.disabled ? "0.55" : "1";
      delBtn.style.cursor = opts.disabled ? "not-allowed" : "pointer";
    }
  }

  function set4MModalFieldsDisabled(disabled: boolean) {
    ["m-report-date", "m-scope", "m-part-sel", "m-name", "m-4m", "m-rec", "m-issues", "m-action", "m-resp", "m-target", "m-esc", "m-status", "m-mfm-remark"].forEach(id => {
      const el = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null;
      if (el) el.disabled = disabled;
    });
  }

  function navigateTo4MLandingPage() {
    if (!CURRENT_USER) return;
    if (CURRENT_USER.role === "TEAM_LEADER") {
      switchTab("team-leader", null);
      const pnl = document.getElementById("pnl-tl-4m");
      if (pnl) {
        pnl.classList.remove("collapsed");
        setTimeout(() => pnl.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
      }
      return;
    }
    const allowed = getAllowedTabsForUser(CURRENT_USER);
    if (allowed.includes("workflow")) {
      WF_FILTER_MODE = "ALL";
      document.getElementById("btn-wf-mine")?.classList.remove("active");
      document.getElementById("btn-wf-all")?.classList.add("active");
      switchTab("workflow", null);
      const pnl = document.getElementById("pnl-wf-4m");
      if (pnl) {
        pnl.classList.remove("collapsed");
        setTimeout(() => pnl.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
      }
    } else {
      switchTab(allowed[0] || "4m", null);
    }
  }

  function configure4MModalForRole(isEdit: boolean, shiftVal = "", entryDateVal = "", existingStatus = "") {
    const isMfm = CURRENT_USER?.role === "MF_MANAGER";
    const isTL = CURRENT_USER?.role === "TEAM_LEADER";
    const tlEditableStatuses = new Set(["", "RETURNED_TO_TL", "REJECTED_BY_COORDINATOR"]);
    const isLockedForTL = Boolean(isEdit && isTL && !tlEditableStatuses.has(existingStatus));
    const canDelete = isEdit && canDoAction("A6");

    IS_SAVING_4M = false;
    set4MModalFieldsDisabled(isLockedForTL);
    if (!isLockedForTL) {
      const selPart = document.getElementById("m-part-sel") as HTMLSelectElement | null;
      const scopeEl = document.getElementById("m-scope") as HTMLSelectElement | null;
      if (selPart && scopeEl) selPart.disabled = scopeEl.value === "ALL";
    }

    const mfmWrap = document.getElementById("m-mfm-remark-wrap");
    if (mfmWrap) mfmWrap.style.display = isMfm ? "block" : "none";
    const mfmBtn = document.getElementById("btn-save-4m-mfm");
    if (mfmBtn) mfmBtn.style.display = isMfm ? "inline-block" : "none";
    const delBtn = document.getElementById("btn-del-4m");
    if (delBtn) delBtn.style.display = canDelete ? "inline-block" : "none";

    if (isLockedForTL) {
      const stageLbl = wfStatusMeta(existingStatus).label;
      set4MModalBanner("info", `This 4M entry has already been submitted (${stageLbl}) and is locked. It can only be edited if returned or rejected.`);
      set4MModalButtonsState({ disabled: true, saveLabel: "✓ Already Submitted" });
    } else {
      set4MModalBanner("", "");
      set4MModalButtonsState({
        disabled: false,
        saveLabel: isEdit ? "Update 4M Action" : "Save 4M Action",
        mfmLabel: "✓ Finalize & Escalate to Plant Head",
      });
    }

    const setVal = (id: string, v: string) => {
      const el = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null;
      if (el) el.value = v;
    };
    setVal("m-shift", shiftVal || (CURRENT_USER?.assigned_shift && CURRENT_USER.assigned_shift !== "ALL" ? CURRENT_USER.assigned_shift : "ALL"));
    setVal("m-entry-date", entryDateVal || STATE.tlDate || STATE.selectedDate || "");
  }

  function openNew4MModal(_key: string, _level: string, mf: string, part: string, name: string, shiftOpt = "", dateOpt = "") {
    const setVal = (id: string, v: string) => {
      const el = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null;
      if (el) el.value = v;
    };
    const effectiveMf = (CURRENT_USER && ["TEAM_LEADER", "PRODUCTION_COORDINATOR", "MF_MANAGER"].includes(CURRENT_USER.role) && CURRENT_USER.assigned_mf !== "ALL")
      ? CURRENT_USER.assigned_mf
      : mf;
    const titleEl = document.getElementById("modal-4m-title");
    if (titleEl) titleEl.textContent = `Add New 4M Deviation & Escalation — ${effectiveMf}${shiftOpt && shiftOpt !== "ALL" ? ` (Shift ${shiftOpt})` : ""}`;
    setVal("m-entry-id", "");
    setVal("m-report-date", norm4MDateISO(dateOpt || STATE.selectedDate || DATA?.meta?.default_ref_date || ""));
    setVal("m-mf", effectiveMf);
    const initPart = (part && part !== "ALL") ? part : "ALL";
    populate4MPartDropdown(effectiveMf, initPart);
    setVal("m-scope", initPart === "ALL" ? "ALL" : "PART");
    const selPart = document.getElementById("m-part-sel") as HTMLSelectElement | null;
    if (selPart) selPart.disabled = initPart === "ALL";
    setVal("m-part", initPart);
    setVal("m-name", initPart === "ALL" ? "All Products (Common)" : (name || initPart));
    setVal("m-level", initPart === "ALL" ? "MF" : "PART");
    setVal("m-key", initPart === "ALL" ? `MF::${effectiveMf}::ALL` : `PART::${effectiveMf}::${initPart}`);
    setVal("m-4m", "Machine");
    setVal("m-rec", "Yes");
    setVal("m-issues", "");
    setVal("m-action", "");
    setVal("m-resp", CURRENT_USER?.full_name || "");
    setVal("m-target", dateOpt || STATE.tlDate || STATE.selectedDate || "");
    setVal("m-esc", "None");
    setVal("m-status", "Open");
    setVal("m-mfm-remark", "");
    configure4MModalForRole(false, shiftOpt, dateOpt);
    document.getElementById("modal-4m")?.classList.add("open");
  }

  function openTLRow4MModal(idx: number) {
    const row = TL_VISIBLE_ROWS[idx];
    if (!row) return;
    openNew4MModal(`PART::${row.mf}::${row.part}`, "PART", row.mf, row.part, row.name, row.shift, row.date);
  }

  function openTLCommon4MModal() {
    const mf = (CURRENT_USER?.role === "TEAM_LEADER" && CURRENT_USER.assigned_mf !== "ALL")
      ? CURRENT_USER.assigned_mf
      : (STATE.tlMf !== "ALL" ? STATE.tlMf : "MF1");
    const shift = (CURRENT_USER?.role === "TEAM_LEADER" || CURRENT_USER?.role === "SHIFT_SUPERVISOR")
      ? CURRENT_USER.assigned_shift
      : (STATE.tlShift || "A");
    openNew4MModal(`MF::${mf}::ALL`, "MF", mf, "ALL", "All Products (Common)", shift, STATE.tlDate || STATE.selectedDate || "");
  }

  function openEdit4MModal(entryId: string) {
    const existing = DEV_LIST.find(d => d.Entry_ID === entryId);
    if (!existing) return;
    const setVal = (id: string, v: string) => {
      const el = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null;
      if (el) el.value = v;
    };
    const mf = existing["Mini Factory"] || "";
    const initPart = (existing["Product Number"] && existing["Product Number"] !== "ALL") ? existing["Product Number"] : "ALL";
    const titleEl = document.getElementById("modal-4m-title");
    if (titleEl) titleEl.textContent = `Edit 4M Action & Escalation — ${mf}${existing.Shift && existing.Shift !== "ALL" ? ` (Shift ${existing.Shift})` : ""}`;
    setVal("m-entry-id", existing.Entry_ID);
    setVal(
      "m-report-date",
      norm4MDateISO(existing["Report_Date"]) ||
        norm4MDateISO(existing["Entry_Date"]) ||
        norm4MDateISO(existing["Updated At"]) ||
        norm4MDateISO(STATE.selectedDate || "")
    );
    setVal("m-mf", mf);
    populate4MPartDropdown(mf, initPart);
    setVal("m-scope", initPart === "ALL" ? "ALL" : "PART");
    const selPart = document.getElementById("m-part-sel") as HTMLSelectElement | null;
    if (selPart) selPart.disabled = initPart === "ALL";
    setVal("m-part", initPart);
    setVal("m-name", existing["Product Name"] || (initPart === "ALL" ? "All Products (Common)" : initPart));
    setVal("m-level", initPart === "ALL" ? "MF" : "PART");
    setVal("m-key", existing.Key || (initPart === "ALL" ? `MF::${mf}::ALL` : `PART::${mf}::${initPart}`));
    setVal("m-4m", existing["4M Category"] || "Machine");
    setVal("m-rec", existing["Recoverable"] || "Yes");
    setVal("m-issues", existing["Issues"] || "");
    setVal("m-action", existing["Action Taken"] || "");
    setVal("m-resp", existing["Responsible"] || "");
    setVal("m-target", existing["Target Date"] || "");
    setVal("m-esc", existing["Escalation"] || "None");
    setVal("m-status", existing["Status"] || "Open");
    setVal("m-mfm-remark", existing["MF_Manager_Remark"] || "");
    configure4MModalForRole(true, existing.Shift || "ALL", existing.Entry_Date || "", String(existing.Workflow_Status || ""));
    document.getElementById("modal-4m")?.classList.add("open");
  }

  function close4MModal() {
    document.getElementById("modal-4m")?.classList.remove("open");
  }

  async function save4MModal(mfManagerSubmit = false) {
    if (IS_SAVING_4M) return;
    const saveBtn = document.getElementById("btn-save-4m") as HTMLButtonElement | null;
    if (saveBtn?.disabled) return;

    const getVal = (id: string) => (document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null)?.value || "";
    const entryIdInput = document.getElementById("m-entry-id") as HTMLInputElement | null;
    let entryId = getVal("m-entry-id").trim();
    if (!entryId) {
      entryId = "DEV_" + Date.now();
      if (entryIdInput) entryIdInput.value = entryId;
    }
    const payload: any = {
      Entry_ID: entryId,
      Key: getVal("m-key"),
      Level: getVal("m-level"),
      "Mini Factory": getVal("m-mf"),
      "Product Number": getVal("m-part"),
      "Product Name": getVal("m-name"),
      "4M Category": getVal("m-4m"),
      Recoverable: getVal("m-rec"),
      Issues: getVal("m-issues"),
      "Action Taken": getVal("m-action"),
      Responsible: getVal("m-resp"),
      "Target Date": getVal("m-target"),
      Escalation: getVal("m-esc"),
      Status: getVal("m-status"),
      Report_Date: norm4MDateISO(getVal("m-report-date")) || STATE.selectedDate || getVal("m-entry-date") || STATE.tlDate || "",
      Shift: getVal("m-shift") || "ALL",
      Entry_Date: getVal("m-entry-date") || norm4MDateISO(getVal("m-report-date")) || STATE.tlDate || STATE.selectedDate || "",
      MF_Manager_Remark: getVal("m-mfm-remark"),
      mf_manager_submit: Boolean(mfManagerSubmit),
    };

    IS_SAVING_4M = true;
    set4MModalBanner("info", "Submitting 4M entry...");
    set4MModalButtonsState({
      disabled: true,
      saveLabel: mfManagerSubmit ? "Save 4M Action" : "⏳ Submitting...",
      mfmLabel: mfManagerSubmit ? "⏳ Submitting..." : "✓ Finalize & Escalate to Plant Head",
    });

    try {
      const res = await apiFetch("/api/save_4m", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, period: STATE.periodYm }),
      });
      const j = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
      if (res.ok && j.ok) {
        if (j.payload) {
          applyFreshPayload(j.payload);
        } else if (Array.isArray(j.deviations)) {
          DEV_LIST = j.deviations;
          renderAll();
        }
        set4MModalButtonsState({ disabled: true, saveLabel: "✓ Submitted", mfmLabel: "✓ Submitted" });
        const msgHtml = j.duplicate_prevented
          ? "ℹ This 4M issue was already submitted — duplicate entry prevented."
          : CURRENT_USER?.role === "TEAM_LEADER"
            ? `✔ 4M Issue submitted and routed to Shift ${escHtml(CURRENT_USER.assigned_shift)} Supervisor for verification.`
            : mfManagerSubmit
              ? "✔ Mini Factory 4M Deviation, Root Cause & Recoverability finalized and escalated to Plant Head."
              : "✔ 4M Deviation saved. Showing all past entries and their workflow stages below.";
        close4MModal();
        navigateTo4MLandingPage();
        if (CURRENT_USER?.role === "TEAM_LEADER") {
          setRoleBanner("tl-status-msg", j.duplicate_prevented ? "info" : "ok", msgHtml);
        } else {
          setRoleBanner("wf-status-msg", j.duplicate_prevented ? "info" : "ok", msgHtml);
        }
        IS_SAVING_4M = false;
      } else {
        const msg = j.error || "Unable to save 4M issue.";
        set4MModalBanner("err", msg);
        if (CURRENT_USER?.role === "TEAM_LEADER") setRoleBanner("tl-status-msg", "err", escHtml(msg));
        else setRoleBanner("wf-status-msg", "err", escHtml(msg));
        IS_SAVING_4M = false;
        set4MModalButtonsState({
          disabled: false,
          saveLabel: "Save 4M Action",
          mfmLabel: "✓ Finalize & Escalate to Plant Head",
        });
      }
    } catch {
      const errMsg = "Network error while saving 4M issue. Please try again.";
      set4MModalBanner("err", errMsg);
      setRoleBanner("tl-status-msg", "err", errMsg);
      IS_SAVING_4M = false;
      set4MModalButtonsState({
        disabled: false,
        saveLabel: "Save 4M Action",
        mfmLabel: "✓ Finalize & Escalate to Plant Head",
      });
    }
  }

  async function delete4MModal() {
    const entryId = (document.getElementById("m-entry-id") as HTMLInputElement | null)?.value || "";
    if (!entryId) return;

    try {
      const res = await apiFetch("/api/delete_4m", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ Entry_ID: entryId, period: STATE.periodYm }),
      });
      const j = await res.json().catch(() => ({ ok: false }));
      if (res.ok && j.ok) {
        if (j.payload) applyFreshPayload(j.payload);
        else if (Array.isArray(j.deviations)) {
          DEV_LIST = j.deviations;
          renderAll();
        }
      }
    } catch { /* ignore */ }
    close4MModal();
  }

  function exportTableCSV(tableId: string, filename: string) {
    const tbl = document.getElementById(tableId);
    if (!tbl) return;
    const rows = Array.from(tbl.querySelectorAll("tr"));
    const csv = rows.map(r => {
      const cells = Array.from(r.querySelectorAll("th,td")) as HTMLElement[];
      return cells.map(c => `"${(c.innerText || "").replace(/[⇅▲▼⬇]/g, "").replace(/"/g, '""').trim()}"`).join(",");
    }).join("\n");

    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
  }

  function renderMissingPriceTab() {
    const excList = Array.isArray(DATA?.missing_price_exceptions) ? DATA.missing_price_exceptions : [];
    const tabBtn = document.getElementById("btn-tab-missing-price");
    if (tabBtn) {
      tabBtn.textContent = `8. Missing Price Exception (${excList.length})`;
    }

    const tb = document.getElementById("tb-missing-price");
    const tf = document.getElementById("tf-missing-price");
    const badge = document.getElementById("missing-price-badge");
    if (!tb || !tf) return;

    const q = ((document.getElementById("inp-mp-exc-search") as HTMLInputElement | null)?.value || "").trim().toLowerCase();
    const rows = excList.filter((r: any) => {
      if (!matchesMFAndLine(r.mf, r.line)) return false;
      if (q && !`${r.mf} ${r.line} ${r.part} ${r.name} ${r.price_status}`.toLowerCase().includes(q)) return false;
      return true;
    });

    if (badge) {
      badge.textContent = `${rows.length} Part${rows.length === 1 ? "" : "s"} Missing Price`;
      badge.className = rows.length > 0 ? "pill red" : "pill green";
    }

    if (rows.length === 0) {
      tb.innerHTML = `<tr><td colspan="9" class="center" style="padding:18px;color:var(--green);font-weight:700;">
        All parts in Production Plan.xlsx have valid rates maintained in Price.xlsx for the selected filter.
      </td></tr>`;
      tf.innerHTML = "";
      return;
    }

    let tPlan = 0, tDem = 0, tAct = 0;
    tb.innerHTML = rows.map((r: any, idx: number) => {
      tPlan += Number(r.prod_plan_qty || 0);
      tDem += Number(r.demand_qty || 0);
      tAct += Number(r.actual_qty || 0);
      return `
        <tr>
          <td class="center" style="font-weight:700">${idx + 1}</td>
          <td style="font-weight:800">${escHtml(r.mf)}</td>
          <td>${escHtml(r.line)}</td>
          <td style="font-weight:800;color:var(--red)">${escHtml(r.part)}</td>
          <td>${escHtml(r.name)}</td>
          <td class="num" style="font-weight:700">${fmtQty(r.prod_plan_qty)}</td>
          <td class="num">${fmtQty(r.demand_qty)}</td>
          <td class="num" style="font-weight:800;color:var(--blue)">${fmtQty(r.actual_qty)}</td>
          <td class="center"><span class="pill red">${escHtml(r.price_status)}</span></td>
        </tr>
      `;
    }).join("");

    tf.innerHTML = `
      <tr>
        <td colspan="5">TOTAL EXCEPTIONS (${rows.length} Parts)</td>
        <td class="num">${fmtQty(tPlan)}</td>
        <td class="num">${fmtQty(tDem)}</td>
        <td class="num">${fmtQty(tAct)}</td>
        <td></td>
      </tr>
    `;
  }

  function makeCrc32Table() {
    const tbl = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      tbl[i] = c >>> 0;
    }
    return tbl;
  }
  const CRC32_TBL = makeCrc32Table();
  function crc32Bytes(buf: Uint8Array) {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) {
      crc = CRC32_TBL[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }
  function buildStoredZipBlob(entries: Array<{ name: string; data: string | Uint8Array }>) {
    const enc = new TextEncoder();
    const files = entries.map(e => {
      const nameBytes = enc.encode(e.name);
      const dataBytes = (e.data instanceof Uint8Array) ? e.data : enc.encode(String(e.data));
      return { nameBytes, dataBytes, crc: crc32Bytes(dataBytes), offset: 0 };
    });

    let totalSize = 0;
    files.forEach(f => {
      f.offset = totalSize;
      totalSize += 30 + f.nameBytes.length + f.dataBytes.length;
    });
    const cdStart = totalSize;
    files.forEach(f => {
      totalSize += 46 + f.nameBytes.length;
    });
    totalSize += 22;

    const out = new Uint8Array(totalSize);
    const dv = new DataView(out.buffer);
    let ptr = 0;

    files.forEach(f => {
      dv.setUint32(ptr, 0x04034b50, true); ptr += 4;
      dv.setUint16(ptr, 20, true); ptr += 2;
      dv.setUint16(ptr, 0x0800, true); ptr += 2;
      dv.setUint16(ptr, 0, true); ptr += 2;
      dv.setUint16(ptr, 0, true); ptr += 2;
      dv.setUint16(ptr, 0, true); ptr += 2;
      dv.setUint32(ptr, f.crc, true); ptr += 4;
      dv.setUint32(ptr, f.dataBytes.length, true); ptr += 4;
      dv.setUint32(ptr, f.dataBytes.length, true); ptr += 4;
      dv.setUint16(ptr, f.nameBytes.length, true); ptr += 2;
      dv.setUint16(ptr, 0, true); ptr += 2;
      out.set(f.nameBytes, ptr); ptr += f.nameBytes.length;
      out.set(f.dataBytes, ptr); ptr += f.dataBytes.length;
    });

    files.forEach(f => {
      dv.setUint32(ptr, 0x02014b50, true); ptr += 4;
      dv.setUint16(ptr, 20, true); ptr += 2;
      dv.setUint16(ptr, 20, true); ptr += 2;
      dv.setUint16(ptr, 0x0800, true); ptr += 2;
      dv.setUint16(ptr, 0, true); ptr += 2;
      dv.setUint16(ptr, 0, true); ptr += 2;
      dv.setUint16(ptr, 0, true); ptr += 2;
      dv.setUint32(ptr, f.crc, true); ptr += 4;
      dv.setUint32(ptr, f.dataBytes.length, true); ptr += 4;
      dv.setUint32(ptr, f.dataBytes.length, true); ptr += 4;
      dv.setUint16(ptr, f.nameBytes.length, true); ptr += 2;
      dv.setUint16(ptr, 0, true); ptr += 2;
      dv.setUint16(ptr, 0, true); ptr += 2;
      dv.setUint16(ptr, 0, true); ptr += 2;
      dv.setUint16(ptr, 0, true); ptr += 2;
      dv.setUint32(ptr, 0, true); ptr += 4;
      dv.setUint32(ptr, f.offset, true); ptr += 4;
      out.set(f.nameBytes, ptr); ptr += f.nameBytes.length;
    });

    const cdSize = ptr - cdStart;
    dv.setUint32(ptr, 0x06054b50, true); ptr += 4;
    dv.setUint16(ptr, 0, true); ptr += 2;
    dv.setUint16(ptr, 0, true); ptr += 2;
    dv.setUint16(ptr, files.length, true); ptr += 2;
    dv.setUint16(ptr, files.length, true); ptr += 2;
    dv.setUint32(ptr, cdSize, true); ptr += 4;
    dv.setUint32(ptr, cdStart, true); ptr += 4;
    dv.setUint16(ptr, 0, true); ptr += 2;

    return new Blob([out], { type: "application/vnd.openxmlformats-officedocument.presentationml.presentation" });
  }

  function dataUrlToUint8Array(dataUrl: string) {
    const b64 = dataUrl.split(",")[1];
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr;
  }

  function xmlEsc(s: any) {
    return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  async function generateExecutivePresentation() {
    if (!canExportExec()) return;
    const snap = computeMetricsForSelectedDate();
    const prevMode = STATE.deuViewMode;
    const prevUnit = STATE.deuUnit;
    if (prevMode === "TABLE") {
      setDEUViewMode("BOTH");
    }

    function renderCardPng(selector: string, title: string, hdrHex: string, targetW: number, targetH: number): Promise<string | null> {
      return new Promise(resolve => {
        const el = document.querySelector("#" + selector + " svg") as SVGElement | null;
        if (!el) return resolve(null);
        const vbAttr = (el.getAttribute("viewBox") || "").trim().split(/[\s,]+/);
        const origW = (vbAttr.length === 4 ? Number(vbAttr[2]) : 0) || Number(el.getAttribute("width")) || el.clientWidth || targetW;
        const origH = (vbAttr.length === 4 ? Number(vbAttr[3]) : 0) || Number(el.getAttribute("height")) || el.clientHeight || targetH;

        const clone = el.cloneNode(true) as SVGElement;
        clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
        clone.setAttribute("viewBox", `0 0 ${origW} ${origH}`);
        clone.setAttribute("width", String(Math.round(origW * 3)));
        clone.setAttribute("height", String(Math.round(origH * 3)));

        const bgRect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
        bgRect.setAttribute("x", "0");
        bgRect.setAttribute("y", "0");
        bgRect.setAttribute("width", String(origW));
        bgRect.setAttribute("height", String(origH));
        bgRect.setAttribute("fill", "#ffffff");
        clone.insertBefore(bgRect, clone.firstChild);

        clone.querySelectorAll("text").forEach(t => {
          const curFill = t.getAttribute("fill") || "#0f172a";
          if (curFill.includes("var(--text-muted)")) t.setAttribute("fill", "#334155");
          else if (curFill.includes("var(--text-main)")) t.setAttribute("fill", "#0f172a");
          t.setAttribute("font-family", "Segoe UI, Arial, sans-serif");
        });

        const markup = new XMLSerializer().serializeToString(clone)
          .replace(/var\(--text-main\)/g, "#0f172a")
          .replace(/var\(--text-muted\)/g, "#334155")
          .replace(/var\(--border\)/g, "#cbd5e1")
          .replace(/var\(--bg-panel\)/g, "#ffffff")
          .replace(/var\(--bg-card\)/g, "#f8fafc");

        const im = new Image();
        im.onload = () => {
          const c = document.createElement("canvas");
          c.width = targetW * 2;
          c.height = targetH * 2;
          const ctx = c.getContext("2d")!;
          ctx.scale(2, 2);
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = "high";

          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, targetW, targetH);
          ctx.strokeStyle = "#cbd5e1";
          ctx.lineWidth = 1.5;
          ctx.strokeRect(0, 0, targetW, targetH);

          ctx.fillStyle = hdrHex;
          ctx.fillRect(0, 0, targetW, 30);
          ctx.fillStyle = "#ffffff";
          ctx.font = "bold 13.5px Segoe UI, Arial, sans-serif";
          ctx.fillText(title, 12, 20);

          const hooked = (CALLOUT_NOTES || []).filter(n => n.section === selector);
          const coH = hooked.length > 0 ? 24 : 0;
          const bx = 8, by = 34, bw = targetW - 16, bh = targetH - 40 - coH;
          const aspect = origW / Math.max(1, origH);
          let dw = bw, dh = dw / aspect;
          if (dh > bh) { dh = bh; dw = dh * aspect; }
          ctx.drawImage(im, bx + (bw - dw) / 2, by + (bh - dh) / 2, dw, dh);

          if (hooked.length > 0) {
            const coTxt = hooked.map(h => h.text).join(" | ");
            ctx.fillStyle = "#fff7ed";
            ctx.fillRect(8, targetH - 26, targetW - 16, 20);
            ctx.strokeStyle = "#ea580c";
            ctx.strokeRect(8, targetH - 26, targetW - 16, 20);
            ctx.fillStyle = "#9a3412";
            ctx.font = "bold 11px Segoe UI, Arial, sans-serif";
            ctx.fillText("Callout: " + coTxt.slice(0, 120), 14, targetH - 12);
          }

          resolve(c.toDataURL("image/png"));
        };
        im.onerror = () => resolve(null);
        im.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(markup);
      });
    }

    async function captureSetForBasis(unitMode: string) {
      setDEUUnit(unitMode);
      await new Promise(r => setTimeout(r, 40));
      const unitTag = unitMode === "VAL" ? `VALUE (${scaleUnitLabel()})` : "QUANTITY (Nos)";
      const mfUnitTag = unitMode === "VAL" ? scaleUnitLabel() : "Nos";
      return Promise.all([
        renderCardPng("chart-deu-plant", `1A. PLANT CUMULATIVE PLAN, ACTUAL & DELTA — ${unitTag}`, "#17365d", 940, 360),
        renderCardPng("chart-deu-plant-daily", `1B. PLANT DAILY PLAN vs ACTUAL — ${unitTag}`, "#0284c7", 940, 360),
        renderCardPng("chart-deu-week", `2. WEEK-WISE CRM ROLLOVER GANTT — ${unitTag}`, "#0f766e", 940, 736),
        renderCardPng("chart-deu-mf-M1", `3A. MF1 (M1) — DATE-WISE PLAN vs ACTUAL (${mfUnitTag})`, "#1d4ed8", 940, 300),
        renderCardPng("chart-deu-mf-M2", `3B. MF2 (M2) — DATE-WISE PLAN vs ACTUAL (${mfUnitTag})`, "#059669", 940, 300),
        renderCardPng("chart-deu-mf-M3", `3C. MF3 (M3) — DATE-WISE PLAN vs ACTUAL (${mfUnitTag})`, "#7c3aed", 940, 300),
        renderCardPng("chart-deu-mf-MC", `3D. MACHINING (M/C) — DATE-WISE PLAN vs ACTUAL (Nos)`, "#d97706", 940, 300),
      ]);
    }

    const [val1A, val1B, valWk, valM1, valM2, valM3, valMC] = await captureSetForBasis("VAL");
    const [qty1A, qty1B, qtyWk, qtyM1, qtyM2, qtyM3, qtyMC] = await captureSetForBasis("QTY");

    setDEUUnit(prevUnit);
    if (prevMode === "TABLE") setDEUViewMode("TABLE");

    function renderMFAndOverallDeltaLineChartPng(isValMode: boolean, targetW: number, targetH: number) {
      const calDates: string[] = (DATA?.meta?.calendar || [])
        .filter((c: any) => !snap.selDate || c.date <= snap.selDate)
        .map((c: any) => c.date);
      const mfKeys = ["MF1", "MF2", "MF3", "Machining"];
      const mfColors: Record<string, string> = {
        MF1: "#2563eb",
        MF2: "#059669",
        MF3: "#7c3aed",
        Machining: "#d97706",
        Overall: "#dc2626",
      };

      const divU = !isValMode ? 1 : (STATE.scale === "M" ? 1e6 : (STATE.scale === "CR" ? 1e7 : (STATE.scale === "L" ? 1e5 : 1)));
      const unitStr = isValMode ? scaleUnitLabel() : "Nos";
      const fmtLbl = (v: number) => isValMode ? Number(v).toFixed(1) : fmtQty(v);

      const cumBySeries: Record<string, number[]> = { MF1: [], MF2: [], MF3: [], Machining: [], Overall: [] };
      const runDelta: Record<string, number> = { MF1: 0, MF2: 0, MF3: 0, Machining: 0, Overall: 0 };

      const partDaily = (DATA?.daily_exec?.part_daily || []).filter((r: any) => matchesMFAndLine(r.mf, r.line));

      calDates.forEach(dIso => {
        const dayRecs = partDaily.filter((r: any) => r.date === dIso);
        mfKeys.forEach(mfName => {
          const mShort = normalizeMFShortJS(mfName);
          const sub = dayRecs.filter((r: any) => normalizeMFShortJS(r.mf) === mShort);
          const useV = isValMode && mShort !== "M/C";
          const dPlan = sub.reduce((s: number, r: any) => s + (useV ? r.plan_v : r.plan_q), 0) / (useV ? divU : 1);
          const dAct = sub.reduce((s: number, r: any) => s + (useV ? r.act_v : r.act_q), 0) / (useV ? divU : 1);
          if (!isValMode || mShort !== "M/C") {
            runDelta[mfName] += (dAct - dPlan);
          }
          cumBySeries[mfName].push(runDelta[mfName]);
        });

        const fgSub = dayRecs.filter((r: any) => !isValMode || r.mf !== "M/C");
        const ovPlan = fgSub.reduce((s: number, r: any) => s + (isValMode ? r.plan_v : r.plan_q), 0) / divU;
        const ovAct = fgSub.reduce((s: number, r: any) => s + (isValMode ? r.act_v : r.act_q), 0) / divU;
        runDelta.Overall += (ovAct - ovPlan);
        cumBySeries.Overall.push(runDelta.Overall);
      });

      const c = document.createElement("canvas");
      c.width = targetW * 2;
      c.height = targetH * 2;
      const ctx = c.getContext("2d")!;
      ctx.scale(2, 2);
      ctx.imageSmoothingEnabled = true;

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, targetW, targetH);
      ctx.strokeStyle = "#cbd5e1";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(0, 0, targetW, targetH);

      ctx.fillStyle = isValMode ? "#17365d" : "#0f766e";
      ctx.fillRect(0, 0, targetW, 28);
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 13px Segoe UI, Arial, sans-serif";
      ctx.fillText(`3. MINIFACTORY & OVERALL CUMULATIVE DELTA TREND (${unitStr})`, 12, 19);

      const activeSeries = isValMode ? ["MF1", "MF2", "MF3", "Overall"] : ["MF1", "MF2", "MF3", "Machining", "Overall"];
      let lx = 14;
      activeSeries.forEach(sName => {
        ctx.strokeStyle = mfColors[sName];
        ctx.lineWidth = sName === "Overall" ? 3 : 2;
        ctx.setLineDash(sName === "Overall" ? [5, 3] : []);
        ctx.beginPath();
        ctx.moveTo(lx, 42);
        ctx.lineTo(lx + 18, 42);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = "#0f172a";
        ctx.font = sName === "Overall" ? "bold 11px Segoe UI, Arial, sans-serif" : "11px Segoe UI, Arial, sans-serif";
        ctx.fillText(sName, lx + 22, 46);
        lx += (sName === "Machining" ? 95 : 74);
      });

      if (!calDates.length) return c.toDataURL("image/png");

      const allVals = activeSeries.flatMap(k => cumBySeries[k]);
      const maxV = Math.max(0, ...allVals);
      const minV = Math.min(0, ...allVals);
      const dataSpan = Math.max(0.01, maxV - minV);
      const nicePpt = computeNiceAxis(dataSpan * 1.12, 4, true);
      const yTop = Math.ceil((maxV + dataSpan * 0.06) / nicePpt.step) * nicePpt.step;
      const yBot = minV < 0 ? Math.floor((minV - dataSpan * 0.06) / nicePpt.step) * nicePpt.step : 0;
      const nTicksPpt = Math.max(1, Math.round((yTop - yBot) / nicePpt.step));
      const span = Math.max(nicePpt.step, yTop - yBot);

      const pL = 56, pR = 54, pT = 56, pB = 26;
      const plotW = targetW - pL - pR;
      const plotH = targetH - pT - pB;
      const toY = (v: number) => pT + plotH - ((v - yBot) / span) * plotH;
      const stepX = plotW / Math.max(1, calDates.length);

      ctx.strokeStyle = "#e2e8f0";
      ctx.lineWidth = 1;
      for (let i = 0; i <= nTicksPpt; i++) {
        const tv = yBot + nicePpt.step * i;
        const yy = toY(tv);
        ctx.beginPath();
        ctx.moveTo(pL, yy);
        ctx.lineTo(targetW - pR, yy);
        ctx.stroke();
        ctx.fillStyle = "#334155";
        ctx.font = "bold 10px Segoe UI, Arial, sans-serif";
        ctx.textAlign = "right";
        ctx.fillText(fmtAxisTick(tv, nicePpt.step), pL - 6, yy + 3);
      }

      const yZero = toY(0);
      ctx.strokeStyle = "#94a3b8";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(pL, yZero);
      ctx.lineTo(targetW - pR, yZero);
      ctx.stroke();

      activeSeries.forEach(sName => {
        const arr = cumBySeries[sName];
        ctx.strokeStyle = mfColors[sName];
        ctx.lineWidth = sName === "Overall" ? 3 : 2;
        ctx.setLineDash(sName === "Overall" ? [5, 3] : []);
        ctx.beginPath();
        arr.forEach((v, idx) => {
          const cx = pL + idx * stepX + stepX / 2;
          const cy = toY(v);
          if (idx === 0) ctx.moveTo(cx, cy);
          else ctx.lineTo(cx, cy);
        });
        ctx.stroke();
        ctx.setLineDash([]);

        arr.forEach((v, idx) => {
          const cx = pL + idx * stepX + stepX / 2;
          const cy = toY(v);
          ctx.fillStyle = mfColors[sName];
          ctx.beginPath();
          ctx.arc(cx, cy, sName === "Overall" ? 3.5 : 2.6, 0, Math.PI * 2);
          ctx.fill();
          if (idx === arr.length - 1) {
            ctx.textAlign = "left";
            ctx.font = "bold 10px Segoe UI, Arial, sans-serif";
            ctx.fillText(`${v >= 0 ? "+" : ""}${fmtLbl(v)}`, cx + 5, cy + 3);
          }
        });
      });

      const lblStep = Math.max(1, Math.ceil(calDates.length / 8));
      ctx.textAlign = "center";
      ctx.fillStyle = "#0f172a";
      ctx.font = "bold 10px Segoe UI, Arial, sans-serif";
      calDates.forEach((dIso, idx) => {
        if (idx % lblStep === 0 || idx === calDates.length - 1) {
          const cx = pL + idx * stepX + stepX / 2;
          const sh = CAL_MAP[dIso]?.short_date || dIso.slice(5);
          ctx.fillText(sh, cx, pT + plotH + 15);
        }
      });

      return c.toDataURL("image/png");
    }

    const imgDeltaValChart = renderMFAndOverallDeltaLineChartPng(true, 940, 345);
    const imgDeltaQtyChart = renderMFAndOverallDeltaLineChartPng(false, 940, 345);

    function render4MMiniFactoryCardPng(targetW: number, targetH: number) {
      const filteredParts = snap.parts.filter((r: any) => matchesMFAndLine(r.mf, r.line));
      const mfDeltaMap: Record<string, any> = {};
      filteredParts.forEach((r: any) => {
        if (!mfDeltaMap[r.mf]) mfDeltaMap[r.mf] = { mf: r.mf, is_mach: r.is_machining, cq: 0, cv: 0 };
        mfDeltaMap[r.mf].cq += r.delta_cumm_q;
        mfDeltaMap[r.mf].cv += r.delta_cumm_v;
      });

      const rows: any[] = [];
      Object.values(mfDeltaMap).forEach((g: any) => {
        const devs = (DEV_LIST || []).filter(d =>
          d["Mini Factory"] === g.mf &&
          (!d["Product Number"] || d["Product Number"] === "ALL" || d["Level"] === "MF") &&
          String(d["Status"] || "").trim().toLowerCase() !== "closed"
        );
        devs.forEach((d, idx) => {
          const pNo = String(d["Product Number"] || "").trim();
          const pNm = String(d["Product Name"] || "").trim();
          const scopeLbl = (pNo && pNo !== "ALL")
            ? (pNm ? `${pNo} (${pNm})` : pNo)
            : (pNm || "All Products (Common)");
          rows.push({
            mf: idx === 0 ? g.mf : `↳ ${g.mf}`,
            cDeltaQ: idx === 0 ? ((g.cq >= 0 ? "+" : "") + fmtQty(g.cq)) : "",
            cDeltaV: idx === 0 ? (g.is_mach ? "--" : ((g.cv >= 0 ? "+" : "") + fmtVal(g.cv))) : "",
            scope: scopeLbl,
            cat: d["4M Category"] || "--",
            issue: d["Issues"] || "--",
            action: d["Action Taken"] || "--",
            resp: d["Responsible"] || "--",
          });
        });
      });

      function wrapLines(ctx: CanvasRenderingContext2D, txt: string, maxW: number) {
        const words = String(txt || "--").split(/\s+/);
        const out: string[] = [];
        let line = "";
        words.forEach(w => {
          const test = line ? line + " " + w : w;
          if (ctx.measureText(test).width > maxW && line) { out.push(line); line = w; }
          else line = test;
        });
        if (line) out.push(line);
        return out.length ? out : ["--"];
      }

      const c = document.createElement("canvas");
      c.width = targetW * 2;
      c.height = targetH * 2;
      const ctx = c.getContext("2d")!;
      ctx.scale(2, 2);
      ctx.imageSmoothingEnabled = true;

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, targetW, targetH);
      ctx.strokeStyle = "#cbd5e1";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(0, 0, targetW, targetH);

      ctx.fillStyle = "#17365d";
      ctx.fillRect(0, 0, targetW, 30);
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 13px Segoe UI, Arial, sans-serif";
      ctx.fillText("PART 1: MINIFACTORY OVERALL LEVEL — 4M DEVIATION & ROOT CAUSE (ALL PRODUCTS / COMMON)  |  Unit: Qty (Nos) & Value", 14, 20);

      const cols = [
        { lbl: "Mini Factory", x: 12, w: 120 },
        { lbl: "Cumm Delta (Qty)", x: 136, w: 125 },
        { lbl: "Cumm Delta (Val)", x: 265, w: 130 },
        { lbl: "Scope", x: 400, w: 165 },
        { lbl: "4M", x: 570, w: 85 },
        { lbl: "Issues / Root Cause", x: 660, w: 515 },
        { lbl: "Action Taken", x: 1185, w: 505 },
        { lbl: "Responsible", x: 1700, w: 168 },
      ];
      ctx.fillStyle = "#e2e8f0";
      ctx.fillRect(0, 30, targetW, 25);
      ctx.fillStyle = "#0f172a";
      ctx.font = "bold 11.5px Segoe UI, Arial, sans-serif";
      cols.forEach(col => ctx.fillText(col.lbl, col.x, 47));

      let ry = 55;
      const maxRowsToDraw = rows.slice(0, 6);
      const availH = targetH - 60;
      const baseRowH = Math.max(28, Math.floor(availH / Math.max(1, maxRowsToDraw.length)));

      maxRowsToDraw.forEach((r, i) => {
        ctx.font = "11.5px Segoe UI, Arial, sans-serif";
        const issL = wrapLines(ctx, r.issue, cols[5].w - 10);
        const actL = wrapLines(ctx, r.action, cols[6].w - 10);
        const rH = Math.max(baseRowH, Math.max(issL.length, actL.length) * 15 + 10);
        if (ry + rH > targetH - 4) return;

        ctx.fillStyle = i % 2 === 0 ? "#ffffff" : "#f8fafc";
        ctx.fillRect(0, ry, targetW, rH);
        ctx.strokeStyle = "#e2e8f0";
        ctx.strokeRect(0, ry, targetW, rH);

        const vCenterY = ry + Math.min(18, Math.floor(rH / 2) + 4);
        ctx.font = "bold 11.5px Segoe UI, Arial, sans-serif";
        ctx.fillStyle = "#0f172a";
        ctx.fillText(String(r.mf), cols[0].x, vCenterY);
        ctx.fillStyle = String(r.cDeltaQ).startsWith("-") ? "#dc2626" : "#059669";
        ctx.fillText(r.cDeltaQ, cols[1].x, vCenterY);
        ctx.fillStyle = String(r.cDeltaV).startsWith("-") ? "#dc2626" : "#059669";
        ctx.fillText(r.cDeltaV, cols[2].x, vCenterY);
        ctx.fillStyle = "#475569";
        ctx.fillText(String(r.scope).slice(0, 24), cols[3].x, vCenterY);
        ctx.fillStyle = r.cat === "Machine" ? "#dc2626" : (r.cat === "Material" ? "#d97706" : "#2563eb");
        ctx.fillText(r.cat, cols[4].x, vCenterY);

        ctx.font = "11.5px Segoe UI, Arial, sans-serif";
        ctx.fillStyle = "#0f172a";
        issL.forEach((ln, li) => ctx.fillText(ln, cols[5].x, ry + 16 + li * 15));
        actL.forEach((ln, li) => ctx.fillText(ln, cols[6].x, ry + 16 + li * 15));
        ctx.fillText(String(r.resp), cols[7].x, vCenterY);

        ry += rH;
      });

      return c.toDataURL("image/png");
    }

    function render4MProductQtyCardPng(targetW: number, targetH: number) {
      const filteredParts = snap.parts.filter((r: any) => matchesMFAndLine(r.mf, r.line));
      const sortedParts = [...filteredParts]
        .sort((a: any, b: any) => a.delta_day_v - b.delta_day_v || a.delta_day_q - b.delta_day_q)
        .slice(0, 8);

      function wrapShort(ctx: CanvasRenderingContext2D, txt: string, maxW: number) {
        const words = String(txt || "--").split(/\s+/);
        const lines: string[] = [];
        let cur = "";
        words.forEach(w => {
          const test = cur ? cur + " " + w : w;
          if (ctx.measureText(test).width > maxW && cur) { lines.push(cur); cur = w; }
          else cur = test;
        });
        if (cur) lines.push(cur);
        return lines.slice(0, 2);
      }

      const c = document.createElement("canvas");
      c.width = targetW * 2;
      c.height = targetH * 2;
      const ctx = c.getContext("2d")!;
      ctx.scale(2, 2);
      ctx.imageSmoothingEnabled = true;

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, targetW, targetH);
      ctx.strokeStyle = "#cbd5e1";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(0, 0, targetW, targetH);

      ctx.fillStyle = "#0f766e";
      ctx.fillRect(0, 0, targetW, 28);
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 12.5px Segoe UI, Arial, sans-serif";
      ctx.fillText(`PART 2: MINIFACTORY-WISE PRODUCT LEVEL — TOP 8 BY DATE DELTA VALUE (SELECTED DATE: ${snap.displayDate})  |  Unit : Qty`, 12, 19);

      const cols = [
        { lbl: "MF", x: 8, w: 68 },
        { lbl: "Product No.", x: 78, w: 96 },
        { lbl: "Product Name", x: 178, w: 185 },
        { lbl: "Day Plan", x: 368, w: 72 },
        { lbl: "Day Act", x: 444, w: 72 },
        { lbl: "Date Delta", x: 520, w: 82 },
        { lbl: "4M Category", x: 606, w: 86 },
        { lbl: "Issues", x: 696, w: 285 },
        { lbl: "Action Taken", x: 986, w: 325 },
        { lbl: "Responsible", x: 1316, w: 145 },
        { lbl: "Target Date", x: 1466, w: 96 },
        { lbl: "Recoverable?", x: 1568, w: 92 },
        { lbl: "Escalation", x: 1666, w: 205 },
      ];

      ctx.fillStyle = "#e2e8f0";
      ctx.fillRect(0, 28, targetW, 24);
      ctx.fillStyle = "#0f172a";
      ctx.font = "bold 10.5px Segoe UI, Arial, sans-serif";
      cols.forEach(col => ctx.fillText(col.lbl, col.x, 44));

      const rowH = Math.max(28, Math.floor((targetH - 54) / Math.max(1, sortedParts.length)));
      sortedParts.forEach((p: any, i: number) => {
        const ry = 52 + i * rowH;
        ctx.fillStyle = i % 2 === 0 ? "#ffffff" : "#f8fafc";
        ctx.fillRect(0, ry, targetW, rowH);
        ctx.strokeStyle = "#e2e8f0";
        ctx.strokeRect(0, ry, targetW, rowH);

        const allPartDevs = (p.devs || []);
        const openDevs = allPartDevs.filter((d: any) => isOpen4MStatus(d));
        const pool = openDevs.length > 0 ? openDevs : allPartDevs;
        const dev = pool.find((d: any) => is4MForSelectedDate(d, snap.selDate)) || pool[0] || {};
        const cat4m = dev["4M Category"] || "--";
        const issTxt = dev["Issues"] || "--";
        const actTxt = dev["Action Taken"] || "--";
        const respTxt = dev["Responsible"] || "--";
        const tgtTxt = dev["Target Date"] || "--";
        const recTxt = dev["Recoverable"] || "--";
        const escTxt = dev["Escalation"] || "None";

        ctx.font = "10.5px Segoe UI, Arial, sans-serif";
        const nameLines = wrapShort(ctx, p.name, cols[2].w - 8);
        const issLines = wrapShort(ctx, issTxt, cols[7].w - 8);
        const actLines = wrapShort(ctx, actTxt, cols[8].w - 8);

        ctx.font = "bold 10.5px Segoe UI, Arial, sans-serif";
        ctx.fillStyle = "#0f172a";
        ctx.fillText(String(p.mf), cols[0].x, ry + 14);
        ctx.fillStyle = "#2563eb";
        ctx.fillText(String(p.part), cols[1].x, ry + 14);

        ctx.font = "10.5px Segoe UI, Arial, sans-serif";
        ctx.fillStyle = "#0f172a";
        nameLines.forEach((ln, li) => ctx.fillText(ln, cols[2].x, ry + 14 + li * 12));

        ctx.fillText(fmtQty(p.day_plan_q), cols[3].x, ry + 14);
        ctx.fillStyle = "#059669";
        ctx.fillText(fmtQty(p.day_act_q), cols[4].x, ry + 14);
        ctx.fillStyle = p.delta_day_q < 0 ? "#dc2626" : "#059669";
        ctx.font = "bold 10.5px Segoe UI, Arial, sans-serif";
        ctx.fillText((p.delta_day_q >= 0 ? "+" : "") + fmtQty(p.delta_day_q), cols[5].x, ry + 14);

        ctx.fillStyle = cat4m === "Machine" ? "#dc2626" : (cat4m === "Material" ? "#d97706" : (cat4m === "--" ? "#64748b" : "#2563eb"));
        ctx.fillText(cat4m, cols[6].x, ry + 14);

        ctx.font = "10px Segoe UI, Arial, sans-serif";
        ctx.fillStyle = "#0f172a";
        issLines.forEach((ln, li) => ctx.fillText(ln, cols[7].x, ry + 14 + li * 12));
        actLines.forEach((ln, li) => ctx.fillText(ln, cols[8].x, ry + 14 + li * 12));

        ctx.fillText(String(respTxt).slice(0, 22), cols[9].x, ry + 14);
        ctx.fillText(String(tgtTxt).slice(0, 12), cols[10].x, ry + 14);

        ctx.font = "bold 10.5px Segoe UI, Arial, sans-serif";
        ctx.fillStyle = recTxt === "No" ? "#dc2626" : (recTxt === "Yes" ? "#059669" : "#64748b");
        ctx.fillText(recTxt, cols[11].x, ry + 14);

        ctx.fillStyle = (escTxt && escTxt !== "None" && escTxt !== "--") ? "#dc2626" : "#475569";
        ctx.fillText(String(escTxt).slice(0, 28), cols[12].x, ry + 14);
      });

      return c.toDataURL("image/png");
    }

    // Native editable PPTX tables replace raster PNGs on Slide 6.
    type NativePptCell = {
      text: string;
      color?: string;
      bold?: boolean;
      align?: "l" | "c" | "r";
      fill?: string;
      szPt?: number;
    };

    function buildNativePptxTableXml(
      id: number,
      name: string,
      xIn: number,
      yIn: number,
      wIn: number,
      hIn: number,
      colWidthsIn: number[],
      headerCells: NativePptCell[],
      dataRows: NativePptCell[][]
    ): string {
      const totalRows = Math.max(1, dataRows.length + 1);
      const hdrHIn = 0.28;
      const bodyHIn = Math.max(0.24, (hIn - hdrHIn) / Math.max(1, dataRows.length));

      const mkBordersAndFill = (fillHex: string) =>
        `<a:lnL w="6350" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:lnL>` +
        `<a:lnR w="6350" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:lnR>` +
        `<a:lnT w="6350" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:lnT>` +
        `<a:lnB w="6350" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:lnB>` +
        `<a:solidFill><a:srgbClr val="${fillHex}"/></a:solidFill>`;

      const mkCellXml = (cell: NativePptCell, defaultFill: string, defaultSz: number, defaultBold: boolean) => {
        const align = cell.align || "l";
        const color = cell.color || "0F172A";
        const fill = cell.fill || defaultFill;
        const sz = Math.round((cell.szPt || defaultSz) * 100);
        const bold = cell.bold !== undefined ? cell.bold : defaultBold;
        const rawText = String(cell.text ?? "").replace(/\r?\n/g, " ").trim();
        const runXml = rawText
          ? `<a:r><a:rPr lang="en-US" sz="${sz}" b="${bold ? "1" : "0"}" dirty="0"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:latin typeface="Segoe UI"/></a:rPr><a:t>${xmlEsc(rawText)}</a:t></a:r>`
          : `<a:endParaRPr lang="en-US" sz="${sz}"/>`;
        return `<a:tc><a:txBody><a:bodyPr wrap="square" lIns="45720" rIns="45720" tIns="22860" bIns="22860" anchor="ctr"/><a:lstStyle/><a:p><a:pPr algn="${align}"/>${runXml}</a:p></a:txBody><a:tcPr marL="45720" marR="45720" marT="22860" marB="22860" anchor="ctr">${mkBordersAndFill(fill)}</a:tcPr></a:tc>`;
      };

      const gridXml = colWidthsIn.map(cw => `<a:gridCol w="${inToEmu(cw)}"/>`).join("");
      const hdrRowXml = `<a:tr h="${inToEmu(hdrHIn)}">${headerCells.map(c => mkCellXml(c, "E2E8F0", 7.8, true)).join("")}</a:tr>`;
      const bodyRowsXml = dataRows.map((row, ri) => {
        const zebra = ri % 2 === 0 ? "FFFFFF" : "F8FAFC";
        return `<a:tr h="${inToEmu(bodyHIn)}">${row.map(c => mkCellXml(c, zebra, 7.3, false)).join("")}</a:tr>`;
      }).join("");

      return `<p:graphicFrame>
        <p:nvGraphicFramePr>
          <p:cNvPr id="${id}" name="${xmlEsc(name)}"/>
          <p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr>
          <p:nvPr/>
        </p:nvGraphicFramePr>
        <p:xfrm><a:off x="${inToEmu(xIn)}" y="${inToEmu(yIn)}"/><a:ext cx="${inToEmu(wIn)}" cy="${inToEmu(hdrHIn + bodyHIn * Math.max(1, totalRows - 1))}"/></p:xfrm>
        <a:graphic>
          <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
            <a:tbl>
              <a:tblPr firstRow="1" bandRow="1"><a:effectLst/></a:tblPr>
              <a:tblGrid>${gridXml}</a:tblGrid>
              ${hdrRowXml}
              ${bodyRowsXml}
            </a:tbl>
          </a:graphicData>
        </a:graphic>
      </p:graphicFrame>`;
    }

    function buildSlide6Part1NativeXml(): string {
      const filteredParts = snap.parts.filter((r: any) => matchesMFAndLine(r.mf, r.line));
      const mfDeltaMap: Record<string, any> = {};
      filteredParts.forEach((r: any) => {
        if (!mfDeltaMap[r.mf]) mfDeltaMap[r.mf] = { mf: r.mf, is_mach: r.is_machining, cq: 0, cv: 0 };
        mfDeltaMap[r.mf].cq += r.delta_cumm_q;
        mfDeltaMap[r.mf].cv += r.delta_cumm_v;
      });

      const bodyRows: NativePptCell[][] = [];
      Object.values(mfDeltaMap).forEach((g: any) => {
        const devs = (DEV_LIST || []).filter(d =>
          d["Mini Factory"] === g.mf &&
          (!d["Product Number"] || d["Product Number"] === "ALL" || d["Level"] === "MF") &&
          String(d["Status"] || "").trim().toLowerCase() !== "closed"
        );
        devs.forEach((d, idx) => {
          const pNo = String(d["Product Number"] || "").trim();
          const pNm = String(d["Product Name"] || "").trim();
          const scopeLbl = (pNo && pNo !== "ALL") ? (pNm ? `${pNo} (${pNm})` : pNo) : (pNm || "All Products (Common)");
          const cDeltaQ = idx === 0 ? ((g.cq >= 0 ? "+" : "") + fmtQty(g.cq)) : "";
          const cDeltaV = idx === 0 ? (g.is_mach ? "--" : ((g.cv >= 0 ? "+" : "") + fmtVal(g.cv))) : "";
          const cat = String(d["4M Category"] || "--");
          const catColor = cat === "Machine" ? "DC2626" : (cat === "Material" ? "D97706" : (cat === "--" ? "64748B" : "2563EB"));
          const due = get4MTargetDueInfo(d);
          const rawTgt = String(d["Target Date"] || "--");
          const tgtTxt = due.label ? `${rawTgt} (${due.label})` : rawTgt;
          const tgtFill = due.status === "OVERDUE" ? "FEE2E2" : (due.status === "DUE_TODAY" ? "FEF3C7" : undefined);
          const tgtColor = due.status === "OVERDUE" ? "B91C1C" : (due.status === "DUE_TODAY" ? "92400E" : "334155");

          bodyRows.push([
            { text: idx === 0 ? g.mf : `↳ ${g.mf}`, bold: true },
            { text: cDeltaQ, bold: true, align: "r", color: cDeltaQ.startsWith("-") ? "DC2626" : "059669" },
            { text: cDeltaV, bold: true, align: "r", color: cDeltaV.startsWith("-") ? "DC2626" : "059669" },
            { text: scopeLbl, color: "475569" },
            { text: cat, bold: true, align: "c", color: catColor },
            { text: String(d["Issues"] || "--") },
            { text: String(d["Action Taken"] || "--") },
            { text: String(d["Responsible"] || "--") },
            { text: tgtTxt, align: "c", bold: due.status === "OVERDUE" || due.status === "DUE_TODAY", color: tgtColor, fill: tgtFill },
          ]);
        });
      });

      const cappedRows = bodyRows.slice(0, 7);
      if (cappedRows.length === 0) {
        cappedRows.push([
          { text: "--", align: "c", color: "64748B" },
          { text: "--", align: "c", color: "64748B" },
          { text: "--", align: "c", color: "64748B" },
          { text: "All Products", color: "64748B" },
          { text: "--", align: "c", color: "64748B" },
          { text: "No open MiniFactory-level 4M deviations logged.", color: "64748B" },
          { text: "--", color: "64748B" },
          { text: "--", color: "64748B" },
          { text: "--", align: "c", color: "64748B" },
        ]);
      }

      const headers: NativePptCell[] = [
        { text: "Mini Factory", align: "l" },
        { text: "Cumm Delta (Qty)", align: "r" },
        { text: "Cumm Delta (Val)", align: "r" },
        { text: "Scope", align: "l" },
        { text: "4M", align: "c" },
        { text: "Issues / Root Cause", align: "l" },
        { text: "Action Taken", align: "l" },
        { text: "Responsible", align: "l" },
        { text: "Target Date", align: "c" },
      ];
      const widths = [1.0, 0.95, 1.0, 1.35, 0.72, 3.2, 2.7, 1.02, 0.95]; // sum = 12.89"
      return (
        makeTextBoxXml(10, "M4P1Hdr", 0.22, 0.72, 12.89, 0.30,
          makeParaXml("PART 1: MINIFACTORY OVERALL LEVEL — 4M DEVIATION & ROOT CAUSE (ALL PRODUCTS / COMMON)  |  Editable Native Table", 9.5, true, "FFFFFF", "l"),
          "17365D"
        ) +
        buildNativePptxTableXml(11, "M4Part1Table", 0.22, 1.02, 12.89, 2.52, widths, headers, cappedRows)
      );
    }

    function buildSlide6Part2NativeXml(): string {
      const filteredParts = snap.parts.filter((r: any) => matchesMFAndLine(r.mf, r.line));
      const sortedParts = [...filteredParts]
        .sort((a: any, b: any) => a.delta_day_v - b.delta_day_v || a.delta_day_q - b.delta_day_q)
        .slice(0, 8);

      const headers: NativePptCell[] = [
        { text: "MF", align: "l" },
        { text: "Product No.", align: "l" },
        { text: "Product Name", align: "l" },
        { text: "Day Plan", align: "r" },
        { text: "Day Act", align: "r" },
        { text: "Date Delta", align: "r" },
        { text: "4M Category", align: "c" },
        { text: "Issues", align: "l" },
        { text: "Action Taken", align: "l" },
        { text: "Responsible", align: "l" },
        { text: "Target Date", align: "c" },
        { text: "Recoverable?", align: "c" },
        { text: "Escalation", align: "c" },
      ];
      const widths = [0.50, 0.78, 1.35, 0.58, 0.58, 0.65, 0.66, 1.90, 2.05, 0.95, 0.90, 0.74, 1.25]; // sum = 12.89"

      const bodyRows: NativePptCell[][] = sortedParts.map((p: any) => {
        const allPartDevs = (p.devs || []);
        const openDevs = allPartDevs.filter((d: any) => isOpen4MStatus(d));
        const pool = openDevs.length > 0 ? openDevs : allPartDevs;
        const dev = pool.find((d: any) => is4MForSelectedDate(d, snap.selDate)) || pool[0] || {};
        const cat4m = String(dev["4M Category"] || "--");
        const catColor = cat4m === "Machine" ? "DC2626" : (cat4m === "Material" ? "D97706" : (cat4m === "--" ? "64748B" : "2563EB"));
        const recTxt = String(dev["Recoverable"] || "--");
        const escTxt = String(dev["Escalation"] || "None");
        const due = get4MTargetDueInfo(dev);
        const rawTgt = String(dev["Target Date"] || "--");
        const tgtTxt = due.label ? `${rawTgt} (${due.label})` : rawTgt;
        const tgtFill = due.status === "OVERDUE" ? "FEE2E2" : (due.status === "DUE_TODAY" ? "FEF3C7" : undefined);
        const tgtColor = due.status === "OVERDUE" ? "B91C1C" : (due.status === "DUE_TODAY" ? "92400E" : "334155");

        return [
          { text: String(p.mf), bold: true },
          { text: String(p.part), bold: true, color: "2563EB" },
          { text: String(p.name) },
          { text: fmtQty(p.day_plan_q), align: "r" },
          { text: fmtQty(p.day_act_q), align: "r", color: "059669" },
          { text: (p.delta_day_q >= 0 ? "+" : "") + fmtQty(p.delta_day_q), align: "r", bold: true, color: p.delta_day_q < 0 ? "DC2626" : "059669" },
          { text: cat4m, align: "c", bold: cat4m !== "--", color: catColor },
          { text: String(dev["Issues"] || "--") },
          { text: String(dev["Action Taken"] || "--") },
          { text: String(dev["Responsible"] || "--") },
          { text: tgtTxt, align: "c", bold: due.status === "OVERDUE" || due.status === "DUE_TODAY", color: tgtColor, fill: tgtFill },
          { text: recTxt, align: "c", bold: recTxt !== "--", color: recTxt === "No" ? "DC2626" : (recTxt === "Yes" ? "059669" : "64748B") },
          { text: escTxt, align: "c", bold: escTxt !== "None" && escTxt !== "--", color: (escTxt && escTxt !== "None" && escTxt !== "--") ? "DC2626" : "475569" },
        ];
      });

      if (bodyRows.length === 0) {
        bodyRows.push(headers.map((_, ci) => ({
          text: ci === 7 ? "No product delta rows for selected date." : "--",
          align: "c" as const,
          color: "64748B",
        })));
      }

      return (
        makeTextBoxXml(12, "M4P2Hdr", 0.22, 3.68, 12.89, 0.30,
          makeParaXml(`PART 2: MINIFACTORY-WISE PRODUCT LEVEL — TOP 8 BY DATE DELTA VALUE (SELECTED DATE: ${snap.displayDate})  |  Unit : Qty  |  Editable Native Table`, 9.2, true, "FFFFFF", "l"),
          "0F766E"
        ) +
        buildNativePptxTableXml(13, "M4Part2Table", 0.22, 3.98, 12.89, 2.94, widths, headers, bodyRows)
      );
    }

    let ddmmyyyy = snap.displayDate || "";
    if (snap.selDate && snap.selDate.includes("-")) {
      const parts = snap.selDate.split("-");
      if (parts.length === 3) ddmmyyyy = `${parts[2]}-${parts[1]}-${parts[0]}`;
    }
    const mfScope = STATE.mf === "ALL" ? "All Mini Factories (MF1, MF2, MF3, Machining)" : `Mini Factory: ${STATE.mf}`;
    const dateWorkLine = `Date: ${snap.displayDate}  |  Working: ${snap.elapsedWorkDays}/${snap.totWorkDays} (${snap.prorataPct}%)  |  ${mfScope}`;

    const inToEmu = (v: number) => Math.round(v * 914400);

    function makeParaXml(text: string, szPt: number, bold: boolean, colorHex: string, align = "l") {
      if (!text) return `<a:p><a:pPr algn="${align}"/><a:endParaRPr lang="en-US" sz="${Math.round(szPt * 100)}"/></a:p>`;
      return `<a:p><a:pPr algn="${align}"/><a:r><a:rPr lang="en-US" sz="${Math.round(szPt * 100)}" b="${bold ? "1" : "0"}"><a:solidFill><a:srgbClr val="${colorHex}"/></a:solidFill><a:latin typeface="Segoe UI"/></a:rPr><a:t>${xmlEsc(text)}</a:t></a:r></a:p>`;
    }

    function makeTextBoxXml(id: number, name: string, x: number, y: number, w: number, h: number, parasXml: string, fillHex: string | null = null) {
      const fillXml = fillHex ? `<a:solidFill><a:srgbClr val="${fillHex}"/></a:solidFill>` : `<a:noFill/>`;
      return `<p:sp>
        <p:nvSpPr><p:cNvPr id="${id}" name="${xmlEsc(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="${inToEmu(x)}" y="${inToEmu(y)}"/><a:ext cx="${inToEmu(w)}" cy="${inToEmu(h)}"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
          ${fillXml}<a:ln><a:noFill/></a:ln>
        </p:spPr>
        <p:txBody><a:bodyPr wrap="square" lIns="91440" tIns="45720" rIns="91440" bIns="45720"/><a:lstStyle/>${parasXml}</p:txBody>
      </p:sp>`;
    }

    function makeSlideHeaderXml(headerTitle: string, subLine: string, unitBadgeText: string, bgHex: string) {
      return (
        makeTextBoxXml(2, "HdrBg", 0, 0, 13.333, 0.64, makeParaXml("", 10, false, bgHex), bgHex) +
        makeTextBoxXml(3, "HdrTitle", 0.22, 0.04, 9.6, 0.34, makeParaXml(headerTitle, 14.5, true, "FFFFFF", "l")) +
        makeTextBoxXml(4, "HdrSub", 0.22, 0.36, 9.8, 0.25, makeParaXml(subLine, 9.5, false, "E2E8F0", "l")) +
        makeTextBoxXml(5, "UnitBadge", 9.85, 0.10, 3.26, 0.44, makeParaXml(unitBadgeText, 12, true, "17365D", "c"), "FACC15")
      );
    }

    function makePicXml(id: number, name: string, rId: string, x: number, y: number, w: number, h: number) {
      return `<p:pic>
        <p:nvPicPr><p:cNvPr id="${id}" name="${xmlEsc(name)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
        <p:spPr><a:xfrm><a:off x="${inToEmu(x)}" y="${inToEmu(y)}"/><a:ext cx="${inToEmu(w)}" cy="${inToEmu(h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
      </p:pic>`;
    }

    function wrapSlideXml(bgHex: string, shapesXml: string) {
      return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bgHex}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      ${shapesXml}
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;
    }

    const s1Shapes =
      makeTextBoxXml(2, "Accent", 0, 0, 13.333, 0.25, makeParaXml("", 10, false, "17365D"), "17365D") +
      makeTextBoxXml(3, "Title", 0.85, 2.25, 11.6, 1.4,
        makeParaXml(`Daily Production Report : ${ddmmyyyy}`, 36, true, "17365D", "l") +
        makeParaXml("EXECUTIVE PRODUCTION UPDATE", 18, true, "2563EB", "l")
      ) +
      makeTextBoxXml(4, "Meta", 0.85, 3.85, 11.6, 1.0,
        makeParaXml(dateWorkLine, 13, false, "475569", "l") +
        makeParaXml("Metric : Value ( mINR) & Metric : Quantity (Nos)  |  4M Deviation & Root Cause", 12, true, "0F766E", "l") +
        makeParaXml("Version: Executive_Summary_Combined_v33.py", 8.5, false, "94A3B8", "l")
      ) +
      makeTextBoxXml(5, "FooterBar", 0, 7.15, 13.333, 0.35,
        makeParaXml("KSPG Automotive India Pvt. Ltd.  |  Daily Production MIS", 10, true, "FFFFFF", "r"),
        "17365D"
      );
    const slide1Xml = wrapSlideXml("FFFFFF", s1Shapes);

    const s2Shapes =
      makeSlideHeaderXml(
        "Daily Production performance report - Plant level",
        dateWorkLine,
        `Metric : Value (${scaleUnitLabel()})`,
        "17365D"
      ) +
      (val1A ? makePicXml(6, "Val1A", "rId2", 0.22, 0.74, 6.38, 3.04) : "") +
      (val1B ? makePicXml(7, "Val1B", "rId3", 0.22, 3.88, 6.38, 3.04) : "") +
      (valWk ? makePicXml(8, "ValWk", "rId4", 6.72, 0.74, 6.38, 3.04) : "") +
      (imgDeltaValChart ? makePicXml(9, "ValDeltaLine", "rId5", 6.72, 3.88, 6.38, 3.04) : "") +
      makeTextBoxXml(10, "Ftr2L", 0.22, 7.05, 8.5, 0.35, makeParaXml("Value are based on Sales Rate  •  v33", 8.5, false, "64748B", "l")) +
      makeTextBoxXml(11, "Ftr2R", 10.5, 7.05, 2.6, 0.35, makeParaXml("Value 1 / 2", 10, true, "17365D", "r"));
    const slide2Xml = wrapSlideXml("F1F5F9", s2Shapes);

    const s3Shapes =
      makeSlideHeaderXml(
        "Daily production performance report - Minifactory level",
        dateWorkLine,
        `Metric : Value (${scaleUnitLabel()})`,
        "17365D"
      ) +
      (valM1 ? makePicXml(6, "ValM1", "rId2", 0.22, 0.74, 6.38, 3.04) : "") +
      (valM2 ? makePicXml(7, "ValM2", "rId3", 6.72, 0.74, 6.38, 3.04) : "") +
      (valM3 ? makePicXml(8, "ValM3", "rId4", 0.22, 3.88, 6.38, 3.04) : "") +
      (valMC ? makePicXml(9, "ValMC", "rId5", 6.72, 3.88, 6.38, 3.04) : "") +
      makeTextBoxXml(10, "Ftr3L", 0.22, 7.05, 8.5, 0.35, makeParaXml("Value are based on Sales Rate  •  v33", 8.5, false, "64748B", "l")) +
      makeTextBoxXml(11, "Ftr3R", 10.5, 7.05, 2.6, 0.35, makeParaXml("Value 2 / 2", 10, true, "17365D", "r"));
    const slide3Xml = wrapSlideXml("F1F5F9", s3Shapes);

    const s4Shapes =
      makeSlideHeaderXml(
        "Daily Production performance report - Plant level",
        dateWorkLine,
        "Metric : Quantity (Nos)",
        "0F766E"
      ) +
      (qty1A ? makePicXml(6, "Qty1A", "rId2", 0.22, 0.74, 6.38, 3.04) : "") +
      (qty1B ? makePicXml(7, "Qty1B", "rId3", 0.22, 3.88, 6.38, 3.04) : "") +
      (qtyWk ? makePicXml(8, "QtyWk", "rId4", 6.72, 0.74, 6.38, 3.04) : "") +
      (imgDeltaQtyChart ? makePicXml(9, "QtyDeltaLine", "rId5", 6.72, 3.88, 6.38, 3.04) : "") +
      makeTextBoxXml(10, "Ftr4L", 0.22, 7.05, 8.5, 0.35, makeParaXml("Quantity (Nos) — Production Plan vs MB51 Actuals", 10, true, "475569", "l")) +
      makeTextBoxXml(11, "Ftr4R", 10.5, 7.05, 2.6, 0.35, makeParaXml("Quantity 1 / 2", 10, true, "0F766E", "r"));
    const slide4Xml = wrapSlideXml("F1F5F9", s4Shapes);

    const s5Shapes =
      makeSlideHeaderXml(
        "Daily production performance report - Minifactory level",
        dateWorkLine,
        "Metric : Quantity (Nos)",
        "0F766E"
      ) +
      (qtyM1 ? makePicXml(6, "QtyM1", "rId2", 0.22, 0.74, 6.38, 3.04) : "") +
      (qtyM2 ? makePicXml(7, "QtyM2", "rId3", 6.72, 0.74, 6.38, 3.04) : "") +
      (qtyM3 ? makePicXml(8, "QtyM3", "rId4", 0.22, 3.88, 6.38, 3.04) : "") +
      (qtyMC ? makePicXml(9, "QtyMC", "rId5", 6.72, 3.88, 6.38, 3.04) : "") +
      makeTextBoxXml(10, "Ftr5L", 0.22, 7.05, 8.5, 0.35, makeParaXml("Quantity (Nos) — MF1, MF2, MF3 & Machining", 10, true, "475569", "l")) +
      makeTextBoxXml(11, "Ftr5R", 10.5, 7.05, 2.6, 0.35, makeParaXml("Quantity 2 / 2", 10, true, "0F766E", "r"));
    const slide5Xml = wrapSlideXml("F1F5F9", s5Shapes);

    const s6Shapes =
      makeSlideHeaderXml(
        "4M Deviation & Root Cause — Minifactory & Product Level",
        dateWorkLine,
        "Unit : Qty",
        "17365D"
      ) +
      buildSlide6Part1NativeXml() +
      buildSlide6Part2NativeXml() +
      makeTextBoxXml(8, "Ftr6L", 0.22, 7.05, 8.5, 0.35, makeParaXml("Part 1: MiniFactory Level  |  Part 2: MiniFactory-Wise Product Level Top 8 by Date Delta Val (Native Editable Tables)", 9.5, true, "475569", "l")) +
      makeTextBoxXml(9, "Ftr6R", 10.5, 7.05, 2.6, 0.35, makeParaXml("4M & Root Cause", 10, true, "17365D", "r"));
    const slide6Xml = wrapSlideXml("F1F5F9", s6Shapes);

    const s7Shapes =
      makeTextBoxXml(2, "DiscHdr", 0.85, 1.5, 11.6, 0.7, makeParaXml("Disclaimer", 28, true, "17365D", "l")) +
      makeTextBoxXml(3, "DiscBody", 0.85, 2.4, 11.6, 2.8,
        makeParaXml(
          "The contents of this document are to be considered confidential information, and may not be published, reproduced, copied, or disclosed to any unauthorized person. Rheinmetall does not guarantee the accuracy or completeness of the information contained in this document, nor of that contained in any other document provided at any other time. While this information has been prepared in good faith, no representation or warranty, express or implied, is or will be made, and no responsibility or liability is or will be accepted.",
          14, false, "334155", "l"
        )
      ) +
      makeTextBoxXml(4, "DiscFtr", 0.85, 6.85, 11.6, 0.4, makeParaXml(`© Rheinmetall  |  ${ddmmyyyy}`, 11, true, "64748B", "l"));
    const slide7Xml = wrapSlideXml("FFFFFF", s7Shapes);

    const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
  <Override PartName="/ppt/slides/slide2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
  <Override PartName="/ppt/slides/slide3.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
  <Override PartName="/ppt/slides/slide4.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
  <Override PartName="/ppt/slides/slide5.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
  <Override PartName="/ppt/slides/slide6.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
  <Override PartName="/ppt/slides/slide7.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.slideLayout+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-theme+xml"/>
</Types>`;

    const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`;

    const presXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  <p:sldIdLst>
    <p:sldId id="256" r:id="rId2"/>
    <p:sldId id="257" r:id="rId3"/>
    <p:sldId id="258" r:id="rId4"/>
    <p:sldId id="259" r:id="rId5"/>
    <p:sldId id="260" r:id="rId6"/>
    <p:sldId id="261" r:id="rId7"/>
    <p:sldId id="262" r:id="rId8"/>
  </p:sldIdLst>
  <p:sldSz cx="${inToEmu(13.333)}" cy="${inToEmu(7.5)}"/>
  <p:notesSz cx="${inToEmu(7.5)}" cy="${inToEmu(10)}"/>
</p:presentation>`;

    const presRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide3.xml"/>
  <Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide4.xml"/>
  <Relationship Id="rId6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide5.xml"/>
  <Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide6.xml"/>
  <Relationship Id="rId8" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide7.xml"/>
</Relationships>`;

    const masterXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
  <p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles>
</p:sldMaster>`;

    const masterRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`;

    const layoutXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
</p:sldLayout>`;

    const layoutRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`;

    const themeXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office Theme">
  <a:themeElements>
    <a:clrScheme name="Office">
      <a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>
      <a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="17365D"/></a:dk2>
      <a:lt2><a:srgbClr val="F1F5F9"/></a:lt2>
      <a:accent1><a:srgbClr val="2563EB"/></a:accent1>
      <a:accent2><a:srgbClr val="0F766E"/></a:accent2>
      <a:accent3><a:srgbClr val="EA580C"/></a:accent3>
      <a:accent4><a:srgbClr val="7C3AED"/></a:accent4>
      <a:accent5><a:srgbClr val="0284C7"/></a:accent5>
      <a:accent6><a:srgbClr val="D97706"/></a:accent6>
      <a:hlink><a:srgbClr val="0563C1"/></a:hlink>
      <a:folHlink><a:srgbClr val="954F72"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="Office"><a:majorFont><a:latin typeface="Segoe UI"/></a:majorFont><a:minorFont><a:latin typeface="Segoe UI"/></a:minorFont></a:fontScheme>
    <a:fmtScheme name="Office"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme>
  </a:themeElements>
</a:theme>`;

    const baseSlideRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
</Relationships>`;

    const s2Rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  ${val1A ? '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/val1A.png"/>' : ""}
  ${val1B ? '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/val1B.png"/>' : ""}
  ${valWk ? '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/valWk.png"/>' : ""}
  ${imgDeltaValChart ? '<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/valDeltaLine.png"/>' : ""}
</Relationships>`;

    const s3Rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  ${valM1 ? '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/valM1.png"/>' : ""}
  ${valM2 ? '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/valM2.png"/>' : ""}
  ${valM3 ? '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/valM3.png"/>' : ""}
  ${valMC ? '<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/valMC.png"/>' : ""}
</Relationships>`;

    const s4Rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  ${qty1A ? '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/qty1A.png"/>' : ""}
  ${qty1B ? '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/qty1B.png"/>' : ""}
  ${qtyWk ? '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/qtyWk.png"/>' : ""}
  ${imgDeltaQtyChart ? '<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/qtyDeltaLine.png"/>' : ""}
</Relationships>`;

    const s5Rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  ${qtyM1 ? '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/qtyM1.png"/>' : ""}
  ${qtyM2 ? '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/qtyM2.png"/>' : ""}
  ${qtyM3 ? '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/qtyM3.png"/>' : ""}
  ${qtyMC ? '<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/qtyMC.png"/>' : ""}
</Relationships>`;

    const s6Rels = baseSlideRels;

    const zipEntries: Array<{ name: string; data: string | Uint8Array }> = [
      { name: "[Content_Types].xml", data: contentTypesXml },
      { name: "_rels/.rels", data: rootRelsXml },
      { name: "ppt/presentation.xml", data: presXml },
      { name: "ppt/_rels/presentation.xml.rels", data: presRelsXml },
      { name: "ppt/slideMasters/slideMaster1.xml", data: masterXml },
      { name: "ppt/slideMasters/_rels/slideMaster1.xml.rels", data: masterRelsXml },
      { name: "ppt/slideLayouts/slideLayout1.xml", data: layoutXml },
      { name: "ppt/slideLayouts/_rels/slideLayout1.xml.rels", data: layoutRelsXml },
      { name: "ppt/theme/theme1.xml", data: themeXml },
      { name: "ppt/slides/slide1.xml", data: slide1Xml },
      { name: "ppt/slides/_rels/slide1.xml.rels", data: baseSlideRels },
      { name: "ppt/slides/slide2.xml", data: slide2Xml },
      { name: "ppt/slides/_rels/slide2.xml.rels", data: s2Rels },
      { name: "ppt/slides/slide3.xml", data: slide3Xml },
      { name: "ppt/slides/_rels/slide3.xml.rels", data: s3Rels },
      { name: "ppt/slides/slide4.xml", data: slide4Xml },
      { name: "ppt/slides/_rels/slide4.xml.rels", data: s4Rels },
      { name: "ppt/slides/slide5.xml", data: slide5Xml },
      { name: "ppt/slides/_rels/slide5.xml.rels", data: s5Rels },
      { name: "ppt/slides/slide6.xml", data: slide6Xml },
      { name: "ppt/slides/_rels/slide6.xml.rels", data: s6Rels },
      { name: "ppt/slides/slide7.xml", data: slide7Xml },
      { name: "ppt/slides/_rels/slide7.xml.rels", data: baseSlideRels },
    ];
    if (val1A) zipEntries.push({ name: "ppt/media/val1A.png", data: dataUrlToUint8Array(val1A) });
    if (val1B) zipEntries.push({ name: "ppt/media/val1B.png", data: dataUrlToUint8Array(val1B) });
    if (valWk) zipEntries.push({ name: "ppt/media/valWk.png", data: dataUrlToUint8Array(valWk) });
    if (imgDeltaValChart) zipEntries.push({ name: "ppt/media/valDeltaLine.png", data: dataUrlToUint8Array(imgDeltaValChart) });
    if (valM1) zipEntries.push({ name: "ppt/media/valM1.png", data: dataUrlToUint8Array(valM1) });
    if (valM2) zipEntries.push({ name: "ppt/media/valM2.png", data: dataUrlToUint8Array(valM2) });
    if (valM3) zipEntries.push({ name: "ppt/media/valM3.png", data: dataUrlToUint8Array(valM3) });
    if (valMC) zipEntries.push({ name: "ppt/media/valMC.png", data: dataUrlToUint8Array(valMC) });

    if (qty1A) zipEntries.push({ name: "ppt/media/qty1A.png", data: dataUrlToUint8Array(qty1A) });
    if (qty1B) zipEntries.push({ name: "ppt/media/qty1B.png", data: dataUrlToUint8Array(qty1B) });
    if (qtyWk) zipEntries.push({ name: "ppt/media/qtyWk.png", data: dataUrlToUint8Array(qtyWk) });
    if (imgDeltaQtyChart) zipEntries.push({ name: "ppt/media/qtyDeltaLine.png", data: dataUrlToUint8Array(imgDeltaQtyChart) });
    if (qtyM1) zipEntries.push({ name: "ppt/media/qtyM1.png", data: dataUrlToUint8Array(qtyM1) });
    if (qtyM2) zipEntries.push({ name: "ppt/media/qtyM2.png", data: dataUrlToUint8Array(qtyM2) });
    if (qtyM3) zipEntries.push({ name: "ppt/media/qtyM3.png", data: dataUrlToUint8Array(qtyM3) });
    if (qtyMC) zipEntries.push({ name: "ppt/media/qtyMC.png", data: dataUrlToUint8Array(qtyMC) });

    const pptxBlob = buildStoredZipBlob(zipEntries);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(pptxBlob);
    a.download = `Daily Production Report ${ddmmyyyy || "Executive_Update"}.pptx`;
    a.click();
  }

  async function runCrmRolloverToDb() {
    const btn = document.getElementById("btn-run-crm-rollover");
    if (btn) btn.textContent = "⏳ Saving to DB...";
    try {
      const res = await apiFetch("/api/crm/run_rollover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          period: STATE.periodYm,
          ref_date: STATE.selectedDate || undefined,
        }),
      });
      if (res.ok) {
        await loadAllDataFromServer(STATE.periodYm);
        if (btn) btn.textContent = "✔ Saved to SQLite DB";
        setTimeout(() => {
          if (btn) btn.textContent = "⚡ Save CRM Rollover to DB";
        }, 2200);
        return;
      }
    } catch { /* ignore */ }
    if (btn) btn.textContent = "⚡ Save CRM Rollover to DB";
  }

  // Client-side strict filename filter (mirrors server allowlist so unmatched files in a folder are skipped before upload)
  const CLIENT_ALLOWED_STEMS = new Set([
    "calendar",
    "crm",
    "demand",
    "exchange rate",
    "exchange_rate",
    "exchangerate",
    "master",
    "mb51",
    "mb52",
    "price",
    "production plan",
    "production_plan",
    "productionplan",
    "critical_rmpm_input",
    "critical rmpm input",
    "critical_rmpm",
    "manpower requirement",
    "manpower_requirement",
    "manpowerrequirement",
    "executive_4m_deviation_log",
    "executive 4m deviation log",
  ]);
  const CLIENT_ALLOWED_EXTS = new Set([".xlsx", ".xls", ".xlsm", ".csv"]);

  function clientMatchesRequiredInput(file: File): { matched: boolean; relPath: string } {
    const relPath = ((file as any).webkitRelativePath || file.name || "").replace(/\\/g, "/");
    const base = (file.name || "").trim();
    if (!base || base.startsWith("~$") || base.startsWith(".")) return { matched: false, relPath };
    const dotIdx = base.lastIndexOf(".");
    if (dotIdx <= 0) return { matched: false, relPath };
    const ext = base.slice(dotIdx).toLowerCase();
    if (!CLIENT_ALLOWED_EXTS.has(ext)) return { matched: false, relPath };
    const stem = base.slice(0, dotIdx).replace(/\s+/g, " ").trim().toLowerCase();
    if (stem.includes("crm_weekly_rollover") || stem.includes("crm weekly rollover")) {
      return { matched: false, relPath };
    }
    if (CLIENT_ALLOWED_STEMS.has(stem)) {
      return { matched: true, relPath };
    }
    // Check if inside MF1 / MF2 / MF3 / Machining folder or explicitly named as unit attendance
    const segs = relPath.split("/").map((s: string) => s.trim().toLowerCase()).filter(Boolean);
    const dirSegs = segs.slice(0, Math.max(0, segs.length - 1));
    for (const seg of dirSegs) {
      if (["mf1", "mf-1", "mf 1", "m1", "mini factory 1", "mf2", "mf-2", "mf 2", "m2", "mini factory 2", "mf3", "mf-3", "mf 3", "m3", "mini factory 3", "machining", "m/c", "mc"].includes(seg) || seg.includes("machining")) {
        return { matched: true, relPath };
      }
    }
    if (/^(mf[\s_-]?[123]|machining)\b/.test(stem)) {
      return { matched: true, relPath };
    }
    return { matched: false, relPath };
  }

  function populatePeriodSelectors(periodsList: any[]) {
    if (Array.isArray(periodsList) && periodsList.length > 0) {
      STATE.periods = periodsList;
    }
    const list = STATE.periods || [];
    const yearsSet = new Set<string>(list.map((p: any) => String(p.year)));
    const activeYr = String(STATE.periodYm || "2026-12").slice(0, 4);
    yearsSet.add(activeYr);
    const yearsSorted = Array.from(yearsSet).sort((a, b) => Number(b) - Number(a));

    // 1. Top Command Bar Year & Month Dropdowns
    const selDbYr = document.getElementById("sel-db-year") as HTMLSelectElement | null;
    const selDbMo = document.getElementById("sel-db-month") as HTMLSelectElement | null;
    if (selDbYr) {
      selDbYr.innerHTML = yearsSorted.map(y => `<option value="${y}">${y}</option>`).join("");
      selDbYr.value = activeYr;
    }
    if (selDbMo) {
      const monthsForYr = list.filter((p: any) => String(p.year) === activeYr);
      if (monthsForYr.length > 0) {
        selDbMo.innerHTML = monthsForYr
          .map((p: any) => `<option value="${escHtml(p.period_ym)}">${escHtml(p.label)} (${p.file_count || 0} files)</option>`)
          .join("");
        selDbMo.value = STATE.periodYm;
      } else {
        selDbMo.innerHTML = `<option value="${escHtml(STATE.periodYm)}">${escHtml(formatYMDisplay(STATE.periodYm))}</option>`;
      }
    }

    // 2. Modal Year Filter Dropdown + Period Chips
    const modalYr = document.getElementById("ifm-year-filter") as HTMLSelectElement | null;
    if (modalYr) {
      const prevYr = modalYr.value;
      modalYr.innerHTML = `<option value="ALL">All Years (${list.length} Months)</option>` +
        yearsSorted.map(y => `<option value="${y}">Year ${y}</option>`).join("");
      modalYr.value = (prevYr && (prevYr === "ALL" || yearsSorted.includes(prevYr))) ? prevYr : "ALL";
    }
    renderModalPeriodChips();
  }

  function renderModalPeriodChips() {
    const chipsBox = document.getElementById("ifm-period-chips");
    if (!chipsBox) return;
    const yrFilter = (document.getElementById("ifm-year-filter") as HTMLSelectElement | null)?.value || "ALL";
    const list = (STATE.periods || []).filter((p: any) => yrFilter === "ALL" || String(p.year) === yrFilter);
    if (!list.length) {
      chipsBox.innerHTML = `<span style="font-size:10.5px;color:var(--text-muted);">No monthly databases found for this year. Use "Open / Create Month" above.</span>`;
      return;
    }
    chipsBox.innerHTML = list.map((p: any) => {
      const isAct = p.period_ym === STATE.periodYm;
      const badgeTxt = p.has_data ? `${p.file_count} files` : "Empty";
      return `
        <button class="ifm-period-chip ${isAct ? "active" : ""}" onclick="switchActivePeriod('${escHtml(p.period_ym)}')">
          <span>${escHtml(p.label)}</span>
          <span class="chip-meta">• ${escHtml(badgeTxt)}</span>
        </button>
      `;
    }).join("");
  }

  async function onDbYearChange(yearStr: string) {
    const matching = (STATE.periods || []).filter((p: any) => String(p.year) === String(yearStr));
    if (matching.length > 0) {
      await switchActivePeriod(matching[0].period_ym);
    }
  }

  async function onDbPeriodChange(periodYm: string) {
    if (!periodYm) return;
    await switchActivePeriod(periodYm);
  }

  async function switchActivePeriod(periodYm: string) {
    STATE.periodYm = periodYm;
    STATE.selectedDate = "";
    STATE.mf = "ALL";
    STATE.line = "ALL";
    STATE.mpYear = "";
    STATE.mpMonth = "";
    setUploadStatusBanner("", "");
    await loadAllDataFromServer(periodYm);
    const modal = document.getElementById("modal-input-folder");
    if (modal && modal.classList.contains("open")) {
      await refreshInputFolderList();
    }
  }

  async function createOrOpenMonthDatabase() {
    const yr = (document.getElementById("ifm-new-year") as HTMLSelectElement | null)?.value || "2026";
    const mo = (document.getElementById("ifm-new-month") as HTMLSelectElement | null)?.value || "12";
    const targetPeriod = `${yr}-${mo}`;
    setUploadStatusBanner("info", `Creating / opening monthly database for ${formatYMDisplay(targetPeriod)}...`);
    try {
      const res = await apiFetch("/api/periods/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ period: targetPeriod }),
      });
      const j = await res.json();
      if (res.ok && j.ok) {
        if (Array.isArray(j.periods)) populatePeriodSelectors(j.periods);
        await switchActivePeriod(targetPeriod);
        setUploadStatusBanner("ok", `✔ Switched to ${formatYMDisplay(targetPeriod)} database. Upload this month's Input Folder below.`);
      } else {
        setUploadStatusBanner("err", escHtml(j.error || "Could not create monthly database."));
      }
    } catch {
      setUploadStatusBanner("err", "Network error while creating monthly database.");
    }
  }

  function setUploadStatusBanner(type: "" | "ok" | "err" | "info", htmlMsg: string) {
    const el = document.getElementById("upload-status-msg");
    if (!el) return;
    el.className = "ifm-status-banner" + (type ? " " + type : "");
    el.innerHTML = htmlMsg;
  }

  function triggerFolderUploadPicker() {
    const inp = document.getElementById("inp-upload-folder") as HTMLInputElement | null;
    if (inp) {
      inp.value = "";
      inp.click();
    }
  }

  function triggerFilesUploadPicker() {
    const inp = document.getElementById("inp-upload-files") as HTMLInputElement | null;
    if (inp) {
      inp.value = "";
      inp.click();
    }
  }

  async function openInputFolderModal() {
    document.getElementById("modal-input-folder")?.classList.add("open");
    await refreshInputFolderList();
  }

  function closeInputFolderModal() {
    document.getElementById("modal-input-folder")?.classList.remove("open");
  }

  function renderInputFolderStatus(j: any) {
    const periodLabel = j.period_label || formatYMDisplay(STATE.periodYm);
    const setTxt = (id: string, txt: string) => {
      const el = document.getElementById(id);
      if (el) el.textContent = txt;
    };

    setTxt("ifm-hdr-sub-lbl", `Active Period: ${periodLabel} — Required Excel inputs & outputs stored in this month's SQLite DB`);
    setTxt("ifm-active-period-badge", periodLabel.toUpperCase());
    setTxt("ifm-db-period-lbl", periodLabel.toUpperCase());
    setTxt("input-folder-path-lbl", j.folder || `/Input/Periods/${STATE.periodYm}`);

    if (Array.isArray(j.periods)) {
      populatePeriodSelectors(j.periods);
    }

    const folderDz = document.getElementById("ifm-folder-dropzone");
    const filesDz = document.getElementById("ifm-files-dropzone");
    const canBulk = Boolean(j.can_bulk_upload);
    if (folderDz) folderDz.style.display = canBulk ? "" : "none";
    if (filesDz) {
      const canAny = canBulk || (j.file_permissions && Object.values(j.file_permissions).some(Boolean));
      filesDz.style.display = canAny ? "" : "none";
    }

    // 1. Standard Input Files 4-Column Status Grid (matching Screenshot 1)
    const stdList = j.standard_inputs || [];
    const presentCount = stdList.filter((s: any) => s.present).length;
    setTxt("ifm-loaded-count-lbl", `${presentCount} / ${stdList.length}`);

    const mpUnits = j.manpower_units || [];
    const mpSummaryTxt = mpUnits.map((u: any) => `${u.unit}: ${u.count}`).join(" | ");
    setTxt("ifm-files-summary-counts", `Manpower Attendance — ${mpSummaryTxt || "No files"}`);

    const gridEl = document.getElementById("ifm-standard-files-grid");
    if (gridEl) {
      gridEl.innerHTML = stdList.map((s: any) => {
        const cls = s.present ? "present" : "missing";
        const icon = s.present ? "✔" : "!";
        const statusTxt = s.present ? `${(Number(s.size || 0) / 1024).toFixed(0)} KB` : "Missing";
        return `
          <div class="ifm-file-card ${cls}" title="${escHtml(s.description || s.name)}">
            <div class="ifm-file-card-top">
              <span class="ifm-file-name">${escHtml(s.name)}</span>
              <span style="font-size:11px;font-weight:900;color:${s.present ? "#059669" : "#dc2626"};">${icon}</span>
            </div>
            <div class="ifm-file-meta">
              <span>${escHtml(statusTxt)}</span>
              <span>${s.required ? "Required" : "Optional"}</span>
            </div>
          </div>
        `;
      }).join("");
    }

    // 2. Live Persistent SQLite DB Store Cards (matching Screenshot 1 bottom section)
    const dbGrid = document.getElementById("ifm-db-stores-grid");
    const dbSum = j.db_summary || {};
    const crmDb = dbSum.crm_rollover || {};
    if (dbGrid) {
      const crmUpdated = crmDb.updated_at ? new Date(crmDb.updated_at).toLocaleString("en-IN") : "Not computed yet";
      dbGrid.innerHTML = `
        <div class="ifm-db-card">
          <div>
            <div class="ifm-db-card-title">CRM Weekly Rollover Output (SQLite DB)</div>
            <div class="ifm-db-card-sub">${crmDb.stored ? `${crmDb.row_count} part rows stored in DB (Ref: ${escHtml(crmDb.ref_date || "--")}) • Updated ${escHtml(crmUpdated)}` : "Will compute & save to SQLite DB automatically upon uploading CRM + Calendar + Mb51"}</div>
          </div>
          <span class="ifm-db-badge">${crmDb.stored ? "Saved in DB" : "Pending"}</span>
        </div>
        <div class="ifm-db-card">
          <div>
            <div class="ifm-db-card-title">4M Deviations, Callouts &amp; Manpower Log (SQLite DB)</div>
            <div class="ifm-db-card-sub">${dbSum.deviations_count || 0} 4M entries • ${dbSum.callouts_count || 0} callout notes • ${dbSum.manpower_actions_count || 0} HR/supervisor logs in ${escHtml(periodLabel)} DB</div>
          </div>
          <span class="ifm-db-badge">Auto-Saved</span>
        </div>
      `;
    }

    // 3. Stored files table inside collapsible section
    const files = j.files || [];
    setTxt("ifm-all-files-cnt", String(files.length));
    const box = document.getElementById("input-folder-files-tbody");
    if (box) {
      if (!files.length) {
        box.innerHTML = `<tr><td colspan="4" class="center" style="padding:14px;color:var(--text-muted);">No files uploaded yet for ${escHtml(periodLabel)}. Click "Upload Entire Input Folder" above.</td></tr>`;
      } else {
        box.innerHTML = files.map((f: any) => {
          const kb = (Number(f.size || 0) / 1024).toFixed(1) + " KB";
          const dt = f.modified ? new Date(f.modified).toLocaleString("en-IN") : "--";
          const rel = f.relPath || f.name;
          const safeRelArg = String(rel).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
          return `
            <tr>
              <td style="font-weight:800;color:var(--blue)">${escHtml(rel)}</td>
              <td class="num">${kb}</td>
              <td>${escHtml(dt)}</td>
              <td class="center">
                <button class="btn-xs" onclick="downloadInputFileAuth('${safeRelArg}')">⬇ Download</button>
              </td>
            </tr>
          `;
        }).join("");
      }
    }

    setTxt(
      "ifm-footer-status",
      `Database: /Input/Periods/${STATE.periodYm}/executive_mis.db (SQLite WAL) — ${presentCount}/${stdList.length} standard inputs loaded.`
    );
  }

  async function downloadInputFileAuth(relPath: string) {
    try {
      const res = await apiFetch(`/api/download_input_file?period=${encodeURIComponent(STATE.periodYm)}&path=${encodeURIComponent(relPath)}`);
      if (!res.ok) {
        setUploadStatusBanner("err", `Download failed (HTTP ${res.status}).`);
        return;
      }
      const blob = await res.blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = relPath.split("/").pop() || "input_file.xlsx";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch {
      setUploadStatusBanner("err", "Network error while downloading file.");
    }
  }

  async function refreshInputFolderList() {
    const box = document.getElementById("input-folder-files-tbody");
    try {
      const res = await apiFetch(`/api/input_files?period=${encodeURIComponent(STATE.periodYm)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = await res.json();
      renderInputFolderStatus(j);
    } catch (e: any) {
      setUploadStatusBanner("err", `Unable to load Input folder status (${escHtml(e?.message || "server unreachable")}). Click Reload to retry.`);
      if (box) {
        box.innerHTML = `<tr><td colspan="4" class="center">Unable to list Input folder files.</td></tr>`;
      }
    }
  }

  async function reloadActivePeriodData() {
    setUploadStatusBanner("info", `Reloading ${formatYMDisplay(STATE.periodYm)} from folder & SQLite database...`);
    await loadAllDataFromServer(STATE.periodYm);
    await refreshInputFolderList();
    setUploadStatusBanner("ok", `✔ Reloaded ${formatYMDisplay(STATE.periodYm)} data & database successfully.`);
  }

  async function handleFolderOrFileUpload(fileList: FileList | null, _isFolder: boolean) {
    if (!fileList || fileList.length === 0) return;

    const allFiles = Array.from(fileList);
    const matchedFiles: Array<{ file: File; relPath: string }> = [];
    const clientSkippedNames: string[] = [];

    allFiles.forEach((file) => {
      const check = clientMatchesRequiredInput(file);
      if (check.matched) {
        matchedFiles.push({ file, relPath: check.relPath });
      } else {
        clientSkippedNames.push(file.name);
      }
    });

    if (matchedFiles.length === 0) {
      setUploadStatusBanner(
        "err",
        `No matching required Excel files found among the ${allFiles.length} selected file(s). Required filenames: Calendar.xlsx, CRM.xlsx, Demand.xlsx, Exchange Rate.xlsx, Master.xlsx, Mb51.xlsx, MB52.xlsx, Price.xlsx, Production Plan.xlsx, Critical_RMPM_Input.xlsx, Manpower Requirement.xlsx, or Manpower Data/MF1..Machining attendance sheets.`
      );
      return;
    }

    setUploadStatusBanner(
      "info",
      `⏳ Uploading ${matchedFiles.length} matched file(s) into ${formatYMDisplay(STATE.periodYm)} (${clientSkippedNames.length} unrelated file(s) ignored)...`
    );

    const fd = new FormData();
    fd.append("period", STATE.periodYm);
    fd.append("isBulk", _isFolder ? "true" : "false");
    fd.append("relPaths", JSON.stringify(matchedFiles.map(m => m.relPath)));
    matchedFiles.forEach((m) => fd.append("files", m.file));

    try {
      const res = await apiFetch("/api/upload_input_files", {
        method: "POST",
        body: fd,
      });
      const j = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
      if (res.ok && j.ok) {
        const totalSkipped = clientSkippedNames.length + Number(j.skipped_count || 0);
        const uploadedList = (j.uploaded || []).map((u: any) => escHtml(u.savedAs)).join(", ");
        setUploadStatusBanner(
          "ok",
          `✔ Uploaded ${j.uploaded_count} matched file(s) to <strong>${escHtml(formatYMDisplay(STATE.periodYm))}</strong> &amp; stored CRM Rollover in SQLite DB` +
          (totalSkipped > 0 ? ` (${totalSkipped} non-matching file(s) automatically skipped)` : "") +
          `.<div style="font-weight:600;font-size:10px;margin-top:3px;opacity:0.9;">Saved: ${uploadedList}</div>`
        );
        if (j.folder_status) {
          renderInputFolderStatus(j.folder_status);
        } else {
          await refreshInputFolderList();
        }
        await loadAllDataFromServer(STATE.periodYm);
      } else {
        setUploadStatusBanner("err", `Upload failed: ${escHtml(j.error || "Unexpected server error")}`);
      }
    } catch (e: any) {
      setUploadStatusBanner("err", `Upload error: ${escHtml(e?.message || "Connection failed")}`);
    }
  }

  async function loadAllDataFromServer(targetPeriod?: string) {
    if (!AUTH_TOKEN) return;
    const reqPeriod = targetPeriod || STATE.periodYm || "2026-12";
    const res = await apiFetch(`/api/data?period=${encodeURIComponent(reqPeriod)}`);
    if (!res.ok) return;
    DATA = await res.json();
    if (DATA?.meta?.period_ym) {
      STATE.periodYm = DATA.meta.period_ym;
    }
    if (Array.isArray(DATA?.meta?.periods)) {
      populatePeriodSelectors(DATA.meta.periods);
    }
    DEV_LIST = Array.isArray(DATA.deviations) ? [...DATA.deviations] : [];
    TODAY_ESC_LIST = Array.isArray(DATA.today_escalations) ? [...DATA.today_escalations] : [];
    CALLOUT_NOTES = Array.isArray(DATA.callouts) ? [...DATA.callouts] : [];
    MANPOWER_ACTIONS = DATA.manpower_actions || {};
    const kpiBtn = document.getElementById("btn-kpi-toggle");
    if (kpiBtn) kpiBtn.textContent = STATE.kpiHidden ? "👁️ Show KPIs" : "👁️ Hide KPIs";
    const selTgt = document.getElementById("sel-target-src") as HTMLSelectElement | null;
    if (selTgt) selTgt.value = STATE.targetSrc;
    populateDropdowns();
    {
      const calArr: any[] = DATA?.meta?.calendar || [];
      if (calArr.length) {
        STATE.dateRangeStart = String(calArr[0].date);
        STATE.dateRangeEnd = STATE.selectedDate || String(DATA?.meta?.default_ref_date || calArr[calArr.length - 1].date);
        STATE.dateRangePreset = "MTD";
      }
    }
    if (CURRENT_USER) {
      enforceRoleDefaultFilters(CURRENT_USER);
    }
    syncDateRangeControls();
    renderAll();

    const subMeta = document.getElementById("hdr-sub-meta");
    if (subMeta && DATA?.meta && CURRENT_USER?.role !== "TEAM_LEADER") {
      const pLbl = DATA.meta.period_label || formatYMDisplay(STATE.periodYm);
      const missing = DATA.meta.missing_files || [];
      if (missing.length > 0) {
        subMeta.textContent = `Period: ${pLbl} (Empty DB — Missing: ${missing.join(", ")} • Click "Input Folder & Monthly DB" to upload)`;
      } else {
        subMeta.textContent = `Period: ${pLbl} • Monthly SQLite DB Active • ${DATA.products?.length || 0} Products • Cutoff: ${CAL_MAP[STATE.selectedDate]?.display || STATE.selectedDate || "--"}`;
      }
    }
  }

  // ============================================================================
  // TAB 9: PRODUCTION PLANNER VIEW (MANUAL SHIFT INPUT + DIRECT EXCEL UPLOAD)
  // ============================================================================
  let PLANNER_VISIBLE_ROWS: any[] = [];
  let TL_VISIBLE_ROWS: any[] = [];

  function applyFreshPayload(payload: any) {
    if (!payload) return;
    DATA = payload;
    if (DATA?.meta?.period_ym) STATE.periodYm = DATA.meta.period_ym;
    if (Array.isArray(DATA?.meta?.periods)) populatePeriodSelectors(DATA.meta.periods);
    DEV_LIST = Array.isArray(DATA.deviations) ? [...DATA.deviations] : [];
    TODAY_ESC_LIST = Array.isArray(DATA.today_escalations) ? [...DATA.today_escalations] : [];
    CALLOUT_NOTES = Array.isArray(DATA.callouts) ? [...DATA.callouts] : [];
    MANPOWER_ACTIONS = DATA.manpower_actions || {};
    populateDropdowns();
    renderAll();
  }

  function setRoleBanner(elId: string, kind: "ok" | "err" | "info" | "", htmlMsg: string) {
    const el = document.getElementById(elId);
    if (!el) return;
    if (!kind) {
      el.className = "role-status-banner";
      el.innerHTML = "";
      return;
    }
    el.className = `role-status-banner ${kind}`;
    el.innerHTML = htmlMsg;
  }

  function onPlannerFilterChange() {
    const selDate = document.getElementById("sel-pl-date") as HTMLSelectElement | null;
    const selMf = document.getElementById("sel-pl-mf") as HTMLSelectElement | null;
    if (selDate && selDate.value) STATE.plannerDate = selDate.value;
    if (selMf) STATE.plannerMf = selMf.value || "ALL";
    setRoleBanner("pl-status-msg", "", "");
    renderPlannerTab();
  }

  function togglePlannerAddForm() {
    const box = document.getElementById("pl-add-row-box");
    if (!box) return;
    box.classList.toggle("open");
    if (box.classList.contains("open") && STATE.plannerMf && STATE.plannerMf !== "ALL") {
      const addMf = document.getElementById("pl-add-mf") as HTMLSelectElement | null;
      if (addMf) addMf.value = STATE.plannerMf;
    }
  }

  function onPlannerPartPresetChange() {
    const sel = document.getElementById("pl-add-preset") as HTMLSelectElement | null;
    if (!sel || !sel.value) return;
    try {
      const obj = JSON.parse(sel.value);
      const mfEl = document.getElementById("pl-add-mf") as HTMLSelectElement | null;
      const lnEl = document.getElementById("pl-add-line") as HTMLInputElement | null;
      const ptEl = document.getElementById("pl-add-part") as HTMLInputElement | null;
      const nmEl = document.getElementById("pl-add-name") as HTMLInputElement | null;
      if (mfEl && obj.mf) mfEl.value = obj.mf;
      if (lnEl) lnEl.value = obj.line || obj.mf || "";
      if (ptEl) ptEl.value = obj.part || "";
      if (nmEl) nmEl.value = obj.name || "";
    } catch {
      /* ignore malformed option */
    }
  }

  function updatePlannerSummaryLive() {
    let totA = 0;
    let totB = 0;
    let totC = 0;
    const mfSet = new Set<string>();
    PLANNER_VISIBLE_ROWS.forEach((r, idx) => {
      const a = Math.max(0, Number((document.getElementById(`pl-a-${idx}`) as HTMLInputElement | null)?.value ?? r.shift_a) || 0);
      const b = Math.max(0, Number((document.getElementById(`pl-b-${idx}`) as HTMLInputElement | null)?.value ?? r.shift_b) || 0);
      const c = Math.max(0, Number((document.getElementById(`pl-c-${idx}`) as HTMLInputElement | null)?.value ?? r.shift_c) || 0);
      const rowTot = a + b + c;
      totA += a;
      totB += b;
      totC += c;
      if (rowTot > 0 && r.mf) mfSet.add(r.mf);
      const totCell = document.getElementById(`pl-tot-${idx}`);
      if (totCell) totCell.textContent = fmtQty(rowTot);
    });
    const grand = totA + totB + totC;
    const dateLbl = CAL_MAP[STATE.plannerDate]?.display || STATE.plannerDate || "--";

    const setTxt = (id: string, v: string) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    setTxt("pl-kpi-date-pill", dateLbl);
    setTxt("pl-kpi-sh-a", fmtQty(totA));
    setTxt("pl-kpi-sh-b", fmtQty(totB));
    setTxt("pl-kpi-sh-c", fmtQty(totC));
    setTxt("pl-kpi-total", fmtQty(grand));
    setTxt("pl-kpi-sh-a-pct", grand > 0 ? `${((totA / grand) * 100).toFixed(1)}%` : "0%");
    setTxt("pl-kpi-sh-b-pct", grand > 0 ? `${((totB / grand) * 100).toFixed(1)}%` : "0%");
    setTxt("pl-kpi-sh-c-pct", grand > 0 ? `${((totC / grand) * 100).toFixed(1)}%` : "0%");
    setTxt("pl-kpi-cnt-pill", `${PLANNER_VISIBLE_ROWS.length} Products`);
    setTxt("pl-kpi-mfs", mfSet.size ? Array.from(mfSet).join(", ") : "None");

    const tf = document.getElementById("tf-planner");
    if (tf) {
      tf.innerHTML = `<tr>
        <td colspan="4">TOTAL (${PLANNER_VISIBLE_ROWS.length} Products • ${escHtml(dateLbl)})</td>
        <td class="num">${fmtQty(totA)}</td>
        <td class="num">${fmtQty(totB)}</td>
        <td class="num">${fmtQty(totC)}</td>
        <td class="num" style="color:var(--blue);">${fmtQty(grand)}</td>
        <td colspan="3"></td>
      </tr>`;
    }
  }

  function onPlannerInputChange(_idx: number) {
    updatePlannerSummaryLive();
  }

  function renderPlannerTab() {
    if (!DATA) return;
    const tb = document.getElementById("tb-planner");
    if (!tb) return;

    const selDate = document.getElementById("sel-pl-date") as HTMLSelectElement | null;
    if (selDate && STATE.plannerDate) selDate.value = STATE.plannerDate;
    const selMf = document.getElementById("sel-pl-mf") as HTMLSelectElement | null;
    if (selMf) selMf.value = STATE.plannerMf || "ALL";

    const q = ((document.getElementById("inp-pl-search") as HTMLInputElement | null)?.value || "").trim().toLowerCase();
    const allRows: any[] = Array.isArray(DATA.planner_rows) ? DATA.planner_rows : [];

    // Reference Month Plan lookup by Part
    const monthPlanByPart: Record<string, number> = {};
    (DATA.products || []).forEach((p: any) => {
      monthPlanByPart[String(p.part || "").trim()] = Number(p.tot_month_plan_q || 0);
    });

    const filtered = allRows.filter((r: any) => {
      if (STATE.plannerDate && r.date !== STATE.plannerDate) return false;
      if (STATE.plannerMf && STATE.plannerMf !== "ALL") {
        if (normalizeMFShortJS(r.mf) !== normalizeMFShortJS(STATE.plannerMf)) return false;
      }
      if (q) {
        const hay = `${r.mf} ${r.line} ${r.part} ${r.name}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    PLANNER_VISIBLE_ROWS = filtered;

    const dateLbl = CAL_MAP[STATE.plannerDate]?.display || STATE.plannerDate || "--";
    const titleEl = document.getElementById("pl-table-title");
    if (titleEl) {
      titleEl.textContent = `Daily Shift-Level Production Plan — ${dateLbl} (${STATE.plannerMf === "ALL" ? "All Mini Factories" : STATE.plannerMf})`;
    }

    if (filtered.length === 0) {
      tb.innerHTML = `<tr><td colspan="11" class="center" style="padding:20px;color:var(--text-muted);">
        No production plan entries scheduled for <strong>${escHtml(dateLbl)}</strong> (${escHtml(STATE.plannerMf)}).
        Click <strong>+ Add Product Plan Row</strong> to input manually or <strong>Upload Production Plan.xlsx</strong> above.
      </td></tr>`;
      updatePlannerSummaryLive();
      return;
    }

    tb.innerHTML = filtered.map((r: any, idx: number) => {
      const mRef = monthPlanByPart[String(r.part || "").trim()] || 0;
      const srcCls = String(r.source || "EXCEL").toUpperCase() === "MANUAL" ? "manual" : "excel";
      const srcLbl = srcCls === "manual" ? "MANUAL" : "EXCEL";
      const dayTot = Number(r.shift_a || 0) + Number(r.shift_b || 0) + Number(r.shift_c || 0);
      const canEditPlan = canDoAction("A3");
      return `<tr>
        <td><strong>${escHtml(r.mf)}</strong></td>
        <td>${escHtml(r.line || r.mf)}</td>
        <td><code>${escHtml(r.part)}</code></td>
        <td class="wrap-cell">${escHtml(r.name || r.part)}</td>
        <td class="num"><input type="number" min="0" step="1" class="inline-num-inp" id="pl-a-${idx}" value="${Number(r.shift_a || 0)}" oninput="onPlannerInputChange(${idx})" ${canEditPlan ? "" : "disabled"} /></td>
        <td class="num"><input type="number" min="0" step="1" class="inline-num-inp" id="pl-b-${idx}" value="${Number(r.shift_b || 0)}" oninput="onPlannerInputChange(${idx})" ${canEditPlan ? "" : "disabled"} /></td>
        <td class="num"><input type="number" min="0" step="1" class="inline-num-inp" id="pl-c-${idx}" value="${Number(r.shift_c || 0)}" oninput="onPlannerInputChange(${idx})" ${canEditPlan ? "" : "disabled"} /></td>
        <td class="num"><strong id="pl-tot-${idx}" style="color:var(--blue);">${fmtQty(dayTot)}</strong></td>
        <td class="num" style="color:var(--text-muted);">${mRef > 0 ? fmtQty(mRef) : "--"}</td>
        <td class="center"><span class="src-badge ${srcCls}">${srcLbl}</span></td>
        <td class="center" style="white-space:nowrap;">
          ${canEditPlan
            ? `<button class="btn-edit" onclick="saveSinglePlannerRow(${idx})" title="Save this row">Save</button>
               <button class="btn-xs" style="color:var(--red);border-color:var(--red);margin-left:3px;" onclick="deletePlannerRow(${idx})" title="Remove row from date plan">✕</button>`
            : `<span style="font-size:10px;color:var(--text-muted);">View only</span>`}
        </td>
      </tr>`;
    }).join("");

    updatePlannerSummaryLive();
  }

  async function saveSinglePlannerRow(idx: number) {
    const r = PLANNER_VISIBLE_ROWS[idx];
    if (!r) return;
    const sA = Math.max(0, Number((document.getElementById(`pl-a-${idx}`) as HTMLInputElement | null)?.value) || 0);
    const sB = Math.max(0, Number((document.getElementById(`pl-b-${idx}`) as HTMLInputElement | null)?.value) || 0);
    const sC = Math.max(0, Number((document.getElementById(`pl-c-${idx}`) as HTMLInputElement | null)?.value) || 0);
    await persistPlannerRows([{
      date: r.date,
      mf: r.mf,
      line: r.line || r.mf,
      part: r.part,
      name: r.name || r.part,
      shift_a: sA,
      shift_b: sB,
      shift_c: sC,
      total_qty: sA + sB + sC,
    }], `Saved shift plan for ${r.part} (${r.mf}).`);
  }

  async function saveAllPlannerRows() {
    if (!PLANNER_VISIBLE_ROWS.length) {
      setRoleBanner("pl-status-msg", "err", "No visible plan rows to save. Add a row or upload Production Plan.xlsx first.");
      return;
    }
    const rows = PLANNER_VISIBLE_ROWS.map((r, idx) => {
      const sA = Math.max(0, Number((document.getElementById(`pl-a-${idx}`) as HTMLInputElement | null)?.value) || 0);
      const sB = Math.max(0, Number((document.getElementById(`pl-b-${idx}`) as HTMLInputElement | null)?.value) || 0);
      const sC = Math.max(0, Number((document.getElementById(`pl-c-${idx}`) as HTMLInputElement | null)?.value) || 0);
      return {
        date: r.date,
        mf: r.mf,
        line: r.line || r.mf,
        part: r.part,
        name: r.name || r.part,
        shift_a: sA,
        shift_b: sB,
        shift_c: sC,
        total_qty: sA + sB + sC,
      };
    });
    await persistPlannerRows(rows, `Saved ${rows.length} shift-level plan row(s) to ${formatYMDisplay(STATE.periodYm)} database & synced Production Plan.xlsx.`);
  }

  async function addPlannerManualRow() {
    const mf = ((document.getElementById("pl-add-mf") as HTMLSelectElement | null)?.value || "MF1").trim();
    const line = ((document.getElementById("pl-add-line") as HTMLInputElement | null)?.value || mf).trim();
    const part = ((document.getElementById("pl-add-part") as HTMLInputElement | null)?.value || "").trim();
    const name = ((document.getElementById("pl-add-name") as HTMLInputElement | null)?.value || part).trim();
    const sA = Math.max(0, Number((document.getElementById("pl-add-a") as HTMLInputElement | null)?.value) || 0);
    const sB = Math.max(0, Number((document.getElementById("pl-add-b") as HTMLInputElement | null)?.value) || 0);
    const sC = Math.max(0, Number((document.getElementById("pl-add-c") as HTMLInputElement | null)?.value) || 0);

    if (!STATE.plannerDate) {
      setRoleBanner("pl-status-msg", "err", "Please select a Plan Date first.");
      return;
    }
    if (!part) {
      setRoleBanner("pl-status-msg", "err", "Please enter or select a Product Number.");
      return;
    }

    const ok = await persistPlannerRows([{
      date: STATE.plannerDate,
      mf,
      line,
      part,
      name,
      shift_a: sA,
      shift_b: sB,
      shift_c: sC,
      total_qty: sA + sB + sC,
    }], `Added manual shift plan for ${part} (${mf}) on ${CAL_MAP[STATE.plannerDate]?.display || STATE.plannerDate}: Shift A=${sA}, B=${sB}, C=${sC}.`);

    if (ok) {
      ["pl-add-part", "pl-add-name", "pl-add-line"].forEach(id => {
        const el = document.getElementById(id) as HTMLInputElement | null;
        if (el) el.value = "";
      });
      ["pl-add-a", "pl-add-b", "pl-add-c"].forEach(id => {
        const el = document.getElementById(id) as HTMLInputElement | null;
        if (el) el.value = "0";
      });
      const selPre = document.getElementById("pl-add-preset") as HTMLSelectElement | null;
      if (selPre) selPre.value = "";
      document.getElementById("pl-add-row-box")?.classList.remove("open");
    }
  }

  async function persistPlannerRows(rows: any[], successMsg: string): Promise<boolean> {
    setRoleBanner("pl-status-msg", "info", "⏳ Saving shift-level production plan to monthly SQLite DB & recalculating dashboard...");
    try {
      const res = await apiFetch("/api/planner/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ period: STATE.periodYm, rows }),
      });
      const j = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
      if (res.ok && j.ok) {
        if (j.payload) applyFreshPayload(j.payload);
        setRoleBanner("pl-status-msg", "ok", `✔ ${escHtml(successMsg)}`);
        return true;
      }
      setRoleBanner("pl-status-msg", "err", `Save failed: ${escHtml(j.error || "Unexpected server error")}`);
      return false;
    } catch (e: any) {
      setRoleBanner("pl-status-msg", "err", `Network error while saving plan: ${escHtml(e?.message || "Connection failed")}`);
      return false;
    }
  }

  async function deletePlannerRow(idx: number) {
    const r = PLANNER_VISIBLE_ROWS[idx];
    if (!r) return;
    setRoleBanner("pl-status-msg", "info", `⏳ Removing ${escHtml(r.part)} (${escHtml(r.mf)}) from ${escHtml(r.date)} plan...`);
    try {
      const res = await apiFetch("/api/planner/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ period: STATE.periodYm, date: r.date, mf: r.mf, part: r.part }),
      });
      const j = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
      if (res.ok && j.ok) {
        if (j.payload) applyFreshPayload(j.payload);
        setRoleBanner("pl-status-msg", "ok", `✔ Removed ${escHtml(r.part)} (${escHtml(r.mf)}) from ${escHtml(r.date)} plan.`);
      } else {
        setRoleBanner("pl-status-msg", "err", `Delete failed: ${escHtml(j.error || "Unexpected error")}`);
      }
    } catch (e: any) {
      setRoleBanner("pl-status-msg", "err", `Network error while deleting row: ${escHtml(e?.message || "Connection failed")}`);
    }
  }

  function triggerPlannerExcelUpload() {
    const inp = document.getElementById("inp-pl-upload-xlsx") as HTMLInputElement | null;
    if (inp) {
      inp.value = "";
      inp.click();
    }
  }

  async function handlePlannerExcelUpload(fileList: FileList | null) {
    if (!fileList || !fileList.length) return;
    const file = fileList[0];
    setRoleBanner("pl-status-msg", "info", `⏳ Uploading & importing <strong>${escHtml(file.name)}</strong> into ${escHtml(formatYMDisplay(STATE.periodYm))}...`);
    const fd = new FormData();
    fd.append("period", STATE.periodYm);
    fd.append("file", file);
    try {
      const res = await apiFetch("/api/planner/upload", { method: "POST", body: fd });
      const j = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
      if (res.ok && j.ok) {
        if (j.payload) applyFreshPayload(j.payload);
        setRoleBanner("pl-status-msg", "ok", `✔ Imported <strong>${Number(j.imported_count || 0)}</strong> shift-level plan rows from <strong>${escHtml(j.file_name || file.name)}</strong> into ${escHtml(formatYMDisplay(STATE.periodYm))}.`);
      } else {
        setRoleBanner("pl-status-msg", "err", `Upload failed: ${escHtml(j.error || "Invalid Production Plan file")}`);
      }
    } catch (e: any) {
      setRoleBanner("pl-status-msg", "err", `Upload error: ${escHtml(e?.message || "Connection failed")}`);
    }
  }

  // ============================================================================
  // TAB 10: TEAM LEADER SHIFT PRODUCTION ENTRY VIEW
  // ============================================================================
  // ============================================================================
  // TAB 10: TEAM LEADER SHIFT PRODUCTION ENTRY VIEW (STRICT MF & SHIFT SCOPED)
  // ============================================================================
  function onTLFilterChange() {
    const selDate = document.getElementById("sel-tl-date") as HTMLSelectElement | null;
    const selMf = document.getElementById("sel-tl-mf") as HTMLSelectElement | null;
    if (selDate && selDate.value) STATE.tlDate = selDate.value;
    if (CURRENT_USER?.role === "TEAM_LEADER") {
      STATE.tlMf = CURRENT_USER.assigned_mf;
    } else if (selMf) {
      STATE.tlMf = selMf.value || "ALL";
    }
    setRoleBanner("tl-status-msg", "", "");
    renderTeamLeaderTab();
  }

  function onTLNameInput(val: string) {
    if (CURRENT_USER?.role === "TEAM_LEADER") return;
    STATE.tlName = String(val || "").trim();
  }

  function setTLShift(shift: "A" | "B" | "C") {
    if ((CURRENT_USER?.role === "TEAM_LEADER" || CURRENT_USER?.role === "SHIFT_SUPERVISOR") && CURRENT_USER.assigned_shift !== "ALL") {
      shift = CURRENT_USER.assigned_shift as "A" | "B" | "C";
    }
    STATE.tlShift = shift;
    (["A", "B", "C"] as const).forEach((s) => {
      document.getElementById(`btn-tl-shift-${s}`)?.classList.toggle("active", s === shift);
    });
    setRoleBanner("tl-status-msg", "", "");
    renderTeamLeaderTab();
  }

  function updateTLSummaryLive() {
    let totPlan = 0;
    let totAct = 0;
    let totScrap = 0;
    let totDt = 0;
    let loggedCnt = 0;

    TL_VISIBLE_ROWS.forEach((row, idx) => {
      const plan = Number(row.plan_qty || 0);
      const actInp = document.getElementById(`tl-act-${idx}`) as HTMLInputElement | null;
      const scrapInp = document.getElementById(`tl-scrap-${idx}`) as HTMLInputElement | null;
      const dtInp = document.getElementById(`tl-dt-${idx}`) as HTMLInputElement | null;

      const rawAct = actInp ? actInp.value.trim() : "";
      const hasVal = rawAct !== "";
      const act = hasVal ? Math.max(0, Number(rawAct) || 0) : 0;
      const scrap = Math.max(0, Number(scrapInp?.value) || 0);
      const dt = Math.max(0, Number(dtInp?.value) || 0);

      if (hasVal || row.is_saved) loggedCnt++;
      totPlan += plan;
      totAct += act;
      totScrap += scrap;
      totDt += dt;

      const variance = act - plan;
      const ach = plan > 0 ? (act / plan) * 100 : (act > 0 ? 100 : 0);

      const varCell = document.getElementById(`tl-var-${idx}`);
      if (varCell) {
        varCell.textContent = (variance >= 0 ? "+" : "") + fmtQty(variance);
        varCell.style.color = variance >= 0 ? "var(--green)" : "var(--red)";
      }
      const achCell = document.getElementById(`tl-ach-${idx}`);
      if (achCell) {
        const badgeCls = getPlanActualBadgeClass(act, plan);
        achCell.innerHTML = `<span class="pill ${badgeCls}">${ach.toFixed(1)}%</span>`;
      }
    });

    const totVar = totAct - totPlan;
    const totAch = totPlan > 0 ? (totAct / totPlan) * 100 : (totAct > 0 ? 100 : 0);
    const dateLbl = CAL_MAP[STATE.tlDate]?.display || STATE.tlDate || "--";

    const setTxt = (id: string, v: string) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    setTxt("tl-kpi-shift-pill", `Shift ${STATE.tlShift}`);
    setTxt("tl-kpi-plan", fmtQty(totPlan));
    setTxt("tl-kpi-scope", `${dateLbl} • ${STATE.tlMf}`);
    setTxt("tl-kpi-actual", fmtQty(totAct));
    setTxt("tl-kpi-logged", `${loggedCnt} / ${TL_VISIBLE_ROWS.length}`);
    setTxt("tl-kpi-var", (totVar >= 0 ? "+" : "") + fmtQty(totVar));
    const varEl = document.getElementById("tl-kpi-var");
    if (varEl) varEl.style.color = totVar >= 0 ? "var(--green)" : "var(--red)";
    setTxt("tl-kpi-var-lbl", totVar >= 0 ? "On / Ahead of Plan" : "Shortfall vs Plan");
    setTxt("tl-kpi-ach", `${totAch.toFixed(1)}%`);
    setTxt("tl-kpi-loss", `${fmtQty(totScrap)} pcs`);
    setTxt("tl-kpi-dt", `${fmtQty(totDt)} mins`);

    const tf = document.getElementById("tf-tl-entry");
    if (tf) {
      tf.innerHTML = `<tr>
        <td colspan="4">SHIFT ${escHtml(STATE.tlShift)} TOTAL (${TL_VISIBLE_ROWS.length} Products)</td>
        <td class="num">${fmtQty(totPlan)}</td>
        <td class="num" style="color:var(--purple);">${fmtQty(totAct)}</td>
        <td class="num" style="color:${totVar >= 0 ? "var(--green)" : "var(--red)"};">${(totVar >= 0 ? "+" : "") + fmtQty(totVar)}</td>
        <td class="num">${totAch.toFixed(1)}%</td>
        <td class="num">${fmtQty(totScrap)}</td>
        <td class="num">${fmtQty(totDt)}</td>
        <td colspan="3"></td>
      </tr>`;
    }
  }

  function onTLInputChange(_idx: number) {
    updateTLSummaryLive();
  }

  function fillTLActualsFromPlan() {
    let filled = 0;
    TL_VISIBLE_ROWS.forEach((row, idx) => {
      const inp = document.getElementById(`tl-act-${idx}`) as HTMLInputElement | null;
      if (inp && !inp.disabled && inp.value.trim() === "" && Number(row.plan_qty || 0) > 0) {
        inp.value = String(Math.round(Number(row.plan_qty || 0)));
        filled++;
      }
    });
    updateTLSummaryLive();
    if (filled > 0) {
      setRoleBanner("tl-status-msg", "info", `Pre-filled ${filled} empty shift actual input(s) from Shift ${escHtml(STATE.tlShift)} plan. Adjust any figures and click <strong>Save Shift Actuals</strong>.`);
    }
  }

  function renderTeamLeaderTab() {
    if (!DATA) return;
    const tb = document.getElementById("tb-tl-entry");
    const tbRoll = document.getElementById("tb-tl-rollup");
    const tb4m = document.getElementById("tb-tl-4m");
    if (!tb || !tbRoll) return;

    // Enforce locked scope for Team Leader and Shift Supervisor
    if (CURRENT_USER?.role === "TEAM_LEADER") {
      STATE.tlMf = CURRENT_USER.assigned_mf;
      STATE.tlShift = CURRENT_USER.assigned_shift;
      STATE.tlName = CURRENT_USER.full_name;
    } else if (CURRENT_USER?.role === "SHIFT_SUPERVISOR" && CURRENT_USER.assigned_shift !== "ALL") {
      STATE.tlShift = CURRENT_USER.assigned_shift;
    }

    const selDate = document.getElementById("sel-tl-date") as HTMLSelectElement | null;
    if (selDate && STATE.tlDate) selDate.value = STATE.tlDate;
    const selMf = document.getElementById("sel-tl-mf") as HTMLSelectElement | null;
    if (selMf) {
      selMf.value = STATE.tlMf || "ALL";
      selMf.disabled = CURRENT_USER?.role === "TEAM_LEADER";
    }
    const inpName = document.getElementById("inp-tl-name") as HTMLInputElement | null;
    if (inpName) {
      inpName.value = STATE.tlName || CURRENT_USER?.full_name || "";
      inpName.readOnly = CURRENT_USER?.role === "TEAM_LEADER";
    }
    (["A", "B", "C"] as const).forEach((s) => {
      const btn = document.getElementById(`btn-tl-shift-${s}`) as HTMLButtonElement | null;
      if (!btn) return;
      btn.classList.toggle("active", s === STATE.tlShift);
      const lockedShift = (CURRENT_USER?.role === "TEAM_LEADER" || CURRENT_USER?.role === "SHIFT_SUPERVISOR") && CURRENT_USER.assigned_shift !== "ALL";
      btn.disabled = Boolean(lockedShift && s !== CURRENT_USER.assigned_shift);
      btn.style.opacity = btn.disabled ? "0.4" : "1";
    });

    const q = ((document.getElementById("inp-tl-search") as HTMLInputElement | null)?.value || "").trim().toLowerCase();
    const shift: "A" | "B" | "C" = STATE.tlShift || "A";
    const shiftKey = shift === "A" ? "shift_a" : shift === "B" ? "shift_b" : "shift_c";

    const allPlanRows: any[] = Array.isArray(DATA.planner_rows) ? DATA.planner_rows : [];
    const savedActualsList: any[] = Array.isArray(DATA.team_leader_actuals) ? DATA.team_leader_actuals : [];
    const savedMap: Record<string, any> = {};
    savedActualsList.forEach((e: any) => {
      savedMap[`${e.date}::${normalizeMFShortJS(e.mf)}::${String(e.part || "").trim()}::${String(e.shift || "").toUpperCase()}`] = e;
    });

    // Count logged 4M issues per part for this MF/Shift
    const devCountByPart: Record<string, number> = {};
    DEV_LIST.forEach((d: any) => {
      if (STATE.tlMf !== "ALL" && normalizeMFShortJS(d["Mini Factory"]) !== normalizeMFShortJS(STATE.tlMf)) return;
      if (d.Shift && d.Shift !== "ALL" && String(d.Shift).toUpperCase() !== shift) return;
      const pk = `${normalizeMFShortJS(d["Mini Factory"])}::${String(d["Product Number"] || "").trim()}`;
      devCountByPart[pk] = (devCountByPart[pk] || 0) + 1;
    });

    const mb51ByPart: Record<string, number> = {};
    (DATA.products || []).forEach((p: any) => {
      mb51ByPart[String(p.part || "").trim()] = Number(p.daily_act?.[STATE.tlDate] || 0);
    });

    const dayPlans = allPlanRows.filter((r: any) => {
      if (STATE.tlDate && r.date !== STATE.tlDate) return false;
      if (STATE.tlMf && STATE.tlMf !== "ALL") {
        if (normalizeMFShortJS(r.mf) !== normalizeMFShortJS(STATE.tlMf)) return false;
      }
      if (q) {
        const hay = `${r.mf} ${r.line} ${r.part} ${r.name}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const dateLbl = CAL_MAP[STATE.tlDate]?.display || STATE.tlDate || "--";
    const entryTitle = document.getElementById("tl-entry-title");
    if (entryTitle) {
      entryTitle.textContent = `Shift ${shift} Production Entry — ${dateLbl} (${STATE.tlMf === "ALL" ? "All Mini Factories" : STATE.tlMf})`;
    }

    const tlEditableSet = new Set(["", "PENDING_SUPERVISOR", "RETURNED_TO_TL", "REJECTED_BY_COORDINATOR"]);
    const shiftRows = dayPlans.map((r: any) => {
      const k = `${r.date}::${normalizeMFShortJS(r.mf)}::${String(r.part || "").trim()}::${shift}`;
      const saved = savedMap[k];
      const wfStatus = saved ? String(saved.workflow_status || "PENDING_SUPERVISOR") : "";
      const reviewerNote = saved
        ? [
            saved.supervisor_remark ? `Sup: ${saved.supervisor_remark}` : "",
            saved.coordinator_remark ? `Coord: ${saved.coordinator_remark}` : "",
            saved.mf_manager_remark ? `MFM: ${saved.mf_manager_remark}` : "",
          ].filter(Boolean).join(" | ")
        : "";
      return {
        date: r.date,
        mf: r.mf,
        line: r.line || r.mf,
        part: r.part,
        name: r.name || r.part,
        shift,
        plan_qty: Number(r[shiftKey] || 0),
        actual_qty: saved ? Number(saved.actual_qty || 0) : null,
        scrap_qty: saved ? Number(saved.scrap_qty || 0) : 0,
        downtime_mins: saved ? Number(saved.downtime_mins || 0) : 0,
        team_leader: saved ? String(saved.team_leader || "") : "",
        remarks: saved ? String(saved.remarks || "") : "",
        updated_at: saved ? String(saved.updated_at || "") : "",
        workflow_status: wfStatus,
        reviewer_note: reviewerNote,
        is_saved: Boolean(saved),
        tl_locked: CURRENT_USER?.role === "TEAM_LEADER" && Boolean(saved) && !tlEditableSet.has(wfStatus),
      };
    });

    TL_VISIBLE_ROWS = shiftRows;

    if (shiftRows.length === 0) {
      tb.innerHTML = `<tr><td colspan="13" class="center" style="padding:20px;color:var(--text-muted);">
        No shift plan scheduled by Production Planner for <strong>${escHtml(dateLbl)}</strong> (${escHtml(STATE.tlMf)}).
      </td></tr>`;
    } else {
      tb.innerHTML = shiftRows.map((row: any, idx: number) => {
        const actDisplay = row.is_saved ? String(row.actual_qty) : "";
        const actNum = row.is_saved ? Number(row.actual_qty || 0) : 0;
        const variance = actNum - row.plan_qty;
        const ach = row.plan_qty > 0 ? (actNum / row.plan_qty) * 100 : (actNum > 0 ? 100 : 0);
        const badgeCls = getPlanActualBadgeClass(actNum, row.plan_qty);
        const disAttr = row.tl_locked ? "disabled" : "";
        const pk = `${normalizeMFShortJS(row.mf)}::${String(row.part || "").trim()}`;
        const devCnt = devCountByPart[pk] || 0;
        const wfHtml = row.is_saved
          ? `${wfStatusBadgeHtml(row.workflow_status)}${row.reviewer_note ? `<div style="font-size:9px;color:var(--text-muted);margin-top:2px;">${escHtml(row.reviewer_note)}</div>` : ""}`
          : `<span style="color:var(--text-muted);font-size:10px;">Not Submitted</span>`;
        return `<tr>
          <td><strong>${escHtml(row.mf)}</strong></td>
          <td>${escHtml(row.line)}</td>
          <td><code>${escHtml(row.part)}</code></td>
          <td class="wrap-cell">${escHtml(row.name)}</td>
          <td class="num"><strong>${fmtQty(row.plan_qty)}</strong></td>
          <td class="num"><input type="number" min="0" step="1" class="inline-num-inp actual-inp" id="tl-act-${idx}" placeholder="0" value="${escHtml(actDisplay)}" ${disAttr} oninput="onTLInputChange(${idx})" /></td>
          <td class="num"><strong id="tl-var-${idx}" style="color:${variance >= 0 ? "var(--green)" : "var(--red)"};">${(variance >= 0 ? "+" : "") + fmtQty(variance)}</strong></td>
          <td class="num" id="tl-ach-${idx}"><span class="pill ${badgeCls}">${ach.toFixed(1)}%</span></td>
          <td class="num"><input type="number" min="0" step="1" class="inline-num-inp" style="width:64px;" id="tl-scrap-${idx}" value="${Number(row.scrap_qty || 0)}" ${disAttr} oninput="onTLInputChange(${idx})" /></td>
          <td class="num"><input type="number" min="0" step="1" class="inline-num-inp" style="width:64px;" id="tl-dt-${idx}" value="${Number(row.downtime_mins || 0)}" ${disAttr} oninput="onTLInputChange(${idx})" /></td>
          <td><input type="text" class="inline-txt-inp" id="tl-rem-${idx}" placeholder="Reason / breakdown / note..." value="${escHtml(row.remarks)}" ${disAttr} /></td>
          <td class="center">
            <button class="btn-log" onclick="openTLRow4MModal(${idx})" title="Log 4M Issue (same as 4M & Escalation)">+ 4M${devCnt > 0 ? ` (${devCnt})` : ""}</button>
          </td>
          <td class="center">${wfHtml}</td>
        </tr>`;
      }).join("");
    }

    updateTLSummaryLive();

    // Render Shift 4M Issues table in Team Leader view
    if (tb4m) {
      const scopedDevs = DEV_LIST.filter((d: any) => {
        if (STATE.tlMf !== "ALL" && normalizeMFShortJS(d["Mini Factory"]) !== normalizeMFShortJS(STATE.tlMf)) return false;
        if ((CURRENT_USER?.role === "TEAM_LEADER" || CURRENT_USER?.role === "SHIFT_SUPERVISOR") && CURRENT_USER.assigned_shift !== "ALL") {
          if (d.Shift && d.Shift !== "ALL" && String(d.Shift).toUpperCase() !== shift) return false;
        }
        return true;
      }).sort((a: any, b: any) => {
        const da = String(a["Updated At"] || a.Entry_Date || a.Report_Date || "");
        const db = String(b["Updated At"] || b.Entry_Date || b.Report_Date || "");
        return db.localeCompare(da);
      });
      const title4m = document.getElementById("tl-4m-title");
      if (title4m) {
        title4m.textContent = `Logged 4M Issues & Escalation Status — ${STATE.tlMf === "ALL" ? "All MFs" : STATE.tlMf} / Shift ${shift} (${scopedDevs.length})`;
      }
      if (!scopedDevs.length) {
        tb4m.innerHTML = `<tr><td colspan="10" class="center" style="padding:14px;color:var(--text-muted);">No 4M issues logged yet for ${escHtml(STATE.tlMf)} Shift ${escHtml(shift)}. Click <strong>+ 4M</strong> on any product row or <strong>+ Add Common 4M Issue</strong> above.</td></tr>`;
      } else {
        const tlReworkStatuses = new Set(["", "RETURNED_TO_TL", "REJECTED_BY_COORDINATOR"]);
        tb4m.innerHTML = scopedDevs.map((d: any) => {
          const st = String(d.Workflow_Status || "PENDING_SUPERVISOR");
          const isTLLocked = CURRENT_USER?.role === "TEAM_LEADER" && !tlReworkStatuses.has(st);
          const dateTxt = d.Entry_Date || d.Report_Date || (d["Updated At"] ? String(d["Updated At"]).slice(0, 10) : "");
          const remarksTrail = [
            d.Supervisor_Remark ? `Sup: ${d.Supervisor_Remark}` : "",
            d.Coordinator_Remark ? `Coord (${d.Coordinator_Decision || ""}): ${d.Coordinator_Remark}` : "",
            d.MF_Manager_Remark ? `MFM: ${d.MF_Manager_Remark}` : "",
            d.Plant_Head_Remark ? `PH: ${d.Plant_Head_Remark}` : "",
            d.Op_Head_Remark ? `OH: ${d.Op_Head_Remark}` : "",
          ].filter(Boolean).join(" • ") || "--";
          return `<tr>
            <td><strong>${escHtml(d["Mini Factory"])}</strong> <span class="pill purple">Shift ${escHtml(d.Shift || "ALL")}</span>${dateTxt ? `<div style="font-size:9px;color:var(--text-muted);margin-top:2px;">${escHtml(dateTxt)}</div>` : ""}</td>
            <td><code>${escHtml(d["Product Number"])}</code><div style="font-size:9.5px;color:var(--text-muted);">${escHtml(d["Product Name"])}</div></td>
            <td class="center"><span class="m4-badge m4-${escHtml(d["4M Category"])}">${escHtml(d["4M Category"])}</span></td>
            <td class="wrap-cell">${escHtml(d.Issues)}</td>
            <td class="wrap-cell">${escHtml(d["Action Taken"])}</td>
            <td class="center"><span class="${d.Recoverable === "Yes" ? "rec-yes" : "rec-no"}">${escHtml(d.Recoverable || "Yes")}</span></td>
            <td class="center">${d.Escalation && d.Escalation !== "None" ? `<span class="esc-badge">${escHtml(d.Escalation)}</span>` : `<span class="esc-none">None</span>`}</td>
            <td class="center">${wfStatusBadgeHtml(st)}${format4MOverdueSubline(d)}</td>
            <td class="wrap-cell" style="font-size:9.5px;">${escHtml(remarksTrail)}</td>
            <td class="center"><button class="btn-edit" onclick="openEdit4MModal('${escHtml(d.Entry_ID)}')">${isTLLocked ? "View" : "Edit"}</button></td>
          </tr>`;
        }).join("");
      }
    }

    // Hide 3-shift consolidated rollup for dedicated Team Leader
    if (CURRENT_USER?.role === "TEAM_LEADER") return;

    if (dayPlans.length === 0) {
      tbRoll.innerHTML = `<tr><td colspan="10" class="center" style="padding:16px;color:var(--text-muted);">No shift plan data for ${escHtml(dateLbl)}.</td></tr>`;
      const tfRoll = document.getElementById("tf-tl-rollup");
      if (tfRoll) tfRoll.innerHTML = "";
      return;
    }

    let sumPA = 0, sumAA = 0, sumPB = 0, sumAB = 0, sumPC = 0, sumAC = 0, sumMb51 = 0;
    tbRoll.innerHTML = dayPlans.map((r: any) => {
      const baseK = `${r.date}::${normalizeMFShortJS(r.mf)}::${String(r.part || "").trim()}`;
      const pA = Number(r.shift_a || 0), aA = Number(savedMap[`${baseK}::A`]?.actual_qty || 0);
      const pB = Number(r.shift_b || 0), aB = Number(savedMap[`${baseK}::B`]?.actual_qty || 0);
      const pC = Number(r.shift_c || 0), aC = Number(savedMap[`${baseK}::C`]?.actual_qty || 0);
      const dayPlan = pA + pB + pC;
      const dayAct = aA + aB + aC;
      const dayAch = dayPlan > 0 ? (dayAct / dayPlan) * 100 : (dayAct > 0 ? 100 : 0);
      const mb51Act = mb51ByPart[String(r.part || "").trim()] || 0;

      sumPA += pA; sumAA += aA;
      sumPB += pB; sumAB += aB;
      sumPC += pC; sumAC += aC;
      sumMb51 += mb51Act;

      const fmtCell = (act: number, pl: number) =>
        `<span style="color:${getPlanActualColor(act, pl)};font-weight:800;">${fmtQty(act)}</span> <span style="color:var(--text-muted);">/ ${fmtQty(pl)}</span>`;

      return `<tr>
        <td><strong>${escHtml(r.mf)}</strong></td>
        <td><code>${escHtml(r.part)}</code></td>
        <td class="wrap-cell">${escHtml(r.name || r.part)}</td>
        <td class="num">${fmtCell(aA, pA)}</td>
        <td class="num">${fmtCell(aB, pB)}</td>
        <td class="num">${fmtCell(aC, pC)}</td>
        <td class="num"><strong>${fmtQty(dayPlan)}</strong></td>
        <td class="num"><strong style="color:var(--purple);">${fmtQty(dayAct)}</strong></td>
        <td class="num"><span class="pill ${getPlanActualBadgeClass(dayAct, dayPlan)}">${dayAch.toFixed(1)}%</span></td>
        <td class="num" style="color:var(--cyan);font-weight:700;">${fmtQty(mb51Act)}</td>
      </tr>`;
    }).join("");

    const totDayPlan = sumPA + sumPB + sumPC;
    const totDayAct = sumAA + sumAB + sumAC;
    const totDayAch = totDayPlan > 0 ? (totDayAct / totDayPlan) * 100 : 0;
    const tfRoll = document.getElementById("tf-tl-rollup");
    if (tfRoll) {
      tfRoll.innerHTML = `<tr>
        <td colspan="3">FULL DAY 3-SHIFT TOTAL (${dayPlans.length} Products)</td>
        <td class="num">${fmtQty(sumAA)} / ${fmtQty(sumPA)}</td>
        <td class="num">${fmtQty(sumAB)} / ${fmtQty(sumPB)}</td>
        <td class="num">${fmtQty(sumAC)} / ${fmtQty(sumPC)}</td>
        <td class="num">${fmtQty(totDayPlan)}</td>
        <td class="num" style="color:var(--purple);">${fmtQty(totDayAct)}</td>
        <td class="num">${totDayAch.toFixed(1)}%</td>
        <td class="num" style="color:var(--cyan);">${fmtQty(sumMb51)}</td>
      </tr>`;
    }
  }

  async function saveTeamLeaderShiftActuals() {
    if (!TL_VISIBLE_ROWS.length) {
      setRoleBanner("tl-status-msg", "err", "No planned products for this Date / Mini Factory / Shift.");
      return;
    }
    const tlName = (CURRENT_USER?.role === "TEAM_LEADER"
      ? CURRENT_USER.full_name
      : ((document.getElementById("inp-tl-name") as HTMLInputElement | null)?.value || CURRENT_USER?.full_name || "Team Leader")).trim();
    STATE.tlName = tlName;

    const entries: any[] = [];
    TL_VISIBLE_ROWS.forEach((row, idx) => {
      if (row.tl_locked) return;
      const rawAct = ((document.getElementById(`tl-act-${idx}`) as HTMLInputElement | null)?.value || "").trim();
      const scrap = Math.max(0, Number((document.getElementById(`tl-scrap-${idx}`) as HTMLInputElement | null)?.value) || 0);
      const dt = Math.max(0, Number((document.getElementById(`tl-dt-${idx}`) as HTMLInputElement | null)?.value) || 0);
      const rem = ((document.getElementById(`tl-rem-${idx}`) as HTMLInputElement | null)?.value || "").trim();
      if (rawAct === "" && !row.is_saved && scrap === 0 && dt === 0 && !rem) return;
      entries.push({
        date: row.date,
        mf: row.mf,
        line: row.line,
        part: row.part,
        name: row.name,
        shift: row.shift,
        plan_qty: row.plan_qty,
        actual_qty: Math.max(0, Number(rawAct) || 0),
        scrap_qty: scrap,
        downtime_mins: dt,
        team_leader: tlName,
        remarks: rem,
      });
    });

    if (!entries.length) {
      setRoleBanner("tl-status-msg", "err", "Enter at least one editable Actual Produced figure before saving.");
      return;
    }

    setRoleBanner("tl-status-msg", "info", `⏳ Saving ${entries.length} Shift ${escHtml(STATE.tlShift)} production entry(s) & routing to Shift Supervisor...`);
    try {
      const res = await apiFetch("/api/team_leader/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ period: STATE.periodYm, entries }),
      });
      const j = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
      if (res.ok && j.ok) {
        if (j.payload) applyFreshPayload(j.payload);
        const lockNote = Number(j.skipped_locked || 0) > 0 ? ` (${j.skipped_locked} already-verified row(s) kept locked)` : "";
        setRoleBanner(
          "tl-status-msg",
          "ok",
          `✔ Saved <strong>${Number(j.saved_count || entries.length)}</strong> Shift ${escHtml(STATE.tlShift)} figure(s) by <strong>${escHtml(tlName)}</strong> &amp; submitted for Shift Supervisor verification${escHtml(lockNote)}.`
        );
      } else {
        setRoleBanner("tl-status-msg", "err", `Save failed: ${escHtml(j.error || "Unexpected server error")}`);
      }
    } catch (e: any) {
      setRoleBanner("tl-status-msg", "err", `Network error while saving shift actuals: ${escHtml(e?.message || "Connection failed")}`);
    }
  }

  // ============================================================================
  // TAB 11: 6-STAGE APPROVAL & ESCALATION HUB
  // TL -> Shift Supervisor -> Production Coordinator -> MF Manager -> Plant Head -> Op Head
  // ============================================================================
  function setWorkflowFilterMode(mode: "MINE" | "ALL") {
    WF_FILTER_MODE = mode;
    document.getElementById("btn-wf-mine")?.classList.toggle("active", mode === "MINE");
    document.getElementById("btn-wf-all")?.classList.toggle("active", mode === "ALL");
    renderWorkflowTab();
  }

  function roleTargetStatus(role: string): string {
    switch (role) {
      case "SHIFT_SUPERVISOR": return "PENDING_SUPERVISOR";
      case "PRODUCTION_COORDINATOR": return "PENDING_COORDINATOR";
      case "MF_MANAGER": return "PENDING_MF_MANAGER";
      case "PLANT_HEAD": return "PENDING_PLANT_HEAD";
      case "OPERATION_HEAD": return "PENDING_OPERATION_HEAD";
      default: return "";
    }
  }

  function itemInUserWorkflowScope(mf: string, shift: string): boolean {
    if (!CURRENT_USER) return false;
    const uMf = CURRENT_USER.assigned_mf || "ALL";
    const uSh = CURRENT_USER.assigned_shift || "ALL";
    if (uMf !== "ALL" && normalizeMFShortJS(uMf) !== normalizeMFShortJS(mf)) return false;
    if (uSh !== "ALL" && shift && shift !== "ALL" && String(uSh).toUpperCase() !== String(shift).toUpperCase()) return false;
    return true;
  }

  function renderWorkflowTab() {
    if (!DATA || !CURRENT_USER || CURRENT_USER.role === "TEAM_LEADER") return;

    const allShifts: any[] = Array.isArray(DATA.team_leader_actuals) ? DATA.team_leader_actuals : [];
    const allDevs: any[] = Array.isArray(DEV_LIST) ? DEV_LIST : [];
    const role = CURRENT_USER.role;
    const targetStage = roleTargetStatus(role);

    // Sync MF/Shift slicer locks for scoped roles
    const selWfMf = document.getElementById("sel-wf-mf") as HTMLSelectElement | null;
    const selWfSh = document.getElementById("sel-wf-shift") as HTMLSelectElement | null;
    if (selWfMf) {
      if (["PRODUCTION_COORDINATOR", "MF_MANAGER"].includes(role) && CURRENT_USER.assigned_mf !== "ALL") {
        selWfMf.value = CURRENT_USER.assigned_mf;
        selWfMf.disabled = true;
      } else {
        selWfMf.disabled = false;
      }
    }
    if (selWfSh) {
      if (role === "SHIFT_SUPERVISOR" && CURRENT_USER.assigned_shift !== "ALL") {
        selWfSh.value = CURRENT_USER.assigned_shift;
        selWfSh.disabled = true;
      } else {
        selWfSh.disabled = false;
      }
    }

    const fltMf = selWfMf?.value || "ALL";
    const fltSh = selWfSh?.value || "ALL";

    // Count items across all 6 stages
    const stageCounts: Record<string, number> = {
      RETURNED: 0,
      PENDING_SUPERVISOR: 0,
      PENDING_COORDINATOR: 0,
      PENDING_MF_MANAGER: 0,
      PENDING_PLANT_HEAD: 0,
      PENDING_OPERATION_HEAD: 0,
      APPROVED_OPERATION_HEAD: 0,
    };
    const bumpStage = (st: string) => {
      if (st === "RETURNED_TO_TL" || st === "REJECTED_BY_COORDINATOR") stageCounts.RETURNED++;
      else if (stageCounts[st] !== undefined) stageCounts[st]++;
    };
    allShifts.forEach((s: any) => bumpStage(String(s.workflow_status || "PENDING_SUPERVISOR")));
    allDevs.forEach((d: any) => bumpStage(String(d.Workflow_Status || "PENDING_MF_MANAGER")));

    // Actionable pending count for current user's role badge
    const actionableShifts = allShifts.filter(
      (s: any) => String(s.workflow_status || "PENDING_SUPERVISOR") === targetStage && itemInUserWorkflowScope(s.mf, s.shift)
    );
    const actionableDevs = allDevs.filter(
      (d: any) => String(d.Workflow_Status || "PENDING_MF_MANAGER") === targetStage && itemInUserWorkflowScope(d["Mini Factory"], d.Shift || "ALL")
    );
    const myPendingTotal = actionableShifts.length + actionableDevs.length;

    const tabBtn = document.getElementById("btn-tab-workflow");
    if (tabBtn) {
      tabBtn.textContent = myPendingTotal > 0
        ? `10. Approval & Escalation Hub (${myPendingTotal})`
        : "10. Approval & Escalation Hub";
    }

    // Render 6-stage pipeline stepper
    const stepper = document.getElementById("wf-pipeline-stepper");
    if (stepper) {
      const stages = [
        { num: "STAGE 1", roleLbl: "Team Leader (MF/Shift)", cnt: stageCounts.RETURNED, sub: "Returned / Rework", active: false },
        { num: "STAGE 2", roleLbl: "Shift Supervisor (Plant)", cnt: stageCounts.PENDING_SUPERVISOR, sub: "Awaiting Verification", active: role === "SHIFT_SUPERVISOR" },
        { num: "STAGE 3", roleLbl: "Prod. Coordinator (MF)", cnt: stageCounts.PENDING_COORDINATOR, sub: "Accept / Reject Queue", active: role === "PRODUCTION_COORDINATOR" },
        { num: "STAGE 4", roleLbl: "MF Manager (4M/Esc)", cnt: stageCounts.PENDING_MF_MANAGER, sub: "4M Root Cause & Recovery", active: role === "MF_MANAGER" },
        { num: "STAGE 5", roleLbl: "Plant Head", cnt: stageCounts.PENDING_PLANT_HEAD, sub: "Plant Escalation Review", active: role === "PLANT_HEAD" },
        { num: "STAGE 6", roleLbl: "Operation Head", cnt: stageCounts.PENDING_OPERATION_HEAD, sub: `${stageCounts.APPROVED_OPERATION_HEAD} Final Approved`, active: role === "OPERATION_HEAD" },
      ];
      stepper.innerHTML = stages.map((st) => `
        <div class="wf-step-card ${st.active ? "active-role" : ""}">
          <div class="wf-step-num">${st.num}</div>
          <div class="wf-step-role">${st.roleLbl}</div>
          <div class="wf-step-count">${st.cnt}</div>
          <div style="font-size:9px;color:var(--text-muted);">${st.sub}</div>
        </div>
      `).join("");
    }

    // Filter Shift Entries
    const filteredShifts = allShifts.filter((s: any) => {
      if (!itemInUserWorkflowScope(s.mf, s.shift)) return false;
      if (fltMf !== "ALL" && normalizeMFShortJS(s.mf) !== normalizeMFShortJS(fltMf)) return false;
      if (fltSh !== "ALL" && String(s.shift || "").toUpperCase() !== fltSh) return false;
      if (WF_FILTER_MODE === "MINE" && targetStage) {
        return String(s.workflow_status || "PENDING_SUPERVISOR") === targetStage;
      }
      return true;
    });
    WF_SHIFT_ROWS = filteredShifts;

    const tbShifts = document.getElementById("tb-wf-shifts");
    if (tbShifts) {
      if (!filteredShifts.length) {
        tbShifts.innerHTML = `<tr><td colspan="11" class="center" style="padding:16px;color:var(--text-muted);">No shift production entries match the active filter (${WF_FILTER_MODE === "MINE" ? "Actionable by Your Role" : "All Stages"}).</td></tr>`;
      } else {
        tbShifts.innerHTML = filteredShifts.map((s: any, idx: number) => {
          const variance = Number(s.actual_qty || 0) - Number(s.plan_qty || 0);
          const st = String(s.workflow_status || "PENDING_SUPERVISOR");
          const trail = [
            s.team_leader ? `TL: ${s.team_leader}` : "",
            s.supervisor_by ? `Sup: ${s.supervisor_by}${s.supervisor_remark ? ` ("${s.supervisor_remark}")` : ""}` : "",
            s.coordinator_by ? `Coord [${s.coordinator_decision || ""}]: ${s.coordinator_by}${s.coordinator_remark ? ` ("${s.coordinator_remark}")` : ""}` : "",
            s.mf_manager_by ? `MFM: ${s.mf_manager_by}${s.mf_manager_remark ? ` ("${s.mf_manager_remark}")` : ""}` : "",
            s.plant_head_by ? `PH: ${s.plant_head_by}${s.plant_head_remark ? ` ("${s.plant_head_remark}")` : ""}` : "",
            s.op_head_by ? `OH: ${s.op_head_by}${s.op_head_remark ? ` ("${s.op_head_remark}")` : ""}` : "",
          ].filter(Boolean).join(" → ") || "--";

          const canAct = canDoAction("A7") && (st === targetStage || role === "DATA_ADMIN");
          let actionBtns = `<span style="font-size:10px;color:var(--text-muted);">--</span>`;
          if (canAct) {
            if (role === "SHIFT_SUPERVISOR") {
              actionBtns = `
                <button class="btn-xs" style="background:var(--green);color:#fff;border-color:var(--green);" onclick="submitWorkflowAction('SHIFT_ACTUAL',${idx},'VERIFY')">✓ Verify</button>
                <button class="btn-xs" style="background:var(--red);color:#fff;border-color:var(--red);margin-left:3px;" onclick="submitWorkflowAction('SHIFT_ACTUAL',${idx},'RETURN')">↩ Return</button>`;
            } else if (role === "PRODUCTION_COORDINATOR") {
              actionBtns = `
                <button class="btn-xs" style="background:var(--green);color:#fff;border-color:var(--green);" onclick="submitWorkflowAction('SHIFT_ACTUAL',${idx},'ACCEPT')">✓ Accept</button>
                <button class="btn-xs" style="background:var(--red);color:#fff;border-color:var(--red);margin-left:3px;" onclick="submitWorkflowAction('SHIFT_ACTUAL',${idx},'REJECT')">✕ Reject</button>`;
            } else if (role === "MF_MANAGER") {
              actionBtns = `
                <button class="btn-xs" style="background:var(--blue);color:#fff;border-color:var(--blue);" onclick="submitWorkflowAction('SHIFT_ACTUAL',${idx},'APPROVE_ESCALATE')">✓ To Plant Head</button>
                <button class="btn-xs" style="margin-left:3px;" onclick="submitWorkflowAction('SHIFT_ACTUAL',${idx},'RETURN')">↩ Return</button>`;
            } else if (role === "PLANT_HEAD" || role === "DATA_ADMIN" || role === "PRODUCTION_PLANNER") {
              actionBtns = `
                <button class="btn-xs" style="background:var(--blue);color:#fff;border-color:var(--blue);" onclick="submitWorkflowAction('SHIFT_ACTUAL',${idx},'APPROVE_TO_OP_HEAD')">↑ Op Head</button>
                <button class="btn-xs" style="background:var(--green);color:#fff;border-color:var(--green);margin-left:3px;" onclick="submitWorkflowAction('SHIFT_ACTUAL',${idx},'FINAL_APPROVE')">✓ Close</button>
                <button class="btn-xs" style="margin-left:3px;" onclick="submitWorkflowAction('SHIFT_ACTUAL',${idx},'RETURN')">↩</button>`;
            }
          }

          return `<tr>
            <td style="white-space:nowrap;">${escHtml(s.date)}</td>
            <td><strong>${escHtml(s.mf)}</strong> <span class="pill purple">Shift ${escHtml(s.shift)}</span></td>
            <td><code>${escHtml(s.part)}</code><div style="font-size:9.5px;color:var(--text-muted);">${escHtml(s.name || "")}</div></td>
            <td class="num">${fmtQty(s.plan_qty)}</td>
            <td class="num"><strong>${fmtQty(s.actual_qty)}</strong></td>
            <td class="num" style="color:${variance >= 0 ? "var(--green)" : "var(--red)"};font-weight:800;">${(variance >= 0 ? "+" : "") + fmtQty(variance)}</td>
            <td class="wrap-cell">${escHtml(s.remarks || "--")}</td>
            <td class="center">${wfStatusBadgeHtml(st)}</td>
            <td class="wrap-cell" style="font-size:9.5px;">${escHtml(trail)}</td>
            <td>${canAct ? `<input type="text" class="inline-txt-inp" id="wf-sh-rem-${idx}" placeholder="Add review remark..." />` : "--"}</td>
            <td class="center" style="white-space:nowrap;">${actionBtns}</td>
          </tr>`;
        }).join("");
      }
    }

    // Filter 4M Deviations
    const filteredDevs = allDevs.filter((d: any) => {
      if (!itemInUserWorkflowScope(d["Mini Factory"], d.Shift || "ALL")) return false;
      if (fltMf !== "ALL" && normalizeMFShortJS(d["Mini Factory"]) !== normalizeMFShortJS(fltMf)) return false;
      if (fltSh !== "ALL" && d.Shift && d.Shift !== "ALL" && String(d.Shift).toUpperCase() !== fltSh) return false;
      if (WF_FILTER_MODE === "MINE" && targetStage) {
        return String(d.Workflow_Status || "PENDING_MF_MANAGER") === targetStage;
      }
      return true;
    });
    WF_4M_ROWS = filteredDevs;

    const tb4m = document.getElementById("tb-wf-4m");
    if (tb4m) {
      if (!filteredDevs.length) {
        tb4m.innerHTML = `<tr><td colspan="11" class="center" style="padding:16px;color:var(--text-muted);">No 4M deviation items match the active filter (${WF_FILTER_MODE === "MINE" ? "Actionable by Your Role" : "All Stages"}).</td></tr>`;
      } else {
        tb4m.innerHTML = filteredDevs.map((d: any, idx: number) => {
          const st = String(d.Workflow_Status || "PENDING_MF_MANAGER");
          const trail = [
            d.Created_By ? `By: ${d.Created_By}` : "",
            d.Supervisor_By ? `Sup: ${d.Supervisor_By}${d.Supervisor_Remark ? ` ("${d.Supervisor_Remark}")` : ""}` : "",
            d.Coordinator_By ? `Coord [${d.Coordinator_Decision || ""}]: ${d.Coordinator_By}${d.Coordinator_Remark ? ` ("${d.Coordinator_Remark}")` : ""}` : "",
            d.MF_Manager_By ? `MFM: ${d.MF_Manager_By}${d.MF_Manager_Remark ? ` ("${d.MF_Manager_Remark}")` : ""}` : "",
            d.Plant_Head_By ? `PH: ${d.Plant_Head_By}${d.Plant_Head_Remark ? ` ("${d.Plant_Head_Remark}")` : ""}` : "",
            d.Op_Head_By ? `OH: ${d.Op_Head_By}${d.Op_Head_Remark ? ` ("${d.Op_Head_Remark}")` : ""}` : "",
          ].filter(Boolean).join(" → ") || "--";

          const canAct = canDoAction("A7") && (st === targetStage || role === "DATA_ADMIN");
          let actionBtns = `<button class="btn-edit" onclick="openEdit4MModal('${escHtml(d.Entry_ID)}')">View / Edit</button>`;
          if (canAct) {
            if (role === "SHIFT_SUPERVISOR") {
              actionBtns = `
                <button class="btn-xs" style="background:var(--green);color:#fff;border-color:var(--green);" onclick="submitWorkflowAction('DEVIATION_4M',${idx},'VERIFY')">✓ Verify</button>
                <button class="btn-xs" style="background:var(--red);color:#fff;border-color:var(--red);margin-left:3px;" onclick="submitWorkflowAction('DEVIATION_4M',${idx},'RETURN')">↩ Return</button>`;
            } else if (role === "PRODUCTION_COORDINATOR") {
              actionBtns = `
                <button class="btn-xs" style="background:var(--green);color:#fff;border-color:var(--green);" onclick="submitWorkflowAction('DEVIATION_4M',${idx},'ACCEPT')">✓ Accept</button>
                <button class="btn-xs" style="background:var(--red);color:#fff;border-color:var(--red);margin-left:3px;" onclick="submitWorkflowAction('DEVIATION_4M',${idx},'REJECT')">✕ Reject</button>`;
            } else if (role === "MF_MANAGER") {
              actionBtns = `
                <button class="btn-edit" onclick="openEdit4MModal('${escHtml(d.Entry_ID)}')" title="Edit MF 4M Root Cause, Escalation & Recoverability then escalate">✎ Edit 4M</button>
                <button class="btn-xs" style="background:var(--blue);color:#fff;border-color:var(--blue);margin-left:3px;" onclick="submitWorkflowAction('DEVIATION_4M',${idx},'APPROVE_ESCALATE')">✓ Escalate PH</button>
                <button class="btn-xs" style="margin-left:3px;" onclick="submitWorkflowAction('DEVIATION_4M',${idx},'RETURN')">↩</button>`;
            } else if (role === "PLANT_HEAD" || role === "DATA_ADMIN" || role === "PRODUCTION_PLANNER") {
              actionBtns = `
                <button class="btn-xs" style="background:var(--blue);color:#fff;border-color:var(--blue);" onclick="submitWorkflowAction('DEVIATION_4M',${idx},'APPROVE_TO_OP_HEAD')">↑ Op Head</button>
                <button class="btn-xs" style="background:var(--green);color:#fff;border-color:var(--green);margin-left:3px;" onclick="submitWorkflowAction('DEVIATION_4M',${idx},'FINAL_APPROVE')">✓ Close</button>
                <button class="btn-xs" style="margin-left:3px;" onclick="submitWorkflowAction('DEVIATION_4M',${idx},'RETURN')">↩</button>`;
            }
          }

          return `<tr>
            <td><strong>${escHtml(d["Mini Factory"])}</strong> <span class="pill purple">Shift ${escHtml(d.Shift || "ALL")}</span></td>
            <td><code>${escHtml(d["Product Number"])}</code><div style="font-size:9.5px;color:var(--text-muted);">${escHtml(d["Product Name"])}</div></td>
            <td class="center"><span class="m4-badge m4-${escHtml(d["4M Category"])}">${escHtml(d["4M Category"])}</span></td>
            <td class="wrap-cell">${escHtml(d.Issues)}</td>
            <td class="wrap-cell">${escHtml(d["Action Taken"])}</td>
            <td class="center"><span class="${d.Recoverable === "Yes" ? "rec-yes" : "rec-no"}">${escHtml(d.Recoverable || "Yes")}</span></td>
            <td class="center">${d.Escalation && d.Escalation !== "None" ? `<span class="esc-badge">${escHtml(d.Escalation)}</span>` : `<span class="esc-none">None</span>`}</td>
            <td class="center">${wfStatusBadgeHtml(st)}${format4MOverdueSubline(d)}</td>
            <td class="wrap-cell" style="font-size:9.5px;">${escHtml(trail)}</td>
            <td>${canAct ? `<input type="text" class="inline-txt-inp" id="wf-4m-rem-${idx}" placeholder="Remark / recoverability..." />` : "--"}</td>
            <td class="center" style="white-space:nowrap;">${actionBtns}</td>
          </tr>`;
        }).join("");
      }
    }

    // Render Audit Trail
    const tbAudit = document.getElementById("tb-wf-audit");
    if (tbAudit) {
      const logs: any[] = Array.isArray(DATA.workflow_audit_log) ? DATA.workflow_audit_log : [];
      if (!logs.length) {
        tbAudit.innerHTML = `<tr><td colspan="8" class="center" style="padding:14px;color:var(--text-muted);">No workflow actions recorded yet for this month.</td></tr>`;
      } else {
        tbAudit.innerHTML = logs.slice(0, 80).map((lg: any) => {
          const ts = lg.created_at ? new Date(lg.created_at).toLocaleString("en-IN") : "--";
          return `<tr>
            <td style="white-space:nowrap;font-size:9.5px;">${escHtml(ts)}</td>
            <td><span class="pill blue">${escHtml(lg.item_type)}</span></td>
            <td><strong>${escHtml(lg.mf)}</strong> / ${escHtml(lg.shift || "ALL")}</td>
            <td><code>${escHtml(lg.part || "ALL")}</code></td>
            <td><strong>${escHtml(lg.action)}</strong></td>
            <td style="font-size:9.5px;">${escHtml(lg.from_status || "NEW")} → <strong>${escHtml(lg.to_status)}</strong></td>
            <td>${escHtml(lg.actor_name)} <span style="font-size:9px;color:var(--text-muted);">(${escHtml(lg.actor_role)})</span></td>
            <td class="wrap-cell">${escHtml(lg.remark || "--")}</td>
          </tr>`;
        }).join("");
      }
    }
  }

  async function submitWorkflowAction(itemType: "SHIFT_ACTUAL" | "DEVIATION_4M", idx: number, action: string) {
    const row = itemType === "SHIFT_ACTUAL" ? WF_SHIFT_ROWS[idx] : WF_4M_ROWS[idx];
    if (!row) return;
    const itemKey = itemType === "SHIFT_ACTUAL" ? row.entry_key : row.Entry_ID;
    const remEl = document.getElementById(itemType === "SHIFT_ACTUAL" ? `wf-sh-rem-${idx}` : `wf-4m-rem-${idx}`) as HTMLInputElement | null;
    const remark = (remEl?.value || "").trim();

    setRoleBanner("wf-status-msg", "info", `⏳ Applying ${escHtml(action)} on ${escHtml(itemType === "SHIFT_ACTUAL" ? row.part : row["Product Number"])}...`);
    try {
      const res = await apiFetch("/api/workflow/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          period: STATE.periodYm,
          item_type: itemType,
          item_key: itemKey,
          action,
          remark,
        }),
      });
      const j = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
      if (res.ok && j.ok) {
        if (j.payload) applyFreshPayload(j.payload);
        setRoleBanner("wf-status-msg", "ok", `✔ Action <strong>${escHtml(action)}</strong> saved (${escHtml(j.from_status)} → <strong>${escHtml(j.to_status)}</strong>).`);
      } else {
        setRoleBanner("wf-status-msg", "err", `Action failed: ${escHtml(j.error || "Permission denied or invalid state.")}`);
      }
    } catch {
      setRoleBanner("wf-status-msg", "err", "Network error while updating workflow status.");
    }
  }

  async function quickCoordinator4MDecision(entryId: string, action: "ACCEPT" | "REJECT") {
    try {
      const res = await apiFetch("/api/workflow/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          period: STATE.periodYm,
          item_type: "DEVIATION_4M",
          item_key: entryId,
          action,
          remark: action === "ACCEPT" ? "Accepted during Daily Plan vs Actual review" : "Rejected during Daily Plan vs Actual review",
        }),
      });
      const j = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
      if (res.ok && j.ok && j.payload) {
        applyFreshPayload(j.payload);
      }
    } catch { /* ignore */ }
  }

  // ============================================================================
  // TAB 12: USERS & ROLE CREDENTIAL DIRECTORY (OPERATION HEAD / PLANT HEAD)
  // ============================================================================
  function onNewUserRoleChange() {
    const role = (document.getElementById("usr-new-role") as HTMLSelectElement | null)?.value || "TEAM_LEADER";
    const mfSel = document.getElementById("usr-new-mf") as HTMLSelectElement | null;
    const shSel = document.getElementById("usr-new-shift") as HTMLSelectElement | null;
    if (!mfSel || !shSel) return;
    if (role === "TEAM_LEADER") {
      mfSel.disabled = false;
      shSel.disabled = false;
      if (mfSel.value === "ALL") mfSel.value = "MF1";
      if (shSel.value === "ALL") shSel.value = "A";
    } else if (role === "SHIFT_SUPERVISOR") {
      mfSel.value = "ALL";
      mfSel.disabled = true;
      shSel.disabled = false;
      if (shSel.value === "ALL") shSel.value = "A";
    } else if (role === "PRODUCTION_COORDINATOR" || role === "MF_MANAGER") {
      mfSel.disabled = false;
      if (mfSel.value === "ALL") mfSel.value = "MF1";
      shSel.value = "ALL";
      shSel.disabled = true;
    } else {
      mfSel.value = "ALL";
      shSel.value = "ALL";
      mfSel.disabled = true;
      shSel.disabled = true;
    }
  }

  async function loadUsersDirectory() {
    if (!canDoAction("A10")) return;
    try {
      const res = await apiFetch("/api/users");
      const j = await res.json().catch(() => ({ ok: false }));
      if (res.ok && j.ok && Array.isArray(j.users)) {
        USERS_LIST = j.users;
        renderUsersTable();
      }
    } catch { /* ignore */ }
  }

  function renderUsersTable() {
    const tb = document.getElementById("tb-users");
    if (!tb) return;
    const q = ((document.getElementById("inp-usr-search") as HTMLInputElement | null)?.value || "").trim().toLowerCase();
    const list = USERS_LIST.filter((u: any) => {
      if (!q) return true;
      return `${u.username} ${u.full_name} ${u.role_label} ${u.assigned_mf} ${u.assigned_shift}`.toLowerCase().includes(q);
    });
    if (!list.length) {
      tb.innerHTML = `<tr><td colspan="8" class="center" style="padding:14px;color:var(--text-muted);">No matching user accounts.</td></tr>`;
      return;
    }
    tb.innerHTML = list.map((u: any, idx: number) => {
      const isMe = CURRENT_USER && u.user_id === CURRENT_USER.user_id;
      const isActive = Boolean(u.is_active);
      return `<tr>
        <td><code>${escHtml(u.username)}</code></td>
        <td><strong>${escHtml(u.full_name)}</strong>${isMe ? ` <span class="pill blue">You</span>` : ""}</td>
        <td>${escHtml(u.role_label)}</td>
        <td class="center"><span class="pill blue">${escHtml(u.assigned_mf)}</span></td>
        <td class="center"><span class="pill purple">${escHtml(u.assigned_shift === "ALL" ? "ALL" : `Shift ${u.assigned_shift}`)}</span></td>
        <td class="center"><span class="pill ${isActive ? "green" : "red"}">${isActive ? "Active" : "Disabled"}</span></td>
        <td><input type="password" class="inline-txt-inp" id="usr-reset-pw-${idx}" placeholder="New password (min 6)" autocomplete="new-password" /></td>
        <td class="center" style="white-space:nowrap;">
          <button class="btn-xs" style="background:var(--blue);color:#fff;border-color:var(--blue);" onclick="resetUserPasswordFromRow('${escHtml(u.user_id)}',${idx})">Reset PW</button>
          ${!isMe ? `<button class="btn-xs" style="margin-left:4px;" onclick="toggleUserActiveFromRow('${escHtml(u.user_id)}',${isActive ? "false" : "true"})">${isActive ? "Disable" : "Enable"}</button>` : ""}
        </td>
      </tr>`;
    }).join("");
  }

  async function createUserFromPanel() {
    const getVal = (id: string) => (document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null)?.value || "";
    const username = getVal("usr-new-uname").trim();
    const full_name = getVal("usr-new-name").trim();
    const role = getVal("usr-new-role");
    const assigned_mf = getVal("usr-new-mf");
    const assigned_shift = getVal("usr-new-shift");
    const password = getVal("usr-new-pass");

    if (!username || !full_name) {
      setRoleBanner("usr-status-msg", "err", "Enter username and full name.");
      return;
    }
    if (AUTH_PASSWORD_REQUIRED && password.length < 6) {
      setRoleBanner("usr-status-msg", "err", "Enter a password of at least 6 characters.");
      return;
    }
    if (!AUTH_PASSWORD_REQUIRED && password && password.length < 6) {
      setRoleBanner("usr-status-msg", "err", "Password must be at least 6 characters if provided.");
      return;
    }

    setRoleBanner("usr-status-msg", "info", `⏳ Creating account ${escHtml(username)}...`);
    try {
      const res = await apiFetch("/api/users/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, full_name, role, assigned_mf, assigned_shift, password }),
      });
      const j = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
      if (res.ok && j.ok) {
        if (Array.isArray(j.users)) USERS_LIST = j.users;
        renderUsersTable();
        ["usr-new-uname", "usr-new-name", "usr-new-pass"].forEach((id) => {
          const el = document.getElementById(id) as HTMLInputElement | null;
          if (el) el.value = "";
        });
        setRoleBanner("usr-status-msg", "ok", `✔ Created user account <strong>${escHtml(username)}</strong>.`);
      } else {
        setRoleBanner("usr-status-msg", "err", escHtml(j.error || "Failed to create user."));
      }
    } catch {
      setRoleBanner("usr-status-msg", "err", "Network error while creating user account.");
    }
  }

  async function resetUserPasswordFromRow(userId: string, idx: number) {
    const inp = document.getElementById(`usr-reset-pw-${idx}`) as HTMLInputElement | null;
    const new_password = inp?.value || "";
    if (new_password.length < 6) {
      setRoleBanner("usr-status-msg", "err", "Enter a new password of at least 6 characters in that row.");
      return;
    }
    try {
      const res = await apiFetch("/api/users/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: userId, new_password }),
      });
      const j = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
      if (res.ok && j.ok) {
        if (Array.isArray(j.users)) USERS_LIST = j.users;
        renderUsersTable();
        setRoleBanner("usr-status-msg", "ok", "✔ Password updated successfully.");
      } else {
        setRoleBanner("usr-status-msg", "err", escHtml(j.error || "Password update failed."));
      }
    } catch {
      setRoleBanner("usr-status-msg", "err", "Network error while updating password.");
    }
  }

  async function toggleUserActiveFromRow(userId: string, nextActive: boolean) {
    try {
      const res = await apiFetch("/api/users/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: userId, is_active: nextActive }),
      });
      const j = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
      if (res.ok && j.ok) {
        if (Array.isArray(j.users)) USERS_LIST = j.users;
        renderUsersTable();
        setRoleBanner("usr-status-msg", "ok", `✔ Account status updated (${nextActive ? "Active" : "Disabled"}).`);
      } else {
        setRoleBanner("usr-status-msg", "err", escHtml(j.error || "Status update failed."));
      }
    } catch {
      setRoleBanner("usr-status-msg", "err", "Network error while updating account status.");
    }
  }

  // ============================================================================
  // AUTHENTICATION GATE & STRICT ROLE ACCESS CONTROL
  // ============================================================================
  function toggleBootDirPassBox() {
    const chk = document.getElementById("boot-seed-roles") as HTMLInputElement | null;
    const wrap = document.getElementById("boot-dir-pass-wrap");
    const inp = document.getElementById("boot-dir-password") as HTMLInputElement | null;
    const on = Boolean(chk?.checked);
    if (wrap) wrap.style.display = on ? "block" : "none";
    if (inp) inp.required = on;
  }

  function enforceRoleDefaultFilters(user: any) {
    if (!user) return;
    if (user.role === "TEAM_LEADER") {
      STATE.tlMf = user.assigned_mf;
      STATE.tlShift = user.assigned_shift;
      STATE.tlName = user.full_name;
    } else if (user.role === "SHIFT_SUPERVISOR") {
      STATE.tlShift = user.assigned_shift;
    } else if (user.role === "PRODUCTION_COORDINATOR" || user.role === "MF_MANAGER") {
      STATE.mf = user.assigned_mf;
      STATE.plannerMf = user.assigned_mf;
      STATE.tlMf = user.assigned_mf;
      const selMf = document.getElementById("sel-mf") as HTMLSelectElement | null;
      if (selMf) selMf.value = user.assigned_mf;
    }
  }

  function applyRoleAccessUI(user: any) {
    CURRENT_USER = user;
    const allowedTabs = getAllowedTabsForUser(user);
    const isTL = user.role === "TEAM_LEADER";
    const isSup = user.role === "SHIFT_SUPERVISOR";

    // Header identity pill & role badge
    const pill = document.getElementById("user-identity-pill");
    if (pill) pill.style.display = "inline-flex";
    const nameEl = document.getElementById("hdr-user-name");
    if (nameEl) nameEl.textContent = `${user.full_name} (${user.role_label})`;
    const scopeEl = document.getElementById("hdr-user-scope");
    if (scopeEl) {
      const mfPart = user.assigned_mf === "ALL" ? "All Plant" : user.assigned_mf;
      const shPart = user.assigned_shift === "ALL" ? "All Shifts" : `Shift ${user.assigned_shift}`;
      scopeEl.textContent = `${mfPart} • ${shPart}`;
    }
    const badgeEl = document.getElementById("hdr-role-badge");
    if (badgeEl) badgeEl.textContent = String(user.role_label || "USER").toUpperCase();

    // Hide executive-only top chrome only for roles with no V1/V2 access
    const hasExec = getViewAccess(user, "daily-exec") !== "N";
    document.body.classList.toggle("tl-only-mode", !hasExec);
    const rollupPnl = document.getElementById("pnl-tl-rollup");
    if (rollupPnl) rollupPnl.style.display = isTL ? "none" : "block";

    // Input Folder button strictly for Data Admin & Plant Head (full folder upload authority)
    const btnInput = document.getElementById("btn-top-input-folder");
    const canBulkFolder = user.role === "DATA_ADMIN" || user.role === "PLANT_HEAD";
    if (btnInput) btnInput.style.display = canBulkFolder ? "" : "none";
    const dhBulkBtn = document.getElementById("dh-btn-bulk-folder");
    if (dhBulkBtn) dhBulkBtn.style.display = canBulkFolder ? "" : "none";
    const crmRunBtn = document.getElementById("btn-run-crm-rollover");
    if (crmRunBtn) crmRunBtn.style.display = canDoAction("A2", user) ? "" : "none";
    const calloutFab = document.getElementById("btn-callout-fab");
    if (calloutFab) calloutFab.style.display = canDoAction("A8", user) ? "" : "none";
    // PPT & Snapshot buttons visible ONLY to Data Admin & Plant Head
    const allowExecExports = canExportExec(user);
    document.querySelectorAll(".ppt-snap-ctrl").forEach((el) => {
      const hEl = el as HTMLElement;
      if (hEl.id === "btn-popout-png") {
        hEl.style.display = allowExecExports && STATE.popoutCtx?.type === "CHART" ? "" : "none";
      } else {
        hEl.style.display = allowExecExports ? "" : "none";
      }
    });

    // Show/hide nav tabs strictly per W / R / No matrix, adding subtle R badge for read-only tabs
    document.querySelectorAll(".tab-btn[data-tab]").forEach((btn) => {
      const tabId = btn.getAttribute("data-tab") || "";
      const access = getViewAccess(user, tabId);
      const el = btn as HTMLElement;
      el.style.display = access !== "N" ? "" : "none";
      const oldTag = el.querySelector(".tab-ro-tag");
      if (oldTag) oldTag.remove();
      const showRoTag = access === "R" && !(tabId === "data-hub" && user.role === "PRODUCTION_COORDINATOR");
      if (showRoTag) {
        const tag = document.createElement("span");
        tag.className = "tab-ro-tag";
        tag.textContent = "R";
        tag.title = "Read-Only View";
        el.appendChild(tag);
      }
    });

    enforceRoleDefaultFilters(user);
    onNewUserRoleChange();

    // Navigate to role's primary workspace
    let defaultTab = "daily-exec";
    if (!hasExec) defaultTab = allowedTabs.includes("team-leader") ? "team-leader" : (allowedTabs[0] || "parts");
    else if (user.role === "PRODUCTION_PLANNER") defaultTab = "data-hub";
    else if (isSup || user.role === "PRODUCTION_COORDINATOR" || user.role === "MF_MANAGER") defaultTab = "workflow";
    switchTab(defaultTab, null);
  }

  let AUTH_PASSWORD_REQUIRED = false;
  let LOGIN_USERS_LIST: Array<{
    username: string;
    full_name: string;
    role: string;
    role_label: string;
    assigned_mf: string;
    assigned_shift: string;
    requires_shift?: boolean;
  }> = [];

  function onLoginUserSelectChange() {
    const sel = document.getElementById("login-user-select") as HTMLSelectElement | null;
    const shiftWrap = document.getElementById("login-shift-wrap");
    if (!sel || !shiftWrap) return;
    const uname = sel.value || "";
    const u = LOGIN_USERS_LIST.find((x) => x.username === uname);
    const needsShift = Boolean(u?.requires_shift || u?.role === "TEAM_LEADER" || u?.role === "SHIFT_SUPERVISOR");
    shiftWrap.style.display = needsShift ? "block" : "none";
  }

  async function initAuthGate(clearBanner = true) {
    try {
      const res = await fetch("/api/auth/status");
      const st = await res.json();
      AUTH_PASSWORD_REQUIRED = Boolean(st.password_required);
      LOGIN_USERS_LIST = Array.isArray(st.login_users) ? st.login_users : [];

      const formBoot = document.getElementById("form-auth-bootstrap");
      const formLogin = document.getElementById("form-auth-login");
      const subLbl = document.getElementById("auth-card-sub-lbl");
      const selWrap = document.getElementById("login-user-select-wrap");
      const unameWrap = document.getElementById("login-username-wrap");
      const pwWrap = document.getElementById("login-password-wrap");
      const shiftWrap = document.getElementById("login-shift-wrap");

      if (st.needs_setup && AUTH_PASSWORD_REQUIRED) {
        if (formBoot) formBoot.style.display = "flex";
        if (formLogin) formLogin.style.display = "none";
        if (subLbl) subLbl.textContent = "First-Run Operation Head Setup — Initialize Plant Role Credentials";
        toggleBootDirPassBox();
      } else {
        if (formBoot) formBoot.style.display = "none";
        if (formLogin) formLogin.style.display = "flex";
        if (AUTH_PASSWORD_REQUIRED) {
          if (selWrap) selWrap.style.display = "none";
          if (shiftWrap) shiftWrap.style.display = "none";
          if (unameWrap) unameWrap.style.display = "block";
          if (pwWrap) pwWrap.style.display = "block";
          if (subLbl) subLbl.textContent = "Sign in with your assigned credentials";
        } else {
          if (selWrap) selWrap.style.display = "block";
          if (unameWrap) unameWrap.style.display = "none";
          if (pwWrap) pwWrap.style.display = "none";
          if (subLbl) subLbl.textContent = "Select your user account to continue";
          const sel = document.getElementById("login-user-select") as HTMLSelectElement | null;
          if (sel) {
            const prevVal = sel.value;
            sel.innerHTML = LOGIN_USERS_LIST.map((u) => {
              const scopeTxt = u.assigned_mf && u.assigned_mf !== "ALL" ? ` (${u.assigned_mf})` : "";
              return `<option value="${escHtml(u.username)}">${escHtml(u.full_name)}${escHtml(scopeTxt)}</option>`;
            }).join("");
            if (prevVal && LOGIN_USERS_LIST.some((u) => u.username === prevVal)) {
              sel.value = prevVal;
            }
          }
          onLoginUserSelectChange();
        }
      }
    } catch { /* ignore */ }
    if (clearBanner) showAuthOverlay("", false);
    else showAuthOverlay((document.getElementById("auth-err-banner")?.textContent) || "", true);
  }

  async function submitFirstRunBootstrap(ev: Event) {
    ev.preventDefault();
    const getVal = (id: string) => (document.getElementById(id) as HTMLInputElement | null)?.value || "";
    const username = getVal("boot-username").trim();
    const full_name = getVal("boot-fullname").trim();
    const password = getVal("boot-password");
    const seed_plant_roles = Boolean((document.getElementById("boot-seed-roles") as HTMLInputElement | null)?.checked);
    const directory_password = seed_plant_roles ? getVal("boot-dir-password") : undefined;

    showAuthOverlay("Initializing secure accounts...", false);
    try {
      const res = await fetch("/api/auth/bootstrap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, full_name, password, seed_plant_roles, directory_password }),
      });
      const j = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
      if (res.ok && j.ok && j.token && j.user) {
        AUTH_TOKEN = j.token;
        applyRoleAccessUI(j.user);
        hideAuthOverlay();
        await loadAllDataFromServer();
        await loadUsersDirectory();
      } else {
        showAuthOverlay(j.error || "Initialization failed.", true);
      }
    } catch {
      showAuthOverlay("Network error while initializing portal.", true);
    }
  }

  async function submitCredentialLogin(ev: Event) {
    ev.preventDefault();
    let username = "";
    let password = "";
    let shift: string | undefined;

    if (AUTH_PASSWORD_REQUIRED) {
      username = ((document.getElementById("login-username") as HTMLInputElement | null)?.value || "").trim();
      password = (document.getElementById("login-password") as HTMLInputElement | null)?.value || "";
      if (!username || !password) {
        showAuthOverlay("Please enter both username and password.", true);
        return;
      }
    } else {
      username = ((document.getElementById("login-user-select") as HTMLSelectElement | null)?.value || "").trim();
      if (!username) {
        showAuthOverlay("Please select a user.", true);
        return;
      }
      const u = LOGIN_USERS_LIST.find((x) => x.username === username);
      if (u?.requires_shift || u?.role === "TEAM_LEADER" || u?.role === "SHIFT_SUPERVISOR") {
        shift = (document.getElementById("login-shift-select") as HTMLSelectElement | null)?.value || "A";
      }
    }

    showAuthOverlay("Signing in...", false);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password, shift }),
      });
      const j = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
      if (res.ok && j.ok && j.token && j.user) {
        AUTH_TOKEN = j.token;
        const pwInp = document.getElementById("login-password") as HTMLInputElement | null;
        if (pwInp) pwInp.value = "";
        applyRoleAccessUI(j.user);
        hideAuthOverlay();
        await loadAllDataFromServer();
        if (canDoAction("A10", j.user)) {
          await loadUsersDirectory();
        }
      } else {
        showAuthOverlay(j.error || "Sign in failed.", true);
      }
    } catch {
      showAuthOverlay("Network error while signing in.", true);
    }
  }

  async function signOutCurrentUser() {
    try {
      if (AUTH_TOKEN) {
        await apiFetch("/api/auth/logout", { method: "POST" });
      }
    } catch { /* ignore */ }
    AUTH_TOKEN = "";
    CURRENT_USER = null;
    DATA = null;
    DEV_LIST = [];
    TODAY_ESC_LIST = [];
    USERS_LIST = [];
    document.body.classList.remove("tl-only-mode");
    const pill = document.getElementById("user-identity-pill");
    if (pill) pill.style.display = "none";
    showAuthOverlay("Signed out. Select a user to sign in.", false);
    await initAuthGate(false);
  }

  // ============================================================================
  // v40: TAB 9 (DAILY REPORT & MORNING PLAN) & TAB 10 (SHIFT PLAN VS ACTUAL)
  // ============================================================================
  function fmtDRDateDMY(iso: string): string {
    if (!iso) return "--";
    const s = String(iso).slice(0, 10);
    const parts = s.split("-");
    if (parts.length !== 3) return s;
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const mi = parseInt(parts[1], 10) - 1;
    return `${parts[2]}-${months[mi] || parts[1]}-${parts[0]}`;
  }

  function drNormMFName(mf: any): string {
    const up = String(mf || "").trim().toUpperCase();
    if (up === "MF1" || up === "M1" || up.includes("MINI FACTORY 1")) return "MF1";
    if (up === "MF2" || up === "M2" || up.includes("MINI FACTORY 2")) return "MF2";
    if (up === "MF3" || up === "M3" || up.includes("MINI FACTORY 3")) return "MF3";
    if (up.includes("MACHINING") || up === "M/C") return "Machining";
    return String(mf || "").trim() || "Other";
  }

  function drMFPillClass(mf: string): string {
    const n = drNormMFName(mf);
    if (n === "MF1") return "mf-1";
    if (n === "MF2") return "mf-2";
    if (n === "MF3") return "mf-3";
    if (n === "Machining") return "mf-mc";
    return "";
  }

  function setDailyReport4MDateScope(val: string) {
    STATE.dr4MDateOnly = val !== "ALL_DATES";
    const sel = document.getElementById("sel-dr-4m-date-scope") as HTMLSelectElement | null;
    if (sel) sel.value = STATE.dr4MDateOnly ? "DAY_ONLY" : "ALL_DATES";
    renderDailyReportTab();
  }

  function matchesV40StatusMode(d: any, statusMode: string): boolean {
    const st = String(d?.["Status"] || "Open").trim().toLowerCase();
    if (statusMode === "OPEN" && (st === "closed" || st === "resolved")) return false;
    if (statusMode === "CLOSED" && st !== "closed" && st !== "resolved") return false;
    return true;
  }

  function getV40MFLevel4MDevs(mfNormName: string, refDateIso: string, statusMode = "OPEN", strictDateOnly = true) {
    return (DEV_LIST || []).filter((d: any) => {
      if (drNormMFName(d["Mini Factory"]) !== mfNormName) return false;
      const pNo = String(d["Product Number"] || "").trim();
      if (!(!pNo || pNo === "ALL" || String(d["Level"] || "").toUpperCase() === "MF")) return false;
      if (!matchesV40StatusMode(d, statusMode)) return false;
      if (strictDateOnly && refDateIso) {
        return is4MForSelectedDate(d, refDateIso);
      }
      return true;
    });
  }

  function getV40Product4MDevs(mfName: string, partNo: string, prodKey: string, refDate: string, statusMode = "OPEN", strictDateOnly = true) {
    const normMf = drNormMFName(mfName);
    const pClean = String(partNo || "").trim();
    const allMatch = (DEV_LIST || []).filter((d: any) => {
      if (!matchesV40StatusMode(d, statusMode)) return false;
      const matchesPart =
        (prodKey && d["Key"] === prodKey) ||
        (drNormMFName(d["Mini Factory"]) === normMf &&
          String(d["Product Number"] || "").trim() === pClean &&
          pClean !== "" &&
          pClean !== "ALL");
      if (!matchesPart) return false;
      if (strictDateOnly && refDate) {
        return is4MForSelectedDate(d, refDate);
      }
      return true;
    });
    if (!allMatch.length) return [];
    return [...allMatch].sort((a: any, b: any) => {
      const am = is4MForSelectedDate(a, refDate) ? 1 : 0;
      const bm = is4MForSelectedDate(b, refDate) ? 1 : 0;
      if (bm !== am) return bm - am;
      return String(b["Updated At"] || "").localeCompare(String(a["Updated At"] || ""));
    });
  }

  function canWriteDailyReport(): boolean {
    return getViewAccess(CURRENT_USER, "daily-report") === "W";
  }

  function setDailyReportSubView(view: string) {
    STATE.drSubView = view === "TODAY" ? "TODAY" : "YESTERDAY";
    document.getElementById("btn-dr-sub-yday")?.classList.toggle("active", STATE.drSubView === "YESTERDAY");
    document.getElementById("btn-dr-sub-today")?.classList.toggle("active", STATE.drSubView === "TODAY");
    const ySec = document.getElementById("dr-sec-yesterday");
    const tSec = document.getElementById("dr-sec-today");
    if (ySec) ySec.style.display = STATE.drSubView === "YESTERDAY" ? "" : "none";
    if (tSec) tSec.style.display = STATE.drSubView === "TODAY" ? "" : "none";
    if (STATE.drSubView === "TODAY") renderTodayPlanSection();
    else renderDailyReportTab();
  }

  function setDailyReportUnit(unit: string) {
    STATE.drUnit = unit === "QTY" ? "QTY" : "VAL";
    document.getElementById("btn-dr-val")?.classList.toggle("active", STATE.drUnit === "VAL");
    document.getElementById("btn-dr-qty")?.classList.toggle("active", STATE.drUnit === "QTY");
    renderDailyReportTab();
  }

  function toggleDailyReportActiveOnly(checked: boolean) {
    STATE.drActiveOnly = Boolean(checked);
    renderDailyReportTab();
  }

  function toggleDailyReportNegOnly(checked: boolean) {
    STATE.drNegOnly = Boolean(checked);
    const chk = document.getElementById("chk-dr-neg") as HTMLInputElement | null;
    if (chk) chk.checked = STATE.drNegOnly;
    renderDailyReportTab();
  }

  function toggleDailyReportMF(key: string) {
    const idx = STATE.drExpanded.indexOf(key);
    if (idx >= 0) STATE.drExpanded.splice(idx, 1);
    else STATE.drExpanded.push(key);
    renderDailyReportTab();
  }

  function expandCollapseDailyReport(open: boolean) {
    if (!open) {
      STATE.drExpanded = [];
      renderDailyReportTab();
      return;
    }
    const res = buildDailyReportData();
    STATE.drExpanded = res.blocks.map((b: any) => b.key);
    renderDailyReportTab();
  }

  function toggleDailyReportPresentMode() {
    const pnl = document.getElementById("pnl-daily-report");
    const btn = document.getElementById("btn-dr-present");
    if (!pnl) return;
    const isNow = !pnl.classList.contains("dr-present-mode");
    pnl.classList.toggle("dr-present-mode", isNow);
    if (btn) {
      btn.textContent = isNow ? "✕ Exit Present" : "🖥️ Present View";
      btn.classList.toggle("btn-present-active", isNow);
    }
  }

  function exitDailyReportPresentMode() {
    const pnl = document.getElementById("pnl-daily-report");
    const btn = document.getElementById("btn-dr-present");
    if (pnl && pnl.classList.contains("dr-present-mode")) {
      pnl.classList.remove("dr-present-mode");
      if (btn) {
        btn.textContent = "🖥️ Present View";
        btn.classList.remove("btn-present-active");
      }
    }
  }

  function buildDailyReportData() {
    const snap = computeMetricsForSelectedDate();
    const selDate = STATE.selectedDate || DATA?.meta?.default_ref_date || "";
    const dmy = fmtDRDateDMY(selDate);
    const statusMode = (document.getElementById("sel-dr-4m-status") as HTMLSelectElement | null)?.value || "OPEN";
    const q = ((document.getElementById("inp-dr-search") as HTMLInputElement | null)?.value || "").trim().toLowerCase();
    const isVal = STATE.drUnit === "VAL";

    const mfBuckets: Record<string, any> = {};
    const baseOrder = ["MF1", "MF2", "MF3", "Machining"];
    baseOrder.forEach((m) => {
      if (STATE.mf !== "ALL" && drNormMFName(STATE.mf) !== m) return;
      mfBuckets[m] = {
        key: `DR::${selDate}::${m}`,
        date: selDate,
        mf: m,
        raw_mf: m,
        is_mach: m === "Machining",
        dmy,
        day_p_q: 0, day_a_q: 0, mtd_p_q: 0, mtd_a_q: 0,
        day_p_v: 0, day_a_v: 0, mtd_p_v: 0, mtd_a_v: 0,
        mf_devs: getV40MFLevel4MDevs(m, selDate, statusMode, STATE.dr4MDateOnly),
        prod_dev_count: 0,
        open_4m: 0,
        items: [] as any[],
      };
    });

    (snap.parts || []).filter((p: any) => matchesMFAndLine(p.mf, p.line)).forEach((p: any) => {
      const m = drNormMFName(p.mf);
      if (!mfBuckets[m]) {
        if (STATE.mf !== "ALL" && drNormMFName(STATE.mf) !== m) return;
        mfBuckets[m] = {
          key: `DR::${selDate}::${m}`,
          date: selDate,
          mf: m,
          raw_mf: p.mf || m,
          is_mach: isMachiningMF(m),
          dmy,
          day_p_q: 0, day_a_q: 0, mtd_p_q: 0, mtd_a_q: 0,
          day_p_v: 0, day_a_v: 0, mtd_p_v: 0, mtd_a_v: 0,
          mf_devs: getV40MFLevel4MDevs(m, selDate, statusMode, STATE.dr4MDateOnly),
          prod_dev_count: 0,
          open_4m: 0,
          items: [] as any[],
        };
      }
      const b = mfBuckets[m];
      const devs = getV40Product4MDevs(m, p.part, p.key, selDate, statusMode, STATE.dr4MDateOnly);
      const devTxt = devs.map((d: any) => `${d["4M Category"] || ""} ${d["Issues"] || ""} ${d["Action Taken"] || ""}`).join(" ");
      if (q) {
        const hay = `${m} ${p.part} ${p.name} ${p.line || ""} ${devTxt}`.toLowerCase();
        if (!hay.includes(q)) return;
      }

      const pr = b.is_mach ? 0 : Number(p.unit_price || 0);
      const dpq = Number(p.day_plan_q || 0);
      const daq = Number(p.day_act_q || 0);
      const mpq = Number(p.cumm_plan_q || 0);
      const maq = Number(p.cumm_act_q || 0);

      b.day_p_q += dpq; b.day_a_q += daq; b.mtd_p_q += mpq; b.mtd_a_q += maq;
      b.day_p_v += dpq * pr; b.day_a_v += daq * pr; b.mtd_p_v += mpq * pr; b.mtd_a_v += maq * pr;

      const hasAct = dpq > 0 || daq !== 0 || mpq > 0 || maq !== 0;
      const dayDelta = isVal && !b.is_mach ? (daq - dpq) * pr : (daq - dpq);
      if ((!STATE.drActiveOnly || hasAct) && (!STATE.drNegOnly || dayDelta < -0.001)) {
        b.prod_dev_count += devs.length;
        b.items.push({
          key: p.key,
          part: p.part,
          name: p.name,
          line: p.line || "",
          dpq, daq, mpq, maq,
          dpv: dpq * pr, dav: daq * pr, mpv: mpq * pr, mav: maq * pr,
          devs,
        });
      }
    });

    const blocks = Object.values(mfBuckets).map((b: any) => {
      b.open_4m = (b.mf_devs?.length || 0) + (b.prod_dev_count || 0);
      return b;
    });

    const tot = {
      day_p_q: 0, day_a_q: 0, mtd_p_q: 0, mtd_a_q: 0,
      day_p_v: 0, day_a_v: 0, mtd_p_v: 0, mtd_a_v: 0,
      mf_4m: 0, prod_4m: 0, open_4m: 0,
    };
    blocks.forEach((b: any) => {
      tot.day_p_q += b.day_p_q; tot.day_a_q += b.day_a_q;
      tot.mtd_p_q += b.mtd_p_q; tot.mtd_a_q += b.mtd_a_q;
      tot.day_p_v += b.day_p_v; tot.day_a_v += b.day_a_v;
      tot.mtd_p_v += b.mtd_p_v; tot.mtd_a_v += b.mtd_a_v;
      tot.mf_4m += (b.mf_devs?.length || 0);
      tot.prod_4m += (b.prod_dev_count || 0);
      tot.open_4m += b.open_4m;
    });
    return { dmy, selDate, statusMode, blocks, tot };
  }

  function renderDailyReportTab() {
    if (!DATA || getViewAccess(CURRENT_USER, "daily-report") === "N") return;
    const badge = document.getElementById("dr-date-badge");
    if (badge) badge.textContent = fmtDRDateDMY(STATE.selectedDate || DATA?.meta?.default_ref_date || "");

    const addEscBtn = document.getElementById("btn-tp-add-esc");
    if (addEscBtn) addEscBtn.style.display = canWriteDailyReport() ? "" : "none";

    if (STATE.drSubView === "TODAY") {
      renderTodayPlanSection();
      return;
    }

    const { dmy, statusMode, blocks, tot } = buildDailyReportData();
    const isVal = STATE.drUnit === "VAL";
    const fmtM = (v: number) => (isVal ? fmtVal(v) : fmtQty(v));

    const kpiRow = document.getElementById("dr-kpi-row");
    if (kpiRow) {
      const dp = isVal ? tot.day_p_v : tot.day_p_q;
      const da = isVal ? tot.day_a_v : tot.day_a_q;
      const dd = da - dp;
      const dAch = dp > 0 ? (da / dp) * 100 : (da > 0 ? 100 : 0);
      const mp = isVal ? tot.mtd_p_v : tot.mtd_p_q;
      const ma = isVal ? tot.mtd_a_v : tot.mtd_a_q;
      const md = ma - mp;
      const mAch = mp > 0 ? (ma / mp) * 100 : (ma > 0 ? 100 : 0);
      const fLbl = statusMode === "CLOSED" ? "Closed" : (statusMode === "ALL" ? "All" : "Open");
      const scopePillLbl = STATE.dr4MDateOnly ? `${fLbl} • Day Only` : `${fLbl} • All Dates`;
      kpiRow.innerHTML = `
        <div class="dr-kpi-card" style="border-left-color:#1d4ed8;">
          <div class="dr-kpi-lbl">Day Actual (${escHtml(dmy)})</div>
          <div class="dr-kpi-val">${fmtM(da)}</div>
          <div class="dr-kpi-sub">Plan: ${fmtM(dp)} • Ach: ${dAch.toFixed(1)}%</div>
        </div>
        <div class="dr-kpi-card" style="border-left-color:${dd < 0 ? "#dc2626" : "#059669"};">
          <div class="dr-kpi-lbl">Day Variance</div>
          <div class="dr-kpi-val" style="color:${dd < 0 ? "var(--red)" : "var(--green)"};">${dd >= 0 ? "+" : ""}${fmtM(dd)}</div>
          <div class="dr-kpi-sub">${isVal ? scaleUnitLabel() : "Nos"} vs Daily Plan</div>
        </div>
        <div class="dr-kpi-card" style="border-left-color:#0f766e;">
          <div class="dr-kpi-lbl">MTD Actual</div>
          <div class="dr-kpi-val">${fmtM(ma)}</div>
          <div class="dr-kpi-sub">Plan: ${fmtM(mp)} • Ach: ${mAch.toFixed(1)}%</div>
        </div>
        <div class="dr-kpi-card" style="border-left-color:${md < 0 ? "#dc2626" : "#059669"};">
          <div class="dr-kpi-lbl">MTD Variance</div>
          <div class="dr-kpi-val" style="color:${md < 0 ? "var(--red)" : "var(--green)"};">${md >= 0 ? "+" : ""}${fmtM(md)}</div>
          <div class="dr-kpi-sub">Cumulative through ${escHtml(dmy)}</div>
        </div>
        <div class="dr-kpi-card" style="border-left-color:#d97706;">
          <div class="dr-kpi-lbl">4M Deviations <span id="dr-kpi-4m-filter-pill" class="pill amber" style="margin-left:4px;">${escHtml(scopePillLbl)}</span></div>
          <div class="dr-kpi-val" id="dr-kpi-4m-main">${tot.open_4m} Issue${tot.open_4m === 1 ? "" : "s"}</div>
          <div class="dr-kpi-sub" id="dr-kpi-4m-split">MF: ${tot.mf_4m} • Product: ${tot.prod_4m}</div>
        </div>
      `;
    }

    const tb = document.getElementById("tb-daily-report");
    const tf = document.getElementById("tf-daily-report");
    if (!tb || !tf) return;

    const canAdd4M = canDoAction("A5");
    let html = "";
    blocks.forEach((b: any) => {
      const hideV = isVal && b.is_mach;
      const dp = isVal ? b.day_p_v : b.day_p_q;
      const da = isVal ? b.day_a_v : b.day_a_q;
      const dd = da - dp;
      const dAch = dp > 0 ? (da / dp) * 100 : (da > 0 ? 100 : 0);
      const mp = isVal ? b.mtd_p_v : b.mtd_p_q;
      const ma = isVal ? b.mtd_a_v : b.mtd_a_q;
      const md = ma - mp;
      const mAch = mp > 0 ? (ma / mp) * 100 : (ma > 0 ? 100 : 0);
      const isOpen = STATE.drExpanded.includes(b.key);
      const keyEsc = escHtml(b.key).replace(/'/g, "\\'");

      html += `
        <tr class="dr-mf-row ${isOpen ? "dr-expanded-row" : ""}" onclick="toggleDailyReportMF('${keyEsc}')">
          <td style="font-weight:700;white-space:nowrap;">${escHtml(b.dmy)}</td>
          <td class="dr-mf-cell">
            <span class="dr-toggle-icon">${isOpen ? "▾" : "▸"}</span>
            <span class="dr-mf-pill ${drMFPillClass(b.mf)}">${escHtml(b.mf)}</span>
            <span style="font-size:9.5px;color:var(--text-muted);margin-left:3px;">(${b.items.length})</span>
          </td>
          <td class="num">${hideV ? "--" : fmtM(dp)}</td>
          <td class="num" style="font-weight:800;">${hideV ? "--" : fmtM(da)}</td>
          <td class="num" style="font-weight:800;color:${hideV ? "var(--text-muted)" : (dd < 0 ? "var(--red)" : "var(--green)")};">${hideV ? "--" : ((dd >= 0 ? "+" : "") + fmtM(dd))}</td>
          <td class="num">${hideV ? "--" : `<span class="pill ${dAch >= 95 ? "green" : (dAch >= 80 ? "amber" : "red")}">${dAch.toFixed(0)}%</span>`}</td>
          <td class="num">${hideV ? "--" : fmtM(mp)}</td>
          <td class="num" style="font-weight:800;">${hideV ? "--" : fmtM(ma)}</td>
          <td class="num" style="font-weight:800;color:${hideV ? "var(--text-muted)" : (md < 0 ? "var(--red)" : "var(--green)")};">${hideV ? "--" : ((md >= 0 ? "+" : "") + fmtM(md))}</td>
          <td class="num">${hideV ? "--" : `<span class="pill ${mAch >= 95 ? "green" : (mAch >= 80 ? "amber" : "red")}">${mAch.toFixed(0)}%</span>`}</td>
          <td class="num"><span class="pill ${b.open_4m > 0 ? "red" : "green"}">${b.open_4m}</span></td>
        </tr>
      `;

      if (isOpen) {
        const mfKey = escHtml(`MF::${b.raw_mf || b.mf}::ALL`).replace(/'/g, "\\'");
        const mfEscJs = escHtml(b.raw_mf || b.mf).replace(/'/g, "\\'");
        const bDateEsc = escHtml(b.date || "").replace(/'/g, "\\'");
        let mf4mRowsHtml = "";
        if (!b.mf_devs || b.mf_devs.length === 0) {
          const emptyMsg = STATE.dr4MDateOnly
            ? `No MiniFactory-level 4M deviations logged for ${escHtml(b.dmy)}.`
            : "No MiniFactory-level (Common) 4M deviations under current status filter.";
          mf4mRowsHtml = `<tr><td colspan="8" class="center" style="padding:8px;color:var(--text-muted);">${emptyMsg}</td></tr>`;
        } else {
          mf4mRowsHtml = b.mf_devs.map((dev: any) => {
            const dSt = String(dev["Status"] || "Open");
            const stCls = isOpen4MStatus(dev) ? "amber" : "green";
            const dEntryEsc = escHtml(dev.Entry_ID || "").replace(/'/g, "\\'");
            return `
              <tr>
                <td class="center"><span class="m4-badge m4-${escHtml(dev["4M Category"] || "Machine")}">${escHtml(dev["4M Category"] || "--")}</span></td>
                <td class="wrap-cell">${escHtml(dev["Issues"] || "--")}</td>
                <td class="wrap-cell">${escHtml(dev["Action Taken"] || "--")}</td>
                <td>${escHtml(dev["Responsible"] || "--")}</td>
                <td style="white-space:nowrap;">${escHtml(dev["Target Date"] || "--")}</td>
                <td class="center">${escHtml(dev["Escalation"] || "None")}</td>
                <td class="center"><span class="pill ${stCls}">${escHtml(dSt)}</span></td>
                <td class="center">${canAdd4M ? `<button type="button" class="btn-edit" onclick="event.stopPropagation();openEdit4MModal('${dEntryEsc}')">Edit</button>` : "--"}</td>
              </tr>
            `;
          }).join("");
        }

        const inner = b.items.length
          ? b.items.map((it: any) => {
              const idp = isVal ? it.dpv : it.dpq;
              const ida = isVal ? it.dav : it.daq;
              const idd = ida - idp;
              const imp = isVal ? it.mpv : it.mpq;
              const ima = isVal ? it.mav : it.maq;
              const imd = ima - imp;
              const firstDev = it.devs?.[0];
              const devHtml = firstDev
                ? `<span class="m4-badge m4-${escHtml(firstDev["4M Category"] || "Machine")}">${escHtml(firstDev["4M Category"] || "")}</span> ${escHtml(String(firstDev["Issues"] || "").slice(0, 65))}`
                : `<span style="color:var(--text-muted);">--</span>`;
              const pkEsc = escHtml(it.key || `PART::${b.raw_mf}::${it.part}`).replace(/'/g, "\\'");
              const mfEsc = escHtml(b.raw_mf || b.mf).replace(/'/g, "\\'");
              const pNoEsc = escHtml(it.part).replace(/'/g, "\\'");
              const pNmEsc = escHtml(it.name).replace(/'/g, "\\'");
              const btn4mHtml = canAdd4M
                ? (firstDev
                    ? `<button type="button" class="btn-edit" onclick="event.stopPropagation();openEdit4MModal('${escHtml(firstDev.Entry_ID || "").replace(/'/g, "\\'")}')">Edit</button> <button type="button" class="btn-log" onclick="event.stopPropagation();openNew4MModal('${pkEsc}','PART','${mfEsc}','${pNoEsc}','${pNmEsc}','','${bDateEsc}')">+4M</button>`
                    : `<button type="button" class="btn-log" onclick="event.stopPropagation();openNew4MModal('${pkEsc}','PART','${mfEsc}','${pNoEsc}','${pNmEsc}','','${bDateEsc}')">+4M</button>`)
                : "--";
              return `
                <tr>
                  <td style="font-weight:800;color:var(--blue);white-space:nowrap;">${escHtml(it.part)}</td>
                  <td style="min-width:150px;">${escHtml(it.name)}</td>
                  <td class="num">${hideV ? "--" : fmtM(idp)}</td>
                  <td class="num" style="font-weight:700;">${hideV ? "--" : fmtM(ida)}</td>
                  <td class="num" style="color:${idd < 0 ? "var(--red)" : "var(--green)"};font-weight:800;">${hideV ? "--" : ((idd >= 0 ? "+" : "") + fmtM(idd))}</td>
                  <td class="num">${hideV ? "--" : fmtM(imp)}</td>
                  <td class="num" style="font-weight:700;">${hideV ? "--" : fmtM(ima)}</td>
                  <td class="num" style="color:${imd < 0 ? "var(--red)" : "var(--green)"};font-weight:800;">${hideV ? "--" : ((imd >= 0 ? "+" : "") + fmtM(imd))}</td>
                  <td class="wrap-cell" style="min-width:180px;">${devHtml}</td>
                  <td class="center" style="white-space:nowrap;">${btn4mHtml}</td>
                </tr>
              `;
            }).join("")
          : `<tr><td colspan="10" class="center" style="padding:10px;color:var(--text-muted);">No matching products for ${escHtml(b.mf)}.</td></tr>`;

        html += `
          <tr class="dr-drill-wrap">
            <td colspan="11">
              <div class="dr-drill-inner">
                <div class="dr-mf-4m-box">
                  <div class="dr-drill-sec-hdr">
                    <span>📌 ${escHtml(b.mf)} — MiniFactory Overall 4M Deviations (${STATE.dr4MDateOnly ? escHtml(b.dmy) + " • " : ""}${b.mf_devs.length})</span>
                    ${canAdd4M ? `<button type="button" class="btn-log" onclick="event.stopPropagation();openNew4MModal('${mfKey}','MF','${mfEscJs}','ALL','Mini Factory Summary','','${bDateEsc}')">+ Add MF 4M</button>` : ""}
                  </div>
                  <div class="dr-tbl-wrap">
                    <table class="data-grid">
                      <thead>
                        <tr>
                          <th class="center">4M</th><th>Issues</th><th>Action Taken</th><th>Responsible</th><th>Target Date</th><th class="center">Escalation</th><th class="center">Status</th><th class="center">Action</th>
                        </tr>
                      </thead>
                      <tbody>${mf4mRowsHtml}</tbody>
                    </table>
                  </div>
                </div>
                <div class="dr-drill-sec-hdr">
                  <span>${escHtml(b.mf)} — Product-Level Recap (${escHtml(b.dmy)})</span>
                  <span class="pill blue">${b.items.length} Products</span>
                </div>
                <div class="dr-tbl-wrap">
                  <table class="data-grid">
                    <thead>
                      <tr>
                        <th>Part #</th><th>Product Name</th>
                        <th class="num">Day Plan</th><th class="num">Day Act</th><th class="num">Day Δ</th>
                        <th class="num">MTD Plan</th><th class="num">MTD Act</th><th class="num">MTD Δ</th>
                        <th>4M Issue Summary</th><th class="center">+4M</th>
                      </tr>
                    </thead>
                    <tbody>${inner}</tbody>
                  </table>
                </div>
              </div>
            </td>
          </tr>
        `;
      }
    });

    tb.innerHTML = html || `<tr><td colspan="11" class="center" style="padding:16px;color:var(--text-muted);">No data available for selected date.</td></tr>`;

    const tdp = isVal ? tot.day_p_v : tot.day_p_q;
    const tda = isVal ? tot.day_a_v : tot.day_a_q;
    const tdd = tda - tdp;
    const tdAch = tdp > 0 ? (tda / tdp) * 100 : (tda > 0 ? 100 : 0);
    const tmp = isVal ? tot.mtd_p_v : tot.mtd_p_q;
    const tma = isVal ? tot.mtd_a_v : tot.mtd_a_q;
    const tmd = tma - tmp;
    const tmAch = tmp > 0 ? (tma / tmp) * 100 : (tma > 0 ? 100 : 0);
    tf.innerHTML = `
      <tr>
        <td>${escHtml(dmy)}</td>
        <td>TOTAL</td>
        <td class="num">${fmtM(tdp)}</td>
        <td class="num">${fmtM(tda)}</td>
        <td class="num" style="color:${tdd < 0 ? "var(--red)" : "var(--green)"};">${tdd >= 0 ? "+" : ""}${fmtM(tdd)}</td>
        <td class="num">${tdAch.toFixed(1)}%</td>
        <td class="num">${fmtM(tmp)}</td>
        <td class="num">${fmtM(tma)}</td>
        <td class="num" style="color:${tmd < 0 ? "var(--red)" : "var(--green)"};">${tmd >= 0 ? "+" : ""}${fmtM(tmd)}</td>
        <td class="num">${tmAch.toFixed(1)}%</td>
        <td class="num">${tot.open_4m}</td>
      </tr>
    `;
  }

  function exportDailyReportCSV() {
    const { dmy, blocks } = buildDailyReportData();
    const rows = [["Date", "MiniFactory", "Day Plan Qty", "Day Actual Qty", "Day Delta Qty", "MTD Plan Qty", "MTD Actual Qty", "Day Plan Val", "Day Actual Val", "MTD Plan Val", "MTD Actual Val", "Open 4M"]];
    blocks.forEach((b: any) => {
      rows.push([
        dmy, b.mf,
        b.day_p_q.toFixed(0), b.day_a_q.toFixed(0), (b.day_a_q - b.day_p_q).toFixed(0),
        b.mtd_p_q.toFixed(0), b.mtd_a_q.toFixed(0),
        b.is_mach ? "" : b.day_p_v.toFixed(2), b.is_mach ? "" : b.day_a_v.toFixed(2),
        b.is_mach ? "" : b.mtd_p_v.toFixed(2), b.is_mach ? "" : b.mtd_a_v.toFixed(2),
        String(b.open_4m),
      ]);
    });
    const csv = rows.map(r => r.map(x => `"${String(x ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
    a.download = `Daily_Report_Summary_${dmy}.csv`;
    a.click();
  }

  function exportDailyReportDetailCSV() {
    const { dmy, blocks } = buildDailyReportData();
    const rows = [["Date", "MiniFactory", "Product No.", "Product Name", "Day Plan Qty", "Day Actual Qty", "MTD Plan Qty", "MTD Actual Qty", "4M Category", "4M Issue"]];
    blocks.forEach((b: any) => {
      b.items.forEach((it: any) => {
        const d0 = it.devs?.[0];
        rows.push([
          dmy, b.mf, it.part, it.name,
          it.dpq.toFixed(0), it.daq.toFixed(0), it.mpq.toFixed(0), it.maq.toFixed(0),
          d0 ? (d0["4M Category"] || "") : "", d0 ? (d0["Issues"] || "") : "",
        ]);
      });
    });
    const csv = rows.map(r => r.map(x => `"${String(x ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
    a.download = `Daily_Report_Detail_${dmy}.csv`;
    a.click();
  }

  // ---- Today's Plan & Morning Escalations (Sub-view B) ----
  function onTodayPlanDateChange(d: string) {
    STATE.todayPlanDate = d;
    renderTodayPlanSection();
  }

  function toggleTodayPlanMF(key: string) {
    const idx = STATE.tpExpanded.indexOf(key);
    if (idx >= 0) STATE.tpExpanded.splice(idx, 1);
    else STATE.tpExpanded.push(key);
    renderTodayPlanSection();
  }

  function buildTodayPlanData() {
    const planDate = STATE.todayPlanDate || DATA?.meta?.default_today_date || STATE.selectedDate || "";
    const dmy = fmtDRDateDMY(planDate);
    const escStatus = (document.getElementById("sel-tp-esc-status") as HTMLSelectElement | null)?.value || "OPEN";
    const q = ((document.getElementById("inp-tp-search") as HTMLInputElement | null)?.value || "").trim().toLowerCase();

    const prodByPart: Record<string, any> = {};
    (DATA?.products || []).forEach((p: any) => { prodByPart[p.part] = p; });

    const mfBuckets: Record<string, any> = {};
    ["MF1", "MF2", "MF3", "Machining"].forEach((m) => {
      if (STATE.mf !== "ALL" && drNormMFName(STATE.mf) !== m) return;
      mfBuckets[m] = { key: `TP::${planDate}::${m}`, mf: m, is_mach: m === "Machining", dmy, plan_q: 0, plan_v: 0, sa: 0, sb: 0, sc: 0, items: [] as any[], esc_count: 0 };
    });

    (DATA?.planner_rows || []).forEach((pr: any) => {
      if (String(pr.date || "").slice(0, 10) !== planDate) return;
      const mf = drNormMFName(pr.mf);
      if (STATE.mf !== "ALL" && drNormMFName(STATE.mf) !== mf) return;
      if (STATE.line !== "ALL" && pr.line && pr.line !== STATE.line) return;
      if (!mfBuckets[mf]) {
        mfBuckets[mf] = { key: `TP::${planDate}::${mf}`, mf, is_mach: isMachiningMF(mf), dmy, plan_q: 0, plan_v: 0, sa: 0, sb: 0, sc: 0, items: [] as any[], esc_count: 0 };
      }
      const pMeta = prodByPart[pr.part] || {};
      const pname = pr.name || pMeta.name || "";
      if (q && !`${mf} ${pr.part} ${pname} ${pr.line || ""}`.toLowerCase().includes(q)) return;
      const b = mfBuckets[mf];
      const pq = Number(pr.plan_qty || (Number(pr.shift_a || 0) + Number(pr.shift_b || 0) + Number(pr.shift_c || 0)));
      const price = b.is_mach ? 0 : Number(pMeta.unit_price || 0);
      b.plan_q += pq;
      b.plan_v += pq * price;
      b.sa += Number(pr.shift_a || 0);
      b.sb += Number(pr.shift_b || 0);
      b.sc += Number(pr.shift_c || 0);
      b.items.push({ part: pr.part, name: pname, line: pr.line || pMeta.line || "", sa: Number(pr.shift_a || 0), sb: Number(pr.shift_b || 0), sc: Number(pr.shift_c || 0), qty: pq, val: pq * price });
    });

    const escFiltered = (TODAY_ESC_LIST || []).filter((e: any) => {
      if (planDate && String(e.Plan_Date || "").slice(0, 10) !== planDate) return false;
      const mf = drNormMFName(e["Mini Factory"]);
      if (STATE.mf !== "ALL" && drNormMFName(STATE.mf) !== mf) return false;
      const st = String(e.Status || "Escalated").toLowerCase();
      if (escStatus === "OPEN" && st === "closed") return false;
      if (escStatus === "CLOSED" && st !== "closed") return false;
      if (q) {
        const hay = `${mf} ${e["Product Number"] || ""} ${e["Product Name"] || ""} ${e["Issue / Bottleneck"] || ""} ${e["Risk Category"] || ""} ${e["Action Owner"] || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    escFiltered.forEach((e: any) => {
      const m = drNormMFName(e["Mini Factory"]);
      if (mfBuckets[m]) mfBuckets[m].esc_count++;
    });

    const blocks = Object.values(mfBuckets);
    const tot = { plan_q: 0, plan_v: 0, sa: 0, sb: 0, sc: 0, products: 0, escs: escFiltered.length };
    blocks.forEach((b: any) => {
      tot.plan_q += b.plan_q; tot.plan_v += b.plan_v;
      tot.sa += b.sa; tot.sb += b.sb; tot.sc += b.sc;
      tot.products += b.items.length;
    });
    return { planDate, dmy, blocks, tot, escFiltered };
  }

  function renderTodayPlanSection() {
    if (!DATA || getViewAccess(CURRENT_USER, "daily-report") === "N") return;
    const { planDate, dmy, blocks, tot, escFiltered } = buildTodayPlanData();
    const canWrite = canWriteDailyReport();

    const kpi = document.getElementById("tp-kpi-row");
    if (kpi) {
      kpi.innerHTML = `
        <div class="dr-kpi-card" style="border-left-color:#1d4ed8;">
          <div class="dr-kpi-lbl">Today Plan Value</div>
          <div class="dr-kpi-val">${fmtVal(tot.plan_v)}</div>
          <div class="dr-kpi-sub">${escHtml(dmy)} • ${scaleUnitLabel()}</div>
        </div>
        <div class="dr-kpi-card" style="border-left-color:#0f766e;">
          <div class="dr-kpi-lbl">Today Plan Qty</div>
          <div class="dr-kpi-val">${fmtQty(tot.plan_q)}</div>
          <div class="dr-kpi-sub">${tot.products} scheduled items</div>
        </div>
        <div class="dr-kpi-card" style="border-left-color:#2563eb;">
          <div class="dr-kpi-lbl">Shift Split (A / B / C)</div>
          <div class="dr-kpi-val" style="font-size:15px;">${fmtQty(tot.sa)} / ${fmtQty(tot.sb)} / ${fmtQty(tot.sc)}</div>
          <div class="dr-kpi-sub">Units across Shifts A, B, C</div>
        </div>
        <div class="dr-kpi-card" style="border-left-color:${tot.escs > 0 ? "#dc2626" : "#059669"};">
          <div class="dr-kpi-lbl">Morning Escalations</div>
          <div class="dr-kpi-val">${tot.escs}</div>
          <div class="dr-kpi-sub">Management intervention queue</div>
        </div>
      `;
    }

    const planCnt = document.getElementById("tp-plan-count-badge");
    if (planCnt) planCnt.textContent = `${blocks.length} MF • ${tot.products} Parts`;
    const escCnt = document.getElementById("tp-esc-count-badge");
    if (escCnt) escCnt.textContent = `${escFiltered.length} Escalation${escFiltered.length === 1 ? "" : "s"}`;

    const tb = document.getElementById("tb-today-plan");
    const tf = document.getElementById("tf-today-plan");
    if (tb && tf) {
      let html = "";
      blocks.forEach((b: any) => {
        const isOpen = STATE.tpExpanded.includes(b.key);
        const keyEsc = escHtml(b.key).replace(/'/g, "\\'");
        const mfEsc = escHtml(b.mf).replace(/'/g, "\\'");
        html += `
          <tr class="dr-mf-row ${isOpen ? "dr-expanded-row" : ""}" onclick="toggleTodayPlanMF('${keyEsc}')">
            <td style="font-weight:700;white-space:nowrap;">${escHtml(b.dmy)}</td>
            <td class="dr-mf-cell"><span class="dr-toggle-icon">${isOpen ? "▾" : "▸"}</span><span class="dr-mf-pill ${drMFPillClass(b.mf)}">${escHtml(b.mf)}</span></td>
            <td class="num" style="font-weight:800;">${b.is_mach ? "--" : fmtVal(b.plan_v)}</td>
            <td class="num" style="font-weight:800;">${fmtQty(b.plan_q)}</td>
            <td class="num">${fmtQty(b.sa)}</td>
            <td class="num">${fmtQty(b.sb)}</td>
            <td class="num">${fmtQty(b.sc)}</td>
            <td class="num">${b.items.length}</td>
            <td class="num"><span class="pill ${b.esc_count > 0 ? "red" : "green"}">${b.esc_count}</span></td>
            <td class="center">${canWrite ? `<button type="button" class="btn-log" onclick="event.stopPropagation();openNewTodayEscModal('MF','${mfEsc}','ALL','Mini Factory Summary')">+Esc</button>` : "--"}</td>
          </tr>
        `;
        if (isOpen) {
          const inner = b.items.length
            ? b.items.map((it: any) => {
                const pEsc = escHtml(it.part).replace(/'/g, "\\'");
                const nmEsc = escHtml(it.name).replace(/'/g, "\\'");
                return `
                  <tr>
                    <td style="font-weight:800;color:var(--blue);white-space:nowrap;">${escHtml(it.part)}</td>
                    <td>${escHtml(it.name)}</td>
                    <td>${escHtml(it.line || "--")}</td>
                    <td class="num">${b.is_mach ? "--" : fmtVal(it.val)}</td>
                    <td class="num" style="font-weight:800;">${fmtQty(it.qty)}</td>
                    <td class="num">${fmtQty(it.sa)}</td>
                    <td class="num">${fmtQty(it.sb)}</td>
                    <td class="num">${fmtQty(it.sc)}</td>
                    <td class="center">${canWrite ? `<button type="button" class="btn-log" onclick="event.stopPropagation();openNewTodayEscModal('PART','${mfEsc}','${pEsc}','${nmEsc}')">+Esc</button>` : "--"}</td>
                  </tr>
                `;
              }).join("")
            : `<tr><td colspan="9" class="center" style="padding:10px;color:var(--text-muted);">No production plan rows scheduled on ${escHtml(dmy)} for ${escHtml(b.mf)}.</td></tr>`;
          html += `
            <tr class="dr-drill-wrap">
              <td colspan="10">
                <div class="dr-drill-inner">
                  <div class="dr-drill-sec-hdr"><span>${escHtml(b.mf)} — Shift A/B/C Product Plan (${escHtml(dmy)})</span><span class="pill blue">${b.items.length} Products</span></div>
                  <div class="dr-tbl-wrap">
                    <table class="data-grid">
                      <thead><tr><th>Part #</th><th>Product Name</th><th>Line</th><th class="num">Plan Val</th><th class="num">Total Qty</th><th class="num">Shift A</th><th class="num">Shift B</th><th class="num">Shift C</th><th class="center">Action</th></tr></thead>
                      <tbody>${inner}</tbody>
                    </table>
                  </div>
                </div>
              </td>
            </tr>
          `;
        }
      });
      tb.innerHTML = html || `<tr><td colspan="10" class="center" style="padding:14px;color:var(--text-muted);">No plan scheduled for ${escHtml(planDate)}.</td></tr>`;
      tf.innerHTML = `
        <tr>
          <td>${escHtml(dmy)}</td><td>TOTAL</td>
          <td class="num">${fmtVal(tot.plan_v)}</td>
          <td class="num">${fmtQty(tot.plan_q)}</td>
          <td class="num">${fmtQty(tot.sa)}</td>
          <td class="num">${fmtQty(tot.sb)}</td>
          <td class="num">${fmtQty(tot.sc)}</td>
          <td class="num">${tot.products}</td>
          <td class="num">${tot.escs}</td>
          <td></td>
        </tr>
      `;
    }

    const tbEsc = document.getElementById("tb-today-esc");
    if (tbEsc) {
      if (!escFiltered.length) {
        tbEsc.innerHTML = `<tr><td colspan="12" class="center" style="padding:14px;color:var(--text-muted);">No morning meeting escalations logged for ${escHtml(dmy)}.</td></tr>`;
      } else {
        tbEsc.innerHTML = escFiltered.map((e: any) => {
          const prio = String(e.Priority || "High");
          const st = String(e.Status || "Escalated");
          const stCls = st.replace(/\s+/g, "");
          const idEsc = escHtml(e.Esc_ID).replace(/'/g, "\\'");
          return `
            <tr>
              <td style="white-space:nowrap;">${escHtml(fmtDRDateDMY(e.Plan_Date))}</td>
              <td><span class="dr-mf-pill ${drMFPillClass(e["Mini Factory"])}">${escHtml(e["Mini Factory"])}</span></td>
              <td style="white-space:nowrap;"><strong>${escHtml(e["Product Number"] || "ALL")}</strong><div style="font-size:10px;color:var(--text-muted);">${escHtml(e["Product Name"] || "")}</div></td>
              <td>${escHtml(e["Risk Category"] || "")}</td>
              <td><span class="tp-prio-badge tp-prio-${escHtml(prio)}">${escHtml(prio)}</span></td>
              <td class="wrap-cell" style="min-width:170px;">${escHtml(e["Issue / Bottleneck"] || "")}</td>
              <td class="wrap-cell" style="min-width:170px;">${escHtml(e["Management Intervention"] || "")}</td>
              <td>${escHtml(e["Escalated To"] || "")}</td>
              <td>${escHtml(e["Action Owner"] || "")}</td>
              <td style="white-space:nowrap;">${escHtml(e["Target Time"] || "")}</td>
              <td><span class="tp-status-badge tp-st-${escHtml(stCls)}">${escHtml(st)}</span></td>
              <td class="center">${canWrite ? `<button type="button" class="btn-xs" onclick="openEditTodayEscModal('${idEsc}')">Edit</button>` : "--"}</td>
            </tr>
          `;
        }).join("");
      }
    }
  }

  function openNewTodayEscModal(level: string, mf: string, part: string, name: string) {
    if (!canWriteDailyReport()) return;
    const errEl = document.getElementById("tp-esc-err");
    if (errEl) { errEl.className = "role-status-banner"; errEl.textContent = ""; }
    const titleEl = document.getElementById("modal-tp-esc-title");
    if (titleEl) titleEl.textContent = "Add Morning Meeting Escalation";
    (document.getElementById("tp-esc-id") as HTMLInputElement).value = "";
    (document.getElementById("tp-esc-level") as HTMLInputElement).value = level === "MF" ? "MF" : "PART";
    (document.getElementById("tp-esc-date") as HTMLInputElement).value = STATE.todayPlanDate || DATA?.meta?.default_today_date || STATE.selectedDate || "";
    const mfSel = document.getElementById("tp-esc-mf") as HTMLSelectElement;
    const userMf = ["PRODUCTION_COORDINATOR", "MF_MANAGER"].includes(CURRENT_USER?.role) ? CURRENT_USER.assigned_mf : "";
    mfSel.value = userMf || drNormMFName(mf || "MF1");
    mfSel.disabled = Boolean(userMf);
    (document.getElementById("tp-esc-part") as HTMLInputElement).value = part || "ALL";
    (document.getElementById("tp-esc-pname") as HTMLInputElement).value = name || "";
    (document.getElementById("tp-esc-risk") as HTMLSelectElement).value = "Material";
    (document.getElementById("tp-esc-priority") as HTMLSelectElement).value = "High";
    (document.getElementById("tp-esc-issue") as HTMLTextAreaElement).value = "";
    (document.getElementById("tp-esc-intervention") as HTMLTextAreaElement).value = "";
    (document.getElementById("tp-esc-to") as HTMLInputElement).value = "";
    (document.getElementById("tp-esc-owner") as HTMLInputElement).value = "";
    (document.getElementById("tp-esc-target") as HTMLInputElement).value = "";
    (document.getElementById("tp-esc-status") as HTMLSelectElement).value = "Escalated";
    const delBtn = document.getElementById("btn-del-tp-esc");
    if (delBtn) delBtn.style.display = "none";
    document.getElementById("modal-today-esc")?.classList.add("open");
  }

  function openEditTodayEscModal(escId: string) {
    if (!canWriteDailyReport()) return;
    const rec = (TODAY_ESC_LIST || []).find((e: any) => e.Esc_ID === escId);
    if (!rec) return;
    const errEl = document.getElementById("tp-esc-err");
    if (errEl) { errEl.className = "role-status-banner"; errEl.textContent = ""; }
    const titleEl = document.getElementById("modal-tp-esc-title");
    if (titleEl) titleEl.textContent = "Edit Morning Meeting Escalation";
    (document.getElementById("tp-esc-id") as HTMLInputElement).value = rec.Esc_ID;
    (document.getElementById("tp-esc-level") as HTMLInputElement).value = rec.Level || "PART";
    (document.getElementById("tp-esc-date") as HTMLInputElement).value = String(rec.Plan_Date || "").slice(0, 10);
    const mfSel = document.getElementById("tp-esc-mf") as HTMLSelectElement;
    const userMf = ["PRODUCTION_COORDINATOR", "MF_MANAGER"].includes(CURRENT_USER?.role) ? CURRENT_USER.assigned_mf : "";
    mfSel.value = drNormMFName(rec["Mini Factory"] || "MF1");
    mfSel.disabled = Boolean(userMf);
    (document.getElementById("tp-esc-part") as HTMLInputElement).value = rec["Product Number"] || "ALL";
    (document.getElementById("tp-esc-pname") as HTMLInputElement).value = rec["Product Name"] || "";
    (document.getElementById("tp-esc-risk") as HTMLSelectElement).value = rec["Risk Category"] || "Material";
    (document.getElementById("tp-esc-priority") as HTMLSelectElement).value = rec.Priority || "High";
    (document.getElementById("tp-esc-issue") as HTMLTextAreaElement).value = rec["Issue / Bottleneck"] || "";
    (document.getElementById("tp-esc-intervention") as HTMLTextAreaElement).value = rec["Management Intervention"] || "";
    (document.getElementById("tp-esc-to") as HTMLInputElement).value = rec["Escalated To"] || "";
    (document.getElementById("tp-esc-owner") as HTMLInputElement).value = rec["Action Owner"] || "";
    (document.getElementById("tp-esc-target") as HTMLInputElement).value = rec["Target Time"] || "";
    (document.getElementById("tp-esc-status") as HTMLSelectElement).value = rec.Status || "Escalated";
    const delBtn = document.getElementById("btn-del-tp-esc");
    const canDel = ["DATA_ADMIN", "PLANT_HEAD", "PRODUCTION_COORDINATOR", "MF_MANAGER"].includes(CURRENT_USER?.role || "");
    if (delBtn) delBtn.style.display = canDel ? "" : "none";
    document.getElementById("modal-today-esc")?.classList.add("open");
  }

  function closeTodayEscModal() {
    document.getElementById("modal-today-esc")?.classList.remove("open");
  }

  async function saveTodayEscModal() {
    if (!canWriteDailyReport()) return;
    const errEl = document.getElementById("tp-esc-err");
    const payload = {
      period: STATE.periodYm,
      Esc_ID: (document.getElementById("tp-esc-id") as HTMLInputElement).value.trim(),
      Plan_Date: (document.getElementById("tp-esc-date") as HTMLInputElement).value.trim(),
      Level: (document.getElementById("tp-esc-level") as HTMLInputElement).value.trim() || "PART",
      "Mini Factory": (document.getElementById("tp-esc-mf") as HTMLSelectElement).value,
      "Product Number": (document.getElementById("tp-esc-part") as HTMLInputElement).value.trim() || "ALL",
      "Product Name": (document.getElementById("tp-esc-pname") as HTMLInputElement).value.trim(),
      "Risk Category": (document.getElementById("tp-esc-risk") as HTMLSelectElement).value,
      Priority: (document.getElementById("tp-esc-priority") as HTMLSelectElement).value,
      "Issue / Bottleneck": (document.getElementById("tp-esc-issue") as HTMLTextAreaElement).value.trim(),
      "Management Intervention": (document.getElementById("tp-esc-intervention") as HTMLTextAreaElement).value.trim(),
      "Escalated To": (document.getElementById("tp-esc-to") as HTMLInputElement).value.trim(),
      "Action Owner": (document.getElementById("tp-esc-owner") as HTMLInputElement).value.trim(),
      "Target Time": (document.getElementById("tp-esc-target") as HTMLInputElement).value.trim(),
      Status: (document.getElementById("tp-esc-status") as HTMLSelectElement).value,
    };
    if (!payload.Plan_Date || !payload["Issue / Bottleneck"]) {
      if (errEl) { errEl.className = "role-status-banner err"; errEl.textContent = "Plan Date and Issue / Bottleneck are required."; }
      return;
    }
    try {
      const res = await apiFetch("/api/save_today_esc", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const j = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
      if (!res.ok || !j.ok) {
        if (errEl) { errEl.className = "role-status-banner err"; errEl.textContent = j.error || "Could not save escalation."; }
        return;
      }
      if (j.payload) applyFreshPayload(j.payload);
      else if (Array.isArray(j.today_escalations)) { TODAY_ESC_LIST = j.today_escalations; renderTodayPlanSection(); }
      closeTodayEscModal();
    } catch (e: any) {
      if (errEl) { errEl.className = "role-status-banner err"; errEl.textContent = e?.message || "Connection error."; }
    }
  }

  async function deleteTodayEscModal() {
    const escId = (document.getElementById("tp-esc-id") as HTMLInputElement).value.trim();
    if (!escId) return;
    const errEl = document.getElementById("tp-esc-err");
    try {
      const res = await apiFetch("/api/delete_today_esc", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ period: STATE.periodYm, Esc_ID: escId }),
      });
      const j = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
      if (!res.ok || !j.ok) {
        if (errEl) { errEl.className = "role-status-banner err"; errEl.textContent = j.error || "Could not delete escalation."; }
        return;
      }
      if (j.payload) applyFreshPayload(j.payload);
      else if (Array.isArray(j.today_escalations)) { TODAY_ESC_LIST = j.today_escalations; renderTodayPlanSection(); }
      closeTodayEscModal();
    } catch (e: any) {
      if (errEl) { errEl.className = "role-status-banner err"; errEl.textContent = e?.message || "Connection error."; }
    }
  }

  function exportTodayPlanCSV() {
    const { dmy, blocks } = buildTodayPlanData();
    const rows = [["Plan Date", "MiniFactory", "Product No.", "Product Name", "Line", "Shift A", "Shift B", "Shift C", "Total Qty", "Plan Value"]];
    blocks.forEach((b: any) => {
      b.items.forEach((it: any) => {
        rows.push([dmy, b.mf, it.part, it.name, it.line, it.sa.toFixed(0), it.sb.toFixed(0), it.sc.toFixed(0), it.qty.toFixed(0), b.is_mach ? "" : it.val.toFixed(2)]);
      });
    });
    const csv = rows.map(r => r.map(x => `"${String(x ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
    a.download = `Today_Production_Plan_${dmy}.csv`;
    a.click();
  }

  function exportTodayEscCSV() {
    const { dmy, escFiltered } = buildTodayPlanData();
    const rows = [["Plan Date", "MiniFactory", "Part #", "Product Name", "Risk", "Priority", "Issue / Bottleneck", "Management Intervention", "Escalated To", "Owner", "Target Time", "Status"]];
    escFiltered.forEach((e: any) => {
      rows.push([fmtDRDateDMY(e.Plan_Date), e["Mini Factory"], e["Product Number"], e["Product Name"], e["Risk Category"], e.Priority, e["Issue / Bottleneck"], e["Management Intervention"], e["Escalated To"], e["Action Owner"], e["Target Time"], e.Status]);
    });
    const csv = rows.map(r => r.map(x => `"${String(x ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
    a.download = `Morning_Escalations_${dmy}.csv`;
    a.click();
  }

  // ---- TAB 10: SHIFT-LEVEL PLAN VS ACTUAL (A / B / C) ----
  function setShiftReportMode(mode: string) {
    STATE.shMode = mode === "MTD" ? "MTD" : "DAY";
    document.getElementById("btn-sh-day")?.classList.toggle("active", STATE.shMode === "DAY");
    document.getElementById("btn-sh-mtd")?.classList.toggle("active", STATE.shMode === "MTD");
    renderShiftReportTab();
  }

  function setShiftReportUnit(unit: string) {
    STATE.shUnit = unit === "VAL" ? "VAL" : "QTY";
    document.getElementById("btn-sh-qty")?.classList.toggle("active", STATE.shUnit === "QTY");
    document.getElementById("btn-sh-val")?.classList.toggle("active", STATE.shUnit === "VAL");
    renderShiftReportTab();
  }

  function setShiftFilter(sh: string) {
    STATE.shFilter = sh || "ALL";
    ["ALL", "A", "B", "C"].forEach((k) => {
      const b = document.getElementById("btn-sh-flt-" + k);
      if (!b) return;
      b.className = "sh-pill-btn";
      if (STATE.shFilter === k) b.classList.add(k === "ALL" ? "active" : "active-" + k);
    });
    renderShiftReportTab();
  }

  function toggleShiftReportActiveOnly(checked: boolean) {
    STATE.shActiveOnly = Boolean(checked);
    renderShiftReportTab();
  }

  function toggleShiftReportNegOnly(checked: boolean) {
    STATE.shNegOnly = Boolean(checked);
    const chk = document.getElementById("chk-sh-neg") as HTMLInputElement | null;
    if (chk) chk.checked = STATE.shNegOnly;
    renderShiftReportTab();
  }

  function toggleShiftReportMF(key: string) {
    const idx = STATE.shExpanded.indexOf(key);
    if (idx >= 0) STATE.shExpanded.splice(idx, 1);
    else STATE.shExpanded.push(key);
    renderShiftReportTab();
  }

  function expandCollapseShiftReport(open: boolean) {
    if (!open) {
      STATE.shExpanded = [];
      renderShiftReportTab();
      return;
    }
    const res = buildShiftReportData();
    STATE.shExpanded = res.blocks.map((b: any) => b.key);
    renderShiftReportTab();
  }

  function toggleShiftReportPresentMode() {
    const pnl = document.getElementById("pnl-shift-report");
    const btn = document.getElementById("btn-sh-present");
    if (!pnl) return;
    const isNow = !pnl.classList.contains("dr-present-mode");
    pnl.classList.toggle("dr-present-mode", isNow);
    if (btn) {
      btn.textContent = isNow ? "✕ Exit Present" : "🖥️ Present View";
      btn.classList.toggle("btn-present-active", isNow);
    }
    setTimeout(() => renderShiftReportTab(), 30);
  }

  function exitShiftReportPresentMode() {
    const pnl = document.getElementById("pnl-shift-report");
    const btn = document.getElementById("btn-sh-present");
    if (pnl && pnl.classList.contains("dr-present-mode")) {
      pnl.classList.remove("dr-present-mode");
      if (btn) {
        btn.textContent = "🖥️ Present View";
        btn.classList.remove("btn-present-active");
      }
    }
  }

  function buildShiftReportData() {
    const selDate = STATE.selectedDate || DATA?.meta?.default_ref_date || "";
    const calDates = (DATA?.meta?.calendar || []).map((c: any) => c.date).filter((d: string) => !selDate || d <= selDate);
    const datesToUse = STATE.shMode === "MTD"
      ? (calDates.length ? calDates : (selDate ? [selDate] : []))
      : (selDate ? [selDate] : (calDates.length ? [calDates[calDates.length - 1]] : []));
    const dateSet = new Set(datesToUse);
    const scopeLabel = STATE.shMode === "MTD" ? `MTD (${fmtDRDateDMY(selDate)})` : fmtDRDateDMY(selDate);

    const evAgg: Record<string, any> = {};
    (DATA?.daily_events || []).forEach((ev: any) => {
      if (!dateSet.has(ev.date)) return;
      if (!evAgg[ev.part]) evAgg[ev.part] = { pa: 0, pb: 0, pc: 0, pt: 0, aa: 0, ab: 0, ac: 0, at: 0 };
      const g = evAgg[ev.part];
      const sa = Number(ev.shift_a || 0);
      const sb = Number(ev.shift_b || 0);
      const sc = Number(ev.shift_c || 0);
      const pTot = Number(ev.sheet_plan_q ?? ev.plan_q ?? 0);
      g.pa += sa; g.pb += sb; g.pc += sc; g.pt += (pTot > 0 ? pTot : (sa + sb + sc));
      g.aa += Number(ev.act_shift_a || 0);
      g.ab += Number(ev.act_shift_b || 0);
      g.ac += Number(ev.act_shift_c || 0);
      g.at += Number(ev.act_q || 0);
    });

    const q = ((document.getElementById("inp-sh-search") as HTMLInputElement | null)?.value || "").trim().toLowerCase();
    const emptyT = () => ({
      pa_q: 0, pb_q: 0, pc_q: 0, pt_q: 0, aa_q: 0, ab_q: 0, ac_q: 0, at_q: 0,
      pa_v: 0, pb_v: 0, pc_v: 0, pt_v: 0, aa_v: 0, ab_v: 0, ac_v: 0, at_v: 0,
    });

    const mfBuckets: Record<string, any> = {};
    ["MF1", "MF2", "MF3", "Machining"].forEach((m) => {
      if (STATE.mf !== "ALL" && drNormMFName(STATE.mf) !== m) return;
      mfBuckets[m] = { key: `SH::${STATE.shMode}::${selDate}::${m}`, mf: m, raw_mf: m, is_mach: m === "Machining", dmy: scopeLabel, ...emptyT(), items: [] as any[], total_active_count: 0 };
    });

    (DATA?.products || []).filter((p: any) => matchesMFAndLine(p.mf, p.line)).forEach((p: any) => {
      const m = drNormMFName(p.mf);
      if (!mfBuckets[m]) {
        if (STATE.mf !== "ALL" && drNormMFName(STATE.mf) !== m) return;
        mfBuckets[m] = { key: `SH::${STATE.shMode}::${selDate}::${m}`, mf: m, raw_mf: p.mf || m, is_mach: isMachiningMF(m), dmy: scopeLabel, ...emptyT(), items: [] as any[], total_active_count: 0 };
      }
      const b = mfBuckets[m];
      if (q && !`${m} ${p.part} ${p.name} ${p.line || ""}`.toLowerCase().includes(q)) return;

      const ev = evAgg[p.part] || { pa: 0, pb: 0, pc: 0, pt: 0, aa: 0, ab: 0, ac: 0, at: 0 };
      const pr = b.is_mach ? 0 : Number(p.unit_price || 0);
      b.pa_q += ev.pa; b.pb_q += ev.pb; b.pc_q += ev.pc; b.pt_q += ev.pt;
      b.aa_q += ev.aa; b.ab_q += ev.ab; b.ac_q += ev.ac; b.at_q += ev.at;
      b.pa_v += ev.pa * pr; b.pb_v += ev.pb * pr; b.pc_v += ev.pc * pr; b.pt_v += ev.pt * pr;
      b.aa_v += ev.aa * pr; b.ab_v += ev.ab * pr; b.ac_v += ev.ac * pr; b.at_v += ev.at * pr;

      const hasAct = ev.pa > 0 || ev.pb > 0 || ev.pc > 0 || ev.pt > 0 || ev.aa !== 0 || ev.ab !== 0 || ev.ac !== 0 || ev.at !== 0;
      if (!STATE.shActiveOnly || hasAct) {
        b.total_active_count++;
        const shF = STATE.shFilter || "ALL";
        const isNeg = shF === "A" ? (ev.aa - ev.pa < -0.001)
          : (shF === "B" ? (ev.ab - ev.pb < -0.001)
          : (shF === "C" ? (ev.ac - ev.pc < -0.001)
          : (ev.at - ev.pt < -0.001 || ev.aa - ev.pa < -0.001 || ev.ab - ev.pb < -0.001 || ev.ac - ev.pc < -0.001)));
        if (!STATE.shNegOnly || isNeg) {
          b.items.push({
            key: p.key, part: p.part, name: p.name, line: p.line || "", price: pr,
            pa_q: ev.pa, pb_q: ev.pb, pc_q: ev.pc, pt_q: ev.pt,
            aa_q: ev.aa, ab_q: ev.ab, ac_q: ev.ac, at_q: ev.at,
            pa_v: ev.pa * pr, pb_v: ev.pb * pr, pc_v: ev.pc * pr, pt_v: ev.pt * pr,
            aa_v: ev.aa * pr, ab_v: ev.ab * pr, ac_v: ev.ac * pr, at_v: ev.at * pr,
            devs: getV40Product4MDevs(m, p.part, p.key, STATE.shMode === "DAY" ? selDate : "", "OPEN", STATE.shMode === "DAY"),
          });
        }
      }
    });

    const blocks = Object.values(mfBuckets);
    const plant = emptyT();
    blocks.forEach((b: any) => {
      (Object.keys(plant) as Array<keyof typeof plant>).forEach((k) => {
        plant[k] += b[k];
      });
    });
    return { scopeLabel, blocks, plant };
  }

  function drawShiftCompareSVG(containerId: string, plant: any, isVal: boolean) {
    const el = document.getElementById(containerId);
    if (!el) return;
    const width = Math.max(360, el.clientWidth || 540);
    const height = 228;
    const padL = 56, padR = 20, padT = 26, padB = 38;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;

    const groups = [
      { label: "Shift A", p: isVal ? plant.pa_v : plant.pa_q, a: isVal ? plant.aa_v : plant.aa_q, col: "#1d4ed8" },
      { label: "Shift B", p: isVal ? plant.pb_v : plant.pb_q, a: isVal ? plant.ab_v : plant.ab_q, col: "#0f766e" },
      { label: "Shift C", p: isVal ? plant.pc_v : plant.pc_q, a: isVal ? plant.ac_v : plant.ac_q, col: "#7c3aed" },
      { label: "24-Hr Total", p: isVal ? plant.pt_v : plant.pt_q, a: isVal ? plant.at_v : plant.at_q, col: "#17365d" },
    ];
    const rawMax = Math.max(0.01, ...groups.flatMap((g) => [g.p, g.a]));
    const axis = computeNiceAxis(rawMax, 4, true);
    const yMax = axis.axisMax > 0 ? axis.axisMax : 1;
    const yOf = (v: number) => padT + plotH - (Math.max(0, v) / yMax) * plotH;
    const fmtShort = (v: number) => (isVal ? fmtVal(v) : fmtQty(v));

    let grid = "";
    for (let i = 0; i <= axis.intervals; i++) {
      const tickVal = axis.step * i;
      const y = yOf(tickVal);
      grid += `<line x1="${padL}" y1="${y}" x2="${width - padR}" y2="${y}" stroke="var(--border)" stroke-dasharray="3,3" stroke-width="1"/>`;
      grid += `<text x="${padL - 7}" y="${y + 4}" text-anchor="end" font-size="10" fill="var(--text-muted)" font-weight="700">${escHtml(fmtAxisTick(tickVal, axis.step))}</text>`;
    }

    const grpW = plotW / groups.length;
    const barW = Math.min(34, grpW * 0.28);
    let bars = "";
    groups.forEach((g, idx) => {
      const cx = padL + grpW * idx + grpW / 2;
      const px = cx - barW - 3;
      const ax = cx + 3;
      const py = yOf(g.p);
      const ay = yOf(g.a);
      bars += `<rect x="${px}" y="${py}" width="${barW}" height="${Math.max(0, padT + plotH - py)}" rx="3" fill="#94a3b8"/>`;
      bars += `<text x="${px + barW / 2}" y="${Math.max(padT + 9, py - 4)}" text-anchor="middle" font-size="9.5" font-weight="700" fill="var(--text-muted)">${escHtml(fmtShort(g.p))}</text>`;
      bars += `<rect x="${ax}" y="${ay}" width="${barW}" height="${Math.max(0, padT + plotH - ay)}" rx="3" fill="${g.col}"/>`;
      bars += `<text x="${ax + barW / 2}" y="${Math.max(padT + 9, ay - 4)}" text-anchor="middle" font-size="9.5" font-weight="800" fill="${g.col}">${escHtml(fmtShort(g.a))}</text>`;
      bars += `<text x="${cx}" y="${height - 14}" text-anchor="middle" font-size="10.5" font-weight="800" fill="var(--text-main)">${escHtml(g.label)}</text>`;
    });

    el.innerHTML = `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" xmlns="http://www.w3.org/2000/svg">
      <rect x="${padL}" y="5" width="10" height="10" rx="2" fill="#94a3b8"/><text x="${padL + 14}" y="14" font-size="10" font-weight="700" fill="var(--text-muted)">Plan</text>
      <rect x="${padL + 56}" y="5" width="10" height="10" rx="2" fill="#1d4ed8"/><text x="${padL + 70}" y="14" font-size="10" font-weight="700" fill="var(--text-main)">Actual (${isVal ? escHtml(scaleUnitLabel()) : "Qty"})</text>
      ${grid}
      ${bars}
    </svg>`;
  }

  function renderShiftReportTab() {
    if (!DATA || getViewAccess(CURRENT_USER, "shift-report") === "N") return;
    const { scopeLabel, blocks, plant } = buildShiftReportData();
    const isVal = STATE.shUnit === "VAL";
    const fmtM = (v: number) => (isVal ? fmtVal(v) : fmtQty(v));
    const shF = STATE.shFilter || "ALL";

    const badge = document.getElementById("sh-scope-badge");
    if (badge) badge.textContent = scopeLabel;
    const tzBadge = document.getElementById("sh-tz-meta");
    if (tzBadge) {
      const tz = DATA?.meta?.tz_info;
      tzBadge.textContent = tz?.used_time_shift
        ? `${tz.tz_source} • Shift Day ${tz.shift_day_start} IST • ${tz.shifted_rows}/${tz.total_rows} shifted`
        : "Auto Germany CET/CEST → IST • Shift Day 07:30 IST (No Entered at time column in MB51)";
    }

    const kpi = document.getElementById("sh-kpi-row");
    if (kpi) {
      const cards = [
        { lbl: "Shift A (07:30–16:00)", p: isVal ? plant.pa_v : plant.pa_q, a: isVal ? plant.aa_v : plant.aa_q, col: "#1d4ed8" },
        { lbl: "Shift B (16:00–00:30)", p: isVal ? plant.pb_v : plant.pb_q, a: isVal ? plant.ab_v : plant.ab_q, col: "#0f766e" },
        { lbl: "Shift C (00:30–07:30)", p: isVal ? plant.pc_v : plant.pc_q, a: isVal ? plant.ac_v : plant.ac_q, col: "#7c3aed" },
        { lbl: "24-Hr Day Total", p: isVal ? plant.pt_v : plant.pt_q, a: isVal ? plant.at_v : plant.at_q, col: "#17365d" },
      ];
      kpi.innerHTML = cards.map((c) => {
        const d = c.a - c.p;
        const ach = c.p > 0 ? (c.a / c.p) * 100 : (c.a > 0 ? 100 : 0);
        return `
          <div class="dr-kpi-card" style="border-left-color:${c.col};">
            <div class="dr-kpi-lbl">${escHtml(c.lbl)}</div>
            <div class="dr-kpi-val">${fmtM(c.a)}</div>
            <div class="dr-kpi-sub" style="color:${d < 0 ? "var(--red)" : "var(--green)"};">Plan ${fmtM(c.p)} • Δ ${d >= 0 ? "+" : ""}${fmtM(d)} (${ach.toFixed(1)}%)</div>
          </div>
        `;
      }).join("");
    }

    const tbSum = document.getElementById("tb-sh-summary");
    const tfSum = document.getElementById("tf-sh-summary");
    if (tbSum && tfSum) {
      const sRows = [
        { k: "A", lbl: "Shift A (07:30–16:00)", pv: plant.pa_v, av: plant.aa_v, pq: plant.pa_q, aq: plant.aa_q },
        { k: "B", lbl: "Shift B (16:00–00:30)", pv: plant.pb_v, av: plant.ab_v, pq: plant.pb_q, aq: plant.ab_q },
        { k: "C", lbl: "Shift C (00:30–07:30)", pv: plant.pc_v, av: plant.ac_v, pq: plant.pc_q, aq: plant.ac_q },
      ];
      tbSum.innerHTML = sRows.map((sr) => {
        const dq = sr.aq - sr.pq;
        const ach = sr.pq > 0 ? (sr.aq / sr.pq) * 100 : (sr.aq > 0 ? 100 : 0);
        const share = plant.at_q > 0 ? (sr.aq / plant.at_q) * 100 : 0;
        return `
          <tr>
            <td><span class="sh-badge sh-${sr.k}">${escHtml(sr.lbl)}</span></td>
            <td class="num">${fmtVal(sr.pv)}</td><td class="num" style="font-weight:700;">${fmtVal(sr.av)}</td>
            <td class="num">${fmtQty(sr.pq)}</td><td class="num" style="font-weight:700;">${fmtQty(sr.aq)}</td>
            <td class="num" style="color:${dq < 0 ? "var(--red)" : "var(--green)"};font-weight:800;">${dq >= 0 ? "+" : ""}${fmtQty(dq)}</td>
            <td class="num"><span class="pill ${ach >= 95 ? "green" : (ach >= 80 ? "amber" : "red")}">${ach.toFixed(1)}%</span></td>
            <td class="num" style="font-weight:700;">${share.toFixed(1)}%</td>
          </tr>
        `;
      }).join("");
      const totDQ = plant.at_q - plant.pt_q;
      const totAch = plant.pt_q > 0 ? (plant.at_q / plant.pt_q) * 100 : (plant.at_q > 0 ? 100 : 0);
      tfSum.innerHTML = `
        <tr>
          <td><span class="sh-badge sh-TOT">24-HR TOTAL</span></td>
          <td class="num">${fmtVal(plant.pt_v)}</td><td class="num">${fmtVal(plant.at_v)}</td>
          <td class="num">${fmtQty(plant.pt_q)}</td><td class="num">${fmtQty(plant.at_q)}</td>
          <td class="num" style="color:${totDQ < 0 ? "var(--red)" : "var(--green)"};">${totDQ >= 0 ? "+" : ""}${fmtQty(totDQ)}</td>
          <td class="num">${totAch.toFixed(1)}%</td><td class="num">100%</td>
        </tr>
      `;
    }

    drawShiftCompareSVG("chart-shift-compare", plant, isVal);

    const th = document.getElementById("th-shift-matrix");
    const tb = document.getElementById("tb-shift-matrix");
    const tf = document.getElementById("tf-shift-matrix");
    if (!th || !tb || !tf) return;
    const canAdd4M = canDoAction("A5");

    if (shF === "ALL") {
      th.innerHTML = `
        <tr class="sh-grp-hdr">
          <th rowspan="2" style="background:#17365d;vertical-align:middle;">Date</th>
          <th rowspan="2" style="background:#17365d;vertical-align:middle;">MiniFactory</th>
          <th colspan="4" style="background:#1d4ed8;">Shift A (07:30–16:00)</th>
          <th colspan="4" style="background:#0f766e;">Shift B (16:00–00:30)</th>
          <th colspan="4" style="background:#7c3aed;">Shift C (00:30–07:30)</th>
          <th colspan="4" style="background:#17365d;">24-Hr Day Total</th>
        </tr>
        <tr class="sh-sub-hdr">
          <th class="num sh-sep-l">Plan</th><th class="num">Act</th><th class="num">Δ</th><th class="num">Ach%</th>
          <th class="num sh-sep-l">Plan</th><th class="num">Act</th><th class="num">Δ</th><th class="num">Ach%</th>
          <th class="num sh-sep-l">Plan</th><th class="num">Act</th><th class="num">Δ</th><th class="num">Ach%</th>
          <th class="num sh-sep-l">Plan</th><th class="num">Act</th><th class="num">Δ</th><th class="num">Ach%</th>
        </tr>
      `;
      const quad = (pv: number, av: number, hide: boolean) => {
        if (hide) return `<td class="num sh-sep-l">--</td><td class="num">--</td><td class="num">--</td><td class="num">--</td>`;
        const d = av - pv;
        const ach = pv > 0 ? (av / pv) * 100 : (av > 0 ? 100 : 0);
        return `
          <td class="num sh-sep-l" style="color:var(--blue);font-weight:700;">${fmtM(pv)}</td>
          <td class="num" style="font-weight:800;">${fmtM(av)}</td>
          <td class="num" style="color:${d < 0 ? "var(--red)" : "var(--green)"};font-weight:800;">${d >= 0 ? "+" : ""}${fmtM(d)}</td>
          <td class="num"><span class="pill ${ach >= 95 ? "green" : (ach >= 80 ? "amber" : "red")}">${ach.toFixed(0)}%</span></td>
        `;
      };
      let html = "";
      blocks.forEach((b: any) => {
        const hideV = isVal && b.is_mach;
        const isOpen = STATE.shExpanded.includes(b.key);
        const keyEsc = escHtml(b.key).replace(/'/g, "\\'");
        const mfEsc = escHtml(b.raw_mf || b.mf).replace(/'/g, "\\'");
        html += `
          <tr class="dr-mf-row ${isOpen ? "dr-expanded-row" : ""}" onclick="toggleShiftReportMF('${keyEsc}')">
            <td style="font-weight:700;white-space:nowrap;">${escHtml(b.dmy)}</td>
            <td class="dr-mf-cell"><span class="dr-toggle-icon">${isOpen ? "▾" : "▸"}</span><span class="dr-mf-pill ${drMFPillClass(b.mf)}">${escHtml(b.mf)}</span> <span style="font-size:9.5px;color:var(--text-muted);">(${b.items.length})</span></td>
            ${quad(isVal ? b.pa_v : b.pa_q, isVal ? b.aa_v : b.aa_q, hideV)}
            ${quad(isVal ? b.pb_v : b.pb_q, isVal ? b.ab_v : b.ab_q, hideV)}
            ${quad(isVal ? b.pc_v : b.pc_q, isVal ? b.ac_v : b.ac_q, hideV)}
            ${quad(isVal ? b.pt_v : b.pt_q, isVal ? b.at_v : b.at_q, hideV)}
          </tr>
        `;
        if (isOpen) {
          const trip = (pv: number, av: number) => {
            if (hideV) return `<td class="num sh-sep-l">--</td><td class="num">--</td><td class="num">--</td>`;
            const dl = av - pv;
            return `<td class="num sh-sep-l">${fmtM(pv)}</td><td class="num" style="font-weight:700;">${fmtM(av)}</td><td class="num" style="color:${dl < 0 ? "var(--red)" : "var(--green)"};font-weight:800;">${dl >= 0 ? "+" : ""}${fmtM(dl)}</td>`;
          };
          const inner = b.items.length
            ? b.items.map((it: any) => {
                const tp = isVal ? it.pt_v : it.pt_q, ta = isVal ? it.at_v : it.at_q;
                const tach = tp > 0 ? (ta / tp) * 100 : (ta > 0 ? 100 : 0);
                const d0 = it.devs?.[0];
                const dHtml = d0 ? `<span class="m4-badge m4-${escHtml(d0["4M Category"] || "Machine")}">${escHtml(d0["4M Category"] || "")}</span> ${escHtml(String(d0["Issues"] || "").slice(0, 48))}` : `<span style="color:var(--text-muted);">--</span>`;
                const pkEsc = escHtml(it.key || `PART::${b.raw_mf}::${it.part}`).replace(/'/g, "\\'");
                const pNoEsc = escHtml(it.part).replace(/'/g, "\\'");
                const pNmEsc = escHtml(it.name).replace(/'/g, "\\'");
                return `
                  <tr>
                    <td style="font-weight:800;color:var(--blue);white-space:nowrap;">${escHtml(it.part)}</td>
                    <td style="min-width:130px;">${escHtml(it.name)}</td>
                    ${trip(isVal ? it.pa_v : it.pa_q, isVal ? it.aa_v : it.aa_q)}
                    ${trip(isVal ? it.pb_v : it.pb_q, isVal ? it.ab_v : it.ab_q)}
                    ${trip(isVal ? it.pc_v : it.pc_q, isVal ? it.ac_v : it.ac_q)}
                    ${trip(tp, ta)}
                    <td class="num"><span class="pill ${tach >= 95 ? "green" : (tach >= 80 ? "amber" : "red")}">${tach.toFixed(0)}%</span></td>
                    <td class="wrap-cell" style="min-width:130px;">${dHtml}</td>
                    <td class="center">${canAdd4M ? `<button type="button" class="btn-log" onclick="event.stopPropagation();openNew4MModal('${pkEsc}','PART','${mfEsc}','${pNoEsc}','${pNmEsc}')">+4M</button>` : "--"}</td>
                  </tr>
                `;
              }).join("")
            : `<tr><td colspan="17" class="center" style="padding:10px;color:var(--text-muted);">No matching shift products for ${escHtml(b.mf)}.</td></tr>`;
          html += `
            <tr class="dr-drill-wrap">
              <td colspan="18">
                <div class="dr-drill-inner">
                  <div class="dr-drill-sec-hdr">
                    <span>${escHtml(b.mf)} — Product Shift Plan vs Actual (${escHtml(b.dmy)})</span>
                    <span class="pill blue">${b.items.length} Products</span>
                  </div>
                  <div class="dr-tbl-wrap">
                    <table class="data-grid">
                      <thead>
                        <tr>
                          <th rowspan="2">Part #</th><th rowspan="2">Product Name</th>
                          <th colspan="3" class="center sh-sep-l" style="background:#1d4ed8;color:#fff;">Shift A</th>
                          <th colspan="3" class="center sh-sep-l" style="background:#0f766e;color:#fff;">Shift B</th>
                          <th colspan="3" class="center sh-sep-l" style="background:#7c3aed;color:#fff;">Shift C</th>
                          <th colspan="4" class="center sh-sep-l" style="background:#17365d;color:#fff;">24-Hr Total</th>
                          <th rowspan="2">4M Issue</th><th rowspan="2" class="center">+4M</th>
                        </tr>
                        <tr>
                          <th class="num sh-sep-l">Plan</th><th class="num">Act</th><th class="num">Δ</th>
                          <th class="num sh-sep-l">Plan</th><th class="num">Act</th><th class="num">Δ</th>
                          <th class="num sh-sep-l">Plan</th><th class="num">Act</th><th class="num">Δ</th>
                          <th class="num sh-sep-l">Plan</th><th class="num">Act</th><th class="num">Δ</th><th class="num">Ach%</th>
                        </tr>
                      </thead>
                      <tbody>${inner}</tbody>
                    </table>
                  </div>
                </div>
              </td>
            </tr>
          `;
        }
      });
      tb.innerHTML = html;
      tf.innerHTML = `
        <tr>
          <td>${escHtml(scopeLabel)}</td><td>TOTAL</td>
          ${quad(isVal ? plant.pa_v : plant.pa_q, isVal ? plant.aa_v : plant.aa_q, false)}
          ${quad(isVal ? plant.pb_v : plant.pb_q, isVal ? plant.ab_v : plant.ab_q, false)}
          ${quad(isVal ? plant.pc_v : plant.pc_q, isVal ? plant.ac_v : plant.ac_q, false)}
          ${quad(isVal ? plant.pt_v : plant.pt_q, isVal ? plant.at_v : plant.at_q, false)}
        </tr>
      `;
    } else {
      const lk = shF.toLowerCase();
      const shTitle = shF === "A" ? "Shift A (07:30–16:00)" : (shF === "B" ? "Shift B (16:00–00:30)" : "Shift C (00:30–07:30)");
      const shBg = shF === "A" ? "#1d4ed8" : (shF === "B" ? "#0f766e" : "#7c3aed");
      th.innerHTML = `
        <tr>
          <th style="background:${shBg};color:#fff;">Date</th>
          <th style="background:${shBg};color:#fff;">MiniFactory</th>
          <th style="background:${shBg};color:#fff;">Shift</th>
          <th class="num" style="background:${shBg};color:#fff;">Plan (Val)</th>
          <th class="num" style="background:${shBg};color:#fff;">Actual (Val)</th>
          <th class="num" style="background:${shBg};color:#fff;">Delta (Val)</th>
          <th class="num" style="background:${shBg};color:#fff;">Plan (Qty)</th>
          <th class="num" style="background:${shBg};color:#fff;">Actual (Qty)</th>
          <th class="num" style="background:${shBg};color:#fff;">Delta (Qty)</th>
          <th class="num" style="background:${shBg};color:#fff;">Ach%</th>
        </tr>
      `;
      let html = "";
      blocks.forEach((b: any) => {
        const pv = b["p" + lk + "_v"], av = b["a" + lk + "_v"], dv = av - pv;
        const pq = b["p" + lk + "_q"], aq = b["a" + lk + "_q"], dq = aq - pq;
        const ach = (isVal && !b.is_mach) ? (pv > 0 ? (av / pv) * 100 : (av > 0 ? 100 : 0)) : (pq > 0 ? (aq / pq) * 100 : (aq > 0 ? 100 : 0));
        const isOpen = STATE.shExpanded.includes(b.key);
        const keyEsc = escHtml(b.key).replace(/'/g, "\\'");
        const mfEsc = escHtml(b.raw_mf || b.mf).replace(/'/g, "\\'");
        html += `
          <tr class="dr-mf-row ${isOpen ? "dr-expanded-row" : ""}" onclick="toggleShiftReportMF('${keyEsc}')">
            <td style="font-weight:700;">${escHtml(b.dmy)}</td>
            <td class="dr-mf-cell"><span class="dr-toggle-icon">${isOpen ? "▾" : "▸"}</span><span class="dr-mf-pill ${drMFPillClass(b.mf)}">${escHtml(b.mf)}</span></td>
            <td><span class="sh-badge sh-${shF}">${escHtml(shTitle)}</span></td>
            <td class="num">${b.is_mach ? "--" : fmtVal(pv)}</td>
            <td class="num" style="font-weight:800;">${b.is_mach ? "--" : fmtVal(av)}</td>
            <td class="num" style="color:${b.is_mach ? "var(--text-muted)" : (dv < 0 ? "var(--red)" : "var(--green)")};font-weight:800;">${b.is_mach ? "--" : ((dv >= 0 ? "+" : "") + fmtVal(dv))}</td>
            <td class="num">${fmtQty(pq)}</td>
            <td class="num" style="font-weight:800;">${fmtQty(aq)}</td>
            <td class="num" style="color:${dq < 0 ? "var(--red)" : "var(--green)"};font-weight:800;">${dq >= 0 ? "+" : ""}${fmtQty(dq)}</td>
            <td class="num"><span class="pill ${ach >= 95 ? "green" : (ach >= 80 ? "amber" : "red")}">${ach.toFixed(1)}%</span></td>
          </tr>
        `;
        if (isOpen) {
          const shItems = b.items.filter((it: any) => !STATE.shActiveOnly || it["p" + lk + "_q"] > 0 || it["a" + lk + "_q"] !== 0);
          const inner = shItems.length
            ? shItems.map((it: any) => {
                const ipv = it["p" + lk + "_v"], iav = it["a" + lk + "_v"], idv = iav - ipv;
                const ipq = it["p" + lk + "_q"], iaq = it["a" + lk + "_q"], idq = iaq - ipq;
                const iach = ipq > 0 ? (iaq / ipq) * 100 : (iaq > 0 ? 100 : 0);
                const pkEsc = escHtml(it.key || `PART::${b.raw_mf}::${it.part}`).replace(/'/g, "\\'");
                const pNoEsc = escHtml(it.part).replace(/'/g, "\\'");
                const pNmEsc = escHtml(it.name).replace(/'/g, "\\'");
                return `
                  <tr>
                    <td style="font-weight:800;color:var(--blue);">${escHtml(it.part)}</td>
                    <td>${escHtml(it.name)}</td>
                    <td class="num">${b.is_mach ? "--" : fmtVal(ipv)}</td>
                    <td class="num" style="font-weight:700;">${b.is_mach ? "--" : fmtVal(iav)}</td>
                    <td class="num" style="color:${b.is_mach ? "var(--text-muted)" : (idv < 0 ? "var(--red)" : "var(--green)")};font-weight:800;">${b.is_mach ? "--" : ((idv >= 0 ? "+" : "") + fmtVal(idv))}</td>
                    <td class="num">${fmtQty(ipq)}</td>
                    <td class="num" style="font-weight:700;">${fmtQty(iaq)}</td>
                    <td class="num" style="color:${idq < 0 ? "var(--red)" : "var(--green)"};font-weight:800;">${idq >= 0 ? "+" : ""}${fmtQty(idq)}</td>
                    <td class="num"><span class="pill ${iach >= 95 ? "green" : (iach >= 80 ? "amber" : "red")}">${iach.toFixed(1)}%</span></td>
                    <td class="center">${canAdd4M ? `<button type="button" class="btn-log" onclick="event.stopPropagation();openNew4MModal('${pkEsc}','PART','${mfEsc}','${pNoEsc}','${pNmEsc}')">+4M</button>` : "--"}</td>
                  </tr>
                `;
              }).join("")
            : `<tr><td colspan="10" class="center" style="padding:10px;color:var(--text-muted);">No active products in ${escHtml(shTitle)}.</td></tr>`;
          html += `<tr class="dr-drill-wrap"><td colspan="10"><div class="dr-drill-inner"><div class="dr-drill-sec-hdr"><span>${escHtml(b.mf)} — ${escHtml(shTitle)} Products</span><span class="pill blue">${shItems.length} Products</span></div><div class="dr-tbl-wrap"><table class="data-grid"><thead><tr><th>Part #</th><th>Name</th><th class="num">Plan Val</th><th class="num">Act Val</th><th class="num">Δ Val</th><th class="num">Plan Qty</th><th class="num">Act Qty</th><th class="num">Δ Qty</th><th class="num">Ach%</th><th class="center">+4M</th></tr></thead><tbody>${inner}</tbody></table></div></div></td></tr>`;
        }
      });
      tb.innerHTML = html;
      const pm = plant as Record<string, number>;
      const tPV = pm["p" + lk + "_v"], tAV = pm["a" + lk + "_v"], tDV = tAV - tPV;
      const tPQ = pm["p" + lk + "_q"], tAQ = pm["a" + lk + "_q"], tDQ = tAQ - tPQ;
      const tAch = tPQ > 0 ? (tAQ / tPQ) * 100 : (tAQ > 0 ? 100 : 0);
      tf.innerHTML = `<tr><td>${escHtml(scopeLabel)}</td><td>TOTAL</td><td><span class="sh-badge sh-${shF}">${escHtml(shTitle)}</span></td><td class="num">${fmtVal(tPV)}</td><td class="num">${fmtVal(tAV)}</td><td class="num" style="color:${tDV < 0 ? "var(--red)" : "var(--green)"};">${tDV >= 0 ? "+" : ""}${fmtVal(tDV)}</td><td class="num">${fmtQty(tPQ)}</td><td class="num">${fmtQty(tAQ)}</td><td class="num" style="color:${tDQ < 0 ? "var(--red)" : "var(--green)"};">${tDQ >= 0 ? "+" : ""}${fmtQty(tDQ)}</td><td class="num">${tAch.toFixed(1)}%</td></tr>`;
    }
  }

  function exportShiftSummaryCSV() {
    const { scopeLabel, blocks } = buildShiftReportData();
    const rows = [["Date/Scope", "MiniFactory", "Shift A Plan Qty", "Shift A Act Qty", "Shift B Plan Qty", "Shift B Act Qty", "Shift C Plan Qty", "Shift C Act Qty", "Total Plan Qty", "Total Act Qty", "Total Plan Val", "Total Act Val"]];
    blocks.forEach((b: any) => {
      rows.push([scopeLabel, b.mf, b.pa_q.toFixed(0), b.aa_q.toFixed(0), b.pb_q.toFixed(0), b.ab_q.toFixed(0), b.pc_q.toFixed(0), b.ac_q.toFixed(0), b.pt_q.toFixed(0), b.at_q.toFixed(0), b.is_mach ? "" : b.pt_v.toFixed(2), b.is_mach ? "" : b.at_v.toFixed(2)]);
    });
    const csv = rows.map(r => r.map(x => `"${String(x ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
    a.download = `Shift_Summary_${fmtDRDateDMY(STATE.selectedDate || "Report")}.csv`;
    a.click();
  }

  function exportShiftDetailCSV() {
    const { scopeLabel, blocks } = buildShiftReportData();
    const rows = [["Date/Scope", "MiniFactory", "Product No.", "Product Name", "Shift A Plan", "Shift A Act", "Shift B Plan", "Shift B Act", "Shift C Plan", "Shift C Act", "Total Plan", "Total Act", "Total Val Plan", "Total Val Act"]];
    blocks.forEach((b: any) => {
      b.items.forEach((it: any) => {
        rows.push([scopeLabel, b.mf, it.part, it.name, it.pa_q.toFixed(0), it.aa_q.toFixed(0), it.pb_q.toFixed(0), it.ab_q.toFixed(0), it.pc_q.toFixed(0), it.ac_q.toFixed(0), it.pt_q.toFixed(0), it.at_q.toFixed(0), b.is_mach ? "" : it.pt_v.toFixed(2), b.is_mach ? "" : it.at_v.toFixed(2)]);
      });
    });
    const csv = rows.map(r => r.map(x => `"${String(x ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
    a.download = `Shift_Product_Detail_${fmtDRDateDMY(STATE.selectedDate || "Report")}.csv`;
    a.click();
  }

  // ---- Shared Minimal OOXML Deck Builder (Reuses buildStoredZipBlob & xmlEsc) ----
  function buildAndDownloadSimplePptx(filename: string, slides: Array<{ xml: string; imgs: Array<{ rId: string; name: string; dataUrl: string }> }>) {
    const inToEmu = (v: number) => Math.round(v * 914400);
    const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>${slides.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join("")}<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.slideLayout+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.slideMaster+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/></Types>`;
    const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`;
    const presXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${2 + i}"/>`).join("")}</p:sldIdLst><p:sldSz cx="${inToEmu(13.333)}" cy="${inToEmu(7.5)}"/><p:notesSz cx="${inToEmu(7.5)}" cy="${inToEmu(10)}"/></p:presentation>`;
    const presRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>${slides.map((_, i) => `<Relationship Id="rId${2 + i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`).join("")}</Relationships>`;
    const masterXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>`;
    const masterRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/></Relationships>`;
    const layoutXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld></p:sldLayout>`;
    const layoutRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`;
    const themeXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office Theme"><a:themeElements><a:clrScheme name="Office"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="17365D"/></a:dk2><a:lt2><a:srgbClr val="F1F5F9"/></a:lt2><a:accent1><a:srgbClr val="2563EB"/></a:accent1><a:accent2><a:srgbClr val="0F766E"/></a:accent2><a:accent3><a:srgbClr val="EA580C"/></a:accent3><a:accent4><a:srgbClr val="7C3AED"/></a:accent4><a:accent5><a:srgbClr val="0284C7"/></a:accent5><a:accent6><a:srgbClr val="D97706"/></a:accent6><a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme><a:fontScheme name="Office"><a:majorFont><a:latin typeface="Segoe UI"/></a:majorFont><a:minorFont><a:latin typeface="Segoe UI"/></a:minorFont></a:fontScheme><a:fmtScheme name="Office"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;

    const zipEntries: Array<{ name: string; data: string | Uint8Array }> = [
      { name: "[Content_Types].xml", data: contentTypesXml },
      { name: "_rels/.rels", data: rootRelsXml },
      { name: "ppt/presentation.xml", data: presXml },
      { name: "ppt/_rels/presentation.xml.rels", data: presRelsXml },
      { name: "ppt/slideMasters/slideMaster1.xml", data: masterXml },
      { name: "ppt/slideMasters/_rels/slideMaster1.xml.rels", data: masterRelsXml },
      { name: "ppt/slideLayouts/slideLayout1.xml", data: layoutXml },
      { name: "ppt/slideLayouts/_rels/slideLayout1.xml.rels", data: layoutRelsXml },
      { name: "ppt/theme/theme1.xml", data: themeXml },
    ];
    slides.forEach((sl, idx) => {
      const n = idx + 1;
      const imgRels = sl.imgs.map((im) => `<Relationship Id="${im.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${im.name}"/>`).join("");
      zipEntries.push({ name: `ppt/slides/slide${n}.xml`, data: sl.xml });
      zipEntries.push({ name: `ppt/slides/_rels/slide${n}.xml.rels`, data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>${imgRels}</Relationships>` });
      sl.imgs.forEach((im) => zipEntries.push({ name: `ppt/media/${im.name}`, data: dataUrlToUint8Array(im.dataUrl) }));
    });
    const blob = buildStoredZipBlob(zipEntries);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
  }

  function makePptxHelpers() {
    const inToEmu = (v: number) => Math.round(v * 914400);
    const para = (text: string, szPt: number, bold: boolean, colorHex: string, align = "l") =>
      !text
        ? `<a:p><a:pPr algn="${align}"/><a:endParaRPr lang="en-US" sz="${Math.round(szPt * 100)}"/></a:p>`
        : `<a:p><a:pPr algn="${align}"/><a:r><a:rPr lang="en-US" sz="${Math.round(szPt * 100)}" b="${bold ? "1" : "0"}"><a:solidFill><a:srgbClr val="${colorHex}"/></a:solidFill><a:latin typeface="Segoe UI"/></a:rPr><a:t>${xmlEsc(text)}</a:t></a:r></a:p>`;
    const txBox = (id: number, name: string, x: number, y: number, w: number, h: number, parasXml: string, fillHex: string | null = null) =>
      `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${xmlEsc(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${inToEmu(x)}" y="${inToEmu(y)}"/><a:ext cx="${inToEmu(w)}" cy="${inToEmu(h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fillHex ? `<a:solidFill><a:srgbClr val="${fillHex}"/></a:solidFill>` : `<a:noFill/>`}<a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="91440" tIns="45720" rIns="91440" bIns="45720"/><a:lstStyle/>${parasXml}</p:txBody></p:sp>`;
    const pic = (id: number, name: string, rId: string, x: number, y: number, w: number, h: number) =>
      `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="${xmlEsc(name)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${inToEmu(x)}" y="${inToEmu(y)}"/><a:ext cx="${inToEmu(w)}" cy="${inToEmu(h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
    const wrapSlide = (bgHex: string, shapesXml: string) =>
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bgHex}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${shapesXml}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
    return { para, txBox, pic, wrapSlide };
  }

  function renderCanvasTablePng(title: string, headers: string[], colX: number[], rows: string[][], W = 1600, H = 640, hdrColor = "#17365d"): string {
    const c = document.createElement("canvas");
    c.width = W; c.height = H;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = "#cbd5e1"; ctx.strokeRect(0, 0, W, H);
    ctx.fillStyle = hdrColor; ctx.fillRect(0, 0, W, 48);
    ctx.fillStyle = "#ffffff"; ctx.font = "bold 20px Segoe UI, Arial, sans-serif";
    ctx.fillText(title, 20, 31);
    ctx.fillStyle = "#e2e8f0"; ctx.fillRect(0, 48, W, 38);
    ctx.fillStyle = "#0f172a"; ctx.font = "bold 14px Segoe UI, Arial, sans-serif";
    headers.forEach((h, i) => ctx.fillText(h, colX[i], 72));
    let y = 86;
    const rowH = Math.min(46, Math.max(28, Math.floor((H - 100) / Math.max(1, rows.length))));
    rows.slice(0, 14).forEach((r, rIdx) => {
      ctx.fillStyle = rIdx % 2 === 0 ? "#ffffff" : "#f8fafc";
      ctx.fillRect(0, y, W, rowH);
      ctx.strokeStyle = "#e2e8f0";
      ctx.beginPath(); ctx.moveTo(0, y + rowH); ctx.lineTo(W, y + rowH); ctx.stroke();
      ctx.fillStyle = "#0f172a"; ctx.font = "13px Segoe UI, Arial, sans-serif";
      r.forEach((cell, i) => ctx.fillText(String(cell || "").slice(0, 42), colX[i], y + rowH / 2 + 5));
      y += rowH;
    });
    return c.toDataURL("image/png");
  }

  function downloadDailyReportPPTX() {
    if (!canExportExec()) return;
    const dr = buildDailyReportData();
    const tp = buildTodayPlanData();
    const { para, txBox, pic, wrapSlide } = makePptxHelpers();
    const isVal = STATE.drUnit === "VAL";
    const fmtM = (v: number) => (isVal ? fmtVal(v) : fmtQty(v));

    const ydayRows = dr.blocks.map((b: any) => {
      const dp = isVal ? b.day_p_v : b.day_p_q;
      const da = isVal ? b.day_a_v : b.day_a_q;
      const mp = isVal ? b.mtd_p_v : b.mtd_p_q;
      const ma = isVal ? b.mtd_a_v : b.mtd_a_q;
      const hideV = isVal && b.is_mach;
      return [b.mf, hideV ? "--" : fmtM(dp), hideV ? "--" : fmtM(da), hideV ? "--" : fmtM(da - dp), hideV ? "--" : fmtM(mp), hideV ? "--" : fmtM(ma), String(b.open_4m)];
    });
    const tpRows = tp.blocks.map((b: any) => [b.mf, b.is_mach ? "--" : fmtVal(b.plan_v), fmtQty(b.plan_q), fmtQty(b.sa), fmtQty(b.sb), fmtQty(b.sc), String(b.esc_count)]);
    const escRows = tp.escFiltered.map((e: any) => [e["Mini Factory"], e["Product Number"] || "ALL", e["Risk Category"], e.Priority, String(e["Issue / Bottleneck"] || "").slice(0, 40), e["Action Owner"] || "", e.Status]);

    const ydayPng = renderCanvasTablePng(`Yesterday Recap (${dr.dmy})`, ["MiniFactory", "Day Plan", "Day Act", "Day Δ", "MTD Plan", "MTD Act", "Open 4M"], [20, 220, 420, 620, 820, 1040, 1280], ydayRows, 1600, 600, "#17365d");
    const tpPng = renderCanvasTablePng(`Today's Production Plan (${tp.dmy})`, ["MiniFactory", "Plan Val", "Total Qty", "Shift A", "Shift B", "Shift C", "Escalations"], [20, 220, 430, 650, 860, 1070, 1290], tpRows, 1600, 560, "#334e68");
    const escPng = renderCanvasTablePng(`Morning Meeting Escalations (${tp.dmy})`, ["MF", "Part", "Risk", "Priority", "Issue / Bottleneck", "Owner", "Status"], [20, 160, 320, 470, 610, 1140, 1360], escRows.length ? escRows : [["--", "No open escalations logged", "", "", "", "", ""]], 1600, 620, "#486581");

    const slides = [
      {
        xml: wrapSlide("0F172A",
          txBox(2, "Title", 0.9, 2.2, 11.5, 1.2, para("Morning Meeting Daily Report", 40, true, "FFFFFF", "l")) +
          txBox(3, "Sub", 0.9, 3.5, 11.5, 0.8, para(`Recap: ${dr.dmy}  •  Today's Plan: ${tp.dmy}  •  Scale: ${scaleUnitLabel()}`, 18, false, "CBD5E1", "l")) +
          txBox(4, "Tag", 0.9, 4.6, 5.2, 0.5, para("Generated by Executive Production MIS", 12, true, "38BDF8", "l"))
        ),
        imgs: [],
      },
      {
        xml: wrapSlide("F1F5F9",
          txBox(2, "HdrBg", 0, 0, 13.333, 0.64, para("", 10, false, "17365D"), "17365D") +
          txBox(3, "HdrT", 0.24, 0.08, 9.6, 0.44, para(`Yesterday Production Recap (${dr.dmy})`, 16, true, "FFFFFF", "l")) +
          pic(4, "YdayTbl", "rId2", 0.28, 0.92, 12.77, 5.5)
        ),
        imgs: [{ rId: "rId2", name: "dr_yday.png", dataUrl: ydayPng }],
      },
      {
        xml: wrapSlide("F1F5F9",
          txBox(2, "HdrBg", 0, 0, 13.333, 0.64, para("", 10, false, "334E68"), "334E68") +
          txBox(3, "HdrT", 0.24, 0.08, 9.6, 0.44, para(`Today's Production Plan (${tp.dmy})`, 16, true, "FFFFFF", "l")) +
          pic(4, "TpTbl", "rId2", 0.28, 0.92, 12.77, 5.5)
        ),
        imgs: [{ rId: "rId2", name: "dr_today_plan.png", dataUrl: tpPng }],
      },
      {
        xml: wrapSlide("F1F5F9",
          txBox(2, "HdrBg", 0, 0, 13.333, 0.64, para("", 10, false, "486581"), "486581") +
          txBox(3, "HdrT", 0.24, 0.08, 9.6, 0.44, para(`Morning Meeting Escalations (${tp.dmy})`, 16, true, "FFFFFF", "l")) +
          pic(4, "EscTbl", "rId2", 0.28, 0.92, 12.77, 5.6)
        ),
        imgs: [{ rId: "rId2", name: "dr_today_esc.png", dataUrl: escPng }],
      },
    ];
    buildAndDownloadSimplePptx(`Morning_Meeting_Daily_Report_${dr.dmy}.pptx`, slides);
  }

  function downloadShiftReportPPTX() {
    if (!canExportExec()) return;
    const { scopeLabel, blocks, plant } = buildShiftReportData();
    const { para, txBox, pic, wrapSlide } = makePptxHelpers();
    const isVal = STATE.shUnit === "VAL";
    const fmtM = (v: number) => (isVal ? fmtVal(v) : fmtQty(v));

    const sumRows = [
      ["Shift A (07:30–16:00)", fmtVal(plant.pa_v), fmtVal(plant.aa_v), fmtQty(plant.pa_q), fmtQty(plant.aa_q), fmtQty(plant.aa_q - plant.pa_q)],
      ["Shift B (16:00–00:30)", fmtVal(plant.pb_v), fmtVal(plant.ab_v), fmtQty(plant.pb_q), fmtQty(plant.ab_q), fmtQty(plant.ab_q - plant.pb_q)],
      ["Shift C (00:30–07:30)", fmtVal(plant.pc_v), fmtVal(plant.ac_v), fmtQty(plant.pc_q), fmtQty(plant.ac_q), fmtQty(plant.ac_q - plant.pc_q)],
      ["24-HR TOTAL", fmtVal(plant.pt_v), fmtVal(plant.at_v), fmtQty(plant.pt_q), fmtQty(plant.at_q), fmtQty(plant.at_q - plant.pt_q)],
    ];
    const mfRows = blocks.map((b: any) => [
      b.mf,
      `${fmtM(isVal ? b.pa_v : b.pa_q)} / ${fmtM(isVal ? b.aa_v : b.aa_q)}`,
      `${fmtM(isVal ? b.pb_v : b.pb_q)} / ${fmtM(isVal ? b.ab_v : b.ab_q)}`,
      `${fmtM(isVal ? b.pc_v : b.pc_q)} / ${fmtM(isVal ? b.ac_v : b.ac_q)}`,
      `${fmtM(isVal ? b.pt_v : b.pt_q)} / ${fmtM(isVal ? b.at_v : b.at_q)}`,
    ]);

    const sumPng = renderCanvasTablePng(`Plant Shift Contribution (${scopeLabel})`, ["Shift (IST)", "Plan Val", "Act Val", "Plan Qty", "Act Qty", "Delta Qty"], [20, 340, 560, 780, 1000, 1240], sumRows, 1600, 540, "#0f766e");
    const mfPng = renderCanvasTablePng(`MiniFactory × Shift Plan / Actual (${scopeLabel})`, ["MiniFactory", "Shift A (P/A)", "Shift B (P/A)", "Shift C (P/A)", "24-Hr Total (P/A)"], [20, 260, 580, 900, 1220], mfRows, 1600, 580, "#17365d");

    const slides = [
      {
        xml: wrapSlide("0F172A",
          txBox(2, "Title", 0.9, 2.2, 11.5, 1.2, para("Shift Plan vs Actual Report", 40, true, "FFFFFF", "l")) +
          txBox(3, "Sub", 0.9, 3.5, 11.5, 0.8, para(`Scope: ${scopeLabel}  •  Shift Day Starts 07:30 IST (SAP DE→IST)`, 18, false, "CBD5E1", "l"))
        ),
        imgs: [],
      },
      {
        xml: wrapSlide("F1F5F9",
          txBox(2, "HdrBg", 0, 0, 13.333, 0.64, para("", 10, false, "0F766E"), "0F766E") +
          txBox(3, "HdrT", 0.24, 0.08, 9.6, 0.44, para(`Plant Shift Summary — ${scopeLabel}`, 16, true, "FFFFFF", "l")) +
          pic(4, "ShSum", "rId2", 0.28, 0.95, 12.77, 5.4)
        ),
        imgs: [{ rId: "rId2", name: "sh_sum.png", dataUrl: sumPng }],
      },
      {
        xml: wrapSlide("F1F5F9",
          txBox(2, "HdrBg", 0, 0, 13.333, 0.64, para("", 10, false, "17365D"), "17365D") +
          txBox(3, "HdrT", 0.24, 0.08, 9.6, 0.44, para(`MiniFactory × Shift Breakdown — ${scopeLabel}`, 16, true, "FFFFFF", "l")) +
          pic(4, "ShMf", "rId2", 0.28, 0.95, 12.77, 5.4)
        ),
        imgs: [{ rId: "rId2", name: "sh_mf.png", dataUrl: mfPng }],
      },
    ];
    buildAndDownloadSimplePptx(`Shift_Plan_vs_Actual_${fmtDRDateDMY(STATE.selectedDate || "Report")}.pptx`, slides);
  }

  Object.assign(window, {
    toggleBootDirPassBox,
    onLoginUserSelectChange,
    submitFirstRunBootstrap,
    submitCredentialLogin,
    signOutCurrentUser,
    setDailyReportSubView,
    setDailyReportUnit,
    toggleDailyReportActiveOnly,
    toggleDailyReportNegOnly,
    setDailyReport4MDateScope,
    toggleDailyReportMF,
    expandCollapseDailyReport,
    toggleDailyReportPresentMode,
    renderDailyReportTab,
    exportDailyReportCSV,
    exportDailyReportDetailCSV,
    onTodayPlanDateChange,
    toggleTodayPlanMF,
    renderTodayPlanSection,
    openNewTodayEscModal,
    openEditTodayEscModal,
    closeTodayEscModal,
    saveTodayEscModal,
    deleteTodayEscModal,
    exportTodayPlanCSV,
    exportTodayEscCSV,
    downloadDailyReportPPTX,
    setShiftReportMode,
    setShiftReportUnit,
    setShiftFilter,
    toggleShiftReportActiveOnly,
    toggleShiftReportNegOnly,
    toggleShiftReportMF,
    expandCollapseShiftReport,
    toggleShiftReportPresentMode,
    renderShiftReportTab,
    exportShiftSummaryCSV,
    exportShiftDetailCSV,
    downloadShiftReportPPTX,
    downloadInputFileAuth,
    openTLRow4MModal,
    openTLCommon4MModal,
    setWorkflowFilterMode,
    renderWorkflowTab,
    submitWorkflowAction,
    quickCoordinator4MDecision,
    onNewUserRoleChange,
    loadUsersDirectory,
    renderUsersTable,
    createUserFromPanel,
    resetUserPasswordFromRow,
    toggleUserActiveFromRow,
    onTopDateChange,
    onDateRangeChange,
    setDateRangePreset,
    onFilterChange,
    onDbYearChange,
    onDbPeriodChange,
    switchActivePeriod,
    createOrOpenMonthDatabase,
    renderModalPeriodChips,
    reloadActivePeriodData,
    triggerFolderUploadPicker,
    triggerFilesUploadPicker,
    handleFolderOrFileUpload,
    downloadActiveSnapshot,
    downloadMDSnapshotImage,
    downloadDailyExecSnapshotImage,
    toggleKPIRibbon,
    drillDownAction,
    drillUpAction,
    drillToMiniFactory,
    collapseExpandAllPanels,
    togglePanel,
    toggleRedHighlighter,
    toggleTheme,
    resetFilters,
    switchTab,
    toggleSidebar,
    closeMobileSidebar,
    switchRMPMSubtab,
    setGraphSeries,
    setGraphUnit,
    drawProductionComboChart,
    renderAll,
    openTablePopout,
    openChartPopout,
    exportPopoutChartPng,
    closeTablePopout,
    openDateMaterialPopout,
    openMFProductPopout,
    onPopoutScopeFilterChange,
    onPopoutGlobalFilterChange,
    onPopoutDateChange,
    onPopoutRangeChange,
    onPopoutPreset,
    setPopoutUnit,
    filterPopoutTable,
    exportTableCSV,
    setPartStatusFilter,
    onPartDeltaSortChange,
    onPartTopNChange,
    set4MStatusFilter,
    openProductOpen4MHistoryPopout,
    togglePartsColPicker,
    togglePartColVis,
    rmpmDrillDown,
    rmpmDrillUp,
    setRMPMWeek,
    renderRMPMSchedule,
    renderCRMTab,
    setDEUUnit,
    setCRMSyncMode,
    setDEUPeriodMode,
    openL7DPopout,
    setDEUViewMode,
    onMPYearChange,
    renderManpowerTab,
    setMPDisplayMode,
    setMPGraphVisible,
    setMPWatchlistMode,
    saveManpowerEmpAction,
    toggleCalloutDrawer,
    addDashboardCallout,
    removeDashboardCallout,
    openNew4MModal,
    openEdit4MModal,
    on4MScopeChange,
    on4MPartSelectChange,
    close4MModal,
    save4MModal,
    delete4MModal,
    setSort,
    selectDateFromChart,
    renderMissingPriceTab,
    generateExecutivePresentation,
    runCrmRolloverToDb,
    openInputFolderModal,
    closeInputFolderModal,
    refreshInputFolderList,
    onPlannerFilterChange,
    togglePlannerAddForm,
    onPlannerPartPresetChange,
    onPlannerInputChange,
    renderPlannerTab,
    saveSinglePlannerRow,
    saveAllPlannerRows,
    addPlannerManualRow,
    deletePlannerRow,
    triggerPlannerExcelUpload,
    handlePlannerExcelUpload,
    onTLFilterChange,
    onTLNameInput,
    setTLShift,
    onTLInputChange,
    fillTLActualsFromPlan,
    renderTeamLeaderTab,
    saveTeamLeaderShiftActuals,
    setDataHubCategory,
    selectDataHubDataset,
    loadDataHubCatalog,
    renderDataHubTable,
    clearDataHubFilters,
    addDataHubEmptyRow,
    addDataHubQuickRow,
    addDataHubDateCol,
    onDataHubQuickPartChange,
    updateDataHubCell,
    deleteDataHubRow,
    saveDataHubDataset,
    downloadDataHubTemplate,
    triggerDataHubUpload,
    handleDataHubFileUpload,
    onDhPartSearchInput,
    onDhPartSearchKeydown,
    selectDhPartSuggestion,
    closeDhPartSuggestions,
  });

  // ============================================================================
  // TAB 13: ROLE-BASED DATA ENTRY & EXCEL UPLOAD HUB
  // ============================================================================
  const DATA_HUB_STATE: {
    category: "MASTER" | "MONTHLY" | "DAILY";
    catalog: any;
    activeId: string;
    activeSheet: string;
    dataset: any;
    rows: any[];
    dateCols: string[];
    canEdit: boolean;
    dirty: boolean;
  } = {
    category: "MASTER",
    catalog: null,
    activeId: "",
    activeSheet: "",
    dataset: null,
    rows: [],
    dateCols: [],
    canEdit: false,
    dirty: false,
  };

  function setDhStatus(type: "" | "ok" | "err" | "info", msg: string) {
    const el = document.getElementById("dh-status-banner");
    if (!el) return;
    if (!msg) {
      el.className = "role-status-banner";
      el.textContent = "";
      return;
    }
    el.className = `role-status-banner ${type || "info"}`;
    el.innerHTML = msg;
  }

  function updateDhDirtyHint() {
    const saveBtn = document.getElementById("dh-btn-save") as HTMLButtonElement | null;
    if (saveBtn) {
      saveBtn.textContent = DATA_HUB_STATE.dirty ? "Save Changes *" : "Save Changes";
    }
  }

  async function loadDataHubCatalog(autoSelect = false) {
    if (!CURRENT_USER) return;
    try {
      const chip = document.getElementById("dh-role-chip");
      if (chip) {
        const mfTxt = CURRENT_USER.assigned_mf && CURRENT_USER.assigned_mf !== "ALL" ? ` • ${CURRENT_USER.assigned_mf}` : "";
        chip.textContent = `${CURRENT_USER.role_label}${mfTxt}`;
      }
      const bulkBtn = document.getElementById("dh-btn-bulk-folder");
      if (bulkBtn) bulkBtn.style.display = (CURRENT_USER.role === "DATA_ADMIN" || CURRENT_USER.role === "PLANT_HEAD") ? "" : "none";

      const res = await apiFetch(`/api/data-hub/catalog?period=${encodeURIComponent(STATE.periodYm)}`);
      const j = await res.json();
      if (!res.ok || !j.ok) {
        setDhStatus("err", escHtml(j.error || "Unable to load Data Hub catalog."));
        return;
      }
      DATA_HUB_STATE.catalog = j;
      const list = Array.isArray(j.datasets) ? j.datasets : [];
      const counts: Record<"MASTER" | "MONTHLY" | "DAILY", number> = {
        MASTER: list.filter((d: any) => d.category === "MASTER").length,
        MONTHLY: list.filter((d: any) => d.category === "MONTHLY").length,
        DAILY: list.filter((d: any) => d.category === "DAILY").length,
      };
      const setCnt = (id: string, n: number) => {
        const el = document.getElementById(id);
        if (el) el.textContent = String(n);
      };
      setCnt("dh-cnt-master", counts.MASTER);
      setCnt("dh-cnt-monthly", counts.MONTHLY);
      setCnt("dh-cnt-daily", counts.DAILY);

      // Hide category tabs completely if this role has 0 authorized datasets in them
      document.querySelectorAll(".dh-cat-btn").forEach((b) => {
        const catKey = (b.getAttribute("data-cat") || "") as "MASTER" | "MONTHLY" | "DAILY";
        (b as HTMLElement).style.display = counts[catKey] > 0 ? "" : "none";
      });

      // Automatically pick the first category that has authorized datasets for this role
      if (counts[DATA_HUB_STATE.category] === 0) {
        const firstAvailable = (["MASTER", "MONTHLY", "DAILY"] as const).find((c) => counts[c] > 0);
        if (firstAvailable) DATA_HUB_STATE.category = firstAvailable;
      }

      document.querySelectorAll(".dh-cat-btn").forEach((b) => {
        b.classList.toggle("active", b.getAttribute("data-cat") === DATA_HUB_STATE.category);
      });
      const note = document.getElementById("dh-monthly-note");
      if (note) note.style.display = (DATA_HUB_STATE.category === "MONTHLY" && counts.MONTHLY > 0) ? "block" : "none";

      renderDataHubCatalogGrid();
      const ws = document.getElementById("dh-workspace");
      if (list.length === 0) {
        if (ws) ws.style.display = "none";
        return;
      }
      if (ws) ws.style.display = "";

      if (autoSelect || !list.some((d: any) => d.id === DATA_HUB_STATE.activeId)) {
        const catItems = list.filter((d: any) => d.category === DATA_HUB_STATE.category);
        const preferred = catItems[0] || list[0];
        if (preferred) {
          await selectDataHubDataset(preferred.id);
        }
      }
    } catch (e: any) {
      setDhStatus("err", escHtml(e?.message || "Connection error while loading catalog."));
    }
  }

  function setDataHubCategory(cat: "MASTER" | "MONTHLY" | "DAILY", btn: HTMLElement | null) {
    const list = (DATA_HUB_STATE.catalog?.datasets || []).filter((d: any) => d.category === cat);
    if (!list.length) return;
    DATA_HUB_STATE.category = cat;
    document.querySelectorAll(".dh-cat-btn").forEach((b) => b.classList.remove("active"));
    if (btn) btn.classList.add("active");
    const note = document.getElementById("dh-monthly-note");
    if (note) note.style.display = cat === "MONTHLY" ? "block" : "none";
    renderDataHubCatalogGrid();
    selectDataHubDataset(list[0].id);
  }

  function renderDataHubCatalogGrid() {
    const grid = document.getElementById("dh-dataset-grid");
    if (!grid) return;
    const list = (DATA_HUB_STATE.catalog?.datasets || []).filter((d: any) => d.category === DATA_HUB_STATE.category);
    if (!list.length) {
      grid.innerHTML = `<div style="font-size:11px;color:var(--text-muted);padding:8px;">No authorized datasets available for your role.</div>`;
      return;
    }
    grid.innerHTML = list.map((d: any) => {
      const isAct = d.id === DATA_HUB_STATE.activeId;
      const safeId = String(d.id || "").replace(/'/g, "\\'");
      const upd = d.modified ? String(d.modified).slice(0, 10) : "Not uploaded";
      return `
        <button type="button" class="dh-ds-card ${isAct ? "active" : ""}" onclick="selectDataHubDataset('${safeId}')">
          <div class="dh-ds-top">
            <span class="dh-ds-code">${escHtml(d.code)}</span>
            <span class="dh-ds-perm edit">Authorized</span>
          </div>
          <div class="dh-ds-title">${escHtml(d.title)}</div>
          <div class="dh-ds-file">${escHtml(d.fileName)}</div>
          <div class="dh-ds-foot">
            <span>${Number(d.rowCount || 0)} rows</span>
            <span>${escHtml(upd)}</span>
          </div>
        </button>
      `;
    }).join("");
  }

  async function selectDataHubDataset(id: string, sheet?: string) {
    DATA_HUB_STATE.activeId = id;
    renderDataHubCatalogGrid();
    setDhStatus("info", "Loading dataset...");
    try {
      const qs = `period=${encodeURIComponent(STATE.periodYm)}&id=${encodeURIComponent(id)}${sheet ? `&sheet=${encodeURIComponent(sheet)}` : ""}`;
      const res = await apiFetch(`/api/data-hub/dataset?${qs}`);
      const j = await res.json();
      if (!res.ok || !j.ok) {
        setDhStatus("err", escHtml(j.error || "Failed to load dataset."));
        return;
      }
      DATA_HUB_STATE.dataset = j.dataset;
      DATA_HUB_STATE.rows = Array.isArray(j.dataset.rows) ? j.dataset.rows.map((r: any) => ({ ...r })) : [];
      DATA_HUB_STATE.activeSheet = j.dataset.activeSheet || "";
      DATA_HUB_STATE.dateCols = Array.isArray(j.dataset.extraMeta?.dateCols) ? [...j.dataset.extraMeta.dateCols] : [];
      DATA_HUB_STATE.canEdit = Boolean(j.canEdit);
      DATA_HUB_STATE.dirty = false;
      updateDhDirtyHint();

      const codeEl = document.getElementById("dh-ws-code");
      if (codeEl) codeEl.textContent = j.dataset.code || "--";
      const titleEl = document.getElementById("dh-ws-title");
      if (titleEl) titleEl.textContent = `${j.dataset.title} — ${j.dataset.fileName}`;
      const metaEl = document.getElementById("dh-ws-meta");
      if (metaEl) metaEl.textContent = `${j.dataset.frequencyLabel} • Period: ${formatYMDisplay(STATE.periodYm)}${j.dataset.editableMonthlyNote ? " • Editable anytime" : ""}`;
      const accEl = document.getElementById("dh-ws-access");
      if (accEl) {
        accEl.className = `dh-access-badge ${DATA_HUB_STATE.canEdit ? "edit" : "view"}`;
        accEl.textContent = DATA_HUB_STATE.canEdit ? "Authorized: Edit & Upload" : "View Only (No Upload Rights)";
      }

      const uploadBtn = document.getElementById("dh-btn-upload") as HTMLButtonElement | null;
      const addBtn = document.getElementById("dh-btn-add-row") as HTMLButtonElement | null;
      const saveBtn = document.getElementById("dh-btn-save") as HTMLButtonElement | null;
      if (uploadBtn) uploadBtn.disabled = !DATA_HUB_STATE.canEdit;
      if (addBtn) addBtn.disabled = !DATA_HUB_STATE.canEdit;
      if (saveBtn) saveBtn.disabled = !DATA_HUB_STATE.canEdit;

      // Sheet tabs (CRM / RMPM)
      const shWrap = document.getElementById("dh-sheet-tabs");
      if (shWrap) {
        const sheets = Array.isArray(j.dataset.sheetNames) ? j.dataset.sheetNames : [];
        if (sheets.length > 1) {
          shWrap.innerHTML = sheets.map((sn: string) => {
            const safeSn = String(sn).replace(/'/g, "\\'");
            return `<button type="button" class="dh-sheet-btn ${sn === DATA_HUB_STATE.activeSheet ? "active" : ""}" onclick="selectDataHubDataset('${String(id).replace(/'/g, "\\'")}', '${safeSn}')">${escHtml(sn)}</button>`;
          }).join("");
        } else {
          shWrap.innerHTML = "";
        }
      }

      const dateFilter = document.getElementById("dh-date-filter") as HTMLInputElement | null;
      const hasDateField = ["calendar", "prod_plan", "mb51"].includes(id);
      if (dateFilter) {
        dateFilter.style.display = hasDateField ? "" : "none";
        dateFilter.value = "";
      }
      const searchInp = document.getElementById("dh-search-inp") as HTMLInputElement | null;
      if (searchInp) searchInp.value = "";
      const clrBtn = document.getElementById("dh-btn-clear-filter");
      if (clrBtn) clrBtn.style.display = hasDateField ? "" : "none";

      renderDataHubQuickAdd();
      renderDataHubTable();
      setDhStatus("", "");
    } catch (e: any) {
      setDhStatus("err", escHtml(e?.message || "Failed to load dataset."));
    }
  }

  function buildDhPartSearchWidget(labelText: string): string {
    return `
      <div style="grid-column:span 2;">
        <div class="dh-part-ac-row">
          <label style="margin:0;">${escHtml(labelText)}</label>
          <span class="dh-part-match-pill" id="dh-qa-match-pill" style="display:none;"></span>
        </div>
        <div class="dh-part-ac">
          <input type="hidden" id="dh-qa-part" value="" />
          <input
            type="text"
            id="dh-qa-part-search"
            class="f-inp"
            autocomplete="off"
            placeholder="Type part number or name (e.g. 7006 or vacuum pump)..."
            oninput="onDhPartSearchInput(this.value)"
            onfocus="onDhPartSearchInput(this.value)"
            onkeydown="onDhPartSearchKeydown(event)"
          />
          <div class="dh-part-ac-list" id="dh-qa-ac-list"></div>
        </div>
      </div>
    `;
  }

  function findMatchingMasterParts(queryRaw: string): any[] {
    const parts: any[] = Array.isArray(DATA_HUB_STATE.dataset?.masterParts) ? DATA_HUB_STATE.dataset.masterParts : [];
    const q = String(queryRaw || "").trim().toLowerCase();
    if (!q) return parts.slice(0, 25);
    const tokens = q.split(/\s+/).filter(Boolean);
    return parts
      .filter((p) => {
        const hay = `${p.part || ""} ${p.description || ""} ${p.mf || ""} ${p.line || ""}`.toLowerCase();
        return tokens.every((tk) => hay.includes(tk));
      })
      .sort((a, b) => {
        const aExact = String(a.part || "").toLowerCase() === q ? 0 : (String(a.part || "").toLowerCase().startsWith(q) ? 1 : 2);
        const bExact = String(b.part || "").toLowerCase() === q ? 0 : (String(b.part || "").toLowerCase().startsWith(q) ? 1 : 2);
        if (aExact !== bExact) return aExact - bExact;
        return String(a.part || "").localeCompare(String(b.part || ""));
      })
      .slice(0, 25);
  }

  function applyDhMatchedPart(hit: any | null, updateInputText = false) {
    const hid = document.getElementById("dh-qa-part") as HTMLInputElement | null;
    const inp = document.getElementById("dh-qa-part-search") as HTMLInputElement | null;
    const pill = document.getElementById("dh-qa-match-pill");
    const setV = (id: string, v: string) => {
      const el = document.getElementById(id) as HTMLInputElement | null;
      if (el) el.value = v;
    };
    if (hid) hid.value = hit ? String(hit.part) : "";
    if (updateInputText && inp && hit) {
      inp.value = `${hit.part} — ${hit.description}`;
    }
    if (pill) {
      if (hit) {
        pill.style.display = "inline-flex";
        pill.textContent = `Matched: ${hit.part}`;
      } else {
        pill.style.display = "none";
        pill.textContent = "";
      }
    }
    setV("dh-qa-mf", hit?.mf || "");
    setV("dh-qa-line", hit?.line || "");
    setV("dh-qa-desc", hit?.description || "");
  }

  function closeDhPartSuggestions() {
    const listEl = document.getElementById("dh-qa-ac-list");
    if (listEl) listEl.classList.remove("open");
  }

  function selectDhPartSuggestion(partCode: string) {
    const parts: any[] = Array.isArray(DATA_HUB_STATE.dataset?.masterParts) ? DATA_HUB_STATE.dataset.masterParts : [];
    const hit = parts.find((p) => String(p.part) === String(partCode));
    if (hit) {
      applyDhMatchedPart(hit, true);
    }
    closeDhPartSuggestions();
  }

  function onDhPartSearchInput(rawVal: string) {
    const listEl = document.getElementById("dh-qa-ac-list");
    if (!listEl) return;
    const matches = findMatchingMasterParts(rawVal);
    const q = String(rawVal || "").trim().toLowerCase();

    // Auto-match silently if exact part number or exact description or single unambiguous match
    const exactHit = matches.find(
      (p) => String(p.part || "").toLowerCase() === q || String(p.description || "").toLowerCase() === q
    );
    if (exactHit) {
      applyDhMatchedPart(exactHit, false);
    } else if (q && matches.length === 1) {
      applyDhMatchedPart(matches[0], false);
    } else {
      applyDhMatchedPart(null, false);
    }

    if (!matches.length) {
      listEl.innerHTML = `<div class="dh-part-ac-empty">No matching part number or name found in Master.xlsx.</div>`;
    } else {
      listEl.innerHTML = matches.map((p, i) => {
        const safeCode = String(p.part || "").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
        return `
          <button type="button" class="dh-part-ac-item ${i === 0 ? "selected" : ""}" onmousedown="event.preventDefault(); selectDhPartSuggestion('${safeCode}')">
            <span class="dh-part-ac-code">${escHtml(p.part)}</span>
            <span class="dh-part-ac-desc">${escHtml(p.description)}</span>
            <span class="dh-part-ac-mf">${escHtml(p.mf || "")}${p.line ? ` · ${escHtml(p.line)}` : ""}</span>
          </button>
        `;
      }).join("");
    }
    listEl.classList.add("open");
  }

  function onDhPartSearchKeydown(ev: KeyboardEvent) {
    if (ev.key === "Escape") {
      closeDhPartSuggestions();
      return;
    }
    if (ev.key === "Enter") {
      const inp = document.getElementById("dh-qa-part-search") as HTMLInputElement | null;
      const matches = findMatchingMasterParts(inp?.value || "");
      if (matches.length > 0) {
        ev.preventDefault();
        applyDhMatchedPart(matches[0], true);
        closeDhPartSuggestions();
      }
    }
  }

  function resolveDhQuickPart(): any | null {
    const parts: any[] = Array.isArray(DATA_HUB_STATE.dataset?.masterParts) ? DATA_HUB_STATE.dataset.masterParts : [];
    const hidVal = ((document.getElementById("dh-qa-part") as HTMLInputElement | null)?.value || "").trim();
    if (hidVal) {
      const hit = parts.find((p) => String(p.part) === hidVal);
      if (hit) return hit;
    }
    const raw = ((document.getElementById("dh-qa-part-search") as HTMLInputElement | null)?.value || "").trim();
    if (!raw) return null;
    const matches = findMatchingMasterParts(raw);
    if (matches.length >= 1) {
      applyDhMatchedPart(matches[0], true);
      return matches[0];
    }
    return null;
  }

  function renderDataHubQuickAdd() {
    const box = document.getElementById("dh-quick-add");
    if (!box) return;
    const ds = DATA_HUB_STATE.dataset;
    if (!ds || !DATA_HUB_STATE.canEdit) {
      box.style.display = "none";
      box.innerHTML = "";
      return;
    }
    const id = ds.id;
    const defDate = STATE.selDate || `${STATE.periodYm}-01`;

    if (id === "prod_plan") {
      box.style.display = "block";
      box.innerHTML = `
        <div class="dh-qa-title">Quick Add Production Plan (Type Part # or Name — Linked to Master.xlsx)</div>
        <div class="dh-qa-grid">
          <div><label>Date</label><input type="date" id="dh-qa-date" class="f-inp" value="${escHtml(defDate)}" /></div>
          ${buildDhPartSearchWidget("Part # or Name")}
          <div><label>Mini Factory</label><input type="text" id="dh-qa-mf" class="f-inp" readonly placeholder="Auto" /></div>
          <div><label>Line</label><input type="text" id="dh-qa-line" class="f-inp" readonly placeholder="Auto" /></div>
          <div><label>Shift A</label><input type="number" id="dh-qa-a" class="f-inp" value="0" min="0" /></div>
          <div><label>Shift B</label><input type="number" id="dh-qa-b" class="f-inp" value="0" min="0" /></div>
          <div><label>Shift C</label><input type="number" id="dh-qa-c" class="f-inp" value="0" min="0" /></div>
          <div><button type="button" class="dh-btn dh-btn-primary" style="width:100%;" onclick="addDataHubQuickRow()">+ Add Plan</button></div>
        </div>
      `;
    } else if (id === "mb51") {
      box.style.display = "block";
      box.innerHTML = `
        <div class="dh-qa-title">Quick Add MB51 Production Booking (Type Part # or Name — Linked to Master.xlsx)</div>
        <div class="dh-qa-grid">
          <div><label>Posting Date</label><input type="date" id="dh-qa-date" class="f-inp" value="${escHtml(defDate)}" /></div>
          ${buildDhPartSearchWidget("Material # or Name")}
          <div><label>Description</label><input type="text" id="dh-qa-desc" class="f-inp" readonly placeholder="Auto" /></div>
          <div><label>Movement Type</label><select id="dh-qa-mvt" class="f-inp"><option value="101">101 (Receipt)</option><option value="102">102 (Reversal)</option></select></div>
          <div><label>Quantity</label><input type="number" id="dh-qa-qty" class="f-inp" value="0" min="0" /></div>
          <div><button type="button" class="dh-btn dh-btn-primary" style="width:100%;" onclick="addDataHubQuickRow()">+ Add Booking</button></div>
        </div>
      `;
    } else if (id === "mb52") {
      box.style.display = "block";
      box.innerHTML = `
        <div class="dh-qa-title">Quick Add MB52 Stock Row (Type Part # or Name)</div>
        <div class="dh-qa-grid">
          ${buildDhPartSearchWidget("Material # or Name")}
          <div><label>Unrestricted</label><input type="number" id="dh-qa-unr" class="f-inp" value="0" /></div>
          <div><label>In Quality Insp.</label><input type="number" id="dh-qa-qi" class="f-inp" value="0" /></div>
          <div><label>Blocked</label><input type="number" id="dh-qa-blk" class="f-inp" value="0" /></div>
          <div><button type="button" class="dh-btn dh-btn-primary" style="width:100%;" onclick="addDataHubQuickRow()">+ Add Stock</button></div>
        </div>
      `;
    } else if (id === "demand" || id === "price") {
      const planKey = ds.extraMeta?.planCol || "Dec Production plan";
      box.style.display = "block";
      box.innerHTML = `
        <div class="dh-qa-title">Quick Add ${escHtml(ds.title)} (Type Part # or Name — Linked to Master.xlsx)</div>
        <div class="dh-qa-grid">
          ${buildDhPartSearchWidget("Part # or Name")}
          <div><label>Product Name</label><input type="text" id="dh-qa-desc" class="f-inp" readonly placeholder="Auto" /></div>
          ${id === "demand"
            ? `<div><label>Mini Factory</label><input type="text" id="dh-qa-mf" class="f-inp" readonly placeholder="Auto" /></div>
               <div><label>${escHtml(planKey)}</label><input type="number" id="dh-qa-plan" class="f-inp" value="0" /></div>
               <div><label>Target 100%</label><input type="number" id="dh-qa-tgt" class="f-inp" value="0" /></div>`
            : `<div><label>Sales Price / Unit (INR)</label><input type="number" id="dh-qa-price" class="f-inp" value="0" step="0.01" /></div>`}
          <div><button type="button" class="dh-btn dh-btn-primary" style="width:100%;" onclick="addDataHubQuickRow()">+ Add Row</button></div>
        </div>
      `;
    } else if (id === "mp_mf1" || id === "mp_mf2" || id === "mp_mf3" || id === "mp_mc") {
      box.style.display = "block";
      box.innerHTML = `
        <div class="dh-qa-title">Add Employee or Attendance Date Column (Codes: 1, 2, 3 = Shift • A = Absent • WO = Weekly Off • L = Leave)</div>
        <div class="dh-qa-grid">
          <div><label>Emp. No.</label><input type="text" id="dh-qa-empno" class="f-inp" placeholder="E1099" /></div>
          <div><label>Employee Name</label><input type="text" id="dh-qa-empname" class="f-inp" placeholder="Full name" /></div>
          <div><label>Category</label><select id="dh-qa-empcat" class="f-inp"><option value="On-Roll">On-Roll</option><option value="Contract">Contract</option><option value="Trainee">Trainee</option><option value="Apprentice">Apprentice</option></select></div>
          <div><button type="button" class="dh-btn dh-btn-primary" style="width:100%;" onclick="addDataHubQuickRow()">+ Add Employee</button></div>
          <div><label>New Date Column</label><input type="date" id="dh-qa-newdate" class="f-inp" value="${escHtml(defDate)}" /></div>
          <div><button type="button" class="dh-btn" style="width:100%;" onclick="addDataHubDateCol()">+ Add Date Col</button></div>
        </div>
      `;
    } else {
      box.style.display = "none";
      box.innerHTML = "";
    }
  }

  function onDataHubQuickPartChange() {
    const matched = resolveDhQuickPart();
    applyDhMatchedPart(matched, false);
  }

  function addDataHubDateCol() {
    const inp = document.getElementById("dh-qa-newdate") as HTMLInputElement | null;
    const d = (inp?.value || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) {
      setDhStatus("err", "Select a valid date (YYYY-MM-DD) to add an attendance column.");
      return;
    }
    if (DATA_HUB_STATE.dateCols.includes(d)) {
      setDhStatus("info", `Date column ${d} already exists.`);
      return;
    }
    DATA_HUB_STATE.dateCols.push(d);
    DATA_HUB_STATE.dateCols.sort();
    DATA_HUB_STATE.dataset.columns.push({
      key: d,
      label: d.slice(5),
      type: "select",
      options: ["", "1", "2", "3", "A", "WO", "L", "HD", "CO"],
    });
    DATA_HUB_STATE.rows.forEach((r) => { if (r[d] === undefined) r[d] = ""; });
    DATA_HUB_STATE.dirty = true;
    updateDhDirtyHint();
    renderDataHubTable();
    setDhStatus("ok", `Added date column ${d}. Click Save Changes to persist.`);
  }

  function addDataHubQuickRow() {
    const ds = DATA_HUB_STATE.dataset;
    if (!ds || !DATA_HUB_STATE.canEdit) return;
    const getV = (id: string) => ((document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null)?.value || "").trim();
    const id = ds.id;

    if (id === "prod_plan") {
      const hit = resolveDhQuickPart();
      const date = getV("dh-qa-date");
      if (!date || !hit) {
        setDhStatus("err", "Please select Date and enter/match a valid Part # or Name from Master Data.");
        return;
      }
      const a = Number(getV("dh-qa-a")) || 0;
      const b = Number(getV("dh-qa-b")) || 0;
      const c = Number(getV("dh-qa-c")) || 0;
      DATA_HUB_STATE.rows.unshift({
        date, part: hit.part, name: hit.description, mf: hit.mf, line: hit.line,
        shift_a: a, shift_b: b, shift_c: c, plan_qty: a + b + c,
      });
    } else if (id === "mb51") {
      const hit = resolveDhQuickPart();
      const rawMat = getV("dh-qa-part-search");
      const part = hit?.part || rawMat;
      const date = getV("dh-qa-date");
      if (!part || !date) {
        setDhStatus("err", "Please select Posting Date and enter/match a Material # or Name.");
        return;
      }
      DATA_HUB_STATE.rows.unshift({
        "Posting Date": date,
        Material: part,
        "Material Description": hit?.description || getV("dh-qa-desc"),
        "Movement type": getV("dh-qa-mvt") || "101",
        "Quantity in UnE": Number(getV("dh-qa-qty")) || 0,
      });
    } else if (id === "mb52") {
      const hit = resolveDhQuickPart();
      const mat = hit?.part || getV("dh-qa-part-search");
      if (!mat) { setDhStatus("err", "Enter or match a Material code or name."); return; }
      DATA_HUB_STATE.rows.unshift({
        Material: mat,
        Unrestricted: Number(getV("dh-qa-unr")) || 0,
        "In Quality Insp.": Number(getV("dh-qa-qi")) || 0,
        Blocked: Number(getV("dh-qa-blk")) || 0,
      });
    } else if (id === "demand") {
      const hit = resolveDhQuickPart();
      if (!hit) { setDhStatus("err", "Enter/match a valid Part # or Name from Master Data."); return; }
      const planKey = ds.extraMeta?.planCol || "Dec Production plan";
      DATA_HUB_STATE.rows.unshift({
        "Part #": hit.part, Products: hit.description, "Mini Factory": hit.mf,
        [planKey]: Number(getV("dh-qa-plan")) || 0,
        "Target 100%": Number(getV("dh-qa-tgt")) || 0,
      });
    } else if (id === "price") {
      const hit = resolveDhQuickPart();
      if (!hit) { setDhStatus("err", "Enter/match a valid Part # or Name from Master Data."); return; }
      DATA_HUB_STATE.rows.unshift({
        "Part #": hit.part, "Product name": hit.description,
        "Sales price / Unit": Number(getV("dh-qa-price")) || 0,
      });
    } else if (id.startsWith("mp_")) {
      const empNo = getV("dh-qa-empno");
      const empName = getV("dh-qa-empname");
      if (!empNo || !empName) { setDhStatus("err", "Enter both Emp. No. and Employee Name."); return; }
      const row: Record<string, any> = {
        "S.No": DATA_HUB_STATE.rows.length + 1,
        "Emp. No.": empNo,
        "Employee Name": empName,
        Category: getV("dh-qa-empcat") || "On-Roll",
      };
      DATA_HUB_STATE.dateCols.forEach((d) => { row[d] = "1"; });
      DATA_HUB_STATE.rows.push(row);
    }

    DATA_HUB_STATE.dirty = true;
    updateDhDirtyHint();
    renderDataHubTable();
    setDhStatus("ok", "Row added to table. Click <strong>Save Changes</strong> to write to the database &amp; workbook.");
  }

  function addDataHubEmptyRow() {
    const ds = DATA_HUB_STATE.dataset;
    if (!ds || !DATA_HUB_STATE.canEdit) return;
    const obj: Record<string, any> = {};
    (ds.columns || []).forEach((c: any) => {
      if (c.type === "number" || c.type === "readonly") obj[c.key] = c.key === "Sr. No" || c.key === "S.No" ? DATA_HUB_STATE.rows.length + 1 : 0;
      else if (c.type === "date") obj[c.key] = STATE.selDate || `${STATE.periodYm}-01`;
      else if (c.type === "select" && c.options?.length) obj[c.key] = c.options[0];
      else obj[c.key] = "";
    });
    DATA_HUB_STATE.rows.unshift(obj);
    DATA_HUB_STATE.dirty = true;
    updateDhDirtyHint();
    renderDataHubTable();
  }

  function updateDataHubCell(rowIdx: number, key: string, value: string) {
    const row = DATA_HUB_STATE.rows[rowIdx];
    const ds = DATA_HUB_STATE.dataset;
    if (!row || !ds) return;
    const col = (ds.columns || []).find((c: any) => c.key === key);
    if (col?.type === "number") {
      row[key] = value === "" ? 0 : Number(value);
    } else {
      row[key] = value;
    }

    // Auto-fill from Part Master when user selects/changes a part lookup field
    if (col?.type === "part_lookup") {
      const hit = (ds.masterParts || []).find((p: any) => p.part === value);
      if (hit) {
        if (ds.id === "prod_plan") { row.name = hit.description; row.mf = hit.mf; row.line = hit.line; }
        if (ds.id === "demand") { row.Products = hit.description; row["Mini Factory"] = hit.mf; }
        if (ds.id === "price") { row["Product name"] = hit.description; }
        if (ds.id === "mb51") { row["Material Description"] = hit.description; }
        if (ds.id === "crm") { row.Description = hit.description; }
      }
      renderDataHubTable();
    }

    if (ds.id === "prod_plan" && (key === "shift_a" || key === "shift_b" || key === "shift_c")) {
      row.plan_qty = (Number(row.shift_a) || 0) + (Number(row.shift_b) || 0) + (Number(row.shift_c) || 0);
      const totEl = document.getElementById(`dh-tot-${rowIdx}`);
      if (totEl) totEl.textContent = String(row.plan_qty);
    }

    DATA_HUB_STATE.dirty = true;
    updateDhDirtyHint();
  }

  function deleteDataHubRow(rowIdx: number) {
    if (!DATA_HUB_STATE.canEdit) return;
    DATA_HUB_STATE.rows.splice(rowIdx, 1);
    DATA_HUB_STATE.dirty = true;
    updateDhDirtyHint();
    renderDataHubTable();
  }

  function clearDataHubFilters() {
    const s = document.getElementById("dh-search-inp") as HTMLInputElement | null;
    const d = document.getElementById("dh-date-filter") as HTMLInputElement | null;
    if (s) s.value = "";
    if (d) d.value = "";
    renderDataHubTable();
  }

  function renderDataHubTable() {
    const thead = document.getElementById("dh-thead");
    const tbody = document.getElementById("dh-tbody");
    const ftr = document.getElementById("dh-table-footer");
    const ds = DATA_HUB_STATE.dataset;
    if (!thead || !tbody || !ds) return;

    const cols: any[] = ds.columns || [];
    const canEdit = DATA_HUB_STATE.canEdit;
    const q = ((document.getElementById("dh-search-inp") as HTMLInputElement | null)?.value || "").trim().toLowerCase();
    const dtF = ((document.getElementById("dh-date-filter") as HTMLInputElement | null)?.value || "").trim();

    thead.innerHTML = `<tr>
      <th style="width:36px;">#</th>
      ${cols.map((c) => `<th>${escHtml(c.label)}</th>`).join("")}
      ${canEdit ? `<th style="width:52px;text-align:center;">Del</th>` : ""}
    </tr>`;

    const indexed = DATA_HUB_STATE.rows
      .map((row, idx) => ({ row, idx }))
      .filter(({ row }) => {
        if (dtF) {
          const dVal = String(row.date || row["Posting Date"] || row.Date || "");
          if (dVal !== dtF) return false;
        }
        if (q) {
          const hay = Object.values(row).map((v) => String(v ?? "")).join(" ").toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

    const capped = indexed.slice(0, 250);
    if (!capped.length) {
      tbody.innerHTML = `<tr><td colspan="${cols.length + (canEdit ? 2 : 1)}" style="text-align:center;padding:18px;color:var(--text-muted);">No rows found. Use <strong>+ Add Row</strong>, the quick-add form above, or upload an Excel file.</td></tr>`;
    } else {
      const partList: any[] = ds.masterParts || [];
      tbody.innerHTML = capped.map(({ row, idx }, displayIdx) => {
        const tds = cols.map((c) => {
          const val = row[c.key] ?? "";
          const safeKey = String(c.key).replace(/'/g, "\\'");
          if (c.type === "readonly") {
            return `<td class="dh-cell-num"><span class="dh-cell-ro" id="dh-tot-${idx}">${escHtml(String(val))}</span></td>`;
          }
          if (c.type === "select") {
            const opts = (c.options || []).map((o: string) => `<option value="${escHtml(o)}" ${String(val) === String(o) ? "selected" : ""}>${escHtml(o || "--")}</option>`).join("");
            return `<td><select class="dh-cell-inp" ${canEdit ? "" : "disabled"} onchange="updateDataHubCell(${idx}, '${safeKey}', this.value)">${opts}</select></td>`;
          }
          if (c.type === "part_lookup") {
            const opts = [`<option value="">Select...</option>`, ...partList.map((p) => `<option value="${escHtml(p.part)}" ${String(val) === String(p.part) ? "selected" : ""}>${escHtml(p.part)}</option>`)].join("");
            const hasCurrent = !val || partList.some((p) => String(p.part) === String(val));
            return `<td><select class="dh-cell-inp" ${canEdit ? "" : "disabled"} onchange="updateDataHubCell(${idx}, '${safeKey}', this.value)">${!hasCurrent ? `<option value="${escHtml(String(val))}" selected>${escHtml(String(val))}</option>` : ""}${opts}</select></td>`;
          }
          const inpType = c.type === "number" ? "number" : (c.type === "date" ? "date" : "text");
          const numCls = c.type === "number" ? "dh-cell-num" : "";
          return `<td><input type="${inpType}" class="dh-cell-inp ${numCls}" value="${escHtml(String(val))}" ${canEdit ? "" : "disabled"} onchange="updateDataHubCell(${idx}, '${safeKey}', this.value)" /></td>`;
        }).join("");
        return `<tr>
          <td style="text-align:center;color:var(--text-muted);font-size:10px;">${displayIdx + 1}</td>
          ${tds}
          ${canEdit ? `<td style="text-align:center;"><button type="button" class="dh-del-btn" onclick="deleteDataHubRow(${idx})" title="Delete row">✕</button></td>` : ""}
        </tr>`;
      }).join("");
    }

    if (ftr) {
      ftr.innerHTML = `<span>Showing ${capped.length} of ${indexed.length} filtered row(s) (${DATA_HUB_STATE.rows.length} total)</span><span>${ds.frequencyLabel}${DATA_HUB_STATE.dirty ? " • Unsaved changes" : ""}</span>`;
    }
  }

  async function saveDataHubDataset() {
    const ds = DATA_HUB_STATE.dataset;
    if (!ds || !DATA_HUB_STATE.canEdit) return;
    setDhStatus("info", `Saving ${escHtml(ds.title)}...`);
    try {
      const res = await apiFetch("/api/data-hub/dataset/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          period: STATE.periodYm,
          id: ds.id,
          sheet: DATA_HUB_STATE.activeSheet || undefined,
          dateCols: DATA_HUB_STATE.dateCols.length ? DATA_HUB_STATE.dateCols : undefined,
          mode: "replace",
          rows: DATA_HUB_STATE.rows,
        }),
      });
      const j = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
      if (!res.ok || !j.ok) {
        setDhStatus("err", escHtml(j.error || "Failed to save dataset."));
        return;
      }
      DATA_HUB_STATE.dataset = j.dataset;
      DATA_HUB_STATE.rows = Array.isArray(j.dataset.rows) ? j.dataset.rows.map((r: any) => ({ ...r })) : [];
      DATA_HUB_STATE.dirty = false;
      updateDhDirtyHint();
      if (j.catalog) DATA_HUB_STATE.catalog = j.catalog;
      renderDataHubCatalogGrid();
      renderDataHubTable();
      if (j.payload) {
        DATA = j.payload;
        DEV_LIST = DATA.deviations || [];
        TODAY_ESC_LIST = DATA.today_escalations || [];
        renderAll();
      }
      const rrNote = j.crm_rollover?.decision_note ? ` • CRM Auto-Rollover: ${escHtml(j.crm_rollover.decision_note)}` : "";
      setDhStatus("ok", `✔ Saved ${j.saved_count} row(s) to <strong>${escHtml(ds.fileName)}</strong> and refreshed dashboard calculations.${rrNote}`);
    } catch (e: any) {
      setDhStatus("err", escHtml(e?.message || "Connection error while saving."));
    }
  }

  async function downloadDataHubTemplate() {
    const ds = DATA_HUB_STATE.dataset;
    if (!ds) return;
    try {
      const res = await apiFetch(`/api/data-hub/template?period=${encodeURIComponent(STATE.periodYm)}&id=${encodeURIComponent(ds.id)}`);
      if (!res.ok) {
        setDhStatus("err", `Could not download template (HTTP ${res.status}).`);
        return;
      }
      const blob = await res.blob();
      const disp = res.headers.get("Content-Disposition") || "";
      const fnMatch = disp.match(/filename="([^"]+)"/);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = fnMatch ? fnMatch[1] : `${ds.id}_Template.xlsx`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (e: any) {
      setDhStatus("err", escHtml(e?.message || "Template download failed."));
    }
  }

  function triggerDataHubUpload() {
    if (!DATA_HUB_STATE.canEdit) return;
    const inp = document.getElementById("inp-dh-upload") as HTMLInputElement | null;
    if (inp) {
      inp.value = "";
      inp.click();
    }
  }

  async function handleDataHubFileUpload(fileList: FileList | null) {
    const ds = DATA_HUB_STATE.dataset;
    if (!ds || !DATA_HUB_STATE.canEdit || !fileList || fileList.length === 0) return;
    const file = fileList[0];
    setDhStatus("info", `Uploading ${escHtml(file.name)} to ${escHtml(ds.title)}...`);
    const fd = new FormData();
    fd.append("period", STATE.periodYm);
    fd.append("id", ds.id);
    fd.append("file", file);
    try {
      const res = await apiFetch("/api/data-hub/upload", { method: "POST", body: fd });
      const j = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
      if (!res.ok || !j.ok) {
        setDhStatus("err", escHtml(j.error || "Excel upload failed."));
        return;
      }
      DATA_HUB_STATE.dataset = j.dataset;
      DATA_HUB_STATE.rows = Array.isArray(j.dataset.rows) ? j.dataset.rows.map((r: any) => ({ ...r })) : [];
      DATA_HUB_STATE.activeSheet = j.dataset.activeSheet || "";
      DATA_HUB_STATE.dateCols = Array.isArray(j.dataset.extraMeta?.dateCols) ? [...j.dataset.extraMeta.dateCols] : [];
      DATA_HUB_STATE.dirty = false;
      updateDhDirtyHint();
      if (j.catalog) DATA_HUB_STATE.catalog = j.catalog;
      renderDataHubCatalogGrid();
      renderDataHubQuickAdd();
      renderDataHubTable();
      if (j.payload) {
        DATA = j.payload;
        DEV_LIST = DATA.deviations || [];
        TODAY_ESC_LIST = DATA.today_escalations || [];
        renderAll();
      }
      const rrNote = j.crm_rollover?.decision_note ? ` • CRM Auto-Rollover: ${escHtml(j.crm_rollover.decision_note)}` : "";
      setDhStatus("ok", `✔ Uploaded <strong>${escHtml(j.file_name)}</strong> (${DATA_HUB_STATE.rows.length} rows loaded) and refreshed dashboard.${rrNote}`);
    } catch (e: any) {
      setDhStatus("err", escHtml(e?.message || "Upload error."));
    }
  }

  document.addEventListener("click", (e: any) => {
    if (!e.target?.closest?.(".dh-part-ac")) {
      closeDhPartSuggestions();
    }
    if (!STATE.redHighlighter) return;
    const tr = e.target.closest("tbody tr");
    if (tr && !e.target.closest("button") && !e.target.closest("input")) {
      tr.classList.toggle("hl-red-row");
    }
  });

  document.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      closeTablePopout();
      close4MModal();
      closeTodayEscModal();
      closeInputFolderModal();
      exitDailyReportPresentMode();
      exitShiftReportPresentMode();
    }
  });

  window.addEventListener("resize", () => {
    if (CURRENT_USER?.role !== "TEAM_LEADER") {
      drawProductionComboChart();
      renderDailyExecutiveUpdate();
      renderManpowerTab();
      if (STATE.activeTab === "shift-report" && getViewAccess(CURRENT_USER, "shift-report") !== "N") {
        renderShiftReportTab();
      }
    }
  });

  await initAuthGate(true);
}
