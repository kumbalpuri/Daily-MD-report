import { useEffect, useRef } from "react";
import { bootDashboardEngine } from "./dashboardEngine";

const DASHBOARD_MARKUP = `
  <!-- 0. ROLE-BASED LOGIN OVERLAY -->
  <div id="auth-overlay" class="auth-overlay">
    <div class="auth-card" style="max-width:420px;">
      <div class="auth-card-hdr">
        <div class="auth-card-title">Executive Production MIS</div>
        <div class="auth-card-sub" id="auth-card-sub-lbl">Select your user account to continue</div>
      </div>
      <div class="auth-card-body">
        <div id="auth-err-banner" class="role-status-banner"></div>

        <!-- FIRST-RUN OPERATION HEAD SETUP FORM (only shown when password auth is explicitly enabled & uninitialized) -->
        <form id="form-auth-bootstrap" style="display:none;flex-direction:column;gap:10px;" onsubmit="submitFirstRunBootstrap(event)">
          <div style="font-size:11px;font-weight:700;color:var(--blue);background:rgba(37,99,235,0.08);border:1px solid rgba(37,99,235,0.3);border-radius:6px;padding:8px 10px;">
            First-Run Setup: Create the initial Operation Head account.
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <div>
              <label class="f-lbl">Operation Head Username *</label>
              <input type="text" id="boot-username" class="f-inp" value="op_head" required autocomplete="username" />
            </div>
            <div>
              <label class="f-lbl">Full Name *</label>
              <input type="text" id="boot-fullname" class="f-inp" value="Operation Head" required />
            </div>
          </div>
          <div>
            <label class="f-lbl">Operation Head Password (min 6 chars) *</label>
            <input type="password" id="boot-password" class="f-inp" placeholder="Choose a strong password..." required minlength="6" autocomplete="new-password" />
          </div>
          <div style="background:var(--bg-card);border:1px solid var(--border);border-radius:6px;padding:9px 10px;display:flex;flex-direction:column;gap:7px;">
            <label style="display:flex;align-items:center;gap:7px;font-size:11px;font-weight:700;cursor:pointer;">
              <input type="checkbox" id="boot-seed-roles" checked onchange="toggleBootDirPassBox()" />
              <span>Also create dedicated Plant Role Accounts</span>
            </label>
            <div id="boot-dir-pass-wrap">
              <label class="f-lbl">Initial Password for Created Plant Role Accounts (min 6 chars) *</label>
              <input type="password" id="boot-dir-password" class="f-inp" placeholder="Set initial password for plant role accounts..." minlength="6" autocomplete="new-password" />
            </div>
          </div>
          <button type="submit" class="btn-save" style="padding:9px 14px;font-size:12px;">Initialize Portal &amp; Sign In</button>
        </form>

        <!-- LOGIN FORM (PASSWORDLESS DROPDOWN BY DEFAULT) -->
        <form id="form-auth-login" style="display:flex;flex-direction:column;gap:12px;" onsubmit="submitCredentialLogin(event)">
          <div id="login-user-select-wrap">
            <label class="f-lbl" for="login-user-select">Select User</label>
            <select id="login-user-select" class="f-inp" onchange="onLoginUserSelectChange()">
              <option value="">Loading users...</option>
            </select>
          </div>
          <div id="login-shift-wrap" style="display:none;">
            <label class="f-lbl" for="login-shift-select">Select Shift</label>
            <select id="login-shift-select" class="f-inp">
              <option value="A">Shift A</option>
              <option value="B">Shift B</option>
              <option value="C">Shift C</option>
            </select>
          </div>
          <div id="login-username-wrap" style="display:none;">
            <label class="f-lbl" for="login-username">Username</label>
            <input type="text" id="login-username" class="f-inp" placeholder="Enter username" autocomplete="username" />
          </div>
          <div id="login-password-wrap" style="display:none;">
            <label class="f-lbl" for="login-password">Password</label>
            <input type="password" id="login-password" class="f-inp" placeholder="Enter your password" autocomplete="current-password" />
          </div>
          <button type="submit" class="btn-save" style="padding:10px 14px;font-size:12px;background:var(--blue);">Sign In</button>
        </form>
      </div>
    </div>
  </div>

  <!-- 1. UNIFIED LEFT-HAND SIDEBAR APP SHELL -->
  <div class="app-shell" id="app-shell">
    <div class="sidebar-backdrop" onclick="closeMobileSidebar()"></div>

    <aside class="app-sidebar" id="app-sidebar">
      <div class="sidebar-header">
        <div class="brand-box">
          <span class="brand-badge" id="hdr-role-badge">EXECUTIVE</span>
          <div style="min-width:0;">
            <div class="brand-title">Production MIS</div>
            <div class="brand-sub">Executive Summary II &amp; RMPM</div>
          </div>
        </div>
        <button type="button" class="sidebar-toggle-btn" onclick="toggleSidebar()" title="Collapse Sidebar" aria-label="Collapse Sidebar">‹</button>
      </div>

      <div class="sidebar-user-card" id="user-identity-pill" style="display:none;">
        <div class="sidebar-user-top">
          <span class="sidebar-user-name" id="hdr-user-name">--</span>
          <button type="button" class="btn-signout" onclick="signOutCurrentUser()" title="Sign Out / Switch User">Sign Out</button>
        </div>
        <div class="sidebar-user-meta">
          <span class="user-scope-tag" id="hdr-user-scope">--</span>
        </div>
      </div>

      <div class="sidebar-scroll">
        <div class="sidebar-group">
          <div class="sidebar-group-lbl">Navigation</div>
          <nav class="nav-tabs" id="main-nav-tabs" aria-label="Main navigation">
            <button type="button" class="tab-btn active" data-tab="daily-exec" onclick="switchTab('daily-exec', this)">1. Daily Executive Update</button>
            <button type="button" class="tab-btn" data-tab="exec2" onclick="switchTab('exec2', this)">2. Executive Summary II</button>
            <button type="button" class="tab-btn" data-tab="parts" onclick="switchTab('parts', this)">3. Product Plan vs Actual</button>
            <button type="button" class="tab-btn" data-tab="4m" onclick="switchTab('4m', this)">4. 4M &amp; Escalation Register</button>
            <button type="button" class="tab-btn" data-tab="rmpm" onclick="switchTab('rmpm', this)">5. RMPM Monitoring</button>
            <div class="inline-subtabs" id="rmpm-inline-subtabs">
              <button type="button" class="subtab-btn active" id="btn-sub-crit" onclick="switchRMPMSubtab('crit', this)">4A. Critical RMPM</button>
              <button type="button" class="subtab-btn" id="btn-sub-other" onclick="switchRMPMSubtab('other', this)">4B. Other, Solean &amp; Hyundai</button>
            </div>
            <button type="button" class="tab-btn" data-tab="crm" onclick="switchTab('crm', this)">6. CRM Weekly Rollover</button>
            <button type="button" class="tab-btn" data-tab="manpower" onclick="switchTab('manpower', this)">7. Manpower &amp; Absenteeism</button>
            <button type="button" class="tab-btn" data-tab="missing-price" id="btn-tab-missing-price" onclick="switchTab('missing-price', this)">8. Missing Price Exception</button>
            <button type="button" class="tab-btn" data-tab="daily-report" id="btn-tab-daily-report" onclick="switchTab('daily-report', this)">9. Daily Report &amp; Morning Plan</button>
            <button type="button" class="tab-btn" data-tab="shift-report" id="btn-tab-shift-report" onclick="switchTab('shift-report', this)">10. Shift Plan vs Actual</button>
            <button type="button" class="tab-btn" data-tab="team-leader" onclick="switchTab('team-leader', this)">11. Team Leader Shift Entry</button>
            <button type="button" class="tab-btn" data-tab="workflow" id="btn-tab-workflow" onclick="switchTab('workflow', this)">12. Approval &amp; Escalation Hub</button>
            <button type="button" class="tab-btn" data-tab="users" id="btn-tab-users" onclick="switchTab('users', this)">13. Users &amp; Roles</button>
            <button type="button" class="tab-btn" data-tab="data-hub" id="btn-tab-data-hub" onclick="switchTab('data-hub', this)">14. Data Entry &amp; Uploads</button>
          </nav>
        </div>

        <div class="sidebar-divider"></div>

        <div class="sidebar-group">
          <div class="sidebar-group-lbl">Data &amp; Tools</div>
          <div class="sidebar-actions-stack">
            <button type="button" class="tool-btn folder-btn exec-only-ctrl" id="btn-top-input-folder" onclick="openInputFolderModal()" title="Upload Input Folder &amp; Navigate Monthly Databases">Input Folder &amp; Monthly DB</button>
            <button type="button" class="tool-btn snap-btn exec-only-ctrl ppt-snap-ctrl" onclick="downloadActiveSnapshot()" title="Download High-Res Executive PNG for MD">MD Snapshot</button>
            <div class="sidebar-actions-grid">
              <button type="button" class="tool-btn exec-only-ctrl" id="btn-kpi-toggle" onclick="toggleKPIRibbon()">Show KPIs</button>
              <button type="button" class="tool-btn exec-only-ctrl" onclick="resetFilters()" title="Reset Filters">Reset</button>
              <button type="button" class="tool-btn drill-btn exec-only-ctrl" onclick="drillDownAction()" title="Drill Down">↓ Drill Down</button>
              <button type="button" class="tool-btn drill-btn exec-only-ctrl" onclick="drillUpAction()" title="Drill Up">↑ Drill Up</button>
              <button type="button" class="tool-btn exec-only-ctrl" onclick="collapseExpandAllPanels(true)" title="Collapse All">Collapse ▲</button>
              <button type="button" class="tool-btn exec-only-ctrl" onclick="collapseExpandAllPanels(false)" title="Expand All">Expand ▼</button>
              <button type="button" class="tool-btn exec-only-ctrl" id="btn-hl" onclick="toggleRedHighlighter()" title="Red Row Highlighter">Highlight</button>
              <button type="button" class="tool-btn" id="btn-theme" onclick="toggleTheme()" title="Toggle Theme">Theme</button>
            </div>
          </div>
        </div>
      </div>
    </aside>

    <div class="app-main">
      <header class="app-content-bar">
        <div class="app-content-bar-left">
          <button type="button" class="sidebar-toggle-btn" onclick="toggleSidebar()" title="Toggle Navigation Sidebar" aria-label="Toggle Navigation Sidebar">☰</button>
          <div style="min-width:0;">
            <div class="active-view-title" id="active-view-title">Daily Executive Update</div>
            <div class="brand-sub" id="hdr-sub-meta">Loading Production Plan, Demand, Actuals &amp; RMPM...</div>
          </div>
        </div>
        <div class="app-content-bar-right">
          <button type="button" class="tool-btn exec-only-ctrl" onclick="toggleTheme()" title="Toggle Light / Dark Mode">◐ Theme</button>
          <button type="button" class="tool-btn snap-btn exec-only-ctrl ppt-snap-ctrl" onclick="downloadActiveSnapshot()" title="Download High-Res Executive PNG for MD">MD Snapshot</button>
        </div>
      </header>

      <!-- PERSISTENT TOP FILTERS & PERIOD BAR (visible across all views without opening sidebar) -->
      <div class="top-filters-bar exec-only-ctrl" id="top-filters-bar">
        <div class="tfb-item">
          <label class="ctrl-lbl" for="sel-db-year">Year</label>
          <select id="sel-db-year" class="slicer" style="min-width:68px;" onchange="onDbYearChange(this.value)"></select>
        </div>
        <div class="tfb-item">
          <label class="ctrl-lbl" for="sel-db-month">Month</label>
          <select id="sel-db-month" class="slicer" style="min-width:118px;" onchange="onDbPeriodChange(this.value)"></select>
        </div>
        <div class="tfb-item">
          <label class="ctrl-lbl" for="sel-top-date">Report Date</label>
          <select id="sel-top-date" class="slicer" style="min-width:146px;" onchange="onTopDateChange(this.value)"></select>
        </div>

        <div class="tfb-range-group" id="date-range-box">
          <div class="tfb-item">
            <label for="inp-range-start">Start</label>
            <input type="date" id="inp-range-start" class="date-range-input" onchange="onDateRangeChange()" />
          </div>
          <div class="tfb-item">
            <label for="inp-range-end">End</label>
            <input type="date" id="inp-range-end" class="date-range-input" onchange="onDateRangeChange()" />
          </div>
          <div class="tfb-presets">
            <button type="button" class="range-preset-btn active" id="btn-rng-mtd" onclick="setDateRangePreset('MTD')">MTD</button>
            <button type="button" class="range-preset-btn" id="btn-rng-l7d" onclick="setDateRangePreset('L7D')">L7D</button>
            <button type="button" class="range-preset-btn" id="btn-rng-l14d" onclick="setDateRangePreset('L14D')">L14D</button>
            <button type="button" class="range-preset-btn" id="btn-rng-all" onclick="setDateRangePreset('ALL')">All</button>
          </div>
          <span class="tfb-range-badge" id="date-range-badge">MTD</span>
        </div>

        <div class="tfb-item">
          <label class="ctrl-lbl" for="sel-mf">Mini Factory</label>
          <select id="sel-mf" class="slicer" style="min-width:86px;" onchange="onFilterChange()">
            <option value="ALL">All MF</option>
          </select>
        </div>
        <div class="tfb-item">
          <label class="ctrl-lbl" for="sel-line">Line</label>
          <select id="sel-line" class="slicer" style="min-width:104px;" onchange="onFilterChange()">
            <option value="ALL">All Lines</option>
          </select>
        </div>
        <div class="tfb-item">
          <label class="ctrl-lbl" for="sel-plan-mode">Plan Mode</label>
          <select id="sel-plan-mode" class="slicer" style="min-width:128px;" onchange="onFilterChange()">
            <option value="BOTH">Both (Prod + Prorata)</option>
            <option value="PROD">Production Plan</option>
            <option value="PRORATA">Prorata Plan</option>
          </select>
        </div>
        <div class="tfb-item">
          <label class="ctrl-lbl" for="sel-target-src">Target Src</label>
          <select id="sel-target-src" class="slicer" style="min-width:116px;" onchange="onFilterChange()" title="Reference sheet for Production Plan vs Actual (Production Plan.xlsx)">
            <option value="SHEET" selected>Prod Plan Sheet</option>
            <option value="AUTO">Auto (Prod Plan)</option>
            <option value="CRM">CRM Rollover Only</option>
          </select>
        </div>
        <div class="tfb-item">
          <label class="ctrl-lbl" for="sel-scale">Scale</label>
          <select id="sel-scale" class="slicer" style="min-width:74px;" onchange="onFilterChange()">
            <option value="M">mINR</option>
            <option value="L">₹ Lakhs</option>
            <option value="CR">₹ Cr</option>
            <option value="RAW">Exact</option>
          </select>
        </div>
        <div class="tfb-actions">
          <button type="button" class="btn-xs" onclick="resetFilters()" title="Reset all filters to default (Yesterday)">↺ Reset</button>
        </div>
      </div>


  <!-- 2. 6-CARD EXECUTIVE KPI RIBBON -->
  <section class="kpi-ribbon hidden-kpi" id="kpi-ribbon-box">
    <div class="kpi-card">
      <div class="kpi-head"><span>1. Selected Date Plan</span><span class="pill blue" id="kpi-sel-date-pill">--</span></div>
      <div class="kpi-main" id="kpi-day-plan-qty">--</div>
      <div class="kpi-sub"><span>Date Plan Value:</span><strong id="kpi-day-plan-val">--</strong></div>
    </div>

    <div class="kpi-card green">
      <div class="kpi-head"><span>2. Selected Date Actual</span><span class="pill green" id="kpi-day-ach-pill">--% Date Ach</span></div>
      <div class="kpi-main" id="kpi-day-act-qty">--</div>
      <div class="kpi-sub"><span>Date Actual Value:</span><strong id="kpi-day-act-val">--</strong></div>
    </div>

    <div class="kpi-card">
      <div class="kpi-head"><span>3. Cumm. Production Plan</span><span class="pill blue">Prod Plan TD</span></div>
      <div class="kpi-main" id="kpi-cumm-plan-qty">--</div>
      <div class="kpi-sub"><span>Cumm. Plan Value:</span><strong id="kpi-cumm-plan-val">--</strong></div>
    </div>

    <div class="kpi-card cyan">
      <div class="kpi-head"><span>4. Cumm. Actual Production</span><span class="pill cyan" id="kpi-cumm-ach-pill">--% Cumm Ach</span></div>
      <div class="kpi-main" id="kpi-cumm-act-qty">--</div>
      <div class="kpi-sub"><span>Cumm. Actual Value:</span><strong id="kpi-cumm-act-val">--</strong></div>
    </div>

    <div class="kpi-card purple">
      <div class="kpi-head"><span>5. Prorata Plan (Demand)</span><span class="pill purple" id="kpi-prorata-pill">--% Elapsed</span></div>
      <div class="kpi-main" id="kpi-prorata-qty">--</div>
      <div class="kpi-sub"><span>Total Month Plan:</span><strong id="kpi-month-plan-qty">--</strong></div>
    </div>

    <div class="kpi-card amber">
      <div class="kpi-head"><span>6. Current Rate vs Asking Rate</span><span class="pill amber">Demand Pace</span></div>
      <div class="kpi-main" id="kpi-rates-qty">--</div>
      <div class="kpi-sub"><span>Rate Value /d:</span><strong id="kpi-rates-val">--</strong></div>
    </div>
  </section>

  <!-- 3. MAIN WORKSPACE -->
  <main class="workspace">

    <!-- ================= TAB 2: EXECUTIVE SUMMARY II ================= -->
    <div id="view-exec2" class="view-pane">
      <div class="panel" id="pnl-prod-combo-chart">
        <div class="panel-header">
          <div class="panel-title-wrap" onclick="togglePanel('pnl-prod-combo-chart')">
            <span class="collapse-icon">▾</span>
            <span class="panel-title">Production Trend: Cumulative Plan &amp; Actual (Lines) vs Straight-Line Daily Plan &amp; Daily Actual (Bar)</span>
          </div>
          <div class="panel-tools">
            <span class="ctrl-lbl">Series View:</span>
            <button class="btn-xs active" id="btn-ser-both" onclick="setGraphSeries('BOTH')">Both (Lines + Daily)</button>
            <button class="btn-xs" id="btn-ser-cumm" onclick="setGraphSeries('CUMM')">Cumulative (Lines)</button>
            <button class="btn-xs" id="btn-ser-daily" onclick="setGraphSeries('DAILY')">Daily (Line + Bar)</button>

            <span class="ctrl-lbl" style="margin-left:5px;">Basis:</span>
            <button class="btn-xs active" id="btn-g-val" onclick="setGraphUnit('VAL')">Value (Price.xlsx)</button>
            <button class="btn-xs" id="btn-g-qty" onclick="setGraphUnit('QTY')">Quantity (Nos)</button>

            <span class="ctrl-lbl" style="margin-left:5px;">Plan Source:</span>
            <select id="sel-graph-plan" class="slicer" onchange="drawProductionComboChart()">
              <option value="DEMAND_PRORATA">Prorata Plan (Demand.xlsx)</option>
              <option value="PROD_PLAN">Production Plan (MF1+MF2+MF3)</option>
            </select>
            <button type="button" class="btn-popout btn-graph-pop" onclick="openChartPopout('chart-prod-combo', 'Production Trend — Plan vs Actual')">⤢ Popout Graph</button>
          </div>
        </div>
        <div class="panel-body">
          <div id="chart-prod-combo" class="combo-chart-box"></div>
        </div>
      </div>

      <div class="dual-half-grid" id="dual-half-wrapper">
        <div class="half-column" id="half-qty-col">
          <div class="half-banner qty-banner">
            <span>PART A — QUANTITY SUMMARY (Nos)</span>
            <span style="font-size:10px;opacity:0.9;">All Mini Factories (Machining Prorata = Prod Plan)</span>
          </div>

          <div class="panel" id="pnl-qty-matrix">
            <div class="panel-header">
              <div class="panel-title-wrap" onclick="togglePanel('pnl-qty-matrix')">
                <span class="collapse-icon">▾</span>
                <span class="panel-title">Mini Factory Production Matrix — Quantity (Nos)</span>
              </div>
              <div class="panel-tools">
                <input type="text" id="inp-qty-search" class="search-inp" placeholder="Filter MF..." oninput="renderAll()" />
                <button class="btn-popout" onclick="openTablePopout('tbl-exec-qty', 'Mini Factory Production Matrix — Quantity (Nos)')">⤢ Popout</button>
                <button class="btn-xs" onclick="exportTableCSV('tbl-exec-qty', 'Executive_Summary_II_Quantity.csv')">CSV</button>
              </div>
            </div>
            <div class="panel-body">
              <div class="table-wrap">
                <table class="data-grid" id="tbl-exec-qty">
                  <thead id="th-exec-qty"></thead>
                  <tbody id="tb-exec-qty"></tbody>
                  <tfoot id="tf-exec-qty"></tfoot>
                </table>
              </div>
            </div>
          </div>
        </div>

        <div class="half-column" id="half-val-col">
          <div class="half-banner val-banner">
            <span>PART B — VALUE SUMMARY (INR from Price.xlsx)</span>
            <span style="font-size:10px;opacity:0.9;">FG Mini Factories (Excl. Machining)</span>
          </div>

          <div class="panel" id="pnl-val-matrix">
            <div class="panel-header">
              <div class="panel-title-wrap" onclick="togglePanel('pnl-val-matrix')">
                <span class="collapse-icon">▾</span>
                <span class="panel-title">Mini Factory Production Matrix — Value (Price.xlsx)</span>
              </div>
              <div class="panel-tools">
                <button class="btn-popout" onclick="openTablePopout('tbl-exec-val', 'Mini Factory Production Matrix — Value (Price.xlsx)')">⤢ Popout</button>
                <button class="btn-xs" onclick="exportTableCSV('tbl-exec-val', 'Executive_Summary_II_Value.csv')">CSV</button>
              </div>
            </div>
            <div class="panel-body">
              <div class="table-wrap">
                <table class="data-grid" id="tbl-exec-val">
                  <thead id="th-exec-val"></thead>
                  <tbody id="tb-exec-val"></tbody>
                  <tfoot id="tf-exec-val"></tfoot>
                </table>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="panel" id="pnl-exec2-4m">
        <div class="panel-header">
          <div class="panel-title-wrap" onclick="togglePanel('pnl-exec2-4m')">
            <span class="collapse-icon">▾</span>
            <span class="panel-title">Mini Factory 4M Deviation, Root Cause, Escalation &amp; Recoverability Remarks</span>
          </div>
          <div class="panel-tools">
            <span class="ctrl-lbl">Status:</span>
            <select id="sel-exec2-4m-status" class="slicer" onchange="set4MStatusFilter(this.value)" title="Filter 4M Issues by Open / Closed / All">
              <option value="OPEN" selected>Open Issues</option>
              <option value="CLOSED">Closed Issues</option>
              <option value="ALL">All (Open + Closed)</option>
            </select>
            <button class="btn-popout" onclick="openTablePopout('tbl-exec-4m-strip', 'Mini Factory 4M Deviation, Escalation & Recoverability')">⤢ Popout</button>
            <button class="btn-xs drill-btn" onclick="drillDownAction()">⬇ Drill Down to Products</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="table-wrap" style="max-height:320px;">
            <table class="data-grid" id="tbl-exec-4m-strip">
              <thead>
                <tr>
                  <th>Mini Factory</th>
                  <th class="num">Day Delta (Qty)</th>
                  <th class="num">Cumm Delta (Qty)</th>
                  <th class="num">Cumm Delta Val</th>
                  <th class="center">4M Category</th>
                  <th>Issues (Root Cause)</th>
                  <th>Action Taken</th>
                  <th>Responsible</th>
                  <th>Target Date</th>
                  <th class="center">Recoverable?</th>
                  <th class="center">Escalation</th>
                  <th class="center">Input / Edit</th>
                </tr>
              </thead>
              <tbody id="tb-exec-4m-strip"></tbody>
            </table>
          </div>
        </div>
      </div>
    </div>

    <!-- ================= TAB 3: PRODUCT-WISE DAY & CUMULATIVE PLAN VS ACTUAL ================= -->
    <div id="view-parts" class="view-pane">
      <div class="panel" id="pnl-parts-main">
        <div class="panel-header">
          <div class="panel-title-wrap" onclick="togglePanel('pnl-parts-main')">
            <span class="collapse-icon">▾</span>
            <span class="panel-title" id="parts-hdr-title">Product-Wise Day &amp; Cumulative Plan vs Actual (Quantity &amp; Price.xlsx Value)</span>
          </div>
          <div class="panel-tools" style="position:relative;">
            <button class="btn-xs drill-btn" onclick="drillUpAction()">⬆ Drill Up</button>
            <button class="btn-xs active" id="flt-day-act" onclick="setPartStatusFilter('DAY_ACT', this)" title="Show products where Selected Date Plan > 1 or Actual > 1">Selected Day Active (&gt;1)</button>
            <button class="btn-xs" id="flt-mtd" onclick="setPartStatusFilter('MTD', this)" title="Show products where Cumulative Plan > 1 or Cumulative Actual > 1">MTD Active (&gt;1)</button>
            <button class="btn-xs" id="flt-all" onclick="setPartStatusFilter('ALL', this)">All Products</button>
            <button class="btn-xs" id="flt-gap" onclick="setPartStatusFilter('GAP', this)">Lagging (Delta &lt; 0)</button>
            <button class="btn-xs" id="flt-4m" onclick="setPartStatusFilter('LOGGED', this)">Has 4M Issue</button>
            <select id="sel-part-delta-sort" class="slicer" onchange="onPartDeltaSortChange(this.value)" title="Select Delta Metric for Sorting">
              <option value="delta_day_v:desc">Sort: Day Delta Val (High→Low)</option>
              <option value="delta_day_v:asc">Sort: Day Delta Val (Low→High)</option>
              <option value="delta_day_q:desc">Sort: Day Delta Qty (High→Low)</option>
              <option value="delta_day_q:asc">Sort: Day Delta Qty (Low→High)</option>
              <option value="delta_cumm_v:desc">Sort: Cumm Delta Val (High→Low)</option>
              <option value="delta_cumm_q:asc">Sort: Cumm Delta Qty (Low→High)</option>
            </select>
            <select id="sel-part-topn" class="slicer" onchange="onPartTopNChange(this.value)" title="Select Top N Delta Rows">
              <option value="ALL">All Rows</option>
              <option value="5">Top 5 Delta</option>
              <option value="8">Top 8 Delta</option>
              <option value="10">Top 10 Delta</option>
              <option value="15">Top 15 Delta</option>
            </select>
            <div style="position:relative;display:inline-block;">
              <button class="btn-xs" id="btn-parts-col-picker" onclick="togglePartsColPicker(event)" title="Show / Hide Columns">⚙️ Columns ▾</button>
              <div id="parts-col-picker-menu" style="display:none;position:fixed;z-index:999;background:var(--bg-panel);border:1.5px solid var(--blue);border-radius:6px;padding:8px 10px;box-shadow:0 12px 30px rgba(0,0,0,0.35);min-width:210px;max-height:340px;overflow-y:auto;"></div>
            </div>
            <input type="text" id="inp-part-search" class="search-inp" placeholder="Search Product / Issue..." oninput="renderAll()" />
            <button class="btn-popout" onclick="openTablePopout('tbl-parts', 'Product-Wise Day & Cumulative Plan vs Actual')">⤢ Popout</button>
            <button class="btn-xs" onclick="exportTableCSV('tbl-parts', 'Product_Day_and_Cumm_Report.csv')">Export CSV</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="table-wrap" style="max-height:72vh;">
            <table class="data-grid" id="tbl-parts">
              <thead id="th-parts"></thead>
              <tbody id="tb-parts"></tbody>
              <tfoot id="tf-parts"></tfoot>
            </table>
          </div>
        </div>
      </div>
    </div>

    <!-- ================= TAB 4: 4M DEVIATION, ESCALATION & RECOVERABILITY REGISTER ================= -->
    <div id="view-4m" class="view-pane">
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
        <div class="panel" id="pnl-4m-chart">
          <div class="panel-header">
            <div class="panel-title-wrap" onclick="togglePanel('pnl-4m-chart')">
              <span class="collapse-icon">▾</span>
              <span class="panel-title">4M Root Cause Split (Man / Machine / Material / Method)</span>
            </div>
            <div class="panel-tools">
              <button type="button" class="btn-popout btn-graph-pop" onclick="openChartPopout('chart-4m-split', '4M Root Cause Split')">⤢ Graph</button>
            </div>
          </div>
          <div class="panel-body">
            <div id="chart-4m-split" style="height:155px;"></div>
          </div>
        </div>

        <div class="panel" id="pnl-combined-mf-delta">
          <div class="panel-header">
            <div class="panel-title-wrap" onclick="togglePanel('pnl-combined-mf-delta')">
              <span class="collapse-icon">▾</span>
              <span class="panel-title">Combined MiniFactories Cumulative Delta (Qty &amp; Value)</span>
            </div>
            <div class="panel-tools">
              <button type="button" class="btn-popout btn-graph-pop" onclick="openChartPopout('chart-combined-mf-delta', 'Combined MiniFactories Cumulative Delta')">⤢ Graph</button>
            </div>
          </div>
          <div class="panel-body">
            <div id="chart-combined-mf-delta" style="height:155px;padding:8px 12px;"></div>
          </div>
        </div>
      </div>

      <div class="panel" id="pnl-4m-table">
        <div class="panel-header">
          <div class="panel-title-wrap" onclick="togglePanel('pnl-4m-table')">
            <span class="collapse-icon">▾</span>
            <span class="panel-title">All Logged 4M Deviation &amp; Escalation Entries</span>
          </div>
          <div class="panel-tools">
            <span id="m4-overdue-summary" class="m4-overdue-summary"></span>
            <button class="btn-xs drill-btn" onclick="drillUpAction()">⬆ Drill Up</button>
            <select id="sel-4m-filter" class="slicer" onchange="renderAll()">
              <option value="ALL">All 4M Categories</option>
              <option value="Man">Man</option>
              <option value="Machine">Machine</option>
              <option value="Material">Material</option>
              <option value="Method">Method</option>
            </select>
            <select id="sel-rec-filter" class="slicer" onchange="renderAll()">
              <option value="ALL">Recoverable: All</option>
              <option value="Yes">Recoverable: Yes</option>
              <option value="No">Recoverable: No</option>
            </select>
            <button class="btn-popout" onclick="openTablePopout('tbl-4m', '4M Deviation & Escalation Register')">⤢ Popout</button>
            <button class="btn-xs" onclick="exportTableCSV('tbl-4m', 'Executive_4M_Action_Register.csv')">Export CSV</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="table-wrap" style="max-height:58vh;">
            <table class="data-grid" id="tbl-4m">
              <thead id="th-4m"></thead>
              <tbody id="tb-4m"></tbody>
            </table>
          </div>
        </div>
      </div>
    </div>

    <!-- ================= TAB 5: RMPM MONITORING (WITH 2 SUBTABS) ================= -->
    <div id="view-rmpm" class="view-pane">

      <div id="subpane-rmpm-crit" class="subpane active">
        <div class="panel" id="pnl-rmpm-main">
          <div class="panel-header">
            <div class="panel-title-wrap" onclick="togglePanel('pnl-rmpm-main')">
              <span class="collapse-icon">▾</span>
              <span class="panel-title" id="rmpm-sched-title">Critical RMPM Receipt Schedule — Week Summary (Plan vs MB51)</span>
            </div>
            <div class="panel-tools">
              <button class="btn-xs drill-btn" id="btn-rmpm-drill-down" onclick="rmpmDrillDown()">⬇ Drill Down to Week Days</button>
              <button class="btn-xs drill-btn" id="btn-rmpm-drill-up" onclick="rmpmDrillUp()" style="display:none;">⬆ Drill Up to All Weeks</button>

              <select id="sel-rmpm-supp" class="slicer" onchange="renderRMPMSchedule()">
                <option value="ALL">All Suppliers</option>
              </select>
              <select id="sel-rmpm-rem" class="slicer" onchange="renderRMPMSchedule()">
                <option value="ALL">All Remarks</option>
                <option value="Critical">Critical Only</option>
                <option value="Monitor">Monitor Only</option>
              </select>
              <input type="text" id="inp-rmpm-search" class="search-inp" placeholder="Search Part / Project..." oninput="renderRMPMSchedule()" />
              <button class="btn-popout" onclick="openTablePopout('tbl-rmpm-sched', 'Critical RMPM Schedule Matrix')">⤢ Popout</button>
              <button class="btn-xs" onclick="exportTableCSV('tbl-rmpm-sched', 'Critical_RMPM_Schedule.csv')">CSV</button>
            </div>
          </div>

          <div class="week-drill-bar" id="rmpm-week-bar"></div>

          <div class="panel-body">
            <div class="table-wrap" style="max-height:68vh;">
              <table class="data-grid" id="tbl-rmpm-sched">
                <thead id="th-rmpm-sched"></thead>
                <tbody id="tb-rmpm-sched"></tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      <div id="subpane-rmpm-other" class="subpane">
        <div class="panel" id="pnl-rmpm-part2">
          <div class="panel-header">
            <div class="panel-title-wrap" onclick="togglePanel('pnl-rmpm-part2')">
              <span class="collapse-icon">▾</span>
              <span class="panel-title">1. Other Critical RMPM Parts (Critical_RMPM_Input.xlsx — Sheet 2 | Stock from MB52)</span>
            </div>
            <div class="panel-tools">
              <button class="btn-popout" onclick="openTablePopout('tbl-rmpm-p2', 'Other Critical RMPM Parts')">⤢ Popout</button>
              <button class="btn-xs" onclick="exportTableCSV('tbl-rmpm-p2', 'Other_Critical_RMPM_Parts.csv')">Export CSV</button>
            </div>
          </div>
          <div class="panel-body">
            <div class="table-wrap" style="max-height:300px;">
              <table class="data-grid" id="tbl-rmpm-p2">
                <thead>
                  <tr>
                    <th style="width:60px;" class="center">Sr. No</th>
                    <th style="width:150px;">Part Number</th>
                    <th style="width:240px;">Part Description</th>
                    <th style="width:160px;">Supplier</th>
                    <th style="width:120px;" class="num">Plant Stock</th>
                    <th>ETA / Supply Status &amp; Remarks</th>
                    <th style="width:100px;" class="center">Status</th>
                  </tr>
                </thead>
                <tbody id="tb-rmpm-p2"></tbody>
              </table>
            </div>
          </div>
        </div>

        <div class="panel" id="pnl-rmpm-solean">
          <div class="panel-header">
            <div class="panel-title-wrap" onclick="togglePanel('pnl-rmpm-solean')">
              <span class="collapse-icon">▾</span>
              <span class="panel-title">2. Solean Stock Monitoring (Critical_RMPM_Input.xlsx — Sheet 4)</span>
            </div>
            <div class="panel-tools">
              <button class="btn-popout" onclick="openTablePopout('tbl-rmpm-sol', 'Solean Stock Monitoring')">⤢ Popout</button>
              <button class="btn-xs" onclick="exportTableCSV('tbl-rmpm-sol', 'Solean_Stock_Monitoring.csv')">Export CSV</button>
            </div>
          </div>
          <div class="panel-body">
            <div class="table-wrap" style="max-height:260px;">
              <table class="data-grid" id="tbl-rmpm-sol">
                <thead>
                  <tr>
                    <th>Supplier</th>
                    <th>Part / Item</th>
                    <th class="num">Stock at Solean</th>
                    <th class="num">Monthly Receipt</th>
                    <th class="num">Total Available</th>
                    <th>Remarks</th>
                  </tr>
                </thead>
                <tbody id="tb-rmpm-sol"></tbody>
                <tfoot id="tf-rmpm-sol"></tfoot>
              </table>
            </div>
          </div>
        </div>

        <div class="panel" id="pnl-rmpm-hyundai">
          <div class="panel-header">
            <div class="panel-title-wrap" onclick="togglePanel('pnl-rmpm-hyundai')">
              <span class="collapse-icon">▾</span>
              <span class="panel-title">3. Hyundai Stock Monitoring (Critical_RMPM_Input.xlsx — Sheet 3)</span>
            </div>
            <div class="panel-tools">
              <span class="pill red">&lt; 6.5 Days: Red | 6.5 – 8.0 Days: Yellow | &gt; 8.0 Days: Green</span>
              <button class="btn-popout" onclick="openTablePopout('tbl-rmpm-hy', 'Hyundai Stock Monitoring')">⤢ Popout</button>
              <button class="btn-xs" onclick="exportTableCSV('tbl-rmpm-hy', 'Hyundai_Stock_Monitoring.csv')">Export CSV</button>
            </div>
          </div>
          <div class="panel-body">
            <div class="table-wrap" style="max-height:260px;">
              <table class="data-grid" id="tbl-rmpm-hy">
                <thead>
                  <tr>
                    <th>Project / Customer</th>
                    <th class="num">HMI / Hitro Stock</th>
                    <th class="num">Transit Stock</th>
                    <th class="num">Total Stock</th>
                    <th class="num">Daily Requirement</th>
                    <th class="num">HMI / Hitro Days</th>
                    <th class="num">Transit Days</th>
                    <th class="num">Total Coverage (Days)</th>
                    <th style="width:180px;">Coverage Indicator</th>
                    <th class="center">Status</th>
                  </tr>
                </thead>
                <tbody id="tb-rmpm-hy"></tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- ================= TAB 6: CRM WEEKLY ROLLOVER PLAN ================= -->
    <div id="view-crm" class="view-pane">
      <div class="panel" id="pnl-crm-main">
        <div class="panel-header">
          <div class="panel-title-wrap" onclick="togglePanel('pnl-crm-main')">
            <span class="collapse-icon">▾</span>
            <span class="panel-title">CRM Weekly Rollover Plan (Week 1 = CRM Base Plan; Week 2+ = Base Plan + Prior Week Delta Carryover)</span>
          </div>
          <div class="panel-tools">
            <button class="tool-btn snap-btn" id="btn-run-crm-rollover" onclick="runCrmRolloverToDb()" title="Compute CRM Weekly Rollover and store output directly in this month's SQLite Database (no Excel file download)">⚡ Save CRM Rollover to DB</button>
            <span class="ctrl-lbl">Line:</span>
            <select id="sel-crm-line" class="slicer" onchange="renderCRMTab()">
              <option value="ALL">All Lines</option>
            </select>
            <input type="text" id="inp-crm-search" class="search-inp" placeholder="Search Part / Desc / Line..." oninput="renderCRMTab()" />
            <button class="btn-popout" onclick="openTablePopout('tbl-crm-rollover', 'CRM Weekly Rollover Plan')">⤢ Popout</button>
            <button class="btn-xs" onclick="exportTableCSV('tbl-crm-rollover', 'CRM_Weekly_Rollover_Plan.csv')">CSV</button>
          </div>
        </div>
        <div class="panel-body">
          <div id="crm-auto-status" style="display:none;margin-bottom:8px;padding:7px 10px;border-radius:7px;font-size:11px;font-weight:600;border:1px solid var(--border);background:var(--bg-subtle);color:var(--text-primary);"></div>
          <div class="table-wrap" style="max-height:72vh;">
            <table class="data-grid" id="tbl-crm-rollover">
              <thead id="th-crm-rollover"></thead>
              <tbody id="tb-crm-rollover"></tbody>
              <tfoot id="tf-crm-rollover"></tfoot>
            </table>
          </div>
        </div>
      </div>
    </div>

    <!-- ================= TAB 1 (DEFAULT): DAILY EXECUTIVE UPDATE ================= -->
    <div id="view-daily-exec" class="view-pane active">
      <div class="deu-toolbar">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="brand-badge" style="background:linear-gradient(135deg,#ea580c,#d97706);">DAILY EXECUTIVE UPDATE</span>
          <span style="font-size:10.5px;font-weight:700;color:var(--text-muted);" id="deu-sub-info">
            Plan: Production Plan.xlsx • Weekly Rollover: Stored in Monthly SQLite DB • Actual: Mb51.xlsx • Click any Date bar/row to drill down to Materials
          </span>
        </div>

        <div class="panel-tools">
          <span class="ctrl-lbl">Metric:</span>
          <button class="btn-xs active" id="btn-deu-val" onclick="setDEUUnit('VAL')">Value (INR)</button>
          <button class="btn-xs" id="btn-deu-qty" onclick="setDEUUnit('QTY')">Quantity (Nos)</button>

          <span class="ctrl-lbl" style="margin-left:6px;">Weekly Plan:</span>
          <button class="btn-xs" id="btn-crm-sync-orig" onclick="setCRMSyncMode('ORIGINAL')" title="Original CRM Weekly Rollover Plan">CRM Original</button>
          <button class="btn-xs active" id="btn-crm-sync-prod" onclick="setCRMSyncMode('PROD_SYNC')" title="Default: Sync completed/active week with Production Plan &amp; rollover delta into next week without exceeding monthly plan">Prod-Synced Rollover</button>

          <span class="ctrl-lbl" style="margin-left:6px;">Window:</span>
          <button class="btn-xs active" id="btn-deu-win-mtd" onclick="setDEUPeriodMode('MTD')">MTD</button>
          <button class="btn-xs" id="btn-deu-win-l7d" onclick="setDEUPeriodMode('L7D')" title="Show Last 7 Days up to Selected Date">Last 7 Days (L7D)</button>
          <button class="btn-popout" onclick="openL7DPopout()" title="Open Last 7 Days (L7D) Summary Pop-Up Window">⤢ L7D Popout</button>

          <span class="ctrl-lbl" style="margin-left:6px;">Display:</span>
          <button class="btn-xs active" id="btn-deu-both" onclick="setDEUViewMode('BOTH')">Both</button>
          <button class="btn-xs" id="btn-deu-graph" onclick="setDEUViewMode('GRAPH')">Graph</button>
          <button class="btn-xs" id="btn-deu-table" onclick="setDEUViewMode('TABLE')">Tabular</button>

          <button class="tool-btn snap-btn ppt-snap-ctrl" style="margin-left:6px;" onclick="downloadDailyExecSnapshotImage()" title="Download High-Res PNG Snapshot (No KPI)">📸 Daily Exec Snapshot</button>
          <button class="tool-btn snap-btn ppt-snap-ctrl" style="margin-left:4px;background:linear-gradient(135deg,#0f766e,#059669);border-color:#065f46;" onclick="generateExecutivePresentation()" title="Generate Executive PowerPoint Presentation">📊 Create Presentation</button>
        </div>
      </div>

      <div class="deu-hero-grid">
        <div style="display:flex;flex-direction:column;gap:8px;">
          <div class="deu-card">
            <div class="deu-card-hdr">
              <div style="display:flex;align-items:center;"><span class="deu-num-badge">1A</span><span>Plant Level — Cumulative Plan, Actual &amp; Delta</span></div>
              <div class="panel-tools">
                <button class="btn-popout btn-graph-pop" onclick="openChartPopout('chart-deu-plant', '1A. Plant Level — Cumulative Plan, Actual & Delta')">⤢ Graph</button>
                <button class="btn-popout" onclick="openDateMaterialPopout()" title="Drill Down on Selected Date wrt Material">🔍 Date → Material</button>
                <button class="btn-popout" onclick="openTablePopout('tbl-deu-plant', '1. Plant Level — Date-Wise Plan vs Actual')">⤢ Table</button>
                <button class="btn-xs" onclick="exportTableCSV('tbl-deu-plant', 'Daily_Exec_Plant_Level.csv')">CSV</button>
              </div>
            </div>
            <div class="deu-chart-area deu-g-sec" style="height:225px;" id="chart-deu-plant"></div><div id="hook-co-chart-deu-plant"></div>
          </div>

          <div class="deu-card">
            <div class="deu-card-hdr">
              <div style="display:flex;align-items:center;"><span class="deu-num-badge" style="background:#0284c7;">1B</span><span>Plant Level — Daily Plan vs Actual</span></div>
              <div class="panel-tools">
                <button class="btn-popout btn-graph-pop" onclick="openChartPopout('chart-deu-plant-daily', '1B. Plant Level — Daily Plan vs Actual')">⤢ Graph</button>
                <button class="btn-popout" onclick="openDateMaterialPopout()" title="Drill Down on Selected Date wrt Material">🔍 Date → Material</button>
              </div>
            </div>
            <div class="deu-chart-area deu-g-sec" style="height:215px;" id="chart-deu-plant-daily"></div><div id="hook-co-chart-deu-plant-daily"></div>
            <div class="deu-tbl-area deu-t-sec">
              <table class="data-grid" id="tbl-deu-plant">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th class="num">Plan</th>
                    <th class="num">Actual</th>
                    <th class="num">Variance</th>
                    <th class="num">PVA %</th>
                    <th class="center">Drill</th>
                  </tr>
                </thead>
                <tbody id="tb-deu-plant"></tbody>
                <tfoot id="tf-deu-plant"></tfoot>
              </table>
            </div>
          </div>
        </div>

        <div class="deu-card">
          <div class="deu-card-hdr">
            <div style="display:flex;align-items:center;"><span class="deu-num-badge">2</span>Week-Wise CRM Rollover Gantt (Base + Rollover vs Actual)</div>
            <div class="panel-tools">
              <button class="btn-popout btn-graph-pop" onclick="openChartPopout('chart-deu-week', '2. Week-Wise CRM Rollover Gantt')">⤢ Graph</button>
              <button class="btn-popout" onclick="openTablePopout('tbl-deu-week', '2. Week-Wise CRM Rollover Plan vs Actual')">⤢ Table</button>
              <button class="btn-xs" onclick="exportTableCSV('tbl-deu-week', 'Daily_Exec_Week_Wise_Rollover.csv')">CSV</button>
            </div>
          </div>
          <div class="deu-chart-area deu-g-sec" id="chart-deu-week"></div><div id="hook-co-chart-deu-week"></div>
          <div class="deu-tbl-area deu-t-sec">
            <table class="data-grid" id="tbl-deu-week">
              <thead>
                <tr>
                  <th>Week</th>
                  <th class="num">Base Plan</th>
                  <th class="num" style="color:var(--orange);">Rollover Qty</th>
                  <th class="num" style="color:var(--blue);">Adj Plan</th>
                  <th class="num">Actual</th>
                  <th class="num">Variance</th>
                  <th class="num">PVA %</th>
                </tr>
              </thead>
              <tbody id="tb-deu-week"></tbody>
              <tfoot id="tf-deu-week"></tfoot>
            </table>
          </div>
        </div>
      </div>

      <div class="deu-sec-bar">
        <span>3. MINI FACTORY DATE-WISE PLAN vs ACTUAL (SEPARATE CHART PER MINI FACTORY)</span>
        <span style="font-size:10px;opacity:0.9;">MF1 (M1) • MF2 (M2) • MF3 (M3) • Machining (M/C)</span>
      </div>
      <div class="deu-mf-grid">
        <div class="deu-card">
          <div class="deu-card-hdr">
            <div style="display:flex;align-items:center;gap:6px;"><span class="deu-num-badge" style="background:#1d4ed8;">M1</span><span>MF1 — Date-Wise Plan vs Actual</span><span class="pill blue" id="badge-deu-M1">--</span></div>
            <div class="panel-tools">
              <button class="btn-popout btn-graph-pop" onclick="openChartPopout('chart-deu-mf-M1', 'MF1 (M1) — Date-Wise Plan vs Actual')">⤢ Graph</button>
              <button class="btn-popout" onclick="openMFProductPopout('M1', 'MF1 (M1)')" title="Drill Down to Product Level in Popout">⤢ Products</button>
              <button class="btn-xs" onclick="exportTableCSV('tbl-deu-mf-M1', 'MF1_DateWise.csv')">CSV</button>
            </div>
          </div>
          <div class="deu-mf-chart-area deu-g-sec" id="chart-deu-mf-M1"></div><div id="hook-co-chart-deu-mf-M1"></div>
          <div class="deu-mf-tbl-area deu-t-sec">
            <table class="data-grid" id="tbl-deu-mf-M1">
              <thead><tr><th>Date</th><th class="num">Plan</th><th class="num">Actual</th><th class="num">Delta</th><th class="num">PVA %</th></tr></thead>
              <tbody id="tb-deu-mf-M1"></tbody>
              <tfoot id="tf-deu-mf-M1"></tfoot>
            </table>
          </div>
        </div>

        <div class="deu-card">
          <div class="deu-card-hdr">
            <div style="display:flex;align-items:center;gap:6px;"><span class="deu-num-badge" style="background:#059669;">M2</span><span>MF2 — Date-Wise Plan vs Actual</span><span class="pill green" id="badge-deu-M2">--</span></div>
            <div class="panel-tools">
              <button class="btn-popout btn-graph-pop" onclick="openChartPopout('chart-deu-mf-M2', 'MF2 (M2) — Date-Wise Plan vs Actual')">⤢ Graph</button>
              <button class="btn-popout" onclick="openMFProductPopout('M2', 'MF2 (M2)')" title="Drill Down to Product Level in Popout">⤢ Products</button>
              <button class="btn-xs" onclick="exportTableCSV('tbl-deu-mf-M2', 'MF2_DateWise.csv')">CSV</button>
            </div>
          </div>
          <div class="deu-mf-chart-area deu-g-sec" id="chart-deu-mf-M2"></div><div id="hook-co-chart-deu-mf-M2"></div>
          <div class="deu-mf-tbl-area deu-t-sec">
            <table class="data-grid" id="tbl-deu-mf-M2">
              <thead><tr><th>Date</th><th class="num">Plan</th><th class="num">Actual</th><th class="num">Delta</th><th class="num">PVA %</th></tr></thead>
              <tbody id="tb-deu-mf-M2"></tbody>
              <tfoot id="tf-deu-mf-M2"></tfoot>
            </table>
          </div>
        </div>

        <div class="deu-card">
          <div class="deu-card-hdr">
            <div style="display:flex;align-items:center;gap:6px;"><span class="deu-num-badge" style="background:#7c3aed;">M3</span><span>MF3 — Date-Wise Plan vs Actual</span><span class="pill purple" id="badge-deu-M3">--</span></div>
            <div class="panel-tools">
              <button class="btn-popout btn-graph-pop" onclick="openChartPopout('chart-deu-mf-M3', 'MF3 (M3) — Date-Wise Plan vs Actual')">⤢ Graph</button>
              <button class="btn-popout" onclick="openMFProductPopout('M3', 'MF3 (M3)')" title="Drill Down to Product Level in Popout">⤢ Products</button>
              <button class="btn-xs" onclick="exportTableCSV('tbl-deu-mf-M3', 'MF3_DateWise.csv')">CSV</button>
            </div>
          </div>
          <div class="deu-mf-chart-area deu-g-sec" id="chart-deu-mf-M3"></div><div id="hook-co-chart-deu-mf-M3"></div>
          <div class="deu-mf-tbl-area deu-t-sec">
            <table class="data-grid" id="tbl-deu-mf-M3">
              <thead><tr><th>Date</th><th class="num">Plan</th><th class="num">Actual</th><th class="num">Delta</th><th class="num">PVA %</th></tr></thead>
              <tbody id="tb-deu-mf-M3"></tbody>
              <tfoot id="tf-deu-mf-M3"></tfoot>
            </table>
          </div>
        </div>

        <div class="deu-card">
          <div class="deu-card-hdr">
            <div style="display:flex;align-items:center;gap:6px;"><span class="deu-num-badge" style="background:#d97706;">M/C</span><span>Machining — Date-Wise Plan vs Actual (Nos)</span><span class="pill amber" id="badge-deu-MC">--</span></div>
            <div class="panel-tools">
              <button class="btn-popout btn-graph-pop" onclick="openChartPopout('chart-deu-mf-MC', 'Machining (M/C) — Date-Wise Plan vs Actual')">⤢ Graph</button>
              <button class="btn-popout" onclick="openMFProductPopout('M/C', 'Machining (M/C)')" title="Drill Down to Product Level in Popout">⤢ Products</button>
              <button class="btn-xs" onclick="exportTableCSV('tbl-deu-mf-MC', 'Machining_DateWise.csv')">CSV</button>
            </div>
          </div>
          <div class="deu-mf-chart-area deu-g-sec" id="chart-deu-mf-MC"></div><div id="hook-co-chart-deu-mf-MC"></div>
          <div class="deu-mf-tbl-area deu-t-sec">
            <table class="data-grid" id="tbl-deu-mf-MC">
              <thead><tr><th>Date</th><th class="num">Plan (Nos)</th><th class="num">Actual (Nos)</th><th class="num">Delta</th><th class="num">PVA %</th></tr></thead>
              <tbody id="tb-deu-mf-MC"></tbody>
              <tfoot id="tf-deu-mf-MC"></tfoot>
            </table>
          </div>
        </div>
      </div>

      <div class="panel" id="pnl-deu-4m">
        <div class="panel-header">
          <div class="panel-title-wrap" onclick="togglePanel('pnl-deu-4m')">
            <span class="collapse-icon">▾</span>
            <span class="panel-title">Mini Factory 4M Deviation, Root Cause, Escalation &amp; Recoverability Remarks</span>
          </div>
          <div class="panel-tools">
            <span class="ctrl-lbl">Status:</span>
            <select id="sel-deu-4m-status" class="slicer" onchange="set4MStatusFilter(this.value)" title="Filter 4M Issues by Open / Closed / All">
              <option value="OPEN" selected>Open Issues</option>
              <option value="CLOSED">Closed Issues</option>
              <option value="ALL">All (Open + Closed)</option>
            </select>
            <button class="btn-popout" onclick="openTablePopout('tbl-deu-4m-strip', 'Mini Factory 4M Deviation, Escalation & Recoverability')">⤢ Popout</button>
            <button class="btn-xs" onclick="exportTableCSV('tbl-deu-4m-strip', 'Daily_Exec_4M_Deviations.csv')">CSV</button>
            <button class="btn-xs drill-btn" onclick="drillDownAction()">⬇ Drill Down to Products</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="table-wrap" style="max-height:320px;">
            <table class="data-grid" id="tbl-deu-4m-strip">
              <thead>
                <tr>
                  <th>Mini Factory</th>
                  <th class="num">Cumm Delta (Qty)</th>
                  <th class="num">Cumm Delta Val</th>
                  <th class="center">4M Category</th>
                  <th>Issues (Root Cause)</th>
                  <th>Action Taken</th>
                  <th>Responsible</th>
                  <th>Target Date</th>
                  <th class="center">Recoverable?</th>
                  <th class="center">Escalation</th>
                  <th class="center">Input / Edit</th>
                </tr>
              </thead>
              <tbody id="tb-deu-4m-strip"></tbody>
            </table>
          </div>
        </div>
      </div>

      <!-- ROW 4: SEPARATE MINIFACTORY-WISE PRODUCT LEVEL DELTA (TOP 8 BY DATE DELTA VALUE) -->
      <div class="panel" id="pnl-deu-prod-delta">
        <div class="panel-header">
          <div class="panel-title-wrap" onclick="togglePanel('pnl-deu-prod-delta')">
            <span class="collapse-icon">▾</span>
            <span class="panel-title">MiniFactory-Wise Product Level Delta — Top 8 Products by Date Delta Value (Unit: Qty &amp; Value)</span>
          </div>
          <div class="panel-tools">
            <button class="btn-popout" onclick="openTablePopout('tbl-deu-prod-delta', 'MiniFactory-Wise Product Level Delta (Top 8 by Date Delta Value)')">⤢ Popout</button>
            <button class="btn-xs" onclick="exportTableCSV('tbl-deu-prod-delta', 'Product_Level_Top8_Delta.csv')">CSV</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="table-wrap" style="max-height:290px;">
            <table class="data-grid" id="tbl-deu-prod-delta">
              <thead>
                <tr>
                  <th>MF</th>
                  <th>Product No.</th>
                  <th>Product Name</th>
                  <th class="num">Day Plan (Qty)</th>
                  <th class="num">Day Actual (Qty)</th>
                  <th class="num">Date Delta (Qty)</th>
                  <th class="num">Date Delta Value</th>
                  <th class="num">Cumm Delta (Qty)</th>
                  <th>4M / Action</th>
                  <th class="center">Input</th>
                </tr>
              </thead>
              <tbody id="tb-deu-prod-delta"></tbody>
            </table>
          </div>
        </div>
      </div>
    </div>

    <!-- ================= TAB 7: MANPOWER, ABSENTEEISM & LEAVE REPORT ================= -->
    <div id="view-manpower" class="view-pane">
      <div class="deu-toolbar">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="brand-badge" style="background:linear-gradient(135deg,#0891b2,#0284c7);">MANPOWER PLANNING &amp; ATTENDANCE</span>
          <span style="font-size:10.5px;font-weight:700;color:var(--text-muted);" id="mp-period-meta">
            Source: Input/Manpower Data (MF1, MF2, MF3, Machining + Manpower Requirement.xlsx) • Legend: 1/2/3 = Present • A1/A2/A3/A = Absent • L1/L2/L3/L = Leave • OFF/WO = Weekly Off
          </span>
        </div>

        <div class="panel-tools">
          <span class="ctrl-lbl">Year:</span>
          <select id="sel-mp-year" class="slicer" onchange="onMPYearChange()"></select>

          <span class="ctrl-lbl">Month:</span>
          <select id="sel-mp-month" class="slicer" onchange="renderManpowerTab()"></select>

          <span class="ctrl-lbl">Shift:</span>
          <select id="sel-mp-shift" class="slicer" onchange="renderManpowerTab()">
            <option value="ALL">All Shifts</option>
          </select>

          <span class="ctrl-lbl">Category:</span>
          <select id="sel-mp-cat" class="slicer" onchange="renderManpowerTab()">
            <option value="ALL">All Categories</option>
          </select>

          <span class="ctrl-lbl" style="margin-left:4px;">Metric:</span>
          <button class="btn-xs active" id="btn-mp-both" onclick="setMPDisplayMode('BOTH')">Headcount &amp; %</button>
          <button class="btn-xs" id="btn-mp-cnt" onclick="setMPDisplayMode('CNT')">Headcount</button>
          <button class="btn-xs" id="btn-mp-pct" onclick="setMPDisplayMode('PCT')">%</button>
        </div>
      </div>

      <div class="kpi-ribbon hidden-kpi" id="mp-kpi-ribbon" style="padding:0;">
        <div class="kpi-card">
          <div class="kpi-head"><span>Selected Date Plan vs Present</span><span class="pill blue" id="mp-kpi-day-lbl">--</span></div>
          <div class="kpi-main" id="mp-kpi-day-pres">--</div>
          <div class="kpi-sub"><span>Absent / Leave:</span><strong id="mp-kpi-day-loss">--</strong></div>
        </div>
        <div class="kpi-card green">
          <div class="kpi-head"><span>Cumm. CRM Plan vs Present</span><span class="pill green" id="mp-kpi-cumm-att-pill">--% Att.</span></div>
          <div class="kpi-main" id="mp-kpi-cumm-pres">--</div>
          <div class="kpi-sub"><span>Cumm. CRM Plan:</span><strong id="mp-kpi-cumm-plan">--</strong></div>
        </div>
        <div class="kpi-card amber">
          <div class="kpi-head"><span>Planned Leave (Cumm.)</span><span class="pill amber" id="mp-kpi-leave-pct">--%</span></div>
          <div class="kpi-main" id="mp-kpi-leave">--</div>
          <div class="kpi-sub"><span>Codes:</span><strong>L1, L2, L3, L / PL / CL / SL</strong></div>
        </div>
        <div class="kpi-card red">
          <div class="kpi-head"><span>Unplanned Absent (Cumm.)</span><span class="pill red" id="mp-kpi-abs-pct">--%</span></div>
          <div class="kpi-main" id="mp-kpi-abs">--</div>
          <div class="kpi-sub"><span>Codes:</span><strong>A1, A2, A3, A</strong></div>
        </div>
        <div class="kpi-card purple">
          <div class="kpi-head"><span>Cumm. Delta (Present - CRM Plan)</span><span class="pill purple" id="mp-kpi-loss-pct">--% Loss</span></div>
          <div class="kpi-main" id="mp-kpi-cumm-delta">--</div>
          <div class="kpi-sub"><span>Alert Threshold:</span><strong>&gt; 10.0% Loss</strong></div>
        </div>
        <div class="kpi-card cyan">
          <div class="kpi-head"><span>Chronic Watchlist</span><span class="pill red" id="mp-kpi-chronic-cnt">0 Flagged</span></div>
          <div class="kpi-main" id="mp-kpi-top-risk" style="font-size:12px;">--</div>
          <div class="kpi-sub"><span>Highest Loss Area:</span><strong id="mp-kpi-top-risk-sub">--</strong></div>
        </div>
      </div>

      <div class="panel" id="pnl-mp-mf-summary">
        <div class="panel-header">
          <div class="panel-title-wrap" onclick="togglePanel('pnl-mp-mf-summary')">
            <span class="collapse-icon">▾</span>
            <span class="panel-title">1. MiniFactory Manpower Summary (CRM Plan vs Roaster Plan vs Present — With Absent &amp; Leave)</span>
          </div>
          <div class="panel-tools">
            <button class="btn-popout" onclick="openTablePopout('tbl-mp-mf-summary', 'MiniFactory Manpower Summary')">⤢ Popout</button>
            <button class="btn-xs" onclick="exportTableCSV('tbl-mp-mf-summary', 'Manpower_MF_Summary.csv')">CSV</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="table-wrap" style="max-height:280px;">
            <table class="data-grid" id="tbl-mp-mf-summary">
              <thead>
                <tr>
                  <th>Mini Factory</th>
                  <th class="num">Daily CRM Req</th>
                  <th class="num">Date Roaster Plan</th>
                  <th class="num">Date Present</th>
                  <th class="num">Date Absent</th>
                  <th class="num">Date Leave</th>
                  <th class="num">Cumm. CRM Plan</th>
                  <th class="num">Cumm. Roaster Plan</th>
                  <th class="num">Cumm. Present</th>
                  <th class="num">Cumm. Delta</th>
                  <th class="num">% Absenteeism</th>
                  <th class="num">% Leave</th>
                  <th class="num">% Combined Loss</th>
                  <th class="num">Asking Rate / Day</th>
                </tr>
              </thead>
              <tbody id="tb-mp-mf-summary"></tbody>
              <tfoot id="tf-mp-mf-summary"></tfoot>
            </table>
          </div>
        </div>
      </div>

      <div class="panel" id="pnl-mp-impact-cost">
        <div class="panel-header">
          <div class="panel-title-wrap" onclick="togglePanel('pnl-mp-impact-cost')">
            <span class="collapse-icon">▾</span>
            <span class="panel-title">Production Impact, Absenteeism Cost Estimator &amp; Category Reliability Intelligence</span>
          </div>
          <div class="panel-tools">
            <span class="pill purple" id="mp-cost-est-badge">Est. Absenteeism Loss: ₹0.0 L</span>
          </div>
        </div>
        <div class="panel-body">
          <div class="deu-hero-grid" style="grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap:12px;">
            <div class="deu-card">
              <div class="deu-card-hdr"><span>1. Absenteeism Impact on Production &amp; Asking Rate</span></div>
              <div id="mp-insight-production-impact" style="font-size:11.5px;line-height:1.5;color:var(--text-main);padding:8px;">
                --
              </div>
            </div>
            <div class="deu-card">
              <div class="deu-card-hdr"><span>2. Cost of Absenteeism &amp; Lost Productivity Estimator</span></div>
              <div id="mp-insight-cost-estimator" style="font-size:11.5px;line-height:1.5;color:var(--text-main);padding:8px;">
                --
              </div>
            </div>
            <div class="deu-card">
              <div class="deu-card-hdr"><span>3. Category Reliability (On-Roll vs Contract / NAPS)</span></div>
              <div id="mp-insight-category-breakdown" style="font-size:11.5px;line-height:1.5;color:var(--text-main);padding:8px;">
                --
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="deu-sec-bar">
        <span>2. SHIFT-WISE MANPOWER REPORTS — SEPARATE BY MINIFACTORY (MF1, MF2, MF3 &amp; MACHINING)</span>
        <span style="font-size:10px;opacity:0.9;">CRM Plan • Roaster Plan • Present • Absent • Leave • Delta</span>
      </div>
      <div class="deu-mf-grid" id="mp-four-mf-shift-grid"></div>

      <div class="panel" id="pnl-mp-cumm-chart">
        <div class="panel-header">
          <div class="panel-title-wrap" onclick="togglePanel('pnl-mp-cumm-chart')">
            <span class="collapse-icon">▾</span>
            <span class="panel-title">3. Cumulative Plan, Cumulative Actual &amp; Delta Trend</span>
          </div>
          <div class="panel-tools">
            <span class="ctrl-lbl">Graph Visibility:</span>
            <button class="btn-xs active" id="btn-mp-graph-show" onclick="setMPGraphVisible(true)">Show Graph</button>
            <button class="btn-xs" id="btn-mp-graph-hide" onclick="setMPGraphVisible(false)">Hide Graph</button>
          </div>
        </div>
        <div class="panel-body" id="mp-cumm-graph-body">
          <div class="deu-hero-grid" style="padding:6px;">
            <div class="deu-card">
              <div class="deu-card-hdr">
                <span>Cumulative Plan vs Cumulative Actual &amp; Delta</span>
                <button class="btn-popout btn-graph-pop" onclick="openChartPopout('chart-mp-trend', 'Manpower — Cumulative Plan vs Actual & Delta')">⤢ Graph</button>
              </div>
              <div class="deu-chart-area" style="height:245px;" id="chart-mp-trend"></div>
            </div>
            <div class="deu-card">
              <div class="deu-card-hdr">
                <span>Shift-Wise Vulnerability &amp; Day-of-Week Pattern</span>
                <button class="btn-popout btn-graph-pop" onclick="openChartPopout('chart-mp-pattern', 'Manpower — Shift-Wise Vulnerability & Pattern')">⤢ Graph</button>
              </div>
              <div class="deu-chart-area" style="height:245px;overflow:auto;padding:8px 10px;" id="chart-mp-pattern"></div>
            </div>
          </div>
        </div>
      </div>

      <div class="panel" id="pnl-mp-watchlist">
        <div class="panel-header">
          <div class="panel-title-wrap" onclick="togglePanel('pnl-mp-watchlist')">
            <span class="collapse-icon">▾</span>
            <span class="panel-title">4. Chronic Absenteeism &amp; Actionable Watchlist (Flagged: &ge; 3 Consecutive Days or &ge; 3 Total Unplanned Absences)</span>
          </div>
          <div class="panel-tools">
            <button class="btn-xs active" id="btn-mp-wl-chronic" onclick="setMPWatchlistMode('CHRONIC', this)">Chronic Only (&ge;3d)</button>
            <button class="btn-xs" id="btn-mp-wl-all" onclick="setMPWatchlistMode('ALL', this)">All Employees Roster</button>
            <input type="text" id="inp-mp-search" class="search-inp" placeholder="Search Emp No / Name..." oninput="renderManpowerTab()" />
            <button class="btn-popout" onclick="openTablePopout('tbl-mp-watchlist', 'Chronic Absenteeism & Actionable Watchlist')">⤢ Popout</button>
            <button class="btn-xs" onclick="exportTableCSV('tbl-mp-watchlist', 'Chronic_Absenteeism_Watchlist.csv')">CSV</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="table-wrap" style="max-height:420px;">
            <table class="data-grid" id="tbl-mp-watchlist">
              <thead>
                <tr>
                  <th>Mini Factory</th>
                  <th>Emp. No.</th>
                  <th>Employee Name</th>
                  <th>Category</th>
                  <th>Primary Shift</th>
                  <th class="num">Present</th>
                  <th class="num">Planned Leave</th>
                  <th class="num">Unplanned Absent</th>
                  <th class="num">Max Consec. Absent</th>
                  <th>Absent Dates &amp; Codes</th>
                  <th>HR Calling Status / Reason Code</th>
                  <th>Supervisor Action</th>
                </tr>
              </thead>
              <tbody id="tb-mp-watchlist"></tbody>
            </table>
          </div>
        </div>
      </div>
    </div>

    <!-- ================= TAB 8: MISSING PRICE EXCEPTION REPORT ================= -->
    <div id="view-missing-price" class="view-pane">
      <div class="panel" id="pnl-missing-price">
        <div class="panel-header">
          <div class="panel-title-wrap" onclick="togglePanel('pnl-missing-price')">
            <span class="collapse-icon">▾</span>
            <span class="panel-title" id="missing-price-title">Exception Report — Parts in Production Plan.xlsx Without Rate in Price.xlsx</span>
          </div>
          <div class="panel-tools">
            <span class="pill red" id="missing-price-badge">0 Exceptions</span>
            <input type="text" id="inp-mp-exc-search" class="search-inp" placeholder="Search Part / MF / Name..." oninput="renderMissingPriceTab()" />
            <button class="btn-popout" onclick="openTablePopout('tbl-missing-price', 'Missing Price Exception Report (Production Plan vs Price.xlsx)')">⤢ Popout</button>
            <button class="btn-xs" onclick="exportTableCSV('tbl-missing-price', 'Missing_Price_Exception_Report.csv')">Export CSV</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="table-wrap" style="max-height:72vh;">
            <table class="data-grid" id="tbl-missing-price">
              <thead>
                <tr>
                  <th class="center" style="width:50px;">#</th>
                  <th>Mini Factory</th>
                  <th>Line</th>
                  <th>Product Number</th>
                  <th>Product Name</th>
                  <th class="num">Prod Plan Qty</th>
                  <th class="num">Demand Qty</th>
                  <th class="num">Actual Qty (101/102)</th>
                  <th class="center">Exception Status</th>
                </tr>
              </thead>
              <tbody id="tb-missing-price"></tbody>
              <tfoot id="tf-missing-price"></tfoot>
            </table>
          </div>
        </div>
      </div>
    </div>

    <!-- ================= TAB 9 (v40): DAILY REPORT & MORNING MEETING PLAN ================= -->
    <div id="view-daily-report" class="view-pane">
      <div class="panel" id="pnl-daily-report">
        <div class="panel-hdr">
          <div class="panel-title">
            <span class="dot" style="background:var(--blue);"></span>
            <span>Daily Report &amp; Morning Meeting Plan</span>
            <span class="badge-tag" id="dr-date-badge">--</span>
          </div>
          <div class="panel-tools">
            <div class="dr-subnav">
              <button type="button" class="dr-subnav-btn active" id="btn-dr-sub-yday" onclick="setDailyReportSubView('YESTERDAY')">Yesterday Recap</button>
              <button type="button" class="dr-subnav-btn" id="btn-dr-sub-today" onclick="setDailyReportSubView('TODAY')">Today's Plan &amp; Escalations</button>
            </div>
            <button type="button" class="btn-xs" id="btn-dr-present" onclick="toggleDailyReportPresentMode()">🖥️ Present View</button>
            <button type="button" class="btn-xs btn-ppt ppt-snap-ctrl" id="btn-dr-pptx" onclick="downloadDailyReportPPTX()">📊 Morning Meeting PPT</button>
          </div>
        </div>
        <div class="panel-body">
          <!-- Sub-view A: Yesterday Recap -->
          <div id="dr-sec-yesterday">
            <div class="dr-toolbar">
              <div class="dr-toolbar-left">
                <div class="seg-group">
                  <button type="button" class="seg-btn active" id="btn-dr-val" onclick="setDailyReportUnit('VAL')">Value</button>
                  <button type="button" class="seg-btn" id="btn-dr-qty" onclick="setDailyReportUnit('QTY')">Qty (Nos)</button>
                </div>
                <label class="dr-chk-lbl"><input type="checkbox" id="chk-dr-active" class="ro-keep-enabled" checked onchange="toggleDailyReportActiveOnly(this.checked)" /> Active Only</label>
                <label class="dr-chk-lbl dr-neg-pill"><input type="checkbox" id="chk-dr-neg" class="ro-keep-enabled" onchange="toggleDailyReportNegOnly(this.checked)" /> Negative Only (&lt;0)</label>
                <select id="sel-dr-4m-status" class="ctrl-sel ro-keep-enabled" onchange="renderDailyReportTab()">
                  <option value="OPEN">Open / In Progress 4M</option>
                  <option value="ALL">All 4M Statuses</option>
                  <option value="CLOSED">Closed 4M Only</option>
                </select>
                <select id="sel-dr-4m-date-scope" class="ctrl-sel ro-keep-enabled" onchange="setDailyReport4MDateScope(this.value)" title="Filter 4M deviations to Report Day only or show all dates">
                  <option value="DAY_ONLY" selected>Report Day Only</option>
                  <option value="ALL_DATES">All Dates</option>
                </select>
                <input type="search" id="inp-dr-search" class="ctrl-inp ro-keep-enabled" placeholder="Search MF, part, name, 4M..." oninput="renderDailyReportTab()" style="width:200px;" />
              </div>
              <div class="dr-toolbar-right">
                <button type="button" class="btn-xs" onclick="expandCollapseDailyReport(true)">Expand All</button>
                <button type="button" class="btn-xs" onclick="expandCollapseDailyReport(false)">Collapse All</button>
                <button type="button" class="btn-xs" onclick="exportDailyReportCSV()">CSV Summary</button>
                <button type="button" class="btn-xs" onclick="exportDailyReportDetailCSV()">CSV Product Detail</button>
              </div>
            </div>

            <div class="dr-kpi-row" id="dr-kpi-row"></div>

            <div class="dr-tbl-wrap">
              <table class="data-grid dr-matrix-tbl" id="tbl-daily-report">
                <thead>
                  <tr>
                    <th style="width:96px;">Date</th>
                    <th style="width:140px;">MiniFactory</th>
                    <th class="num">Day Plan</th>
                    <th class="num">Day Actual</th>
                    <th class="num">Day Delta</th>
                    <th class="num">Day Ach%</th>
                    <th class="num">MTD Plan</th>
                    <th class="num">MTD Actual</th>
                    <th class="num">MTD Delta</th>
                    <th class="num">MTD Ach%</th>
                    <th class="num">Open 4M</th>
                  </tr>
                </thead>
                <tbody id="tb-daily-report"></tbody>
                <tfoot id="tf-daily-report"></tfoot>
              </table>
            </div>
          </div>

          <!-- Sub-view B: Today's Production Plan & Morning Escalations -->
          <div id="dr-sec-today" style="display:none;">
            <div class="dr-toolbar">
              <div class="dr-toolbar-left">
                <span class="ctrl-lbl">Plan Date:</span>
                <select id="sel-today-plan-date" class="ctrl-sel ro-keep-enabled" onchange="onTodayPlanDateChange(this.value)"></select>
                <select id="sel-tp-esc-status" class="ctrl-sel ro-keep-enabled" onchange="renderTodayPlanSection()">
                  <option value="OPEN">Open Escalations</option>
                  <option value="ALL">All Statuses</option>
                  <option value="CLOSED">Closed Only</option>
                </select>
                <input type="search" id="inp-tp-search" class="ctrl-inp ro-keep-enabled" placeholder="Search MF, part, issue..." oninput="renderTodayPlanSection()" style="width:190px;" />
              </div>
              <div class="dr-toolbar-right">
                <button type="button" class="btn-save" id="btn-tp-add-esc" onclick="openNewTodayEscModal('MF','','','')">+ Add Morning Escalation</button>
                <button type="button" class="btn-xs" onclick="exportTodayPlanCSV()">CSV Plan</button>
                <button type="button" class="btn-xs" onclick="exportTodayEscCSV()">CSV Escalations</button>
              </div>
            </div>

            <div class="dr-kpi-row" id="tp-kpi-row"></div>

            <div style="margin-bottom:12px;">
              <div class="dr-drill-sec-hdr">
                <span>Today's MiniFactory Production Plan (Click row to drill into Shift A/B/C product plan)</span>
                <span class="pill blue" id="tp-plan-count-badge">0 MF</span>
              </div>
              <div class="dr-tbl-wrap">
                <table class="data-grid dr-matrix-tbl" id="tbl-today-plan">
                  <thead>
                    <tr>
                      <th style="width:100px;">Plan Date</th>
                      <th style="width:150px;">MiniFactory</th>
                      <th class="num">Plan Value</th>
                      <th class="num">Plan Qty</th>
                      <th class="num">Shift A Qty</th>
                      <th class="num">Shift B Qty</th>
                      <th class="num">Shift C Qty</th>
                      <th class="num">Products</th>
                      <th class="num">Escalations</th>
                      <th class="center">Action</th>
                    </tr>
                  </thead>
                  <tbody id="tb-today-plan"></tbody>
                  <tfoot id="tf-today-plan"></tfoot>
                </table>
              </div>
            </div>

            <div>
              <div class="dr-drill-sec-hdr">
                <span>Morning Meeting Escalations &amp; Management Intervention Queue</span>
                <span class="pill red" id="tp-esc-count-badge">0 Escalations</span>
              </div>
              <div class="dr-tbl-wrap">
                <table class="data-grid" id="tbl-today-esc">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>MF</th>
                      <th>Part / Scope</th>
                      <th>Risk</th>
                      <th>Priority</th>
                      <th>Issue / Bottleneck</th>
                      <th>Management Intervention</th>
                      <th>Escalated To</th>
                      <th>Owner</th>
                      <th>Target Time</th>
                      <th>Status</th>
                      <th class="center">Action</th>
                    </tr>
                  </thead>
                  <tbody id="tb-today-esc"></tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- ================= TAB 10 (v40): SHIFT-LEVEL PLAN VS ACTUAL (A / B / C) ================= -->
    <div id="view-shift-report" class="view-pane">
      <div class="panel" id="pnl-shift-report">
        <div class="panel-hdr">
          <div class="panel-title">
            <span class="dot" style="background:#0f766e;"></span>
            <span>Shift Plan vs Actual (A / B / C — IST 07:30 Shift Day)</span>
            <span class="badge-tag" id="sh-scope-badge">--</span>
          </div>
          <div class="panel-tools">
            <span class="sh-tz-meta" id="sh-tz-meta">DE → IST Auto DST • Day starts 07:30 IST</span>
            <button type="button" class="btn-xs" id="btn-sh-present" onclick="toggleShiftReportPresentMode()">🖥️ Present View</button>
            <button type="button" class="btn-xs btn-ppt ppt-snap-ctrl" id="btn-sh-pptx" onclick="downloadShiftReportPPTX()">📊 Shift Report PPT</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="dr-toolbar">
            <div class="dr-toolbar-left">
              <div class="seg-group">
                <button type="button" class="seg-btn active" id="btn-sh-day" onclick="setShiftReportMode('DAY')">Selected Day</button>
                <button type="button" class="seg-btn" id="btn-sh-mtd" onclick="setShiftReportMode('MTD')">MTD</button>
              </div>
              <div class="seg-group">
                <button type="button" class="seg-btn active" id="btn-sh-qty" onclick="setShiftReportUnit('QTY')">Qty (Nos)</button>
                <button type="button" class="seg-btn" id="btn-sh-val" onclick="setShiftReportUnit('VAL')">Value</button>
              </div>
              <div style="display:inline-flex;gap:4px;align-items:center;">
                <button type="button" class="sh-pill-btn active" id="btn-sh-flt-ALL" onclick="setShiftFilter('ALL')">All Shifts</button>
                <button type="button" class="sh-pill-btn" id="btn-sh-flt-A" onclick="setShiftFilter('A')">Shift A</button>
                <button type="button" class="sh-pill-btn" id="btn-sh-flt-B" onclick="setShiftFilter('B')">Shift B</button>
                <button type="button" class="sh-pill-btn" id="btn-sh-flt-C" onclick="setShiftFilter('C')">Shift C</button>
              </div>
              <label class="dr-chk-lbl"><input type="checkbox" id="chk-sh-active" class="ro-keep-enabled" checked onchange="toggleShiftReportActiveOnly(this.checked)" /> Active Only</label>
              <label class="dr-chk-lbl dr-neg-pill"><input type="checkbox" id="chk-sh-neg" class="ro-keep-enabled" onchange="toggleShiftReportNegOnly(this.checked)" /> Negative Only (&lt;0)</label>
              <input type="search" id="inp-sh-search" class="ctrl-inp ro-keep-enabled" placeholder="Search MF, part, name..." oninput="renderShiftReportTab()" style="width:180px;" />
            </div>
            <div class="dr-toolbar-right">
              <button type="button" class="btn-xs" onclick="expandCollapseShiftReport(true)">Expand All</button>
              <button type="button" class="btn-xs" onclick="expandCollapseShiftReport(false)">Collapse All</button>
              <button type="button" class="btn-xs" onclick="exportShiftSummaryCSV()">CSV Summary</button>
              <button type="button" class="btn-xs" onclick="exportShiftDetailCSV()">CSV Product Detail</button>
            </div>
          </div>

          <div class="dr-kpi-row" id="sh-kpi-row"></div>

          <div class="sh-two-col">
            <div class="panel" style="margin:0;">
              <div class="panel-hdr">
                <div class="panel-title"><span class="dot" style="background:var(--blue);"></span><span>Plant Shift Contribution Summary</span></div>
              </div>
              <div class="panel-body dr-tbl-wrap">
                <table class="data-grid">
                  <thead>
                    <tr>
                      <th>Shift (IST)</th>
                      <th class="num">Plan Val</th>
                      <th class="num">Actual Val</th>
                      <th class="num">Plan Qty</th>
                      <th class="num">Actual Qty</th>
                      <th class="num">Delta Qty</th>
                      <th class="num">Ach%</th>
                      <th class="num">Share%</th>
                    </tr>
                  </thead>
                  <tbody id="tb-sh-summary"></tbody>
                  <tfoot id="tf-sh-summary"></tfoot>
                </table>
              </div>
            </div>

            <div class="panel" style="margin:0;">
              <div class="panel-hdr">
                <div class="panel-title"><span class="dot" style="background:#0f766e;"></span><span>Shift Plan vs Actual Comparison</span></div>
                <div class="panel-tools">
                  <button type="button" class="btn-xs btn-graph-pop" onclick="openChartPopout('chart-shift-compare','Shift Plan vs Actual Comparison')">↗ Graph</button>
                </div>
              </div>
              <div class="panel-body">
                <div id="chart-shift-compare" style="width:100%;min-height:220px;"></div>
              </div>
            </div>
          </div>

          <div class="dr-tbl-wrap">
            <table class="data-grid dr-matrix-tbl" id="tbl-shift-matrix">
              <thead id="th-shift-matrix"></thead>
              <tbody id="tb-shift-matrix"></tbody>
              <tfoot id="tf-shift-matrix"></tfoot>
            </table>
          </div>
        </div>
      </div>
    </div>

    <!-- ================= TAB 11: TEAM LEADER SHIFT ENTRY VIEW ================= -->
    <div id="view-team-leader" class="view-pane">
      <div class="deu-toolbar">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="brand-badge" style="background:linear-gradient(135deg,#6d28d9,#8b5cf6);">TEAM LEADER SHIFT ENTRY</span>
          <span style="font-size:10.5px;font-weight:700;color:var(--text-muted);" id="tl-sub-info">
            Enter actual shift production output against the Production Planner's shift-level target
          </span>
        </div>

        <div class="panel-tools">
          <span class="ctrl-lbl">Date:</span>
          <select id="sel-tl-date" class="slicer" onchange="onTLFilterChange()"></select>

          <span class="ctrl-lbl">Mini Factory:</span>
          <select id="sel-tl-mf" class="slicer" onchange="onTLFilterChange()">
            <option value="ALL">All Mini Factories</option>
            <option value="MF1">MF1</option>
            <option value="MF2">MF2</option>
            <option value="MF3">MF3</option>
            <option value="Machining">Machining</option>
          </select>

          <span class="ctrl-lbl">Shift:</span>
          <div class="shift-pill-group" id="tl-shift-pills">
            <button class="shift-pill-btn active" id="btn-tl-shift-A" onclick="setTLShift('A')">Shift A</button>
            <button class="shift-pill-btn" id="btn-tl-shift-B" onclick="setTLShift('B')">Shift B</button>
            <button class="shift-pill-btn" id="btn-tl-shift-C" onclick="setTLShift('C')">Shift C</button>
          </div>

          <input type="text" id="inp-tl-name" class="search-inp" style="width:130px;" placeholder="Team Leader Name..." oninput="onTLNameInput(this.value)" />
          <input type="text" id="inp-tl-search" class="search-inp" style="width:120px;" placeholder="Search Part..." oninput="renderTeamLeaderTab()" />
          <button class="btn-save" style="padding:4px 12px;font-size:10.5px;" onclick="saveTeamLeaderShiftActuals()">💾 Save Shift Actuals</button>
          <button class="btn-xs" onclick="exportTableCSV('tbl-tl-entry', 'Team_Leader_Shift_Production.csv')">CSV</button>
        </div>
      </div>

      <div id="tl-status-msg" class="role-status-banner"></div>

      <!-- 5-CARD SHIFT ACHIEVEMENT KPI STRIP -->
      <div class="role-kpi-strip cols-5">
        <div class="kpi-card">
          <div class="kpi-head"><span>Selected Shift Plan</span><span class="pill purple" id="tl-kpi-shift-pill">Shift A</span></div>
          <div class="kpi-main" id="tl-kpi-plan">0</div>
          <div class="kpi-sub"><span>Date / MF:</span><strong id="tl-kpi-scope">--</strong></div>
        </div>
        <div class="kpi-card green">
          <div class="kpi-head"><span>Shift Actual Produced</span><span class="pill green">Team Leader</span></div>
          <div class="kpi-main" id="tl-kpi-actual">0</div>
          <div class="kpi-sub"><span>Entries Logged:</span><strong id="tl-kpi-logged">0 / 0</strong></div>
        </div>
        <div class="kpi-card amber">
          <div class="kpi-head"><span>Shift Variance (Act - Plan)</span><span class="pill amber" id="tl-kpi-var-pill">Delta</span></div>
          <div class="kpi-main" id="tl-kpi-var">0</div>
          <div class="kpi-sub"><span>Status:</span><strong id="tl-kpi-var-lbl">--</strong></div>
        </div>
        <div class="kpi-card cyan">
          <div class="kpi-head"><span>Shift Achievement %</span><span class="pill cyan">PVA %</span></div>
          <div class="kpi-main" id="tl-kpi-ach">0.0%</div>
          <div class="kpi-sub"><span>Target:</span><strong>&ge; 100.0%</strong></div>
        </div>
        <div class="kpi-card red">
          <div class="kpi-head"><span>Scrap &amp; Downtime</span><span class="pill red">Loss</span></div>
          <div class="kpi-main" id="tl-kpi-loss">0 pcs</div>
          <div class="kpi-sub"><span>Total Downtime:</span><strong id="tl-kpi-dt">0 mins</strong></div>
        </div>
      </div>

      <!-- TEAM LEADER SHIFT ENTRY TABLE -->
      <div class="panel" id="pnl-tl-entry">
        <div class="panel-header">
          <div class="panel-title-wrap" onclick="togglePanel('pnl-tl-entry')">
            <span class="collapse-icon">▾</span>
            <span class="panel-title" id="tl-entry-title">Shift Production Entry — Enter Produced Quantity for Selected Shift</span>
          </div>
          <div class="panel-tools">
            <button class="btn-log" onclick="openTLCommon4MModal()" title="Log a Mini Factory / Shift-wide 4M Issue (same as 4M &amp; Escalation)">+ Add Common 4M Issue</button>
            <button class="btn-xs" onclick="fillTLActualsFromPlan()" title="Pre-fill empty Actual fields with Planned Qty for quick entry">⚡ Prefill Empty from Plan</button>
            <button class="btn-popout" onclick="openTablePopout('tbl-tl-entry', 'Team Leader Shift Production Entry')">⤢ Popout</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="table-wrap" style="max-height:46vh;">
            <table class="data-grid" id="tbl-tl-entry">
              <thead>
                <tr>
                  <th>Mini Factory</th>
                  <th>Line</th>
                  <th>Product Number</th>
                  <th>Product Name</th>
                  <th class="num">Shift Plan</th>
                  <th class="num">Actual Produced</th>
                  <th class="num">Variance</th>
                  <th class="num">Shift Ach %</th>
                  <th class="num">Scrap / Rej</th>
                  <th class="num">Downtime (min)</th>
                  <th>Remarks</th>
                  <th class="center">4M Issue</th>
                  <th class="center">Workflow Stage</th>
                </tr>
              </thead>
              <tbody id="tb-tl-entry"></tbody>
              <tfoot id="tf-tl-entry"></tfoot>
            </table>
          </div>
        </div>
      </div>

      <!-- SHIFT 4M ISSUES LOGGED (TEAM LEADER VIEW) -->
      <div class="panel" id="pnl-tl-4m">
        <div class="panel-header">
          <div class="panel-title-wrap" onclick="togglePanel('pnl-tl-4m')">
            <span class="collapse-icon">▾</span>
            <span class="panel-title" id="tl-4m-title">Logged 4M Issues &amp; Escalation Remarks (Selected Mini Factory / Shift)</span>
          </div>
          <div class="panel-tools">
            <button class="btn-log" onclick="openTLCommon4MModal()">+ Log 4M Issue</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="table-wrap" style="max-height:26vh;">
            <table class="data-grid" id="tbl-tl-4m">
              <thead>
                <tr>
                  <th>MF / Shift</th>
                  <th>Product</th>
                  <th class="center">4M</th>
                  <th>Root Cause / Issue</th>
                  <th>Action Taken</th>
                  <th class="center">Recoverable</th>
                  <th class="center">Escalation</th>
                  <th class="center">Workflow Stage</th>
                  <th>Reviewer Remarks</th>
                  <th class="center">Edit</th>
                </tr>
              </thead>
              <tbody id="tb-tl-4m"></tbody>
            </table>
          </div>
        </div>
      </div>

      <!-- 3-SHIFT CONSOLIDATED DAY ROLLUP vs MB51 RECONCILIATION -->
      <div class="panel" id="pnl-tl-rollup">
        <div class="panel-header">
          <div class="panel-title-wrap" onclick="togglePanel('pnl-tl-rollup')">
            <span class="collapse-icon">▾</span>
            <span class="panel-title" id="tl-rollup-title">Full-Day 3-Shift Consolidated Summary (Shift A + Shift B + Shift C vs SAP MB51 Day Actual)</span>
          </div>
          <div class="panel-tools">
            <button class="btn-popout" onclick="openTablePopout('tbl-tl-rollup', 'Full-Day 3-Shift Consolidated Summary')">⤢ Popout</button>
            <button class="btn-xs" onclick="exportTableCSV('tbl-tl-rollup', '3Shift_Consolidated_Summary.csv')">CSV</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="table-wrap" style="max-height:36vh;">
            <table class="data-grid" id="tbl-tl-rollup">
              <thead>
                <tr>
                  <th>Mini Factory</th>
                  <th>Product Number</th>
                  <th>Product Name</th>
                  <th class="num">Shift A (Act/Plan)</th>
                  <th class="num">Shift B (Act/Plan)</th>
                  <th class="num">Shift C (Act/Plan)</th>
                  <th class="num">Day Plan Total</th>
                  <th class="num">TL Day Actual</th>
                  <th class="num">Day Ach %</th>
                  <th class="num">SAP MB51 Actual</th>
                </tr>
              </thead>
              <tbody id="tb-tl-rollup"></tbody>
              <tfoot id="tf-tl-rollup"></tfoot>
            </table>
          </div>
        </div>
      </div>
    </div>

    <!-- ================= TAB 11: 6-STAGE APPROVAL & ESCALATION HUB ================= -->
    <div id="view-workflow" class="view-pane">
      <div class="deu-toolbar">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="brand-badge" style="background:linear-gradient(135deg,#d97706,#ea580c);">APPROVAL &amp; ESCALATION HUB</span>
          <span style="font-size:10.5px;font-weight:700;color:var(--text-muted);" id="wf-role-guide">
            Flow: Team Leader (MF/Shift) → Shift Supervisor (Plant Shift) → Production Coordinator (MF Accept/Reject) → MF Manager (4M/Escalation/Recoverability) → Plant Head → Operation Head
          </span>
        </div>

        <div class="panel-tools">
          <button class="btn-xs active" id="btn-wf-mine" onclick="setWorkflowFilterMode('MINE')">Actionable by My Role</button>
          <button class="btn-xs" id="btn-wf-all" onclick="setWorkflowFilterMode('ALL')">All Stages</button>

          <span class="ctrl-lbl">MF:</span>
          <select id="sel-wf-mf" class="slicer" onchange="renderWorkflowTab()">
            <option value="ALL">All MF</option>
            <option value="MF1">MF1</option>
            <option value="MF2">MF2</option>
            <option value="MF3">MF3</option>
            <option value="Machining">Machining</option>
          </select>

          <span class="ctrl-lbl">Shift:</span>
          <select id="sel-wf-shift" class="slicer" onchange="renderWorkflowTab()">
            <option value="ALL">All Shifts</option>
            <option value="A">Shift A</option>
            <option value="B">Shift B</option>
            <option value="C">Shift C</option>
          </select>
        </div>
      </div>

      <div id="wf-status-msg" class="role-status-banner"></div>

      <!-- 6-STAGE PIPELINE STEPPER -->
      <div class="wf-stepper" id="wf-pipeline-stepper"></div>

      <!-- A. SHIFT PRODUCTION ENTRIES VERIFICATION & ACCEPT/REJECT QUEUE -->
      <div class="panel" id="pnl-wf-shifts">
        <div class="panel-header">
          <div class="panel-title-wrap" onclick="togglePanel('pnl-wf-shifts')">
            <span class="collapse-icon">▾</span>
            <span class="panel-title" id="wf-shifts-title">A. Shift Production Entries — Verification, Coordinator Accept/Reject &amp; Escalation Queue</span>
          </div>
          <div class="panel-tools">
            <button class="btn-xs" onclick="exportTableCSV('tbl-wf-shifts', 'Workflow_Shift_Approvals.csv')">CSV</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="table-wrap" style="max-height:38vh;">
            <table class="data-grid" id="tbl-wf-shifts">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>MF / Shift</th>
                  <th>Product</th>
                  <th class="num">Plan</th>
                  <th class="num">Actual</th>
                  <th class="num">Variance</th>
                  <th>TL Remarks</th>
                  <th class="center">Current Stage</th>
                  <th>Approval Trail</th>
                  <th>Your Review Remark</th>
                  <th class="center">Action</th>
                </tr>
              </thead>
              <tbody id="tb-wf-shifts"></tbody>
            </table>
          </div>
        </div>
      </div>

      <!-- B. 4M DEVIATIONS, ROOT CAUSE, ESCALATION & RECOVERABILITY QUEUE -->
      <div class="panel" id="pnl-wf-4m">
        <div class="panel-header">
          <div class="panel-title-wrap" onclick="togglePanel('pnl-wf-4m')">
            <span class="collapse-icon">▾</span>
            <span class="panel-title" id="wf-4m-title">B. 4M Deviations — Coordinator Accept/Reject &amp; Mini Factory Manager 4M Root Cause / Escalation / Recoverability Sign-Off</span>
          </div>
          <div class="panel-tools">
            <button class="btn-xs" onclick="exportTableCSV('tbl-wf-4m', 'Workflow_4M_Approvals.csv')">CSV</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="table-wrap" style="max-height:42vh;">
            <table class="data-grid" id="tbl-wf-4m">
              <thead>
                <tr>
                  <th>MF / Shift</th>
                  <th>Product</th>
                  <th class="center">4M</th>
                  <th>Issues (Root Cause)</th>
                  <th>Action / Recovery Plan</th>
                  <th class="center">Recoverable</th>
                  <th class="center">Escalation</th>
                  <th class="center">Current Stage</th>
                  <th>Reviewer Trail</th>
                  <th>Your Remark</th>
                  <th class="center">Decision / Sign-Off</th>
                </tr>
              </thead>
              <tbody id="tb-wf-4m"></tbody>
            </table>
          </div>
        </div>
      </div>

      <!-- C. AUDIT TRAIL -->
      <div class="panel" id="pnl-wf-audit">
        <div class="panel-header">
          <div class="panel-title-wrap" onclick="togglePanel('pnl-wf-audit')">
            <span class="collapse-icon">▾</span>
            <span class="panel-title">C. Escalation &amp; Approval Audit Trail</span>
          </div>
        </div>
        <div class="panel-body">
          <div class="table-wrap" style="max-height:26vh;">
            <table class="data-grid" id="tbl-wf-audit">
              <thead>
                <tr>
                  <th>Timestamp</th>
                  <th>Type</th>
                  <th>MF / Shift</th>
                  <th>Product</th>
                  <th>Action</th>
                  <th>Stage Transition</th>
                  <th>By (Role)</th>
                  <th>Remark</th>
                </tr>
              </thead>
              <tbody id="tb-wf-audit"></tbody>
            </table>
          </div>
        </div>
      </div>
    </div>

    <!-- ================= TAB 12: USERS & ROLE CREDENTIALS (OP HEAD / PLANT HEAD) ================= -->
    <div id="view-users" class="view-pane">
      <div class="deu-toolbar">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="brand-badge" style="background:linear-gradient(135deg,#059669,#047857);">USER &amp; ROLE ACCESS MANAGEMENT</span>
          <span style="font-size:10.5px;font-weight:700;color:var(--text-muted);">
            Manage dedicated credentials for MF Team Leaders (per MF &amp; Shift), Plant Shift Supervisors, MF Production Coordinators, MF Managers, Plant Head &amp; Operation Head
          </span>
        </div>
        <div class="panel-tools">
          <button class="btn-xs" onclick="loadUsersDirectory()">🔄 Refresh Directory</button>
        </div>
      </div>

      <div id="usr-status-msg" class="role-status-banner"></div>

      <div class="panel" id="pnl-usr-create">
        <div class="panel-header">
          <div class="panel-title-wrap" onclick="togglePanel('pnl-usr-create')">
            <span class="collapse-icon">▾</span>
            <span class="panel-title">Create New Plant / Mini Factory User Account</span>
          </div>
        </div>
        <div class="panel-body" style="padding:10px 12px;">
          <div class="pl-add-grid">
            <div>
              <label class="f-lbl">Username *</label>
              <input type="text" id="usr-new-uname" class="f-inp" placeholder="e.g. tl_mf1_a" />
            </div>
            <div>
              <label class="f-lbl">Full Name *</label>
              <input type="text" id="usr-new-name" class="f-inp" placeholder="Employee Name" />
            </div>
            <div>
              <label class="f-lbl">Role *</label>
              <select id="usr-new-role" class="f-inp" onchange="onNewUserRoleChange()">
                <option value="TEAM_LEADER">1. Team Leader (MF + Shift Only)</option>
                <option value="SHIFT_SUPERVISOR">2. Shift Supervisor (All Plant Shift)</option>
                <option value="PRODUCTION_PLANNER">3. Production Planner (Master/Monthly/Plan)</option>
                <option value="PRODUCTION_COORDINATOR">4. Production Coordinator (MF)</option>
                <option value="MF_MANAGER">5. Mini Factory Manager (MF)</option>
                <option value="PLANT_HEAD">6. Plant Head (All Plant &amp; Bulk Upload)</option>
                <option value="OPERATION_HEAD">7. Operation Head (Executive View)</option>
                <option value="DATA_ADMIN">8. Data Admin (Full Authority)</option>
              </select>
            </div>
            <div>
              <label class="f-lbl">Assigned Mini Factory</label>
              <select id="usr-new-mf" class="f-inp">
                <option value="MF1">MF1</option>
                <option value="MF2">MF2</option>
                <option value="MF3">MF3</option>
                <option value="Machining">Machining</option>
                <option value="ALL">ALL (Plant-Wide)</option>
              </select>
            </div>
            <div>
              <label class="f-lbl">Assigned Shift</label>
              <select id="usr-new-shift" class="f-inp">
                <option value="A">Shift A</option>
                <option value="B">Shift B</option>
                <option value="C">Shift C</option>
                <option value="ALL">ALL Shifts</option>
              </select>
            </div>
            <div>
              <label class="f-lbl">Initial Password (Optional)</label>
              <input type="password" id="usr-new-pass" class="f-inp" placeholder="Optional (not required for login)" autocomplete="new-password" />
            </div>
          </div>
          <div style="display:flex;justify-content:flex-end;margin-top:8px;">
            <button class="btn-save" onclick="createUserFromPanel()">+ Create User Account</button>
          </div>
        </div>
      </div>

      <div class="panel" id="pnl-usr-list">
        <div class="panel-header">
          <div class="panel-title-wrap" onclick="togglePanel('pnl-usr-list')">
            <span class="collapse-icon">▾</span>
            <span class="panel-title">Active Role Accounts Directory</span>
          </div>
          <div class="panel-tools">
            <input type="text" id="inp-usr-search" class="search-inp" placeholder="Search user / role / MF..." oninput="renderUsersTable()" />
          </div>
        </div>
        <div class="panel-body">
          <div class="table-wrap" style="max-height:52vh;">
            <table class="data-grid" id="tbl-users">
              <thead>
                <tr>
                  <th>Username</th>
                  <th>Full Name</th>
                  <th>Role</th>
                  <th class="center">Mini Factory</th>
                  <th class="center">Shift</th>
                  <th class="center">Status</th>
                  <th>Reset Password</th>
                  <th class="center">Actions</th>
                </tr>
              </thead>
              <tbody id="tb-users"></tbody>
            </table>
          </div>
        </div>
      </div>
    </div>

    <!-- TAB 13: ROLE-BASED DATA ENTRY & UPLOADS HUB -->
    <div id="view-data-hub" class="view-pane">
      <div class="dh-header-bar">
        <div>
          <div class="dh-title">Data Entry &amp; Excel Upload Hub</div>
          <div class="dh-sub" id="dh-sub-meta">Direct front-end data entry, Excel upload &amp; template download categorized by frequency (Master / Monthly / Daily)</div>
        </div>
        <div class="dh-header-actions">
          <span class="dh-role-chip" id="dh-role-chip">--</span>
          <button type="button" class="dh-btn dh-btn-primary" id="dh-btn-bulk-folder" onclick="openInputFolderModal()" style="display:none;">Upload Entire Input Folder</button>
        </div>
      </div>

      <div class="dh-cat-tabs" role="tablist" aria-label="Dataset frequency categories">
        <button type="button" class="dh-cat-btn active" data-cat="MASTER" onclick="setDataHubCategory('MASTER', this)">Master Data <span class="dh-cat-cnt" id="dh-cnt-master">1</span></button>
        <button type="button" class="dh-cat-btn" data-cat="MONTHLY" onclick="setDataHubCategory('MONTHLY', this)">Monthly Data (Editable) <span class="dh-cat-cnt" id="dh-cnt-monthly">7</span></button>
        <button type="button" class="dh-cat-btn" data-cat="DAILY" onclick="setDataHubCategory('DAILY', this)">Daily Data <span class="dh-cat-cnt" id="dh-cnt-daily">7</span></button>
      </div>

      <div class="dh-monthly-note" id="dh-monthly-note" style="display:none;">
        Monthly figures can be edited or updated anytime whenever changes occur. Every save updates the workbook immediately and refreshes the dashboard calculations.
      </div>

      <div class="dh-dataset-grid" id="dh-dataset-grid"></div>

      <div class="panel dh-workspace" id="dh-workspace">
        <div class="panel-hdr dh-ws-hdr">
          <div class="dh-ws-title-wrap">
            <span class="dh-ws-code" id="dh-ws-code">--</span>
            <div>
              <div class="dh-ws-title" id="dh-ws-title">Select a dataset above</div>
              <div class="dh-ws-meta" id="dh-ws-meta">--</div>
            </div>
          </div>
          <div class="dh-ws-actions">
            <span class="dh-access-badge" id="dh-ws-access">--</span>
            <button type="button" class="dh-btn" id="dh-btn-template" onclick="downloadDataHubTemplate()">Download Template (.xlsx)</button>
            <button type="button" class="dh-btn" id="dh-btn-upload" onclick="triggerDataHubUpload()">Upload Excel (.xlsx)</button>
            <input type="file" id="inp-dh-upload" accept=".xlsx,.xls,.xlsm,.csv" style="display:none;" onchange="handleDataHubFileUpload(this.files)" />
            <button type="button" class="dh-btn" id="dh-btn-add-row" onclick="addDataHubEmptyRow()">+ Add Row</button>
            <button type="button" class="dh-btn dh-btn-primary" id="dh-btn-save" onclick="saveDataHubDataset()">Save Changes</button>
          </div>
        </div>

        <div class="panel-body open dh-ws-body">
          <div id="dh-status-banner" class="role-status-banner"></div>

          <div class="dh-toolbar-row">
            <div class="dh-sheet-tabs" id="dh-sheet-tabs"></div>
            <div class="dh-filter-wrap">
              <input type="text" id="dh-search-inp" class="f-inp dh-search-inp" placeholder="Search part, description, date, employee..." oninput="renderDataHubTable()" />
              <input type="date" id="dh-date-filter" class="f-inp dh-date-filter" style="display:none;" onchange="renderDataHubTable()" title="Filter rows by date" />
              <button type="button" class="dh-btn dh-btn-sm" id="dh-btn-clear-filter" onclick="clearDataHubFilters()" style="display:none;">Clear</button>
            </div>
          </div>

          <div class="dh-quick-add" id="dh-quick-add" style="display:none;"></div>

          <div class="dh-table-scroll" id="dh-table-wrap">
            <table class="dh-table" id="dh-table">
              <thead id="dh-thead"></thead>
              <tbody id="dh-tbody"></tbody>
            </table>
          </div>
          <div class="dh-table-footer" id="dh-table-footer"></div>
        </div>
      </div>
    </div>

  </main>

  <!-- FOOTER NOTE -->
  <footer class="footer-note">
    <span><strong>Rule:</strong> Coverage &lt; 3 days must be included in Daily Monitoring; remove after coverage &gt; 6 days. Plant Stock from MB52.xlsx; Actual Receipts from MB51 (101 &amp; 102). All data loaded from single <code>/Input</code> folder + SQLite DB.</span>
    <span>Executive Production &amp; RMPM Monitoring Presentation</span>
  </footer>
    </div><!-- /.app-main -->
  </div><!-- /.app-shell -->

  <!-- THEME-MATCHED FLOATING CALLOUT FACILITY -->
  <button class="callout-fab" id="btn-callout-fab" onclick="toggleCalloutDrawer()" title="Add or View Callout Notes Anywhere on Dashboard">
    💬 Callout Note <span class="pill blue" style="background:rgba(255,255,255,0.2);color:#fff;" id="callout-badge-cnt">0</span>
  </button>

  <div class="callout-drawer" id="callout-drawer">
    <div class="callout-drawer-hdr">
      <span>💬 Dashboard Callout &amp; Quick Input</span>
      <button class="btn-xs" onclick="toggleCalloutDrawer()">✕</button>
    </div>
    <div class="callout-drawer-body">
      <div>
        <label class="f-lbl">Target Section / Context</label>
        <select id="co-section" class="f-inp">
          <option value="chart-deu-plant">1A. Plant Level — Cumulative Graph</option>
          <option value="chart-deu-plant-daily">1B. Plant Level — Daily Graph</option>
          <option value="chart-deu-week">2. Week-Wise Rollover Gantt</option>
          <option value="chart-deu-mf-M1">3A. MF1 (M1) Graph</option>
          <option value="chart-deu-mf-M2">3B. MF2 (M2) Graph</option>
          <option value="chart-deu-mf-M3">3C. MF3 (M3) Graph</option>
          <option value="chart-deu-mf-MC">3D. Machining (M/C) Graph</option>
          <option value="4M & Escalation">4M &amp; Escalation</option>
          <option value="Manpower">Manpower</option>
        </select>
      </div>
      <div>
        <label class="f-lbl">Callout Input / Note</label>
        <textarea id="co-text" class="f-inp" style="min-height:48px;" placeholder="Type observation, action note, or input for this view..."></textarea>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:6px;">
        <button class="btn-save" onclick="addDashboardCallout()">+ Add Callout</button>
      </div>
      <div style="border-top:1px solid var(--border);padding-top:6px;display:flex;flex-direction:column;gap:6px;" id="callout-items-list"></div>
    </div>
  </div>

  <!-- FULL-SCREEN TABLE & GRAPH POPOUT MODAL (WITH SYNCED GLOBAL FILTERS) -->
  <div class="popout-backdrop" id="modal-popout" onclick="if(event.target===this) closeTablePopout()">
    <div class="popout-window">
      <div class="popout-hdr">
        <div class="popout-title" id="popout-win-title">Popout View</div>
        <div class="panel-tools">
          <span class="ctrl-lbl">Metric:</span>
          <button class="btn-xs active" id="btn-pop-val" onclick="setPopoutUnit('VAL')">Value (INR)</button>
          <button class="btn-xs" id="btn-pop-qty" onclick="setPopoutUnit('QTY')">Quantity (Nos)</button>
          <input type="text" id="inp-popout-search" class="search-inp" style="width:170px;margin-left:6px;" placeholder="Search inside popout..." oninput="filterPopoutTable()" />
          <button class="btn-xs" id="btn-popout-csv">Export CSV</button>
          <button class="btn-xs ppt-snap-ctrl" id="btn-popout-png" style="display:none;" onclick="exportPopoutChartPng()">📸 Export PNG</button>
          <button class="btn-xs" style="background:var(--red);color:#fff;border-color:var(--red);" onclick="closeTablePopout()">✕ Close (Esc)</button>
        </div>
      </div>
      <div class="popout-filter-strip" id="popout-filter-strip">
        <div class="tfb-item">
          <label for="sel-pop-date">Report Date</label>
          <select id="sel-pop-date" class="slicer" style="min-width:140px;" onchange="onPopoutDateChange(this.value)"></select>
        </div>
        <div class="tfb-range-group">
          <div class="tfb-item">
            <label for="inp-pop-start">Start</label>
            <input type="date" id="inp-pop-start" class="date-range-input" onchange="onPopoutRangeChange()" />
          </div>
          <div class="tfb-item">
            <label for="inp-pop-end">End</label>
            <input type="date" id="inp-pop-end" class="date-range-input" onchange="onPopoutRangeChange()" />
          </div>
          <div class="tfb-presets">
            <button type="button" class="range-preset-btn" id="btn-pop-rng-mtd" onclick="onPopoutPreset('MTD')">MTD</button>
            <button type="button" class="range-preset-btn" id="btn-pop-rng-l7d" onclick="onPopoutPreset('L7D')">L7D</button>
            <button type="button" class="range-preset-btn" id="btn-pop-rng-l14d" onclick="onPopoutPreset('L14D')">L14D</button>
            <button type="button" class="range-preset-btn" id="btn-pop-rng-all" onclick="onPopoutPreset('ALL')">All</button>
          </div>
        </div>
        <div class="tfb-item">
          <label for="sel-pop-mf">Mini Factory</label>
          <select id="sel-pop-mf" class="slicer" onchange="onPopoutScopeFilterChange()">
            <option value="ALL">All MF</option>
          </select>
        </div>
        <div class="tfb-item">
          <label for="sel-pop-line">Line</label>
          <select id="sel-pop-line" class="slicer" onchange="onPopoutScopeFilterChange()">
            <option value="ALL">All Lines</option>
          </select>
        </div>
        <div class="tfb-item">
          <label for="sel-pop-plan-mode">Plan Mode</label>
          <select id="sel-pop-plan-mode" class="slicer" onchange="onPopoutGlobalFilterChange()">
            <option value="BOTH">Both (Prod + Prorata)</option>
            <option value="PROD">Production Plan</option>
            <option value="PRORATA">Prorata Plan</option>
          </select>
        </div>
        <div class="tfb-item">
          <label for="sel-pop-target-src">Target Src</label>
          <select id="sel-pop-target-src" class="slicer" onchange="onPopoutGlobalFilterChange()">
            <option value="SHEET">Prod Plan Sheet</option>
            <option value="AUTO">Auto (Prod Plan)</option>
            <option value="CRM">CRM Rollover Only</option>
          </select>
        </div>
        <div class="tfb-item">
          <label for="sel-pop-scale">Scale</label>
          <select id="sel-pop-scale" class="slicer" onchange="onPopoutGlobalFilterChange()">
            <option value="M">mINR</option>
            <option value="L">₹ Lakhs</option>
            <option value="CR">₹ Cr</option>
            <option value="RAW">Exact</option>
          </select>
        </div>
      </div>
      <div class="popout-body" id="popout-win-body"></div>
    </div>
  </div>

  <!-- 4M USER INPUT / EDIT MODAL -->
  <div class="modal-backdrop" id="modal-4m">
    <div class="modal-card">
      <div class="modal-hdr">
        <span id="modal-4m-title">Add / Edit 4M Deviation, Action Plan &amp; Escalation</span>
        <button class="btn-xs" onclick="close4MModal()">✕ Close</button>
      </div>
      <div class="modal-body">
        <div class="full" id="m-4m-status-msg" style="display:none;padding:7px 10px;border-radius:6px;font-size:11px;font-weight:700;"></div>
        <input type="hidden" id="m-entry-id" />
        <input type="hidden" id="m-key" />
        <input type="hidden" id="m-level" />
        <input type="hidden" id="m-shift" />
        <input type="hidden" id="m-entry-date" />
        <div>
          <label class="f-lbl">Report Date (Deviation Day)</label>
          <input type="date" id="m-report-date" class="f-inp" />
        </div>
        <div>
          <label class="f-lbl">Mini Factory</label>
          <input type="text" id="m-mf" class="f-inp" readonly />
        </div>
        <div class="full">
          <label class="f-lbl">Scope (All Products vs Specific Product)</label>
          <select id="m-scope" class="f-inp" onchange="on4MScopeChange()">
            <option value="ALL">All Products (Common Issue — e.g., Power Failure)</option>
            <option value="PART">Specific Product Number</option>
          </select>
        </div>
        <div>
          <label class="f-lbl">Product Number</label>
          <select id="m-part-sel" class="f-inp" onchange="on4MPartSelectChange()">
            <option value="ALL">ALL (All Products)</option>
          </select>
          <input type="hidden" id="m-part" />
        </div>
        <div>
          <label class="f-lbl">Product Name (Separate Field)</label>
          <input type="text" id="m-name" class="f-inp" placeholder="All Products (Common) or Product Name" />
        </div>
        <div>
          <label class="f-lbl">4M Category (Man / Machine / Material / Method)</label>
          <select id="m-4m" class="f-inp">
            <option value="Machine">Machine</option>
            <option value="Material">Material</option>
            <option value="Man">Man</option>
            <option value="Method">Method</option>
          </select>
        </div>
        <div>
          <label class="f-lbl">Is Loss Recoverable?</label>
          <select id="m-rec" class="f-inp">
            <option value="Yes">Yes (Recoverable)</option>
            <option value="No">No (Unrecoverable Loss)</option>
          </select>
        </div>
        <div class="full">
          <label class="f-lbl">Issues (Root Cause for Delta)</label>
          <textarea id="m-issues" class="f-inp" placeholder="Describe the specific issue causing the production shortfall..."></textarea>
        </div>
        <div class="full">
          <label class="f-lbl">Action Taken / Recovery Plan</label>
          <textarea id="m-action" class="f-inp" placeholder="Describe corrective action &amp; recovery plan..."></textarea>
        </div>
        <div>
          <label class="f-lbl">Who is Responsible</label>
          <input type="text" id="m-resp" class="f-inp" placeholder="Owner name / Department" />
        </div>
        <div>
          <label class="f-lbl">Target Date</label>
          <input type="date" id="m-target" class="f-inp" />
        </div>
        <div>
          <label class="f-lbl">Escalation Required To</label>
          <select id="m-esc" class="f-inp">
            <option value="None">None (Within Plant Control)</option>
            <option value="Plant Head">Plant Head</option>
            <option value="MD / CEO">MD / CEO</option>
            <option value="Maintenance Head">Maintenance Head</option>
            <option value="Supply Chain / Purchase">Supply Chain / Purchase</option>
            <option value="Quality Head">Quality Head</option>
            <option value="Customer">Customer</option>
          </select>
        </div>
        <div>
          <label class="f-lbl">Status</label>
          <select id="m-status" class="f-inp">
            <option value="Open">Open</option>
            <option value="In Progress">In Progress</option>
            <option value="Closed">Closed</option>
          </select>
        </div>
        <div class="full" id="m-mfm-remark-wrap" style="display:none;">
          <label class="f-lbl">Mini Factory Manager Escalation / Recoverability Remark</label>
          <textarea id="m-mfm-remark" class="f-inp" placeholder="Add Mini Factory Manager final root-cause / recoverability / escalation remark before forwarding to Plant Head..."></textarea>
        </div>
      </div>
      <div class="modal-ftr">
        <button class="btn-del" id="btn-del-4m" style="display:none;" onclick="delete4MModal()">🗑 Delete Entry</button>
        <div style="margin-left:auto;display:flex;gap:6px;">
          <button class="btn-xs" onclick="close4MModal()">Cancel</button>
          <button class="btn-save" id="btn-save-4m-mfm" style="display:none;background:var(--blue);" onclick="save4MModal(true)">✓ Finalize &amp; Escalate to Plant Head</button>
          <button class="btn-save" id="btn-save-4m" onclick="save4MModal(false)">Save 4M Action</button>
        </div>
      </div>
    </div>
  </div>

  <!-- TODAY'S MORNING ESCALATION MODAL (v40) -->
  <div class="modal-backdrop" id="modal-today-esc" onclick="if(event.target===this) closeTodayEscModal()">
    <div class="modal-card" style="max-width:680px;">
      <div class="modal-hdr">
        <span id="modal-tp-esc-title">Add / Edit Morning Meeting Escalation</span>
        <button type="button" class="btn-xs" onclick="closeTodayEscModal()">✕</button>
      </div>
      <div class="modal-body">
        <input type="hidden" id="tp-esc-id" />
        <input type="hidden" id="tp-esc-level" value="PART" />
        <div id="tp-esc-err" class="role-status-banner"></div>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;margin-bottom:8px;">
          <div>
            <label class="f-lbl">Plan Date *</label>
            <input type="date" id="tp-esc-date" class="f-inp" />
          </div>
          <div>
            <label class="f-lbl">Mini Factory *</label>
            <select id="tp-esc-mf" class="f-inp">
              <option value="MF1">MF1</option>
              <option value="MF2">MF2</option>
              <option value="MF3">MF3</option>
              <option value="Machining">Machining</option>
            </select>
          </div>
          <div>
            <label class="f-lbl">Risk Category</label>
            <select id="tp-esc-risk" class="f-inp">
              <option value="Material">Material</option>
              <option value="Machine">Machine</option>
              <option value="Man">Man</option>
              <option value="Method">Method</option>
              <option value="Quality">Quality</option>
              <option value="Tooling">Tooling</option>
              <option value="Logistics">Logistics</option>
              <option value="Other">Other</option>
            </select>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 2fr;gap:8px;margin-bottom:8px;">
          <div>
            <label class="f-lbl">Product Number (or ALL)</label>
            <input type="text" id="tp-esc-part" class="f-inp" placeholder="ALL" />
          </div>
          <div>
            <label class="f-lbl">Product Name</label>
            <input type="text" id="tp-esc-pname" class="f-inp" placeholder="MiniFactory Summary or Product Name" />
          </div>
        </div>
        <div style="margin-bottom:8px;">
          <label class="f-lbl">Issue / Bottleneck *</label>
          <textarea id="tp-esc-issue" class="f-inp" rows="2" placeholder="Describe the bottleneck or risk impacting today's production plan..."></textarea>
        </div>
        <div style="margin-bottom:8px;">
          <label class="f-lbl">Management Intervention Required</label>
          <textarea id="tp-esc-intervention" class="f-inp" rows="2" placeholder="Decision, expediting, overtime, or support required..."></textarea>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;margin-bottom:8px;">
          <div>
            <label class="f-lbl">Escalated To</label>
            <input type="text" id="tp-esc-to" class="f-inp" placeholder="Plant Head / SCM / Maint" />
          </div>
          <div>
            <label class="f-lbl">Action Owner</label>
            <input type="text" id="tp-esc-owner" class="f-inp" placeholder="Responsible person" />
          </div>
          <div>
            <label class="f-lbl">Target Time</label>
            <input type="text" id="tp-esc-target" class="f-inp" placeholder="e.g. 11:30 IST" />
          </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          <div>
            <label class="f-lbl">Priority</label>
            <select id="tp-esc-priority" class="f-inp">
              <option value="Critical">Critical</option>
              <option value="High">High</option>
              <option value="Medium">Medium</option>
            </select>
          </div>
          <div>
            <label class="f-lbl">Status</label>
            <select id="tp-esc-status" class="f-inp">
              <option value="Escalated">Escalated</option>
              <option value="In Progress">In Progress</option>
              <option value="Mitigated">Mitigated</option>
              <option value="Closed">Closed</option>
            </select>
          </div>
        </div>
      </div>
      <div class="modal-ftr">
        <button type="button" class="btn-del" id="btn-del-tp-esc" style="display:none;" onclick="deleteTodayEscModal()">🗑 Delete Escalation</button>
        <div style="margin-left:auto;display:flex;gap:6px;">
          <button type="button" class="btn-xs" onclick="closeTodayEscModal()">Cancel</button>
          <button type="button" class="btn-save" onclick="saveTodayEscModal()">Save Escalation</button>
        </div>
      </div>
    </div>
  </div>

  <!-- INPUT FOLDER & MONTHLY DATABASE MANAGER MODAL (MATCHING ATTACHMENT UI) -->
  <div class="modal-backdrop" id="modal-input-folder" onclick="if(event.target===this) closeInputFolderModal()">
    <div class="modal-card ifm-card">
      <div class="ifm-hdr">
        <div class="ifm-hdr-left">
          <div class="ifm-hdr-icon">📑</div>
          <div>
            <div class="ifm-hdr-title">Input Folder &amp; Monthly Database Manager</div>
            <div class="ifm-hdr-sub" id="ifm-hdr-sub-lbl">Active Period: Dec 2026 — Required Excel inputs &amp; outputs stored per month in SQLite DB</div>
          </div>
        </div>
        <button class="btn-xs" onclick="closeInputFolderModal()" title="Close">✕</button>
      </div>

      <div class="ifm-body">
        <!-- MONTHLY / YEARLY DATABASE ARCHIVE NAVIGATOR -->
        <div class="ifm-period-bar">
          <div class="ifm-period-top">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span style="font-size:10.5px;font-weight:800;color:var(--blue);text-transform:uppercase;">📅 Monthly Databases by Year:</span>
              <select id="ifm-year-filter" class="slicer" onchange="renderModalPeriodChips()"></select>
            </div>
            <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
              <span style="font-size:10px;font-weight:700;color:var(--text-muted);">Create / Open:</span>
              <select id="ifm-new-year" class="slicer">
                <option value="2024">2024</option>
                <option value="2025">2025</option>
                <option value="2026" selected>2026</option>
                <option value="2027">2027</option>
                <option value="2028">2028</option>
                <option value="2029">2029</option>
                <option value="2030">2030</option>
              </select>
              <select id="ifm-new-month" class="slicer">
                <option value="01">Jan</option>
                <option value="02">Feb</option>
                <option value="03">Mar</option>
                <option value="04">Apr</option>
                <option value="05">May</option>
                <option value="06">Jun</option>
                <option value="07">Jul</option>
                <option value="08">Aug</option>
                <option value="09">Sep</option>
                <option value="10">Oct</option>
                <option value="11">Nov</option>
                <option value="12" selected>Dec</option>
              </select>
              <button class="btn-save" style="padding:4px 10px;font-size:10.5px;" onclick="createOrOpenMonthDatabase()">+ Open / Create Month</button>
            </div>
          </div>
          <div class="ifm-period-chips" id="ifm-period-chips"></div>
        </div>

        <!-- COMMON INPUT FOLDER BANNER (SCREENSHOT 1) -->
        <div class="ifm-folder-banner">
          <div class="ifm-folder-banner-top">
            <div>
              <div class="ifm-folder-banner-title">📁 COMMON INPUT FOLDER (<span id="ifm-active-period-badge">DEC 2026</span>)</div>
              <div style="font-size:10.5px;color:var(--text-muted);margin-top:2px;">Upload an entire monthly folder below — only files matching required input names are uploaded; unrelated files in the folder are ignored automatically.</div>
            </div>
            <button class="ifm-btn-reload" onclick="reloadActivePeriodData()">🔄 Reload from Folder &amp; DB</button>
          </div>
          <div class="ifm-path-box" id="input-folder-path-lbl">/Input/Periods/2026-12</div>
        </div>

        <!-- TWO SIDE-BY-SIDE DASHED DROPZONES (SCREENSHOT 1) -->
        <div class="ifm-drop-grid" id="ifm-drop-grid">
          <div class="ifm-dropzone ifm-drop-green" id="ifm-folder-dropzone" onclick="triggerFolderUploadPicker()" title="Select a folder containing your monthly Excel files and Manpower Data subfolders">
            <div class="ifm-drop-icon">📂</div>
            <div class="ifm-drop-title">Upload Entire Input Folder</div>
            <div class="ifm-drop-desc">Pick one folder containing your Excel inputs (and Manpower Data subfolders). Only files whose names match requirements will be uploaded.</div>
            <input type="file" id="inp-upload-folder" webkitdirectory directory multiple style="display:none;" onchange="handleFolderOrFileUpload(this.files, true)" />
          </div>

          <div class="ifm-dropzone ifm-drop-indigo" id="ifm-files-dropzone" onclick="triggerFilesUploadPicker()" title="Select one or more matching Excel workbooks">
            <div class="ifm-drop-icon">⬆️</div>
            <div class="ifm-drop-title">Upload Individual / Multiple Files</div>
            <div class="ifm-drop-desc">Select one or more .xlsx files authorized for your role.</div>
            <input type="file" id="inp-upload-files" multiple accept=".xlsx,.xls,.xlsm,.csv" style="display:none;" onchange="handleFolderOrFileUpload(this.files, false)" />
          </div>
        </div>

        <div id="upload-status-msg" class="ifm-status-banner"></div>

        <!-- STANDARD INPUT FILES 4-COLUMN STATUS CARDS (SCREENSHOT 1) -->
        <div>
          <div class="ifm-sec-hdr">
            <span>EXCEL FILES IN ACTIVE MONTH (<span id="ifm-loaded-count-lbl">0 / 11</span> REQUIRED INPUTS)</span>
            <span id="ifm-files-summary-counts" style="color:var(--blue);">Manpower: MF1(0) | MF2(0) | MF3(0) | Machining(0)</span>
          </div>
          <div class="ifm-files-grid" id="ifm-standard-files-grid"></div>
        </div>

        <!-- LIVE PERSISTENT SQLITE DATABASE STORES (SCREENSHOT 1 BOTTOM CARDS) -->
        <div>
          <div class="ifm-sec-hdr">
            <span>LIVE PERSISTENT SQLITE DATABASE STORES FOR <span id="ifm-db-period-lbl">DEC 2026</span> (AUTO-SAVED, NO XLSX ROLLOVER FILE GENERATED)</span>
          </div>
          <div class="ifm-db-grid" id="ifm-db-stores-grid"></div>
        </div>

        <!-- STORED FILES LIST FOR ACTIVE MONTH -->
        <details style="border:1px solid var(--border);border-radius:7px;padding:6px 10px;background:var(--bg-card);">
          <summary style="cursor:pointer;font-size:11px;font-weight:800;color:var(--text-main);">View All Stored Files in Active Month Folder (<span id="ifm-all-files-cnt">0</span>)</summary>
          <div class="table-wrap" style="max-height:220px;margin-top:8px;border:1px solid var(--border);border-radius:5px;">
            <table class="data-grid">
              <thead>
                <tr>
                  <th>File Name (Relative to Active Month)</th>
                  <th class="num">Size</th>
                  <th>Last Modified</th>
                  <th class="center">Action</th>
                </tr>
              </thead>
              <tbody id="input-folder-files-tbody"></tbody>
            </table>
          </div>
        </details>
      </div>

      <div class="modal-ftr">
        <span style="font-size:10.5px;color:var(--text-muted);" id="ifm-footer-status">Upload your monthly Excel folder above to populate &amp; save this month's database.</span>
        <button class="btn-save" onclick="closeInputFolderModal()">Done</button>
      </div>
    </div>
  </div>
`;

export default function App() {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (containerRef.current && !containerRef.current.hasChildNodes()) {
      containerRef.current.innerHTML = DASHBOARD_MARKUP;
      bootDashboardEngine();
    }
  }, []);

  return <div ref={containerRef} style={{ display: "contents" }} />;
}
