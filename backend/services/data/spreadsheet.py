"""Structured, bounded read of an uploaded source file for Prometheus "Source mode".

Returns BOTH the computed VALUES (pandas) and the declared FORMULAS (openpyxl) so the agent can map
formulas → operations where they exist, and infer operations from values where they don't. Output is
capped so it stays within the LLM's context.
"""
import json

import pandas as pd

MAX_ROWS = 60        # value rows returned per sheet/table
MAX_FORMULAS = 300   # formula cells returned per sheet


def _df_summary(df: "pd.DataFrame") -> dict:
    head = df.head(MAX_ROWS)
    # to_json(orient="split") yields JSON-safe columns/data (handles NaN, numpy types, dates).
    split = json.loads(head.to_json(orient="split", date_format="iso"))
    return {
        "columns": [str(c) for c in split.get("columns", [])],
        "rows": split.get("data", []),
        "rows_returned": len(split.get("data", [])),
        "total_rows": int(df.shape[0]),
    }


def read_spreadsheet_structured(storage_path: str, kind: str) -> dict:
    """kind: 'csv' | 'excel'. Returns {kind, sheets: {name: {values, formulas, dimensions}}}."""
    if kind == "csv":
        df = pd.read_csv(storage_path)
        return {"kind": "csv", "sheets": {"data": {"values": _df_summary(df), "formulas": {}}}}

    from openpyxl import load_workbook  # imported lazily; only needed for xlsx

    result: dict = {"kind": "excel", "sheets": {}}
    workbook = load_workbook(storage_path, data_only=False, read_only=True)  # formulas, not cached values
    try:
        values_by_sheet = pd.read_excel(storage_path, sheet_name=None)  # computed values per sheet
    except Exception:
        values_by_sheet = {}
    for name in workbook.sheetnames:
        worksheet = workbook[name]
        formulas: dict[str, str] = {}
        for row in worksheet.iter_rows():
            for cell in row:
                value = cell.value
                if isinstance(value, str) and value.startswith("="):
                    formulas[cell.coordinate] = value
                    if len(formulas) >= MAX_FORMULAS:
                        break
            if len(formulas) >= MAX_FORMULAS:
                break
        df = values_by_sheet.get(name)
        result["sheets"][name] = {
            "dimensions": worksheet.dimensions,
            "values": _df_summary(df) if df is not None else None,
            "formulas": formulas,
            "formula_count": len(formulas),
        }
    workbook.close()
    return result
