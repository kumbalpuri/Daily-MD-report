import os
import re
import json
import socket
import webbrowser
from datetime import datetime, date, timedelta
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse

import pandas as pd
import numpy as np


# ==============================================================================
# 1. CONFIGURATION & DECEMBER 2026 INPUT PATH
# ==============================================================================
INPUT_DIR = r"C:\01 KSPG\2 MIS\Dec 2026\Daily Production MIS\Input"
if not os.path.exists(INPUT_DIR):
    fallback_dirs = [
        r"C:\01 KSPG\7 Digitization\Daily Report\Nov 2026\Universal\Input",
        os.path.dirname(os.path.abspath(__file__)),
    ]
    INPUT_DIR = next((d for d in fallback_dirs if os.path.exists(d)), os.path.dirname(os.path.abspath(__file__)))

OUT_DIR = os.path.dirname(INPUT_DIR) if os.path.basename(INPUT_DIR).lower() == "input" else INPUT_DIR
OUTPUT_HTML = os.path.join(OUT_DIR, "Executive_Summary_II.html")
OUTPUT_CRM_XLSX = os.path.join(OUT_DIR, "CRM_Weekly_Rollover_Plan.xlsx")
DEVIATION_XLSX = os.path.join(INPUT_DIR, "Executive_4M_Deviation_Log.xlsx")
TODAY_ESC_XLSX = os.path.join(INPUT_DIR, "Morning_Plan_Escalations.xlsx")
MANPOWER_DIR = os.path.join(INPUT_DIR, "Manpower Data")

EXACT_FILES = {
    "crm": ["CRM.xlsx", "CRM.xls", "CRM.xlsm"],
    "prod_plan": ["Production Plan.xlsx"],
    "demand": ["Demand.xlsx"],
    "calendar": ["Calendar.xlsx", "Calendar.xls", "Calendar.xlsm"],
    "exchange": ["Exchange Rate.xlsx"],
    "master": ["Master.xlsx"],
    "mb51": ["Mb51.xlsx", "MB51.xlsx", "Mb51.xls", "MB51.xls", "MF51.xlsx", "Mf51.xlsx"],
    "mb52": ["MB52.xlsx", "Mb52.xlsx", "mb52.xls", "MB52.xls"],
    "price": ["Price.xlsx"],
    "rmpm": ["Critical_RMPM_Input.xlsx"],  # Strictly Critical_RMPM_Input.xlsx only
    "manpower_req": ["Manpower Requirement.xlsx", "Manpower_Requirement.xlsx"],
}

INVALID_MF_NAMES = {
    "", "NAN", "NONE", "NULL", "UNMAPPED", "UNMAPPED MF", "UNASSIGNED",
    "YES", "NO", "TRUE", "FALSE", "0", "1", "-", "TOTAL", "SUBTOTAL"
}


def is_valid_mf(mf_val):
    if mf_val is None:
        return False
    s = str(mf_val).strip()
    if not s or s.upper() in INVALID_MF_NAMES:
        return False
    return True


def resolve_exact_file(directory, target_candidates, required=True):
    if isinstance(target_candidates, str):
        target_candidates = [target_candidates]
    if not os.path.exists(directory):
        if required:
            raise FileNotFoundError(f"Input directory not found: {directory}")
        return None

    norm_targets = [os.path.splitext(t)[0].strip().lower() for t in target_candidates]
    for fname in os.listdir(directory):
        if fname.startswith("~$"):
            continue
        base, ext = os.path.splitext(fname)
        if ext.lower() in (".xlsx", ".xls", ".xlsm") and base.strip().lower() in norm_targets:
            return os.path.join(directory, fname)

    if required:
        raise FileNotFoundError(f"Required input file {target_candidates} not found in {directory}")
    return None


def find_col(df, candidates, required=False, file_label=""):
    norm_map = {re.sub(r"\s+", " ", str(c)).strip().lower(): c for c in df.columns}
    for cand in candidates:
        key = re.sub(r"\s+", " ", cand).strip().lower()
        if key in norm_map:
            return norm_map[key]
    for cand in candidates:
        key = re.sub(r"\s+", " ", cand).strip().lower()
        for norm_col, orig_col in norm_map.items():
            if key in norm_col:
                return orig_col
    if required:
        raise KeyError(f"Missing column {candidates} in {file_label}. Actual columns: {list(df.columns)}")
    return None


def read_excel_smart_header(filepath, expected_keywords, max_scan_rows=30):
    xl = pd.ExcelFile(filepath)
    expected_norm = [re.sub(r"\s+", " ", k).strip().lower() for k in expected_keywords]

    for sheet in xl.sheet_names:
        preview = pd.read_excel(filepath, sheet_name=sheet, header=None, nrows=max_scan_rows)
        if preview.empty:
            continue
        for row_idx in range(len(preview)):
            row_vals = [
                re.sub(r"\s+", " ", str(v)).strip().lower()
                for v in preview.iloc[row_idx].values
                if pd.notna(v)
            ]
            matches = sum(1 for kw in expected_norm if any(kw == rv or kw in rv for rv in row_vals))
            if matches >= 2:
                df = pd.read_excel(filepath, sheet_name=sheet, header=row_idx)
                return df.dropna(how="all").reset_index(drop=True)

    return pd.read_excel(filepath)


def read_all_production_plan_sheets(filepath):
    xl = pd.ExcelFile(filepath)
    expected_norm = ["date", "mini factory", "product number", "product name", "total"]
    consolidated_frames = []

    for sheet in xl.sheet_names:
        preview = pd.read_excel(filepath, sheet_name=sheet, header=None, nrows=25)
        if preview.empty:
            continue

        header_idx = None
        for row_idx in range(len(preview)):
            row_vals = [
                re.sub(r"\s+", " ", str(v)).strip().lower()
                for v in preview.iloc[row_idx].values
                if pd.notna(v)
            ]
            matches = sum(1 for kw in expected_norm if any(kw == rv or kw in rv for rv in row_vals))
            if matches >= 2:
                header_idx = row_idx
                break

        if header_idx is None:
            continue

        df_s = pd.read_excel(filepath, sheet_name=sheet, header=header_idx).dropna(how="all").reset_index(drop=True)
        if df_s.empty:
            continue

        c_date = find_col(df_s, ["Date", "Plan Date", "Posting Date"])
        c_mf = find_col(df_s, ["Mini Factory", "Minifactory", "Mini-Factory", "MF", "Plant"])
        c_part = find_col(df_s, ["Product Number", "Part Number", "Part #", "Material Number", "Material"])
        c_name = find_col(df_s, ["Product Name / Shifts", "Product Name", "Description", "Products"])
        c_tot = find_col(df_s, ["Total", "Production Plan", "Plan", "Plan Qty"])

        if not c_part:
            continue

        sub = pd.DataFrame()
        sub["Part"] = clean_part(df_s[c_part])

        if c_mf:
            raw_mf = df_s[c_mf].replace({"": np.nan, "nan": np.nan, "None": np.nan}).ffill()
            mf_clean = clean_str(raw_mf)
            sub["Mini_Factory"] = np.where(mf_clean.apply(is_valid_mf), mf_clean, str(sheet).strip())
        else:
            sub["Mini_Factory"] = str(sheet).strip()

        sub["Product_Name"] = clean_str(df_s[c_name]) if c_name else ""

        def _norm_sh_hdr(c):
            return re.sub(r"[-_\s]+", " ", str(c)).strip().upper()
        sh_a_names = {"A", "SHIFT A", "A SHIFT", "SHIFT 1", "1ST SHIFT", "S1", "SHIFT A PLAN", "PLAN A", "SHIFT A QTY"}
        sh_b_names = {"B", "SHIFT B", "B SHIFT", "SHIFT 2", "2ND SHIFT", "S2", "SHIFT B PLAN", "PLAN B", "SHIFT B QTY"}
        sh_c_names = {"C", "SHIFT C", "C SHIFT", "SHIFT 3", "3RD SHIFT", "S3", "SHIFT C PLAN", "PLAN C", "SHIFT C QTY"}
        col_sh_a = next((col for col in df_s.columns if _norm_sh_hdr(col) in sh_a_names), None)
        col_sh_b = next((col for col in df_s.columns if _norm_sh_hdr(col) in sh_b_names), None)
        col_sh_c = next((col for col in df_s.columns if _norm_sh_hdr(col) in sh_c_names), None)
        shift_candidates = [c for c in (col_sh_a, col_sh_b, col_sh_c) if c is not None]
        sub["Shift_A_Qty"] = to_num(df_s[col_sh_a]) if col_sh_a is not None else 0.0
        sub["Shift_B_Qty"] = to_num(df_s[col_sh_b]) if col_sh_b is not None else 0.0
        sub["Shift_C_Qty"] = to_num(df_s[col_sh_c]) if col_sh_c is not None else 0.0
        shift_sum = df_s[shift_candidates].apply(to_num).sum(axis=1) if shift_candidates else pd.Series(0.0, index=df_s.index)

        if c_tot is not None:
            tot_series = to_num(df_s[c_tot])
            sub["Row_Plan_Qty"] = np.where((tot_series == 0) & (shift_sum > 0), shift_sum, tot_series)
        else:
            sub["Row_Plan_Qty"] = shift_sum

        if c_date:
            raw_d = df_s[c_date].replace({"": np.nan, "nan": np.nan, "None": np.nan}).ffill()
            sub["Date_Obj"] = pd.to_datetime(raw_d, dayfirst=True, errors="coerce")
        else:
            sub["Date_Obj"] = pd.NaT

        sub["Date"] = sub["Date_Obj"].dt.strftime("%Y-%m-%d").fillna("")

        sub = sub[
            (sub["Part"] != "")
            & (~sub["Part"].str.lower().isin(["nan", "none", "total", "sub total", "subtotal", "product number", "yes", "no"]))
        ].copy()

        if not sub.empty:
            consolidated_frames.append(sub)

    if not consolidated_frames:
        raise ValueError(f"No valid production plan rows found across sheets {xl.sheet_names} in {filepath}")

    return pd.concat(consolidated_frames, ignore_index=True)


def clean_part(series):
    if series is None:
        return pd.Series(dtype=str)
    s = series.fillna("").astype(str).str.strip().str.replace(r"\.0$", "", regex=True)
    return s.str.replace(r"^0+(?=[1-9])", "", regex=True)


def to_num(series):
    if series is None:
        return pd.Series(dtype=float)
    if pd.api.types.is_numeric_dtype(series):
        return series.fillna(0.0).astype(float)
    cleaned = (
        series.astype(str)
        .str.replace(",", "", regex=False)
        .str.replace("%", "", regex=False)
        .str.strip()
    )
    return pd.to_numeric(cleaned, errors="coerce").fillna(0.0).astype(float)


def clean_str(series):
    if series is None:
        return pd.Series(dtype=str)
    return series.fillna("").astype(str).str.strip().replace({"nan": "", "None": "", "NaT": ""})


# ==============================================================================
# 1B. SAP GERMAN TIME (CET/CEST) -> INDIA TIME (IST) & 07:30 SHIFT-DAY ENGINE
# ==============================================================================
# Shift timings (IST):
#   Shift A : 07:30 to 16:00
#   Shift B : 16:00 to 00:30 (next calendar day)
#   Shift C : 00:30 to 07:30 (next calendar day)
# Production Day (24 hrs): Starts 07:30:00 IST on Day D, ends 07:29:59 IST on Day D+1
DEFAULT_SHIFT_DAY_START_MIN = 7 * 60 + 30  # 07:30 IST = 450 minutes
DEFAULT_CET_TO_IST_MIN = 4 * 60 + 30       # Winter CET (UTC+1) -> IST (UTC+5:30) = +4:30 (270 min)
DEFAULT_CEST_TO_IST_MIN = 3 * 60 + 30      # Summer CEST (UTC+2) -> IST (UTC+5:30) = +3:30 (210 min)


def _is_tz_sheet_name(sheet_name):
    low = re.sub(r"\s+", " ", str(sheet_name or "")).strip().lower()
    return any(k in low for k in ("tz_config", "tz config", "timezone", "time_zone", "time zone", "dst", "offset", "germany"))


def read_calendar_main_sheet(filepath):
    """Reads the primary working-calendar sheet from Calendar.xlsx/.xls, skipping any TZ_Config sheet."""
    xl = pd.ExcelFile(filepath)
    non_tz_sheets = [s for s in xl.sheet_names if not _is_tz_sheet_name(s)]
    ordered_sheets = non_tz_sheets + [s for s in xl.sheet_names if s not in non_tz_sheets]
    for sh in ordered_sheets:
        df_try = pd.read_excel(filepath, sheet_name=sh)
        if df_try.empty:
            continue
        if find_col(df_try, ["Date", "Calendar Date", "Day"]):
            return df_try
    return pd.read_excel(filepath)


def _parse_sap_date_value(val):
    """Safely parses SAP DD.MM.YYYY (e.g., 22.12.2026), DD-MM-YYYY, ISO YYYY-MM-DD, datetime, or Excel serial."""
    if val is None or (isinstance(val, float) and np.isnan(val)):
        return pd.NaT
    if isinstance(val, pd.Timestamp):
        return val.normalize()
    if isinstance(val, datetime):
        return pd.Timestamp(val).normalize()
    if isinstance(val, date):
        return pd.Timestamp(val)
    if isinstance(val, (int, float, np.integer, np.floating)):
        if 20000 <= float(val) <= 80000:
            return pd.to_datetime(float(val), unit="D", origin="1899-12-30").normalize()
        return pd.NaT
    s = str(val).strip()
    if not s or s.lower() in ("nan", "none", "nat", "-"):
        return pd.NaT
    # Explicit ISO YYYY-MM-DD or YYYY/MM/DD
    if re.match(r"^\d{4}[-/]\d{1,2}[-/]\d{1,2}", s):
        dt = pd.to_datetime(s, dayfirst=False, errors="coerce")
        return dt.normalize() if pd.notna(dt) else pd.NaT
    # Explicit SAP DD.MM.YYYY or DD-MM-YYYY or DD/MM/YYYY
    m_dmy = re.match(r"^(\d{1,2})[\.\-/](\d{1,2})[\.\-/](\d{2,4})", s)
    if m_dmy:
        dd, mm, yy = int(m_dmy.group(1)), int(m_dmy.group(2)), int(m_dmy.group(3))
        if yy < 100:
            yy += 2000
        try:
            return pd.Timestamp(year=yy, month=mm, day=dd)
        except Exception:
            pass
    dt = pd.to_datetime(s, dayfirst=True, errors="coerce")
    return dt.normalize() if pd.notna(dt) else pd.NaT


def _parse_sap_time_to_td(val):
    """Safely parses SAP Entered At time (datetime.time, timedelta, Excel float fraction, '07:02:13', '07:02', etc.)."""
    if val is None or (isinstance(val, float) and np.isnan(val)):
        return None
    if isinstance(val, pd.Timedelta):
        secs = int(round(val.total_seconds())) % 86400
        return timedelta(seconds=secs)
    if isinstance(val, timedelta):
        secs = int(round(val.total_seconds())) % 86400
        return timedelta(seconds=secs)
    if isinstance(val, np.datetime64):
        val = pd.Timestamp(val)
    if isinstance(val, (datetime, pd.Timestamp)):
        return timedelta(hours=val.hour, minutes=val.minute, seconds=val.second)
    if hasattr(val, "hour") and hasattr(val, "minute") and hasattr(val, "second"):
        return timedelta(hours=int(val.hour), minutes=int(val.minute), seconds=int(val.second))
    if isinstance(val, (int, float, np.integer, np.floating)):
        fv = float(val)
        if 0.0 <= fv < 1.0:
            return timedelta(seconds=int(round(fv * 86400)))
        if fv >= 1.0:
            frac = fv - int(fv)
            return timedelta(seconds=int(round(frac * 86400)))
        return None

    s = str(val).strip()
    if not s or s.lower() in ("nan", "none", "nat", "-"):
        return None

    # Handle 'HH:MM:SS' or 'HH:MM' or 'HH.MM.SS' with optional AM/PM
    m_hm = re.match(r"^(\d{1,2})[:\.](\d{2})(?:[:\.](\d{2}))?\s*(AM|PM)?$", s, re.IGNORECASE)
    if m_hm:
        hh = int(m_hm.group(1))
        mi = int(m_hm.group(2))
        ss = int(m_hm.group(3) or 0)
        ampm = (m_hm.group(4) or "").upper()
        if ampm == "PM" and hh < 12:
            hh += 12
        elif ampm == "AM" and hh == 12:
            hh = 0
        if 0 <= hh <= 23 and 0 <= mi <= 59 and 0 <= ss <= 59:
            return timedelta(hours=hh, minutes=mi, seconds=ss)

    # Handle full datetime string carrying time
    dt_try = pd.to_datetime(s, dayfirst=True, errors="coerce")
    if pd.notna(dt_try):
        return timedelta(hours=int(dt_try.hour), minutes=int(dt_try.minute), seconds=int(dt_try.second))
    return None


def _parse_offset_to_minutes(val):
    """Parses offset like 4.5, 3.5, '04:30', '+04:30', '3:30', datetime.time(4,30), or Excel fraction into minutes."""
    if val is None or (isinstance(val, float) and np.isnan(val)):
        return None
    if hasattr(val, "hour") and hasattr(val, "minute") and not isinstance(val, (datetime, pd.Timestamp)):
        return int(val.hour) * 60 + int(val.minute)
    if isinstance(val, (timedelta, pd.Timedelta)):
        return int(round(val.total_seconds() / 60.0))
    if isinstance(val, (int, float, np.integer, np.floating)):
        fv = float(val)
        if 0.0 < fv < 1.0:
            # Excel time cell fraction of day (e.g., 4.5/24 = 0.1875)
            return int(round(fv * 1440.0))
        if abs(fv) <= 14.0:
            # Hours (e.g., 4.5 -> 270 min, 3.5 -> 210 min)
            return int(round(fv * 60.0))
        # Already in minutes (e.g., 270 or 210)
        return int(round(fv))
    s = str(val).strip().upper().replace("HRS", "").replace("HR", "").replace("H", "").strip()
    if not s or s in ("NAN", "NONE", "-"):
        return None
    m_col = re.match(r"^([+-]?)(\d{1,2}):(\d{2})(?::\d{2})?$", s)
    if m_col:
        sign = -1 if m_col.group(1) == "-" else 1
        return sign * (int(m_col.group(2)) * 60 + int(m_col.group(3)))
    try:
        fv = float(s.replace("+", ""))
        return int(round(fv * 60.0)) if abs(fv) <= 14.0 else int(round(fv))
    except Exception:
        return None


def _last_sunday_of_month(year, month):
    if month == 12:
        last_day = date(year, 12, 31)
    else:
        last_day = date(year, month + 1, 1) - timedelta(days=1)
    # weekday(): Monday=0 .. Sunday=6
    offset_back = (last_day.weekday() + 1) % 7
    return last_day - timedelta(days=offset_back)


def _eu_germany_is_cest(sap_dt):
    """Exact Germany/EU DST rule: CEST (UTC+2) runs from Last Sunday of March 02:00 to Last Sunday of October 03:00."""
    yr = sap_dt.year
    dst_start_d = _last_sunday_of_month(yr, 3)
    dst_end_d = _last_sunday_of_month(yr, 10)
    dst_start = datetime(dst_start_d.year, dst_start_d.month, dst_start_d.day, 2, 0, 0)
    dst_end = datetime(dst_end_d.year, dst_end_d.month, dst_end_d.day, 3, 0, 0)
    return dst_start <= sap_dt < dst_end


def load_tz_config_from_calendar(f_cal):
    """
    Reads optional `TZ_Config` sheet from Calendar.xlsx / Calendar.xls.
    Columns supported:
      Season | Timezone | Start_Date | End_Date | Offset_Hours | Offset_HHMM | Shift_A_Start | Remarks
    Falls back seamlessly to automatic Germany CET (+4:30) / CEST (+3:30) DST calculation if absent.
    """
    cfg = {
        "rules": [],
        "source": "Auto Germany CET/CEST DST",
        "shift_day_start_min": DEFAULT_SHIFT_DAY_START_MIN,
    }
    if not f_cal or not os.path.exists(f_cal):
        return cfg

    try:
        xl = pd.ExcelFile(f_cal)
        tz_sheet = next((s for s in xl.sheet_names if _is_tz_sheet_name(s)), None)
        if not tz_sheet:
            return cfg

        df_tz = pd.read_excel(f_cal, sheet_name=tz_sheet).dropna(how="all").reset_index(drop=True)
        # Smart header scan if sheet has a title row above headers
        c_start = find_col(df_tz, ["Start_Date", "Start Date", "From Date", "From", "Effective From"])
        c_end = find_col(df_tz, ["End_Date", "End Date", "To Date", "To", "Effective To"])
        if not (c_start and c_end):
            prev = pd.read_excel(f_cal, sheet_name=tz_sheet, header=None, nrows=15)
            for ri in range(len(prev)):
                row_vals = [re.sub(r"\s+", " ", str(v)).strip().lower() for v in prev.iloc[ri] if pd.notna(v)]
                if any("start" in x or "from" in x for x in row_vals) and any("end" in x or "to" in x for x in row_vals):
                    df_tz = pd.read_excel(f_cal, sheet_name=tz_sheet, header=ri).dropna(how="all").reset_index(drop=True)
                    break
            c_start = find_col(df_tz, ["Start_Date", "Start Date", "From Date", "From", "Effective From"])
            c_end = find_col(df_tz, ["End_Date", "End Date", "To Date", "To", "Effective To"])

        c_off_hr = find_col(df_tz, ["Offset_Hours", "Offset Hours", "Diff_Hours", "Diff Hours", "Add_Hours", "IST_Offset_Hours"])
        c_off_hm = find_col(df_tz, ["Offset_HHMM", "Offset HH:MM", "Time_Diff", "Time Diff", "Offset", "Difference"])
        c_off_min = find_col(df_tz, ["Offset_Minutes", "Offset Minutes", "Diff_Minutes"])
        c_utc = find_col(df_tz, ["SAP_UTC_Offset", "Germany_UTC", "UTC_Offset", "Timezone"])
        c_sh_start = find_col(df_tz, ["Shift_A_Start", "Shift A Start", "Day_Start", "Prod_Day_Start"])
        c_season = find_col(df_tz, ["Season", "Timezone", "Label", "Period"])

        if not (c_start and c_end):
            return cfg

        rules = []
        for _, r in df_tz.iterrows():
            sd = _parse_sap_date_value(r[c_start])
            ed = _parse_sap_date_value(r[c_end])
            if pd.isna(sd) or pd.isna(ed):
                continue

            off_min = None
            if c_off_hr and pd.notna(r[c_off_hr]):
                off_min = _parse_offset_to_minutes(r[c_off_hr])
            if off_min is None and c_off_hm and pd.notna(r[c_off_hm]):
                off_min = _parse_offset_to_minutes(r[c_off_hm])
            if off_min is None and c_off_min and pd.notna(r[c_off_min]):
                off_min = _parse_offset_to_minutes(r[c_off_min])
            if off_min is None and c_utc and pd.notna(r[c_utc]):
                m_utc = re.search(r"UTC\s*([+-]?\d+(?:\.\d+)?)", str(r[c_utc]), re.IGNORECASE)
                if m_utc:
                    off_min = int(round((5.5 - float(m_utc.group(1))) * 60.0))
                else:
                    try:
                        off_min = int(round((5.5 - float(str(r[c_utc]).strip())) * 60.0))
                    except Exception:
                        pass

            if off_min is None:
                continue

            if c_sh_start and pd.notna(r[c_sh_start]):
                td_sh = _parse_sap_time_to_td(r[c_sh_start])
                if td_sh is not None:
                    cfg["shift_day_start_min"] = int(td_sh.total_seconds() // 60)

            rules.append({
                "start": sd.date(),
                "end": ed.date(),
                "offset_min": int(off_min),
                "label": clean_str(pd.Series([r[c_season]])).iloc[0] if c_season else f"+{off_min // 60}:{off_min % 60:02d}",
            })

        if rules:
            cfg["rules"] = rules
            cfg["source"] = f"Calendar ({tz_sheet}: {len(rules)} rules)"
            print(f" [TZ_CONFIG] Loaded {len(rules)} timezone offset rules from {os.path.basename(f_cal)} -> sheet '{tz_sheet}'")
    except Exception as e:
        print(f"[WARNING] Could not read TZ_Config from {f_cal}: {e}")

    return cfg


def get_germany_to_ist_offset_minutes(sap_dt, tz_cfg):
    """Returns minutes to add to SAP German datetime to get IST (Calendar TZ_Config first, else exact Germany DST)."""
    sap_d = sap_dt.date()
    for rule in (tz_cfg or {}).get("rules", []):
        if rule["start"] <= sap_d <= rule["end"]:
            return int(rule["offset_min"])
    return DEFAULT_CEST_TO_IST_MIN if _eu_germany_is_cest(sap_dt) else DEFAULT_CET_TO_IST_MIN


def classify_ist_shift(ist_dt):
    """Classifies IST timestamp into Shift A (07:30-16:00), Shift B (16:00-00:30), or Shift C (00:30-07:30)."""
    t_min = ist_dt.hour * 60 + ist_dt.minute
    if 450 <= t_min < 960:   # 07:30 to 15:59:59
        return "A"
    if t_min >= 960 or t_min < 30:  # 16:00 to 00:29:59
        return "B"
    return "C"               # 00:30 to 07:29:59


def load_mb51_with_ist_shift(filepath, tz_cfg=None):
    """
    Unified SAP MB51 reader:
      - Supports new MB51 format with 'Entered on' & 'Entered at' (German time) + 'Qty in unit of entry'
      - Converts SAP German time (CET +4:30 / CEST +3:30 via Calendar TZ_Config or auto DST) to IST
      - Assigns 24-hour Production Date: starts at 07:30 IST (Shift A) -> ends 07:29:59 IST next day (Shift C)
      - Classifies Shift A / B / C and preserves full backward compatibility when 'Entered at' is absent.
    """
    empty_df = pd.DataFrame(columns=["Part", "Desc", "MvT", "Qty", "Date_Obj", "Date", "Shift", "IST_DT", "Shifted"])
    meta = {
        "used_time_shift": False,
        "tz_source": (tz_cfg or {}).get("source", "Auto Germany CET/CEST DST"),
        "shift_day_start": "07:30",
        "total_rows": 0,
        "shifted_rows": 0,
        "shift_qty": {"A": 0.0, "B": 0.0, "C": 0.0},
    }
    if not filepath or not os.path.exists(filepath):
        return empty_df, meta

    df_mb = pd.read_excel(filepath)
    c_part = find_col(df_mb, ["Material", "Material Number", "Part Number", "Part #", "Product Number"])
    c_mvt = find_col(df_mb, ["MvT", "Movement type", "Movement Type", "BWART"])
    if not (c_part and c_mvt):
        df_mb = read_excel_smart_header(filepath, ["Material", "MvT", "Posting Date", "Entered on", "Qty"])

    c_part = find_col(df_mb, ["Material", "Material Number", "Part Number", "Part #", "Product Number"], required=True, file_label=os.path.basename(filepath))
    c_desc = find_col(df_mb, ["Material Description", "Description", "Product Name"], file_label=os.path.basename(filepath))
    c_mvt = find_col(df_mb, ["MvT", "Movement type", "Movement Type", "BWART"], required=True, file_label=os.path.basename(filepath))
    c_qty = find_col(df_mb, ["Qty in unit of entry", "Quantity in UnE", "Qty in Un. of Entry", "Quantity", "Qty"], required=True, file_label=os.path.basename(filepath))
    c_pdate = find_col(df_mb, ["Posting Date", "Pstng Date", "Pstng Dat", "Doc. Date", "Date"])
    c_ent_on = find_col(df_mb, ["Entered on", "Entered On", "Entry Date", "Entry Dat", "Created on", "CPUDT"])
    c_ent_at = find_col(df_mb, ["Entered at", "Entered At", "Time of Entry", "Time of entry", "Entry Time", "Time", "Created at", "Posting Time", "CPUTM", "Uhrzeit"])

    # Content-sniff fallback if SAP exported a custom header for time column
    if c_ent_at is None:
        used_cols = {c_part, c_desc, c_mvt, c_qty, c_pdate, c_ent_on}
        for cand_col in df_mb.columns:
            if cand_col in used_cols:
                continue
            sample_vals = df_mb[cand_col].dropna().head(15).tolist()
            if not sample_vals:
                continue
            time_hits = sum(
                1 for sv in sample_vals
                if (hasattr(sv, "hour") and not isinstance(sv, (datetime, pd.Timestamp)))
                or (isinstance(sv, str) and re.match(r"^\s*\d{1,2}:\d{2}(:\d{2})?(\s*(AM|PM))?\s*$", sv, re.IGNORECASE))
            )
            if time_hits >= max(1, len(sample_vals) // 2):
                c_ent_at = cand_col
                break

    if not c_pdate and not c_ent_on:
        raise KeyError(f"Missing Posting Date / Entered on column in {os.path.basename(filepath)}. Columns: {list(df_mb.columns)}")

    mb = pd.DataFrame()
    mb["Part"] = clean_part(df_mb[c_part])
    mb["Desc"] = clean_str(df_mb[c_desc]) if c_desc else ""
    mb["MvT"] = to_num(df_mb[c_mvt]).astype(int)
    raw_q = to_num(df_mb[c_qty])

    valid_mask = mb["MvT"].isin([101, 102]) & (mb["Part"] != "")
    mb = mb[valid_mask].copy()
    if mb.empty:
        return empty_df, meta

    raw_q = raw_q.loc[mb.index]
    mb["Qty"] = np.where(mb["MvT"] == 102, -np.abs(raw_q), np.abs(raw_q))

    day_start_min = int((tz_cfg or {}).get("shift_day_start_min", DEFAULT_SHIFT_DAY_START_MIN))
    day_start_td = timedelta(minutes=day_start_min)
    meta["shift_day_start"] = f"{day_start_min // 60:02d}:{day_start_min % 60:02d}"

    prod_dates = []
    prod_date_strs = []
    shifts = []
    ist_dts = []
    shifted_flags = []
    used_time_count = 0

    for idx in mb.index:
        p_dt = _parse_sap_date_value(df_mb.at[idx, c_pdate]) if c_pdate else pd.NaT
        e_dt = _parse_sap_date_value(df_mb.at[idx, c_ent_on]) if c_ent_on else pd.NaT
        e_td = _parse_sap_time_to_td(df_mb.at[idx, c_ent_at]) if c_ent_at else None

        base_sap_date = e_dt if pd.notna(e_dt) else p_dt
        if pd.isna(base_sap_date):
            prod_dates.append(pd.NaT)
            prod_date_strs.append("")
            shifts.append("")
            ist_dts.append("")
            shifted_flags.append(False)
            continue

        if e_td is not None:
            used_time_count += 1
            sap_dt = base_sap_date.to_pydatetime() + e_td
            off_min = get_germany_to_ist_offset_minutes(sap_dt, tz_cfg)
            ist_dt = sap_dt + timedelta(minutes=off_min)
            prod_dt_py = (ist_dt - day_start_td).date()
            prod_ts = pd.Timestamp(prod_dt_py)
            sh_lbl = classify_ist_shift(ist_dt)

            raw_ref_date = (p_dt if pd.notna(p_dt) else base_sap_date).date()
            is_shifted = (prod_dt_py != raw_ref_date)

            prod_dates.append(prod_ts)
            prod_date_strs.append(prod_ts.strftime("%Y-%m-%d"))
            shifts.append(sh_lbl)
            ist_dts.append(ist_dt.strftime("%Y-%m-%d %H:%M:%S"))
            shifted_flags.append(is_shifted)
        else:
            # Legacy MB51 without Entered at time column -> keep Posting Date directly
            ref_ts = p_dt if pd.notna(p_dt) else base_sap_date
            prod_dates.append(ref_ts)
            prod_date_strs.append(ref_ts.strftime("%Y-%m-%d"))
            shifts.append("")
            ist_dts.append("")
            shifted_flags.append(False)

    mb["Date_Obj"] = prod_dates
    mb["Date"] = prod_date_strs
    mb["Shift"] = shifts
    mb["IST_DT"] = ist_dts
    mb["Shifted"] = shifted_flags

    meta["used_time_shift"] = used_time_count > 0
    meta["total_rows"] = int(len(mb))
    meta["shifted_rows"] = int(sum(1 for x in shifted_flags if x))
    meta["cols"] = {
        "part": str(c_part or ""),
        "mvt": str(c_mvt or ""),
        "qty": str(c_qty or ""),
        "pstng_date": str(c_pdate or ""),
        "entry_date": str(c_ent_on or ""),
        "time": str(c_ent_at or "NOT FOUND"),
    }
    for s_k in ("A", "B", "C"):
        meta["shift_qty"][s_k] = round(float(mb.loc[mb["Shift"] == s_k, "Qty"].sum()), 2)

    return mb, meta


# ==============================================================================
# 2. 4M DEVIATION LOG EXCEL STORAGE
# ==============================================================================
DEVIATION_COLS = [
    "Entry_ID",
    "Key",
    "Level",
    "Mini Factory",
    "Product Number",
    "Product Name",
    "4M Category",
    "Issues",
    "Action Taken",
    "Responsible",
    "Target Date",
    "Recoverable",
    "Escalation",
    "Status",
    "Report_Date",
    "Updated At",
]


def load_deviation_log():
    if os.path.exists(DEVIATION_XLSX):
        try:
            df = pd.read_excel(DEVIATION_XLSX)
            for c in DEVIATION_COLS:
                if c not in df.columns:
                    df[c] = ""
            df = df.fillna("")
            def _norm_dev_iso(raw_val):
                s = str(raw_val or "").strip()
                if not s or s.lower() in ("nan", "none", "nat", "-"):
                    return ""
                dt = _parse_sap_date_value(raw_val)
                if pd.notna(dt):
                    return dt.strftime("%Y-%m-%d")
                m_iso = re.search(r"(\d{4}-\d{2}-\d{2})", s)
                return m_iso.group(1) if m_iso else s

            records = []
            for idx, r in df.iterrows():
                rec = {c: str(r[c]).strip() for c in DEVIATION_COLS}
                rec["Report_Date"] = _norm_dev_iso(r["Report_Date"])
                rec["Target Date"] = _norm_dev_iso(r["Target Date"])
                if not rec["Entry_ID"]:
                    rec["Entry_ID"] = rec["Key"] if rec["Key"] else f"LEGACY_{idx}"
                if not rec["Key"] and rec["Mini Factory"]:
                    rec["Key"] = f"MF::{rec['Mini Factory']}::ALL"
                if rec["Key"] or rec["Mini Factory"]:
                    records.append(rec)
            return records
        except Exception as e:
            print(f"[WARNING] Could not read {DEVIATION_XLSX}: {e}")
            return []
    else:
        try:
            pd.DataFrame(columns=DEVIATION_COLS).to_excel(DEVIATION_XLSX, index=False)
        except Exception as e:
            print(f"[WARNING] Could not create {DEVIATION_XLSX}: {e}")
        return []


def save_deviation_entry(entry):
    records = load_deviation_log()
    entry_id = str(entry.get("Entry_ID", "")).strip()
    key = str(entry.get("Key", "")).strip()
    if not key:
        return False, "Missing record Key"
    if not entry_id:
        entry_id = f"DEV_{int(datetime.now().timestamp() * 1000)}"

    now_str = datetime.now().strftime("%Y-%m-%d %H:%M")
    updated_rec = {
        "Entry_ID": entry_id,
        "Key": key,
        "Level": str(entry.get("Level", "PART")).strip(),
        "Mini Factory": str(entry.get("Mini Factory", "")).strip(),
        "Product Number": str(entry.get("Product Number", "")).strip(),
        "Product Name": str(entry.get("Product Name", "")).strip(),
        "4M Category": str(entry.get("4M Category", "Machine")).strip(),
        "Issues": str(entry.get("Issues", "")).strip(),
        "Action Taken": str(entry.get("Action Taken", "")).strip(),
        "Responsible": str(entry.get("Responsible", "")).strip(),
        "Target Date": str(entry.get("Target Date", "")).strip(),
        "Recoverable": str(entry.get("Recoverable", "Yes")).strip(),
        "Escalation": str(entry.get("Escalation", "None")).strip(),
        "Status": str(entry.get("Status", "Open")).strip(),
        "Report_Date": (_parse_sap_date_value(entry.get("Report_Date", "")).strftime("%Y-%m-%d") if pd.notna(_parse_sap_date_value(entry.get("Report_Date", ""))) else str(entry.get("Report_Date", "")).strip()),
        "Updated At": now_str,
    }

    replaced = False
    for i, r in enumerate(records):
        if r.get("Entry_ID") == entry_id:
            records[i] = updated_rec
            replaced = True
            break
    if not replaced:
        records.append(updated_rec)

    df_out = pd.DataFrame(records, columns=DEVIATION_COLS)
    df_out.to_excel(DEVIATION_XLSX, index=False)
    return True, updated_rec


def delete_deviation_entry(entry_id):
    records = load_deviation_log()
    new_records = [r for r in records if r.get("Entry_ID") != entry_id]
    df_out = pd.DataFrame(new_records, columns=DEVIATION_COLS)
    df_out.to_excel(DEVIATION_XLSX, index=False)
    return True


# ==============================================================================
# 2B. TODAY'S PLAN MORNING MEETING ESCALATIONS EXCEL STORAGE
# ==============================================================================
TODAY_ESC_COLS = [
    "Esc_ID",
    "Plan_Date",
    "Level",
    "Mini Factory",
    "Product Number",
    "Product Name",
    "Risk Category",
    "Priority",
    "Issue / Bottleneck",
    "Management Intervention",
    "Escalated To",
    "Action Owner",
    "Target Time",
    "Status",
    "Updated At",
]


def load_today_escalations():
    if os.path.exists(TODAY_ESC_XLSX):
        try:
            df = pd.read_excel(TODAY_ESC_XLSX)
            for c in TODAY_ESC_COLS:
                if c not in df.columns:
                    df[c] = ""
            df = df.fillna("")
            records = []
            for idx, r in df.iterrows():
                rec = {c: str(r[c]).strip() for c in TODAY_ESC_COLS}
                if not rec["Esc_ID"]:
                    rec["Esc_ID"] = f"MESC_{idx}"
                if rec["Mini Factory"] or rec["Issue / Bottleneck"]:
                    records.append(rec)
            return records
        except Exception as e:
            print(f"[WARNING] Could not read {TODAY_ESC_XLSX}: {e}")
            return []
    else:
        try:
            pd.DataFrame(columns=TODAY_ESC_COLS).to_excel(TODAY_ESC_XLSX, index=False)
        except Exception as e:
            print(f"[WARNING] Could not create {TODAY_ESC_XLSX}: {e}")
        return []


def save_today_escalation(entry):
    records = load_today_escalations()
    esc_id = str(entry.get("Esc_ID", "")).strip()
    if not esc_id:
        esc_id = f"MESC_{int(datetime.now().timestamp() * 1000)}"
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M")
    updated = {
        "Esc_ID": esc_id,
        "Plan_Date": str(entry.get("Plan_Date", "")).strip(),
        "Level": str(entry.get("Level", "MF")).strip(),
        "Mini Factory": str(entry.get("Mini Factory", "")).strip(),
        "Product Number": str(entry.get("Product Number", "ALL")).strip() or "ALL",
        "Product Name": str(entry.get("Product Name", "")).strip(),
        "Risk Category": str(entry.get("Risk Category", "Material")).strip(),
        "Priority": str(entry.get("Priority", "High")).strip(),
        "Issue / Bottleneck": str(entry.get("Issue / Bottleneck", "")).strip(),
        "Management Intervention": str(entry.get("Management Intervention", "")).strip(),
        "Escalated To": str(entry.get("Escalated To", "Plant Head")).strip(),
        "Action Owner": str(entry.get("Action Owner", "")).strip(),
        "Target Time": str(entry.get("Target Time", "")).strip(),
        "Status": str(entry.get("Status", "Escalated")).strip(),
        "Updated At": now_str,
    }
    replaced = False
    for i, r in enumerate(records):
        if r.get("Esc_ID") == esc_id:
            records[i] = updated
            replaced = True
            break
    if not replaced:
        records.append(updated)
    pd.DataFrame(records, columns=TODAY_ESC_COLS).to_excel(TODAY_ESC_XLSX, index=False)
    return True, updated


def delete_today_escalation(esc_id):
    records = load_today_escalations()
    new_records = [r for r in records if r.get("Esc_ID") != esc_id]
    pd.DataFrame(new_records, columns=TODAY_ESC_COLS).to_excel(TODAY_ESC_XLSX, index=False)
    return True


# ==============================================================================
# 3. MB52 PLANT STOCK READER & CRITICAL RMPM DATA ENGINE
# ==============================================================================
def load_mb52_plant_stock():
    """Reads MB52.xlsx from INPUT_DIR and sums Unrestricted + Quality + Blocked stock by Material."""
    f_mb52 = resolve_exact_file(INPUT_DIR, EXACT_FILES["mb52"], required=False)
    if not f_mb52:
        return {}
    try:
        df_s = pd.read_excel(f_mb52)
        c_part = find_col(df_s, ["Material", "Material Number", "Part Number", "Part #", "Product Number"])
        c_unr = find_col(df_s, ["Unrestricted", "Unrestricted Use", "Valuated Unrestricted-Use Stock"])
        c_qi = find_col(df_s, ["In Quality Insp.", "Quality Inspection", "Qual. Inspection"])
        c_blk = find_col(df_s, ["Blocked", "Blocked Stock"])
        if not c_part:
            return {}

        tmp = pd.DataFrame()
        tmp["Part"] = clean_part(df_s[c_part])
        q_unr = to_num(df_s[c_unr]) if c_unr else pd.Series(0.0, index=df_s.index)
        q_qi = to_num(df_s[c_qi]) if c_qi else pd.Series(0.0, index=df_s.index)
        q_blk = to_num(df_s[c_blk]) if c_blk else pd.Series(0.0, index=df_s.index)
        tmp["Total_Stock"] = q_unr + q_qi + q_blk

        tmp = tmp[tmp["Part"] != ""]
        return tmp.groupby("Part")["Total_Stock"].sum().to_dict()
    except Exception as e:
        print(f"[WARNING] Could not read MB52 plant stock: {e}")
        return {}


def build_critical_rmpm_payload(mb51_df, default_cutoff_iso):
    # Strictly take input from Critical_RMPM_Input.xlsx only
    f_rmpm = resolve_exact_file(INPUT_DIR, EXACT_FILES["rmpm"], required=False)
    if not f_rmpm:
        return {
            "available": False,
            "cutoff_date": default_cutoff_iso,
            "dates": [],
            "weeks": [],
            "suppliers": [],
            "part1": [],
            "part2": [],
            "hyundai": [],
            "solean": [],
        }

    mb52_stock_map = load_mb52_plant_stock()

    # Daily actuals from MB51 (101 '+' and 102 '-')
    mb_daily_grp = mb51_df[mb51_df["Date"] != ""].groupby(["Part", "Date"], as_index=False)["Qty"].sum()
    actual_day_map = {
        (str(r["Part"]), str(r["Date"])): float(r["Qty"])
        for _, r in mb_daily_grp.iterrows()
    }

    xl = pd.ExcelFile(f_rmpm)
    s1_name = next((s for s in xl.sheet_names if "daily" in s.lower() or "plan" in s.lower()), xl.sheet_names[0])
    df_s1 = read_excel_smart_header(f_rmpm, ["Part Number", "Supplier", "Plant Stock"])

    # Extract date columns & assign Week numbers (W1..W5)
    date_cols = []
    week_meta_map = {}
    for col in df_s1.columns:
        dt_obj = None
        if isinstance(col, (datetime, date, pd.Timestamp)):
            dt_obj = pd.to_datetime(col)
        else:
            parsed_dt = pd.to_datetime(str(col), errors="coerce")
            if pd.notna(parsed_dt) and parsed_dt.year >= 2020:
                dt_obj = parsed_dt
        if dt_obj is not None:
            d_iso = dt_obj.strftime("%Y-%m-%d")
            d_short = dt_obj.strftime("%d-%b")
            d_wd = dt_obj.strftime("%a")
            w_num = (dt_obj.day - 1) // 7 + 1
            w_id = f"W{w_num}"
            date_cols.append((col, d_iso, d_short, d_wd, w_id))
            if w_id not in week_meta_map:
                week_meta_map[w_id] = {
                    "id": w_id,
                    "label": f"Week {w_num}",
                    "start_short": d_short,
                    "end_short": d_short,
                    "dates": [],
                }
            week_meta_map[w_id]["end_short"] = d_short
            week_meta_map[w_id]["dates"].append(d_iso)

    weeks_list = []
    for w_id in sorted(week_meta_map.keys(), key=lambda x: int(x[1:])):
        wm = week_meta_map[w_id]
        wm["range_label"] = f"{wm['label']} ({wm['start_short']} – {wm['end_short']})"
        weeks_list.append(wm)

    cutoff_iso = default_cutoff_iso
    if not cutoff_iso and date_cols:
        cutoff_iso = date_cols[-1][1]

    c_sr = find_col(df_s1, ["Sr. No", "Sr", "S.No"])
    c_pno = find_col(df_s1, ["Part Number", "Part #", "Material"], required=True, file_label=s1_name)
    c_desc = find_col(df_s1, ["Part Description", "Description", "Part Name"])
    c_supp = find_col(df_s1, ["Supplier"])
    c_proj = find_col(df_s1, ["Project"])
    c_comm = find_col(df_s1, ["Month Commitment", "Commitment"])
    c_stk = find_col(df_s1, ["Plant Stock", "Stock"])
    c_sub = find_col(df_s1, ["Stock / Sub-Note", "Sub-Note", "Sub Note"])
    c_rem = find_col(df_s1, ["Remark", "Status"])
    c_reas = find_col(df_s1, ["Reason"])
    c_act = find_col(df_s1, ["Action Plan", "Action"])
    c_resp = find_col(df_s1, ["Responsible / Support", "Responsible"])

    part1_items = []
    for idx, r in df_s1.iterrows():
        pno = clean_part(pd.Series([r[c_pno]])).iloc[0]
        if not pno or pno.lower() in ("nan", "none", "total", "critical parts", "part number"):
            continue
        # Stop if a section separator header appears in Sheet 1
        if "critical" in pno.lower() or "solean" in pno.lower() or "hyundai" in pno.lower():
            break

        sr_no = int(to_num(pd.Series([r[c_sr]])).iloc[0]) if c_sr and pd.notna(r[c_sr]) else (idx + 1)
        desc = clean_str(pd.Series([r[c_desc]])).iloc[0] if c_desc else ""
        supp = clean_str(pd.Series([r[c_supp]])).iloc[0] if c_supp else ""
        proj = clean_str(pd.Series([r[c_proj]])).iloc[0] if c_proj else ""

        # Plant Stock strictly from MB52.xlsx (fallback to Sheet 1 Plant Stock if absent in MB52)
        sheet_stock = float(to_num(pd.Series([r[c_stk]])).iloc[0]) if c_stk else 0.0
        stock = float(mb52_stock_map.get(pno, sheet_stock))
        stock_src = "MB52" if pno in mb52_stock_map else "Input"

        subnote = clean_str(pd.Series([r[c_sub]])).iloc[0] if c_sub else ""
        remark = clean_str(pd.Series([r[c_rem]])).iloc[0] if c_rem else "Monitor"
        reason = clean_str(pd.Series([r[c_reas]])).iloc[0] if c_reas else ""
        action = clean_str(pd.Series([r[c_act]])).iloc[0] if c_act else ""
        resp = clean_str(pd.Series([r[c_resp]])).iloc[0] if c_resp else ""

        daily_series = []
        week_agg = {w["id"]: {"week_id": w["id"], "plan": 0.0, "actual": 0.0, "has_elapsed": False, "cum_var": 0.0} for w in weeks_list}

        cum_short_excess = 0.0
        tot_plan_month = 0.0
        plan_till_date = 0.0
        actual_till_date = 0.0
        tot_actual_month = 0.0

        for orig_col, d_iso, d_short, d_wd, w_id in date_cols:
            p_q = float(to_num(pd.Series([r[orig_col]])).iloc[0])
            a_q = float(actual_day_map.get((pno, d_iso), 0.0))
            is_elapsed = (cutoff_iso == "") or (d_iso <= cutoff_iso)

            tot_plan_month += p_q
            tot_actual_month += a_q
            if is_elapsed:
                plan_till_date += p_q
                actual_till_date += a_q
                cum_short_excess += (a_q - p_q)
            else:
                cum_short_excess += (0.0 - p_q)

            daily_series.append({
                "date": d_iso,
                "short_date": d_short,
                "weekday": d_wd,
                "week_id": w_id,
                "is_sunday": d_wd.lower().startswith("sun"),
                "is_elapsed": is_elapsed,
                "plan": round(p_q, 2),
                "actual": round(a_q, 2) if is_elapsed else None,
                "cum_var": round(cum_short_excess, 2),
            })

            week_agg[w_id]["plan"] += p_q
            if is_elapsed:
                week_agg[w_id]["actual"] += a_q
                week_agg[w_id]["has_elapsed"] = True
            week_agg[w_id]["cum_var"] = round(cum_short_excess, 2)

        weekly_series = []
        for w in weeks_list:
            wa = week_agg[w["id"]]
            weekly_series.append({
                "week_id": w["id"],
                "plan": round(wa["plan"], 2),
                "actual": round(wa["actual"], 2) if wa["has_elapsed"] else None,
                "cum_var": wa["cum_var"],
            })

        comm_val = float(to_num(pd.Series([r[c_comm]])).iloc[0]) if c_comm else tot_plan_month
        if comm_val <= 0:
            comm_val = tot_plan_month

        adherence_pct = (actual_till_date / plan_till_date * 100.0) if plan_till_date > 0 else (100.0 if actual_till_date > 0 else 0.0)
        avg_daily_req = tot_plan_month / 25.0 if tot_plan_month > 0 else 0.0
        coverage_days = (stock / avg_daily_req) if avg_daily_req > 0 else 99.0

        part1_items.append({
            "sr": sr_no,
            "part": pno,
            "desc": desc,
            "supplier": supp,
            "project": proj,
            "commitment": round(comm_val, 2),
            "stock": round(stock, 2),
            "stock_src": stock_src,
            "subnote": subnote,
            "remark": remark or ("Critical" if coverage_days < 3 else "Monitor"),
            "reason": reason,
            "action": action,
            "responsible": resp,
            "tot_plan": round(tot_plan_month, 2),
            "plan_td": round(plan_till_date, 2),
            "actual_td": round(actual_till_date, 2),
            "tot_actual": round(tot_actual_month, 2),
            "var_td": round(actual_till_date - plan_till_date, 2),
            "adherence_pct": round(adherence_pct, 1),
            "coverage_days": round(coverage_days, 1),
            "weekly": weekly_series,
            "daily": daily_series,
        })

    # Sheet 2: Additional_Critical_Parts (Other RMPM)
    s2_name = next((s for s in xl.sheet_names if "additional" in s.lower()), xl.sheet_names[1] if len(xl.sheet_names) > 1 else None)
    part2_items = []
    if s2_name:
        df_s2 = read_excel_smart_header(f_rmpm, ["Part Number", "Part Description", "Supplier"])
        # Re-read specifically from s2_name if smart header picked sheet 1
        df_s2 = pd.read_excel(f_rmpm, sheet_name=s2_name, header=2).dropna(how="all").reset_index(drop=True)
        c2_pno = find_col(df_s2, ["Part Number", "Part #"])
        c2_desc = find_col(df_s2, ["Part Description", "Description"])
        c2_supp = find_col(df_s2, ["Supplier"])
        c2_stk = find_col(df_s2, ["Current Stock", "Stock"])
        c2_eta = find_col(df_s2, ["ETA / Supply Status & Remarks", "ETA", "Remarks"])
        c2_st = find_col(df_s2, ["Status"])
        if c2_pno:
            for idx, r in df_s2.iterrows():
                pno = clean_part(pd.Series([r[c2_pno]])).iloc[0]
                if not pno:
                    continue
                sheet_stk = float(to_num(pd.Series([r[c2_stk]])).iloc[0]) if c2_stk else 0.0
                final_stk = float(mb52_stock_map.get(pno, sheet_stk))
                part2_items.append({
                    "sr": idx + 1,
                    "part": pno,
                    "desc": clean_str(pd.Series([r[c2_desc]])).iloc[0] if c2_desc else "",
                    "supplier": clean_str(pd.Series([r[c2_supp]])).iloc[0] if c2_supp else "",
                    "stock": round(final_stk, 2),
                    "stock_src": "MB52" if pno in mb52_stock_map else "Input",
                    "eta": clean_str(pd.Series([r[c2_eta]])).iloc[0] if c2_eta else "",
                    "status": clean_str(pd.Series([r[c2_st]])).iloc[0] if c2_st else "Critical",
                })

    # Sheet 3: Hyundai_Stock
    s3_name = next((s for s in xl.sheet_names if "hyundai" in s.lower()), xl.sheet_names[2] if len(xl.sheet_names) > 2 else None)
    hyundai_items = []
    if s3_name:
        df_s3 = pd.read_excel(f_rmpm, sheet_name=s3_name, header=2).dropna(how="all").reset_index(drop=True)
        c3_proj = find_col(df_s3, ["Project / Customer", "Project", "Customer"])
        c3_hmi = find_col(df_s3, ["HMI / Hitro Stock", "HMI/Hitro Stock", "HMI"])
        c3_trn = find_col(df_s3, ["Transit Stock", "Transit"])
        c3_req = find_col(df_s3, ["Daily Requirement", "Requirement"])
        if c3_hmi:
            for _, r in df_s3.iterrows():
                proj = clean_str(pd.Series([r[c3_proj]])).iloc[0] if c3_proj else "Hyundai"
                if not proj or "threshold" in proj.lower():
                    continue
                hmi = float(to_num(pd.Series([r[c3_hmi]])).iloc[0])
                trn = float(to_num(pd.Series([r[c3_trn]])).iloc[0]) if c3_trn else 0.0
                req = float(to_num(pd.Series([r[c3_req]])).iloc[0]) if c3_req else 720.0
                if hmi == 0 and trn == 0:
                    continue
                tot = hmi + trn
                hmi_days = round(hmi / req, 2) if req > 0 else 0.0
                trn_days = round(trn / req, 2) if req > 0 else 0.0
                tot_days = round(tot / req, 2) if req > 0 else 0.0
                alert = "Red" if tot_days < 6.5 else ("Yellow" if tot_days <= 8.0 else "Green")
                hyundai_items.append({
                    "project": proj,
                    "hmi_stock": round(hmi, 2),
                    "transit_stock": round(trn, 2),
                    "total_stock": round(tot, 2),
                    "daily_req": round(req, 2),
                    "hmi_days": hmi_days,
                    "transit_days": trn_days,
                    "total_days": tot_days,
                    "alert": alert,
                })

    # Sheet 4: Solean_Stock
    s4_name = next((s for s in xl.sheet_names if "solean" in s.lower()), xl.sheet_names[3] if len(xl.sheet_names) > 3 else None)
    solean_items = []
    if s4_name:
        df_s4 = pd.read_excel(f_rmpm, sheet_name=s4_name, header=2).dropna(how="all").reset_index(drop=True)
        c4_supp = find_col(df_s4, ["Supplier"])
        c4_part = find_col(df_s4, ["Part / Item", "Part", "Item"])
        c4_stk = find_col(df_s4, ["Stock at Solean", "Stock"])
        c4_rec = find_col(df_s4, ["Monthly Receipt", "Receipt"])
        c4_rem = find_col(df_s4, ["Remarks", "Remark"])
        if c4_part:
            for _, r in df_s4.iterrows():
                item_name = clean_str(pd.Series([r[c4_part]])).iloc[0]
                if not item_name:
                    continue
                stk = float(to_num(pd.Series([r[c4_stk]])).iloc[0]) if c4_stk else 0.0
                rec = float(to_num(pd.Series([r[c4_rec]])).iloc[0]) if c4_rec else 0.0
                solean_items.append({
                    "supplier": clean_str(pd.Series([r[c4_supp]])).iloc[0] if c4_supp else "SOLEAN",
                    "item": item_name,
                    "stock_at_solean": round(stk, 2),
                    "monthly_receipt": round(rec, 2),
                    "total_available": round(stk + rec, 2),
                    "remarks": clean_str(pd.Series([r[c4_rem]])).iloc[0] if c4_rem else "",
                })

    return {
        "available": True,
        "cutoff_date": cutoff_iso,
        "dates": [{"iso": d[1], "short": d[2], "weekday": d[3], "week_id": d[4], "is_sun": d[3].lower().startswith("sun")} for d in date_cols],
        "weeks": weeks_list,
        "suppliers": sorted({x["supplier"] for x in part1_items if x["supplier"]}),
        "part1": part1_items,
        "part2": part2_items,
        "hyundai": hyundai_items,
        "solean": solean_items,
    }



# ==============================================================================
# 3B. CRM WEEKLY ROLLOVER ENGINE (CB ROW + CALENDAR 'Week no' + MB51 ACTUALS)
# ==============================================================================
def find_crm_header_and_cols(df_raw):
    for r_idx in range(min(20, len(df_raw))):
        row_strs = [re.sub(r"\s+", " ", str(v)).strip().lower() if pd.notna(v) else "" for v in df_raw.iloc[r_idx]]
        if any("part no" in c for c in row_strs) and any("description" in c for c in row_strs):
            part_col = next(i for i, c in enumerate(row_strs) if "part no" in c)
            desc_col = next(i for i, c in enumerate(row_strs) if "description" in c)
            row_type_col = next(
                (i for i, c in enumerate(row_strs) if "prodn/ shift" in c or "prodn/shift" in c or ("prodn" in c and "shift" in c)),
                None,
            )
            wk_cols = {}
            for w_num in range(1, 7):
                wk_prefix = f"wk{w_num:02d}"
                for c_i, c_txt in enumerate(row_strs):
                    if c_txt.startswith(wk_prefix) and w_num not in wk_cols:
                        wk_cols[w_num] = c_i
                        break
            return r_idx, part_col, desc_col, row_type_col, wk_cols
    return None, None, None, None, {}


def build_crm_rollover_payload(df_cal, mb51_df, master_map, price_map, default_cutoff_iso):
    f_crm = resolve_exact_file(INPUT_DIR, EXACT_FILES["crm"], required=False)
    if not f_crm or df_cal.empty:
        return {
            "available": False,
            "cutoff_date": default_cutoff_iso,
            "cutoff_week": 1,
            "weeks": [],
            "lines": [],
            "rows": [],
            "daily_plan_map": {},
            "part_meta_map": {},
        }

    date_to_week = dict(zip(df_cal["Date_Str"], df_cal["Week_No"]))
    all_weeks = sorted([int(w) for w in df_cal["Week_No"].unique() if int(w) > 0])
    wk_working_days = df_cal.groupby("Week_No")["Is_Work_Flag"].sum().to_dict()
    wk_date_ranges = {}
    for w_no, grp in df_cal.groupby("Week_No"):
        wk_date_ranges[int(w_no)] = f"{grp['Date_Obj'].min().strftime('%d-%b')} – {grp['Date_Obj'].max().strftime('%d-%b')}"

    mb_tmp = mb51_df.copy()
    mb_tmp["Week_No"] = mb_tmp["Date"].map(date_to_week).fillna(0).astype(int)
    if default_cutoff_iso:
        mb_upto = mb_tmp[(mb_tmp["Date"] == "") | (mb_tmp["Date"] <= default_cutoff_iso)].copy()
    else:
        mb_upto = mb_tmp.copy()

    wk_act_grp = mb_upto[mb_upto["Week_No"] > 0].groupby(["Part", "Week_No"], as_index=False)["Qty"].sum()
    actual_part_wk_map = {
        (str(r["Part"]), int(r["Week_No"])): float(r["Qty"])
        for _, r in wk_act_grp.iterrows()
    }
    today_iso = date.today().strftime("%Y-%m-%d")
    if today_iso in date_to_week:
        cutoff_week = int(date_to_week[today_iso])
    elif default_cutoff_iso and default_cutoff_iso in date_to_week:
        cutoff_week = int(date_to_week[default_cutoff_iso])
    else:
        cutoff_week = 1

    # Read all line sheets from CRM.xlsx (extracting CB row as Base Weekly Plan)
    xl = pd.ExcelFile(f_crm)
    raw_crm_items = []
    for sheet_name in xl.sheet_names:
        df_raw = pd.read_excel(f_crm, sheet_name=sheet_name, header=None)
        if df_raw.empty:
            continue
        hdr_idx, part_col, desc_col, row_type_col, wk_cols = find_crm_header_and_cols(df_raw)
        if hdr_idx is None or not wk_cols:
            continue

        line_name = str(sheet_name).strip()
        current_part = ""
        current_desc = ""

        for r_idx in range(hdr_idx + 1, len(df_raw)):
            row = df_raw.iloc[r_idx]
            raw_p_val = row.iloc[part_col] if part_col is not None else None
            p_clean = ""
            if pd.notna(raw_p_val):
                s = str(raw_p_val).strip().replace("\n", " ")
                if s.count(".") == 1 and s.endswith(".0"):
                    s = s[:-2]
                s = re.sub(r"^0+(?=[1-9])", "", s)
                if s.lower() not in ("nan", "none", "nat", "", "part no.", "part no", "total"):
                    p_clean = s

            raw_d_val = row.iloc[desc_col] if desc_col is not None else None
            d_clean = re.sub(r"\s+", " ", str(raw_d_val).strip().replace("\n", " ")).strip() if pd.notna(raw_d_val) else ""
            row_type = str(row.iloc[row_type_col]).strip().lower() if (row_type_col is not None and pd.notna(row.iloc[row_type_col])) else ""

            if p_clean:
                current_part = p_clean
                current_desc = d_clean

            if not current_part:
                continue

            if row_type_col is not None:
                if row_type != "cb":
                    continue
            else:
                if not any(str(v).strip().lower() == "cb" for v in row if pd.notna(v)):
                    continue

            base_wk_plans = {int(w_num): float(to_num(pd.Series([row.iloc[c_idx]])).iloc[0]) for w_num, c_idx in wk_cols.items()}
            raw_crm_items.append({
                "line": line_name,
                "part": current_part,
                "desc": current_desc,
                "base_wk_plans": base_wk_plans,
            })

    # Group by Part in case a part appears on multiple sheets, summing weekly base plans
    part_grouped = {}
    for item in raw_crm_items:
        p = item["part"]
        if p not in part_grouped:
            part_grouped[p] = {
                "line": item["line"],
                "part": p,
                "desc": item["desc"],
                "base_wk_plans": {w: 0.0 for w in all_weeks},
            }
        for w, val in item["base_wk_plans"].items():
            part_grouped[p]["base_wk_plans"][w] = part_grouped[p]["base_wk_plans"].get(w, 0.0) + val

    summary_rows = []
    daily_crm_plan_map = {}
    crm_part_meta_map = {}

    for p, rec in sorted(part_grouped.items()):
        line = rec["line"]
        desc = rec["desc"]
        m_info = master_map.get(p, {})
        mf = m_info.get("Minifactory", "")
        if not is_valid_mf(mf):
            # Map Machining line to Machining MF if Master doesn't specify
            if "machining" in line.lower():
                mf = "Machining"
            else:
                mf = m_info.get("Minifactory", "") or line

        u_price = float(price_map.get(p, 0.0))
        prev_delta = 0.0
        tot_base = 0.0
        tot_adj = 0.0
        tot_act = 0.0
        weeks_detail = {}

        for w_no in all_weeks:
            base_p = float(rec["base_wk_plans"].get(w_no, 0.0))
            carryover = 0.0 if (w_no == 1 or w_no > cutoff_week) else prev_delta
            adj_p = base_p + carryover
            act_q = float(actual_part_wk_map.get((p, w_no), 0.0))

            if w_no < cutoff_week:
                raw_delta = adj_p - act_q
                prev_delta = raw_delta
            elif w_no == cutoff_week:
                raw_delta = adj_p - act_q
                prev_delta = 0.0
            else:
                raw_delta = None
                prev_delta = 0.0

            tot_base += base_p
            tot_adj += adj_p
            if w_no <= cutoff_week:
                tot_act += act_q

            weeks_detail[str(w_no)] = {
                "base": round(base_p, 2),
                "carryover": round(carryover, 2),
                "adj": round(adj_p, 2),
                "act": round(act_q, 2) if w_no <= cutoff_week else None,
                "delta": round(raw_delta, 2) if raw_delta is not None else None,
            }

            # Distribute Adjusted Weekly Plan evenly across working days in that week
            wk_days_df = df_cal[df_cal["Week_No"] == w_no]
            n_work = int(wk_working_days.get(w_no, 0))
            daily_target = (adj_p / n_work) if n_work > 0 else 0.0
            for _, d_row in wk_days_df.iterrows():
                d_str = str(d_row["Date_Str"])
                d_plan = daily_target if int(d_row["Is_Work_Flag"]) == 1 else 0.0
                daily_crm_plan_map[(d_str, p)] = daily_crm_plan_map.get((d_str, p), 0.0) + d_plan

        crm_part_meta_map[p] = {
            "line": line,
            "mf": mf,
            "desc": desc,
            "tot_base_plan": round(tot_base, 2),
            "tot_adj_plan": round(tot_adj, 2),
        }

        summary_rows.append({
            "line": line,
            "mf": mf,
            "part": p,
            "desc": desc,
            "unit_price": round(u_price, 4),
            "weeks": weeks_detail,
            "tot_base": round(tot_base, 2),
            "tot_adj": round(tot_adj, 2),
            "tot_adj_val": round(tot_adj * u_price, 2),
            "tot_act": round(tot_act, 2),
            "tot_act_val": round(tot_act * u_price, 2),
            "tot_delta": round(tot_adj - tot_act, 2),
        })

    # Strictly preserve user's CRM_Weekly_Rollover_Plan.xlsx without overwriting

    print(f" [CRM ROLLOVER] Loaded {len(summary_rows)} parts across {len({r['line'] for r in summary_rows})} lines (Active Week: W{cutoff_week})")
    return {
        "available": len(summary_rows) > 0,
        "cutoff_date": default_cutoff_iso,
        "cutoff_week": cutoff_week,
        "weeks": [
            {
                "week_no": int(w),
                "label": f"WK{int(w):02d}",
                "range": wk_date_ranges.get(int(w), ""),
                "working_days": int(wk_working_days.get(w, 0)),
            }
            for w in all_weeks
        ],
        "lines": sorted({r["line"] for r in summary_rows}),
        "rows": summary_rows,
        "daily_plan_map": daily_crm_plan_map,
        "part_meta_map": crm_part_meta_map,
    }



# ==============================================================================
# 3C. MANPOWER PLANNING, ATTENDANCE & ABSENTEEISM ENGINE (MF1, MF2, MF3, M/C)
# ==============================================================================
def _mp_strict_folder_unit(folder_name, file_name=""):
    """Strictly maps each of the 4 folders (MF1, MF2, MF3, Machining) to its exact MF."""
    comb = f"{folder_name} {file_name}".upper()
    if "MACHINING" in comb or "M/C" in comb or re.search(r"\bMC\b", comb):
        return "Machining"
    if "MF1" in comb or re.search(r"\bM1\b", comb) or "MINI FACTORY 1" in comb or "MINIFACTORY 1" in comb:
        return "MF1"
    if "MF2" in comb or re.search(r"\bM2\b", comb) or "MINI FACTORY 2" in comb or "MINIFACTORY 2" in comb:
        return "MF2"
    if "MF3" in comb or re.search(r"\bM3\b", comb) or "MINI FACTORY 3" in comb or "MINIFACTORY 3" in comb:
        return "MF3"
    f_clean = str(folder_name).strip()
    return f_clean if f_clean and f_clean.lower() != "manpower data" else "MF1"


def _mp_parse_code(raw_val):
    """
    Parses attendance legend:
      1, 2, 3       -> Present in 1st (A), 2nd (B), 3rd (C) shift
      P, G, GEN     -> Present in General shift
      A1, A2, A3    -> Unplanned Absent in 1st (A), 2nd (B), 3rd (C) shift
      A, AB, ABS    -> Unplanned Absent (General / Unassigned)
      L1, L2, L3    -> Planned Leave in 1st (A), 2nd (B), 3rd (C) shift
      L, PL, CL, SL, CO, LEAVE -> Planned Leave (General / Unassigned)
      OFF, WO       -> Weekly Off (excluded from scheduled plan)
    """
    if raw_val is None or (isinstance(raw_val, float) and np.isnan(raw_val)):
        return None
    s = str(raw_val).strip().upper()
    if not s or s in ("NAN", "NONE", "NAT", "-", ""):
        return None
    if s.endswith(".0"):
        s = s[:-2]

    if s in ("OFF", "WO", "WEEK OFF", "WEEKLY OFF", "HOLIDAY", "H"):
        return {"status": "OFF", "shift": "OFF", "raw": s}

    if s in ("1", "S1", "SHIFT 1", "SHIFT A"):
        return {"status": "PRESENT", "shift": "Shift A (1st)", "raw": s}
    if s in ("2", "S2", "SHIFT 2", "SHIFT B"):
        return {"status": "PRESENT", "shift": "Shift B (2nd)", "raw": s}
    if s in ("3", "S3", "SHIFT 3", "SHIFT C"):
        return {"status": "PRESENT", "shift": "Shift C (3rd)", "raw": s}
    if s in ("P", "PRESENT", "G", "GEN", "GENERAL"):
        return {"status": "PRESENT", "shift": "General", "raw": s}

    if s in ("A1", "AB1"):
        return {"status": "ABSENT", "shift": "Shift A (1st)", "raw": s}
    if s in ("A2", "AB2"):
        return {"status": "ABSENT", "shift": "Shift B (2nd)", "raw": s}
    if s in ("A3", "AB3"):
        return {"status": "ABSENT", "shift": "Shift C (3rd)", "raw": s}
    if s in ("A", "AB", "ABS", "ABSENT", "UA"):
        return {"status": "ABSENT", "shift": "General", "raw": s}

    if s in ("L1", "PL1", "CL1", "SL1"):
        return {"status": "LEAVE", "shift": "Shift A (1st)", "raw": s}
    if s in ("L2", "PL2", "CL2", "SL2"):
        return {"status": "LEAVE", "shift": "Shift B (2nd)", "raw": s}
    if s in ("L3", "PL3", "CL3", "SL3"):
        return {"status": "LEAVE", "shift": "Shift C (3rd)", "raw": s}
    if s in ("L", "PL", "CL", "SL", "CO", "COMP-OFF", "COMPOFF", "LEAVE", "EL", "ML"):
        return {"status": "LEAVE", "shift": "General", "raw": s}

    return None



def load_manpower_requirement_daily():
    r"""Reads Manpower Requirement.xlsx from Input\Manpower Data (or Input) and returns {month_key: {unit: daily_req}}."""
    mp_dirs = [os.path.join(INPUT_DIR, "Manpower Data"), INPUT_DIR]
    f_req = None
    for d in mp_dirs:
        f_req = resolve_exact_file(d, EXACT_FILES["manpower_req"], required=False)
        if f_req:
            break
    result = {}
    if not f_req:
        return result
    try:
        xl = pd.ExcelFile(f_req)
        month_names_map = {
            "jan": "01", "feb": "02", "mar": "03", "apr": "04", "may": "05", "jun": "06",
            "jul": "07", "aug": "08", "sep": "09", "oct": "10", "nov": "11", "dec": "12"
        }
        for sh in xl.sheet_names:
            df_r = pd.read_excel(f_req, sheet_name=sh, header=None).dropna(how="all").reset_index(drop=True)
            if df_r.empty:
                continue
            hdr_row = None
            col_to_months = {}
            for ri in range(min(12, len(df_r))):
                found_cols = {}
                for ci in range(df_r.shape[1]):
                    val = df_r.iloc[ri, ci]
                    if pd.isna(val):
                        continue
                    s = str(val).strip()
                    low = s.lower()
                    # Check datetime header or month name ("Dec", "Dec 2026", "Dec-26", etc.)
                    dt_parsed = pd.to_datetime(s, errors="coerce") if not isinstance(val, (int, float)) else pd.NaT
                    if pd.notna(dt_parsed) and dt_parsed.year >= 2020:
                        m_num = f"{dt_parsed.month:02d}"
                        found_cols[ci] = (m_num, dt_parsed.strftime("%Y-%m"))
                    else:
                        m_abbr = low[:3]
                        if m_abbr in month_names_map and not low.startswith("mon"):
                            yr_match = re.search(r"(20\d{2})", low)
                            ym_exact = f"{yr_match.group(1)}-{month_names_map[m_abbr]}" if yr_match else ""
                            found_cols[ci] = (month_names_map[m_abbr], ym_exact)
                if found_cols:
                    hdr_row = ri
                    col_to_months = found_cols
                    break
            if hdr_row is None:
                continue

            for ri in range(hdr_row + 1, len(df_r)):
                lbl = ""
                for ci in range(min(3, df_r.shape[1])):
                    v = df_r.iloc[ri, ci]
                    if pd.notna(v) and str(v).strip():
                        lbl = str(v).strip()
                        break
                if not lbl or lbl.lower() in ("no of days", "no. of days", "shared", "dps", "total", "requirement", "month"):
                    continue
                u_name = _mp_strict_folder_unit("", lbl)
                for ci, (m_num, ym_exact) in col_to_months.items():
                    if ci < df_r.shape[1]:
                        v_num = float(to_num(pd.Series([df_r.iloc[ri, ci]])).iloc[0])
                        if v_num > 0:
                            result.setdefault(f"M_{m_num}", {})[u_name] = v_num
                            if ym_exact:
                                result.setdefault(ym_exact, {})[u_name] = v_num
    except Exception as e:
        print(f"[WARNING] Could not read Manpower Requirement.xlsx: {e}")
    return result

def build_manpower_payload(default_cutoff_iso=""):
    mp_root = MANPOWER_DIR
    if not os.path.exists(mp_root):
        alt_mp = os.path.join(os.path.dirname(INPUT_DIR), "Manpower Data")
        if os.path.exists(alt_mp):
            mp_root = alt_mp

    now_dt = date.today()
    cur_year = str(now_dt.year)
    cur_month_ym = now_dt.strftime("%Y-%m")

    if not os.path.exists(mp_root):
        return {
            "available": False,
            "folder_path": MANPOWER_DIR,
            "cutoff_date": default_cutoff_iso,
            "default_year": cur_year,
            "default_month": cur_month_ym,
            "years": [cur_year],
            "months": [cur_month_ym],
            "units": [],
            "shifts": [],
            "categories": [],
            "dates": [],
            "records": [],
            "employees": [],
        }

    excel_files = []
    for root, _, files in os.walk(mp_root):
        for fn in sorted(files):
            if fn.startswith("~$"):
                continue
            if os.path.splitext(fn)[1].lower() in (".xlsx", ".xls", ".xlsm"):
                folder_lbl = os.path.basename(root)
                excel_files.append((folder_lbl, fn, os.path.join(root, fn)))

    if not excel_files:
        return {
            "available": False,
            "folder_path": mp_root,
            "cutoff_date": default_cutoff_iso,
            "default_year": cur_year,
            "default_month": cur_month_ym,
            "years": [cur_year],
            "months": [cur_month_ym],
            "units": [],
            "shifts": [],
            "categories": [],
            "dates": [],
            "records": [],
            "employees": [],
        }

    daily_events = []
    emp_profiles = {}

    for folder_lbl, fn, fpath in excel_files:
        unit_name = _mp_strict_folder_unit(folder_lbl, fn)
        try:
            xl = pd.ExcelFile(fpath)
        except Exception as e:
            print(f"[WARNING] Could not open manpower file {fpath}: {e}")
            continue

        for sh in xl.sheet_names:
            try:
                prev = pd.read_excel(fpath, sheet_name=sh, header=None, nrows=15)
            except Exception:
                continue
            if prev.empty:
                continue

            hdr_idx = None
            for ri in range(len(prev)):
                vals = [re.sub(r"\s+", " ", str(v)).strip().lower() for v in prev.iloc[ri] if pd.notna(v)]
                has_emp = any("emp" in x or "s.no" in x or "sr" in x or "manpower" in x or "name" in x for x in vals)
                has_dt = any("dec" in x or "jan" in x or "feb" in x or "mar" in x or "apr" in x or "may" in x or "jun" in x or "jul" in x or "aug" in x or "sep" in x or "oct" in x or "nov" in x or "202" in x or "-26" in x or "-25" in x for x in vals)
                if has_emp and has_dt:
                    hdr_idx = ri
                    break
            if hdr_idx is None:
                continue

            df_s = pd.read_excel(fpath, sheet_name=sh, header=hdr_idx).dropna(how="all").reset_index(drop=True)
            if df_s.empty:
                continue

            c_emp = find_col(df_s, ["Emp. No.", "Emp No", "Emp. No", "Employee No", "Emp Code", "ID"])
            c_cat = find_col(df_s, ["Category", "Emp Category", "Type", "Designation", "Grade", "Roll"])
            c_name = None
            for col in df_s.columns:
                c_low = re.sub(r"\s+", " ", str(col)).strip().lower()
                if "manpower list" in c_low or "employee name" in c_low or c_low == "name":
                    c_name = col
                    break
            if c_name is None:
                for col in df_s.columns:
                    c_low = re.sub(r"\s+", " ", str(col)).strip().lower()
                    if col != c_emp and col != c_cat and not any(k in c_low for k in ("s.no", "sr", "unnamed")):
                        parsed_test = pd.to_datetime(str(col), errors="coerce")
                        if pd.isna(parsed_test):
                            c_name = col
                            break

            date_cols = []
            for col in df_s.columns:
                dt_obj = None
                if isinstance(col, (datetime, date, pd.Timestamp)):
                    dt_obj = pd.to_datetime(col)
                else:
                    s_col = str(col).strip()
                    if any(ch.isdigit() for ch in s_col) and ("-" in s_col or "/" in s_col):
                        parsed_dt = pd.to_datetime(s_col, dayfirst=not bool(re.match(r"^\d{4}[-/]", s_col)), errors="coerce")
                        if pd.notna(parsed_dt) and parsed_dt.year >= 2020:
                            dt_obj = parsed_dt
                if dt_obj is not None:
                    date_cols.append((
                        col,
                        dt_obj.strftime("%Y-%m-%d"),
                        dt_obj.strftime("%d-%b"),
                        dt_obj.strftime("%a"),
                        str(dt_obj.year),
                        dt_obj.strftime("%Y-%m"),
                    ))

            if not date_cols:
                continue

            for idx_r, r in df_s.iterrows():
                emp_no = ""
                if c_emp and pd.notna(r[c_emp]):
                    emp_no = str(r[c_emp]).strip().replace(".0", "")
                emp_name = ""
                if c_name and pd.notna(r[c_name]):
                    emp_name = str(r[c_name]).strip()

                if not emp_name or emp_name.lower() in ("nan", "none", "total", "sub total", "subtotal", "grand total"):
                    continue
                if emp_no.lower() in ("total", "s.no", "emp. no."):
                    continue
                if not emp_no:
                    emp_no = f"{unit_name}_{idx_r + 1}"

                emp_cat = "On-Roll"
                if c_cat and pd.notna(r[c_cat]):
                    cat_raw = str(r[c_cat]).strip()
                    if cat_raw and cat_raw.lower() not in ("nan", "none"):
                        emp_cat = cat_raw

                emp_uid = f"{unit_name}::{emp_no}"
                if emp_uid not in emp_profiles:
                    emp_profiles[emp_uid] = {
                        "uid": emp_uid,
                        "unit": unit_name,
                        "emp_no": emp_no,
                        "name": emp_name,
                        "category": emp_cat,
                        "timeline": {},
                    }

                for orig_col, d_iso, d_short, d_wd, d_yr, d_ym in date_cols:
                    parsed_cell = _mp_parse_code(r[orig_col])
                    if parsed_cell is None:
                        continue
                    emp_profiles[emp_uid]["timeline"][d_iso] = {
                        "date": d_iso,
                        "short": d_short,
                        "weekday": d_wd,
                        "year": d_yr,
                        "month": d_ym,
                        "status": parsed_cell["status"],
                        "shift": parsed_cell["shift"],
                        "raw": parsed_cell["raw"],
                    }
                    daily_events.append({
                        "date": d_iso,
                        "short": d_short,
                        "weekday": d_wd,
                        "year": d_yr,
                        "month": d_ym,
                        "unit": unit_name,
                        "emp_no": emp_no,
                        "name": emp_name,
                        "category": emp_cat,
                        "shift": parsed_cell["shift"],
                        "status": parsed_cell["status"],
                        "raw": parsed_cell["raw"],
                    })

    if not daily_events:
        return {
            "available": False,
            "folder_path": mp_root,
            "cutoff_date": default_cutoff_iso,
            "default_year": cur_year,
            "default_month": cur_month_ym,
            "years": [cur_year],
            "months": [cur_month_ym],
            "units": [],
            "shifts": [],
            "categories": [],
            "dates": [],
            "records": [],
            "employees": [],
        }

    all_dates_meta = {}
    for ev in daily_events:
        if ev["date"] not in all_dates_meta:
            all_dates_meta[ev["date"]] = {
                "date": ev["date"],
                "short": ev["short"],
                "weekday": ev["weekday"],
                "year": ev["year"],
                "month": ev["month"],
            }
    sorted_dates = [all_dates_meta[d] for d in sorted(all_dates_meta.keys())]
    years_avail = sorted({d["year"] for d in sorted_dates if d.get("year")}) or [cur_year]
    months_avail = sorted({d["month"] for d in sorted_dates if d.get("month")}) or [cur_month_ym]

    def_yr = cur_year if cur_year in years_avail else years_avail[-1]
    def_mo = cur_month_ym if cur_month_ym in months_avail else months_avail[-1]

    employee_list = []
    for uid, prof in sorted(emp_profiles.items(), key=lambda kv: (kv[1]["unit"], kv[1]["emp_no"])):
        tl = prof["timeline"]
        ordered_days = [tl[d["date"]] for d in sorted_dates if d["date"] in tl]
        present_d = sum(1 for x in ordered_days if x["status"] == "PRESENT")
        leave_d = sum(1 for x in ordered_days if x["status"] == "LEAVE")
        absent_d = sum(1 for x in ordered_days if x["status"] == "ABSENT")
        off_d = sum(1 for x in ordered_days if x["status"] == "OFF")

        max_consec_abs = 0
        cur_streak = 0
        absent_dates_list = []
        shift_counts = {}
        for x in ordered_days:
            if x["shift"] != "OFF":
                shift_counts[x["shift"]] = shift_counts.get(x["shift"], 0) + 1
            if x["status"] == "ABSENT":
                cur_streak += 1
                max_consec_abs = max(max_consec_abs, cur_streak)
                absent_dates_list.append(f"{x['short']} ({x['raw']})")
            elif x["status"] != "OFF":
                cur_streak = 0

        primary_shift = max(shift_counts.items(), key=lambda kv: kv[1])[0] if shift_counts else "General"
        is_chronic = (max_consec_abs >= 3) or (absent_d >= 3)

        employee_list.append({
            "uid": uid,
            "unit": prof["unit"],
            "emp_no": prof["emp_no"],
            "name": prof["name"],
            "category": prof["category"],
            "primary_shift": primary_shift,
            "present_days": present_d,
            "leave_days": leave_d,
            "absent_days": absent_d,
            "off_days": off_d,
            "max_consec_absent": max_consec_abs,
            "is_chronic": is_chronic,
            "absent_dates": ", ".join(absent_dates_list) if absent_dates_list else "--",
        })

    units = sorted({r["unit"] for r in daily_events})
    shifts = [s for s in ["Shift A (1st)", "Shift B (2nd)", "Shift C (3rd)", "General"] if any(r["shift"] == s for r in daily_events)]
    categories = sorted({r["category"] for r in daily_events})

    print(f" [MANPOWER] Loaded {len(employee_list)} employees across {units} (Years: {years_avail}, Months: {months_avail})")
    req_by_month = load_manpower_requirement_daily()
    cal_work_days_by_ym = {}
    f_cal_mp = resolve_exact_file(INPUT_DIR, EXACT_FILES["calendar"], required=False)
    if f_cal_mp:
        try:
            raw_cal_mp = read_calendar_main_sheet(f_cal_mp)
            c_cd = find_col(raw_cal_mp, ["Date", "Calendar Date", "Day"])
            c_cw = find_col(raw_cal_mp, ["Is_Working", "Working Day", "Working", "Status", "Work"])
            if c_cd:
                df_cal_mp = pd.DataFrame()
                df_cal_mp["Date_Obj"] = pd.to_datetime(raw_cal_mp[c_cd], dayfirst=True, errors="coerce")
                if c_cw:
                    w_raw_mp = raw_cal_mp[c_cw]
                    if pd.api.types.is_numeric_dtype(w_raw_mp):
                        df_cal_mp["Is_Work_Flag"] = (to_num(w_raw_mp) > 0).astype(int)
                    else:
                        df_cal_mp["Is_Work_Flag"] = (
                            w_raw_mp.astype(str).str.strip().str.lower().isin(["1", "yes", "true", "w", "working"])
                        ).astype(int)
                else:
                    df_cal_mp["Is_Work_Flag"] = 1
                df_cal_mp = df_cal_mp.dropna(subset=["Date_Obj"])
                df_cal_mp["YM"] = df_cal_mp["Date_Obj"].dt.strftime("%Y-%m")
                for ym_k, grp_ym in df_cal_mp.groupby("YM"):
                    cal_work_days_by_ym[str(ym_k)] = int(grp_ym["Is_Work_Flag"].sum())
        except Exception as e:
            print(f"[WARNING] Could not compute calendar working days in manpower payload: {e}")

    return {
        "available": True,
        "folder_path": mp_root,
        "cutoff_date": sorted_dates[-1]["date"] if sorted_dates else default_cutoff_iso,
        "default_year": def_yr,
        "default_month": def_mo,
        "years": years_avail,
        "months": months_avail,
        "units": units,
        "shifts": shifts,
        "categories": categories,
        "dates": sorted_dates,
        "records": daily_events,
        "employees": employee_list,
        "requirements_by_month": req_by_month,
        "working_days_by_month": cal_work_days_by_ym,
    }
# ==============================================================================
# 4. CORE DATA ENGINE (UNIFIED EXECUTIVE SUMMARY II + CRITICAL RMPM)
# ==============================================================================

# ==============================================================================
# EMBEDDED DAILY EXECUTIVE UPDATE ENGINE
# ==============================================================================
DEFAULT_INPUT_DIR = r"C:\01 KSPG\2 MIS\Dec 2026\Daily Production MIS\Input"
DEFAULT_OUT_DIR = r"C:\01 KSPG\2 MIS\Dec 2026\Daily Production MIS"


def _deu_resolve_file(search_dirs, candidates):
    if isinstance(search_dirs, str):
        search_dirs = [search_dirs]
    norm_targets = [os.path.splitext(c)[0].strip().lower() for c in candidates]
    for d in search_dirs:
        if not d or not os.path.exists(d):
            continue
        for fname in os.listdir(d):
            if fname.startswith("~$"):
                continue
            base, ext = os.path.splitext(fname)
            if ext.lower() in (".xlsx", ".xls", ".xlsm") and base.strip().lower() in norm_targets:
                return os.path.join(d, fname)
    return None


def _deu_find_col(df, candidates):
    norm_map = {re.sub(r"\s+", " ", str(c)).strip().lower(): c for c in df.columns}
    for cand in candidates:
        k = re.sub(r"\s+", " ", cand).strip().lower()
        if k in norm_map:
            return norm_map[k]
    for cand in candidates:
        k = re.sub(r"\s+", " ", cand).strip().lower()
        for nc, oc in norm_map.items():
            if k in nc:
                return oc
    return None


def _deu_clean_part(series):
    if series is None:
        return pd.Series(dtype=str)
    s = series.fillna("").astype(str).str.strip().str.replace(r"\.0$", "", regex=True)
    return s.str.replace(r"^0+(?=[1-9])", "", regex=True)


def _deu_to_num(series):
    if series is None:
        return pd.Series(dtype=float)
    if pd.api.types.is_numeric_dtype(series):
        return series.fillna(0.0).astype(float)
    cleaned = series.astype(str).str.replace(",", "", regex=False).str.replace("%", "", regex=False).str.strip()
    return pd.to_numeric(cleaned, errors="coerce").fillna(0.0).astype(float)


def _deu_clean_str(series):
    if series is None:
        return pd.Series(dtype=str)
    return series.fillna("").astype(str).str.strip().replace({"nan": "", "None": "", "NaT": ""})


def _deu_is_valid_mf(val):
    if val is None:
        return False
    s = str(val).strip().upper()
    return s not in ("", "NAN", "NONE", "NULL", "UNMAPPED", "UNMAPPED MF", "YES", "NO", "TRUE", "FALSE", "0", "1", "-", "TOTAL")


def _deu_normalize_mf_short(mf_name):
    """Maps MF1->M1, MF2->M2, MF3->M3, Machining->M/C while preserving original label."""
    s = str(mf_name).strip()
    up = s.upper()
    if up in ("MF1", "M1", "MINI FACTORY 1"):
        return "M1"
    if up in ("MF2", "M2", "MINI FACTORY 2"):
        return "M2"
    if up in ("MF3", "M3", "MINI FACTORY 3"):
        return "M3"
    if "MACHINING" in up or up == "M/C":
        return "M/C"
    return s


def _deu_read_crm_rollover_sheet(filepath):
    """Smartly scans rows 0..15 in Weekly_Rollover_Plan (or first matching sheet) for Part no. & W1 columns."""
    xl = pd.ExcelFile(filepath)
    preferred = [s for s in xl.sheet_names if "rollover" in s.lower() or "weekly" in s.lower()]
    sheets_to_try = preferred + [s for s in xl.sheet_names if s not in preferred]
    for sh in sheets_to_try:
        prev = pd.read_excel(filepath, sheet_name=sh, header=None, nrows=15)
        if prev.empty:
            continue
        for ri in range(len(prev)):
            row_vals = [re.sub(r"\s+", " ", str(v)).strip().lower() for v in prev.iloc[ri] if pd.notna(v)]
            has_part = any("part no" in x or "part #" in x or "part number" in x for x in row_vals)
            has_wk = any("w1_" in x or "wk01" in x or "adj_plan" in x or "adj plan" in x for x in row_vals)
            if has_part and has_wk:
                df = pd.read_excel(filepath, sheet_name=sh, header=ri).dropna(how="all").reset_index(drop=True)
                return df
    return pd.read_excel(filepath).dropna(how="all").reset_index(drop=True)


def build_daily_executive_update_payload(input_dir=None, out_dir=None, ref_date_iso=None):
    in_dir = input_dir if (input_dir and os.path.exists(input_dir)) else (
        DEFAULT_INPUT_DIR if os.path.exists(DEFAULT_INPUT_DIR) else os.path.dirname(os.path.abspath(__file__))
    )
    parent_dir = out_dir if (out_dir and os.path.exists(out_dir)) else (
        os.path.dirname(in_dir) if os.path.basename(in_dir).lower() == "input" else in_dir
    )
    search_dirs = [in_dir, parent_dir]

    f_plan = _deu_resolve_file(search_dirs, ["Production Plan.xlsx"])
    f_mb51 = _deu_resolve_file(search_dirs, EXACT_FILES["mb51"])
    strict_crm_rollover_path = r"C:\01 KSPG\2 MIS\Dec 2026\Daily Production MIS\CRM_Weekly_Rollover_Plan.xlsx"
    if os.path.exists(strict_crm_rollover_path):
        f_crm_out = strict_crm_rollover_path
    else:
        f_crm_out = _deu_resolve_file([parent_dir, in_dir], ["CRM_Weekly_Rollover_Plan.xlsx"])
    f_cal = _deu_resolve_file(search_dirs, EXACT_FILES["calendar"])
    f_price = _deu_resolve_file(search_dirs, ["Price.xlsx"])
    f_master = _deu_resolve_file(search_dirs, ["Master.xlsx"])
    f_dev = _deu_resolve_file(search_dirs, ["Executive_4M_Deviation_Log.xlsx"])

    # 1. Price, Master & Product Descriptions Mapping
    price_map = {}
    desc_map = {}
    if f_price:
        df_pr = pd.read_excel(f_price)
        cp = _deu_find_col(df_pr, ["Part #", "Part Number", "Material Number", "Material", "Product Number"])
        cv = _deu_find_col(df_pr, ["Sales price / Unit", "Sales price", "Unit Price", "Price", "Rate"])
        cn = _deu_find_col(df_pr, ["Product name", "Description", "Products"])
        if cp and cv:
            for _, r in df_pr.iterrows():
                p = _deu_clean_part(pd.Series([r[cp]])).iloc[0]
                v = float(_deu_to_num(pd.Series([r[cv]])).iloc[0])
                if p:
                    if v > 0:
                        price_map[p] = v
                    if cn and p not in desc_map:
                        nm = _deu_clean_str(pd.Series([r[cn]])).iloc[0]
                        if nm:
                            desc_map[p] = nm

    master_mf_map = {}
    master_line_map = {}
    master_line_mf_map = {}
    if f_master:
        df_m = pd.read_excel(f_master)
        cm_p = _deu_find_col(df_m, ["Part #", "Part Number", "Material Number", "Material", "Product Number"])
        cm_mf = _deu_find_col(df_m, ["Minifactory", "Mini Factory", "MF"])
        cm_ln = _deu_find_col(df_m, ["Line", "Production Line"])
        cm_ds = _deu_find_col(df_m, ["Description", "Material Description", "Product Name"])
        if cm_p:
            for _, r in df_m.iterrows():
                p = _deu_clean_part(pd.Series([r[cm_p]])).iloc[0]
                mf = _deu_clean_str(pd.Series([r[cm_mf]])).iloc[0] if cm_mf else ""
                ln = _deu_clean_str(pd.Series([r[cm_ln]])).iloc[0] if cm_ln else ""
                ds = _deu_clean_str(pd.Series([r[cm_ds]])).iloc[0] if cm_ds else ""
                if p:
                    if _deu_is_valid_mf(mf):
                        master_mf_map[p] = mf
                        if ln:
                            master_line_mf_map[ln.lower()] = mf
                    if ln:
                        master_line_map[p] = ln
                    if ds and p not in desc_map:
                        desc_map[p] = ds

    # 2. Calendar (Date -> Week no)
    cal_rows = []
    date_to_week = {}
    if f_cal:
        df_c = read_calendar_main_sheet(f_cal)
        cc_d = _deu_find_col(df_c, ["Date", "Calendar Date"])
        cc_w = _deu_find_col(df_c, ["Is_Working", "Working Day", "Working"])
        cc_wk = _deu_find_col(df_c, ["Week no", "Week No", "Week", "Week_No"])
        if cc_d:
            df_c["Date_Obj"] = pd.to_datetime(df_c[cc_d], dayfirst=True, errors="coerce")
            df_c = df_c.dropna(subset=["Date_Obj"]).sort_values("Date_Obj").reset_index(drop=True)
            if cc_w:
                w_raw = df_c[cc_w]
                df_c["Is_Working"] = (_deu_to_num(w_raw) > 0).astype(int) if pd.api.types.is_numeric_dtype(w_raw) else (
                    w_raw.astype(str).str.strip().str.lower().isin(["1", "yes", "true", "w", "working"])
                ).astype(int)
            else:
                df_c["Is_Working"] = 1

            if cc_wk:
                wk_num = df_c[cc_wk].astype(str).str.extract(r"(\d+)")[0]
                df_c["Week_No"] = pd.to_numeric(wk_num, errors="coerce").fillna(0).astype(int)
            else:
                df_c["Week_No"] = ((df_c["Date_Obj"].dt.day - 1) // 7 + 1).astype(int)

            for _, r in df_c.iterrows():
                d_iso = r["Date_Obj"].strftime("%Y-%m-%d")
                w_no = int(r["Week_No"]) if int(r["Week_No"]) > 0 else ((r["Date_Obj"].day - 1) // 7 + 1)
                date_to_week[d_iso] = w_no
                cal_rows.append({
                    "date": d_iso,
                    "short": r["Date_Obj"].strftime("%d-%b"),
                    "day_num": int(r["Date_Obj"].day),
                    "week_no": w_no,
                    "is_working": int(r["Is_Working"]),
                })

    # 3. Daily Plan from Production Plan.xlsx (All sheets: MF1, MF2, MF3, etc.)
    plan_frames = []
    if f_plan:
        xl_p = pd.ExcelFile(f_plan)
        for sh in xl_p.sheet_names:
            prev = pd.read_excel(f_plan, sheet_name=sh, header=None, nrows=20)
            if prev.empty:
                continue
            hdr_idx = None
            for ri in range(len(prev)):
                vals = [re.sub(r"\s+", " ", str(v)).strip().lower() for v in prev.iloc[ri] if pd.notna(v)]
                if any("product number" in x or "part" in x for x in vals) and any("mini factory" in x or "total" in x or "date" in x for x in vals):
                    hdr_idx = ri
                    break
            if hdr_idx is None:
                continue
            dfs = pd.read_excel(f_plan, sheet_name=sh, header=hdr_idx).dropna(how="all").reset_index(drop=True)
            cp = _deu_find_col(dfs, ["Product Number", "Part Number", "Part #", "Material"])
            cmf = _deu_find_col(dfs, ["Mini Factory", "Minifactory", "MF"])
            cln = _deu_find_col(dfs, ["Line", "Production Line"])
            cnm = _deu_find_col(dfs, ["Product Name / Shifts", "Product Name", "Description", "Products"])
            cd = _deu_find_col(dfs, ["Date", "Plan Date"])
            ct = _deu_find_col(dfs, ["Total", "Production Plan", "Plan"])
            if not cp:
                continue

            sub = pd.DataFrame()
            sub["Part"] = _deu_clean_part(dfs[cp])
            if cmf:
                raw_mf = dfs[cmf].replace({"": np.nan, "nan": np.nan, "None": np.nan}).ffill()
                mf_s = _deu_clean_str(raw_mf)
                sub["MF"] = np.where(mf_s.apply(_deu_is_valid_mf), mf_s, str(sh).strip())
            else:
                sub["MF"] = str(sh).strip()

            sub["Line"] = _deu_clean_str(dfs[cln]) if cln else ""
            sub["Name"] = _deu_clean_str(dfs[cnm]) if cnm else ""

            shifts = [c for c in dfs.columns if str(c).strip().upper() in ("A", "B", "C")]
            sh_sum = dfs[shifts].apply(_deu_to_num).sum(axis=1) if shifts else pd.Series(0.0, index=dfs.index)
            if ct:
                tot_s = _deu_to_num(dfs[ct])
                sub["Plan_Qty"] = np.where((tot_s == 0) & (sh_sum > 0), sh_sum, tot_s)
            else:
                sub["Plan_Qty"] = sh_sum

            if cd:
                raw_d = dfs[cd].replace({"": np.nan, "nan": np.nan, "None": np.nan}).ffill()
                sub["Date"] = pd.to_datetime(raw_d, dayfirst=True, errors="coerce").dt.strftime("%Y-%m-%d").fillna("")
            else:
                sub["Date"] = ""

            sub = sub[(sub["Part"] != "") & (~sub["Part"].str.lower().isin(["total", "product number", "nan"]))].copy()
            if not sub.empty:
                plan_frames.append(sub)

    df_plan_all = pd.concat(plan_frames, ignore_index=True) if plan_frames else pd.DataFrame(columns=["Part", "MF", "Line", "Name", "Plan_Qty", "Date"])
    part_to_mf = {}
    part_to_line = {}
    for _, r in df_plan_all.iterrows():
        p_id = r["Part"]
        if _deu_is_valid_mf(r["MF"]) and p_id not in part_to_mf:
            part_to_mf[p_id] = str(r["MF"]).strip()
        if r["Line"] and p_id not in part_to_line:
            part_to_line[p_id] = str(r["Line"]).strip()
        if r["Name"] and p_id not in desc_map:
            desc_map[p_id] = str(r["Name"]).strip()

    # 4. Actual Production from Mb51.xlsx (101 '+' & 102 '-', German Time -> IST & 07:30 Shift Day)
    tz_cfg_deu = load_tz_config_from_calendar(f_cal)
    if f_mb51:
        mb_loaded, _ = load_mb51_with_ist_shift(f_mb51, tz_cfg_deu)
        if not mb_loaded.empty:
            mb_loaded = mb_loaded[mb_loaded["Date"] != ""].copy()
            mb_loaded["Act_Qty"] = mb_loaded["Qty"]
            mb51_rows = mb_loaded
            for _, r in mb51_rows[mb51_rows["Desc"] != ""].drop_duplicates(subset=["Part"]).iterrows():
                if r["Part"] not in desc_map:
                    desc_map[r["Part"]] = r["Desc"]
        else:
            mb51_rows = pd.DataFrame(columns=["Part", "Desc", "MvT", "Act_Qty", "Date", "Shift"])
    else:
        mb51_rows = pd.DataFrame(columns=["Part", "Desc", "MvT", "Act_Qty", "Date", "Shift"])

    valid_act_dates = sorted(mb51_rows["Date"].unique().tolist()) if not mb51_rows.empty else []
    cutoff_date = ref_date_iso if ref_date_iso else (valid_act_dates[-1] if valid_act_dates else "")

    # 5. Read CRM_Weekly_Rollover_Plan.xlsx (Strictly exact values, NO rollover calculation)
    wk_ranges = {}
    if cal_rows:
        cal_df_tmp = pd.DataFrame(cal_rows)
        for w_no, grp in cal_df_tmp.groupby("week_no"):
            wk_ranges[int(w_no)] = f"{grp['short'].iloc[0]} – {grp['short'].iloc[-1]}"

    crm_part_line_map = {}
    week_part_rows = []
    weekly_summary = []

    if f_crm_out and os.path.exists(f_crm_out):
        df_crm = _deu_read_crm_rollover_sheet(f_crm_out)
        c_ln = _deu_find_col(df_crm, ["Line"])
        c_pt = _deu_find_col(df_crm, ["Part no.", "Part no", "Part Number", "Part #"])
        c_ds = _deu_find_col(df_crm, ["Description", "Product Name"])

        wk_adj_map = {}
        wk_base_map = {}
        wk_carry_map = {}
        wk_act_map = {}
        for w_num in range(1, 7):
            c_base = _deu_find_col(df_crm, [f"W{w_num}_Base_Plan", f"W{w_num} Base Plan"])
            c_car = _deu_find_col(df_crm, [f"W{w_num}_Carryover", f"W{w_num} Carryover"])
            c_adj = _deu_find_col(df_crm, [f"W{w_num}_Adj_Plan", f"W{w_num} Adj Plan"])
            c_act = _deu_find_col(df_crm, [f"W{w_num}_Actual", f"W{w_num} Actual"])
            if c_adj or c_base:
                if c_base:
                    wk_base_map[w_num] = c_base
                if c_car:
                    wk_carry_map[w_num] = c_car
                if c_adj:
                    wk_adj_map[w_num] = c_adj
                if c_act:
                    wk_act_map[w_num] = c_act

        all_crm_wks = sorted(set(wk_adj_map.keys()).union(set(wk_base_map.keys())))
        if c_pt and all_crm_wks:
            df_crm_clean = df_crm[_deu_clean_part(df_crm[c_pt]) != ""].copy()
            df_crm_clean = df_crm_clean[~df_crm_clean[c_pt].astype(str).str.strip().str.lower().isin(["total", "grand total", "part no.", "part no"])].copy()
            df_crm_clean["Part"] = _deu_clean_part(df_crm_clean[c_pt])
            df_crm_clean["Line"] = _deu_clean_str(df_crm_clean[c_ln]) if c_ln else ""
            df_crm_clean["Desc"] = _deu_clean_str(df_crm_clean[c_ds]) if c_ds else ""

            for _, r in df_crm_clean.iterrows():
                if r["Line"] and r["Part"] not in crm_part_line_map:
                    crm_part_line_map[r["Part"]] = r["Line"]
                if r["Desc"] and r["Part"] not in desc_map:
                    desc_map[r["Part"]] = r["Desc"]

            df_crm_clean["MF"] = df_crm_clean.apply(
                lambda r: part_to_mf.get(r["Part"])
                or master_mf_map.get(r["Part"])
                or ("Machining" if "machining" in str(r["Line"]).lower() else master_line_mf_map.get(str(r["Line"]).lower(), "MF1")),
                axis=1,
            )
            df_crm_clean["MF_Short"] = df_crm_clean["MF"].apply(_deu_normalize_mf_short)
            df_crm_clean["Eff_Line"] = df_crm_clean.apply(
                lambda r: r["Line"] or master_line_map.get(r["Part"], "") or part_to_line.get(r["Part"], "") or r["MF_Short"],
                axis=1,
            )
            df_crm_clean["Price"] = df_crm_clean["Part"].map(price_map).fillna(0.0)
            is_fg = df_crm_clean["MF_Short"] != "M/C"

            for w_num in all_crm_wks:
                base_s = _deu_to_num(df_crm_clean[wk_base_map[w_num]]) if w_num in wk_base_map else pd.Series(0.0, index=df_crm_clean.index)
                car_s = _deu_to_num(df_crm_clean[wk_carry_map[w_num]]) if w_num in wk_carry_map else pd.Series(0.0, index=df_crm_clean.index)
                adj_s = _deu_to_num(df_crm_clean[wk_adj_map[w_num]]) if w_num in wk_adj_map else (base_s + car_s)
                act_s = _deu_to_num(df_crm_clean[wk_act_map[w_num]]) if w_num in wk_act_map else pd.Series(0.0, index=df_crm_clean.index)

                w_base_q = float(base_s.sum())
                w_roll_q = float(car_s.sum())
                w_adj_q = float(adj_s.sum())
                w_act_q = float(act_s.sum())

                w_base_v = float(np.where(is_fg, base_s * df_crm_clean["Price"], 0.0).sum())
                w_roll_v = float(np.where(is_fg, car_s * df_crm_clean["Price"], 0.0).sum())
                w_adj_v = float(np.where(is_fg, adj_s * df_crm_clean["Price"], 0.0).sum())
                w_act_v = float(np.where(is_fg, act_s * df_crm_clean["Price"], 0.0).sum())

                weekly_summary.append({
                    "week_no": w_num,
                    "label": f"WK{w_num}",
                    "range": wk_ranges.get(w_num, f"Week {w_num}"),
                    "base_q": round(w_base_q, 2),
                    "rollover_q": round(w_roll_q, 2),
                    "plan_q": round(w_adj_q, 2),
                    "act_q": round(w_act_q, 2),
                    "base_v": round(w_base_v, 2),
                    "rollover_v": round(w_roll_v, 2),
                    "plan_v": round(w_adj_v, 2),
                    "act_v": round(w_act_v, 2),
                    "pva_q_pct": round((w_act_q / w_adj_q * 100.0), 1) if w_adj_q > 0 else 0.0,
                    "pva_v_pct": round((w_act_v / w_adj_v * 100.0), 1) if w_adj_v > 0 else 0.0,
                })

                # Also store part-level weekly rows so MF and Line filters filter the Gantt chart dynamically
                for idx_r, r_row in df_crm_clean.iterrows():
                    bq = float(base_s.loc[idx_r])
                    rq = float(car_s.loc[idx_r])
                    aq_p = float(adj_s.loc[idx_r])
                    aq_a = float(act_s.loc[idx_r])
                    if bq == 0 and rq == 0 and aq_p == 0 and aq_a == 0:
                        continue
                    pr = float(r_row["Price"]) if r_row["MF_Short"] != "M/C" else 0.0
                    week_part_rows.append({
                        "week_no": w_num,
                        "label": f"WK{w_num}",
                        "range": wk_ranges.get(w_num, f"Week {w_num}"),
                        "mf": r_row["MF_Short"],
                        "line": r_row["Eff_Line"],
                        "part": r_row["Part"],
                        "base_q": round(bq, 2),
                        "rollover_q": round(rq, 2),
                        "plan_q": round(aq_p, 2),
                        "act_q": round(aq_a, 2),
                        "base_v": round(bq * pr, 2),
                        "rollover_v": round(rq * pr, 2),
                        "plan_v": round(aq_p * pr, 2),
                        "act_v": round(aq_a * pr, 2),
                    })

    # Reference set of Product Numbers strictly from Production Plan.xlsx
    prod_plan_part_set = set(df_plan_all["Part"].unique()) if not df_plan_all.empty else set()

    # Resolve MF and Line for every part in Production Plan & Mb51
    def resolve_line_for_part(p_id, mf_short):
        return (
            master_line_map.get(p_id, "")
            or crm_part_line_map.get(p_id, "")
            or part_to_line.get(p_id, "")
            or mf_short
        )

    # Keep a copy of all MB51 rows (with Week_No & Date) for CRM Weekly cutoff filtering
    mb51_all_for_crm = mb51_rows.copy()
    if not mb51_all_for_crm.empty:
        mb51_all_for_crm["Week_No"] = mb51_all_for_crm["Date"].map(
            lambda d: date_to_week.get(d, (int(d.split("-")[2]) - 1) // 7 + 1 if "-" in d else 1)
        )

    # Identify Machining parts from Master / CRM so Machining (M/C) is never dropped
    machining_part_set = {
        p_k for p_k, mf_v in master_mf_map.items()
        if _deu_normalize_mf_short(mf_v) == "M/C"
    }
    for r_wk in week_part_rows:
        if r_wk.get("mf") == "M/C":
            machining_part_set.add(str(r_wk["part"]))

    allowed_deu_parts = prod_plan_part_set.union(machining_part_set) if prod_plan_part_set else set()

    if not mb51_rows.empty:
        # Include Production Plan.xlsx parts + Machining (M/C) parts
        if allowed_deu_parts:
            mb51_rows = mb51_rows[mb51_rows["Part"].isin(allowed_deu_parts)].copy()
        mb51_rows["MF"] = mb51_rows["Part"].map(
            lambda p: part_to_mf.get(p) or master_mf_map.get(p, "") or ("Machining" if p in machining_part_set else "")
        )
        mb51_rows = mb51_rows[mb51_rows["MF"].apply(_deu_is_valid_mf)].copy()
        mb51_rows["MF_Short"] = mb51_rows["MF"].apply(_deu_normalize_mf_short)
        mb51_rows["Eff_Line"] = mb51_rows.apply(lambda r: resolve_line_for_part(r["Part"], r["MF_Short"]), axis=1)
        mb51_rows["Price"] = mb51_rows["Part"].map(price_map).fillna(0.0)
        mb51_rows["Act_Val"] = np.where(mb51_rows["MF_Short"] == "M/C", 0.0, mb51_rows["Act_Qty"] * mb51_rows["Price"])
        mb51_rows["Week_No"] = mb51_rows["Date"].map(lambda d: date_to_week.get(d, (int(d.split("-")[2]) - 1) // 7 + 1 if "-" in d else 1))

    if not df_plan_all.empty:
        df_plan_all["MF_Short"] = df_plan_all["MF"].apply(_deu_normalize_mf_short)
        df_plan_all["Eff_Line"] = df_plan_all.apply(lambda r: resolve_line_for_part(r["Part"], r["MF_Short"]), axis=1)
        df_plan_all["Price"] = df_plan_all["Part"].map(price_map).fillna(0.0)
        df_plan_all["Plan_Val"] = np.where(df_plan_all["MF_Short"] == "M/C", 0.0, df_plan_all["Plan_Qty"] * df_plan_all["Price"])

    # 6. Build Part-Level Daily Series (enables dynamic MF + Line filtering & Date->Material drill-down)
    all_daily_dates = sorted(
        set(df_plan_all[df_plan_all["Date"] != ""]["Date"].unique())
        .union(set(mb51_rows["Date"].unique() if not mb51_rows.empty else []))
    )

    plan_grp = (
        df_plan_all[df_plan_all["Date"] != ""]
        .groupby(["Date", "Part", "MF_Short", "Eff_Line"], as_index=False)
        .agg(Plan_Qty=("Plan_Qty", "sum"), Plan_Val=("Plan_Val", "sum"))
        if not df_plan_all.empty
        else pd.DataFrame(columns=["Date", "Part", "MF_Short", "Eff_Line", "Plan_Qty", "Plan_Val"])
    )
    act_grp = (
        mb51_rows[mb51_rows["Date"] != ""]
        .groupby(["Date", "Part", "MF_Short", "Eff_Line"], as_index=False)
        .agg(Act_Qty=("Act_Qty", "sum"), Act_Val=("Act_Val", "sum"))
        if not mb51_rows.empty
        else pd.DataFrame(columns=["Date", "Part", "MF_Short", "Eff_Line", "Act_Qty", "Act_Val"])
    )

    # Since Machining daily plan is not available in Production Plan.xlsx, compute daily Prorata CRM Plan
    # across working days in Calendar.xlsx for Machining (M/C) parts
    if week_part_rows and cal_rows:
        tot_cal_work_days = max(1, sum(int(c["is_working"]) for c in cal_rows))
        working_cal_dates = [c["date"] for c in cal_rows if int(c["is_working"]) == 1]
        mc_part_crm_tot = {}
        mc_part_line_lookup = {}
        for wp in week_part_rows:
            if wp.get("mf") == "M/C":
                pt_id = str(wp["part"])
                mc_part_crm_tot[pt_id] = mc_part_crm_tot.get(pt_id, 0.0) + float(wp.get("base_q", 0.0))
                if pt_id not in mc_part_line_lookup:
                    mc_part_line_lookup[pt_id] = str(wp.get("line", "M/C"))
        if mc_part_crm_tot and working_cal_dates:
            mc_prorata_rows = []
            for pt_id, tot_crm_q in mc_part_crm_tot.items():
                if tot_crm_q <= 0:
                    continue
                daily_prorata_q = tot_crm_q / tot_cal_work_days
                ln_val = mc_part_line_lookup.get(pt_id, "M/C")
                for d_iso in working_cal_dates:
                    mc_prorata_rows.append({
                        "Date": d_iso,
                        "Part": pt_id,
                        "MF_Short": "M/C",
                        "Eff_Line": ln_val,
                        "Plan_Qty": daily_prorata_q,
                        "Plan_Val": 0.0,
                    })
            if mc_prorata_rows:
                df_mc_pro = pd.DataFrame(mc_prorata_rows)
                plan_grp = pd.concat([plan_grp, df_mc_pro], ignore_index=True).groupby(
                    ["Date", "Part", "MF_Short", "Eff_Line"], as_index=False
                ).agg(Plan_Qty=("Plan_Qty", "sum"), Plan_Val=("Plan_Val", "sum"))

    merged_dp = pd.merge(plan_grp, act_grp, on=["Date", "Part", "MF_Short", "Eff_Line"], how="outer").fillna(0.0)
    part_daily_records = []
    for _, r in merged_dp.sort_values(["Date", "MF_Short", "Part"]).iterrows():
        d_iso = str(r["Date"])
        d_short = datetime.strptime(d_iso, "%Y-%m-%d").strftime("%d-%b")
        p_id = str(r["Part"])
        part_daily_records.append({
            "date": d_iso,
            "short": d_short,
            "mf": str(r["MF_Short"]),
            "line": str(r["Eff_Line"]),
            "part": p_id,
            "name": desc_map.get(p_id, p_id),
            "price": round(float(price_map.get(p_id, 0.0)), 4),
            "plan_q": round(float(r["Plan_Qty"]), 2),
            "act_q": round(float(r["Act_Qty"]), 2),
            "plan_v": round(float(r["Plan_Val"]), 2),
            "act_v": round(float(r["Act_Val"]), 2),
        })

    # Pre-aggregated defaults up to cutoff_date (for fallback compatibility)
    plant_daily = []
    mf_daily = []
    mf_order = ["M1", "M2", "M3", "M/C"]
    filtered_dates = [d for d in all_daily_dates if not cutoff_date or d <= cutoff_date]
    for d_iso in filtered_dates:
        p_sub = df_plan_all[df_plan_all["Date"] == d_iso] if not df_plan_all.empty else pd.DataFrame()
        a_sub = mb51_rows[mb51_rows["Date"] == d_iso] if not mb51_rows.empty else pd.DataFrame()
        p_q = float(p_sub["Plan_Qty"].sum()) if not p_sub.empty else 0.0
        p_v = float(p_sub["Plan_Val"].sum()) if not p_sub.empty else 0.0
        a_q = float(a_sub["Act_Qty"].sum()) if not a_sub.empty else 0.0
        a_v = float(a_sub["Act_Val"].sum()) if not a_sub.empty else 0.0
        d_short = datetime.strptime(d_iso, "%Y-%m-%d").strftime("%d-%b")
        plant_daily.append({
            "date": d_iso,
            "label": d_short,
            "short": d_short,
            "plan_q": round(p_q, 2),
            "act_q": round(a_q, 2),
            "plan_v": round(p_v, 2),
            "act_v": round(a_v, 2),
            "pva_q_pct": round((a_q / p_q * 100.0), 1) if p_q > 0 else (100.0 if a_q > 0 else 0.0),
            "pva_v_pct": round((a_v / p_v * 100.0), 1) if p_v > 0 else (100.0 if a_v > 0 else 0.0),
        })
        for mf_s in mf_order:
            mp = p_sub[p_sub["MF_Short"] == mf_s] if not p_sub.empty else pd.DataFrame()
            ma = a_sub[a_sub["MF_Short"] == mf_s] if not a_sub.empty else pd.DataFrame()
            mq_p = float(mp["Plan_Qty"].sum()) if not mp.empty else 0.0
            mv_p = float(mp["Plan_Val"].sum()) if not mp.empty else 0.0
            mq_a = float(ma["Act_Qty"].sum()) if not ma.empty else 0.0
            mv_a = float(ma["Act_Val"].sum()) if not ma.empty else 0.0
            mf_daily.append({
                "date": d_iso,
                "short": d_short,
                "mf": mf_s,
                "plan_q": round(mq_p, 2),
                "act_q": round(mq_a, 2),
                "plan_v": round(mv_p, 2),
                "act_v": round(mv_a, 2),
                "pva_q_pct": round((mq_a / mq_p * 100.0), 1) if mq_p > 0 else (100.0 if mq_a > 0 else 0.0),
                "pva_v_pct": round((mv_a / mv_p * 100.0), 1) if mv_p > 0 else (100.0 if mv_a > 0 else 0.0),
            })

    all_lines = sorted({
        x for x in (
            [r["line"] for r in part_daily_records if r["line"]]
            + [r["line"] for r in week_part_rows if r["line"]]
        )
        if x and x.upper() not in ("NAN", "NONE")
    })

    # Part-date MB51 actuals for CRM Weekly Gantt dynamic cutoff till selectedDate
    crm_daily_act_records = []
    if not mb51_all_for_crm.empty:
        grp_c = mb51_all_for_crm.groupby(["Date", "Week_No", "Part"], as_index=False)["Act_Qty"].sum()
        for _, r in grp_c.iterrows():
            crm_daily_act_records.append({
                "date": str(r["Date"]),
                "week_no": int(r["Week_No"]),
                "part": str(r["Part"]),
                "act_q": round(float(r["Act_Qty"]), 2),
            })

    return {
        "cutoff_date": cutoff_date,
        "lines": all_lines,
        "plant_daily": plant_daily,
        "mf_daily": mf_daily,
        "part_daily": part_daily_records,
        "weekly": weekly_summary,
        "week_parts": week_part_rows,
        "crm_daily_act": crm_daily_act_records,
        "calendar_weeks": cal_rows,
    }


def build_strict_data():
    f_plan = resolve_exact_file(INPUT_DIR, EXACT_FILES["prod_plan"], required=True)
    f_demand = resolve_exact_file(INPUT_DIR, EXACT_FILES["demand"], required=True)
    f_mb51 = resolve_exact_file(INPUT_DIR, EXACT_FILES["mb51"], required=True)
    f_price = resolve_exact_file(INPUT_DIR, EXACT_FILES["price"], required=True)
    f_cal = resolve_exact_file(INPUT_DIR, EXACT_FILES["calendar"], required=False)
    f_master = resolve_exact_file(INPUT_DIR, EXACT_FILES["master"], required=False)

    # A. PRICE.XLSX & MASTER.XLSX
    df_price = pd.read_excel(f_price)
    c_p_part = find_col(df_price, ["Part #", "Part Number", "Material Number", "Material", "Product Number"], required=True, file_label="Price.xlsx")
    c_p_val = find_col(df_price, ["Sales price / Unit", "Sales price", "Unit Price", "Price", "Rate"], required=True, file_label="Price.xlsx")
    c_p_name = find_col(df_price, ["Product name", "Description", "Products"], required=False, file_label="Price.xlsx")

    price_map = {}
    price_desc_map = {}
    for _, r in df_price.iterrows():
        p = clean_part(pd.Series([r[c_p_part]])).iloc[0]
        v = float(to_num(pd.Series([r[c_p_val]])).iloc[0])
        if p:
            if v > 0:
                price_map[p] = v
            if c_p_name and p not in price_desc_map:
                nm = clean_str(pd.Series([r[c_p_name]])).iloc[0]
                if nm:
                    price_desc_map[p] = nm

    master_map = {}
    if f_master:
        df_master = pd.read_excel(f_master)
        c_m_part = find_col(df_master, ["Part #", "Part Number", "Material Number", "Material", "Product Number"])
        c_m_desc = find_col(df_master, ["Description", "Material Description", "Product Name"])
        c_m_line = find_col(df_master, ["Line", "Production Line"])
        c_m_mf = find_col(df_master, ["Minifactory", "Mini Factory", "MF"])
        if c_m_part:
            for _, r in df_master.iterrows():
                p = clean_part(pd.Series([r[c_m_part]])).iloc[0]
                if p:
                    raw_mf = clean_str(pd.Series([r[c_m_mf]])).iloc[0] if c_m_mf else ""
                    master_map[p] = {
                        "Description": clean_str(pd.Series([r[c_m_desc]])).iloc[0] if c_m_desc else "",
                        "Line": clean_str(pd.Series([r[c_m_line]])).iloc[0] if c_m_line else "",
                        "Minifactory": raw_mf if is_valid_mf(raw_mf) else "",
                    }

    # B. CALENDAR.XLSX (Includes 'Week no' column for CRM Weekly Rollover)
    df_cal = pd.DataFrame()
    total_working_days = 25
    if f_cal:
        raw_cal = read_calendar_main_sheet(f_cal)
        c_cal_date = find_col(raw_cal, ["Date", "Calendar Date", "Day"])
        c_cal_work = find_col(raw_cal, ["Is_Working", "Working Day", "Working", "Status", "Work"])
        c_cal_week = find_col(raw_cal, ["Week no", "Week No", "Week", "Week_No"])
        if c_cal_date:
            df_cal["Date_Obj"] = pd.to_datetime(raw_cal[c_cal_date], dayfirst=True, errors="coerce")
            if c_cal_work:
                w_raw = raw_cal[c_cal_work]
                if pd.api.types.is_numeric_dtype(w_raw):
                    df_cal["Is_Work_Flag"] = (to_num(w_raw) > 0).astype(int)
                else:
                    df_cal["Is_Work_Flag"] = (
                        w_raw.astype(str).str.strip().str.lower().isin(["1", "yes", "true", "w", "working"])
                    ).astype(int)
            else:
                df_cal["Is_Work_Flag"] = 1

            if c_cal_week:
                wk_extracted = raw_cal[c_cal_week].astype(str).str.extract(r"(\d+)")[0]
                df_cal["Week_No"] = pd.to_numeric(wk_extracted, errors="coerce").fillna(0).astype(int)
            else:
                df_cal["Week_No"] = ((df_cal["Date_Obj"].dt.day - 1) // 7 + 1).fillna(1).astype(int)

            df_cal = df_cal.dropna(subset=["Date_Obj"]).sort_values("Date_Obj").reset_index(drop=True)
            df_cal["Week_No"] = np.where(df_cal["Week_No"] > 0, df_cal["Week_No"], (df_cal["Date_Obj"].dt.day - 1) // 7 + 1)
            df_cal["Date_Str"] = df_cal["Date_Obj"].dt.strftime("%Y-%m-%d")
            df_cal["Display_Date"] = df_cal["Date_Obj"].dt.strftime("%d-%b-%Y")
            df_cal["Short_Date"] = df_cal["Date_Obj"].dt.strftime("%#d-%b" if os.name == "nt" else "%-d-%b")
            df_cal["Cum_Work_Days"] = df_cal["Is_Work_Flag"].cumsum()
            calc_wd = int(df_cal["Is_Work_Flag"].sum())
            if calc_wd > 0:
                total_working_days = calc_wd

    # C. MB51.XLSX (101 '+' and 102 '-', German Time -> IST & 07:30-07:30 Shift Day)
    tz_cfg = load_tz_config_from_calendar(f_cal)
    mb51, mb51_tz_meta = load_mb51_with_ist_shift(f_mb51, tz_cfg)
    _mc = mb51_tz_meta.get("cols", {})
    print(
        f" [MB51 COLS] Material='{_mc.get('part')}' | MvT='{_mc.get('mvt')}' | Qty='{_mc.get('qty')}' | "
        f"PstngDate='{_mc.get('pstng_date')}' | EntryDate='{_mc.get('entry_date')}' | Time='{_mc.get('time')}'"
    )
    print(
        f" [MB51 TZ/SHIFT] Rows: {mb51_tz_meta['total_rows']} | "
        f"Time-Adjusted: {mb51_tz_meta['used_time_shift']} | "
        f"TZ Source: {mb51_tz_meta['tz_source']} | "
        f"Day Start: {mb51_tz_meta['shift_day_start']} IST | "
        f"Date-Shifted Rows: {mb51_tz_meta['shifted_rows']} | "
        f"Shift Qty A={mb51_tz_meta['shift_qty']['A']:.0f}, B={mb51_tz_meta['shift_qty']['B']:.0f}, C={mb51_tz_meta['shift_qty']['C']:.0f}"
    )

    mb51_desc_map = (
        mb51[mb51["Desc"] != ""]
        .drop_duplicates(subset=["Part"], keep="first")
        .set_index("Part")["Desc"]
        .to_dict()
    )

    # D. DEMAND.XLSX
    df_demand = read_excel_smart_header(f_demand, ["Part", "Product", "Plan", "Target"])
    c_d_part = find_col(df_demand, ["Part #", "Part Number", "Material", "Product Number"], required=True, file_label="Demand.xlsx")
    c_d_prod = find_col(df_demand, ["Products", "Product", "Description", "Product Name"])
    c_d_mf = find_col(df_demand, ["Mini Factory", "Minifactory", "MF"])
    c_d_plan = find_col(
        df_demand,
        ["Dec Production plan", "Nov Production plan", "Production plan", "Production Plan", "Oct Production plan", "Monthly Plan", "Plan"],
    )
    c_d_tgt = find_col(df_demand, ["Target 100%", "Target", "100% Target"])

    demand_month_map = {}
    demand_desc_map = {}
    demand_mf_map = {}
    for _, r in df_demand.iterrows():
        p = clean_part(pd.Series([r[c_d_part]])).iloc[0]
        if not p:
            continue
        pl_v = float(to_num(pd.Series([r[c_d_plan]])).iloc[0]) if c_d_plan else 0.0
        tg_v = float(to_num(pd.Series([r[c_d_tgt]])).iloc[0]) if c_d_tgt else 0.0
        eff_demand = pl_v if pl_v > 0 else tg_v
        if eff_demand > 0:
            demand_month_map[p] = demand_month_map.get(p, 0.0) + eff_demand
        if c_d_prod and p not in demand_desc_map:
            d_str = clean_str(pd.Series([r[c_d_prod]])).iloc[0]
            if d_str:
                demand_desc_map[p] = d_str
        if c_d_mf and p not in demand_mf_map:
            dmf = clean_str(pd.Series([r[c_d_mf]])).iloc[0]
            if is_valid_mf(dmf):
                demand_mf_map[p] = dmf

    # E. PRODUCTION PLAN.XLSX (MF1, MF2, MF3)
    plan_df = read_all_production_plan_sheets(f_plan)
    plan_df["Valid_MF"] = plan_df["Mini_Factory"].apply(lambda x: x if is_valid_mf(x) else "")

    plan_meta_by_part = plan_df.groupby("Part", as_index=False).agg(
        Mini_Factory=("Valid_MF", lambda s: next((x for x in s if is_valid_mf(x)), "")),
        Product_Name=("Product_Name", lambda s: next((x for x in s if x and str(x).strip().lower() not in ["yes", "no", "total"]), "")),
        Total_Plan_Sheet_Qty=("Row_Plan_Qty", "sum"),
    )
    plan_part_map = plan_meta_by_part.set_index("Part").to_dict(orient="index")

    daily_explicit_plan = (
        plan_df[plan_df["Date"] != ""]
        .groupby(["Date", "Part"], as_index=False)
        .agg(
            Row_Plan_Qty=("Row_Plan_Qty", "sum"),
            Shift_A_Qty=("Shift_A_Qty", "sum"),
            Shift_B_Qty=("Shift_B_Qty", "sum"),
            Shift_C_Qty=("Shift_C_Qty", "sum"),
        )
    )
    explicit_day_part_map = {
        (str(r["Date"]), str(r["Part"])): float(r["Row_Plan_Qty"])
        for _, r in daily_explicit_plan.iterrows()
    }
    explicit_shift_map = {
        (str(r["Date"]), str(r["Part"])): (
            float(r["Shift_A_Qty"]),
            float(r["Shift_B_Qty"]),
            float(r["Shift_C_Qty"]),
        )
        for _, r in daily_explicit_plan.iterrows()
    }

    valid_mb51_dates = sorted([d for d in mb51["Date"].unique() if d])
    valid_plan_dates = sorted([d for d in plan_df["Date"].unique() if d])
    cal_date_list = df_cal["Date_Str"].tolist() if not df_cal.empty else sorted(set(valid_mb51_dates).union(set(valid_plan_dates)))

    yesterday_iso = (date.today() - timedelta(days=1)).strftime("%Y-%m-%d")
    if yesterday_iso in cal_date_list:
        default_ref_date = yesterday_iso
    elif cal_date_list:
        prior_dates = [d for d in cal_date_list if d <= yesterday_iso]
        default_ref_date = prior_dates[-1] if prior_dates else cal_date_list[0]
    else:
        default_ref_date = yesterday_iso

    today_iso_str = date.today().strftime("%Y-%m-%d")
    all_plan_dates_list = sorted(set(cal_date_list).union(set(valid_plan_dates)))
    if today_iso_str in all_plan_dates_list:
        default_today_date = today_iso_str
    elif valid_plan_dates:
        future_p = [d for d in valid_plan_dates if d >= today_iso_str]
        default_today_date = future_p[0] if future_p else valid_plan_dates[-1]
    elif all_plan_dates_list:
        nxt_d = [d for d in all_plan_dates_list if d > default_ref_date]
        default_today_date = nxt_d[0] if nxt_d else all_plan_dates_list[-1]
    else:
        default_today_date = today_iso_str

    # E2. CRM WEEKLY ROLLOVER PLAN (CB ROW + WEEK CARRYOVER)
    crm_payload = build_crm_rollover_payload(df_cal, mb51, master_map, price_map, default_ref_date)
    crm_daily_plan_map = crm_payload.pop("daily_plan_map", {})
    crm_part_meta_map = crm_payload.pop("part_meta_map", {})

    # F. PRODUCT CATALOG (REFERENCE SHEET = PRODUCTION PLAN.XLSX)
    # Whatever product numbers are mentioned in Production Plan.xlsx, match MB51 (101, 102) actuals against them
    # (even when plan = 0 on a particular date and actual production > 0).
    mb51_total_by_part = mb51.groupby("Part")["Qty"].sum().to_dict()
    mach_master_parts = {
        p_k for p_k, m_v in master_map.items()
        if "machining" in str(m_v.get("Minifactory", "")).lower()
    }
    mach_crm_parts = {
        p_k for p_k, c_v in crm_part_meta_map.items()
        if "machining" in str(c_v.get("mf", "")).lower()
    }
    candidate_parts = sorted(set(plan_part_map.keys()).union(mach_master_parts).union(mach_crm_parts))

    product_catalog = []
    valid_part_lookup = {}
    missing_price_exceptions = []

    for part_no in candidate_parts:
        p_info = plan_part_map.get(part_no, {})
        c_info = crm_part_meta_map.get(part_no, {})
        m_info = master_map.get(part_no, {})

        mf_candidate = (
            p_info.get("Mini_Factory", "")
            or m_info.get("Minifactory", "")
            or demand_mf_map.get(part_no, "")
            or c_info.get("mf", "")
        )
        if not is_valid_mf(mf_candidate):
            continue
        mf = mf_candidate.strip()

        prod_name = (
            p_info.get("Product_Name", "")
            or m_info.get("Description", "")
            or price_desc_map.get(part_no, "")
            or demand_desc_map.get(part_no, "")
            or c_info.get("desc", "")
            or mb51_desc_map.get(part_no, "")
            or part_no
        )

        sheet_plan_q = float(p_info.get("Total_Plan_Sheet_Qty", 0.0))
        demand_q = float(demand_month_map.get(part_no, 0.0))
        tot_month_plan_q = demand_q if demand_q > 0 else sheet_plan_q
        tot_actual_q = float(mb51_total_by_part.get(part_no, 0.0))

        unit_price = float(price_map.get(part_no, 0.0))
        line_name = m_info.get("Line", "") or c_info.get("line", "") or mf

        # Exception Report: Part present in Production Plan.xlsx for which price is NOT maintained in Price.xlsx
        if part_no not in price_map or unit_price <= 0:
            missing_price_exceptions.append({
                "mf": mf,
                "line": line_name,
                "part": part_no,
                "name": prod_name,
                "prod_plan_qty": round(sheet_plan_q, 2),
                "demand_qty": round(demand_q, 2),
                "actual_qty": round(tot_actual_q, 2),
                "price_status": "Missing in Price.xlsx" if part_no not in price_map else "Zero / Invalid Rate (0.00)",
            })

        dev_key = f"PART::{mf}::{part_no}"

        p_obj = {
            "key": dev_key,
            "mf": mf,
            "line": line_name,
            "part": part_no,
            "name": prod_name,
            "unit_price": round(unit_price, 4),
            "tot_month_plan_q": round(tot_month_plan_q, 2),
            "tot_month_plan_v": round(tot_month_plan_q * unit_price, 2),
            "sheet_total_plan_q": round(sheet_plan_q, 2),
        }
        product_catalog.append(p_obj)
        valid_part_lookup[part_no] = p_obj

    if not df_cal.empty:
        full_cal_records = [
            {
                "date": str(r["Date_Str"]),
                "display": str(r["Display_Date"]),
                "short_date": str(r["Short_Date"]),
                "is_working": int(r["Is_Work_Flag"]),
                "week_no": int(r["Week_No"]),
                "cum_work_days": int(r["Cum_Work_Days"]),
            }
            for _, r in df_cal.iterrows()
        ]
    else:
        all_d = sorted(set(valid_mb51_dates).union(set(valid_plan_dates)))
        full_cal_records = [
            {
                "date": d,
                "display": datetime.strptime(d, "%Y-%m-%d").strftime("%d-%b-%Y"),
                "short_date": datetime.strptime(d, "%Y-%m-%d").strftime("%#d-%b" if os.name == "nt" else "%-d-%b"),
                "is_working": 1,
                "week_no": 1,
                "cum_work_days": idx + 1,
            }
            for idx, d in enumerate(all_d)
        ]

    mb51_valid_dt = mb51[mb51["Date"] != ""].copy()
    mb51_daily_part = (
        mb51_valid_dt
        .groupby(["Date", "Part"], as_index=False)
        .agg(Actual_Qty=("Qty", "sum"))
    )
    actual_day_part_map = {
        (str(r["Date"]), str(r["Part"])): float(r["Actual_Qty"])
        for _, r in mb51_daily_part.iterrows()
        if str(r["Part"]) in valid_part_lookup
    }
    mb51_shift_part = (
        mb51_valid_dt[mb51_valid_dt["Shift"].isin(["A", "B", "C"])]
        .groupby(["Date", "Part", "Shift"], as_index=False)["Qty"]
        .sum()
    )
    actual_shift_map = {
        (str(r["Date"]), str(r["Part"]), str(r["Shift"])): float(r["Qty"])
        for _, r in mb51_shift_part.iterrows()
        if str(r["Part"]) in valid_part_lookup
    }

    active_dp_keys = sorted(
        set(k for k in explicit_day_part_map.keys() if k[1] in valid_part_lookup)
        .union(set(actual_day_part_map.keys()))
    )
    daily_part_events = []
    for (d_str, p_str) in active_dp_keys:
        sh_q = explicit_day_part_map.get((d_str, p_str), 0.0)
        crm_q = crm_daily_plan_map.get((d_str, p_str), 0.0)
        sa, sb, sc = explicit_shift_map.get((d_str, p_str), (0.0, 0.0, 0.0))
        daily_part_events.append({
            "date": d_str,
            "part": p_str,
            "plan_q": round(sh_q, 2),
            "sheet_plan_q": round(sh_q, 2),
            "crm_plan_q": round(crm_q, 2),
            "shift_a": round(sa, 2),
            "shift_b": round(sb, 2),
            "shift_c": round(sc, 2),
            "act_q": round(actual_day_part_map.get((d_str, p_str), 0.0), 2),
            "act_shift_a": round(actual_shift_map.get((d_str, p_str, "A"), 0.0), 2),
            "act_shift_b": round(actual_shift_map.get((d_str, p_str, "B"), 0.0), 2),
            "act_shift_c": round(actual_shift_map.get((d_str, p_str, "C"), 0.0), 2),
        })

    minifactories = sorted({p["mf"] for p in product_catalog if is_valid_mf(p["mf"])})
    deviation_records = load_deviation_log()
    clean_deviations = [
        d for d in deviation_records
        if is_valid_mf(d.get("Mini Factory", ""))
    ]

    rmpm_payload = build_critical_rmpm_payload(mb51, default_ref_date)
    manpower_payload = build_manpower_payload(default_ref_date)

    daily_exec_payload = (
        build_daily_executive_update_payload(INPUT_DIR, OUT_DIR, default_ref_date)
        if build_daily_executive_update_payload is not None
        else {"plant_daily": [], "mf_daily": [], "weekly": [], "deviations": []}
    )

    return {
        "meta": {
            "input_dir": INPUT_DIR,
            "default_ref_date": default_ref_date,
            "default_today_date": default_today_date,
            "plan_dates": all_plan_dates_list,
            "total_working_days": total_working_days,
            "minifactories": minifactories,
            "calendar": full_cal_records,
            "has_crm_rollover": bool(crm_payload.get("available")),
            "tz_info": mb51_tz_meta,
        },
        "products": product_catalog,
        "daily_events": daily_part_events,
        "deviations": clean_deviations,
        "rmpm": rmpm_payload,
        "crm": crm_payload,
        "daily_exec": daily_exec_payload,
        "manpower": manpower_payload,
        "missing_price_exceptions": missing_price_exceptions,
        "today_escalations": load_today_escalations(),
    }


# ==============================================================================
# 5. HTML TEMPLATE:
#    - RMPM Monitoring Tab with 2 Subtabs:
#      1) Critical RMPM (Sheet 1 Plan vs MB51 101/102 Actual + MB52 Plant Stock)
#      2) Other RMPM, Solean & Hyundai (Stacked One Below the Other)
#    - Light Pastel Bar Color + Axis Rounded to 0 or 5
#    - One-Click Executive MD Snapshot PNG Download
# ==============================================================================
HTML_TEMPLATE = r"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Executive Summary II — Production &amp; RMPM Monitoring</title>
  <style>
    :root {
      --bg-main: #060b14;
      --bg-panel: #0f172a;
      --bg-card: #141f35;
      --bg-input: #09101d;
      --border: #1e293b;
      --text-main: #f8fafc;
      --text-muted: #94a3b8;
      --blue: #2563eb;
      --navy: #17365d;
      --cyan: #06b6d4;
      --green: #10b981;
      --amber: #f59e0b;
      --orange: #ea580c;
      --red: #ef4444;
      --purple: #8b5cf6;
      --row-hover: rgba(59, 130, 246, 0.09);
      --tbl-head: #111c30;
      --sun-bg: rgba(234, 179, 8, 0.14);
    }

    body.light-mode {
      --bg-main: #f1f5f9;
      --bg-panel: #ffffff;
      --bg-card: #f8fafc;
      --bg-input: #ffffff;
      --border: #cbd5e1;
      --text-main: #0f172a;
      --text-muted: #475569;
      --blue: #2563eb;
      --navy: #17365d;
      --cyan: #0891b2;
      --green: #059669;
      --amber: #d97706;
      --orange: #ea580c;
      --red: #dc2626;
      --purple: #7c3aed;
      --row-hover: rgba(37, 99, 235, 0.07);
      --tbl-head: #e2e8f0;
      --sun-bg: #fef9c3;
    }

    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
      font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, sans-serif;
    }

    body {
      background: var(--bg-main);
      color: var(--text-main);
      min-height: 100vh;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      font-size: 11.5px;
    }

    /* COMPACT ZERO-WASTE TOP COMMAND BAR */
    .topbar {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 5px 12px;
      background: var(--bg-panel);
      border-bottom: 1px solid var(--border);
      position: sticky;
      top: 0;
      z-index: 50;
    }
    .topbar-row1 {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: nowrap;
      overflow-x: auto;
    }
    .topbar-row2 {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: nowrap;
      padding-top: 4px;
      border-top: 1px solid var(--border);
      overflow-x: auto;
    }
    .brand-box {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }
    .brand-badge {
      background: linear-gradient(135deg, #17365d, #2563eb);
      color: #fff;
      font-weight: 900;
      font-size: 10px;
      padding: 3px 7px;
      border-radius: 4px;
      letter-spacing: 0.5px;
      white-space: nowrap;
    }
    .brand-title {
      font-size: 13px;
      font-weight: 800;
      line-height: 1.15;
      white-space: nowrap;
    }
    .brand-sub {
      font-size: 9.5px;
      color: var(--text-muted);
      line-height: 1.15;
      white-space: nowrap;
    }

    .date-selector-box {
      display: flex;
      align-items: center;
      gap: 4px;
      background: rgba(37, 99, 235, 0.1);
      border: 1.5px solid var(--blue);
      padding: 2px 6px;
      border-radius: 5px;
      white-space: nowrap;
    }
    .date-selector-box label {
      font-size: 9.5px;
      font-weight: 900;
      color: var(--blue);
      text-transform: uppercase;
    }
    .date-selector-box select {
      background: var(--bg-panel);
      color: var(--text-main);
      border: 1px solid var(--border);
      font-weight: 800;
      font-size: 10.5px;
      padding: 2px 5px;
      border-radius: 4px;
      cursor: pointer;
    }

    .nav-tabs {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }
    .tab-btn {
      background: var(--bg-card);
      color: var(--text-muted);
      border: 1px solid var(--border);
      padding: 4px 10px;
      border-radius: 4px;
      font-size: 10.5px;
      font-weight: 700;
      cursor: pointer;
      white-space: nowrap;
      transition: all 0.15s;
    }
    .tab-btn.active, .tab-btn:hover {
      background: var(--blue);
      color: #ffffff;
      border-color: var(--blue);
    }
    .tab-btn.rmpm-tab {
      border-left: 3px solid var(--purple);
    }

    /* INLINE SUBTAB STRIP INSIDE ROW 2 (SAVES AN ENTIRE HEADER BAR) */
    .inline-subtabs {
      display: none;
      align-items: center;
      gap: 5px;
      background: rgba(124, 58, 237, 0.08);
      border: 1px solid rgba(124, 58, 237, 0.3);
      padding: 2px 6px;
      border-radius: 5px;
      flex-shrink: 0;
    }
    .inline-subtabs.visible {
      display: flex;
    }
    .subtab-btn {
      background: var(--bg-panel);
      color: var(--text-muted);
      border: 1px solid var(--border);
      padding: 3px 9px;
      border-radius: 4px;
      font-size: 10px;
      font-weight: 800;
      cursor: pointer;
      white-space: nowrap;
    }
    .subtab-btn.active, .subtab-btn:hover {
      background: #17365d;
      color: #ffffff;
      border-color: #17365d;
    }
    .subpane {
      display: none;
      flex-direction: column;
      gap: 8px;
    }
    .subpane.active {
      display: flex;
    }

    .controls-bar {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-wrap: nowrap;
      flex-shrink: 0;
    }
    .ctrl-lbl {
      font-size: 9px;
      color: var(--text-muted);
      font-weight: 700;
      text-transform: uppercase;
      white-space: nowrap;
    }
    .slicer, .tool-btn {
      background: var(--bg-input);
      color: var(--text-main);
      border: 1px solid var(--border);
      padding: 3px 6px;
      border-radius: 4px;
      font-size: 10px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
    }
    .tool-btn:hover {
      border-color: var(--blue);
      color: var(--blue);
    }
    .tool-btn.drill-btn {
      background: rgba(37, 99, 235, 0.1);
      border-color: var(--blue);
      color: var(--blue);
      font-weight: 700;
    }
    .tool-btn.drill-btn:hover {
      background: var(--blue);
      color: #fff;
    }
    .tool-btn.snap-btn {
      background: linear-gradient(135deg, #17365d, #2563eb);
      color: #ffffff;
      border-color: #17365d;
      font-weight: 800;
    }
    .tool-btn.snap-btn:hover {
      opacity: 0.92;
      color: #ffffff;
    }
    .tool-btn.active-hl {
      background: var(--red);
      color: #fff;
      border-color: var(--red);
    }

    /* DAILY EXECUTIVE UPDATE — CREATIVE SPACE-EFFICIENT LAYOUT */
    .deu-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 5px 10px;
      background: var(--bg-panel);
      border: 1px solid var(--border);
      border-radius: 5px;
      flex-wrap: wrap;
    }
    .deu-hero-grid {
      display: grid;
      grid-template-columns: 1.08fr 0.92fr;
      gap: 8px;
      align-items: stretch;
    }
    .deu-mf-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
      align-items: stretch;
    }
    .deu-card {
      background: var(--bg-panel);
      border: 1px solid var(--border);
      border-radius: 6px;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .deu-card-hdr {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 5px 9px;
      background: var(--bg-card);
      border-bottom: 1px solid var(--border);
      font-weight: 800;
      font-size: 11px;
    }
    .deu-num-badge {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 19px;
      height: 19px;
      border-radius: 50%;
      background: var(--navy);
      color: #ffffff;
      font-size: 10px;
      font-weight: 900;
      margin-right: 6px;
      flex-shrink: 0;
    }
    .deu-chart-area {
      height: 225px;
      width: 100%;
      padding: 4px 6px;
    }
    .deu-mf-chart-area {
      height: 195px;
      width: 100%;
      padding: 4px 6px;
    }
    .deu-tbl-area {
      max-height: 210px;
      overflow: auto;
      border-top: 1px solid var(--border);
    }
    .deu-mf-tbl-area {
      max-height: 165px;
      overflow: auto;
      border-top: 1px solid var(--border);
    }
    .deu-sec-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 4px 10px;
      border-radius: 5px;
      background: linear-gradient(90deg, #17365d, #2563eb);
      color: #ffffff;
      font-size: 11px;
      font-weight: 900;
      letter-spacing: 0.2px;
    }

    /* COMPACT 6-CARD KPI RIBBON */
    .kpi-ribbon {
      display: grid;
      grid-template-columns: repeat(6, minmax(0, 1fr));
      gap: 6px;
      padding: 6px 12px 0 12px;
      flex-shrink: 0;
    }
    .kpi-ribbon.hidden-kpi {
      display: none !important;
    }
    .kpi-card {
      background: var(--bg-panel);
      border: 1px solid var(--border);
      border-top: 3px solid var(--blue);
      border-radius: 5px;
      padding: 5px 8px;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      min-height: 60px;
    }
    .kpi-card.cyan { border-top-color: var(--cyan); }
    .kpi-card.green { border-top-color: var(--green); }
    .kpi-card.purple { border-top-color: var(--purple); }
    .kpi-card.red { border-top-color: var(--red); }
    .kpi-card.amber { border-top-color: var(--amber); }

    .kpi-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 9px;
      font-weight: 700;
      color: var(--text-muted);
      text-transform: uppercase;
    }
    .pill {
      padding: 1px 5px;
      border-radius: 99px;
      font-size: 8.5px;
      font-weight: 800;
    }
    .pill.blue { background: rgba(59, 130, 246, 0.18); color: var(--blue); }
    .pill.cyan { background: rgba(6, 182, 212, 0.18); color: var(--cyan); }
    .pill.green { background: rgba(16, 185, 129, 0.18); color: var(--green); }
    .pill.red { background: rgba(239, 68, 68, 0.18); color: var(--red); }
    .pill.amber { background: rgba(245, 158, 11, 0.18); color: var(--amber); }
    .pill.purple { background: rgba(139, 92, 246, 0.18); color: var(--purple); }

    .kpi-main {
      font-size: 14.5px;
      font-weight: 900;
      margin: 2px 0;
      letter-spacing: -0.3px;
    }
    .kpi-sub {
      display: flex;
      justify-content: space-between;
      font-size: 9.5px;
      color: var(--text-muted);
    }
    .kpi-sub strong {
      color: var(--text-main);
    }

    /* WORKSPACE & PANELS */
    .workspace {
      flex: 1;
      padding: 6px 12px 12px 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .view-pane {
      display: none;
      flex-direction: column;
      gap: 8px;
    }
    .view-pane.active {
      display: flex;
    }

    .dual-half-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
      align-items: start;
    }
    .half-column {
      display: flex;
      flex-direction: column;
      gap: 6px;
      min-width: 0;
    }
    .half-banner {
      padding: 4px 10px;
      border-radius: 5px;
      font-weight: 900;
      font-size: 11px;
      letter-spacing: 0.3px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      color: #ffffff;
    }
    .half-banner.qty-banner {
      background: linear-gradient(90deg, #17365d, #2563eb);
    }
    .half-banner.val-banner {
      background: linear-gradient(90deg, #065f46, #059669);
    }

    .panel {
      background: var(--bg-panel);
      border: 1px solid var(--border);
      border-radius: 5px;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .panel.collapsed > .panel-body {
      display: none !important;
    }
    .panel-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 4px 8px;
      border-bottom: 1px solid var(--border);
      background: var(--bg-card);
      user-select: none;
      flex-wrap: nowrap;
      overflow-x: auto;
    }
    .panel-title-wrap {
      display: flex;
      align-items: center;
      gap: 6px;
      cursor: pointer;
      flex-shrink: 0;
    }
    .collapse-icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 16px;
      height: 16px;
      border-radius: 3px;
      background: rgba(59, 130, 246, 0.15);
      color: var(--blue);
      font-size: 9.5px;
      font-weight: 900;
      transition: transform 0.15s ease;
    }
    .panel.collapsed .collapse-icon {
      transform: rotate(-90deg);
    }
    .panel-title {
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.1px;
      white-space: nowrap;
    }
    .panel-tools {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-wrap: nowrap;
      flex-shrink: 0;
    }
    .panel-body {
      display: flex;
      flex-direction: column;
    }

    .combo-chart-box {
      height: 310px;
      width: 100%;
      position: relative;
      padding: 4px;
    }

    /* TABLES */
    .table-wrap {
      max-height: 490px;
      overflow: auto;
    }
    table.data-grid {
      width: 100%;
      border-collapse: collapse;
      font-size: 10.5px;
    }
    table.data-grid thead th {
      position: sticky;
      top: 0;
      background: var(--tbl-head);
      color: var(--text-main);
      font-weight: 800;
      text-align: left;
      padding: 6px 6px;
      border-bottom: 2px solid var(--border);
      z-index: 2;
      white-space: nowrap;
      cursor: pointer;
      user-select: none;
    }
    table.data-grid thead th:hover {
      color: var(--blue);
    }
    .sort-ind {
      font-size: 9px;
      margin-left: 3px;
      color: var(--text-muted);
    }
    table.data-grid tbody td {
      padding: 6px 6px;
      border-bottom: 1px solid var(--border);
      vertical-align: middle;
    }
    table.data-grid tbody tr:hover {
      background: var(--row-hover);
    }
    table.data-grid tfoot td {
      position: sticky;
      bottom: 0;
      background: var(--bg-card);
      font-weight: 900;
      padding: 6px 6px;
      border-top: 2px solid var(--border);
      z-index: 2;
    }
    .wrap-cell {
      white-space: normal !important;
      word-wrap: break-word;
      overflow-wrap: anywhere;
      line-height: 1.35;
      min-width: 170px;
      max-width: 340px;
    }
    .num { text-align: right !important; font-variant-numeric: tabular-nums; }
    .center { text-align: center !important; }
    .clickable-cell {
      color: var(--blue);
      font-weight: 800;
      cursor: pointer;
      text-decoration: underline;
    }
    .sun-col {
      background: var(--sun-bg) !important;
    }

    /* WEEK PILL & DRILL BAR */
    .week-drill-bar {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 6px 10px;
      background: var(--bg-panel);
      border-bottom: 1px solid var(--border);
      flex-wrap: wrap;
    }
    .wk-pill {
      background: var(--bg-card);
      color: var(--text-main);
      border: 1px solid var(--border);
      padding: 3px 9px;
      border-radius: 99px;
      font-size: 10px;
      font-weight: 800;
      cursor: pointer;
    }
    .wk-pill:hover, .wk-pill.active {
      background: var(--blue);
      color: #fff;
      border-color: var(--blue);
    }

    /* BADGES */
    .m4-badge {
      display: inline-block;
      padding: 1px 6px;
      border-radius: 4px;
      font-size: 9.5px;
      font-weight: 800;
    }
    .m4-Man { background: rgba(59, 130, 246, 0.2); color: var(--blue); }
    .m4-Machine { background: rgba(239, 68, 68, 0.2); color: var(--red); }
    .m4-Material { background: rgba(245, 158, 11, 0.2); color: var(--amber); }
    .m4-Method { background: rgba(139, 92, 246, 0.2); color: var(--purple); }

    .rec-yes {
      background: rgba(16, 185, 129, 0.2);
      color: var(--green);
      padding: 1px 6px;
      border-radius: 4px;
      font-weight: 800;
      font-size: 9.5px;
    }
    .rec-no {
      background: rgba(239, 68, 68, 0.22);
      color: var(--red);
      padding: 1px 6px;
      border-radius: 4px;
      font-weight: 800;
      font-size: 9.5px;
    }
    .esc-badge {
      background: rgba(239, 68, 68, 0.16);
      color: var(--red);
      border: 1px solid rgba(239, 68, 68, 0.45);
      padding: 1px 6px;
      border-radius: 4px;
      font-weight: 800;
      font-size: 9.5px;
      display: inline-block;
    }
    .esc-none { color: var(--text-muted); font-size: 9.5px; }

    /* HYUNDAI COVERAGE BAR */
    .hy-bar-wrap {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .hy-bar-bg {
      flex: 1;
      height: 10px;
      background: var(--bg-input);
      border: 1px solid var(--border);
      border-radius: 5px;
      overflow: hidden;
      min-width: 100px;
    }

    .btn-xs {
      background: var(--bg-input);
      color: var(--text-main);
      border: 1px solid var(--border);
      padding: 3px 7px;
      border-radius: 4px;
      font-size: 9.5px;
      font-weight: 700;
      cursor: pointer;
    }
    .btn-xs:hover, .btn-xs.active {
      background: var(--blue);
      color: #fff;
      border-color: var(--blue);
    }
    .btn-popout {
      background: rgba(37, 99, 235, 0.14);
      color: var(--blue);
      border: 1px solid var(--blue);
      padding: 3px 8px;
      border-radius: 4px;
      font-size: 9.5px;
      font-weight: 800;
      cursor: pointer;
    }
    .btn-popout:hover { background: var(--blue); color: #fff; }
    .btn-log {
      background: rgba(59, 130, 246, 0.16);
      color: var(--blue);
      border: 1px solid var(--blue);
      padding: 2px 6px;
      border-radius: 4px;
      font-size: 9.5px;
      font-weight: 800;
      cursor: pointer;
      white-space: nowrap;
    }
    .btn-log:hover { background: var(--blue); color: #fff; }
    .btn-edit {
      background: rgba(16, 185, 129, 0.16);
      color: var(--green);
      border: 1px solid var(--green);
      padding: 2px 6px;
      border-radius: 4px;
      font-size: 9.5px;
      font-weight: 800;
      cursor: pointer;
      white-space: nowrap;
    }
    .btn-edit:hover { background: var(--green); color: #fff; }

    .search-inp {
      background: var(--bg-input);
      color: var(--text-main);
      border: 1px solid var(--border);
      padding: 3px 7px;
      border-radius: 4px;
      font-size: 10px;
      width: 140px;
    }

    tr.hl-red-row td { background: rgba(239, 68, 68, 0.22) !important; }

    .footer-note {
      padding: 6px 14px;
      font-size: 10.5px;
      color: var(--text-muted);
      border-top: 1px solid var(--border);
      background: var(--bg-panel);
      display: flex;
      justify-content: space-between;
      align-items: center;
    }


    /* THEME-MATCHED CALLOUT NOTE FACILITY (ADD INPUT ANYWHERE IN DASHBOARD) */
    .callout-fab {
      position: fixed;
      right: 18px;
      bottom: 18px;
      z-index: 820;
      background: linear-gradient(135deg, var(--navy), var(--blue));
      color: #ffffff;
      border: 1px solid rgba(255,255,255,0.22);
      border-radius: 999px;
      padding: 8px 14px;
      font-size: 11px;
      font-weight: 800;
      cursor: pointer;
      box-shadow: 0 8px 24px rgba(15, 23, 42, 0.35);
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .callout-fab:hover {
      transform: translateY(-1px);
      box-shadow: 0 10px 28px rgba(37, 99, 235, 0.45);
    }
    .callout-drawer {
      display: none;
      position: fixed;
      right: 18px;
      bottom: 58px;
      width: 340px;
      max-width: calc(100vw - 36px);
      max-height: 430px;
      z-index: 830;
      background: var(--bg-panel);
      color: var(--text-main);
      border: 1.5px solid var(--blue);
      border-radius: 8px;
      box-shadow: 0 18px 45px rgba(15, 23, 42, 0.4);
      flex-direction: column;
      overflow: hidden;
    }
    .callout-drawer.open { display: flex; }
    .callout-drawer-hdr {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 8px 10px;
      background: var(--bg-card);
      border-bottom: 1px solid var(--border);
      font-weight: 800;
      font-size: 11.5px;
    }
    .callout-drawer-body {
      padding: 8px 10px;
      display: flex;
      flex-direction: column;
      gap: 7px;
      overflow-y: auto;
    }
    .callout-pin-chip {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-left: 3px solid var(--blue);
      border-radius: 5px;
      padding: 6px 8px;
      font-size: 10.5px;
    }

    /* FULL-SCREEN TABLE POPOUT MODAL */
    .popout-backdrop {
      display: none;
      position: fixed;
      inset: 0;
      background: rgba(0, 0, 0, 0.78);
      z-index: 950;
      padding: 14px;
    }
    .popout-backdrop.open { display: flex; }
    .popout-window {
      background: var(--bg-panel);
      border: 1px solid var(--border);
      border-radius: 8px;
      width: 100%;
      height: 100%;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      box-shadow: 0 25px 60px rgba(0, 0, 0, 0.65);
    }
    .popout-hdr {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 10px 14px;
      background: var(--bg-card);
      border-bottom: 1px solid var(--border);
    }
    .popout-title { font-size: 13.5px; font-weight: 900; }
    .popout-body { flex: 1; overflow: auto; padding: 0; }
    .popout-body table.data-grid { font-size: 11.5px; }
    .popout-body table.data-grid thead th,
    .popout-body table.data-grid tbody td,
    .popout-body table.data-grid tfoot td { padding: 7px 9px; }

    /* 4M MODAL DIALOG */
    .modal-backdrop {
      display: none;
      position: fixed;
      inset: 0;
      background: rgba(0, 0, 0, 0.72);
      z-index: 1000;
      align-items: center;
      justify-content: center;
    }
    .modal-backdrop.open { display: flex; }
    .modal-card {
      background: var(--bg-panel);
      border: 1px solid var(--border);
      border-radius: 8px;
      width: 600px;
      max-width: 95vw;
      overflow: hidden;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.6);
    }
    .modal-hdr {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 10px 14px;
      background: var(--bg-card);
      border-bottom: 1px solid var(--border);
      font-weight: 800;
      font-size: 12.5px;
    }
    .modal-body {
      padding: 12px 14px;
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
    }
    .modal-body .full { grid-column: 1 / span 2; }
    .f-lbl {
      display: block;
      font-size: 10px;
      font-weight: 700;
      color: var(--text-muted);
      margin-bottom: 3px;
      text-transform: uppercase;
    }
    .f-inp {
      width: 100%;
      background: var(--bg-input);
      color: var(--text-main);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 6px 8px;
      font-size: 11px;
    }
    textarea.f-inp { min-height: 56px; resize: vertical; }
    .modal-ftr {
      padding: 10px 14px;
      background: var(--bg-card);
      border-top: 1px solid var(--border);
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .btn-save {
      background: var(--green);
      color: #fff;
      border: none;
      padding: 6px 14px;
      border-radius: 4px;
      font-weight: 800;
      cursor: pointer;
    }
    .btn-del {
      background: var(--red);
      color: #fff;
      border: none;
      padding: 6px 12px;
      border-radius: 4px;
      font-weight: 800;
      cursor: pointer;
    }

    /* TAB 9: DAILY REPORT — PRESENTATION-GRADE VIEW, VISIBILITY & 4M DRILL-DOWN */
    .dr-kpi-strip {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 10px;
      padding: 10px 12px;
      background: var(--bg-card);
      border-bottom: 1px solid var(--border);
    }
    .dr-kpi-card {
      background: var(--bg-panel);
      border: 1px solid var(--border);
      border-left: 4px solid var(--blue);
      border-radius: 6px;
      padding: 9px 12px;
      display: flex;
      flex-direction: column;
      gap: 4px;
      box-shadow: 0 1px 4px rgba(15, 23, 42, 0.05);
    }
    .dr-kpi-card.green { border-left-color: var(--green); }
    .dr-kpi-card.red { border-left-color: var(--red); }
    .dr-kpi-card.amber { border-left-color: var(--amber); }
    .dr-kpi-card.purple { border-left-color: var(--purple); }
    .dr-kpi-lbl {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 10px;
      font-weight: 800;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.3px;
    }
    .dr-kpi-val {
      font-size: 18px;
      font-weight: 900;
      letter-spacing: -0.3px;
      color: var(--text-main);
    }
    .dr-kpi-sub {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 10.5px;
      color: var(--text-muted);
      font-weight: 600;
    }
    .dr-prog-track {
      height: 6px;
      width: 100%;
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: 99px;
      overflow: hidden;
      margin-top: 2px;
    }
    .dr-prog-fill {
      height: 100%;
      border-radius: 99px;
      transition: width 0.25s ease;
    }

    #tbl-daily-report {
      font-size: 12px;
    }
    #tbl-daily-report thead th {
      padding: 9px 10px;
      font-size: 11.5px;
      background: var(--navy);
      color: #ffffff;
      border-bottom: 2px solid var(--blue);
    }
    #tbl-daily-report thead th:hover {
      color: #facc15;
    }
    #tbl-daily-report tbody tr.dr-mf-row td {
      padding: 10px 10px;
      font-size: 12.5px;
      border-bottom: 1px solid var(--border);
    }
    #tbl-daily-report tfoot td {
      padding: 10px 10px;
      font-size: 12.5px;
      background: var(--tbl-head);
    }
    tbody tr.dr-mf-row { cursor: pointer; transition: background 0.12s; }
    tbody tr.dr-mf-row:hover { background: var(--row-hover); }
    tbody tr.dr-mf-row.dr-expanded-row { background: rgba(37, 99, 235, 0.08); }
    tbody tr.dr-mf-row td.dr-mf-cell { font-weight: 900; color: var(--text-main); white-space: nowrap; }
    .dr-mf-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 8px;
      border-radius: 5px;
      color: #ffffff;
      font-weight: 900;
      font-size: 11.5px;
      letter-spacing: 0.2px;
    }
    .dr-mf-M1 { background: #1d4ed8; }
    .dr-mf-M2 { background: #059669; }
    .dr-mf-M3 { background: #7c3aed; }
    .dr-mf-MC { background: #d97706; }
    .dr-mf-DEF { background: #17365d; }

    .dr-mini-bar {
      width: 58px;
      height: 5px;
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: 99px;
      overflow: hidden;
      display: inline-block;
      vertical-align: middle;
      margin-right: 5px;
    }

    tbody tr.dr-drill-wrap td { padding: 0; background: var(--bg-card); }
    .dr-drill-inner {
      padding: 12px 16px 14px 26px;
      border-left: 4px solid var(--blue);
      background: var(--bg-card);
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .dr-drill-sec-hdr {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      margin-bottom: 5px;
      font-size: 11.5px;
      font-weight: 900;
      color: var(--navy);
    }
    body:not(.light-mode) .dr-drill-sec-hdr { color: #93c5fd; }
    .dr-mf-4m-box {
      background: var(--bg-panel);
      border: 1px solid var(--border);
      border-left: 4px solid var(--orange);
      border-radius: 6px;
      padding: 8px 10px;
    }
    .dr-drill-inner table.data-grid {
      background: var(--bg-panel);
      font-size: 11px;
      border: 1px solid var(--border);
    }
    .dr-drill-inner table.data-grid thead th {
      background: var(--tbl-head);
      color: var(--text-main);
      padding: 6px 8px;
      font-size: 10.5px;
      border-bottom: 1.5px solid var(--border);
    }
    .dr-drill-inner table.data-grid tbody td {
      padding: 6px 8px;
      font-size: 11px;
    }
    .dr-toggle-icon { display: inline-block; width: 16px; font-weight: 900; color: var(--blue); font-size: 13px; }
    tr.dr-date-divider td { background: rgba(37, 99, 235, 0.12); font-weight: 900; font-size: 11px; color: var(--blue); padding: 5px 10px; }

    /* FULL-SCREEN EXECUTIVE PRESENTATION MODE FOR DAILY REPORT */
    #pnl-daily-report.dr-present-mode {
      position: fixed;
      inset: 0;
      z-index: 900;
      border-radius: 0;
      border: none;
      background: var(--bg-main);
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    #pnl-daily-report.dr-present-mode .panel-header {
      padding: 10px 18px;
      background: linear-gradient(90deg, #0f2544, #17365d);
      color: #ffffff;
      border-bottom: 2px solid #2563eb;
    }
    #pnl-daily-report.dr-present-mode .panel-title {
      font-size: 16px;
      color: #ffffff;
    }
    #pnl-daily-report.dr-present-mode .ctrl-lbl {
      color: #cbd5e1;
    }
    #pnl-daily-report.dr-present-mode .panel-body {
      flex: 1;
      overflow: auto;
      padding: 8px 16px 16px 16px;
      gap: 10px;
    }
    #pnl-daily-report.dr-present-mode .dr-kpi-strip {
      border-radius: 8px;
      border: 1px solid var(--border);
      padding: 12px 14px;
    }
    #pnl-daily-report.dr-present-mode .dr-kpi-val {
      font-size: 22px;
    }
    #pnl-daily-report.dr-present-mode .table-wrap {
      max-height: none !important;
      flex: 1;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--bg-panel);
    }
    #pnl-daily-report.dr-present-mode #tbl-daily-report thead th {
      font-size: 13px;
      padding: 11px 12px;
    }
    #pnl-daily-report.dr-present-mode #tbl-daily-report tbody tr.dr-mf-row td {
      font-size: 14px;
      padding: 12px 12px;
    }
    #pnl-daily-report.dr-present-mode #tbl-daily-report tfoot td {
      font-size: 14px;
      padding: 12px 12px;
    }
    #pnl-daily-report.dr-present-mode .dr-drill-inner table.data-grid thead th,
    #pnl-daily-report.dr-present-mode .dr-drill-inner table.data-grid tbody td {
      font-size: 12px;
      padding: 7px 9px;
    }
    .btn-present-active {
      background: var(--red) !important;
      color: #ffffff !important;
      border-color: var(--red) !important;
    }

    /* MORNING MEETING MODE BAR & TODAY'S PLAN / MANAGEMENT ESCALATIONS */
    .dr-mode-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 8px 12px;
      background: linear-gradient(90deg, rgba(23, 54, 93, 0.08), rgba(37, 99, 235, 0.06));
      border-bottom: 1.5px solid var(--border);
      flex-wrap: wrap;
    }
    .dr-seg-group {
      display: inline-flex;
      background: var(--bg-panel);
      border: 1.5px solid var(--blue);
      border-radius: 6px;
      padding: 2px;
      gap: 2px;
    }
    .dr-seg-btn {
      background: transparent;
      color: var(--text-main);
      border: none;
      padding: 5px 12px;
      border-radius: 4px;
      font-size: 11px;
      font-weight: 800;
      cursor: pointer;
      white-space: nowrap;
      transition: all 0.15s;
    }
    .dr-seg-btn:hover { background: rgba(37, 99, 235, 0.12); color: var(--blue); }
    .dr-seg-btn.active { background: var(--blue); color: #ffffff; }
    .dr-seg-btn.active-today { background: linear-gradient(135deg, #2b6cb0, #319795); color: #ffffff; }
    .dr-seg-btn.active-both { background: linear-gradient(135deg, #2c5282, #2f855a); color: #ffffff; }

    .tp-sec-banner {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 7px 12px;
      background: linear-gradient(90deg, #334e68, #486581);
      color: #ffffff;
      font-weight: 800;
      font-size: 12px;
      flex-wrap: wrap;
    }
    .tp-sec-banner.yest-banner {
      background: linear-gradient(90deg, #17365d, #2563eb);
    }
    .tp-esc-board {
      margin: 10px 12px 4px 12px;
      background: var(--bg-panel);
      border: 1px solid #cbd5e1;
      border-left: 4px solid #5b7a9d;
      border-radius: 6px;
      overflow: hidden;
    }
    body:not(.light-mode) .tp-esc-board { border-color: var(--border); border-left-color: #60a5fa; }
    .tp-esc-board-hdr {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 7px 11px;
      background: #f0f4f8;
      border-bottom: 1px solid var(--border);
      font-weight: 800;
      font-size: 11.5px;
      color: #334e68;
      flex-wrap: wrap;
    }
    body:not(.light-mode) .tp-esc-board-hdr { background: rgba(59, 130, 246, 0.12); color: #bfdbfe; }
    .btn-esc-primary {
      background: #3b5b76;
      color: #ffffff;
      border: 1px solid #334e68;
      padding: 3px 9px;
      border-radius: 4px;
      font-size: 9.5px;
      font-weight: 800;
      cursor: pointer;
      white-space: nowrap;
    }
    .btn-esc-primary:hover { background: #2c4760; }
    .btn-esc-soft {
      background: #f0f4f8;
      color: #334e68;
      border: 1px solid #9fb3c8;
      padding: 3px 8px;
      border-radius: 4px;
      font-size: 9.5px;
      font-weight: 700;
      cursor: pointer;
      white-space: nowrap;
    }
    .btn-esc-soft:hover { background: #3b5b76; color: #ffffff; border-color: #3b5b76; }
    body:not(.light-mode) .btn-esc-soft { background: rgba(148,163,184,0.14); color: #e2e8f0; border-color: #475569; }
    .neg-chk-pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 10px;
      font-weight: 800;
      margin: 0 3px;
      padding: 2px 7px;
      border-radius: 4px;
      cursor: pointer;
      background: #fdf2f2;
      color: #9b2c2c;
      border: 1px solid #f5c2c7;
      white-space: nowrap;
    }
    body:not(.light-mode) .neg-chk-pill { background: rgba(239,68,68,0.14); color: #fca5a5; border-color: rgba(239,68,68,0.35); }
    .prio-Critical { background: #fdf2f2; color: #9b2c2c; border: 1px solid #f5c2c7; padding: 2px 7px; border-radius: 4px; font-weight: 800; font-size: 9.5px; }
    .prio-High { background: #fef9ec; color: #92400e; border: 1px solid #f6d899; padding: 2px 7px; border-radius: 4px; font-weight: 800; font-size: 9.5px; }
    .prio-Medium { background: #eff6ff; color: #1e40af; border: 1px solid #bfdbfe; padding: 2px 7px; border-radius: 4px; font-weight: 800; font-size: 9.5px; }
    .st-Escalated { background: #fdf2f2; color: #9b2c2c; border: 1px solid #f5c2c7; padding: 2px 7px; border-radius: 99px; font-weight: 800; font-size: 9.5px; }
    .st-Progress { background: #fef9ec; color: #92400e; padding: 2px 7px; border-radius: 99px; font-weight: 800; font-size: 9.5px; }
    .st-Resolved { background: #ecfdf5; color: #065f46; padding: 2px 7px; border-radius: 99px; font-weight: 800; font-size: 9.5px; }

    #tbl-today-plan { font-size: 12px; }
    #tbl-today-plan thead th { padding: 9px 10px; font-size: 11.5px; background: #3b5b76; color: #ffffff; border-bottom: 2px solid #627d98; }
    #tbl-today-plan tbody tr.dr-mf-row td { padding: 10px 10px; font-size: 12.5px; }
    #tbl-today-plan tfoot td { padding: 10px 10px; font-size: 12.5px; background: var(--tbl-head); }

    #pnl-daily-report.dr-present-mode #tbl-today-plan thead th { font-size: 13px; padding: 11px 12px; }
    #pnl-daily-report.dr-present-mode #tbl-today-plan tbody tr.dr-mf-row td,
    #pnl-daily-report.dr-present-mode #tbl-today-plan tfoot td { font-size: 14px; padding: 12px 12px; }
    #pnl-daily-report.dr-present-mode .dr-seg-btn { font-size: 12px; padding: 6px 14px; }

    /* TAB 10: SHIFT-LEVEL PLAN VS ACTUAL */
    .sh-badge {
      display: inline-flex;
      align-items: center;
      padding: 2px 7px;
      border-radius: 4px;
      font-size: 10px;
      font-weight: 900;
      color: #ffffff;
      letter-spacing: 0.2px;
      white-space: nowrap;
    }
    .sh-A { background: #1d4ed8; }
    .sh-B { background: #0f766e; }
    .sh-C { background: #7c3aed; }
    .sh-TOT { background: #17365d; }

    .sh-pill-group {
      display: inline-flex;
      background: var(--bg-panel);
      border: 1.5px solid #0284c7;
      border-radius: 6px;
      padding: 2px;
      gap: 2px;
    }
    .sh-pill-btn {
      background: transparent;
      color: var(--text-main);
      border: none;
      padding: 4px 10px;
      border-radius: 4px;
      font-size: 10.5px;
      font-weight: 800;
      cursor: pointer;
      white-space: nowrap;
    }
    .sh-pill-btn:hover { background: rgba(2, 132, 199, 0.14); color: #0284c7; }
    .sh-pill-btn.active { background: #0284c7; color: #ffffff; }
    .sh-pill-btn.active-A { background: #1d4ed8; color: #ffffff; }
    .sh-pill-btn.active-B { background: #0f766e; color: #ffffff; }
    .sh-pill-btn.active-C { background: #7c3aed; color: #ffffff; }

    .sh-vis-grid {
      display: grid;
      grid-template-columns: 1.25fr 0.75fr;
      gap: 10px;
      padding: 8px 12px 4px 12px;
    }
    .sh-vis-card {
      background: var(--bg-panel);
      border: 1px solid var(--border);
      border-radius: 6px;
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }
    .sh-vis-hdr {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 6px 10px;
      background: var(--bg-card);
      border-bottom: 1px solid var(--border);
      font-weight: 800;
      font-size: 11px;
    }
    #tbl-shift-matrix { font-size: 11px; }
    #tbl-shift-matrix thead tr.sh-grp-hdr th {
      text-align: center;
      font-size: 10.5px;
      padding: 6px 6px;
      color: #ffffff;
      border: 1px solid rgba(255,255,255,0.18);
    }
    #tbl-shift-matrix thead tr.sh-sub-hdr th {
      font-size: 10px;
      padding: 6px 6px;
      background: var(--tbl-head);
      color: var(--text-main);
      border-bottom: 2px solid var(--border);
      border-right: 1px solid var(--border);
    }
    #tbl-shift-matrix tbody tr.dr-mf-row td {
      padding: 8px 6px;
      font-size: 11.5px;
      border-right: 1px solid rgba(148,163,184,0.22);
    }
    #tbl-shift-matrix tfoot td {
      padding: 8px 6px;
      font-size: 11.5px;
      background: var(--tbl-head);
      border-right: 1px solid rgba(148,163,184,0.25);
    }
    .sh-sep-l { border-left: 2px solid var(--border) !important; }

    /* FULL-SCREEN BOARDROOM MODE FOR SHIFT REPORT */
    #pnl-shift-report.dr-present-mode {
      position: fixed;
      inset: 0;
      z-index: 900;
      border-radius: 0;
      border: none;
      background: var(--bg-main);
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    #pnl-shift-report.dr-present-mode .panel-header {
      padding: 10px 18px;
      background: linear-gradient(90deg, #0c4a6e, #0284c7);
      color: #ffffff;
      border-bottom: 2px solid #38bdf8;
    }
    #pnl-shift-report.dr-present-mode .panel-title { font-size: 16px; color: #ffffff; }
    #pnl-shift-report.dr-present-mode .ctrl-lbl { color: #e0f2fe; }
    #pnl-shift-report.dr-present-mode .panel-body {
      flex: 1;
      overflow: auto;
      padding: 8px 16px 16px 16px;
      gap: 10px;
    }
    #pnl-shift-report.dr-present-mode .dr-kpi-val { font-size: 21px; }
    #pnl-shift-report.dr-present-mode .table-wrap { max-height: none !important; }
    #pnl-shift-report.dr-present-mode #tbl-shift-matrix tbody tr.dr-mf-row td,
    #pnl-shift-report.dr-present-mode #tbl-shift-matrix tfoot td { font-size: 13px; padding: 10px 8px; }
  </style>
</head>
<body class="light-mode">

  <!-- 1. COMPACT ZERO-WASTE TOP COMMAND BAR -->
  <header class="topbar">
    <div class="topbar-row1">
      <div class="brand-box">
        <span class="brand-badge">EXECUTIVE</span>
        <div>
          <div class="brand-title">Executive Production Summary II &amp; RMPM</div>
          <div class="brand-sub" id="hdr-sub-meta">Loading Production Plan, Demand, Actuals &amp; RMPM...</div>
        </div>
      </div>

      <div class="controls-bar">
        <div class="date-selector-box">
          <label for="sel-top-date">Date:</label>
          <select id="sel-top-date" onchange="onTopDateChange(this.value)"></select>
        </div>

        <span class="ctrl-lbl">MF:</span>
        <select id="sel-mf" class="slicer" onchange="onFilterChange()">
          <option value="ALL">All MF</option>
        </select>

        <span class="ctrl-lbl">Line:</span>
        <select id="sel-line" class="slicer" onchange="onFilterChange()">
          <option value="ALL">All Lines</option>
        </select>

        <span class="ctrl-lbl">Plan:</span>
        <select id="sel-plan-mode" class="slicer" onchange="onFilterChange()">
          <option value="BOTH">Both (Prod + Prorata)</option>
          <option value="PROD">Production Plan</option>
          <option value="PRORATA">Prorata Plan</option>
        </select>

        <span class="ctrl-lbl">Target Src:</span>
        <select id="sel-target-src" class="slicer" onchange="onFilterChange()" title="Reference sheet for Production Plan vs Actual (Production Plan.xlsx)">
          <option value="SHEET" selected>Prod Plan Sheet</option>
          <option value="AUTO">Auto (Prod Plan)</option>
          <option value="CRM">CRM Rollover Only</option>
        </select>

        <span class="ctrl-lbl">Scale:</span>
        <select id="sel-scale" class="slicer" onchange="onFilterChange()">
          <option value="M">mINR</option>
          <option value="L">₹ Lakhs</option>
          <option value="CR">₹ Cr</option>
          <option value="RAW">Exact</option>
        </select>

        <button class="tool-btn snap-btn" onclick="downloadActiveSnapshot()" title="Download High-Res Executive PNG for MD">📸 MD Snapshot</button>
        <button class="tool-btn" id="btn-kpi-toggle" onclick="toggleKPIRibbon()">👁️ KPIs</button>
        <button class="tool-btn drill-btn" onclick="drillDownAction()" title="Drill Down">⬇ Down</button>
        <button class="tool-btn drill-btn" onclick="drillUpAction()" title="Drill Up">⬆ Up</button>
        <button class="tool-btn" onclick="collapseExpandAllPanels(true)" title="Collapse All">▲</button>
        <button class="tool-btn" onclick="collapseExpandAllPanels(false)" title="Expand All">▼</button>
        <button class="tool-btn" id="btn-hl" onclick="toggleRedHighlighter()" title="Red Row Highlighter">🖍️</button>
        <button class="tool-btn" id="btn-theme" onclick="toggleTheme()" title="Toggle Theme">🌙</button>
        <button class="tool-btn" onclick="resetFilters()" title="Reset Filters">↺</button>
      </div>
    </div>

    <div class="topbar-row2">
      <div class="nav-tabs">
        <button class="tab-btn active" style="border-left:3px solid var(--orange);" onclick="switchTab('daily-exec', this)">1. Daily Executive Update</button>
        <button class="tab-btn" onclick="switchTab('exec2', this)">2. Executive Summary II (Qty &amp; Value)</button>
        <button class="tab-btn" onclick="switchTab('parts', this)">3. Product Plan vs Actual</button>
        <button class="tab-btn" onclick="switchTab('4m', this)">4. 4M &amp; Escalation Register</button>
        <button class="tab-btn rmpm-tab" onclick="switchTab('rmpm', this)">5. RMPM Monitoring</button>
        <button class="tab-btn" style="border-left:3px solid var(--green);" onclick="switchTab('crm', this)">6. CRM Weekly Rollover Plan</button>
        <button class="tab-btn" style="border-left:3px solid var(--cyan);" onclick="switchTab('manpower', this)">7. Manpower &amp; Absenteeism</button>
        <button class="tab-btn" id="btn-tab-missing-price" style="border-left:3px solid var(--red);" onclick="switchTab('missing-price', this)">8. Missing Price Exception</button>
        <button class="tab-btn" id="btn-tab-daily-report" style="border-left:3px solid var(--navy);" onclick="switchTab('daily-report', this)">9. Daily Report &amp; Morning Plan</button>
        <button class="tab-btn" id="btn-tab-shift-report" style="border-left:3px solid #0284c7;" onclick="switchTab('shift-report', this)">10. Shift Plan vs Actual</button>
      </div>

      <!-- Inline Subtabs for Tab 4 (Zero Extra Vertical Space!) -->
      <div class="inline-subtabs" id="rmpm-inline-subtabs">
        <span class="ctrl-lbl" style="color:var(--purple);">RMPM View:</span>
        <button class="subtab-btn active" id="btn-sub-crit" onclick="switchRMPMSubtab('crit', this)">4A. Critical RMPM (Week Drill-Down)</button>
        <button class="subtab-btn" id="btn-sub-other" onclick="switchRMPMSubtab('other', this)">4B. Other RMPM, Solean &amp; Hyundai</button>
      </div>
    </div>
  </header>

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

    <!-- ================= TAB 1: EXECUTIVE SUMMARY II ================= -->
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

    <!-- ================= TAB 2: PRODUCT-WISE DAY & CUMULATIVE PLAN VS ACTUAL ================= -->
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

    <!-- ================= TAB 3: 4M DEVIATION, ESCALATION & RECOVERABILITY REGISTER ================= -->
    <div id="view-4m" class="view-pane">
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
        <div class="panel" id="pnl-4m-chart">
          <div class="panel-header">
            <div class="panel-title-wrap" onclick="togglePanel('pnl-4m-chart')">
              <span class="collapse-icon">▾</span>
              <span class="panel-title">4M Root Cause Split (Man / Machine / Material / Method)</span>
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

    <!-- ================= TAB 4: RMPM MONITORING (WITH 2 SUBTABS) ================= -->
    <div id="view-rmpm" class="view-pane">

      <!-- SUBTAB 4A: CRITICAL RMPM (WEEK DRILL-UP & DRILL-DOWN) -->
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

      <!-- SUBTAB 4B: OTHER RMPM, SOLEAN & HYUNDAI (ARRANGED ONE BELOW THE OTHER) -->
      <div id="subpane-rmpm-other" class="subpane">

        <!-- SECTION 1: OTHER / ADDITIONAL CRITICAL RMPM (SHEET 2) -->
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

        <!-- SECTION 2: SOLEAN STOCK MONITORING (SHEET 4 — BELOW OTHER RMPM) -->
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

        <!-- SECTION 3: HYUNDAI STOCK MONITORING (SHEET 3 — BELOW SOLEAN) -->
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


    <!-- ================= TAB 5: CRM WEEKLY ROLLOVER PLAN ================= -->
    <div id="view-crm" class="view-pane">
      <div class="panel" id="pnl-crm-main">
        <div class="panel-header">
          <div class="panel-title-wrap" onclick="togglePanel('pnl-crm-main')">
            <span class="collapse-icon">▾</span>
            <span class="panel-title">CRM Weekly Rollover Plan (Week 1 = CRM CB Plan; Week 2+ = Base Plan + Prior Week Delta Carryover)</span>
          </div>
          <div class="panel-tools">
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
      <!-- Compact Control Strip -->
      <div class="deu-toolbar">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="brand-badge" style="background:linear-gradient(135deg,#ea580c,#d97706);">DAILY EXECUTIVE UPDATE</span>
          <span style="font-size:10.5px;font-weight:700;color:var(--text-muted);" id="deu-sub-info">
            Plan: Production Plan.xlsx • Weekly Rollover: CRM_Weekly_Rollover_Plan.xlsx • Actual: Mb51.xlsx • Click any Date bar/row to drill down to Materials
          </span>
        </div>

        <div class="panel-tools">
          <span class="ctrl-lbl">Metric:</span>
          <button class="btn-xs active" id="btn-deu-val" onclick="setDEUUnit('VAL')">Value (INR)</button>
          <button class="btn-xs" id="btn-deu-qty" onclick="setDEUUnit('QTY')">Quantity (Nos)</button>

          <span class="ctrl-lbl" style="margin-left:6px;">Weekly Plan:</span>
          <button class="btn-xs" id="btn-crm-sync-orig" onclick="setCRMSyncMode('ORIGINAL')" title="Original CRM Weekly Rollover Plan">CRM Original</button>
          <button class="btn-xs active" id="btn-crm-sync-prod" onclick="setCRMSyncMode('PROD_SYNC')" title="Default: Sync completed/active week with Production Plan & rollover delta into next week without exceeding monthly plan">Prod-Synced Rollover</button>

          <span class="ctrl-lbl" style="margin-left:6px;">Window:</span>
          <button class="btn-xs active" id="btn-deu-win-mtd" onclick="setDEUPeriodMode('MTD')">MTD</button>
          <button class="btn-xs" id="btn-deu-win-l7d" onclick="setDEUPeriodMode('L7D')" title="Show Last 7 Days up to Selected Date">Last 7 Days (L7D)</button>
          <button class="btn-popout" onclick="openL7DPopout()" title="Open Last 7 Days (L7D) Summary Pop-Up Window">⤢ L7D Popout</button>

          <span class="ctrl-lbl" style="margin-left:6px;">Display:</span>
          <button class="btn-xs active" id="btn-deu-both" onclick="setDEUViewMode('BOTH')">Both</button>
          <button class="btn-xs" id="btn-deu-graph" onclick="setDEUViewMode('GRAPH')">Graph</button>
          <button class="btn-xs" id="btn-deu-table" onclick="setDEUViewMode('TABLE')">Tabular</button>

          <button class="tool-btn snap-btn" style="margin-left:6px;" onclick="downloadDailyExecSnapshotImage()" title="Download High-Res PNG Snapshot (No KPI)">📸 Daily Exec Snapshot</button>
          <button class="tool-btn snap-btn" style="margin-left:4px;background:linear-gradient(135deg,#0f766e,#059669);border-color:#065f46;" onclick="generateExecutivePresentation()" title="Generate Executive PowerPoint Presentation">📊 Create Presentation</button>
        </div>
      </div>

      <!-- ROW 1: PLANT LEVEL (LEFT) + WEEK-WISE CRM ROLLOVER GANTT CHART (RIGHT) -->
      <div class="deu-hero-grid">
        <!-- 1A & 1B. PLANT LEVEL — DEDICATED CUMULATIVE & DAILY GRAPHS (NO CLUTTER) -->
        <div style="display:flex;flex-direction:column;gap:8px;">
          <div class="deu-card">
            <div class="deu-card-hdr">
              <div style="display:flex;align-items:center;"><span class="deu-num-badge">1A</span><span>Plant Level — Cumulative Plan, Actual &amp; Delta</span></div>
              <div class="panel-tools">
                <button class="btn-popout" onclick="openDateMaterialPopout(STATE.selectedDate)" title="Drill Down on Selected Date wrt Material">🔍 Date → Material</button>
                <button class="btn-popout" onclick="openTablePopout('tbl-deu-plant', '1. Plant Level — Date-Wise Plan vs Actual')">⤢ Popout</button>
                <button class="btn-xs" onclick="exportTableCSV('tbl-deu-plant', 'Daily_Exec_Plant_Level.csv')">CSV</button>
              </div>
            </div>
            <div class="deu-chart-area deu-g-sec" style="height:225px;" id="chart-deu-plant"></div><div id="hook-co-chart-deu-plant"></div>
          </div>

          <div class="deu-card">
            <div class="deu-card-hdr">
              <div style="display:flex;align-items:center;"><span class="deu-num-badge" style="background:#0284c7;">1B</span><span>Plant Level — Daily Plan vs Actual</span></div>
              <div class="panel-tools">
                <button class="btn-popout" onclick="openDateMaterialPopout(STATE.selectedDate)" title="Drill Down on Selected Date wrt Material">🔍 Date → Material</button>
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

        <!-- 2. WEEK-WISE GANTT CHART (CRM_Weekly_Rollover_Plan.xlsx) -->
        <div class="deu-card">
          <div class="deu-card-hdr">
            <div style="display:flex;align-items:center;"><span class="deu-num-badge">2</span>Week-Wise CRM Rollover Gantt (Base + Rollover vs Actual)</div>
            <div class="panel-tools">
              <button class="btn-popout" onclick="openTablePopout('tbl-deu-week', '2. Week-Wise CRM Rollover Plan vs Actual')">⤢ Popout</button>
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
                  <th class="num" style="color:var(--orange);">Rollover</th>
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

      <!-- ROW 2: SEPARATE DATE-WISE PLAN VS ACTUAL GRAPH FOR EVERY MINI FACTORY -->
      <div class="deu-sec-bar">
        <span>3. MINI FACTORY DATE-WISE PLAN vs ACTUAL (SEPARATE CHART PER MINI FACTORY)</span>
        <span style="font-size:10px;opacity:0.9;">MF1 (M1) • MF2 (M2) • MF3 (M3) • Machining (M/C)</span>
      </div>
      <div class="deu-mf-grid">
        <!-- M1 / MF1 -->
        <div class="deu-card">
          <div class="deu-card-hdr">
            <div style="display:flex;align-items:center;gap:6px;"><span class="deu-num-badge" style="background:#1d4ed8;">M1</span><span>MF1 — Date-Wise Plan vs Actual</span><span class="pill blue" id="badge-deu-M1">--</span></div>
            <div class="panel-tools">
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

        <!-- M2 / MF2 -->
        <div class="deu-card">
          <div class="deu-card-hdr">
            <div style="display:flex;align-items:center;gap:6px;"><span class="deu-num-badge" style="background:#059669;">M2</span><span>MF2 — Date-Wise Plan vs Actual</span><span class="pill green" id="badge-deu-M2">--</span></div>
            <div class="panel-tools">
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

        <!-- M3 / MF3 -->
        <div class="deu-card">
          <div class="deu-card-hdr">
            <div style="display:flex;align-items:center;gap:6px;"><span class="deu-num-badge" style="background:#7c3aed;">M3</span><span>MF3 — Date-Wise Plan vs Actual</span><span class="pill purple" id="badge-deu-M3">--</span></div>
            <div class="panel-tools">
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

        <!-- M/C / MACHINING -->
        <div class="deu-card">
          <div class="deu-card-hdr">
            <div style="display:flex;align-items:center;gap:6px;"><span class="deu-num-badge" style="background:#d97706;">M/C</span><span>Machining — Date-Wise Plan vs Actual (Nos)</span><span class="pill amber" id="badge-deu-MC">--</span></div>
            <div class="panel-tools">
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

      <!-- ROW 3: DEVIATIONS TABLE ONLY (NO GRAPH — IDENTICAL TO ATTACHMENT) -->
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
      <!-- Top Filter & Toggle Toolbar (Synced with Top MF & Date Filters + Year & Month Filters) -->
      <div class="deu-toolbar">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="brand-badge" style="background:linear-gradient(135deg,#0891b2,#0284c7);">MANPOWER PLANNING &amp; ATTENDANCE</span>
          <span style="font-size:10.5px;font-weight:700;color:var(--text-muted);" id="mp-period-meta">
            Source: Input\Manpower Data (MF1, MF2, MF3, Machining + Manpower Requirement.xlsx) • Legend: 1/2/3 = Present • A1/A2/A3/A = Absent • L1/L2/L3/L = Leave • OFF/WO = Weekly Off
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

      <!-- 1. EXECUTIVE SUMMARY KPIs (HIDDEN WHEN TOP KPI BUTTON IS TOGGLED) -->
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

      <!-- 2. MINIFACTORY-ONLY SUMMARY REPORT (NO SHIFT COLUMN) -->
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

      <!-- 3. FOUR SEPARATE MINIFACTORY REPORTS WITH SHIFT BREAKDOWN -->
      <div class="deu-sec-bar">
        <span>2. SHIFT-WISE MANPOWER REPORTS — SEPARATE BY MINIFACTORY (MF1, MF2, MF3 &amp; MACHINING)</span>
        <span style="font-size:10px;opacity:0.9;">CRM Plan • Roaster Plan • Present • Absent • Leave • Delta</span>
      </div>
      <div class="deu-mf-grid" id="mp-four-mf-shift-grid"></div>

      <!-- 4. CUMULATIVE PLAN, CUMULATIVE ACTUAL & DELTA GRAPH (WITH SHOW/HIDE SELECTOR) -->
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
              <div class="deu-card-hdr"><span>Cumulative Plan vs Cumulative Actual &amp; Delta</span></div>
              <div class="deu-chart-area" style="height:245px;" id="chart-mp-trend"></div>
            </div>
            <div class="deu-card">
              <div class="deu-card-hdr"><span>Shift-Wise Vulnerability &amp; Day-of-Week Pattern</span></div>
              <div class="deu-chart-area" style="height:245px;overflow:auto;padding:8px 10px;" id="chart-mp-pattern"></div>
            </div>
          </div>
        </div>
      </div>

      <!-- 5. CHRONIC ABSENTEEISM & ACTIONABLE WATCHLIST -->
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


    <!-- ================= TAB 9: DAILY REPORT & MORNING MEETING PLAN (4M + ESCALATIONS) ================= -->
    <div id="view-daily-report" class="view-pane">
      <div class="panel" id="pnl-daily-report">
        <div class="panel-header">
          <div class="panel-title-wrap" onclick="togglePanel('pnl-daily-report')">
            <span class="collapse-icon">▾</span>
            <span class="panel-title" id="dr-hdr-title">Morning Meeting — Daily Production Report &amp; Today's Plan</span>
          </div>
          <div class="panel-tools">
            <input type="text" id="inp-dr-search" class="search-inp" placeholder="Search MF / Product / Issue..." oninput="renderDailyReportTab()" />
            <button class="tool-btn snap-btn" id="btn-dr-present" onclick="toggleDailyReportPresentMode()" title="Full-Screen Boardroom Presentation View (Esc to exit)">🖥️ Present View</button>
            <button class="tool-btn snap-btn" style="background:linear-gradient(135deg,#0f766e,#059669);border-color:#065f46;" onclick="downloadDailyReportPPTX()">📊 Morning Meeting PPT</button>
          </div>
        </div>

        <div class="panel-body">
          <!-- Morning Meeting 3-Mode Switcher Bar -->
          <div class="dr-mode-bar">
            <div class="dr-seg-group">
              <button class="dr-seg-btn active" id="btn-dr-sub-yest" onclick="setDailyReportSubView('YESTERDAY')">📋 Yesterday's Daily Report</button>
              <button class="dr-seg-btn" id="btn-dr-sub-today" onclick="setDailyReportSubView('TODAY')">🌅 Today's Plan &amp; Escalations</button>
              <button class="dr-seg-btn" id="btn-dr-sub-both" onclick="setDailyReportSubView('BOTH')">🤝 Combined Morning Meeting</button>
            </div>

            <div class="panel-tools" id="dr-yest-tools">
              <span class="ctrl-lbl">Scope:</span>
              <button class="btn-xs active" id="btn-dr-day" onclick="setDailyReportMode('DAY')">Selected Date</button>
              <button class="btn-xs" id="btn-dr-mtd" onclick="setDailyReportMode('MTD')">MTD</button>
              <span class="ctrl-lbl" style="margin-left:3px;">4M:</span>
              <select id="sel-dr-4m-status" class="slicer" onchange="set4MStatusFilter(this.value)">
                <option value="OPEN" selected>Open 4M</option>
                <option value="CLOSED">Closed 4M</option>
                <option value="ALL">All 4M</option>
              </select>
              <select id="sel-dr-4m-date-scope" class="slicer" onchange="setDailyReport4MDateScope(this.value)" title="Filter 4M deviations to Report Day only or show all dates">
                <option value="DAY_ONLY" selected>Report Day Only</option>
                <option value="ALL_DATES">All Dates</option>
              </select>
              <label style="display:inline-flex;align-items:center;gap:4px;font-size:10px;font-weight:700;margin:0 3px;cursor:pointer;">
                <input type="checkbox" id="chk-dr-active" checked onchange="toggleDailyReportActiveOnly(this.checked)" />
                Active (&gt;0)
              </label>
              <label class="neg-chk-pill" title="Show only Negative Delta (Red / Shortfall) products in drill-down, CSV &amp; PPT">
                <input type="checkbox" id="chk-dr-neg" onchange="toggleDailyReportNegOnly(this.checked)" />
                Negative Only (&lt;0)
              </label>
              <button class="btn-xs drill-btn" onclick="expandCollapseDailyReport(true)">▾ Expand</button>
              <button class="btn-xs drill-btn" onclick="expandCollapseDailyReport(false)">▸ Collapse</button>
              <button class="btn-popout" onclick="openTablePopout('tbl-daily-report', 'Daily Report — MiniFactory Summary')">⤢ Popout</button>
              <button class="btn-xs" onclick="exportDailyReportSummaryCSV()">Summary CSV</button>
              <button class="btn-xs" onclick="exportDailyReportDetailCSV()">Detail+4M CSV</button>
            </div>

            <div class="panel-tools" id="dr-today-tools" style="display:none;">
              <span class="ctrl-lbl" style="color:#334e68;">Plan Date:</span>
              <select id="sel-today-plan-date" class="slicer" style="border-color:#627d98;font-weight:800;" onchange="onTodayPlanDateChange(this.value)"></select>
              <span class="ctrl-lbl" style="margin-left:3px;">Escalations:</span>
              <select id="sel-tp-esc-status" class="slicer" onchange="setTodayEscStatusFilter(this.value)">
                <option value="OPEN" selected>Open / In Progress</option>
                <option value="RESOLVED">Resolved</option>
                <option value="ALL">All</option>
              </select>
              <button class="btn-esc-primary" onclick="openNewTodayEscModal('MF', STATE.mf !== 'ALL' ? drNormMFName(STATE.mf) : 'MF1', 'ALL', 'All Products (Common)')">+ Escalate Issue</button>
              <button class="btn-xs drill-btn" onclick="expandCollapseTodayPlan(true)">▾ Expand</button>
              <button class="btn-xs drill-btn" onclick="expandCollapseTodayPlan(false)">▸ Collapse</button>
              <button class="btn-popout" onclick="openTablePopout('tbl-today-plan', 'Today Production Plan — MiniFactory Summary')">⤢ Popout</button>
              <button class="btn-xs" onclick="exportTodayPlanCSV()">Today Plan CSV</button>
            </div>
          </div>

          <!-- ==================== SECTION 1: YESTERDAY'S DAILY REPORT ==================== -->
          <div id="sec-dr-yesterday">
            <div class="tp-sec-banner yest-banner" id="dr-yest-sec-banner" style="display:none;">
              <span id="dr-yest-banner-txt">PART 1 — YESTERDAY'S PERFORMANCE REVIEW (PLAN vs ACTUAL &amp; 4M DEVIATIONS)</span>
              <span style="font-size:10px;opacity:0.9;">Click any MiniFactory row to inspect 4M root causes</span>
            </div>

            <!-- Executive Presentation KPI Strip -->
            <div class="dr-kpi-strip" id="dr-kpi-strip">
              <div class="dr-kpi-card" id="dr-kpi-card-val">
                <div class="dr-kpi-lbl"><span>Day Plan vs Actual (Value)</span><span class="pill blue" id="dr-kpi-val-ach">--% Ach</span></div>
                <div class="dr-kpi-val" id="dr-kpi-val-main">--</div>
                <div class="dr-kpi-sub"><span id="dr-kpi-val-plan">Plan: --</span><span id="dr-kpi-val-date">--</span></div>
                <div class="dr-prog-track"><div class="dr-prog-fill" id="dr-kpi-val-bar" style="width:0%;background:var(--blue);"></div></div>
              </div>

              <div class="dr-kpi-card" id="dr-kpi-card-dval">
                <div class="dr-kpi-lbl"><span>Day Value Delta (Act - Plan)</span><span class="pill blue" id="dr-kpi-dval-pill">FG MFs</span></div>
                <div class="dr-kpi-val" id="dr-kpi-dval-main">--</div>
                <div class="dr-kpi-sub"><span id="dr-kpi-dval-sub">Excl. Machining Value</span><span id="dr-kpi-unit-lbl">mINR</span></div>
              </div>

              <div class="dr-kpi-card green" id="dr-kpi-card-qty">
                <div class="dr-kpi-lbl"><span>Day Plan vs Actual (Qty)</span><span class="pill green" id="dr-kpi-qty-ach">--% Ach</span></div>
                <div class="dr-kpi-val" id="dr-kpi-qty-main">--</div>
                <div class="dr-kpi-sub"><span id="dr-kpi-qty-plan">Plan: --</span><span id="dr-kpi-qty-delta">Delta: --</span></div>
                <div class="dr-prog-track"><div class="dr-prog-fill" id="dr-kpi-qty-bar" style="width:0%;background:var(--green);"></div></div>
              </div>

              <div class="dr-kpi-card amber" id="dr-kpi-card-4m">
                <div class="dr-kpi-lbl"><span>4M Deviations Logged</span><span class="pill amber" id="dr-kpi-4m-filter-pill">Open</span></div>
                <div class="dr-kpi-val" id="dr-kpi-4m-main">0 Issues</div>
                <div class="dr-kpi-sub"><span id="dr-kpi-4m-split">MF: 0 • Product: 0</span><span id="dr-kpi-4m-esc">Escalated: 0</span></div>
              </div>
            </div>

            <div class="table-wrap" style="max-height:64vh;">
              <table class="data-grid" id="tbl-daily-report">
                <thead>
                  <tr>
                    <th style="width:110px;">Date</th>
                    <th style="width:185px;">MiniFactory</th>
                    <th class="num">Day Plan (Value)</th>
                    <th class="num">Day Actual (Value)</th>
                    <th class="num">Delta (Value)</th>
                    <th class="num">Day Plan (Qty)</th>
                    <th class="num">Day Actual (Qty)</th>
                    <th class="num">Delta (Qty)</th>
                    <th class="num" style="width:130px;">Ach %</th>
                    <th class="center" style="width:130px;">4M Deviations</th>
                  </tr>
                </thead>
                <tbody id="tb-daily-report"></tbody>
                <tfoot id="tf-daily-report"></tfoot>
              </table>
            </div>
          </div>

          <!-- ==================== SECTION 2: TODAY'S PLAN & MORNING ESCALATIONS ==================== -->
          <div id="sec-dr-today" style="display:none;">
            <div class="tp-sec-banner" id="tp-sec-banner">
              <span id="tp-banner-title">TODAY'S PRODUCTION PLAN &amp; MORNING ESCALATIONS (Source: Production Plan.xlsx)</span>
              <span style="font-size:10.5px;opacity:0.95;">Production team escalates risks &amp; bottlenecks here for immediate Management Intervention</span>
            </div>

            <!-- Today's Plan KPI Strip (Soft Executive Palette) -->
            <div class="dr-kpi-strip" id="tp-kpi-strip">
              <div class="dr-kpi-card" style="border-left-color:#4a7c9b;">
                <div class="dr-kpi-lbl"><span>Today's Plan (Value)</span><span class="pill blue" id="tp-kpi-date-pill">--</span></div>
                <div class="dr-kpi-val" id="tp-kpi-val-main">--</div>
                <div class="dr-kpi-sub"><span id="tp-kpi-val-sub">FG MiniFactories (Sales Rate)</span><span id="tp-kpi-unit-lbl">mINR</span></div>
              </div>

              <div class="dr-kpi-card" style="border-left-color:#3d8b7d;">
                <div class="dr-kpi-lbl"><span>Today's Plan (Qty)</span><span class="pill green" id="tp-kpi-prod-cnt">0 Products</span></div>
                <div class="dr-kpi-val" id="tp-kpi-qty-main">--</div>
                <div class="dr-kpi-sub"><span id="tp-kpi-shift-split">Shift A: 0 • B: 0 • C: 0</span></div>
              </div>

              <div class="dr-kpi-card" style="border-left-color:#5b7a9d;" id="tp-kpi-card-risk">
                <div class="dr-kpi-lbl"><span>MiniFactory Readiness</span><span class="pill blue" id="tp-kpi-risk-pill">Checking</span></div>
                <div class="dr-kpi-val" id="tp-kpi-risk-main">--</div>
                <div class="dr-kpi-sub"><span id="tp-kpi-risk-sub">Click any MF to drill down</span></div>
              </div>

              <div class="dr-kpi-card" style="border-left-color:#6d597a;" id="tp-kpi-card-esc">
                <div class="dr-kpi-lbl"><span>Management Interventions</span><span class="pill purple" id="tp-kpi-crit-pill">0 Critical</span></div>
                <div class="dr-kpi-val" id="tp-kpi-esc-main">0 Escalated</div>
                <div class="dr-kpi-sub">
                  <span id="tp-kpi-esc-sub">MF: 0 • Product: 0</span>
                  <button class="btn-esc-soft" onclick="openNewTodayEscModal('MF', STATE.mf !== 'ALL' ? drNormMFName(STATE.mf) : 'MF1', 'ALL', 'All Products (Common)')">+ Escalate</button>
                </div>
              </div>
            </div>

            <!-- Live Management Intervention Queue (Escalations Raised by Production Team) -->
            <div class="tp-esc-board" id="tp-esc-board">
              <div class="tp-esc-board-hdr">
                <span id="tp-esc-board-title">📋 ACTIVE ESCALATIONS REQUIRING MANAGEMENT INTERVENTION (0)</span>
                <div style="display:flex;gap:6px;align-items:center;">
                  <button class="btn-esc-primary" onclick="openNewTodayEscModal('MF', STATE.mf !== 'ALL' ? drNormMFName(STATE.mf) : 'MF1', 'ALL', 'All Products (Common)')">+ Raise New Escalation</button>
                  <button class="btn-xs" onclick="exportTableCSV('tbl-tp-esc-queue', 'Morning_Escalations_Queue.csv')">CSV</button>
                </div>
              </div>
              <div style="max-height:240px;overflow:auto;">
                <table class="data-grid" id="tbl-tp-esc-queue">
                  <thead>
                    <tr>
                      <th class="center" style="width:82px;">Priority</th>
                      <th style="width:95px;">MiniFactory</th>
                      <th style="width:155px;">Product</th>
                      <th class="center" style="width:95px;">Category</th>
                      <th>Issue / Bottleneck Faced by Production</th>
                      <th>Management Intervention Required</th>
                      <th style="width:125px;">Escalated To</th>
                      <th style="width:110px;">Owner / ETA</th>
                      <th class="center" style="width:105px;">Status</th>
                      <th class="center" style="width:110px;">Action</th>
                    </tr>
                  </thead>
                  <tbody id="tb-tp-esc-queue"></tbody>
                </table>
              </div>
            </div>

            <!-- Today's Production Plan Summary Table by MiniFactory (Click to Drill Down) -->
            <div class="table-wrap" style="max-height:60vh;margin-top:8px;">
              <table class="data-grid" id="tbl-today-plan">
                <thead>
                  <tr>
                    <th style="width:110px;">Plan Date</th>
                    <th style="width:190px;">MiniFactory</th>
                    <th class="num">Today Plan (Value)</th>
                    <th class="num">Today Plan (Qty)</th>
                    <th class="num">Shift A (Qty)</th>
                    <th class="num">Shift B (Qty)</th>
                    <th class="num">Shift C (Qty)</th>
                    <th class="center" style="width:155px;">Readiness / Escalations</th>
                    <th class="center" style="width:115px;">Escalate</th>
                  </tr>
                </thead>
                <tbody id="tb-today-plan"></tbody>
                <tfoot id="tf-today-plan"></tfoot>
              </table>
            </div>
          </div>

          <div style="padding:7px 12px;font-size:10.5px;color:var(--text-muted);border-top:1px solid var(--border);display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px;">
            <span>Click any <strong>MiniFactory</strong> row to drill down into product-level plan, <strong>4M Deviations</strong>, and <strong>Today's Management Escalations</strong>.</span>
            <span>Tip: Click <strong>🖥️ Present View</strong> for full-screen boardroom mode (press <code>Esc</code> to exit).</span>
          </div>
        </div>
      </div>
    </div>


    <!-- ================= TAB 10: SHIFT-LEVEL PRODUCTION PLAN VS ACTUAL ================= -->
    <div id="view-shift-report" class="view-pane">
      <div class="panel" id="pnl-shift-report">
        <div class="panel-header">
          <div class="panel-title-wrap" onclick="togglePanel('pnl-shift-report')">
            <span class="collapse-icon">▾</span>
            <span class="panel-title" id="sh-hdr-title">Shift-Level Production Plan vs Actual (IST Shift Day: 07:30 → Next Day 07:30)</span>
          </div>
          <div class="panel-tools">
            <span class="ctrl-lbl">Scope:</span>
            <button class="btn-xs active" id="btn-sh-day" onclick="setShiftReportMode('DAY')">Selected Date</button>
            <button class="btn-xs" id="btn-sh-mtd" onclick="setShiftReportMode('MTD')">MTD</button>

            <span class="ctrl-lbl" style="margin-left:4px;">Metric:</span>
            <button class="btn-xs active" id="btn-sh-qty" onclick="setShiftReportUnit('QTY')">Qty (Nos)</button>
            <button class="btn-xs" id="btn-sh-val" onclick="setShiftReportUnit('VAL')">Value</button>

            <label style="display:inline-flex;align-items:center;gap:4px;font-size:10px;font-weight:700;margin:0 4px;cursor:pointer;">
              <input type="checkbox" id="chk-sh-active" checked onchange="toggleShiftReportActiveOnly(this.checked)" />
              Active (&gt;0)
            </label>
            <label class="neg-chk-pill" title="Show only Negative Delta (Shortfall &lt; 0) products in shift drill-down, CSV &amp; PPT">
              <input type="checkbox" id="chk-sh-neg" onchange="toggleShiftReportNegOnly(this.checked)" />
              Negative Only (&lt;0)
            </label>

            <button class="btn-xs drill-btn" onclick="expandCollapseShiftReport(true)">▾ Expand</button>
            <button class="btn-xs drill-btn" onclick="expandCollapseShiftReport(false)">▸ Collapse</button>

            <input type="text" id="inp-sh-search" class="search-inp" placeholder="Search MF / Product / Line..." oninput="renderShiftReportTab()" />
            <button class="tool-btn snap-btn" id="btn-sh-present" onclick="toggleShiftReportPresentMode()" title="Full-Screen Boardroom View (Esc to exit)">🖥️ Present View</button>
            <button class="btn-popout" onclick="openTablePopout('tbl-shift-matrix', 'Shift-Level Production Plan vs Actual')">⤢ Popout</button>
            <button class="btn-xs" onclick="exportShiftSummaryCSV()">Summary CSV</button>
            <button class="btn-xs" onclick="exportShiftDetailCSV()">Product CSV</button>
            <button class="tool-btn snap-btn" style="background:linear-gradient(135deg,#0284c7,#0369a1);border-color:#075985;" onclick="downloadShiftReportPPTX()">📊 Shift Report PPT</button>
          </div>
        </div>

        <div class="panel-body">
          <!-- Shift Filter & Timing Reference Bar -->
          <div class="dr-mode-bar">
            <div class="sh-pill-group">
              <button class="sh-pill-btn active" id="btn-sh-flt-ALL" onclick="setShiftFilter('ALL')">All Shifts (A + B + C)</button>
              <button class="sh-pill-btn" id="btn-sh-flt-A" onclick="setShiftFilter('A')">Shift A (07:30–16:00)</button>
              <button class="sh-pill-btn" id="btn-sh-flt-B" onclick="setShiftFilter('B')">Shift B (16:00–00:30)</button>
              <button class="sh-pill-btn" id="btn-sh-flt-C" onclick="setShiftFilter('C')">Shift C (00:30–07:30)</button>
            </div>
            <div style="font-size:10.5px;font-weight:700;color:var(--text-muted);" id="sh-tz-meta">
              Plan: Production Plan.xlsx (Shifts A/B/C) • Actual: SAP MB51 converted from Germany CET/CEST → IST
            </div>
          </div>

          <!-- 4 Executive Shift KPI Cards -->
          <div class="dr-kpi-strip" id="sh-kpi-strip">
            <div class="dr-kpi-card" style="border-left-color:#1d4ed8;">
              <div class="dr-kpi-lbl"><span>Shift A (07:30 – 16:00 IST)</span><span class="pill blue" id="sh-kpi-a-ach">--% Ach</span></div>
              <div class="dr-kpi-val" id="sh-kpi-a-main">--</div>
              <div class="dr-kpi-sub"><span id="sh-kpi-a-plan">Plan: --</span><span id="sh-kpi-a-delta">Delta: --</span></div>
              <div class="dr-prog-track"><div class="dr-prog-fill" id="sh-kpi-a-bar" style="width:0%;background:#1d4ed8;"></div></div>
            </div>

            <div class="dr-kpi-card green" style="border-left-color:#0f766e;">
              <div class="dr-kpi-lbl"><span>Shift B (16:00 – 00:30 IST)</span><span class="pill green" id="sh-kpi-b-ach">--% Ach</span></div>
              <div class="dr-kpi-val" id="sh-kpi-b-main">--</div>
              <div class="dr-kpi-sub"><span id="sh-kpi-b-plan">Plan: --</span><span id="sh-kpi-b-delta">Delta: --</span></div>
              <div class="dr-prog-track"><div class="dr-prog-fill" id="sh-kpi-b-bar" style="width:0%;background:#0f766e;"></div></div>
            </div>

            <div class="dr-kpi-card purple" style="border-left-color:#7c3aed;">
              <div class="dr-kpi-lbl"><span>Shift C (00:30 – 07:30 IST)</span><span class="pill purple" id="sh-kpi-c-ach">--% Ach</span></div>
              <div class="dr-kpi-val" id="sh-kpi-c-main">--</div>
              <div class="dr-kpi-sub"><span id="sh-kpi-c-plan">Plan: --</span><span id="sh-kpi-c-delta">Delta: --</span></div>
              <div class="dr-prog-track"><div class="dr-prog-fill" id="sh-kpi-c-bar" style="width:0%;background:#7c3aed;"></div></div>
            </div>

            <div class="dr-kpi-card" style="border-left-color:#17365d;" id="sh-kpi-card-tot">
              <div class="dr-kpi-lbl"><span>24-Hr Day Total (A + B + C)</span><span class="pill blue" id="sh-kpi-t-ach">--% Ach</span></div>
              <div class="dr-kpi-val" id="sh-kpi-t-main">--</div>
              <div class="dr-kpi-sub"><span id="sh-kpi-t-plan">Plan: --</span><span id="sh-kpi-t-share">Share A/B/C: --</span></div>
              <div class="dr-prog-track"><div class="dr-prog-fill" id="sh-kpi-t-bar" style="width:0%;background:#17365d;"></div></div>
            </div>
          </div>

          <!-- Visual Comparison Chart + Plant Shift Summary Table -->
          <div class="sh-vis-grid" id="sh-vis-section">
            <div class="sh-vis-card">
              <div class="sh-vis-hdr">
                <span id="sh-chart-title">Shift-Wise Plan vs Actual Comparison (Plant &amp; MiniFactories)</span>
                <span style="font-size:10px;color:var(--text-muted);" id="sh-chart-sub">Bars: Plan (Navy) vs Actual (Sky/Green/Red)</span>
              </div>
              <div id="chart-shift-compare" style="height:225px;width:100%;padding:4px 6px;"></div>
            </div>

            <div class="sh-vis-card">
              <div class="sh-vis-hdr">
                <span>Plant-Wide Shift Summary (Value &amp; Qty)</span>
                <button class="btn-xs" onclick="exportTableCSV('tbl-shift-plant-sum', 'Plant_Shift_Summary.csv')">CSV</button>
              </div>
              <div style="overflow:auto;flex:1;">
                <table class="data-grid" id="tbl-shift-plant-sum">
                  <thead>
                    <tr>
                      <th>Shift (IST)</th>
                      <th class="num">Plan (Val)</th>
                      <th class="num">Actual (Val)</th>
                      <th class="num">Plan (Qty)</th>
                      <th class="num">Actual (Qty)</th>
                      <th class="num">Delta (Qty)</th>
                      <th class="num">Ach %</th>
                      <th class="num">Share</th>
                    </tr>
                  </thead>
                  <tbody id="tb-shift-plant-sum"></tbody>
                  <tfoot id="tf-shift-plant-sum"></tfoot>
                </table>
              </div>
            </div>
          </div>

          <!-- Main Matrix: MiniFactory x Shift Plan vs Actual with Product Drill-Down -->
          <div class="table-wrap" style="max-height:58vh;margin-top:6px;">
            <table class="data-grid" id="tbl-shift-matrix">
              <thead id="th-shift-matrix"></thead>
              <tbody id="tb-shift-matrix"></tbody>
              <tfoot id="tf-shift-matrix"></tfoot>
            </table>
          </div>

          <div style="padding:7px 12px;font-size:10.5px;color:var(--text-muted);border-top:1px solid var(--border);display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px;">
            <span>Click any <strong>MiniFactory</strong> row (<code>MF1</code>, <code>MF2</code>, <code>MF3</code>, <code>Machining</code>) to drill down into product-level Shift A / B / C Plan vs Actual &amp; 4M status.</span>
            <span>Note: Shift A = 07:30–16:00 • Shift B = 16:00–00:30 • Shift C = 00:30–07:30 (IST, converted from SAP German CET/CEST).</span>
          </div>
        </div>
      </div>
    </div>
  </main>

  <!-- FOOTER NOTE -->
  <footer class="footer-note">
    <span><strong>Rule:</strong> Coverage &lt; 3 days must be included in Daily Monitoring; remove after coverage &gt; 6 days. Plant Stock from MB52.xlsx; Actual Receipts from MB51 (101 &amp; 102).</span>
    <span>Executive Production &amp; RMPM Monitoring Presentation</span>
  </footer>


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

  <!-- FULL-SCREEN TABLE POPOUT MODAL -->
  <div class="popout-backdrop" id="modal-popout" onclick="if(event.target===this) closeTablePopout()">
    <div class="popout-window">
      <div class="popout-hdr">
        <div class="popout-title" id="popout-win-title">Table Popout View</div>
        <div class="panel-tools">
          <span class="ctrl-lbl">MF:</span>
          <select id="sel-pop-mf" class="slicer" onchange="onPopoutScopeFilterChange()">
            <option value="ALL">All MF</option>
          </select>
          <span class="ctrl-lbl">Line:</span>
          <select id="sel-pop-line" class="slicer" onchange="onPopoutScopeFilterChange()">
            <option value="ALL">All Lines</option>
          </select>
          <span class="ctrl-lbl" style="margin-left:4px;">Metric:</span>
          <button class="btn-xs active" id="btn-pop-val" onclick="setPopoutUnit('VAL')">Value (INR)</button>
          <button class="btn-xs" id="btn-pop-qty" onclick="setPopoutUnit('QTY')">Quantity (Nos)</button>
          <input type="text" id="inp-popout-search" class="search-inp" style="width:180px;margin-left:6px;" placeholder="Search inside popout..." oninput="filterPopoutTable()" />
          <button class="btn-xs" id="btn-popout-csv">Export CSV</button>
          <button class="btn-xs" style="background:var(--red);color:#fff;border-color:var(--red);" onclick="closeTablePopout()">✕ Close (Esc)</button>
        </div>
      </div>
      <div class="popout-body" id="popout-win-body"></div>
    </div>
  </div>

  <!-- TODAY'S PLAN MORNING ESCALATION & MANAGEMENT INTERVENTION MODAL -->
  <div class="modal-backdrop" id="modal-today-esc">
    <div class="modal-card" style="width:640px;">
      <div class="modal-hdr" style="background:linear-gradient(90deg,#334e68,#486581);color:#ffffff;">
        <span id="modal-te-title">📋 Escalate Issue for Management Intervention — Today's Plan</span>
        <button class="btn-xs" onclick="closeTodayEscModal()">✕ Close</button>
      </div>
      <div class="modal-body">
        <input type="hidden" id="te-esc-id" />
        <div>
          <label class="f-lbl">Plan Date</label>
          <input type="date" id="te-date" class="f-inp" />
        </div>
        <div>
          <label class="f-lbl">MiniFactory</label>
          <select id="te-mf" class="f-inp" onchange="populateTodayEscPartDropdown(this.value, 'ALL')">
            <option value="MF1">MF1</option>
            <option value="MF2">MF2</option>
            <option value="MF3">MF3</option>
            <option value="Machining">Machining</option>
          </select>
        </div>
        <div>
          <label class="f-lbl">Scope (MF Overall vs Specific Product)</label>
          <select id="te-level" class="f-inp" onchange="onTodayEscLevelChange()">
            <option value="MF">MiniFactory Overall (Common Issue)</option>
            <option value="PART">Specific Product Number</option>
          </select>
        </div>
        <div>
          <label class="f-lbl">Product Number (from Today's Plan / Catalog)</label>
          <select id="te-part-sel" class="f-inp" onchange="onTodayEscPartSelectChange()">
            <option value="ALL">ALL — All Products (Common)</option>
          </select>
          <input type="hidden" id="te-part" />
        </div>
        <div class="full">
          <label class="f-lbl">Product Name</label>
          <input type="text" id="te-name" class="f-inp" placeholder="All Products (Common) or Product Name" />
        </div>
        <div>
          <label class="f-lbl">Risk / Bottleneck Category (4M)</label>
          <select id="te-cat" class="f-inp">
            <option value="Material">Material (RM / PM Shortage)</option>
            <option value="Machine">Machine (Breakdown / Maintenance)</option>
            <option value="Man">Man (Manpower / Skill Gap)</option>
            <option value="Method">Method (Setup / Changeover)</option>
            <option value="Quality">Quality (Rejection / Hold)</option>
            <option value="Tooling / Die">Tooling / Die Issue</option>
            <option value="Power / Utility">Power / Utility / Air</option>
          </select>
        </div>
        <div>
          <label class="f-lbl">Priority / Severity</label>
          <select id="te-prio" class="f-inp">
            <option value="Critical">Critical (Line Stop / Immediate)</option>
            <option value="High">High (Plan At Risk Today)</option>
            <option value="Medium">Medium (Monitoring / Support)</option>
          </select>
        </div>
        <div class="full">
          <label class="f-lbl">Issue / Bottleneck Faced by Production Team</label>
          <textarea id="te-issue" class="f-inp" placeholder="Explain the issue blocking today's production plan (e.g. casting shortage, hydraulic leak on Line 2, operator absenteeism)..."></textarea>
        </div>
        <div class="full">
          <label class="f-lbl">Management Intervention / Decision Required</label>
          <textarea id="te-interv" class="f-inp" placeholder="What specific support or management decision is needed today? (e.g. expedite vendor vehicle, approve overtime/inter-MF manpower transfer, vendor quality deviation approval)..."></textarea>
        </div>
        <div>
          <label class="f-lbl">Escalated To (Management / Function)</label>
          <select id="te-esc-to" class="f-inp">
            <option value="Plant Head">Plant Head</option>
            <option value="MD / CEO">MD / CEO</option>
            <option value="Supply Chain / Purchase">Supply Chain / Purchase</option>
            <option value="Maintenance Head">Maintenance Head</option>
            <option value="Quality Head">Quality Head</option>
            <option value="HR / Admin">HR / Admin</option>
            <option value="Tool Room">Tool Room</option>
            <option value="Customer / Dispatch">Customer / Dispatch</option>
          </select>
        </div>
        <div>
          <label class="f-lbl">Action Owner</label>
          <input type="text" id="te-owner" class="f-inp" placeholder="Responsible person / Dept" />
        </div>
        <div>
          <label class="f-lbl">Target Time / ETA</label>
          <input type="text" id="te-eta" class="f-inp" placeholder="e.g., 11:30 AM / Shift B / Today EOD" />
        </div>
        <div>
          <label class="f-lbl">Escalation Status</label>
          <select id="te-status" class="f-inp">
            <option value="Escalated">Escalated (Needs Intervention)</option>
            <option value="Intervention In Progress">Intervention In Progress</option>
            <option value="Resolved">Resolved</option>
          </select>
        </div>
      </div>
      <div class="modal-ftr">
        <button class="btn-del" id="btn-del-te" style="display:none;" onclick="deleteTodayEscModal()">🗑 Delete</button>
        <div style="margin-left:auto;display:flex;gap:6px;">
          <button class="btn-xs" onclick="closeTodayEscModal()">Cancel</button>
          <button class="btn-save" style="background:#2f7d6e;" onclick="saveTodayEscModal()">Save Escalation</button>
        </div>
      </div>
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
        <input type="hidden" id="m-entry-id" />
        <input type="hidden" id="m-key" />
        <input type="hidden" id="m-level" />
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
      </div>
      <div class="modal-ftr">
        <button class="btn-del" id="btn-del-4m" style="display:none;" onclick="delete4MModal()">🗑 Delete Entry</button>
        <div style="margin-left:auto;display:flex;gap:6px;">
          <button class="btn-xs" onclick="close4MModal()">Cancel</button>
          <button class="btn-save" onclick="save4MModal()">Save 4M Action</button>
        </div>
      </div>
    </div>
  </div>

  <script>
    const DATA = __DATA_PAYLOAD__;

    let STATE = {
      activeTab: "daily-exec",
      rmpmSubtab: "crit", // "crit" | "other"
      selectedDate: DATA.meta.default_ref_date || "",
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
      partsCols: {
        add4m: true, mf: true, part: true, name: true, unit_price: true,
        tot_month_plan_q: true, day_plan_q: true, day_act_q: true,
        cumm_plan_q: true, prorata_q: true, cumm_act_q: true,
        delta_cumm_q: true, cumm_act_v: true, delta_cumm_v: true,
        ach_cumm_pct: true, dev_notes: true
      },
      m4StatusFilter: "OPEN", // "OPEN" | "CLOSED" | "ALL"
      drSubView: "YESTERDAY", // YESTERDAY | TODAY | BOTH
      drMode: "DAY",
      drActiveOnly: true,
      drNegOnly: false,
      dr4MDateOnly: true,
      drExpanded: [],
      todayPlanDate: DATA.meta.default_today_date || DATA.meta.default_ref_date || "",
      todayEscFilter: "OPEN", // OPEN | RESOLVED | ALL
      todayExpanded: [],
      shMode: "DAY",        // DAY | MTD
      shUnit: "QTY",        // QTY | VAL
      shFilter: "ALL",      // ALL | A | B | C
      shActiveOnly: true,
      shNegOnly: false,
      shExpanded: [],
      redHighlighter: false,
      rmpmWeek: "ALL",
      deuUnit: "VAL",       // VAL | QTY
      deuPeriodMode: "MTD", // MTD | L7D
      crmSyncMode: "PROD_SYNC", // ORIGINAL | PROD_SYNC
      deuViewMode: "BOTH",  // BOTH | GRAPH | TABLE
      plantChartMode: "CUMM", // CUMM | DAILY
      popoutUnit: "VAL",    // VAL | QTY
      popoutCtx: null,
      mpDisplay: "BOTH",    // BOTH | CNT | PCT
      mpWatchlist: "CHRONIC",
      mpGraphVisible: true,
      mpYear: DATA.manpower?.default_year || "",
      mpMonth: DATA.manpower?.default_month || "",
      sort: {
        qty: { col: "tot_month_plan_q", dir: "desc" },
        val: { col: "tot_month_plan_v", dir: "desc" },
        parts: { col: "delta_day_v", dir: "desc" },
        m4: { col: "delta_v", dir: "asc" }
      }
    };

    let TODAY_ESC_LIST = Array.isArray(DATA.today_escalations) ? [...DATA.today_escalations] : [];
    try {
      const cachedTE = JSON.parse(localStorage.getItem("EXEC2_TODAY_ESC_CACHE") || "[]");
      if (Array.isArray(cachedTE)) {
        cachedTE.forEach(item => {
          if (item && item.Esc_ID && !TODAY_ESC_LIST.some(x => x.Esc_ID === item.Esc_ID)) {
            TODAY_ESC_LIST.push(item);
          }
        });
      }
    } catch (e) {}

        let DEV_LIST = Array.isArray(DATA.deviations) ? [...DATA.deviations] : [];
    try {
      const cached4M = JSON.parse(localStorage.getItem("EXEC2_4M_LIST_CACHE") || "[]");
      if (Array.isArray(cached4M)) {
        cached4M.forEach(item => {
          if (item && item.Entry_ID && !DEV_LIST.some(x => x.Entry_ID === item.Entry_ID)) {
            DEV_LIST.push(item);
          }
        });
      }
    } catch (e) {}

    const CAL_MAP = {};
    (DATA.meta.calendar || []).forEach(c => {
      CAL_MAP[c.date] = c;
    });

    function matchesMFAndLine(mfVal, lineVal) {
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

    function isMachiningMF(mf) {
      return String(mf || "").trim().toLowerCase().includes("machining");
    }


    function getPlanActualColor(act, plan) {
      const a = Number(act || 0);
      const p = Number(plan || 0);
      if (p <= 0) return a > 0 ? "var(--green)" : "var(--text-muted)";
      if (a >= p) return "var(--green)";
      if (a >= p * 0.7) return "var(--amber)";
      return "var(--red)";
    }

    function getPlanActualBadgeClass(act, plan) {
      const a = Number(act || 0);
      const p = Number(plan || 0);
      if (p <= 0) return a > 0 ? "green" : "blue";
      if (a >= p) return "green";
      if (a >= p * 0.7) return "amber";
      return "red";
    }

    function fmtQty(n) {
      const v = Number(n || 0);
      return v.toLocaleString("en-IN", { maximumFractionDigits: 0 });
    }

    function fmtDec(n) {
      const v = Number(n || 0);
      return v.toLocaleString("en-IN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    }

    function fmtVal(n) {
      const v = Number(n || 0);
      const sc = STATE.scale;
      if (sc === "M") return (v / 1e6).toFixed(2) + " mINR";
      if (sc === "CR") return "₹" + (v / 1e7).toFixed(2) + " Cr";
      if (sc === "L") return "₹" + (v / 1e5).toFixed(2) + " L";
      return "₹" + v.toLocaleString("en-IN", { maximumFractionDigits: 0 });
    }

    function fmtValShort(n) {
      const v = Number(n || 0);
      const sc = STATE.scale;
      if (sc === "M") return (v / 1e6).toFixed(2);
      if (sc === "CR") return (v / 1e7).toFixed(2);
      if (sc === "L") return (v / 1e5).toFixed(2);
      return Math.round(v).toLocaleString("en-IN");
    }

    function scaleUnitLabel() {
      if (STATE.scale === "M") return "mINR";
      if (STATE.scale === "CR") return "Cr INR";
      if (STATE.scale === "L") return "Lakhs INR";
      return "INR";
    }

    // --------------------------------------------------------------------------
    // NICE AXIS ROUNDING: Ensures every Y-axis tick ends cleanly in 0 or 5!
    // --------------------------------------------------------------------------
    function computeNiceAxis(rawMax, numIntervals = 5) {
      if (!rawMax || rawMax <= 0) {
        return { axisMax: 25, step: 5 };
      }
      const rawStep = rawMax / numIntervals;
      if (rawStep <= 5) {
        return { axisMax: 5 * numIntervals, step: 5 };
      }
      const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
      const norm = rawStep / mag;
      let niceNorm;
      if (norm <= 1.0) niceNorm = 1.0;
      else if (norm <= 1.5) niceNorm = 1.5;
      else if (norm <= 2.0) niceNorm = 2.0;
      else if (norm <= 2.5) niceNorm = 2.5;
      else if (norm <= 3.0) niceNorm = 3.0;
      else if (norm <= 4.0) niceNorm = 4.0;
      else if (norm <= 5.0) niceNorm = 5.0;
      else if (norm <= 6.0) niceNorm = 6.0;
      else if (norm <= 7.5) niceNorm = 7.5;
      else if (norm <= 8.0) niceNorm = 8.0;
      else niceNorm = 10.0;

      let step = Math.ceil(niceNorm * mag);
      // Force step to be an exact multiple of 5 so every tick ends in 0 or 5
      if (step % 5 !== 0) {
        step = Math.ceil(step / 5) * 5;
      }
      return { axisMax: step * numIntervals, step };
    }

    function fmtAxisTick(val) {
      return Math.round(val).toLocaleString("en-IN");
    }

    function escHtml(str) {
      return String(str || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }

    // --------------------------------------------------------------------------
    // HIDE / SHOW KPI RIBBON
    // --------------------------------------------------------------------------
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

    // --------------------------------------------------------------------------
    // DYNAMIC DATE COMPUTATION ENGINE
    // --------------------------------------------------------------------------
    function computeMetricsForSelectedDate() {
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
        if (!isNaN(dt)) {
          elapsedWorkDays = Math.max(1, Math.min(totWorkDays, dt.getDate()));
        }
      }

      const remainingWorkDays = Math.max(0, totWorkDays - elapsedWorkDays);
      const prorataFactor = elapsedWorkDays / totWorkDays;

      const daySchedPlanByPart = {};
      const dayActByPart = {};
      const cummSchedPlanByPart = {};
      const cummActByPart = {};

      const getEvPlan = (ev) => {
        if (STATE.targetSrc === "CRM") return Number(ev.crm_plan_q || 0);
        if (STATE.targetSrc === "SHEET") return Number(ev.sheet_plan_q || 0);
        return Number(ev.plan_q || 0);
      };

      (DATA.daily_events || []).forEach(ev => {
        if (selDate && ev.date > selDate) return;
        const pVal = getEvPlan(ev);
        cummSchedPlanByPart[ev.part] = (cummSchedPlanByPart[ev.part] || 0) + pVal;
        cummActByPart[ev.part] = (cummActByPart[ev.part] || 0) + ev.act_q;

        if (ev.date === selDate) {
          daySchedPlanByPart[ev.part] = (daySchedPlanByPart[ev.part] || 0) + pVal;
          dayActByPart[ev.part] = (dayActByPart[ev.part] || 0) + ev.act_q;
        }
      });

      const parts = (DATA.products || []).map(p => {
        const partDevs = DEV_LIST.filter(d => d.Key === p.key);
        const uPrice = p.unit_price;
        const isMach = isMachiningMF(p.mf);

        const prorataQ = p.tot_month_plan_q * prorataFactor;
        const dailyProrataQ = isSelWorking ? (p.tot_month_plan_q / totWorkDays) : 0;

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
        const pendingQ = Math.max(0, p.tot_month_plan_q - cummActQ);
        const askRateQ = remainingWorkDays > 0 ? (pendingQ / remainingWorkDays) : pendingQ;
        const askRateV = askRateQ * uPrice;

        return {
          ...p,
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
          devs: partDevs
        };
      });

      return {
        selDate,
        displayDate,
        totWorkDays,
        elapsedWorkDays,
        remainingWorkDays,
        prorataPct: (prorataFactor * 100).toFixed(1),
        parts
      };
    }

    // --------------------------------------------------------------------------
    // ONE-CLICK EXECUTIVE MD SNAPSHOT PNG DOWNLOAD (4x ULTRA-HD, NO KPI SECTION)
    // --------------------------------------------------------------------------
    function downloadMDSnapshotImage() {
      const snap = computeMetricsForSelectedDate();
      const filteredParts = snap.parts.filter(r => matchesMFAndLine(r.mf, r.line));
      const svgEl = document.querySelector("#chart-prod-combo svg");
      if (!svgEl) {
        alert("Chart is still rendering. Please try again.");
        return;
      }

      let dayPlanQ = 0, dayPlanV = 0, dayActQ = 0, dayActV = 0;
      let cummPlanQ = 0, cummPlanV = 0, cummActQ = 0, cummActV = 0;
      let prorataQ = 0, monthPlanQ = 0;

      const mfMap = {};
      filteredParts.forEach(r => {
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
            month_v: 0, day_p_v: 0, day_a_v: 0, cumm_p_v: 0, pro_v: 0, cumm_a_v: 0, delta_v: 0
          };
        }
        const g = mfMap[r.mf];
        g.month_q += r.tot_month_plan_q; g.day_p_q += r.day_plan_q; g.day_a_q += r.day_act_q;
        g.cumm_p_q += r.cumm_plan_q; g.pro_q += r.prorata_q; g.cumm_a_q += r.cumm_act_q; g.delta_q += r.delta_cumm_q;
        g.month_v += r.tot_month_plan_v; g.day_p_v += r.day_plan_v; g.day_a_v += r.day_act_v;
        g.cumm_p_v += r.cumm_plan_v; g.pro_v += r.prorata_v; g.cumm_a_v += r.cumm_act_v; g.delta_v += r.delta_cumm_v;
      });

      const mfRows = Object.values(mfMap);
      const valRows = mfRows.filter(g => !g.is_mach);

      const active4M = (DEV_LIST || []).filter(d => {
        const mfName = String(d["Mini Factory"] || "").trim();
        if (!mfName || ["YES", "NO", "UNMAPPED", "UNMAPPED MF"].includes(mfName.toUpperCase())) return false;
        if (STATE.mf !== "ALL" && mfName !== STATE.mf) return false;
        return Boolean(d["Issues"] || d["Action Taken"] || d["4M Category"] || d["Responsible"]);
      });

      function wrapCanvasText(ctx, text, maxW) {
        const words = String(text || "--").split(/\s+/);
        const lines = [];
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

      const cloneSvg = svgEl.cloneNode(true);
      cloneSvg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
      cloneSvg.setAttribute("viewBox", `0 0 ${origW} ${origH}`);
      cloneSvg.setAttribute("width", String(chartBoxW * 4));
      cloneSvg.setAttribute("height", String(chartBoxH * 4));
      cloneSvg.setAttribute("preserveAspectRatio", "xMidYMid meet");
      cloneSvg.style.fontFamily = "Arial, Helvetica, sans-serif";

      let svgMarkup = new XMLSerializer().serializeToString(cloneSvg)
        .replace(/var\(--text-main\)/g, "#0f172a")
        .replace(/var\(--text-muted\)/g, "#334155")
        .replace(/var\(--border\)/g, "#cbd5e1")
        .replace(/var\(--bg-panel\)/g, "#ffffff")
        .replace(/var\(--bg-card\)/g, "#f8fafc");

      const svgBlob = new Blob([svgMarkup], { type: "image/svg+xml;charset=utf-8" });
      const url = URL.createObjectURL(svgBlob);
      const img = new Image();

      img.onload = function () {
        const dpr = 4; // 4x Ultra-HD Output (8000px wide)
        const measureCanvas = document.createElement("canvas");
        const mCtx = measureCanvas.getContext("2d");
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
            rowH
          };
        });

        const tableRowsH = Math.max(mfRows.length, valRows.length) * 30 + 92;
        const m4SectionH = m4LayoutRows.length > 0
          ? (62 + m4LayoutRows.reduce((s, r) => s + r.rowH, 0))
          : 88;

        // Directly place Chart below Header (NO KPI Section!)
        const chartY = 76;
        const tblY = chartY + chartBoxH + 14;
        const H = tblY + tableRowsH + m4SectionH + 24;

        const canvas = document.createElement("canvas");
        canvas.width = W * dpr;
        canvas.height = H * dpr;
        const ctx = canvas.getContext("2d");
        ctx.scale(dpr, dpr);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";

        ctx.fillStyle = "#f1f5f9";
        ctx.fillRect(0, 0, W, H);

        // 1. Header Banner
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

        // 2. High-Res Vector Trend Chart Card
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(24, chartY, chartBoxW, chartBoxH);
        ctx.strokeStyle = "#cbd5e1";
        ctx.strokeRect(24, chartY, chartBoxW, chartBoxH);
        ctx.drawImage(img, 24, chartY, chartBoxW, chartBoxH);

        // 3. Split Quantity (Left) & Value (Right) Executive Summary Tables
        const halfW = (W - 60) / 2;
        const refCummQ = STATE.planMode === "PRORATA" ? prorataQ : cummPlanQ;
        const cummAch = refCummQ > 0 ? (cummActQ / refCummQ * 100).toFixed(1) + "%" : "100%";

        function drawMiniTable(startX, title, bannerColor, headers, rowsData, totalsData) {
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
        const qRows = mfRows.map(g => {
          const ref = (STATE.planMode === "PRORATA" || g.is_mach) ? g.pro_q : g.cumm_p_q;
          const ach = ref > 0 ? (g.cumm_a_q / ref * 100).toFixed(1) + "%" : "100%";
          return [
            g.mf, fmtQty(g.month_q), fmtQty(g.day_p_q), fmtQty(g.day_a_q),
            fmtQty(g.cumm_p_q), fmtQty(g.cumm_a_q), (g.delta_q >= 0 ? "+" : "") + fmtQty(g.delta_q), ach
          ];
        });
        const tDQ = mfRows.reduce((a, b) => a + b.delta_q, 0);
        const qTotals = [
          "TOTAL", fmtQty(monthPlanQ), fmtQty(dayPlanQ), fmtQty(dayActQ),
          fmtQty(cummPlanQ), fmtQty(cummActQ), (tDQ >= 0 ? "+" : "") + fmtQty(tDQ), cummAch
        ];
        drawMiniTable(24, "PART A — QUANTITY SUMMARY (Nos)", "#17365d", qHeaders, qRows, qTotals);

        const vHeaders = ["Mini Factory", "Month Val", "Date Plan", "Date Act", "Cumm Plan", "Cumm Act", "Delta Val", "Ach %"];
        const vRows = valRows.map(g => {
          const ref = STATE.planMode === "PRORATA" ? g.pro_v : g.cumm_p_v;
          const ach = ref > 0 ? (g.cumm_a_v / ref * 100).toFixed(1) + "%" : "100%";
          return [
            g.mf, fmtValShort(g.month_v), fmtValShort(g.day_p_v), fmtValShort(g.day_a_v),
            fmtValShort(g.cumm_p_v), fmtValShort(g.cumm_a_v), (g.delta_v >= 0 ? "+" : "") + fmtValShort(g.delta_v), ach
          ];
        });
        const tMV = valRows.reduce((a, b) => a + b.month_v, 0);
        const tDPV = valRows.reduce((a, b) => a + b.day_p_v, 0);
        const tDAV = valRows.reduce((a, b) => a + b.day_a_v, 0);
        const tCPV = valRows.reduce((a, b) => a + b.cumm_p_v, 0);
        const tCAV = valRows.reduce((a, b) => a + b.cumm_a_v, 0);
        const tDV = valRows.reduce((a, b) => a + b.delta_v, 0);
        const vAch = tCPV > 0 ? (tCAV / tCPV * 100).toFixed(1) + "%" : "100%";
        const vTotals = [
          `TOTAL (${scaleUnitLabel()})`, fmtValShort(tMV), fmtValShort(tDPV), fmtValShort(tDAV),
          fmtValShort(tCPV), fmtValShort(tCAV), (tDV >= 0 ? "+" : "") + fmtValShort(tDV), vAch
        ];
        drawMiniTable(24 + halfW + 12, `PART B — VALUE SUMMARY (${scaleUnitLabel()} — Excl. Machining)`, "#065f46", vHeaders, vRows, vTotals);

        // 4. Mini Factory 4M Deviation Table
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
          { lbl: "Escalation", x: 1765 }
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

    // --------------------------------------------------------------------------
    // TABLE POPOUT ENGINE (WITH QTY / VALUE FILTER & DATE -> MATERIAL DRILL-DOWN)
    // --------------------------------------------------------------------------
    function syncPopoutUnitButtons() {
      const bV = document.getElementById("btn-pop-val");
      const bQ = document.getElementById("btn-pop-qty");
      if (bV) bV.classList.toggle("active", STATE.popoutUnit === "VAL");
      if (bQ) bQ.classList.toggle("active", STATE.popoutUnit === "QTY");
    }

    function setPopoutUnit(u) {
      STATE.popoutUnit = u;
      syncPopoutUnitButtons();
      const ctx = STATE.popoutCtx;
      if (!ctx) return;

      if (ctx.type === "MF") {
        openMFProductPopout(ctx.mfCode, ctx.titleLabel);
      } else if (ctx.type === "DATE_MAT") {
        openDateMaterialPopout(ctx.dateStr);
      } else if (ctx.type === "TABLE") {
        // Map paired Qty/Value tables automatically when toggling inside popout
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
      const selMf = document.getElementById("sel-pop-mf");
      const selLn = document.getElementById("sel-pop-line");
      if (selMf && selMf.options.length <= 1) {
        (DATA.meta.minifactories || []).forEach(mf => {
          const opt = document.createElement("option");
          opt.value = mf;
          opt.textContent = mf;
          selMf.appendChild(opt);
        });
      }
      if (selLn && selLn.options.length <= 1) {
        const lineSet = new Set();
        (DATA.products || []).forEach(p => { if (p.line) lineSet.add(p.line); });
        (DATA.daily_exec?.lines || []).forEach(ln => { if (ln) lineSet.add(ln); });
        Array.from(lineSet).sort().forEach(ln => {
          const opt = document.createElement("option");
          opt.value = ln;
          opt.textContent = ln;
          selLn.appendChild(opt);
        });
      }
      if (selMf) selMf.value = STATE.mf;
      if (selLn) selLn.value = STATE.line;
    }

    function onPopoutScopeFilterChange() {
      const selMf = document.getElementById("sel-pop-mf");
      const selLn = document.getElementById("sel-pop-line");
      if (selMf) {
        STATE.mf = selMf.value;
        const topMf = document.getElementById("sel-mf");
        if (topMf) topMf.value = STATE.mf;
      }
      if (selLn) {
        STATE.line = selLn.value;
        const topLn = document.getElementById("sel-line");
        if (topLn) topLn.value = STATE.line;
      }
      renderAll();
      const ctx = STATE.popoutCtx;
      if (!ctx) return;
      if (ctx.type === "DATE_MAT") openDateMaterialPopout(ctx.dateStr);
      else if (ctx.type === "MF") openMFProductPopout(ctx.mfCode, ctx.titleLabel);
      else if (ctx.type === "TABLE") openTablePopout(ctx.tableId, ctx.title);
    }

    function openTablePopout(tableId, title) {
      const srcTable = document.getElementById(tableId);
      if (!srcTable) return;
      if (tableId === "tbl-exec-qty") STATE.popoutUnit = "QTY";
      else if (tableId === "tbl-exec-val") STATE.popoutUnit = "VAL";
      else STATE.popoutUnit = STATE.deuUnit;
      syncPopoutUnitButtons();
      syncPopoutScopeDropdowns();

      STATE.popoutCtx = { type: "TABLE", tableId, title };
      document.getElementById("popout-win-title").textContent = `${title} — As of ${CAL_MAP[STATE.selectedDate]?.display || STATE.selectedDate}`;
      document.getElementById("inp-popout-search").value = "";

      const clone = srcTable.cloneNode(true);
      clone.id = "tbl-popout-active";
      const body = document.getElementById("popout-win-body");
      body.innerHTML = "";
      body.appendChild(clone);

      document.getElementById("btn-popout-csv").onclick = () => exportTableCSV("tbl-popout-active", title.replace(/\s+/g, "_") + ".csv");
      document.getElementById("modal-popout").classList.add("open");
    }

    function closeTablePopout() {
      document.getElementById("modal-popout").classList.remove("open");
      STATE.popoutCtx = null;
    }

    function normalizeMFShortJS(mfName) {
      const up = String(mfName || "").trim().toUpperCase();
      if (up === "MF1" || up === "M1" || up === "MINI FACTORY 1") return "M1";
      if (up === "MF2" || up === "M2" || up === "MINI FACTORY 2") return "M2";
      if (up === "MF3" || up === "M3" || up === "MINI FACTORY 3") return "M3";
      if (up.includes("MACHINING") || up === "M/C") return "M/C";
      return up;
    }

    function openDateMaterialPopout(dateStr) {
      const targetDate = dateStr || STATE.selectedDate;
      if (!targetDate) return;

      if (!STATE.popoutCtx || STATE.popoutCtx.type !== "DATE_MAT") {
        STATE.popoutUnit = STATE.deuUnit;
      }
      STATE.popoutCtx = { type: "DATE_MAT", dateStr: targetDate };
      syncPopoutUnitButtons();
      syncPopoutScopeDropdowns();

      const isVal = STATE.popoutUnit === "VAL";
      const dispDate = CAL_MAP[targetDate]?.display || targetDate;
      const scopeTags = [];
      if (STATE.mf !== "ALL") scopeTags.push(`MF: ${STATE.mf}`);
      if (STATE.line !== "ALL") scopeTags.push(`Line: ${STATE.line}`);
      const scopeStr = scopeTags.length ? ` | ${scopeTags.join(" • ")}` : " | All MF & Lines";

      document.getElementById("popout-win-title").textContent =
        `Date Drill-Down wrt Material: ${dispDate} (${isVal ? "Value: " + scaleUnitLabel() : "Quantity: Nos"})${scopeStr}`;
      document.getElementById("inp-popout-search").value = "";

      const partDaily = (DATA.daily_exec?.part_daily || []).filter(r =>
        r.date === targetDate && matchesMFAndLine(r.mf, r.line)
      );

      // Sort by planned/actual descending
      partDaily.sort((a, b) => {
        const va = isVal ? Math.max(b.plan_v, b.act_v) : Math.max(b.plan_q, b.act_q);
        const vb = isVal ? Math.max(a.plan_v, a.act_v) : Math.max(a.plan_q, a.act_q);
        return va - vb;
      });

      let totP = 0, totA = 0, totValA = 0;
      let rowsHtml = "";
      partDaily.forEach((r, idx) => {
        const isMach = r.mf === "M/C";
        const useV = isVal && !isMach;
        const pVal = useV ? r.plan_v : r.plan_q;
        const aVal = useV ? r.act_v : r.act_q;
        const diff = aVal - pVal;
        const pva = pVal > 0 ? (aVal / pVal * 100) : (aVal > 0 ? 100 : 0);
        const fmtM = v => useV ? fmtVal(v) : fmtQty(v);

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
      const fmtTot = v => isVal ? fmtVal(v) : fmtQty(v);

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
      body.innerHTML = tblHtml;
      document.getElementById("btn-popout-csv").onclick = () =>
        exportTableCSV("tbl-popout-active", `Date_${targetDate}_Material_Breakdown.csv`);
      document.getElementById("modal-popout").classList.add("open");
    }

    function openMFProductPopout(mfShortCode, titleLabel) {
      if (!STATE.popoutCtx || STATE.popoutCtx.type !== "MF") {
        STATE.popoutUnit = STATE.deuUnit;
      }
      STATE.popoutCtx = { type: "MF", mfCode: mfShortCode, titleLabel };
      syncPopoutUnitButtons();
      syncPopoutScopeDropdowns();

      const snap = computeMetricsForSelectedDate();
      const isMach = mfShortCode === "M/C";
      const isVal = STATE.popoutUnit === "VAL" && !isMach;

      const mfParts = (snap.parts || [])
        .filter(p => normalizeMFShortJS(p.mf) === mfShortCode && (STATE.line === "ALL" || String(p.line || "").toLowerCase() === STATE.line.toLowerCase()))
        .sort((a, b) => (isVal ? (b.cumm_plan_v - a.cumm_plan_v) : (b.cumm_plan_q - a.cumm_plan_q)));

      document.getElementById("popout-win-title").textContent =
        `${titleLabel} — Product-Level Plan vs Actual (${isVal ? "Value: " + scaleUnitLabel() : "Quantity: Nos"}) | As of ${snap.displayDate}`;
      document.getElementById("inp-popout-search").value = "";

      let tMonthQ = 0, tDayP = 0, tDayA = 0, tCumP = 0, tCumA = 0, tCumValA = 0;
      let rowsHtml = "";

      mfParts.forEach((p, idx) => {
        const dp = isVal ? p.day_plan_v : p.day_plan_q;
        const da = isVal ? p.day_act_v : p.day_act_q;
        const cp = isVal ? p.cumm_plan_v : p.cumm_plan_q;
        const ca = isVal ? p.cumm_act_v : p.cumm_act_q;
        const diff = ca - cp;
        const pva = cp > 0 ? (ca / cp * 100) : (ca > 0 ? 100 : 0);
        const fmtM = v => isVal ? fmtVal(v) : fmtQty(v);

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
      const fmtM = v => isVal ? fmtVal(v) : fmtQty(v);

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
      body.innerHTML = tblHtml;
      document.getElementById("btn-popout-csv").onclick = () =>
        exportTableCSV("tbl-popout-active", `${mfShortCode.replace("/", "")}_Product_Breakdown.csv`);
      document.getElementById("modal-popout").classList.add("open");
    }

    function filterPopoutTable() {
      const q = (document.getElementById("inp-popout-search").value || "").trim().toLowerCase();
      const tbl = document.getElementById("tbl-popout-active");
      if (!tbl) return;
      tbl.querySelectorAll("tbody tr").forEach(tr => {
        const txt = tr.innerText.toLowerCase();
        tr.style.display = (!q || txt.includes(q)) ? "" : "none";
      });
    }

    // --------------------------------------------------------------------------
    // DRILL UP & DRILL DOWN NAVIGATION
    // --------------------------------------------------------------------------
    function drillDownAction() {
      if (STATE.activeTab === "rmpm") {
        if (STATE.rmpmSubtab !== "crit") {
          switchRMPMSubtab("crit", document.getElementById("btn-sub-crit"));
        }
        rmpmDrillDown();
        return;
      }
      if (STATE.activeTab === "exec2") {
        const mfs = DATA.meta.minifactories || [];
        if (STATE.mf === "ALL" && mfs.length === 1) {
          STATE.mf = mfs[0];
          document.getElementById("sel-mf").value = mfs[0];
        }
        const partsBtn = document.querySelectorAll(".tab-btn")[1];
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
        document.getElementById("sel-mf").value = "ALL";
      if (document.getElementById("sel-line")) document.getElementById("sel-line").value = "ALL";
      }
      const execBtn = document.querySelectorAll(".tab-btn")[0];
      switchTab("exec2", execBtn);
      renderAll();
    }

    function drillToMiniFactory(mf) {
      document.getElementById("sel-mf").value = mf;
      STATE.mf = mf;
      const partsBtn = document.querySelectorAll(".tab-btn")[1];
      switchTab("parts", partsBtn);
      renderAll();
    }

    // --------------------------------------------------------------------------
    // RMPM SUBTABS & WEEK DRILL UP / DRILL DOWN
    // --------------------------------------------------------------------------
    function switchRMPMSubtab(subId, btn) {
      STATE.rmpmSubtab = subId;
      document.querySelectorAll(".subpane").forEach(p => p.classList.remove("active"));
      document.querySelectorAll(".subtab-btn").forEach(b => b.classList.remove("active"));
      document.getElementById("subpane-rmpm-" + subId).classList.add("active");
      if (btn) btn.classList.add("active");
    }

    function setRMPMWeek(wId) {
      STATE.rmpmWeek = wId;
      renderRMPMSchedule();
    }

    function rmpmDrillDown() {
      const weeks = (DATA.rmpm && DATA.rmpm.weeks) || [];
      if (!weeks.length) return;
      if (STATE.rmpmWeek === "ALL") {
        const cut = DATA.rmpm.cutoff_date || STATE.selectedDate;
        const found = weeks.find(w => (w.dates || []).includes(cut));
        STATE.rmpmWeek = found ? found.id : weeks[0].id;
      } else {
        const idx = weeks.findIndex(w => w.id === STATE.rmpmWeek);
        if (idx >= 0 && idx + 1 < weeks.length) {
          STATE.rmpmWeek = weeks[idx + 1].id;
        }
      }
      renderRMPMSchedule();
    }

    function rmpmDrillUp() {
      STATE.rmpmWeek = "ALL";
      STATE.shExpanded = [];
      if (document.getElementById("inp-sh-search")) document.getElementById("inp-sh-search").value = "";
      STATE.drExpanded = [];
      if (document.getElementById("inp-dr-search")) document.getElementById("inp-dr-search").value = "";
      renderRMPMSchedule();
    }

    // --------------------------------------------------------------------------
    // COLLAPSIBLE PANELS & SORTING
    // --------------------------------------------------------------------------
    function togglePanel(panelId) {
      const pnl = document.getElementById(panelId);
      if (!pnl) return;
      pnl.classList.toggle("collapsed");
      setTimeout(() => drawProductionComboChart(), 50);
    }

    function collapseExpandAllPanels(collapse) {
      document.querySelectorAll(".panel").forEach(p => p.classList.toggle("collapsed", collapse));
      if (!collapse) setTimeout(() => drawProductionComboChart(), 50);
    }

    function setSort(tableKey, col) {
      const s = STATE.sort[tableKey];
      if (s.col === col) {
        s.dir = s.dir === "asc" ? "desc" : "asc";
      } else {
        s.col = col;
        s.dir = "asc";
      }
      renderAll();
    }

    function sortArray(arr, tableKey) {
      const { col, dir } = STATE.sort[tableKey];
      const mult = dir === "asc" ? 1 : -1;
      return [...arr].sort((a, b) => {
        const va = a[col];
        const vb = b[col];
        if (typeof va === "number" && typeof vb === "number") return (va - vb) * mult;
        return String(va || "").localeCompare(String(vb || "")) * mult;
      });
    }

    function sortIcon(tableKey, col) {
      const s = STATE.sort[tableKey];
      if (s.col !== col) return `<span class="sort-ind">⇅</span>`;
      return `<span class="sort-ind" style="color:var(--blue)">${s.dir === "asc" ? "▲" : "▼"}</span>`;
    }

    // --------------------------------------------------------------------------
    // INITIALIZATION & EVENT HANDLERS
    // --------------------------------------------------------------------------
    function initApp() {
      const m = DATA.meta;

      const selMf = document.getElementById("sel-mf");
      (m.minifactories || []).forEach(mf => {
        const opt = document.createElement("option");
        opt.value = mf;
        opt.textContent = mf;
        selMf.appendChild(opt);
      });

      const selLine = document.getElementById("sel-line");
      if (selLine) {
        const lineSet = new Set();
        (DATA.products || []).forEach(p => { if (p.line) lineSet.add(p.line); });
        (DATA.daily_exec?.lines || []).forEach(ln => { if (ln) lineSet.add(ln); });
        (DATA.crm?.lines || []).forEach(ln => { if (ln) lineSet.add(ln); });
        Array.from(lineSet).sort().forEach(ln => {
          const opt = document.createElement("option");
          opt.value = ln;
          opt.textContent = ln;
          selLine.appendChild(opt);
        });
      }

      const selDate = document.getElementById("sel-top-date");
      const calList = m.calendar || [];
      calList.forEach(c => {
        const opt = document.createElement("option");
        opt.value = c.date;
        opt.textContent = `${c.display} (${c.is_working ? 'Working' : 'Holiday/Off'})`;
        selDate.appendChild(opt);
      });
      if (STATE.selectedDate) {
        selDate.value = STATE.selectedDate;
      }

      const selTodayPlanDate = document.getElementById("sel-today-plan-date");
      if (selTodayPlanDate) {
        const planDates = Array.isArray(DATA.meta.plan_dates) && DATA.meta.plan_dates.length
          ? DATA.meta.plan_dates
          : calList.map(c => c.date);
        selTodayPlanDate.innerHTML = "";
        planDates.forEach(d => {
          const opt = document.createElement("option");
          opt.value = d;
          const calInfo = CAL_MAP[d];
          opt.textContent = `${fmtDRDateDMY(d)}${calInfo && !calInfo.is_working ? ' (Off)' : ''}`;
          selTodayPlanDate.appendChild(opt);
        });
        if (STATE.todayPlanDate && planDates.includes(STATE.todayPlanDate)) {
          selTodayPlanDate.value = STATE.todayPlanDate;
        } else if (planDates.length) {
          STATE.todayPlanDate = planDates[planDates.length - 1];
          selTodayPlanDate.value = STATE.todayPlanDate;
        }
      }

      const selRmpSupp = document.getElementById("sel-rmpm-supp");
      if (selRmpSupp && DATA.rmpm && DATA.rmpm.suppliers) {
        DATA.rmpm.suppliers.forEach(s => {
          const opt = document.createElement("option");
          opt.value = s;
          opt.textContent = s;
          selRmpSupp.appendChild(opt);
        });
      }

      const selCrmLine = document.getElementById("sel-crm-line");
      if (selCrmLine && DATA.crm && DATA.crm.lines) {
        DATA.crm.lines.forEach(ln => {
          const opt = document.createElement("option");
          opt.value = ln;
          opt.textContent = ln;
          selCrmLine.appendChild(opt);
        });
      }

      if (DATA.manpower && DATA.manpower.available) {
        const selMpYr = document.getElementById("sel-mp-year");
        (DATA.manpower.years || []).forEach(y => {
          const opt = document.createElement("option");
          opt.value = y;
          opt.textContent = y;
          selMpYr.appendChild(opt);
        });
        if (STATE.mpYear) selMpYr.value = STATE.mpYear;
        populateMPMonthDropdown(STATE.mpMonth);
        const selMpShift = document.getElementById("sel-mp-shift");
        (DATA.manpower.shifts || []).forEach(s => {
          const opt = document.createElement("option");
          opt.value = s;
          opt.textContent = s;
          selMpShift.appendChild(opt);
        });
        const selMpCat = document.getElementById("sel-mp-cat");
        (DATA.manpower.categories || []).forEach(c => {
          const opt = document.createElement("option");
          opt.value = c;
          opt.textContent = c;
          selMpCat.appendChild(opt);
        });
      }

      document.addEventListener("click", e => {
        if (!STATE.redHighlighter) return;
        const tr = e.target.closest("tbody tr");
        if (tr && !e.target.closest("button")) {
          tr.classList.toggle("hl-red-row");
        }
      });

      document.addEventListener("keydown", e => {
        if (e.key === "Escape") {
          const popOpen = document.getElementById("modal-popout")?.classList.contains("open");
          const m4Open = document.getElementById("modal-4m")?.classList.contains("open");
          const teOpen = document.getElementById("modal-today-esc")?.classList.contains("open");
          closeTablePopout();
          close4MModal();
          closeTodayEscModal();
          if (!popOpen && !m4Open && !teOpen) { exitDailyReportPresentMode(); exitShiftReportPresentMode(); }
        }
      });

      window.addEventListener("resize", () => { drawProductionComboChart(); renderDailyExecutiveUpdate(); renderShiftReportTab(); });
      const kBtn = document.getElementById("btn-kpi-toggle");
      if (kBtn) kBtn.textContent = "👁️ Show KPIs";
      renderAll();
    }

    function onTopDateChange(newDate) {
      STATE.selectedDate = newDate;
      renderAll();
    }

    function switchTab(tabId, btn) {
      STATE.activeTab = tabId;
      document.querySelectorAll(".view-pane").forEach(p => p.classList.remove("active"));
      document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
      document.getElementById("view-" + tabId).classList.add("active");
      if (btn) btn.classList.add("active");
      const subBar = document.getElementById("rmpm-inline-subtabs");
      if (subBar) subBar.classList.toggle("visible", tabId === "rmpm");
      setTimeout(() => {
        drawProductionComboChart();
        draw4MSplitChart();
        renderDailyExecutiveUpdate();
        renderManpowerTab();
        renderDailyReportTab();
        renderShiftReportTab();
      }, 30);
    }

    function onFilterChange() {
      STATE.mf = document.getElementById("sel-mf").value;
      STATE.line = document.getElementById("sel-line")?.value || "ALL";
      STATE.targetSrc = document.getElementById("sel-target-src").value;
      STATE.planMode = document.getElementById("sel-plan-mode").value;
      STATE.scale = document.getElementById("sel-scale").value;
      renderAll();
    }

    function setGraphUnit(u) {
      STATE.graphUnit = u;
      document.getElementById("btn-g-val").classList.toggle("active", u === "VAL");
      document.getElementById("btn-g-qty").classList.toggle("active", u === "QTY");
      drawProductionComboChart();
    }

    function setGraphSeries(mode) {
      STATE.graphSeries = mode;
      document.getElementById("btn-ser-both").classList.toggle("active", mode === "BOTH");
      document.getElementById("btn-ser-cumm").classList.toggle("active", mode === "CUMM");
      document.getElementById("btn-ser-daily").classList.toggle("active", mode === "DAILY");
      drawProductionComboChart();
    }

    function setPartStatusFilter(flt, btn) {
      STATE.partFilter = flt;
      document.querySelectorAll("#view-parts .panel-tools .btn-xs").forEach(b => {
        if (b.id && b.id.startsWith("flt-")) b.classList.remove("active");
      });
      if (btn) btn.classList.add("active");
      renderAll();
    }

    function toggleRedHighlighter() {
      STATE.redHighlighter = !STATE.redHighlighter;
      document.getElementById("btn-hl").classList.toggle("active-hl", STATE.redHighlighter);
    }

    function toggleTheme() {
      document.body.classList.toggle("light-mode");
      const isLight = document.body.classList.contains("light-mode");
      document.getElementById("btn-theme").textContent = isLight ? "🌙 Dark" : "☀️ White";
      drawProductionComboChart();
    }

    function resetFilters() {
      document.getElementById("sel-mf").value = "ALL";
      document.getElementById("sel-plan-mode").value = "BOTH";
      document.getElementById("sel-scale").value = "M";
      document.getElementById("inp-qty-search").value = "";
      document.getElementById("inp-part-search").value = "";
      STATE.mf = "ALL";
      STATE.planMode = "BOTH";
      STATE.scale = "M";
      STATE.partFilter = "DAY_ACT";
      document.querySelectorAll("#view-parts .panel-tools .btn-xs").forEach(b => {
        if (b.id && b.id.startsWith("flt-")) b.classList.toggle("active", b.id === "flt-day-act");
      });
      STATE.graphSeries = "BOTH";
      STATE.rmpmWeek = "ALL";
      setGraphSeries("BOTH");
      if (DATA.meta.default_ref_date) {
        STATE.selectedDate = DATA.meta.default_ref_date;
        document.getElementById("sel-top-date").value = STATE.selectedDate;
      }
      renderAll();
    }

    function renderAll() {
      const snap = computeMetricsForSelectedDate();
      const tzInfo = DATA.meta.tz_info || {};
      const tzTag = tzInfo.used_time_shift
        ? ` | SAP DE→IST (${tzInfo.shift_day_start || "07:30"} Shift Day, ${tzInfo.tz_source || "TZ_Config"}, ${tzInfo.shifted_rows || 0} shifted)`
        : ` | Posting Date Mode (Add Entered on/at in MB51 for IST Shift Day)`;
      document.getElementById("hdr-sub-meta").textContent =
        `Selected Date: ${snap.displayDate} | Working Days: ${snap.elapsedWorkDays}/${snap.totWorkDays} (${snap.prorataPct}%) | Rem: ${snap.remainingWorkDays}d${tzTag}`;

      const filteredParts = snap.parts.filter(r => matchesMFAndLine(r.mf, r.line));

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
      renderDailyReportTab();
      renderShiftReportTab();
    }

    // --------------------------------------------------------------------------
    // SMART SNAPSHOT DISPATCHER & DAILY EXECUTIVE UPDATE RENDERER
    // --------------------------------------------------------------------------
    let CALLOUT_NOTES = [];
    try {
      const savedCO = JSON.parse(localStorage.getItem("EXEC2_CALLOUT_NOTES") || "[]");
      if (Array.isArray(savedCO)) CALLOUT_NOTES = savedCO;
    } catch (e) {}

    function toggleCalloutDrawer() {
      const dr = document.getElementById("callout-drawer");
      if (!dr) return;
      dr.classList.toggle("open");
      renderCalloutList();
    }

    function addDashboardCallout() {
      const sec = document.getElementById("co-section")?.value || "General";
      const txt = (document.getElementById("co-text")?.value || "").trim();
      if (!txt) return;
      CALLOUT_NOTES.unshift({
        id: "CO_" + Date.now(),
        section: sec,
        mf: STATE.mf,
        line: STATE.line,
        date: STATE.selectedDate || "",
        text: txt
      });
      document.getElementById("co-text").value = "";
      try { localStorage.setItem("EXEC2_CALLOUT_NOTES", JSON.stringify(CALLOUT_NOTES)); } catch (e) {}
      renderCalloutList();
    }

    function removeDashboardCallout(id) {
      CALLOUT_NOTES = CALLOUT_NOTES.filter(x => x.id !== id);
      try { localStorage.setItem("EXEC2_CALLOUT_NOTES", JSON.stringify(CALLOUT_NOTES)); } catch (e) {}
      renderCalloutList();
    }

    const CALLOUT_LABELS = {
      "chart-deu-plant": "1A. Plant Cumulative Graph",
      "chart-deu-plant-daily": "1B. Plant Daily Graph",
      "chart-deu-week": "2. Week-Wise Rollover Gantt",
      "chart-deu-mf-M1": "3A. MF1 (M1) Graph",
      "chart-deu-mf-M2": "3B. MF2 (M2) Graph",
      "chart-deu-mf-M3": "3C. MF3 (M3) Graph",
      "chart-deu-mf-MC": "3D. Machining (M/C) Graph"
    };

    function renderCalloutList() {
      const cntEl = document.getElementById("callout-badge-cnt");
      const listEl = document.getElementById("callout-items-list");
      if (cntEl) cntEl.textContent = String(CALLOUT_NOTES.length);

      // Clear & populate hooked callout banners directly inside each graph card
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

    function setPlantChartMode(mode) {
      STATE.plantChartMode = mode;
      document.getElementById("btn-plant-mode-cumm")?.classList.toggle("active", mode === "CUMM");
      document.getElementById("btn-plant-mode-daily")?.classList.toggle("active", mode === "DAILY");
      const tEl = document.getElementById("deu-plant-chart-title");
      if (tEl) {
        tEl.textContent = mode === "CUMM"
          ? "Plant Level — Cumulative Plan, Actual & Delta"
          : "Plant Level — Date-Wise Plan vs Actual";
      }
      renderDailyExecutiveUpdate();
    }

    function downloadActiveSnapshot() {
      if (STATE.activeTab === "daily-exec") {
        downloadDailyExecSnapshotImage();
      } else {
        downloadMDSnapshotImage();
      }
    }

    function setDEUUnit(u) {
      STATE.deuUnit = u;
      document.getElementById("btn-deu-val").classList.toggle("active", u === "VAL");
      document.getElementById("btn-deu-qty").classList.toggle("active", u === "QTY");
      renderDailyExecutiveUpdate();
    }

    function setCRMSyncMode(mode) {
      STATE.crmSyncMode = mode;
      document.getElementById("btn-crm-sync-orig")?.classList.toggle("active", mode === "ORIGINAL");
      document.getElementById("btn-crm-sync-prod")?.classList.toggle("active", mode === "PROD_SYNC");
      renderDailyExecutiveUpdate();
    }

    function setDEUViewMode(mode) {
      STATE.deuViewMode = mode;
      document.getElementById("btn-deu-both").classList.toggle("active", mode === "BOTH");
      document.getElementById("btn-deu-graph").classList.toggle("active", mode === "GRAPH");
      document.getElementById("btn-deu-table").classList.toggle("active", mode === "TABLE");

      const showG = mode === "BOTH" || mode === "GRAPH";
      const showT = mode === "BOTH" || mode === "TABLE";
      document.querySelectorAll("#view-daily-exec .deu-g-sec").forEach(el => {
        el.style.display = showG ? "block" : "none";
        if (el.classList.contains("deu-mf-chart-area")) {
          el.style.height = mode === "GRAPH" ? "265px" : "195px";
        } else {
          el.style.height = mode === "GRAPH" ? "310px" : "225px";
        }
      });
      document.querySelectorAll("#view-daily-exec .deu-t-sec").forEach(el => {
        el.style.display = showT ? "block" : "none";
        el.style.maxHeight = mode === "TABLE" ? "340px" : "195px";
      });
      if (showG) {
        setTimeout(() => renderDailyExecutiveUpdate(), 30);
      }
    }

    function drawPlantCummDeltaSVG(boxId, rows, fmtFn) {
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

      const maxVal = Math.max(1, ...series.map(x => Math.max(x.cPlan, x.cAct))) * 1.18;
      const minVal = Math.min(0, ...series.map(x => x.delta)) * 1.18;
      const nice = computeNiceAxis(maxVal - minVal, 4);
      const yTop = minVal < 0 ? nice.axisMax + minVal : nice.axisMax;
      const yBot = minVal < 0 ? minVal : 0;
      const span = Math.max(1, yTop - yBot);
      const toY = v => padT + plotH - ((v - yBot) / span) * plotH;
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

      for (let i = 0; i <= 4; i++) {
        const tv = yBot + (span * i / 4);
        const yy = toY(tv);
        svg += `<line x1="${padL}" y1="${yy}" x2="${w - padR}" y2="${yy}" stroke="var(--border)" stroke-dasharray="2,2"/>`;
        svg += `<text x="${padL - 6}" y="${yy + 3}" text-anchor="end" fill="var(--text-main)" font-size="${fAxis}" font-weight="700">${fmtAxisTick(tv)}</text>`;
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

        // Place Plan, Actual AND Delta labels cleanly without colliding
        if (i % lblStep === 0 || i === series.length - 1) {
          const actAbove = ya <= yp;
          let yLblPlan = actAbove ? (yp + 12) : (yp - 6);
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

    function drawGroupedBarSVG(boxId, categories, planArr, actArr, fmtFn, compact = false, rawDates = []) {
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

      const rawMax = Math.max(1, ...planArr, ...actArr) * 1.22;
      const nice = computeNiceAxis(rawMax, 4);
      const maxV = nice.axisMax;

      const grpW = plotW / categories.length;
      const barW = Math.min(22, Math.max(5, (grpW * 0.74) / 2));

      let svg = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" shape-rendering="geometricPrecision" text-rendering="geometricPrecision">`;
      svg += `
        <rect x="${padL}" y="4" width="${fLegend}" height="${fLegend}" fill="#17365d" rx="2"/>
        <text x="${padL + fLegend + 5}" y="${4 + fLegend - 1}" fill="var(--text-main)" font-size="${fLegend}" font-weight="700">Plan (P)</text>
        <rect x="${padL + fLegend + 76}" y="4" width="${fLegend}" height="${fLegend}" fill="#38bdf8" rx="2"/>
        <text x="${padL + fLegend + 82 + fLegend}" y="${4 + fLegend - 1}" fill="var(--text-main)" font-size="${fLegend}" font-weight="700">Actual (A)</text>
      `;

      for (let i = 0; i <= 4; i++) {
        const y = padT + plotH - (plotH * i / 4);
        const tickV = maxV * i / 4;
        svg += `<line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="var(--border)" stroke-dasharray="2,2"/>`;
        svg += `<text x="${padL - 6}" y="${y + fAxis * 0.35}" text-anchor="end" fill="var(--text-main)" font-size="${fAxis}" font-weight="700">${fmtAxisTick(tickV)}</text>`;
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

    // --------------------------------------------------------------------------
    // WEEK-WISE GANTT CHART (Base Plan + Rollover Qty in Distinct Amber Color vs Actual)
    // --------------------------------------------------------------------------
    function drawWeeklyRolloverGanttSVG(boxId, rows, isVal, divUnit, fmtFn) {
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

      const rawMax = Math.max(1, ...vals.map(v => Math.max(v.plan, v.act))) * 1.18;
      const nice = computeNiceAxis(rawMax, 4);
      const maxX = nice.axisMax;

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

      for (let i = 0; i <= 4; i++) {
        const x = padL + (plotW * i / 4);
        const tickV = maxX * i / 4;
        svg += `<line x1="${x}" y1="${padT}" x2="${x}" y2="${padT + plotH}" stroke="var(--border)" stroke-dasharray="2,2"/>`;
        svg += `<text x="${x}" y="${padT + plotH + fAx + 3}" text-anchor="middle" fill="var(--text-main)" font-size="${fAx}" font-weight="700">${fmtAxisTick(tickV)}</text>`;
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

    function setDEUPeriodMode(mode) {
      STATE.deuPeriodMode = mode === "L7D" ? "L7D" : "MTD";
      document.getElementById("btn-deu-win-mtd")?.classList.toggle("active", STATE.deuPeriodMode === "MTD");
      document.getElementById("btn-deu-win-l7d")?.classList.toggle("active", STATE.deuPeriodMode === "L7D");
      renderDailyExecutiveUpdate();
    }

    function openL7DPopout() {
      const deu = DATA.daily_exec;
      if (!deu) return;
      const selDate = STATE.selectedDate || deu.cutoff_date || "";
      const allDatesSorted = Array.from(new Set(
        (deu.part_daily || [])
          .filter(r => (!selDate || r.date <= selDate) && matchesMFAndLine(r.mf, r.line))
          .map(r => r.date)
      )).sort();
      const l7Dates = allDatesSorted.slice(-7);
      const l7Set = new Set(l7Dates);
      const dispRange = l7Dates.length
        ? `${CAL_MAP[l7Dates[0]]?.short_date || l7Dates[0]} – ${CAL_MAP[l7Dates[l7Dates.length - 1]]?.short_date || l7Dates[l7Dates.length - 1]}`
        : "Last 7 Days";

      const isVal = STATE.deuUnit === "VAL";
      const fmtM = v => isVal ? fmtVal(v) : fmtQty(v);
      const mfOrder = ["M1", "M2", "M3", "M/C"];
      const mfLabels = { "M1": "MF1 (M1)", "M2": "MF2 (M2)", "M3": "MF3 (M3)", "M/C": "Machining (M/C)" };

      const agg = {};
      mfOrder.forEach(m => { agg[m] = { mf: m, pq: 0, aq: 0, pv: 0, av: 0 }; });

      (deu.part_daily || []).forEach(r => {
        if (!l7Set.has(r.date) || !matchesMFAndLine(r.mf, r.line)) return;
        if (!agg[r.mf]) agg[r.mf] = { mf: r.mf, pq: 0, aq: 0, pv: 0, av: 0 };
        agg[r.mf].pq += r.plan_q;
        agg[r.mf].aq += r.act_q;
        agg[r.mf].pv += r.plan_v;
        agg[r.mf].av += r.act_v;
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
        return `
          <tr>
            <td style="font-weight:800">${escHtml(mfLabels[m] || m)}</td>
            <td class="num" style="color:var(--blue);font-weight:700">${fmtM(pVal)}${isVal && m === "M/C" ? " Nos" : ""}</td>
            <td class="num" style="color:var(--green);font-weight:800">${fmtM(aVal)}${isVal && m === "M/C" ? " Nos" : ""}</td>
            <td class="num" style="color:${diff >= 0 ? 'var(--green)' : 'var(--red)'};font-weight:800">${diff >= 0 ? '+' : ''}${fmtM(diff)}</td>
            <td class="num"><span class="pill ${pva >= 95 ? 'green' : (pva >= 80 ? 'amber' : 'red')}">${pva.toFixed(1)}%</span></td>
          </tr>
        `;
      }).join("");

      const totDiff = tA - tP;
      const totPva = tP > 0 ? (tA / tP * 100) : 0;

      document.getElementById("popout-win-title").textContent =
        `Last 7 Days (L7D) Cumulation (${dispRange}) — ${isVal ? "Value (" + scaleUnitLabel() + ")" : "Quantity (Nos)"}`;
      document.getElementById("inp-popout-search").value = "";
      document.getElementById("popout-win-body").innerHTML = `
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
      document.getElementById("btn-popout-csv").onclick = () =>
        exportTableCSV("tbl-popout-active", `Last_7_Days_L7D_${selDate || "Report"}.csv`);
      document.getElementById("modal-popout").classList.add("open");
    }

    function renderDailyExecutiveUpdate() {
      const deu = DATA.daily_exec;
      if (!deu) return;

      renderCalloutList();

      const isVal = STATE.deuUnit === "VAL";
      const fmtMetric = v => isVal ? fmtVal(v) : fmtQty(v);
      const divUnit = !isVal ? 1 : (STATE.scale === "M" ? 1e6 : (STATE.scale === "CR" ? 1e7 : (STATE.scale === "L" ? 1e5 : 1)));
      const fmtChartLbl = v => isVal ? Number(v).toFixed(1) : fmtQty(v);
      const selDate = STATE.selectedDate || deu.cutoff_date || "";

      let filteredPartDaily = (deu.part_daily || []).filter(r =>
        (!selDate || r.date <= selDate) && matchesMFAndLine(r.mf, r.line)
      );
      if (STATE.deuPeriodMode === "L7D") {
        const uniqD = Array.from(new Set(filteredPartDaily.map(r => r.date))).sort();
        const l7Set = new Set(uniqD.slice(-7));
        filteredPartDaily = filteredPartDaily.filter(r => l7Set.has(r.date));
      }

      // ---------------- 1. PLANT LEVEL (CUMULATIVE PLAN VS ACTUAL & DELTA) ----------------
      const plantMap = {};
      filteredPartDaily.forEach(r => {
        if (!plantMap[r.date]) {
          plantMap[r.date] = { date: r.date, short: r.short, plan_q: 0, act_q: 0, plan_v: 0, act_v: 0 };
        }
        plantMap[r.date].plan_q += r.plan_q;
        plantMap[r.date].act_q += r.act_q;
        plantMap[r.date].plan_v += r.plan_v;
        plantMap[r.date].act_v += r.act_v;
      });
      const pRows = Object.values(plantMap).sort((a, b) => a.date.localeCompare(b.date));

      const tbP = document.getElementById("tb-deu-plant");
      const tfP = document.getElementById("tf-deu-plant");
      if (tbP && tfP) {
        tbP.innerHTML = "";
        let totP = 0, totA = 0;
        pRows.forEach(r => {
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
          pRows.map(r => ({
            date: r.date,
            short: r.short,
            plan: (isVal ? r.plan_v : r.plan_q) / divUnit,
            act: (isVal ? r.act_v : r.act_q) / divUnit
          })),
          fmtChartLbl
        );
        drawGroupedBarSVG(
          "chart-deu-plant-daily",
          pRows.map(r => r.short),
          pRows.map(r => (isVal ? r.plan_v : r.plan_q) / divUnit),
          pRows.map(r => (isVal ? r.act_v : r.act_q) / divUnit),
          fmtChartLbl,
          false,
          pRows.map(r => r.date)
        );
      }

      // ---------------- 2. WEEK-WISE CRM ROLLOVER GANTT (ORIGINAL vs PROD-SYNCED CAPPED ROLLOVER) ----------------
      const wkParts = (deu.week_parts || []).filter(r => matchesMFAndLine(r.mf, r.line));
      const wkAggMap = {};
      wkParts.forEach(r => {
        if (!wkAggMap[r.week_no]) {
          wkAggMap[r.week_no] = {
            week_no: r.week_no, label: r.label, range: r.range,
            base_q: 0, rollover_q: 0, plan_q: 0, act_q: 0,
            base_v: 0, rollover_v: 0, plan_v: 0, act_v: 0
          };
        }
        const g = wkAggMap[r.week_no];
        g.base_q += r.base_q;
        g.rollover_q += r.rollover_q;
        g.plan_q += r.plan_q;
        g.act_q += r.act_q;
        g.base_v += r.base_v;
        g.rollover_v += r.rollover_v;
        g.plan_v += r.plan_v;
        g.act_v += r.act_v;
      });
      let wRows = Object.values(wkAggMap).sort((a, b) => a.week_no - b.week_no);

      if (STATE.crmSyncMode === "PROD_SYNC" && wRows.length > 0) {
        // Compute Production Plan & Actual by Calendar Week
        const prodWkMap = {};
        const lastDateOfWeek = {};
        (DATA.meta.calendar || []).forEach(c => {
          const wNo = Number(c.week_no || 1);
          if (!lastDateOfWeek[wNo] || c.date > lastDateOfWeek[wNo]) {
            lastDateOfWeek[wNo] = c.date;
          }
        });

        (deu.part_daily || []).forEach(r => {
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
        // A week is "at end of week" if wNo < activeWkNo OR (wNo === activeWkNo && selDate >= lastDateOfWeek[wNo])
        const lastCompletedWkNo = (selDate && lastDateOfWeek[activeWkNo] && selDate >= lastDateOfWeek[activeWkNo])
          ? activeWkNo
          : Math.max(0, activeWkNo - 1);

        // Original monthly ceiling (Total = 902.0 mINR)
        const monthCapQ = wRows.reduce((s, r) => s + r.base_q, 0);
        const monthCapV = wRows.reduce((s, r) => s + r.base_v, 0);

        wRows = wRows.map(r => ({ ...r }));

        let carryQ = 0;
        let carryV = 0;
        for (let i = 0; i < wRows.length; i++) {
          const r = wRows[i];
          const wNo = Number(r.week_no);
          if (wNo <= lastCompletedWkNo) {
            // End-of-week completed: Base Plan becomes Production Plan for that week (e.g. 233.2)
            const pWk = prodWkMap[wNo] || { plan_q: r.base_q, plan_v: r.base_v, act_q: r.act_q, act_v: r.act_v };
            r.base_q = pWk.plan_q;
            r.base_v = pWk.plan_v;
            r.rollover_q = carryQ;
            r.rollover_v = carryV;
            r.plan_q = r.base_q + r.rollover_q;
            r.plan_v = r.base_v + r.rollover_v;
            r.act_q = pWk.act_q;
            r.act_v = pWk.act_v;
            // Rollover delta (Corrected Plan - Actual = 233.2 - 192.4 = 40.8) into next week
            carryQ = Math.max(0, r.plan_q - r.act_q);
            carryV = Math.max(0, r.plan_v - r.act_v);
          } else if (wNo === lastCompletedWkNo + 1) {
            // Next week keeps its original Base Plan (225.5) + adds Rollover (40.8) = 266.3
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
            // Subsequent weeks remain same as original weekly plan (225.5) until final week balances total
            r.rollover_q = 0;
            r.rollover_v = 0;
            r.plan_q = r.base_q;
            r.plan_v = r.base_v;
            r.act_q = 0;
            r.act_v = 0;
          }
        }

        // Balance final week(s) backwards so overall monthly plan equals original monthly plan (902.0)
        let sumAdjQ = wRows.reduce((s, r) => s + r.plan_q, 0);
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

        let sumAdjV = wRows.reduce((s, r) => s + r.plan_v, 0);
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
        wRows.forEach(r => {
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

      // ---------------- 3. SEPARATE DATE-WISE GRAPH FOR EVERY MINI FACTORY ----------------
      const mfDefs = [
        { code: "M1", domId: "M1", forceQty: false },
        { code: "M2", domId: "M2", forceQty: false },
        { code: "M3", domId: "M3", forceQty: false },
        { code: "M/C", domId: "MC", forceQty: true }
      ];

      mfDefs.forEach(md => {
        const useVal = isVal && !md.forceQty;
        const mfDiv = !useVal ? 1 : divUnit;
        const fmtMf = v => useVal ? fmtVal(v) : fmtQty(v);
        const fmtMfBar = v => useVal ? Number(v).toFixed(1) : fmtQty(v);

        const mfDateMap = {};
        filteredPartDaily
          .filter(x => x.mf === md.code)
          .forEach(x => {
            if (!mfDateMap[x.date]) {
              mfDateMap[x.date] = { date: x.date, short: x.short, plan_q: 0, act_q: 0, plan_v: 0, act_v: 0 };
            }
            mfDateMap[x.date].plan_q += x.plan_q;
            mfDateMap[x.date].act_q += x.act_q;
            mfDateMap[x.date].plan_v += x.plan_v;
            mfDateMap[x.date].act_v += x.act_v;
          });
        const rows = Object.values(mfDateMap).sort((a, b) => a.date.localeCompare(b.date));

        const tb = document.getElementById("tb-deu-mf-" + md.domId);
        const tf = document.getElementById("tf-deu-mf-" + md.domId);
        const badge = document.getElementById("badge-deu-" + md.domId);

        let totP = 0, totA = 0;
        if (tb && tf) {
          tb.innerHTML = "";
          rows.forEach(r => {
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
          rows.map(r => r.short),
          rows.map(r => (useVal ? r.plan_v : r.plan_q) / mfDiv),
          rows.map(r => (useVal ? r.act_v : r.act_q) / mfDiv),
          fmtMfBar,
          true,
          rows.map(r => r.date)
        );
      });

      // ---------------- 4. DEVIATIONS TABLE (NO GRAPH — IDENTICAL TO ATTACHMENT) ----------------
      const snap = computeMetricsForSelectedDate();
      const filteredParts = snap.parts.filter(r => matchesMFAndLine(r.mf, r.line));
      const mfMap = {};
      filteredParts.forEach(r => {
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
        mfSummaryList.forEach(g => {
          // Keep MiniFactory-level strictly separate from Product-level delta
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
                <button class="btn-log" onclick="openNew4MModal('${mfKey}', 'MF', '${g.mf.replace(/'/g, "\\'")}', 'ALL', 'Mini Factory Summary')">+ Add 4M</button>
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
                <td style="white-space:nowrap">${escHtml(dev["Target Date"] || "--")}</td>
                <td class="center">${recBadge}</td>
                <td class="center">${escVal}</td>
                <td class="center" style="white-space:nowrap">
                  <button class="btn-edit" onclick="openEdit4MModal('${escHtml(dev.Entry_ID)}')">Edit</button>
                  <button class="btn-log" onclick="openNew4MModal('${mfKey}', 'MF', '${g.mf.replace(/'/g, "\\'")}', 'ALL', 'Mini Factory Summary')">+4M</button>
                </td>
              `;
              tb4m.appendChild(tr);
            });
          }
        });
      }

      // Populate Separate Product-Level Top 8 by Date Delta Value table
      const tbProdD = document.getElementById("tb-deu-prod-delta");
      if (tbProdD) {
        const top8Prod = [...filteredParts]
          .sort((a, b) => a.delta_day_v - b.delta_day_v || a.delta_day_q - b.delta_day_q)
          .slice(0, 8);
        tbProdD.innerHTML = top8Prod.map(p => {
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
              <td class="center"><button class="btn-log" onclick="openNew4MModal('${p.key.replace(/'/g, "\'")}', 'PART', '${p.mf.replace(/'/g, "\'")}', '${p.part.replace(/'/g, "\'")}', '${p.name.replace(/'/g, "\'")}')">+4M</button></td>
            </tr>
          `;
        }).join("");
      }
    }

    // --------------------------------------------------------------------------
    // 4x ULTRA-HD SNAPSHOT FOR DAILY EXECUTIVE UPDATE VIEW
    // - Crisp, large, executive-grade MD PNG:
    //   1) Converts SVG directly to high-DPI canvas/image without double-shrinking
    //   2) Uses generous canvas dimensions, crisp bold typography, clear legends,
    //      and clean spacing on every chart, 4M table, and callout note
    // --------------------------------------------------------------------------
    function downloadDailyExecSnapshotImage() {
      const snap = computeMetricsForSelectedDate();
      const filteredParts = snap.parts.filter(r => matchesMFAndLine(r.mf, r.line));

      const prevMode = STATE.deuViewMode;
      if (prevMode === "TABLE") {
        setDEUViewMode("BOTH");
      }

      const W = 2400;
      const halfW = (W - 72) / 2;

      // Render each SVG at native aspect ratio scaled cleanly for crisp MD readability
      function svgToHighResImage(selector, cardInnerW, cardInnerH) {
        return new Promise(resolve => {
          const el = document.querySelector("#" + selector + " svg");
          if (!el) return resolve(null);
          const vbAttr = (el.getAttribute("viewBox") || "").trim().split(/[\s,]+/);
          const vbW = vbAttr.length === 4 ? Number(vbAttr[2]) : 0;
          const vbH = vbAttr.length === 4 ? Number(vbAttr[3]) : 0;
          const origW = vbW || Number(el.getAttribute("width")) || el.clientWidth || cardInnerW;
          const origH = vbH || Number(el.getAttribute("height")) || el.clientHeight || cardInnerH;

          const scaleFactor = 3.5;
          const outPxW = Math.max(800, Math.round(origW * scaleFactor));
          const outPxH = Math.max(300, Math.round(origH * scaleFactor));

          const clone = el.cloneNode(true);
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

          let markup = new XMLSerializer().serializeToString(clone)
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
        { id: "chart-deu-mf-MC", title: "3D. MACHINING (M/C) — DATE-WISE PLAN vs ACTUAL (NOS)", color: "#d97706" }
      ];

      Promise.all(cardSpecs.map(c => svgToHighResImage(c.id, halfW - 24, 340))).then(imgEntries => {
        if (prevMode === "TABLE") setDEUViewMode("TABLE");

        const mfDeltaMap = {};
        filteredParts.forEach(r => {
          if (!mfDeltaMap[r.mf]) mfDeltaMap[r.mf] = { mf: r.mf, is_mach: r.is_machining, dq: 0, cq: 0, cv: 0 };
          mfDeltaMap[r.mf].dq += r.delta_day_q;
          mfDeltaMap[r.mf].cq += r.delta_cumm_q;
          mfDeltaMap[r.mf].cv += r.delta_cumm_v;
        });

        function wrapTxt(ctx, text, maxW) {
          const words = String(text || "--").split(/\s+/);
          const lines = [];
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
        const mCtx = mCanvas.getContext("2d");
        mCtx.font = "15px Segoe UI, Arial, sans-serif";

        const m4Rows = [];
        Object.values(mfDeltaMap).forEach(g => {
          const devs = DEV_LIST.filter(d => d["Mini Factory"] === g.mf);
          if (!devs.length) {
            m4Rows.push({
              mf: g.mf, dq: (g.dq >= 0 ? "+" : "") + fmtQty(g.dq),
              cq: (g.cq >= 0 ? "+" : "") + fmtQty(g.cq),
              cv: g.is_mach ? "--" : ((g.cv >= 0 ? "+" : "") + fmtVal(g.cv)),
              cat: "--", iss: ["--"], act: ["--"], resp: "--", tgt: "--", rec: "--", esc: "--", rowH: 38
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
                rec: d["Recoverable"] || "--", esc: d["Escalation"] || "None", rowH: rH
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

        // Generous layout heights so every chart is big, airy, and crystal clear
        const hdrH = 78;
        const r1Y = hdrH + 18;
        const plantPairH = 780; // Two tall stacked plant charts (1A + 1B)
        const ganttH = plantPairH;  // Tall Week-Wise Gantt matching left stack height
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
        const ctx = canvas.getContext("2d");
        ctx.scale(dpr, dpr);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";

        ctx.fillStyle = "#f1f5f9";
        ctx.fillRect(0, 0, W, H);

        // Top MD Header Banner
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

        // Helper to draw a chart card with crisp title banner, aspect-fitted chart image, and hooked callout strip
        function drawChartCard(x, y, cw, ch, spec, entry) {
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
            // Fit SVG cleanly into body box while preserving aspect ratio (no squishing)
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

        // Row 1 Left: Stacked Plant Cumulative (1A) & Plant Daily (1B) | Right: Week-Wise Gantt (2)
        const subCardH = Math.floor((plantPairH - 12) / 2);
        drawChartCard(28, r1Y, halfW, subCardH, cardSpecs[0], imgEntries[0]);
        drawChartCard(28, r1Y + subCardH + 12, halfW, subCardH, cardSpecs[1], imgEntries[1]);
        drawChartCard(28 + halfW + 16, r1Y, halfW, ganttH, cardSpecs[2], imgEntries[2]);

        // Row 2: Mini Factory Section Banner + 2x2 Charts
        ctx.fillStyle = "#17365d";
        ctx.fillRect(28, bannerY, W - 56, 34);
        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 16px Segoe UI, Arial, sans-serif";
        ctx.fillText(`3. MINI FACTORY DATE-WISE PLAN vs ACTUAL  [${mfBannerLabel} • ${lineBannerLabel}]`, 42, bannerY + 23);

        drawChartCard(28, mfRow1Y, halfW, mfCardH, cardSpecs[3], imgEntries[3]);
        drawChartCard(28 + halfW + 16, mfRow1Y, halfW, mfCardH, cardSpecs[4], imgEntries[4]);
        drawChartCard(28, mfRow2Y, halfW, mfCardH, cardSpecs[5], imgEntries[5]);
        drawChartCard(28 + halfW + 16, mfRow2Y, halfW, mfCardH, cardSpecs[6], imgEntries[6]);

        // Row 3: 4M Deviation Table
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
          { lbl: "Escalation", x: 2205 }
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
          row.iss.forEach((ln, li) => ctx.fillText(ln, cols[5].x + 10, y4 + 23 + li * 20));
          row.act.forEach((ln, li) => ctx.fillText(ln, cols[6].x + 10, y4 + 23 + li * 20));
          ctx.fillText(row.resp, cols[7].x + 10, y4 + 24);
          ctx.fillText(row.tgt, cols[8].x + 10, y4 + 24);
          ctx.font = "bold 14.5px Segoe UI, Arial, sans-serif";
          ctx.fillStyle = row.rec === "No" ? "#dc2626" : "#059669";
          ctx.fillText(row.rec, cols[9].x + 10, y4 + 24);
          ctx.fillStyle = (row.esc && row.esc !== "None" && row.esc !== "--") ? "#dc2626" : "#475569";
          ctx.fillText(row.esc, cols[10].x + 10, y4 + 24);

          y4 += row.rowH;
        });

        // Row 4: Callouts Block (When User Has Added Callouts)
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

    // --------------------------------------------------------------------------
    // TAB 7: MANPOWER PLANNING, ATTENDANCE & ABSENTEEISM RENDERER
    // --------------------------------------------------------------------------
    function populateMPMonthDropdown(preferredMonth) {
      const mp = DATA.manpower;
      const selMo = document.getElementById("sel-mp-month");
      const selYr = document.getElementById("sel-mp-year");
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

    function sortedUniqueMonths(dateList, yrFilter) {
      const s = new Set();
      (dateList || []).forEach(d => {
        if (!d.month) return;
        if (!yrFilter || yrFilter === "ALL" || d.year === yrFilter) s.add(d.month);
      });
      return Array.from(s).sort();
    }

    function formatYMDisplay(ym) {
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

    function setMPGraphVisible(vis) {
      STATE.mpGraphVisible = Boolean(vis);
      document.getElementById("btn-mp-graph-show").classList.toggle("active", STATE.mpGraphVisible);
      document.getElementById("btn-mp-graph-hide").classList.toggle("active", !STATE.mpGraphVisible);
      const body = document.getElementById("mp-cumm-graph-body");
      if (body) body.style.display = STATE.mpGraphVisible ? "block" : "none";
      if (STATE.mpGraphVisible) setTimeout(() => renderManpowerTab(), 30);
    }

    function setMPDisplayMode(mode) {
      STATE.mpDisplay = mode;
      document.getElementById("btn-mp-both").classList.toggle("active", mode === "BOTH");
      document.getElementById("btn-mp-cnt").classList.toggle("active", mode === "CNT");
      document.getElementById("btn-mp-pct").classList.toggle("active", mode === "PCT");
      renderManpowerTab();
    }

    function setMPWatchlistMode(mode, btn) {
      STATE.mpWatchlist = mode;
      document.getElementById("btn-mp-wl-chronic").classList.toggle("active", mode === "CHRONIC");
      document.getElementById("btn-mp-wl-all").classList.toggle("active", mode === "ALL");
      renderManpowerTab();
    }

    function fmtMPMetric(cnt, sched) {
      const pct = sched > 0 ? (cnt / sched * 100).toFixed(1) + "%" : "0.0%";
      if (STATE.mpDisplay === "CNT") return `${fmtQty(cnt)}`;
      if (STATE.mpDisplay === "PCT") return `${pct}`;
      return `${fmtQty(cnt)} (${pct})`;
    }

    function renderManpowerTab() {
      const mp = DATA.manpower;
      const tbMf = document.getElementById("tb-mp-mf-summary");
      const tfMf = document.getElementById("tf-mp-mf-summary");
      const fourGrid = document.getElementById("mp-four-mf-shift-grid");
      const tbWl = document.getElementById("tb-mp-watchlist");
      if (!tbMf || !tfMf || !fourGrid || !tbWl) return;

      if (!mp || !mp.available || !mp.records || mp.records.length === 0) {
        tbMf.innerHTML = `<tr><td colspan="14" class="center" style="padding:20px;color:var(--text-muted)">
          No attendance files found in <strong>${escHtml(mp?.folder_path || "Input\\Manpower Data")}</strong>. Place the 4 folders (MF1, MF2, MF3, Machining) with their files and refresh.
        </td></tr>`;
        tfMf.innerHTML = "";
        fourGrid.innerHTML = "";
        tbWl.innerHTML = "";
        return;
      }

      const yrF = document.getElementById("sel-mp-year")?.value || "ALL";
      const moF = document.getElementById("sel-mp-month")?.value || "ALL";
      const shiftF = document.getElementById("sel-mp-shift")?.value || "ALL";
      const catF = document.getElementById("sel-mp-cat")?.value || "ALL";
      const qSearch = (document.getElementById("inp-mp-search")?.value || "").trim().toLowerCase();

      const scopedDates = (mp.dates || []).filter(d => {
        if (yrF !== "ALL" && d.year !== yrF) return false;
        if (moF !== "ALL" && d.month !== moF) return false;
        if (STATE.selectedDate && d.date > STATE.selectedDate) return false;
        return true;
      });
      const validDateSet = new Set(scopedDates.map(d => d.date));
      const selDateInScope = validDateSet.has(STATE.selectedDate)
        ? STATE.selectedDate
        : (scopedDates.length ? scopedDates[scopedDates.length - 1].date : "");
      const dispSelDate = CAL_MAP[selDateInScope]?.display || selDateInScope || "--";

      // Working days count from Calendar.xlsx up to selDateInScope
      let elapsedWorkD = 0;
      const calList = DATA.meta.calendar || [];
      calList.forEach(c => {
        if (!validDateSet.has(c.date)) return;
        if (c.is_working) elapsedWorkD++;
      });
      if (elapsedWorkD <= 0) elapsedWorkD = scopedDates.length || 1;
      const isSelWorking = CAL_MAP[selDateInScope] ? Number(CAL_MAP[selDateInScope].is_working || 0) : 1;

      const moNumKey = moF && moF.includes("-") ? ("M_" + moF.split("-")[1]) : "";
      const moReqMap = (mp.requirements_by_month && (mp.requirements_by_month[moF] || mp.requirements_by_month[moNumKey])) || {};

      // Total working days in selected month & remaining working days after selDateInScope
      let totalMonthWorkD = 0;
      let remMonthWorkD = 0;
      calList.forEach(c => {
        if (!c.date || !c.is_working) return;
        if (moF !== "ALL" && !c.date.startsWith(moF)) return;
        totalMonthWorkD++;
        if (selDateInScope && c.date > selDateInScope) remMonthWorkD++;
      });
      if (totalMonthWorkD <= 0) totalMonthWorkD = (mp.working_days_by_month && mp.working_days_by_month[moF]) || 27;

      const recs = mp.records.filter(r => {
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

      const mfAgg = {};
      const unitShiftAgg = {};
      const dateMap = {};
      const dowMap = {};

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
          c_pres: 0, c_abs: 0, c_leave: 0
        };
        unitShiftAgg[u] = {};
      });

      recs.forEach(r => {
        if (r.status === "OFF") return;
        const u = r.unit;
        if (!mfAgg[u]) {
          const dailyReq = Number(moReqMap[u] || 0);
          mfAgg[u] = {
            unit: u, daily_req: dailyReq,
            d_roaster_plan: 0, d_pres: 0, d_abs: 0, d_leave: 0,
            c_crm_plan: dailyReq * elapsedWorkD,
            month_crm_plan: dailyReq * totalMonthWorkD,
            c_roaster_plan: 0, c_pres: 0, c_abs: 0, c_leave: 0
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

      const totalDailyReq = Object.values(mfAgg).reduce((s, g) => s + g.daily_req, 0);
      Object.values(dateMap).forEach(d => {
        const wFlag = CAL_MAP[d.date] ? Number(CAL_MAP[d.date].is_working || 0) : 1;
        d.plan = wFlag ? totalDailyReq : 0;
      });
      Object.values(dowMap).forEach(dw => {
        dw.plan = totalDailyReq;
      });

      // 1. Render MiniFactory-Only Summary Table (No CRM Plan column, Corrected Cumm Delta, % Abs, % Leave, % Combined, Asking Rate)
      tbMf.innerHTML = "";
      let tDailyReq = 0, tDRP = 0, tDP = 0, tDA = 0, tDL = 0;
      let tCCP = 0, tCRP = 0, tCP = 0, tCA = 0, tCL = 0, tMonthCRM = 0;

      const mfList = Object.values(mfAgg);
      mfList.forEach(g => {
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

      // Update Manpower KPI Cards
      document.getElementById("mp-kpi-day-lbl").textContent = dispSelDate;
      document.getElementById("mp-kpi-day-pres").textContent = `${fmtQty(tDP)} / ${fmtQty(Math.round(tDailyReq))} Present`;
      document.getElementById("mp-kpi-day-loss").textContent = `Abs: ${fmtQty(tDA)} • Leave: ${fmtQty(tDL)}`;
      document.getElementById("mp-kpi-cumm-att-pill").textContent = `${tAttPct.toFixed(1)}% Att.`;
      document.getElementById("mp-kpi-cumm-pres").textContent = `${fmtQty(tCP)} Present`;
      document.getElementById("mp-kpi-cumm-plan").textContent = `${fmtQty(tCCP)} CRM Plan`;
      document.getElementById("mp-kpi-leave-pct").textContent = `${tLvPct.toFixed(1)}%`;
      document.getElementById("mp-kpi-leave").textContent = fmtMPMetric(tCL, tCRP);
      document.getElementById("mp-kpi-abs-pct").textContent = `${tAbsPct.toFixed(1)}%`;
      document.getElementById("mp-kpi-abs").textContent = fmtMPMetric(tCA, tCRP);
      document.getElementById("mp-kpi-loss-pct").textContent = `${tCombPct.toFixed(1)}% Loss`;
      document.getElementById("mp-kpi-cumm-delta").textContent = `${tCDelta >= 0 ? "+" : ""}${fmtQty(tCDelta)}`;

      const sortedRisks = [...mfList].sort((a, b) => {
        const la = a.c_roaster_plan > 0 ? ((a.c_leave + a.c_abs) / a.c_roaster_plan) : 0;
        const lb = b.c_roaster_plan > 0 ? ((b.c_leave + b.c_abs) / b.c_roaster_plan) : 0;
        return lb - la;
      });
      if (sortedRisks.length > 0) {
        const topR = sortedRisks[0];
        const topLp = topR.c_roaster_plan > 0 ? ((topR.c_leave + topR.c_abs) / topR.c_roaster_plan * 100).toFixed(1) : "0.0";
        document.getElementById("mp-kpi-top-risk").textContent = topR.unit;
        document.getElementById("mp-kpi-top-risk-sub").textContent = `${topLp}% Loss`;
      }

      // 2. Render 4 Separate MiniFactory Shift-Wise Reports
      fourGrid.innerHTML = "";
      const mfColors = {"MF1": "#1d4ed8", "MF2": "#059669", "MF3": "#7c3aed", "Machining": "#d97706"};
      activeUnits.forEach(u => {
        const shDict = unitShiftAgg[u] || {};
        const shRows = Object.values(shDict).sort((a, b) => a.shift.localeCompare(b.shift));
        const bCol = mfColors[u] || "#17365d";

        let rowsHtml = "";
        shRows.forEach(sr => {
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

      // 3A. Cumulative Plan, Cumulative Actual & Delta Trend Chart
      const trendList = Object.values(dateMap).sort((a, b) => a.date.localeCompare(b.date));
      const trBox = document.getElementById("chart-mp-trend");
      if (trBox && STATE.mpGraphVisible && trBox.clientWidth > 60) {
        if (!trendList.length) {
          trBox.innerHTML = `<div style="padding:18px;color:var(--text-muted)">No manpower trend data for selected filters.</div>`;
        } else {
          let runPlan = 0, runAct = 0;
          const cumSeries = trendList.map(d => {
            runPlan += d.plan;
            runAct += d.pres;
            return { short: d.short, cumPlan: runPlan, cumAct: runAct, delta: runAct - runPlan };
          });

          const w = trBox.clientWidth - 8;
          const h = trBox.clientHeight - 8;
          const padL = 52, padR = 16, padT = 24, padB = 32;
          const plotW = Math.max(80, w - padL - padR);
          const plotH = Math.max(50, h - padT - padB);

          const maxY = Math.max(10, ...cumSeries.map(x => Math.max(x.cumPlan, x.cumAct))) * 1.15;
          const minY = Math.min(0, ...cumSeries.map(x => x.delta)) * 1.15;
          const nice = computeNiceAxis(maxY - minY, 4);
          const yTopVal = minY < 0 ? nice.axisMax + minY : nice.axisMax;
          const yBotVal = minY < 0 ? minY : 0;
          const spanY = Math.max(1, yTopVal - yBotVal);

          const toY = v => padT + plotH - ((v - yBotVal) / spanY) * plotH;
          const stepX = plotW / cumSeries.length;

          let svg = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" shape-rendering="geometricPrecision">`;
          svg += `
            <line x1="${padL}" y1="9" x2="${padL + 18}" y2="9" stroke="#17365d" stroke-width="2.5"/><text x="${padL + 22}" y="13" fill="var(--text-main)" font-size="10" font-weight="700">Cumm. Plan</text>
            <line x1="${padL + 98}" y1="9" x2="${padL + 116}" y2="9" stroke="#059669" stroke-width="2.5"/><text x="${padL + 120}" y="13" fill="var(--text-main)" font-size="10" font-weight="700">Cumm. Actual</text>
            <line x1="${padL + 205}" y1="9" x2="${padL + 223}" y2="9" stroke="#ea580c" stroke-width="2.2" stroke-dasharray="4,2"/><text x="${padL + 227}" y="13" fill="var(--text-main)" font-size="10" font-weight="700">Delta (Act - Plan)</text>
          `;

          for (let i = 0; i <= 4; i++) {
            const tv = yBotVal + (spanY * i / 4);
            const yy = toY(tv);
            svg += `<line x1="${padL}" y1="${yy}" x2="${w - padR}" y2="${yy}" stroke="var(--border)" stroke-dasharray="2,2"/>`;
            svg += `<text x="${padL - 5}" y="${yy + 3}" text-anchor="end" fill="var(--text-main)" font-size="9.5" font-weight="700">${fmtAxisTick(tv)}</text>`;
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

      // 3B. Shift-Wise Vulnerability & Day-of-Week Breakdown
      const patBox = document.getElementById("chart-mp-pattern");
      if (patBox && STATE.mpGraphVisible) {
        const shiftAgg = {};
        activeUnits.forEach(u => {
          Object.values(unitShiftAgg[u] || {}).forEach(sr => {
            if (!shiftAgg[sr.shift]) shiftAgg[sr.shift] = { shift: sr.shift, plan: 0, pres: 0, leave: 0, abs: 0 };
            shiftAgg[sr.shift].plan += sr.c_roaster;
            shiftAgg[sr.shift].pres += sr.c_pres;
            shiftAgg[sr.shift].leave += sr.c_leave;
            shiftAgg[sr.shift].abs += sr.c_abs;
          });
        });
        const shList = Object.values(shiftAgg).sort((a, b) => (b.leave + b.abs) / Math.max(1, b.plan) - (a.leave + a.abs) / Math.max(1, a.plan));
        const dowList = Object.values(dowMap).map(d => ({
          ...d,
          lossPct: d.plan > 0 ? ((d.leave + d.abs) / d.plan * 100) : 0,
        })).sort((a, b) => b.lossPct - a.lossPct);

        let patHtml = `<div style="font-weight:800;font-size:10.5px;margin-bottom:6px;color:var(--blue);">Shift-Wise Plan vs Present &amp; Loss %</div>`;
        shList.forEach(s => {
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
        dowList.forEach(d => {
          patHtml += `<span class="pill ${d.lossPct > 10 ? 'red' : 'blue'}" style="padding:3px 8px;font-size:9.5px;">${escHtml(d.weekday)}: ${d.lossPct.toFixed(1)}% Loss (${d.abs} Abs)</span>`;
        });
        patHtml += `</div>`;
        patBox.innerHTML = patHtml;
      }

      // 4. Chronic Absenteeism Watchlist
      const allEmps = (mp.employees || []).filter(e => {
        if (STATE.mf !== "ALL" && normalizeMFShortJS(e.unit) !== normalizeMFShortJS(STATE.mf) && e.unit !== STATE.mf) return false;
        if (shiftF !== "ALL" && e.primary_shift !== shiftF) return false;
        if (catF !== "ALL" && e.category !== catF) return false;
        if (STATE.mpWatchlist === "CHRONIC" && !e.is_chronic) return false;
        if (qSearch && !`${e.unit} ${e.emp_no} ${e.name} ${e.category} ${e.primary_shift}`.toLowerCase().includes(qSearch)) return false;
        return true;
      });

      const chronicTotalCount = (mp.employees || []).filter(e => e.is_chronic && (STATE.mf === "ALL" || normalizeMFShortJS(e.unit) === normalizeMFShortJS(STATE.mf) || e.unit === STATE.mf)).length;
      document.getElementById("mp-kpi-chronic-cnt").textContent = `${chronicTotalCount} Flagged`;

      tbWl.innerHTML = "";
      if (allEmps.length === 0) {
        tbWl.innerHTML = `<tr><td colspan="12" class="center" style="padding:18px;color:var(--text-muted)">
          ${STATE.mpWatchlist === "CHRONIC" ? "No employees with >= 3 consecutive or >= 3 total unplanned absences." : "No employees match the selected filters."}
        </td></tr>`;
      } else {
        allEmps.forEach(e => {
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
              <td><input type="text" class="search-inp" style="width:140px;" placeholder="Enter HR Call / Reason..." /></td>
              <td><input type="text" class="search-inp" style="width:140px;" placeholder="Supervisor Action..." /></td>
            </tr>
          `;
        });
      }
    }

    // --------------------------------------------------------------------------
    // TAB 5: CRM WEEKLY ROLLOVER PLAN RENDERER
    // --------------------------------------------------------------------------
    function renderCRMTab() {
      const crm = DATA.crm;
      const th = document.getElementById("th-crm-rollover");
      const tb = document.getElementById("tb-crm-rollover");
      const tf = document.getElementById("tf-crm-rollover");
      if (!th || !tb || !tf) return;

      if (!crm || !crm.available || !crm.rows || crm.rows.length === 0) {
        th.innerHTML = "";
        tb.innerHTML = `<tr><td colspan="12" class="center" style="padding:20px;color:var(--text-muted)">CRM.xlsx not found in Input folder or no CB rows detected.</td></tr>`;
        tf.innerHTML = "";
        return;
      }

      const weeks = crm.weeks || [];
      const lineF = document.getElementById("sel-crm-line")?.value || "ALL";
      const q = (document.getElementById("inp-crm-search")?.value || "").trim().toLowerCase();

      const rows = crm.rows.filter(r => {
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
      weeks.forEach(w => {
        const wNo = w.week_no;
        if (wNo === 1) {
          hdrHtml += `<th class="num" title="${w.range}">WK01 Plan (CB)</th><th class="num">WK01 Act</th><th class="num">WK01 Delta</th>`;
        } else {
          hdrHtml += `<th class="num" title="${w.range}">WK0${wNo} Base</th><th class="num">WK0${wNo} Carry</th><th class="num" style="color:var(--blue)">WK0${wNo} Adj Plan</th><th class="num">WK0${wNo} Act</th><th class="num">WK0${wNo} Delta</th>`;
        }
      });
      hdrHtml += `<th class="num">Total Base</th><th class="num" style="color:var(--blue)">Total Adj Plan</th><th class="num">Actual TD</th><th class="num">Adj Plan Val</th></tr>`;
      th.innerHTML = hdrHtml;

      tb.innerHTML = "";
      let tBase = 0, tAdj = 0, tAct = 0, tVal = 0;

      rows.forEach(r => {
        tBase += r.tot_base;
        tAdj += r.tot_adj;
        tAct += r.tot_act;
        tVal += r.tot_adj_val;

        let trHtml = `<tr>
          <td style="font-weight:700">${escHtml(r.line)}</td>
          <td>${escHtml(r.mf)}</td>
          <td style="font-weight:800;color:var(--blue)">${escHtml(r.part)}</td>
          <td>${escHtml(r.desc)}</td>`;

        weeks.forEach(w => {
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

      const extraCols = weeks.reduce((acc, w) => acc + (w.week_no === 1 ? 3 : 5), 0);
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

    // --------------------------------------------------------------------------
    // KPI RIBBON
    // --------------------------------------------------------------------------
    function renderKPIs(snap, rows) {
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

      document.getElementById("kpi-sel-date-pill").textContent = snap.displayDate;
      document.getElementById("kpi-day-plan-qty").textContent = fmtQty(dayPlanQ) + " Nos";
      document.getElementById("kpi-day-plan-val").textContent = fmtVal(dayPlanV);

      document.getElementById("kpi-day-ach-pill").textContent = dayAch.toFixed(1) + "% Date Ach";
      document.getElementById("kpi-day-act-qty").textContent = fmtQty(dayActQ) + " Nos";
      document.getElementById("kpi-day-act-val").textContent = fmtVal(dayActV);

      document.getElementById("kpi-cumm-plan-qty").textContent = fmtQty(cummPlanQ) + " Nos";
      document.getElementById("kpi-cumm-plan-val").textContent = fmtVal(cummPlanV);

      document.getElementById("kpi-cumm-ach-pill").textContent = cummAch.toFixed(1) + "% Cumm Ach";
      document.getElementById("kpi-cumm-act-qty").textContent = fmtQty(cummActQ) + " Nos";
      document.getElementById("kpi-cumm-act-val").textContent = fmtVal(cummActV);

      document.getElementById("kpi-prorata-pill").textContent = snap.prorataPct + "% Elapsed";
      document.getElementById("kpi-prorata-qty").textContent = fmtQty(prorataQ) + " Nos";
      document.getElementById("kpi-month-plan-qty").textContent = fmtQty(monthPlanQ) + " Nos";

      document.getElementById("kpi-rates-qty").textContent = `${fmtQty(curRateQ)} / ${fmtQty(askRateQ)} Nos/d`;
      document.getElementById("kpi-rates-val").textContent = `${fmtVal(curRateV)} / ${fmtVal(askRateV)} /d`;
    }

    // --------------------------------------------------------------------------
    // PRODUCTION CHART:
    //   - Soft Light Pastel Sky-Teal Bar (#99f6e4 / #0d9488) matching theme
    //   - Axis Ticks strictly rounded to end in 0 or 5!
    // --------------------------------------------------------------------------
    function drawProductionComboChart(snapOpt, partsOpt) {
      const box = document.getElementById("chart-prod-combo");
      if (!box || box.clientWidth < 80) return;

      const snap = snapOpt || computeMetricsForSelectedDate();
      const isVal = STATE.graphUnit === "VAL";
      const parts = (partsOpt || snap.parts.filter(r => matchesMFAndLine(r.mf, r.line)))
        .filter(r => !isVal || !r.is_machining);

      const seriesMode = STATE.graphSeries;
      const showCumm = seriesMode === "BOTH" || seriesMode === "CUMM";
      const showDaily = seriesMode === "BOTH" || seriesMode === "DAILY";
      const planCurveMode = document.getElementById("sel-graph-plan")?.value || "DEMAND_PRORATA";

      const validPartSet = new Set(parts.map(p => p.part));
      const machPartSet = new Set(parts.filter(p => p.is_machining).map(p => p.part));
      const priceLookup = {};
      parts.forEach(p => { priceLookup[p.part] = p.unit_price; });

      const totalMonthDemand = parts.reduce((acc, r) => acc + (isVal ? r.tot_month_plan_v : r.tot_month_plan_q), 0);
      const totWorkDays = Math.max(1, snap.totWorkDays);
      const straightDailyPlan = totalMonthDemand / totWorkDays;

      const daySchedPlanMap = {};
      const dayActMap = {};
      (DATA.daily_events || []).forEach(ev => {
        if (!validPartSet.has(ev.part)) return;
        const mult = isVal ? (priceLookup[ev.part] || 0) : 1;
        const rawP = STATE.targetSrc === "CRM" ? (ev.crm_plan_q || 0) : (STATE.targetSrc === "SHEET" ? (ev.sheet_plan_q || 0) : (ev.plan_q || 0));
        if (!machPartSet.has(ev.part)) {
          daySchedPlanMap[ev.date] = (daySchedPlanMap[ev.date] || 0) + rawP * mult;
        }
        dayActMap[ev.date] = (dayActMap[ev.date] || 0) + ev.act_q * mult;
      });

      const machMonthTotal = parts
        .filter(p => p.is_machining)
        .reduce((acc, r) => acc + (isVal ? r.tot_month_plan_v : r.tot_month_plan_q), 0);
      const machDailyAvg = machMonthTotal / totWorkDays;

      const cal = DATA.meta.calendar || [];
      if (!cal.length) {
        box.innerHTML = `<div style="padding:20px;color:var(--text-muted)">No calendar data available.</div>`;
        return;
      }

      let cumPlan = 0;
      let cumAct = 0;

      const days = cal.map(c => {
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
          cum_act: isElapsed ? cumAct : null
        };
      });

      const targetAsOfSel = days.find(d => d.date === snap.selDate)?.cum_plan || cumPlan;
      const actualAsOfSel = cumAct;

      const w = box.clientWidth - 12;
      const h = box.clientHeight - 12;
      const padL = 62, padR = 58, padT = 38, padB = 56;
      const plotW = Math.max(120, w - padL - padR);
      const plotH = Math.max(80, h - padT - padB);

      // Scale raw max into display units (e.g., mINR / Lakhs / Nos) so axis ticks round cleanly to 0 or 5!
      const divUnit = !isVal ? 1 : (STATE.scale === "M" ? 1e6 : (STATE.scale === "CR" ? 1e7 : (STATE.scale === "L" ? 1e5 : 1)));

      const rawMaxCumDisp = Math.max(1, ...days.map(d => Math.max(d.cum_plan, d.cum_act || 0) / divUnit)) * 1.1;
      const rawMaxDailyDisp = Math.max(1, (straightDailyPlan / divUnit) * 1.35, ...days.map(d => (d.day_act / divUnit) * 1.2));

      const niceCum = computeNiceAxis(rawMaxCumDisp, 5);
      const niceDaily = computeNiceAxis(rawMaxDailyDisp, 5);

      const leftAxisDispMax = showCumm ? niceCum.axisMax : niceDaily.axisMax;
      const rightAxisDispMax = showDaily ? niceDaily.axisMax : niceCum.axisMax;

      const leftAxisRawMax = leftAxisDispMax * divUnit;
      const rightAxisRawMax = rightAxisDispMax * divUnit;

      const fmtLabel = v => isVal ? fmtValShort(v) : fmtQty(v);
      const stepX = plotW / days.length;
      const barW = Math.min(20, Math.max(6, stepX * 0.56));

      let svg = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`;

      // Gridlines + Left & Right Y-Axis Ticks (Strictly ending in 0 or 5)
      for (let i = 0; i <= 5; i++) {
        const y = padT + plotH - (plotH * i / 5);
        const vL = leftAxisDispMax * i / 5;
        const vR = rightAxisDispMax * i / 5;
        svg += `<line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="var(--border)" stroke-dasharray="2,2"/>`;
        svg += `<text x="${padL - 6}" y="${y + 3}" text-anchor="end" fill="var(--text-muted)" font-size="9.5" font-weight="600">${fmtAxisTick(vL)}</text>`;
        if (showDaily) {
          svg += `<text x="${w - padR + 6}" y="${y + 3}" text-anchor="start" fill="var(--text-muted)" font-size="9.5" font-weight="600">${fmtAxisTick(vR)}</text>`;
        }
      }

      // Top-Left Mini Comparison Bar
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

      // Top Center Callout Box
      const callW = 230;
      const callX = padL + (plotW / 2) - (callW / 2);
      const callValStr = isVal ? `${fmtValShort(straightDailyPlan)} ${scaleUnitLabel()}/day` : `${fmtQty(straightDailyPlan)} Nos/day`;
      svg += `
        <rect x="${callX}" y="4" width="${callW}" height="28" fill="var(--bg-card)" stroke="#ea580c" stroke-width="1.2" rx="3"/>
        <text x="${callX + callW / 2}" y="16" text-anchor="middle" fill="#dc2626" font-size="10" font-weight="800">Daily Plan (Straight Line)</text>
        <text x="${callX + callW / 2}" y="28" text-anchor="middle" fill="#dc2626" font-size="10.5" font-weight="900">${callValStr}</text>
      `;

      // 1. DAILY SECTION: Soft Light Pastel Sky-Blue Bars (#bfdbfe / #60a5fa) + Straight-Line Daily Plan
      if (showDaily) {
        const dailyAxisRawMax = showCumm ? rightAxisRawMax : leftAxisRawMax;
        days.forEach((d, idx) => {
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
        days.forEach((d, idx) => {
          const cx = padL + idx * stepX + stepX / 2;
          svg += `<circle cx="${cx}" cy="${yStraight}" r="2.6" fill="#ea580c">
            <title>${d.display_date} | Daily Plan: ${isVal ? fmtVal(straightDailyPlan) : fmtQty(straightDailyPlan)}</title>
          </circle>`;
        });
      }

      // X-Axis Date Labels
      days.forEach((d, idx) => {
        const cx = padL + idx * stepX + stepX / 2;
        const isSel = d.date === snap.selDate;
        svg += `<text x="${cx}" y="${padT + plotH + 12}" text-anchor="end" transform="rotate(-38 ${cx} ${padT + plotH + 12})" fill="${isSel ? '#2563eb' : 'var(--text-muted)'}" font-size="9" font-weight="${isSel ? '900' : '600'}" style="cursor:pointer" onclick="selectDateFromChart('${d.date}')">${d.short_date}</text>`;
      });

      // 2. CUMULATIVE SECTION: Cumulative Plan (Line) & Cumulative Actual (Line)
      if (showCumm) {
        const planPts = days.map((d, idx) => {
          const cx = padL + idx * stepX + stepX / 2;
          const py = padT + plotH - Math.min(plotH, (d.cum_plan / leftAxisRawMax) * plotH);
          return { x: cx, y: py, val: d.cum_plan, disp: d.display_date, date: d.date };
        });

        svg += `<polyline fill="none" stroke="#17365d" stroke-width="2.5" points="${planPts.map(p => `${p.x},${p.y}`).join(" ")}"/>`;
        planPts.forEach(p => {
          svg += `<circle cx="${p.x}" cy="${p.y}" r="3.4" fill="#facc15" stroke="#17365d" stroke-width="1.4" style="cursor:pointer" onclick="selectDateFromChart('${p.date}')">
            <title>${p.disp} | Cumm. Plan: ${isVal ? fmtVal(p.val) : fmtQty(p.val)}</title>
          </circle>`;
          if (days.length <= 32 && p.val > 0) {
            svg += `<text x="${p.x}" y="${Math.max(padT + 9, p.y - 7)}" text-anchor="middle" fill="var(--text-main)" font-size="8.5" font-weight="700">${fmtLabel(p.val)}</text>`;
          }
        });

        const actPts = days
          .map((d, idx) => {
            if (!d.is_elapsed || d.cum_act === null) return null;
            const cx = padL + idx * stepX + stepX / 2;
            const py = padT + plotH - Math.min(plotH, (d.cum_act / leftAxisRawMax) * plotH);
            return { x: cx, y: py, val: d.cum_act, disp: d.display_date, date: d.date };
          })
          .filter(Boolean);

        if (actPts.length > 0) {
          svg += `<polyline fill="none" stroke="#2563eb" stroke-width="2.8" points="${actPts.map(p => `${p.x},${p.y}`).join(" ")}"/>`;
          actPts.forEach(p => {
            svg += `<circle cx="${p.x}" cy="${p.y}" r="3.6" fill="#ffffff" stroke="#2563eb" stroke-width="1.8" style="cursor:pointer" onclick="selectDateFromChart('${p.date}')">
              <title>${p.disp} | Cumm. Actual: ${isVal ? fmtVal(p.val) : fmtQty(p.val)}</title>
            </circle>`;
            if (p.val > 0) {
              svg += `<text x="${p.x}" y="${Math.min(padT + plotH - 4, p.y + 13)}" text-anchor="middle" fill="#2563eb" font-size="8.5" font-weight="900">${fmtLabel(p.val)}</text>`;
            }
          });
        }
      }

      // Legend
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

    function selectDateFromChart(dateStr) {
      const sel = document.getElementById("sel-top-date");
      if (sel) sel.value = dateStr;
      STATE.selectedDate = dateStr;
      renderAll();
    }

    // --------------------------------------------------------------------------
    // TAB 1: QUANTITY HALF, VALUE HALF & MULTI-4M STRIP
    // --------------------------------------------------------------------------
    function renderExecIIHalves(snap, filteredParts) {
      const q = (document.getElementById("inp-qty-search")?.value || "").trim().toLowerCase();
      const showProrata = STATE.planMode === "BOTH" || STATE.planMode === "PRORATA";
      const map = {};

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
            ask_rate_q: 0, ask_rate_v: 0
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

      const baseList = Object.values(map).map(g => {
        const refQ = (STATE.planMode === "PRORATA" || g.is_machining) ? g.prorata_q : g.cumm_plan_q;
        const refV = (STATE.planMode === "PRORATA" || g.is_machining) ? g.prorata_v : g.cumm_plan_v;
        g.ach_q_pct = refQ > 0 ? (g.cumm_act_q / refQ * 100) : (g.cumm_act_q > 0 ? 100 : 0);
        g.ach_v_pct = refV > 0 ? (g.cumm_act_v / refV * 100) : (g.cumm_act_v > 0 ? 100 : 0);
        return g;
      });

      // LEFT HALF: QUANTITY
      const qtyRows = sortArray(baseList, "qty");
      document.getElementById("th-exec-qty").innerHTML = `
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

      const tbQty = document.getElementById("tb-exec-qty");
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
          <td><span class="clickable-cell" onclick="drillToMiniFactory('${g.mf.replace(/'/g, "\\'")}')">${g.mf}</span></td>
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
      document.getElementById("tf-exec-qty").innerHTML = `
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

      // RIGHT HALF: VALUE (EXCLUDING MACHINING)
      const valListNoMach = baseList.filter(g => !g.is_machining);
      const valRows = sortArray(valListNoMach, "val");

      document.getElementById("th-exec-val").innerHTML = `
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

      const tbVal = document.getElementById("tb-exec-val");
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
          <td><span class="clickable-cell" onclick="drillToMiniFactory('${g.mf.replace(/'/g, "\\'")}')">${g.mf}</span></td>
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
      document.getElementById("tf-exec-val").innerHTML = `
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

      // MULTI-4M & ESCALATION SUMMARY STRIP
      const tb4mStrip = document.getElementById("tb-exec-4m-strip");
      tb4mStrip.innerHTML = "";

      qtyRows.forEach(g => {
        // Keep MiniFactory-level strictly separate from Product-level delta
        const mfDevs = DEV_LIST.filter(d =>
          d["Mini Factory"] === g.mf &&
          (!d["Product Number"] || d["Product Number"] === "ALL" || d["Level"] === "MF")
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
              <button class="btn-log" onclick="openNew4MModal('${mfKey}', 'MF', '${g.mf.replace(/'/g, "\\'")}', 'ALL', 'Mini Factory Summary')">+ Add 4M</button>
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
              <td style="white-space:nowrap">${escHtml(dev["Target Date"] || "--")}</td>
              <td class="center">${recBadge}</td>
              <td class="center">${escVal}</td>
              <td class="center" style="white-space:nowrap">
                <button class="btn-edit" onclick="openEdit4MModal('${escHtml(dev.Entry_ID)}')">Edit</button>
                <button class="btn-log" onclick="openNew4MModal('${mfKey}', 'MF', '${g.mf.replace(/'/g, "\\'")}', 'ALL', 'Mini Factory Summary')">+4M</button>
              </td>
            `;
            tb4mStrip.appendChild(tr);
          });
        }
      });
    }

    // --------------------------------------------------------------------------
    // TAB 2: PRODUCT-WISE DAY & CUMULATIVE PLAN VS ACTUAL
    // --------------------------------------------------------------------------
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
      { id: "dev_notes", label: "4M Issues & Action Plan" }
    ];

    function togglePartsColPicker(ev) {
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

    function togglePartColVis(colId, isChecked) {
      STATE.partsCols[colId] = Boolean(isChecked);
      renderAll();
    }

    document.addEventListener("click", e => {
      const menu = document.getElementById("parts-col-picker-menu");
      if (menu && menu.style.display === "block" && !menu.contains(e.target) && e.target.id !== "btn-parts-col-picker") {
        menu.style.display = "none";
      }
    });

    function onPartDeltaSortChange(val) {
      const [col, dir] = String(val || "delta_day_v:desc").split(":");
      if (col && dir) {
        STATE.sort.parts = { col, dir };
        renderAll();
      }
    }

    function onPartTopNChange(val) {
      STATE.partTopN = val || "ALL";
      renderAll();
    }

    function matches4MStatusFilter(dev) {
      const f = STATE.m4StatusFilter || "OPEN";
      if (f === "ALL") return true;
      const st = String(dev?.["Status"] || "Open").trim().toLowerCase();
      if (f === "CLOSED") return st === "closed";
      return st !== "closed";
    }

    function set4MStatusFilter(mode) {
      STATE.m4StatusFilter = mode || "OPEN";
      const s1 = document.getElementById("sel-deu-4m-status");
      const s2 = document.getElementById("sel-exec2-4m-status");
      const s3 = document.getElementById("sel-dr-4m-status");
      if (s1) s1.value = STATE.m4StatusFilter;
      if (s2) s2.value = STATE.m4StatusFilter;
      if (s3) s3.value = STATE.m4StatusFilter;
      renderAll();
    }

    function isOpen4MStatus(d) {
      const st = String(d?.["Status"] || "Open").trim().toLowerCase();
      return st !== "closed";
    }

    function norm4MDateISO(rawVal) {
      const s = String(rawVal || "").trim();
      if (!s || s === "--" || s.toLowerCase() === "nan" || s.toLowerCase() === "none") return "";
      const mIso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
      if (mIso) {
        return `${mIso[1]}-${mIso[2].padStart(2, "0")}-${mIso[3].padStart(2, "0")}`;
      }
      const mDmy = s.match(/^(\d{1,2})[\.\-/](\d{1,2})[\.\-/](\d{2,4})/);
      if (mDmy) {
        const yr = mDmy[3].length === 2 ? ("20" + mDmy[3]) : mDmy[3];
        return `${yr}-${mDmy[2].padStart(2, "0")}-${mDmy[1].padStart(2, "0")}`;
      }
      return "";
    }

    function is4MForSelectedDate(d, selDate) {
      const selIso = norm4MDateISO(selDate);
      if (!selIso) return true;
      const repIso = norm4MDateISO(d?.["Report_Date"]);
      if (repIso) return repIso === selIso;
      const updIso = norm4MDateISO(d?.["Updated At"]);
      if (updIso) return updIso === selIso;
      const tgtIso = norm4MDateISO(d?.["Target Date"]);
      if (tgtIso) return tgtIso === selIso;
      return false;
    }

    function openProductOpen4MHistoryPopout(partKey, mfName, partNo, partName) {
      const openItems = (DEV_LIST || []).filter(d => {
        if (!isOpen4MStatus(d)) return false;
        const matchKey = (partKey && d.Key === partKey) ||
          (partNo && String(d["Product Number"] || "").trim() === String(partNo).trim());
        return matchKey;
      });

      const titleLabel = `Open 4M History — ${partNo} (${partName || mfName})`;
      document.getElementById("popout-win-title").textContent = titleLabel;
      document.getElementById("inp-popout-search").value = "";

      const rowsHtml = openItems.map((d, i) => {
        const dtLbl = d["Report_Date"] || (d["Updated At"] ? String(d["Updated At"]).slice(0, 10) : (d["Target Date"] || "--"));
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

      document.getElementById("popout-win-body").innerHTML = `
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
      document.getElementById("btn-popout-csv").onclick = () =>
        exportTableCSV("tbl-popout-active", `Open_4M_History_${partNo || "Product"}.csv`);
      document.getElementById("modal-popout").classList.add("open");
    }

    function renderPartsTable(snap, filteredParts) {
      const q = (document.getElementById("inp-part-search").value || "").trim().toLowerCase();
      const showProrata = STATE.planMode === "BOTH" || STATE.planMode === "PRORATA";
      const cv = STATE.partsCols || {};
      const isVis = id => cv[id] !== false && (id !== "prorata_q" || showProrata);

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
          const devText = (r.devs || []).map(d => `${d.Issues} ${d["Action Taken"]} ${d.Responsible} ${d.Escalation}`).join(" ");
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
      document.getElementById("th-parts").innerHTML = thHtml;

      const tbody = document.getElementById("tb-parts");
      tbody.innerHTML = "";
      let tMQ = 0, tDPQ = 0, tDAQ = 0, tDDQ = 0, tCPQ = 0, tPrQ = 0, tCAQ = 0, tCDQ = 0, tCAV = 0, tCDV = 0;

      if (rows.length === 0) {
        tbody.innerHTML = `<tr><td colspan="16" class="center" style="padding:18px;color:var(--text-muted)">No products match the active filter (${STATE.partFilter === "DAY_ACT" ? "Selected Day Plan/Actual > 1" : "current filter"}). Switch to <strong>MTD Active (&gt;1)</strong> or <strong>All Products</strong> to view all items.</td></tr>`;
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

        const selDateDevs = (r.devs || []).filter(d => is4MForSelectedDate(d, snap.selDate));
        const openHistCnt = (r.devs || []).filter(d => isOpen4MStatus(d)).length;
        const histBtnHtml = `<button class="btn-xs" style="margin-left:4px;border-color:var(--amber);color:var(--amber);" onclick="openProductOpen4MHistoryPopout('${r.key.replace(/'/g, "\\'")}', '${r.mf.replace(/'/g, "\\'")}', '${r.part.replace(/'/g, "\\'")}', '${r.name.replace(/'/g, "\\'")}')" title="View Open 4M History for this Product">📜 Open History (${openHistCnt})</button>`;
        const devHtml = selDateDevs.length > 0
          ? (selDateDevs.map(d => `
              <div style="margin-bottom:5px;padding-bottom:4px;border-bottom:1px dashed var(--border);">
                <span class="m4-badge m4-${escHtml(d["4M Category"])}">${escHtml(d["4M Category"])}</span>
                <span class="pill ${isOpen4MStatus(d) ? 'amber' : 'green'}">${escHtml(d["Status"] || "Open")}</span>
                ${d.Escalation && d.Escalation !== "None" ? `<span class="esc-badge">Esc: ${escHtml(d.Escalation)}</span>` : ""}
                <button class="btn-edit" style="margin-left:4px;" onclick="openEdit4MModal('${escHtml(d.Entry_ID)}')">Edit</button>
                ${histBtnHtml}
                <div style="margin-top:2px;"><strong>Issue:</strong> ${escHtml(d.Issues)}</div>
                <div><strong>Action:</strong> ${escHtml(d["Action Taken"])} (${escHtml(d.Responsible)}, ${escHtml(d["Target Date"])})</div>
              </div>
            `).join(""))
          : `<span style="color:var(--text-muted)">--</span>${histBtnHtml}`;

        const tr = document.createElement("tr");
        let rowHtml = "";
        if (isVis("add4m")) rowHtml += `<td class="center"><button class="btn-log" onclick="openNew4MModal('${r.key.replace(/'/g, "\\'")}', 'PART', '${r.mf.replace(/'/g, "\\'")}', '${r.part.replace(/'/g, "\\'")}', '${r.name.replace(/'/g, "\\'")}')">+ Add 4M</button></td>`;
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
      document.getElementById("tf-parts").innerHTML = tfHtml;
    }

    // --------------------------------------------------------------------------
    // TAB 3: 4M DEVIATION, ESCALATION & RECOVERABILITY REGISTER
    // --------------------------------------------------------------------------
    function render4MTab(snapOpt) {
      const snap = snapOpt || computeMetricsForSelectedDate();
      const f4m = document.getElementById("sel-4m-filter").value;
      const fRec = document.getElementById("sel-rec-filter").value;

      document.getElementById("th-4m").innerHTML = `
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

      const partLookup = {};
      snap.parts.forEach(p => { partLookup[p.key] = p; });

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
          <td style="white-space:nowrap">${escHtml(d["Target Date"])}</td>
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
      const counts = { Man: 0, Machine: 0, Material: 0, Method: 0 };
      DEV_LIST.forEach(d => {
        if (STATE.mf !== "ALL" && d["Mini Factory"] !== STATE.mf) return;
        const c = d["4M Category"];
        if (counts[c] !== undefined) counts[c]++;
      });

      const cats = [
        { k: "Man", c: "#2563eb" },
        { k: "Machine", c: "#dc2626" },
        { k: "Material", c: "#d97706" },
        { k: "Method", c: "#7c3aed" }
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
        const mfAggC = {};
        (snapNow.parts || []).filter(p => matchesMFAndLine(p.mf, p.line)).forEach(p => {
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

    // --------------------------------------------------------------------------
    // TAB 4A: CRITICAL RMPM SCHEDULE (STRICTLY SHEET 1 + MB52 PLANT STOCK)
    // --------------------------------------------------------------------------
    function renderRMPMSchedule() {
      const rmpm = DATA.rmpm;
      const tb = document.getElementById("tb-rmpm-sched");
      const th = document.getElementById("th-rmpm-sched");
      const wkBar = document.getElementById("rmpm-week-bar");
      if (!rmpm || !rmpm.available || !rmpm.part1 || rmpm.part1.length === 0) {
        if (tb) tb.innerHTML = `<tr><td colspan="12" class="center" style="padding:20px;color:var(--text-muted)">Critical_RMPM_Input.xlsx not found in Input folder.</td></tr>`;
        return;
      }

      const weeks = rmpm.weeks || [];
      const isWeekSummary = STATE.rmpmWeek === "ALL";
      const activeWeekObj = weeks.find(w => w.id === STATE.rmpmWeek);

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

      let barHtml = `<span class="ctrl-lbl">Drill Level:</span>`;
      barHtml += `<button class="wk-pill ${isWeekSummary ? 'active' : ''}" onclick="setRMPMWeek('ALL')">📊 All Weeks Summary (W1–W${weeks.length})</button>`;
      weeks.forEach(w => {
        barHtml += `<button class="wk-pill ${STATE.rmpmWeek === w.id ? 'active' : ''}" onclick="setRMPMWeek('${w.id}')">📅 ${w.range_label}</button>`;
      });
      wkBar.innerHTML = barHtml;

      const suppF = document.getElementById("sel-rmpm-supp")?.value || "ALL";
      const remF = document.getElementById("sel-rmpm-rem")?.value || "ALL";
      const q = (document.getElementById("inp-rmpm-search")?.value || "").trim().toLowerCase();

      const items = rmpm.part1.filter(it => {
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
        weeks.forEach(w => {
          thHtml += `<th class="center" style="cursor:pointer;color:var(--blue);" title="Click to Drill Down into ${w.range_label}" onclick="setRMPMWeek('${w.id}')">${w.id} (${w.start_short}–${w.end_short}) ⬇</th>`;
        });
      } else {
        const dayCols = (rmpm.dates || []).filter(d => d.week_id === STATE.rmpmWeek);
        dayCols.forEach(d => {
          thHtml += `<th class="center ${d.is_sun ? 'sun-col' : ''}">${d.weekday}<br/>${d.short}</th>`;
        });
      }

      thHtml += `<th class="num">Month Total</th><th class="center">Remark</th><th>Reason &amp; Action Plan</th><th>Responsible</th></tr>`;
      th.innerHTML = thHtml;

      tb.innerHTML = "";
      items.forEach(it => {
        const remBadge = it.remark.toLowerCase() === "critical"
          ? `<span class="pill red">Critical</span>`
          : `<span class="pill amber">${escHtml(it.remark)}</span>`;

        const buckets = isWeekSummary
          ? (it.weekly || [])
          : (it.daily || []).filter(d => d.week_id === STATE.rmpmWeek);

        let r1 = `<tr>
          <td rowspan="3" class="center" style="font-weight:800">${it.sr}</td>
          <td style="font-weight:800;color:var(--blue)">${escHtml(it.part)}</td>
          <td style="font-weight:700">${escHtml(it.supplier)}</td>
          <td class="num">${fmtQty(it.commitment)}</td>
          <td class="num" style="font-weight:800">${fmtQty(it.stock)} <span style="font-size:8.5px;color:var(--text-muted)">(${it.stock_src})</span></td>
          <td style="font-weight:700">Plan</td>
          <td class="num" style="font-weight:700">${fmtQty(it.plan_td)}</td>`;
        buckets.forEach(b => {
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
        buckets.forEach(b => {
          const valStr = b.actual !== null ? fmtQty(b.actual) : "--";
          r2 += `<td class="num ${b.is_sunday ? 'sun-col' : ''}" style="font-weight:800;color:${b.actual > 0 ? 'var(--green)' : 'var(--text-muted)'}">${valStr}</td>`;
        });
        r2 += `<td class="num" style="font-weight:800">${fmtQty(it.tot_actual)}</td></tr>`;

        let r3 = `<tr style="border-bottom:2px solid var(--border)">
          <td colspan="4" style="font-size:9.5px;color:var(--text-muted)">TD Variance: <strong style="color:${it.var_td >= 0 ? 'var(--green)' : 'var(--red)'}">${it.var_td >= 0 ? '+' : ''}${fmtQty(it.var_td)}</strong></td>
          <td style="font-weight:800;color:var(--red)">Short/Excess</td>
          <td class="num" style="font-weight:800;color:${it.adherence_pct >= 95 ? 'var(--green)' : 'var(--red)'}">${it.adherence_pct.toFixed(1)}%</td>`;
        buckets.forEach(b => {
          r3 += `<td class="num ${b.is_sunday ? 'sun-col' : ''}" style="font-weight:800;color:${b.cum_var >= 0 ? 'var(--green)' : 'var(--red)'}">${b.cum_var >= 0 ? '+' : ''}${fmtQty(b.cum_var)}</td>`;
        });
        r3 += `<td class="num" style="font-weight:800;color:${it.var_td >= 0 ? 'var(--green)' : 'var(--red)'}">${it.var_td >= 0 ? '+' : ''}${fmtQty(it.var_td)}</td></tr>`;

        tb.innerHTML += r1 + r2 + r3;
      });
    }

    // --------------------------------------------------------------------------
    // TAB 4B: OTHER RMPM, SOLEAN & HYUNDAI (ONE BELOW THE OTHER)
    // --------------------------------------------------------------------------
    function renderRMPMOtherSubtab() {
      const rmpm = DATA.rmpm;
      if (!rmpm || !rmpm.available) return;

      // 1. Other Critical RMPM Parts (Sheet 2)
      const tb2 = document.getElementById("tb-rmpm-p2");
      if (tb2) {
        if ((rmpm.part2 || []).length === 0) {
          tb2.innerHTML = `<tr><td colspan="7" class="center" style="padding:14px;color:var(--text-muted)">No items in Sheet 2 (Additional_Critical_Parts).</td></tr>`;
        } else {
          tb2.innerHTML = rmpm.part2.map(p => {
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

      // 2. Solean Stock Monitoring (Sheet 4 — Stacked Below Other RMPM)
      const tbSol = document.getElementById("tb-rmpm-sol");
      const tfSol = document.getElementById("tf-rmpm-sol");
      if (tbSol && tfSol) {
        let tStk = 0, tRec = 0, tTot = 0;
        if ((rmpm.solean || []).length === 0) {
          tbSol.innerHTML = `<tr><td colspan="6" class="center" style="padding:14px;color:var(--text-muted)">No items in Sheet 4 (Solean_Stock).</td></tr>`;
          tfSol.innerHTML = "";
        } else {
          tbSol.innerHTML = rmpm.solean.map(s => {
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

      // 3. Hyundai Stock Monitoring (Sheet 3 — Stacked Below Solean)
      const tbHy = document.getElementById("tb-rmpm-hy");
      if (tbHy) {
        if ((rmpm.hyundai || []).length === 0) {
          tbHy.innerHTML = `<tr><td colspan="10" class="center" style="padding:14px;color:var(--text-muted)">No items in Sheet 3 (Hyundai_Stock).</td></tr>`;
        } else {
          tbHy.innerHTML = rmpm.hyundai.map(h => {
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

    // --------------------------------------------------------------------------
    // 4M MODAL
    // --------------------------------------------------------------------------
    function populate4MPartDropdown(mf, selectedPart) {
      const sel = document.getElementById("m-part-sel");
      if (!sel) return;
      sel.innerHTML = `<option value="ALL">ALL — All Products (Common)</option>`;
      (DATA.products || [])
        .filter(p => !mf || p.mf === mf)
        .forEach(p => {
          const opt = document.createElement("option");
          opt.value = p.part;
          opt.textContent = `${p.part} — ${p.name}`;
          opt.dataset.prodName = p.name;
          sel.appendChild(opt);
        });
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
      const scope = document.getElementById("m-scope").value;
      const mf = document.getElementById("m-mf").value;
      const sel = document.getElementById("m-part-sel");
      if (scope === "ALL") {
        sel.value = "ALL";
        sel.disabled = true;
        document.getElementById("m-part").value = "ALL";
        document.getElementById("m-name").value = "All Products (Common)";
        document.getElementById("m-level").value = "MF";
        document.getElementById("m-key").value = `MF::${mf}::ALL`;
      } else {
        sel.disabled = false;
        if (sel.value === "ALL" && sel.options.length > 1) {
          sel.selectedIndex = 1;
        }
        on4MPartSelectChange();
      }
    }

    function on4MPartSelectChange() {
      const sel = document.getElementById("m-part-sel");
      const mf = document.getElementById("m-mf").value;
      const val = sel.value || "ALL";
      document.getElementById("m-part").value = val;
      if (val === "ALL") {
        document.getElementById("m-scope").value = "ALL";
        document.getElementById("m-name").value = "All Products (Common)";
        document.getElementById("m-level").value = "MF";
        document.getElementById("m-key").value = `MF::${mf}::ALL`;
      } else {
        document.getElementById("m-scope").value = "PART";
        const opt = sel.options[sel.selectedIndex];
        document.getElementById("m-name").value = (opt && opt.dataset.prodName) ? opt.dataset.prodName : val;
        document.getElementById("m-level").value = "PART";
        document.getElementById("m-key").value = `PART::${mf}::${val}`;
      }
    }

    function openNew4MModal(key, level, mf, part, name, reportDateOverride) {
      document.getElementById("modal-4m-title").textContent = `Add New 4M Deviation & Escalation — ${mf}`;
      document.getElementById("m-entry-id").value = "";
      const repInp = document.getElementById("m-report-date");
      if (repInp) repInp.value = norm4MDateISO(reportDateOverride || STATE.selectedDate || DATA.meta.default_ref_date || "");
      document.getElementById("m-mf").value = mf;
      const initPart = (part && part !== "ALL") ? part : "ALL";
      populate4MPartDropdown(mf, initPart);
      document.getElementById("m-scope").value = initPart === "ALL" ? "ALL" : "PART";
      document.getElementById("m-part-sel").disabled = (initPart === "ALL");
      document.getElementById("m-part").value = initPart;
      document.getElementById("m-name").value = initPart === "ALL" ? "All Products (Common)" : (name || initPart);
      document.getElementById("m-level").value = initPart === "ALL" ? "MF" : "PART";
      document.getElementById("m-key").value = initPart === "ALL" ? `MF::${mf}::ALL` : `PART::${mf}::${initPart}`;
      document.getElementById("m-4m").value = "Machine";
      document.getElementById("m-rec").value = "Yes";
      document.getElementById("m-issues").value = "";
      document.getElementById("m-action").value = "";
      document.getElementById("m-resp").value = "";
      document.getElementById("m-target").value = "";
      document.getElementById("m-esc").value = "None";
      document.getElementById("m-status").value = "Open";
      document.getElementById("btn-del-4m").style.display = "none";
      document.getElementById("modal-4m").classList.add("open");
    }

    function openEdit4MModal(entryId) {
      const existing = DEV_LIST.find(d => d.Entry_ID === entryId);
      if (!existing) return;
      const mf = existing["Mini Factory"] || "";
      const initPart = (existing["Product Number"] && existing["Product Number"] !== "ALL") ? existing["Product Number"] : "ALL";
      document.getElementById("modal-4m-title").textContent = `Edit 4M Action & Escalation — ${mf}`;
      document.getElementById("m-entry-id").value = existing.Entry_ID;
      const repInp = document.getElementById("m-report-date");
      if (repInp) {
        repInp.value = norm4MDateISO(existing["Report_Date"]) || norm4MDateISO(existing["Updated At"]) || norm4MDateISO(STATE.selectedDate || "");
      }
      document.getElementById("m-mf").value = mf;
      populate4MPartDropdown(mf, initPart);
      document.getElementById("m-scope").value = initPart === "ALL" ? "ALL" : "PART";
      document.getElementById("m-part-sel").disabled = (initPart === "ALL");
      document.getElementById("m-part").value = initPart;
      document.getElementById("m-name").value = existing["Product Name"] || (initPart === "ALL" ? "All Products (Common)" : initPart);
      document.getElementById("m-level").value = initPart === "ALL" ? "MF" : "PART";
      document.getElementById("m-key").value = existing.Key || (initPart === "ALL" ? `MF::${mf}::ALL` : `PART::${mf}::${initPart}`);
      document.getElementById("m-4m").value = existing["4M Category"] || "Machine";
      document.getElementById("m-rec").value = existing["Recoverable"] || "Yes";
      document.getElementById("m-issues").value = existing["Issues"] || "";
      document.getElementById("m-action").value = existing["Action Taken"] || "";
      document.getElementById("m-resp").value = existing["Responsible"] || "";
      document.getElementById("m-target").value = existing["Target Date"] || "";
      document.getElementById("m-esc").value = existing["Escalation"] || "None";
      document.getElementById("m-status").value = existing["Status"] || "Open";
      document.getElementById("btn-del-4m").style.display = "inline-block";
      document.getElementById("modal-4m").classList.add("open");
    }

    function close4MModal() {
      document.getElementById("modal-4m").classList.remove("open");
    }

    async function save4MModal() {
      let entryId = document.getElementById("m-entry-id").value;
      if (!entryId) entryId = "DEV_" + Date.now();
      const payload = {
        "Entry_ID": entryId,
        "Key": document.getElementById("m-key").value,
        "Level": document.getElementById("m-level").value,
        "Mini Factory": document.getElementById("m-mf").value,
        "Product Number": document.getElementById("m-part").value,
        "Product Name": document.getElementById("m-name").value,
        "4M Category": document.getElementById("m-4m").value,
        "Recoverable": document.getElementById("m-rec").value,
        "Issues": document.getElementById("m-issues").value,
        "Action Taken": document.getElementById("m-action").value,
        "Responsible": document.getElementById("m-resp").value,
        "Target Date": document.getElementById("m-target").value,
        "Escalation": document.getElementById("m-esc").value,
        "Status": document.getElementById("m-status").value,
        "Report_Date": (document.getElementById("m-report-date")?.value || STATE.selectedDate || "")
      };

      const idx = DEV_LIST.findIndex(d => d.Entry_ID === entryId);
      if (idx >= 0) DEV_LIST[idx] = payload;
      else DEV_LIST.push(payload);
      renderAll();

      try {
        const res = await fetch("/api/save_4m", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
        if (res.ok) {
          close4MModal();
          return;
        }
      } catch (err) {
        localStorage.setItem("EXEC2_4M_LIST_CACHE", JSON.stringify(DEV_LIST));
      }
      close4MModal();
    }

    async function delete4MModal() {
      const entryId = document.getElementById("m-entry-id").value;
      if (!entryId) return;
      DEV_LIST = DEV_LIST.filter(d => d.Entry_ID !== entryId);
      renderAll();

      try {
        await fetch("/api/delete_4m", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ Entry_ID: entryId })
        });
      } catch (err) {
        localStorage.setItem("EXEC2_4M_LIST_CACHE", JSON.stringify(DEV_LIST));
      }
      close4MModal();
    }

    function exportTableCSV(tableId, filename) {
      const tbl = document.getElementById(tableId);
      if (!tbl) return;
      const rows = Array.from(tbl.querySelectorAll("tr"));
      const csv = rows.map(r => {
        const cells = Array.from(r.querySelectorAll("th,td"));
        return cells.map(c => `"${c.innerText.replace(/[⇅▲▼⬇]/g, '').replace(/"/g, '""').trim()}"`).join(",");
      }).join("\n");

      const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      a.click();
    }


    // --------------------------------------------------------------------------
    // TAB 8: MISSING PRICE EXCEPTION REPORT (PARTS IN PRODUCTION PLAN WITHOUT PRICE)
    // --------------------------------------------------------------------------
    function renderMissingPriceTab() {
      const excList = Array.isArray(DATA.missing_price_exceptions) ? DATA.missing_price_exceptions : [];
      const tabBtn = document.getElementById("btn-tab-missing-price");
      if (tabBtn) {
        tabBtn.textContent = `8. Missing Price Exception (${excList.length})`;
      }

      const tb = document.getElementById("tb-missing-price");
      const tf = document.getElementById("tf-missing-price");
      const badge = document.getElementById("missing-price-badge");
      if (!tb || !tf) return;

      const q = (document.getElementById("inp-mp-exc-search")?.value || "").trim().toLowerCase();
      const rows = excList.filter(r => {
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
      tb.innerHTML = rows.map((r, idx) => {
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

    // --------------------------------------------------------------------------
    // TAB 9: DAILY REPORT (PRESENTATION VIEW + MF & PRODUCT 4M DRILL-DOWN + PPTX)
    // --------------------------------------------------------------------------
    function fmtDRDateDMY(iso) {
      if (!iso || !String(iso).includes("-")) return String(iso || "");
      const parts = String(iso).split("-");
      if (parts.length !== 3) return String(iso);
      return `${parts[2]}-${parts[1]}-${parts[0]}`;
    }

    function drNormMFName(mfVal) {
      const up = String(mfVal || "").trim().toUpperCase();
      if (up === "MF1" || up === "M1" || up === "MINI FACTORY 1" || up === "MINIFACTORY 1") return "MF1";
      if (up === "MF2" || up === "M2" || up === "MINI FACTORY 2" || up === "MINIFACTORY 2") return "MF2";
      if (up === "MF3" || up === "M3" || up === "MINI FACTORY 3" || up === "MINIFACTORY 3") return "MF3";
      if (up.includes("MACHINING") || up === "M/C" || up === "MC") return "Machining";
      return String(mfVal || "").trim();
    }

    function drMFPillClass(mfName) {
      if (mfName === "MF1") return "dr-mf-M1";
      if (mfName === "MF2") return "dr-mf-M2";
      if (mfName === "MF3") return "dr-mf-M3";
      if (mfName === "Machining") return "dr-mf-MC";
      return "dr-mf-DEF";
    }

    function toggleDailyReportPresentMode() {
      const pnl = document.getElementById("pnl-daily-report");
      const btn = document.getElementById("btn-dr-present");
      if (!pnl) return;
      const isNowPresent = !pnl.classList.contains("dr-present-mode");
      pnl.classList.toggle("dr-present-mode", isNowPresent);
      pnl.classList.remove("collapsed");
      if (btn) {
        btn.textContent = isNowPresent ? "✕ Exit Present" : "🖥️ Present View";
        btn.classList.toggle("btn-present-active", isNowPresent);
      }
      renderDailyReportTab();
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

    function setDailyReportMode(mode) {
      STATE.drMode = mode === "MTD" ? "MTD" : "DAY";
      document.getElementById("btn-dr-day")?.classList.toggle("active", STATE.drMode === "DAY");
      document.getElementById("btn-dr-mtd")?.classList.toggle("active", STATE.drMode === "MTD");
      renderDailyReportTab();
    }

    function toggleDailyReportActiveOnly(checked) {
      STATE.drActiveOnly = Boolean(checked);
      renderDailyReportTab();
    }

    function toggleDailyReportNegOnly(checked) {
      STATE.drNegOnly = Boolean(checked);
      const chk = document.getElementById("chk-dr-neg");
      if (chk) chk.checked = STATE.drNegOnly;
      renderDailyReportTab();
    }

    function toggleDailyReportMF(rowKey) {
      const idx = STATE.drExpanded.indexOf(rowKey);
      if (idx >= 0) STATE.drExpanded.splice(idx, 1);
      else STATE.drExpanded.push(rowKey);
      renderDailyReportTab();
    }

    function expandCollapseDailyReport(open) {
      if (!open) {
        STATE.drExpanded = [];
        renderDailyReportTab();
        return;
      }
      const blocks = buildDailyReportData();
      const allKeys = [];
      blocks.forEach(b => allKeys.push(b.key));
      STATE.drExpanded = allKeys;
      renderDailyReportTab();
    }

    function setDailyReport4MDateScope(val) {
      STATE.dr4MDateOnly = (val !== "ALL_DATES");
      const sel = document.getElementById("sel-dr-4m-date-scope");
      if (sel) sel.value = STATE.dr4MDateOnly ? "DAY_ONLY" : "ALL_DATES";
      renderDailyReportTab();
    }

    function getMFLevel4MDevs(mfNormName, refDateIso, strictDateOnly = true) {
      return (DEV_LIST || []).filter(d => {
        if (drNormMFName(d["Mini Factory"]) !== mfNormName) return false;
        if (!(!d["Product Number"] || d["Product Number"] === "ALL" || d["Level"] === "MF")) return false;
        if (!matches4MStatusFilter(d)) return false;
        if (strictDateOnly && refDateIso) {
          return is4MForSelectedDate(d, refDateIso);
        }
        return true;
      });
    }

    function getProduct4MDevs(mfNormName, partNo, partKey, refDateIso, strictDateOnly = true) {
      const pClean = String(partNo || "").trim();
      const allMatch = (DEV_LIST || []).filter(d => {
        if (!matches4MStatusFilter(d)) return false;
        const matchesPart = (partKey && d.Key === partKey) ||
          (drNormMFName(d["Mini Factory"]) === mfNormName &&
            String(d["Product Number"] || "").trim() === pClean &&
            pClean !== "" && pClean !== "ALL");
        if (!matchesPart) return false;
        if (strictDateOnly && refDateIso) {
          return is4MForSelectedDate(d, refDateIso);
        }
        return true;
      });
      if (!allMatch.length) return [];
      return [...allMatch].sort((a, b) => {
        const am = is4MForSelectedDate(a, refDateIso) ? 1 : 0;
        const bm = is4MForSelectedDate(b, refDateIso) ? 1 : 0;
        return bm - am;
      });
    }

    function buildDailyReportData() {
      const selDate = STATE.selectedDate || DATA.meta.default_ref_date || "";
      const totWorkDays = Math.max(1, Number(DATA.meta.total_working_days || 25));
      const calDates = (DATA.meta.calendar || []).map(c => c.date).filter(d => !selDate || d <= selDate);
      const datesToShow = STATE.drMode === "MTD"
        ? (calDates.length ? calDates : (selDate ? [selDate] : []))
        : (selDate ? [selDate] : (calDates.length ? [calDates[calDates.length - 1]] : []));

      const getEvPlan = (ev) => {
        if (STATE.targetSrc === "CRM") return Number(ev.crm_plan_q || 0);
        if (STATE.targetSrc === "SHEET") return Number(ev.sheet_plan_q || 0);
        return Number(ev.plan_q || 0);
      };

      const evMap = {};
      (DATA.daily_events || []).forEach(ev => {
        if (!datesToShow.includes(ev.date)) return;
        const k = ev.date + "::" + ev.part;
        if (!evMap[k]) evMap[k] = { pq: 0, aq: 0 };
        evMap[k].pq += getEvPlan(ev);
        evMap[k].aq += Number(ev.act_q || 0);
      });

      const q = (document.getElementById("inp-dr-search")?.value || "").trim().toLowerCase();
      const baseMFOrder = ["MF1", "MF2", "MF3", "Machining"];
      const prods = (DATA.products || []).filter(p => matchesMFAndLine(p.mf, p.line));

      const blocks = [];
      datesToShow.forEach(dIso => {
        const calRec = CAL_MAP[dIso];
        const isWorking = calRec ? Number(calRec.is_working || 0) : 1;
        const mfBuckets = {};
        baseMFOrder.forEach(m => {
          if (STATE.mf !== "ALL" && drNormMFName(STATE.mf) !== m) return;
          mfBuckets[m] = {
            key: `${dIso}::${m}`,
            date: dIso,
            dmy: fmtDRDateDMY(dIso),
            mf: m,
            raw_mf: m,
            is_mach: m === "Machining",
            plan_v: 0, act_v: 0,
            plan_q: 0, act_q: 0,
            mf_devs: getMFLevel4MDevs(m, dIso, STATE.dr4MDateOnly),
            prod_dev_count: 0,
            items: []
          };
        });

        prods.forEach(p => {
          const mfName = drNormMFName(p.mf);
          if (!mfBuckets[mfName]) {
            if (STATE.mf !== "ALL" && drNormMFName(STATE.mf) !== mfName) return;
            mfBuckets[mfName] = {
              key: `${dIso}::${mfName}`,
              date: dIso,
              dmy: fmtDRDateDMY(dIso),
              mf: mfName,
              raw_mf: p.mf || mfName,
              is_mach: isMachiningMF(mfName),
              plan_v: 0, act_v: 0,
              plan_q: 0, act_q: 0,
              mf_devs: getMFLevel4MDevs(mfName, dIso, STATE.dr4MDateOnly),
              prod_dev_count: 0,
              items: []
            };
          }
          const b = mfBuckets[mfName];
          if (p.mf && b.raw_mf === b.mf) b.raw_mf = p.mf;

          const ev = evMap[dIso + "::" + p.part] || { pq: 0, aq: 0 };
          const pq = b.is_mach ? (isWorking ? (Number(p.tot_month_plan_q || 0) / totWorkDays) : 0) : ev.pq;
          const aq = ev.aq;
          const pv = b.is_mach ? 0 : pq * Number(p.unit_price || 0);
          const av = b.is_mach ? 0 : aq * Number(p.unit_price || 0);
          const pDevs = getProduct4MDevs(mfName, p.part, p.key, dIso, STATE.dr4MDateOnly);

          if (q) {
            const devHay = pDevs.map(d => `${d["4M Category"]} ${d["Issues"]} ${d["Action Taken"]} ${d["Responsible"]} ${d["Escalation"]}`).join(" ");
            const mfDevHay = (b.mf_devs || []).map(d => `${d["4M Category"]} ${d["Issues"]} ${d["Action Taken"]} ${d["Responsible"]}`).join(" ");
            const hay = `${mfName} ${p.part} ${p.name} ${p.line || ""} ${devHay} ${mfDevHay}`.toLowerCase();
            if (!hay.includes(q)) return;
          }

          b.plan_q += pq;
          b.act_q += aq;
          b.plan_v += pv;
          b.act_v += av;

          const dVal = av - pv;
          const dQty = aq - pq;
          const isActiveProd = !STATE.drActiveOnly || pq > 0 || aq !== 0 || pDevs.length > 0;
          if (isActiveProd) {
            b.total_active_count = (b.total_active_count || 0) + 1;
            const isNegProd = (!b.is_mach && dVal < -0.001) || (dQty < -0.001);
            if (!STATE.drNegOnly || isNegProd) {
              if (pDevs.length > 0) b.prod_dev_count += pDevs.length;
              b.items.push({
                key: p.key,
                part: p.part,
                name: p.name,
                line: p.line || "",
                price: Number(p.unit_price || 0),
                plan_v: pv,
                act_v: av,
                delta_v: dVal,
                plan_q: pq,
                act_q: aq,
                delta_q: dQty,
                devs: pDevs
              });
            }
          }
        });

        Object.values(mfBuckets).forEach(b => {
          b.delta_v = b.act_v - b.plan_v;
          b.delta_q = b.act_q - b.plan_q;
          b.ach_v = b.plan_v > 0 ? (b.act_v / b.plan_v * 100) : (b.act_v > 0 ? 100 : 0);
          b.ach_q = b.plan_q > 0 ? (b.act_q / b.plan_q * 100) : (b.act_q > 0 ? 100 : 0);
          b.eff_ach = b.is_mach ? b.ach_q : (b.plan_v > 0 ? b.ach_v : b.ach_q);
          // Sort items: lagging delta first (most negative value/qty impact at top for executive focus)
          b.items.sort((a, c) => (a.delta_v - c.delta_v) || (a.delta_q - c.delta_q) || (c.plan_q - a.plan_q));
          blocks.push(b);
        });
      });

      return blocks;
    }

    function renderDailyReportTab() {
      const tb = document.getElementById("tb-daily-report");
      const tf = document.getElementById("tf-daily-report");
      const hdr = document.getElementById("dr-hdr-title");
      if (!tb || !tf) return;

      const s3 = document.getElementById("sel-dr-4m-status");
      if (s3) s3.value = STATE.m4StatusFilter || "OPEN";

      const blocks = buildDailyReportData();
      const selDisp = fmtDRDateDMY(STATE.selectedDate || DATA.meta.default_ref_date || "");
      if (hdr) {
        hdr.textContent = STATE.drMode === "MTD"
          ? `Daily Production Report — MiniFactory Summary (MTD up to ${selDisp} | Click MF to Drill Down)`
          : `Daily Production Report — MiniFactory Summary (${selDisp} | Click MF to Drill Down)`;
      }

      tb.innerHTML = "";
      let tPV = 0, tAV = 0, tPQ = 0, tAQ = 0;
      const seenMFDevIds = new Set();
      const seenProdDevIds = new Set();
      const seenEscIds = new Set();
      let lastDate = "";

      if (!blocks.length) {
        tb.innerHTML = `<tr><td colspan="10" class="center" style="padding:20px;color:var(--text-muted)">No Daily Report data matches the selected filter.</td></tr>`;
        tf.innerHTML = "";
        renderTodayPlanSection();
        return;
      }

      blocks.forEach(b => {
        if (STATE.drMode === "MTD" && b.date !== lastDate) {
          lastDate = b.date;
          tb.innerHTML += `<tr class="dr-date-divider"><td colspan="10">Date: ${escHtml(b.dmy)}</td></tr>`;
        }

        if (!b.is_mach) {
          tPV += b.plan_v;
          tAV += b.act_v;
        }
        tPQ += b.plan_q;
        tAQ += b.act_q;

        (b.mf_devs || []).forEach(d => {
          seenMFDevIds.add(d.Entry_ID || `${b.mf}::${d.Issues}`);
          if (d["Escalation"] && d["Escalation"] !== "None") seenEscIds.add(d.Entry_ID || d.Issues);
        });
        (b.items || []).forEach(it => {
          (it.devs || []).forEach(d => {
            seenProdDevIds.add(d.Entry_ID || `${it.part}::${d.Issues}`);
            if (d["Escalation"] && d["Escalation"] !== "None") seenEscIds.add(d.Entry_ID || d.Issues);
          });
        });

        const isOpen = STATE.drExpanded.includes(b.key);
        const icon = isOpen ? "▾" : "▸";
        const dvColor = b.delta_v < 0 ? "var(--red)" : "var(--green)";
        const dqColor = b.delta_q < 0 ? "var(--red)" : "var(--green)";
        const achPillCls = b.eff_ach >= 95 ? "green" : (b.eff_ach >= 80 ? "amber" : "red");
        const barColor = b.eff_ach >= 95 ? "#059669" : (b.eff_ach >= 80 ? "#d97706" : "#dc2626");
        const barW = Math.max(0, Math.min(100, b.eff_ach));

        const mfDevCnt = (b.mf_devs || []).length;
        const pDevCnt = b.prod_dev_count || 0;
        const totDevCnt = mfDevCnt + pDevCnt;
        const devBadgeHtml = totDevCnt > 0
          ? `<span class="pill ${mfDevCnt > 0 ? 'red' : 'amber'}" style="font-size:9.5px;padding:2px 7px;">${mfDevCnt > 0 ? mfDevCnt + ' MF' : ''}${mfDevCnt > 0 && pDevCnt > 0 ? ' • ' : ''}${pDevCnt > 0 ? pDevCnt + ' Prod' : ''}</span>`
          : `<span class="pill green" style="font-size:9.5px;padding:2px 7px;">Clear</span>`;

        tb.innerHTML += `
          <tr class="dr-mf-row ${isOpen ? 'dr-expanded-row' : ''}" onclick="toggleDailyReportMF('${escHtml(b.key)}')">
            <td style="font-weight:700;white-space:nowrap">${escHtml(b.dmy)}</td>
            <td class="dr-mf-cell">
              <span class="dr-toggle-icon">${icon}</span>
              <span class="dr-mf-pill ${drMFPillClass(b.mf)}">${escHtml(b.mf)}</span>
              <span style="font-size:10px;color:${STATE.drNegOnly ? '#9b2c2c' : 'var(--text-muted)'};font-weight:700;margin-left:4px;">(${STATE.drNegOnly ? (b.items.length + ' neg / ' + (b.total_active_count || b.items.length)) : b.items.length})</span>
            </td>
            <td class="num" style="color:var(--blue);font-weight:700">${b.is_mach ? "--" : fmtVal(b.plan_v)}</td>
            <td class="num" style="font-weight:800">${b.is_mach ? "--" : fmtVal(b.act_v)}</td>
            <td class="num" style="color:${b.is_mach ? 'var(--text-muted)' : dvColor};font-weight:900">${b.is_mach ? "--" : ((b.delta_v >= 0 ? "+" : "") + fmtVal(b.delta_v))}</td>
            <td class="num" style="color:var(--blue);font-weight:700">${fmtQty(b.plan_q)}</td>
            <td class="num" style="font-weight:800">${fmtQty(b.act_q)}</td>
            <td class="num" style="color:${dqColor};font-weight:900">${b.delta_q >= 0 ? "+" : ""}${fmtQty(b.delta_q)}</td>
            <td class="num" style="white-space:nowrap">
              <span class="dr-mini-bar"><span style="display:block;height:100%;width:${barW}%;background:${barColor};"></span></span>
              <span class="pill ${achPillCls}">${b.eff_ach.toFixed(1)}%</span>
            </td>
            <td class="center" style="white-space:nowrap">${devBadgeHtml}</td>
          </tr>
        `;

        if (isOpen) {
          const mfKey = `MF::${b.raw_mf}::ALL`;
          const mfEscJs = String(b.raw_mf || b.mf).replace(/'/g, "\\'");

          // Section A: MiniFactory-Level (Common) 4M Deviations
          let mf4mRowsHtml = "";
          if (!b.mf_devs || b.mf_devs.length === 0) {
            mf4mRowsHtml = `<tr><td colspan="8" class="center" style="padding:8px;color:var(--text-muted)">${STATE.dr4MDateOnly ? ("No MiniFactory-level 4M deviations logged for " + escHtml(b.dmy) + ".") : "No MiniFactory-level (Common) 4M deviations under current status filter."}</td></tr>`;
          } else {
            b.mf_devs.forEach(dev => {
              const cat = dev["4M Category"] || "--";
              const recB = dev["Recoverable"] === "Yes" ? `<span class="rec-yes">Yes</span>` : (dev["Recoverable"] === "No" ? `<span class="rec-no">No</span>` : `--`);
              const escB = dev["Escalation"] && dev["Escalation"] !== "None" ? `<span class="esc-badge">${escHtml(dev["Escalation"])}</span>` : `<span class="esc-none">None</span>`;
              const stVal = dev["Status"] || "Open";
              const stCls = stVal.toLowerCase() === "closed" ? "green" : (stVal.toLowerCase() === "in progress" ? "blue" : "amber");
              mf4mRowsHtml += `
                <tr>
                  <td class="center"><span class="m4-badge m4-${escHtml(cat)}">${escHtml(cat)}</span></td>
                  <td class="wrap-cell" style="font-weight:600">${escHtml(dev["Issues"] || "--")}</td>
                  <td class="wrap-cell">${escHtml(dev["Action Taken"] || "--")}</td>
                  <td style="font-weight:700">${escHtml(dev["Responsible"] || "--")}</td>
                  <td style="white-space:nowrap">${escHtml(dev["Target Date"] || "--")}</td>
                  <td class="center">${recB}</td>
                  <td class="center">${escB} <span class="pill ${stCls}" style="margin-left:3px;">${escHtml(stVal)}</span></td>
                  <td class="center" style="white-space:nowrap">
                    <button class="btn-edit" onclick="event.stopPropagation();openEdit4MModal('${escHtml(dev.Entry_ID)}')">Edit</button>
                  </td>
                </tr>
              `;
            });
          }

          // Section B: Product-Level Drill-Down WITH 4M Deviation Columns
          let prodRowsHtml = "";
          if (!b.items.length) {
            prodRowsHtml = `<tr><td colspan="14" class="center" style="padding:10px;color:var(--green);font-weight:700;">${STATE.drNegOnly ? ("✓ No negative-delta (shortfall) products for " + escHtml(b.mf) + " on " + escHtml(b.dmy) + ".") : ("No active products for " + escHtml(b.mf) + " on " + escHtml(b.dmy) + ".")}</td></tr>`;
          } else {
            b.items.forEach(it => {
              const idvCol = it.delta_v < 0 ? "var(--red)" : "var(--green)";
              const idqCol = it.delta_q < 0 ? "var(--red)" : "var(--green)";
              const pDev = (it.devs && it.devs.length > 0) ? it.devs[0] : null;
              const pCat = pDev ? (pDev["4M Category"] || "--") : "";
              const pCatHtml = pCat
                ? `<span class="m4-badge m4-${escHtml(pCat)}">${escHtml(pCat)}</span>${it.devs.length > 1 ? `<div style="font-size:8.5px;color:var(--blue);font-weight:700">+${it.devs.length - 1} more</div>` : ""}`
                : `<span style="color:var(--text-muted)">--</span>`;
              const pIssHtml = pDev ? escHtml(pDev["Issues"] || "--") : `<span style="color:var(--text-muted)">--</span>`;
              const pActHtml = pDev ? escHtml(pDev["Action Taken"] || "--") : `<span style="color:var(--text-muted)">--</span>`;
              const pRespTgt = pDev
                ? `<div style="font-weight:700">${escHtml(pDev["Responsible"] || "--")}</div><div style="font-size:9.5px;color:var(--text-muted)">${escHtml(pDev["Target Date"] || "--")}</div>`
                : `<span style="color:var(--text-muted)">--</span>`;
              const pRecEsc = pDev
                ? `<div>${pDev["Recoverable"] === "Yes" ? '<span class="rec-yes">Yes</span>' : (pDev["Recoverable"] === "No" ? '<span class="rec-no">No</span>' : '--')}</div>
                   <div style="margin-top:2px;">${pDev["Escalation"] && pDev["Escalation"] !== "None" ? `<span class="esc-badge">${escHtml(pDev["Escalation"])}</span>` : `<span class="esc-none">None</span>`}</div>`
                : `<span style="color:var(--text-muted)">--</span>`;

              const pKeyEsc = String(it.key || `PART::${b.raw_mf}::${it.part}`).replace(/'/g, "\\'");
              const pNoEsc = String(it.part || "").replace(/'/g, "\\'");
              const pNmEsc = String(it.name || "").replace(/'/g, "\\'");
              const btn4mHtml = pDev
                ? `<button class="btn-edit" onclick="event.stopPropagation();openEdit4MModal('${escHtml(pDev.Entry_ID)}')">Edit</button>
                   <button class="btn-log" onclick="event.stopPropagation();openNew4MModal('${pKeyEsc}','PART','${mfEscJs}','${pNoEsc}','${pNmEsc}','${escHtml(b.date)}')">+4M</button>`
                : `<button class="btn-log" onclick="event.stopPropagation();openNew4MModal('${pKeyEsc}','PART','${mfEscJs}','${pNoEsc}','${pNmEsc}','${escHtml(b.date)}')">+4M</button>`;

              prodRowsHtml += `
                <tr ${it.delta_q < 0 ? 'style="background:rgba(239,68,68,0.03);"' : ''}>
                  <td style="font-weight:800;color:var(--blue);white-space:nowrap">${escHtml(it.part)}</td>
                  <td style="min-width:130px;max-width:200px;white-space:normal;">${escHtml(it.name)}</td>
                  <td class="num">${b.is_mach ? "--" : fmtVal(it.plan_v)}</td>
                  <td class="num" style="font-weight:700">${b.is_mach ? "--" : fmtVal(it.act_v)}</td>
                  <td class="num" style="color:${b.is_mach ? 'var(--text-muted)' : idvCol};font-weight:800">${b.is_mach ? "--" : ((it.delta_v >= 0 ? "+" : "") + fmtVal(it.delta_v))}</td>
                  <td class="num">${fmtQty(it.plan_q)}</td>
                  <td class="num" style="font-weight:700">${fmtQty(it.act_q)}</td>
                  <td class="num" style="color:${idqCol};font-weight:800">${it.delta_q >= 0 ? "+" : ""}${fmtQty(it.delta_q)}</td>
                  <td class="center">${pCatHtml}</td>
                  <td class="wrap-cell">${pIssHtml}</td>
                  <td class="wrap-cell">${pActHtml}</td>
                  <td style="white-space:nowrap">${pRespTgt}</td>
                  <td class="center">${pRecEsc}</td>
                  <td class="center" style="white-space:nowrap">${btn4mHtml}</td>
                </tr>
              `;
            });
          }

          tb.innerHTML += `
            <tr class="dr-drill-wrap">
              <td colspan="10">
                <div class="dr-drill-inner">
                  <!-- Part A: MiniFactory Overall 4M Deviations -->
                  <div class="dr-mf-4m-box">
                    <div class="dr-drill-sec-hdr">
                      <span>📌 ${escHtml(b.mf)} — MiniFactory Overall 4M Deviations (${STATE.dr4MDateOnly ? escHtml(b.dmy) + ' • ' : ''}${b.mf_devs.length})</span>
                      <button class="btn-log" onclick="event.stopPropagation();openNew4MModal('${mfKey}','MF','${mfEscJs}','ALL','Mini Factory Summary','${escHtml(b.date)}')">+ Add MF 4M</button>
                    </div>
                    <table class="data-grid">
                      <thead>
                        <tr>
                          <th class="center" style="width:90px;">4M Category</th>
                          <th>Issues (Root Cause)</th>
                          <th>Action Taken</th>
                          <th style="width:125px;">Responsible</th>
                          <th style="width:95px;">Target Date</th>
                          <th class="center" style="width:85px;">Recoverable?</th>
                          <th class="center" style="width:130px;">Escalation / Status</th>
                          <th class="center" style="width:65px;">Edit</th>
                        </tr>
                      </thead>
                      <tbody>${mf4mRowsHtml}</tbody>
                    </table>
                  </div>

                  <!-- Part B: Product-Level Plan vs Actual + 4M Deviations -->
                  <div>
                    <div class="dr-drill-sec-hdr">
                      <span>🔎 ${escHtml(b.mf)} — Product-Level Drill-Down &amp; 4M Deviations (${escHtml(b.dmy)})</span>
                      <div style="display:flex;align-items:center;gap:6px;">
                        <button class="btn-xs" style="${STATE.drNegOnly ? 'background:#9b2c2c;color:#fff;border-color:#9b2c2c;' : 'background:#fdf2f2;color:#9b2c2c;border-color:#f5c2c7;'}" onclick="event.stopPropagation();toggleDailyReportNegOnly(!STATE.drNegOnly)">${STATE.drNegOnly ? 'Showing Negative Only (<0) • Show All' : 'Filter: Negative Only (<0)'}</button>
                        <span class="pill ${STATE.drNegOnly ? 'red' : 'blue'}">${STATE.drNegOnly ? (b.items.length + ' Negative of ' + (b.total_active_count || b.items.length)) : (b.items.length + ' Products')} • ${b.prod_dev_count} Product 4M Issues</span>
                      </div>
                    </div>
                    <div style="overflow-x:auto;">
                      <table class="data-grid">
                        <thead>
                          <tr>
                            <th>Product No.</th>
                            <th>Product Name</th>
                            <th class="num">Day Plan (Val)</th>
                            <th class="num">Day Actual (Val)</th>
                            <th class="num">Delta (Val)</th>
                            <th class="num">Day Plan (Qty)</th>
                            <th class="num">Day Actual (Qty)</th>
                            <th class="num">Delta (Qty)</th>
                            <th class="center">4M</th>
                            <th>Issues (Root Cause)</th>
                            <th>Action Taken</th>
                            <th>Owner / Target</th>
                            <th class="center">Rec. / Esc.</th>
                            <th class="center">4M Input</th>
                          </tr>
                        </thead>
                        <tbody>${prodRowsHtml}</tbody>
                      </table>
                    </div>
                  </div>
                </div>
              </td>
            </tr>
          `;
        }
      });

      const tDV = tAV - tPV;
      const tDQ = tAQ - tPQ;
      const totAchV = tPV > 0 ? (tAV / tPV * 100) : (tAV > 0 ? 100 : 0);
      const totAchQ = tPQ > 0 ? (tAQ / tPQ * 100) : (tAQ > 0 ? 100 : 0);
      const totAchCls = totAchV >= 95 ? "green" : (totAchV >= 80 ? "amber" : "red");
      const totMF4M = seenMFDevIds.size;
      const totProd4M = seenProdDevIds.size;
      const totAll4M = totMF4M + totProd4M;

      // Update Tab 9 Executive KPI Cards
      const elValAch = document.getElementById("dr-kpi-val-ach");
      if (elValAch) {
        elValAch.textContent = `${totAchV.toFixed(1)}% Ach`;
        elValAch.className = `pill ${totAchCls}`;
      }
      if (document.getElementById("dr-kpi-val-main")) {
        document.getElementById("dr-kpi-val-main").textContent = fmtVal(tAV);
        document.getElementById("dr-kpi-val-plan").textContent = `Plan: ${fmtVal(tPV)}`;
        document.getElementById("dr-kpi-val-date").textContent = STATE.drMode === "MTD" ? `MTD (${selDisp})` : selDisp;
        const vBar = document.getElementById("dr-kpi-val-bar");
        if (vBar) {
          vBar.style.width = `${Math.min(100, Math.max(0, totAchV))}%`;
          vBar.style.background = totAchV >= 95 ? "var(--green)" : (totAchV >= 80 ? "var(--amber)" : "var(--red)");
        }
      }
      if (document.getElementById("dr-kpi-dval-main")) {
        const dvEl = document.getElementById("dr-kpi-dval-main");
        dvEl.textContent = `${tDV >= 0 ? "+" : ""}${fmtVal(tDV)}`;
        dvEl.style.color = tDV < 0 ? "var(--red)" : "var(--green)";
        const dvCard = document.getElementById("dr-kpi-card-dval");
        if (dvCard) dvCard.className = `dr-kpi-card ${tDV < 0 ? "red" : "green"}`;
        document.getElementById("dr-kpi-unit-lbl").textContent = scaleUnitLabel();
      }
      if (document.getElementById("dr-kpi-qty-main")) {
        const qCls = totAchQ >= 95 ? "green" : (totAchQ >= 80 ? "amber" : "red");
        const qAchEl = document.getElementById("dr-kpi-qty-ach");
        qAchEl.textContent = `${totAchQ.toFixed(1)}% Ach`;
        qAchEl.className = `pill ${qCls}`;
        document.getElementById("dr-kpi-qty-main").textContent = `${fmtQty(tAQ)} Nos`;
        document.getElementById("dr-kpi-qty-plan").textContent = `Plan: ${fmtQty(tPQ)} Nos`;
        const qdEl = document.getElementById("dr-kpi-qty-delta");
        qdEl.textContent = `Delta: ${tDQ >= 0 ? "+" : ""}${fmtQty(tDQ)}`;
        qdEl.style.color = tDQ < 0 ? "var(--red)" : "var(--green)";
        const qBar = document.getElementById("dr-kpi-qty-bar");
        if (qBar) {
          qBar.style.width = `${Math.min(100, Math.max(0, totAchQ))}%`;
          qBar.style.background = totAchQ >= 95 ? "var(--green)" : (totAchQ >= 80 ? "var(--amber)" : "var(--red)");
        }
      }
      if (document.getElementById("dr-kpi-4m-main")) {
        const fLbl = STATE.m4StatusFilter === "CLOSED" ? "Closed" : (STATE.m4StatusFilter === "ALL" ? "All" : "Open");
        document.getElementById("dr-kpi-4m-filter-pill").textContent = STATE.dr4MDateOnly ? `${fLbl} • Day Only` : `${fLbl} • All Dates`;
        document.getElementById("dr-kpi-4m-main").textContent = `${totAll4M} Issue${totAll4M === 1 ? "" : "s"}`;
        document.getElementById("dr-kpi-4m-split").textContent = `MF: ${totMF4M} • Product: ${totProd4M}`;
        const escEl = document.getElementById("dr-kpi-4m-esc");
        escEl.textContent = `Escalated: ${seenEscIds.size}`;
        escEl.style.color = seenEscIds.size > 0 ? "var(--red)" : "var(--text-muted)";
      }

      tf.innerHTML = `
        <tr>
          <td>${STATE.drMode === "MTD" ? "MTD" : escHtml(selDisp)}</td>
          <td>TOTAL</td>
          <td class="num">${fmtVal(tPV)}</td>
          <td class="num">${fmtVal(tAV)}</td>
          <td class="num" style="color:${tDV < 0 ? 'var(--red)' : 'var(--green)'}">${tDV >= 0 ? "+" : ""}${fmtVal(tDV)}</td>
          <td class="num">${fmtQty(tPQ)}</td>
          <td class="num">${fmtQty(tAQ)}</td>
          <td class="num" style="color:${tDQ < 0 ? 'var(--red)' : 'var(--green)'}">${tDQ >= 0 ? "+" : ""}${fmtQty(tDQ)}</td>
          <td class="num"><span class="pill ${totAchCls}">${totAchV.toFixed(1)}%</span></td>
          <td class="center"><span class="pill ${totAll4M > 0 ? 'amber' : 'green'}">${totAll4M} Total</span></td>
        </tr>
      `;
      renderTodayPlanSection();
    }

    function exportDailyReportSummaryCSV() {
      const blocks = buildDailyReportData();
      const rows = [["Date", "MiniFactory", "Day Plan (Value)", "Day Actual (Value)", "Delta (Value)", "Day Plan (Qty)", "Day Actual (Qty)", "Delta (Qty)", "Ach %", "MF 4M Issues", "Product 4M Issues"]];
      blocks.forEach(b => {
        rows.push([
          b.dmy, b.mf,
          b.is_mach ? "" : b.plan_v.toFixed(2),
          b.is_mach ? "" : b.act_v.toFixed(2),
          b.is_mach ? "" : b.delta_v.toFixed(2),
          b.plan_q.toFixed(0), b.act_q.toFixed(0), b.delta_q.toFixed(0),
          b.eff_ach.toFixed(1) + "%",
          (b.mf_devs || []).length,
          b.prod_dev_count || 0
        ]);
      });
      const csv = rows.map(r => r.map(x => `"${String(x ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `Daily_Report_Summary_${fmtDRDateDMY(STATE.selectedDate || "Report")}.csv`;
      a.click();
    }

    function exportDailyReportDetailCSV() {
      const blocks = buildDailyReportData();
      const rows = [[
        "Date", "MiniFactory", "Level", "Product No.", "Product Name",
        "Day Plan (Value)", "Day Actual (Value)", "Delta (Value)",
        "Day Plan (Qty)", "Day Actual (Qty)", "Delta (Qty)",
        "4M Category", "Issues (Root Cause)", "Action Taken", "Responsible", "Target Date", "Recoverable", "Escalation", "Status"
      ]];
      blocks.forEach(b => {
        (b.mf_devs || []).forEach(d => {
          rows.push([
            b.dmy, b.mf, "MF Overall", "ALL", "All Products (Common)",
            b.is_mach ? "" : b.plan_v.toFixed(2), b.is_mach ? "" : b.act_v.toFixed(2), b.is_mach ? "" : b.delta_v.toFixed(2),
            b.plan_q.toFixed(0), b.act_q.toFixed(0), b.delta_q.toFixed(0),
            d["4M Category"] || "", d["Issues"] || "", d["Action Taken"] || "", d["Responsible"] || "",
            d["Target Date"] || "", d["Recoverable"] || "", d["Escalation"] || "None", d["Status"] || "Open"
          ]);
        });
        b.items.forEach(it => {
          const d = (it.devs && it.devs[0]) || {};
          rows.push([
            b.dmy, b.mf, "Product", it.part, it.name,
            b.is_mach ? "" : it.plan_v.toFixed(2),
            b.is_mach ? "" : it.act_v.toFixed(2),
            b.is_mach ? "" : it.delta_v.toFixed(2),
            it.plan_q.toFixed(0), it.act_q.toFixed(0), it.delta_q.toFixed(0),
            d["4M Category"] || "", d["Issues"] || "", d["Action Taken"] || "", d["Responsible"] || "",
            d["Target Date"] || "", d["Recoverable"] || "", d["Escalation"] || "", d["Status"] || ""
          ]);
        });
      });
      const csv = rows.map(r => r.map(x => `"${String(x ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `Daily_Report_MF_Drilldown_4M_${fmtDRDateDMY(STATE.selectedDate || "Report")}.csv`;
      a.click();
    }

    // --------------------------------------------------------------------------
    // TODAY'S PRODUCTION PLAN & MORNING MEETING ESCALATIONS ENGINE
    // --------------------------------------------------------------------------
    function setDailyReportSubView(viewMode) {
      STATE.drSubView = viewMode || "YESTERDAY";
      const showYest = STATE.drSubView === "YESTERDAY" || STATE.drSubView === "BOTH";
      const showToday = STATE.drSubView === "TODAY" || STATE.drSubView === "BOTH";

      const bY = document.getElementById("btn-dr-sub-yest");
      const bT = document.getElementById("btn-dr-sub-today");
      const bB = document.getElementById("btn-dr-sub-both");
      if (bY) bY.className = "dr-seg-btn" + (STATE.drSubView === "YESTERDAY" ? " active" : "");
      if (bT) bT.className = "dr-seg-btn" + (STATE.drSubView === "TODAY" ? " active-today" : "");
      if (bB) bB.className = "dr-seg-btn" + (STATE.drSubView === "BOTH" ? " active-both" : "");

      const secY = document.getElementById("sec-dr-yesterday");
      const secT = document.getElementById("sec-dr-today");
      const yTools = document.getElementById("dr-yest-tools");
      const tTools = document.getElementById("dr-today-tools");
      const yBanner = document.getElementById("dr-yest-sec-banner");

      if (secY) secY.style.display = showYest ? "block" : "none";
      if (secT) secT.style.display = showToday ? "block" : "none";
      if (yTools) yTools.style.display = showYest ? "flex" : "none";
      if (tTools) tTools.style.display = showToday ? "flex" : "none";
      if (yBanner) yBanner.style.display = STATE.drSubView === "BOTH" ? "flex" : "none";

      renderDailyReportTab();
    }

    function onTodayPlanDateChange(newDate) {
      STATE.todayPlanDate = newDate;
      renderTodayPlanSection();
    }

    function setTodayEscStatusFilter(st) {
      STATE.todayEscFilter = st || "OPEN";
      renderTodayPlanSection();
    }

    function matchesTodayEscFilter(e) {
      const f = STATE.todayEscFilter || "OPEN";
      const st = String(e?.["Status"] || "Escalated").trim().toLowerCase();
      if (f === "ALL") return true;
      if (f === "RESOLVED") return st === "resolved";
      return st !== "resolved";
    }

    function toggleTodayPlanMF(mfKey) {
      const idx = STATE.todayExpanded.indexOf(mfKey);
      if (idx >= 0) STATE.todayExpanded.splice(idx, 1);
      else STATE.todayExpanded.push(mfKey);
      renderTodayPlanSection();
    }

    function expandCollapseTodayPlan(open) {
      if (!open) {
        STATE.todayExpanded = [];
        renderTodayPlanSection();
        return;
      }
      const dataObj = buildTodayPlanData();
      STATE.todayExpanded = dataObj.blocks.map(b => b.key);
      renderTodayPlanSection();
    }

    function buildTodayPlanData() {
      const planDate = STATE.todayPlanDate || DATA.meta.default_today_date || STATE.selectedDate || "";
      const dmy = fmtDRDateDMY(planDate);
      const totWorkDays = Math.max(1, Number(DATA.meta.total_working_days || 25));
      const calRec = CAL_MAP[planDate];
      const isWorking = calRec ? Number(calRec.is_working || 0) : 1;

      const evMap = {};
      (DATA.daily_events || []).forEach(ev => {
        if (ev.date !== planDate) return;
        const pQ = Number(ev.sheet_plan_q ?? ev.plan_q ?? 0);
        if (!evMap[ev.part]) evMap[ev.part] = { pq: 0, sa: 0, sb: 0, sc: 0 };
        evMap[ev.part].pq += pQ;
        evMap[ev.part].sa += Number(ev.shift_a || 0);
        evMap[ev.part].sb += Number(ev.shift_b || 0);
        evMap[ev.part].sc += Number(ev.shift_c || 0);
      });

      const q = (document.getElementById("inp-dr-search")?.value || "").trim().toLowerCase();
      const baseMFOrder = ["MF1", "MF2", "MF3", "Machining"];
      const prods = (DATA.products || []).filter(p => matchesMFAndLine(p.mf, p.line));

      const dateEscs = (TODAY_ESC_LIST || []).filter(e => {
        if (planDate && e.Plan_Date && e.Plan_Date !== planDate) return false;
        if (!matchesTodayEscFilter(e)) return false;
        if (STATE.mf !== "ALL" && drNormMFName(e["Mini Factory"]) !== drNormMFName(STATE.mf)) return false;
        if (q) {
          const hay = `${e["Mini Factory"]} ${e["Product Number"]} ${e["Product Name"]} ${e["Risk Category"]} ${e["Issue / Bottleneck"]} ${e["Management Intervention"]} ${e["Escalated To"]} ${e["Action Owner"]}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      const prioRank = { "Critical": 0, "High": 1, "Medium": 2 };
      dateEscs.sort((a, b) => (prioRank[a.Priority] ?? 3) - (prioRank[b.Priority] ?? 3));

      const mfBuckets = {};
      baseMFOrder.forEach(m => {
        if (STATE.mf !== "ALL" && drNormMFName(STATE.mf) !== m) return;
        mfBuckets[m] = {
          key: `TP::${planDate}::${m}`,
          date: planDate,
          dmy,
          mf: m,
          is_mach: m === "Machining",
          plan_v: 0, plan_q: 0,
          shift_a: 0, shift_b: 0, shift_c: 0,
          mf_escs: dateEscs.filter(e => drNormMFName(e["Mini Factory"]) === m && (e.Level === "MF" || !e["Product Number"] || e["Product Number"] === "ALL")),
          prod_esc_count: 0,
          crit_count: 0,
          items: []
        };
      });

      prods.forEach(p => {
        const mfName = drNormMFName(p.mf);
        if (!mfBuckets[mfName]) {
          if (STATE.mf !== "ALL" && drNormMFName(STATE.mf) !== mfName) return;
          mfBuckets[mfName] = {
            key: `TP::${planDate}::${mfName}`,
            date: planDate,
            dmy,
            mf: mfName,
            is_mach: isMachiningMF(mfName),
            plan_v: 0, plan_q: 0,
            shift_a: 0, shift_b: 0, shift_c: 0,
            mf_escs: dateEscs.filter(e => drNormMFName(e["Mini Factory"]) === mfName && (e.Level === "MF" || !e["Product Number"] || e["Product Number"] === "ALL")),
            prod_esc_count: 0,
            crit_count: 0,
            items: []
          };
        }
        const b = mfBuckets[mfName];
        const ev = evMap[p.part] || { pq: 0, sa: 0, sb: 0, sc: 0 };
        const pq = b.is_mach ? (isWorking ? (Number(p.tot_month_plan_q || 0) / totWorkDays) : 0) : ev.pq;
        const pv = b.is_mach ? 0 : pq * Number(p.unit_price || 0);
        const pEscs = dateEscs.filter(e => drNormMFName(e["Mini Factory"]) === mfName && String(e["Product Number"] || "").trim() === String(p.part).trim());

        if (q) {
          const escHay = pEscs.map(e => `${e["Risk Category"]} ${e["Issue / Bottleneck"]} ${e["Management Intervention"]} ${e["Escalated To"]}`).join(" ");
          const hay = `${mfName} ${p.part} ${p.name} ${p.line || ""} ${escHay}`.toLowerCase();
          if (!hay.includes(q)) return;
        }

        b.plan_q += pq;
        b.plan_v += pv;
        b.shift_a += ev.sa;
        b.shift_b += ev.sb;
        b.shift_c += ev.sc;

        if (pq > 0 || pEscs.length > 0) {
          if (pEscs.length > 0) b.prod_esc_count += pEscs.length;
          b.items.push({
            part: p.part,
            name: p.name,
            line: p.line || "",
            price: Number(p.unit_price || 0),
            plan_v: pv,
            plan_q: pq,
            shift_a: ev.sa,
            shift_b: ev.sb,
            shift_c: ev.sc,
            escs: pEscs
          });
        }
      });

      const blocks = Object.values(mfBuckets);
      blocks.forEach(b => {
        b.crit_count = b.mf_escs.filter(e => e.Priority === "Critical").length +
          b.items.reduce((acc, it) => acc + it.escs.filter(e => e.Priority === "Critical").length, 0);
        // Put escalated products first, then largest plan value / qty
        b.items.sort((a, c) => (c.escs.length - a.escs.length) || (c.plan_v - a.plan_v) || (c.plan_q - a.plan_q));
      });

      return { planDate, dmy, blocks, allEscs: dateEscs };
    }

    function renderTodayPlanSection() {
      const tb = document.getElementById("tb-today-plan");
      const tf = document.getElementById("tf-today-plan");
      const tbEsc = document.getElementById("tb-tp-esc-queue");
      if (!tb || !tf || !tbEsc) return;

      const { planDate, dmy, blocks, allEscs } = buildTodayPlanData();
      const bTitle = document.getElementById("tp-banner-title");
      if (bTitle) bTitle.textContent = `TODAY'S PRODUCTION PLAN & MORNING ESCALATIONS — ${dmy} (Source: Production Plan.xlsx)`;

      // 1. Render Active Escalations Queue
      const escHdr = document.getElementById("tp-esc-board-title");
      if (escHdr) {
        const fLbl = STATE.todayEscFilter === "RESOLVED" ? "RESOLVED" : (STATE.todayEscFilter === "ALL" ? "ALL" : "ACTIVE");
        escHdr.textContent = `📋 ${fLbl} ESCALATIONS REQUIRING MANAGEMENT INTERVENTION — ${dmy} (${allEscs.length})`;
      }

      if (!allEscs.length) {
        tbEsc.innerHTML = `<tr><td colspan="10" class="center" style="padding:12px;color:var(--green);font-weight:700;">No escalations logged for ${escHtml(dmy)} under current filter. Production team can click "+ Raise New Escalation" or "+ Escalate" on any MiniFactory/Product row below.</td></tr>`;
      } else {
        tbEsc.innerHTML = allEscs.map(e => {
          const stVal = e.Status || "Escalated";
          const stCls = stVal === "Resolved" ? "st-Resolved" : (stVal.includes("Progress") ? "st-Progress" : "st-Escalated");
          const pDisp = (!e["Product Number"] || e["Product Number"] === "ALL")
            ? `<span class="pill blue">MF Overall</span>`
            : `<div style="font-weight:800;color:var(--blue)">${escHtml(e["Product Number"])}</div><div style="font-size:9.5px;color:var(--text-muted)">${escHtml(e["Product Name"] || "")}</div>`;
          return `
            <tr>
              <td class="center"><span class="prio-${escHtml(e.Priority || 'High')}">${escHtml(e.Priority || 'High')}</span></td>
              <td><span class="dr-mf-pill ${drMFPillClass(drNormMFName(e['Mini Factory']))}" style="font-size:10px;padding:1px 6px;">${escHtml(drNormMFName(e["Mini Factory"]))}</span></td>
              <td>${pDisp}</td>
              <td class="center"><span class="m4-badge m4-${escHtml((e['Risk Category'] || 'Material').split(' ')[0])}">${escHtml(e["Risk Category"] || "--")}</span></td>
              <td class="wrap-cell" style="font-weight:700">${escHtml(e["Issue / Bottleneck"] || "--")}</td>
              <td class="wrap-cell" style="color:var(--navy);font-weight:700">${escHtml(e["Management Intervention"] || "--")}</td>
              <td><span class="esc-badge">${escHtml(e["Escalated To"] || "Plant Head")}</span></td>
              <td style="white-space:nowrap"><div style="font-weight:700">${escHtml(e["Action Owner"] || "--")}</div><div style="font-size:9.5px;color:var(--text-muted)">ETA: ${escHtml(e["Target Time"] || "--")}</div></td>
              <td class="center"><span class="${stCls}">${escHtml(stVal)}</span></td>
              <td class="center" style="white-space:nowrap">
                <button class="btn-edit" onclick="openEditTodayEscModal('${escHtml(e.Esc_ID)}')">Edit</button>
                ${stVal !== "Resolved" ? `<button class="btn-xs" style="background:var(--green);color:#fff;border-color:var(--green);" onclick="quickResolveTodayEsc('${escHtml(e.Esc_ID)}')" title="Mark Resolved">✓</button>` : ""}
              </td>
            </tr>
          `;
        }).join("");
      }

      // 2. Render Today's Plan by MiniFactory Table with Drill-Down
      tb.innerHTML = "";
      let tPV = 0, tPQ = 0, tSA = 0, tSB = 0, tSC = 0, totProds = 0, mfAtRisk = 0;

      blocks.forEach(b => {
        if (!b.is_mach) tPV += b.plan_v;
        tPQ += b.plan_q;
        tSA += b.shift_a;
        tSB += b.shift_b;
        tSC += b.shift_c;
        totProds += b.items.length;

        const mCnt = (b.mf_escs || []).length;
        const pCnt = b.prod_esc_count || 0;
        const totE = mCnt + pCnt;
        if (totE > 0) mfAtRisk++;

        const isOpen = STATE.todayExpanded.includes(b.key);
        const icon = isOpen ? "▾" : "▸";
        const mfEscJs = b.mf.replace(/'/g, "\\'");

        const readyHtml = totE > 0
          ? `<span class="pill ${b.crit_count > 0 ? 'red' : 'amber'}" style="font-size:10px;padding:2px 8px;">${b.crit_count > 0 ? b.crit_count + ' Critical • ' : ''}${totE} Escalated</span>`
          : `<span class="pill green" style="font-size:10px;padding:2px 8px;">✓ Ready / Clear</span>`;

        tb.innerHTML += `
          <tr class="dr-mf-row ${isOpen ? 'dr-expanded-row' : ''}" onclick="toggleTodayPlanMF('${escHtml(b.key)}')">
            <td style="font-weight:700;white-space:nowrap">${escHtml(b.dmy)}</td>
            <td class="dr-mf-cell">
              <span class="dr-toggle-icon">${icon}</span>
              <span class="dr-mf-pill ${drMFPillClass(b.mf)}">${escHtml(b.mf)}</span>
              <span style="font-size:10px;color:var(--text-muted);font-weight:700;margin-left:4px;">(${b.items.length})</span>
            </td>
            <td class="num" style="color:var(--blue);font-weight:800">${b.is_mach ? "--" : fmtVal(b.plan_v)}</td>
            <td class="num" style="font-weight:900">${fmtQty(b.plan_q)}</td>
            <td class="num">${fmtQty(b.shift_a)}</td>
            <td class="num">${fmtQty(b.shift_b)}</td>
            <td class="num">${fmtQty(b.shift_c)}</td>
            <td class="center" style="white-space:nowrap">${readyHtml}</td>
            <td class="center" style="white-space:nowrap">
              <button class="btn-esc-soft" onclick="event.stopPropagation();openNewTodayEscModal('MF','${mfEscJs}','ALL','All Products (Common)')">+ Escalate</button>
            </td>
          </tr>
        `;

        if (isOpen) {
          // A. MF-Level Escalations
          let mfEscRows = "";
          if (!b.mf_escs.length) {
            mfEscRows = `<tr><td colspan="8" class="center" style="padding:8px;color:var(--text-muted)">No MiniFactory-level escalations raised for ${escHtml(b.mf)} on ${escHtml(b.dmy)}.</td></tr>`;
          } else {
            b.mf_escs.forEach(e => {
              const stVal = e.Status || "Escalated";
              const stCls = stVal === "Resolved" ? "st-Resolved" : (stVal.includes("Progress") ? "st-Progress" : "st-Escalated");
              mfEscRows += `
                <tr>
                  <td class="center"><span class="prio-${escHtml(e.Priority || 'High')}">${escHtml(e.Priority || 'High')}</span></td>
                  <td class="center"><span class="m4-badge m4-${escHtml((e['Risk Category'] || 'Material').split(' ')[0])}">${escHtml(e["Risk Category"] || "--")}</span></td>
                  <td class="wrap-cell" style="font-weight:700">${escHtml(e["Issue / Bottleneck"] || "--")}</td>
                  <td class="wrap-cell" style="color:var(--navy);font-weight:700">${escHtml(e["Management Intervention"] || "--")}</td>
                  <td><span class="esc-badge">${escHtml(e["Escalated To"] || "Plant Head")}</span></td>
                  <td>${escHtml(e["Action Owner"] || "--")} <div style="font-size:9.5px;color:var(--text-muted)">ETA: ${escHtml(e["Target Time"] || "--")}</div></td>
                  <td class="center"><span class="${stCls}">${escHtml(stVal)}</span></td>
                  <td class="center"><button class="btn-edit" onclick="event.stopPropagation();openEditTodayEscModal('${escHtml(e.Esc_ID)}')">Edit</button></td>
                </tr>
              `;
            });
          }

          // B. Product-Level Today's Plan + Escalation Rows
          let prodRows = "";
          if (!b.items.length) {
            prodRows = `<tr><td colspan="13" class="center" style="padding:10px;color:var(--text-muted)">No planned products found in Production Plan.xlsx for ${escHtml(b.mf)} on ${escHtml(b.dmy)}.</td></tr>`;
          } else {
            b.items.forEach(it => {
              const e0 = it.escs && it.escs.length ? it.escs[0] : null;
              const pNoEsc = String(it.part || "").replace(/'/g, "\\'");
              const pNmEsc = String(it.name || "").replace(/'/g, "\\'");
              const stVal = e0 ? (e0.Status || "Escalated") : "";
              const stCls = stVal === "Resolved" ? "st-Resolved" : (stVal.includes("Progress") ? "st-Progress" : "st-Escalated");
              const actBtns = e0
                ? `<button class="btn-edit" onclick="event.stopPropagation();openEditTodayEscModal('${escHtml(e0.Esc_ID)}')">Edit</button>
                   <button class="btn-esc-soft" onclick="event.stopPropagation();openNewTodayEscModal('PART','${mfEscJs}','${pNoEsc}','${pNmEsc}')">+Esc</button>`
                : `<button class="btn-esc-soft" onclick="event.stopPropagation();openNewTodayEscModal('PART','${mfEscJs}','${pNoEsc}','${pNmEsc}')">+ Escalate</button>`;

              prodRows += `
                <tr ${e0 ? 'style="background:rgba(239,68,68,0.05);"' : ''}>
                  <td style="font-weight:800;color:var(--blue);white-space:nowrap">${escHtml(it.part)}</td>
                  <td style="min-width:130px;max-width:200px;white-space:normal;">${escHtml(it.name)}</td>
                  <td class="num" style="color:var(--blue);font-weight:700">${b.is_mach ? "--" : fmtVal(it.plan_v)}</td>
                  <td class="num" style="font-weight:800">${fmtQty(it.plan_q)}</td>
                  <td class="num">${fmtQty(it.shift_a)}</td>
                  <td class="num">${fmtQty(it.shift_b)}</td>
                  <td class="num">${fmtQty(it.shift_c)}</td>
                  <td class="center">${e0 ? `<span class="prio-${escHtml(e0.Priority || 'High')}">${escHtml(e0.Priority)}</span><div style="font-size:9px;margin-top:2px;font-weight:700">${escHtml(e0["Risk Category"] || "")}</div>` : `<span style="color:var(--green);font-weight:700;">OK</span>`}</td>
                  <td class="wrap-cell">${e0 ? escHtml(e0["Issue / Bottleneck"] || "--") : `<span style="color:var(--text-muted)">--</span>`}</td>
                  <td class="wrap-cell" style="font-weight:700">${e0 ? escHtml(e0["Management Intervention"] || "--") : `<span style="color:var(--text-muted)">--</span>`}</td>
                  <td>${e0 ? `<span class="esc-badge">${escHtml(e0["Escalated To"] || "--")}</span><div style="font-size:9.5px;color:var(--text-muted)">${escHtml(e0["Action Owner"] || "")} ${e0["Target Time"] ? '• ' + escHtml(e0["Target Time"]) : ''}</div>` : `<span style="color:var(--text-muted)">--</span>`}</td>
                  <td class="center">${e0 ? `<span class="${stCls}">${escHtml(stVal)}</span>` : `<span style="color:var(--text-muted)">--</span>`}</td>
                  <td class="center" style="white-space:nowrap">${actBtns}</td>
                </tr>
              `;
            });
          }

          tb.innerHTML += `
            <tr class="dr-drill-wrap">
              <td colspan="9">
                <div class="dr-drill-inner" style="border-left-color:#486581;">
                  <div class="dr-mf-4m-box" style="border-left-color:#5b7a9d;">
                    <div class="dr-drill-sec-hdr" style="color:#334e68;">
                      <span>📋 ${escHtml(b.mf)} — MiniFactory Overall Morning Escalations (${b.mf_escs.length})</span>
                      <button class="btn-esc-primary" onclick="event.stopPropagation();openNewTodayEscModal('MF','${mfEscJs}','ALL','All Products (Common)')">+ Add MF Escalation</button>
                    </div>
                    <table class="data-grid">
                      <thead>
                        <tr>
                          <th class="center" style="width:80px;">Priority</th>
                          <th class="center" style="width:100px;">Category</th>
                          <th>Issue / Bottleneck</th>
                          <th>Management Intervention Needed</th>
                          <th style="width:125px;">Escalated To</th>
                          <th style="width:125px;">Owner / ETA</th>
                          <th class="center" style="width:105px;">Status</th>
                          <th class="center" style="width:65px;">Edit</th>
                        </tr>
                      </thead>
                      <tbody>${mfEscRows}</tbody>
                    </table>
                  </div>

                  <div>
                    <div class="dr-drill-sec-hdr">
                      <span>📋 ${escHtml(b.mf)} — Product-Level Today's Plan &amp; Escalations (${escHtml(b.dmy)})</span>
                      <span class="pill blue">${b.items.length} Planned Products • ${b.prod_esc_count} Product Escalations</span>
                    </div>
                    <div style="overflow-x:auto;">
                      <table class="data-grid">
                        <thead>
                          <tr>
                            <th>Product No.</th>
                            <th>Product Name</th>
                            <th class="num">Plan (Val)</th>
                            <th class="num">Plan (Qty)</th>
                            <th class="num">Shift A</th>
                            <th class="num">Shift B</th>
                            <th class="num">Shift C</th>
                            <th class="center">Risk</th>
                            <th>Issue / Bottleneck</th>
                            <th>Management Intervention</th>
                            <th>Escalated To / Owner</th>
                            <th class="center">Status</th>
                            <th class="center">Escalate</th>
                          </tr>
                        </thead>
                        <tbody>${prodRows}</tbody>
                      </table>
                    </div>
                  </div>
                </div>
              </td>
            </tr>
          `;
        }
      });

      const critAll = allEscs.filter(e => e.Priority === "Critical").length;
      const mfEscCnt = allEscs.filter(e => e.Level === "MF" || !e["Product Number"] || e["Product Number"] === "ALL").length;
      const prodEscCnt = allEscs.length - mfEscCnt;

      if (document.getElementById("tp-kpi-date-pill")) {
        document.getElementById("tp-kpi-date-pill").textContent = dmy;
        document.getElementById("tp-kpi-val-main").textContent = fmtVal(tPV);
        document.getElementById("tp-kpi-unit-lbl").textContent = scaleUnitLabel();
        document.getElementById("tp-kpi-prod-cnt").textContent = `${totProds} Products`;
        document.getElementById("tp-kpi-qty-main").textContent = `${fmtQty(tPQ)} Nos`;
        document.getElementById("tp-kpi-shift-split").textContent = `Shift A: ${fmtQty(tSA)} • B: ${fmtQty(tSB)} • C: ${fmtQty(tSC)}`;

        const rPill = document.getElementById("tp-kpi-risk-pill");
        rPill.textContent = mfAtRisk > 0 ? `${mfAtRisk} At Risk` : "All Clear";
        rPill.className = `pill ${mfAtRisk > 0 ? "amber" : "green"}`;
        document.getElementById("tp-kpi-risk-main").textContent = `${blocks.length - mfAtRisk}/${blocks.length} Clear`;
        document.getElementById("tp-kpi-card-risk").style.borderLeftColor = mfAtRisk > 0 ? "#b7791f" : "#3d8b7d";

        document.getElementById("tp-kpi-crit-pill").textContent = `${critAll} Critical`;
        document.getElementById("tp-kpi-esc-main").textContent = `${allEscs.length} Escalated`;
        document.getElementById("tp-kpi-esc-sub").textContent = `MF: ${mfEscCnt} • Product: ${prodEscCnt}`;
      }

      tf.innerHTML = `
        <tr>
          <td>${escHtml(dmy)}</td>
          <td>TOTAL (${blocks.length} MFs)</td>
          <td class="num">${fmtVal(tPV)}</td>
          <td class="num">${fmtQty(tPQ)}</td>
          <td class="num">${fmtQty(tSA)}</td>
          <td class="num">${fmtQty(tSB)}</td>
          <td class="num">${fmtQty(tSC)}</td>
          <td class="center"><span class="pill ${allEscs.length > 0 ? 'amber' : 'green'}">${allEscs.length > 0 ? allEscs.length + ' Escalated' : 'All Clear'}</span></td>
          <td></td>
        </tr>
      `;
    }

    // --------------------------------------------------------------------------
    // TODAY'S PLAN ESCALATION MODAL HANDLERS
    // --------------------------------------------------------------------------
    function populateTodayEscPartDropdown(mfNorm, selectedPart) {
      const sel = document.getElementById("te-part-sel");
      if (!sel) return;
      sel.innerHTML = `<option value="ALL">ALL — All Products (Common)</option>`;
      const planDate = document.getElementById("te-date")?.value || STATE.todayPlanDate || "";
      const todayPartsSet = new Set(
        (DATA.daily_events || [])
          .filter(ev => ev.date === planDate && Number(ev.sheet_plan_q ?? ev.plan_q ?? 0) > 0)
          .map(ev => ev.part)
      );

      const matching = (DATA.products || []).filter(p => !mfNorm || drNormMFName(p.mf) === drNormMFName(mfNorm));
      matching.sort((a, b) => (todayPartsSet.has(b.part) ? 1 : 0) - (todayPartsSet.has(a.part) ? 1 : 0) || a.part.localeCompare(b.part));

      matching.forEach(p => {
        const opt = document.createElement("option");
        opt.value = p.part;
        opt.textContent = `${todayPartsSet.has(p.part) ? '★ ' : ''}${p.part} — ${p.name}`;
        opt.dataset.prodName = p.name;
        sel.appendChild(opt);
      });
      sel.value = selectedPart && selectedPart !== "" ? selectedPart : "ALL";
    }

    function onTodayEscLevelChange() {
      const lvl = document.getElementById("te-level").value;
      const sel = document.getElementById("te-part-sel");
      if (lvl === "MF") {
        sel.value = "ALL";
        sel.disabled = true;
        document.getElementById("te-part").value = "ALL";
        document.getElementById("te-name").value = "All Products (Common)";
      } else {
        sel.disabled = false;
        onTodayEscPartSelectChange();
      }
    }

    function onTodayEscPartSelectChange() {
      const sel = document.getElementById("te-part-sel");
      const val = sel.value || "ALL";
      document.getElementById("te-part").value = val;
      if (val === "ALL") {
        document.getElementById("te-name").value = "All Products (Common)";
      } else {
        const opt = sel.options[sel.selectedIndex];
        document.getElementById("te-name").value = (opt && opt.dataset.prodName) ? opt.dataset.prodName : val;
      }
    }

    function openNewTodayEscModal(level, mfName, partNo, prodName) {
      const mfNorm = drNormMFName(mfName || "MF1");
      const pDate = STATE.todayPlanDate || DATA.meta.default_today_date || STATE.selectedDate || "";
      const initPart = (partNo && partNo !== "ALL") ? partNo : "ALL";

      document.getElementById("modal-te-title").textContent = `🚨 Escalate Issue for Management Intervention — ${mfNorm} (${fmtDRDateDMY(pDate)})`;
      document.getElementById("te-esc-id").value = "";
      document.getElementById("te-date").value = pDate;
      document.getElementById("te-mf").value = mfNorm;
      document.getElementById("te-level").value = initPart === "ALL" ? "MF" : "PART";
      populateTodayEscPartDropdown(mfNorm, initPart);
      document.getElementById("te-part-sel").disabled = (initPart === "ALL");
      document.getElementById("te-part").value = initPart;
      document.getElementById("te-name").value = initPart === "ALL" ? "All Products (Common)" : (prodName || initPart);
      document.getElementById("te-cat").value = "Material";
      document.getElementById("te-prio").value = "High";
      document.getElementById("te-issue").value = "";
      document.getElementById("te-interv").value = "";
      document.getElementById("te-esc-to").value = "Plant Head";
      document.getElementById("te-owner").value = "";
      document.getElementById("te-eta").value = "";
      document.getElementById("te-status").value = "Escalated";
      document.getElementById("btn-del-te").style.display = "none";
      document.getElementById("modal-today-esc").classList.add("open");
    }

    function openEditTodayEscModal(escId) {
      const ex = (TODAY_ESC_LIST || []).find(e => e.Esc_ID === escId);
      if (!ex) return;
      const mfNorm = drNormMFName(ex["Mini Factory"] || "MF1");
      const initPart = (ex["Product Number"] && ex["Product Number"] !== "ALL") ? ex["Product Number"] : "ALL";

      document.getElementById("modal-te-title").textContent = `Edit Morning Escalation — ${mfNorm}`;
      document.getElementById("te-esc-id").value = ex.Esc_ID;
      document.getElementById("te-date").value = ex.Plan_Date || STATE.todayPlanDate || "";
      document.getElementById("te-mf").value = mfNorm;
      document.getElementById("te-level").value = initPart === "ALL" ? "MF" : "PART";
      populateTodayEscPartDropdown(mfNorm, initPart);
      document.getElementById("te-part-sel").disabled = (initPart === "ALL");
      document.getElementById("te-part").value = initPart;
      document.getElementById("te-name").value = ex["Product Name"] || (initPart === "ALL" ? "All Products (Common)" : initPart);
      document.getElementById("te-cat").value = ex["Risk Category"] || "Material";
      document.getElementById("te-prio").value = ex.Priority || "High";
      document.getElementById("te-issue").value = ex["Issue / Bottleneck"] || "";
      document.getElementById("te-interv").value = ex["Management Intervention"] || "";
      document.getElementById("te-esc-to").value = ex["Escalated To"] || "Plant Head";
      document.getElementById("te-owner").value = ex["Action Owner"] || "";
      document.getElementById("te-eta").value = ex["Target Time"] || "";
      document.getElementById("te-status").value = ex.Status || "Escalated";
      document.getElementById("btn-del-te").style.display = "inline-block";
      document.getElementById("modal-today-esc").classList.add("open");
    }

    function closeTodayEscModal() {
      document.getElementById("modal-today-esc")?.classList.remove("open");
    }

    async function saveTodayEscModal() {
      let escId = document.getElementById("te-esc-id").value;
      if (!escId) escId = "MESC_" + Date.now();
      const lvl = document.getElementById("te-level").value;
      const payload = {
        "Esc_ID": escId,
        "Plan_Date": document.getElementById("te-date").value || STATE.todayPlanDate || "",
        "Level": lvl,
        "Mini Factory": document.getElementById("te-mf").value,
        "Product Number": lvl === "MF" ? "ALL" : (document.getElementById("te-part").value || "ALL"),
        "Product Name": lvl === "MF" ? "All Products (Common)" : (document.getElementById("te-name").value || ""),
        "Risk Category": document.getElementById("te-cat").value,
        "Priority": document.getElementById("te-prio").value,
        "Issue / Bottleneck": document.getElementById("te-issue").value.trim(),
        "Management Intervention": document.getElementById("te-interv").value.trim(),
        "Escalated To": document.getElementById("te-esc-to").value,
        "Action Owner": document.getElementById("te-owner").value.trim(),
        "Target Time": document.getElementById("te-eta").value.trim(),
        "Status": document.getElementById("te-status").value
      };

      const idx = TODAY_ESC_LIST.findIndex(e => e.Esc_ID === escId);
      if (idx >= 0) TODAY_ESC_LIST[idx] = payload;
      else TODAY_ESC_LIST.push(payload);
      renderTodayPlanSection();

      try {
        const res = await fetch("/api/save_today_esc", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
        if (res.ok) {
          closeTodayEscModal();
          return;
        }
      } catch (err) {
        localStorage.setItem("EXEC2_TODAY_ESC_CACHE", JSON.stringify(TODAY_ESC_LIST));
      }
      closeTodayEscModal();
    }

    async function quickResolveTodayEsc(escId) {
      const idx = TODAY_ESC_LIST.findIndex(e => e.Esc_ID === escId);
      if (idx < 0) return;
      TODAY_ESC_LIST[idx] = { ...TODAY_ESC_LIST[idx], Status: "Resolved" };
      renderTodayPlanSection();
      try {
        await fetch("/api/save_today_esc", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(TODAY_ESC_LIST[idx])
        });
      } catch (err) {
        localStorage.setItem("EXEC2_TODAY_ESC_CACHE", JSON.stringify(TODAY_ESC_LIST));
      }
    }

    async function deleteTodayEscModal() {
      const escId = document.getElementById("te-esc-id").value;
      if (!escId) return;
      TODAY_ESC_LIST = TODAY_ESC_LIST.filter(e => e.Esc_ID !== escId);
      renderTodayPlanSection();
      try {
        await fetch("/api/delete_today_esc", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ Esc_ID: escId })
        });
      } catch (err) {
        localStorage.setItem("EXEC2_TODAY_ESC_CACHE", JSON.stringify(TODAY_ESC_LIST));
      }
      closeTodayEscModal();
    }

    function exportTodayPlanCSV() {
      const { dmy, blocks } = buildTodayPlanData();
      const rows = [[
        "Plan Date", "MiniFactory", "Level", "Product No.", "Product Name",
        "Today Plan (Value)", "Today Plan (Qty)", "Shift A", "Shift B", "Shift C",
        "Priority", "Risk Category", "Issue / Bottleneck", "Management Intervention", "Escalated To", "Action Owner", "Target Time", "Status"
      ]];
      blocks.forEach(b => {
        (b.mf_escs || []).forEach(e => {
          rows.push([
            dmy, b.mf, "MF Overall", "ALL", "All Products (Common)",
            b.is_mach ? "" : b.plan_v.toFixed(2), b.plan_q.toFixed(0), b.shift_a.toFixed(0), b.shift_b.toFixed(0), b.shift_c.toFixed(0),
            e.Priority || "", e["Risk Category"] || "", e["Issue / Bottleneck"] || "", e["Management Intervention"] || "",
            e["Escalated To"] || "", e["Action Owner"] || "", e["Target Time"] || "", e.Status || ""
          ]);
        });
        b.items.forEach(it => {
          const e = (it.escs && it.escs[0]) || {};
          rows.push([
            dmy, b.mf, "Product", it.part, it.name,
            b.is_mach ? "" : it.plan_v.toFixed(2), it.plan_q.toFixed(0), it.shift_a.toFixed(0), it.shift_b.toFixed(0), it.shift_c.toFixed(0),
            e.Priority || "", e["Risk Category"] || "", e["Issue / Bottleneck"] || "", e["Management Intervention"] || "",
            e["Escalated To"] || "", e["Action Owner"] || "", e["Target Time"] || "", e.Status || ""
          ]);
        });
      });
      const csv = rows.map(r => r.map(x => `"${String(x ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `Today_Plan_Morning_Escalations_${dmy || "Report"}.csv`;
      a.click();
    }

    function downloadDailyReportPPTX() {
      const prevMode = STATE.drMode;
      STATE.drMode = "DAY";
      const blocks = buildDailyReportData();
      STATE.drMode = prevMode;

      const dmy = fmtDRDateDMY(STATE.selectedDate || DATA.meta.default_ref_date || "");
      const unitLbl = scaleUnitLabel();
      const inToEmu = v => Math.round(v * 914400);

      function drPara(text, szPt, bold, colorHex, align = "l") {
        if (!text) return `<a:p><a:pPr algn="${align}"/><a:endParaRPr lang="en-US" sz="${Math.round(szPt * 100)}"/></a:p>`;
        return `<a:p><a:pPr algn="${align}"/><a:r><a:rPr lang="en-US" sz="${Math.round(szPt * 100)}" b="${bold ? "1" : "0"}"><a:solidFill><a:srgbClr val="${colorHex}"/></a:solidFill><a:latin typeface="Segoe UI"/></a:rPr><a:t>${xmlEsc(text)}</a:t></a:r></a:p>`;
      }

      function drTxBox(id, name, x, y, w, h, parasXml, fillHex = null) {
        const fillXml = fillHex ? `<a:solidFill><a:srgbClr val="${fillHex}"/></a:solidFill>` : `<a:noFill/>`;
        return `<p:sp>
          <p:nvSpPr><p:cNvPr id="${id}" name="${xmlEsc(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
          <p:spPr>
            <a:xfrm><a:off x="${inToEmu(x)}" y="${inToEmu(y)}"/><a:ext cx="${inToEmu(w)}" cy="${inToEmu(h)}"/></a:xfrm>
            <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fillXml}<a:ln><a:noFill/></a:ln>
          </p:spPr>
          <p:txBody><a:bodyPr wrap="square" lIns="91440" tIns="45720" rIns="91440" bIns="45720"/><a:lstStyle/>${parasXml}</p:txBody>
        </p:sp>`;
      }

      function drPic(id, name, rId, x, y, w, h) {
        return `<p:pic>
          <p:nvPicPr><p:cNvPr id="${id}" name="${xmlEsc(name)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>
          <p:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
          <p:spPr><a:xfrm><a:off x="${inToEmu(x)}" y="${inToEmu(y)}"/><a:ext cx="${inToEmu(w)}" cy="${inToEmu(h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        </p:pic>`;
      }

      function drWrapSlide(bgHex, shapesXml) {
        return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bgHex}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${shapesXml}</p:spTree>
  </p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;
      }

      function wrapCanvasLines(ctx, text, maxW, maxLines = 2) {
        const words = String(text || "--").split(/\s+/);
        const lines = [];
        let cur = "";
        words.forEach(w => {
          const test = cur ? cur + " " + w : w;
          if (ctx.measureText(test).width > maxW && cur) { lines.push(cur); cur = w; }
          else cur = test;
        });
        if (cur) lines.push(cur);
        return (lines.length ? lines : ["--"]).slice(0, maxLines);
      }

      // Slide 2 Graphic: Executive KPI Strip + High-Visibility Summary Table
      function renderSummarySlidePng(W, H) {
        const c = document.createElement("canvas");
        c.width = W * 2; c.height = H * 2;
        const ctx = c.getContext("2d");
        ctx.scale(2, 2);
        ctx.imageSmoothingEnabled = true;

        ctx.fillStyle = "#f1f5f9";
        ctx.fillRect(0, 0, W, H);

        let tPV = 0, tAV = 0, tPQ = 0, tAQ = 0, totMF4M = 0, totP4M = 0;
        blocks.forEach(b => {
          if (!b.is_mach) { tPV += b.plan_v; tAV += b.act_v; }
          tPQ += b.plan_q; tAQ += b.act_q;
          totMF4M += (b.mf_devs || []).length;
          totP4M += (b.prod_dev_count || 0);
        });
        const tDV = tAV - tPV;
        const tDQ = tAQ - tPQ;
        const achV = tPV > 0 ? (tAV / tPV * 100) : 0;
        const achQ = tPQ > 0 ? (tAQ / tPQ * 100) : 0;

        // Top 4 KPI Cards
        const kpiW = (W - 48) / 4;
        const kpiCards = [
          { lbl: "DAY ACTUAL vs PLAN (VALUE)", main: fmtVal(tAV), sub: `Plan: ${fmtVal(tPV)}  |  Ach: ${achV.toFixed(1)}%`, col: "#2563eb" },
          { lbl: "DAY VALUE DELTA", main: (tDV >= 0 ? "+" : "") + fmtVal(tDV), sub: `FG MiniFactories (${unitLbl})`, col: tDV < 0 ? "#dc2626" : "#059669" },
          { lbl: "DAY ACTUAL vs PLAN (QTY)", main: fmtQty(tAQ) + " Nos", sub: `Plan: ${fmtQty(tPQ)}  |  Delta: ${tDQ >= 0 ? "+" : ""}${fmtQty(tDQ)} (${achQ.toFixed(1)}%)`, col: "#0f766e" },
          { lbl: "4M DEVIATIONS LOGGED", main: `${totMF4M + totP4M} Issues`, sub: `MF-Level: ${totMF4M}  |  Product-Level: ${totP4M}`, col: "#d97706" }
        ];
        kpiCards.forEach((k, idx) => {
          const kx = idx * (kpiW + 16);
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(kx, 0, kpiW, 92);
          ctx.strokeStyle = "#cbd5e1";
          ctx.lineWidth = 1.5;
          ctx.strokeRect(kx, 0, kpiW, 92);
          ctx.fillStyle = k.col;
          ctx.fillRect(kx, 0, 6, 92);

          ctx.fillStyle = "#475569";
          ctx.font = "bold 12px Segoe UI, Arial, sans-serif";
          ctx.fillText(k.lbl, kx + 16, 24);
          ctx.fillStyle = k.col === "#dc2626" || k.col === "#059669" ? k.col : "#0f172a";
          ctx.font = "bold 24px Segoe UI, Arial, sans-serif";
          ctx.fillText(k.main, kx + 16, 56);
          ctx.fillStyle = "#475569";
          ctx.font = "600 12.5px Segoe UI, Arial, sans-serif";
          ctx.fillText(k.sub, kx + 16, 80);
        });

        // Summary Table Card
        const ty = 112;
        const th = H - ty;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, ty, W, th);
        ctx.strokeStyle = "#cbd5e1";
        ctx.strokeRect(0, ty, W, th);

        ctx.fillStyle = "#17365d";
        ctx.fillRect(0, ty, W, 42);
        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 16.5px Segoe UI, Arial, sans-serif";
        ctx.fillText(`DAILY PRODUCTION SUMMARY — MINIFACTORY LEVEL (${dmy})`, 18, ty + 27);

        const cols = [
          { lbl: "Date", x: 18, align: "left" },
          { lbl: "MiniFactory", x: 165, align: "left" },
          { lbl: `Day Plan (${unitLbl})`, x: 520, align: "right" },
          { lbl: `Day Actual (${unitLbl})`, x: 720, align: "right" },
          { lbl: `Delta (${unitLbl})`, x: 910, align: "right" },
          { lbl: "Day Plan (Qty)", x: 1095, align: "right" },
          { lbl: "Day Actual (Qty)", x: 1280, align: "right" },
          { lbl: "Delta (Qty)", x: 1445, align: "right" },
          { lbl: "Ach %", x: 1585, align: "right" },
          { lbl: "4M Issues", x: 1750, align: "right" }
        ];

        ctx.fillStyle = "#e2e8f0";
        ctx.fillRect(0, ty + 42, W, 38);
        ctx.fillStyle = "#0f172a";
        ctx.font = "bold 14px Segoe UI, Arial, sans-serif";
        cols.forEach(col => { ctx.textAlign = col.align; ctx.fillText(col.lbl, col.x, ty + 66); });

        const rowH = 56;
        let ry = ty + 80;
        const mfColMap = { "MF1": "#1d4ed8", "MF2": "#059669", "MF3": "#7c3aed", "Machining": "#d97706" };

        blocks.forEach((b, idx) => {
          ctx.fillStyle = idx % 2 === 0 ? "#ffffff" : "#f8fafc";
          ctx.fillRect(0, ry, W, rowH);
          ctx.strokeStyle = "#e2e8f0";
          ctx.strokeRect(0, ry, W, rowH);

          const mCnt = (b.mf_devs || []).length;
          const pCnt = b.prod_dev_count || 0;
          const devStr = (mCnt + pCnt) > 0 ? `${mCnt} MF / ${pCnt} Prod` : "Clear";
          const vals = [
            b.dmy, b.mf,
            b.is_mach ? "--" : fmtVal(b.plan_v),
            b.is_mach ? "--" : fmtVal(b.act_v),
            b.is_mach ? "--" : ((b.delta_v >= 0 ? "+" : "") + fmtVal(b.delta_v)),
            fmtQty(b.plan_q), fmtQty(b.act_q),
            (b.delta_q >= 0 ? "+" : "") + fmtQty(b.delta_q),
            b.eff_ach.toFixed(1) + "%",
            devStr
          ];

          vals.forEach((v, ci) => {
            if (ci === 1) {
              ctx.fillStyle = mfColMap[b.mf] || "#17365d";
              ctx.fillRect(cols[1].x, ry + 13, 128, 30);
              ctx.fillStyle = "#ffffff";
              ctx.textAlign = "center";
              ctx.font = "bold 15px Segoe UI, Arial, sans-serif";
              ctx.fillText(b.mf, cols[1].x + 64, ry + 34);
              return;
            }
            ctx.textAlign = cols[ci].align;
            ctx.font = (ci === 4 || ci === 7 || ci === 8) ? "bold 15.5px Segoe UI, Arial, sans-serif" : "15px Segoe UI, Arial, sans-serif";
            if ((ci === 4 && !b.is_mach) || ci === 7) ctx.fillStyle = String(v).startsWith("-") ? "#dc2626" : "#059669";
            else if (ci === 8) ctx.fillStyle = b.eff_ach >= 95 ? "#059669" : (b.eff_ach >= 80 ? "#d97706" : "#dc2626");
            else if (ci === 9) ctx.fillStyle = (mCnt + pCnt) > 0 ? "#dc2626" : "#059669";
            else ctx.fillStyle = "#0f172a";
            ctx.fillText(String(v), cols[ci].x, ry + 34);
          });
          ry += rowH;
        });

        // TOTAL row
        ctx.fillStyle = "#dbeafe";
        ctx.fillRect(0, ry, W, 56);
        ctx.strokeStyle = "#93c5fd";
        ctx.strokeRect(0, ry, W, 56);
        const totVals = [
          dmy, "TOTAL", fmtVal(tPV), fmtVal(tAV),
          (tDV >= 0 ? "+" : "") + fmtVal(tDV),
          fmtQty(tPQ), fmtQty(tAQ),
          (tDQ >= 0 ? "+" : "") + fmtQty(tDQ),
          achV.toFixed(1) + "%",
          `${totMF4M + totP4M} Total`
        ];
        totVals.forEach((v, ci) => {
          ctx.textAlign = cols[ci].align;
          ctx.font = "bold 16px Segoe UI, Arial, sans-serif";
          if (ci === 4 || ci === 7) ctx.fillStyle = String(v).startsWith("-") ? "#dc2626" : "#059669";
          else ctx.fillStyle = "#17365d";
          ctx.fillText(String(v), cols[ci].x, ry + 35);
        });
        ctx.textAlign = "left";
        return c.toDataURL("image/png");
      }

      // Dedicated Full-Slide Graphic per MiniFactory: KPIs + MF 4M Deviations + Product Drill-Down with 4M
      function renderFullMFSlidePng(block, W, H) {
        const c = document.createElement("canvas");
        c.width = W * 2; c.height = H * 2;
        const ctx = c.getContext("2d");
        ctx.scale(2, 2);
        ctx.imageSmoothingEnabled = true;

        ctx.fillStyle = "#f1f5f9";
        ctx.fillRect(0, 0, W, H);

        // 1. Top MF KPI & Overall 4M Box
        const topH = 148;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, W, topH);
        ctx.strokeStyle = "#cbd5e1";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(0, 0, W, topH);

        const mfColor = block.mf === "MF1" ? "#1d4ed8" : (block.mf === "MF2" ? "#059669" : (block.mf === "MF3" ? "#7c3aed" : "#d97706"));
        ctx.fillStyle = mfColor;
        ctx.fillRect(0, 0, W, 36);
        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 15px Segoe UI, Arial, sans-serif";
        ctx.fillText(
          `${block.mf} SUMMARY (${block.dmy})   |   Plan: ${block.is_mach ? fmtQty(block.plan_q) + " Nos" : fmtVal(block.plan_v)}   |   Actual: ${block.is_mach ? fmtQty(block.act_q) + " Nos" : fmtVal(block.act_v)}   |   Delta: ${block.is_mach ? (block.delta_q >= 0 ? "+" : "") + fmtQty(block.delta_q) + " Nos" : (block.delta_v >= 0 ? "+" : "") + fmtVal(block.delta_v)}   |   Ach: ${block.eff_ach.toFixed(1)}%`,
          16, 24
        );

        // MF Overall 4M Deviation Box inside top section
        ctx.fillStyle = "#fff7ed";
        ctx.fillRect(12, 44, W - 24, 94);
        ctx.strokeStyle = "#ea580c";
        ctx.strokeRect(12, 44, W - 24, 94);
        ctx.fillStyle = "#9a3412";
        ctx.font = "bold 13px Segoe UI, Arial, sans-serif";
        ctx.fillText(`MINIFACTORY OVERALL 4M DEVIATIONS (${(block.mf_devs || []).length})`, 24, 64);

        if (!block.mf_devs || block.mf_devs.length === 0) {
          ctx.fillStyle = "#475569";
          ctx.font = "13px Segoe UI, Arial, sans-serif";
          ctx.fillText("No MiniFactory-level (Common) 4M deviations logged under current filter.", 24, 92);
        } else {
          let my = 86;
          block.mf_devs.slice(0, 2).forEach(d => {
            const cat = d["4M Category"] || "--";
            ctx.font = "bold 12.5px Segoe UI, Arial, sans-serif";
            ctx.fillStyle = cat === "Machine" ? "#dc2626" : (cat === "Material" ? "#d97706" : "#2563eb");
            ctx.fillText(`[${cat}]`, 24, my);
            ctx.fillStyle = "#0f172a";
            ctx.font = "12.5px Segoe UI, Arial, sans-serif";
            const summaryTxt = `Issue: ${d["Issues"] || "--"}   |   Action: ${d["Action Taken"] || "--"}   |   Owner: ${d["Responsible"] || "--"} (${d["Target Date"] || "--"})   |   Esc: ${d["Escalation"] || "None"}`;
            ctx.fillText(summaryTxt.slice(0, 175), 115, my);
            my += 24;
          });
        }

        // 2. Product-Level Drill-Down WITH 4M Deviations Table
        const py = topH + 14;
        const ph = H - py;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, py, W, ph);
        ctx.strokeStyle = "#cbd5e1";
        ctx.strokeRect(0, py, W, ph);

        ctx.fillStyle = "#17365d";
        ctx.fillRect(0, py, W, 34);
        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 14.5px Segoe UI, Arial, sans-serif";
        ctx.fillText(`${block.mf} — PRODUCT-LEVEL DRILL-DOWN & 4M DEVIATIONS (Top ${Math.min(10, block.items.length)} of ${block.items.length} Products)`, 16, py + 22);

        const cols = [
          { lbl: "Product No.", x: 14, align: "left", w: 120 },
          { lbl: "Product Name", x: 138, align: "left", w: 200 },
          { lbl: "Plan (Val)", x: 445, align: "right", w: 95 },
          { lbl: "Act (Val)", x: 545, align: "right", w: 95 },
          { lbl: "Delta (Val)", x: 650, align: "right", w: 100 },
          { lbl: "Plan (Qty)", x: 745, align: "right", w: 85 },
          { lbl: "Act (Qty)", x: 835, align: "right", w: 85 },
          { lbl: "Delta (Qty)", x: 925, align: "right", w: 85 },
          { lbl: "4M", x: 942, align: "left", w: 82 },
          { lbl: "Issues (Root Cause)", x: 1030, align: "left", w: 300 },
          { lbl: "Action Taken", x: 1340, align: "left", w: 310 },
          { lbl: "Owner / Target", x: 1660, align: "left", w: 170 }
        ];

        ctx.fillStyle = "#e2e8f0";
        ctx.fillRect(0, py + 34, W, 30);
        ctx.fillStyle = "#0f172a";
        ctx.font = "bold 12px Segoe UI, Arial, sans-serif";
        cols.forEach(col => { ctx.textAlign = col.align; ctx.fillText(col.lbl, col.x, py + 53); });

        const rows = block.items.slice(0, 10);
        const bodyH = ph - 102;
        const rowH = Math.max(36, Math.floor(bodyH / Math.max(1, rows.length)));
        let ry = py + 64;

        if (!rows.length) {
          ctx.textAlign = "left";
          ctx.fillStyle = "#64748b";
          ctx.font = "13.5px Segoe UI, Arial, sans-serif";
          ctx.fillText(`No active product rows for ${block.mf} on ${block.dmy}.`, 18, ry + 28);
        } else {
          rows.forEach((it, idx) => {
            ctx.fillStyle = idx % 2 === 0 ? "#ffffff" : "#f8fafc";
            ctx.fillRect(0, ry, W, rowH);
            ctx.strokeStyle = "#e2e8f0";
            ctx.strokeRect(0, ry, W, rowH);

            const d = (it.devs && it.devs[0]) || null;
            const cat = d ? (d["4M Category"] || "--") : "--";
            ctx.font = "11.5px Segoe UI, Arial, sans-serif";
            const nmLines = wrapCanvasLines(ctx, it.name, cols[1].w - 8, 2);
            const issLines = wrapCanvasLines(ctx, d ? (d["Issues"] || "--") : "--", cols[9].w - 10, 2);
            const actLines = wrapCanvasLines(ctx, d ? (d["Action Taken"] || "--") : "--", cols[10].w - 10, 2);

            ctx.textAlign = "left";
            ctx.font = "bold 12px Segoe UI, Arial, sans-serif";
            ctx.fillStyle = "#2563eb";
            ctx.fillText(it.part, cols[0].x, ry + 18);

            ctx.font = "11.5px Segoe UI, Arial, sans-serif";
            ctx.fillStyle = "#0f172a";
            nmLines.forEach((ln, li) => ctx.fillText(ln, cols[1].x, ry + 16 + li * 14));

            const numVals = [
              block.is_mach ? "--" : fmtVal(it.plan_v),
              block.is_mach ? "--" : fmtVal(it.act_v),
              block.is_mach ? "--" : ((it.delta_v >= 0 ? "+" : "") + fmtVal(it.delta_v)),
              fmtQty(it.plan_q),
              fmtQty(it.act_q),
              (it.delta_q >= 0 ? "+" : "") + fmtQty(it.delta_q)
            ];
            numVals.forEach((nv, ni) => {
              const ci = ni + 2;
              ctx.textAlign = "right";
              ctx.font = (ni === 2 || ni === 5) ? "bold 12px Segoe UI, Arial, sans-serif" : "12px Segoe UI, Arial, sans-serif";
              if ((ni === 2 && !block.is_mach) || ni === 5) ctx.fillStyle = String(nv).startsWith("-") ? "#dc2626" : "#059669";
              else ctx.fillStyle = "#0f172a";
              ctx.fillText(nv, cols[ci].x, ry + 18);
            });

            ctx.textAlign = "left";
            ctx.font = "bold 11.5px Segoe UI, Arial, sans-serif";
            ctx.fillStyle = cat === "Machine" ? "#dc2626" : (cat === "Material" ? "#d97706" : (cat === "--" ? "#94a3b8" : "#2563eb"));
            ctx.fillText(cat, cols[8].x, ry + 18);

            ctx.font = "11.5px Segoe UI, Arial, sans-serif";
            ctx.fillStyle = d ? "#0f172a" : "#94a3b8";
            issLines.forEach((ln, li) => ctx.fillText(ln, cols[9].x, ry + 16 + li * 14));
            actLines.forEach((ln, li) => ctx.fillText(ln, cols[10].x, ry + 16 + li * 14));

            if (d) {
              ctx.font = "bold 11px Segoe UI, Arial, sans-serif";
              ctx.fillStyle = "#0f172a";
              ctx.fillText(String(d["Responsible"] || "--").slice(0, 22), cols[11].x, ry + 16);
              ctx.font = "10.5px Segoe UI, Arial, sans-serif";
              ctx.fillStyle = "#475569";
              ctx.fillText(String(d["Target Date"] || "--").slice(0, 14), cols[11].x, ry + 30);
            } else {
              ctx.fillStyle = "#94a3b8";
              ctx.fillText("--", cols[11].x, ry + 18);
            }

            ry += rowH;
          });
        }

        // Subtotal footer
        ctx.fillStyle = "#dbeafe";
        ctx.fillRect(0, H - 36, W, 36);
        ctx.textAlign = "left";
        ctx.font = "bold 13px Segoe UI, Arial, sans-serif";
        ctx.fillStyle = "#17365d";
        ctx.fillText(`${block.mf} TOTAL (${block.items.length} Products)`, 14, H - 13);

        const subNums = [
          block.is_mach ? "--" : fmtVal(block.plan_v),
          block.is_mach ? "--" : fmtVal(block.act_v),
          block.is_mach ? "--" : ((block.delta_v >= 0 ? "+" : "") + fmtVal(block.delta_v)),
          fmtQty(block.plan_q),
          fmtQty(block.act_q),
          (block.delta_q >= 0 ? "+" : "") + fmtQty(block.delta_q)
        ];
        subNums.forEach((nv, ni) => {
          const ci = ni + 2;
          ctx.textAlign = "right";
          if ((ni === 2 && !block.is_mach) || ni === 5) ctx.fillStyle = String(nv).startsWith("-") ? "#dc2626" : "#059669";
          else ctx.fillStyle = "#17365d";
          ctx.fillText(nv, cols[ci].x, H - 13);
        });
        ctx.textAlign = "left";
        ctx.fillStyle = "#475569";
        ctx.font = "bold 12px Segoe UI, Arial, sans-serif";
        ctx.fillText(`4M Logged: ${(block.mf_devs || []).length} MF • ${block.prod_dev_count || 0} Prod`, cols[8].x, H - 13);

        return c.toDataURL("image/png");
      }

      const summaryPng = renderSummarySlidePng(1780, 620);
      const mfSlidesData = blocks.map((b, idx) => ({
        mf: b.mf,
        imgName: `dr_mf_full_${idx}.png`,
        png: renderFullMFSlidePng(b, 1840, 860)
      }));

      const slides = [];

      // Slide 1: Cover
      const coverXml = drWrapSlide("FFFFFF",
        drTxBox(2, "BarTop", 0, 0, 13.333, 0.25, drPara("", 10, false, "17365D"), "17365D") +
        drTxBox(3, "CoverTitle", 0.85, 2.25, 11.6, 1.4,
          drPara(`Daily Production Report : ${dmy}`, 36, true, "17365D", "l") +
          drPara("MINIFACTORY DAILY SUMMARY & 4M DRILL-DOWN", 18, true, "2563EB", "l")
        ) +
        drTxBox(4, "CoverMeta", 0.85, 3.85, 11.6, 1.1,
          drPara(`Value Unit: ${unitLbl}  |  Quantity Unit: Nos  |  MiniFactories: MF1, MF2, MF3, Machining`, 12.5, true, "0F766E", "l") +
          drPara("Includes MiniFactory Overall & Product-Level 4M Deviations", 11.5, false, "475569", "l") +
          drPara("Version: Executive_Summary_Combined_v41.py", 8.5, false, "94A3B8", "l")
        ) +
        drTxBox(5, "CoverFtr", 0, 7.15, 13.333, 0.35, drPara("KSPG Automotive India Pvt. Ltd.  |  Daily Production MIS", 10, true, "FFFFFF", "r"), "17365D")
      );
      slides.push({ xml: coverXml, imgs: [] });

      // Slide 2: Executive KPI + MiniFactory Summary
      const sumXml = drWrapSlide("F1F5F9",
        drTxBox(2, "HdrBg", 0, 0, 13.333, 0.64, drPara("", 10, false, "17365D"), "17365D") +
        drTxBox(3, "HdrT", 0.22, 0.06, 9.6, 0.34, drPara(`Daily Production Report — MiniFactory Summary (${dmy})`, 15, true, "FFFFFF", "l")) +
        drTxBox(4, "HdrS", 0.22, 0.38, 9.6, 0.24, drPara("Executive KPIs, Plan vs Actual, Delta, Achievement % & 4M Status", 9.5, false, "E2E8F0", "l")) +
        drTxBox(5, "Badge", 9.85, 0.10, 3.26, 0.44, drPara(`Value (${unitLbl}) & Qty`, 12, true, "17365D", "c"), "FACC15") +
        drPic(6, "DailySummaryTbl", "rId2", 0.28, 0.84, 12.77, 5.85) +
        drTxBox(7, "FtrL", 0.28, 7.05, 8.8, 0.30, drPara("Value based on Sales Rate (Excl. Machining)  •  Quantity includes all MiniFactories  •  v41", 8.5, false, "64748B", "l")) +
        drTxBox(8, "FtrR", 10.5, 7.05, 2.55, 0.30, drPara("Daily Summary", 9.5, true, "17365D", "r"))
      );
      slides.push({ xml: sumXml, imgs: [{ rId: "rId2", name: "dr_summary.png", dataUrl: summaryPng }] });

      // Slides 3..N: 1 Dedicated Full-Visibility Slide per MiniFactory (with MF 4M + Product 4M Drill-Down)
      mfSlidesData.forEach((ms, idx) => {
        const drillXml = drWrapSlide("F1F5F9",
          drTxBox(2, "HdrBg", 0, 0, 13.333, 0.64, drPara("", 10, false, "0F766E"), "0F766E") +
          drTxBox(3, "HdrT", 0.22, 0.06, 9.6, 0.34, drPara(`Daily Report Drill-Down — ${ms.mf} (${dmy})`, 15, true, "FFFFFF", "l")) +
          drTxBox(4, "HdrS", 0.22, 0.38, 9.6, 0.24, drPara("MiniFactory Overall 4M Deviations + Product-Level Plan vs Actual & 4M Root Cause", 9.5, false, "E2E8F0", "l")) +
          drTxBox(5, "Badge", 9.85, 0.10, 3.26, 0.44, drPara(`${ms.mf} Drill-Down`, 12, true, "17365D", "c"), "FACC15") +
          drPic(6, "FullMFDrill", "rId2", 0.24, 0.72, 12.85, 6.22) +
          drTxBox(7, "FtrL", 0.24, 7.05, 8.8, 0.30, drPara(`Daily Report Product & 4M Drill-Down (${dmy})  •  v41`, 8.5, false, "64748B", "l")) +
          drTxBox(8, "FtrR", 10.5, 7.05, 2.55, 0.30, drPara(`${ms.mf} (${idx + 1}/${mfSlidesData.length})`, 9.5, true, "0F766E", "r"))
        );
        slides.push({ xml: drillXml, imgs: [{ rId: "rId2", name: ms.imgName, dataUrl: ms.png }] });
      });

      // Morning Meeting Slides: Today's Production Plan Summary + Active Management Escalations
      const tpData = buildTodayPlanData();
      const tpDmy = tpData.dmy || dmy;

      function renderTodayPlanSlidePng(W, H) {
        const c = document.createElement("canvas");
        c.width = W * 2; c.height = H * 2;
        const ctx = c.getContext("2d");
        ctx.scale(2, 2);
        ctx.imageSmoothingEnabled = true;

        ctx.fillStyle = "#f1f5f9";
        ctx.fillRect(0, 0, W, H);

        let tpV = 0, tpQ = 0, tpA = 0, tpB = 0, tpC = 0, tpProds = 0;
        tpData.blocks.forEach(b => {
          if (!b.is_mach) tpV += b.plan_v;
          tpQ += b.plan_q; tpA += b.shift_a; tpB += b.shift_b; tpC += b.shift_c;
          tpProds += b.items.length;
        });
        const totEscs = tpData.allEscs.length;
        const critEscs = tpData.allEscs.filter(e => e.Priority === "Critical").length;

        // 4 KPI Cards
        const kw = (W - 48) / 4;
        const kpis = [
          { lbl: "TODAY'S PLAN (VALUE)", main: fmtVal(tpV), sub: `FG MiniFactories (${unitLbl})`, col: "#2563eb" },
          { lbl: "TODAY'S PLAN (QTY)", main: fmtQty(tpQ) + " Nos", sub: `Shift A: ${fmtQty(tpA)} | B: ${fmtQty(tpB)} | C: ${fmtQty(tpC)}`, col: "#059669" },
          { lbl: "PLANNED PRODUCTS", main: `${tpProds} Items`, sub: `Source: Production Plan.xlsx (${tpDmy})`, col: "#0f766e" },
          { lbl: "MANAGEMENT ESCALATIONS", main: `${totEscs} Open`, sub: `Critical: ${critEscs}  |  Intervention Needed`, col: totEscs > 0 ? "#6d597a" : "#3d8b7d" }
        ];
        kpis.forEach((k, idx) => {
          const kx = idx * (kw + 16);
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(kx, 0, kw, 90);
          ctx.strokeStyle = "#cbd5e1";
          ctx.strokeRect(kx, 0, kw, 90);
          ctx.fillStyle = k.col;
          ctx.fillRect(kx, 0, 6, 90);
          ctx.fillStyle = "#475569";
          ctx.font = "bold 12px Segoe UI, Arial, sans-serif";
          ctx.fillText(k.lbl, kx + 16, 24);
          ctx.fillStyle = k.col === "#dc2626" ? "#dc2626" : "#0f172a";
          ctx.font = "bold 24px Segoe UI, Arial, sans-serif";
          ctx.fillText(k.main, kx + 16, 56);
          ctx.fillStyle = "#475569";
          ctx.font = "600 12.5px Segoe UI, Arial, sans-serif";
          ctx.fillText(k.sub, kx + 16, 79);
        });

        // Today's Plan Table
        const ty = 108;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, ty, W, H - ty);
        ctx.strokeStyle = "#cbd5e1";
        ctx.strokeRect(0, ty, W, H - ty);

        ctx.fillStyle = "#3b5b76";
        ctx.fillRect(0, ty, W, 40);
        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 16px Segoe UI, Arial, sans-serif";
        ctx.fillText(`TODAY'S PRODUCTION PLAN BY MINIFACTORY — ${tpDmy}`, 16, ty + 26);

        const cols = [
          { lbl: "Plan Date", x: 16, align: "left" },
          { lbl: "MiniFactory", x: 170, align: "left" },
          { lbl: `Today Plan (${unitLbl})`, x: 560, align: "right" },
          { lbl: "Today Plan (Qty)", x: 780, align: "right" },
          { lbl: "Shift A", x: 970, align: "right" },
          { lbl: "Shift B", x: 1140, align: "right" },
          { lbl: "Shift C", x: 1310, align: "right" },
          { lbl: "Products", x: 1470, align: "right" },
          { lbl: "Readiness / Escalations", x: 1755, align: "right" }
        ];
        ctx.fillStyle = "#ffedd5";
        ctx.fillRect(0, ty + 40, W, 36);
        ctx.fillStyle = "#7c2d12";
        ctx.font = "bold 14px Segoe UI, Arial, sans-serif";
        cols.forEach(col => { ctx.textAlign = col.align; ctx.fillText(col.lbl, col.x, ty + 63); });

        let ry = ty + 76;
        const rH = 56;
        const mfColMap = { "MF1": "#1d4ed8", "MF2": "#059669", "MF3": "#7c3aed", "Machining": "#d97706" };
        tpData.blocks.forEach((b, idx) => {
          ctx.fillStyle = idx % 2 === 0 ? "#ffffff" : "#f8fafc";
          ctx.fillRect(0, ry, W, rH);
          ctx.strokeStyle = "#e2e8f0";
          ctx.strokeRect(0, ry, W, rH);
          const eCnt = (b.mf_escs || []).length + (b.prod_esc_count || 0);
          const stTxt = eCnt > 0 ? `${b.crit_count > 0 ? b.crit_count + " Crit / " : ""}${eCnt} Escalated` : "Ready / Clear";
          const vals = [
            b.dmy, b.mf,
            b.is_mach ? "--" : fmtVal(b.plan_v),
            fmtQty(b.plan_q), fmtQty(b.shift_a), fmtQty(b.shift_b), fmtQty(b.shift_c),
            String(b.items.length), stTxt
          ];
          vals.forEach((v, ci) => {
            if (ci === 1) {
              ctx.fillStyle = mfColMap[b.mf] || "#17365d";
              ctx.fillRect(cols[1].x, ry + 13, 130, 30);
              ctx.fillStyle = "#ffffff";
              ctx.textAlign = "center";
              ctx.font = "bold 15px Segoe UI, Arial, sans-serif";
              ctx.fillText(b.mf, cols[1].x + 65, ry + 34);
              return;
            }
            ctx.textAlign = cols[ci].align;
            ctx.font = (ci === 2 || ci === 3 || ci === 8) ? "bold 15px Segoe UI, Arial, sans-serif" : "14.5px Segoe UI, Arial, sans-serif";
            if (ci === 8) ctx.fillStyle = eCnt > 0 ? "#dc2626" : "#059669";
            else if (ci === 2) ctx.fillStyle = "#2563eb";
            else ctx.fillStyle = "#0f172a";
            ctx.fillText(String(v), cols[ci].x, ry + 34);
          });
          ry += rH;
        });

        ctx.fillStyle = "#fed7aa";
        ctx.fillRect(0, ry, W, 56);
        const totVals = [tpDmy, "TOTAL", fmtVal(tpV), fmtQty(tpQ), fmtQty(tpA), fmtQty(tpB), fmtQty(tpC), String(tpProds), totEscs > 0 ? `${totEscs} Escalated` : "All Clear"];
        totVals.forEach((v, ci) => {
          ctx.textAlign = cols[ci].align;
          ctx.font = "bold 16px Segoe UI, Arial, sans-serif";
          ctx.fillStyle = (ci === 8 && totEscs > 0) ? "#9b2c2c" : "#334e68";
          ctx.fillText(String(v), cols[ci].x, ry + 35);
        });
        ctx.textAlign = "left";
        return c.toDataURL("image/png");
      }

      function renderTodayEscSlidePng(W, H) {
        const c = document.createElement("canvas");
        c.width = W * 2; c.height = H * 2;
        const ctx = c.getContext("2d");
        ctx.scale(2, 2);
        ctx.imageSmoothingEnabled = true;

        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, W, H);
        ctx.strokeStyle = "#cbd5e1";
        ctx.strokeRect(0, 0, W, H);

        ctx.fillStyle = "#334e68";
        ctx.fillRect(0, 0, W, 42);
        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 16px Segoe UI, Arial, sans-serif";
        ctx.fillText(`MORNING MEETING ESCALATIONS & MANAGEMENT INTERVENTION LOG — ${tpDmy} (${tpData.allEscs.length} Items)`, 16, 27);

        const cols = [
          { lbl: "Priority", x: 16, w: 90 },
          { lbl: "MF", x: 112, w: 95 },
          { lbl: "Product", x: 214, w: 180 },
          { lbl: "Category", x: 400, w: 120 },
          { lbl: "Issue / Bottleneck", x: 528, w: 410 },
          { lbl: "Management Intervention Required", x: 948, w: 430 },
          { lbl: "Escalated To", x: 1388, w: 175 },
          { lbl: "Owner / ETA", x: 1572, w: 140 },
          { lbl: "Status", x: 1720, w: 110 }
        ];
        ctx.fillStyle = "#fee2e2";
        ctx.fillRect(0, 42, W, 34);
        ctx.fillStyle = "#7f1d1d";
        ctx.font = "bold 13px Segoe UI, Arial, sans-serif";
        cols.forEach(col => ctx.fillText(col.lbl, col.x, 64));

        const rows = tpData.allEscs.slice(0, 11);
        let ry = 76;
        if (!rows.length) {
          ctx.fillStyle = "#059669";
          ctx.font = "bold 16px Segoe UI, Arial, sans-serif";
          ctx.fillText(`No open escalations for ${tpDmy}. All MiniFactories on track as per Production Plan.xlsx.`, 24, 128);
          return c.toDataURL("image/png");
        }
        const rowH = Math.max(48, Math.floor((H - 86) / Math.max(1, rows.length)));
        rows.forEach((e, idx) => {
          ctx.fillStyle = idx % 2 === 0 ? "#ffffff" : "#f8fafc";
          ctx.fillRect(0, ry, W, rowH);
          ctx.strokeStyle = "#e2e8f0";
          ctx.strokeRect(0, ry, W, rowH);

          ctx.font = "bold 12.5px Segoe UI, Arial, sans-serif";
          ctx.fillStyle = e.Priority === "Critical" ? "#dc2626" : (e.Priority === "High" ? "#ea580c" : "#2563eb");
          ctx.fillText(e.Priority || "High", cols[0].x, ry + 22);

          ctx.fillStyle = "#17365d";
          ctx.fillText(drNormMFName(e["Mini Factory"]), cols[1].x, ry + 22);

          ctx.font = "bold 12px Segoe UI, Arial, sans-serif";
          ctx.fillStyle = "#2563eb";
          const pTxt = (!e["Product Number"] || e["Product Number"] === "ALL") ? "MF Overall" : e["Product Number"];
          ctx.fillText(pTxt, cols[2].x, ry + 20);
          if (e["Product Name"] && pTxt !== "MF Overall") {
            ctx.font = "11px Segoe UI, Arial, sans-serif";
            ctx.fillStyle = "#475569";
            ctx.fillText(String(e["Product Name"]).slice(0, 24), cols[2].x, ry + 36);
          }

          ctx.font = "bold 12px Segoe UI, Arial, sans-serif";
          ctx.fillStyle = "#0f172a";
          ctx.fillText(String(e["Risk Category"] || "--").slice(0, 16), cols[3].x, ry + 22);

          ctx.font = "12px Segoe UI, Arial, sans-serif";
          const issL = wrapCanvasLines(ctx, e["Issue / Bottleneck"] || "--", cols[4].w - 10, 2);
          issL.forEach((ln, li) => ctx.fillText(ln, cols[4].x, ry + 20 + li * 16));

          ctx.font = "bold 12px Segoe UI, Arial, sans-serif";
          ctx.fillStyle = "#17365d";
          const intL = wrapCanvasLines(ctx, e["Management Intervention"] || "--", cols[5].w - 10, 2);
          intL.forEach((ln, li) => ctx.fillText(ln, cols[5].x, ry + 20 + li * 16));

          ctx.fillStyle = "#dc2626";
          ctx.fillText(String(e["Escalated To"] || "Plant Head").slice(0, 22), cols[6].x, ry + 22);

          ctx.fillStyle = "#0f172a";
          ctx.font = "11.5px Segoe UI, Arial, sans-serif";
          ctx.fillText(String(e["Action Owner"] || "--").slice(0, 18), cols[7].x, ry + 20);
          ctx.fillStyle = "#475569";
          ctx.fillText(String(e["Target Time"] || "--").slice(0, 18), cols[7].x, ry + 36);

          ctx.font = "bold 11.5px Segoe UI, Arial, sans-serif";
          ctx.fillStyle = e.Status === "Resolved" ? "#059669" : "#dc2626";
          ctx.fillText(String(e.Status || "Escalated").slice(0, 16), cols[8].x, ry + 22);

          ry += rowH;
        });
        return c.toDataURL("image/png");
      }

      const todayPlanPng = renderTodayPlanSlidePng(1780, 590);
      const todayEscPng = renderTodayEscSlidePng(1840, 760);

      const tpSlideXml = drWrapSlide("F1F5F9",
        drTxBox(2, "HdrBg", 0, 0, 13.333, 0.64, drPara("", 10, false, "334E68"), "334E68") +
        drTxBox(3, "HdrT", 0.22, 0.06, 9.6, 0.34, drPara(`Today's Production Plan — Morning Meeting (${tpDmy})`, 15, true, "FFFFFF", "l")) +
        drTxBox(4, "HdrS", 0.22, 0.38, 9.6, 0.24, drPara("Plan Value, Qty, Shift A/B/C Breakdown & MiniFactory Readiness (Source: Production Plan.xlsx)", 9.5, false, "DCE8F2", "l")) +
        drTxBox(5, "Badge", 9.85, 0.10, 3.26, 0.44, drPara("TODAY'S PLAN", 12, true, "1E3A5F", "c"), "DCE8F2") +
        drPic(6, "TodayPlanTbl", "rId2", 0.28, 0.84, 12.77, 5.75) +
        drTxBox(7, "FtrL", 0.28, 7.05, 8.8, 0.30, drPara(`Today's Plan from Production Plan.xlsx (${tpDmy})  •  v41`, 8.5, false, "64748B", "l")) +
        drTxBox(8, "FtrR", 10.5, 7.05, 2.55, 0.30, drPara("Morning Plan", 9.5, true, "334E68", "r"))
      );
      slides.push({ xml: tpSlideXml, imgs: [{ rId: "rId2", name: "dr_today_plan.png", dataUrl: todayPlanPng }] });

      const teSlideXml = drWrapSlide("F1F5F9",
        drTxBox(2, "HdrBg", 0, 0, 13.333, 0.64, drPara("", 10, false, "486581"), "486581") +
        drTxBox(3, "HdrT", 0.22, 0.06, 9.6, 0.34, drPara(`Morning Meeting Escalations & Management Interventions (${tpDmy})`, 15, true, "FFFFFF", "l")) +
        drTxBox(4, "HdrS", 0.22, 0.38, 9.6, 0.24, drPara("Issues Escalated by Production Team Requiring Immediate Management Support", 9.5, false, "E2E8F0", "l")) +
        drTxBox(5, "Badge", 9.85, 0.10, 3.26, 0.44, drPara("ESCALATIONS", 12, true, "334E68", "c"), "E2E8F0") +
        drPic(6, "TodayEscTbl", "rId2", 0.24, 0.74, 12.85, 6.18) +
        drTxBox(7, "FtrL", 0.24, 7.05, 8.8, 0.30, drPara(`Management Intervention Queue (${tpDmy})  •  v41`, 8.5, false, "64748B", "l")) +
        drTxBox(8, "FtrR", 10.5, 7.05, 2.55, 0.30, drPara("Action Queue", 9.5, true, "486581", "r"))
      );
      slides.push({ xml: teSlideXml, imgs: [{ rId: "rId2", name: "dr_today_esc.png", dataUrl: todayEscPng }] });

      const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  ${slides.map((_, idx) => `<Override PartName="/ppt/slides/slide${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join("\n  ")}
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.slideLayout+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.slideMaster+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-theme+xml"/>
</Types>`;

      const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`;

      const presXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  <p:sldIdLst>${slides.map((_, idx) => `<p:sldId id="${256 + idx}" r:id="rId${2 + idx}"/>`).join("")}</p:sldIdLst>
  <p:sldSz cx="${inToEmu(13.333)}" cy="${inToEmu(7.5)}"/>
  <p:notesSz cx="${inToEmu(7.5)}" cy="${inToEmu(10)}"/>
</p:presentation>`;

      const presRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
  ${slides.map((_, idx) => `<Relationship Id="rId${2 + idx}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${idx + 1}.xml"/>`).join("\n  ")}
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
      <a:dk2><a:srgbClr val="17365D"/></a:dk2><a:lt2><a:srgbClr val="F1F5F9"/></a:lt2>
      <a:accent1><a:srgbClr val="2563EB"/></a:accent1><a:accent2><a:srgbClr val="0F766E"/></a:accent2>
      <a:accent3><a:srgbClr val="EA580C"/></a:accent3><a:accent4><a:srgbClr val="7C3AED"/></a:accent4>
      <a:accent5><a:srgbClr val="0284C7"/></a:accent5><a:accent6><a:srgbClr val="D97706"/></a:accent6>
      <a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="Office"><a:majorFont><a:latin typeface="Segoe UI"/></a:majorFont><a:minorFont><a:latin typeface="Segoe UI"/></a:minorFont></a:fontScheme>
    <a:fmtScheme name="Office"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme>
  </a:themeElements>
</a:theme>`;

      const zipEntries = [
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
        const sNum = idx + 1;
        const imgRels = sl.imgs.map(im => `<Relationship Id="${im.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${im.name}"/>`).join("\n  ");
        const sRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  ${imgRels}
</Relationships>`;
        zipEntries.push({ name: `ppt/slides/slide${sNum}.xml`, data: sl.xml });
        zipEntries.push({ name: `ppt/slides/_rels/slide${sNum}.xml.rels`, data: sRels });
        sl.imgs.forEach(im => {
          zipEntries.push({ name: `ppt/media/${im.name}`, data: dataUrlToUint8Array(im.dataUrl) });
        });
      });

      const blob = buildStoredZipBlob(zipEntries);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `Morning_Meeting_Daily_Report_${dmy || "Report"}.pptx`;
      a.click();
    }

    // --------------------------------------------------------------------------
    // TAB 10: SHIFT-LEVEL PRODUCTION PLAN VS ACTUAL (A / B / C + DRILL-DOWN + PPTX)
    // --------------------------------------------------------------------------
    function setShiftReportMode(mode) {
      STATE.shMode = mode === "MTD" ? "MTD" : "DAY";
      document.getElementById("btn-sh-day")?.classList.toggle("active", STATE.shMode === "DAY");
      document.getElementById("btn-sh-mtd")?.classList.toggle("active", STATE.shMode === "MTD");
      renderShiftReportTab();
    }

    function setShiftReportUnit(unit) {
      STATE.shUnit = unit === "VAL" ? "VAL" : "QTY";
      document.getElementById("btn-sh-qty")?.classList.toggle("active", STATE.shUnit === "QTY");
      document.getElementById("btn-sh-val")?.classList.toggle("active", STATE.shUnit === "VAL");
      renderShiftReportTab();
    }

    function setShiftFilter(sh) {
      STATE.shFilter = sh || "ALL";
      ["ALL", "A", "B", "C"].forEach(k => {
        const b = document.getElementById("btn-sh-flt-" + k);
        if (!b) return;
        b.className = "sh-pill-btn";
        if (STATE.shFilter === k) {
          b.classList.add(k === "ALL" ? "active" : ("active-" + k));
        }
      });
      renderShiftReportTab();
    }

    function toggleShiftReportActiveOnly(checked) {
      STATE.shActiveOnly = Boolean(checked);
      renderShiftReportTab();
    }

    function toggleShiftReportNegOnly(checked) {
      STATE.shNegOnly = Boolean(checked);
      const chk = document.getElementById("chk-sh-neg");
      if (chk) chk.checked = STATE.shNegOnly;
      renderShiftReportTab();
    }

    function toggleShiftReportMF(mfKey) {
      const idx = STATE.shExpanded.indexOf(mfKey);
      if (idx >= 0) STATE.shExpanded.splice(idx, 1);
      else STATE.shExpanded.push(mfKey);
      renderShiftReportTab();
    }

    function expandCollapseShiftReport(open) {
      if (!open) {
        STATE.shExpanded = [];
        renderShiftReportTab();
        return;
      }
      const res = buildShiftReportData();
      STATE.shExpanded = res.blocks.map(b => b.key);
      renderShiftReportTab();
    }

    function toggleShiftReportPresentMode() {
      const pnl = document.getElementById("pnl-shift-report");
      const btn = document.getElementById("btn-sh-present");
      if (!pnl) return;
      const isNow = !pnl.classList.contains("dr-present-mode");
      pnl.classList.toggle("dr-present-mode", isNow);
      pnl.classList.remove("collapsed");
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
      const selDate = STATE.selectedDate || DATA.meta.default_ref_date || "";
      const calDates = (DATA.meta.calendar || []).map(c => c.date).filter(d => !selDate || d <= selDate);
      const datesToUse = STATE.shMode === "MTD"
        ? (calDates.length ? calDates : (selDate ? [selDate] : []))
        : (selDate ? [selDate] : (calDates.length ? [calDates[calDates.length - 1]] : []));
      const dateSet = new Set(datesToUse);
      const scopeLabel = STATE.shMode === "MTD"
        ? `MTD (${fmtDRDateDMY(selDate)})`
        : fmtDRDateDMY(selDate);

      // Aggregate daily_events by part across datesToUse
      const evAgg = {};
      (DATA.daily_events || []).forEach(ev => {
        if (!dateSet.has(ev.date)) return;
        if (!evAgg[ev.part]) {
          evAgg[ev.part] = { pa: 0, pb: 0, pc: 0, pt: 0, aa: 0, ab: 0, ac: 0, at: 0 };
        }
        const g = evAgg[ev.part];
        const sa = Number(ev.shift_a || 0);
        const sb = Number(ev.shift_b || 0);
        const sc = Number(ev.shift_c || 0);
        const shPlanSum = sa + sb + sc;
        const pTot = Number(ev.sheet_plan_q ?? ev.plan_q ?? 0);
        const aa = Number(ev.act_shift_a || 0);
        const ab = Number(ev.act_shift_b || 0);
        const ac = Number(ev.act_shift_c || 0);
        const aTot = Number(ev.act_q || 0);

        g.pa += sa;
        g.pb += sb;
        g.pc += sc;
        g.pt += (pTot > 0 ? pTot : shPlanSum);
        g.aa += aa;
        g.ab += ab;
        g.ac += ac;
        g.at += aTot;
      });

      const q = (document.getElementById("inp-sh-search")?.value || "").trim().toLowerCase();
      const baseMFOrder = ["MF1", "MF2", "MF3", "Machining"];
      const prods = (DATA.products || []).filter(p => matchesMFAndLine(p.mf, p.line));

      const emptyShiftTotals = () => ({
        pa_q: 0, pb_q: 0, pc_q: 0, pt_q: 0,
        aa_q: 0, ab_q: 0, ac_q: 0, at_q: 0,
        pa_v: 0, pb_v: 0, pc_v: 0, pt_v: 0,
        aa_v: 0, ab_v: 0, ac_v: 0, at_v: 0
      });

      const mfBuckets = {};
      baseMFOrder.forEach(m => {
        if (STATE.mf !== "ALL" && drNormMFName(STATE.mf) !== m) return;
        mfBuckets[m] = {
          key: `SH::${STATE.shMode}::${selDate}::${m}`,
          mf: m,
          raw_mf: m,
          is_mach: m === "Machining",
          dmy: scopeLabel,
          ...emptyShiftTotals(),
          items: []
        };
      });

      prods.forEach(p => {
        const mfName = drNormMFName(p.mf);
        if (!mfBuckets[mfName]) {
          if (STATE.mf !== "ALL" && drNormMFName(STATE.mf) !== mfName) return;
          mfBuckets[mfName] = {
            key: `SH::${STATE.shMode}::${selDate}::${mfName}`,
            mf: mfName,
            raw_mf: p.mf || mfName,
            is_mach: isMachiningMF(mfName),
            dmy: scopeLabel,
            ...emptyShiftTotals(),
            items: []
          };
        }
        const b = mfBuckets[mfName];
        if (p.mf && b.raw_mf === b.mf) b.raw_mf = p.mf;

        if (q) {
          const hay = `${mfName} ${p.part} ${p.name} ${p.line || ""}`.toLowerCase();
          if (!hay.includes(q)) return;
        }

        const ev = evAgg[p.part] || { pa: 0, pb: 0, pc: 0, pt: 0, aa: 0, ab: 0, ac: 0, at: 0 };
        const pr = b.is_mach ? 0 : Number(p.unit_price || 0);

        const pa_q = ev.pa, pb_q = ev.pb, pc_q = ev.pc, pt_q = ev.pt;
        const aa_q = ev.aa, ab_q = ev.ab, ac_q = ev.ac, at_q = ev.at;
        const pa_v = pa_q * pr, pb_v = pb_q * pr, pc_v = pc_q * pr, pt_v = pt_q * pr;
        const aa_v = aa_q * pr, ab_v = ab_q * pr, ac_v = ac_q * pr, at_v = at_q * pr;

        b.pa_q += pa_q; b.pb_q += pb_q; b.pc_q += pc_q; b.pt_q += pt_q;
        b.aa_q += aa_q; b.ab_q += ab_q; b.ac_q += ac_q; b.at_q += at_q;
        b.pa_v += pa_v; b.pb_v += pb_v; b.pc_v += pc_v; b.pt_v += pt_v;
        b.aa_v += aa_v; b.ab_v += ab_v; b.ac_v += ac_v; b.at_v += at_v;

        const hasAct = (pa_q > 0 || pb_q > 0 || pc_q > 0 || pt_q > 0 || aa_q !== 0 || ab_q !== 0 || ac_q !== 0 || at_q !== 0);
        if (!STATE.shActiveOnly || hasAct) {
          b.total_active_count = (b.total_active_count || 0) + 1;
          const shF = STATE.shFilter || "ALL";
          const isNegSh = shF === "A" ? ((aa_q - pa_q) < -0.001)
            : (shF === "B" ? ((ab_q - pb_q) < -0.001)
            : (shF === "C" ? ((ac_q - pc_q) < -0.001)
            : ((at_q - pt_q) < -0.001 || (aa_q - pa_q) < -0.001 || (ab_q - pb_q) < -0.001 || (ac_q - pc_q) < -0.001)));
          if (!STATE.shNegOnly || isNegSh) {
            const pDevs = getProduct4MDevs(mfName, p.part, p.key, STATE.shMode === "DAY" ? selDate : "", STATE.shMode === "DAY");
            b.items.push({
            key: p.key,
            part: p.part,
            name: p.name,
            line: p.line || "",
            price: pr,
            pa_q, pb_q, pc_q, pt_q,
            aa_q, ab_q, ac_q, at_q,
            pa_v, pb_v, pc_v, pt_v,
            aa_v, ab_v, ac_v, at_v,
            devs: pDevs
            });
          }
        }
      });

      const blocks = Object.values(mfBuckets);
      const plant = emptyShiftTotals();
      blocks.forEach(b => {
        plant.pa_q += b.pa_q; plant.pb_q += b.pb_q; plant.pc_q += b.pc_q; plant.pt_q += b.pt_q;
        plant.aa_q += b.aa_q; plant.ab_q += b.ab_q; plant.ac_q += b.ac_q; plant.at_q += b.at_q;
        if (!b.is_mach) {
          plant.pa_v += b.pa_v; plant.pb_v += b.pb_v; plant.pc_v += b.pc_v; plant.pt_v += b.pt_v;
          plant.aa_v += b.aa_v; plant.ab_v += b.ab_v; plant.ac_v += b.ac_v; plant.at_v += b.at_v;
        }
        // Sort product rows by worst delta first, then highest plan
        b.items.sort((x, y) => ((x.at_q - x.pt_q) - (y.at_q - y.pt_q)) || (y.pt_q - x.pt_q));
      });

      return { selDate, scopeLabel, blocks, plant };
    }

    function drawShiftCompareSVG(boxId, blocks, plant, isVal) {
      const box = document.getElementById(boxId);
      if (!box || box.clientWidth < 80) return;

      const divUnit = !isVal ? 1 : (STATE.scale === "M" ? 1e6 : (STATE.scale === "CR" ? 1e7 : (STATE.scale === "L" ? 1e5 : 1)));
      const fmtBar = v => isVal ? Number(v).toFixed(1) : fmtQty(v);
      const shF = STATE.shFilter || "ALL";

      // Build grouped categories: Plant (A, B, C) or MF-by-MF for selected shift
      let groups = [];
      if (shF === "ALL") {
        const plantPair = (k) => ({
          label: `Plant Sh ${k}`,
          p: (isVal ? plant["p" + k.toLowerCase() + "_v"] : plant["p" + k.toLowerCase() + "_q"]) / divUnit,
          a: (isVal ? plant["a" + k.toLowerCase() + "_v"] : plant["a" + k.toLowerCase() + "_q"]) / divUnit,
          col: k === "A" ? "#1d4ed8" : (k === "B" ? "#0f766e" : "#7c3aed")
        });
        groups = [plantPair("A"), plantPair("B"), plantPair("C")];
        blocks.forEach(b => {
          if (isVal && b.is_mach) return;
          groups.push({
            label: `${b.mf} Total`,
            p: (isVal ? b.pt_v : b.pt_q) / divUnit,
            a: (isVal ? b.at_v : b.at_q) / divUnit,
            col: "#0284c7"
          });
        });
      } else {
        const lk = shF.toLowerCase();
        groups.push({
          label: `Plant Sh ${shF}`,
          p: (isVal ? plant["p" + lk + "_v"] : plant["p" + lk + "_q"]) / divUnit,
          a: (isVal ? plant["a" + lk + "_v"] : plant["a" + lk + "_q"]) / divUnit,
          col: shF === "A" ? "#1d4ed8" : (shF === "B" ? "#0f766e" : "#7c3aed")
        });
        blocks.forEach(b => {
          if (isVal && b.is_mach) return;
          groups.push({
            label: `${b.mf} Sh ${shF}`,
            p: (isVal ? b["p" + lk + "_v"] : b["p" + lk + "_q"]) / divUnit,
            a: (isVal ? b["a" + lk + "_v"] : b["a" + lk + "_q"]) / divUnit,
            col: shF === "A" ? "#1d4ed8" : (shF === "B" ? "#0f766e" : "#7c3aed")
          });
        });
      }

      const w = box.clientWidth - 8;
      const h = box.clientHeight - 8;
      const padL = 58, padR = 14, padT = 28, padB = 34;
      const plotW = Math.max(80, w - padL - padR);
      const plotH = Math.max(50, h - padT - padB);

      const rawMax = Math.max(1, ...groups.map(g => Math.max(g.p, g.a))) * 1.24;
      const nice = computeNiceAxis(rawMax, 4);
      const maxV = nice.axisMax;
      const grpW = plotW / Math.max(1, groups.length);
      const barW = Math.min(28, Math.max(8, (grpW * 0.68) / 2));

      let svg = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" shape-rendering="geometricPrecision" text-rendering="geometricPrecision">`;
      svg += `
        <rect x="${padL}" y="5" width="10" height="10" fill="#17365d" rx="2"/>
        <text x="${padL + 15}" y="14" fill="var(--text-main)" font-size="10" font-weight="800">Shift Plan</text>
        <rect x="${padL + 88}" y="5" width="10" height="10" fill="#0ea5e9" rx="2"/>
        <text x="${padL + 103}" y="14" fill="var(--text-main)" font-size="10" font-weight="800">Shift Actual</text>
        <text x="${w - padR}" y="14" text-anchor="end" fill="var(--text-muted)" font-size="9.5" font-weight="700">Unit: ${isVal ? scaleUnitLabel() : "Nos"}</text>
      `;

      for (let i = 0; i <= 4; i++) {
        const y = padT + plotH - (plotH * i / 4);
        const tv = maxV * i / 4;
        svg += `<line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="var(--border)" stroke-dasharray="2,2"/>`;
        svg += `<text x="${padL - 6}" y="${y + 3}" text-anchor="end" fill="var(--text-main)" font-size="9.5" font-weight="700">${fmtAxisTick(tv)}</text>`;
      }

      groups.forEach((g, i) => {
        const cx = padL + i * grpW + grpW / 2;
        const hP = Math.max(0, (g.p / maxV) * plotH);
        const hA = Math.max(0, (g.a / maxV) * plotH);
        const ach = g.p > 0 ? (g.a / g.p * 100) : (g.a > 0 ? 100 : 0);
        const aCol = g.p > 0 ? (ach >= 95 ? "#059669" : (ach >= 80 ? "#f59e0b" : "#ef4444")) : g.col;

        svg += `<rect x="${cx - barW - 1.5}" y="${padT + plotH - hP}" width="${barW}" height="${hP}" fill="#17365d" rx="2"><title>${g.label} Plan: ${fmtBar(g.p)}</title></rect>`;
        svg += `<rect x="${cx + 1.5}" y="${padT + plotH - hA}" width="${barW}" height="${hA}" fill="${aCol}" rx="2"><title>${g.label} Actual: ${fmtBar(g.a)} (${ach.toFixed(1)}%)</title></rect>`;

        if (g.p > 0.005) {
          svg += `<text x="${cx - barW / 2 - 1.5}" y="${Math.max(padT + 9, padT + plotH - hP - 3)}" text-anchor="middle" fill="var(--text-main)" font-size="9" font-weight="800">${fmtBar(g.p)}</text>`;
        }
        if (g.a > 0.005) {
          svg += `<text x="${cx + barW / 2 + 1.5}" y="${Math.max(padT + 9, padT + plotH - hA - 3)}" text-anchor="middle" fill="${aCol}" font-size="9" font-weight="900">${fmtBar(g.a)}</text>`;
        }
        svg += `<text x="${cx}" y="${padT + plotH + 14}" text-anchor="middle" fill="var(--text-main)" font-size="9.5" font-weight="800">${escHtml(g.label)}</text>`;
        if (g.p > 0 || g.a > 0) {
          svg += `<text x="${cx}" y="${padT + plotH + 26}" text-anchor="middle" fill="${aCol}" font-size="8.5" font-weight="900">${ach.toFixed(0)}%</text>`;
        }
      });

      svg += `</svg>`;
      box.innerHTML = svg;
    }

    function renderShiftReportTab() {
      const th = document.getElementById("th-shift-matrix");
      const tb = document.getElementById("tb-shift-matrix");
      const tf = document.getElementById("tf-shift-matrix");
      const tbSum = document.getElementById("tb-shift-plant-sum");
      const tfSum = document.getElementById("tf-shift-plant-sum");
      if (!th || !tb || !tf || !tbSum || !tfSum) return;

      const { selDate, scopeLabel, blocks, plant } = buildShiftReportData();
      const isVal = STATE.shUnit === "VAL";
      const shF = STATE.shFilter || "ALL";
      const fmtM = v => isVal ? fmtVal(v) : fmtQty(v);

      const tzInfo = DATA.meta.tz_info || {};
      const tzMetaEl = document.getElementById("sh-tz-meta");
      if (tzMetaEl) {
        tzMetaEl.textContent = tzInfo.used_time_shift
          ? `SAP DE→IST Active (${tzInfo.tz_source || "TZ_Config"} • Day Start ${tzInfo.shift_day_start || "07:30"} IST • ${tzInfo.shifted_rows || 0} rows shifted across midnight)`
          : `Note: Upload MB51 with 'Entered on' & 'Entered at' columns to split actuals into Shifts A/B/C (currently using Posting Date)`;
      }

      const hdrEl = document.getElementById("sh-hdr-title");
      if (hdrEl) {
        hdrEl.textContent = `Shift-Level Production Plan vs Actual — ${scopeLabel} (${isVal ? "Value: " + scaleUnitLabel() : "Quantity: Nos"})`;
      }

      // 1. Update 4 Executive Shift KPI Cards
      const updateShKpi = (prefix, pVal, aVal, barCol) => {
        const diff = aVal - pVal;
        const ach = pVal > 0 ? (aVal / pVal * 100) : (aVal > 0 ? 100 : 0);
        const cls = ach >= 95 ? "green" : (ach >= 80 ? "amber" : "red");
        const elAch = document.getElementById(`sh-kpi-${prefix}-ach`);
        if (elAch) { elAch.textContent = `${ach.toFixed(1)}% Ach`; elAch.className = `pill ${cls}`; }
        const elMain = document.getElementById(`sh-kpi-${prefix}-main`);
        if (elMain) elMain.textContent = isVal ? fmtVal(aVal) : `${fmtQty(aVal)} Nos`;
        const elPlan = document.getElementById(`sh-kpi-${prefix}-plan`);
        if (elPlan) elPlan.textContent = `Plan: ${fmtM(pVal)}`;
        const elDel = document.getElementById(`sh-kpi-${prefix}-delta`);
        if (elDel) {
          elDel.textContent = `Delta: ${diff >= 0 ? "+" : ""}${fmtM(diff)}`;
          elDel.style.color = diff < 0 ? "var(--red)" : "var(--green)";
        }
        const elBar = document.getElementById(`sh-kpi-${prefix}-bar`);
        if (elBar) {
          elBar.style.width = `${Math.min(100, Math.max(0, ach))}%`;
          elBar.style.background = ach >= 95 ? "#059669" : (ach >= 80 ? "#d97706" : (pVal > 0 ? "#dc2626" : barCol));
        }
      };

      const pA = isVal ? plant.pa_v : plant.pa_q, aA = isVal ? plant.aa_v : plant.aa_q;
      const pB = isVal ? plant.pb_v : plant.pb_q, aB = isVal ? plant.ab_v : plant.ab_q;
      const pC = isVal ? plant.pc_v : plant.pc_q, aC = isVal ? plant.ac_v : plant.ac_q;
      const pT = isVal ? plant.pt_v : plant.pt_q, aT = isVal ? plant.at_v : plant.at_q;

      updateShKpi("a", pA, aA, "#1d4ed8");
      updateShKpi("b", pB, aB, "#0f766e");
      updateShKpi("c", pC, aC, "#7c3aed");
      updateShKpi("t", pT, aT, "#17365d");

      const shTotAct = aA + aB + aC;
      const shareStr = shTotAct > 0
        ? `A:${(aA / shTotAct * 100).toFixed(0)}% • B:${(aB / shTotAct * 100).toFixed(0)}% • C:${(aC / shTotAct * 100).toFixed(0)}%`
        : "A:0% • B:0% • C:0%";
      const elShare = document.getElementById("sh-kpi-t-share");
      if (elShare) elShare.textContent = `Share ${shareStr}`;

      // 2. Render Plant-Wide Shift Summary Table (Value & Qty side-by-side)
      const shiftRowsMeta = [
        { k: "A", lbl: "Shift A", time: "07:30–16:00", pv: plant.pa_v, av: plant.aa_v, pq: plant.pa_q, aq: plant.aa_q },
        { k: "B", lbl: "Shift B", time: "16:00–00:30", pv: plant.pb_v, av: plant.ab_v, pq: plant.pb_q, aq: plant.ab_q },
        { k: "C", lbl: "Shift C", time: "00:30–07:30", pv: plant.pc_v, av: plant.ac_v, pq: plant.pc_q, aq: plant.ac_q },
      ];
      const totActQtySum = plant.aa_q + plant.ab_q + plant.ac_q;
      tbSum.innerHTML = shiftRowsMeta.map(s => {
        const dq = s.aq - s.pq;
        const ach = s.pq > 0 ? (s.aq / s.pq * 100) : (s.aq > 0 ? 100 : 0);
        const share = totActQtySum > 0 ? (s.aq / totActQtySum * 100) : 0;
        const cls = ach >= 95 ? "green" : (ach >= 80 ? "amber" : "red");
        return `
          <tr style="cursor:pointer" onclick="setShiftFilter('${s.k}')">
            <td><span class="sh-badge sh-${s.k}">${s.lbl}</span> <span style="font-size:9.5px;color:var(--text-muted)">${s.time}</span></td>
            <td class="num">${fmtVal(s.pv)}</td>
            <td class="num" style="font-weight:800">${fmtVal(s.av)}</td>
            <td class="num" style="color:var(--blue);font-weight:700">${fmtQty(s.pq)}</td>
            <td class="num" style="font-weight:800">${fmtQty(s.aq)}</td>
            <td class="num" style="color:${dq < 0 ? 'var(--red)' : 'var(--green)'};font-weight:800">${dq >= 0 ? "+" : ""}${fmtQty(dq)}</td>
            <td class="num"><span class="pill ${cls}">${ach.toFixed(1)}%</span></td>
            <td class="num" style="font-weight:700">${share.toFixed(1)}%</td>
          </tr>
        `;
      }).join("");

      const totDQ = plant.at_q - plant.pt_q;
      const totAchQ = plant.pt_q > 0 ? (plant.at_q / plant.pt_q * 100) : (plant.at_q > 0 ? 100 : 0);
      tfSum.innerHTML = `
        <tr>
          <td><span class="sh-badge sh-TOT">24-HR TOTAL</span></td>
          <td class="num">${fmtVal(plant.pt_v)}</td>
          <td class="num">${fmtVal(plant.at_v)}</td>
          <td class="num">${fmtQty(plant.pt_q)}</td>
          <td class="num">${fmtQty(plant.at_q)}</td>
          <td class="num" style="color:${totDQ < 0 ? 'var(--red)' : 'var(--green)'}">${totDQ >= 0 ? "+" : ""}${fmtQty(totDQ)}</td>
          <td class="num">${totAchQ.toFixed(1)}%</td>
          <td class="num">100%</td>
        </tr>
      `;

      // 3. Draw Shift Comparison SVG Chart
      drawShiftCompareSVG("chart-shift-compare", blocks, plant, isVal);

      // 4. Render Main MiniFactory x Shift Matrix with Product Drill-Down
      if (shF === "ALL") {
        th.innerHTML = `
          <tr class="sh-grp-hdr">
            <th rowspan="2" style="background:#17365d;vertical-align:middle;width:105px;">Date</th>
            <th rowspan="2" style="background:#17365d;vertical-align:middle;width:155px;">MiniFactory</th>
            <th colspan="4" style="background:#1d4ed8;">Shift A (07:30 – 16:00 IST)</th>
            <th colspan="4" style="background:#0f766e;">Shift B (16:00 – 00:30 IST)</th>
            <th colspan="4" style="background:#7c3aed;">Shift C (00:30 – 07:30 IST)</th>
            <th colspan="4" style="background:#17365d;">24-Hr Day Total</th>
          </tr>
          <tr class="sh-sub-hdr">
            <th class="num sh-sep-l">Plan</th><th class="num">Actual</th><th class="num">Delta</th><th class="num">Ach%</th>
            <th class="num sh-sep-l">Plan</th><th class="num">Actual</th><th class="num">Delta</th><th class="num">Ach%</th>
            <th class="num sh-sep-l">Plan</th><th class="num">Actual</th><th class="num">Delta</th><th class="num">Ach%</th>
            <th class="num sh-sep-l">Plan</th><th class="num">Actual</th><th class="num">Delta</th><th class="num">Ach%</th>
          </tr>
        `;

        const cellQuad = (pV, aV, hideVal) => {
          if (hideVal) return `<td class="num sh-sep-l">--</td><td class="num">--</td><td class="num">--</td><td class="num">--</td>`;
          const d = aV - pV;
          const ach = pV > 0 ? (aV / pV * 100) : (aV > 0 ? 100 : 0);
          const col = d < 0 ? "var(--red)" : "var(--green)";
          const pCls = ach >= 95 ? "green" : (ach >= 80 ? "amber" : "red");
          return `
            <td class="num sh-sep-l" style="color:var(--blue);font-weight:700">${fmtM(pV)}</td>
            <td class="num" style="font-weight:800">${fmtM(aV)}</td>
            <td class="num" style="color:${col};font-weight:800">${d >= 0 ? "+" : ""}${fmtM(d)}</td>
            <td class="num"><span class="pill ${pCls}">${ach.toFixed(0)}%</span></td>
          `;
        };

        tb.innerHTML = "";
        blocks.forEach(b => {
          const hideV = isVal && b.is_mach;
          const isOpen = STATE.shExpanded.includes(b.key);
          const icon = isOpen ? "▾" : "▸";
          const mfEscJs = String(b.raw_mf || b.mf).replace(/'/g, "\\'");

          tb.innerHTML += `
            <tr class="dr-mf-row ${isOpen ? 'dr-expanded-row' : ''}" onclick="toggleShiftReportMF('${escHtml(b.key)}')">
              <td style="font-weight:700;white-space:nowrap">${escHtml(b.dmy)}</td>
              <td class="dr-mf-cell">
                <span class="dr-toggle-icon">${icon}</span>
                <span class="dr-mf-pill ${drMFPillClass(b.mf)}">${escHtml(b.mf)}</span>
                <span style="font-size:9.5px;color:var(--text-muted);font-weight:700;margin-left:3px;">(${b.items.length})</span>
              </td>
              ${cellQuad(isVal ? b.pa_v : b.pa_q, isVal ? b.aa_v : b.aa_q, hideV)}
              ${cellQuad(isVal ? b.pb_v : b.pb_q, isVal ? b.ab_v : b.ab_q, hideV)}
              ${cellQuad(isVal ? b.pc_v : b.pc_q, isVal ? b.ac_v : b.ac_q, hideV)}
              ${cellQuad(isVal ? b.pt_v : b.pt_q, isVal ? b.at_v : b.at_q, hideV)}
            </tr>
          `;

          if (isOpen) {
            let innerRows = "";
            if (!b.items.length) {
              innerRows = `<tr><td colspan="15" class="center" style="padding:10px;color:var(--text-muted)">No active shift products for ${escHtml(b.mf)}.</td></tr>`;
            } else {
              b.items.forEach(it => {
                const pDev = (it.devs && it.devs[0]) || null;
                const dBadge = pDev
                  ? `<span class="m4-badge m4-${escHtml(pDev["4M Category"] || "Machine")}">${escHtml(pDev["4M Category"] || "")}</span> ${escHtml(String(pDev["Issues"] || "").slice(0, 48))}`
                  : `<span style="color:var(--text-muted)">--</span>`;
                const pKeyEsc = String(it.key || `PART::${b.raw_mf}::${it.part}`).replace(/'/g, "\\'");
                const pNoEsc = String(it.part || "").replace(/'/g, "\\'");
                const pNmEsc = String(it.name || "").replace(/'/g, "\\'");

                const trip = (pv, av) => {
                  if (hideV) return `<td class="num sh-sep-l">--</td><td class="num">--</td><td class="num">--</td>`;
                  const dl = av - pv;
                  return `
                    <td class="num sh-sep-l">${fmtM(pv)}</td>
                    <td class="num" style="font-weight:700">${fmtM(av)}</td>
                    <td class="num" style="color:${dl < 0 ? 'var(--red)' : 'var(--green)'};font-weight:800">${dl >= 0 ? "+" : ""}${fmtM(dl)}</td>
                  `;
                };
                const tPv = isVal ? it.pt_v : it.pt_q, tAv = isVal ? it.at_v : it.at_q;
                const tAch = tPv > 0 ? (tAv / tPv * 100) : (tAv > 0 ? 100 : 0);

                innerRows += `
                  <tr>
                    <td style="font-weight:800;color:var(--blue);white-space:nowrap">${escHtml(it.part)}</td>
                    <td style="min-width:130px;max-width:210px;white-space:normal;">${escHtml(it.name)}</td>
                    ${trip(isVal ? it.pa_v : it.pa_q, isVal ? it.aa_v : it.aa_q)}
                    ${trip(isVal ? it.pb_v : it.pb_q, isVal ? it.ab_v : it.ab_q)}
                    ${trip(isVal ? it.pc_v : it.pc_q, isVal ? it.ac_v : it.ac_q)}
                    ${trip(tPv, tAv)}
                    <td class="num"><span class="pill ${tAch >= 95 ? 'green' : (tAch >= 80 ? 'amber' : 'red')}">${tAch.toFixed(0)}%</span></td>
                    <td class="wrap-cell" style="min-width:140px;">${dBadge}</td>
                    <td class="center"><button class="btn-log" onclick="event.stopPropagation();openNew4MModal('${pKeyEsc}','PART','${mfEscJs}','${pNoEsc}','${pNmEsc}')">+4M</button></td>
                  </tr>
                `;
              });
            }

            tb.innerHTML += `
              <tr class="dr-drill-wrap">
                <td colspan="18">
                  <div class="dr-drill-inner">
                    <div class="dr-drill-sec-hdr">
                      <span>🔎 ${escHtml(b.mf)} — Product-Level Shift Plan vs Actual (${escHtml(b.dmy)})</span>
                      <div style="display:flex;align-items:center;gap:6px;">
                        <button class="btn-xs" style="${STATE.shNegOnly ? 'background:#9b2c2c;color:#fff;border-color:#9b2c2c;' : 'background:#fdf2f2;color:#9b2c2c;border-color:#f5c2c7;'}" onclick="event.stopPropagation();toggleShiftReportNegOnly(!STATE.shNegOnly)">${STATE.shNegOnly ? 'Showing Negative Only (<0) • Show All' : 'Filter: Negative Only (<0)'}</button>
                        <span class="pill ${STATE.shNegOnly ? 'red' : 'blue'}">${STATE.shNegOnly ? (b.items.length + ' Negative of ' + (b.total_active_count || b.items.length)) : (b.items.length + ' Products')} • ${isVal ? "Value (" + scaleUnitLabel() + ")" : "Qty (Nos)"}</span>
                      </div>
                    </div>
                    <div style="overflow-x:auto;">
                      <table class="data-grid">
                        <thead>
                          <tr>
                            <th rowspan="2">Product No.</th>
                            <th rowspan="2">Product Name</th>
                            <th colspan="3" class="center sh-sep-l" style="background:#1d4ed8;color:#fff;">Shift A (07:30–16:00)</th>
                            <th colspan="3" class="center sh-sep-l" style="background:#0f766e;color:#fff;">Shift B (16:00–00:30)</th>
                            <th colspan="3" class="center sh-sep-l" style="background:#7c3aed;color:#fff;">Shift C (00:30–07:30)</th>
                            <th colspan="4" class="center sh-sep-l" style="background:#17365d;color:#fff;">24-Hr Total</th>
                            <th rowspan="2">4M Issue</th>
                            <th rowspan="2" class="center">+4M</th>
                          </tr>
                          <tr>
                            <th class="num sh-sep-l">Plan</th><th class="num">Act</th><th class="num">Δ</th>
                            <th class="num sh-sep-l">Plan</th><th class="num">Act</th><th class="num">Δ</th>
                            <th class="num sh-sep-l">Plan</th><th class="num">Act</th><th class="num">Δ</th>
                            <th class="num sh-sep-l">Plan</th><th class="num">Act</th><th class="num">Δ</th><th class="num">Ach%</th>
                          </tr>
                        </thead>
                        <tbody>${innerRows}</tbody>
                      </table>
                    </div>
                  </div>
                </td>
              </tr>
            `;
          }
        });

        tf.innerHTML = `
          <tr>
            <td>${escHtml(scopeLabel)}</td>
            <td>TOTAL</td>
            ${cellQuad(pA, aA, false)}
            ${cellQuad(pB, aB, false)}
            ${cellQuad(pC, aC, false)}
            ${cellQuad(pT, aT, false)}
          </tr>
        `;
      } else {
        // Single Shift Focus Mode (Shift A, B, or C) — Shows BOTH Value & Qty cleanly!
        const lk = shF.toLowerCase();
        const shTitle = shF === "A" ? "Shift A (07:30–16:00)" : (shF === "B" ? "Shift B (16:00–00:30)" : "Shift C (00:30–07:30)");
        const shHdrBg = shF === "A" ? "#1d4ed8" : (shF === "B" ? "#0f766e" : "#7c3aed");
        th.innerHTML = `
          <tr>
            <th style="background:${shHdrBg};color:#fff;">Date</th>
            <th style="background:${shHdrBg};color:#fff;">MiniFactory</th>
            <th style="background:${shHdrBg};color:#fff;">Shift (IST)</th>
            <th class="num" style="background:${shHdrBg};color:#fff;">Shift Plan (Value)</th>
            <th class="num" style="background:${shHdrBg};color:#fff;">Shift Actual (Value)</th>
            <th class="num" style="background:${shHdrBg};color:#fff;">Delta (Value)</th>
            <th class="num" style="background:${shHdrBg};color:#fff;">Shift Plan (Qty)</th>
            <th class="num" style="background:${shHdrBg};color:#fff;">Shift Actual (Qty)</th>
            <th class="num" style="background:${shHdrBg};color:#fff;">Delta (Qty)</th>
            <th class="num" style="background:${shHdrBg};color:#fff;">Ach %</th>
          </tr>
        `;

        tb.innerHTML = "";
        blocks.forEach(b => {
          const pv = b["p" + lk + "_v"], av = b["a" + lk + "_v"], dv = av - pv;
          const pq = b["p" + lk + "_q"], aq = b["a" + lk + "_q"], dq = aq - pq;
          const ach = (isVal && !b.is_mach)
            ? (pv > 0 ? (av / pv * 100) : (av > 0 ? 100 : 0))
            : (pq > 0 ? (aq / pq * 100) : (aq > 0 ? 100 : 0));
          const isOpen = STATE.shExpanded.includes(b.key);
          const icon = isOpen ? "▾" : "▸";
          const mfEscJs = String(b.raw_mf || b.mf).replace(/'/g, "\\'");

          tb.innerHTML += `
            <tr class="dr-mf-row ${isOpen ? 'dr-expanded-row' : ''}" onclick="toggleShiftReportMF('${escHtml(b.key)}')">
              <td style="font-weight:700">${escHtml(b.dmy)}</td>
              <td class="dr-mf-cell"><span class="dr-toggle-icon">${icon}</span><span class="dr-mf-pill ${drMFPillClass(b.mf)}">${escHtml(b.mf)}</span></td>
              <td><span class="sh-badge sh-${shF}">${shTitle}</span></td>
              <td class="num" style="color:var(--blue);font-weight:700">${b.is_mach ? "--" : fmtVal(pv)}</td>
              <td class="num" style="font-weight:800">${b.is_mach ? "--" : fmtVal(av)}</td>
              <td class="num" style="color:${b.is_mach ? 'var(--text-muted)' : (dv < 0 ? 'var(--red)' : 'var(--green)')};font-weight:900">${b.is_mach ? "--" : ((dv >= 0 ? "+" : "") + fmtVal(dv))}</td>
              <td class="num" style="color:var(--blue);font-weight:700">${fmtQty(pq)}</td>
              <td class="num" style="font-weight:800">${fmtQty(aq)}</td>
              <td class="num" style="color:${dq < 0 ? 'var(--red)' : 'var(--green)'};font-weight:900">${dq >= 0 ? "+" : ""}${fmtQty(dq)}</td>
              <td class="num"><span class="pill ${ach >= 95 ? 'green' : (ach >= 80 ? 'amber' : 'red')}">${ach.toFixed(1)}%</span></td>
            </tr>
          `;

          if (isOpen) {
            const shItems = b.items.filter(it => !STATE.shActiveOnly || it["p" + lk + "_q"] > 0 || it["a" + lk + "_q"] !== 0);
            let innerRows = !shItems.length
              ? `<tr><td colspan="10" class="center" style="padding:10px;color:var(--text-muted)">No active products in ${shTitle} for ${escHtml(b.mf)}.</td></tr>`
              : shItems.map(it => {
                  const ipv = it["p" + lk + "_v"], iav = it["a" + lk + "_v"], idv = iav - ipv;
                  const ipq = it["p" + lk + "_q"], iaq = it["a" + lk + "_q"], idq = iaq - ipq;
                  const iach = ipq > 0 ? (iaq / ipq * 100) : (iaq > 0 ? 100 : 0);
                  const pKeyEsc = String(it.key || `PART::${b.raw_mf}::${it.part}`).replace(/'/g, "\\'");
                  const pNoEsc = String(it.part || "").replace(/'/g, "\\'");
                  const pNmEsc = String(it.name || "").replace(/'/g, "\\'");
                  return `
                    <tr>
                      <td style="font-weight:800;color:var(--blue)">${escHtml(it.part)}</td>
                      <td>${escHtml(it.name)}</td>
                      <td class="num">${b.is_mach ? "--" : fmtVal(ipv)}</td>
                      <td class="num" style="font-weight:700">${b.is_mach ? "--" : fmtVal(iav)}</td>
                      <td class="num" style="color:${b.is_mach ? 'var(--text-muted)' : (idv < 0 ? 'var(--red)' : 'var(--green)')};font-weight:800">${b.is_mach ? "--" : ((idv >= 0 ? "+" : "") + fmtVal(idv))}</td>
                      <td class="num">${fmtQty(ipq)}</td>
                      <td class="num" style="font-weight:700">${fmtQty(iaq)}</td>
                      <td class="num" style="color:${idq < 0 ? 'var(--red)' : 'var(--green)'};font-weight:800">${idq >= 0 ? "+" : ""}${fmtQty(idq)}</td>
                      <td class="num"><span class="pill ${iach >= 95 ? 'green' : (iach >= 80 ? 'amber' : 'red')}">${iach.toFixed(1)}%</span></td>
                      <td class="center"><button class="btn-log" onclick="event.stopPropagation();openNew4MModal('${pKeyEsc}','PART','${mfEscJs}','${pNoEsc}','${pNmEsc}')">+4M</button></td>
                    </tr>
                  `;
                }).join("");

            tb.innerHTML += `
              <tr class="dr-drill-wrap">
                <td colspan="10">
                  <div class="dr-drill-inner">
                    <div class="dr-drill-sec-hdr">
                      <span>🔎 ${escHtml(b.mf)} — ${shTitle} Product Breakdown (${escHtml(b.dmy)})</span>
                      <span class="pill blue">${shItems.length} Products</span>
                    </div>
                    <table class="data-grid">
                      <thead>
                        <tr>
                          <th>Product No.</th><th>Product Name</th>
                          <th class="num">Plan (Val)</th><th class="num">Actual (Val)</th><th class="num">Delta (Val)</th>
                          <th class="num">Plan (Qty)</th><th class="num">Actual (Qty)</th><th class="num">Delta (Qty)</th>
                          <th class="num">Ach %</th><th class="center">+4M</th>
                        </tr>
                      </thead>
                      <tbody>${innerRows}</tbody>
                    </table>
                  </div>
                </td>
              </tr>
            `;
          }
        });

        const tPV = plant["p" + lk + "_v"], tAV = plant["a" + lk + "_v"], tDV = tAV - tPV;
        const tPQ = plant["p" + lk + "_q"], tAQ = plant["a" + lk + "_q"], tDQ = tAQ - tPQ;
        const tAch = tPQ > 0 ? (tAQ / tPQ * 100) : (tAQ > 0 ? 100 : 0);
        tf.innerHTML = `
          <tr>
            <td>${escHtml(scopeLabel)}</td>
            <td>TOTAL</td>
            <td><span class="sh-badge sh-${shF}">${shTitle}</span></td>
            <td class="num">${fmtVal(tPV)}</td>
            <td class="num">${fmtVal(tAV)}</td>
            <td class="num" style="color:${tDV < 0 ? 'var(--red)' : 'var(--green)'}">${tDV >= 0 ? "+" : ""}${fmtVal(tDV)}</td>
            <td class="num">${fmtQty(tPQ)}</td>
            <td class="num">${fmtQty(tAQ)}</td>
            <td class="num" style="color:${tDQ < 0 ? 'var(--red)' : 'var(--green)'}">${tDQ >= 0 ? "+" : ""}${fmtQty(tDQ)}</td>
            <td class="num">${tAch.toFixed(1)}%</td>
          </tr>
        `;
      }
    }

    function exportShiftSummaryCSV() {
      const { scopeLabel, blocks } = buildShiftReportData();
      const rows = [[
        "Date/Scope", "MiniFactory",
        "Shift A Plan (Qty)", "Shift A Actual (Qty)", "Shift A Delta (Qty)",
        "Shift B Plan (Qty)", "Shift B Actual (Qty)", "Shift B Delta (Qty)",
        "Shift C Plan (Qty)", "Shift C Actual (Qty)", "Shift C Delta (Qty)",
        "Total Plan (Qty)", "Total Actual (Qty)", "Total Delta (Qty)",
        "Shift A Plan (Val)", "Shift A Actual (Val)",
        "Shift B Plan (Val)", "Shift B Actual (Val)",
        "Shift C Plan (Val)", "Shift C Actual (Val)",
        "Total Plan (Val)", "Total Actual (Val)"
      ]];
      blocks.forEach(b => {
        rows.push([
          scopeLabel, b.mf,
          b.pa_q.toFixed(0), b.aa_q.toFixed(0), (b.aa_q - b.pa_q).toFixed(0),
          b.pb_q.toFixed(0), b.ab_q.toFixed(0), (b.ab_q - b.pb_q).toFixed(0),
          b.pc_q.toFixed(0), b.ac_q.toFixed(0), (b.ac_q - b.pc_q).toFixed(0),
          b.pt_q.toFixed(0), b.at_q.toFixed(0), (b.at_q - b.pt_q).toFixed(0),
          b.is_mach ? "" : b.pa_v.toFixed(2), b.is_mach ? "" : b.aa_v.toFixed(2),
          b.is_mach ? "" : b.pb_v.toFixed(2), b.is_mach ? "" : b.ab_v.toFixed(2),
          b.is_mach ? "" : b.pc_v.toFixed(2), b.is_mach ? "" : b.ac_v.toFixed(2),
          b.is_mach ? "" : b.pt_v.toFixed(2), b.is_mach ? "" : b.at_v.toFixed(2)
        ]);
      });
      const csv = rows.map(r => r.map(x => `"${String(x ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `Shift_Summary_${fmtDRDateDMY(STATE.selectedDate || "Report")}.csv`;
      a.click();
    }

    function exportShiftDetailCSV() {
      const { scopeLabel, blocks } = buildShiftReportData();
      const rows = [[
        "Date/Scope", "MiniFactory", "Product No.", "Product Name",
        "Shift A Plan (Qty)", "Shift A Actual (Qty)", "Shift A Delta (Qty)",
        "Shift B Plan (Qty)", "Shift B Actual (Qty)", "Shift B Delta (Qty)",
        "Shift C Plan (Qty)", "Shift C Actual (Qty)", "Shift C Delta (Qty)",
        "Total Plan (Qty)", "Total Actual (Qty)", "Total Delta (Qty)",
        "Total Plan (Val)", "Total Actual (Val)", "Total Delta (Val)"
      ]];
      blocks.forEach(b => {
        b.items.forEach(it => {
          rows.push([
            scopeLabel, b.mf, it.part, it.name,
            it.pa_q.toFixed(0), it.aa_q.toFixed(0), (it.aa_q - it.pa_q).toFixed(0),
            it.pb_q.toFixed(0), it.ab_q.toFixed(0), (it.ab_q - it.pb_q).toFixed(0),
            it.pc_q.toFixed(0), it.ac_q.toFixed(0), (it.ac_q - it.pc_q).toFixed(0),
            it.pt_q.toFixed(0), it.at_q.toFixed(0), (it.at_q - it.pt_q).toFixed(0),
            b.is_mach ? "" : it.pt_v.toFixed(2), b.is_mach ? "" : it.at_v.toFixed(2), b.is_mach ? "" : (it.at_v - it.pt_v).toFixed(2)
          ]);
        });
      });
      const csv = rows.map(r => r.map(x => `"${String(x ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `Shift_Product_Detail_${fmtDRDateDMY(STATE.selectedDate || "Report")}.csv`;
      a.click();
    }

    function downloadShiftReportPPTX() {
      const { scopeLabel, blocks, plant } = buildShiftReportData();
      const dmy = fmtDRDateDMY(STATE.selectedDate || DATA.meta.default_ref_date || "");
      const unitLbl = scaleUnitLabel();
      const isVal = STATE.shUnit === "VAL";
      const fmtM = v => isVal ? fmtVal(v) : fmtQty(v);
      const inToEmu = v => Math.round(v * 914400);

      function shPara(text, szPt, bold, colorHex, align = "l") {
        if (!text) return `<a:p><a:pPr algn="${align}"/><a:endParaRPr lang="en-US" sz="${Math.round(szPt * 100)}"/></a:p>`;
        return `<a:p><a:pPr algn="${align}"/><a:r><a:rPr lang="en-US" sz="${Math.round(szPt * 100)}" b="${bold ? "1" : "0"}"><a:solidFill><a:srgbClr val="${colorHex}"/></a:solidFill><a:latin typeface="Segoe UI"/></a:rPr><a:t>${xmlEsc(text)}</a:t></a:r></a:p>`;
      }
      function shTxBox(id, name, x, y, w, h, parasXml, fillHex = null) {
        const fillXml = fillHex ? `<a:solidFill><a:srgbClr val="${fillHex}"/></a:solidFill>` : `<a:noFill/>`;
        return `<p:sp>
          <p:nvSpPr><p:cNvPr id="${id}" name="${xmlEsc(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="${inToEmu(x)}" y="${inToEmu(y)}"/><a:ext cx="${inToEmu(w)}" cy="${inToEmu(h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fillXml}<a:ln><a:noFill/></a:ln></p:spPr>
          <p:txBody><a:bodyPr wrap="square" lIns="91440" tIns="45720" rIns="91440" bIns="45720"/><a:lstStyle/>${parasXml}</p:txBody>
        </p:sp>`;
      }
      function shPic(id, name, rId, x, y, w, h) {
        return `<p:pic>
          <p:nvPicPr><p:cNvPr id="${id}" name="${xmlEsc(name)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>
          <p:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
          <p:spPr><a:xfrm><a:off x="${inToEmu(x)}" y="${inToEmu(y)}"/><a:ext cx="${inToEmu(w)}" cy="${inToEmu(h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        </p:pic>`;
      }
      function shWrapSlide(bgHex, shapesXml) {
        return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bgHex}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${shapesXml}</p:spTree>
  </p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;
      }

      // Render Slide 2: Plant Shift KPI Cards + MiniFactory x Shift Matrix PNG
      function renderShiftOverviewPng(W, H) {
        const c = document.createElement("canvas");
        c.width = W * 2; c.height = H * 2;
        const ctx = c.getContext("2d");
        ctx.scale(2, 2);
        ctx.imageSmoothingEnabled = true;

        ctx.fillStyle = "#f1f5f9";
        ctx.fillRect(0, 0, W, H);

        const kpiW = (W - 48) / 4;
        const kList = [
          { lbl: "SHIFT A (07:30–16:00)", p: isVal ? plant.pa_v : plant.pa_q, a: isVal ? plant.aa_v : plant.aa_q, col: "#1d4ed8" },
          { lbl: "SHIFT B (16:00–00:30)", p: isVal ? plant.pb_v : plant.pb_q, a: isVal ? plant.ab_v : plant.ab_q, col: "#0f766e" },
          { lbl: "SHIFT C (00:30–07:30)", p: isVal ? plant.pc_v : plant.pc_q, a: isVal ? plant.ac_v : plant.ac_q, col: "#7c3aed" },
          { lbl: "24-HR DAY TOTAL",       p: isVal ? plant.pt_v : plant.pt_q, a: isVal ? plant.at_v : plant.at_q, col: "#17365d" }
        ];
        kList.forEach((k, idx) => {
          const kx = idx * (kpiW + 16);
          const d = k.a - k.p;
          const ach = k.p > 0 ? (k.a / k.p * 100) : (k.a > 0 ? 100 : 0);
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(kx, 0, kpiW, 96);
          ctx.strokeStyle = "#cbd5e1";
          ctx.strokeRect(kx, 0, kpiW, 96);
          ctx.fillStyle = k.col;
          ctx.fillRect(kx, 0, 6, 96);

          ctx.fillStyle = "#475569";
          ctx.font = "bold 12px Segoe UI, Arial, sans-serif";
          ctx.fillText(k.lbl, kx + 16, 24);
          ctx.fillStyle = "#0f172a";
          ctx.font = "bold 23px Segoe UI, Arial, sans-serif";
          ctx.fillText(isVal ? fmtVal(k.a) : `${fmtQty(k.a)} Nos`, kx + 16, 56);
          ctx.font = "bold 12.5px Segoe UI, Arial, sans-serif";
          ctx.fillStyle = d < 0 ? "#dc2626" : "#059669";
          ctx.fillText(`Plan: ${fmtM(k.p)}  |  Δ: ${d >= 0 ? "+" : ""}${fmtM(d)} (${ach.toFixed(1)}%)`, kx + 16, 82);
        });

        // Matrix Table
        const ty = 116;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, ty, W, H - ty);
        ctx.strokeStyle = "#cbd5e1";
        ctx.strokeRect(0, ty, W, H - ty);

        // Group Headers
        const xMF = 16, xA = 230, xB = 620, xC = 1010, xT = 1400;
        const blkW = 390;
        ctx.fillStyle = "#17365d"; ctx.fillRect(0, ty, xA, 38);
        ctx.fillStyle = "#1d4ed8"; ctx.fillRect(xA, ty, blkW, 38);
        ctx.fillStyle = "#0f766e"; ctx.fillRect(xB, ty, blkW, 38);
        ctx.fillStyle = "#7c3aed"; ctx.fillRect(xC, ty, blkW, 38);
        ctx.fillStyle = "#17365d"; ctx.fillRect(xT, ty, W - xT, 38);

        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 14px Segoe UI, Arial, sans-serif";
        ctx.textAlign = "left";
        ctx.fillText("MiniFactory", xMF, ty + 25);
        ctx.textAlign = "center";
        ctx.fillText("SHIFT A (07:30 – 16:00)", xA + blkW / 2, ty + 25);
        ctx.fillText("SHIFT B (16:00 – 00:30)", xB + blkW / 2, ty + 25);
        ctx.fillText("SHIFT C (00:30 – 07:30)", xC + blkW / 2, ty + 25);
        ctx.fillText("24-HR TOTAL", xT + (W - xT) / 2, ty + 25);

        // Sub headers
        ctx.fillStyle = "#e2e8f0";
        ctx.fillRect(0, ty + 38, W, 34);
        ctx.fillStyle = "#0f172a";
        ctx.font = "bold 12.5px Segoe UI, Arial, sans-serif";
        const drawSubHdr = (x0) => {
          ["Plan", "Actual", "Delta", "Ach%"].forEach((lbl, i) => {
            ctx.textAlign = "right";
            ctx.fillText(lbl, x0 + (i + 1) * 95 - 8, ty + 60);
          });
        };
        drawSubHdr(xA); drawSubHdr(xB); drawSubHdr(xC); drawSubHdr(xT);

        const drawQuad = (x0, pV, aV, ry, hideV, isBold = false) => {
          const d = aV - pV;
          const ach = pV > 0 ? (aV / pV * 100) : (aV > 0 ? 100 : 0);
          const vals = hideV ? ["--", "--", "--", "--"] : [fmtM(pV), fmtM(aV), (d >= 0 ? "+" : "") + fmtM(d), ach.toFixed(0) + "%"];
          vals.forEach((v, i) => {
            ctx.textAlign = "right";
            ctx.font = (isBold || i >= 2) ? "bold 13.5px Segoe UI, Arial, sans-serif" : "13.5px Segoe UI, Arial, sans-serif";
            if (!hideV && i === 2) ctx.fillStyle = d < 0 ? "#dc2626" : "#059669";
            else if (!hideV && i === 3) ctx.fillStyle = ach >= 95 ? "#059669" : (ach >= 80 ? "#d97706" : "#dc2626");
            else ctx.fillStyle = "#0f172a";
            ctx.fillText(v, x0 + (i + 1) * 95 - 8, ry + 35);
          });
        };

        const rowH = 58;
        let ry = ty + 72;
        const mfColMap = { "MF1": "#1d4ed8", "MF2": "#059669", "MF3": "#7c3aed", "Machining": "#d97706" };
        blocks.forEach((b, idx) => {
          ctx.fillStyle = idx % 2 === 0 ? "#ffffff" : "#f8fafc";
          ctx.fillRect(0, ry, W, rowH);
          ctx.strokeStyle = "#cbd5e1";
          ctx.strokeRect(0, ry, W, rowH);

          ctx.fillStyle = mfColMap[b.mf] || "#17365d";
          ctx.fillRect(xMF, ry + 14, 130, 30);
          ctx.fillStyle = "#ffffff";
          ctx.textAlign = "center";
          ctx.font = "bold 14.5px Segoe UI, Arial, sans-serif";
          ctx.fillText(b.mf, xMF + 65, ry + 34);

          const hv = isVal && b.is_mach;
          drawQuad(xA, isVal ? b.pa_v : b.pa_q, isVal ? b.aa_v : b.aa_q, ry, hv);
          drawQuad(xB, isVal ? b.pb_v : b.pb_q, isVal ? b.ab_v : b.ab_q, ry, hv);
          drawQuad(xC, isVal ? b.pc_v : b.pc_q, isVal ? b.ac_v : b.ac_q, ry, hv);
          drawQuad(xT, isVal ? b.pt_v : b.pt_q, isVal ? b.at_v : b.at_q, ry, hv, true);
          ry += rowH;
        });

        ctx.fillStyle = "#dbeafe";
        ctx.fillRect(0, ry, W, 58);
        ctx.strokeStyle = "#93c5fd";
        ctx.strokeRect(0, ry, W, 58);
        ctx.textAlign = "left";
        ctx.fillStyle = "#17365d";
        ctx.font = "bold 15.5px Segoe UI, Arial, sans-serif";
        ctx.fillText("PLANT TOTAL", xMF, ry + 36);
        drawQuad(xA, isVal ? plant.pa_v : plant.pa_q, isVal ? plant.aa_v : plant.aa_q, ry, false, true);
        drawQuad(xB, isVal ? plant.pb_v : plant.pb_q, isVal ? plant.ab_v : plant.ab_q, ry, false, true);
        drawQuad(xC, isVal ? plant.pc_v : plant.pc_q, isVal ? plant.ac_v : plant.ac_q, ry, false, true);
        drawQuad(xT, isVal ? plant.pt_v : plant.pt_q, isVal ? plant.at_v : plant.at_q, ry, false, true);
        ctx.textAlign = "left";
        return c.toDataURL("image/png");
      }

      // Render Per-MF Product Shift Drill-Down Slide PNG
      function renderMFShiftDrillPng(b, W, H) {
        const c = document.createElement("canvas");
        c.width = W * 2; c.height = H * 2;
        const ctx = c.getContext("2d");
        ctx.scale(2, 2);
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, W, H);
        ctx.strokeStyle = "#cbd5e1";
        ctx.strokeRect(0, 0, W, H);

        const mfColor = b.mf === "MF1" ? "#1d4ed8" : (b.mf === "MF2" ? "#059669" : (b.mf === "MF3" ? "#7c3aed" : "#d97706"));
        ctx.fillStyle = mfColor;
        ctx.fillRect(0, 0, W, 38);
        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 15px Segoe UI, Arial, sans-serif";
        ctx.fillText(`${b.mf} — PRODUCT-LEVEL SHIFT PLAN vs ACTUAL (${scopeLabel})  |  Top ${Math.min(12, b.items.length)} of ${b.items.length} Products`, 16, 25);

        const xP = 14, xNm = 145, xA = 460, xB = 795, xC = 1130, xT = 1465;
        ctx.fillStyle = "#1d4ed8"; ctx.fillRect(xA, 38, 335, 28);
        ctx.fillStyle = "#0f766e"; ctx.fillRect(xB, 38, 335, 28);
        ctx.fillStyle = "#7c3aed"; ctx.fillRect(xC, 38, 335, 28);
        ctx.fillStyle = "#17365d"; ctx.fillRect(xT, 38, W - xT, 28);
        ctx.fillStyle = "#17365d"; ctx.fillRect(0, 38, xA, 28);
        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 12.5px Segoe UI, Arial, sans-serif";
        ctx.textAlign = "left"; ctx.fillText("Product No. & Name", xP, 57);
        ctx.textAlign = "center";
        ctx.fillText("SHIFT A (07:30–16:00)", xA + 167, 57);
        ctx.fillText("SHIFT B (16:00–00:30)", xB + 167, 57);
        ctx.fillText("SHIFT C (00:30–07:30)", xC + 167, 57);
        ctx.fillText("24-HR TOTAL", xT + (W - xT) / 2, 57);

        ctx.fillStyle = "#e2e8f0";
        ctx.fillRect(0, 66, W, 28);
        ctx.fillStyle = "#0f172a";
        ctx.font = "bold 11.5px Segoe UI, Arial, sans-serif";
        [xA, xB, xC, xT].forEach(x0 => {
          ["Plan", "Actual", "Delta"].forEach((lbl, i) => {
            ctx.textAlign = "right";
            ctx.fillText(lbl, x0 + (i + 1) * 108 - 8, 85);
          });
        });

        const rows = b.items.slice(0, 12);
        const hv = isVal && b.is_mach;
        const rowH = Math.max(36, Math.floor((H - 134) / Math.max(1, rows.length)));
        let ry = 94;

        const drawTrip = (x0, pV, aV, yMid) => {
          const d = aV - pV;
          const vals = hv ? ["--", "--", "--"] : [fmtM(pV), fmtM(aV), (d >= 0 ? "+" : "") + fmtM(d)];
          vals.forEach((v, i) => {
            ctx.textAlign = "right";
            ctx.font = i === 2 ? "bold 12px Segoe UI, Arial, sans-serif" : "12px Segoe UI, Arial, sans-serif";
            ctx.fillStyle = (!hv && i === 2) ? (d < 0 ? "#dc2626" : "#059669") : "#0f172a";
            ctx.fillText(v, x0 + (i + 1) * 108 - 8, yMid);
          });
        };

        rows.forEach((it, idx) => {
          ctx.fillStyle = idx % 2 === 0 ? "#ffffff" : "#f8fafc";
          ctx.fillRect(0, ry, W, rowH);
          ctx.strokeStyle = "#e2e8f0";
          ctx.strokeRect(0, ry, W, rowH);
          const yMid = ry + Math.min(22, Math.floor(rowH / 2) + 4);

          ctx.textAlign = "left";
          ctx.font = "bold 12px Segoe UI, Arial, sans-serif";
          ctx.fillStyle = "#2563eb";
          ctx.fillText(it.part, xP, yMid);
          ctx.font = "11.5px Segoe UI, Arial, sans-serif";
          ctx.fillStyle = "#0f172a";
          ctx.fillText(String(it.name || "").slice(0, 32), xNm, yMid);

          drawTrip(xA, isVal ? it.pa_v : it.pa_q, isVal ? it.aa_v : it.aa_q, yMid);
          drawTrip(xB, isVal ? it.pb_v : it.pb_q, isVal ? it.ab_v : it.ab_q, yMid);
          drawTrip(xC, isVal ? it.pc_v : it.pc_q, isVal ? it.ac_v : it.ac_q, yMid);
          drawTrip(xT, isVal ? it.pt_v : it.pt_q, isVal ? it.at_v : it.at_q, yMid);
          ry += rowH;
        });

        ctx.fillStyle = "#dbeafe";
        ctx.fillRect(0, H - 38, W, 38);
        ctx.textAlign = "left";
        ctx.font = "bold 13px Segoe UI, Arial, sans-serif";
        ctx.fillStyle = "#17365d";
        ctx.fillText(`${b.mf} TOTAL (${b.items.length} Products)`, xP, H - 14);
        drawTrip(xA, isVal ? b.pa_v : b.pa_q, isVal ? b.aa_v : b.aa_q, H - 14);
        drawTrip(xB, isVal ? b.pb_v : b.pb_q, isVal ? b.ab_v : b.ab_q, H - 14);
        drawTrip(xC, isVal ? b.pc_v : b.pc_q, isVal ? b.ac_v : b.ac_q, H - 14);
        drawTrip(xT, isVal ? b.pt_v : b.pt_q, isVal ? b.at_v : b.at_q, H - 14);
        ctx.textAlign = "left";
        return c.toDataURL("image/png");
      }

      const ovPng = renderShiftOverviewPng(1790, 560);
      const mfPngs = blocks.map((b, idx) => ({ mf: b.mf, name: `sh_mf_${idx}.png`, png: renderMFShiftDrillPng(b, 1800, 740) }));

      const slides = [];
      slides.push({
        xml: shWrapSlide("FFFFFF",
          shTxBox(2, "BarTop", 0, 0, 13.333, 0.25, shPara("", 10, false, "0284C7"), "0284C7") +
          shTxBox(3, "CoverT", 0.85, 2.2, 11.6, 1.4,
            shPara(`Shift-Level Production Report : ${scopeLabel}`, 34, true, "17365D", "l") +
            shPara("SHIFT A / SHIFT B / SHIFT C — PLAN vs ACTUAL (IST SHIFT DAY)", 17, true, "0284C7", "l")
          ) +
          shTxBox(4, "CoverM", 0.85, 3.85, 11.6, 1.2,
            shPara("Shift A: 07:30–16:00  |  Shift B: 16:00–00:30  |  Shift C: 00:30–07:30 (IST)", 12.5, true, "0F766E", "l") +
            shPara(`SAP German Time (CET/CEST) Converted to IST  |  Metric: ${isVal ? "Value (" + unitLbl + ")" : "Quantity (Nos)"}`, 11.5, false, "475569", "l") +
            shPara("Version: Executive_Summary_Combined_v41.py", 8.5, false, "94A3B8", "l")
          ) +
          shTxBox(5, "CoverF", 0, 7.15, 13.333, 0.35, shPara("KSPG Automotive India Pvt. Ltd.  |  Shift Production MIS", 10, true, "FFFFFF", "r"), "17365D")
        ),
        imgs: []
      });

      slides.push({
        xml: shWrapSlide("F1F5F9",
          shTxBox(2, "HdrBg", 0, 0, 13.333, 0.64, shPara("", 10, false, "0284C7"), "0284C7") +
          shTxBox(3, "HdrT", 0.22, 0.06, 9.6, 0.34, shPara(`Shift-Level Summary — MiniFactory × Shift A/B/C (${scopeLabel})`, 15, true, "FFFFFF", "l")) +
          shTxBox(4, "HdrS", 0.22, 0.38, 9.6, 0.24, shPara("Plan vs Actual, Delta & Achievement % (24-Hr Production Day: 07:30 IST → 07:30 IST)", 9.5, false, "E0F2FE", "l")) +
          shTxBox(5, "Badge", 9.85, 0.10, 3.26, 0.44, shPara(isVal ? `Value (${unitLbl})` : "Quantity (Nos)", 12, true, "17365D", "c"), "FACC15") +
          shPic(6, "ShiftOv", "rId2", 0.28, 0.85, 12.77, 5.75) +
          shTxBox(7, "FtrL", 0.28, 7.05, 8.8, 0.30, shPara(`SAP German CET/CEST → IST Shift Classification  •  v41`, 8.5, false, "64748B", "l")) +
          shTxBox(8, "FtrR", 10.5, 7.05, 2.55, 0.30, shPara("Shift Overview", 9.5, true, "0284C7", "r"))
        ),
        imgs: [{ rId: "rId2", name: "sh_overview.png", dataUrl: ovPng }]
      });

      mfPngs.forEach((ms, idx) => {
        slides.push({
          xml: shWrapSlide("F1F5F9",
            shTxBox(2, "HdrBg", 0, 0, 13.333, 0.64, shPara("", 10, false, "17365D"), "17365D") +
            shTxBox(3, "HdrT", 0.22, 0.06, 9.6, 0.34, shPara(`Shift Drill-Down — ${ms.mf} Product-Level Plan vs Actual (${scopeLabel})`, 14.5, true, "FFFFFF", "l")) +
            shTxBox(4, "HdrS", 0.22, 0.38, 9.6, 0.24, shPara("Shift A (07:30–16:00) • Shift B (16:00–00:30) • Shift C (00:30–07:30) IST", 9.5, false, "E2E8F0", "l")) +
            shTxBox(5, "Badge", 9.85, 0.10, 3.26, 0.44, shPara(`${ms.mf} Shifts`, 12, true, "17365D", "c"), "FACC15") +
            shPic(6, "MFShift", "rId2", 0.24, 0.74, 12.85, 6.18) +
            shTxBox(7, "FtrL", 0.24, 7.05, 8.8, 0.30, shPara(`Product Shift Breakdown (${scopeLabel})  •  v41`, 8.5, false, "64748B", "l")) +
            shTxBox(8, "FtrR", 10.5, 7.05, 2.55, 0.30, shPara(`${ms.mf} (${idx + 1}/${mfPngs.length})`, 9.5, true, "17365D", "r"))
          ),
          imgs: [{ rId: "rId2", name: ms.name, dataUrl: ms.png }]
        });
      });

      const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  ${slides.map((_, idx) => `<Override PartName="/ppt/slides/slide${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join("\n  ")}
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.slideLayout+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.slideMaster+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-theme+xml"/>
</Types>`;
      const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`;
      const presXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  <p:sldIdLst>${slides.map((_, idx) => `<p:sldId id="${256 + idx}" r:id="rId${2 + idx}"/>`).join("")}</p:sldIdLst>
  <p:sldSz cx="${inToEmu(13.333)}" cy="${inToEmu(7.5)}"/>
  <p:notesSz cx="${inToEmu(7.5)}" cy="${inToEmu(10)}"/>
</p:presentation>`;
      const presRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
  ${slides.map((_, idx) => `<Relationship Id="rId${2 + idx}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${idx + 1}.xml"/>`).join("\n  ")}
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
      <a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="17365D"/></a:dk2><a:lt2><a:srgbClr val="F1F5F9"/></a:lt2>
      <a:accent1><a:srgbClr val="2563EB"/></a:accent1><a:accent2><a:srgbClr val="0F766E"/></a:accent2>
      <a:accent3><a:srgbClr val="EA580C"/></a:accent3><a:accent4><a:srgbClr val="7C3AED"/></a:accent4>
      <a:accent5><a:srgbClr val="0284C7"/></a:accent5><a:accent6><a:srgbClr val="D97706"/></a:accent6>
      <a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="Office"><a:majorFont><a:latin typeface="Segoe UI"/></a:majorFont><a:minorFont><a:latin typeface="Segoe UI"/></a:minorFont></a:fontScheme>
    <a:fmtScheme name="Office"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme>
  </a:themeElements>
</a:theme>`;

      const zipEntries = [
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
        const sNum = idx + 1;
        const imgRels = sl.imgs.map(im => `<Relationship Id="${im.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${im.name}"/>`).join("\n  ");
        const sRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  ${imgRels}
</Relationships>`;
        zipEntries.push({ name: `ppt/slides/slide${sNum}.xml`, data: sl.xml });
        zipEntries.push({ name: `ppt/slides/_rels/slide${sNum}.xml.rels`, data: sRels });
        sl.imgs.forEach(im => zipEntries.push({ name: `ppt/media/${im.name}`, data: dataUrlToUint8Array(im.dataUrl) }));
      });

      const blob = buildStoredZipBlob(zipEntries);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `Shift_Plan_vs_Actual_${dmy || "Report"}.pptx`;
      a.click();
    }

    // --------------------------------------------------------------------------
    // PURE CLIENT-SIDE OOXML (.PPTX) GENERATOR — WORKS DIRECTLY IN BROWSER (file:// OR http://)
    // Matches attached `Daily Production Report 08-12-2026.pptx` template:
    //   Slide 1: Cover Slide ("Daily Production Report : DD-MM-YYYY")
    //   Slide 2: Plant Level (1A Cumulative + 1B Daily) & Week-Wise CRM Rollover Gantt ("Slide 1 / 2")
    //   Slide 3: Mini Factory Date-Wise Plan vs Actual 2x2 Grid ("Slide 2 / 2")
    //   Slide 4: Rheinmetall Confidentiality Disclaimer Slide
    // --------------------------------------------------------------------------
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
    function crc32Bytes(buf) {
      let crc = 0xFFFFFFFF;
      for (let i = 0; i < buf.length; i++) {
        crc = CRC32_TBL[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
      }
      return (crc ^ 0xFFFFFFFF) >>> 0;
    }
    function buildStoredZipBlob(entries) {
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

    function dataUrlToUint8Array(dataUrl) {
      const b64 = dataUrl.split(",")[1];
      const bin = atob(b64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      return arr;
    }

    function xmlEsc(s) {
      return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    }

    async function generateExecutivePresentation() {
      const snap = computeMetricsForSelectedDate();
      const prevMode = STATE.deuViewMode;
      const prevUnit = STATE.deuUnit;
      if (prevMode === "TABLE") {
        setDEUViewMode("BOTH");
      }

      function renderCardPng(selector, title, hdrHex, targetW, targetH) {
        return new Promise(resolve => {
          const el = document.querySelector("#" + selector + " svg");
          if (!el) return resolve(null);
          const vbAttr = (el.getAttribute("viewBox") || "").trim().split(/[\s,]+/);
          const origW = (vbAttr.length === 4 ? Number(vbAttr[2]) : 0) || Number(el.getAttribute("width")) || el.clientWidth || targetW;
          const origH = (vbAttr.length === 4 ? Number(vbAttr[3]) : 0) || Number(el.getAttribute("height")) || el.clientHeight || targetH;

          const clone = el.cloneNode(true);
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
            const ctx = c.getContext("2d");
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

      async function captureSetForBasis(unitMode) {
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
          renderCardPng("chart-deu-mf-MC", `3D. MACHINING (M/C) — DATE-WISE PLAN vs ACTUAL (Nos)`, "#d97706", 940, 300)
        ]);
      }

      const [val1A, val1B, valWk, valM1, valM2, valM3, valMC] = await captureSetForBasis("VAL");
      const [qty1A, qty1B, qtyWk, qtyM1, qtyM2, qtyM3, qtyMC] = await captureSetForBasis("QTY");

      // Restore previous UI metric & view mode
      setDEUUnit(prevUnit);
      if (prevMode === "TABLE") setDEUViewMode("TABLE");

      // Helper: MF-Level Cumulative Delta + Overall Plant Cumulative Delta Line Chart
      // Placed directly below Week-Wise CRM Rollover Gantt on BOTH Value & Quantity slides!
      function renderMFAndOverallDeltaLineChartPng(isValMode, targetW, targetH) {
        const calDates = (DATA.meta.calendar || [])
          .filter(c => !snap.selDate || c.date <= snap.selDate)
          .map(c => c.date);
        const mfKeys = ["MF1", "MF2", "MF3", "Machining"];
        const mfColors = {
          "MF1": "#2563eb",
          "MF2": "#059669",
          "MF3": "#7c3aed",
          "Machining": "#d97706",
          "Overall": "#dc2626"
        };

        const divU = !isValMode ? 1 : (STATE.scale === "M" ? 1e6 : (STATE.scale === "CR" ? 1e7 : (STATE.scale === "L" ? 1e5 : 1)));
        const unitStr = isValMode ? scaleUnitLabel() : "Nos";
        const fmtLbl = v => isValMode ? Number(v).toFixed(1) : fmtQty(v);

        const cumBySeries = { "MF1": [], "MF2": [], "MF3": [], "Machining": [], "Overall": [] };
        const runDelta = { "MF1": 0, "MF2": 0, "MF3": 0, "Machining": 0, "Overall": 0 };

        const partDaily = (DATA.daily_exec?.part_daily || []).filter(r => matchesMFAndLine(r.mf, r.line));

        calDates.forEach(dIso => {
          const dayRecs = partDaily.filter(r => r.date === dIso);
          mfKeys.forEach(mfName => {
            const mShort = normalizeMFShortJS(mfName);
            const sub = dayRecs.filter(r => normalizeMFShortJS(r.mf) === mShort);
            const useV = isValMode && mShort !== "M/C";
            const dPlan = sub.reduce((s, r) => s + (useV ? r.plan_v : r.plan_q), 0) / (useV ? divU : 1);
            const dAct = sub.reduce((s, r) => s + (useV ? r.act_v : r.act_q), 0) / (useV ? divU : 1);
            if (!isValMode || mShort !== "M/C") {
              runDelta[mfName] += (dAct - dPlan);
            }
            cumBySeries[mfName].push(runDelta[mfName]);
          });

          const fgSub = dayRecs.filter(r => !isValMode || r.mf !== "M/C");
          const ovPlan = fgSub.reduce((s, r) => s + (isValMode ? r.plan_v : r.plan_q), 0) / divU;
          const ovAct = fgSub.reduce((s, r) => s + (isValMode ? r.act_v : r.act_q), 0) / divU;
          runDelta["Overall"] += (ovAct - ovPlan);
          cumBySeries["Overall"].push(runDelta["Overall"]);
        });

        const c = document.createElement("canvas");
        c.width = targetW * 2;
        c.height = targetH * 2;
        const ctx = c.getContext("2d");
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
        const pad = Math.max(1, (maxV - minV) * 0.18);
        const yTop = maxV + pad;
        const yBot = minV - pad;
        const span = Math.max(1, yTop - yBot);

        const pL = 56, pR = 54, pT = 56, pB = 26;
        const plotW = targetW - pL - pR;
        const plotH = targetH - pT - pB;
        const toY = v => pT + plotH - ((v - yBot) / span) * plotH;
        const stepX = plotW / Math.max(1, calDates.length);

        ctx.strokeStyle = "#e2e8f0";
        ctx.lineWidth = 1;
        for (let i = 0; i <= 4; i++) {
          const tv = yBot + (span * i / 4);
          const yy = toY(tv);
          ctx.beginPath();
          ctx.moveTo(pL, yy);
          ctx.lineTo(targetW - pR, yy);
          ctx.stroke();
          ctx.fillStyle = "#334155";
          ctx.font = "bold 10px Segoe UI, Arial, sans-serif";
          ctx.textAlign = "right";
          ctx.fillText(fmtAxisTick(tv), pL - 6, yy + 3);
        }

        // Zero reference line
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

      // PART 1 OF 4M SLIDE: MiniFactory overall level ONLY (strictly excludes product-level delta, NO Date Delta Qty, WITH word wrap)
      function render4MMiniFactoryCardPng(targetW, targetH) {
        const filteredParts = snap.parts.filter(r => matchesMFAndLine(r.mf, r.line));
        const mfDeltaMap = {};
        filteredParts.forEach(r => {
          if (!mfDeltaMap[r.mf]) mfDeltaMap[r.mf] = { mf: r.mf, is_mach: r.is_machining, cq: 0, cv: 0 };
          mfDeltaMap[r.mf].cq += r.delta_cumm_q;
          mfDeltaMap[r.mf].cv += r.delta_cumm_v;
        });

        const rows = [];
        Object.values(mfDeltaMap).forEach(g => {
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
              resp: d["Responsible"] || "--"
            });
          });
        });

        function wrapLines(ctx, txt, maxW) {
          const words = String(txt || "--").split(/\s+/);
          const out = [];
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
        const ctx = c.getContext("2d");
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

        // Full-width balanced layout utilizing all horizontal space cleanly
        const cols = [
          { lbl: "Mini Factory", x: 12, w: 120 },
          { lbl: "Cumm Delta (Qty)", x: 136, w: 125 },
          { lbl: "Cumm Delta (Val)", x: 265, w: 130 },
          { lbl: "Scope", x: 400, w: 165 },
          { lbl: "4M", x: 570, w: 85 },
          { lbl: "Issues / Root Cause", x: 660, w: 515 },
          { lbl: "Action Taken", x: 1185, w: 505 },
          { lbl: "Responsible", x: 1700, w: 168 }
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

      // PART 2 OF 4M SLIDE: Top 8 by Date Delta Value
      // - Removes Cumm Delta (Qty)
      // - Adds 4M Category, Action Taken, Responsible, Target Date, Recoverable?, Escalation per attachment 2
      function render4MProductQtyCardPng(targetW, targetH) {
        const filteredParts = snap.parts.filter(r => matchesMFAndLine(r.mf, r.line));
        const sortedParts = [...filteredParts]
          .sort((a, b) => a.delta_day_v - b.delta_day_v || a.delta_day_q - b.delta_day_q)
          .slice(0, 8);

        function wrapShort(ctx, txt, maxW) {
          const words = String(txt || "--").split(/\s+/);
          const lines = [];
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
        const ctx = c.getContext("2d");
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
          { lbl: "Escalation", x: 1666, w: 205 }
        ];

        ctx.fillStyle = "#e2e8f0";
        ctx.fillRect(0, 28, targetW, 24);
        ctx.fillStyle = "#0f172a";
        ctx.font = "bold 10.5px Segoe UI, Arial, sans-serif";
        cols.forEach(col => ctx.fillText(col.lbl, col.x, 44));

        const rowH = Math.max(28, Math.floor((targetH - 54) / Math.max(1, sortedParts.length)));
        sortedParts.forEach((p, i) => {
          const ry = 52 + i * rowH;
          ctx.fillStyle = i % 2 === 0 ? "#ffffff" : "#f8fafc";
          ctx.fillRect(0, ry, targetW, rowH);
          ctx.strokeStyle = "#e2e8f0";
          ctx.strokeRect(0, ry, targetW, rowH);

          const allPartDevs = (p.devs || []);
          const openDevs = allPartDevs.filter(d => isOpen4MStatus(d));
          const pool = openDevs.length > 0 ? openDevs : allPartDevs;
          const dev = pool.find(d => is4MForSelectedDate(d, snap.selDate)) || pool[0] || {};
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

      const img4MPart1 = render4MMiniFactoryCardPng(1880, 265);
      const img4MPart2 = render4MProductQtyCardPng(1880, 285);

      let ddmmyyyy = snap.displayDate || "";
      if (snap.selDate && snap.selDate.includes("-")) {
        const parts = snap.selDate.split("-");
        if (parts.length === 3) ddmmyyyy = `${parts[2]}-${parts[1]}-${parts[0]}`;
      }
      const mfScope = STATE.mf === "ALL" ? "All Mini Factories (MF1, MF2, MF3, Machining)" : `Mini Factory: ${STATE.mf}`;
      const dateWorkLine = `Date: ${snap.displayDate}  |  Working: ${snap.elapsedWorkDays}/${snap.totWorkDays} (${snap.prorataPct}%)  |  ${mfScope}`;

      const inToEmu = v => Math.round(v * 914400);

      function makeTextBoxXml(id, name, x, y, w, h, parasXml, fillHex = null) {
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

      function makeSlideHeaderXml(headerTitle, subLine, unitBadgeText, bgHex) {
        return (
          makeTextBoxXml(2, "HdrBg", 0, 0, 13.333, 0.64, makeParaXml("", 10, false, bgHex), bgHex) +
          makeTextBoxXml(3, "HdrTitle", 0.22, 0.04, 9.6, 0.34, makeParaXml(headerTitle, 14.5, true, "FFFFFF", "l")) +
          makeTextBoxXml(4, "HdrSub", 0.22, 0.36, 9.8, 0.25, makeParaXml(subLine, 9.5, false, "E2E8F0", "l")) +
          makeTextBoxXml(5, "UnitBadge", 9.85, 0.10, 3.26, 0.44, makeParaXml(unitBadgeText, 12, true, "17365D", "c"), "FACC15")
        );
      }

      function makeParaXml(text, szPt, bold, colorHex, align = "l") {
        if (!text) return `<a:p><a:pPr algn="${align}"/><a:endParaRPr lang="en-US" sz="${Math.round(szPt * 100)}"/></a:p>`;
        return `<a:p><a:pPr algn="${align}"/><a:r><a:rPr lang="en-US" sz="${Math.round(szPt * 100)}" b="${bold ? "1" : "0"}"><a:solidFill><a:srgbClr val="${colorHex}"/></a:solidFill><a:latin typeface="Segoe UI"/></a:rPr><a:t>${xmlEsc(text)}</a:t></a:r></a:p>`;
      }

      function makePicXml(id, name, rId, x, y, w, h) {
        return `<p:pic>
          <p:nvPicPr><p:cNvPr id="${id}" name="${xmlEsc(name)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>
          <p:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
          <p:spPr><a:xfrm><a:off x="${inToEmu(x)}" y="${inToEmu(y)}"/><a:ext cx="${inToEmu(w)}" cy="${inToEmu(h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        </p:pic>`;
      }

      function wrapSlideXml(bgHex, shapesXml) {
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

      // COVER SLIDE: Report Date & Overview
      const s1Shapes =
        makeTextBoxXml(2, "Accent", 0, 0, 13.333, 0.25, makeParaXml("", 10, false, "17365D"), "17365D") +
        makeTextBoxXml(3, "Title", 0.85, 2.25, 11.6, 1.4,
          makeParaXml(`Daily Production Report : ${ddmmyyyy}`, 36, true, "17365D", "l") +
          makeParaXml("EXECUTIVE PRODUCTION UPDATE", 18, true, "2563EB", "l")
        ) +
        makeTextBoxXml(4, "Meta", 0.85, 3.85, 11.6, 1.0,
          makeParaXml(dateWorkLine, 13, false, "475569", "l") +
          makeParaXml("Metric : Value ( mINR) & Metric : Quantity (Nos)  |  4M Deviation & Root Cause", 12, true, "0F766E", "l") +
          makeParaXml("Version: Executive_Summary_Combined_v41.py", 8.5, false, "94A3B8", "l")
        ) +
        makeTextBoxXml(5, "FooterBar", 0, 7.15, 13.333, 0.35,
          makeParaXml("KSPG Automotive India Pvt. Ltd.  |  Daily Production MIS", 10, true, "FFFFFF", "r"),
          "17365D"
        );
      const slide1Xml = wrapSlideXml("FFFFFF", s1Shapes);

      // SLIDE 1 (VALUE — PLANT LEVEL):
      // Left: 1A Cumulative + 1B Daily | Right: Week-Wise CRM Rollover Gantt (Top) + MF & Overall Delta Value Line Chart (Bottom)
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
        makeTextBoxXml(10, "Ftr2L", 0.22, 7.05, 8.5, 0.35, makeParaXml("Value are based on Sales Rate  •  v41", 8.5, false, "64748B", "l")) +
        makeTextBoxXml(11, "Ftr2R", 10.5, 7.05, 2.6, 0.35, makeParaXml("Value 1 / 2", 10, true, "17365D", "r"));
      const slide2Xml = wrapSlideXml("F1F5F9", s2Shapes);

      // SLIDE 2 (VALUE — MINIFACTORY LEVEL):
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
        makeTextBoxXml(10, "Ftr3L", 0.22, 7.05, 8.5, 0.35, makeParaXml("Value are based on Sales Rate  •  v41", 8.5, false, "64748B", "l")) +
        makeTextBoxXml(11, "Ftr3R", 10.5, 7.05, 2.6, 0.35, makeParaXml("Value 2 / 2", 10, true, "17365D", "r"));
      const slide3Xml = wrapSlideXml("F1F5F9", s3Shapes);

      // SLIDE 3 (QUANTITY — PLANT LEVEL):
      // Left: 1A Cumulative + 1B Daily | Right: Week-Wise CRM Rollover Gantt (Top) + MF & Overall Delta Qty Line Chart (Bottom)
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

      // SLIDE 4 (QUANTITY — MINIFACTORY LEVEL):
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

      // SLIDE 5 (SECOND-LAST SLIDE — SEPARATE 4M DEVIATION & ROOT CAUSE IN 2 PARTS):
      const s6Shapes =
        makeSlideHeaderXml(
          "4M Deviation & Root Cause — Minifactory & Product Level",
          dateWorkLine,
          "Unit : Qty",
          "17365D"
        ) +
        (img4MPart1 ? makePicXml(6, "M4Part1", "rId2", 0.22, 0.72, 12.89, 2.98) : "") +
        (img4MPart2 ? makePicXml(7, "M4Part2", "rId3", 0.22, 3.80, 12.89, 3.16) : "") +
        makeTextBoxXml(8, "Ftr6L", 0.22, 7.05, 8.5, 0.35, makeParaXml("Part 1: MiniFactory Level  |  Part 2: MiniFactory-Wise Product Level Top 8 by Date Delta Val (Unit : Qty)", 10, true, "475569", "l")) +
        makeTextBoxXml(9, "Ftr6R", 10.5, 7.05, 2.6, 0.35, makeParaXml("4M & Root Cause", 10, true, "17365D", "r"));
      const slide6Xml = wrapSlideXml("F1F5F9", s6Shapes);

      // SLIDE 6 (LAST SLIDE — CONFIDENTIALITY DISCLAIMER):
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

      const s6Rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  ${img4MPart1 ? '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/m4Part1.png"/>' : ""}
  ${img4MPart2 ? '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/m4Part2.png"/>' : ""}
</Relationships>`;

      const zipEntries = [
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
      if (img4MPart1) zipEntries.push({ name: "ppt/media/m4Part1.png", data: dataUrlToUint8Array(img4MPart1) });
      if (img4MPart2) zipEntries.push({ name: "ppt/media/m4Part2.png", data: dataUrlToUint8Array(img4MPart2) });

      const pptxBlob = buildStoredZipBlob(zipEntries);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(pptxBlob);
      a.download = `Daily Production Report ${ddmmyyyy || "Executive_Update"}.pptx`;
      a.click();
    }

    window.addEventListener("DOMContentLoaded", initApp);
  </script>
</body>
</html>
"""


# ==============================================================================
# 6. LOCAL HTTP SERVER
# ==============================================================================

def build_executive_pptx_bytes(ppt_data):
    """Generates a standard OOXML 7-slide 16:9 PowerPoint presentation using Python's built-in zipfile module."""
    import io
    import base64
    from xml.sax.saxutils import escape

    ddmmyyyy = str(ppt_data.get("ddmmyyyy", ""))
    date_work_line = str(ppt_data.get("date_work_line", ""))
    val_unit_label = str(ppt_data.get("val_unit_label", "Metric : Value (mINR)"))
    qty_unit_label = str(ppt_data.get("qty_unit_label", "Metric : Quantity (Nos)"))
    imgs = ppt_data.get("images", {})

    def _x(s):
        return escape(str(s or ""), {'"': "&quot;"})

    def _emu(inches_val):
        return int(round(float(inches_val) * 914400))

    def _png_bytes(data_url):
        if not data_url:
            return b""
        b64_part = data_url.split(",", 1)[1] if "," in data_url else data_url
        return base64.b64decode(b64_part)

    def _txbox(sp_id, name, x, y, w, h, paras_xml, fill_hex=None):
        fill_xml = f'<a:solidFill><a:srgbClr val="{fill_hex}"/></a:solidFill>' if fill_hex else "<a:noFill/>"
        return (
            f'<p:sp><p:nvSpPr><p:cNvPr id="{sp_id}" name="{_x(name)}"/>'
            f'<p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>'
            f'<p:spPr><a:xfrm><a:off x="{_emu(x)}" y="{_emu(y)}"/>'
            f'<a:ext cx="{_emu(w)}" cy="{_emu(h)}"/></a:xfrm>'
            f'<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>'
            f'{fill_xml}<a:ln><a:noFill/></a:ln></p:spPr>'
            f'<p:txBody><a:bodyPr wrap="square" lIns="91440" tIns="45720" rIns="91440" bIns="45720"/>'
            f'<a:lstStyle/>{paras_xml}</p:txBody></p:sp>'
        )

    def _para(text, sz_pt, bold, color_hex, align="l"):
        sz_val = int(round(float(sz_pt) * 100))
        if not text:
            return f'<a:p><a:pPr algn="{align}"/><a:endParaRPr lang="en-US" sz="{sz_val}"/></a:p>'
        b_flag = "1" if bold else "0"
        return (
            f'<a:p><a:pPr algn="{align}"/><a:r>'
            f'<a:rPr lang="en-US" sz="{sz_val}" b="{b_flag}">'
            f'<a:solidFill><a:srgbClr val="{color_hex}"/></a:solidFill>'
            f'<a:latin typeface="Segoe UI"/></a:rPr>'
            f'<a:t>{_x(text)}</a:t></a:r></a:p>'
        )

    def _pic(sp_id, name, r_id, x, y, w, h):
        return (
            f'<p:pic><p:nvPicPr><p:cNvPr id="{sp_id}" name="{_x(name)}"/>'
            f'<p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>'
            f'<p:blipFill><a:blip r:embed="{r_id}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>'
            f'<p:spPr><a:xfrm><a:off x="{_emu(x)}" y="{_emu(y)}"/>'
            f'<a:ext cx="{_emu(w)}" cy="{_emu(h)}"/></a:xfrm>'
            f'<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>'
        )

    def _hdr(title_txt, sub_txt, badge_txt, bg_hex):
        return (
            _txbox(2, "HdrBg", 0, 0, 13.333, 0.64, _para("", 10, False, bg_hex), bg_hex)
            + _txbox(3, "HdrTitle", 0.22, 0.04, 9.6, 0.34, _para(title_txt, 14.5, True, "FFFFFF", "l"))
            + _txbox(4, "HdrSub", 0.22, 0.36, 9.8, 0.25, _para(sub_txt, 9.5, False, "E2E8F0", "l"))
            + _txbox(5, "UnitBadge", 9.85, 0.10, 3.26, 0.44, _para(badge_txt, 12, True, "17365D", "c"), "FACC15")
        )

    def _wrap_slide(bg_hex, shapes_xml):
        return (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
            'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">'
            f'<p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="{bg_hex}"/></a:solidFill>'
            f'<a:effectLst/></p:bgPr></p:bg><p:spTree>'
            '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
            '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/>'
            '<a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:grpSpPr>'
            f'{shapes_xml}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>'
        )

    media_map = {
        "val1A": _png_bytes(imgs.get("val1A")),
        "val1B": _png_bytes(imgs.get("val1B")),
        "valWk": _png_bytes(imgs.get("valWk")),
        "valDeltaLine": _png_bytes(imgs.get("valDeltaLine")),
        "valM1": _png_bytes(imgs.get("valM1")),
        "valM2": _png_bytes(imgs.get("valM2")),
        "valM3": _png_bytes(imgs.get("valM3")),
        "valMC": _png_bytes(imgs.get("valMC")),
        "qty1A": _png_bytes(imgs.get("qty1A")),
        "qty1B": _png_bytes(imgs.get("qty1B")),
        "qtyWk": _png_bytes(imgs.get("qtyWk")),
        "qtyDeltaLine": _png_bytes(imgs.get("qtyDeltaLine")),
        "qtyM1": _png_bytes(imgs.get("qtyM1")),
        "qtyM2": _png_bytes(imgs.get("qtyM2")),
        "qtyM3": _png_bytes(imgs.get("qtyM3")),
        "qtyMC": _png_bytes(imgs.get("qtyMC")),
        "m4Part1": _png_bytes(imgs.get("m4Part1")),
        "m4Part2": _png_bytes(imgs.get("m4Part2")),
    }

    s1_xml = _wrap_slide("FFFFFF", (
        _txbox(2, "Accent", 0, 0, 13.333, 0.25, _para("", 10, False, "17365D"), "17365D")
        + _txbox(3, "Title", 0.85, 2.25, 11.6, 1.4,
                 _para(f"Daily Production Report : {ddmmyyyy}", 36, True, "17365D", "l")
                 + _para("EXECUTIVE PRODUCTION UPDATE", 18, True, "2563EB", "l"))
        + _txbox(4, "Meta", 0.85, 3.85, 11.6, 1.0,
                 _para(date_work_line, 13, False, "475569", "l")
                 + _para("Metric : Value (mINR) & Metric : Quantity (Nos)  |  4M Deviation & Root Cause", 12, True, "0F766E", "l")
                 + _para("Version: Executive_Summary_Combined_v41.py", 8.5, False, "94A3B8", "l"))
        + _txbox(5, "FooterBar", 0, 7.15, 13.333, 0.35,
                 _para("KSPG Automotive India Pvt. Ltd.  |  Daily Production MIS", 10, True, "FFFFFF", "r"), "17365D")
    ))

    s2_xml = _wrap_slide("F1F5F9", (
        _hdr("Daily Production performance report - Plant level", date_work_line, val_unit_label, "17365D")
        + (_pic(6, "Val1A", "rId2", 0.22, 0.74, 6.38, 3.04) if media_map["val1A"] else "")
        + (_pic(7, "Val1B", "rId3", 0.22, 3.88, 6.38, 3.04) if media_map["val1B"] else "")
        + (_pic(8, "ValWk", "rId4", 6.72, 0.74, 6.38, 3.04) if media_map["valWk"] else "")
        + (_pic(9, "ValDeltaLine", "rId5", 6.72, 3.88, 6.38, 3.04) if media_map["valDeltaLine"] else "")
        + _txbox(10, "Ftr2L", 0.22, 7.05, 8.5, 0.35, _para("Value are based on Sales Rate  •  v41", 8.5, False, "64748B", "l"))
        + _txbox(11, "Ftr2R", 10.5, 7.05, 2.6, 0.35, _para("Value 1 / 2", 10, True, "17365D", "r"))
    ))

    s3_xml = _wrap_slide("F1F5F9", (
        _hdr("Daily production performance report - Minifactory level", date_work_line, val_unit_label, "17365D")
        + (_pic(6, "ValM1", "rId2", 0.22, 0.74, 6.38, 3.04) if media_map["valM1"] else "")
        + (_pic(7, "ValM2", "rId3", 6.72, 0.74, 6.38, 3.04) if media_map["valM2"] else "")
        + (_pic(8, "ValM3", "rId4", 0.22, 3.88, 6.38, 3.04) if media_map["valM3"] else "")
        + (_pic(9, "ValMC", "rId5", 6.72, 3.88, 6.38, 3.04) if media_map["valMC"] else "")
        + _txbox(10, "Ftr3L", 0.22, 7.05, 8.5, 0.35, _para("Value are based on Sales Rate  •  v41", 8.5, False, "64748B", "l"))
        + _txbox(11, "Ftr3R", 10.5, 7.05, 2.6, 0.35, _para("Value 2 / 2", 10, True, "17365D", "r"))
    ))

    s4_xml = _wrap_slide("F1F5F9", (
        _hdr("Daily Production performance report - Plant level", date_work_line, qty_unit_label, "0F766E")
        + (_pic(6, "Qty1A", "rId2", 0.22, 0.74, 6.38, 3.04) if media_map["qty1A"] else "")
        + (_pic(7, "Qty1B", "rId3", 0.22, 3.88, 6.38, 3.04) if media_map["qty1B"] else "")
        + (_pic(8, "QtyWk", "rId4", 6.72, 0.74, 6.38, 3.04) if media_map["qtyWk"] else "")
        + (_pic(9, "QtyDeltaLine", "rId5", 6.72, 3.88, 6.38, 3.04) if media_map["qtyDeltaLine"] else "")
        + _txbox(10, "Ftr4L", 0.22, 7.05, 8.5, 0.35, _para("Quantity (Nos) — Production Plan vs MB51 Actuals", 10, True, "475569", "l"))
        + _txbox(11, "Ftr4R", 10.5, 7.05, 2.6, 0.35, _para("Quantity 1 / 2", 10, True, "0F766E", "r"))
    ))

    s5_xml = _wrap_slide("F1F5F9", (
        _hdr("Daily production performance report - Minifactory level", date_work_line, qty_unit_label, "0F766E")
        + (_pic(6, "QtyM1", "rId2", 0.22, 0.74, 6.38, 3.04) if media_map["qtyM1"] else "")
        + (_pic(7, "QtyM2", "rId3", 6.72, 0.74, 6.38, 3.04) if media_map["qtyM2"] else "")
        + (_pic(8, "QtyM3", "rId4", 0.22, 3.88, 6.38, 3.04) if media_map["qtyM3"] else "")
        + (_pic(9, "QtyMC", "rId5", 6.72, 3.88, 6.38, 3.04) if media_map["qtyMC"] else "")
        + _txbox(10, "Ftr5L", 0.22, 7.05, 8.5, 0.35, _para("Quantity (Nos) — MF1, MF2, MF3 & Machining", 10, True, "475569", "l"))
        + _txbox(11, "Ftr5R", 10.5, 7.05, 2.6, 0.35, _para("Quantity 2 / 2", 10, True, "0F766E", "r"))
    ))

    s6_xml = _wrap_slide("F1F5F9", (
        _hdr("4M Deviation & Root Cause — Minifactory & Product Level", date_work_line, "Unit : Qty", "17365D")
        + (_pic(6, "M4Part1", "rId2", 0.22, 0.72, 12.89, 2.98) if media_map["m4Part1"] else "")
        + (_pic(7, "M4Part2", "rId3", 0.22, 3.80, 12.89, 3.16) if media_map["m4Part2"] else "")
        + _txbox(8, "Ftr6L", 0.22, 7.05, 8.5, 0.35, _para("Part 1: MiniFactory Level  |  Part 2: MiniFactory-Wise Product Level Top 8 by Date Delta Val (Unit : Qty)", 10, True, "475569", "l"))
        + _txbox(9, "Ftr6R", 10.5, 7.05, 2.6, 0.35, _para("4M & Root Cause", 10, True, "17365D", "r"))
    ))

    s7_xml = _wrap_slide("FFFFFF", (
        _txbox(2, "DiscHdr", 0.85, 1.5, 11.6, 0.7, _para("Disclaimer", 28, True, "17365D", "l"))
        + _txbox(3, "DiscBody", 0.85, 2.4, 11.6, 2.8, _para(
            "The contents of this document are to be considered confidential information, and may not be published, reproduced, copied, or disclosed to any unauthorized person. Rheinmetall does not guarantee the accuracy or completeness of the information contained in this document, nor of that contained in any other document provided at any other time. While this information has been prepared in good faith, no representation or warranty, express or implied, is or will be made, and no responsibility or liability is or will be accepted.",
            14, False, "334155", "l"))
        + _txbox(4, "DiscFtr", 0.85, 6.85, 11.6, 0.4, _para(f"© Rheinmetall  |  {ddmmyyyy}", 11, True, "64748B", "l"))
    ))

    def _slide_rels(img_pairs):
        extra = "".join(
            f'<Relationship Id="{rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/{mkey}.png"/>'
            for rid, mkey in img_pairs if media_map.get(mkey)
        )
        return (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>'
            f'{extra}</Relationships>'
        )

    content_types_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Default Extension="png" ContentType="image/png"/>'
        '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>'
        + "".join(f'<Override PartName="/ppt/slides/slide{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>' for i in range(1, 8))
        + '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.slideLayout+xml"/>'
        '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.slideMaster+xml"/>'
        '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-theme+xml"/>'
        '</Types>'
    )
    root_rels_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>'
        '</Relationships>'
    )
    pres_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
        'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">'
        '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>'
        '<p:sldIdLst>'
        + "".join(f'<p:sldId id="{255 + i}" r:id="rId{1 + i}"/>' for i in range(1, 8))
        + f'</p:sldIdLst><p:sldSz cx="{_emu(13.333)}" cy="{_emu(7.5)}"/>'
        f'<p:notesSz cx="{_emu(7.5)}" cy="{_emu(10)}"/></p:presentation>'
    )
    pres_rels_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>'
        + "".join(f'<Relationship Id="rId{1 + i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide{i}.xml"/>' for i in range(1, 8))
        + '</Relationships>'
    )
    master_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
        'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">'
        '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>'
        '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>'
        '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>'
        '<p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>'
    )
    master_rels_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>'
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>'
        '</Relationships>'
    )
    layout_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
        'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank">'
        '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld></p:sldLayout>'
    )
    layout_rels_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>'
        '</Relationships>'
    )
    theme_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office Theme">'
        '<a:themeElements><a:clrScheme name="Office">'
        '<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>'
        '<a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>'
        '<a:dk2><a:srgbClr val="17365D"/></a:dk2><a:lt2><a:srgbClr val="F1F5F9"/></a:lt2>'
        '<a:accent1><a:srgbClr val="2563EB"/></a:accent1><a:accent2><a:srgbClr val="0F766E"/></a:accent2>'
        '<a:accent3><a:srgbClr val="EA580C"/></a:accent3><a:accent4><a:srgbClr val="7C3AED"/></a:accent4>'
        '<a:accent5><a:srgbClr val="0284C7"/></a:accent5><a:accent6><a:srgbClr val="D97706"/></a:accent6>'
        '<a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink>'
        '</a:clrScheme><a:fontScheme name="Office"><a:majorFont><a:latin typeface="Segoe UI"/></a:majorFont><a:minorFont><a:latin typeface="Segoe UI"/></a:minorFont></a:fontScheme>'
        '<a:fmtScheme name="Office"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>'
    )
    base_rels = _slide_rels([])

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_STORED) as zf:
        entries = [
            ("[Content_Types].xml", content_types_xml.encode("utf-8")),
            ("_rels/.rels", root_rels_xml.encode("utf-8")),
            ("ppt/presentation.xml", pres_xml.encode("utf-8")),
            ("ppt/_rels/presentation.xml.rels", pres_rels_xml.encode("utf-8")),
            ("ppt/slideMasters/slideMaster1.xml", master_xml.encode("utf-8")),
            ("ppt/slideMasters/_rels/slideMaster1.xml.rels", master_rels_xml.encode("utf-8")),
            ("ppt/slideLayouts/slideLayout1.xml", layout_xml.encode("utf-8")),
            ("ppt/slideLayouts/_rels/slideLayout1.xml.rels", layout_rels_xml.encode("utf-8")),
            ("ppt/theme/theme1.xml", theme_xml.encode("utf-8")),
            ("ppt/slides/slide1.xml", s1_xml.encode("utf-8")),
            ("ppt/slides/_rels/slide1.xml.rels", base_rels.encode("utf-8")),
            ("ppt/slides/slide2.xml", s2_xml.encode("utf-8")),
            ("ppt/slides/_rels/slide2.xml.rels", _slide_rels([("rId2", "val1A"), ("rId3", "val1B"), ("rId4", "valWk"), ("rId5", "valDeltaLine")]).encode("utf-8")),
            ("ppt/slides/slide3.xml", s3_xml.encode("utf-8")),
            ("ppt/slides/_rels/slide3.xml.rels", _slide_rels([("rId2", "valM1"), ("rId3", "valM2"), ("rId4", "valM3"), ("rId5", "valMC")]).encode("utf-8")),
            ("ppt/slides/slide4.xml", s4_xml.encode("utf-8")),
            ("ppt/slides/_rels/slide4.xml.rels", _slide_rels([("rId2", "qty1A"), ("rId3", "qty1B"), ("rId4", "qtyWk"), ("rId5", "qtyDeltaLine")]).encode("utf-8")),
            ("ppt/slides/slide5.xml", s5_xml.encode("utf-8")),
            ("ppt/slides/_rels/slide5.xml.rels", _slide_rels([("rId2", "qtyM1"), ("rId3", "qtyM2"), ("rId4", "qtyM3"), ("rId5", "qtyMC")]).encode("utf-8")),
            ("ppt/slides/slide6.xml", s6_xml.encode("utf-8")),
            ("ppt/slides/_rels/slide6.xml.rels", _slide_rels([("rId2", "m4Part1"), ("rId3", "m4Part2")]).encode("utf-8")),
            ("ppt/slides/slide7.xml", s7_xml.encode("utf-8")),
            ("ppt/slides/_rels/slide7.xml.rels", base_rels.encode("utf-8")),
        ]
        for mkey, raw_png in media_map.items():
            if raw_png:
                entries.append((f"ppt/media/{mkey}.png", raw_png))
        for zname, zdata in entries:
            zf.writestr(zname, zdata)
    return buf.getvalue()

class CockpitRequestHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        return

    def _send_json(self, code, obj):
        raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path in ("/", "/index.html", "/Executive_Summary_II.html"):
            if os.path.exists(OUTPUT_HTML):
                with open(OUTPUT_HTML, "rb") as fp:
                    body = fp.read()
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            else:
                self._send_json(404, {"error": "HTML output not found"})
        else:
            self._send_json(404, {"error": "Not found"})

    def do_POST(self):
        parsed = urlparse(self.path)
        length = int(self.headers.get("Content-Length", "0") or "0")
        raw_body = self.rfile.read(length) if length > 0 else b"{}"
        try:
            data = json.loads(raw_body.decode("utf-8"))
        except Exception:
            data = {}

        if parsed.path == "/api/save_4m":
            ok, res = save_deviation_entry(data)
            self._send_json(200 if ok else 400, {"ok": ok, "entry": res})
        elif parsed.path == "/api/delete_4m":
            eid = str(data.get("Entry_ID", "")).strip()
            delete_deviation_entry(eid)
            self._send_json(200, {"ok": True})
        elif parsed.path == "/api/save_today_esc":
            ok, res = save_today_escalation(data)
            self._send_json(200 if ok else 400, {"ok": ok, "entry": res})
        elif parsed.path == "/api/delete_today_esc":
            eid = str(data.get("Esc_ID", "")).strip()
            delete_today_escalation(eid)
            self._send_json(200, {"ok": True})
        elif parsed.path == "/api/generate_pptx":
            try:
                pptx_bytes = build_executive_pptx_bytes(data)
                out_pptx_path = os.path.join(
                    OUT_DIR, f"Daily_Executive_Update_{data.get('sel_date_iso', 'Report')}.pptx"
                )
                with open(out_pptx_path, "wb") as fp:
                    fp.write(pptx_bytes)
                self.send_response(200)
                self.send_header(
                    "Content-Type",
                    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
                )
                self.send_header(
                    "Content-Disposition",
                    f'attachment; filename="{os.path.basename(out_pptx_path)}"',
                )
                self.send_header("Content-Length", str(len(pptx_bytes)))
                self.end_headers()
                self.wfile.write(pptx_bytes)
            except Exception as exc:
                self._send_json(500, {"ok": False, "error": str(exc)})
        else:
            self._send_json(404, {"ok": False, "error": "Unknown endpoint"})


def find_free_port(start_port=8766):
    for port in range(start_port, start_port + 50):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            if s.connect_ex(("127.0.0.1", port)) != 0:
                return port
    return 0


def main():
    print(f"[INFO] Reading Input Folder: {INPUT_DIR}")
    payload = build_strict_data()
    html_content = HTML_TEMPLATE.replace("__DATA_PAYLOAD__", json.dumps(payload, ensure_ascii=False))

    with open(OUTPUT_HTML, "w", encoding="utf-8") as f:
        f.write(html_content)
    print(f"[SUCCESS] Executive Presentation saved to: {OUTPUT_HTML}")

    port = find_free_port(8766)
    if port > 0:
        server = ThreadingHTTPServer(("127.0.0.1", port), CockpitRequestHandler)
        url = f"http://127.0.0.1:{port}/"
        print(f"[LIVE SERVER] Active at: {url}")
        webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            print("\n[INFO] Shutting down server.")
            server.server_close()
    else:
        webbrowser.open(f"file:///{os.path.abspath(OUTPUT_HTML)}")


if __name__ == "__main__":
    main()
