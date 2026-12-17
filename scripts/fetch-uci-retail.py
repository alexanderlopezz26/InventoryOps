#!/usr/bin/env python3
"""Reproducible downloader and daily-demand extractor for UCI Online Retail (ID 352, CC BY 4.0).

Attribution:
  Daqing Chen (2015). Online Retail [Dataset]. UCI Machine Learning Repository.
  https://doi.org/10.24432/C5BW33 — License: CC BY 4.0.

Zero third-party Python dependencies (uses stdlib urllib, zipfile, xml.etree.ElementTree).
Outputs are stored in .cache/datasets/uci-online-retail/ (excluded from Git).
"""
from __future__ import annotations

import csv
import datetime as dt
import hashlib
import json
import os
import sys
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from collections import defaultdict
from pathlib import Path

URL = "https://archive.ics.uci.edu/static/public/352/online+retail.zip"
ROOT = Path(__file__).resolve().parent.parent
CACHE_DIR = ROOT / ".cache" / "datasets" / "uci-online-retail"
ZIP_PATH = CACHE_DIR / "online_retail.zip"
DAILY_CSV = CACHE_DIR / "daily_demand.csv"
META_JSON = CACHE_DIR / "metadata.json"

NS = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def excel_serial_to_date(serial: float) -> str:
    # Excel epoch (1899-12-30 accounts for the 1900 leap-year bug)
    d = dt.date(1899, 12, 30) + dt.timedelta(days=int(serial))
    return d.isoformat()


def col_index(cell_ref: str) -> int:
    col = 0
    for ch in cell_ref:
        if "A" <= ch <= "Z":
            col = col * 26 + (ord(ch) - ord("A") + 1)
        else:
            break
    return col - 1


def download_if_needed() -> None:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    if ZIP_PATH.exists() and ZIP_PATH.stat().st_size > 1_000_000:
        return
    req = urllib.request.Request(URL, headers={"User-Agent": "InventoryOps-Eval/1.0"})
    with urllib.request.urlopen(req, timeout=60) as resp, ZIP_PATH.open("wb") as out:
        while True:
            chunk = resp.read(1 << 18)
            if not chunk:
                break
            out.write(chunk)


def extract_daily_demand() -> dict:
    with zipfile.ZipFile(ZIP_PATH) as zf:
        xlsx_name = next(n for n in zf.namelist() if n.lower().endswith(".xlsx"))
        with zf.open(xlsx_name) as xlsx_stream:
            with zipfile.ZipFile(xlsx_stream) as xf:
                # 1. Read shared strings
                shared: list[str] = []
                if "xl/sharedStrings.xml" in xf.namelist():
                    with xf.open("xl/sharedStrings.xml") as ss:
                        for _, elem in ET.iterparse(ss, events=("end",)):
                            if elem.tag.endswith("}si"):
                                texts = [t.text or "" for t in elem.iter() if t.tag.endswith("}t")]
                                shared.append("".join(texts))
                                elem.clear()

                # 2. Stream sheet1.xml
                # Columns: 0=InvoiceNo, 1=StockCode, 2=Description, 3=Quantity, 4=InvoiceDate, 5=UnitPrice
                daily_out: dict[tuple[str, str], float] = defaultdict(float)
                sku_names: dict[str, str] = {}
                sku_prices: dict[str, float] = {}
                total_rows = 0
                valid_sales = 0
                cancellations = 0
                min_date = "9999-99-99"
                max_date = "0000-00-00"

                with xf.open("xl/worksheets/sheet1.xml") as sh:
                    row_num = 0
                    for _, elem in ET.iterparse(sh, events=("end",)):
                        if not elem.tag.endswith("}row"):
                            continue
                        row_num += 1
                        if row_num == 1:
                            elem.clear()
                            continue
                        total_rows += 1
                        vals = [None] * 8
                        for c in elem:
                            ref = c.attrib.get("r", "")
                            idx = col_index(ref)
                            if idx >= 8:
                                continue
                            ctype = c.attrib.get("t")
                            v_el = c.find("s:v", NS)
                            if v_el is None or v_el.text is None:
                                continue
                            raw = v_el.text
                            if ctype == "s":
                                vals[idx] = shared[int(raw)]
                            else:
                                vals[idx] = raw
                        elem.clear()

                        inv = str(vals[0] or "").strip()
                        sku = str(vals[1] or "").strip().upper()
                        desc = str(vals[2] or "").strip()
                        qty_raw = vals[3]
                        date_raw = vals[4]
                        price_raw = vals[5]
                        if not sku or qty_raw is None or date_raw is None:
                            continue
                        try:
                            qty = float(qty_raw)
                            price = float(price_raw) if price_raw is not None else 0.0
                        except ValueError:
                            continue

                        if inv.startswith("C") or qty <= 0:
                            cancellations += 1
                            continue
                        # Filter out non-product service codes (POST, DOT, M, BANK CHARGES, etc.)
                        if len(sku) < 4 or not any(ch.isdigit() for ch in sku):
                            continue

                        try:
                            iso_date = excel_serial_to_date(float(date_raw))
                        except ValueError:
                            iso_date = str(date_raw)[:10]

                        if iso_date < min_date:
                            min_date = iso_date
                        if iso_date > max_date:
                            max_date = iso_date

                        daily_out[(sku, iso_date)] += qty
                        valid_sales += 1
                        if sku not in sku_names and desc:
                            sku_names[sku] = desc[:100]
                        if price > 0 and sku not in sku_prices:
                            sku_prices[sku] = round(price, 2)

    with DAILY_CSV.open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["sku", "date", "quantity", "unit_price", "name"])
        for (sku, iso_date) in sorted(daily_out.keys()):
            w.writerow([
                sku,
                iso_date,
                round(daily_out[(sku, iso_date)], 3),
                sku_prices.get(sku, 0.0),
                sku_names.get(sku, sku),
            ])

    meta = {
        "name": "UCI Online Retail (ID 352)",
        "source": "UCI Machine Learning Repository",
        "url": URL,
        "doi": "10.24432/C5BW33",
        "license": "CC BY 4.0",
        "attribution": "Daqing Chen (2015), Online Retail Dataset, UCI Machine Learning Repository",
        "downloaded_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "zip_bytes": ZIP_PATH.stat().st_size,
        "zip_sha256": sha256_file(ZIP_PATH),
        "total_transaction_rows": total_rows,
        "valid_product_sales_rows": valid_sales,
        "cancellations_or_non_positive": cancellations,
        "unique_skus": len({k[0] for k in daily_out.keys()}),
        "daily_sku_records": len(daily_out),
        "date_range": [min_date, max_date],
    }
    META_JSON.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    return meta


if __name__ == "__main__":
    download_if_needed()
    meta = extract_daily_demand()
    print(json.dumps(meta, indent=2))
